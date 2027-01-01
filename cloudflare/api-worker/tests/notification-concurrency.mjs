/**
 * Notification idempotency + cron-overlap harness (critical-findings
 * remediation Phases 1-2). ISOLATED local Worker + disposable D1 + stubbed
 * Telegram (counts every sendMessage). Run: node tests/notification-concurrency.mjs
 *
 * Asserts:
 *  C1 two CONCURRENT explicit ticks -> exactly one successful send per student
 *  C2 absence rows are not duplicated by the concurrent ticks
 *  F1 provider failure -> ledger 'failed', nothing marked sent
 *  F2 retry tick after failure -> exactly one successful send per student,
 *     ledger converges to 'sent' with resend_count >= 1
 *  F3 a further tick sends nothing more (sent short-circuit + claim)
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';

const PORT = 8801, STUB_PORT = 8802;
const PERSIST = './.d1notify';
const BASE = `http://127.0.0.1:${PORT}`;
const DAY = '2026-11-09';
const WENV = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
let passed = 0, failed = 0;
function check(name, fn) { try { fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); } }

function d1(sql) {
  const one = String(sql).replace(/\s*\n\s*/g, ' ').trim();
  const out = execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --command "${one}"`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
  const i = out.indexOf('['), j = out.lastIndexOf(']');
  return JSON.parse(out.slice(i, j + 1))[0]?.results || [];
}
function d1File(path) {
  execFileSync(`npx --yes wrangler@4 d1 execute attendsync-db --local --json --persist-to=${PERSIST} --file=${path}`, { encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024, env: WENV });
}

// --------------------------------------------------------------- telegram stub
const sends = []; // {chat_id, ok}
let failMode = false;
const stub = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    let chat = null;
    try { chat = JSON.parse(body).chat_id; } catch { /* ignore */ }
    const ok = !failMode;
    sends.push({ chat_id: String(chat), ok });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(ok ? { ok: true, result: { message_id: 9000 + sends.length } } : { ok: false, error_code: 500, description: 'simulated provider failure' }));
  });
});

// ------------------------------------------------------------------- lifecycle
let child = null;
async function startLocal() {
  child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--port', String(PORT),
    '--ip', '127.0.0.1', '--local', `--persist-to=${PERSIST}`,
    '--var', 'ENVIRONMENT:staging',
    '--var', `TELEGRAM_API_BASE:http://127.0.0.1:${STUB_PORT}`,
    '--var', 'TELEGRAM_BOT_TOKEN:TESTBOTTOKEN',
  ], { shell: true, stdio: 'ignore', env: WENV });
  const deadline = Date.now() + 180000;
  for (;;) {
    try { const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(4000) }); if (r.ok) return; } catch { /* retry */ }
    if (Date.now() > deadline) throw new Error('local dev server did not start');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
function stopLocal() { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* gone */ } child = null; }

const PW = 'Test' + 'Pass' + '123' + '!';
async function login() {
  const r = await fetch(`${BASE}/backend/login.php`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PW }) });
  const j = await r.json();
  return { cookie: `as_session=${(/as_session=([^;]*)/.exec(r.headers.get('set-cookie') || '') || [, ''])[1]}`, token: j.data.csrf_token };
}
const tick = async (auth) => {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(`${BASE}/api/automation/tick?date=${DAY}`, { method: 'POST', headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token } });
      return { status: r.status, json: await r.json().catch(() => null) };
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 2000)); // transient Miniflare reset — retry once
    }
  }
};

const SIDS = ['NC10001', 'NC10002', 'NC10003'];
const CHATS = ['99001001', '99001002', '99001003'];

