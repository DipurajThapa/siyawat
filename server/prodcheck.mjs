// Production configuration rules. No side effects, so tools/check-env.mjs can import it safely.
const weakSecret = (v, min) => !v || v.length < min || new Set(v).size < 10;
export function productionProblems(e = process.env) {
  const bad = [], base = (e.BASE_URL || '').replace(/\/$/, '');
  if (weakSecret(e.TOKEN_SECRET, 32)) bad.push('TOKEN_SECRET must be 32+ random characters (try: openssl rand -base64 36).');
  if (weakSecret(e.ADMIN_SECRET, 24)) bad.push('ADMIN_SECRET must be 24+ random characters.');
  if (e.TOKEN_SECRET && e.TOKEN_SECRET === e.ADMIN_SECRET) bad.push('TOKEN_SECRET and ADMIN_SECRET must be different.');
  if (!base.startsWith('https://')) bad.push('BASE_URL must be the public https address.');
  if (e.TEST_MODE === '1' || e.EMAIL_MODE === 'console') bad.push('TEST_MODE and EMAIL_MODE=console are not allowed in production.');
  if (e.EMAIL_MODE === 'smtp' ? !(e.SMTP_HOST && e.SMTP_USER && e.SMTP_PASS) : e.EMAIL_MODE === 'resend' ? !(e.RESEND_API_KEY && e.MAIL_FROM) : true) {
    if (e.ALLOW_NO_EMAIL !== '1') bad.push('EMAIL_MODE must be smtp (with SMTP_HOST, SMTP_USER, SMTP_PASS) or resend (with RESEND_API_KEY, MAIL_FROM), otherwise leads and bookings are never emailed. Set ALLOW_NO_EMAIL=1 only to knowingly run without email.');
  }
  if (e.OWNER_EMAIL && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e.OWNER_EMAIL)) bad.push('OWNER_EMAIL is not a valid address.');
  if (e.TRUST_PROXY === '1' && !(Number(e.TRUSTED_HOPS) >= 1)) bad.push('TRUST_PROXY=1 needs TRUSTED_HOPS set to the number of proxies in front (1 for Caddy or nginx alone).');
  if (e.TRUST_PROXY !== '0' && e.TRUST_PROXY !== '1') bad.push('Set TRUST_PROXY explicitly: 1 behind Caddy or nginx on the same server, 0 only if Node faces the internet directly. Without it every visitor shares one rate-limit bucket.');
  return bad;
}
