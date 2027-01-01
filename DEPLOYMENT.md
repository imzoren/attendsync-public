# AttendSync â€” Deployment Guide (Cloudflare-only)

**Updated:** 2027-01-01 â€” the ByetHost PHP/MySQL deployment and its legacy
automation were permanently retired. This file now describes the **only**
production architecture. The previous PHP/ByetHost runbook is preserved in git
history and in the private recovery archive (see Â§6).

---

## 1. Production architecture

```
Browsers / QR scanners / Telegram
              â”‚
              â–¼
Worker  attendsync-api  â”€â”€ static frontend (./site via Workers Assets)
              â”œâ”€â”€ D1   attendsync-db        (binding DB)
              â”œâ”€â”€ KV   attendsync-api-state (binding APP_KV)
              â”œâ”€â”€ Cron */1 * * * *          (native scheduled() automation)
              â””â”€â”€ Telegram Bot API         (direct webhook /api/telegram/webhook)
```

| Resource | Value |
|---|---|
| Worker | `attendsync-api` â€” `https://attendsync-api.mondigozoren6.workers.dev` |
| Account | `<your-cloudflare-account-id>` (subdomain `mondigozoren6`) |
| D1 | `attendsync-db` = `<production-d1-database-id>` |
| KV | `attendsync-api-state` = `<production-kv-namespace-id>` |
| Cron | `*/1 * * * *` on `attendsync-api` (do not duplicate with external schedulers) |
| Secrets (names only) | `SESSION_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` |
| Staging | Worker `attendsync-api-staging`, D1 `attendsync-staging`, KV `APP_KV_STAGING` |

There is **no** ByetHost, MySQL, PHP host, legacy tick Worker, or Telegram bridge
in the active architecture.

## 2. Deploy the Worker

```powershell
cd Z:\laragon\www\AttendSync\cloudflare\api-worker
$env:WRANGLER_SEND_METRICS = "false"
npx wrangler@4 deploy
```

- Config: `cloudflare/api-worker/wrangler.toml` (bindings, cron, assets, vars).
- Secrets are write-only; set with `npx wrangler@4 secret put <NAME>` â€” never commit values.
- Validate without deploying: `npx wrangler@4 deploy --dry-run`.

## 3. Tests

```powershell
cd Z:\laragon\www\AttendSync\cloudflare\api-worker
node --test tests/unit.test.mjs          # pure-logic suite (fast)
$env:API_BASE = "https://attendsync-api-staging.mondigozoren6.workers.dev"
node --test tests/integration.test.mjs tests/legacy.test.mjs   # live staging
```

Production live tests are opt-in (`ALLOW_PROD_TESTS=1`) and require operator
credentials (`AS_USER` / `AS_PASS`); see `tools/verify-production-readonly.mjs`.

## 4. Operations

- Automation health: KV keys `cron:heartbeat`, `cron:last_run`, `cron:last_error`
  in `attendsync-api-state`; admin UI automation panel.
- Logs: Cloudflare Workers Observability (enabled on `attendsync-api`).
- Timezone: Asia/Manila is enforced in SQL session, PHP-era logic ports, and the Worker.
- Full admin/turnover runbooks: `docs/turnover/` (especially `14_DEPLOYMENT_AND_ROLLBACK_GUIDE.md`).

## 5. Data

- The system of record is D1. Schema: `cloudflare/d1/schema.sql`; migrations:
  `cloudflare/d1/migrations/`.
- R2 is not enabled; uploads use the D1 `files` BLOB fallback.
- The old MySQLâ†’D1 migration pipeline is retained under `cloudflare/d1/migrate/`
  as historical tooling only (its `export_source.php` references the retired
  `config/secure.php` layout and cannot run without the old host).

## 6. Retired legacy material & recovery

- Final retirement record:
  `audit-output/byethost-decommission/BYETHOST_FINAL_DECOMMISSION_REPORT.md`
- Repository cleanup record:
  `audit-output/byethost-decommission/ATTENDSYNC_REPOSITORY_CLEANUP_FINAL.md`
- Private recovery archives (git-ignored, contain secrets â€” never publish):
  - `cloudflare/api-worker/backups/byethost-legacy-recovery-20270101.zip`
    (Dec-2026 PHP deployment package + live `config/secure.php` + legacy Worker sources)
  - `cloudflare/api-worker/backups/legacy-php-tree-source-20270101.zip`
    (final snapshot of the deleted PHP source/frontend/config/uploads tree)
- The deleted PHP tree also remains in local git history (the repository has no
  remote yet â€” **create a private remote and push `main`**).
- ByetHost account/file/MySQL cancellation is an owner panel action; steps are in
  the final decommission report Â§9.
