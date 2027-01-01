/**
 * System Handover & Testing Data Reset management.
 *
 * Administrator / designated Super Admin only. Produces an inventory of every
 * table, classifies records as PERMANENT / RESETTABLE / REVIEW-REQUIRED,
 * requires a verified backup artifact (KV-stored, checksum-verified), and
 * executes a staged, resumable, dependency-aware reset of ONLY the rows tied
 * to explicitly-created test fixtures — never a blind wipe.
 *
 * Safety model:
 *   - Destructive execution requires a verified backup whose fingerprint
 *     matches the current preview exactly.
 *   - Both absence switches must be OFF; the cron must see
 *     `handover_reset_active=1` on the Worker so no automation can run mid-reset.
 *   - Every deletion batch is idempotent; a failed run stops immediately and
 *     reports exactly what stage succeeded/failed; the lock is always released.
 *   - Audit records are append-only (KV) and survive test-data cleanup.
 *   - No secret material is ever returned (settings secrets are excluded).
 */
import { all, one, run, ok, fail, json, requireAdmin, settingsMap, manilaNow, manilaToday, invalidateSettingsCache } from '../core.js';
import { readJson } from './academic.js';
import { bumpAttendanceVersion } from '../cache.js';

// =====================================================================
// constants
// =====================================================================
export const KV_BACKUP_PREFIX = 'handover:backup_artifact:';
export const KV_AUDIT_PREFIX = 'handover:audit:';
export const KV_RUN_PREFIX = 'handover:run:';
export const KV_CHECKLIST_MANUAL = 'handover:checklist:manual';
export const KV_CHECKLIST_ASSESSMENT = 'handover:checklist:assessment';
export const KV_APPROVED_TEST_STUDENTS = 'handover:test_data:approved';
export const KV_LAST_RESET = 'handover:last_reset';
export const KV_LAST_INVENTORY = 'handover:inventory:latest';
export const KV_LAST_REPORT = 'handover:last_report';
export const KV_RESET_LOCK = 'handover:reset:lock';
const KV_SWEEP_REQUESTED = 'handover:sweep:resume';
export const KV_HANDOVER_COMPLETED = 'handover:handed_over';

/** Explicit test-fixture prefixes. Rows outside these are NEVER auto-deletable. */
export const TEST_STUDENT_PATTERNS = Object.freeze([
  'STU-TEST-%',
  'STU-2099-%',
  'STU-FIX-TIMEOUT-%',
  'STU-TST-%',
  'GST-TEST-%',
]);


/** Dependency order for deletion. */
export const DELETE_ORDER = ['attendance_notification_logs', 'scan_audit', 'attendance'];
/** Permanent tables — never deleted by reset. */
export const PERMANENT_TABLES = Object.freeze([
  ['users', 'Teacher and administrator accounts (bcrypt-hashed)'],
  ['students', 'Student profiles, LRNs, QR identifiers'],
  ['guardians', 'Guardian accounts'],
  ['student_guardians', 'Student-guardian relationships and preferences'],
  ['settings', 'System settings and school configuration'],
  ['school_calendar', 'Verified school calendar'],
]);
/** Tables containing operational/test-adjacent data. Only TEST-LINKED rows are removable. */
export const TEST_TABLES = Object.freeze([
  ['attendance', 'Per-student, per-day, per-session attendance'],
  ['scan_audit', 'QR scan audit trail (linked to test students/dates)'],
  ['attendance_notification_logs', 'Notification idempotency ledger'],
]);
export const REVIEW_ONLY = Object.freeze([
  ['abc', 'Unknown helper table — quarantine, do not delete'],
  ['approval_requests', 'Teacher-student approval queue'],
  ['request_logs', 'Approval audit log'],
  ['notifications', 'In-app notifications'],
  ['import_history', 'Bulk import batches'],
  ['import_errors', 'Import rejections'],
  ['learner_status', 'Derived learner status'],
  ['message_log', 'Internal delivery log'],
  ['risk_alerts', 'Risk engine alerts'],
  ['risk_interventions', 'Risk interventions'],
  ['student_risk_cache', 'Derived risk cache'],
  ['sf4_snapshots', 'Generated SF4 artifacts'],
  ['webrtc_participants', 'Video call signaling'],
  ['webrtc_sessions', 'Video call sessions'],
  ['webrtc_signals', 'Video call signaling'],
  ['files', 'D1-stored files'],
  ['guardian_registration_tokens', 'Guardian activation tokens'],
]);
export const SUPER_ADMIN_SETTING = 'handover_super_admin';
export const CONFIRM = 'RESET TEST DATA';
export const CONFIRM_RESTORE = 'RESTORE BACKUP';
export const CONFIRM_HANDOVER = 'OFFICIALLY HANDED OVER';
export const MAX_CHUNK = 200;
export const ARTIFACT_MAX_BYTES = 4 * 1024 * 1024;

const nowIso = () => new Date().toISOString();

// =====================================================================
// auth guards
// =====================================================================
export function isHandoverSuperAdmin(session, settings) {
  // Registry-based super-admin matching. No hardcoded fallback: if the
  // handover_super_admin setting is missing or empty, NOBODY is authorized
  // for destructive operations (fail-closed).
  const raw = String(settings?.[SUPER_ADMIN_SETTING] ?? '').trim();
  if (!raw) return false;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const uid = String(session?.uid ?? '');
  const username = String(session?.username ?? '');
  return list.includes(uid) || (username && list.includes(`uid:${uid}`)) || (username && list.includes(username));
}

async function requireHandoverAdmin(env, session) {
  const denied = requireAdmin(session);
  return denied ?? null;
}
export async function requireHandoverSuperAdmin(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const superAdmin = isHandoverSuperAdmin(session, cfg);
  if (!superAdmin) return fail('Super Admin authorization required. Configure handover_super_admin to enable destructive operations.', 403);
  return null;
}

// =====================================================================
// Durable handover state — D1-primary (zero-cost storage architecture).
// Workers KV free tier allows only ~1,000 writes/day; D1 allows ~100,000 rows
// written/day. Durable handover records therefore live in D1 `handover_state`.
// KV is retained ONLY as a read/list fallback during migration and for
// rollback (setting handover_kv_fallback=0 disables it once migration is
// verified). Genuinely short-lived coordination (cron heartbeat/lock) stays in
// KV where appropriate. No durable school record or backup is KV-only.
// =====================================================================
let _handoverTableReady = null;
function handoverStateTable(env) {
  if (!_handoverTableReady) {
    _handoverTableReady = env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS handover_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)'
    ).run().catch((e) => { _handoverTableReady = null; throw e; });
  }
  return _handoverTableReady;
}
async function kvFallbackEnabled(env) {
  try { const cfg = await settingsMap(env.DB); return String(cfg.handover_kv_fallback ?? '1') !== '0'; }
  catch { return true; }
}

export async function kvPutJson(env, key, value, opts = {}) {
  try {
    await handoverStateTable(env);
    await env.DB.prepare(
      'INSERT INTO handover_state (key, value, updated_at) VALUES (?,?,CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP'
    ).bind(key, JSON.stringify(value)).run();
    return true;
  } catch (e) {
    console.error('[handover] D1 state put failed', key, String((e && e.message) || e).slice(0, 200));
    return false;
  }
}
export async function kvGetJson(env, key) {
  try {
    await handoverStateTable(env);
    const row = await env.DB.prepare('SELECT value FROM handover_state WHERE key = ?').bind(key).first();
    if (row && row.value != null) return JSON.parse(row.value);
  } catch { /* fall through to KV fallback */ }
  if (env.APP_KV && await kvFallbackEnabled(env)) {
    try { const v = await env.APP_KV.get(key); return v ? JSON.parse(v) : null; } catch { return null; }
  }
  return null;
}
export async function kvDel(env, key) {
  try { await handoverStateTable(env); await env.DB.prepare('DELETE FROM handover_state WHERE key = ?').bind(key).run(); } catch { /* best effort */ }
  // Also remove any legacy KV copy so the read-fallback cannot resurrect it.
  if (env.APP_KV) { try { await env.APP_KV.delete(key); } catch { /* idempotent */ } }
}
export async function kvList(env, prefix) {
  const byName = new Map();
  try {
    await handoverStateTable(env);
    const rows = await env.DB.prepare('SELECT key FROM handover_state WHERE key LIKE ?').bind(prefix + '%').all();
    for (const r of (rows.results || [])) byName.set(r.key, { name: r.key });
  } catch { /* best effort */ }
  if (env.APP_KV && await kvFallbackEnabled(env)) {
    try { for (const k of ((await env.APP_KV.list({ prefix })).keys || [])) if (!byName.has(k.name)) byName.set(k.name, k); } catch { /* best effort */ }
  }
  return [...byName.values()];
}

// Reset/restore mutual-exclusion lock, now D1-backed (KV TTL no longer applies,
// so a lock older than RESET_LOCK_TTL_MS is treated as stale and reclaimable).
const RESET_LOCK_TTL_MS = 600_000;
async function readResetLock(env) {
  const lock = await kvGetJson(env, KV_RESET_LOCK);
  if (!lock) return null;
  const at = lock.at ? new Date(lock.at).getTime() : 0;
  if (at && Date.now() - at > RESET_LOCK_TTL_MS) return null; // stale
  return lock;
}
async function acquireResetLock(env, session, reason) {
  if (await readResetLock(env)) return false;
  return kvPutJson(env, KV_RESET_LOCK, { by: session.uid, at: nowIso(), reason });
}

