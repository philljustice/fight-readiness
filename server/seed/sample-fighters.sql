-- FAKE sample data for the staging site ONLY. No real athletes. Names are deliberately obvious.
INSERT INTO users (id, role, display_name, auth_provider, auth_subject, is_sample) VALUES
 ('sample-fighter-a', 'fighter', 'SAMPLE Fighter A (fake)', 'test-stub', 'sample-fighter-a', 1),
 ('sample-fighter-b', 'fighter', 'SAMPLE Fighter B (fake)', 'test-stub', 'sample-fighter-b', 1),
 ('sample-coach-1',   'coach',   'SAMPLE Coach One (fake)', 'test-stub', 'sample-coach-1', 1),
 ('sample-coach-2',   'coach',   'SAMPLE Coach Two (fake)', 'test-stub', 'sample-coach-2', 1);

INSERT INTO teams (id, name, created_by) VALUES ('team-sample', 'SAMPLE Gym (fake)', 'sample-coach-1');
INSERT INTO team_members (team_id, user_id, role) VALUES
 ('team-sample', 'sample-coach-1', 'owner'),
 ('team-sample', 'sample-coach-2', 'coach'),
 ('team-sample', 'sample-fighter-a', 'fighter'),
 ('team-sample', 'sample-fighter-b', 'fighter');

-- Fighter A shares training + sleep with Coach One. Fighter B shares nothing.
INSERT INTO consents (id, fighter_id, coach_id, team_id, scopes) VALUES
 ('cns-sample-a-1', 'sample-fighter-a', 'sample-coach-1', 'team-sample', '["training","sleep"]');

INSERT INTO fighter_profiles (fighter_id, data, schema_version, updated_at) VALUES
 ('sample-fighter-a', '{"fighter":"SAMPLE Fighter A (fake)","profile":{"name":"SAMPLE Fighter A (fake)","gym":"SAMPLE Gym","fightDate":"2027-01-16"},"targetWeight":"70"}', 3, '2026-12-02T00:00:00Z'),
 ('sample-fighter-b', '{"fighter":"SAMPLE Fighter B (fake)","profile":{"name":"SAMPLE Fighter B (fake)","gym":"SAMPLE Gym"},"targetWeight":"77"}', 3, '2026-12-02T00:00:00Z');

INSERT INTO daily_logs (fighter_id, date, nutrition, training, sleep, screen, family, wellness, hydration, notes, updated_at) VALUES
 ('sample-fighter-a', '2026-12-01', '{"nutrition":true}', '{"sessions":[{"label":"Sample pads","done":true,"rpe":6,"mins":60}]}', '{"sleep":7.5}', '{"screen":true}', '{"family":true}', '{"mood":4,"energy":4,"stress":2,"soreness":2,"injury":"none","ill":false}', '{"hydration":2}', '{"notes":"sample note (fake)"}', '2026-12-02T00:00:00Z'),
 ('sample-fighter-b', '2026-12-01', '{"nutrition":false}', '{"sessions":[]}', '{"sleep":6}', '{"screen":false}', '{"family":true}', '{"mood":3,"energy":3,"stress":3,"soreness":3,"injury":"none","ill":false}', '{"hydration":1}', NULL, '2026-12-02T00:00:00Z');

INSERT INTO weigh_ins (fighter_id, date, weight, hydration, updated_at) VALUES
 ('sample-fighter-a', '2026-12-01', 72.4, 2, '2026-12-02T00:00:00Z'),
 ('sample-fighter-b', '2026-12-01', 80.1, 1, '2026-12-02T00:00:00Z');

INSERT INTO bouts (fighter_id, id, fight_date, status, recovery_days, camp_start, updated_at) VALUES
 ('sample-fighter-a', 'sample-bout-1', '2027-01-16', 'scheduled', 7, '2026-11-21', '2026-12-02T00:00:00Z');

-- Sample Coach One accepted Fighter A's invite (code is not usable: hash of nothing real).
INSERT INTO coach_invites (id, fighter_id, code_hash, expires_at, accepted_by, accepted_at) VALUES
 ('inv-sample-a-1', 'sample-fighter-a', 'sample-not-a-real-hash', '2026-12-09T00:00:00Z', 'sample-coach-1', '2026-12-02T00:00:00Z');
