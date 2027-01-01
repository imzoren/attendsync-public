# 06 — Student Enrollment Guide (Administrator)

*Use staging (test address) to rehearse first. Production enrollment is
irreversible-ish: plan a backup before bulk loads (document 10).*

## Before enrollment
1. Confirm the school calendar is imported and **verified** (document 02).
2. Decide the ID scheme: `school_id` is the school's own number
   (e.g. ASNHS-2026-001). It must be unique. System `student_id`
   (STU-…) and QR cards are generated automatically.
3. Prepare guardian data: name, relationship, mobile number per student.
   Accurate phone numbers matter — guardian Telegram linking uses them
   for matching.

## Manual enrollment
Register Student → fill all required fields → attach photo (optional) →
Save. Then print QR cards (student + guardian) and hand the guardian card
home with document 05.

## Bulk enrollment (Excel/CSV)
1. Download template; fill: school_id, first/last name, gender, birthdate,
   grade, section, guardian name/relationship/contact, address (optional),
   enrollment_type.
2. Photos: folder **or** ZIP (≤10 MB), files named `<school_id>.jpg|png|webp`.
   - Duplicates: first file wins, rest reported.
   - Invalid/oversized/corrupt: reported by name, never silently attached.
3. **Preview** → fix errors (school_id format, duplicates, missing fields,
   phone format) → **Import** → review the summary (imported/skipped/
   failed, photos matched/missing, photo errors).
4. Import errors are kept as *pending* for correction (Import → Recent /
   errors views). Clearing pending errors deletes them — Admin only, be sure.

## After enrollment checks (acceptance)
- Spot-check 5 students: fields, photo, guardian link status.
- Print-test QR cards from Students; scan a test card as Teacher/Guard on
  staging rules (production: use a real first-day scan consciously).
- Confirm guardian QR linking works with a staff test phone (document 05)
  *before* mass distribution. Do not message real guardians during tests.

## Corrections
Edit student (photo replace/remove persists). Transfers: set learner
status / Inactive rather than deleting, to preserve SF2 history.
