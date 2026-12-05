-- Migration: Email Notification Delivery Logs
-- Tracks per-recipient Gmail API notification delivery status, attempt count,
-- failure details, and enforces idempotency per (event_key, recipient_user_id).

CREATE TABLE IF NOT EXISTS email_notification_logs (
  id BIGSERIAL PRIMARY KEY,
  event_key VARCHAR(120) NOT NULL,
  event_type VARCHAR(40) NOT NULL CHECK (event_type IN ('verified_incident', 'admin_broadcast')),
  entity_id INTEGER NOT NULL,
  recipient_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_email VARCHAR(160) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error VARCHAR(255) DEFAULT NULL,
  provider_message_id VARCHAR(120) DEFAULT NULL,
  sent_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (event_key, recipient_user_id)
);

CREATE INDEX IF NOT EXISTS idx_email_notif_logs_event
  ON email_notification_logs (event_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_email_notif_logs_status
  ON email_notification_logs (status, updated_at DESC);
