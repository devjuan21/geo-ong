const pool = require('../config/db');
const { ROLE_IDS } = require('../config/roles');
const {
  isGmailConfigured,
  sendVerifiedIncidentNotificationEmail,
  sendAdminBroadcastNotificationEmail,
} = require('./emailService');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const inMemoryDispatchedKeys = new Set();

function isValidEmailAddress(email) {
  return EMAIL_REGEX.test(String(email || '').trim());
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableMailError(err) {
  const code = String(err?.code || '');
  if (['GMAIL_OAUTH_EXPIRED', 'GMAIL_OAUTH_CONFIG', 'GMAIL_OAUTH_SCOPE', 'GMAIL_NOT_CONFIGURED'].includes(code)) {
    return false;
  }
  const status = Number(err?.httpStatus || 0);
  if (status === 400 || status === 401 || status === 403) return false;
  return true; // 429, 5xx, network/transient errors
}

async function sendWithRetry(sendFn, { maxAttempts = 3, baseDelayMs = 500 } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await sendFn();
      return { ok: true, attempts: attempt, messageId: res?.messageId || null };
    } catch (err) {
      lastErr = err;
      if (!isRetryableMailError(err) || attempt >= maxAttempts) {
        return {
          ok: false,
          attempts: attempt,
          errorCode: err?.code || 'GMAIL_SEND_FAILED',
          errorMessage: String(err?.providerMessage || err?.message || 'Delivery failed').slice(0, 255),
        };
      }
      await sleep(baseDelayMs * Math.pow(2, attempt - 1));
    }
  }
  return {
    ok: false,
    attempts: maxAttempts,
    errorCode: lastErr?.code || 'GMAIL_SEND_FAILED',
    errorMessage: String(lastErr?.message || 'Delivery failed').slice(0, 255),
  };
}

async function claimDeliveryLog({ eventKey, eventType, entityId, recipientUserId, recipientEmail }) {
  const memKey = `${eventKey}:${recipientUserId}`;
  if (inMemoryDispatchedKeys.has(memKey)) {
    return { claimed: false, logId: null };
  }
  inMemoryDispatchedKeys.add(memKey);

  try {
    const [res] = await pool.query(
      `INSERT INTO email_notification_logs
         (event_key, event_type, entity_id, recipient_user_id, recipient_email, status, attempts)
       VALUES (?, ?, ?, ?, ?, 'pending', 0)
       ON CONFLICT (event_key, recipient_user_id) DO NOTHING
       RETURNING id`,
      [eventKey, eventType, entityId, recipientUserId, recipientEmail]
    );
    const id =
      (Array.isArray(res) && res[0] && res[0].id) ||
      (res && Array.isArray(res.rows) && res.rows[0] && res.rows[0].id) ||
      (res && res.insertId) ||
      null;
    if (!id) {
      return { claimed: false, logId: null };
    }
    return { claimed: true, logId: id };
  } catch (err) {
    // Graceful fallback if migration 013 has not yet been applied
    if (String(err.message || '').includes('email_notification_logs')) {
      return { claimed: true, logId: null };
    }
    console.warn('[EmailNotifications] Log claim warning:', err.message);
    return { claimed: true, logId: null };
  }
}

async function finalizeDeliveryLog(logId, result) {
  if (!logId) return;
  try {
    await pool.query(
      `UPDATE email_notification_logs
       SET status = ?,
           attempts = ?,
           last_error = ?,
           provider_message_id = ?,
           sent_at = CASE WHEN ? = 'sent' THEN NOW() ELSE sent_at END,
           updated_at = NOW()
       WHERE id = ?`,
      [
        result.ok ? 'sent' : 'failed',
        result.attempts || 1,
        result.ok ? null : `${result.errorCode || 'ERR'}: ${result.errorMessage || ''}`.slice(0, 255),
        result.messageId || null,
        result.ok ? 'sent' : 'failed',
        logId,
      ]
    );
  } catch (err) {
    console.warn('[EmailNotifications] Log update warning:', err.message);
  }
}

/**
 * Dispatches individual Gmail API emails to eligible active Residents when an
 * independent Incident Report is verified. Never runs for Rescue Requests.
 */
