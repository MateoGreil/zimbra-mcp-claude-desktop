const enabled = (value) => value === 'true'
const text = (value, fallback = '') => {
  const trimmed = (value ?? '').trim()
  return trimmed === '' || trimmed.startsWith('${') ? fallback : trimmed
}

export function loadConfig(env) {
  return {
    email: text(env.MAIL_EMAIL),
    password: env.MAIL_PASSWORD ?? '',
    imapHost: text(env.IMAP_HOST, 'imap.mail.ovh.net'),
    imapPort: Number(text(env.IMAP_PORT, '993')),
    smtpHost: text(env.SMTP_HOST, 'smtp.mail.ovh.net'),
    smtpPort: Number(text(env.SMTP_PORT, '465')),
    davHost: text(env.DAV_HOST, 'zimbra1.mail.ovh.net').replace(/^https?:\/\//i, '').replace(/\/.*$/, ''),
    allowInvitations: enabled(env.ALLOW_INVITATIONS),
    allowSend: enabled(env.ALLOW_SEND),
    allowPermanentDelete: enabled(env.ALLOW_PERMANENT_DELETE),
  }
}
