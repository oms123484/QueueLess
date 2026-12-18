const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const app = require('../src/app');

const server = app.listen(0);
const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;

after(() => {
  server.close();
});

test('GET / returns the API health status', async () => {
  const response = await fetch(baseUrl);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: 'ok',
    service: 'queueless-api',
  });
});
