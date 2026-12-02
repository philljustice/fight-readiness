// The server stores what the app keeps in localStorage ('fightReady.v1') without losing fields,
// and keeps the injury-hold safety rules. FAKE data only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startWorker } from './helpers.js';
import { stateToRecords } from '../src/mapping.js';

const require = createRequire(import.meta.url);
const Recovery = require('../../recovery.js');   // the app's own migrate(), so shapes match the app
const A = 'sample-fighter-a', B = 'sample-fighter-b';

function fakeState() {
  const S = {
    fighter: 'SAMPLE Fighter A (fake)', coach: 'SAMPLE Coach', targetWeight: '70', params: { wNutrition: 25, wTraining: 25, wSleep: 15, wWellness: 15, wScreen: 10, wFamily: 10 },
    weeks: [{ start: '2026-11-02', days: [] }], weekIdx: 0, reminders: { morning: '07:00', evening: '21:00', untilDone: true },
    profile: { name: 'SAMPLE Fighter A (fake)', gym: 'SAMPLE Gym', fightDate: '2026-11-05', startWeight: 74 },
    push: { endpoint: 'https://example.invalid/should-stay-on-phone' }, photo: 'data:image/jpeg;base64,AAAA', tutorial: { done: true },
    entries: [
      { date: '2026-11-03', v: 2, nutrition: true, kcal: 2200, protein: 160, sessions: [{ label: 'Sample pads', done: true, rpe: 6, mins: 60 }], extra: { label: 'Open mat' },
        sleep: 7, sleepq: 4, rhr: 52, screen: true, family: true, mood: 4, energy: 4, stress: 2, soreness: 2, injury: 'none', ill: false, hydration: 2, weight: 71.8, notes: 'fake note', futureField: 'kept' },
      { date: '2026-11-05', fightDay: true, sessions: [], hydration: 1, mood: 3, fightCheck: { injury: true, injuryNote: 'Fake knee', concussion: false, pain: false, ill: true, illNote: 'Fake cold' } },
    ],
  };
  Recovery.migrate(S, '2026-11-06');
  S.recovery.holds.push({ id: 'hold-pf', date: '2026-11-06', reason: 'Injury reported after the fight', source: 'post-fight:2026-11-05', kind: 'postFight', cleared: false });
  S.recovery.holds.push({ id: 'hold-clin', date: '2026-10-01', reason: 'Fake clinician hold', source: 'manual', cleared: false });
  return S;
}

let w;
before(async () => { w = await startWorker(); });
after(async () => { await w?.close(); });

test('device-only keys never leave the phone', () => {
  const R = stateToRecords(fakeState());
  for (const k of ['push', 'photo', 'tutorial']) assert.equal(R.profile[k], undefined, k);
  assert.equal(R.profile.profile.name, 'SAMPLE Fighter A (fake)');
});

test('snapshot round-trips entries, weigh-ins, bouts, holds and post-fight check-in', async () => {
  const S = fakeState();
  const put = await w.call(A, 'PUT', `/v1/fighters/${A}/snapshot`, S);
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.deepEqual(put.data, { entries: 2, weighIns: 1, bouts: 1, holds: 2, checkins: 1 });

  const logs = (await w.call(A, 'GET', `/v1/fighters/${A}/logs?from=2026-11-01&to=2026-11-30`)).data;
  assert.deepEqual(logs, S.entries);   // exact, field for field

  const bouts = (await w.call(A, 'GET', `/v1/fighters/${A}/bouts`)).data;
  assert.deepEqual(bouts.filter(b => b.id !== 'sample-bout-1'), S.recovery.bouts);  // seed bout stays (sync upserts)
  const holds = (await w.call(A, 'GET', `/v1/fighters/${A}/holds`)).data;
  assert.deepEqual(holds.map(h => h.id).sort(), ['hold-clin', 'hold-pf']);
  const pf = (await w.call(A, 'GET', `/v1/fighters/${A}/postfight`)).data;
  assert.equal(pf[0].fightDate, '2026-11-05');
  assert.equal(pf[0].injury, 1);
  assert.equal(pf[0].concussion, 0);
  assert.equal(pf[0].pain, 0);
  const rec = (await w.call(A, 'GET', `/v1/fighters/${A}/recovery`)).data;
  const { bouts: _b, holds: _h, ...recRest } = S.recovery;
  assert.deepEqual(rec, recRest);
  // B untouched
  assert.equal((await w.call(B, 'GET', `/v1/fighters/${B}/logs`)).data.length, 1);
});

test('a fighter can self-clear a post-fight hold but not a clinician hold', async () => {
  const ok = await w.call(A, 'PUT', `/v1/fighters/${A}/holds/hold-pf`, { date: '2026-11-06', reason: 'x', source: 'post-fight:2026-11-05', kind: 'postFight', cleared: true, clearance: { authority: 'Athlete', date: '2026-11-10', note: 'Cleared to train again' } });
  assert.equal(ok.status, 200);
  const bad = await w.call(A, 'PUT', `/v1/fighters/${A}/holds/hold-clin`, { date: '2026-10-01', reason: 'Fake clinician hold', source: 'manual', cleared: true, clearance: { authority: 'Athlete', date: '2026-11-10', note: 'me' } });
  assert.equal(bad.status, 400);
  const holds = (await w.call(A, 'GET', `/v1/fighters/${A}/holds`)).data;
  assert.equal(holds.find(h => h.id === 'hold-clin').cleared, false);
  assert.equal(holds.find(h => h.id === 'hold-pf').clearance.authority, 'Athlete');
  // relabelling the clinician hold as post-fight does not let the fighter clear it
  const sneaky = await w.call(A, 'PUT', `/v1/fighters/${A}/holds/hold-clin`, { date: '2026-10-01', reason: 'Fake clinician hold', source: 'post-fight:2026-11-05', kind: 'postFight', cleared: true, clearance: { authority: 'Athlete', date: '2026-11-10', note: 'me' } });
  assert.equal(sneaky.status, 400);
  assert.equal((await w.call(A, 'GET', `/v1/fighters/${A}/holds`)).data.find(h => h.id === 'hold-clin').cleared, false);
});

test('a re-sync never deletes holds', async () => {
  const S = fakeState(); S.recovery.holds = [];
  assert.equal((await w.call(A, 'PUT', `/v1/fighters/${A}/snapshot`, S)).status, 200);
  assert.equal((await w.call(A, 'GET', `/v1/fighters/${A}/holds`)).data.length, 2);
});

test('bad input is refused, not stored', async () => {
  assert.equal((await w.call(A, 'PUT', `/v1/fighters/${A}/logs/2026-13-45`, { sleep: 1 })).status, 400);
  assert.equal((await w.call(A, 'PUT', `/v1/fighters/${A}/logs/2026-11-07`, { date: '2026-11-08' })).status, 400);
  assert.equal((await w.call(A, 'PUT', `/v1/fighters/${A}/snapshot`, { nope: 1 })).status, 400);
  assert.equal((await w.call(A, 'POST', `/v1/fighters/${A}/consents`, { coachId: 'sample-coach-2', scopes: ['notes'] })).status, 400);
  assert.equal((await w.call(A, 'POST', `/v1/fighters/${A}/consents`, { coachId: B, scopes: ['sleep'] })).status, 400);
});
