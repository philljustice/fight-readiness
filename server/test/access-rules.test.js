// MUST-PASS access rules for M2. Runs the real Worker (workerd via Miniflare) against a fresh D1.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker } from './helpers.js';

const A = 'sample-fighter-a', B = 'sample-fighter-b', C1 = 'sample-coach-1', C2 = 'sample-coach-2';
const RES = ['profile', 'logs', 'weighins', 'bouts', 'recovery', 'holds', 'postfight', 'consents'];
let w;
before(async () => { w = await startWorker(); });
after(async () => { await w?.close(); });

test('fighter A can never read fighter B data (every resource)', async () => {
  for (const r of RES) {
    const res = await w.call(A, 'GET', `/v1/fighters/${B}/${r}`);
    assert.equal(res.status, 403, `GET ${r}`);
    assert.deepEqual(res.data, { error: 'forbidden' });
  }
});

test('fighter A can never write fighter B data (every write route)', async () => {
  const writes = [
    ['PUT', 'profile', { profile: { name: 'x' } }], ['PUT', 'logs/2026-12-01', { sleep: 1 }],
    ['PUT', 'bouts/x1', { fightDate: '2027-02-01', status: 'scheduled' }],
    ['PUT', 'holds/h1', { date: '2026-12-01', reason: 'x' }], ['PUT', 'recovery', { style: 'gentle' }],
    ['PUT', 'snapshot', { entries: [] }], ['POST', 'consents', { coachId: C1, scopes: ['sleep'] }],
    ['DELETE', 'consents/cns-sample-a-1'],
  ];
  for (const [m, p, body] of writes) {
    const res = await w.call(A, m, `/v1/fighters/${B}/${p}`, body);
    assert.equal(res.status, 403, `${m} ${p}`);
  }
  // B's data is unchanged
  const log = await w.call(B, 'GET', `/v1/fighters/${B}/logs`);
  assert.equal(log.data.length, 1);
  assert.equal(log.data[0].sleep, 6);
  const prof = await w.call(B, 'GET', `/v1/fighters/${B}/profile`);
  assert.equal(prof.data.profile.profile.name, 'SAMPLE Fighter B (fake)');
});

test('a fighter cannot reach another fighter by path tricks', async () => {
  for (const p of [`/v1/fighters/${A}/../${B}/logs`, `/v1/fighters/${encodeURIComponent(B)}/logs`, `/v1/fighters/${B}%2F/logs`]) {
    const res = await w.call(A, 'GET', p);
    assert.notEqual(res.status, 200, p);
  }
});

test('no sign-in means no data', async () => {
  for (const r of RES) assert.equal((await w.call(null, 'GET', `/v1/fighters/${A}/${r}`)).status, 401);
  assert.equal((await w.call('nobody-here', 'GET', `/v1/fighters/${A}/logs`)).status, 401);
});

test('with no consent, a coach sees nothing', async () => {
  for (const r of RES) {
    assert.equal((await w.call(C2, 'GET', `/v1/fighters/${A}/${r}`)).status, 403, `coach2 -> A ${r}`);
    assert.equal((await w.call(C1, 'GET', `/v1/fighters/${B}/${r}`)).status, 403, `coach1 -> B ${r}`);
  }
  const list = await w.call(C2, 'GET', '/v1/coach/fighters');
  assert.deepEqual(list.data, []);
  // Same team is not consent.
  const teams = await w.call(C2, 'GET', '/v1/teams');
  assert.equal(teams.data[0].id, 'team-sample');
});

test('a coach with consent sees only the granted sections, and never notes', async () => {
  const logs = await w.call(C1, 'GET', `/v1/fighters/${A}/logs`);
  assert.equal(logs.status, 200);
  const e = logs.data[0];
  assert.equal(e.sleep, 7.5);
  assert.ok(Array.isArray(e.sessions));
  for (const k of ['nutrition', 'mood', 'screen', 'family', 'hydration', 'weight', 'notes']) assert.equal(e[k], undefined, k);
  for (const r of ['profile', 'weighins', 'bouts', 'recovery', 'holds', 'postfight', 'consents'])
    assert.equal((await w.call(C1, 'GET', `/v1/fighters/${A}/${r}`)).status, 403, r);
});

test('a coach can never write fighter data, even with consent', async () => {
  assert.equal((await w.call(C1, 'PUT', `/v1/fighters/${A}/logs/2026-12-01`, { sleep: 2 })).status, 403);
  assert.equal((await w.call(C1, 'PUT', `/v1/fighters/${A}/holds/h9`, { date: '2026-12-01', reason: 'coach', cleared: true, clearance: { authority: 'Clinician', date: '2026-12-01', note: 'x' } })).status, 403);
  assert.equal((await w.call(C1, 'DELETE', `/v1/fighters/${A}/consents/cns-sample-a-1`)).status, 403);
});

test('revoking consent cuts off access immediately', async () => {
  assert.equal((await w.call(C1, 'GET', `/v1/fighters/${A}/logs`)).status, 200);
  const rev = await w.call(A, 'DELETE', `/v1/fighters/${A}/consents/cns-sample-a-1`);
  assert.equal(rev.status, 200);
  // the very next request is refused
  assert.equal((await w.call(C1, 'GET', `/v1/fighters/${A}/logs`)).status, 403);
  assert.deepEqual((await w.call(C1, 'GET', '/v1/coach/fighters')).data, []);
  // regrant with a new scope works, revoke again cuts off again
  const g = await w.call(A, 'POST', `/v1/fighters/${A}/consents`, { coachId: C1, scopes: ['weight'] });
  assert.equal(g.status, 201);
  const wi = await w.call(C1, 'GET', `/v1/fighters/${A}/weighins`);
  assert.equal(wi.status, 200);
  assert.equal(wi.data[0].weight, 72.4);
  assert.equal((await w.call(C1, 'GET', `/v1/fighters/${A}/logs`)).data[0].sleep, undefined);
  assert.equal((await w.call(A, 'DELETE', `/v1/fighters/${A}/consents/${g.data.id}`)).status, 200);
  assert.equal((await w.call(C1, 'GET', `/v1/fighters/${A}/weighins`)).status, 403);
});

test('denied attempts are audited without log contents', async () => {
  const { results } = await w.db.prepare("SELECT actor_id, fighter_id, action, detail FROM audit_log WHERE action = 'deny'").all();
  assert.ok(results.some(r => r.actor_id === A && r.fighter_id === B));
  assert.ok(results.some(r => r.actor_id === C2 && r.fighter_id === A));
  for (const r of results) assert.ok(!/sleep|7\.5|sample note/.test(r.detail || ''));
});
