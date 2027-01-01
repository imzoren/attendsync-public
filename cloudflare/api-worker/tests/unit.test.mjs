/**
 * Pure-logic unit tests for the AttendSync Cloudflare API Worker.
 * No network, no D1.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  manilaNow, hhmmToMinutes, timingSafeEqual, parseCookies, validateStudentInput,
  createSession, readSession, convertBirthdate, validateSchoolIdFormat, validateNameFormat,
  normalizePhoneNumber, isValidPhone, normalizeEnrollmentType, csvCell, toCsv,
  addDays, isoDow, isValidDate, parseDate, fmtDate, revokeUserSessions,
} from '../index.js';
import { mergeDailyStatus, sessionWindows, detectCurrentSession, sessionFinalizedState, isDayFinalized } from '../src/attendance.js';
import { absenceMarkerKey, isAutomationConfigKey } from '../src/cache.js';
import { classifyMetrics, riskDefaults } from '../src/risk.js';
import { xlsxWrite, xlsxRead, parseCsv, zipCreate, zipRead, XLSX_STYLE } from '../src/xlsx.js';
import { toPendingEvent, markableSessions, timeOutStage } from '../src/handlers/integrations.js';
import { resolveSchoolConfig } from '../src/handlers/reports.js';
import { fmtTime, fmtDateLong } from '../src/notify.js';
import { TEMPLATES, replacePlaceholders, DEFAULT_SCHOOL_NAME,
  TEMPLATE_CATALOG, SUPPORTED_PLACEHOLDERS, TEMPLATE_MAX_LENGTH,
  validateTemplate, isTemplateSetting, escapeHtml } from '../src/templates.js';
import { resolveGuardianRegistrationToken } from '../src/guardian.js';
import { sign as signCore } from '../src/core.js';

// ---------------------------------------------------------------- core utils
test('hhmmToMinutes parses valid times', () => {
  assert.equal(hhmmToMinutes('06:00'), 360);
  assert.equal(hhmmToMinutes('23:59'), 1439);
  assert.equal(hhmmToMinutes('7:05'), 425);
});

test('hhmmToMinutes rejects junk', () => {
  for (const v of ['', null, undefined, 'abc', '25', '6:0', '12:60pm']) {
    assert.equal(hhmmToMinutes(v), null);
  }
});

test('manilaNow returns ISO date + HH:MM:SS and a minute count', () => {
  const n = manilaNow();
  assert.match(n.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(n.time, /^\d{2}:\d{2}:\d{2}$/);
  assert.ok(n.minutes >= 0 && n.minutes < 1440);
});

test('timingSafeEqual is correct for equal/unequal/length-mismatch', () => {
  assert.equal(timingSafeEqual('abc', 'abc'), true);
  assert.equal(timingSafeEqual('abc', 'abd'), false);
  assert.equal(timingSafeEqual('abc', 'abcd'), false);
  assert.equal(timingSafeEqual('', ''), true);
});

test('parseCookies handles multiple cookies and whitespace', () => {
  const c = parseCookies('a=1; b=2; as_session=xyz.abc; empty=');
  assert.equal(c.a, '1');
  assert.equal(c.b, '2');
  assert.equal(c.as_session, 'xyz.abc');
  assert.equal(c.empty, '');
  assert.deepEqual(parseCookies(''), {});
});

test('date helpers: parse/format/add/isoDow', () => {
  assert.equal(addDays('2026-09-01', 1), '2026-09-02');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(isoDow('2026-09-07'), 1); // Monday
  assert.equal(isoDow('2026-09-13'), 7); // Sunday
  assert.equal(isValidDate('2026-02-30'), false);
  assert.equal(isValidDate('2026-02-28'), true);
  assert.equal(fmtDate(parseDate('2026-10-17')), '2026-10-17');
});

// ---------------------------------------------------------------- validation
test('validateStudentInput flags missing required fields', () => {
  const errs = validateStudentInput({});
  assert.ok(errs.length >= 5);
  assert.ok(errs.some((e) => /School ID/.test(e)));
});

test('validateStudentInput rejects bad gender/grade', () => {
  const base = {
    school_id: 'ASNHS-2026-000009', first_name: 'A', last_name: 'B',
    gender: 'Alien', grade: '99', section: 'A',
    guardian_name: 'G', guardian_relationship: 'Mother', guardian_contact: '09171234567',
  };
  const errs = validateStudentInput(base);
  assert.ok(errs.some((e) => /gender/i.test(e)));
  assert.ok(errs.some((e) => /grade/i.test(e)));
});

test('validateStudentInput accepts a valid student', () => {
  assert.deepEqual(validateStudentInput({
    school_id: 'ASNHS-2026-000010', first_name: 'A', last_name: 'B',
    gender: 'Male', grade: '7', section: 'A',
    guardian_name: 'G', guardian_relationship: 'Mother', guardian_contact: '09171234567',
  }), []);
});

test('teacher-scoped validation does not require grade/section', () => {
  const errs = validateStudentInput({
    school_id: 'ASNHS-2026-000011', first_name: 'A', last_name: 'B',
    gender: 'Male', guardian_name: 'G', guardian_contact: '09171234567',
  }, { teacher: true });
  assert.deepEqual(errs, []);
});

test('validateSchoolIdFormat + name format', () => {
  assert.equal(validateSchoolIdFormat('ASNHS-2026-000123'), true);
  assert.equal(validateSchoolIdFormat('12345'), true);
  assert.equal(validateSchoolIdFormat('bad id!'), false);
  assert.equal(validateNameFormat("Juan Dela Cruz-O'Neil Jr."), true);
  assert.equal(validateNameFormat('Juan123'), false);
});

test('birthdate conversion handles the documented formats', () => {
  assert.equal(convertBirthdate('2009-05-14'), '2009-05-14');
  assert.equal(convertBirthdate('5/14/2009'), '2009-05-14');
  assert.equal(convertBirthdate('12/25/1990'), '1990-12-25');
  assert.equal(convertBirthdate('14/05/2009'), null); // not a valid date
  assert.equal(convertBirthdate(''), null);
  assert.equal(convertBirthdate('garbage'), null);
});

test('phone normalisation + validation', () => {
  assert.equal(normalizePhoneNumber('+63 917 123 4567'), '09171234567');
  assert.equal(normalizePhoneNumber('9171234567'), '09171234567');
  assert.equal(isValidPhone('09171234567'), true);
  assert.equal(isValidPhone('123'), false);
});

test('enrollment type normalisation', () => {
  assert.equal(normalizeEnrollmentType('Transfer In'), 'transfer');
  assert.equal(normalizeEnrollmentType('ti'), 'transfer');
  assert.equal(normalizeEnrollmentType('new'), 'new');
  assert.equal(normalizeEnrollmentType(''), 'new');
});

// ---------------------------------------------------------------- CSV safety
test('csvCell neutralises spreadsheet-formula injection', () => {
  assert.equal(csvCell('=SUM(A1:A9)'), "'=SUM(A1:A9)");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@x'), "'@x");
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('a"b'), '"a""b"');
});

test('toCsv produces CRLF rows with a trailing newline', () => {
  const out = toCsv([['a', 'b'], ['c', 'd']]);
  assert.equal(out, 'a,b\r\nc,d\r\n');
});

// ---------------------------------------------------------------- attendance
test('mergeDailyStatus: unfinalized day never invents Absent', () => {
  assert.equal(mergeDailyStatus(null, null, false), 'No Record');
  assert.equal(mergeDailyStatus('Present', null, false), 'Present');
  assert.equal(mergeDailyStatus(null, 'Late', false), 'Late');
  assert.equal(mergeDailyStatus('Excused', null, false), 'Excused');
});

test('mergeDailyStatus: finalized day applies the canonical rules', () => {
  // present in one session only => Half-Day
  assert.equal(mergeDailyStatus('Present', 'Absent', true), 'Half-Day');
  assert.equal(mergeDailyStatus('Absent', 'Late', true), 'Half-Day');
  // both present -> Present / Late
  assert.equal(mergeDailyStatus('Present', 'Present', true), 'Present');
  assert.equal(mergeDailyStatus('Late', 'Present', true), 'Late');
  assert.equal(mergeDailyStatus('Present', 'Late', true), 'Late');
  // both absent -> Absent ; excused dominates
  assert.equal(mergeDailyStatus('Absent', 'Absent', true), 'Absent');
  assert.equal(mergeDailyStatus('Excused', 'Absent', true), 'Excused');
  assert.equal(mergeDailyStatus('Absent', 'Excused', true), 'Excused');
  assert.equal(mergeDailyStatus('Excused', 'Excused', true), 'Excused');
});

// ------------------------------------------------- session-finalized visibility
// Regression (2026-12-16 incident): a morning Absent row recorded by the cron
// sweep was masked as 'No Record' on every merged surface until the 14:00
// afternoon cutoff, because mergeDailyStatus only knew whole-day finalization.
const SF_CFG = {
  enable_afternoon: '1', time_in_start: '05:00', time_in_end: '09:00', late_threshold: '07:40',
  afternoon_time_in_start: '12:00', afternoon_time_in_end: '14:00', afternoon_late_threshold: '12:45',
};
const atMin = (date, minutes) => ({ date, minutes, hour: Math.floor(minutes / 60), minute: minutes % 60, time: '' });

test('sessionFinalizedState: per-session cutoffs, day finalization stays distinct', () => {
  const D = '2026-12-16';
  assert.deepEqual(sessionFinalizedState(SF_CFG, D, atMin(D, 8 * 60 + 59)), { morning: false, afternoon: false });
  assert.deepEqual(sessionFinalizedState(SF_CFG, D, atMin(D, 9 * 60)), { morning: true, afternoon: false });
  assert.deepEqual(sessionFinalizedState(SF_CFG, D, atMin(D, 11 * 60)), { morning: true, afternoon: false });
  assert.deepEqual(sessionFinalizedState(SF_CFG, D, atMin(D, 13 * 60 + 59)), { morning: true, afternoon: false });
  assert.deepEqual(sessionFinalizedState(SF_CFG, D, atMin(D, 14 * 60)), { morning: true, afternoon: true });
  // Day-level rule unchanged: finalized only once BOTH enabled sessions closed.
  assert.equal(isDayFinalized(SF_CFG, D, atMin(D, 9 * 60)), false);
  assert.equal(isDayFinalized(SF_CFG, D, atMin(D, 14 * 60)), true);
  // Past date: both finalized. Future date: neither (no premature Absent).
  assert.deepEqual(sessionFinalizedState(SF_CFG, '2026-12-15', atMin(D, 9 * 60)), { morning: true, afternoon: true });
  assert.deepEqual(sessionFinalizedState(SF_CFG, '2026-12-17', atMin(D, 9 * 60)), { morning: false, afternoon: false });
  // Single-session school: disabled afternoon imposes no obligation.
  assert.deepEqual(sessionFinalizedState({ ...SF_CFG, enable_afternoon: '0' }, D, atMin(D, 10 * 60)), { morning: true, afternoon: true });
});

test('mergeDailyStatus: session-finalized Absent is visible pre-day-finalization', () => {
  const MF = { morning: true, afternoon: false }; // 09:00 <= now < 14:00
  // The incident case: morning Absent row, afternoon pending -> Absent (not Half-Day, not No Record).
  assert.equal(mergeDailyStatus('Absent', null, false, true, MF), 'Absent');
  // Before the morning cutoff: nothing premature.
  assert.equal(mergeDailyStatus('Absent', null, false, true, { morning: false, afternoon: false }), 'No Record');
  assert.equal(mergeDailyStatus(null, null, false, true, MF), 'No Record');
  // Legacy callers (no session flags) keep the exact previous behaviour.
  assert.equal(mergeDailyStatus('Absent', null, false), 'No Record');
  assert.equal(mergeDailyStatus('Absent', null, false, true), 'No Record');
  // Valid scans are never overwritten by an Absent status.
  assert.equal(mergeDailyStatus('Present', null, false, true, MF), 'Present');
  assert.equal(mergeDailyStatus('Late', null, false, true, MF), 'Late');
  assert.equal(mergeDailyStatus('Absent', 'Present', false, true, MF), 'Present');
  assert.equal(mergeDailyStatus('Absent', 'Late', false, true, MF), 'Late');
  // Session-finalized afternoon Absent surfaces symmetrically.
  assert.equal(mergeDailyStatus(null, 'Absent', false, true, { morning: false, afternoon: true }), 'Absent');
  assert.equal(mergeDailyStatus(null, 'Absent', false, true, { morning: false, afternoon: false }), 'No Record');
  // Full-day finalized rules unchanged (Half-Day conversions still apply then).
  assert.equal(mergeDailyStatus('Absent', 'Present', true, true, { morning: true, afternoon: true }), 'Half-Day');
  assert.equal(mergeDailyStatus('Present', 'Absent', true, true, { morning: true, afternoon: true }), 'Half-Day');
  assert.equal(mergeDailyStatus('Absent', 'Absent', true, true, { morning: true, afternoon: true }), 'Absent');
  // Single-session: morning-finalized Absent visible without afternoon.
  assert.equal(mergeDailyStatus('Absent', null, false, false, { morning: true, afternoon: true }), 'Absent');
  assert.equal(mergeDailyStatus('Absent', null, false, false, { morning: false, afternoon: true }), 'No Record');
});

// ------------------------------------------- automation marker versioning
// Regression (2026-12-16 stale-marker incident): the sweep marker must change
// when the roster or the automation-relevant schedule changes, and must NOT
// change for unrelated settings.
test('absenceMarkerKey embeds roster+config versions', () => {
  assert.equal(absenceMarkerKey('2026-12-16', 'afternoon', '3', '5'), 'absence:done:2026-12-16:afternoon:r3c5');
  assert.equal(absenceMarkerKey('2026-12-16', 'morning', undefined, undefined), 'absence:done:2026-12-16:morning:r0c0');
  // Roster bump (delete/re-register, late enrollment) re-opens the sweep.
  assert.notEqual(
    absenceMarkerKey('2026-12-16', 'afternoon', '3', '5'),
    absenceMarkerKey('2026-12-16', 'afternoon', '4', '5'),
  );
  // Config bump (cutoff extension) re-opens the sweep.
  assert.notEqual(
    absenceMarkerKey('2026-12-16', 'afternoon', '3', '5'),
    absenceMarkerKey('2026-12-16', 'afternoon', '3', '6'),
  );
  // Sessions/dates remain distinct.
  assert.notEqual(
    absenceMarkerKey('2026-12-16', 'morning', '3', '5'),
    absenceMarkerKey('2026-12-16', 'afternoon', '3', '5'),
  );
});

test('isAutomationConfigKey: schedule keys invalidate, unrelated settings do not', () => {
  for (const k of ['time_in_start', 'time_in_end', 'afternoon_time_in_start', 'afternoon_time_in_end', 'enable_afternoon', 'absence_automation_enabled', 'school_calendar_status']) {
    assert.equal(isAutomationConfigKey(k), true, k);
  }
  for (const k of ['school_name', 'school_year', 'late_threshold', 'afternoon_late_threshold', 'time_out_start', 'afternoon_time_out_end', 'absence_notifications_enabled', 'telegram_bot_token', '']) {
    assert.equal(isAutomationConfigKey(k), false, k);
  }
});

test('sessionWindows honours enable_afternoon', () => {
  const off = sessionWindows({ enable_afternoon: '0' });
  assert.equal(off.afternoon.enabled, false);
  const on = sessionWindows({ enable_afternoon: '1' });
  assert.equal(on.afternoon.enabled, true);
  assert.equal(off.morning.time_in_start, '07:00');
});

test('sessionWindows interprets numeric late_threshold as minutes of grace', () => {
  const w = sessionWindows({ time_in_start: '07:00', late_threshold: '15' });
  assert.equal(w.morning.late_threshold, '07:15');
});

test('sessionWindows keeps HH:MM late_threshold as absolute time', () => {
  const w = sessionWindows({ time_in_start: '07:00', late_threshold: '07:30' });
  assert.equal(w.morning.late_threshold, '07:30');
});

test('sessionWindows handles afternoon numeric late_threshold', () => {
  const w = sessionWindows({ afternoon_time_in_start: '13:00', afternoon_late_threshold: '10', enable_afternoon: '1' });
  assert.equal(w.afternoon.late_threshold, '13:10');
});

test('detectCurrentSession returns a known session name', () => {
  const s = detectCurrentSession({ enable_afternoon: '1' });
  assert.ok(['morning', 'afternoon'].includes(s));
});

// ---------------------------------------------------------------- risk
test('risk defaults match the canonical thresholds', () => {
  const d = riskDefaults();
  assert.equal(d.risk_low_attendance_rate_threshold, '95');
  assert.equal(d.risk_high_consecutive_absence_threshold, '5');
  assert.equal(d.risk_evaluation_lookback_days, '30');
});

test('classifyMetrics priority order: high abs > mod abs > total abs > lates > pct', () => {
  const s = riskDefaults();
  assert.equal(classifyMetrics(1, s, 99, 5, 0, 5).risk_level, 'HIGH');
  assert.equal(classifyMetrics(1, s, 99, 2, 0, 2).risk_level, 'MODERATE');
  assert.equal(classifyMetrics(1, s, 99, 0, 0, 3).risk_level, 'MODERATE');
  assert.equal(classifyMetrics(1, s, 99, 0, 3, 0).risk_level, 'MODERATE');
  assert.equal(classifyMetrics(1, s, 90, 0, 0, 0).risk_level, 'MODERATE');
  assert.equal(classifyMetrics(1, s, 99, 0, 0, 0).risk_level, 'LOW');
  const hi = classifyMetrics(1, s, 99, 5, 0, 5);
  assert.equal(hi.requires_intervention, true);
  assert.equal(hi.trigger_type, 'consecutive_absences');
});

// ---------------------------------------------------------------- CSV/XLSX IO
test('parseCsv handles quotes, embedded newlines and a BOM', () => {
  const rows = parseCsv('\uFEFFa,b\r\n"x,y",2\r\n"line1\nline2",3\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['x,y', '2'], ['line1\nline2', '3']]);
});

test('parseCsv drops fully blank rows', () => {
  assert.deepEqual(parseCsv('a,b\n\n,\n'), [['a', 'b']]);
});

test('zip create/read round-trips (STORE method, no DecompressionStream needed)', async () => {
  const zip = zipCreate([{ name: 'hello.txt', data: new TextEncoder().encode('world') }]);
  const files = await zipRead(zip);
  assert.equal(new TextDecoder().decode(files.get('hello.txt')), 'world');
});

test('xlsx write -> read round-trips strings and numbers', async () => {
  const bytes = xlsxWrite([{ name: 'Sheet1', rows: [['Name', 'Score'], ['Ana', 95], ['=BAD()', 'x']] }]);
  const sheets = await xlsxRead(bytes);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, 'Sheet1');
  assert.deepEqual(sheets[0].rows[0], ['Name', 'Score']);
  assert.equal(sheets[0].rows[1][1], '95');
  assert.equal(sheets[0].rows[2][0], '=BAD()');
});

test('xlsx write -> read round-trips multiple sheets', async () => {
  const bytes = xlsxWrite([{ name: 'SF2', rows: [['a']] }, { name: 'SF4', rows: [['b']] }]);
  const sheets = await xlsxRead(bytes);
  assert.deepEqual(sheets.map((s) => s.name), ['SF2', 'SF4']);
});

test('xlsx styled cells keep values and emit real styles + column widths', async () => {
  const rows = [
    [{ v: 'Name', s: XLSX_STYLE.HEADER }, { v: 'Oct 18', s: XLSX_STYLE.HEADER }],
    [{ v: 'Diaz, Drew', s: XLSX_STYLE.TEXT }, { v: '\u00BD', s: XLSX_STYLE.HALFDAY }],
    [{ v: 'MALE TOTAL', s: XLSX_STYLE.TOTALSFILL }, { v: 1, s: XLSX_STYLE.TOTALSFILL }],
  ];
  const bytes = xlsxWrite([{ name: 'SF2', rows, cols: [32, 4.5] }]);
  const sheets = await xlsxRead(bytes);
  // Values survive the style wrapper.
  assert.deepEqual(sheets[0].rows[0], ['Name', 'Oct 18']);
  assert.equal(sheets[0].rows[1][0], 'Diaz, Drew');
  assert.equal(sheets[0].rows[1][1], '\u00BD');
  assert.equal(sheets[0].rows[2][1], '1');

  const files = await zipRead(bytes);
  const sheetXml = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  const stylesXml = new TextDecoder().decode(files.get('xl/styles.xml'));
  // Column widths + style references are actually written.
  assert.match(sheetXml, /<cols><col min="1" max="1" width="32" customWidth="1"\/><col min="2" max="2" width="4.5" customWidth="1"\/><\/cols>/);
  assert.match(sheetXml, /s="1"/);
  assert.match(sheetXml, /s="4"/);
  assert.match(sheetXml, /s="10"/);
  // The registry is a real style sheet: multiple xfs, fills, borders.
  assert.match(stylesXml, /<cellXfs count="11">/);
  assert.match(stylesXml, /FFD9D9D9/); // half-day fill
  assert.match(stylesXml, /FFF2CC/);   // subtotal fill
  assert.match(stylesXml, /<border><left style="thin"/); // thin border
  assert.match(stylesXml, /applyFill="1"/);
});

test('xlsx plain scalar cells stay style-free (backward compatibility)', async () => {
  const bytes = xlsxWrite([{ name: 'S', rows: [['a', 1], ['b', 2]] }]);
  const files = await zipRead(bytes);
  const sheetXml = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
  assert.ok(!sheetXml.includes(' s='), 'no style attributes on plain cells');
  assert.ok(!sheetXml.includes('<cols>'), 'no cols element without widths');
  const sheets = await xlsxRead(bytes);
  assert.deepEqual(sheets[0].rows, [['a', '1'], ['b', '2']]);
});

// ---------------------------------------------------------------- telegram
test('toPendingEvent accepts a valid private /start <token>', () => {
  const ev = toPendingEvent({ update_id: 7, message: { chat: { id: 12345, type: 'private', first_name: 'Ana' }, text: '/start g-token-0001-abcdef' } });
  assert.equal(ev.token, 'g-token-0001-abcdef');
  assert.equal(ev.chat_id, '12345');
});

test('toPendingEvent is case-insensitive for /start', () => {
  const ev = toPendingEvent({ update_id: 8, message: { chat: { id: 99, type: 'private' }, text: '/Start g-token-0001-abcdef' } });
  assert.equal(ev.token, 'g-token-0001-abcdef');
});

test('toPendingEvent rejects group chats, bad tokens and non-start text', () => {
  assert.equal(toPendingEvent({ message: { chat: { id: 1, type: 'group' }, text: '/start g-token-0001' } }), null);
  assert.equal(toPendingEvent({ message: { chat: { id: 1, type: 'private' }, text: '/start short' } }), null);
  assert.equal(toPendingEvent({ message: { chat: { id: 1, type: 'private' }, text: 'hello' } }), null);
  assert.equal(toPendingEvent({}), null);
});

// ---------------------------------------------------------------- session
test('session sign/verify round-trips and rejects tampering', async () => {
  // Minimal revocation store: D1 answers "no markers" (authoritative), no KV.
  const cleanDb = { prepare: () => ({ run: async () => ({ meta: {} }), bind: () => ({ first: async () => null, run: async () => ({ meta: {} }) }) }) };
  const env = { SESSION_SECRET: 'unit-test-secret-key', DB: cleanDb };
  const user = { id: 42, role: 'Teacher', grade: '7', section: 'A' };
  const { cookie } = await createSession(env, user);
  const req = new Request('https://example.com/api/session', { headers: { Cookie: `as_session=${cookie}` } });
  const s = await readSession(env, req);
  assert.equal(s.uid, 42);
  assert.equal(s.role, 'Teacher');
  assert.ok(s.csrf && s.csrf.length > 10);

  const tampered = cookie.split('.')[0] + '.AAAA';
  const bad = await readSession(env, new Request('https://example.com/', { headers: { Cookie: `as_session=${tampered}` } }));
  assert.equal(bad, null);
});

test('session signed with a different key is rejected', async () => {
  const { cookie } = await createSession({ SESSION_SECRET: 'key-one' }, { id: 1, role: 'Guard' });
  const s = await readSession({ SESSION_SECRET: 'key-two' }, new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } }));
  assert.equal(s, null);
});

test('expired session is rejected', async () => {
  const env = { SESSION_SECRET: 'k' };
  const { cookie } = await createSession(env, { id: 1, role: 'Guard' });
  const body = cookie.split('.')[0];
  // Re-sign an already-expired payload with the same key.
  const { sign } = await import('../src/core.js');
  const enc = new TextEncoder();
  const payload = { uid: 1, role: 'Guard', csrf: 'x', exp: Math.floor(Date.now() / 1000) - 10 };
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const forged = `${b64}.${await sign(b64, env.SESSION_SECRET)}`;
  void body; void enc;
  const s = await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${forged}` } }));
  assert.equal(s, null);
});

test('logout revocation invalidates issued sessions but preserves legacy cookies', async () => {
  const store = new Map();
  const revTable = new Map(); // key -> { value, expires_at }
  const revStmt = (sql, args = []) => ({
    async run() {
      if (/CREATE TABLE/i.test(sql)) return { meta: {} };
      if (/INSERT INTO session_revocations/i.test(sql)) { revTable.set(args[0], { value: args[1], expires_at: args[2] }); return { meta: {} }; }
      return { meta: {} };
    },
    async first() {
      if (/FROM session_revocations/i.test(sql)) { const r = revTable.get(args[0]); return r ? { value: r.value, expires_at: r.expires_at } : null; }
      return null;
    },
  });
  const env = {
    SESSION_SECRET: 'revoke-test-key',
    DB: { prepare(sql) { const base = revStmt(sql, []); return { ...base, bind: (...a) => revStmt(sql, a) }; } },
    APP_KV: {
      async get(k) { return store.has(k) ? store.get(k) : null; },
      async put(k, v) { store.set(k, String(v)); },
      async delete(k) { store.delete(k); },
    },
  };
  const user = { id: 987654, role: 'Teacher', grade: '7', section: 'A' };
  const { cookie, payload } = await createSession(env, user);
  assert.ok(payload.iat && payload.jti, 'new sessions carry iat + jti');
  const req = () => new Request('https://x/', { headers: { Cookie: `as_session=${cookie}` } });
  assert.ok(await readSession(env, req()), 'session valid before logout');

  assert.equal(await revokeUserSessions(env, payload), true);
  assert.equal(await readSession(env, req()), null, 'session rejected after logout');

  // A cookie minted AFTER the logout marker remains usable. (A millisecond
  // tick keeps the test deterministic; real re-logins are far later.)
  await new Promise((r) => setTimeout(r, 5));
  const fresh = await createSession(env, user);
  assert.ok(await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${fresh.cookie}` } })));

  // Legacy cookies without iat must keep working (no forced sign-out on deploy).
  const { sign } = await import('../src/core.js');
  const legacy = { uid: 123, role: 'Guard', csrf: 'legacy', exp: Math.floor(Date.now() / 1000) + 60 };
  const b64 = Buffer.from(JSON.stringify(legacy)).toString('base64url');
  const legacyCookie = `${b64}.${await sign(b64, env.SESSION_SECRET)}`;
  const s = await readSession(env, new Request('https://x/', { headers: { Cookie: `as_session=${legacyCookie}` } }));
  assert.equal(s.uid, 123);
});

test('guardian registration tokens reject bad signatures, expiry, reuse and revocation', async () => {
  const secret = 'registration-unit-secret';
  const sig = await signCore('guardian-registration:1', secret);
  const token = `1.${sig}`;
  const validRow = {
    id: 1, student_id: 11, student_code: 'STU-2026-000011',
    first_name: 'Test', middle_name: null, last_name: 'Student',
    grade: '7', section: 'A', student_status: 'Active',
    expires_at: '2999-01-01 00:00:00', used_at: null, revoked_at: null,
  };
  const fakeDb = (row) => ({
    prepare() {
      return {
        bind() { return { async first() { return row; } }; },
      };
    },
  });

  const env = (row) => ({ SESSION_SECRET: secret, DB: fakeDb(row) });

  const okRes = await resolveGuardianRegistrationToken(env(validRow), token);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.token.student_code, 'STU-2026-000011');

  assert.equal((await resolveGuardianRegistrationToken(env(validRow), `1.${'A'.repeat(43)}`)).error, 'invalid');
  assert.equal((await resolveGuardianRegistrationToken(env(validRow), 'not-a-token')).error, 'invalid');
  assert.equal((await resolveGuardianRegistrationToken(env({ ...validRow, expires_at: '2000-01-01 00:00:00' }), token)).error, 'expired');
  assert.equal((await resolveGuardianRegistrationToken(env({ ...validRow, used_at: '2026-01-01 00:00:00' }), token)).error, 'used');
  assert.equal((await resolveGuardianRegistrationToken(env({ ...validRow, revoked_at: '2026-01-01 00:00:00' }), token)).error, 'revoked');
  assert.equal((await resolveGuardianRegistrationToken(env({ ...validRow, student_status: 'Inactive' }), token)).error, 'student_inactive');
});

// =====================================================================
test('fmtTime formats like PHP date("h:i A")', () => {
  assert.equal(fmtTime('07:05'), '07:05 AM');
  assert.equal(fmtTime('13:30'), '01:30 PM');
  assert.equal(fmtTime('00:07'), '12:07 AM');
  assert.equal(fmtTime('12:00'), '12:00 PM');
  assert.equal(fmtTime('07:05:33'), '07:05 AM');
  assert.equal(fmtTime('--:--'), '--:--');
  assert.equal(fmtTime(null), '--:--');
});

test('fmtDateLong formats like PHP date("F d, Y")', () => {
  assert.equal(fmtDateLong('2026-10-17'), 'October 17, 2026');
  assert.equal(fmtDateLong('2026-01-02'), 'January 02, 2026');
  assert.equal(fmtDateLong('nonsense'), 'nonsense');
});

test('markableSessions mirrors PHP shouldMarkAbsent()', () => {
  const win = sessionWindows({ enable_afternoon: '1' });
  // Before the morning window closes: nothing.
  assert.deepEqual(markableSessions(7 * 60, win), []);
  // Morning closed, afternoon not started yet: morning only.
  assert.deepEqual(markableSessions(8 * 60 + 30, win), ['morning']);
  // Between afternoon start (13:00) and end (14:00): neither (morning is
  // deliberately skipped after 13:00, exactly like the canonical PHP).
  assert.deepEqual(markableSessions(13 * 60 + 30, win), []);
  // After the afternoon window closes: afternoon only.
  assert.deepEqual(markableSessions(15 * 60, win), ['afternoon']);
  // Afternoon disabled: morning stays markable all day.
  const noAft = sessionWindows({ enable_afternoon: '0' });
  assert.deepEqual(markableSessions(15 * 60, noAft), ['morning']);
});

test('attendance cutoff follows the configured time_in_end (never a hardcoded default)', () => {
  // A school that closes Time-In at 07:30 must not mark absent before then,
  // and must mark exactly at the boundary.
  const early = sessionWindows({ enable_afternoon: '0', time_in_end: '07:30' });
  assert.deepEqual(markableSessions(7 * 60 + 29, early), [], 'before configured cutoff -> none');
  assert.deepEqual(markableSessions(7 * 60 + 30, early), ['morning'], 'at cutoff -> morning');

  // Change the setting: the same 08:00 wall clock must now be BEFORE the
  // cutoff (the built-in 08:00 default would have marked it).
  const late = sessionWindows({ enable_afternoon: '0', time_in_end: '09:15' });
  assert.deepEqual(markableSessions(8 * 60, late), [], 'old default time is still before the new cutoff');
  assert.deepEqual(markableSessions(9 * 60 + 14, late), []);
  assert.deepEqual(markableSessions(9 * 60 + 15, late), ['morning']);

  // Afternoon cutoff is likewise settings-driven.
  const aft = sessionWindows({ enable_afternoon: '1', time_in_end: '08:00', afternoon_time_in_end: '15:45' });
  assert.deepEqual(markableSessions(15 * 60 + 44, aft), []);
  assert.deepEqual(markableSessions(15 * 60 + 45, aft), ['afternoon']);
});

test('timeOutStage mirrors PHP getTimeOutStage()', () => {
  assert.equal(timeOutStage(11 * 60, '11:30', '11:45', '12:00'), 'none');
  assert.equal(timeOutStage(11 * 60 + 35, '11:30', '11:45', '12:00'), 'open');
  assert.equal(timeOutStage(11 * 60 + 50, '11:30', '11:45', '12:00'), 'warning');
  assert.equal(timeOutStage(12 * 60 + 5, '11:30', '11:45', '12:00'), 'alert');
});

test('replacePlaceholders substitutes only known keys (PHP str_replace parity)', () => {
  const out = replacePlaceholders('Hi {Name} in {Section} on {Date} {Unknown}', {
    name: 'Juan', section: 'A', date: 'October 17, 2026',
  });
  assert.equal(out, 'Hi Juan in A on October 17, 2026 {Unknown}');
});

// ------------------------------------------------- SF4 school config / principal
test('resolveSchoolConfig uses canonical principal precedence', () => {
  // principal_name wins over every alias (matches excel_data.php).
  assert.equal(resolveSchoolConfig({ principal_name: 'A', school_head_name: 'B', school_head: 'C', principal: 'D' }).principal, 'A');
  assert.equal(resolveSchoolConfig({ school_head_name: 'B', school_head: 'C', principal: 'D' }).principal, 'B');
  assert.equal(resolveSchoolConfig({ school_head: 'C', principal: 'D' }).principal, 'C');
  assert.equal(resolveSchoolConfig({ principal: 'D' }).principal, 'D');
  // Admin clearing the name must not fall back to a stale lower-priority alias.
  assert.equal(resolveSchoolConfig({ principal_name: '', school_head: 'C' }).principal, 'C');
  assert.equal(resolveSchoolConfig({}).principal, 'Not Assigned Yet');
  // Legacy hardcoded placeholder names are never shown as the principal.
  assert.equal(resolveSchoolConfig({ principal_name: 'Algerd Pogi' }).principal, 'Not Assigned Yet');
});

test('resolveSchoolConfig falls back to DepEd defaults but honours saved school info', () => {
  const d = resolveSchoolConfig({});
  assert.equal(d.school_name, 'Agusan del Sur National Science High School');
  assert.equal(d.school_id, '304704');
  assert.equal(d.region, 'CARAGA');
  const s = resolveSchoolConfig({ school_name: 'Test NHS', school_id: '123456', region: 'R', division: 'D' });
  assert.equal(s.school_name, 'Test NHS');
  assert.equal(s.school_id, '123456');
  assert.equal(s.region, 'R');
  assert.equal(s.division, 'D');
  assert.equal(s.district, ''); // empty override keeps the default
});

test('fallback Telegram templates exist for every notification type the cron sends', () => {
  for (const t of ['absent', 'half_day', 'time_out_warning', 'missing_time_out']) {
    assert.ok(TEMPLATES[t] && TEMPLATES[t].length > 20, `missing template ${t}`);
    assert.ok(TEMPLATES[t].includes('{Name}') || TEMPLATES[t].includes('{Student}'), `${t} lacks a name placeholder`);
  }
  assert.equal(DEFAULT_SCHOOL_NAME, 'Agusan del Sur National Science High School');
  const rendered = replacePlaceholders(TEMPLATES.absent, {
    name: 'Juan Cruz', lrn: 'STU-2026-000001', grade: '7', section: 'A',
    date: 'October 17, 2026', session: 'Morning',
  });
  assert.ok(rendered.includes('Juan Cruz') && rendered.includes('STU-2026-000001'));
  assert.ok(!/\{[A-Za-z]+\}/.test(rendered), `unrendered placeholder: ${rendered}`);
});

// ------------------------------------------------- templates (admin editable)
test('guardian linking template renders with no unrendered placeholders', () => {
  const rendered = replacePlaceholders(TEMPLATES.link, {
    guardian_name: 'Maria Santos', name: 'Maria Santos',
    students: 'Juan Santos, Jose Santos',
    school: 'Test School', date: 'October 17, 2026', time: '07:15 AM',
  });
  assert.ok(rendered.includes('Maria Santos'));
  assert.ok(rendered.includes('Juan Santos, Jose Santos'));
  assert.ok(rendered.includes('Test School'));
  assert.ok(!/\{[A-Za-z]+\}/.test(rendered), `unrendered placeholder: ${rendered}`);
});

test('replacePlaceholders renders the new guardian-facing keys', () => {
  assert.equal(replacePlaceholders('{GuardianName}|{Students}', { guardian_name: 'Ana', students: 'Ben, Carl' }), 'Ana|Ben, Carl');
  // Unknown keys still survive untouched, like PHP str_replace.
  assert.equal(replacePlaceholders('{Nope}', { guardian_name: 'Ana' }), '{Nope}');
});

test('template catalogue covers the admin-facing templates with real defaults', () => {
  const keys = TEMPLATE_CATALOG.map((t) => t.key);
  for (const key of ['telegram_link_message', 'telegram_time_in_message', 'telegram_late_message',
    'telegram_time_out_message', 'telegram_absent_message']) {
    assert.ok(keys.includes(key), `catalogue missing ${key}`);
  }
  for (const t of TEMPLATE_CATALOG) {
    assert.ok(TEMPLATES[t.type], `${t.type} has no built-in default`);
    assert.equal(t.default, undefined, 'defaults are resolved from TEMPLATES at request time');
    assert.ok(t.placeholders.length > 0, `${t.type} advertises no placeholders`);
    for (const p of t.placeholders) {
      assert.ok(SUPPORTED_PLACEHOLDERS.includes(p), `${t.type} advertises unknown placeholder ${p}`);
    }
    // Every placeholder the built-in default actually uses must be advertised.
    for (const m of (TEMPLATES[t.type].matchAll(/\{[A-Za-z_][A-Za-z0-9_]*\}/g))) {
      assert.ok(t.placeholders.includes(m[0]), `${t.type} default uses ${m[0]} but does not advertise it`);
    }
  }
});

test('isTemplateSetting recognises every editable message setting', () => {
  for (const key of ['telegram_link_message', 'telegram_time_in_message',
    'telegram_risk_high_consecutive_absence_message', 'telegram_half_day_message']) {
    assert.equal(isTemplateSetting(key), true, key);
  }
  for (const key of ['school_name', 'telegram_bot_username', 'telegram_message', '', null]) {
    assert.equal(isTemplateSetting(key), false, String(key));
  }
});

test('validateTemplate accepts deliverable templates', () => {
  assert.equal(validateTemplate(''), null);
  assert.equal(validateTemplate(TEMPLATES.time_in), null);
  assert.equal(validateTemplate(TEMPLATES.link), null);
  assert.equal(validateTemplate('Hi <b>{Name}</b>, welcome to {School}'), null);
  assert.equal(validateTemplate(SUPPORTED_PLACEHOLDERS.join(' ')), null);
});

test('validateTemplate refuses templates Telegram would reject', () => {
  assert.match(validateTemplate('Hello {FullName}'), /FullName/);
  assert.match(validateTemplate('Two {Name} and {SectionCode} here'), /SectionCode/);
  assert.match(validateTemplate('Hi <3 everyone'), /Telegram/);
  assert.match(validateTemplate('Grades <b>10</b> and <script>'), /Telegram/);
  assert.match(validateTemplate('x'.repeat(TEMPLATE_MAX_LENGTH + 1)), /maximum is 4096/);
  // The reported message must not itself contain the bad template body.
  const err = validateTemplate('secret-value {Bad}');
  assert.ok(!err.includes('secret-value'), 'validation errors must echo the supported list, not the template');
});

test('escapeHtml neutralises interpolated data before an HTML send', () => {
  assert.equal(escapeHtml('Cruz & Sons'), 'Cruz &amp; Sons');
  assert.equal(escapeHtml('a < b > c'), 'a &lt; b &gt; c');
  assert.equal(escapeHtml('Plain Name'), 'Plain Name');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
});