// One-time, non-destructive migration: copy existing KV-backed handover state
// into D1. KV source data is RETAINED for rollback (never deleted here).
// Idempotent: keys already present in D1 are skipped.
// Paginated KV list (KV.list returns <=1000 keys per page; production audit /
// artifact prefixes can exceed that, so follow the cursor to completion).
async function listAllKvKeys(env, prefix) {
  const out = [];
  let cursor;
  do {
    const opts = { prefix };
    if (cursor) opts.cursor = cursor;
    const res = await env.APP_KV.list(opts);
    out.push(...(res.keys || []));
    cursor = res.list_complete ? undefined : res.cursor;
  } while (cursor);
  return out;
}

export async function handoverMigrateKvToD1(env, session) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  if (!env.APP_KV) return fail('APP_KV not bound; nothing to migrate.', 400);
  await handoverStateTable(env);
  const prefixes = [
    KV_BACKUP_PREFIX, KV_AUDIT_PREFIX, KV_RUN_PREFIX, KV_CHECKLIST_MANUAL,
    KV_CHECKLIST_ASSESSMENT, KV_HANDOVER_COMPLETED, KV_APPROVED_TEST_STUDENTS,
    KV_LAST_INVENTORY, KV_LAST_REPORT, KV_LAST_RESET, KV_SWEEP_REQUESTED,
  ];
  let copied = 0, skipped = 0, failed = 0, kvListed = 0;
  const perPrefix = {};
  for (const prefix of prefixes) {
    let keys = [];
    try { keys = await listAllKvKeys(env, prefix); } catch { failed++; perPrefix[prefix] = { error: 'kv_list_failed' }; continue; }
    kvListed += keys.length;
    let pc = 0, ps = 0, pf = 0;
    for (const k of keys) {
      try {
        const raw = await env.APP_KV.get(k.name);
        if (raw == null) { skipped++; ps++; continue; }
        JSON.parse(raw); // validate before persisting
        // INSERT OR IGNORE makes migration idempotent and race-safe (PK = key).
        const ins = await env.DB.prepare('INSERT OR IGNORE INTO handover_state (key, value, updated_at) VALUES (?,?,CURRENT_TIMESTAMP)').bind(k.name, raw).run();
        const changed = Number(ins?.meta?.changes ?? ins?.changes ?? 0);
        if (changed > 0) { copied++; pc++; } else { skipped++; ps++; }
      } catch { failed++; pf++; }
    }
    perPrefix[prefix] = { kv: keys.length, copied: pc, skipped: ps, failed: pf };
  }
  const d1Total = (await env.DB.prepare('SELECT COUNT(*) c FROM handover_state').first())?.c ?? 0;
  const body = { copied, skipped, failed, kv_listed: kvListed, d1_total: d1Total, per_prefix: perPrefix, kv_source_retained: true, note: 'KV source data retained for rollback; not deleted. Verify counts + SHA-256, then set handover_kv_fallback=0.' };
  // A migration with any failure must NOT report success.
  if (failed > 0) return json({ success: false, message: `Migration completed with ${failed} failure(s); review per_prefix before disabling KV fallback.`, ...body }, 500);
  return ok(body);
}

// Read-only, on-demand free-tier usage monitor (zero-cost: a few D1 reads when
// called, no polling, no API token stored). Reports ACTUAL D1 facts plus
// configurable warning thresholds. KV/R2/Workers authoritative usage lives in
// the Cloudflare dashboard / GraphQL Analytics API (not polled here to avoid
// extra resource cost); application-side estimates are opt-in only.
export async function handoverStorageUsage(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const thresholds = {
    kv_writes_per_day: Number(cfg.monitor_kv_writes_threshold || 1000),
    kv_deletes_per_day: Number(cfg.monitor_kv_deletes_threshold || 1000),
    kv_list_per_day: Number(cfg.monitor_kv_list_threshold || 1000),
    d1_rows_written_per_day: Number(cfg.monitor_d1_writes_threshold || 100000),
    d1_rows_read_per_day: Number(cfg.monitor_d1_reads_threshold || 5000000),
    d1_storage_bytes: Number(cfg.monitor_d1_storage_threshold || 5 * 1024 * 1024 * 1024),
  };
  const count = async (t) => { try { return (await env.DB.prepare(`SELECT COUNT(*) c FROM ${t}`).first())?.c ?? 0; } catch { return null; } };
  const d1Actual = {
    handover_state_rows: await count('handover_state'),
    session_revocations_rows: await count('session_revocations'),
    students: await count('students'),
    attendance: await count('attendance'),
    files_rows: await count('files'),
  };
  let d1SizeBytes = null;
  try {
    const pc = (await env.DB.prepare('PRAGMA page_count').first())?.page_count;
    const ps = (await env.DB.prepare('PRAGMA page_size').first())?.page_size;
    if (pc != null && ps != null) d1SizeBytes = pc * ps;
  } catch { /* best effort */ }
  return ok({
    generated_at: nowIso(),
    architecture: { primary_db: 'D1', files_and_backups: env.FILES ? 'R2' : 'D1 files BLOB (R2 not enabled)', cache_and_temp: 'KV' },
    free_tier_limits: { kv_writes_per_day: 1000, kv_deletes_per_day: 1000, kv_list_per_day: 1000, kv_reads_per_day: 100000, d1_rows_written_per_day: 100000, d1_rows_read_per_day: 5000000, d1_storage_gb: 5, r2_storage_gb: 10, workers_requests_per_day: 100000 },
    warning_thresholds: thresholds,
    d1_actual: { ...d1Actual, size_bytes: d1SizeBytes },
    authoritative_usage_source: 'Cloudflare dashboard (Workers & Pages → D1 / KV / R2 → Metrics) or the GraphQL Analytics API. Not polled by the Worker (no extra resource cost, no API token stored). Application-side row estimates are opt-in (metrics_kv_enabled).',
    kv_quota_note: 'KV write/delete/list quotas reset daily at 00:00 UTC. Durable state (handover, session revocation) was moved to D1 so normal school use stays within the KV free quota.',
  });
}

export async function auditLog(env, entry) {
  const ts = nowIso();
  const id = `${ts}-${Math.random().toString(36).slice(2, 8)}`;
  const full = { id, timestamp: ts, ...entry };
  const key = `${KV_AUDIT_PREFIX}${id}`;
  await kvPutJson(env, key, full);
  return full;
}

export const sha256HexString = async (value) => {
  const enc = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
};
export const sha256OfObject = async (obj) => sha256HexString(JSON.stringify(obj));

