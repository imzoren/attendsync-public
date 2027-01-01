/**
 * Academic domain handlers: students, guardians, users, settings, calendar.
 * Behaviour ported from student_api.php, register_student.php, user_api.php,
 * settings_api.php and the school_calendar logic.
 */
import bcrypt from 'bcryptjs';
import { bumpAttendanceVersion, bumpAutomationVersions, isAutomationConfigKey } from '../cache.js';
import {
  all, one, run, ok, fail, json, scopedClass, requireAdmin, randomToken,
  validateStudentInput, validateNameFormat, validateSchoolIdFormat, isValidPhone,
  normalizePhoneNumber, normalizeEnrollmentType, convertBirthdate, settingsMap,
  manilaToday, isValidDate, invalidateSettingsCache, revokeAllUserSessions,
} from '../core.js';
import { makeCalCache, invalidateSchoolCalendarCache, calendarAuthorization } from '../attendance.js';
import { markCalendarUnverified } from '../calendar-control.js';
import {
  TEMPLATES, TEMPLATE_CATALOG, SUPPORTED_PLACEHOLDERS, TEMPLATE_MAX_LENGTH,
  validateTemplate, isTemplateSetting,
} from '../templates.js';
import { resolveStudentGuardian, resolveStudentGuardiansBulk, attachGuardianForNewStudent, ensureGuardianRegistrationToken, resolveGuardianRegistrationToken, completeGuardianRegistration, revokeGuardianRegistrationTokens } from '../guardian.js';

export async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

// =====================================================================
// students
// =====================================================================
const STUDENT_FIELDS = ['student_id', 'school_id', 'first_name', 'middle_name', 'last_name', 'gender', 'other_gender',
  'birthdate', 'grade', 'section', 'address', 'father_name', 'mother_name', 'guardian_name', 'guardian_relationship',
  'guardian_contact', 'remarks', 'notes', 'status', 'enrollment_type'];

function displayName(u) {
  if (!u) return '';
  let d = u.last_name || '';
  if (u.first_name) d += (d ? ', ' : '') + u.first_name;
  if (u.middle_name) d += ' ' + String(u.middle_name).slice(0, 1) + '.';
  if (u.suffix) d += ' ' + u.suffix;
  return d.trim();
}

export async function studentsList(env, session, { url }) {
  // Guards scan QR credentials; they must not enumerate the student registry.
  if (session.role === 'Guard') return fail('Forbidden: Guard accounts cannot access the student registry.', 403);
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const search = (url.searchParams.get('search') || '').trim();
  const status = (url.searchParams.get('status') || '').trim();
  const grade = url.searchParams.get('grade') || scope.grade;
  const section = url.searchParams.get('section') || scope.section;
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 1000);
  const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);

  const where = [];
  const binds = [];
  if (grade) { where.push('grade = ?'); binds.push(grade); }
  if (section) { where.push('section = ?'); binds.push(section); }
  if (status) { where.push('status = ?'); binds.push(status); }
  if (search) {
    const term = search.replace(/\s+/g, ' ').trim();
    const like = '%' + term.replace(/[%_\\]/g, function (c) { return '\\' + c; }) + '%';
    const firstLast = "LOWER(TRIM(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')))";
    const firstMiddleLast = "LOWER(TRIM(COALESCE(first_name,'') || ' ' || COALESCE(middle_name,'') || ' ' || COALESCE(last_name,'')))";
    const E = "ESCAPE '\\'";
    where.push('(LOWER(student_id) LIKE LOWER(?) ' + E + ' OR LOWER(school_id) LIKE LOWER(?) ' + E + ' OR LOWER(first_name) LIKE LOWER(?) ' + E + ' OR LOWER(COALESCE(middle_name,\'\')) LIKE LOWER(?) ' + E + ' OR LOWER(last_name) LIKE LOWER(?) ' + E + ' OR ' + firstLast + ' LIKE LOWER(?) ' + E + ' OR ' + firstMiddleLast + ' LIKE LOWER(?) ' + E + ')');
    binds.push(like, like, like, like, like, like, like);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = await one(env.DB, `SELECT COUNT(*) AS c FROM students ${w}`, ...binds);
  const rows = await all(env.DB,
    `SELECT id, student_id, school_id, first_name, middle_name, last_name, gender, grade, section,
            guardian_name, guardian_contact, telegram_status, qr_code, status, enrollment_type, photo, created_at
       FROM students ${w} ORDER BY id ASC LIMIT ? OFFSET ?`, ...binds, limit, offset);
  const guardianMap = await resolveStudentGuardiansBulk(env, rows);
  const students = rows.map((s) => {
    const resolution = guardianMap.get(s.id) || { match: null, guardian: null, all: [] };
    const g = resolution.guardian || null;
    const guardianId = g ? (g.guardian_id ?? g.id) : null;
    const gLinked = !!(g && (g.telegram_status === 'Linked' || (g.telegram_chat_id && String(g.telegram_chat_id).trim() !== '')));
    // Expose guardian linkage for the Messages UI while preserving legacy student fields.
    const telegram_status = gLinked ? 'Linked' : (g?.telegram_status || s.telegram_status || null);
    const telegram_chat_id = gLinked ? String(g.telegram_chat_id) : (s.telegram_chat_id || null);
    return {
      ...s,
      telegram_status,
      telegram_chat_id,
      guardian_id: guardianId,
      guardian_name: g?.full_name || s.guardian_name || null,
      guardian_full_name: g?.full_name || null,
      guardian_phone_number: g?.phone_number || null,
      guardian_telegram_status: g?.telegram_status || null,
      guardian_linked: gLinked,
      guardian_match: resolution.match,
      guardian_ambiguous: resolution.match === 'ambiguous',
      guardian_qr_exists: !!g,
      guardian_qr_type: resolution.match === 'ambiguous' ? 'ambiguous' : (g ? 'guardian' : 'registration'),
      guardian_qr_available: resolution.match !== 'ambiguous',
    };
  });
  return ok({ students, total: total?.c ?? rows.length });
}

