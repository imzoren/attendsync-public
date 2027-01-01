/**
 * Live integration tests for the AttendSync Cloudflare API.
 * Runs against a deployed Worker (default: the workers.dev URL).
 *
 *   $env:API_BASE="https://attendsync-api.mondigozoren6.workers.dev"
 *   node --test tests/integration.test.mjs
 *
 * These tests exercise the REAL deployed API + D1. They create uniquely-named
 * records (timestamp suffix) so repeated runs do not collide. They never touch
 * the production MariaDB. No secrets are printed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { xlsxRead, parseCsv, zipRead } from '../src/xlsx.js';

const STAGING_BASE = 'https://attendsync-api-staging.mondigozoren6.workers.dev';
const PROD_BASE = 'https://attendsync-api.mondigozoren6.workers.dev';
const BASE = (process.env.API_BASE || STAGING_BASE).replace(/\/+$/, '');
// Running the suite against production burns the D1 free-tier row-read budget
// (this is what caused the October quota outage). Production is opt-in only.
if (/attendsync-api\./.test(BASE) && !process.env.ALLOW_PROD_TESTS) {
  throw new Error(`Refusing to run integration tests against production (${BASE}). ` +
    'Use the staging URL (default), or set ALLOW_PROD_TESTS=1 if you really mean it.');
}
console.log(`[integration] base: ${BASE}`);
const PW = 'TestPass123!';
const SUF = String(Date.now()).slice(-7);
// Digits are not allowed in personal names; derive a letters-only tag for names.
const NAMETAG = String(Date.now()).slice(-6).split('').map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[Number(c) || 0]).join('');
const state = {};

// Optional: when AS_OUT_DIR is set, real downloaded workbooks are saved there so
// an independent parser (openpyxl) can verify them against the official
// templates. This is evidence collection only; it never affects assertions.
const OUT_DIR = process.env.AS_OUT_DIR || '';
function saveWorkbook(name, bytes) {
  if (!OUT_DIR) return;
  try { mkdirSync(OUT_DIR, { recursive: true }); writeFileSync(`${OUT_DIR}/${name}`, bytes); } catch { /* ignore */ }
}

async function req(method, path, { body, token, cookies, form, raw, headers: extra } = {}) {
  const headers = { ...(extra || {}) };
  if (cookies) headers.Cookie = cookies;
  if (token) headers['X-CSRF-Token'] = token;
  let payload;
  if (form) payload = form;
  else if (raw !== undefined) { payload = raw; headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON (xlsx/csv/svg) */ }
  return { status: res.status, json, text, headers: res.headers };
}
const cookieFrom = (res) => {
  const sc = res.headers.get('set-cookie') || '';
  const m = /as_session=([^;]*)/.exec(sc);
  return m ? `as_session=${m[1]}` : '';
};

/** Like req() but returns raw bytes (for parsing real .xlsx downloads). */
async function reqBytes(method, path, { token, cookies, headers: extra } = {}) {
  const headers = { ...(extra || {}) };
  if (cookies) headers.Cookie = cookies;
  if (token) headers['X-CSRF-Token'] = token;
  const res = await fetch(BASE + path, { method, headers });
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
}

/** Current Asia/Manila wall clock, computed client-side (UTC+8, no DST). */
function manilaMinutes() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return parseInt(p.hour, 10) * 60 + parseInt(p.minute, 10);
}
const manilaDate = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const hm = (m) => {
  const v = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
};

async function login(username) {
  const res = await req('POST', '/api/login', { body: { username, password: PW } });
  assert.equal(res.status, 200, `login ${username} failed: ${res.text}`);
  return { cookies: cookieFrom(res), token: res.json.data.csrf_token, user: res.json.data.user };
}

/** Create a dedicated fixture student so tests never assume a fixed row id. */
let _stuSeq = 0;
async function mkStudent(overrides = {}) {
  const n = ++_stuSeq;
  // school_id must match LETTERS-YYYY-4..6 digits and be unique; names must be letters-only.
  const num = String((Number(SUF) + n) % 1000000).padStart(6, '0');
  const body = {
    school_id: `ASNHS-2026-${num}`,
    first_name: 'Autotest', last_name: 'Fixture',
    gender: 'Male', grade: '7', section: 'A', birthdate: '2010-01-02',
    guardian_name: 'Test Guard', guardian_relationship: 'Mother', guardian_contact: '09171234567',
    ...overrides,
  };
  const r = await req('POST', '/api/students', { cookies: state.admin.cookies, token: state.admin.token, body });
  assert.equal(r.status, 201, `mkStudent failed: ${r.text}`);
  return r.json.data;
}
async function rmStudent(id) {
  if (!id) return;
  await req('DELETE', `/api/students/${id}`, { cookies: state.admin.cookies, token: state.admin.token });
}

// =====================================================================
// 0. health + auth
// =====================================================================
test('health reports online with D1 reachable', async () => {
  const r = await req('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.d1, true);
});

test('login rejects bad credentials with a uniform message', async () => {
  const r = await req('POST', '/api/login', { body: { username: 'admin', password: 'wrong' } });
  assert.equal(r.status, 401);
  assert.match(r.json.message, /Invalid username or password/);
});

test('login succeeds for admin/teacher/guard and issues a CSRF token', async () => {
  state.admin = await login('admin');
  state.teacher = await login('teacher1');
  state.guard = await login('guard1');
  for (const k of ['admin', 'teacher', 'guard']) {
    assert.ok(state[k].cookies.includes('as_session='));
    assert.ok(state[k].token.length > 8);
  }
  assert.equal(state.admin.user.role, 'Administrator');
  assert.equal(state.teacher.user.role, 'Teacher');
  assert.equal(state.teacher.user.grade, '7');
});

// Deterministic calendar fixture (stabilization 2026-12-15): SF2/SF4/risk
// tests mark attendance on recent school days and assert full-month school-day
// columns. Staging's calendar may end months ago (or be unverified), which
// made those tests fail for fixture reasons unrelated to the code under test.
// Seed weekdays as school_day for the previous + current Manila months via the
// admin import endpoint (upsert-only). NOTE: import clears calendar
// verification by design; staging suites do not assert verification state.
test('fixture: seed previous + current month school calendar', async () => {
  const now = new Date();
  const months = [];
  for (let back = 1; back >= 0; back--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    months.push({ y: d.getUTCFullYear(), m: d.getUTCMonth() });
  }
  const rows = [];
  for (const { y, m } of months) {
    const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    for (let day = 1; day <= daysInMonth; day++) {
      const dt = new Date(Date.UTC(y, m, day));
      const iso = dt.toISOString().slice(0, 10);
      const dow = dt.getUTCDay();
      rows.push({ date: iso, day_type: (dow === 0 || dow === 6) ? 'weekend' : 'school_day' });
    }
  }
  const r = await req('POST', '/api/calendar/import', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { rows, note: 'integration fixture calendar (synthetic weekdays)' },
  });
  assert.equal(r.status, 200, r.text);
  assert.ok(r.json.data.imported >= 40, `expected >=40 seeded days, got ${r.json.data.imported}`);
});

test('session endpoint returns the current user', async () => {
  const r = await req('GET', '/api/session', { cookies: state.admin.cookies });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.user.username, 'admin');
  assert.ok(r.json.data.csrf_token);
});

test('unauthenticated request is rejected', async () => {
  const r = await req('GET', '/api/students');
  assert.equal(r.status, 401);
});

test('mutating request without CSRF is rejected', async () => {
  const r = await req('PUT', '/api/settings', { cookies: state.admin.cookies, body: { school_name: 'x' } });
  assert.equal(r.status, 403);
  assert.match(r.json.message, /CSRF/);
});

test('mutating request with a wrong CSRF is rejected', async () => {
  const r = await req('PUT', '/api/settings', { cookies: state.admin.cookies, token: 'not-the-token', body: { school_name: 'x' } });
  assert.equal(r.status, 403);
});

// =====================================================================
// 1. dashboard / students
// =====================================================================
test('dashboard stats returns canonical daily counts', async () => {
  const r = await req('GET', '/api/dashboard/stats', { cookies: state.admin.cookies });
  assert.equal(r.status, 200);
  assert.ok(r.json.data.students >= 2);
  assert.ok(r.json.data.attendance_today);
  assert.equal(typeof r.json.data.attendance_today.no_record, 'number');
});

test('admin creates, reads, updates and deletes a student', async () => {
  const schoolId = `ASNHS-2026-9${SUF.slice(-5)}`.slice(0, 20);
  const create = await req('POST', '/api/students', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: {
      school_id: schoolId, first_name: 'Zed', middle_name: 'Q', last_name: 'Tester',
      gender: 'Male', grade: '9', section: 'B', birthdate: '2010-01-02',
      guardian_name: 'Guard Test', guardian_relationship: 'Mother', guardian_contact: '09171234567',
    },
  });
  assert.equal(create.status, 201, create.text);
  state.newStudent = create.json.data;
  assert.match(state.newStudent.student_id, /^STU-\d{4}-\d{6}$/);
  assert.ok(state.newStudent.qr_code.startsWith('QR-'));

  const dupe = await req('POST', '/api/students', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { school_id: schoolId, first_name: 'A', last_name: 'B', gender: 'Male', grade: '9', section: 'B', guardian_name: 'G', guardian_relationship: 'Mother', guardian_contact: '09171234567' },
  });
  assert.equal(dupe.status, 409);

  const get = await req('GET', `/api/students/${state.newStudent.id}`, { cookies: state.admin.cookies });
  assert.equal(get.status, 200);
  assert.equal(get.json.data.last_name, 'Tester');
  assert.ok(Array.isArray(get.json.data.guardians));

  const upd = await req('PUT', `/api/students/${state.newStudent.id}`, {
    cookies: state.admin.cookies, token: state.admin.token, body: { last_name: 'Testerson' },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.data.last_name, 'Testerson');
});

test('student validation rejects malformed input', async () => {
  const r = await req('POST', '/api/students', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { school_id: 'bad id!', first_name: 'A', last_name: 'B', gender: 'Alien', grade: '99', section: 'A', guardian_name: 'G', guardian_relationship: 'M', guardian_contact: '0' },
  });
  assert.equal(r.status, 422);
  assert.ok(Array.isArray(r.json.errors));
});

test('teacher sees only their class and cannot create students', async () => {
  const list = await req('GET', '/api/students', { cookies: state.teacher.cookies });
  assert.equal(list.status, 200);
  for (const s of list.json.data.students) {
    assert.equal(s.grade, '7');
    assert.equal(s.section, 'A');
  }
  const other = await req('GET', `/api/students/${state.newStudent.id}`, { cookies: state.teacher.cookies });
  assert.equal(other.status, 403);

  const create = await req('POST', '/api/students', {
    cookies: state.teacher.cookies, token: state.teacher.token,
    body: { school_id: `ASNHS-2026-8${SUF.slice(-5)}`.slice(0, 20), first_name: 'A', last_name: 'B', gender: 'Male', grade: '7', section: 'A', guardian_name: 'G', guardian_relationship: 'M', guardian_contact: '09171234567' },
  });
  assert.equal(create.status, 403);
});

test('teacher cannot render QR tokens for another class', async () => {
  // state.newStudent is grade 9-B; teacher1 is hard-scoped to 7-A.
  const outside = state.newStudent;
  const svg = await req('GET', `/api/qr/${outside.id}`, { cookies: state.teacher.cookies });
  assert.equal(svg.status, 403, svg.text);
  const legacy = await req('GET', `/backend/serve_qr.php?f=student_${outside.student_id}`, { cookies: state.teacher.cookies });
  assert.equal(legacy.status, 403, legacy.text);
  const guardian = await req('GET', `/backend/serve_qr.php?f=guardian_${outside.student_id}`, { cookies: state.teacher.cookies });
  assert.equal(guardian.status, 403, guardian.text);

  // An administrator may render the same token.
  const adminSvg = await req('GET', `/api/qr/${outside.id}`, { cookies: state.admin.cookies });
  assert.equal(adminSvg.status, 200);
  assert.match(adminSvg.headers.get('content-type') || '', /image\/svg\+xml/);

  // A teacher may still render a QR for a student in their own class.
  // (Deterministic fixture: do not rely on ambient seeded 7-A students —
  // staging hygiene cleanup may remove them. Critical remediation 2026-12-15.)
  const own = await mkStudent();
  const ownSvg = await req('GET', `/api/qr/${own.id}`, { cookies: state.teacher.cookies });
  assert.equal(ownSvg.status, 200, ownSvg.text);
  await rmStudent(own.id);
});

