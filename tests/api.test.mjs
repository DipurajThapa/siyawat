import { waitForServer } from './child.mjs';
// API tests: spawn real server processes against temporary databases. Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(import.meta.dirname, '..');
let nextPort = 4300 + Math.floor(Math.random() * 400);
async function start(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-'));
  const port = nextPort++;
  const env = { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', WHATSAPP_ENABLED: '0', BROADCAST_APPROVED: '0', SEQUENCES_APPROVED: '0', MARKETING_SEQUENCE_APPROVED: '0', TRUST_PROXY: '0', LEAD_WEBHOOK_URL: '', BOOKING_CONFIG: '', OWNER_EMAIL: '', ENQUIRY_TO: '', PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: join(dir, 't.sqlite'), TOKEN_SECRET: 'x'.repeat(40), ADMIN_SECRET: 'admin-secret-for-tests-123456', EMAIL_MODE: 'console', WORKER: '0', SITE_DIR: join(ROOT, 'dist'), ...extra };
  const child = spawn('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await waitForServer(child, dir);
  const base = `http://127.0.0.1:${port}`;
  const open = () => { const d = new DatabaseSync(join(dir, 't.sqlite')); d.exec('PRAGMA busy_timeout=5000'); return d; };
  const q = (sql, ...a) => { const d = open(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
  const run = (sql, ...a) => { const d = open(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };
  return { base, port, q, run, stop: () => child.kill() };
}
const jpost = (s, path, body, headers = {}) => fetch(s.base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base, ...headers }, body: JSON.stringify(body) });
const goodLead = { name: 'Asha Rao', email: 'asha@example.com', service: 'websites', tier: 'standard', region: 'UAE', budget: '5to15k', timeline: 'asap', company: 'Rao Trading', phone: '+971500000000', reply: 'call', message: 'Our website gets traffic but very few enquiries. We want to fix the form and the offer page.', privacyAcknowledged: true, marketingConsent: false, source: 'pricing' };
const token = body => body.match(/token=([A-Za-z0-9_-]+)/)[1];
const confirmToken = (s, email) => { const row = s.q("SELECT body FROM outbox WHERE email=? AND type='confirmation' ORDER BY created_at DESC LIMIT 1", email)[0]; return token(row.body); };
const confirmPost = (s, t) => fetch(s.base + '/api/confirm', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + t });

test('health, static pages, security headers, redirects and traversal', async () => {
  const s = await start();
  try {
    assert.equal((await (await fetch(s.base + '/healthz')).json()).ok, true);
    const home = await fetch(s.base + '/'); assert.equal(home.status, 200);
    assert.match(home.headers.get('content-security-policy'), /default-src 'self'/); assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(s.base + '/services/marketing/')).status, 200);
    const r = await fetch(s.base + '/services/marketing', { redirect: 'manual' }); assert.equal(r.status, 301);
    const b = await fetch(s.base + '/blog/website-checklist.html', { redirect: 'manual' }); assert.equal(b.status, 301); assert.equal(b.headers.get('location'), '/insights/website-checklist/');
    const nf = await fetch(s.base + '/nope/'); assert.equal(nf.status, 404);
    const trav = await new Promise(ok => http.get({ host: '127.0.0.1', port: s.port, path: '/%2e%2e/server/server.mjs' }, res => { res.resume(); ok(res.statusCode); })); assert.equal(trav, 404);
  } finally { s.stop(); }
});

