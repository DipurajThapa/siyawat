// CMS for one workspace: posts and pages with drafts, review, scheduling, revisions, SEO fields, redirects, media and a link checker.
// Like crm.mjs, every function takes the workspace handle, so nothing here can reach another client's data.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { now, rid, clean, httpErr, json } from './core.mjs';
import { DAY, HEX32, log, optStr, intIn, dateIn, slugify, listPage } from './ws-util.mjs';

export const POST_STATUSES = ['draft', 'review', 'scheduled', 'published', 'archived'];
export const KINDS = ['post', 'page'];
const MEDIA_TYPES = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' };
const BANNED = ['revolutionise', 'unlock', 'supercharge', 'seamless', 'cutting-edge', 'game-changing', 'transform your business'];
const MAX_MEDIA = 2 * 1024 * 1024;
/** Paths a CMS slug may never take over. The server also lets real static pages win. */
export const cmsHooks = { isStatic: null }; // set by site.mjs: does a built page already own this path?
export const RESERVED = new Set(['api', 'admin', 'media', 'assets', 'book', 'legal', 'insights', 'blog', 'healthz', 'readyz', 'sitemap.xml', 'robots.txt', '_tpl', 'static']);

/** Small, safe markdown subset: headings, lists, bold, italic, links (http, https or same-site), and images from this site or https. Everything is escaped first. */
export function renderMd(src) {
  const e = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const url = u => /^(https?:\/\/[^\s"<>]+|\/(?!\/)[^\s"<>]*)$/.test(u);
  const inline = s => e(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, u) => url(u.replace(/&amp;/g, '&')) ? `<img src="${u}" alt="${alt}" loading="lazy" decoding="async">` : m)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => url(u.replace(/&amp;/g, '&')) ? (u.startsWith('/') ? `<a href="${u}">${t}</a>` : `<a href="${u}" rel="noopener noreferrer">${t}</a>`) : m);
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

const tagsIn = v => (Array.isArray(v) ? v : String(v || '').split(',')).map(x => slugify(clean(x, 30), '')).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).slice(0, 10);
const shapePost = p => ({ ...p, tags: p.tags ? p.tags.split(',') : [] });
export const readingMinutes = body => Math.max(1, Math.round(String(body).split(/\s+/).filter(Boolean).length / 220));

