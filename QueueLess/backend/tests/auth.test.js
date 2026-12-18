const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const { getJwtSecret } = require('../src/config/jwt');
const {
  verifyLoginPassword,
  verifyPassword,
} = require('../src/auth/password');
const authenticate = require('../src/middleware/authenticate');
const authorize = require('../src/middleware/authorize');
const User = require('../src/models/User');

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = 'test-secret-with-at-least-32-bytes-long';

const server = app.listen(0);
const baseUrl = `http://127.0.0.1:${server.address().port}`;

after(() => {
  server.close();
  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
});

async function withUserStubs(stubs, callback) {
  const originals = {};
  for (const [method, stub] of Object.entries(stubs)) {
    originals[method] = User[method];
    User[method] = stub;
  }

  try {
    return await callback();
  } finally {
    for (const [method, original] of Object.entries(originals)) {
      User[method] = original;
    }
  }
}

async function postJson(path, body) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('registration always creates a CUSTOMER and returns only safe profile fields', async () => {
  let created;
  const response = await withUserStubs(
    {
      create: async (data) => {
        created = data;
        return {
          _id: 'customer-1',
          ...data,
          password: 'stored-hash-must-not-leak',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        };
      },
    },
    () =>
      postJson('/api/auth/register', {
        name: '  Test Customer ',
        email: 'Customer@Example.com ',
        password: 'customer-password',
        role: 'ADMIN',
      }),
  );

  assert.equal(response.status, 201);
  assert.equal(created.name, 'Test Customer');
  assert.equal(created.email, 'customer@example.com');
  assert.equal(created.role, 'CUSTOMER');
  const rawBody = await response.text();
  assert.deepEqual(Object.keys(JSON.parse(rawBody)).sort(), ['user']);
  assert.doesNotMatch(rawBody, /stored-hash|password/i);
});

test('registration validates input and suppresses sensitive data in errors', async () => {
  let createCalled = false;
  const invalidResponse = await withUserStubs(
    { create: async () => { createCalled = true; } },
    () => postJson('/api/auth/register', { name: 'A', email: 'bad', password: 'short' }),
  );
  assert.equal(invalidResponse.status, 400);
  assert.equal(createCalled, false);

  const errorResponse = await withUserStubs(
    {
      create: async () => {
        throw new Error('database error stored-hash-must-not-leak');
      },
    },
    () =>
      postJson('/api/auth/register', {
        name: 'Test User',
        email: 'test@example.com',
        password: 'customer-password',
      }),
  );
  assert.equal(errorResponse.status, 500);
  assert.doesNotMatch(await errorResponse.text(), /stored-hash|customer-password/i);
});

test('User save hook hashes passwords and verifies candidates', async () => {
  const password = 'customer-password';
  const user = new User({
    name: 'Test User',
    email: 'test@example.com',
    password,
    role: 'CUSTOMER',
  });
  await User.schema.s.hooks.execPre('save', user, []);

  const hash = user.password;
  assert.notEqual(hash, password);
  assert.equal(await user.verifyPassword(password), true);
  assert.equal(await verifyPassword('wrong-password', hash), false);
});

test('User JSON and object serialization omit password hashes', () => {
  const user = new User({
    name: 'Test User',
    email: 'test@example.com',
    password: 'stored-hash-must-not-leak',
    role: 'CUSTOMER',
  });

  assert.equal(user.toJSON().password, undefined);
  assert.equal(user.toObject().password, undefined);
  assert.doesNotMatch(JSON.stringify(user), /stored-hash-must-not-leak/);
});

