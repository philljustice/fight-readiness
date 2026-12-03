// Auth layer. authenticate(request, env, db) -> { userId, role, provider } | null.
//
// 1. Default path: a Clerk session token in `Authorization: Bearer <token>`, verified by clerk.js.
//    The first verified sign-in creates a users row with role 'fighter'. There is no route that
//    sets a role; a user becomes a coach only by accepting a fighter's invite (see invites.js).
// 2. TEST-ONLY identity stub: the `X-CR-Test-User` header names a SAMPLE user (is_sample = 1).
//    Enabled only when ENVIRONMENT is 'staging' or 'test' AND ALLOW_TEST_IDENTITY is 'true'.
//    It can never act as a real (Clerk) user. Never set either var on a production Worker.
// No passwords are handled here.
import { clerkConfig, verifyClerkToken, AuthError } from './clerk.js';

export const TEST_HEADER = 'X-CR-Test-User';

export function testStubEnabled(env) {
  return (env.ENVIRONMENT === 'staging' || env.ENVIRONMENT === 'test') && env.ALLOW_TEST_IDENTITY === 'true';
}

const cleanName = v => String(v || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);

async function userForClerk(db, claims) {
  const sub = claims.sub;
  let row = await db.prepare("SELECT id, role, deleted_at FROM users WHERE auth_provider = 'clerk' AND auth_subject = ?").bind(sub).first();
  if (!row) {
    const id = 'usr_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const email = typeof claims.email === 'string' ? claims.email.slice(0, 200) : null;
    await db.prepare("INSERT OR IGNORE INTO users (id, role, display_name, email, auth_provider, auth_subject) VALUES (?, 'fighter', ?, ?, 'clerk', ?)")
      .bind(id, cleanName(claims.name), email, sub).run();
    row = await db.prepare("SELECT id, role, deleted_at FROM users WHERE auth_provider = 'clerk' AND auth_subject = ?").bind(sub).first();
  }
  if (!row || row.deleted_at) return null;
  return { userId: row.id, role: row.role, provider: 'clerk' };
}

export async function authenticate(request, env, db, opts = {}) {
  const authz = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(\S+)$/i.exec(authz);
  if (m) {
    try {
      const claims = await verifyClerkToken(m[1], clerkConfig(env), opts);
      return await userForClerk(db, claims);
    } catch (e) {
      if (e instanceof AuthError) return null;
      throw e;
    }
  }
  if (testStubEnabled(env)) {
    const id = (request.headers.get(TEST_HEADER) || '').trim();
    if (!/^[a-z0-9_-]{3,64}$/i.test(id)) return null;
    const row = await db.prepare('SELECT id, role FROM users WHERE id = ? AND is_sample = 1 AND deleted_at IS NULL').bind(id).first();
    return row ? { userId: row.id, role: row.role, provider: 'test-stub' } : null;
  }
  return null;
}

export function authStatus(env) {
  return { clerk: !!clerkConfig(env), testStub: testStubEnabled(env) };
}
