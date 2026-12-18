const express = require('express');
const { notifyQueue } = require('../sockets/queueEvents');
const mongoose = require('mongoose');
const Counter = require('../models/Counter');
const Service = require('../models/Service');
const authenticate = require('../middleware/authenticate');
const authorize = require('../middleware/authorize');
const lockActiveService = require('../services/activeServiceLock');

const router = express.Router();
const adminOnly = [authenticate, authorize('ADMIN')];
const counterFields = new Set(['name', 'service', 'isActive']);

function isValidId(id) {
  return typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
}

function validCounterFields(body, { creating = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return false;
  }

  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => !counterFields.has(key))) {
    return false;
  }

  if (
    (creating || Object.hasOwn(body, 'name')) &&
    (typeof body.name !== 'string' ||
      body.name.trim().length < 2 ||
      body.name.trim().length > 100)
  ) {
    return false;
  }

  if (
    (creating || Object.hasOwn(body, 'service')) &&
    !isValidId(body.service)
  ) {
    return false;
  }

  return !(
    Object.hasOwn(body, 'isActive') && typeof body.isActive !== 'boolean'
  );
}

function safeCounter(counter) {
  return {
    id: String(counter._id || counter.id),
    name: counter.name,
    service: String(counter.service?._id || counter.service),
    isActive: counter.isActive,
    createdAt: counter.createdAt,
    updatedAt: counter.updatedAt,
  };
}

function handleWriteError(error, res) {
  if (error.code === 11000) {
    return res.status(409).json({
      error: 'A counter with that name already exists for this service.',
    });
  }

  if (error.name === 'ValidationError' || error.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid counter data.' });
  }

  return null;
}

async function withTransaction(operation) {
  const session = await mongoose.startSession();
  let result;

  try {
    await session.withTransaction(async () => {
      result = await operation(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

router.post('/', ...adminOnly, async (req, res, next) => {
  if (!validCounterFields(req.body, { creating: true })) {
    return res.status(400).json({ error: 'Invalid counter data.' });
  }

  try {
    const outcome = await withTransaction(async (session) => {
      const service = await lockActiveService(
        Service,
        req.body.service,
        session,
      );
      if (!service) {
        return { error: { status: 404, message: 'Service not found.' } };
      }

      const [counter] = await Counter.create([req.body], { session });
      return { counter };
    });
    if (outcome.error) {
      return res
        .status(outcome.error.status)
        .json({ error: outcome.error.message });
    }

    notifyQueue(req);
    return res.status(201).json({ counter: safeCounter(outcome.counter) });
  } catch (error) {
    return handleWriteError(error, res) || next(error);
  }
});

router.get('/', ...adminOnly, async (req, res, next) => {
  try {
    const counters = await Counter.find({});
    return res.status(200).json({ counters: counters.map(safeCounter) });
  } catch (error) {
    return next(error);
  }
});

router.patch('/:id', ...adminOnly, async (req, res, next) => {
  if (!isValidId(req.params.id) || !mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid counter id.' });
  }
  if (!validCounterFields(req.body)) {
    return res.status(400).json({ error: 'Invalid counter data.' });
  }

  try {
    const outcome = await withTransaction(async (session) => {
      const existing = await Counter.findById(req.params.id)
        .session(session)
        .exec();
      if (!existing) {
        return { error: { status: 404, message: 'Counter not found.' } };
      }

      const serviceChanged =
        Object.hasOwn(req.body, 'service') &&
        String(req.body.service) !== String(existing.service);
      const deactivating =
        Object.hasOwn(req.body, 'isActive') &&
        req.body.isActive === false &&
        existing.isActive;

      if (existing.currentToken && (serviceChanged || deactivating)) {
        return {
          error: {
            status: 409,
            message: 'Cannot deactivate or reassign a busy counter.',
          },
        };
      }

      if (serviceChanged) {
        const service = await lockActiveService(
          Service,
          req.body.service,
          session,
        );
        if (!service) {
          return { error: { status: 404, message: 'Service not found.' } };
        }
      }

      const filter = { _id: req.params.id };
      if (serviceChanged || deactivating) {
        filter.currentToken = null;
      }

      const counter = await Counter.findOneAndUpdate(
        filter,
        req.body,
        { new: true, runValidators: true },
      )
        .session(session)
        .exec();
      if (!counter) {
        return {
          error: {
            status: 409,
            message: 'Counter assignment changed; retry the operation.',
          },
        };
      }

      return { counter };
    });
    if (outcome.error) {
      return res
        .status(outcome.error.status)
        .json({ error: outcome.error.message });
    }

    notifyQueue(req);
    return res.status(200).json({ counter: safeCounter(outcome.counter) });
  } catch (error) {
    return handleWriteError(error, res) || next(error);
  }
});

router.delete('/:id', ...adminOnly, async (req, res, next) => {
  if (!isValidId(req.params.id) || !mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid counter id.' });
  }

  try {
    const existing = await Counter.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Counter not found.' });
    }
    if (existing.currentToken) {
      return res.status(409).json({ error: 'Cannot delete a busy counter.' });
    }

    const counter = await Counter.findOneAndDelete({
      _id: req.params.id,
      currentToken: null,
    });
    if (!counter) {
      return res
        .status(409)
        .json({ error: 'Counter assignment changed; retry the operation.' });
    }

    notifyQueue(req);
    return res.status(200).json({ message: 'Counter deleted.' });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
