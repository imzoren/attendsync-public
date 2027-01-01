/**
 * Attendance domain handlers. Ported from attendance_api.php / attendance_log.php
 * using the canonical logic module.
 */
import {
  all, one, run, ok, fail, json, scopedClass, requireAdmin,
  manilaNow, manilaToday, addDays, isValidDate, hhmmToMinutes, writeAudit,
} from '../core.js';
import {
  computeDailyAttendance, sessionWindows, mergeDailyStatus, makeCalCache, loadSchoolCalendar,
  isDayFinalized, sessionFinalizedState, isUnverifiedAutoMark, excludesUnverifiedAutoMarks, detectSessionForDate, isSchoolDay, calendarAuthorization,
} from '../attendance.js';
import { isoDow } from '../core.js';
import { readJson } from './academic.js';
import { getFile, putFile, validateUpload, safeKey } from '../storage.js';
import { notifyScan, hasNotificationBeenLogged, fmtTime, notifyManualAttendanceChange } from '../notify.js';
import { cachedRead, bumpAttendanceVersion } from '../cache.js';
import { attendanceSettingsMap, attendanceSettingsFragment, settingsMap, parseAttendanceQr } from '../core.js';
import { recordUsage } from '../metrics.js';

const STATUSES = ['Present', 'Late', 'Absent', 'Half-Day', 'Excused'];
const newEventId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 8).toLowerCase() : `evt${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);

// Delivery must never invalidate an attendance write that already succeeded.
const notifyScanRef = notifyScan;
async function safeNotifyScan(...args) {
  try {
    return await notifyScanRef(...args);
  } catch (e) {
    console.error('[scanner] guardian notification failed (attendance kept):', e?.message || e);
    return 'failed';
  }
}

/**
 * PHP getActiveSession(): which session window is currently open.
 * Returns {session, status, time_in_open, time_out_open}; `status` is one of
 * active | ended | inactive. A scan is only accepted while status === 'active'.
 */
export function activeSession(nowMin, settings) {
  const w = sessionWindows(settings);
  const M = (t) => hhmmToMinutes(t) ?? 0;
  const mStart = M(w.morning.time_in_start);
  const mEnd = M(w.morning.time_out_end);
  const aStart = M(w.afternoon.time_in_start);
  const aEnd = M(w.afternoon.time_out_end);
  if (nowMin >= mStart && nowMin < mEnd) {
    return {
      session: 'morning', status: 'active',
      time_in_open: nowMin < M(w.morning.time_in_end),
      time_out_open: nowMin >= M(w.morning.time_out_start),
    };
  }
  if (w.afternoon.enabled && nowMin >= aStart && nowMin < aEnd) {
    return {
      session: 'afternoon', status: 'active',
      time_in_open: nowMin < M(w.afternoon.time_in_end),
      time_out_open: nowMin >= M(w.afternoon.time_out_start),
    };
  }
  if (nowMin >= mEnd && nowMin < aStart) {
    return { session: 'morning', status: 'ended', time_in_open: false, time_out_open: false };
  }
  if (w.afternoon.enabled && nowMin >= aEnd) {
    return { session: 'afternoon', status: 'ended', time_in_open: false, time_out_open: false };
  }
  return { session: null, status: 'inactive', time_in_open: false, time_out_open: false };
}

function fmtClock(hhmm) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(String(hhmm || ''));
  if (!m) return String(hhmm || '');
  let h = parseInt(m[1], 10); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${m[2]} ${ap}`;
}

/**
 * Authoritative schedule/status for the scanner UI (read-only). Uses the SAME
 * Admin Settings/session windows/calendar logic as attendanceScan. Asia/Manila.
 * Backend remains authoritative for accepting/rejecting scans.
 */
export async function attendanceScheduleStatus(env, session) {
  const now = manilaNow();
  const cfg = await attendanceSettingsMap(env.DB);
  const w = sessionWindows(cfg);
  const cal = await calendarAuthorization(env.DB, now.date, makeCalCache());
  const base = {
    timezone: 'Asia/Manila',
    date: now.date,
    time: now.time,
    windows: w,
    calendar: cal,
  };

  if (!cal.allowed) {
    const reason = cal.reason === 'no_calendar_entry'
      ? 'No school calendar entry for today (fail-closed).'
      : cal.day_type ? `Today is marked "${cal.day_type}" (not a school day).` : 'Not a school day.';
    return ok({
      ...base,
      status_label: 'NO ACTIVE SESSION',
      school_day: false,
      message: `Not a school day. ${reason}`,
      next_activity: null,
    });
  }

  const M = (t) => hhmmToMinutes(t) ?? 0;
  const nowMin = now.minutes;
  const act = activeSession(nowMin, cfg);
  const sessions = [];

  function sessionInfo(name, win) {
    if (!win.enabled) return { name, enabled: false };
    const tiS = M(win.time_in_start), tiE = M(win.time_in_end), toS = M(win.time_out_start), toE = M(win.time_out_end);
    let phase = 'SESSION CLOSED';
    let message = `${cap(name)} session is closed.`;
    let next = null;
    if (nowMin < tiS) { phase = 'NOT YET OPEN'; message = `${cap(name)} Time In opens at ${fmtClock(win.time_in_start)}.`; next = { activity: `${cap(name)} Time In`, opens_at: win.time_in_start }; }
    else if (nowMin < tiE) { phase = 'TIME IN OPEN'; message = `${cap(name)} Time In is open until ${fmtClock(win.time_in_end)}.`; next = { activity: `${cap(name)} Time In closes / Time Out opens`, opens_at: win.time_out_start }; }
    else if (nowMin < toS) { phase = 'NO ACTIVE SESSION'; message = `${cap(name)} Time In has ended. Time Out opens at ${fmtClock(win.time_out_start)}.`; next = { activity: `${cap(name)} Time Out`, opens_at: win.time_out_start }; }
    else if (nowMin < toE) { phase = 'TIME OUT OPEN'; message = `${cap(name)} Time Out is open until ${fmtClock(win.time_out_end)}.`; next = { activity: `${cap(name)} Time Out closes`, opens_at: win.time_out_end }; }
    else { phase = 'SESSION CLOSED'; message = `${cap(name)} attendance session is closed.`; next = null; }
    return { name, enabled: true, ...win, phase, message, next };
  }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  sessions.push(sessionInfo('morning', w.morning));
  if (w.afternoon.enabled) sessions.push(sessionInfo('afternoon', w.afternoon));
  else sessions.push({ name: 'afternoon', enabled: false, phase: 'DISABLED', message: 'Afternoon session is disabled in Admin Settings.' });

  // Determine overall status/next from authoritative activeSession + windows
  let status_label = 'NO ACTIVE SESSION';
  let message = 'No active attendance session right now.';
  let next_activity = null;
  if (act.status === 'active') {
    status_label = act.time_in_open ? 'TIME IN OPEN' : (act.time_out_open ? 'TIME OUT OPEN' : 'NO ACTIVE SESSION');
    const si = sessions.find(s => s.name === act.session) || {};
    message = si.message || (act.time_in_open ? 'Time In is open.' : (act.time_out_open ? 'Time Out is open.' : 'Session in progress; scan window not open.'));
    next_activity = si.next || null;
  } else if (act.status === 'inactive') {
    status_label = 'NOT YET OPEN';
    message = `Attendance not yet open. Morning Time In opens at ${fmtClock(w.morning.time_in_start)}.`;
    next_activity = { activity: 'Morning Time In', opens_at: w.morning.time_in_start };
  } else { // ended
    // ended after morning, maybe before afternoon or afternoon disabled/ended
    if (w.afternoon.enabled && act.session === 'morning') {
      status_label = nowMin < M(w.afternoon.time_in_start) ? 'NO ACTIVE SESSION' : 'SESSION CLOSED';
      message = nowMin < M(w.afternoon.time_in_start)
        ? `Morning session ended. Afternoon Time In opens at ${fmtClock(w.afternoon.time_in_start)}.`
        : 'Attendance session closed for today.';
      next_activity = nowMin < M(w.afternoon.time_in_start) ? { activity: 'Afternoon Time In', opens_at: w.afternoon.time_in_start } : null;
    } else {
      status_label = 'SESSION CLOSED';
      message = 'Attendance session closed for today.';
      next_activity = null;
    }
  }

  return ok({ ...base, school_day: true, status_label, message, next_activity, active: act, sessions });
}

