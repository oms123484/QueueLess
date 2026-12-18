const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const { after, test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const app = require('../src/app');
const { getJwtSecret } = require('../src/config/jwt');
const { QueueError, createQueueService } = require('../src/services/queueService');
const queueService = require('../src/services/queueService');
const User = require('../src/models/User');
const Counter = require('../src/models/Counter');
const Service = require('../src/models/Service');

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = 'test-secret-with-at-least-32-bytes-long';
const server = app.listen(0);
const baseUrl = `http://127.0.0.1:${server.address().port}`;

function queryStub(value) {
  return {
    session() {
      return this;
    },
    async exec() {
      return value;
    },
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    },
  };
}

function sessionStub() {
  const session = {
    async withTransaction(operation) {
      return operation(session);
    },
    async endSession() {},
  };
  return session;
}

after(() => {
  server.close();
  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
});

function makeMemoryDatabase({
  services = [],
  counters = [],
  tokens = [],
  sequences = [],
  sequenceInitRace = false,
  tokenDuplicateRace = false,
  transientIncrement = false,
  unknownCommit = false,
  deactivateAfterActiveRead = false,
  counterReleaseFailure = false,
} = {}) {
  let state = structuredClone({ services, counters, tokens, sequences });
  const externalTokens = [];
  const transactionContext = new AsyncLocalStorage();
  const transactionOperations = [];
  let transactionTail = Promise.resolve();
  let transientPending = transientIncrement;
  let sequenceRacePending = sequenceInitRace;
  let tokenDuplicatePending = tokenDuplicateRace;
  let unknownCommitPending = unknownCommit;
  let deactivateAfterActiveReadPending = deactivateAfterActiveRead;
  let counterReleaseFailurePending = counterReleaseFailure;
  let transactionAttempts = 0;
  let unknownCommitRetries = 0;
  let tokenId = 0;

  function recordSession(operation, suppliedSession) {
    const expectedSession = transactionContext.getStore();
    if (expectedSession) {
      assert.strictEqual(
        suppliedSession,
        expectedSession,
        `${operation} did not use the active transaction session`,
      );
      transactionOperations.push(operation);
    }
  }

  function query(operation, execute) {
    let suppliedSession;
    return {
      select() {
        return this;
      },
      lean() {
        return this;
      },
      session(session) {
        suppliedSession = session;
        return this;
      },
      async exec() {
        recordSession(operation, suppliedSession);
        return execute();
      },
    };
  }

  function matches(document, filter) {
    return Object.entries(filter).every(([key, expected]) => {
      const actual = document[key];
      if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
        if (Object.hasOwn(expected, '$lt')) {
          return actual < expected.$lt;
        }
        if (Object.hasOwn(expected, '$in')) {
          return expected.$in.includes(actual);
        }
      }
      if (expected === null) {
        return actual == null;
      }
      return String(actual) === String(expected);
    });
  }

  function applyUpdate(document, update) {
    Object.assign(document, update.$set || {});
    for (const field of Object.keys(update.$unset || {})) {
      delete document[field];
    }
    for (const [field, amount] of Object.entries(update.$inc || {})) {
      document[field] = (document[field] || 0) + amount;
    }
  }

  function makeModel(modelName) {
    const collection = () => state[modelName];
    return {
      findOne(filter) {
        return query(`${modelName}.findOne`, () => {
          const found = collection().find((document) =>
            matches(document, filter),
          );
          if (
            modelName === 'services' &&
            deactivateAfterActiveReadPending &&
            filter.isActive === true
          ) {
            deactivateAfterActiveReadPending = false;
            const service = collection().find(
              (document) => String(document._id) === String(filter._id),
            );
            if (service) {
              service.isActive = false;
            }
          }
          return (
            found ||
            (modelName === 'tokens'
              ? externalTokens.find((document) => matches(document, filter))
              : null) ||
            null
          );
        });
      },
      findById(id) {
        return query(`${modelName}.findById`, () =>
          collection().find((document) => String(document._id) === String(id)) ||
          null,
        );
      },
      find(filter) {
        return query(`${modelName}.find`, () =>
          collection().filter((document) => matches(document, filter)),
        );
      },
      countDocuments(filter) {
        return query(`${modelName}.countDocuments`, () =>
          collection().filter((document) => matches(document, filter)).length,
        );
      },
      findOneAndUpdate(filter, update, options = {}) {
        const result = query(`${modelName}.findOneAndUpdate`, () => {
          if (
            modelName === 'counters' &&
            counterReleaseFailurePending &&
            update.$set?.currentToken === null
          ) {
            counterReleaseFailurePending = false;
            return null;
          }

          let matchesFilter = collection().filter((document) =>
            matches(document, filter),
          );
          if (options.sort) {
            matchesFilter = matchesFilter.sort((left, right) => {
              const byNumber = left.number - right.number;
              return byNumber || String(left._id).localeCompare(String(right._id));
            });
          }
          const document = matchesFilter[0];
          if (!document) {
            return null;
          }
          applyUpdate(document, update);
          return document;
        });
        if (options.session) {
          result.session(options.session);
        }
        return result;
      },
      async updateOne(filter, update, options = {}) {
        recordSession(`${modelName}.updateOne`, options.session);
        const document = collection().find((item) => matches(item, filter));
        if (!document && options.upsert) {
          if (modelName === 'sequences') {
            const inserted = {
              ...filter,
              value: update.$setOnInsert?.value || 0,
            };
            collection().push(inserted);
            if (sequenceRacePending) {
              sequenceRacePending = false;
              throw Object.assign(new Error('duplicate key'), { code: 11000 });
            }
            return { upsertedCount: 1 };
          }
          return { upsertedCount: 0 };
        }
        if (!document) {
          return { matchedCount: 0 };
        }
        applyUpdate(document, update);
        return { matchedCount: 1 };
      },
      async updateMany(filter, update, options = {}) {
        recordSession(`${modelName}.updateMany`, options.session);
        const documents = collection().filter((item) => matches(item, filter));
        for (const document of documents) {
          applyUpdate(document, update);
        }
        return { modifiedCount: documents.length };
      },
      async create(documents, options = {}) {
        recordSession(`${modelName}.create`, options.session);
        if (transientPending) {
          transientPending = false;
          const error = new Error('transient transaction');
          error.hasErrorLabel = (label) => label === 'TransientTransactionError';
          throw error;
        }
        if (tokenDuplicatePending) {
          tokenDuplicatePending = false;
          externalTokens.push({
            _id: 'raced-token',
            ...documents[0],
          });
          throw Object.assign(new Error('duplicate key'), { code: 11000 });
        }
        const created = documents.map((document) => ({
          _id: `token-${++tokenId}`,
          ...document,
        }));
        for (const document of created) {
          if (
            collection().some(
              (existing) =>
                String(existing.customer) === String(document.customer) &&
                String(existing.service) === String(document.service) &&
                existing.businessDate === document.businessDate,
            ) ||
            collection().some(
              (existing) =>
                String(existing.service) === String(document.service) &&
                existing.businessDate === document.businessDate &&
                existing.number === document.number,
            )
          ) {
            throw Object.assign(new Error('duplicate key'), { code: 11000 });
          }
          collection().push(document);
        }
        return created;
      },
    };
  }

  const models = {
    services: makeModel('services'),
    counters: makeModel('counters'),
    tokens: makeModel('tokens'),
    sequences: makeModel('sequences'),
  };

  const database = {
    async startSession() {
      const session = {
        async withTransaction(callback) {
          const previous = transactionTail;
          let release;
          transactionTail = new Promise((resolve) => {
            release = resolve;
          });
          await previous;
          let attempts = 0;

          try {
            while (true) {
              attempts += 1;
              transactionAttempts += 1;
              const snapshot = structuredClone(state);
              let result;
              try {
                result = await transactionContext.run(
                  session,
                  () => callback(session),
                );
                while (true) {
                  try {
                    if (unknownCommitPending) {
                      unknownCommitPending = false;
                      const commitError = new Error(
                        'unknown transaction commit result',
                      );
                      commitError.hasErrorLabel = (label) =>
                        label === 'UnknownTransactionCommitResult';
                      throw commitError;
                    }
                    return result;
                  } catch (commitError) {
                    if (
                      !commitError.hasErrorLabel?.(
                        'UnknownTransactionCommitResult',
                      )
                    ) {
                      throw commitError;
                    }
                    unknownCommitRetries += 1;
                  }
                }
              } catch (error) {
                state = snapshot;
                if (
                  error.hasErrorLabel?.('TransientTransactionError') &&
                  attempts < 3
                ) {
                  continue;
                }
                throw error;
              }
            }
          } finally {
            release();
          }
        },
        async endSession() {},
      };
      return session;
    },
  };

  return {
    database,
    models,
    transactionOperations,
    getState: () => state,
    getTransactionAttempts: () => transactionAttempts,
    getExternalTokens: () => externalTokens,
    getUnknownCommitRetries: () => unknownCommitRetries,
    createService() {
      return createQueueService({
        database,
        counterModel: models.counters,
        serviceModel: models.services,
        tokenModel: models.tokens,
        sequenceModel: models.sequences,
      });
    },
  };
}

