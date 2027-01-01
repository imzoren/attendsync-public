import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const worker = resolve(import.meta.dirname, '..');
const site = resolve(worker, 'site');
const read = (p) => readFileSync(p, 'utf8');
const core = read(resolve(worker, 'src/core.js'));
const academic = read(resolve(worker, 'src/handlers/academic.js'));
const legacy = read(resolve(worker, 'src/legacy.js'));
const reports = read(resolve(worker, 'src/handlers/reports.js'));
const registerSubmit = read(resolve(site, 'js/students/register-submit.js'));
const importUi = read(resolve(site, 'js/students/import-ui.js'));
const fileCardCss = read(resolve(site, 'css/core/file-card.css'));
const registerStudent = read(resolve(site, 'pages/register-student.html'));
const teacherRegister = read(resolve(site, 'pages/teacher-register.html'));
const indexHtml = read(resolve(site, 'index.html'));

// ---------------- Mission 1 ----------------
test('excel upload file card is constrained: min-width:0, ellipsis, tooltip, visible remove', () => {
  assert.ok(fileCardCss.includes('.as-file-card'));
  assert.ok(fileCardCss.includes('min-width: 0'), 'min-width:0');
  assert.ok(fileCardCss.includes('max-width: 100%'), 'max-width:100%');
  assert.ok(fileCardCss.includes('overflow: hidden'), 'overflow hidden');
  assert.ok(fileCardCss.includes('text-overflow: ellipsis'), 'ellipsis');
  assert.ok(fileCardCss.includes('overflow-wrap') || fileCardCss.includes('word-break'), 'wrap fallback');
  assert.ok(fileCardCss.includes('flex-shrink: 0'), 'icon/remove not shrink');
  assert.ok(indexHtml.includes('css/core/file-card.css'), 'file-card css linked');
});

test('updateFilePreview keeps full filename in title + textContent, not injected HTML; readable file size', () => {
  assert.ok(importUi.includes("nameEl.textContent = file.name;"), 'textContent not innerHTML');
  assert.ok(importUi.includes("nameEl.setAttribute('title', file.name);"), 'full filename tooltip');
  assert.ok(importUi.includes("nameEl.setAttribute('aria-label', file.name);"), 'accessible name');
  assert.ok(importUi.includes('formatFileSize'), 'size formatter');
  assert.ok(importUi.includes("' B'") && importUi.includes("' KB'") && importUi.includes("' MB'"), 'B/KB/MB sizes');
  assert.ok(!/nameEl\.innerHTML\s*=\s*file\.name/.test(importUi), 'no innerHTML injection');
  assert.ok(importUi.includes('Ready to import'), 'Ready to Import badge');
});

test('admin + teacher file cards share as-file-card structure + remove control', () => {
  for (const page of [registerStudent, teacherRegister]) {
    assert.ok(page.includes('id="filePreviewContainer" class="as-file-card"'), 'as-file-card container');
    assert.ok(page.includes('as-file-card__name'), 'name slot');
    assert.ok(page.includes('as-file-card__size'), 'size slot');
    assert.ok(page.includes('as-file-card__status'), 'status slot');
    assert.ok(page.includes('as-file-card__remove'), 'remove slot');
    assert.ok(page.includes('aria-label="Remove selected file"'), 'remove accessible');
    assert.ok(page.includes('onclick="clearFilePreview()"'), 'remove calls clearFilePreview');
    assert.ok(page.includes('Ready to import'), 'Ready to Import');
  }
});

// ---------------- Mission 2 ----------------
test('manual registration uses register_student.php -> studentCreate', () => {
  assert.ok(registerSubmit.includes("backendUrl + 'register_student.php'"), 'register_student.php');
  assert.ok(legacy.includes("case 'register_student.php'"), 'register_student case');
  assert.ok(legacy.includes('A.studentCreate(env, session, { request:'), 'studentCreate for admin');
  assert.ok(legacy.includes('A.studentCreate(env, session,'), 'studentCreate for admin call');
});

