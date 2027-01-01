/**
 * Messaging center: conversations, history, send (text/image), incoming persistence.
 * Works with the existing Telegram bot/webhook and guardian-student relationships.
 * Bot token is never exposed to clients. Arbitrary chat IDs from clients are never trusted.
 */
import { all, one, run, ok, fail, json, requireAdmin } from '../core.js';
import { telegramApi, telegramApiMultipart, telegramDownloadFile } from '../notify.js';
import { putFile, getFile, safeKey, validateUpload } from '../storage.js';

const IMG_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMG = 1.5 * 1024 * 1024; // D1 fallback practical cap in storage.js

function canMessage(session) {
  return session && (session.role === 'Administrator' || session.role === 'Teacher');
}

async function teacherCanAccessStudent(env, session, studentId) {
  if (!session || session.role === 'Administrator') return true;
  if (session.role !== 'Teacher') return false;
  const s = await one(env.DB, 'SELECT grade, section FROM students WHERE id = ?', studentId);
  return !!s && String(s.grade) === String(session.grade) && String(s.section) === String(session.section);
}

async function teacherCanAccessGuardian(env, session, guardianId) {
  if (!session || session.role === 'Administrator') return true;
  if (session.role !== 'Teacher') return false;
  const hit = await one(env.DB,
    `SELECT 1 ok FROM student_guardians sg JOIN students s ON s.id=sg.student_id
      WHERE sg.guardian_id=? AND s.grade=? AND s.section=? LIMIT 1`,
    guardianId, session.grade, session.section);
  return !!hit;
}

/** Resolve an authorized, linked guardian target for messaging.
 *  NEVER trusts client-supplied chat_id. Chat ID is always resolved server-side from guardians.telegram_chat_id. */
export async function resolveMessageTarget(env, session, { student_id, guardian_id, student_db_id, id } = {}) {
  if (!canMessage(session)) return { error: fail('Forbidden: messaging access required.', 403) };
  const sid = posInt(student_id ?? student_db_id ?? id) || null;
  const gid = posInt(guardian_id) || null;
  if (!sid && !gid) {
    try { if (env.APP_KV) {
      const diag = { at: Date.now(), fn: 'resolveMessageTarget', has_student_id: student_id != null && student_id !== '', has_student_db_id: student_db_id != null && student_db_id !== '', has_id: id != null && id !== '', has_guardian_id: guardian_id != null && guardian_id !== '', sid: sid||0, gid: gid||0, raw_student_id_type: typeof student_id, raw_student_db_id_type: typeof student_db_id, raw_guardian_id_type: typeof guardian_id, raw_student_id_zero: student_id === 0 || student_id === '0', raw_guardian_id_zero: guardian_id === 0 || guardian_id === '0' };
      await env.APP_KV.put('diag:msg:missing_id', JSON.stringify(diag), { expirationTtl: 600 });
    } } catch {}
    return { error: fail('student_id or guardian_id is required.', 400, { code: 'MISSING_CONVERSATION_ID' }) };
  }

  if (sid) {
    if (!(await teacherCanAccessStudent(env, session, sid))) return { error: fail('Forbidden: class scope violation.', 403) };
    const student = await one(env.DB,
      `SELECT id AS student_id, student_id AS school_student_id, first_name, middle_name, last_name, grade, section
         FROM students WHERE id=?`, sid);
    if (!student) return { error: fail('Student not found.', 404) };

    const g = await findStudentGuardian(env, sid, gid || 0);
    if (gid && !g) return { error: fail('Guardian is not linked to this student.', 404) };
    if (!g || !g.guardian_id) return { error: fail('No guardian is linked to this student.', 409) };
    if (!isLinkedGuardian(g)) {
      // If a specific guardian was requested but not linked, say so clearly.
      // If no specific guardian requested, we already preferred a linked one; none exists.
      return { error: fail('Guardian is not linked to Telegram.', 409, { code: 'GUARDIAN_NOT_LINKED' }) };
    }
    return { ok: true, target: { ...student, ...g, chat_id: String(g.telegram_chat_id) } };
  }

  // guardian_id only
  if (!(await teacherCanAccessGuardian(env, session, gid))) return { error: fail('Forbidden: class scope violation.', 403) };
  const g = await one(env.DB,
    `SELECT g.id AS guardian_id, g.full_name AS guardian_name, g.phone_number, g.telegram_chat_id, g.telegram_status,
            sg.student_id, sg.relationship, s.student_id AS school_student_id, s.first_name, s.middle_name, s.last_name, s.grade, s.section
       FROM guardians g
       LEFT JOIN student_guardians sg ON sg.guardian_id=g.id
       LEFT JOIN students s ON s.id=sg.student_id
      WHERE g.id=? ORDER BY sg.is_primary DESC, sg.id ASC LIMIT 1`, gid);
  if (!g) return { error: fail('Guardian not found.', 404) };
  if (session.role === 'Teacher' && g.student_id && !(await teacherCanAccessStudent(env, session, g.student_id))) return { error: fail('Forbidden: class scope violation.', 403) };
  if (!isLinkedGuardian(g)) return { error: fail('Guardian is not linked to Telegram.', 409, { code: 'GUARDIAN_NOT_LINKED' }) };
  return { ok: true, target: { ...g, chat_id: String(g.telegram_chat_id) } };
}

