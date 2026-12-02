// Server-side access rules. Every fighter-data route goes through canAccess() on every request.
// No caching: revoking consent takes effect on the very next request.

// Consent scopes a fighter can grant a coach. 'notes' and 'other' are never shareable.
export const SCOPES = ['profile', 'nutrition', 'training', 'sleep', 'screen', 'family', 'wellness',
  'hydration', 'weight', 'camp', 'injury'];

// Which scope each resource needs for a coach read.
export const RESOURCE_SCOPE = {
  profile: 'profile', weighins: 'weight', bouts: 'camp', recovery: 'camp',
  holds: 'injury', postfight: 'injury',
};
export const LOG_SECTIONS = ['nutrition', 'training', 'sleep', 'screen', 'family', 'wellness', 'hydration'];

export async function activeConsent(db, coachId, fighterId) {
  const row = await db.prepare(
    'SELECT id, scopes FROM consents WHERE coach_id = ? AND fighter_id = ? AND revoked_at IS NULL'
  ).bind(coachId, fighterId).first();
  if (!row) return null;
  let scopes = [];
  try { scopes = JSON.parse(row.scopes).filter(s => SCOPES.includes(s)); } catch { scopes = []; }
  return { id: row.id, scopes };
}

// Returns { ok, self, scopes } . Writes are only ever allowed to the fighter themself.
export async function canAccess(db, user, fighterId, mode) {
  if (!user) return { ok: false };
  if (user.role === 'fighter' && user.userId === fighterId) return { ok: true, self: true, scopes: SCOPES };
  if (mode !== 'read' || user.role !== 'coach') return { ok: false };
  const c = await activeConsent(db, user.userId, fighterId);
  if (!c || !c.scopes.length) return { ok: false };
  return { ok: true, self: false, scopes: c.scopes };
}