test('login verifies credentials, signs a JWT, and excludes the password hash', async () => {
  const user = {
    _id: 'customer-2',
    name: 'Test User',
    email: 'test@example.com',
    role: 'CUSTOMER',
    password: 'stored-hash-must-not-leak',
    verifyPassword: async (password) => password === 'customer-password',
  };
  const response = await withUserStubs(
    {
      findOne: () => ({ select: async () => user }),
    },
    () =>
      postJson('/api/auth/login', {
        email: 'TEST@example.com',
        password: 'customer-password',
      }),
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(jwt.verify(body.token, getJwtSecret()).sub, 'customer-2');
  assert.equal(body.user.password, undefined);
  assert.doesNotMatch(JSON.stringify(body), /stored-hash|customer-password/i);
});

test('login rejects invalid credentials without returning sensitive data', async () => {
  const response = await withUserStubs(
    {
      findOne: () => ({
        select: async () => ({
          password: 'stored-hash-must-not-leak',
          verifyPassword: async () => false,
        }),
      }),
    },
    () =>
      postJson('/api/auth/login', {
        email: 'test@example.com',
        password: 'wrong-password',
      }),
  );

  assert.equal(response.status, 401);
  assert.doesNotMatch(await response.text(), /stored-hash|wrong-password/i);
});

test('login rejects passwords outside the registration byte limits before database access', async () => {
  let lookupCalled = false;
  await withUserStubs(
    {
      findOne: () => {
        lookupCalled = true;
      },
    },
    async () => {
      for (const password of ['short', 'p'.repeat(73)]) {
        const response = await postJson('/api/auth/login', {
          email: 'test@example.com',
          password,
        });
        assert.equal(response.status, 400);
        assert.doesNotMatch(await response.text(), new RegExp(password));
      }
    },
  );
  assert.equal(lookupCalled, false);
});

test('missing accounts still perform a dummy bcrypt comparison', async () => {
  const bcrypt = require('bcryptjs');
  const originalCompare = bcrypt.compare;
  let comparedHash;
  bcrypt.compare = async (password, hash) => {
    comparedHash = hash;
    return originalCompare(password, hash);
  };

  try {
    assert.equal(await verifyLoginPassword(null, 'customer-password'), false);
    assert.match(comparedHash, /^\$2[aby]\$/);
  } finally {
    bcrypt.compare = originalCompare;
  }
});

test('JWT_SECRET is required before token signing', async () => {
  const secret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'weak';
  assert.throws(getJwtSecret, { code: 'JWT_SECRET_CONFIG' });
  process.env.JWT_SECRET = 'a'.repeat(40);
  assert.throws(getJwtSecret, { code: 'JWT_SECRET_CONFIG' });
  delete process.env.JWT_SECRET;

  try {
    assert.throws(getJwtSecret, { code: 'JWT_SECRET_CONFIG' });
    const response = await withUserStubs(
      {
        findOne: () => ({
          select: async () => ({
            _id: 'customer-3',
            verifyPassword: async () => true,
          }),
        }),
      },
      () =>
        postJson('/api/auth/login', {
          email: 'test@example.com',
          password: 'customer-password',
        }),
    );
    assert.equal(response.status, 500);
    assert.match(await response.text(), /not configured/);
  } finally {
    process.env.JWT_SECRET = secret;
  }
});

test('Bearer JWT authenticates current user and rejects missing, invalid, and expired tokens', async () => {
  const user = {
    _id: 'customer-4',
    name: 'Test User',
    email: 'test@example.com',
    role: 'CUSTOMER',
    password: 'stored-hash-must-not-leak',
  };
  await withUserStubs(
    { findById: async () => user },
    async () => {
      const token = jwt.sign({}, getJwtSecret(), {
        subject: user._id,
        expiresIn: '1h',
      });
      const success = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(success.status, 200);
      const body = await success.text();
      assert.equal(JSON.parse(body).user.id, user._id);
      assert.doesNotMatch(body, /stored-hash/);

      for (const authorization of [
        undefined,
        'Bearer not-a-token',
        `Bearer ${jwt.sign({}, getJwtSecret(), {
          subject: user._id,
          expiresIn: -1,
        })}`,
      ]) {
        const headers = authorization ? { authorization } : {};
        const response = await fetch(`${baseUrl}/api/auth/me`, { headers });
        assert.equal(response.status, 401);
        assert.doesNotMatch(await response.text(), /stored-hash/);
      }
    },
  );
});

test('JWT_SECRET is required before token verification', async () => {
  const token = jwt.sign({}, process.env.JWT_SECRET, {
    subject: 'customer-5',
    expiresIn: '1h',
  });
  const secret = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;

  try {
    const response = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 500);
    assert.match(await response.text(), /not configured/);
  } finally {
    process.env.JWT_SECRET = secret;
  }
});

test('role authorization denies customers and permits STAFF and ADMIN', async () => {
  const protectedApp = express();
  protectedApp.get(
    '/staff',
    authenticate,
    authorize('STAFF', 'ADMIN'),
    (_req, res) => res.status(200).json({ status: 'ok' }),
  );
  const protectedServer = protectedApp.listen(0);
  const protectedUrl = `http://127.0.0.1:${protectedServer.address().port}/staff`;

  try {
    for (const [role, expectedStatus] of [
      ['CUSTOMER', 403],
      ['STAFF', 200],
      ['ADMIN', 200],
    ]) {
      await withUserStubs(
        {
          findById: async (id) => ({
            _id: id,
            role,
          }),
        },
        async () => {
          const token = jwt.sign({}, getJwtSecret(), {
            subject: `user-${role}`,
            expiresIn: '1h',
          });
          const response = await fetch(protectedUrl, {
            headers: { authorization: `Bearer ${token}` },
          });
          assert.equal(response.status, expectedStatus);
        },
      );
    }
  } finally {
    protectedServer.close();
  }
});

test('login requests are rate limited with a generic response', async () => {
  const statuses = await withUserStubs(
    {
      findOne: () => ({
        select: async () => ({
          verifyPassword: async () => false,
        }),
      }),
    },
    async () => {
      const results = [];
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const response = await postJson('/api/auth/login', {
          email: 'target@example.com',
          password: 'wrong-password',
        });
        results.push({
          status: response.status,
          body: await response.text(),
        });
      }
      return results;
    },
  );

  assert.ok(statuses.some((result) => result.status === 429));
  assert.ok(
    statuses
      .filter((result) => result.status === 429)
      .every((result) =>
        result.body.includes('Too many login attempts') &&
        !/password|target@example.com/i.test(result.body),
      ),
  );
});
