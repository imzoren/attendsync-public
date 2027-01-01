/**
 * Staging check: dashboard Manila-timezone helpers + attendance-cache reset.
 * Verifies the DEPLOYED assets (not just local files) by fetching them from the
 * staging origin, evaluating the shipped functions, and counting the cache reset.
 *
 *   $env:API_BASE="https://attendsync-api-staging.mondigozoren6.workers.dev"
 *   node tests/manila-verify.mjs
 */
import vm from 'node:vm';

const BASE = (process.env.API_BASE || 'https://attendsync-api-staging.mondigozoren6.workers.dev').replace(/\/+$/, '');
const fail = [];
const pass = [];
const check = (name, cond, detail) => { (cond ? pass : fail).push(name); console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + JSON.stringify(detail) : ''}`); };

async function get(p) { const r = await fetch(BASE + p); if (!r.ok) throw new Error(p + ' -> ' + r.status); return r.text(); }

function extractFn(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  let depth = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) { if (src[j] === '{') depth++; else if (src[j] === '}') { depth--; if (depth === 0) { j++; break; } } }
  return src.slice(i, j);
}

const charts = await get('/js/dashboard/charts.js');
const dash = await get('/js/dashboard/dashboard.js');

const src = [extractFn(charts, 'manilaYMD'), extractFn(charts, 'shiftYMD')].filter(Boolean).join('\n');
check('deployed charts.js defines manilaYMD + shiftYMD', !!extractFn(charts, 'manilaYMD') && !!extractFn(charts, 'shiftYMD'));
check('deployed charts.js exposes window.manilaYMD', charts.includes('window.manilaYMD'));

const ctx = { Intl, Date, String }; vm.createContext(ctx);
vm.runInContext(src + '\nglobalThis.__m=manilaYMD; globalThis.__s=shiftYMD;', ctx);

// Manila is UTC+8: 2026-10-18 16:30Z == 2026-10-19 00:30 Manila; 15:30Z == 23:30 same day.
check('manilaYMD crosses the date at Manila midnight', ctx.__m(new Date('2026-10-18T16:30:00Z')) === '2026-10-19', { got: ctx.__m(new Date('2026-10-18T16:30:00Z')) });
check('manilaYMD keeps the same date before Manila midnight', ctx.__m(new Date('2026-10-18T15:30:00Z')) === '2026-10-18', { got: ctx.__m(new Date('2026-10-18T15:30:00Z')) });
check('shiftYMD(ymd,-6) yields the 7-day window start', ctx.__s('2026-10-19', -6) === '2026-10-13', { got: ctx.__s('2026-10-19', -6) });

// The dashboard range must be built from manilaYMD, not UTC toISOString of "now".
check('deployed charts.js builds the daily window from manilaYMD', /dateParam\s*=\s*'&date='\s*\+\s*todayYMD/.test(charts));

// Cache reset: the declaration plus a reset inside loadDashboardData => >= 2.
const resets = (dash.match(/attendanceCache\s*=\s*\{\}/g) || []).length;
check('deployed dashboard.js resets attendanceCache (>=2 occurrences)', resets >= 2, { occurrences: resets });
check('deployed dashboard.js uses manilaYMD', dash.includes('manilaYMD'));

console.log(`\nmanila/cache staging check: ${pass.length} passed, ${fail.length} failed`);
process.exit(fail.length ? 1 : 0);
