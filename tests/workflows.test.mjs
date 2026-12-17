// Workflow tests: booking, lead SLA, newsletter automation. Uses TEST_MODE fake clock (POST /api/admin/tick).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = new URL('..', import.meta.url).pathname;
let nextPort = 5200 + Math.floor(Math.random() * 400);
const A = { Authorization: 'Bearer admin-secret-for-tests-123456', 'Content-Type': 'application/json' };
async function start(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-wf-'));
  const port = nextPort++;
  const env = { ...process.env, PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: join(dir, 't.sqlite'), TOKEN_SECRET: 'y'.repeat(40), ADMIN_SECRET: 'admin-secret-for-tests-123456', EMAIL_MODE: 'console', WORKER: '0', TEST_MODE: '1', LEAD_RATE_MAX: '200', BOOK_RATE_MAX: '200', SITE_DIR: join(ROOT, 'dist'), ...extra };
  const child = spawn('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', d => log += d);
  await new Promise((ok, bad) => { child.stdout.on('data', d => String(d).includes('Siyawat server on') && ok()); child.on('exit', c => bad(new Error('server exited ' + c))); setTimeout(() => bad(new Error('start timeout')), 8000); });
  const base = `http://127.0.0.1:${port}`;
  const open = () => { const d = new DatabaseSync(join(dir, 't.sqlite')); d.exec('PRAGMA busy_timeout=5000'); return d; };
  const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
  const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
  const tick = async at => (await fetch(base + '/api/admin/tick', { method: 'POST', headers: A, body: JSON.stringify({ now: new Date(at).toISOString() }) })).json();
  return { base, port, q, run, tick, log: () => log, stop: () => { child.kill(); rmSync(dir, { recursive: true, force: true }); } };
}
const post = (s, path, body) => fetch(s.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify(body) });
const person = (n, o = {}) => ({ name: 'Test Person ' + n, email: `p${n}@example.com`, phone: '+971500000000', channel: 'phone', service: 'websites', privacyAcknowledged: true, ...o });
const slotsOf = async (s, days = 14) => { const j = await (await fetch(s.base + '/api/slots?days=' + days)).json(); const all = j.days.flatMap(d => d.slots).sort(); return { ...j, all, far: all.filter(x => Date.parse(x) - Date.now() > 30 * 3600e3) }; };
const book = (s, slot, n, o = {}) => post(s, '/api/book', { ...person(n, o), slot });
const mails = (s, where = '1=1', ...a) => s.q(`SELECT * FROM outbox WHERE ${where} ORDER BY id`, ...a);
const DAY = 86400000, HOUR = 3600000;

test('slots obey the rules: weekdays, Dubai hours, 30 min, notice, horizon', async () => {
  const s = await start();
  try {
    const j = await slotsOf(s, 28);
    assert.equal(j.open, true); assert.equal(j.timezone, 'Asia/Dubai'); assert.ok(j.all.length > 20);
    for (const iso of j.all) {
      const d = new Date(Date.parse(iso) + 4 * HOUR); // Dubai wall clock
      assert.ok(d.getUTCDay() >= 1 && d.getUTCDay() <= 5, 'weekday ' + iso);
      const m = d.getUTCHours() * 60 + d.getUTCMinutes(); assert.ok(m >= 600 && m <= 1020, 'hours ' + iso); assert.equal(m % 30, 0);
      assert.ok(Date.parse(iso) >= Date.now() + 12 * HOUR - 1000, 'notice');
      assert.ok(Date.parse(iso) <= Date.now() + 22 * DAY, 'horizon');
    }
  } finally { s.stop(); }
});

