/**
 * Legacy PHP compatibility layer
 * =====================================================================
 * The shipped AttendSync frontend (index.html + pages/*.html + js/**) talks to
 * `backend/<file>.php?action=...` and expects the PHP JSON envelopes
 * ({success, data, ...}).  This module keeps that frontend working unchanged by
 * dispatching the legacy (file, action) surface onto the Cloudflare-native
 * handlers in src/handlers/*.
 *
 * Rules:
 *   * Nothing is faked. Endpoints with no implementation return 501 with an
 *     explicit message (never `{success:true}`).
 *   * CSRF is enforced for state-changing methods, exactly like the PHP
 *     `requireCsrfToken()`, using the same `X-CSRF-Token` header the frontend
 *     already sends.
 *   * Response envelopes mirror the PHP top-level keys (see
 *     cloudflare/LEGACY_ENDPOINT_MATRIX.md).
 */
import { readSession, json, manilaNow, manilaToday, settingsMap, all, one, addDays, toCsv, requireAdmin, isValidDate, run, chunkArray, attendanceSettingsFragment, signAttendanceQr } from './core.js';
import { computeDailyAttendance, monthAttendanceSummary, mergeDailyStatus, isSchoolDay, makeCalCache, isDayFinalized, sessionFinalizedState, sessionWindows, detectSessionForDate } from './attendance.js';
import { zipCreate } from './xlsx.js';
import { storageKind } from './storage.js';
import { handleLogin, handleLogout } from './auth.js';
import * as A from './handlers/academic.js';
import * as T from './handlers/attendance.js';
import { bumpAttendanceVersion, bumpAutomationVersions, cachedRead } from './cache.js';
import { recordUsage } from './metrics.js';
import * as W from './handlers/workflow.js';
import * as R from './handlers/reports.js';
import * as I from './handlers/integrations.js';
import * as M from './handlers/messages.js';
import { batchNotifyManualTransitions } from './notify.js';
import { resolveStudentGuardian, resolveStudentGuardiansBulk, ensureGuardianToken, ensureGuardianRegistrationToken } from './guardian.js';

// ---------------------------------------------------------------- utilities
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Normalise a handler result into {status, body} or a pass-through Response. */
async function normalize(result) {
  if (result instanceof Response) {
    const ct = result.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      let body = null;
      try { body = await result.clone().json(); } catch { body = null; }
      return { status: result.status, body };
    }
    return { status: result.status, passthrough: result };
  }
  return { status: 200, body: result };
}

/** `{success:true, data}` with extra top-level keys. */
function envelope(body, extra = {}) {
  if (!body || typeof body !== 'object') return json({ success: true, data: body, ...extra });
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    if (['success', 'data', 'message', 'errors'].includes(k)) continue;
    out[k] = v;
  }
  const success = body.success === undefined ? true : !!body.success;
  const payload = { success, ...(body.message ? { message: body.message } : {}), ...(body.errors ? { errors: body.errors } : {}), ...out, ...extra, data: body.data !== undefined ? body.data : undefined };
  if (payload.data === undefined) delete payload.data;
  return json(payload, 200);
}

/** Return a legacy-shaped error. */
function legacyError(status, message) {
  return json({ success: false, message }, status);
}

/** 501 with an explicit, honest message. */
function notImplemented(file, action) {
  return json({
    success: false,
    message: `${file}${action ? `?action=${action}` : ''} is not implemented on the Cloudflare backend yet.`,
    code: 'NOT_IMPLEMENTED',
  }, 501);
}

/** Build a url object for a handler from the legacy query string. */
function legacyUrl(request, file, overrides = {}) {
  const u = new URL(request.url);
  const sp = new URLSearchParams();
  for (const [k, v] of u.searchParams) sp.set(k, v);
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined || v === null || v === '') sp.delete(k);
    else sp.set(k, String(v));
  }
  return { searchParams: sp, pathname: `/backend/${file}` };
}

/**
 * Append every Set-Cookie header from `src` to `out`, one header at a time.
 * headers.get('set-cookie') JOINS multiple cookies with ", " - which browsers
 * cannot parse - so a response carrying both the __Host- session and the
 * legacy-cookie expiry would end up storing neither.
 */
function forwardSetCookies(out, src) {
  const h = src.headers;
  const cookies = typeof h.getSetCookie === 'function'
    ? h.getSetCookie()
    : (typeof h.getAll === 'function' ? h.getAll('Set-Cookie') : [h.get('set-cookie')].filter(Boolean));
  for (const c of cookies) out.headers.append('Set-Cookie', c);
}

/** Read a legacy request body as a plain object (JSON or urlencoded). */
async function legacyBody(request) {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return {};
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  try {
    // NEVER consume the original request body: downstream handlers (e.g. importStudents)
    // need to re-read raw JSON/form/multipart. Clone before parsing.
    if (ct.includes('application/json')) return (await request.clone().json()) || {};
    if (ct.includes('application/x-www-form-urlencoded')) {
      const text = await request.clone().text();
      const out = {};
      for (const [k, v] of new URLSearchParams(text)) out[k] = v;
      return out;
    }
    // Deployed frontend sends multipart/form-data (with file inputs); map the
    // string fields to a plain object. File inputs are intentionally excluded.
    // Use request.clone() so the original body stream remains available for
    // handlers that call request.formData() themselves.
    if (ct.includes('multipart/form-data')) {
      try {
        const fd = await request.clone().formData();
        const out = {};
        for (const [k, v] of fd.entries()) if (typeof v === 'string') out[k] = v;
        return out;
      } catch { /* fall through */ }
    }
  } catch { /* fall through */ }
  return {};
}

/** A synthetic Request carrying JSON so handlers that call request.json() work. */
function jsonRequest(origRequest, body) {
  return new Request(origRequest.url, {
    method: origRequest.method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
}

function likeEscape(v) { return String(v || '').replace(/[\\%_]/g, function (c) { return '\\' + c; }); }

async function extractManualPhoto(env, request, session, kind) {
  try {
    const ct = (request.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('multipart/form-data')) return null;
    const fd = await request.clone().formData();
    const photo = fd.get('student_photo');
    if (!photo || typeof photo === 'string' || !photo.size || photo.size <= 0) return null;
    const name = String(photo.name || 'photo');
    const ext = (name.split('.').pop() || '').toLowerCase();
    const type = String(photo.type || '').toLowerCase();
    if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) return null;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return null;
    const { putFile, safeKey, maxBytes } = await import('./storage.js');
    if (photo.size > maxBytes(env)) return null;
    const bytes = new Uint8Array(await photo.arrayBuffer());
    // basic signature check
    if (bytes.length < 4) return null;
    const ok = (ext === 'jpg' || ext === 'jpeg') ? (bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)
      : ext === 'png' ? (bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)
      : ext === 'webp' ? (bytes.length>=12&&bytes[0]===0x52&&bytes[1]===0x49&&bytes[2]===0x46&&bytes[3]===0x46&&bytes[8]===0x57&&bytes[9]===0x45&&bytes[10]===0x42&&bytes[11]===0x50)
      : false;
    if (!ok) return null;
    const key = safeKey('photo', kind + '-' + (session.uid || 'user'), name);
    await putFile(env, key, bytes, type, { uploaded_by: session.uid ?? null });
    return key;
  } catch { return null; }
}

const studentFullName = (r) => [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(' ').trim();

/** SF4 per-class form data (attendance_api.php?action=get_sf4_data). */
async function sf4Data(env, session, { grade, section, url }) {
  const nowStr = manilaNow().date;
  const month = parseInt(url.searchParams.get('month') || nowStr.slice(5, 7), 10);
  const year = parseInt(url.searchParams.get('year') || nowStr.slice(0, 4), 10);

  // Versioned KV cache (attendance:ver + 60 s TTL): the dashboard's class
  // overview polls this endpoint once per class per refresh for every open
  // dashboard. A hit costs zero D1 rows; any attendance write re-versions the
  // key. The fresh settings fingerprint invalidates immediately on settings
  // edits (even direct-SQL ones).
  const frag = await attendanceSettingsFragment(env.DB, ['school_year']);
  const payload = await cachedRead(env, 'sf4class', [grade, section, month, year, frag], async () => {
  const cfg = await settingsMap(env.DB);
  const afternoonEnabled = sessionWindows(cfg).afternoon.enabled;
  const sy = url.searchParams.get('school_year') || cfg.school_year || `${year}-${year + 1}`;
  const ym = `${year}-${String(month).padStart(2, '0')}`;

  const students = await all(env.DB,
    `SELECT id, student_id, first_name, middle_name, last_name, grade, section, status, notes, gender, birthdate, enrollment_type
       FROM students WHERE grade = ? AND section = ? ORDER BY last_name ASC, first_name ASC`, grade, section);
  const adviser = await one(env.DB,
    "SELECT id, first_name, last_name FROM users WHERE role = 'Teacher' AND grade = ? AND section = ? LIMIT 1", grade, section);
  const ids = students.map((s) => s.id);

  // Chunked IN-lists (D1 bind limit ~100) + lexical date range (index-usable).
  const monthStart = `${ym}-01`;
  const nextMonth = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  let rows = [];
  let lsRows = [];
  for (const chunk of chunkArray(ids, 90)) {
    const ph = chunk.map(() => '?').join(',');
    rows = rows.concat(await all(env.DB,
      `SELECT student_id, attendance_date, session, status FROM attendance
        WHERE attendance_date >= ? AND attendance_date < ? AND student_id IN (${ph})`, monthStart, nextMonth, ...chunk));
    lsRows = lsRows.concat(await all(env.DB,
      `SELECT student_id, status FROM learner_status WHERE school_year = ? AND student_id IN (${ph})`,
      sy, ...chunk));
  }
  const ls = {}; for (const r of lsRows) ls[r.student_id] = r.status;

  // Canonical school days for the month (same calendar source as SF2).
  const cache = makeCalCache();
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const schoolDays = [];
  for (let d = 1; d <= dim; d++) {
    const date = `${ym}-${String(d).padStart(2, '0')}`;
    if (await isSchoolDay(env.DB, date, cache)) schoolDays.push(date);
  }

  // Group the month's records per student per date.
  const byStudent = {};
  for (const id of ids) byStudent[id] = {};
  for (const r of rows) {
    if (!byStudent[r.student_id]) continue;
    (byStudent[r.student_id][r.attendance_date] ||= {})[r.session === 'afternoon' ? 'afternoon' : 'morning'] = r.status;
  }

  const totals = { present: 0, late: 0, half_day: 0, absent: 0, excused: 0, no_record: 0 };
  let totalPresent = 0, totalAbsent = 0, activeStudents = 0;
  const responseData = students.map((s) => {
    let presentCount = 0, absentCount = 0, excusedCount = 0;
    const studentDays = byStudent[s.id] || {};
    for (const date of schoolDays) {
      const day = studentDays[date];
      // CANONICAL RULE: only a date with REAL attendance rows can carry a
      // status. A missing record is NEVER Absent by itself — previously this
      // loop merged (null,null,finalized) for every empty past school day,
      // which fabricated an Absent for every student on every blank day and
      // made SF4 disagree wildly with the Dashboard. (Mirrors the PHP SF4
      // loop, which only iterates dates that have rows.)
      if (!day) continue;
      const finalized = isDayFinalized(cfg, date);
      const daily = mergeDailyStatus(day.morning ?? null, day.afternoon ?? null, finalized, afternoonEnabled, sessionFinalizedState(cfg, date));
      if (daily === 'Present') { totals.present++; presentCount++; }
      else if (daily === 'Late') { totals.late++; presentCount++; }
      else if (daily === 'Half-Day') { totals.half_day++; presentCount++; }
      else if (daily === 'Absent') { totals.absent++; absentCount++; }
      else if (daily === 'Excused') { totals.excused++; excusedCount++; }
    }
    // Unrecorded student-days (same formula as PHP getSF4Data): the month's
    // school days minus the days that produced a real status.
    totals.no_record += Math.max(0, schoolDays.length - (presentCount + absentCount + excusedCount));
    totalPresent += presentCount; totalAbsent += absentCount;
    if ((s.status || '') === 'Active') activeStudents++;
    return {
      id: s.id, student_id: s.student_id,
      name: [s.first_name, s.middle_name, s.last_name].filter(Boolean).join(' ').trim(),
      grade: s.grade, section: s.section, gender: s.gender,
      status: ls[s.id] || s.status, remarks: s.notes ?? null,
      enrollment_type: s.enrollment_type,
      present_count: presentCount, absent_count: absentCount,
    };
  });

  const summary = {
    total: students.length,
    male: students.filter((s) => s.gender === 'Male').length,
    female: students.filter((s) => s.gender === 'Female').length,
      enrollment_transfer: students.filter((s) => ['transfer', 'transferee', 'transfer in', 'transferred in'].includes(String(s.enrollment_type || '').toLowerCase().trim())).length,
      enrollment_new: students.filter((s) => String(s.enrollment_type || 'new').toLowerCase().trim() === 'new').length,
    active: students.filter((s) => (s.status || '') === 'Active').length,
    transferred: Object.values(ls).filter((v) => v === 'Transferred Out').length,
    nlpa: Object.values(ls).filter((v) => v === 'NLPA').length,
    dropped: Object.values(ls).filter((v) => v === 'Dropped').length,
  };

  const r2 = (n) => Math.round(n * 100) / 100;
  const transferredInMonth = students.filter((x) =>
    ['transfer', 'transferee', 'transfer in', 'transferred in'].includes(String(x.enrollment_type || '').toLowerCase().trim()) &&
    String(x.status || 'Active') === 'Active'
  ).length;
  const snapshot = await one(env.DB,
    `SELECT * FROM sf4_snapshots WHERE school_year = ? AND month = ? AND grade = ? AND section = ?
      ORDER BY CASE status WHEN 'final' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, id DESC LIMIT 1`,
    sy, month, grade, section);
  const allSections = await all(env.DB,
    "SELECT DISTINCT section FROM students WHERE grade = ? AND section IS NOT NULL AND section <> '' ORDER BY section", grade);
  const calcMeter = {};
  const calc = await computeDailyAttendance(env.DB, nowStr, grade, section, false, cache, calcMeter);
  try { await recordUsage(env, 'dashboard', students.length + rows.length + (calcMeter.rowsReadEstimated || 0) + 12 /* settings slice */, 0); } catch { /* metrics best-effort */ }

  return {
    success: true,
    data: {
      students: responseData,
      summary,
      class_info: {
        adviser_id: adviser?.id ?? null,
        adviser_name: adviser ? [adviser.first_name, adviser.last_name].filter(Boolean).join(' ') : null,
        adviser_found: !!adviser,
      },
      attendance_summary: {
        daily_average: schoolDays.length ? r2(totalPresent / schoolDays.length) : 0,
        percentage: schoolDays.length && activeStudents ? r2((totalPresent / (activeStudents * schoolDays.length)) * 100) : 0,
        school_days: schoolDays.length,
        total_present: totalPresent,
        total_absent: totalAbsent,
        present: totals.present, late: totals.late, half_day: totals.half_day,
        absent: totals.absent, excused: totals.excused, no_record: totals.no_record,
        active_students: activeStudents,
      },
      snapshot_data: snapshot
        ? { ...snapshot, transferred_in_month: (snapshot.transferred_in_month != null ? snapshot.transferred_in_month : transferredInMonth) }
        : { school_year: sy, month, grade, section, transferred_in_previous: 0, transferred_in_month: transferredInMonth },
      all_sections: allSections.map((x) => x.section),
      is_day_finalized: !!calc.day_finalized,
    },
  };
  });
  return json(payload);
}

function svgForQrModules(QRCode, content) {
  const qr = QRCode.create(String(content), { errorCorrectionLevel: 'M' });
  const size = qr.modules.size, data = qr.modules.data;
  let rects = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y * size + x]) rects += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="256" height="256" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

/** Render arbitrary content as an SVG QR image response. */
function qrSvgResponseRaw(QRCode, content, extraHeaders = {}) {
  const svg = svgForQrModules(QRCode, content);
  return new Response(svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-QR-Payload': 'redacted', ...extraHeaders } });
}

/**
 * Render a QR as SVG (Workers has no PNG encoder).
 * - tokenOverride (guardian/registration token): Telegram deep-link payload, kept
 *   separate from attendance. Guardian Telegram QR must never be an attendance QR.
 * - no tokenOverride (student attendance QR): encodes the student's D1-resolvable
 *   attendance identifier (student_id). This is scanned by the Attendance Scanner
 *   and resolved server-side (student_id/qr_code/school_id) with active/scope checks.
 *   It MUST NOT encode a Telegram deep link (would be misclassified as guardian QR).
 */
async function qrSvgResponse(QRCode, bot, studentIdStr, env, tokenOverride, extraHeaders = {}) {
  const s = tokenOverride
    ? null
    : await one(env.DB, 'SELECT student_id, qr_code FROM students WHERE student_id = ? OR school_id = ?', studentIdStr, studentIdStr);
  if (!tokenOverride && !s) return json({ success: false, message: 'Student not found.' }, 404);
  const payload = tokenOverride
    ? `https://t.me/${bot}?start=${encodeURIComponent(tokenOverride)}`
    // Signed attendance QR (stabilization 2026-12-15); legacy bare-ID cards
    // still scan during transition — see parseAttendanceQr in core.js.
    : await signAttendanceQr(env, String(s.student_id));
  return qrSvgResponseRaw(QRCode, payload, extraHeaders);
}

function telegramLinkedSql() {
  return `(EXISTS(SELECT 1 FROM student_guardians sg2 JOIN guardians g2 ON g2.id = sg2.guardian_id
            WHERE sg2.student_id = s.id AND (g2.telegram_status = 'Linked' OR g2.telegram_chat_id IS NOT NULL))
          OR s.telegram_status = 'Linked' OR s.telegram_chat_id IS NOT NULL)`;
}
function qrPaths(row, guardian, match = null) {
  const base = 'backend/serve_qr.php?f=';
  const studentQr = `student_${row.student_id}.png`;
  const guardianQr = `guardian_${row.student_id}.png`;
  return {
    student_qr_path: base + studentQr,
    student_qr_exists: !!row.student_id,
    guardian_qr_path: base + guardianQr,
    guardian_qr_exists: !!guardian,
    // The guardian endpoint always renders a printable QR unless the match is
    // ambiguous: the guardian's own QR when one resolves, otherwise a
    // per-student registration QR.
    guardian_qr_type: match === 'ambiguous' ? 'ambiguous' : (guardian ? 'guardian' : 'registration'),
    guardian_qr_available: match !== 'ambiguous',
    guardian_registration_required: match !== 'ambiguous' && !guardian,
  };
}

/** Time "HH:MM:SS" -> "hh:mm AM/PM" (PHP formatTimeDisplay). */
function displayTime(t) {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t));
  if (!m) return String(t);
  let h = parseInt(m[1], 10);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m[2]} ${ap}`;
}

/** month/day window used by the legacy log endpoints. */
function periodRange(period) {
  const n = manilaNow();
  const today = n.date;
  const day = (offset) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  switch (period) {
    case 'yesterday': return { start: day(-1), end: day(-1) };
    case 'week': return { start: day(-6), end: today };
    case 'month': return { start: `${today.slice(0, 7)}-01`, end: today };
    case 'today':
    default: return { start: today, end: today };
  }
}

/**
 * Canonical Present/Late/... day merge comes from src/attendance.js
 * (ported 1:1 from backend/attendance_logic.php::att_merge_daily_status()).
 */

// ---------------------------------------------------------------- dispatcher
// ---- Clear Student Data: import_errors ownership (safe, bounded, parameterized) ----
// import_errors.raw_data is `JSON.stringify(data)` (TEXT NOT NULL) with a `school_id`.
// We match a target school_id EXACTLY via `json_valid` + `json_extract`, never a
// substring `LIKE '%s%'`, so `ASNHS-1` cannot match `ASNHS-12`, no SQL injection,
// and missing/null/malformed raw_data simply does not match.
// Cohort ids are passed as ONE JSON-array bound parameter to `json_each(?)`:
// no unbounded OR-chain (SQLite max expression depth 100 -> `D1_ERROR:
// Expression tree is too large`), no per-id bind explosion, no `VALUES`
// compound-select cap, no SQL string building. Unbounded cohort size supported.
export const IMPORT_ERRORS_OWNED_MATCH =
  "json_valid(ie.raw_data) AND json_extract(ie.raw_data, '$.school_id') = ids.s";

