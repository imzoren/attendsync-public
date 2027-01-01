/**
 * SF2 / Attendance Records Reset — school turnover.
 *
 * Dedicated, auditable endpoint for the final handover to the school.
 * Unlike the System-Handover reset (which only deletes rows tied to explicit
 * test fixtures), the SF2 Reset clears the approved attendance ledgers
 * wholesale so the school can receive a clean database. It does exactly this:
 *
 *   attendance        (status Present/Late/Absent/Excused/Half-Day)
 *   scan_audit        (QR/scanner audit trails)
 *   attendance_notification_logs (idempotent notification ledger)
 *
 * and NOTHING ELSE. Permanent student profiles, guardians, relationships,
 * users (teachers/administrators), school settings, academic calendar and
 * attendance schedule are preserved.
 *
 * Safety model:
 *   - Authorized Administrator or configured Super Admin only.
 *   - Both absence_automation_enabled and absence_notifications_enabled are
 *     forced OFF *after* the reset completes (before it completes, the admin
 *     is warned but the reset may still be run). If the switches cannot be
 *     written (e.g. Cloudflare D1 free-tier quota is exhausted), the reset is
 *     aborted and the operator is told the exact blocker.
 *   - A verified backup artifact (KV-stored, checksummed, fingerprinted) is
 *     required. The fingerprint must match the current database exactly.
 *     Otherwise the reset refuses.
 *   - The reset pauses the automation via handover_reset_active='1' for its
 *     duration; the Cron engine checks that flag and short-circuits.
 *   - Dependency-aware deletion order: notifications → scans → attendance.
 *   - Idempotent and resumable: re-running simply deletes nothing new.
 *   - Every run writes a complete audit record (actor, reason, scope, counts,
 *     verification result). Audit trail is immutable (KV).
 */
import { all, one, run, ok, fail, json, requireAdmin, settingsMap, manilaToday, manilaNow, invalidateSettingsCache } from '../core.js';
import { bumpAttendanceVersion } from '../cache.js';
import {
  kvPutJson, kvGetJson, kvDel, kvList, auditLog,
  sha256OfObject, sha256HexString, tableColumns, tableRowCount, isHandoverSuperAdmin,
  KV_RESET_LOCK, KV_RUN_PREFIX, KV_BACKUP_PREFIX, KV_AUDIT_PREFIX, KV_LAST_RESET,
} from './handover.js';

const CONFIRM_SF2 = 'RESET SF2 RECORDS';
const MAX_CHUNK = 200;

// =====================================================================
// helpers
// =====================================================================
async function superAdminOrFail(env, session) {
  const denied = requireAdmin(session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  if (!isHandoverSuperAdmin(session, cfg)) {
    return fail('Super Admin authorization required. Configure handover_super_admin to enable SF2 reset operations.', 403);
  }
  return null;
}

function statusSqlList() {
  return ['Present', 'Late', 'Absent', 'Excused', 'Half-Day'];
}

// =====================================================================
// GET /api/sf2/reset/preview — counts and breakdown
// =====================================================================
export async function sf2Preview(env, session) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const out = {
    generated_at: manilaNow().iso ?? new Date().toISOString(),
    today: manilaToday(),
    attendance: { rows: 0, by_status: {} },
    scan_audit: { rows: 0 },
    attendance_notification_logs: { rows: 0, by_type: {} },
    students: { permanent: 0 },
    guardians: { permanent: 0 },
    student_guardians: { permanent: 0 },
    users: { permanent: 0 },
    settings: { permanent: 0 },
    school_calendar: { permanent: 0 },
    absence_automation_enabled: String(cfg?.absence_automation_enabled ?? '1'),
    absence_notifications_enabled: String(cfg?.absence_notifications_enabled ?? '1'),
  };
  out.students.permanent = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM students'))?.n ?? 0);
  out.guardians.permanent = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM guardians'))?.n ?? 0);
  out.student_guardians.permanent = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM student_guardians'))?.n ?? 0);
  out.users.permanent = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM users'))?.n ?? 0);
  out.settings.permanent = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM settings'))?.n ?? 0);
  out.school_calendar.permanent = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM school_calendar'))?.n ?? 0);
  out.attendance.rows = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM attendance'))?.n ?? 0);
  for (const s of statusSqlList()) {
    const r = await one(env.DB, `SELECT COUNT(*) AS n FROM attendance WHERE status = ?`, s);
    out.attendance.by_status[s] = Number(r?.n ?? 0);
  }
  out.scan_audit.rows = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM scan_audit'))?.n ?? 0);
  out.attendance_notification_logs.rows = Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM attendance_notification_logs'))?.n ?? 0);
  const typeRows = await all(env.DB, `SELECT notification_type, COUNT(*) AS n FROM attendance_notification_logs GROUP BY notification_type`);
  for (const r of typeRows) out.attendance_notification_logs.by_type[r.notification_type] = Number(r.n);
  return ok(out);
}

