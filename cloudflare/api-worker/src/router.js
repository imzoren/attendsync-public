/**
 * API router for the AttendSync Cloudflare Worker.
 */
import { fail, json, ok, requireSession, requireAdmin, readSession } from './core.js';
import { computeDailyAttendance } from './attendance.js';
import { makeCalCache } from './attendance.js';
import { cachedRead } from './cache.js';
import { attendanceSettingsFragment } from './core.js';
import { recordUsage } from './metrics.js';
import {
  studentsList, studentGet, studentCreate, studentUpdate, studentDelete, studentNextId,
  studentScopeOptions, studentStats, guardiansList, guardianCreate, guardianUpdate, guardianDelete,
  studentGuardiansLink, studentGuardiansUnlink, usersList, userGet, userCreate, userUpdate, userDelete,
  userResetPassword, usersTeachers, userCheckAssignment, profileUpdate, settingsGet, settingsSave,
  settingsGroup, settingsTemplates, schoolConfigPublic, calendarGet, calendarSave, calendarDelete, schoolDayCheck,
  userTemplate, usersImport,
  guardianRegistrationInfo, guardianRegistrationSubmit,
  studentGuardianRegistrationLink, studentGuardianRegistrationRevoke,
} from './handlers/academic.js';
import {
  attendanceScan, attendanceRange, attendanceDaily, attendanceMatrix, attendanceMark,
  attendanceLog, attendanceStats, attendanceScheduleStatus, excuseUpload, excuseDetails, excuseProof,
} from './handlers/attendance.js';
import {
  notificationsList, notificationsCount, notificationsRead, notificationsReadAll,
  approvalCreate, approvalsList, approvalGet, approvalApprove, approvalReject, approvalStats,
  learnerStatusGet, learnerStatusSet, riskStudents, riskStudentGet, riskRecalculate,
  riskRecalculateAll, riskEnsureEvaluations, riskAlerts, riskAlertAcknowledge, riskAlertResolve,
  riskInterventionsList, riskInterventionCreate, riskInterventionUpdate, riskSummary,
  riskConfig, riskConfigSave, riskAnalytics,
} from './handlers/workflow.js';
import {
  reportSf2, reportSf4, sf4Generate, sf4History, sf4Finalize, exportStudents,
  importStudents, importTemplate, importRecent, importErrors, sf4ConfigGet, sf4ConfigSave,
} from './handlers/reports.js';
import {
  telegramWebhook, telegramPollBridge, telegramStatus, telegramSend, telegramDiagnose,
  messagingBulk, filesUpload, fileGet, fileDelete,
  studentPhotoGet, studentPhotoUpload, addressRegions, addressProvinces, addressCities,
  addressBarangays, automationTick, automationStatus, automationToggle,
} from './handlers/integrations.js';
import {
  handoverInventory, handoverArtifacts, handoverBackupCreate, handoverBackupVerify,
  handoverBackupExport, handoverBackupDelete, handoverRestore, handoverPreview, handoverExecute,
  handoverStatus, handoverResetHistory, handoverChecklist, handoverChecklistMark,
  handoverTestDataApproved, handoverTestDataApprove, handoverTestDataRevoke,
  handoverBackupCoverage,
  handoverChecklistUnmark, handoverReadinessReport, handoverReport, handoverComplete,
  handoverCompleteStatus, handoverKvDiagnostic, handoverMigrateKvToD1, handoverStorageUsage,
} from './handlers/handover.js';
import {
  sf2Preview, sf2BackupCreate, sf2BackupVerify, sf2BackupExport, sf2BackupDelete,
  sf2Artifacts, sf2Execute, sf2Status, sf2ResetHistory,
} from './handlers/sf2-reset.js';import { messagesConversations, messagesThread, messagesMarkRead, messagesSend, messageUnsend } from './handlers/messages.js';
import { calendarStatus, calendarImport, calendarVerify, calendarUnverify } from './handlers/calendar.js';

