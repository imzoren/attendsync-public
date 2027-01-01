import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const branding = readFileSync('site/js/settings/school-branding.js', 'utf8');
const telegram = readFileSync('site/js/settings/telegram.js', 'utf8');

test('school branding prevents duplicate initialization', () => {
  assert.match(branding, /window\.__attendSyncSchoolBrandingInitialized/);
});

test('school branding skips periodic fetches while hidden', () => {
  assert.match(branding, /if \(document\.hidden\) return;/);
});

test('school branding stores and clears its interval handle', () => {
  assert.match(branding, /window\._schoolBrandingInterval/);
  assert.match(branding, /clearInterval\(window\._schoolBrandingInterval\)/);
});

test('telegram pending-student polling uses 30 seconds', () => {
  assert.match(telegram, /}, 30000\);/);
});

test('telegram polling stops on successful link', () => {
  assert.match(telegram, /stopPendingStudentPolling\(\);/);
});

test('telegram modal close stops pending polling', () => {
  const closeStart = telegram.indexOf('function closeManualMessageModal');
  assert.ok(closeStart >= 0);
  const closeBlock = telegram.slice(closeStart, closeStart + 300);
  assert.match(closeBlock, /stopPendingStudentPolling\(\)/);
});
