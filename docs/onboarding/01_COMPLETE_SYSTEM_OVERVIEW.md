# 01 â€” Complete System Overview

Welcome to **AttendSync** â€” a QR-code-based student attendance system for
Agusan del Sur National Science High School (School ID 304704). It records
student time-in/time-out via printed QR cards (camera or USB scanner at the
gate), produces DepEd **SF2** (attendance register) and **SF4** (learner
status) reports, tracks attendance risk, and notifies linked guardians via
Telegram.

**The system is Cloudflare-native.** One Worker serves the API and the
frontend; D1 is the database; Cloudflare Cron drives automation. There is no
PHP, MySQL, or third-party hosting in the deployable system (the legacy
ByetHost stack was retired on 2027-01-01 â€” see Â§7).

This package teaches a new developer to build, test, and ship changes across
the **whole** system â€” frontend, backend, database, and operations.

| # | Document | Covers |
|---|---|---|
| 01 | Complete System Overview (this file) | What it is, where it runs, how the repo is laid out |
| 02 | Architecture & Data Flow | Request lifecycle, automation, Telegram, caching |
| 03 | Frontend Development Guide | SPA shell, pages, JS modules, CSS, UI contracts |
| 04 | Backend & API Guide | Worker entry, router, handlers, **complete route table**, legacy adapter |
| 05 | Database & Migration Guide | D1 schema (29 tables), relationships, migrations, seed |
| 06 | Security & Authentication | Sessions, CSRF, RBAC, rate limits, QR signing, headers |
| 07 | Local Setup & Testing | Clone â†’ local stack â†’ every test suite |
| 08 | Deployment & Operations | Environments, deploy/migrate/backup/rollback procedures |
| 09 | Known Issues & Technical Debt | Bugs, risks, incomplete areas (read before changing things) |
| 10 | Complete Development Roadmap | Prioritized full-system backlog |
| 11 | Git & Collaboration Workflow | Branches, PRs, approval matrix, access rules |

---

## 1. Technology stack

| Layer | Technology | Key facts |
|---|---|---|
| Backend | Cloudflare Worker (JS, `nodejs_compat`) | Single entry `cloudflare/api-worker/index.js`; ~15.4k LOC in `src/` |
| API | REST-ish JSON (`/api/*`, 159 routes) + legacy PHP-shaped adapter (`/backend/*.php`) | Both implemented in the same Worker (doc 04) |
| Database | Cloudflare D1 (SQLite) | `attendsync-db` (prod) â€” 30 live tables incl. runtime-created `automation_lock` |
| State/cache | Cloudflare KV | Cron heartbeat/lock results, session revocation, login throttle, metrics, handover artifacts |
| Frontend | Static SPA via Workers Assets | No build step; plain HTML/CSS/JS in `cloudflare/api-worker/site/` |
| Automation | Native Worker cron `*/1 * * * *` | Absence marking, half-day finalization, notifications (doc 02) |
| Messaging | Telegram Bot API (direct webhook) | Guardian linking + attendance notifications; SMS provider exists in code but is **unconfigured** |
| Files | D1 `files` BLOB table | R2 binding exists in code (`env.FILES`) but R2 is **not enabled** on the account |
| Tests | Node built-in test runner | 272 unit/source-contract tests + live suites vs local/staging (doc 07) |
| Language/runtime | JavaScript (Worker), SQL (D1), HTML/CSS | Node 24 known-good locally; Worker `compatibility_date 2026-01-01` |

## 2. Environments at a glance

| | Local (dev) | Staging | Production |
|---|---|---|---|
| URL | `http://127.0.0.1:8787` (`wrangler dev --local`) | `https://attendsync-api-staging.mondigozoren6.workers.dev` | `https://attendsync-api.mondigozoren6.workers.dev` |
| Worker | your machine | `attendsync-api-staging` | `attendsync-api` |
| D1 | local persisted SQLite (`.wrangler/state`) | `attendsync-staging` `<staging-d1-database-id>` | `attendsync-db` `<production-d1-database-id>` |
| KV | local KV emulation | `APP_KV_STAGING` `8638eabaâ€¦` | `attendsync-api-state` `1634596eâ€¦` |
| Cron | only if you run scheduled triggers locally (off by default in dev) | **none** (`crons = []`) | `*/1 * * * *` native |
| Data | schema + `seed.sql` test data | test data (65 students at handoff) | **synthetic test set only** at handoff (500-student load file, Dec 2026) â€” see Â§6 |
| Who operates | you | project owner deploys | project owner only |

**Rule of thumb:** develop locally, verify on staging (owner deploys your
branch), ship to production only through the owner's gated process (doc 08/11).

## 3. Roles (who uses the system)

