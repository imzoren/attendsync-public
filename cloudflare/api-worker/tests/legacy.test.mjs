/**
 * Live tests for the legacy `backend/*.php` compatibility layer.
 * These assert the PHP-shaped envelopes the shipped frontend expects, so the
 * existing UI keeps working against the Cloudflare Worker unchanged.
 *
 *   $env:API_BASE="https://attendsync-api.mondigozoren6.workers.dev"
 *   node --test tests/legacy.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const STAGING_BASE = 'https://attendsync-api-staging.mondigozoren6.workers.dev';
const BASE = (process.env.API_BASE || STAGING_BASE).replace(/\/+$/, '');
// Live legacy tests write data. Never let an accidental default hit production.
if (/attendsync-api\./.test(BASE) && !process.env.ALLOW_PROD_TESTS) {
  throw new Error(`Refusing to run legacy tests against production (${BASE}). ` +
    'Use staging (default), or set ALLOW_PROD_TESTS=1 to override.');
}
const PW = 'TestPass123!';
const state = {};

async function req(method, path, { body, token, cookies, raw } = {}) {
  const headers = {};
  if (cookies) headers.Cookie = cookies;
  if (token) headers['X-CSRF-Token'] = token;
  let payload;
  if (raw !== undefined) { payload = raw; headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const res = await fetch(`${BASE}${path}`, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  const text = await res.text();
  let json = null;
  if (ct.includes('json')) { try { json = JSON.parse(text); } catch { /* ignore */ } }
  return { status: res.status, json, text, headers: res.headers };
}
const cookieFrom = (r) => (/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1];

/** Current Asia/Manila wall clock, computed client-side (UTC+8, no DST). */
function manilaMinutes() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return parseInt(p.hour, 10) * 60 + parseInt(p.minute, 10);
}
const hm = (m) => {
  const v = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
};

// ---------------------------------------------------------------- static app
test('the shipped frontend is served by the Worker', async () => {
  const home = await req('GET', '/index.html');
  assert.equal(home.status, 200);
  assert.match(home.text, /Attendance Monitoring System/i);
  assert.match(home.text, /js\/core\/config\.js/);
  const cfg = await req('GET', '/js/core/config.js');
  assert.equal(cfg.status, 200);
  assert.match(cfg.text, /APP\.BACKEND/);
  const page = await req('GET', '/pages/students.html');
  assert.equal(page.status, 200);
  const login = await req('GET', '/login.html');
  assert.equal(login.status, 200);
});

// ---------------------------------------------------------------- auth
test('legacy login.php returns data.<user fields> + data.csrf_token', async () => {
  const r = await req('POST', '/backend/login.php', { body: { username: 'admin', password: PW } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.success, true);
  assert.equal(r.json.data.role, 'Administrator');
  assert.equal(r.json.data.username, 'admin');
  assert.ok(r.json.data.full_name, 'full_name is required by the frontend');
  assert.ok(r.json.data.csrf_token);
  state.cookies = `as_session=${cookieFrom(r)}`;
  state.token = r.json.data.csrf_token;
});

test('legacy login.php rejects bad credentials with a message', async () => {
  const r = await req('POST', '/backend/login.php', { body: { username: 'admin', password: 'nope' } });
  assert.equal(r.status, 401);
  assert.equal(r.json.success, false);
  assert.match(r.json.message, /Invalid username or password/);
});

test('legacy csrf_token.php returns a top-level csrf_token', async () => {
  const r = await req('GET', '/backend/csrf_token.php', { cookies: state.cookies });
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.ok(r.json.csrf_token.length > 8);
});

test('legacy stores a Guard session for RBAC checks', async () => {
  const r = await req('POST', '/backend/login.php', { body: { username: 'guard1', password: PW } });
  assert.equal(r.status, 200, r.text);
  state.guard = { cookies: `as_session=${cookieFrom(r)}`, token: r.json.data.csrf_token };
});

test('legacy endpoints reject unauthenticated access', async () => {
  const r = await req('GET', '/backend/students.php');
  assert.equal(r.status, 401);
  assert.equal(r.json.success, false);
});

test('legacy mutating calls without the CSRF header are rejected', async () => {
  const r = await req('POST', '/backend/settings_api.php?action=save', { cookies: state.cookies, body: { school_name: 'x' } });
  assert.equal(r.status, 403);
  assert.match(r.json.message, /CSRF/);
});

// ---------------------------------------------------------------- students
test('students.php returns data + pagination + filters (PHP shape)', async () => {
  const r = await req('GET', '/backend/students.php?page=1&limit=5', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.success, true);
  assert.ok(Array.isArray(r.json.data));
  assert.ok(r.json.pagination);
  assert.equal(typeof r.json.pagination.page, 'number');
  assert.equal(typeof r.json.pagination.total, 'number');
  assert.ok(r.json.pagination.total_pages !== undefined);
  assert.ok(r.json.filters);
  assert.ok(r.json.debug);
  const s = r.json.data[0];
  for (const k of ['id', 'student_id', 'school_id', 'first_name', 'last_name', 'full_name', 'grade', 'section', 'qr_code', 'student_qr_path', 'guardian_qr_path', 'telegram_status', 'has_telegram']) {
    assert.ok(k in s, `students.php row is missing ${k}`);
  }
});

test('students.php?action=get_count returns {data:{total,active,inactive}}', async () => {
  const r = await req('GET', '/backend/students.php?action=get_count', { cookies: state.cookies });
  assert.equal(r.status, 200);
  assert.equal(typeof r.json.data.total, 'number');
  assert.equal(typeof r.json.data.active, 'number');
  assert.equal(typeof r.json.data.inactive, 'number');
});

test('students.php?action=print returns data + count with full_name', async () => {
  const r = await req('GET', '/backend/students.php?action=print', { cookies: state.cookies });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.json.data));
  assert.equal(typeof r.json.count, 'number');
});