/** PHP getStudentAttendance(). */
async function getStudentAttendance(env, studentId, date, session) {
  return one(env.DB,
    'SELECT id, time_in, time_out, status, remarks FROM attendance WHERE student_id = ? AND attendance_date = ? AND session = ?',
    studentId, date, session);
}

/**
 * PHP checkMissingTimeOut(): annotate Present/Late rows that never timed out
 * once the session's Time-Out window has closed. Status is preserved; only the
 * remark is appended (idempotent). Today + yesterday, exactly like PHP.
 *
 * Notes (optimization pass):
 *  - The settings read is narrowed to the 12 attendance keys (fresh, uncached,
 *    identical semantics) instead of a full-table settings scan.
 *  - The sweep is wrapped in try/catch so a D1 failure annotates nothing but
 *    NEVER blocks the scan itself; the error is logged and the next scan retries.
 *  - NO time-based throttling: a short-lived 5-minute throttle was tried and
 *    then REMOVED, because the regression suite requires that a scan occurring
 *    after the Time-Out window closes triggers the annotation immediately.
 */
export async function checkMissingTimeOut(env, now = manilaNow()) {
  try {
    const cfg = await attendanceSettingsMap(env.DB);
    const w = sessionWindows(cfg);
    const yesterday = addDays(now.date, -1);
    const rows = await all(env.DB,
      `SELECT a.id, a.student_id, a.session, a.attendance_date, a.time_in, a.status, a.remarks
         FROM attendance a
        WHERE a.time_in IS NOT NULL AND a.time_out IS NULL
          AND a.status NOT IN ('Absent', 'Excused')
          AND a.attendance_date IN (?, ?)
        ORDER BY a.attendance_date ASC, a.session ASC`, now.date, yesterday);
    let updated = 0;
    for (const r of rows) {
      const sess = w[r.session];
      if (!sess) continue;
      const endMin = hhmmToMinutes(sess.time_out_end);
      if (endMin === null || now.minutes < endMin) continue;
      if (r.remarks && String(r.remarks).includes('Missing Time Out')) continue;
      const status = r.status || 'Present';
      const note = `${r.remarks ? String(r.remarks) : ''} ?? Missing Time Out: Student failed to scan Time Out for ${String(r.session).charAt(0).toUpperCase() + String(r.session).slice(1)} session on ${r.attendance_date}. (Status preserved: ${status})`;
      await run(env.DB, 'UPDATE attendance SET remarks = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', note, r.id);
      updated++;
    }
    if (updated > 0) await bumpAttendanceVersion(env);
    return updated;
  } catch (e) {
    // The sweep is hygiene, never a gate for the scan itself: log and move on.
    console.error('[scanner] missing-time-out sweep failed (non-fatal):', (e && e.message) || e);
    return 0;
  }
}



/**
 * QR scan - ported from attendance_api.php's POST handler:
 *   processTimeIn() / processTimeOut() / checkMissingTimeOut() and the
 *   time-in/already-completed/missing-time-out dispatch.
 * Time-In and Time-Out are both supported; every outcome is notified through
 * the shared ledger (sendAttendanceNotification + logNotification).
 */