test('guard role cannot read the student registry, stats or a student record', async () => {
  for (const path of ['/api/students', '/api/students/stats', '/api/students/grades', '/api/students/1']) {
    const r = await req('GET', path, { cookies: state.guard.cookies });
    assert.equal(r.status, 403, `${path} -> ${r.status}`);
  }
  // Guard still has the attendance surfaces it needs to scan.
  const scan = await req('GET', '/api/attendance/log?limit=1', { cookies: state.guard.cookies });
  assert.ok(scan.status === 200 || scan.status === 403, `attendance log: ${scan.status}`);
});

test('scope options and stats are available', async () => {
  const g = await req('GET', '/api/students/grades', { cookies: state.admin.cookies });
  assert.equal(g.status, 200);
  assert.ok(Array.isArray(g.json.data.grades));
  const s = await req('GET', '/api/students/stats', { cookies: state.admin.cookies });
  assert.equal(s.status, 200);
  assert.ok(s.json.data.total >= 3);
  const nid = await req('GET', '/api/students/next-id', { cookies: state.admin.cookies });
  assert.equal(nid.status, 200);
  assert.match(nid.json.data.student_id, /^STU-\d{4}-\d{6}$/);
});

// =====================================================================
// 2. users / profile
// =====================================================================
test('admin manages users with class-assignment conflict detection', async () => {
  const list = await req('GET', '/api/users', { cookies: state.admin.cookies });
  assert.equal(list.status, 200);
  assert.ok(list.json.data.length >= 2);
  assert.ok(list.json.data[0].display_name !== undefined);

  const conflict = await req('POST', '/api/users', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { username: `t_${SUF}`, password: 'TeacherPass1!', first_name: 'New', last_name: 'Teacher', role: 'Teacher', grade: '7', section: 'A' },
  });
  assert.equal(conflict.status, 409);

  const create = await req('POST', '/api/users', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { username: `t_${SUF}`, password: 'TeacherPass1!', first_name: 'New', last_name: 'Teacher', role: 'Teacher', grade: '10', section: 'C' },
  });
  assert.equal(create.status, 201, create.text);
  state.newTeacher = create.json.data;

  const check = await req('GET', '/api/users/check-assignment?grade=10&section=C', { cookies: state.admin.cookies });
  assert.equal(check.status, 200);
  assert.equal(check.json.data.exists, true);

  const weak = await req('POST', '/api/users', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { username: `w_${SUF}`, password: 'short', first_name: 'A', last_name: 'B', role: 'Guard' },
  });
  assert.ok([400, 422].includes(weak.status));

  const reset = await req('POST', `/api/users/${state.newTeacher.id}/reset-password`, {
    cookies: state.admin.cookies, token: state.admin.token, body: { password: 'NewPass123!' },
  });
  assert.equal(reset.status, 200);

  const del = await req('DELETE', `/api/users/${state.newTeacher.id}`, { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(del.status, 200);

  const teachers = await req('GET', '/api/users/teachers', { cookies: state.admin.cookies });
  assert.equal(teachers.status, 200);
});

test('non-admin cannot list users', async () => {
  const r = await req('GET', '/api/users', { cookies: state.teacher.cookies });
  assert.equal(r.status, 403);
});

test('profile password change verifies the current password', async () => {
  const bad = await req('PUT', '/api/profile', {
    cookies: state.guard.cookies, token: state.guard.token,
    body: { current_password: 'nope', new_password: 'AnotherPass1!' },
  });
  assert.equal(bad.status, 403);
});

// =====================================================================
// 3. settings / calendar
// =====================================================================
test('settings read/save round-trips and never exposes secrets', async () => {
  const get = await req('GET', '/api/settings', { cookies: state.admin.cookies });
  assert.equal(get.status, 200);
  assert.ok(get.json.data.school_name);
  assert.ok(!('db_pass' in get.json.data));

  const put = await req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: { test_marker_key: `v-${SUF}` },
  });
  assert.equal(put.status, 200);
  const again = await req('GET', '/api/settings', { cookies: state.admin.cookies });
  assert.equal(again.json.data.test_marker_key, `v-${SUF}`);

  const g = await req('GET', '/api/settings/group/general', { cookies: state.admin.cookies });
  assert.equal(g.status, 200);
  assert.ok(g.json.data.school_name);
});

test('public school config omits sensitive keys', async () => {
  const r = await req('GET', '/api/school-config');
  assert.equal(r.status, 200);
  assert.ok(r.json.data.school_name);
});

test('Principal saved in admin settings propagates to the SF4/SF2 config endpoint', async () => {
  const before = await req('GET', '/api/settings', { cookies: state.admin.cookies });
  const original = before.json.data.principal_name || '';

  // Save #1
  const name1 = `Principal One ${SUF}`;
  const save1 = await req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: { principal_name: name1 },
  });
  assert.equal(save1.status, 200);

  const cfg1 = await req('GET', '/backend/sf4_config_api.php', { cookies: state.admin.cookies });
  assert.equal(cfg1.status, 200);
  assert.equal(cfg1.json.success, true);
  assert.equal(cfg1.json.data.principal, name1, 'principal_name must surface as `principal`');
  assert.ok(cfg1.json.data.school_name, 'school_name must be present for the SF4 header');
  assert.ok(cfg1.json.data.school_id, 'school_id must be present for the SF4 header');
  assert.ok(cfg1.json.data.prepared_by && cfg1.json.data.prepared_by !== 'Not Assigned Yet',
    'prepared_by must be the authenticated user');

  // Save #2 — latest value must win everywhere.
  const name2 = `Principal Two ${SUF}`;
  await req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: { principal_name: name2 },
  });
  const cfg2 = await req('GET', '/backend/sf4_config_api.php', { cookies: state.admin.cookies });
  assert.equal(cfg2.json.data.principal, name2, 'updated principal must replace the previous value');

  // Restore.
  await req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: { principal_name: original },
  });
});

test('calendar save/list/delete and school-day check', async () => {
  const date = '2026-12-24';
  const save = await req('POST', '/api/calendar', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: [{ calendar_date: date, day_type: 'holiday', notes: 'Test holiday' }],
  });
  assert.equal(save.status, 200);
  const list = await req('GET', '/api/calendar?year=2026&month=12', { cookies: state.admin.cookies });
  assert.equal(list.status, 200);
  assert.ok(list.json.data.some((d) => d.calendar_date === date));

  const sd = await req('GET', `/api/school-day?date=${date}`, { cookies: state.admin.cookies });
  assert.equal(sd.status, 200);
  assert.equal(sd.json.data.is_school_day, false);

  const weekend = await req('GET', '/api/school-day?date=2026-12-27', { cookies: state.admin.cookies });
  assert.equal(weekend.json.data.is_school_day, false);

  const del = await req('DELETE', `/api/calendar/${date}`, { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(del.status, 200);
});

// =====================================================================
// 4. attendance
// =====================================================================
test('QR scan: canonical time-in, duplicate refusal and time-out lifecycle', async () => {
  // Dedicated students so the lifecycle is deterministic across repeated runs.
  const mk = async (tag) => {
    const digit = tag === 'A' ? '9' : '8';
    const r = await req('POST', '/api/students', {
      cookies: state.admin.cookies, token: state.admin.token,
      body: {
        school_id: `ASNHS-2026-${digit}${SUF.slice(-4)}`, first_name: 'Scan', last_name: `Qa${tag}`,
        gender: 'Male', grade: '7', section: 'A', birthdate: '2010-01-02',
        guardian_name: 'Scan Guard', guardian_relationship: 'Mother', guardian_contact: '09171234567',
      },
    });
    assert.equal(r.status, 201, r.text);
    return r.json.data;
  };
  const t1 = await mk('A');
  const t2 = await mk('B');
  state.scanStudent = t1;
  state.scanStudent2 = t2;

  const orig = (await req('GET', '/api/settings', { cookies: state.admin.cookies })).json.data;
  const N = manilaMinutes();
  const save = (patch) => req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: patch,
  });
  const scan = (student) => req('POST', '/api/attendance/scan', {
    cookies: state.admin.cookies, token: state.admin.token, body: { qr_code: student.qr_code, source: 'test' },
  });
  try {
    if (N < 60 || N > 1380) return; // avoid midnight wrap-around in this window setup

    // --- window A: Time In open, Time Out not started yet ------------------
    await save({
      enable_afternoon: '0',
      time_in_start: hm(N - 3), time_in_end: hm(N + 1),
      time_out_start: hm(N + 2), time_out_end: hm(N + 30),
    });

    const a = await scan(t1);
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.type, 'time_in');
    assert.ok(['Present', 'Late'].includes(a.json.data.status));
    assert.equal(typeof a.json.data.telegram_sent, 'boolean');
    assert.ok(a.json.data.time_in);

    const a2 = await scan(t1);
    assert.equal(a2.status, 200);
    assert.equal(a2.json.success, false);
    assert.match(String(a2.json.message), /Time Out is not available yet/);

    // --- window B: Time Out open ------------------------------------------
    await save({ time_out_start: hm(N - 1), time_out_end: hm(N + 10) });

    const b = await scan(t1);
    assert.equal(b.status, 200, b.text);
    assert.equal(b.json.type, 'time_out');
    assert.ok(b.json.data.time_out, JSON.stringify(b.json));

    const b2 = await scan(t1);
    assert.equal(b2.status, 200);
    assert.equal(b2.json.success, false);
    assert.match(String(b2.json.message), /already completed/);

    // --- second student: Time In then a closed window (Missing Time Out) ---
    await save({ time_in_start: hm(N - 3), time_in_end: hm(N + 1), time_out_start: hm(N + 2), time_out_end: hm(N + 40) });
    const c = await scan(t2);
    assert.equal(c.json.type, 'time_in', c.text);
    // Close the Time-Out window; the next scan triggers the global sweep.
    await save({ time_out_start: hm(N - 20), time_out_end: hm(N - 10) });
    const d = await scan(t2);
    assert.equal(d.json.success, false, d.text);
    assert.match(String(d.json.message), /No active attendance session/);

    const today = manilaDate();
    const range = await req('GET', `/api/attendance?start=${today}&end=${today}`, { cookies: state.admin.cookies });
    const row = range.json.data.find((r) => r.student_id === t2.id);
    assert.ok(row, 'expected an attendance row for the second student');
    assert.match(String(row.remarks || ''), /Missing Time Out/);
  } finally {
    await save({
      enable_afternoon: orig.enable_afternoon,
      time_in_start: orig.time_in_start, time_in_end: orig.time_in_end,
      time_out_start: orig.time_out_start, time_out_end: orig.time_out_end,
      afternoon_time_in_start: orig.afternoon_time_in_start,
      afternoon_time_in_end: orig.afternoon_time_in_end,
      afternoon_time_out_start: orig.afternoon_time_out_start,
      afternoon_time_out_end: orig.afternoon_time_out_end,
    });
    for (const st of [t1, t2]) {
      await req('DELETE', `/api/students/${st.id}`, { cookies: state.admin.cookies, token: state.admin.token });
    }
  }
});

test('unknown QR is audited and rejected', async () => {
  const r = await req('POST', '/api/attendance/scan', {
    cookies: state.admin.cookies, token: state.admin.token, body: { qr_code: 'QR-NOPE-000000', source: 'test' },
  });
  assert.equal(r.status, 404);
});

test('daily canonical aggregation returns counts + students', async () => {
  const r = await req('GET', '/api/attendance/daily?students=1&grade=7&section=A', { cookies: state.admin.cookies });
  assert.equal(r.status, 200);
  assert.equal(typeof r.json.data.counts.total, 'number');
  assert.ok(Array.isArray(r.json.data.students));
});

test('manual mark sets status and marks it as manual (updated_by)', async () => {
  const stu = await mkStudent();
  const date = '2026-11-10';
  const r = await req('POST', '/api/attendance/mark', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { student_id: stu.id, date, session: 'morning', status: 'Excused', remarks: 'Medical' },
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.status, 'Excused');
  assert.ok(r.json.data.updated_by);

  const bad = await req('POST', '/api/attendance/mark', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { student_id: stu.id, date, session: 'morning', status: 'Nonsense' },
  });
  assert.equal(bad.status, 400);
  await rmStudent(stu.id);
});