function studentFullName(t) { return [t.first_name, t.middle_name, t.last_name].filter(Boolean).join(' ').trim(); }
function posInt(v) { if (v == null || v === '') return 0; const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; }
function isLinkedGuardian(g) {
  return !!g && !!g.telegram_chat_id && String(g.telegram_status || '').toLowerCase() === 'linked';
}

/** Find the best guardian target for a student. Prefer an explicitly requested guardian
 *  (if linked to the student), otherwise prefer a Telegram-linked guardian, otherwise primary. */
async function findStudentGuardian(env, studentId, requestedGuardianId = 0) {
  if (requestedGuardianId) {
    const g = await one(env.DB,
      `SELECT sg.guardian_id, sg.relationship, sg.is_primary,
              g.full_name AS guardian_name, g.phone_number, g.telegram_chat_id, g.telegram_status
         FROM student_guardians sg JOIN guardians g ON g.id=sg.guardian_id
        WHERE sg.student_id=? AND sg.guardian_id=? LIMIT 1`, studentId, requestedGuardianId);
    return g || null;
  }
  const linked = await one(env.DB,
    `SELECT sg.guardian_id, sg.relationship, sg.is_primary,
            g.full_name AS guardian_name, g.phone_number, g.telegram_chat_id, g.telegram_status
       FROM student_guardians sg JOIN guardians g ON g.id=sg.guardian_id
      WHERE sg.student_id=? AND LOWER(COALESCE(g.telegram_status,''))='linked' AND g.telegram_chat_id IS NOT NULL AND g.telegram_chat_id <> ''
      ORDER BY sg.is_primary DESC, sg.id ASC LIMIT 1`, studentId);
  if (linked) return linked;
  return await one(env.DB,
    `SELECT sg.guardian_id, sg.relationship, sg.is_primary,
            g.full_name AS guardian_name, g.phone_number, g.telegram_chat_id, g.telegram_status
       FROM student_guardians sg JOIN guardians g ON g.id=sg.guardian_id
      WHERE sg.student_id=? ORDER BY sg.is_primary DESC, sg.id ASC LIMIT 1`, studentId);
}

