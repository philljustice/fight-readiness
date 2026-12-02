// The test identity stub must be impossible to switch on outside staging/test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker } from './helpers.js';

for (const [label, b] of [
  ['production environment', { ENVIRONMENT: 'production' }],
  ['missing ENVIRONMENT', { ENVIRONMENT: '' }],
  ['flag off', { ALLOW_TEST_IDENTITY: 'false' }],
  ['no provider', { AUTH_PROVIDER: '' }],
  ['unknown provider', { AUTH_PROVIDER: 'homemade-passwords' }],
]) {
  test(`test stub refused: ${label}`, async () => {
    const w = await startWorker(b);
    try {
      const r = await w.call('sample-fighter-a', 'GET', '/v1/fighters/sample-fighter-a/logs');
      assert.equal(r.status, 401);
      assert.equal((await w.call('sample-fighter-a', 'GET', '/v1/me')).status, 401);
    } finally { await w.close(); }
  });
}

test('staging health shows environment and auth mode, no secrets', async () => {
  const w = await startWorker({ ENVIRONMENT: 'staging' });
  try {
    const r = await w.call(null, 'GET', '/health');
    assert.deepEqual(r.data, { ok: true, environment: 'staging', auth: 'test-stub' });
    const me = await w.call('sample-fighter-a', 'GET', '/v1/me');
    assert.equal(me.data.sample, true);
  } finally { await w.close(); }
});