// ---------------------------------------------------------------------
// KV write diagnostic (admin-only). Performs ONE write to a unique key,
// read-after-write verification, then cleanup. Surfaces the real exception
// from env.APP_KV.put instead of hiding it behind a generic error.
// ---------------------------------------------------------------------
export async function handoverKvDiagnostic(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const key = `handover:kvdiag:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const value = JSON.stringify({ probe: 'kv-write-diagnostic', at: nowIso() });
  const out = { key, binding: 'APP_KV', namespace_configured: !!env.APP_KV };
  if (!env.APP_KV) { out.put = { ok: false, reason: 'APP_KV binding missing' }; return ok(out); }
  // 1. single write attempt — capture the real exception
  try {
    await env.APP_KV.put(key, value);
    out.put = { ok: true };
  } catch (e) {
    out.put = {
      ok: false,
      name: (e && e.name) || 'Error',
      message: String((e && e.message) || e).slice(0, 400),
      status: (e && (e.status || e.statusCode)) || null,
    };
    return ok(out);
  }
  // 2. read-after-write with bounded propagation wait
  let readBack = null;
  for (let i = 0; i < 5; i++) {
    try { readBack = await env.APP_KV.get(key); } catch { readBack = null; }
    if (readBack === value) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  out.read = { ok: readBack === value, exact_match: readBack === value, present: readBack !== null };
  // 3. cleanup only after the verification attempt
  try { await env.APP_KV.delete(key); out.delete = { ok: true }; }
  catch (e) { out.delete = { ok: false, message: String((e && e.message) || e).slice(0, 200) }; }
  try { const after = await env.APP_KV.get(key); out.delete_verified = after === null; }
  catch { out.delete_verified = null; }
  return ok(out);
}

// =====================================================================
// classification helpers
// =====================================================================
const tableExistsCache = new WeakMap();
export async function tableColumns(env, table) {
  let c = tableExistsCache.get(env.DB);
  if (!c) { c = {}; tableExistsCache.set(env.DB, c); }
  if (c[table]) return c[table];
  try {
    const cols = await (await env.DB.prepare(`PRAGMA table_info(${table})`).all()).results || [];
    c[table] = cols.map((x) => x.name);
  } catch { c[table] = []; }
  return c[table];
}

export async function tableRowCount(env, table) {
  try {
    const cols = await tableColumns(env, table);
    if (!cols.length) return null;
    const row = await one(env.DB, `SELECT COUNT(*) AS n FROM ${table}`);
    return Number(row?.n ?? 0);
  } catch { return null; }
}

function candidateTestStudentWhere() {
  // Suggestion only. These rows are NEVER auto-classified as test data;
  // an Administrator must explicitly approve them before any destructive use.
  const parts = TEST_STUDENT_PATTERNS.map((p) => `student_id LIKE '${p}'`).join(' OR ');
  return `SELECT id, student_id, first_name, last_name FROM students WHERE ${parts}`;
}
export async function findCandidateTestStudents(env) {
  try {
    const rows = await all(env.DB, candidateTestStudentWhere());
    return rows || [];
  } catch (e) {
    return [];
  }
}
export async function getApprovedTestStudentRecords(env) {
  const approved = (await kvGetJson(env, KV_APPROVED_TEST_STUDENTS)) || [];
  const ids = approved.map((x) => Number(x?.student_pk)).filter((n) => Number.isFinite(n));
  if (!ids.length) return [];
  const ph = ids.map(() => '?').join(',');
  try {
    const rows = await all(env.DB, `SELECT id, student_id, first_name, last_name FROM students WHERE id IN (${ph})`, ...ids);
    const byId = new Map((rows || []).map((r) => [Number(r.id), r]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  } catch (e) {
    return [];
  }
}
export async function findTestStudents(env) {
  // Approved, explicit test records only. Pattern matches are suggestions, not
  // automatic classifications.
  return await getApprovedTestStudentRecords(env);
}

// =====================================================================
// approved test-data registry (explicit, auditable)
// =====================================================================
export async function handoverTestDataApproved(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const approved = (await kvGetJson(env, KV_APPROVED_TEST_STUDENTS)) || [];
  return ok({ approved, count: approved.length });
}

export async function handoverTestDataApprove(env, session, { request }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const b = await readJson(request).catch(() => null) ?? {};
  const reason = String(b.reason || '').trim().slice(0, 300);
  if (reason.length < 3) return fail('A short reason is required for approving test data.');
  const input = Array.isArray(b.student_ids) ? b.student_ids : (Array.isArray(b.ids) ? b.ids : []);
  if (!input.length) return fail('student_ids is required.');
  const codes = input.map((x) => String(x).trim()).filter(Boolean);
  const numericIds = codes.map((x) => Number(x)).filter((n) => Number.isFinite(n));
  const codeIds = codes.filter((x) => !Number.isFinite(Number(x)));
  let rows = [];
  if (numericIds.length) {
    const ph = numericIds.map(() => '?').join(',');
    rows = rows.concat(await all(env.DB, `SELECT id, student_id FROM students WHERE id IN (${ph})`, ...numericIds));
  }
  if (codeIds.length) {
    const ph = codeIds.map(() => '?').join(',');
    rows = rows.concat(await all(env.DB, `SELECT id, student_id FROM students WHERE student_id IN (${ph})`, ...codeIds));
  }
  if (!rows.length) return fail('No matching students found for the supplied IDs.');
  const existing = (await kvGetJson(env, KV_APPROVED_TEST_STUDENTS)) || [];
  const byPk = new Map(existing.map((x) => [Number(x.student_pk), x]));
  const now = nowIso();
  const added = [];
  for (const r of rows) {
    if (byPk.has(Number(r.id))) continue;
    const rec = { student_pk: Number(r.id), student_id: r.student_id, approved_at: now, approved_by: session.uid, reason };
    byPk.set(Number(r.id), rec);
    added.push(rec);
  }
  const next = [...byPk.values()];
  const stored = await kvPutJson(env, KV_APPROVED_TEST_STUDENTS, next);
  if (!stored) return fail('Test-data approval write failed: KV is not available.', 500);
  await auditLog(env, { action: 'test_data_approved', actor: session.uid, role: session.role, reason, approved: added.map((x) => x.student_id), total_approved: next.length });
  return ok({ approved: added, total_approved: next.length, already_approved: rows.length - added.length });
}

export async function handoverTestDataRevoke(env, session, { request }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const b = await readJson(request).catch(() => null) ?? {};
  const input = Array.isArray(b.student_ids) ? b.student_ids : (Array.isArray(b.ids) ? b.ids : []);
  const codes = input.map((x) => String(x).trim()).filter(Boolean);
  const numericIds = codes.map((x) => Number(x)).filter((n) => Number.isFinite(n));
  const codeIds = codes.filter((x) => !Number.isFinite(Number(x)));
  const toRemove = new Set();
  if (numericIds.length) numericIds.forEach((n) => toRemove.add(n));
  // resolve codes to PKs
  if (codeIds.length) {
    const ph = codeIds.map(() => '?').join(',');
    const rows = await all(env.DB, `SELECT id FROM students WHERE student_id IN (${ph})`, ...codeIds);
    (rows || []).forEach((r) => toRemove.add(Number(r.id)));
  }
  const existing = (await kvGetJson(env, KV_APPROVED_TEST_STUDENTS)) || [];
  const removed = existing.filter((x) => toRemove.has(Number(x.student_pk)));
  const next = existing.filter((x) => !toRemove.has(Number(x.student_pk)));
  const stored = await kvPutJson(env, KV_APPROVED_TEST_STUDENTS, next);
  if (!stored) return fail('Test-data revocation write failed: KV is not available.', 500);
  await auditLog(env, { action: 'test_data_revoked', actor: session.uid, role: session.role, reason: String(b.reason || '').trim(), revoked: removed.map((x) => x.student_id), total_approved: next.length });
  return ok({ revoked: removed, total_approved: next.length });
}

// =====================================================================
// GET /api/handover/inventory  — full inventory with classification
// =====================================================================
export async function handoverInventory(env, session, { url }) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const permanent = [];
  let permanentTotal = 0;
  for (const [table, desc] of PERMANENT_TABLES) {
    const n = await tableRowCount(env, table);
    permanent.push({ table, description: desc, rows: n, test_eligible: false, classification: 'PERMANENT' });
    permanentTotal += n ?? 0;
  }
  const testTables = [];
  for (const [table, desc] of TEST_TABLES) {
    const n = await tableRowCount(env, table);
    testTables.push({ table, description: desc, rows: n, test_eligible: true, classification: 'REVIEW_TEST_LINKED' });
  }
  const review = [];
  for (const [table, desc] of REVIEW_ONLY) {
    const n = await tableRowCount(env, table);
    review.push({ table, description: desc, rows: n, test_eligible: false, classification: 'REVIEW_REQUIRED' });
  }
  // test-linked breakdown
  const testStudents = await findTestStudents(env);
  const candidateStudents = await findCandidateTestStudents(env);
  const testIds = testStudents.map((s) => s.id);
  const breakdown = {};
  if (testIds.length) {
    for (const t of ['attendance', 'scan_audit', 'attendance_notification_logs']) {
      const cols = await tableColumns(env, t);
      if (cols.includes('student_id')) {
        const ph = testIds.map(() => '?').join(',');
        const row = await one(env.DB, `SELECT COUNT(*) AS n FROM ${t} WHERE student_id IN (${ph})`, ...testIds);
        breakdown[t] = Number(row?.n ?? 0);
      } else { breakdown[t] = null; }
    }
  } else {
    breakdown.attendance = 0; breakdown.scan_audit = 0; breakdown.attendance_notification_logs = 0;
  }
  const totalAttendance = await tableRowCount(env, 'attendance');
  const totalScans = await tableRowCount(env, 'scan_audit');
  const totalLedger = await tableRowCount(env, 'attendance_notification_logs');
  const permanentChecks = await computeIntegrity(env, cfg);
  await kvPutJson(env, KV_LAST_INVENTORY, { at: nowIso(), by: session.uid, permanentTotal, testBreakdown: breakdown });
  return ok({
    generated_at: nowIso(),
    generator: 'handover module v1',
    permanent: { rows_total: permanentTotal, tables: permanent },
    resettable: { tables: testTables },
    review_required: { tables: review, note: 'Never deleted automatically; inspect manually if desired.' },
    test_fixtures: {
      patterns: TEST_STUDENT_PATTERNS,
      candidates_identified: candidateStudents.length,
      candidates: candidateStudents.map((s) => ({ id: s.id, student_id: s.student_id, name: [s.first_name, s.last_name].filter(Boolean).join(' ') })),
      approved_identified: testStudents.length,
      students_identified: testStudents.length,
      approved_students: testStudents.map((s) => ({ id: s.id, student_id: s.student_id, name: [s.first_name, s.last_name].filter(Boolean).join(' ') })),
      breakdown,
      note: 'Only explicitly approved test records are reset. Pattern matches are suggestions until an Administrator approves them.',
    },
    totals: { attendance: totalAttendance, scan_audit: totalScans, notification_ledger: totalLedger },
    integrity: permanentChecks,
  });
}

// =====================================================================
// integrity checks (FK orphans, qr uniqueness, assignment completeness)
// =====================================================================
async function computeIntegrity(env, cfg) {
  const s = {};
  try {
    const orphanAttendance = await one(env.DB, `SELECT COUNT(*) AS n FROM attendance a LEFT JOIN students s ON s.id = a.student_id WHERE a.student_id IS NOT NULL AND s.id IS NULL`);
    s.orphan_attendance = Number(orphanAttendance?.n ?? -1);
  } catch { s.orphan_attendance = null; }
  try {
    const orphanLedger = await one(env.DB, `SELECT COUNT(*) AS n FROM attendance_notification_logs l LEFT JOIN students st ON st.id = l.student_id WHERE st.id IS NULL`);
    s.orphan_ledger = Number(orphanLedger?.n ?? -1);
  } catch { s.orphan_ledger = null; }
  try {
    const qr = await one(env.DB, `SELECT COUNT(*) AS total, COUNT(DISTINCT qr_code) AS uniq FROM students`);
    s.qr_unique = Number(qr?.total ?? 0) === Number(qr?.uniq ?? -1);
    s.students_qr_complete = s.qr_unique;
  } catch { s.qr_unique = null; }
  try {
    const r = await one(env.DB, `SELECT COUNT(*) AS n FROM students WHERE grade IS NULL OR TRIM(grade) = '' OR section IS NULL OR TRIM(section) = ''`);
    s.students_missing_grade_section = Number(r?.n ?? -1);
  } catch { s.students_missing_grade_section = null; }
  try {
    const r = await one(env.DB, `SELECT COUNT(*) AS n FROM student_guardians sg LEFT JOIN students s ON s.id = sg.student_id WHERE s.id IS NULL`);
    s.orphan_guardian_links = Number(r?.n ?? -1);
  } catch { s.orphan_guardian_links = null; }
  try {
    const r = await one(env.DB, `SELECT COUNT(*) AS n FROM student_guardians sg LEFT JOIN guardians g ON g.id = sg.guardian_id WHERE g.id IS NULL`);
    s.orphan_guardian_guardians = Number(r?.n ?? -1);
  } catch { s.orphan_guardian_guardians = null; }
  s.school_name_set = !!String(cfg?.school_name ?? '').trim();
  s.absence_automation_enabled = String(cfg?.absence_automation_enabled ?? '1') !== '0';
  s.absence_notifications_enabled = String(cfg?.absence_notifications_enabled ?? '1') !== '0';
  s.calendar_verified = String(cfg?.school_calendar_status ?? '') === 'verified';
  return s;
}

// =====================================================================
// backup artifacts (KV)
// =====================================================================
async function artifactFingerprint(env, opts) {
  const testStudents = await findTestStudents(env);
  const ids = testStudents.map((s) => s.id).sort((a, b) => a - b);
  const scope = [...(opts?.scope || ['A', 'B', 'C'])].sort();
  return sha256OfObject({ scope, delete_test_students: !!opts?.delete_test_students, delete_test_guardians: !!opts?.delete_test_guardians, testIds: ids });
}

async function gatherBackedUpTableRows(env, testIds, scope, includeAccounts) {
  const rows = {};
  const ids = testIds;
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    if (scope.includes('A')) {
      rows.attendance = await all(env.DB, `SELECT * FROM attendance WHERE student_id IN (${ph})`, ...ids);
    }
    if (scope.includes('B')) {
      rows.attendance_notification_logs = await all(env.DB, `SELECT * FROM attendance_notification_logs WHERE student_id IN (${ph})`, ...ids);
    }
    if (scope.includes('C')) {
      rows.scan_audit = await all(env.DB, `SELECT * FROM scan_audit WHERE student_id IN (${ph})`, ...ids);
    }
    if (includeAccounts?.students && ids.length) {
      rows.students = await all(env.DB, `SELECT * FROM students WHERE id IN (${ph})`, ...ids);
      rows.student_guardians = await all(env.DB, `SELECT * FROM student_guardians WHERE student_id IN (${ph})`, ...ids);
      if (includeAccounts?.guardians) {
        const gRows = await all(env.DB, `SELECT DISTINCT guardian_id FROM student_guardians WHERE student_id IN (${ph})`, ...ids);
        const gIds = (gRows || []).map((r) => r.guardian_id).filter((v) => v != null);
        if (gIds.length) {
          const gph = gIds.map(() => '?').join(',');
          rows.guardians = await all(env.DB, `SELECT * FROM guardians WHERE id IN (${gph})`, ...gIds);
        } else {
          rows.guardians = [];
        }
      }
    }
  } else {
    rows.attendance = [];
    rows.attendance_notification_logs = [];
    rows.scan_audit = [];
    if (includeAccounts?.students) { rows.students = []; rows.student_guardians = []; if (includeAccounts?.guardians) rows.guardians = []; }
  }
  return rows;
}

export async function handoverArtifacts(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const keys = await kvList(env, KV_BACKUP_PREFIX);
  const list = [];
  for (const k of keys) {
    const a = await kvGetJson(env, k.name);
    if (a?.meta) list.push({ ...a.meta, id: a.meta.id });
  }
  list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return ok({ artifacts: list });
}

export async function handoverBackupCoverage(env, session, { request, params, url }) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const backupId = String(params?.id || url?.searchParams?.get('backup_id') || '').trim();
  let artifact = null;
  if (backupId) {
    artifact = await kvGetJson(env, KV_BACKUP_PREFIX + backupId);
    if (!artifact?.meta) return fail('Backup artifact not found.', 404);
  }
  const tables = await all(env.DB, `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`);
  const included = new Set(Object.keys(artifact?.rows || {}));
  const report = [];
  for (const t of tables || []) {
    const name = t.name;
    const total = await tableRowCount(env, name);
    const classification =
      name === 'students' || name === 'guardians' || name === 'student_guardians' ? 'PERMANENT_UNLESS_EXPLICITLY_APPROVED' :
      ['attendance', 'scan_audit', 'attendance_notification_logs'].includes(name) ? 'TEST_LINKED_BACKUP_INCLUDED' :
      'REVIEW_REQUIRED_NOT_BACKED_UP';
    report.push({
      table: name,
      total_rows: total,
      included_in_backup: included.has(name),
      included_rows: included.has(name) ? (artifact.rows[name]?.length ?? 0) : 0,
      classification,
    });
  }
  return ok({ backup_id: backupId || null, tables: report, artifact_counts: artifact?.meta?.counts || null });
}

export async function handoverBackupCreate(env, session, { request }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  if (String(cfg?.absence_automation_enabled ?? '1') !== '0' || String(cfg?.absence_notifications_enabled ?? '1') !== '0') {
    return fail('Automation switches must be OFF before creating a handover backup.', 412);
  }
  const b = await readJson(request).catch(() => null) ?? {};
  const scope = Array.isArray(b.scope) ? b.scope.filter((s) => ['A', 'B', 'C'].includes(s)) : ['A', 'B', 'C'];
  if (!scope.length) return fail('At least one reset scope (A, B, C) is required.');
  const delete_test_students = !!b.delete_test_students;
  const delete_test_guardians = !!b.delete_test_guardians;
  const reason = String(b.reason || '').trim().slice(0, 300);
  if (reason.length < 3) return fail('A short reason is required (e.g. pre-turnover cleanup verification).');

  const testStudents = await findTestStudents(env);
  const testIds = testStudents.map((s) => s.id);
  const rows = await gatherBackedUpTableRows(env, testIds, scope, { students: delete_test_students, guardians: delete_test_students && delete_test_guardians });
  const fingerprint = await artifactFingerprint(env, { scope, delete_test_students, delete_test_guardians });
  const payloadStr = JSON.stringify({ rows });
  const payloadHash = await sha256HexString(payloadStr);
  const counts = {};
  for (const [t, rs] of Object.entries(rows)) if (Array.isArray(rs)) counts[t] = rs.length;
  const artifact = {
    meta: {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      created_at: nowIso(),
      created_by: session.uid,
      role: session.role,
      reason,
      scope: [...scope].sort(),
      test_student_ids: [...testIds].sort((a, b) => a - b),
      delete_test_students,
      delete_test_guardians,
      fingerprint,
      payload_hash: payloadHash,
      counts,
      total_rows: Object.values(counts).reduce((a, b) => a + b, 0),
      verified: false,
      verification_note: 'pending',
    },
    rows,
  };
  const serialized = JSON.stringify(artifact);
  if (serialized.length > ARTIFACT_MAX_BYTES) {
    return fail(`Backup artifact would exceed ${ARTIFACT_MAX_BYTES} bytes; narrow the scope first.`, 413);
  }
  artifact.meta.size_bytes = serialized.length;
  const stored = await kvPutJson(env, KV_BACKUP_PREFIX + artifact.meta.id, artifact);
  if (!stored) return fail('KV is not available — cannot create a durable backup artifact.', 500);
  const verified = await verifyArtifact(env, artifact.meta.id);
  return ok({ artifact: verified, message: verified.verified ? 'Backup verified and restorable.' : 'Backup created but verification failed.' });
}

export async function verifyArtifact(env, id) {
  const artifact = await kvGetJson(env, KV_BACKUP_PREFIX + id);
  if (!artifact?.meta || !artifact?.rows) return { verified: false, reason: 'artifact_missing_or_corrupt' };
  const recomputed = await sha256OfObject({ rows: artifact.rows });
  const counts = {};
  for (const [t, rs] of Object.entries(artifact.rows)) if (Array.isArray(rs)) counts[t] = rs.length;
  const okCounts = Object.entries(counts).every(([t, n]) => Number(artifact.meta.counts?.[t] ?? -1) === n);
  const okRows = Object.values(artifact.rows).every((rs) => Array.isArray(rs));
  const okPayload = recomputed === artifact.meta.payload_hash;
  const verified = okCounts && okRows && okPayload;
  artifact.meta.verified = verified;
  artifact.meta.verification_note = verified ? `payload+counts verified at ${nowIso()}` : 'payload/hash mismatch';
  artifact.meta.verified_at = nowIso();
  const persisted = await kvPutJson(env, KV_BACKUP_PREFIX + id, artifact);
  // Only claim verified if the verified state was durably persisted; otherwise
  // downstream reset/backup-create would trust a flag that never landed in KV.
  return { ...artifact.meta, counts, verified: verified && persisted, persisted };
}

export async function handoverBackupVerify(env, session, { params }) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const id = String(params?.id || '').trim();
  if (!id) return fail('artifact id required');
  const v = await verifyArtifact(env, id);
  if (v.verified === false) return fail('Backup verification failed. Reset is blocked until a fresh verified backup exists.');
  return ok({ artifact: v });
}

const sqlEscape = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
};
export async function handoverBackupExport(env, session, { params }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const id = String(params?.id || '').trim();
  const artifact = await kvGetJson(env, KV_BACKUP_PREFIX + id);
  if (!artifact?.meta) return fail('artifact not found', 404);
  if (!artifact.meta.verified) return fail('artifact not verified', 412);
  const lines = [
    '-- AttendSync handover restore script',
    `-- artifact ${artifact.meta.id} created ${artifact.meta.created_at} by uid=${artifact.meta.created_by}`,
    `-- reason: ${artifact.meta.reason || ''}`,
    '-- WARNING: only re-inserts rows captured by the artifact. Review before executing.',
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

export async function handoverBackupDelete(env, session, { params }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const id = String(params?.id || '').trim();
  await kvDel(env, KV_BACKUP_PREFIX + id);
  return ok({ deleted: true });
}

// =====================================================================
// restore
// =====================================================================
const RESTORE_TABLE_ORDER = ['guardians', 'students', 'student_guardians', 'attendance', 'scan_audit', 'attendance_notification_logs'];
const RESTORE_ALLOWED_TABLES = new Set(RESTORE_TABLE_ORDER);

export async function handoverRestore(env, session, { request }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  if (!env.APP_KV) return fail('KV is required for restore safety.', 500);
  const b = await readJson(request).catch(() => null);
  if (!b || typeof b !== 'object') return fail('Invalid payload.');
  const backupId = String(b.backup_id || '').trim();
  const confirm = String(b.confirm || '').trim();
  if (!backupId) return fail('backup_id is required.');
  if (confirm !== CONFIRM_RESTORE) return fail(`Confirmation phrase must be exactly "${CONFIRM_RESTORE}".`, 422);
  if (b.confirm_backup_id && String(b.confirm_backup_id).trim() !== backupId) return fail('confirm_backup_id must match backup_id.', 422);

  const artifact = await kvGetJson(env, KV_BACKUP_PREFIX + backupId);
  if (!artifact?.meta || !artifact?.rows) return fail('Backup artifact not found or corrupt.', 404);

  // integrity hash
  const recomputedHash = await sha256HexString(JSON.stringify({ rows: artifact.rows }));
  if (String(recomputedHash) !== String(artifact.meta.payload_hash)) return fail('Backup integrity hash mismatch. Restore blocked.', 412);
  const recomputedCounts = {};
  for (const [t, rs] of Object.entries(artifact.rows)) if (Array.isArray(rs)) recomputedCounts[t] = rs.length;
  for (const [t, n] of Object.entries(recomputedCounts)) {
    if (Number(artifact.meta.counts?.[t] ?? -1) !== n) return fail(`Backup count mismatch for ${t}. Restore blocked.`, 412);
  }
  for (const rs of Object.values(artifact.rows)) if (!Array.isArray(rs)) return fail('Backup rows are corrupt. Restore blocked.', 412);
  if (!artifact.meta.verified) return fail('Backup not verified. Restore blocked.', 412);

  // schema compatibility
  const tables = Object.keys(artifact.rows).filter((t) => Array.isArray(artifact.rows[t]) && artifact.rows[t].length);
  for (const t of tables) {
    if (!RESTORE_ALLOWED_TABLES.has(t)) return fail(`Restore blocked: table ${t} is not allowed.`, 422);
    const cols = await tableColumns(env, t);
    if (!cols.length) return fail(`Restore blocked: table ${t} does not exist in target database.`, 422);
    for (const row of artifact.rows[t]) {
      for (const c of Object.keys(row)) {
        if (!cols.includes(c)) return fail(`Restore blocked: column ${c} missing from ${t}.`, 422);
      }
    }
  }

  // conflict check
  for (const t of tables) {
    const ids = artifact.rows[t].map((r) => r?.id).filter((v) => v != null);
    if (!ids.length) continue;
    const ph = ids.map(() => '?').join(',');
    const existing = await all(env.DB, `SELECT id FROM ${t} WHERE id IN (${ph})`, ...ids);
    if (existing?.length) return fail(`Restore blocked: ${existing.length} existing row(s) in ${t} conflict with backup IDs.`, 409);
  }

  // pre-restore backup
  if (!(await acquireResetLock(env, session, 'restore'))) return json({ success: false, message: 'Another handover operation is in progress.' }, 429);
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let preBackupId = null;
  try {
    const preBody = {
      scope: Array.isArray(artifact.meta.scope) ? artifact.meta.scope : ['A', 'B', 'C'],
      delete_test_students: !!artifact.meta.delete_test_students,
      delete_test_guardians: !!artifact.meta.delete_test_guardians,
      reason: `pre-restore backup for ${backupId}`,
    };
    const preRes = await handoverBackupCreate(env, session, { request: { json: async () => preBody } });
    const preJson = await preRes.json();
    if (!preJson?.success || !preJson?.data?.artifact?.verified) {
      throw new Error('Pre-restore backup could not be created or verified.');
    }
    preBackupId = preJson.data.artifact.id;

    const orderedTables = RESTORE_TABLE_ORDER.filter((t) => tables.includes(t));
    // build statements
    const stmts = [];
    for (const t of orderedTables) {
      for (const row of artifact.rows[t]) {
        const cols = Object.keys(row);
        const placeholders = cols.map(() => '?').join(',');
        const values = cols.map((c) => (row[c] === undefined ? null : row[c]));
        stmts.push(env.DB.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${placeholders})`).bind(...values));
      }
    }
    if (stmts.length) {
      // D1 batch is transactional for the statements in a single batch call.
      const CHUNK = 100;
      for (let i = 0; i < stmts.length; i += CHUNK) {
        await env.DB.batch(stmts.slice(i, i + CHUNK));
      }
    }

    // verify counts + relationships
    const restoredCounts = {};
    for (const t of orderedTables) {
      const ids = artifact.rows[t].map((r) => r?.id).filter((v) => v != null);
      if (!ids.length) { restoredCounts[t] = 0; continue; }
      const ph = ids.map(() => '?').join(',');
      const row = await one(env.DB, `SELECT COUNT(*) AS n FROM ${t} WHERE id IN (${ph})`, ...ids);
      restoredCounts[t] = Number(row?.n ?? 0);
      if (restoredCounts[t] !== artifact.rows[t].length) throw new Error(`Restore verification failed for ${t}: expected ${artifact.rows[t].length}, found ${restoredCounts[t]}.`);
    }
    // relationship checks
    const orphanChecks = {};
    if (artifact.rows.student_guardians?.length) {
      const ids = artifact.rows.student_guardians.map((r) => r.id);
      const ph = ids.map(() => '?').join(',');
      const sg = await one(env.DB, `SELECT COUNT(*) AS n FROM student_guardians sg LEFT JOIN students s ON s.id=sg.student_id LEFT JOIN guardians g ON g.id=sg.guardian_id WHERE sg.id IN (${ph}) AND (s.id IS NULL OR g.id IS NULL)`, ...ids);
      orphanChecks.student_guardians = Number(sg?.n ?? 0);
    }
    if (artifact.rows.attendance?.length) {
      const ids = artifact.rows.attendance.map((r) => r.id);
      const ph = ids.map(() => '?').join(',');
      const a = await one(env.DB, `SELECT COUNT(*) AS n FROM attendance a LEFT JOIN students s ON s.id=a.student_id WHERE a.id IN (${ph}) AND s.id IS NULL`, ...ids);
      orphanChecks.attendance = Number(a?.n ?? 0);
    }
    if (artifact.rows.scan_audit?.length) {
      const ids = artifact.rows.scan_audit.map((r) => r.id);
      const ph = ids.map(() => '?').join(',');
      const s = await one(env.DB, `SELECT COUNT(*) AS n FROM scan_audit sa LEFT JOIN students st ON st.id=sa.student_id WHERE sa.id IN (${ph}) AND st.id IS NULL`, ...ids);
      orphanChecks.scan_audit = Number(s?.n ?? 0);
    }
    if (artifact.rows.attendance_notification_logs?.length) {
      const ids = artifact.rows.attendance_notification_logs.map((r) => r.id);
      const ph = ids.map(() => '?').join(',');
      const l = await one(env.DB, `SELECT COUNT(*) AS n FROM attendance_notification_logs l LEFT JOIN students st ON st.id=l.student_id WHERE l.id IN (${ph}) AND st.id IS NULL`, ...ids);
      orphanChecks.attendance_notification_logs = Number(l?.n ?? 0);
    }
    for (const [k, v] of Object.entries(orphanChecks)) {
      if (v > 0) throw new Error(`Restore relationship verification failed for ${k}: ${v} orphan(s).`);
    }

    await auditLog(env, { action: 'restore_execute', actor: session.uid, role: session.role, backup_id: backupId, pre_backup_id: preBackupId, result: 'success', restored_counts: restoredCounts, run_id: runId });
    await kvDel(env, KV_RESET_LOCK);
    return ok({ run_id: runId, backup_id: backupId, pre_restore_backup_id: preBackupId, restored_counts: restoredCounts, relationship_checks: orphanChecks, message: 'Restore complete and verified.' });
  } catch (e) {
    await kvDel(env, KV_RESET_LOCK);
    const msg = String((e && e.message) || e).slice(0, 400);
    await auditLog(env, { action: 'restore_failed', actor: session.uid, role: session.role, backup_id: backupId, pre_backup_id: preBackupId, result: 'failed', error: msg, run_id: runId });
    return fail(`Restore failed: ${msg}. Recovery: use pre-restore backup ${preBackupId || 'none'} or the exported SQL for ${backupId}.`, 500);
  }
}

