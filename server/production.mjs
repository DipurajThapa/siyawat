import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

export function validateProduction(config, env, hasEmail) {
  const errors = [];
  const requireSetting = (valid, message) => { if (!valid) errors.push(message); };
  requireSetting(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(config.baseUrl), 'BASE_URL must be an HTTPS origin');
  requireSetting(config.secret.trim().length >= 32 && env.ADMIN_SECRET?.trim().length >= 24 &&
    config.secret !== env.ADMIN_SECRET, 'distinct TOKEN_SECRET (32+) and ADMIN_SECRET (24+)');
  requireSetting(!config.testMode && config.worker, 'disable TEST_MODE and enable WORKER');
  requireSetting(Number.isInteger(config.port) && config.port > 0 && config.port < 65536, 'valid PORT');
  const path = relative(config.siteDir, config.dbFile);
  requireSetting(isAbsolute(env.DATABASE_PATH || '') && (path.startsWith('..' + sep) || isAbsolute(path)),
    'absolute DATABASE_PATH on persistent storage outside SITE_DIR');
  requireSetting(hasEmail && ['smtp', 'resend'].includes(config.emailMode), 'configured SMTP or Resend delivery');
  if (config.emailMode === 'smtp') {
    requireSetting(env.SMTP_SECURE !== '0' && Number.isInteger(Number(env.SMTP_PORT || 465)) && Number(env.SMTP_PORT || 465) > 0 && Number(env.SMTP_PORT || 465) < 65536, 'SMTP with implicit TLS');
  }
  const address = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
  requireSetting(address.test(env.OWNER_EMAIL || '') && (!env.ENQUIRY_TO || address.test(env.ENQUIRY_TO)), 'OWNER_EMAIL and valid enquiry destination');
  requireSetting(!/[\r\n]/.test(env.MAIL_FROM || '') && address.test(env.MAIL_FROM?.match(/<([^>]+)>$/)?.[1] || env.MAIL_FROM || ''), 'MAIL_FROM sender');
  requireSetting(env.MAILING_ADDRESS?.trim(), 'MAILING_ADDRESS for newsletter footers');
  for (const key of ['MEETING_URL', 'LEAD_WEBHOOK_URL', 'EMAIL_API_URL']) {
    if (env[key]) requireSetting(URL.canParse(env[key]) && env[key].startsWith('https://'), key + ' must use HTTPS');
  }
  try {
    const read = file => readFileSync(join(config.siteDir, file), 'utf8');
    const home = read('index.html');
    requireSetting(home.includes('rel="canonical" href="' + config.baseUrl + '/"') && !home.includes('content="noindex') &&
      read('robots.txt').includes('Sitemap: ' + config.baseUrl + '/sitemap.xml') &&
      read('sitemap.xml').includes('<loc>' + config.baseUrl + '/</loc>'), 'public build matching BASE_URL');
    for (const key of ['privacy', 'terms', 'cookies', 'security', 'cancellation', 'accessibility']) {
      requireSetting(!read('legal/' + key + '/index.html').includes('Not approved for publication'), 'reviewed ' + key + ' policy');
    }
  } catch { errors.push('complete public build in SITE_DIR'); }
  if (errors.length) throw new Error('Production settings required:\n- ' + errors.join('\n- '));
}
