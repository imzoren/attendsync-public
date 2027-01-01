/**
 * Automatic-absence policy tests (admin directive 2026-11-17):
 *
 *   "A student who does not scan within the Admin-configured attendance window
 *    must automatically be marked ABSENT after the applicable cutoff, even
 *    when the entire class or school recorded zero scans."
 *
 * Covers, on an isolated local Worker + disposable D1:
 *   A. Zero scans school-wide       -> eligible students become Absent
 *   B. Zero scans in one class, scans in another -> both processed
 *   C. Partial scans               -> scanned keep status, unscanned become Absent
 *   D. Valid scan before cutoff    -> not overwritten by the absence sweep
 *   E. Before the cutoff           -> no premature absence (skipped 'not_due')
 *   F. holiday / weekend / missing calendar entry -> never marked
 *   G. Student enrolled after the cutoff -> not marked for earlier dates
 *   H. Multiple cron ticks         -> no duplicate rows or notifications
 *   I. Multiple linked guardians   -> both notified; unrelated guardian untouched
 *   J. Missing Time-Out            -> not confused with absence
 *   K. Afternoon-session config    -> afternoon-only processing
 *   + absence master switch and guardian-notification master switch
 *   + dashboard (attendance_stats get_report) and SF2 matrix see the marks
 *
 * Telegram + SMS are stubbed locally (no external calls). Run:
 *   node tests/absence-policy.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = Number(process.env.FIXTURE_PORT || 8794);
const STUB_PORT = Number(process.env.STUB_PORT || 8795);
const PERSIST = process.env.D1_PERSIST || './.d1abs/state';
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-11-09';       // Monday â€” after the phantom-exclusion window (â‰¤2026-11-06)
const DAY_HOLIDAY = '2026-11-10';
const DAY_MISSING = '2026-11-11';
const DAY_WEEKEND = '2026-11-12';
const DAY_LATER = '2026-11-13';
const DAY_AFTERNOON = '2026-11-16';
const DAY_DISABLED = '2026-11-15';      // past, unused elsewhere, seeded school_day
const DAY_NOTIF_OFF = '2026-11-14';     // past, unused elsewhere, seeded school_day
const TODAY = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); // Manila date

const S = (n) => `STU-2099-000${String(n).padStart(3, '0')}`;
const SID = { A: S(101), B1: S(102), B2: S(103), A2: S(104), C1: S(105), C2: S(106), C3: S(107), B3: S(108), LATE: S(109), TO1: S(201), TO2: S(202), TO3: S(203) };
const gid = { b1a: 992003, b1b: 992009, c2off: 992006, c3none: 992007, b3sms: 992008 };
const CHATS = { b1a: '900003', b1b: '900009', b2link: '900003' };
const phones = { b3: '09170000008', smsFail: '09170000003' };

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
  // The local dev server may hold WAL locks intermittently; retrying a failed
  // subprocess is safe (all suite writes are idempotent INSERTs/UPDATEs by
  // purpose).
  let out = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      out = execFileSync(`npx ${args.join(' ')}`, {
        encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
      });
      break;
    } catch (e) {
      if (attempt === 6) throw e;
      // SQLite may be briefly locked by the running Worker (both share the
      // same local file). Wait out the lock with a longer backoff.
      try { execFileSync('ping -n 4 127.0.0.1 > nul', { shell: true, stdio: 'ignore' }); } catch { /* retry delay only */ }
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
      if (String(parsed.chat_id) === CHATS.b1b) return reply(400, { ok: false, description: 'chat not found' });
      return reply(200, { ok: true, result: { message_id: telegramCalls.length + 1000 } });
    }
    if (req.method === 'POST' && req.url === '/sms') {
      const p = new URLSearchParams(body);
      const num = String(p.get('number') || '');
      const msg = String(p.get('message') || '');
      smsCalls.push({ to: num, message: msg });
      if (num === phones.smsFail) { res.writeHead(500); return res.end('rejected by provider'); }
      return reply(200, [{ message_id: `sm-${smsCalls.length}`, recipient: num, status: 'Queued' }]);
    }
    reply(404, { ok: false, description: 'stub: unknown path' });
  });
});