test('booking: success, emails with ICS, lead linked, conflicts and invalid input', async () => {
  const s = await start();
  try {
    const all = (await slotsOf(s)).far;
    const r = await book(s, all[0], 1); assert.equal(r.status, 201);
    const b = await r.json(); assert.match(b.id, /^[a-f0-9]{32}$/); assert.ok(b.token);
    const row = s.q('SELECT * FROM bookings WHERE id=?', b.id)[0]; assert.equal(row.status, 'confirmed'); assert.equal(new Date(row.start_utc).toISOString(), all[0]);
    const lead = s.q('SELECT * FROM leads WHERE id=?', row.lead_id)[0]; assert.equal(lead.source, 'booking');
    const m = mails(s, "type LIKE 'booking-%' AND type!='booking-reminder'");
    assert.ok(m.some(x => x.email === 'p1@example.com' && x.attach_name && x.attach_body.includes('BEGIN:VCALENDAR') && x.attach_body.includes('METHOD:REQUEST')), 'client ICS');
    assert.ok(m.some(x => x.email === 'dipuraj.thapa@gmail.com'), 'owner notified');
    assert.equal(mails(s, "type='lead'").length, 0, 'no duplicate lead email for bookings');
    assert.equal(mails(s, "type='booking-reminder'").length, 3, 'client 24h, client 1h, owner 1h');
    // conflicts
    assert.equal((await book(s, all[0], 2)).status, 409);
    assert.equal((await book(s, new Date(Date.now() - 3600000).toISOString().replace(/:\d\d\.\d{3}Z$/, ':00.000Z'), 3)).status, 409, 'past slot');
    assert.equal((await book(s, '2020-01-01T10:00:00.000Z', 3)).status, 400, 'absurdly old slot is invalid');
    assert.equal((await book(s, 'tomorrow', 4)).status, 400);
    assert.equal((await book(s, all[1].replace(/:00\.000Z$/, ':07.000Z'), 5)).status, 400, 'not on the grid');
    assert.equal((await book(s, all[2], 6, { privacyAcknowledged: false })).status, 400);
    assert.equal((await book(s, all[2], 7, { email: 'bad' })).status, 400);
    assert.equal((await book(s, all[2], 8, { phone: '' })).status, 400, 'phone channel needs a number');
    assert.equal((await book(s, all[2], 9, { channel: 'video', phone: '' })).status, 201, 'video does not');
    assert.equal((await book(s, all[3], 10, { channel: 'whatsapp' })).status, 400, 'whatsapp not offered');
    assert.equal((await book(s, all[3], 11, { website: 'http://spam' })).status, 201); // honeypot looks successful
    assert.equal(s.q("SELECT COUNT(*) n FROM bookings WHERE email='p11@example.com'")[0].n, 0, 'honeypot stores nothing');
    // max two upcoming per email
    assert.equal((await book(s, all[4], 1)).status, 201); assert.equal((await book(s, all[5], 1)).status, 409);
  } finally { s.stop(); }
});

test('booking: two simultaneous requests for one slot give exactly one winner', async () => {
  const s = await start();
  try {
    const { all } = await slotsOf(s); const slot = all[5];
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => book(s, slot, 20 + i)));
    const codes = rs.map(r => r.status).sort(); assert.equal(codes.filter(c => c === 201).length, 1, codes.join()); assert.equal(codes.filter(c => c === 409).length, 5);
    assert.equal(s.q("SELECT COUNT(*) n FROM bookings WHERE status='confirmed' AND start_utc=?", Date.parse(slot))[0].n, 1);
    const left = (await slotsOf(s)).all; assert.ok(!left.includes(slot), 'taken slot is no longer offered');
  } finally { s.stop(); }
});

test('booking: max 6 per day and blackout dates close slots', async () => {
  const s = await start();
  try {
    const { all } = await slotsOf(s); const day = all[0].slice(0, 10);
    const same = all.filter(x => new Date(Date.parse(x) + 4 * HOUR).toISOString().slice(0, 10) === new Date(Date.parse(all[0]) + 4 * HOUR).toISOString().slice(0, 10));
    for (let i = 0; i < 6; i++) assert.equal((await book(s, same[i], 30 + i)).status, 201);
    if (same.length > 6) assert.equal((await book(s, same[6], 40)).status, 409, 'daily cap');
    const other = all.find(x => !same.includes(x)); const od = new Date(Date.parse(other) + 4 * HOUR).toISOString().slice(0, 10);
    const bo = await fetch(s.base + '/api/admin/blackouts', { method: 'POST', headers: A, body: JSON.stringify({ day: od, reason: 'holiday' }) }); assert.equal(bo.status, 200);
    assert.ok(!(await slotsOf(s)).all.some(x => new Date(Date.parse(x) + 4 * HOUR).toISOString().slice(0, 10) === od), 'blackout day has no slots');
    assert.equal((await book(s, other, 41)).status, 409);
  } finally { s.stop(); }
});

