import nodemailer from 'nodemailer';

/**
 * SMTP sender for the one-time codes. Same variables as MyRAYPA (EMAIL_SMTP, EMAIL_SMTP_PORT, EMAIL_SMTP_SECURE, EMAIL_USER, EMAIL_PASS,
 * EMAIL_FROM) but its own account: this instance does not depend on MyRAYPA. TLS is mandatory and verified.
 * Returns null if SMTP is not configured.
 */
export function createMailer(config) {
  if (!config.EMAIL_SMTP) return null;
  const transport = nodemailer.createTransport({
    host: config.EMAIL_SMTP,
    port: config.EMAIL_SMTP_PORT,
    secure: config.EMAIL_SMTP_SECURE,
    requireTLS: !config.EMAIL_SMTP_SECURE,
    auth: { user: config.EMAIL_USER, pass: config.EMAIL_PASS },
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  });
  const from = `"Praxon" <${config.EMAIL_FROM ?? config.EMAIL_USER}>`;
  return { send: ({ to, subject, text }) => transport.sendMail({ from, to, subject, text }) };
}
