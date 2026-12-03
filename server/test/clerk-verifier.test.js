// Unit tests for the Clerk session-token verifier with locally generated keys (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyClerkToken, clerkConfig, clearJwksCache } from '../src/clerk.js';
import { makeKeys, signToken, TEST_ISSUER, TEST_ORIGIN, clerkBindings } from './helpers.js';

const keys = await makeKeys();
const other = await makeKeys('test-kid-1');      // same kid, different key = wrong signature
const cfg = clerkConfig(clerkBindings);
let fetches = 0;
const fetchImpl = async url => { fetches++; assert.equal(url, TEST_ISSUER + '/.well-known/jwks.json'); return new Response(JSON.stringify(keys.jwks)); };
const v = (t, o = {}) => verifyClerkToken(t, cfg, { fetchImpl, ...o });
const refused = async (t, msg, o) => { clearJwksCache(); await assert.rejects(v(t, o), e => e.message === msg, msg); };

test('config: issuer, JWKS URL and parties come from env; incomplete config = refused', () => {
  assert.deepEqual(cfg, { issuer: TEST_ISSUER, jwksUrl: TEST_ISSUER + '/.well-known/jwks.json', parties: [TEST_ORIGIN] });
  assert.equal(clerkConfig({}), null);
  assert.equal(clerkConfig({ CLERK_ISSUER: TEST_ISSUER }), null);                       // no authorized parties
  assert.equal(clerkConfig({ CLERK_ISSUER: 'http://insecure.example', CLERK_AUTHORIZED_PARTIES: TEST_ORIGIN }), null);
  assert.equal(clerkConfig({ ...clerkBindings, CLERK_JWKS_URL: 'https://x.example/jwks' }).jwksUrl, 'https://x.example/jwks');
});

test('valid token is accepted', async () => {
  clearJwksCache();
  const c = await v(await signToken(keys, { sub: 'user_abc' }));
  assert.equal(c.sub, 'user_abc');
  assert.equal(c.azp, TEST_ORIGIN);
});

test('expired token is refused', async () => {
  const now = Math.floor(Date.now() / 1000);
  await refused(await signToken(keys, { exp: now - 60 }), 'expired');
});
test('not-yet-valid token is refused', async () => {
  await refused(await signToken(keys, { nbf: Math.floor(Date.now() / 1000) + 600 }), 'not yet valid');
});
test('wrong issuer is refused', async () => {
  await refused(await signToken(keys, { iss: 'https://evil.clerk.accounts.dev' }), 'wrong issuer');
});
test('wrong signature is refused', async () => {
  await refused(await signToken(other), 'bad signature');
  const t = await signToken(keys), [h, p] = t.split('.');
  const forged = h + '.' + Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: 'user_admin' })).toString('base64url') + '.' + t.split('.')[2];
  await refused(forged, 'bad signature');
});
test('missing or malformed token is refused', async () => {
  await refused('', 'missing token');
  await refused(undefined, 'missing token');
  await refused('a.b', 'malformed token');
  await assert.rejects(verifyClerkToken(await signToken(keys), null, { fetchImpl }), /not configured/);
});
test('wrong or missing authorized party is refused', async () => {
  await refused(await signToken(keys, { azp: 'https://evil.example' }), 'unauthorized party');
  await refused(await signToken(keys, { azp: undefined }), 'unauthorized party');
});
test('alg other than RS256 (none, HS256) is refused', async () => {
  await refused(await signToken(keys, {}, { alg: 'HS256' }), 'wrong algorithm');
  const none = Buffer.from(JSON.stringify({ alg: 'none', kid: 'test-kid-1' })).toString('base64url') + '.' + Buffer.from(JSON.stringify({ iss: TEST_ISSUER, sub: 'x', azp: TEST_ORIGIN, exp: 9e9 })).toString('base64url') + '.';
  await refused(none, 'wrong algorithm');
});
test('unknown key id, missing subject and pending session are refused', async () => {
  await refused(await signToken(keys, {}, { kid: 'nope' }), 'unknown signing key');
  await refused(await signToken(keys, { sub: '' }), 'missing subject');
  await refused(await signToken(keys, { sts: 'pending' }), 'session pending');
});
test('JWKS is cached between requests', async () => {
  clearJwksCache(); fetches = 0;
  for (let i = 0; i < 3; i++) await v(await signToken(keys));
  assert.equal(fetches, 1);
});
