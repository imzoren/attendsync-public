#!/usr/bin/env node
/**
 * ============================================================================
 * AttendSync — MariaDB export bundle -> Cloudflare D1 import script
 * ============================================================================
 * Reads the JSON bundle produced by export_source.php and emits:
 *   * import.sql          — D1-compatible, idempotent (INSERT OR REPLACE) SQL
 *   * import_report.json  — verification report (counts, FK + NOT NULL + unique)
 *
 * USAGE
 *   node build_d1_sql.mjs --in=attendsync_export.json --out-dir=./out
 *   node build_d1_sql.mjs --in=x.json.gz --out-dir=./out --wipe
 *
 *   --wipe   emit "DELETE FROM <table>;" before inserts (destructive; only for
 *            a fresh/staging D1 — never a D1 that already holds real data you
 *            intend to keep)
 *
 * SEMANTIC CONVERSIONS (documented, tested)
 *   * datetime columns are stored UTC in D1 (SQLite CURRENT_TIMESTAMP is UTC),
 *     so source Manila wall-clock timestamps are shifted by -08:00.
 *   * DATE-only columns (attendance_date, birthdate, calendar_date,
 *     effective_date) are NOT shifted.
 *   * '0000-00-00' / '0000-00-00 00:00:00' -> NULL (MySQL "zero date").
 *   * Canonical value normalization (idempotency-critical):
 *       attendance.scanner_source 'auto_check' -> 'system'
 *       attendance_notification_logs.notification_type
 *         'absent_notification' -> 'absent'
 *   * Everything else is preserved verbatim as TEXT/INTEGER/REAL.
 *
 * BLOCKING VERIFICATION: exits non-zero when FK, NOT NULL, UNIQUE or CHECK
 * violations exist. INSERT OR REPLACE silently collapses UNIQUE clashes, so a
 * clash is an error (silent data loss), never a warning.
 * ============================================================================
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// ---- args ----
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([a-z-]+)(?:=(.*))?$/i.exec(a);
  return m ? [m[1].replace(/-/g, '_'), m[2] ?? true] : [a, true];
}));
const inPath = args.in;
const outDir = args.out_dir || '.';
const wipe = !!args.wipe;
if (!inPath) { console.error('usage: node build_d1_sql.mjs --in=<bundle.json[.gz]> [--out-dir=.] [--wipe]'); process.exit(2); }

const raw = readFileSync(inPath);
const sourceSha256 = createHash('sha256').update(raw).digest('hex');
if (args.expect_sha256 && String(args.expect_sha256).toLowerCase() !== sourceSha256.toLowerCase()) {
  console.error(`SHA-256 mismatch: expected ${args.expect_sha256}, got ${sourceSha256}`);
  process.exit(1);
}
const text = inPath.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
const bundle = JSON.parse(text);
// source_tz: 'manila' (default, legacy MariaDB wall-clock) shifts DATETIME_COLS -08:00 to UTC.
// 'utc' skips the shift (use for D1/SQLite dumps already in UTC).
const sourceTz = String(args.source_tz || bundle.meta?.source_time_zone || 'manila').toLowerCase();
const skipShift = sourceTz === 'utc' || sourceTz === 'utc+0' || sourceTz === '+00:00';

// ---- table metadata (authoritative, mirrors cloudflare/d1/schema.sql) ----
const TABLES = {
  users: { pk: 'id', cols: ['id', 'username', 'first_name', 'middle_name', 'last_name', 'suffix', 'password', 'role', 'grade', 'section', 'last_login', 'created_at', 'updated_at'] },
  guardians: { pk: 'id', cols: ['id', 'full_name', 'phone_number', 'telegram_token', 'telegram_chat_id', 'telegram_status', 'linked_at', 'qr_path', 'created_at', 'updated_at'] },
  students: { pk: 'id', cols: ['id', 'student_id', 'school_id', 'first_name', 'middle_name', 'last_name', 'gender', 'other_gender', 'birthdate', 'grade', 'section', 'address', 'father_name', 'mother_name', 'guardian_name', 'guardian_relationship', 'guardian_contact', 'telegram_chat_id', 'telegram_token', 'telegram_status', 'linked_at', 'qr_code', 'photo', 'status', 'enrollment_type', 'remarks', 'notes', 'created_at', 'updated_at'] },
  student_guardians: { pk: 'id', cols: ['id', 'student_id', 'guardian_id', 'relationship', 'is_primary', 'notifications_enabled', 'created_at', 'updated_at'] },
  attendance: { pk: 'id', cols: ['id', 'student_id', 'attendance_date', 'session', 'morning_status', 'afternoon_status', 'time_in', 'time_out', 'status', 'scanner_source', 'remarks', 'notes', 'notification_sent', 'notification_sent_at', 'created_at', 'updated_at', 'updated_by', 'excuse_proof_path', 'excuse_proof_mime', 'excuse_proof_original'] },
  attendance_notification_logs: { pk: 'id', cols: ['id', 'attendance_id', 'student_id', 'attendance_date', 'session', 'notification_type', 'sent_at', 'status', 'resend_count', 'error_message'] },
  scan_audit: { pk: 'id', cols: ['id', 'student_id', 'attendance_id', 'scanned_by_user_id', 'scanner_source', 'scanned_at', 'attendance_date', 'session', 'status', 'result'] },
  school_calendar: { pk: 'calendar_date', cols: ['calendar_date', 'day_type', 'notes', 'created_at', 'updated_at'] },
  settings: { pk: 'setting_key', cols: ['id', 'setting_key', 'setting_value', 'setting_group', 'description', 'created_at', 'updated_at'] },
  approval_requests: { pk: 'id', cols: ['id', 'request_type', 'teacher_id', 'student_id', 'is_batch', 'batch_id', 'student_count', 'request_data', 'original_data', 'status', 'admin_remarks', 'created_at', 'reviewed_at', 'approved_by'] },
  request_logs: { pk: 'id', cols: ['id', 'request_id', 'action', 'user_id', 'remarks', 'created_at'] },
  notifications: { pk: 'id', cols: ['id', 'recipient_user_id', 'type', 'title', 'message', 'reference_type', 'reference_id', 'is_read', 'created_at', 'read_at'] },
  import_history: { pk: 'id', cols: ['id', 'import_session_id', 'filename', 'user_id', 'user_name', 'user_role', 'total', 'imported', 'skipped', 'failed', 'guardians_created', 'guardians_reused', 'photos_matched', 'photos_missing', 'photo_errors', 'status', 'created_at'] },
  import_errors: { pk: 'id', cols: ['id', 'import_session_id', 'excel_row', 'raw_data', 'corrected_data', 'validation_errors', 'status', 'created_at', 'updated_at'] },
  learner_status: { pk: 'id', cols: ['id', 'student_id', 'school_year', 'grade', 'section', 'status', 'reason', 'effective_date', 'remarks', 'updated_by', 'updated_at', 'created_at'] },
  message_log: { pk: 'id', cols: ['id', 'guardian_id', 'original_message', 'processed_message', 'status', 'message_type', 'attachment_url', 'attachment_name', 'attachment_size', 'mime_type', 'created_at'] },
  risk_alerts: { pk: 'id', cols: ['id', 'student_id', 'risk_level', 'alert_type', 'message', 'trigger_reason', 'status', 'assigned_to', 'acknowledged_at', 'resolved_at', 'resolution_notes', 'created_at', 'updated_at'] },
  risk_interventions: { pk: 'id', cols: ['id', 'student_id', 'alert_id', 'risk_level', 'reason', 'assigned_to', 'status', 'intervention_notes', 'resolution_notes', 'created_at', 'updated_at', 'resolved_at'] },
  student_risk_cache: { pk: 'id', cols: ['id', 'student_id', 'risk_level', 'trigger_type', 'trigger_value', 'trigger_reasons', 'attendance_pct', 'consecutive_absences', 'consecutive_lates', 'total_absences', 'requires_intervention', 'evaluated_at', 'created_at', 'updated_at'] },
  sf4_snapshots: { pk: 'id', cols: ['id', 'school_year', 'month', 'grade', 'section', 'adviser_user_id', 'registered_m', 'registered_f', 'attendance_daily_avg', 'attendance_percentage', 'school_days', 'nlpa_previous', 'nlpa_month', 'transferred_out_previous', 'transferred_out_month', 'transferred_in_previous', 'transferred_in_month', 'generated_at', 'generated_by_user_id', 'status'] },
  webrtc_participants: { pk: 'id', cols: ['id', 'room_id', 'participant_type', 'joined_at', 'left_at', 'last_heartbeat'] },
  webrtc_sessions: { pk: 'id', cols: ['id', 'room_id', 'teacher_id', 'grade', 'section', 'status', 'created_at', 'updated_at'] },
  webrtc_signals: { pk: 'id', cols: ['id', 'room_id', 'sender', 'signal_type', 'signal_data', 'created_at', 'delivered_at'] },
  files: { pk: 'key', cols: ['key', 'content_type', 'size', 'data', 'uploaded_by', 'created_at'], optional: true },
  guardian_registration_tokens: { pk: 'id', cols: ['id', 'student_id', 'created_at', 'expires_at', 'used_at', 'used_guardian_id', 'revoked_at', 'created_by_user_id'], optional: true },
};
// Tables that may be absent in some source exports (e.g. MariaDB snapshot predating D1-only additions).
const OPTIONAL_TABLES = new Set(Object.entries(TABLES).filter(([, m]) => m.optional).map(([t]) => t));

// Files whose timestamps are datetime (UTC-shifted). Everything else date-only.
const DATETIME_COLS = new Set([
  'last_login', 'created_at', 'updated_at', 'linked_at', 'scanned_at', 'notification_sent_at',
  'sent_at', 'reviewed_at', 'read_at', 'generated_at', 'acknowledged_at', 'resolved_at',
  'evaluated_at', 'joined_at', 'left_at', 'last_heartbeat', 'delivered_at',
]);
const DATE_ONLY = new Set(['attendance_date', 'birthdate', 'calendar_date', 'effective_date']);
const BLOB_COLS = new Set(['data']); // files.data — store as BLOB (X'..') when possible

// FK relationships for integrity verification (child -> parent).
const FKS = [
  ['student_guardians', 'student_id', 'students', 'id'],
  ['student_guardians', 'guardian_id', 'guardians', 'id'],
  ['attendance', 'student_id', 'students', 'id'],
  ['attendance', 'updated_by', 'users', 'id'],
  ['attendance_notification_logs', 'attendance_id', 'attendance', 'id'],
  ['attendance_notification_logs', 'student_id', 'students', 'id'],
  ['approval_requests', 'teacher_id', 'users', 'id'],
  ['approval_requests', 'approved_by', 'users', 'id'],
  ['request_logs', 'request_id', 'approval_requests', 'id'],
  ['request_logs', 'user_id', 'users', 'id'],
  ['notifications', 'recipient_user_id', 'users', 'id'],
  ['import_history', 'user_id', 'users', 'id'],
  ['learner_status', 'student_id', 'students', 'id'],
  ['learner_status', 'updated_by', 'users', 'id'],
  ['risk_alerts', 'student_id', 'students', 'id'],
  ['risk_alerts', 'assigned_to', 'users', 'id'],
  ['risk_interventions', 'student_id', 'students', 'id'],
  ['risk_interventions', 'alert_id', 'risk_alerts', 'id'],
  ['risk_interventions', 'assigned_to', 'users', 'id'],
  ['student_risk_cache', 'student_id', 'students', 'id'],
  ['sf4_snapshots', 'adviser_user_id', 'users', 'id'],
  ['sf4_snapshots', 'generated_by_user_id', 'users', 'id'],
  ['webrtc_sessions', 'teacher_id', 'users', 'id'],
  ['guardian_registration_tokens', 'student_id', 'students', 'id'],
];
const UNIQUE = [
  ['users', ['username']],
  ['students', ['student_id']],
  ['students', ['school_id']],
  ['students', ['qr_code']],
  ['guardians', ['telegram_token']],
  ['guardians', ['telegram_chat_id']],
  ['student_guardians', ['student_id', 'guardian_id']],
  ['attendance', ['student_id', 'attendance_date', 'session']],
  ['settings', ['setting_key']],
  ['learner_status', ['student_id', 'school_year']],
  ['student_risk_cache', ['student_id']],
  ['sf4_snapshots', ['school_year', 'month', 'grade', 'section', 'status']],
  ['attendance_notification_logs', ['attendance_id', 'notification_type']],
  ['attendance_notification_logs', ['student_id', 'notification_type', 'attendance_date']],
];
const REQUIRED = [
  ['users', ['username', 'password', 'role']],
  ['guardians', ['full_name', 'telegram_status']],
  ['students', ['student_id', 'school_id', 'first_name', 'last_name', 'gender', 'grade', 'section', 'guardian_name', 'guardian_relationship', 'guardian_contact', 'qr_code', 'enrollment_type']],
  ['attendance', ['student_id', 'attendance_date', 'status']],
  ['settings', ['setting_key']],
];

const ZERO_DATE = /^0000-00-00(?: 00:00:00)?$/;

function shiftManilaToUtc(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(s));
  if (!m) return s;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - 8 * 3600 * 1000;
  const d = new Date(t);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function toHexBlob(buf) {
  let hex = '';
  for (const b of buf) hex += (b & 0xff).toString(16).padStart(2, '0');
  return `X'${hex}'`;
}
function sqlValue(col, v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (BLOB_COLS.has(col)) {
    if (Array.isArray(v)) return toHexBlob(v);
    if (v instanceof Uint8Array) return toHexBlob(v);
    if (typeof v === 'string') {
      const m = /^\[\s*(\d+(?:\s*,\s*\d+)*)\s*\]$/.exec(v.trim());
      if (m) return toHexBlob(m[1].split(/\s*,\s*/).map((x) => Number(x)));
      // base64-ish? keep as hex if looks like hex, else store as text blob literal via cast - safer to store as text
      if (/^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0 && v.length > 0) return `X'${v}'`;
    }
  }
  let s = String(v);
  if ((DATETIME_COLS.has(col) || DATE_ONLY.has(col)) && ZERO_DATE.test(s)) return 'NULL';
  if (DATETIME_COLS.has(col) && !skipShift) s = shiftManilaToUtc(s);
  return `'${s.replace(/'/g, "''")}'`;
}

