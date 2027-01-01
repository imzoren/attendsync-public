import test from 'node:test';
import assert from 'node:assert/strict';

// Pure parsing/validation logic used by QR/Telegram flows (no D1/worker runtime required)

test('Telegram /start event parsing: accepts valid private /start token, rejects invalid', async () => {
  const { toPendingEvent } = await import('../src/handlers/integrations.js');
  const ok = toPendingEvent({ update_id: 1, message: { chat: { type: 'private', id: 123, first_name: 'A', username: 'a' }, text: '/start AbCdEfGhIjKlMnOpQrSt' } });
  assert.ok(ok);
  assert.equal(ok.chat_id, '123');
  assert.equal(ok.token, 'AbCdEfGhIjKlMnOpQrSt');

  assert.equal(toPendingEvent({ update_id: 2, message: { chat: { type: 'group', id: 1 }, text: '/start AbCdEfGhIjKlMnOpQrSt' } }), null);
  assert.equal(toPendingEvent({ update_id: 3, message: { chat: { type: 'private', id: 1 }, text: '/start short' } }), null);
  assert.equal(toPendingEvent({ update_id: 4, message: { chat: { type: 'private', id: 1 }, text: 'hello' } }), null);
  assert.equal(toPendingEvent({ update_id: 5, message: { chat: { type: 'private', id: 1 }, text: '/start abcdefghijklmnop<script>' } }), null);
});

test('Student QR JPEG filename: includes sanitized student full name + student ID, .jpg', async () => {
  // Mirrors qr.js studentQrJpegFilename contract (student downloads must NOT be guardian/generic)
  function sanitizeFilenamePart(value, fallback) {
    const s = String(value == null ? '' : value).replace(/\s+/g, '_').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    return s || fallback;
  }
  function getStudentDisplayName(student) {
    if (!student || typeof student !== 'object') return '';
    const direct = String(student.full_name || student.student_name || '').trim();
    if (direct) return direct;
    return [student.first_name, student.middle_name, student.last_name, student.suffix].map(v => String(v == null ? '' : v).trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }
  function studentQrJpegFilename(student) {
    const sidRaw = student && (student.student_id != null ? student.student_id : (student.school_id != null ? student.school_id : student.id));
    const sid = sanitizeFilenamePart(sidRaw, 'UNKNOWN_ID');
    const name = sanitizeFilenamePart(getStudentDisplayName(student), 'STUDENT');
    return `${name}_${sid}_QR.jpg`;
  }
  assert.equal(studentQrJpegFilename({ full_name: 'Juan Dela Cruz', student_id: '2026-00125' }), 'Juan_Dela_Cruz_2026-00125_QR.jpg');
  assert.equal(studentQrJpegFilename({ first_name: 'Ana', middle_name: 'B', last_name: 'Santos', student_id: 'S-2' }), 'Ana_B_Santos_S-2_QR.jpg');
  assert.equal(studentQrJpegFilename({ first_name: 'A/B', last_name: 'Name:Bad', student_id: 'ID/1' }), 'A_B_Name_Bad_ID_1_QR.jpg');
  assert.match(studentQrJpegFilename({ full_name: 'X', student_id: '1' }), /_QR\.jpg$/);
  // Student download must not use guardian-download prefix patterns (separate feature)
  assert.ok(!/^guardian(_registration)?_/i.test(studentQrJpegFilename({ full_name: 'Ana Santos', student_id: '1' })));
  assert.ok(studentQrJpegFilename({ full_name: '', student_id: '1' }).startsWith('STUDENT_'));
});

test('Guardian registration token format contract: <id>.<hmac-signature> required', async () => {
  const { resolveGuardianRegistrationToken } = await import('../src/guardian.js');
  const env = { DB: {}, GUARDIAN_REGISTRATION_SECRET: 'test-secret-12345678901234567890' };
  const bad = await resolveGuardianRegistrationToken(env, 'not-a-token');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'invalid');
  const bad2 = await resolveGuardianRegistrationToken(env, '12.short');
  assert.equal(bad2.ok, false);
  assert.equal(bad2.error, 'invalid');
});

test('Student QR scan payload normalization: accepts raw id or JSON wrapper (server behavior contract)', async () => {
  // Mirrors attendanceScan payload parsing
  function normalize(rawInput) {
    const raw = String(rawInput ?? '').trim();
    let code = raw;
    if (raw.startsWith('{')) {
      try { const j = JSON.parse(raw); code = String(j.student_id || j.studentId || raw).trim(); } catch {}
    }
    return code;
  }
  assert.equal(normalize('2026-001'), '2026-001');
  assert.equal(normalize('{"student_id":"2026-001"}'), '2026-001');
  assert.equal(normalize('{"studentId":"S1"}'), 'S1');
  assert.equal(normalize('{"x":1}'), '{"x":1}');
  assert.equal(normalize(''), '');
});
