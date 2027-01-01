/**
 * Workflow handlers: approvals + learner status, notifications, risk analytics.
 * Ported from approval_api.php, risk_api.php and notifications_api.php.
 */
import {
  all, one, run, ok, fail, json, requireAdmin, requireRole, scopedClass,
  settingsMap, isValidDate, manilaToday, convertBirthdate, normalizeEnrollmentType,
  validateStudentInput, validateNameFormat, addDays,
} from '../core.js';
import { readJson, allocateStudentId } from './academic.js';
import { bumpAttendanceVersion, bumpAutomationVersions } from '../cache.js';
import {
  riskSettings, evaluateStudentRisk, classifyMetrics, computeMetrics, upsertCache, riskDefaults,
  evaluateFromData, bulkPersistRisk,
} from '../risk.js';
import { loadSchoolCalendar, makeSchoolDayFn, isUnverifiedAutoMark } from '../attendance.js';
import { attachGuardianForNewStudent } from '../guardian.js';

// =====================================================================
// notifications
// =====================================================================
async function notify(env, recipientUserId, type, title, message, referenceId) {
  try {
    await run(env.DB,
      `INSERT INTO notifications (recipient_user_id, type, title, message, reference_type, reference_id)
       VALUES (?,?,?,?, 'approval_request', ?)
       ON CONFLICT(recipient_user_id, type, reference_id) DO UPDATE SET title=excluded.title, message=excluded.message`,
      recipientUserId, type, title, message, referenceId);
  } catch (e) { console.error('[notify]', e?.message); }
}

export async function notificationsList(env, session, { url }) {
  const unread = url.searchParams.get('unread') === '1';
  const rows = await all(env.DB,
    `SELECT id, type, title, message, reference_type, reference_id, is_read, created_at, read_at
       FROM notifications WHERE recipient_user_id = ? ${unread ? 'AND is_read = 0' : ''}
      ORDER BY created_at DESC LIMIT 200`, session.uid);
  return ok(rows);
}

export async function notificationsCount(env, session) {
  const r = await one(env.DB, 'SELECT COUNT(*) c FROM notifications WHERE recipient_user_id = ? AND is_read = 0', session.uid);
  return ok({ count: r?.c ?? 0 });
}

export async function notificationsRead(env, session, { request }) {
  const b = await readJson(request);
  if (b?.id) {
    await run(env.DB, 'UPDATE notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE id = ? AND recipient_user_id = ?', b.id, session.uid);
  }
  return ok({ read: true });
}

export async function notificationsReadAll(env, session) {
  await run(env.DB, 'UPDATE notifications SET is_read = 1, read_at = CURRENT_TIMESTAMP WHERE recipient_user_id = ? AND is_read = 0', session.uid);
  return ok({ read_all: true });
}

// =====================================================================
// approvals
// =====================================================================
const REQUEST_TYPES = ['register', 'edit', 'drop'];