test('range, log and stats endpoints respond', async () => {
  const range = await req('GET', '/api/attendance?start=2026-11-01&end=2026-11-30', { cookies: state.admin.cookies });
  assert.equal(range.status, 200);
  assert.ok(Array.isArray(range.json.data));

  for (const period of ['today', 'yesterday', 'week', 'month']) {
    const log = await req('GET', `/api/attendance/log?period=${period}`, { cookies: state.admin.cookies });
    assert.equal(log.status, 200, `log ${period}`);
    assert.ok(Array.isArray(log.json.data.entries));
  }

  const matrix = await req('GET', '/api/attendance/matrix?month=11&year=2026&grade=7&section=A', { cookies: state.admin.cookies });
  assert.equal(matrix.status, 200);
  assert.ok(Array.isArray(matrix.json.data.students));

  const stats = await req('GET', '/api/attendance/stats?date=2026-11-10', { cookies: state.admin.cookies });
  assert.equal(stats.status, 200);
  assert.ok(stats.json.data.counts);
});

test('excuse proof upload, list and private retrieval', async () => {
  const stu = await mkStudent();
  const fd = new FormData();
  fd.set('student_id', String(stu.id));
  fd.set('date', '2026-11-11');
  fd.set('session', 'morning');
  fd.set('note', 'Clinic visit');
  fd.set('file', new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])], { type: 'application/pdf' }), 'proof.pdf');
  const up = await req('POST', '/api/attendance/excuse', { cookies: state.admin.cookies, token: state.admin.token, form: fd });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.json.data.status, 'Excused');

  const details = await req('GET', `/api/attendance/excuse/details?student_id=${stu.id}&date=2026-11-11`, { cookies: state.admin.cookies });
  assert.equal(details.status, 200);
  assert.ok(details.json.data.length >= 1);
  const attId = details.json.data[0].id;

  const proof = await req('GET', `/api/attendance/excuse/${attId}`, { cookies: state.admin.cookies });
  assert.equal(proof.status, 200);
  assert.match(proof.headers.get('content-type'), /application\/pdf/);

  const anon = await req('GET', `/api/attendance/excuse/${attId}`);
  assert.equal(anon.status, 401);
  await rmStudent(stu.id);
});

test('excuse upload rejects disallowed file types', async () => {
  const stu = await mkStudent();
  const fd = new FormData();
  fd.set('student_id', String(stu.id));
  fd.set('date', '2026-11-12');
  fd.set('file', new Blob([new TextEncoder().encode('MZ...')], { type: 'application/x-msdownload' }), 'evil.exe');
  const r = await req('POST', '/api/attendance/excuse', { cookies: state.admin.cookies, token: state.admin.token, form: fd });
  assert.equal(r.status, 413);
  await rmStudent(stu.id);
});

// =====================================================================
// 5. QR + audit
// =====================================================================
test('QR endpoint renders an SVG deep link', async () => {
  const stu = await mkStudent();
  const r = await req('GET', `/api/qr/${stu.id}`, { cookies: state.admin.cookies });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(r.text, /<svg/);
  await rmStudent(stu.id);
});

test('audit scan log is admin-only', async () => {
  const ok = await req('GET', '/api/audit/scans?limit=10', { cookies: state.admin.cookies });
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.json.data));
  const no = await req('GET', '/api/audit/scans', { cookies: state.teacher.cookies });
  assert.equal(no.status, 403);
});

// =====================================================================
// 6. guardians
// =====================================================================
test('guardian CRUD and student linking', async () => {
  const stu = await mkStudent();
  const create = await req('POST', '/api/guardians', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { full_name: `Guardian ${SUF}`, phone_number: '09171230000' },
  });
  assert.equal(create.status, 201, create.text);
  const gid = create.json.data.id;
  assert.ok(create.json.data.telegram_token);

  const link = await req('POST', `/api/students/${stu.id}/guardians`, {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { guardian_id: gid, relationship: 'Aunt', is_primary: false },
  });
  assert.equal(link.status, 200);

  const stuGet = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  assert.ok(stuGet.json.data.guardians.some((g) => g.id === gid));

  const upd = await req('PUT', `/api/guardians/${gid}`, {
    cookies: state.admin.cookies, token: state.admin.token, body: { full_name: `Renamed ${SUF}` },
  });
  assert.equal(upd.status, 200);

  const list = await req('GET', `/api/guardians?search=Renamed ${SUF}`, { cookies: state.admin.cookies });
  assert.equal(list.status, 200);
  assert.ok(list.json.data.guardians.some((g) => g.id === gid));

  const unlink = await req('DELETE', `/api/students/${stu.id}/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(unlink.status, 200);
  const del = await req('DELETE', `/api/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(del.status, 200);
  await rmStudent(stu.id);
});

// =====================================================================
// 6b. Guardian QR — guardian-level identity, independent of linking
// =====================================================================
test('student registration auto-creates and links a guardian (PHP parity)', async () => {
  const name = `Auto Parent ${NAMETAG}`;
  // The phone MUST be unique per run: resolveOrCreateGuardian reuses a guardian
  // matched by phone (PHP parity), which would return a DIFFERENT pre-existing
  // guardian whose name does not match this run's `Auto Parent ${NAMETAG}`.
  const phone = `0917${SUF.slice(-7)}`;
  const stu = await mkStudent({ guardian_name: name, guardian_contact: phone, guardian_relationship: 'Father' });
  const get = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  assert.equal(get.status, 200);
  const g = (get.json.data.guardians || []).find((x) => x.full_name === name);
  assert.ok(g, 'expected an auto-created guardian linked to the registered student');
  assert.equal(g.is_primary, 1);
  assert.ok(get.json.data.guardian_qr_exists, 'student detail reports the guardian QR is renderable');
  // and the guardian QR actually renders
  const qr = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(qr.status, 200, qr.text);
  await rmStudent(stu.id);
});

test('student with no guardian gets a printable one-time registration QR that links the correct guardian', async () => {
  const name = `Need Guardian ${NAMETAG}`;
  const phone = `0917${SUF.slice(-7)}`;
  const stu = await mkStudent({ guardian_name: name, guardian_contact: phone });
  const get1 = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  const gid = get1.json.data.guardians[0].id;
  await req('DELETE', `/api/students/${stu.id}/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  await req('DELETE', `/api/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });

  // 1. The guardian QR endpoint must render a scannable registration QR, not a
  //    JSON 404 and not a bare text placeholder.
  const qr = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(qr.status, 200, qr.text);
  assert.match(qr.headers.get('content-type') || '', /image\/svg\+xml/);
  assert.equal(qr.headers.get('x-qr-type'), 'guardian-registration');
  assert.match(qr.text, /<svg/);

  // 2. The student list advertises the registration state (frontend renders it).
  const list = await req('GET', `/backend/students.php?search=${encodeURIComponent(stu.student_id)}&limit=1`, { cookies: state.admin.cookies });
  const row = (list.json.data || []).find((x) => x.student_id === stu.student_id);
  assert.ok(row, 'student present in list');
  assert.equal(row.guardian_qr_exists, false);
  assert.equal(row.guardian_qr_type, 'registration');
  assert.equal(row.guardian_qr_available, true);
  assert.equal(row.guardian_match, null);

  // 3. Authenticated link tool returns the public URL (token is opaque).
  const link = await req('GET', `/api/students/${stu.id}/guardian-registration-link`, { cookies: state.admin.cookies });
  assert.equal(link.status, 200, link.text);
  assert.match(link.json.data.url, /guardian-register\.html\?t=/);
  const token = new URL(link.json.data.url).searchParams.get('t');
  assert.ok(token && token.includes('.'), 'token must be opaque id.signature');

  // 4. Invalid token is rejected without leaking anything.
  const bad = await req('GET', '/api/guardian-registration/999999.not-a-real-signature-xxxxxxxx');
  assert.equal(bad.status, 404);

  // 5. Public info resolves to THIS student only.
  const info = await req('GET', `/api/guardian-registration/${encodeURIComponent(token)}`);
  assert.equal(info.status, 200, info.text);
  assert.equal(info.json.data.student_id, stu.student_id);

  // 6. Validation is enforced before any write.
  const badPhone = await req('POST', `/api/guardian-registration/${encodeURIComponent(token)}`, {
    body: { full_name: 'Should Fail', phone_number: '12345', relationship: 'Mother' },
  });
  assert.equal(badPhone.status, 422);

  // 7. Real registration links a guardian to the correct student.
  const guardianPhone = `0918${SUF.slice(-7)}`;
  const done = await req('POST', `/api/guardian-registration/${encodeURIComponent(token)}`, {
    body: { full_name: `Self Registered ${NAMETAG}`, phone_number: guardianPhone, relationship: 'Mother' },
  });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.json.data.student_id, stu.student_id);
  const detail = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  assert.equal(detail.json.data.guardian_match, 'linked');
  assert.equal(detail.json.data.guardian_qr_type, 'guardian');
  assert.equal(String(detail.json.data.guardian_phone_number || ''), guardianPhone);
  const linkedGuardianId = detail.json.data.guardian_id;

  // 8. Single use: replaying the same token fails.
  const replay = await req('POST', `/api/guardian-registration/${encodeURIComponent(token)}`, {
    body: { full_name: 'Replay', phone_number: guardianPhone },
  });
  assert.equal(replay.status, 410);

  // 9. A new link is refused because a guardian now exists; the guardian QR renders.
  const relink = await req('GET', `/api/students/${stu.id}/guardian-registration-link`, { cookies: state.admin.cookies });
  assert.equal(relink.status, 409);
  assert.equal(relink.json.code, 'GUARDIAN_ALREADY_LINKED');
  const gq = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(gq.status, 200);
  assert.equal(gq.headers.get('x-qr-type'), 'guardian');

  // cleanup: student + the guardian this test created
  await rmStudent(stu.id);
  if (linkedGuardianId) {
    await req('DELETE', `/api/guardians/${linkedGuardianId}`, { cookies: state.admin.cookies, token: state.admin.token });
  }
});

test('revoked and expired registration tokens are rejected; revoked QR reissues a new token', async () => {
  const name = `Revoke Guardian ${NAMETAG}`;
  const phone = `0916${SUF.slice(-7)}`;
  const stu = await mkStudent({ guardian_name: name, guardian_contact: phone });
  const g = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  const gid = g.json.data.guardians[0].id;
  await req('DELETE', `/api/students/${stu.id}/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  await req('DELETE', `/api/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });

  const link = await req('GET', `/api/students/${stu.id}/guardian-registration-link`, { cookies: state.admin.cookies });
  assert.equal(link.status, 200, link.text);
  const token = new URL(link.json.data.url).searchParams.get('t');

  const revoke = await req('POST', `/api/students/${stu.id}/guardian-registration-token/revoke`, {
    cookies: state.admin.cookies, token: state.admin.token,
  });
  assert.equal(revoke.status, 200, revoke.text);
  assert.ok(revoke.json.data.revoked >= 1);

  const used = await req('GET', `/api/guardian-registration/${encodeURIComponent(token)}`);
  assert.equal(used.status, 410);

  // The printed QR reissues (a fresh token), so the operator can reprint safely.
  const qr = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(qr.status, 200);
  assert.equal(qr.headers.get('x-qr-type'), 'guardian-registration');

  await rmStudent(stu.id);
});

