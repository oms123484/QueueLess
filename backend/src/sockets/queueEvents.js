const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { getJwtSecret } = require('../config/jwt');

function allowedOrigins() {
  return (process.env.CLIENT_ORIGINS || 'http://localhost:5173,http://localhost:4173,http://127.0.0.1:5173,http://127.0.0.1:4173')
    .split(',').map(value => value.trim()).filter(Boolean);
}

function attachQueueEvents(server, app) {
  const io = new Server(server, { cors: { origin: allowedOrigins() } });
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      const payload = jwt.verify(token, getJwtSecret());
      const user = await User.findById(payload.sub);
      if (!user) return next(new Error('Authentication required.'));
      socket.data.expiresAt = payload.exp * 1000;
      next();
    } catch {
      next(new Error('Invalid or expired session.'));
    }
  });
  io.on('connection', socket => {
    // Events are invalidation signals only. Private token data stays behind HTTP authorization.
    const remaining = socket.data.expiresAt - Date.now();
    const timer = setTimeout(() => socket.disconnect(true), Math.min(Math.max(0, remaining), 2147483647));
    timer.unref?.();
    socket.once('disconnect', () => clearTimeout(timer));
  });
  app.locals.notifyQueue = () => io.emit('queue:changed');
  return io;
}

function notifyQueue(req) {
  req.app.locals.notifyQueue?.();
}

module.exports = { attachQueueEvents, notifyQueue, allowedOrigins };
