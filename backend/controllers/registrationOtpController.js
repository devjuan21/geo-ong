const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { validationResult } = require('express-validator');
const pool = require('../models/db');
const { ROLE_IDS, isValidRoleId, roleLabel } = require('../config/roles');
const { generateNextUserCode } = require('../services/userIdService');
const {
  parseAndValidateImageDataUrl,
  savePrivateIdentityPhoto,
  deletePrivateIdentityPhoto,
} = require('../services/privateStorageService');
const { isGmailConfigured, sendRegistrationOtpEmail } = require('../services/emailService');

const OTP_EXPIRY_MINUTES = 5;
const PENDING_REG_EXPIRY_MINUTES = 30;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;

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
    const err = new Error('Registration OTP security service is not configured.');
    err.code = 'OTP_SECRET_MISSING';
    throw err;
  }
  return secret;
}

function hashRegistrationOtp(email, otp) {
  const secret = getOtpHmacSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`reg-otp:${String(email).trim().toLowerCase()}:${otp}`)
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

function publicUser(row) {
  return {
    id: row.id,
    user_code: row.user_code || null,
    userCode: row.user_code || null,
    name: row.name,
    email: row.email,
    role_id: row.role_id,
    role: roleLabel(row.role_id),
    role_name: row.role_name || 'Resident',
    portal: '/index.html',
    mustChangePassword: false,
  };
}

