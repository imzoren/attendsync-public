# 16 — Troubleshooting Guide

## "The database is temporarily unavailable. Please try again in a few minutes." (503)
Cause: Cloudflare D1 daily limit reached (error 7500) or DB transient.
- **Stop retrying** — each try spends quota. Wait a few minutes; hard limit
  resets at **midnight UTC = 08:00 Manila**.
- Signature: `/api/health` still OK, but login/dashboard fail.
- After recovery, check quota drivers before heavy use: 
  `wrangler d1 info attendsync-db` (rows_read_24h). If idle burn is high,
  escalate — do not just re-enable and hope (two outages happened this way:
  Oct 26 and Nov 17, 2026).

## Login failures
- Wrong uniform "Invalid username or password": credentials, or throttled
  (15 fails/5 min per account+network — wait 5 minutes).
- Production refuses a correct password with the same message: the account
  still uses the old published test password → Admin rotation required
  (documents 11/15). This refusal is intentional.
- Everyone locked out: see break-glass (document 13).

## Scans not recording
- Check session window times (Settings) and that today is a verified
  school day (calendar). "No active session" = outside windows.
- Camera: allow camera permission; HTTPS required (production address is).
- Manual/USB: click the manual field, type ID, Enter. Duplicates and
  unknown IDs show explicit result overlays — read them before retrying.
- Signed QR rejected ("Invalid QR code"): card was tampered/not issued by
  the system — reprint from the Students page. Old pre-fix cards still work.

## Guardian messages not arriving
- Guardian not Telegram-linked → nothing sends (ledger `skipped`); link via
  document 05. Notification switch OFF → nothing sends by design.
- Check Messages page conversation state; use *Diagnose* in Settings →
  Telegram. SMS is not configured (no SMS will ever arrive).
- Resend: teacher/admin manual attendance change re-notifies legitimately;
  exact duplicates are suppressed by the ledger.

## SF2 shows few/no school-day columns
Calendar for that month is missing days or unverified. Import + verify
(document 07). "No Record" cells are expected where no scan/mark exists.

## Dashboard shows zeros/errors
Zeros with an error banner = backend failure surfaced honestly (wait and
refresh; see 503 above). All-zero today counts with total students > 0 on a
school day before Time-In end usually means "not yet scanned", not a fault.

## Photo not attaching (import/edit)
Check: JPG/PNG/WEBP only, ≤1.5 MB (database storage), file named by
school_id, valid image (not renamed PDF). Import results list the exact
filename + reason. Edit-photo: if the save reported success, the photo
persisted (Dec 2026 fix); reload the student to confirm.

## Performance notes
- Free-plan budgets (account-wide, prod+staging): D1 5M rows read/day,
  100k rows written/day; Worker ~100k requests/day. Staging testing spends
  the SAME budget as production — keep test runs purposeful.
- Idle cost after Dec 2026 optimization ≈ cron-gate settings read per
  minute (est. ~50k rows/day) vs ~486k/day before. Verify post-deploy via
  D1 insights (calendar full-scan should disappear from the top queries).

## Escalation
Gather: time, user/role, exact message, screenshot. Try health URL
`/api/health`. Then documents 13 (incidents) — preserve evidence first.