test('student_stats.php returns by_grade/by_status/by_gender', async () => {
  const r = await req('GET', '/backend/student_stats.php', { cookies: state.cookies });
  assert.equal(r.status, 200);
  assert.equal(typeof r.json.data.total, 'number');
  assert.ok(Array.isArray(r.json.data.by_grade));
  assert.ok(Array.isArray(r.json.data.by_status));
  assert.ok(Array.isArray(r.json.data.by_gender));
});

test('student_api.php list/get/update round-trip', async () => {
  const list = await req('GET', '/backend/student_api.php?action=list&limit=100', { cookies: state.cookies });
  assert.equal(list.status, 200, list.text);
  assert.ok(Array.isArray(list.json.data));
  assert.equal(typeof list.json.total, 'number');
  // Update validates the MERGED record (existing + patch): pick a student
  // whose stored record is valid (some seeded rows lack guardian_contact).
  const id = (list.json.data.find((s) => s.guardian_contact) || list.json.data[0]).id;

  const get = await req('GET', `/backend/student_api.php?action=get&id=${id}`, { cookies: state.cookies });
  assert.equal(get.status, 200, get.text);
  assert.equal(get.json.success, true);
  assert.ok(get.json.data.id === id || get.json.data.student?.id === id);

  const upd = await req('POST', `/backend/student_api.php?action=update&id=${id}`, {
    cookies: state.cookies, token: state.token, body: { remarks: `legacy-${Date.now()}` },
  });
  assert.equal(upd.status, 200, upd.text);
  assert.equal(upd.json.success, true);
});

// ---------------------------------------------------------------- attendance
test('attendance_api.php get_grades / get_sections return plain string arrays', async () => {
  // Deterministic fixture: guarantee a grade-7/A student exists (staging
  // hygiene may have removed ambient fixtures). Critical remediation 2026-12-15.
  {
    const probe = await req('GET', '/api/students?grade=7&section=A&limit=1', { cookies: state.cookies });
    if (!probe.json?.data?.students?.length) {
      const suffix = String(Date.now()).slice(-6);
      const created = await req('POST', '/api/students', {
        cookies: state.cookies, token: state.token,
        body: { school_id: `ASNHS-2026-${suffix}`, first_name: 'Legacyfix', last_name: 'Sevenay', gender: 'Male', grade: '7', section: 'A', birthdate: '2010-01-02', guardian_name: 'Legacy Guard', guardian_relationship: 'Mother', guardian_contact: '09171234567' },
      });
      assert.equal(created.status, 201, created.text);
    }
  }
  const g = await req('GET', '/backend/attendance_api.php?action=get_grades', { cookies: state.cookies });
  assert.equal(g.status, 200, g.text);
  assert.ok(Array.isArray(g.json.data));
  assert.ok(g.json.data.includes('7'));

  const s = await req('GET', '/backend/attendance_api.php?action=get_sections&grade=7', { cookies: state.cookies });
  assert.equal(s.status, 200);
  assert.ok(Array.isArray(s.json.data));
  assert.ok(s.json.data.includes('A'));

  const bad = await req('GET', '/backend/attendance_api.php?action=get_sections', { cookies: state.cookies });
  assert.equal(bad.json.success, false);
  assert.match(bad.json.message, /Grade is required/);
});

