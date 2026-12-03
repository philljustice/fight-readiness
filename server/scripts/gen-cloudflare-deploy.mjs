// Generates /tmp/crdeploy/deploy.js: an `execute` script for the Cloudflare connector that uploads the
// staging Worker (bundle from `wrangler deploy --dry-run --outdir /tmp/crdeploy/out`) plus static assets,
// the D1 binding and the staging vars. Used because wrangler on the box has no Cloudflare login.
// Needs `npm i hash-wasm` in /tmp/crdeploy (assets are hashed with blake3 like wrangler does).
import { createBLAKE3 } from 'hash-wasm';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, extname, relative } from 'node:path';
const root = '/workspace/fight-readiness-app/server/staging-site';
const walk = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const h = await createBLAKE3();
const manifest = {}, files = {};
for (const p of walk(root)) {
  const b64 = readFileSync(p).toString('base64');
  const hash = (h.init(), h.update(b64), h.update(extname(p).slice(1)), h.digest('hex')).slice(0, 32);
  const key = '/' + relative(root, p).split('\\').join('/');
  manifest[key] = { hash, size: statSync(p).size };
  files[hash] = { b64, type: ({'.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.json':'application/json','.webmanifest':'application/manifest+json','.ics':'text/calendar','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf'})[extname(p)] || 'application/octet-stream' };
}
const code = readFileSync('/tmp/crdeploy/out/index.js', 'utf8');
// Plain-text vars come straight from wrangler.toml [vars], so the deploy matches the repo config.
const toml = readFileSync('/workspace/fight-readiness-app/server/wrangler.toml', 'utf8');
const varsBlock = (/\[vars\]([\s\S]*?)\n\[/.exec(toml) || [])[1] || '';
const vars = [...varsBlock.matchAll(/^([A-Z_]+)\s*=\s*"([^"]*)"/gm)].map(([, name, text]) => ({ type: 'plain_text', name, text }));
if (!vars.find(v => v.name === 'ENVIRONMENT' && v.text === 'staging')) throw new Error('wrangler.toml vars missing ENVIRONMENT=staging');
const script = `async () => {
  const manifest = ${JSON.stringify(manifest)};
  const files = ${JSON.stringify(files)};
  const code = ${JSON.stringify(code)};
  const name = 'cornerready-staging-api';
  const sess = await cloudflare.request({ method: 'POST', path: \`/accounts/\${accountId}/workers/scripts/\${name}/assets-upload-session\`, body: { manifest } });
  let jwt = sess.result.jwt; const buckets = sess.result.buckets || [];
  const info = { buckets: buckets.length, needed: buckets.flat().length };
  for (const bucket of buckets) {
    const fd = new FormData();
    for (const hash of bucket) fd.append(hash, new Blob([files[hash].b64], { type: files[hash].type }), hash);
    const up = await cloudflare.request({ method: 'POST', path: \`/accounts/\${accountId}/workers/assets/upload\`, query: { base64: true }, headers: { Authorization: 'Bearer ' + jwt }, body: fd });
    if (up.result && up.result.jwt) jwt = up.result.jwt;
  }
  const metadata = { main_module: 'index.js', compatibility_date: '2026-08-01',
    assets: { jwt, config: { not_found_handling: 'none' } },
    bindings: [
      { type: 'd1', name: 'DB', id: 'e419e80a-7a6a-4783-8937-1bd7208799b5' },
      { type: 'assets', name: 'ASSETS' },
      ...${JSON.stringify(vars)} ] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('index.js', new Blob([code], { type: 'application/javascript+module' }), 'index.js');
  const put = await cloudflare.request({ method: 'PUT', path: \`/accounts/\${accountId}/workers/scripts/\${name}\`, body: form });
  const sd = await cloudflare.request({ method: 'POST', path: \`/accounts/\${accountId}/workers/scripts/\${name}/subdomain\`, body: { enabled: true, previews_enabled: false } });
  return { info, put: { id: put.result && put.result.id }, sub: sd.result };
}`;
writeFileSync('/tmp/crdeploy/deploy.js', script);
console.log(Object.keys(manifest).length, 'files;', script.length, 'bytes');