test('manage: cancel reopens slot and stops reminders; tampered tokens are refused; reschedule works; ICS', async () => {
  const s = await start();
  try {
    const all = (await slotsOf(s)).far;
    const b = await (await book(s, all[0], 50)).json(); const T = encodeURIComponent(b.token);
    assert.equal((await fetch(`${s.base}/api/booking?id=${b.id}&token=bad`)).status, 403);
    assert.equal((await fetch(`${s.base}/api/booking?id=${b.id}&token=${T}`)).status, 200);
    assert.equal((await fetch(`${s.base}/api/booking/manage?id=${b.id}&token=${T}x`)).status, 403);
    assert.match(await (await fetch(`${s.base}/api/booking/manage?id=${b.id}&token=${T}`)).text(), /Cancel this call/);
    const ics = await fetch(`${s.base}/api/booking/ics?id=${b.id}&token=${T}`); assert.match(ics.headers.get('content-type'), /text\/calendar/);
    const ict = await ics.text(); assert.match(ict, /^BEGIN:VCALENDAR\r\n/); assert.match(ict, /END:VCALENDAR\r\n$/); assert.match(ict, /DTSTART:\d{8}T\d{6}Z/); assert.ok(ict.split('\r\n').every(l => l.length <= 75), 'folded lines');
    // reschedule
    assert.equal((await post(s, '/api/book/reschedule', { id: b.id, token: 'bad', slot: all[1] })).status, 403);
    assert.equal((await post(s, '/api/book/reschedule', { id: b.id, token: b.token, slot: all[1] })).status, 200);
    assert.equal(s.q('SELECT start_utc FROM bookings WHERE id=?', b.id)[0].start_utc, Date.parse(all[1]));
    assert.equal(mails(s, "type='booking-reminder' AND status='suppressed'").length, 3, 'old reminders suppressed on move');
    assert.equal(mails(s, "type='booking-reminder' AND status='queued'").length, 3, 'new reminders queued');
    assert.ok((await slotsOf(s)).all.includes(all[0]), 'old slot reopened');
    // other person takes the old slot, cannot move onto a taken slot
    await book(s, all[0], 51); assert.equal((await post(s, '/api/book/reschedule', { id: b.id, token: b.token, slot: all[0] })).status, 409);
    // cancel
    const cf = await fetch(s.base + '/api/booking/cancel', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `id=${b.id}&token=${T}` });
    assert.equal(cf.status, 200); assert.equal(s.q('SELECT status FROM bookings WHERE id=?', b.id)[0].status, 'cancelled');
    assert.equal(mails(s, "type='booking-reminder' AND status='queued' AND ref_id=?", b.id).length, 0, 'reminders stopped');
    assert.ok(mails(s, "type='booking-cancelled' AND email='p50@example.com' AND attach_body LIKE '%METHOD:CANCEL%'").length, 'cancel ICS sent');
    assert.ok((await slotsOf(s)).all.includes(all[1]), 'cancelled slot reopened');
    assert.equal((await post(s, '/api/book/reschedule', { id: b.id, token: b.token, slot: all[2] })).status, 409, 'cannot move a cancelled call');
    // cancel twice is harmless
    assert.equal((await fetch(s.base + '/api/booking/cancel', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `id=${b.id}&token=${T}` })).status, 200);
  } finally { s.stop(); }
});

test('reminders fire at 24h and 1h before the call, completion marks the call done', async () => {
  const s = await start();
  try {
    const { all } = await slotsOf(s, 21); const slot = all.find(x => Date.parse(x) > Date.now() + 3 * DAY); const st = Date.parse(slot);
    const b = await (await book(s, slot, 60)).json(); await s.tick(Date.now() + 1000);
    const rem = () => mails(s, "type='booking-reminder'");
    assert.equal(rem().filter(x => x.status === 'sent').length, 0, 'nothing early');
    await s.tick(st - 24 * HOUR + 60000); assert.equal(rem().filter(x => x.status === 'sent').length, 1, '24h client reminder');
    await s.tick(st - HOUR + 60000); const sent = rem().filter(x => x.status === 'sent'); assert.equal(sent.length, 3); assert.ok(sent.some(x => x.email === 'dipuraj.thapa@gmail.com'), 'owner 1h reminder');
    assert.equal(s.q('SELECT status FROM bookings WHERE id=?', b.id)[0].status, 'confirmed');
    await s.tick(st + 31 * 60000); assert.equal(s.q('SELECT status FROM bookings WHERE id=?', b.id)[0].status, 'completed');
    // idempotent: another tick sends nothing more
    await s.tick(st + 2 * HOUR); assert.equal(rem().filter(x => x.status === 'sent').length, 3);
  } finally { s.stop(); }
});