// Bounded attribution count for `before.import_errors`. Bind 1 param: JSON array of school ids.
export function importErrorsCountSql() {
  return `WITH ids(s) AS (SELECT value FROM json_each(?)) ` +
    `SELECT COUNT(DISTINCT ie.id) c FROM import_errors ie JOIN ids ON ${IMPORT_ERRORS_OWNED_MATCH}`;
}

// Atomic targeted deletion of attributable import_errors only. Bind 1 param: JSON array of school ids.
// Unrelated import_errors are untouched. Combined into the same env.DB.batch as student deletion.
export function importErrorsDeleteSql() {
  return `WITH ids(s) AS (SELECT value FROM json_each(?)) ` +
    `DELETE FROM import_errors WHERE id IN (SELECT ie.id FROM import_errors ie JOIN ids ON ${IMPORT_ERRORS_OWNED_MATCH})`;
}

// Stabilization 2026-12-15: legacy actions that CHANGE state. These must
// never execute on GET (CSRF-by-link: SameSite=Lax sends the cookie on
// top-level GET navigations). The shipped frontend already calls them with
// POST/DELETE + X-CSRF-Token; GET now gets an honest 405.
const LEGACY_MUTATING_ACTIONS = new Set([
  'student_api.php:update', 'student_api.php:delete',
  'attendance_api.php:mark_day_absent', 'attendance_api.php:update_teacher_attendance',
  'attendance_api.php:resend_telegram', 'attendance_api.php:',
  'notifications_api.php:mark_read', 'notifications_api.php:mark_all_read',
  'approval_api.php:create_request', 'approval_api.php:approve', 'approval_api.php:reject',
  'settings_api.php:save', 'settings_api.php:clear_student_data',
  'settings_api.php:retry_clear_student_data_files', 'settings_api.php:clear_cleanup_status',
  'settings_api.php:restore', 'settings_api.php:backup',
  'sf4_snapshot_api.php:generate', 'sf4_snapshot_api.php:finalize',
  // NOTE: register_student.php with empty action is NOT listed: its create
  // branch already requires a mutating method in-case, while its
  // generate_qr/generate_guardian_qr previews are legitimate GET renders.
  'user_api.php:update_profile', 'user_api.php:reset_password', 'user_api.php:import',
  'user_api.php:create', 'user_api.php:update', 'user_api.php:delete',
  'import_students.php:clear_pending_errors', 'import_students.php:mark_imported',
  'recent_imports.php:clear',
  'messaging_api.php:send', 'messaging_api.php:unsend', 'messaging_api.php:unsend_for_everyone',
  'messaging_api.php:mark_read', 'risk_api.php:ensure_evaluations',
  'risk_api.php:save_risk_config', 'risk_api.php:update_intervention',
  'risk_api.php:acknowledge_alert',
  'risk_api.php:resolve_alert', 'risk_api.php:recalculate_all_risk',
]);
// Guard least-privilege (stabilization 2026-12-15): Guards may ONLY scan,
// view today's gate log/stats, and use notifications/presence/logout.
// Everything else (registry, reports, SF2/SF4, risk, settings, users,
// exports, messaging) is 403 server-side regardless of client scope params.
const GUARD_LEGACY_ALLOW = new Set([
  'logout.php', 'csrf_token.php', 'attendance_log.php', 'notifications_api.php',
]);
function guardLegacyAllowed(file, action, method) {
  if (file === 'attendance_api.php') {
    // Scan only: default action (bare POST scan) — never matrix/range/reports.
    return action === '' && method === 'POST';
  }
  return GUARD_LEGACY_ALLOW.has(file);
}

