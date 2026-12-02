import { Miniflare } from 'miniflare';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const splitSql = s => s.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean);

// Spins up the real Worker on workerd with an in-memory D1, applies migrations and the sample seed.
export async function startWorker(bindings = {}) {
  const mf = new Miniflare({
    modules: true,
    scriptPath: join(root, 'src/index.js'),
    modulesRoot: root,
    modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
    compatibilityDate: '2026-08-01',
    d1Databases: { DB: 'test-db-' + Math.random().toString(36).slice(2) },
    bindings: { ENVIRONMENT: 'test', AUTH_PROVIDER: 'test-stub', ALLOW_TEST_IDENTITY: 'true', ...bindings },
  });
  const db = await mf.getD1Database('DB');
  const files = readdirSync(join(root, 'migrations')).filter(f => f.endsWith('.sql')).sort();
  for (const f of files) for (const s of splitSql(readFileSync(join(root, 'migrations', f), 'utf8'))) await db.prepare(s).run();
  for (const s of splitSql(readFileSync(join(root, 'seed/sample-fighters.sql'), 'utf8'))) await db.prepare(s).run();
  const call = async (as, method, path, body) => {
    const headers = { 'content-type': 'application/json' };
    if (as) headers['X-CR-Test-User'] = as;
    const r = await mf.dispatchFetch('http://localhost' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  return { mf, db, call, close: () => mf.dispose() };
}