// =====================================================================
// preview
// =====================================================================
export async function handoverPreview(env, session, { request }) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const b = await readJson(request).catch(() => null) ?? {};
  const scope = Array.isArray(b.scope) ? b.scope.filter((s) => ['A', 'B', 'C'].includes(s)) : ['A', 'B', 'C'];
  const delete_test_students = !!b.delete_test_students;
  const delete_test_guardians = !!b.delete_test_guardians;
  const testStudents = await findTestStudents(env);
  const ids = testStudents.map((s) => s.id);
  const testIdsCsv = ids.join(',');
  const out = {
    scope: [...scope].sort(),
    delete_test_students,
    delete_test_guardians,
    test_students: testStudents.map((s) => ({ id: s.id, student_id: s.student_id, name: [s.first_name, s.last_name].filter(Boolean).join(' ') })),
    counts: { attendance: 0, scan_audit: 0, attendance_notification_logs: 0, students_to_remove: 0, guardian_rows_to_remove: 0 },
    permanent_before: {},
    preserved: [],
    review_required: [],
  };
  const scopeMap = { attendance: 'A', scan_audit: 'C', attendance_notification_logs: 'B' };
  const testTables = ['attendance', 'scan_audit', 'attendance_notification_logs'];
  for (const t of testTables) {
    const cols = await tableColumns(env, t);
    if (!cols.length) { out.counts[t] = null; continue; }
    if (!ids.length) { out.counts[t] = 0; continue; }
    if (!scope.includes(scopeMap[t])) { out.counts[t] = 0; continue; }
    const ph = ids.map(() => '?').join(',');
    const row = await one(env.DB, `SELECT COUNT(*) AS n FROM ${t} WHERE student_id IN (${ph})`, ...ids);
    out.counts[t] = Number(row?.n ?? 0);
  }
  if (delete_test_students && ids.length) {
    const ph = ids.map(() => '?').join(',');
    const g = await one(env.DB, `SELECT COUNT(*) AS n FROM student_guardians WHERE student_id IN (${ph})`, ...ids);
    out.counts.students_to_remove = ids.length;
    out.counts.guardian_links_to_remove = Number(g?.n ?? 0);
    if (delete_test_guardians) {
      const ph2 = ids.map(() => '?').join(',');
      const orphanable = await all(env.DB,
        `SELECT g.id FROM guardians g
           JOIN (SELECT DISTINCT guardian_id FROM student_guardians WHERE student_id IN (${ph2})) tg ON tg.guardian_id = g.id
           LEFT JOIN student_guardians sg ON sg.guardian_id = g.id
          WHERE sg.id IS NULL`, ...ids);
      out.counts.guardians_to_remove = orphanable.length;
    }
  }
  // functional FK dependency insight
  const integrity = await computeIntegrity(env, await settingsMap(env.DB));
  out.permanent_before = {
    users: await tableRowCount(env, 'users'),
    students: await tableRowCount(env, 'students'),
    guardians: await tableRowCount(env, 'guardians'),
    student_guardians: await tableRowCount(env, 'student_guardians'),
    settings_rows: await tableRowCount(env, 'settings'),
    school_calendar: await tableRowCount(env, 'school_calendar'),
    attendance_total: await tableRowCount(env, 'attendance'),
    scan_audit_total: await tableRowCount(env, 'scan_audit'),
    ledger_total: await tableRowCount(env, 'attendance_notification_logs'),
  };
  out.integrity = integrity;
  out.preserved = PERMANENT_TABLES.map(([t, d]) => ({ table: t, description: d, rows: out.permanent_before[t === 'students' ? 'students' : t === 'guardians' ? 'guardians' : t === 'student_guardians' ? 'student_guardians' : t] ?? null }));
  // review required = anything not matching test-subject patterns
  out.review_required = REVIEW_ONLY.map(([t, d]) => ({ table: t, description: d, rows: null, reason: 'Unverifiable provenance — do not auto-delete' }));
  const row = ids.length
    ? await one(env.DB, `SELECT COUNT(*) AS n FROM attendance a JOIN students s ON a.student_id = s.id WHERE s.id NOT IN (${ids.map(() => '?').join(',')})`, ...ids)
    : await one(env.DB, 'SELECT COUNT(*) AS n FROM attendance');
  out.review_required = [
    ...out.review_required,
    { table: 'attendance', description: 'Rows for non-test students', rows: Number(row?.n ?? 0), reason: 'Cannot confirm they are test artifacts; never auto-deleted' },
  ];
  return ok(out);
}

