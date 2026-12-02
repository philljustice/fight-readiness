// Copies the app's front end into server/staging-site/ for the staging Worker's static assets,
// with a visible STAGING banner and push turned off (it must never talk to the live push worker).
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..', '..');
const out = join(here, '..', 'staging-site');
const SKIP = new Set(['server', 'push-worker', 'node_modules', '.git', 'package.json', 'package-lock.json']);

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of readdirSync(app)) {
  if (SKIP.has(f) || f.startsWith('.') || /^test.*\.js$/.test(f) || /\.md$/.test(f)) continue;
  cpSync(join(app, f), join(out, f), { recursive: statSync(join(app, f)).isDirectory() });
}
const banner = '<div id="crStaging" style="position:fixed;top:0;left:0;right:0;z-index:99999;background:#E1A42B;color:#000;font:600 12px system-ui;text-align:center;padding:3px">STAGING TEST SITE: sample data only, not the live CornerReady app</div>';
const idx = join(out, 'index.html');
writeFileSync(idx, readFileSync(idx, 'utf8').replace(/<body([^>]*)>/, `<body$1>${banner}`));
const push = join(out, 'push.js');
const src = readFileSync(push, 'utf8');
const off = src.replace(/WORKER_URL:\s*'[^']*'/, "WORKER_URL: 'https://REPLACE-ME.invalid'");
if (off === src) throw new Error('could not disable push in staging copy');
writeFileSync(push, off);
const man = join(out, 'manifest.webmanifest');
const mj = JSON.parse(readFileSync(man, 'utf8'));
mj.name = 'CornerReady STAGING'; mj.short_name = 'CR Staging';
writeFileSync(man, JSON.stringify(mj, null, 2));
console.log('staging site built at', out);
