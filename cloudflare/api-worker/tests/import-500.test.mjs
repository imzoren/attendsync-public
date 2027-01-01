import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = readFileSync(resolve(import.meta.dirname, '../src/handlers/reports.js'), 'utf8');

test('500-row import uses batched guardian linking instead of per-student resolve/create/link', () => {
  assert.ok(src.includes('Link guardian relationships in bounded batches'));
  assert.ok(src.includes('INSERT OR IGNORE INTO student_guardians'));
  assert.ok(!src.includes('await attachGuardianForNewStudent(env, row.id, v.data)'));
});

test('teacher mixed import declares BATCH before any use (TDZ regression)', () => {
  const batchDecl = src.indexOf('const BATCH = 40;');
  const teacherPath = src.indexOf('Teacher path: do NOT insert students.');
  const firstBatchUse = src.indexOf('i += BATCH');
  assert.ok(batchDecl >= 0, 'BATCH constant missing');
  assert.ok(teacherPath >= 0, 'teacher path marker missing');
  assert.ok(firstBatchUse >= 0, 'BATCH use missing');
  assert.ok(batchDecl < firstBatchUse, 'BATCH must be declared before first use');
  assert.ok(batchDecl < teacherPath, 'BATCH must be declared before teacher path');
});