// ---- canonical value normalization (idempotency-critical) ----
// The legacy PHP wrote 'absent_notification' / 'auto_check' in some code paths;
// the canonical Worker values are 'absent' / 'system'. If the legacy values were
// imported verbatim the cron's "already notified?" check (notification_type =
// 'absent') and the QR filter (scanner_source <> 'system') would both misfire,
// producing duplicate guardian messages and mis-flagged auto-marked rows.
const NORMALIZE = {
  attendance: { scanner_source: { auto_check: 'system' } },
  attendance_notification_logs: { notification_type: { absent_notification: 'absent' } },
};
const normalizations = {};
for (const [t, cols] of Object.entries(NORMALIZE)) {
  for (const row of (bundle.data?.[t] || [])) {
    for (const [col, map] of Object.entries(cols)) {
      const v = row[col];
      if (v === null || v === undefined) continue;
      if (map[String(v)] === undefined) continue;
      const to = map[String(v)];
      row[col] = to;
      const k = `${t}.${col}: ${v} -> ${to}`;
      normalizations[k] = (normalizations[k] || 0) + 1;
    }
  }
}

// ---- schema CHECK pre-flight ----
// Mirrors the CHECK constraints in cloudflare/d1/schema.sql. A value outside the
// allowed set would abort the import mid-file, so it is reported up front.
const CHECKS = [
  ['users', 'role', ['Administrator', 'Teacher', 'Guard']],
  ['students', 'gender', ['Male', 'Female', 'Other']],
  ['students', 'telegram_status', ['Pending', 'Linked']],
  ['students', 'status', ['Active', 'Inactive']],
  ['students', 'enrollment_type', ['new', 'transfer']],
  ['guardians', 'telegram_status', ['Pending', 'Linked']],
  ['attendance', 'session', ['morning', 'afternoon']],
  ['attendance', 'status', ['Present', 'Late', 'Absent', 'Excused', 'Half-Day']],
  ['approval_requests', 'request_type', ['register', 'edit', 'drop']],
  ['approval_requests', 'status', ['pending', 'approved', 'rejected']],
  ['request_logs', 'action', ['created', 'reviewed', 'approved', 'rejected']],
  ['import_history', 'status', ['Completed', 'Completed with Warnings', 'Failed', 'Processing']],
  ['import_errors', 'status', ['pending', 'fixed', 'imported']],
  ['learner_status', 'status', ['Active', 'Transferred Out', 'Dropped', 'NLPA']],
  ['message_log', 'status', ['sent', 'failed']],
  ['message_log', 'message_type', ['text', 'image', 'video']],
  ['risk_alerts', 'risk_level', ['LOW', 'MODERATE', 'HIGH']],
  ['risk_alerts', 'status', ['active', 'acknowledged', 'resolved']],
  ['risk_interventions', 'risk_level', ['LOW', 'MODERATE', 'HIGH']],
  ['risk_interventions', 'status', ['open', 'in_progress', 'resolved']],
  ['student_risk_cache', 'risk_level', ['LOW', 'MODERATE', 'HIGH']],
  ['sf4_snapshots', 'status', ['draft', 'final', 'archived']],
  ['webrtc_participants', 'participant_type', ['teacher', 'mobile']],
  ['webrtc_sessions', 'status', ['waiting', 'active', 'ended']],
  ['webrtc_signals', 'sender', ['teacher', 'mobile']],
];
const checkViolations = [];
// MySQL ENUM comparisons are case-insensitive but SQLite CHECKs are not, so an
// enum-derived value such as 'pending' must be mapped to the schema's canonical
// spelling 'Pending'. Case-only mismatches are rewrites, not violations.
for (const [t, c, allowed] of CHECKS) {
  for (const row of (bundle.data?.[t] || [])) {
    const v = row[c];
    if (v === null || v === undefined || allowed.includes(String(v))) continue;
    const ci = allowed.find((a) => a.toLowerCase() === String(v).trim().toLowerCase());
    if (!ci) continue;
    row[c] = ci;
    const k = `${t}.${c}: ${v} -> ${ci}`;
    normalizations[k] = (normalizations[k] || 0) + 1;
  }
}
for (const [t, c, allowed] of CHECKS) {
  for (const r of (bundle.data?.[t] || [])) {
    const v = r[c];
    if (v === null || v === undefined) continue;
    if (!allowed.includes(String(v))) checkViolations.push({ table: t, column: c, value: String(v), id: r[TABLES[t].pk] });
  }
}

