import { pathToFileURL } from 'node:url';
// Siyawat Consultancy server: static site, lead, booking and newsletter API. Node 22+, no dependencies, SQLite storage.
// Run: EMAIL_MODE=console node server/server.mjs   (see README.md for production settings)
import http from 'node:http';
import { brotliCompressSync, gzipSync, constants as zlibC } from 'node:zlib';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve, extname, relative, sep, dirname } from 'node:path';
import { CONFIG, env, BIZ, HAS_EMAIL, db, now, rid, sha, norm, validEmail, clean, esc, safeEq, CONSENT_TEXTS, SECURITY_HEADERS, json, page, readJson, readForm,
  httpErr, rateLimit, globalLimit, sameOrigin, bearerOk, addEvent, newToken, unsubToken, queue, footerFor, tx } from './core.mjs';
import { runWorker } from './mail.mjs';
import { OPT, LEAD_STATUSES, scoreLead, createLead, setLeadStatus, svcName } from './leads.mjs';
import { BOOKING, CHANNELS, listSlots, createBooking, cancelBooking, rescheduleBooking, bookingView, manageToken, tokenOk, buildIcs, fmt, slotProblem } from './booking.mjs';
import { handleOwner, handlePublic, closeAll } from './workspace.mjs';
import { ensureHome, syncNow, homeTick, eraseHomeEmail } from './home.mjs';
import { renderCms, insightCards, sitemapExtra, homeMedia, homeRedirect } from './site.mjs';
import { statfsSync } from 'node:fs';
import { tick, queueSequence, broadcast, digestText } from './automation.mjs';
export { scoreLead, db, CONFIG };

// ---------- handlers ----------
async function handleLead(req, res) {
  if (!rateLimit(req, 'lead', Number(env.LEAD_RATE_MAX || 6), 10 * 60000) || !globalLimit('lead', Number(env.LEAD_GLOBAL_MAX || 80), 10 * 60000)) return json(res, 429, { error: 'Too many enquiries right now. Please try again later or call us.' });
  const b = await readJson(req);
  if (String(b.website || '').trim()) return json(res, 201, { ok: true, reference: rid() }); // honeypot: pretend success, store nothing
  const email = norm(b.email), name = clean(b.name, 120), message = clean(b.message, 2500, true);
  if (!validEmail(email) || name.length < 2 || message.length < 20 || b.privacyAcknowledged !== true)
    return json(res, 400, { error: 'Please add your name, a valid email and at least 20 characters about your project, and tick the privacy box.' });
  const pick = (v, list, d = '') => (list.includes(String(v ?? '')) ? String(v ?? '') : d);
  const l = { name, email, message, company: clean(b.company, 160), phone: clean(b.phone, 40), service: pick(b.service, OPT.service, 'unsure'), tier: pick(b.tier, OPT.tier), region: pick(b.region, OPT.region, 'Other'),
    budget: pick(b.budget, OPT.budget), timeline: pick(b.timeline, OPT.timeline), reply: pick(b.reply, OPT.reply, 'email'), source: ((x) => (x === 'booking' ? 'direct' : x))(clean(b.source, 60).toLowerCase()) || 'direct', page: clean(b.page, 200),
    utm_source: clean(b.utm_source, 80), utm_medium: clean(b.utm_medium, 80), utm_campaign: clean(b.utm_campaign, 80), marketing: b.marketingConsent === true ? 1 : 0 };
  let r;
  try { r = createLead({ ...l, message }); syncNow(); } catch (e) { console.error('Lead insert failed', e); return json(res, 500, { error: 'We could not save your enquiry. Please try again.' }); }
  if (HAS_EMAIL) runWorker(5).catch(() => {});
  return json(res, 201, { ok: true, reference: r.id, ...(r.duplicate ? { duplicate: true } : {}) });
}

