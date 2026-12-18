const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const {
  getBusinessDate,
  isValidBusinessDate,
} = require('../src/config/businessDate');
const Counter = require('../src/models/Counter');
const Token = require('../src/models/Token');
const TokenSequence = require('../src/models/TokenSequence');

test('business date follows Asia/Kolkata midnight across the UTC date boundary', () => {
  assert.equal(getBusinessDate(new Date('2026-12-18T18:29:59.999Z')), '2026-12-18');
  assert.equal(getBusinessDate(new Date('2026-12-18T18:30:00.000Z')), '2026-12-19');
});

test('business date rejects invalid instants', () => {
  assert.throws(() => getBusinessDate(new Date('invalid')), {
    name: 'TypeError',
  });
  assert.throws(() => getBusinessDate('2026-12-18'), {
    name: 'TypeError',
  });
});

test('business-date validator accepts real dates and rejects impossible dates', async () => {
  assert.equal(isValidBusinessDate('2024-02-29'), true);
  assert.equal(isValidBusinessDate('2026-12-18'), true);
  for (const value of [
    '2026-02-29',
    '2026-04-31',
    '2026-13-01',
    '2026-2-01',
    'not-a-date',
  ]) {
    assert.equal(isValidBusinessDate(value), false, value);
  }

  const objectId = new mongoose.Types.ObjectId();
  for (const Model of [Token, TokenSequence]) {
    const document = new Model({
      customer: objectId,
      service: objectId,
      number: 1,
      businessDate: '2026-02-29',
    });
    await assert.rejects(
      document.validate(),
      (error) => Boolean(error.errors.businessDate),
    );
  }
});

test('token and sequence models declare required uniqueness indexes', () => {
  const tokenIndexes = Token.schema.indexes();
  const sequenceIndexes = TokenSequence.schema.indexes();

  assert.ok(
    tokenIndexes.some(
      ([keys, options]) =>
        keys.service === 1 &&
        keys.businessDate === 1 &&
        keys.number === 1 &&
        options.unique,
    ),
  );
  assert.ok(
    tokenIndexes.some(
      ([keys, options]) =>
        keys.customer === 1 &&
        keys.service === 1 &&
        keys.businessDate === 1 &&
        options.unique,
    ),
  );
  assert.ok(
    sequenceIndexes.some(
      ([keys, options]) =>
        keys.service === 1 &&
        keys.businessDate === 1 &&
        options.unique,
    ),
  );
});

test('counter exposes a nullable current token slot', () => {
  const path = Counter.schema.path('currentToken');
  assert.equal(path.options.ref, 'Token');
  assert.equal(path.options.default, null);
});
