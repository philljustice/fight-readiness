# CornerReady server data model (M2)

Cloudflare Worker `cornerready-staging-api` + D1 database `cornerready-staging-db`. Schema: `migrations/0001_initial.sql`, `0002_coach_invites.sql`. Mapping from the app's localStorage (`fightReady.v1`): `src/mapping.js`.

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
| `coach_invites` | fighter's one-time coach invite: SHA-256 of the code only, `expires_at` (7 days), `accepted_by`, `cancelled_at`. Accepting links a coach; it grants no data access. | (new) |
| `audit_log` | who read/wrote/was refused for which fighter. Never log contents. | (new) |

Entry field → section: nutrition (`nutrition nmode kcal protein carbs fat ntarget nutritionNote cheat appetite`), training (`training sessions extra rpe mins trained`), sleep (`sleep sleepq sleepDevice sleepDev rhr`), screen, family, wellness (`mood energy stress soreness motivation injury injuryArea ill`), hydration. Fields the server doesn't know go to `other` and round-trip unchanged.

Stays on the phone: `push`, `notify`, `tutorial`, `photo`, `weeklySent`, `map`, `find`.

## Consent scopes

`profile nutrition training sleep screen family wellness hydration weight camp injury`. `camp` = bouts + recovery state; `injury` = holds + post-fight check-ins. Day `notes` and `other` are never shareable.

## Access rules (enforced in `src/access.js`, checked on every request, no caching)

1. A fighter reads and writes only their own data.
2. A coach reads a fighter's data only with an active consent, and only the granted scopes. A coach never writes fighter data and never sees consent or invite rows.
3. Consent can be granted only to a coach who accepted one of that fighter's invites (and the invite wasn't cancelled). Cancelling an accepted invite unlinks the coach and revokes their consent.
4. Revoking sets `revoked_at`; the next request is refused.
5. Anything else returns 403 (or 401 if not signed in). Refusals are written to `audit_log`.

## Accounts and invites (`src/invites.js`)

- The first verified sign-in creates `users` (role `fighter`, `auth_provider = 'clerk'`, `auth_subject` = Clerk user id). No route sets a role.
- Fighter: `POST /v1/fighters/:id/invites` returns a one-time code once (24 random bytes; only its SHA-256 is stored), valid 7 days, at most 10 open at a time.
- Coach: `POST /v1/invites/accept {code}` with their own signed-in account. Unknown, used, cancelled and expired codes all get the same 404. The fighter can't accept their own invite. A user with fighter data can't become a coach (409). A fresh account becomes `coach` here; that is the only way to become a coach. Accepting is atomic, so only the first acceptor wins.
- `DELETE /v1/me {"confirm":"DELETE"}` deletes the account's fighter data, revokes all consents, cancels invites, and blanks the user row (`deleted_at`, no subject), so signing in again starts a fresh account. The Clerk account itself is deleted from Clerk's account menu.

## Hold safety (same rules as `recovery.js`)

- Only a post-fight hold (`kind = 'postFight'` or `source` starts `post-fight:`) can be cleared with authority `Athlete` (a DB CHECK).
- A hold's `date`, `source` and `kind` can't change after it is created, so a clinician or commission hold can't be relabelled.
- Sync never deletes holds.

## Auth (`src/auth.js`, `src/clerk.js`)

- **Default: Clerk.** The token is sent as `Authorization: Bearer <session token>` (`Clerk.session.getToken()`). It is verified with no network call except the public JWKS (cached for 10 minutes; refetched for an unknown key id at most once a minute). The checks are: RS256 only, the signature, `iss` equal to `CLERK_ISSUER`, `exp`/`nbf`/`iat` with 5 s skew, `sub` present, `azp` in `CLERK_AUTHORIZED_PARTIES` (required), and `sts` not `pending`. Env: `CLERK_ISSUER`, optional `CLERK_JWKS_URL` (default `<issuer>/.well-known/jwks.json`), `CLERK_AUTHORIZED_PARTIES`, and `CLERK_PUBLISHABLE_KEY` (public, served by `GET /v1/config`). **No Clerk secret key is used.** If config is missing, every token is refused and the UI shows "sign-in not configured yet".
- **TEST-ONLY stub:** the `X-CR-Test-User` header. It works only when `ENVIRONMENT` is `staging`/`test` **and** `ALLOW_TEST_IDENTITY=true`, only when there is no Bearer token, and it can act **only as `is_sample = 1` users**.

## API (all JSON)

`GET /health` · `GET /v1/config` · `GET|PUT|DELETE /v1/me` · `POST /v1/invites/accept` · `GET|POST /v1/fighters/:id/invites` · `DELETE /v1/fighters/:id/invites/:inviteId` · `GET /v1/coach/fighters` · `GET /v1/coach/links` · `GET|POST /v1/teams` · `GET|PUT /v1/fighters/:id/{profile,recovery}` · `GET /v1/fighters/:id/logs?from&to` · `PUT /v1/fighters/:id/logs/:date` · `GET /v1/fighters/:id/{weighins,postfight}` · `GET /v1/fighters/:id/{bouts,holds}` · `PUT /v1/fighters/:id/{bouts,holds}/:itemId` · `PUT /v1/fighters/:id/snapshot` (whole localStorage state; upserts in one D1 batch) · `GET|POST /v1/fighters/:id/consents` · `DELETE /v1/fighters/:id/consents/:consentId`.

## Run

`cd server && npm ci && npm test` (Miniflare + in-memory D1). Local: `npx wrangler d1 migrations apply cornerready-staging-db --local && npm run seed:local && npm run dev`. Staging UI: `staging-ui/account.js` is injected only into the staging copy (Account button). The staging `sw.js` copy skips `/v1/*`, `/health` and cross-origin requests. Sample users: `sample-fighter-a`, `sample-fighter-b`, `sample-coach-1` (accepted A's invite; A shares training + sleep), `sample-coach-2` (no consent).
