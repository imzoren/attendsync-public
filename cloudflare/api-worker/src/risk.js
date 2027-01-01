/**
 * Risk analytics — faithful port of backend/risk_logic.php core engine.
 * Thresholds, priority order and streak semantics preserved exactly.
 */
import { all, manilaNow, settingsMap } from './core.js';
import { mergeDailyStatus, makeCalCache, loadSchoolCalendar, makeSchoolDayFn, isUnverifiedAutoMark, excludesUnverifiedAutoMarks } from './attendance.js';

export function riskDefaults() {
  return {
    risk_enabled: '1',
    risk_low_attendance_rate_threshold: '95',
    risk_moderate_consecutive_absence_threshold: '2',
    risk_moderate_total_absence_threshold: '2',
    risk_moderate_consecutive_late_threshold: '3',
    risk_high_consecutive_absence_threshold: '5',
    risk_evaluation_lookback_days: '30',
  };
}
export async function riskSettings(db) {
  const stored = await settingsMap(db, 'risk_%');
  return { ...riskDefaults(), ...stored };
}

export async function effectiveEnrollmentDate(db, studentId) {
  const s = await db.prepare('SELECT date(created_at) AS d FROM students WHERE id = ?').bind(studentId).first();
  if (!s) return null;
  const a = await db.prepare('SELECT min(attendance_date) AS d FROM attendance WHERE student_id = ?').bind(studentId).first();
  if (a?.d && s.d && a.d < s.d) return a.d;
  return s.d ?? null;
}

/**
 * Compute all risk metrics for a student in a single backward pass over school
 * days, matching the PHP engine's loop semantics.
 */
export async function computeMetrics(db, studentId, lookbackDays = 30, cache = makeCalCache(), calMap = null) {
  const today = manilaTodayStr();
  const enrolled = await effectiveEnrollmentDate(db, studentId);
  if (enrolled === null) return null;

  const rows = await all(db, 'SELECT attendance_date, session, status, scanner_source, remarks, time_in, time_out FROM attendance WHERE student_id = ? AND attendance_date >= ? AND attendance_date <= ?', studentId, enrolled, today);
  // The 9,980 unverified system auto-marks from 2026-10-18..2026-11-06 must not
  // become risk signals for real children. Reversible via reports_exclude_unverified_automarks=0.
  const cfgRisk = await settingsMap(db);
  const keepRisk = excludesUnverifiedAutoMarks(cfgRisk);
  const kept = keepRisk ? rows.filter((r) => !isUnverifiedAutoMark(r)) : rows;
  if (!kept.length) return { no_attendance: true, attendance_pct: null, consecutive_absences: 0, consecutive_lates: 0, total_absences: 0 };

  const byDate = {};
  for (const r of kept) (byDate[r.attendance_date] ||= {})[r.session] = r.status;
  const map = calMap || await loadSchoolCalendar(db);
  return walkMetrics(enrolled, today, lookbackDays, byDate, makeSchoolDayFn(map));
}

/**
 * The canonical backward pass over school days. Pure — takes a synchronous
 * school-day predicate so both the single-student and the batch path share the
 * exact same streak / percentage semantics.
 */
export function walkMetrics(enrolled, today, lookbackDays, byDate, isSchoolDayFn) {
  let curAbs = 0, maxAbs = 0, curLate = 0, maxLate = 0, totalAbs = 0, totalDays = 0, presentDays = 0;
  let d = addDaysLocal(today, -1);
  let checked = 0;
  while (checked < lookbackDays) {
    if (d < enrolled) break;
    if (!isSchoolDayFn(d)) { d = addDaysLocal(d, -1); continue; }
    const row = byDate[d];
    if (row) {
      const daily = mergeDailyStatus(row.morning ?? null, row.afternoon ?? null, true);
      if (daily === 'Absent') { curAbs++; if (curAbs > maxAbs) maxAbs = curAbs; totalAbs++; }
      else curAbs = 0;
      if (daily === 'Late') { curLate++; if (curLate > maxLate) maxLate = curLate; }
      else curLate = 0;
      totalDays++;
      if (daily === 'Present' || daily === 'Late' || daily === 'Half-Day') presentDays++;
    }
    // No Record → pause streak
    checked++;
    d = addDaysLocal(d, -1);
  }
  const pct = totalDays === 0 ? null : Math.round((presentDays / totalDays) * 10000) / 100;
  return { no_attendance: false, attendance_pct: pct, consecutive_absences: maxAbs, consecutive_lates: maxLate, total_absences: totalAbs };
}


