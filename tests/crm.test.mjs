import { waitForServer } from './child.mjs';
// CRM, CMS and workspace #1 tests: real HTTP against a real server with synthetic data. No real email is sent (EMAIL_MODE=console).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(import.meta.dirname, '..');
let nextPort = 7200 + Math.floor(Math.random() * 400);
const SECRET = 'admin-secret-for-tests-123456', AUTH = { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' };
async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-crm-')), port = nextPort++;
  const env = { ...process.env, PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: join(dir, 't.sqlite'), TOKEN_SECRET: 'q'.repeat(40), ADMIN_SECRET: SECRET, EMAIL_MODE: 'console', WORKER: '0', TEST_MODE: '1', LEAD_RATE_MAX: '200', SITE_DIR: join(ROOT, 'dist') };
  const child = spawn('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await waitForServer(child, dir);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body, headers = AUTH) => { const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, body: j, headers: r.headers }; };
  const main = (sql, ...a) => { const d = new DatabaseSync(join(dir, 't.sqlite')); d.exec('PRAGMA busy_timeout=5000'); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
  const ws = (id, sql, ...a) => { const d = new DatabaseSync(join(dir, 'clients', id + '.sqlite')); d.exec('PRAGMA busy_timeout=5000'); try { return /^\s*select/i.test(sql) ? d.prepare(sql).all(...a) : d.prepare(sql).run(...a); } finally { d.close(); } };
  const tick = at => call('POST', '/api/admin/tick', { now: new Date(at).toISOString() });
  return { base, dir, call, main, ws, tick, stop: () => child.kill() };
}
const mk = async (s, name) => (await s.call('POST', '/api/owner/clients', { name })).body.client;
const home = async s => (await s.call('GET', '/api/owner/clients')).body.clients.find(c => c.home);
const lead = (s, n, o = {}) => fetch(s.base + '/api/lead', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify({ name: 'Synthetic Person ' + n, email: `syn${n}@example.com`, message: 'We need a new website and a plan for lead generation this quarter.', service: 'websites', privacyAcknowledged: true, ...o }) });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const upload = (s, id, qs, buf, type = 'image/png') => fetch(`${s.base}/api/owner/clients/${id}/media?${qs}`, { method: 'POST', headers: { Authorization: AUTH.Authorization, 'Content-Type': type }, body: buf });

test('CRM leads: validation, duplicate merge, custom fields, assignment, response clock', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Crm Alpha'), p = `/api/owner/clients/${A.id}`;
    assert.equal((await s.call('PATCH', p + '/settings', { assignment: 'round_robin', team: ['Asha', 'Ben'], custom_fields: [{ label: 'Budget band', type: 'select', options: ['low', 'high'] }] })).status, 200);
    assert.equal((await s.call('PATCH', p + '/settings', { assignment: 'random' })).status, 400, 'unknown rule refused');
    const a = (await s.call('POST', p + '/contacts', { name: 'Lead One', email: 'one@example.com', company: 'Acme FZE', custom: { budget_band: 'high' } })).body;
    const b = (await s.call('POST', p + '/contacts', { name: 'Lead Two', email: 'two@example.com' })).body;
    const lo = (await s.call('GET', `${p}/contacts/${a.id}`)).body.contact, lt = (await s.call('GET', `${p}/contacts/${b.id}`)).body.contact;
    assert.deepEqual([lo.assigned_to, lt.assigned_to], ['Asha', 'Ben'], 'round robin');
    assert.equal(lo.custom.budget_band, 'high'); assert.equal(lo.organization_name, 'Acme FZE'); assert.equal(lo.lifecycle, 'lead');
    assert.equal((await s.call('POST', p + '/contacts', { name: 'X', email: 'x@example.com', custom: { budget_band: 'medium' } })).status, 400, 'a value outside the listed options is refused');
    const dup = (await s.call('POST', p + '/contacts', { name: 'Lead One again', email: 'ONE@example.com', message: 'second message' })).body;
    assert.equal(dup.duplicate, true); assert.equal(dup.id, a.id, 'same email, same record');
    assert.equal((await s.call('GET', `${p}/contacts/${a.id}`)).body.contact.interactions.length, 1, 'repeat enquiry kept on the timeline');
    assert.equal((await s.call('POST', p + '/contacts', { name: 'Bad', email: 'bad' })).status, 400);
    assert.equal((await s.call('PATCH', `${p}/contacts/${a.id}`, { stage: 'won' })).status, 400, 'won is a deal stage, not a lead status');
    // an outbound email on the timeline stops the reply clock and moves the lead to contacted
    assert.equal(lo.sla_state, 'open');
    await s.call('POST', `${p}/contacts/${a.id}/interactions`, { kind: 'email', subject: 'Hello', body: 'Thanks for your enquiry' });
    const after = (await s.call('GET', `${p}/contacts/${a.id}`)).body.contact; assert.equal(after.stage, 'contacted'); assert.equal(after.sla_state, 'met'); assert.ok(after.first_response_at);
    assert.equal((await s.call('POST', `${p}/contacts/${a.id}/interactions`, { kind: 'carrier-pigeon', body: 'x' })).status, 400);
    assert.equal((await s.call('POST', `${p}/contacts/${a.id}/interactions`, { kind: 'note', body: '' })).status, 400);
  } finally { s.stop(); }
});

