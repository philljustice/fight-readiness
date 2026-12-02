# CornerReady server data model (M2 step 1)

Cloudflare Worker `cornerready-staging-api` + D1 database `cornerready-staging-db`. Schema: `migrations/0001_initial.sql`. Mapping from the app's localStorage (`fightReady.v1`): `src/mapping.js`.

## Why D1

The data is relational (fighter ↔ coach consent, per-day rows, date-range reads for a coach dashboard) and needs SQL checks. Volume per fighter is small. D1 is on the free tier and is a plain SQLite schema. Durable Objects would add per-fighter isolation, but they make cross-fighter coach queries harder, and nothing here needs live coordination.

## Tables

| Table | Holds | App source |
|---|---|---|
| `users` | fighter or coach account, `auth_provider` + `auth_subject` (filled by the sign-in phase), `is_sample` | (new) |
| `teams`, `team_members` | gym/team and who is in it. **Membership grants no data access.** | (new) |
| `consents` | fighter → coach grant: `scopes` (JSON list), `granted_at`, `revoked_at`. Active while `revoked_at` is null; one active row per pair; kept after revoke for the audit trail. | (new) |
| `fighter_profiles` | profile + settings as JSON (`profile`, `fighter`, `coach`, `targetWeight`, `params`, `weeks`, `reminders`, `startDate`...) | `S` top level |
| `daily_logs` | one row per fighter per date; one JSON column per section: `nutrition`, `training`, `sleep`, `screen`, `family`, `wellness`, `hydration`, plus `fight_day`, `notes` (private), `other` (unknown/new fields, private) | `S.entries[]` |
| `weigh_ins` | date, weight, hydration (1–3) | `entry.weight` |
| `bouts` | fight date, weigh-in date, status, recovery days, camp start, opponent, result | `S.recovery.bouts[]` |
| `recovery_state` | rest of recovery: style, maintenance, camps, events, reviews, goals, reminders | `S.recovery` |
| `holds` | injury/recovery holds and their clearance (authority, date, note) | `S.recovery.holds[]` |
| `post_fight_checkins` | injury / concussion / pain / ill (1, 0, or null = unanswered) and notes | `entry.fightCheck` |
| `audit_log` | who read/wrote/was refused for which fighter. Never log contents. | (new) |

Entry field → section: nutrition (`nutrition nmode kcal protein carbs fat ntarget nutritionNote cheat appetite`), training (`training sessions extra rpe mins trained`), sleep (`sleep sleepq sleepDevice sleepDev rhr`), screen, family, wellness (`mood energy stress soreness motivation injury injuryArea ill`), hydration. Fields the server doesn't know go to `other` and round-trip unchanged.

Stays on the phone: `push`, `notify`, `tutorial`, `photo`, `weeklySent`, `map`, `find`.

## Consent scopes

`profile nutrition training sleep screen family wellness hydration weight camp injury`. `camp` = bouts + recovery state; `injury` = holds + post-fight check-ins. Day `notes` and `other` are never shareable.

## Access rules (enforced in `src/access.js`, checked on every request, no caching)

1. A fighter reads and writes only their own data.
2. A coach reads a fighter's data only with an active consent, and only the granted scopes. A coach never writes fighter data and never sees consent rows.
3. Revoking sets `revoked_at`; the next request is refused.
4. Anything else returns 403 (or 401 if not signed in). Refusals are written to `audit_log`.

## Hold safety (same rules as `recovery.js`)

- Only a post-fight hold (`kind = 'postFight'` or `source` starts `post-fight:`) can be cleared with authority `Athlete` (a DB CHECK).
- A hold's `date`, `source` and `kind` can't change after it is created, so a clinician or commission hold can't be relabelled.
- Sync never deletes holds.

## Auth (pluggable, `src/auth.js`)

`AUTH_PROVIDER` selects an adapter. Now there's only `test-stub`. It is **test-only**: it trusts the `X-CR-Test-User` header and runs only when `ENVIRONMENT` is `staging`/`test` **and** `ALLOW_TEST_IDENTITY=true`. TODO(M2-signin): add the chosen provider's adapter (verify its signed token, map `sub` → `users.auth_subject`). No passwords in this Worker.

## API (all JSON)

`GET /health` · `GET /v1/me` · `GET /v1/coach/fighters` · `GET|POST /v1/teams` · `GET|PUT /v1/fighters/:id/{profile,recovery}` · `GET /v1/fighters/:id/logs?from&to` · `PUT /v1/fighters/:id/logs/:date` · `GET /v1/fighters/:id/{weighins,postfight}` · `GET /v1/fighters/:id/{bouts,holds}` · `PUT /v1/fighters/:id/{bouts,holds}/:itemId` · `PUT /v1/fighters/:id/snapshot` (whole localStorage state; upserts in one D1 batch) · `GET|POST /v1/fighters/:id/consents` · `DELETE /v1/fighters/:id/consents/:consentId`.

## Run

`cd server && npm ci && npm test` (Miniflare + in-memory D1). Local: `npx wrangler d1 migrations apply cornerready-staging-db --local && npm run seed:local && npm run dev`. Sample users: `sample-fighter-a`, `sample-fighter-b`, `sample-coach-1` (A shares training + sleep), `sample-coach-2` (no consent).
