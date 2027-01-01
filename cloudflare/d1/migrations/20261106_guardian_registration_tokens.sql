-- ===========================================================================
-- Guardian registration tokens
--
-- Purpose: a student without a linked guardian still needs a printable,
-- scannable way for the guardian to self-register. The QR encodes a URL to the
-- public registration page carrying an opaque token; the token maps to exactly
-- one student and is single-use, expiring, and revocable.
--
-- The token itself is NOT stored. A token is "<row id>.<HMAC signature>" where
-- the signature is derived from the Worker secret, so the database only ever
-- holds the lifecycle metadata:
--   used_at     -> consumed (single use)
--   revoked_at  -> administratively revoked
--   expires_at  -> hard expiry (UTC "YYYY-MM-DD HH:MM:SS")
--
-- Additive and non-destructive: no existing table or row is touched.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS guardian_registration_tokens (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id          INTEGER NOT NULL,
  created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at          TEXT NOT NULL,
  used_at             TEXT,
  used_guardian_id    INTEGER,
  revoked_at          TEXT,
  created_by_user_id  INTEGER,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_grt_student ON guardian_registration_tokens(student_id);
CREATE INDEX IF NOT EXISTS idx_grt_expires ON guardian_registration_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_grt_active
  ON guardian_registration_tokens(student_id, used_at, revoked_at, expires_at);
