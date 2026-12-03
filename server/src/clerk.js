// Clerk session-token verifier (networkless except for the public JWKS). No secret key needed.
// Checks: RS256 only, signature against the instance JWKS, exact issuer, exp/nbf with small skew,
// subject present, authorized party (azp) in the configured list, and no pending session status.
// Config comes from env: CLERK_ISSUER (Frontend API URL), optional CLERK_JWKS_URL,
// CLERK_AUTHORIZED_PARTIES (comma list of origins). Missing config = every token refused.

const SKEW_S = 5;
const JWKS_TTL_MS = 10 * 60 * 1000;
const REFETCH_GAP_MS = 60 * 1000;
const cache = new Map(); // jwksUrl -> { keys: Map(kid -> CryptoKey), at, tried }

export class AuthError extends Error {}

const b64urlBytes = s => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new AuthError('bad token encoding');
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, c => c.charCodeAt(0));
};
const b64urlJson = s => { try { return JSON.parse(new TextDecoder().decode(b64urlBytes(s))); } catch (e) { throw new AuthError('bad token json'); } };
const trimSlash = s => String(s || '').trim().replace(/\/+$/, '');

export function clerkConfig(env) {
  const issuer = trimSlash(env.CLERK_ISSUER);
  const parties = String(env.CLERK_AUTHORIZED_PARTIES || '').split(',').map(trimSlash).filter(Boolean);
  if (!/^https:\/\/[^/\s]+$/.test(issuer) || !parties.length) return null;
  const jwksUrl = trimSlash(env.CLERK_JWKS_URL) || issuer + '/.well-known/jwks.json';
  if (!/^https:\/\//.test(jwksUrl)) return null;
  return { issuer, jwksUrl, parties };
}

async function getKey(jwksUrl, kid, fetchImpl, force) {
  let c = cache.get(jwksUrl);
  const stale = !c || Date.now() - c.at > JWKS_TTL_MS;
  const missing = c && !c.keys.has(kid) && Date.now() - c.tried > REFETCH_GAP_MS;
  if (stale || missing || force) {
    const r = await fetchImpl(jwksUrl, { headers: { accept: 'application/json' } });
    if (!r.ok) throw new AuthError('jwks unavailable');
    const { keys = [] } = await r.json();
    const map = new Map();
    for (const k of keys) {
      if (k.kty !== 'RSA' || !k.kid || (k.alg && k.alg !== 'RS256') || (k.use && k.use !== 'sig')) continue;
      map.set(k.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    c = { keys: map, at: Date.now(), tried: Date.now() };
    cache.set(jwksUrl, c);
  }
  const key = c.keys.get(kid);
  if (!key) throw new AuthError('unknown signing key');
  return key;
}

export function clearJwksCache() { cache.clear(); }

export async function verifyClerkToken(token, cfg, { fetchImpl = fetch, nowS = Math.floor(Date.now() / 1000) } = {}) {
  if (!cfg) throw new AuthError('sign-in not configured');
  if (typeof token !== 'string' || !token) throw new AuthError('missing token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new AuthError('malformed token');
  const header = b64urlJson(parts[0]);
  if (header.alg !== 'RS256') throw new AuthError('wrong algorithm');
  if (!header.kid || typeof header.kid !== 'string') throw new AuthError('missing key id');
  const key = await getKey(cfg.jwksUrl, header.kid, fetchImpl);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new AuthError('bad signature');
  const c = b64urlJson(parts[1]);
  if (trimSlash(c.iss) !== cfg.issuer) throw new AuthError('wrong issuer');
  if (typeof c.exp !== 'number' || c.exp <= nowS - SKEW_S) throw new AuthError('expired');
  if (typeof c.nbf === 'number' && c.nbf > nowS + SKEW_S) throw new AuthError('not yet valid');
  if (typeof c.iat === 'number' && c.iat > nowS + SKEW_S) throw new AuthError('issued in the future');
  if (typeof c.sub !== 'string' || !c.sub) throw new AuthError('missing subject');
  if (!c.azp || !cfg.parties.includes(trimSlash(c.azp))) throw new AuthError('unauthorized party');
  if (c.sts === 'pending') throw new AuthError('session pending');
  return c;
}
