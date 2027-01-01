/**
 * Authorization scope regressions for student-addressed risk / learner-status
 * endpoints. Fast mock-D1 tests (no Worker, no network).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  riskStudentGet, riskAlerts, riskInterventionsList, riskInterventionCreate, riskInterventionUpdate, learnerStatusGet,
} from '../src/handlers/workflow.js';

function mockDb({ student = null, alerts = [], interventions = [] } = {}) {
  const log = [];
  return {
    log,
    prepare(sql) {
      return {
        _sql: sql, _binds: [],
        bind(...b) { this._binds = b; return this; },
        async first() {
          log.push({ op: 'first', sql, binds: this._binds });
          if (/FROM students WHERE id = \?/i.test(sql)) return student;
          return null;
        },
        async all() {
          log.push({ op: 'all', sql, binds: this._binds });
          if (/FROM risk_alerts/i.test(sql)) return { results: alerts };
          if (/FROM risk_interventions i/i.test(sql)) return { results: interventions };
          return { results: [] };
        },
        async run() {
          log.push({ op: 'run', sql, binds: this._binds });
          return { meta: { changes: 1, last_row_id: 1 } };
        },
      };
    },
  };
}

const TEACHER = { role: 'Teacher', grade: '7', section: 'A', uid: 108 };
const ADMIN = { role: 'Administrator', uid: 107 };

test('riskStudentGet: teacher cannot read another class, admin may address any existing student', async () => {
  const cross = await riskStudentGet({ DB: mockDb({ student: { grade: '8', section: 'B' } }) }, TEACHER, { params: { id: '99' } });
  assert.equal(cross.status, 403);
  const missing = await riskStudentGet({ DB: mockDb({ student: null }) }, ADMIN, { params: { id: '99' } });
  assert.equal(missing.status, 404);
  const bad = await riskStudentGet({ DB: mockDb({ student: null }) }, ADMIN, { params: { id: 'not-a-number' } });
  assert.equal(bad.status, 400);
});

test('riskAlerts: teacher query is scoped to their class, admin is not', async () => {
  const tdb = mockDb();
  await riskAlerts({ DB: tdb }, TEACHER, { url: new URL('https://x/api/risk/alerts') });
  const tBinds = tdb.log.find((x) => x.op === 'all' && /FROM risk_alerts/i.test(x.sql))?.binds || [];
  assert.ok(tBinds.includes('7') && tBinds.includes('A'), 'teacher grade/section bound');

  const adb = mockDb();
  await riskAlerts({ DB: adb }, ADMIN, { url: new URL('https://x/api/risk/alerts') });
  const aBinds = adb.log.find((x) => x.op === 'all' && /FROM risk_alerts/i.test(x.sql))?.binds || [];
  assert.deepEqual(aBinds, ['active']);
});

test('riskInterventionsList: teacher is scoped, admin is not', async () => {
  const tdb = mockDb();
  await riskInterventionsList({ DB: tdb }, TEACHER, { url: new URL('https://x/api/risk/interventions') });
  const tBinds = tdb.log.find((x) => x.op === 'all' && /FROM risk_interventions i/i.test(x.sql))?.binds || [];
  assert.ok(tBinds.includes('7') && tBinds.includes('A'));

  const adb = mockDb();
  await riskInterventionsList({ DB: adb }, ADMIN, { url: new URL('https://x/api/risk/interventions') });
  const aBinds = adb.log.find((x) => x.op === 'all' && /FROM risk_interventions i/i.test(x.sql))?.binds || [];
  assert.deepEqual(aBinds, []);
});

test('riskInterventionCreate: cross-class teacher is refused before any INSERT', async () => {
  const db = mockDb({ student: { grade: '8', section: 'B' } });
  const res = await riskInterventionCreate({ DB: db }, TEACHER, { request: new Request('https://x/api/risk/interventions', { method: 'POST', body: JSON.stringify({ student_id: 99, reason: 'test' }) }) });
  assert.equal(res.status, 403);
  assert.equal(db.log.filter((x) => x.op === 'run').length, 0);
});

test('riskInterventionUpdate: cross-class teacher is refused before any UPDATE', async () => {
  const db = mockDb({ student: { grade: '8', section: 'B' } });
  db.prepare = ((orig) => (sql) => {
    const stmt = orig(sql);
    if (/FROM risk_interventions WHERE id = \?/i.test(sql)) stmt.first = async () => ({ id: 5, student_id: 99, status: 'open' });
    return stmt;
  })(db.prepare);
  const res = await riskInterventionUpdate({ DB: db }, TEACHER, { params: { id: '5' }, request: new Request('https://x/api/risk/interventions/5', { method: 'PUT', body: JSON.stringify({ status: 'resolved' }) }) });
  assert.equal(res.status, 403);
  assert.equal(db.log.filter((x) => x.op === 'run').length, 0);
});

test('learnerStatusGet: teacher cannot read another class; own class succeeds', async () => {
  const cross = await learnerStatusGet({ DB: mockDb({ student: { grade: '8', section: 'B' } }) }, TEACHER, { params: { id: '99' } });
  assert.equal(cross.status, 403);
  const own = await learnerStatusGet({ DB: mockDb({ student: { grade: '7', section: 'A' } }) }, TEACHER, { params: { id: '99' } });
  assert.equal(own.status, 200);
});
