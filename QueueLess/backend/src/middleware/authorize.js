const User = require('../models/User');

function authorize(...allowedRoles) {
  const roles = new Set(allowedRoles);

  return function authorizeRole(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    if (!roles.size || !allowedRoles.every((role) => User.roles.includes(role))) {
      return next(new Error('Invalid authorization role configuration.'));
    }

    if (!roles.has(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions.' });
    }

    return next();
  };
}

module.exports = authorize;
