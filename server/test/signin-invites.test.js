// Clerk sign-in through the real Worker, account creation, and the coach invite flow.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startWorker, makeKeys, signToken, clerkBindings, jwksOutbound } from './helpers.js';

let w, keys;
const as = async (sub, claims = {}) => ({ token: await signToken(keys, { sub, ...claims }) });
before(async () => { keys = await makeKeys(); w = await startWorker({ ENVIRONMENT: 'staging', ...clerkBindings }, jwksOutbound(keys)); });
after(async () => { await w?.close(); });

test('config exposes the publishable key only when sign-in is configured', async () => {
  const c = await w.call(null, 'GET', '/v1/config');
  assert.equal(c.data.signIn.provider, 'clerk');
  assert.match(c.data.signIn.publishableKey, /^pk_test_/);
  assert.deepEqual((await w.call(null, 'GET', '/health')).data.auth, { clerk: true, testStub: true });
});

test('first verified sign-in creates a fighter account, once', async () => {
  const me = await w.call(await as('user_fighter_x', { name: 'Fake Fighter X' }), 'GET', '/v1/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.role, 'fighter');
  assert.equal(me.data.displayName, 'Fake Fighter X');
  assert.equal(me.data.provider, 'clerk');
  const again = await w.call(await as('user_fighter_x'), 'GET', '/v1/me');
  assert.equal(again.data.id, me.data.id);
  const n = await w.db.prepare("SELECT COUNT(*) AS n FROM users WHERE auth_subject = 'user_fighter_x'").first();
  assert.equal(n.n, 1);
});

test('bad tokens never create accounts or get data', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const t of [await signToken(keys, { sub: 'user_evil', exp: now - 100 }), await signToken(keys, { sub: 'user_evil', iss: 'https://evil.example' }),
    await signToken(keys, { sub: 'user_evil', azp: 'https://evil.example' }), 'garbage'])
    assert.equal((await w.call({ token: t }, 'GET', '/v1/me')).status, 401);
  assert.equal(await w.db.prepare("SELECT 1 FROM users WHERE auth_subject = 'user_evil'").first(), null);
  // A Bearer token always takes the Clerk path: a bad one is not rescued by the stub header.
  const r = await w.mf.dispatchFetch('http://localhost/v1/me', { headers: { authorization: 'Bearer garbage', 'X-CR-Test-User': 'sample-fighter-a' } });
  assert.equal(r.status, 401);
});

test('no route lets a user make themself a coach', async () => {
  const f = await as('user_selfpromo');
  await w.call(f, 'PUT', '/v1/me', { displayName: 'x', role: 'coach' });
  assert.equal((await w.call(f, 'GET', '/v1/me')).data.role, 'fighter');
  assert.equal((await w.call(f, 'POST', '/v1/teams', { name: 'mine' })).status, 403);
  assert.equal((await w.call(f, 'GET', '/v1/coach/fighters')).status, 403);
});

test('invite flow: create, accept with own account, no access until grant, revoke is immediate', async () => {
  const fighter = await as('user_fighter_x'), coach = await as('user_coach_y', { name: 'Fake Coach Y' });
  const fid = (await w.call(fighter, 'GET', '/v1/me')).data.id;
  await w.call(fighter, 'PUT', `/v1/fighters/${fid}/logs/2026-12-01`, { sleep: 8, mood: 4, notes: 'private' });
  const inv = await w.call(fighter, 'POST', `/v1/fighters/${fid}/invites`);
  assert.equal(inv.status, 201);
  assert.ok(inv.data.code.length >= 30);
  // the code is never readable again
  const list = await w.call(fighter, 'GET', `/v1/fighters/${fid}/invites`);
  assert.equal(list.data[0].status, 'pending');
  assert.ok(!JSON.stringify(list.data).includes(inv.data.code));
  const stored = await w.db.prepare('SELECT code_hash FROM coach_invites WHERE id = ?').bind(inv.data.id).first();
  assert.notEqual(stored.code_hash, inv.data.code);

  // accepting needs sign-in, and the fighter can't accept their own invite
  assert.equal((await w.call(null, 'POST', '/v1/invites/accept', { code: inv.data.code })).status, 401);
  assert.equal((await w.call(fighter, 'POST', '/v1/invites/accept', { code: inv.data.code })).status, 400);

  const acc = await w.call(coach, 'POST', '/v1/invites/accept', { code: inv.data.code });
  assert.equal(acc.status, 200);
  assert.deepEqual(acc.data.sharing, []);
  const cid = (await w.call(coach, 'GET', '/v1/me')).data.id;
  assert.equal((await w.call(coach, 'GET', '/v1/me')).data.role, 'coach');

  // coach has NO access before the fighter grants it
  for (const r of ['logs', 'profile', 'weighins', 'holds', 'consents', 'invites'])
    assert.equal((await w.call(coach, 'GET', `/v1/fighters/${fid}/${r}`)).status, 403, r);
  assert.deepEqual((await w.call(coach, 'GET', '/v1/coach/fighters')).data, []);
  assert.equal((await w.call(coach, 'GET', '/v1/coach/links')).data[0].fighterId, fid);

  // fighter grants sleep only
  const g = await w.call(fighter, 'POST', `/v1/fighters/${fid}/consents`, { coachId: cid, scopes: ['sleep'] });
  assert.equal(g.status, 201);
  const logs = await w.call(coach, 'GET', `/v1/fighters/${fid}/logs`);
  assert.equal(logs.status, 200);
  assert.deepEqual(logs.data, [{ date: '2026-12-01', sleep: 8 }]);
  assert.equal((await w.call(coach, 'PUT', `/v1/fighters/${fid}/logs/2026-12-01`, { sleep: 1 })).status, 403);

  // revoke: the next request is refused
  assert.equal((await w.call(fighter, 'DELETE', `/v1/fighters/${fid}/consents/${g.data.id}`)).status, 200);
  assert.equal((await w.call(coach, 'GET', `/v1/fighters/${fid}/logs`)).status, 403);

  // cancelling the accepted invite unlinks the coach, so consent can't be granted again without a new invite
  const g2 = await w.call(fighter, 'POST', `/v1/fighters/${fid}/consents`, { coachId: cid, scopes: ['sleep'] });
  assert.equal(g2.status, 201);
  assert.equal((await w.call(fighter, 'DELETE', `/v1/fighters/${fid}/invites/${inv.data.id}`)).status, 200);
  assert.equal((await w.call(coach, 'GET', `/v1/fighters/${fid}/logs`)).status, 403);
  assert.equal((await w.call(fighter, 'POST', `/v1/fighters/${fid}/consents`, { coachId: cid, scopes: ['sleep'] })).status, 400);
});

