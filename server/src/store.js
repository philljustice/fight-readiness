// D1 queries. Every function takes fighterId explicitly; callers must have passed canAccess() first.
import { entryToRecords, recordsToEntry, holdToRow, rowToHold, boutToRow, rowToBout, stateToRecords, DATE_RE } from './mapping.js';
import { LOG_SECTIONS } from './access.js';

const now = () => new Date().toISOString();
const J = v => v == null ? null : JSON.stringify(v);

export async function getProfile(db, fid) {
  const r = await db.prepare('SELECT data, schema_version, updated_at FROM fighter_profiles WHERE fighter_id = ?').bind(fid).first();
  return r ? { profile: JSON.parse(r.data), schemaVersion: r.schema_version, updatedAt: r.updated_at } : null;
}
function profileStmt(db, fid, profile, schemaVersion = 3) {
  return db.prepare(`INSERT INTO fighter_profiles (fighter_id, data, schema_version, updated_at) VALUES (?,?,?,?)
    ON CONFLICT(fighter_id) DO UPDATE SET data = excluded.data, schema_version = excluded.schema_version, updated_at = excluded.updated_at`)
    .bind(fid, JSON.stringify(profile || {}), schemaVersion, now());
}
export const putProfile = (db, fid, p, v) => profileStmt(db, fid, p, v).run();

function logStmts(db, fid, rec) {
  const t = now(), out = [];
  const l = rec.log;
  out.push(db.prepare(`INSERT INTO daily_logs (fighter_id, date, nutrition, training, sleep, screen, family, wellness, hydration, fight_day, notes, other, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(fighter_id, date) DO UPDATE SET nutrition=excluded.nutrition, training=excluded.training,
    sleep=excluded.sleep, screen=excluded.screen, family=excluded.family, wellness=excluded.wellness, hydration=excluded.hydration,
    fight_day=excluded.fight_day, notes=excluded.notes, other=excluded.other, updated_at=excluded.updated_at`)
    .bind(fid, l.date, J(l.nutrition), J(l.training), J(l.sleep), J(l.screen), J(l.family), J(l.wellness), J(l.hydration), J(l.fight_day), J(l.notes), J(l.other), t));
  if (rec.weighIn) out.push(weighInStmt(db, fid, rec.weighIn, t));
  else out.push(db.prepare('DELETE FROM weigh_ins WHERE fighter_id = ? AND date = ?').bind(fid, l.date));
  if (rec.checkin) out.push(checkinStmt(db, fid, rec.checkin, t));
  return out;
}
const weighInStmt = (db, fid, w, t) => db.prepare(`INSERT INTO weigh_ins (fighter_id, date, weight, hydration, updated_at) VALUES (?,?,?,?,?)
  ON CONFLICT(fighter_id, date) DO UPDATE SET weight=excluded.weight, hydration=excluded.hydration, updated_at=excluded.updated_at`)
  .bind(fid, w.date, w.weight, w.hydration, t);
const checkinStmt = (db, fid, c, t) => db.prepare(`INSERT INTO post_fight_checkins (fighter_id, fight_date, injury, concussion, pain, ill, notes, answered_at, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(fighter_id, fight_date) DO UPDATE SET injury=excluded.injury, concussion=excluded.concussion,
  pain=excluded.pain, ill=excluded.ill, notes=excluded.notes, answered_at=excluded.answered_at, updated_at=excluded.updated_at`)
  .bind(fid, c.fight_date, c.injury, c.concussion, c.pain, c.ill, J(c.notes), c.answered_at, t);

export async function putLog(db, fid, entry) { await db.batch(logStmts(db, fid, entryToRecords(entry))); }

// sections: null = everything (the fighter), else the coach's allowed scopes.
export async function getLogs(db, fid, { from, to, sections } = {}) {
  const f = DATE_RE.test(from || '') ? from : '0000-01-01', tt = DATE_RE.test(to || '') ? to : '9999-12-31';
  const cols = sections ? ['date', 'fight_day', ...LOG_SECTIONS.filter(s => sections.includes(s))] : ['*'];
  const { results } = await db.prepare(`SELECT ${cols.join(', ')} FROM daily_logs WHERE fighter_id = ? AND date BETWEEN ? AND ? ORDER BY date`).bind(fid, f, tt).all();
  const wantW = !sections || sections.includes('weight'), wantI = !sections || sections.includes('injury');
  const w = wantW ? await getWeighIns(db, fid, f, tt) : [];
  const c = wantI ? (await db.prepare('SELECT * FROM post_fight_checkins WHERE fighter_id = ? AND fight_date BETWEEN ? AND ?').bind(fid, f, tt).all()).results : [];
  const wm = new Map(w.map(x => [x.date, x])), cm = new Map(c.map(x => [x.fight_date, x]));
  return results.map(r => recordsToEntry(r, { weighIn: wm.get(r.date), checkin: cm.get(r.date), sections }));
}