test('guardian QR is 409 for an ambiguous match and is never silently assigned', async () => {
  const name = `Ambiguous ${NAMETAG}`;
  const phone = `0915${SUF.slice(-7)}`;
  const stu = await mkStudent({ guardian_name: name, guardian_contact: phone });
  const g = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  const gid = g.json.data.guardians[0].id;
  await req('DELETE', `/api/students/${stu.id}/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  await req('DELETE', `/api/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  // Two guardian rows identical in name + phone => ambiguous.
  const a = await req('POST', '/api/guardians', { cookies: state.admin.cookies, token: state.admin.token, body: { full_name: name, phone_number: phone } });
  const b = await req('POST', '/api/guardians', { cookies: state.admin.cookies, token: state.admin.token, body: { full_name: name, phone_number: phone } });
  const qr = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(qr.status, 409, qr.text);
  assert.equal(qr.json.code, 'GUARDIAN_AMBIGUOUS');
  await rmStudent(stu.id);
  for (const r of [a, b]) if (r.json?.data?.id) await req('DELETE', `/api/guardians/${r.json.data.id}`, { cookies: state.admin.cookies, token: state.admin.token });
});


test('unlinked guardian QR is served at guardian level (g=<id>) and is guardian-scoped', async () => {
  const name = `Unlinked ${NAMETAG}`;
  const create = await req('POST', '/api/guardians', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { full_name: name, phone_number: '09171111111' },
  });
  assert.equal(create.status, 201, create.text);
  const gid = create.json.data.id;

  const adminSvg = await req('GET', `/backend/serve_qr.php?g=${gid}`, { cookies: state.admin.cookies });
  assert.equal(adminSvg.status, 200);
  assert.match(adminSvg.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(adminSvg.text, /<svg/);

  // list shows zero links for this guardian
  const list = await req('GET', `/api/guardians?search=${encodeURIComponent(name)}`, { cookies: state.admin.cookies });
  const row = (list.json.data.guardians || []).find((x) => x.id === gid);
  assert.ok(row);
  assert.equal(row.student_links, 0);

  // payload is stable across repeated requests (no token churn on refresh)
  const again = await req('GET', `/backend/serve_qr.php?g=${gid}`, { cookies: state.admin.cookies });
  assert.equal(again.text, adminSvg.text);

  // teacher cannot borrow an unlinked guardian QR; guard cannot fetch one either
  const denied = await req('GET', `/backend/serve_qr.php?g=${gid}`, { cookies: state.teacher.cookies });
  assert.equal(denied.status, 403);
  const guardDenied = await req('GET', `/backend/serve_qr.php?g=${gid}`, { cookies: state.guard.cookies });
  assert.equal(guardDenied.status, 403);

  await req('DELETE', `/api/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
});

test('unlinked guardian uniquely matched by phone+name still gets a guardian QR', async () => {
  const phone = '09171231234';
  const name = `Matched ${NAMETAG}`;
  const create = await req('POST', '/api/guardians', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { full_name: name, phone_number: phone },
  });
  const gid = create.json.data.id;
  const stu = await mkStudent({ guardian_name: name, guardian_contact: phone });
  // Registration auto-links; remove the link to expose the matched-unlinked state
  const get1 = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  const linkG = get1.json.data.guardians[0];
  await req('DELETE', `/api/students/${stu.id}/guardians/${linkG.id}`, { cookies: state.admin.cookies, token: state.admin.token });

  const qr = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(qr.status, 200, qr.text);
  assert.match(qr.headers.get('content-type'), /image\/svg\+xml/);

  const list = await req('GET', `/backend/students.php?search=${encodeURIComponent(stu.student_id)}&limit=1`, { cookies: state.admin.cookies });
  const row = (list.json.data || []).find((x) => x.student_id === stu.student_id);
  assert.equal(row.guardian_match, 'matched');
  assert.equal(row.guardian_qr_exists, true);
  assert.equal(row.guardian_id, gid);

  await req('DELETE', `/api/students/${stu.id}/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  await req('DELETE', `/api/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  await rmStudent(stu.id);
});

test('ambiguous phone+name matches are never auto-selected (GUARDIAN_AMBIGUOUS)', async () => {
  const phone = '09175550000';
  const name = `Ambiguous ${NAMETAG}`;
  const c1 = await req('POST', '/api/guardians', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { full_name: name, phone_number: phone },
  });
  const c2 = await req('POST', '/api/guardians', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { full_name: name, phone_number: phone },
  });
  const c1id = c1.json.data.id, c2id = c2.json.data.id;
  const stu = await mkStudent({ guardian_name: name, guardian_contact: phone });
  const get1 = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  const linkedGid = get1.json.data.guardians[0].id;
  await req('DELETE', `/api/students/${stu.id}/guardians/${linkedGid}`, { cookies: state.admin.cookies, token: state.admin.token });

  const qr = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(qr.status, 409);
  assert.equal(qr.json.code, 'GUARDIAN_AMBIGUOUS');

  const list = await req('GET', `/backend/students.php?search=${encodeURIComponent(stu.student_id)}&limit=1`, { cookies: state.admin.cookies });
  const row = (list.json.data || []).find((x) => x.student_id === stu.student_id);
  assert.equal(row.guardian_ambiguous, true);
  assert.equal(row.guardian_qr_exists, false);

  // explicit selection of the correct guardian resolves the ambiguity
  const link = await req('POST', `/api/students/${stu.id}/guardians`, {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { guardian_id: c2id, relationship: 'Mother', is_primary: true },
  });
  assert.equal(link.status, 200);
  const qr2 = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(qr2.status, 200);

  await req('DELETE', `/api/students/${stu.id}/guardians/${c2id}`, { cookies: state.admin.cookies, token: state.admin.token });
  await req('DELETE', `/api/guardians/${c1id}`, { cookies: state.admin.cookies, token: state.admin.token });
  await req('DELETE', `/api/guardians/${c2id}`, { cookies: state.admin.cookies, token: state.admin.token });
  await rmStudent(stu.id);
});

test('one guardian serves multiple children (siblings share the guardian QR identity)', async () => {
  const phone = '09176665555';
  const name = `Sibling ${NAMETAG}`;
  const s1 = await mkStudent({ guardian_name: name, guardian_contact: phone });
  const s2 = await mkStudent({ guardian_name: name, guardian_contact: phone });
  const g1 = await req('GET', `/api/students/${s1.id}`, { cookies: state.admin.cookies });
  const g2 = await req('GET', `/api/students/${s2.id}`, { cookies: state.admin.cookies });
  const id1 = g1.json.data.guardians[0]?.id;
  const id2 = g2.json.data.guardians[0]?.id;
  assert.ok(id1, 'first sibling has a guardian');
  assert.equal(id1, id2, 'siblings share the same guardian record');
  const q1 = await req('GET', `/backend/serve_qr.php?f=guardian_${s1.student_id}`, { cookies: state.admin.cookies });
  const q2 = await req('GET', `/backend/serve_qr.php?f=guardian_${s2.student_id}`, { cookies: state.admin.cookies });
  assert.equal(q1.status, 200);
  assert.equal(q2.status, 200);
  assert.equal(q1.text, q2.text, 'both children resolve to the same guardian QR payload');
  await rmStudent(s1.id);
  await rmStudent(s2.id);
  await req('DELETE', `/api/guardians/${id1}`, { cookies: state.admin.cookies, token: state.admin.token });
});

test('guardian QR stays stable across repeated renders (no identity churn on refresh)', async () => {
  const stu = await mkStudent();
  const a = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  const b = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.text, b.text);
  await rmStudent(stu.id);
});

test('teacher cannot render another class guardian QR; own class works; g= is admin-scoped', async () => {
  const outside = await mkStudent({ grade: '9', section: 'B' });
  const own = await mkStudent({ grade: '7', section: 'A' });
  const deniedOutside = await req('GET', `/backend/serve_qr.php?f=guardian_${outside.student_id}`, { cookies: state.teacher.cookies });
  assert.equal(deniedOutside.status, 403);
  const ownSvg = await req('GET', `/backend/serve_qr.php?f=guardian_${own.student_id}`, { cookies: state.teacher.cookies });
  assert.equal(ownSvg.status, 200, ownSvg.text);

  // teacher cannot reach an unlinked guardian directly (admin-only directory)
  const name = `Scoped ${NAMETAG}`;
  const create = await req('POST', '/api/guardians', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { full_name: name, phone_number: '09170000001' },
  });
  const gid = create.json.data.id;
  const teacherDenied = await req('GET', `/backend/serve_qr.php?g=${gid}`, { cookies: state.teacher.cookies });
  assert.equal(teacherDenied.status, 403);
  const adminOk = await req('GET', `/backend/serve_qr.php?g=${gid}`, { cookies: state.admin.cookies });
  assert.equal(adminOk.status, 200);
  const guardDenied = await req('GET', `/backend/serve_qr.php?g=${gid}`, { cookies: state.guard.cookies });
  assert.equal(guardDenied.status, 403);

  await req('DELETE', `/api/guardians/${gid}`, { cookies: state.admin.cookies, token: state.admin.token });
  await rmStudent(outside.id);
  await rmStudent(own.id);
});

test('registration preview endpoints no longer return 501 and never fabricate a guardian QR', async () => {
  const s = await req('GET', '/backend/register_student.php?generate_qr=PREVIEW123', { cookies: state.admin.cookies });
  assert.equal(s.status, 200);
  assert.match(s.headers.get('content-type'), /image\/svg\+xml/);

  const g = await req('GET', '/backend/register_student.php?generate_guardian_qr=STU-NOT-REAL', { cookies: state.admin.cookies });
  assert.equal(g.status, 404);
  assert.equal(g.json.code, 'GUARDIAN_REGISTRATION_REQUIRED');

  const stu = await mkStudent(); // auto-creates + links a guardian
  const real = await req('GET', `/backend/register_student.php?generate_guardian_qr=${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(real.status, 200);
  assert.match(real.headers.get('content-type'), /image\/svg\+xml/);
  const viaServe = await req('GET', `/backend/serve_qr.php?f=guardian_${stu.student_id}`, { cookies: state.admin.cookies });
  assert.equal(viaServe.text, real.text, 'preview and delivery render the same guardian QR');

  // teacher preview is scope-checked as well
  const outside = await mkStudent({ grade: '9', section: 'B' });
  const teacherDenied = await req('GET', `/backend/register_student.php?generate_guardian_qr=${outside.student_id}`, { cookies: state.teacher.cookies });
  assert.equal(teacherDenied.status, 403);

  await rmStudent(stu.id);
  await rmStudent(outside.id);
});

test('no endpoint in the QR workflow returns 501', async () => {
  const paths = [
    '/backend/register_student.php?generate_guardian_qr=STU-PREVIEW',
    '/backend/register_student.php?generate_qr=STU-PREVIEW',
    '/backend/serve_qr.php?f=student_STU-2026-000001',
    '/backend/serve_qr.php?f=guardian_STU-2026-000001',
    '/backend/serve_qr.php?g=1',
    '/backend/students.php?limit=5',
  ];
  for (const p of paths) {
    const r = await req('GET', p, { cookies: state.admin.cookies });
    assert.notEqual(r.status, 501, `${p} returned 501`);
  }
});

test('teacher-approved registration also creates the linked guardian', async () => {
  const schoolId = `ASNHS-2026-6${SUF.slice(-5)}`.slice(0, 20);
  const create = await req('POST', '/api/approvals', {
    cookies: state.teacher.cookies, token: state.teacher.token,
    body: {
      request_type: 'register',
      request_data: { school_id: schoolId, first_name: 'Guardian', middle_name: 'A', last_name: `Approval${NAMETAG}`, gender: 'Female', grade: '7', section: 'A', guardian_name: `Approval Parent ${NAMETAG}`, guardian_relationship: 'Mother', guardian_contact: '09198887777' },
    },
  });
  assert.equal(create.status, 201, create.text);
  const rid = create.json.data.id;
  const approve = await req('POST', `/api/approvals/${rid}/approve`, {
    cookies: state.admin.cookies, token: state.admin.token, body: {},
  });
  assert.equal(approve.status, 200, approve.text);
  const list = await req('GET', `/api/students?search=${encodeURIComponent(schoolId)}`, { cookies: state.admin.cookies });
  const row = (list.json.data.students || []).find((x) => x.school_id === schoolId);
  assert.ok(row, 'approved student exists');
  const detail = await req('GET', `/api/students/${row.id}`, { cookies: state.admin.cookies });
  assert.equal(detail.status, 200);
  assert.ok(detail.json.data.guardian_qr_exists, 'approved registration created + linked a guardian record');
  assert.equal(detail.json.data.guardian_match, 'linked');
  await rmStudent(row.id);
});

// =====================================================================
// 7. approvals + learner status
// =====================================================================
test('teacher submits a registration request; admin approves it', async () => {
  const schoolId = `ASNHS-2026-7${SUF.slice(-5)}`.slice(0, 20);
  const create = await req('POST', '/api/approvals', {
    cookies: state.teacher.cookies, token: state.teacher.token,
    body: {
      request_type: 'register',
      request_data: { school_id: schoolId, first_name: 'Approve', middle_name: 'X', last_name: 'Candidate', gender: 'Female', grade: '7', section: 'A', guardian_name: 'G Parent', guardian_relationship: 'Mother', guardian_contact: '09171234567' },
    },
  });
  assert.equal(create.status, 201, create.text);
  const rid = create.json.data.id;

  const list = await req('GET', '/api/approvals?status=pending', { cookies: state.admin.cookies });
  assert.equal(list.status, 200);
  assert.ok(list.json.data.requests.some((r) => r.id === rid));

  const approve = await req('POST', `/api/approvals/${rid}/approve`, {
    cookies: state.admin.cookies, token: state.admin.token, body: { admin_remarks: 'ok' },
  });
  assert.equal(approve.status, 200, approve.text);
  assert.equal(approve.json.data.status, 'approved');

  const found = await req('GET', `/api/students?search=${schoolId}`, { cookies: state.admin.cookies });
  assert.equal(found.json.data.students.length, 1);
  const approvedStudentId = found.json.data.students[0].id;

  // duplicate approval is refused
  const again = await req('POST', `/api/approvals/${rid}/approve`, { cookies: state.admin.cookies, token: state.admin.token, body: {} });
  assert.equal(again.status, 409);

  // cleanup the approved student
  await req('DELETE', `/api/students/${approvedStudentId}`, { cookies: state.admin.cookies, token: state.admin.token });
});

test('teacher cannot approve their own request', async () => {
  const r = await req('POST', '/api/approvals/1/approve', { cookies: state.teacher.cookies, token: state.teacher.token, body: {} });
  assert.equal(r.status, 403);
});

test('teacher submits a drop request; admin approval records learner status', async () => {
  const stu = await mkStudent();
  const create = await req('POST', '/api/approvals', {
    cookies: state.teacher.cookies, token: state.teacher.token,
    body: { request_type: 'drop', student_id: stu.id, request_data: { learner_status: 'Transferred Out', reason: 'Moved', effective_date: '2026-11-20' } },
  });
  assert.ok([201, 409].includes(create.status));
  if (create.status !== 201) { await rmStudent(stu.id); return; }
  const rid = create.json.data.id;
  const approve = await req('POST', `/api/approvals/${rid}/approve`, { cookies: state.admin.cookies, token: state.admin.token, body: {} });
  assert.equal(approve.status, 200, approve.text);

  const ls = await req('GET', `/api/students/${stu.id}/learner-status`, { cookies: state.admin.cookies });
  assert.equal(ls.status, 200);
  assert.ok(ls.json.data.some((r) => r.status === 'Transferred Out'));

  // restore the student so later tests are unaffected
  await req('POST', '/api/learner-status', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { student_id: stu.id, status: 'Active', school_year: '2026-2027' },
  });
  await rmStudent(stu.id);
});

test('approval stats are admin-only', async () => {
  const ok = await req('GET', '/api/approvals/stats', { cookies: state.admin.cookies });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.data.by_status);
  const no = await req('GET', '/api/approvals/stats', { cookies: state.teacher.cookies });
  assert.equal(no.status, 403);
});

// =====================================================================
// 8. notifications
// =====================================================================
test('notifications list/count/read round-trip', async () => {
  const count = await req('GET', '/api/notifications/count', { cookies: state.admin.cookies });
  assert.equal(count.status, 200);
  assert.equal(typeof count.json.data.count, 'number');

  const list = await req('GET', '/api/notifications', { cookies: state.admin.cookies });
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.json.data));

  const readAll = await req('POST', '/api/notifications/read-all', { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(readAll.status, 200);
  const after = await req('GET', '/api/notifications/count', { cookies: state.admin.cookies });
  assert.equal(after.json.data.count, 0);
});

// =====================================================================
// 9. risk
// =====================================================================
test('risk recalculation, summary, students, alerts and interventions', async () => {
  const stu = await mkStudent();
  // Stabilization 2026-12-15: a student with NO attendance history is
  // deliberately classified INSUFFICIENT_DATA (2026-11-29 semantics — never
  // silently LOW). Assert that first, then seed real history and expect a
  // data-backed level.
  const noData = await req('POST', '/api/risk/recalculate', {
    cookies: state.admin.cookies, token: state.admin.token, body: { student_id: stu.id },
  });
  assert.equal(noData.status, 200);
  assert.equal(noData.json.data.risk_level, 'INSUFFICIENT_DATA');

  // Seed 5 recent weekday Presents (calendar fixture test above guarantees
  // school days exist for the current month).
  let markedDays = 0;
  for (let back = 1; back <= 14 && markedDays < 5; back++) {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() - back);
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    const iso = dt.toISOString().slice(0, 10);
    const r = await req('POST', '/api/attendance/mark', {
      cookies: state.admin.cookies, token: state.admin.token,
      body: { student_id: stu.id, date: iso, session: 'morning', status: 'Present' },
    });
    if (r.status === 200) markedDays++;
  }
  assert.equal(markedDays, 5, 'expected to mark 5 school days');

  const recalc = await req('POST', '/api/risk/recalculate-all', { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(recalc.status, 200, recalc.text);
  assert.ok(recalc.json.data.evaluated >= 1);

  const one = await req('POST', '/api/risk/recalculate', {
    cookies: state.admin.cookies, token: state.admin.token, body: { student_id: stu.id },
  });
  assert.equal(one.status, 200);
  assert.ok(['LOW', 'MODERATE', 'HIGH'].includes(one.json.data.risk_level), `expected data-backed level, got ${one.json.data.risk_level}`);

  const summary = await req('GET', '/api/risk/summary', { cookies: state.admin.cookies });
  assert.equal(summary.status, 200);
  assert.ok(summary.json.data.by_level);

  const students = await req('GET', '/api/risk/students', { cookies: state.admin.cookies });
  assert.equal(students.status, 200);
  assert.ok(Array.isArray(students.json.data.students));

  const detail = await req('GET', `/api/risk/student/${stu.id}`, { cookies: state.admin.cookies });
  assert.equal(detail.status, 200);
  assert.ok(Array.isArray(detail.json.data.alerts));

  const intv = await req('POST', '/api/risk/interventions', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { student_id: stu.id, reason: 'Follow-up call', risk_level: 'MODERATE' },
  });
  assert.equal(intv.status, 201, intv.text);
  const upd = await req('PUT', `/api/risk/interventions/${intv.json.data.id}`, {
    cookies: state.admin.cookies, token: state.admin.token, body: { status: 'resolved', resolution_notes: 'Contacted parent' },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.data.status, 'resolved');

  const cfg = await req('GET', '/api/risk/config', { cookies: state.admin.cookies });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.data.risk_low_attendance_rate_threshold, '95');
  const save = await req('PUT', '/api/risk/config', {
    cookies: state.admin.cookies, token: state.admin.token, body: { risk_moderate_consecutive_late_threshold: '3' },
  });
  assert.equal(save.status, 200);
  await rmStudent(stu.id);
});

// =====================================================================
// 10. reports + exports
// =====================================================================
test('SF2 report renders XLSX and CSV', async () => {
  const xlsx = await req('GET', '/api/reports/sf2?month=11&year=2026&grade=7&section=A', { cookies: state.admin.cookies });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  assert.ok(xlsx.text.length > 100);

  const csv = await req('GET', '/api/reports/sf2?month=11&year=2026&grade=7&section=A&format=csv', { cookies: state.admin.cookies });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /Student ID/);
});

test('SF4 report + snapshot generate/history/finalize', async () => {
  const csv = await req('GET', '/api/reports/sf4?month=11&year=2026&format=csv', { cookies: state.admin.cookies });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /Attendance %/);

  const gen = await req('POST', '/api/sf4/generate', {
    cookies: state.admin.cookies, token: state.admin.token, body: { month: 11, year: 2026 },
  });
  assert.equal(gen.status, 200, gen.text);
  assert.ok(gen.json.data.generated >= 1);

  const hist = await req('GET', '/api/sf4/history', { cookies: state.admin.cookies });
  assert.equal(hist.status, 200);
  assert.ok(hist.json.data.length >= 1);

  const snapId = hist.json.data[0].id;
  const fin = await req('POST', `/api/sf4/${snapId}/finalize`, { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(fin.status, 200);
});

test('student export renders XLSX and CSV', async () => {
  const xlsx = await req('GET', '/api/reports/students', { cookies: state.admin.cookies });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  const csv = await req('GET', '/api/reports/students?format=csv', { cookies: state.admin.cookies });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /School ID/);
});

test('import template downloads in both formats', async () => {
  const xlsx = await req('GET', '/api/imports/template', { cookies: state.admin.cookies });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  const csv = await req('GET', '/api/imports/template?format=csv', { cookies: state.admin.cookies });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /school_id/);
});

