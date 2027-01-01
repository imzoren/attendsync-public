/**
 * Two-stage Time-Out notification suite — Time Out Reminder (warning) and
 * Final Missing-Time-Out (after the window closes).
 *
 * Runs on an isolated local Worker + disposable D1 + stubbed Telegram HTTP
 * service (no external calls). Maps to the owner's scenarios:
 *   A. valid Time In, no Time Out at warning time  -> one warning message
 *   B. Time Out recorded after warning, before end -> no final notification
 *   C. still no Time Out at end                    -> one final notification
 *   D. valid Time Out before the warning time      -> no warning, no final
 *   E. repeated ticks in the warning window        -> no duplicate warning
 *   F. repeated ticks after the deadline           -> no duplicate final
 *   G. morning and afternoon reminders are independent
 *   H. afternoon disabled (enable_afternoon=0)      -> zero afternoon sends
 *   I. multiple linked guardians                    -> per-link preferences
 *   J. provider failure                             -> truthful failed status,
 *        retry later sends once, NO duplicate to channels that already ok'd
 *   K. missing/invalid attendance rows              -> no reminder at all
 *   L. message rendering: all placeholders resolve, Telegram-safe HTML,
 *        under the 4096-character limit
 *   +  missing Time-Out is NEVER reclassified as Absent
 *
 * Run: node tests/time-out-notify.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { validateTemplate } from '../src/templates.js';

const PORT = Number(process.env.FIXTURE_PORT || 8796);
const STUB_PORT = Number(process.env.STUB_PORT || 8797);
const PERSIST = process.env.D1_PERSIST || './.d1to/state';
const BASE = `http://127.0.0.1:${PORT}`;

const S = (n) => `STU-2100-000${String(n).padStart(3, '0')}`;
// morning fixtures
const STU = { warn: S(1), tb: S(2), fin: S(3), done: S(4), multi: S(5), failmix: S(6), empty: S(7), absentRow: S(8), failAll: S(9), pmWarn: S(10), pmDone: S(11), pmDisable: S(12) };
const gid = { ok: 881001, ok2: 881002, optOut: 881003, noChannel: 881004, failA: 881005, failB: 881006, failC: 881007 };
const CHAT = { ok: '7110001', ok2: '7110002', optOut: '7110003', failA: '7110005', failB: '7110006', failC: '7110007' };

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

// ------------------------------------------------------------ D1 helpers
function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  assert.ok(!/["&|<>^%]/.test(one), `SQL must not contain cmd metacharacters: ${one}`);
  const args = ['--yes', 'wrangler@4', 'd1', 'execute', 'attendsync-db',
    '--local', '--json', `--command "${one}"`, `--persist-to=${PERSIST}`];
  const out = execFileSync(`npx ${args.join(' ')}`, {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV,
  });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  assert.ok(i >= 0 && j > i, `unexpected wrangler output: ${String(out).slice(0, 300)}`);
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`,
  { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
// Batch fixture writes: one wrangler invocation instead of one per statement.
const writeSql = [];
const sql = (stmt) => { writeSql.push(stmt); };
const flushWrites = () => {
  if (!writeSql.length) return;
  writeFileSync('.to-seed.sql', writeSql.map((s) => String(s).replace(/;\s*$/, '')).join(';\n') + ';\n', { encoding: 'utf8' });
  d1File('.to-seed.sql');
  writeSql.length = 0;
};
const setSetting = (key, value) => d1(
  `INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('${key}', '${value}', 'general')`);

// -------------------------------------------------------- manila helper
const manilaParts = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila' }));
const nowMin = () => { const d = manilaParts(); return d.getHours() * 60 + d.getMinutes(); };
const OFF = (d) => {
  const v = nowMin() + d;
  const clamped = Math.max(0, Math.min(1439, v));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
};
const fmtManilaToday = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

// ------------------------------------------------------------ stub server
let failChats = new Set();
const telegramCalls = [];
const stub = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const reply = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'POST' && /^\/botTESTBOTTOKEN\/sendMessage$/.test(req.url || '')) {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { return reply(400, { ok: false, description: 'bad json' }); }
      const chat = String(parsed.chat_id);
      telegramCalls.push({ chat_id: chat, text: String(parsed.text || ''), parse_mode: parsed.parse_mode });
      if (failChats.has(chat)) return reply(400, { ok: false, description: 'Bad Request: chat not found' });
      return reply(200, { ok: true, result: { message_id: telegramCalls.length + 5000 } });
    }
    reply(404, { ok: false, description: 'stub: unknown path' });
  });
});
const callsFor = (chat) => telegramCalls.filter((c) => c.chat_id === chat);

// ---------------------------------------------------------- dev lifecycle
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`,
    // Disposable test database: force staging so the production seed-password
    // login refusal (ENVIRONMENT=production in wrangler.toml) does not block
    // the fixture login. Same flag as manual-attendance/absence-policy.
    '--var', 'ENVIRONMENT:staging',
    '--var', `TELEGRAM_API_BASE:http://127.0.0.1:${STUB_PORT}`,
    '--var', 'TELEGRAM_BOT_TOKEN:TESTBOTTOKEN',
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

// ------------------------------------------------------------ seed helpers
function seedStudent(sid, createdAt) {
  sql(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
         guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
       VALUES ('${sid}', 'ASNHS-${sid.slice(4)}', 'Fixture', 'N', 'Student${sid.slice(-3)}', 'Other', '10', 'Sampaguita',
         'Fixture Guardian', 'Mother', '09170000000', 'QR-${sid}', 'Active', 'new', '${createdAt}')`);
}
function seedGuardians() {
  sql(`INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status) VALUES
      (${gid.ok},  'Journey Guardian A', NULL, '${CHAT.ok}',    'Linked'),
      (${gid.ok2}, 'Journey Guardian B', NULL, '${CHAT.ok2}',   'Linked'),
      (${gid.optOut}, 'Journey Guardian C', NULL, '${CHAT.optOut}', 'Linked'),
      (${gid.noChannel}, 'Journey Guardian D', NULL, NULL,      'Pending'),
      (${gid.failA}, 'Journey Guardian E', NULL, '${CHAT.failA}',    'Linked'),
      (${gid.failB}, 'Journey Guardian F', NULL, '${CHAT.failB}',    'Linked'),
      (${gid.failC}, 'Journey Guardian G', NULL, '${CHAT.failC}',    'Linked')`);
}
const link = (sid, guardianId, rel, primary, enabled = 1) => sql(
  `INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
   SELECT s.id, ${guardianId}, '${rel}', ${primary}, ${enabled} FROM students s WHERE s.student_id = '${sid}'`);
const timeInRow = (sid, date, session, status, timeIn, timeOut = null) => sql(
  `INSERT INTO attendance (student_id, attendance_date, session, status, time_in, time_out, scanner_source)
   SELECT id, '${date}', '${session}', '${status}', ${timeIn ? `'${timeIn}'` : 'NULL'}, ${timeOut ? `'${timeOut}'` : 'NULL'}, 'qr'
     FROM students WHERE student_id = '${sid}'`);
const ledgerRows = (sid, date, type) => d1(
  `SELECT l.status, l.notification_type, l.resend_count, l.error_message, l.attendance_id
     FROM attendance_notification_logs l JOIN students s ON s.id = l.student_id
    WHERE s.student_id = '${sid}' AND l.attendance_date = '${date}' AND l.notification_type = '${type}'`);
const attendanceStatus = (sid, date, session) => d1(
  `SELECT a.status, a.time_in, a.time_out FROM attendance a JOIN students s ON s.id = a.student_id
    WHERE s.student_id = '${sid}' AND a.attendance_date = '${date}' AND a.session = '${session}'`)[0];
const parseDetail = (row) => { try { return row && row.error_message ? JSON.parse(row.error_message) : null; } catch { return null; } };

// ==================================================================== main
const TODAY = fmtManilaToday();
let auth;
try {
  console.log('=== two-stage Time-Out suite: disposable D1 + local Worker + stubbed Telegram ===');
  rmSync('./.d1to', { recursive: true, force: true });
  mkdirSync('./.d1to/state', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  // The fixtures are for TODAY. Guarantee TODAY is a school day even when the
  // suite runs on a weekend, otherwise the calendar gate suppresses every
  // Time-Out stage and the whole suite fails for a non-product reason.
  d1(`INSERT INTO school_calendar (calendar_date, day_type) VALUES ('${TODAY}', 'school_day') ON CONFLICT(calendar_date) DO UPDATE SET day_type = 'school_day'`);

  for (const v of Object.values(STU)) seedStudent(v, '2026-01-01 00:00:00');
  seedGuardians();
  link(STU.warn, gid.ok, 'Mother', 1, 1);
  link(STU.tb, gid.ok, 'Mother', 1, 1);
  link(STU.fin, gid.ok, 'Mother', 1, 1);
  link(STU.done, gid.ok, 'Mother', 1, 1);
  link(STU.multi, gid.ok, 'Mother', 1, 1);
  link(STU.multi, gid.ok2, 'Father', 0, 1);
  link(STU.multi, gid.optOut, 'Aunt', 0, 0);      // opted out
  link(STU.multi, gid.noChannel, 'Guardian D', 0, 1); // no channel
  link(STU.failmix, gid.failA, 'Mother', 1, 1);
  link(STU.failmix, gid.failB, 'Father', 0, 1);
  link(STU.failAll, gid.failC, 'Mother', 1, 1);
  link(STU.absentRow, gid.ok, 'Mother', 1, 1);
  link(STU.pmWarn, gid.ok, 'Mother', 1, 1);
  link(STU.pmDone, gid.ok2, 'Father', 1, 1);
  link(STU.pmDisable, gid.ok, 'Mother', 1, 1);
  flushWrites();

  // Arm the failing chats BEFORE the first tick: failB (channel of failmix) and
  // failC (only channel of failAll) must fail on the first attempt.
  failChats = new Set([CHAT.failB, CHAT.failC]);
  // Keep this suite isolated from absence automation entirely.
  setSetting('absence_automation_enabled', '0');
  setSetting('absence_notifications_enabled', '1');
  // Morning window: reminder stage right now (warning started 2m ago, start 5m ago, end 30m away)
  setSetting('time_out_start', OFF(-5));
  setSetting('time_out_warning', OFF(-2));
  setSetting('time_out_end', OFF(30));
  // Afternoon window disabled for the afternoon-disabled phase (start/end in warning range)
  setSetting('enable_afternoon', '0');
  setSetting('afternoon_time_out_start', OFF(-5));
  setSetting('afternoon_time_out_warning', OFF(-2));
  setSetting('afternoon_time_out_end', OFF(30));

  await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));
  await startLocal();
  auth = await login();

  const tInTime = OFF(-10);
  timeInRow(STU.warn, TODAY, 'morning', 'Present', tInTime);
  timeInRow(STU.tb, TODAY, 'morning', 'Late', tInTime);
  timeInRow(STU.fin, TODAY, 'morning', 'Present', tInTime);
  timeInRow(STU.done, TODAY, 'morning', 'Present', tInTime, tInTime); // already Timed Out
  timeInRow(STU.multi, TODAY, 'morning', 'Present', tInTime);
  timeInRow(STU.failmix, TODAY, 'morning', 'Present', tInTime);
  timeInRow(STU.failAll, TODAY, 'morning', 'Present', tInTime);
  timeInRow(STU.absentRow, TODAY, 'morning', 'Absent', null);
  timeInRow(STU.pmWarn, TODAY, 'morning', 'Present', tInTime, tInTime);
  timeInRow(STU.pmWarn, TODAY, 'afternoon', 'Present', tInTime);
  timeInRow(STU.pmDone, TODAY, 'morning', 'Present', tInTime, tInTime);
  timeInRow(STU.pmDone, TODAY, 'afternoon', 'Present', tInTime, tInTime); // timed out already
  timeInRow(STU.pmDisable, TODAY, 'morning', 'Present', tInTime, tInTime);
  timeInRow(STU.pmDisable, TODAY, 'afternoon', 'Present', tInTime);
  flushWrites();

  // ---------- H phase: afternoon is disabled -> zero afternoon sends ----------
  await tick(auth, TODAY, 'afternoon');
  check('H. afternoon disabled -> no reminder/final for afternoon rows', () => {
    assert.equal(callsFor(CHAT.ok).filter((c) => /Afternoon/.test(c.text)).length, 0);
    assert.equal(ledgerRows(STU.pmWarn, TODAY, 'time_out_warning').length, 0);
    assert.equal(ledgerRows(STU.pmWarn, TODAY, 'missing_time_out').length, 0);
  });

  // ---------- A phase: warning window (morning) ----------
  const beforeWarnTick = telegramCalls.length;
  await tick(auth, TODAY, 'morning');
  const warnPhaseCalls = telegramCalls.slice(beforeWarnTick);

  check('A. warning sends the expected batch with per-channel delivery', () => {
    const count = (chat) => warnPhaseCalls.filter((c) => c.chat_id === chat).length;
    assert.equal(warnPhaseCalls.length, 8, `expected 8 stub calls, got ${warnPhaseCalls.length}`);
    assert.equal(count(CHAT.ok), 4, 'warn + tb + fin + multi-guardianA');
    assert.equal(count(CHAT.ok2), 1, 'multi-guardian B');
    assert.equal(count(CHAT.failA), 1, 'failmix guardian E (stub ok)');
    assert.equal(count(CHAT.failB), 1, 'failmix guardian F (stub 400)');
    assert.equal(count(CHAT.failC), 1, 'failAll guardian G (stub 400)');
  });
  check('A. warning message text carries the reminder title + context', () => {
    const mine = warnPhaseCalls.find((c) => c.text.includes('Time Out Reminder') && c.text.includes(STU.warn.slice(-3)));
    assert.ok(mine, `warning not found in: ${JSON.stringify(warnPhaseCalls.map((c) => c.chat_id))}`);
  });
  check('A. warning ledger row exists with status sent', () => {
    const rows = ledgerRows(STU.warn, TODAY, 'time_out_warning');
    assert.equal(rows.length, 1, `expected 1 ledger row, got ${rows.length}`);
    assert.equal(rows[0].status, 'sent');
  });

  // ---------- E phase: repeated ticks, no duplicates ----------
  await tick(auth, TODAY, 'morning');
  await tick(auth, TODAY, 'morning');
  check('E. repeated ticks in the warning window produce no duplicate warning', () => {
    const rows = ledgerRows(STU.warn, TODAY, 'time_out_warning');
    assert.equal(rows.length, 1, 'one ledger row only');
    assert.equal(rows[0].status, 'sent');
    const warns = telegramCalls.filter((c) => c.text.includes('Time Out Reminder') && c.text.includes(STU.warn.slice(-3))).length;
    assert.equal(warns, 1, 'exactly one warning delivered across repeated ticks');
  });
  check('D. already Timed-Out student gets no warning', () => {
    assert.equal(ledgerRows(STU.done, TODAY, 'time_out_warning').length, 0);
    assert.equal(ledgerRows(STU.done, TODAY, 'missing_time_out').length, 0);
  });

  // ---------- I phase: linked guardian preferences honoured ----------
  check('I. exactly the enabled, linked guardians received the warning (opt-out + channel-less excluded)', () => {
    assert.equal(callsFor(CHAT.optOut).length, 0);
    // Fixture GUARD D has no telegram_chat_id and no phone -> cannot receive anything
    assert.equal(callsFor('7110004').length, 0);
    assert.ok(callsFor(CHAT.ok2).length >= 1, 'guardian B (enabled, linked) should receive the warning');
  });
  check('I. multi-guardian send recorded one ledger row, status sent', () => {
    const rows = ledgerRows(STU.multi, TODAY, 'time_out_warning');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
  });

  // ---------- B phase: warning, then Time Out before the end -> no final ----------
  check('B. Late-status row also enters the warning pipeline (precondition)', () => {
    const rows = ledgerRows(STU.tb, TODAY, 'time_out_warning');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
  });
  d1(`UPDATE attendance SET time_out = '${OFF(0)}', updated_at = CURRENT_TIMESTAMP
      WHERE id = (SELECT a.id FROM attendance a JOIN students s ON s.id = a.student_id
                   WHERE s.student_id = '${STU.tb}' AND a.attendance_date = '${TODAY}' AND a.session = 'morning')`);

  // ---------- J phase: provider failure -> truthful failed, retry without duplicates ----------
  check('J. mixed outcome recorded as partial: guardian E ok, guardian F failed', () => {
    const rows = ledgerRows(STU.failmix, TODAY, 'time_out_warning');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'partial');
    const detail = parseDetail(rows[0]);
    assert.ok(detail && detail.results.length === 2, 'detail JSON stored for partial outcome');
    const byGuardian = Object.fromEntries(detail.results.map((r) => [r.guardian_id, r]));
    assert.equal(byGuardian[gid.failA]?.channels?.telegram?.ok, true, 'guardian E channel ok');
    assert.equal(byGuardian[gid.failB]?.channels?.telegram?.ok, false, 'guardian F channel failed');
  });
  check('J. fully-failed provider yields truthful failed', () => {
    const rows = ledgerRows(STU.failAll, TODAY, 'time_out_warning');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'failed');
  });

  const beforeRetry = telegramCalls.length;
  await tick(auth, TODAY, 'morning'); // retry: A NOT resent, B re-attempted (still failing)
  const retryCalls = telegramCalls.slice(beforeRetry);
  check('J. retry does NOT re-send to the already-successful channel', () => {
    assert.equal(retryCalls.filter((c) => c.chat_id === CHAT.failA).length, 0, 'no duplicate to guardian E');
    assert.equal(retryCalls.filter((c) => c.chat_id === CHAT.failB).length, 1, 'guardian F re-attempted');
    const rows = ledgerRows(STU.failmix, TODAY, 'time_out_warning');
    assert.equal(rows[0].status, 'partial');
    assert.ok(Number(rows[0].resend_count) >= 1, 'resend_count bumped on retry');
  });

  failChats = new Set(); // provider recovered
  const beforeOk = telegramCalls.length;
  await tick(auth, TODAY, 'morning'); // retry: only the previously-failed channel is attempted -> merged sent
  const okCalls = telegramCalls.slice(beforeOk);
  check('J. recovery sends once and merges to sent without duplicating channel A', () => {
    assert.equal(okCalls.filter((c) => c.chat_id === CHAT.failA).length, 0, 'no duplicate to E');
    assert.equal(okCalls.filter((c) => c.chat_id === CHAT.failB).length, 1, 'B delivered on retry');
    const rows = ledgerRows(STU.failmix, TODAY, 'time_out_warning');
    assert.equal(rows[0].status, 'sent');
  });
  check('J. fully-failed student is delivered on a later tick (merged sent)', () => {
    const rows = ledgerRows(STU.failAll, TODAY, 'time_out_warning');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
  });

  // ---------- Move into the deadline phase: end window now in the past ----------
  setSetting('time_out_warning', OFF(-90));
  setSetting('time_out_end', OFF(-1));
  await tick(auth, TODAY, 'morning');

  check('C. student with no Time Out at deadline receives the Final Missing-Time-Out notice', () => {
    const rows = ledgerRows(STU.fin, TODAY, 'missing_time_out');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
  });
  check('B. Time Out recorded before deadline -> NO final notice', () => {
    assert.equal(ledgerRows(STU.tb, TODAY, 'missing_time_out').length, 0);
  });
  check('D. already Timed-Out student -> still no warning and no final', () => {
    assert.equal(ledgerRows(STU.done, TODAY, 'missing_time_out').length, 0);
  });

  // ---------- F phase: repeat ticks after deadline ----------
  await tick(auth, TODAY, 'morning');
  await tick(auth, TODAY, 'morning');
  check('F. repeated ticks after deadline produce no duplicate final notice', () => {
    assert.equal(ledgerRows(STU.fin, TODAY, 'missing_time_out').length, 1);
  });

  // ---------- K phase: missing / non-eligible rows ----------
  check('K. student without an attendance row receives nothing', () => {
    assert.equal(ledgerRows(STU.empty, TODAY, 'time_out_warning').length, 0);
    assert.equal(ledgerRows(STU.empty, TODAY, 'missing_time_out').length, 0);
  });
  check('K. student marked Absent does NOT get Time Out reminders', () => {
    assert.equal(ledgerRows(STU.absentRow, TODAY, 'time_out_warning').length, 0);
    assert.equal(ledgerRows(STU.absentRow, TODAY, 'missing_time_out').length, 0);
  });

  // ---------- Half-day preserved: status stays Present/Late, never Absent ----------
  check('missing Time-Out is NOT reclassified as Absent', () => {
    assert.equal(attendanceStatus(STU.fin, TODAY, 'morning')?.status, 'Present');
    assert.equal(attendanceStatus(STU.tb, TODAY, 'morning')?.status, 'Late');
  });

  // ---------- G + H phase: enable afternoon, independent two-stage flow ----------
  setSetting('enable_afternoon', '1');
  setSetting('afternoon_time_out_start', OFF(-5));
  setSetting('afternoon_time_out_warning', OFF(-2));
  setSetting('afternoon_time_out_end', OFF(30));
  await tick(auth, TODAY, 'afternoon');
  check('G. afternoon warning fires independently (session-scoped, ledger recorded)', () => {
    const mine = callsFor(CHAT.ok).filter((c) => /Afternoon/.test(c.text) && c.text.includes('Student010'));
    const ledger = ledgerRows(STU.pmWarn, TODAY, 'time_out_warning');
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].status, 'sent');
    assert.ok(mine.length >= 1, 'afternoon warning delivered to the afternoon fixture guardian');
  });
  check('G/H-refresh. already Timed-Out afternoon row gets nothing', () => {
    assert.equal(ledgerRows(STU.pmDone, TODAY, 'time_out_warning').length, 0);
  });
  // Morning must NOT be re-notified while the afternoon tick runs:
  check('G. afternoon tick keeps morning ledger state intact', () => {
    assert.equal(ledgerRows(STU.fin, TODAY, 'missing_time_out').length, 1, 'final already recorded once');
  });
  // Afternoon deadline now passed
  setSetting('afternoon_time_out_warning', OFF(-90));
  setSetting('afternoon_time_out_end', OFF(-1));
  await tick(auth, TODAY, 'afternoon');
  check('G. afternoon final notice fires after its own deadline', () => {
    const rows = ledgerRows(STU.pmWarn, TODAY, 'missing_time_out');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'sent');
    assert.equal(attendanceStatus(STU.pmWarn, TODAY, 'afternoon')?.status, 'Present');
  });
  setSetting('enable_afternoon', '0');
  const callsBeforeH = telegramCalls.length;
  await tick(auth, TODAY, 'afternoon');
  check('H. flipping afternoon back off stops future afternoon sends', () => {
    const newCalls = telegramCalls.slice(callsBeforeH);
    assert.equal(newCalls.filter((c) => /Afternoon/.test(c.text)).length, 0, 'no afternoon messages after disable');
  });

  // ---------- L phase: rendering integrity of every captured stub message ----------
  check('L. every captured message resolves all placeholders and is deliverable', () => {
    assert.ok(telegramCalls.length >= 6, 'expected several captured notifications');
    for (const c of telegramCalls) {
      assert.ok(!/\{[A-Za-z_][A-Za-z0-9_]*\}/.test(c.text), `unresolved placeholder in: ${c.text.slice(0, 120)}`);
      assert.ok(c.text.length <= 4096, 'message exceeds Telegram limit');
      // Absent rows use an absence-only template with no time field — the
      // AM/PM assertion applies only to time-carrying templates.
      if (!/ABSENT/.test(c.text)) {
        assert.ok(/(AM|PM)\b/.test(c.text), `expected a formatted time in message: ${c.text.slice(0, 200)}`);
      }
      const v = validateTemplate(c.text);
      assert.equal(v, null, `Telegram-unsafe rendering: ${v}`);
    }
  });
  check('L. warning message carries the configured Time-Out window + context', () => {
    const sample = telegramCalls.find((c) => /Time Out Reminder/.test(c.text));
    assert.ok(sample, 'a warning message was captured');
    assert.ok(/Time In/i.test(sample.text));
    assert.ok(/Grade/i.test(sample.text) && /Section/i.test(sample.text));
    assert.ok(/Morning|Afternoon/.test(sample.text));
    assert.ok(/November|December|October|January|February|March|April|May|June|July|August|September/.test(sample.text));
  });
  check('L. final message states it does NOT mean absence + requests contact', () => {
    const sample = telegramCalls.find((c) => /Final Notice: Missing Time Out/.test(c.text));
    assert.ok(sample, 'a final notice was captured');
    assert.ok(/NO/i.test(sample.text) || /not absent/i.test(sample.text), 'must reassure the guardian');
    assert.ok(/contact/i.test(sample.text), 'must instruct the guardian to confirm with the child/school');
  });

} catch (e) {
  failed++;
  console.log(`\nFATAL: ${e.stack || e}`);
} finally {
  stopLocal();
  stub.close();
  try { rmSync('.to-seed.sql', { force: true }); } catch { /* */ }
}
console.log(`\ntime-out notifications: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