export async function messagesConversations(env, session, { url }) {
  if (!canMessage(session)) return fail('Forbidden: messaging access required.', 403);
  const search = String(url?.searchParams?.get('search') || '').trim().toLowerCase();
  const where = ["g.telegram_status='Linked'", "g.telegram_chat_id IS NOT NULL", "g.telegram_chat_id <> ''"];
  const binds = [];
  if (session.role === 'Teacher') { where.push('s.grade=? AND s.section=?'); binds.push(session.grade, session.section); }
  const rows = await all(env.DB,
    `SELECT s.id AS student_db_id, s.student_id, s.first_name, s.middle_name, s.last_name, s.grade, s.section,
            g.id AS guardian_id, g.full_name AS guardian_name, g.telegram_chat_id, g.telegram_status, g.linked_at,
            sg.relationship
       FROM student_guardians sg
       JOIN students s ON s.id=sg.student_id
       JOIN guardians g ON g.id=sg.guardian_id
      WHERE ${where.join(' AND ')}
      ORDER BY s.grade, s.section, s.last_name, s.first_name, s.id`, ...binds);
  let out = rows.map(r => ({
    student_id: r.student_db_id,
    school_student_id: r.student_id,
    student_name: studentFullName(r),
    first_name: r.first_name || '',
    middle_name: r.middle_name || '',
    last_name: r.last_name || '',
    grade: r.grade, section: r.section,
    guardian_id: r.guardian_id,
    guardian_name: r.guardian_name || '',
    relationship: r.relationship || '',
    telegram_status: 'Linked',
    linked: true,
  }));
  if (search) out = out.filter(c => `${c.student_name} ${c.school_student_id} ${c.guardian_name} ${c.grade} ${c.section}`.toLowerCase().includes(search));
  // Attach last message preview (best-effort, capped)
  for (const c of out.slice(0, 200)) {
    const last = await one(env.DB,
      `SELECT original_message, processed_message, message_type, direction, created_at, status FROM message_log
        WHERE guardian_id=? ORDER BY datetime(created_at) DESC, id DESC LIMIT 1`, c.guardian_id);
    const unread = await one(env.DB,
      `SELECT COUNT(*) c FROM message_log WHERE guardian_id=? AND direction='in' AND COALESCE(is_read,0)=0`, c.guardian_id);
    c.last_message = last ? String(last.processed_message || last.original_message || (last.message_type==='image'?'[Image]':'')).slice(0, 120) : null;
    c.last_message_at = last?.created_at || null;
    c.last_message_direction = last?.direction || null;
    c.unread_count = Number(unread?.c || 0);
  }
  return ok({ conversations: out, total: out.length });
}

/* posInt moved up */

/** Shared conversation resolution for thread read + mark-read (Phase 5). */
async function resolveThreadConversation(env, session, { url, params, request } = {}) {
  const sp = url?.searchParams;
  let body = {};
  if (request && !sp?.has('guardian_id') && !sp?.has('student_id') && !sp?.has('student_db_id')) {
    try { if (String(request.headers?.get('content-type') || '').includes('application/json')) body = await request.clone().json(); } catch {}
  }
  const src = (k1, k2, k3) => params?.[k1] ?? params?.[k2] ?? body?.[k1] ?? body?.[k2] ?? sp?.get(k1) ?? sp?.get(k2) ?? (k3 ? sp?.get(k3) : undefined);
  const guardianId = posInt(src('guardianId', 'guardian_id'));
  const studentId = posInt(src('studentId', 'student_id', 'student_db_id') ?? src('student_db_id', 'id', 'id'));
  if (!guardianId && !studentId) return { missing: true, guardianId, studentId, sp, body };

  let resolvedGuardianId = guardianId || null;
  let resolvedStudentId = studentId || null;
  if (studentId) {
    if (!(await teacherCanAccessStudent(env, session, studentId))) return { error: fail('Forbidden: class scope violation.', 403) };
    if (!resolvedGuardianId) {
      const g = await findStudentGuardian(env, studentId, 0);
      if (g?.guardian_id) resolvedGuardianId = Number(g.guardian_id);
    }
  }
  if (!resolvedGuardianId) return { resolvedGuardianId: null, resolvedStudentId };
  if (!(await teacherCanAccessGuardian(env, session, resolvedGuardianId))) return { error: fail('Forbidden: class scope violation.', 403) };
  if (!resolvedStudentId) {
    const link = await one(env.DB, 'SELECT student_id FROM student_guardians WHERE guardian_id=? ORDER BY is_primary DESC, id ASC LIMIT 1', resolvedGuardianId);
    if (link?.student_id) resolvedStudentId = Number(link.student_id);
  }
  return { resolvedGuardianId, resolvedStudentId };
}