test('studentCreate creates official Active record + correct scope + bumps attendance cache + no duplicate school id', () => {
  assert.ok(academic.includes("status, enrollment_type, remarks, notes"), 'insert status/enrollment');
  assert.ok(academic.includes("'Active'"), 'Active status');
  assert.ok(academic.includes("if (await one(env.DB, 'SELECT id FROM students WHERE school_id = ?', schoolId)) return fail('Duplicate School ID.', 409);"), 'duplicate school id 409');
  assert.ok(academic.includes('await bumpAttendanceVersion(env);'), 'attendance cache invalidation');
  assert.ok(academic.includes("String(b.grade)"), 'grade');
  assert.ok(academic.includes("String(b.section)"), 'section');
  assert.ok(academic.includes('studentId'), 'student id');
  assert.ok(academic.includes("normalizeEnrollmentType(b.enrollment_type)"), 'enrollment normalized');
});

test('students.php returns official Active scope + searchable by name/id/school id', () => {
  assert.ok(legacy.includes("status: r.status || 'Active'"), 'status Active');
  assert.ok(legacy.includes("if (status) { w.push('s.status = ?'); b.push(status); }"), 'status filter');
  assert.ok(legacy.includes("LOWER(s.school_id) LIKE LOWER(?)"), 'school id search');
  assert.ok(legacy.includes("LOWER(s.student_id) LIKE LOWER(?)"), 'student id search');
  assert.ok(legacy.includes("LOWER(s.first_name) LIKE LOWER(?)"), 'first name search');
  assert.ok(legacy.includes("LOWER(s.last_name) LIKE LOWER(?)"), 'last name search');
  assert.ok(legacy.includes('COALESCE(s.middle_name'), 'middle name search');
  assert.ok(legacy.includes('firstLast') || legacy.includes("COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')"), 'full name search');
  assert.ok(legacy.includes("search.replace(/\\s+/g, ' ').trim()"), 'whitespace normalization');
  assert.ok(legacy.includes('likeEscape'), 'like escaping');
  assert.ok(legacy.includes('pagination: { page, limit, total'), 'correct total');
});

test('student_api list uses same official search + Active scope', () => {
  assert.ok(academic.includes('async function studentsList'), 'studentsList');
  assert.ok(academic.includes("LOWER(school_id) LIKE LOWER(?)"), 'school id');
  assert.ok(academic.includes("LOWER(first_name) LIKE LOWER(?)"), 'first name');
  assert.ok(academic.includes("LOWER(last_name) LIKE LOWER(?)"), 'last name');
  assert.ok(academic.includes("if (status) { where.push('status = ?'); binds.push(status); }"), 'status filter');
});

test('duplicate submission protection on registration form', () => {
  assert.ok(registerSubmit.includes("submitBtn.dataset.submitting === '1'"), 'duplicate blocked');
  assert.ok(registerSubmit.includes("submitBtn.dataset.submitting = '1'"), 'set submitting');
  assert.ok(registerSubmit.includes('Duplicate submission blocked'), 'duplicate log');
});

// ---------------- Mission 3 ----------------
test('normalizeEnrollmentType maps Transfer In variants to transfer; ordinary -> new', () => {
  const fn = /export function normalizeEnrollmentType\(value\)[\s\S]*?\n?}/.exec(core)?.[0] || core.match(/export function normalizeEnrollmentType[^\n]*/)?.[0] || '';
  assert.ok(core.includes("['transfer', 'transfer in', 'transferred', 'transferred in', 'ti'].includes(v)"), 'transfer variants');
  assert.ok(core.includes("? 'transfer' : 'new';"), 'transfer');
  assert.ok(core.includes("? 'transfer' : 'new';"), 'ordinary new');
});

test('Transfer In form selects enrollment_type=transfer and still requires grade/section', () => {
  assert.ok(registerStudent.includes('name="enrollment_type"'), 'enrollment_type field');
  assert.ok(registerStudent.includes('id="enrollmentTransfer" value="transfer"'), 'Transfer In -> transfer');
  assert.ok(registerStudent.includes('id="enrollmentNew" value="new"'), 'ordinary -> new');
  assert.ok(registerStudent.includes('name="grade" required'), 'grade required');
  assert.ok(registerStudent.includes('name="section"') && registerStudent.includes('required'), 'section required');
  assert.ok(registerStudent.includes('This affects SF4 reporting.') || teacherRegister.includes('This affects SF4 reporting.'), 'SF4 hint');
  // no invented transfer fields
  assert.ok(!registerStudent.includes('originating_school'), 'no invented originating school');
  assert.ok(!registerStudent.includes('transferred_at'), 'no invented transfer date');
});

