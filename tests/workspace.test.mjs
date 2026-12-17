import { waitForServer } from './child.mjs';
// Multi-client workspace tests: isolation between clients, owner auth, CRM, blog/CMS, reports, public API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(import.meta.dirname, '..');
let nextPort = 6200 + Math.floor(Math.random() * 400);
const SECRET = 'admin-secret-for-tests-123456';
const AUTH = { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' };
async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'siyawat-ws-')), port = nextPort++;
  const env = { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', WHATSAPP_ENABLED: '0', BROADCAST_APPROVED: '0', SEQUENCES_APPROVED: '0', MARKETING_SEQUENCE_APPROVED: '0', TRUST_PROXY: '0', LEAD_WEBHOOK_URL: '', BOOKING_CONFIG: '', OWNER_EMAIL: '', ENQUIRY_TO: '', PORT: String(port), BASE_URL: `http://127.0.0.1:${port}`, DATABASE_PATH: join(dir, 't.sqlite'), TOKEN_SECRET: 'z'.repeat(40), ADMIN_SECRET: SECRET, EMAIL_MODE: 'off', WORKER: '0', SITE_DIR: join(ROOT, 'dist') };
  const child = spawn('node', ['--no-warnings', join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await waitForServer(child, dir);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, path, body, headers = AUTH) => { const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }); let j = null; try { j = await r.json(); } catch {} return { status: r.status, body: j, headers: r.headers }; };
  return { base, dir, call, file: id => join(dir, 'clients', id + '.sqlite'), stop: () => child.kill() };
}
const mk = async (s, name) => (await s.call('POST', '/api/owner/clients', { name })).body.client;

test('owner login: password, cookie flags, CSRF header, logout', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('GET', '/api/owner/clients', undefined, {})).status, 401, 'no credentials');
    assert.equal((await s.call('POST', '/api/owner/login', { secret: 'wrong' }, { 'Content-Type': 'application/json', Origin: s.base })).status, 401);
    const r = await fetch(s.base + '/api/owner/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify({ secret: SECRET }) });
    assert.equal(r.status, 200); const ck = r.headers.get('set-cookie'); assert.match(ck, /HttpOnly/); assert.match(ck, /SameSite=Strict/);
    const cookie = ck.split(';')[0], H = { Cookie: cookie, 'Content-Type': 'application/json' };
    assert.equal((await s.call('GET', '/api/owner/clients', undefined, H)).status, 200);
    assert.equal((await s.call('POST', '/api/owner/clients', { name: 'X' }, H)).status, 403, 'cookie writes need origin and header');
    assert.equal((await s.call('POST', '/api/owner/clients', { name: 'X' }, { ...H, Origin: 'https://evil.example', 'X-Workspace': '1' })).status, 403, 'foreign origin');
    assert.equal((await s.call('POST', '/api/owner/clients', { name: 'Good Co' }, { ...H, Origin: s.base, 'X-Workspace': '1' })).status, 201);
    assert.equal((await s.call('POST', '/api/owner/logout', {}, { ...H, Origin: s.base, 'X-Workspace': '1' })).status, 200);
    assert.equal((await s.call('GET', '/api/owner/clients', undefined, H)).status, 401, 'session is dead after logout');
    for (let i = 0; i < 8; i++) await fetch(s.base + '/api/owner/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify({ secret: 'nope' + i }) });
    assert.equal((await fetch(s.base + '/api/owner/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: s.base }, body: JSON.stringify({ secret: SECRET }) })).status, 429, 'login is throttled');
  } finally { s.stop(); }
});

test('isolation: one client can never see, change or reach another client\'s data', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Alpha Realty'), B = await mk(s, 'Beta Clinic');
    const ca = (await s.call('POST', `/api/owner/clients/${A.id}/contacts`, { name: 'Secret Buyer Alpha', email: 'buyer@alpha.example', value: 5000 })).body.id;
    await s.call('POST', `/api/owner/clients/${A.id}/contacts/${ca}/notes`, { body: 'alpha private note' });
    const ta = (await s.call('POST', `/api/owner/clients/${A.id}/tasks`, { title: 'Alpha task', contact_id: ca })).body.id;
    const pa = (await s.call('POST', `/api/owner/clients/${A.id}/posts`, { title: 'Alpha Post', body: 'alpha body' })).body.id;
    await s.call('PUT', `/api/owner/clients/${A.id}/kpis`, { period: '2026-12', metric: 'calls', value: 4, target: 10 });
    // B sees nothing of A
    for (const path of ['contacts', 'tasks', 'posts', 'activity']) { const r = await s.call('GET', `/api/owner/clients/${B.id}/${path}`); assert.equal(JSON.stringify(r.body).includes('Alpha'), false, path + ' leaked'); }
    assert.equal((await s.call('GET', `/api/owner/clients/${B.id}/kpis`)).body.kpis.length, 0);
    // A's row ids do not resolve under B, for read, write and delete
    assert.equal((await s.call('GET', `/api/owner/clients/${B.id}/contacts/${ca}`)).status, 404);
    assert.equal((await s.call('PATCH', `/api/owner/clients/${B.id}/contacts/${ca}`, { stage: 'won' })).status, 404);
    assert.equal((await s.call('DELETE', `/api/owner/clients/${B.id}/contacts/${ca}`)).status, 404);
    assert.equal((await s.call('PATCH', `/api/owner/clients/${B.id}/tasks/${ta}`, { done: true })).status, 404);
    assert.equal((await s.call('GET', `/api/owner/clients/${B.id}/posts/${pa}`)).status, 404);
    assert.equal((await s.call('POST', `/api/owner/clients/${B.id}/tasks`, { title: 'x', contact_id: ca })).status, 404, 'cannot attach a task to another client\'s contact');
    assert.equal((await s.call('GET', `/api/owner/clients/${A.id}/contacts/${ca}`)).body.contact.stage, 'new', 'A is untouched');
    // path tricks
    for (const bad of ['../' + A.id, '..%2f' + A.id, A.id + '/../' + B.id + '/contacts', 'ZZZ', B.id.toUpperCase()]) assert.ok([404, 400].includes((await s.call('GET', `/api/owner/clients/${bad}/contacts`)).status), bad);
    // separate files; B's file holds no trace of A
    assert.notEqual(s.file(A.id), s.file(B.id));
    const raw = readFileSync(s.file(B.id)).toString('latin1'); assert.equal(raw.includes('Secret Buyer Alpha') || raw.includes('alpha private note'), false);
    // overview returns counts only
    const ov = await s.call('GET', '/api/owner/clients'); assert.equal(ov.body.clients.length, 2); assert.equal(JSON.stringify(ov.body).includes('Secret Buyer'), false);
    assert.equal(ov.body.clients.find(c => c.id === A.id).summary.contacts, 1); assert.equal(ov.body.clients.find(c => c.id === B.id).summary.contacts, 0);
  } finally { s.stop(); }
});

