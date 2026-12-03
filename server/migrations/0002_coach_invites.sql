-- M2 step 2: fighter -> coach invites. Accepting links the coach to the fighter but grants NO data
-- access; the fighter grants scoped consent afterwards. Only the SHA-256 of the invite code is stored.
CREATE TABLE coach_invites (
  id           TEXT PRIMARY KEY,
  fighter_id   TEXT NOT NULL REFERENCES users(id),
  code_hash    TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at   TEXT NOT NULL,
  accepted_by  TEXT REFERENCES users(id),
  accepted_at  TEXT,
  cancelled_at TEXT,
  CHECK (accepted_by IS NULL OR accepted_by <> fighter_id)
);
CREATE INDEX coach_invites_fighter ON coach_invites(fighter_id, created_at);
CREATE INDEX coach_invites_link ON coach_invites(fighter_id, accepted_by);
