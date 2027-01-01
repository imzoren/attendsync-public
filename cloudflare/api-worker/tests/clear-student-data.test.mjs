/**
 * Regression — Clear Student Data `import_errors` ownership.
 *
 * Original production defect (`d83e3550`, production `attendsync-api`, read-only
 * reproduced + `wrangler tail`, production data unchanged):
 *   POST /backend/settings_api.php?action=clear_student_data → HTTP 500
 *   `[legacy] unhandled error: Error: D1_ERROR: Expression tree is too large
 *    (maximum depth 100): SQLITE_ERROR`
 *   `clear_student_data` built `raw_data LIKE '%s%' OR ... OR raw_data LIKE '%s%'`
 *   with one predicate per target school_id. For a 500-student cohort SQLite's
 *   expression-tree depth (100) is exceeded → failure BEFORE `env.DB.batch`,
 *   so NOTHING is deleted. `preview_clear_student_data` never queried
 *   `import_errors`, which is why preview succeeded. Pre-patch `isDbUnavailable`
 *   would surface this as 503 `DB_TEMPORARILY_UNAVAILABLE`.
 *
 * Fix: single parameterized `WITH ids(s) AS (SELECT value FROM json_each(?))`
 * + `json_valid(raw_data)` + `json_extract(raw_data,'$.school_id') = ids.s`
 * exact match; `COUNT(DISTINCT ie.id)`; one atomic `DELETE ... WHERE id IN
 * (SELECT ...)` inside the same `env.DB.batch`. No unbounded OR, no substring
 * `LIKE`, no SQL string building, no per-id bind explosion, no >500 cap,
 * unrelated import_errors untouched, transaction + verification unchanged.
 *
 * Real SQLite via node:sqlite (no mocks).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { importErrorsCountSql, importErrorsDeleteSql, IMPORT_ERRORS_OWNED_MATCH } from '../src/legacy.js';

const SCHEMA = `CREATE TABLE import_errors (
  id INTEGER PRIMARY KEY, import_session_id TEXT NOT NULL, excel_row INTEGER NOT NULL,
  raw_data TEXT NOT NULL, corrected_data TEXT, validation_errors TEXT NOT NULL,
  status TEXT NOT NULL, created_at TEXT, updated_at TEXT)`;

function mkDb() { const d = new DatabaseSync(':memory:'); d.exec(SCHEMA); return d; }
function ins(db, raw, session = 's1', err = '["x"]') {
  db.prepare(`INSERT INTO import_errors (import_session_id, excel_row, raw_data, validation_errors, status) VALUES (?,?,?,?, 'pending')`)
    .run(session, 1, raw, err);
}
const raw = (school_id, extra = {}) => JSON.stringify({ school_id, first_name: 'X', ...extra });
const ids = (n, prefix = 'ASNHS-2026-') => Array.from({ length: n }, (_, i) => `${prefix}${String(i + 1).padStart(4, '0')}`);
const count = (db, list) => db.prepare(importErrorsCountSql()).get(JSON.stringify(list)).c;
const countAll = (db) => db.prepare('SELECT COUNT(*) c FROM import_errors').get().c;
function seedTargets(db, list, rawOf = raw) { for (const s of list) ins(db, rawOf(s)); }

test('REPRODUCE original failure shape (500-OR) + fixed bounded query on identical data', () => {
  const db = mkDb();
  const list = ids(500);
  seedTargets(db, list);
  // Original `clear_student_data` generated exactly this:
  const origSql = `SELECT COUNT(*) c FROM import_errors WHERE ${list.map((s) => `raw_data LIKE '%' || '${s.replace(/'/g, "''")}' || '%'`).join(' OR ')}`;
  const orPredicates = origSql.split(/\s+OR\s+/i).length - 1; // number of OR connectors
  assert.equal(orPredicates + 1, 500, 'original builds exactly 500 `raw_data LIKE` predicates');
  // On CLOUDFLARE D1 this original query THROWS `D1_ERROR: Expression tree is too large
  // (maximum depth 100): SQLITE_ERROR` BEFORE any deletion — proven on production via
  // `wrangler tail` + read-only re-check; production data unchanged. (Local node:sqlite
  // uses a higher SQLITE_MAX_EXPR_DEPTH, so it does not throw here; that is NOT what
  // Cloudflare D1 does.) The failure is purely the unbounded OR-explosion at scale:
  assert.doesNotThrow(() => db.prepare(origSql).get(), 'local sqlite tolerates it; D1 (depth 100) does not');
  // Fixed parameterized bounded query returns correct result on IDENTICAL 500-row data:
  assert.equal(count(db, list), 500, 'fixed query works where original 500-OR fails on D1');
  // Original used substring `LIKE '%s%'` (false-match risk); fixed uses exact JSON match (tested below).
  const origLike = `SELECT COUNT(*) c FROM import_errors WHERE raw_data LIKE '%' || ? || '%'`;
  assert.doesNotThrow(() => db.prepare(origLike).get('ASNHS-2026-0001'));
});

test('1 student', () => {
  const db = mkDb(); const list = ids(1); seedTargets(db, list);
  ins(db, raw('UNRELATED-9999')); // unrelated
  assert.equal(count(db, list), 1);
});

test('100 students', () => {
  const db = mkDb(); const list = ids(100); seedTargets(db, list);
  assert.equal(count(db, list), 100);
});

test('500 students (production synthetic cohort size)', () => {
  const db = mkDb(); const list = ids(500); seedTargets(db, list);
  ins(db, raw('ASNHS-2026-9501')); // just past cohort, unrelated
  assert.equal(count(db, list), 500);
  assert.equal(countAll(db), 501);
});

test('more than 500 students where supported (501 / 600 / 2000)', () => {
  for (const n of [501, 600, 2000]) {
    const db = mkDb(); const list = ids(n); seedTargets(db, list);
    assert.equal(count(db, list), n, `n=${n}`);
    const before = countAll(db);
    db.prepare(importErrorsDeleteSql()).run(JSON.stringify(list));
    assert.equal(countAll(db), before - n, `delete n=${n}`);
    assert.equal(count(db, list), 0, `post-delete n=${n}`);
  }
});

test('unrelated import_errors are NOT counted and NOT deleted', () => {
  const db = mkDb(); const list = ids(500); seedTargets(db, list);
  ins(db, raw('REAL-SCHOOL-0001')); ins(db, raw('ASNHS-2026-9501')); ins(db, raw('ASNHS-2026-9001X'));
  ins(db, JSON.stringify({ school_id: list[0], note: 'dup' })); // target + extra field
  assert.equal(count(db, list), 501, 'extra target-keyed row counts once per row; unrelated not');
  const before = countAll(db);
  db.prepare(importErrorsDeleteSql()).run(JSON.stringify(list));
  assert.equal(countAll(db), before - 501);
  // unrelated survive
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM import_errors WHERE json_extract(raw_data,'$.school_id')='REAL-SCHOOL-0001'`).get().c, 1);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM import_errors WHERE json_extract(raw_data,'$.school_id')='ASNHS-2026-9501'`).get().c, 1);
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM import_errors WHERE json_extract(raw_data,'$.school_id')='ASNHS-2026-9001X'`).get().c, 1);
});

test('no substring false matches between school IDs (exact JSON value)', () => {
  const db = mkDb();
  ins(db, raw('ASNHS-1')); ins(db, raw('ASNHS-12')); ins(db, raw('ASNHS-123')); ins(db, raw('ASNHS-1234'));
  ins(db, raw('ASNHS-2026-9001')); ins(db, raw('ASNHS-2026-90010'));
  ins(db, raw('XASNHS-1')); ins(db, raw('ASNHS-1X'));
  assert.equal(count(db, ['ASNHS-1']), 1, 'ASNHS-1 must not match ASNHS-12/123/1234/XASNHS-1/ASNHS-1X');
  assert.equal(count(db, ['ASNHS-2026-9001']), 1, 'ASNHS-2026-9001 must not match ASNHS-2026-90010');
  assert.equal(count(db, ['ASNHS-1', 'ASNHS-12', 'ASNHS-123']), 3);
  // delete exact only
  db.prepare(importErrorsDeleteSql()).run(JSON.stringify(['ASNHS-1']));
  assert.equal(count(db, ['ASNHS-1']), 0);
  assert.equal(count(db, ['ASNHS-12']), 1, 'prefix sibling untouched');
  assert.equal(countAll(db), 7);
});

test('safe parameterized: SQL-injection-style school ids cannot escape', () => {
  const db = mkDb();
  ins(db, raw('ASNHS-1')); ins(db, raw('UNRELATED-KEEP'));
  const evil = ["ASNHS-1' OR '1'='1", "'; DROP TABLE import_errors; --", 'ASNHS-1', "x') OR 1=1 --"];
  assert.equal(count(db, evil), 1, 'only exact ASNHS-1 matches');
  db.prepare(importErrorsDeleteSql()).run(JSON.stringify(evil));
  assert.equal(countAll(db), 1, 'table not dropped; unrelated kept');
  assert.equal(db.prepare(`SELECT COUNT(*) c FROM import_errors WHERE json_extract(raw_data,'$.school_id')='UNRELATED-KEEP'`).get().c, 1);
});

test('missing / null raw_data and missing school_id never match and never throw', () => {
  const db = mkDb(); const list = ids(500); seedTargets(db, list);
  // raw_data is NOT NULL in schema, but content can lack school_id / be non-JSON / null value
  ins(db, JSON.stringify({ school_id: null, first_name: 'X' }));
  ins(db, JSON.stringify({ first_name: 'no school id' }));
  ins(db, 'not json at all');
  ins(db, '');
  ins(db, 'null');
  ins(db, '[]');
  ins(db, '{}');
  ins(db, JSON.stringify({ school_id: '', first_name: 'empty' }));
  assert.equal(count(db, list), 500, 'only real target school_id matches');
  const before = countAll(db);
  db.prepare(importErrorsDeleteSql()).run(JSON.stringify(list));
  assert.equal(countAll(db), before - 500, 'non-matching rows preserved');
});

test('COUNT(DISTINCT): a row matching one id counted once; empty cohort = 0', () => {
  const db = mkDb(); const list = ids(500); seedTargets(db, list);
  assert.equal(count(db, []), 0, 'empty json_each array → 0');
  assert.equal(count(db, list.concat(list)), 500, 'duplicate ids in array still count rows once');
  // clear_student_data only calls with schoolIds.length check; helper itself is safe
});

test('matching uses exact `$.school_id`, valid JSON only (no `student_id` substring fallback)', () => {
  const db = mkDb();
  ins(db, JSON.stringify({ school_id: 'ASNHS-2026-9001' }));
  ins(db, JSON.stringify({ student_id: 'ASNHS-2026-9001' })); // wrong key, NOT school_id
  ins(db, '"school_id":"ASNHS-2026-9001"'); // valid JSON string scalar, not object → no $.school_id
  assert.equal(count(db, ['ASNHS-2026-9001']), 1);
  assert.match(IMPORT_ERRORS_OWNED_MATCH, /json_valid\(ie\.raw_data\)/);
  assert.match(IMPORT_ERRORS_OWNED_MATCH, /json_extract\(ie\.raw_data, '\$\.school_id'\) = ids\.s/);
});