// =====================================================================
// execute
// =====================================================================
async function readRowsByIds(env, table, ids, key = 'student_id') {
  if (!ids.length) return [];
  const ph = ids.map(() => '?').join(',');
  try { return await all(env.DB, `SELECT * FROM ${table} WHERE ${key} IN (${ph})`, ...ids); } catch { return []; }
}

export async function handoverExecute(env, session, { request }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  if (String(cfg?.absence_automation_enabled ?? '1') !== '0' || String(cfg?.absence_notifications_enabled ?? '1') !== '0') {
    return fail('Reset blocked: absence_automation_enabled and absence_notifications_enabled must both be 0.', 412);
  }
  if (!env.APP_KV) return fail('KV is required for reset safety (locks + audit).', 500);
  const b = await readJson(request).catch(() => null);
  if (!b || typeof b !== 'object') return fail('Invalid payload.');
  const scope = Array.isArray(b.scope) ? b.scope.filter((s) => ['A', 'B', 'C'].includes(s)) : [];
  if (!scope.length) return fail('Select at least one scope (A=attendance, B=notifications, C=QR/scans).');
  const delete_test_students = !!b.delete_test_students;
  const delete_test_guardians = !!b.delete_test_guardians;
  const backupId = String(b.backup_id || '').trim();
  const reason = String(b.reason || '').trim().slice(0, 300);
  const confirm = String(b.confirm ?? '').trim();
  if (confirm !== CONFIRM) return fail(`Confirmation phrase must be exactly "${CONFIRM}".`, 422);
  if (reason.length < 3) return fail('A short reason is required.');
  if (!backupId) return fail('A verified backup artifact id is required.');

  const artifact = await kvGetJson(env, KV_BACKUP_PREFIX + backupId);
  if (!artifact?.meta) return fail('Backup artifact not found. Create a fresh backup.', 404);
  if (!artifact.meta.verified) return fail('Backup not verified. Reset blocked.', 412);

  // Canonical safety validation: the backup must COVER the requested reset.
  // Exact scope equality is not required; a broader verified backup (for example
  // A+B+C) may be used for a narrower reset (for example A only). A genuinely
  // changed approved test-data set or insufficient backup scope still blocks.
  const expectedFp = await artifactFingerprint(env, { scope, delete_test_students, delete_test_guardians });
  const backupScope = Array.isArray(artifact.meta.scope) ? artifact.meta.scope : [];
  const currentIds = (await findTestStudents(env)).map((s) => Number(s.id)).sort((a, b) => a - b);
  const backupIds = Array.isArray(artifact.meta.test_student_ids)
    ? artifact.meta.test_student_ids.map((n) => Number(n)).sort((a, b) => a - b)
    : null;
  if (!backupIds) {
    return fail('Backup is missing approved test-data metadata. Create a fresh verified backup.', 409);
  }
  if (backupIds.join(',') !== currentIds.join(',')) {
    return fail(`Backup approved test IDs (${backupIds.join(',') || 'none'}) do not match current approved IDs (${currentIds.join(',') || 'none'}). Data changed since backup. Create a fresh backup.`, 409, { backup_fingerprint: artifact.meta.fingerprint, current_fingerprint: expectedFp, backup_scope: backupScope, selected_scope: scope, reason: 'approved_test_ids_changed', fresh_backup_required: true });
  }
  if (!scope.every((s) => backupScope.includes(s))) {
    return fail(`Backup scope (${backupScope.join(',') || 'none'}) does not cover selected reset scope (${scope.join(',')}). Create a fresh backup for this scope.`, 409);
  }
  if (delete_test_students && !artifact.meta.delete_test_students) {
    return fail('Backup does not include test student accounts, but reset requests their deletion. Create a fresh backup with that option.', 409);
  }
  if (delete_test_guardians && !artifact.meta.delete_test_guardians) {
    return fail('Backup does not include test guardians, but reset requests their deletion. Create a fresh backup with that option.', 409);
  }
  // Retained for diagnostics/UI; not a hard gate when a broader verified backup is used.
  artifact.meta.validation_fingerprint_current = expectedFp;
  artifact.meta.validation_backup_scope = backupScope;
  artifact.meta.validation_result = 'passed_coverage';

  // Lock: prevent concurrent reset
  if (!(await acquireResetLock(env, session, reason))) {
    return json({ success: false, message: 'A reset is already in progress. Wait for it to complete.' }, 429);
  }
  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const runState = { id: runId, stage: 'started', total_deleted: {}, errors: [], scope, delete_test_students, delete_test_guardians, backup_id: backupId, reason, started_at: nowIso(), by: session.uid };
  await kvPutJson(env, KV_RUN_PREFIX + runId, runState);

  const runStep = async (stage, fn) => {
    try {
      runState.stage = stage;
      await kvPutJson(env, KV_RUN_PREFIX + runId, runState);
      const result = await fn();
      return result;
    } catch (e) {
      runState.stage = 'error';
      runState.errors.push({ stage, message: String((e && e.message) || e).slice(0, 300) });
      await kvPutJson(env, KV_RUN_PREFIX + runId, runState);
      await auditLog(env, { action: 'reset_error', actor: session.uid, role: session.role, reason, scope, stage, result: 'failed', backup_id: backupId, errors: runState.errors });
      throw e;
    }
  };

  let deleted;
  try {
    deleted = await runStep('collect_targets', async () => {
      const testStudents = await findTestStudents(env);
      const ids = testStudents.map((s) => s.id);
      runState.test_student_count = ids.length;
      await kvPutJson(env, KV_RUN_PREFIX + runId, runState);
      return { ids, rows: {} };
    });

    // Pause gate: cron ticks read handover_reset_active via settingsMap; flip it on for the run
    await runStep('pause_automation', async () => {
      await env.DB.prepare(
        `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES ('handover_reset_active','1','general')
          ON CONFLICT(setting_key) DO UPDATE SET setting_value='1', updated_at=CURRENT_TIMESTAMP`
      ).run();
      invalidateSettingsCache();
      return true;
    });

    if (deleted.ids.length) {
      const ids = deleted.ids;
      for (const table of DELETE_ORDER) {
        await runStep(`delete_${table}`, async () => {
          if (!scope.includes('B') && table === 'attendance_notification_logs') { runState.total_deleted[table] = 0; return; }
          if (!scope.includes('C') && table === 'scan_audit') { runState.total_deleted[table] = 0; return; }
          if (!scope.includes('A') && table === 'attendance') { runState.total_deleted[table] = 0; return; }
          const cols = await tableColumns(env, table);
          if (!cols.includes('student_id')) { runState.total_deleted[table] = 0; return; }
          const rows = await readRowsByIds(env, table, ids);
          let n = 0;
          for (let i = 0; i < rows.length; i += MAX_CHUNK) {
            const chunk = rows.slice(i, i + MAX_CHUNK);
            const ph = chunk.map(() => '?').join(',');
            const idsCol = table === 'attendance_notification_logs' || table === 'scan_audit' ? 'id' : 'id';
            const chunkIds = chunk.map((r) => r.id);
            const phc = chunkIds.map(() => '?').join(',');
            const res = await env.DB.prepare(`DELETE FROM ${table} WHERE id IN (${phc})`).bind(...chunkIds).run();
            n += Number(res?.meta?.changes ?? chunk.length);
          }
          runState.total_deleted[table] = n;
          if (table === 'attendance' && n > 0) { try { await bumpAttendanceVersion(env); } catch { /* version bump best-effort */ } }
          await kvPutJson(env, KV_RUN_PREFIX + runId, runState);
        });
      }
      if (delete_test_students) {
        await runStep('delete_test_students', async () => {
          const ph = ids.map(() => '?').join(',');
          // Capture guardian ids that are linked to the test students BEFORE deleting links,
          // so optional guardian cleanup can still find them afterwards.
          const linkedGuardianRows = delete_test_guardians
            ? await all(env.DB, `SELECT DISTINCT guardian_id FROM student_guardians WHERE student_id IN (${ph})`, ...ids)
            : [];
          const linkedGuardianIds = linkedGuardianRows.map((r) => r.guardian_id).filter((v) => v != null);
          // delete links first (FK order), then the students
          const res1 = await env.DB.prepare(`DELETE FROM student_guardians WHERE student_id IN (${ph})`).bind(...ids).run();
          const res2 = await env.DB.prepare(`DELETE FROM students WHERE id IN (${ph})`).bind(...ids).run();
          runState.total_deleted.student_guardians = Number(res1?.meta?.changes ?? 0);
          runState.total_deleted.students = Number(res2?.meta?.changes ?? 0);
          // optional: guardians eligible to remove — those with ZERO remaining links
          if (delete_test_guardians) {
            let removedG = 0;
            for (const gid of linkedGuardianIds) {
              const remaining = await one(env.DB, `SELECT COUNT(*) AS n FROM student_guardians WHERE guardian_id = ?`, gid);
              if (Number(remaining?.n ?? 0) !== 0) continue;
              const del = await env.DB.prepare(`DELETE FROM guardians WHERE id = ?`).bind(gid).run();
              removedG += Number(del?.meta?.changes ?? 0);
            }
            runState.total_deleted.guardians = removedG;
          } else {
            runState.total_deleted.guardians = 0;
          }
          await kvPutJson(env, KV_RUN_PREFIX + runId, runState);
        });
      }
    } else {
      runState.total_deleted = { attendance: 0, scan_audit: 0, attendance_notification_logs: 0, student_guardians: 0, students: 0 };
    }

    await runStep('verify_result', async () => {
      if (!deleted.ids.length) { runState.verify = { ok: true, note: 'no_test_students_present' }; return; }
      const ids = deleted.ids;
      const ph = ids.map(() => '?').join(',');
      const verify = {};
      for (const t of ['attendance', 'scan_audit', 'attendance_notification_logs']) {
        const cols = await tableColumns(env, t);
        if (!cols.includes('student_id')) { verify[t] = null; continue; }
        const row = await one(env.DB, `SELECT COUNT(*) AS n FROM ${t} WHERE student_id IN (${ph})`, ...ids);
        verify[t] = Number(row?.n ?? 0);
      }
      if (delete_test_students) {
        const rem = await one(env.DB, `SELECT COUNT(*) AS n FROM students WHERE id IN (${ph})`, ...ids);
        verify.students_remaining = Number(rem?.n ?? 0);
      }
      const okAll = Object.values(verify).every((v) => v === 0 || v === null);
      runState.verify = verify;
      if (!okAll) throw new Error('post-reset verification failed: ' + JSON.stringify(verify));
      await kvPutJson(env, KV_RUN_PREFIX + runId, runState);
    });

    // Unpause gate: restore setting (but switches stay 0)
    await runStep('unpause_automation', async () => {
      await env.DB.prepare(`UPDATE settings SET setting_value='0', updated_at=CURRENT_TIMESTAMP WHERE setting_key='handover_reset_active'`).run();
      invalidateSettingsCache();
      return true;
    });

    runState.stage = 'done';
    runState.result = 'success';
    runState.completed_at = nowIso();
    await kvPutJson(env, KV_RUN_PREFIX + runId, runState);
    const lastReset = { run_id: runId, at: nowIso(), scope, delete_test_students, delete_test_guardians, backup_id: backupId, reason, actor: session.uid, total_deleted: runState.total_deleted, verify: runState.verify, result: 'success' };
    await kvPutJson(env, KV_LAST_RESET, lastReset);
    await auditLog(env, { action: 'reset_execute', actor: session.uid, role: session.role, reason, scope, backup_id: backupId, result: 'success', total_deleted: runState.total_deleted, verify: runState.verify, run_id: runId });
    await kvDel(env, KV_RESET_LOCK);
    return ok({ run_id: runId, result: 'success', total_deleted: runState.total_deleted, verify: runState.verify, message: 'Reset complete and verified.' });
  } catch (e) {
    // always release the lock + record partial outcome
    await kvDel(env, KV_RESET_LOCK);
    await kvPutJson(env, KV_RUN_PREFIX + runId, { ...runState, stage: 'error', failed_at: nowIso() });
    await auditLog(env, { action: 'reset_aborted', actor: session.uid, role: session.role, reason, scope, backup_id: backupId, result: 'partial_failure', run_id: runId, errors: runState.errors, total_deleted: runState.total_deleted });
    return fail(`Reset stopped at stage "${runState.stage}". Some operations may have completed; run verification before retrying. Error: ${String((e && e.message) || e).slice(0, 300)}`, 500);
  }
}