export async function approvalCreate(env, session, { request }) {
  const b = await readJson(request);
  const type = String(b?.request_type || '');
  if (!REQUEST_TYPES.includes(type)) return fail(`request_type must be one of: ${REQUEST_TYPES.join(', ')}`);
  const isBatch = b?.is_batch ? 1 : 0;
  const data = b?.request_data;

  if (isBatch) {
    if (!Array.isArray(data) || !data.length) return fail('Batch request_data must be a non-empty array.');
    for (const item of data) {
      const errs = validateStudentInput(item, { teacher: session.role === 'Teacher' });
      if (errs.length) return json({ success: false, message: errs[0], errors: errs }, 422);
    }
  } else if (type === 'register') {
    const errs = validateStudentInput(data || {}, { teacher: session.role === 'Teacher' });
    if (errs.length) return json({ success: false, message: errs[0], errors: errs }, 422);
  } else {
    if (!b?.student_id) return fail('student_id is required for edit/drop.');
    if (!(await one(env.DB, 'SELECT id FROM students WHERE id = ?', b.student_id))) return fail('Student not found.', 404);
    if (!data || typeof data !== 'object') return fail('request_data is required.');
  }

  // Teacher scope enforcement (critical-findings remediation Phase 3):
  // a Teacher may only submit requests for their OWN class. Client-supplied
  // grade/section is never trusted: register/batch items are FORCED to the
  // session class; edit/drop targets must already be in the session class
  // (authoritative DB record). Admin submissions are unchanged.
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section) return fail('Forbidden: missing teacher class assignment.', 403);
    const tg = String(session.grade), ts = String(session.section);
    if (type === 'register' || isBatch) {
      const items = isBatch ? data : [data];
      for (const item of items) { item.grade = tg; item.section = ts; }
    } else {
      const target = await one(env.DB, 'SELECT grade, section FROM students WHERE id = ?', b.student_id);
      if (!target) return fail('Student not found.', 404);
      if (String(target.grade) !== tg || String(target.section) !== ts) {
        return fail('Forbidden: student is outside your assigned class.', 403);
      }
      // An edit must not smuggle the student into another class either:
      // grade/section changes belong to Admin direct edits, not requests.
      if (data && (data.grade !== undefined || data.section !== undefined)) {
        data.grade = tg; data.section = ts;
      }
    }
  }

  // Photo key hygiene (stabilization 2026-12-15): a client may only reference
  // freshly-uploaded PENDING photos ('photo/pending…'), never arbitrary
  // storage keys belonging to other students/flows.
  {
    const items = isBatch ? (Array.isArray(data) ? data : []) : (data && typeof data === 'object' ? [data] : []);
    for (const item of items) {
      if (item && typeof item === 'object' && item.photo != null && String(item.photo).trim() !== '' && !String(item.photo).trim().startsWith('photo/pending')) {
        delete item.photo;
      }
    }
  }

  const batchId = isBatch ? crypto.randomUUID() : null;

  // ---- Duplicate pending-request guard (manual registration) ----
  // A Teacher must not be able to create a second pending approval request for
  // the same normalized school_id. Approved/rejected requests do not block a new
  // submission (the student may legitimately be re-registered after rejection).
  if (type === 'register') {
    const submittedSchoolIds = isBatch
      ? (Array.isArray(data) ? data : []).map((d) => String(d?.school_id || '').trim().toLowerCase()).filter(Boolean)
      : [String(data?.school_id || '').trim().toLowerCase()].filter(Boolean);

    if (submittedSchoolIds.length) {
      const pendingRows = await all(env.DB,
        `SELECT id, request_data FROM approval_requests WHERE status = 'pending' AND request_type = 'register'`);
      const pendingSchoolIds = new Set();
      const pendingBySchool = new Map();
      for (const row of pendingRows) {
        let parsed = null;
        try { parsed = JSON.parse(row.request_data); } catch { parsed = null; }
        const items = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
        for (const item of items) {
          const sid = String(item?.school_id || '').trim().toLowerCase();
          if (sid) { pendingSchoolIds.add(sid); if (!pendingBySchool.has(sid)) pendingBySchool.set(sid, row.id); }
        }
      }
      const duplicateSchoolIds = submittedSchoolIds.filter((s) => pendingSchoolIds.has(s));
      if (duplicateSchoolIds.length) {
        const dupId = pendingBySchool.get(duplicateSchoolIds[0]);
        const msg = duplicateSchoolIds.length === 1
          ? `A pending registration request already exists for school ID ${duplicateSchoolIds[0]} (request #${dupId}).`
          : `Pending registration requests already exist for: ${duplicateSchoolIds.join(', ')}.`;
        return json({ success: false, code: 'DUPLICATE_PENDING_REQUEST', message: msg,
          duplicate_school_ids: duplicateSchoolIds, duplicate_request_id: dupId }, 409);
      }
    }
  }

  const res = await run(env.DB,
    `INSERT INTO approval_requests (request_type, teacher_id, student_id, is_batch, batch_id, student_count, request_data, original_data, status)
     VALUES (?,?,?,?,?,?,?,?, 'pending')`,
    type, session.uid, isBatch ? null : (b.student_id ? parseInt(b.student_id, 10) : null),
    isBatch, batchId, isBatch ? data.length : 1, JSON.stringify(data), b.original_data ? JSON.stringify(b.original_data) : null);
  const id = res.meta.last_row_id;
  await run(env.DB, `INSERT INTO request_logs (request_id, action, user_id, remarks) VALUES (?, 'created', ?, ?)`, id, session.uid, b.remarks ?? null);

  const admins = await all(env.DB, "SELECT id FROM users WHERE role = 'Administrator'");
  for (const a of admins) await notify(env, a.id, 'approval_request', 'New approval request',
    `${session.role} submitted a ${type} request.`, id);

  return json({ success: true, data: await one(env.DB, 'SELECT * FROM approval_requests WHERE id = ?', id) }, 201);
}

export async function approvalsList(env, session, { url }) {
  const status = url.searchParams.get('status') || '';
  const type = url.searchParams.get('type') || '';
  const w = []; const bnd = [];
  if (session.role === 'Teacher') { w.push('ar.teacher_id = ?'); bnd.push(session.uid); }
  else if (session.role !== 'Administrator') return fail('Forbidden.', 403);
  if (status) { w.push('ar.status = ?'); bnd.push(status); }
  if (type) { w.push('ar.request_type = ?'); bnd.push(type); }
  const ws = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const rows = await all(env.DB,
    `SELECT ar.*, u.username AS teacher_username, u.first_name AS teacher_first, u.last_name AS teacher_last,
            s.student_id AS student_code, s.first_name AS student_first, s.last_name AS student_last
       FROM approval_requests ar
       LEFT JOIN users u ON u.id = ar.teacher_id
       LEFT JOIN students s ON s.id = ar.student_id
       ${ws} ORDER BY ar.created_at DESC LIMIT 500`, ...bnd);
  return ok({ requests: rows, total: rows.length });
}