async function handleSubscribe(req, res) {
  if (!HAS_EMAIL) return json(res, 503, { error: 'Email delivery is not configured on this server yet, so we cannot send a confirmation. Please use the enquiry form instead.' });
  if (!rateLimit(req, 'sub', 6, 10 * 60000) || !globalLimit('sub', Number(env.SUB_GLOBAL_MAX || 150), 10 * 60000)) return json(res, 429, { error: 'Too many requests. Please try again later.' });
  const b = await readJson(req);
  if (String(b.website || '').trim()) return json(res, 202, { ok: true });
  const email = norm(b.email);
  if (!validEmail(email) || b.newsletterConsent !== true || typeof b.marketingConsent !== 'boolean') return json(res, 400, { error: 'Enter a valid email and tick the first box. The second box is optional.' });
  const version = CONSENT_TEXTS[b.consentVersion] ? b.consentVersion : '2026-12-11-v1', source = clean(b.source, 120) || 'website', t = now();
  let sub = db.prepare('SELECT * FROM subscribers WHERE email=?').get(email);
  // An existing subscriber is never changed by an unauthenticated request: what they asked for lives on the confirmation token and is applied only when that link is clicked.
  if (!sub) { const id = rid(); db.prepare('INSERT INTO subscribers(id,email,newsletter_requested,marketing_requested,consent_version,source,created_at,updated_at) VALUES(?,?,1,?,?,?,?,?)').run(id, email, Number(b.marketingConsent), version, source, t, t); sub = { id }; }
  if (sub.confirmed_at === undefined) sub = db.prepare('SELECT * FROM subscribers WHERE id=?').get(sub.id);
  // Nothing becomes active until the email link is confirmed, including for people who are already subscribed.
  // At most one confirmation email per address per hour, so the form cannot be used to flood someone's inbox.
  const recent = db.prepare("SELECT 1 FROM outbox WHERE subscriber_id=? AND type='confirmation' AND created_at>?").get(sub.id, now() - 3600000);
  if (!recent) {
    addEvent(sub.id, 'requested', 'newsletter', version, source);
    addEvent(sub.id, b.marketingConsent ? 'requested' : 'not_requested', 'marketing', version, source);
    const token = newToken(sub.id, 'confirm', 48, `${version}|${b.marketingConsent ? 'nm' : 'n'}`);
    queue(sub.id, email, 'confirmation', 'Confirm your Siyawat checklist and newsletter', `You asked for the Siyawat enquiry flow checklist and newsletter${b.marketingConsent ? ', and for occasional service updates' : ''}.\n\nConfirm here: ${CONFIG.baseUrl}/api/confirm?token=${token}\n\nThe link works for 48 hours. If this was not you, ignore this email and nothing will be sent.`);
    queue(sub.id, email, 'confirmation-reminder', 'Your Siyawat checklist is waiting for a confirmation', `You asked for the Siyawat enquiry flow checklist yesterday, and we have not seen a confirmation yet.\n\nConfirm here: ${CONFIG.baseUrl}/api/confirm?token=${token}\n\nIf this was not you, ignore this email and nothing will be sent.`, 0, { sendAt: now() + 24 * 3600000, refId: sub.id });
  }
  runWorker(3).catch(() => {});
  return json(res, 202, { ok: true, message: 'If this address can subscribe, a confirmation email is on its way.' });
}

function findConfirm(token) { return db.prepare("SELECT * FROM tokens WHERE hash=? AND purpose='confirm' AND used_at IS NULL AND expires_at>?").get(sha(String(token || '')), now()); }
function confirmGet(url, res) {
  const token = url.searchParams.get('token') || '';
  if (!findConfirm(token)) return page(res, 400, 'Link expired', '<h1>this link has expired or was already used.</h1><p class="lead">Request a new confirmation email from the newsletter box on our website.</p><p><a class="tlink" href="/">Back to the homepage</a></p>');
  page(res, 200, 'Confirm subscription', `<h1>confirm your subscription.</h1><p class="lead">One click and you are in. You can unsubscribe from any email.</p><form method="post" action="/api/confirm"><input type="hidden" name="token" value="${esc(token)}"><button class="btn btn-primary" type="submit">Confirm my email</button></form>`);
}
async function confirmPost(req, res) {
  const token = (await readForm(req)).get('token') || '';
  const rec = findConfirm(token);
  if (!rec) return page(res, 400, 'Link expired', '<h1>this link has expired or was already used.</h1><p class="lead">Request a new confirmation email from the newsletter box on our website.</p>');
  db.exec('BEGIN IMMEDIATE');
  let sub;
  try {
    if (!db.prepare('UPDATE tokens SET used_at=? WHERE hash=? AND used_at IS NULL').run(now(), rec.hash).changes) throw new Error('used');
    sub = db.prepare('SELECT * FROM subscribers WHERE id=?').get(rec.subscriber_id);
    const [tv, ts] = String(rec.scopes || `${sub.consent_version}|${sub.marketing_requested ? 'nm' : 'n'}`).split('|'), wantsMarketing = ts === 'nm' ? 1 : 0;
    const wasOptedOut = !!db.prepare('SELECT 1 FROM suppression WHERE email_hash=?').get(sha(sub.email));
    db.prepare('UPDATE subscribers SET confirmed_at=?,newsletter_active=1,newsletter_requested=1,marketing_requested=?,marketing_active=?,consent_version=?,updated_at=? WHERE id=?').run(now(), wantsMarketing, wantsMarketing, tv, now(), sub.id);
    addEvent(sub.id, 'confirmed', 'newsletter', tv, 'email-link');
    if (wantsMarketing) addEvent(sub.id, 'confirmed', 'marketing', tv, 'email-link');
    db.prepare('DELETE FROM suppression WHERE email_hash=?').run(sha(sub.email)); // an explicit new opt-in replaces an earlier opt-out
    if (wasOptedOut) db.prepare("DELETE FROM outbox WHERE subscriber_id=? AND dedupe LIKE 'seq:%'").run(sub.id); // a returning subscriber gets the welcome and sequence again
    sub = { ...sub, marketing_requested: wantsMarketing, consent_version: tv };
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); return page(res, 400, 'Link expired', '<h1>this link has expired or was already used.</h1>'); }
  queueSequence(sub);
  runWorker(3).catch(() => {});
  page(res, 200, 'Subscription confirmed', `<h1>you are confirmed.</h1><p class="lead">Your checklist is on its way. You can also open it now.</p><p><a class="btn btn-primary" href="/guide/enquiry-checklist/">Open the checklist</a></p><p class="micro">${sub.marketing_requested ? 'You also chose occasional service updates.' : 'You did not choose service updates, so we will send the newsletter only.'}</p>`);
}