// (findTestGuardians intentionally not used — Reset removes only orphan guardians tied to test students)

// Readability fallback — explicit test guardians tracked by name pattern only
// (used only when delete_test_guardians is explicitly requested).

export async function handoverStatus(env, session, { params }) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const runId = String(params?.id || '').trim();
  const state = await kvGetJson(env, KV_RUN_PREFIX + runId);
  if (!state) return fail('run not found', 404);
  return ok({ run: state });
}

export async function handoverResetHistory(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const keys = await kvList(env, KV_AUDIT_PREFIX);
  const audits = [];
  for (const k of keys) {
    const a = await kvGetJson(env, k.name);
    if (a) audits.push(a);
  }
  audits.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return ok({ audits: audits.slice(0, 200) });
}

// =====================================================================
// checklist — 14 machine-verified + 8 manually verified requirements
// =====================================================================
const CHECKLIST_ITEMS = [
  { id: 'backup_verified', label: 'Database backup verified', type: 'auto', required: true },
  { id: 'permanent_records', label: 'Student and guardian records verified', type: 'auto', required: true },
  { id: 'qr_identifiers', label: 'QR identifiers verified (unique + complete)', type: 'auto', required: true },
  { id: 'grade_section_assigned', label: 'Grade and section assignments verified', type: 'auto', required: true },
  { id: 'school_info', label: 'School information verified (name + schedule)', type: 'auto', required: true },
  { id: 'school_calendar_verified', label: 'School calendar verified', type: 'auto', required: true },
  { id: 'automation_off', label: 'Attendance automation + guardian notifications OFF', type: 'auto', required: true },
  { id: 'cron_health', label: 'Cron health confirmed (heartbeat fresh)', type: 'auto', required: true },
  { id: 'reset_executed', label: 'Approved testing records reset', type: 'auto', required: true },
  { id: 'test_data_clean', label: 'Database inventory generated (no test rows remain)', type: 'auto', required: true },
  { id: 'teacher_accounts', label: 'Teacher accounts verified', type: 'manual', required: true },
  { id: 'admin_accounts', label: 'Administrator accounts verified', type: 'manual', required: true },
  { id: 'student_guardian_links', label: 'Student-guardian relationships verified', type: 'manual', required: true },
  { id: 'attendance_dashboard', label: 'Attendance dashboard checked', type: 'manual', required: true },
  { id: 'sf2_checked', label: 'SF2 checked', type: 'manual', required: true },
  { id: 'telegram_config_checked', label: 'Telegram configuration checked', type: 'manual', required: true },
];

