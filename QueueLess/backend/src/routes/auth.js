const express = require('express');
const { rateLimit } = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const authenticate = require('../middleware/authenticate');
const { getJwtExpiresIn, getJwtSecret } = require('../config/jwt');
const { verifyLoginPassword } = require('../auth/password');

const router = express.Router();
const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

function safeProfile(user) {
  return {
    id: String(user._id || user.id),
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function validEmail(value) {
  return (
    typeof value === 'string' &&
    value.trim().length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
  );
}

router.post('/register', async (req, res, next) => {
  const { name, email, password } = req.body || {};
  const normalizedName = typeof name === 'string' ? name.trim() : '';

  if (
    normalizedName.length < 2 ||
    normalizedName.length > 100 ||
    !validEmail(email) ||
    typeof password !== 'string' ||
    Buffer.byteLength(password, 'utf8') < 8 ||
    Buffer.byteLength(password, 'utf8') > 72
  ) {
    return res.status(400).json({
      error: 'Provide a valid name, email, and password (8-72 bytes).',
    });
  }

  try {
    const user = await User.create({
      name: normalizedName,
      email: email.trim().toLowerCase(),
      password,
      role: 'CUSTOMER',
    });

    return res.status(201).json({ user: safeProfile(user) });
  } catch (error) {
    return next(error);
  }
});

router.post('/login', loginRateLimit, async (req, res, next) => {
  const { email, password } = req.body || {};
  if (
    !validEmail(email) ||
    typeof password !== 'string' ||
    Buffer.byteLength(password, 'utf8') < 8 ||
    Buffer.byteLength(password, 'utf8') > 72
  ) {
    return res.status(400).json({ error: 'Invalid email or password.' });
  }

  try {
    const user = await User.findOne({
      email: email.trim().toLowerCase(),
    }).select('+password');

    if (!(await verifyLoginPassword(user, password))) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = jwt.sign(
      {},
      getJwtSecret(),
      { subject: String(user._id), expiresIn: getJwtExpiresIn() },
    );

    return res.status(200).json({ token, user: safeProfile(user) });
  } catch (error) {
    return next(error);
  }
});

router.get('/me', authenticate, (req, res) => {
  return res.status(200).json({ user: safeProfile(req.user) });
});

module.exports = router;
