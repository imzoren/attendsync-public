/**
 * Telegram delivery + notification ledger.
 *
 * Ported from backend/telegram_api.php (sendAttendanceNotification,
 * getMessageTemplate, replacePlaceholders, logNotification,
 * hasNotificationBeenLogged) so that BOTH the QR scanner
 * (src/handlers/attendance.js) and the attendance automation
 * (src/handlers/integrations.js) share one implementation.
 *
 * Without TELEGRAM_BOT_TOKEN every send returns ok:false and the ledger records
 * status='failed' with the reason — a notification is never reported as sent
 * unless the Telegram API accepted it.
 */
import { one, all, run, settingsMap, manilaToday } from './core.js';
import { TEMPLATES, replacePlaceholders, DEFAULT_SCHOOL_NAME, escapeHtml } from './templates.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

/** 'HH:MM[:SS]' -> 'hh:mm AM/PM' (PHP date('h:i A')). */
export function fmtTime(t) {
  if (!t || t === '--:--') return '--:--';
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t));
  if (!m) return String(t);
  let h = parseInt(m[1], 10);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m[2]} ${ap}`;
}

/** 'YYYY-MM-DD' -> 'F d, Y' (PHP date('F d, Y')). */
export function fmtDateLong(ymd) {
  const [y, mo, d] = String(ymd).split('-').map((x) => parseInt(x, 10));
  if (!y || !mo || !d || mo < 1 || mo > 12) return String(ymd);
  return `${MONTHS[mo - 1]} ${String(d).padStart(2, '0')}, ${y}`;
}

/** PHP convertTimeToFloat('HH:MM') -> minutes. */
export function hhmmMinutes(t, dflt) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || dflt));
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : 0;
}

/** Thin Telegram Bot API caller. Always resolves; never throws. */
export async function telegramApi(env, method, payload) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, error: 'bot_token_not_configured' };
  const base = env.TELEGRAM_API_BASE || 'https://api.telegram.org';
  // A Telegram stall must never hold the cron tick or a teacher request open:
  // the Worker ends the request when the caller returns, and this abort bounds
  // the wait. The ledger keeps a failed/skipped row so the next tick retries.
  const timeoutMs = Math.max(1000, Math.min(30000, parseInt(env.TELEGRAM_TIMEOUT_MS || '10000', 10) || 10000));
  try {
    const res = await fetch(`${base}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return await res.json();
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}