- **Administrator** â€” full access: students/guardians/users, imports, school
  calendar, settings, automation switches, reports/exports, backups/handover.
- **Teacher** â€” own grade+section only (server-enforced): class attendance
  record, SF2/SF4 for own class, scanner, registration *requests* (an Admin
  approves them), own messages.
- **Guard** â€” gate scanning only (standalone guard dashboard): QR/USB/manual
  scan, today's gate log/counts. No registry or report access.
- **Guardian (parent)** â€” no web login: scans a guardian QR to link Telegram
  (`/start <code>`), then receives attendance notifications.

## 4. Repository map

```
attendsync/ (GitHub: imzoren/attendsync, private)
â”œâ”€â”€ cloudflare/
â”‚   â”œâ”€â”€ api-worker/            THE application
â”‚   â”‚   â”œâ”€â”€ index.js           Worker entry (fetch routing, scheduled, headers)
â”‚   â”‚   â”œâ”€â”€ wrangler.toml      Production config (bindings, cron, vars)
â”‚   â”‚   â”œâ”€â”€ wrangler.staging.toml  Staging config (isolated, no cron)
â”‚   â”‚   â”œâ”€â”€ src/               Backend: core/auth/router/legacy + 9 handler modules
â”‚   â”‚   â”œâ”€â”€ site/              Frontend: SPA shell, 18 page fragments, 78 JS files, CSS
â”‚   â”‚   â”œâ”€â”€ tests/             85 test/harness files (unit, live, browser)
â”‚   â”‚   â””â”€â”€ tools/             Ops scripts (read-only verifier, probes, loaders)
â”‚   â””â”€â”€ d1/
â”‚       â”œâ”€â”€ schema.sql         Canonical fresh-install schema (29 tables)
â”‚       â”œâ”€â”€ seed.sql           TEST-ONLY seed (3 users, settings, calendar)
â”‚       â””â”€â”€ migrations/        Dated, idempotent migrations (17 + PR #1's)
â”œâ”€â”€ docs/
â”‚   â”œâ”€â”€ onboarding/            THIS package (01â€“11)
â”‚   â””â”€â”€ turnover/              Operator manuals for the school (02â€“17)
â”œâ”€â”€ reports/                   Agent handoff reports & evidence (historical)
â”œâ”€â”€ audit-output/              Audit evidence (git-ignored, local)
â”œâ”€â”€ schema/                    Historical MariaDB-era schema (reference only)
â””â”€â”€ backups/                   Local backups (git-ignored â€” never commit)
```

## 5. How a request flows (30-second version)

1. Browser loads the SPA shell from Workers Assets.
2. JS calls same-origin APIs â€” mostly legacy-shaped
   `backend/<file>.php?action=â€¦` calls served by `src/legacy.js`, plus direct
   `/api/*` calls served by `src/router.js`. Both hit the same handlers/D1.
3. Every minute, Cloudflare Cron fires `scheduled()` â†’ absence sweep â†’
   half-day finalization â†’ guardian notifications (Telegram).
4. Telegram events arrive at `POST /api/telegram/webhook` on the same Worker.

Full diagrams in doc 02.

## 6. Status snapshot at handoff (2027-01-01)

- **Verified healthy:** prod `/api/health` â†’ 200 `d1:true`; native cron
  heartbeat fresh; 272/272 unit tests; staging live suites 119/119;
  `wrangler deploy --dry-run` clean (184 assets).
- **Production data is synthetic test data** (500-student load file imported
  Dec 2026; attendance Dec 15â€“18 only). The real school roster has **not**
  been onboarded yet â€” planned via the handover tooling (doc 08/10).
- **Open PR #1** (`fix/student-id-race`): atomic student-ID allocation.
  Staging-verified 2027-01-01 (migration applied to staging D1 only, branch
  deployed to staging only, 20-concurrent-create probe passed, probe data
  cleaned up). **Not merged.** Production still runs the pre-fix build and
  has no `student_id_counters` table. Treat `main` as still containing the
  allocation race until PR #1 merges and deploys.
- **Legacy retired:** ByetHost PHP/MySQL/cron, the tick Worker, and the
  Telegram bridge Worker/KV were deleted 2027-01-01 (records in
  `reports/retirement-2027-01/`). Do not reintroduce them.

## 7. Non-negotiable rules (detail in doc 11)

1. Native Cloudflare stack only â€” no PHP/MySQL/second backend/second database.
2. Preserve the API contracts in doc 04 and the frontend contracts in doc 03.
3. Tests before PRs (`npm test` + local suite; staging suites for backend work).
4. No secrets in Git, ever. Production deploys, production DB writes,
   migrations applied to production, and secret changes require **owner approval**.
5. Feature branches + PRs only; the owner merges and deploys.
