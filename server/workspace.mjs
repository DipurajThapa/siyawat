// Client workspaces: one SQLite file per client (CRM, blog/CMS, tasks, KPIs, reports), run by the owner from /admin/.
// Isolation rules: (1) every client's data lives in its own file, so no query can cross clients;
// (2) a client database is only opened through open(cid), which checks the id format, the registry row and the id stored inside the file;
// (3) only the overview reads several clients, and it returns counts, never rows.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CONFIG, env, db, now, rid, sha, hmac, norm, validEmail, clean, safeEq, SECURITY_HEADERS, json, httpErr, rateLimit, globalLimit, sameOrigin } from './core.mjs';

export const CLIENT_DIR = join(dirname(CONFIG.dbFile), 'clients');
export const STAGES = ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'];
export const POST_STATUSES = ['draft', 'review', 'scheduled', 'published', 'archived'];
export const CLIENT_STATUSES = ['onboarding', 'active', 'paused', 'offboarded'];
const DUBAI_MS = 4 * 3600e3, DAY = 86400e3;
const HEX32 = /^[a-f0-9]{32}$/, SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

db.exec(`CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,name TEXT NOT NULL,status TEXT NOT NULL,ingest_hash TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS owner_sessions(hash TEXT PRIMARY KEY,expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS owner_audit(id TEXT PRIMARY KEY,at INTEGER NOT NULL,action TEXT NOT NULL,client_id TEXT,detail TEXT);`);

const TENANT_SQL = `
CREATE TABLE profile(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE contacts(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT,phone TEXT,company TEXT,source TEXT NOT NULL DEFAULT 'manual',stage TEXT NOT NULL DEFAULT 'new',value INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_touch_at INTEGER NOT NULL);
CREATE INDEX contacts_stage ON contacts(stage);
CREATE TABLE notes(id TEXT PRIMARY KEY,contact_id TEXT NOT NULL,body TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE tasks(id TEXT PRIMARY KEY,contact_id TEXT,title TEXT NOT NULL,due_at INTEGER,done_at INTEGER,created_at INTEGER NOT NULL);
CREATE TABLE activity(id TEXT PRIMARY KEY,kind TEXT NOT NULL,ref TEXT,detail TEXT,created_at INTEGER NOT NULL);
CREATE INDEX activity_time ON activity(created_at);
CREATE TABLE posts(id TEXT PRIMARY KEY,title TEXT NOT NULL,slug TEXT UNIQUE NOT NULL,excerpt TEXT,body TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'draft',publish_at INTEGER,published_at INTEGER,seo_title TEXT,seo_desc TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE kpis(id TEXT PRIMARY KEY,period TEXT NOT NULL,metric TEXT NOT NULL,value REAL NOT NULL,target REAL,updated_at INTEGER NOT NULL,UNIQUE(period,metric));`;

const handles = new Map();
const rowOf = cid => HEX32.test(cid || '') ? db.prepare('SELECT * FROM workspaces WHERE id=?').get(cid) : null;
/** The only way to reach a client's data. */
export function open(cid, creating = false) {
  const reg = rowOf(cid); if (!reg) throw httpErr(404, 'Client not found.');
  let h = handles.get(cid);
  if (!h) {
    mkdirSync(CLIENT_DIR, { recursive: true });
    const file = join(CLIENT_DIR, cid + '.sqlite');
    if (!creating && !existsSync(file)) throw httpErr(503, 'Client data unavailable. Check the storage volume and backup.');
    h = new DatabaseSync(file);
    try {
      h.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=400; PRAGMA foreign_keys=ON');
      if (creating) {
        h.exec('BEGIN');
        h.exec(TENANT_SQL);
        h.prepare("INSERT INTO profile(k,v) VALUES('tenant_id',?)").run(cid);
        h.exec('PRAGMA user_version=1; COMMIT');
      }
      if (h.prepare("SELECT v FROM profile WHERE k='tenant_id'").get()?.v !== cid) {
        throw httpErr(500, 'Client database does not match its registry entry.');
      }
    } catch (error) { h.close(); throw error; }
    handles.set(cid, h);
  }
  return h;
}
const log = (h, kind, ref, detail = '') => h.prepare('INSERT INTO activity(id,kind,ref,detail,created_at) VALUES(?,?,?,?,?)').run(rid(), kind, ref || null, String(detail).slice(0, 300), now());
const audit = (action, cid, detail = '') => db.prepare('INSERT INTO owner_audit(id,at,action,client_id,detail) VALUES(?,?,?,?,?)').run(rid(), now(), action, cid || null, String(detail).slice(0, 300));

