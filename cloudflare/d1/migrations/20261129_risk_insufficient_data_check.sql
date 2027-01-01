-- Expand student_risk_cache.risk_level CHECK to include INSUFFICIENT_DATA.
-- SQLite cannot ALTER a CHECK constraint, so recreate the table.
PRAGMA foreign_keys=OFF;
CREATE TABLE student_risk_cache_new (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id           INTEGER NOT NULL UNIQUE,
  risk_level           TEXT NOT NULL DEFAULT 'LOW' CHECK (risk_level IN ('LOW','MODERATE','HIGH','INSUFFICIENT_DATA')),
  trigger_type         TEXT,
  trigger_value        TEXT,
  trigger_reasons      TEXT CHECK (trigger_reasons IS NULL OR json_valid(trigger_reasons)),
  attendance_pct       REAL,
  consecutive_absences INTEGER NOT NULL DEFAULT 0,
  consecutive_lates    INTEGER NOT NULL DEFAULT 0,
  total_absences       INTEGER NOT NULL DEFAULT 0,
  requires_intervention INTEGER NOT NULL DEFAULT 0,
  evaluated_at         TEXT DEFAULT CURRENT_TIMESTAMP,
  created_at           TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at           TEXT DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);
INSERT INTO student_risk_cache_new (id, student_id, risk_level, trigger_type, trigger_value, trigger_reasons, attendance_pct, consecutive_absences, consecutive_lates, total_absences, requires_intervention, evaluated_at, created_at, updated_at)
SELECT id, student_id, risk_level, trigger_type, trigger_value, trigger_reasons, attendance_pct, consecutive_absences, consecutive_lates, total_absences, requires_intervention, evaluated_at, created_at, updated_at
FROM student_risk_cache;
DROP TABLE student_risk_cache;
ALTER TABLE student_risk_cache_new RENAME TO student_risk_cache;
CREATE INDEX IF NOT EXISTS idx_risk_cache_student ON student_risk_cache(student_id);
CREATE INDEX IF NOT EXISTS idx_risk_cache_level ON student_risk_cache(risk_level);
PRAGMA foreign_keys=ON;