test('attendance_api.php get_matrix enforces required grade/section', async () => {
  const r = await req('GET', '/backend/attendance_api.php?action=get_matrix&month=11&year=2026', { cookies: state.cookies });
  assert.equal(r.json.success, false);
  assert.match(r.json.message, /Grade and section are required|required/i);
  const okr = await req('GET', '/backend/attendance_api.php?action=get_matrix&month=11&year=2026&grade=7&section=A', { cookies: state.cookies });
  assert.equal(okr.status, 200, okr.text);
  assert.equal(okr.json.success, true);
});

test('attendance_api.php get_range returns data + count', async () => {
  const r = await req('GET', '/backend/attendance_api.php?action=get_range&start=2026-11-01&end=2026-11-30', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.json.data));
  assert.equal(r.json.count, r.json.data.length);
});

test('attendance_api.php default POST scans via student_id (QR payload)', async () => {
  // Deterministic: configure a Time-In window that covers "now" for the scan,
  // then restore. Canonical behaviour refuses scans outside a session window.
  const N = manilaMinutes();
  if (N < 60 || N > 1380) return;
  const orig = (await req('GET', '/backend/settings_api.php?action=get', { cookies: state.cookies })).json.data;
  const save = (p) => req('POST', '/backend/settings_api.php?action=save', {
    cookies: state.cookies, token: state.token, body: p,
  });
  const suf = String(Date.now()).slice(-4);
  let target = null;
  try {
    const created = await req('POST', '/api/students', {
      cookies: state.cookies, token: state.token,
      body: {
        school_id: `ASNHS-2026-7${suf}`, first_name: 'Legacy', last_name: 'Scanq',
        gender: 'Male', grade: '7', section: 'A', birthdate: '2010-01-02',
        guardian_name: 'Legacy Guard', guardian_relationship: 'Mother', guardian_contact: '09171234567',
      },
    });
    assert.equal(created.status, 201, created.text);
    target = created.json.data;

    await save({
      enable_afternoon: '0',
      time_in_start: hm(N - 3), time_in_end: hm(N + 1),
      time_out_start: hm(N + 2), time_out_end: hm(N + 30),
    });

    const r = await req('POST', '/backend/attendance_api.php', {
      cookies: state.cookies, token: state.token,
      body: { student_id: target.student_id, scanner_source: 'legacy_test' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.success, true, r.text);
    assert.equal(r.json.type, 'time_in');
    assert.ok(['Present', 'Late'].includes(r.json.data.status));
    assert.ok(r.json.data.student_name, 'scan payload must carry student_name');
  } finally {
    await save({
      enable_afternoon: orig.enable_afternoon,
      time_in_start: orig.time_in_start, time_in_end: orig.time_in_end,
      time_out_start: orig.time_out_start, time_out_end: orig.time_out_end,
    });
    if (target) {
      await req('DELETE', `/api/students/${target.id}`, { cookies: state.cookies, token: state.token });
    }
  }
});

test('attendance_stats.php default returns the canonical stat keys', async () => {
  const r = await req('GET', '/backend/attendance_stats.php', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  for (const k of ['total_students', 'today_present', 'today_late', 'today_absent', 'today_no_record', 'is_school_day', 'day_finalized', 'has_records', 'sessions']) {
    assert.ok(k in r.json.data, `attendance_stats.php data is missing ${k}`);
  }
  assert.ok(r.json.date);
  assert.ok('filters' in r.json);
});

test('attendance_stats.php?action=get_report returns students + stats', async () => {
  const r = await req('GET', '/backend/attendance_stats.php?action=get_report&date=2026-11-10', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.json.data.students));
  assert.ok(r.json.data.stats);
  assert.equal(typeof r.json.data.stats.total, 'number');
});

test('attendance_stats.php?action=get_chart_data returns daily_attendance', async () => {
  const r = await req('GET', '/backend/attendance_stats.php?action=get_chart_data&start_date=2026-11-01&end_date=2026-11-30', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.json.data.daily_attendance));
});

test('attendance_log.php log + stats return the legacy envelopes', async () => {
  const log = await req('GET', '/backend/attendance_log.php?action=log&period=month', { cookies: state.cookies });
  assert.equal(log.status, 200, log.text);
  assert.ok(Array.isArray(log.json.data));
  assert.equal(typeof log.json.total, 'number');
  assert.equal(log.json.period, 'month');
  assert.ok(log.json.start_date && log.json.end_date);
  if (log.json.data.length) {
    const row = log.json.data[0];
    for (const k of ['student_id', 'student_name', 'grade', 'section', 'morning', 'afternoon', 'daily_status', 'scanner_source']) {
      assert.ok(k in row, `attendance_log row is missing ${k}`);
    }
    assert.ok('time_in' in row.morning && 'status' in row.morning);
  }

  const stats = await req('GET', '/backend/attendance_log.php?action=stats&period=month', { cookies: state.cookies });
  assert.equal(stats.status, 200, stats.text);
  assert.ok(stats.json.data);
  for (const k of ['present', 'late', 'time_out', 'missing_time_out', 'total_scans', 'total_students', 'sessions', 'absent', 'last_scan']) {
    assert.ok(k in stats.json.data, `attendance_log stats is missing ${k}`);
  }
  assert.equal(typeof stats.json.data.total_students, 'number');
  assert.equal(typeof stats.json.data.total_scans, 'number');
  assert.equal(typeof stats.json.data.sessions, 'object');
  assert.ok(stats.json.period === 'month');
});

// ---------------------------------------------------------------- notifications
test('notifications_api.php returns the four legacy shapes', async () => {
  const c = await req('GET', '/backend/notifications_api.php?action=get_count', { cookies: state.cookies });
  assert.equal(c.status, 200);
  assert.equal(typeof c.json.count, 'number');
  assert.equal(typeof c.json.unread, 'number');

  const l = await req('GET', '/backend/notifications_api.php?action=get_notifications&limit=5', { cookies: state.cookies });
  assert.equal(l.status, 200);
  assert.ok(Array.isArray(l.json.data));
  assert.equal(typeof l.json.unread_count, 'number');
  assert.equal(typeof l.json.total, 'number');
  assert.equal(l.json.limit, 5);
  assert.equal(l.json.offset, 0);

  const all = await req('POST', '/backend/notifications_api.php?action=mark_all_read', { cookies: state.cookies, token: state.token, body: {} });
  assert.equal(all.status, 200, all.text);
  assert.equal(all.json.success, true);
  assert.equal(typeof all.json.updated, 'number');
});

// ---------------------------------------------------------------- users/settings
test('user_api.php list returns data + total with display fields', async () => {
  const r = await req('GET', '/backend/user_api.php?action=list', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.json.data));
  assert.equal(typeof r.json.total, 'number');
});