export async function approvalGet(env, session, { params }) {
  const r = await one(env.DB, 'SELECT * FROM approval_requests WHERE id = ?', params.id);
  if (!r) return fail('Request not found.', 404);
  if (session.role === 'Teacher' && r.teacher_id !== session.uid) return fail('Forbidden.', 403);
  const logs = await all(env.DB, 'SELECT * FROM request_logs WHERE request_id = ? ORDER BY created_at', params.id);
  return ok({ ...r, logs });
}

export async function approvalApprove(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const r = await one(env.DB, 'SELECT * FROM approval_requests WHERE id = ?', params.id);
  if (!r) return fail('Request not found.', 404);
  if (r.status !== 'pending') return fail('Request already reviewed.', 409);

  try {
    if (r.request_type === 'register') {
      const data = JSON.parse(r.request_data);
      if (Array.isArray(data)) {
        for (const item of data) {
          const errs = validateStudentInput(item || {}, { teacher: true });
          if (errs.length) throw new Error(errs[0]);
          const sid = String(item?.school_id || '').trim();
          if (sid && await one(env.DB, 'SELECT id FROM students WHERE school_id = ?', sid)) {
            throw new Error(`School ID already exists: ${sid}`);
          }
        }
        for (const item of data) {
          await createStudentFromRequest(env, item);
        }
      } else {
        await createStudentFromRequest(env, data);
      }
    } else if (r.request_type === 'edit') {
      const data = JSON.parse(r.request_data);
      await applyEdit(env, r.student_id, data);
    } else if (r.request_type === 'drop') {
      const data = JSON.parse(r.request_data);
      await applyDrop(env, r.student_id, data, session.uid);
    }
  } catch (e) {
    return fail(`Could not apply approval: ${e?.message}`, 422);
  }

  try { await bumpAttendanceVersion(env); } catch { /* best-effort: dashboard total (Active students) cache invalidation */ }
  await run(env.DB, "UPDATE approval_requests SET status='approved', admin_remarks=?, reviewed_at=CURRENT_TIMESTAMP, approved_by=? WHERE id=?",
    b?.admin_remarks ?? null, session.uid, params.id);
  await run(env.DB, `INSERT INTO request_logs (request_id, action, user_id, remarks) VALUES (?, 'approved', ?, ?)`, params.id, session.uid, b?.admin_remarks ?? null);
  await notify(env, r.teacher_id, 'approval_result', 'Request approved', `Your ${r.request_type} request was approved.`, params.id);
  return ok(await one(env.DB, 'SELECT * FROM approval_requests WHERE id = ?', params.id));
}

export async function approvalReject(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const r = await one(env.DB, 'SELECT * FROM approval_requests WHERE id = ?', params.id);
  if (!r) return fail('Request not found.', 404);
  if (r.status !== 'pending') return fail('Request already reviewed.', 409);
  await run(env.DB, "UPDATE approval_requests SET status='rejected', admin_remarks=?, reviewed_at=CURRENT_TIMESTAMP, approved_by=? WHERE id=?",
    b?.admin_remarks ?? null, session.uid, params.id);
  await run(env.DB, `INSERT INTO request_logs (request_id, action, user_id, remarks) VALUES (?, 'rejected', ?, ?)`, params.id, session.uid, b?.admin_remarks ?? null);
  await notify(env, r.teacher_id, 'approval_result', 'Request rejected', `Your ${r.request_type} request was rejected.`, params.id);
  // Safe temporary photo cleanup: only delete pending photos not referenced by any student.
  try {
    let parsed = null;
    try { parsed = JSON.parse(r.request_data); } catch { parsed = null; }
    const items = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
    const keys = [...new Set(items.map((item) => item && item.photo != null ? String(item.photo).trim() : '').filter((k) => k && k.startsWith('photo/pending')))];
    const { deleteFile } = await import('../storage.js');
    for (const key of keys) {
      const ref = await one(env.DB, 'SELECT id FROM students WHERE photo = ? LIMIT 1', key);
      if (!ref) { try { await deleteFile(env, key); } catch {} }
    }
  } catch {}
  return ok(await one(env.DB, 'SELECT * FROM approval_requests WHERE id = ?', params.id));
}

export async function approvalStats(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  const rows = await all(env.DB, 'SELECT status, COUNT(*) c FROM approval_requests GROUP BY status');
  const types = await all(env.DB, 'SELECT request_type, COUNT(*) c FROM approval_requests GROUP BY request_type');
  const out = { pending: 0, approved: 0, rejected: 0 };
  for (const r of rows) out[r.status] = r.c;
  return ok({ by_status: out, by_type: types });
}