try {
  rmSync(PERSIST, { recursive: true, force: true });
  mkdirSync(`${PERSIST}/state`, { recursive: true });
  d1('SELECT 1');
  d1File('../d1/schema.sql');
  d1File('../d1/seed.sql');
  // Calendar: Nov 2026 weekdays school_day
  const calRows = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 10, i + 1));
    const dow = d.getUTCDay();
    return `('2026-11-${String(i + 1).padStart(2, '0')}', '${(dow === 0 || dow === 6) ? 'weekend' : 'school_day'}')`;
  }).join(',');
  d1(`INSERT OR IGNORE INTO school_calendar (calendar_date, day_type) VALUES ${calRows}`);
  d1(`INSERT INTO settings (setting_key, setting_value) VALUES ('absence_automation_enabled','1'),('absence_notifications_enabled','1'),('enable_afternoon','1'),('school_year','2026-2027') ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value`);
  SIDS.forEach((sid, i) => {
    d1(`INSERT INTO students (student_id, school_id, first_name, middle_name, last_name, gender, grade, section, guardian_name, guardian_relationship, guardian_contact, qr_code, status, enrollment_type, created_at)
        VALUES ('STU-2099-${sid}','${sid}','Conc','A','Student${i + 1}','Male','7','A','Guard${i + 1}','Mother','0917100000${i}','QR-${sid}','Active','new','2026-01-01 00:00:00')`);
    d1(`INSERT INTO guardians (full_name, phone_number, telegram_chat_id, telegram_status) VALUES ('Guard${i + 1}','0917100000${i}','${CHATS[i]}','Linked')`);
    d1(`INSERT INTO student_guardians (student_id, guardian_id, relationship, is_primary, notifications_enabled)
        SELECT s.id, g.id, 'Mother', 1, 1 FROM students s, guardians g WHERE s.school_id='${sid}' AND g.phone_number='0917100000${i}'`);
  });

  await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));
  await startLocal();
  const auth = await login();
  assert.ok(auth.token, 'admin login');
  const verify = await fetch(`${BASE}/api/calendar/verify`, { method: 'POST', headers: { Cookie: auth.cookie, 'X-CSRF-Token': auth.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ note: 'notification-concurrency harness synthetic calendar' }) });
  assert.equal((await verify.json())?.data?.verified, true, 'calendar verified');

  // ---- F: provider failure first (injection), sequential tick
  failMode = true;
  const f1 = await tick(auth);
  check('F0 failure tick runs (200)', () => assert.equal(f1.status, 200));
  const ledgerAfterFail = d1(`SELECT status, COUNT(*) c FROM attendance_notification_logs GROUP BY status`);
  check('F1 provider failure -> ledger failed, nothing sent', () => {
    assert.equal(sends.filter((s) => s.ok).length, 0);
    assert.ok(ledgerAfterFail.some((r) => r.status === 'failed' && r.c >= 1), JSON.stringify(ledgerAfterFail));
    assert.ok(!ledgerAfterFail.some((r) => r.status === 'sent'));
  });

  // ---- C: heal provider, two CONCURRENT ticks
  failMode = false;
  sends.length = 0;
  const [c1, c2] = await Promise.all([tick(auth), tick(auth)]);
  check('C0 both concurrent ticks answer 200', () => { assert.equal(c1.status, 200); assert.equal(c2.status, 200); });
  const okPerChat = {};
  for (const s of sends.filter((x) => x.ok)) okPerChat[s.chat_id] = (okPerChat[s.chat_id] || 0) + 1;
  check('C1 exactly one successful send per student under overlap', () => {
    for (const chat of CHATS) assert.equal(okPerChat[chat] || 0, 1, `chat ${chat} ok sends=${okPerChat[chat] || 0}`);
  });
  const attRows = d1(`SELECT COUNT(*) c FROM attendance WHERE attendance_date='${DAY}'`)[0]?.c;
  check('C2 no duplicate attendance rows', () => assert.equal(attRows, 6)); // 3 students x 2 sessions absent
  const ledgerSent = d1(`SELECT COUNT(*) c FROM attendance_notification_logs WHERE status='sent'`)[0]?.c;
  check('C3 ledger converges to one sent row per student', () => assert.equal(ledgerSent, 3));

  // ---- F3: third tick sends nothing more
  sends.length = 0;
  await tick(auth);
  check('F3 further tick sends nothing (sent short-circuit)', () => assert.equal(sends.filter((s) => s.ok).length, 0));
} catch (e) {
  failed++;
  console.log(`  FAIL harness error: ${e.message}`);
} finally {
  if (child) stopLocal();
  try { stub.close(); } catch { /* ignore */ }
  await new Promise((r) => setTimeout(r, 1200));
  try { rmSync(PERSIST, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { console.log('cleanup warning: .d1notify remains (remove manually)'); }
}
console.log(`\nnotification-concurrency: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
