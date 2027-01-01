-- Additive migration: flag calendar rows that need Admin review before the
-- calendar can be marked verified. Safe / idempotent (only adds a column).
ALTER TABLE school_calendar ADD COLUMN review_required INTEGER NOT NULL DEFAULT 0;
