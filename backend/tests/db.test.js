const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const { connectDB } = require('../src/config/db');
const app = require('../src/app');
const startServer = require('../src/server');

function withMongoUri(uri, callback) {
  const previousUri = process.env.MONGO_URI;

  if (uri === undefined) {
    delete process.env.MONGO_URI;
  } else {
    process.env.MONGO_URI = uri;
  }

  return Promise.resolve()
    .then(callback)
    .finally(() => {
      if (previousUri === undefined) {
        delete process.env.MONGO_URI;
      } else {
        process.env.MONGO_URI = previousUri;
      }
    });
}

test('connectDB uses MONGO_URI and returns the Mongoose connection', async () => {
  const originalConnect = mongoose.connect;
  let receivedUri;

  mongoose.connect = async (uri) => {
    receivedUri = uri;
    return mongoose;
  };

  try {
    await withMongoUri('mongodb://127.0.0.1:27017/test-queueless', async () => {
      assert.equal(await connectDB(), mongoose.connection);
      assert.equal(receivedUri, process.env.MONGO_URI);
    });
  } finally {
    mongoose.connect = originalConnect;
  }
});

test('connectDB reports a sanitized error when MongoDB connection fails', async () => {
  const originalConnect = mongoose.connect;
  mongoose.connect = async () => {
    throw new Error('connection failed: mongodb://user:secret@host/db');
  };

  try {
    await withMongoUri(
      'mongodb://user:secret@host/db',
      async () => {
        await assert.rejects(connectDB(), {
          message:
            'Unable to connect to MongoDB. Verify MONGO_URI and database availability.',
        });
      },
    );
  } finally {
    mongoose.connect = originalConnect;
  }
});

test('startServer does not listen and sets a failure exit code when MongoDB is unavailable', async () => {
  const originalConnect = mongoose.connect;
  const originalListen = app.listen;
  const originalError = console.error;
  const originalExitCode = process.exitCode;
  let listenCalled = false;
  let loggedMessage = '';

  mongoose.connect = async () => {
    throw new Error('mongodb://user:secret@host/db');
  };
  app.listen = () => {
    listenCalled = true;
  };
  console.error = (message) => {
    loggedMessage = message;
  };
  process.exitCode = 0;

  try {
    await withMongoUri('mongodb://user:secret@host/db', async () => {
      await startServer();
    });

    assert.equal(listenCalled, false);
    assert.equal(process.exitCode, 1);
    assert.match(loggedMessage, /could not connect to MongoDB/i);
    assert.doesNotMatch(loggedMessage, /secret|mongodb:\/\//i);
  } finally {
    mongoose.connect = originalConnect;
    app.listen = originalListen;
    console.error = originalError;
    if (originalExitCode === undefined) {
      process.exitCode = 0;
    } else {
      process.exitCode = originalExitCode;
    }
  }
});
