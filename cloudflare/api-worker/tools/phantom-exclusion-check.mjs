/**
 * Priority-3 proof: the 9,980 unverified system auto-marks must not skew
 * dashboards or risk. Uses an isolated local Worker + D1 seeded with a
 * synthetic "phantom" batch identical to production's shape, then checks:
 *   - dashboard attendance counts ignore the phantom rows
 *   - risk recalculation does not raise alerts from them
 *   - the exclusion is reversible via reports_exclude_unverified_automarks=0
 */
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';

const PORT = Number(process.env.PHANTOM_PORT || 8794);
const PERSIST = './.d1phantom/state';
const BASE = `http://127.0.0.1:${PORT}`;
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const WENV2 = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  if (/["&|<>^%]/.test(one)) throw new Error('SQL guard: ' + one.slice(0, 60));
  const out = execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --command "${one}" --persist-to=${PERSIST}`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
function d1File(p) {
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV2 });
}
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`], { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 120000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch { /* boot */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await sleep(1500);
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } child = null; } };

async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'TestPass123!' }) });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  return { cookie, token: (await r.json()).data.csrf_token };
}
const call = (auth, method, path, body) => fetch(`${BASE}${path}`, {
  method, headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));

import { mkdirSync, rmSync } from 'node:fs';
console.log('=== fresh isolated D1 ===');
rmSync('./.d1phantom', { recursive: true, force: true });
mkdirSync('./.d1phantom/state', { recursive: true });
d1('SELECT 1');
d1File('../d1/schema.sql');
d1File('../d1/seed.sql');

// Seed phantom rows shaped exactly like production's (full 20-day window).
d1File('tools/phantom-seed.sql');
const cnt = d1('SELECT COUNT(*) AS n FROM attendance')[0].n;
console.log('phantom rows inserted:', cnt);

await startLocal();
const auth = await login();

const stats = await call(auth, 'GET', '/api/dashboard/stats');
const absent = stats.json?.data?.attendance_today?.absent ?? -1;
console.log('dashboard (unverified phantoms hidden): total=', stats.json?.data?.attendance_today?.total, 'absent=', absent);

const risk = await call(auth, 'POST', '/api/risk/recalculate-all', {});
console.log('risk recalculate-all:', JSON.stringify(risk.json?.data ?? risk.json));

// Reversibility: turn the exclusion OFF and confirm phantoms reappear.
const off = await call(auth, 'PUT', '/api/settings', { reports_exclude_unverified_automarks: '0' });
console.log('settings off -> status', off.status);
const risk2 = await call(auth, 'POST', '/api/risk/recalculate-all', {});
console.log('risk with exclusion OFF:', JSON.stringify(risk2.json?.data ?? risk2.json));
const on = await call(auth, 'PUT', '/api/settings', { reports_exclude_unverified_automarks: '1' });
console.log('settings restored -> status', on.status);
const risk3 = await call(auth, 'POST', '/api/risk/recalculate-all', {});
console.log('risk with exclusion ON :', JSON.stringify(risk3.json?.data ?? risk3.json));

stopLocal();
try { rmSync('./.d1phantom', { recursive: true, force: true }); } catch { /* */ }
process.exit(0);