function queueDate() {
  return new Date('2026-12-18T18:30:00.000Z');
}

test('concurrent token requests are idempotent and allocate unique daily numbers', async () => {
  const memory = makeMemoryDatabase({
    services: [{ _id: 'service-1', isActive: true }],
  });
  const queue = memory.createService();
  const now = queueDate();

  const results = await Promise.all([
    queue.createToken('customer-1', 'service-1', now),
    queue.createToken('customer-1', 'service-1', now),
    queue.createToken('customer-2', 'service-1', now),
  ]);
  const tokens = memory.getState().tokens;

  assert.equal(tokens.length, 2);
  assert.deepEqual(tokens.map((token) => token.number).sort(), [1, 2]);
  assert.equal(results.filter((result) => result.created).length, 2);
  assert.equal(
    results[0].token._id,
    results[1].token._id,
  );
  assert.equal(memory.getState().sequences[0].value, 2);
  assert.ok(memory.transactionOperations.length > 0);
  assert.ok(memory.transactionOperations.includes('services.findOneAndUpdate'));
});

test('token creation rechecks service activity transactionally after its preflight read', async () => {
  const memory = makeMemoryDatabase({
    services: [{ _id: 'service-1', isActive: true }],
    deactivateAfterActiveRead: true,
  });

  await assert.rejects(
    memory
      .createService()
      .createToken('customer-1', 'service-1', queueDate()),
    (error) => error.name === 'QueueError' && error.status === 404,
  );
  assert.equal(memory.getState().services[0].isActive, false);
  assert.equal(memory.getState().tokens.length, 0);
  assert.equal(memory.getState().sequences[0].value, 0);
});

