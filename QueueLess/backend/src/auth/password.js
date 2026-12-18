const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

const SALT_ROUNDS = 12;
const dummyPasswordHash = bcrypt.hash(
  crypto.randomBytes(32).toString('hex'),
  SALT_ROUNDS,
);

function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

async function verifyLoginPassword(user, password) {
  if (user) {
    return user.verifyPassword(password);
  }

  await bcrypt.compare(password, await dummyPasswordHash);
  return false;
}

module.exports = { hashPassword, verifyLoginPassword, verifyPassword };
