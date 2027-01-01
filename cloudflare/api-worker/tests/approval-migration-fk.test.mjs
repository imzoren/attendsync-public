import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');

function sqlBody(text) {
  return text.split('\n').filter((l) => !/^\s*--/.test(l)).join('\n');
}

test('canonical schema: request_logs references approval_requests (not renamed temp)', () => {
  const schema = fs.readFileSync(path.join(root, 'cloudflare/d1/schema.sql'), 'utf8');
  assert.match(schema, /CREATE TABLE request_logs[\s\S]*?FOREIGN KEY \(request_id\) REFERENCES approval_requests\(id\) ON DELETE CASCADE/);
  assert.doesNotMatch(schema, /request_logs[\s\S]{0,400}approval_requests_old/);
});

test('approval_requests transfer migration + repair: dependent FK rewrite is mitigated', () => {
  // Regression: SQLite rewrites dependent FK targets when a referenced table is
  // renamed (RENAME approval_requests -> approval_requests_old). A migration that
  // renames approval_requests MUST repair dependent tables (request_logs, etc.),
  // otherwise inserts into request_logs fail with a dangling FK to
  // approval_requests_old and approval creation rolls back.
  // Production incident (2026-11-09): 20261109_approval_requests_transfer_d1.sql
  // renamed approval_requests without repairing request_logs; fixed by rebuilding
  // request_logs in production and adding 20261109_request_logs_fk_repair.sql.
  const mig = fs.readFileSync(
    path.join(root, 'cloudflare/d1/migrations/20261109_approval_requests_transfer_d1.sql'),
    'utf8',
  );
  const renamesApproval = /ALTER TABLE approval_requests RENAME TO approval_requests_old/.test(mig);
  assert.equal(renamesApproval, true, 'migration renames approval_requests');
  const repairsRequestLogsInPlace = /request_logs[\s\S]*?REFERENCES approval_requests\(id\)/.test(mig)
    && (/ALTER TABLE request_logs/.test(mig) || /CREATE TABLE request_logs/.test(mig));
  const repairPath = path.join(root, 'cloudflare/d1/migrations/20261109_request_logs_fk_repair.sql');
  const hasFollowUpRepair = fs.existsSync(repairPath);
  assert.equal(
    repairsRequestLogsInPlace || hasFollowUpRepair,
    true,
    'rename-swap migration must repair request_logs in-place OR a follow-up FK repair migration must exist',
  );
  if (!repairsRequestLogsInPlace) {
    // Guard the follow-up: it must actually fix the FK in executable SQL.
    const body = sqlBody(fs.readFileSync(repairPath, 'utf8'));
    assert.match(body, /REFERENCES approval_requests\(id\) ON DELETE CASCADE/);
    assert.doesNotMatch(body, /approval_requests_old/);
  }
});

test('request_logs FK repair migration is safe/idempotent in shape (executable SQL)', () => {
  const repair = fs.readFileSync(
    path.join(root, 'cloudflare/d1/migrations/20261109_request_logs_fk_repair.sql'),
    'utf8',
  );
  const body = sqlBody(repair);
  assert.match(body, /REFERENCES approval_requests\(id\) ON DELETE CASCADE/);
  assert.match(body, /PRAGMA foreign_keys=off/);
  assert.match(body, /PRAGMA foreign_keys=on/);
  assert.match(body, /idx_rl_request_id/);
  assert.match(body, /idx_rl_user_id/);
  assert.doesNotMatch(body, /approval_requests_old/);
  assert.match(repair, /NOT APPLIED AUTOMATICALLY|explicit authorization/i);
});
