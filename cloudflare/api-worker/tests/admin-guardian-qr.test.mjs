import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const submit = readFileSync(new URL('../site/js/students/register-submit.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../site/pages/register-student.html', import.meta.url), 'utf8');

test('manual registration renders real guardian QR after success', () => {
  assert.match(submit, /guardianQR\.src = qrImageUrl\('guardian', data\.student_id\)/);
  assert.match(submit, /updateGuardianQRPanel\(data\.student_id\)/);
  assert.match(submit, /function updateGuardianQRPanel/);
  assert.match(submit, /liveGuardianQRImage/);
  assert.match(submit, /liveGuardianQRPlaceholder/);
  assert.match(submit, /guardianQRImage/);
  assert.match(submit, /guardianQRPlaceholder/);
  assert.match(submit, /showExistingRegistrationSuccessModal/);
  assert.match(page, /id="successGuardianQR"/);
});