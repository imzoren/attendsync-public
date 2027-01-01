/**
 * Integrations: Telegram, messaging, files, address, and the automation cron.
 * Ported from telegram_api.php, telegram_webhook.php, messaging_api.php,
 * serve_photo.php, address_api.php and attendance_auto_check.php/
 * attendance_cron_standalone.php (canonical job source).
 *
 * TIMEZONE CONVENTION (documented, enforced):
 *   - DB timestamp columns (created_at/updated_at defaults) are UTC
 *     (SQLite CURRENT_TIMESTAMP is UTC).
 *   - All user-facing dates/times are Asia/Manila (UTC+8, no DST).
 *   - Imported production timestamps MUST be converted Manila -> UTC.
 */
import {
  all, one, run, ok, fail, json, requireAdmin, requireRole, settingsMap,
  manilaNow, manilaToday, addDays, isValidDate, hhmmToMinutes, writeAudit, timingSafeEqual,
  invalidateSettingsCache, cronGateRead,
} from '../core.js';
import { providerMeterPeek } from '../core.js';
import { bumpAttendanceVersion, absenceMarkerKey } from '../cache.js';
import { readJson } from './academic.js';
import { persistIncomingTelegramMessage, messagesSend as _messagesSend, messagesThread as _messagesThread } from './messages.js';
import { sessionWindows, makeCalCache, finalizeState, calendarAuthorization, mergedDailyStatusMap } from '../attendance.js';
import { calendarVerification, calendarSummary } from '../calendar-control.js';
import { putFile, getFile, deleteFile, validateUpload, safeKey } from '../storage.js';
import { telegramApi, telegramApiMultipart, telegramDownloadFile, hhmmMinutes, notifyOnce, notifyGuardianOnce, notifyGuardianStatus, batchNotifyGuardianStatus, logNotification, fmtTime, fmtDateLong } from '../notify.js';
import { TEMPLATES, replacePlaceholders, DEFAULT_SCHOOL_NAME, escapeHtml } from '../templates.js';
import addressData from '../data/address.js';
import { recordUsage, readUsage } from '../metrics.js';

// =====================================================================
// Telegram â€” pure parsing (ported from worker-bridge-routes.js fragment)
// =====================================================================
export function toPendingEvent(update) {
  const m = update && update.message;
  if (!m || typeof m !== 'object') return null;
  const chat = m.chat || {};
  if (chat.type !== 'private') return null;
  const chatId = chat.id;
  if (typeof chatId !== 'number' || !Number.isFinite(chatId)) return null;
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  if (!text.toLowerCase().startsWith('/start')) return null;
  const token = (text.split(/\s+/, 2)[1] || '').trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  return {
    chat_id: String(chatId), token,
    first_name: typeof chat.first_name === 'string' ? chat.first_name.slice(0, 64) : 'User',
    username: typeof chat.username === 'string' ? chat.username.slice(0, 64) : '',
    created_at: Math.floor(Date.now() / 1000),
    id: 'u' + String(update.update_id || 0) + '-' + String(chatId),
  };
}

/**
 * A successful /start is an explicit opt-in to guardian notifications: turn the
 * guardian's student links ON. Imported links are created disabled, and no
 * other UI exists to re-enable them, so without this repair a guardian can
 * complete the QR flow and still receive nothing forever.
 *
 * Idempotent; scoped to one guardian; never touches another guardian's links.
 * Failure is logged but never fails the link itself (the next /start retries).
 */
async function enableGuardianNotifications(env, guardianId) {
  try {
    await run(env.DB,
      `UPDATE student_guardians
          SET notifications_enabled = 1, updated_at = CURRENT_TIMESTAMP
        WHERE guardian_id = ? AND COALESCE(notifications_enabled, 1) <> 1`, guardianId);
  } catch (e) {
    console.error('[linkGuardian] notification preference repair failed:', e?.message || e);
  }
}

/**
 * Link a guardian (and every student linked to them) to a Telegram chat.
 *
 * Rules enforced here:
 *  - same guardian + same chat  -> idempotent; the ORIGINAL linked_at is kept.
 *    Status comparison is case-insensitive because the legacy PHP writer stored
 *    'linked' while the Worker stores 'Linked' - a case mismatch used to fall
 *    through and re-stamp linked_at on every /start.
 *  - a chat already owned by ANOTHER guardian is never reassigned. guardians
 *    .telegram_chat_id is UNIQUE, so without this guard the UPDATE raised an
 *    unhandled constraint error, the webhook 500'd, and the KV idempotency
 *    claim then swallowed Telegram's retry — the link was silently lost.
 *  - a guardian re-linking from a NEW chat releases their previous chat, so an
 *    abandoned chat id never stays locked forever.
 *  - students are mirrored from the student_guardians relation (not from a
 *    token string match), so every linked student gets the fallback chat id.
 *  - the guardian's student_guardians links are enabled for notifications
 *    (see enableGuardianNotifications).
 */
export async function linkGuardian(env, token, chatId, who = {}) {
  const g = await one(env.DB, 'SELECT id, full_name, telegram_status, telegram_chat_id FROM guardians WHERE telegram_token = ?', token);
  if (!g) return { linked: false, reason: 'token_not_found' };
  const target = String(chatId);
  const already = String(g.telegram_status || '').toLowerCase() === 'linked'
    && String(g.telegram_chat_id || '') === target;
  if (!already) {
    const owner = await one(env.DB, 'SELECT id, full_name FROM guardians WHERE telegram_chat_id = ? AND id <> ?', target, g.id);
    if (owner) {
      // Check if the owner guardian has any remaining student links. If not (orphan),
      // clear their stale Telegram association and allow the new link to proceed.
      const links = await one(env.DB, 'SELECT COUNT(*) AS c FROM student_guardians WHERE guardian_id = ?', owner.id);
      if (!links || Number(links.c) === 0) {
        try {
          await run(env.DB, "UPDATE guardians SET telegram_chat_id = NULL, telegram_status = 'Pending', linked_at = NULL WHERE id = ?", owner.id);
        } catch { /* best effort */ }
        // Retry the owner check after clearing.
        const owner2 = await one(env.DB, 'SELECT id, full_name FROM guardians WHERE telegram_chat_id = ? AND id <> ?', target, g.id);
        if (owner2) return { linked: false, reason: 'chat_in_use', guardian_id: g.id, holder: owner2.full_name };
      } else {
        return { linked: false, reason: 'chat_in_use', guardian_id: g.id, holder: owner.full_name };
      }
    }
    try {
      const res = await run(env.DB,
        "UPDATE guardians SET telegram_chat_id = ?, telegram_status = 'Linked', linked_at = CURRENT_TIMESTAMP WHERE id = ?",
        target, g.id);
      if (res && res.success === false) return { linked: false, reason: 'chat_in_use', guardian_id: g.id };
    } catch {
      // UNIQUE(telegram_chat_id) lost a race with a concurrent link — same outcome.
      return { linked: false, reason: 'chat_in_use', guardian_id: g.id };
    }
  }
  // Runs for BOTH first links and idempotent re-links: a guardian whose earlier
  // /start happened before this repair (or whose links were imported disabled)
  // is healed by simply opening the QR link again. linked_at is untouched above
  // when `already`.
  await enableGuardianNotifications(env, g.id);
  await run(env.DB,
    `UPDATE students
        SET telegram_chat_id = ?, telegram_status = 'Linked', linked_at = CURRENT_TIMESTAMP
      WHERE telegram_token = ?
         OR id IN (SELECT student_id FROM student_guardians
                    WHERE guardian_id = ? AND notifications_enabled = 1)`,
    target, token, g.id);
  return { linked: true, ...(already ? { already: true } : {}), guardian_id: g.id, name: g.full_name, who };
}