test('duplicate daily requests return the existing token even if the service is now inactive', async () => {
  const memory = makeMemoryDatabase({
    services: [{ _id: 'service-1', isActive: false }],
    tokens: [
      {
        _id: 'existing-token',
        customer: 'customer-1',
        service: 'service-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'WAITING',
      },
    ],
  });
  const result = await memory
    .createService()
    .createToken('customer-1', 'service-1', queueDate());

  assert.equal(result.created, false);
  assert.equal(result.token._id, 'existing-token');
  assert.equal(memory.getState().tokens.length, 1);
});

test('sequence initialization duplicate and transient transaction errors recover safely', async () => {
  const memory = makeMemoryDatabase({
    services: [{ _id: 'service-1', isActive: true }],
    sequenceInitRace: true,
    transientIncrement: true,
    unknownCommit: true,
  });
  const queue = memory.createService();
  const result = await queue.createToken('customer-1', 'service-1', queueDate());

  assert.equal(result.created, true);
  assert.equal(result.token.number, 1);
  assert.equal(memory.getState().tokens.length, 1);
  assert.equal(memory.getState().sequences[0].value, 1);
  assert.ok(memory.getTransactionAttempts() >= 2);
  assert.equal(memory.getUnknownCommitRetries(), 1);
});

test('duplicate-key token races return the winning token without consuming a number', async () => {
  const memory = makeMemoryDatabase({
    services: [{ _id: 'service-1', isActive: true }],
    tokenDuplicateRace: true,
  });
  const result = await memory
    .createService()
    .createToken('customer-1', 'service-1', queueDate());

  assert.equal(result.created, false);
  assert.equal(result.token._id, 'raced-token');
  assert.equal(memory.getState().tokens.length, 0);
  assert.equal(memory.getState().sequences[0].value, 0);
});