// ---------- helpers ----------
async function body(req, max = 120000) {
  const ct = String(req.headers['content-type'] || ''); if (!ct.includes('application/json')) throw httpErr(415, 'Send JSON.');
  const chunks = []; let n = 0; for await (const c of req) { n += c.length; if (n > max) throw httpErr(413, 'Request too large.'); chunks.push(c); }
  try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; return v; } catch { throw httpErr(400, 'Invalid JSON body.'); }
}
const optStr = (v, max, multi) => v == null ? null : (clean(v, max, multi) || null);
const intIn = (v, lo, hi, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
const dateIn = v => { if (v == null || v === '') return null; const t = typeof v === 'number' ? v : Date.parse(v); if (!Number.isFinite(t) || Math.abs(t - now()) > 3650 * DAY) throw httpErr(400, 'Invalid date.'); return t; };
const slugify = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\x00-\x7f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'post';
const monthRange = m => { const [y, mo] = m.split('-').map(Number); return [Date.UTC(y, mo - 1, 1) - DUBAI_MS, Date.UTC(y, mo, 1) - DUBAI_MS]; };
const thisMonth = () => new Date(now() + DUBAI_MS).toISOString().slice(0, 7);

/** Small, safe markdown subset: headings, lists, bold, italic, http(s) links. Escapes everything first. */
export function renderMd(src) {
  const e = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const inline = s => e(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
  const out = []; let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of String(src).replace(/\r/g, '').split('\n')) {
    let m;
    if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { close(); out.push(`<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`); }
    else if ((m = line.match(/^[-*]\s+(.*)$/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\d+\.\s+(.*)$/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push(`<li>${inline(m[1])}</li>`); }
    else if (!line.trim()) close();
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close(); return out.join('\n');
}

// ---------- owner auth ----------
const SESSION_MS = 12 * 3600e3;
const cookieOf = req => (String(req.headers.cookie || '').match(/(?:^|;\s*)sw_owner=([A-Za-z0-9_-]{20,80})/) || [])[1];
function authed(req) {
  const bearer = env.ADMIN_SECRET && safeEq(req.headers.authorization || '', `Bearer ${env.ADMIN_SECRET}`);
  if (bearer) return 'bearer';
  const c = cookieOf(req); if (!c) return null;
  const s = db.prepare('SELECT expires_at FROM owner_sessions WHERE hash=?').get(sha(c));
  return s && s.expires_at > now() ? 'cookie' : null;
}
function login(req, res, b) {
  if (!env.ADMIN_SECRET) throw httpErr(503, 'Owner login is not configured.');
  if (!rateLimit(req, 'owner-login', 6, 10 * 60e3) || !globalLimit('owner-login', 40, 10 * 60e3)) throw httpErr(429, 'Too many attempts. Wait ten minutes and try again.');
  if (typeof b.secret !== 'string' || !safeEq(b.secret, env.ADMIN_SECRET)) { audit('login-failed', null); throw httpErr(401, 'That password is not right.'); }
  const tok = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM owner_sessions WHERE expires_at<?').run(now());
  db.prepare('INSERT INTO owner_sessions(hash,expires_at) VALUES(?,?)').run(sha(tok), now() + SESSION_MS);
  audit('login', null);
  res.setHeader('Set-Cookie', `sw_owner=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${CONFIG.baseUrl.startsWith('https://') ? '; Secure' : ''}`);
  return json(res, 200, { ok: true });
}

// ---------- clients ----------
const clientView = r => ({ id: r.id, slug: r.slug, name: r.name, status: r.status, created_at: r.created_at, updated_at: r.updated_at, has_ingest_key: !!r.ingest_hash });
function profileOf(h) { const o = {}; for (const r of h.prepare("SELECT k,v FROM profile WHERE k!='tenant_id'").all()) o[r.k] = r.v; return o; }
const PROFILE_KEYS = { website: 120, contact_name: 100, contact_email: 160, contact_phone: 40, industry: 100, goals: 600, plan: 200, notes: 2000, start_date: 20 };

export function publishDue(h) {
  const t = now(), due = h.prepare("SELECT id FROM posts WHERE status='scheduled' AND publish_at<=?").all(t);
  for (const p of due) { h.prepare("UPDATE posts SET status='published',published_at=publish_at,updated_at=? WHERE id=?").run(t, p.id); log(h, 'post-published', p.id, 'scheduled'); }
  return due.length;
}
// Reuse the same criteria for previews, client health and report totals.
function queues(t) {
  return {
    overdue_tasks: ['id,title,due_at', 'tasks WHERE done_at IS NULL AND due_at<?', 'due_at', [t]],
    stale_leads: ['id,name,stage,last_touch_at', "contacts WHERE stage IN ('new','contacted') AND last_touch_at<?", 'last_touch_at', [t - 7 * DAY]],
    posts_in_review: ['id,title', "posts WHERE status='review'", 'updated_at', []],
  };
}
function queueTotals(h, t) {
  return Object.fromEntries(Object.entries(queues(t)).map(([key, [, from, , args]]) =>
    [key, h.prepare('SELECT COUNT(*) n FROM ' + from).get(...args).n]));
}
export function attention(h) {
  const t = now(); publishDue(h);
  const result = { totals: queueTotals(h, t) };
  for (const [key, [fields, from, order, args]] of Object.entries(queues(t))) {
    result[key] = h.prepare(`SELECT ${fields} FROM ${from} ORDER BY ${order},id LIMIT 20`).all(...args);
  }
  result.posts_next_7_days = h.prepare("SELECT id,title,publish_at FROM posts WHERE status='scheduled' AND publish_at BETWEEN ? AND ? ORDER BY publish_at,id").all(t, t + 7 * DAY);
  return result;
}
function summary(h) {
  const n = (sql, ...a) => h.prepare(sql).get(...a).n, t = now(), [m0] = monthRange(thisMonth());
  publishDue(h);
  const a = queueTotals(h, t);
  const open_pipeline = h.prepare("SELECT COALESCE(SUM(value),0) v FROM contacts WHERE stage NOT IN ('won','lost')").get().v;
  return {
    contacts: n('SELECT COUNT(*) n FROM contacts'), new_this_month: n('SELECT COUNT(*) n FROM contacts WHERE created_at>=?', m0),
    open_tasks: n('SELECT COUNT(*) n FROM tasks WHERE done_at IS NULL'), overdue_tasks: a.overdue_tasks,
    posts_published: n("SELECT COUNT(*) n FROM posts WHERE status='published'"), posts_in_review: a.posts_in_review,
    stale_leads: a.stale_leads, open_pipeline_value: open_pipeline,
    health: a.overdue_tasks + a.stale_leads > 3 ? 'needs attention' : (a.overdue_tasks + a.stale_leads + a.posts_in_review ? 'watch' : 'on track'),
  };
}
export function report(h, month) {
  const preview = attention(h);
  const [s, e] = monthRange(month), q = (sql, ...a) => h.prepare(sql).all(...a), n = (sql, ...a) => h.prepare(sql).get(...a).n;
  const prev = (() => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.toISOString().slice(0, 7); })();
  const [ps, pe] = monthRange(prev);
  const won = q("SELECT c.id,c.name,c.value FROM contacts c WHERE c.stage='won' AND EXISTS(SELECT 1 FROM activity a WHERE a.ref=c.id AND a.kind='stage' AND a.detail LIKE '%>won' AND a.created_at>=? AND a.created_at<?)", s, e);
  const kpis = q('SELECT metric,value,target FROM kpis WHERE period=? ORDER BY metric', month).map(k => ({ ...k, attainment: k.target ? Math.round(k.value / k.target * 100) : null }));
  return {
    month, generated_at: now(), client: profileOf(h),
    leads: { new: n('SELECT COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<?', s, e), previous_month: n('SELECT COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<?', ps, pe),
      by_source: q('SELECT source,COUNT(*) n FROM contacts WHERE created_at>=? AND created_at<? GROUP BY source ORDER BY n DESC', s, e), pipeline_now: q('SELECT stage,COUNT(*) n,COALESCE(SUM(value),0) value FROM contacts GROUP BY stage'),
      won_in_month: { count: won.length, value: won.reduce((a, c) => a + c.value, 0), items: won } },
    work: { tasks_completed: n('SELECT COUNT(*) n FROM tasks WHERE done_at>=? AND done_at<?', s, e), tasks_open: n('SELECT COUNT(*) n FROM tasks WHERE done_at IS NULL'), tasks_overdue: preview.totals.overdue_tasks },
    content: { published: q("SELECT id,title,published_at FROM posts WHERE status='published' AND published_at>=? AND published_at<? ORDER BY published_at", s, e), in_pipeline: q("SELECT status,COUNT(*) n FROM posts WHERE status IN ('draft','review','scheduled') GROUP BY status") },
    kpis, attention: preview,
  };
}

// ---------- contacts, tasks, posts ----------
const contactOut = (h, c) => ({ ...c, notes: h.prepare('SELECT id,body,created_at FROM notes WHERE contact_id=? ORDER BY created_at DESC').all(c.id), tasks: h.prepare('SELECT id,title,due_at,done_at FROM tasks WHERE contact_id=? ORDER BY created_at DESC').all(c.id) });
export function addContact(h, b, source = 'manual') {
  const name = clean(b.name, 120), email = b.email ? norm(b.email) : null;
  if (!name) throw httpErr(400, 'Name is required.');
  if (email && !validEmail(email)) throw httpErr(400, 'Email is not valid.');
  const t = now(), id = rid();
  h.prepare('INSERT INTO contacts(id,name,email,phone,company,source,stage,value,created_at,updated_at,last_touch_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, name, email, optStr(b.phone, 40), optStr(b.company, 120), clean(b.source || source, 40) || source, 'new', intIn(b.value, 0, 1e9), t, t, t);
  log(h, 'contact-added', id, name); return id;
}

async function clientRoutes(req, res, url, cid, rest, via) {
  const reg = rowOf(cid); if (!reg) throw httpErr(404, 'Client not found.');
  const h = open(cid), m = req.method, seg = rest.split('/').filter(Boolean);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const ok = d => json(res, 200, d), bad = (c, msg) => { throw httpErr(c, msg); };
  const rowOr404 = (sql, id) => { if (!HEX32.test(id || '')) bad(404, 'Not found.'); return h.prepare(sql).get(id) || bad(404, 'Not found.'); };

  if (!seg.length) {
    if (m === 'GET') return ok({ client: clientView(reg), profile: profileOf(h), summary: summary(h) });
    if (m === 'PATCH') {
      const b = await body(req), t = now();
      if (b.name !== undefined) { const nm = clean(b.name, 120); if (!nm) bad(400, 'Name cannot be empty.'); db.prepare('UPDATE workspaces SET name=?,updated_at=? WHERE id=?').run(nm, t, cid); }
      if (b.status !== undefined) { if (!CLIENT_STATUSES.includes(b.status)) bad(400, 'Unknown status.'); db.prepare('UPDATE workspaces SET status=?,updated_at=? WHERE id=?').run(b.status, t, cid); log(h, 'client-status', null, b.status); }
      for (const [k, max] of Object.entries(PROFILE_KEYS)) if (b[k] !== undefined) h.prepare('INSERT INTO profile(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, clean(b[k], max, k === 'notes' || k === 'goals'));
      audit('client-updated', cid, Object.keys(b).join(',')); return ok({ client: clientView(rowOf(cid)), profile: profileOf(h) });
    }
    if (m === 'DELETE') {
      const b = await body(req); if (b.confirm !== reg.slug) bad(400, 'Type the client slug to confirm deletion.');
      db.prepare('DELETE FROM workspaces WHERE id=?').run(cid); handles.get(cid)?.close(); handles.delete(cid);
      for (const ext of ['', '-wal', '-shm']) rmSync(join(CLIENT_DIR, cid + '.sqlite' + ext), { force: true });
      audit('client-deleted', cid, reg.slug); return ok({ deleted: true });
    }
  }
  if (same(seg, ['ingest-key']) && m === 'POST') {
    const key = 'swk_' + randomBytes(24).toString('base64url'); db.prepare('UPDATE workspaces SET ingest_hash=? WHERE id=?').run(sha(key), cid); audit('ingest-key-rotated', cid);
    return ok({ ingest_key: key, note: 'Shown once. Use it only from the client website server, never in browser code.' });
  }
  if (same(seg, ['export']) && m === 'GET') {
    audit('export', cid); const all = t => h.prepare(`SELECT * FROM ${t}`).all();
    return ok({ client: clientView(reg), profile: profileOf(h), contacts: all('contacts'), notes: all('notes'), tasks: all('tasks'), posts: all('posts'), kpis: all('kpis'), activity: all('activity') });
  }
  if (same(seg, ['report']) && m === 'GET') { const mo = url.searchParams.get('month') || thisMonth(); if (!MONTH.test(mo)) bad(400, 'Month must look like 2026-12.'); return ok({ client: clientView(reg), report: report(h, mo) }); }
  if (same(seg, ['activity']) && m === 'GET') return ok({ activity: h.prepare('SELECT kind,ref,detail,created_at FROM activity ORDER BY created_at DESC LIMIT 100').all() });
  if (same(seg, ['attention']) && m === 'GET') return ok(attention(h));

  // Only fixed SQL fragments come from callers. The id tie-breaker keeps equal
  // dates in a deterministic order across pages, including tasks without dates.
  function page(key, sql, order, args = []) {
    const number = (name, fallback, max) => {
      const raw = url.searchParams.get(name);
      if (raw === null) return fallback;
      if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > max) bad(400, 'Invalid ' + name + '.');
      return Number(raw);
    };
    const limit = number('limit', 500, 500);
    const total = h.prepare('SELECT COUNT(*) n FROM (' + sql + ')').get(...args).n;
    const pages = Math.max(1, Math.ceil(total / limit));
    const current = Math.min(number('page', 1, Number.MAX_SAFE_INTEGER), pages);
    const rows = h.prepare(sql + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?').all(...args, limit, (current - 1) * limit);
    return { [key]: rows, total, page: current, pages, limit };
  }

  // contacts
  if (same(seg, ['contacts'])) {
    if (m === 'GET') {
      const st = url.searchParams.get('stage'), qq = clean(url.searchParams.get('q') || '', 80);
      let sql = 'SELECT * FROM contacts WHERE 1=1'; const a = [];
      if (st) { if (!STAGES.includes(st)) bad(400, 'Unknown stage.'); sql += ' AND stage=?'; a.push(st); }
      if (qq) { sql += " AND (name LIKE ? ESCAPE '\\' OR email LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\')"; const l = '%' + qq.replace(/[\\%_]/g, '\\$&') + '%'; a.push(l, l, l); }
      const counts = h.prepare('SELECT stage, COUNT(*) n FROM (' + sql + ') GROUP BY stage').all(...a);
      return ok({ ...page('contacts', sql, 'updated_at DESC,id', a), stages: STAGES,
        stage_counts: Object.fromEntries(counts.map(row => [row.stage, row.n])) });
    }
    if (m === 'POST') { const id = addContact(h, await body(req)); return json(res, 201, { id }); }
  }
  if (seg[0] === 'contacts' && seg.length >= 2) {
    const payload = m === 'POST' || m === 'PATCH' ? await body(req) : null;
    const c = rowOr404('SELECT * FROM contacts WHERE id=?', seg[1]);
    if (seg.length === 2 && m === 'GET') return ok({ contact: contactOut(h, c) });
    if (seg.length === 2 && m === 'PATCH') {
      const b = payload, t = now(), set = {}, from = c.stage;
      if (b.stage !== undefined) { if (!STAGES.includes(b.stage)) bad(400, 'Unknown stage.'); set.stage = b.stage; }
      if (b.name !== undefined) { set.name = clean(b.name, 120); if (!set.name) bad(400, 'Name cannot be empty.'); }
      if (b.email !== undefined) { set.email = b.email ? norm(b.email) : null; if (set.email && !validEmail(set.email)) bad(400, 'Email is not valid.'); }
      for (const [k, mx] of [['phone', 40], ['company', 120], ['source', 40]]) if (b[k] !== undefined) set[k] = optStr(b[k], mx) || (k === 'source' ? 'manual' : null);
      if (b.value !== undefined) set.value = intIn(b.value, 0, 1e9);
      const keys = Object.keys(set); if (keys.length) { h.prepare(`UPDATE contacts SET ${keys.map(k => k + '=?').join(',')},updated_at=?,last_touch_at=? WHERE id=?`).run(...keys.map(k => set[k]), t, t, c.id); }
      if (set.stage && set.stage !== from) log(h, 'stage', c.id, `${from}>${set.stage}`);
      return ok({ contact: contactOut(h, h.prepare('SELECT * FROM contacts WHERE id=?').get(c.id)) });
    }
    if (seg.length === 2 && m === 'DELETE') {
      h.exec('BEGIN IMMEDIATE');
      try {
        const detached = h.prepare('UPDATE tasks SET contact_id=NULL WHERE contact_id=?').run(c.id).changes;
        h.prepare('DELETE FROM notes WHERE contact_id=?').run(c.id);
        h.prepare('DELETE FROM contacts WHERE id=?').run(c.id);
        log(h, 'contact-deleted', c.id, c.name + ' (tasks kept: ' + detached + ')');
        h.exec('COMMIT');
        return ok({ deleted: true, tasks_detached: detached });
      } catch (err) {
        if (h.isTransaction) h.exec('ROLLBACK');
        throw err;
      }
    }
    if (same(seg.slice(2), ['notes']) && m === 'POST') { const b = payload, t = now(), text = clean(b.body, 2000, true); if (!text) bad(400, 'Write a note first.'); h.prepare('INSERT INTO notes(id,contact_id,body,created_at) VALUES(?,?,?,?)').run(rid(), c.id, text, t); h.prepare('UPDATE contacts SET last_touch_at=?,updated_at=? WHERE id=?').run(t, t, c.id); log(h, 'note', c.id); return json(res, 201, { contact: contactOut(h, h.prepare('SELECT * FROM contacts WHERE id=?').get(c.id)) }); }
  }

  // tasks
  if (same(seg, ['tasks'])) {
    if (m === 'GET') return ok(page('tasks',
      'SELECT t.*,c.name contact_name FROM tasks t LEFT JOIN contacts c ON c.id=t.contact_id',
      '(t.done_at IS NOT NULL), t.due_at IS NULL, t.due_at, t.id'));
    if (m === 'POST') {
      const b = await body(req), title = clean(b.title, 200); if (!title) bad(400, 'Task title is required.');
      let contact = null; if (b.contact_id) { contact = rowOr404('SELECT id FROM contacts WHERE id=?', b.contact_id).id; }
      const id = rid(); h.prepare('INSERT INTO tasks(id,contact_id,title,due_at,created_at) VALUES(?,?,?,?,?)').run(id, contact, title, dateIn(b.due_at), now());
      return json(res, 201, { id, task: h.prepare('SELECT * FROM tasks WHERE id=?').get(id) });
    }
  }
  if (seg[0] === 'tasks' && seg.length === 2) {
    const b = m === 'PATCH' ? await body(req) : null;
    const t = rowOr404('SELECT * FROM tasks WHERE id=?', seg[1]);
    if (m === 'PATCH') {
      if (b.done !== undefined && typeof b.done !== 'boolean') bad(400, 'Done must be true or false.');
      const title = b.title === undefined ? t.title : clean(b.title, 200);
      if (!title) bad(400, 'Task title cannot be empty.');
      const due = b.due_at === undefined ? t.due_at : dateIn(b.due_at);
      const changed = b.done !== undefined && b.done !== (t.done_at !== null);
      const done = changed ? (b.done ? now() : null) : t.done_at;
      h.prepare('UPDATE tasks SET title=?,due_at=?,done_at=? WHERE id=?').run(title, due, done, t.id);
      if (changed) log(h, b.done ? 'task-done' : 'task-reopened', t.id, title);
      return ok({ task: h.prepare('SELECT * FROM tasks WHERE id=?').get(t.id) });
    }
    if (m === 'DELETE') { h.prepare('DELETE FROM tasks WHERE id=?').run(t.id); return ok({ deleted: true }); }
  }

  // posts
  if (same(seg, ['posts'])) {
    if (m === 'GET') { publishDue(h); return ok({ ...page('posts', 'SELECT id,title,slug,excerpt,status,publish_at,published_at,updated_at FROM posts', 'updated_at DESC,id'), statuses: POST_STATUSES }); }
    if (m === 'POST') {
      const b = await body(req), title = clean(b.title, 160); if (!title) bad(400, 'Title is required.');
      let slug = b.slug ? slugify(b.slug) : slugify(title); const base = slug; for (let i = 2; h.prepare('SELECT 1 FROM posts WHERE slug=?').get(slug); i++) slug = `${base}-${i}`;
      const t = now(), id = rid();
      h.prepare('INSERT INTO posts(id,title,slug,excerpt,body,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id, title, slug, optStr(b.excerpt, 300), clean(b.body || '', 60000, true), 'draft', t, t);
      log(h, 'post-created', id, title); return json(res, 201, { id, slug });
    }
  }
  if (seg[0] === 'posts' && seg.length >= 2) {
    publishDue(h); const p = rowOr404('SELECT * FROM posts WHERE id=?', seg[1]);
    if (seg.length === 2 && m === 'GET') return ok({ post: p, html: renderMd(p.body) });
    if (seg.length === 2 && m === 'PATCH') {
      const b = await body(req), t = now(), set = {};
      if (b.title !== undefined) { set.title = clean(b.title, 160); if (!set.title) bad(400, 'Title cannot be empty.'); }
      if (b.body !== undefined) set.body = clean(b.body, 60000, true);
      for (const [k, mx] of [['excerpt', 300], ['seo_title', 120], ['seo_desc', 200]]) if (b[k] !== undefined) set[k] = optStr(b[k], mx);
      if (b.slug !== undefined) { const s = slugify(b.slug); if (h.prepare('SELECT 1 FROM posts WHERE slug=? AND id!=?').get(s, p.id)) bad(409, 'Another post already uses that address.'); set.slug = s; }
      if (b.status !== undefined) {
        if (!POST_STATUSES.includes(b.status)) bad(400, 'Unknown status.');
        if (b.status === 'published') { set.status = 'published'; set.published_at = p.published_at || t; set.publish_at = null; }
        else if (b.status === 'scheduled') { const at = dateIn(b.publish_at ?? p.publish_at); if (!at || at <= t) bad(400, 'Pick a future time to schedule.'); set.status = 'scheduled'; set.publish_at = at; }
        else { set.status = b.status; if (p.status === 'published' && b.status !== 'archived') set.published_at = null; }
        log(h, 'post-status', p.id, `${p.status}>${set.status}`);
      }
      const keys = Object.keys(set); if (keys.length) h.prepare(`UPDATE posts SET ${keys.map(k => k + '=?').join(',')},updated_at=? WHERE id=?`).run(...keys.map(k => set[k]), t, p.id);
      return ok({ post: h.prepare('SELECT * FROM posts WHERE id=?').get(p.id) });
    }
    if (seg.length === 2 && m === 'DELETE') { h.prepare('DELETE FROM posts WHERE id=?').run(p.id); log(h, 'post-deleted', p.id, p.title); return ok({ deleted: true }); }
  }

  // kpis
  if (same(seg, ['kpis'])) {
    if (m === 'GET') { const mo = url.searchParams.get('month'); if (mo && !MONTH.test(mo)) bad(400, 'Month must look like 2026-12.'); return ok({ kpis: mo ? h.prepare('SELECT period,metric,value,target FROM kpis WHERE period=? ORDER BY metric').all(mo) : h.prepare('SELECT period,metric,value,target FROM kpis ORDER BY period DESC,metric LIMIT 300').all() }); }
    if (m === 'PUT') {
      const b = await body(req), metric = clean(b.metric, 60); if (!metric) bad(400, 'Metric name is required.'); if (!MONTH.test(String(b.period))) bad(400, 'Period must look like 2026-12.');
      const v = Number(b.value), tg = b.target === '' || b.target == null ? null : Number(b.target);
      if (!Number.isFinite(v) || (tg !== null && !Number.isFinite(tg))) bad(400, 'Value and target must be numbers.');
      h.prepare('INSERT INTO kpis(id,period,metric,value,target,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(period,metric) DO UPDATE SET value=excluded.value,target=excluded.target,updated_at=excluded.updated_at').run(rid(), b.period, metric, v, tg, now());
      return ok({ saved: true });
    }
  }
  throw httpErr(404, 'Not found.');
}

// ---------- router ----------
export async function handleOwner(req, res, url) {
  const p = url.pathname, m = req.method;
  if (p === '/api/owner/login' && m === 'POST') { if (req.headers.origin && !sameOrigin(req)) throw httpErr(403, 'Cross-site requests are not allowed.'); return login(req, res, await body(req, 2000)); }
  const via = authed(req); if (!via) throw httpErr(401, 'Sign in required.');
  if (via === 'cookie' && m !== 'GET' && m !== 'HEAD') { if (!sameOrigin(req) || req.headers['x-workspace'] !== '1') throw httpErr(403, 'Cross-site requests are not allowed.'); }
  if (p === '/api/owner/logout' && m === 'POST') { const c = cookieOf(req); if (c) db.prepare('DELETE FROM owner_sessions WHERE hash=?').run(sha(c)); res.setHeader('Set-Cookie', 'sw_owner=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'); return json(res, 200, { ok: true }); }
  if (p === '/api/owner/me' && m === 'GET') return json(res, 200, { ok: true, stages: STAGES, post_statuses: POST_STATUSES, client_statuses: CLIENT_STATUSES, month: thisMonth() });
  if (p === '/api/owner/audit' && m === 'GET') return json(res, 200, { audit: db.prepare('SELECT at,action,client_id,detail FROM owner_audit ORDER BY at DESC LIMIT 200').all() });
  if (p === '/api/owner/clients' && m === 'GET') {
    const rows = db.prepare('SELECT * FROM workspaces ORDER BY (status = \'offboarded\'), name').all();
    return json(res, 200, { clients: rows.map(r => ({ ...clientView(r), summary: summary(open(r.id)) })) });
  }
  if (p === '/api/owner/clients' && m === 'POST') {
    const b = await body(req, 4000), name = clean(b.name, 120); if (!name) throw httpErr(400, 'Client name is required.');
    let slug = b.slug ? String(b.slug).toLowerCase() : slugify(name).slice(0, 40); if (!SLUG.test(slug)) throw httpErr(400, 'Use lowercase letters, numbers and hyphens for the client address.');
    if (db.prepare('SELECT 1 FROM workspaces WHERE slug=?').get(slug)) throw httpErr(409, 'That client address is already used.');
    const id = rid(), t = now(); db.prepare('INSERT INTO workspaces(id,slug,name,status,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, slug, name, 'onboarding', t, t);
    let h;
    try { h = open(id, true); }
    catch (error) {
      db.prepare('DELETE FROM workspaces WHERE id=?').run(id);
      throw error;
    }
    if (b.website) h.prepare("INSERT INTO profile(k,v) VALUES('website',?)").run(clean(b.website, 120)); log(h, 'client-created', null, name); audit('client-created', id, slug);
    return json(res, 201, { client: clientView(rowOf(id)) });
  }
  const mm = p.match(/^\/api\/owner\/clients\/([a-f0-9]{32})(\/.*)?$/);
  if (mm) return await clientRoutes(req, res, url, mm[1], mm[2] || '', via);
  throw httpErr(404, 'Not found.');
}

// ---------- public, per client, published content and lead intake ----------
const CORS_GET = { 'Access-Control-Allow-Origin': '*' };
export async function handlePublic(req, res, url) {
  const mm = url.pathname.match(/^\/api\/public\/([a-z0-9-]{1,40})\/(posts|lead)(?:\/([a-z0-9-]{1,80}))?$/); if (!mm) throw httpErr(404, 'Not found.');
  const reg = db.prepare("SELECT * FROM workspaces WHERE slug=? AND status IN ('onboarding','active')").get(mm[1]); if (!reg) throw httpErr(404, 'Not found.');
  const h = open(reg.id), m = req.method;
  if (mm[2] === 'posts' && (m === 'GET' || m === 'HEAD')) {
    publishDue(h);
    const put = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60', ...CORS_GET, ...SECURITY_HEADERS }); res.end(JSON.stringify(data)); };
    if (!mm[3]) return put(200, { posts: h.prepare("SELECT title,slug,excerpt,published_at,seo_title,seo_desc FROM posts WHERE status='published' ORDER BY published_at DESC LIMIT 200").all() });
    const p = h.prepare("SELECT title,slug,excerpt,body,published_at,seo_title,seo_desc FROM posts WHERE status='published' AND slug=?").get(mm[3]);
    if (!p) throw httpErr(404, 'Not found.'); const { body: b, ...rest } = p; return put(200, { post: { ...rest, html: renderMd(b) } });
  }
  if (mm[2] === 'lead' && m === 'POST') {
    const key = String(req.headers['x-ingest-key'] || ''); if (!reg.ingest_hash || !safeEq(sha(key), reg.ingest_hash)) throw httpErr(401, 'Invalid key.');
    if (!rateLimit(req, 'ingest:' + reg.id, 60, 3600e3) || !globalLimit('ingest:' + reg.id, 300, 3600e3)) throw httpErr(429, 'Too many requests.');
    const b = await body(req, 8000); const id = addContact(h, { name: b.name, email: b.email, phone: b.phone, company: b.company, source: b.source || 'website', value: 0 }, 'website');
    if (b.message) h.prepare('INSERT INTO notes(id,contact_id,body,created_at) VALUES(?,?,?,?)').run(rid(), id, clean(b.message, 2000, true), now());
    return json(res, 201, { id });
  }
  throw httpErr(405, 'Method not allowed.');
}
export function listClientFiles() { return existsSync(CLIENT_DIR) ? readdirSync(CLIENT_DIR) : []; }
