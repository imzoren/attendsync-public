-- ============================================================================
-- AttendSync - student ID counter table (atomic allocation)
-- Date: 2027-01-01
--
-- WHY
--   Student IDs (STU-YYYY-NNNNNN) were allocated by SELECT MAX(...) followed
--   later by an INSERT. Two concurrent creates read the same MAX and picked
--   the same ID; the second INSERT then failed on
--   UNIQUE constraint failed: students.qr_code / students.student_id and
--   surfaced as a 500 (observed in staging telemetry 2026-12-31).
--
--   This migration creates student_id_counters, the single-row-per-year
--   counter the Worker now claims with ONE atomic UPSERT ... RETURNING
--   statement (D1 serializes writes, so concurrent creates can never receive
--   the same number). The Worker also lazily CREATEs the table if missing
--   (same pattern as automation_lock) and floors every claim at the current
--   MAX(suffix), so the counter self-heals if rows were ever inserted
--   bypassing the allocator (imports/manual SQL). This migration is
--   therefore belt-and-braces: it seeds the counters explicitly.
--
-- SCOPE
--   New table only + one seed row per existing STU-YYYY- prefix.
--   No student rows are touched.
--
-- SAFETY
--   Idempotent (IF NOT EXISTS + ON CONFLICT MAX). Applying twice is a no-op.
--
-- RUN (after a verified D1 backup, owner-approved):
--   npx wrangler d1 execute attendsync-db --remote \
--     --file=cloudflare/d1/migrations/20270101_student_id_counter.sql
--   (staging: --config cloudflare/api-worker/wrangler.staging.toml if present)
-- ============================================================================

CREATE TABLE IF NOT EXISTS student_id_counters (
  counter_key TEXT PRIMARY KEY,
  value       INTEGER NOT NULL
);

INSERT INTO student_id_counters (counter_key, value)
SELECT 'student-seq:' || substr(student_id, 5, 4),
       MAX(CAST(substr(student_id, -6) AS INTEGER))
  FROM students
 WHERE student_id LIKE 'STU-____-%'
 GROUP BY substr(student_id, 5, 4)
ON CONFLICT(counter_key) DO UPDATE SET value = MAX(student_id_counters.value, excluded.value);
