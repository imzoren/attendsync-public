/**
 * Controlled attendance-workflow rehearsal against a PRIVATE local Worker + D1.
 * Never targets production unless API_BASE is explicitly set to it — and this
 * harness refuses to run against the deployed production hostname so an
 * operator cannot mistake a rehearsal for the live workflow.
 *
 * It widens the local Time-In and Time-Out windows to 00:00–23:59 (local D1
 * only, disposable) so the full Time-In -> Time-Out cycle can be exercised
 * without waiting for the bell.
 *
 *   $env:API_BASE="http://127.0.0.1:8797"; node tools/attendance-rehearsal.mjs
 */
const BASE = (process.env.API_BASE || 'http://127.0.0.1:8797').replace(/\/+$/, '');
if (/workers\.dev|attendsync-api\./i.test(BASE)) {
  console.error('Refusing to run: this rehearsal is for an isolated local Worker only.');
  process.exit(2);
}
const TIMEOUT = 90000;
const nowMs = () => Date.now();

const cookies = new Map();
function cookieHeader() {
  return [...cookies.values()].map((c) => c.split(';')[0]).join('; ');
}
function store(res) {
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of sc) {
    const [pair] = c.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), c);
  }
}
async function req(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(cookieHeader() ? { cookie: cookieHeader() } : {}),
      ...(token ? { 'X-CSRF-Token': token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  store(res);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}
const log = (label, obj) => { console.log(`\n=== ${label} ===`); console.log(JSON.stringify(obj, null, 2)); };
const out = {};

// ---- login (admin) ---------------------------------------------------------
const login = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'TestPass123!' } });
const csrf = login.json?.data?.csrf_token;
log('login', { status: login.status, csrf_issued: !!csrf, role: login.json?.data?.user?.role });
if (login.status !== 200 || !csrf) { console.error('admin login failed'); process.exit(1); }
out.login = login.status;

// ---- widen local windows (disposable local D1 only) -------------------------
const save = await req('/api/settings', {
  method: 'PUT', token: csrf,
  body: {
    enable_afternoon: '0',
    time_in_start: '00:00', time_in_end: '23:59',
    time_out_start: '00:00', time_out_end: '23:59',
    late_threshold: '00:01',
  },
});
log('settings widened', { status: save.status, saved: save.json?.data?.saved });
out.settings = save.status;

// ---- create a dedicated synthetic test student ------------------------------
const stamp = String(nowMs()).slice(-6);
const create = await req('/api/students', {
  method: 'POST', token: csrf,
  body: {
    school_id: `ASNHS-2026-${stamp}`,
    first_name: 'Pilot', middle_name: 'QA', last_name: 'Teststudent',
    gender: 'Male', grade: '7', section: 'A', birthdate: '2012-03-04',
    guardian_name: 'Pilot QA Guardian', guardian_relationship: 'Mother', guardian_contact: '09170000001',
    enrollment_type: 'new', status: 'Active',
  },
});
const student = create.json?.data;
log('test student created', { status: create.status, student_id: student?.student_id, qr: student?.qr_code ? `${String(student.qr_code).slice(0, 6)}…` : null });
if (create.status !== 201 || !student?.student_id) { console.error('student create failed', create.text); process.exit(1); }
out.student_id = student.student_id;

// ---- scan 1: Time In --------------------------------------------------------
const scan1 = await req('/api/attendance/scan', { method: 'POST', token: csrf, body: { qr_code: student.qr_code, source: 'test' } });
log('scan 1 (Time In)', { status: scan1.status, type: scan1.json?.type, session: scan1.json?.session,
  result_status: scan1.json?.data?.status, success: scan1.json?.success, time_in: scan1.json?.data?.time_in,
  telegram_sent: scan1.json?.data?.telegram_sent });
out.scan1 = { status: scan1.status, type: scan1.json?.type, att_status: scan1.json?.data?.status, telegram_sent: scan1.json?.data?.telegram_sent };

// ---- scan 2: Time Out (Time-Out window opened) ------------------------------
const scan2 = await req('/api/attendance/scan', { method: 'POST', token: csrf, body: { qr_code: student.qr_code, source: 'test' } });
log('scan 2 (Time Out)', { status: scan2.status, type: scan2.json?.type, success: scan2.json?.success,
  time_out: scan2.json?.data?.time_out, telegram_sent: scan2.json?.data?.telegram_sent });
out.scan2 = { status: scan2.status, type: scan2.json?.type, telegram_sent: scan2.json?.data?.telegram_sent };

// ---- scan 3: already completed (duplicate prevention) ------------------------
const scan3 = await req('/api/attendance/scan', { method: 'POST', token: csrf, body: { qr_code: student.qr_code, source: 'test' } });
log('scan 3 (duplicate / already completed)', { status: scan3.status, success: scan3.json?.success, message: scan3.json?.message });
out.scan3 = { status: scan3.status, success: scan3.json?.success, message: scan3.json?.message };

// ---- audit trail -------------------------------------------------------------
const audit = await req('/api/audit/scans?limit=8', { token: csrf });
const rows = audit.json?.data ?? audit.json ?? [];
const mine = rows.filter((r) => String(r.student_code || '').startsWith('STU-'));
log('audit scans (recent)', mine.slice(0, 5).map((r) => ({ result: r.result, session: r.session, scanned_at: r.scanned_at, user: r.scanned_by_user_id })));
out.audit = mine.slice(0, 5).map((r) => r.result);

// ---- dashboard + reports reflect the same result -----------------------------
const dash = await req('/api/dashboard/stats', { token: csrf });
log('dashboard stats', { status: dash.status, attendance_today: dash.json?.data?.attendance_today, is_school_day: dash.json?.data?.is_school_day });
out.dashboard = dash.json?.data?.attendance_today ?? null;

const attLog = await req(`/api/attendance/log?student_id=${encodeURIComponent(student.student_id)}&limit=5`, { token: csrf });
log('attendance log', { status: attLog.status, body: JSON.stringify(attLog.json).slice(0, 600) });
out.log_status = attLog.status;

const sf4 = await req(`/api/reports/sf4?grade=7&section=A&month=${new Date().getMonth() + 1}&year=${new Date().getFullYear()}`, { token: csrf });
log('sf4 report', { status: sf4.status, body: JSON.stringify(sf4.json).slice(0, 400) });
out.sf4_status = sf4.status;

console.log('\n=== SUMMARY ===');
console.log(JSON.stringify(out, null, 2));