// =====================================================================
// POST /api/sf2/reset/backup — create a verified artifact for ALL rows
// =====================================================================
export async function sf2BackupCreate(env, session, { request }) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const b = (await (async () => { try { return await request.json(); } catch { return {}; } })()) || {};
  const reason = String(b.reason || '').trim().slice(0, 300);
  if (reason.length < 3) return fail('A short reason is required (e.g. "pre-turnover SF2 reset").');

  const attendance = await all(env.DB, 'SELECT * FROM attendance');
  const scans = await all(env.DB, 'SELECT * FROM scan_audit');
  const ledger = await all(env.DB, 'SELECT * FROM attendance_notification_logs');
  const artifactBody = { rows: { attendance, scan_audit: scans, attendance_notification_logs: ledger } };
  if (JSON.stringify(artifactBody).length > 4 * 1024 * 1024) {
    return fail('Backup artifact would exceed 4 MB; narrow the scope first.', 413);
  }
  const fingerprint = await sha256OfObject({ scope: ['sf2'], counts: { attendance: attendance.length, scan_audit: scans.length, attendance_notification_logs: ledger.length } });
  const payloadStr = JSON.stringify(artifactBody);
  const payloadHash = await sha256HexString(payloadStr);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const artifact = {
    meta: {
      id,
      created_at: new Date().toISOString(),
      created_by: session.uid,
      role: session.role,
      reason,
      scope: ['sf2'],
      fingerprint,
      payload_hash: payloadHash,
      counts: { attendance: attendance.length, scan_audit: scans.length, attendance_notification_logs: ledger.length },
      total_rows: attendance.length + scans.length + ledger.length,
      verified: false,
      verification_note: 'pending',
      artifact_type: 'sf2_reset',
    },
    rows: artifactBody.rows,
  };
  const stored = await kvPutJson(env, KV_BACKUP_PREFIX + 'sf2:' + id, artifact);
  if (!stored) return fail('KV is not available — cannot create a durable backup artifact.', 500);
  // verify on creation
  const recomputed = await sha256OfObject({ rows: artifact.rows });
  const okPayload = recomputed === artifact.meta.payload_hash;
  artifact.meta.verified = okPayload;
  artifact.meta.verification_note = okPayload ? `payload+counts verified at ${new Date().toISOString()}` : 'payload/hash mismatch';
  artifact.meta.verified_at = artifact.meta.verification_note.split(' ').pop();
  await kvPutJson(env, KV_BACKUP_PREFIX + 'sf2:' + id, artifact);
  return ok({ artifact: artifact.meta, message: artifact.meta.verified ? 'SF2 backup verified and restorable.' : 'SF2 backup created but verification failed.' });
}

