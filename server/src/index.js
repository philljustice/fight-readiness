// CornerReady API Worker (M2). Serves /health and /v1/*; anything else falls through to
// static assets (the staging copy of the front end) when the ASSETS binding exists.
import { authenticate, authStatus } from './auth.js';
import { fighterInvites, acceptInvite, deleteAccount, isLinked } from './invites.js';
import { canAccess, SCOPES, RESOURCE_SCOPE, LOG_SECTIONS } from './access.js';
import * as store from './store.js';
import { DATE_RE, isDate } from './mapping.js';

const MAX_BODY = 1_000_000;
const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

const json = (status, body, extra = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
const err = (status, message) => json(status, { error: message });
const FORBIDDEN = () => err(403, 'forbidden');

async function readJson(request) {
  const len = +request.headers.get('content-length') || 0;
  if (len > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
  const text = await request.text();
  if (text.length > MAX_BODY) throw Object.assign(new Error('body too large'), { status: 413 });
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); }
}
const newId = p => p + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);

function cors(request, env, res) {
  const origin = request.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    res.headers.set('access-control-allow-origin', origin);
    res.headers.set('vary', 'origin');
  }
  return res;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p !== '/health' && !p.startsWith('/v1/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : err(404, 'not found');
    }
    if (request.method === 'OPTIONS') {
      return cors(request, env, new Response(null, { status: 204, headers: {
        'access-control-allow-methods': 'GET,PUT,POST,DELETE', 'access-control-allow-headers': 'content-type,authorization,x-cr-test-user', 'access-control-max-age': '600' } }));
    }
    let res;
    try { res = await route(request, env, url); }
    catch (e) { res = e.status ? err(e.status, e.message) : (console.error(e), err(500, 'server error')); }
    return cors(request, env, res);
  },
};