// ---- build SQL ----
const lines = [];
lines.push('-- Generated by cloudflare/d1/migrate/build_d1_sql.mjs');
lines.push(`-- Source: ${bundle.meta?.source_engine || 'unknown'}; generated_at_utc: ${bundle.meta?.generated_at_utc || 'n/a'}`);
lines.push(`-- Source tz: ${bundle.meta?.source_time_zone || 'n/a'} (${bundle.meta?.source_utc_offset || 'n/a'})`);
lines.push('PRAGMA foreign_keys = OFF;');
lines.push('BEGIN TRANSACTION;');
if (wipe) {
  for (const t of Object.keys(TABLES).reverse()) lines.push(`DELETE FROM ${t};`);
}

const expectedTables = Object.keys(TABLES);
const requiredTables = expectedTables.filter((t) => !OPTIONAL_TABLES.has(t));
const bundleTables = Object.keys(bundle.data || {});
const missingTables = requiredTables.filter((t) => !bundleTables.includes(t));
const missingOptionalTables = expectedTables.filter((t) => OPTIONAL_TABLES.has(t) && !bundleTables.includes(t));
const extraTables = bundleTables.filter((t) => !expectedTables.includes(t));
const report = {
  generated_at_utc: new Date().toISOString(),
  tool: 'build_d1_sql.mjs',
  source: bundle.meta || {},
  source_file: inPath,
  source_bytes: raw.length,
  source_sha256: sourceSha256,
  source_tz: sourceTz,
  skip_datetime_shift: skipShift,
  wipe: !!wipe,
  expected_tables: expectedTables,
  missing_tables: missingTables,
  missing_optional_tables: missingOptionalTables,
  extra_tables: extraTables,
  tables: {},
  normalizations,
  check_violations: checkViolations,
  foreign_key_violations: [],
  required_violations: [],
  unique_violations: [],
  pk_violations: [],
  column_coverage: {},
  errors: [],
};

