/**
 * STAGING A–K validation — Automatic absence policy & guardian notifications.
 *
 * Runs against the DEPLOYED staging worker (default
 * https://attendsync-api-staging.mondigozoren6.workers.dev, env API_BASE) using
 * the STAGING D1 (attendsync-staging) only:
 *
 *   npx wrangler d1 execute attendsync-staging --remote --json \
 *     --config wrangler.staging.toml --command "..."
 *
 * FIXTURES ONLY: all new students/guardians are fictional (`STU-3099-*`,
 * guardians `992101+`), with deliberately undeliverable Telegram chat ids
 * (`stg-fixture-chat-###` → Bot API "chat not found") and phone number
 * `00000000000`. Staging secrets contain no SMS provider, so SMS sends are
 * always skipped. NO real guardian can receive any message from this suite.
 * The 15 pre-existing staging students have no guardian with a chat id, so
 * the sweep tick inserts absences for them too — with zero notifications.
 *
 * All fixture rows are DELETED at the end; staging is restored to its
 * pre-run contents (15 students, 1 attendance row, 1 ledger row, 91 calendar
 * rows all school_day, calendar verification left as `verified` for staging
 * validation purposes).
 *
 * The local-send "happy path" (Telegram 200) is proven in
 * tests/absence-policy.test.mjs against an in-process stub; on staging the
 * real Bot API rejects the fixture chat ids, so fixture sends are asserted to
 * be recorded as `failed` — never as `sent`.
 *
 * Run: node tests/absence-policy.staging.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const BASE = process.env.API_BASE || 'https://attendsync-api-staging.mondigozoren6.workers.dev';
const DAY = '2026-11-09';            // Monday; all staging seed dates are school_day
const DAY_HOLIDAY = '2026-12-02';    // inserted as holiday at seed time, deleted at cleanup
const DAY_MISSING = '2026-12-01';    // never existed in the staging seed
const DAY_WEEKEND = '2026-12-03';    // inserted as weekend at seed time, deleted at cleanup
const DAY_LATER = '2026-11-13';
const DAY_AFTERNOON = '2026-11-16';
const DAY_DISABLED = '2026-11-15';
const DAY_NOTIF_OFF = '2026-11-14';

const S = (n) => `STU-3099-000${String(n).padStart(3, '0')}`;
const SID = { A: S(101), B1: S(102), B2: S(103), A2: S(104), C1: S(105), C2: S(106), C3: S(107), B3: S(108), LATE: S(109) };
const gid = { b1a: 992103, b1b: 992109, c2off: 992106, c3none: 992107, b3sms: 992108 };
const CHATS = { b1a: 'stg-fixture-chat-001', b1b: 'stg-fixture-chat-002', c2: 'stg-fixture-chat-006' };
const phones = { b3: '00000000000', smsFail: '00000000000' };

const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`  ok   ${name}`); }
  catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
}

// ------------------------------------------------------ staging D1 access
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-staging',
    '--remote', '--json', `--command "${one}"`, '--config', 'wrangler.staging.toml'];
  const out = execFileSync(`npx ${args.join(' ')}`, {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
  });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${out.slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}

// ------------------------------------------------------------- HTTP helpers
async function healthy() {
  try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(8000) }); return r.ok; } catch { return false; }
}
async function withRetry(fn, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (e) {
      last = e;
      const dl = Date.now() + 90000;
      while (!(await healthy()) && Date.now() < dl) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw last;
}
async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'TestPass123!' }),
  });
  if (!r.ok) throw new Error(`staging login failed: HTTP ${r.status}`);
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  const body = await r.json();
  return { cookie, token: body.data.csrf_token };
}
const call = (auth, method, path, body) => withRetry(() => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) })));
const tick = (auth, date, session) =>
  call(auth, 'POST', `/api/automation/tick?date=${date}${session ? `&session=${session}` : ''}`);
const tickToday = (auth) => call(auth, 'POST', '/api/automation/tick');
const setSetting = (key, value) => d1(
  `INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('${key}', '${value}', 'general')`);

// ------------------------------------------------------------ seed helpers
function seedStudent(sid, classGrade, classSection, createdAt) {
  d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
        guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('${sid}', 'ASNHS-3099-${sid.slice(-6)}', 'Fixture', 'N', 'Student${sid.slice(-3)}', 'Other', '${classGrade}', '${classSection}',
        'Fixture Guardian', 'Mother', '00000000000', 'QR-${sid}', 'Active', 'new', '${createdAt}')`);
}
function seedGuardians() {
  d1(`INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status) VALUES
      (${gid.b1a}, 'Fixture B One A', NULL, '${CHATS.b1a}', 'Linked'),
      (${gid.b1b}, 'Fixture B One B', NULL, '${CHATS.b1b}', 'Linked'),
      (${gid.c2off}, 'Fixture C Two', NULL, '${CHATS.c2}', 'Linked'),
      (${gid.c3none}, 'Fixture C Three', NULL, NULL, 'Pending'),
      (${gid.b3sms}, 'Fixture B Three', '${phones.b3}', NULL, 'Pending')`);
}
const link = (sid, guardianId, rel, primary, enabled = 1) => d1(
  `INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
   SELECT s.id, ${guardianId}, '${rel}', ${primary}, ${enabled} FROM students s WHERE s.student_id = '${sid}'`);

const absCount = (date) => Number(d1(
  `SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${date}' AND status = 'Absent' AND scanner_source = 'system'`)[0]?.n ?? 0);
const stuRow = (sid, date) => d1(
  `SELECT a.status, a.scanner_source, a.time_in, a.time_out, a.session
     FROM attendance a JOIN students s ON s.id = a.student_id
    WHERE s.student_id = '${sid}' AND a.attendance_date = '${date}'`)[0];
const ledgerRow = (sid, date) => d1(
  `SELECT l.status, l.notification_type, l.error_message
     FROM attendance_notification_logs l JOIN students s ON s.id = l.student_id
    WHERE s.student_id = '${sid}' AND l.attendance_date = '${date}' AND l.notification_type = 'absent'`)[0];

// --------------------------------------------------------------- cleanup
const TOUCHED_DATES = ['2026-11-05', '2026-11-09', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-12-01', '2026-12-02', '2026-12-03'];
function cleanupFixtures() {
  const ids = Object.values(SID).map((s) => `'${s}'`).join(',');
  // Purge EVERY attendance/ledger row this run caused on the touched dates
  // (covers fixture students AND the pre-seeded staging students the policy
  // sweep legitimately marked). The pre-existing 2026-10-18 row is untouched.
  d1(`DELETE FROM attendance_notification_logs WHERE attendance_date IN ('${TOUCHED_DATES.join("','")}')`);
  d1(`DELETE FROM attendance WHERE attendance_date IN ('${TOUCHED_DATES.join("','")}')`);
  const sids = `SELECT id FROM students WHERE student_id IN (${ids})`;
  d1(`DELETE FROM attendance_notification_logs WHERE student_id IN (${sids})`);
  d1(`DELETE FROM attendance WHERE student_id IN (${sids})`);
  d1(`DELETE FROM student_guardians WHERE student_id IN (${sids})`);
  d1(`DELETE FROM students WHERE student_id IN (${ids})`);
  d1(`DELETE FROM guardians WHERE id IN (${Object.values(gid).join(',')})`);
  // Remove the F-test calendar additions; the seed never had December rows.
  d1(`DELETE FROM school_calendar WHERE calendar_date = '${DAY_HOLIDAY}'`);
  d1(`DELETE FROM school_calendar WHERE calendar_date = '${DAY_MISSING}'`);
  d1(`DELETE FROM school_calendar WHERE calendar_date = '${DAY_WEEKEND}'`);
}

// ==================================================================== main
let auth;
try {
  console.log('=== staging A-K suite:', BASE, '===');
  console.log('=== target:', BASE.includes('staging') ? 'STAGING worker (isolated)' : 'UNEXPECTED BASE - aborting');
  assert.ok(BASE.includes('staging'), 'refusing to run against a non-staging base URL');
  if (!(await healthy())) throw new Error('staging worker is not healthy');

  // Backdated fixture students (eligible for any past/present cutoff):
  seedStudent(SID.A, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.B1, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.B2, '8', 'B', '2026-01-01 00:00:00');
  seedStudent(SID.A2, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.C1, '9', 'C', '2026-01-01 00:00:00');
  seedStudent(SID.C2, '9', 'C', '2026-01-01 00:00:00');
  seedStudent(SID.C3, '9', 'C', '2026-01-01 00:00:00');
  seedStudent(SID.B3, '8', 'B', '2026-01-01 00:00:00');
  seedStudent(SID.LATE, '9', 'C', '2026-11-10 00:00:00'); // enrolled after the DAY cutoff
  seedGuardians();
  link(SID.B1, gid.b1a, 'Mother', 1, 1);
  link(SID.B1, gid.b1b, 'Father', 0, 1);
  link(SID.B2, gid.b1a, 'Aunt', 0, 1);
  link(SID.B3, gid.b3sms, 'Father', 1, 1);   // phone only; SMS provider NOT configured on staging
  link(SID.C2, gid.c2off, 'Mother', 1, 0);   // notifications disabled per-link
  link(SID.C3, gid.c3none, 'Mother', 1, 1);  // no channel at all
  // SID.A2 intentionally has NO guardian links.
  // Non-school-day fixtures, applied BEFORE the first tick warms the worker's calendar cache.
  d1(`INSERT OR REPLACE INTO school_calendar (calendar_date, day_type) VALUES ('${DAY_HOLIDAY}', 'holiday')`);
  d1(`INSERT OR REPLACE INTO school_calendar (calendar_date, day_type) VALUES ('${DAY_WEEKEND}', 'weekend')`);
  // DAY_MISSING intentionally absent (never existed).

  auth = await login();

  // ---- A/B/C/D: one partial-scan day -----------------------------------
  d1(`INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source)
      VALUES ((SELECT id FROM students WHERE student_id = '${SID.A}'), '${DAY}', 'morning', 'Present',
              '${DAY} 07:00:00', 'qr')`);

  const t1 = await tick(auth, DAY);
  check('A/B: tick accepted and reports the date', () => {
    assert.equal(t1.status, 200, JSON.stringify(t1.json));
    assert.equal(t1.json.data.date, DAY);
  });
  check('A/B: zero-scan classes are processed (no class is skipped)', () => {
    assert.ok(absCount(DAY) >= 15, `expected >=15 system absences (9 fixtures incl. 15 seeded), got ${absCount(DAY)}`);
    assert.equal(stuRow(SID.B2, DAY)?.status, 'Absent', '8/B unscanned student must be Absent');
    assert.equal(stuRow(SID.B3, DAY)?.status, 'Absent', '8/B SMS-only student must be Absent');
    assert.equal(stuRow(SID.C1, DAY)?.status, 'Absent', '9/C unscanned student must be Absent');
  });
  check('C: partial scans — unscanned eligible students become Absent', () => {
    assert.equal(stuRow(SID.B1, DAY)?.status, 'Absent');
    assert.equal(stuRow(SID.A2, DAY)?.status, 'Absent');
  });
  check('B/D: scanned student keeps valid status (not overwritten)', () => {
    const row = stuRow(SID.A, DAY);
    assert.equal(row?.status, 'Present');
    assert.equal(row?.scanner_source, 'qr');
    assert.equal(row?.time_out, null); // J: missing time-out is not rewritten either
  });
  check('J: missing Time-Out is not confused with absence', () => {
    const row = stuRow(SID.A, DAY);
    assert.equal(row?.status, 'Present');
    assert.equal(row?.time_out, null);
  });
  check('G: student enrolled after the cutoff is NOT marked for earlier dates', () => {
    assert.equal(stuRow(SID.LATE, DAY), undefined);
  });

  // ---- H: idempotency ---------------------------------------------------
  await checkAsync('H: re-tick is idempotent (no duplicate rows)', async () => {
    const before = absCount(DAY);
    const t2 = await tick(auth, DAY);
    assert.equal(t2.json.data.marked_absent, 0, JSON.stringify(t2.json.data));
    assert.equal(absCount(DAY), before);
  });
  await checkAsync('H: re-tick writes no duplicate guardian notifications', async () => {
    const count = () => d1(`SELECT COUNT(*) AS n FROM attendance_notification_logs WHERE attendance_date = '${DAY}' AND notification_type = 'absent'`)[0].n;
    const before = count();
    await tick(auth, DAY);
    assert.equal(String(count()), String(before));
  });

  // ---- G (later): becomes eligible once the enrollment date passes ------
  await checkAsync('G: the same student becomes eligible for a later date', async () => {
    await tick(auth, DAY_LATER);
    assert.equal(stuRow(SID.LATE, DAY_LATER)?.status, 'Absent');
  });

  // ---- I: guardian recipients; staging bot rejects fake fixture chats ----
  check('I: multiple linked guardians — BOTH recorded; recipients scoped to the student', () => {
    const row = ledgerRow(SID.B1, DAY);
    assert.equal(row?.notification_type, 'absent');
    assert.equal(row?.status, 'failed', `fixture chats are undeliverable; expected failed, got ${row?.status}`);
    const detail = JSON.parse(row?.error_message || '{}');
    const ids = (detail.results || []).map((r) => r.guardian_id);
    assert.ok(ids.includes(gid.b1a) && ids.includes(gid.b1b), JSON.stringify(detail));
    assert.ok(detail.student && detail.student.includes('Student102'), detail.student);
    assert.ok(!ids.includes(gid.b3sms), 'unrelated guardian leaked into recipients');
  });
  check('I: both fixture chats rejected truthfully by the Bot API', () => {
    const row = ledgerRow(SID.B1, DAY);
    const detail = JSON.parse(row?.error_message || '{}');
    const b1a = (detail.results || []).find((r) => r.guardian_id === gid.b1a);
    const b1b = (detail.results || []).find((r) => r.guardian_id === gid.b1b);
    assert.equal(b1a?.channels?.telegram?.ok, false);
    assert.equal(b1b?.channels?.telegram?.ok, false);
  });
  check('I: ledger detail identifies the student and the date', () => {
    const row = ledgerRow(SID.B1, DAY);
    const detail = JSON.parse(row?.error_message || '{}');
    assert.ok(detail.student && detail.student.includes('Student102'), JSON.stringify(detail).slice(0, 300));
    assert.equal(detail.date, DAY);
  });
  check('I: SMS-only guardian is skipped — staging has no SMS provider', () => {
    const row = ledgerRow(SID.B3, DAY);
    assert.equal(row?.status, 'skipped', row?.error_message);
  });
  check('I: opted-out guardian is not notified; student recorded as skipped', () => {
    const row = ledgerRow(SID.C2, DAY);
    assert.equal(row?.status, 'skipped');
  });
  check('I: no-channel guardian records skipped (no false sent)', () => {
    assert.equal(ledgerRow(SID.C3, DAY)?.status, 'skipped');
  });
  check('I: student with zero linked guardians records skipped', () => {
    assert.equal(ledgerRow(SID.A2, DAY)?.status, 'skipped');
  });
  check('I: existing staging students sweep-marked with ZERO guardian notifications', () => {
    const rows = d1(`SELECT l.status, COUNT(*) AS n FROM attendance_notification_logs l
                       JOIN students s ON s.id = l.student_id
                      WHERE l.attendance_date = '${DAY}' AND l.notification_type = 'absent'
                        AND substr(s.student_id, 1, 8) = 'STU-2026'
                      GROUP BY l.status`);
    for (const r of rows) {
      assert.equal(r.status, 'skipped', `existing staging student got ${r.status} (expected skipped — no chat configured)`);
    }
    // and there MUST be rows: the sweep marked the seeded 15 too (policy check)
    assert.ok(rows.some((r) => Number(r.n) > 0), 'expected notification-log rows for the seeded students');
  });

  // ---- E: not due before the cutoff --------------------------------------
  await checkAsync('E: before the cutoff — no absence is marked (not_due)', async () => {
    setSetting('time_in_start', '23:58');
    setSetting('time_in_end', '23:59');
    setSetting('time_out_start', '23:59');
    setSetting('time_out_end', '23:59');
    setSetting('time_out_warning', '23:59');
    try {
      const r = await tickToday(auth);
      assert.equal(r.json.data.skipped, 'not_due', JSON.stringify(r.json.data));
      assert.equal(r.json.data.marked_absent, 0);
    } finally {
      setSetting('time_in_start', '06:00');
      setSetting('time_in_end', '08:00');
      setSetting('time_out_start', '11:00');
      setSetting('time_out_end', '12:30');
      setSetting('time_out_warning', '11:45');
    }
  });

  // ---- F: non-school days -------------------------------------------------
  await checkAsync('F: holiday / weekend / missing calendar entry — never marked', async () => {
    const h = await tick(auth, DAY_HOLIDAY);
    const m = await tick(auth, DAY_MISSING);
    const w = await tick(auth, DAY_WEEKEND);
    assert.equal(h.json.data.skipped, 'non_school_day', JSON.stringify(h.json));
    assert.equal(m.json.data.skipped, 'non_school_day', JSON.stringify(m.json));
    assert.equal(w.json.data.skipped, 'non_school_day', JSON.stringify(w.json));
    assert.equal(absCount(DAY_HOLIDAY), 0);
    assert.equal(absCount(DAY_MISSING), 0);
    assert.equal(absCount(DAY_WEEKEND), 0);
  });

  // ---- K: session-scoped backfill ------------------------------------------
  await checkAsync('K: morning backfill marks morning only; afternoon backfill marks afternoon only', async () => {
    setSetting('enable_afternoon', '1');
    setSetting('afternoon_time_in_start', '00:00');
    setSetting('afternoon_time_in_end', '00:01');
    setSetting('afternoon_time_out_start', '23:59');
    setSetting('afternoon_time_out_end', '23:59');
    setSetting('afternoon_time_out_warning', '23:59');
    try {
      const rm = await tick(auth, DAY_AFTERNOON, 'morning');
      assert.equal(rm.status, 200, JSON.stringify(rm.json));
      const aRowsBefore = d1(`SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${DAY_AFTERNOON}' AND session = 'afternoon'`)[0].n;
      assert.equal(Number(aRowsBefore), 0);
      const ra = await tick(auth, DAY_AFTERNOON, 'afternoon');
      assert.equal(ra.status, 200, JSON.stringify(ra.json));
      const mRows = d1(`SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${DAY_AFTERNOON}' AND session = 'morning'`)[0].n;
      const aRows = d1(`SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${DAY_AFTERNOON}' AND session = 'afternoon' AND status = 'Absent'`)[0].n;
      assert.ok(Number(mRows) >= 9);
      assert.ok(Number(aRows) >= 9);
    } finally {
      setSetting('enable_afternoon', '0');
      setSetting('afternoon_time_in_start', '13:00');
      setSetting('afternoon_time_in_end', '14:00');
      setSetting('afternoon_time_out_start', '16:00');
      setSetting('afternoon_time_out_end', '17:00');
      setSetting('afternoon_time_out_warning', '16:45');
    }
  });

  // ---- governance switches ------------------------------------------------
  await checkAsync('governance: absence_automation_enabled=0 disables all absence marking', async () => {
    setSetting('absence_automation_enabled', '0');
    try {
      const r = await tick(auth, DAY_DISABLED);
      assert.equal(r.json.data.sessions.morning.skipped, 'absence_automation_disabled', JSON.stringify(r.json.data));
      assert.equal(absCount(DAY_DISABLED), 0);
    } finally {
      setSetting('absence_automation_enabled', '1');
    }
  });
  await checkAsync('governance: absence_notifications_enabled=0 marks but sends/logs nothing', async () => {
    setSetting('absence_notifications_enabled', '0');
    try {
      const r = await tick(auth, DAY_NOTIF_OFF);
      assert.ok(Number(r.json.data.marked_absent) >= 9, JSON.stringify(r.json.data));
      assert.equal(r.json.data.notifications.sent, 0);
      const skipped = d1(`SELECT COUNT(*) AS n FROM attendance_notification_logs
                           WHERE attendance_date = '${DAY_NOTIF_OFF}' AND notification_type = 'absent' AND status = 'skipped'`)[0].n;
      assert.equal(Number(skipped), Number(r.json.data.marked_absent));
    } finally {
      setSetting('absence_notifications_enabled', '1');
    }
  });

  // ---- phantom-absence exclusion intact -----------------------------------
  await checkAsync('phantom-absence exclusion intact: system auto-marks ≤ 2026-11-06 never appear in SF2', async () => {
    // create a fixture phantom row: system, no times, 'Auto-marked as Absent', 2026-11-05
    d1(`INSERT INTO attendance (student_id, attendance_date, session, status, scanner_source, notes, remarks)
        SELECT id, '2026-11-05', 'morning', 'Absent', 'system', 'Auto-marked as Absent', 'Auto-marked as Absent'
          FROM students WHERE student_id = '${SID.A}'`);
    const r = await call(auth, 'GET', '/api/attendance/matrix?month=11&year=2026&grade=7&section=A');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const students = r.json.data.students || [];
    const arr = Array.isArray(students) ? students : Object.values(students);
    const row = arr.find((s) => (s.student_id || s.student?.student_id) === SID.A);
    const cells = (row?.student ? row.cells : row?.cells) || {};
    assert.equal(cells['2026-11-05'], 'No Record', JSON.stringify(cells).slice(0, 400));
    // remove the phantom row again
    d1(`DELETE FROM attendance WHERE attendance_date = '2026-11-05' AND scanner_source = 'system'
          AND student_id IN (SELECT id FROM students WHERE student_id = '${SID.A}')`);
  });

  // ---- dashboard & SF2 see the marks --------------------------------------
  await checkAsync('dashboard source (attendance_stats get_report) sees fixture Absent rows', async () => {
    const r = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DAY}&students=1`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const students = r.json.data.students || [];
    const byStudent = new Map(students.map((s) => [s.student_id, s.status]));
    assert.equal(byStudent.get(SID.A), 'Present', 'single-session (afternoon disabled) morning-only student is Present');
    assert.equal(byStudent.get(SID.B2), 'Absent');
    assert.equal(byStudent.get(SID.B1), 'Absent');
  });
  await checkAsync('SF2 matrix (sf2 grid source) sees Absent cells for unscanned students', async () => {
    const r = await call(auth, 'GET', '/api/attendance/matrix?month=11&year=2026&grade=7&section=A');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const students = r.json.data.students || r.json.data || [];
    const arr = Array.isArray(students) ? students : Object.values(students);
    const find = (sid) => arr.find((s) => (s.student_id || s.student?.student_id) === sid);
    const cells = (row) => (row?.student ? row.cells : row?.cells) || {};
    assert.equal(cells(find(SID.B1))[DAY], 'Absent');
    assert.equal(cells(find(SID.A))[DAY], 'Present', 'single-session merge returns Present for morning-only with afternoon disabled');
  });
  await checkAsync('automation status reports monitoring signals (and absence processing armed)', async () => {
    const r = await call(auth, 'GET', '/api/automation/status');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.data.absence_processing.absence_automation_enabled, true);
    assert.equal(r.json.data.absence_processing.calendar_status, 'verified');
    assert.equal(r.json.data.absence_processing.enabled, true);
    assert.ok(r.json.data.last_run === null || typeof r.json.data.last_run.evaluated === 'number');
    assert.ok(typeof r.json.data.heartbeat === 'object');
  });
} finally {
  try { cleanupFixtures(); console.log('fixtures cleaned up'); }
  catch (e) { console.log('cleanup warning:', e.message); }
}

console.log(`\nstaging absence-policy suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
