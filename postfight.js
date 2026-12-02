/* After fight day: ask the injury/pain/illness check-in on the first open (next day or later).
   A yes on injury, concussion or pain starts a recovery hold; illness is recorded but does not pause training.
   Training stays paused until the fighter ticks "cleared to train again".
   Stores answers on the fight-date entry as entry.fightCheck (same shape as M1). */
const PostFight = (() => {
  const e = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const sourceOf = f => 'post-fight:' + f;
  const entryFor = d => (S.entries || []).find(x => x.date === d);
  function pastFight(d = today()) {
    try { const p = Recovery.phase(S.recovery, d); if (p && p.past && p.past.fightDate && p.past.fightDate < d) return p.past.fightDate; } catch (err) {}
    const p = S.profile || {};
    if (!p.fightDate || p.fightDate >= d) return '';
    const bouts = (S.recovery && S.recovery.bouts) || [];
    if (bouts.some(b => b.fightDate === p.fightDate && b.status !== 'scheduled')) return '';
    return p.fightDate;
  }
  function due(d = today()) {
    const f = pastFight(d);
    if (!f) return '';
    const x = entryFor(f);
    if (x && !Insights.fightCheckMissing(x)) return '';
    return f;
  }
  function activeHolds(d = today()) {
    return ((S.recovery && S.recovery.holds) || []).filter(h => Recovery.isPostFightHold(h) && !Recovery.isCleared(h, d));
  }
  function syncHold(fightDate) {
    if (!S.recovery) return;
    const x = entryFor(fightDate);
    if (!x || Insights.fightCheckMissing(x)) return;
    const c = x.fightCheck || {};
    const holdKeys = Insights.FD_HOLD || ['injury','concussion','pain'];
    const yes = Insights.FD_Q.filter(([k]) => holdKeys.includes(k) && c[k] === true).map(([k, q]) => q.replace('?', '') + (String(c[k + 'Note'] || '').trim() ? ' — ' + String(c[k + 'Note']).trim() : ''));
    const source = sourceOf(fightDate);
    const open = (S.recovery.holds || []).filter(h => h.source === source && !Recovery.isCleared(h));
    if (yes.length && !open.length) {
      const h = Recovery.addHold(S.recovery, today(), 'Injury reported after the fight on ' + fightDate + ': ' + yes.join('; '), source);
      h.kind = 'postFight';
      try { save(); } catch (err) {}
      try { if (S.push && typeof Push !== 'undefined') Push.update(S.reminders, (S.profile && S.profile.name) || S.fighter, Recovery.pushMetadata(S, today())).catch(() => {}); } catch (err) {}
    }
  }
  function afterWrite(x) {
    const f = pastFight();
    if (!f || !x || x.date !== f) return;
    syncHold(f);
    if (!Insights.fightCheckMissing(x)) {
      const el = document.getElementById('pfCheckCard') || document.getElementById('pfHoldCard');
      if (el) el.outerHTML = card();
    }
  }
  function holdCard(d = today()) {
    const holds = activeHolds(d);
    if (!holds.length) return '';
    const other = ((S.recovery && S.recovery.holds) || []).some(h => !Recovery.isPostFightHold(h) && !Recovery.isCleared(h, d));
    return `<div class="card fd-checkin" id="pfHoldCard"><h3 style="margin:0">🩺 Training paused</h3>
     <p style="margin:6px 0 10px">You reported an injury, concussion or pain from the fight. Training stays paused until you tick that you are cleared to train again.</p>
     <label class="chkrow" id="pfClearRow"><input type="checkbox" id="pfCleared" data-pfclear="1"> I am cleared to train again</label>
     <p class="muted" style="margin:8px 0 0">${other ? 'A clinician or commission care note is also on file. Ticking this box only lifts the post-fight pause; it does not replace professional clearance.' : 'This does not replace medical advice. Talk with your coach and a qualified professional if you need to.'}</p></div>`;
  }
  function checkinCard(f) {
    const html = FightDay.checkinHtml(f)
      .replace('<h3 style="margin:0">🩺 Fight-day check-in</h3>', '<h3 style="margin:0">🩺 After the fight</h3>')
      .replace('Any yes needs a short description.', 'First open after fight day (' + e(f) + '). Any yes needs a short description. A yes on injury, concussion or pain pauses training until you tick that you are cleared to train again. Feeling ill is recorded but does not pause training.')
      .replace("Tell your coach and the event doctor before you compete. This app can't clear you to fight.", 'Tell your coach. A yes on injury, concussion or pain pauses training until you tick that you are cleared to train again.');
    return `<div class="card fd-checkin" id="pfCheckCard">${html}</div>`;
  }
  function card(d = today()) {
    const f = due(d);
    if (f) return checkinCard(f);
    return holdCard(d);
  }
  function clear(d = today()) {
    Recovery.clearPostFightHolds(S.recovery, d);
    try { save(); } catch (err) {}
    try { if (S.push && typeof Push !== 'undefined') Push.update(S.reminders, (S.profile && S.profile.name) || S.fighter, Recovery.pushMetadata(S, today())).catch(() => {}); } catch (err) {}
    const el = document.getElementById('pfHoldCard');
    if (el) {
      const other = Recovery.restricted(S.recovery, d);
      el.outerHTML = `<div class="card fd-checkin" id="pfHoldCard"><h3 style="margin:0">🩺 Cleared to train</h3><p style="margin:6px 0 0">You marked yourself cleared to train again.${other ? ' A clinician or commission care note is still on file, so training stays paused until that is cleared.' : ''}</p></div>`;
    } else if (typeof show === 'function' && typeof cur !== 'undefined') show(cur);
  }
  function install() {
    document.addEventListener('change', ev => {
      const t = ev.target;
      if (!t || !t.dataset || !t.dataset.pfclear) return;
      ev.preventDefault();
      if (t.checked) clear();
      else t.checked = true;
    }, true);
  }
  return { pastFight, due, card, afterWrite, syncHold, activeHolds, clear, install, sourceOf };
})();
