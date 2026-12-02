// Maps the app's localStorage state (key 'fightReady.v1', see app.js load()/migrate()) to server rows
// and back. Pure functions, no I/O, so they are easy to test against real app shapes.

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDate = d => { if (typeof d !== 'string' || !DATE_RE.test(d)) return false; const t = Date.parse(d + 'T12:00:00Z'); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d; };

// Entry field -> daily_logs section column.
export const ENTRY_SECTIONS = {
  nutrition: ['nutrition', 'nmode', 'kcal', 'protein', 'carbs', 'fat', 'ntarget', 'nutritionNote', 'cheat', 'appetite'],
  training: ['training', 'sessions', 'extra', 'rpe', 'mins', 'trained'],
  sleep: ['sleep', 'sleepq', 'sleepDevice', 'sleepDev', 'rhr'],
  screen: ['screen'],
  family: ['family'],
  wellness: ['mood', 'energy', 'stress', 'soreness', 'motivation', 'injury', 'injuryArea', 'ill'],
  hydration: ['hydration'],
};
const FIELD_SECTION = Object.fromEntries(Object.entries(ENTRY_SECTIONS).flatMap(([s, fs]) => fs.map(f => [f, s])));
const HANDLED = new Set(['date', 'weight', 'fightDay', 'fightCheck', 'notes']);

const pick = (o, keys) => { const r = {}; let any = false; for (const k of keys) if (o[k] !== undefined) { r[k] = o[k]; any = true; } return any ? r : null; };
const yn = v => v === true ? 1 : v === false ? 0 : null;
const j = v => v == null ? null : JSON.stringify(v);

// One S.entries[] item -> { log, weighIn, checkin }
export function entryToRecords(e) {
  if (!e || !isDate(e.date)) throw new Error('entry needs a YYYY-MM-DD date');
  const log = { date: e.date };
  for (const [s, fs] of Object.entries(ENTRY_SECTIONS)) log[s] = pick(e, fs);
  log.fight_day = e.fightDay != null ? { fightDay: e.fightDay } : null;
  log.notes = e.notes != null ? { notes: e.notes } : null;
  const other = {};
  for (const [k, v] of Object.entries(e)) if (!HANDLED.has(k) && !FIELD_SECTION[k]) other[k] = v;
  log.other = Object.keys(other).length ? other : null;
  const w = +e.weight;
  const weighIn = w > 0 && w < 1000 ? { date: e.date, weight: w, hydration: Number.isInteger(+e.hydration) && e.hydration !== '' && e.hydration != null ? +e.hydration : null } : null;
  let checkin = null;
  if (e.fightCheck && typeof e.fightCheck === 'object') {
    const c = e.fightCheck;
    checkin = { fight_date: e.date, injury: yn(c.injury), concussion: yn(c.concussion), pain: yn(c.pain), ill: yn(c.ill),
      notes: pick(c, ['injuryNote', 'concussionNote', 'painNote', 'illNote']), answered_at: c.at || c.answeredAt || null };
  }
  return { log, weighIn, checkin };
}

// daily_logs row (+ optional weigh-in / check-in) -> entry. `sections` limits what is included.
export function recordsToEntry(row, { weighIn, checkin, sections } = {}) {
  const e = { date: row.date };
  const want = s => !sections || sections.includes(s);
  for (const s of Object.keys(ENTRY_SECTIONS)) if (want(s) && row[s]) Object.assign(e, JSON.parse(row[s]));
  if (!sections) {
    if (row.other) Object.assign(e, JSON.parse(row.other));
    if (row.notes) Object.assign(e, JSON.parse(row.notes));
  }
  if (row.fight_day) Object.assign(e, JSON.parse(row.fight_day));
  if (weighIn && want('weight')) e.weight = weighIn.weight;
  if (checkin && want('injury')) {
    const b = v => v === 1 ? true : v === 0 ? false : undefined;
    e.fightCheck = { injury: b(checkin.injury), concussion: b(checkin.concussion), pain: b(checkin.pain), ill: b(checkin.ill),
      ...(checkin.notes ? JSON.parse(checkin.notes) : {}) };
  }
  return e;
}

export function holdToRow(h) {
  if (!h || !h.id || !isDate(h.date)) throw new Error('hold needs id and date');
  const c = h.clearance || {};
  return { id: String(h.id), date: h.date, reason: String(h.reason || ''), source: h.source || null, kind: h.kind || null,
    cleared: h.cleared === true ? 1 : 0, clearance_authority: c.authority || null, clearance_date: c.date || null, clearance_note: c.note || null };
}
export function rowToHold(r) {
  const h = { id: r.id, date: r.date, reason: r.reason, source: r.source, cleared: r.cleared === 1 };
  if (r.kind) h.kind = r.kind;
  if (r.clearance_authority) h.clearance = { authority: r.clearance_authority, date: r.clearance_date, note: r.clearance_note };
  return h;
}

export function boutToRow(b) {
  if (!b || !b.id || !isDate(b.fightDate)) throw new Error('bout needs id and fightDate');
  const { id, fightDate, weighInDate, status, recoveryDays, campStart, opponent, result, ...rest } = b;
  return { id: String(id), fight_date: fightDate, weigh_in_date: weighInDate || null, status: status || 'scheduled',
    recovery_days: Math.max(3, Math.min(14, +recoveryDays || 7)), camp_start: campStart || null,
    opponent: opponent ? String(opponent).slice(0, 80) : null, result: result || null, data: Object.keys(rest).length ? rest : null };
}
export function rowToBout(r) {
  const b = { id: r.id, fightDate: r.fight_date, status: r.status, recoveryDays: r.recovery_days };
  if (r.weigh_in_date) b.weighInDate = r.weigh_in_date;
  if (r.camp_start) b.campStart = r.camp_start;
  if (r.opponent) b.opponent = r.opponent;
  if (r.result) b.result = r.result;
  return r.data ? { ...JSON.parse(r.data), ...b } : b;
}

// Whole localStorage state -> everything the server stores for one fighter.
// Device-only keys (push subscription, notify flags, tutorial, photo) stay on the phone.
export const DEVICE_ONLY = ['push', 'notify', 'tutorial', 'photo', 'weeklySent', 'map', 'find'];
export function stateToRecords(S) {
  if (!S || !Array.isArray(S.entries)) throw new Error('not a CornerReady state');
  const { entries, recovery = {}, ...top } = S;
  const profile = {};
  for (const [k, v] of Object.entries(top)) if (!DEVICE_ONLY.includes(k) && k !== 'schemaVersion') profile[k] = v;
  const { bouts = [], holds = [], ...recRest } = recovery;
  const recs = entries.map(entryToRecords);
  return {
    schemaVersion: S.schemaVersion || 3,
    profile,
    logs: recs.map(r => r.log),
    weighIns: recs.map(r => r.weighIn).filter(Boolean),
    checkins: recs.map(r => r.checkin).filter(Boolean),
    bouts: bouts.map(boutToRow),
    holds: holds.map(holdToRow),
    recovery: recRest,
  };
}
