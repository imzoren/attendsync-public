# 10 — Complete Development Roadmap

Full-system backlog in priority order. **Scope tags:** FE frontend · BE backend
· DB database/migration · OPS deployment/operations · DOCS documentation.
Anything tagged BE/DB/OPS that touches staging/production needs the owner
approval gates in doc 11. Suggested PR sizes: one item (or one sub-bullet)
per PR wherever possible.

**Current branch state:** PR #1 (`fix/student-id-race`) is open, staging-verified,
unmerged. Phase 0 starts there.

---

## Phase 0 — Land the race fix safely (immediate)

| # | Task | Scope | Done when |
|---|---|---|---|
| 0.1 | Record staging suite results on PR #1 (integration+legacy re-run after probe) and request merge approval | OPS | comment on PR #1 with counts |
| 0.2 | Merge PR #1 → `main` (owner) | OPS | squash/merge per owner preference; branch deleted after |
| 0.3 | Production sequencing: fresh D1 backup → apply `20270101_student_id_counter.sql` → deploy → health/heartbeat/create probes | OPS/DB | prod counter seeded; parallel-create smoke green |
| 0.4 | Remove dormant bridge client (`integrations.js` poll path) + staging `BRIDGE_SECRET`; fix stale `wrangler.toml` comments | BE | staging suites still green; no bridge references in `src/` |
| 0.5 | GitHub branch protection on `main` (require PR + status checks) | OPS | direct pushes rejected |

## Phase 1 — Correctness & UX quick wins

| # | Task | Scope | Done when |
|---|---|---|---|
| 1.1 | Users page interval cleanup + timer audit all pages (issue #3/#9) | FE | no orphan polls/console errors on route-hopping |
| 1.2 | Settings `HH:mm` normalization; silence `school_days` fallback by contract fix or proper field handling | FE (+BE consult) | zero console warnings on Settings + Record |
| 1.3 | Dashboard lazy-load SF4 fan-out (load per visible panel) | FE | first-paint calls ≤3 data requests; screenshots equal |
| 1.4 | Student list: consistent server pagination rendering (no 1000-row dump) | FE | 500-student staging set fluid; filters intact |

## Phase 2 — Platform hardening

| # | Task | Scope | Done when |
|---|---|---|---|
| 2.1 | Vendor Bootstrap/Icons/Inter locally (offline-proof); keep html5-qrcode pattern | FE | app styled with CDNs blocked |
| 2.2 | Bootstrap alpha → current 5.3.x stable, screenshot-verified | FE | visual diff reviewed; suites green |
| 2.3 | Enable R2 (`env.FILES`), migrate `files` blobs, raise photo caps | OPS/DB/BE | `storageKind() == 'r2'` in prod; photos regression-pass |
| 2.4 | CI: GitHub Actions running `npm test` + `test:local-suite` on PRs | OPS | red PRs blocked by protection rules |
| 2.5 | Uptime + heartbeat-age alerting (health endpoint + `cron:heartbeat` staleness) | OPS | alert fires in staging drill |
| 2.6 | Backup schedule + restore drill (quarterly), off-machine copy of recovery ZIPs | OPS | timed restore into scratch D1 verified |

## Phase 3 — Go-live data operations (owner-led, dev supports)

| # | Task | Scope | Done when |
|---|---|---|---|
| 3.1 | Production reset via handover tooling (backup → preview → execute) | OPS/DB | synthetic purged; audit trail intact |
| 3.2 | Real roster import (XLSX/ZIP photos) + guardian dedupe/link campaign | OPS/FE | counts reconciled; guardians linked |
| 3.3 | Account provisioning: rotate `admin`, named teachers/guards, retire test accounts | OPS | seed-refusal no longer blocks anyone; break-glass verified |
| 3.4 | Official school-calendar import + verify for the school year | OPS/FE | automation marks correctly on first live week |
| 3.5 | School training + turnover docs (02–17) walkthrough; custom-domain decision | DOCS/OPS | staff sign-off; URL finalized |

## Phase 4 — Feature growth (sequence by school feedback)

| # | Task | Scope | Done when |
|---|---|---|---|
| 4.1 | Scanner offline queue (PWA: manifest + SW + queued scans with dedupe) | FE/BE | gate scan works offline, syncs without duplicates |
| 4.2 | SMS provider decision + configuration (Semaphore or successor) with opt-in copy | BE/OPS | test guardian receives SMS; ledger shows channel |
| 4.3 | Risk analytics polish (trend charts, intervention workflow speed) | FE/BE | teacher/admin flows screenshot-equal or better |
| 4.4 | Reports: scheduled SF2/SF4 exports, print-perfect A4 output | FE/BE | browser-verify PDF assertions green |
| 4.5 | Guardian self-service: link status page, notification preferences | FE/BE | token flow unchanged; new page contract-tested |

## Phase 5 — Quality & convergence

| # | Task | Scope | Done when |
|---|---|---|---|
| 5.1 | Legacy-endpoint → `/api` convergence, module by module (paired FE+BE, coverage tooling proves 0 gaps) | FE/BE | legacy actions deleted only at zero callers |
| 5.2 | Deprecate/remove dead schema (`webrtc_*`, `abc`) via reviewed migration | DB | counts/bindings re-verified post-drop |
| 5.3 | CSS consolidation (per-module PRs) + `?v=` normalization | FE | monoliths shrink; screenshots unchanged |
| 5.4 | Inline-handler removal → CSP tightening (`unsafe-inline` drop) | FE/BE | CSP without unsafe-inline in staging, suites green |
| 5.5 | Lint/format gate (adopt gradually, touched-files first) | FE/BE | PR check enforces on changed files |
| 5.6 | Load re-verification at 1000/2000 students (existing harnesses) | OPS | cron tick + dashboard within D1 free-tier budgets |

---

**Not on the roadmap (explicit non-goals):** reintroducing PHP/MySQL or any
second backend/database; framework rewrites (React/Vue/bundler) without a
written owner-approved proposal; weakening RBAC/CSRF for convenience;
committing generated media, profiles, or dumps to Git.
