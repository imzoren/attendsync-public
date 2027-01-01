import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ui = readFileSync(new URL('../site/js/students/register-ui.js', import.meta.url), 'utf8');
const submit = readFileSync(new URL('../site/js/students/students.js', import.meta.url), 'utf8');
const legacy = readFileSync(new URL('../src/legacy.js', import.meta.url), 'utf8');

test('guardian QR live preview uses nonfunctional backend preview, no token', () => {
  assert.match(ui, /renderPreview\(previewUrl\)/);
  assert.match(ui, /serve_qr\.php\?preview=/);
  assert.match(ui, /Preview — Not Active/);
  assert.match(legacy, /ATTENDSYNC_GUARDIAN_PREVIEW/);
  assert.doesNotMatch(ui, /\?start=/);
});

test('live guardian QR initializes automatically without external globals', () => {
  assert.match(ui, /function initLiveGuardianQR/);
  assert.match(ui, /window\.initLiveGuardianQR = initLiveGuardianQR/);
  assert.match(ui, /DOMContentLoaded', bootLiveGuardianQR/);
  assert.match(ui, /else bootLiveGuardianQR\(\)/);
  assert.match(ui, /document\.addEventListener\('pageshow', bootLiveGuardianQR\)/);
  assert.match(ui, /guardian_name/);
  assert.match(ui, /__liveGuardianBound/);
  assert.match(ui, /window\.generateLiveGuardianQR = generateLiveGuardianQR/);
});

test('preview payload covers all five live fields and ships no debug global', () => {
  // Every field the admin types must be encoded, or the QR pixels cannot change.
  assert.match(ui, /var middleName = document\.getElementById\('middle_name'\)\?\.value/);
  assert.match(ui, /var guardianNamePreview = document\.getElementById\('guardian_name'\)\?\.value\?\.trim/);
  assert.match(ui, /\['student', schoolId, firstName\.trim\(\), middleName\.trim\(\), lastName\.trim\(\), fullName, guardianNamePreview\]\.join\('\|'\)/);
  assert.match(ui, /middleName\.trim\(\) !== '' \|\| lastName\.trim\(\) !== '' \|\| guardianNamePreview !== ''/);
  // Diagnostic globals must never reach production code.
  assert.doesNotMatch(ui, /__guardianQRDebug/);
  // Clearing every field restores the initial status badge (no stale preview badge).
  assert.match(ui, /guardianIssuedEmpty/);
  assert.match(ui, /Issued after registration/);
});

test('issued QR survives reset/modal but a new edit cycle restores the preview', () => {
  // New user edits supersede the issued QR of the previous student...
  assert.match(ui, /function beginGuardianPreviewCycle/);
  assert.match(ui, /if \(window\._guardianQRGenerated\) window\._guardianQRGenerated = false;/);
  assert.match(ui, /el\.addEventListener\('input', function\(\) \{ beginGuardianPreviewCycle\(\); \}\)/);
  // ...a fresh SPA panel with no issued image must not inherit the stale flag...
  assert.match(ui, /!existingImg\.getAttribute\('src'\)/);
  // ...and "Register Another" starts a clean preview cycle.
  const submitJs = readFileSync(new URL('../site/js/students/register-submit.js', import.meta.url), 'utf8');
  assert.match(submitJs, /window\._guardianQRGenerated = false;/);
  assert.match(submitJs, /generateLiveGuardianQR\(\)/);
  // The success path itself must never clear the flag (QR survives form.reset()).
  assert.match(submit, /_guardianQRGenerated = true;/);
});

test('issued guardian QR replaces live preview with real serve_qr', () => {
  assert.match(submit, /updateLiveGuardianQRPanel/);
  assert.match(submit, /qrImageUrl\('guardian', studentId\)/);
  assert.match(submit, /Scan with Telegram to link guardian\./);
});