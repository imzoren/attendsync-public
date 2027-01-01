import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const reportsSrc = readFileSync(resolve(import.meta.dirname, '../src/handlers/reports.js'), 'utf8');
const migrationSrc = readFileSync(resolve(import.meta.dirname, '../../d1/migrations/20261128_import_history_status_check_repair.sql'), 'utf8');
const teacherSrc = readFileSync(resolve(import.meta.dirname, '../site/js/students/import-teacher.js'), 'utf8');

test('teacher pending import writes an import_history status allowed by the widened CHECK', () => {
  // The teacher pending branch writes status 'Pending Approval'; the D1
  // import_history.status CHECK must allow it after the 2026-11-28 repair migration.
  const teacherBranch = reportsSrc.split('Teacher path: do NOT insert students')[1] || '';
  assert.ok(teacherBranch.includes("'Pending Approval'"), 'teacher pending branch must write Pending Approval');
});

test('import_history status CHECK migration allows approval workflow statuses', () => {
  assert.ok(migrationSrc.includes("'Pending Approval'"), 'migration must allow Pending Approval');
  assert.ok(migrationSrc.includes("'Approved'"), 'migration must allow Approved');
  assert.ok(migrationSrc.includes("'Rejected'"), 'migration must allow Rejected');
});

test('teacher import frontend recognizes a successful pending response regardless of nesting', () => {
  assert.ok(teacherSrc.includes('var isPendingResponse = !!(importData.is_pending || (importData.data && importData.data.is_pending));'));
  assert.ok(teacherSrc.includes('var isTeacherResponse = !!(importData.is_teacher || (importData.data && importData.data.is_teacher));'));
});

test('teacher import frontend uses the real student count for the pending modal', () => {
  assert.ok(teacherSrc.includes('pendingData.student_count'));
});

test('teacher import frontend shows a duplicate-pending warning instead of Import Failed', () => {
  assert.ok(teacherSrc.includes("importData.code === 'DUPLICATE_PENDING_REQUEST'"));
  assert.ok(teacherSrc.includes('showTeacherImportDuplicateModal'));
});

test('teacher import frontend pending modal shows the required PENDING ADMIN APPROVAL status copy', () => {
  assert.ok(teacherSrc.includes('PENDING ADMIN APPROVAL'));
});
