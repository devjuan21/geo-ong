const crypto = require('crypto');
const { google } = require('googleapis');

const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeaderValue(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function encodeSubjectHeader(subject) {
  const clean = sanitizeHeaderValue(subject);
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function stripEnvQuotes(value) {
  const s = String(value ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function extractBareEmail(value) {
  const clean = stripEnvQuotes(value);
  const angleMatch = clean.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  return (angleMatch ? angleMatch[1] : clean).trim();
}

function getGmailConfig() {
  const clientId = stripEnvQuotes(process.env.GOOGLE_CLIENT_ID || '');
  const clientSecret = stripEnvQuotes(process.env.GOOGLE_CLIENT_SECRET || '');
  const redirectUri = stripEnvQuotes(
    process.env.GOOGLE_REDIRECT_URI || 'https://developers.google.com/oauthplayground'
  );
  const refreshToken = stripEnvQuotes(process.env.GMAIL_REFRESH_TOKEN || '');
  const senderEmail = extractBareEmail(process.env.GMAIL_SENDER_EMAIL || '');

  return {
    clientId,
    clientSecret,
    redirectUri,
    refreshToken,
    senderEmail,
    scope: GMAIL_SEND_SCOPE,
  };
}

function isGmailConfigured() {
  const cfg = getGmailConfig();
  return Boolean(
    cfg.clientId &&
      cfg.clientSecret &&
      cfg.redirectUri &&
      cfg.refreshToken &&
      cfg.senderEmail
  );
}

function createOAuth2Client(cfg = getGmailConfig()) {
  if (!cfg.clientId || !cfg.clientSecret || !cfg.redirectUri || !cfg.refreshToken) {
    const err = new Error('Gmail API OAuth 2.0 credentials are not configured.');
    err.code = 'GMAIL_NOT_CONFIGURED';
    throw err;
  }
  const oauth2Client = new google.auth.OAuth2(
    cfg.clientId,
    cfg.clientSecret,
    cfg.redirectUri
  );
  oauth2Client.setCredentials({ refresh_token: cfg.refreshToken });
  return oauth2Client;
}

function buildMimeMessage({ from, to, subject, text, html }) {
  const cleanFrom = sanitizeHeaderValue(from);
  const cleanTo = sanitizeHeaderValue(to);
  const encodedSubject = encodeSubjectHeader(subject);
  const plainBody = String(text || '');

  const baseHeaders = [
    `From: ${cleanFrom}`,
    `To: ${cleanTo}`,
    `Subject: ${encodedSubject}`,
    'MIME-Version: 1.0',
  ];

  let rawMessage;
  if (html) {
    const boundary = `geosafe_${crypto.randomBytes(12).toString('hex')}`;
    const htmlBody = String(html);
    rawMessage = [
      ...baseHeaders,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(plainBody, 'utf8').toString('base64'),
      '',
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(htmlBody, 'utf8').toString('base64'),
      '',
      `--${boundary}--`,
      '',
    ].join('\r\n');
  } else {
    rawMessage = [
      ...baseHeaders,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(plainBody, 'utf8').toString('base64'),
      '',
    ].join('\r\n');
  }

  return Buffer.from(rawMessage, 'utf8').toString('base64url');
}

function toSafeGmailError(err) {
  const httpStatus = Number(err?.response?.status || err?.status || 0) || null;
  const rawErr = err?.response?.data?.error;
  const providerError =
    (typeof rawErr === 'string' ? rawErr : rawErr?.status || err?.errors?.[0]?.reason) ||
    (typeof err?.code === 'string' ? err.code : null);
  const rawDesc =
    err?.response?.data?.error_description ||
    (typeof rawErr === 'object' ? rawErr?.message : null) ||
    err?.message ||
    'Gmail API request failed';

  // Redact any token-like strings just in case
  const providerMessage = String(rawDesc)
    .replace(/ya29\.[A-Za-z0-9._-]+/g, '[REDACTED_TOKEN]')
    .replace(/1\/\/[A-Za-z0-9._-]+/g, '[REDACTED_TOKEN]')
    .slice(0, 200);

  const oauthErr = String(providerError || '').toLowerCase();
  const oauthDesc = String(providerMessage || '').toLowerCase();

  if (
    oauthErr === 'invalid_grant' ||
    oauthDesc.includes('expired') ||
    oauthDesc.includes('revoked') ||
    oauthDesc.includes('invalid_grant')
  ) {
    const safe = new Error(
      'Gmail OAuth refresh token is expired or revoked. Reauthorize via Google OAuth 2.0 Playground and update GMAIL_REFRESH_TOKEN.'
    );
    safe.code = 'GMAIL_OAUTH_EXPIRED';
    safe.httpStatus = httpStatus;
    safe.providerError = providerError || 'invalid_grant';
    safe.providerMessage = providerMessage;
    return safe;
  }

  if (oauthErr === 'invalid_client' || oauthErr === 'unauthorized_client') {
    const safe = new Error(
      'Gmail OAuth client credentials or redirect URI are invalid.'
    );
    safe.code = 'GMAIL_OAUTH_CONFIG';
    safe.httpStatus = httpStatus;
    safe.providerError = providerError;
    safe.providerMessage = providerMessage;
    return safe;
  }

  if (
    httpStatus === 403 &&
    (oauthDesc.includes('insufficient') || oauthDesc.includes('scope') || oauthErr.includes('insufficient'))
  ) {
    const safe = new Error(
      'Gmail API permission/scope error. Ensure https://www.googleapis.com/auth/gmail.send is authorized and Gmail API is enabled.'
    );
    safe.code = 'GMAIL_OAUTH_SCOPE';
    safe.httpStatus = httpStatus;
    safe.providerError = providerError || 'insufficientPermissions';
    safe.providerMessage = providerMessage;
    return safe;
  }

  if (err?.code === 'GMAIL_NOT_CONFIGURED') {
    return err;
  }

  const safe = new Error('Gmail API email delivery failed.');
  safe.code = 'GMAIL_SEND_FAILED';
  safe.httpStatus = httpStatus;
  safe.providerError = providerError;
  safe.providerMessage = providerMessage;
  return safe;
}

async function sendMail({ to, subject, text, html }, { gmailClient } = {}) {
  const recipient = sanitizeHeaderValue(to);
  if (!recipient) {
    throw new Error('Recipient email address is required.');
  }

  const cfg = getGmailConfig();
  if (!cfg.senderEmail) {
    const err = new Error('GMAIL_SENDER_EMAIL is not configured.');
    err.code = 'GMAIL_NOT_CONFIGURED';
    throw err;
  }

  const raw = buildMimeMessage({
    from: `GeoSafe Barangay Bayanan <${cfg.senderEmail}>`,
    to: recipient,
    subject,
    text,
    html,
  });

  try {
    let gmail = gmailClient;
    if (!gmail) {
      const auth = createOAuth2Client(cfg);
      gmail = google.gmail({ version: 'v1', auth });
    }

    const res = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw },
    });

    return {
      messageId: res?.data?.id || null,
      threadId: res?.data?.threadId || null,
    };
  } catch (err) {
    throw toSafeGmailError(err);
  }
}

async function sendPasswordAssistanceSubmittedEmail({ to, fullName, ticketReference }, opts) {
  const safeName = escapeHtml(fullName || 'Resident / Responder');
  const safeRef = escapeHtml(ticketReference);
  return sendMail(
    {
      to,
      subject: `GeoSafe Password Assistance Request Received (${ticketReference})`,
      text: [
        `Hello ${fullName || 'Resident / Responder'},`,
        '',
        `We have received your GeoSafe password assistance request (Reference: ${ticketReference}).`,
        'An Administrator will review your request and verify your identity before issuing any account reset.',
        '',
        'If you did not submit this request, you may ignore this email.',
        '',
        'GeoSafe Emergency Operations — Barangay Bayanan',
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #172033; line-height: 1.5; max-width: 560px;">
          <h2 style="margin: 0 0 12px; font-size: 18px; color: #0f172a;">Password Assistance Request Received</h2>
          <p>Hello ${safeName},</p>
          <p>We have received your GeoSafe password assistance request:</p>
          <p style="padding: 10px 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; font-family: monospace; font-weight: bold;">
            Reference: ${safeRef}
          </p>
          <p>An Administrator will review your request and verify your identity before issuing any account reset.</p>
          <p style="font-size: 12px; color: #64748b;">If you did not submit this request, you may safely ignore this email.</p>
        </div>
      `,
    },
    opts
  );
}

async function sendPasswordAssistanceApprovedEmail(
  { to, name, ticketReference, userCode, temporaryPassword },
  opts
) {
  const safeName = escapeHtml(name || 'GeoSafe User');
  const safeRef = escapeHtml(ticketReference);
  const safeCode = escapeHtml(userCode || '');
  const safeTemp = escapeHtml(temporaryPassword);

  return sendMail(
    {
      to,
      subject: `GeoSafe Password Assistance Approved (${ticketReference})`,
      text: [
        `Hello ${name || 'GeoSafe User'},`,
        '',
        `Your password assistance request (${ticketReference}) has been approved after identity verification.`,
        userCode ? `Account Code: ${userCode}` : '',
        `Temporary Password: ${temporaryPassword}`,
        '',
        'For your security, you will be required to change this temporary password immediately after signing in.',
        '',
        'GeoSafe Emergency Operations — Barangay Bayanan',
      ]
        .filter(Boolean)
        .join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #172033; line-height: 1.5; max-width: 560px;">
          <h2 style="margin: 0 0 12px; font-size: 18px; color: #0f172a;">Password Assistance Approved</h2>
          <p>Hello ${safeName},</p>
          <p>Your password assistance request (<strong>${safeRef}</strong>) has been approved after identity verification.</p>
          <div style="padding: 12px 14px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; margin: 12px 0;">
            ${safeCode ? `<div style="font-size: 12px; color: #475569; margin-bottom: 4px;">Account Code: <strong>${safeCode}</strong></div>` : ''}
            <div style="font-size: 13px; color: #0f172a;">Temporary Password: <code style="font-size: 15px; font-weight: bold; background: #e2e8f0; padding: 2px 6px; border-radius: 4px;">${safeTemp}</code></div>
          </div>
          <p><strong>Important:</strong> You will be required to change this temporary password immediately after signing in.</p>
        </div>
      `,
    },
    opts
  );
}

async function sendPasswordAssistanceRejectedEmail(
  { to, name, ticketReference, reason },
  opts
) {
  const safeName = escapeHtml(name || 'GeoSafe User');
  const safeRef = escapeHtml(ticketReference);
  const safeReason = escapeHtml(reason || 'Identity could not be verified.');

  return sendMail(
    {
      to,
      subject: `GeoSafe Password Assistance Update (${ticketReference})`,
      text: [
        `Hello ${name || 'GeoSafe User'},`,
        '',
        `Your GeoSafe password assistance request (${ticketReference}) could not be approved.`,
        `Reason: ${reason || 'Identity could not be verified.'}`,
        '',
        'Please contact Barangay Bayanan Emergency Operations directly if you need further assistance.',
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #172033; line-height: 1.5; max-width: 560px;">
          <h2 style="margin: 0 0 12px; font-size: 18px; color: #0f172a;">Password Assistance Request Update</h2>
          <p>Hello ${safeName},</p>
          <p>Your GeoSafe password assistance request (<strong>${safeRef}</strong>) could not be approved.</p>
          <p style="padding: 10px 14px; background: #fff1f2; border: 1px solid #fecdd3; border-radius: 6px; color: #9f1239;">
            <strong>Reason:</strong> ${safeReason}
          </p>
          <p style="font-size: 12px; color: #64748b;">Please contact Barangay Bayanan Emergency Operations directly if you need further assistance.</p>
        </div>
      `,
    },
    opts
  );
}

async function sendPasswordResetOtpEmail({ to, name, otp }, opts) {
  const safeName = escapeHtml(name || 'GeoSafe User');
  const safeOtp = escapeHtml(otp);

  return sendMail(
    {
      to,
      subject: 'GeoSafe Password Reset Verification Code',
      text: [
        `Hello ${name || 'GeoSafe User'},`,
        '',
        'We received a request to reset your GeoSafe account password.',
        `Your 6-digit verification code is: ${otp}`,
        '',
        'This code expires in 5 minutes.',
        'Do not share this code with anyone. GeoSafe staff will never ask you for this code.',
        '',
        'If you did not request a password reset, you may safely ignore this email.',
        '',
        'GeoSafe Emergency Operations — Barangay Bayanan',
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #172033; line-height: 1.5; max-width: 560px;">
          <div style="background: #0B203B; color: #ffffff; padding: 14px 18px; border-radius: 8px 8px 0 0;">
            <strong style="font-size: 15px;">GeoSafe — Barangay Bayanan</strong>
          </div>
          <div style="padding: 20px 18px; border: 1px solid #cbd5e1; border-top: none; border-radius: 0 0 8px 8px;">
            <h2 style="margin: 0 0 12px; font-size: 18px; color: #0f172a;">Password Reset Verification Code</h2>
            <p>Hello ${safeName},</p>
            <p>We received a request to reset your GeoSafe account password. Enter the verification code below:</p>
            <div style="margin: 16px 0; padding: 14px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; text-align: center;">
              <span style="font-family: monospace; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #0B203B;">${safeOtp}</span>
            </div>
            <p style="font-size: 13px; color: #0f172a;"><strong>This code expires in 5 minutes.</strong></p>
            <p style="font-size: 12px; color: #9f1239; background: #fff1f2; border: 1px solid #fecdd3; padding: 8px 12px; border-radius: 6px;">
              <strong>Security Warning:</strong> Never share this code with anyone. GeoSafe administrators and responders will never ask for your OTP.
            </p>
            <p style="font-size: 12px; color: #64748b; margin-top: 12px;">
              If you did not request a password reset, you may safely ignore this email.
            </p>
          </div>
        </div>
      `,
    },
    opts
  );
}

async function sendRegistrationOtpEmail({ to, name, otp }, opts) {
  const safeName = escapeHtml(name || 'Barangay Bayanan Resident');
  const safeOtp = escapeHtml(otp);
  const logoUrl = `${getAppBaseUrl()}/geosafe-logo.png`;

  return sendMail(
    {
      to,
      subject: 'GeoSafe Account Registration Verification Code',
      text: [
        `Hello ${name || 'Barangay Bayanan Resident'},`,
        '',
        'Thank you for registering for a GeoSafe Resident account in Barangay Bayanan.',
        `Your 6-digit email verification code is: ${otp}`,
        '',
        'This code expires in 5 minutes.',
        'Enter this code in the GeoSafe registration screen to verify your email address and activate your Resident account.',
        '',
        'Security Notice: Never share this code with anyone. GeoSafe administrators and responders will never ask you for this code.',
        'If you did not initiate this registration, you may safely ignore this email.',
        '',
        'GeoSafe Emergency Operations — Barangay Bayanan, Muntinlupa City',
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #172033; line-height: 1.5; max-width: 560px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #ffffff;">
          <div style="background: #0B203B; color: #ffffff; padding: 16px 20px; display: flex; align-items: center;">
            <img src="${escapeHtml(logoUrl)}" alt="GeoSafe" width="30" height="30" style="border-radius: 50%; margin-right: 12px; vertical-align: middle;">
            <span style="font-size: 15px; font-weight: bold; vertical-align: middle;">GeoSafe — Barangay Bayanan</span>
          </div>
          <div style="padding: 22px 20px;">
            <h2 style="margin: 0 0 10px; font-size: 18px; color: #0f172a;">Verify Your Email Address</h2>
            <p style="margin: 0 0 12px; font-size: 14px; color: #334155;">Hello ${safeName},</p>
            <p style="margin: 0 0 14px; font-size: 14px; color: #334155;">
              Thank you for registering for a GeoSafe Resident account. Enter the 6-digit verification code below to confirm your email address and complete registration:
            </p>
            <div style="margin: 16px 0; padding: 14px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; text-align: center;">
              <span style="font-family: monospace; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #0B203B;">${safeOtp}</span>
            </div>
            <p style="font-size: 13px; color: #0f172a; margin: 0 0 12px;"><strong>This code expires in 5 minutes.</strong></p>
            <p style="font-size: 12px; color: #9f1239; background: #fff1f2; border: 1px solid #fecdd3; padding: 8px 12px; border-radius: 6px; margin: 0 0 12px;">
              <strong>Security Warning:</strong> Never share this code with anyone. GeoSafe administrators and responders will never ask for your OTP.
            </p>
            <p style="font-size: 12px; color: #64748b; margin: 0;">
              If you did not initiate this registration, you may safely ignore this email.
            </p>
          </div>
          <div style="background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 12px 20px; font-size: 11px; color: #64748b;">
            GeoSafe Disaster Preparedness and Emergency Response System — Barangay Bayanan, Muntinlupa City.
          </div>
        </div>
      `,
    },
    opts
  );
}

function getAppBaseUrl() {
  const raw = stripEnvQuotes(
    process.env.APP_BASE_URL || process.env.FRONTEND_URL || 'https://geo-ong.onrender.com'
  );
  return raw.replace(/\/+$/, '');
}

function formatManilaDateTime(value) {
  const d = value ? new Date(value) : new Date();
  if (Number.isNaN(d.getTime())) return 'Just now';
  return d.toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }) + ' (PHT)';
}

async function sendVerifiedIncidentNotificationEmail(
  {
    to,
    recipientName,
    referenceNumber,
    incidentType,
    title,
    description,
    address,
    verifiedAt,
    incidentUrl,
  },
  opts
) {
  const baseUrl = getAppBaseUrl();
  const openUrl = incidentUrl || `${baseUrl}/hazard-alerts.html`;
  const logoUrl = `${baseUrl}/assets/icons/geosafe-logo.jpg`;
  const safeName = escapeHtml(recipientName || 'Resident');
  const safeCategory = escapeHtml(incidentType || 'Community Incident');
  const safeTitle = escapeHtml(title || `${incidentType || 'Incident'} Verified`);
  const safeDesc = escapeHtml(description || 'A community incident report has been verified by GeoSafe responders.');
  const safeAddr = escapeHtml(address || 'Barangay Bayanan, Muntinlupa City');
  const safeRef = escapeHtml(referenceNumber || '');
  const safeTime = escapeHtml(formatManilaDateTime(verifiedAt));
  const safeOpenUrl = escapeHtml(openUrl);

  return sendMail(
    {
      to,
      subject: `GeoSafe Verified Incident Alert: ${incidentType || 'Incident'}${referenceNumber ? ` (${referenceNumber})` : ''}`,
      text: [
        `Hello ${recipientName || 'Resident'},`,
        '',
        'A community incident report in Barangay Bayanan has been verified.',
        `Category: ${incidentType || 'Incident'}`,
        referenceNumber ? `Reference: ${referenceNumber}` : '',
        `Title: ${title || incidentType || 'Verified Incident'}`,
        `Location: ${address || 'Barangay Bayanan, Muntinlupa City'}`,
        `Verified At: ${formatManilaDateTime(verifiedAt)}`,
        '',
        `Details: ${description || ''}`,
        '',
        `Open GeoSafe to view details: ${openUrl}`,
        '',
        'GeoSafe Emergency Operations — Barangay Bayanan, Muntinlupa City',
      ]
        .filter(Boolean)
        .join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #172033; line-height: 1.5; max-width: 600px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #ffffff;">
          <div style="background: #0B203B; color: #ffffff; padding: 16px 20px; display: flex; align-items: center;">
            <img src="${escapeHtml(logoUrl)}" alt="GeoSafe" width="32" height="32" style="border-radius: 50%; margin-right: 12px; vertical-align: middle;">
            <span style="font-size: 16px; font-weight: bold; vertical-align: middle;">GeoSafe — Barangay Bayanan</span>
          </div>
          <div style="padding: 22px 20px;">
            <div style="margin-bottom: 12px;">
              <span style="display: inline-block; padding: 3px 10px; border-radius: 9999px; background: #ECFDF5; color: #047857; border: 1px solid #A7F3D0; font-size: 11px; font-weight: bold; text-transform: uppercase;">Verified Incident</span>
              <span style="display: inline-block; padding: 3px 10px; border-radius: 9999px; background: #EFF6FF; color: #1D4ED8; border: 1px solid #BFDBFE; font-size: 11px; font-weight: bold; margin-left: 6px;">${safeCategory}</span>
            </div>
            <h2 style="margin: 0 0 10px; font-size: 19px; color: #0f172a;">${safeTitle}</h2>
            <p style="margin: 0 0 14px; font-size: 14px; color: #334155;">Hello ${safeName}, an incident report has been verified and published to the community safety map.</p>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px; margin-bottom: 16px; font-size: 13px;">
              ${safeRef ? `<div style="margin-bottom: 6px;"><strong>Reference:</strong> ${safeRef}</div>` : ''}
              <div style="margin-bottom: 6px;"><strong>Verified Location:</strong> ${safeAddr}</div>
              <div style="margin-bottom: 6px;"><strong>Verified Time:</strong> ${safeTime}</div>
              <div style="margin-top: 8px; color: #334155;">${safeDesc}</div>
            </div>
            <a href="${safeOpenUrl}" style="display: inline-block; background: #164579; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 13px; padding: 11px 20px; border-radius: 6px;">Open GeoSafe</a>
          </div>
          <div style="background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 12px 20px; font-size: 11px; color: #64748b;">
            GeoSafe Disaster Preparedness and Emergency Response System — Barangay Bayanan, Muntinlupa City.
          </div>
        </div>
      `,
    },
    opts
  );
}

async function sendAdminBroadcastNotificationEmail(
  {
    to,
    recipientName,
    referenceNumber,
    title,
    message,
    categoryName,
    urgencyLevel,
    broadcastedAt,
    expiresAt,
    locationAddress,
    appUrl,
  },
  opts
) {
  const baseUrl = getAppBaseUrl();
  const openUrl = appUrl || `${baseUrl}/hazard-alerts.html`;
  const logoUrl = `${baseUrl}/assets/icons/geosafe-logo.jpg`;
  const safeName = escapeHtml(recipientName || 'GeoSafe Member');
  const safeTitle = escapeHtml(title || 'Emergency Operations Broadcast');
  const safeMsg = escapeHtml(message || '');
  const safeCategory = escapeHtml(categoryName || 'Advisory');
  const safeUrgency = escapeHtml(urgencyLevel || 'Advisory');
  const safeRef = escapeHtml(referenceNumber || '');
  const safePub = escapeHtml(formatManilaDateTime(broadcastedAt));
  const safeExp = expiresAt ? escapeHtml(formatManilaDateTime(expiresAt)) : 'Until further notice';
  const safeLoc = escapeHtml(locationAddress || 'Entire Barangay Bayanan');
  const safeOpenUrl = escapeHtml(openUrl);

  return sendMail(
    {
      to,
      subject: `GeoSafe ${urgencyLevel || 'Emergency'} Broadcast: ${title || 'Official Advisory'}`,
      text: [
        `Hello ${recipientName || 'GeoSafe Member'},`,
        '',
        `Official GeoSafe Broadcast (${urgencyLevel || 'Advisory'} — ${categoryName || 'Advisory'})`,
        referenceNumber ? `Reference: ${referenceNumber}` : '',
        `Title: ${title || ''}`,
        `Location Coverage: ${locationAddress || 'Entire Barangay Bayanan'}`,
        `Published: ${formatManilaDateTime(broadcastedAt)}`,
        `Expires: ${expiresAt ? formatManilaDateTime(expiresAt) : 'Until further notice'}`,
        '',
        message || '',
        '',
        `Open GeoSafe: ${openUrl}`,
        '',
        'GeoSafe Emergency Operations — Barangay Bayanan, Muntinlupa City',
      ]
        .filter(Boolean)
        .join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; color: #172033; line-height: 1.5; max-width: 600px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #ffffff;">
          <div style="background: #0B203B; color: #ffffff; padding: 16px 20px; display: flex; align-items: center;">
            <img src="${escapeHtml(logoUrl)}" alt="GeoSafe" width="32" height="32" style="border-radius: 50%; margin-right: 12px; vertical-align: middle;">
            <span style="font-size: 16px; font-weight: bold; vertical-align: middle;">GeoSafe — Emergency Operations Broadcast</span>
          </div>
          <div style="padding: 22px 20px;">
            <div style="margin-bottom: 12px;">
              <span style="display: inline-block; padding: 3px 10px; border-radius: 9999px; background: #FEF2F2; color: #B91C1C; border: 1px solid #FECACA; font-size: 11px; font-weight: bold; text-transform: uppercase;">${safeUrgency}</span>
              <span style="display: inline-block; padding: 3px 10px; border-radius: 9999px; background: #F1F5F9; color: #334155; border: 1px solid #CBD5E1; font-size: 11px; font-weight: bold; margin-left: 6px;">${safeCategory}</span>
            </div>
            <h2 style="margin: 0 0 10px; font-size: 19px; color: #0f172a;">${safeTitle}</h2>
            <p style="margin: 0 0 14px; font-size: 14px; color: #334155;">Hello ${safeName},</p>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px; margin-bottom: 16px; font-size: 13px;">
              <p style="margin: 0 0 10px; color: #0f172a; white-space: pre-line;">${safeMsg}</p>
              ${safeRef ? `<div style="margin-bottom: 4px;"><strong>Reference:</strong> ${safeRef}</div>` : ''}
              <div style="margin-bottom: 4px;"><strong>Coverage:</strong> ${safeLoc}</div>
              <div style="margin-bottom: 4px;"><strong>Published:</strong> ${safePub}</div>
              <div><strong>Valid Until:</strong> ${safeExp}</div>
            </div>
            <a href="${safeOpenUrl}" style="display: inline-block; background: #164579; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 13px; padding: 11px 20px; border-radius: 6px;">Open GeoSafe</a>
          </div>
          <div style="background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 12px 20px; font-size: 11px; color: #64748b;">
            GeoSafe Disaster Preparedness and Emergency Response System — Barangay Bayanan, Muntinlupa City.
          </div>
        </div>
      `,
    },
    opts
  );
}

module.exports = {
  GMAIL_SEND_SCOPE,
  getGmailConfig,
  isGmailConfigured,
  createOAuth2Client,
  buildMimeMessage,
  sendMail,
  sendPasswordResetOtpEmail,
  sendRegistrationOtpEmail,
  sendVerifiedIncidentNotificationEmail,
  sendAdminBroadcastNotificationEmail,
  sendPasswordAssistanceSubmittedEmail,
  sendPasswordAssistanceApprovedEmail,
  sendPasswordAssistanceRejectedEmail,
};