export async function messagesThread(env, session, { url, params, request } = {}) {
  if (!canMessage(session)) return fail('Forbidden: messaging access required.', 403);
  const resolved = await resolveThreadConversation(env, session, { url, params, request });
  if (resolved.missing) {
    try { if (env.APP_KV) await env.APP_KV.put('diag:msg:missing_id', JSON.stringify({ at: Date.now(), fn: 'messagesThread', guardianId: resolved.guardianId||0, studentId: resolved.studentId||0, qs: { g: resolved.sp?.get('guardian_id'), g2: resolved.sp?.get('guardianId'), s: resolved.sp?.get('student_id'), sdb: resolved.sp?.get('student_db_id') }, hasBody: !!resolved.body && Object.keys(resolved.body).length>0 }), { expirationTtl: 600 }); } catch {}
    return fail('student_id or guardian_id is required.', 400, { code: 'MISSING_CONVERSATION_ID' });
  }
  if (resolved.error) return resolved.error;
  const { resolvedGuardianId, resolvedStudentId } = resolved;
  if (!resolvedGuardianId) return ok({ messages: [], total: 0, guardian_id: null });

  const rows = await all(env.DB,
    `SELECT id, guardian_id, student_id, direction, original_message, processed_message, status, message_type,
            attachment_url, attachment_name, attachment_size, mime_type, file_key, sender_role, sender_user_id, created_at, send_error,
            telegram_message_id, unsent_at, unsent_by, unsend_action
       FROM message_log WHERE guardian_id=? ORDER BY datetime(created_at) DESC, id DESC LIMIT 300`, resolvedGuardianId);
  const messages = rows.map(m => {
    const unsent = !!m.unsent_at;
    // Never expose original message text to participants once unsent; preserve server-side for audit.
    const safeBody = unsent ? UNSENT_MESSAGE_TEXT : (m.processed_message || m.original_message || '');
    return {
      ...m,
      original_message: unsent ? null : m.original_message,
      processed_message: unsent ? null : m.processed_message,
      body: safeBody, text: safeBody,
      message: safeBody,
      unsent,
      // hide attachments once unsent
      attachment_url: unsent ? null : (m.attachment_url || (m.file_key ? `/api/files/${m.file_key}` : null)),
      file_key: unsent ? null : m.file_key,
      attachment_name: unsent ? null : m.attachment_name,
    };
  });
  // GET is read-only (Phase 5): marking read is an explicit POST via
  // messagesMarkRead. The frontend calls it after rendering the thread.
  return ok({ messages, total: messages.length, guardian_id: resolvedGuardianId, student_id: resolvedStudentId });
}

/** POST-only: mark incoming messages in one conversation as read. */
export async function messagesMarkRead(env, session, { url, params, request, body: parsedBody } = {}) {
  if (!canMessage(session)) return fail('Forbidden: messaging access required.', 403);
  const resolved = await resolveThreadConversation(env, session, { url, params, request });
  if (resolved.missing) return fail('student_id or guardian_id is required.', 400, { code: 'MISSING_CONVERSATION_ID' });
  if (resolved.error) return resolved.error;
  const gid = resolved.resolvedGuardianId;
  if (!gid) return ok({ marked_read: 0 });
  const r = await run(env.DB,
    `UPDATE message_log SET is_read=1 WHERE guardian_id=? AND direction='in' AND COALESCE(is_read,0)=0`, gid);
  return ok({ marked_read: r?.meta?.changes ?? 0, guardian_id: gid });
}

