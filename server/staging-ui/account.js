/* CornerReady STAGING account screen: sign-up/sign-in (Clerk prebuilt components), coach invites
   and consent. Injected only into the staging copy by scripts/build-staging-site.mjs; the live app
   never loads this file. Config (the public Clerk publishable key) comes from GET /v1/config. */
(function () {
  'use strict';
  const SCOPES = [['training', 'Training'], ['sleep', 'Sleep'], ['nutrition', 'Nutrition'], ['wellness', 'Wellness'], ['hydration', 'Hydration'],
    ['screen', 'Screen time'], ['family', 'Family'], ['weight', 'Weight'], ['camp', 'Fight & camp plan'], ['injury', 'Injury holds & post-fight'], ['profile', 'Profile']];
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const S = { cfg: null, clerkReady: null, me: null, lastCode: null, msg: '' };
  const inviteParam = () => { try { return new URLSearchParams(location.search).get('invite') || ''; } catch (e) { return ''; } };

  function css() {
    if (document.getElementById('crAcctCss')) return;
    const s = document.createElement('style'); s.id = 'crAcctCss';
    s.textContent = `#crAcctBtn{position:fixed;top:30px;right:8px;z-index:99998;background:#E1A42B;color:#000;border:0;border-radius:16px;padding:6px 12px;font:600 13px system-ui}
#crAcct{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.92);color:#DEDEDE;overflow:auto;font:15px system-ui;padding:40px 16px 24px}
#crAcct .box{max-width:520px;margin:0 auto}#crAcct h2{color:#E1A42B;margin:0 0 8px}#crAcct h3{color:#E1A42B;margin:18px 0 6px;font-size:16px}
#crAcct button{background:#E1A42B;color:#000;border:0;border-radius:8px;padding:7px 12px;font-weight:600;margin:4px 4px 4px 0}
#crAcct button.ghost{background:transparent;color:#DEDEDE;border:1px solid #DEDEDE}#crAcct input[type=text]{width:100%;padding:8px;border-radius:6px;border:1px solid #555;background:#111;color:#DEDEDE;box-sizing:border-box}
#crAcct .card{border:1px solid #333;border-radius:10px;padding:10px;margin:8px 0}#crAcct .muted{opacity:.7;font-size:13px}#crAcct label{display:inline-block;margin:3px 10px 3px 0}
#crAcct .code{word-break:break-all;background:#111;padding:8px;border-radius:6px;border:1px dashed #E1A42B}#crAcct .close{position:absolute;top:34px;right:12px}`;
    document.head.appendChild(s);
  }

  async function getConfig() {
    if (S.cfg) return S.cfg;
    try { const r = await fetch('/v1/config', { cache: 'no-store' }); S.cfg = r.ok ? await r.json() : { signIn: null }; } catch (e) { S.cfg = { signIn: null }; }
    return S.cfg;
  }

  function loadScript(src, attrs) {
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src; s.async = true; s.crossOrigin = 'anonymous';
      for (const [k, v] of Object.entries(attrs || {})) s.setAttribute(k, v);
      s.onload = res; s.onerror = () => rej(new Error('Could not load sign-in (' + src.split('/npm/')[1] + ')'));
      document.head.appendChild(s);
    });
  }
  // Clerk's documented CDN setup: UI bundle + clerk-js from the instance's Frontend API host,
  // which is encoded in the publishable key.
  function loadClerk(pk) {
    if (S.clerkReady) return S.clerkReady;
    S.clerkReady = (async () => {
      const host = atob(pk.split('_')[2]).replace(/\$$/, '');
      if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error('Sign-in key looks wrong');
      await loadScript(`https://${host}/npm/@clerk/ui@1/dist/ui.browser.js`);
      await loadScript(`https://${host}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, { 'data-clerk-publishable-key': pk });
      await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
      window.Clerk.addListener(() => { if (document.getElementById('crAcct')) render(); });
      return window.Clerk;
    })();
    S.clerkReady.catch(() => { S.clerkReady = null; });
    return S.clerkReady;
  }

  async function api(method, path, body) {
    const token = await window.Clerk.session.getToken();
    const r = await fetch(path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ('Request failed (' + r.status + ')'));
    return data;
  }

  function panel(html) {
    let el = document.getElementById('crAcct');
    if (!el) { el = document.createElement('div'); el.id = 'crAcct'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Account'); document.body.appendChild(el); el.addEventListener('click', onClick); }
    el.innerHTML = `<button class="ghost close" data-act="close">Close</button><div class="box"><h2>Account <span class="muted">(staging test)</span></h2>${S.msg ? `<p class="card">${esc(S.msg)}</p>` : ''}${html}</div>`;
    return el;
  }

  async function render() {
    css();
    const cfg = await getConfig();
    if (!cfg.signIn) {
      panel(`<div class="card" id="crNotConfigured"><b>Sign-in is not configured yet.</b><p>Accounts, coach invites and sharing will appear here once the sign-in service is connected to this staging site. Nothing you log is sent anywhere until then.</p></div>`);
      return;
    }
    panel('<p class="muted">Loading sign-in…</p>');
    let clerk;
    try { clerk = await loadClerk(cfg.signIn.publishableKey); } catch (e) { panel(`<div class="card">${esc(e.message)}. Check your connection and try again.</div>`); return; }
    if (!clerk.isSignedIn) {
      const el = panel(`<p>Sign in or create an account with an email code or Google.</p>${inviteParam() ? '<p class="card">You opened a coach invite. Sign in with <b>your own</b> coach account to accept it.</p>' : ''}<div id="crSignIn"></div>`);
      clerk.mountSignIn(el.querySelector('#crSignIn'));
      return;
    }
    try { S.me = await api('GET', '/v1/me'); } catch (e) { panel(`<div class="card">${esc(e.message)}</div>`); return; }
    const me = S.me;
    let body = `<div class="card"><div id="crUserBtn" style="float:right"></div><b>${esc(me.displayName || 'No name yet')}</b> · ${esc(me.role)}<br>
      <input type="text" id="crName" maxlength="80" placeholder="Name your coach or fighter will see" value="${esc(me.displayName)}"><button data-act="name">Save name</button></div>`;
    body += me.role === 'coach' ? await coachHtml() : await fighterHtml(me.id);
    body += `<h3>Delete account data</h3><p class="muted">Removes everything this staging server holds for this account and ends all coach sharing. Your Clerk sign-in is managed from the account menu above.</p><button class="ghost" data-act="delete">Delete my server data</button>`;
    const el = panel(body);
    try { clerk.mountUserButton(el.querySelector('#crUserBtn')); } catch (e) {}
  }

  async function fighterHtml(fid) {
    const [invites, consents] = await Promise.all([api('GET', `/v1/fighters/${fid}/invites`), api('GET', `/v1/fighters/${fid}/consents`)]);
    const active = consents.filter(c => !c.revoked_at);
    let h = `<h3>Your coaches</h3><p class="muted">A coach sees nothing until you choose what to share. You can stop sharing at any time and it takes effect immediately.</p>`;
    const coaches = invites.filter(i => i.status === 'accepted');
    if (!coaches.length) h += '<p class="muted">No coach linked yet.</p>';
    for (const i of coaches) {
      const c = active.find(x => x.coach_id === i.coachId);
      h += `<div class="card" data-coach="${esc(i.coachId)}"><b>${esc(i.coachName || 'Coach')}</b><br>${c ? `Sharing: ${esc(c.scopes.map(s => (SCOPES.find(x => x[0] === s) || [s, s])[1]).join(', '))}` : 'Not sharing anything'}<br>
        ${SCOPES.map(([k, l]) => `<label><input type="checkbox" value="${k}" ${c && c.scopes.includes(k) ? 'checked' : ''}> ${l}</label>`).join('')}<br>
        <button data-act="grant" data-coach="${esc(i.coachId)}">${c ? 'Update sharing' : 'Share selected'}</button>${c ? `<button class="ghost" data-act="revoke" data-id="${esc(c.id)}">Stop sharing</button>` : ''}<button class="ghost" data-act="unlink" data-id="${esc(i.id)}">Remove coach</button></div>`;
    }
    h += `<h3>Invite a coach</h3><p class="muted">Creates a one-time link that expires in 7 days. Send it only to your coach.</p><button data-act="invite">Create invite link</button>`;
    if (S.lastCode) { const link = location.origin + '/?invite=' + encodeURIComponent(S.lastCode); h += `<div class="card"><p>Send this to your coach (shown once):</p><div class="code" id="crInviteLink">${esc(link)}</div><button data-act="copy">Copy link</button></div>`; }
    const pending = invites.filter(i => i.status === 'pending');
    for (const i of pending) h += `<div class="card muted">Invite waiting · expires ${esc(i.expiresAt.slice(0, 10))} <button class="ghost" data-act="unlink" data-id="${esc(i.id)}">Cancel</button></div>`;
    return h;
  }

  async function coachHtml() {
    const [links, sharing] = await Promise.all([api('GET', '/v1/coach/links'), api('GET', '/v1/coach/fighters')]);
    let h = `<h3>Accept an invite</h3><input type="text" id="crCode" placeholder="Invite code or link" value="${esc(inviteParam())}"><button data-act="accept">Accept invite</button><h3>Your fighters</h3>`;
    if (!links.length) h += '<p class="muted">No fighters yet.</p>';
    for (const l of links) { const s = sharing.find(x => x.fighterId === l.fighterId); h += `<div class="card"><b>${esc(l.displayName || 'Fighter')}</b><br>${s ? 'Sharing: ' + esc(s.scopes.join(', ')) : 'Waiting for the fighter to share'}</div>`; }
    return h;
  }

  async function onClick(ev) {
    const b = ev.target.closest('button[data-act]'); if (!b) return;
    const act = b.dataset.act, fid = S.me && S.me.id;
    if (act === 'close') { document.getElementById('crAcct').remove(); S.lastCode = null; S.msg = ''; return; }
    try {
      S.msg = '';
      if (act === 'name') { await api('PUT', '/v1/me', { displayName: document.getElementById('crName').value }); S.msg = 'Name saved.'; }
      if (act === 'invite') { S.lastCode = (await api('POST', `/v1/fighters/${fid}/invites`)).code; }
      if (act === 'copy') { await navigator.clipboard.writeText(document.getElementById('crInviteLink').textContent); S.msg = 'Link copied.'; }
      if (act === 'grant') {
        const scopes = [...b.closest('.card').querySelectorAll('input[type=checkbox]:checked')].map(x => x.value);
        if (!scopes.length) { S.msg = 'Tick at least one area, or use Stop sharing.'; }
        else { await api('POST', `/v1/fighters/${fid}/consents`, { coachId: b.dataset.coach, scopes }); S.msg = 'Sharing updated.'; }
      }
      if (act === 'revoke') { await api('DELETE', `/v1/fighters/${fid}/consents/${b.dataset.id}`); S.msg = 'Sharing stopped.'; }
      if (act === 'unlink') { if (!confirm('Remove this coach or invite? Any sharing stops now.')) return; await api('DELETE', `/v1/fighters/${fid}/invites/${b.dataset.id}`); }
      if (act === 'accept') {
        let code = document.getElementById('crCode').value.trim(); const m = /[?&]invite=([^&#\s]+)/.exec(code); if (m) code = decodeURIComponent(m[1]);
        const r = await api('POST', '/v1/invites/accept', { code }); S.msg = `Linked with ${r.fighterName || 'the fighter'}. You'll see their data once they choose what to share.`;
        try { history.replaceState(null, '', location.pathname); } catch (e) {}
      }
      if (act === 'delete') {
        if (!confirm('Delete everything this staging server holds for your account?') || !confirm('Really delete?')) return;
        await api('DELETE', '/v1/me', { confirm: 'DELETE' }); S.msg = 'Server data deleted.'; await window.Clerk.signOut();
      }
    } catch (e) { S.msg = e.message; }
    render();
  }

  function init() {
    if (document.getElementById('crAcctBtn')) return;
    css();
    const b = document.createElement('button'); b.id = 'crAcctBtn'; b.type = 'button'; b.textContent = 'Account';
    b.addEventListener('click', render); document.body.appendChild(b);
    if (inviteParam()) render();
  }
  window.CRAccount = { init, render, _state: S };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