async function createStudentFromRequest(env, data) {
  const schoolId = String(data.school_id).trim();
  if (await one(env.DB, 'SELECT id FROM students WHERE school_id = ?', schoolId)) throw new Error('School ID already exists');
  const cfg = await settingsMap(env.DB);
  const year = (cfg.school_year || '').slice(0, 4) || String(new Date().getUTCFullYear());
  // Shared DB-atomic allocator (academic.js): concurrent approvals/creates
  // can never be handed the same number.
  const studentId = await allocateStudentId(env.DB, year);
  const qr = `QR-${studentId.replace(/^STU-/, '')}`;
  try {
    await run(env.DB,
      `INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, birthdate, grade, section,
          address, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, photo)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'Active', ?, ?)`,
      studentId, schoolId, String(data.first_name).trim(), String(data.middle_name || '').trim() || null, String(data.last_name).trim(),
      String(data.gender), convertBirthdate(data.birthdate), String(data.grade), String(data.section),
      String(data.address || '') || null, String(data.guardian_name).trim(), String(data.guardian_relationship || 'Guardian'),
      String(data.guardian_contact).trim(), qr, normalizeEnrollmentType(data.enrollment_type),
      (data.photo != null && String(data.photo).trim() !== '' ? String(data.photo).trim() : null));
  } catch (e) {
    // Close the precheck TOCTOU: a concurrent create with the same school_id
    // surfaces as the same domain error, not a raw constraint failure.
    if (/UNIQUE constraint failed: students\.school_id/i.test(String(e?.message || e))) throw new Error('School ID already exists');
    throw e;
  }
  // PHP-registration parity: resolve/create + link the guardian for the new student.
  try {
    const created = await one(env.DB, 'SELECT id FROM students WHERE student_id = ?', studentId);
    if (created) await attachGuardianForNewStudent(env, created.id, data);
  } catch (e) {
    console.error('[createStudentFromRequest] guardian resolution failed:', e?.message);
  }
  await bumpAutomationVersions(env, { roster: true });
  return studentId;
}

async function applyEdit(env, studentId, data) {
  if (!studentId) throw new Error('Missing student for edit');
  const s = await one(env.DB, 'SELECT * FROM students WHERE id = ?', studentId);
  if (!s) throw new Error('Student not found');
  const fields = ['first_name', 'middle_name', 'last_name', 'gender', 'birthdate', 'grade', 'section', 'address',
    'guardian_name', 'guardian_relationship', 'guardian_contact', 'school_id', 'remarks', 'notes'];
  const sets = []; const bnd = [];
  for (const f of fields) if (data[f] !== undefined) { sets.push(`${f} = ?`); bnd.push(String(data[f] || '').trim() || null); }
  // Pending photo from a teacher edit request (stabilization 2026-12-15):
  // apply it only when it is a pending-upload key; clean up the replaced file.
  const pendingPhoto = (data.photo != null && String(data.photo).trim().startsWith('photo/pending'))
    ? String(data.photo).trim() : null;
  if (pendingPhoto) { sets.push('photo = ?'); bnd.push(pendingPhoto); }
  if (!sets.length) throw new Error('No fields to update');
  bnd.push(studentId);
  await run(env.DB, `UPDATE students SET ${sets.join(', ')} WHERE id = ?`, ...bnd);
  if (pendingPhoto && s.photo && s.photo !== pendingPhoto) {
    try {
      const { deleteFile } = await import('../storage.js');
      await deleteFile(env, s.photo);
    } catch { /* best-effort cleanup of replaced photo */ }
  }
}

async function applyDrop(env, studentId, data, userId) {
  if (!studentId) throw new Error('Missing student for drop');
  const s = await one(env.DB, 'SELECT * FROM students WHERE id = ?', studentId);
  if (!s) throw new Error('Student not found');
  const status = ['Transferred Out', 'Dropped', 'NLPA'].includes(data.learner_status) ? data.learner_status : 'Dropped';
  const schoolYear = data.school_year || (await settingsMap(env.DB)).school_year || '';
  const effective = isValidDate(data.effective_date) ? data.effective_date : manilaToday();
  await run(env.DB,
    `INSERT INTO learner_status (student_id, school_year, grade, section, status, reason, effective_date, remarks, updated_by)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(student_id, school_year) DO UPDATE SET status=excluded.status, reason=excluded.reason,
        effective_date=excluded.effective_date, remarks=excluded.remarks, updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP`,
    studentId, schoolYear, s.grade, s.section, status, data.reason ?? null, effective, data.remarks ?? null, userId);
  await run(env.DB, "UPDATE students SET status = 'Inactive' WHERE id = ?", studentId);
}

// =====================================================================
// learner status
// =====================================================================
export async function learnerStatusGet(env, session, { params }) {
  const denied = await requireStudentScope(env, session, params.id);
  if (denied) return denied;
  const rows = await all(env.DB, 'SELECT * FROM learner_status WHERE student_id = ? ORDER BY school_year DESC', params.id);
  return ok(rows);
}

export async function learnerStatusSet(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b?.student_id) return fail('student_id is required.');
  const s = await one(env.DB, 'SELECT * FROM students WHERE id = ?', b.student_id);
  if (!s) return fail('Student not found.', 404);
  if (!['Active', 'Transferred Out', 'Dropped', 'NLPA'].includes(b.status)) return fail('Invalid status.');
  const cfg = await settingsMap(env.DB);
  await run(env.DB,
    `INSERT INTO learner_status (student_id, school_year, grade, section, status, reason, effective_date, remarks, updated_by)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(student_id, school_year) DO UPDATE SET status=excluded.status, reason=excluded.reason,
        effective_date=excluded.effective_date, remarks=excluded.remarks, updated_by=excluded.updated_by, updated_at=CURRENT_TIMESTAMP`,
    b.student_id, b.school_year || cfg.school_year || '', s.grade, s.section, b.status,
    b.reason ?? null, isValidDate(b.effective_date) ? b.effective_date : null, b.remarks ?? null, session.uid);
  if (b.status !== 'Active') await run(env.DB, "UPDATE students SET status='Inactive' WHERE id = ?", b.student_id);
  else await run(env.DB, "UPDATE students SET status='Active' WHERE id = ?", b.student_id);
  return ok({ saved: true });
}

