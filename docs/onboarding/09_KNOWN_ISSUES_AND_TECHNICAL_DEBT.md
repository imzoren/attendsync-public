# 09 — Known Issues & Technical Debt

Everything below was verified against the code/data at handoff (2027-01-01).
Severity reflects impact on the school if shipped/used as-is. Fix order is
proposed in doc 10. **Item 1 is already fixed on PR #1's branch — not yet on
`main`.**

---

## High

### 1. Student-ID allocation race (open PR #1 fixes it; `main` still vulnerable)
- **Where:** `src/handlers/academic.js` (`studentCreate`), duplicate allocator
  in `src/handlers/workflow.js` (approval execution), importer numbering in
  `src/handlers/reports.js`.
- **Impact:** concurrent creates collide on `UNIQUE(student_id/qr_code)` →
  HTTP 500 instead of a clean response. Also 500-instead-of-409 on the
  `school_id` precheck race. Deleted max IDs are reused (QR recycling).
- **Status:** fixed on branch `fix/student-id-race` (PR #1, open) and
  staging-verified 2027-01-01 (migration applied to staging only, branch
  deployed to staging only version `42fbc37d`, 20-concurrent-create probe
  passed 20/20 unique IDs 71–90 + duplicate-school 201/409, probe data cleaned
  up to the 65-student baseline with counter advanced, staging
  integration+legacy suites re-run green 119/0/4 — evidence posted on PR #1).
  **Not merged; production still runs the pre-fix build.** See PR #1 +
  `reports/agent-handoff/STUDENT_ID_RACE_FIX_20270101.md`.

### 2. Production is not yet school-ready operationally (data, not code)
- Production D1 holds **synthetic test data only** (500-student load file,
  Dec 15–18 attendance, derived risk alerts). The `admin` account still
  carries the refused test-seed hash; recovery runs through the break-glass
  Administrator. Real-roster onboarding (handover reset → import → calendar
  verify → guardian linking) is pending owner scheduling.
- **Impact:** deploying the current prod dataset to real classes would be
  wrong. Treat prod as a dressed rehearsal until the go-live runbook in the
  turnover docs (09/15) is executed by the owner.

## Medium

### 3. Users page timer leak
`js/users/users.js` starts a 30 s `loadUsers` interval; the `users` registry
entry has no `cleanup`, so polling continues on other pages (repeated
`usersTableBody not found` console errors + wasted calls). Fix: registry
cleanup + missing-element guard (roadmap P0-1).

### 4. Dashboard request fan-out
Dashboard load fires one `get_sf4_data` per class-section (14+ calls) plus
`students.php?limit=1000`. Burns D1 row-read quota and slows first paint.
Frontend lazy-loading first; batched endpoint would need backend pairing.

### 5. CDN single points of failure + ancient Bootstrap alpha
`index.html`/`login.html` load Bootstrap **5.3.0-alpha1**, Bootstrap Icons,
and Inter font from jsDelivr/Google Fonts. On a school LAN without internet
the app is unstyled/broken (only `html5-qrcode` is vendored, deliberately).
Vendor the assets first; upgrade Bootstrap as a separate screenshot-verified PR.

### 6. Photos in D1 BLOBs (R2 not enabled)
Uploads use the `files` table capped at 1.5 MB/file. Real enrollment photos
at scale will pressure D1 size/row quotas. Code already supports R2
(`env.FILES`); enabling + migrating is an owner infra task (roadmap).

### 7. No CI, branch protection, or uptime alerting
All gates are manual (owner-run suites/probes). A bad merge can reach
production undetected by automation; cron/heartbeat staleness is only visible
by polling KV/observability. Add PR checks + a heartbeat-age alert (roadmap).

### 8. Recovery material is local-disk only
The two secret-bearing recovery ZIPs and root `backups/*.sql` live on one
laptop (the git bundle additionally sits in OneDrive). GitHub now holds the
code history, but DB/config archives need a second private copy + periodic
restore drills.

## Low

### 9. Console-warning hygiene (non-fatal, verified harmless)
- Settings page sets a time input to `"15"` (invalid `HH:mm`) ×2.
- SF2 sheet logs `school_days missing … falling back to Mon-Fri`.
- Guarded `not found` warnings: recent-imports table, `bulkSectionSelect`.
Fix opportunistically; don't let them mask real errors.

### 10. CSS monoliths and cache-bust drift
`style.css` (104 KB) + `responsive.css` (113 KB) dominate over small module
sheets; `?v=` values mix dates/numbers (`v=3.3`, `v=2`). Gradual per-module
extraction only (roadmap P2-1) — big-bang rewrites break the cascade silently.

### 11. Inline handlers vs CSP
`unsafe-inline` is required by legacy `onclick=` attributes. New code must
use listeners; removing inline handlers module-by-module enables future CSP
tightening (Worker change, owner task).

### 12. Dormant bridge client + stale secret/comments
`integrations.js` still contains the optional bridge poller (no-op in prod —
`BRIDGE_SECRET` unset) and staging still carries that secret for the deleted
bridge. `wrangler.toml` comments still describe the deleted tick Worker as
"left untouched". Remove in a small paired cleanup PR; staging secret removal
is an owner command.

### 13. SPA soft-200s and missing PWA bits
Unknown paths (incl. `/favicon.ico`, `/manifest.json`, `/sw.js`) return the
SPA shell with 200. Harmless today; proper asset 404s/manifest are a Worker +
frontend paired change if ever needed.

### 14. Dead schema (`webrtc_*`, `abc`) and debug writes
`webrtc_participants/sessions/signals` and stub table `abc` have 0 production
rows and no live callers found. `messages.js` writes best-effort `diag:msg:*`
KV diagnostics on some paths. Investigate-then-remove via a reviewed migration
only — never drop casually.

### 15. Partial-failure surfaces (documented behavior, plan around them)
- XLSX import: chunked inserts commit incrementally; a mid-import failure
  leaves earlier chunks persisted (history row may not complete). Preview +
  approval flows mitigate; numbering gaps after failures are acceptable.
- `studentCreate` guardian attach is best-effort (logged, student persists):
  a guardian-link failure leaves an unlinked student to repair via guardian UI.
- Photo attach after import is best-effort per-row with `photo_errors` surfaced.

### 16. Source-string contract tests are brittle by design
Many suites assert exact source strings/IDs end-to-end (frontend too). This
catches accidental contract breaks (good) but couples refactors to test edits
(expected — update tests in the same PR, never delete assertions to go green).

### 17. SMS is implemented but unconfigured
Provider code exists (`sendSms`, Semaphore branch) with no keys configured
in any environment. Guardians receive Telegram only — do not promise SMS.

---

## Verified not-an-issue (checked during audits)

- No ByetHost/MySQL/PHP references in deployed Worker bundles or active config.
- D1 integrity: FK check clean; 0 orphan attendance/notifications; 0 duplicate
  student/school IDs at handoff fixture scale.
- Auth fails closed everywhere probed (401/403/405/409 semantics, throttle,
  prod seed refusal).
- Cron heartbeat/last-run healthy; holiday no-op correct.
