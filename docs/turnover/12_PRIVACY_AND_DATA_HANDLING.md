# 12 — Privacy and Data Handling (RA 10173 awareness)

*This document prepares material for school review. It is NOT legal advice
and does NOT claim Data Privacy Act compliance — the school's DPO/legal
review must approve policies marked **[DPO decision]**.*

Profile at handover: Agusan del Sur National Science High School
(School ID 304704). Minors' data = highest duty of care.

## Data inventory (what AttendSync holds)
| Data | Examples | Why | Access |
|---|---|---|---|
| Student identity | name, school ID, birthdate, grade/section, address | enrollment, SF2/SF4 | Admin; Teacher (own class) |
| Student photo | enrollment/gate photo | identification | Admin; Teacher (own class) |
| Attendance history | scans, marks, excuses | DepEd reporting | Admin; Teacher (own class); Guard sees today's gate view only |
| Guardian data | name, phone, relationship, Telegram chat ID/link token | absence/late alerts | Admin; Teacher (own class, limited) |
| Staff accounts | names, roles, class assignment | access control | Admin |
| System data | calendar, settings, notification ledger, backups | operations/audit | Admin |

## Processing notes
- **Telegram** is a third-party processor: linked guardians' chat IDs and
  message contents pass through Telegram. **[DPO decision]** confirm lawful
  basis + parent communication (document 05 handout supports this).
- **SMS is not configured** — no SMS provider receives data. Marketing text
  mentioning SMS must not be promised to parents.
- Photos are database blobs (no external photo host). Backups are SQL dumps
  containing personal data — encrypt and restrict (document 10).
- **Orphan guardians:** at handover, production held 228 guardian rows with
  no linked students (residue of a synthetic test cohort). **[DPO decision]**
  approve a cleanup (delete unlinked, unlinked-Telegram guardians) or a
  documented retention reason. No automatic deletion was performed.

## Access principles (implemented)
Least privilege per role (document 11); Guard cannot export personal data;
exports Admin/own-class-Teacher only; guardian opt-out honored per student;
notification ledger records delivery truthfully (sent/partial/failed/skipped).

## Retention recommendations **[DPO decision]**
- Attendance/SF records: per DepEd/school records schedule (typically
  school year + archival period — school must specify).
- Photos of transferred/dropped students: review annually.
- Backups: retain per schedule, then secure-delete (including cloud trash).
- Notification ledger/audit logs: retain with attendance records.
- Dormant guardian links (no linked student): purge at enrollment cleanup.

## Data-subject rights procedure **[DPO decision]**
Parent/student may request access, correction, or deletion of their data.
Route: written request to the school office → DPO verifies identity →
Admin exports/corrects/erases within the system → record the action.
Erasure limits: SF2/SF4 regulatory records already submitted may need
retention per DepEd rules (DPO to confirm).

## Incident response
Follow document 13. Preserve logs; notify the DPO immediately on suspected
breach (unauthorized access, lost device with sessions, leaked dump).
