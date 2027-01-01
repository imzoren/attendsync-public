# 08 â€” Deployment & Operations

**All deployment and migration operations are performed by the project owner.**
This document is the reference the classmate developer reads to understand â€”
and prepare PRs for â€” those operations. Executing anything here against
staging/production requires explicit owner approval (doc 11 matrix).

---

## 1. Environments (exact identifiers)

| | Local | Staging | Production |
|---|---|---|---|
| Worker / URL | `wrangler dev --local` â†’ `http://127.0.0.1:8787` | `attendsync-api-staging` â†’ `https://attendsync-api-staging.mondigozoren6.workers.dev` | `attendsync-api` â†’ `https://attendsync-api.mondigozoren6.workers.dev` |
| Wrangler config | `wrangler.toml` + `--local --var ENVIRONMENT:staging` | `wrangler.staging.toml` | `wrangler.toml` |
| D1 | local persisted (`attendsync-db` key) | `attendsync-staging` `<staging-d1-database-id>` | `attendsync-db` `<production-d1-database-id>` |
| KV | local emulation | `APP_KV_STAGING` `<staging-kv-namespace-id>` | `attendsync-api-state` `<production-kv-namespace-id>` |
| Cron | â€” | **none** | `*/1 * * * *` (native) |
| `ENVIRONMENT` var | `staging` (manual) | `staging` | `production` (seed-refusal on) |
| Deployed version at handoff | â€” | `42fbc37dâ€¦` (2027-01-01, PR #1 build) | `dfbe05baâ€¦` (2026-12-20, pre-PR#1) |

Account: `<your-cloudflare-account-id>`, workers.dev subdomain
`mondigozoren6`, **no custom zone/DNS** (workers.dev only). Always confirm
live versions before acting: `npx wrangler@4 deployments list --config <toml>`
(deployments API via MCP `workers_deployments_list`).

## 2. Deploy procedure (owner)

```powershell
cd cloudflare\api-worker
$env:WRANGLER_SEND_METRICS = "false"
<clear any CLOUDFLARE_API_TOKEN env that lacks Workers/KV write scope; use OAuth login>

# 1. Validate locally
npm test
npx wrangler@4 deploy --dry-run --config wrangler.toml          # prod (or staging toml)

# 2. Inspect dry-run bindings: prod MUST show DB attendsync-db (f6cbac72â€¦),
#    KV 1634596eâ€¦, name attendsync-api, cron */1. Staging MUST show the
#    staging IDs above and NO cron. Any mismatch = STOP.

# 3. Deploy
npx wrangler@4 deploy --config wrangler.toml                    # record Version ID

# 4. Smoke
curl https://attendsync-api.mondigozoren6.workers.dev/api/health   # {ok:true,d1:true}
```

Staging deploy is identical with `--config wrangler.staging.toml`. Secrets
are **not** part of deploy config â€” they live in the Worker
(`wrangler secret put <NAME>`, owner only; names in doc 06 Â§8).

## 3. Migration procedure (owner, gated)

1. **Backup first** (Â§4) and verify it.
2. Apply exactly one dated file:
   ```powershell
   npx wrangler@4 d1 execute <db-name> --remote --config <toml> --file=..\d1\migrations\<file>.sql
   ```
3. Validate with read queries (MCP `d1_query` or `--command`):
   table/column exists, backfill values match pre-state MAX/counts,
   row counts unchanged elsewhere.
4. **Idempotency re-run** once; values must not drift.
5. Only then deploy code that depends on the migration (or vice versa per the
   migration header â€” runtime lazy-create tables make order forgiving, but
   follow the header).

## 4. Backup & restore

```powershell
# Export (remote â†’ local file; store in a git-ignored location, record SHA-256)
npx wrangler@4 d1 export attendsync-db --remote --config wrangler.toml `
  --output ..\..\backups\prod-backup-YYYYMMDD-HHMM.sql
(Get-FileHash <file> -Algorithm SHA256).Hash
```

Verification (mandatory): file > 0 Â· `CREATE TABLE` present Â· per-table
INSERT counts match pre-export counts Â· **restore-test** it.
âš ï¸ Known wrangler caveat: re-importing a full export via
`d1 execute --file` can fail with `SQLITE_TOOBIG` (batched multi-row INSERTs
exceed the executor's statement limit â€” observed 2027-01-01 on staging).
Restore at engine level instead (e.g. Node `node:sqlite` `exec` of the file
into a scratch DB for verification; chunked imports for live restores).
Keep backups private (they contain personal data) and off Git.

Restore (owner, staging/production only when approved): stop writes mentally
by timing (cron/settings), import into the target D1, recount core tables,
smoke `/api/health` + one login + dashboard stats.

## 5. Rollback

- **Code:** `npx wrangler@4 rollback --config <toml> [version-id]`
  (previous deployment), or redeploy the prior commit. Additive DB changes
  (new tables/counters) are safe to leave in place under old code.
- **Data:** restore from the pre-change export (Â§4). Destructive handover/
  reset operations always take their own verified backup artifact first
  (in-product backup flow, SHA-256 chained) â€” never hand-edit them away.
- **Config:** revert the specific `wrangler.toml` commit and redeploy;
  secrets are unchanged by rollbacks unless deliberately rotated.

## 6. Health verification (post-deploy & routine)

| Check | How | Healthy |
|---|---|---|
| API/D1 | `GET /api/health` | `200 {ok:true, d1:true, storage:"d1"}` |
| Cron schedule | MCP `workers_scripts_schedules_get` (prod) | `*/1 * * * *` present |
| Cron heartbeat | KV `cron:heartbeat` (prod `APP_KV`) | timestamp â‰¤ ~10 min old (written every 5th minute, TTL 1 d) |
| Cron last run | KV `cron:last_run` | recent structured result (holiday/outside-window `skipped` is healthy) |
| Cron errors | KV `cron:last_error` absent + Observability error query | no new error events |
| Auth | wrong-password login â†’ uniform 401; protected route unauth â†’ 401 | fail-closed |
| Suites | staging: integration+legacy; local: full suite | green (doc 07) |

## 7. Destructive / high-risk operations (owner-only, always preview+backup first)

- **Handover reset/execute** (`/api/handover/*`): super-admin gated, confirm
  phrase `RESET TEST DATA`, backup artifact required, status/audit trail in KV+D1.
- **SF2 reset execute** (`/api/sf2/reset/execute`): backup-first flow, locked 900 s.
- **Clear student data** settings actions: exact confirmation phrase required.
- **Restore backup** (`CONFIRM_RESTORE = RESTORE BACKUP`): replaces data â€”
  export current state first, verify artifact hash chain.
- **User import / student import overwrites**: preview mode first; teacher
  submissions need Admin approval (no direct inserts).
- **Rotation of secrets** (Telegram bot token via BotFather, cron secret
  64-hex, session secret): restart-free Worker secret update; changing
  `SESSION_SECRET` invalidates all sessions â€” announce to the school.

## 8. Incident quick reference

| Symptom | Likely cause | First moves |
|---|---|---|
| 503 `DB_TEMPORARILY_UNAVAILABLE` on reads | D1 daily quota exhausted / busy | stop heavy suites; check `metrics:d1` KV; quota resets 00:00 UTC; retry-after header |
| Login 429s school-wide | throttle bucket (per IP+user) | wait window (5 min default); check for credential-stuffing source IP |
| Cron heartbeat stale | trigger removed / lease stuck / Worker error | schedules API â†’ `cron:last_error` KV â†’ observability logs `[scheduler]` |
| Attendance not auto-marking | calendar unverified, automation toggle off, holiday | check `school_calendar_status`, `absence_automation_enabled`, day_type |
| Guardians not notified | webhook secret/token drift, recipient unlink, ledger `skipped` | `/api/telegram/status` + `diagnose` (admin), `message_log`, notification ledger rows |
| 500 spike after deploy | code/SQL error (not quota â€” quota maps to 503) | observability `[api]/[legacy]` lines; rollback (Â§5); keep PR branch for fix-forward |

## 9. Current operational posture (handoff snapshot)

- Production: Dec-2026 build on synthetic test data; real-roster onboarding
  (handover reset â†’ import â†’ verify) is pending owner scheduling â€” **do not
  treat current prod rows as school records**.
- Staging: runs PR #1 build with `student_id_counters` applied (staging-only)
  after the 2027-01-01 parallel-create verification; probe students cleaned
  up, baseline 65 students intact, counter advanced to 92 (no reuse).
- PR #1 (`fix/student-id-race`) is **open** â€” merge only after the staging
  gate in its description is signed off, then production sequencing follows
  Â§2â€“Â§3 with a fresh backup. This handoff changes none of that.