export async function studentGet(env, session, { params }) {
  if (session.role === 'Guard') return fail('Forbidden: Guard accounts cannot access student records.', 403);
  const row = await one(env.DB, 'SELECT * FROM students WHERE id = ?', params.id);
  if (!row) return fail('Student not found.', 404);
  if (session.role === 'Teacher' && (row.grade !== session.grade || row.section !== session.section)) return fail('Forbidden: class scope violation.', 403);
  const guardians = await all(env.DB,
    `SELECT g.id, g.full_name, g.phone_number, g.telegram_status, g.telegram_chat_id, sg.relationship, sg.is_primary
       FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = ?`, row.id);
  // Guardian-level QR identity, resolved independently of student_guardians so
  // unlinked (or merely phone+name-matched) guardians still render a QR.
  const resolution = await resolveStudentGuardian(env, row);
  const g = resolution.guardian || null;
  const gLinked = !!(g && (g.telegram_status === 'Linked' || (g.telegram_chat_id && String(g.telegram_chat_id).trim() !== '')));
  const guardianExtra = Math.max(0, (resolution.all || []).length - 1);
  return ok({
    ...row, guardians,
    telegram_status: gLinked ? 'Linked' : (g?.telegram_status || row.telegram_status || null),
    telegram_chat_id: gLinked ? String(g.telegram_chat_id) : (row.telegram_chat_id || null),
    guardian_id: g ? (g.guardian_id ?? g.id) : null,
    guardian_name: g?.full_name || row.guardian_name || null,
    guardian_full_name: g?.full_name || null,
    guardian_phone_number: g?.phone_number || null,
    guardian_telegram_status: g?.telegram_status || null,
    guardian_linked: gLinked,
    guardian_match: resolution.match,
    guardian_ambiguous: resolution.match === 'ambiguous',
    guardian_match_candidates: resolution.match === 'ambiguous' ? (resolution.all || []).map((x) => x.id) : undefined,
    guardian_extra_count: guardianExtra,
    guardian_qr_exists: !!g,
    // The Guardian QR endpoint always renders something printable unless the
    // match is ambiguous: a guardian QR when one resolves, otherwise a
    // per-student registration QR.
    guardian_qr_type: resolution.match === 'ambiguous' ? 'ambiguous' : (g ? 'guardian' : 'registration'),
    guardian_qr_available: resolution.match !== 'ambiguous',
  });
}

export async function studentScopeOptions(env, session, { url }) {
  if (session.role === 'Guard') return fail('Forbidden: Guard accounts cannot access the student registry.', 403);
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const grades = await all(env.DB, `SELECT DISTINCT grade FROM students WHERE grade IS NOT NULL AND grade <> '' ORDER BY CAST(grade AS INTEGER)`);
  const sections = await all(env.DB,
    scope.grade ? `SELECT DISTINCT section FROM students WHERE grade = ? AND section IS NOT NULL AND section <> '' ORDER BY section`
      : `SELECT DISTINCT grade, section FROM students WHERE section IS NOT NULL AND section <> '' ORDER BY CAST(grade AS INTEGER), section`,
    ...(scope.grade ? [scope.grade] : []));
  return ok({ grades: grades.map((g) => g.grade), sections });
}

export async function studentNextId(env) {
  const cfg = await settingsMap(env.DB);
  const year = (cfg.school_year || '').slice(0, 4) || String(new Date().getUTCFullYear());
  return ok({ student_id: await peekStudentId(env.DB, year) });
}

// =====================================================================
// Student ID allocation (DB-atomic counter)
// =====================================================================
// IDs are STU-<year>-NNNNNN with qr_code QR-<year>-NNNNNN. The old
// SELECT MAX(...) -> INSERT sequence raced: two concurrent creates read the
// same MAX and both picked the same number; the loser's INSERT failed on
// UNIQUE(student_id/qr_code) and surfaced as a 500. Allocation now claims
// numbers from student_id_counters with ONE atomic UPSERT ... RETURNING
// statement (D1 serializes writes — same pattern as automation-lock.js), so
// concurrent creates can never receive the same number. The MAX() floor in
// the statement self-heals the counter if rows were inserted bypassing the
// allocator (imports/manual SQL). Peek stays read-only and non-consuming so
// the registration form preview keeps its exact sequential semantics.
let _counterTables = new WeakMap();
function counterTable(db) {
  let p = _counterTables.get(db);
  if (!p) {
    p = db.prepare(
      'CREATE TABLE IF NOT EXISTS student_id_counters (counter_key TEXT PRIMARY KEY, value INTEGER NOT NULL)'
    ).run().catch((e) => { _counterTables.delete(db); throw e; });
    _counterTables.set(db, p);
  }
  return p;
}

export function formatStudentId(year, n) {
  return `STU-${year}-${String(n).padStart(6, '0')}`;
}

/** Next insertable ID WITHOUT consuming a number (form preview). */
export async function peekStudentId(db, year) {
  const row = await one(db, `SELECT max(CAST(substr(student_id, -6) AS INTEGER)) AS m FROM students WHERE student_id LIKE ?`, `STU-${year}-%`);
  let n = (row?.m || 0) + 1;
  for (let i = 0; i < 1000; i++) {
    const candidate = formatStudentId(year, n);
    if (!(await one(db, 'SELECT id FROM students WHERE student_id = ?', candidate))) return candidate;
    n++;
  }
  return formatStudentId(year, n);
}

/**
 * Atomically reserve `count` consecutive numbers for `year`; returns the
 * first reserved number. Single-statement claim: concurrent callers are
 * serialized by D1 and can never receive overlapping ranges.
 */
export async function allocateStudentIdBlock(db, year, count) {
  await counterTable(db);
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const row = await one(db,
    `INSERT INTO student_id_counters (counter_key, value)
     VALUES (?, (SELECT COALESCE(MAX(CAST(substr(student_id, -6) AS INTEGER)), 0) FROM students WHERE student_id LIKE ?) + ?)
     ON CONFLICT(counter_key) DO UPDATE SET value = MAX(value, (SELECT COALESCE(MAX(CAST(substr(student_id, -6) AS INTEGER)), 0) FROM students WHERE student_id LIKE ?)) + ?
     RETURNING value`,
    `student-seq:${year}`, `STU-${year}-%`, n, `STU-${year}-%`, n);
  return row.value - n + 1;
}

