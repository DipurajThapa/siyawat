import { waitForServer } from './child.mjs';
// Workflow tests: booking, lead SLA, newsletter automation. Uses TEST_MODE fake clock (POST /api/admin/tick).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(import.meta.dirname, '..');
let nextPort = 5200 + Math.floor(Math.random() * 400);
const A = { Authorization: 'Bearer admin-secret-for-tests-123456', 'Content-Type': 'application/json' };
async function start(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-wf-'));
  const port = nextPort++;
  const env = { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', WHATSAPP_ENABLED: '0', BROADCAST_APPROVED: '0', SEQUENCES_APPROVED: '0', MARKETING_SEQUENCE_APPROVED: '0', TRUST_PROXY: '0', LEAD_WEBHOOK_URL: '', BOOKING_CONFIG: '', OWNER_EMAIL: '', ENQUIRY_TO: '', PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: join(dir, 't.sqlite'), TOKEN_SECRET: 'y'.repeat(40), ADMIN_SECRET: 'admin-secret-for-tests-123456', EMAIL_MODE: 'console', WORKER: '0', TEST_MODE: '1', LEAD_RATE_MAX: '200', BOOK_RATE_MAX: '200', SITE_DIR: join(ROOT, 'dist'), ...extra };
  const child = spawn('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', d => log += d);
  await waitForServer(child, dir);
  const base = `http://127.0.0.1:${port}`;
  const open = () => { const d = new DatabaseSync(join(dir, 't.sqlite')); d.exec('PRAGMA busy_timeout=5000'); return d; };
  const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
  const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
  const tick = async at => (await fetch(base + '/api/admin/tick', { method: 'POST', headers: A, body: JSON.stringify({ now: new Date(at).toISOString() }) })).json();
  return { base, port, q, run, tick, log: () => log, stop: () => child.kill() };
}
const post = (s, path, body) => fetch(s.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify(body) });
const person = (n, o = {}) => ({ name: 'Test Person ' + n, email: `p${n}@example.com`, phone: '+971500000000', channel: 'phone', service: 'websites', privacyAcknowledged: true, ...o });
const slotsOf = async (s, days = 14) => { const j = await (await fetch(s.base + '/api/slots?days=' + days)).json(); return { ...j, all: j.days.flatMap(d => d.slots).sort() }; };
const book = (s, slot, n, o = {}) => post(s, '/api/book', { ...person(n, o), slot });
const mails = (s, where = '1=1', ...a) => s.q(`SELECT * FROM outbox WHERE ${where} ORDER BY id`, ...a);
const DAY = 86400000, HOUR = 3600000;


const tokenOf = body => (body.match(/token=([A-Za-z0-9_-]+)/) || [])[1];
const confirmPost = (s, t) => fetch(s.base + '/api/confirm', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + t });
const sub = (s, email, marketing) => post(s, '/api/subscribe', { email, newsletterConsent: true, marketingConsent: marketing, consentVersion: '2026-12-11-v1', source: 'test' });

test('consent hijack: a third party cannot switch marketing consent on or off for someone else', async () => {
  const s = await start();
  try {
    assert.equal((await sub(s, 'victim@example.com', false)).status, 202);
    assert.equal((await sub(s, 'victim@example.com', true)).status, 202, 'attacker request is accepted but throttled');
    const t = tokenOf(mails(s, "email='victim@example.com' AND type='confirmation'")[0].body);
    assert.equal((await confirmPost(s, t)).status, 200);
    const row = s.q("SELECT * FROM subscribers WHERE email='victim@example.com'")[0];
    assert.equal(row.marketing_active, 0, 'marketing stays off, the victim only asked for the newsletter');
    assert.equal(s.q("SELECT COUNT(*) n FROM consent_events WHERE subscriber_id=? AND event='confirmed' AND scope='marketing'", row.id)[0].n, 0);
    // and the reverse: a stranger cannot remove consent that was confirmed
    assert.equal((await sub(s, 'keen@example.com', true)).status, 202);
    assert.equal((await confirmPost(s, tokenOf(mails(s, "email='keen@example.com' AND type='confirmation'")[0].body))).status, 200);
    s.run("UPDATE outbox SET created_at=created_at-7200000 WHERE type='confirmation'");
    await sub(s, 'keen@example.com', false);
    assert.equal(s.q("SELECT marketing_active n FROM subscribers WHERE email='keen@example.com'")[0].n, 1, 'unconfirmed request does not change an active record');
  } finally { s.stop(); }
});