test('lead: validation, storage, scoring, duplicate, honeypot, origin', async () => {
  const s = await start({ LEAD_RATE_MAX: '100' });
  try {
    assert.equal((await jpost(s, '/api/lead', { ...goodLead, email: 'bad' })).status, 400);
    assert.equal((await jpost(s, '/api/lead', { ...goodLead, privacyAcknowledged: false })).status, 400);
    assert.equal((await jpost(s, '/api/lead', { ...goodLead, message: 'short' })).status, 400);
    assert.equal((await fetch(s.base + '/api/lead', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: JSON.stringify(goodLead) })).status, 403);
    assert.equal((await fetch(s.base + '/api/lead', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: s.base }, body: '{}' })).status, 415);
    const ok = await jpost(s, '/api/lead', goodLead); assert.equal(ok.status, 201);
    const { reference } = await ok.json();
    const row = s.q('SELECT * FROM leads WHERE id=?', reference)[0];
    assert.equal(row.email, 'asha@example.com'); assert.equal(row.priority, 'hot'); assert.ok(row.score >= 8); assert.equal(row.status, 'new');
    const dup = await (await jpost(s, '/api/lead', goodLead)).json(); assert.equal(dup.reference, reference);
    assert.equal(s.q('SELECT COUNT(*) n FROM leads')[0].n, 1);
    await jpost(s, '/api/lead', { ...goodLead, email: 'bot@example.com', website: 'http://spam' });
    assert.equal(s.q("SELECT COUNT(*) n FROM leads WHERE email='bot@example.com'")[0].n, 0, 'honeypot stores nothing');
    const cold = await (await jpost(s, '/api/lead', { name: 'Lee', email: 'lee@example.com', message: 'Just looking around at what you offer for now, thanks.', privacyAcknowledged: true, region: 'Other' })).json();
    assert.equal(s.q('SELECT priority FROM leads WHERE id=?', cold.reference)[0].priority, 'cold');
    assert.equal(s.q("SELECT COUNT(*) n FROM subscribers")[0].n, 0, 'a lead never creates a subscriber');
  } finally { s.stop(); }
});

test('lead rate limit triggers after the configured number of requests', async () => {
  const s = await start({ LEAD_RATE_MAX: '3' });
  try {
    const codes = []; for (let i = 0; i < 5; i++) codes.push((await jpost(s, '/api/lead', { ...goodLead, email: `u${i}@example.com`, message: goodLead.message + i })).status);
    assert.deepEqual(codes, [201, 201, 201, 429, 429]);
  } finally { s.stop(); }
});

test('subscribe is refused honestly when email is not configured', async () => {
  const s = await start({ EMAIL_MODE: 'off' });
  try {
    const r = await jpost(s, '/api/subscribe', { email: 'a@example.com', newsletterConsent: true, marketingConsent: false }); assert.equal(r.status, 503);
    assert.equal(s.q('SELECT COUNT(*) n FROM subscribers')[0].n, 0);
    assert.equal((await jpost(s, '/api/lead', goodLead)).status, 201, 'leads still work without email');
  } finally { s.stop(); }
});

