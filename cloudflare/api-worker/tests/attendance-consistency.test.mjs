/**
 * Regression: cross-surface attendance consistency.
 *
 * Root-cause guard for the two production defects:
 *   #1 Dashboard reported every student Absent while SF2 showed an empty cell
 *      for the very same student/date.
 *   #2 (SF4) fabricated an Absent for every empty past school day.
 *
 * The invariant asserted here is the documented one (backend/attendance_logic.php):
 *   - a missing row is NEVER Absent by itself;
 *   - a date is "finalized" once EVERY enabled session's Time-In window has
 *     closed (canonical att_finalizeState) — the SAME rule for Dashboard, SF2
 *     grid, SF2 export and SF4. `date < today` is NOT that rule.
 *
 * Runs against a private local D1 + `wrangler dev` (never production):
 *   node tests/attendance-consistency.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { isDayFinalized } from '../src/attendance.js';

const PORT = Number(process.env.CONS_PORT || 8793);
const PERSIST = './.d1cons/state';
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'TestPass123!';
const G = '9'; const SEC = 'Z';
const SIDS = ['STU-CONS-000001', 'STU-CONS-000002', 'STU-CONS-000003', 'STU-CONS-000004'];
const GENDERS = ['Male', 'Female', 'Other', 'Male'];

let passed = 0; let failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

// --------------------------------------------------------------- time helpers
function manila() {
  const t = new Date(Date.now() + 8 * 3600 * 1000);
  return { date: t.toISOString().slice(0, 10), minutes: t.getUTCHours() * 60 + t.getUTCMinutes() };
}
function addDays(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}
const NOW = manila();
const TODAY = NOW.date;
// The SF2 matrix is fetched for TODAY's month, so the "past" fixture must live
// in that same month. Use the most recent weekday before today; if none exists
// (run on the 1st, or only weekend days elapsed), PAST is null and the
// past-day assertions are skipped rather than failing on a missing column.
function prevWeekdayInMonth(todayStr) {
  let d = addDays(todayStr, -1);
  for (let i = 0; i < 7; i++) {
    if (d.slice(0, 7) !== todayStr.slice(0, 7)) return null;
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow >= 1 && dow <= 5) return d;
    d = addDays(d, -1);
  }
  return null;
}
const PAST = prevWeekdayInMonth(TODAY);
const MONTH = parseInt(TODAY.slice(5, 7), 10);
const YEAR = parseInt(TODAY.slice(0, 4), 10);

// ---------------------------------------------------------------- D1 access
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-db', '--local',
    '--json', `--command "${one}"`, `--persist-to=${PERSIST}`];
  const out = execFileSync(`npx ${args.join(' ')}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
function d1File(path) {
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${path}`, {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
  });
}

// ------------------------------------------------------- local dev lifecycle
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`, '--var', 'ENVIRONMENT:staging'],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 120000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; }
    catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
function stopLocal() {
  if (!child) return;
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* gone */ }
  child = null;
}

// --------------------------------------------------------------- HTTP helper
let auth = null;
async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PW }),
  });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  const body = await r.json();
  auth = { cookie, token: body?.data?.csrf_token };
  return auth;
}
async function getJson(path) {
  const r = await fetch(`${BASE}${path}`, { headers: { Cookie: auth.cookie } });
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(`non-JSON from ${path}: ${text.slice(0, 200)}`); }
}
async function getRaw(path) {
  const r = await fetch(`${BASE}${path}`, { headers: { Cookie: auth.cookie } });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, contentType: r.headers.get('content-type') || '', bytes: buf };
}

const dashboard = () => getJson(`/backend/attendance_stats.php?action=get_stats&grade=${G}&section=${SEC}`);
const reportDay = (date) => getJson(`/backend/attendance_stats.php?action=get_report&date=${date}&students=1&grade=${G}&section=${SEC}`);
const matrix = () => getJson(`/backend/attendance_api.php?action=get_matrix&grade=${G}&section=${SEC}&month=${MONTH}&year=${YEAR}`);
const sf4 = () => getJson(`/backend/attendance_api.php?action=get_sf4_data&grade=${G}&section=${SEC}&month=${MONTH}&year=${YEAR}`);

function cellsOf(mx) {
  const out = {};
  for (const s of (mx.data || [])) {
    out[s.student_id] = { gender: s.gender, cells: Object.fromEntries((s.attendance || []).map((a) => [a.date, a.status])) };
  }
  return out;
}