for (const [t, meta] of Object.entries(TABLES)) {
  const rows = bundle.data?.[t] || [];
  report.tables[t] = { source_rows: rows.length, emitted_rows: 0, shifted_datetimes: 0, nulled_zero_dates: 0 };
  // column coverage
  const seenCols = new Set();
  for (const r of rows) for (const k of Object.keys(r)) seenCols.add(k);
  const unknown = [...seenCols].filter((c) => !meta.cols.includes(c));
  const missing = meta.cols.filter((c) => !seenCols.has(c) && rows.length > 0);
  report.column_coverage[t] = { seen: [...seenCols].sort(), unknown, missing_expected_in_rows: missing };
  if (!rows.length) continue;
  const colList = meta.cols.join(', ');
  const batch = [];
  for (const row of rows) {
    const vals = meta.cols.map((c) => {
      const raw = row[c];
      if (raw === undefined || raw === null) return 'NULL';
      const s = String(raw);
      if ((DATETIME_COLS.has(c) || DATE_ONLY.has(c)) && ZERO_DATE.test(s)) { report.tables[t].nulled_zero_dates++; return 'NULL'; }
      if (DATETIME_COLS.has(c) && !skipShift && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(s)) report.tables[t].shifted_datetimes++;
      return sqlValue(c, raw);
    });
    batch.push(`INSERT OR REPLACE INTO ${t} (${colList}) VALUES (${vals.join(', ')});`);
    report.tables[t].emitted_rows++;
  }
  lines.push(`-- ${t}: ${batch.length} rows`);
  lines.push(...batch);
}
lines.push('COMMIT;');
lines.push('PRAGMA foreign_keys = ON;');

