# 15 — School Turnover Checklist

*Owner actions are marked [OWNER]. Nothing here authorizes production
changes by itself — each production item needs explicit approval at the
time (document 14 gate).*

> **UPDATE 2027-01-01 — ByetHost retirement executed in Cloudflare:**
> `attendsync-automation-tick` (cron removed + Worker deleted),
> `attendsync-telegram-bridge` and KV `attendsync-telegram-pending` are deleted.
> Remaining [OWNER] actions: remove ByetHost cPanel cron jobs, download the final
> web-root archive, delete the ByetHost MySQL DB/user + PHP files, cancel the
> hosting account. Exact steps and verification:
> `audit-output/byethost-decommission/BYETHOST_FINAL_DECOMMISSION_REPORT.md`.

## Credentials & accounts
- [ ] [OWNER] Rotate the production Administrator password (the shipped
      account still uses a repo-published test password; the app now
      **refuses** that password in production mode until rotated).
- [ ] [OWNER] Rotate the production Teacher password likewise.
- [ ] Create a second Administrator (break-glass) + named Teacher and
      Guard accounts on production; disable/remove test accounts.
- [ ] Decide legacy `config/secure.php` secrets: rotate Byet/bridge
      credentials or securely destroy the file (developer machine).

## Ownership transfer
- [ ] [OWNER] Create school-owned Cloudflare account; migrate Worker,
      D1, KV, secrets (document 09 inventory); attach a school custom
      domain when ready (replace workers.dev address in documents).
- [ ] [OWNER] Create school-owned private git remote; push this repo
      (secrets/dumps already gitignored); confirm branch protection.
- [ ] Confirm Telegram bot ownership transfer (BotFather) to school admin.

## Data preparation (supervised, staging-rehearsed)
- [ ] School calendar imported + verified for the school year.
- [ ] Real roster enrolled (document 06); QR cards printed/distributed.
- [ ] Guardian linking sampled with staff test phones (document 05).
- [ ] [OWNER/DPO] Orphan guardian cleanup decision (228 rows at audit).
- [ ] Automation intent confirmed in writing (ON recommended after the
      above; quota note in document 16).

## Documents & training
- [ ] DPO designated; privacy pack (document 12) reviewed/approved.
- [ ] Admin/Teacher/Guard manuals (02–04) walked through live.
- [ ] Backup taken + restore drill repeated by school admin (10).
- [ ] Paper-log gate fallback drilled (13).

## Technical backlog acknowledged at turnover
- [ ] Photos: R2 migration decision (D1 BLOB 1.5 MB/file cap).
- [ ] Legacy PHP tree + root frontend copies: archive/remove (source of
      truth is `cloudflare/api-worker/site/` + `src/`).
- [ ] `attendsync-automation-tick` legacy cron: disable/repoint.
- [ ] Apply `20261215_message_unsend_audit_rename.sql` to production DB.
- [ ] CSP `'unsafe-inline'` removal when inline handlers are migrated.

## Sign-off
School administrator: ______________________  Date: __________
School head: ______________________________  Date: __________
Developer: _________________________________  Date: __________
