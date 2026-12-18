const MIN_SECRET_BYTES = 32;

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;

  if (
    typeof secret !== 'string' ||
    Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES ||
    secret.trim() !== secret ||
    new Set(secret).size < 12
  ) {
    const error = new Error(
      'JWT_SECRET must be configured with at least 32 bytes of non-repetitive secret material.',
    );
    error.code = 'JWT_SECRET_CONFIG';
    throw error;
  }

  return secret;
}

function getJwtExpiresIn() {
  return process.env.JWT_EXPIRES_IN || '1h';
}

module.exports = { getJwtExpiresIn, getJwtSecret };