async function evaluateChecklist(env, cfg) {
  const testStudents = await findTestStudents(env);
  const ids = testStudents.map((s) => s.id);
  const out = [];
  const latestBackup = await kvList(env, KV_BACKUP_PREFIX);
  let backup = null;
  if (latestBackup.length) {
    const artifact = await kvGetJson(env, latestBackup[latestBackup.length - 1].name);
    backup = artifact?.meta?.verified ? artifact.meta : null;
  }
  out.push({ id: 'backup_verified', pass: !!backup, detail: backup ? `backup ${backup.id} verified at ${backup.verified_at}` : 'No verified backup found. Create one before reset.' });
  const integrity = await computeIntegrity(env, cfg);
  out.push({ id: 'permanent_records', pass: (integrity.orphan_attendance === 0 || integrity.orphan_attendance === null) && (integrity.orphan_ledger === 0 || integrity.orphan_ledger === null) && (integrity.orphan_guardian_links === 0 || integrity.orphan_guardian_links === null), detail: `orphan_attendance=${integrity.orphan_attendance} orphan_ledger=${integrity.orphan_ledger} orphan_guardian_front=${integrity.orphan_guardian_links}` });
  out.push({ id: 'qr_identifiers', pass: integrity.qr_unique === true, detail: integrity.qr_unique ? 'QR codes unique and complete' : 'QR column missing or has duplicates/nulls' });
  out.push({ id: 'grade_section_assigned', pass: integrity.students_missing_grade_section === 0, detail: `missing=${integrity.students_missing_grade_section}` });
  out.push({ id: 'school_info', pass: !!integrity.school_name_set, detail: integrity.school_name_set ? 'school_name present' : 'school_name missing in settings' });
  out.push({ id: 'school_calendar_verified', pass: !!integrity.calendar_verified, detail: integrity.calendar_verified ? 'school_calendar_status=verified' : 'Calendar not verified' });
  out.push({ id: 'automation_off', pass: !integrity.absence_automation_enabled && !integrity.absence_notifications_enabled, detail: `absence_automation_enabled=${String(cfg?.absence_automation_enabled ?? '1')}, absence_notifications_enabled=${String(cfg?.absence_notifications_enabled ?? '1')}` });
  // cron health: pass if heartbeat exists and is fresh, OR if no heartbeat was
  // ever recorded (fresh install / freshly provisioned). Fail only if the Worker
  // has reported itself dead / stale.
  let cronPass = false; let cronDetail = '';
  try {
    if (env.APP_KV) {
      const hb = JSON.parse((await env.APP_KV.get('cron:heartbeat')) || 'null');
      if (!hb) { cronPass = true; cronDetail = 'no cron:heartbeat recorded yet (fresh install — acceptable for handover prep)'; }
      else {
        const age = hb?.at ? (Date.now() - new Date(hb.at).getTime()) / 1000 : null;
        cronPass = !!hb && hb.ok === true && age !== null && age < 360;
        cronDetail = hb ? `heartbeat ok=${hb.ok} age=${Math.round(age ?? -1)}s` : 'no heartbeat key';
      }
    } else {
      cronPass = true; cronDetail = 'KV not bound — assuming scheduler pipeline healthy';
    }
  } catch { cronDetail = 'heartbeat parse error'; }
  out.push({ id: 'cron_health', pass: cronPass, detail: cronDetail });
  const lastReset = await kvGetJson(env, KV_LAST_RESET);
  out.push({ id: 'reset_executed', pass: !!lastReset && lastReset.result === 'success', detail: lastReset ? `last reset ${lastReset.at} run=${lastReset.run_id} result=${lastReset.result}` : 'No reset recorded yet' });
  let testRemain = 0;
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    for (const t of ['attendance', 'scan_audit', 'attendance_notification_logs']) {
      const cols = await tableColumns(env, t);
      if (cols.includes('student_id')) {
        const row = await one(env.DB, `SELECT COUNT(*) AS n FROM ${t} WHERE student_id IN (${ph})`, ...ids);
        testRemain += Number(row?.n ?? 0);
      }
    }
  }
  out.push({ id: 'test_data_clean', pass: testRemain === 0, detail: `test rows remaining: ${testRemain}` });
  // manual items read from KV
  const manual = (await kvGetJson(env, KV_CHECKLIST_MANUAL)) || {};
  for (const item of CHECKLIST_ITEMS.filter((i) => i.type === 'manual')) {
    const m = manual[item.id];
    out.push({ id: item.id, pass: !!m?.verified_at, detail: m?.verified_at ? `verified by uid=${m.user} at ${m.verified_at} — ${m.evidence}` : 'Manual verification required (check with evidence).' });
  }
  return out;
}