export async function getWeighIns(db, fid, from = '0000-01-01', to = '9999-12-31') {
  return (await db.prepare('SELECT date, weight, hydration FROM weigh_ins WHERE fighter_id = ? AND date BETWEEN ? AND ? ORDER BY date').bind(fid, from, to).all()).results;
}

// A hold's date, source and kind are fixed once created, so a clinician/commission hold can never be
// relabelled as a fighter-clearable post-fight hold.
const holdStmt = (db, fid, h, t) => db.prepare(`INSERT INTO holds (fighter_id, id, date, reason, source, kind, cleared, clearance_authority, clearance_date, clearance_note, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(fighter_id, id) DO UPDATE SET reason=excluded.reason,
  cleared=excluded.cleared, clearance_authority=excluded.clearance_authority, clearance_date=excluded.clearance_date,
  clearance_note=excluded.clearance_note, updated_at=excluded.updated_at`)
  .bind(fid, h.id, h.date, h.reason, h.source, h.kind, h.cleared, h.clearance_authority, h.clearance_date, h.clearance_note, t);
export const putHold = (db, fid, hold) => holdStmt(db, fid, holdToRow(hold), now()).run();
export async function getHolds(db, fid) {
  return (await db.prepare('SELECT * FROM holds WHERE fighter_id = ? ORDER BY date, id').bind(fid).all()).results.map(rowToHold);
}

const boutStmt = (db, fid, b, t) => db.prepare(`INSERT INTO bouts (fighter_id, id, fight_date, weigh_in_date, status, recovery_days, camp_start, opponent, result, data, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(fighter_id, id) DO UPDATE SET fight_date=excluded.fight_date, weigh_in_date=excluded.weigh_in_date,
  status=excluded.status, recovery_days=excluded.recovery_days, camp_start=excluded.camp_start, opponent=excluded.opponent,
  result=excluded.result, data=excluded.data, updated_at=excluded.updated_at`)
  .bind(fid, b.id, b.fight_date, b.weigh_in_date, b.status, b.recovery_days, b.camp_start, b.opponent, b.result, J(b.data), t);
export const putBout = (db, fid, bout) => boutStmt(db, fid, boutToRow(bout), now()).run();
export async function getBouts(db, fid) {
  return (await db.prepare('SELECT * FROM bouts WHERE fighter_id = ? ORDER BY fight_date').bind(fid).all()).results.map(rowToBout);
}

const recoveryStmt = (db, fid, data, t) => db.prepare(`INSERT INTO recovery_state (fighter_id, data, updated_at) VALUES (?,?,?)
  ON CONFLICT(fighter_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`).bind(fid, JSON.stringify(data || {}), t);
export const putRecovery = (db, fid, data) => recoveryStmt(db, fid, data, now()).run();
export async function getRecovery(db, fid) {
  const r = await db.prepare('SELECT data FROM recovery_state WHERE fighter_id = ?').bind(fid).first();
  return r ? JSON.parse(r.data) : null;
}
export async function getCheckins(db, fid) {
  return (await db.prepare('SELECT * FROM post_fight_checkins WHERE fighter_id = ? ORDER BY fight_date').bind(fid).all()).results
    .map(r => ({ fightDate: r.fight_date, injury: r.injury, concussion: r.concussion, pain: r.pain, ill: r.ill, notes: r.notes ? JSON.parse(r.notes) : null, answeredAt: r.answered_at }));
}

// Whole-phone import (M3 sync will build on this). Upserts only: holds are never deleted by a sync.
export async function putSnapshot(db, fid, S) {
  const R = stateToRecords(S), t = now();
  const stmts = [profileStmt(db, fid, R.profile, R.schemaVersion), recoveryStmt(db, fid, R.recovery, t)];
  for (const e of S.entries) stmts.push(...logStmts(db, fid, entryToRecords(e)));
  for (const b of R.bouts) stmts.push(boutStmt(db, fid, b, t));
  for (const h of R.holds) stmts.push(holdStmt(db, fid, h, t));
  await db.batch(stmts);
  return { entries: R.logs.length, weighIns: R.weighIns.length, bouts: R.bouts.length, holds: R.holds.length, checkins: R.checkins.length };
}

export async function audit(db, actorId, fighterId, action, detail) {
  try { await db.prepare('INSERT INTO audit_log (actor_id, fighter_id, action, detail) VALUES (?,?,?,?)').bind(actorId, fighterId, action, detail || null).run(); } catch { /* never block on audit */ }
}