// ---- verification: FKs ----
const present = (t) => new Set((bundle.data?.[t] || []).map((r) => String(r[TABLES[t].pk])));
const pkCache = {};
for (const t of Object.keys(TABLES)) pkCache[t] = present(t);
for (const [child, col, parent, pcol] of FKS) {
  const parentIds = new Set((bundle.data?.[parent] || []).map((r) => String(r[pcol])));
  let bad = 0; const samples = [];
  for (const r of (bundle.data?.[child] || [])) {
    const v = r[col];
    if (v === null || v === undefined || String(v) === '') continue;
    if (!parentIds.has(String(v))) { bad++; if (samples.length < 5) samples.push({ [TABLES[child].pk]: r[TABLES[child].pk], [col]: v }); }
  }
  if (bad) report.foreign_key_violations.push({ child, column: col, parent, count: bad, samples });
}

// ---- verification: required NOT NULL ----
for (const [t, cols] of REQUIRED) {
  for (const c of cols) {
    const bad = (bundle.data?.[t] || []).filter((r) => { const v = r[c]; return v === null || v === undefined || String(v) === ''; });
    if (bad.length) report.required_violations.push({ table: t, column: c, count: bad.length, samples: bad.slice(0, 3).map((r) => r[TABLES[t].pk]) });
  }
}