async function dispatchVerifiedIncidentEmails(report, { sendEmailFn = sendVerifiedIncidentNotificationEmail, skipConfigCheck = false } = {}) {
  if (!report || !report.id) return { sent: 0, failed: 0, skipped: 0 };
  if (report.source_rescue_id || report.sourceRescueId) return { sent: 0, failed: 0, skipped: 0 };
  if (report.is_public === false || report.is_public === 0) return { sent: 0, failed: 0, skipped: 0 };
  if (!skipConfigCheck && !isGmailConfigured()) return { sent: 0, failed: 0, skipped: 0 };

  const eventKey = `verified_incident:${report.id}`;
  const [residents] = await pool.query(
    `SELECT u.id, u.name, u.email
     FROM users u
     WHERE u.role_id = ?
       AND u.status = 'active'
       AND LOWER(COALESCE(u.account_status, 'active')) = 'active'`,
    [ROLE_IDS.RESIDENT]
  );

  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const r of residents) {
    const cleanEmail = String(r.email || '').trim();
    if (!isValidEmailAddress(cleanEmail)) {
      skipped += 1;
      continue;
    }

    const claim = await claimDeliveryLog({
      eventKey,
      eventType: 'verified_incident',
      entityId: Number(report.id),
      recipientUserId: Number(r.id),
      recipientEmail: cleanEmail,
    });
    if (!claim.claimed) {
      skipped += 1;
      continue;
    }

    const result = await sendWithRetry(() =>
      sendEmailFn({
        to: cleanEmail,
        recipientName: r.name,
        referenceNumber: report.reference_number || `INC-${report.id}`,
        incidentType: report.incident_type || 'Incident',
        title: report.title || `${report.incident_type || 'Incident'} Verified`,
        description: report.description || '',
        address: report.address || report.location || 'Barangay Bayanan, Muntinlupa City',
        verifiedAt: report.verified_at || new Date().toISOString(),
      })
    );
    await finalizeDeliveryLog(claim.logId, result);

    if (result.ok) sent += 1;
    else {
      failed += 1;
      console.error('[EmailNotifications] Verified incident email failed:', {
        eventKey,
        recipientUserId: r.id,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
      });
    }
  }

  return { sent, failed, skipped };
}

/**
 * Dispatches individual Gmail API emails to the resolved audience of an
 * Admin-published Broadcast Alert.
 */
async function dispatchAdminBroadcastEmails(broadcast, recipientUserIds = [], { sendEmailFn = sendAdminBroadcastNotificationEmail, skipConfigCheck = false } = {}) {
  if (!broadcast || !broadcast.id || !Array.isArray(recipientUserIds) || recipientUserIds.length === 0) {
    return { sent: 0, failed: 0, skipped: 0 };
  }
  if (!skipConfigCheck && !isGmailConfigured()) return { sent: 0, failed: 0, skipped: 0 };

  const cleanIds = Array.from(new Set(recipientUserIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)));
  if (!cleanIds.length) return { sent: 0, failed: 0, skipped: 0 };

  const placeholders = cleanIds.map(() => '?').join(', ');
  const [users] = await pool.query(
    `SELECT id, name, email, role_id
     FROM users
     WHERE id IN (${placeholders})
       AND status = 'active'
       AND LOWER(COALESCE(account_status, 'active')) = 'active'`,
    cleanIds
  );

  const eventKey = `admin_broadcast:${broadcast.id}`;
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const u of users) {
    const cleanEmail = String(u.email || '').trim();
    if (!isValidEmailAddress(cleanEmail)) {
      skipped += 1;
      continue;
    }

    const claim = await claimDeliveryLog({
      eventKey,
      eventType: 'admin_broadcast',
      entityId: Number(broadcast.id),
      recipientUserId: Number(u.id),
      recipientEmail: cleanEmail,
    });
    if (!claim.claimed) {
      skipped += 1;
      continue;
    }

    const isResponder = Number(u.role_id) === ROLE_IDS.RESPONDER;
    const result = await sendWithRetry(() =>
      sendEmailFn({
        to: cleanEmail,
        recipientName: u.name,
        referenceNumber: broadcast.referenceNumber || `BRD-${String(broadcast.id).padStart(4, '0')}`,
        title: broadcast.title,
        message: broadcast.message,
        categoryName: broadcast.categoryName || broadcast.advisoryType || 'Advisory',
        urgencyLevel: broadcast.urgencyLevel || 'Advisory',
        broadcastedAt: broadcast.broadcastedAt,
        expiresAt: broadcast.expiresAt,
        locationAddress: broadcast.locationAddress || 'Entire Barangay Bayanan',
        appUrl: isResponder ? undefined : undefined,
      })
    );
    await finalizeDeliveryLog(claim.logId, result);

    if (result.ok) sent += 1;
    else {
      failed += 1;
      console.error('[EmailNotifications] Broadcast email failed:', {
        eventKey,
        recipientUserId: u.id,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
      });
    }
  }

  return { sent, failed, skipped };
}

module.exports = {
  dispatchVerifiedIncidentEmails,
  dispatchAdminBroadcastEmails,
  inMemoryDispatchedKeys,
};
