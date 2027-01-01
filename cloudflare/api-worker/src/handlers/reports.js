/**
 * Reports / exports / imports. Ported from excel_export.php, export_students.php,
 * sf2_excel_export.php, sf4_snapshot_api.php and import_students.php.
 */
import {
  all, one, run, ok, fail, json, requireAdmin, scopedClass, settingsMap,
  toCsv, manilaToday, isValidDate, validateStudentInput, validateNameFormat,
  validateSchoolIdFormat, convertBirthdate, normalizeEnrollmentType, isValidPhone,
  normalizePhoneNumber, attendanceSettingsMap,
} from '../core.js';
import { computeDailyAttendance, monthAttendanceSummary, mergeDailyStatus, isSchoolDay, makeCalCache, loadSchoolCalendar, makeSchoolDayFn, isDayFinalized, sessionFinalizedState, sessionWindows, isUnverifiedAutoMark, excludesUnverifiedAutoMarks } from '../attendance.js';
import { bumpAttendanceVersion, bumpAutomationVersions } from '../cache.js';
import { xlsxWrite, xlsxRead, parseCsv, zipRead, XLSX_STYLE } from '../xlsx.js';
import { attachGuardianForNewStudent } from '../guardian.js';
import { readJson, allocateStudentIdBlock, formatStudentId } from './academic.js';
import { renderSf2, renderSf4 } from '../template-xlsx.js';
import { randomToken } from '../core.js';
import { recordUsage } from '../metrics.js';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function fileResponse(bytes, filename, type = XLSX_TYPE) {
  return new Response(bytes, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
}
function wantCsv(url) { return (url.searchParams.get('format') || '').toLowerCase() === 'csv'; }

/** Split an array into parameter-batched chunks (D1 binds cap at ~100). */
function inChunks(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// =====================================================================
// School config + principal resolution
// ---------------------------------------------------------------------
// Faithful port of backend/excel/excel_data.php::getSchoolConfig() and
// getPrincipalDisplayName(). This is the SINGLE source of truth for the
// school name / id / region / division that appears on SF2 and SF4 and for
// the Principal who is written into the SF4 "Prepared and Submitted by"
// / School Head signature block.
//
// Canonical principal precedence (first non-empty wins):
//   principal_name > school_head_name > school_head > principal
// Hardcoded legacy placeholder names are treated as "Not Assigned Yet".
// =====================================================================
const SCHOOL_CONFIG_DEFAULTS = {
  school_name: 'Agusan del Sur National Science High School',
  school_id: '304704',
  division: 'Agusan del Sur',
  district: '',
  region: 'CARAGA',
};
const PRINCIPAL_ALIASES = ['principal_name', 'school_head_name', 'school_head', 'principal'];
const FAKE_PRINCIPALS = ['algerd pogi', 'german talagon', 'algerd', 'german'];

export function resolveSchoolConfig(cfg) {
  const pick = (k) => {
    const v = cfg ? cfg[k] : '';
    return v === null || v === undefined ? '' : String(v).trim();
  };
  const out = { ...SCHOOL_CONFIG_DEFAULTS };
  for (const k of ['school_name', 'school_id', 'division', 'district', 'region']) {
    const v = pick(k);
    if (v) out[k] = v;
  }
  let principal = '';
  for (const alias of PRINCIPAL_ALIASES) {
    const v = pick(alias);
    if (v) { principal = v; break; }
  }
  const lower = principal.toLowerCase();
  if (!principal || lower === 'null' || FAKE_PRINCIPALS.includes(lower)) principal = 'Not Assigned Yet';
  out.principal = principal;
  return out;
}

/** Full name of a user (used for SF4 "Prepared by"), mirroring sf4_config_api.php. */
async function userFullName(env, uid) {
  if (!uid) return 'Not Assigned Yet';
  const u = await one(env.DB, 'SELECT first_name, middle_name, last_name, suffix FROM users WHERE id = ?', uid);
  if (!u) return 'Not Assigned Yet';
  const full = [u.first_name, u.middle_name, u.last_name, u.suffix]
    .map((x) => (x || '').trim()).filter(Boolean).join(' ');
  return full || 'Not Assigned Yet';
}

// =====================================================================
// SF2 — daily attendance matrix for a class + month
// =====================================================================
async function buildSf2(env, session, url) {
  // Defense in depth (router/legacy allowlists are primary): Guards never
  // receive SF2/SF4 class reports. (Stabilization 2026-12-15)
  if (session.role === 'Guard') return { error: fail('Forbidden: Guard accounts cannot access SF2/SF4 reports.', 403) };
  const month = parseInt(url.searchParams.get('month') || String(new Date().getUTCMonth() + 1), 10);
  const year = parseInt(url.searchParams.get('year') || String(new Date().getUTCFullYear()), 10);
  const scope = scopedClass(session, url);
  if (scope.error) return { error: scope.error };
  const w = ["s.status = 'Active'"]; const bnd = [];
  if (scope.grade) { w.push('s.grade = ?'); bnd.push(scope.grade); }
  if (scope.section) { w.push('s.section = ?'); bnd.push(scope.section); }
  // Canonical SF2 roster order (deterministic): Male, Female, others; then name with stable ID tiebreakers.
  // Must match handlers/attendance.js attendanceMatrix and template-xlsx renderSf2 grouping.
  const students = await all(env.DB,
    `SELECT id, student_id, first_name, middle_name, last_name, gender, grade, section
       FROM students s
      WHERE ${w.join(' AND ')}
      ORDER BY
        CASE WHEN lower(COALESCE(s.gender,''))='male' THEN 0 WHEN lower(COALESCE(s.gender,''))='female' THEN 1 ELSE 2 END,
        lower(COALESCE(s.last_name,'')) ASC,
        lower(COALESCE(s.first_name,'')) ASC,
        lower(COALESCE(s.middle_name,'')) ASC,
        COALESCE(s.student_id,'') ASC,
        s.id ASC`,
    ...bnd);
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  // Lexical range keeps the (attendance_date) index usable; substr() can't be indexed.
  const monthStart = `${ym}-01`;
  const nextMonth = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const rows = await all(env.DB,
    `SELECT a.student_id, a.attendance_date, a.session, a.status, a.scanner_source, a.remarks, a.time_in, a.time_out FROM attendance a WHERE a.attendance_date >= ? AND a.attendance_date < ? AND a.student_id IN (SELECT id FROM students s WHERE ${w.join(' AND ')})`,
    monthStart, nextMonth, ...bnd);
  // Unverified 'system' auto-marks are not absences; exclude from SF2 Excel.
  const settingsRow = await attendanceSettingsMap(env.DB);
  const kept = excludesUnverifiedAutoMarks(settingsRow) ? rows.filter((r) => !isUnverifiedAutoMark(r)) : rows;
  const calMap = await loadSchoolCalendar(env.DB);
  const isSchoolDayFn = makeSchoolDayFn(calMap);
  const afternoonEnabled = sessionWindows(settingsRow).afternoon.enabled;
  const byStu = {};
  for (const r of kept) {
    const dkey = String(r.attendance_date || '').slice(0, 10);
    ((byStu[r.student_id] ||= {})[dkey] ||= {})[r.session] = r.status;
  }
  // Day columns come from the school calendar for the WHOLE month (same source
  // as the on-screen SF2/SF4). The SF2 export itself is constrained by the
  // official fixed 5-week Mon-Fri template; reportSf2 filters to mappable dates.
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const dayInfo = [];
  for (let d = 1; d <= dim; d++) {
    const date = `${ym}-${String(d).padStart(2, '0')}`;
    if (isSchoolDayFn(date)) dayInfo.push({ date, is_school_day: true });
  }
  const dates = dayInfo.map((d) => d.date);
  const data = students.map((s) => {
    const cells = {};
    // Canonical finalization (see attendance.js isDayFinalized): identical to
    // the Dashboard and the on-screen SF2 grid, so exports never disagree with
    // the page about the current day's absences.
    for (const d of dates) { const c = byStu[s.id]?.[d]; cells[d] = c ? mergeDailyStatus(c.morning ?? null, c.afternoon ?? null, isDayFinalized(settingsRow, d), afternoonEnabled, sessionFinalizedState(settingsRow, d)) : 'No Record'; }
    return { student: s, cells };
  });
  try { await recordUsage(env, 'report', students.length + kept.length, 0); } catch { /* metrics best-effort */ }
  return { month, year, dates: dayInfo, students: data, grade: scope.grade, section: scope.section };
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function sf2Name(s) {
  return `${s.last_name}, ${s.first_name}${s.middle_name ? ' ' + String(s.middle_name).trim()[0] + '.' : ''}`;
}

export async function reportSf2(env, session, { url }) {
  const res = await buildSf2(env, session, url);
  if (res.error) return res.error;
  const dayDates = res.dates.filter((d) => d.is_school_day).map((d) => d.date);
  const label = `SF2_${res.grade || 'all'}-${res.section || 'all'}_${res.year}-${String(res.month).padStart(2, '0')}`;

  // DepEd grouping: Male block, Female block, then any other value so a
  // student is never silently dropped from the export.
  const isG = (r, g) => String(r.student.gender || '').toLowerCase() === g;
  const male = res.students.filter((r) => isG(r, 'male'));
  const female = res.students.filter((r) => isG(r, 'female'));
  const others = res.students.filter((r) => !isG(r, 'male') && !isG(r, 'female'));

  if (wantCsv(url)) {
    // Flat CSV keeps the historical column order (Student ID first) plus gender.
    const header = ['Student ID', 'Name', 'Gender', ...dayDates];
    const outRows = [header];
    for (const r of [...male, ...female, ...others]) {
      outRows.push([r.student.student_id, sf2Name(r.student), r.student.gender || 'Unknown',
        ...dayDates.map((d) => r.cells[d] || 'No Record')]);
    }
    return fileResponse(toCsv(outRows), `${label}.csv`, 'text/csv');
  }

  // -------- official DepEd workbook (generated FROM the template) --------
  const cfg = await settingsMap(env.DB);
  const school = resolveSchoolConfig(cfg);
  const sy = url.searchParams.get('school_year') || cfg.school_year || '';
  const adviser = (res.grade && res.section)
    ? await one(env.DB, "SELECT first_name, last_name FROM users WHERE role = 'Teacher' AND grade = ? AND section = ? LIMIT 1", res.grade, res.section)
    : null;
  const bytes = await renderSf2({
    month: res.month,
    year: res.year,
    grade: res.grade || '',
    section: res.section || '',
    schoolYear: sy,
    monthName: MONTH_NAMES[(res.month || 1) - 1],
    dates: dayDates,
    students: res.students,
    schoolName: school.school_name,
    schoolId: school.school_id,
    adviser: adviser ? [adviser.first_name, adviser.last_name].filter(Boolean).join(' ') : 'Not Assigned Yet',
    // Canonical precedence (principal_name > school_head_name > school_head > principal).
    principal: school.principal,
  });
  return fileResponse(bytes, `${label}.xlsx`);
}

// =====================================================================
// SF4 — monthly class summary
// =====================================================================
async function buildSf4(env, session, url) {
  const month = parseInt(url.searchParams.get('month') || String(new Date().getUTCMonth() + 1), 10);
  const year = parseInt(url.searchParams.get('year') || String(new Date().getUTCFullYear()), 10);
  const scope = scopedClass(session, url);
  if (scope.error) return { error: scope.error };
  const grades = scope.grade ? [scope.grade] : (url.searchParams.get('grade') || '').split(',').filter(Boolean);
  const sections = scope.section ? [scope.section] : (url.searchParams.get('section') || '').split(',').filter(Boolean);
  const w = ["status = 'Active'"]; const bnd = [];
  if (grades.length) { w.push(`grade IN (${grades.map(() => '?').join(',')})`); bnd.push(...grades); }
  if (sections.length) { w.push(`section IN (${sections.map(() => '?').join(',')})`); bnd.push(...sections); }
  const students = await all(env.DB, `SELECT id, grade, section, gender, enrollment_type FROM students WHERE ${w.join(' AND ')}`, ...bnd);
  const classes = {};
  for (const s of students) { const k = `${s.grade}|${s.section}`; (classes[k] ||= { grade: s.grade, section: s.section, ids: [], m: 0, f: 0, ti: 0 }); classes[k].ids.push(s.id); if (s.gender === 'Male') classes[k].m++; else if (s.gender === 'Female') classes[k].f++; if (['transfer', 'transferee', 'transfer in', 'transferred in'].includes(String(s.enrollment_type || '').toLowerCase().trim())) classes[k].ti++; }
  const cache = makeCalCache();
  const sy = url.searchParams.get('school_year') || `${year}-${year + 1}`;
  // previous month for the "(A) Cumulative as of Previous Month" column
  let prevMonth = month - 1, prevYear = year;
  if (prevMonth < 1) { prevMonth = 12; prevYear = year - 1; }

  // One narrow, fresh settings read for the whole batch (used by every class
  // summary below) instead of one full settings read per class.
  const settings = await attendanceSettingsMap(env.DB);

  // Pre-fetch learner_status for the whole scope in parameter-batched chunks
  // (D1 bind limit is 100; 90 keeps us safely below it).
  const allIds = students.map((s) => s.id);
  const lsByStu = {};
  for (const ids of inChunks(allIds, 90)) {
    const ph = ids.map(() => '?').join(',');
    const rows = await all(env.DB, `SELECT student_id, status, COUNT(*) n FROM learner_status WHERE student_id IN (${ph}) AND school_year = ? GROUP BY student_id, status`, ...ids, sy);
    for (const r of rows) (lsByStu[r.student_id] ||= {})[r.status] = Number(r.n) || 0;
  }

  // Pre-fetch previous-month FINAL snapshots for every class in one indexed
  // query (grade/section recovered in memory; rows are tiny).
  const prevSnaps = await all(env.DB,
    `SELECT grade, section, nlpa_month, transferred_out_month, transferred_in_month
       FROM sf4_snapshots
      WHERE school_year = ? AND month = ? AND status = 'final'
      ORDER BY generated_at DESC`,
    sy, prevMonth);
  const prevSnapByClass = {};
  for (const r of prevSnaps) { const k = `${r.grade}|${r.section}`; if (!prevSnapByClass[k]) prevSnapByClass[k] = r; }

  const reportMeter = {};
  const out = [];
  for (const k of Object.keys(classes)) {
    const c = classes[k];
    const summary = await monthAttendanceSummary(env.DB, c.ids, month, year, cache, settings, reportMeter);
    // Class-level NLPA/Transferred counts from the pre-fetched map (identical
    // arithmetic to the old per-class GROUP BY query).
    const ls = {};
    for (const sid of c.ids) {
      const per = lsByStu[sid]; if (!per) continue;
      for (const [st, n] of Object.entries(per)) ls[st] = (ls[st] || 0) + n;
    }
    const registered = c.ids.length;
    const pct = registered && summary.school_days ? Math.round((summary.present_student_days / (registered * summary.school_days)) * 10000) / 100 : 0;
    // Traceable source for the previous-month (cumulative) figures: the FINAL
    // snapshot of the previous month for this class - exactly the legacy PHP
    // rule (excel_data.php / loadSF4ExportData). Never fabricated; 0 is only
    // returned when no final snapshot exists (validated against student records).
    // Previous-month FINAL snapshot from the batched lookup (legacy rule).
    const prevSnap = prevSnapByClass[k] || null;
    out.push({
      grade: c.grade, section: c.section, registered_m: c.m, registered_f: c.f, registered_total: registered,
      school_days: summary.school_days, present_student_days: summary.present_student_days,
      attendance_percentage: pct,
      attendance_daily_avg: summary.school_days ? Math.round((summary.present_student_days / summary.school_days) * 100) / 100 : 0,
      nlpa: ls['NLPA'] || 0, transferred_out: ls['Transferred Out'] || 0, dropped: ls['Dropped'] || 0, transferred_in: c.ti || 0,
      nlpaPrev: Number(prevSnap?.nlpa_month) || 0,
      transferredPrev: Number(prevSnap?.transferred_out_month) || 0,
      transferredInPrev: Number(prevSnap?.transferred_in_month) || 0,
    });
  }
  out.sort((a, b) => (a.grade - b.grade) || String(a.section).localeCompare(b.section));
  try { await recordUsage(env, 'report', (reportMeter.rowsReadEstimated || 0) + students.length, 0); } catch { /* metrics best-effort */ }
  return { month, year, rows: out };
}

export async function reportSf4(env, session, { url }) {
  const res = await buildSf4(env, session, url);
  if (res.error) return res.error;
  const header = ['Grade', 'Section', 'Registered M', 'Registered F', 'Registered Total', 'School Days', 'Present (Student-Days)', 'Attendance %', 'Daily Avg', 'NLPA', 'Transferred Out', 'Dropped', 'Transferred In'];
  const dataRows = res.rows.map((r) => [r.grade, r.section, r.registered_m, r.registered_f, r.registered_total, r.school_days, r.present_student_days, r.attendance_percentage, r.attendance_daily_avg, r.nlpa, r.transferred_out, r.dropped, r.transferred_in]);
  const label = `SF4_${res.year}-${String(res.month).padStart(2, '0')}`;
  if (wantCsv(url)) return fileResponse(toCsv([header, ...dataRows]), `${label}.csv`, 'text/csv');
  const cfg = await settingsMap(env.DB);
  const school = resolveSchoolConfig(cfg);
  const advisers = await all(env.DB, "SELECT grade, section, first_name, last_name FROM users WHERE role = 'Teacher'");
  const adviserByClass = {};
  for (const a of advisers) adviserByClass[`${a.grade}|${a.section}`] = [a.first_name, a.last_name].filter(Boolean).join(' ');
  const sy = url.searchParams.get('school_year') || cfg.school_year || `${res.year}-${res.year + 1}`;
  const preparedBy = await userFullName(env, session?.uid);
  // NLPA column = learners with learner status 'NLPA' only, matching the legacy
  // excel_data.php rule (which counts NLPA based on status/remarks and does
  // NOT fold 'Dropped' into NLPA). Learners with status 'Dropped' are surfaced
  // in the SF4 CSV export (which keeps a Dropped column) but have no column in
  // the official template form. See ATTENDSYNC_REMAINING_BLOCKERS.md BLOCK-6c.
  const bytes = await renderSf4({
    month: res.month,
    year: res.year,
    monthName: MONTH_NAMES[(res.month || 1) - 1],
    schoolYear: sy,
    schoolName: school.school_name,
    schoolId: cfg.sf4_school_id || school.school_id,
    region: cfg.sf4_region || school.region,
    division: cfg.sf4_division || school.division,
    // Official SF4 signature block: the School Head / Principal name and the
    // exporting user ("Prepared by"). Written into the template footer.
    principal: school.principal,
    preparedBy,
    generatedOn: new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila', weekday: 'long', year: 'numeric', month: 'long', day: '2-digit',
    }).format(new Date()),
    rows: res.rows.map((r) => ({
      grade: r.grade,
      section: r.section,
      adviser: adviserByClass[`${r.grade}|${r.section}`] || 'No adviser assigned yet',
      male: r.registered_m,
      female: r.registered_f,
      total: r.registered_total,
      dailyAvg: r.attendance_daily_avg,
      percentage: r.attendance_percentage,
      nlpaPrev: r.nlpaPrev || 0,
      nlpaMonth: r.nlpa || 0,
      transferredPrev: r.transferredPrev || 0,
      transferredMonth: r.transferred_out || 0,
      transferredInPrev: r.transferredInPrev || 0,
      transferredInMonth: r.transferred_in || 0,
    })),
  });
  return fileResponse(bytes, `${label}.xlsx`);
}

export async function sf4Generate(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const month = parseInt(b?.month || new Date().getUTCMonth() + 1, 10);
  const year = parseInt(b?.year || new Date().getUTCFullYear(), 10);
  const url = new URL(`https://x/?month=${month}&year=${year}&grade=${b?.grade || ''}&section=${b?.section || ''}`);
  const res = await buildSf4(env, session, url);
  if (res.error) return res.error;
  // One settings read for the whole run (was: one per class in the loop).
  const cfg = await settingsMap(env.DB);
  const sy = b?.school_year || cfg.school_year || `${year}-${year + 1}`;
  let prevMonth = month - 1, prevYear = year;
  if (prevMonth < 1) { prevMonth = 12; prevYear = year - 1; }
  // One batched snapshot fetch for all classes (was: one query per class).
  const prevSnaps = await all(env.DB,
    `SELECT grade, section, nlpa_month, transferred_out_month, transferred_in_month
       FROM sf4_snapshots
      WHERE school_year = ? AND month = ? AND status = 'final'
      ORDER BY generated_at DESC`,
    sy, prevMonth);
  const prevSnapByClass = {};
  for (const r of prevSnaps) { const k = `${r.grade}|${r.section}`; if (!prevSnapByClass[k]) prevSnapByClass[k] = r; }

  const created = [];
  for (const r of res.rows) {
    const prevSnap = prevSnapByClass[`${r.grade}|${r.section}`] || null;
    const nlpaPrev = Number(prevSnap?.nlpa_month) || 0;
    const transferredPrev = Number(prevSnap?.transferred_out_month) || 0;
    const transferredInPrev = Number(prevSnap?.transferred_in_month) || 0;
    await run(env.DB,
      `INSERT INTO sf4_snapshots (school_year, month, grade, section, registered_m, registered_f, attendance_daily_avg,
          attendance_percentage, school_days, nlpa_previous, nlpa_month, transferred_out_previous, transferred_out_month,
          transferred_in_previous, transferred_in_month, status, generated_by_user_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'draft', ?)
       ON CONFLICT(school_year, month, grade, section, status) DO UPDATE SET
          registered_m=excluded.registered_m, registered_f=excluded.registered_f,
          attendance_daily_avg=excluded.attendance_daily_avg, attendance_percentage=excluded.attendance_percentage,
          school_days=excluded.school_days, nlpa_previous=excluded.nlpa_previous, nlpa_month=excluded.nlpa_month,
          transferred_out_previous=excluded.transferred_out_previous, transferred_out_month=excluded.transferred_out_month,
          transferred_in_previous=excluded.transferred_in_previous, transferred_in_month=excluded.transferred_in_month,
          generated_at=CURRENT_TIMESTAMP, generated_by_user_id=excluded.generated_by_user_id`,
      sy, month, r.grade, r.section, r.registered_m, r.registered_f, r.attendance_daily_avg, r.attendance_percentage,
      r.school_days, nlpaPrev, r.nlpa, transferredPrev, r.transferred_out, transferredInPrev, r.transferred_in, session.uid);
    created.push({ grade: r.grade, section: r.section });
  }
  return ok({ generated: created.length, classes: created });
}

export async function sf4History(env, session, { url }) {
  const sy = url.searchParams.get('school_year') || '';
  const conds = []; const bnd = [];
  if (sy) { conds.push('school_year = ?'); bnd.push(sy); }
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section) return fail('Forbidden: missing teacher class assignment.', 403);
    conds.push('grade = ?'); bnd.push(session.grade);
    conds.push('section = ?'); bnd.push(session.section);
  }
  const w = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await all(env.DB, `SELECT * FROM sf4_snapshots ${w} ORDER BY school_year DESC, month DESC, grade, section LIMIT 1000`, ...bnd);
  return ok(rows);
}