function manilaTodayStr() { return manilaNow().date; }
function addDaysLocal(s, n) {
  const [y, m, dd] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, dd));
  dt.setUTCDate(dt.getUTCDate() + n);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function classifyMetrics(studentId, settings, attendancePct, consecAbsences, consecLates, totalAbsences) {
  const lowPct = parseFloat(settings.risk_low_attendance_rate_threshold ?? 95);
  const modConsecAbs = parseInt(settings.risk_moderate_consecutive_absence_threshold ?? 2, 10);
  const modTotalAbs = parseInt(settings.risk_moderate_total_absence_threshold ?? 2, 10);
  const modConsecLate = parseInt(settings.risk_moderate_consecutive_late_threshold ?? 3, 10);
  const highConsecAbs = parseInt(settings.risk_high_consecutive_absence_threshold ?? 5, 10);

  let risk = 'LOW', triggerType = null, triggerValue = null, reasons = [], requiresIntervention = false;
  if (consecAbsences >= highConsecAbs) {
    risk = 'HIGH'; triggerType = 'consecutive_absences'; triggerValue = consecAbsences;
    reasons.push(`${consecAbsences} consecutive absences (threshold: ${highConsecAbs})`); requiresIntervention = true;
  } else if (consecAbsences >= modConsecAbs) {
    risk = 'MODERATE'; triggerType = 'consecutive_absences'; triggerValue = consecAbsences;
    reasons.push(`${consecAbsences} consecutive absences (threshold: ${modConsecAbs})`);
  } else if (totalAbsences >= modTotalAbs) {
    risk = 'MODERATE'; triggerType = 'total_absences'; triggerValue = totalAbsences;
    reasons.push(`${totalAbsences} total absences (threshold: ${modTotalAbs})`);
  } else if (consecLates >= modConsecLate) {
    risk = 'MODERATE'; triggerType = 'consecutive_lates'; triggerValue = consecLates;
    reasons.push(`${consecLates} consecutive lates (threshold: ${modConsecLate})`);
  } else if (attendancePct !== null && attendancePct < lowPct) {
    risk = 'MODERATE'; triggerType = 'low_attendance_rate'; triggerValue = attendancePct;
    reasons.push(`Attendance rate ${attendancePct}% (threshold: ${lowPct}%)`);
  } else if (attendancePct === null) {
    risk = 'INSUFFICIENT_DATA';
    triggerType = 'insufficient_data';
    reasons.push('Insufficient attendance data for evaluation');
  } else {
    risk = 'LOW';
    reasons.push(`Attendance rate ${attendancePct}% (healthy)`);
  }
  return {
    student_id: studentId, risk_level: risk, trigger_type: triggerType,
    trigger_value: triggerValue !== null ? String(triggerValue) : null,
    trigger_reasons: reasons, attendance_pct: attendancePct,
    consecutive_absences: consecAbsences, consecutive_lates: consecLates,
    total_absences: totalAbsences, requires_intervention: requiresIntervention,
    evaluated_at: `${manilaTodayStr()} ${manilaNow().time}`,
  };
}

export function evaluationNoAttendance(studentId) {
  // Students with no/insufficient attendance history are NOT silently classified
  // as Low Risk and are NOT counted in Total Evaluated. They are tracked as
  // 'INSUFFICIENT_DATA' so the Risk Management UI can surface them explicitly.
  return {
    student_id: studentId, risk_level: 'INSUFFICIENT_DATA', trigger_type: 'insufficient_data',
    trigger_value: null, trigger_reasons: ['Insufficient attendance data for evaluation'],
    attendance_pct: null, consecutive_absences: 0, consecutive_lates: 0, total_absences: 0,
    requires_intervention: false, evaluated_at: `${manilaTodayStr()} ${manilaNow().time}`,
  };
}

/** Full evaluation for one student + cache upsert + alert sync. */
export async function evaluateStudentRisk(db, studentId, settings = null, cache = makeCalCache()) {
  settings = settings || await riskSettings(db);
  const lookback = parseInt(settings.risk_evaluation_lookback_days ?? 30, 10) || 30;
  const m = await computeMetrics(db, studentId, lookback, cache);
  const result = !m || m.no_attendance
    ? evaluationNoAttendance(studentId)
    : classifyMetrics(studentId, settings, m.attendance_pct, m.consecutive_absences, m.consecutive_lates, m.total_absences);
  await upsertCache(db, result);
  await syncAlert(db, result);
  return result;
}

/**
 * Classify one student from PRE-LOADED data (no DB access). Used by the batch
 * recalculation path so it shares the exact `classifyMetrics` semantics while
 * avoiding per-student queries.
 */
export function evaluateFromData(studentId, enrolled, today, lookbackDays, byDate, isSchoolDayFn, settings) {
  if (!enrolled || !byDate || !Object.keys(byDate).length) return evaluationNoAttendance(studentId);
  const m = walkMetrics(enrolled, today, lookbackDays, byDate, isSchoolDayFn);
  return classifyMetrics(studentId, settings, m.attendance_pct, m.consecutive_absences, m.consecutive_lates, m.total_absences);
}

/**
 * Persist a whole batch of evaluations in ONE transactional `db.batch`.
 * Mirrors `upsertCache` + `syncAlert` per student but loads the existing-alert
 * set once and folds every write into a single round-trip.
 */