function unsubOk(id, scope, token) { return ['newsletter', 'marketing', 'all'].includes(scope) && safeEq(unsubToken(id, scope), token || ''); }
function applyUnsub(id, scope) {
  const sub = db.prepare('SELECT * FROM subscribers WHERE id=?').get(id); if (!sub) return false;
  if (scope === 'newsletter' || scope === 'all') db.prepare('UPDATE subscribers SET newsletter_active=0,newsletter_requested=0,marketing_active=0,marketing_requested=0,updated_at=? WHERE id=?').run(now(), id);
  if (scope === 'marketing' || scope === 'all') db.prepare('UPDATE subscribers SET marketing_active=0,marketing_requested=0,updated_at=? WHERE id=?').run(now(), id);
  addEvent(id, 'withdrawn', scope === 'all' ? 'newsletter' : scope, sub.consent_version, 'unsubscribe-link');
  if (scope === 'all' || scope === 'newsletter') addEvent(id, 'withdrawn', 'marketing', sub.consent_version, 'unsubscribe-link'); // stopping the newsletter stops every marketing email too
  if (scope === 'all' || scope === 'newsletter') db.prepare('INSERT OR REPLACE INTO suppression(email_hash,reason,created_at) VALUES(?,?,?)').run(sha(sub.email), 'unsubscribed', now());
  db.prepare("UPDATE outbox SET status='suppressed',updated_at=? WHERE subscriber_id=? AND status='queued' AND type IN ('newsletter','marketing')" + (scope === 'marketing' ? " AND type='marketing'" : '')).run(now(), id);
  return true;
}
const SCOPE_LABEL = { newsletter: 'the newsletter', marketing: 'service updates and offers', all: 'all emails from us' };
function unsubGet(url, res) {
  const id = url.searchParams.get('id') || '', scope = url.searchParams.get('scope') || '', token = url.searchParams.get('token') || '';
  if (!unsubOk(id, scope, token)) return page(res, 400, 'Invalid link', '<h1>this unsubscribe link is not valid.</h1><p class="lead">Use the link in the latest email, or reply to it and we will remove you.</p>');
  page(res, 200, 'Unsubscribe', `<h1>unsubscribe from ${esc(SCOPE_LABEL[scope])}?</h1><form method="post" action="/api/unsubscribe"><input type="hidden" name="id" value="${esc(id)}"><input type="hidden" name="scope" value="${esc(scope)}"><input type="hidden" name="token" value="${esc(token)}"><button class="btn btn-primary" type="submit">Yes, unsubscribe me</button></form>`);
}
async function unsubPost(req, res, url) {
  const f = await readForm(req);
  const id = f.get('id') || url.searchParams.get('id') || '', scope = f.get('scope') || url.searchParams.get('scope') || '', token = f.get('token') || url.searchParams.get('token') || '';
  if (!unsubOk(id, scope, token)) return page(res, 400, 'Invalid link', '<h1>this unsubscribe link is not valid.</h1>');
  applyUnsub(id, scope);
  page(res, 200, 'Unsubscribed', `<h1>you are unsubscribed.</h1><p class="lead">We have turned off ${esc(SCOPE_LABEL[scope])}. You can subscribe again at any time from our website.</p>`);
}