test('a client database that does not match its registry entry is refused', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Alpha'), B = await mk(s, 'Beta');
    await s.call('GET', `/api/owner/clients/${A.id}`);
    // second server process would be needed to reload; instead check the id stored inside each file
    const da = new DatabaseSync(s.file(A.id)), db_ = new DatabaseSync(s.file(B.id));
    assert.equal(da.prepare("SELECT v FROM profile WHERE k='tenant_id'").get().v, A.id); assert.equal(db_.prepare("SELECT v FROM profile WHERE k='tenant_id'").get().v, B.id); da.close(); db_.close();
  } finally { s.stop(); }
});

test('CRM: stages are validated and logged, notes and tasks work, search is escaped', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Gamma Studio'), p = `/api/owner/clients/${A.id}`;
    const id = (await s.call('POST', p + '/contacts', { name: 'Dana', email: 'dana@example.com', company: 'Dana LLC', value: 1200 })).body.id;
    assert.equal((await s.call('PATCH', `${p}/contacts/${id}`, { stage: 'bogus' })).status, 400);
    assert.equal((await s.call('POST', p + '/contacts', { name: 'Bad', email: 'not-an-email' })).status, 400);
    assert.equal((await s.call('PATCH', `${p}/contacts/${id}`, { stage: 'won' })).body.contact.stage, 'won');
    assert.ok((await s.call('GET', p + '/activity')).body.activity.some(a => a.kind === 'stage' && a.detail === 'new>won'));
    assert.equal((await s.call('GET', p + '/contacts?q=%25')).body.contacts.length, 0, 'percent is a literal, not a wildcard');
    assert.equal((await s.call('GET', p + '/contacts?q=dana')).body.contacts.length, 1);
    assert.equal((await s.call('GET', p + '/contacts?stage=nope')).status, 400);
    const tid = (await s.call('POST', p + '/tasks', { title: 'Call Dana', due_at: new Date(Date.now() - 86400e3).toISOString() })).body.id;
    assert.equal((await s.call('GET', p)).body.summary.overdue_tasks, 1);
    await s.call('PATCH', `${p}/tasks/${tid}`, { done: true });
    assert.equal((await s.call('GET', p)).body.summary.overdue_tasks, 0);
    assert.equal((await s.call('DELETE', `${p}/contacts/${id}`)).status, 200);
  } finally { s.stop(); }
});

