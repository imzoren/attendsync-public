-- Quota-optimization indexes (run after D1 quota reset; idempotent).
-- Safe to apply to production: CREATE INDEX IF NOT EXISTS only.
CREATE INDEX IF NOT EXISTS idx_guardians_phone_name ON guardians(phone_number, full_name);
CREATE INDEX IF NOT EXISTS idx_students_grade_section_status ON students(grade, section, status);
CREATE INDEX IF NOT EXISTS idx_attendance_date_student ON attendance(attendance_date, student_id);