# 13 — Disaster Recovery and Incident Response

## Recovery objectives (recommended targets)
- **RPO ≤ 1 school day** (daily attendance is re-keyable from gate logs;
  database backup weekly — tighten to daily exports during enrollment).
- **RTO ≤ 1 school day** with developer assistance; ≤ 2 days without.

## Scenarios
### Worker deployed broken (app down, data fine)
Dashboard → Workers → `attendsync-api` → Deployments → **Roll back** to
previous version. Verify `/api/health` and a login. (Minutes.)

### Database damaged / bad import
Restore per document 10 (isolated verify first, then owner-approved
production import). Gate falls back to **paper log** meanwhile: time,
student name/ID, in/out — Teacher/Admin encode later the same day.

### "Database temporarily unavailable" / quota exhausted (D1 code 7500)
Do NOT keep refreshing — every probe spends quota. Wait for the UTC
midnight reset (08:00 Manila). Then check `wrangler d1 info` rows-read;
if idle usage is again very high, escalate (cron/caching fix — document
16) before re-enabling heavy use. Login fails only because it needs D1;
`/api/health` staying green with red logins is the signature.

### Lost administrator access (break-glass)
1. Verify requester identity in person (school administration).
2. A second Admin (create one during turnover — document 15) resets the
   password from Users page. Sessions revoke automatically.
3. If NO admin access exists: owner + developer use Cloudflare dashboard
   account recovery, then `wrangler` to reset the hash via a reviewed
   one-off SQL UPDATE with a fresh bcrypt hash generated offline.
   Record the incident; force password change at next sign-in.

### Telegram broken (bot token/webhook)
Symptoms: linking fails, sends record `failed`. Check Worker secrets
present (names in document 09); re-set webhook via BotFather procedure
(document 09) only with owner approval. Attendance continues normally;
guardian messages queue as ledger `failed` (not marked sent).

### Suspected data breach / compromised account
1. Admin resets the account password immediately (revokes sessions).
2. Preserve evidence: note times, users, actions; export DB backup
   *before* changes if safe to do so.
3. Notify school head + DPO same day (document 12). Do not announce
   externally beyond the school's direction.

## Contacts/escalation **[fill at turnover]**
- School system administrator: __________
- School head: __________
- Data Protection Officer: __________
- Developer/support: __________
- Cloudflare account owner: __________ (migrate to school account — doc 15)

## Drills
Restore drill: passed Dec 2026 (isolated local restore + FK check + app
boot). Paper-log fallback drill: recommend once per term at the gate.