export async function handleLegacy(request, env) {
  const url = new URL(request.url);
  const m = /^\/backend\/([A-Za-z0-9_]+\.php)$/.exec(url.pathname);
  if (!m) return null;
  const file = m[1];
  const method = request.method.toUpperCase();

  // ---- unauthenticated endpoints ----
  if (file === 'login.php') {
    const res = await handleLogin(env, request);
    const body = await res.clone().json().catch(() => null);
    if (!res.ok || !body?.success) return json({ success: false, message: body?.message || 'Invalid credentials.' }, res.status);
    const u = body.data.user;
    const out = new Response(JSON.stringify({
      success: true,
      data: { ...u, full_name: studentFullName(u), csrf_token: body.data.csrf_token },
    }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    // Forward BOTH cookies (hardened session + legacy expiry) as separate headers.
    forwardSetCookies(out, res);
    return out;
  }
  if (file === 'telegram_webhook.php' || file === 'telegram_bridge.php') {
    return I.telegramWebhook(env, null, { request });
  }
  // ---- public endpoint (no session), mirrors backend/school_config_public.php ----
  // Returns branding only; exposes no accounts, tokens, or student data.
  if (file === 'school_config_public.php') {
    if (method !== 'GET') return json({ success: false, message: 'Method not allowed.' }, 405);
    const cfg = await settingsMap(env.DB);
    const pick = (k, d) => {
      const v = cfg[k];
      return v === undefined || v === null || String(v) === '' ? d : v;
    };
    return json({
      success: true,
      data: {
        school_name: pick('school_name', 'School Name'),
        school_id: pick('school_id', ''),
        school_address: pick('school_address', ''),
        school_contact: pick('school_contact', ''),
        school_logo: pick('school_logo', 'assets/school-logo.png'),
        division: pick('division', ''),
        district: pick('district', ''),
        region: pick('region', ''),
        principal_name: pick('principal_name', pick('school_head_name', '')),
      },
    }, 200, { 'Cache-Control': 'public, max-age=300' });
  }

  // ---- session + CSRF (mirrors the PHP gate) ----
  const session = await readSession(env, request);
  if (!session) return legacyError(401, 'Unauthorized: Please log in.');

  const action = (url.searchParams.get('action') || '').trim();
  if (MUTATING.has(method)) {
    const token = request.headers.get('X-CSRF-Token') || '';
    if (!token || token !== session.csrf) return legacyError(403, 'Invalid CSRF token.');
  }
  // State-changing legacy actions require a mutating method (POST/PUT/PATCH/
  // DELETE, which also passed CSRF above). GET on them is 405 — never execute.
  if ((method === 'GET' || method === 'HEAD') && LEGACY_MUTATING_ACTIONS.has(`${file}:${action}`)) {
    return legacyError(405, 'Method not allowed: this action requires POST.');
  }
  // Guard least-privilege allowlist (server-side, cannot be bypassed by
  // client-supplied grade/section parameters).
  if (session.role === 'Guard' && !guardLegacyAllowed(file, action, method)) {
    return legacyError(403, 'Forbidden: Guard accounts are limited to attendance scanning and gate views.');
  }

  const body = await legacyBody(request);
  const jreq = () => jsonRequest(request, body);
  const u = (o) => legacyUrl(request, file, o);

  switch (file) {
    // ============================================================ auth
    case 'logout.php': {
      const res = await handleLogout(env, request);
      const out = json({ success: true, message: 'Logged out successfully.' });
      forwardSetCookies(out, res);
      const csd = res.headers.get('clear-site-data');
      if (csd) out.headers.set('Clear-Site-Data', csd);
      return out;
    }
    case 'csrf_token.php':
      return json({ success: true, csrf_token: session.csrf });

    // ============================================================ students
    case 'students.php': {
      // Guards scan QR credentials only; the registry is not part of that role.
      if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot access the student registry.');
      if (action === 'get_count') {
        const grade = url.searchParams.get('grade') || (session.role === 'Teacher' ? session.grade : '');
        const section = url.searchParams.get('section') || (session.role === 'Teacher' ? session.section : '');
        const w = []; const b = [];
        if (grade) { w.push('grade = ?'); b.push(grade); }
        if (section) { w.push('LOWER(section) = LOWER(?)'); b.push(section); }
        const row = await one(env.DB,
          `SELECT COUNT(*) total, SUM(CASE WHEN status='Active' THEN 1 ELSE 0 END) active,
                  SUM(CASE WHEN status='Inactive' THEN 1 ELSE 0 END) inactive
             FROM students ${w.length ? 'WHERE ' + w.join(' AND ') : ''}`, ...b);
        return json({ success: true, data: { total: row?.total || 0, active: row?.active || 0, inactive: row?.inactive || 0 } });
      }

      const grade = session.role === 'Teacher' ? session.grade : (url.searchParams.get('grade') || '');
      const section = session.role === 'Teacher' ? session.section : (url.searchParams.get('section') || '');
      const search = (url.searchParams.get('search') || '').trim();
      const status = (url.searchParams.get('status') || '').trim();
      const telegram = (url.searchParams.get('telegram') || '').trim();

      const w = []; const b = [];
      if (grade) { w.push('s.grade = ?'); b.push(grade); }
      if (section) { w.push('LOWER(s.section) = LOWER(?)'); b.push(section); }
      if (status) { w.push('s.status = ?'); b.push(status); }
      // Telegram scope is guardian-agnostic: any linked guardian OR the legacy
      // student-level columns satisfy it. Works without any join so the count
      // query stays cheap.
      if (telegram === 'linked') w.push(telegramLinkedSql());
      if (telegram === 'pending') w.push(`NOT ${telegramLinkedSql()}`);
      if (search) {
        const term = search.replace(/\s+/g, ' ').trim();
        const like = '%' + likeEscape(term) + '%';
        const firstLast = "LOWER(TRIM(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')))";
        const firstMiddleLast = "LOWER(TRIM(COALESCE(s.first_name,'') || ' ' || COALESCE(s.middle_name,'') || ' ' || COALESCE(s.last_name,'')))";
        const lastFirst = "LOWER(TRIM(COALESCE(s.last_name,'') || ', ' || COALESCE(s.first_name,'')))";
        const E = "ESCAPE '\\'";
        w.push('(' +
          'LOWER(s.student_id) LIKE LOWER(?) ' + E + ' OR ' +
          'LOWER(s.school_id) LIKE LOWER(?) ' + E + ' OR ' +
          'LOWER(s.first_name) LIKE LOWER(?) ' + E + ' OR ' +
          'LOWER(COALESCE(s.middle_name,\'\')) LIKE LOWER(?) ' + E + ' OR ' +
          'LOWER(s.last_name) LIKE LOWER(?) ' + E + ' OR ' +
          firstLast + ' LIKE LOWER(?) ' + E + ' OR ' +
          firstMiddleLast + ' LIKE LOWER(?) ' + E + ' OR ' +
          lastFirst + ' LIKE LOWER(?) ' + E +
          ')');
        b.push(like, like, like, like, like, like, like, like);
      }
      const where = w.length ? `WHERE ${w.join(' AND ')}` : '';

      const total = await one(env.DB, `SELECT COUNT(*) c FROM students s ${where}`, ...b);

      const limit = Math.max(1, Math.min(1000, parseInt(url.searchParams.get('limit') || '10', 10) || 10));
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const rows = await all(env.DB,
        `SELECT s.* FROM students s
            ${where} ORDER BY CAST(s.grade AS INTEGER) ASC, s.section ASC, s.last_name ASC, s.first_name ASC
            LIMIT ? OFFSET ?`, ...b, limit, (page - 1) * limit);

      const guardianMap = await resolveStudentGuardiansBulk(env, rows);

      const data = rows.map((r) => {
        const resolution = guardianMap.get(r.id) || { match: null, guardian: null, all: [] };
        const g = resolution.guardian || null;
        const guardianId = g ? (g.guardian_id ?? g.id) : null;
        const legacyLinked = (r.telegram_status || '').toLowerCase() === 'linked' || !!r.telegram_chat_id;
        const linked = g
          ? ((g.telegram_status || '').toLowerCase() === 'linked' || !!g.telegram_chat_id || legacyLinked)
          : legacyLinked;
        return {
          id: r.id, student_id: r.student_id, school_id: r.school_id,
          first_name: r.first_name, middle_name: r.middle_name, last_name: r.last_name,
          full_name: studentFullName(r), gender: r.gender, birthdate: r.birthdate,
          grade: r.grade, section: r.section, address: r.address,
          father_name: r.father_name, mother_name: r.mother_name,
          guardian_name: r.guardian_name, guardian_relationship: r.guardian_relationship, guardian_contact: r.guardian_contact,
          photo: r.photo ?? null, qr_code: r.qr_code, ...qrPaths(r, g, resolution.match),
          // A guardian record exists (linked OR unambiguously matched) -> its QR is renderable.
          guardian_match: resolution.match,
          guardian_ambiguous: resolution.match === 'ambiguous',
          guardian_match_candidates: resolution.match === 'ambiguous' ? (resolution.all || []).map((x) => x.id) : undefined,
          guardian_extra_count: Math.max(0, (resolution.all || []).length - 1),
          telegram_token: (g && g.telegram_token) || r.telegram_token || null,
          telegram_status: linked ? 'Linked' : 'Pending',
          has_telegram: linked,
          telegram_chat_id: (g && g.telegram_chat_id) || r.telegram_chat_id || null,
          linked_at: (g && g.linked_at) || r.linked_at || null,
          guardian_id: guardianId,
          guardian_full_name: (g && g.full_name) || null,
          guardian_phone_number: (g && g.phone_number) || null,
          status: r.status || 'Active', created_at: r.created_at, updated_at: r.updated_at,
        };
      });

      if (action === 'print') return json({ success: true, data, count: data.length });
      return json({
        success: true, data,
        pagination: { page, limit, total: total?.c || 0, total_pages: Math.ceil((total?.c || 0) / limit) },
        filters: { search, grade, section, telegram, registration: '', status },
        debug: { has_guardian_data: true, total_rows: total?.c || 0 },
      });
    }

    case 'student_stats.php': {
      if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot access the student registry.');
      const total = await one(env.DB, 'SELECT COUNT(*) c FROM students');
      const byGrade = await all(env.DB, 'SELECT grade, COUNT(*) count FROM students GROUP BY grade ORDER BY CAST(grade AS INTEGER)');
      const byStatus = await all(env.DB, 'SELECT status, COUNT(*) count FROM students GROUP BY status');
      const byGender = await all(env.DB, 'SELECT gender, COUNT(*) count FROM students GROUP BY gender');
      const recent = await one(env.DB, "SELECT COUNT(*) c FROM students WHERE created_at >= datetime('now','-7 days')");
      return json({ success: true, data: { total: total?.c || 0, by_grade: byGrade, by_status: byStatus, by_gender: byGender, recent: recent?.c || 0 } });
    }

    // ============================================================ student_api
    case 'student_api.php': {
      if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot access the student registry.');
      if (action === 'list' || action === '') {
        const r = await normalize(await A.studentsList(env, session, { url }));
        if (r.passthrough) return r.passthrough;
        if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status);
        return json({ success: true, data: r.body.data.students, total: r.body.data.total });
      }
      if (action === 'get') {
        const r = await normalize(await A.studentGet(env, session, { params: { id: url.searchParams.get('id') } }));
        if (r.passthrough) return r.passthrough;
        return r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body);
      }
      if (action === 'update') {
        // Stabilization 2026-12-15: (1) the shipped FE sends the student id
        // in the multipart BODY (form field "id"), not the query string;
        // (2) photo upload/remove previously was silently dropped while the
        // UI reported success. Handle the multipart photo here, atomically
        // with the update, and fail honestly on any photo problem.
        const sid = url.searchParams.get('id') || body.id;
        let newPhotoKey = null;
        let removePhoto = String(body.remove_photo ?? '') === '1';
        let oldPhotoKey = null;
        const ct0 = (request.headers.get('content-type') || '').toLowerCase();
        let hasPhotoFile = false;
        if (ct0.includes('multipart/form-data')) {
          try {
            const fd = await request.clone().formData();
            const f = fd.get('student_photo');
            hasPhotoFile = !!(f && typeof f !== 'string' && f.size > 0);
          } catch { /* not multipart-parseable: forwarded body will fail validation */ }
        }
        if (sid) {
          const existing = await one(env.DB, 'SELECT photo FROM students WHERE id = ?', sid);
          if (!existing) return json({ success: false, message: 'Student not found.' }, 404);
          oldPhotoKey = existing.photo || null;
        }
        if (hasPhotoFile) {
          newPhotoKey = await extractManualPhoto(env, request, session, 'edit');
          if (!newPhotoKey) {
            return json({ success: false, message: 'Invalid or unsupported photo file. Use a JPG, PNG or WEBP image within the size limit.' }, 400);
          }
        }
        const r = await normalize(await A.studentUpdate(env, session, { params: { id: sid }, request: jreq() }));
        if (r.status >= 400) {
          if (newPhotoKey) {
            try { const { deleteFile } = await import('./storage.js'); await deleteFile(env, newPhotoKey); } catch { /* best effort orphan cleanup */ }
          }
          if (r.passthrough) return r.passthrough;
          return json({ success: false, message: r.body?.message || 'Error' }, r.status);
        }
        if (sid && (newPhotoKey || removePhoto)) {
          try {
            await run(env.DB, 'UPDATE students SET photo = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', newPhotoKey || null, sid);
            if (oldPhotoKey && oldPhotoKey !== newPhotoKey) {
              try { const { deleteFile } = await import('./storage.js'); await deleteFile(env, oldPhotoKey); } catch { /* best effort */ }
            }
          } catch (e) {
            console.error('[legacy] student photo persist failed:', e?.message || e);
            return json({ success: false, message: 'Student updated, but the photo could not be saved. Please retry the photo upload.' }, 500);
          }
        }
        if (r.passthrough) return r.passthrough;
        return envelope(r.body, newPhotoKey ? { photo_updated: true } : (removePhoto ? { photo_removed: true } : {}));
      }
      if (action === 'delete') {
        const r = await normalize(await A.studentDelete(env, session, { params: { id: url.searchParams.get('id') } }));
        if (r.passthrough) return r.passthrough;
        return r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body);
      }
      return notImplemented(file, action);
    }

    // ============================================================ attendance_api
    case 'attendance_api.php': {
      if (method === 'GET') {
        if (action === 'get_grades') {
          const rows = await all(env.DB, "SELECT DISTINCT grade FROM students WHERE grade IS NOT NULL AND grade <> '' ORDER BY CAST(grade AS INTEGER) ASC");
          return json({ success: true, data: rows.map((r) => r.grade) });
        }
        if (action === 'get_sections') {
          const grade = url.searchParams.get('grade') || '';
          if (!grade) return json({ success: false, message: 'Grade is required' });
          const rows = await all(env.DB, "SELECT DISTINCT section FROM students WHERE grade = ? AND section IS NOT NULL AND section <> '' ORDER BY section ASC", grade);
          return json({ success: true, data: rows.map((r) => r.section) });
        }
        if (action === 'get_matrix') {
          const grade = url.searchParams.get('grade') || (session.role === 'Teacher' ? session.grade : '');
          const section = url.searchParams.get('section') || (session.role === 'Teacher' ? session.section : '');
          if (!grade || !section) return json({ success: false, message: 'Grade and section are required' });
          const r = await normalize(await T.attendanceMatrix(env, session, { url }));
          if (r.passthrough) return r.passthrough;
          if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status);
          // Transform Cloudflare response into the PHP-shaped envelope the
          // shipped frontend (attendance.js / sheet.js) expects:
          //   data           -> array of students (each with an `attendance`
          //                    array of per-date records)
          //   days_in_month  -> number of days in the month
          //   school_days    -> [{ date, day, weekday }] (ISO weekday 1=Mon)
          //   adviser_name   -> teacher assigned to the class
          const body = r.body?.data || r.body || {};
          const month = body.month || parseInt(url.searchParams.get('month') || '1', 10);
          const year = body.year || parseInt(url.searchParams.get('year') || '2026', 10);
          const daysInMonth = new Date(year, month, 0).getDate();
          const schoolDays = (body.days || [])
            .filter((d) => d.is_school_day !== false)
            .map((d) => {
              const dt = new Date(d.date + 'T00:00:00');
              const isoWeekday = ((dt.getDay() + 6) % 7) + 1; // 1=Mon..7=Sun
              return {
                date: d.date,
                day: dt.getDate(),
                weekday: isoWeekday,
                day_type: d.day_type || 'school_day',
                is_makeup: d.day_type === 'makeup_class' || isoWeekday > 5,
              };
            });
          let adviserName = null;
          try {
            const u = await env.DB.prepare("SELECT TRIM(first_name || ' ' || COALESCE(middle_name,'') || ' ' || last_name) AS n FROM users WHERE role='Teacher' AND grade=? AND section=? ORDER BY id ASC LIMIT 1").bind(grade, section).first();
            adviserName = u?.n || null;
          } catch { adviserName = null; }
          const students = (body.students || []).map((s) => {
            const cells = s.cells || {};
            const attendance = Object.keys(cells).map((date) => ({
              date,
              session: 'computed',
              morning_status: null,
              afternoon_status: null,
              status: cells[date],
              time_in: null,
              time_out: null,
              remarks: '',
              attendance_id: null,
              is_finalized: false,
              is_school_day: true,
              is_morning_finalized: false,
              is_afternoon_finalized: false,
              has_proof: false,
              proof_path: null,
              proof_mime: null,
              proof_original: null,
              updated_by: null,
            }));
            const fullName = s.full_name || '';
            return {
              id: s.id,
              student_id: s.student_id,
              full_name: fullName,
              first_name: s.first_name || fullName.split(' ')[0],
              middle_name: s.middle_name || '',
              last_name: s.last_name || fullName.split(' ').slice(-1)[0],
              grade: s.grade,
              section: s.section,
              // Real gender from the students table. 'Unknown' only as a
              // defensive fallback if the field is somehow absent.
              gender: s.gender || 'Unknown',
              attendance,
            };
          });
          return json({
            success: true,
            data: students,
            month,
            year,
            days_in_month: daysInMonth,
            school_days: schoolDays,
            total_students: students.length,
            adviser_name: adviserName,
          });
        }
        if (action === 'get_range') {
          const r = await normalize(await T.attendanceRange(env, session, { url }));
          if (r.passthrough) return r.passthrough;
          if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status);
          const data = r.body.data;
          return json({ success: true, data, count: Array.isArray(data) ? data.length : 0 });
        }
        if (action === 'get_sf4_data') {
          const grade = (url.searchParams.get('grade') || '').trim();
          const section = (url.searchParams.get('section') || '').trim();
          if (!grade || !section) return json({ success: false, message: 'Grade and section are required' });
          if (session.role === 'Teacher') {
            if (!session.grade || !session.section) return json({ success: false, message: 'Forbidden: missing teacher class assignment.' }, 403);
            if (grade !== session.grade || section !== session.section) return json({ success: false, message: 'Forbidden: class scope violation.' }, 403);
          } else if (session.role !== 'Administrator') {
            return json({ success: false, message: 'Forbidden.' }, 403);
          }
          return sf4Data(env, session, { grade, section, url });
        }
        if (action === 'get_excuse_details') {
          const r = await normalize(await T.excuseDetails(env, session, { url }));
          if (r.passthrough) return r.passthrough;
          return r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body);
        }
        if (action === 'get_excuse_proof') {
          const attId = url.searchParams.get('attendance_id') || url.searchParams.get('id');
          const r = await normalize(await T.excuseProof(env, session, { params: { id: attId }, url }));
          return r.passthrough || json({ success: false, message: r.body?.message || 'Proof not found' }, r.status);
        }
        return notImplemented(file, action);
      }
      // POST
      if (action === 'mark_day_absent') {
        // Class-wide bulk action (PHP/frontend contract): attendance_date, grade, section, status.
        // Teacher scope is enforced; writes are limited to Active students in scope and validated date.
        if (!['Teacher', 'Administrator'].includes(session.role)) return json({ success: false, message: 'Forbidden' }, 403);
        const dateRaw = String(body.attendance_date || body.date || '').trim();
        const date = isValidDate(dateRaw) ? dateRaw : '';
        const status = String(body.status || 'Absent').trim();
        const allowed = ['Absent', 'Present', 'Excused', 'Late', 'Half-Day'];
        if (!allowed.includes(status)) return json({ success: false, message: `Bulk status must be one of: ${allowed.join(', ')}` }, 400);
        let grade = String(body.grade ?? '').trim();
        let section = String(body.section ?? '').trim();
        if (session.role === 'Teacher') {
          grade = String(session.grade ?? '').trim();
          section = String(session.section ?? '').trim();
          if (!grade || !section) return json({ success: false, message: 'No class assignment.' }, 400);
        }
        if (!date || !grade || !section) return json({ success: false, message: 'attendance_date, grade and section are required.' }, 400);
        const today = manilaToday();
        if (date > today) return json({ success: false, message: 'Attendance cannot be recorded for a future date.' }, 400);
        const cache = makeCalCache();
        if (!(await isSchoolDay(env.DB, date, cache))) {
          return json({ success: false, message: 'Cannot run bulk attendance on a non-school day (weekend or calendar holiday).' }, 400);
        }
        const settings = await settingsMap(env.DB);
        const win = sessionWindows(settings);
        const state = await (async () => {
          // derive minimal finalization state for required sessions
          const now = manilaNow();
          const toMin = (hhmm) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm||'')); return m ? (+m[1])*60 + (+m[2]) : null; };
          const fin = (w) => date < today ? true : date > today ? false : (toMin(w.time_in_end) == null ? false : now.minutes >= toMin(w.time_in_end));
          return {
            morning: { enabled: !!win.morning.enabled, finalized: fin(win.morning) },
            afternoon: { enabled: !!win.afternoon.enabled, finalized: fin(win.afternoon) },
          };
        })();
        let targetSession = 'morning';
        try { targetSession = await detectSessionForDate(env.DB, date, settings) || 'morning'; } catch {}
        const enableAfternoon = !!(win.afternoon && win.afternoon.enabled);
        const finalizedSessions = enableAfternoon ? ['morning', 'afternoon'] : [targetSession];
        if (!enableAfternoon) {
          const sw = state[targetSession];
          if (!sw || !sw.enabled) return json({ success: false, message: `${targetSession.charAt(0).toUpperCase()+targetSession.slice(1)} session is not enabled.` }, 400);
          if (!sw.finalized) return json({ success: false, message: `${targetSession.charAt(0).toUpperCase()+targetSession.slice(1)} session Time-In window has not closed yet — attendance cannot be bulk-marked.` }, 400);
        }
        const students = await all(env.DB, "SELECT id FROM students WHERE grade = ? AND section = ? AND status = 'Active' ORDER BY last_name, first_name", grade, section);
        const ids = students.map((s) => s.id);
        if (!ids.length) return json({ success: true, marked: 0, inserted: 0, updated: 0, unchanged: 0, notified: 0, status, message: 'No eligible students found for this date.' });
        let inserted = 0, updated = 0, unchanged = 0;
        const remark = `Marked ${status} by teacher`;
        // Pre-fetch existing rows for the whole class in parameter-batched
        // chunks (was: 1 SELECT per student — N+1 on D1).
        const existingByKey = new Map();
        const transitions = [];
        for (let i = 0; i < ids.length; i += 90) {
          const chunk = ids.slice(i, i + 90);
          const ph = chunk.map(() => '?').join(',');
          const rows = await all(env.DB, `SELECT id, student_id, session, status FROM attendance WHERE attendance_date = ? AND student_id IN (${ph})`, date, ...chunk);
          for (const r of rows) existingByKey.set(`${r.student_id}|${r.session}`, r);
        }
        const stmts = [];
        const touchedIds = new Set();
        for (const sid of ids) {
          for (const sess of finalizedSessions) {
            const existing = existingByKey.get(`${sid}|${sess}`);
            if (existing) {
              if (String(existing.status) === status) { unchanged++; continue; }
              transitions.push({ sid, sess, prev: String(existing.status), rowId: existing.id });
              stmts.push(env.DB.prepare('UPDATE attendance SET status=?, remarks=?, updated_by=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').bind(status, remark, session.uid, existing.id));
              updated++; touchedIds.add(sid);
            } else {
              transitions.push({ sid, sess, prev: null, rowId: null });
              stmts.push(env.DB.prepare("INSERT INTO attendance (student_id, attendance_date, session, status, scanner_source, remarks, updated_by) VALUES (?,?,?,?, 'system', ?, ?)").bind(sid, date, sess, status, remark, session.uid));
              inserted++; touchedIds.add(sid);
            }
          }
        }
        if (stmts.length) await env.DB.batch(stmts);
        if (stmts.length) await bumpAttendanceVersion(env);
        const marked = touchedIds.size;

        // Bulk changes dispatch the same guardians as Phase-8 manual edits —
        // switch-on, opt-outs respected, one event per student. Unchanged
        // students never generate an event. The dispatch is BATCHED (one claim
        // batch, one recipient batch, one converge batch) so a whole class does
        // not exceed the D1 per-invocation query cap.
        let notified = 0, notifyFailed = 0, notifySkipped = 0, notifyPartial = 0;
        if (stmts.length && transitions.length) {
          const insertedRows = await all(env.DB, `SELECT id, student_id, session FROM attendance WHERE attendance_date = ? AND session IN (${finalizedSessions.map(() => '?').join(',')}) AND student_id IN (${ids.map(() => '?').join(',')})`, date, ...finalizedSessions, ...ids);
          const insertedMap = new Map();
          for (const r of insertedRows) insertedMap.set(`${r.student_id}|${r.session}`, r.id);
          const stuIdList = [...new Set(transitions.map(t => t.sid))];
          const stuMap = new Map();
          for (let i = 0; i < stuIdList.length; i += 90) {
            const chunk = stuIdList.slice(i, i + 90);
            const ph = chunk.map(() => '?').join(',');
            const rows = await all(env.DB, `SELECT id, student_id, first_name, middle_name, last_name, grade, section, telegram_chat_id AS legacy_telegram_chat_id FROM students WHERE id IN (${ph})`, ...chunk);
            for (const s of rows) stuMap.set(s.id, s);
          }
          const nowB = manilaNow();
          const items = [];
          for (const t of transitions) {
            const stu = stuMap.get(t.sid);
            if (!stu) { notifyFailed++; continue; }
            let rowId = t.rowId;
            if (rowId == null) rowId = insertedMap.get(`${t.sid}|${t.sess}`) || null;
            if (!rowId) { notifyFailed++; continue; }
            const evId = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())).replace(/-/g, '').toLowerCase().slice(0, 8);
            items.push({
              attendanceId: rowId, student: stu, session: t.sess, time: nowB.time,
              previousStatus: t.prev, newStatus: status, eventId: evId, actorId: session.uid,
            });
          }
          const outcomes = await batchNotifyManualTransitions(env, items, { date });
          for (const outcome of outcomes) {
            if (outcome === 'sent') notified++;
            else if (outcome === 'partial') notifyPartial++;
            else if (outcome === 'skipped') notifySkipped++;
            else notifyFailed++;
          }
        }
        return json({ success: true, marked, inserted, updated, unchanged, notified, notify_partial: notifyPartial, notify_skipped: notifySkipped, notify_failed: notifyFailed, status });
      }
      if (action === 'update_teacher_attendance') {
        // Excused saves may send multipart/form-data with an image proof. legacyBody()
        // does not parse multipart and the raw stream is still available; pass the
        // original request so attendanceMark can read FormData. JSON saves keep the
        // reconstructed request from parsed body.
        const ct = (request.headers.get('content-type') || '').toLowerCase();
        const req = ct.includes('multipart/form-data') ? request : jreq();
        const r = await normalize(await T.attendanceMark(env, session, { request: req }));
        if (r.passthrough) return r.passthrough;
        if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status);
        const out = r.body?.data || r.body || {};
        return json({ success: true, data: out, ...out });
      }
      if (action === 'resend_telegram') {
        const r = await normalize(await I.messagingSend(env, session, { request: new Request(request.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ student_id: body.student_id }) }) }));
        if (r.passthrough) return r.passthrough;
        return r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body);
      }
      // default POST = QR scan. The handler already returns the PHP envelope
      // ({success, type, session, message, data}), so pass it through verbatim.
      const scanBody = { qr_code: body.student_id ?? body.qr_code ?? body.studentId, source: body.scanner_source || 'laptop' };
      const r = await normalize(await T.attendanceScan(env, session, { request: jsonRequest(request, scanBody) }));
      if (r.passthrough) return r.passthrough;
      return json(r.body, r.status || 200);
    }

    // ============================================================ attendance_log
    case 'attendance_log.php': {
      const period = url.searchParams.get('period') || 'today';
      const { start, end } = periodRange(period);
      const filter = session.role === 'Teacher' ? `Grade ${session.grade} - Section ${session.section}` : null;
      const r = await normalize(await T.attendanceLog(env, session, { url: u({ period }) }));
      if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
      const rows = r.body.data?.entries || [];

      // QR-only rows, matching the legacy `scanner_source NOT IN ('', 'system')` filter.
      const qrRows = rows.filter((x) => x.scanner_source && x.scanner_source !== 'system');

      if (action === 'stats') {
        const scopeW = ["status = 'Active'"]; const scopeB = [];
        if (session.role !== 'Teacher') {
          if (url.searchParams.get('grade')) { scopeW.push('grade = ?'); scopeB.push(url.searchParams.get('grade')); }
          if (url.searchParams.get('section')) { scopeW.push('section = ?'); scopeB.push(url.searchParams.get('section')); }
        } else { scopeW.push('grade = ?', 'section = ?'); scopeB.push(session.grade, session.section); }
        const totalStudents = (await one(env.DB, `SELECT COUNT(*) c FROM students WHERE ${scopeW.join(' AND ')}`, ...scopeB))?.c || 0;

        const stats = { present: 0, late: 0, time_out: 0, missing_time_out: 0, total_scans: 0, total_students: totalStudents, sessions: {} };
        const per = {};
        for (const row of qrRows) {
          const e = per[row.session] ||= { timed_in: 0, late: 0, time_out: 0, missing_time_out: 0, students: new Set() };
          e.students.add(row.student_code);
          if ((row.status === 'Present' || row.status === 'Late') && !row.time_out) e.timed_in++;
          if (row.status === 'Late' && !row.time_out) e.late++;
          if (row.time_out) e.time_out++;
          if (row.time_in && !row.time_out) e.missing_time_out++;
        }
        for (const [name, e] of Object.entries(per)) {
          stats.present += e.timed_in; stats.late += e.late; stats.time_out += e.time_out;
          stats.missing_time_out += e.missing_time_out; stats.total_scans += e.students.size;
          stats.sessions[name] = { timed_in: e.timed_in, late: e.late, time_out: e.time_out, missing_time_out: e.missing_time_out, students: e.students.size };
        }

        // Canonical absent / missing-time-out per finalized school day.
        const days = [];
        for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
        if (days.length <= 31) {
          let absent = 0, missing = 0;
          for (const day of days) {
            const dr = await normalize(await T.attendanceStats(env, session, { url: u({ date: day }) }));
            if (dr.status < 400 && dr.body?.data?.counts) {
              absent += dr.body.data.counts.absent || 0;
              missing += dr.body.data.counts.missing_time_out || 0;
            }
          }
          stats.absent = absent;
          if (missing > 0 && stats.missing_time_out === 0) stats.missing_time_out = missing;
        } else {
          stats.absent = 0;
        }

        const last = qrRows[0] || null;
        stats.last_scan = last ? {
          time_in: last.time_in, time_out: last.time_out,
          student_name: [last.first_name, last.last_name].filter(Boolean).join(' '),
          lrn: last.student_code,
          time_display: displayTime(last.time_out || last.time_in),
        } : null;
        stats.last_scan_time = stats.last_scan?.time_display || null;

        return json({ success: true, data: stats, period, start_date: start, end_date: end, filter });
      }

      // -------- action=log: one merged row per student (PHP GROUP BY s.id).
      const logSettings = await settingsMap(env.DB);
      const byStudent = new Map();
      for (const row of rows) {
        const key = row.student_code;
        let e = byStudent.get(key);
        if (!e) {
          e = {
            student_id: row.student_code,
            student_name: [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ').trim(),
            grade: row.grade, section: row.section, photo: row.photo ?? null,
            school_id: row.school_id ?? null, guardian_name: row.guardian_name ?? null,
            morning: { time_in: null, time_out: null, status: null },
            afternoon: { time_in: null, time_out: null, status: null },
            scanner_source: row.scanner_source || 'Unknown',
          };
          byStudent.set(key, e);
        } else if (row.scanner_source && row.scanner_source !== 'system') {
          e.scanner_source = row.scanner_source;
        }
        const slot = e[row.session === 'afternoon' ? 'afternoon' : 'morning'];
        // SQL MAX() semantics: latest non-null time / status per session.
        if (row.time_in && (!slot.time_in || row.time_in > slot.time_in)) slot.time_in = row.time_in;
        if (row.time_out && (!slot.time_out || row.time_out > slot.time_out)) slot.time_out = row.time_out;
        if (row.status && (!slot.status || row.status > slot.status)) slot.status = row.status;
      }

      const data = [...byStudent.values()].map((e) => {
        for (const k of ['morning', 'afternoon']) {
          const s = e[k];
          if (s.time_in && !s.time_out && s.status !== 'Absent' && s.status !== 'Excused') s.status = s.status || 'Present';
          s.time_in = displayTime(s.time_in);
          s.time_out = displayTime(s.time_out);
        }
        const logCfg = logSettings || {};
        e.daily_status = mergeDailyStatus(
          e.morning.status || null,
          e.afternoon.status || null,
          true, // past dates are always finalized for log display
          sessionWindows(logCfg).afternoon.enabled,
        );
        return e;
      }).sort((x, y) => (x.student_name || '').localeCompare(y.student_name || ''));

      return json({
        success: true, data, total: data.length, period, start_date: start, end_date: end, filter,
        message: `${data.length} student${data.length !== 1 ? 's' : ''} with attendance`,
      });
    }

    // ============================================================ attendance_stats
    case 'attendance_stats.php': {
      if (action === 'get_report') {
        const r = await normalize(await T.attendanceDaily(env, session, { url: u({ date: url.searchParams.get('date') || undefined, students: '1' }) }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const d = r.body.data;
        return json({ success: true, data: { students: d.students, stats: { ...d.counts, ...(d.sessions || {}) }, date: d.date, is_school_day: d.is_school_day, day_finalized: d.day_finalized, has_records: d.has_records } });
      }
      if (action === 'get_chart_data') {
        const r = await normalize(await T.attendanceRange(env, session, { url: u({ start: url.searchParams.get('start_date') || undefined, end: url.searchParams.get('end_date') || undefined }) }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const rows = Array.isArray(r.body.data) ? r.body.data : [];
        const byDate = new Map();
        for (const row of rows) {
          const d = row.attendance_date;
          if (!byDate.has(d)) byDate.set(d, { date: d, present: 0, late: 0, half_day: 0, absent: 0, excused: 0, total_records: 0 });
          const e = byDate.get(d);
          const s = (row.status || '').toLowerCase();
          if (s === 'present') e.present++; else if (s === 'late') e.late++;
          else if (s === 'half-day') e.half_day++; else if (s === 'absent') e.absent++;
          else if (s === 'excused') e.excused++;
          e.total_records++;
        }
        // Chronological (oldest -> newest) so chart bars read left-to-right.
        const daily_attendance = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
        return json({ success: true, data: { daily_attendance } });
      }
      const r = await normalize(await T.attendanceDaily(env, session, { url }));
      if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
      const d = r.body.data;
      const c = d.counts || {};
      const sm = d.sessions?.morning || {}; const sa = d.sessions?.afternoon || {};
      // Week/month activity + completed time-outs (PHP attendance_stats.php
      // parity, stabilization 2026-12-15). Previously hardcoded 0 — fabricated
      // zeros. A query failure here THROWS (→ safe 503/500 upstream) instead
      // of being converted into a legitimate-looking zero.
      const dashScope = (() => {
        if (session.role === 'Teacher') return { grade: session.grade || '', section: session.section || '' };
        return { grade: url.searchParams.get('grade') || '', section: url.searchParams.get('section') || '' };
      })();
      const dashToday = d.date || manilaToday();
      const dowMon0 = (new Date(`${dashToday}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
      const weekStart = addDays(dashToday, -dowMon0);
      const monthStart = `${dashToday.slice(0, 7)}-01`;
      const rangeWhere = ["s.status = 'Active'"];
      const rangeBinds = [];
      if (dashScope.grade) { rangeWhere.push('s.grade = ?'); rangeBinds.push(dashScope.grade); }
      if (dashScope.section) { rangeWhere.push('s.section = ?'); rangeBinds.push(dashScope.section); }
      const ranges = await one(env.DB,
        `SELECT COUNT(DISTINCT CASE WHEN a.attendance_date >= ? AND a.attendance_date <= ? THEN a.attendance_date END) AS week_days,
                COUNT(CASE WHEN a.attendance_date >= ? AND a.attendance_date <= ? THEN 1 END) AS month_total
           FROM attendance a JOIN students s ON a.student_id = s.id
          WHERE ${rangeWhere.join(' AND ')}`,
        weekStart, dashToday, monthStart, dashToday, ...rangeBinds);
      const completedRow = await one(env.DB,
        `SELECT COUNT(*) c FROM attendance a JOIN students s ON a.student_id = s.id
          WHERE a.attendance_date = ? AND a.time_out IS NOT NULL ${dashScope.grade ? 'AND s.grade = ?' : ''} ${dashScope.section ? 'AND s.section = ?' : ''}`,
        dashToday, ...(dashScope.grade ? [dashScope.grade] : []), ...(dashScope.section ? [dashScope.section] : []));
      return json({
        success: true,
        data: {
          total_students: c.total || 0,
          today_present: c.present || 0, today_late: c.late || 0, today_absent: c.absent || 0,
          today_half_day: c.half_day || 0, today_excused: c.excused || 0,
          today_no_record: c.no_record || 0, today_missing_time_out: c.missing_time_out || 0,
          is_school_day: d.is_school_day, day_finalized: d.day_finalized, has_records: d.has_records,
          today_total: (c.present || 0) + (c.late || 0),
          today_timed_in: (c.present || 0) + (c.late || 0),
          today_completed: completedRow?.c || 0,
          sessions: { morning: sm, afternoon: sa },
          week_days: ranges?.week_days || 0, month_total: ranges?.month_total || 0,
        },
        date: d.date,
        filters: { grade: url.searchParams.get('grade') || '', section: url.searchParams.get('section') || '' },
      });
    }

    // ============================================================ notifications
    case 'notifications_api.php': {
      if (action === 'get_count') {
        const r = await normalize(await W.notificationsCount(env, session));
        const c = r.body?.data?.count ?? 0;
        return json({ success: true, count: c, unread: c });
      }
      if (action === 'get_notifications') {
        const r = await normalize(await W.notificationsList(env, session, { url }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const rows = r.body.data || [];
        const limit = parseInt(url.searchParams.get('limit') || '10', 10) || 10;
        const offset = parseInt(url.searchParams.get('offset') || '0', 10) || 0;
        const unread = rows.filter((x) => !x.is_read).length;
        return json({ success: true, data: rows, unread_count: unread, total: rows.length, limit, offset });
      }
      if (action === 'mark_read') {
        const id = body.id || url.searchParams.get('id');
        const r = await normalize(await W.notificationsRead(env, session, { params: { id } }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Notification not found or already read' }, r.status || 400);
        return json({ success: true, message: 'Marked as read' });
      }
      if (action === 'mark_all_read') {
        const r = await normalize(await W.notificationsReadAll(env, session));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        return json({ success: true, message: 'All marked as read', updated: r.body?.data?.updated ?? 0 });
      }
      return notImplemented(file, action);
    }

    // ============================================================ risk
    case 'risk_api.php': {
      const map = {
        get_risk_summary: () => W.riskSummary(env, session),
        ensure_evaluations: () => W.riskEnsureEvaluations(env, session),
        get_risk_analytics: () => W.riskAnalytics(env, session, { url }),
        get_students_risk: () => W.riskStudents(env, session, { url }),
        get_risk_alerts: () => W.riskAlerts(env, session, { url: u({ limit: url.searchParams.get('limit') || '100' }) }),
        get_interventions: () => W.riskInterventionsList(env, session, { url }),
        get_risk_config: () => W.riskConfig(env, session),
        save_risk_config: () => W.riskConfigSave(env, session, { request: jreq() }),
        recalculate_all_risk: () => W.riskRecalculateAll(env, session, { url }),
        acknowledge_alert: () => W.riskAlertAcknowledge(env, session, { params: { id: body.alert_id || body.id }, request: jreq() }),
        resolve_alert: () => W.riskAlertResolve(env, session, { params: { id: body.alert_id || body.id }, request: jreq() }),
        update_intervention: () => W.riskInterventionUpdate(env, session, { params: { id: body.intervention_id || body.id }, request: jreq() }),
      };
      if (action === 'get_student_risk' || action === 'get_risk_detail') {
        const r = await normalize(await W.riskStudentGet(env, session, { params: { id: url.searchParams.get('student_id') || url.searchParams.get('id') } }));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (!map[action]) return notImplemented(file, action);
      const r = await normalize(await map[action]());
      if (r.passthrough) return r.passthrough;
      if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status);
      return envelope(r.body);
    }

    // ============================================================ approvals
    case 'approval_api.php': {
      if (action === 'get_stats') {
        const r = await normalize(await W.approvalStats(env, session));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'get_requests') {
        const r = await normalize(await W.approvalsList(env, session, { url }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const d = r.body.data || {};
        return json({ success: true, data: d.requests || d, total: d.total ?? (Array.isArray(d) ? d.length : 0), limit: 9999, offset: 0 });
      }
      if (action === 'get_request') {
        const r = await normalize(await W.approvalGet(env, session, { params: { id: url.searchParams.get('id') } }));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'create_request') {
        // Stabilization 2026-12-15: teacher edit-requests with a photo arrive
        // as multipart (request_data = JSON string + student_photo file).
        // Previously the file was dropped and request_data stayed a string.
        // Parse it, store the photo as a PENDING file, and inject its key.
        const ct1 = (request.headers.get('content-type') || '').toLowerCase();
        let photoKey = null;
        if (ct1.includes('multipart/form-data')) {
          let hasFile = false;
          try {
            const fd = await request.clone().formData();
            const f = fd.get('student_photo');
            hasFile = !!(f && typeof f !== 'string' && f.size > 0);
          } catch { /* ignore */ }
          if (hasFile) {
            photoKey = await extractManualPhoto(env, request, session, 'pending');
            if (!photoKey) return json({ success: false, message: 'Invalid or unsupported photo file. Use a JPG, PNG or WEBP image within the size limit.' }, 400);
          }
          if (typeof body.request_data === 'string') {
            try { body.request_data = JSON.parse(body.request_data); } catch { /* leave; handler validates */ }
          }
          if (typeof body.original_data === 'string') {
            try { body.original_data = JSON.parse(body.original_data); } catch { /* leave */ }
          }
          if (photoKey && body.request_data && typeof body.request_data === 'object' && !Array.isArray(body.request_data)) {
            body.request_data.photo = photoKey;
          }
        }
        const r = await normalize(await W.approvalCreate(env, session, { request: jreq() }));
        if (r.passthrough || r.status >= 400) {
          if (photoKey) {
            try { const { deleteFile } = await import('./storage.js'); await deleteFile(env, photoKey); } catch { /* best effort */ }
          }
          return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        }
        return json({ success: true, message: 'Request submitted.', request_id: r.body?.data?.id });
      }
      if (action === 'approve') {
        const r = await normalize(await W.approvalApprove(env, session, { params: { id: body.id || body.request_id }, request: jreq() }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        return json({ success: true, message: 'Request approved.', request_id: body.id || body.request_id });
      }
      if (action === 'reject') {
        const r = await normalize(await W.approvalReject(env, session, { params: { id: body.id || body.request_id }, request: jreq() }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        return json({ success: true, message: 'Request rejected.', request_id: body.id || body.request_id });
      }
      return notImplemented(file, action);
    }

    // ============================================================ settings
    case 'settings_api.php': {
      if (action === 'get' || action === '') {
        const r = await normalize(await A.settingsGet(env, session));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'save') {
        const ct = (request.headers.get('content-type') || '').toLowerCase();
        // Multipart (logo upload): parse form data, store file via D1 BLOB, merge text fields.
        if (ct.includes('multipart/form-data')) {
          let form;
          try { form = await request.formData(); } catch { return json({ success: false, message: 'Invalid form data.' }, 400); }
          const entries = {};
          const file = form.get('school_logo') || form.get('file') || form.get('photo');
          for (const [k, v] of form.entries()) {
            if (typeof v === 'string') entries[k] = v;
          }
          if (file && typeof file !== 'string') {
            const { validateUpload, safeKey, putFile } = await import('./storage.js');
            const bytes = new Uint8Array(await file.arrayBuffer());
            const v = validateUpload(env, file.type, bytes.length);
            if (v.error) return json({ success: false, message: v.error }, 413);
            const key = safeKey('logo', session.uid, file.name);
            await putFile(env, key, bytes, v.contentType, { uploaded_by: session.uid });
            entries.school_logo = key;
          }
          if (Object.keys(entries).length) {
            const r = await normalize(await A.settingsSave(env, session, { request: new Request(request.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(entries) }) }));
            if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
          }
          return json({ success: true, message: 'Settings saved.' });
        }
        // JSON (no file): standard path
        const r = await normalize(await A.settingsSave(env, session, { request: jreq() }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        return json({ success: true, message: 'Settings saved.' });
      }
      if (action === 'get_group') {
        // Ported from settings_api.php::getSettingsByGroup().
        const group = (url.searchParams.get('group') || '').trim();
        if (!group) return json({ success: false, message: 'Group parameter is required' });
        const r = await normalize(await A.settingsGroup(env, session, { params: { group } }));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'templates') {
        // Admin-only Telegram template catalogue: current value, built-in default
        // (for Reset), allowed placeholders and validation limits (for Preview).
        const r = await normalize(await A.settingsTemplates(env, session));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'preview_clear_student_data') {
        if (session.role !== 'Administrator') return json({ success: false, message: 'Administrator access required.' }, 403);
        const scope = String(body.scope || 'all');
        const w = []; const bnd = [];
        if (scope === 'grade' && body.grade) { w.push('grade = ?'); bnd.push(body.grade); }
        else if (scope === 'grade_section' && body.grade && body.section) { w.push('grade = ?', 'section = ?'); bnd.push(body.grade, body.section); }
        else if (scope !== 'all') return json({ success: false, message: 'Invalid scope/grade/section.' });
        const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
        const n = await one(env.DB, `SELECT COUNT(*) c FROM students ${where}`, ...bnd);
        const idRows = await all(env.DB, `SELECT id, school_id, student_id, photo FROM students ${where}`, ...bnd);
        const ids = idRows.map((x) => Number(x.id)).filter(Number.isFinite);
        const idsSql = ids.length ? ids.join(',') : 'NULL';
        const cw = ids.length ? `student_id IN (${idsSql})` : '1=0';
        const c = async (sql) => (await one(env.DB, sql))?.c || 0;
        const related_counts = {};
        for (const t of ['attendance','attendance_notification_logs','student_guardians','learner_status','risk_alerts','risk_interventions','student_risk_cache','approval_requests','guardian_registration_tokens','scan_audit_preserved','message_log_preserved']) {
          const tbl = t.replace('_preserved','');
          if (tbl === 'message_log') { related_counts[t] = await c(`SELECT COUNT(*) c FROM message_log`); continue; }
          if (tbl === 'scan_audit') { related_counts[t] = ids.length ? await c(`SELECT COUNT(*) c FROM scan_audit WHERE ${cw}`) : 0; continue; }
          related_counts[t] = ids.length ? await c(`SELECT COUNT(*) c FROM ${tbl} WHERE ${cw}`) : 0;
        }
        // Actual file counts from configured storage (D1 files or R2 object listing
        // is not available; D1 files table is authoritative where env.FILES is absent).
        const photoKeys = new Set(idRows.filter((r)=>!!r.photo).map((r)=>String(r.photo)));
        const proofKeys = new Set();
        if (ids.length) for (const p of (await all(env.DB, `SELECT excuse_proof_path p FROM attendance WHERE ${cw} AND excuse_proof_path IS NOT NULL AND excuse_proof_path <> ''`))) proofKeys.add(String(p.p));
        const allFileKeys = (await all(env.DB, `SELECT key FROM files`)).map((f)=>String(f.key||''));
        const ownedKeys = allFileKeys.filter((k)=>ids.some((id)=>k.includes('/'+id+'/')) || photoKeys.has(k) || proofKeys.has(k));
        const file_counts = {
          student_photos: photoKeys.size,
          excused_proofs: proofKeys.size,
          qr_images: ownedKeys.filter((k)=>k.startsWith('qrcodes/')).length,
          other_student_files: ownedKeys.filter((k)=>!k.startsWith('qrcodes/') && !photoKeys.has(k) && !proofKeys.has(k)).length,
          files_total_estimate: ownedKeys.length,
        };
        const gradeRows = await all(env.DB, `SELECT DISTINCT grade FROM students WHERE grade IS NOT NULL AND grade <> '' ORDER BY grade`);
        const sectionRows = await all(env.DB, `SELECT DISTINCT grade, section FROM students WHERE grade IS NOT NULL AND grade <> '' AND section IS NOT NULL AND section <> '' ORDER BY grade, section`);
        const sectionsByGrade = {};
        for (const r of sectionRows) (sectionsByGrade[String(r.grade)] ||= []).push(String(r.section));
        return json({ success: true, data: { scope, grade: body.grade || null, section: body.section || null, student_count: n?.c || 0, related_counts, file_counts, shared_guardians_preserved: null, orphan_guardians_eligible: null, available_grades: gradeRows.map((r)=>String(r.grade)), sections_by_grade: sectionsByGrade, preserved_categories: ['users','settings','school configuration','schema','scan_audit','message_log','webrtc','shared guardians','unrelated records'], warnings: [] } });
      }
      if (action === 'clear_student_data') {
        if (session.role !== 'Administrator') return json({ success: false, message: 'Administrator access required.' }, 403);
        const confirmText = String(body.confirm_text ?? body.confirm ?? '');
        if (confirmText !== 'CLEAR STUDENTS') return json({ success: false, message: 'Confirmation text must be exactly: CLEAR STUDENTS' });
        const scope = String(body.scope || 'all');
        const w = []; const bnd = [];
        if (scope === 'grade' && body.grade) { w.push('grade = ?'); bnd.push(body.grade); }
        else if (scope === 'grade_section' && body.grade && body.section) { w.push('grade = ?', 'section = ?'); bnd.push(body.grade, body.section); }
        else if (scope !== 'all') return json({ success: false, message: 'Invalid scope.' });
        const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
        const targets = await all(env.DB, `SELECT id, school_id, student_id, photo FROM students ${where}`, ...bnd);
        const ids = targets.map((x) => Number(x.id)).filter(Number.isFinite);
        const operationId = crypto.randomUUID();
        const idsSql = ids.length ? ids.join(',') : 'NULL';
        const countWhere = ids.length ? `student_id IN (${idsSql})` : '1=0';
        const schoolIds = targets.map((t) => String(t.school_id || t.student_id || '').trim()).filter(Boolean);

        // ---- helpers ----
        // `c` accepts optional bind params (D1 safe-parameterization).
        const c = async (sql, ...binds) => (await one(env.DB, sql, ...binds))?.c || 0;
        const REL_TABLES = ['attendance','attendance_notification_logs','student_guardians','learner_status','risk_alerts','risk_interventions','student_risk_cache','approval_requests','guardian_registration_tokens'];
        const before = { students: ids.length, scan_audit_preserved: await c(`SELECT COUNT(*) c FROM scan_audit WHERE ${countWhere}`), message_log_preserved: await c(`SELECT COUNT(*) c FROM message_log`), webrtc_participants_preserved: await c(`SELECT COUNT(*) c FROM webrtc_participants`), files: 0, student_photos: 0, excused_proofs: 0 };
        const related_before = {};
        for (const t of REL_TABLES) related_before[t] = ids.length ? await c(`SELECT COUNT(*) c FROM ${t} WHERE ${countWhere}`) : 0;
        before.related_counts = related_before;
        // import_errors attribution for target students. Previously built an unbounded
        // `raw_data LIKE '%s%' OR ... OR raw_data LIKE '%s%'` chain — for 500+ students
        // SQLite rejects it with `D1_ERROR: Expression tree is too large (maximum depth 100):
        // SQLITE_ERROR`, 500-ing clear_student_data BEFORE any deletion. Now a single
        // parameterized query: `WITH ids(s) AS (SELECT value FROM json_each(?))`, exact
        // `json_valid(raw_data)` + `json_extract(raw_data,'$.school_id') = school_id` match
        // (no substring false-matches, no SQL injection, no expression-tree explosion, no >500 cap),
        // `COUNT(DISTINCT ie.id)`. `raw_data` is `JSON.stringify(data)` (notnull); missing/null
        // `school_id`, malformed JSON, or non-matching ids are simply not counted. informational `before`.
        before.import_errors = schoolIds.length ? await c(importErrorsCountSql(), JSON.stringify(schoolIds)) : 0;

        // ---- collect exclusive file keys (D1 files / R2) ----
        const fileKeys = new Set();
        for (const t of targets) if (t.photo) { const k = String(t.photo); const stripped = k.includes('/api/files/') ? k.split('/api/files/')[1] : k; fileKeys.add(stripped); }
        if (ids.length) {
          const proofs = await all(env.DB, `SELECT excuse_proof_path p FROM attendance WHERE ${countWhere} AND excuse_proof_path IS NOT NULL AND excuse_proof_path <> ''`);
          for (const p of proofs) if (p.p) fileKeys.add(String(p.p));
          const frows = await all(env.DB, `SELECT key FROM files`);
          for (const f of frows) { const k = String(f.key || ''); if (ids.some((id) => k.includes('/' + id + '/')) || schoolIds.some((s) => k.includes(s))) fileKeys.add(k); }
        }
        // only delete keys that actually exist as file artifacts; verify against files table for D1
        const actualFileKeys = new Set((await all(env.DB, `SELECT key FROM files`)).map((f) => String(f.key)));
        const keysToDelete = [...fileKeys].filter((k) => actualFileKeys.has(k) || k.includes('/'));
        before.files = keysToDelete.length;
        before.student_photos = targets.filter((t) => !!t.photo).length;
        before.excused_proofs = ids.length ? await c(`SELECT COUNT(*) c FROM attendance WHERE ${countWhere} AND excuse_proof_path IS NOT NULL AND excuse_proof_path <> ''`) : 0;

        let dbError = null; let fileErrors = [];
        // ---- child-first deletion in ONE atomic D1 batch ----
        if (ids.length) {
          const stmts = [];
          const del = (t, col) => stmts.push(env.DB.prepare(`DELETE FROM ${t} WHERE ${col} IN (${idsSql})`));
          // children of approval_requests / risk_alerts first
          if (ids.length) stmts.push(env.DB.prepare(`DELETE FROM request_logs WHERE request_id IN (SELECT id FROM approval_requests WHERE student_id IN (${idsSql}))`));
          del('risk_interventions', 'student_id');
          stmts.push(env.DB.prepare(`DELETE FROM risk_interventions WHERE alert_id IN (SELECT id FROM risk_alerts WHERE student_id IN (${idsSql}))`));
          del('attendance_notification_logs', 'student_id');
          stmts.push(env.DB.prepare(`DELETE FROM attendance_notification_logs WHERE attendance_id IN (SELECT id FROM attendance WHERE student_id IN (${idsSql}))`));
          del('attendance_notification_logs', 'student_id');
          del('attendance', 'student_id');
          del('student_guardians', 'student_id');
          del('learner_status', 'student_id');
          del('risk_alerts', 'student_id');
          del('student_risk_cache', 'student_id');
          del('approval_requests', 'student_id');
          del('guardian_registration_tokens', 'student_id');
          // import_errors attributable to target students (exact school_id match, bounded,
          // parameterized, no substring false-matches); unrelated import_errors untouched;
          // one atomic statement inside the same env.DB.batch. See importErrorsDeleteSql().
          if (schoolIds.length) stmts.push(env.DB.prepare(importErrorsDeleteSql()).bind(JSON.stringify(schoolIds)));
          // scan_audit intentionally PRESERVED; message_log intentionally PRESERVED; webrtc PRESERVED (no student FK in actual schema)
          stmts.push(env.DB.prepare(`DELETE FROM students WHERE id IN (${idsSql})`));
          try { await env.DB.batch(stmts); } catch (e) { dbError = String(e?.message || e); }
          try { await bumpAttendanceVersion(env); } catch {}
          if (!dbError) await bumpAutomationVersions(env, { roster: true });
        }

        // ---- file cleanup (separate; partial failure reported, metadata retained for retry) ----
        let filesDeleted = 0;
        if (!dbError) {
          const { deleteFile } = await import('./storage.js');
          for (const k of keysToDelete) { try { await deleteFile(env, k); filesDeleted++; } catch (e) { fileErrors.push({ key: k, error: String(e?.message || e) }); } }
        }

        // ---- after verification (direct D1 re-query) ----
        const after = { students: await c(`SELECT COUNT(*) c FROM students WHERE id IN (${idsSql})`), related_counts: {} };
        for (const t of REL_TABLES) after.related_counts[t] = ids.length ? await c(`SELECT COUNT(*) c FROM ${t} WHERE ${countWhere}`) : 0;
        after.scan_audit_preserved = await c(`SELECT COUNT(*) c FROM scan_audit WHERE ${countWhere}`);
        after.files_remaining = keysToDelete.length ? await c(`SELECT COUNT(*) c FROM files WHERE key IN (${keysToDelete.map((k) => `'${k.replace(/'/g, "''")}'`).join(',')})`) : 0;
        const dbVerified = !dbError && after.students === 0 && Object.values(after.related_counts).every((n) => n === 0);
        const partial = !!dbError || fileErrors.length > 0 || !dbVerified;

        // Durable cleanup record (additive: reuses existing D1 handover_state key/value table).
        // Every intended file identifier and its ownership/scope is retained for authorized retry.
        if (keysToDelete.length) {
          const record = {
            operation_id: operationId,
            kind: 'clear_student_data_files',
            scope, grade: body.grade || null, section: body.section || null,
            created_by: session.uid,
            created_at: new Date().toISOString(),
            verified: dbVerified,
            files: keysToDelete.map((k) => {
              const err = fileErrors.find((f) => f.key === k);
              return { key: k, status: err ? 'failed' : 'success', error: err ? err.error : null, attempts: err ? 1 : 0 };
            }),
          };
          try {
            await env.DB.prepare(
              `INSERT INTO handover_state (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
               ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`
            ).bind('clearfiles:' + operationId, JSON.stringify(record)).run();
          } catch (e) { /* record failure surfaces as a warning below */ }
        }

        return json({
          success: !partial,
          partial,
          message: partial ? 'Student data cleanup completed partially. Some related files or records require attention.' : 'Student data cleared successfully. All intended database records were verified as deleted.',
          cleanup_operation_id: operationId,
          deleted: ids.length,
          data: {
            scope, students_deleted: ids.length, before, after,
            related_deleted: before.related_counts, files_deleted: filesDeleted,
            scan_audit_preserved: before.scan_audit_preserved, message_log_preserved: before.message_log_preserved,
            db_verified: dbVerified, db_error: dbError, file_errors: fileErrors, files_retryable: fileErrors.map((f) => f.key),
          },
        }, partial ? 207 : 200);
      }
      if (action === 'retry_clear_student_data_files') {
        if (session.role !== 'Administrator') return json({ success: false, message: 'Administrator access required.' }, 403);
        if (String(body.confirm_text ?? body.confirm ?? '') !== 'RETRY FILE CLEANUP') return json({ success: false, message: 'Confirmation text must be exactly: RETRY FILE CLEANUP' }, 400);
        const op = String(body.operation_id || '').trim();
        if (!op) return json({ success: false, message: 'operation_id is required.' }, 400);
        const stateKey = 'clearfiles:' + op;
        const row = await one(env.DB, 'SELECT value FROM handover_state WHERE key = ?', stateKey);
        if (!row) return json({ success: false, message: 'Cleanup operation not found.' }, 404);
        let record;
        try { record = JSON.parse(row.value); } catch { return json({ success: false, message: 'Cleanup record is unreadable.' }, 500); }
        if (record.kind !== 'clear_student_data_files' || !Array.isArray(record.files)) return json({ success: false, message: 'Invalid cleanup record.' }, 400);
        const { deleteFile } = await import('./storage.js');
        const errors = [];
        for (const f of record.files) {
          if (f.status === 'success') continue; // never re-delete already-completed resources
          try {
            await deleteFile(env, String(f.key));
            f.status = 'success'; f.error = null; f.attempts = (Number(f.attempts) || 0) + 1; f.verified_at = new Date().toISOString();
          } catch (e) {
            f.status = 'failed'; f.error = String(e?.message || e); f.attempts = (Number(f.attempts) || 0) + 1;
            errors.push({ key: f.key, error: f.error });
          }
        }
        const remaining = record.files.filter((f) => f.status !== 'success');
        const pending = remaining.length;
        record.retried_by = session.uid;
        record.retried_at = new Date().toISOString();
        record.final_verification = pending === 0 ? 'complete' : 'partial';
        // verify D1 metadata for D1-backed storage
        record.metadata_remaining = record.files.length
          ? (await one(env.DB, `SELECT COUNT(*) c FROM files WHERE key IN (${record.files.map((f) => `'${String(f.key).replace(/'/g, "''")}'`).join(',')})`))?.c || 0
          : 0;
        await env.DB.prepare('UPDATE handover_state SET value=?, updated_at=CURRENT_TIMESTAMP WHERE key=?').bind(JSON.stringify(record), stateKey).run();
        return json({ success: pending === 0 && record.metadata_remaining === 0, partial: pending > 0 || record.metadata_remaining > 0, operation_id: op, data: record, errors }, pending ? 207 : 200);
      }
      if (action === 'clear_cleanup_status') {
        if (session.role !== 'Administrator') return json({ success: false, message: 'Administrator access required.' }, 403);
        const op = String(body.operation_id || body.id || '').trim();
        if (!op) return json({ success: false, message: 'operation_id is required.' }, 400);
        const row = await one(env.DB, 'SELECT value, updated_at FROM handover_state WHERE key=?', 'clearfiles:' + op);
        if (!row) return json({ success: false, message: 'Cleanup operation not found.' }, 404);
        return json({ success: true, data: { value: JSON.parse(row.value), updated_at: row.updated_at } });
      }
      if (action === 'list_clear_student_data_cleanups') {
        if (session.role !== 'Administrator') return json({ success: false, message: 'Administrator access required.' }, 403);
        const rows = await all(env.DB, `SELECT key, value, updated_at FROM handover_state WHERE key LIKE 'clearfiles:%' ORDER BY updated_at DESC LIMIT 50`);
        const operations = [];
        for (const r of rows) {
          let rec = null;
          try { rec = JSON.parse(r.value); } catch { continue; }
          if (!rec || rec.kind !== 'clear_student_data_files') continue;
          const files = Array.isArray(rec.files) ? rec.files : [];
          const pending = files.filter((f) => f.status !== 'success');
          operations.push({
            operation_id: rec.operation_id || String(r.key).replace(/^clearfiles:/, ''),
            scope: rec.scope || null,
            created_at: rec.created_at || r.updated_at,
            updated_at: r.updated_at,
            total_files: files.length,
            pending_files: pending.length,
            status: pending.length === 0 ? 'complete' : 'partial',
            files: pending.map((f) => ({ key: f.key, status: f.status, error: f.error || null, attempts: f.attempts || 0 })),
          });
        }
        return json({ success: true, data: { operations, pending_operations: operations.filter((o) => o.status === 'partial').length } });
      }
      if (action === 'restore') {
        // Administrator-only restore from a backup dump (the JSON object
        // produced by action=backup -> data.json -> .tables). Destructive:
        // requires the exact confirmation phrase. dry_run returns a plan only.
        if (session.role !== 'Administrator') return json({ success: false, message: 'Administrator access required.' }, 403);
        const b = body || {};
        const confirmText = String(b?.confirm_text ?? b?.confirm ?? '');
        if (confirmText !== 'RESTORE BACKUP') return json({ success: false, message: 'Confirmation text must be exactly: RESTORE BACKUP' }, 400);
        const backup = b?.backup ?? b?.data ?? null;
        if (!backup || typeof backup !== 'object' || !backup.tables || typeof backup.tables !== 'object') {
          return json({ success: false, message: 'Invalid backup: missing tables object.' }, 400);
        }
        const actualTables = (await all(env.DB,
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name")).map((r) => r.name);
        const backupTables = Object.keys(backup.tables).filter((t) => t !== 'sqlite_sequence');
        const unknown = backupTables.filter((t) => !actualTables.includes(t));
        if (unknown.length) return json({ success: false, message: `Unknown tables in backup: ${unknown.join(', ')}` }, 400);
        const dryRun = b?.dry_run === true || b?.dry_run === 'true';
        const plan = [];
        for (const t of backupTables) {
          const rows = Array.isArray(backup.tables[t]) ? backup.tables[t] : [];
          const cols = (await all(env.DB, `PRAGMA table_info(${t})`)).map((c) => c.name);
          if (rows.length) {
            const rowCols = Object.keys(rows[0]);
            const badCols = rowCols.filter((c) => !cols.includes(c));
            if (badCols.length) return json({ success: false, message: `Table ${t}: unknown columns ${badCols.join(', ')}` }, 400);
          }
          plan.push({ table: t, rows: rows.length });
        }
        if (dryRun) return json({ success: true, data: { dry_run: true, plan } });
        const results = [];
        for (const t of backupTables) {
          const rows = Array.isArray(backup.tables[t]) ? backup.tables[t] : [];
          const cols = (await all(env.DB, `PRAGMA table_info(${t})`)).map((c) => c.name);
          const rowCols = rows.length ? Object.keys(rows[0]) : [];
          await run(env.DB, `DELETE FROM ${t}`);
          if (rows.length) {
            const colList = rowCols.join(', ');
            const placeholders = rowCols.map(() => '?').join(', ');
            const stmts = rows.map((r) => env.DB.prepare(`INSERT INTO ${t} (${colList}) VALUES (${placeholders})`).bind(...rowCols.map((c) => r[c])));
            const BATCH = 40;
            for (let i = 0; i < stmts.length; i += BATCH) {
              const chunk = stmts.slice(i, i + BATCH);
              if (chunk.length) await env.DB.batch(chunk);
            }
          }
          results.push({ table: t, restored: rows.length });
        }
        return json({ success: true, data: { restored: results } });
      }
      if (action === 'backup') {
        if (session.role !== 'Administrator') return json({ success: false, message: 'Administrator access required.' }, 403);
        const tables = (await all(env.DB,
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name")).map((r) => r.name);
        const dump = { generated_at: new Date().toISOString(), storage: storageKind(env), tables: {} };
        for (const t of tables) dump.tables[t] = await all(env.DB, `SELECT * FROM ${t}`);
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
        const name = `AttendSync_Backup_${stamp}.zip`;
        const bytes = zipCreate([
          { name: 'data.json', data: JSON.stringify(dump) },
          { name: 'README.txt', data: 'AttendSync Cloudflare/D1 backup.\nEach table is a JSON array under tables.<name>.\nTable schema: cloudflare/d1/schema.sql.\n' },
        ]);
        return new Response(bytes, {
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="${name}"`,
            'Cache-Control': 'no-store',
          },
        });
      }
      // Destructive maintenance actions are deliberately not exposed.
      return notImplemented(file, action);
    }

    // ============================================================ sf4
    case 'sf4_config_api.php': {
      const isSave = MUTATING.has(method);
      const r = await normalize(await (isSave ? R.sf4ConfigSave(env, session, { request: jreq() }) : R.sf4ConfigGet(env, session)));
      return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
    }
    case 'sf4_snapshot_api.php': {
      if (action === 'generate') {
        const r = await normalize(await R.sf4Generate(env, session, { request: jreq() }));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'finalize') {
        const r = await normalize(await R.sf4Finalize(env, session, {
          params: { id: body.id || body.snapshot_id || url.searchParams.get('id') },
          request: jreq(),
        }));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'history' || action === '') {
        const r = await normalize(await R.sf4History(env, session, { url }));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      return notImplemented(file, action);
    }

    // ============================================================ users
    case 'user_api.php': {
      if (action === 'list' || action === '') {
        const r = await normalize(await A.usersList(env, session, { url }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const data = r.body.data || [];
        return json({ success: true, data, total: Array.isArray(data) ? data.length : 0 });
      }
      if (action === 'update_profile') {
        const r = await normalize(await A.profileUpdate(env, session, { request: jreq() }));
        return r.passthrough || (r.status >= 400 ? json({ success: false, message: r.body?.message || 'Error' }, r.status) : envelope(r.body));
      }
      if (action === 'reset_password') {
        const r = await normalize(await A.userResetPassword(env, session, { params: { id: body.user_id || body.id }, request: jreq() }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        return json({ success: true, message: 'Password reset.' });
      }
      if (action === 'import') {
        const r = await normalize(await A.usersImport(env, session, { request }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        return json({ success: true, message: `Imported ${r.body.data.imported} of ${r.body.data.total}.`, data: r.body.data });
      }
      if (action === 'download_template') {
        const r = await normalize(await A.userTemplate(env, session, { url }));
        return r.passthrough || r.body;
      }
      if (action === 'check_assignment') {
        const r = await normalize(await A.userCheckAssignment(env, session, { url }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        const d = r.body.data || {};
        return json({ exists: !!d.exists, teacher_name: d.teacher_name || (d.user ? studentFullName(d.user) : null), teacher_id: d.user?.id ?? null });
      }
      // ---- ported from backend/user_api.php (get/create/update/delete/get_teachers) ----
      if (action === 'get') {
        const r = await normalize(await A.userGet(env, session, { params: { id: url.searchParams.get('id') || body.id } }));
        if (r.passthrough) return r.passthrough;
        return r.status >= 400 ? json({ success: false, message: r.body?.message || 'User not found' }, r.status) : envelope(r.body);
      }
      if (action === 'create') {
        // PHP restricts this endpoint to Teacher/Guard: Administrator accounts
        // are managed via Settings only.
        if (String(body.role || '') === 'Administrator') {
          return json({ success: false, message: 'Invalid role. Must be Teacher or Guard. Administrator accounts are managed via Settings.' });
        }
        const r = await normalize(await A.userCreate(env, session, { request: jsonRequest(request, body) }));
        if (r.passthrough) return r.passthrough;
        if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Failed to create user' }, r.status);
        return json({ success: true, message: 'User created successfully', data: { id: r.body?.data?.id } });
      }
      if (action === 'update') {
        const id = body.id ?? url.searchParams.get('id');
        // PHP blocks Administrator accounts through this endpoint.
        const target = await one(env.DB, 'SELECT role FROM users WHERE id = ?', id);
        if (target?.role === 'Administrator') {
          return json({ success: false, message: 'Administrator accounts cannot be modified through User Management. Use Settings instead.' });
        }
        const r = await normalize(await A.userUpdate(env, session, { params: { id }, request: jreq() }));
        if (r.passthrough) return r.passthrough;
        if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Failed to update user' }, r.status);
        return json({ success: true, message: 'User updated successfully' });
      }
      if (action === 'delete') {
        const r = await normalize(await A.userDelete(env, session, { params: { id: body.id ?? url.searchParams.get('id') } }));
        if (r.passthrough) return r.passthrough;
        if (r.status >= 400) return json({ success: false, message: r.body?.message || 'Failed to delete user' }, r.status);
        return json({ success: true, message: 'User deleted successfully' });
      }
      if (action === 'get_teachers') {
        const r = await normalize(await A.usersTeachers(env, session));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const teachers = (r.body?.data?.teachers || []).map((t) => ({
          ...t,
          full_name: [t.first_name, t.middle_name ? `${String(t.middle_name)[0]}.` : '', t.last_name].filter(Boolean).join(' ').trim(),
          display_name: `${t.last_name}, ${t.first_name}`,
        }));
        return json({ success: true, data: teachers });
      }
      return notImplemented(file, action);
    }

    // ============================================================ registration
    case 'register_student.php': {
      // GET previews (previously implemented nowhere -> HTTP 501).
      //  - generate_qr=<id>            : student QR SVG (same content the save path persists)
      //  - generate_guardian_qr=<id>  : the REAL guardian QR when the id already resolves
      //                                 to a student with a guardian; otherwise 404 with
      //                                 code GUARDIAN_REGISTRATION_REQUIRED. Never invents
      //                                 a guardian or a fake token.
      const GEN_RE = /^[A-Za-z0-9_\-]{1,64}$/;
      if (url.searchParams.has('generate_qr')) {
        if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot render QR codes.');
        const pid = String(url.searchParams.get('generate_qr') || '').trim();
        if (!GEN_RE.test(pid)) return json({ success: false, message: 'Invalid QR preview id.' }, 400);
        const QRCode = (await import('qrcode')).default;
        return qrSvgResponseRaw(QRCode, pid);
      }
      if (url.searchParams.has('generate_guardian_qr')) {
        if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot render guardian QR codes.');
        const pid = String(url.searchParams.get('generate_guardian_qr') || '').trim();
        if (!GEN_RE.test(pid)) return json({ success: false, message: 'Invalid QR preview id.' }, 400);
        const QRCode = (await import('qrcode')).default;
        const stu = await one(env.DB,
          'SELECT id, student_id, grade, section, guardian_name, guardian_contact FROM students WHERE student_id = ? OR school_id = ?', pid, pid);
        if (stu) {
          if (session.role === 'Teacher') {
            const okScope = session.grade && session.section
              && String(stu.grade) === String(session.grade)
              && String(stu.section) === String(session.section);
            if (!okScope) return legacyError(403, 'Forbidden: student is outside your assigned class.');
          }
          const resolution = await resolveStudentGuardian(env, stu);
          if (resolution.match === 'ambiguous') {
            return json({
              success: false, code: 'GUARDIAN_AMBIGUOUS',
              message: 'Multiple guardian records match this student. Link the correct guardian from the student record.',
            }, 409);
          }
          if (!resolution.guardian) {
            return json({
              success: false, code: 'GUARDIAN_REGISTRATION_REQUIRED',
              message: 'No guardian record exists for this student yet. The Guardian QR is issued when a guardian is registered and linked.',
            }, 404);
          }
          const bot = (await settingsMap(env.DB)).telegram_bot_username || 'AttendSyncGuardianBot';
          const token = await ensureGuardianToken(env, resolution.guardian);
          return qrSvgResponse(QRCode, bot, pid, env, token);
        }
        // Registration preview (student not saved yet): there is no guardian
        // record by definition, so no truthful QR exists. Say so explicitly.
        return json({
          success: false, code: 'GUARDIAN_REGISTRATION_REQUIRED',
          message: 'The Guardian QR is issued after registration, once a guardian record exists.',
        }, 404);
      }
      if (action === 'peek_student_id') {
        // Ported from register_student.php::attendsyncAllocateStudentId() via
        // the same allocator the save path uses, so the previewed id is exactly
        // the id that will be assigned. Allocates nothing.
        const r = await normalize(await A.studentNextId(env));
        return json({ success: true, data: { student_id: r.body?.data?.student_id ?? null } });
      }
      if (action === 'get_sections') {
        const grade = url.searchParams.get('grade') || '';
        if (!grade) return json({ success: false, message: 'Grade is required' });
        const rows = await all(env.DB, "SELECT DISTINCT section FROM students WHERE grade = ? AND section IS NOT NULL AND section <> '' ORDER BY section ASC", grade);
        return json({ success: true, data: rows.map((x) => x.section) });
      }
      if (action === '' && MUTATING.has(method)) {
        // Administrators register directly; Teachers submit an approval request
        // (same split as the PHP endpoint).
        if (session.role === 'Teacher') {
          const requestBody = { ...body };
          const photoKey = await extractManualPhoto(env, request, session, 'pending-' + (session.uid || 'teacher'));
          if (photoKey) requestBody.photo = photoKey;
          const r = await normalize(await W.approvalCreate(env, session, {
            request: jsonRequest(request, { request_type: 'register', request_data: requestBody }),
          }));
          if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
          return json({ success: true, is_pending: true, is_teacher: true, message: 'Submitted for approval.', request_id: r.body?.data?.id, data: r.body?.data });
        }
        const adminBody = { ...body };
        const adminPhotoKey = await extractManualPhoto(env, request, session, 'manual');
        if (adminPhotoKey) adminBody.photo = adminPhotoKey;
        const r = await normalize(await A.studentCreate(env, session, { request: jsonRequest(request, adminBody) }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || r.body?.errors?.[0] || 'Error', errors: r.body?.errors }, r.status || 400);
        return json({ success: true, message: 'Student registered.', data: r.body.data, student_id: r.body.data?.student_id });
      }
      return notImplemented(file, action);
    }

    // ============================================================ imports
    case 'import_students.php': {
      if (action === 'preview') {
        const r = await normalize(await R.importStudents(env, session, { request, preview: true }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        return json({ success: true, action: 'preview', session_role: session.role, is_teacher: session.role === 'Teacher', teacher_grade: session.grade, teacher_section: session.section, data: r.body.data });
      }
      if (action === 'get_pending_error') {
        const id = body.id || url.searchParams.get('id') || url.searchParams.get('error_id');
        const row = await one(env.DB, 'SELECT * FROM import_errors WHERE id = ?', id);
        if (!row) return json({ success: false, message: 'Error record not found.' }, 404);
        return json({ success: true, data: row });
      }
      if (action === 'get_pending_errors') {
        const r = await normalize(await R.importErrors(env, session, { url: u({ session_id: url.searchParams.get('session_id'), status: 'pending' }) }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const data = r.body.data || [];
        return json({ success: true, data, count: data.length });
      }
      if (action === 'clear_pending_errors') {
        const sid = body.import_session_id || body.session_id || url.searchParams.get('session_id');
        const res = await env.DB.prepare("DELETE FROM import_errors WHERE status = 'pending' AND (? IS NULL OR import_session_id = ?)").bind(sid || null, sid || null).run();
        return json({ success: true, message: 'Pending errors cleared.', deleted: res.meta?.changes || 0 });
      }
      if (action === 'mark_imported') {
        const id = body.id || body.error_id;
        await env.DB.prepare("UPDATE import_errors SET status = 'resolved' WHERE id = ?").bind(id).run();
        return json({ success: true, message: 'Marked as imported.', status: 'resolved' });
      }
      if (action === '' && MUTATING.has(method)) {
        const r = await normalize(await R.importStudents(env, session, { request }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        const data = (r.body && typeof r.body === 'object' && r.body.data !== undefined) ? r.body.data : (r.body || {});
        const imported = Number(data.imported ?? 0) || 0;
        const total = Number(data.total ?? 0) || 0;
        const isPending = !!(data?.is_pending || r.body?.is_pending);
        const isTeacher = !!(data?.is_teacher || r.body?.is_teacher);
        const requestId = data?.request_id || r.body?.request_id || null;
        const msg = isPending
          ? `Submitted ${data?.submitted ?? imported} of ${total} for approval.`
          : `Imported ${imported} of ${total}.`;
        return json({ success: true, message: msg, data, is_pending: isPending, is_teacher: isTeacher, request_id: requestId });
      }
      return notImplemented(file, action);
    }

    case 'recent_imports.php': {
      if (action === 'clear') {
        await env.DB.prepare('DELETE FROM import_errors WHERE status <> \'resolved\'').run();
        return json({ success: true, data: [] });
      }
      const r = await normalize(await R.importRecent(env, session, { url }));
      if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
      const d = r.body.data;
      return json({ success: true, data: Array.isArray(d) ? d : (d.imports || []) });
    }

    // ============================================================ telegram
    case 'telegram_api.php': {
      // Legacy PHP parity: backend/telegram_api.php supports
      //   bot_status / webhook_status / diagnose (admin-gated status/diagnostics)
      // plus the 'status' name the Worker-era callers used. Map onto the modern
      // handlers. 'test'/'send'/'webhook_setup'/'webhook_delete' remain
      // notImplemented here — the modern surfaces (messaging, webhook receiver,
      // broadcast) cover the same workflows.
      const map = {
        bot_status: I.telegramStatus,
        webhook_status: I.telegramStatus,
        status: I.telegramStatus,
        diagnose: I.telegramDiagnose,
      };
      if (!map[action]) {
        return json({
          success: false,
          message: `Invalid action. Available actions: test, send, bot_status, webhook_status, webhook_setup, webhook_delete, diagnose`,
          expected_webhook_url: String(url?.pathname || ''),
        }, 400);
      }
      const r = await normalize(await map[action](env, session, { url }));
      if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status);
      return envelope(r.body);
    }

    // ============================================================ messaging
    case 'messaging_api.php': {
      if (action === 'send') {
        // legacyBody() consumes JSON request streams; pass parsed body for JSON and raw request for multipart.
        const ct = String(request.headers.get('content-type') || '').toLowerCase();
        const r = await normalize(await M.messagesSend(env, session, {
          request: ct.includes('multipart/form-data') ? request : jreq(),
          body: (!ct.includes('multipart/form-data') && body && typeof body === 'object') ? body : undefined,
          url,
        }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error', ...(r.body?.code ? { code: r.body.code } : {}) }, r.status || 400);
        return json({ success: true, message: 'Message processed.', data: r.body.data });
      }
      if (action === 'history' || action === 'thread') {
        const r = await normalize(await M.messagesThread(env, session, { url, params: {} }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        const d = r.body?.data || {};
        const arr = Array.isArray(d) ? d : (d.messages || d.history || []);
        return json({ success: true, data: arr, total: d.total ?? arr.length });
      }
      if (action === 'mark_read') {
        const r = await normalize(await M.messagesMarkRead(env, session, { url, params: {}, request: jreq() }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 400);
        return json({ success: true, data: r.body?.data });
      }
      if (action === 'conversations') {
        const r = await normalize(await M.messagesConversations(env, session, { url }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
        return json({ success: true, data: r.body?.data?.conversations || [], total: r.body?.data?.total || 0 });
      }
      if (action === 'unsend' || action === 'unsend_for_everyone') {
        // Authenticated server-side Admin unsend; safe parameterized SQL; conversation + sender ownership; idempotent.
        const r = await normalize(await M.messageUnsend(env, session, { request: jreq(), body, params: {} }));
        if (r.passthrough || r.status >= 400) return json({ success: false, message: r.body?.message || 'Error', ...(r.body?.code ? { code: r.body.code } : {}) }, r.status || 400);
        return json({ success: true, message: M.UNSENT_MESSAGE_TEXT || 'You unsent a message.', data: r.body?.data });
      }
      return notImplemented(file, action);
    }

    // ============================================================ media
    case 'serve_photo.php': {
      // Accepts ?p=uploads/students/<name> (the frontend's photoUrl helper),
      // plus ?id=/?student_id=. Always authorize through student ownership/scope.
      let id = url.searchParams.get('id') || url.searchParams.get('student_id');
      const p = url.searchParams.get('p');
      if (!id && p) {
        const raw = String(p || '').trim();
        const base = raw.replace(/^.*[\/]/, '').replace(/[^A-Za-z0-9._-]/g, '');
        const stem = base.replace(/\.[a-z0-9]+$/i, '');
        const candidates = [];
        if (raw.startsWith('photo/')) candidates.push(raw);
        const mapped = raw.replace(/^uploads\/students\//, 'photo/');
        if (mapped.startsWith('photo/')) candidates.push(mapped);
        for (const key of candidates) {
          const owner = await one(env.DB, 'SELECT id FROM students WHERE photo = ?', key);
          if (owner) { id = owner.id; break; }
        }
        if (!id) {
          const row = await one(env.DB, 'SELECT id FROM students WHERE student_id = ? OR school_id = ? OR id = ?', stem, stem, /^\d+$/.test(stem) ? stem : -1);
          if (row) id = row.id;
        }
        if (!id && base) {
          const byName = await all(env.DB, "SELECT key FROM files WHERE key LIKE 'photo/%' AND key LIKE '%' || ? ORDER BY created_at DESC LIMIT 5", base);
          for (const r of byName) {
            const owner = await one(env.DB, 'SELECT id FROM students WHERE photo = ?', String(r.key));
            if (owner) { id = owner.id; break; }
          }
        }
      }
      if (!id) return json({ success: false, message: 'Student not found.' }, 404);
      const r = await normalize(await I.studentPhotoGet(env, session, { params: { id } }));
      return r.passthrough || json({ success: false, message: r.body?.message || 'Not found' }, r.status);
    }

    case 'serve_qr.php': {
      // The PHP endpoint streamed a PNG. Workers has no PNG encoder, so the
      // same payload is rendered as an SVG (the frontend <img> accepts it).
      //
      // Two surfaces:
      //   f=student_<student_id>.png  -> student QR (student_id deep link token)
      //   f=guardian_<student_id>.png -> THE student's guardian QR. Resolution is
      //                                  independent of linkage: primary linked
      //                                  guardian, any linked guardian, or the one
      //                                  guardian matching BOTH the recorded phone and
      //                                  name. Never "another person's guardian".
      //   g=<guardian_id>             -> guardian-level QR, independent of ANY
      //                                  student association. Admin: unrestricted.
      //                                  Teacher: only guardians linked to (or
      //                                  unambiguously matched by) a student in the
      //                                  teacher's class. Guard: forbidden.
      const QRCode = (await import('qrcode')).default;
      const cfg = await settingsMap(env.DB);
      const bot = cfg.telegram_bot_username || 'AttendSyncGuardianBot';
      const scoped = (stu) => session.role !== 'Teacher'
        || (!!session.grade && !!session.section
          && String(stu.grade) === String(session.grade)
          && String(stu.section) === String(session.section));

      const gParam = url.searchParams.get('g');
      if (gParam !== null && gParam !== '') {
        if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot view guardian QR codes.');
        const gid = Number(gParam);
        if (!Number.isInteger(gid) || gid <= 0) return json({ success: false, message: 'Invalid guardian id.' }, 400);
        const gRow = await one(env.DB, 'SELECT id, full_name, phone_number, telegram_token FROM guardians WHERE id = ?', gid);
        if (!gRow) return json({ success: false, message: 'Guardian not found.' }, 404);
        if (session.role === 'Teacher') {
          const linkedClass = await one(env.DB,
            `SELECT 1 AS ok
               FROM student_guardians sg JOIN students s ON s.id = sg.student_id
              WHERE sg.guardian_id = ? AND s.grade = ? AND s.section = ? LIMIT 1`,
            gid, session.grade, session.section);
          const matchedClass = linkedClass ? null : (session.grade && session.section ? await one(env.DB,
            `SELECT 1 AS ok FROM students s
              WHERE s.grade = ? AND s.section = ?
                AND s.guardian_contact = ? AND LOWER(TRIM(s.guardian_name)) = LOWER(TRIM(?)) LIMIT 1`,
            session.grade, session.section, gRow.phone_number, gRow.full_name) : null);
          if (!linkedClass && !matchedClass) {
            return json({ success: false, message: 'Forbidden: guardian is not linked to a student in your assigned class.' }, 403);
          }
        }
        const token = await ensureGuardianToken(env, gRow);
        return qrSvgResponse(QRCode, bot, String(gRow.id), env, token, { 'X-QR-Type': 'guardian' });
      }

      // Nonfunctional real-time preview (no token, not scannable, no linking).
      const preview = url.searchParams.get('preview');
      if (preview !== null && preview !== undefined) {
        const payload = `ATTENDSYNC_GUARDIAN_PREVIEW:${preview}`.slice(0, 256);
        return qrSvgResponseRaw(QRCode, payload, { 'X-QR-Type': 'guardian-preview', 'Cache-Control': 'no-store' });
      }

      const f = (url.searchParams.get('f') || '').replace(/\.png$/i, '');
      const m = /^(student|guardian)[_-](.+)$/.exec(f);
      if (!m) return json({ success: false, message: 'Bad QR filename.' }, 400);
      const stu = await one(env.DB,
        'SELECT id, student_id, grade, section, guardian_name, guardian_contact FROM students WHERE student_id = ?', m[2]);
      if (!stu) return json({ success: false, message: 'Student not found.' }, 404);
      if (!scoped(stu)) return json({ success: false, message: 'Forbidden: student is outside your assigned class.' }, 403);
      if (m[1] === 'student') {
        return qrSvgResponse(QRCode, bot, m[2], env, null, { 'X-QR-Type': 'student' });
      }
      if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot view guardian QR codes.');
      const resolution = await resolveStudentGuardian(env, stu);
      if (resolution.match === 'ambiguous') {
        return json({
          success: false, code: 'GUARDIAN_AMBIGUOUS',
          message: 'Multiple guardian records match this student. Link the correct guardian from the student record.',
        }, 409);
      }
      if (!resolution.guardian) {
        // No guardian record yet: render a per-student, single-use registration
        // QR. It points at the public registration page and carries no student
        // or guardian PII - only an opaque signed token.
        let reg;
        try {
          reg = await ensureGuardianRegistrationToken(env, stu.id, session.uid);
        } catch (e) {
          console.error('[serve_qr] registration token unavailable:', e?.message || e);
          return json({
            success: false, code: 'REGISTRATION_TOKEN_UNAVAILABLE',
            message: 'Guardian registration is temporarily unavailable. Please try again.',
          }, 503);
        }
        if (!reg) {
          return json({
            success: false, code: 'REGISTRATION_TOKEN_UNAVAILABLE',
            message: 'Could not create a guardian registration link.',
          }, 503);
        }
        const origin = new URL(request.url).origin;
        const payload = `${origin}/guardian-register.html?t=${encodeURIComponent(reg.token)}`;
        return qrSvgResponseRaw(QRCode, payload, {
          'X-QR-Type': 'guardian-registration',
          'X-Registration-Expires': String(reg.expires_at || ''),
        });
      }
      const token = await ensureGuardianToken(env, resolution.guardian);
      return qrSvgResponse(QRCode, bot, m[2], env, token, { 'X-QR-Type': 'guardian' });
    }

    // ============================================================ exports
    case 'export_students.php': {
      if (session.role === 'Guard') return legacyError(403, 'Forbidden: Guard accounts cannot export the student registry.');
      // Ported from backend/export_students.php. Fail-closed Teacher scope:
      // a Teacher's session class is authoritative and cannot be widened by
      // query parameters, and ?scope=selected is forced back to 'filtered'.
      let scope = (url.searchParams.get('scope') || 'filtered').trim();
      let grade = (url.searchParams.get('grade') || '').trim();
      let section = (url.searchParams.get('section') || '').trim();
      const search = (url.searchParams.get('search') || '').trim();
      const status = (url.searchParams.get('status') || '').trim();
      const telegram = (url.searchParams.get('telegram') || '').trim();
      const registration = (url.searchParams.get('registration') || '').trim();
      const selectedIds = (url.searchParams.get('ids') || '')
        .split(',').map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n));

      if (session.role === 'Teacher') {
        if (!session.grade || !session.section) {
          return json({ success: false, message: 'Unauthorized: Missing teacher class assignment.' }, 403);
        }
        grade = session.grade;
        section = session.section;
        scope = 'filtered';
      }

      const w = []; const bnd = [];
      if (scope === 'selected' && selectedIds.length > 0) {
        const groups = chunkArray(selectedIds, 90).map((g) => `s.id IN (${g.map(() => '?').join(',')})`);
        w.push(`(${groups.join(' OR ')})`);
        bnd.push(...selectedIds);
      } else {
        if (search) {
          if (/^(STU-|SCH-)/i.test(search) || /^\d+$/.test(search)) {
            w.push('(s.student_id LIKE ? OR s.school_id LIKE ?)');
            bnd.push(`%${search}%`, `%${search}%`);
          } else { w.push('s.last_name LIKE ?'); bnd.push(`${search}%`); }
        }
        if (grade) { w.push('s.grade = ?'); bnd.push(grade); }
        if (section) { w.push('LOWER(s.section) = LOWER(?)'); bnd.push(section.trim()); }
        if (telegram === 'linked') {
          w.push("(LOWER(COALESCE(g.telegram_status,'')) = 'linked' OR LOWER(COALESCE(s.telegram_status,'')) = 'linked')");
        } else if (telegram === 'pending') {
          w.push("(COALESCE(g.telegram_status,'') IN ('', 'Pending', 'pending') AND COALESCE(s.telegram_status,'') IN ('', 'Pending', 'pending'))");
        }
        if (registration === 'today') w.push("date(s.created_at) = date('now')");
        else if (registration === 'week' || registration === 'recent') w.push("s.created_at >= datetime('now','-7 days')");
        else if (registration === 'month') w.push("s.created_at >= datetime('now','-30 days')");
        if (status) { w.push('s.status = ?'); bnd.push(status); }
      }
      const where = w.length ? `WHERE ${w.join(' AND ')}` : '';
      const rows = await all(env.DB,
        `SELECT s.student_id, s.first_name, s.middle_name, s.last_name, s.grade, s.section,
                COALESCE(g.full_name, s.guardian_name) AS guardian_name,
                COALESCE(g.phone_number, s.guardian_contact) AS contact,
                s.status, COALESCE(g.telegram_status, s.telegram_status, 'Pending') AS telegram_status,
                s.created_at
           FROM students s
           LEFT JOIN student_guardians sg ON sg.student_id = s.id AND sg.is_primary = 1
           LEFT JOIN guardians g ON g.id = sg.guardian_id
           ${where}
           ORDER BY s.grade, s.section, s.last_name, s.first_name`, ...bnd);

      const header = ['Student ID', 'Last Name', 'First Name', 'Middle Name', 'Grade', 'Section',
        'Guardian Name', 'Contact Number', 'Status', 'Telegram Status', 'Date Registered'];
      const ucfirst = (v) => { const s = String(v ?? ''); return s ? s[0].toUpperCase() + s.slice(1) : s; };
      const outRows = [header, ...rows.map((r) => [
        r.student_id, r.last_name, r.first_name, r.middle_name, r.grade, r.section,
        r.guardian_name, r.contact, ucfirst(r.status), ucfirst(r.telegram_status), r.created_at,
      ])];
      const n = manilaNow();
      const filename = `Students_Export_${n.date}_${n.time.slice(0, 5).replace(':', '')}.csv`;
      return new Response(toCsv(outRows), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    case 'excel_export.php': {
      // The original PHP `excel_export.php` produced an SF4 workbook:
      //   mode=all  -> school-wide SF4, Administrators only (403 otherwise)
      //   class mode -> the attendance page's class export (documented in
      //                 LEGACY_ENDPOINT_MATRIX.md as the SF2 xlsx path).
      if ((url.searchParams.get('mode') || '') === 'all') {
        const denied = requireAdmin(session);
        if (denied) return legacyError(403, 'Only Administrators can export all classes');
        const sf4r = await normalize(await R.reportSf4(env, session, { url: u({ format: 'xlsx' }) }));
        if (sf4r.passthrough) return sf4r.passthrough;
        return json({ success: false, message: sf4r.body?.message || 'Error' }, sf4r.status || 500);
      }
      const r = await normalize(await R.reportSf2(env, session, { url: u({ format: 'xlsx' }) }));
      return r.passthrough || json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
    }
    case 'sf2_excel_export.php': {
      const r = await normalize(await R.reportSf2(env, session, { url: u({ format: 'xlsx' }) }));
      return r.passthrough || json({ success: false, message: r.body?.message || 'Error' }, r.status || 500);
    }

    default:
      return notImplemented(file, action);
  }
}