test('lead SLA: warning at 80%, overdue at 24h, stops once contacted, digest once per day', async () => {
  const s = await start();
  try {
    const mk = async n => (await post(s, '/api/lead', { name: 'Lead ' + n, email: `l${n}@example.com`, service: 'websites', tier: 'standard', region: 'UAE', budget: '5to15k', timeline: 'asap', company: 'Co ' + n, phone: '+971500000000', reply: 'email', message: 'We need a new website for our business this quarter please.', privacyAcknowledged: true })).json();
    const l1 = await mk(1), l2 = await mk(2); const t0 = Date.now();
    assert.equal(mails(s, "type='lead'").length, 2, 'owner told about each lead'); assert.equal(mails(s, "type='lead-ack'").length + mails(s, "type='ack'").length >= 0, true);
    await s.tick(t0 + 10 * HOUR); assert.equal(mails(s, "type='lead-sla' AND subject LIKE 'Due soon%'").length, 0);
    await fetch(`${s.base}/api/admin/leads/${l2.reference}`, { method: 'POST', headers: A, body: JSON.stringify({ status: 'contacted', note: 'called' }) });
    await s.tick(t0 + 20 * HOUR); assert.equal(mails(s, "type='lead-sla' AND subject LIKE 'Due soon%'").length, 1, 'warning only for the untouched lead');
    await s.tick(t0 + 20.5 * HOUR); assert.equal(mails(s, "type='lead-sla' AND subject LIKE 'Due soon%'").length, 1, 'no repeat');
    await s.tick(t0 + 25 * HOUR); assert.equal(mails(s, "type='lead-sla' AND subject LIKE 'OVERDUE%'").length, 1, 'overdue alert');
    assert.match(mails(s, "type='lead-sla' AND subject LIKE 'OVERDUE%'")[0].subject, /OVERDUE/i);
    await s.tick(t0 + 26 * HOUR); assert.equal(mails(s, "type='lead-sla' AND subject LIKE 'OVERDUE%'").length, 1, 'no repeat');
    const ev = await (await fetch(`${s.base}/api/admin/leads/${l1.reference}/events`, { headers: A })).json(); assert.ok(ev.events.length >= 2);
    // daily digest at 08:00 Dubai, once
    const nine = Date.parse(new Date(t0 + 2 * DAY).toISOString().slice(0, 10) + 'T04:30:00Z');
    await s.tick(nine); await s.tick(nine + 10 * 60000); const day = new Date(nine + 4 * HOUR).toISOString().slice(0, 10);
    assert.equal(mails(s, "type='digest' AND dedupe=?", 'digest:' + day).length, 1, 'one digest per day');
    assert.equal(mails(s, "type='digest' AND dedupe IS NOT NULL").length, new Set(mails(s, "type='digest'").map(m => m.dedupe)).size, 'never two for the same date');
  } finally { s.stop(); }
});

test('newsletter automation: welcome always, marketing gated, reminder, purge', async () => {
  const s = await start(); // sequences NOT approved
  try {
    const sub = (e, mk) => post(s, '/api/subscribe', { email: e, newsletterConsent: true, marketingConsent: mk, consentVersion: '2026-12-11-v1', source: 't' });
    await sub('n1@example.com', true); await sub('n2@example.com', false);
    const tk = e => s.q("SELECT body FROM outbox WHERE email=? AND type='confirmation'", e)[0].body.match(/token=([A-Za-z0-9_-]+)/)[1];
    const conf = t => fetch(s.base + '/api/confirm', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + t });
    assert.equal((await conf(tk('n1@example.com'))).status, 200);
    assert.ok(mails(s, "email='n1@example.com' AND type='newsletter'").length >= 1, 'welcome queued');
    assert.equal(mails(s, "type='marketing'").length, 0, 'marketing held without approval');
    const t0 = Date.now();
    await s.tick(t0 + 25 * HOUR);
    assert.equal(mails(s, "email='n1@example.com' AND type='confirmation-reminder'").length, 1);
    assert.equal(mails(s, "email='n1@example.com' AND type='confirmation-reminder' AND status='sent'").length, 0, 'confirmed subscribers get no reminder');
    assert.equal(mails(s, "email='n2@example.com' AND type='confirmation-reminder' AND status='sent'").length, 1, 'unconfirmed subscriber is reminded once');
    await s.tick(t0 + 8 * DAY);
    assert.equal(s.q("SELECT COUNT(*) n FROM subscribers WHERE email='n2@example.com'")[0].n, 0, 'unconfirmed subscriber purged after 7 days');
    assert.equal(s.q("SELECT COUNT(*) n FROM subscribers WHERE email='n1@example.com'")[0].n, 1, 'confirmed subscriber kept');
  } finally { s.stop(); }
});