test('an invite cannot be hijacked', async () => {
  const fighter = await as('user_fighter_h'), coach = await as('user_coach_h'), thief = await as('user_thief_h');
  const fid = (await w.call(fighter, 'GET', '/v1/me')).data.id;
  const inv = (await w.call(fighter, 'POST', `/v1/fighters/${fid}/invites`)).data;
  // guessing codes gets nothing
  for (const code of ['x'.repeat(32), inv.code.slice(0, -1) + (inv.code.endsWith('A') ? 'B' : 'A'), '', null])
    assert.equal((await w.call(thief, 'POST', '/v1/invites/accept', { code })).status, 404);
  // another fighter can't see, create or cancel this fighter's invites
  for (const [m, p] of [['GET', 'invites'], ['POST', 'invites'], ['DELETE', `invites/${inv.id}`]])
    assert.equal((await w.call(thief, m, `/v1/fighters/${fid}/${p}`)).status, 403);
  assert.equal((await w.call('sample-fighter-a', 'GET', `/v1/fighters/${fid}/invites`)).status, 403);
  // first acceptor wins; a second acceptor (even with the real code) gets the same 404
  assert.equal((await w.call(coach, 'POST', '/v1/invites/accept', { code: inv.code })).status, 200);
  assert.equal((await w.call(thief, 'POST', '/v1/invites/accept', { code: inv.code })).status, 404);
  assert.equal((await w.call(thief, 'GET', '/v1/me')).data.role, 'fighter');
  // the thief can't be granted consent (not linked), so the fighter can't be tricked into it either
  const thiefId = (await w.call(thief, 'GET', '/v1/me')).data.id;
  assert.equal((await w.call(fighter, 'POST', `/v1/fighters/${fid}/consents`, { coachId: thiefId, scopes: ['sleep'] })).status, 400);
  // cancelled and expired invites are dead
  const inv2 = (await w.call(fighter, 'POST', `/v1/fighters/${fid}/invites`)).data;
  await w.call(fighter, 'DELETE', `/v1/fighters/${fid}/invites/${inv2.id}`);
  assert.equal((await w.call(thief, 'POST', '/v1/invites/accept', { code: inv2.code })).status, 404);
  const inv3 = (await w.call(fighter, 'POST', `/v1/fighters/${fid}/invites`)).data;
  await w.db.prepare("UPDATE coach_invites SET expires_at = '2020-01-01T00:00:00Z' WHERE id = ?").bind(inv3.id).run();
  assert.equal((await w.call(thief, 'POST', '/v1/invites/accept', { code: inv3.code })).status, 404);
});

test('a fighter with data cannot turn into a coach by accepting an invite', async () => {
  const f1 = await as('user_f1'), f2 = await as('user_f2');
  const id1 = (await w.call(f1, 'GET', '/v1/me')).data.id, id2 = (await w.call(f2, 'GET', '/v1/me')).data.id;
  await w.call(f2, 'PUT', `/v1/fighters/${id2}/logs/2026-12-01`, { sleep: 7 });
  const inv = (await w.call(f1, 'POST', `/v1/fighters/${id1}/invites`)).data;
  assert.equal((await w.call(f2, 'POST', '/v1/invites/accept', { code: inv.code })).status, 409);
  assert.equal((await w.call(f2, 'GET', '/v1/me')).data.role, 'fighter');
});

test('deleting an account removes its server data and cuts every link', async () => {
  const f = await as('user_del'), c = await as('user_del_coach');
  const fid = (await w.call(f, 'GET', '/v1/me')).data.id;
  await w.call(f, 'PUT', `/v1/fighters/${fid}/logs/2026-12-01`, { sleep: 7 });
  const inv = (await w.call(f, 'POST', `/v1/fighters/${fid}/invites`)).data;
  await w.call(c, 'POST', '/v1/invites/accept', { code: inv.code });
  const cid = (await w.call(c, 'GET', '/v1/me')).data.id;
  await w.call(f, 'POST', `/v1/fighters/${fid}/consents`, { coachId: cid, scopes: ['sleep'] });
  assert.equal((await w.call(f, 'DELETE', '/v1/me', {})).status, 400);
  assert.equal((await w.call(f, 'DELETE', '/v1/me', { confirm: 'DELETE' })).status, 200);
  assert.equal((await w.call(c, 'GET', `/v1/fighters/${fid}/logs`)).status, 403);
  assert.equal(await w.db.prepare('SELECT 1 FROM daily_logs WHERE fighter_id = ?').bind(fid).first(), null);
  // signing in again starts a fresh, empty account
  const again = (await w.call(f, 'GET', '/v1/me')).data;
  assert.notEqual(again.id, fid);
  assert.deepEqual((await w.call(f, 'GET', `/v1/fighters/${again.id}/logs`)).data, []);
});