// ---- small inline handlers ----
async function dashboardStats(env, session) {
  const { scopedClass, manilaToday } = await import('./core.js');
  const scope = scopedClass(session);
  if (scope.error) return scope.error;
  const today = manilaToday();
  // Fresh settings fingerprint: settings changes invalidate immediately.
  const frag = await attendanceSettingsFragment(env.DB);
  // Versioned cache (attendance:ver + 60 s TTL): same invalidation contract as attendanceDaily.
  const daily = await cachedRead(env, 'daily', [today, scope.grade || '', scope.section || '', '0', frag], async () => {
    const meter = {};
    const fresh = await computeDailyAttendance(env.DB, today, scope.grade || null, scope.section || null, false, makeCalCache(), meter);
    try { await recordUsage(env, 'dashboard', meter.rowsReadEstimated || 0, 0); } catch { /* metrics best-effort */ }
    return fresh;
  });
  return ok({ date: today, students: daily.counts.total, attendance_today: daily.counts, is_school_day: daily.is_school_day, day_finalized: daily.day_finalized });
}
async function csrfInfo(env, session) {
  return ok({ csrf_token: session.csrf });
}
async function auditScans(env, session, { url }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 200);
  const { all } = await import('./core.js');
  const rows = await all(env.DB,
    `SELECT sa.id, sa.student_id, sa.scanned_by_user_id, sa.scanned_at, sa.session, sa.status, sa.result,
            s.student_id AS student_code, s.first_name, s.last_name
       FROM scan_audit sa LEFT JOIN students s ON s.id = sa.student_id ORDER BY sa.id DESC LIMIT ?`, limit);
  return ok(rows);
}
async function health(env) {
  let d1 = false;
  try { await env.DB.prepare('SELECT 1 AS x').first(); d1 = true; } catch { d1 = false; }
  return json({ ok: true, service: 'AttendSync API', status: 'online', d1, storage: env.FILES ? 'r2' : 'd1' });
}
async function qrSvg(env, session, { params }) {
  const { one } = await import('./core.js');
  const QRCode = (await import('qrcode')).default;
  const s = await one(env.DB, 'SELECT student_id, qr_code, first_name, last_name, grade, section FROM students WHERE id = ? OR student_id = ?', params.id, params.id);
  if (!s) return fail('Student not found.', 404);
  // Teachers may only render QR for their own class. The QR is a scannable
  // attendance credential (resolved server-side with active/scope checks).
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section) return fail('Forbidden: no class assignment.', 403);
    if (String(s.grade) !== String(session.grade) || String(s.section) !== String(session.section)) {
      return fail('Forbidden: student is outside your assigned class.', 403);
    }
  }
  // Attendance QR payload: signed student identifier (NOT a Telegram deep
  // link). Guardian Telegram registration QR is separate and must never be treated
  // as an attendance QR by the scanner. (Stabilization 2026-12-15)
  const { signAttendanceQr } = await import('./core.js');
  const payload = await signAttendanceQr(env, String(s.student_id));
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size, data = qr.modules.data;
  let rects = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y * size + x]) rects += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="256" height="256" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
  return new Response(svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store', 'X-QR-Payload': 'redacted', 'X-QR-Type': 'student' } });
}

// ---- route table ----
const R = [];
const route = (method, path, handler, auth = 'session') => R.push({ method, path, handler, auth, re: toRe(path) });
function toRe(path) {
  const esc = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = esc.replace(/:([A-Za-z_]+)/g, (m, name) => `(?<${name}>${name === 'key' ? '.+' : '[^/]+'})`);
  return new RegExp(`^${rx}$`);
}

// public
route('GET', '/api/health', (env) => health(env), 'public');
route('POST', '/api/login', null, 'login');
route('POST', '/api/logout', null, 'logout');
route('POST', '/api/telegram/webhook', telegramWebhook, 'public');
route('POST', '/api/automation/tick', automationTick, 'public');
route('GET', '/api/automation/status', automationStatus);
route('POST', '/api/automation/toggle', automationToggle);