/** Atomically claim the next student ID for `year`. */
export async function allocateStudentId(db, year) {
  return formatStudentId(year, await allocateStudentIdBlock(db, year, 1));
}

export async function studentCreate(env, session, { request }) {
  const b = await readJson(request);
  if (!b) return fail('Invalid JSON body.');
  if (session.role === 'Teacher') return fail('Forbidden: teachers submit registration requests through approvals.', 403);
  const denied = requireAdmin(session); if (denied) return denied;
  const errs = validateStudentInput(b);
  if (errs.length) return json({ success: false, message: errs[0], errors: errs }, 422);
  const schoolId = String(b.school_id).trim();
  if (await one(env.DB, 'SELECT id FROM students WHERE school_id = ?', schoolId)) return fail('Duplicate School ID.', 409);
  const cfg = await settingsMap(env.DB);
  const year = (cfg.school_year || '').slice(0, 4) || String(new Date().getUTCFullYear());
  const birthdate = convertBirthdate(b.birthdate);
  // Allocation is atomic at the DB (see allocateStudentIdBlock). The bounded
  // retry only covers a writer that bypasses the allocator between the claim
  // and this INSERT; a school_id race (TOCTOU on the precheck above) is a 409.
  let res = null;
  for (let attempt = 0; attempt < 3 && !res; attempt++) {
    const studentId = await allocateStudentId(env.DB, year);
    const qrCode = `QR-${studentId.replace(/^STU-/, '')}`;
    try {
      res = await run(env.DB,
        `INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, other_gender, birthdate,
            grade, section, address, father_name, mother_name, guardian_name, guardian_relationship, guardian_contact,
            qr_code, status, enrollment_type, remarks, notes, photo)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'Active', ?,?,?,?)`,
        studentId, schoolId, String(b.first_name).trim(), String(b.middle_name || '').trim() || null, String(b.last_name).trim(),
        String(b.gender), String(b.other_gender || '') || null, birthdate, String(b.grade), String(b.section),
        String(b.address || '') || null, String(b.father_name || '') || null, String(b.mother_name || '') || null,
        String(b.guardian_name).trim(), String(b.guardian_relationship || 'Guardian').trim(), String(b.guardian_contact).trim(),
        qrCode, normalizeEnrollmentType(b.enrollment_type), String(b.remarks || '') || null, String(b.notes || '') || null,
        (b.photo != null && String(b.photo).trim() !== '' ? String(b.photo).trim() : null) || (b.existing_photo != null && String(b.existing_photo).trim() !== '' ? String(b.existing_photo).trim() : null));
    } catch (e) {
      const msg = String(e?.message || e);
      if (/UNIQUE constraint failed: students\.school_id/i.test(msg)) return fail('Duplicate School ID.', 409);
      if (/UNIQUE constraint failed: students\.(student_id|qr_code)/i.test(msg)) continue;
      throw e;
    }
  }
  if (!res) return fail('Could not allocate a unique Student ID. Please retry.', 409);
  const studentDbId = res.meta.last_row_id;
  // PHP-registration parity: resolve/create the guardian row from the form's
  // guardian details and link it. Best-effort - the student is already
  // persisted; a failure here is logged and surfaced, never silently ignored.
  let guardian = null;
  try {
    guardian = await attachGuardianForNewStudent(env, studentDbId, b);
  } catch (e) {
    console.error('[studentCreate] guardian resolution failed:', e?.message);
  }
  try { await bumpAttendanceVersion(env); } catch { /* best-effort: dashboard total (Active students) cache invalidation */ }
  await bumpAutomationVersions(env, { roster: true });
  const created = await one(env.DB, 'SELECT * FROM students WHERE id = ?', studentDbId);
  return json({ success: true, data: { ...created, guardian_id: guardian?.id ?? null } }, 201);
}

export async function studentUpdate(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const existing = await one(env.DB, 'SELECT * FROM students WHERE id = ?', params.id);
  if (!existing) return fail('Student not found.', 404);
  const b = await readJson(request);
  if (!b) return fail('Invalid JSON body.');
  const merged = { ...existing, ...b };
  const errs = validateStudentInput(merged);
  if (errs.length) return json({ success: false, message: errs[0], errors: errs }, 422);
  if (b.school_id && String(b.school_id).trim() !== existing.school_id
    && await one(env.DB, 'SELECT id FROM students WHERE school_id = ? AND id <> ?', String(b.school_id).trim(), params.id)) {
    return fail('Duplicate School ID.', 409);
  }
  const v = (k) => (b[k] !== undefined ? (String(b[k]).trim() || null) : existing[k]);
  await run(env.DB,
    `UPDATE students SET first_name=?, middle_name=?, last_name=?, gender=?, other_gender=?, birthdate=?, grade=?, section=?,
        address=?, father_name=?, mother_name=?, guardian_name=?, guardian_relationship=?, guardian_contact=?, school_id=?,
        status=?, enrollment_type=?, remarks=?, notes=? WHERE id=?`,
    v('first_name'), v('middle_name'), v('last_name'), v('gender'), v('other_gender'), v('birthdate'), v('grade'), v('section'),
    v('address'), v('father_name'), v('mother_name'), v('guardian_name'), v('guardian_relationship'), v('guardian_contact'),
    v('school_id'), v('status') || 'Active', v('enrollment_type') || 'new', v('remarks'), v('notes'), params.id);
  // Conservative: if no guardian relationship exists yet, establish one from enrollment fields.
  // Do NOT replace existing links or overwrite guardian records unintentionally.
  try {
    const hasLink = await one(env.DB, 'SELECT 1 ok FROM student_guardians WHERE student_id=? LIMIT 1', params.id);
    if (!hasLink) await attachGuardianForNewStudent(env, Number(params.id), merged);
  } catch (e) { console.error('[studentUpdate] guardian link:', e?.message); }
  try { await bumpAttendanceVersion(env); } catch { /* best-effort */ }
  // Status/grade edits can change sweep eligibility — re-open today's sweeps.
  await bumpAutomationVersions(env, { roster: true });
  return ok(await one(env.DB, 'SELECT * FROM students WHERE id = ?', params.id));
}