test('call-next claims the FIFO token and prevents two active assignments to one counter', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      {
        _id: 'counter-1',
        service: 'service-1',
        isActive: true,
        currentToken: null,
      },
    ],
    tokens: [3, 1, 2].map((number) => ({
      _id: `token-${number}`,
      customer: `customer-${number}`,
      service: 'service-1',
      businessDate: '2026-12-19',
      number,
      status: 'WAITING',
      counter: null,
    })),
  });
  const queue = memory.createService();
  const assigned = await Promise.allSettled([
    queue.callNext('counter-1', queueDate()),
    queue.callNext('counter-1', queueDate()),
  ]);

  assert.equal(assigned.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(assigned.filter((result) => result.status === 'rejected').length, 1);
  assert.equal(memory.getState().counters[0].currentToken, 'token-1');
  assert.equal(
    memory.getState().tokens.filter((token) => token.status === 'CALLED').length,
    1,
  );

  await queue.transitionToken('counter-1', 'token-1', 'SERVING', queueDate());
  await queue.transitionToken('counter-1', 'token-1', 'COMPLETED', queueDate());
  const next = await queue.callNext('counter-1', queueDate());
  assert.equal(next.number, 2);
});

test('unknown commit result retries commit without replaying call-next', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      {
        _id: 'counter-1',
        service: 'service-1',
        isActive: true,
        currentToken: null,
      },
    ],
    tokens: [
      {
        _id: 'token-1',
        customer: 'customer-1',
        service: 'service-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'WAITING',
      },
    ],
    unknownCommit: true,
  });

  const token = await memory.createService().callNext('counter-1', queueDate());
  const state = memory.getState();

  assert.equal(token._id, 'token-1');
  assert.equal(memory.getTransactionAttempts(), 1);
  assert.equal(memory.getUnknownCommitRetries(), 1);
  assert.equal(state.tokens.length, 1);
  assert.equal(state.tokens[0].status, 'CALLED');
  assert.equal(state.counters[0].currentToken, 'token-1');
});

test('invalid status transitions do not change token or counter state', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      {
        _id: 'counter-1',
        service: 'service-1',
        isActive: true,
        currentToken: 'token-1',
      },
    ],
    tokens: [
      {
        _id: 'token-1',
        customer: 'customer-1',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'WAITING',
      },
    ],
  });

  await assert.rejects(
    memory.createService().transitionToken(
      'counter-1',
      'token-1',
      'COMPLETED',
      queueDate(),
    ),
    (error) => error.name === 'QueueError' && error.status === 409,
  );
  assert.equal(memory.getState().tokens[0].status, 'WAITING');
  assert.equal(memory.getState().counters[0].currentToken, 'token-1');
});