test('settings_api.php get/save round-trips in the legacy envelope', async () => {
  const g = await req('GET', '/backend/settings_api.php?action=get', { cookies: state.cookies });
  assert.equal(g.status, 200, g.text);
  assert.equal(g.json.success, true);
  assert.ok(g.json.data?.school_name);

  const marker = `legacy-${Date.now()}`;
  const s = await req('POST', '/backend/settings_api.php?action=save', {
    cookies: state.cookies, token: state.token, body: { legacy_marker: marker },
  });
  assert.equal(s.status, 200, s.text);
  assert.equal(s.json.success, true);
  const g2 = await req('GET', '/backend/settings_api.php?action=get', { cookies: state.cookies });
  assert.equal(g2.json.data.legacy_marker, marker);
});

test('risk_api.php read endpoints respond with the legacy envelope', async () => {
  for (const a of ['get_risk_summary', 'get_students_risk', 'get_risk_alerts', 'get_risk_config', 'get_risk_analytics']) {
    const r = await req('GET', `/backend/risk_api.php?action=${a}`, { cookies: state.cookies });
    assert.equal(r.status, 200, `${a}: ${r.text}`);
    assert.equal(r.json.success, true, `${a} failed`);
  }
});

test('approval_api.php get_requests returns data + total', async () => {
  const r = await req('GET', '/backend/approval_api.php?action=get_requests&limit=9999&offset=0', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.success, true);
  assert.ok(r.json.data);
  assert.equal(typeof r.json.total, 'number');
});

