/**
 * Student ID allocation regression tests (fix/student-id-race).
 *
 * Runs the REAL allocator SQL against an in-memory SQLite database behind a
 * D1-shaped shim (prepare/bind/first/run/all/batch), so atomicity is proven
 * by the database engine, not by JS-side bookkeeping. Two shim instances over
 * one database simulate two Worker isolates racing.
 *
 *   node --test tests/student-id-allocation.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { allocateStudentId, allocateStudentIdBlock, peekStudentId, formatStudentId } from '../src/handlers/academic.js';

class SqliteD1 {
  constructor(db) { this.db = db; }
  prepare(sql) {
    const db = this.db;
    const stmt = {
      _binds: [],
      bind(...a) { this._binds = a; return this; },
      async first() { return db.prepare(sql).get(...this._binds) ?? null; },
      async run() {
        const r = db.prepare(sql).run(...this._binds);
        return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      },
      async all() { return { success: true, results: db.prepare(sql).all(...this._binds), meta: {} }; },
    };
    return stmt;
  }
  async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; }
}

function freshDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id TEXT NOT NULL UNIQUE,
    school_id TEXT NOT NULL UNIQUE,
    qr_code TEXT NOT NULL UNIQUE
  )`);
  return raw;
}
const insertStudent = (raw, studentId) =>
  raw.prepare('INSERT INTO students (student_id, school_id, qr_code) VALUES (?,?,?)')
    .run(studentId, `SCH-${studentId}`, `QR-${studentId.replace(/^STU-/, '')}`);
const numOf = (sid) => Number(sid.slice(-6));

test('formatStudentId preserves the STU-YYYY-NNNNNN format', () => {
  assert.equal(formatStudentId('2026', 1), 'STU-2026-000001');
  assert.equal(formatStudentId('2026', 500), 'STU-2026-000500');
});

test('sequential allocation increments from 1', async () => {
  const db = new SqliteD1(freshDb());
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000001');
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000002');
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000003');
});

test('peek does not consume: stable across calls and allocate-after-peek uses the previewed id', async () => {
  const raw = freshDb();
  insertStudent(raw, 'STU-2026-000001');
  insertStudent(raw, 'STU-2026-000002');
  const db = new SqliteD1(raw);
  const p1 = await peekStudentId(db, '2026');
  const p2 = await peekStudentId(db, '2026');
  assert.equal(p1, 'STU-2026-000003');
  assert.equal(p2, p1, 'peek must be stable and allocate nothing');
  assert.equal(await allocateStudentId(db, '2026'), p1, 'next sequential create uses the previewed id');
});

test('concurrent allocations never collide (single isolate, 50 racing claims)', async () => {
  const db = new SqliteD1(freshDb());
  const ids = await Promise.all(Array.from({ length: 50 }, () => allocateStudentId(db, '2026')));
  assert.equal(new Set(ids).size, 50, 'all 50 ids unique');
  const nums = ids.map(numOf).sort((a, b) => a - b);
  assert.deepEqual(nums, Array.from({ length: 50 }, (_, i) => i + 1), 'contiguous 1..50 with no gaps/duplicates');
});

test('concurrent allocations from two isolates (two DB handles, one database) never collide', async () => {
  const raw = freshDb();
  const isoA = new SqliteD1(raw);
  const isoB = new SqliteD1(raw);
  const jobs = [
    ...Array.from({ length: 25 }, () => allocateStudentId(isoA, '2026')),
    ...Array.from({ length: 25 }, () => allocateStudentId(isoB, '2026')),
  ];
  const ids = await Promise.all(jobs);
  assert.equal(new Set(ids).size, 50, 'no duplicates across isolates');
  assert.deepEqual(ids.map(numOf).sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
});

test('allocator self-heals when rows were inserted bypassing it (counter lag)', async () => {
  const raw = freshDb();
  const db = new SqliteD1(raw);
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000001');
  // Simulate a bulk import/manual insert that never touched the counter.
  insertStudent(raw, 'STU-2026-000900');
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000901', 'floor is MAX(existing suffix)+1');
});

test('deleted max student id is never reused', async () => {
  const raw = freshDb();
  const db = new SqliteD1(raw);
  insertStudent(raw, await allocateStudentId(db, '2026')); // 000001
  insertStudent(raw, await allocateStudentId(db, '2026')); // 000002
  const third = await allocateStudentId(db, '2026');       // 000003
  insertStudent(raw, third);
  raw.prepare('DELETE FROM students WHERE student_id = ?').run(third);
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000004', 'counter moves forward; QR ids are never recycled');
});

test('block reservation is atomic and disjoint under concurrency', async () => {
  const db = new SqliteD1(freshDb());
  const [a, b] = await Promise.all([
    allocateStudentIdBlock(db, '2026', 10),
    allocateStudentIdBlock(db, '2026', 10),
  ]);
  const range = (s) => Array.from({ length: 10 }, (_, i) => s + i);
  const all = [...range(a), ...range(b)].sort((x, y) => x - y);
  assert.deepEqual(all, Array.from({ length: 20 }, (_, i) => i + 1), 'two reserved blocks are disjoint and contiguous');
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000021', 'single allocation continues after reserved blocks');
});

test('years allocate independently', async () => {
  const db = new SqliteD1(freshDb());
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000001');
  assert.equal(await allocateStudentId(db, '2027'), 'STU-2027-000001');
  assert.equal(await allocateStudentId(db, '2026'), 'STU-2026-000002');
});