test('staff recovery skips an abandoned serving token and releases its counter atomically', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      {
        _id: 'counter-1',
        service: 'service-1',
        isActive: true,
        currentToken: 'token-1',
      },
    ],
    tokens: [
      {
        _id: 'token-1',
        customer: 'customer-1',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'SERVING',
        servingAt: new Date('2026-12-19T02:00:00.000Z'),
      },
    ],
  });
  const now = queueDate();
  const recovered = await memory
    .createService()
    .recoverServingToken('counter-1', 'token-1', 'staff-1', ' customer absent ', now);
  const state = memory.getState();

  assert.equal(recovered.status, 'SKIPPED');
  assert.equal(recovered.skippedAt, now);
  assert.deepEqual(recovered.recovery, {
    by: 'staff-1',
    at: now,
    reason: 'customer absent',
  });
  assert.equal(state.counters[0].currentToken, null);
  assert.equal(state.tokens[0].servingAt.toISOString(), '2026-12-19T02:00:00.000Z');
  assert.ok(memory.transactionOperations.includes('tokens.findOneAndUpdate'));
  assert.ok(memory.transactionOperations.includes('counters.findOneAndUpdate'));
});

test('serving-token recovery rejects invalid reasons and stale assignments', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      {
        _id: 'counter-1',
        service: 'service-1',
        isActive: true,
        currentToken: 'token-1',
      },
    ],
    tokens: [
      {
        _id: 'token-1',
        customer: 'customer-1',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'CALLED',
      },
    ],
  });
  const queue = memory.createService();

  await assert.rejects(
    queue.recoverServingToken('counter-1', 'token-1', 'staff-1', '  ', queueDate()),
    (error) => error.name === 'QueueError' && error.status === 400,
  );
  await assert.rejects(
    queue.recoverServingToken(
      'counter-1',
      'token-1',
      'staff-1',
      'customer absent',
      queueDate(),
    ),
    (error) => error.name === 'QueueError' && error.status === 409,
  );
  assert.equal(memory.getState().tokens[0].status, 'CALLED');
  assert.equal(memory.getState().counters[0].currentToken, 'token-1');
});

test('serving-token recovery rolls back when the counter slot cannot be released', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      {
        _id: 'counter-1',
        service: 'service-1',
        isActive: true,
        currentToken: 'token-1',
      },
    ],
    tokens: [
      {
        _id: 'token-1',
        customer: 'customer-1',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'SERVING',
      },
    ],
    counterReleaseFailure: true,
  });

  await assert.rejects(
    memory
      .createService()
      .recoverServingToken(
        'counter-1',
        'token-1',
        'staff-1',
        'customer absent',
        queueDate(),
      ),
    (error) => error.name === 'QueueError' && error.status === 409,
  );
  assert.equal(memory.getState().tokens[0].status, 'SERVING');
  assert.equal(memory.getState().counters[0].currentToken, 'token-1');
});

test('customer queue view computes people ahead and estimated wait without crossing ownership', async () => {
  const memory = makeMemoryDatabase({
    services: [
      {
        _id: 'service-1',
        isActive: true,
        averageServiceTime: 12,
      },
    ],
    counters: [
      { _id: 'counter-1', service: 'service-1', isActive: true, currentToken: 'token-2' },
      { _id: 'counter-2', service: 'service-1', isActive: true, currentToken: null },
    ],
    tokens: [
      {
        _id: 'token-1',
        customer: 'customer-1',
        service: 'service-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'WAITING',
      },
      {
        _id: 'token-2',
        customer: 'customer-2',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-19',
        number: 2,
        status: 'SERVING',
      },
      {
        _id: 'token-3',
        customer: 'customer-3',
        service: 'service-1',
        businessDate: '2026-12-19',
        number: 3,
        status: 'WAITING',
      },
    ],
  });
  const result = await memory
    .createService()
    .getTokenDetails('token-3', 'customer-3', queueDate());

  assert.equal(result.peopleAhead, 2);
  assert.equal(result.estimatedWaitingMinutes, 12);
  await assert.rejects(
    memory
      .createService()
      .getTokenDetails('token-3', 'another-customer', queueDate()),
    (error) => error.name === 'QueueError' && error.status === 404,
  );
});