// ---------------------------------------------------------------- media
test('serve_qr.php renders an SVG QR for a student', async () => {
  const students = await req('GET', '/backend/students.php?limit=1', { cookies: state.cookies });
  const sid = students.json.data[0].student_id;
  const r = await req('GET', `/backend/serve_qr.php?f=student_${sid}.png`, { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers.get('content-type'), /image\/svg\+xml/);
  assert.match(r.text, /<svg/);
});

test('unimplemented legacy endpoints return an honest 501', async () => {
  const r = await req('GET', '/backend/does_not_exist.php', { cookies: state.cookies });
  assert.equal(r.status, 501);
  assert.equal(r.json.success, false);
  assert.equal(r.json.code, 'NOT_IMPLEMENTED');
});

test('destructive settings actions require the exact confirmation phrase', async () => {
  const noConfirm = await req('POST', '/backend/settings_api.php?action=clear_student_data', { cookies: state.cookies, token: state.token, body: { scope: 'all' } });
  assert.equal(noConfirm.status, 200);
  assert.equal(noConfirm.json.success, false);
  assert.match(noConfirm.json.message, /CLEAR STUDENTS/);
});

test('settings_api.php preview_clear_student_data counts the scope', async () => {
  const r = await req('POST', '/backend/settings_api.php?action=preview_clear_student_data', { cookies: state.cookies, token: state.token, body: { scope: 'all' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.success, true);
  assert.equal(typeof r.json.data.student_count, 'number');
  assert.ok(r.json.data.student_count >= 1);
});

test('settings_api.php backup streams a ZIP archive', async () => {
  const r = await req('POST', '/backend/settings_api.php?action=backup', { cookies: state.cookies, token: state.token, body: {} });
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers.get('content-type'), /application\/zip/);
  assert.match(r.headers.get('content-disposition'), /AttendSync_Backup_.*\.zip/);
  assert.equal(r.text.slice(0, 2), 'PK', 'ZIP local-file-header magic');
});

test('attendance_api.php get_sf4_data is Administrator-only and returns the form data', async () => {
  const denied = await req('GET', '/backend/attendance_api.php?action=get_sf4_data&grade=7&section=A', { cookies: state.guard.cookies });
  assert.equal(denied.status, 403);
  // Guard is refused at the least-privilege allowlist before the handler;
  // either refusal message proves the 403 (stabilization 2026-12-15).
  assert.match(denied.json.message, /Administrators only|Guard accounts/);

  const r = await req('GET', '/backend/attendance_api.php?action=get_sf4_data&grade=7&section=A&month=11&year=2026', { cookies: state.cookies });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.success, true);
  for (const k of ['students', 'summary', 'class_info', 'attendance_summary', 'all_sections', 'is_day_finalized']) {
    assert.ok(k in r.json.data, `get_sf4_data is missing ${k}`);
  }
  assert.ok(Array.isArray(r.json.data.students));
  const s = r.json.data.students[0];
  for (const k of ['id', 'student_id', 'name', 'grade', 'section', 'gender', 'status', 'present_count', 'absent_count']) {
    assert.ok(k in s, `SF4 student row is missing ${k}`);
  }
  for (const k of ['school_days', 'total_present', 'total_absent', 'present', 'late', 'half_day', 'absent', 'excused', 'no_record', 'active_students', 'percentage', 'daily_average']) {
    assert.ok(k in r.json.data.attendance_summary, `attendance_summary is missing ${k}`);
  }
});

test('import_students.php get_pending_error returns a single record', async () => {
  const r = await req('GET', '/backend/import_students.php?action=get_pending_error&id=999999', { cookies: state.cookies });
  assert.equal(r.status, 404);
  assert.equal(r.json.success, false);
});

test('legacy logout.php clears the cookie', async () => {
  const r = await req('POST', '/backend/logout.php', { cookies: state.cookies, token: state.token, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.success, true);
  assert.match(r.headers.get('set-cookie') || '', /as_session=;/);
});
