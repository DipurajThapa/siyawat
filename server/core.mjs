// Siyawat Consultancy server: static site + lead and newsletter API. Node 22+, no dependencies, SQLite storage.
// Run: EMAIL_MODE=console node server/server.mjs   (see README.md for production settings)
import http from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { join, resolve, extname, dirname, sep } from 'node:path';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { productionProblems } from './prodcheck.mjs';

export const ROOT = resolve(import.meta.dirname, '..');
export const env = process.env;
export { productionProblems };
export const CONFIG = {
  port: Number(env.PORT || 3000),
  host: env.HOST || (env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0'),
  baseUrl: (env.BASE_URL || `http://127.0.0.1:${env.PORT || 3000}`).replace(/\/$/, ''),
  dbFile: resolve(env.DATABASE_PATH || join(ROOT, 'server', 'data', 'siyawat.sqlite')),
  siteDir: resolve(env.SITE_DIR || join(ROOT, 'dist')),
  secret: env.TOKEN_SECRET || '',
  emailMode: env.EMAIL_MODE || 'off', // off | console | smtp | resend
  prod: env.NODE_ENV === 'production',
  trustProxy: env.TRUST_PROXY === '1',
  worker: env.WORKER !== '0',
  sequencesApproved: env.SEQUENCES_APPROVED === '1' || env.MARKETING_SEQUENCE_APPROVED === '1',
  broadcastApproved: env.BROADCAST_APPROVED === '1',
  testMode: env.TEST_MODE === '1',
  extraOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
};
export const BIZ = {
  name: 'Siyawat Consultancy FZ-LLC', nameAr: 'سياوات كونسولتانسي ش.م.ح- ذ.م.م', brand: 'Siyawat Consultancy',
  email: env.OWNER_EMAIL || 'dipuraj.thapa@gmail.com', phone: '+971 56 356 5659', phoneIndia: '+91 96119 87667', licence: '1086858', address: 'Dubai, UAE', replyHours: 24,
  tz: 'Asia/Dubai', tzOffsetMin: 240, // UTC+4, no daylight saving
};
export const OWNER_TO = env.ENQUIRY_TO || BIZ.email;
export const HAS_EMAIL = CONFIG.emailMode === 'console' || (CONFIG.emailMode === 'resend' && !!env.RESEND_API_KEY && !!env.MAIL_FROM) || (CONFIG.emailMode === 'smtp' && !!env.SMTP_HOST && !!env.SMTP_USER && !!env.SMTP_PASS);
// Production fails closed: a half-configured server must not boot and look healthy.
if (!CONFIG.prod && CONFIG.baseUrl.startsWith('https://')) throw new Error('BASE_URL is https but NODE_ENV is not production. Set NODE_ENV=production so the safety checks run.');
if (CONFIG.prod) { const bad = productionProblems(); if (bad.length) throw new Error('Production configuration problems:\n - ' + bad.join('\n - ')); }
if (CONFIG.prod && !env.MAILING_ADDRESS) console.warn('WARNING: MAILING_ADDRESS is empty. Set it before sending any newsletter or campaign.');
if (!CONFIG.secret) console.warn('DEV ONLY: TOKEN_SECRET missing. Using an ephemeral secret, so email links stop working after a restart.');
export const SECRET = CONFIG.secret || randomBytes(32).toString('hex');

// ---------- database ----------
await mkdir(dirname(CONFIG.dbFile), { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(CONFIG.dbFile);
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=400; PRAGMA foreign_keys=ON;');
export const MIGRATIONS = [`
CREATE TABLE subscribers(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,confirmed_at INTEGER,newsletter_requested INTEGER NOT NULL DEFAULT 0,marketing_requested INTEGER NOT NULL DEFAULT 0,newsletter_active INTEGER NOT NULL DEFAULT 0,marketing_active INTEGER NOT NULL DEFAULT 0,consent_version TEXT NOT NULL,source TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE consent_events(id TEXT PRIMARY KEY,subscriber_id TEXT NOT NULL,event TEXT NOT NULL,scope TEXT NOT NULL,consent_version TEXT NOT NULL,text_hash TEXT,source TEXT,created_at INTEGER NOT NULL);
CREATE INDEX idx_consent_sub ON consent_events(subscriber_id);
CREATE TABLE tokens(hash TEXT PRIMARY KEY,subscriber_id TEXT NOT NULL,purpose TEXT NOT NULL,expires_at INTEGER NOT NULL,used_at INTEGER);
CREATE TABLE outbox(id TEXT PRIMARY KEY,subscriber_id TEXT,email TEXT NOT NULL,type TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,send_after INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'queued',attempts INTEGER NOT NULL DEFAULT 0,provider_id TEXT,created_at INTEGER NOT NULL,updated_at INTEGER,last_error TEXT);
CREATE INDEX idx_outbox_due ON outbox(status,send_after);
CREATE TABLE leads(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL,company TEXT,phone TEXT,service TEXT,tier TEXT,region TEXT,budget TEXT,timeline TEXT,reply_pref TEXT,message TEXT NOT NULL,source TEXT,page TEXT,utm_source TEXT,utm_medium TEXT,utm_campaign TEXT,marketing_requested INTEGER NOT NULL DEFAULT 0,score INTEGER NOT NULL DEFAULT 0,priority TEXT NOT NULL DEFAULT 'cold',score_reasons TEXT,dedupe_key TEXT,status TEXT NOT NULL DEFAULT 'new',notes TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE INDEX idx_leads_created ON leads(created_at);CREATE INDEX idx_leads_dedupe ON leads(dedupe_key,created_at);
CREATE TABLE suppression(email_hash TEXT PRIMARY KEY,reason TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE rate_limits(bucket TEXT PRIMARY KEY,window INTEGER NOT NULL,count INTEGER NOT NULL);`,
`ALTER TABLE outbox ADD COLUMN ref_id TEXT;ALTER TABLE outbox ADD COLUMN attach_name TEXT;ALTER TABLE outbox ADD COLUMN attach_type TEXT;ALTER TABLE outbox ADD COLUMN attach_body TEXT;ALTER TABLE outbox ADD COLUMN dedupe TEXT;
CREATE UNIQUE INDEX idx_outbox_dedupe ON outbox(dedupe) WHERE dedupe IS NOT NULL;CREATE INDEX idx_outbox_ref ON outbox(ref_id);
ALTER TABLE leads ADD COLUMN sla_warned INTEGER NOT NULL DEFAULT 0;ALTER TABLE leads ADD COLUMN sla_breached INTEGER NOT NULL DEFAULT 0;ALTER TABLE leads ADD COLUMN first_contact_at INTEGER;
CREATE TABLE lead_events(id TEXT PRIMARY KEY,lead_id TEXT NOT NULL,event TEXT NOT NULL,detail TEXT,created_at INTEGER NOT NULL);CREATE INDEX idx_lead_events ON lead_events(lead_id,created_at);
CREATE TABLE bookings(id TEXT PRIMARY KEY,lead_id TEXT,name TEXT NOT NULL,email TEXT NOT NULL,phone TEXT,company TEXT,channel TEXT NOT NULL,service TEXT,note TEXT,start_utc INTEGER NOT NULL,end_utc INTEGER NOT NULL,client_tz TEXT,status TEXT NOT NULL DEFAULT 'confirmed',source TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,cancelled_at INTEGER,cancel_reason TEXT);
CREATE UNIQUE INDEX idx_booking_slot ON bookings(start_utc) WHERE status='confirmed';CREATE INDEX idx_booking_status ON bookings(status,start_utc);
CREATE TABLE blackouts(day TEXT PRIMARY KEY,reason TEXT);
CREATE TABLE kv(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE broadcasts(id TEXT PRIMARY KEY,subject TEXT NOT NULL,scope TEXT NOT NULL,recipients INTEGER NOT NULL,created_at INTEGER NOT NULL);`,
`ALTER TABLE bookings ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;ALTER TABLE tokens ADD COLUMN scopes TEXT;`];
export const ver = db.prepare('PRAGMA user_version').get().user_version;
for (let i = ver; i < MIGRATIONS.length; i++) { db.exec('BEGIN'); try { db.exec(MIGRATIONS[i]); db.exec(`PRAGMA user_version=${i + 1}`); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } }

// ---------- helpers ----------
export const now = () => Date.now();
export const rid = () => randomBytes(16).toString('hex');
export const sha = s => createHash('sha256').update(s).digest('hex');
export const hmac = s => createHmac('sha256', SECRET).update(s).digest('base64url');
export const norm = e => String(e || '').trim().toLowerCase();
export const validEmail = e => typeof e === 'string' && e.length <= 254 && /^[^\s@<>()[\],;:\\"\u0000-\u001f]+@[^\s@<>()[\],;:\\"\u0000-\u001f]+\.[^\s@<>()[\],;:\\".\u0000-\u001f]{2,}$/.test(e);
// single-line by default (names, emails, subjects); pass multi=true for free text. Objects and arrays are rejected, not stringified.
export const clean = (v, max, multi = false) => {
  if (v !== null && typeof v === 'object') return '';
  let s = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g, '');
  s = multi ? s.replace(/\r\n?/g, '\n') : s.replace(/[\r\n\t]+/g, ' ');
  return s.trim().slice(0, max);
};
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
export const CONSENT_TEXTS = { '2026-12-11-v1': {
  newsletter: 'Send me the checklist and the Siyawat newsletter. I can unsubscribe at any time.',
  marketing: 'Optional: also send me occasional service updates and offers from Siyawat Consultancy.' } };
export const textHash = (v, scope) => sha(CONSENT_TEXTS[v]?.[scope] || 'unknown');
export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  ...(CONFIG.baseUrl.startsWith('https://') ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};
export const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); res.end(JSON.stringify(data)); };
export const page = (res, status, title, body) => {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...SECURITY_HEADERS });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} | Siyawat Consultancy</title><link rel="icon" href="/assets/logos/siyawat-monogram-32.png"><link rel="stylesheet" href="/assets/css/site.css"></head><body class="no-sticky tx"><header class="tx-head"><div class="container tx-bar"><a href="/" aria-label="Siyawat Consultancy, home"><img src="/assets/logos/siyawat-horizontal-primary.svg" width="180" height="57" alt="Siyawat Consultancy"></a><a class="btn btn-primary" href="/book/">Book a Call</a></div></header><main class="container tx-main">${body}</main><footer class="tx-foot"><div class="container"><p>Need help? Email <a href="mailto:${BIZ.email}">${BIZ.email}</a> or call <a href="tel:${BIZ.phone.replace(/ /g, '')}">${BIZ.phone}</a> (Dubai). We reply within 24 hours.</p><p><a href="/">Back to the website</a></p></div></footer></body></html>`);
};
export async function readJson(req) {
  const ct = String(req.headers['content-type'] || '');
  if (!ct.includes('application/json')) throw httpErr(415, 'Send JSON.');
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 16000) throw httpErr(413, 'Request too large.'); chunks.push(c); }
  try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; return v; } catch { throw httpErr(400, 'Invalid JSON body.'); }
}
export async function readForm(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 4000) throw httpErr(413, 'Request too large.'); chunks.push(c); }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}
export function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
// Behind a trusted proxy the proxy appends the real client address, so read from the right (TRUSTED_HOPS proxies deep). The left side is client controlled.
export function clientIp(req) {
  let x = '';
  if (CONFIG.trustProxy) { const hops = Math.max(1, Number(env.TRUSTED_HOPS || 1)), parts = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); x = parts[parts.length - hops] || ''; }
  return x || req.socket.remoteAddress || 'unknown';
}
/** Global ceiling shared by all visitors: stops a botnet from flooding the inbox even when every request has a fresh IP. */
export function globalLimit(name, max, periodMs) {
  const bucket = `global:${name}`, t = now(), r = db.prepare('SELECT window,count FROM rate_limits WHERE bucket=?').get(bucket);
  if (!r || r.window < t - periodMs) { db.prepare('INSERT INTO rate_limits(bucket,window,count) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET window=excluded.window,count=1').run(bucket, t); return true; }
  if (r.count >= max) return false;
  db.prepare('UPDATE rate_limits SET count=count+1 WHERE bucket=?').run(bucket); return true;
}
export function rateLimit(req, name, max, periodMs) {
  const bucket = `${name}:${sha(clientIp(req)).slice(0, 24)}`, t = now();
  const r = db.prepare('SELECT window,count FROM rate_limits WHERE bucket=?').get(bucket);
  if (!r || r.window < t - periodMs) { db.prepare('INSERT INTO rate_limits(bucket,window,count) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET window=excluded.window,count=1').run(bucket, t); return true; }
  if (r.count >= max) return false;
  db.prepare('UPDATE rate_limits SET count=count+1 WHERE bucket=?').run(bucket); return true;
}
/** Failure-only limiter for secrets: a wrong guess counts, a right one never does, so an attacker cannot lock the owner out with valid traffic. */
export function failBlocked(req, name, max, periodMs = 600e3) {
  const r = db.prepare('SELECT window,count FROM rate_limits WHERE bucket=?').get(`${name}:${sha(clientIp(req)).slice(0, 24)}`);
  if (r && r.window >= now() - periodMs && r.count >= max) throw httpErr(429, 'Too many failed attempts. Wait ten minutes and try again.');
}
export function failHit(req, name, periodMs = 600e3) {
  const bucket = `${name}:${sha(clientIp(req)).slice(0, 24)}`, t = now(), r = db.prepare('SELECT window,count FROM rate_limits WHERE bucket=?').get(bucket);
  if (r && r.window >= t - periodMs) db.prepare('UPDATE rate_limits SET count=count+1 WHERE bucket=?').run(bucket);
  else db.prepare('INSERT INTO rate_limits(bucket,window,count) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET window=excluded.window,count=1').run(bucket, t);
}
/** Owner bearer check: 8 wrong tries per 10 minutes per address, then 429 until the window ends. */
export function bearerOk(req) {
  const h = req.headers.authorization; if (!h) return false;
  failBlocked(req, 'bearer-fail', 8);
  if (env.ADMIN_SECRET && safeEq(h, `Bearer ${env.ADMIN_SECRET}`)) return true;
  failHit(req, 'bearer-fail'); return false;
}
export function sameOrigin(req) {
  const o = req.headers.origin; if (!o) return false;
  try { const u = new URL(o); return u.host === req.headers.host || o === CONFIG.baseUrl || CONFIG.extraOrigins.includes(o); } catch { return false; }
}
export function addEvent(subId, event, scope, version, source) {
  db.prepare('INSERT INTO consent_events(id,subscriber_id,event,scope,consent_version,text_hash,source,created_at) VALUES(?,?,?,?,?,?,?,?)').run(rid(), subId, event, scope, version, textHash(version, scope), source || null, now());
}
export function newToken(subId, purpose, hours, scopes = null) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO tokens(hash,subscriber_id,purpose,expires_at,scopes) VALUES(?,?,?,?,?)').run(sha(token), subId, purpose, now() + hours * 3600000, scopes); return token;
}
export const unsubToken = (id, scope) => hmac(`${id}:${scope}:unsubscribe`);
export const unsubUrl = (id, scope) => `${CONFIG.baseUrl}/api/unsubscribe?id=${encodeURIComponent(id)}&scope=${scope}&token=${encodeURIComponent(unsubToken(id, scope))}`;
/** Queue an email or webhook. opts: sendAt (epoch ms), refId (booking or lead id), attach {name,type,content}, dedupe (unique key, makes the call idempotent). */
export function queue(subId, email, type, subject, body, delayMs = 0, opts = {}) {
  const id = rid(), t = now(), a = opts.attach || {};
  try {
    db.prepare('INSERT INTO outbox(id,subscriber_id,email,type,subject,body,send_after,status,created_at,ref_id,attach_name,attach_type,attach_body,dedupe) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, subId, email, type, subject, body, opts.sendAt ?? t + delayMs, 'queued', t, opts.refId || null, a.name || null, a.type || null, a.content || null, opts.dedupe || null);
  } catch (e) { if (opts.dedupe && /UNIQUE/i.test(String(e.message))) return null; throw e; }
  return id;
}
export function leadEvent(leadId, event, detail = '') {
  db.prepare('INSERT INTO lead_events(id,lead_id,event,detail,created_at) VALUES(?,?,?,?,?)').run(rid(), leadId, event, String(detail).slice(0, 500), now());
}
export const kvGet = k => db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v;
export const kvSet = (k, v) => db.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v));
export const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
export const footerFor = (sub, scope) => `\n\n--\nUnsubscribe: ${unsubUrl(sub.id, scope)}\n${BIZ.name}, ${process.env.MAILING_ADDRESS || BIZ.address}\n${BIZ.email} | ${BIZ.phone}`;
export const isBulk = t => t === 'newsletter' || t === 'marketing';