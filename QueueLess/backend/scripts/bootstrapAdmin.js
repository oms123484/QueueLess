const mongoose = require('mongoose');
const User = require('../src/models/User');
const { connectDB } = require('../src/config/db');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BOOTSTRAP_LOCK_ID = 'initial-admin-account';

function getBootstrapConfig(env) {
  const { MONGO_URI, BOOTSTRAP_ADMIN_NAME, BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD } =
    env;
  const name =
    typeof BOOTSTRAP_ADMIN_NAME === 'string'
      ? BOOTSTRAP_ADMIN_NAME.trim()
      : '';
  const email =
    typeof BOOTSTRAP_ADMIN_EMAIL === 'string'
      ? BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase()
      : '';
  const password = BOOTSTRAP_ADMIN_PASSWORD;

  if (
    typeof MONGO_URI !== 'string' ||
    !MONGO_URI ||
    name.length < 2 ||
    name.length > 100 ||
    email.length > 254 ||
    !EMAIL_PATTERN.test(email) ||
    typeof password !== 'string' ||
    Buffer.byteLength(password, 'utf8') < 8 ||
    Buffer.byteLength(password, 'utf8') > 72
  ) {
    throw new Error('Required admin bootstrap environment is invalid.');
  }

  return { name, email, password };
}

async function bootstrapAdmin({
  env = process.env,
  connect = connectDB,
  userModel = User,
  connection = mongoose.connection,
  disconnect = () => mongoose.disconnect(),
} = {}) {
  const config = getBootstrapConfig(env);

  try {
    await connect();
    await connection.collection('adminBootstrapLocks').insertOne({
      _id: BOOTSTRAP_LOCK_ID,
      createdAt: new Date(),
    });

    if (await userModel.exists({ role: 'ADMIN' })) {
      throw new Error('An administrator already exists.');
    }

    if (await userModel.exists({ email: config.email })) {
      throw new Error('An account already uses the bootstrap email.');
    }

    await userModel.create({
      name: config.name,
      email: config.email,
      password: config.password,
      role: 'ADMIN',
    });
  } finally {
    await disconnect();
  }
}

if (require.main === module) {
  require('dotenv').config();
  bootstrapAdmin()
    .then(() => {
      console.log('Initial administrator account created.');
    })
    .catch(() => {
      console.error(
        'Admin bootstrap failed. Check the environment, database, and bootstrap state.',
      );
      process.exitCode = 1;
    });
}

module.exports = { bootstrapAdmin };