export async function attendanceScan(env, session, { request }) {
  const b = await readJson(request);
  const raw = String(b?.qr_code ?? b?.student_id ?? b?.studentId ?? '').trim();
  // The frontend may hand the QR payload through as a JSON blob.
  let code = raw;
  if (raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw);
      code = String(j.student_id || j.studentId || raw).trim();
    } catch { /* keep raw */ }
  }
  if (!code) return json({ success: false, message: 'Student ID is required.' });
  const source = (String(b?.source || b?.scanner_source || 'laptop').replace(/[^a-z0-9_-]/gi, '') || 'laptop');

  // Signed-QR verification (stabilization 2026-12-15). Payloads with a
  // signature segment must verify; bare legacy IDs (printed cards issued
  // before signing, manual/USB entry) are accepted unless the operator
  // sets ATTENDANCE_QR_LEGACY=0 after reprinting all cards.
  {
    const parsed = await parseAttendanceQr(env, code);
    if (parsed.signed && !parsed.valid) {
      await writeAudit(env.DB, { studentId: 0, userId: session.uid, source, result: 'invalid_qr_signature' });
      return json({ success: false, message: 'Invalid QR code.' }, 401);
    }
    if (parsed.legacy && parsed.studentId === code) {
      if (env.ATTENDANCE_QR_LEGACY === '0') {
        await writeAudit(env.DB, { studentId: 0, userId: session.uid, source, result: 'legacy_qr_rejected' });
        return json({ success: false, message: 'Invalid QR code.' }, 401);
      }
      console.warn('[scanner] legacy unsigned QR accepted (transition):', code);
    }
    code = parsed.studentId;
  }

  const student = await one(env.DB,
    `SELECT id, student_id, first_name, middle_name, last_name, grade, section, status, photo, qr_code, school_id
       FROM students WHERE student_id = ? OR qr_code = ? OR school_id = ?`, code, code, code);
  if (!student) {
    await writeAudit(env.DB, { studentId: 0, userId: session.uid, source, result: 'unknown_qr' });
    return json({ success: false, message: 'Student not found.' }, 404);
  }
  if (String(student.status || '').toLowerCase() !== 'active') {
    return json({ success: false, message: 'Student account is inactive.' });
  }

  // Teacher scope: fail closed, driven by the DB student record (never the QR).
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section) return fail('Forbidden: no class assignment.', 403);
    if (student.grade !== session.grade || student.section !== session.section) {
      return json({
        success: false, error: 'STUDENT_NOT_IN_SCOPE',
        message: 'Student does not belong to your assigned section.',
        student_grade: student.grade, student_section: student.section,
      });
    }
  }

  const cfg = await attendanceSettingsMap(env.DB);
  const now = manilaNow();
  if (!(await isSchoolDay(env.DB, now.date, makeCalCache()))) {
    return json({ success: false, message: 'Today is not a school day.' }, 409);
  }

  // Global sweep, exactly like PHP STEP 2.
  await checkMissingTimeOut(env, now);

  const info = activeSession(now.minutes, cfg);
  if (!info.session || info.status !== 'active') {
    let message = 'No active attendance session found.';
    const w = sessionWindows(cfg);
    if (w.afternoon.enabled) {
      message += ` Morning: ${fmtTime(w.morning.time_in_start)} - ${fmtTime(w.morning.time_out_end)}, Afternoon: ${fmtTime(w.afternoon.time_in_start)} - ${fmtTime(w.afternoon.time_out_end)}.`;
    } else {
      message += ` Morning: ${fmtTime(w.morning.time_in_start)} - ${fmtTime(w.morning.time_out_end)}.`;
    }
    return json({ success: false, message });
  }
  const sessionName = info.session;
  const w = sessionWindows(cfg)[sessionName];
  if (!w || !w.enabled) {
    return json({ success: false, message: `The ${sessionName} session is currently disabled.` });
  }

  const fullName = [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(' ').trim();
  const label = sessionName.charAt(0).toUpperCase() + sessionName.slice(1);
  const base = {
    student_id: student.student_id, student_name: fullName, session: sessionName,
    photo: student.photo ?? null, grade: student.grade ?? '', section: student.section ?? '',
  };
  const attendance = await getStudentAttendance(env, student.id, now.date, sessionName);

  // ------------------------------------------------------------ Time Out
  if (attendance && attendance.time_out === null) {
    const startMin = hhmmToMinutes(w.time_out_start) ?? 0;
    const endMin = hhmmToMinutes(w.time_out_end) ?? 0;

    if (now.minutes >= startMin && now.minutes < endMin) {
      await run(env.DB, 'UPDATE attendance SET time_out = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', now.time, attendance.id);
      await bumpAttendanceVersion(env);
      try { await recordUsage(env, 'scanner', 3, 1); } catch { /* metrics best-effort */ }
      const telegramSent = await safeNotifyScan(env, attendance.id, student.id, now.date, sessionName, 'time_out', now.time, {
        previousStatus: attendance.status, newStatus: attendance.status, eventId: newEventId(), actorId: session.uid,
      });
      const delivered = telegramSent === 'sent';
      await writeAudit(env.DB, { studentId: student.id, attendanceId: attendance.id, userId: session.uid, source, date: now.date, session: sessionName, status: attendance.status, result: 'time_out' });
      return json({
        success: true, type: 'time_out', session: sessionName, message: `${label} Time Out successful.`,
        data: {
          ...base, status: attendance.status, time: now.time, time_display: fmtTime(now.time),
          date: now.date, time_in: attendance.time_in, time_out: now.time,
          time_out_display: fmtTime(now.time), telegram_sent: delivered,
        },
      });
    }

    if (now.minutes >= endMin) {
      // Window closed: preserve the status, annotate the remark, notify once.
      const status = attendance.status || 'Present';
      const note = `${attendance.remarks ? String(attendance.remarks) : ''} ?? Missing Time Out: Student failed to scan Time Out for ${sessionName} session on ${now.date}. (Status preserved: ${status})`;
      await run(env.DB, 'UPDATE attendance SET remarks = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', note, attendance.id);
      await bumpAttendanceVersion(env);
      if (!(await hasNotificationBeenLogged(env, attendance.id, 'missing_time_out'))) {
        await safeNotifyScan(env, attendance.id, student.id, now.date, sessionName, 'missing_time_out', attendance.time_in, {
          previousStatus: status, newStatus: status, eventId: newEventId(), actorId: session.uid,
          timeoutStart: fmtTime(w.time_out_start), timeoutWarning: fmtTime(w.time_out_warning), timeoutEnd: fmtTime(w.time_out_end),
        });
      }
      await writeAudit(env.DB, { studentId: student.id, attendanceId: attendance.id, userId: session.uid, source, date: now.date, session: sessionName, status, result: 'missing_time_out' });
      return json({
        success: false, type: 'missing_time_out', session: sessionName,
        message: `${label} Time Out period has ended (closed at ${fmtTime(w.time_out_end)}). Your attendance status remains ${status}.`,
        data: {
          ...base, status, date: now.date, time_in: attendance.time_in,
          remarks: `?? Missing Time Out: Student failed to scan Time Out for ${sessionName} session. (Status preserved: ${status})`,
        },
      });
    }

    // Before the Time-Out window.
    return json({
      success: false, session: sessionName,
      message: `${label} Time Out is not available yet. Please wait until ${fmtTime(w.time_out_start)}.`,
    });
  }

  if (attendance && attendance.time_out !== null) {
    return json({
      success: false, session: sessionName,
      message: `${label} attendance already completed for today.`,
      data: { ...base, time_in: attendance.time_in, time_out: attendance.time_out, status: attendance.status },
    });
  }

  // ------------------------------------------------------------- Time In
  const inStartMin = hhmmToMinutes(w.time_in_start) ?? 0;
  const inEndMin = hhmmToMinutes(w.time_in_end) ?? 0;
  if (now.minutes < inStartMin) {
    return json({ success: false, message: `${label} Time In has not started yet. Please wait until ${fmtTime(w.time_in_start)}.` });
  }
  if (now.minutes > inEndMin) {
    return json({ success: false, message: `${label} Time In period has ended (closed at ${fmtTime(w.time_in_end)}). Please contact your teacher.` });
  }

  const lateMin = hhmmToMinutes(w.late_threshold) ?? (inStartMin + 1);
  const status = now.minutes >= lateMin ? 'Late' : 'Present';
  const notificationType = status === 'Late' ? 'late' : 'time_in';

  const ins = await run(env.DB,
    `INSERT INTO attendance (student_id, attendance_date, session, time_in, status, scanner_source, created_at, updated_by)
     VALUES (?,?,?,?,?,?, CURRENT_TIMESTAMP, ?)
     ON CONFLICT(student_id, attendance_date, session) DO NOTHING`,
    student.id, now.date, sessionName, now.time, status, source, session.uid);
  if (ins.meta?.changes) {
    await bumpAttendanceVersion(env);
    try { await recordUsage(env, 'scanner', 5, 1); } catch { /* metrics best-effort */ }
  }

  let attId = ins.meta?.last_row_id;
  if (!ins.meta?.changes) {
    // Lost a race (or the row already existed): re-read and treat as duplicate.
    const again = await getStudentAttendance(env, student.id, now.date, sessionName);
    if (again?.time_in) {
      return json({
        success: false, session: sessionName,
        message: `${label} Time In already recorded.`,
        data: { ...base, time_in: again.time_in, status: again.status },
      });
    }
    attId = again?.id;
  }
  if (attId) {
    const telegramSent = await safeNotifyScan(env, attId, student.id, now.date, sessionName, notificationType, now.time, {
      previousStatus: 'No Record', newStatus: status, eventId: newEventId(), actorId: session.uid,
    });
    const delivered = telegramSent === 'sent';
    await writeAudit(env.DB, { studentId: student.id, attendanceId: attId, userId: session.uid, source, date: now.date, session: sessionName, status, result: 'recorded' });
    return json({
      success: true, type: 'time_in', session: sessionName, status,
      message: `${label} Time In successful${status === 'Late' ? ' (Late)' : ''}.`,
      data: {
        ...base, status, time: now.time, time_display: fmtTime(now.time), date: now.date,
        time_in: now.time, time_out: null, telegram_sent: delivered,
      },
    });
  }
  await writeAudit(env.DB, { studentId: student.id, attendanceId: 0, userId: session.uid, source, date: now.date, session: sessionName, status, result: 'duplicate' });
  return json({ success: false, session: sessionName, message: `${label} Time In already recorded.` });
}

