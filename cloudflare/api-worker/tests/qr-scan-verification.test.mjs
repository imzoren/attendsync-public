import test from 'node:test';
import assert from 'node:assert/strict';
import { attendanceScan, activeSession } from '../src/handlers/attendance.js';
import { sessionWindows, invalidateSchoolCalendarCache } from '../src/attendance.js';
import { manilaToday } from '../src/core.js';

function mockDb(handlers) {
  return {
    prepare(sql) {
      const stmt = {
        _sql: String(sql), _binds: [],
        bind(...binds) { this._binds = binds; return this; },
        async first() { for (const h of handlers) if (h.match.test(this._sql)) return typeof h.first === 'function' ? h.first(this._binds, this._sql) : (h.first ?? null); return null; },
        async all() { for (const h of handlers) if (h.match.test(this._sql)) { const r = typeof h.all === 'function' ? h.all(this._binds, this._sql) : (h.all ?? []); return { results: Array.isArray(r) ? r : (r?.results || []) }; } return { results: [] }; },
        async run() { for (const h of handlers) if (h.match.test(this._sql)) return typeof h.run === 'function' ? h.run(this._binds, this._sql) : (h.run ?? { success: true, meta: { changes: 1, last_row_id: 101 } }); return { success: true, meta: { changes: 1, last_row_id: 101 } }; },
      }; return stmt;
    },
    async batch(stmts) { return Promise.all(stmts.map(s => s.run())); },
  };
}

const SETTINGS = [
  { setting_key: 'time_in_start', setting_value: '06:00' },
  { setting_key: 'time_in_end', setting_value: '08:00' },
  { setting_key: 'late_threshold', setting_value: '07:30' }, // absolute HH:MM (valid)
  { setting_key: 'time_out_start', setting_value: '11:00' },
  { setting_key: 'time_out_end', setting_value: '12:30' },
  { setting_key: 'enable_afternoon', setting_value: '0' },
  { setting_key: 'timezone', setting_value: 'Asia/Manila' },
];
const STUDENT_307 = { id: 307, student_id: 'STU-2026-000133', first_name: 'Drew', middle_name: 'D', last_name: 'Diaz', grade: '7', section: 'A', status: 'Active', photo: null, qr_code: 'QR-2026-000133', school_id: 'ASNHS-2026-20133' };
const STUDENT_OTHER = { id: 177, student_id: 'STU-2026-000003', first_name: 'Morgan', middle_name: null, last_name: 'Garcia', grade: '9', section: 'C', status: 'Active', photo: null, qr_code: 'QR-2026-000003', school_id: 'ASNHS-2026-20003' };

