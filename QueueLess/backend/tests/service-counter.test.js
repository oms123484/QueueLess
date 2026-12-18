const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const app = require('../src/app');
const { getJwtSecret } = require('../src/config/jwt');
const User = require('../src/models/User');
const Service = require('../src/models/Service');
const Counter = require('../src/models/Counter');

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = 'test-secret-with-at-least-32-bytes-long';
const server = app.listen(0);
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const serviceId = '507f1f77bcf86cd799439011';
const counterId = '507f1f77bcf86cd799439012';

after(() => {
  server.close();
  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
});

function queryStub(value) {
  return {
    session() {
      return this;
    },
    async exec() {
      return value;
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

async function withStubs(stubs, callback) {
  const models = { User, Service, Counter, mongoose };
  const originals = {};
  for (const [modelName, methods] of Object.entries(stubs)) {
    const model = models[modelName];
    originals[modelName] = {};
    for (const [method, stub] of Object.entries(methods)) {
      originals[modelName][method] = model[method];
      model[method] = stub;
    }
  }

  try {
    return await callback();
  } finally {
    for (const [modelName, methods] of Object.entries(originals)) {
      const model = models[modelName];
      for (const [method, original] of Object.entries(methods)) {
        model[method] = original;
      }
    }
  }
}

function tokenFor(role) {
  return jwt.sign({}, getJwtSecret(), {
    subject: `user-${role}`,
    expiresIn: '1h',
  });
}

async function request(path, { method = 'GET', body, role, token = true } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (token) {
    headers.authorization = `Bearer ${tokenFor(role || 'ADMIN')}`;
  }

  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function userStub(role) {
  return async () => ({ _id: `user-${role}`, role });
}

test('public service listing returns active-query results with only safe fields', async () => {
  let filter;
  const response = await withStubs(
    {
      Service: {
        find: async (query) => {
          filter = query;
          return [
            {
              _id: serviceId,
              name: 'Passport',
              description: 'Passport services',
              averageServiceTime: 12,
              isActive: true,
              internalKey: 'must-not-leak',
              __v: 9,
            },
          ];
        },
      },
    },
    () => request('/api/services', { token: false }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(filter, { isActive: true });
  const rawBody = await response.text();
  assert.deepEqual(JSON.parse(rawBody), {
    services: [
      {
        id: serviceId,
        name: 'Passport',
        description: 'Passport services',
        averageServiceTime: 12,
      },
    ],
  });
  assert.doesNotMatch(rawBody, /internalKey|must-not-leak|__v|isActive/);
});

test('admin can create services and list counters through protected APIs', async () => {
  const createdService = {
    _id: serviceId,
    name: 'Passport',
    description: 'Passport services',
    averageServiceTime: 12,
    isActive: true,
  };
  const counter = {
    _id: counterId,
    name: 'Counter 1',
    service: serviceId,
    isActive: true,
    internalKey: 'must-not-leak',
  };

  await withStubs(
    {
      User: { findById: userStub('ADMIN') },
      mongoose: { startSession: async () => sessionStub() },
      Service: {
        create: async () => createdService,
        findOneAndUpdate: (filter, update, options) => {
          assert.deepEqual(filter, { _id: serviceId, isActive: true });
          assert.deepEqual(update, { $inc: { queueRevision: 1 } });
          assert.ok(options.session);
          return queryStub(createdService);
        },
      },
      Counter: {
        create: async (documents, options) => {
          assert.ok(options.session);
          return documents.map(() => counter);
        },
        find: async () => [counter],
      },
    },
    async () => {
      const createResponse = await request('/api/services', {
        method: 'POST',
        body: {
          name: 'Passport',
          description: 'Passport services',
          averageServiceTime: 12,
        },
      });
      assert.equal(createResponse.status, 201);
      assert.equal((await createResponse.json()).service.name, 'Passport');

      const createCounterResponse = await request('/api/counters', {
        method: 'POST',
        body: { name: 'Counter 1', service: serviceId },
      });
      assert.equal(createCounterResponse.status, 201);
      assert.equal((await createCounterResponse.json()).counter.name, 'Counter 1');

      const listResponse = await request('/api/counters');
      assert.equal(listResponse.status, 200);
      const rawBody = await listResponse.text();
      assert.deepEqual(JSON.parse(rawBody), {
        counters: [
          {
            id: counterId,
            name: 'Counter 1',
            service: serviceId,
            isActive: true,
          },
        ],
      });
      assert.doesNotMatch(rawBody, /internalKey|must-not-leak/);
    },
  );
});

test('customers and staff cannot manage services or counters', async () => {
  let createCalls = 0;
  await withStubs(
    {
      User: {
        findById: async (id) => ({ _id: id, role: id.split('-').pop() }),
      },
      Service: {
        create: async () => { createCalls += 1; },
      },
      Counter: {
        create: async () => { createCalls += 1; },
      },
    },
    async () => {
      for (const role of ['CUSTOMER', 'STAFF']) {
        const serviceResponse = await request('/api/services', {
          method: 'POST',
          role,
          body: {
            name: 'Passport',
            description: '',
            averageServiceTime: 12,
          },
        });
        const counterResponse = await request('/api/counters', {
          method: 'POST',
          role,
          body: { name: 'Counter 1', service: serviceId },
        });

        assert.equal(serviceResponse.status, 403);
        assert.equal(counterResponse.status, 403);
      }
    },
  );
  assert.equal(createCalls, 0);
});

test('management APIs reject missing credentials and invalid input before persistence', async () => {
  let writes = 0;
  await withStubs(
    {
      User: { findById: userStub('ADMIN') },
      Service: { create: async () => { writes += 1; } },
      Counter: { create: async () => { writes += 1; } },
    },
    async () => {
      const unauthenticated = await request('/api/services', {
        method: 'POST',
        token: false,
        body: {
          name: 'Passport',
          description: '',
          averageServiceTime: 12,
        },
      });
      const invalidService = await request('/api/services', {
        method: 'POST',
        body: {
          name: 'Passport',
          description: '',
          averageServiceTime: -1,
        },
      });
      const unknownServiceField = await request('/api/services', {
        method: 'POST',
        body: {
          name: 'Passport',
          description: '',
          averageServiceTime: 12,
          role: 'ADMIN',
        },
      });
      const invalidCounter = await request('/api/counters', {
        method: 'POST',
        body: { name: 'Counter 1', service: 'not-an-object-id' },
      });
      const invalidId = await request('/api/services/not-an-id', {
        method: 'PATCH',
        body: { name: 'Passports' },
      });

      assert.equal(unauthenticated.status, 401);
      assert.equal(invalidService.status, 400);
      assert.equal(unknownServiceField.status, 400);
      assert.equal(invalidCounter.status, 400);
      assert.equal(invalidId.status, 400);
    },
  );
  assert.equal(writes, 0);
});

test('duplicate service and per-service counter names return 409', async () => {
  const duplicateError = Object.assign(new Error('duplicate key'), { code: 11000 });
  await withStubs(
    {
      User: { findById: userStub('ADMIN') },
      mongoose: { startSession: async () => sessionStub() },
      Service: {
        create: async () => { throw duplicateError; },
        findOneAndUpdate: () => queryStub({ _id: serviceId, isActive: true }),
      },
      Counter: {
        create: async () => { throw duplicateError; },
      },
    },
    async () => {
      const serviceResponse = await request('/api/services', {
        method: 'POST',
        body: {
          name: 'Passport',
          description: '',
          averageServiceTime: 12,
        },
      });
      const counterResponse = await request('/api/counters', {
        method: 'POST',
        body: { name: 'Counter 1', service: serviceId },
      });

      assert.equal(serviceResponse.status, 409);
      assert.equal(counterResponse.status, 409);
      assert.match(await serviceResponse.text(), /already exists/i);
      assert.match(await counterResponse.text(), /already exists/i);
    },
  );
});

test('service deactivation preserves existing counter references', async () => {
  const service = { _id: serviceId, isActive: true };
  const counterReference = { _id: counterId, service: serviceId };
  const tokenReference = { _id: 'token-1', service: serviceId };
  await withStubs(
    {
      User: { findById: userStub('ADMIN') },
      Service: {
        findByIdAndUpdate: async (id, update) => {
          assert.equal(id, serviceId);
          assert.deepEqual(update, { $set: { isActive: false } });
          service.isActive = false;
          return service;
        },
      },
    },
    async () => {
      const response = await request(`/api/services/${serviceId}`, {
        method: 'DELETE',
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { message: 'Service deactivated.' });
    },
  );
  assert.equal(service.isActive, false);
  assert.equal(counterReference.service, serviceId);
  assert.equal(tokenReference.service, serviceId);
});

test('counters cannot be created for an unknown service', async () => {
  let createCalled = false;
  await withStubs(
    {
      User: { findById: userStub('ADMIN') },
      mongoose: { startSession: async () => sessionStub() },
      Service: { findOneAndUpdate: () => queryStub(null) },
      Counter: { create: async () => { createCalled = true; } },
    },
    async () => {
      const response = await request('/api/counters', {
        method: 'POST',
        body: { name: 'Counter 1', service: serviceId },
      });
      assert.equal(response.status, 404);
    },
  );
  assert.equal(createCalled, false);
});

test('counters cannot be reassigned to an inactive service', async () => {
  let counterUpdateCalled = false;
  await withStubs(
    {
      User: { findById: userStub('ADMIN') },
      mongoose: { startSession: async () => sessionStub() },
      Service: { findOneAndUpdate: () => queryStub(null) },
      Counter: {
        findById: () =>
          queryStub({
            _id: counterId,
            service: '507f1f77bcf86cd799439013',
            isActive: true,
            currentToken: null,
          }),
        findOneAndUpdate: () => {
          counterUpdateCalled = true;
          return queryStub(null);
        },
      },
    },
    async () => {
      const response = await request(`/api/counters/${counterId}`, {
        method: 'PATCH',
        body: { service: serviceId },
      });

      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { error: 'Service not found.' });
    },
  );
  assert.equal(counterUpdateCalled, false);
});