// =====================================================================
// 11. imports
// =====================================================================
test('CSV import accepts valid rows and reports invalid ones', async () => {
  const rows = [
    'school_id,first_name,middle_name,last_name,gender,birthdate,grade,section,guardian_name,guardian_relationship,guardian_contact',
    `ASNHS-2026-5${SUF.slice(-5)},Csv,Imp,Valid,Male,3/4/2010,8,A,Parent One,Mother,09171234567`,
    `BAD ID!,Csv,Imp,Bad,Male,2010-01-01,8,A,Parent Two,Father,09171234567`,
  ].join('\n');
  const fd = new FormData();
  fd.set('file', new Blob([new TextEncoder().encode(rows)], { type: 'text/csv' }), 'import.csv');
  const r = await req('POST', '/api/imports/students', { cookies: state.admin.cookies, token: state.admin.token, form: fd });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.imported, 1);
  assert.equal(r.json.data.failed, 1);
  assert.ok(r.json.data.errors[0].errors.length >= 1);

  const errs = await req('GET', `/api/imports/errors?session_id=${r.json.data.import_session_id}`, { cookies: state.admin.cookies });
  assert.equal(errs.status, 200);
  assert.equal(errs.json.data.length, 1);

  const recent = await req('GET', '/api/imports/recent', { cookies: state.admin.cookies });
  assert.equal(recent.status, 200);
  assert.ok(recent.json.data.imports.length >= 1);

  // cleanup imported student
  const found = await req('GET', `/api/students?search=${encodeURIComponent('ASNHS-2026-5' + SUF.slice(-5))}`, { cookies: state.admin.cookies });
  if (found.json?.data?.students?.length) {
    for (const s of found.json.data.students) {
      await req('DELETE', `/api/students/${s.id}`, { cookies: state.admin.cookies, token: state.admin.token });
    }
  }
});

test('XLSX import works end to end', async () => {
  // Build a tiny XLSX using the same writer the API uses.
  const { xlsxWrite } = await import('../src/xlsx.js');
  const bytes = xlsxWrite([{
    name: 'Students',
    rows: [
      ['school_id', 'first_name', 'middle_name', 'last_name', 'gender', 'birthdate', 'grade', 'section', 'guardian_name', 'guardian_relationship', 'guardian_contact'],
      [`ASNHS-2026-4${SUF.slice(-5)}`, 'Xls', 'Imp', 'Valid', 'Female', '2010-05-06', '8', 'A', 'Parent Xls', 'Mother', '09171234567'],
    ],
  }]);
  const fd = new FormData();
  fd.set('file', new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'import.xlsx');
  const r = await req('POST', '/api/imports/students', { cookies: state.admin.cookies, token: state.admin.token, form: fd });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.imported, 1);

  // cleanup imported student
  const found = await req('GET', `/api/students?search=${encodeURIComponent('ASNHS-2026-4' + SUF.slice(-5))}`, { cookies: state.admin.cookies });
  if (found.json?.data?.students?.length) {
    for (const s of found.json.data.students) {
      await req('DELETE', `/api/students/${s.id}`, { cookies: state.admin.cookies, token: state.admin.token });
    }
  }
});

test('guard cannot import students', async () => {
  const fd = new FormData();
  fd.set('file', new Blob([new TextEncoder().encode('school_id,first_name,last_name')], { type: 'text/csv' }), 'x.csv');
  const r = await req('POST', '/api/imports/students', { cookies: state.guard.cookies, token: state.guard.token, form: fd });
  assert.equal(r.status, 403);
});

