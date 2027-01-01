# 17 — Android & USB Scanner Acceptance Checklist (Guard device)

**Status: NOT TESTED on a physical device** (gap closure, Dec 2026 — no
Android phone/USB scanner was available in the audit environment; browser
element checks on staging passed: manual field, camera button, bell present).
Complete this checklist on the actual gate device before official turnover.
Record device model, Android/Chrome version, scanner model, date, tester.

## Preparation
- [ ] Guard account on the target environment; device charged; school Wi-Fi/LTE confirmed.
- [ ] Test student QR cards printed (signed current format + one old-format card if available).
- [ ] USB scanner (if used) paired and tested in a notepad app first (should type digits + Enter).

## Camera
- [ ] Login → Start Camera → browser permission prompt appears → Allow → live preview.
- [ ] Scan a valid QR in bright light → TIME IN overlay with correct name/status.
- [ ] Scan same card again immediately → duplicate refused politely, no second record.
- [ ] Same card after Time-Out window opens → TIME OUT recorded.
- [ ] Switch-camera button flips front/back; Stop Camera releases the camera (indicator off).

## Manual ID
- [ ] Type a known Student ID in the manual field → Enter → same result as camera scan.
- [ ] Type an unknown ID → STUDENT NOT FOUND overlay; no record created.
- [ ] Field clears and is refocused after each submit.

## USB keyboard-emulation scanner
- [ ] With manual field focused: scan → submits on scanner Enter.
- [ ] With page body focused (not the field): rapid scan + Enter still submits (wedge capture).
- [ ] Slow typing (human pace) does NOT prematurely submit.

## Invalid / edge QRs
- [ ] Tampered QR (photocopy with altered digit) → Invalid QR / not found; check Recent Scans for no record.
- [ ] Non-AttendSync QR (e.g. a URL QR) → Invalid QR warning.
- [ ] Inactive student's card → STUDENT INACTIVE message.

## Network interruption
- [ ] Airplane mode → scan attempt → clear CONNECTION ERROR overlay (no hanging spinner).
- [ ] Reconnect → scan succeeds; Recent Scans/stats refresh; no duplicate from the failed attempt.

## Notifications bell
- [ ] Bell shows unread count for a guard notification sent by Admin; open → list renders; mark-all works; badge clears.

## Restricted access (privacy)
- [ ] Guard cannot open Students/Reports/SF2 pages or exports (403 / not listed).
- [ ] Scan overlay shows only name/status needed at the gate.

## Time behavior
- [ ] Scan before Time-In opens → "not started yet" (no record).
- [ ] Scan after Time-In closes but inside Time-Out → correct Late/Time-Out handling per windows.

## Sign-off
Device: __________________  Android: __________  Chrome: __________  Scanner: __________
Tester: ___________________  Date: ____________  Result: PASS / FAIL (circle) — failures listed: ______