function baseEnv(overrides = {}) {
  return { DB: null, APP_KV: null, TELEGRAM_BOT_TOKEN: null, ...overrides };
}
function jsonReq(body) { return new Request('https://x/backend/attendance_api.php', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
async function bodyOf(res) { return await (res.json ? res.json() : JSON.parse(await res.text())); }

function makeHandlers({ student = null, attendanceRow = null, schoolDay = true, insertedId = 101 } = {}) {
  const today = manilaToday();
  const dayType = schoolDay ? 'school_day' : 'holiday';
  // Include today and a range to be safe against caching/date lookups
  const calRows = [today, '2026-11-07', '2026-11-08', '2026-11-09'].filter((v,i,a)=>a.indexOf(v)===i).map(d => ({ calendar_date: d, day_type: d===today?dayType:(d==='2026-11-07'?dayType:'school_day'), notes: '' }));
  return [
    { match: /FROM settings/i, all: () => SETTINGS, first: null },
    { match: /FROM school_calendar/i, all: () => calRows, first: (b) => ({ calendar_date: b?.[0] || today, day_type: schoolDay ? 'school_day' : 'holiday' }) },
    { match: /FROM students\s+WHERE/i, first: () => student },
    { match: /FROM attendance a[\s\S]*WHERE a\.time_in IS NOT NULL/i, all: () => [] }, // checkMissingTimeOut sweep
    { match: /FROM attendance\s+WHERE student_id = \? AND attendance_date = \? AND session = \?/i, first: () => attendanceRow },
    { match: /SELECT id, time_in, time_out, status, remarks FROM attendance/i, first: () => attendanceRow },
    { match: /INSERT INTO attendance/i, run: () => ({ success: true, meta: { changes: attendanceRow ? 0 : 1, last_row_id: insertedId } }) },
    { match: /UPDATE attendance SET time_out/i, run: () => ({ success: true, meta: { changes: 1 } }) },
    { match: /UPDATE attendance SET remarks/i, run: () => ({ success: true, meta: { changes: 1 } }) },
    { match: /attendance_notification_logs|hasNotificationBeenLogged/i, first: () => null, all: () => [], run: () => ({ success: true, meta: { changes: 1, last_row_id: 1 } }) },
    { match: /student_guardians|FROM guardians/i, first: () => null, all: () => [] },
    { match: /scan_audit|INSERT INTO scan_audit/i, run: () => ({ success: true, meta: { changes: 1, last_row_id: 1 } }) },
    { match: /INSERT INTO/i, run: () => ({ success: true, meta: { changes: 1, last_row_id: 1 } }) },
    { match: /UPDATE/i, run: () => ({ success: true, meta: { changes: 1 } }) },
  ];
}

// NOTE: attendanceScan uses manilaNow() internally (real time). These tests validate
// structural behavior (resolution, scope, calendar gate, duplicate/already-recorded)
// and session math helpers. Time-window outcomes depend on current Manila time;
// we assert the response shape and that the handler does not trust frontend identity.

test('sessionWindows parses admin settings (morning enabled, afternoon disabled)', () => {
  const s = Object.fromEntries(SETTINGS.map(x => [x.setting_key, x.setting_value]));
  const w = sessionWindows(s);
  assert.equal(w.morning.enabled, true);
  assert.equal(w.morning.time_in_start, '06:00');
  assert.equal(w.morning.time_out_end, '12:30');
  assert.equal(w.afternoon.enabled, false);
  assert.equal(w.morning.late_threshold, '07:30');
});

test('activeSession respects configured windows', () => {
  const s = Object.fromEntries(SETTINGS.map(x => [x.setting_key, x.setting_value]));
  const at = (hh, mm) => hh*60+mm;
  assert.equal(activeSession(at(7,0), s).status, 'active'); // morning time-in open
  assert.equal(activeSession(at(7,0), s).session, 'morning');
  assert.equal(activeSession(at(5,30), s).status, 'inactive');
  assert.equal(activeSession(at(18,0), s).status, 'inactive'); // afternoon disabled
});

test('scan: unknown QR returns 404 student not found (resolved from D1, not frontend identity)', async () => {
  const env = baseEnv({ DB: mockDb(makeHandlers({ student: null, schoolDay: true })) });
  const res = await attendanceScan(env, { uid: 1, role: 'Administrator' }, { request: jsonReq({ student_id: 'NOPE-999', scanner_source: 'laptop' }) });
  const b = await bodyOf(res);
  assert.equal(res.status, 404);
  assert.equal(b.success, false);
  assert.match(String(b.message), /not found/i);
});

test('scan: inactive student rejected', async () => {
  const env = baseEnv({ DB: mockDb(makeHandlers({ student: { ...STUDENT_307, status: 'Inactive' }, schoolDay: true })) });
  const res = await attendanceScan(env, { uid: 1, role: 'Administrator' }, { request: jsonReq({ student_id: 'STU-2026-000133' }) });
  const b = await bodyOf(res);
  assert.equal(b.success, false);
  assert.match(String(b.message), /inactive/i);
});

test('scan: non-school day rejected (fail-closed calendar)', async () => {
  invalidateSchoolCalendarCache();
  const env = baseEnv({ DB: mockDb(makeHandlers({ student: STUDENT_307, schoolDay: false })) });
  const res = await attendanceScan(env, { uid: 1, role: 'Administrator' }, { request: jsonReq({ qr_code: 'QR-2026-000133' }) });
  const b = await bodyOf(res);
  assert.equal(b.success, false);
  assert.match(String(b.message), /not a school day/i);
  invalidateSchoolCalendarCache();
});

test('scan: teacher scope - own class allowed to reach attendance logic', async () => {
  const env = baseEnv({ DB: mockDb(makeHandlers({ student: STUDENT_307, schoolDay: true })) });
  const res = await attendanceScan(env, { uid: 2, role: 'Teacher', grade: '7', section: 'A' }, { request: jsonReq({ student_id: 'STU-2026-000133' }) });
  const b = await bodyOf(res);
  // Must NOT be scope rejection; outcome depends on current Manila time/session window
  assert.notEqual(b.error, 'STUDENT_NOT_IN_SCOPE');
  assert.ok(!/does not belong to your assigned section/i.test(String(b.message||'')));
});

test('scan: teacher scope - unauthorized class rejected server-side', async () => {
  const env = baseEnv({ DB: mockDb(makeHandlers({ student: STUDENT_OTHER, schoolDay: true })) });
  const res = await attendanceScan(env, { uid: 2, role: 'Teacher', grade: '7', section: 'A' }, { request: jsonReq({ student_id: 'STU-2026-000003' }) });
  const b = await bodyOf(res);
  assert.equal(b.success, false);
  assert.equal(b.error, 'STUDENT_NOT_IN_SCOPE');
  assert.equal(b.student_grade, '9');
  assert.equal(b.student_section, 'C');
});

test('scan: teacher without class assignment fails closed', async () => {
  const env = baseEnv({ DB: mockDb(makeHandlers({ student: STUDENT_307, schoolDay: true })) });
  const res = await attendanceScan(env, { uid: 2, role: 'Teacher', grade: '', section: '' }, { request: jsonReq({ student_id: 'STU-2026-000133' }) });
  assert.equal(res.status, 403);
});

test('scan: JSON QR payload is parsed and resolved from D1', async () => {
  const env = baseEnv({ DB: mockDb(makeHandlers({ student: STUDENT_307, schoolDay: true })) });
  const res = await attendanceScan(env, { uid: 1, role: 'Administrator' }, { request: jsonReq({ qr_code: JSON.stringify({ student_id: 'STU-2026-000133', type: 'attendance' }) }) });
  const b = await bodyOf(res);
  assert.notEqual(res.status, 404); // resolved
  assert.ok(b && typeof b === 'object');
});