async function route(request, env, url) {
  const db = env.DB, m = request.method, parts = url.pathname.split('/').filter(Boolean);
  if (url.pathname === '/health') return json(200, { ok: true, environment: env.ENVIRONMENT || 'unknown', auth: authStatus(env) });
  // Public front-end config. The Clerk publishable key is public by design; no secrets here.
  if (url.pathname === '/v1/config' && m === 'GET') {
    const st = authStatus(env), pk = String(env.CLERK_PUBLISHABLE_KEY || '');
    const ok = st.clerk && /^pk_(test|live)_[A-Za-z0-9_-]+=*$/.test(pk);
    return json(200, { environment: env.ENVIRONMENT || 'unknown', signIn: ok ? { provider: 'clerk', publishableKey: pk } : null });
  }

  const user = await authenticate(request, env, db);
  if (!user) return err(401, 'sign in required');

  // /v1/me  (no route ever changes a role)
  if (parts[1] === 'me' && parts.length === 2) {
    if (m === 'GET') {
      const u = await db.prepare('SELECT id, role, display_name, is_sample FROM users WHERE id = ?').bind(user.userId).first();
      return json(200, { id: u.id, role: u.role, displayName: u.display_name, sample: u.is_sample === 1, provider: user.provider });
    }
    if (m === 'PUT') {
      const b = await readJson(request);
      const name = String(b.displayName ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
      await db.prepare('UPDATE users SET display_name = ? WHERE id = ?').bind(name, user.userId).run();
      return json(200, { displayName: name });
    }
    if (m === 'DELETE') {
      const b = await readJson(request);
      if (b.confirm !== 'DELETE') return err(400, 'send {"confirm":"DELETE"} to delete this account\'s server data');
      await store.audit(db, user.userId, user.role === 'fighter' ? user.userId : null, 'account:delete');
      return deleteAccount(db, user);
    }
    return err(405, 'method not allowed');
  }

  // /v1/invites/accept : any signed-in user, with their own account
  if (parts[1] === 'invites' && parts[2] === 'accept' && parts.length === 3 && m === 'POST') {
    const out = await acceptInvite(db, user, await readJson(request));
    await store.audit(db, user.userId, null, out.status === 200 ? 'invite:accept' : 'invite:refused');
    return out;
  }

  // /v1/coach/fighters : fighters who currently share something with this coach
  if (parts[1] === 'coach' && parts[2] === 'fighters' && parts.length === 3 && m === 'GET') {
    if (user.role !== 'coach') return FORBIDDEN();
    const { results } = await db.prepare(`SELECT c.fighter_id, c.scopes, c.granted_at, u.display_name FROM consents c
      JOIN users u ON u.id = c.fighter_id WHERE c.coach_id = ? AND c.revoked_at IS NULL AND u.deleted_at IS NULL ORDER BY u.display_name`).bind(user.userId).all();
    return json(200, results.map(r => ({ fighterId: r.fighter_id, displayName: r.display_name, scopes: JSON.parse(r.scopes), since: r.granted_at })));
  }
  // /v1/coach/links : fighters whose invite this coach accepted (names only, no data)
  if (parts[1] === 'coach' && parts[2] === 'links' && parts.length === 3 && m === 'GET') {
    if (user.role !== 'coach') return FORBIDDEN();
    const { results } = await db.prepare(`SELECT DISTINCT i.fighter_id, u.display_name FROM coach_invites i JOIN users u ON u.id = i.fighter_id
      WHERE i.accepted_by = ? AND i.cancelled_at IS NULL AND u.deleted_at IS NULL`).bind(user.userId).all();
    return json(200, results.map(r => ({ fighterId: r.fighter_id, displayName: r.display_name })));
  }

  // /v1/teams
  if (parts[1] === 'teams' && parts.length === 2) {
    if (m === 'GET') {
      const { results } = await db.prepare(`SELECT t.id, t.name, tm.role FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ?`).bind(user.userId).all();
      return json(200, results);
    }
    if (m === 'POST') {
      if (user.role !== 'coach') return FORBIDDEN();
      const b = await readJson(request), name = String(b.name || '').trim().slice(0, 80);
      if (!name) return err(400, 'name required');
      const id = newId('team');
      await db.batch([
        db.prepare('INSERT INTO teams (id, name, created_by) VALUES (?,?,?)').bind(id, name, user.userId),
        db.prepare("INSERT INTO team_members (team_id, user_id, role) VALUES (?,?,'owner')").bind(id, user.userId)]);
      return json(201, { id, name });
    }
  }

  // /v1/fighters/:fid/...
  if (parts[1] === 'fighters' && parts.length >= 4) {
    const fid = parts[2], res = parts[3], key = parts[4];
    if (!ID_RE.test(fid)) return FORBIDDEN();
    const mode = m === 'GET' ? 'read' : 'write';
    const acc = await canAccess(db, user, fid, mode);
    if (!acc.ok) { await store.audit(db, user.userId, fid, 'deny', `${m} ${res}`); return FORBIDDEN(); }
    const need = RESOURCE_SCOPE[res];
    if (!acc.self && need && !acc.scopes.includes(need)) { await store.audit(db, user.userId, fid, 'deny', `${m} ${res}`); return FORBIDDEN(); }
    const out = await fighterRoute(db, user, acc, fid, res, key, m, request, url);
    if (out.status < 400) await store.audit(db, user.userId, fid, `${mode}:${res}`, acc.self ? null : 'coach');
    return out;
  }
  return err(404, 'not found');
}

async function fighterRoute(db, user, acc, fid, res, key, m, request, url) {
  if (res === 'invites') {
    if (!acc.self) return FORBIDDEN();
    const out = await fighterInvites(db, fid, key, m);
    if (m !== 'GET' && out.status < 400) await store.audit(db, user.userId, fid, m === 'POST' ? 'invite:create' : 'invite:cancel', key || null);
    return out;
  }
  // Consent management: the fighter only. Coaches cannot read or change consent rows.
  if (res === 'consents') {
    if (!acc.self) return FORBIDDEN();
    if (m === 'GET' && !key) {
      const { results } = await db.prepare(`SELECT c.id, c.coach_id, u.display_name AS coach_name, c.team_id, c.scopes, c.granted_at, c.revoked_at
        FROM consents c JOIN users u ON u.id = c.coach_id WHERE c.fighter_id = ? ORDER BY c.granted_at`).bind(fid).all();
      return json(200, results.map(r => ({ ...r, scopes: JSON.parse(r.scopes) })));
    }
    if (m === 'POST' && !key) {
      const b = await readJson(request);
      const scopes = [...new Set(Array.isArray(b.scopes) ? b.scopes : [])];
      if (!scopes.length || scopes.some(s => !SCOPES.includes(s))) return err(400, 'scopes must be a non-empty list of: ' + SCOPES.join(', '));
      const coach = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'coach' AND deleted_at IS NULL").bind(String(b.coachId || '')).first();
      if (!coach) return err(400, 'unknown coach');
      if (!(await isLinked(db, fid, coach.id))) return err(400, 'that coach has not accepted an invite from you');
      const id = newId('cns');
      // Replace any active grant to this coach (one active row per pair).
      await db.batch([
        db.prepare("UPDATE consents SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE fighter_id = ? AND coach_id = ? AND revoked_at IS NULL").bind(fid, coach.id),
        db.prepare('INSERT INTO consents (id, fighter_id, coach_id, team_id, scopes) VALUES (?,?,?,?,?)').bind(id, fid, coach.id, b.teamId || null, JSON.stringify(scopes))]);
      await store.audit(db, user.userId, fid, 'consent:grant', `${coach.id} ${scopes.join(',')}`);
      return json(201, { id, coachId: coach.id, scopes });
    }
    if (m === 'DELETE' && key) {
      const r = await db.prepare("UPDATE consents SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND fighter_id = ? AND revoked_at IS NULL").bind(key, fid).run();
      if (!r.meta.changes) return err(404, 'no active consent with that id');
      await store.audit(db, user.userId, fid, 'consent:revoke', key);
      return json(200, { revoked: key });
    }
    return err(405, 'method not allowed');
  }

  const sections = acc.self ? null : acc.scopes;
  if (m === 'GET') {
    switch (res) {
      case 'profile': { const p = await store.getProfile(db, fid); return p ? json(200, p) : err(404, 'no profile yet'); }
      case 'logs': {
        if (sections && !LOG_SECTIONS.some(s => sections.includes(s)) && !sections.includes('weight') && !sections.includes('injury')) return FORBIDDEN();
        return json(200, await store.getLogs(db, fid, { from: url.searchParams.get('from'), to: url.searchParams.get('to'), sections }));
      }
      case 'weighins': return json(200, await store.getWeighIns(db, fid));
      case 'bouts': return json(200, await store.getBouts(db, fid));
      case 'recovery': return json(200, (await store.getRecovery(db, fid)) || {});
      case 'holds': return json(200, await store.getHolds(db, fid));
      case 'postfight': return json(200, await store.getCheckins(db, fid));
    }
    return err(404, 'not found');
  }
  // Writes: self only (canAccess already refused anyone else).
  const body = await readJson(request);
  const bad = e => err(400, e.message);
  try {
    if (m === 'PUT' && res === 'profile' && !key) { await store.putProfile(db, fid, body.profile ?? body, body.schemaVersion); return json(200, { ok: true }); }
    if (m === 'PUT' && res === 'logs' && DATE_RE.test(key || '')) {
      if (!isDate(key)) return err(400, 'not a real date');
      if (body.date && body.date !== key) return err(400, 'date mismatch');
      await store.putLog(db, fid, { ...body, date: key }); return json(200, { ok: true });
    }
    if (m === 'PUT' && res === 'bouts' && key) { await store.putBout(db, fid, { ...body, id: key }); return json(200, { ok: true }); }
    if (m === 'PUT' && res === 'holds' && key) { await store.putHold(db, fid, { ...body, id: key }); return json(200, { ok: true }); }
    if (m === 'PUT' && res === 'recovery' && !key) { const { bouts, holds, ...rest } = body; await store.putRecovery(db, fid, rest); return json(200, { ok: true }); }
    if (m === 'PUT' && res === 'snapshot' && !key) return json(200, await store.putSnapshot(db, fid, body));
  } catch (e) {
    if (/CHECK constraint/i.test(e.message)) return err(400, 'value not allowed (check constraint)');
    if (e.status) throw e;
    if (/needs|not a CornerReady/.test(e.message)) return bad(e);
    throw e;
  }
  return err(404, 'not found');
}
