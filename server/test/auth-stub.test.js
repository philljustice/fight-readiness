// The test identity stub must be impossible to switch on outside staging/test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker } from './helpers.js';

for (const [label, b] of [
  ['production environment', { ENVIRONMENT: 'production' }],
  ['missing ENVIRONMENT', { ENVIRONMENT: '' }],
  ['flag off', { ALLOW_TEST_IDENTITY: 'false' }],
  ['flag missing', { ALLOW_TEST_IDENTITY: '' }],
  ['old AUTH_PROVIDER var alone in production', { ENVIRONMENT: 'production', AUTH_PROVIDER: 'test-stub' }],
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
    assert.deepEqual(r.data, { ok: true, environment: 'staging', auth: { clerk: false, testStub: true } });
    const cfg = await w.call(null, 'GET', '/v1/config');
    assert.deepEqual(cfg.data, { environment: 'staging', signIn: null });   // "sign-in not configured yet"
    assert.equal((await w.call({ token: 'abc.def.ghi' }, 'GET', '/v1/me')).status, 401);
    const me = await w.call('sample-fighter-a', 'GET', '/v1/me');
    assert.equal(me.data.sample, true);
  } finally { await w.close(); }
});

test('the stub can only act as SAMPLE users, never a real account', async () => {
  const w = await startWorker({ ENVIRONMENT: 'staging' });
  try {
    await w.db.prepare("INSERT INTO users (id, role, display_name, auth_provider, auth_subject) VALUES ('usr_real', 'fighter', 'Real', 'clerk', 'user_real')").run();
    assert.equal((await w.call('usr_real', 'GET', '/v1/me')).status, 401);
  } finally { await w.close(); }
});
