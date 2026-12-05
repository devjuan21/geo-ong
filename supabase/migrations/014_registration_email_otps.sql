-- Migration: Resident Registration Email OTP Verification
-- Stores pending Resident registration payloads (with bcrypt-hashed passwords, never plaintext)
-- and HMAC-SHA256 OTP hashes (5-minute expiry, max 5 attempts, 60-second resend cooldown).
-- Safe and idempotent for Supabase PostgreSQL; does not modify existing accounts.

CREATE TABLE IF NOT EXISTS registration_email_otps (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  otp_hash VARCHAR(128) NOT NULL,
  verification_token_hash VARCHAR(128) DEFAULT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  verification_token_expires_at TIMESTAMPTZ DEFAULT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts SMALLINT NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resend_available_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ DEFAULT NULL,
  consumed_at TIMESTAMPTZ DEFAULT NULL,
  request_ip VARCHAR(45) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_reg_email_otps_email_created
  ON registration_email_otps (LOWER(email), created_at DESC);

CREATE TABLE IF NOT EXISTS pending_resident_registrations (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  first_name VARCHAR(80) NOT NULL,
  last_name VARCHAR(80) NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  phone_number VARCHAR(30) DEFAULT NULL,
  street_address VARCHAR(255) DEFAULT NULL,
  id_photo_data_url TEXT NOT NULL,
  selfie_photo_data_url TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  request_ip VARCHAR(45) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_resident_reg_email
  ON pending_resident_registrations (LOWER(email));

CREATE INDEX IF NOT EXISTS idx_pending_resident_reg_expires
  ON pending_resident_registrations (expires_at);

ALTER TABLE resident_verification_applications
  ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE auth_security_logs
  DROP CONSTRAINT IF EXISTS auth_security_logs_event_type_check;

ALTER TABLE auth_security_logs
  ADD CONSTRAINT auth_security_logs_event_type_check CHECK (
    event_type IN (
      'login_success',
      'login_failed',
      'logout',
      'token_revoked',
      'unauthorized_role_attempt',
      'password_changed',
      'account_suspended',
      'account_reactivated',
      'password_reset_requested',
      'password_reset_completed',
      'password_reset_failed',
      'password_reset_email_failed',
      'location_verification_bypass_attempt',
      'resident_application_submitted',
      'resident_application_approved',
      'resident_application_rejected',
      'resident_verification_email_failed',
      'registration_otp_requested',
      'registration_otp_resent',
      'registration_otp_verified',
      'registration_otp_failed',
      'registration_otp_email_failed'
    )
  );