/** Guardian-facing confirmation text, driven by the admin template when set. */
async function linkConfirmationText(env, res, ev) {
  const cfg = await settingsMap(env.DB);
  let students = '';
  let studentName = '';
  let grade = '';
  let section = '';
  let lrn = '';
  if (res.guardian_id) {
    const rows = await all(env.DB,
      `SELECT s.first_name, s.last_name, s.grade, s.section, s.student_id, s.school_id
         FROM students s
         JOIN student_guardians sg ON sg.student_id = s.id
        WHERE sg.guardian_id = ? ORDER BY s.last_name, s.first_name LIMIT 20`, res.guardian_id);
    const names = rows.map((r) => `${r.first_name || ''} ${r.last_name || ''}`.trim()).filter(Boolean);
    students = escapeHtml(names.join(', '));
    if (rows[0]) {
      studentName = escapeHtml(names[0] || '');
      grade = escapeHtml(rows[0].grade || '');
      section = escapeHtml(rows[0].section || '');
      lrn = escapeHtml(rows[0].student_id || rows[0].school_id || '');
    }
  }
  const now = manilaNow();
  // This message is sent with parse_mode HTML, so every interpolated value is escaped.
  const guardianName = escapeHtml(res.name || ev.first_name || 'Guardian');
  return replacePlaceholders(cfg.telegram_link_message || TEMPLATES.link, {
    guardian_name: guardianName, GuardianName: guardianName,
    name: studentName || guardianName, Name: studentName || guardianName,
    students: students || 'your linked student(s)', Students: students || 'your linked student(s)',
    school: escapeHtml(cfg.school_name || DEFAULT_SCHOOL_NAME), School: escapeHtml(cfg.school_name || DEFAULT_SCHOOL_NAME),
    date: fmtDateLong(now.date), Date: fmtDateLong(now.date),
    time: fmtTime(now.time), Time: fmtTime(now.time),
    grade, Grade: grade, section, Section: section, lrn, LRN: lrn,
  });
}

/** Non-throwing rejection text for an unusable /start token. */
function linkRejectionText(reason) {
  if (reason === 'chat_in_use') {
    return 'Good day. This Telegram chat is already linked to a different guardian record. Please contact the school to request a relink, or open the Guardian QR code issued for your own guardian record.\n\n— AttendSync';
  }
  return 'Good day. This AttendSync linking token is not recognised or is no longer valid. Please open the Guardian QR code or link issued by your school and try again.\n\n— AttendSync';
}

/**
 * Keep the last link attempts visible to admins (diagnostics only, no PII
 * beyond names already visible in the admin UI). Best-effort: KV is optional.
 */
async function recordLinkAttempt(env, attempt) {
  if (!env.APP_KV) return;
  try {
    const key = 'tg:link_attempts';
    const raw = await env.APP_KV.get(key);
    const list = raw ? JSON.parse(raw) : [];
    const next = [attempt, ...list].slice(0, 10);
    await env.APP_KV.put(key, JSON.stringify(next), { expirationTtl: 604800 });
  } catch { /* diagnostics must never break linking */ }
}

/** Inbound webhook (Cloudflare-native path). Fails closed without the secret. */
export async function telegramWebhook(env, _session, { request }) {
  const secret = env.TELEGRAM_WEBHOOK_SECRET;
  if (secret) {
    const provided = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
    if (!timingSafeEqual(provided, secret)) return fail('Forbidden.', 403);
  } else {
    return fail('Webhook secret not configured.', 503);
  }
  let update;
  try { update = await request.json(); } catch { return fail('Invalid update.', 400); }
  if (!update || typeof update.update_id !== 'number') return fail('Invalid update.', 400);
  // Idempotency: KV claim on update_id. The claim is RELEASED again whenever the
  // attempt does not complete, otherwise a failed link would be remembered as a
  // permanent "duplicate" and Telegram's retry would be silently discarded.
  const claimKey = `tg:update:${update.update_id}`;
  let claimed = false;
  const release = async () => {
    if (claimed && env.APP_KV) { try { await env.APP_KV.delete(claimKey); } catch { /* best effort */ } }
  };
  if (env.APP_KV) {
    try {
      const seen = await env.APP_KV.get(claimKey);
      if (seen) return ok({ duplicate: true });
      await env.APP_KV.put(claimKey, '1', { expirationTtl: 3600 });
      claimed = true;
    } catch (e) {
      console.error('[telegramWebhook] KV claim failed (proceeding without idempotency):', e?.message || e);
      // Proceed without idempotency rather than failing the entire webhook.
    }
  }
  const ev = toPendingEvent(update);
  if (ev) {
    try {
      let res;
      try {
        res = await linkGuardian(env, ev.token, ev.chat_id, { first_name: ev.first_name, username: ev.username });
      } catch {
        await release();
        return fail('Linking failed.', 500);
      }

      const linked = !!res.linked;
      let text;
      if (linked && res.already) {
        text = 'This Telegram chat is already linked to AttendSync attendance notifications. No further action is required.';
      } else if (linked) {
        text = await linkConfirmationText(env, res, ev);
      } else {
        text = linkRejectionText(res.reason);
      }
      const sent = await telegramApi(env, 'sendMessage', {
        chat_id: ev.chat_id, text, parse_mode: 'HTML', disable_web_page_preview: true,
      });
      const code = Number(sent && sent.error_code) || 0;
      const notified = !!(sent && sent.ok);
      const notifyError = notified ? null : String((sent && (sent.description || sent.error)) || 'unknown');
      const transient = !notified && (code === 0 || code === 429 || code >= 500);
      await recordLinkAttempt(env, {
        at: Math.floor(Date.now() / 1000),
        chat_id: ev.chat_id,
        guardian_id: res.guardian_id || null,
        linked,
        already: !!res.already,
        reason: res.reason || null,
        notified,
        error: notifyError,
      });
      if (!notified && transient) {
        await release();
        return fail('Telegram delivery failed; retry requested.', 502);
      }
      return ok({
        ok: true, linked, already: !!res.already, notified,
        link_reason: res.reason || null, notify_error: notifyError,
      });
    } catch (e) {
      await release();
      return fail('An unexpected error occurred. Please try again.', 500);
    }
  }

  // Plain /start without a valid linking token - respond helpfully instead of ignoring.
  const msg = update?.message || {};
  const chatType = msg?.chat?.type;
  const rawText = typeof msg?.text === 'string' ? msg.text.trim().toLowerCase() : '';
  if (chatType === 'private' && rawText === '/start') {
    try {
      await telegramApi(env, 'sendMessage', {
        chat_id: String(msg.chat.id),
        text: 'Welcome to AttendSync. To receive attendance notifications, please open the Guardian QR code or link provided by your school so this Telegram account can be linked to your child’s guardian record.',
        disable_web_page_preview: true,
      });
      return ok({ ok: true, ignored: 'start_no_token' });
    } catch {
      await release();
      return fail('Telegram delivery failed; retry requested.', 502);
    }
  }

  // Non-/start incoming message (text/photo/caption) from a private chat.
  try {
    const incoming = await persistIncomingTelegramMessage(env, update);
    if (incoming?.duplicate) return ok({ duplicate: true });
    return ok({ ok: true, ignored: !incoming?.persisted, incoming: !!incoming?.persisted, reason: incoming?.ignored || null });
  } catch (e) {
    console.error('[telegramWebhook] incoming message handling failed', e?.stack || e?.message || e);
    await release();
    return fail('Incoming message handling failed.', 500);
  }
}

