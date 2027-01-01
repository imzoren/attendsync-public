import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const MIGRATE = resolve(import.meta.dirname, '../../d1/migrate/build_d1_sql.mjs');

function runBuild(bundle, extraArgs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'attendsync-mig-'));
  const inPath = join(dir, 'bundle.json');
  writeFileSync(inPath, JSON.stringify(bundle));
  const outDir = join(dir, 'out');
  try {
    const out = execFileSync(process.execPath, [MIGRATE, `--in=${inPath}`, `--out-dir=${outDir}`, ...extraArgs], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const report = JSON.parse(readFileSync(join(outDir, 'import_report.json'), 'utf8'));
    const manifest = JSON.parse(readFileSync(join(outDir, 'import_manifest.json'), 'utf8'));
    return { ok: true, out, report, manifest, outDir };
  } catch (e) {
    let report = null, manifest = null;
    try { report = JSON.parse(readFileSync(join(outDir, 'import_report.json'), 'utf8')); } catch {}
    try { manifest = JSON.parse(readFileSync(join(outDir, 'import_manifest.json'), 'utf8')); } catch {}
    return { ok: false, out: String(e.stdout || '') + String(e.stderr || ''), report, manifest, outDir };
  } finally {
    // keep outDir for inspection on failure? cleaned by caller if needed
  }
}

const baseBundle = {
  meta: { source_engine: 'mariadb-test', generated_at_utc: '2026-01-01T00:00:00Z', source_time_zone: 'SYSTEM', source_utc_offset: '+08:00' },
  data: {
    users: [{ id: 1, username: 'admin', first_name: 'A', middle_name: null, last_name: 'B', suffix: null, password: 'x', role: 'Administrator', grade: null, section: null, last_login: '2026-01-01 08:00:00', created_at: '2026-01-01 08:00:00', updated_at: '2026-01-01 08:00:00' }],
    guardians: [{ id: 1, full_name: 'G One', phone_number: null, telegram_token: null, telegram_chat_id: null, telegram_status: 'Pending', linked_at: null, qr_path: null, created_at: '2026-01-01 08:00:00', updated_at: '2026-01-01 08:00:00' }],
    students: [{ id: 1, student_id: 'S1', school_id: 'SCH1', first_name: 'S', middle_name: null, last_name: 'One', gender: 'Male', other_gender: null, birthdate: '2010-01-01', grade: '7', section: 'A', address: null, father_name: null, mother_name: null, guardian_name: 'G', guardian_relationship: 'Parent', guardian_contact: '0', telegram_chat_id: null, telegram_token: null, telegram_status: 'Pending', linked_at: null, qr_code: 'QR1', photo: null, status: 'Active', enrollment_type: 'new', remarks: null, notes: null, created_at: '2026-01-01 08:00:00', updated_at: '2026-01-01 08:00:00' }],
    student_guardians: [],
    attendance: [{ id: 1, student_id: 1, attendance_date: '2026-01-01', session: 'morning', morning_status: 'Present', afternoon_status: null, time_in: '07:00:00', time_out: null, status: 'Present', scanner_source: 'laptop', remarks: null, notes: null, notification_sent: 0, notification_sent_at: null, created_at: '2026-01-01 08:00:00', updated_at: '2026-01-01 08:00:00', updated_by: 1, excuse_proof_path: null, excuse_proof_mime: null, excuse_proof_original: null }],
    attendance_notification_logs: [], scan_audit: [], school_calendar: [], settings: [],
    approval_requests: [], request_logs: [], notifications: [], import_history: [], import_errors: [],
    learner_status: [], message_log: [], risk_alerts: [], risk_interventions: [], student_risk_cache: [],
    sf4_snapshots: [], webrtc_participants: [], webrtc_sessions: [], webrtc_signals: [],
  },
};

test('build_d1_sql produces report+manifest and shifts Manila datetimes by default', () => {
  const r = runBuild(baseBundle);
  assert.equal(r.ok, true, r.out);
  assert.equal(r.report.tables.users.emitted_rows, 1);
  assert.equal(r.report.tables.attendance.shifted_datetimes > 0, true);
  // users+guardians+students+attendance = 4
  assert.equal(r.manifest.totals.emitted_rows, 4);
  assert.match(r.manifest.artifacts['import.sql'].sha256, /^[a-f0-9]{64}$/);
});

test('build_d1_sql --source-tz=utc skips datetime shift', () => {
  const b = structuredClone(baseBundle);
  b.meta.source_time_zone = 'utc'; b.meta.source_utc_offset = '+00:00';
  const r = runBuild(b, ['--source-tz=utc']);
  assert.equal(r.ok, true, r.out);
  assert.equal(r.report.tables.attendance.shifted_datetimes, 0);
  assert.equal(r.report.skip_datetime_shift, true);
});

test('build_d1_sql blocks on duplicate PK', () => {
  const b = structuredClone(baseBundle);
  b.data.users.push({ ...b.data.users[0], username: 'other' });
  const r = runBuild(b);
  assert.equal(r.ok, false);
  assert.equal(r.report.pk_violations.length > 0, true);
});

test('build_d1_sql blocks on missing expected table', () => {
  const b = structuredClone(baseBundle);
  delete b.data.settings;
  const r = runBuild(b);
  assert.equal(r.ok, false);
  assert.ok(r.report.missing_tables.includes('settings'));
});

test('build_d1_sql blocks on FK violation', () => {
  const b = structuredClone(baseBundle);
  b.data.attendance[0].student_id = 9999;
  const r = runBuild(b);
  assert.equal(r.ok, false);
  assert.ok(r.report.foreign_key_violations.length > 0);
});
