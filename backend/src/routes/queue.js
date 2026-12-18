const express = require('express');
const authenticate = require('../middleware/authenticate');
const authorize = require('../middleware/authorize');
const queueService = require('../services/queueService');
const Counter = require('../models/Counter');
const Service = require('../models/Service');
const Token = require('../models/Token');
const { getBusinessDate } = require('../config/businessDate');
const { notifyQueue } = require('../sockets/queueEvents');

const router = express.Router();
const customerOnly = [authenticate, authorize('CUSTOMER')];
const staffOnly = [authenticate, authorize('STAFF')];
const operators = [authenticate, authorize('ADMIN', 'STAFF')];
const statusUpdates = new Set(['SERVING', 'COMPLETED', 'SKIPPED']);
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

function validId(id) {
  return typeof id === 'string' && OBJECT_ID_PATTERN.test(id);
}

function safeToken(token) {
  return {
    id: String(token._id || token.id),
    serviceId: String(token.service),
    counterId: token.counter ? String(token.counter) : null,
    businessDate: token.businessDate,
    number: token.number,
    status: token.status,
    calledAt: token.calledAt,
    servingAt: token.servingAt,
    completedAt: token.completedAt,
    skippedAt: token.skippedAt,
    expiredAt: token.expiredAt,
    createdAt: token.createdAt,
    updatedAt: token.updatedAt,
  };
}


// Customers can recover their own tickets after logging in on another device.
router.get('/mine', ...customerOnly, async (req, res, next) => {
  try {
    const today = getBusinessDate();
    const recent = await Token.find({ customer: req.user._id })
      .sort({ businessDate: -1, createdAt: -1 }).limit(50).lean();
    const [services, counters] = await Promise.all([
      Service.find({ _id: { $in: recent.map(token => token.service) } }).lean(),
      Counter.find({ service: { $in: recent.map(token => token.service) } }).lean(),
    ]);
    const serviceNames = new Map(services.map(s => [String(s._id), s.name]));
    const counterNames = new Map(counters.map(c => [String(c._id), c.name]));
    const tokens = await Promise.all(recent.map(async token => {
      const active = ['WAITING', 'CALLED', 'SERVING'].includes(token.status);
      const details = active ? await queueService.getTokenDetails(token._id, req.user._id) : { token };
      const result = safeToken(details.token);
      return { ...result, serviceName: serviceNames.get(result.serviceId) || 'Service',
        counterName: counterNames.get(result.counterId) || null,
        peopleAhead: details.peopleAhead ?? null,
        estimatedWaitingMinutes: details.estimatedWaitingMinutes ?? null };
    }));
    res.json({ today, tokens });
  } catch (error) { next(error); }
});

// Operator dashboard includes only queue identifiers, not customer names or emails.
router.get('/overview', ...operators, async (req, res, next) => {
  try {
    const now = new Date();
    const today = getBusinessDate(now);
    const stale = await Token.distinct('service', { businessDate: { $lt: today }, status: { $in: ['WAITING', 'CALLED'] } });
    for (const service of stale) await queueService.expireServiceStaleTokens(service, today, now);
    const [services, counters, tokens] = await Promise.all([
      Service.find({}).sort({ name: 1 }).lean(),
      Counter.find({}).sort({ name: 1 }).lean(),
      Token.find({ $or: [{ businessDate: today }, { status: 'SERVING' }] })
        .sort({ businessDate: 1, number: 1 }).lean(),
    ]);
    res.json({ today,
      services: services.map(s => ({
        id: String(s._id), name: s.name, description: s.description,
        averageServiceTime: s.averageServiceTime, isActive: s.isActive,
      })),
      counters: counters.map(c => ({
        id: String(c._id), name: c.name, service: String(c.service),
        currentToken: c.currentToken ? String(c.currentToken) : null, isActive: c.isActive,
      })),
      tokens: tokens.map(safeToken),
    });
  } catch (error) { next(error); }
});

router.post('/tokens', ...customerOnly, async (req, res, next) => {
  const body = req.body;
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !validId(body.serviceId)
  ) {
    return res.status(400).json({ error: 'Invalid token request.' });
  }

  try {
    const result = await queueService.createToken(req.user._id, body.serviceId);
    notifyQueue(req);
    return res
      .status(result.created ? 201 : 200)
      .json({ token: safeToken(result.token) });
  } catch (error) {
    return next(error);
  }
});

router.get('/tokens/:id', ...customerOnly, async (req, res, next) => {
  if (!validId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid token id.' });
  }

  try {
    const result = await queueService.getTokenDetails(
      req.params.id,
      req.user._id,
    );
    return res.status(200).json({
      token: safeToken(result.token),
      peopleAhead: result.peopleAhead,
      estimatedWaitingMinutes: result.estimatedWaitingMinutes,
    });
  } catch (error) {
    return next(error);
  }
});

router.post(
  '/counters/:counterId/call-next',
  ...operators,
  async (req, res, next) => {
    if (!validId(req.params.counterId)) {
      return res.status(400).json({ error: 'Invalid counter id.' });
    }
    if (
      req.body !== undefined &&
      (!req.body ||
        typeof req.body !== 'object' ||
        Array.isArray(req.body) ||
        Object.keys(req.body).length)
    ) {
      return res.status(400).json({ error: 'Invalid call-next request.' });
    }

    try {
      const token = await queueService.callNext(req.params.counterId);
      notifyQueue(req);
      return res.status(200).json({ token: safeToken(token) });
    } catch (error) {
      return next(error);
    }
  },
);

router.patch(
  '/counters/:counterId/tokens/:tokenId/status',
  ...operators,
  async (req, res, next) => {
    if (!validId(req.params.counterId) || !validId(req.params.tokenId)) {
      return res.status(400).json({ error: 'Invalid counter or token id.' });
    }
    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body) ||
      Object.keys(req.body).length !== 1 ||
      !statusUpdates.has(req.body.status)
    ) {
      return res.status(400).json({ error: 'Invalid token status request.' });
    }

    try {
      const token = await queueService.transitionToken(
        req.params.counterId,
        req.params.tokenId,
        req.body.status,
      );
      notifyQueue(req);
      return res.status(200).json({ token: safeToken(token) });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  '/counters/:counterId/tokens/:tokenId/recover',
  ...staffOnly,
  async (req, res, next) => {
    if (!validId(req.params.counterId) || !validId(req.params.tokenId)) {
      return res.status(400).json({ error: 'Invalid counter or token id.' });
    }
    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body) ||
      Object.keys(req.body).length !== 1 ||
      typeof req.body.reason !== 'string' ||
      !req.body.reason.trim() ||
      req.body.reason.trim().length > 500
    ) {
      return res.status(400).json({ error: 'Invalid token recovery request.' });
    }

    try {
      const token = await queueService.recoverServingToken(
        req.params.counterId,
        req.params.tokenId,
        req.user._id,
        req.body.reason,
      );
      notifyQueue(req);
      return res.status(200).json({ token: safeToken(token) });
    } catch (error) {
      return next(error);
    }
  },
);

module.exports = router;
