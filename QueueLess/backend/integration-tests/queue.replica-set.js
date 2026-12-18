const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const mongoose = require('mongoose');
const Counter = require('../src/models/Counter');
const Service = require('../src/models/Service');
const Token = require('../src/models/Token');
const TokenSequence = require('../src/models/TokenSequence');
const { createQueueService, QueueError } = require('../src/services/queueService');
const lockActiveService = require('../src/services/activeServiceLock');

const replicaSetUri = process.env.QUEUE_TEST_MONGODB_URI;

async function withTransaction(operation) {
  const session = await mongoose.startSession();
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

function getTestDatabaseName(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('QUEUE_TEST_MONGODB_URI must be a valid MongoDB URI.');
  }

  const databaseName = decodeURIComponent(
    parsed.pathname.replace(/^\/+/, '').split('/')[0],
  );
  assert.match(databaseName, /_test$/i, 'Use a disposable database ending in _test.');
  return databaseName;
}

test(
  'queue transactions work against a real MongoDB replica set',
  { skip: !replicaSetUri && 'Set QUEUE_TEST_MONGODB_URI to a disposable replica-set database.' },
  async () => {
    getTestDatabaseName(replicaSetUri);
    try {
      await mongoose.connect(replicaSetUri);
    } catch {
      await mongoose.disconnect();
      throw new Error('Could not connect to the configured test replica set.');
    }

    let serviceId;
    try {
      const topologyType =
        mongoose.connection.getClient().topology?.description?.type;
      assert.match(
        topologyType || '',
        /ReplicaSet/,
        'QUEUE_TEST_MONGODB_URI must connect to a replica set.',
      );

      await Promise.all([
        Service.init(),
        Counter.init(),
        Token.init(),
        TokenSequence.init(),
      ]);

      const service = await Service.create({
        name: `Queue integration ${randomUUID()}`,
        description: '',
        averageServiceTime: 10,
        isActive: true,
      });
      serviceId = service._id;
      const queue = createQueueService();
      const now = new Date();
      const firstCustomer = new mongoose.Types.ObjectId();

      const duplicateRequests = await Promise.all(
        Array.from({ length: 5 }, () =>
          queue.createToken(firstCustomer, serviceId, now),
        ),
      );
      assert.equal(
        new Set(duplicateRequests.map(({ token }) => String(token._id))).size,
        1,
      );

      const otherTokens = await Promise.all(
        [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()].map(
          (customerId) => queue.createToken(customerId, serviceId, now),
        ),
      );
      const allTokens = [
        duplicateRequests[0].token,
        ...otherTokens.map(({ token }) => token),
      ];
      assert.equal(
        new Set(allTokens.map(({ number }) => number)).size,
        allTokens.length,
      );

      const counter = await withTransaction(async (session) => {
        const activeService = await lockActiveService(
          Service,
          serviceId,
          session,
        );
        assert.ok(activeService);
        const [createdCounter] = await Counter.create(
          [
            {
              name: `Counter ${randomUUID()}`,
              service: serviceId,
              isActive: true,
            },
          ],
          { session },
        );
        return createdCounter;
      });

      const callResults = await Promise.allSettled([
        queue.callNext(counter._id, now),
        queue.callNext(counter._id, now),
      ]);
      assert.equal(
        callResults.filter((result) => result.status === 'fulfilled').length,
        1,
      );
      const calledToken = callResults.find(
        (result) => result.status === 'fulfilled',
      ).value;
      assert.equal(
        String((await Counter.findById(counter._id)).currentToken),
        String(calledToken._id),
      );

      await queue.transitionToken(counter._id, calledToken._id, 'SERVING', now);
      const recovered = await queue.recoverServingToken(
        counter._id,
        calledToken._id,
        new mongoose.Types.ObjectId(),
        'replica-set recovery test',
        now,
      );
      assert.equal(recovered.status, 'SKIPPED');
      assert.equal(
        String((await Counter.findById(counter._id)).currentToken),
        'null',
      );
      assert.equal(recovered.recovery.reason, 'replica-set recovery test');

      const racedCustomer = new mongoose.Types.ObjectId();
      await Promise.allSettled([
        Service.findOneAndUpdate(
          { _id: serviceId, isActive: true },
          { $set: { isActive: false } },
          { new: true },
        ).exec(),
        queue.createToken(racedCustomer, serviceId, now),
      ]);
      assert.equal((await Service.findById(serviceId)).isActive, false);

      const customerAfterDeactivation = new mongoose.Types.ObjectId();
      await assert.rejects(
        queue.createToken(customerAfterDeactivation, serviceId, now),
        (error) => error instanceof QueueError && error.status === 404,
      );
      assert.equal(
        await Token.countDocuments({
          customer: customerAfterDeactivation,
          service: serviceId,
        }),
        0,
      );
      const inactiveCounter = await withTransaction((session) =>
        lockActiveService(Service, serviceId, session),
      );
      assert.equal(inactiveCounter, null);
    } finally {
      if (serviceId) {
        await Promise.all([
          Token.deleteMany({ service: serviceId }),
          TokenSequence.deleteMany({ service: serviceId }),
          Counter.deleteMany({ service: serviceId }),
          Service.deleteOne({ _id: serviceId }),
        ]);
      }
      await mongoose.disconnect();
    }
  },
);