/** Plain-language SEO and quality checks shown beside the editor. Warnings do not block saving; blockers stop publishing. */
export function seoChecks(h, p) {
  const warn = [], block = [], title = p.seo_title || p.title, desc = p.seo_desc || p.excerpt || '';
  if (!p.title) block.push('Add a title.');
  if (String(p.body || '').trim().length < 40) block.push('Write the content before publishing.');
  if (title.length > 65) warn.push(`The search title is ${title.length} characters. Keep it under 65.`);
  if (title.length < 20) warn.push('The search title is short. Aim for 30 to 60 characters.');
  if (!desc) warn.push('Add a search description of 70 to 160 characters.'); else if (desc.length > 160) warn.push(`The search description is ${desc.length} characters. Keep it under 160.`); else if (desc.length < 70) warn.push('The search description is short. Aim for 70 to 160 characters.');
  if (!/^#{1,3}\s/m.test(p.body || '') && String(p.body || '').length > 800) warn.push('Break the text up with headings.');
  for (const m of String(p.body || '').matchAll(/!\[([^\]]*)\]\(/g)) if (!m[1].trim()) { warn.push('An image has no alt text.'); break; }
  if (!/\]\(\//.test(p.body || '') && p.kind === 'post') warn.push('Link to at least one other page on the site.');
  const text = `${p.title} ${p.excerpt || ''} ${p.body || ''}`;
  if (/[\u2013\u2014]/.test(text)) warn.push('Brand rule: avoid em and en dashes. Use commas, colons or full stops.');
  const banned = BANNED.filter(w => text.toLowerCase().includes(w)); if (banned.length) warn.push(`Brand rule: avoid the words ${banned.join(', ')}.`);
  if (p.canonical && !/^https:\/\//.test(p.canonical)) block.push('The canonical address must start with https://.');
  return { warnings: warn, blockers: block };
}

function saveRevision(h, p, note) {
  const last = h.prepare('SELECT title,body FROM post_revisions WHERE post_id=? ORDER BY saved_at DESC LIMIT 1').get(p.id);
  if (last && last.title === p.title && last.body === p.body) return;
  h.prepare('INSERT INTO post_revisions(id,post_id,title,body,note,saved_at) VALUES(?,?,?,?,?,?)').run(rid(), p.id, p.title, p.body, note || null, now());
  h.prepare('DELETE FROM post_revisions WHERE post_id=? AND id NOT IN (SELECT id FROM post_revisions WHERE post_id=? ORDER BY saved_at DESC LIMIT 40)').run(p.id, p.id);
}
function uniqueSlug(h, base, ignoreId) {
  let slug = slugify(base); if (RESERVED.has(slug) || cmsHooks.isStatic?.('/' + slug)) slug += '-page'; const b = slug;
  for (let i = 2; h.prepare('SELECT 1 FROM posts WHERE slug=? AND id!=?').get(slug, ignoreId || ''); i++) slug = `${b}-${i}`;
  return slug;
}
export function addPost(h, b) {
  const title = clean(b.title, 160); if (!title) throw httpErr(400, 'Title is required.');
  const kind = b.kind || 'post'; if (!KINDS.includes(kind)) throw httpErr(400, 'Choose post or page.');
  const slug = b.slug ? uniqueSlug(h, b.slug) : uniqueSlug(h, title), t = now(), id = rid();
  h.prepare('INSERT INTO posts(id,title,slug,excerpt,body,status,kind,category,tags,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, title, slug, optStr(b.excerpt, 300), clean(b.body || '', 60000, true), 'draft', kind, optStr(b.category, 40), tagsIn(b.tags).join(',') || null, t, t);
  saveRevision(h, h.prepare('SELECT * FROM posts WHERE id=?').get(id), 'Created'); log(h, 'post-created', id, title); return { id, slug };
}
export function updatePost(h, p, b) {
  const t = now(), set = {};
  if (b.title !== undefined) { set.title = clean(b.title, 160); if (!set.title) throw httpErr(400, 'Title cannot be empty.'); }
  if (b.body !== undefined) set.body = clean(b.body, 60000, true);
  for (const [k, mx] of [['excerpt', 300], ['seo_title', 120], ['seo_desc', 200], ['category', 40], ['canonical', 300], ['og_image', 300]]) if (b[k] !== undefined) set[k] = optStr(b[k], mx);
  if (set.og_image && !/^(\/media\/[a-f0-9]{32}\.(webp|png|jpg|gif)|https:\/\/[^\s"<>]+)$/.test(set.og_image)) throw httpErr(400, 'The share image must be a media file or an https address.');
  if (b.tags !== undefined) set.tags = tagsIn(b.tags).join(',') || null;
  if (b.noindex !== undefined) set.noindex = b.noindex ? 1 : 0;
  if (b.kind !== undefined) { if (!KINDS.includes(b.kind)) throw httpErr(400, 'Choose post or page.'); set.kind = b.kind; }
  if (b.slug !== undefined) {
    const s = slugify(b.slug); if (!s) throw httpErr(400, 'The address cannot be empty.');
    if (RESERVED.has(s) || (cmsHooks.isStatic?.('/' + s) && (b.kind || p.kind) === 'page')) throw httpErr(400, 'That address is reserved for the site.');
    if (h.prepare('SELECT 1 FROM posts WHERE slug=? AND id!=?').get(s, p.id)) throw httpErr(409, 'Another item already uses that address.');
    set.slug = s;
  }
  const merged = { ...p, ...set };
  { const fin = b.status !== undefined ? b.status : p.status; if ((fin === 'published' || fin === 'scheduled') && b.status === undefined) { const c = seoChecks(h, merged); if (c.blockers.length) throw httpErr(400, 'This item is live, so it must stay complete: ' + c.blockers[0]); } }
  if (b.status !== undefined) {
    if (!POST_STATUSES.includes(b.status)) throw httpErr(400, 'Unknown status.');
    if (b.status === 'published' || b.status === 'scheduled') { const c = seoChecks(h, merged); if (c.blockers.length) throw httpErr(400, c.blockers[0]); }
    if (b.status === 'published') { set.status = 'published'; set.published_at = p.published_at || t; set.publish_at = null; }
    else if (b.status === 'scheduled') { const at = dateIn(b.publish_at ?? p.publish_at); if (!at || at <= t) throw httpErr(400, 'Pick a future time to schedule.'); set.status = 'scheduled'; set.publish_at = at; }
    else { set.status = b.status; set.publish_at = null; if (p.status === 'published' && b.status !== 'archived') set.published_at = null; }
    log(h, 'post-status', p.id, `${p.status}>${set.status}`);
  }
  // a published address that changes keeps working through an automatic redirect
  if (set.slug && set.slug !== p.slug && (p.status === 'published' || set.status === 'published')) {
    const from = prefixOf(p) + p.slug, to = prefixOf({ ...p, ...set }) + set.slug + '/';
    h.prepare('INSERT INTO redirects(from_path,to_path,code,created_at) VALUES(?,?,301,?) ON CONFLICT(from_path) DO UPDATE SET to_path=excluded.to_path').run(from, to, t);
    h.prepare('DELETE FROM redirects WHERE from_path=?').run(noSlash(to)); log(h, 'redirect-auto', p.id, `${from} to ${to}`);
  }
  const keys = Object.keys(set);
  if (keys.length) h.prepare(`UPDATE posts SET ${keys.map(k => k + '=?').join(',')},updated_at=? WHERE id=?`).run(...keys.map(k => set[k]), t, p.id);
  const fresh = h.prepare('SELECT * FROM posts WHERE id=?').get(p.id);
  if (set.title !== undefined || set.body !== undefined) saveRevision(h, fresh, b.note ? clean(b.note, 100) : null);
  return fresh;
}
/** URL prefix of an item on the public site: articles live under /insights/, pages at the root. */
export const prefixOf = p => p.kind === 'page' ? '/' : '/insights/';
export function publishDue(h, at = now()) {
  const due = h.prepare("SELECT id FROM posts WHERE status='scheduled' AND publish_at<=?").all(at);
  for (const p of due) { h.prepare("UPDATE posts SET status='published',published_at=publish_at,updated_at=? WHERE id=?").run(at, p.id); log(h, 'post-published', p.id, 'scheduled'); }
  return due.length;
}
export function restoreRevision(h, p, revId) {
  const r = h.prepare('SELECT * FROM post_revisions WHERE id=? AND post_id=?').get(HEX32.test(revId || '') ? revId : '', p.id); if (!r) throw httpErr(404, 'Revision not found.');
  return updatePost(h, p, { title: r.title, body: r.body, note: 'Restored an earlier version' });
}
export function publicPost(h, slug, kind) {
  publishDue(h);
  return h.prepare("SELECT id,title,slug,excerpt,body,kind,category,tags,og_image,canonical,noindex,published_at,updated_at,seo_title,seo_desc FROM posts WHERE status='published' AND slug=? AND kind=?").get(slug, kind) || null;
}

// ---------- redirects ----------
const pathIn = (v, keep = false) => { const s = String(v || '').trim(); if (!/^\/[A-Za-z0-9\-._~\/%]{0,198}$/.test(s) || s.includes('//') || s.includes('..')) throw httpErr(400, 'Use a path that starts with a single / and has no spaces.'); return keep || s.length <= 1 ? s : s.replace(/\/+$/, ''); };
const noSlash = s => s.length > 1 ? s.replace(/\/+$/, '') : s;
export function addRedirect(h, b) {
  const from = pathIn(b.from_path), code = b.code === 302 ? 302 : 301; let to = String(b.to_path || '').trim();
  to = /^https:\/\/[^\s"<>]+$/.test(to) ? to : pathIn(to, true);
  if (from === noSlash(to)) throw httpErr(400, 'A redirect cannot point to itself.');
  if (from === '/' || from.startsWith('/api') || from.startsWith('/admin') || from === '/book' || from.startsWith('/book/') || from === '/insights' || from.startsWith('/legal') || cmsHooks.isStatic?.(from)) throw httpErr(400, 'That path cannot be redirected.');
  // refuse loops of length two or three
  let hop = noSlash(to); for (let i = 0; i < 50 && hop; i++) { const n = h.prepare('SELECT to_path FROM redirects WHERE from_path=?').get(hop)?.to_path; if (n && noSlash(n) === from) throw httpErr(400, 'That redirect would create a loop.'); hop = n && noSlash(n); }
  h.prepare('INSERT INTO redirects(from_path,to_path,code,created_at) VALUES(?,?,?,?) ON CONFLICT(from_path) DO UPDATE SET to_path=excluded.to_path,code=excluded.code').run(from, to, code, now());
  log(h, 'redirect-set', null, `${from} to ${to}`); return { from_path: from, to_path: to, code };
}
export const lookupRedirect = (h, path) => h.prepare('SELECT to_path,code FROM redirects WHERE from_path=?').get(path.length > 1 ? path.replace(/\/+$/, '') : path) || null;

// ---------- media ----------
const MEDIA_DIRNAME = 'media';
export const mediaDir = (clientDir, cid) => join(clientDir, '..', MEDIA_DIRNAME, cid);
function sniff(buf) {
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 6 && /^GIF8[79]a$/.test(buf.toString('ascii', 0, 6))) return 'image/gif';
  return null;
}
export function saveMedia(h, dir, buf, q) {
  if (!buf.length) throw httpErr(400, 'No file received.');
  if (buf.length > MAX_MEDIA) throw httpErr(413, 'Images must be under 2 MB. Resize the image and try again.');
  const mime = sniff(buf); if (!mime) throw httpErr(415, 'Use a WebP, PNG, JPEG or GIF image. SVG is not accepted.');
  const alt = clean(q.alt, 200); if (!alt) throw httpErr(400, 'Describe the image in the alt text.');
  const id = rid(), ext = MEDIA_TYPES[mime]; mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(join(dir, `${id}.${ext}`), buf);
  h.prepare('INSERT INTO media(id,ext,mime,bytes,width,height,alt,name,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, ext, mime, buf.length, intIn(q.width, 0, 20000, 0) || null, intIn(q.height, 0, 20000, 0) || null, alt, optStr(q.name, 100), now());
  log(h, 'media-added', id, `${ext} ${buf.length} bytes`); return { id, url: `/media/${id}.${ext}` };
}
export function readMedia(h, dir, file) {
  const m = String(file).match(/^([a-f0-9]{32})\.(webp|png|jpg|gif)$/); if (!m) return null;
  const row = h.prepare('SELECT * FROM media WHERE id=? AND ext=?').get(m[1], m[2]); if (!row) return null;
  const p = join(dir, file); return existsSync(p) ? { mime: row.mime, data: readFileSync(p) } : null;
}
export function deleteMedia(h, dir, row) { rmSync(join(dir, `${row.id}.${row.ext}`), { force: true }); h.prepare('DELETE FROM media WHERE id=?').run(row.id); log(h, 'media-deleted', row.id); }
const mediaUsage = (h, row) => h.prepare('SELECT id,title FROM posts WHERE body LIKE ? OR og_image LIKE ? LIMIT 20').all(`%/media/${row.id}.%`, `%/media/${row.id}.%`);

// ---------- link check ----------
/** Checks same-site links in published and scheduled content against known paths. `known(path)` is supplied by the caller for static pages. */
export function checkLinks(h, known = () => false) {
  const paths = new Set(h.prepare("SELECT kind,slug FROM posts WHERE status='published'").all().map(p => prefixOf(p) + p.slug));
  const media = new Set(h.prepare('SELECT id,ext FROM media').all().map(m => `/media/${m.id}.${m.ext}`)), broken = [];
  for (const p of h.prepare("SELECT id,title,body,og_image FROM posts WHERE status IN ('published','scheduled','review')").all()) {
    for (const m of String(p.body).matchAll(/\]\((\/[^)\s]*)\)/g)) {
      const u = m[1].split('#')[0].split('?')[0].replace(/(.)\/+$/, '$1');
      if (u.startsWith('/media/') ? !media.has(u) : !(paths.has(u) || known(u) || h.prepare('SELECT 1 FROM redirects WHERE from_path=?').get(u))) broken.push({ post_id: p.id, title: p.title, link: m[1] });
    }
  }
  return broken;
}
export const categories = h => h.prepare("SELECT category name,COUNT(*) n FROM posts WHERE category IS NOT NULL AND category!='' GROUP BY category ORDER BY n DESC").all();

// ---------- routes ----------
export async function cmsRoutes(c) {
  const { m, seg, url, h, body, ok, bad, rowOr404, same, res, clientDir, cid } = c, created = d => json(res, 201, d);
  if (same(seg, ['posts'])) {
    if (m === 'GET') {
      publishDue(h); const w = [], a = [], st = url.searchParams.get('status'), kd = url.searchParams.get('kind'), q = clean(url.searchParams.get('q') || '', 80), cat = url.searchParams.get('category');
      if (st) { if (!POST_STATUSES.includes(st)) bad(400, 'Unknown status.'); w.push('status=?'); a.push(st); }
      if (kd) { if (!KINDS.includes(kd)) bad(400, 'Unknown type.'); w.push('kind=?'); a.push(kd); }
      if (cat) { w.push('category=?'); a.push(cat); }
      if (q) { w.push("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')"); const l = '%' + q.replace(/[\\%_]/g, '\\$&') + '%'; a.push(l, l); }
      const page = listPage(h, url.searchParams, 'posts', `SELECT id,title,slug,excerpt,status,kind,category,tags,publish_at,published_at,updated_at FROM posts${w.length ? ' WHERE ' + w.join(' AND ') : ''}`, 'updated_at DESC,id', a);
      return ok({ ...page, posts: page.posts.map(shapePost), statuses: POST_STATUSES, categories: categories(h) }), true;
    }
    if (m === 'POST') return created(addPost(h, await body())), true;
  }
  if (seg[0] === 'posts' && seg.length >= 2) {
    publishDue(h); const p = rowOr404('SELECT * FROM posts WHERE id=?', seg[1]);
    if (seg.length === 2 && m === 'GET') return ok({ post: shapePost(p), html: renderMd(p.body), checks: seoChecks(h, p), reading_minutes: readingMinutes(p.body), url_path: prefixOf(p) + p.slug }), true;
    if (seg.length === 2 && m === 'PATCH') { const f = updatePost(h, p, await body()); return ok({ post: shapePost(f), checks: seoChecks(h, f) }), true; }
    if (seg.length === 2 && m === 'DELETE') { h.prepare('DELETE FROM post_revisions WHERE post_id=?').run(p.id); h.prepare('DELETE FROM posts WHERE id=?').run(p.id); log(h, 'post-deleted', p.id, p.title); return ok({ deleted: true }), true; }
    if (seg[2] === 'revisions' && seg.length === 3 && m === 'GET') return ok({ revisions: h.prepare('SELECT id,title,note,saved_at,length(body) chars FROM post_revisions WHERE post_id=? ORDER BY saved_at DESC LIMIT 40').all(p.id) }), true;
    if (seg[2] === 'revisions' && seg.length === 5 && seg[4] === 'restore' && m === 'POST') return ok({ post: shapePost(restoreRevision(h, p, seg[3])) }), true;
  }
  if (same(seg, ['redirects'])) {
    if (m === 'GET') return ok({ redirects: h.prepare('SELECT * FROM redirects ORDER BY created_at DESC LIMIT 500').all() }), true;
    if (m === 'POST') return created(addRedirect(h, await body())), true;
  }
  if (seg[0] === 'redirects' && seg.length === 2 && m === 'DELETE') { h.prepare('DELETE FROM redirects WHERE from_path=?').run((() => { try { return decodeURIComponent(seg[1]); } catch { throw httpErr(400, 'Bad address.'); } })()); return ok({ deleted: true }), true; }
  if (same(seg, ['media'])) {
    if (m === 'GET') return ok({ media: h.prepare('SELECT * FROM media ORDER BY created_at DESC LIMIT 300').all().map(r => ({ ...r, url: `/media/${r.id}.${r.ext}` })) }), true;
    if (m === 'POST') { const buf = await c.raw(MAX_MEDIA + 1024); const r = saveMedia(h, mediaDir(clientDir, cid), buf, Object.fromEntries(url.searchParams)); return created(r), true; }
  }
  if (seg[0] === 'media' && seg.length === 2) {
    const row = rowOr404('SELECT * FROM media WHERE id=?', seg[1]);
    if (m === 'GET') return ok({ media: row, used_in: mediaUsage(h, row) }), true;
    if (m === 'PATCH') { const b = await body(), alt = clean(b.alt, 200); if (!alt) bad(400, 'Alt text cannot be empty.'); h.prepare('UPDATE media SET alt=? WHERE id=?').run(alt, row.id); return ok({ saved: true }), true; }
    if (m === 'DELETE') { const used = mediaUsage(h, row); if (used.length) bad(409, `This image is used in ${used.length} item(s). Remove it from them first.`); deleteMedia(h, mediaDir(clientDir, cid), row); return ok({ deleted: true }), true; }
  }
  if (same(seg, ['links', 'check']) && m === 'GET') return ok({ broken: checkLinks(h, c.knownPath || (() => false)) }), true;
  return false;
}