export async function attendanceRange(env, session, { url }) {
  const start = (url.searchParams.get('start') || '').trim();
  const end = (url.searchParams.get('end') || '').trim();
  if (!isValidDate(start) || !isValidDate(end)) return fail('start and end dates are required (Y-m-d).');
  if (start > end) return fail('start date must be on or before end date.');
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const w = ['a.attendance_date BETWEEN ? AND ?']; const bnd = [start, end];
  if (scope.grade) { w.push('s.grade = ?'); bnd.push(scope.grade); }
  if (scope.section) { w.push('s.section = ?'); bnd.push(scope.section); }
  // Cached (versioned + 60 s TTL): chart/range reads are refreshed frequently
  // by the dashboard and are byte-identical until an attendance write bumps the version.
  const rows = await cachedRead(env, 'range', [start, end, scope.grade || '', scope.section || ''], async () => {
    const out = await all(env.DB,
      `SELECT a.id, a.student_id, a.attendance_date, a.session, a.time_in, a.time_out, a.status, a.remarks,
              s.student_id AS student_code, s.first_name, s.last_name, s.grade, s.section
         FROM attendance a JOIN students s ON s.id = a.student_id
        WHERE ${w.join(' AND ')} ORDER BY a.attendance_date DESC, a.id DESC LIMIT 5000`, ...bnd);
    try { await recordUsage(env, 'dashboard', out.length, 0); } catch { /* metrics best-effort */ }
    return out;
  });
  return ok(rows);
}

/** Canonical daily aggregation (dashboard/SF2 source of truth). */
export async function attendanceDaily(env, session, { url }) {
  const date = url.searchParams.get('date') || manilaToday();
  if (!isValidDate(date)) return fail('Invalid date.');
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const withStudents = url.searchParams.get('students') === '1';
  // Fresh 12-row settings fingerprint: ANY settings change (time windows,
  // afternoon toggle, phantom exclusion, calendar verification status)
  // invalidates the cached aggregation immediately, even changes made
  // directly in SQL. Cost: the same cheap read the pipeline does anyway.
  const frag = await attendanceSettingsFragment(env.DB);
  // Versioned cache (attendance:ver + 60 s TTL). Every attendance write path
  // bumps the version, so this can never serve pre-write attendance for long;
  // the TTL bounds staleness even if a bump site is ever missed.
  const result = await cachedRead(env, 'daily', [date, scope.grade || '', scope.section || '', withStudents ? '1' : '0', frag], async () => {
    const meter = {};
    const fresh = await computeDailyAttendance(env.DB, date, scope.grade || null, scope.section || null, withStudents, makeCalCache(), meter);
    try { await recordUsage(env, 'dashboard', meter.rowsReadEstimated || 0, 0); } catch { /* metrics best-effort */ }
    return fresh;
  });
  // Authoritative active-student count is computed fresh, independent of the
  // versioned aggregate cache, so Total Students never lags student changes.
  const sw = ["s.status = 'Active'"]; const sp = [];
  if (scope.grade) { sw.push('s.grade = ?'); sp.push(scope.grade); }
  if (scope.section) { sw.push('s.section = ?'); sp.push(scope.section); }
  const totalRow = await one(env.DB, `SELECT COUNT(*) c FROM students s WHERE ${sw.join(' AND ')}`, ...sp);
  const counts = { ...(result.counts || {}), total: totalRow?.c ?? 0 };
  return ok({ ...result, counts });
}

