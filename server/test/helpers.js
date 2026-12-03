import { Miniflare } from 'miniflare';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const splitSql = s => s.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean);

// Spins up the real Worker on workerd with an in-memory D1, applies migrations and the sample seed.
export async function startWorker(bindings = {}, extra = {}) {
  const mf = new Miniflare({
    modules: true,
    scriptPath: join(root, 'src/index.js'),
    modulesRoot: root,
    modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
    compatibilityDate: '2026-08-01',
    d1Databases: { DB: 'test-db-' + Math.random().toString(36).slice(2) },
    bindings: { ENVIRONMENT: 'test', ALLOW_TEST_IDENTITY: 'true', ...bindings },
    ...extra,
  });
  const db = await mf.getD1Database('DB');
  const files = readdirSync(join(root, 'migrations')).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) for (const s of splitSql(readFileSync(join(root, 'migrations', f), 'utf8'))) await db.prepare(s).run();
  for (const s of splitSql(readFileSync(join(root, 'seed/sample-fighters.sql'), 'utf8'))) await db.prepare(s).run();
  // as: sample user id (test stub) or { token } for a Bearer token.
  const call = async (as, method, path, body) => {
    const headers = { 'content-type': 'application/json' };
    if (typeof as === 'string') headers['X-CR-Test-User'] = as;
    else if (as && as.token) headers.authorization = 'Bearer ' + as.token;
    const r = await mf.dispatchFetch('http://localhost' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  return { mf, db, call, close: () => mf.dispose() };
}

// Locally generated RS256 keys and Clerk-shaped session tokens, for tests only.
export const TEST_ISSUER = 'https://clerk.cornerready-test.example';
export const TEST_ORIGIN = 'https://staging.cornerready-test.example';
const b64u = b => Buffer.from(b).toString('base64url');
export async function makeKeys(kid = 'test-kid-1') {
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
  return { kid, privateKey: kp.privateKey, jwks: { keys: [{ kty: 'RSA', n: jwk.n, e: jwk.e, kid, alg: 'RS256', use: 'sig' }] } };
}
export async function signToken(keys, claims = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = { alg: 'RS256', typ: 'JWT', kid: keys.kid, ...header };
  const p = { iss: TEST_ISSUER, sub: 'user_test', azp: TEST_ORIGIN, iat: now - 10, nbf: now - 10, exp: now + 60, sid: 'sess_test', ...claims };
  const data = b64u(JSON.stringify(h)) + '.' + b64u(JSON.stringify(p));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(data));
  return data + '.' + b64u(new Uint8Array(sig));
}
export const clerkBindings = { CLERK_ISSUER: TEST_ISSUER, CLERK_AUTHORIZED_PARTIES: TEST_ORIGIN, CLERK_PUBLISHABLE_KEY: 'pk_test_Y2xlcmsuY29ybmVycmVhZHktdGVzdC5leGFtcGxlJA' };
// Miniflare outbound handler that serves the JWKS (the Worker's only outbound fetch).
export const jwksOutbound = keys => ({ outboundService: req => new URL(req.url).href === TEST_ISSUER + '/.well-known/jwks.json'
  ? new Response(JSON.stringify(keys.jwks), { headers: { 'content-type': 'application/json' } }) : new Response('blocked in tests', { status: 599 }) });