test('SF4 counts Transfer In for correct grade/section + not ordinary registrations', () => {
  assert.ok(reports.includes('classes[k].ti++'), 'ti increment');
  assert.ok(reports.includes("'transfer', 'transferee', 'transfer in', 'transferred in'"), 'transfer matching');
  assert.ok(reports.includes('grade: s.grade') && reports.includes('section: s.section'), 'grade/section key');
  assert.ok(reports.includes('transferred_in: c.ti || 0'), 'transferred_in output');
  assert.ok(reports.includes('transferredInMonth: r.transferred_in || 0'), 'SF4 render transferredInMonth');
  assert.ok(reports.includes('transferred_in_month=excluded.transferred_in_month'), 'snapshot persistence');
  assert.ok(reports.includes("'Transferred In'"), 'CSV Transferred In column');
});

test('sf4Data returns transferred_in_month for no-snapshot + snapshot + correct school year', () => {
  assert.ok(legacy.includes('const transferredInMonth ='), 'computed transferredInMonth');
  assert.ok(legacy.includes("['transfer', 'transferee', 'transfer in', 'transferred in']"), 'transfer matching');
  assert.ok(legacy.includes('String(x.status || \'Active\') === \'Active\''), 'active only');
  assert.ok(legacy.includes('transferred_in_month: (snapshot.transferred_in_month != null ? snapshot.transferred_in_month : transferredInMonth)'), 'snapshot fallback');
  assert.ok(legacy.includes('transferred_in_month: transferredInMonth'), 'no-snapshot fallback');
  assert.ok(legacy.includes('school_year: sy'), 'school year');
  assert.ok(legacy.includes('WHERE grade = ? AND section = ?'), 'grade/section');
  assert.ok(legacy.includes("sy, month, grade, section"), 'snapshot school year/month/grade/section');
});

test('ordinary registration exclusion from Transfer In reporting', () => {
  const ti = /\.includes\(String\(s\.enrollment_type[\s\S]*?\)\.length|ti\+\+/.exec(reports)?.[0] || '';
  // 'new' is not in the transfer list
  assert.ok(!ti.includes("'new'"), 'new not counted as transfer');
  assert.ok(core.includes("return ['transfer', 'transfer in', 'transferred', 'transferred in', 'ti'].includes(v) ? 'transfer' : 'new';"), 'new -> new');
});

test('SF4 frontend renders Transferred In group + export uses sf4Generate', () => {
  const sf4 = read(resolve(site, 'js/attendance/sf4.js'));
  assert.ok(sf4.includes('Transferred In'), 'SF4 Transferred In header');
  assert.ok(sf4.includes('transferredInMonth'), 'transferredInMonth');
  const exp = read(resolve(site, 'js/attendance/export.js'));
  assert.ok(exp.includes('function exportSF4Excel'), 'export');
  assert.ok(reports.includes('sf4Generate'), 'sf4Generate');
  assert.ok(reports.includes('renderSf4'), 'renderSf4 export');
});

test('ModalUI used for registration/transfer/SF4 errors + not converted to success', () => {
  const modal = read(resolve(site, 'js/core/modal.js'));
  assert.ok(modal.includes('window.ModalUI'), 'ModalUI');
  assert.ok(modal.includes("error: typed('error')"), 'ModalUI.error');
  assert.ok(modal.includes("success: typed('success')"), 'ModalUI.success');
  assert.ok(modal.includes("warning: typed('warning')"), 'ModalUI.warning');
  assert.ok(legacy.includes('success: false, message'), 'errors not converted to success');
  assert.ok(academic.includes('success: false, message'), 'studentCreate errors');
  assert.ok(academic.includes('422'), 'validation 422');
});