test('re-subscribing after an unsubscribe sends the welcome email again', async () => {
  const s = await start();
  try {
    await sub(s, 'back@example.com', false);
    await confirmPost(s, tokenOf(mails(s, "email='back@example.com' AND type='confirmation'")[0].body));
    const welcomes = () => mails(s, "email='back@example.com' AND type='newsletter' AND dedupe LIKE 'seq:%'").length;
    const w1 = welcomes(); assert.ok(w1 >= 1);
    const row = s.q("SELECT id FROM subscribers WHERE email='back@example.com'")[0];
    const body = mails(s, "email='back@example.com' AND type='newsletter'")[0].body, m = body.match(/id=([a-f0-9]+)&scope=newsletter&token=([^\s]+)/);
    await fetch(s.base + '/api/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `id=${m[1]}&scope=newsletter&token=${m[2]}` });
    s.run("UPDATE outbox SET created_at=created_at-7200000 WHERE type='confirmation'");
    const t0 = Date.now(); await new Promise(r => setTimeout(r, 20));
    await sub(s, 'back@example.com', false);
    const t2 = tokenOf(s.q("SELECT body FROM outbox WHERE email='back@example.com' AND type='confirmation' ORDER BY created_at DESC, rowid DESC LIMIT 1")[0].body);
    assert.equal((await confirmPost(s, t2)).status, 200);
    assert.ok(mails(s, "email='back@example.com' AND type='newsletter' AND dedupe LIKE 'seq:%' AND created_at>=?", t0).length >= 1, 'a fresh welcome is queued or sent for the returning subscriber');
  } finally { s.stop(); }
});

test('calendar files: names cannot inject lines, semicolons are escaped, SEQUENCE only goes up and cancel is last', async () => {
  const s = await start();
  try {
    const { all } = await slotsOf(s);
    const evil = 'Bob\rATTENDEE;ROLE=CHAIR:mailto:evil@x.com\rEND:VEVENT; Jane, "Q"';
    const r = await book(s, all[0], 1, { name: evil }); assert.equal(r.status, 201); const b = await r.json();
    const ics = mails(s, "type='booking-new' AND email='p1@example.com'")[0].attach_body;
    assert.ok(!/\r(?!\n)/.test(ics), 'no bare carriage returns');
    assert.equal(ics.split('\r\n').filter(l => l.startsWith('ATTENDEE')).length, 1, 'exactly one attendee line');
    assert.ok(!ics.includes('\nEND:VEVENT\r\nEND:VEVENT'), 'event not terminated early');
    const seqs = []; const sq = () => s.q("SELECT attach_body FROM outbox WHERE type LIKE 'booking-%' AND email='p1@example.com' AND attach_body IS NOT NULL ORDER BY rowid").map(x => Number((x.attach_body.match(/SEQUENCE:(\d+)/) || [])[1]));
    for (const i of [3, 4, 5]) { const rr = await post(s, '/api/book/reschedule', { id: b.id, token: b.token, slot: all[i] }); assert.equal(rr.status, 200); }
    assert.equal((await post(s, '/api/book/reschedule', { id: b.id, token: b.token, slot: all[5] })).status, 409, 'same time is refused');
    await fetch(s.base + '/api/booking/cancel', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `id=${b.id}&token=${encodeURIComponent(b.token)}` });
    const seqList = sq(); assert.deepEqual(seqList, [...seqList].sort((a, c) => a - c), 'sequence never decreases: ' + seqList);
    assert.equal(new Set(seqList).size, seqList.length, 'every message has its own sequence: ' + seqList);
    const cancel = mails(s, "type='booking-cancelled' AND email='p1@example.com'")[0].attach_body;
    assert.match(cancel, /METHOD:CANCEL/); assert.equal(Number(cancel.match(/SEQUENCE:(\d+)/)[1]), Math.max(...seqList));
    const dl = await (await fetch(`${s.base}/api/booking/ics?id=${b.id}&token=${encodeURIComponent(b.token)}`)).text();
    assert.equal(Number(dl.match(/SEQUENCE:(\d+)/)[1]), Math.max(...seqList), 'download carries the current sequence');
  } finally { s.stop(); }
});