test('lazy expiry releases every matching prior-day called counter in one transaction', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      { _id: 'counter-1', service: 'service-1', isActive: true, currentToken: 'old-1' },
      { _id: 'counter-2', service: 'service-1', isActive: true, currentToken: 'new-token' },
      { _id: 'counter-3', service: 'service-1', isActive: true, currentToken: 'serving' },
      { _id: 'counter-4', service: 'service-1', isActive: true, currentToken: null },
    ],
    tokens: [
      {
        _id: 'old-1',
        customer: 'customer-1',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-18',
        number: 1,
        status: 'CALLED',
      },
      {
        _id: 'old-2',
        customer: 'customer-2',
        service: 'service-1',
        counter: 'counter-2',
        businessDate: '2026-12-18',
        number: 2,
        status: 'CALLED',
      },
      {
        _id: 'old-3',
        customer: 'customer-3',
        service: 'service-1',
        counter: null,
        businessDate: '2026-12-18',
        number: 3,
        status: 'WAITING',
      },
      {
        _id: 'serving',
        customer: 'customer-4',
        service: 'service-1',
        counter: 'counter-3',
        businessDate: '2026-12-18',
        number: 4,
        status: 'SERVING',
      },
    ],
  });

  await assert.rejects(
    memory.createService().callNext('counter-4', queueDate()),
    (error) => error.name === 'QueueError' && error.status === 404,
  );

  const state = memory.getState();
  assert.equal(state.tokens.find((token) => token._id === 'old-1').status, 'EXPIRED');
  assert.equal(state.tokens.find((token) => token._id === 'old-2').status, 'EXPIRED');
  assert.equal(state.tokens.find((token) => token._id === 'old-3').status, 'EXPIRED');
  assert.equal(state.tokens.find((token) => token._id === 'serving').status, 'SERVING');
  assert.equal(state.counters.find((counter) => counter._id === 'counter-1').currentToken, null);
  assert.equal(
    state.counters.find((counter) => counter._id === 'counter-2').currentToken,
    'new-token',
  );
  assert.equal(
    state.counters.find((counter) => counter._id === 'counter-3').currentToken,
    'serving',
  );
  assert.ok(
    memory.transactionOperations.includes('counters.updateOne') &&
      memory.transactionOperations.includes('tokens.updateMany'),
  );
});

test('call-next reuses a counter after expiring its prior-day called token', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      { _id: 'counter-1', service: 'service-1', isActive: true, currentToken: 'old-token' },
    ],
    tokens: [
      {
        _id: 'old-token',
        customer: 'customer-1',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-18',
        number: 1,
        status: 'CALLED',
      },
      {
        _id: 'today-token',
        customer: 'customer-2',
        service: 'service-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'WAITING',
      },
    ],
  });

  const result = await memory.createService().callNext('counter-1', queueDate());
  const state = memory.getState();

  assert.equal(result._id, 'today-token');
  assert.equal(state.tokens.find((token) => token._id === 'old-token').status, 'EXPIRED');
  assert.equal(state.counters[0].currentToken, 'today-token');
});

test('lazy expiry racing a prior-day status transition cannot leave a counter occupied', async () => {
  const memory = makeMemoryDatabase({
    counters: [
      { _id: 'counter-1', service: 'service-1', isActive: true, currentToken: 'old-token' },
      { _id: 'counter-2', service: 'service-1', isActive: true, currentToken: null },
    ],
    tokens: [
      {
        _id: 'old-token',
        customer: 'customer-1',
        service: 'service-1',
        counter: 'counter-1',
        businessDate: '2026-12-18',
        number: 1,
        status: 'CALLED',
      },
    ],
  });
  const queue = memory.createService();
  const results = await Promise.allSettled([
    queue.transitionToken('counter-1', 'old-token', 'SERVING', queueDate()),
    queue.callNext('counter-2', queueDate()),
  ]);

  assert.ok(results.every((result) => result.status === 'rejected'));
  assert.equal(memory.getState().tokens[0].status, 'EXPIRED');
  assert.equal(memory.getState().counters[0].currentToken, null);
});