/** SF2-style matrix: per-student merged daily status across a month. */
export async function attendanceMatrix(env, session, { url }) {
  const month = parseInt(url.searchParams.get('month') || String(new Date().getUTCMonth() + 1), 10);
  const year = parseInt(url.searchParams.get('year') || String(new Date().getUTCFullYear()), 10);
  if (!(month >= 1 && month <= 12)) return fail('Invalid month.');
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;

  const w = ["s.status = 'Active'"]; const bnd = [];
  if (scope.grade) { w.push('s.grade = ?'); bnd.push(scope.grade); }
  if (scope.section) { w.push('s.section = ?'); bnd.push(scope.section); }
  // `gender` must travel with the student: the shipped SF2 frontend splits the
  // sheet into Male/Female blocks by gender, and dropping it emptied the report.
  // Canonical SF2 roster order (deterministic): Male, Female, others; then name with stable ID tiebreakers.
  // Must match handlers/reports.js buildSf2 and official SF2 eligibility/grouping.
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
  const settings = await attendanceSettingsMap(env.DB);
  // Lexical range keeps the (attendance_date) index usable; substr() can't be indexed.
  const monthStart = `${ym}-01`;
  const nextMonth = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const rows = await all(env.DB,
    `SELECT a.student_id, a.attendance_date, a.session, a.status, a.scanner_source, a.remarks, a.time_in, a.time_out FROM attendance a
       WHERE a.attendance_date >= ? AND a.attendance_date < ? AND a.student_id IN (SELECT id FROM students s WHERE ${w.join(' AND ')})`,
    monthStart, nextMonth, ...bnd);
  // Unverified 'system' auto-marks from the pre-fix cron are NOT absences;
  // treat them as "no record" so SF2/Excel do not fabricate whole-class X marks.
  const keep = excludesUnverifiedAutoMarks(settings);
  const kept = keep ? rows.filter((r) => !isUnverifiedAutoMark(r)) : rows;
  const cache = makeCalCache();
  const now = manilaNow();
  const afternoonEnabled = sessionWindows(settings).afternoon.enabled;
  const byStu = {};
  for (const r of kept) {
    const dkey = String(r.attendance_date || '').slice(0, 10);
    ((byStu[r.student_id] ||= {})[dkey] ||= {})[r.session] = r.status;
  }
  // Columns come from the school calendar for the WHOLE month (same source as
  // SF4), not just dates with attendance rows. Regular attendance UI displays
  // Monday-Friday only (official SF2 weekday grid). Explicitly approved Saturday
  // makeup classes remain visible as exceptional school days when the calendar
  // marks them `makeup_class` (existing calendar policy). Calendar entries and
  // historical attendance records are never modified/deleted.
  const calMap = await loadSchoolCalendar(env.DB);
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days = [];
  for (let d = 1; d <= dim; d++) {
    const date = `${ym}-${String(d).padStart(2, '0')}`;
    const dayType = calMap && calMap.has(date) ? calMap.get(date) : null;
    const isSchool = dayType === 'school_day' || dayType === 'makeup_class';
    if (!isSchool) continue;
    const dow = isoDow(date); // 1=Mon..7=Sun
    const isWeekend = dow === 6 || dow === 7;
    const exceptionalMakeup = dayType === 'makeup_class';
    if (isWeekend && !exceptionalMakeup) continue;
    days.push({ date, is_school_day: true, day_type: dayType });
  }
  const dates = days.map((d) => d.date);
  const out = students.map((s) => {
    const cells = {};
    for (const d of dates) {
      const c = byStu[s.id]?.[d];
      // CANONICAL finalization (att_finalizeState): a date is finalized once
      // every enabled session's Time-In window has closed - including the
      // current day after the configured cutoff. This is the SAME rule the
      // Dashboard uses, so the SF2 grid and the Dashboard can never disagree
      // about today (previously `d < today` hid finalized Same-day absences).
      cells[d] = c ? mergeDailyStatus(c.morning ?? null, c.afternoon ?? null, isDayFinalized(settings, d, now), afternoonEnabled, sessionFinalizedState(settings, d, now)) : 'No Record';
    }
    return {
      id: s.id,
      student_id: s.student_id,
      full_name: `${s.first_name} ${s.middle_name || ''} ${s.last_name}`.replace(/\s+/g, ' ').trim(),
      first_name: s.first_name,
      middle_name: s.middle_name || '',
      last_name: s.last_name,
      gender: s.gender || 'Unknown',
      grade: s.grade,
      section: s.section,
      cells,
    };
  });
  return ok({ month, year, days, students: out });
}

/** Read JSON or multipart form fields for attendance mark. Returns {b, file} or {error}. */
async function readAttendanceMarkBody(request) {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    let form;
    try { form = await request.formData(); } catch { return { error: fail('Invalid form data.') }; }
    const b = {};
    for (const [k, v] of form.entries()) { if (typeof v === 'string') b[k] = v; }
    const file = form.get('excuse_proof') || form.get('proof') || form.get('file');
    return { b, file: (file && typeof file !== 'string') ? file : null };
  }
  const b = await readJson(request);
  if (!b) return { error: fail('Invalid request body. Send JSON or multipart/form-data.') };
  return { b, file: null };
}

