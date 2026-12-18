const assert = require('node:assert/strict');
const { test } = require('node:test');
const { bootstrapAdmin } = require('../scripts/bootstrapAdmin');

const validEnv = {
  MONGO_URI: 'mongodb://127.0.0.1:27017/queueless-test',
  BOOTSTRAP_ADMIN_NAME: 'Initial Admin',
  BOOTSTRAP_ADMIN_EMAIL: 'Admin@Example.com',
  BOOTSTRAP_ADMIN_PASSWORD: 'secure-bootstrap-password',
};

function dependencies({ adminExists = false, emailExists = false } = {}) {
  const state = {
    connectCalls: 0,
    disconnectCalls: 0,
    lock: null,
    createdUser: null,
  };
  const userModel = {
    async exists(query) {
      if (query.role === 'ADMIN') {
        return adminExists ? { _id: 'existing-admin' } : null;
      }
      if (query.email === 'admin@example.com') {
        return emailExists ? { _id: 'existing-user' } : null;
      }
      return null;
    },
    async create(user) {
      state.createdUser = user;
      return { _id: 'new-admin' };
    },
  };
  const connection = {
    collection(name) {
      assert.equal(name, 'adminBootstrapLocks');
      return {
        async insertOne(lock) {
          state.lock = lock;
          return { acknowledged: true };
        },
      };
    },
  };

  return {
    state,
    options: {
      env: validEnv,
      async connect() {
        state.connectCalls += 1;
      },
      userModel,
      connection,
      async disconnect() {
        state.disconnectCalls += 1;
      },
    },
  };
}

test('bootstrap validates environment variables before connecting', async () => {
  let connectCalled = false;
  await assert.rejects(
    bootstrapAdmin({
      env: { ...validEnv, BOOTSTRAP_ADMIN_PASSWORD: undefined },
      async connect() {
        connectCalled = true;
      },
      async disconnect() {},
    }),
    { message: 'Required admin bootstrap environment is invalid.' },
  );
  assert.equal(connectCalled, false);
});

test('bootstrap creates an ADMIN through User with normalized email and a one-time marker', async () => {
  const { options, state } = dependencies();
  await bootstrapAdmin(options);

  assert.equal(state.connectCalls, 1);
  assert.equal(state.disconnectCalls, 1);
  assert.equal(state.lock._id, 'initial-admin-account');
  assert.equal(state.createdUser.role, 'ADMIN');
  assert.equal(state.createdUser.name, 'Initial Admin');
  assert.equal(state.createdUser.email, 'admin@example.com');
  assert.equal(state.createdUser.password, validEnv.BOOTSTRAP_ADMIN_PASSWORD);
});

test('bootstrap refuses when an administrator already exists', async () => {
  const { options, state } = dependencies({ adminExists: true });

  await assert.rejects(bootstrapAdmin(options), {
    message: 'An administrator already exists.',
  });
  assert.equal(state.createdUser, null);
  assert.equal(state.disconnectCalls, 1);
});

test('bootstrap refuses to overwrite an existing account email', async () => {
  const { options, state } = dependencies({ emailExists: true });

  await assert.rejects(bootstrapAdmin(options), {
    message: 'An account already uses the bootstrap email.',
  });
  assert.equal(state.createdUser, null);
  assert.equal(state.disconnectCalls, 1);
});

test('bootstrap propagates a duplicate one-time marker without creating an account', async () => {
  const { options, state } = dependencies();
  options.connection.collection = () => ({
    async insertOne() {
      throw Object.assign(new Error('duplicate key'), { code: 11000 });
    },
  });

  await assert.rejects(bootstrapAdmin(options), { code: 11000 });
  assert.equal(state.createdUser, null);
  assert.equal(state.disconnectCalls, 1);
});