/** Pull pending events from the preserved bridge worker and link them. */
export async function telegramPollBridge(env) {
  const base = env.BRIDGE_URL || 'https://attendsync-telegram-bridge.mondigozoren6.workers.dev';
  if (!env.BRIDGE_SECRET) return { skipped: true, reason: 'bridge_secret_not_configured' };
  let payload;
  try {
    const res = await fetch(`${base}/pending?limit=20`, { headers: { 'X-Bridge-Secret': env.BRIDGE_SECRET } });
    if (!res.ok) return { error: `bridge_http_${res.status}` };
    payload = await res.json();
  } catch (e) { return { error: String(e?.message || e) }; }
  const events = Array.isArray(payload?.events) ? payload.events : [];
  const ids = [];
  let linked = 0;
  let replied = 0;
  for (const ev of events) {
    if (env.APP_KV && await env.APP_KV.get(`tg:seen:${ev.id}`)) { ids.push(ev.id); continue; }
    let r;
    try {
      r = await linkGuardian(env, ev.token, ev.chat_id, { first_name: ev.first_name, username: ev.username });
    } catch (e) {
      // Do NOT ack: the bridge keeps the event and the next tick retries.
      console.error('[telegramPollBridge] link failed (will retry):', e?.message || e);
      continue;
    }
    // Same guardian-facing replies as the direct webhook, so a guardian who
    // scans the QR gets identical feedback whichever transport received /start.
    try {
      const text = r.linked
        ? (r.already
          ? 'This Telegram chat is already linked to AttendSync attendance notifications. No further action is required.'
          : await linkConfirmationText(env, r, ev))
        : linkRejectionText(r.reason);
      const sent = await telegramApi(env, 'sendMessage', {
        chat_id: String(ev.chat_id), text, parse_mode: 'HTML', disable_web_page_preview: true,
      });
      if (sent?.ok) replied++;
    } catch (e) {
      // The link itself succeeded; the confirmation is best-effort.
      console.error('[telegramPollBridge] confirmation failed:', e?.message || e);
    }
    if (r.linked) linked++;
    if (env.APP_KV) await env.APP_KV.put(`tg:seen:${ev.id}`, '1', { expirationTtl: 86400 });
    ids.push(ev.id);
  }
  if (ids.length) {
    await fetch(`${base}/pending/ack`, {
      method: 'POST', headers: { 'X-Bridge-Secret': env.BRIDGE_SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
  }
  return { events: events.length, linked, replied, acked: ids.length };
}

export async function telegramStatus(env, session, ctx = {}) {
  const denied = requireAdmin(session); if (denied) return denied;
  // Uses runtime secrets server-side only. Never returns token/secret values.
  const me = env.TELEGRAM_BOT_TOKEN ? await telegramApi(env, 'getMe') : { ok: false, error: 'bot_token_not_configured' };
  const wh = env.TELEGRAM_BOT_TOKEN ? await telegramApi(env, 'getWebhookInfo') : { ok: false };
  const cfg = await settingsMap(env.DB);
  // Admin-only diagnostics: the most recent /start attempts and whether the
  // confirmation actually reached Telegram.
  let last_link_attempts = [];
  if (env.APP_KV) {
    try {
      const raw = await env.APP_KV.get('tg:link_attempts');
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) last_link_attempts = parsed.slice(0, 10);
    } catch { last_link_attempts = []; }
  }
  const reqUrl = ctx && (ctx.url || (ctx.request && new URL(ctx.request.url)));
  const expected_webhook_url = reqUrl ? `${new URL(reqUrl).origin}/api/telegram/webhook` : 'https://attendsync-api.mondigozoren6.workers.dev/api/telegram/webhook';
  const configured_bot_username_setting = cfg.telegram_bot_username || null;
  const app_default_bot_username = 'AttendSyncGuardianBot';
  const effective_bot_username_fallback = configured_bot_username_setting || app_default_bot_username;
  const actual_bot_username = me?.result?.username || null;
  const webhook_url = wh?.result?.url || null;
  return ok({
    // secret presence only (never values)
    bot_token_configured: !!env.TELEGRAM_BOT_TOKEN,
    webhook_secret_configured: !!env.TELEGRAM_WEBHOOK_SECRET,
    bridge_secret_configured: !!env.BRIDGE_SECRET,
    kv_configured: !!env.APP_KV,
    // sanitized getMe
    api_ok: !!me?.ok,
    bot_id: me?.result?.id ?? null,
    bot_username: actual_bot_username,
    bot_first_name: me?.result?.first_name ?? null,
    bot_username_setting: configured_bot_username_setting,
    bot_username_effective_fallback: effective_bot_username_fallback,
    bot_username_matches_fallback: actual_bot_username ? actual_bot_username.toLowerCase() === app_default_bot_username.toLowerCase() : null,
    bot_username_matches_setting: actual_bot_username && configured_bot_username_setting ? actual_bot_username.toLowerCase() === configured_bot_username_setting.toLowerCase() : null,
    // sanitized getWebhookInfo
    webhook_url,
    expected_webhook_url,
    webhook_url_matches_expected: webhook_url ? webhook_url === expected_webhook_url : null,
    pending_updates: wh?.result?.pending_update_count ?? null,
    webhook_last_error_date: wh?.result?.last_error_date ?? null,
    webhook_last_error_message: wh?.result?.last_error_message ? String(wh.result.last_error_message).slice(0, 240) : null,
    webhook_max_connections: wh?.result?.max_connections ?? null,
    webhook_ip_address: wh?.result?.ip_address ?? null,
    webhook_has_custom_certificate: wh?.result?.has_custom_certificate ?? null,
    webhook_api_ok: !!wh?.ok,
    last_link_attempts,
  });
}

export async function telegramSend(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  const chatId = b?.chat_id || b?.student_id;
  if (!chatId) return fail('chat_id or student_id is required.');
  let target = String(chatId);
  if (b?.student_id) {
    const s = await one(env.DB, 'SELECT telegram_chat_id FROM students WHERE id = ?', b.student_id);
    if (!s?.telegram_chat_id) return fail('Student is not linked to Telegram.', 409);
    target = s.telegram_chat_id;
  }
  const r = await telegramApi(env, 'sendMessage', { chat_id: target, text: String(b?.message || '') });
  if (!r.ok) return fail(`Telegram error: ${r.error || r.description || 'unknown'}`, 502);
  return ok({ sent: true });
}

export async function telegramDiagnose(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  const guardians = await one(env.DB, 'SELECT COUNT(*) c FROM guardians');
  const linked = await one(env.DB, "SELECT COUNT(*) c FROM guardians WHERE telegram_status = 'Linked'");
  return ok({
    guardians: guardians?.c ?? 0, linked: linked?.c ?? 0,
    bot_token_configured: !!env.TELEGRAM_BOT_TOKEN,
    webhook_secret_configured: !!env.TELEGRAM_WEBHOOK_SECRET,
    bridge_secret_configured: !!env.BRIDGE_SECRET,
  });
}

// =====================================================================
// messaging (legacy/compat wrappers) — delegate to secure handlers/messages.js.
// NEVER trust client-supplied chat_id.
// =====================================================================
export async function messagingSend(env, session, { request, url } = {}) {
  // Delegate to the canonical secure implementation (handles JSON+multipart, guardian resolution,
  // server-side chat_id lookup, Telegram validation, persistence, attachments).
  // If the body was already consumed by a caller, they should pass a rebuilt request; normal callers pass original request.
  try {
    return await _messagesSend(env, session, { request, url });
  } catch (e) {
    return fail(`Send failed: ${String(e?.message || e)}`, 500);
  }
}

export async function messagingBulk(env, session, { request }) {
  const b = await readJson(request);
  const text = String(b?.message || '').trim();
  const ids = Array.isArray(b?.student_ids) ? b.student_ids : [];
  if (!text) return fail('message is required.');
  if (!ids.length) return fail('student_ids must be a non-empty array.');
  let sent = 0, failed = 0, skipped = 0;
  for (const id of ids) {
    // Resolve via canonical target (never trust client chat_id)
    const resolved = await (await import('./messages.js')).resolveMessageTarget(env, session, { student_id: id });
    if (resolved.error) { skipped++; continue; }
    const t = resolved.target;
    const r = await telegramApi(env, 'sendMessage', { chat_id: t.chat_id, text });
    await run(env.DB, 'INSERT INTO message_log (guardian_id, student_id, chat_id, direction, sender_user_id, sender_role, original_message, processed_message, status, message_type, send_error) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      t.guardian_id, t.student_id || id, t.chat_id, 'out', session?.uid || null, session?.role || null, text, text, r.ok ? 'sent' : 'failed', 'text', r.ok ? null : String(r?.description || r?.error || 'unknown'));
    if (r.ok) sent++; else failed++;
  }
  return ok({ sent, failed, skipped });
}

export async function messagingHistory(env, session, { url, request } = {}) {
  // Delegate to secure thread handler (supports guardian_id/student_id, enforces scope).
  try {
    return await _messagesThread(env, session, { url, request, params: {} });
  } catch (e) {
    return fail(`History load failed: ${String(e?.message || e)}`, 500);
  }
}

// =====================================================================
// files
// =====================================================================
export async function filesUpload(env, session, { request, url }) {
  const kind = (url.searchParams.get('kind') || 'attachment').replace(/[^a-z]/g, '');
  let form;
  try { form = await request.formData(); } catch { return fail('Expected multipart/form-data.'); }
  const file = form.get('file');
  if (!file || typeof file === 'string') return fail('file is required.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const v = validateUpload(env, file.type, bytes.length);
  if (v.error) return fail(v.error, 413);
  const key = safeKey(kind, session.uid, file.name);
  await putFile(env, key, bytes, v.contentType, { uploaded_by: session.uid });
  return json({ success: true, data: { key, size: bytes.length, content_type: v.contentType } }, 201);
}

export async function fileGet(env, session, { params }) {
  const key = String(params.key || '');
  if (!key || key.includes('..') || key.startsWith('/')) return fail('File not found.', 404);
  const denied = await canAccessFileKey(env, session, key);
  if (denied) return denied;
  const f = await getFile(env, key);
  if (!f) return fail('File not found.', 404);
  return new Response(f.bytes, { headers: { 'Content-Type': f.contentType, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store' } });
}

export async function fileDelete(env, session, { params }) {
  const denied = requireAdmin(session); if (denied) return denied;
  await deleteFile(env, params.key);
  return ok({ deleted: true });
}

async function canAccessFileKey(env, session, key) {
  if (!session) return fail('Unauthorized.', 401);
  if (session.role === 'Administrator') return null;
  const student = await one(env.DB, 'SELECT id, grade, section FROM students WHERE photo = ?', key);
  if (student) {
    if (session.role === 'Teacher') {
      if (!session.grade || !session.section || String(student.grade) !== String(session.grade) || String(student.section) !== String(session.section)) return fail('Forbidden.', 403);
      return null;
    }
    if (session.role === 'Guard') return fail('Forbidden.', 403);
    return null; // other authenticated roles: allow if linked to student record; tighten later if needed
  }
  // Pending approval photos: allow admin only (already handled) or teacher owner of pending request.
  if (session.role === 'Teacher' && key.startsWith('photo/pending-')) {
    const rows = await all(env.DB, "SELECT request_data FROM approval_requests WHERE teacher_id = ? AND status = 'pending'", session.uid);
    for (const r of rows) {
      try { if (String(r.request_data || '').includes(key)) return null; } catch {}
    }
  }
  return fail('Forbidden.', 403);
}

export async function studentPhotoGet(env, session, { params }) {
  const s = await one(env.DB, 'SELECT id, grade, section, photo FROM students WHERE id = ?', params.id);
  if (!s?.photo) return fail('No photo.', 404);
  if (session.role === 'Teacher') {
    if (!session.grade || !session.section || String(s.grade) !== String(session.grade) || String(s.section) !== String(session.section)) return fail('Forbidden.', 403);
  } else if (session.role === 'Guard') {
    return fail('Forbidden.', 403);
  }
  const f = await getFile(env, s.photo);
  if (!f) return fail('Photo file missing.', 404);
  return new Response(f.bytes, { headers: { 'Content-Type': f.contentType, 'Cache-Control': 'private, max-age=3600' } });
}

function isValidImageBytes(bytes, ct) {
  if (!bytes || bytes.length < 4) return false;
  const b = bytes;
  const end2 = b.length >= 2 ? (b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9) : false;
  if (ct === 'image/jpeg') return b.length >= 3 && b[0]===0xff&&b[1]===0xd8&&b[2]===0xff && end2;
  if (ct === 'image/png') return b.length >= 8 && b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47 && b[4]===0x0d&&b[5]===0x0a&&b[6]===0x1a&&b[7]===0x0a;
  if (ct === 'image/webp') return b.length>=12&&b[0]===0x52&&b[1]===0x49&&b[2]===0x46&&b[3]===0x46&&b[8]===0x57&&b[9]===0x45&&b[10]===0x42&&b[11]===0x50;
  if (ct === 'image/gif') return b.length >= 6 && b[0]===0x47&&b[1]===0x49&&b[2]===0x46 && b[b.length - 1] === 0x3b;
  return false;
}

export async function studentPhotoUpload(env, session, { params, request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  if (!(await one(env.DB, 'SELECT id FROM students WHERE id = ?', params.id))) return fail('Student not found.', 404);
  let form;
  try { form = await request.formData(); } catch { return fail('Expected multipart/form-data.'); }
  const file = form.get('file') || form.get('photo');
  if (!file || typeof file === 'string') return fail('file is required.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const v = validateUpload(env, file.type, bytes.length);
  if (v.error) return fail(v.error, 413);
  if (!isValidImageBytes(bytes, v.contentType)) return fail('Invalid or corrupted image file.', 400);
  const key = safeKey('photo', params.id, file.name);
  await putFile(env, key, bytes, v.contentType, { uploaded_by: session.uid });
  await run(env.DB, 'UPDATE students SET photo = ? WHERE id = ?', key, params.id);
  return ok({ uploaded: true, key });
}

// =====================================================================
// address (static PSGC subset)
// =====================================================================
export async function addressRegions() { return ok({ regions: addressData.regions }); }
export async function addressProvinces(env, session, { url }) {
  const regionId = url.searchParams.get('region_id');
  const rows = regionId ? addressData.provinces.filter((p) => p.region_id === regionId) : addressData.provinces;
  return ok({ provinces: rows });
}
export async function addressCities(env, session, { url }) {
  const provinceId = url.searchParams.get('province_id');
  const rows = provinceId ? addressData.cities.filter((c) => c.province_id === provinceId) : addressData.cities;
  return ok({ cities: rows });
}
export async function addressBarangays(env, session, { url }) {
  const cityId = url.searchParams.get('city_id');
  const rows = cityId ? addressData.barangays.filter((b) => b.city_id === cityId) : addressData.barangays;
  return ok({ barangays: rows });
}

// =====================================================================
// attendance automation (cron)
// =====================================================================
/** PHP shouldMarkAbsent(): which sessions are eligible to be marked right now. */
export function markableSessions(nowMin, windows) {
  const morningEnd = hhmmMinutes(windows.morning.time_in_end, '08:00');
  const aftStart = hhmmMinutes(windows.afternoon.time_in_start, '13:00');
  const aftEnd = hhmmMinutes(windows.afternoon.time_in_end, '14:00');
  const afternoon = windows.afternoon.enabled;
  const out = [];
  if (nowMin >= morningEnd && (!afternoon || nowMin < aftStart)) out.push('morning');
  if (afternoon && nowMin >= aftEnd) out.push('afternoon');
  return out;
}

/** PHP getTimeOutStage(). */
export function timeOutStage(nowMin, start, warning, end) {
  const s = hhmmMinutes(start, '11:30');
  const w = hhmmMinutes(warning, '11:45');
  const e = hhmmMinutes(end, '12:00');
  if (nowMin < s) return 'none';
  if (nowMin < w) return 'open';
  if (nowMin < e) return 'warning';
  return 'alert';
}

/** PHP getStudentsWithTimeInNoTimeOut(): any source, Present/Late/Half-Day only. */
async function studentsWithTimeInNoTimeOut(env, date, session) {
  return all(env.DB,
    `SELECT s.id, s.student_id, s.first_name, s.middle_name, s.last_name, s.grade, s.section,
            s.telegram_chat_id AS legacy_telegram_chat_id,
            a.id AS attendance_id, a.time_in, a.status, a.scanner_source
       FROM students s
       INNER JOIN attendance a ON a.student_id = s.id
      WHERE s.status = 'Active' AND a.attendance_date = ? AND a.session = ?
        AND a.time_in IS NOT NULL AND a.time_out IS NULL
        AND a.status IN ('Present', 'Late', 'Half-Day')`, date, session);
}

/**
 * PHP processHalfDayStudents(): a student with only one of the two sessions is
 * converted to Half-Day on the afternoon row. Teacher-manual rows are excluded.
 * Only runs once the whole day is finalized.
 */
async function processHalfDay(env, date, windows, notificationsEnabled = true) {
  let converted = 0;
  const notifyItems = []; // collected, dispatched in ONE batch at the end (query-cap safe)
  for (const [src, other] of [['morning', 'afternoon'], ['afternoon', 'morning']]) {
    // DISABLED SESSION RULE: never write a synthetic record into a session the
    // school has switched off. On a single-session school (enable_afternoon=0)
    // a lone morning check-in must stay 'Present'/'Late' — it must NOT be
    // converted into an afternoon 'Half-Day' row, and a historical afternoon
    // row must not be rewritten.
    if (!windows?.[src]?.enabled || !windows?.[other]?.enabled) continue;
    const rows = await all(env.DB,
      `SELECT s.id, s.student_id, a.time_in
         FROM students s
         JOIN attendance a ON a.student_id = s.id AND a.session = ? AND a.attendance_date = ?
              AND a.status IN ('Present', 'Late')
         LEFT JOIN attendance b ON b.student_id = s.id AND b.session = ? AND b.attendance_date = ?
        WHERE s.status = 'Active' AND b.id IS NULL
          AND (a.updated_by IS NULL OR a.updated_by = '')`, src, date, other, date);
    if (!rows.length) continue;

    // Batch the writes positionally (results come back in statement order, so
    // the per-row attId/time_in pair for the notification ledger is exact) and
    // skip point-read queries entirely.
    if (src === 'morning') {
      // Morning-only students: insert a synthetic afternoon Half-Day row.
      const stmts = [];
      const meta = [];
      for (const r of rows) {
        stmts.push(env.DB.prepare(
          `INSERT INTO attendance (student_id, attendance_date, session, status, scanner_source, remarks, notes)
           VALUES (?,?, 'afternoon', 'Half-Day', 'system', 'Auto-marked as Half-Day (one session only)', 'Auto-marked as Half-Day (one session only)')
           ON CONFLICT(student_id, attendance_date, session) DO NOTHING`
        ).bind(r.id, date));
        meta.push(r);
      }
      const results = await env.DB.batch(stmts);
      for (let i = 0; i < results.length; i++) {
        if (!results[i]?.meta?.changes) continue;
        converted++; // classification happens regardless of the notifications switch
        // Delivery gate: no message and no ledger entry while notifications are disabled.
        if (!notificationsEnabled) continue;
        notifyItems.push({ attendanceId: results[i].meta.last_row_id, studentId: meta[i].id, time: meta[i].time_in || '--:--' });
      }
    } else {
      // Afternoon-only students: their afternoon row becomes Half-Day.
      // Pre-fetch the afternoon row ids for the notification ledger (1 chunked
      // query instead of 1 point read per student).
      const affIdBySid = new Map();
      for (let i = 0; i < rows.length; i += 90) {
        const slice = rows.slice(i, i + 90);
        const ph = slice.map(() => '?').join(',');
        const aff = await all(env.DB,
          `SELECT id, student_id FROM attendance WHERE attendance_date = ? AND session = 'afternoon' AND student_id IN (${ph})`, date, ...slice);
        for (const a of aff) affIdBySid.set(a.student_id, a.id);
      }
      const stmts = [];
      const meta = [];
      for (const r of rows) {
        stmts.push(env.DB.prepare(
          `UPDATE attendance SET status = 'Half-Day',
             remarks = COALESCE(remarks,'') || ' Auto-converted to Half-Day (one session only)',
             updated_at = CURRENT_TIMESTAMP
           WHERE student_id = ? AND attendance_date = ? AND session = 'afternoon' AND status != 'Half-Day'`
        ).bind(r.id, date));
        meta.push(r);
      }
      const results = await env.DB.batch(stmts);
      for (let i = 0; i < results.length; i++) {
        if (!results[i]?.meta?.changes) continue;
        converted++; // classification happens regardless of the notifications switch
        if (!notificationsEnabled) continue;
        notifyItems.push({ attendanceId: affIdBySid.get(meta[i].id) ?? null, studentId: meta[i].id, time: meta[i].time_in || '--:--' });
      }
    }
  }
  // Batched half-day notifications (one claim batch + one recipients batch +
  // chunked converges) instead of per-student notifyOnce dispatches.
  if (notificationsEnabled && notifyItems.length) {
    try {
      const stuById = new Map();
      const idStmts = [];
      for (let i = 0; i < notifyItems.length; i += 90) {
        const slice = notifyItems.slice(i, i + 90).map((x) => x.studentId);
        const ph = slice.map(() => '?').join(',');
        idStmts.push(env.DB.prepare(
          `SELECT id, student_id, first_name, middle_name, last_name, grade, section, telegram_chat_id AS legacy_telegram_chat_id
             FROM students WHERE id IN (${ph})`).bind(...slice));
      }
      const idResults = await env.DB.batch(idStmts);
      for (const r of idResults) for (const s of r?.results || []) stuById.set(s.id, s);
      const fullCfg = await settingsMap(env.DB);
      const evt = String(Date.now()).replace(/\D/g, '').slice(-8);
      const bItems = notifyItems
        .filter((x) => stuById.get(x.studentId))
        .map((x) => ({ attendanceId: x.attendanceId, student: stuById.get(x.studentId), session: 'afternoon', time: x.time }));
      if (bItems.length) {
        await batchNotifyGuardianStatus(env, bItems, {
          date, type: 'half_day', reason: 'Auto-converted to Half-Day (one session only)',
          extra: { event_id: evt }, extraDetail: { event_id: evt, actor_id: null }, fullCfg,
        });
      }
    } catch (e) {
      console.error('[halfDay] batched notification failed (classification unaffected):', e?.message || e);
    }
  }
  return converted;
}

/**
 * Finalization-time notifications. Runs ONLY when the day is finalized (all
 * enabled sessions' Time-In windows closed) and AFTER half-day conversion, so
 * the merged daily status is final:
 *   - merged 'Absent'   -> absent guardian notification (all valid guardians)
 *   - merged 'Half-Day' -> half-day guardian notification (unless one was
 *                          already sent by the half-day conversion)
 *   - anything else     -> no notification (Present/Late/Excused full day)
 * Idempotent per (student, type, date): an already-'sent' ledger row is never
 * downgraded or re-sent.
 */
async function notifyFinalizedAbsence(env, date, cfg, windows) {
  const afternoonEnabled = !!windows?.afternoon?.enabled;
  const out = { sent: 0, failed: 0, skipped: 0, absent: 0, half_day: 0 };
  const notificationsEnabled = String(cfg.absence_notifications_enabled ?? '1') !== '0';
  const statuses = await mergedDailyStatusMap(env.DB, date, afternoonEnabled);
  const targets = [];
  for (const [sid, merged] of statuses) {
    if (merged === 'Absent') targets.push({ sid, type: 'absent' });
    else if (merged === 'Half-Day') targets.push({ sid, type: 'half_day' });
  }
  if (!targets.length) return out;

  // Pre-fetch per-target rows in ONE db.batch (counts as a single D1 query
  // toward the Free 50-queries/invocation cap; statements run in one
  // transaction). Previously 3 queries per 90-student chunk == 168 queries
  // at 5,000 students before any notification work began.
  const stuMap = new Map();
  const timeRowBySid = new Map();
  const attIdBySidType = new Map(); // `${sid}|${type}` -> attendance_id
  const ledgerStatusBySidType = new Map(); // `${sid}|${type}` -> status
  const ids = targets.map((t) => t.sid);
  const prefetchStmts = [];
  for (let i = 0; i < ids.length; i += 90) {
    const slice = ids.slice(i, i + 90);
    const ph = slice.map(() => '?').join(',');
    prefetchStmts.push(
      env.DB.prepare(`SELECT id, student_id, first_name, middle_name, last_name, grade, section, telegram_chat_id AS legacy_telegram_chat_id
           FROM students WHERE id IN (${ph})`).bind(...slice),
      env.DB.prepare(`SELECT student_id, id, status, session, time_in FROM attendance
          WHERE attendance_date = ? AND student_id IN (${ph})
          ORDER BY student_id, CASE session WHEN 'morning' THEN 0 ELSE 1 END, id ASC`).bind(date, ...slice),
      env.DB.prepare(`SELECT student_id, notification_type, status FROM attendance_notification_logs
          WHERE attendance_date = ? AND student_id IN (${ph}) AND notification_type IN ('absent', 'half_day')`).bind(date, ...slice),
    );
  }
  const prefetchResults = prefetchStmts.length ? await env.DB.batch(prefetchStmts) : [];
  for (let i = 0; i < prefetchResults.length; i += 3) {
    for (const s of prefetchResults[i]?.results || []) stuMap.set(s.id, s);
    for (const a of prefetchResults[i + 1]?.results || []) {
      // Prefer a row that actually carries a Time In (Half-Day can be attended in
      // the afternoon only), while still keeping one deterministic row per student.
      const prev = timeRowBySid.get(a.student_id);
      if (!prev || (!prev.time_in && a.time_in)) timeRowBySid.set(a.student_id, { session: a.session, time_in: a.time_in });
      const key = `${a.student_id}|${a.status === 'Absent' ? 'absent' : a.status === 'Half-Day' ? 'half_day' : ''}`;
      if (!attIdBySidType.has(key)) attIdBySidType.set(key, a.id);
    }
    for (const l of prefetchResults[i + 2]?.results || []) ledgerStatusBySidType.set(`${l.student_id}|${l.notification_type}`, l.status);
  }

  // Notifications disabled: record skipped rows in ONE batch and never
  // re-stamp them on later ticks (DO NOTHING). Re-updating the same 500 rows
  // every minute burned D1 writes for no behavioural gain.
  if (!notificationsEnabled) {
    const stmts = [];
    for (const t of targets) {
      if (!stuMap.get(t.sid)) { out.failed++; continue; }
      const timeRow = timeRowBySid.get(t.sid) || null;
      const attId = attIdBySidType.get(`${t.sid}|${t.type}`) ?? null;
      out.skipped++;
      stmts.push(env.DB.prepare(
        `INSERT INTO attendance_notification_logs
           (attendance_id, student_id, attendance_date, session, notification_type, sent_at, status, error_message, resend_count)
         VALUES (?,?,?,?,?, CURRENT_TIMESTAMP, 'skipped', ?, 0)
         ON CONFLICT DO NOTHING`
      ).bind(attId, t.sid, date, timeRow?.session ?? 'morning', t.type,
        JSON.stringify({ reason: 'absence_notifications_disabled' })));
    }
    if (stmts.length) { try { await env.DB.batch(stmts); } catch { /* ledger best-effort */ } }
    return out;
  }

  // Enabled: ONE full settings read, then claim->recipients->sends->converge
  // all batched (see batchNotifyGuardianStatus in notify.js). Per-student
  // D1 queries collapse from ~5 to ~0 (batch-counted), fitting the Free
  // 50-queries/invocation cap at any enrollment scale.
  const fullCfg = await settingsMap(env.DB);
  const items = [];
  const itemTargetIdx = [];
  targets.forEach((t, idx) => {
    const detail = stuMap.get(t.sid);
    if (!detail) { out.failed++; return; }
    if (ledgerStatusBySidType.get(`${t.sid}|${t.type}`) === 'sent') { out.skipped++; return; }
    const timeRow = timeRowBySid.get(t.sid) || null;
    items.push({
      attendanceId: attIdBySidType.get(`${t.sid}|${t.type}`) ?? null,
      student: detail,
      session: timeRow?.session ?? 'morning',
      time: timeRow?.time_in ?? '--:--',
      type: t.type,
    });
    itemTargetIdx.push(idx);
  });
  if (items.length) {
    // batchNotifyGuardianStatus groups by ONE type; run per type present.
    for (const type of [...new Set(items.map((i) => i.type))]) {
      const sub = items.filter((i) => i.type === type);
      const outcomes = await batchNotifyGuardianStatus(env, sub, { date, type, reason: null, extra: null, fullCfg });
      sub.forEach((it, j) => {
        const outcome = outcomes[j];
        if (outcome === 'sent') { out.sent++; out[type]++; }
        else if (outcome === 'partial') out.failed++;
        else if (outcome === 'skipped') out.skipped++;
        else out.failed++;
      });
    }
  }
  return out;
}

/**
 * Canonical automation pass (idempotent), mirroring
 * backend/attendance_cron_standalone.php:
 *   1. mark absent rows (once a session's Time-In window has closed) — no
 *      notifications at this stage
 *   2. convert half-day (once the whole day is finalized)
 *   3. finalization notifications — Absent guardians are told only a full-day
 *      Absent, Half-Day students get the half-day message (never both)
 *   4. time-out reminders / alerts (time-of-day driven; today only)
 * Every notification is actually attempted; the ledger records sent/failed/skipped.
 *
 * A back-dated run (`opts.date`) marks all enabled sessions instead of using the
 * clock-driven stage, so the operator can backfill deliberately.
 */
export async function runAutomation(env, opts = {}) {
  const date = opts.date || manilaToday();
  const now = manilaNow();
  if (!isValidDate(date)) return { error: 'invalid_date' };
  const cache = makeCalCache();
  const empty = () => ({ marked_absent: 0, evaluated: 0, half_day: 0, time_out_reminders: 0, time_out_alerts: 0, notifications: { sent: 0, failed: 0, skipped: 0 }, sessions: {} });

  const cfg = await cronGateRead(env.DB);
  const windows = sessionWindows(cfg);
  const state = await finalizeState(env.DB, date, cfg, cache);

  // HANDOVER GATE: no automated processing at all while a handover reset is
  // active or has completed. The school administrator activates automation
  // explicitly after official turnover.
  if (String(cfg.handover_reset_active ?? '0') === '1') {
    return { ...empty(), date, skipped: 'handover_reset_active' };
  }
  const today = now.date;
  const isToday = date === today;
  const sessions = opts.session ? [opts.session] : ['morning', 'afternoon'];

  // ---- 0. cheap not-due gate (BEFORE calendar gates; Phase E 2026-12-15) --
  // The trigger fires every minute (1,440 invocations/day). Due-ness is a pure
  // function of (now, windows, finalizeState) — no calendar reads needed to
  // decide "nothing to do". Idle ticks now cost only the narrowed cron-gate
  // settings read + finalizeState (1-row calendar lookup inside), instead of
  // calendar authorization + verification reads before the same decision.
  // When due (or explicit backfill), the fail-closed calendar gates below run
  // exactly as before, in the same order relative to all processing steps.
  // (Skip-reason label may now read 'not_due' on a non-school idle minute;
  // processing outcomes are unchanged.)
  if (!opts.date && !opts.session && isToday && !state.day_finalized) {
    const warningOf = (sn) => (sn === 'morning'
      ? (cfg.time_out_warning ?? '11:45')
      : (cfg.afternoon_time_out_warning ?? '16:45'));
    const absenceEnabled = String(cfg.absence_automation_enabled ?? '1') !== '0';
    const timeoutDue = sessions.some((sn) => windows[sn]?.enabled
      && ['warning', 'alert'].includes(timeOutStage(now.minutes, windows[sn].time_out_start, warningOf(sn), windows[sn].time_out_end)));
    const markingDue = absenceEnabled && markableSessions(now.minutes, windows).length > 0;
    if (!timeoutDue && !markingDue) return { ...empty(), date, skipped: 'not_due' };
  }

  // Fail closed: only dates explicitly configured as a class day authorize processing.
  const dayAuthz = await calendarAuthorization(env.DB, date, cache);
  if (!dayAuthz.allowed) return { ...empty(), date, skipped: 'non_school_day', reason: dayAuthz.reason, day_type: dayAuthz.day_type };
  // Fail closed: automatic processing requires the official calendar to be
  // imported AND explicitly verified by an admin. The seeded "Seed day"
  // calendar is not an authority and never authorizes absent marking.
  const calVerification = await calendarVerification(env.DB);
  if (!calVerification.verified) return { ...empty(), date, skipped: 'calendar_unverified', reason: calVerification.reason };

  const res = {
    date, marked_absent: 0, evaluated: 0, half_day: 0, time_out_reminders: 0, time_out_alerts: 0,
    notifications: { sent: 0, failed: 0, skipped: 0 }, sessions: {},
  };
  const bump = (o) => {
    if (o === 'sent') res.notifications.sent++;
    else if (o === 'failed' || o === 'partial') res.notifications.failed++;
    else if (o === 'already' || o === 'skipped') res.notifications.skipped++;
  };

  // ---- 1. absent marking -------------------------------------------------
  // Only today (clock-driven) or a deliberate back-dated backfill. A future
  // date never marks.
  //
  // POLICY (admin, 2026-11-17): once the configured Time-In closes, EVERY
  // Active student enrolled on/before the cutoff without a valid attendance
  // record for the session is marked Absent — regardless of whether any class
  // or the whole school recorded scans. The verified school calendar and the
  // admin-configured session windows are the only authorization; scans are
  // NOT an eligibility signal.
  let mark = [];
  if (date < today) mark = sessions.filter((sn) => windows[sn]?.enabled);
  else if (date === today) mark = markableSessions(now.minutes, windows);
  if (opts.session) mark = mark.filter((sn) => sn === opts.session);

  const absenceEnabled = String(cfg.absence_automation_enabled ?? '1') !== '0';
  const explicitRun = !!opts.date || !!opts.session;
  if (mark.length && !absenceEnabled) {
    for (const sn of mark) res.sessions[sn] = { skipped: 'absence_automation_disabled' };
    res.absence_automation_enabled = false;
    mark = [];
  }

  for (const sn of mark) {
    const w = windows[sn];
    const [hh, mm] = String(w.time_in_end).split(':').map((x) => parseInt(x, 10));
    const [yy, mo, dd] = date.split('-').map(Number);
    const cutoffUtc = new Date(Date.UTC(yy, mo - 1, dd, (hh || 0) - 8, mm || 0, 0));
    const cutoffStr = cutoffUtc.toISOString().slice(0, 19).replace('T', ' ');
    // IDEMPOTENCY MARKER (KV, 2-day TTL): a clock-driven tick processes a
    // session at most once per roster/config version. Re-ticks skip with zero
    // roster reads, which keeps the cron within the D1 free-tier daily limit.
    // The key embeds the roster+config versions (see cache.js): any student
    // mutation or automation-relevant settings change after a sweep bumps a
    // version, the next tick's key misses, and the sweep re-runs — still
    // exactly-once per student via NOT EXISTS + UNIQUE below. The marker is
    // committed ONLY after the INSERT batch completes WITHOUT an error — any
    // failure leaves the date re-processable (the INSERT itself is idempotent).
    // Guardian notifications are deferred to day finalization (step 3).
    const markerKey = absenceMarkerKey(date, sn, cfg.automation_roster_version, cfg.automation_config_version);
    if (env.APP_KV && !explicitRun) {
      try { if (await env.APP_KV.get(markerKey)) { res.sessions[sn] = { skipped: 'already_processed', cutoff_utc: cutoffStr }; continue; } } catch { /* marker is an optimization */ }
    }

    // Informational count of everyone eligible for the session BEFORE the
    // NOT EXISTS filter (the "students evaluated" figure for monitoring).
    const eligibleRow = await one(env.DB,
      `SELECT COUNT(*) AS n FROM students s WHERE s.status = 'Active' AND datetime(s.created_at) <= ?`, cutoffStr);
    const eligible = Number(eligibleRow?.n ?? 0);

    // SINGLE-STATEMENT INSERT ... SELECT (D1-atomic): eligible students are
    // the Active students created before the Time-In cutoff with no row for
    // this date/session. NOT EXISTS + the UNIQUE(student_id, date, session)
    // constraint make re-execution a no-op — duplicates are impossible. If the
    // statement itself fails (e.g. D1 daily limit), zero rows are written.
    const baseSql = `INSERT INTO attendance (student_id, attendance_date, session, status, scanner_source, notes, remarks)
      SELECT s.id, ?, ?, 'Absent', 'system', 'Auto-marked as Absent', 'Auto-marked as Absent'
        FROM students s
       WHERE s.status = 'Active' AND datetime(s.created_at) <= ?
         AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.student_id = s.id AND a.attendance_date = ? AND a.session = ?)`;
    const inserted = [];
    try {
      const rows = await all(env.DB, `${baseSql} RETURNING id, student_id`, date, sn, cutoffStr, date, sn);
      inserted.push(...rows);
    } catch (e) {
      // The statement failed before writing ANY row (single statement), or D1
      // refused the write (daily limit). No marker is committed: the next
      // tick retries cleanly, and no partial batch exists to corrupt data.
      res.sessions[sn] = { error: String((e && e.message) || e), marked_absent: 0, cutoff_utc: cutoffStr, eligible };
      res.errors = (res.errors ?? 0) + 1;
      continue;
    }

    res.evaluated += eligible;

    // Absence rows are committed WITHOUT notifications. Guardian notifications
    // fire at the day's finalization (step 3 below), never prematurely: a
    // student marked absent in the morning but scanned in the afternoon ends
    // the day Half-Day, so no Absent message may go out at 08:00.
    let marked = 0;
    for (const stu of inserted) marked++;
    res.marked_absent += marked;
    res.sessions[sn] = {
      ...(res.sessions[sn] || {}),
      cutoff_utc: cutoffStr,
      eligible,
      marked_absent: marked,
      inserted: inserted.length,
      notifications: { sent: 0, failed: 0, skipped: 0 },
    };
    // The batch is committed only when no exception occurred above. Failures
    // (statement error or notification exceptions thrown by the runtime)
    // skip the marker entirely.
    if (marked > 0) { try { await bumpAttendanceVersion(env); } catch { /* version bump best-effort */ } }
    if (env.APP_KV && !explicitRun) {
      try { await env.APP_KV.put(markerKey, '1', { expirationTtl: 172800 }); } catch { /* marker is an optimization */ }
    }
  }

  // ---- 2. half-day conversion (whole day finalized) ----------------------
  if (state.day_finalized) {
    res.half_day = await processHalfDay(env, date, windows, String(cfg.absence_notifications_enabled ?? '1') !== '0');
    if (res.half_day > 0) { try { await bumpAttendanceVersion(env); } catch { /* version bump best-effort */ } }
  } else res.half_day_skipped = 'day_not_finalized';

  // ---- 3. finalization notifications (after half-day conversion) ---------
  // A guardian is told "Absent" only once the WHOLE day is finalized and the
  // student's merged daily status is Absent — i.e. neither session was
  // attended. A morning-absent student who scans in for the afternoon ends
  // the day Half-Day and gets the half-day message instead — never a false
  // "Absent" notice.
  if (state.day_finalized) {
    const fin = await notifyFinalizedAbsence(env, date, cfg, windows);
    res.notifications.sent += fin.sent;
    res.notifications.failed += fin.failed;
    res.notifications.skipped += fin.skipped;
    res.absence_notifications = fin;
  } else if (mark.length) {
    res.absence_notifications_deferred = true;
  }

  // ---- 4. Time-Out Reminder -> Final Missing-Time-Out (today only) --------
  // Two-stage, independent per session, configured per session in the Admin
  // settings (*_time_out_start / *_time_out_warning / *_time_out_end):
  //   stage 'warning' (now >= warning, < end)  -> "Time Out Reminder" template
  //   stage 'alert'   (now >= end)             -> "Final Missing-Time-Out" template
  // Delivery goes to EVERY linked guardian of the student with each guardian's
  // notifications_enabled preference respected, exactly once per
  // (student, session, date). A 'sent' ledger row short-circuits future ticks.
  // Missing Time-Out NEVER changes attendance status — the row keeps
  // Present/Late/Half-Day. Students already Timed Out are skipped.
  if (isToday) {
    // Time-Out Reminder is a guardian DELIVERY, so it obeys the same
    // absence_notifications_enabled switch as the Absence/Half-Day guardian
    // notices. The classification of attendance never depends on the switch —
    // but nothing is ever sent, and no ledger row is written, while it is
    // '0'. The gate is applied BOTH when the stage is decided and immediately
    // before the dispatch operation below, so no code path — including a
    // future refactor — can deliver while notifications are disabled.
    const timeOutNotifEnabled = String(cfg.absence_notifications_enabled ?? '1') !== '0';
    for (const sn of sessions) {
      const w = windows[sn];
      if (!w?.enabled) continue;
      const warning = sn === 'morning'
        ? (cfg.time_out_warning ?? '11:45')
        : (cfg.afternoon_time_out_warning ?? '16:45');
      const stage = timeOutStage(now.minutes, w.time_out_start, warning, w.time_out_end);
      const sres = res.sessions[sn] || (res.sessions[sn] = {});
      sres.time_out_stage = stage;
      if (stage !== 'warning' && stage !== 'alert') continue;
      if (!timeOutNotifEnabled) {
        // Classify, don't deliver. Cron still runs, attendance still
        // classifies, nothing is sent, zero ledger rows are written.
        sres.time_out_delivery = 'absence_notifications_disabled';
        continue;
      }
      const isWarning = stage === 'warning';
      const type = isWarning ? 'time_out_warning' : 'missing_time_out';
      const extras = {
        timeout_start: fmtTime(w.time_out_start),
        timeout_warning: fmtTime(warning),
        timeout_end: fmtTime(w.time_out_end),
      };
      let timeOutFullCfg = null; // per-execution settings reuse (Phase E)
      for (const r of await studentsWithTimeInNoTimeOut(env, date, sn)) {
        const fresh = await one(env.DB, 'SELECT time_out FROM attendance WHERE id = ?', r.attendance_id);
        if (fresh && fresh.time_out) continue;
        // Delivery-time gate: evaluated immediately before the operation — never lower down.
        if (!timeOutNotifEnabled) continue;
        if (!timeOutFullCfg) timeOutFullCfg = await settingsMap(env.DB);
        const o = await notifyGuardianOnce(env, r.attendance_id, r, date, sn, r.time_in, type, extras, timeOutFullCfg);
        if (o === 'sent') { if (isWarning) sres.reminders = (sres.reminders || 0) + 1; else sres.alerts = (sres.alerts || 0) + 1; }
        else if (o === 'already') sres.alreadyNotified = (sres.alreadyNotified || 0) + 1;
        bump(o);
      }
      res.time_out_reminders += sres.reminders || 0;
      res.time_out_alerts += sres.alerts || 0;
    }
  }
  try { await recordUsage(env, 'cron', res.evaluated || 0, res.marked_absent || 0); } catch { /* metrics best-effort */ }
  return res;
}

/**
 * Admin — persist the two Attendance Automation switches.
 *
 * The Admin manages both toggles from Admin → Settings → Attendance. This
 * endpoint is the single, strict write path: it accepts only the two known
 * keys with values '0'|'1', upserts each atomically, and returns the persisted
 * state. The settings keys are also read elsewhere in the automation path,
 * so the decision is always server authoritative — the browser never holds
 * the source of truth.
 */
export async function automationToggle(env, session, { request }) {
  const denied = requireAdmin(session); if (denied) return denied;
  const b = await readJson(request);
  if (!b || typeof b !== 'object') return fail('Invalid payload.');

  const KEYS = ['absence_automation_enabled', 'absence_notifications_enabled'];
  const stmts = [];
  const out = {};
  for (const key of KEYS) {
    if (typeof b[key] === 'undefined') continue;
    const raw = b[key];
    if (raw !== '0' && raw !== '1' && raw !== 0 && raw !== 1) {
      return fail(`Invalid value for ${key}. Expected '0' or '1'.`);
    }
    const value = String(raw);
    out[key] = value;
    stmts.push(env.DB.prepare(
      `INSERT INTO settings (setting_key, setting_value, setting_group) VALUES (?,?,'general')
         ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=CURRENT_TIMESTAMP`
    ).bind(key, value));
  }
  if (!stmts.length) return fail('Nothing to save. Send absence_automation_enabled and/or absence_notifications_enabled.');
  try {
    await env.DB.batch(stmts);
  } catch (e) {
    return fail('Failed to persist automation settings.', 500);
  }
  invalidateSettingsCache();

  const cfg = await settingsMap(env.DB);
  const absenceAutomationEnabled = String(cfg.absence_automation_enabled ?? '1') !== '0';
  const absenceNotificationsEnabled = String(cfg.absence_notifications_enabled ?? '1') !== '0';
  return ok({
    saved: stmts.length,
    absence_automation_enabled: absenceAutomationEnabled ? '1' : '0',
    absence_notifications_enabled: absenceNotificationsEnabled ? '1' : '0',
    absence_processing: {
      enabled: absenceAutomationEnabled,
      absence_notifications_enabled: absenceNotificationsEnabled,
    },
  });
}

/** Manual trigger with a concurrency lock (GET_LOCK replacement). */
export async function automationStatus(env, session) {
  const denied = requireAdmin(session); if (denied) return denied;
  const last = env.APP_KV ? await env.APP_KV.get('cron:last_run') : null;
  let parsed = null;
  try { parsed = last ? JSON.parse(last) : null; } catch { parsed = { raw: true }; }
  let heartbeat = null;
  try { heartbeat = env.APP_KV ? JSON.parse((await env.APP_KV.get('cron:heartbeat')) || 'null') : null; } catch { heartbeat = null; }
  const heartbeatAt = heartbeat && heartbeat.at ? heartbeat.at : null;
  const heartbeatAgeSec = heartbeatAt ? Math.max(0, Math.floor((Date.now() - new Date(heartbeatAt).getTime()) / 1000)) : null;
  const today = manilaToday();
  const verification = await calendarVerification(env.DB);
  const authz = await calendarAuthorization(env.DB, today, makeCalCache());
  const summary = await calendarSummary(env.DB, today);
  const cfg = await settingsMap(env.DB);
  const absenceAutomationEnabled = String(cfg.absence_automation_enabled ?? '1') !== '0';
  const absenceNotificationsEnabled = String(cfg.absence_notifications_enabled ?? '1') !== '0';
  const lastResult = parsed && parsed.result ? parsed.result : parsed;
  const lastRun = parsed ? {
    at: parsed.at ?? null,
    cron: parsed.cron ?? null,
    evaluated: lastResult?.evaluated ?? null,
    marked_absent: lastResult?.marked_absent ?? null,
    half_day: lastResult?.half_day ?? null,
    notifications: lastResult?.notifications ?? null,
    skipped: lastResult?.skipped ?? null,
    errors: lastResult?.errors ?? 0,
    sessions: lastResult?.sessions ?? {},
  } : null;
  const usage = await readUsage(env).catch(() => ({ today: 0, monthEstimate: 0, bound: false, byKind: null, providerByKind: null }));
  const providerMeta = providerMeterPeek();
  // Login-path D1 availability failures today (app-side counter, best-effort).
  let loginD1Errors = null;
  try {
    const { manilaDateKey } = await import('../metrics.js');
    loginD1Errors = env.APP_KV ? Number((await env.APP_KV.get(`metrics:login:d1_errors:${manilaDateKey()}`)) || '0') : null;
  } catch { loginD1Errors = null; }
  return ok({
    kv_configured: !!env.APP_KV,
    usage: usage.bound
      ? {
          today: usage.today, monthEstimate: usage.monthEstimate, byKind: usage.byKind, providerByKind: usage.providerByKind,
          source: 'application-estimate',
          login_d1_errors: loginD1Errors,
          // Cloudflare's own per-statement counters (when the runtime reports them).
          // Cumulative since worker boot; the account dashboard remains authoritative.
          provider_since_boot: providerMeta.metaStatements > 0
            ? { rows_read: providerMeta.rowsRead, rows_written: providerMeta.rowsWritten, statements: providerMeta.statements, source: 'd1-statement-meta' }
            : { rows_read: null, rows_written: null, statements: providerMeta.statements, source: 'd1-statement-meta-unavailable' },
        }
      : { today: null, monthEstimate: null, source: 'provider-authoritative' },
    cron_secret_configured: !!(env.CRON_SECRET || env.ATTENDSYNC_CRON_SECRET),
    last_run: lastRun,
    last_error: env.APP_KV ? await env.APP_KV.get('cron:last_error') : null,
    heartbeat: { at: heartbeatAt, age_seconds: heartbeatAgeSec, ok: heartbeatAgeSec !== null && heartbeatAgeSec <= 600 },
    running: env.APP_KV ? !!(await env.APP_KV.get('cron:automation:lock')) : false,
    absence_processing: {
      enabled: verification.verified && authz.allowed && absenceAutomationEnabled,
      absence_automation_enabled: absenceAutomationEnabled,
      absence_notifications_enabled: absenceNotificationsEnabled,
      calendar_status: verification.status,
      verification_reason: verification.reason,
      today: { date: today, day_type: summary.today ? summary.today.day_type : null, authorized: authz.allowed, authorization_reason: authz.reason },
      counts: summary.counts,
    },
  });
}

export async function automationTick(env, _session, { request, url }) {
  // Auth (Phase 5): cron secret via X-Cron-Secret HEADER only (query-string
  // tokens leak into logs/history — removed), or an administrator session.
  const secret = env.CRON_SECRET || env.ATTENDSYNC_CRON_SECRET;
  const provided = request.headers.get('X-Cron-Secret') || '';
  let authorized = !!(secret && timingSafeEqual(provided, secret));
  if (!authorized) {
    const { readSession } = await import('../core.js');
    const s = await readSession(env, request);
    authorized = !!s && s.role === 'Administrator';
  }
  if (!authorized) return fail('Forbidden.', 403);

  // Concurrency: same D1 lease as the scheduled path (replaces the 90s KV
  // check-then-put lock, whose TTL could expire mid-tick at scale).
  const { withAutomationLease } = await import('../automation-lock.js');
  const leased = await withAutomationLease(env, async () => {
    const result = await runAutomation(env, { date: url.searchParams.get('date') || undefined, session: url.searchParams.get('session') || undefined });
    if (env.APP_KV) {
      try {
        await env.APP_KV.put('cron:last_run', JSON.stringify({ at: new Date().toISOString(), result }), { expirationTtl: 86400 });
      } catch (e) {
        console.error('[automation] last_run KV write failed (non-fatal):', (e && e.message) || e);
      }
    }
    return result;
  });
  if (!leased.acquired) return json({ success: true, data: { skipped: 'already_running' } });
  return ok(leased.result);
}