export async function sf4Finalize(env, session, { params, request }) {
  let b = {};
  if (request) { try { b = (await request.json()) || {}; } catch { b = {}; } }
  let s = null;
  if (params?.id) {
    s = await one(env.DB, 'SELECT * FROM sf4_snapshots WHERE id = ?', params.id);
  } else if (b.school_year && b.month && b.grade && b.section) {
    // Mirrors sf4_snapshot_api.php?action=finalize, which addresses a class+month.
    s = await one(env.DB,
      `SELECT * FROM sf4_snapshots WHERE school_year=? AND month=? AND grade=? AND section=?
        ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'final' THEN 1 ELSE 2 END, id DESC LIMIT 1`,
      b.school_year, parseInt(b.month, 10), b.grade, b.section);
  }
  if (!s) return fail('Snapshot not found.', 404);

  // PHP allows Administrators and the class's own Teacher.
  if (session.role !== 'Administrator') {
    if (session.role !== 'Teacher' || session.grade !== s.grade || session.section !== s.section) {
      return fail('Forbidden: not your class.', 403);
    }
  }

  // Only one row per (school_year, month, grade, section, status) is permitted by
  // the UNIQUE index, so the superseded 'final' is replaced rather than archived
  // (archiving a second time would itself violate that index).
  await run(env.DB,
    "DELETE FROM sf4_snapshots WHERE school_year=? AND month=? AND grade=? AND section=? AND status='final' AND id<>?",
    s.school_year, s.month, s.grade, s.section, s.id);
  await run(env.DB,
    "UPDATE sf4_snapshots SET status='final', generated_at=CURRENT_TIMESTAMP, generated_by_user_id=? WHERE id=?",
    session.uid, s.id);

  const row = await one(env.DB, 'SELECT * FROM sf4_snapshots WHERE id = ?', s.id);
  return ok({
    snapshot_id: row.id, school_year: row.school_year, month: row.month,
    grade: row.grade, section: row.section, status: 'final',
    registered_m: row.registered_m, registered_f: row.registered_f,
    registered_t: (row.registered_m || 0) + (row.registered_f || 0),
    attendance_daily_avg: row.attendance_daily_avg, attendance_percentage: row.attendance_percentage,
    school_days: row.school_days, nlpa_month: row.nlpa_month,
    transferred_out_month: row.transferred_out_month, finalized: true,
  });
}