test('CRM deals: convert, stages, lost reason, proposal follow-up, onboarding tasks, reopen', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Crm Beta'), p = `/api/owner/clients/${A.id}`;
    const c = (await s.call('POST', p + '/contacts', { name: 'Buyer', email: 'buyer@example.com', company: 'Buyer LLC', value: 9000 })).body.id;
    const d = (await s.call('POST', `${p}/contacts/${c}/convert`, {})).body.id, G = async () => (await s.call('GET', `${p}/deals/${d}`)).body.deal;
    let deal = await G(); assert.equal(deal.stage, 'qualification'); assert.equal(deal.value, 9000); assert.equal(deal.organization_name, 'Buyer LLC');
    assert.equal((await s.call('GET', `${p}/contacts/${c}`)).body.contact.lifecycle, 'prospect');
    assert.equal((await s.call('PATCH', `${p}/deals/${d}`, { stage: 'lost' })).status, 400, 'lost needs a reason');
    await s.call('PATCH', `${p}/deals/${d}`, { stage: 'proposal' }); await s.call('PATCH', `${p}/deals/${d}`, { stage: 'negotiation' }); await s.call('PATCH', `${p}/deals/${d}`, { stage: 'proposal' });
    deal = await G(); assert.equal(deal.tasks.filter(t => /proposal/i.test(t.title)).length, 1, 'follow-up task is created once');
    await s.call('PATCH', `${p}/deals/${d}`, { stage: 'won' }); deal = await G();
    assert.equal(deal.probability, 100); assert.ok(deal.closed_at); assert.equal(deal.tasks.filter(t => /^Onboarding:/.test(t.title)).length, 5);
    assert.equal((await s.call('GET', `${p}/contacts/${c}`)).body.contact.lifecycle, 'customer');
    await s.call('PATCH', `${p}/deals/${d}`, { stage: 'negotiation' }); deal = await G();
    assert.equal(deal.closed_at, null); assert.equal(deal.tasks.filter(t => /^Onboarding:/.test(t.title) && !t.done_at).length, 0, 'reopening closes the onboarding checklist');
    await s.call('PATCH', `${p}/deals/${d}`, { stage: 'lost', lost_reason: 'Timing' }); assert.equal((await G()).lost_reason, 'Timing');
    assert.equal((await s.call('PATCH', `${p}/deals/${d}`, { stage: 'flying' })).status, 400);
    assert.equal((await s.call('POST', p + '/deals', { title: 'No stage skip', contact_id: c, stage: 'won' })).status, 400, 'new deals start open');
    const dash = (await s.call('GET', p + '/dashboard')).body; assert.equal(dash.deals.lost, 1); assert.equal(dash.deals.won, 0);
  } finally { s.stop(); }
});

