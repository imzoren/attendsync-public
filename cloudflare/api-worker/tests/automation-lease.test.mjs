/**
 * Automation lease tests (critical-findings remediation Phase 1).
 * Fake D1 implementing the automation_lock conditional-update semantics in
 * memory; verifies single-winner acquisition, stale takeover, owner-checked
 * renewal/release, and withAutomationLease skip behavior.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acquireAutomationLease, renewAutomationLease, releaseAutomationLease, withAutomationLease } from '../src/automation-lock.js';

function fakeLockDb() {
  const state = { row: null };
  const exec = (sql, args = []) => {
    const changes = (n) => ({ success: true, meta: { changes: n } });
    if (/CREATE TABLE IF NOT EXISTS automation_lock/.test(sql)) return changes(0);
    if (/INSERT INTO automation_lock/.test(sql)) {
      if (state.row) return changes(0);
      state.row = { owner: args[0], expires_at: args[1] };
      return changes(1);
    }
    if (/UPDATE automation_lock SET owner/.test(sql)) {
      if (state.row && state.row.expires_at < args[2]) { state.row = { owner: args[0], expires_at: args[1] }; return changes(1); }
      return changes(0);
    }
    if (/UPDATE automation_lock SET expires_at/.test(sql)) {
      if (state.row && state.row.owner === args[1]) { state.row.expires_at = args[0]; return changes(1); }
      return changes(0);
    }
    if (/DELETE FROM automation_lock/.test(sql)) {
      if (state.row && state.row.owner === args[0]) { state.row = null; return changes(1); }
      return changes(0);
    }
    throw new Error('unexpected SQL: ' + sql);
  };
  return {
    state,
    prepare(sql) {
      return {
        bind(...args) { return { run: async () => exec(sql, args) }; },
        run: async () => exec(sql, []),
      };
    },
  };
}

test('lease: first acquirer wins, second is refused while held', async () => {
  const env = { DB: fakeLockDb() };
  const a = await acquireAutomationLease(env, { leaseMs: 60000 });
  assert.ok(a, 'first acquire succeeds');
  const b = await acquireAutomationLease(env, { leaseMs: 60000 });
  assert.equal(b, null, 'second acquire refused while lease live');
});

test('lease: only the owner can renew or release', async () => {
  const env = { DB: fakeLockDb() };
  const a = await acquireAutomationLease(env, { leaseMs: 60000 });
  assert.equal(await renewAutomationLease(env, 'someone-else', { leaseMs: 60000 }), false);
  assert.equal(await releaseAutomationLease(env, 'someone-else'), false);
  assert.equal(await renewAutomationLease(env, a, { leaseMs: 60000 }), true);
  assert.equal(await releaseAutomationLease(env, a), true);
  // after release, a new owner can acquire immediately
  const b = await acquireAutomationLease(env, { leaseMs: 60000 });
  assert.ok(b && b !== a);
});

test('lease: expired lease can be stolen (crash recovery)', async () => {
  const db = fakeLockDb();
  const env = { DB: db };
  const a = await acquireAutomationLease(env, { leaseMs: -1000 }); // already expired
  assert.ok(a, 'first acquire still succeeds (insert path)');
  const b = await acquireAutomationLease(env, { leaseMs: 60000 });
  assert.ok(b && b !== a, 'expired lease taken over by stale-update path');
  // old owner can no longer release the new owner's lease
  assert.equal(await releaseAutomationLease(env, a), false);
  assert.equal(await renewAutomationLease(env, b, { leaseMs: 60000 }), true);
});

test('withAutomationLease: runs fn once, skips when held, always releases', async () => {
  const env = { DB: fakeLockDb() };
  let runs = 0;
  const r1 = await withAutomationLease(env, async () => { runs++; return 42; }, { leaseMs: 60000, renewMs: 10000 });
  assert.equal(r1.acquired, true);
  assert.equal(r1.result, 42);
  // simulate a competing holder, then confirm skip
  const holder = await acquireAutomationLease(env, { leaseMs: 60000 });
  assert.ok(holder);
  const r2 = await withAutomationLease(env, async () => { runs++; }, { leaseMs: 60000, renewMs: 10000 });
  assert.equal(r2.acquired, false);
  assert.equal(runs, 1, 'fn must not run while lease held');
  await releaseAutomationLease(env, holder);
  const r3 = await withAutomationLease(env, async () => { runs++; return 'ok'; }, { leaseMs: 60000, renewMs: 10000 });
  assert.equal(r3.acquired, true);
  assert.equal(runs, 2);
});