// =====================================================================
// SF4 header configuration (school head / adviser names / form title)
// =====================================================================
const SF4_CONFIG_KEYS = [
  'sf4_form_title', 'sf4_school_head', 'sf4_school_head_position',
  'sf4_principal', 'sf4_principal_position', 'sf4_school_id', 'sf4_region', 'sf4_division', 'sf4_district',
];

export async function sf4ConfigGet(env, session) {
  // Mirrors backend/sf4_config_api.php: the shipped SF4/SF2 preview pages read
  // school_name/school_id/division/district/region/principal/prepared_by. The
  // principal is resolved through the canonical alias chain so an admin change
  // to "Principal's name" (principal_name) propagates to every SF4 view.
  const cfg = await settingsMap(env.DB);
  const school = resolveSchoolConfig(cfg);
  const preparedBy = await userFullName(env, session?.uid);
  const sf4Stored = await settingsMap(env.DB, 'sf4_%');
  const sf4 = {};
  for (const k of SF4_CONFIG_KEYS) sf4[k] = '';
  for (const [k, v] of Object.entries(sf4Stored)) sf4[k] = v;
  return ok({ ...school, prepared_by: preparedBy, ...sf4 });
}

export async function sf4ConfigSave(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b || typeof b !== 'object') return fail('Invalid payload.');
  const allowed = new Set(SF4_CONFIG_KEYS);
  const stmts = [];
  for (const [k, v] of Object.entries(b)) {
    if (!allowed.has(k)) continue;
    stmts.push(env.DB.prepare(
      `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES (?,?, 'sf4')
       ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP`
    ).bind(k, v === null || v === undefined ? null : String(v)));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return ok({ saved: stmts.length });
}

