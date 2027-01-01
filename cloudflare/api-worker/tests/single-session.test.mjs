/**
 * Regression: DISABLED-SESSION SEMANTICS.
 *
 * Root cause guarded here: a session that is switched off (enable_afternoon=0)
 * must impose NO attendance obligation. Before the fix the afternoon was coerced
 * to 'Absent' during the daily merge, so a lone morning check-in was reported as
 * 'Half-Day' (and the dashboard could never show 'Present' on a single-session
 * school). The cron's processHalfDay() additionally wrote a synthetic afternoon
 * 'Half-Day' row even when the afternoon session was disabled.
 *
 * Covers the required matrix:
 *   1. morning-only school: valid morning check-in -> correct status
 *   2. morning-only school: disabled afternoon -> no synthetic absence / no forced Half-Day
 *   3. morning-only school: Absent only when policy + cutoff authorize it
 *   4. two-session school: morning/afternoon rules unchanged
 *   5. existing attendance marks are not overwritten by the cron
 *   6. dashboard, SF2, SF4 and reports agree
 *   7. Manila cutoff boundaries
 *   8. finalized historical attendance is not silently rewritten
 *
 * Pure assertions run anywhere; the end-to-end half runs against a PRIVATE local
 * D1 + `wrangler dev` (never production). The `wrangler d1` CLI is only used
 * while the dev server is stopped (both open the same SQLite file).
 *   node tests/single-session.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { mergeDailyStatus, sessionWindows, isDayFinalized } from '../src/attendance.js';

const PORT = Number(process.env.SS_PORT || 8796);
const PERSIST = './.d1ss/state';
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'TestPass123!';
const G = '9'; const SEC = 'Z';
const SIDS = ['STU-SS-000001', 'STU-SS-000002', 'STU-SS-000003', 'STU-SS-000004'];
const GENDERS = ['Male', 'Female', 'Male', 'Female'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0; let failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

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
// in that same month. Use the most recent weekday before today; if there is
// none (run on the 1st, or only weekend days have elapsed), PAST is null and
// the past-day assertions are skipped instead of failing on a missing column.
function prevWeekdayInMonth(todayStr, back) {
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
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${path}`,
    { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
}

let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`, '--var', 'ENVIRONMENT:staging'],
    { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 120000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch { /* not up */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await sleep(1500);
  }
}
function stopLocal() {
  if (!child) return;
  try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* gone */ }
  child = null;
}

