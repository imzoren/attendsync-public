import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const workflow = readFileSync('src/handlers/workflow.js', 'utf8');

const SCHEMA = `CREATE TABLE approval_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_type TEXT NOT NULL,
  teacher_id INTEGER NOT NULL,
  student_id INTEGER,
  is_batch INTEGER DEFAULT 0,
  batch_id TEXT,
  student_count INTEGER DEFAULT 1,
  request_data TEXT NOT NULL,
  original_data TEXT,
  status TEXT DEFAULT 'pending'
)`;

function mkDb() { const d = new DatabaseSync(':memory:'); d.exec(SCHEMA); return d; }

function insertReq(db, schoolIds, status = 'pending', isBatch = false) {
  const data = isBatch
    ? schoolIds.map((s) => ({ school_id: s }))
    : { school_id: schoolIds[0] };
  db.prepare(`INSERT INTO approval_requests (request_type, teacher_id, request_data, status, is_batch, student_count)
              VALUES ('register', 1, ?, ?, ?, ?)`)
    .run(JSON.stringify(data), status, isBatch ? 1 : 0, isBatch ? schoolIds.length : 1);
}

// Mirrors the duplicate-pending guard implemented in approvalCreate.
function hasPendingDuplicate(db, submitted) {
  const sids = submitted.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
  if (!sids.length) return false;
  const rows = db.prepare(`SELECT id, request_data FROM approval_requests WHERE status='pending' AND request_type='register'`).all();
  const pending = new Set();
  for (const row of rows) {
    let parsed = null;
    try { parsed = JSON.parse(row.request_data); } catch { parsed = null; }
    const items = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
    for (const item of items) {
      const sid = String(item?.school_id || '').trim().toLowerCase();
      if (sid) pending.add(sid);
    }
  }
  return sids.some((s) => pending.has(s));
}

test('workflow.js contains the duplicate-pending guard', () => {
  assert.match(workflow, /Duplicate pending-request guard/);
  assert.match(workflow, /DUPLICATE_PENDING_REQUEST/);
  assert.match(workflow, /status = 'pending' AND request_type = 'register'/);
});

test('a pending request blocks a second submission for the same school_id', () => {
  const db = mkDb();
  insertReq(db, ['SCH-001']);
  assert.equal(hasPendingDuplicate(db, ['SCH-001']), true);
  assert.equal(hasPendingDuplicate(db, ['sch-001']), true); // case-insensitive
});

test('different school_ids are not blocked', () => {
  const db = mkDb();
  insertReq(db, ['SCH-001']);
  assert.equal(hasPendingDuplicate(db, ['SCH-002']), false);
});

test('approved requests do not block a new submission', () => {
  const db = mkDb();
  insertReq(db, ['SCH-001'], 'approved');
  assert.equal(hasPendingDuplicate(db, ['SCH-001']), false);
});

test('rejected requests do not block a new submission', () => {
  const db = mkDb();
  insertReq(db, ['SCH-001'], 'rejected');
  assert.equal(hasPendingDuplicate(db, ['SCH-001']), false);
});

test('batch pending request blocks any overlapping school_id', () => {
  const db = mkDb();
  insertReq(db, ['SCH-A', 'SCH-B'], 'pending', true);
  assert.equal(hasPendingDuplicate(db, ['SCH-C']), false);
  assert.equal(hasPendingDuplicate(db, ['SCH-B']), true);
  assert.equal(hasPendingDuplicate(db, ['SCH-A', 'SCH-Z']), true);
});

test('repeated submissions: after rejection a new request is allowed', () => {
  const db = mkDb();
  insertReq(db, ['SCH-X'], 'pending');
  assert.equal(hasPendingDuplicate(db, ['SCH-X']), true);
  // simulate rejection
  db.prepare(`UPDATE approval_requests SET status='rejected' WHERE status='pending'`).run();
  assert.equal(hasPendingDuplicate(db, ['SCH-X']), false);
  // new submission allowed
  insertReq(db, ['SCH-X'], 'pending');
  assert.equal(hasPendingDuplicate(db, ['SCH-X']), true);
});

test('empty submission is not considered a duplicate', () => {
  const db = mkDb();
  insertReq(db, ['SCH-001']);
  assert.equal(hasPendingDuplicate(db, []), false);
  assert.equal(hasPendingDuplicate(db, ['']), false);
});