// =====================================================================
// student export
// =====================================================================
export async function exportStudents(env, session, { url }) {
  // Defense in depth: student exports contain birthdate/address/guardian
  // contact — Administrator/Teacher (scoped) only, never Guard.
  if (session.role === 'Guard') return fail('Forbidden: Guard accounts cannot export student records.', 403);
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const w = []; const bnd = [];
  if (scope.grade) { w.push('grade = ?'); bnd.push(scope.grade); }
  if (scope.section) { w.push('section = ?'); bnd.push(scope.section); }
  const ws = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const rows = await all(env.DB,
    `SELECT student_id, school_id, first_name, middle_name, last_name, gender, birthdate, grade, section, address,
            guardian_name, guardian_relationship, guardian_contact, status, enrollment_type, telegram_status
       FROM students ${ws} ORDER BY last_name, first_name`, ...bnd);
  const header = ['Student ID', 'School ID', 'First Name', 'Middle Name', 'Last Name', 'Gender', 'Birthdate', 'Grade', 'Section', 'Address', 'Guardian', 'Relationship', 'Guardian Contact', 'Status', 'Enrollment', 'Telegram'];
  const outRows = [header, ...rows.map((r) => [r.student_id, r.school_id, r.first_name, r.middle_name, r.last_name, r.gender, r.birthdate, r.grade, r.section, r.address, r.guardian_name, r.guardian_relationship, r.guardian_contact, r.status, r.enrollment_type, r.telegram_status])];
  const label = `students_${manilaToday()}`;
  if (wantCsv(url)) return fileResponse(toCsv(outRows), `${label}.csv`, 'text/csv');
  return fileResponse(xlsxWrite([{ name: 'Students', rows: outRows }]), `${label}.xlsx`);
}

// =====================================================================
// imports
// =====================================================================
const IMPORT_COLUMNS = ['school_id', 'first_name', 'middle_name', 'last_name', 'gender', 'birthdate', 'grade', 'section',
  'guardian_name', 'guardian_relationship', 'guardian_contact', 'address', 'father_name', 'mother_name', 'enrollment_type', 'photo_filename'];

function headerKey(h) {
  return String(h || '').toLowerCase().trim().replace(/[\s\-]+/g, '_').replace(/[^a-z0-9_]/g, '');
}
const HEADER_ALIASES = {
  student_id: 'school_id', lrn: 'school_id', schoolid: 'school_id', id: 'school_id',
  firstname: 'first_name', middlename: 'middle_name', lastname: 'last_name',
  guardian: 'guardian_name', contact: 'guardian_contact', phone: 'guardian_contact', guardian_number: 'guardian_contact',
  relationship: 'guardian_relationship', enrollment: 'enrollment_type', type: 'enrollment_type', birthdate: 'birthdate', birthday: 'birthdate',
};

