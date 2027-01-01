/**
 * Teacher approval authorization tests (critical-findings remediation Phase 3).
 * Mock DB routing by SQL shape. Verifies server-side grade/section forcing
 * for Teacher submissions, cross-class edit refusal, Admin passthrough, and
 * that Teachers cannot approve (requireAdmin).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalCreate, approvalApprove } from '../src/handlers/workflow.js';

function fakeDb({ studentsById = {} } = {}) {
  const captured = { inserts: [] };
  const route = (sql, args) => {
    if (/SELECT grade, section FROM students WHERE id/.test(sql) || /SELECT id FROM students WHERE id/.test(sql)) {
      const row = studentsById[args[0]];
      return { first: row || null, allRows: [] };
    }
    if (/FROM approval_requests WHERE status/.test(sql)) return { first: null, allRows: [] };
    if (/SELECT id FROM users WHERE role = 'Administrator'/.test(sql)) return { first: null, allRows: [{ id: 1 }] };
    if (/SELECT \* FROM approval_requests/.test(sql)) return { first: null, allRows: [] };
    return { first: null, allRows: [] };
  };
  const prepare = (sql) => ({
    bind(...args) {
      const r = route(sql, args);
      return {
        async first() { return r.first; },
        async all() { return { results: r.allRows }; },
        async run() {
          if (/INSERT INTO approval_requests/.test(sql)) captured.inserts.push({ sql, args, id: 77 });
          return { success: true, meta: { changes: 1, last_row_id: 77 } };
        },
      };
    },
    async run() { return { success: true, meta: { changes: 1, last_row_id: 77 } }; },
    async all() { return { results: route(sql, []).allRows }; },
    async first() { return route(sql, []).first; },
  });
  // approvalCreate ends with SELECT * FROM approval_requests WHERE id=? via one()
  const db = {
    prepare,
    captured,
  };
  return db;
}
function req(body) {
  return new Request('https://x/api/approvals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
const validReg = (over = {}) => ({
  school_id: 'ASNHS-2026-10001', first_name: 'Kid', last_name: 'Test', gender: 'Male',
  guardian_name: 'Parent Test', guardian_relationship: 'Mother', guardian_contact: '09170000000', ...over,
});
const TEACHER = { uid: 2, role: 'Teacher', grade: '7', section: 'A' };
const ADMIN = { uid: 1, role: 'Administrator' };

test('teacher register: client grade/section is FORCED to session class', async () => {
  const db = fakeDb();
  const env = { DB: db };
  const res = await approvalCreate(env, TEACHER, { request: req({ request_type: 'register', request_data: validReg({ grade: '12', section: 'Z' }) }) });
  assert.equal(res.status, 201);
  const stored = JSON.parse(db.captured.inserts[0].args[6]);
  assert.equal(stored.grade, '7');
  assert.equal(stored.section, 'A');
});

test('teacher batch register: every item forced to session class', async () => {
  const db = fakeDb();
  const env = { DB: db };
  const res = await approvalCreate(env, TEACHER, { request: req({ request_type: 'register', is_batch: 1, request_data: [validReg({ grade: '9', section: 'Q' }), validReg({ school_id: 'ASNHS-2026-10002', grade: '10', section: 'W' })] }) });
  assert.equal(res.status, 201);
  const stored = JSON.parse(db.captured.inserts[0].args[6]);
  assert.ok(stored.every((i) => i.grade === '7' && i.section === 'A'));
});

test('admin register: client grade/section preserved', async () => {
  const db = fakeDb();
  const env = { DB: db };
  const res = await approvalCreate(env, ADMIN, { request: req({ request_type: 'register', request_data: validReg({ grade: '12', section: 'Z' }) }) });
  assert.equal(res.status, 201);
  const stored = JSON.parse(db.captured.inserts[0].args[6]);
  assert.equal(stored.grade, '12');
  assert.equal(stored.section, 'Z');
});

test('teacher edit of another class student is refused (403)', async () => {
  const db = fakeDb({ studentsById: { 55: { id: 55, grade: '9', section: 'B' } } });
  const env = { DB: db };
  const res = await approvalCreate(env, TEACHER, { request: req({ request_type: 'edit', student_id: 55, request_data: { first_name: 'Changed' } }) });
  assert.equal(res.status, 403);
  assert.equal(db.captured.inserts.length, 0);
});

test('teacher edit of own-class student succeeds; smuggled class change neutralized', async () => {
  const db = fakeDb({ studentsById: { 56: { id: 56, grade: '7', section: 'A' } } });
  const env = { DB: db };
  const res = await approvalCreate(env, TEACHER, { request: req({ request_type: 'edit', student_id: 56, request_data: { first_name: 'Changed', grade: '12', section: 'Z' } }) });
  assert.equal(res.status, 201);
  const stored = JSON.parse(db.captured.inserts[0].args[6]);
  assert.equal(stored.grade, '7');
  assert.equal(stored.section, 'A');
});

test('teacher without class assignment cannot submit (403)', async () => {
  const db = fakeDb();
  const env = { DB: db };
  const res = await approvalCreate(env, { uid: 3, role: 'Teacher', grade: null, section: null }, { request: req({ request_type: 'register', request_data: validReg() }) });
  assert.equal(res.status, 403);
});

test('teacher cannot approve requests (admin-only)', async () => {
  const db = fakeDb();
  const env = { DB: db };
  const res = await approvalApprove(env, TEACHER, { params: { id: 77 }, request: req({}) });
  assert.equal(res.status, 403);
});
