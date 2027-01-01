import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(import.meta.dirname, '../site/js/students/import-admin.js'), 'utf8');

test('empty workbook is not classified as Import Failed', () => {
  assert.ok(src.includes('var isNoRecords = imported === 0 && skipped === 0 && failed === 0 && errorCount === 0 && total === 0;'));
  assert.ok(src.includes("headerTitle = 'No Students to Import';"));
});