/** Strip a webkitdirectory-relative prefix from an uploaded photo filename. */
function isValidImageBytes(bytes, ext) {
  if (!bytes || bytes.length < 4) return false;
  const b = bytes;
  const end2 = b.length >= 2 ? (b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9) : false;
  if (ext === 'jpg' || ext === 'jpeg') return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && end2;
  if (ext === 'png') return b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
  if (ext === 'gif') return b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[b.length - 1] === 0x3b;
  if (ext === 'webp') return b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  return false;
}

export function normalizePhotoFileName(name) {
  return String(name || '').replace(/^.*[\\/]/, '');
}

/**
 * Extract validated photos from an uploaded ZIP archive (stabilization
 * 2026-12-15). Returns { hits: Map<stemKey, hit>, errors: [{filename, reason}] }.
 * Safety: archive/entry/total size caps (decompression-bomb guard), entry
 * names reduced to basenames (never used as paths — storage keys are
 * server-generated), magic-byte validation identical to folder intake,
 * duplicates keep the FIRST entry and are reported (no silent overwrite).
 * Existing hits (folder picker) are consulted for duplicate detection when
 * the optional `existing` map is supplied; hits are NOT merged here.
 */
export async function extractZipPhotos(env, zipFile, existing = null) {
  const { maxBytes } = await import('../storage.js');
  const hits = new Map();
  const errors = [];
  const ZIP_MAX_BYTES = 10 * 1024 * 1024;
  const ZIP_TOTAL_MAX = 25 * 1024 * 1024;
  const ZIP_MAX_ENTRIES = 1000;
  if (zipFile.size > ZIP_MAX_BYTES) {
    errors.push({ filename: String(zipFile.name || 'photo.zip'), reason: `ZIP archive too large (max ${ZIP_MAX_BYTES / 1048576} MB); split it and import again` });
    return { hits, errors };
  }
  let entries;
  try {
    const { zipReadEntries } = await import('../xlsx.js');
    entries = await zipReadEntries(new Uint8Array(await zipFile.arrayBuffer()));
  } catch (e) {
    errors.push({ filename: String(zipFile.name || 'photo.zip'), reason: `Could not read ZIP archive: ${e?.message || e}` });
    return { hits, errors };
  }
  let totalBytes = 0;
  let seenEntries = 0;
  for (const { name: entryName, bytes: entryBytes } of entries) {
    if (String(entryName).endsWith('/')) continue; // directory
    seenEntries++;
    if (seenEntries > ZIP_MAX_ENTRIES) {
      errors.push({ filename: '(archive)', reason: `ZIP contains more than ${ZIP_MAX_ENTRIES} entries; split it and import again` });
      break;
    }
    const fname = normalizePhotoFileName(String(entryName));
    if (!fname || fname.startsWith('.') || fname.startsWith('._')) continue; // hidden/macOS junk
    const ext = (fname.split('.').pop() || '').toLowerCase();
    if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
      errors.push({ filename: fname, reason: 'Unsupported photo type (allowed: JPG, JPEG, PNG, WEBP)' });
      continue;
    }
    totalBytes += entryBytes.length;
    if (entryBytes.length > maxBytes(env)) {
      errors.push({ filename: fname, reason: `Photo exceeds the per-file size limit (${Math.round(maxBytes(env) / 1024)} KiB)` });
      continue;
    }
    if (totalBytes > ZIP_TOTAL_MAX) {
      errors.push({ filename: fname, reason: 'ZIP uncompressed size exceeds 25 MB; split it and import again' });
      break;
    }
    if (!isValidImageBytes(entryBytes, ext)) {
      errors.push({ filename: fname, reason: 'Corrupted or invalid image bytes' });
      continue;
    }
    const stemKey = `${fname.replace(/\.[a-z0-9]+$/i, '').toLowerCase()}.${ext}`;
    if (hits.has(stemKey) || (existing && existing.has(stemKey))) {
      errors.push({ filename: fname, reason: 'Duplicate photo for the same student ID (first one kept)' });
      continue;
    }
    hits.set(stemKey, { file: null, name: fname, bytes: entryBytes, contentType: `image/${ext === 'jpg' || ext === 'jpeg' ? 'jpeg' : ext}`, ext });
  }
  return { hits, errors };
}

