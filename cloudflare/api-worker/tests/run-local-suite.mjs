/**
 * Runs the live HTTP suites (legacy + integration + gaps) against a PRIVATE
 * local Worker + D1, never production. Mirrors the staging run but with zero
 * blast radius.
 *   node tests/run-local-suite.mjs
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = Number(process.env.SUITE_PORT || 8795);
const PERSIST = './.d1suite/state';
const BASE = `http://127.0.0.1:${PORT}`;
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FILES = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['tests/legacy.test.mjs', 'tests/integration.test.mjs', 'tests/legacy.gaps.test.mjs'];

function d1(sql) {
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --command "${sql}" --persist-to=${PERSIST}`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
}
let child = null;
async function start() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`, '--var', 'ENVIRONMENT:staging'],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 120000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return true; } catch { /* */ }
    if (Date.now() > deadline) return false;
    await sleep(1500);
  }
}
function stop() { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } child = null; } }

let code = 1;
try {
  rmSync('./.d1suite', { recursive: true, force: true });
  mkdirSync('./.d1suite', { recursive: true });
  d1('SELECT 1');
  for (const f of ['../d1/schema.sql', '../d1/seed.sql']) {
    execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${f}`,
      { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  }
  if (!(await start())) throw new Error('local worker did not start');
  console.log(`running ${FILES.join(', ')} against ${BASE}\n`);
  const r = spawnSync('node', ['--test', '--test-concurrency=1', ...FILES], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, env: { ...process.env, API_BASE: BASE, LEGACY_BASE: BASE, WRANGLER_SEND_METRICS: 'false' },
  });
  process.stdout.write(r.stdout || '');
  if (r.stderr) process.stderr.write(r.stderr);
  console.log(`\n[node --test exit status: ${r.status}]`);
  code = r.status === 0 ? 0 : 1;
} catch (e) {
  if (e.stdout) console.log(e.stdout.toString());
  if (e.stderr) console.error(e.stderr.toString());
  console.error('suite runner error:', e.message);
} finally {
  stop();
  if (process.env.SUITE_KEEP !== '1') { try { rmSync('./.d1suite', { recursive: true, force: true }); } catch { /* */ } }
}
process.exit(code);
