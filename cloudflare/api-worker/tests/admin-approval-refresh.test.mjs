import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const modalsSrc = readFileSync(resolve(import.meta.dirname, '../site/js/reports/modals.js'), 'utf8');
const requestsSrc = readFileSync(resolve(import.meta.dirname, '../site/js/reports/requests-table.js'), 'utf8');

test('post-approval refresh helper exists and refreshes the teacher requests queue + badge', () => {
  assert.ok(requestsSrc.includes('function refreshAdminDataAfterApproval()'), 'helper must exist');
  assert.ok(requestsSrc.includes('loadReportsData()'), 'helper must refresh requests queue');
  assert.ok(requestsSrc.includes('window.fetchNotificationCount'), 'helper must refresh notification badge');
});

test('post-approval refresh helper refreshes dashboard, students, SF2 and reports per active route', () => {
  assert.ok(requestsSrc.includes("window.loadDashboardData"), 'helper must refresh dashboard');
  assert.ok(requestsSrc.includes('window.loadStudents'), 'helper must refresh students directory');
  assert.ok(requestsSrc.includes('window.refreshAttendance'), 'helper must refresh SF2 roster');
  assert.ok(requestsSrc.includes('window.generateReport'), 'helper must refresh reports');
  assert.ok(requestsSrc.includes("window.currentRoute"), 'helper must branch on active route');
});

test('approval success path triggers the post-approval refresh (no stale data after approve)', () => {
  const approveBranch = modalsSrc.split('function confirmApprove()')[1] || '';
  const approveOk = approveBranch.split('if (result.success)')[1] || '';
  assert.ok(approveOk.includes('refreshAdminDataAfterApproval()'), 'approve success must call refreshAdminDataAfterApproval');
});

test('rejection success path also refreshes the affected admin surfaces', () => {
  const rejectBranch = modalsSrc.split('function confirmReject()')[1] || '';
  const rejectOk = rejectBranch.split('if (result.success)')[1] || '';
  assert.ok(rejectOk.includes('refreshAdminDataAfterApproval()'), 'reject success must call refreshAdminDataAfterApproval');
});