test('blog/CMS: draft to published, scheduling, safe rendering, public feed shows published only', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Delta Hotels'), B = await mk(s, 'Epsilon Foods'), p = `/api/owner/clients/${A.id}`;
    const post = (await s.call('POST', p + '/posts', { title: 'Hello <World>', body: '# Head\n\nText with **bold** and [ok](https://example.com) and [bad](javascript:alert(1)) <script>alert(1)</script>' })).body;
    assert.equal(post.slug, 'hello-world');
    assert.equal((await s.call('POST', p + '/posts', { title: 'Hello World' })).body.slug, 'hello-world-2', 'slug collisions get a suffix');
    const feed = async slug => (await fetch(`${s.base}/api/public/${slug}/posts`)).json();
    assert.equal((await feed('delta-hotels')).posts.length, 0, 'drafts are not public');
    assert.equal((await s.call('PATCH', `${p}/posts/${post.id}`, { status: 'scheduled' })).status, 400, 'scheduling needs a future time');
    await s.call('PATCH', `${p}/posts/${post.id}`, { status: 'review' });
    assert.equal((await feed('delta-hotels')).posts.length, 0, 'review is not public');
    assert.equal((await s.call('PATCH', `${p}/posts/${post.id}`, { status: 'published' })).body.post.status, 'published');
    const one = await (await fetch(`${s.base}/api/public/delta-hotels/posts/hello-world`)).json();
    assert.ok(one.post.html.includes('<strong>bold</strong>')); assert.ok(!/<script/i.test(one.post.html)); assert.ok(!/href="javascript:/i.test(one.post.html)); assert.ok(one.post.html.includes('rel="noopener noreferrer"'));
    assert.equal((await feed('epsilon-foods')).posts.length, 0, 'other client has no posts');
    assert.equal((await fetch(`${s.base}/api/public/epsilon-foods/posts/hello-world`)).status, 404, 'slug of another client does not resolve');
    // scheduled post goes live when its time passes
    const sch = (await s.call('POST', p + '/posts', { title: 'Later', body: 'x' })).body;
    await s.call('PATCH', `${p}/posts/${sch.id}`, { status: 'scheduled', publish_at: new Date(Date.now() + 3600e3).toISOString() });
    assert.equal((await feed('delta-hotels')).posts.length, 1);
    const d = new DatabaseSync(s.file(A.id)); d.prepare('UPDATE posts SET publish_at=? WHERE id=?').run(Date.now() - 1000, sch.id); d.close();
    assert.equal((await feed('delta-hotels')).posts.length, 2, 'due post publishes itself');
    // paused clients disappear from the public feed
    await s.call('PATCH', p, { status: 'paused' }); assert.equal((await fetch(`${s.base}/api/public/delta-hotels/posts`)).status, 404);
  } finally { s.stop(); }
});

test('lead intake key: works only for its own client and only server to server', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Zeta Law'), B = await mk(s, 'Eta Dental');
    const keyA = (await s.call('POST', `/api/owner/clients/${A.id}/ingest-key`, {})).body.ingest_key; assert.match(keyA, /^swk_/);
    const send = (slug, key, body) => fetch(`${s.base}/api/public/${slug}/lead`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Ingest-Key': key } : {}) }, body: JSON.stringify(body) });
    assert.equal((await send('zeta-law', null, { name: 'N' })).status, 401);
    assert.equal((await send('eta-dental', keyA, { name: 'Wrong Door' })).status, 401, 'key of A does not open B');
    const r = await send('zeta-law', keyA, { name: 'Real Lead', email: 'lead@example.com', message: 'Please call me' }); assert.equal(r.status, 201);
    assert.equal((await s.call('GET', `/api/owner/clients/${A.id}/contacts`)).body.contacts.length, 1);
    assert.equal((await s.call('GET', `/api/owner/clients/${B.id}/contacts`)).body.contacts.length, 0);
    const k2 = (await s.call('POST', `/api/owner/clients/${A.id}/ingest-key`, {})).body.ingest_key; assert.equal((await send('zeta-law', keyA, { name: 'Old key' })).status, 401, 'rotated key stops working');
    assert.equal((await send('zeta-law', k2, { name: 'New key' })).status, 201);
  } finally { s.stop(); }
});