// ---- verification: primary key duplicates (INSERT OR REPLACE would silently lose data) ----
const pkViolations = [];
for (const [t, meta] of Object.entries(TABLES)) {
  const seenPk = new Map();
  for (const r of (bundle.data?.[t] || [])) {
    const pk = r[meta.pk];
    if (pk === null || pk === undefined) continue;
    const k = String(pk);
    if (seenPk.has(k)) pkViolations.push({ table: t, pk: meta.pk, value: k, first_index: seenPk.get(k), duplicate_index: r.__row_index ?? '?' });
    else seenPk.set(k, r.__row_index ?? 0);
  }
}
report.pk_violations = pkViolations;

// ---- verification: unique ----
for (const [t, cols] of UNIQUE) {
  const seen = new Map();
  for (const r of (bundle.data?.[t] || [])) {
    const key = cols.map((c) => String(r[c] ?? '\u0000')).join('\u0001');
    if (cols.some((c) => r[c] === null || r[c] === undefined)) continue;
    if (seen.has(key)) { report.unique_violations.push({ table: t, columns: cols, value: key.replace(/\u0001/g, ' | '), first_id: seen.get(key), duplicate_id: r[TABLES[t].pk] }); }
    else seen.set(key, r[TABLES[t].pk]);
  }
}

report.missing_tables_count = missingTables.length;
report.missing_optional_tables_count = missingOptionalTables.length;
report.extra_tables_count = extraTables.length;
if (missingTables.length) console.log(`  ! missing required tables in bundle: ${missingTables.join(', ')}`);
if (missingOptionalTables.length) console.log(`  ~ missing optional tables in bundle (non-blocking): ${missingOptionalTables.join(', ')}`);
if (extraTables.length) console.log(`  ! extra tables in bundle (ignored by schema map): ${extraTables.join(', ')}`);

