// Fighter -> coach invites and account routes. The fighter creates a one-time code and shares it.
// A signed-in user accepts it with THEIR OWN account; that links them as the fighter's coach but
// gives no data access until the fighter grants scoped consent (POST /consents).
const INVITE_DAYS = 7;
const MAX_PENDING = 10;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const err = (status, error) => json(status, { error });
const nowIso = () => new Date().toISOString();

export async function sha256Hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// True if this coach accepted one of this fighter's invites (and it was not cancelled).
export async function isLinked(db, fighterId, coachId) {
  return !!(await db.prepare('SELECT 1 FROM coach_invites WHERE fighter_id = ? AND accepted_by = ? AND cancelled_at IS NULL LIMIT 1').bind(fighterId, coachId).first());
}

// /v1/fighters/:fid/invites[/:id]  (the fighter only; caller checked acc.self)
export async function fighterInvites(db, fid, key, m) {
  if (m === 'GET' && !key) {
    const { results } = await db.prepare(`SELECT i.id, i.created_at, i.expires_at, i.accepted_at, i.cancelled_at, i.accepted_by, u.display_name AS coach_name
      FROM coach_invites i LEFT JOIN users u ON u.id = i.accepted_by WHERE i.fighter_id = ? ORDER BY i.created_at DESC`).bind(fid).all();
    const now = nowIso();
    return json(200, results.map(r => ({ id: r.id, createdAt: r.created_at, expiresAt: r.expires_at,
      status: r.cancelled_at ? 'cancelled' : r.accepted_by ? 'accepted' : r.expires_at <= now ? 'expired' : 'pending',
      coachId: r.accepted_by || null, coachName: r.coach_name || null })));
  }
  if (m === 'POST' && !key) {
    const n = await db.prepare('SELECT COUNT(*) AS n FROM coach_invites WHERE fighter_id = ? AND accepted_by IS NULL AND cancelled_at IS NULL AND expires_at > ?').bind(fid, nowIso()).first();
    if (n.n >= MAX_PENDING) return err(429, 'too many open invites; cancel one first');
    const code = newCode(), id = 'inv_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 864e5).toISOString();
    await db.prepare('INSERT INTO coach_invites (id, fighter_id, code_hash, expires_at) VALUES (?,?,?,?)').bind(id, fid, await sha256Hex(code), expiresAt).run();
    // The code is returned once and never stored in plain text.
    return json(201, { id, code, expiresAt });
  }
  if (m === 'DELETE' && key) {
    // Cancelling an accepted invite also unlinks the coach and revokes their consent.
    const inv = await db.prepare('SELECT accepted_by FROM coach_invites WHERE id = ? AND fighter_id = ? AND cancelled_at IS NULL').bind(key, fid).first();
    if (!inv) return err(404, 'no open invite with that id');
    const stmts = [db.prepare('UPDATE coach_invites SET cancelled_at = ? WHERE id = ? AND fighter_id = ?').bind(nowIso(), key, fid)];
    if (inv.accepted_by) stmts.push(db.prepare("UPDATE consents SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE fighter_id = ? AND coach_id = ? AND revoked_at IS NULL").bind(fid, inv.accepted_by));
    await db.batch(stmts);
    return json(200, { cancelled: key });
  }
  return err(405, 'method not allowed');
}

// Does this user have fighter data on the server? (Then they cannot become a coach.)
async function hasFighterData(db, uid) {
  for (const t of ['fighter_profiles', 'daily_logs', 'weigh_ins', 'bouts', 'holds', 'post_fight_checkins', 'recovery_state'])
    if (await db.prepare(`SELECT 1 FROM ${t} WHERE fighter_id = ? LIMIT 1`).bind(uid).first()) return true;
  return !!(await db.prepare('SELECT 1 FROM consents WHERE fighter_id = ? LIMIT 1').bind(uid).first())
    || !!(await db.prepare('SELECT 1 FROM coach_invites WHERE fighter_id = ? LIMIT 1').bind(uid).first());
}

// POST /v1/invites/accept { code }
export async function acceptInvite(db, user, body) {
  const code = typeof body?.code === 'string' ? body.code.trim() : '';
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(code)) return err(404, 'invite not found');
  const inv = await db.prepare('SELECT id, fighter_id, expires_at, accepted_by, cancelled_at FROM coach_invites WHERE code_hash = ?').bind(await sha256Hex(code)).first();
  // Same answer for unknown, used, cancelled and expired, so codes can't be probed.
  if (!inv || inv.cancelled_at || inv.accepted_by || inv.expires_at <= nowIso()) return err(404, 'invite not found');
  if (inv.fighter_id === user.userId) return err(400, 'you cannot accept your own invite');
  if (user.role !== 'coach' && await hasFighterData(db, user.userId))
    return err(409, 'this is a fighter account; accept the invite with a separate coach account');
  const r = await db.prepare('UPDATE coach_invites SET accepted_by = ?, accepted_at = ? WHERE id = ? AND accepted_by IS NULL AND cancelled_at IS NULL AND expires_at > ?')
    .bind(user.userId, nowIso(), inv.id, nowIso()).run();
  if (r.meta.changes !== 1) return err(404, 'invite not found');
  if (user.role !== 'coach') await db.prepare("UPDATE users SET role = 'coach' WHERE id = ? AND role = 'fighter'").bind(user.userId).run();
  const f = await db.prepare('SELECT display_name FROM users WHERE id = ?').bind(inv.fighter_id).first();
  return json(200, { fighterId: inv.fighter_id, fighterName: f?.display_name || '', sharing: [] });
}

// DELETE /v1/me { confirm: 'DELETE' } : removes the server copy of this account's data.
export async function deleteAccount(db, user) {
  const u = user.userId, t = nowIso();
  const del = tbl => db.prepare(`DELETE FROM ${tbl} WHERE fighter_id = ?`).bind(u);
  await db.batch([
    ...['fighter_profiles', 'daily_logs', 'weigh_ins', 'bouts', 'holds', 'post_fight_checkins', 'recovery_state'].map(del),
    db.prepare('UPDATE consents SET revoked_at = ? WHERE (fighter_id = ? OR coach_id = ?) AND revoked_at IS NULL').bind(t, u, u),
    db.prepare('UPDATE coach_invites SET cancelled_at = ? WHERE (fighter_id = ? OR accepted_by = ?) AND cancelled_at IS NULL').bind(t, u, u),
    db.prepare("UPDATE users SET deleted_at = ?, display_name = '', email = NULL, auth_subject = NULL WHERE id = ?").bind(t, u),
  ]);
  return json(200, { deleted: true });
}