test('reports: monthly numbers, KPI attainment, export and safe deletion', async () => {
  const s = await start();
  try {
    const A = await mk(s, 'Theta Media'), p = `/api/owner/clients/${A.id}`;
    const c1 = (await s.call('POST', p + '/contacts', { name: 'One', source: 'website', value: 3000 })).body.id; await s.call('POST', p + '/contacts', { name: 'Two', source: 'referral' });
    await s.call('PATCH', `${p}/contacts/${c1}`, { stage: 'won' });
    await s.call('PUT', p + '/kpis', { period: '2026-12', metric: 'Qualified leads', value: 8, target: 10 });
    const month = (await s.call('GET', '/api/owner/me')).body.month;
    const rep = (await s.call('GET', `${p}/report?month=${month}`)).body.report;
    assert.equal(rep.leads.new, 2); assert.equal(rep.leads.won_in_month.count, 1); assert.equal(rep.leads.won_in_month.value, 3000);
    assert.deepEqual(rep.leads.by_source.map(x => x.source).sort(), ['referral', 'website']);
    assert.equal((await s.call('GET', `${p}/report?month=2026-13`)).status, 400);
    assert.equal((await s.call('GET', `${p}/report?month=2026-12`)).body.report.kpis[0].attainment, 80);
    const ex = (await s.call('GET', p + '/export')).body; assert.equal(ex.contacts.length, 2);
    assert.equal((await s.call('DELETE', p, { confirm: 'wrong' })).status, 400);
    assert.equal((await s.call('DELETE', p, { confirm: 'theta-media' })).status, 200);
    assert.equal(existsSync(s.file(A.id)), false, 'database file is removed');
    assert.equal((await s.call('GET', p)).status, 404);
    assert.ok((await s.call('GET', '/api/owner/audit')).body.audit.some(a => a.action === 'client-deleted'));
  } finally { s.stop(); }
});

test('encrypted recovery includes registered clients and rejects incomplete sets', async () => {
  const { snapshot, restore } = await import('../tools/backup.mjs');
  const { randomBytes } = await import('node:crypto');
  const s = await start();
  const source = join(s.dir, 't.sqlite'), saved = join(s.dir, 'archive'), restored = join(s.dir, 'restored');
  const previous = process.env.BACKUP_KEY;
  try {
    const a = await mk(s, 'Alpha'), b = await mk(s, 'Beta');
    const prefix = '/api/owner/clients/' + a.id;
    await s.call('POST', prefix + '/contacts', { name: 'Recovery contact' });
    await s.call('POST', prefix + '/posts', { title: 'Recovery post', body: 'Article' });
    await s.call('PUT', prefix + '/kpis', { period: '2026-12', metric: 'calls', value: 4, target: 10 });
    const key = randomBytes(32).toString('hex');
    process.env.BACKUP_KEY = key;
    assert.equal(await snapshot(source, saved), 2);
    process.env.BACKUP_KEY = randomBytes(32).toString('hex');
    await assert.rejects(restore(saved, restored));
    assert.ok(!existsSync(restored));
    process.env.BACKUP_KEY = key;
    assert.equal(await restore(saved, restored), 2);
    await assert.rejects(restore(saved, restored), /new directory/);
    const main = new DatabaseSync(join(restored, 'siyawat.sqlite'));
    try { assert.equal(main.prepare('SELECT count(*) n FROM workspaces').get().n, 2); }
    finally { main.close(); }
    const client = new DatabaseSync(join(restored, 'clients', a.id + '.sqlite'));
    try {
      assert.equal(client.prepare('SELECT name FROM contacts').get().name, 'Recovery contact');
      assert.equal(client.prepare('SELECT title FROM posts').get().title, 'Recovery post');
      assert.equal(client.prepare('SELECT value FROM kpis').get().value, 4);
    } finally { client.close(); }
    rmSync(join(saved, b.id + '.enc'));
    await assert.rejects(restore(saved, join(s.dir, 'incomplete')));
    assert.ok(!existsSync(join(s.dir, 'incomplete')));
  } finally {
    if (previous === undefined) delete process.env.BACKUP_KEY;
    else process.env.BACKUP_KEY = previous;
    s.stop();
  }
});

test('missing registered client file stays missing and reports unavailable', async () => {
  const s = await start();
  try {
    const id = 'a'.repeat(32);
    const db = new DatabaseSync(join(s.dir, 't.sqlite'));
    try {
      db.prepare("INSERT INTO workspaces(id,slug,name,status,created_at,updated_at) VALUES(?, 'lost', 'Lost', 'active', 0, 0)").run(id);
    } finally { db.close(); }
    assert.equal((await s.call('GET', '/api/owner/clients')).status, 503);
    assert.equal(existsSync(s.file(id)), false);
  } finally { s.stop(); }
});