export async function bulkPersistRisk(db, results) {
  const { results: alerts } = await db.prepare(
    "SELECT student_id, alert_type, status FROM risk_alerts WHERE status IN ('active','acknowledged')").all();
  const activeAck = new Set();
  const activeAny = new Set();
  for (const a of alerts) {
    activeAck.add(`${a.student_id}:${a.alert_type}`);
    if (a.status === 'active') activeAny.add(a.student_id);
  }
  const stmts = [];
  for (const r of results) {
    stmts.push(db.prepare(
      `INSERT INTO student_risk_cache (student_id, risk_level, trigger_type, trigger_value, trigger_reasons,
          attendance_pct, consecutive_absences, consecutive_lates, total_absences, requires_intervention, evaluated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(student_id) DO UPDATE SET
          risk_level=excluded.risk_level, trigger_type=excluded.trigger_type, trigger_value=excluded.trigger_value,
          trigger_reasons=excluded.trigger_reasons, attendance_pct=excluded.attendance_pct,
          consecutive_absences=excluded.consecutive_absences, consecutive_lates=excluded.consecutive_lates,
          total_absences=excluded.total_absences, requires_intervention=excluded.requires_intervention,
          evaluated_at=excluded.evaluated_at, updated_at=CURRENT_TIMESTAMP`
    ).bind(
      r.student_id, r.risk_level, r.trigger_type, r.trigger_value, JSON.stringify(r.trigger_reasons),
      r.attendance_pct, r.consecutive_absences, r.consecutive_lates, r.total_absences,
      r.requires_intervention ? 1 : 0, r.evaluated_at
    ));
    if (r.risk_level === 'LOW' || r.risk_level === 'INSUFFICIENT_DATA') {
      if (activeAny.has(r.student_id)) {
        stmts.push(db.prepare("UPDATE risk_alerts SET status='resolved', resolved_at=CURRENT_TIMESTAMP WHERE student_id = ? AND status = 'active'").bind(r.student_id));
      }
    } else if (r.risk_level === 'MODERATE' || r.risk_level === 'HIGH') {
      const type = r.trigger_type || 'attendance_risk';
      if (!activeAck.has(`${r.student_id}:${type}`)) {
        const msg = (r.trigger_reasons || []).join('; ') || 'Attendance risk detected';
        stmts.push(db.prepare(
          "INSERT INTO risk_alerts (student_id, risk_level, alert_type, message, trigger_reason, status) VALUES (?,?,?,?,?, 'active')")
          .bind(r.student_id, r.risk_level, type, msg, r.trigger_value));
      }
    }
  }
  if (stmts.length) await db.batch(stmts);
  return { cacheWrites: results.length, alertWrites: stmts.length - results.length };
}

/** Create/alerts once — mirrors risk_processAlert (idempotent per trigger type). */
export async function syncAlert(db, r) {
  try {
    if (r.risk_level === 'LOW' || r.risk_level === 'INSUFFICIENT_DATA') {
      // Auto-resolve stale active alerts when the student recovers / has no evaluable data.
      await db.prepare(
        "UPDATE risk_alerts SET status='resolved', resolved_at=CURRENT_TIMESTAMP WHERE student_id = ? AND status = 'active'"
      ).bind(r.student_id).run();
      return;
    }
    const type = r.trigger_type || 'attendance_risk';
    const existing = await db.prepare(
      "SELECT id FROM risk_alerts WHERE student_id = ? AND alert_type = ? AND status IN ('active','acknowledged')"
    ).bind(r.student_id, type).first();
    if (existing) return;
    const msg = (r.trigger_reasons || []).join('; ') || 'Attendance risk detected';
    await db.prepare(
      `INSERT INTO risk_alerts (student_id, risk_level, alert_type, message, trigger_reason, status)
       VALUES (?,?,?,?,?, 'active')`
    ).bind(r.student_id, r.risk_level, type, msg, r.trigger_value).run();
  } catch (e) { console.error('[risk alert]', e?.message); }
}

export async function upsertCache(db, r) {
  try {
    await db.prepare(
      `INSERT INTO student_risk_cache (student_id, risk_level, trigger_type, trigger_value, trigger_reasons,
          attendance_pct, consecutive_absences, consecutive_lates, total_absences, requires_intervention, evaluated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(student_id) DO UPDATE SET
          risk_level=excluded.risk_level, trigger_type=excluded.trigger_type, trigger_value=excluded.trigger_value,
          trigger_reasons=excluded.trigger_reasons, attendance_pct=excluded.attendance_pct,
          consecutive_absences=excluded.consecutive_absences, consecutive_lates=excluded.consecutive_lates,
          total_absences=excluded.total_absences, requires_intervention=excluded.requires_intervention,
          evaluated_at=excluded.evaluated_at, updated_at=CURRENT_TIMESTAMP`
    ).bind(
      r.student_id, r.risk_level, r.trigger_type, r.trigger_value, JSON.stringify(r.trigger_reasons),
      r.attendance_pct, r.consecutive_absences, r.consecutive_lates, r.total_absences,
      r.requires_intervention ? 1 : 0, r.evaluated_at
    ).run();
  } catch (e) { console.error('[risk cache]', e?.message); }
}
