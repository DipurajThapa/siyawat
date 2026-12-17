// Outbox delivery: email (console, SMTP, Resend) and signed webhooks, with retries and recovery.
import net from 'node:net';
import tls from 'node:tls';
import { createHmac, randomBytes } from 'node:crypto';
import { db, CONFIG, env, BIZ, HAS_EMAIL, SECRET, isBulk, sha } from './core.mjs';

const CRLF = '\r\n';
const b64 = (s, wrap = true) => { const x = Buffer.from(s, 'utf8').toString('base64'); return wrap ? x.replace(/(.{76})/g, '$1' + CRLF) : x; };
const encHeader = v => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${b64(v, false)}?=`);
const fromAddr = () => env.MAIL_FROM || `${BIZ.brand} <${env.SMTP_USER || BIZ.email}>`;
const bareAddr = a => (a.match(/<([^>]+)>/) || [null, a])[1].trim();

/** Build a MIME message. attach: {name,type,content} where type may carry a method, for example text/calendar; method=REQUEST. */
export function buildMime(item, headersExtra = {}) {
  const boundary = '=_siyawat_' + randomBytes(8).toString('hex');
  const h = [`From: ${encHeader(fromAddr())}`, `To: ${item.email}`, `Subject: ${encHeader(item.subject)}`, `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${item.id}@siyawat.local>`, 'MIME-Version: 1.0', ...Object.entries(headersExtra).map(([k, v]) => `${k}: ${v}`)];
  const text = `Content-Type: text/plain; charset=utf-8${CRLF}Content-Transfer-Encoding: base64${CRLF}${CRLF}${b64(item.body)}`;
  if (!item.attach_body) return h.join(CRLF) + CRLF + text + CRLF;
  const att = `Content-Type: ${item.attach_type || 'application/octet-stream'}; name="${item.attach_name}"${CRLF}Content-Disposition: attachment; filename="${item.attach_name}"${CRLF}Content-Transfer-Encoding: base64${CRLF}${CRLF}${b64(item.attach_body)}`;
  return [...h, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`, text, `--${boundary}`, att, `--${boundary}--`, ''].join(CRLF);
}

function smtpSend({ host, port, secure, user, pass, from, to, data }) {
  return new Promise((resolve, reject) => {
    let sock, buf = '', waiter = null, done = false;
    const fail = e => { if (!done) { done = true; try { sock?.destroy(); } catch {} reject(e instanceof Error ? e : new Error(String(e))); } };
    const timer = setTimeout(() => fail(new Error('SMTP timeout')), 30000);
    const onData = d => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/); // a reply is complete when its last line is "NNN text" (no dash)
      const last = lines.filter(Boolean).pop();
      if (waiter && last && /^\d{3} /.test(last) && buf.endsWith('\n')) { const w = waiter; waiter = null; const text = buf; buf = ''; w(text); }
    };
    const reply = () => new Promise(r => { waiter = r; if (buf) onData(''); });
    const cmd = async (line, ok) => { sock.write(line + CRLF); const r = await reply(); if (!new RegExp('^(' + ok + ')').test(r)) throw new Error(`SMTP ${line.split(' ')[0]} failed: ${r.trim().slice(0, 200)}`); return r; };
    const start = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
    sock = start; sock.on('error', fail); sock.on('data', onData);
    (async () => {
      const g = await reply(); if (!/^220/.test(g)) throw new Error('SMTP greeting: ' + g.slice(0, 100));
      await cmd(`EHLO siyawat.local`, '250');
      if (user) await cmd('AUTH PLAIN ' + Buffer.from(`\0${user}\0${pass}`).toString('base64'), '235');
      await cmd(`MAIL FROM:<${bareAddr(from)}>`, '250'); await cmd(`RCPT TO:<${bareAddr(to)}>`, '250|251'); await cmd('DATA', '354');
      sock.write(data.replace(/\r?\n/g, CRLF).replace(/^\./gm, '..') + CRLF + '.' + CRLF); const r = await reply();
      if (!/^250/.test(r)) throw new Error('SMTP data failed: ' + r.trim().slice(0, 200));
      sock.write('QUIT' + CRLF); done = true; clearTimeout(timer); sock.end(); resolve((r.match(/250 .*/) || ['sent'])[0]);
    })().catch(e => { clearTimeout(timer); fail(e); });
  });
}