/** Multipart Bot API caller (e.g. sendPhoto). `file` = { field, filename, contentType, bytes }. */
export async function telegramApiMultipart(env, method, fields = {}, file = null) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, error: 'bot_token_not_configured' };
  const base = env.TELEGRAM_API_BASE || 'https://api.telegram.org';
  const timeoutMs = Math.max(1000, Math.min(30000, parseInt(env.TELEGRAM_TIMEOUT_MS || '15000', 10) || 15000));
  try {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields || {})) {
      if (v !== undefined && v !== null) fd.append(k, String(v));
    }
    if (file && file.bytes) {
      const blob = new Blob([file.bytes], { type: file.contentType || 'application/octet-stream' });
      fd.append(file.field || 'photo', blob, file.filename || 'attachment');
    }
    const res = await fetch(`${base}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(timeoutMs) });
    return await res.json();
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}

/** Download a Telegram file by file_id server-side only (never expose bot token). */
export async function telegramDownloadFile(env, fileId) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, error: 'bot_token_not_configured' };
  const base = env.TELEGRAM_API_BASE || 'https://api.telegram.org';
  const meta = await telegramApi(env, 'getFile', { file_id: fileId });
  if (!meta?.ok || !meta?.result?.file_path) return { ok: false, error: meta?.description || meta?.error || 'getFile_failed' };
  try {
    const res = await fetch(`${base}/file/bot${env.TELEGRAM_BOT_TOKEN}/${meta.result.file_path}`);
    if (!res.ok) return { ok: false, error: `file_http_${res.status}` };
    const bytes = new Uint8Array(await res.arrayBuffer());
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    return { ok: true, bytes, contentType, file_path: meta.result.file_path };
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}

/**
 * Shared legacy renderer + dispatch for the old single-guardian path is
 * retired: all notification pathways route through notifyGuardianStatus /
 * notifyScan (dispatchToGuardians), which internally handles the global
 * switch, guardian preferences, opt-outs, multi-guardian fan-out, retry
 * merging, and truthful ledger recording. These wrappers exist so legacy
 * callers continue to compile without reaching the provider directly.
 */
export async function hasNotificationBeenLogged(env, attendanceId, type) {
  return !!(await one(env.DB,
    `SELECT id FROM attendance_notification_logs
      WHERE attendance_id = ? AND notification_type = ? AND status = 'sent' LIMIT 1`,
    attendanceId, type));
}

/**
 * PHP logNotification(): idempotent ledger upsert. A 'sent' row is never
 * downgraded or re-stamped; a 'failed' row is upgraded by a later success.
 * Both unique indexes are handled, not just (attendance_id, notification_type).
 *
 * `resendCount` overrides the resend_count column (used by the multi-guardian
 * path for truthful retry accounting); when null the value is carried forward
 * and incremented on every re-attempt of a previously recorded row.
 */
export async function logNotification(env, attendanceId, studentId, date, session, type, status = 'sent', error = null, resendCount = null) {
  const converge = async (row) => {
    if (row.status === 'sent') return;
    const next = resendCount ?? ((Number(row.resend_count) || 0) + 1);
    await run(env.DB,
      'UPDATE attendance_notification_logs SET status = ?, error_message = ?, resend_count = ?, sent_at = CURRENT_TIMESTAMP WHERE id = ?',
      status, error ?? null, next, row.id);
  };
  const byAtt = await one(env.DB,
    'SELECT id, status, resend_count FROM attendance_notification_logs WHERE attendance_id = ? AND notification_type = ?',
    attendanceId, type);
  if (byAtt) return converge(byAtt);
  try {
    await run(env.DB,
      `INSERT INTO attendance_notification_logs
         (attendance_id, student_id, attendance_date, session, notification_type, sent_at, status, error_message, resend_count)
       VALUES (?,?,?,?,?, CURRENT_TIMESTAMP, ?, ?, ?)`,
      attendanceId, studentId, date, session, type, status, error ?? null, resendCount ?? 0);
  } catch (e) {
    const byStudent = await one(env.DB,
      'SELECT id, status, resend_count FROM attendance_notification_logs WHERE student_id = ? AND notification_type = ? AND attendance_date = ?',
      studentId, type, date);
    if (!byStudent) throw e;
    return converge(byStudent);
  }
}

/**
 * Guardian recipient resolution for automatic absences (policy: NOTIFY EVERY
 * valid linked guardian). A guardian is:
 *   valid        -> row exists in guardians joined via student_guardians
 *   linked       -> telegram_chat_id set and/or phone_number set (channel)
 *   not opted out-> student_guardians.notifications_enabled <> 0
 * Falls back to students.telegram_chat_id only when there is NO usable
 * guardian channel at all (legacy single-device link); never to an
 * unrelated guardian.
 */
export async function resolveAbsentRecipients(env, student) {
  const links = await all(env.DB,
    `SELECT sg.guardian_id, sg.is_primary, sg.notifications_enabled, sg.relationship,
            g.full_name, g.phone_number, g.telegram_chat_id
       FROM student_guardians sg
       JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = ?
      ORDER BY sg.is_primary DESC, g.id ASC`, student.id);
  const recipients = [];
  for (const l of links) {
    const optedOut = l.notifications_enabled !== null && l.notifications_enabled !== undefined
      && Number(l.notifications_enabled) === 0;
    recipients.push({
      kind: 'guardian',
      guardian_id: l.guardian_id,
      label: l.full_name || `guardian-${l.guardian_id}`,
      relationship: l.relationship || null,
      primary: !!l.is_primary,
      opted_out: optedOut,
      chat_id: l.telegram_chat_id ? String(l.telegram_chat_id) : null,
      phone: l.phone_number ? String(l.phone_number).trim() : null,
    });
  }
  const usable = recipients.filter((r) => !r.opted_out && (r.chat_id || r.phone));
  const legacyChat = student?.legacy_telegram_chat_id ? String(student.legacy_telegram_chat_id) : null;
  if (usable.length === 0 && legacyChat) {
    recipients.push({
      kind: 'student_legacy',
      guardian_id: null,
      label: 'student-linked-device',
      relationship: null,
      primary: false,
      opted_out: false,
      chat_id: legacyChat,
      phone: null,
    });
  }
  return recipients;
}

/** SMS provider configuration (optional). Absent config => SMS disabled. */
export function smsProviderConfig(env = {}) {
  const provider = String(env.SMS_PROVIDER || 'generic').trim().toLowerCase();
  const url = String(env.SMS_API_URL || '').trim()
    || (provider === 'semaphore' ? 'https://api.semaphore.co/api/v4/messages' : '');
  const apiKey = String(env.SMS_API_KEY || '').trim();
  const sender = String(env.SMS_SENDER_ID || '').trim();
  const timeoutMs = Math.max(1000, Math.min(15000, parseInt(env.SMS_TIMEOUT_MS || '5000', 10) || 5000));
  const known = provider === 'semaphore' || provider === 'generic';
  const missing = [];
  if (!known) missing.push('SMS_PROVIDER');
  if (!apiKey) missing.push('SMS_API_KEY');
  if (!url) missing.push('SMS_API_URL');
  return { provider, url, apiKey, sender, timeoutMs, configured: missing.length === 0, missing };
}

/**
 * Generic Semaphore-compatible SMS POST (apikey/number/message). Times out
 * after SMS_TIMEOUT_MS. Returns { ok, status, body } — never throws.
 * NOTE: 'ok' means the PROVIDER accepted the request for delivery; it is not
 * proof the handset received the message.
 */
export async function sendSms(env, to, message) {
  const cfg = smsProviderConfig(env);
  if (!cfg.configured) return { ok: false, status: 0, error: 'sms_not_configured' };
  const body = new URLSearchParams({ apikey: cfg.apiKey, number: String(to), message: String(message) });
  if (cfg.sender) body.set('sendername', cfg.sender);
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const text = await res.text();
    if (res.ok) return { ok: true, status: res.status, body: text.slice(0, 300) };
    return { ok: false, status: res.status, error: text.slice(0, 300) };
  } catch (e) {
    return { ok: false, status: 0, error: String(e?.message || e) };
  }
}

/** Strip Telegram HTML so the message is valid plain text for SMS. */
function htmlToSmsText(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .trim();
}

/**
 * Shared renderer for attendance-absence messages (Telegram HTML + SMS text).
 * Interpolated values are HTML-escaped exactly like the scanner path.
 * `extra` carries optional placeholder overrides/additions (e.g. the configured
 * Time-Out window times for the two-stage Time-Out notifications); every value
 * is HTML-escaped before interpolation.
 */
export function renderNotificationMessage(cfg, student, type, time, reason, session, date, extra = null) {
  const fullName = [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(' ').trim();
  const today = date || manilaToday();
  const template = cfg[`telegram_${type}_message`] || TEMPLATES[type] || '';
  const extras = {};
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) extras[k] = escapeHtml(String(v ?? ''));
  }
  const data = {
    name: escapeHtml(fullName), lrn: escapeHtml(student.student_id || ''),
    grade: escapeHtml(student.grade || ''), section: escapeHtml(student.section || ''),
    time: fmtTime(time), date: fmtDateLong(today),
    school: escapeHtml(cfg.school_name || DEFAULT_SCHOOL_NAME),
    reason: escapeHtml(reason ?? ''),
    session: escapeHtml(session ? session.charAt(0).toUpperCase() + session.slice(1) : ''),
    ...extras,
  };
  const html = replacePlaceholders(template, data) || `Attendance update for ${data.name} on ${data.date}`;
  return { html, text: htmlToSmsText(html), fullName };
}

/**
 * Types the multi-guardian path is allowed to render + deliver, i.e. every
 * event kind that a template exists for. Anything else is coerced to 'absent'
 * (legacy contract) — never sends an unknown body.
 */
export const GUARDIAN_NOTIFY_TYPES = new Set(['absent', 'half_day', 'time_out_warning', 'missing_time_out', 'time_in', 'time_out', 'late', 'excused', 'manual_attendance_change']);

/**
 * Global safety switch: when absence_notifications_enabled === '0' EVERY
 * guardian notification is suppressed (fast-return false, never dispatch).
 * All notification entry points consult this gate — it lives inside
 * dispatchToGuardians so a single check covers every pathway.
 */
export async function notificationsGlobalEnabled(env, precachedCfg = null) {
  try {
    // Execution-level reuse (stabilization 2026-12-15): batch callers pass a
    // settings map they already read THIS invocation; settings are still
    // never cached across requests (settings-cache.test.mjs contract).
    const cfg = precachedCfg && typeof precachedCfg === 'object'
      ? precachedCfg
      : await (await import('./core.js')).settingsMap(env.DB);
    return String(cfg?.absence_notifications_enabled ?? '1') !== '0';
  } catch { return false; /* fail-closed: if we can't read the switch, don't send */ }
}

/**
 * Shared multi-guardian dispatch core (absence, Time-Out, Half-Day, and manual
 * attendance-change notifications all route through this one implementation —
 * identical opt-out, retry-merge, channel, and truthful-status semantics):
 *   'sent'    — every usable channel succeeded
 *   'partial' — at least one channel succeeded, at least one failed
 *   'failed'  — every usable channel failed
 *   'skipped' — no usable recipient/channel (never a silent "sent")
 * Per-guardian/per-channel outcomes are recorded in error_message as JSON.
 *
 * Safe retry: if a previous 'partial'/'failed' attempt exists for the same
 * ledger key, channels that already succeeded are NOT sent again — only the
 * missing/failed channels are re-attempted, and the merged outcome is
 * persisted. resend_count increments per re-attempt. A genuinely 'sent' row
 * short-circuits in hasNotificationBeenLogged() at the call site first.
 *
 * `ledgerType` keys the ledger row: unique per (attendance_id, notification_type).
 * Absence flows pass a stable type ('absent', 'half_day', …); manual corrections
 * pass an event-unique type so a later, legitimate re-transition re-notifies.
 */
/**
 * Atomic notification claim (critical-findings remediation Phase 2).
 *
 * The ledger row itself is the mutex: INSERT ... ON CONFLICT(student_id,
 * notification_type, attendance_date) DO NOTHING under D1's serialized
 * writes elects exactly one sender per logical event. Losers observe the
 * winner's 'sending' row (or a terminal status) and skip — no duplicate
 * Telegram/SMS sends from overlapping cron ticks or retries.
 * Retry/stale takeover uses a CAS UPDATE on the observed status, so a
 * 'failed'/'skipped'/'partial' row (or a 'sending' row abandoned by a
 * crashed sender for >10 min) can be re-claimed exactly once.
 * Residual ambiguity (documented): a crash AFTER a successful external send
 * but BEFORE the ledger converge leaves status='sending'; the stale reclaim
 * will re-send — Telegram has no idempotency key, so exactly-once delivery
 * is impossible in that window. The claim narrows the duplicate window to
 * crash-mid-send only, vs. the previous whole-dispatch race.
 */
const NOTIFY_CLAIM_STALE_MS = 10 * 60 * 1000;
async function claimNotification(env, { attendanceId, studentId, date, session, type }) {
  const ins = await env.DB.prepare(
    `INSERT INTO attendance_notification_logs
       (attendance_id, student_id, attendance_date, session, notification_type, sent_at, status, error_message, resend_count)
     VALUES (?,?,?,?,?, CURRENT_TIMESTAMP, 'sending', NULL, 0)
     ON CONFLICT(student_id, notification_type, attendance_date) DO NOTHING`
  ).bind(attendanceId ?? null, studentId, date, session, type).run();
  if (ins?.meta?.changes === 1) return { claimed: true, row: null };

  let row = attendanceId
    ? await one(env.DB,
        'SELECT id, status, resend_count, error_message, sent_at FROM attendance_notification_logs WHERE attendance_id = ? AND notification_type = ?',
        attendanceId, type)
    : null;
  if (!row) {
    row = await one(env.DB,
      'SELECT id, status, resend_count, error_message, sent_at FROM attendance_notification_logs WHERE student_id = ? AND notification_type = ? AND attendance_date = ?',
      studentId, type, date);
  }
  if (!row) return { claimed: true, row: null }; // vanished between insert-conflict and read: proceed (converge path will record)
  if (row.status === 'sent') return { claimed: false, row, reason: 'sent' };
  if (row.status === 'sending') {
    const ts = Date.parse(String(row.sent_at || '').replace(' ', 'T') + 'Z');
    if (Number.isFinite(ts) && (Date.now() - ts) < NOTIFY_CLAIM_STALE_MS) return { claimed: false, row, reason: 'in_flight' };
  }
  const upd = await env.DB.prepare(
    "UPDATE attendance_notification_logs SET status = 'sending', sent_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?"
  ).bind(row.id, row.status).run();
  if (upd?.meta?.changes === 1) return { claimed: true, row };
  return { claimed: false, row, reason: 'claim_race_lost' };
}

/** Parse a prior ledger row's per-channel successes (retry merge). */
function parsePriorChannels(prior) {
  const m = new Map();
  if (prior && prior.error_message) {
    try {
      const parsed = JSON.parse(prior.error_message);
      for (const r of parsed.results || []) {
        for (const [ch, res] of Object.entries(r.channels || {})) {
          if (res && res.ok === true) m.set(`${r.kind}:${r.guardian_id ?? 'legacy'}|${ch}`, res);
        }
      }
    } catch { /* unparseable prior detail: re-attempt everything fresh */ }
  }
  return m;
}

/**
 * Execute channel sends for resolved recipients (NO D1 writes here).
 * Shared by the sequential dispatch path and the batched finalize path so
 * send semantics exist in exactly one place. Returns per-recipient results
 * + tallies; the caller converges the ledger.
 */
async function executeChannelSends(env, { recipients, prior, html, text }) {
  const sms = smsProviderConfig(env);
  const priorChannels = parsePriorChannels(prior);
  const results = [];
  let usable = 0;
  let okChannels = 0;
  let failedChannels = 0;
  for (const r of recipients) {
    const entry = { guardian_id: r.guardian_id ?? null, label: r.label, kind: r.kind, channels: {} };
    if (r.opted_out) {
      entry.channels.skipped = { status: 'disabled_by_guardian' };
      entry.status = 'skipped';
      results.push(entry);
      continue;
    }
    let attempted = 0;
    let ok = 0;
    if (r.chat_id) {
      const key = `${r.kind}:${r.guardian_id ?? 'legacy'}|telegram`;
      const priorOk = priorChannels.get(key);
      if (priorOk) {
        attempted++;
        usable++;
        ok++;
        entry.channels.telegram = { ...priorOk, note: 'already_sent_previous_attempt' };
      } else {
        attempted++;
        usable++;
        const resp = await telegramApi(env, 'sendMessage', {
          chat_id: String(r.chat_id), text: html, parse_mode: 'HTML', disable_web_page_preview: true,
        });
        const good = !!(resp && resp.ok);
        entry.channels.telegram = { ok: good, ...(good ? { message_id: resp.result?.message_id ?? null } : { error: String(resp?.description || resp?.error || 'telegram_error').slice(0, 180) }) };
        if (good) ok++;
      }
    } else {
      entry.channels.telegram = { ok: false, skipped: 'no_chat_id' };
    }
    if (r.phone) {
      const key = `${r.kind}:${r.guardian_id ?? 'legacy'}|sms`;
      const priorOk = priorChannels.get(key);
      if (priorOk) {
        attempted++;
        usable++;
        ok++;
        entry.channels.sms = { ...priorOk, note: 'already_sent_previous_attempt' };
      } else if (sms.configured) {
        attempted++;
        usable++;
        const resp = await sendSms(env, r.phone, text);
        entry.channels.sms = { ok: !!resp?.ok, status: resp?.status ?? 0, ...(resp?.ok ? { accepted: true, note: 'provider_accepted_not_handset_delivery' } : { error: String(resp?.error || 'sms_error').slice(0, 180) }) };
        if (resp?.ok) ok++;
      } else {
        entry.channels.sms = { ok: false, skipped: 'sms_not_configured', missing: sms.missing };
      }
    } else {
      entry.channels.sms = { ok: false, skipped: 'no_phone_number' };
    }
    if (attempted === 0) {
      entry.status = 'skipped';
    } else {
      failedChannels += attempted - ok;
      okChannels += ok;
      entry.status = ok === attempted ? 'sent' : (ok === 0 ? 'failed' : 'partial');
    }
    results.push(entry);
  }
  return { results, usable, okChannels, failedChannels, sms };
}

/** Merge a send execution into the ledger outcome {status, err, nextResend}. */
function buildDispatchOutcome({ recipients, exec, prior, detailType, fullName, date, session, extraDetail = {} }) {
  const { results, usable, okChannels, failedChannels, sms } = exec;
  let status;
  if (recipients.length === 0) status = 'skipped';
  else if (usable === 0) status = 'skipped';
  else if (okChannels === 0) status = 'failed';
  else if (failedChannels === 0) status = 'sent';
  else status = 'partial';
  const detail = {
    type: detailType, student: fullName, date, session,
    ...extraDetail,
    sms_provider: { provider: sms.provider, configured: sms.configured, ...(sms.configured ? {} : { missing: sms.missing }) },
    results: results.map((r) => ({ guardian_id: r.guardian_id, label: r.label, kind: r.kind, status: r.status, channels: r.channels })),
    summary: { recipients: recipients.length, usable, ok: okChannels, failed: failedChannels },
  };
  const keepDetail = status !== 'sent' || !!prior || results.some((r) => r.status !== 'sent');
  const err = keepDetail ? JSON.stringify(detail).slice(0, 1900) : null;
  const nextResend = prior ? ((Number(prior.resend_count) || 0) + 1) : 0;
  return { status, err, nextResend };
}

/**
 * True when at least one guardian channel can actually be attempted.
 * A phone number without a configured SMS provider is NOT a usable channel:
 * counting it used to claim the ledger row, attempt nothing, and retry forever.
 */
export function hasUsableRecipient(recipients, smsConfigured = false) {
  return (recipients || []).some((r) => r && !r.opted_out && (r.chat_id || (r.phone && smsConfigured)));
}

/** Detail JSON for a no-usable-recipient skip (shared by single + batch). */function unusableDetail({ type, fullName, date, session, recipients, sms, extraDetail = {} }) {
  return JSON.stringify({
    type, student: fullName, date, session, ...extraDetail,
    reason: 'no_usable_recipient',
    sms_provider: { provider: sms.provider, configured: sms.configured, ...(sms.configured ? {} : { missing: sms.missing }) },
    results: recipients.map((r) => ({
      guardian_id: r.guardian_id ?? null, label: r.label, kind: r.kind, status: 'skipped',
      channels: r.opted_out
        // Same wording the send path records for an explicit per-link opt-out.
        ? { skipped: { status: 'disabled_by_guardian' } }
        : {
          telegram: r.chat_id ? { ok: false, skipped: 'not_attempted' } : { ok: false, skipped: 'no_chat_id' },
          sms: r.phone ? { ok: false, skipped: sms.configured ? 'not_attempted' : 'sms_not_configured' } : { ok: false, skipped: 'no_phone_number' },
        },
    })),
    summary: { recipients: recipients.length, usable: 0, ok: 0, failed: 0 },
  }).slice(0, 1900);
}

/**
 * Record an auditable 'skipped' row ONCE when there is no usable recipient.
 *
 * Why this exists: the claim/CAS path used to re-claim the same skipped row on
 * every cron tick. Production rows reached resend_count 48-58 for a single
 * absence, i.e. hundreds of pointless D1 writes per student per day, which
 * contributed to D1 write-quota exhaustion. With no usable channel there is
 * nothing to retry, so the row is written once and left alone. As soon as a
 * guardian links a channel the next tick resolves a usable recipient and the
 * claim path reclaims the non-'sent' row and delivers.
 */
async function recordUnusableOnce(env, { attendanceId, studentId, date, session, type, detailType = type, fullName, recipients, sms, extraDetail = {} }) {
  try {
    const existing = await one(env.DB,
      `SELECT id, status FROM attendance_notification_logs
        WHERE student_id = ? AND notification_type = ? AND attendance_date = ?`,
      studentId, type, date);
    if (existing) return; // never re-stamp; never downgrade a 'sent' row
    const detail = unusableDetail({ type: detailType, fullName, date, session, recipients, sms, extraDetail });
    await run(env.DB,
      `INSERT INTO attendance_notification_logs
         (attendance_id, student_id, attendance_date, session, notification_type, sent_at, status, error_message, resend_count)
       VALUES (?,?,?,?,?, CURRENT_TIMESTAMP, 'skipped', ?, 0)
       ON CONFLICT DO NOTHING`,
      attendanceId ?? null, studentId, date, session, type, detail);
  } catch (e) {
    console.error('[notify] could not record unusable-recipient skip:', e?.message || e);
  }
}

async function dispatchToGuardians(env, { attendanceId, student, date, session, ledgerType, detailType, html, text, fullName, extraDetail = {}, cfg = null }) {
  // UNIVERSAL GLOBAL GATE: one check blocks every notification pathway.
  // While absence_notifications_enabled === '0' the function returns skipped
  // WITHOUT resolving recipients or sending anything — callers therefore
  // cannot accidentally dispatch while notifications are off.
  if (!(await notificationsGlobalEnabled(env, cfg))) return 'skipped';

  const msgType = ledgerType;
  // Resolve BEFORE claiming. When nothing is deliverable there is nothing to
  // retry, so the ledger is written once instead of being re-claimed forever.
  const recipients = await resolveAbsentRecipients(env, student);
  const sms = smsProviderConfig(env);
  if (!hasUsableRecipient(recipients, sms.configured)) {
    await recordUnusableOnce(env, { attendanceId, studentId: student.id, date, session, type: ledgerType, detailType, fullName, recipients, sms, extraDetail });
    return 'skipped';
  }

  // Atomic claim BEFORE any channel send (Phase 2): exactly one concurrent
  // execution dispatches; losers return 'skipped' (another tick owns the
  // send — counting it 'already' would misreport in finalize tallies).
  let claim;
  try {
    claim = await claimNotification(env, { attendanceId, studentId: student.id, date, session, type: msgType });
  } catch (e) {
    // Claim store unavailable: fail closed (do not send unclaimed — a later
    // tick retries; a duplicate send is worse than a delayed one).
    console.error('[notify] claim failed (not sending):', e?.message || e);
    return 'skipped';
  }
  if (!claim.claimed) return 'skipped';

  // Retry merge: `prior` is the pre-claim row (retry case) whose recorded
  // per-channel successes must never be re-sent. Fresh claims have no prior.
  const prior = claim.row || null;
  const exec = await executeChannelSends(env, { recipients, prior, html, text });
  const outcome = buildDispatchOutcome({ recipients, exec, prior, detailType, fullName, date, session, extraDetail });
  await logNotification(env, attendanceId, student.id, date, session, msgType, outcome.status, outcome.err, outcome.nextResend);
  return outcome.status;
}

/**
 * Batched notification primitives (final functional validation, Task 1-2).
 *
 * Cloudflare D1 Free allows 50 queries per Worker invocation; `db.batch()`
 * counts as ONE query and runs all statements in ONE SQLite transaction
 * (all-or-nothing; per-statement meta in order — developers.cloudflare.com
 * D1 Worker API + Limits, fetched 2026-12-15). The finalize path uses:
 *   batchClaimNotifications  — 1 batch (chunked at 500 stmts) for all claims
 *   resolveRecipientsBatch   — 1 batch for all recipient lookups
 *   convergeLedgerBatch      — 1 batch per flush chunk (250)
 * …so a 5,000-student finalize costs ~30-40 D1 queries total instead of
 * ~5/student (~25,000). Claim atomicity is unchanged: each INSERT keeps its
 * ON CONFLICT(student_id, notification_type, attendance_date) DO NOTHING
 * and winners are read from per-statement `meta.changes`, exactly like the
 * sequential claimNotification. Batch atomicity additionally means a failed
 * claim batch claims nothing (safe retry next tick).
 */
const BATCH_CHUNK = 1000;
async function batchStatements(env, stmts) {
  const out = [];
  for (let i = 0; i < stmts.length; i += BATCH_CHUNK) {
    const part = await env.DB.batch(stmts.slice(i, i + BATCH_CHUNK));
    out.push(...part);
  }
  return out;
}

/**
 * Batch-claim ledger rows for many students.
 * items: [{attendanceId, studentId, date, session, type}]
 * Returns Map key `${studentId}|${type}|${date}` -> {claimed, rowId, prior}
 * prior is the pre-existing row for retry claims (null for fresh inserts).
 */
export async function batchClaimNotifications(env, items) {
  const keyOf = (it) => `${it.studentId}|${it.type}|${it.date}`;
  const result = new Map();
  if (!items.length) return result;
  const stmts = items.map((it) => env.DB.prepare(
    `INSERT INTO attendance_notification_logs
       (attendance_id, student_id, attendance_date, session, notification_type, sent_at, status, error_message, resend_count)
     VALUES (?,?,?,?,?, CURRENT_TIMESTAMP, 'sending', NULL, 0)
     ON CONFLICT(student_id, notification_type, attendance_date) DO NOTHING
     RETURNING id`
  ).bind(it.attendanceId ?? null, it.studentId, it.date, it.session, it.type));
  const insResults = await batchStatements(env, stmts);
  const losers = [];
  items.forEach((it, idx) => {
    const r = insResults[idx];
    if (r?.meta?.changes === 1) {
      const newId = Array.isArray(r.results) && r.results[0]?.id != null ? r.results[0].id : null;
      result.set(keyOf(it), { claimed: true, rowId: newId, prior: null });
    } else {
      losers.push(it);
    }
  });
  if (!losers.length) return result;
  // Read existing rows for losers in one batch, classify, CAS-reclaim losers.
  const readStmts = losers.map((it) => env.DB.prepare(
    'SELECT id, status, resend_count, error_message, sent_at FROM attendance_notification_logs WHERE student_id = ? AND notification_type = ? AND attendance_date = ?'
  ).bind(it.studentId, it.type, it.date));
  const readResults = await batchStatements(env, readStmts);
  const reclaim = [];
  losers.forEach((it, idx) => {
    const row = readResults[idx]?.results?.[0] || null;
    const key = keyOf(it);
    if (!row) { result.set(key, { claimed: true, rowId: null, prior: null }); return; }
    if (row.status === 'sent') { result.set(key, { claimed: false, rowId: row.id, prior: row, reason: 'sent' }); return; }
    if (row.status === 'sending') {
      const ts = Date.parse(String(row.sent_at || '').replace(' ', 'T') + 'Z');
      if (Number.isFinite(ts) && (Date.now() - ts) < NOTIFY_CLAIM_STALE_MS) {
        result.set(key, { claimed: false, rowId: row.id, prior: row, reason: 'in_flight' });
        return;
      }
    }
    reclaim.push({ it, row, key });
  });
  if (reclaim.length) {
    const casStmts = reclaim.map(({ it, row }) => env.DB.prepare(
      "UPDATE attendance_notification_logs SET status = 'sending', sent_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?"
    ).bind(row.id, row.status));
    const casResults = await batchStatements(env, casStmts);
    reclaim.forEach(({ row, key }, idx) => {
      if (casResults[idx]?.meta?.changes === 1) result.set(key, { claimed: true, rowId: row.id, prior: row });
      else result.set(key, { claimed: false, rowId: row.id, prior: row, reason: 'claim_race_lost' });
    });
  }
  return result;
}

/**
 * Batch recipient resolution for many students (mirrors
 * resolveAbsentRecipients semantics exactly: link order is_primary DESC,
 * guardian id ASC; opt-out mapping; legacy student-chat fallback only when
 * no usable guardian channel exists). Students need .id and
 * .legacy_telegram_chat_id (aliased in their SELECT).
 */
export async function resolveRecipientsBatch(env, students) {
  const map = new Map(students.map((s) => [s.id, []]));
  if (!students.length) return map;
  const stmts = [];
  for (let i = 0; i < students.length; i += 90) {
    const slice = students.slice(i, i + 90);
    const ph = slice.map(() => '?').join(',');
    stmts.push(env.DB.prepare(
      `SELECT sg.student_id, sg.guardian_id, sg.is_primary, sg.notifications_enabled, sg.relationship,
              g.full_name, g.phone_number, g.telegram_chat_id
         FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id
        WHERE sg.student_id IN (${ph})
        ORDER BY sg.student_id, sg.is_primary DESC, g.id ASC`
    ).bind(...slice.map((s) => s.id)));
  }
  const results = await batchStatements(env, stmts);
  for (const r of results) {
    for (const l of r?.results || []) {
      if (!map.has(l.student_id)) map.set(l.student_id, []);
      const optedOut = l.notifications_enabled !== null && l.notifications_enabled !== undefined
        && Number(l.notifications_enabled) === 0;
      map.get(l.student_id).push({
        kind: 'guardian',
        guardian_id: l.guardian_id,
        label: l.full_name || `guardian-${l.guardian_id}`,
        relationship: l.relationship || null,
        primary: !!l.is_primary,
        opted_out: optedOut,
        chat_id: l.telegram_chat_id ? String(l.telegram_chat_id) : null,
        phone: l.phone_number ? String(l.phone_number).trim() : null,
      });
    }
  }
  for (const s of students) {
    const recipients = map.get(s.id) || [];
    const usable = recipients.filter((r) => !r.opted_out && (r.chat_id || r.phone));
    const legacyChat = s?.legacy_telegram_chat_id ? String(s.legacy_telegram_chat_id) : null;
    if (usable.length === 0 && legacyChat) {
      recipients.push({
        kind: 'student_legacy', guardian_id: null, label: 'student-linked-device',
        relationship: null, primary: false, opted_out: false, chat_id: legacyChat, phone: null,
      });
    }
    map.set(s.id, recipients);
  }
  return map;
}

/** Batch ledger converge: UPDATE rows by id (mirrors logNotification.converge). */
export async function convergeLedgerBatch(env, updates) {
  if (!updates.length) return;
  const stmts = updates.map((u) => env.DB.prepare(
    'UPDATE attendance_notification_logs SET status = ?, error_message = ?, resend_count = ?, sent_at = CURRENT_TIMESTAMP WHERE id = ?'
  ).bind(u.status, u.error ?? null, u.resendCount ?? 0, u.id));
  await batchStatements(env, stmts);
}

/**
 * Batch variant of recordUnusableOnce: read existing ledger rows in chunks
 * (one query per 90 students), then insert only the missing skip rows in ONE
 * batch with ON CONFLICT DO NOTHING. Nothing is ever re-stamped.
 */
async function recordUnusableBatchOnce(env, items, recipientsByStudent, sms, { date, type, extraDetail = {} }) {
  if (!items.length) return;
  const existing = new Set();
  for (let i = 0; i < items.length; i += 90) {
    const chunk = items.slice(i, i + 90);
    const rows = await all(env.DB,
      `SELECT student_id FROM attendance_notification_logs
        WHERE attendance_date = ? AND notification_type = ? AND student_id IN (${chunk.map(() => '?').join(',')})`,
      date, type, ...chunk.map((it) => it.student.id));
    for (const r of rows) existing.add(r.student_id);
  }
  const stmts = [];
  for (const it of items) {
    if (existing.has(it.student.id)) continue;
    const recipients = recipientsByStudent.get(it.student.id) || [];
    const fullName = [it.student.first_name, it.student.middle_name, it.student.last_name].filter(Boolean).join(' ').trim();
    const detail = unusableDetail({ type, fullName, date, session: it.session, recipients, sms, extraDetail });
    stmts.push(env.DB.prepare(
      `INSERT INTO attendance_notification_logs
         (attendance_id, student_id, attendance_date, session, notification_type, sent_at, status, error_message, resend_count)
       VALUES (?,?,?,?,?, CURRENT_TIMESTAMP, 'skipped', ?, 0)
       ON CONFLICT DO NOTHING`
    ).bind(it.attendanceId ?? null, it.student.id, date, it.session, type, detail));
  }
  if (stmts.length) {
    try { await batchStatements(env, stmts); }
    catch (e) { console.error('[notify-batch] could not record unusable-recipient skips:', e?.message || e); }
  }
}

/**
 * Batched guardian notification for a list of finalized-absence/half-day
 * targets: ONE recipients batch, ONE claim batch for deliverable targets,
 * channel sends (fetch only), ledger converges flushed every 250 students (one
 * batch query each). Returns outcomes aligned with `items' ('sent'|'partial'|
 * 'failed'|'skipped'); unclaimed items report 'skipped' (another execution owns
 * the send, or it was already sent).
 *
 * Targets with no usable recipient are recorded ONCE and not re-claimed every
 * tick (see recordUnusableOnce): production resend_count reached 48-58 for a
 * single absence, needlessly consuming D1 writes.
 *
 * items: [{attendanceId, student, session, time, type}]
 */