export async function importStudents(env, session, { request, url, preview = false }) {
  if (session.role === 'Guard') return fail('Forbidden.', 403);
  const isTeacher = session.role === 'Teacher';
  let form;
  try { form = await request.formData(); } catch { return fail('Expected multipart/form-data with a "file" field.'); }
  const file = form.get('file') || form.get('import_file');
  if (!file || typeof file === 'string') return fail('file is required.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = String(file.name || '').toLowerCase();

  // ---- optional photo folder (legacy parity) ----
  // Legacy import_students.php matches photos by lowercase <school_id>.<ext>.
  // The shipped UI appends these as photo_files[]; the Worker must process them
  // instead of silently ignoring them while reporting photo counters.
  const { putFile, safeKey, validateUpload, maxBytes } = await import('../storage.js');
  const rawPhotoFiles = [...form.getAll('photo_files[]'), ...form.getAll('photo_files')]
    .filter((f) => f && typeof f !== 'string');
  const photoMap = new Map();
  const photoByName = new Map();
  const photoUsage = new Map();
  const photoErrors = [];
  for (const pf of rawPhotoFiles) {
    // webkitdirectory File.name can arrive as "folder/ASNHS-xxxx.png" at the
    // server (the browser sends webkitRelativePath in the multipart filename).
    // Normalize to the basename before matching school IDs.
    const originalName = String(pf.name || '');
    const fname = normalizePhotoFileName(originalName);
    const ext = (fname.split('.').pop() || '').toLowerCase();
    if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
      photoErrors.push({ filename: fname, reason: 'Unsupported photo type (allowed: JPG, JPEG, PNG, WEBP)' });
      continue;
    }
    const v = validateUpload(env, pf.type || `image/${ext === 'jpg' ? 'jpeg' : ext}`, pf.size);
    if (v.error) { photoErrors.push({ filename: fname, reason: v.error }); continue; }
    const photoBytes = new Uint8Array(await pf.arrayBuffer());
    if (!isValidImageBytes(photoBytes, ext)) { photoErrors.push({ filename: fname, reason: 'Corrupted or invalid image bytes' }); continue; }
    const hit = { file: pf, name: fname, bytes: photoBytes, contentType: v.contentType, ext };
    photoMap.set(`${fname.replace(/\.[a-z0-9]+$/i, '').toLowerCase()}.${ext}`, hit);
    photoByName.set(fname.toLowerCase(), hit);
  }

  // ---- optional photo ZIP archive (stabilization 2026-12-15) ----
  const photoZip = form.get('photo_zip');
  if (photoZip && typeof photoZip !== 'string') {
    const { hits: zipHits, errors: zipErrors } = await extractZipPhotos(env, photoZip, photoMap);
    for (const e of zipErrors) photoErrors.push(e);
    for (const [stemKey, hit] of zipHits) {
      photoMap.set(stemKey, hit);
      photoByName.set(hit.name.toLowerCase(), hit);
    }
  }
  const photosTotal = photoMap.size;
  let photosMatched = 0;

  let grid;
  try {
    if (name.endsWith('.csv')) grid = parseCsv(new TextDecoder().decode(bytes));
    else grid = (await xlsxRead(bytes))[0].rows;
  } catch (e) { return fail(`Could not read file: ${e?.message}`); }
  if (!grid.length) return fail('File is empty.');

  const headerRow = grid[0].map(headerKey).map((h) => HEADER_ALIASES[h] || h);
  const idx = {};
  headerRow.forEach((h, i) => { if (h) idx[h] = i; });
  const missing = ['school_id', 'first_name', 'last_name'].filter((c) => !(c in idx));
  if (missing.length) return json({ success: false, message: `Missing required columns: ${missing.join(', ')}. Found: ${headerRow.join(', ')}` }, 422);

  const sessionId = crypto.randomUUID();
  let imported = 0, skipped = 0, failed = 0;
  let alreadyExisting = 0, duplicateInFile = 0;
  const errors = [];
  const seen = new Set();
  const cfg = await settingsMap(env.DB);
  const year = (cfg.school_year || '').slice(0, 4) || String(new Date().getUTCFullYear());
  let nextNum = (await one(env.DB, `SELECT max(CAST(substr(student_id,-6) AS INTEGER)) m FROM students WHERE student_id LIKE ?`, `STU-${year}-%`))?.m || 0;

  // Pre-fetch existing school_ids in ONE query to avoid per-row duplicate checks
  // (D1 free tier limits subrequests per invocation).
  const existingRows = await all(env.DB, 'SELECT school_id FROM students');
  const existingSchoolIds = new Set(existingRows.map((r) => String(r.school_id || '').trim()));

  const get = (row, k) => (k in idx ? String(row[idx[k]] ?? '').trim() : '');

  // Collect valid rows first (in-memory, no DB calls)
  const validInserts = [];   // { data, studentId, qr, excelRow }
const previewRows = [];    // per-row preview records for the frontend preview modal
  const errorStmts = [];     // import_errors insert stmts

  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    const data = {};
    for (const c of IMPORT_COLUMNS) data[c] = get(row, c);
    data.gender = data.gender ? data.gender.charAt(0).toUpperCase() + data.gender.slice(1).toLowerCase() : '';
    if (isTeacher) { data.grade = session.grade; data.section = session.section; }

    const errs = []; // non-duplicate validation problems
    for (const f of (isTeacher ? ['school_id', 'first_name', 'last_name', 'gender', 'guardian_name', 'guardian_contact'] : ['school_id', 'first_name', 'last_name', 'gender', 'grade', 'section', 'guardian_name', 'guardian_contact'])) {
      if (!data[f]) errs.push(`Missing: ${f.replace(/_/g, ' ')}`);
    }
    if (data.school_id && !validateSchoolIdFormat(data.school_id)) errs.push(`Invalid School ID: ${data.school_id}`);
    if (data.gender && !['Male', 'Female', 'Other'].includes(data.gender)) errs.push(`Invalid gender: ${data.gender}`);
    if (!isTeacher && data.grade && !['7', '8', '9', '10', '11', '12'].includes(String(data.grade))) errs.push(`Invalid grade: ${data.grade}`);
    for (const f of ['first_name', 'last_name', 'guardian_name']) if (data[f] && !validateNameFormat(data[f])) errs.push(`${f} contains invalid characters`);
    if (data.guardian_contact && !isValidPhone(data.guardian_contact)) errs.push(`Invalid phone: ${data.guardian_contact}`);
    // Duplicates are NOT generic validation failures and NOT stored for fixing.
    const isAlreadyExisting = !!data.school_id && existingSchoolIds.has(data.school_id);
    const isDuplicateInFile = !!data.school_id && seen.has(data.school_id);

    if (errs.length) {
      failed++;
      errors.push({ row: r + 1, school_id: data.school_id, kind: 'validation', errors: errs });
      previewRows.push({ valid: false, data, errors: errs });
      errorStmts.push(env.DB.prepare(
        `INSERT INTO import_errors (import_session_id, excel_row, raw_data, validation_errors, status) VALUES (?,?,?,?, 'pending')`
      ).bind(sessionId, r + 1, JSON.stringify(data), JSON.stringify(errs)));
      continue;
    }
    if (isAlreadyExisting || isDuplicateInFile) {
      skipped++;
      if (isAlreadyExisting) alreadyExisting++;
      if (isDuplicateInFile) duplicateInFile++;
      previewRows.push({ valid: false, data, errors: [isAlreadyExisting ? `Already exists: ${data.school_id}` : `Duplicate in file: ${data.school_id}`] });
      errors.push({
        row: r + 1,
        school_id: data.school_id,
        kind: 'duplicate',
        duplicate_type: isAlreadyExisting ? 'already_existing' : 'duplicate_in_file',
        message: isAlreadyExisting ? `Already exists: ${data.school_id}` : `Duplicate in file: ${data.school_id}`,
      });
      continue;
    }
    seen.add(data.school_id);
    existingSchoolIds.add(data.school_id); // prevent duplicates within this batch
    nextNum++;
    const studentId = `STU-${year}-${String(nextNum).padStart(6, '0')}`;
    const qr = `QR-${studentId.replace(/^STU-/, '')}`;
    let photoCandidate = null;
    const requestedPhoto = normalizePhotoFileName(String(data.photo_filename || data.photo || '')).trim();
    if (requestedPhoto) {
      photoCandidate = photoByName.get(requestedPhoto.toLowerCase()) || null;
    } else if (photosTotal > 0 && data.school_id) {
      for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
        const hit = photoMap.get(`${data.school_id.toLowerCase()}.${ext}`);
        if (hit) { photoCandidate = hit; break; }
      }
    }
    if (photoCandidate) { const k = photoCandidate.name.toLowerCase(); photoUsage.set(k, (photoUsage.get(k) || 0) + 1); }
    const photoPreview = photoCandidate
      ? { matched: true, filename: photoCandidate.name, name: photoCandidate.name, student_name: (data.first_name + ' ' + data.last_name).trim(), size: photoCandidate.bytes.length, content_type: photoCandidate.contentType }
      : { matched: false, filename: requestedPhoto || null, missing: !!requestedPhoto, student_name: (data.first_name + ' ' + data.last_name).trim() };
    previewRows.push({ valid: true, data, errors: [], photo: photoPreview, photo_match: photoPreview, photo_missing: !photoCandidate && !!requestedPhoto });
    validInserts.push({ data, studentId, qr, excelRow: r + 1, photo: photoCandidate });
    imported++;
  }

  const duplicatePhotoReferences = [...photoUsage.entries()].filter(([, c]) => c > 1).map(([name, count]) => ({ filename: name, count }));
  // ---- Preview mode: validate only, no DB writes ----
  if (preview) {
    const validCount = previewRows.filter((x) => x.valid).length;
    const invalidCount = previewRows.length - validCount;
    return ok({
      import_session_id: sessionId,
      total: grid.length - 1,
      valid: validCount,
      invalid: invalidCount,
      has_errors: invalidCount > 0,
      headers: headerRow,
      rows: previewRows,
      already_existing: alreadyExisting,
      duplicate_in_file: duplicateInFile,
      validation_failed: failed,
      photos_matched: validInserts.filter((v) => v.photo).length,
      photos_missing: validInserts.filter((v) => !v.photo && (String(v.data.photo_filename||v.data.photo||'').trim())).length,
      photos_total: photosTotal,
      photo_errors: photoErrors,
      duplicate_photo_references: duplicatePhotoReferences,
      errors: errors.slice(0, 100),
    });
  }

  const BATCH = 40;

  // =====================================================================
  // Teacher path: do NOT insert students. Create a batch approval request
  // instead, so Admin approval is required before official records exist.
  // =====================================================================
  if (isTeacher) {
    // Persist row-level validation errors (so the Teacher can fix them later).
    for (let i = 0; i < errorStmts.length; i += BATCH) {
      const chunk = errorStmts.slice(i, i + BATCH);
      if (chunk.length) await env.DB.batch(chunk);
    }

    const submitted = [];
    for (const v of validInserts) {
      let photoKey = null;
      if (v.photo) {
        const key = safeKey('photo', `pending-${sessionId}`, v.photo.name);
        try { await putFile(env, key, v.photo.bytes, v.photo.contentType, { uploaded_by: session.uid }); photoKey = key; photosMatched++; }
        catch (e) { photoErrors.push({ filename: v.photo.name, reason: `Storage write failed: ${e?.message || e}` }); }
      }
      submitted.push({ ...v.data, photo: photoKey });
    }
    const submittedSchoolIds = submitted.map((d) => String(d?.school_id || '').trim().toLowerCase()).filter(Boolean);

    // Duplicate-pending guard (reuse the same logic as approvalCreate).
    if (submittedSchoolIds.length) {
      const pendingRows = await all(env.DB, `SELECT id, request_data FROM approval_requests WHERE status = 'pending' AND request_type = 'register'`);
      const pendingSids = new Set();
      for (const row of pendingRows) {
        let parsed = null;
        try { parsed = JSON.parse(row.request_data); } catch { parsed = null; }
        const items = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
        for (const item of items) {
          const s = String(item?.school_id || '').trim().toLowerCase();
          if (s) pendingSids.add(s);
        }
      }
      const dupSids = submittedSchoolIds.filter((s) => pendingSids.has(s));
      if (dupSids.length) {
        return json({ success: false, code: 'DUPLICATE_PENDING_REQUEST',
          message: `Pending registration requests already exist for: ${dupSids.join(', ')}.`,
          duplicate_school_ids: dupSids }, 409);
      }
    }

    if (submitted.length === 0) {
      await run(env.DB, `INSERT INTO import_history (import_session_id, filename, user_id, user_name, user_role, total, imported, skipped, failed, status)
        VALUES (?,?,?,?,?,?,?,?,?,?)`,
        sessionId, String(file.name || 'upload'), session.uid, `${session.role} #${session.uid}`, session.role,
        grid.length - 1, 0, skipped, failed, failed === 0 ? 'Completed' : 'Completed with Warnings');
      return ok({ import_session_id: sessionId, total: grid.length - 1, imported: 0, skipped, failed,
        already_existing: alreadyExisting, duplicate_in_file: duplicateInFile, validation_failed: failed,
        photos_matched: 0, photos_missing: 0, photos_total: photosTotal, photo_errors: photoErrors,
        photo_warning: null, guardian_warning: null, errors: errors.slice(0, 100),
        is_pending: false, is_teacher: true, submitted: 0 });
    }

    const batchId = crypto.randomUUID();
    const insRes = await run(env.DB,
      `INSERT INTO approval_requests (request_type, teacher_id, student_id, is_batch, batch_id, student_count, request_data, original_data, status)
       VALUES (?,?,?,?,?,?,?,?, 'pending')`,
      'register', session.uid, null, 1, batchId, submitted.length, JSON.stringify(submitted), null);
    const requestId = insRes.meta.last_row_id;
    await run(env.DB, `INSERT INTO request_logs (request_id, action, user_id, remarks) VALUES (?, 'created', ?, ?)`, requestId, session.uid, null);

    const admins = await all(env.DB, "SELECT id FROM users WHERE role = 'Administrator'");
    for (const a of admins) {
      try {
        await run(env.DB,
          `INSERT INTO notifications (recipient_user_id, type, title, message, reference_type, reference_id)
           VALUES (?,?,?,?, 'approval_request', ?)
           ON CONFLICT(recipient_user_id, type, reference_id) DO UPDATE SET title=excluded.title, message=excluded.message`,
          a.id, 'approval_request', 'New approval request', `${session.role} submitted a batch registration request (${submitted.length} students).`, requestId);
      } catch (e) { console.error('[notify]', e?.message); }
    }

    // NOTE: status 'Pending Approval' is a deliberate approval-workflow state.
    // The import_history.status CHECK constraint must allow it (widened by the
    // 20261128_import_history_status_check_repair D1 migration).
    await run(env.DB, `INSERT INTO import_history (import_session_id, filename, user_id, user_name, user_role, total, imported, skipped, failed, status)
      VALUES (?,?,?,?,?,?,?,?,?,?)`,
      sessionId, String(file.name || 'upload'), session.uid, `${session.role} #${session.uid}`, session.role,
      grid.length - 1, 0, skipped, failed, 'Pending Approval');

    return ok({ import_session_id: sessionId, total: grid.length - 1, imported: 0, skipped, failed,
      already_existing: alreadyExisting, duplicate_in_file: duplicateInFile, validation_failed: failed,
      photos_matched: submitted.filter((d) => d.photo).length, photos_missing: photosTotal > 0 ? submitted.filter((d) => !d.photo).length : 0, photos_total: photosTotal, photo_errors: photoErrors,
      photo_warning: photoErrors.length ? 'Some optional photos could not be attached; pending request was still created.' : null, guardian_warning: null, errors: errors.slice(0, 100),
      is_pending: true, is_teacher: true, request_id: requestId, student_count: submitted.length,
      submitted: submitted.length });
  }

  // Atomically reserve the exact ID block for this import, then rewrite the
  // in-loop placeholder numbers from it. Preview/teacher paths returned above
  // and consume nothing; concurrent single creates draw from the same counter
  // outside this range, so numbers can never collide.
  if (validInserts.length) {
    const startNum = await allocateStudentIdBlock(env.DB, year, validInserts.length);
    validInserts.forEach((v, i) => {
      v.studentId = formatStudentId(year, startNum + i);
      v.qr = `QR-${v.studentId.replace(/^STU-/, '')}`;
    });
  }

  // Batch insert valid students (groups of 40 to stay under D1 subrequest limit)
  for (let i = 0; i < validInserts.length; i += BATCH) {
    const chunk = validInserts.slice(i, i + BATCH);
    const stmts = chunk.map((v) =>
      env.DB.prepare(
        `INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, birthdate, grade, section,
            address, father_name, mother_name, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'Active', ?)`
      ).bind(
        v.studentId, v.data.school_id, v.data.first_name, v.data.middle_name || null, v.data.last_name, v.data.gender,
        convertBirthdate(v.data.birthdate), v.data.grade, v.data.section, v.data.address || null, v.data.father_name || null,
        v.data.mother_name || null, v.data.guardian_name, v.data.guardian_relationship || 'Guardian',
        normalizePhoneNumber(v.data.guardian_contact), v.qr, normalizeEnrollmentType(v.data.enrollment_type)
      )
    );
    if (stmts.length) await env.DB.batch(stmts);
  }

  // Attach optional photos only after their student rows are confirmed persisted.
  const withPhotos = validInserts.filter((v) => !!v.photo);
  if (withPhotos.length) {
    const idsBySchool = new Map();
    const schools = [...new Set(withPhotos.map((v) => v.data.school_id))];
    for (let i = 0; i < schools.length; i += 90) {
      const chunk = schools.slice(i, i + 90);
      const rows = await all(env.DB, `SELECT id, school_id FROM students WHERE school_id IN (${chunk.map(() => '?').join(',')})`, ...chunk);
      for (const r of rows) idsBySchool.set(String(r.school_id), r.id);
    }
    for (const v of withPhotos) {
      const dbId = idsBySchool.get(v.data.school_id);
      if (!dbId) continue;
      const key = safeKey('photo', dbId, v.photo.name);
      try {
        await putFile(env, key, v.photo.bytes, v.photo.contentType, { uploaded_by: session.uid });
        await run(env.DB, 'UPDATE students SET photo=? WHERE id=?', key, dbId);
        photosMatched++;
      } catch (e) {
        photoErrors.push({ filename: v.photo.name, reason: `Storage write failed: ${e?.message || e}` });
      }
    }
  }
  const photosMissing = photosTotal > 0 ? validInserts.filter((v) => !v.photo).length : 0;

  // Link guardian relationships in bounded batches. The previous per-student
  // resolve/create/link loop issued >1000 D1 subrequests for a 500-row workbook
  // and failed after students were already persisted (500 response, no history).
  let guardian_warning = null;
  if (validInserts.length) {
    try {
      const schools = [...new Set(validInserts.map((v) => v.data.school_id))];
      const dbIdsBySchool = new Map();
      for (let i = 0; i < schools.length; i += 90) {
        const chunk = schools.slice(i, i + 90);
        const rows = await all(env.DB, `SELECT id, school_id FROM students WHERE school_id IN (${chunk.map(() => '?').join(',')})`, ...chunk);
        for (const r of rows) dbIdsBySchool.set(String(r.school_id), r.id);
      }
      const phones = [...new Set(validInserts.map((v) => normalizePhoneNumber(v.data.guardian_contact)).filter(Boolean))];
      const guardiansByPhone = new Map();
      for (let i = 0; i < phones.length; i += 90) {
        const chunk = phones.slice(i, i + 90);
        const rows = await all(env.DB, `SELECT id, phone_number, full_name FROM guardians WHERE phone_number IN (${chunk.map(() => '?').join(',')})`, ...chunk);
        for (const r of rows) guardiansByPhone.set(String(r.phone_number), r);
      }
      const missing = phones.filter((p) => !guardiansByPhone.has(p));
      if (missing.length) {
        const byPhone = new Map();
        for (const v of validInserts) {
          const phone = normalizePhoneNumber(v.data.guardian_contact);
          if (phone && missing.includes(phone) && !byPhone.has(phone)) byPhone.set(phone, v.data);
        }
        const createStmts = [...byPhone.entries()].map(([phone, data]) => env.DB.prepare(
          `INSERT INTO guardians (full_name, phone_number, telegram_token, telegram_status) VALUES (?,?,?,'Pending')`
        ).bind(String(data.guardian_name || 'Guardian'), phone, `imp-${crypto.randomUUID()}`));
        for (let i = 0; i < createStmts.length; i += 40) await env.DB.batch(createStmts.slice(i, i + 40));
        for (let i = 0; i < phones.length; i += 90) {
          const chunk = phones.slice(i, i + 90);
          const rows = await all(env.DB, `SELECT id, phone_number, full_name FROM guardians WHERE phone_number IN (${chunk.map(() => '?').join(',')})`, ...chunk);
          for (const r of rows) guardiansByPhone.set(String(r.phone_number), r);
        }
      }
      const linkStmts = [];
      for (const v of validInserts) {
        const sid = dbIdsBySchool.get(v.data.school_id);
        const phone = normalizePhoneNumber(v.data.guardian_contact);
        const g = phone ? guardiansByPhone.get(phone) : null;
        if (!sid || !g) continue;
        linkStmts.push(env.DB.prepare(
          `INSERT OR IGNORE INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled) VALUES (?,?,?,1,1)`
        ).bind(sid, g.id, String(v.data.guardian_relationship || 'Guardian').slice(0, 50)));
      }
      for (let i = 0; i < linkStmts.length; i += 40) await env.DB.batch(linkStmts.slice(i, i + 40));
    } catch (e) {
      guardian_warning = `Guardian links were not fully created: ${e?.message || e}`;
    }
  }

  // Batch insert import_errors (groups of 40)
  for (let i = 0; i < errorStmts.length; i += BATCH) {
    const chunk = errorStmts.slice(i, i + BATCH);
    if (chunk.length) await env.DB.batch(chunk);
  }

  // Insert import_history (single statement)
  await run(env.DB,
    `INSERT INTO import_history (import_session_id, filename, user_id, user_name, user_role, total, imported, skipped, failed, status)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    sessionId, String(file.name || 'upload'), session.uid, `${session.role} #${session.uid}`, session.role,
    grid.length - 1, imported, skipped, failed,
    failed === 0 ? 'Completed' : (imported > 0 ? 'Completed with Warnings' : 'Failed'));

  try { await bumpAttendanceVersion(env); } catch { /* best-effort: dashboard total (Active students) cache invalidation */ }
  // Roster changed by this import: re-open today's session sweeps (once per import).
  if (validInserts.length) await bumpAutomationVersions(env, { roster: true });

  return ok({
  import_session_id: sessionId,
  total: grid.length - 1,
  imported,
  skipped,
  failed,
  error_count: errorStmts.length,
  already_existing: alreadyExisting,
  duplicate_in_file: duplicateInFile,
  validation_failed: failed,
  photos_matched: photosMatched,
  photos_missing: photosMissing,
  photos_total: photosTotal,
  photo_errors: photoErrors,
  duplicate_photo_references: duplicatePhotoReferences,
  photo_warning: photoErrors.length ? 'Some optional photos could not be attached; students were still imported.' : null,
  guardian_warning,
  errors: errors.slice(0, 100),
});
}