async function storeMessageFile(env, session, file, kind = 'message') {
  const ct = String(file.type || '').split(';')[0].trim().toLowerCase();
  if (!IMG_TYPES.has(ct)) return { error: `Invalid image type. Allowed: JPEG, PNG, WEBP, GIF.` };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) return { error: 'Empty file.' };
  if (bytes.length > MAX_IMG) return { error: `Image too large (max ${Math.round(MAX_IMG/1024)} KiB).` };
  const v = validateUpload(env, ct, bytes.length);
  if (v.error) return { error: v.error };
  const key = safeKey(kind, session?.uid || 'msg', file.name || 'image');
  await putFile(env, key, bytes, v.contentType, { uploaded_by: session?.uid ?? null });
  return { ok: true, key, bytes, contentType: v.contentType, name: file.name || 'image', size: bytes.length };
}

export async function messagesSend(env, session, { request, url, body: parsedBody } = {}) {
  if (!canMessage(session)) return fail('Forbidden: messaging access required.', 403);
  let b = (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) ? { ...parsedBody } : {};
  let uploadFile = null;
  let parseError = false;
  const ctype = String(request?.headers?.get('content-type') || '');
  if (ctype.includes('multipart/form-data')) {
    let form; try { form = await request.formData(); } catch { return fail('Invalid form data.'); }
    b = {
      student_id: form.get('student_id') ?? form.get('student_db_id') ?? form.get('id'),
      guardian_id: form.get('guardian_id') ?? form.get('guardianId'),
      message: form.get('message') || form.get('text') || '',
      file_key: form.get('file_key'),
    };
    const f = form.get('attachment') || form.get('file') || form.get('photo');
    if (f && typeof f !== 'string') uploadFile = f;
  } else if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody) || !Object.keys(parsedBody).length) {
    // Read from request only when no usable pre-parsed body provided (legacy.js may consume the stream)
    try { const j = await request.json(); if (j && typeof j === 'object') b = j; } catch { parseError = true; }
  }
  // SECURITY: never trust arbitrary chat_id from client.
  delete b.chat_id;
  const text = String(b?.message || b?.text || '').trim();
  try { if (env.APP_KV && (posInt(b?.student_id ?? b?.student_db_id ?? b?.id) === 0 && posInt(b?.guardian_id) === 0)) await env.APP_KV.put('diag:msg:send_body', JSON.stringify({ at: Date.now(), keys: Object.keys(b||{}).slice(0,12), has_student_id: b?.student_id!=null, has_student_db_id: b?.student_db_id!=null, has_guardian_id: b?.guardian_id!=null, sid_type: typeof b?.student_id, gid_type: typeof b?.guardian_id, sid_val0: b?.student_id===0||b?.student_id==='0', ctype: ctype.slice(0,60), parseError, textLen: text.length, hasUpload: !!uploadFile }), { expirationTtl: 600 }); } catch {}

  let attachment = null;
  if (uploadFile) {
    attachment = await storeMessageFile(env, session, uploadFile, 'message');
    if (attachment.error) return fail(attachment.error, 422);
  } else if (b?.file_key) {
    // Only allow keys previously stored in our files table? getFile validates existence.
    const f = await getFile(env, String(b.file_key));
    if (!f) return fail('Attachment not found.', 404);
    const ct = String(f.contentType || '').split(';')[0].toLowerCase();
    if (!IMG_TYPES.has(ct)) return fail('Invalid attachment type.', 422);
    attachment = { ok: true, key: String(b.file_key), bytes: f.bytes, contentType: ct, name: String(b.file_key).split('/').pop(), size: f.bytes.length };
  }
  if (!text && !attachment) return fail('message or image attachment is required.');

  const resolved = await resolveMessageTarget(env, session, {
    student_id: b?.student_id ?? b?.student_db_id ?? b?.id,
    guardian_id: b?.guardian_id ?? b?.guardianId,
  });
  if (resolved.error) return resolved.error;
  const target = resolved.target;

  // Lightweight duplicate prevention: reject identical outbound to same guardian within 20s (no schema change).
  try {
    const dup = await one(env.DB,
      `SELECT id, status, telegram_message_id, attachment_url, message_type FROM message_log
        WHERE guardian_id=? AND direction='out' AND COALESCE(original_message,'')=? AND COALESCE(message_type,'text')=?
          AND created_at >= datetime('now','-20 seconds')
        ORDER BY id DESC LIMIT 1`,
      target.guardian_id, text, attachment ? 'image' : 'text');
    if (dup && dup.status === 'sent') {
      return ok({ sent: true, duplicate: true, telegram_message_id: dup.telegram_message_id || null, attachment_url: dup.attachment_url || null, message_type: dup.message_type || (attachment ? 'image' : 'text') });
    }
  } catch {}

  let tgRes;
  if (attachment) {
    tgRes = await telegramApiMultipart(env, 'sendPhoto', {
      chat_id: target.chat_id,
      caption: text || undefined,
    }, { field: 'photo', filename: attachment.name || 'image.jpg', contentType: attachment.contentType, bytes: attachment.bytes });
  } else {
    tgRes = await telegramApi(env, 'sendMessage', { chat_id: target.chat_id, text });
  }
  const sent = !!tgRes?.ok;
  const sendError = sent ? null : String(tgRes?.description || tgRes?.error || tgRes?.ok === false && JSON.stringify(tgRes).slice(0,200) || 'unknown');
  const telegramMessageId = tgRes?.result?.message_id ? String(tgRes.result.message_id) : null;
  const fileKey = attachment?.key || null;
  const attachmentUrl = fileKey ? `/api/files/${fileKey}` : null;
  try {
    await run(env.DB,
      `INSERT INTO message_log
        (guardian_id, student_id, chat_id, direction, sender_user_id, sender_role, original_message, processed_message, status, message_type,
         attachment_url, attachment_name, attachment_size, mime_type, file_key, telegram_message_id, send_error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      target.guardian_id, target.student_id || posInt(b?.student_id ?? b?.student_db_id) || null, target.chat_id, 'out', session.uid || null, session.role || null,
      text, text, sent ? 'sent' : 'failed', attachment ? 'image' : 'text',
      attachmentUrl, attachment?.name || null, attachment?.size || null, attachment?.contentType || null, fileKey, telegramMessageId, sendError);
  } catch (e) {
    try {
      await run(env.DB,
        `INSERT INTO message_log (guardian_id, original_message, processed_message, status, message_type, attachment_url, attachment_name, attachment_size, mime_type)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        target.guardian_id, text, text, sent ? 'sent' : 'failed', attachment ? 'image' : 'text',
        attachmentUrl, attachment?.name || null, attachment?.size || null, attachment?.contentType || null);
    } catch {}
  }
  if (!sent) return fail(`Telegram delivery failed: ${sendError}`, 502, { code: 'TELEGRAM_SEND_FAILED', telegram: { ok: false, description: tgRes?.description || null, error_code: tgRes?.error_code || null } });
  return ok({ sent: true, telegram_message_id: telegramMessageId, attachment_url: attachmentUrl, message_type: attachment ? 'image' : 'text' });
}