// ---- SF2 / Attendance Records Reset ----
route('GET', '/api/sf2/reset/preview', sf2Preview);
route('GET', '/api/sf2/reset/artifacts', sf2Artifacts);
route('POST', '/api/sf2/reset/backup/create', sf2BackupCreate);
route('GET', '/api/sf2/reset/artifacts/:id/verify', sf2BackupVerify);
route('GET', '/api/sf2/reset/artifacts/:id/export', sf2BackupExport);
route('DELETE', '/api/sf2/reset/artifacts/:id', sf2BackupDelete);
route('POST', '/api/sf2/reset/execute', sf2Execute);
route('GET', '/api/sf2/reset/status/:id', sf2Status);
route('GET', '/api/sf2/reset/history', sf2ResetHistory);

// ---- System Handover & Testing Data Reset ----
route('GET', '/api/handover/inventory', handoverInventory);
route('GET', '/api/handover/artifacts', handoverArtifacts);
route('GET', '/api/handover/coverage', handoverBackupCoverage);
route('GET', '/api/handover/test-data/approved', handoverTestDataApproved);
route('POST', '/api/handover/test-data/approve', handoverTestDataApprove);
route('POST', '/api/handover/test-data/revoke', handoverTestDataRevoke);
route('POST', '/api/handover/backup/create', handoverBackupCreate);
route('GET', '/api/handover/artifacts/:id/verify', handoverBackupVerify);
route('GET', '/api/handover/artifacts/:id/export', handoverBackupExport);
route('DELETE', '/api/handover/artifacts/:id', handoverBackupDelete);
route('POST', '/api/handover/restore', handoverRestore);
route('POST', '/api/handover/preview', handoverPreview);
route('POST', '/api/handover/execute', handoverExecute);
route('GET', '/api/handover/status/:id', handoverStatus);
route('GET', '/api/handover/audit', handoverResetHistory);
route('GET', '/api/handover/checklist', handoverChecklist);
route('POST', '/api/handover/checklist/mark', handoverChecklistMark);
route('POST', '/api/handover/checklist/unmark', handoverChecklistUnmark);
route('POST', '/api/handover/kv-diagnostic', handoverKvDiagnostic);
route('POST', '/api/handover/migrate-kv', handoverMigrateKvToD1);
route('GET', '/api/handover/storage-usage', handoverStorageUsage);
route('POST', '/api/handover/readiness/report', handoverReadinessReport);
route('GET', '/api/handover/readiness/report', handoverReport);
route('POST', '/api/handover/complete', handoverComplete);
route('GET', '/api/handover/complete/status', handoverCompleteStatus);
route('GET', '/api/school-config', (env) => schoolConfigPublic(env), 'public');
route('GET', '/api/address/regions', (env) => addressRegions(), 'public');
route('GET', '/api/address/provinces', addressProvinces, 'public');
route('GET', '/api/address/cities', addressCities, 'public');
route('GET', '/api/address/barangays', addressBarangays, 'public');
// Guardian self-registration (the token in the URL is the credential)
route('GET', '/api/guardian-registration/:token', guardianRegistrationInfo, 'public');
route('POST', '/api/guardian-registration/:token', guardianRegistrationSubmit, 'public');