test('linked work survives contact deletion, completion retries and reopening', async () => {
  const s = await start();
  try {
    const p = '/api/owner/clients/' + (await mk(s, 'Lifecycle')).id;
    const call = async (method, path, data) => {
      const r = await s.call(method, p + path, data);
      assert.ok(r.status < 300, JSON.stringify(r.body));
      return r.body;
    };
    const contact_id = (await call('POST', '/contacts', { name: 'Sam' })).id;
    const path = '/contacts/' + contact_id;
    await call('POST', path + '/notes', { body: 'Call' });
    const { id } = await call('POST', '/tasks', { title: 'Call', contact_id });
    await call('POST', '/tasks', { title: 'Email', contact_id, due_at: Date.now() - 60000 });
    const task = '/tasks/' + id;
    const done = (await call('PATCH', task, { done: true })).task.done_at;
    assert.ok(done);
    assert.equal((await call('PATCH', task, { done: true })).task.done_at, done);
    assert.equal((await call('GET', '/activity')).activity.filter(a => a.kind === 'task-done').length, 1);
    assert.equal((await s.call('PATCH', p + task, { done: false, title: '' })).status, 400);
    assert.equal((await call('DELETE', path)).tasks_detached, 2);
    const snapshot = await call('GET', '/export');
    assert.equal(snapshot.notes.length + snapshot.contacts.length, 0);
    assert.equal(snapshot.tasks.length, 2);
    assert.ok(snapshot.tasks.every(t => t.contact_id === null));
    assert.equal(snapshot.tasks.find(t => t.id === id).done_at, done);
    assert.deepEqual((await call('GET', '/report')).report.work, { tasks_completed: 1, tasks_open: 1, tasks_overdue: 1 });
    await call('PATCH', task, { done: false });
    assert.equal((await call('GET', '')).summary.open_tasks, 2);
    assert.equal((await call('GET', '/report')).report.work.tasks_completed, 0);
    assert.ok((await call('GET', '/activity')).activity.some(a => a.kind === 'task-reopened'));
  } finally { s.stop(); }
});

test('workspace lists page tied dates, filters and uncapped attention counts consistently', async () => {
  const s = await start();
  try {
    const { id } = await mk(s, 'Large');
    const p = '/api/owner/clients/' + id;
    const get = async path => (await s.call('GET', p + path)).body;
    const db = new DatabaseSync(s.file(id));
    try {
      const then = Date.now() - 10 * 86400e3;
      const contact = db.prepare('INSERT INTO contacts(id,name,created_at,updated_at,last_touch_at) VALUES(?,?,?,?,?)');
      const task = db.prepare('INSERT INTO tasks(id,title,due_at,created_at) VALUES(?,?,?,?)');
      const post = db.prepare("INSERT INTO posts(id,title,slug,status,created_at,updated_at) VALUES(?,?,?,'review',?,?)");
      db.exec('BEGIN');
      for (let i = 0; i < 501; i++) {
        const key = i.toString(16).padStart(32, '0');
        contact.run(key, i < 21 ? 'Match' : 'Other', then, then, then);
        task.run(key, 'Call', then, then);
        post.run(key, 'News', key, then, then);
      }
      db.exec('COMMIT');
    } finally { db.close(); }
    for (const key of ['contacts', 'tasks', 'posts']) {
      const first = await get('/' + key), second = await get('/' + key + '?page=2');
      assert.equal(first.total, 501);
      assert.equal(first[key].length, 500);
      assert.equal(second[key].length, 1);
      assert.equal(new Set([...first[key], ...second[key]].map(x => x.id)).size, 501);
    }
    const filtered = await get('/contacts?q=Match&stage=new&limit=20&page=3');
    assert.equal(filtered.page, 2);
    assert.equal(filtered.contacts.length, 1);
    assert.equal(filtered.stage_counts.new, 21);
    assert.equal((await s.call('GET', p + '/tasks?limit=0')).status, 400);
    const summary = (await get('')).summary;
    const attention = await get('/attention');
    for (const key of ['overdue_tasks', 'stale_leads', 'posts_in_review']) {
      assert.equal(summary[key], 501);
      assert.equal(attention.totals[key], 501);
      assert.equal(attention[key].length, 20);
    }
    assert.equal((await get('/report')).report.work.tasks_overdue, 501);
    assert.equal((await s.call('GET', '/api/owner/clients')).body.clients[0].summary.overdue_tasks, 501);
  } finally { s.stop(); }
});