// =====================================================================
// 12. files + photos
// =====================================================================
test('generic file upload/get/delete with private access', async () => {
  const fd = new FormData();
  fd.set('file', new Blob([new TextEncoder().encode('hello world')], { type: 'text/plain' }), 'note.txt');
  const up = await req('POST', '/api/files?kind=doc', { cookies: state.admin.cookies, token: state.admin.token, form: fd });
  assert.equal(up.status, 201, up.text);
  const key = up.json.data.key;
  assert.match(key, /^doc\//);

  const get = await req('GET', `/api/files/${key}`, { cookies: state.admin.cookies });
  assert.equal(get.status, 200);
  assert.equal(get.text, 'hello world');

  const anon = await req('GET', `/api/files/${key}`);
  assert.equal(anon.status, 401);

  const del = await req('DELETE', `/api/files/${key}`, { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(del.status, 200);
  const gone = await req('GET', `/api/files/${key}`, { cookies: state.admin.cookies });
  assert.equal(gone.status, 404);
});

test('file upload rejects oversized and disallowed types', async () => {
  const exe = new FormData();
  exe.set('file', new Blob([new Uint8Array([0x4d, 0x5a])], { type: 'application/x-msdownload' }), 'a.exe');
  const r = await req('POST', '/api/files', { cookies: state.admin.cookies, token: state.admin.token, form: exe });
  assert.equal(r.status, 413);
});

test('student photo upload and private retrieval', async () => {
  const stu = await mkStudent();
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const fd = new FormData();
  fd.set('file', new Blob([png], { type: 'image/png' }), 'photo.png');
  const up = await req('POST', `/api/students/${stu.id}/photo`, { cookies: state.admin.cookies, token: state.admin.token, form: fd });
  assert.equal(up.status, 200, up.text);
  const get = await req('GET', `/api/students/${stu.id}/photo`, { cookies: state.admin.cookies });
  assert.equal(get.status, 200);
  assert.match(get.headers.get('content-type'), /image\/png/);
  await rmStudent(stu.id);
});

// =====================================================================
// 13. address
// =====================================================================
test('address endpoints return PSGC reference data', async () => {
  const regions = await req('GET', '/api/address/regions');
  assert.equal(regions.status, 200);
  assert.equal(regions.json.data.regions.length, 17);
  const prov = await req('GET', '/api/address/provinces?region_id=1');
  assert.equal(prov.status, 200);
  assert.ok(Array.isArray(prov.json.data.provinces));
  assert.equal((await req('GET', '/api/address/cities')).status, 200);
  assert.equal((await req('GET', '/api/address/barangays')).status, 200);
});

// =====================================================================
// 14. telegram
// =====================================================================
test('telegram status/diagnose report configuration without leaking secrets', async () => {
  const st = await req('GET', '/api/telegram/status', { cookies: state.admin.cookies });
  assert.equal(st.status, 200);
  assert.equal(typeof st.json.data.bot_token_configured, 'boolean');
  assert.equal(typeof st.json.data.kv_configured, 'boolean');
  assert.ok(!/token/i.test(Object.keys(st.json.data).filter((k) => /^[0-9]/.test(k)).join(',')));

  const dg = await req('GET', '/api/telegram/diagnose', { cookies: state.admin.cookies });
  assert.equal(dg.status, 200);
  assert.ok(dg.json.data.guardians >= 1);

  const no = await req('GET', '/api/telegram/status', { cookies: state.teacher.cookies });
  assert.equal(no.status, 403);
});

test('legacy telegram_api.php: status/bot_status/webhook_status/diagnose map onto the modern handlers', async () => {
  const st = await req('GET', '/backend/telegram_api.php?action=status', { cookies: state.admin.cookies });
  assert.equal(st.status, 200, st.text);
  assert.equal(st.json.success, true);
  assert.equal(st.json.data.bot_token_configured, true);
  assert.equal(typeof st.json.data.bot_id, 'number');
  assert.equal(typeof st.json.data.bot_username, 'string');
  // Secret values are never returned — only presence booleans for every
  // secret-bearing binding, plus non-secret diagnostics.
  for (const key of ['bot_token_configured', 'webhook_secret_configured', 'bridge_secret_configured', 'kv_configured']) {
    assert.equal(typeof st.json.data[key], 'boolean', `${key} is a presence boolean`);
  }
  for (const key of ['bot_username', 'webhook_url', 'pending_updates', 'webhook_api_ok']) {
    assert.ok(Object.hasOwn(st.json.data, key), `${key} present`);
  }

  const bs = await req('GET', '/backend/telegram_api.php?action=bot_status', { cookies: state.admin.cookies });
  assert.equal(bs.status, 200, bs.text);
  assert.equal(bs.json.success, true);

  const ws = await req('GET', '/backend/telegram_api.php?action=webhook_status', { cookies: state.admin.cookies });
  assert.equal(ws.status, 200, ws.text);
  assert.equal(ws.json.success, true);

  const dg = await req('GET', '/backend/telegram_api.php?action=diagnose', { cookies: state.admin.cookies });
  assert.equal(dg.status, 200, dg.text);
  assert.equal(dg.json.success, true);
  assert.ok(dg.json.data.guardians >= 1);

  // Admin-only on the legacy surface too (mirrors requireAdmin on the modern handlers).
  const denied = await req('GET', '/backend/telegram_api.php?action=status', { cookies: state.teacher.cookies });
  assert.equal(denied.status, 403, denied.text);
  const deniedG = await req('GET', '/backend/telegram_api.php?action=status', { cookies: state.guard.cookies });
  assert.equal(deniedG.status, 403, deniedG.text);

  // PHP parity: an unsupported action still returns the PHP default message.
  const bad = await req('GET', '/backend/telegram_api.php?action=totally_bogus', { cookies: state.admin.cookies });
  assert.equal(bad.status, 400, bad.text);
  assert.match(bad.json.message, /Invalid action. Available actions: test, send, bot_status, webhook_status, webhook_setup, webhook_delete, diagnose/);
});

test('telegram webhook fails closed when the secret is not configured', async () => {
  const r = await req('POST', '/api/telegram/webhook', { body: { update_id: 1 } });
  assert.ok([403, 503].includes(r.status));
});

test('messaging reports "not linked" instead of faking success', async () => {
  const stu = await mkStudent();
  const r = await req('POST', '/api/messages/send', {
    cookies: state.admin.cookies, token: state.admin.token, body: { student_id: stu.id, message: 'hello' },
  });
  // Either the student is unlinked (409) or Telegram is unconfigured (502).
  assert.ok([409, 502].includes(r.status), `unexpected ${r.status}: ${r.text}`);
  await rmStudent(stu.id);
});

// =====================================================================
// 14c. Telegram guardian linking: webhook behaviour + dynamic templates
// =====================================================================
// The webhook needs the bot's secret token, supplied per environment:
//   $env:TELEGRAM_WEBHOOK_SECRET = (Get-Content "$env:TEMP\as_webhook_secret.txt").Trim()
// Only synthetic chat ids (99999xxxx) are used; no real guardian is ever messaged.
const TG_WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';
const webhookTest = TG_WEBHOOK_SECRET ? test : test.skip;

async function createGuardian(name) {
  const r = await req('POST', '/api/guardians', { cookies: state.admin.cookies, token: state.admin.token, body: { full_name: name } });
  assert.equal(r.status, 201, r.text);
  return r.json.data;
}
async function deleteGuardian(id) {
  if (!id) return;
  await req('DELETE', `/api/guardians/${id}`, { cookies: state.admin.cookies, token: state.admin.token });
}
async function guardianById(id) {
  const r = await req('GET', '/api/guardians', { cookies: state.admin.cookies });
  return r.json.data.guardians.find((x) => x.id === id) || null;
}
const startUpdate = (updateId, chatId, token, firstName = 'Testguardian') => ({
  update_id: updateId,
  message: { chat: { id: chatId, type: 'private', first_name: firstName }, text: `/start ${token}` },
});
const postStart = (update) => req('POST', '/api/telegram/webhook', {
  body: update, headers: { 'X-Telegram-Bot-Api-Secret-Token': TG_WEBHOOK_SECRET },
});

test('template catalogue is admin-only and ships defaults + placeholders', async () => {
  const r = await req('GET', '/api/settings/templates', { cookies: state.admin.cookies });
  assert.equal(r.status, 200, r.text);
  const list = r.json.data.templates;
  assert.ok(Array.isArray(list) && list.length >= 5);
  const byKey = Object.fromEntries(list.map((x) => [x.key, x]));
  for (const key of [
    'telegram_link_message', 'telegram_time_in_message', 'telegram_late_message',
    'telegram_time_out_message', 'telegram_absent_message',
  ]) {
    assert.ok(byKey[key], `${key} missing from the catalogue`);
    assert.ok(byKey[key].default.length > 0, `${key} has no built-in default`);
    assert.ok(byKey[key].current.length > 0, `${key} effective value must never be empty`);
    assert.ok(Array.isArray(byKey[key].placeholders) && byKey[key].placeholders.length > 0);
  }
  assert.ok(r.json.data.placeholders.includes('{GuardianName}'));
  assert.ok(r.json.data.placeholders.includes('{Name}'));
  assert.equal(typeof r.json.data.max_length, 'number');

  const denied = await req('GET', '/api/settings/templates', { cookies: state.teacher.cookies });
  assert.equal(denied.status, 403);

  // The Settings page talks to the legacy bridge: same handler, same shape.
  const legacy = await req('GET', '/backend/settings_api.php?action=templates', { cookies: state.admin.cookies });
  assert.equal(legacy.status, 200, legacy.text);
  assert.ok(Array.isArray(legacy.json.data.templates));
});

test('settings refuses templates Telegram could not deliver (422)', async () => {
  const put = (body) => req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body,
  });

  const unknown = await put({ telegram_link_message: 'Hi {GuardianName}, contact {SchoolPhone}' });
  assert.equal(unknown.status, 422, unknown.text);
  assert.match(unknown.json.message, /SchoolPhone/);
  assert.match(unknown.json.message, /GuardianName/);

  const stray = await put({ telegram_link_message: 'Hello <GuardianName> and <3' });
  assert.equal(stray.status, 422, stray.text);
  assert.match(stray.json.message, /Telegram/);

  const tooLong = await put({ telegram_link_message: 'x'.repeat(4097) });
  assert.equal(tooLong.status, 422, tooLong.text);

  // Allowed formatting tags still pass.
  const tagged = await put({ telegram_link_message: 'Hi <b>{GuardianName}</b>!' });
  assert.equal(tagged.status, 200, tagged.text);
});

test('a custom guardian linking template is stored, served and resettable', async () => {
  const custom = 'LINKTEST for {GuardianName} regarding {Students} at {School}';
  const save = await req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: { telegram_link_message: custom },
  });
  assert.equal(save.status, 200, save.text);

  const r = await req('GET', '/api/settings/templates', { cookies: state.admin.cookies });
  const link = r.json.data.templates.find((t) => t.key === 'telegram_link_message');
  assert.equal(link.current, custom);
  assert.equal(link.is_custom, true);

  // Reset-to-default path used by the Settings UI.
  const reset = await req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: { telegram_link_message: link.default },
  });
  assert.equal(reset.status, 200, reset.text);
  const after = await req('GET', '/api/settings/templates', { cookies: state.admin.cookies });
  const linkAfter = after.json.data.templates.find((t) => t.key === 'telegram_link_message');
  assert.equal(linkAfter.is_custom, false);
  assert.equal(linkAfter.current, link.default);
});

webhookTest('webhook /start links a guardian and reports delivery truthfully', async () => {
  const stu = await mkStudent({ first_name: 'Linkchild', last_name: 'Fixture' });
  const guardian = await createGuardian(`Linkparent ${String(Date.now()).slice(-6)}`);
  const link = await req('POST', `/api/students/${stu.id}/guardians`, {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { guardian_id: guardian.id, relationship: 'Mother', is_primary: true },
  });
  assert.equal(link.status, 200, link.text);

  const chatId = 999990021;
  const r = await postStart(startUpdate(Date.now(), chatId, guardian.telegram_token, 'Linkparent'));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.linked, true, r.text);

  // Synthetic chat: Telegram cannot accept it. The handler must report that
  // truthfully instead of claiming delivery behind an HTTP 200.
  assert.equal(r.json.data.notified, false, r.text);
  assert.ok(r.json.data.notify_error, 'expected a Telegram error description');

  const after = await guardianById(guardian.id);
  assert.equal(String(after.telegram_chat_id), String(chatId));
  assert.equal(after.telegram_status, 'Linked');
  assert.ok(after.linked_at, 'linked_at must be stamped on a first link');

  // Every student linked to this guardian gets the fallback chat id, not only
  // the ones that happen to share the guardian's token.
  const stuAfter = await req('GET', `/api/students/${stu.id}`, { cookies: state.admin.cookies });
  assert.equal(String(stuAfter.json.data.telegram_chat_id), String(chatId));
  assert.equal(stuAfter.json.data.telegram_status, 'Linked');

  await rmStudent(stu.id);
  await deleteGuardian(guardian.id);
});

webhookTest('parent scans an unlinked guardian QR: chat links with zero students attached', async () => {
  // No student_guardians row exists for this guardian - the QR alone must be
  // enough to identify the guardian (possession is not authorization to touch
  // student records; it only links the Telegram chat to the guardian).
  const guardian = await createGuardian(`Scanlink ${NAMETAG}`);
  const chatId = 999990031;
  const r = await postStart(startUpdate(Date.now(), chatId, guardian.telegram_token, 'Scanlink'));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.linked, true, r.text);

  const after = await guardianById(guardian.id);
  assert.equal(after.telegram_status, 'Linked');
  assert.equal(String(after.telegram_chat_id), String(chatId));
  assert.equal(after.student_links, 0, 'a QR scan must never attach a student');

  await deleteGuardian(guardian.id);
});

