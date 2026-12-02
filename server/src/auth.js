// Pluggable auth layer. authenticate(request, env) -> { userId, provider } | null.
//
// Real sign-in is the NEXT phase (M2 step 2). TODO(M2-signin): add a provider adapter here that
// verifies the proven provider's signed session token (JWT via its JWKS) and maps its subject to
// users(auth_provider, auth_subject). Do not add password handling to this Worker.

export const TEST_HEADER = 'X-CR-Test-User';

// TEST-ONLY identity stub. Trusts a header naming the user. It is enabled only when BOTH
// ENVIRONMENT is 'staging' or 'test' AND ALLOW_TEST_IDENTITY is 'true'. Never set either on a
// production Worker. Staging holds obviously fake sample fighters only.
export function testStubEnabled(env) {
  return (env.ENVIRONMENT === 'staging' || env.ENVIRONMENT === 'test') && env.ALLOW_TEST_IDENTITY === 'true';
}

const providers = {
  'test-stub': {
    enabled: testStubEnabled,
    async identify(request) {
      const id = (request.headers.get(TEST_HEADER) || '').trim();
      return /^[a-z0-9_-]{3,64}$/i.test(id) ? { subject: id } : null;
    },
  },
  // 'clerk' | 'auth0' | 'firebase' | ... : added in the sign-in phase once Phill picks one.
};

export async function authenticate(request, env, db) {
  const name = env.AUTH_PROVIDER || '';
  const p = providers[name];
  if (!p || !p.enabled(env)) return null;
  const who = await p.identify(request, env);
  if (!who) return null;
  // test-stub subjects are user ids of sample users; real providers map subject -> user row.
  const row = name === 'test-stub'
    ? await db.prepare('SELECT id, role FROM users WHERE id = ? AND deleted_at IS NULL').bind(who.subject).first()
    : await db.prepare('SELECT id, role FROM users WHERE auth_provider = ? AND auth_subject = ? AND deleted_at IS NULL').bind(name, who.subject).first();
  return row ? { userId: row.id, role: row.role, provider: name } : null;
}
