// Client workspaces: one SQLite file per client (CRM, blog/CMS, tasks, KPIs, reports), run by the owner from /admin/.
// Isolation rules: (1) every client's data lives in its own file, so no query can cross clients;
// (2) a client database is only opened through open(cid), which checks the id format, the registry row and the id stored inside the file;
// (3) only the overview reads several clients, and it returns counts, never rows.
// The CRM lives in crm.mjs, the CMS in cms.mjs and the schema migrations in tenant.mjs. The Siyawat site is workspace #1 (see home.mjs).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { CONFIG, env, bearerOk, failBlocked, failHit, db, now, rid, sha, norm, validEmail, clean, safeEq, SECURITY_HEADERS, json, httpErr, rateLimit, globalLimit, sameOrigin, kvGet } from './core.mjs';
import { migrateTenant } from './tenant.mjs';
import { LEAD_STATUSES, DEAL_STAGES, INTERACTION_KINDS, addLead, getSettings, summary, attention as crmAttention, report as crmReport, crmRoutes } from './crm.mjs';
import { POST_STATUSES, KINDS, renderMd, publishDue, publicPost, cmsRoutes, mediaDir, readMedia, lookupRedirect } from './cms.mjs';
import { HEX32, SLUG, MONTH, log, slugify, thisMonth, body as parseBody, rawBody } from './ws-util.mjs';
export { renderMd, publishDue, POST_STATUSES };

export const CLIENT_DIR = join(dirname(CONFIG.dbFile), 'clients');
export const STAGES = LEAD_STATUSES;
export const CLIENT_STATUSES = ['onboarding', 'active', 'paused', 'offboarded'];

db.exec(`CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,name TEXT NOT NULL,status TEXT NOT NULL,ingest_hash TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS owner_sessions(hash TEXT PRIMARY KEY,expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS owner_audit(id TEXT PRIMARY KEY,at INTEGER NOT NULL,action TEXT NOT NULL,client_id TEXT,detail TEXT);`);

const handles = new Map();
/** Close every open client database (used on shutdown so no -wal files are left behind). */
export function closeAll() { for (const [id, h] of handles) { try { h.exec('PRAGMA wal_checkpoint(TRUNCATE)'); h.close(); } catch {} handles.delete(id); } }
export const rowOf = cid => HEX32.test(cid || '') ? db.prepare('SELECT * FROM workspaces WHERE id=?').get(cid) : null;
/** The workspace that holds the Siyawat site's own leads, content and newsletter. */
export const homeId = () => { const id = kvGet('home_workspace'); return id && rowOf(id) ? id : null; };
/** The only way to reach a client's data. */
export function open(cid, creating = false) {
  const reg = rowOf(cid); if (!reg) throw httpErr(404, 'Client not found.');
  let h = handles.get(cid);
  if (!h) {
    mkdirSync(CLIENT_DIR, { recursive: true, mode: 0o700 });
    const file = join(CLIENT_DIR, cid + '.sqlite');
    if (!creating && !existsSync(file)) throw httpErr(503, 'Client data unavailable. Check the storage volume and backup.');
    h = new DatabaseSync(file);
    try {
      h.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=400; PRAGMA foreign_keys=ON');
      migrateTenant(h, cid, dirname(CONFIG.dbFile));
    } catch (e) { h.close(); throw e; }
    if (h.prepare("SELECT v FROM profile WHERE k='tenant_id'").get()?.v !== cid) { h.close(); throw httpErr(500, 'Client database does not match its registry entry.'); }
    handles.set(cid, h);
  }
  return h;
}
const audit = (action, cid, detail = '') => db.prepare('INSERT INTO owner_audit(id,at,action,client_id,detail) VALUES(?,?,?,?,?)').run(rid(), now(), action, cid || null, String(detail).slice(0, 300));
export const ownerAudit = audit;
const body = parseBody;
const extraRoutes = [];
/** home.mjs registers routes that only exist for workspace #1 (newsletter, site health). */
export const registerRoutes = fn => extraRoutes.push(fn);
/** Serves /media/<id>.<ext> for the home workspace. */
export function homeMedia(file) { const id = homeId(); return id ? readMedia(open(id), mediaDir(CLIENT_DIR, id), file) : null; }
export function homeRedirect(path) { const id = homeId(); return id ? lookupRedirect(open(id), path) : null; }
export function homeSettings() { const id = homeId(); return id ? getSettings(open(id)) : null; }

