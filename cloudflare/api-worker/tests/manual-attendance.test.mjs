/**
 * Manual attendance correction + guardian notification suite (Phase 8):
 *
 * Teacher/Administrator changes to an attendance record must:
 *   1. persist the change (compare-and-set safe),
 *   2. be auditable (scan_audit row with transition + event id),
 *   3. respect the GLOBAL absence_notifications_enabled switch (while '0',
 *      no dispatch and NO ledger row — mirrors the Time-Out gate),
 *   4. notify EVERY linked guardian whose notifications_enabled <> 0,
 *      with per-channel outcomes recorded truthfully,
 *   5. carry a unique event id per transition (re-transitions re-notify;
 *      exact retries never dispatch twice),
 *   6. never dispatch when the write did not happen (rejections).
 *
 * Telegram + SMS are stubbed locally (no external calls). Isolated D1 is
 * seeded fresh on every run. Run:
 *   node tests/manual-attendance.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = Number(process.env.FIXTURE_PORT || 8796);
const STUB_PORT = Number(process.env.STUB_PORT || 8797);
const PERSIST = process.env.D1_PERSIST || './.d1man';
const BASE = `http://127.0.0.1:${PORT}`;
const manilaTodayString = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); // live Manila date
const TODAY = manilaTodayString(); // Manila date at fixture load
const DAY = '2026-11-17';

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

// ---------------------------------------------------------------- D1 access
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-db',
    '--local', '--json', `--command "${one}"`, `--persist-to=${PERSIST}`];
  let out = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      out = execFileSync(`npx ${args.join(' ')}`, {
        encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
      });
      break;
    } catch (e) {
      if (attempt === 6) throw e;
      try { execFileSync('ping -n 4 127.0.0.1 > nul', { shell: true, stdio: 'ignore' }); } catch { /* retry delay */ }
    }
  }
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${String(out).slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`,
  { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });

// ------------------------------------------------------------- HTTP stub
const telegramCalls = [];
const smsCalls = [];
const STUB_OK_CHAT = '900003';
const STUB_REJECT_CHAT = '900009';
const stub = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const reply = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'POST' && /^\/botTESTBOTTOKEN\/sendMessage$/.test(req.url || '')) {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { return reply(400, { ok: false, description: 'bad json' }); }
      telegramCalls.push({ chat_id: String(parsed.chat_id), text: String(parsed.text || '') });
      if (String(parsed.chat_id) === STUB_REJECT_CHAT) {
        return reply(400, { ok: false, description: 'chat not found' });
      }
      return reply(200, { ok: true, result: { message_id: telegramCalls.length + 1000 } });
    }
    if (req.method === 'POST' && req.url === '/sms') {
      const p = new URLSearchParams(body);
      smsCalls.push({ to: String(p.get('number') || ''), message: String(p.get('message') || '') });
      return reply(200, [{ message_id: `sm-${smsCalls.length}`, status: 'Queued' }]);
    }
    reply(404, { ok: false, description: 'stub: unknown path' });
  });
});

// ---------------------------------------------------------- dev lifecycle
let child = null;
let childStderr = [];
let childStdout = [];
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`,
    '--var', 'ENVIRONMENT:staging',
    '--var', 'TELEGRAM_API_BASE:http://127.0.0.1:8797',
    '--var', 'TELEGRAM_BOT_TOKEN:TESTBOTTOKEN',
    '--var', 'SMS_PROVIDER:generic',
    '--var', `SMS_API_URL:http://127.0.0.1:${STUB_PORT}/sms`,
    '--var', 'SMS_API_KEY:smstestkey',
    '--var', 'SMS_TIMEOUT_MS:3000',
  ], { shell: true, stdio: ['ignore', 'pipe', 'pipe'], env: WENV });
  child.stderr.on('data', d => childStderr.push(d.toString()));
  child.stdout.on('data', d => childStdout.push(d.toString()));
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; }
    catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } child = null; } };

async function healthy() {
  try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); return r.ok; } catch { return false; }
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
async function login(username, password) {
  const r = await fetch(`${BASE}/backend/login.php`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  return { cookie, token: (await r.json()).data.csrf_token };
}
const call = (auth, method, path, body) => withRetry(() => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) })));
const edit = (auth, studentId, date, status) =>
  call(auth, 'POST', '/backend/attendance_api.php?action=update_teacher_attendance',
    { student_id: studentId, attendance_date: date, status });
