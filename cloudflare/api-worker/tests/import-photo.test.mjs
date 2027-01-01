import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhotoFileName } from '../src/handlers/reports.js';

test('normalizePhotoFileName strips webkitdirectory prefixes', () => {
  assert.equal(normalizePhotoFileName('ASNHS-2026-9001.png'), 'ASNHS-2026-9001.png');
  assert.equal(normalizePhotoFileName('photodir/ASNHS-2026-9001.png'), 'ASNHS-2026-9001.png');
  assert.equal(normalizePhotoFileName('C:\\photos\\ASNHS-2026-9001.png'), 'ASNHS-2026-9001.png');
});