// =====================================================================
// risk
// =====================================================================
/**
 * Role + class scope check for a student-addressed endpoint.
 * Administrators may address any existing student; Teachers only their own
 * class; any other role is refused. Returns an error Response or null.
 */
async function requireStudentScope(env, session, studentId) {
  const id = parseInt(studentId, 10);
  if (!Number.isInteger(id) || id <= 0) return fail('Invalid student id.', 400);
  if (!session || (session.role !== 'Administrator' && session.role !== 'Teacher')) return fail('Forbidden.', 403);
  const s = await one(env.DB, 'SELECT grade, section FROM students WHERE id = ?', id);
  if (!s) return fail('Student not found.', 404);
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section
      || String(s.grade) !== String(session.grade) || String(s.section) !== String(session.section)) {
      return fail('Forbidden: class scope violation.', 403);
    }
  }
  return null;
}

export async function riskStudents(env, session, { url }) {
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  // GET is read-only (Phase 5): evaluation persistence happens via the
  // explicit POST ensure endpoint (frontend calls it once on page init).
  const level = url.searchParams.get('risk_level') || '';
  const w = ["LOWER(s.status) = 'active'", "c.risk_level IN ('LOW','MODERATE','HIGH')"]; const bnd = [];
  if (level) { w.push("c.risk_level = ?"); bnd.push(level); }
  if (scope.grade) { w.push('s.grade = ?'); bnd.push(scope.grade); }
  if (scope.section) { w.push('s.section = ?'); bnd.push(scope.section); }
  const ws = `WHERE ${w.join(' AND ')}`;
  const rows = await all(env.DB,
    `SELECT c.id AS cache_id, s.id AS student_id, s.student_id AS student_code,
            s.first_name, s.last_name, s.grade, s.section,
            c.risk_level AS risk_level,
            c.trigger_type, c.trigger_value, c.trigger_reasons,
            c.attendance_pct, c.consecutive_absences, c.consecutive_lates, c.total_absences,
            c.requires_intervention, c.evaluated_at
       FROM students s JOIN student_risk_cache c ON c.student_id = s.id
       ${ws}
       ORDER BY CASE c.risk_level WHEN 'HIGH' THEN 0 WHEN 'MODERATE' THEN 1 ELSE 2 END, s.last_name
       LIMIT 1000`, ...bnd);
  return ok({ students: rows, total: rows.length });
}

export async function riskStudentGet(env, session, { params }) {
  const id = parseInt(params.id, 10);
  const denied = await requireStudentScope(env, session, id);
  if (denied) return denied;
  const settings = await riskSettings(env.DB);
  // Read-only compute (Phase 5): GET must not persist cache/alerts.
  // evaluateStudentRisk() (with upsert+alert sync) runs via recalculate/ensure POSTs.
  let result;
  {
    const { evaluationNoAttendance } = await import('../risk.js');
    const lookback = parseInt(settings.risk_evaluation_lookback_days ?? 30, 10) || 30;
    const m = await computeMetrics(env.DB, id, lookback);
    result = !m || m.no_attendance
      ? evaluationNoAttendance(id)
      : classifyMetrics(id, settings, m.attendance_pct, m.consecutive_absences, m.consecutive_lates, m.total_absences);
  }
  const alerts = await all(env.DB, "SELECT id, risk_level, alert_type, message, trigger_reason, status, created_at FROM risk_alerts WHERE student_id = ? AND status = 'active' ORDER BY created_at DESC", id);
  const interventions = await all(env.DB, 'SELECT * FROM risk_interventions WHERE student_id = ? ORDER BY created_at DESC LIMIT 20', id);
  return ok({ ...result, alerts, interventions });
}

export async function riskRecalculate(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (b?.student_id) {
    const settings = await riskSettings(env.DB);
    return ok(await evaluateStudentRisk(env.DB, b.student_id, settings));
  }
  return fail('student_id is required.');
}