export async function studentDelete(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  if (!(await one(env.DB, 'SELECT id FROM students WHERE id = ?', params.id))) return fail('Student not found.', 404);
  await run(env.DB, 'DELETE FROM students WHERE id = ?', params.id);
  // Invalidate versioned dashboard caches so Total Students (and related
  // attendance aggregates) reflect the deleted student immediately.
  try { await bumpAttendanceVersion(env); } catch { /* best-effort: versioned cache key falls back to TTL */ }
  // Roster changed after today's sweep(s): re-open them for the new roster.
  await bumpAutomationVersions(env, { roster: true });
  return ok({ deleted: true, id: Number(params.id) });
}

export async function studentStats(env, session, { url }) {
  if (session.role === 'Guard') return fail('Forbidden: Guard accounts cannot access the student registry.', 403);
  const scope = scopedClass(session, url);
  if (scope.error) return scope.error;
  const w = []; const b = [];
  if (scope.grade) { w.push('grade = ?'); b.push(scope.grade); }
  if (scope.section) { w.push('section = ?'); b.push(scope.section); }
  const ws = w.length ? `WHERE ${w.join(' AND ')}` : '';
  const total = await one(env.DB, `SELECT COUNT(*) c FROM students ${ws}`, ...b);
  const byGender = await all(env.DB, `SELECT gender, COUNT(*) c FROM students ${ws} GROUP BY gender`, ...b);
  const byGrade = await all(env.DB, `SELECT grade, section, COUNT(*) c FROM students ${ws} GROUP BY grade, section ORDER BY CAST(grade AS INTEGER), section`, ...b);
  const linked = await one(env.DB, `SELECT COUNT(*) c FROM students ${ws ? ws + ' AND' : 'WHERE'} telegram_status = 'Linked'`, ...b);
  return ok({ total: total?.c ?? 0, linked: linked?.c ?? 0, by_gender: byGender, by_class: byGrade });
}

// =====================================================================
// guardians
// =====================================================================
export async function guardiansList(env, session, { url }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const search = (url.searchParams.get('search') || '').trim();
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '200', 10) || 200, 1000);
  const w = search ? 'WHERE full_name LIKE ? OR phone_number LIKE ?' : '';
  const b = search ? [`%${search}%`, `%${search}%`] : [];
  const rows = await all(env.DB,
    `SELECT id, full_name, phone_number, telegram_token, telegram_chat_id, telegram_status, linked_at,
            (SELECT COUNT(*) FROM student_guardians sg WHERE sg.guardian_id = guardians.id) AS student_links
       FROM guardians ${w} ORDER BY id DESC LIMIT ?`, ...b, limit);
  return ok({ guardians: rows, total: rows.length });
}

export async function guardianCreate(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b?.full_name) return fail('full_name is required.');
  if (b.phone_number && !isValidPhone(b.phone_number)) return fail('Invalid phone number.');
  const res = await run(env.DB,
    'INSERT INTO guardians (full_name, phone_number, telegram_token, telegram_status) VALUES (?,?,?,?)',
    String(b.full_name).trim(), b.phone_number ? normalizePhoneNumber(b.phone_number) : null, randomToken(16), 'Pending');
  return json({ success: true, data: await one(env.DB, 'SELECT * FROM guardians WHERE id = ?', res.meta.last_row_id) }, 201);
}

export async function guardianUpdate(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const g = await one(env.DB, 'SELECT * FROM guardians WHERE id = ?', params.id);
  if (!g) return fail('Guardian not found.', 404);
  const b = await readJson(request);
  if (!b) return fail('Invalid JSON body.');
  await run(env.DB, 'UPDATE guardians SET full_name = ?, phone_number = ? WHERE id = ?',
    b.full_name !== undefined ? String(b.full_name).trim() : g.full_name,
    b.phone_number !== undefined ? (b.phone_number ? normalizePhoneNumber(b.phone_number) : null) : g.phone_number,
    params.id);
  return ok(await one(env.DB, 'SELECT * FROM guardians WHERE id = ?', params.id));
}

export async function guardianDelete(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  await run(env.DB, 'DELETE FROM guardians WHERE id = ?', params.id);
  return ok({ deleted: true });
}

export async function studentGuardiansLink(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b?.guardian_id) return fail('guardian_id is required.');
  if (!(await one(env.DB, 'SELECT id FROM students WHERE id = ?', params.id))) return fail('Student not found.', 404);
  await run(env.DB,
    `INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
     VALUES (?,?,?,?,1) ON CONFLICT(student_id, guardian_id) DO UPDATE SET relationship=excluded.relationship, is_primary=excluded.is_primary, notifications_enabled=1`,
    params.id, b.guardian_id, String(b.relationship || 'Guardian').trim(), b.is_primary ? 1 : 0);
  return ok({ linked: true });
}

export async function studentGuardiansUnlink(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  await run(env.DB, 'DELETE FROM student_guardians WHERE student_id = ? AND guardian_id = ?', params.id, params.gid);
  return ok({ unlinked: true });
}

// =====================================================================
// guardian self-registration (public token flow + authenticated link tools)
// =====================================================================
function registrationError(error) {
  switch (error) {
    case 'expired':
    case 'used':
    case 'revoked':
      return fail('This registration link is no longer valid. Ask the school office for a new QR code.', 410, { code: 'REGISTRATION_LINK_INVALID' });
    case 'student_inactive':
      return fail('This student is not active. Please contact the school office.', 409, { code: 'STUDENT_INACTIVE' });
    default:
      return fail('This registration link is not valid.', 404, { code: 'REGISTRATION_LINK_INVALID' });
  }
}