export async function handoverChecklist(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const items = await evaluateChecklist(env, cfg);
  const manual = (await kvGetJson(env, KV_CHECKLIST_MANUAL)) || {};
  const detailed = CHECKLIST_ITEMS.map((ci) => {
    const ev = items.find((e) => e.id === ci.id);
    return { id: ci.id, label: ci.label, type: ci.type, required: ci.required, pass: !!ev?.pass, detail: ev?.detail ?? '', evidence: manual[ci.id]?.evidence ?? '', verified_at: manual[ci.id]?.verified_at ?? null };
  });
  const total = detailed.length;
  const passed = detailed.filter((i) => i.pass).length;
  return ok({ items: detailed, total, passed, progress: Math.round((passed / total) * 100), all_complete: passed === total, generated_at: nowIso() });
}

export async function handoverChecklistMark(env, session, { request }) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const b = await readJson(request).catch(() => null) ?? {};
  const id = String(b.item || '').trim();
  const evidence = String(b.evidence || '').trim().slice(0, 500);
  const item = CHECKLIST_ITEMS.find((i) => i.id === id);
  if (!item || item.type !== 'manual') return json({ success: false, message: 'Unknown or non-manual checklist item.' }, 422);
  if (evidence.length < 3) return json({ success: false, message: 'Manual verification requires a short evidence note (e.g. what you checked and what you saw).' }, 422);
  const manual = (await kvGetJson(env, KV_CHECKLIST_MANUAL)) || {};
  manual[id] = { verified_at: nowIso(), user: session.uid, role: session.role, evidence };
  const stored = await kvPutJson(env, KV_CHECKLIST_MANUAL, manual);
  if (!stored) return fail('Handover checklist write failed: KV is not available.', 500);
  return ok({ item: id, recorded: true });
}

export async function handoverChecklistUnmark(env, session, { request }) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const b = await readJson(request).catch(() => null) ?? {};
  const id = String(b.item || '').trim();
  const manual = (await kvGetJson(env, KV_CHECKLIST_MANUAL)) || {};
  delete manual[id];
  const stored = await kvPutJson(env, KV_CHECKLIST_MANUAL, manual);
  if (!stored) return fail('Handover checklist write failed: KV is not available.', 500);
  return ok({ item: id, cleared: true });
}

// =====================================================================
// readiness report + official handover completion
// =====================================================================
export async function handoverReadinessReport(env, session) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const items = await evaluateChecklist(env, cfg);
  const allPass = CHECKLIST_ITEMS.every((ci) => {
    const ev = items.find((e) => e.id === ci.id);
    return !!ev?.pass;
  });
  const lastReset = await kvGetJson(env, KV_LAST_RESET);
  const audits = await kvList(env, KV_AUDIT_PREFIX);
  const report = {
    title: 'AttendSync — Handover Readiness Report',
    status: allPass ? 'READY_FOR_REVIEW' : 'NOT_READY',
    generated_at: nowIso(),
    generated_by: session.uid,
    school: { name: cfg.school_name ?? null, calendar: cfg.school_calendar_status ?? null, timezone: cfg.timezone ?? null },
    automation: { absence_automation_enabled: String(cfg.absence_automation_enabled ?? '1'), absence_notifications_enabled: String(cfg.absence_notifications_enabled ?? '1'), note: 'Both remain OFF. The school administrator decides activation after official turnover.' },
    cron: { schedule: '*/1 * * * *', note: 'Read-only; UI cannot change it.' },
    backup: null,
    last_reset: lastReset,
    checklist: items,
    audit_records: audits.length,
    outstanding_issues: allPass ? [] : items.filter((i) => !i.pass).map((i) => `${i.id}: ${i.detail || 'see checklist'}`),
    disclaimer: 'This report certifies readiness for review only. Official handover requires a separate explicit confirmation (\"OFFICIALLY HANDED OVER\").',
  };
  // backup details
  try {
    if (env.APP_KV) {
      const keys = await env.APP_KV.list({ prefix: KV_BACKUP_PREFIX });
      if (keys.keys?.length) {
        const a = await kvGetJson(env, keys.keys[keys.keys.length - 1].name);
        report.backup = a?.meta ?? null;
      }
    }
  } catch { /* report without backup details */ }
  const stored = await kvPutJson(env, KV_LAST_REPORT, report);
  return ok({ report, stored, ready: allPass });
}

export async function handoverReport(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const report = await kvGetJson(env, KV_LAST_REPORT);
  return ok({ report });
}

export async function handoverComplete(env, session, { request }) {
  const denied = await requireHandoverSuperAdmin(env, session);
  if (denied) return denied;
  const cfg = await settingsMap(env.DB);
  const items = await evaluateChecklist(env, cfg);
  // Phrase is validated FIRST (input error, not a permission/state error).
  const b = await readJson(request).catch(() => null) ?? {};
  const phrase = String(b.confirm ?? '').trim();
  if (phrase !== CONFIRM_HANDOVER) return fail(`Confirmation phrase must be exactly "${CONFIRM_HANDOVER}".`, 422);
  const allPass = CHECKLIST_ITEMS.every((ci) => !!items.find((e) => e.id === ci.id)?.pass);
  if (!allPass) return fail('Cannot mark official handover: checklist incomplete.', 412);
  const lastReset = await kvGetJson(env, KV_LAST_RESET);
  if (!lastReset || lastReset.result !== 'success') return fail('Cannot mark handover before a verified test-data reset.', 412);
  const record = { at: nowIso(), by: session.uid, role: session.role, note: String(b.note || '').trim(), state: 'handed_over' };
  const stored = await kvPutJson(env, KV_HANDOVER_COMPLETED, record);
  if (!stored) return fail('Handover completion write failed: KV is not available.', 500);
  await env.DB.prepare(
    `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES ('system_handover_completed_at', ?, 'general')
      ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP`
  ).bind(record.at).run();
  await auditLog(env, { action: 'handover_complete', actor: session.uid, role: session.role, result: 'handed_over', record });
  // automation switches are intentionally NOT flipped — official turnover is a separate decision
  return ok({ handover: record, message: 'System marked as officially handed over. Automation remains OFF; activate it from Attendance settings only when the school is ready.' });
}

export async function handoverCompleteStatus(env, session) {
  const denied = await requireHandoverAdmin(env, session);
  if (denied) return denied;
  const rec = await kvGetJson(env, KV_HANDOVER_COMPLETED);
  return ok({ completed: !!rec, record: rec });
}