export async function runRiskRecalculateAll(env, { grade = null, section = null } = {}) {
  const settings = await riskSettings(env.DB);
  const lookback = parseInt(settings.risk_evaluation_lookback_days ?? 30, 10) || 30;
  const w = ["LOWER(status) = 'active'"]; const bnd = [];
  if (grade) { w.push('grade = ?'); bnd.push(grade); }
  if (section) { w.push('section = ?'); bnd.push(section); }

  // 1) Students + their enrollment date (one query).
  const students = await all(env.DB, `SELECT id, date(created_at) AS enrolled FROM students WHERE ${w.join(' AND ')}`, ...bnd);
  if (!students.length) return ok({ evaluated: 0, high: 0, moderate: 0, low: 0 });

  // 2) School calendar once (replaces per-date isSchoolDay queries).
  const calMap = await loadSchoolCalendar(env.DB);
  const isSchoolDay = makeSchoolDayFn(calMap);
  const today = manilaToday();

  // 3) Earliest attendance date per student -> effective enrollment = min(created_at, min_att).
  const minAtt = await all(env.DB, 'SELECT student_id, MIN(attendance_date) AS d FROM attendance GROUP BY student_id');
  const minAttMap = new Map(minAtt.map((r) => [r.student_id, r.d]));
  for (const s of students) {
    const ma = minAttMap.get(s.id);
    s.enrolled = (ma && (!s.enrolled || ma < s.enrolled)) ? ma : s.enrolled;
  }

  // 4) Load window: the date `lookback` school-days before today (bounded).
  let loadFrom = today;
  { let d = addDays(today, -1), checked = 0, guard = 0;
    while (checked < lookback && guard++ < 800) { if (isSchoolDay(d)) checked++; if (checked >= lookback) { loadFrom = d; break; } d = addDays(d, -1); loadFrom = d; } }

  // 5) All attendance rows in the window for these students (one query), grouped by student.
  const attRows = await all(env.DB,
    'SELECT student_id, attendance_date, session, status, scanner_source, remarks, time_in, time_out FROM attendance WHERE attendance_date >= ? AND attendance_date <= ?',
    loadFrom, today);
  // Read the reversible exclusion flag directly (riskSettings() is a 'risk_%'
  // subset and must not silently force it).
  const exclusionFlag = await one(env.DB, "SELECT setting_value FROM settings WHERE setting_key='reports_exclude_unverified_automarks'");
  const keepRiskBatch = String(exclusionFlag?.setting_value ?? '1') !== '0';
  const byStudent = new Map();
  for (const r of attRows) {
    if (keepRiskBatch && isUnverifiedAutoMark(r)) continue;
    let m = byStudent.get(r.student_id);
    if (!m) { m = {}; byStudent.set(r.student_id, m); }
    (m[r.attendance_date] ||= {})[r.session] = r.status;
  }

  // 6) Classify every student in memory (identical semantics to the single path).
  let high = 0, moderate = 0, low = 0, insufficient = 0;
  const results = [];
  for (const s of students) {
    const r = evaluateFromData(s.id, s.enrolled, today, lookback, byStudent.get(s.id) || {}, isSchoolDay, settings);
    results.push(r);
    if (r.risk_level === 'HIGH') high++;
    else if (r.risk_level === 'MODERATE') moderate++;
    else if (r.risk_level === 'LOW') low++;
    else insufficient++;
  }

  // 7) Persist cache + alerts in ONE transactional batch (no per-student round-trips).
  await bulkPersistRisk(env.DB, results);
  // Persist the attendance version we just evaluated against, so callers can
  // skip redundant recalculations until attendance changes again.
  try {
    const { attendanceVersion } = await import('../cache.js');
    const ver = await attendanceVersion(env);
    await env.DB.prepare(
      `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES ('risk_last_attendance_version', ?, 'risk')
       ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP`
    ).bind(String(ver)).run();
  } catch (e) { console.log('[risk] version store failed:', e?.message || e); }
  return { evaluated: students.length, high, moderate, low, insufficient, total_active_students: students.length };
}

export async function riskRecalculateAll(env, session, { url }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const grade = url?.searchParams?.get('grade') || null;
  const section = url?.searchParams?.get('section') || null;
  const data = await runRiskRecalculateAll(env, { grade, section });
  return ok(data);
}

export async function riskAlerts(env, session, { url }) {
  const status = url.searchParams.get('status') || 'active';
  const w = ['a.status = ?']; const bnd = [status];
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section) return fail('Forbidden: missing teacher class assignment.', 403);
    w.push('s.grade = ?', 's.section = ?'); bnd.push(session.grade, session.section);
  } else if (session.role !== 'Administrator') return fail('Forbidden.', 403);
  const rows = await all(env.DB,
    `SELECT a.*, s.student_id AS student_code, s.first_name, s.last_name, s.grade, s.section
       FROM risk_alerts a JOIN students s ON s.id = a.student_id
      WHERE ${w.join(' AND ')} ORDER BY a.created_at DESC LIMIT 500`, ...bnd);
  return ok({ alerts: rows, total: rows.length });
}

export async function riskAlertAcknowledge(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  await run(env.DB, "UPDATE risk_alerts SET status='acknowledged', acknowledged_at=CURRENT_TIMESTAMP, assigned_to=? WHERE id=?", session.uid, params.id);
  return ok({ acknowledged: true });
}

export async function riskAlertResolve(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  await run(env.DB, "UPDATE risk_alerts SET status='resolved', resolved_at=CURRENT_TIMESTAMP, resolution_notes=? WHERE id=?", b?.resolution_notes ?? null, params.id);
  return ok({ resolved: true });
}

