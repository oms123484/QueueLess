const express = require('express');
const User = require('../models/User');
const authenticate = require('../middleware/authenticate');
const authorize = require('../middleware/authorize');

const router = express.Router();
router.use(authenticate, authorize('ADMIN'));
const profile = user => ({
  id: String(user._id), name: user.name, email: user.email, role: user.role,
});

router.get('/staff', async (req, res, next) => {
  try {
    const users = await User.find({ role: 'STAFF' }).sort({ name: 1 });
    res.json({ staff: users.map(profile) });
  } catch (error) { next(error); }
});

router.post('/staff', async (req, res, next) => {
  const { name, email, password } = req.body || {};
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100 ||
      typeof email !== 'string' || email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof password !== 'string' || Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 72) {
    return res.status(400).json({ error: 'Provide a valid name, email, and password (8–72 bytes).' });
  }
  try {
    const user = await User.create({ name: name.trim(), email: email.trim().toLowerCase(), password, role: 'STAFF' });
    res.status(201).json({ user: profile(user) });
  } catch (error) { next(error); }
});
module.exports = router;