export async function batchNotifyGuardianStatus(env, items, { date, type, reason = null, extra = null, fullCfg, extraDetail = null }) {
  const outcomes = new Array(items.length).fill('skipped');
  if (!items.length) return outcomes;
  if (!(await notificationsGlobalEnabled(env, fullCfg))) return outcomes;
  const msgType = GUARDIAN_NOTIFY_TYPES.has(type) ? type : 'absent';
  const sms = smsProviderConfig(env);
  const recipientsByStudent = await resolveRecipientsBatch(env, items.map((it) => it.student));
  const usableIdx = [];
  const unusableItems = [];
  items.forEach((it, idx) => {
    const rec = recipientsByStudent.get(it.student.id) || [];
    if (hasUsableRecipient(rec, sms.configured)) usableIdx.push(idx); else unusableItems.push(it);
  });
  if (unusableItems.length) {
    await recordUnusableBatchOnce(env, unusableItems, recipientsByStudent, sms, {
      date, type: msgType, extraDetail: extraDetail ?? extra ?? {},
    });
  }
  if (!usableIdx.length) return outcomes;
  const claims = await batchClaimNotifications(env, usableIdx.map((i) => ({
    attendanceId: items[i].attendanceId ?? null, studentId: items[i].student.id, date,
    session: items[i].session, type: msgType,
  })));
  const claimedIdx = [];
  usableIdx.forEach((idx) => {
    const c = claims.get(`${items[idx].student.id}|${msgType}|${date}`);
    if (c?.claimed) claimedIdx.push(idx);
  });
  if (!claimedIdx.length) return outcomes;
  let pending = [];
  const flush = async () => {
    if (!pending.length) return;
    await convergeLedgerBatch(env, pending);
    pending = [];
  };
  for (const idx of claimedIdx) {
    const it = items[idx];
    const claim = claims.get(`${it.student.id}|${msgType}|${date}`);
    try {
      const { html, text, fullName } = renderNotificationMessage(fullCfg, it.student, msgType, it.time || '--:--', reason, it.session, date, extra);
      const recipients = recipientsByStudent.get(it.student.id) || [];
      const exec = await executeChannelSends(env, { recipients, prior: claim.prior, html, text });
      const outcome = buildDispatchOutcome({ recipients, exec, prior: claim.prior, detailType: msgType, fullName, date, session: it.session, extraDetail: extraDetail ?? extra ?? {} });
      outcomes[idx] = outcome.status;
      if (claim.rowId != null) {
        pending.push({ id: claim.rowId, status: outcome.status, error: outcome.err, resendCount: outcome.nextResend });
        if (pending.length >= 500) await flush();
      }
    } catch (e) {
      outcomes[idx] = 'failed';
      console.error('[notify-batch] item failed:', e?.message || e);
      if (claim.rowId != null) {
        pending.push({ id: claim.rowId, status: 'failed', error: JSON.stringify({ reason: 'notification_exception', error: String((e && e.message) || e).slice(0, 300) }), resendCount: claim.prior ? (Number(claim.prior.resend_count) || 0) + 1 : 0 });
        if (pending.length >= 500) await flush();
      }
    }
  }
  await flush();
  return outcomes;
}