function bulkHeaders(item) {
  if (!isBulk(item.type)) return {};
  const u = ([...item.body.matchAll(/Unsubscribe: (\S+)/g)].pop() || [])[1] || CONFIG.baseUrl; // the footer is always last
  return { 'List-Unsubscribe': `<${u}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

export async function deliver(item) {
  if (item.type === 'webhook') {
    const body = item.body, sig = createHmac('sha256', env.WEBHOOK_SECRET || SECRET).update(body).digest('hex');
    const r = await fetch(item.email, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Siyawat-Event': item.subject, 'X-Siyawat-Signature': 'sha256=' + sig, 'Idempotency-Key': item.id }, body, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`Webhook HTTP ${r.status}`); return 'webhook-' + r.status;
  }
  if (CONFIG.emailMode === 'console') { console.log(`DEV EMAIL [${item.type}] to ${item.email}: ${item.subject}\n${item.body}\n${item.attach_name ? '[attachment ' + item.attach_name + ']\n' : ''}---`); return 'console-' + item.id; }
  if (CONFIG.emailMode === 'smtp') {
    const secure = env.SMTP_SECURE !== '0';
    return smtpSend({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || (secure ? 465 : 25)), secure, user: env.SMTP_USER, pass: env.SMTP_PASS, from: fromAddr(), to: item.email, data: buildMime(item, bulkHeaders(item)) });
  }
  const payload = { from: fromAddr(), to: [item.email], subject: item.subject, text: item.body, headers: isBulk(item.type) ? bulkHeaders(item) : undefined };
  if (item.attach_body) payload.attachments = [{ filename: item.attach_name, content: Buffer.from(item.attach_body).toString('base64') }];
  const r = await fetch(env.EMAIL_API_URL || 'https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': item.id }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Email provider HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).id || 'sent';
}

/** Why an item should not go out any more. Returns a reason string or null. */
function stale(it, at) {
  const sub = it.subscriber_id ? db.prepare('SELECT * FROM subscribers WHERE id=?').get(it.subscriber_id) : null;
  if (isBulk(it.type)) {
    if (!sub || (it.type === 'newsletter' && !sub.newsletter_active) || (it.type === 'marketing' && !sub.marketing_active)) return 'consent withdrawn';
    if (db.prepare('SELECT 1 FROM suppression WHERE email_hash=?').get(sha(it.email))) return 'suppressed';
  }
  if (it.type === 'confirmation-reminder' && (!sub || sub.confirmed_at)) return 'already confirmed';
  if (it.type === 'booking-reminder') {
    const b = db.prepare('SELECT status,start_utc FROM bookings WHERE id=?').get(it.ref_id);
    if (!b || b.status !== 'confirmed' || b.start_utc <= at) return 'booking no longer upcoming';
  }
  return null;
}

let running = false;
/** Send everything due at time `at` (defaults to now). Safe to call from several places. */
export async function runWorker(limit = 25, at = Date.now()) {
  if (running || !HAS_EMAIL) return { sent: 0, failed: 0, suppressed: 0, skipped: !HAS_EMAIL };
  running = true; let sent = 0, failed = 0, suppressed = 0;
  try {
    db.prepare("UPDATE outbox SET status='queued' WHERE status='sending' AND updated_at<?").run(Date.now() - 10 * 60000); // crash recovery; provider idempotency keys prevent duplicates
    const due = db.prepare("SELECT * FROM outbox WHERE status='queued' AND send_after<=? ORDER BY send_after,created_at LIMIT ?").all(at, limit);
    for (const it of due) {
      const why = stale(it, at);
      if (why) { db.prepare("UPDATE outbox SET status='suppressed',last_error=?,updated_at=? WHERE id=?").run(why, Date.now(), it.id); suppressed++; continue; }
      if (!db.prepare("UPDATE outbox SET status='sending',attempts=attempts+1,updated_at=? WHERE id=? AND status='queued'").run(Date.now(), it.id).changes) continue;
      try { const pid = await deliver(it); db.prepare("UPDATE outbox SET status='sent',provider_id=?,updated_at=? WHERE id=?").run(String(pid).slice(0, 200), Date.now(), it.id); sent++; }
      catch (e) {
        const attempts = it.attempts + 1; failed++;
        db.prepare('UPDATE outbox SET status=?,send_after=?,last_error=?,updated_at=? WHERE id=?').run(attempts >= 16 ? 'failed' : 'queued', Math.max(at, Date.now()) + Math.min(2 ** attempts, 120) * 60000, String(e.message).slice(0, 400), Date.now(), it.id);
        console.error('Outbox send failed', it.id, it.type, 'attempt', attempts);
      }
    }
  } finally { running = false; }
  return { sent, failed, suppressed };
}