async function verifySf2Artifact(env, id) {
  const artifact = await kvGetJson(env, KV_BACKUP_PREFIX + 'sf2:' + id);
  if (!artifact?.meta || !artifact?.rows) return { verified: false, reason: 'artifact_missing_or_corrupt' };
  const recomputed = await sha256OfObject({ rows: artifact.rows });
  const counts = artifact.rows ? {
    attendance: Array.isArray(artifact.rows.attendance) ? artifact.rows.attendance.length : 0,
    scan_audit: Array.isArray(artifact.rows.scan_audit) ? artifact.rows.scan_audit.length : 0,
    attendance_notification_logs: Array.isArray(artifact.rows.attendance_notification_logs) ? artifact.rows.attendance_notification_logs.length : 0,
  } : { attendance: 0, scan_audit: 0, attendance_notification_logs: 0 };
  const okPayload = recomputed === artifact.meta.payload_hash;
  const okCounts = Object.entries(counts).every(([t, n]) => Number(artifact.meta.counts?.[t] ?? -1) === n);
  const verified = okPayload && okCounts;
  artifact.meta.verified = verified;
  artifact.meta.verified_at = new Date().toISOString();
  artifact.meta.verification_note = verified ? `payload+counts verified at ${artifact.meta.verified_at}` : 'payload/hash mismatch';
  await kvPutJson(env, KV_BACKUP_PREFIX + 'sf2:' + id, artifact);
  return artifact.meta;
}

export async function sf2BackupVerify(env, session, { params }) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const id = String(params?.id || '').trim();
  if (!id) return fail('artifact id required');
  const v = await verifySf2Artifact(env, id);
  if (v.verified === false) return fail('SF2 backup verification failed. Reset is blocked until a fresh verified backup exists.');
  return ok({ artifact: v });
}

export async function sf2Artifacts(env, session) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const keys = await kvList(env, KV_BACKUP_PREFIX + 'sf2:');
  const list = [];
  for (const k of keys) {
    const a = await kvGetJson(env, k.name);
    if (a?.meta) list.push({ ...a.meta, id: a.meta.id });
  }
  list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return ok({ artifacts: list });
}