const setSetting = (key, value) => d1(
  `INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('${key}', '${value}', 'general')`);

// ------------------------------------------------------------ seed helpers
const SEED = (sid, grade = '7', section = 'A') => d1(
  `INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
    guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
  VALUES ('${sid}', 'ASNHS-2099-${sid.slice(-6)}', 'Fixture', 'M', 'Student${sid.slice(-3)}', 'Other', '${grade}', '${section}',
    'Fixture Guardian', 'Mother', '09170000000', 'QR-${sid}', 'Active', 'new', '2026-01-01 00:00:00')`);
const gid = { ok: 992101, off: 992102, reject: 992105 };
const seedGuardians = () => d1(`INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status) VALUES
  (${gid.ok},     'Fixture Guardian OK',     NULL, '${STUB_OK_CHAT}',    'Linked'),
  (${gid.off},    'Fixture Guardian Off',    NULL, '900021',             'Linked'),
  (${gid.reject}, 'Fixture Guardian Reject', NULL, '${STUB_REJECT_CHAT}','Linked')`);
const link = (sid, guardianId, enabled = 1, primary = 1) => d1(
  `INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
   SELECT s.id, ${guardianId}, 'Mother', ${primary}, ${enabled} FROM students s WHERE s.student_id = '${sid}'`);
const seedAbsent = (sid) => d1(
  `INSERT INTO attendance (student_id, attendance_date, session, status, scanner_source, remarks, updated_by)
   SELECT s.id, '${DAY}', 'morning', 'Absent', 'manual', 'seeded fixture', 107 FROM students s WHERE s.student_id = '${sid}'`);
const attRow = (sid, date) => d1(
  `SELECT a.status, a.session, a.scanner_source FROM attendance a JOIN students s ON s.id = a.student_id
    WHERE s.student_id = '${sid}' AND a.attendance_date = '${date}' ORDER BY a.session ASC`);
const auditRows = (sid) => d1(
  `SELECT sa.result FROM scan_audit sa JOIN students s ON s.id = sa.student_id
    WHERE s.student_id = '${sid}' ORDER BY sa.id ASC`);
const manualLedger = (sid, date) => d1(
  `SELECT l.notification_type, l.status, l.error_message FROM attendance_notification_logs l JOIN students s ON s.id = l.student_id
    WHERE s.student_id = '${sid}' AND l.attendance_date = '${date}' AND substr(l.notification_type, 1, 7) = 'manual:' ORDER BY l.id ASC`);
const scanLedger = (sid, date) => d1(
  `SELECT l.notification_type, l.status, l.error_message FROM attendance_notification_logs l JOIN students s ON s.id = l.student_id
    WHERE s.student_id = '${sid}' AND l.attendance_date = '${date}' AND substr(l.notification_type, 1, 7) != 'manual:' ORDER BY l.id ASC`);

