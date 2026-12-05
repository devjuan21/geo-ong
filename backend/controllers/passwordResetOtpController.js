const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { validationResult } = require('express-validator');
const pool = require('../models/db');
const { disconnectUserSockets } = require('../services/socketService');
const { isGmailConfigured, sendPasswordResetOtpEmail } = require('../services/emailService');

const OTP_EXPIRY_MINUTES = 5;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;
const RESET_AUTH_EXPIRY_MINUTES = 10;

const rateBuckets = new Map();
const RATE_WINDOW_MS = 15 * 60 * 1000;

function checkRateLimit(key, maxRequests, windowMs = RATE_WINDOW_MS) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.windowStart > windowMs) {
    rateBuckets.set(key, { windowStart: now, count: 1 });
    return { allowed: true };
  }
  if (bucket.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.windowStart + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  bucket.count += 1;
  return { allowed: true };
}

function getOtpHmacSecret() {
  const secret = String(process.env.OTP_HASH_SECRET || '').trim();
  if (!secret) {
    const err = new Error('Password reset OTP service is not configured.');
    err.code = 'OTP_SECRET_MISSING';
    throw err;
  }
  return secret;
}

function hashOtp(userId, email, otp) {
  const secret = getOtpHmacSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`otp:${userId}:${String(email).toLowerCase()}:${otp}`)
    .digest('hex');
}

function hashResetAuthToken(token) {
  const secret = getOtpHmacSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`reset:${token}`)
    .digest('hex');
}

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch (_) {
    return false;
  }
}

function generateSixDigitOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function getClientIp(req) {
  return String((req && (req.ip || req.connection?.remoteAddress)) || '0.0.0.0').slice(0, 45);
}

async function logAuthSecurity(connOrPool, { userId = null, email = null, eventType, req, details = null }) {
  try {
    const ip = getClientIp(req);
    const ua = req?.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null;
    await connOrPool.query(
      `INSERT INTO auth_security_logs (user_id, attempted_email, event_type, ip_address, user_agent, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, email, eventType, ip, ua, details ? String(details).slice(0, 255) : null]
    );
  } catch (err) {
    console.warn('[PasswordResetOTP] Could not write auth_security_logs:', err.message);
  }
}

/**
 * POST /api/auth/forgot-password
 * Generates and emails a 6-digit OTP via Gmail API OAuth 2.0.
 * Always returns a generic confirmation message for unknown/inactive emails to prevent enumeration.
 */
async function requestPasswordResetOtp(req, res, { sendOtpEmail = sendPasswordResetOtpEmail } = {}) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: errors.array()[0].msg });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const clientIp = getClientIp(req);

  const ipLimit = checkRateLimit(`fp-ip:${clientIp}`, 10);
  const emailLimit = checkRateLimit(`fp-email:${email}`, 5);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    const retrySec = Math.max(ipLimit.retryAfterSec || 0, emailLimit.retryAfterSec || 0, 60);
    res.setHeader('Retry-After', String(retrySec));
    return res.status(429).json({
      error: 'Too many password reset requests. Please wait a few minutes before trying again.',
    });
  }

  if (!isGmailConfigured()) {
    return res.status(503).json({
      error: 'Password reset email service is not configured. Please contact the Barangay Bayanan EOC.',
    });
  }

  try {
    getOtpHmacSecret();
  } catch (_) {
    return res.status(503).json({
      error: 'Password reset security service is not configured.',
    });
  }

  const genericSuccess = {
    message: 'If an active GeoSafe account is registered with that email, a 6-digit verification code has been sent.',
    cooldownSeconds: RESEND_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
  };

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [userRows] = await conn.query(
      `SELECT id, name, email, status, account_status
       FROM users
       WHERE LOWER(email) = LOWER(?)
       LIMIT 1`,
      [email]
    );

    const user = userRows[0];
    if (!user || user.status !== 'active' || (user.account_status && user.account_status !== 'active')) {
      await conn.rollback();
      return res.json(genericSuccess);
    }

    const [latestRows] = await conn.query(
      `SELECT id, resend_available_at
       FROM password_reset_otps
       WHERE user_id = ? AND consumed_at IS NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [user.id]
    );

    if (latestRows[0] && latestRows[0].resend_available_at) {
      const availableMs = new Date(latestRows[0].resend_available_at).getTime();
      const remainingSec = Math.ceil((availableMs - Date.now()) / 1000);
      if (remainingSec > 0) {
        await conn.rollback();
        res.setHeader('Retry-After', String(remainingSec));
        return res.status(429).json({
          error: `Please wait ${remainingSec} seconds before requesting a new verification code.`,
          retryAfterSeconds: remainingSec,
        });
      }
    }

    // Invalidate all previous unconsumed OTPs for this user
    await conn.query(
      `UPDATE password_reset_otps
       SET consumed_at = NOW()
       WHERE user_id = ? AND consumed_at IS NULL`,
      [user.id]
    );

    const otp = generateSixDigitOtp();
    const otpHash = hashOtp(user.id, user.email, otp);

    await conn.query(
      `INSERT INTO password_reset_otps
         (user_id, email, otp_hash, expires_at, attempts, max_attempts, last_sent_at, resend_available_at, request_ip)
       VALUES (?, ?, ?, NOW() + (? || ' minutes')::interval, 0, ?, NOW(), NOW() + (? || ' seconds')::interval, ?)`,
      [
        user.id,
        user.email.toLowerCase(),
        otpHash,
        String(OTP_EXPIRY_MINUTES),
        MAX_OTP_ATTEMPTS,
        String(RESEND_COOLDOWN_SECONDS),
        clientIp,
      ]
    );

    // Send email BEFORE committing so failed delivery never leaves an active OTP or cooldown lock
    const correlationId = crypto.randomUUID();
    try {
      await sendOtpEmail({
        to: user.email,
        name: user.name,
        otp,
      });
    } catch (mailErr) {
      await conn.rollback();
      const safeDetail = [
        mailErr.code || 'GMAIL_SEND_FAILED',
        mailErr.httpStatus || '',
        mailErr.providerError || '',
        mailErr.providerMessage || '',
      ]
        .filter(Boolean)
        .join(' | ')
        .slice(0, 255);
      console.error('[PasswordResetOTP] Email delivery failed:', {
        correlationId,
        stage: 'gmail_send_otp',
        code: mailErr.code || 'GMAIL_SEND_FAILED',
        httpStatus: mailErr.httpStatus || null,
        providerError: mailErr.providerError || null,
        providerMessage: mailErr.providerMessage || mailErr.message,
      });
      await logAuthSecurity(pool, {
        userId: user.id,
        email: user.email,
        eventType: 'password_reset_email_failed',
        req,
        details: safeDetail,
      });
      return res.status(503).json({
        error: 'Unable to send verification code right now. Please try again later.',
      });
    }

    await logAuthSecurity(conn, {
      userId: user.id,
      email: user.email,
      eventType: 'password_reset_requested',
      req,
      details: 'OTP issued via Gmail API',
    });

    await conn.commit();
    return res.json(genericSuccess);
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('[PasswordResetOTP] requestPasswordResetOtp failed:', err.message);
    return res.status(500).json({ error: 'Unable to process password reset request.' });
  } finally {
    conn.release();
  }
}