export async function riskInterventionsList(env, session, { url }) {
  const status = url.searchParams.get('status') || '';
  const w = []; const bnd = [];
  if (status) { w.push('i.status = ?'); bnd.push(status); }
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section) return fail('Forbidden: missing teacher class assignment.', 403);
    w.push('s.grade = ?', 's.section = ?'); bnd.push(session.grade, session.section);
  } else if (session.role !== 'Administrator') return fail('Forbidden.', 403);
  const ws = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const rows = await all(env.DB,
    `SELECT i.*, s.student_id AS student_code, s.first_name, s.last_name FROM risk_interventions i
       JOIN students s ON s.id = i.student_id ${ws} ORDER BY i.created_at DESC LIMIT 500`, ...bnd);
  return ok({ interventions: rows, total: rows.length });
}

export async function riskInterventionCreate(env, session, { request }) {
  const b = await readJson(request);
  if (!b?.student_id || !b?.reason) return fail('student_id and reason are required.');
  const denied = await requireStudentScope(env, session, b.student_id);
  if (denied) return denied;
  const level = ['LOW', 'MODERATE', 'HIGH'].includes(b.risk_level) ? b.risk_level : 'MODERATE';
  const res = await run(env.DB,
    `INSERT INTO risk_interventions (student_id, alert_id, risk_level, reason, assigned_to, status, intervention_notes)
     VALUES (?,?,?,?,?, 'open', ?)`,
    b.student_id, b.alert_id ?? null, level, String(b.reason).trim(), b.assigned_to ?? session.uid, b.intervention_notes ?? null);
  return json({ success: true, data: await one(env.DB, 'SELECT * FROM risk_interventions WHERE id = ?', res.meta.last_row_id) }, 201);
}

export async function riskInterventionUpdate(env, session, { params, request }) {
  const b = await readJson(request);
  const i = await one(env.DB, 'SELECT * FROM risk_interventions WHERE id = ?', params.id);
  if (!i) return fail('Intervention not found.', 404);
  const denied = await requireStudentScope(env, session, i.student_id);
  if (denied) return denied;
  const status = ['open', 'in_progress', 'resolved'].includes(b?.status) ? b.status : i.status;
  await run(env.DB,
    `UPDATE risk_interventions SET status=?, intervention_notes=?, resolution_notes=?, assigned_to=?,
        resolved_at = CASE WHEN ? = 'resolved' THEN CURRENT_TIMESTAMP ELSE resolved_at END WHERE id=?`,
    status, b?.intervention_notes ?? i.intervention_notes, b?.resolution_notes ?? i.resolution_notes,
    b?.assigned_to ?? i.assigned_to, status, params.id);
  return ok(await one(env.DB, 'SELECT * FROM risk_interventions WHERE id = ?', params.id));
}

async function riskCacheStale(env, grade, section) {
  const w = ["LOWER(status) = 'active'"]; const bnd = [];
  if (grade) { w.push('grade = ?'); bnd.push(grade); }
  if (section) { w.push('section = ?'); bnd.push(section); }
  const active = await one(env.DB, `SELECT COUNT(*) AS c FROM students WHERE ${w.join(' AND ')}`, ...bnd);
  const cw = ["LOWER(s.status) = 'active'"];
  const cbnd = [];
  if (grade) { cw.push('s.grade = ?'); cbnd.push(grade); }
  if (section) { cw.push('s.section = ?'); cbnd.push(section); }
  const cached = await one(env.DB,
    `SELECT COUNT(*) AS c FROM student_risk_cache c JOIN students s ON s.id = c.student_id WHERE ${cw.join(' AND ')}`, ...cbnd);
  if ((active?.c ?? 0) !== (cached?.c ?? 0)) return true;
  try {
    const { attendanceVersion } = await import('../cache.js');
    const cur = await attendanceVersion(env);
    const row = await one(env.DB, "SELECT setting_value FROM settings WHERE setting_key = 'risk_last_attendance_version'");
    const last = row?.setting_value ?? null;
    if (last == null || String(last) !== String(cur)) return true;
  } catch { /* best-effort */ }
  return false;
}

async function ensureRiskEvaluations(env, grade, section) {
  try {
    if (await riskCacheStale(env, grade, section)) {
      await runRiskRecalculateAll(env, { grade, section });
    }
  } catch (e) {
    console.error('[risk auto-eval]', e?.message || e);
  }
}

/** POST-only: persist missing/stale risk evaluations for the caller's scope. */
export async function riskEnsureEvaluations(env, session) {
  const grade = session?.role === 'Teacher' ? (session.grade || null) : null;
  const section = session?.role === 'Teacher' ? (session.section || null) : null;
  await ensureRiskEvaluations(env, grade, section);
  return ok({ ensured: true });
}

