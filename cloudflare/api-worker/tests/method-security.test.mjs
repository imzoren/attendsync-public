/**
 * HTTP method + tick-auth security tests (critical-findings remediation Phase 5)
 * and production-resource isolation guards (Phase 4). Mock DB only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { automationTick } from '../src/handlers/integrations.js';
import { riskSummary } from '../src/handlers/workflow.js';
import { messagesThread } from '../src/handlers/messages.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const AW = join(__dirname, '..');

function recordingDb(firstValue = null) {
  const writes = [];
  const bound = {
    async first() { return firstValue; },
    async all() { return { results: [] }; },
    async run() { writes.push('run'); return { success: true, meta: { changes: 0, last_row_id: 1 } }; },
  };
  return {
    writes,
    prepare(sql) {
      const isWrite = /(INSERT|UPDATE|DELETE|REPLACE)/i.test(sql);
      const rec = async () => { if (isWrite) writes.push(sql); return { success: true, meta: { changes: 0, last_row_id: 1 } }; };
      return {
        bind() { return { ...bound, run: rec }; },
        run: rec,
        first: async () => firstValue,
        all: async () => ({ results: [] }),
      };
    },
  };
}
const SECRET = 'unit-test-secret-key-2026';

test('tick: query-string token is NOT accepted (header or admin session only)', async () => {
  const env = { SESSION_SECRET: SECRET, CRON_SECRET: 'cron-secret-value', DB: recordingDb() };
  const url = new URL('https://x/api/automation/tick?token=cron-secret-value');
  const res = await automationTick(env, null, { request: new Request(url), url });
  assert.equal(res.status, 403);
});

test('tick: no credentials -> 403 (fail closed)', async () => {
  const env = { SESSION_SECRET: SECRET, CRON_SECRET: 'cron-secret-value', DB: recordingDb() };
  const url = new URL('https://x/api/automation/tick');
  const res = await automationTick(env, null, { request: new Request(url), url });
  assert.equal(res.status, 403);
});

test('tick: wrong header secret -> 403', async () => {
  const env = { SESSION_SECRET: SECRET, CRON_SECRET: 'cron-secret-value', DB: recordingDb() };
  const url = new URL('https://x/api/automation/tick');
  const res = await automationTick(env, null, { request: new Request(url, { headers: { 'X-Cron-Secret': 'wrong' } }), url });
  assert.equal(res.status, 403);
});

test('riskSummary GET performs no writes', async () => {
  const db = recordingDb();
  const res = await riskSummary({ DB: db }, { uid: 1, role: 'Administrator' });
  assert.equal(res.status, 200);
  assert.deepEqual(db.writes, [], 'GET summary must not INSERT/UPDATE/DELETE');
});

test('messagesThread GET performs no writes (mark-read moved to POST)', async () => {
  const db = recordingDb({ id: 5, grade: '7', section: 'A' });
  // Admin session: canMessage + scope checks pass without DB dependence on
  // the guardian lookup returning the canned row shape where needed.
  const res = await messagesThread({ DB: db }, { uid: 1, role: 'Administrator' }, {
    url: new URL('https://x/api/messages/thread?guardian_id=9'),
    params: {},
  });
  assert.ok([200, 400, 403].includes(res.status), `unexpected status ${res.status}`);
  assert.deepEqual(db.writes, [], 'GET thread must not UPDATE is_read or any write');
});

test('isolation: r2test config references NO production/staging resource IDs', () => {
  const read = (f) => readFileSync(join(AW, f), 'utf8');
  const ids = (t) => [...t.matchAll(/(?:database_id|id)\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
  const prod = read('wrangler.toml');
  const staging = read('wrangler.staging.toml');
  const r2test = read('wrangler.r2test.toml');
  const prodIds = new Set(ids(prod));
  const stagingIds = new Set(ids(staging));
  for (const id of ids(r2test)) {
    assert.ok(!prodIds.has(id), `r2test must not reference prod id ${id.slice(0, 8)}…`);
    assert.ok(!stagingIds.has(id), `r2test must not reference staging id ${id.slice(0, 8)}…`);
  }
  // prod and staging must themselves differ (no accidental sharing)
  for (const id of stagingIds) assert.ok(!prodIds.has(id), 'staging id must differ from prod');
  assert.match(staging, /attendsync-api-staging/);
  assert.match(staging, /attendsync-staging/);
  assert.match(r2test, /crons\s*=\s*\[\]/, 'r2test must have no cron triggers');
});

test('isolation: local harness scripts never target remote prod (spot check)', () => {
  const harness = readFileSync(join(AW, 'tests', 'load-harness.mjs'), 'utf8');
  assert.ok(harness.includes('--local'), 'load harness must be local-only');
  assert.ok(!/--remote/.test(harness), 'load harness must never use --remote');
});
