# 09 — System Administration Guide

*For the school's appointed system administrator (not daily users).*

> **UPDATE 2027-01-01:** The old `attendsync-automation-tick` cron Worker and the
> Telegram bridge Worker/KV have been deleted as part of ByetHost retirement.
> The only production automation is the native `*/1` cron on `attendsync-api`
> (heartbeat in KV `cron:heartbeat`). See
> `audit-output/byethost-decommission/BYETHOST_FINAL_DECOMMISSION_REPORT.md`.

## Accounts & ownership (status at handover)
- Cloudflare Worker/D1/KV/secrets currently live in the developer's
  Cloudflare account. **Turnover step: migrate to a school-owned
  Cloudflare account** (checklist in document 15) — until then the school
  depends on that account's continuity.
- Source code: local git repository (branch `main`) on the developer
  machine; **not yet pushed anywhere**. Establish a school-owned private
  remote. Never commit: `.dev.vars`, `config/secure.php`, database dumps,
  or `backups/` (all gitignored).

## Configuration inventory (names only — values stay in Cloudflare secrets)
| Name | Purpose | Where |
|---|---|---|
| `SESSION_SECRET` | session signing (required; login refuses without) | Worker secret |
| `TELEGRAM_BOT_TOKEN` | bot message sending | Worker secret |
| `TELEGRAM_WEBHOOK_SECRET` | webhook authentication | Worker secret |
| `BRIDGE_SECRET` | telegram bridge polling (staging only today) | Worker secret |
| `ENVIRONMENT` | `production` refusal of test-seed passwords | Worker var (wrangler.toml) |
Unset `SESSION_SECRET` = nobody can sign in (by design, fail-closed).

## Environments
- Production: `attendsync-api` / `attendsync-db` / KV `APP_KV`, cron every
  minute, automation per Settings.
- Staging: `attendsync-api-staging` / `attendsync-staging`, **no cron**,
  automation OFF. Deploy changes to staging first, test, then request
  owner approval for production (document 14).
- Legacy PHP (`backend/`, Byet host) is **retired** — the Worker serves
  everything. The old `attendsync-automation-tick` cron worker still
  fires at the old host; disable/repoint it under owner approval.

## Source layout (canonical)
- `cloudflare/api-worker/src/` — Worker backend (router, handlers, core).
- `cloudflare/api-worker/site/` — **the deployed frontend** (wrangler
  assets). Root `js/ css/ pages/` are retired Apache copies — do not edit;
  they have diverged and are NOT deployed.
- `cloudflare/d1/schema.sql` + `migrations/` — database schema/migrations.
- `tests/` + `cloudflare/api-worker/tests/` — unit/integration suites.

## Routine admin tasks
- User accounts: Users page (document 02). Role/class changes sign the
  user out everywhere (by design).
- Calendar verify after every official calendar change (document 07).
- Monthly: download backup (document 10); review `cron:last_run` health
  via Settings automation status; check D1 usage (document 16 quotas).
- Secrets rotation: Cloudflare dashboard → Worker → Settings → Variables;
  then verify login. Bot token rotation also requires updating Telegram
  webhook secret consistently (BotFather + Worker secret together).
- `config/secure.php` (legacy PHP only) still holds old plaintext secrets
  on the dev machine: rotate or securely delete under owner supervision;
  the Worker never reads it.

## Change control
No production deploy without: staging verification + backup + this guide's
rollback (document 14). Keep `reports/agent-handoff/` summaries per change.