function admin(req, res) {
  const ok = bearerOk(req);
  if (!ok) { json(res, 403, { error: 'Forbidden' }); return false; } return true;
}
const csvCell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
async function handleAdmin(req, res, url) {
  if (!admin(req, res)) return;
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/admin/leads') {
    const rows = db.prepare('SELECT * FROM leads ORDER BY CASE priority WHEN \'hot\' THEN 0 WHEN \'warm\' THEN 1 ELSE 2 END, created_at DESC LIMIT 1000').all();
    if (url.searchParams.get('format') === 'csv') {
      const cols = rows[0] ? Object.keys(rows[0]).filter(k => k !== 'dedupe_key') : [];
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      return res.end([cols.join(','), ...rows.map(r => cols.map(c => csvCell(r[c])).join(','))].join('\n'));
    }
    return json(res, 200, { leads: rows.map(r => ({ ...r, dedupe_key: undefined, score_reasons: JSON.parse(r.score_reasons || '[]') })) });
  }
  const m = p.match(/^\/api\/admin\/leads\/([a-f0-9]{32})$/);
  if (req.method === 'POST' && m) {
    const b = await readJson(req);
    if (b.status && !LEAD_STATUSES.includes(b.status)) return json(res, 400, { error: 'Unknown status.' });
    const ok = setLeadStatus(m[1], b.status || null, b.note ? clean(b.note, 2000) : null);
    return json(res, ok ? 200 : 404, { ok });
  }
  if (req.method === 'GET' && p === '/api/admin/stats') {
    const c = q => db.prepare(q).get().n;
    return json(res, 200, { leads: c('SELECT COUNT(*) n FROM leads'), hot: c("SELECT COUNT(*) n FROM leads WHERE priority='hot'"), subscribers_confirmed: c('SELECT COUNT(*) n FROM subscribers WHERE newsletter_active=1'), marketing_active: c('SELECT COUNT(*) n FROM subscribers WHERE marketing_active=1'), bookings_upcoming: c("SELECT COUNT(*) n FROM bookings WHERE status='confirmed' AND start_utc>"+now()), overdue_leads: c("SELECT COUNT(*) n FROM leads WHERE status='new' AND source!='booking' AND created_at<"+(now()-BIZ.replyHours*3600000)), outbox_queued: c("SELECT COUNT(*) n FROM outbox WHERE status='queued'"), outbox_failed: c("SELECT COUNT(*) n FROM outbox WHERE status='failed'") });
  }
  if (req.method === 'POST' && p === '/api/admin/worker') return json(res, 200, await runWorker(50));
  if (req.method === 'GET' && p === '/api/admin/bookings') return json(res, 200, { bookings: db.prepare('SELECT * FROM bookings ORDER BY start_utc DESC LIMIT 500').all().map(b => ({ ...b, start: new Date(b.start_utc).toISOString(), dubai: fmt(b.start_utc) })) });
  const ev = p.match(/^\/api\/admin\/leads\/([a-f0-9]{32})\/events$/);
  if (req.method === 'GET' && ev) return json(res, 200, { events: db.prepare('SELECT event,detail,created_at FROM lead_events WHERE lead_id=? ORDER BY created_at').all(ev[1]) });
  const bc = p.match(/^\/api\/admin\/bookings\/([a-f0-9]{32})$/);
  if (req.method === 'POST' && bc) { const b = await readJson(req);
    if (b.status === 'cancelled') { cancelBooking(bc[1], 'owner'); runWorker(8).catch(() => {}); syncNow(); return json(res, 200, { ok: true }); }
    if (['completed', 'no_show'].includes(b.status)) { const r = db.prepare("UPDATE bookings SET status=?,updated_at=? WHERE id=? AND status IN ('confirmed','completed','no_show')").run(b.status, now(), bc[1]); return json(res, r.changes ? 200 : 404, { ok: !!r.changes }); }
    return json(res, 400, { error: 'Status must be cancelled, completed or no_show.' }); }
  if (req.method === 'POST' && p === '/api/admin/blackouts') { const b = await readJson(req);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.day))) return json(res, 400, { error: 'day must be YYYY-MM-DD' });
    if (b.remove) db.prepare('DELETE FROM blackouts WHERE day=?').run(b.day); else db.prepare('INSERT OR REPLACE INTO blackouts(day,reason) VALUES(?,?)').run(b.day, clean(b.reason, 120));
    return json(res, 200, { ok: true }); }
  if (req.method === 'POST' && p === '/api/admin/suppress') { const e = norm((await readJson(req)).email); if (!validEmail(e)) return json(res, 400, { error: 'Email required.' });
    db.prepare('INSERT OR REPLACE INTO suppression(email_hash,reason,created_at) VALUES(?,?,?)').run(sha(e), 'admin', now());
    db.prepare("UPDATE subscribers SET newsletter_active=0,marketing_active=0 WHERE email=?").run(e); return json(res, 200, { ok: true }); }
  if (req.method === 'POST' && p === '/api/admin/broadcast') { const b = await readJson(req); return json(res, 200, broadcast({ subject: clean(b.subject, 200), body: clean(b.body, 20000), dryRun: b.dryRun !== false, confirm: b.confirm })); }
  if (req.method === 'GET' && p === '/api/admin/digest') return json(res, 200, digestText(now()));
  if (CONFIG.testMode && req.method === 'POST' && p === '/api/admin/tick') { const b = await readJson(req); const at = b.now ? Date.parse(b.now) : now(); if (!Number.isFinite(at)) return json(res, 400, { error: 'now must be an ISO date.' }); const out = await tick(at); out.home = homeTick(at); return json(res, 200, out); }
  if (req.method === 'POST' && p === '/api/admin/erase') {
    const e = norm((await readJson(req)).email); if (!validEmail(e)) return json(res, 400, { error: 'Email required.' });
    db.exec('BEGIN');
    try {
      const refs = [...db.prepare('SELECT id FROM leads WHERE email=?').all(e), ...db.prepare('SELECT id FROM bookings WHERE email=?').all(e)].map(r => r.id);
      for (const r of refs) db.prepare('DELETE FROM outbox WHERE ref_id=?').run(r); // owner-bound copies (lead, booking, reminder, webhook) carry the person's details
      db.prepare('DELETE FROM lead_events WHERE lead_id IN (SELECT id FROM leads WHERE email=?)').run(e); db.prepare('DELETE FROM bookings WHERE email=?').run(e);
      const s = db.prepare('SELECT id FROM subscribers WHERE email=?').get(e);
      if (s) { db.prepare('DELETE FROM tokens WHERE subscriber_id=?').run(s.id); db.prepare('DELETE FROM consent_events WHERE subscriber_id=?').run(s.id); db.prepare('DELETE FROM outbox WHERE subscriber_id=?').run(s.id); db.prepare('DELETE FROM subscribers WHERE id=?').run(s.id); }
      db.prepare('DELETE FROM outbox WHERE email=?').run(e);
      const l = db.prepare('DELETE FROM leads WHERE email=?').run(e);
      db.prepare('INSERT OR REPLACE INTO suppression(email_hash,reason,created_at) VALUES(?,?,?)').run(sha(e), 'erased', now());
      db.exec('COMMIT'); const ws = eraseHomeEmail(e); return json(res, 200, { ok: true, subscriber: !!s, leads_deleted: Number(l.changes), workspace_records_deleted: ws });
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  return json(res, 404, { error: 'Not found' });
}


// ---------- booking ----------
const VALID_SERVICES = OPT.service;
function tzOrBlank(z) { try { new Intl.DateTimeFormat('en', { timeZone: String(z) }); return String(z).slice(0, 60); } catch { return ''; } }
const regionFromPhone = ph => (/^\+?971/.test(ph.replace(/\s/g, '')) ? 'UAE' : /^\+?91/.test(ph.replace(/\s/g, '')) ? 'India' : 'Other');
const channelsOffered = () => ['phone', ...(!CONFIG.prod || env.MEETING_URL ? ['video'] : []), ...(env.WHATSAPP_ENABLED === '1' ? ['whatsapp'] : [])];
const bookingFor = (id, token) => { if (!/^[a-f0-9]{32}$/.test(String(id)) || !tokenOk(id, token)) return null; return db.prepare('SELECT * FROM bookings WHERE id=?').get(id) || null; };

function handleSlots(url, res) {
  const out = listSlots(now(), url.searchParams.get('from'), url.searchParams.get('days'));
  return json(res, 200, { ...out, open: HAS_EMAIL, channels: channelsOffered().map(k => ({ key: k, label: CHANNELS[k] })), noticeHours: BOOKING.noticeHours });
}

async function handleBook(req, res) {
  if (!HAS_EMAIL) return json(res, 503, { error: 'Online booking is not open yet. Please send a brief on the contact page and we will reply within 24 hours.' });
  if (!rateLimit(req, 'book', Number(env.BOOK_RATE_MAX || 8), 10 * 60000) || !globalLimit('book', Number(env.BOOK_GLOBAL_MAX || 30), 60 * 60000)) return json(res, 429, { error: 'Booking is busy right now. Please try again later or call us.' });
  const b = await readJson(req);
  if (String(b.website || '').trim()) return json(res, 201, { ok: true, id: rid(), token: 'x' }); // honeypot
  const email = norm(b.email), name = clean(b.name, 120), phone = clean(b.phone, 40), channel = String(b.channel || 'phone');
  const startUtc = typeof b.slot === 'string' ? Date.parse(b.slot) : NaN;
  if (name.length < 2 || !validEmail(email) || b.privacyAcknowledged !== true) return json(res, 400, { error: 'Please add your name, a valid email and tick the privacy box.' });
  if (!channelsOffered().includes(channel)) return json(res, 400, { error: 'Choose how you would like us to speak.' });
  if ((channel === 'phone' || channel === 'whatsapp') && !/^\+?[0-9 ()-]{7,20}$/.test(phone)) return json(res, 400, { error: 'Add the phone number we should call, with the country code.' });
  if (!Number.isFinite(startUtc) || startUtc % 60000 || Math.abs(startUtc - now()) > 400 * 86400000 || new Date(startUtc).toISOString() !== String(b.slot)) return json(res, 400, { error: 'Choose a time from the list.' });
  const active = db.prepare("SELECT COUNT(*) n FROM bookings WHERE email=? AND status='confirmed' AND start_utc>?").get(email, now()).n;
  if (active >= 2) return json(res, 409, { error: 'You already have two upcoming calls booked. Use the link in your confirmation email to change one.' });
  try {
    const bk = createBooking({ name, email, phone, company: clean(b.company, 160), channel, service: VALID_SERVICES.includes(b.service) ? b.service : 'unsure', note: clean(b.note, 1000, true), startUtc, clientTz: tzOrBlank(b.tz), region: regionFromPhone(phone), source: clean(b.source, 60) || 'book', utm_source: clean(b.utm_source, 80), utm_medium: clean(b.utm_medium, 80), utm_campaign: clean(b.utm_campaign, 80) });
    runWorker(8).catch(() => {}); syncNow();
    return json(res, 201, { ok: true, id: bk.id, token: manageToken(bk.id), booking: bookingView(bk) });
  } catch (e) {
    if (e.slotTaken) return json(res, 409, { error: e.message + ' Please pick another time.', slotTaken: true });
    throw e;
  }
}

async function handleReschedule(req, res) {
  if (!rateLimit(req, 'resched', 12, 10 * 60000)) return json(res, 429, { error: 'Too many attempts. Please try again later.' });
  const b = await readJson(req), bk = bookingFor(b.id, b.token);
  if (!bk) return json(res, 403, { error: 'This link is not valid.' });
  const startUtc = typeof b.slot === 'string' ? Date.parse(b.slot) : NaN;
  if (!Number.isFinite(startUtc) || startUtc % 60000 || Math.abs(startUtc - now()) > 400 * 86400000 || new Date(startUtc).toISOString() !== String(b.slot)) return json(res, 400, { error: 'Choose a time from the list.' });
  try { const nb = rescheduleBooking(bk.id, startUtc); runWorker(8).catch(() => {}); syncNow(); return json(res, 200, { ok: true, booking: bookingView(nb) }); }
  catch (e) { if (e.status) return json(res, e.status, { error: e.message, slotTaken: !!e.slotTaken }); throw e; }
}

const mgmtHtml = (b, token) => {
  const v = bookingView(b), up = b.status === 'confirmed' && b.start_utc > now();
  return `<h1>your call.</h1><p class="lead">${esc(v.local)}${v.local !== v.dubai ? `<br><span class="micro">${esc(v.dubai)} in Dubai</span>` : ''}</p>
<p>${esc(v.channelLabel)}. Topic: ${esc(svcName(b.service))}. Status: <strong>${esc(b.status)}</strong>.</p>
${up ? `<p class="btn-row"><a class="btn btn-secondary" href="/book/?reschedule=${esc(b.id)}&amp;t=${encodeURIComponent(token)}">Change the time</a>
<a class="btn btn-secondary" href="/api/booking/ics?id=${esc(b.id)}&amp;token=${encodeURIComponent(token)}">Add to calendar</a></p>
<p class="micro"><a href="/api/booking/manage?id=${esc(b.id)}&amp;token=${encodeURIComponent(token)}&amp;confirm=cancel">Cancel this call</a></p>`
 : '<p><a class="btn btn-primary" href="/book/">Book another time</a></p>'}`;
};
function handleManageGet(url, res) {
  const id = url.searchParams.get('id'), token = url.searchParams.get('token'), b = bookingFor(id, token);
  if (!b) return page(res, 403, 'Invalid link', '<h1>this link is not valid.</h1><p class="lead">Use the link in your latest booking email, or reply to it and we will help.</p>');
  if (url.searchParams.get('confirm') === 'cancel' && b.status === 'confirmed' && b.start_utc > now()) {
    const v = bookingView(b);
    return page(res, 200, 'Cancel your call', `<h1>cancel this call?</h1><p class="lead">${esc(v.local)}${v.local !== v.dubai ? `<br><span class="micro">${esc(v.dubai)} in Dubai</span>` : ''}</p><p>We will email you and the team a confirmation. You can book another time whenever you like.</p><form method="post" action="/api/booking/cancel" class="btn-row"><input type="hidden" name="id" value="${esc(b.id)}"><input type="hidden" name="token" value="${esc(token)}"><button class="btn btn-danger" type="submit">Yes, cancel the call</button><a class="btn btn-secondary" href="/api/booking/manage?id=${esc(b.id)}&amp;token=${encodeURIComponent(token)}">Keep my call</a></form>`);
  }
  page(res, 200, 'Your call', mgmtHtml(b, token));
}
async function handleCancelPost(req, res) {
  const f = await readForm(req), id = f.get('id'), token = f.get('token'), b = bookingFor(id, token);
  if (!b) return page(res, 403, 'Invalid link', '<h1>this link is not valid.</h1>');
  cancelBooking(id, 'visitor'); runWorker(8).catch(() => {}); syncNow();
  page(res, 200, 'Call cancelled', '<h1>your call is cancelled.</h1><p class="lead">We have emailed a confirmation. You can book another time whenever you like.</p><p><a class="btn btn-primary" href="/book/">Book another time</a></p>');
}
function handleBookingJson(url, res) {
  const b = bookingFor(url.searchParams.get('id'), url.searchParams.get('token'));
  return b ? json(res, 200, { booking: bookingView(b) }) : json(res, 403, { error: 'This link is not valid.' });
}
function handleIcs(url, res) {
  const b = bookingFor(url.searchParams.get('id'), url.searchParams.get('token'));
  if (!b) return json(res, 403, { error: 'This link is not valid.' });
  res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="siyawat-call.ics"', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(buildIcs(b, { method: b.status === 'cancelled' ? 'CANCEL' : 'REQUEST' }));
}

// ---------- static ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.json': 'application/json' };
// ---------- compression: brotli (or gzip) for text types, computed once per file version and kept in memory ----------
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.svg', '.json', '.xml', '.txt']);
const zcache = new Map();
function pickEncoding(req, ext, size) {
  if (!COMPRESSIBLE.has(ext) || size < 512) return '';
  const a = String(req.headers['accept-encoding'] || '');
  return /\bbr\b/.test(a) ? 'br' : /\bgzip\b/.test(a) ? 'gzip' : '';
}
async function encoded(file, s, enc) {
  const raw = async () => readFile(file);
  if (!enc) return raw();
  const key = `${file}|${s.size}|${s.mtimeMs}|${enc}`;
  let b = zcache.get(key);
  if (!b) {
    const src = await raw();
    b = enc === 'br' ? brotliCompressSync(src, { params: { [zlibC.BROTLI_PARAM_QUALITY]: 9 } }) : gzipSync(src, { level: 9 });
    if (zcache.size > 400) zcache.clear();
    zcache.set(key, b);
  }
  return b;
}
async function serveStatic(req, res, url) {
  let p; try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS }); return res.end('Bad request'); }
  p = p.replace(/\/{2,}/g, '/').replace(/\\/g, '/');
  if (/[\x00-\x1f\x7f]/.test(p)) return notFound(res);
  if (/^\/_tpl/.test(p)) return notFound(res); // CMS templates are internal
  if (!p.startsWith('/api/') && !p.startsWith('/admin')) {
    const rd = homeRedirect(p);
    if (rd) { res.writeHead(rd.code, { Location: /^https:\/\//.test(rd.to_path) ? rd.to_path : encodeURI(rd.to_path), 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); return res.end(); }
  }
  const mm = p.match(/^\/media\/([a-f0-9]{32}\.(?:webp|png|jpg|gif))$/);
  if (mm) { const f = homeMedia(mm[1]); if (!f) return notFound(res); res.writeHead(200, { 'Content-Type': f.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': f.data.length, 'Content-Disposition': 'inline', ...SECURITY_HEADERS }); return res.end(req.method === 'HEAD' ? undefined : f.data); }
  if (p === '/blog' || p === '/blog/') { res.writeHead(301, { Location: '/insights/', ...SECURITY_HEADERS }); return res.end(); }
  if (p.startsWith('/blog/')) { res.writeHead(301, { Location: encodeURI('/insights/' + p.slice(6).replace(/\.html$/, '').replace(/\/?$/, '/')), ...SECURITY_HEADERS }); return res.end(); }
  if ((p === '/insights/' || p === '/sitemap.xml') && (req.method === 'GET' || req.method === 'HEAD')) {
    try {
      let doc = await readFile(join(CONFIG.siteDir, p === '/sitemap.xml' ? 'sitemap.xml' : 'insights/index.html'), 'utf8');
      doc = p === '/sitemap.xml' ? doc.replace('</urlset>', () => sitemapExtra(CONFIG.baseUrl.replace(/\/$/, '')) + '</urlset>') : doc.replace('<!--CMS-POSTS-->', () => insightCards());
      res.writeHead(200, { 'Content-Type': p === '/sitemap.xml' ? 'application/xml; charset=utf-8' : MIME['.html'], 'Cache-Control': 'no-cache', ...SECURITY_HEADERS }); return res.end(req.method === 'HEAD' ? undefined : doc);
    } catch {}
  }
  let file = resolve(join(CONFIG.siteDir, p));
  if (file !== CONFIG.siteDir && !file.startsWith(CONFIG.siteDir + sep)) return notFound(res);
  try {
    let s = await stat(file);
    if (s.isDirectory()) { if (!p.endsWith('/')) { res.writeHead(301, { Location: ('/' + relative(CONFIG.siteDir, file).split(sep).map(encodeURIComponent).join('/')).replace(/\/+$/, '') + '/' + url.search }); return res.end(); } file = join(file, 'index.html'); s = await stat(file); }
    const ext = extname(file);
    // hashed asset URLs (?v=...) never change content, so they cache for a year; anything else revalidates daily
    const cache = ext === '.html' ? 'no-cache' : (p.startsWith('/assets/') && url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400');
    const enc = pickEncoding(req, ext, s.size);
    const body = await encoded(file, s, enc);
    const etag = `W/"${s.size.toString(16)}-${Math.round(s.mtimeMs).toString(16)}${enc ? '-' + enc : ''}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': cache, Vary: 'Accept-Encoding', ...SECURITY_HEADERS }); return res.end(); }
    const extra = file.includes(`${sep}guide${sep}`) || file.includes(`${sep}thank-you${sep}`) ? { 'X-Robots-Tag': 'noindex' } : {};
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache, ETag: etag, Vary: 'Accept-Encoding', 'Content-Length': body.length, ...(enc ? { 'Content-Encoding': enc } : {}), ...extra, ...SECURITY_HEADERS });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch {
    const r = await renderCms(p).catch(e => { console.error('cms render failed', e.message); return null; });
    if (r) {
      if (!p.endsWith('/')) { res.writeHead(301, { Location: encodeURI(p + '/'), ...SECURITY_HEADERS }); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache', ...SECURITY_HEADERS }); return res.end(req.method === 'HEAD' ? undefined : r.html);
    }
    return notFound(res);
  }
}
async function notFound(res) {
  try { const b = await readFile(join(CONFIG.siteDir, '404.html')); res.writeHead(404, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); res.end(b); }
  catch { res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS }); res.end('Not found'); }
}

const ADMIN_FILES = { '/admin/': ['index.html', 'text/html; charset=utf-8'], '/admin/admin.js': ['admin.js', 'text/javascript; charset=utf-8'], '/admin/admin.css': ['admin.css', 'text/css; charset=utf-8'], '/admin/admin-crm.js': ['admin-crm.js', 'text/javascript; charset=utf-8'], '/admin/admin-cms.js': ['admin-cms.js', 'text/javascript; charset=utf-8'] };
async function serveAdmin(res, p, m) {
  const f = ADMIN_FILES[p]; if (!f) return notFound(res);
  const b = await readFile(join(import.meta.dirname, 'admin', f[0]));
  res.writeHead(200, { 'Content-Type': f[1], 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...SECURITY_HEADERS }); res.end(m === 'HEAD' ? undefined : b);
}
// ---------- readiness ----------
function readiness() {
  const checks = {}; let ok = true; const bad = (k, v) => { checks[k] = v; ok = false; };
  try { db.prepare('SELECT 1').get(); checks.database = 'ok'; } catch { bad('database', 'unreachable'); }
  try { const f = statfsSync(dirname(CONFIG.dbFile)), free = f.bavail * f.bsize; checks.diskFreeMB = Math.round(free / 1048576); if (free < 200 * 1048576) bad('disk', 'under 200 MB free'); } catch { checks.disk = 'unknown'; }
  try { const n = db.prepare("SELECT COUNT(*) n FROM outbox WHERE status IN ('failed','dead')").get().n; checks.outboxFailed = n; if (n > 20) bad('outbox', n + ' failed emails need attention'); } catch {}
  if (CONFIG.prod && !HAS_EMAIL) bad('email', 'not configured: leads and bookings will not be emailed');
  return { ok, ...checks };
}
// ---------- router ----------
export const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname, m = req.method;
    if (p === '/healthz') { db.prepare('SELECT 1').get(); return json(res, 200, { ok: true }); }
    if (p === '/readyz') { const r = readiness(); return json(res, r.ok ? 200 : 503, r); }
    if (p.startsWith('/api/')) {
      if (m === 'POST' && !['/api/unsubscribe', '/api/confirm', '/api/booking/cancel'].includes(p) && !p.startsWith('/api/admin/') && !p.startsWith('/api/owner/') && !p.startsWith('/api/public/') && !sameOrigin(req)) return json(res, 403, { error: 'Cross-site requests are not allowed.' });
      if (m === 'POST' && p === '/api/lead') return await handleLead(req, res);
      if (m === 'POST' && p === '/api/subscribe') return await handleSubscribe(req, res);
      if (m === 'GET' && p === '/api/confirm') return confirmGet(url, res);
      if (m === 'POST' && p === '/api/confirm') { if (req.headers.origin && !sameOrigin(req)) return json(res, 403, { error: 'Cross-site requests are not allowed.' }); return await confirmPost(req, res); }
      if (m === 'GET' && p === '/api/unsubscribe') return unsubGet(url, res);
      if (m === 'POST' && p === '/api/unsubscribe') return await unsubPost(req, res, url);
      if (m === 'GET' && p === '/api/slots') return handleSlots(url, res);
      if (m === 'POST' && p === '/api/book') return await handleBook(req, res);
      if (m === 'POST' && p === '/api/book/reschedule') return await handleReschedule(req, res);
      if (m === 'GET' && p === '/api/booking') return handleBookingJson(url, res);
      if (m === 'GET' && p === '/api/booking/manage') return handleManageGet(url, res);
      if (m === 'GET' && p === '/api/booking/ics') return handleIcs(url, res);
      if (m === 'POST' && p === '/api/booking/cancel') return await handleCancelPost(req, res);
      if (p.startsWith('/api/admin/')) return await handleAdmin(req, res, url);
      if (p.startsWith('/api/owner/')) return await handleOwner(req, res, url);
      if (p.startsWith('/api/public/')) return await handlePublic(req, res, url);
      return json(res, 404, { error: 'Not found' });
    }
    if (p === '/admin') { res.writeHead(301, { Location: '/admin/', ...SECURITY_HEADERS }); return res.end(); }
    if (p.startsWith('/admin/') && (m === 'GET' || m === 'HEAD')) return await serveAdmin(res, p, m);
    if (m !== 'GET' && m !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD', ...SECURITY_HEADERS }); return res.end(); }
    return await serveStatic(req, res, url);
  } catch (e) {
    if (e.status) return json(res, e.status, { error: e.message });
    if (/database is locked|SQLITE_BUSY/i.test(String(e && e.message))) { res.setHeader?.('Retry-After', '2'); return json(res, 503, { error: 'We are busy for a moment. Please try again in a few seconds.' }); }
    console.error('Unhandled', e); return json(res, 500, { error: 'Something went wrong on our side. Please try again.' });
  }
});
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { ensureHome(); homeTick(); } catch (e) { console.error('home workspace setup failed', e); }
  server.requestTimeout = 30000; server.headersTimeout = 15000; server.keepAliveTimeout = 5000; server.maxConnections = 500;
  server.listen(CONFIG.port, CONFIG.host, () => console.log(`Siyawat server on ${CONFIG.baseUrl} (listening ${CONFIG.host}:${CONFIG.port}, email: ${HAS_EMAIL ? CONFIG.emailMode : 'off'}, db: ${CONFIG.dbFile})`));
  if (CONFIG.worker) { const go = () => tick().then(() => homeTick()).catch(e => console.error('tick failed', e)); setTimeout(go, 3000).unref(); setInterval(go, 30000).unref(); }
  let stopping = false;
  const stop = sig => {
    if (stopping) return; stopping = true; console.log(`${sig} received, shutting down`);
    const finish = () => { try { closeAll(); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch {} process.exit(0); };
    server.close(finish); server.closeIdleConnections();
    setTimeout(() => server.closeAllConnections(), 8000).unref(); setTimeout(finish, 12000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));
}
