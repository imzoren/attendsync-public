/**
 * File storage abstraction.
 *
 * Preference: Cloudflare R2 (binding `FILES`) when the bucket is bound.
 * Fallback : D1 `files` table BLOB — documented, capped stop-gap only.
 *
 * CAPACITY ASSESSMENT (D1 fallback, required by policy before use):
 *  - SQLite/D1 stores BLOBs inline in rows; D1 caps a single value well below
 *    the SQLite theoretical max. Practical, tested cap here: 1.5 MiB per file.
 *  - D1 free/paid database size limits make this unsuitable for large photo
 *    libraries. It is a FUNCTIONAL stop-gap so the app works without R2, NOT a
 *    durable replacement. R2 (10 GiB+) is the correct target for photos.
 *  - R2 path has no such practical cap here (10 MiB app limit).
 */

export const LIMITS = {
  r2: 10 * 1024 * 1024,
  d1: 1.5 * 1024 * 1024,
};

const ALLOWED = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'application/pdf', 'text/plain', 'text/csv',
]);

export function storageKind(env) { return env.FILES ? 'r2' : 'd1'; }
export function maxBytes(env) { return LIMITS[storageKind(env)] || LIMITS.d1; }

export function safeKey(kind, id, filename) {
  const ext = (String(filename || '').match(/\.([A-Za-z0-9]{1,8})$/) || [, 'bin'])[1].toLowerCase();
  const rand = crypto.randomUUID();
  const safeId = String(id || 'misc').replace(/[^A-Za-z0-9_-]/g, '');
  return `${kind}/${safeId}/${rand}.${ext}`;
}

export function validateUpload(env, contentType, size) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED.has(ct)) return { error: `File type not allowed: ${ct || 'unknown'}` };
  const max = maxBytes(env);
  if (!size || size <= 0) return { error: 'Empty file.' };
  if (size > max) return { error: `File too large (max ${Math.round(max / 1024)} KiB on ${storageKind(env)} storage).` };
  return { contentType: ct, max };
}

export async function putFile(env, key, bytes, contentType, meta = {}) {
  if (env.FILES) {
    await env.FILES.put(key, bytes, { httpMetadata: { contentType }, customMetadata: meta });
    return;
  }
  await env.DB.prepare(
    'INSERT INTO files (key, content_type, size, data, uploaded_by, created_at) VALUES (?,?,?,?,?,CURRENT_TIMESTAMP)'
  ).bind(key, contentType, bytes.length, bytes, meta.uploaded_by ?? null).run();
}

export async function getFile(env, key) {
  // Dual-read: when R2 is bound, prefer R2 but fall back to D1 for not-yet-migrated BLOBs.
  // This preserves reads during staged D1->R2 migration. D1 data must be kept until verified.
  if (env.FILES) {
    const obj = await env.FILES.get(key);
    if (obj) return { bytes: new Uint8Array(await obj.arrayBuffer()), contentType: obj.httpMetadata?.contentType || 'application/octet-stream' };
    // fall through to D1 fallback
  }
  const row = await env.DB.prepare('SELECT content_type, data FROM files WHERE key = ?').bind(key).first();
  if (!row) return null;
  const data = row.data;
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : (ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
  return { bytes, contentType: row.content_type || 'application/octet-stream' };
}

export async function deleteFile(env, key) {
  // During migration, a key may exist in R2, D1, or both; clean both to avoid orphaned references.
  if (env.FILES) {
    await env.FILES.delete(key);
    try { await env.DB.prepare('DELETE FROM files WHERE key = ?').bind(key).run(); } catch {}
    return;
  }
  await env.DB.prepare('DELETE FROM files WHERE key = ?').bind(key).run();
}
