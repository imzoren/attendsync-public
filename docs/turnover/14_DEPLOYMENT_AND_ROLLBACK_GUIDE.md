# 14 — Deployment and Rollback Guide

*Replaces the obsolete root DEPLOYMENT.md (which described the retired
Byet/PHP deployment — do not use it).*

> **RETIREMENT UPDATE — 2027-01-01:** The legacy `attendsync-automation-tick`
> Worker (cron + secret) and the `attendsync-telegram-bridge` Worker + KV
> `attendsync-telegram-pending` were **deleted from Cloudflare** after the owner
> confirmed all legacy data is disposable test data. Production automation is
> the native cron on `attendsync-api` only. ByetHost file/MySQL/cron deletion and
> account cancellation remain owner actions in the ByetHost panel. Authoritative
> record: `audit-output/byethost-decommission/BYETHOST_FINAL_DECOMMISSION_REPORT.md`
> and `BYETHOST_RETIREMENT_PLAN_FINAL_20270101.md`. The rollback archive is
> `cloudflare/api-worker/backups/byethost-legacy-recovery-20270101.zip` (private).

## Environments
| | Staging | Production |
|---|---|---|
| Config | `cloudflare/api-worker/wrangler.staging.toml` | `cloudflare/api-worker/wrangler.toml` |
| Worker | `attendsync-api-staging` | `attendsync-api` |
| D1 / KV | `attendsync-staging` / staging KV | `attendsync-db` / `APP_KV` |
| Cron | none | `*/1 * * * *` (change only with approval + quota plan) |
| ENVIRONMENT var | `staging` | `production` |

## Standard change flow
1. Branch/commit in git (local `main`; push only to the approved remote).
2. `npm test` (unit) in `cloudflare/api-worker/` — all green required.
3. Deploy **staging**: `npx wrangler@4 deploy --config wrangler.staging.toml`
4. Run integration vs staging: `npm run test:integration`
   (defaults to staging; NEVER point it at production).
5. Browser smoke on staging (login, dashboard, scan page, SF2).
6. **STOP — production approval gate:** present the change package
   (diff/commit, staging results, migrations, backup taken, rollback plan).
   Production deploy/migration/secret/cron changes need explicit owner
   approval. This guide does not grant it.
7. Production: fresh D1 export backup → apply reviewed migrations
   (`wrangler d1 migrations apply` is NOT used; migrations are applied per
   file with `d1 execute --remote --file=...` after checking state) →
   `npx wrangler@4 deploy --config wrangler.toml` → verify
   (`tools/verify-production-readonly.mjs` with AS_USER/AS_PASS env and
   ALLOW_PROD_TESTS=1; health, login, dashboard, SF2) → watch D1 insights.

## Rollback
- Code/assets: Cloudflare dashboard roll back to previous Worker version
  (or `wrangler rollback`). Verify health + login.
- Data: restore per document 10. Migrations are forward-only by design;
  write compensating migrations instead of editing applied ones.

## Local development
`npx wrangler@4 dev --local --var ENVIRONMENT:staging` (the staging var
override is required so test-seed logins work against seed.sql data).
`.dev.vars` holds a local-only SESSION_SECRET — never commit it.

## Legacy scheduler note
`attendsync-automation-tick` (separate worker, cron `*/1`) targets the
retired PHP host, not production. Owner decision pending: disable it or
repoint it. Do not let two schedulers target the same backend.