// session
route('GET', '/api/session', null, 'session-me');
route('POST', '/api/presence/heartbeat', null, 'presence-heartbeat');
route('GET', '/api/csrf', csrfInfo);
route('GET', '/api/dashboard/stats', dashboardStats);
route('GET', '/api/students', studentsList);
route('GET', '/api/students/next-id', studentNextId);
route('GET', '/api/students/stats', studentStats);
route('GET', '/api/students/grades', studentScopeOptions);
route('POST', '/api/students', studentCreate);
route('GET', '/api/students/:id', studentGet);
route('PUT', '/api/students/:id', studentUpdate);
route('DELETE', '/api/students/:id', studentDelete);
route('GET', '/api/students/:id/photo', studentPhotoGet);
route('POST', '/api/students/:id/photo', studentPhotoUpload);
route('POST', '/api/students/:id/guardians', studentGuardiansLink);
route('DELETE', '/api/students/:id/guardians/:gid', studentGuardiansUnlink);
route('GET', '/api/students/:id/guardian-registration-link', studentGuardianRegistrationLink);
route('POST', '/api/students/:id/guardian-registration-token/revoke', studentGuardianRegistrationRevoke);
route('GET', '/api/students/:id/learner-status', learnerStatusGet);
route('GET', '/api/guardians', guardiansList);
route('POST', '/api/guardians', guardianCreate);
route('PUT', '/api/guardians/:id', guardianUpdate);
route('DELETE', '/api/guardians/:id', guardianDelete);
route('GET', '/api/users', usersList);
route('GET', '/api/users/teachers', usersTeachers);
route('GET', '/api/users/check-assignment', userCheckAssignment);
route('GET', '/api/users/template', userTemplate);
route('POST', '/api/users/import', usersImport);
route('POST', '/api/users', userCreate);
route('GET', '/api/users/:id', userGet);
route('PUT', '/api/users/:id', userUpdate);
route('DELETE', '/api/users/:id', userDelete);
route('POST', '/api/users/:id/reset-password', userResetPassword);
route('PUT', '/api/profile', profileUpdate);
route('GET', '/api/settings', settingsGet);
route('PUT', '/api/settings', settingsSave);
route('GET', '/api/settings/templates', settingsTemplates);
route('GET', '/api/settings/group/:group', settingsGroup);
route('GET', '/api/calendar', calendarGet);
route('POST', '/api/calendar', calendarSave);
route('DELETE', '/api/calendar/:date', calendarDelete);
route('GET', '/api/calendar/status', calendarStatus);
route('POST', '/api/calendar/import', calendarImport);
route('POST', '/api/calendar/verify', calendarVerify);
route('POST', '/api/calendar/unverify', calendarUnverify);
route('GET', '/api/school-day', schoolDayCheck);
route('POST', '/api/attendance/scan', attendanceScan);
route('GET', '/api/attendance/schedule', attendanceScheduleStatus);
route('GET', '/api/attendance', attendanceRange);
route('GET', '/api/attendance/daily', attendanceDaily);
route('GET', '/api/attendance/matrix', attendanceMatrix);
route('GET', '/api/attendance/log', attendanceLog);
route('GET', '/api/attendance/stats', attendanceStats);
route('GET', '/api/attendance/excuse/details', excuseDetails);
route('GET', '/api/attendance/excuse/:id', excuseProof);
route('POST', '/api/attendance/excuse', excuseUpload);
route('POST', '/api/attendance/mark', attendanceMark);
route('GET', '/api/qr/:id', qrSvg);
route('GET', '/api/audit/scans', auditScans);
route('GET', '/api/notifications', notificationsList);
route('GET', '/api/notifications/count', notificationsCount);
route('POST', '/api/notifications/read', notificationsRead);
route('POST', '/api/notifications/read-all', notificationsReadAll);
route('GET', '/api/approvals', approvalsList);
route('POST', '/api/approvals', approvalCreate);
route('GET', '/api/approvals/stats', approvalStats);
route('GET', '/api/approvals/:id', approvalGet);
route('POST', '/api/approvals/:id/approve', approvalApprove);
route('POST', '/api/approvals/:id/reject', approvalReject);
route('POST', '/api/learner-status', learnerStatusSet);
route('GET', '/api/risk/students', riskStudents);
route('GET', '/api/risk/summary', riskSummary);
route('GET', '/api/risk/alerts', riskAlerts);
route('GET', '/api/risk/interventions', riskInterventionsList);
route('POST', '/api/risk/interventions', riskInterventionCreate);
route('PUT', '/api/risk/interventions/:id', riskInterventionUpdate);
route('GET', '/api/risk/analytics', riskAnalytics);
route('GET', '/api/risk/config', riskConfig);
route('PUT', '/api/risk/config', riskConfigSave);
route('POST', '/api/risk/ensure-evaluations', riskEnsureEvaluations);
route('POST', '/api/risk/recalculate', riskRecalculate);
route('POST', '/api/risk/recalculate-all', riskRecalculateAll);
route('POST', '/api/risk/alerts/:id/acknowledge', riskAlertAcknowledge);
route('POST', '/api/risk/alerts/:id/resolve', riskAlertResolve);
route('GET', '/api/risk/student/:id', riskStudentGet);
route('GET', '/api/reports/sf2', reportSf2);
route('GET', '/api/reports/sf4', reportSf4);
route('GET', '/api/reports/students', exportStudents);
route('POST', '/api/sf4/generate', sf4Generate);
route('GET', '/api/sf4/config', sf4ConfigGet);
route('PUT', '/api/sf4/config', sf4ConfigSave);
route('GET', '/api/sf4/history', sf4History);
route('POST', '/api/sf4/:id/finalize', sf4Finalize);
route('POST', '/api/imports/students', importStudents);
route('GET', '/api/imports/template', importTemplate);
route('GET', '/api/imports/recent', importRecent);
route('GET', '/api/imports/errors', importErrors);
route('GET', '/api/messages/conversations', messagesConversations);
route('GET', '/api/messages/thread', messagesThread);
route('GET', '/api/messages/history', messagesThread);
route('POST', '/api/messages/read', messagesMarkRead);
route('POST', '/api/messages/send', messagesSend);
route('POST', '/api/messages/unsend', messageUnsend);
  route('POST', '/api/messages/send-bulk', messagingBulk);
