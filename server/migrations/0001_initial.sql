-- CornerReady M2 step 1: accounts, teams, consent, and the fighter's synced data.
-- Every fighter-data table is keyed by fighter_id; the Worker never reads one without an access check.

CREATE TABLE users (
  id            TEXT PRIMARY KEY,                     -- opaque id, e.g. usr_...
  role          TEXT NOT NULL CHECK (role IN ('fighter','coach')),
  display_name  TEXT NOT NULL DEFAULT '',
  email         TEXT,                                 -- filled by the sign-in provider in the next phase
  auth_provider TEXT,                                 -- e.g. 'test-stub' (staging only) or the chosen provider
  auth_subject  TEXT,                                 -- provider's stable user id
  is_sample     INTEGER NOT NULL DEFAULT 0,           -- 1 = fake staging fighter/coach
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at    TEXT
);
CREATE UNIQUE INDEX users_auth ON users(auth_provider, auth_subject) WHERE auth_subject IS NOT NULL;

CREATE TABLE teams (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Team membership alone grants NO access to fighter data. Only an active consent row does.
CREATE TABLE team_members (
  team_id   TEXT NOT NULL REFERENCES teams(id),
  user_id   TEXT NOT NULL REFERENCES users(id),
  role      TEXT NOT NULL CHECK (role IN ('owner','coach','fighter')),
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (team_id, user_id)
);

-- Fighter -> coach consent. Active while revoked_at IS NULL. Scopes are a JSON array of
-- section names (see DATA-MODEL.md). Revoking sets revoked_at; rows are kept for the audit trail.
CREATE TABLE consents (
  id         TEXT PRIMARY KEY,
  fighter_id TEXT NOT NULL REFERENCES users(id),
  coach_id   TEXT NOT NULL REFERENCES users(id),
  team_id    TEXT REFERENCES teams(id),
  scopes     TEXT NOT NULL,                           -- JSON array, e.g. ["training","sleep"]
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT
);
CREATE INDEX consents_lookup ON consents(coach_id, fighter_id, revoked_at);
CREATE UNIQUE INDEX consents_one_active ON consents(fighter_id, coach_id) WHERE revoked_at IS NULL;

-- Fighter profile (S.profile plus top-level settings like targetWeight, params, weeks).
CREATE TABLE fighter_profiles (
  fighter_id     TEXT PRIMARY KEY REFERENCES users(id),
  data           TEXT NOT NULL,                       -- JSON
  schema_version INTEGER NOT NULL DEFAULT 3,          -- matches the app's S.schemaVersion
  updated_at     TEXT NOT NULL
);

-- One row per fighter per day (S.entries[]). Each section is its own JSON column so consent
-- scopes can be enforced by column, not by trusting the client.
CREATE TABLE daily_logs (
  fighter_id TEXT NOT NULL REFERENCES users(id),
  date       TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  nutrition  TEXT,
  training   TEXT,
  sleep      TEXT,
  screen     TEXT,
  family     TEXT,
  wellness   TEXT,
  hydration  TEXT,
  fight_day  TEXT,                                    -- fightDay flag, fightCheck answers live in post_fight_checkins
  notes      TEXT,                                    -- free-text day note (private to the fighter)
  other      TEXT,                                    -- unknown/new entry fields, JSON (private to the fighter)
  updated_at TEXT NOT NULL,
  PRIMARY KEY (fighter_id, date)
);

CREATE TABLE weigh_ins (
  fighter_id TEXT NOT NULL REFERENCES users(id),
  date       TEXT NOT NULL,
  weight     REAL NOT NULL CHECK (weight > 0 AND weight < 1000),
  hydration  INTEGER,                                 -- app's 1-3 urine colour scale
  updated_at TEXT NOT NULL,
  PRIMARY KEY (fighter_id, date)
);

-- S.recovery.bouts[]
CREATE TABLE bouts (
  fighter_id    TEXT NOT NULL REFERENCES users(id),
  id            TEXT NOT NULL,                        -- app's bout id
  fight_date    TEXT NOT NULL,
  weigh_in_date TEXT,
  status        TEXT NOT NULL CHECK (status IN ('scheduled','cancelled','postponed')),
  recovery_days INTEGER NOT NULL DEFAULT 7 CHECK (recovery_days BETWEEN 3 AND 14),
  camp_start    TEXT,
  opponent      TEXT,
  result        TEXT,
  data          TEXT,                                 -- any other bout fields, JSON
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (fighter_id, id)
);

-- S.recovery minus bouts and holds (style, maintenance, camps, events, reviews, goals, reminders...).
CREATE TABLE recovery_state (
  fighter_id TEXT PRIMARY KEY REFERENCES users(id),
  data       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- S.recovery.holds[]. A hold is never deleted by sync; clearance is recorded on the row.
CREATE TABLE holds (
  fighter_id          TEXT NOT NULL REFERENCES users(id),
  id                  TEXT NOT NULL,
  date                TEXT NOT NULL,
  reason              TEXT NOT NULL DEFAULT '',
  source              TEXT,
  kind                TEXT,                           -- 'postFight' for the fighter-clearable post-fight hold
  cleared             INTEGER NOT NULL DEFAULT 0,
  clearance_authority TEXT CHECK (clearance_authority IN ('Athlete','Clinician','Commission')),
  clearance_date      TEXT,
  clearance_note      TEXT,
  updated_at          TEXT NOT NULL,
  PRIMARY KEY (fighter_id, id),
  -- Athlete clearance is only valid for post-fight holds (same rule as recovery.js isCleared).
  -- IS (not =) so a NULL kind/source cannot slip past the check.
  CHECK (clearance_authority IS NOT 'Athlete' OR kind IS 'postFight' OR source LIKE 'post-fight:%')
);

-- Post-fight check-in (entry.fightCheck on the fight-day entry, asked on first open after fight day).
CREATE TABLE post_fight_checkins (
  fighter_id  TEXT NOT NULL REFERENCES users(id),
  fight_date  TEXT NOT NULL,
  injury      INTEGER,                                -- 1 yes, 0 no, NULL unanswered (never means injury-free)
  concussion  INTEGER,
  pain        INTEGER,
  ill         INTEGER,
  notes       TEXT,                                   -- JSON {injuryNote, concussionNote, painNote, illNote}
  answered_at TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (fighter_id, fight_date)
);

-- Who touched which fighter's data. No log contents are stored here.
CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  actor_id   TEXT NOT NULL,
  fighter_id TEXT,
  action     TEXT NOT NULL,                           -- e.g. 'read:logs', 'write:profile', 'consent:revoke', 'deny'
  detail     TEXT
);
CREATE INDEX audit_fighter ON audit_log(fighter_id, at);
