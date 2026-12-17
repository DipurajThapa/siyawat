// Serves content from the Siyawat workspace on the public site: articles, pages, the extra cards on /insights/, sitemap entries, and the admin's
// redirects and media. Static pages built into dist/ always win over CMS slugs. Templates are built by src/build.py into dist/_tpl/.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CONFIG, esc } from './core.mjs';
import { open, homeId, homeMedia, homeRedirect, CLIENT_DIR } from './workspace.mjs';
import { existsSync } from 'node:fs';
import { renderMd, publicPost, readingMinutes, RESERVED, cmsHooks } from './cms.mjs';
cmsHooks.isStatic = p => { const q = join(CONFIG.siteDir, p.replace(/^\/+|\/+$/g, '')); return p === '/' || existsSync(join(q, 'index.html')) || existsSync(q + '.html'); };

let tplCache = null;
async function templates() {
  if (tplCache && Date.now() - tplCache.at < 60000) return tplCache;
  try {
    const dir = join(CONFIG.siteDir, '_tpl'), [article, page, meta] = await Promise.all(['article.html', 'page.html', 'meta.json'].map(f => readFile(join(dir, f), 'utf8')));
    tplCache = { at: Date.now(), article, page, meta: JSON.parse(meta) };
  } catch { tplCache = { at: Date.now(), article: null, page: null, meta: { index: false, base_url: '' } }; }
  return tplCache;
}
const trim = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n).replace(/\s\S*$/, '') + '.'; };
const stripMd = s => String(s).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*>_`-]/g, ' ');
const fill = (tpl, map) => tpl.replace(/ZZ[A-Z0-9]+ZZ/g, k => Object.hasOwn(map, k) ? map[k] : k);

/** Returns { html, status } for a CMS article (/insights/<slug>/) or page (/<slug>/), or null. */
export async function renderCms(pathname) {
  const id = homeId(); if (!id) return null;
  const m = pathname.match(/^\/insights\/([a-z0-9-]{1,80})\/?$/) || pathname.match(/^\/([a-z0-9-]{1,80})\/?$/); if (!m) return null;
  const isArticle = pathname.startsWith('/insights/'); if (!isArticle && RESERVED.has(m[1])) return null;
  const p = publicPost(open(id), m[1], isArticle ? 'post' : 'page'); if (!p) return null;
  const t = await templates(), tpl = isArticle ? t.article : t.page; if (!tpl) return null;
  const base = (t.meta.base_url || CONFIG.baseUrl || '').replace(/\/$/, ''), url = base + (isArticle ? '/insights/' : '/') + p.slug + '/';
  const title = esc(p.seo_title || p.title), desc = esc(trim(p.seo_desc || p.excerpt || stripMd(p.body), 160));
  const noindex = !t.meta.index || p.noindex;
  const ld = [{ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home', item: base + '/' }, ...(isArticle ? [{ '@type': 'ListItem', position: 2, name: 'Insights', item: base + '/insights/' }] : []), { '@type': 'ListItem', position: isArticle ? 3 : 2, name: p.title, item: url }] }];
  if (isArticle) ld.push({ '@context': 'https://schema.org', '@type': 'Article', headline: p.title, description: trim(p.seo_desc || p.excerpt || '', 160), datePublished: new Date(p.published_at).toISOString(), dateModified: new Date(p.updated_at).toISOString(), author: { '@type': 'Organization', name: 'Siyawat Consultancy' }, publisher: { '@type': 'Organization', name: 'Siyawat Consultancy' }, mainEntityOfPage: url });
  const jsonld = ld.map(o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`).join('');
  let html = fill(tpl, {
    ZZTITLEZZ: title, ZZDESCZZ: desc, ZZH1ZZ: esc(p.title), ZZBODYZZ: renderMd(p.body), ZZJSONLDZZ: jsonld,
    ZZMETAZZ: `${esc((p.category || 'insight').toUpperCase())} • ${readingMinutes(p.body)} MIN READ • SIYAWAT CONSULTANCY`,
    ZZSHORTZZ: p.excerpt ? `<aside class="short" aria-label="In short"><p class="label">In short</p><p class="lead">${esc(p.excerpt)}</p></aside>` : '',
    ZZROBOTSZZ: noindex ? '<meta name="robots" content="noindex, nofollow">' : '',
    ZZCANONZZ: base ? `<link rel="canonical" href="${esc(p.canonical || url)}">` : '', ZZOGURLZZ: base ? `<meta property="og:url" content="${esc(url)}">` : '',
  });
  if (p.og_image) { const abs = p.og_image.startsWith('/') ? base + p.og_image : p.og_image; const ea = esc(abs); html = html.replace(/(<meta property="og:image" content=")[^"]*(")/, (m, a, b) => a + ea + b).replace(/(<meta name="twitter:image" content=")[^"]*(")/, (m, a, b) => a + ea + b); }
  return { html, status: 200 };
}
/** Extra article cards for the /insights/ grid. */
export function insightCards() {
  const id = homeId(); if (!id) return '';
  return open(id).prepare("SELECT title,slug,excerpt,category,body FROM posts WHERE status='published' AND kind='post' AND noindex=0 ORDER BY published_at DESC LIMIT 60").all().map(p => {
    const cat = (p.category || 'insight').toUpperCase(), href = `/insights/${p.slug}/`;
    return `<div class="art-wrap" data-cat="${esc(cat)}"><article class="card art-card"><div class="art-body"><p class="data meta">${esc(cat)} • ${readingMinutes(p.body)} MIN READ</p><h3><a href="${href}">${esc(p.title)}</a></h3><p>${esc(trim(p.excerpt || stripMd(p.body), 160))}</p></div></article></div>`;
  }).join('');
}
export function sitemapExtra(base) {
  const id = homeId(); if (!id) return '';
  return open(id).prepare("SELECT slug,kind,updated_at FROM posts WHERE status='published' AND noindex=0").all().map(p => `<url><loc>${esc(base)}${p.kind === 'page' ? '/' : '/insights/'}${p.slug}/</loc><lastmod>${new Date(p.updated_at).toISOString().slice(0, 10)}</lastmod></url>`).join('');
}
export { homeMedia, homeRedirect };