route('GET', '/api/telegram/status', telegramStatus);
route('GET', '/api/telegram/diagnose', telegramDiagnose);
route('POST', '/api/telegram/send', telegramSend);
route('POST', '/api/telegram/poll', async (env, session) => {
  const denied = requireAdmin(session); if (denied) return denied;
  return ok(await telegramPollBridge(env));
});
route('POST', '/api/files', filesUpload);
route('GET', '/api/files/:key', fileGet);
route('DELETE', '/api/files/:key', fileDelete);

export async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  let pathMatch = null, routeMatch = null, pathMatched = false;
  for (const r of R) {
    if (!r.re.test(path)) continue;
    pathMatched = true;
    if (r.method !== method) continue;
    const m = r.re.exec(path);
    if (m) { routeMatch = r; pathMatch = m; break; }
  }
  if (!routeMatch) {
    if (pathMatched) {
      const allow = [...new Set(R.filter((r) => r.re.test(path)).map((r) => r.method))].join(', ');
      return json({ success: false, message: `Method ${method} is not allowed for ${path}.` }, 405, { Allow: allow });
    }
    return fail(`Not found: ${method} ${path}`, 404);
  }
  const params = {};
  for (const [k, v] of Object.entries(pathMatch.groups || {})) {
    try { params[k] = decodeURIComponent(v); } catch { params[k] = v; }
  }

  const auth = routeMatch.auth;
  let session = null;
  if (auth === 'public') { /* no auth */ }
  else if (auth === 'login') { const { handleLogin } = await import('./auth.js'); return handleLogin(env, request); }
  else if (auth === 'logout') { const { handleLogout } = await import('./auth.js'); return handleLogout(env, request); }
  else if (auth === 'session-me') { const { handleSessionMe } = await import('./auth.js'); return handleSessionMe(env, request); }
  else if (auth === 'presence-heartbeat') { const { handlePresenceHeartbeat } = await import('./auth.js'); return handlePresenceHeartbeat(env, request); }
  else {
    const a = await requireSession(env, request);
    if (a.error) return a.error;
    session = a.session;
    // Guard least-privilege (stabilization 2026-12-15): server-side allowlist.
    // Guards scan + view gate log/stats + own notifications only; registry,
    // reports/exports (incl. birthdate/address/guardian phone), risk,
    // settings, users, messaging, files and QR rendering are denied here
    // regardless of any client-supplied grade/section parameters.
    if (session.role === 'Guard') {
      const guardOk =
        (method === 'POST' && path === '/api/attendance/scan') ||
        (method === 'GET' && ['/api/notifications', '/api/notifications/count', '/api/school-day', '/api/attendance/schedule', '/api/attendance/log', '/api/attendance/stats'].includes(path)) ||
        (method === 'POST' && ['/api/notifications/read', '/api/notifications/read-all'].includes(path));
      if (!guardOk) return fail('Forbidden: Guard accounts are limited to attendance scanning and gate views.', 403);
    }
  }

  try {
    return await routeMatch.handler(env, session, { request, url, params });
  } catch (err) {
    console.error('[api]', method, path, err?.stack || err?.message || err);
    return fail('An unexpected error occurred. Please try again.', 500);
  }
}
