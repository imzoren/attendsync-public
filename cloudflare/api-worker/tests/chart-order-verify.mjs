/**
 * Staging check: /backend/attendance_stats.php?action=get_chart_data returns
 * daily_attendance in chronological (oldest -> newest) order, as the deployed
 * worker's legacy.js sorts it. Requires a few attendance rows on distinct dates
 * (the caller seeds disposable rows and deletes them afterwards).
 *
 *   $env:API_BASE="..."  node tests/chart-order-verify.mjs
 */
const BASE = (process.env.API_BASE || '').replace(/\/+$/, '');
const PW = 'TestPass123!';

const cookiesFrom = (res) => {
  const raw = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  return raw.map((c) => String(c).split(';')[0]).join('; ');
};

const lr = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PW }) });
const lj = await lr.json();
const cookie = cookiesFrom(lr);
if (!lj.success) { console.log('FAIL login:', JSON.stringify(lj)); process.exit(1); }

const r = await fetch(BASE + '/backend/attendance_stats.php?action=get_chart_data&start_date=2026-10-01&end_date=2026-10-31', { headers: { cookie } });
const j = await r.json();
const days = (j.data?.daily_attendance || []).map((d) => d.date);
const ascending = days.every((d, i) => i === 0 || days[i - 1] <= d);
console.log('daily_attendance dates:', days.join(', ') || '(none)');
console.log('ascending (oldest -> newest):', ascending);
console.log(ascending && days.length >= 3 ? 'ok   sorted chart data' : 'FAIL sorted chart data');
process.exit(ascending && days.length >= 3 ? 0 : 1);
