const mongoose = require('mongoose');
const Counter = require('../models/Counter');
const Service = require('../models/Service');
const Token = require('../models/Token');
const TokenSequence = require('../models/TokenSequence');
const { getBusinessDate } = require('../config/businessDate');
const lockActiveService = require('./activeServiceLock');

const QUEUED_STATUSES = ['WAITING', 'CALLED', 'SERVING'];
const ALLOWED_TRANSITIONS = Object.freeze({
  CALLED: new Set(['SERVING', 'SKIPPED']),
  SERVING: new Set(['COMPLETED']),
});

class QueueError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'QueueError';
    this.status = status;
  }
}

function isDuplicateKeyError(error) {
  return error && error.code === 11000;
}

function createQueueService({
  database = mongoose,
  counterModel = Counter,
  serviceModel = Service,
  tokenModel = Token,
  sequenceModel = TokenSequence,
} = {}) {
  async function withTransaction(operation) {
    const session = await database.startSession();
    let result;

    try {
      await session.withTransaction(async () => {
        result = await operation(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  async function ensureSequence(serviceId, businessDate) {
    const filter = { service: serviceId, businessDate };

    try {
      await sequenceModel.updateOne(
        filter,
        { $setOnInsert: { value: 0 } },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      const winner = await sequenceModel.findOne(filter).exec();
      if (!winner) {
        throw error;
      }
    }
  }

  async function expireStaleTokens(serviceId, today, session, now) {
    const staleCalledTokens = await tokenModel
      .find({
        service: serviceId,
        businessDate: { $lt: today },
        status: 'CALLED',
      })
      .select('_id counter')
      .session(session)
      .lean()
      .exec();

    for (const token of staleCalledTokens) {
      if (token.counter) {
        await counterModel.updateOne(
          { _id: token.counter, currentToken: token._id },
          { $set: { currentToken: null } },
          { session },
        );
      }
    }

    await tokenModel.updateMany(
      {
        service: serviceId,
        businessDate: { $lt: today },
        status: { $in: ['WAITING', 'CALLED'] },
      },
      { $set: { status: 'EXPIRED', expiredAt: now } },
      { session },
    );
  }

  async function expireServiceStaleTokens(serviceId, today, now) {
    await withTransaction((session) =>
      expireStaleTokens(serviceId, today, session, now),
    );
  }

  async function createToken(customerId, serviceId, now = new Date()) {
    const businessDate = getBusinessDate(now);
    const duplicateFilter = {
      customer: customerId,
      service: serviceId,
      businessDate,
    };
    const existing = await tokenModel.findOne(duplicateFilter).exec();
    if (existing) {
      await expireServiceStaleTokens(serviceId, businessDate, now);
      const current = await tokenModel.findOne(duplicateFilter).exec();
      return { token: current || existing, created: false };
    }

    const service = await serviceModel
      .findOne({ _id: serviceId, isActive: true })
      .select('_id')
      .lean()
      .exec();
    if (!service) {
      throw new QueueError(404, 'Active service not found.');
    }

    await ensureSequence(serviceId, businessDate);
    await expireServiceStaleTokens(serviceId, businessDate, now);

    try {
      return await withTransaction(async (session) => {
        const existing = await tokenModel
          .findOne(duplicateFilter)
          .session(session)
          .exec();
        if (existing) {
          return { token: existing, created: false };
        }

        const activeService = await lockActiveService(
          serviceModel,
          serviceId,
          session,
        );
        if (!activeService) {
          throw new QueueError(404, 'Active service not found.');
        }

        const sequence = await sequenceModel
          .findOneAndUpdate(
            { service: serviceId, businessDate },
            { $inc: { value: 1 } },
            { new: true, session },
          )
          .exec();
        if (!sequence) {
          throw new QueueError(500, 'Unable to allocate a token number.');
        }

        const [token] = await tokenModel.create(
          [
            {
              customer: customerId,
              service: serviceId,
              businessDate,
              number: sequence.value,
              status: 'WAITING',
            },
          ],
          { session },
        );

        return { token, created: true };
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }

      const existing = await tokenModel.findOne(duplicateFilter).exec();
      if (existing) {
        return { token: existing, created: false };
      }

      throw new QueueError(409, 'Token number conflict; please retry.');
    }
  }

  async function getTokenDetails(tokenId, customerId, now = new Date()) {
    const today = getBusinessDate(now);
    const original = await tokenModel
      .findOne({ _id: tokenId, customer: customerId })
      .exec();
    if (!original) {
      throw new QueueError(404, 'Token not found.');
    }

    await expireServiceStaleTokens(original.service, today, now);

    return withTransaction(async (session) => {
      const original = await tokenModel
        .findOne({ _id: tokenId, customer: customerId })
        .session(session)
        .exec();
      if (!original) {
        throw new QueueError(404, 'Token not found.');
      }

      const service = await serviceModel
        .findById(original.service)
        .session(session)
        .exec();
      if (!service) {
        throw new QueueError(404, 'Service not found.');
      }

      let peopleAhead = 0;
      let estimatedWaitingMinutes = 0;
      if (original.status === 'WAITING') {
        peopleAhead = await tokenModel
          .countDocuments({
            service: original.service,
            businessDate: original.businessDate,
            number: { $lt: original.number },
            status: { $in: QUEUED_STATUSES },
          })
          .session(session)
          .exec();

        const activeCounters = await counterModel
          .countDocuments({ service: original.service, isActive: true })
          .session(session)
          .exec();
        estimatedWaitingMinutes = activeCounters
          ? Math.ceil(
              (peopleAhead * service.averageServiceTime) / activeCounters,
            )
          : null;
      }

      return {
        token: original,
        peopleAhead,
        estimatedWaitingMinutes,
      };
    });
  }

  async function callNext(counterId, now = new Date()) {
    const today = getBusinessDate(now);
    const outcome = await withTransaction(async (session) => {
      let counter = await counterModel.findById(counterId).session(session).exec();
      if (!counter) {
        throw new QueueError(404, 'Counter not found.');
      }

      await expireStaleTokens(counter.service, today, session, now);
      counter = await counterModel.findById(counterId).session(session).exec();
      if (!counter) {
        throw new QueueError(404, 'Counter not found.');
      }

      if (!counter.isActive) {
        return { error: new QueueError(409, 'Counter is inactive.') };
      }

      if (counter.currentToken) {
        return {
          error: new QueueError(409, 'Counter already has an active token.'),
        };
      }

      const token = await tokenModel
        .findOneAndUpdate(
          {
            service: counter.service,
            businessDate: today,
            status: 'WAITING',
          },
          {
            $set: {
              status: 'CALLED',
              counter: counter._id,
              calledAt: now,
            },
          },
          {
            new: true,
            sort: { number: 1, _id: 1 },
            session,
          },
        )
        .exec();
      if (!token) {
        return { error: new QueueError(404, 'No waiting token is available.') };
      }

      const reservedCounter = await counterModel
        .findOneAndUpdate(
          {
            _id: counter._id,
            isActive: true,
            currentToken: null,
          },
          { $set: { currentToken: token._id } },
          { new: true, session },
        )
        .exec();
      if (!reservedCounter) {
        const restoredToken = await tokenModel
          .findOneAndUpdate(
            { _id: token._id, status: 'CALLED', counter: counter._id },
            { $set: { status: 'WAITING', counter: null, calledAt: null } },
            { new: true, session },
          )
          .exec();
        if (!restoredToken) {
          throw new QueueError(409, 'Counter assignment changed; retry the operation.');
        }
        return {
          error: new QueueError(409, 'Counter already has an active token.'),
        };
      }

      return { token };
    });

    if (outcome.error) {
      throw outcome.error;
    }
    return outcome.token;
  }

  async function transitionToken(counterId, tokenId, nextStatus, now = new Date()) {
    const today = getBusinessDate(now);
    const outcome = await withTransaction(async (session) => {
      let counter = await counterModel.findById(counterId).session(session).exec();
      if (!counter) {
        throw new QueueError(404, 'Counter not found.');
      }

      await expireStaleTokens(counter.service, today, session, now);
      counter = await counterModel.findById(counterId).session(session).exec();
      if (!counter) {
        throw new QueueError(404, 'Counter not found.');
      }

      if (!counter.isActive) {
        return { error: new QueueError(409, 'Counter is inactive.') };
      }

      const token = await tokenModel
        .findOne({ _id: tokenId, counter: counterId })
        .session(session)
        .exec();
      if (!token) {
        return { error: new QueueError(404, 'Assigned token not found.') };
      }
      if (String(counter.currentToken) !== String(token._id)) {
        return {
          error: new QueueError(409, 'Token is not assigned to this counter.'),
        };
      }

      if (!ALLOWED_TRANSITIONS[token.status]?.has(nextStatus)) {
        return { error: new QueueError(409, 'Invalid token status transition.') };
      }

      const timestampField = {
        SERVING: 'servingAt',
        COMPLETED: 'completedAt',
        SKIPPED: 'skippedAt',
      }[nextStatus];
      const updatedToken = await tokenModel
        .findOneAndUpdate(
          { _id: token._id, status: token.status, counter: counterId },
          { $set: { status: nextStatus, [timestampField]: now } },
          { new: true, session },
        )
        .exec();
      if (!updatedToken) {
        return {
          error: new QueueError(409, 'Token status changed; retry the operation.'),
        };
      }

      if (nextStatus === 'COMPLETED' || nextStatus === 'SKIPPED') {
        const releasedCounter = await counterModel
          .findOneAndUpdate(
            { _id: counterId, currentToken: token._id },
            { $set: { currentToken: null } },
            { new: true, session },
          )
          .exec();
        if (!releasedCounter) {
          const restoredToken = await tokenModel
            .findOneAndUpdate(
              { _id: updatedToken._id, status: nextStatus, counter: counterId },
              {
                $set: { status: token.status },
                $unset: { [timestampField]: 1 },
              },
              { new: true, session },
            )
            .exec();
          if (!restoredToken) {
            throw new QueueError(
              409,
              'Counter assignment changed; retry the operation.',
            );
          }
          return {
            error: new QueueError(
              409,
              'Counter assignment changed; retry the operation.',
            ),
          };
        }
      }

      return { token: updatedToken };
    });

    if (outcome.error) {
      throw outcome.error;
    }
    return outcome.token;
  }

  async function recoverServingToken(
    counterId,
    tokenId,
    staffId,
    reason,
    now = new Date(),
  ) {
    const recoveryReason = typeof reason === 'string' ? reason.trim() : '';
    if (!recoveryReason || recoveryReason.length > 500) {
      throw new QueueError(400, 'A recovery reason of at most 500 characters is required.');
    }

    const today = getBusinessDate(now);
    const outcome = await withTransaction(async (session) => {
      let counter = await counterModel.findById(counterId).session(session).exec();
      if (!counter) {
        throw new QueueError(404, 'Counter not found.');
      }

      await expireStaleTokens(counter.service, today, session, now);
      counter = await counterModel.findById(counterId).session(session).exec();
      if (!counter) {
        throw new QueueError(404, 'Counter not found.');
      }
      if (!counter.isActive) {
        return { error: new QueueError(409, 'Counter is inactive.') };
      }

      const token = await tokenModel
        .findOne({ _id: tokenId, counter: counterId })
        .session(session)
        .exec();
      if (!token) {
        return { error: new QueueError(404, 'Assigned token not found.') };
      }
      if (
        token.status !== 'SERVING' ||
        String(counter.currentToken) !== String(token._id)
      ) {
        return {
          error: new QueueError(409, 'Only the serving token assigned to this counter can be recovered.'),
        };
      }

      const updatedToken = await tokenModel
        .findOneAndUpdate(
          { _id: token._id, status: 'SERVING', counter: counterId },
          {
            $set: {
              status: 'SKIPPED',
              skippedAt: now,
              recovery: { by: staffId, at: now, reason: recoveryReason },
            },
          },
          { new: true, session },
        )
        .exec();
      if (!updatedToken) {
        return {
          error: new QueueError(409, 'Token status changed; retry the operation.'),
        };
      }

      const releasedCounter = await counterModel
        .findOneAndUpdate(
          { _id: counterId, currentToken: token._id },
          { $set: { currentToken: null } },
          { new: true, session },
        )
        .exec();
      if (!releasedCounter) {
        throw new QueueError(409, 'Counter assignment changed; retry the operation.');
      }

      return { token: updatedToken };
    });

    if (outcome.error) {
      throw outcome.error;
    }
    return outcome.token;
  }

  return {
    callNext,
    expireServiceStaleTokens,
    createToken,
    getTokenDetails,
    recoverServingToken,
    transitionToken,
  };
}

module.exports = {
  QueueError,
  ...createQueueService(),
  createQueueService,
};
