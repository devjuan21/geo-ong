-- Migration: Self-Service Email OTP Password Reset
-- Stores HMAC-SHA256 OTP hashes (5-minute expiry), attempt counters (max 5),
-- 60-second resend cooldown, and single-use password-reset authorization hashes (10-minute expiry).
-- Apply safely in Supabase SQL Editor; do not drop historical tables.

CREATE TABLE IF NOT EXISTS password_reset_otps (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email VARCHAR(160) NOT NULL,
  otp_hash VARCHAR(128) NOT NULL,
  reset_auth_hash VARCHAR(128) DEFAULT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  reset_auth_expires_at TIMESTAMPTZ DEFAULT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts SMALLINT NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resend_available_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ DEFAULT NULL,
  consumed_at TIMESTAMPTZ DEFAULT NULL,
  request_ip VARCHAR(45) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_pwd_reset_otps_user_created
  ON password_reset_otps (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pwd_reset_otps_email_created
  ON password_reset_otps (LOWER(email), created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pwd_reset_otps_auth_hash
  ON password_reset_otps (reset_auth_hash)
  WHERE reset_auth_hash IS NOT NULL AND consumed_at IS NULL;