mkdirSync(outDir, { recursive: true });
const importSql = lines.join('\n') + '\n';
writeFileSync(join(outDir, 'import.sql'), importSql);
const reportJson = JSON.stringify(report, null, 2);
writeFileSync(join(outDir, 'import_report.json'), reportJson);

const importSha = createHash('sha256').update(importSql).digest('hex');
const reportSha = createHash('sha256').update(reportJson).digest('hex');
const manifest = {
  generated_at_utc: report.generated_at_utc,
  tool: 'build_d1_sql.mjs',
  source: {
    file: inPath,
    bytes: raw.length,
    sha256: report.source_sha256,
    meta: bundle.meta || {},
    source_tz: sourceTz,
    skip_datetime_shift: skipShift,
  },
  artifacts: {
    'import.sql': { bytes: Buffer.byteLength(importSql), sha256: importSha },
    'import_report.json': { bytes: Buffer.byteLength(reportJson), sha256: reportSha },
  },
  tables: report.tables,
  totals: {
    expected_tables: expectedTables.length,
    required_tables: requiredTables.length,
    missing_required_tables: missingTables.length,
    missing_optional_tables: missingOptionalTables.length,
    extra_tables: extraTables.length,
    emitted_rows: Object.values(report.tables).reduce((a, t) => a + t.emitted_rows, 0),
    source_rows: Object.values(report.tables).reduce((a, t) => a + t.source_rows, 0),
  },
  blocking: {
    pk_violations: report.pk_violations.length,
    foreign_key_violations: report.foreign_key_violations.length,
    required_violations: report.required_violations.length,
    unique_violations: report.unique_violations.length,
    check_violations: report.check_violations.length,
    missing_tables: missingTables.length,
  },
};
writeFileSync(join(outDir, 'import_manifest.json'), JSON.stringify(manifest, null, 2));

const totalRows = manifest.totals.emitted_rows;
console.log(`import.sql written (${totalRows} rows)`);
console.log(`  tables: ${Object.keys(report.tables).length}`);
console.log(`  shifted datetimes (Manila->UTC): ${Object.values(report.tables).reduce((a, t) => a + t.shifted_datetimes, 0)}`);
console.log(`  zero-dates nulled: ${Object.values(report.tables).reduce((a, t) => a + t.nulled_zero_dates, 0)}`);
console.log(`  canonical value rewrites: ${Object.values(normalizations).reduce((a, n) => a + n, 0)}`);
console.log(`  PK violations: ${report.pk_violations.length}`);
console.log(`  CHECK violations: ${checkViolations.length}`);
console.log(`  FK violations: ${report.foreign_key_violations.length}`);
console.log(`  required violations: ${report.required_violations.length}`);
console.log(`  unique violations: ${report.unique_violations.length}`);
for (const [k, n] of Object.entries(normalizations)) console.log(`    ~ normalized ${k} (${n})`);
for (const v of report.pk_violations.slice(0, 20)) console.log(`    ! PK ${v.table}.${v.pk} duplicate value ${v.value}`);
for (const v of report.check_violations.slice(0, 20)) console.log(`    ! CHECK ${v.table}.${v.column} = ${JSON.stringify(v.value)} (id ${v.id})`);
for (const v of report.foreign_key_violations) console.log(`    ! FK ${v.child}.${v.column} -> ${v.parent}: ${v.count}`);
for (const v of report.required_violations) console.log(`    ! NOT NULL ${v.table}.${v.column}: ${v.count}`);
for (const v of report.unique_violations) console.log(`    ! UNIQUE ${v.table}(${v.columns.join(',')}): ${v.value}`);
console.log('import_report.json written');
console.log('import_manifest.json written');
// Any violation blocks the import: a UNIQUE/PK clash would be silently collapsed by
// INSERT OR REPLACE (silent data loss) and a CHECK clash aborts mid-file. Missing
// expected tables also block - an incomplete export must not be treated as ready.
const blocking = report.foreign_key_violations.length + report.required_violations.length
  + report.unique_violations.length + report.check_violations.length + report.pk_violations.length
  + missingTables.length;
process.exit(blocking ? 1 : 0);