test('CRM data tools: organizations, import and export, views, templates, tasks, rules', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Crm Gamma'), p = `/api/owner/clients/${A.id}`;
    const o1 = (await s.call('POST', p + '/orgs', { name: 'Same Co' })).body.id, o2 = (await s.call('POST', p + '/orgs', { name: 'SAME co' })).body.id; assert.equal(o1, o2, 'organization names are unique ignoring case');
    const csv = 'Full Name,E-mail,Company,Source,Status\r\n"Ada, Lovelace",ada@example.com,Engines Ltd,linkedin,qualified\r\n=cmd|calc,evil@example.com,,import,\r\nNoEmail Person,,,,\r\nBroken,not-an-email,,,\r\nAda Again,ada@example.com,,,\r\n';
    const imp = (await s.call('POST', p + '/contacts/import', { csv })).body;
    assert.deepEqual([imp.created, imp.duplicates, imp.failed], [3, 1, 1], JSON.stringify(imp)); assert.ok(imp.errors[0].includes('Row 5'));
    assert.equal((await s.call('POST', p + '/contacts/import', { csv: 'foo,bar\r\n1,2' })).status, 400, 'needs a name column');
    const ex = await fetch(`${s.base}${p}/contacts/export`, { headers: AUTH }); const text = await ex.text();
    assert.match(ex.headers.get('content-type'), /text\/csv/); assert.ok(text.includes(`"'=cmd|calc"`), 'formula cells are neutralised'); assert.ok(!text.includes('\n"=cmd'));
    assert.equal((await s.call('GET', p + '/contacts?q=Engines')).body.contacts.length, 1);
    assert.equal((await s.call('GET', p + '/contacts?source=linkedin&stage=qualified')).body.total, 1);
    assert.equal((await s.call('GET', p + '/contacts?sort=name;drop&dir=x')).status, 200, 'unknown sort is ignored, not injected');
    const v = (await s.call('POST', p + '/views', { entity: 'leads', name: 'Hot', filters: { stage: 'qualified' } })).body.id; assert.equal((await s.call('GET', p + '/views')).body.views[0].spec.filters.stage, 'qualified');
    assert.equal((await s.call('DELETE', `${p}/views/${v}`)).status, 200);
    const t = (await s.call('POST', p + '/templates', { name: 'Intro', subject: 'Hi {{first_name}}', body: 'Dear {{name}} at {{company}}' })).body.id;
    const ada = (await s.call('GET', p + '/contacts?q=Lovelace')).body.contacts[0]; const r = (await s.call('GET', `${p}/templates/${t}/render?contact=${ada.id}`)).body;
    assert.equal(r.subject, 'Hi Ada,'); assert.ok(r.body.includes('Engines Ltd')); assert.ok(r.warning, 'no marketing consent is flagged');
    assert.equal((await s.call('POST', p + '/tasks', { title: 'Ring Ada', contact_id: ada.id, priority: 'high', assigned_to: 'Me' })).status, 201);
    assert.equal((await s.call('PATCH', `${p}/contacts/${ada.id}`, { assigned_to: 'Me' })).body.contact.assigned_to, 'Me');
    // rules: stale lead gets one follow-up task per week, an overdue first reply is flagged
    s.ws(A.id, "UPDATE contacts SET last_touch_at=?,sla_due_at=? WHERE email='evil@example.com'", Date.now() - 20 * 86400e3, Date.now() - 3600e3);
    const run1 = (await s.call('POST', p + '/rules/run', {})).body, run2 = (await s.call('POST', p + '/rules/run', {})).body;
    assert.ok(run1.stale_tasks >= 1 && run1.sla_breached >= 1, JSON.stringify(run1)); assert.equal(run2.stale_tasks, 0, 'running the rules twice makes no duplicates'); assert.equal(run2.sla_breached, 0);
    assert.equal((await s.call('GET', p + '/attention')).body.sla_breached.length, 1);
    const dash = (await s.call('GET', p + '/dashboard')).body; assert.equal(dash.leads.created, 3); assert.ok(dash.leads.by_source.length >= 2);
  } finally { s.stop(); }
});