async function logAuthSecurity(connOrPool, { userId = null, email = null, eventType, attemptedRole = null, req, details = null }) {
  try {
    const ip = getClientIp(req);
    const ua = req?.headers?.['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null;
    await connOrPool.query(
      `INSERT INTO auth_security_logs (user_id, attempted_email, event_type, attempted_role, ip_address, user_agent, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [userId, email, eventType, attemptedRole, ip, ua, details ? String(details).slice(0, 255) : null]
    );
  } catch (err) {
    console.warn('[RegistrationOTP] Could not write auth_security_logs:', err.message);
  }
}

async function cleanupExpiredPendingRegistrations(conn) {
  await conn.query(
    `DELETE FROM pending_resident_registrations
     WHERE expires_at < NOW() - INTERVAL '1 hour'`
  );
  await conn.query(
    `DELETE FROM registration_email_otps
     WHERE expires_at < NOW() - INTERVAL '24 hours' AND consumed_at IS NOT NULL`
  );
}

/**
 * POST /api/auth/register/request-otp
 * Validates Resident registration payload, stores pending registration (with bcrypt password hash),
 * generates a 6-digit OTP (HMAC-SHA256 hashed), and sends it via Gmail API OAuth 2.0.
 * Never creates an active user before OTP verification and never reveals whether an email is already registered.
 */
async function requestRegistrationOtp(req, res, { sendOtpEmail = sendRegistrationOtpEmail } = {}) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: errors.array()[0].msg, errors: errors.array() });
  }

  const {
    name,
    first_name,
    last_name,
    email: rawEmail,
    password,
    phone_number,
    phone,
    street_address,
    street,
    role,
    role_id,
    idPhotoDataUrl,
    selfiePhotoDataUrl,
  } = req.body || {};

  const email = String(rawEmail || '').trim().toLowerCase();
  const clientIp = getClientIp(req);

  // Enforce Resident-only self-registration
  if (role_id !== undefined && role_id !== null && role_id !== '') {
    if (!isValidRoleId(role_id)) {
      return res.status(400).json({ error: 'Invalid role_id.' });
    }
    if (parseInt(role_id, 10) !== ROLE_IDS.RESIDENT) {
      await logAuthSecurity(pool, {
        email,
        eventType: 'unauthorized_role_attempt',
        attemptedRole: String(role_id),
        req,
        details: 'Attempted privileged role_id during Resident OTP registration',
      });
      return res.status(403).json({ error: 'Only Resident accounts can self-register.' });
    }
  }
  if (role !== undefined && role !== null && role !== '') {
    if (String(role).trim().toLowerCase() !== 'resident') {
      await logAuthSecurity(pool, {
        email,
        eventType: 'unauthorized_role_attempt',
        attemptedRole: String(role),
        req,
        details: 'Attempted privileged role during Resident OTP registration',
      });
      return res.status(403).json({ error: 'Only Resident accounts can self-register.' });
    }
  }

  const firstNameTrimmed = first_name ? String(first_name).trim() : '';
  const lastNameTrimmed = last_name ? String(last_name).trim() : '';
  const fullName = name
    ? String(name).trim()
    : `${firstNameTrimmed} ${lastNameTrimmed}`.trim();

  if (!fullName || fullName.length < 2 || fullName.length > 120) {
    return res.status(400).json({ error: 'Full name is required (2 to 120 characters).' });
  }

  const derivedFirstName = (firstNameTrimmed || fullName.split(/\s+/)[0] || 'Resident').slice(0, 80);
  const derivedLastName = (lastNameTrimmed || fullName.split(/\s+/).slice(1).join(' ') || 'Resident').slice(0, 80);
  const cleanPhone = (phone_number || phone || '').trim().slice(0, 30) || null;
  const cleanStreet = (street_address || street || '').trim().slice(0, 255) || null;

  try {
    parseAndValidateImageDataUrl(idPhotoDataUrl, 'Barangay Address ID');
    parseAndValidateImageDataUrl(selfiePhotoDataUrl, 'Selfie holding your Barangay Address ID');
  } catch (photoErr) {
    return res.status(photoErr.statusCode || 400).json({ error: photoErr.message });
  }

  const ipLimit = checkRateLimit(`reg-ip:${clientIp}`, 10);
  const emailLimit = checkRateLimit(`reg-email:${email}`, 5);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    const retrySec = Math.max(ipLimit.retryAfterSec || 0, emailLimit.retryAfterSec || 0, 60);
    res.setHeader('Retry-After', String(retrySec));
    return res.status(429).json({
      error: 'Too many registration verification requests. Please wait a few minutes before trying again.',
      retryAfterSeconds: retrySec,
    });
  }

  if (!isGmailConfigured()) {
    return res.status(503).json({
      error: 'Email verification service is not configured. Please contact the Barangay Bayanan EOC.',
    });
  }

  try {
    getOtpHmacSecret();
  } catch (_) {
    return res.status(503).json({
      error: 'Registration security service is not configured.',
    });
  }

  const genericSuccess = {
    message: 'If this email address is eligible for registration, a 6-digit verification code has been sent.',
    cooldownSeconds: RESEND_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
  };

  const conn = await pool.getConnection().catch((err) => {
    console.error('[RegistrationOTP] DB connection error:', err.message);
    return null;
  });
  if (!conn) {
    return res.status(503).json({ error: 'Registration is temporarily unavailable. Please try again.' });
  }

  try {
    await conn.beginTransaction();
    await cleanupExpiredPendingRegistrations(conn);

    // Prevent email enumeration & duplicate accounts
    const [existingUsers] = await conn.query(
      'SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
      [email]
    );
    if (existingUsers.length) {
      await conn.rollback();
      return res.json(genericSuccess);
    }

    const [latestOtpRows] = await conn.query(
      `SELECT id, resend_available_at
       FROM registration_email_otps
       WHERE LOWER(email) = LOWER(?) AND consumed_at IS NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [email]
    );

    if (latestOtpRows[0] && latestOtpRows[0].resend_available_at) {
      const availableMs = new Date(latestOtpRows[0].resend_available_at).getTime();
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

    const passwordHash = await bcrypt.hash(password, 10);

    await conn.query(
      `INSERT INTO pending_resident_registrations
         (email, first_name, last_name, full_name, password_hash, phone_number, street_address,
          id_photo_data_url, selfie_photo_data_url, expires_at, request_ip, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW() + (? || ' minutes')::interval, ?, NOW())
       ON CONFLICT (LOWER(email))
       DO UPDATE SET
         first_name = EXCLUDED.first_name,
         last_name = EXCLUDED.last_name,
         full_name = EXCLUDED.full_name,
         password_hash = EXCLUDED.password_hash,
         phone_number = EXCLUDED.phone_number,
         street_address = EXCLUDED.street_address,
         id_photo_data_url = EXCLUDED.id_photo_data_url,
         selfie_photo_data_url = EXCLUDED.selfie_photo_data_url,
         expires_at = EXCLUDED.expires_at,
         request_ip = EXCLUDED.request_ip,
         updated_at = NOW()`,
      [
        email,
        derivedFirstName,
        derivedLastName,
        fullName,
        passwordHash,
        cleanPhone,
        cleanStreet,
        idPhotoDataUrl,
        selfiePhotoDataUrl,
        String(PENDING_REG_EXPIRY_MINUTES),
        clientIp,
      ]
    );

    // Invalidate previous unconsumed OTPs for this email
    await conn.query(
      `UPDATE registration_email_otps
       SET consumed_at = NOW()
       WHERE LOWER(email) = LOWER(?) AND consumed_at IS NULL`,
      [email]
    );

    const otp = generateSixDigitOtp();
    const otpHash = hashRegistrationOtp(email, otp);

    await conn.query(
      `INSERT INTO registration_email_otps
         (email, otp_hash, expires_at, attempts, max_attempts, last_sent_at, resend_available_at, request_ip)
       VALUES (?, ?, NOW() + (? || ' minutes')::interval, 0, ?, NOW(), NOW() + (? || ' seconds')::interval, ?)`,
      [
        email,
        otpHash,
        String(OTP_EXPIRY_MINUTES),
        MAX_OTP_ATTEMPTS,
        String(RESEND_COOLDOWN_SECONDS),
        clientIp,
      ]
    );

    // Send email BEFORE committing so failed delivery never leaves a pending registration or active OTP
    const correlationId = crypto.randomUUID();
    try {
      await sendOtpEmail({
        to: email,
        name: fullName,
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
      console.error('[RegistrationOTP] Email delivery failed:', {
        correlationId,
        stage: 'gmail_send_registration_otp',
        code: mailErr.code || 'GMAIL_SEND_FAILED',
        httpStatus: mailErr.httpStatus || null,
        providerError: mailErr.providerError || null,
        providerMessage: mailErr.providerMessage || mailErr.message,
      });
      await logAuthSecurity(pool, {
        email,
        eventType: 'registration_otp_email_failed',
        req,
        details: safeDetail,
      });
      return res.status(503).json({
        error: 'Unable to send verification code right now. Please try again later.',
      });
    }

    await conn.commit();
    await logAuthSecurity(pool, {
      email,
      eventType: 'registration_otp_requested',
      req,
      details: 'Registration OTP issued via Gmail API',
    });
    return res.json(genericSuccess);
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('[RegistrationOTP] requestRegistrationOtp failed:', err.message);
    return res.status(500).json({ error: 'Unable to process registration verification request.' });
  } finally {
    conn.release();
  }
}

/**
 * POST /api/auth/register/resend-otp
 * Re-issues a 6-digit OTP for an active pending Resident registration, enforcing a 60s cooldown.
 */
async function resendRegistrationOtp(req, res, { sendOtpEmail = sendRegistrationOtpEmail } = {}) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: errors.array()[0].msg });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const clientIp = getClientIp(req);

  const ipLimit = checkRateLimit(`reg-resend-ip:${clientIp}`, 10);
  const emailLimit = checkRateLimit(`reg-resend-email:${email}`, 5);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    const retrySec = Math.max(ipLimit.retryAfterSec || 0, emailLimit.retryAfterSec || 0, 60);
    res.setHeader('Retry-After', String(retrySec));
    return res.status(429).json({
      error: 'Too many resend requests. Please wait a few minutes before trying again.',
      retryAfterSeconds: retrySec,
    });
  }

  if (!isGmailConfigured()) {
    return res.status(503).json({
      error: 'Email verification service is not configured. Please contact the Barangay Bayanan EOC.',
    });
  }

  try {
    getOtpHmacSecret();
  } catch (_) {
    return res.status(503).json({ error: 'Registration security service is not configured.' });
  }

  const genericSuccess = {
    message: 'If this email address has a pending registration, a new 6-digit verification code has been sent.',
    cooldownSeconds: RESEND_COOLDOWN_SECONDS,
    expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
  };

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await cleanupExpiredPendingRegistrations(conn);

    const [existingUsers] = await conn.query(
      'SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
      [email]
    );
    if (existingUsers.length) {
      await conn.rollback();
      return res.json(genericSuccess);
    }

    const [pendingRows] = await conn.query(
      `SELECT id, full_name, expires_at
       FROM pending_resident_registrations
       WHERE LOWER(email) = LOWER(?)
       LIMIT 1
       FOR UPDATE`,
      [email]
    );
    const pending = pendingRows[0];
    if (!pending || new Date(pending.expires_at).getTime() <= Date.now()) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Your registration session has expired. Please submit the registration form again.',
      });
    }

    const [latestOtpRows] = await conn.query(
      `SELECT id, resend_available_at
       FROM registration_email_otps
       WHERE LOWER(email) = LOWER(?) AND consumed_at IS NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [email]
    );
    if (latestOtpRows[0] && latestOtpRows[0].resend_available_at) {
      const availableMs = new Date(latestOtpRows[0].resend_available_at).getTime();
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

    await conn.query(
      `UPDATE registration_email_otps
       SET consumed_at = NOW()
       WHERE LOWER(email) = LOWER(?) AND consumed_at IS NULL`,
      [email]
    );

    const otp = generateSixDigitOtp();
    const otpHash = hashRegistrationOtp(email, otp);

    await conn.query(
      `INSERT INTO registration_email_otps
         (email, otp_hash, expires_at, attempts, max_attempts, last_sent_at, resend_available_at, request_ip)
       VALUES (?, ?, NOW() + (? || ' minutes')::interval, 0, ?, NOW(), NOW() + (? || ' seconds')::interval, ?)`,
      [
        email,
        otpHash,
        String(OTP_EXPIRY_MINUTES),
        MAX_OTP_ATTEMPTS,
        String(RESEND_COOLDOWN_SECONDS),
        clientIp,
      ]
    );

    await conn.query(
      `UPDATE pending_resident_registrations
       SET expires_at = NOW() + (? || ' minutes')::interval, updated_at = NOW()
       WHERE id = ?`,
      [String(PENDING_REG_EXPIRY_MINUTES), pending.id]
    );

    try {
      await sendOtpEmail({
        to: email,
        name: pending.full_name,
        otp,
      });
    } catch (mailErr) {
      await conn.rollback();
      console.error('[RegistrationOTP] Resend email failed:', {
        stage: 'gmail_resend_registration_otp',
        code: mailErr.code || 'GMAIL_SEND_FAILED',
        httpStatus: mailErr.httpStatus || null,
        providerError: mailErr.providerError || null,
        providerMessage: mailErr.providerMessage || mailErr.message,
      });
      return res.status(503).json({
        error: 'Unable to send verification code right now. Please try again later.',
      });
    }

    await conn.commit();
    await logAuthSecurity(pool, {
      email,
      eventType: 'registration_otp_resent',
      req,
      details: 'Registration OTP resent via Gmail API',
    });
    return res.json(genericSuccess);
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('[RegistrationOTP] resendRegistrationOtp failed:', err.message);
    return res.status(500).json({ error: 'Unable to resend verification code.' });
  } finally {
    conn.release();
  }
}

/**
 * POST /api/auth/register/verify-otp
 * Verifies the 6-digit OTP in constant time, enforces attempt/expiry limits,
 * and atomically creates + activates the Resident account.
 */
async function verifyRegistrationOtp(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: errors.array()[0].msg });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const otp = String(req.body?.otp || '').trim();
  const clientIp = getClientIp(req);

  const ipLimit = checkRateLimit(`reg-votp-ip:${clientIp}`, 15);
  const emailLimit = checkRateLimit(`reg-votp-email:${email}`, 10);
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
    return res.status(503).json({ error: 'Registration security service is not configured.' });
  }

  const conn = await pool.getConnection();
  let savedIdPhoto = null;
  let savedSelfiePhoto = null;

  try {
    await conn.beginTransaction();

    // Serialize concurrent verification attempts for the same email
    await conn.query('SELECT pg_advisory_xact_lock(hashtext(?))', [`reg:${email}`]);

    const [existingUsers] = await conn.query(
      'SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
      [email]
    );
    if (existingUsers.length) {
      await conn.rollback();
      return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    }

    const [otpRows] = await conn.query(
      `SELECT *
       FROM registration_email_otps
       WHERE LOWER(email) = LOWER(?) AND consumed_at IS NULL
       ORDER BY created_at DESC, id DESC
       LIMIT 1
       FOR UPDATE`,
      [email]
    );
    const otpRow = otpRows[0];
    if (!otpRow || otpRow.verified_at || new Date(otpRow.expires_at).getTime() <= Date.now()) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Verification code is invalid or has expired. Please request a new code.',
      });
    }

    if (Number(otpRow.attempts) >= Number(otpRow.max_attempts)) {
      await conn.rollback();
      return res.status(429).json({
        error: 'Maximum verification attempts reached. Please request a new verification code.',
        remainingAttempts: 0,
      });
    }

    const candidateHash = hashRegistrationOtp(email, otp);
    const isMatch = constantTimeHexEqual(candidateHash, otpRow.otp_hash);

    if (!isMatch) {
      const nextAttempts = Number(otpRow.attempts) + 1;
      const remainingAttempts = Math.max(0, Number(otpRow.max_attempts) - nextAttempts);
      await conn.query(
        `UPDATE registration_email_otps
         SET attempts = ?
         WHERE id = ?`,
        [nextAttempts, otpRow.id]
      );
      await conn.commit();
      await logAuthSecurity(pool, {
        email,
        eventType: 'registration_otp_failed',
        req,
        details: `Invalid OTP attempt ${nextAttempts}/${otpRow.max_attempts}`,
      });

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

    // Load pending registration payload
    const [pendingRows] = await conn.query(
      `SELECT *
       FROM pending_resident_registrations
       WHERE LOWER(email) = LOWER(?)
       LIMIT 1
       FOR UPDATE`,
      [email]
    );
    const pending = pendingRows[0];
    if (!pending || new Date(pending.expires_at).getTime() <= Date.now()) {
      await conn.rollback();
      return res.status(400).json({
        error: 'Your registration session has expired. Please submit the registration form again.',
      });
    }

    const [roleRows] = await conn.query(
      "SELECT id, name FROM roles WHERE LOWER(name) = 'resident' LIMIT 1"
    );
    if (!roleRows.length) {
      await conn.rollback();
      return res.status(503).json({ error: 'Resident role is not configured.' });
    }
    const residentRole = roleRows[0];

    const { userCode } = await generateNextUserCode(conn, residentRole.id);
    const [userInsert] = await conn.query(
      `INSERT INTO users (user_code, name, email, password_hash, role_id, role, status, account_status)
       VALUES (?, ?, ?, ?, ?, 'resident', 'active', 'active')`,
      [userCode, pending.full_name, email, pending.password_hash, residentRole.id]
    );
    const newUserId = userInsert.insertId;

    const correlationId = crypto.randomUUID();
    savedIdPhoto = await savePrivateIdentityPhoto({
      dataUrl: pending.id_photo_data_url,
      label: 'Barangay Address ID',
      prefix: `user_${newUserId}_id`,
      correlationId,
    });
    savedSelfiePhoto = await savePrivateIdentityPhoto({
      dataUrl: pending.selfie_photo_data_url,
      label: 'Selfie holding your Barangay Address ID',
      prefix: `user_${newUserId}_selfie`,
      correlationId,
    });

    // Email verification confirms email ownership only; identity review remains 'Unverified Resident' for Admin.
    await conn.query(
      `INSERT INTO user_profiles
         (user_id, first_name, last_name, phone_number, street_address, barangay, city, province, verification_status)
       VALUES (?, ?, ?, ?, ?, 'Barangay Bayanan', 'Muntinlupa City', 'Metro Manila', 'Unverified Resident')`,
      [
        newUserId,
        pending.first_name,
        pending.last_name,
        pending.phone_number,
        pending.street_address,
      ]
    );

    await conn.query(
      `INSERT INTO resident_verification_applications
         (user_id, status, id_photo_path, id_photo_mime, id_photo_size,
          selfie_photo_path, selfie_photo_mime, selfie_photo_size, email_verified, email_verified_at, submitted_at)
       VALUES (?, 'active', ?, ?, ?, ?, ?, ?, TRUE, NOW(), NOW())`,
      [
        newUserId,
        savedIdPhoto.storageRef,
        savedIdPhoto.mimeType,
        savedIdPhoto.byteLength,
        savedSelfiePhoto.storageRef,
        savedSelfiePhoto.mimeType,
        savedSelfiePhoto.byteLength,
      ]
    );

    await conn.query(
      `UPDATE registration_email_otps
       SET verified_at = NOW(), consumed_at = NOW()
       WHERE id = ?`,
      [otpRow.id]
    );

    await conn.query(
      `DELETE FROM pending_resident_registrations
       WHERE id = ?`,
      [pending.id]
    );

    await conn.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, new_values, ip_address, user_agent)
       VALUES (?, 'USER_REGISTERED', 'USER_MANAGEMENT', ?, ?, ?, ?)`,
      [
        newUserId,
        String(newUserId),
        JSON.stringify({
          user_code: userCode,
          name: pending.full_name,
          email,
          role: residentRole.name,
          role_id: residentRole.id,
          barangay: 'Barangay Bayanan',
          account_status: 'active',
          email_verified: true,
          has_identity_documents: true,
          status: 'SUCCESS',
        }),
        clientIp,
        req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 255) : null,
      ]
    );

    await conn.commit();
    await logAuthSecurity(pool, {
      userId: newUserId,
      email,
      eventType: 'registration_otp_verified',
      req,
      details: 'Resident email verified and account activated',
    });

    const row = {
      id: newUserId,
      user_code: userCode,
      name: pending.full_name,
      email,
      role_id: residentRole.id,
      role_name: residentRole.name,
      account_status: 'active',
    };

    return res.status(201).json({
      message: 'Email verified and Resident account created. Please sign in with your new account.',
      user: publicUser(row),
      redirectTo: '/login.html',
    });
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (savedIdPhoto?.storageRef) {
      deletePrivateIdentityPhoto(savedIdPhoto.storageRef).catch(() => {});
    }
    if (savedSelfiePhoto?.storageRef) {
      deletePrivateIdentityPhoto(savedSelfiePhoto.storageRef).catch(() => {});
    }
    if (err.code === 'ER_DUP_ENTRY' || err.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    }
    console.error('[RegistrationOTP] verifyRegistrationOtp failed:', err.message);
    if (err.isStorageError || String(err.code || '').startsWith('STORAGE_')) {
      return res.status(503).json({
        error: `Identity photo storage is currently unavailable (${err.code || 'STORAGE_UPLOAD_FAILED'}). Please try again.`,
      });
    }
    return res.status(500).json({ error: 'Unable to complete registration verification.' });
  } finally {
    conn.release();
  }
}

module.exports = {
  requestRegistrationOtp,
  resendRegistrationOtp,
  verifyRegistrationOtp,
  checkRateLimit,
};
