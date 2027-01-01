# AttendSync â€” Cloudflare deployment

> **RETIREMENT UPDATE â€” 2027-01-01:** The legacy ByetHost chain was removed from
> Cloudflare: `attendsync-automation-tick` (cron trigger removed, then Worker and
> its secret deleted), `attendsync-telegram-bridge` (deleted) and KV
> `attendsync-telegram-pending` (deleted). The resources below for
> `attendsync-api` / D1 / KV / native cron remain the sole production stack.
> ByetHost account/file/MySQL cancellation is an owner action still pending in the
> ByetHost panel. See
> `audit-output/byethost-decommission/BYETHOST_FINAL_DECOMMISSION_REPORT.md`.

Cloudflare-native stack for AttendSync. See
`audit-output/PRODUCTION_DEPLOYMENT_REPORT.md` for full status, blockers and
rollback, and `cloudflare/LEGACY_ENDPOINT_MATRIX.md` for the endpoint coverage
matrix.

## Layout

```
cloudflare/
  api-worker/
    wrangler.toml          Worker config: D1 (env.DB), KV (env.APP_KV),
                           static assets (env.ASSETS), cron trigger
    index.js               entry: /api/* -> router, /backend/* -> legacy layer,
                           else static assets; scheduled() -> automation
    src/core.js            HTTP/crypto/session/guards/time/db/validation/audit
    src/auth.js            login (KV rate limit), logout, session
    src/router.js          /api/* route table
    src/legacy.js          the shipped frontend's backend/*.php surface
    src/attendance.js      canonical attendance logic (windows, finalization,
                           school calendar, canonical daily merge)
    src/risk.js            canonical risk scoring
    src/xlsx.js            dependency-free XLSX/ZIP/CSV engine
    src/storage.js         R2 (env.FILES) else D1 BLOB fallback
    src/data/address.js    PSGC reference data
    src/handlers/          academic.js attendance.js workflow.js reports.js
                           integrations.js
    site/                  the REAL shipped frontend (index.html, login.html,
                           pages/, js/, css/, assets/) served by the Worker
    tests/unit.test.mjs        38 pure-logic tests
    tests/integration.test.mjs 55 live tests against the deployed Worker
    tests/legacy.test.mjs      33 live tests of the backend/*.php adapter
    tests/legacy.gaps.test.mjs 24 regression tests for formerly-gapped endpoints
    tests/automation.fixture.mjs 10 end-to-end automation assertions (absent + half-day)
    tests/legacy.coverage.mjs  endpoint coverage prober (0 frontend gaps)
    package.json           deps: bcryptjs, qrcode (bundled by wrangler)
  d1/
    schema.sql            25-table schema, MariaDB -> D1/SQLite
    seed.sql              synthetic seed (TEST ONLY)
    migrate/              production data migration tooling (see below)
  LEGACY_ENDPOINT_MATRIX.md  backend/*.php coverage + deliberate differences
  worker-automation-tick.js  preserved legacy tick worker source (untouched)
```

## Deployed resources

| Resource | Identifier |
|---|---|
| Worker `attendsync-api` | `https://attendsync-api.mondigozoren6.workers.dev` (version `9bf29d1c-1ec0-473a-a6c7-3449e39bf606`) |
| D1 `attendsync-db` | `<production-d1-database-id>` (APAC) |
| KV `attendsync-api-state` | `<production-kv-namespace-id>` (cron locks, login rate limit, Telegram idempotency) |
| Cron trigger | `*/1 * * * *` -> `scheduled()` -> attendance automation + heartbeat |
| Secret `SESSION_SECRET` | set via `wrangler secret put` (value never committed) |

`env.FILES` (R2) is **not** bound -- R2 is not enabled on the account. Uploads
therefore use the capped D1 `files` BLOB fallback (see `src/storage.js`).

## Common commands

```powershell
cd Z:\laragon\www\AttendSync\cloudflare\api-worker
$env:WRANGLER_SEND_METRICS="false"

# local schema + seed validation (isolated state in ./.d1test)
npx wrangler@4 d1 execute attendsync-db --local --persist-to=./.d1test --file=../d1/schema.sql
npx wrangler@4 d1 execute attendsync-db --local --persist-to=./.d1test --file=../d1/seed.sql

# remote schema + seed (destructive: schema.sql drops tables)
npx wrangler@4 d1 execute attendsync-db --remote --file=../d1/schema.sql
npx wrangler@4 d1 execute attendsync-db --remote --file=../d1/seed.sql

# tests (all three suites hit the deployed Worker)
node tests/unit.test.mjs
$env:API_BASE="https://attendsync-api.mondigozoren6.workers.dev"
node tests/integration.test.mjs
node tests/legacy.test.mjs

# deploy
npx wrangler@4 deploy
```

## Production data migration

`cloudflare/d1/migrate/` contains a tested, read-only pipeline:

```powershell
cd cloudflare/d1/migrate
php export_source.php --host=... --user=... --pass=... --db=... --out=attendsync_export.json
node build_d1_sql.mjs --in=attendsync_export.json --out-dir=./out
```

`export_source.php` issues only `SELECT`. `build_d1_sql.mjs` shifts MySQL
datetimes Manila->UTC, converts zero-dates to NULL, normalizes canonical
values (absent_notification->absent, auto_check->system, enum casing), and
**exits non-zero** on any FK/NOT NULL/UNIQUE/CHECK violation. The clean-staging
gate (`verify_import.mjs`) is mandatory before any remote apply. See
`cloudflare/d1/migrate/EXPORT_INSTRUCTIONS.md` for the full procedure,
reconciliation checklist and handling rules.

The pipeline was verified end-to-end against a local MariaDB instance
(177 rows / 23 tables, 274 datetimes shifted Manila->UTC, 3 canonical value
rewrites, 0 violations, 23/23 table counts matched, time-zone spot-check OK).
It has **not** been run against production, so `attendsync-db` currently holds
synthetic seed data only.

## Security model

- **Session:** stateless HMAC-SHA256-signed cookie (`as_session`), HttpOnly,
  SameSite=Lax, `Secure` over HTTPS. Payload `{uid, role, grade, section, csrf, exp}`.
- **CSRF:** per-session random token; every `POST/PUT/PATCH/DELETE` must send it
  as `X-CSRF-Token` (enforced on both `/api/*` and `/backend/*`).
- **Passwords:** bcrypt (`bcryptjs`) -- verifies existing PHP `password_hash` digests.
- **RBAC:** Administrator / Teacher / Guard; Teacher is scoped to grade+section
  and fails closed.
- **Login throttling:** KV-backed, default 15 *failed* attempts / 300 s per IP
  (`LOGIN_RATE_MAX` / `LOGIN_RATE_WINDOW` override; a successful sign-in
  clears the counter; a throttled response is HTTP 429 with `Retry-After`).
  Shipped `wrangler.toml` sets no override -- production defaults apply.
- **Response headers:** every response carries `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin` and
  `X-Frame-Options: SAMEORIGIN` (via the Worker for `/api/*` and `/backend/*`,
  via `site/_headers` for static assets). No Content-Security-Policy is sent,
  because the shipped frontend uses inline handlers and third-party CDNs.
- **Secrets:** only in Worker secrets/env -- never in `site/` assets, source,
  logs or reports.

## Coverage

The full `/api/*` surface **plus** every `backend/*.php` call the shipped
frontend makes is implemented. Anything genuinely unimplemented returns
`501 Not implemented` -- the Worker never fakes success. The endpoint coverage
matrix is `LEGACY_ENDPOINT_MATRIX.md` (84 frontend-called (file, action) pairs,
0 gaps).