test('migration: a version 1 client database upgrades to version 2 without losing data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-mig-')), cid = 'a'.repeat(32);
  try {
    const script = `import { DatabaseSync } from 'node:sqlite'; import { SCHEMA_V1, migrateTenant } from ${JSON.stringify(pathToFileURL(join(ROOT, 'server/tenant.mjs')).href)};
      const h = new DatabaseSync(${JSON.stringify(join(dir, 'c.sqlite'))}); h.exec(SCHEMA_V1); h.exec("PRAGMA user_version=1"); h.prepare("INSERT INTO profile(k,v) VALUES('tenant_id','${cid}')").run();
      const t = Date.now(), ins = (id, n, st, co) => h.prepare('INSERT INTO contacts(id,name,email,company,stage,value,created_at,updated_at,last_touch_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, n, n + '@x.test', co, st, 500, t, t, t);
      ins('c1', 'new1', 'new', 'A'); ins('c2', 'prop', 'proposal', 'B'); ins('c3', 'won1', 'won', 'B'); ins('c4', 'lost1', 'lost', null);
      h.prepare("INSERT INTO notes(id,contact_id,body,created_at) VALUES('n1','c1','kept note',?)").run(t);
      migrateTenant(h, '${cid}', ${JSON.stringify(dir)});
      const q = s => h.prepare(s).all();
      console.log(JSON.stringify({ v: h.prepare('PRAGMA user_version').get().user_version, deals: q('SELECT stage FROM deals ORDER BY stage').map(d => d.stage), stages: q('SELECT stage FROM contacts ORDER BY id').map(c => c.stage), orgs: q('SELECT name FROM organizations ORDER BY name').map(o => o.name), inter: q('SELECT kind,body FROM interactions'), notes: q("SELECT name FROM sqlite_master WHERE name='notes'").length }));`;
    const r = spawnSync('node', ['--no-warnings', '--input-type=module', '-e', script], { env: { ...process.env, DATABASE_PATH: join(dir, 'm.sqlite'), TOKEN_SECRET: 'q'.repeat(40) }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); const o = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(o.v, 2); assert.deepEqual(o.deals, ['lost', 'proposal', 'won']); assert.deepEqual(o.stages, ['new', 'converted', 'converted', 'converted']); assert.deepEqual(o.orgs, ['A', 'B'].slice(1));
    assert.deepEqual(o.inter, [{ kind: 'note', body: 'kept note' }]); assert.equal(o.notes, 0);
    assert.ok(readdirSync(join(dir, 'migrations')).some(f => f.includes('before-v2')), 'a safety copy was taken first');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CMS: drafts, review, SEO checks, revisions, redirects, media, link checker, public rendering', async () => {
  const s = await start();
  try {
    const H = await home(s), p = `/api/owner/clients/${H.id}`;
    const long = 'Intro paragraph that explains the idea clearly for a business owner who is short on time.\n\n## A heading\n\nMore detail with a [link to services](/services/) and a [broken link](/nowhere-page/).';
    const post = (await s.call('POST', p + '/posts', { title: 'How to choose a web partner', body: long, category: 'websites', tags: 'Web, Planning', excerpt: 'Five questions to ask before you sign.', seo_desc: 'A practical guide for owners choosing a web partner in the UAE, with five questions to ask before you sign anything.' })).body;
    assert.equal(post.slug, 'how-to-choose-a-web-partner');
    assert.equal((await s.call('POST', p + '/posts', { title: 'x', slug: 'admin' })).body.slug, 'admin-page', 'reserved addresses are never used');
    assert.equal((await s.call('PATCH', `${p}/posts/${post.id}`, { slug: 'book' })).status, 400);
    let g = (await s.call('GET', `${p}/posts/${post.id}`)).body; assert.deepEqual(g.post.tags, ['web', 'planning']); assert.ok(g.checks.warnings.length >= 0);
    assert.equal((await s.call('PATCH', `${p}/posts/${post.id}`, { body: 'short', status: 'published' })).status, 400, 'too short to publish');
    await s.call('PATCH', `${p}/posts/${post.id}`, { body: long + ' Edited.', note: 'second draft' });
    const revs = (await s.call('GET', `${p}/posts/${post.id}/revisions`)).body.revisions; assert.ok(revs.length >= 2);
    const oldest = revs[revs.length - 1];
    await s.call('PATCH', `${p}/posts/${post.id}`, { body: long + ' Edited twice, with more words.' });
    await s.call('POST', `${p}/posts/${post.id}/revisions/${oldest.id}/restore`, {});
    assert.ok(!(await s.call('GET', `${p}/posts/${post.id}`)).body.post.body.includes('Edited'), 'restore brings back an earlier version');
    assert.equal((await s.call('GET', `${p}/links/check`)).body.broken.length, 0, 'drafts are not link-checked');
    await s.call('PATCH', `${p}/posts/${post.id}`, { status: 'review' }); const broken = (await s.call('GET', `${p}/links/check`)).body.broken; assert.equal(broken.length, 1); assert.equal(broken[0].link, '/nowhere-page/');
    await s.call('PATCH', `${p}/posts/${post.id}`, { status: 'published' });
    // public rendering from the template, with the safe markdown subset
    const r = await fetch(`${s.base}/insights/${post.slug}/`); const html = await r.text();
    assert.equal(r.status, 200); assert.ok(html.includes('<h1>How to choose a web partner</h1>')); assert.ok(html.includes('rel="noindex') || html.includes('noindex, nofollow'), 'preview builds stay noindex');
    assert.ok(html.includes('"@type":"Article"')); assert.ok(!html.includes('ZZ') || !/ZZ[A-Z0-9]+ZZ/.test(html), 'no template markers left');
    assert.equal((await fetch(`${s.base}/_tpl/article.html`)).status, 404, 'templates are internal');
    assert.ok((await (await fetch(`${s.base}/insights/`)).text()).includes('How to choose a web partner'), 'new articles appear on the insights page');
    assert.equal((await fetch(`${s.base}/services/`)).status, 200, 'static pages are untouched');
    // renaming a published address keeps the old one working
    await s.call('PATCH', `${p}/posts/${post.id}`, { slug: 'choose-a-web-partner' });
    const rd = await fetch(`${s.base}/insights/${post.slug}/`, { redirect: 'manual' }); assert.equal(rd.status, 301); assert.equal(rd.headers.get('location'), '/insights/choose-a-web-partner/');
    assert.equal((await s.call('POST', p + '/redirects', { from_path: '/insights/choose-a-web-partner', to_path: '/insights/how-to-choose-a-web-partner' })).status, 400, 'loops are refused');
    assert.equal((await s.call('POST', p + '/redirects', { from_path: '/old-offer', to_path: '/services/' })).status, 201);
    assert.equal((await fetch(`${s.base}/old-offer`, { redirect: 'manual' })).status, 301);
    assert.equal((await s.call('POST', p + '/redirects', { from_path: '/api/x', to_path: '/' })).status, 400);
    // pages live at the root; static pages win
    const pg = (await s.call('POST', p + '/posts', { title: 'Partner programme', kind: 'page', body: 'A standalone page for the partner programme that explains how it works in plain words.' })).body;
    await s.call('PATCH', `${p}/posts/${pg.id}`, { status: 'published' }); assert.equal((await fetch(`${s.base}/partner-programme/`)).status, 200);
    const clash = (await s.call('POST', p + '/posts', { title: 'Services', kind: 'page', body: 'This page tries to take over a static address and must not win against it.' })).body; await s.call('PATCH', `${p}/posts/${clash.id}`, { status: 'published' });
    assert.ok((await (await fetch(`${s.base}/services/`)).text()).includes('services'), 'static page still served');
    // scheduling goes live through the hourly tick
    const sch = (await s.call('POST', p + '/posts', { title: 'Scheduled idea', body: 'Body long enough to pass the quality check before it is scheduled for later.' })).body;
    await s.call('PATCH', `${p}/posts/${sch.id}`, { status: 'scheduled', publish_at: new Date(Date.now() + 3600e3).toISOString() });
    assert.equal((await fetch(`${s.base}/insights/${sch.slug}/`)).status, 404);
    await s.tick(Date.now() + 2 * 3600e3);
    assert.equal((await s.call('GET', `${p}/posts/${sch.id}`)).body.post.status, 'published', 'the timer publishes it');
    // media
    const bad = await upload(s, H.id, 'alt=', PNG); assert.equal(bad.status, 400, 'alt text is required');
    assert.equal((await upload(s, H.id, 'alt=x', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/svg+xml')).status, 415, 'svg is refused');
    assert.equal((await upload(s, H.id, 'alt=x', Buffer.alloc(2.5 * 1024 * 1024, 1))).status, 413, 'oversized images are refused');
    const up = await upload(s, H.id, 'alt=' + encodeURIComponent('A tiny test image'), PNG); assert.equal(up.status, 201); const m = await up.json();
    const mr = await fetch(s.base + m.url); assert.equal(mr.status, 200); assert.equal(mr.headers.get('content-type'), 'image/png'); assert.match(mr.headers.get('x-content-type-options') || '', /nosniff/i);
    await s.call('PATCH', `${p}/posts/${sch.id}`, { body: `Body long enough to pass the quality check, with an image: ![A tiny test image](${m.url})` });
    assert.equal((await s.call('DELETE', `${p}/media/${m.id}`)).status, 409, 'a used image cannot be deleted');
    const A = await mk(s, 'Other Client'); assert.equal((await fetch(s.base + m.url.replace('/media/', '/media/'))).status, 200);
    assert.equal((await s.call('GET', `/api/owner/clients/${A.id}/media`)).body.media.length, 0, 'media lists are per client');
  } finally { s.stop(); }
});

test('workspace #1: site leads and bookings arrive once, status flows both ways, erase cascades', async () => {
  const s = await start();
  try {
    const H = await home(s), p = `/api/owner/clients/${H.id}`; assert.ok(H, 'home workspace exists');
    assert.equal((await s.call('DELETE', p, { confirm: H.slug })).status, 400, 'the home workspace cannot be deleted');
    assert.equal((await s.call('PATCH', p, { status: 'paused' })).status, 400);
    assert.equal((await lead(s, 1, { utm_campaign: 'dec-launch', utm_source: 'linkedin' })).status, 201);
    let cs = (await s.call('GET', p + '/contacts')).body.contacts; assert.equal(cs.length, 1);
    const c = cs[0]; assert.equal(c.email, 'syn1@example.com'); assert.equal(c.campaign, 'dec-launch'); assert.equal(c.source, 'linkedin'); assert.ok(c.ext_ref.startsWith('lead:')); assert.ok(c.sla_due_at - c.created_at > 23 * 3600e3);
    await s.call('POST', p + '/sync', {}); assert.equal((await s.call('GET', p + '/contacts')).body.contacts.length, 1, 'syncing again adds nothing');
    assert.equal((await lead(s, 1, { message: 'A different message from the same person about another need.' })).status, 201);
    cs = (await s.call('GET', p + '/contacts')).body.contacts; assert.equal(cs.length, 1, 'the same person stays one contact'); assert.ok((await s.call('GET', `${p}/contacts/${c.id}`)).body.contact.interactions.some(i => i.subject === 'Repeat enquiry'));
    // workspace to main: the reply clock stops and status carries across
    assert.equal(s.main('SELECT status,first_contact_at FROM leads')[0].first_contact_at, null);
    await s.call('PATCH', `${p}/contacts/${c.id}`, { stage: 'contacted' });
    const m1 = s.main("SELECT status,first_contact_at FROM leads ORDER BY created_at")[0]; assert.equal(m1.status, 'contacted'); assert.ok(m1.first_contact_at);
    const d = (await s.call('POST', `${p}/contacts/${c.id}/convert`, {})).body.id; await s.call('PATCH', `${p}/deals/${d}`, { stage: 'proposal' }); assert.equal(s.main('SELECT status FROM leads ORDER BY created_at')[0].status, 'proposal');
    await s.call('PATCH', `${p}/deals/${d}`, { stage: 'won' }); assert.equal(s.main('SELECT status FROM leads ORDER BY created_at')[0].status, 'won');
    // main to workspace: a legacy status change reaches the workspace on the next sync
    await lead(s, 2); const id2 = s.main("SELECT id FROM leads WHERE email='syn2@example.com'")[0].id;
    assert.equal((await fetch(`${s.base}/api/admin/leads/${id2}`, { method: 'POST', headers: AUTH, body: JSON.stringify({ status: 'deferred' }) })).status, 200);
    await s.tick(Date.now() + 1000);
    assert.equal((await s.call('GET', p + '/contacts?q=syn2')).body.contacts[0].stage, 'nurture');
    assert.equal(s.main("SELECT status FROM leads WHERE email='syn2@example.com'")[0].status, 'deferred', 'no ping-pong back');
    // a booking becomes a meeting and a preparation task
    const slots = (await (await fetch(s.base + '/api/slots?days=14')).json()).days.flatMap(x => x.slots).sort().filter(x => Date.parse(x) - Date.now() > 30 * 3600e3);
    const bk = await fetch(s.base + '/api/book', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify({ name: 'Booker One', email: 'booker@example.com', phone: '+971500000000', channel: 'phone', service: 'websites', privacyAcknowledged: true, slot: slots[0] }) });
    assert.equal(bk.status, 201); const bj = await bk.json();
    const bc = (await s.call('GET', p + '/contacts?q=booker')).body.contacts[0]; assert.ok(bc, 'booking created a contact'); const full = (await s.call('GET', `${p}/contacts/${bc.id}`)).body.contact;
    assert.ok(full.interactions.some(i => i.kind === 'meeting' && /Call booked/.test(i.subject))); assert.ok(full.tasks.some(t => /Prepare for the call/.test(t.title) && !t.done_at));
    await fetch(`${s.base}/api/admin/bookings/${bj.id}`, { method: 'POST', headers: AUTH, body: JSON.stringify({ status: 'cancelled' }) });
    const full2 = (await s.call('GET', `${p}/contacts/${bc.id}`)).body.contact; assert.ok(full2.interactions.some(i => /cancelled/.test(i.subject))); assert.ok(full2.tasks.every(t => t.done_at || !/Prepare/.test(t.title)), 'preparation task closes on cancel');
    // erase removes the person from the workspace too
    const er = await (await fetch(`${s.base}/api/admin/erase`, { method: 'POST', headers: AUTH, body: JSON.stringify({ email: 'syn1@example.com' }) })).json();
    assert.equal(er.workspace_records_deleted, 1); assert.equal((await s.call('GET', p + '/contacts?q=syn1')).body.contacts.length, 0);
    assert.ok(!s.ws(H.id, 'SELECT * FROM interactions').some(i => String(i.body).includes('syn1@')), 'no trace of the erased email');
    // newsletter and health stay safe by default
    const nl = await s.call('POST', p + '/newsletter/broadcast', { subject: 'Test subject', body: 'A test body for the dry run only.' }); assert.equal(nl.body.dryRun, true);
    assert.equal((await s.call('POST', p + '/newsletter/broadcast', { subject: 'Test subject', body: 'A test body for the dry run only.', dryRun: false, confirm: 'SEND' })).status, 403, 'sending needs server approval');
    const hl = (await s.call('GET', p + '/health')).body; assert.equal(hl.sync.unsynced_leads, 0); assert.equal(hl.broadcast_approved, false);
    assert.equal((await s.call('GET', `/api/owner/clients/${(await mk(s, 'Plain Client')).id}/health`)).status, 404, 'home-only routes are not available to clients');
  } finally { s.stop(); }
});

test('review fixes: convert stops the reply clock, re-win rebuilds onboarding, redirects and live edits are guarded, erase leaves nothing', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Review Alpha'), p = `/api/owner/clients/${A.id}`;
    // convert stops the clock and closes the reply task
    const c1 = (await s.call('POST', p + '/contacts', { name: 'Clock Lead', email: 'clock@example.com', sla_due_at: Date.now() - 3600e3 })).body;
    await s.call('POST', `${p}/contacts/${c1.id}/convert`, { title: 'Clock deal' });
    await s.call('POST', p + '/rules/run', {});
    const cl = (await s.call('GET', `${p}/contacts/${c1.id}`)).body.contact;
    assert.ok(cl.first_response_at, 'converting counts as the first response');
    assert.ok(!cl.tasks.some(t => /^Reply to/.test(t.title) && !t.done_at), 'reply task closed');
    // won, reopened, won again: onboarding exists once more
    const d = (await s.call('GET', `${p}/deals`)).body.deals[0];
    await s.call('PATCH', `${p}/deals/${d.id}`, { stage: 'won' });
    await s.call('PATCH', `${p}/deals/${d.id}`, { stage: 'negotiation' });
    await s.call('PATCH', `${p}/deals/${d.id}`, { stage: 'won' });
    const open = (await s.call('GET', `${p}/tasks?open=1`)).body.tasks.filter(t => /^Onboarding/.test(t.title));
    assert.equal(open.length, 5, 'five open onboarding tasks after a re-win');
    // sort values from the prototype do not crash
    assert.equal((await s.call('GET', `${p}/contacts?sort=constructor`)).status, 200);
    assert.equal((await s.call('GET', `${p}/deals?sort=__proto__`)).status, 200);
    // redirects cannot shadow real pages and loops are refused
    const H = await home(s), hp = `/api/owner/clients/${H.id}`;
    assert.equal((await s.call('POST', hp + '/redirects', { from_path: '/book', to_path: 'https://example.org/x' })).status, 400);
    assert.equal((await s.call('POST', hp + '/redirects', { from_path: '/insights', to_path: '/x/' })).status, 400);
    for (let i = 1; i <= 7; i++) { const r = await s.call('POST', hp + '/redirects', { from_path: '/l' + i, to_path: '/l' + (i % 7 + 1) }); if (i < 7) assert.ok(r.status < 300); else assert.equal(r.status, 400, 'seven-step loop refused'); }
    assert.equal((await s.call('DELETE', hp + '/redirects/%E0%A4%A')).status, 400);
    // static page names cannot be taken by a CMS page
    const pg = (await s.call('POST', hp + '/posts', { title: 'About', kind: 'page' })).body;
    assert.notEqual(pg.slug, 'about');
    // live items keep passing the checks
    const post = (await s.call('POST', hp + '/posts', { title: 'Live check', body: 'A body that is long enough to publish. '.repeat(3) })).body;
    assert.equal((await s.call('PATCH', `${hp}/posts/${post.id}`, { status: 'published' })).status, 200);
    assert.equal((await s.call('PATCH', `${hp}/posts/${post.id}`, { body: '' })).status, 400, 'a live item cannot be blanked');
    // $ patterns in titles do not corrupt pages
    const t2 = (await s.call('POST', hp + '/posts', { title: '$& $` ZZBODYZZ', body: 'Another body that is long enough to publish. '.repeat(3) })).body;
    await s.call('PATCH', `${hp}/posts/${t2.id}`, { status: 'published' });
    const idx = await (await fetch(s.base + '/insights/')).text();
    assert.ok(!/<!doctype html[\s\S]*<!doctype html/i.test(idx), 'index page not corrupted');
    // repeat enquiry: both intake rows follow the CRM status, erase removes everything about the person
    for (const m of ['first message here for review', 'second message here for review']) await lead(s, 'Repeat', { email: 'repeat@example.com', message: m });
    const hc = (await s.call('GET', `${hp}/contacts?q=repeat%40example.com`)).body.contacts[0];
    await s.call('PATCH', `${hp}/contacts/${hc.id}`, { stage: 'contacted' });
    assert.deepEqual([...new Set(s.main("SELECT status FROM leads WHERE email='repeat@example.com'").map(r => r.status))], ['contacted'], 'all intake rows follow');
    const er = await fetch(s.base + '/api/admin/erase', { method: 'POST', headers: AUTH, body: JSON.stringify({ email: 'repeat@example.com' }) });
    assert.equal(er.status, 200);
    const exp = JSON.stringify((await s.call('GET', `${hp}/export`)).body);
    assert.ok(!/repeat@example\.com/i.test(exp) && !/Synthetic Person Repeat/.test(exp), 'no trace left in the workspace export');
  } finally { s.stop(); }
});