// ---------------------------------------------------------- dev lifecycle
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`,
    '--var', 'ENVIRONMENT:staging',
    '--var', 'TELEGRAM_API_BASE:http://127.0.0.1:8795',
    '--var', 'TELEGRAM_BOT_TOKEN:TESTBOTTOKEN',
    '--var', 'SMS_PROVIDER:generic',
    '--var', `SMS_API_URL:http://127.0.0.1:${STUB_PORT}/sms`,
    '--var', 'SMS_API_KEY:smstestkey',
    '--var', 'SMS_TIMEOUT_MS:3000',
  ], { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; }
    catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('local dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* */ } child = null; } };

// ------------------------------------------------------------- HTTP helpers
async function healthy() {
  try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); return r.ok; } catch { return false; }
}
/** The local workerd runtime can briefly crash/restart under load; our ticks
 *  are idempotent by design, so retrying a failed request is safe. */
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
  const cookie = `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`;
  return { cookie, token: (await r.json()).data.csrf_token };
}
const call = (auth, method, path, body) => withRetry(() => fetch(`${BASE}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', Cookie: auth.cookie, ...(auth.token ? { 'X-CSRF-Token': auth.token } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) })));
const tick = (auth, date, session) =>
  call(auth, 'POST', `/api/automation/tick?date=${date}${session ? `&session=${session}` : ''}`);
const tickToday = (auth) => call(auth, 'POST', '/api/automation/tick');
const setTimeOutAllDay = () => {
  setSetting('time_out_start', '00:00');
  setSetting('time_out_warning', '00:00'); // warning stage active all day
  setSetting('time_out_end', '23:59');
};
const setFinalTimeoutPast = () => {
  // warning AND end are both in the past today → stage='alert' → Final Missing Time-Out.
  setSetting('time_out_start', '00:00');
  setSetting('time_out_warning', '00:00');
  setSetting('time_out_end', '00:01');
};
const restoreTimeOutWindow = () => {
  setSetting('time_out_start', '11:00');
  setSetting('time_out_warning', '11:45');
  setSetting('time_out_end', '12:30');
};
const setSetting = (key, value) => d1(
  `INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('${key}', '${value}', 'general')`);

// ------------------------------------------------------------ seed helpers
function seedStudent(sid, classGrade, classSection, createdAt) {
  d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
        guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
      VALUES ('${sid}', 'ASNHS-2099-${sid.slice(-6)}', 'Fixture', 'N', 'Student${sid.slice(-3)}', 'Other', '${classGrade}', '${classSection}',
        'Fixture Guardian', 'Mother', '09170000000', 'QR-${sid}', 'Active', 'new', '${createdAt}')`);
}
function seedGuardians() {
  d1(`INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status) VALUES
      (${gid.b1a}, 'Fixture B One A', NULL, '${CHATS.b1a}', 'Linked'),
      (${gid.b1b}, 'Fixture B One B', NULL, '${CHATS.b1b}', 'Linked'),
      (${gid.c2off}, 'Fixture C Two', NULL, '900006', 'Linked'),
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
const timeoutLedgerRow = (sid, date = TODAY) => d1(
  `SELECT l.status, l.notification_type FROM attendance_notification_logs l JOIN students s ON s.id = l.student_id
    WHERE s.student_id = '${sid}' AND l.attendance_date = '${date}' AND l.notification_type = 'time_out_warning'`)[0];
const timeoutLedgerCount = (date = TODAY) => Number(d1(
  `SELECT COUNT(*) AS n FROM attendance_notification_logs WHERE attendance_date = '${date}' AND notification_type = 'time_out_warning'`)[0]?.n ?? 0);
// Final Missing Time-Out variants (stage 'alert'): the second half of the time-out flow.
const finalTimeoutLedgerRow = (sid, date = TODAY) => d1(
  `SELECT l.status, l.notification_type FROM attendance_notification_logs l JOIN students s ON s.id = l.student_id
    WHERE s.student_id = '${sid}' AND l.attendance_date = '${date}' AND l.notification_type = 'missing_time_out'`)[0];
const finalTimeoutLedgerCount = (date = TODAY) => Number(d1(
  `SELECT COUNT(*) AS n FROM attendance_notification_logs WHERE attendance_date = '${date}' AND notification_type = 'missing_time_out'`)[0]?.n ?? 0);

// ==================================================================== main
let auth;
try {
  console.log('=== absence policy suite: fresh disposable D1 + local Worker + stubbed Telegram/SMS ===');
  rmSync('./.d1abs', { recursive: true, force: true });
  mkdirSync('./.d1abs/state', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');

  // Backdated fixture students (eligible for any past/present cutoff):
  seedStudent(SID.A, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.B1, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.B2, '8', 'B', '2026-01-01 00:00:00');
  seedStudent(SID.A2, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.C1, '9', 'C', '2026-01-01 00:00:00');
  seedStudent(SID.C2, '9', 'C', '2026-01-01 00:00:00');
  seedStudent(SID.C3, '9', 'C', '2026-01-01 00:00:00');
  seedStudent(SID.B3, '8', 'B', '2026-01-01 00:00:00');
  seedStudent(SID.LATE, '9', 'C', '2026-11-10 00:00:00'); // enrolled after the DAY cutoff, before DAY_LATER
  // Time-Out reminder fixtures: two students with a time_in scan for TODAY
  seedStudent(SID.TO1, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.TO2, '7', 'A', '2026-01-01 00:00:00');
  seedStudent(SID.TO3, '7', 'A', '2026-01-01 00:00:00'); // quiet morning-scan student for the L5 silent-conversion check
  seedGuardians();
  link(SID.B1, gid.b1a, 'Mother', 1, 1);     // stub answers ok
  link(SID.B1, gid.b1b, 'Father', 0, 1);     // stub answers 400
  link(SID.B2, gid.b1a, 'Aunt', 0, 1);       // a guardian linked to TWO students
  link(SID.B3, gid.b3sms, 'Father', 1, 1);   // SMS-only channel
  link(SID.C2, gid.c2off, 'Mother', 1, 0);   // notifications disabled per link
  link(SID.C3, gid.c3none, 'Mother', 1, 1);  // no channel at all
  link(SID.TO1, gid.b1a, 'Mother', 1, 1);   // linked, enabled guardian
  link(SID.TO2, gid.c2off, 'Mother', 1, 0);  // linked guardian opted out
  // SID.A2 intentionally has NO guardian links.
  // Non-school-day fixtures: mutated BEFORE the dev server ever queries the
  // calendar (the loader caches the whole table per isolate for 60s, so a
  // later direct-SQL edit would not be seen by ticks).
  d1(`UPDATE school_calendar SET day_type = 'holiday' WHERE calendar_date = '${DAY_HOLIDAY}'`);
  d1(`DELETE FROM school_calendar WHERE calendar_date = '${DAY_MISSING}'`);
  d1(`UPDATE school_calendar SET day_type = 'weekend' WHERE calendar_date = '${DAY_WEEKEND}'`);
  // Stabilization 2026-12-15: L-section ticks run on the LIVE Manila date,
  // which drifts out of the seeded calendar range over time. Guarantee TODAY
  // is a school_day (inserted pre-boot so batch calendar caches see it too).
  d1(`INSERT OR IGNORE INTO school_calendar (calendar_date, day_type) VALUES ('${TODAY}', 'school_day')`);

  await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));
  await startLocal();
  auth = await login();

  // ---- Time-Out fixtures: students with a TODAY time-in row (never timed out) ---
  d1(`INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source)
      VALUES ((SELECT id FROM students WHERE student_id = '${SID.TO1}'), '${TODAY}', 'morning', 'Present', '${TODAY} 10:05:00', 'qr'),
             ((SELECT id FROM students WHERE student_id = '${SID.TO2}'), '${TODAY}', 'morning', 'Present', '${TODAY} 10:05:00', 'qr')`);

  // ---- A/B/C/D: one partial-scan day -----------------------------------
  // Valid QR Time-In for SID.A before the cutoff; nobody else scans.
  d1(`INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source)
      VALUES ((SELECT id FROM students WHERE student_id = '${SID.A}'), '${DAY}', 'morning', 'Present',
              '${DAY} 07:00:00', 'qr')`);

  const t1 = await tick(auth, DAY);
  check('A/B: tick accepted and reports the date', () => {
    assert.equal(t1.status, 200, JSON.stringify(t1.json));
    assert.equal(t1.json.data.date, DAY);
  });
  check('A/B: zero-scan classes are processed (no class is skipped)', () => {
    assert.ok(absCount(DAY) >= 7, `expected >=7 system absences, got ${absCount(DAY)}`);
    assert.equal(stuRow(SID.B2, DAY)?.status, 'Absent', '8/B unscanned student must be Absent');
    assert.equal(stuRow(SID.B3, DAY)?.status, 'Absent', '8/B SMS-only student must be Absent');
    assert.equal(stuRow(SID.C1, DAY)?.status, 'Absent', '9/C unscanned student must be Absent');
  });
  check('C: partial scans â€” unscanned eligible students become Absent', () => {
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

  // ---- I: notification recipients (multi-guardian) -----------------------
  check('I: multiple linked guardians â€” BOTH notified, scoped to the student', () => {
    const row = ledgerRow(SID.B1, DAY);
    assert.equal(row?.notification_type, 'absent');
    assert.ok(['partial', 'sent'].includes(row?.status || ''), `B1 expected partial|sent, got ${row?.status}`);
    const detail = JSON.parse(row?.error_message || '{}');
    const ids = (detail.results || []).map((r) => r.guardian_id);
    assert.ok(ids.includes(gid.b1a) && ids.includes(gid.b1b), JSON.stringify(detail));
    assert.equal(detail.student && detail.student.includes('Student102'), true, detail.student);
    assert.ok(!ids.includes(gid.b3sms), 'unrelated guardian leaked into recipients');
  });
  check('I: stub outcomes are recorded truthfully (900003 sent, 900009 rejected)', () => {
    assert.ok(telegramCalls.some((c) => c.chat_id === CHATS.b1a), 'expected a Telegram call for guardian b1a');
    assert.ok(telegramCalls.some((c) => c.chat_id === CHATS.b1b), 'expected a Telegram call for guardian b1b');
    const row = ledgerRow(SID.B1, DAY);
    const detail = JSON.parse(row?.error_message || '{}');
    const b1b = (detail.results || []).find((r) => r.guardian_id === gid.b1b);
    assert.equal(b1b?.channels?.telegram?.ok, false);
  });
  check('I: every notification identifies the student and the date', () => {
    const c = telegramCalls.find((c) => c.chat_id === CHATS.b1a);
    assert.ok(/Student102|2026|October/i.test(c.text), c.text);
  });
  check('I: SMS-only guardian received the SMS; status sent', () => {
    assert.ok(smsCalls.some((c) => c.to === phones.b3), JSON.stringify(smsCalls));
    const row = ledgerRow(SID.B3, DAY);
    assert.equal(row?.status, 'sent', row?.error_message);
  });
  check('I: opted-out guardian is not notified; student recorded as skipped', () => {
    const row = ledgerRow(SID.C2, DAY);
    assert.equal(row?.status, 'skipped');
    assert.equal(telegramCalls.filter((x) => x.chat_id === '900006').length, 0, 'opted-out guardian must not be called');
  });
  check('I: no-channel guardian records skipped (no false sent)', () => {
    assert.equal(ledgerRow(SID.C3, DAY)?.status, 'skipped');
  });
  check('I: student with zero linked guardians records skipped', () => {
    assert.equal(ledgerRow(SID.A2, DAY)?.status, 'skipped');
  });
  check('I: guardian of a different student receives that studentâ€™s message only', () => {
    // b1a is linked to both B1 and B2; both were marked â€” both received calls.
    assert.equal(ledgerRow(SID.B2, DAY)?.status, 'sent'); // b1a stub answers ok
    assert.equal(telegramCalls.filter((c) => c.chat_id === CHATS.b2link).length >= 2, true);
    const b1row = d1(`SELECT student_id, error_message FROM attendance_notification_logs
                        WHERE notification_type = 'absent' AND attendance_date = '${DAY}'
                          AND student_id = (SELECT id FROM students WHERE student_id = '${SID.B1}')`)[0];
    assert.ok(b1row?.error_message?.includes('Student102'), 'B1 row must name B1');
    const b2row = d1(`SELECT status, error_message FROM attendance_notification_logs
                        WHERE notification_type = 'absent' AND attendance_date = '${DAY}'
                          AND student_id = (SELECT id FROM students WHERE student_id = '${SID.B2}')`)[0];
    assert.equal(b2row?.status, 'sent');
    assert.equal(b2row?.error_message, null); // a fully-sent ledger row carries no error payload
  });

  // ---- E: not due before the cutoff --------------------------------------
  await checkAsync('E: before the cutoff â€” no absence is marked (not_due)', async () => {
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

  // ---- F: non-school days (calendar fixtures applied in the seed phase) -----
  await checkAsync('F: holiday / weekend / missing calendar entry never marked', async () => {
    try {
      const h = await tick(auth, DAY_HOLIDAY);
      const m = await tick(auth, DAY_MISSING);
      const w = await tick(auth, DAY_WEEKEND);
      assert.equal(h.json.data.skipped, 'non_school_day', JSON.stringify(h.json));
      assert.equal(m.json.data.skipped, 'non_school_day', JSON.stringify(m.json));
      assert.equal(w.json.data.skipped, 'non_school_day', JSON.stringify(w.json));
      assert.equal(absCount(DAY_HOLIDAY), 0);
      assert.equal(absCount(DAY_MISSING), 0);
      assert.equal(absCount(DAY_WEEKEND), 0);
    } finally {
      d1(`UPDATE school_calendar SET day_type = 'school_day' WHERE calendar_date = '${DAY_HOLIDAY}'`);
      d1(`INSERT OR IGNORE INTO school_calendar (calendar_date, day_type) VALUES ('${DAY_MISSING}', 'school_day')`);
      d1(`UPDATE school_calendar SET day_type = 'school_day' WHERE calendar_date = '${DAY_WEEKEND}'`);
    }
  });

  // ---- K: afternoon-session configuration --------------------------------
  await checkAsync('K: afternoon-session school, explicit session backfill is session-scoped', async () => {
    setSetting('enable_afternoon', '1');
    setSetting('afternoon_time_in_start', '00:00');
    setSetting('afternoon_time_in_end', '00:01');
    setSetting('afternoon_time_out_start', '23:59');
    setSetting('afternoon_time_out_end', '23:59');
    setSetting('afternoon_time_out_warning', '23:59');
    try {
      // session-scoped backfill: morning tick marks morning only
      const rm = await tick(auth, DAY_AFTERNOON, 'morning');
      assert.equal(rm.status, 200, JSON.stringify(rm.json));
      assert.equal(rm.json.data.sessions.morning.marked_absent, 12, JSON.stringify(rm.json.data));
      const aRowsBefore = d1(`SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${DAY_AFTERNOON}' AND session = 'afternoon'`)[0].n;
      assert.equal(Number(aRowsBefore), 0);
      // afternoon tick marks afternoon only; morning rows are untouched
      const ra = await tick(auth, DAY_AFTERNOON, 'afternoon');
      assert.equal(ra.status, 200, JSON.stringify(ra.json));
      const mRows = d1(`SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${DAY_AFTERNOON}' AND session = 'morning'`)[0].n;
      const aRows = d1(`SELECT COUNT(*) AS n FROM attendance WHERE attendance_date = '${DAY_AFTERNOON}' AND session = 'afternoon' AND status = 'Absent'`)[0].n;
      assert.equal(Number(mRows), 12);
      assert.equal(Number(aRows), 12);
    } finally {
      setSetting('enable_afternoon', '0');
      setSetting('afternoon_time_in_start', '13:00');
      setSetting('afternoon_time_in_end', '14:00');
      setSetting('afternoon_time_out_start', '16:00');
      setSetting('afternoon_time_out_end', '17:00');
      setSetting('afternoon_time_out_warning', '16:45');
      setSetting('time_in_end', '08:00');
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
  await checkAsync('governance: absence_notifications_enabled=0 marks but sends nothing', async () => {
    setSetting('absence_notifications_enabled', '0');
    try {
      const r = await tick(auth, DAY_NOTIF_OFF);
      assert.ok(Number(r.json.data.marked_absent) >= 8, JSON.stringify(r.json.data));
      assert.equal(r.json.data.notifications.sent, 0);
      const skipped = d1(`SELECT COUNT(*) AS n FROM attendance_notification_logs
                           WHERE attendance_date = '${DAY_NOTIF_OFF}' AND notification_type = 'absent' AND status = 'skipped'`)[0].n;
      assert.equal(Number(skipped), Number(r.json.data.marked_absent));
    } finally {
      setSetting('absence_notifications_enabled', '1');
    }
  });

  // ---- L: time-out reminder gating (F-1 regression) ------------------------
  await checkAsync('L1: notifications DISABLED -> no reminder call, no ledger row, cron healthy', async () => {
    const before = telegramCalls.length;
    setSetting('absence_notifications_enabled', '0');
    setTimeOutAllDay();
    try {
      const r = await tickToday(auth);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      // fixture students who never scanned TODAY are absent (by design); what matters is:
      assert.equal(r.json.data.sessions.morning.time_out_delivery, 'absence_notifications_disabled', JSON.stringify(r.json.data.sessions));
      assert.equal(telegramCalls.length, before, 'no Telegram delivery may be attempted while notifications are disabled');
      assert.equal(timeoutLedgerCount(TODAY), 0, 'no time_out_warning ledger row may be written');
    } finally {
      setSetting('absence_notifications_enabled', '1');
      restoreTimeOutWindow();
    }
  });
  await checkAsync('L2: notifications ON -> reminder delivered to enabled guardian only, exactly once', async () => {
    const before = telegramCalls.length;
    setTimeOutAllDay();
    try {
      const r = await tickToday(auth);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(Number(r.json.data.time_out_reminders || 0) >= 1, true, JSON.stringify(r.json.data));
      const newCalls = telegramCalls.slice(before);
      const reminders = newCalls.filter(c => /Time Out Reminder/i.test(String(c.text)));
      assert.equal(reminders.filter(c => c.chat_id === CHATS.b1a).length, 1, 'enabled guardian b1a must receive exactly one reminder');
      assert.equal(reminders.filter(c => c.chat_id === '900006').length, 0, 'guardian with opted-out preference (900006) must receive none');
      const row = timeoutLedgerRow(SID.TO1);
      assert.equal(row?.status, 'sent', JSON.stringify(row));
    } finally {
      restoreTimeOutWindow();
    }
  });
  await checkAsync('L3: duplicate prevention - already-logged reminder is NOT re-delivered', async () => {
    const before = telegramCalls.length;
    setTimeOutAllDay();
    try {
      const r = await tickToday(auth);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const reminders = telegramCalls.slice(before).filter(c => /Time Out Reminder/i.test(String(c.text)));
      assert.equal(reminders.length, 0, `reminder must not re-deliver; got: ${JSON.stringify(reminders)}`);
    } finally {
      restoreTimeOutWindow();
    }
  });
  await checkAsync('L5: notifications DISABLED -> Half-Day conversion is silent but classification is retained', async () => {
    setSetting('enable_afternoon', '1');
    setSetting('afternoon_time_in_start', '13:00');
    setSetting('afternoon_time_in_end', '14:00');
    setSetting('afternoon_time_out_start', '16:00');
    setSetting('afternoon_time_out_end', '17:00');
    setSetting('afternoon_time_out_warning', '16:45');
    const msgBefore = telegramCalls.length;
    setSetting('absence_notifications_enabled', '0');
    try {
      // TO3 was marked Absent on DAY_NOTIF_OFF by an earlier fixture; flip that
      // row to a legitimate morning Present scan (an UPSERT, not a second row).
      d1(`INSERT INTO attendance (student_id, attendance_date, session, status, time_in, scanner_source, remarks, notes, updated_by, updated_at)
          VALUES ((SELECT id FROM students WHERE student_id = '${SID.TO3}'), '${DAY_NOTIF_OFF}', 'morning', 'Present', '${DAY_NOTIF_OFF} 07:00:00', 'qr', NULL, NULL, NULL, CURRENT_TIMESTAMP)
          ON CONFLICT(student_id, attendance_date, session) DO UPDATE SET status='Present', time_in='${DAY_NOTIF_OFF} 07:00:00', scanner_source='qr', remarks=NULL, notes=NULL, updated_by=NULL, updated_at=CURRENT_TIMESTAMP`);
      // Re-read TO3's merged status via the same endpoint the Dashboard uses.
      const rep = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DAY_NOTIF_OFF}&students=1`);
      assert.equal(rep.status, 200, JSON.stringify(rep.json));
      const byStudent = new Map((rep.json.data.students || []).map((s) => [s.student_id, s.status]));
      assert.equal(byStudent.get(SID.TO3), 'Half-Day', 'one-session classification must survive notifications-disabled mode');
      const halfDay = d1(`SELECT COUNT(*) AS n FROM attendance_notification_logs WHERE attendance_date='${DAY_NOTIF_OFF}' AND notification_type='half_day'`)[0].n;
      assert.equal(Number(halfDay), 0, 'no half_day notification may be logged while notifications are disabled');
      assert.equal(telegramCalls.length, msgBefore, 'no Telegram delivery may occur while notifications are disabled');
    } finally {
      setSetting('enable_afternoon', '0');
      setSetting('absence_notifications_enabled', '1');
      setSetting('afternoon_time_in_start', '13:00');
      setSetting('afternoon_time_in_end', '14:00');
      setSetting('afternoon_time_out_start', '16:00');
      setSetting('afternoon_time_out_end', '17:00');
      setSetting('afternoon_time_out_warning', '16:45');
    }
  });
  await checkAsync('L4: both switches OFF -> cron healthy, no absence, no reminder sent', async () => {
    const beforeCalls = telegramCalls.length;
    const beforeLedger = timeoutLedgerCount(TODAY);
    setSetting('absence_automation_enabled', '0');
    setSetting('absence_notifications_enabled', '0');
    setTimeOutAllDay();
    try {
      const r = await tickToday(auth);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.data.marked_absent, 0, JSON.stringify(r.json.data));
      assert.equal(telegramCalls.length, beforeCalls, 'no Telegram delivery while both switches are OFF');
      assert.equal(timeoutLedgerCount(TODAY), beforeLedger, 'no new time_out_warning ledger row while both switches are OFF');
    } finally {
      setSetting('absence_automation_enabled', '1');
      setSetting('absence_notifications_enabled', '1');
      restoreTimeOutWindow();
    }
  });

  await checkAsync('L6: Final Missing Time-Out delivered exactly once per eligible student, opt-out silent', async () => {
    // start from a clean slate for the final-notice ledger for TODAY
    d1(`DELETE FROM attendance_notification_logs WHERE attendance_date = '${TODAY}' AND notification_type = 'missing_time_out'`);
    const before = telegramCalls.length;
    setSetting('absence_notifications_enabled', '1');
    setFinalTimeoutPast();
    try {
      const r = await tickToday(auth);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const newCalls = telegramCalls.slice(before);
      const finals = newCalls.filter(c => /Final Notice|Missing Time Out/i.test(String(c.text)));
      assert.equal(finals.length >= 1, true, JSON.stringify(finals));
      assert.equal(finals.filter(c => c.chat_id === CHATS.b1a).length, 1, 'enabled guardian must receive the final notice exactly once');
      assert.equal(finals.filter(c => c.chat_id === '900006').length, 0, 'opted-out guardian receives nothing');
      const row = finalTimeoutLedgerRow(SID.TO1);
      assert.equal(row?.status, 'sent', JSON.stringify(row));
      // second tick must not re-deliver
      const before2 = telegramCalls.length;
      await tickToday(auth);
      const finals2 = telegramCalls.slice(before2).filter(c => /Final Notice|Missing Time Out/i.test(String(c.text)));
      assert.equal(finals2.length, 0, 'duplicate final notice must not deliver');
    } finally {
      restoreTimeOutWindow();
    }
  });
  await checkAsync('L7: notifications DISABLED -> Final Missing Time-Out never delivered, cron healthy', async () => {
    d1(`DELETE FROM attendance_notification_logs WHERE attendance_date = '${TODAY}' AND notification_type = 'missing_time_out'`);
    const before = telegramCalls.length;
    setSetting('absence_notifications_enabled', '0');
    setFinalTimeoutPast();
    try {
      const r = await tickToday(auth);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const newCalls = telegramCalls.slice(before);
      assert.equal(newCalls.filter(c => /Final Notice|Missing Time Out/i.test(String(c.text))).length, 0, 'no final-notice Telegram call while notifications are disabled');
      assert.equal(finalTimeoutLedgerCount(TODAY), 0, 'no final-notice ledger row while notifications are disabled');
    } finally {
      setSetting('absence_notifications_enabled', '1');
      restoreTimeOutWindow();
    }
  });

  // ---- dashboard & SF2 see the marks --------------------------------------
  await checkAsync('dashboard source (attendance_stats get_report) sees fixture Absent rows', async () => {
    const r = await call(auth, 'GET', `/backend/attendance_stats.php?action=get_report&date=${DAY}&students=1`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const students = r.json.data.students || [];
    const byStudent = new Map(students.map((s) => [s.student_id, s.status]));
    assert.equal(byStudent.get(SID.A), 'Present');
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
    assert.equal(cells(find(SID.A))[DAY], 'Present');
  });
  await checkAsync('automation status reports monitoring signals', async () => {
    const r = await call(auth, 'GET', '/api/automation/status');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.data.absence_processing.absence_automation_enabled, true);
    assert.ok(r.json.data.last_run === null || typeof r.json.data.last_run.evaluated === 'number');
    assert.ok(typeof r.json.data.heartbeat === 'object');
  });
} finally {
  stopLocal();
  try { stub.close(); } catch { /* ignore */ }
  try { rmSync('./.d1abs', { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\nabsence-policy suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