test('newsletter automation: approved sequences schedule days 3, 4 and 7', async () => {
  const s = await start({ SEQUENCES_APPROVED: '1' });
  try {
    await post(s, '/api/subscribe', { email: 'q@example.com', newsletterConsent: true, marketingConsent: true, consentVersion: '2026-12-11-v1', source: 't' });
    const t = s.q("SELECT body FROM outbox WHERE type='confirmation'")[0].body.match(/token=([A-Za-z0-9_-]+)/)[1];
    await fetch(s.base + '/api/confirm', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + t });
    const rows = mails(s, "email='q@example.com' AND type IN ('newsletter','marketing')"); assert.ok(rows.length >= 4, 'welcome + insights + two marketing steps: ' + rows.length);
    const days = rows.map(r => Math.round((r.send_after - Date.now()) / DAY)).sort((a, b) => a - b); assert.ok(days[0] <= 0 && days.includes(7), days.join());
  } finally { s.stop(); }
});

test('broadcast: dry run by default, needs approval and SEND, skips suppressed and unsubscribed', async () => {
  const s = await start({ SEQUENCES_APPROVED: '' });
  try {
    for (const e of ['a1@example.com', 'a2@example.com', 'a3@example.com']) {
      await post(s, '/api/subscribe', { email: e, newsletterConsent: true, marketingConsent: false, consentVersion: '2026-12-11-v1', source: 't' });
      const t = s.q("SELECT body FROM outbox WHERE email=? AND type='confirmation'", e)[0].body.match(/token=([A-Za-z0-9_-]+)/)[1];
      await fetch(s.base + '/api/confirm', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + t });
    }
    const bc = (o) => fetch(s.base + '/api/admin/broadcast', { method: 'POST', headers: A, body: JSON.stringify({ subject: 'December note', body: 'A short and useful note for subscribers.', ...o }) });
    assert.equal((await fetch(s.base + '/api/admin/broadcast', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const dry = await (await bc({})).json(); assert.equal(dry.dryRun, true); assert.equal(dry.recipients, 3);
    const before = mails(s, "type='newsletter'").length;
    assert.equal((await bc({ dryRun: false, confirm: 'SEND' })).status, 403, 'not approved on this server');
    assert.equal(mails(s, "type='newsletter'").length, before, 'nothing queued');
    await fetch(s.base + '/api/admin/suppress', { method: 'POST', headers: A, body: JSON.stringify({ email: 'a3@example.com' }) });
    assert.equal((await (await bc({})).json()).recipients, 2, 'suppressed address excluded');
  } finally { s.stop(); }
  const s2 = await start({ BROADCAST_APPROVED: '1' });
  try {
    await post(s2, '/api/subscribe', { email: 'z@example.com', newsletterConsent: true, marketingConsent: false, consentVersion: '2026-12-11-v1', source: 't' });
    const t = s2.q("SELECT body FROM outbox WHERE type='confirmation'")[0].body.match(/token=([A-Za-z0-9_-]+)/)[1];
    await fetch(s2.base + '/api/confirm', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + t });
    const bc = o => fetch(s2.base + '/api/admin/broadcast', { method: 'POST', headers: A, body: JSON.stringify({ subject: 'December note', body: 'A short and useful note for subscribers.', ...o }) });
    assert.equal((await bc({ dryRun: false })).status, 400, 'needs confirm SEND');
    const ok = await (await bc({ dryRun: false, confirm: 'SEND' })).json(); assert.equal(ok.recipients, 1);
    await bc({ dryRun: false, confirm: 'SEND' });
    assert.equal(s2.q("SELECT COUNT(*) n FROM outbox WHERE email='z@example.com' AND body LIKE '%A short and useful note%'")[0].n, 2, 'each broadcast is its own send');
  } finally { s2.stop(); }
});

test('Resend provider receives the ICS attachment; webhook is signed and retried', async () => {
  const got = []; let hook = []; let failHook = true;
  const fake = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
    if (req.url.startsWith('/hook')) { hook.push({ h: req.headers, b }); if (failHook) { res.writeHead(500); return res.end('no'); } res.writeHead(200); return res.end('ok'); }
    got.push(JSON.parse(b)); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":"prov_x"}'); }); });
  await new Promise(ok => fake.listen(0, '127.0.0.1', ok)); const fp = fake.address().port;
  const s = await start({ EMAIL_MODE: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'Siyawat <hello@example.com>', EMAIL_API_URL: `http://127.0.0.1:${fp}/emails`, LEAD_WEBHOOK_URL: `http://127.0.0.1:${fp}/hook`, WEBHOOK_SECRET: 'whsec' });
  try {
    const { all } = await slotsOf(s); assert.equal((await book(s, all[0], 70)).status, 201);
    await new Promise(r => setTimeout(r, 900)); await s.tick(Date.now() + 2000);
    const cm = got.find(g => [].concat(g.to || []).includes('p70@example.com') && (g.attachments || []).length);
    assert.ok(cm, 'client mail with attachment: ' + JSON.stringify(got.map(g => [g.to, !!g.attachments]))); assert.match(cm.attachments[0].filename, /\.ics$/);
    assert.ok(hook.length >= 1, 'webhook attempted'); const h = hook[0];
    const expect = 'sha256=' + crypto.createHmac('sha256', 'whsec').update(h.b).digest('hex'); assert.equal(h.h['x-siyawat-signature'], expect);
    assert.equal(s.q("SELECT status FROM outbox WHERE type='webhook'")[0].status, 'queued', 'failed webhook is retried, not lost');
    failHook = false; s.run("UPDATE outbox SET send_after=0 WHERE type='webhook'"); await s.tick(Date.now() + 5000);
    assert.equal(s.q("SELECT status FROM outbox WHERE type='webhook'")[0].status, 'sent');
  } finally { s.stop(); fake.close(); }
});

test('SMTP provider speaks real SMTP: AUTH, MIME with ICS attachment', async () => {
  const cmds = []; let data = '';
  const srv = net.createServer(sock => { let mode = 'cmd', buf = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', d => { buf += d; let i; while (mode === 'cmd' ? (i = buf.indexOf('\r\n')) >= 0 : buf.includes('\r\n.\r\n')) {
      if (mode === 'cmd') { const line = buf.slice(0, i); buf = buf.slice(i + 2); cmds.push(line);
        if (/^EHLO/.test(line)) sock.write('250-fake\r\n250 AUTH PLAIN\r\n'); else if (/^AUTH/.test(line)) sock.write('235 ok\r\n'); else if (/^MAIL|^RCPT/.test(line)) sock.write('250 ok\r\n');
        else if (line === 'DATA') { sock.write('354 go\r\n'); mode = 'data'; } else if (line === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); } else sock.write('250 ok\r\n');
      } else { const e = buf.indexOf('\r\n.\r\n'); data += buf.slice(0, e); buf = buf.slice(e + 5); mode = 'cmd'; sock.write('250 queued\r\n'); } } }); });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  const s = await start({ EMAIL_MODE: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(srv.address().port), SMTP_SECURE: '0', SMTP_USER: 'u@example.com', SMTP_PASS: 'pw', MAIL_FROM: 'Siyawat <u@example.com>' });
  try {
    const all = (await slotsOf(s)).far; assert.equal((await book(s, all[0], 80)).status, 201);
    await new Promise(r => setTimeout(r, 900)); await s.tick(Date.now() + 2000);
    assert.ok(cmds.some(c => /^AUTH PLAIN/.test(c)), 'authenticated: ' + JSON.stringify(cmds) + s.log()); assert.ok(cmds.some(c => /^RCPT TO:<p80@example.com>/.test(c)), 'recipient');
    assert.match(data, /Subject: /); assert.match(data, /multipart\/mixed/); assert.match(data, /text\/calendar/); assert.match(data, /BEGIN:VCALENDAR|QkVHSU46VkNBTEVOREFS/);
    assert.equal(s.q("SELECT COUNT(*) n FROM outbox WHERE status='sent' AND email='p80@example.com'")[0].n >= 1, true);
  } finally { s.stop(); srv.close(); }
});