test('owner removal preserves linked work and paging covers the whole queue', async () => {
  const s = await start();
  try {
    const c = await mk(s, 'Paging');
    const p = '/api/owner/clients/' + c.id;
    const contact = (await s.call('POST', p + '/contacts', { name: 'Example' })).body.id;
    const deal = (await s.call('POST', p + '/contacts/' + contact + '/convert', {})).body.id;
    const task = (await s.call('POST', p + '/tasks', { title: 'Follow up', contact_id: contact, deal_id: deal })).body.id;
    const done = (await s.call('PATCH', p + '/tasks/' + task, { done: true })).body.task.done_at;
    assert.ok(done);
    assert.equal((await s.call('PATCH', p + '/tasks/' + task, { done: true })).body.task.done_at, done);
    assert.equal((await s.call('PATCH', p + '/tasks/' + task, { done: false, title: '' })).status, 400);
    assert.ok((await s.call('DELETE', p + '/contacts/' + contact)).body.tasks_detached >= 1);
    const kept = (await s.call('GET', p + '/tasks')).body.tasks.find(row => row.id === task);
    assert.deepEqual([kept.contact_id, kept.deal_id, kept.done_at], [null, null, done]);
    for (let i = 0; i < 51; i++) {
      s.ws(c.id, 'INSERT INTO tasks(id,title,created_at,due_at) VALUES (?,?,1,1)', i.toString(16).padStart(32, '0'), 'Follow-up ' + i);
    }
    const first = (await s.call('GET', p + '/tasks?limit=50&open=1')).body;
    const next = (await s.call('GET', p + '/tasks?limit=50&offset=50&open=1')).body;
    assert.ok(first.total >= 51);
    assert.equal(new Set([...first.tasks, ...next.tasks].map(x => x.id)).size, first.total);
    const a = (await s.call('GET', p + '/attention')).body;
    assert.equal(a.overdue_tasks.length, 20);
    assert.equal(a.totals.overdue_tasks, 51);
    assert.equal((await s.call('GET', p)).body.summary.overdue_tasks, 51);
  } finally { s.stop(); }
});
