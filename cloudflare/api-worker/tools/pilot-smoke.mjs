/**
 * Controlled pilot smoke/load check against a DEPLOYED Worker.
 *
 * Defaults to staging and refuses production unless ALLOW_PROD_TESTS=1.
 * Read-only apart from login (last_login) and logout — no student records are
 * created, changed, or deleted.
 *
 *   node tools/pilot-smoke.mjs
 *   $env:API_BASE="https://attendsync-api-staging.mondigozoren6.workers.dev"
 *   $env:CONCURRENCY="20"
 *
 * Emits a JSON summary (login success rate, per-endpoint latency percentiles,
 * HTTP 5xx count) and exits non-zero if any request fails.
 */
const STAGING_BASE = 'https://attendsync-api-staging.mondigozoren6.workers.dev';
const BASE = (process.env.API_BASE || STAGING_BASE).replace(/\/+$/, '');
const CONCURRENCY = Math.max(1, parseInt(process.env.CONCURRENCY || '20', 10) || 20);
const USER = process.env.AS_USER || 'admin';
const PASS = process.env.AS_PASS || 'TestPass123!';

if (/attendsync-api\./.test(BASE) && !process.env.ALLOW_PROD_TESTS) {
  console.error(`Refusing to load-test production (${BASE}). Set ALLOW_PROD_TESTS=1 to override.`);
  process.exit(2);
}

async function once(path, init = {}) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}${path}`, init);
  const body = await res.text();
  return {
    path, status: res.status, ms: performance.now() - t0, bytes: body.length, body,
    headers: res.headers,
  };
}
const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] * 10) / 10;
};

const summary = { base: BASE, concurrency: CONCURRENCY, login: null, endpoints: {}, failures: [] };

// ---- login -------------------------------------------------------------
const login = await once('/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
});
let loginJson = null;
try { loginJson = JSON.parse(login.body); } catch { /* */ }
summary.login = {
  status: login.status,
  ms: Math.round(login.ms * 10) / 10,
  success: loginJson?.success === true,
  role: loginJson?.data?.user?.role ?? null,
};
const sessionCookie = (/as_session=[^;]+/.exec(login.headers.get('set-cookie') || '') || [])[0];
const csrf = loginJson?.data?.csrf_token || null;
if (!summary.login.success || !sessionCookie) {
  summary.failures.push(`login ${login.status} (cookie=${Boolean(sessionCookie)})`);
  console.log(JSON.stringify(summary, null, 2));
  process.exit(1);
}

// ---- invalid credentials (uniform, safe message) -----------------------
const bad = await once('/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: USER, password: 'definitely-wrong' }),
});
summary.invalidLogin = {
  status: bad.status,
  message: (() => { try { return JSON.parse(bad.body)?.message; } catch { return null; } })(),
};

// ---- CSRF rejection (rejected before any write) -----------------------
const csrfProbe = await once('/api/settings', {
  method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
  body: JSON.stringify({ school_name: 'x' }),
});
summary.csrfWithoutToken = csrfProbe.status;
if (csrfProbe.status !== 403 && csrfProbe.status !== 400) {
  summary.failures.push(`CSRF probe returned ${csrfProbe.status}`);
}

// ---- concurrent reads --------------------------------------------------
const endpoints = [
  ['GET', '/api/dashboard/stats'],
  ['GET', '/api/students?limit=25&page=1'],
  ['GET', '/api/session'],
];
for (const [method, path] of endpoints) {
  const results = await Promise.all(Array.from({ length: CONCURRENCY }, () =>
    once(path, { method, headers: { Cookie: sessionCookie } })));
  const statuses = {};
  for (const r of results) statuses[r.status] = (statuses[r.status] || 0) + 1;
  const bad5xx = results.filter((r) => r.status >= 500).length;
  const nonOk = results.filter((r) => r.status < 200 || r.status >= 300).length;
  const times = results.map((r) => r.ms);
  summary.endpoints[path] = {
    requests: results.length,
    statuses,
    five_xx: bad5xx,
    non_2xx: nonOk,
    p50_ms: pct(times, 50),
    p95_ms: pct(times, 95),
    max_ms: pct(times, 100),
    bytes_avg: Math.round(results.reduce((n, r) => n + r.bytes, 0) / results.length),
  };
  if (bad5xx || nonOk) summary.failures.push(`${path}: 5xx=${bad5xx} non2xx=${nonOk}`);
}

// ---- static frontend ---------------------------------------------------
const page = await once('/', { headers: { Cookie: sessionCookie } });
const asset = await once('/js/core/config.js');
summary.frontend = {
  page_status: page.status,
  page_bytes: page.bytes,
  page_has_app_markup: /<title>[^<]*(AttendSync|Attendance Monitoring System)/i.test(page.body) || /id="login/i.test(page.body) || /PAGE_REGISTRY/i.test(page.body),
  asset_status: asset.status,
  asset_bytes: asset.bytes,
};
if (page.status !== 200) summary.failures.push(`frontend / ${page.status}`);
if (asset.status !== 200) summary.failures.push(`asset config.js ${asset.status}`);

// ---- logout ------------------------------------------------------------
const logout = await once('/api/logout', {
  method: 'POST', headers: { Cookie: sessionCookie, ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
});
summary.logout = { status: logout.status };
if (logout.status >= 400) summary.failures.push(`logout ${logout.status}`);

console.log(JSON.stringify(summary, null, 2));
process.exit(summary.failures.length ? 1 : 0);