// ---------- owner auth ----------
const SESSION_MS = 12 * 3600e3;
const cookieOf = req => (String(req.headers.cookie || '').match(/(?:^|;\s*)sw_owner=([A-Za-z0-9_-]{20,80})/) || [])[1];
function authed(req) {
  if (bearerOk(req)) return 'bearer';
  const c = cookieOf(req); if (!c) return null;
  const s = db.prepare('SELECT expires_at FROM owner_sessions WHERE hash=?').get(sha(c));
  return s && s.expires_at > now() ? 'cookie' : null;
}
function login(req, res, b) {
  if (!env.ADMIN_SECRET) throw httpErr(503, 'Owner login is not configured.');
  failBlocked(req, 'owner-login', 6);
  if (typeof b.secret !== 'string' || !safeEq(b.secret, env.ADMIN_SECRET)) { failHit(req, 'owner-login'); audit('login-failed', null); throw httpErr(401, 'That password is not right.'); }
  const tok = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM owner_sessions WHERE expires_at<?').run(now());
  db.prepare('INSERT INTO owner_sessions(hash,expires_at) VALUES(?,?)').run(sha(tok), now() + SESSION_MS);
  audit('login', null);
  res.setHeader('Set-Cookie', `sw_owner=${tok}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${CONFIG.baseUrl.startsWith('https://') ? '; Secure' : ''}`);
  return json(res, 200, { ok: true });
}

// ---------- clients ----------
const clientView = r => ({ home: r.id === homeId(), id: r.id, slug: r.slug, name: r.name, status: r.status, created_at: r.created_at, updated_at: r.updated_at, has_ingest_key: !!r.ingest_hash });
function profileOf(h) { const o = {}; for (const r of h.prepare("SELECT k,v FROM profile WHERE k!='tenant_id'").all()) o[r.k] = r.v; return o; }
const PROFILE_KEYS = { website: 120, contact_name: 100, contact_email: 160, contact_phone: 40, industry: 100, goals: 600, plan: 200, notes: 2000, start_date: 20 };

