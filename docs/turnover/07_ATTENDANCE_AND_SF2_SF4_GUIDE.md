# 07 — Attendance, SF2 and SF4 Guide

## How a day is counted
Each student has Morning and Afternoon sessions. Scans and manual marks
record Present/Late/Excused/Absent per session. Merged daily status:
both Present-type → Present/Late; one attended + one Absent → **Half-Day**;
both Absent → **Absent**; Excused in either → Excused. "No Record" is
shown as No Record — it is *not* silently converted to Absent in reports
(only the automation marks Absent after Time-In closes, per policy).

## Windows (Settings → Attendance)
Time-In start/end, Late threshold, Time-Out start/warning/end per session.
Changes apply immediately to the next scan. Keep windows aligned with
actual gate hours; a wrong window misclassifies everyone.

## Automation timeline (when ON + calendar verified)
- Time-In end + cutoff: no-scan Active students → Absent (system source).
- Time-Out warning time: guardians reminded.
- Time-Out end without scan: missing-time-out alert (status unchanged).
- Day finalized (all enabled Time-In windows ended): Half-Day conversion,
  then Absent/Half-Day guardian notifications (once each, ledger-kept).

Switches: *Auto-mark absences* and *Guardian notifications* are separate.
With notifications OFF: records still classify; nothing is sent.

## SF2 (official DepEd sheet)
Record → SF2: pick month/class. Export produces the workbook **from the
official template** with the class roster grouped Male/Female/others,
school-day columns only, canonical marks, and totals. School-day columns
come from the verified calendar — an empty month usually means the
calendar for that month is missing/unverified, not a system fault.

## SF4
Reports → SF4: monthly summary per class/grade with attendance rates.
Snapshots: Generate → Finalize locks a month's figures; History lists
snapshots. Finalized snapshots are the reporting record — regenerate only
before finalization if corrections are made.

## Corrections & excuses
Teachers/Admins edit marks (reason recorded; guardians notified of manual
changes when notifications are on). Excused absences: upload proof;
absence is excluded appropriately in merges. Never edit by deleting
students — history must remain auditable.

## Month-end checklist
1. Calendar complete for the month (holidays/suspensions marked).
2. 'No Record' cells reviewed (scans missed?).
3. SF2 exported and eyeballed vs class list.
4. SF4 snapshot generated; finalized after review.
5. Backup downloaded (document 10).
