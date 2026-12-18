function handleApiError(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  if (error.code === 'JWT_SECRET_CONFIG') {
    return res.status(500).json({ error: 'Authentication is not configured.' });
  }

  if (error.name === 'QueueError') {
    return res.status(error.status).json({ error: error.message });
  }

  if (error.code === 11000) {
    return res
      .status(409)
      .json({ error: 'A record with a conflicting unique value already exists.' });
  }

  if (error.name === 'ValidationError') {
    return res.status(400).json({ error: 'Invalid request data.' });
  }

  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }

  return res.status(500).json({ error: 'An unexpected error occurred.' });
}

module.exports = { handleApiError };