async function clientRoutes(req, res, url, cid, rest, via) {
  const reg = rowOf(cid); if (!reg) throw httpErr(404, 'Client not found.');
  const h = open(cid), m = req.method, seg = rest.split('/').filter(Boolean), isHome = cid === homeId();
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const ok = d => json(res, 200, d), bad = (c, msg) => { throw httpErr(c, msg); };
  const rowOr404 = (sql, id) => { if (!HEX32.test(id || '')) bad(404, 'Not found.'); return h.prepare(sql).get(id) || bad(404, 'Not found.'); };
  const csv = (text, name) => { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', ...SECURITY_HEADERS }); res.end(text); };
  const c = { req, res, url, m, seg, h, cid, isHome, same, ok, bad, rowOr404, csv, clientDir: CLIENT_DIR, body: (_r, max) => body(req, max), raw: max => rawBody(req, max),
    audit: (a, d) => audit(a, cid, d), profile: () => profileOf(h), knownPath: p => isHome && !p.includes('..') && (existsSync(join(CONFIG.siteDir, p, 'index.html')) || existsSync(join(CONFIG.siteDir, p))) };

  if (!seg.length) {
    if (m === 'GET') { publishDue(h); return ok({ client: clientView(reg), profile: profileOf(h), summary: summary(h) }); }
    if (m === 'PATCH') {
      const b = await body(req), t = now();
      if (b.name !== undefined) { const nm = clean(b.name, 120); if (!nm) bad(400, 'Name cannot be empty.'); db.prepare('UPDATE workspaces SET name=?,updated_at=? WHERE id=?').run(nm, t, cid); }
      if (b.status !== undefined) { if (!CLIENT_STATUSES.includes(b.status)) bad(400, 'Unknown status.'); if (isHome && b.status !== 'active') bad(400, 'The Siyawat workspace must stay active.'); db.prepare('UPDATE workspaces SET status=?,updated_at=? WHERE id=?').run(b.status, t, cid); log(h, 'client-status', null, b.status); }
      for (const [k, max] of Object.entries(PROFILE_KEYS)) if (b[k] !== undefined) h.prepare('INSERT INTO profile(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, clean(b[k], max, k === 'notes' || k === 'goals'));
      audit('client-updated', cid, Object.keys(b).join(',')); return ok({ client: clientView(rowOf(cid)), profile: profileOf(h) });
    }
    if (m === 'DELETE') {
      if (isHome) bad(400, 'The Siyawat workspace cannot be deleted.');
      const b = await body(req); if (b.confirm !== reg.slug) bad(400, 'Type the client slug to confirm deletion.');
      db.prepare('DELETE FROM workspaces WHERE id=?').run(cid); handles.get(cid)?.close(); handles.delete(cid);
      for (const ext of ['', '-wal', '-shm']) rmSync(join(CLIENT_DIR, cid + '.sqlite' + ext), { force: true });
      rmSync(mediaDir(CLIENT_DIR, cid), { recursive: true, force: true });
      audit('client-deleted', cid, reg.slug); return ok({ deleted: true });
    }
  }
  if (same(seg, ['ingest-key']) && m === 'POST') {
    const key = 'swk_' + randomBytes(24).toString('base64url'); db.prepare('UPDATE workspaces SET ingest_hash=? WHERE id=?').run(sha(key), cid); audit('ingest-key-rotated', cid);
    return ok({ ingest_key: key, note: 'Shown once. Use it only from the client website server, never in browser code.' });
  }
  if (same(seg, ['export']) && m === 'GET') {
    audit('export', cid); const all = t => h.prepare(`SELECT * FROM ${t}`).all();
    return ok({ client: clientView(reg), profile: profileOf(h), contacts: all('contacts'), organizations: all('organizations'), deals: all('deals'), interactions: all('interactions'), tasks: all('tasks'), posts: all('posts'), redirects: all('redirects'), media: all('media'), templates: all('templates'), settings: getSettings(h), kpis: all('kpis'), activity: all('activity') });
  }
  if (same(seg, ['report']) && m === 'GET') { const mo = url.searchParams.get('month') || thisMonth(); if (!MONTH.test(mo)) bad(400, 'Month must look like 2026-12.'); publishDue(h); return ok({ client: clientView(reg), report: crmReport(h, mo, profileOf) }); }
  if (same(seg, ['activity']) && m === 'GET') return ok({ activity: h.prepare('SELECT kind,ref,detail,created_at FROM activity ORDER BY created_at DESC LIMIT 100').all() });
  if (same(seg, ['attention']) && m === 'GET') { publishDue(h); return ok(crmAttention(h)); }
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
  if (await crmRoutes(c)) return;
  if (await cmsRoutes(c)) return;
  if (isHome) for (const fn of extraRoutes) if (await fn(c)) return;
  throw httpErr(404, 'Not found.');
}

// ---------- router ----------
export async function handleOwner(req, res, url) {
  const p = url.pathname, m = req.method;
  if (p === '/api/owner/login' && m === 'POST') { if (req.headers.origin && !sameOrigin(req)) throw httpErr(403, 'Cross-site requests are not allowed.'); return login(req, res, await body(req, 2000)); }
  const via = authed(req); if (!via) throw httpErr(401, 'Sign in required.');
  if (via === 'cookie' && m !== 'GET' && m !== 'HEAD') { if (!sameOrigin(req) || req.headers['x-workspace'] !== '1') throw httpErr(403, 'Cross-site requests are not allowed.'); }
  if (p === '/api/owner/logout' && m === 'POST') { const c = cookieOf(req); if (c) db.prepare('DELETE FROM owner_sessions WHERE hash=?').run(sha(c)); res.setHeader('Set-Cookie', 'sw_owner=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'); return json(res, 200, { ok: true }); }
  if (p === '/api/owner/me' && m === 'GET') return json(res, 200, { ok: true, stages: LEAD_STATUSES, deal_stages: DEAL_STAGES, interaction_kinds: INTERACTION_KINDS, post_statuses: POST_STATUSES, post_kinds: KINDS, client_statuses: CLIENT_STATUSES, month: thisMonth(), home: homeId() });
  if (p === '/api/owner/audit' && m === 'GET') return json(res, 200, { audit: db.prepare('SELECT at,action,client_id,detail FROM owner_audit ORDER BY at DESC LIMIT 200').all() });
  if (p === '/api/owner/clients' && m === 'GET') {
    const hid = homeId() || '', rows = db.prepare('SELECT * FROM workspaces ORDER BY (id = ?) DESC, (status = \'offboarded\'), name').all(hid);
    return json(res, 200, { clients: rows.map(r => ({ ...clientView(r), summary: summary(open(r.id)) })) });
  }
  if (p === '/api/owner/clients' && m === 'POST') {
    const b = await body(req, 4000), name = clean(b.name, 120); if (!name) throw httpErr(400, 'Client name is required.');
    let slug = b.slug ? String(b.slug).toLowerCase() : slugify(name).slice(0, 40); if (!SLUG.test(slug)) throw httpErr(400, 'Use lowercase letters, numbers and hyphens for the client address.');
    if (db.prepare('SELECT 1 FROM workspaces WHERE slug=?').get(slug)) throw httpErr(409, 'That client address is already used.');
    const id = rid(), t = now(); db.prepare('INSERT INTO workspaces(id,slug,name,status,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, slug, name, 'onboarding', t, t);
    let h;
    try { h = open(id, true); }
    catch (e) { db.prepare('DELETE FROM workspaces WHERE id=?').run(id); throw e; }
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
    if (!mm[3]) return put(200, { posts: h.prepare("SELECT title,slug,excerpt,category,tags,published_at,seo_title,seo_desc FROM posts WHERE status='published' AND kind='post' AND noindex=0 ORDER BY published_at DESC LIMIT 200").all() });
    const p = publicPost(h, mm[3], 'post') || publicPost(h, mm[3], 'page');
    if (!p) throw httpErr(404, 'Not found.'); const { body: b, id, ...rest } = p; return put(200, { post: { ...rest, html: renderMd(b) } });
  }
  if (mm[2] === 'lead' && m === 'POST') {
    const key = String(req.headers['x-ingest-key'] || ''); if (!reg.ingest_hash || !safeEq(sha(key), reg.ingest_hash)) throw httpErr(401, 'Invalid key.');
    if (!rateLimit(req, 'ingest:' + reg.id, 60, 3600e3) || !globalLimit('ingest:' + reg.id, 300, 3600e3)) throw httpErr(429, 'Too many requests.');
    const b = await body(req, 8000);
    const r = addLead(h, { name: b.name, email: b.email, phone: b.phone, company: b.company, source: b.source || 'website', campaign: b.campaign || b.utm_campaign, medium: b.medium || b.utm_medium, message: b.message, consent_marketing: b.consent_marketing === true }, { source: 'website' });
    return json(res, r.duplicate ? 200 : 201, { id: r.id, duplicate: r.duplicate });
  }
  throw httpErr(405, 'Method not allowed.');
}
export function listClientFiles() { return existsSync(CLIENT_DIR) ? readdirSync(CLIENT_DIR) : []; }
