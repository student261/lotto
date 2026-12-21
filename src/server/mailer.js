// Single transactional email module. Switch providers by editing this file and MAIL_PROVIDER env var.

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_REPORT_RECIPIENTS = 10;

let _warnedNotConfigured = false;
let _warnedUnsupportedProvider = false;

export function getMailProvider() {
  return String(process.env.MAIL_PROVIDER || 'brevo').trim().toLowerCase() || 'brevo';
}

export function normalizeRecipients(input, max = MAX_REPORT_RECIPIENTS) {
  const rawList = Array.isArray(input)
    ? input
    : String(input || '').split(/[,\n;]+/);
  const seen = new Set();
  const valid = [];
  const invalid = [];
  for (const raw of rawList) {
    const email = String(raw || '').trim().toLowerCase();
    if (!email) continue;
    if (!EMAIL_REGEX.test(email) || email.length > 190) {
      invalid.push(email);
      continue;
    }
    if (seen.has(email)) continue;
    seen.add(email);
    if (valid.length < max) valid.push(email);
  }
  return { valid, invalid };
}

export function getMailConfigStatus() {
  const provider = getMailProvider();
  if (provider === 'disabled' || provider === 'none' || provider === 'off') {
    return { configured: false, provider, reason: 'Email provider is disabled (MAIL_PROVIDER)' };
  }
  if (provider !== 'brevo') {
    return { configured: false, provider, reason: `Unsupported MAIL_PROVIDER: ${provider}` };
  }
  const hasKey = Boolean(String(process.env.BREVO_API_KEY || '').trim());
  const hasFrom = Boolean(String(process.env.MAIL_FROM_EMAIL || '').trim());
  if (!hasKey && !hasFrom) {
    return { configured: false, provider, reason: 'Missing BREVO_API_KEY and MAIL_FROM_EMAIL' };
  }
  if (!hasKey) return { configured: false, provider, reason: 'Missing BREVO_API_KEY' };
  if (!hasFrom) return { configured: false, provider, reason: 'Missing MAIL_FROM_EMAIL' };
  return { configured: true, provider, reason: null };
}

export function isMailConfigured() {
  return getMailConfigStatus().configured;
}

function warnMissingConfigOnce(provider) {
  if (provider !== 'brevo') {
    if (!_warnedUnsupportedProvider) {
      _warnedUnsupportedProvider = true;
      console.warn(`⚠️ [Mailer] Unsupported MAIL_PROVIDER="${provider}". Emails remain QUEUED until configured.`);
    }
    return;
  }
  if (!_warnedNotConfigured) {
    _warnedNotConfigured = true;
    console.warn('⚠️ [Mailer] Email not configured (BREVO_API_KEY / MAIL_FROM_EMAIL missing). Reports still save; emails stay QUEUED.');
  }
}

export async function sendMail({ to, subject, html }) {
  const provider = getMailProvider();
  if (provider !== 'brevo' || !isMailConfigured()) {
    warnMissingConfigOnce(provider);
    return {
      ok: false,
      notConfigured: true,
      provider,
      status: 0,
      messageId: null,
      error: provider !== 'brevo' ? `Unsupported MAIL_PROVIDER: ${provider}` : 'Email not configured (BREVO_API_KEY / MAIL_FROM_EMAIL missing)'
    };
  }

  const { valid, invalid } = normalizeRecipients(to);
  if (valid.length === 0) {
    return {
      ok: false,
      notConfigured: false,
      provider,
      status: 400,
      messageId: null,
      error: invalid.length > 0 ? `Invalid recipient email: ${invalid[0]}` : 'No valid recipient email address'
    };
  }

  const endpoint = String(process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email').trim();
  const senderEmail = String(process.env.MAIL_FROM_EMAIL || '').trim();
  const senderName = String(process.env.MAIL_FROM_NAME || 'LottoTrack Pro').trim() || 'LottoTrack Pro';

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'api-key': String(process.env.BREVO_API_KEY || '').trim(),
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        sender: { email: senderEmail, name: senderName },
        to: valid.map(email => ({ email })),
        subject: String(subject || '').slice(0, 255),
        htmlContent: String(html || '')
      }),
      signal: AbortSignal.timeout(10000)
    });

    const rawText = await resp.text().catch(() => '');
    let data = null;
    try { data = rawText ? JSON.parse(rawText) : null; } catch (_) { }

    if (!resp.ok) {
      const errMsg = (data && (data.message || data.code)) || rawText.slice(0, 300) || `HTTP ${resp.status}`;
      return {
        ok: false,
        notConfigured: false,
        provider,
        status: resp.status,
        messageId: null,
        error: `Brevo error (${resp.status}): ${errMsg}`
      };
    }

    const messageId = data?.messageId || (Array.isArray(data?.messageIds) ? data.messageIds[0] : null) || null;
    return {
      ok: true,
      notConfigured: false,
      provider,
      status: resp.status,
      messageId: messageId ? String(messageId).slice(0, 190) : null,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      notConfigured: false,
      provider,
      status: 0,
      messageId: null,
      error: err?.message || 'Network error contacting email provider'
    };
  }
}