function seedFixture() {
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  const rows = SIDS.map((sid, i) => {
    const g = GENDERS[i];
    const names = ['Alpha', 'Bravo', 'Charlie', 'Delta'][i];
    return `('${sid}', 'ASNHS-CONS-00000${i + 1}', '${names}', 'Q', 'Consistency${i + 1}', '${g}', '${G}', '${SEC}', 'Guardian ${names}', 'Mother', '0917000000${i}', 'QR-CONS-000${i + 1}', 'Active', 'new', '2026-01-01 00:00:00')`;
  }).join(',\n');
  d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at) VALUES ${rows}`);
  // Guarantee TODAY and PAST are school days regardless of the run date.
  d1(`INSERT OR REPLACE INTO school_calendar (calendar_date, day_type) VALUES ('${TODAY}', 'school_day')`);
  if (PAST) d1(`INSERT OR REPLACE INTO school_calendar (calendar_date, day_type) VALUES ('${PAST}', 'school_day')`);
}

/** Insert the attendance rows used by both phases. */
function seedAttendance() {
  const sql = (sid, date, status, source, timeIn) =>
    `INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source, remarks) ` +
    `VALUES ((SELECT id FROM students WHERE student_id='${sid}'), '${date}', 'morning', '${status}', ${timeIn}, '${source}', 'seed')`;
  // TODAY: M1 + M2 auto-Absent, F1 a real Present scan, X1 no row at all.
  d1(sql(SIDS[0], TODAY, 'Absent', 'system', 'NULL'));
  d1(sql(SIDS[3], TODAY, 'Absent', 'system', 'NULL'));
  d1(sql(SIDS[1], TODAY, 'Present', 'qr', `'${TODAY} 00:05:00'`));
  if (PAST) {
    d1(sql(SIDS[0], PAST, 'Absent', 'system', 'NULL'));
    d1(sql(SIDS[3], PAST, 'Absent', 'system', 'NULL'));
    d1(sql(SIDS[1], PAST, 'Present', 'qr', `'${PAST} 00:05:00'`));
  }
}

function setCutoff(hhmm) {
  d1(`UPDATE settings SET setting_value='${hhmm}' WHERE setting_key='time_in_end'`);
  d1(`UPDATE settings SET setting_value='0' WHERE setting_key='enable_afternoon'`);
}

// ==================================================================== main
console.log(`consistency fixture | TODAY=${TODAY} PAST=${PAST} (Manila)`);

try {
  console.log('\n=== pure finalization predicate (canonical att_finalizeState) ===');
  const S = { time_in_start: '06:00', time_in_end: '08:00', enable_afternoon: '0' };
  check('past date is finalized', () => assert.equal(isDayFinalized(S, addDays(TODAY, -1), { date: TODAY, minutes: 0 }), true));
  check('future date is not finalized', () => assert.equal(isDayFinalized(S, addDays(TODAY, 1), { date: TODAY, minutes: 720 }), false));
  check('today BEFORE cutoff is not finalized', () => assert.equal(isDayFinalized(S, TODAY, { date: TODAY, minutes: 7 * 60 }), false));
  check('today AT cutoff is finalized', () => assert.equal(isDayFinalized(S, TODAY, { date: TODAY, minutes: 8 * 60 }), true));
  check('today AFTER cutoff is finalized', () => assert.equal(isDayFinalized(S, TODAY, { date: TODAY, minutes: 9 * 60 }), true));

  console.log('\n=== setup: private D1 + dev server ===');
  rmSync('./.d1cons', { recursive: true, force: true });
  mkdirSync('./.d1cons', { recursive: true });
  d1('SELECT 1');
  seedFixture();
  setCutoff('00:01'); // today is finalized for the whole test run
  seedAttendance();
  await startLocal();
  await login();
  assert.ok(auth.token, 'admin login failed');

  console.log('\n=== PHASE A: finalized day -> every surface agrees ===');
  const dashA = await dashboard();
  const repA = await reportDay(TODAY);
  const mxA = await matrix();
  const sf4A = await sf4();
  const cellsA = cellsOf(mxA);
  const expA = await getRaw(`/backend/sf2_excel_export.php?grade=${G}&section=${SEC}&month=${MONTH}&year=${YEAR}`);

  check('dashboard get_stats succeeded', () => assert.equal(dashA.success, true, JSON.stringify(dashA).slice(0, 200)));
  check('SF2 matrix returned all 4 students', () => assert.equal(Object.keys(cellsA).length, 4));
  check('SF2 matrix carries the real genders', () => {
    assert.deepEqual(SIDS.map((s) => cellsA[s].gender), GENDERS);
  });

  check('today finalized', () => assert.equal(repA.data.day_finalized, true));

  // The core #1 invariant: dashboard per-student status === SF2 cell.
  check('DASHBOARD per-student status == SF2 cell for TODAY (the defect)', () => {
    const rep = Object.fromEntries((repA.data.students || []).map((s) => [s.student_id, s.status]));
    for (const s of SIDS) assert.equal(rep[s], cellsA[s].cells[TODAY], `student ${s}`);
  });
  check('dashboard TODAY counts == SF2 TODAY cells', () => {
    const c = repA.data.stats;
    const byCell = (v) => SIDS.filter((s) => cellsA[s].cells[TODAY] === v).length;
    assert.equal(c.absent, byCell('Absent'));
    assert.equal(c.present, byCell('Present'));
  });
  check('auto Absent row shows as Absent in BOTH dashboard and SF2', () => {
    assert.equal(cellsA[SIDS[0]].cells[TODAY], 'Absent');
    assert.equal(cellsA[SIDS[3]].cells[TODAY], 'Absent');
  });
  check('a real scan is never Absent/No Record and dashboard agrees with SF2', () => {
    const rep = Object.fromEntries((repA.data.students || []).map((s) => [s.student_id, s.status]));
    const cellsPresent = cellsA[SIDS[1]].cells[TODAY];
    assert.equal(cellsPresent, 'Present', `got ${cellsPresent}`);
    assert.equal(rep[SIDS[1]], cellsPresent);
  });
  check('student with NO row is No Record (never invented Absent)', () => {
    assert.equal(cellsA[SIDS[2]].cells[TODAY], 'No Record');
  });
  // Canonical rule for single-session schools (enable_afternoon=0): a disabled
  // afternoon session imposes NO obligation, so a lone morning scan stays
  // Present — it must NOT be forced to Half-Day by a synthetic absence.
  check('single-session rule: lone morning scan -> Present', () => {
    assert.equal(cellsA[SIDS[1]].cells[TODAY], 'Present');
  });
  if (PAST) {
    check('a past day behaves identically', () => {
      assert.equal(cellsA[SIDS[0]].cells[PAST], 'Absent');
      assert.equal(cellsA[SIDS[1]].cells[PAST], 'Present');
      assert.equal(cellsA[SIDS[2]].cells[PAST], 'No Record');
    });
  } else {
    console.log('  skip  (no earlier weekday in the current month for a PAST fixture)');
  }
  check('SF2 XLSX export succeeds and is a real .xlsx (PK zip)', () => {
    assert.equal(expA.status, 200, `status ${expA.status}`);
    assert.match(expA.contentType, /spreadsheetml/, expA.contentType);
    assert.equal(expA.bytes[0], 0x50);
    assert.equal(expA.bytes[1], 0x4b);
  });

  // #2 invariant: SF4 month totals == SF2 matrix cell totals.
  check('SF4 month totals == SF2 matrix cell totals (no fabricated absences)', () => {
    const count = (v) => SIDS.reduce((n, s) => n + Object.values(cellsA[s].cells).filter((x) => x === v).length, 0);
    const asum = sf4A.data.attendance_summary;
    assert.equal(asum.absent, count('Absent'), 'absent');
    assert.equal(asum.present, count('Present'), 'present');
    assert.equal(asum.late, count('Late'), 'late');
    assert.equal(asum.half_day, count('Half-Day'), 'half_day');
    const recorded = asum.present + asum.late + asum.half_day + asum.absent + asum.excused;
    assert.equal(asum.no_record, 4 * asum.school_days - recorded, 'no_record');
  });

  stopLocal();
  await new Promise((r) => setTimeout(r, 800));

  console.log('\n=== PHASE B: in-progress day -> provisional, never finalized ===');
  setCutoff('23:59'); // today is NOT finalized unless the clock is already 23:59
  await startLocal();
  await login();
  if (NOW.minutes >= 23 * 60 + 59) {
    console.log('  skip  (ran at 23:59 Manila; cannot exercise the not-yet-finalized state)');
  } else {
    const dashB = await dashboard();
    const repB = await reportDay(TODAY);
    const mxB = await matrix();
    const cellsB = cellsOf(mxB);
    await checkAsync('today not finalized before the day is over', async () => assert.equal(repB.data.day_finalized, false));
    await checkAsync('dashboard TODAY shows 0 Absent while un-finalized', async () => assert.equal(dashB.data.today_absent, 0));
    await checkAsync('dashboard and SF2 agree on the provisional status for TODAY', async () => {
      const rep = Object.fromEntries((repB.data.students || []).map((s) => [s.student_id, s.status]));
      for (const s of SIDS) assert.equal(rep[s], cellsB[s].cells[TODAY], `student ${s}`);
    });
    await checkAsync('un-finalized auto-Absent row renders No Record (provisional), not Absent', async () => {
      assert.equal(cellsB[SIDS[0]].cells[TODAY], 'No Record');
    });
  }
  stopLocal();
} finally {
  stopLocal();
  if (process.env.CONS_KEEP !== '1') {
    try { rmSync('./.d1cons', { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

console.log(`\nattendance-consistency: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