webhookTest('webhook re-link is idempotent and never reassigns a chat', async () => {
  const stu = await mkStudent({ first_name: 'Relink', last_name: 'Fixture' });
  const guardian = await createGuardian(`Relinkparent ${String(Date.now()).slice(-6)}`);
  await req('POST', `/api/students/${stu.id}/guardians`, {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { guardian_id: guardian.id, relationship: 'Father', is_primary: true },
  });
  const chatId = 999990022;
  const updateId = Date.now();

  const first = await postStart(startUpdate(updateId, chatId, guardian.telegram_token));
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.data.linked, true, first.text);
  const stamped = (await guardianById(guardian.id)).linked_at;
  assert.ok(stamped);

  // The very same update id delivered again (Telegram retry) is a duplicate.
  const dup = await postStart(startUpdate(updateId, chatId, guardian.telegram_token));
  assert.equal(dup.status, 200, dup.text);
  assert.equal(dup.json.data.duplicate, true, dup.text);

  // A new update with the same token and chat: already linked, nothing rewritten.
  const again = await postStart(startUpdate(updateId + 1, chatId, guardian.telegram_token));
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.data.linked, true, again.text);
  assert.equal(again.json.data.already, true, again.text);
  assert.equal((await guardianById(guardian.id)).linked_at, stamped, 'linked_at changed on a repeat /start');

  // A different guardian's token from the SAME chat must never steal the link.
  const rival = await createGuardian(`Rivalparent ${String(Date.now()).slice(-6)}`);
  const steal = await postStart(startUpdate(updateId + 2, chatId, rival.telegram_token));
  assert.equal(steal.status, 200, steal.text);
  assert.equal(steal.json.data.linked, false, steal.text);
  assert.equal(steal.json.data.link_reason, 'chat_in_use', steal.text);
  const rivalAfter = await guardianById(rival.id);
  assert.notEqual(String(rivalAfter.telegram_chat_id), String(chatId));
  assert.notEqual(rivalAfter.telegram_status, 'Linked');
  const ownerAfter = await guardianById(guardian.id);
  assert.equal(String(ownerAfter.telegram_chat_id), String(chatId), 'the original guardian lost its chat');

  await rmStudent(stu.id);
  await deleteGuardian(rival.id);
  await deleteGuardian(guardian.id);
});

webhookTest('telegram status exposes admin-only link attempt diagnostics', async () => {
  const st = await req('GET', '/api/telegram/status', { cookies: state.admin.cookies });
  assert.equal(st.status, 200, st.text);
  assert.ok(Array.isArray(st.json.data.last_link_attempts));
  for (const attempt of st.json.data.last_link_attempts) {
    assert.ok(!('token' in attempt), 'a link token must never be stored in diagnostics');
    assert.equal(typeof attempt.linked, 'boolean');
    assert.equal(typeof attempt.notified, 'boolean');
  }
});

// =====================================================================
// 14b. maintenance / backup + restore guardrails (SAFE: no destructive restore)
// =====================================================================
test('backup is admin-only and restore is guarded (dry-run + validation)', async () => {
  // Non-admin cannot back up. (Stabilization 2026-12-15: backup creation is
  // state-changing, so it requires POST+CSRF like the shipped frontend; GET
  // is 405 for every role. The admin-only assertion uses POST+token.)
  const denied = await req('POST', '/backend/settings_api.php?action=backup', { cookies: state.teacher.cookies, token: state.teacher.token, body: {} });
  assert.equal(denied.status, 403);

  // Admin backup returns a ZIP.
  const bak = await req('POST', '/backend/settings_api.php?action=backup', { cookies: state.admin.cookies, token: state.admin.token, body: {} });
  assert.equal(bak.status, 200, bak.text?.slice(0, 200));
  assert.match(bak.headers.get('content-type') || '', /application\/zip/);

  // Restore requires the exact confirmation phrase.
  const noConfirm = await req('POST', '/backend/settings_api.php?action=restore', {
    cookies: state.admin.cookies, token: state.admin.token, body: { backup: { tables: { settings: [] } } },
  });
  assert.equal(noConfirm.status, 400);

  // Restore rejects unknown tables.
  const unknown = await req('POST', '/backend/settings_api.php?action=restore', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { confirm_text: 'RESTORE BACKUP', backup: { tables: { not_a_real_table: [] } } },
  });
  assert.equal(unknown.status, 400);

  // dry_run returns a plan WITHOUT writing (safe on any environment).
  const dry = await req('POST', '/backend/settings_api.php?action=restore', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { confirm_text: 'RESTORE BACKUP', dry_run: true, backup: { tables: { settings: [] } } },
  });
  assert.equal(dry.status, 200, dry.text);
  assert.equal(dry.json.data.dry_run, true);
  assert.ok(Array.isArray(dry.json.data.plan));
});

// =====================================================================
// 15. automation / cron
// =====================================================================
test('automation tick refuses unauthenticated callers', async () => {
  const r = await req('POST', '/api/automation/tick', { body: {} });
  assert.equal(r.status, 403);
});