export async function riskSummary(env, session) {
  // Read-only GET (Phase 5): evaluations are persisted via the explicit
  // POST ensure endpoint; this handler only aggregates the cache.
  const grade = session?.role === 'Teacher' ? (session.grade || null) : null;
  const section = session?.role === 'Teacher' ? (session.section || null) : null;

  const where = ["LOWER(s.status) = 'active'"];
  const bnd = [];
  if (grade) { where.push('s.grade = ?'); bnd.push(grade); }
  if (section) { where.push('s.section = ?'); bnd.push(section); }
  const ws = where.join(' AND ');

  const rows = await all(env.DB,
    `SELECT src.risk_level, COUNT(src.student_id) AS c
       FROM students s LEFT JOIN student_risk_cache src ON src.student_id = s.id
      WHERE ${ws}
      GROUP BY src.risk_level`, ...bnd);
  const by = { LOW: 0, MODERATE: 0, HIGH: 0 };
  let notEvaluated = 0;
  for (const r of rows) {
    if (r.risk_level === 'INSUFFICIENT_DATA') notEvaluated += (r.c || 0);
    else if (r.risk_level && by[r.risk_level] !== undefined) by[r.risk_level] = r.c;
  }
  const total = await one(env.DB, `SELECT COUNT(*) c FROM students s WHERE ${ws}`, ...bnd);
  const evaluated = (by.LOW || 0) + (by.MODERATE || 0) + (by.HIGH || 0);
  // Mathematical consistency: total = evaluated + not_evaluated.
  if (total?.c != null) notEvaluated = Math.max(0, (total.c || 0) - evaluated);
  const avg = await one(env.DB,
    `SELECT ROUND(AVG(src.attendance_pct), 2) AS a FROM students s LEFT JOIN student_risk_cache src ON src.student_id = s.id WHERE ${ws}`, ...bnd);
  const interventions = await one(env.DB, "SELECT COUNT(*) c FROM risk_interventions WHERE status <> 'resolved'");
  const alerts = await one(env.DB, "SELECT COUNT(*) c FROM risk_alerts WHERE status = 'active'");
  const cached = await one(env.DB, 'SELECT COUNT(*) c, MAX(evaluated_at) last FROM student_risk_cache');
  return ok({
    by_level: by,
    total_students: total?.c ?? 0,
    evaluated_students: evaluated,
    not_evaluated_students: notEvaluated,
    open_interventions: interventions?.c ?? 0,
    active_alerts: alerts?.c ?? 0,
    avg_attendance_pct: avg?.a ?? null,
    cached_students: cached?.c ?? 0,
    last_evaluated: cached?.last ?? null,
  });
}

/** Aggregate analytics: by level, by class, and the top at-risk students. */
export async function riskAnalytics(env, session, { url }) {
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const w = []; const bnd = [];
  if (scope.grade) { w.push('s.grade = ?'); bnd.push(scope.grade); }
  if (scope.section) { w.push('s.section = ?'); bnd.push(scope.section); }
  const ws = w.length ? `WHERE ${w.join(' AND ')}` : '';

  const byLevel = await all(env.DB,
    `SELECT c.risk_level, COUNT(*) c FROM student_risk_cache c JOIN students s ON s.id = c.student_id
       ${ws ? ws + ' AND' : 'WHERE'} c.risk_level IN ('LOW','MODERATE','HIGH')
      GROUP BY c.risk_level`, ...bnd);
  const byClass = await all(env.DB,
    `SELECT s.grade, s.section, c.risk_level, COUNT(*) n FROM student_risk_cache c JOIN students s ON s.id = c.student_id
     ${ws ? ws + ' AND' : 'WHERE'} c.risk_level IN ('LOW','MODERATE','HIGH')
     GROUP BY s.grade, s.section, c.risk_level ORDER BY CAST(s.grade AS INTEGER), s.section`, ...bnd);
  const top = await all(env.DB,
    `SELECT c.risk_level, c.attendance_pct, c.consecutive_absences, c.total_absences, c.trigger_type, c.requires_intervention,
            s.id AS student_id, s.student_id AS student_code, s.first_name, s.last_name, s.grade, s.section
       FROM student_risk_cache c JOIN students s ON s.id = c.student_id
      ${ws ? ws + ' AND' : 'WHERE'} c.risk_level IN ('MODERATE','HIGH')
      ORDER BY CASE c.risk_level WHEN 'HIGH' THEN 0 ELSE 1 END, c.consecutive_absences DESC, c.attendance_pct ASC LIMIT 50`, ...bnd);
  const interventionCount = await one(env.DB, "SELECT COUNT(*) c FROM student_risk_cache WHERE requires_intervention = 1");
  return ok({ by_level: byLevel, by_class: byClass, top_at_risk: top, requiring_intervention: interventionCount?.c ?? 0 });
}

export async function riskConfig(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  return ok(await riskSettings(env.DB));
}

export async function riskConfigSave(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b || typeof b !== 'object') return fail('Invalid payload.');
  const allowed = new Set(Object.keys(riskDefaults()));
  const stmts = [];
  for (const [k, v] of Object.entries(b)) {
    if (!allowed.has(k)) continue;
    stmts.push(env.DB.prepare(
      `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES (?,?, 'risk')
       ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP`
    ).bind(k, String(v)));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return ok({ saved: stmts.length });
}