test('queue API enforces customer ownership and role restrictions with JSON errors', async () => {
  const originals = {
    findById: User.findById,
    createToken: queueService.createToken,
    getTokenDetails: queueService.getTokenDetails,
    callNext: queueService.callNext,
    recoverServingToken: queueService.recoverServingToken,
  };
  let authenticatedRole = 'CUSTOMER';
  let receivedCustomerId;
  User.findById = async (id) => ({ _id: id, role: authenticatedRole });
  queueService.createToken = async (customerId, serviceId) => {
    receivedCustomerId = String(customerId);
    return {
      created: true,
      token: {
        _id: 'token-1',
        customer: customerId,
        service: serviceId,
        businessDate: '2026-12-19',
        number: 1,
        status: 'WAITING',
      },
    };
  };
  queueService.getTokenDetails = async (_tokenId, customerId) => {
    receivedCustomerId = String(customerId);
    return {
      token: {
        _id: 'token-1',
        customer: customerId,
        service: 'service-1',
        businessDate: '2026-12-19',
        number: 1,
        status: 'WAITING',
      },
      peopleAhead: 2,
      estimatedWaitingMinutes: 24,
    };
  };
  queueService.callNext = async () => {
    throw new QueueError(409, 'Counter already has an active token.');
  };
  queueService.recoverServingToken = async (_counterId, _tokenId, staffId) => ({
    _id: 'token-1',
    service: 'service-1',
    counter: 'counter-1',
    status: 'SKIPPED',
    recovery: { by: staffId, reason: 'customer absent' },
  });

  try {
    const token = jwt.sign({}, getJwtSecret(), {
      subject: 'user-customer',
      expiresIn: '1h',
    });
    const createResponse = await fetch(`${baseUrl}/api/queue/tokens`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ serviceId: '507f1f77bcf86cd799439011' }),
    });
    assert.equal(createResponse.status, 201);
    assert.equal(receivedCustomerId, 'user-customer');

    const detailsResponse = await fetch(`${baseUrl}/api/queue/tokens/507f1f77bcf86cd799439013`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(detailsResponse.status, 200);
    assert.equal((await detailsResponse.json()).peopleAhead, 2);
    assert.equal(receivedCustomerId, 'user-customer');

    authenticatedRole = 'STAFF';
    const staffToken = jwt.sign({}, getJwtSecret(), {
      subject: 'user-staff',
      expiresIn: '1h',
    });
    const customerOnly = await fetch(`${baseUrl}/api/queue/tokens`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${staffToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ serviceId: '507f1f77bcf86cd799439011' }),
    });
    assert.equal(customerOnly.status, 403);

    const conflictResponse = await fetch(
      `${baseUrl}/api/queue/counters/507f1f77bcf86cd799439012/call-next`,
      { method: 'POST', headers: { authorization: `Bearer ${staffToken}` } },
    );
    assert.equal(conflictResponse.status, 409);
    assert.deepEqual(await conflictResponse.json(), {
      error: 'Counter already has an active token.',
    });

    const recoveryResponse = await fetch(
      `${baseUrl}/api/queue/counters/507f1f77bcf86cd799439012/tokens/507f1f77bcf86cd799439013/recover`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${staffToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'customer absent' }),
      },
    );
    assert.equal(recoveryResponse.status, 200);
    const recoveryBody = await recoveryResponse.text();
    assert.match(recoveryBody, /"status":"SKIPPED"/);
    assert.doesNotMatch(recoveryBody, /recovery|staffId/);

    const invalidRecovery = await fetch(
      `${baseUrl}/api/queue/counters/507f1f77bcf86cd799439012/tokens/507f1f77bcf86cd799439013/recover`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${staffToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: ' ', extra: true }),
      },
    );
    assert.equal(invalidRecovery.status, 400);

    authenticatedRole = 'ADMIN';
    const adminToken = jwt.sign({}, getJwtSecret(), {
      subject: 'user-admin',
      expiresIn: '1h',
    });
    const adminRecovery = await fetch(
      `${baseUrl}/api/queue/counters/507f1f77bcf86cd799439012/tokens/507f1f77bcf86cd799439013/recover`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${adminToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'customer absent' }),
      },
    );
    assert.equal(adminRecovery.status, 403);
  } finally {
    User.findById = originals.findById;
    queueService.createToken = originals.createToken;
    queueService.getTokenDetails = originals.getTokenDetails;
    queueService.callNext = originals.callNext;
    queueService.recoverServingToken = originals.recoverServingToken;
  }
});