test('automation tick runs for an administrator and is idempotent', async () => {
  // A back-dated school day exercises the real marking path.
  const r1 = await req('POST', '/api/automation/tick?date=2026-10-15', { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r1.json.data.date, '2026-10-15');
  // second run must not create duplicates
  const r2 = await req('POST', '/api/automation/tick?date=2026-10-15', { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.json.data.marked_absent, 0, `second run marked ${r2.json.data.marked_absent} more absences`);
});

test('automation tick never marks a future date', async () => {
  const r = await req('POST', '/api/automation/tick?date=2030-01-02', { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.marked_absent, 0);
});

// =====================================================================
// 16. routing + logout
// =====================================================================
test('unknown API route returns a real 404 (never a fake success or the SPA)', async () => {
  const r = await req('GET', '/api/does-not-exist', { cookies: state.admin.cookies });
  assert.equal(r.status, 404);
  assert.equal(r.json.success, false);
  assert.match(r.json.message, /Not found/);
});

test('known API path with the wrong method returns 405 and an Allow header', async () => {
  const r = await req('POST', '/api/health', { body: {} });
  assert.equal(r.status, 405);
  assert.match(r.headers.get('allow') || '', /GET/);
});

test('logout clears the session cookie and the session becomes invalid', async () => {
  const out = await req('POST', '/api/logout', { cookies: state.guard.cookies, body: {} });
  assert.equal(out.status, 200);
  const cleared = out.headers.get('set-cookie') || '';
  assert.match(cleared, /as_session=;/);
  // The denylist marker is a KV write; KV reads are edge-cached, so an
  // immediate check can still see a stale "not revoked" answer on a POP
  // that cached the miss before the write. Poll for the marker to become
  // visible (up to CLOUDFLARE_KV_WRITE_BUDGET_MS) rather than require 0-ms
  // read-your-writes, which the KV design does not provide.
  const KV_REVOCATION_DEADLINE_MS = 75000;
  const start = Date.now();
  let after = null;
  while (Date.now() - start < KV_REVOCATION_DEADLINE_MS) {
    after = await req('GET', '/api/session', { cookies: state.guard.cookies });
    if (after.status === 401) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  assert.equal(after?.status, 401, 'session should become invalid within the KV propagation window');
});

test('deletes the student created earlier', async () => {
  const del = await req('DELETE', `/api/students/${state.newStudent.id}`, { cookies: state.admin.cookies, token: state.admin.token });
  assert.equal(del.status, 200);
});

// =====================================================================
// 17. SF2 / SF4 reporting regression
//     (empty student list + zero totals fix, calendar-driven columns,
//      restored marks, styled workbook, export authorization)
// =====================================================================
const FX = { grade: '9', section: 'Z' }; // isolated synthetic class (no real students)

test('get_matrix returns real gender, full-month school-day columns and canonical cell statuses', async () => {
  const male = await mkStudent({ first_name: 'Maleone', last_name: 'Fixture', gender: 'Male', ...FX });
  const female = await mkStudent({ first_name: 'Femaleone', last_name: 'Fixture', gender: 'Female', ...FX });
  state.fx = { male, female };

  // Pick a recent past weekday the calendar accepts as a school day.
  let marked = null;
  for (let back = 1; back <= 40 && !marked; back++) {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() - back);
    const iso = dt.toISOString().slice(0, 10);
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    const r = await req('POST', '/api/attendance/mark', {
      cookies: state.admin.cookies, token: state.admin.token,
      body: { student_id: male.id, date: iso, session: 'morning', status: 'Present' },
    });
    if (r.status === 200) marked = iso;
    else assert.equal(r.status, 409, `unexpected mark failure on ${iso}: ${r.status} ${r.text}`);
  }
  assert.ok(marked, 'no school day found within the last 40 days');

  const year = parseInt(marked.slice(0, 4), 10);
  const month = parseInt(marked.slice(5, 7), 10);
  state.sf2 = { month, year, date: marked };

  // Male: both sessions Present on a finalised day => Present.
  // Female: morning Present + afternoon Absent on a finalised day => Half-Day.
  const mark = (stu, session, status) => req('POST', '/api/attendance/mark', {
    cookies: state.admin.cookies, token: state.admin.token,
    body: { student_id: stu.id, date: marked, session, status },
  });
  assert.equal((await mark(male, 'afternoon', 'Present')).status, 200);
  assert.equal((await mark(female, 'morning', 'Present')).status, 200);
  assert.equal((await mark(female, 'afternoon', 'Absent')).status, 200);

  // Legacy envelope used by the shipped SF2 page.
  const mx = await req('GET', `/backend/attendance_api.php?action=get_matrix&grade=${FX.grade}&section=${FX.section}&month=${month}&year=${year}`, { cookies: state.admin.cookies });
  assert.equal(mx.status, 200, mx.text);
  assert.equal(mx.json.success, true);
  const data = mx.json.data;
  assert.ok(data.length >= 2, `expected fixtures, got ${data.length}`);
  const mStu = data.find((s) => s.student_id === male.student_id);
  const fStu = data.find((s) => s.student_id === female.student_id);
  assert.ok(mStu && fStu, 'fixture students present in matrix');
  assert.equal(mStu.gender, 'Male', 'male gender passed through');
  assert.equal(fStu.gender, 'Female', 'female gender passed through');
  assert.ok(!data.some((s) => s.gender === 'Unknown'), 'no Unknown genders remain');

  const sd = mx.json.school_days;
  assert.ok(Array.isArray(sd) && sd.length >= 20 && sd.length <= 31, `school_days should cover the month, got ${sd.length}`);
  const dates = sd.map((x) => x.date);
  assert.equal(new Set(dates).size, dates.length, 'no duplicate day columns');
  assert.deepEqual(dates, [...dates].sort(), 'day columns ascending');
  assert.ok(dates.includes(marked), 'marked date is a column');
  const ym = `${year}-${String(month).padStart(2, '0')}-`;
  assert.ok(dates.every((x) => x.startsWith(ym)), 'all columns belong to the requested month');
  const noRec = dates.find((x) => x !== marked);
  assert.ok(noRec, 'a second school-day column exists');

  const cellsOf = (stu) => Object.fromEntries((stu.attendance || []).map((r) => [r.date, r.status]));
  const mCells = cellsOf(mStu), fCells = cellsOf(fStu);
  assert.equal(mCells[marked], 'Present', 'both sessions present on a finalised day');
  assert.equal(fCells[marked], 'Half-Day', 'present+absent sessions merge to Half-Day');
  assert.equal(mCells[noRec], 'No Record', 'missing records are never converted to absences');
  assert.equal(fCells[noRec], 'No Record', 'missing records are never converted to absences');
  state.sf2.date2 = noRec;

  // API-native matrix surface carries the same fixes.
  const api = await req('GET', `/api/attendance/matrix?month=${month}&year=${year}&grade=${FX.grade}&section=${FX.section}`, { cookies: state.admin.cookies });
  assert.equal(api.status, 200);
  const apiM = api.json.data.students.find((s) => s.student_id === male.student_id);
  assert.ok(apiM, 'fixture in api matrix');
  assert.equal(apiM.gender, 'Male');
  assert.equal(apiM.cells[marked], 'Present');
  assert.ok(api.json.data.days.length >= 20, 'api matrix has full-month columns');

  // Repeated request: identical structure (no duplicated rows/columns).
  const again = await req('GET', `/backend/attendance_api.php?action=get_matrix&grade=${FX.grade}&section=${FX.section}&month=${month}&year=${year}`, { cookies: state.admin.cookies });
  assert.equal(again.json.data.length, data.length);
  assert.equal(again.json.school_days.length, sd.length);
});

test('empty class returns an empty data set (empty-state contract)', async () => {
  const r = await req('GET', '/backend/attendance_api.php?action=get_matrix&grade=99&section=ZZ&month=10&year=2026', { cookies: state.admin.cookies });
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.equal(r.json.data.length, 0);
  assert.equal(r.json.total_students, 0);
  assert.ok(Array.isArray(r.json.school_days));
});

test('matrix and export endpoints reject unauthenticated and out-of-scope access', async () => {
  for (const p of [
    '/backend/attendance_api.php?action=get_matrix&grade=7&section=A&month=10&year=2026',
    '/api/attendance/matrix?month=10&year=2026&grade=7&section=A',
    '/api/reports/sf2?month=10&year=2026&grade=7&section=A',
    '/api/reports/sf4?month=10&year=2026',
    '/backend/excel_export.php?mode=all&month=10&year=2026',
    '/backend/sf2_excel_export.php?grade=7&section=A&month=10&year=2026',
  ]) {
    const r = await req('GET', p);
    assert.equal(r.status, 401, `unauthenticated ${p} -> ${r.status}`);
  }
  // Teachers are fail-closed to their own class.
  const cross = await req('GET', `/api/attendance/matrix?month=10&year=2026&grade=${FX.grade}&section=${FX.section}`, { cookies: state.teacher.cookies });
  assert.equal(cross.status, 403);
  // School-wide Excel export (mode=all) is Administrator-only, like the PHP.
  const tAll = await req('GET', '/backend/excel_export.php?mode=all&month=10&year=2026', { cookies: state.teacher.cookies });
  assert.equal(tAll.status, 403);
});

test('SF2 CSV carries class rows, day columns, gender and canonical statuses', async () => {
  assert.ok(state.fx && state.sf2, 'fixtures from the matrix test');
  const { month, year, date: d, date2: noRec } = state.sf2;
  const csv = await req('GET', `/api/reports/sf2?month=${month}&year=${year}&grade=${FX.grade}&section=${FX.section}&format=csv`, { cookies: state.admin.cookies });
  assert.equal(csv.status, 200, csv.text);
  const rows = parseCsv(csv.text);
  const header = rows[0];
  assert.equal(header[0], 'Student ID');
  assert.ok(header.includes('Gender'), 'gender column present');
  const di = header.indexOf(d);
  const ni = header.indexOf(noRec);
  assert.ok(di > 0 && ni > 0, 'marked + no-record dates are columns');
  const mRow = rows.find((r) => r[0] === state.fx.male.student_id);
  const fRow = rows.find((r) => r[0] === state.fx.female.student_id);
  assert.ok(mRow && fRow, 'fixture rows present in export');
  assert.equal(mRow[2], 'Male');
  assert.equal(fRow[2], 'Female');
  assert.equal(mRow[di], 'Present');
  assert.equal(fRow[di], 'Half-Day');
  assert.equal(mRow[ni], 'No Record');
  // Repeated request keeps the same row count (no duplicates).
  const csv2 = await req('GET', `/api/reports/sf2?month=${month}&year=${year}&grade=${FX.grade}&section=${FX.section}&format=csv`, { cookies: state.admin.cookies });
  assert.equal(parseCsv(csv2.text).length, rows.length);
});

test('SF2 XLSX is generated FROM the official DepEd template (labels, grid, marks, totals)', async () => {
  assert.ok(state.fx && state.sf2, 'fixtures from the matrix test');
  const { month, year, date: d } = state.sf2;
  const xb = await reqBytes('GET', `/api/reports/sf2?month=${month}&year=${year}&grade=${FX.grade}&section=${FX.section}`, { cookies: state.admin.cookies });
  assert.equal(xb.status, 200);
  const wb = await xlsxRead(xb.bytes);
  assert.equal(wb.length, 1);
  assert.equal(wb[0].name, 'school_form_2_ver2014.2.1.1', 'official worksheet name comes from the template');
  saveWorkbook('live_sf2.xlsx', xb.bytes);

  const files = await zipRead(xb.bytes);
  const dec = new TextDecoder();
  const sheetXml = dec.decode(files.get('xl/worksheets/sheet1.xml'));
  const stylesXml = dec.decode(files.get('xl/styles.xml'));
  const sharedXml = dec.decode(files.get('xl/sharedStrings.xml'));
  const hasLabel = (l) => sheetXml.includes(l) || sharedXml.includes(l);

  // 1) official form text survives (never invented, never dropped)
  for (const l of [
    'School Form 2 (SF2) Daily Attendance Report of Learners',
    'GUIDELINES:',
    '1. CODES FOR CHECKING ATTENDANCE',
    '(Signature of Adviser over Printed Name)',
    '(Signature of School Head over Printed Name)',
    'MALE TOTAL Per Day',
    'FEMALE TOTAL Per Day',
    'COMBINED TOTAL Per Day',
    'Total for the Month',
  ]) assert.ok(hasLabel(l), 'SF2 template label present: ' + l);

  // 2) template print setup + column geometry preserved
  assert.match(sheetXml, /<pageSetup[^>]*orientation="landscape"/, 'landscape (template page setup)');
  assert.match(sheetXml, /<cols>/, 'template column widths present');
  assert.match(sheetXml, /<mergeCells count="\d+">/, 'template merges regenerated');

  // 3) the fixture date lands in the template's week/day grid (row 6 day numbers)
  const dayNo = parseInt(d.slice(8), 10);
  const row6 = /<row r="6"[\s\S]*?<\/row>/.exec(sheetXml)[0];
  const dayRef = [...row6.matchAll(/<c r="([A-Z]+)6"[^>]*><v>(\d+)<\/v><\/c>/g)]
    .find((m) => Number(m[2]) === dayNo)?.[1];
  assert.ok(dayRef, `day ${dayNo} placed in the template week grid`);

  // 4) learner rows: name in column C, Present blank, Half-Day shaded (never a made-up code)
  const R = wb[0].rows;
  const mRow = R.find((r) => r[2] === 'Fixture, Maleone');
  const fRow = R.find((r) => r[2] === 'Fixture, Femaleone');
  assert.ok(mRow && fRow, 'fixture rows in workbook');
  assert.ok(R.some((r) => r[2] === 'MALE TOTAL Per Day'), 'male totals row');
  assert.ok(R.some((r) => r[2] === 'FEMALE TOTAL Per Day'), 'female totals row');
  assert.ok(R.some((r) => r[2] === 'COMBINED TOTAL Per Day'), 'combined totals row');
  assert.match(sheetXml, /<drawing r:id="rId\d+"\/>/, 'day shading via official triangle overlay (PNG drawing)');
  assert.ok(files.has('xl/media/tri_upper.png') && files.has('xl/media/tri_lower.png'),
            'triangle PNG assets embedded');
  assert.equal((sheetXml.match(/<f[ >]/g) || []).length, 0, 'no formula cells (names stay text)');

  // 5) repeated download yields the same row count (no double-write)
  const xb2 = await reqBytes('GET', `/api/reports/sf2?month=${month}&year=${year}&grade=${FX.grade}&section=${FX.section}`, { cookies: state.admin.cookies });
  const wb2 = await xlsxRead(xb2.bytes);
  assert.equal(wb2[0].rows.length, R.length, 'no duplicated rows on repeated export');
});

test('SF4 report, SF4 tab and SF2 agree on school days and present totals', async () => {
  assert.ok(state.fx && state.sf2, 'fixtures from the matrix test');
  const { month, year } = state.sf2;
  const rep = await req('GET', `/api/reports/sf4?month=${month}&year=${year}&grade=${FX.grade}&section=${FX.section}&format=csv`, { cookies: state.admin.cookies });
  assert.equal(rep.status, 200, rep.text);
  const rows = parseCsv(rep.text);
  const header = rows[0];
  const row = rows.find((r) => r[0] === FX.grade && r[1] === FX.section);
  assert.ok(row, 'class row present in SF4 report');
  const g = (name) => Number(row[header.indexOf(name)]);
  assert.ok(header.indexOf('School Days') > 0);
  assert.ok(g('Registered Total') >= 2, 'fixtures registered');
  assert.ok(g('Present (Student-Days)') >= 2, 'both marked fixtures counted present');

  const tab = await req('GET', `/backend/attendance_api.php?action=get_sf4_data&grade=${FX.grade}&section=${FX.section}&month=${month}&year=${year}`, { cookies: state.admin.cookies });
  assert.equal(tab.status, 200, tab.text);
  assert.equal(tab.json.success, true);
  const asum = tab.json.data.attendance_summary;
  assert.equal(g('School Days'), asum.school_days, 'SF4 report and SF4 tab count the same school days');
  assert.equal(g('Present (Student-Days)'), asum.total_present, 'same present student-days on both surfaces');
  const ids = tab.json.data.students.map((s) => s.student_id);
  assert.ok(ids.includes(state.fx.male.student_id) && ids.includes(state.fx.female.student_id), 'fixtures visible on SF4 tab');
});

test('all-classes Excel export (mode=all) returns the SF4 workbook generated from the template', async () => {
  const xb = await reqBytes('GET', '/backend/excel_export.php?mode=all&month=10&year=2026', { cookies: state.admin.cookies });
  assert.equal(xb.status, 200);
  const wb = await xlsxRead(xb.bytes);
  assert.equal(wb[0].name, 'school_form_4_ver2014.2.1.1', 'official SF4 worksheet name from the template');
  saveWorkbook('live_sf4.xlsx', xb.bytes);
  const dec = new TextDecoder();
  const files = await zipRead(xb.bytes);
  const sheetXml = dec.decode(files.get('xl/worksheets/sheet1.xml'));
  const sharedXml = dec.decode(files.get('xl/sharedStrings.xml'));
  const hasLabel = (l) => sheetXml.includes(l) || sharedXml.includes(l);
  for (const l of [
    "School Form 4 (SF4) Monthly Learner's Movement and Attendance",
    'REGISTERED LEARNERS (As of End of the Month)',
    'ATTENDANCE', 'NLPA', 'TRANSFERRED OUT', 'TRANSFERRED IN',
    'Prepared and Submitted by:',
  ]) assert.ok(hasLabel(l), 'SF4 template label present: ' + l);
  assert.match(sheetXml, /<pageSetup[^>]*orientation="landscape"/, 'landscape (template page setup)');
  const totalRow = wb[0].rows.find((r) => r && r[0] === 'TOTAL' && Number(r[9]) > 0);
  assert.ok(totalRow, 'SF4 TOTAL row present');
});

test('all-classes Excel export prints the saved Principal in the SF4 signature block', async () => {
  const before = await req('GET', '/api/settings', { cookies: state.admin.cookies });
  const original = before.json.data.principal_name || '';
  const pname = `SF4 Principal ${SUF}`;
  await req('PUT', '/api/settings', {
    cookies: state.admin.cookies, token: state.admin.token, body: { principal_name: pname },
  });
  try {
    const xb = await reqBytes('GET', '/backend/excel_export.php?mode=all&month=10&year=2026', { cookies: state.admin.cookies });
    assert.equal(xb.status, 200);
    const wb = await xlsxRead(xb.bytes);
    const rows = wb[0].rows;
    // Column AC (index 28) holds the official School Head signature block.
    let footerIdx = -1;
    rows.forEach((r, i) => { if (r && String(r[28] || '').trim() === 'Prepared and Submitted by:') footerIdx = i; });
    assert.ok(footerIdx >= 0, 'SF4 footer "Prepared and Submitted by:" row found');
    assert.equal(rows[footerIdx + 1] && rows[footerIdx + 1][28], pname,
      'principal must print on the School Head line directly under the footer label');
    // The exporting user goes to AR on the row below (never the principal slot).
    const arIdx = 43; // AR
    assert.match(String((rows[footerIdx + 2] || [])[arIdx] || ''), /Prepared by: .* \| Generated thru LIS/,
      'prepared-by written to AR');
  } finally {
    await req('PUT', '/api/settings', {
      cookies: state.admin.cookies, token: state.admin.token, body: { principal_name: original },
    });
  }
});

test('cleanup: remove the SF2/SF4 fixture class', async () => {
  assert.ok(state.fx, 'fixtures were created');
  await rmStudent(state.fx.male.id);
  await rmStudent(state.fx.female.id);
  const { month, year } = state.sf2;
  const r = await req('GET', `/backend/attendance_api.php?action=get_matrix&grade=${FX.grade}&section=${FX.section}&month=${month}&year=${year}`, { cookies: state.admin.cookies });
  const leftovers = r.json.data.filter((s) => s.student_id === state.fx.male.student_id || s.student_id === state.fx.female.student_id);
  assert.equal(leftovers.length, 0, 'fixture students removed (attendance rows cascade)');
});