/** Public: describe a registration token without exposing student PII beyond a name/ID. */
export async function guardianRegistrationInfo(env, _session, { params }) {
  const r = await resolveGuardianRegistrationToken(env, params.token);
  if (!r.ok) return registrationError(r.error);
  const t = r.token;
  // Prefill from enrollment/student record; guardian should not re-enter known data.
  // Never create/infer records here (read-only resolution).
  const student = await one(env.DB,
    'SELECT id, student_id, grade, section, guardian_name, guardian_contact, guardian_relationship FROM students WHERE id = ?',
    t.student_id);
  const resolution = student ? await resolveStudentGuardian(env, student) : { guardian: null, match: null };
  const g = resolution?.guardian || null;
  const guardianName = g?.full_name || student?.guardian_name || '';
  const guardianPhone = g?.phone_number || student?.guardian_contact || '';
  const guardianRelationship = student?.guardian_relationship || 'Guardian';
  const hasGuardianInfo = !!(String(guardianName).trim() && String(guardianPhone).trim());
  return ok({
    student_id: t.student_code || student?.student_id,
    student_name: [t.first_name, t.middle_name, t.last_name].filter(Boolean).join(' ') || ([student?.first_name, student?.middle_name, student?.last_name].filter(Boolean).join(' ')),
    grade: t.grade || student?.grade,
    section: t.section || student?.section,
    expires_at: t.expires_at,
    guardian_name: guardianName,
    guardian_phone: guardianPhone,
    guardian_relationship: guardianRelationship,
    guardian_prefilled: !!(g || hasGuardianInfo),
    guardian_record_exists: !!g,
  });
}

/** Public: finalize guardian self-registration for the token's student. */
export async function guardianRegistrationSubmit(env, _session, { params, request }) {
  const r = await resolveGuardianRegistrationToken(env, params.token);
  if (!r.ok) return registrationError(r.error);
  const b = await readJson(request);
  if (!b) return fail('Invalid JSON body.');
  if (!isValidPhone(b.phone_number)) return fail('Enter a valid phone number (e.g. 09171234567).', 422, { code: 'INVALID_PHONE' });
  const out = await completeGuardianRegistration(env, r.token, {
    full_name: b.full_name,
    phone: b.phone_number,
    relationship: b.relationship,
  });
  if (!out.ok) {
    const status = out.code === 'already_linked' ? 409 : out.code === 'used' ? 410 : 422;
    return json({ success: false, code: out.code, message: out.message }, status);
  }
  return ok({
    student_id: out.student_id,
    student_name: out.student_name,
    guardian_name: out.guardian_name,
    phone_number: out.phone_number,
    // Deep link so the guardian can immediately connect Telegram notifications.
    telegram_link: out.telegram_token ? `https://t.me/${(await settingsMap(env.DB)).telegram_bot_username || 'AttendSyncGuardianBot'}?start=${encodeURIComponent(out.telegram_token)}` : null,
  });
}

/** Authenticated: mint/reuse a per-student registration link (admin or scoped teacher). */
export async function studentGuardianRegistrationLink(env, session, { params, url }) {
  const student = await one(env.DB, 'SELECT id, student_id, grade, section, guardian_name, guardian_contact FROM students WHERE id = ?', params.id);
  if (!student) return fail('Student not found.', 404);
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section
      || String(student.grade) !== String(session.grade) || String(student.section) !== String(session.section)) {
      return fail('Forbidden: student is outside your assigned class.', 403);
    }
  } else if (session.role !== 'Administrator') {
    return fail('Forbidden: administrator access required.', 403);
  }
  const resolution = await resolveStudentGuardian(env, student);
  if (resolution.match === 'ambiguous') {
    return fail('Multiple guardian records match this student. Link the correct guardian first.', 409, { code: 'GUARDIAN_AMBIGUOUS' });
  }
  if (resolution.guardian) {
    return fail('This student already has a guardian record. The guardian QR is available instead.', 409, { code: 'GUARDIAN_ALREADY_LINKED' });
  }
  const t = await ensureGuardianRegistrationToken(env, student.id, session.uid);
  if (!t) return fail('Could not create a registration link.', 500);
  const origin = url.origin;
  return ok({
    url: `${origin}/guardian-register.html?t=${encodeURIComponent(t.token)}`,
    expires_at: t.expires_at,
    qr_path: `backend/serve_qr.php?f=guardian_${student.student_id}.png`,
  });
}

/** Authenticated admin: revoke active registration tokens for a student. */
export async function studentGuardianRegistrationRevoke(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  if (!(await one(env.DB, 'SELECT id FROM students WHERE id = ?', params.id))) return fail('Student not found.', 404);
  const revoked = await revokeGuardianRegistrationTokens(env, params.id);
  return ok({ revoked });
}

// =====================================================================
// users
// =====================================================================
export async function usersList(env, session, { url }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const role = url.searchParams.get('role') || '';
  const cols = 'id, username, first_name, middle_name, last_name, suffix, role, grade, section, last_login, last_seen_at, created_at';
  const sql = role
    ? `SELECT ${cols} FROM users WHERE role <> 'Administrator' AND role = ? ORDER BY last_name, first_name`
    : `SELECT ${cols} FROM users WHERE role <> 'Administrator' ORDER BY last_name, first_name`;
  const rows = role ? await all(env.DB, sql, role) : await all(env.DB, sql);
  const ONLINE_THRESHOLD_MS = 90 * 1000; // initially 90 seconds
  const now = Date.now();
  for (const u of rows) {
    u.display_name = displayName(u);
    u.initials = ((u.first_name?.[0] || '') + (u.last_name?.[0] || '')).toUpperCase() || 'U';
    u.assigned_class = u.role === 'Teacher' ? (u.grade && u.section ? `Grade ${u.grade} - Section ${u.section}` : 'No Class Assigned') : u.role === 'Guard' ? 'Guard' : 'â€”';
    // Server timestamps; recent heartbeat => Online. Do not leak anything sensitive.
    const seen = u.last_seen_at ? Date.parse(u.last_seen_at.replace(' ', 'T') + 'Z') : NaN;
    u.is_online = Number.isFinite(seen) && (now - seen) <= ONLINE_THRESHOLD_MS;
    u.presence = u.is_online ? 'Online' : 'Offline';
  }
  return json({ success: true, data: rows, total: rows.length });
}

