# 07 — Local Setup & Testing

Run the **entire system** (Worker + D1 + KV emulation + frontend) on your
machine with test data only. No school/Cloudflare account access is needed —
or permitted — for local development.

---

## 1. Prerequisites

| Tool |minimum | Notes |
|---|---|---|
| Git | any recent | clone + branches/PRs (doc 11) |
| Node.js | **20+** (24.21 known-good on this repo) | `node --version`; npm bundles with Node |
| Chrome/Edge | optional | only for `test:browser` / camera harnesses (`CHROME_BIN` if non-default path) |
| Cloudflare account | **not required** for local work | `wrangler login` is only for remote ops (owner). Local `--local` mode works without school credentials |

## 2. Clone + install

```powershell
git clone https://github.com/imzoren/attendsync.git   # private: owner must invite your GitHub account
cd attendsync
git checkout main
cd cloudflare\api-worker
npm install        # installs bcryptjs + qrcode (Worker deps). Frontend has no build/deps.
```

There is no root `package.json`. All Node commands run in
`cloudflare/api-worker/`. Set `$env:WRANGLER_SEND_METRICS="false"` in your
shell if you prefer no telemetry prompts. (On macOS/Linux use the same
commands without PowerShell syntax.)

## 3. Full local stack (recommended)

```powershell
cd cloudflare\api-worker
$env:WRANGLER_SEND_METRICS = "false"

# 1. Local D1 from canonical schema + TEST seed (creates .wrangler/state)
npx wrangler@4 d1 execute attendsync-db --local --file=..\d1\schema.sql
npx wrangler@4 d1 execute attendsync-db --local --file=..\d1\seed.sql

# 2. Worker + frontend (hot reload on src/ and site/)
npx wrangler@4 dev --local --port 8787 --var ENVIRONMENT:staging
```

Open **http://127.0.0.1:8787** → login page. Seeded test accounts
(Administrator/Teacher/Guard) are defined in `cloudflare/d1/seed.sql` and the
test suites — use those **test-only** credentials locally. Key behaviors:

- `ENVIRONMENT:staging` mimics staging (production mode refuses seed-hash
  logins by design — doc 06). Local D1 name `attendsync-db` in commands is
  just the persistence key from the prod config; with `--local` nothing
  leaves your machine.
- Camera works on `localhost`/`127.0.0.1` (secure-context exception);
  LAN-IP access will block camera.
- Reset anytime: stop the server, delete `.wrangler/state/`, redo step 1.
- Migrations locally: `npx wrangler@4 d1 execute attendsync-db --local --file=..\d1\migrations\<file>.sql`
  after schema+seed, in filename order.

### Static-only preview (layout work only)

Serve `site/` with any static server for isolated visual work. API calls
will fail by design (same-origin `APP.BACKEND` has no backend there) —
never point it at staging/production URLs.

## 4. Test architecture — what runs where

All suites live in `cloudflare/api-worker/tests/` (85 files). Run from
`cloudflare/api-worker/`.

| Suite | Command | Target | Needs |
|---|---|---|---|
| **Unit + source-contract** (272 tests) | `npm test` | Pure logic + source assertions; no network/D1 | nothing |
| **Local full-stack** | `npm run test:local-suite` | Isolated local Worker+D1 (port 8795, auto schema+seed) running legacy+integration+gaps | nothing (auto-starts/stops Wrangler) |
| **Integration** | `npm run test:integration` or `node --test tests/integration.test.mjs` | Staging by default; **refuses production** unless `ALLOW_PROD_TESTS=1` + creds | staging test accounts (in suite defaults / env) |
| **Legacy adapter** | `node --test tests/legacy.test.mjs` | Same staging default + prod guard | as above |
| **Legacy gaps** | `LEGACY_BASE=http://127.0.0.1:8795 node tests/legacy.gaps.test.mjs` (or staging URL) | Regression for formerly-gapped endpoints (export, user_api, peek) | a reachable Worker (local-suite sets this up) |
| **Browser E2E** | `npm run test:browser` | Headless Chrome: login → Record SF2 → SF4 → real downloads/PDF | Chrome (`CHROME_BIN`), staging default |
| **Camera verify** | `node tests/camera-verify.mjs` | Scanner flows (best-effort headless) | camera consent where applicable |
| **Coverage tooling** | `tests/frontend_calls.mjs`, `tests/legacy.coverage.mjs` | Maps frontend calls → handlers (0-gap evidence) | a running Worker |
| **Load harness** | `tests/load-harness.mjs`, `tools/load-school.mjs` | Synthetic load (500/1000/2000 students) | owner guidance — burns D1 quota; staging/local only |

Key files by purpose: `unit.test.mjs` (core logic), `student-id-allocation.test.mjs`
(allocator vs real SQLite), `absence-policy*.test.mjs`, `manual-attendance`,
`time-out-notify`, `guardian-telegram`, `security-*`, `handover*`, `sf2-reset`,
`import-*`, `modal-ui`, `student-registration-sf4`, `frontend-timer-guards`,
`qr-scan-*`, `attendance-consistency`, `single-session`.

**Source-contract warning:** many "unit" tests read `site/` and `src/` files
and assert exact strings (IDs, classes, endpoint calls). Renames/reformats
fail loudly — update the test **in the same PR** when a contract intentionally
changes, and never weaken an assertion to make a change pass without review.

### Environment variables (names only — never commit values)

| Variable | Used by | Notes |
|---|---|---|
| `API_BASE` | integration/legacy/browser suites | defaults to staging URL |
| `LEGACY_BASE` | legacy.gaps + local suite | local Worker base when set |
| `ALLOW_PROD_TESTS=1` | prod safety gate in suites | owner-only; never bypass casually |
| `AS_USER` / `AS_PASS` (+ teacher/guard variants) | prod verifier, browser harness | supplied by owner out-of-band for approved prod checks |
| `ATTENDSYNC_TEST_PASSWORD` | some harnesses | staging/local test account password |
| `CHROME_BIN`, `CDP_PORT` | browser-verify | Chrome path / debug port (default 9444) |
| `SUITE_PORT`, `SUITE_KEEP=1` | run-local-suite | port override / keep local state for debugging |
| `WRANGLER_SEND_METRICS=false` | wrangler | silence telemetry prompts |

## 5. Pre-PR validation checklist

```powershell
cd cloudflare\api-worker
npm test                                  # 272/272
npm run test:local-suite                  # isolated full-stack green
npx wrangler@4 deploy --dry-run           # bundle + bindings validate (no deploy)
# if you touched scanner/print/reports:
npm run test:browser                      # staging E2E + PDF/downloads
```

Then manual smoke on your local stack: login as each role, exercise the
touched flow, 390 px + desktop screenshots for the PR.

## 6. Troubleshooting

- **Login fails locally:** re-seed (step 3.1), ensure `--var ENVIRONMENT:staging`,
  use `127.0.0.1` (not LAN IP), hard-refresh.
- **Stale JS/CSS:** bump `?v=` (§03.3) + `Ctrl+F5`.
- **Camera blocked:** browser permission for `127.0.0.1`; HTTPS/localhost only.
- **Port busy:** `--port 8787` / `SUITE_PORT` / `CDP_PORT` overrides.
- **Wrangler asks for login on local commands:** local mode needs no account;
  don't log in with shared/owner credentials — ask the owner if a remote
  operation is truly required.