test('hostile input: huge slot, malformed URL, open redirect, lead source, non-string fields', async () => {
  const s = await start();
  try {
    const { all } = await slotsOf(s);
    assert.equal((await book(s, '+275760-09-13T00:00:00.000Z', 1)).status, 400);
    assert.equal((await post(s, '/api/book', { ...person(2), slot: ['x'] })).status, 400);
    assert.equal((await fetch(s.base + '/%')).status, 400, 'bad percent-encoding is a 400, not a 500');
    assert.equal((await fetch(s.base + '/%E0%A4%A')).status, 400);
    const redir = await fetch(s.base + '/%2Fevil.com%2F..%2Fabout', { redirect: 'manual' });
    const loc = redir.headers.get('location') || ''; assert.ok(!loc.startsWith('//') && !/evil/.test(loc.split('/about')[0]), 'no protocol-relative redirect: ' + loc);
    const l = await post(s, '/api/lead', { name: 'Real Person', email: 'real@example.com', message: 'I would like a website for my clinic in Dubai please.', privacyAcknowledged: true, source: 'booking' });
    assert.equal(l.status, 201); assert.notEqual(s.q("SELECT source FROM leads WHERE email='real@example.com'")[0].source, 'booking');
    assert.ok(mails(s, "type='lead'").length >= 1, 'owner is told about a lead that claims to be a booking');
    const o = await post(s, '/api/lead', { name: { a: 1 }, email: 'obj@example.com', message: 'x'.repeat(30), privacyAcknowledged: true }); assert.equal(o.status, 400, 'object name rejected');
    const n = await post(s, '/api/lead', { name: 'Eve\r\nBcc: x@y.z', email: 'eve@example.com', message: 'A real message of enough length here.', privacyAcknowledged: true }); assert.equal(n.status, 201);
    assert.ok(!/[\r\n]/.test(s.q("SELECT name FROM leads WHERE email='eve@example.com'")[0].name), 'single line names');
    assert.equal((await post(s, '/api/lead', { name: 'Nul Mail', email: 'a\u0000b@c.co', message: 'A real message of enough length here.', privacyAcknowledged: true })).status, 400);
    assert.equal((await post(s, '/api/lead', { name: 'Short Tld', email: 'a@b.c', message: 'A real message of enough length here.', privacyAcknowledged: true })).status, 400);
  } finally { s.stop(); }
});

test('global ceilings stop a flood from many addresses; XFF is read from the right behind a proxy', async () => {
  const s = await start({ TRUST_PROXY: '1', LEAD_RATE_MAX: '1000', LEAD_GLOBAL_MAX: '5' });
  try {
    const go = n => fetch(s.base + '/api/lead', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base, 'X-Forwarded-For': `6.6.6.${n}, 203.0.113.9` }, body: JSON.stringify({ name: 'Flood ' + n, email: `f${n}@example.com`, message: 'A real message of enough length here ' + n, privacyAcknowledged: true }) });
    const codes = []; for (let i = 0; i < 8; i++) codes.push((await go(i)).status);
    assert.deepEqual(codes.slice(0, 5), [201, 201, 201, 201, 201]); assert.ok(codes.slice(5).every(c => c === 429), codes.join());
  } finally { s.stop(); }
  const s2 = await start({ TRUST_PROXY: '1', LEAD_RATE_MAX: '3' });
  try {
    const go = n => fetch(s2.base + '/api/lead', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s2.base, 'X-Forwarded-For': `6.6.6.${n}, 203.0.113.9` }, body: JSON.stringify({ name: 'Spoof ' + n, email: `s${n}@example.com`, message: 'A real message of enough length here ' + n, privacyAcknowledged: true }) });
    const codes = []; for (let i = 0; i < 6; i++) codes.push((await go(i)).status);
    assert.equal(codes.filter(c => c === 429).length, 3, 'rotating the left side of X-Forwarded-For does not reset the limit: ' + codes.join());
  } finally { s2.stop(); }
});

test('erase removes owner-side copies, not just the visitor mails', async () => {
  const s = await start();
  try {
    const { all } = await slotsOf(s);
    assert.equal((await book(s, all[0], 1)).status, 201);
    assert.ok(mails(s, "type='booking-owner'").length >= 1);
    const r = await fetch(s.base + '/api/admin/erase', { method: 'POST', headers: A, body: JSON.stringify({ email: 'p1@example.com' }) }); assert.equal(r.status, 200);
    assert.equal(mails(s, "type IN ('booking-owner','booking-reminder','lead','webhook')").filter(m => /p1@example\.com|Test Person 1/.test(m.body)).length, 0, 'no personal details left in the outbox');
  } finally { s.stop(); }
});

test('cancel needs a confirm step and late changes are refused', async () => {
  const s = await start();
  try {
    const { all } = await slotsOf(s);
    const b = await (await book(s, all[0], 1)).json();
    const page = await (await fetch(`${s.base}/api/booking/manage?id=${b.id}&token=${encodeURIComponent(b.token)}`)).text();
    assert.ok(!/action="\/api\/booking\/cancel"/.test(page), 'manage page does not cancel in one click');
    const conf = await (await fetch(`${s.base}/api/booking/manage?id=${b.id}&token=${encodeURIComponent(b.token)}&confirm=cancel`)).text();
    assert.match(conf, /Yes, cancel the call/);
    assert.equal(s.q('SELECT status FROM bookings WHERE id=?', b.id)[0].status, 'confirmed', 'viewing the confirm page does not cancel');
    // a call that has already started cannot be changed online
    s.run('UPDATE bookings SET start_utc=?,end_utc=? WHERE id=?', Date.now() - 600000, Date.now() + 1200000, b.id);
    assert.equal((await post(s, '/api/book/reschedule', { id: b.id, token: b.token, slot: all[3] })).status, 409);
  } finally { s.stop(); }
});
