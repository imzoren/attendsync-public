-- Additive migration: preserve source information for calendar imports.
-- Safe on existing D1 instances (never drops data).
-- For fresh instances, schema.sql already includes these columns; this file is the explicit delta for production.
ALTER TABLE school_calendar ADD COLUMN source TEXT;
ALTER TABLE school_calendar ADD COLUMN source_ref TEXT;