export async function importTemplate(env, session, { url }) {
  const header = ['school_id', 'first_name', 'middle_name', 'last_name', 'gender', 'birthdate', 'grade', 'section', 'guardian_name', 'guardian_relationship', 'guardian_contact', 'address', 'father_name', 'mother_name', 'enrollment_type', 'photo_filename'];
  const example = ['SAMPLE-2026-0001', 'Alex', '', 'Santos', 'Male', '2008-01-15', '10', 'A', 'Jose Santos', 'Father', '09123456789', '123 Sample St', 'Jose Santos', 'Maria Santos', 'new', 'SAMPLE-001.jpg'];
  if (wantCsv(url)) return fileResponse(toCsv([header, example]), 'student_import_template.csv', 'text/csv');
  return fileResponse(xlsxWrite([{ name: 'Students', rows: [header, example] }]), 'student_import_template.xlsx');
}

export async function importRecent(env, session, { url }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const rows = await all(env.DB, 'SELECT * FROM import_history ORDER BY created_at DESC LIMIT 50');
  return ok({ imports: rows, total: rows.length });
}

export async function importErrors(env, session, { url }) {
  const sessionId = url.searchParams.get('session_id') || '';
  // Legacy PHP parity: the shipped frontend calls
  // `backend/import_students.php?action=get_pending_errors` WITHOUT a
  // session_id — in that case it lists every pending+fixed import error
  // (ORDER BY excel_row). A session_id filter is only applied when the
  // caller explicitly provides one.
  if (!sessionId) {
    const rows = await all(env.DB,
      `SELECT id, excel_row, raw_data, validation_errors, status FROM import_errors
        WHERE status IN ('pending', 'fixed')
        ORDER BY excel_row LIMIT 500`);
    return ok(rows);
  }
  const rows = await all(env.DB, 'SELECT id, excel_row, raw_data, validation_errors, status FROM import_errors WHERE import_session_id = ? ORDER BY excel_row LIMIT 500', sessionId);
  return ok(rows);
}

export { randomToken };