let auth = null;
async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PW }),
  });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  auth = { cookie, token: (await r.json())?.data?.csrf_token };
  return auth;
}
async function getJson(path) {
  const r = await fetch(`${BASE}${path}`, { headers: { Cookie: auth.cookie } });
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(`non-JSON from ${path}: ${text.slice(0, 200)}`); }
}
async function tick(date) {
  const r = await fetch(`${BASE}/api/automation/tick?date=${date}`, {
    method: 'POST', headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token },
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}

const reportDay = (date) => getJson(`/backend/attendance_stats.php?action=get_report&date=${date}&students=1`);
const matrix = () => getJson(`/backend/attendance_api.php?action=get_matrix&grade=${G}&section=${SEC}&month=${MONTH}&year=${YEAR}`);
const sf4 = () => getJson(`/backend/attendance_api.php?action=get_sf4_data&grade=${G}&section=${SEC}&month=${MONTH}&year=${YEAR}`);

const statusesOf = (rep) => Object.fromEntries(((rep?.data?.students) || []).filter((s) => SIDS.includes(s.student_id)).map((s) => [s.student_id, s.status]));
const cellsOf = (mx) => Object.fromEntries(((mx?.data) || []).filter((s) => SIDS.includes(s.student_id)).map((s) => [s.student_id, Object.fromEntries((s.attendance || []).map((a) => [a.date, a.status]))]));

// CLI-only (server must be stopped).
function snapshot() {
  const rows = d1(`SELECT s.student_id AS sid, a.attendance_date AS d, a.session AS sess, a.status AS st, a.scanner_source AS src FROM attendance a JOIN students s ON s.id = a.student_id WHERE s.grade='${G}' AND s.section='${SEC}'`);
  const m = {};
  for (const r of rows) m[`${r.sid}|${r.d}|${r.sess}`] = `${r.st}|${r.src}`;
  return m;
}
function setCutoff(hhmm) { d1(`UPDATE settings SET setting_value='${hhmm}' WHERE setting_key='time_in_end'`); }
function setAfternoon(v) { d1(`UPDATE settings SET setting_value='${v}' WHERE setting_key='enable_afternoon'`); }

function seedFixture() {
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  const names = ['Alpha', 'Bravo', 'Charlie', 'Delta'];
  const rows = SIDS.map((sid, i) =>
    `('${sid}', 'ASNHS-SS-00000${i + 1}', '${names[i]}', 'Q', 'Single${i + 1}', '${GENDERS[i]}', '${G}', '${SEC}', 'G ${names[i]}', 'Mother', '0917000000${i}', 'QR-SS-000${i + 1}', 'Active', 'new', '2026-01-01 00:00:00')`).join(',\n');
  d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at) VALUES ${rows}`);
  d1(`INSERT OR REPLACE INTO school_calendar (calendar_date, day_type) VALUES ('${TODAY}', 'school_day')`);
  if (PAST) d1(`INSERT OR REPLACE INTO school_calendar (calendar_date, day_type) VALUES ('${PAST}', 'school_day')`);
}
function seedAttendance() {
  const sql = (sid, date, status, source, timeIn) =>
    `INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source, remarks) ` +
    `VALUES ((SELECT id FROM students WHERE student_id='${sid}'), '${date}', 'morning', '${status}', ${timeIn}, '${source}', 'seed')`;
  d1(sql(SIDS[0], TODAY, 'Present', 'qr', `'${TODAY} 00:05:00'`));
  d1(sql(SIDS[1], TODAY, 'Late', 'qr', `'${TODAY} 00:40:00'`));
  d1(sql(SIDS[2], TODAY, 'Absent', 'system', 'NULL'));
  if (PAST) {
    d1(sql(SIDS[0], PAST, 'Present', 'qr', `'${PAST} 00:05:00'`));
    d1(sql(SIDS[2], PAST, 'Absent', 'system', 'NULL'));
    d1(sql(SIDS[3], PAST, 'Absent', 'system', 'NULL'));
  }
}

// ==================================================================== main
console.log(`single-session fixture | TODAY=${TODAY} PAST=${PAST} (Manila)`);

try {
  console.log('\n=== 4. two-session rules unchanged (pure merge matrix) ===');
  check('two-session Present+Present -> Present', () => assert.equal(mergeDailyStatus('Present', 'Present', true, true), 'Present'));
  check('two-session Present+Absent  -> Half-Day', () => assert.equal(mergeDailyStatus('Present', 'Absent', true, true), 'Half-Day'));
  check('two-session Absent+Present  -> Half-Day', () => assert.equal(mergeDailyStatus('Absent', 'Present', true, true), 'Half-Day'));
  check('two-session Present+(none)  -> Half-Day', () => assert.equal(mergeDailyStatus('Present', null, true, true), 'Half-Day'));
  check('two-session (none)+Present  -> Half-Day', () => assert.equal(mergeDailyStatus(null, 'Present', true, true), 'Half-Day'));
  check('two-session Late+Present    -> Late', () => assert.equal(mergeDailyStatus('Late', 'Present', true, true), 'Late'));
  check('two-session Absent+Absent   -> Absent', () => assert.equal(mergeDailyStatus('Absent', 'Absent', true, true), 'Absent'));
  check('two-session (none)+(none) finalized -> Absent (row-guarded by callers)', () => assert.equal(mergeDailyStatus(null, null, true, true), 'Absent'));
  check('two-session Excused+Excused -> Excused', () => assert.equal(mergeDailyStatus('Excused', 'Excused', true, true), 'Excused'));
  check('two-session Present+(none) not-finalized -> Present (provisional)', () => assert.equal(mergeDailyStatus('Present', null, false, true), 'Present'));
  check('default arg preserves legacy two-session behaviour', () => assert.equal(mergeDailyStatus('Present', null, true), 'Half-Day'));

  console.log('\n=== 1&2. single-session (afternoonEnabled=false) merge matrix ===');
  check('Present + (no afternoon) -> Present (NOT Half-Day)', () => assert.equal(mergeDailyStatus('Present', null, true, false), 'Present'));
  check('Late + (no afternoon)    -> Late', () => assert.equal(mergeDailyStatus('Late', null, true, false), 'Late'));
  check('Absent + (no afternoon)  -> Absent', () => assert.equal(mergeDailyStatus('Absent', null, true, false), 'Absent'));
  check('Excused + (no afternoon) -> Excused', () => assert.equal(mergeDailyStatus('Excused', null, true, false), 'Excused'));
  check('Half-Day + (no afternoon)-> Half-Day (manual mark honoured)', () => assert.equal(mergeDailyStatus('Half-Day', null, true, false), 'Half-Day'));
  check('(no morning) + (no afternoon) -> No Record (never synthetic Absent)', () => assert.equal(mergeDailyStatus(null, null, true, false), 'No Record'));
  check('Present not-finalized -> Present (provisional, not Half-Day)', () => assert.equal(mergeDailyStatus('Present', null, false, false), 'Present'));
  check('Absent not-finalized -> No Record (provisional)', () => assert.equal(mergeDailyStatus('Absent', null, false, false), 'No Record'));
  check('a REAL afternoon row is still honoured while disabled', () => assert.equal(mergeDailyStatus('Present', 'Present', true, false), 'Present'));

  console.log('\n=== 7. session windows / finalization boundaries (Manila) ===');
  const single = { enable_afternoon: '0', time_in_start: '06:00', time_in_end: '08:00' };
  const dual = { enable_afternoon: '1', time_in_start: '06:00', time_in_end: '08:00', afternoon_time_in_start: '13:00', afternoon_time_in_end: '14:00' };
  check('single-session windows: afternoon disabled', () => assert.equal(sessionWindows(single).afternoon.enabled, false));
  check('single-session finalizes at the morning cutoff', () => {
    assert.equal(isDayFinalized(single, TODAY, { date: TODAY, minutes: 7 * 60 }), false);
    assert.equal(isDayFinalized(single, TODAY, { date: TODAY, minutes: 8 * 60 }), true);
  });
  check('two-session finalizes only after the AFTERNOON cutoff', () => {
    assert.equal(isDayFinalized(dual, TODAY, { date: TODAY, minutes: 8 * 60 }), false);
    assert.equal(isDayFinalized(dual, TODAY, { date: TODAY, minutes: 13 * 60 }), false);
    assert.equal(isDayFinalized(dual, TODAY, { date: TODAY, minutes: 14 * 60 }), true);
  });
  check('past finalized, future not (both configs)', () => {
    assert.equal(isDayFinalized(single, addDays(TODAY, -1), { date: TODAY, minutes: 0 }), true);
    assert.equal(isDayFinalized(dual, addDays(TODAY, 1), { date: TODAY, minutes: 900 }), false);
  });

  console.log('\n=== setup: private D1 + dev server (single-session) ===');
  rmSync('./.d1ss', { recursive: true, force: true });
  mkdirSync('./.d1ss', { recursive: true });
  d1('SELECT 1');
  seedFixture();
  setAfternoon('0');
  setCutoff('00:01'); // today is finalized for the e2e run
  seedAttendance();

  // ---- PHASE 1 (server up): dashboard / SF2 / SF4 reads ----
  await startLocal();
  await login();
  assert.ok(auth.token, 'admin login failed');
  console.log('\n=== 1&2. single-session end-to-end: correct statuses, no forced Half-Day ===');
  const rep = await reportDay(TODAY);
  const st = statusesOf(rep);
  const mx = await matrix();
  const cells = cellsOf(mx);
  const s4 = await sf4();
  stopLocal();
  await sleep(800);

  check('real morning Present -> Present', () => assert.equal(st[SIDS[0]], 'Present'));
  check('real morning Late -> Late', () => assert.equal(st[SIDS[1]], 'Late'));
  check('explicit morning Absent -> Absent', () => assert.equal(st[SIDS[2]], 'Absent'));
  check('no row -> No Record (never invented Absent)', () => assert.equal(st[SIDS[3]], 'No Record'));
  check('dashboard TODAY: half_day == 0 (disabled afternoon never forces it)', () => assert.equal(rep.data.stats.half_day, 0, JSON.stringify(rep.data.stats)));
  check('dashboard TODAY: present == 1, late == 1, absent == 1', () => {
    assert.equal(rep.data.stats.present, 1);
    assert.equal(rep.data.stats.late, 1);
    assert.equal(rep.data.stats.absent, 1);
  });

  console.log('\n=== 6. dashboard == SF2 == SF4 for the same date/scope ===');
  check('SF2 cell == dashboard per-student status for TODAY', () => {
    for (const s of SIDS) assert.equal(cells[s][TODAY], st[s], `student ${s}`);
  });
  if (PAST) {
    check('SF2 PAST column matches too', () => {
      assert.equal(cells[SIDS[0]][PAST], 'Present');
      assert.equal(cells[SIDS[1]][PAST], 'No Record');
      assert.equal(cells[SIDS[2]][PAST], 'Absent');
      assert.equal(cells[SIDS[3]][PAST], 'Absent');
    });
  } else {
    console.log('  skip  (no earlier weekday in the current month for a PAST fixture)');
  }
  check('SF4 totals == SF2 cell totals (no synthetic Half-Day)', () => {
    const count = (v) => SIDS.reduce((n, s) => n + Object.values(cells[s]).filter((x) => x === v).length, 0);
    const asum = s4.data.attendance_summary;
    assert.equal(asum.half_day, 0, JSON.stringify(asum));
    assert.equal(asum.present, count('Present'), 'present');
    assert.equal(asum.late, count('Late'), 'late');
    assert.equal(asum.absent, count('Absent'), 'absent');
  });

  console.log('\n=== 3,5,8. cron: no overwrite, no synthetic row, historical data intact ===');
  const before = snapshot(); // server stopped
  await startLocal();
  await login();
  const t1 = await tick(TODAY);
  const t2 = await tick(TODAY);
  stopLocal();
  await sleep(800);
  const after = snapshot(); // server stopped

  check('tick accepted', () => assert.equal(t1.status, 200, t1.text));
  check('single-session: tick performs NO Half-Day conversion', () => assert.equal(t1.json.data.half_day, 0, JSON.stringify(t1.json.data)));
  check('no afternoon attendance row exists anywhere for the class', () => {
    const rows = d1(`SELECT session FROM attendance WHERE student_id IN (SELECT id FROM students WHERE grade='${G}' AND section='${SEC}')`);
    assert.equal(rows.filter((r) => r.session === 'afternoon').length, 0, JSON.stringify(rows));
  });
  check('5. every pre-existing mark is byte-identical after the tick', () => {
    for (const k of Object.keys(before)) assert.equal(after[k], before[k], `changed: ${k} (${before[k]} -> ${after[k]})`);
  });
  check('5. the real Present scan was NOT flipped to Half-Day/Absent', () => {
    const row = d1(`SELECT status, scanner_source FROM attendance WHERE attendance_date='${TODAY}' AND session='morning' AND student_id IN (SELECT id FROM students WHERE student_id='${SIDS[0]}')`);
    assert.equal(row[0].status, 'Present');
    assert.equal(row[0].scanner_source, 'qr');
  });
  check('3. only the cutoff-authorized absence is added (SS4, no row -> Absent)', () => {
    const added = Object.keys(after).filter((k) => !(k in before));
    assert.deepEqual(added.sort(), [`${SIDS[3]}|${TODAY}|morning`].sort(), JSON.stringify(added));
    assert.equal(after[`${SIDS[3]}|${TODAY}|morning`], 'Absent|system');
  });
  check('tick is idempotent (no new marks, marks unchanged)', () => {
    assert.equal(t2.json.data.marked_absent, 0, JSON.stringify(t2.json.data));
    assert.deepEqual(snapshot(), after);
  });
  check('8. historical day rows unchanged (nothing silently rewritten)', () => {
    for (const k of Object.keys(before).filter((k) => PAST && k.includes(`|${PAST}|`))) assert.equal(after[k], before[k], `historical changed: ${k}`);
  });

  console.log('\n=== 3&7. cutoff boundary: nothing is Absent before the cutoff ===');
  setCutoff('23:59'); // TODAY is not yet finalized  (server stopped)
  await startLocal();
  await login();
  const repEarly = await reportDay(TODAY);
  const stEarly = statusesOf(repEarly);
  const cellsEarly = cellsOf(await matrix());
  const tEarly = await tick(TODAY);
  stopLocal();
  await sleep(800);

  if (NOW.minutes >= 23 * 60 + 59) {
    console.log('  skip  (ran at 23:59 Manila; cannot exercise the not-yet-finalized state)');
  } else {
    check('before cutoff: dashboard reports no Absent for TODAY', () => assert.equal(repEarly.data.stats.absent, 0, JSON.stringify(repEarly.data.stats)));
    check('before cutoff: known marks still show, but no Absent is invented', () => {
      assert.equal(stEarly[SIDS[0]], 'Present', 'Present is provisional but visible');
      assert.equal(stEarly[SIDS[1]], 'Late', 'Late is provisional but visible');
      assert.equal(stEarly[SIDS[2]], 'No Record', 'an Absent row is provisional until finalized');
      assert.equal(stEarly[SIDS[3]], 'No Record', 'no row is never Absent');
    });
    check('before cutoff: dashboard and SF2 agree', () => {
      for (const s of SIDS) assert.equal(cellsEarly[s][TODAY], stEarly[s], `student ${s}`);
    });
    check('before cutoff: the cron marks NOTHING absent', () => assert.equal(tEarly.json.data.marked_absent, 0, JSON.stringify(tEarly.json.data)));
  }
} finally {
  stopLocal();
  if (process.env.SS_KEEP !== '1') { try { rmSync('./.d1ss', { recursive: true, force: true }); } catch { /* ignore */ } }
}

console.log(`\nsingle-session: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