/** Incoming Telegram message persistence (webhook). `update` is a Telegram update. */
export async function persistIncomingTelegramMessage(env, update) {
  const m = update?.message || update?.edited_message;
  if (!m || typeof m !== 'object') return { handled: false };
  const chat = m.chat || {};
  if (chat.type !== 'private') return { handled: false, ignored: 'not_private' };
  const chatId = String(chat.id ?? '');
  if (!chatId) return { handled: false };
  const text = typeof m.text === 'string' ? m.text : (typeof m.caption === 'string' ? m.caption : '');
  // /start is handled by the linking flow
  if (text.trim().toLowerCase().startsWith('/start')) return { handled: false, start: true };

  // Idempotency on Telegram update/message for incoming persistence
  const msgKey = String(m.message_id || '');
  if (update?.update_id != null) {
    const seen = await one(env.DB, 'SELECT id FROM message_log WHERE telegram_update_id=? LIMIT 1', String(update.update_id));
    if (seen) return { handled: true, duplicate: true };
  }

  const guardian = await one(env.DB,
    `SELECT g.id AS guardian_id, g.full_name, g.telegram_status, sg.student_id
       FROM guardians g LEFT JOIN student_guardians sg ON sg.guardian_id=g.id
      WHERE g.telegram_chat_id=? ORDER BY sg.is_primary DESC, sg.id ASC LIMIT 1`, chatId);
  if (!guardian) return { handled: true, ignored: 'unlinked_chat' };

  let attachment = null;
  let messageType = 'text';
  const photos = Array.isArray(m.photo) ? m.photo : [];
  if (photos.length) {
    messageType = 'image';
    const best = photos[photos.length - 1];
    if (best?.file_id) {
      const dl = await telegramDownloadFile(env, best.file_id);
      if (dl?.ok && dl.bytes?.length) {
        const ct = String(dl.contentType || 'image/jpeg').split(';')[0].toLowerCase();
        const safeCt = IMG_TYPES.has(ct) ? ct : 'image/jpeg';
        if (dl.bytes.length <= MAX_IMG) {
          const key = safeKey('message-in', guardian.guardian_id, `tg-${msgKey || Date.now()}.jpg`);
          try {
            await putFile(env, key, dl.bytes, safeCt, { uploaded_by: null, source: 'telegram' });
            attachment = { key, url: `/api/files/${key}`, name: key.split('/').pop(), size: dl.bytes.length, contentType: safeCt };
          } catch {}
        }
      }
    }
  }

  const body = String(text || '').trim();
  if (!body && !attachment) return { handled: true, ignored: 'empty' };
  // status CHECK constraints in production may only allow sent/failed; direction distinguishes inbound.
  const inStatus = 'sent';
  try {
    await run(env.DB,
      `INSERT INTO message_log
        (guardian_id, student_id, chat_id, direction, sender_role, original_message, processed_message, status, message_type,
         attachment_url, attachment_name, attachment_size, mime_type, file_key, telegram_message_id, telegram_update_id, is_read)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      guardian.guardian_id, guardian.student_id || null, chatId, 'in', 'Guardian',
      body, body, inStatus, messageType,
      attachment?.url || null, attachment?.name || null, attachment?.size || null, attachment?.contentType || null, attachment?.key || null,
      msgKey || null, update?.update_id != null ? String(update.update_id) : null, 0);
  } catch (e) {
    // Fallback for schema variants missing newer columns
    await run(env.DB,
      `INSERT INTO message_log (guardian_id, original_message, processed_message, status, message_type, attachment_url, attachment_name, attachment_size, mime_type)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      guardian.guardian_id, body, body, 'sent', messageType,
      attachment?.url || null, attachment?.name || null, attachment?.size || null, attachment?.contentType || null);
  }
  return { handled: true, persisted: true, guardian_id: guardian.guardian_id, message_type: messageType };
}

