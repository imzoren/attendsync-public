/**
 * Quick restore-path probe: seeds a clean D1, creates backup, resets, exports SQL, prints export.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';

const PORT = 8810;
const PERSIST = './.d1restoreprobe/state';
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-11-17';
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  const out = execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --command "${one}" --persist-to=${PERSIST}`, { encoding: 'utf8', shell: true, env: WENV, maxBuffer: 64 * 1024 * 1024 });
  const i = out.indexOf('['); const j = out.lastIndexOf(']');
  if (i < 0) return [];
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
const d1File = (p) => execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${p}`, { encoding: 'utf8', shell: true, env: WENV, maxBuffer: 64 * 1024 * 1024 });
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`], { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch {}
    if (Date.now() > deadline) throw new Error('dev server did not become healthy');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
let child = null;
const stopLocal = () => { if (child) { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch {} child = null; } };

const seedSql = `
INSERT INTO users (id, username, first_name, last_name, password, role) VALUES (201,'admin2','Admin2','A2','x','Administrator');
INSERT INTO guardians (id, full_name, phone_number, telegram_chat_id, telegram_status) VALUES (888001,'Fixture Guardian','09170000000','921111','Linked');
INSERT INTO students (id, student_id, school_id, first_name, middle_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at) VALUES
 (101,'STU-TEST-HF-001','SCH-HF-001','Fault','X','Target','Male','9','HF','Fixture Guardian','Mother','09170000000','QR-HF-001','Active','new','2026-01-01 00:00:00');
INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled) VALUES (101, 888001, 'Mother', 1, 1);
INSERT INTO attendance (id, student_id, attendance_date, session, status, time_in, scanner_source, created_at) VALUES (1001,101,'2026-11-17','morning','Present','07:15','qr','2026-11-17 00:00:00');
INSERT INTO scan_audit (id, student_id, attendance_date, session, status, result, scanned_at, scanner_source) VALUES (3001,101,'2026-11-17','morning','Present','time_in','2026-11-17 07:20:00','test');
INSERT INTO attendance_notification_logs (id, attendance_id, student_id, attendance_date, session, notification_type, status) VALUES (5001,1001,101,'2026-11-17','morning','time_out_warning','sent');
`;

(async () => {
  rmSync('./.d1restoreprobe', { recursive: true, force: true });
  mkdirSync('./.d1restoreprobe/state', { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  writeFileSync('./.d1restoreprobe/seed.sql', seedSql, { encoding: 'utf8' });
  d1File('./.d1restoreprobe/seed.sql');
  await startLocal();
  // disable automation before any backup/handover step (handover requires OFF)
  d1("INSERT OR REPLACE INTO settings (setting_key, setting_value, setting_group) VALUES ('absence_automation_enabled','0','general'), ('absence_notifications_enabled','0','general')");
  console.log('attendance rows before:', d1("SELECT COUNT(*) AS n FROM attendance")[0]?.n);
  console.log('scan_audit rows before:', d1("SELECT COUNT(*) AS n FROM scan_audit")[0]?.n);
  console.log('ledger rows before:', d1("SELECT COUNT(*) AS n FROM attendance_notification_logs")[0]?.n);

  // login + backup + reset + export
  const login = await fetch(`${BASE}/backend/login.php`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'TestPass123!' }) });
  const lb = await login.json(); const cookie = (login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie')]).map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  const csrf = lb?.data?.csrf_token;
  const call = (path, opts) => fetch(`${BASE}${path}`, { method: opts?.method || 'GET', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: opts?.body === undefined ? undefined : JSON.stringify(opts.body) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  console.log('--backup--');
  const bk = await call('/api/handover/backup/create', { method: 'POST', body: { scope: ['A','B','C'], reason: 'restore probe' } });
  console.log('backup:', JSON.stringify(bk.json));
  console.log('--reset--');
  const rst = await call('/api/handover/execute', { method: 'POST', body: { scope: ['A','B','C'], backup_id: bk.json.data.artifact.id, reason: 'restore probe', confirm: 'RESET TEST DATA' } });
  console.log('reset:', JSON.stringify(rst.json));
  console.log('attendance rows after reset:', d1("SELECT COUNT(*) AS n FROM attendance")[0]?.n);
  console.log('--export--');
  const exp = await call('/api/handover/artifacts/' + bk.json.data.artifact.id + '/export', { method: 'GET' });
  const sql = exp.json?.data?.sql || '';
  console.log('export length:', sql.length);
  console.log('--- SQL ---');
  console.log(sql);
  console.log('------------');
})().finally(() => { stopLocal(); });
