-- =====================================================================
-- 20261215_automation_lock.sql  (critical-findings remediation, Phase 1)
-- =====================================================================
-- Single-row distributed lease for the automation tick (see
-- src/automation-lock.js). The Worker also CREATEs this table lazily
-- (IF NOT EXISTS) on first use, so applying this file is belt-and-braces
-- for schema reproducibility. Safe to run repeatedly (IF NOT EXISTS).
-- =====================================================================
CREATE TABLE IF NOT EXISTS automation_lock (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  owner      TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
