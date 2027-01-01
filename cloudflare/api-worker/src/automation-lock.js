/**
 * Distributed automation lease (critical-findings remediation, Phase 1).
 *
 * Problem: the every-minute Cron can overlap when a tick runs longer than
 * 60 s (measured 84.9 s locally at 5,000 students). The old scheduled path
 * had NO guard; the HTTP path had a 90 s KV check-then-put lock whose TTL
 * is shorter than a large tick and whose get/put is not atomic.
 *
 * Design (D1 conditional-update lease — no new paid resources):
 *   Single-row table `automation_lock(id=1, owner, expires_at_ms)`.
 *   Acquire = INSERT ... ON CONFLICT DO NOTHING (first ever), else
 *     UPDATE ... SET owner=?, expires_at=? WHERE id=1 AND expires_at < ?
 *   guarded by `meta.changes === 1` — D1 serializes writes, so exactly one
 *   contender wins. No in-memory state is trusted across invocations.
 *   Renew   = UPDATE ... SET expires_at=? WHERE id=1 AND owner=? (lease/3
 *     interval via setInterval in withAutomationLease) so long ticks keep
 *     the lease; a lost renewal (changes=0) is logged — idempotency layers
 *     (attendance UNIQUE, notification ledger claim) still protect data.
 *   Release = DELETE WHERE id=1 AND owner=? — an owner can never release a
 *     successor's lease (owner-token check).
 *   Crash/abandonment: the row expires; the next tick steals it via the
 *     expired-row UPDATE. Worst case stall = one lease period.
 *
 * Lease defaults: 180 s lease, renewal every 60 s. On a per-minute cron a crashed
 * tick delays the next successful tick by at most ~3 minutes.
 */

let _tableReady = null;
function lockTable(env) {
  if (!_tableReady) {
    _tableReady = env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS automation_lock (id INTEGER PRIMARY KEY CHECK (id = 1), owner TEXT NOT NULL, expires_at INTEGER NOT NULL)'
    ).run().catch((e) => { _tableReady = null; throw e; });
  }
  return _tableReady;
}

const newOwner = () => (typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : `owner-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Try to acquire the lease. Returns owner token string, or null if held. */
export async function acquireAutomationLease(env, { leaseMs = 180000 } = {}) {
  const owner = newOwner();
  const now = Date.now();
  const expires = now + leaseMs;
  try {
    await lockTable(env);
    const ins = await env.DB.prepare(
      'INSERT INTO automation_lock (id, owner, expires_at) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING'
    ).bind(owner, expires).run();
    if (ins?.meta?.changes === 1) return owner;
    const upd = await env.DB.prepare(
      'UPDATE automation_lock SET owner = ?, expires_at = ? WHERE id = 1 AND expires_at < ?'
    ).bind(owner, expires, now).run();
    if (upd?.meta?.changes === 1) return owner;
    return null;
  } catch (e) {
    // Fail closed for automation: if the lease store is unavailable we must
    // not run unguarded. Caller treats null as "skip this tick".
    console.error('[automation-lease] acquire failed (skipping tick):', e?.message || e);
    return null;
  }
}

/** Extend the lease if still ours. Returns true when renewed. */
export async function renewAutomationLease(env, owner, { leaseMs = 180000 } = {}) {
  try {
    const r = await env.DB.prepare(
      'UPDATE automation_lock SET expires_at = ? WHERE id = 1 AND owner = ?'
    ).bind(Date.now() + leaseMs, owner).run();
    return r?.meta?.changes === 1;
  } catch (e) {
    console.error('[automation-lease] renew failed:', e?.message || e);
    return false;
  }
}

/** Release only if we still own the lease. Returns true when released. */
export async function releaseAutomationLease(env, owner) {
  if (!owner) return false;
  try {
    const r = await env.DB.prepare(
      'DELETE FROM automation_lock WHERE id = 1 AND owner = ?'
    ).bind(owner).run();
    return r?.meta?.changes === 1;
  } catch (e) {
    console.error('[automation-lease] release failed:', e?.message || e);
    return false;
  }
}

/**
 * Run `fn` under the lease with auto-renewal.
 * Returns { acquired: true, result } or { acquired: false } (lease held).
 * The timer is always cleared; release happens only for our owner token.
 */
export async function withAutomationLease(env, fn, { leaseMs = 180000, renewMs = 60000 } = {}) {
  const owner = await acquireAutomationLease(env, { leaseMs });
  if (!owner) return { acquired: false };
  let lost = false;
  const timer = setInterval(async () => {
    const ok = await renewAutomationLease(env, owner, { leaseMs });
    if (!ok && !lost) {
      lost = true;
      console.error('[automation-lease] lease lost during execution (another tick may also run; idempotency layers still protect attendance data)');
    }
  }, renewMs);
  try {
    const result = await fn();
    return { acquired: true, result, leaseLost: lost };
  } finally {
    clearInterval(timer);
    await releaseAutomationLease(env, owner);
  }
}