test('newsletter double opt-in, separate marketing consent, token reuse and expiry', async () => {
  const s = await start();
  try {
    const sub = b => jpost(s, '/api/subscribe', { consentVersion: '2026-12-11-v1', source: 'test', ...b });
    assert.equal((await sub({ email: 'nope', newsletterConsent: true, marketingConsent: false })).status, 400);
    assert.equal((await sub({ email: 'a@example.com', newsletterConsent: false, marketingConsent: false })).status, 400);
    assert.equal((await sub({ email: 'a@example.com', newsletterConsent: true, marketingConsent: false })).status, 202);
    let row = s.q("SELECT * FROM subscribers WHERE email='a@example.com'")[0];
    assert.equal(row.newsletter_active, 0, 'inactive until confirmed'); assert.equal(row.marketing_requested, 0);
    const ev = s.q('SELECT event,scope FROM consent_events WHERE subscriber_id=?', row.id).map(e => e.event + ':' + e.scope);
    assert.deepEqual(ev.sort(), ['not_requested:marketing', 'requested:newsletter']);
    const t = confirmToken(s, 'a@example.com');
    assert.match(await (await fetch(`${s.base}/api/confirm?token=${t}`)).text(), /Confirm my email/);
    assert.equal(s.q("SELECT newsletter_active n FROM subscribers WHERE email='a@example.com'")[0].n, 0, 'GET alone must not confirm');
    assert.equal((await confirmPost(s, t)).status, 200);
    row = s.q("SELECT * FROM subscribers WHERE email='a@example.com'")[0];
    assert.equal(row.newsletter_active, 1); assert.equal(row.marketing_active, 0, 'marketing stays off when not requested');
    assert.equal((await confirmPost(s, t)).status, 400, 'token reuse rejected');
    assert.ok(s.q("SELECT 1 FROM outbox WHERE email='a@example.com' AND type='newsletter' AND body LIKE '%enquiry-checklist%'").length, 'checklist email queued');
    assert.equal(s.q("SELECT COUNT(*) n FROM outbox WHERE type='marketing'")[0].n, 0, 'no marketing email queued');
    // marketing requested + expiry
    await sub({ email: 'b@example.com', newsletterConsent: true, marketingConsent: true });
    const t2 = confirmToken(s, 'b@example.com');
    s.run('UPDATE tokens SET expires_at=? WHERE hash IS NOT NULL AND used_at IS NULL', Date.now() - 1000);
    assert.equal((await confirmPost(s, t2)).status, 400, 'expired token rejected');
    assert.equal(s.q("SELECT newsletter_active n FROM subscribers WHERE email='b@example.com'")[0].n, 0);
    assert.equal(s.q("SELECT COUNT(*) n FROM outbox WHERE email='b@example.com' AND type='confirmation'")[0].n, 1);
    await sub({ email: 'b@example.com', newsletterConsent: true, marketingConsent: true });
    assert.equal(s.q("SELECT COUNT(*) n FROM outbox WHERE email='b@example.com' AND type='confirmation'")[0].n, 1, 'throttled: one confirmation per hour');
    s.run("UPDATE outbox SET created_at=created_at-7200000 WHERE type='confirmation'");
    await sub({ email: 'b@example.com', newsletterConsent: true, marketingConsent: true });
    const t3 = confirmToken(s, 'b@example.com'); assert.equal((await confirmPost(s, t3)).status, 200);
    row = s.q("SELECT * FROM subscribers WHERE email='b@example.com'")[0]; assert.equal(row.marketing_active, 1);
    assert.ok(s.q("SELECT 1 FROM consent_events WHERE subscriber_id=? AND event='confirmed' AND scope='marketing'", row.id).length);
    assert.equal(s.q("SELECT COUNT(*) n FROM outbox WHERE type='marketing'")[0].n, 0, 'marketing sequence held until owner approves');
    // duplicate subscribe by someone else cannot change an active record
    await sub({ email: 'a@example.com', newsletterConsent: true, marketingConsent: true });
    assert.equal(s.q("SELECT marketing_active n FROM subscribers WHERE email='a@example.com'")[0].n, 0, 'marketing not enabled before confirmation');
    // unsubscribe scopes
    const sid = row.id, mk = (scope) => `/api/unsubscribe?id=${sid}&scope=${scope}`;
    const sig = (scope) => { const m = s.q("SELECT body FROM outbox WHERE subscriber_id=? AND type='newsletter' LIMIT 1", sid)[0].body.match(/scope=newsletter&token=([^\s]+)/); return m; };
    const nlTok = sig('newsletter')[1];
    assert.equal((await fetch(s.base + mk('newsletter') + '&token=bad')).status, 400);
    assert.equal((await fetch(s.base + mk('marketing') + '&token=' + nlTok)).status, 400, 'tokens are scope specific');
    const page = await fetch(s.base + mk('newsletter') + '&token=' + nlTok); assert.equal(page.status, 200);
    assert.equal(s.q('SELECT newsletter_active n FROM subscribers WHERE id=?', sid)[0].n, 1, 'GET does not unsubscribe');
    const up = await fetch(s.base + '/api/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `id=${sid}&scope=newsletter&token=${nlTok}` }); assert.equal(up.status, 200);
    row = s.q('SELECT * FROM subscribers WHERE id=?', sid)[0]; assert.equal(row.newsletter_active, 0); assert.equal(row.marketing_active, 0, 'stopping the newsletter also stops marketing');
    assert.ok(s.q("SELECT 1 FROM suppression WHERE reason='unsubscribed'").length);
    assert.ok(s.q("SELECT 1 FROM consent_events WHERE subscriber_id=? AND event='withdrawn'", sid).length);
  } finally { s.stop(); }
});

test('marketing sequence only queues when the owner has approved it, and stops after opt-out', async () => {
  const s = await start({ MARKETING_SEQUENCE_APPROVED: '1' });
  try {
    await jpost(s, '/api/subscribe', { email: 'm@example.com', newsletterConsent: true, marketingConsent: true, consentVersion: '2026-12-11-v1' });
    await confirmPost(s, confirmToken(s, 'm@example.com'));
    const m = s.q("SELECT * FROM outbox WHERE type='marketing'"); assert.equal(m.length, 2); assert.ok(Math.min(...m.map(x => x.send_after)) > Date.now() + 2 * 86400000);
    const sub = s.q("SELECT id FROM subscribers WHERE email='m@example.com'")[0];
    const body = s.q("SELECT body FROM outbox WHERE type='marketing'")[0].body; const tk = body.match(/scope=marketing&token=([^\s]+)/)[1];
    await fetch(s.base + '/api/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `id=${sub.id}&scope=marketing&token=${tk}` });
    assert.ok(s.q("SELECT status FROM outbox WHERE type='marketing'").every(x => x.status === 'suppressed'));
  } finally { s.stop(); }
});

test('outbox retries with backoff against a failing provider, then delivers', async () => {
  let calls = 0, mode = 'fail';
  const fake = http.createServer((req, res) => { calls++; req.resume(); req.on('end', () => { if (mode === 'fail') { res.writeHead(500); res.end('boom'); } else { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":"prov_1"}'); } }); });
  await new Promise(ok => fake.listen(0, '127.0.0.1', ok));
  const s = await start({ EMAIL_MODE: 'resend', RESEND_API_KEY: 'test', MAIL_FROM: 'Siyawat <hello@example.com>', EMAIL_API_URL: `http://127.0.0.1:${fake.address().port}/emails` });
  try {
    await jpost(s, '/api/subscribe', { email: 'r@example.com', newsletterConsent: true, marketingConsent: false, consentVersion: '2026-12-11-v1' });
    await new Promise(r => setTimeout(r, 600));
    let o = s.q("SELECT * FROM outbox WHERE type='confirmation'")[0];
    assert.equal(o.status, 'queued'); assert.equal(o.attempts, 1); assert.ok(o.last_error.includes('500')); assert.ok(o.send_after > Date.now());
    mode = 'ok'; s.run("UPDATE outbox SET send_after=0 WHERE type='confirmation'");
    const w = await (await fetch(s.base + '/api/admin/worker', { method: 'POST', headers: { Authorization: 'Bearer admin-secret-for-tests-123456' } })).json();
    assert.equal(w.sent, 1); o = s.q("SELECT * FROM outbox WHERE type='confirmation'")[0]; assert.equal(o.status, 'sent'); assert.equal(o.provider_id, 'prov_1');
  } finally { s.stop(); fake.close(); }
});

test('admin: auth required, export, status update, erase keeps suppression', async () => {
  const s = await start();
  try {
    const { reference } = await (await jpost(s, '/api/lead', goodLead)).json();
    assert.equal((await fetch(s.base + '/api/admin/leads')).status, 403);
    assert.equal((await fetch(s.base + '/api/admin/leads', { headers: { Authorization: 'Bearer wrong' } })).status, 403);
    const A = { Authorization: 'Bearer admin-secret-for-tests-123456', 'Content-Type': 'application/json' };
    const list = await (await fetch(s.base + '/api/admin/leads', { headers: A })).json(); assert.equal(list.leads[0].id, reference); assert.ok(Array.isArray(list.leads[0].score_reasons)); assert.equal(list.leads[0].dedupe_key, undefined);
    const csv = await (await fetch(s.base + '/api/admin/leads?format=csv', { headers: A })).text(); assert.match(csv, /asha@example.com/);
    assert.equal((await fetch(`${s.base}/api/admin/leads/${reference}`, { method: 'POST', headers: A, body: JSON.stringify({ status: 'contacted', note: 'called' }) })).status, 200);
    assert.equal(s.q('SELECT status FROM leads WHERE id=?', reference)[0].status, 'contacted');
    const er = await (await fetch(s.base + '/api/admin/erase', { method: 'POST', headers: A, body: JSON.stringify({ email: 'asha@example.com' }) })).json(); assert.equal(er.leads_deleted, 1);
    assert.equal(s.q('SELECT COUNT(*) n FROM leads')[0].n, 0); assert.equal(s.q('SELECT COUNT(*) n FROM suppression')[0].n, 1);
  } finally { s.stop(); }
});