// ==================================================================== main
let authTeacher, authAdmin, authGuard;
try {
  console.log('=== manual attendance suite: fresh disposable D1 + local Worker + stubbed Telegram/SMS ===');
  rmSync(PERSIST, { recursive: true, force: true });
  mkdirSync(`${PERSIST}/state`, { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');

  // Seed students (grade 7 section A = teacher1 scope; 8-B = out of scope)
  const SIDS = ['T001','T002','T003','T004','T005','T006','T007','T008','T009','T010','T011','T012','T013','T014','T016','T017','T020','T021','T022'];
  for (const s of SIDS) SEED(`STU-2099-${s}`);
  SEED('STU-2099-T015', '8', 'B');
  seedGuardians();
  link('STU-2099-T001', gid.ok);             // opted-in, stub-accept
  link('STU-2099-T002', gid.ok);
  link('STU-2099-T006', gid.ok);
  link('STU-2099-T007', gid.ok);
  link('STU-2099-T008', gid.ok);
  link('STU-2099-T009', gid.ok);
  link('STU-2099-T010', gid.off, 0);         // opted OUT
  link('STU-2099-T011', gid.ok, 1, 1);       // two guardians: one on, one off
  link('STU-2099-T011', gid.off, 0, 0);
  link('STU-2099-T013', gid.reject);         // provider rejects
  link('STU-2099-T014', gid.ok, 1, 1);       // one OK + one reject -> partial
  link('STU-2099-T014', gid.reject, 1, 0);
  link('STU-2099-T016', gid.ok);
  link('STU-2099-T017', gid.ok);
  link('STU-2099-T020', gid.ok);   // scanner test
  link('STU-2099-T021', gid.ok);   // scanner test (late)
  link('STU-2099-T022', gid.ok);   // scanner test (switch off)
  seedAbsent('STU-2099-T004');
  seedAbsent('STU-2099-T005');
  // Stabilization 2026-12-15: scanner sections run on the LIVE Manila date;
  // guarantee TODAY is a seeded school day (pre-boot, so batch calendar
  // caches see it). Without this the suite rots as dates pass the seed range.
  // 'makeup_class' (not 'school_day') so the SF2-style matrix keeps a column for
  // TODAY even when the suite runs on a weekend (weekends are only shown for an
  // explicitly exceptional makeup day) - otherwise section O is untestable.
  d1(`INSERT INTO school_calendar (calendar_date, day_type) VALUES ('${TODAY}', 'makeup_class') ON CONFLICT(calendar_date) DO UPDATE SET day_type = 'makeup_class'`);

  await new Promise((resolve, reject) => { s2Listen(stub, resolve, reject); });
  await startLocal();
  authTeacher = await login('teacher1', 'TestPass123!');
  authAdmin = await login('admin', 'TestPass123!');
  authGuard = await login('guard1', 'TestPass123!');
  assert.ok(authTeacher.cookie && authAdmin.cookie && authGuard.cookie, 'logins ok');

  console.log('\n--- A. Teacher Present → Absent');
  const t1before = telegramCalls.length;
  const rA = await edit(authTeacher, sidNum('STU-2099-T001', 'id'), TODAY, 'Absent');
  check('A: HTTP 200, changed=true', () => {
    assert.equal(rA.status, 200);
    assert.equal(rA.json?.success, true);
    assert.equal(rA.json?.data?.changed, true);
    assert.ok(rA.json?.data?.event_id, 'event id present');
    assert.equal(rA.json?.data?.previous_status, null); // no prior record -> created
  });
  check('A: attendance row persisted as Absent', () => {
    const rows = attRow('STU-2099-T001', TODAY);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'Absent');
  });
  check('A: ledger manual row truthful (sent to stub)', () => {
    const l = manualLedger('STU-2099-T001', TODAY);
    assert.equal(l.length, 1);
    assert.match(l[0].notification_type, /^manual:morning:No Record->Absent:[a-z0-9]{8}$/);
    assert.equal(l[0].status, 'sent');
  });
  check('A: exactly one stub call', () => assert.equal(telegramCalls.length - t1before, 1));

  console.log('\n--- B. Teacher Present → Late');
  const rB = await edit(authTeacher, sidNum('STU-2099-T002', 'id'), TODAY, 'Late');
  check('B: changed=true, persisted, ledger sent', () => {
    assert.equal(rB.json?.success, true);
    assert.equal(rB.json?.data?.changed, true);
    assert.equal(attRow('STU-2099-T002', TODAY)[0].status, 'Late');
    const l = manualLedger('STU-2099-T002', TODAY);
    assert.equal(l.length, 1);
    assert.equal(l[0].status, 'sent');
    assert.match(l[0].notification_type, /^manual:morning:No Record->Late:/);
  });

  console.log('\n--- C. Teacher Present → Excused (no proof)');
  const rC = await edit(authTeacher, sidNum('STU-2099-T003', 'id'), TODAY, 'Excused');
  check('C: changed=true, persisted', () => {
    assert.equal(rC.json?.success, true);
    assert.equal(attRow('STU-2099-T003', TODAY)[0].status, 'Excused');
  });

  console.log('\n--- D. Teacher Absent → Present');
  const rD = await edit(authTeacher, sidNum('STU-2099-T004', 'id'), DAY, 'Present');
  check('D: changed=true, persisted', () => {
    assert.equal(rD.json?.success, true);
    assert.equal(rD.json?.data?.previous_status, 'Absent');
    assert.equal(attRow('STU-2099-T004', DAY)[0].status, 'Present');
    const l = manualLedger('STU-2099-T004', DAY);
    assert.equal(l.length, 1);
    assert.match(l[0].notification_type, /^manual:morning:Absent->Present:/);
  });

  console.log('\n--- E. Teacher Absent → Late');
  const rE = await edit(authTeacher, sidNum('STU-2099-T005', 'id'), DAY, 'Late');
  check('E: changed=true, persisted', () => {
    assert.equal(rE.json?.success, true);
    assert.equal(rE.json?.data?.previous_status, 'Absent');
    assert.equal(attRow('STU-2099-T005', DAY)[0].status, 'Late');
    const l = manualLedger('STU-2099-T005', DAY);
    assert.equal(l.length, 1);
    assert.match(l[0].notification_type, /^manual:morning:Absent->Late:/);
  });

  console.log('\n--- F. Administrator changes attendance');
  const rF = await edit(authAdmin, sidNum('STU-2099-T006', 'id'), TODAY, 'Absent');
  check('F: admin edit succeeds and persists', () => {
    assert.equal(rF.json?.success, true);
    assert.equal(attRow('STU-2099-T006', TODAY)[0].status, 'Absent');
    const l = manualLedger('STU-2099-T006', TODAY);
    assert.equal(l.length, 1);
    assert.equal(l[0].status, 'sent');
  });

  console.log('\n--- G. Repeated changes re-notify (event-unique)');
  const rG1 = await edit(authTeacher, sidNum('STU-2099-T007', 'id'), TODAY, 'Absent');
  const rG2 = await edit(authTeacher, sidNum('STU-2099-T007', 'id'), TODAY, 'Late');
  const rG3 = await edit(authTeacher, sidNum('STU-2099-T007', 'id'), TODAY, 'Present');
  check('G: three transitions, three distinct ledger events', () => {
    for (const r of [rG1, rG2, rG3]) assert.equal(r.json?.success, true);
    const l = manualLedger('STU-2099-T007', TODAY);
    assert.equal(l.length, 3);
    const types = new Set(l.map((x) => x.notification_type));
    assert.equal(types.size, 3);
    assert.ok([...types].every((t) => /^manual:morning:/.test(t)));
    assert.equal(attRow('STU-2099-T007', TODAY)[0].status, 'Present');
  });

  console.log('\n--- H. Double-click / concurrent duplicate submit');
  const fire = () => edit(authTeacher, sidNum('STU-2099-T008', 'id'), TODAY, 'Absent');
  const results = await Promise.all([fire(), fire(), fire(), fire()]);
  check('H: all 200s, exactly one reports changed=true', () => {
    for (const r of results) assert.equal(r.status, 200);
    const changed = results.filter((r) => r.json?.data?.changed === true);
    assert.equal(changed.length, 1, `changed=true count was ${changed.length}`);
    assert.equal(attRow('STU-2099-T008', TODAY).length, 1);
    assert.equal(attRow('STU-2099-T008', TODAY)[0].status, 'Absent');
    const l = manualLedger('STU-2099-T008', TODAY);
    assert.equal(l.length, 1);
  });

  console.log('\n--- I. Global switch OFF: no dispatch, no ledger row');
  setSetting('absence_notifications_enabled', '0');
  const rI = await edit(authTeacher, sidNum('STU-2099-T009', 'id'), TODAY, 'Absent');
  check('I: attendance persists, notification skipped with reason', () => {
    assert.equal(rI.json?.success, true);
    assert.equal(rI.json?.data?.changed, true);
    assert.equal(rI.json?.data?.notification?.status, 'skipped');
    assert.equal(rI.json?.data?.notification?.reason, 'absence_notifications_disabled');
    assert.equal(attRow('STU-2099-T009', TODAY)[0].status, 'Absent');
    assert.equal(manualLedger('STU-2099-T009', TODAY).length, 0);
    const a = auditRows('STU-2099-T009');
    assert.ok(a.some((x) => /manual_created:No Record->Absent:evt:/.test(x.result)), 'audit event recorded');
  });
  setSetting('absence_notifications_enabled', '1');

  console.log('\n--- J. Guardian opted out');
  const tgBeforeJ = telegramCalls.length;
  const rJ = await edit(authTeacher, sidNum('STU-2099-T010', 'id'), TODAY, 'Absent');
  check('J: ledger skipped, no telegram call', () => {
    assert.equal(rJ.json?.data?.notification?.status, 'skipped');
    const l = manualLedger('STU-2099-T010', TODAY);
    assert.equal(l.length, 1);
    assert.equal(l[0].status, 'skipped');
    assert.match(l[0].error_message || '', /disabled_by_guardian/);
    assert.equal(telegramCalls.length, tgBeforeJ, 'no extra telegram call');
  });

  console.log('\n--- K. Two linked guardians: one opt-out only');
  const rK = await edit(authTeacher, sidNum('STU-2099-T011', 'id'), TODAY, 'Absent');
  check('K: sent to the opted-in guardian only', () => {
    assert.equal(rK.json?.data?.notification?.status, 'sent');
    const l = manualLedger('STU-2099-T011', TODAY);
    assert.equal(l.length, 1);
    assert.equal(l[0].status, 'sent');
    assert.match(l[0].error_message || '', /disabled_by_guardian/); // detail keeps the opt-out visible
  });

  console.log('\n--- L. No linked guardian');
  const rL = await edit(authTeacher, sidNum('STU-2099-T012', 'id'), TODAY, 'Absent');
  check('L: notification skipped, ledger records skipped', () => {
    assert.equal(rL.json?.data?.notification?.status, 'skipped');
    const l = manualLedger('STU-2099-T012', TODAY);
    assert.equal(l.length, 1);
    assert.equal(l[0].status, 'skipped');
  });

  console.log('\n--- N. Provider failure paths');
  const rN = await edit(authTeacher, sidNum('STU-2099-T013', 'id'), TODAY, 'Absent');
  check('N1: rejected provider -> failed, truthful ledger', () => {
    assert.equal(rN.json?.data?.notification?.status, 'failed');
    const l = manualLedger('STU-2099-T013', TODAY);
    assert.equal(l.length, 1);
    assert.equal(l[0].status, 'failed');
    assert.match(l[0].error_message || '', /chat not found|telegram_error/);
  });
  const rN2 = await edit(authTeacher, sidNum('STU-2099-T014', 'id'), TODAY, 'Absent');
  check('N2: one channel ok + one failed -> partial', () => {
    assert.equal(rN2.json?.data?.notification?.status, 'partial');
    const l = manualLedger('STU-2099-T014', TODAY);
    assert.equal(l.length, 1);
    assert.equal(l[0].status, 'partial');
  });

  console.log('\n--- O. Page reload: matrix reflects the edit');
  // The matrix treats a same-day Absent as 'No Record' until the morning
  // Time-In cutoff finalizes (isDayFinalized). Force the morning window closed
  // so this check is deterministic at any wall-clock hour.
  const __timeInEnd = d1(`SELECT setting_value FROM settings WHERE setting_key = 'time_in_end'`)[0]?.setting_value;
  setSetting('time_in_end', '00:01');
  const month = Number(TODAY.slice(5, 7)), year = Number(TODAY.slice(0, 4));
  const rO = await call(authTeacher, 'GET',
    `/backend/attendance_api.php?action=get_matrix&grade=7&section=A&month=${month}&year=${year}`);
  check('O: get_matrix shows updated status for edited students', () => {
    assert.equal(rO.status, 200);
    const t1 = (rO.json?.data || []).find((s) => s.student_id === 'STU-2099-T001');
    const t7 = (rO.json?.data || []).find((s) => s.student_id === 'STU-2099-T007');
    const rec = (s) => (s?.attendance || []).find((a) => a.date === TODAY);
    assert.equal(rec(t1)?.status, 'Absent');
    assert.equal(rec(t7)?.status, 'Present');
    setSetting('time_in_end', __timeInEnd || '08:00');
  });

  console.log('\n--- P. Unauthorized roles / scope');
  const pCross = await edit(authTeacher, sidNum('STU-2099-T015', 'id'), TODAY, 'Absent');
  check('P1: teacher editing out-of-scope student -> 403', () => {
    assert.equal(pCross.status, 403);
    assert.equal(attRow('STU-2099-T015', TODAY).length, 0);
    assert.equal(manualLedger('STU-2099-T015', TODAY).length, 0);
  });
  const pGuard = await edit(authGuard, sidNum('STU-2099-T001', 'id'), TODAY, 'Present');
  check('P2: Guard role cannot edit attendance -> 403', () => {
    assert.equal(pGuard.status, 403);
    assert.equal(attRow('STU-2099-T001', TODAY)[0].status, 'Absent');
  });
  const pAnon = await call({ cookie: '', token: '' }, 'POST', '/backend/attendance_api.php?action=update_teacher_attendance',
    { student_id: sidNum('STU-2099-T001', 'id'), attendance_date: TODAY, status: 'Present' });
  check('P3: unauthenticated -> 401', () => assert.equal(pAnon.status, 401));

  console.log('\n--- Q. Admin and Teacher views agree');
  const rQ1 = await edit(authAdmin, sidNum('STU-2099-T016', 'id'), TODAY, 'Absent');
  const rQ2 = await edit(authTeacher, sidNum('STU-2099-T017', 'id'), TODAY, 'Late');
  check('Q: admin edit visible to teacher scope; teacher edit visible to admin', () => {
    assert.equal(rQ1.json?.success, true);
    assert.equal(rQ2.json?.success, true);
    assert.equal(attRow('STU-2099-T016', TODAY)[0].status, 'Absent');
    assert.equal(attRow('STU-2099-T017', TODAY)[0].status, 'Late');
  });

  console.log('\n--- M. Failed writes create no notifications');
  const rBad1 = await edit(authTeacher, sidNum('STU-2099-T001', 'id'), TODAY, 'BogusStatus');
  const rBad2 = await edit(authTeacher, sidNum('STU-2099-T001', 'id'), '2099-01-01', 'Present');
  check('M: invalid status -> 400, no writes, no ledger', () => {
    assert.equal(rBad1.status, 400);
    assert.equal(attRow('STU-2099-T001', TODAY).length, 1);
    assert.equal(attRow('STU-2099-T001', TODAY)[0].status, 'Absent');
  });
  check('M: future date -> 400, no writes, no ledger', () => {
    assert.equal(rBad2.status, 400);
    assert.equal(manualLedger('STU-2099-T001', TODAY).length, 1, 'no additional ledger row from rejected calls');
  });

  console.log('\n--- S. Scanner-originated notifications');
  // Ensure wide time windows so the fixture works at whatever time-of-day the
  // suite is run (11:59 windows are intentionally wide for the fixture).
  setSetting('time_in_start', '00:00');
  setSetting('time_in_end', '23:59');
  setSetting('late_threshold', '23:59');
  setSetting('time_out_start', '00:00');
  setSetting('time_out_end', '23:59');
  setSetting('time_out_warning', '23:59');

  const s1before = telegramCalls.length;
  const s1 = await call(authTeacher, 'POST', '/api/attendance/scan', { qr_code: 'STU-2099-T020', source: 'laptop' });
  check('S1: scanner Time-In returns success and Present', () => {
    assert.equal(s1.status, 200);
    assert.equal(s1.json?.success, true);
    assert.equal(s1.json?.data?.status, 'Present');
    assert.equal(s1.json?.data?.telegram_sent, true);
  });
  check('S1: guardian notified (time_in, sent) and ledger row recorded', () => {
    // Worker clock may have rolled past midnight between fixture load and the
    // S section; read with the live Manila date, not the frozen one.
    const sl = scanLedger('STU-2099-T020', manilaTodayString());
    assert.equal(sl.length, 1);
    assert.equal(sl[0].notification_type, 'time_in');
    assert.equal(sl[0].status, 'sent');
    assert.ok(telegramCalls.length > s1before, 'telegram stub received a delivery');
  });

  console.log('\n--- T. Late scanner notification');
  setSetting('late_threshold', '00:00');   // every scan counts as late now
  const s2before = telegramCalls.length;
  const s2 = await call(authTeacher, 'POST', '/api/attendance/scan', { qr_code: 'STU-2099-T021', source: 'laptop' });
  check('T1: late scanner returns Late', () => {
    assert.equal(s2.status, 200);
    assert.equal(s2.json?.success, true);
    assert.equal(s2.json?.data?.status, 'Late');
    assert.equal(s2.json?.data?.telegram_sent, true);
  });
  check('T1: ledger row recorded as late + sent', () => {
    const sl = scanLedger('STU-2099-T021', manilaTodayString());
    assert.equal(sl.length, 1);
    assert.equal(sl[0].notification_type, 'late');
    assert.equal(sl[0].status, 'sent');
    assert.ok(telegramCalls.length > s2before, 'telegram stub received a delivery');
  });
  setSetting('late_threshold', '23:59');

  console.log('\n--- U. Global switch OFF blocks ALL pathways');
  setSetting('absence_notifications_enabled', '0');
  const s3before = telegramCalls.length;
  const s3 = await call(authTeacher, 'POST', '/api/attendance/scan', { qr_code: 'STU-2099-T022', source: 'laptop' });
  check('U1: scanner returns success (attendance written) even with notifications OFF', () => {
    assert.equal(s3.status, 200);
    assert.equal(s3.json?.success, true);
    assert.equal(s3.json?.data?.telegram_sent, false);
  });
  check('U1: NO ledger row is recorded and NO provider call is made while switch OFF', () => {
    assert.equal(scanLedger('STU-2099-T022', TODAY).length, 0);
    assert.equal(telegramCalls.length, s3before, 'no Telegram delivery may be attempted while switch is OFF');
  });
  setSetting('absence_notifications_enabled', '1');

  console.log('\n--- R. Exact retry of completed request is a 200 no-op, no new ledger');
  const rRetry1 = await edit(authTeacher, sidNum('STU-2099-T008', 'id'), TODAY, 'Absent');
  check('R: identical resubmit -> 200 changed=false, no second ledger row', () => {
    assert.equal(rRetry1.status, 200);
    assert.equal(rRetry1.json?.data?.changed, false);
    assert.equal(manualLedger('STU-2099-T008', TODAY).length, 1);
  });

  console.log('\n--- V. Bulk teacher "Mark all absent" dispatches per-student events (run last: it re-marks the whole 7-A fixture class)');
  setSetting('time_in_end', '00:01');
  const s4offBefore = telegramCalls.length;
  setSetting('absence_notifications_enabled', '0');
  try {
    const bulkOff = await call(authTeacher, 'POST', '/backend/attendance_api.php?action=mark_day_absent',
      { attendance_date: TODAY, status: 'Absent', grade: '7', section: 'A' });
    check('V1: bulk mark with switch OFF -> no notifications dispatched', () => {
      assert.equal(bulkOff.status, 200);
      assert.equal(bulkOff.json?.success, true);
      assert.equal(telegramCalls.length, s4offBefore, 'bulk with switch OFF must not produce Telegram calls');
    });
  } finally {
    setSetting('absence_notifications_enabled', '1');
    setSetting('time_in_end', '08:00');
  }
  // Switch back on, mark the class Excused in bulk and expect guardian notifications
  setSetting('time_in_end', '00:01');
  const s4onBefore = telegramCalls.length;
  setSetting('absence_notifications_enabled', '1');
  try {
    const bulkOn = await call(authTeacher, 'POST', '/backend/attendance_api.php?action=mark_day_absent',
      { attendance_date: TODAY, status: 'Excused', grade: '7', section: 'A' });
    check('V2: bulk mark with switch ON -> dispatcher invoked per student', () => {
      assert.equal(bulkOn.status, 200, JSON.stringify(bulkOn.json));
      assert.equal(bulkOn.json?.success, true);
      assert.ok(telegramCalls.length > s4onBefore, 'at least one guardian notification was attempted');
      const ledger = manualLedger('STU-2099-T020', TODAY);
      assert.ok(ledger.length >= 1, 'T020 has at least one manual ledger entry after bulk Excused');
    });
  } finally {
    setSetting('time_in_end', '08:00');
    setSetting('absence_notifications_enabled', '1');
  }

  console.log(`\n=== manual attendance suite: ${passed} passed, ${failed} failed ===`);
  if (failed) {
    console.log('--- worker stdout (tail) ---');
    console.log(childStdout.join('').split('\n').slice(-40).join('\n'));
    console.log('--- worker stderr (tail) ---');
    console.log(childStderr.join('').split('\n').slice(-40).join('\n'));
  }
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  console.error('FATAL', e);
  process.exitCode = 1;
} finally {
  stopLocal();
  try { stub.close(); } catch { /* */ }
}

function s2Listen(server, resolve, reject) {
  server.once('error', reject);
  server.listen(STUB_PORT, '127.0.0.1', resolve);
}
// Resolve internal DB student_id by student_id code (test students are not
// guaranteed sequential ids).
function sidNum(code) {
  const rows = d1(`SELECT id FROM students WHERE student_id = '${code}'`);
  if (!rows[0]) throw new Error(`student not seeded: ${code}`);
  return rows[0].id;
}