test('admin counter APIs cannot deactivate, reassign, or delete an occupied counter', async () => {
  const originals = {
    userFindById: User.findById,
    mongooseStartSession: mongoose.startSession,
    counterFindById: Counter.findById,
    counterFindOneAndUpdate: Counter.findOneAndUpdate,
    counterFindOneAndDelete: Counter.findOneAndDelete,
  };
  User.findById = async (id) => ({ _id: id, role: 'ADMIN' });
  mongoose.startSession = async () => sessionStub();
  Counter.findById = () => queryStub({
    _id: '507f1f77bcf86cd799439012',
    service: '507f1f77bcf86cd799439011',
    isActive: true,
    currentToken: 'assigned-token',
  });
  Counter.findOneAndUpdate = () => queryStub(null);
  Counter.findOneAndDelete = async () => {
    throw new Error('must not update occupied counter');
  };

  try {
    const token = jwt.sign({}, getJwtSecret(), {
      subject: 'user-admin',
      expiresIn: '1h',
    });
    const headers = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    };
    const patchResponse = await fetch(
      `${baseUrl}/api/counters/507f1f77bcf86cd799439012`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ isActive: false }),
      },
    );
    const deleteResponse = await fetch(
      `${baseUrl}/api/counters/507f1f77bcf86cd799439012`,
      { method: 'DELETE', headers },
    );

    assert.equal(patchResponse.status, 409);
    assert.equal(deleteResponse.status, 409);
  } finally {
    User.findById = originals.userFindById;
    mongoose.startSession = originals.mongooseStartSession;
    Counter.findById = originals.counterFindById;
    Counter.findOneAndUpdate = originals.counterFindOneAndUpdate;
    Counter.findOneAndDelete = originals.counterFindOneAndDelete;
  }
});

test('service deactivation preserves queue token references', async () => {
  const originals = {
    userFindById: User.findById,
    serviceFindByIdAndUpdate: Service.findByIdAndUpdate,
  };
  const service = { _id: '507f1f77bcf86cd799439011', isActive: true };
  const historicalToken = {
    _id: 'token-1',
    service: service._id,
    status: 'COMPLETED',
  };
  User.findById = async (id) => ({ _id: id, role: 'ADMIN' });
  Service.findByIdAndUpdate = async (id, update) => {
    assert.deepEqual(update, { $set: { isActive: false } });
    service.isActive = update.$set.isActive;
    return service;
  };

  try {
    const token = jwt.sign({}, getJwtSecret(), {
      subject: 'user-admin',
      expiresIn: '1h',
    });
    const response = await fetch(
      `${baseUrl}/api/services/507f1f77bcf86cd799439011`,
      { method: 'DELETE', headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { message: 'Service deactivated.' });
    assert.equal(service.isActive, false);
    assert.equal(historicalToken.service, service._id);
  } finally {
    User.findById = originals.userFindById;
    Service.findByIdAndUpdate = originals.serviceFindByIdAndUpdate;
  }
});
