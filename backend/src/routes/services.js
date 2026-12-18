const express = require('express');
const { notifyQueue } = require('../sockets/queueEvents');
const mongoose = require('mongoose');
const Service = require('../models/Service');
const authenticate = require('../middleware/authenticate');
const authorize = require('../middleware/authorize');

const router = express.Router();
const adminOnly = [authenticate, authorize('ADMIN')];
const serviceFields = new Set([
  'name',
  'description',
  'averageServiceTime',
  'isActive',
]);

function isValidId(id) {
  return typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
}

function validServiceFields(body, { creating = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return false;
  }

  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => !serviceFields.has(key))) {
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
    (creating || Object.hasOwn(body, 'averageServiceTime')) &&
    (typeof body.averageServiceTime !== 'number' ||
      !Number.isFinite(body.averageServiceTime) ||
      body.averageServiceTime <= 0)
  ) {
    return false;
  }

  if (
    Object.hasOwn(body, 'description') &&
    (typeof body.description !== 'string' || body.description.length > 1000)
  ) {
    return false;
  }

  return !(
    Object.hasOwn(body, 'isActive') && typeof body.isActive !== 'boolean'
  );
}

function safeService(service, { publicView = false } = {}) {
  const result = {
    id: String(service._id || service.id),
    name: service.name,
    description: service.description,
    averageServiceTime: service.averageServiceTime,
  };

  if (!publicView) {
    result.isActive = service.isActive;
    result.createdAt = service.createdAt;
    result.updatedAt = service.updatedAt;
  }

  return result;
}

function handleDuplicate(error, res) {
  if (error.code === 11000) {
    return res.status(409).json({ error: 'A service with that name already exists.' });
  }

  if (error.name === 'ValidationError' || error.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid service data.' });
  }

  return null;
}

router.get('/', async (req, res, next) => {
  try {
    const services = await Service.find({ isActive: true });
    return res.status(200).json({
      services: services.map((service) => safeService(service, { publicView: true })),
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/', ...adminOnly, async (req, res, next) => {
  if (!validServiceFields(req.body, { creating: true })) {
    return res.status(400).json({ error: 'Invalid service data.' });
  }

  try {
    const service = await Service.create(req.body);
    notifyQueue(req);
    return res.status(201).json({ service: safeService(service) });
  } catch (error) {
    return handleDuplicate(error, res) || next(error);
  }
});

router.patch('/:id', ...adminOnly, async (req, res, next) => {
  if (!isValidId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid service id.' });
  }
  if (!validServiceFields(req.body)) {
    return res.status(400).json({ error: 'Invalid service data.' });
  }

  try {
    const service = await Service.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true, runValidators: true },
    );
    if (!service) {
      return res.status(404).json({ error: 'Service not found.' });
    }

    notifyQueue(req);
    return res.status(200).json({ service: safeService(service) });
  } catch (error) {
    return handleDuplicate(error, res) || next(error);
  }
});

router.delete('/:id', ...adminOnly, async (req, res, next) => {
  if (!isValidId(req.params.id) || !mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid service id.' });
  }

  try {
    const service = await Service.findByIdAndUpdate(
      req.params.id,
      { $set: { isActive: false } },
      { new: true, runValidators: true },
    );
    if (!service) {
      return res.status(404).json({ error: 'Service not found.' });
    }

    notifyQueue(req);
    return res.status(200).json({ message: 'Service deactivated.' });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