export async function userGet(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const u = await one(env.DB, 'SELECT id, username, first_name, middle_name, last_name, suffix, role, grade, section, created_at FROM users WHERE id = ?', params.id);
  if (!u) return fail('User not found.', 404);
  u.display_name = displayName(u);
  return ok(u);
}

export async function userCreate(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  for (const f of ['username', 'password', 'first_name', 'last_name', 'role']) if (!String(b?.[f] ?? '').trim()) return fail(`Missing required field: ${f}`);
  if (!['Administrator', 'Teacher', 'Guard'].includes(b.role)) return fail('Invalid role.');
  if (!/^[A-Za-z0-9_.\-]{3,32}$/.test(String(b.username).trim())) return fail('Username must be 3-32 characters: letters, digits, _ . -');
  if (String(b.password).length < 8) return fail('Password must be at least 8 characters.');
  if (!validateNameFormat(b.first_name) || !validateNameFormat(b.last_name)) return fail('Name contains invalid characters.');
  if (await one(env.DB, 'SELECT id FROM users WHERE username = ?', b.username)) return fail('Username already exists.', 409);
  if (b.role === 'Teacher' && (!b.grade || !b.section)) return fail('Teachers require grade and section.');
  if (b.role === 'Teacher') {
    const clash = await one(env.DB, "SELECT id FROM users WHERE role='Teacher' AND grade=? AND section=?", b.grade, b.section);
    if (clash) return fail('That grade/section is already assigned to another teacher.', 409);
  }
  const hash = await bcrypt.hash(String(b.password), 10);
  const res = await run(env.DB,
    `INSERT INTO users (username, first_name, middle_name, last_name, suffix, password, role, grade, section)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    String(b.username).trim(), String(b.first_name).trim(), String(b.middle_name || '').trim() || null,
    String(b.last_name).trim(), String(b.suffix || '').trim() || null, hash, b.role,
    b.role === 'Teacher' ? String(b.grade) : null, b.role === 'Teacher' ? String(b.section) : null);
  return json({ success: true, data: await one(env.DB, 'SELECT id, username, first_name, last_name, role, grade, section FROM users WHERE id = ?', res.meta.last_row_id) }, 201);
}

export async function userUpdate(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const u = await one(env.DB, 'SELECT * FROM users WHERE id = ?', params.id);
  if (!u) return fail('User not found.', 404);
  const b = await readJson(request);
  if (!b) return fail('Invalid JSON body.');
  const role = b.role ?? u.role;
  if (!['Administrator', 'Teacher', 'Guard'].includes(String(role))) return fail('Invalid role.', 400);
  const grade = role === 'Teacher' ? (b.grade ?? u.grade) : null;
  const section = role === 'Teacher' ? (b.section ?? u.section) : null;
  if (role === 'Teacher') {
    const clash = await one(env.DB, "SELECT id FROM users WHERE role='Teacher' AND grade=? AND section=? AND id<>?", grade, section, params.id);
    if (clash) return fail('That grade/section is already assigned to another teacher.', 409);
  }
  await run(env.DB,
    'UPDATE users SET first_name=?, middle_name=?, last_name=?, suffix=?, role=?, grade=?, section=? WHERE id=?',
    b.first_name ?? u.first_name, b.middle_name ?? u.middle_name, b.last_name ?? u.last_name,
    b.suffix ?? u.suffix, role, grade, section, params.id);
  // Role/grade/section are frozen into session cookies: a change must revoke
  // existing sessions so stale claims do not survive (max natural lag = none).
  if (role !== u.role || String(grade ?? '') !== String(u.grade ?? '') || String(section ?? '') !== String(u.section ?? '')) {
    await revokeAllUserSessions(env, params.id);
  }
  return ok(await one(env.DB, 'SELECT id, username, first_name, last_name, role, grade, section FROM users WHERE id = ?', params.id));
}

export async function userDelete(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const u = await one(env.DB, 'SELECT role FROM users WHERE id = ?', params.id);
  if (!u) return fail('User not found.', 404);
  if (u.role === 'Administrator') return fail('Cannot delete an administrator.', 403);
  await revokeAllUserSessions(env, params.id);
  await run(env.DB, 'DELETE FROM users WHERE id = ?', params.id);
  return ok({ deleted: true });
}

export async function userResetPassword(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const pw = String(b?.password || '');
  if (pw.length < 8) return fail('Password must be at least 8 characters.');
  if (!(await one(env.DB, 'SELECT id FROM users WHERE id = ?', params.id))) return fail('User not found.', 404);
  await run(env.DB, 'UPDATE users SET password = ? WHERE id = ?', await bcrypt.hash(pw, 10), params.id);
  await revokeAllUserSessions(env, params.id);
  return ok({ reset: true });
}

export async function profileUpdate(env, session, { request }) {
  const b = await readJson(request);
  if (!b) return fail('Invalid JSON body.');
  if (b.new_password) {
    const me = await one(env.DB, 'SELECT password FROM users WHERE id = ?', session.uid);
    if (!me || !me.password) return fail('Current password is incorrect.', 403);
    let pwOk = false;
    try { pwOk = await bcrypt.compare(String(b.current_password || ''), me.password); } catch { pwOk = false; }
    if (!pwOk) return fail('Current password is incorrect.', 403);
    if (String(b.new_password).length < 8) return fail('New password must be at least 8 characters.');
    await run(env.DB, 'UPDATE users SET password = ? WHERE id = ?', await bcrypt.hash(String(b.new_password), 10), session.uid);
    // Revoke every OTHER session; keep the current one alive (keep-marker).
    await revokeAllUserSessions(env, session.uid, { keepJti: session.jti });
  }
  if (b.first_name || b.last_name) {
    await run(env.DB, 'UPDATE users SET first_name = COALESCE(?, first_name), middle_name = COALESCE(?, middle_name), last_name = COALESCE(?, last_name), suffix = COALESCE(?, suffix) WHERE id = ?',
      b.first_name ?? null, b.middle_name ?? null, b.last_name ?? null, b.suffix ?? null, session.uid);
  }
  return ok(await one(env.DB, 'SELECT id, username, first_name, middle_name, last_name, suffix, role, grade, section FROM users WHERE id = ?', session.uid));
}

export async function usersTeachers(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  const rows = await all(env.DB, "SELECT id, first_name, middle_name, last_name, suffix, grade, section FROM users WHERE role <> 'Administrator' ORDER BY last_name, first_name");
  return ok({ teachers: rows, total: rows.length });
}

export async function userCheckAssignment(env, session, { url }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const grade = url.searchParams.get('grade') || '';
  const section = url.searchParams.get('section') || '';
  const exclude = url.searchParams.get('exclude_id');
  if (!grade || !section) return ok({ exists: false, error: 'Missing grade or section' });
  const row = exclude
    ? await one(env.DB, "SELECT id, first_name, middle_name, last_name, suffix FROM users WHERE grade=? AND section=? AND role='Teacher' AND id<>?", grade, section, exclude)
    : await one(env.DB, "SELECT id, first_name, middle_name, last_name, suffix FROM users WHERE grade=? AND section=? AND role='Teacher'", grade, section);
  if (!row) return ok({ exists: false });
  return ok({ exists: true, teacher_id: row.id, teacher_name: displayName(row) });
}

// =====================================================================
// settings
// =====================================================================
const SENSITIVE_SETTING = /(pass(word)?|secret|token|_key|api_key|super_admin)/i;

export async function settingsGet(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  const rows = await all(env.DB, 'SELECT setting_key, setting_value, setting_group FROM settings ORDER BY setting_key');
  const data = {};
  for (const r of rows) data[r.setting_key] = r.setting_value;
  return ok(data);
}

export async function settingsGroup(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const rows = await all(env.DB, 'SELECT setting_key, setting_value FROM settings WHERE setting_group = ? ORDER BY setting_key', params.group);
  const data = {};
  for (const r of rows) data[r.setting_key] = r.setting_value;
  return ok(data);
}

export async function settingsSave(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b || typeof b !== 'object') return fail('Invalid settings payload.');
  const entries = Object.entries(b);
  const stmts = [];
  for (const [k, v] of entries) {
    if (typeof k !== 'string' || !k.trim()) continue;
    if (v !== null && typeof v === 'object') {
      return fail(`Invalid value for setting '${k}': objects/arrays are not allowed.`, 422);
    }
    if (typeof v === 'undefined') continue;
    // Reject a Telegram template that Telegram itself could not deliver:
    // unknown placeholders, over-length, or stray angle brackets.
    if (typeof v === 'string' && isTemplateSetting(k)) {
      const problem = validateTemplate(v);
      if (problem) return fail(`Message template "${k}" was not saved: ${problem}`, 422);
    }
    stmts.push(env.DB.prepare(
      `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES (?,?, 'general')
       ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP`
    ).bind(k, v === null ? null : String(v)));
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (stmts.length) invalidateSettingsCache();
  // Automation-relevant schedule changes re-open today's session sweeps on
  // the next tick (unrelated settings deliberately do not: see cache.js).
  if (stmts.length && entries.some(([k]) => isAutomationConfigKey(k))) {
    await bumpAutomationVersions(env, { config: true });
  }
  return ok({ saved: stmts.length });
}

/**
 * Admin-only catalogue of the editable Telegram templates: the effective value,
 * the built-in default (used by "Reset"), and the placeholders that validation
 * accepts. Powers preview/reset/validation in the Settings UI without ever
 * sending a message to a real guardian.
 */
export async function settingsTemplates(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  const rows = await all(env.DB, 'SELECT setting_key, setting_value FROM settings');
  const stored = {};
  for (const r of rows) stored[r.setting_key] = r.setting_value;
  const templates = TEMPLATE_CATALOG.map((t) => {
    const fallback = TEMPLATES[t.type] || '';
    const raw = stored[t.key];
    const current = typeof raw === 'string' && raw.trim() !== '' ? raw : fallback;
    return {
      type: t.type, key: t.key, label: t.label, audience: t.audience,
      placeholders: t.placeholders, default: fallback, current,
      is_custom: typeof raw === 'string' && raw.trim() !== '' && raw !== fallback,
      invalid: validateTemplate(current),
    };
  });
  return ok({
    templates,
    placeholders: SUPPORTED_PLACEHOLDERS,
    max_length: TEMPLATE_MAX_LENGTH,
  });
}

/** Public subset used by the login/scan screens (no secrets). */
export async function schoolConfigPublic(env) {
  const cfg = await settingsMap(env.DB);
  const pub = {};
  for (const [k, v] of Object.entries(cfg)) if (!SENSITIVE_SETTING.test(k)) pub[k] = v;
  return ok(pub);
}

// =====================================================================
// school calendar
// =====================================================================
export async function calendarGet(env, session, { url }) {
  const year = url.searchParams.get('year');
  const month = url.searchParams.get('month');
  let rows;
  if (year && month) rows = await all(env.DB, 'SELECT calendar_date, day_type, notes FROM school_calendar WHERE calendar_date LIKE ? ORDER BY calendar_date', `${year}-${String(month).padStart(2, '0')}-%`);
  else if (year) rows = await all(env.DB, 'SELECT calendar_date, day_type, notes FROM school_calendar WHERE calendar_date LIKE ? ORDER BY calendar_date', `${year}-%`);
  else rows = await all(env.DB, 'SELECT calendar_date, day_type, notes FROM school_calendar ORDER BY calendar_date LIMIT 1000');
  return ok(rows);
}

export async function calendarSave(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const items = Array.isArray(b) ? b : [b];
  const stmts = [];
  for (const it of items) {
    if (!isValidDate(it?.calendar_date)) return fail(`Invalid calendar_date: ${it?.calendar_date}`);
    const dt = ['school_day', 'non_school_day', 'holiday', 'makeup_class'].includes(it.day_type) ? it.day_type : 'school_day';
    stmts.push(env.DB.prepare(
      `INSERT INTO school_calendar (calendar_date, day_type, notes) VALUES (?,?,?)
       ON CONFLICT(calendar_date) DO UPDATE SET day_type=excluded.day_type, notes=excluded.notes, updated_at=CURRENT_TIMESTAMP`
    ).bind(it.calendar_date, dt, it.notes ?? null));
  }
  if (stmts.length) await env.DB.batch(stmts);
  // Any direct edit of the calendar clears verification (fail closed) until an
  // admin explicitly re-verifies — edits can never silently re-authorize marking.
  await markCalendarUnverified(env.DB, { note: `calendar edited directly by user ${session?.uid ?? '?'} (${stmts.length} rows) — verification cleared` });
  invalidateSchoolCalendarCache();
  return ok({ saved: stmts.length, verification_cleared: true });
}

export async function calendarDelete(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  await run(env.DB, 'DELETE FROM school_calendar WHERE calendar_date = ?', params.date);
  await markCalendarUnverified(env.DB, { note: `calendar entry ${params.date} deleted by user ${session?.uid ?? '?'} — verification cleared` });
  invalidateSchoolCalendarCache();
  return ok({ deleted: true, verification_cleared: true });
}

export async function schoolDayCheck(env, session, { url }) {
  const date = url.searchParams.get('date') || manilaToday();
  if (!isValidDate(date)) return fail('Invalid date.');
  // Direct PK lookup (1 row) instead of the whole-table 60 s per-isolate
  // cache: a just-saved holiday must be visible immediately, and this costs
  // a single indexed read. Semantics identical to calendarAuthorization
  // (fail closed; no weekday default). Stabilization 2026-12-15.
  let row = null;
  try {
    row = await one(env.DB, 'SELECT day_type FROM school_calendar WHERE calendar_date = ?', date);
  } catch (e) {
    console.error('[calendar] schoolDayCheck query failed:', e?.message || e);
    return ok({ date, is_school_day: false, reason: 'calendar_unavailable', day_type: null });
  }
  const day_type = row ? row.day_type : null;
  const allowed = day_type === 'school_day' || day_type === 'makeup_class';
  const reason = allowed ? day_type : (day_type === null ? 'no_calendar_entry' : `day_type:${day_type}`);
  return ok({ date, is_school_day: allowed, reason, day_type });
}

// =====================================================================
// user import / template
// =====================================================================
const USER_COLUMNS = ['username', 'first_name', 'middle_name', 'last_name', 'suffix', 'role', 'grade', 'section', 'password'];
const USER_HEADER_ALIASES = {
  user: 'username', login: 'username', firstname: 'first_name', middlename: 'middle_name',
  lastname: 'last_name', class: 'section', level: 'grade',
};

function hkey(h) { return String(h || '').toLowerCase().trim().replace(/[\s\-]+/g, '_').replace(/[^a-z0-9_]/g, ''); }

export async function userTemplate(env, session, { url }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const header = USER_COLUMNS;
  const example = ['teacher_new', 'Maria', 'L', 'Santos', '', 'Teacher', '8', 'B', '']; // password intentionally blank: set a unique strong password per row
  const { xlsxWrite, toCsv } = await import('../xlsx.js');
  if ((url.searchParams.get('format') || '').toLowerCase() === 'csv') {
    return new Response(toCsv([header, example]), { headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="user_import_template.csv"', 'Cache-Control': 'no-store' } });
  }
  return new Response(xlsxWrite([{ name: 'Users', rows: [header, example] }]), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="user_import_template.xlsx"', 'Cache-Control': 'no-store',
    },
  });
}

export async function usersImport(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  let form;
  try { form = await request.formData(); } catch { return fail('Expected multipart/form-data with a "file" field.'); }
  const file = form.get('file');
  if (!file || typeof file === 'string') return fail('file is required.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const name = String(file.name || '').toLowerCase();
  const { xlsxRead, parseCsv } = await import('../xlsx.js');
  let grid;
  try {
    grid = name.endsWith('.csv') ? parseCsv(new TextDecoder().decode(bytes)) : (await xlsxRead(bytes))[0].rows;
  } catch (e) { return fail(`Could not read file: ${e?.message}`); }
  if (!grid.length) return fail('File is empty.');

  const headerRow = grid[0].map(hkey).map((h) => USER_HEADER_ALIASES[h] || h);
  const idx = {};
  headerRow.forEach((h, i) => { if (h) idx[h] = i; });
  for (const c of ['username', 'first_name', 'last_name', 'role']) {
    if (!(c in idx)) return json({ success: false, message: `Missing required column: ${c}. Found: ${headerRow.join(', ')}` }, 422);
  }
  const get = (row, k) => (k in idx ? String(row[idx[k]] ?? '').trim() : '');
  let imported = 0, failed = 0;
  const errors = [];
  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    const data = {};
    for (const c of USER_COLUMNS) data[c] = get(row, c);
    const errs = [];
    if (!data.username || !/^[A-Za-z0-9_.-]{3,64}$/.test(data.username)) errs.push('Invalid username');
    if (!data.first_name) errs.push('Missing first name');
    if (!data.last_name) errs.push('Missing last name');
    if (!['Administrator', 'Teacher', 'Guard'].includes(data.role)) errs.push('Invalid role');
    if (data.role === 'Teacher' && (!data.grade || !data.section)) errs.push('Teacher requires grade and section');
    if (!data.password || data.password.length < 8) errs.push('Password must be at least 8 characters');
    if (data.username && await one(env.DB, 'SELECT id FROM users WHERE username = ?', data.username)) errs.push('Username already exists');
    if (data.role === 'Teacher' && !errs.length
      && await one(env.DB, "SELECT id FROM users WHERE role='Teacher' AND grade=? AND section=?", data.grade, data.section)) {
      errs.push('Grade/section already assigned to another teacher');
    }
    if (errs.length) { failed++; errors.push({ row: r + 1, username: data.username, errors: errs }); continue; }
    await run(env.DB,
      `INSERT INTO users (username, first_name, middle_name, last_name, suffix, password, role, grade, section)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      data.username, data.first_name, data.middle_name || null, data.last_name, data.suffix || null,
      await bcrypt.hash(data.password, 10), data.role,
      data.role === 'Teacher' ? data.grade : null, data.role === 'Teacher' ? data.section : null);
    imported++;
  }
  return ok({ total: grid.length - 1, imported, failed, errors: errors.slice(0, 100) });
}