/**
 * notifyGuardianStatus (public, absence automation contract preserved):
 * stable ledger type per automatic notification kind.
 */
export async function notifyGuardianStatus(env, attendanceId, student, date, session, time, type, reason, extra = null, precachedCfg = null) {
  const msgType = GUARDIAN_NOTIFY_TYPES.has(type) ? type : 'absent';
  // Batch callers pass a full settings map read once per execution
  // (stabilization 2026-12-15); single-shot callers read fresh as before.
  const cfg = precachedCfg && typeof precachedCfg === 'object' ? precachedCfg : await settingsMap(env.DB);
  const { html, text, fullName } = renderNotificationMessage(cfg, student, msgType, time || '--:--', reason, session, date, extra);
  return dispatchToGuardians(env, { attendanceId, student, date, session, ledgerType: msgType, detailType: msgType, html, text, fullName, extraDetail: extra || {}, cfg });
}

/**
 * Ledger identity for one manual attendance transition. Exported so the
 * "a later legitimate re-transition notifies again, an exact retry does not"
 * contract is directly testable.
 */
export function manualTransitionLedgerType(session, previousStatus, newStatus, eventId) {
  const evt = (String(eventId || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'evt').slice(0, 8);
  const prevLabel = previousStatus === null || previousStatus === undefined ? 'No Record' : String(previousStatus);
  const newLabel = String(newStatus ?? '');
  return { evt, prevLabel, newLabel, ledgerType: `manual:${session}:${prevLabel}->${newLabel}:${evt}` };
}

/**
 * Manual attendance-change notification (teacher/Administrator correction path).
 *
 * Ledger type: `manual:<session>:<Previous>-><New>:<eventId8>` — unique per
 * successful transition. Semantics (opt-out, multi-guardian, channel retry,
 * truthful sent/partial/failed/skipped) are identical to the absence path
 * via dispatchToGuardians(); the ONLY difference is the event-unique ledger key,
 * so a later, legitimate re-transition on the same attendance record is a new
 * event and notifies again, while an exact retry of the same HTTP request
 * never reaches this function at all (no status change → no dispatch).
 *
 * Caller contract: invoke ONLY after a persisted status change (CAS write won),
 * and only when absence_notifications_enabled !== '0'.
 *
 * `transition`: { previousStatus, newStatus, eventId, actorId }.
 * Returns 'sent' | 'partial' | 'failed' | 'skipped'.
 */
export async function notifyManualAttendanceChange(env, attendanceId, student, date, session, time, transition) {
  const t = transition || {};
  const { evt, prevLabel, newLabel, ledgerType } = manualTransitionLedgerType(
    session, t.previousStatus, t.newStatus, t.eventId);
  const cfg = await settingsMap(env.DB);
  const reason = `${prevLabel} -> ${newLabel}`;
  const { html, text, fullName } = renderNotificationMessage(cfg, student, 'manual_attendance_change', time || '--:--', reason, session, date, {
    previous_status: prevLabel, new_status: newLabel, event_id: evt,
  });
  // Ledger keys stay unique per transition; SQLite (D1) stores the string as
  // given. 30-char VARCHAR limits in the legacy MySQL reference schema are NOT
  // enforced by SQLite/D1; if a MySQL migration is ever scheduled, notification_type
  // must be widened first (documented in the Phase-8 audit report).
  return dispatchToGuardians(env, {
    attendanceId, student, date, session,
    ledgerType, detailType: 'manual_attendance_change',
    html, text, fullName,
    extraDetail: { event_id: evt, previous_status: prevLabel, new_status: newLabel, actor_id: t.actorId ?? null },
  });
}

/**
 * Batched variant of notifyManualAttendanceChange for class-wide bulk edits.
 *
 * The sequential variant costs ~5 D1 queries per changed row, so marking a
 * whole class easily exceeds the D1 free-tier 50-queries/invocation cap and
 * the tail of the class is silently never dispatched. This version keeps the
 * exact same semantics (event-unique ledger key, every linked guardian,
 * opt-outs, truthful outcome, retry merge) while batching the D1 work:
 *   1 settings read, 1 claim batch, 1 recipient batch, N Telegram sends,
 *   1 converge batch.
 *
 * items: [{ attendanceId, student, session, time, previousStatus, newStatus,
 *           eventId, actorId }]
 * Returns outcomes aligned with items: 'sent'|'partial'|'failed'|'skipped'.
 */
export async function batchNotifyManualTransitions(env, items, { date } = {}) {
  const outcomes = new Array(items.length).fill('skipped');
  if (!items.length) return outcomes;
  const cfg = await settingsMap(env.DB);
  if (String(cfg.absence_notifications_enabled ?? '1') === '0') return outcomes;

  const prepared = items.map((it) => {
    const { evt, prevLabel, newLabel, ledgerType } = manualTransitionLedgerType(
      it.session, it.previousStatus, it.newStatus, it.eventId);
    const { html, text, fullName } = renderNotificationMessage(
      cfg, it.student, 'manual_attendance_change', it.time || '--:--',
      `${prevLabel} -> ${newLabel}`, it.session, date, {
        previous_status: prevLabel, new_status: newLabel, event_id: evt,
      });
    return {
      ...it, ledgerType, html, text, fullName,
      extraDetail: { event_id: evt, previous_status: prevLabel, new_status: newLabel, actor_id: it.actorId ?? null },
    };
  });

  const claims = await batchClaimNotifications(env, prepared.map((p) => ({
    attendanceId: p.attendanceId ?? null, studentId: p.student.id, date, session: p.session, type: p.ledgerType,
  })));
  const claimed = [];
  prepared.forEach((p, idx) => {
    const claim = claims.get(`${p.student.id}|${p.ledgerType}|${date}`);
    if (claim?.claimed) claimed.push({ p, idx, claim });
  });
  if (!claimed.length) return outcomes;

  const recipientsByStudent = await resolveRecipientsBatch(env, claimed.map((x) => x.p.student));
  const converges = [];
  for (const { p, idx, claim } of claimed) {
    try {
      const recipients = recipientsByStudent.get(p.student.id) || [];
      const exec = await executeChannelSends(env, { recipients, prior: claim.prior, html: p.html, text: p.text });
      const outcome = buildDispatchOutcome({
        recipients, exec, prior: claim.prior, detailType: 'manual_attendance_change',
        fullName: p.fullName, date, session: p.session, extraDetail: p.extraDetail,
      });
      outcomes[idx] = outcome.status;
      if (claim.rowId != null) converges.push({ id: claim.rowId, status: outcome.status, error: outcome.err, resendCount: outcome.nextResend });
    } catch (e) {
      outcomes[idx] = 'failed';
      console.error('[notify-batch-manual] item failed:', e?.message || e);
      if (claim.rowId != null) converges.push({
        id: claim.rowId, status: 'failed',
        error: JSON.stringify({ reason: 'notification_exception', error: String((e && e.message) || e).slice(0, 300) }),
        resendCount: claim.prior ? (Number(claim.prior.resend_count) || 0) + 1 : 0,
      });
    }
  }
  await convergeLedgerBatch(env, converges);
  return outcomes;
}

/**
 * Multi-guardian variant of notifyOnce(): short-circuit on a previously
 * recorded 'sent', otherwise resolve + send to every linked guardian
 * (preferences respected) and return the merged outcome:
 *   'already' | 'sent' | 'partial' | 'failed' | 'skipped'
 */
export async function notifyGuardianOnce(env, attendanceId, student, date, session, time, type, extra = null, precachedCfg = null) {
  if (await hasNotificationBeenLogged(env, attendanceId, type)) return 'already';
  return notifyGuardianStatus(env, attendanceId, student, date, session, time, type, null, extra, precachedCfg);
}

/** Backward-compatible alias used by the absence automation. */
export const notifyAbsentGuardians = (env, attendanceId, student, date, session, time, reason, precachedCfg = null) =>
  notifyGuardianStatus(env, attendanceId, student, date, session, time, 'absent', reason, null, precachedCfg);

/**
 * Dispatch a notification for an attendance row if not already recorded as
 * 'sent'. Returns 'sent' | 'failed' | 'partial' | 'skipped' | 'already'.
 * Routes through dispatchToGuardians so the global switch + guardian opt-outs
 * are respected. The ledger type is the raw notification type; for event-unique
 * types callers should pre-check hasNotificationBeenLogged() themselves.
 */
export async function notifyOnce(env, attendanceId, studentId, date, session, type, time, reason) {
  if (await hasNotificationBeenLogged(env, attendanceId, type)) return 'already';
  const student = await one(env.DB,
    `SELECT id, student_id, first_name, middle_name, last_name, grade, section,
            telegram_chat_id AS legacy_telegram_chat_id FROM students WHERE id = ?`, studentId);
  if (!student) return 'failed';
  const msgType = GUARDIAN_NOTIFY_TYPES.has(type) ? type : 'absent';
  const cfg = await settingsMap(env.DB);
  const evt = String(Date.now()).replace(/\D/g, '').slice(-8);
  const { html, text, fullName } = renderNotificationMessage(cfg, student, msgType, time || '--:--', reason, session, date, {
    event_id: evt,
  });
  return dispatchToGuardians(env, {
    attendanceId, student, date, session,
    ledgerType: msgType, detailType: msgType,
    html, text, fullName,
    extraDetail: { event_id: evt, actor_id: null },
  });
}

/**
 * Unified dispatcher for scanner-initiated events (time_in / late / time_out /
 * missing_time_out / time_out_warning). Every scan event flows through
 * notifyGuardianStatus → dispatchToGuardians, which means the global
 * notification switch, guardian preferences, opt-outs, multi-guardian fan-out,
 * truthful ledger, and event id metadata all apply automatically.
 *
 * `transition` (optional): { previousStatus, newStatus, eventId, actorId }.
 * Callers SHOULD supply it; a sensible derived default is used otherwise.
 * Returns the dispatch outcome ('sent' | 'partial' | 'failed' | 'skipped' | 'already').
 */
export async function notifyScan(env, attendanceId, studentId, date, session, type, time, transition = {}) {
  const t = transition || {};
  const student = await one(env.DB,
    `SELECT id, student_id, first_name, middle_name, last_name, grade, section,
            telegram_chat_id AS legacy_telegram_chat_id FROM students WHERE id = ?`, studentId);
  if (!student) return 'failed';
  const msgType = GUARDIAN_NOTIFY_TYPES.has(type) ? type : 'absent';
  const prevLabel = t.previousStatus === null || t.previousStatus === undefined ? 'No Record' : String(t.previousStatus);
  const newLabel = t.newStatus ?? (type === 'time_in' ? 'Present' : type === 'late' ? 'Late' : type);
  const evt = (String(t.eventId || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'scan').slice(0, 8);
  const cfg = await settingsMap(env.DB);
  const reason = t.reason ?? (type === 'missing_time_out' ? 'Missing Time Out' : `${prevLabel} -> ${newLabel}`);
  const extra = { previous_status: prevLabel, new_status: newLabel, event_id: evt };
  // Time-Out notices carry window values; forward them only when the caller
  // supplied them so other templates are never blanked.
  if (t.timeoutStart !== undefined) extra.timeout_start = t.timeoutStart;
  if (t.timeoutWarning !== undefined) extra.timeout_warning = t.timeoutWarning;
  if (t.timeoutEnd !== undefined) extra.timeout_end = t.timeoutEnd;
  const { html, text, fullName } = renderNotificationMessage(cfg, student, msgType, time || '--:--', reason, session, date, extra);
  return dispatchToGuardians(env, {
    attendanceId, student, date, session,
    ledgerType: msgType, detailType: msgType,
    html, text, fullName,
    extraDetail: { event_id: evt, previous_status: prevLabel, new_status: newLabel, actor_id: t.actorId ?? null },
  });
}