function parseTimeField(v) {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

/** Manual status marking (teacher/admin). Sets updated_by so canonical logic respects it. */
export async function attendanceMark(env, session, { request }) {
  if (!session || (session.role !== 'Administrator' && session.role !== 'Teacher')) {
    return fail('Forbidden: only teachers and administrators can change attendance.', 403);
  }

  const parsed = await readAttendanceMarkBody(request);
  if (parsed.error) return parsed.error;
  const b = parsed.b || {};
  const proofFile = parsed.file;

  const studentId = parseInt(b.student_id, 10);
  // Accept both `attendance_date` (PHP/frontend contract) and `date`. Never silently
  // replace an explicitly provided historical date with today.
  const dateRaw = (b.attendance_date ?? b.date ?? '').toString().trim();
  const date = isValidDate(dateRaw) ? dateRaw : (dateRaw ? '' : manilaToday());
  const status = String(b.status || '').trim();
  if (!studentId) return fail('student_id is required.');
  if (!date) return fail('Invalid attendance date. Use YYYY-MM-DD.', 400);
  if (!isValidDate(date)) return fail('Invalid attendance date. Use YYYY-MM-DD.', 400);
  // Future attendance cannot exist (Asia/Manila).
  const today = manilaToday();
  if (date > today) return fail('Attendance cannot be recorded for a future date.', 400);
  if (!STATUSES.includes(status)) return fail(`Invalid status. Allowed: ${STATUSES.join(', ')}`, 400);

  const stu = await one(env.DB, 'SELECT id, grade, section, student_id, first_name, middle_name, last_name, telegram_chat_id AS legacy_telegram_chat_id FROM students WHERE id = ?', studentId);
  if (!stu) return fail('Student not found.', 404);
  if (session.role === 'Teacher' && (String(stu.grade ?? '') !== String(session.grade ?? '') || String(stu.section ?? '') !== String(session.section ?? ''))) {
    return fail('Forbidden: student does not belong to your assigned class.', 403);
  }
  // Manual teacher/admin edits (PHP updateTeacherAttendance parity) are not blocked
  // by school-day calendar state; only future dates are rejected above. Exhaustive
  // prevention of duplicate rows is preserved by the UPSERT key (student_id,
  // attendance_date, session) below.

  // Session: honor an explicit valid value; otherwise detect for the date (PHP parity).
  let sessionName = (b.session === 'afternoon' || b.session === 'morning') ? b.session : null;
  if (!sessionName) {
    try {
      const settings = await attendanceSettingsMap(env.DB);
      sessionName = await detectSessionForDate(env.DB, date, settings) || 'morning';
    } catch { sessionName = 'morning'; }
  }

  const timeIn = status === 'Absent' ? null : parseTimeField(b.time_in);
  const timeOut = parseTimeField(b.time_out);
  const remarks = (b.remarks ?? '') === '' && b.remarks !== 0 ? null : String(b.remarks ?? '').slice(0, 255);
  const notes = (b.notes ?? '') === '' && b.notes !== 0 ? null : String(b.notes ?? '').slice(0, 65535);

  let newProofPath = null, newProofMime = null, newProofOriginal = null;
  if (status === 'Excused' && proofFile) {
    const bytes = new Uint8Array(await proofFile.arrayBuffer());
    const v = validateUpload(env, proofFile.type || 'application/octet-stream', bytes.length);
    if (v.error) return fail(v.error, 413);
    // Restrict excuse proof to images (matches PHP/validateUpload policy).
    if (!String(v.contentType || '').startsWith('image/')) return fail('Invalid proof file type. Only JPG, JPEG, PNG, or WEBP images are allowed.', 400);
    const key = safeKey('excuse', studentId, proofFile.name || 'proof.jpg');
    await putFile(env, key, bytes, v.contentType, { uploaded_by: session.uid });
    newProofPath = key; newProofMime = v.contentType; newProofOriginal = String(proofFile.name || '').slice(0, 255);
  }

  const existing = await one(env.DB, 'SELECT id, excuse_proof_path, excuse_proof_mime, status FROM attendance WHERE student_id = ? AND attendance_date = ? AND session = ?', studentId, date, sessionName);
  const previousStatus = existing?.status ?? null;
  const changed = !existing || String(existing.status) !== String(status);
  // Every accepted change carries its own event identifier — including "create"
  // events (previousStatus = null). Used for the audit record and the ledger key.
  const eventId = changed
    ? (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `evt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
    : null;
  const eventShort = eventId ? eventId.replace(/-/g, '').slice(0, 8).toLowerCase() : null;
  let attendanceId;
  let action = existing ? 'updated' : 'created';
  if (existing) {
    attendanceId = existing.id;
    // Compare-and-set: the UPDATE only lands if the row still holds the status
    // we based the transition on. Losing this race means another actor
    // persisted first — we then re-read and either report 'unchanged'
    // (idempotent retry of the same final state) or 409 (different value),
    // and we never fire a notification for a change we did not make.
    const casSql = status === 'Excused' && newProofPath
      ? 'UPDATE attendance SET status=?, time_in=?, time_out=?, remarks=?, updated_by=?, excuse_proof_path=?, excuse_proof_mime=?, excuse_proof_original=? WHERE id=? AND ' + (previousStatus === null ? 'status IS NULL' : 'status = ?')
      : 'UPDATE attendance SET status=?, time_in=?, time_out=?, remarks=?, updated_by=? WHERE id=? AND ' + (previousStatus === null ? 'status IS NULL' : 'status = ?');
    const casBinds = status === 'Excused' && newProofPath
      ? [status, timeIn, timeOut, remarks, session.uid, newProofPath, newProofMime, newProofOriginal, existing.id]
      : [status, timeIn, timeOut, remarks, session.uid, existing.id];
    if (previousStatus !== null) casBinds.push(previousStatus);
    const upd = await run(env.DB, casSql, ...casBinds);
    const casChanges = Number(upd?.meta?.changes ?? upd?.changes ?? 0);
    if (casChanges === 0) {
      const fresh = await one(env.DB, 'SELECT status FROM attendance WHERE id = ?', existing.id);
      if (fresh && String(fresh.status) === String(status)) {
        // Idempotent retry: the record is already in the requested state.
        return ok({
          ...(fresh || {}), action: 'unchanged', changed: false,
          attendance_date: date, session: sessionName,
          previous_status: previousStatus, event_id: null,
          student_name: `${stu.first_name || ''} ${stu.last_name || ''}`.trim(),
          notification: { status: 'unchanged', reason: 'status_not_changed' },
          telegram_sent: false, telegram_note: 'Attendance already recorded.',
        });
      }
      return fail('Attendance was changed by another user. Reload and try again.', 409, { current_status: fresh?.status ?? null });
    }
  } else {
    action = 'created';
    try {
      if (status === 'Excused' && newProofPath) {
        await run(env.DB,
          `INSERT INTO attendance (student_id, attendance_date, session, status, time_in, time_out, remarks, updated_by, scanner_source, excuse_proof_path, excuse_proof_mime, excuse_proof_original)
           VALUES (?,?,?,?,?,?,?,?, 'manual', ?, ?, ?)`,
          studentId, date, sessionName, status, timeIn, timeOut, remarks, session.uid, newProofPath, newProofMime, newProofOriginal);
      } else {
        await run(env.DB,
          'INSERT INTO attendance (student_id, attendance_date, session, status, time_in, time_out, remarks, updated_by, scanner_source) VALUES (?,?,?,?,?,?,?,?, \'manual\')',
          studentId, date, sessionName, status, timeIn, timeOut, remarks, session.uid);
      }
    } catch (e) {
      // Unique-key race (uq_student_date_session): another request created the
      // row between our SELECT and INSERT. Re-read; treat same-status as an
      // idempotent no-op, otherwise it is a conflict, never a silent overwrite.
      const msg = String(e?.message || e);
      if (/unique|constraint/i.test(msg)) {
        const fresh = await one(env.DB, 'SELECT id, status FROM attendance WHERE student_id = ? AND attendance_date = ? AND session = ?', studentId, date, sessionName);
        if (fresh) {
          attendanceId = fresh.id;
          if (String(fresh.status) === String(status)) {
            return ok({
              ...fresh, action: 'unchanged', changed: false,
              attendance_date: date, session: sessionName,
              previous_status: null, event_id: null,
              student_name: `${stu.first_name || ''} ${stu.last_name || ''}`.trim(),
              notification: { status: 'unchanged', reason: 'status_not_changed' },
              telegram_sent: false, telegram_note: 'Attendance already recorded.',
            });
          }
          return fail('Attendance was changed by another user. Reload and try again.', 409, { current_status: fresh.status });
        }
      }
      throw e;
    }
    const created = await one(env.DB, 'SELECT id FROM attendance WHERE student_id = ? AND attendance_date = ? AND session = ?', studentId, date, sessionName);
    attendanceId = created?.id ?? null;
  }
  await bumpAttendanceVersion(env);

  const att = await one(env.DB, 'SELECT * FROM attendance WHERE student_id = ? AND attendance_date = ? AND session = ?', studentId, date, sessionName);
  await writeAudit(env.DB, {
    studentId, attendanceId: att?.id ?? attendanceId, userId: session.uid, source: 'manual', date, session: sessionName, status,
    result: `manual_${action}:${previousStatus ?? 'No Record'}->${status}${eventShort ? `:evt:${eventShort}` : ''}`,
  });

  // Guardian notification gate: manual corrections follow the SAME global
  // absence_notifications_enabled safety switch as every other guardian
  // notification. While '0', nothing is dispatched and no ledger row is
  // written (mirrors the Time-Out gate), but the attendance change itself is
  // persisted and the audit row records the transition + event id.
  // NOTE: settingsMap (full settings read) is required here — the narrow
  // attendanceSettingsMap() deliberately excludes this key.
  let notification = { status: 'unchanged', reason: 'status_not_changed' };
  if (changed && attendanceId) {
    try {
      const cfgNotify = String((await settingsMap(env.DB))?.absence_notifications_enabled ?? '1');
      const notificationsOn = cfgNotify !== '0';
      if (!notificationsOn) {
        notification = { status: 'skipped', reason: 'absence_notifications_disabled' };
      } else {
        const nowT = manilaNow();
        const outcome = await notifyManualAttendanceChange(env, attendanceId, stu, date, sessionName, nowT.time, {
          previousStatus, newStatus: status, eventId: eventShort, actorId: session.uid,
        });
        notification = { status: outcome, reason: null };
      }
    } catch (e) {
      // The attendance change is already persisted; a notification failure
      // must never turn a successful save into an HTTP 500.
      console.error('[attendanceMark] guardian notification failed (save kept):', e?.message || e);
      notification = { status: 'failed', reason: 'notification_error' };
    }
  }

  const finalProof = att?.excuse_proof_path || newProofPath || existing?.excuse_proof_path || null;
  const telegramNote = notification.status === 'sent' ? undefined
    : notification.status === 'skipped' ? (notification.reason || 'Guardian notification skipped.')
    : `Guardian notification ${notification.status}.`;
  return ok({
    ...(att || {}),
    action,
    changed,
    attendance_date: date,
    session: sessionName,
    has_proof: !!finalProof,
    proof_path: finalProof,
    proof_mime: att?.excuse_proof_mime || newProofMime || existing?.excuse_proof_mime || null,
    student_name: `${stu.first_name || ''} ${stu.last_name || ''}`.trim(),
    previous_status: previousStatus,
    event_id: eventShort,
    notification,
    telegram_sent: notification.status === 'sent',
    telegram_note: telegramNote,
  });
}

/** Attendance log for a period (today/yesterday/week/month/custom). */
export async function attendanceLog(env, session, { url }) {
  const period = url.searchParams.get('period') || 'today';
  const today = manilaToday();
  let start = today, end = today;
  if (period === 'yesterday') { start = end = addDays(today, -1); }
  else if (period === 'week') { start = addDays(today, -6); }
  else if (period === 'month') { start = today.slice(0, 8) + '01'; }
  else if (period === 'custom') {
    start = url.searchParams.get('start') || today;
    end = url.searchParams.get('end') || today;
    if (!isValidDate(start) || !isValidDate(end)) return fail('Invalid custom range.');
  }
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const w = ['a.attendance_date BETWEEN ? AND ?']; const bnd = [start, end];
  if (scope.grade) { w.push('s.grade = ?'); bnd.push(scope.grade); }
  if (scope.section) { w.push('s.section = ?'); bnd.push(scope.section); }
  const rows = await all(env.DB,
    `SELECT a.id, a.attendance_date, a.session, a.time_in, a.time_out, a.status, a.scanner_source,
            s.student_id AS student_code, s.first_name, s.middle_name, s.last_name, s.grade, s.section,
            s.photo, s.school_id, s.guardian_name
       FROM attendance a JOIN students s ON s.id = a.student_id WHERE ${w.join(' AND ')}
      ORDER BY a.attendance_date DESC, a.time_in DESC LIMIT 2000`, ...bnd);
  return ok({ period, start, end, entries: rows, total: rows.length });
}

/** Dashboard/statistics summary. */
export async function attendanceStats(env, session, { url }) {
  const today = manilaToday();
  const date = url.searchParams.get('date') || today;
  if (!isValidDate(date)) return fail('Invalid date.');
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const frag = await attendanceSettingsFragment(env.DB);
  const daily = await cachedRead(env, 'daily', [date, scope.grade || '', scope.section || '', '0', frag], async () => {
    const meter = {};
    const fresh = await computeDailyAttendance(env.DB, date, scope.grade || null, scope.section || null, false, makeCalCache(), meter);
    try { await recordUsage(env, 'dashboard', meter.rowsReadEstimated || 0, 0); } catch { /* metrics best-effort */ }
    return fresh;
  });
  return ok(daily);
}

// ---------------------------------------------------------------
// excuse proofs
// ---------------------------------------------------------------
async function canAccessProofStudent(env, session, studentId) {
  if (session.role !== 'Teacher') return true; // Admin and other authorized roles
  const stu = await one(env.DB, 'SELECT grade, section FROM students WHERE id = ?', studentId);
  if (!stu) return false;
  return String(stu.grade ?? '') === String(session.grade ?? '') && String(stu.section ?? '') === String(session.section ?? '');
}

export async function excuseUpload(env, session, { request }) {
  let form;
  try { form = await request.formData(); } catch { return fail('Expected multipart/form-data.'); }
  const studentId = parseInt(form.get('student_id'), 10);
  const dateRaw = String(form.get('date') || form.get('attendance_date') || manilaToday()).trim();
  const date = isValidDate(dateRaw) ? dateRaw : '';
  const sessionName = form.get('session') === 'afternoon' ? 'afternoon' : 'morning';
  const note = String(form.get('note') || form.get('remarks') || '');
  const file = form.get('file') || form.get('excuse_proof');
  if (!studentId) return fail('student_id is required.');
  if (!date) return fail('Invalid date.');
  if (!file || typeof file === 'string') return fail('file is required.');
  const stu = await one(env.DB, 'SELECT id, grade, section FROM students WHERE id = ?', studentId);
  if (!stu) return fail('Student not found.', 404);
  if (session.role === 'Teacher' && (String(stu.grade ?? '') !== String(session.grade ?? '') || String(stu.section ?? '') !== String(session.section ?? ''))) return fail('Forbidden: class scope violation.', 403);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const v = validateUpload(env, file.type, bytes.length);
  if (v.error) return fail(v.error, 413);
  const key = safeKey('excuse', studentId, file.name);
  await putFile(env, key, bytes, v.contentType, { uploaded_by: session.uid });

  const existing = await one(env.DB, 'SELECT id, status FROM attendance WHERE student_id=? AND attendance_date=? AND session=?', studentId, date, sessionName);
  const prevStatus = existing?.status ?? 'No Record';
  const prevId = existing?.id ?? null;
  if (existing) {
    await run(env.DB, 'UPDATE attendance SET excuse_proof_path=?, excuse_proof_mime=?, excuse_proof_original=?, status=?, updated_by=?, remarks=COALESCE(NULLIF(?,\'\'), remarks) WHERE id=?',
      key, v.contentType, file.name, 'Excused', session.uid, note, existing.id);
    const att = await one(env.DB, 'SELECT id FROM attendance WHERE id = ?', existing.id);
    await safeNotifyScan(env, att?.id ?? existing.id, studentId, date, sessionName, 'excused', manilaNow().time, {
      previousStatus: prevStatus, newStatus: 'Excused', eventId: newEventId(), actorId: session.uid,
      reason: note || 'Excuse documentation submitted',
    });
    await writeAudit(env.DB, { studentId, attendanceId: att?.id ?? existing.id, userId: session.uid, source: 'excuse', date, session: sessionName, status: 'Excused', result: `manual_excused:${prevStatus}->Excused` });
  } else {
    await run(env.DB,
      `INSERT INTO attendance (student_id, attendance_date, session, status, excuse_proof_path, excuse_proof_mime, excuse_proof_original, updated_by, scanner_source, remarks)
       VALUES (?,?,?,'Excused',?,?,?,?, 'manual', ?)`,
      studentId, date, sessionName, key, v.contentType, file.name, session.uid, note || null);
    const created = await one(env.DB, 'SELECT id FROM attendance WHERE student_id = ? AND attendance_date = ? AND session = ?', studentId, date, sessionName);
    await safeNotifyScan(env, created?.id, studentId, date, sessionName, 'excused', manilaNow().time, {
      previousStatus: prevStatus, newStatus: 'Excused', eventId: newEventId(), actorId: session.uid,
      reason: note || 'Excuse documentation submitted',
    });
    await writeAudit(env.DB, { studentId, attendanceId: created?.id, userId: session.uid, source: 'excuse', date, session: sessionName, status: 'Excused', result: `manual_excused:${prevStatus}->Excused` });
  }
  await bumpAttendanceVersion(env);
  return ok({ uploaded: true, key, note, status: 'Excused', has_proof: true });
}

export async function excuseDetails(env, session, { url }) {
  const studentId = url.searchParams.get('student_id');
  const date = url.searchParams.get('attendance_date') || url.searchParams.get('date') || '';
  const attendanceId = url.searchParams.get('attendance_id') || url.searchParams.get('id') || '';
  if (!studentId && !attendanceId) return fail('student_id or attendance_id is required.');
  if (studentId && !(await canAccessProofStudent(env, session, studentId))) return fail('Forbidden.', 403);
  if (attendanceId) {
    const row = await one(env.DB,
      `SELECT a.id, a.student_id, a.attendance_date, a.session, a.status, a.remarks, a.notes, a.excuse_proof_path, a.excuse_proof_mime, a.excuse_proof_original,
              s.grade, s.section, s.student_id AS lrn, s.first_name, s.middle_name, s.last_name
         FROM attendance a JOIN students s ON s.id = a.student_id WHERE a.id = ?`, attendanceId);
    if (!row) return fail('Record not found.', 404);
    if (session.role === 'Teacher' && (String(row.grade ?? '') !== String(session.grade ?? '') || String(row.section ?? '') !== String(session.section ?? ''))) return fail('Forbidden.', 403);
    const full = [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    return ok([{ ...row, student_name: full, has_proof: !!row.excuse_proof_path, proof_path: row.excuse_proof_path }]);
  }
  const w = ['a.student_id = ?']; const bnd = [studentId];
  if (isValidDate(date)) { w.push('a.attendance_date = ?'); bnd.push(date); }
  const rows = await all(env.DB,
    `SELECT a.id, a.attendance_date, a.session, a.status, a.remarks, a.notes, a.excuse_proof_path, a.excuse_proof_mime, a.excuse_proof_original,
            s.student_id AS lrn, s.first_name, s.middle_name, s.last_name
       FROM attendance a JOIN students s ON s.id = a.student_id WHERE ${w.join(' AND ')} ORDER BY a.attendance_date DESC, a.session ASC LIMIT 100`, ...bnd);
  return ok(rows.map((r) => ({ ...r, student_name: [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(), has_proof: !!r.excuse_proof_path, proof_path: r.excuse_proof_path })));
}

export async function excuseProof(env, session, { params, url }) {
  let att = null;
  if (params && params.id) {
    att = await one(env.DB, 'SELECT a.id, a.student_id, a.excuse_proof_path, a.excuse_proof_mime, s.grade, s.section FROM attendance a JOIN students s ON s.id=a.student_id WHERE a.id = ?', params.id);
  }
  if ((!att || !att.excuse_proof_path) && url) {
    const studentId = url.searchParams.get('student_id');
    const date = url.searchParams.get('attendance_date') || url.searchParams.get('date') || '';
    const attendanceId = url.searchParams.get('attendance_id') || url.searchParams.get('id');
    if (attendanceId) {
      att = await one(env.DB, 'SELECT a.id, a.student_id, a.excuse_proof_path, a.excuse_proof_mime, s.grade, s.section FROM attendance a JOIN students s ON s.id=a.student_id WHERE a.id = ?', attendanceId);
    } else if (studentId && isValidDate(date)) {
      att = await one(env.DB, 'SELECT a.id, a.student_id, a.excuse_proof_path, a.excuse_proof_mime, s.grade, s.section FROM attendance a JOIN students s ON s.id=a.student_id WHERE a.student_id = ? AND a.attendance_date = ? ORDER BY CASE a.session WHEN \'morning\' THEN 0 ELSE 1 END LIMIT 1', studentId, date);
      if (!att || !att.excuse_proof_path) {
        att = await one(env.DB, 'SELECT a.id, a.student_id, a.excuse_proof_path, a.excuse_proof_mime, s.grade, s.section FROM attendance a JOIN students s ON s.id=a.student_id WHERE a.student_id = ? AND a.attendance_date = ? AND a.excuse_proof_path IS NOT NULL LIMIT 1', studentId, date);
      }
    }
  }
  if (!att || !att.excuse_proof_path) return fail('No excuse proof for that record.', 404);
  if (session.role === 'Teacher' && (String(att.grade ?? '') !== String(session.grade ?? '') || String(att.section ?? '') !== String(session.section ?? ''))) return fail('Forbidden.', 403);
  const f = await getFile(env, att.excuse_proof_path);
  if (!f) return fail('File not found.', 404);
  return new Response(f.bytes, { headers: { 'Content-Type': f.contentType, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store' } });
}
