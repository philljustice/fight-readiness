// Staging account screen: "not configured" state, and that the live app never loads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';

const src = readFileSync(new URL('../staging-ui/account.js', import.meta.url), 'utf8');

function boot(config, search = '') {
  const { window, document } = parseHTML('<!doctype html><html><head></head><body><div id="app"></div></body></html>');
  const calls = [];
  window.fetch = async url => { calls.push(url); return { ok: true, json: async () => config }; };
  const loc = { search, origin: 'https://staging.example', pathname: '/' };
  new Function('window', 'document', 'location', 'fetch', 'URLSearchParams', 'atob', src)(window, document, loc, window.fetch, URLSearchParams, atob);
  return { window, document, calls };
}
const tick = () => new Promise(r => setTimeout(r, 10));

test('shows a clear "not configured yet" state when there is no publishable key', async () => {
  const { window, document, calls } = boot({ environment: 'staging', signIn: null });
  assert.ok(document.getElementById('crAcctBtn'));
  await window.CRAccount.render(); await tick();
  assert.match(document.getElementById('crNotConfigured').textContent, /not configured yet/);
  assert.deepEqual(calls, ['/v1/config']);
  assert.equal(document.querySelectorAll('script').length, 0);   // no third-party script loaded
});

test('an invite link opens the account screen automatically', async () => {
  const { document } = boot({ signIn: null }, '?invite=abc');
  await tick(); await tick();
  assert.ok(document.getElementById('crAcct'));
});

test('the live app files never reference the staging account screen or Clerk', () => {
  for (const f of ['index.html', 'sw.js', 'app.js']) {
    const t = readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.ok(!/account\.js|clerk/i.test(t), f);
  }
});