// ---------------------------------------------------------------------------
// ADMIN UNSEND-FOR-EVERYONE (Messenger-style)
// message_log is the conversation-message table (NOT message_log-only-telegram;
// `message_log` here = in-app conversation messages; Telegram recall NOT implemented).
// Soft-delete: original_message/processed_message retained server-side for audit
// but NEVER returned to participants once unsent; conversation shows
// `You unsent a message.`. `message_log.status` CHECK('sent','failed') untouched.
// ---------------------------------------------------------------------------
export const UNSENT_MESSAGE_TEXT = 'You unsent a message.';

export async function messageUnsend(env, session, { request, body, params } = {}) {
  // Server-side Admin authorization (never trust client role)
  if (!session || session.role !== 'Administrator') return fail('Forbidden: Administrator unsend required.', 403, { code: 'ADMIN_REQUIRED' });

  let b = (body && typeof body === 'object') ? body : {};
  if (!Object.keys(b).length && request) { try { if (String(request.headers?.get('content-type') || '').includes('application/json')) b = await request.clone().json(); } catch {} }
  if (params) b = { ...b, message_id: b.message_id ?? params.message_id ?? params.id };
  const messageId = posInt(b.message_id ?? b.id);
  // Invalid IDs rejected
  if (!messageId) return fail('message_id is required.', 400, { code: 'INVALID_MESSAGE_ID' });

  // Load the target message (safe parameterized SQL)
  const msg = await one(env.DB,
    `SELECT id, guardian_id, chat_id, student_id, sender_role, sender_user_id, direction,
            original_message, processed_message, status, message_type, unsent_at
       FROM message_log WHERE id = ?`, messageId);
  if (!msg) return fail('Message not found.', 404, { code: 'MESSAGE_NOT_FOUND' });

  // Only Admin-sent OUTGOING messages can be unsent for everyone; unauthorized roles cannot unsend Admin messages.
  if (String(msg.sender_role || '') !== 'Administrator') return fail('Only Admin-sent messages can be unsent.', 403, { code: 'NOT_ADMIN_SENT' });
  if (msg.direction && String(msg.direction) === 'in') return fail('Only outgoing Admin messages can be unsent.', 403, { code: 'NOT_ADMIN_SENT' });

  // Conversation ownership validation: caller-provided conversation must match THIS message's conversation.
  // In this schema conversation identity = guardian_id (numeric); chat_id also accepted for inbound match.
  const msgConvGuardian = msg.guardian_id != null ? Number(msg.guardian_id) : null;
  const conversationId = b.conversation_id ?? b.guardian_id ?? b.chat_id ?? (params && (params.conversation_id ?? params.guardian_id)) ?? null;
  if (conversationId != null && conversationId !== '') {
    const asNum = Number(conversationId);
    const matchGuardianNum = Number.isFinite(asNum) && msgConvGuardian != null && asNum === msgConvGuardian;
    const matchGuardianStr = msgConvGuardian != null && String(conversationId) === String(msgConvGuardian);
    const matchChat = msg.chat_id != null && String(conversationId) === String(msg.chat_id);
    // Cross-conversation deletion is rejected
    if (!(matchGuardianNum || matchGuardianStr || matchChat)) return fail('Conversation mismatch.', 403, { code: 'CROSS_CONVERSATION_REJECTED' });
  }

  // Idempotent: repeated unsend is safe
  if (msg.unsent_at) {
    return ok({ message_id: msg.id, conversation_id: msgConvGuardian ?? msg.chat_id, already_unsent: true, unsent_at: msg.unsent_at, text: UNSENT_MESSAGE_TEXT });
  }

  await run(env.DB,
    `UPDATE message_log SET unsent_at=CURRENT_TIMESTAMP, unsent_by=?, unsend_action='unsend_for_everyone' WHERE id=?`,
    session.uid, messageId);
  const row = await one(env.DB, `SELECT id, unsent_at, unsent_by, unsend_action FROM message_log WHERE id=?`, messageId);

  // Internal audit record (best-effort; preserves original for audit server-side, not exposed)
  try {
    await run(env.DB,
      `INSERT INTO message_unsend_audit (message_id, conversation_id, admin_id, action, created_at) VALUES (?,?,?,?,CURRENT_TIMESTAMP)`,
      messageId, msgConvGuardian != null ? String(msgConvGuardian) : (msg.chat_id != null ? String(msg.chat_id) : null), session.uid, 'unsend_for_everyone');
  } catch {}

  return ok({
    message_id: msg.id,
    conversation_id: msgConvGuardian ?? msg.chat_id,
    unsent_at: row?.unsent_at, unsent_by: row?.unsent_by, unsend_action: 'unsend_for_everyone',
    already_unsent: false, text: UNSENT_MESSAGE_TEXT,
  });
}