/**
 * POST /api/auth/verify-reset-otp
 * Verifies the 6-digit OTP using constant-time HMAC comparison, enforces attempt limits,
 * and issues a short-lived single-use reset authorization token (10-minute expiry).
 */
async function verifyPasswordResetOtp(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: errors.array()[0].msg });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const otp = String(req.body?.otp || '').trim();
  const clientIp = getClientIp(req);

  const ipLimit = checkRateLimit(`votp-ip:${clientIp}`, 15);
  const emailLimit = checkRateLimit(`votp-email:${email}`, 10);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    const retrySec = Math.max(ipLimit.retryAfterSec || 0, emailLimit.retryAfterSec || 0, 60);
    res.setHeader('Retry-After', String(retrySec));
    return res.status(429).json({
      error: 'Too many verification attempts. Please wait a few minutes before trying again.',
    });
  }

  try {
    getOtpHmacSecret();
  } catch (_) {
    return res.status(503).json({ error: 'Password reset security service is not configured.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [userRows] = await conn.query(
      `SELECT id, email, status, account_status
       FROM users
       WHERE LOWER(email) = LOWER(?)
       LIMIT 1`,
      [email]
    );
    const user = userRows[0];
    if (!user || user.status !== 'active' || (user.account_status && user.account_status !== 'active')) {
      await conn.rollback();
      return res.status(400).json({ error: 'Invalid or expired verification code.' });
    }

    const [otpRows] = await conn.query(
      `SELECT *
       FROM password_reset_otps
       WHERE user_id = ? AND consumed_at IS NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [user.id]
    );
    const row = otpRows[0];
    if (!row || row.verified_at || new Date(row.expires_at).getTime() <= Date.now()) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Verification code is invalid or has expired. Please request a new code.',
      });
    }

    if (Number(row.attempts) >= Number(row.max_attempts)) {
      await conn.rollback();
      return res.status(429).json({
        error: 'Maximum verification attempts reached. Please request a new verification code.',
        remainingAttempts: 0,
      });
    }

    const candidateHash = hashOtp(user.id, user.email, otp);
    const isMatch = constantTimeHexEqual(candidateHash, row.otp_hash);

    if (!isMatch) {
      const nextAttempts = Number(row.attempts) + 1;
      const remainingAttempts = Math.max(0, Number(row.max_attempts) - nextAttempts);
      await conn.query(
        `UPDATE password_reset_otps
         SET attempts = ?
         WHERE id = ?`,
        [nextAttempts, row.id]
      );
      await logAuthSecurity(conn, {
        userId: user.id,
        email: user.email,
        eventType: 'password_reset_failed',
        req,
        details: `Invalid OTP attempt ${nextAttempts}/${row.max_attempts}`,
      });
      await conn.commit();

      if (remainingAttempts === 0) {
        return res.status(429).json({
          error: 'Maximum verification attempts reached. Please request a new verification code.',
          remainingAttempts: 0,
        });
      }
      return res.status(400).json({
        error: `Invalid verification code. ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining.`,
        remainingAttempts,
      });
    }

    const resetAuthorizationToken = crypto.randomBytes(32).toString('hex');
    const resetAuthHash = hashResetAuthToken(resetAuthorizationToken);

    await conn.query(
      `UPDATE password_reset_otps
       SET verified_at = NOW(),
           reset_auth_hash = ?,
           reset_auth_expires_at = NOW() + (? || ' minutes')::interval
       WHERE id = ?`,
      [resetAuthHash, String(RESET_AUTH_EXPIRY_MINUTES), row.id]
    );

    await conn.commit();
    return res.json({
      message: 'Verification code confirmed. You may now create a new password.',
      resetAuthorizationToken,
      expiresInSeconds: RESET_AUTH_EXPIRY_MINUTES * 60,
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('[PasswordResetOTP] verifyPasswordResetOtp failed:', err.message);
    return res.status(500).json({ error: 'Unable to verify code right now.' });
  } finally {
    conn.release();
  }
}

/**
 * POST /api/auth/reset-password
 * Validates single-use resetAuthorizationToken, hashes new password with bcrypt,
 * updates password_changed_at, consumes the OTP transaction, and invalidates active sockets.
 */
async function resetPasswordWithOtp(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: errors.array()[0].msg });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const resetAuthorizationToken = String(req.body?.resetAuthorizationToken || '').trim();
  const newPassword = String(req.body?.newPassword || '');
  const confirmPassword = req.body?.confirmPassword;

  if (!resetAuthorizationToken) {
    return res.status(400).json({ error: 'Password reset authorization is required.' });
  }
  if (confirmPassword !== undefined && newPassword !== String(confirmPassword)) {
    return res.status(400).json({ error: 'New password and confirmation do not match.' });
  }
  if (newPassword.length < 8 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
    return res.status(400).json({
      error: 'Password must be at least 8 characters and include uppercase, lowercase, and a number.',
    });
  }

  try {
    getOtpHmacSecret();
  } catch (_) {
    return res.status(503).json({ error: 'Password reset security service is not configured.' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [userRows] = await conn.query(
      `SELECT id, email, status, account_status
       FROM users
       WHERE LOWER(email) = LOWER(?)
       LIMIT 1
       FOR UPDATE`,
      [email]
    );
    const user = userRows[0];
    if (!user || user.status !== 'active' || (user.account_status && user.account_status !== 'active')) {
      await conn.rollback();
      return res.status(400).json({ error: 'Password reset authorization is invalid or has expired.' });
    }

    const [otpRows] = await conn.query(
      `SELECT *
       FROM password_reset_otps
       WHERE user_id = ?
         AND verified_at IS NOT NULL
         AND reset_auth_hash IS NOT NULL
         AND consumed_at IS NULL
       ORDER BY verified_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [user.id]
    );
    const row = otpRows[0];
    const candidateAuthHash = hashResetAuthToken(resetAuthorizationToken);

    if (
      !row ||
      !row.reset_auth_expires_at ||
      new Date(row.reset_auth_expires_at).getTime() <= Date.now() ||
      !constantTimeHexEqual(candidateAuthHash, row.reset_auth_hash)
    ) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Password reset authorization is invalid or has expired. Please request a new verification code.',
      });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    await conn.query(
      `UPDATE users
       SET password_hash = ?,
           must_change_password = FALSE,
           password_changed_at = NOW(),
           reset_token_hash = NULL,
           reset_token_expires = NULL,
           updated_at = NOW()
       WHERE id = ?`,
      [passwordHash, user.id]
    );

    await conn.query(
      `UPDATE password_reset_otps
       SET consumed_at = NOW()
       WHERE id = ?`,
      [row.id]
    );

    await logAuthSecurity(conn, {
      userId: user.id,
      email: user.email,
      eventType: 'password_reset_completed',
      req,
      details: 'Password reset via Email OTP',
    });

    await conn.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, new_values, ip_address, user_agent)
       VALUES (?, 'PASSWORD_RESET_OTP_COMPLETED', 'users', ?, ?, ?, ?)`,
      [
        user.id,
        String(user.id),
        JSON.stringify({ method: 'email_otp', sessions_invalidated: true }),
        getClientIp(req),
        req?.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null,
      ]
    );

    await conn.commit();
    await disconnectUserSockets(user.id).catch(() => {});

    return res.json({
      message: 'Your password has been reset successfully. You can now sign in with your new password.',
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('[PasswordResetOTP] resetPasswordWithOtp failed:', err.message);
    return res.status(500).json({ error: 'Unable to reset password right now.' });
  } finally {
    conn.release();
  }
}

module.exports = {
  requestPasswordResetOtp,
  verifyPasswordResetOtp,
  resetPasswordWithOtp,
};