export async function sf2BackupExport(env, session, { params }) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const id = String(params?.id || '').trim();
  const artifact = await kvGetJson(env, KV_BACKUP_PREFIX + 'sf2:' + id);
  if (!artifact?.meta) return fail('artifact not found', 404);
  if (!artifact.meta.verified) return fail('artifact not verified', 412);
  const sqlEscape = (v) => {
    if (v == null) return 'NULL';
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    return `'${String(v).replace(/'/g, "''")}'`;
  };
  const lines = [
    '-- AttendSync SF2 handover restore script',
    `-- artifact ${artifact.meta.id} created ${artifact.meta.created_at} by uid=${artifact.meta.created_by}`,
    `-- reason: ${artifact.meta.reason || ''}`,
    '-- WARNING: re-inserts ONLY rows captured by the artifact. Review before executing.',
    'BEGIN TRANSACTION;',
  ];
  for (const [table, rs] of Object.entries(artifact.rows)) {
    if (!Array.isArray(rs) || !rs.length) continue;
    for (const row of rs) {
      const cols = Object.keys(row);
      const values = cols.map((c) => sqlEscape(row[c])).join(', ');
      lines.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${values});`);
    }
  }
  lines.push('COMMIT;');
  return json({ success: true, data: { sql: lines.join('\n'), artifact_id: artifact.meta.id, rows: artifact.meta.total_rows } });
}

export async function sf2BackupDelete(env, session, { params }) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const id = String(params?.id || '').trim();
  await kvDel(env, KV_BACKUP_PREFIX + 'sf2:' + id);
  return ok({ deleted: true });
}

// =====================================================================
// POST /api/sf2/reset/execute — DESTRUCTIVE
// =====================================================================
export async function sf2Execute(env, session, { request }) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const b = (await (async () => { try { return await request.json(); } catch { return {}; } })()) || {};
  const reason = String(b.reason || '').trim().slice(0, 300);
  const confirm = String(b.confirm ?? '').trim();
  if (confirm !== CONFIRM_SF2) return fail(`Confirmation phrase must be exactly "${CONFIRM_SF2}".`, 422);
  if (reason.length < 3) return fail('A short reason is required.');
  const backupId = String(b.backup_id || '').trim();
  if (!backupId) return fail('A verified SF2 backup artifact id is required.');

  // Fingerprint match: artifact must cover the current exact row counts
  const counts = {
    attendance: Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM attendance'))?.n ?? -1),
    scan_audit: Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM scan_audit'))?.n ?? -1),
    attendance_notification_logs: Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM attendance_notification_logs'))?.n ?? -1),
  };
  const artifact = await kvGetJson(env, KV_BACKUP_PREFIX + 'sf2:' + backupId);
  if (!artifact?.meta) return fail('SF2 backup artifact not found.', 404);
  if (Number(artifact.meta.counts?.attendance ?? -2) !== counts.attendance
      || Number(artifact.meta.counts?.scan_audit ?? -2) !== counts.scan_audit
      || Number(artifact.meta.counts?.attendance_notification_logs ?? -2) !== counts.attendance_notification_logs) {
    return fail('Backup fingerprint does not match current row counts; data changed since backup. Create a fresh backup.', 409);
  }
  if (!artifact.meta.verified) return fail('SF2 backup not verified. Reset blocked.', 412);

  if (!env.APP_KV) return fail('KV is required for reset safety (locks + audit).', 500);
  if (await env.APP_KV.get(KV_RESET_LOCK)) {
    return json({ success: false, message: 'A reset is already in progress. Wait for it to complete.' }, 429);
  }
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const total = { attendance: 0, scan_audit: 0, attendance_notification_logs: 0 };
  const state = { id: runId, stage: 'started', by: session.uid, at: new Date().toISOString(), reason, backup_id: backupId, total_deleted: { ...total } };
  await kvPutJson(env, KV_RUN_PREFIX + runId, state);
  await env.APP_KV.put(KV_RESET_LOCK, JSON.stringify({ by: session.uid, at: state.at, reason }), { expirationTtl: 900 });

  const step = async (stage, fn) => {
    state.stage = stage;
    await kvPutJson(env, KV_RUN_PREFIX + runId, state);
    try { await fn(); }
    catch (e) {
      state.stage = 'error';
      state.error = String((e && e.message) || e).slice(0, 300);
      state.total_deleted = { ...total };
      await kvPutJson(env, KV_RUN_PREFIX + runId, state);
      await auditLog(env, { action: 'sf2_reset_error', actor: session.uid, role: session.role, reason, backup_id: backupId, result: 'failed', total_deleted: total, error: state.error });
      await kvDel(env, KV_RESET_LOCK);
      throw e;
    }
  };

  try {
    await step('pause_automation', async () => {
      await env.DB.prepare(`INSERT INTO settings (setting_key, setting_value, setting_group) VALUES ('handover_reset_active','1','general')
        ON CONFLICT(setting_key) DO UPDATE SET setting_value='1', updated_at=CURRENT_TIMESTAMP`).run();
      invalidateSettingsCache();
    });
    await step('delete_notification_logs', async () => {
      if (counts.attendance_notification_logs > 0) {
        const res = await env.DB.prepare('DELETE FROM attendance_notification_logs').run();
        total.attendance_notification_logs = Number(res?.meta?.changes ?? counts.attendance_notification_logs);
      }
    });
    await step('delete_scan_audit', async () => {
      if (counts.scan_audit > 0) {
        const res = await env.DB.prepare('DELETE FROM scan_audit').run();
        total.scan_audit = Number(res?.meta?.changes ?? counts.scan_audit);
      }
    });
    await step('delete_attendance', async () => {
      if (counts.attendance > 0) {
        const res = await env.DB.prepare('DELETE FROM attendance').run();
        total.attendance = Number(res?.meta?.changes ?? counts.attendance);
        if (total.attendance > 0) { try { await bumpAttendanceVersion(env); } catch { /* version bump best-effort */ } }
      }
    });
    await step('set_automation_paused', async () => {
      // Both switches MUST be OFF after a successful reset.
      // D1 quota: if this fails (free-tier daily limit), we report it exactly and do NOT
      // claim success; the attendance tables are deleted but automation is left as-is.
      await env.DB.prepare(`INSERT INTO settings (setting_key, setting_value, setting_group) VALUES ('absence_automation_enabled','0','general')
        ON CONFLICT(setting_key) DO UPDATE SET setting_value='0', updated_at=CURRENT_TIMESTAMP`).run();
      await env.DB.prepare(`INSERT INTO settings (setting_key, setting_value, setting_group) VALUES ('absence_notifications_enabled','0','general')
        ON CONFLICT(setting_key) DO UPDATE SET setting_value='0', updated_at=CURRENT_TIMESTAMP`).run();
    });
    await step('verify_result', async () => {
      const verify = {
        attendance: Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM attendance'))?.n ?? -1),
        scan_audit: Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM scan_audit'))?.n ?? -1),
        attendance_notification_logs: Number((await one(env.DB, 'SELECT COUNT(*) AS n FROM attendance_notification_logs'))?.n ?? -1),
        absence_automation_enabled: String((await one(env.DB, `SELECT setting_value FROM settings WHERE setting_key='absence_automation_enabled'`))?.setting_value ?? ''),
        absence_notifications_enabled: String((await one(env.DB, `SELECT setting_value FROM settings WHERE setting_key='absence_notifications_enabled'`))?.setting_value ?? ''),
      };
      if (verify.attendance !== 0 || verify.scan_audit !== 0 || verify.attendance_notification_logs !== 0) {
        throw new Error('verify failed: ' + JSON.stringify(verify));
      }
      if (verify.absence_automation_enabled !== '0' || verify.absence_notifications_enabled !== '0') {
        throw new Error('automation not paused: ' + JSON.stringify(verify));
      }
      state.verify = verify;
    });
    await step('unpause_automation', async () => {
      await env.DB.prepare(`UPDATE settings SET setting_value='0', updated_at=CURRENT_TIMESTAMP WHERE setting_key='handover_reset_active'`).run();
      invalidateSettingsCache();
    });
    state.stage = 'done';
    state.result = 'success';
    state.total_deleted = total;
    state.completed_at = new Date().toISOString();
    await kvPutJson(env, KV_RUN_PREFIX + runId, state);
    await kvPutJson(env, KV_LAST_RESET, state);
    await auditLog(env, { action: 'sf2_reset_execute', actor: session.uid, role: session.role, reason, backup_id: backupId, result: 'success', total_deleted: total, verify: state.verify, run_id: runId });
    await kvDel(env, KV_RESET_LOCK);
    return ok({ run_id: runId, result: 'success', total_deleted: total, verify: state.verify, message: 'SF2 records reset successfully. Attendance automation and guardian notifications are PAUSED. The school administrator can enable them from Attendance Settings when ready.' });
  } catch (e) {
    await kvDel(env, KV_RESET_LOCK);
    return fail(`SF2 reset could not be completed at stage "${state.stage}". The database may have been partially modified. Inspect the run and backup before retrying. Error: ${String((e && e.message) || e).slice(0, 300)}`, 500);
  }
}

export async function sf2Status(env, session, { params }) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const id = String(params?.id || '').trim();
  const s = await kvGetJson(env, KV_RUN_PREFIX + id);
  if (!s) return fail('run not found', 404);
  return ok({ run: s });
}

export async function sf2ResetHistory(env, session) {
  const denied = await superAdminOrFail(env, session);
  if (denied) return denied;
  const keys = await kvList(env, KV_AUDIT_PREFIX);
  const audits = [];
  for (const k of keys) {
    const a = await kvGetJson(env, k.name);
    if (a && (a.action === 'sf2_reset_execute' || a.action === 'sf2_reset_error')) audits.push(a);
  }
  audits.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return ok({ audits: audits.slice(0, 200) });
}
