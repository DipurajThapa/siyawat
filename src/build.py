#!/usr/bin/env python3
"""Siyawat Consultancy site generator. One source of truth for header, footer, newsletter and sticky CTA.
Usage: python3 src/build.py --out dist [--static] [--no-backend] [--base-url https://example.com] [--index]
  --static      links end in index.html so the output opens from a folder or any static host
  --no-backend  forms say plainly that this build is not connected (hosted preview mode)
  --index       allow search engines (default is noindex while in staging)
"""
import argparse, hashlib, html, json, re, shutil, subprocess, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from content import *  # noqa

ROOT = Path(__file__).resolve().parents[1]
PUB = ROOT / 'public'
ap = argparse.ArgumentParser()
ap.add_argument('--out', default='dist'); ap.add_argument('--static', action='store_true')
ap.add_argument('--no-backend', action='store_true'); ap.add_argument('--base-url', default='')
ap.add_argument('--index', action='store_true')
A = ap.parse_args()
if A.index and not A.base_url: ap.error('--index needs --base-url (canonical, sitemap and share tags need the real address)')
OUT = ROOT / A.out
CONSENT_VERSION = '2026-12-11-v1'
BANNED = ['revolutionise', 'revolutionize', 'unlock', 'supercharge', 'seamless', 'cutting-edge', 'game-changing', 'transform your business']

def esc(s): return html.escape(str(s), quote=True)
def money(n): return f'{n:,}'
def lcf(x): return x if x[:2].isupper() else x[0].lower()+x[1:]
def lname(n): return n if n.startswith('AI') else n.lower()

_icon_cache = {}
def icon(name, cls='icon'):
    if name not in _icon_cache:
        raw = (PUB / 'assets' / 'icons' / f'{name}.svg').read_text()
        raw = re.sub(r'\s(width|height)="[^"]*"', '', raw)
        raw = raw.replace('fill="#1A1A1A"', 'fill="currentColor"')
        _icon_cache[name] = raw
    return _icon_cache[name].replace('<svg ', f'<svg class="{cls}" aria-hidden="true" focusable="false" ', 1)

# ---- asset pipeline: minify CSS/JS (esbuild when present), content-hash every asset URL for long-lived caching ----
def _esbuild():
    return shutil.which('esbuild') or next((x for x in ('/tmp/esb/node_modules/.bin/esbuild', str(ROOT / 'node_modules' / '.bin' / 'esbuild')) if Path(x).exists()), None)
def _minified(src, kind):
    data = src.read_bytes(); esb = _esbuild()
    if esb:
        r = subprocess.run([esb, f'--loader={kind}', '--minify', '--legal-comments=none'], input=data, capture_output=True)
        if r.returncode == 0 and r.stdout: return r.stdout
    print(f'note: esbuild not found, {src.name} shipped unminified')
    return data
BUILT = {'css/site.css': _minified(ROOT / 'src' / 'site.css', 'css'), 'js/site.js': _minified(ROOT / 'src' / 'site.js', 'js')}
_VER = {}
def _hash_css_urls(css):
    # fonts referenced from the stylesheet get the same ?v= hash as their <link rel=preload>, so each file downloads once
    def sub(m):
        f = PUB / 'assets' / 'fonts' / m.group(1)
        return f'url(../fonts/{m.group(1)}?v={hashlib.sha1(f.read_bytes()).hexdigest()[:8]})' if f.exists() else m.group(0)
    return re.sub(r'url\(\.\./fonts/([a-z0-9.-]+)\)', sub, css.decode()).encode()
BUILT['css/site.css'] = _hash_css_urls(BUILT['css/site.css'])
def ver(rel):
    if rel not in _VER:
        b = BUILT.get(rel)
        if b is None:
            f = PUB / 'assets' / rel; b = f.read_bytes() if f.exists() else b''
        _VER[rel] = hashlib.sha1(b).hexdigest()[:8] if b else ''
    return _VER[rel]

class Ctx:
    def __init__(self, route): self.route = route; self.depth = route.count('/')
    def pre(self): return '../' * self.depth
    def url(self, target):
        """Relative URL from this page to a route like 'services/marketing/' (optionally with ?query or #hash)."""
        m = re.match(r'^([^?#]*)(.*)$', target); path, tail = m.group(1), m.group(2)
        if path == '' and tail.startswith('#') and False: return tail
        base = self.pre() + path
        if path == '' : base = self.pre() or './'
        if A.static and (path == '' or path.endswith('/')): base = (self.pre() + path) + 'index.html'
        return base + tail
    def asset(self, p):
        v = ver(p)
        return self.pre() + 'assets/' + p + (f'?v={v}' if v else '')

def btn(c, label, target, kind='primary', arrow=True, extra=''):
    ic = icon('arrow_forward', 'icon icon-sm') if arrow else ''
    return f'<a class="btn btn-{kind}" href="{esc(c.url(target))}"{extra}>{esc(label)}{ic}</a>'
def tlink(c, label, target, extra=''):
    href = target if target.startswith('#') else c.url(target)  # same-page anchors stay on the page
    return f'<a class="tlink" href="{esc(href)}"{extra}>{esc(label)}</a>'
def tag(text): return f'<span class="tag">{esc(text)}</span>'
def eyebrow(num, text): return f'<p class="eyebrow">{esc(num)} / {esc(text.upper())}</p>'
def sec_head(num, label, title, lead=''):
    return f'<div class="sec-head"><div>{eyebrow(num, label)}<h2>{esc(title)}</h2></div>' + (f'<p class="lead">{esc(lead)}</p>' if lead else '') + '</div>'

NAV = [('Services', 'services/'), ('Solutions', 'solutions/'), ('Pricing', 'pricing/'), ('Insights', 'insights/'), ('About', 'about/'), ('Contact', 'contact/')]

def header(c, active):
    def link(n, t):
        cur = ' aria-current="page"' if (active == n) else ''
        return f'<a href="{esc(c.url(t))}"{cur}>{esc(n)}</a>'
    links = ''.join(link(n, t) for n, t in NAV)
    return f'''<header class="site-header" id="top"><div class="container nav-row">
<a class="brand" href="{esc(c.url(''))}" aria-label="Siyawat Consultancy, home"><img src="{c.asset('logos/siyawat-horizontal-primary.svg')}" width="180" height="57" alt="Siyawat Consultancy"></a>
<nav class="desktop-nav" aria-label="Primary">{links}</nav>
<div class="nav-actions"><a class="btn btn-primary btn-nav" href="{esc(c.url('book/?source=header'))}">Book a Call</a>
<button class="menu-toggle" type="button" aria-expanded="false" aria-controls="mobile-nav" aria-label="Open menu">{icon('menu','icon icon-menu')}{icon('close','icon icon-close')}</button></div></div>
<nav class="mobile-nav" id="mobile-nav" aria-label="Mobile" hidden><div class="container">{links}<a class="btn btn-primary" href="{esc(c.url('book/?source=menu'))}">Book a Call{icon('arrow_forward','icon icon-sm')}</a></div></nav></header>'''

def newsletter(c):
    return f'''<section class="newsletter" aria-labelledby="nl-h"><div class="container nl-grid">
<div>{eyebrow('NEWSLETTER','Free checklist')}<h2 id="nl-h">get the enquiry flow checklist.</h2>
<p class="lead">One page that shows where visitors drop out between your website and a qualified enquiry. It opens as a web page, so there is nothing to download. We email the link after you confirm your address, then send one practical note when a new insight is ready.</p></div>
<form class="form-card" data-newsletter novalidate>
<div class="field"><label for="nl-email">Work email</label><input id="nl-email" name="email" type="email" autocomplete="email" required placeholder="you@company.com"><p class="field-error" id="nl-email-err" role="alert" hidden></p></div>
<label class="check"><input type="checkbox" name="newsletterConsent" required><span>Send me the checklist and the Siyawat newsletter. I can unsubscribe at any time.</span></label>
<label class="check"><input type="checkbox" name="marketingConsent"><span>Optional: also send me occasional service updates and offers from Siyawat Consultancy.</span></label>
<div class="hp" aria-hidden="true"><label>Leave this field empty<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
<p class="micro">Two separate choices. You confirm by email first, and you can withdraw either choice later. Read the <a href="{esc(c.url('legal/privacy/'))}">privacy notice</a>.</p>
<button class="btn btn-primary" type="submit">Send the checklist{icon('arrow_forward','icon icon-sm')}</button>
<p class="form-status" role="status" aria-live="polite"></p></form></div></section>'''

def footer(c):
    svc = ''.join(f'<li><a href="{esc(c.url(f"services/{s["slug"]}/"))}">{esc(s["name"])}</a></li>' for s in SERVICES)
    ins = ''.join(f'<li><a href="{esc(c.url(f"insights/{a["slug"]}/"))}">{esc(a["title"])}</a></li>' for a in ARTICLES)
    legal = ''.join(f'<a href="{esc(c.url(f"legal/{k}/"))}">{esc(v[0])}</a>' for k, v in LEGAL.items())
    return f'''<footer class="site-footer"><div class="container">
<div class="foot-grid"><div class="foot-brand"><a href="{esc(c.url(''))}" aria-label="Siyawat Consultancy, home"><img src="{c.asset('logos/siyawat-stacked-reverse.svg')}" width="160" height="124" alt="Siyawat Consultancy" loading="lazy"></a>
<p>Digital, marketing and technology consultancy. Licensed in the UAE and based in Dubai.</p><ul class="foot-contact"><li class="fc-name">{esc(CONTACT['legal_name'])}</li><li class="fc-ar"><bdi lang="ar" dir="rtl">{esc(CONTACT['legal_name_ar'].replace('- ',' '))}</bdi></li><li>{esc(CONTACT['address'])}</li><li><a href="mailto:{esc(CONTACT['email'])}">{esc(CONTACT['email'])}</a></li><li><a href="tel:{esc(CONTACT['phone'].replace(' ',''))}">{esc(CONTACT['phone'])}</a> <span class="nb">(Dubai)</span></li><li><a href="tel:{esc(CONTACT['phone_india'].replace(' ',''))}">{esc(CONTACT['phone_india'])}</a> <span class="nb">(India)</span></li><li>Licence number: {esc(CONTACT['licence'])}</li></ul></div>
<div><p class="label">Services</p><ul>{svc}</ul></div>
<div><p class="label">Company</p><ul><li><a href="{esc(c.url('about/'))}">About</a></li><li><a href="{esc(c.url('process/'))}">Process</a></li><li><a href="{esc(c.url('work/'))}">Work</a></li><li><a href="{esc(c.url('pricing/'))}">Pricing</a></li><li><a href="{esc(c.url('contact/'))}">Contact</a></li></ul></div>
<div><p class="label">Insights</p><ul>{ins}<li><a href="{esc(c.url('insights/'))}">All insights</a></li></ul></div></div>
<div class="foot-legal">{legal}</div>
<div class="foot-bottom data"><span>© 2026 SIYAWAT CONSULTANCY • DUBAI, UAE</span>{'' if A.index else '<span>PREVIEW BUILD • LEGAL PAGES ARE DRAFTS, NOT APPROVED</span>'}</div></div></footer>'''

def trim_desc(d, n=160):
    d = ' '.join(str(d).split())
    if len(d) <= n: return d
    cut = d[:n].rsplit(' ', 1)[0].rstrip(',;:')
    return cut if cut.endswith('.') else cut + '.'

def sticky(c): return f'<div class="sticky-cta"><a class="btn btn-primary" href="{esc(c.url("book/?source=sticky"))}">Book a Call{icon("arrow_forward","icon icon-sm")}</a></div>'

def jsonld(c, route, title):
    org = {'@context': 'https://schema.org', '@type': 'Organization', 'name': 'Siyawat Consultancy',
           'description': 'Digital, marketing and technology consultancy based in Dubai, UAE.',
           'address': {'@type': 'PostalAddress', 'addressLocality': 'Dubai', 'addressCountry': 'AE'}}
    if A.base_url: org['url'] = A.base_url; org['logo'] = A.base_url + '/assets/logos/siyawat-monogram-512.png'
    out = [org]
    if route and A.base_url:
        crumbs = [('Home', A.base_url + '/')]
        parts = route.strip('/').split('/')
        for i, p in enumerate(parts[:-1]): crumbs.append((p.replace('-', ' ').title(), A.base_url + '/' + '/'.join(parts[:i + 1]) + '/'))
        crumbs.append((title, A.base_url + '/' + route))
        out.append({'@context': 'https://schema.org', '@type': 'BreadcrumbList', 'itemListElement': [{'@type': 'ListItem', 'position': i + 1, 'name': n, 'item': u} for i, (n, u) in enumerate(crumbs)]})
    return ''.join(f'<script type="application/ld+json">{json.dumps(o, ensure_ascii=False)}</script>' for o in out)

PAGES = []
def page(route, title, desc, body, active=None, noindex=False, sticky_bar=True, cls='', nl=True):
    c = Ctx(route)
    robots = '<meta name="robots" content="noindex, nofollow">' if (noindex or not A.index) else ''
    canon = f'<link rel="canonical" href="{esc(A.base_url + "/" + route)}">' if A.base_url else ''
    full_title = 'Siyawat Consultancy | ' + title if route == '' else f'{title} | Siyawat Consultancy'
    og_img = (A.base_url + '/assets/og-share.jpg') if A.base_url else ''
    main = body(c) if callable(body) else body
    lcp = getattr(c, 'lcp', None)
    lcp_tag = f'<link rel="preload" as="image" href="{lcp[1]}" imagesrcset="{lcp[0]} {lcp[4]}w, {lcp[1]} {lcp[2]}w" imagesizes="{lcp[3]}" fetchpriority="high">' if lcp else ''
    meta_backend = '<meta name="siyawat-backend" content="off">' if A.no_backend else ''
    html_doc = f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(full_title)}</title><meta name="description" content="{esc(trim_desc(desc))}">{robots}{canon}{meta_backend}
<meta name="theme-color" content="#F5F5F5"><meta property="og:type" content="website"><meta property="og:site_name" content="Siyawat Consultancy"><meta property="og:title" content="{esc(full_title)}"><meta property="og:description" content="{esc(desc)}">{f'<meta property="og:image" content="{esc(og_img)}">' if og_img else ''}<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="{esc(full_title)}"><meta name="twitter:description" content="{esc(desc)}">{f'<meta name="twitter:image" content="{esc(og_img)}">' if og_img else ''}{f'<meta property="og:url" content="{esc(A.base_url + "/" + route)}">' if A.base_url else ''}
<link rel="icon" type="image/png" sizes="32x32" href="{c.asset('logos/siyawat-monogram-32.png')}"><link rel="apple-touch-icon" href="{c.asset('logos/siyawat-monogram-180.png')}">
<link rel="preload" href="{c.asset('fonts/space-grotesk.woff2')}" as="font" type="font/woff2" crossorigin><link rel="preload" href="{c.asset('fonts/manrope.woff2')}" as="font" type="font/woff2" crossorigin>
{lcp_tag}<link rel="stylesheet" href="{c.asset('css/site.css')}">{jsonld(c, route, title)}</head>
<body class="{cls}"><a class="skip" href="#main">Skip to content</a>{header(c, active)}<main id="main">{main}</main>{newsletter(c) if nl else ''}{footer(c)}{sticky(c) if sticky_bar else ''}<script src="{c.asset('js/site.js')}" defer></script></body></html>'''
    PAGES.append((route, html_doc, title))

def crumbs(c, items):
    li = ''.join(f'<li><a href="{esc(c.url(t))}">{esc(n)}</a></li>' for n, t in items)
    return f'<nav class="crumbs" aria-label="Breadcrumb"><ol>{li}</ol></nav>'

def cta_band(c, heading='let\'s simplify your next move.', text='Request a call or send a short brief. We reply with a suggested next step, with no obligation.', service='', source='cta'):
    q = f'book/?source={source}' + (f'&service={service}' if service else '')
    return f'''<section class="section band"><div class="container cta-grid"><div><h2 class="display">{esc(heading)}</h2><p class="lead">{esc(text)}</p>{btn(c,'Book a Call',q)}</div>
<div class="cta-circle" aria-hidden="true">{icon('handshake','icon icon-xl')}</div></div></section>'''

def photo(c, name, alt, w, h, cls='', eager=False, sizes='(max-width: 860px) 90vw, 560px'):
    return (f'<img class="{cls}" src="{c.asset(f"img/{name}-full.webp")}" srcset="{c.asset(f"img/{name}-640.webp")} 640w, {c.asset(f"img/{name}-full.webp")} {w}w" sizes="{sizes}" width="{w}" height="{h}" alt="{esc(alt)}" '
            + ('fetchpriority="high"' if eager else 'loading="lazy" decoding="async"') + '>')

import json as _json
CREATIVE = _json.loads((PUB / 'assets' / 'img' / 'creative-manifest.json').read_text())
def cimg(c, slug, alt, cls='', eager=False, sizes='(max-width: 860px) 90vw, 520px'):
    w, h, sw = CREATIVE[slug]
    if eager: c.lcp = (c.asset(f"img/creative-{slug}-640.webp"), c.asset(f"img/creative-{slug}-full.webp"), w, sizes, sw)
    return (f'<img class="{cls}" src="{c.asset(f"img/creative-{slug}-full.webp")}" srcset="{c.asset(f"img/creative-{slug}-640.webp")} {sw}w, {c.asset(f"img/creative-{slug}-full.webp")} {w}w" sizes="{sizes}" width="{w}" height="{h}" alt="{esc(alt)}" '
            + ('fetchpriority="high"' if eager else 'loading="lazy" decoding="async"') + '>')
SVC_IMG = {'marketing': ('marketing', 'Illustrative black and white photograph of an open notebook and pen beside a mustard circle'),
 'lead-generation': ('leadgen', 'Illustrative black and white photograph of a person working at a desk beside a window, inside a mustard circle'),
 'branding': ('branding', 'Illustrative black and white photograph of paper colour swatches and a ruler, with a mustard circle'),
 'websites': ('websites', 'Illustrative black and white photograph of hands on a keyboard above wireframe sketches, with a mustard circle'),
 'software': ('software', 'Illustrative black and white photograph of a person working on a laptop, inside a mustard circle'),
 'ai-automation': ('automation', 'Illustrative black and white photograph of a modern concrete building in front of a mustard circle')}

WIDE = {'software': ('wide-software', 'Siyawat Consultancy banner for SaaS engineering: ship faster, scale clean'),
 'branding': ('wide-branding', 'Siyawat Consultancy banner for branding and digital presence: design with intent')}
def svc_banner(c, slug):
    if slug not in WIDE: return ''
    k, alt = WIDE[slug]
    return f'<section class="svc-band"><div class="container">{cimg(c, k, alt, "svc-band-img", False, "(max-width: 1160px) 94vw, 1100px")}</div></section>'

def from_price(s): return f'AED {money(s["tiers"][0][1])}'

# ---------------- HOME ----------------
def home(c):
    probs = ''.join(f'<li><a class="prob" href="{esc(c.url("solutions/#story-"+st["key"]))}"><span class="num data">0{i+1}</span><span class="prob-t">{esc(st["title"])}</span><span class="prob-go">{icon("arrow_forward","icon icon-sm")}</span></a></li>' for i, st in enumerate(STORIES))
    cards = ''.join(f'''<article class="card svc-card"><div class="svc-ic">{icon(s["icon"],"icon icon-lg")}</div><h3>{esc(s["name"])}</h3><p>{esc(s["short"])}</p><p class="gain"><span class="label">What you get</span>{esc(s["outcome"])}</p>
<a class="tlink" href="{esc(c.url(f'services/{s["slug"]}/'))}">Explore {esc(lname(s["name"]))}</a></article>''' for s in SERVICES)
    steps = ''.join(f'<li><span class="data num">0{i+1}</span><h3>{esc(n)}</h3><p>{esc(d)}</p></li>' for i, (n, d, _) in enumerate(PHASES))
    prices = ''.join(f'<li><a href="{esc(c.url("pricing/#"+s["slug"]))}"><span>{esc(s["name"])}</span><span class="data">FROM {from_price(s)} • {esc(s["unit"].upper())}</span></a></li>' for s in SERVICES)
    arts = ''.join(article_card(c, a) for a in ARTICLES[:3])
    hero_chips = ''.join(f'<li><a href="{esc(c.url("services/"+s["slug"]+"/"))}">{esc(s["name"])}</a></li>' for s in SERVICES)
    return f'''
<section class="hero"><div class="container hero-grid"><div class="hero-copy">{tag('STRATEGY, SIMPLIFIED • UAE AND INDIA')}
<h1 class="display-hero">turn visitors into qualified enquiries.</h1>
<p class="lead">Marketing, websites, branding, software and AI automation from one accountable team in Dubai. Start with a three-question finder, or see exact scopes and prices.</p>
<div class="btn-row">{btn(c,'Book a Call','book/?source=hero')}{btn(c,'Find your starting point','solutions/#finder','secondary',False)}</div>
<ul class="chips hero-chips" aria-label="Services">{hero_chips}</ul></div>
<div class="hero-art">{cimg(c,'home-hero','Illustrative black and white photograph of a glass office building in front of a mustard circle','hero-photo hero-bleed',True,'(max-width: 860px) 100vw, 720px')}</div></div></section>
<section class="proof"><div class="container proof-grid">
<div><p class="stat">6</p><p class="label">Services under one accountable team</p></div>
<div><p class="stat">UAE</p><p class="label">Licensed and based in Dubai</p></div>
<div><p class="stat">3</p><p class="label">Clear scope levels for every service</p></div>
<div><p class="stat">1</p><p class="label">Written proposal before any work starts</p></div></div></section>
<section class="section"><div class="container">{sec_head('01','Start here','start with the problem.','Pick the sentence that sounds like your week. Each one leads to the service that fits, and to what happens first.')}
<ul class="prob-list">{probs}</ul><p class="after-list">{tlink(c,'Not sure? Answer three questions','solutions/#finder')}</p></div></section>
<section class="section section-white"><div class="container">{sec_head('02','Services','services built around outcomes.','Six services, each with its own page for deliverables, exclusions and indicative prices.')}
<div class="svc-grid">{cards}</div></div></section>
<section class="section section-dark"><div class="container">{sec_head('03','Approach','from plan to proof.','Four steps. You know what is included, and who decides what, before work begins.')}
<ol class="steps">{steps}</ol><p class="after-list">{tlink(c,'See the full process','process/')}</p></div></section>
<section class="section"><div class="container pricing-gate"><div><div>{eyebrow('04','Pricing')}<h2>see the scope before you ask.</h2></div>
<p class="lead">Every service has Basic, Standard and Advanced scopes with exclusions listed. Figures are indicative starting points, confirmed in a written proposal.</p>
<ul class="price-list">{prices}</ul><p class="after-list">{tlink(c,'Compare every scope','pricing/')}</p></div>
<div class="gate-art">{cimg(c,'collab','Illustrative black and white photograph of two colleagues reviewing a document, inside a mustard circle','gate-photo',False,'(max-width: 860px) 80vw, 480px')}</div></div></section>
<section class="section section-white"><div class="container">{sec_head('05','Insights','clarity, one idea at a time.','Short guides for owners who are deciding what to fix first.')}
<div class="art-grid">{arts}</div><p class="after-list">{tlink(c,'All insights','insights/')}</p></div></section>
{cta_band(c)}'''

def article_card(c, a):
    return f'''<article class="card art-card"><a class="art-img" href="{esc(c.url(f'insights/{a["slug"]}/'))}" tabindex="-1" aria-hidden="true">{cimg(c,a["photo"],"","art-photo",False,"(max-width: 860px) 90vw, 400px")}</a>
<div class="art-body"><p class="data meta">{esc(a["cat"])} • {a["mins"]} MIN READ</p><h3><a href="{esc(c.url(f'insights/{a["slug"]}/'))}">{esc(a["title"])}</a></h3><p>{esc(a["answer"])}</p></div></article>'''

page('', 'Strategy, simplified', 'Siyawat Consultancy helps organisations in the UAE and India turn marketing, websites and AI into a steady flow of qualified enquiries.', home, 'Home')

# ---------------- SERVICES ----------------
def services_index(c):
    rows = ''.join(f'<tr><th scope="row"><a href="{esc(c.url(f"services/{s["slug"]}/"))}">{esc(s["name"])}</a></th><td>{esc(s["unit_note"])}</td><td class="data">{from_price(s)} {esc(s["unit"]).upper()}</td><td>{esc(s["who"][0])}</td></tr>' for s in SERVICES)
    cards = ''.join(f'''<article class="card svc-card"><div class="svc-thumb">{cimg(c,SVC_IMG[s["slug"]][0],"","svc-thumb-img",False,"(max-width: 860px) 90vw, 380px")}</div><div class="svc-ic">{icon(s["icon"],"icon icon-lg")}</div><h3>{esc(s["name"])}</h3><p>{esc(s["short"])}</p><p class="data price-from">FROM {from_price(s)} • {esc(s["unit"].upper())}</p>
<a class="tlink" href="{esc(c.url(f'services/{s["slug"]}/'))}">Explore {esc(lname(s["name"]))}</a></article>''' for s in SERVICES)
    return f'''<section class="page-hero"><div class="container">{crumbs(c,[('Home','')])}{tag('SERVICES')}<h1>services built around outcomes.</h1>
<p class="lead">Six services, one accountable team. Each page lists what you get, what is not included and the indicative price, so you can decide before you call.</p>
<div class="btn-row">{btn(c,'Book a Call','book/?source=services')}{tlink(c,'Not sure which one? Start here','solutions/#finder')}</div></div></section>
<section class="section section-white"><div class="container"><div class="svc-grid">{cards}</div></div></section>
<section class="section"><div class="container">{sec_head('01','Compare','how the services are priced.','Retainers repeat monthly. Setups and projects are one-off. Third-party costs such as advertising, hosting and licences are always separate.')}
<div class="table-wrap" tabindex="0" role="region" aria-label="Services comparison table"><table class="table"><caption class="sr-only">Services, type and indicative starting price</caption><thead><tr><th scope="col">Service</th><th scope="col">Type</th><th scope="col">Indicative from</th><th scope="col">Often right for</th></tr></thead><tbody>{rows}</tbody></table></div></div></section>
{cta_band(c)}'''
page('services/', 'Services', 'Marketing, lead generation, branding, websites, software and AI automation from Siyawat Consultancy, with scope, exclusions and indicative prices.', services_index, 'Services')

def service_page(s):
    def f(c):
        li = lambda xs: ''.join(f'<li>{esc(x)}</li>' for x in xs)
        steps = ''.join(f'<li><span class="data num">0{i+1}</span><h3>{esc(n)}</h3><p>{esc(d)}</p></li>' for i, (n, d) in enumerate(s['how']))
        tiers = ''.join(f'''<article class="card tier"><p class="label">{esc(n)}</p><p class="price">AED {money(p)}</p><p class="data">{esc(s["unit"]).upper()} • EXCL. VAT</p><p>{esc(d)}</p>{btn(c,"Request this proposal",f"contact/?service={s['slug']}&tier={n.lower()}&source=service-{s['slug']}","secondary",False)}</article>''' for n, p, d in s['tiers'])
        faq = ''.join(f'<details><summary>{esc(q)}</summary><p>{esc(a)}</p></details>' for q, a in s['faq'])
        rel = ''.join(f'<article class="card svc-card"><div class="svc-ic">{icon(SV[r]["icon"],"icon icon-lg")}</div><h3>{esc(SV[r]["name"])}</h3><p>{esc(SV[r]["short"])}</p><a class="tlink" href="{esc(c.url(f"services/{r}/"))}">Explore {esc(lname(SV[r]["name"]))}</a></article>' for r in s['related'])
        idx = [x['slug'] for x in SERVICES].index(s['slug']) + 1
        return f'''<section class="page-hero"><div class="container hero-grid service-hero"><div>{crumbs(c,[('Home',''),('Services','services/')])}{tag(f'SERVICE • 0{idx}')}<h1>{esc(s["name"])}</h1>
<p class="lead">{esc(s["short"])}</p><p class="gain gain-lead"><span class="label">What you get</span>{esc(s["outcome"])}</p>
<div class="btn-row">{btn(c,'Book a Call',f'book/?service={s["slug"]}&source=service-{s["slug"]}')}{tlink(c,'See the packages','#packages')}</div></div>
<div class="svc-art">{cimg(c,SVC_IMG[s['slug']][0],SVC_IMG[s['slug']][1],'svc-photo',True,'(max-width: 860px) 90vw, 480px')}</div></div></section>
{svc_banner(c, s['slug'])}<section class="section section-white"><div class="container two-col"><div>{eyebrow('01','Who it suits')}<h2>{esc(s["tagline"])}</h2></div><ul class="list">{li(s["who"])}</ul></div></section>
<section class="section"><div class="container three-col"><div><h3>What you get</h3><ul class="list list-check">{li(s["includes"])}</ul></div>
<div><h3>Not included</h3><ul class="list list-out">{li(s["excludes"])}</ul></div><div><h3>What we need from you</h3><ul class="list">{li(s["inputs"])}</ul></div></div></section>
<section class="section section-white"><div class="container">{sec_head('02','How it runs','how the work runs.')}<ol class="steps steps-light">{steps}</ol></div></section>
<section class="section" id="packages"><div class="container">{sec_head('03','Indicative packages',f'{lname(s["name"])} packages.','Proposed starting points in AED, excluding VAT. They are not approved offers or checkout prices. A written proposal confirms scope and cost.')}
<div class="tier-grid">{tiers}</div><p class="micro note">{esc(s["unit_note"])}. Third-party costs such as media, hosting, licences and API usage are quoted separately.</p></div></section>
<section class="section section-white"><div class="container two-col"><div>{eyebrow('04','Questions')}<h2>before you decide.</h2></div><div class="faq">{faq}</div></div></section>
<section class="section"><div class="container">{sec_head('05','Often paired with','services that work well alongside.')}<div class="svc-grid svc-grid-2">{rel}</div></div></section>
{cta_band(c,service=s["slug"],source="service-end")}'''
    return f

for s in SERVICES:
    page(f'services/{s["slug"]}/', s['name'], f'{s["name"]} from Siyawat Consultancy. {s["short"]} See what is included, what is not, and indicative pricing.', service_page(s), 'Services')

# ---------------- SOLUTIONS ----------------
def solutions(c):
    finder_from = json.dumps({s['slug']: f"From {from_price(s)} {s['unit']}, excluding VAT" for s in SERVICES})
    goals = ''.join(f'<li><a href="{esc(c.url("services/"+g[2]+"/") if g[2] else c.url("book/?source=finder"))}">{esc(g[1])}</a></li>' for g in FINDER_GOALS)
    rail = ''.join(f'<li><a href="#story-{st["key"]}" data-story="{st["key"]}"><span class="data">0{i+1}</span>{esc(st["title"])}</a></li>' for i, st in enumerate(STORIES))
    steps = ''
    for i, st in enumerate(STORIES):
        sv, al = SV[st['service']], SV[st['alt']]
        steps += f'''<article class="story-step" id="story-{st["key"]}" data-story="{st["key"]}" aria-labelledby="h-{st["key"]}">{eyebrow(f"0{i+1}","Problem")}<h2 id="h-{st["key"]}">{esc(st["title"])}</h2>
<dl class="story-facts"><div><dt class="label">Usually behind it</dt><dd>{esc(st["cause"])}</dd></div><div><dt class="label">What we do first</dt><dd>{esc(st["first"])}</dd></div><div><dt class="label">What you have afterwards</dt><dd>{esc(st["after"])}</dd></div></dl>
<div class="btn-row">{btn(c,f"Explore {lname(sv['name'])}",f"services/{sv['slug']}/","secondary")}{tlink(c,'Talk to us about this',f"book/?service={sv['slug']}&source=solutions-{st['key']}")}</div>
<p class="micro">Also worth a look: <a href="{esc(c.url(f'services/{al["slug"]}/'))}">{esc(al["name"])}</a>.</p></article>'''
    return f'''<section class="page-hero"><div class="container">{crumbs(c,[('Home','')])}{tag('SOLUTIONS')}<h1>start with the problem.</h1>
<p class="lead">You do not need to know the service name. Answer three questions for a suggested starting point, or scroll through the six problems we see most often.</p></div></section>
<section class="section section-white finder-sec" id="finder"><div class="container finder-grid"><div>{eyebrow('01','Find your starting point')}<h2>three questions. one suggested next step.</h2>
<p class="lead">The suggestion follows fixed rules, not a hidden model. You can ignore it and browse any service.</p></div>
<div class="form-card" data-finder data-from="{esc(finder_from)}" aria-live="polite"><noscript><p>JavaScript is off. Choose a goal to open the matching service:</p><ul class="list">{goals}</ul></noscript></div></div></section>
<section class="section story" id="stories"><div class="container"><div class="story-grid"><aside class="story-rail" aria-label="Problems"><p class="label">Six common problems</p><ol>{rail}</ol></aside><div class="story-steps">{steps}</div></div></div></section>
{cta_band(c,'still not sure? talk it through.','Describe the situation in a few lines. We will suggest a first step, even if that step is not one of our services.',source='solutions')}'''
page('solutions/', 'Solutions', 'Start with the business problem. Answer three questions or scroll six common problems to find the Siyawat service that fits.', solutions, 'Solutions')

# ---------------- PRICING ----------------
def pricing(c):
    chips = ''.join(f'<li><a href="#{s["slug"]}">{esc(s["name"])}</a></li>' for s in SERVICES)
    blocks = ''
    for s in SERVICES:
        tiers = ''.join(f'''<article class="card tier"><p class="label">{esc(n)}</p><p class="price">AED {money(p)}</p><p class="data">{esc(s["unit"]).upper()} • EXCL. VAT</p><p>{esc(d)}</p>{btn(c,"Request this proposal",f"contact/?service={s['slug']}&tier={n.lower()}&source=pricing","secondary",False)}</article>''' for n, p, d in s['tiers'])
        blocks += f'''<section class="price-block" id="{s["slug"]}" aria-labelledby="p-{s["slug"]}"><div class="price-head"><div class="svc-ic">{icon(s["icon"],"icon icon-lg")}</div><div><h2 id="p-{s["slug"]}">{esc(s["name"])}</h2><p class="data">{esc(s["unit_note"]).upper()}</p></div>{tlink(c,'Scope and exclusions',f'services/{s["slug"]}/')}</div>
<div class="tier-grid">{tiers}</div><p class="micro note"><strong>Not included:</strong> {esc("; ".join(lcf(x) for x in s["excludes"]))}.</p></section>'''
    return f'''<section class="page-hero"><div class="container">{crumbs(c,[('Home','')])}{tag('PRICING')}<h1>choose a scope. confirm the price.</h1>
<p class="lead">Three levels for every service, with exclusions shown. Pick the closest one and we confirm the exact price in a written proposal.</p>
<div class="card example"><p class="label">Worked example, illustrative only</p><p>A Standard website at AED 9,000 once, plus Basic marketing at AED 1,500 per month, adds up to AED 10,500 in month one and AED 1,500 in each month after. Advertising spend, hosting and licences are extra, and the written proposal fixes every figure before work starts.</p></div>
<div class="notice" role="note"><strong>Indicative proposals.</strong> These figures are planning starting points in AED, excluding VAT. They are not approved offers, and nothing on this site takes payment.</div>
<ul class="chips" aria-label="Jump to a service">{chips}</ul></div></section>
<section class="section section-white"><div class="container">{blocks}</div></section>
<section class="section"><div class="container two-col"><div>{eyebrow('01','Assumptions')}<h2>what every price assumes.</h2></div><ul class="list">
<li>Prices are in AED and exclude VAT and other taxes.</li><li>Advertising spend, hosting, licences, API usage and other third-party costs are separate and need your approval.</li>
<li>We confirm scope, deliverables, review rounds and timing in a written proposal before work starts.</li><li>Anything outside the listed scopes, such as bespoke software or automation, is priced after discovery.</li><li>No outcome is guaranteed unless the signed agreement says so.</li></ul></div></section>
{cta_band(c,'unsure which level fits?','Tell us what you want to change. We recommend the smallest scope that does the job.',source='pricing')}'''
page('pricing/', 'Pricing', 'Indicative Basic, Standard and Advanced scopes in AED for marketing, lead generation, branding, websites, software and AI services. Proposals only.', pricing, 'Pricing')

# ---------------- INSIGHTS ----------------
def insights(c):
    f = ARTICLES[0]
    cats = sorted({a['cat'] for a in ARTICLES})
    chips = '<li><button class="chip is-on" type="button" data-cat="ALL" aria-pressed="true">All</button></li>' + ''.join(f'<li><button class="chip" type="button" data-cat="{esc(k)}" aria-pressed="false">{esc(k.title())}</button></li>' for k in cats)
    grid = ''.join(f'<div class="art-wrap" data-cat="{esc(a["cat"])}">{article_card(c,a)}</div>' for a in ARTICLES[1:])
    return f'''<section class="page-hero"><div class="container">{crumbs(c,[('Home','')])}{tag('INSIGHTS')}<h1>clarity, one idea at a time.</h1>
<p class="lead">Short, practical guides for owners deciding what to fix first. Each one ends with a checklist you can use today.</p></div></section>
<section class="section section-white"><div class="container"><article class="feature"><div class="feature-copy"><p class="data meta">{esc(f["cat"])} • {f["mins"]} MIN READ</p><h2><a href="{esc(c.url(f'insights/{f["slug"]}/'))}">{esc(f["title"])}</a></h2><p class="lead">{esc(f["answer"])}</p>{btn(c,'Read the insight',f'insights/{f["slug"]}/','secondary')}</div>
<div class="feature-art">{cimg(c,f["photo"],"","feature-photo",False,"(max-width: 860px) 90vw, 520px")}</div></article></div></section>
<section class="section"><div class="container"><ul class="chips" aria-label="Filter by category">{chips}</ul><div class="art-grid" data-filter-grid>{grid}<!--CMS-POSTS--></div></div></section>
{cta_band(c,'want this applied to your business?','Book a call and bring one problem. We will tell you which of these checks matters most.',source='insights')}'''
page('insights/', 'Insights', 'Practical guides on websites, lead quality, automation and choosing an agency, from Siyawat Consultancy.', insights, 'Insights')

NEXT = {'choosing-agency': ('want a second opinion on a proposal?', 'Book a call and bring the proposals you are comparing. We will show you which deliverables to ask each provider to name.')}
def article_page(a):
    def f(c):
        sv = SV[a['service']]
        body = ''.join(f'<h2>{esc(h)}</h2><p>{esc(p)}</p>' for h, p in a['sections'])
        chk = ''.join(f'<li>{esc(x)}</li>' for x in a['checklist'])
        others = ''.join(article_card(c, o) for o in ARTICLES if o['slug'] != a['slug'])[:0]
        rel = ''.join(article_card(c, o) for o in [x for x in ARTICLES if x['slug'] != a['slug']][:2])
        return f'''<article><header class="art-hero"><div class="container">{crumbs(c,[('Home',''),('Insights','insights/')])}<p class="data meta">{esc(a["cat"])} • {a["mins"]} MIN READ • SIYAWAT CONSULTANCY</p><h1>{esc(a["title"])}</h1></div></header>
<div class="container reading"><aside class="short" aria-label="In short"><p class="label">In short</p><p class="lead">{esc(a["answer"])}</p></aside>{body}
<div class="check-box"><h2>The checklist</h2><ul class="list list-check">{chk}</ul></div>
<aside class="next-card"><p class="label">Next step</p><h2>{esc(NEXT.get(a['slug'],('want this checked on your site?',''))[0])}</h2><p>{esc(NEXT[a['slug']][1]) if a['slug'] in NEXT else 'Book a call about '+esc(lname(sv['name']))+'. Bring one example and we will tell you what we would fix first.'}</p>{btn(c,'Book a Call',f'book/?service={sv["slug"]}&source=insight-{a["slug"]}')}</aside></div></article>
<section class="section section-white"><div class="container">{sec_head('01','Keep reading','more insights.')}<div class="art-grid art-grid-2">{rel}</div></div></section>'''
    return f
for a in ARTICLES:
    page(f'insights/{a["slug"]}/', a['title'], a['answer'], article_page(a), 'Insights')

# ---------------- ABOUT / PROCESS / WORK ----------------
def about(c):
    pr = [('Plain scope','Every proposal lists deliverables, exclusions, review rounds and who approves what.'),('Honest limits','We do not guarantee sales, rankings or lead volumes. We agree what we deliver and how we report it.'),('People stay in charge','Where AI is involved, a person reviews anything that affects accuracy, privacy or customers.'),('One accountable team','Strategy, build and growth sit with one team, so nothing falls between suppliers.')]
    cards = ''.join(f'<article class="card"><h3>{esc(t)}</h3><p>{esc(d)}</p></article>' for t, d in pr)
    return f'''<section class="page-hero"><div class="container hero-grid"><div>{crumbs(c,[('Home','')])}{tag('ABOUT')}<h1>a consultancy built on clear decisions.</h1>
<p class="lead">Siyawat Consultancy is a UAE-licensed digital, marketing and technology consultancy based in Dubai. We help organisations adopt digital, software and AI products that produce measurable outcomes.</p>{btn(c,'Book a Call','book/?source=about')}</div>
<div class="hero-art">{cimg(c,'brand-system','Illustrative black and white photograph of a brand guidelines book in a mustard circle','hero-photo',True,'(max-width: 860px) 80vw, 480px')}</div></div></section>
<section class="section section-white"><div class="container two-col"><div>{eyebrow('01','What we do')}<h2>strategy, build and growth from one team.</h2></div>
<div class="prose"><p>We work with owners and leadership teams in real estate, hospitality, construction, marketing, IT and software, and multinational operations. Our work covers marketing, lead generation, branding, websites, custom software and AI automation.</p>
<p>We serve clients in the UAE and India, and welcome enquiries from Europe and the USA. We do not claim offices outside the UAE.</p></div></div></section>
<section class="section"><div class="container two-col founder"><div class="founder-art">{cimg(c,'founder','Portrait of Dipuraj Thapa, founder of Siyawat Consultancy','founder-photo',False,'(max-width: 860px) 70vw, 340px')}</div><div class="prose">{eyebrow('02','The founder')}<h2>talk to the person who scopes the work.</h2><p>Dipuraj Thapa founded Siyawat Consultancy and leads it. Book a 30 minute call to talk through your goals, your timeline and the next step.</p><div class="btn-row">{btn(c,'Book a Call','book/?source=about-founder')}</div></div></div></section>
<section class="section section-white"><div class="container">{sec_head('03','Principles','how we work.')}<div class="svc-grid svc-grid-4">{cards}</div></div></section>
<section class="section section-white"><div class="container two-col"><div>{eyebrow('04','Honesty')}<h2>what you will not see here.</h2></div><div class="prose"><p>You will not see client logos, testimonials or results on this site until each one is approved by the client and can be checked. When they are ready, they will appear on the {tlink(c,'Work page','work/')}.</p><p>Team profiles are added when each person has approved their own. The founder portrait is a real photograph. Other imagery on this site is illustrative.</p></div></div></section>
{cta_band(c,source='about')}'''
page('about/', 'About', 'Siyawat Consultancy is a UAE-licensed digital, marketing and technology consultancy based in Dubai. See how we work and what we promise.', about, 'About')

def process(c):
    ph = ''.join(f'''<article class="phase"><span class="data num">0{i+1}</span><div><h2>{esc(n)}</h2><p class="lead">{esc(d)}</p><p class="data">{esc(x).upper()}</p></div></article>''' for i, (n, d, x) in enumerate(PHASES))
    faq = [('How long does a project take?','It depends on scope and on how quickly inputs and approvals arrive. The proposal gives a timeline measured from the day we have everything we need.'),('What is the difference between a project and a retainer?','A project has a fixed scope and an end. A retainer is a monthly agreement for ongoing work with set deliverables.'),('Do I have to commit to a call before I see a price?','No. Indicative prices are on the pricing page. A call helps us confirm scope, but you can also send a written brief.')]
    fq = ''.join(f'<details><summary>{esc(q)}</summary><p>{esc(a)}</p></details>' for q, a in faq)
    return f'''<section class="page-hero"><div class="container hero-grid"><div>{crumbs(c,[('Home','')])}{tag('PROCESS')}<h1>know what happens next.</h1><p class="lead">From first message to handover, you can see each step, what we need from you and what you receive.</p>{btn(c,'Book a Call','book/?source=process')}</div>
<div class="svc-art">{cimg(c,'engineering','Illustrative black and white photograph of two colleagues reviewing a process diagram on a screen, in front of a mustard circle','svc-photo',True,'(max-width: 860px) 90vw, 480px')}</div></div></section>
<section class="section section-white"><div class="container phases">{ph}</div></section>
<section class="section"><div class="container two-col"><div>{eyebrow('01','Questions')}<h2>process questions.</h2></div><div class="faq">{fq}</div></div></section>{cta_band(c,source='process')}'''
page('process/', 'Process', 'How Siyawat Consultancy scopes, delivers and hands over projects: diagnose, design, deploy and grow.', process, 'Process')

def work(c):
    items = [('The problem','What the client wanted to change, in their words.'),('The scope','What we agreed to do and what we did not.'),('The work','Deliverables and decisions, with examples we are allowed to show.'),('The result','Measured outcomes with their source, or a plain statement that none were measured.')]
    li = ''.join(f'<li><h3>{esc(t)}</h3><p>{esc(d)}</p></li>' for t, d in items)
    return f'''<section class="page-hero"><div class="container">{crumbs(c,[('Home','')])}{tag('WORK')}<h1>proof, when it is ready.</h1><p class="lead">There are no published case studies yet. We will not invent any. Each one goes live only after the client approves it and we can show where the numbers come from.</p>{btn(c,'Book a Call','book/?source=work')}</div></section>
<section class="section section-white"><div class="container">{sec_head('01','Our standard','what every case study will include.')}<ol class="steps steps-light">{li}</ol></div></section>
<section class="section"><div class="container two-col"><div>{eyebrow('02','Meanwhile')}<h2>how to judge us today.</h2></div><div class="prose"><p>Read the {tlink(c,'process','process/')}, compare the {tlink(c,'scopes and exclusions','pricing/')} and ask for a written proposal. If you want to speak to a past client, ask us during the call and we will tell you honestly whether that is possible.</p></div></div></section>{cta_band(c,source='work')}'''
page('work/', 'Work', 'Siyawat Consultancy publishes case studies only after client approval. See what each one will include.', work, None)

# ---------------- CONTACT ----------------
def contact_note():
    k = CONTACT; bits = []
    if k['whatsapp']: bits.append(f"WhatsApp {esc(k['whatsapp'])}")
    if k['phone']: bits.append(f"phone {esc(k['phone'])} (Dubai) or {esc(k['phone_india'])} (India)")
    if k['email']: bits.append(f"email {esc(k['email'])}")
    lic = f" Licence number {esc(k['licence'])}." if k['licence'] else ''
    if bits: return 'You can also reach us by ' + ', '.join(bits) + '.' + lic
    return 'This form is the fastest route to us. Direct contact details will be added here once they are verified.'

def contact(c):
    opt = lambda items: ''.join(f'<option value="{esc(v)}">{esc(l)}</option>' for v, l in items)
    svc = opt([('', 'Choose a service')] + [(s['slug'], s['name']) for s in SERVICES] + [('unsure', 'Not sure yet')])
    return f'''<section class="page-hero contact-hero"><div class="container contact-grid"><div>{crumbs(c,[('Home','')])}{tag('SEND A BRIEF')}<h1>let's simplify your next move.</h1>
<p class="lead">Prefer to write? Tell us what you want to change, and we reply by email within 24 hours with a suggested next step: a short call, a written proposal, or honest advice that you do not need us yet. Prefer to talk? {tlink(c,'Book a 30 minute call','book/?source=contact')}.</p>
<ol class="steps steps-mini"><li><span class="data num">01</span><div><h3>You send two short steps</h3><p>Who you are and what you need.</p></div></li><li><span class="data num">02</span><div><h3>We read and suggest a next step</h3><p>No pressure and no automatic sales sequence.</p></div></li><li><span class="data num">03</span><div><h3>You decide</h3><p>Proceed, adjust the scope, or walk away.</p></div></li></ol>
<p class="micro note">{contact_note()} Please do not send passwords or financial details.</p></div>
<form class="form-card lead-form" data-lead novalidate aria-labelledby="lf-h"><h2 id="lf-h" class="h3">send your brief</h2><p class="data step-ind" data-step-ind>STEP 1 OF 2</p>
<div class="step" data-step="1"><div class="field"><label for="lf-name">Your name</label><input id="lf-name" type="text" name="name" autocomplete="name" required maxlength="120"><p class="field-error" role="alert" hidden></p></div>
<div class="field"><label for="lf-email">Work email</label><input id="lf-email" name="email" type="email" autocomplete="email" required maxlength="254"><p class="field-error" role="alert" hidden></p></div>
<div class="field"><label for="lf-service">What do you need?</label><select id="lf-service" name="service" required>{svc}</select><p class="field-error" role="alert" hidden></p></div>
<button class="btn btn-primary" type="button" data-next>Continue{icon('arrow_forward','icon icon-sm')}</button></div>
<div class="step" data-step="2" hidden><div class="field"><label for="lf-message">What would you like to change?</label><textarea id="lf-message" name="message" rows="5" required minlength="20" maxlength="2500" placeholder="A few lines is enough. What is not working, and what would better look like?"></textarea><p class="micro" data-count aria-live="off">0 of 2,500 characters. At least 20 are needed.</p><p class="field-error" role="alert" hidden></p></div>
<p class="micro prefill-note" data-prefill-note hidden>We filled in what you chose earlier. Change anything that is not right.</p>
<div class="row2"><div class="field"><label for="lf-company">Company <span class="opt">optional</span></label><input id="lf-company" type="text" name="company" autocomplete="organization" maxlength="160"></div>
<div class="field"><label for="lf-phone">Phone <span class="opt">optional</span></label><input id="lf-phone" name="phone" type="tel" autocomplete="tel" maxlength="40"></div></div>
<div class="row2"><div class="field"><label for="lf-region">Where are you based?</label><select id="lf-region" name="region" required>{opt([('','Choose one'),('UAE','UAE'),('India','India'),('Europe','Europe'),('USA','USA'),('Other','Elsewhere')])}</select></div>
<div class="field"><label for="lf-timeline">When do you want to start?</label><select id="lf-timeline" name="timeline">{opt([('','Choose one'),('asap','As soon as possible'),('3months','Within 3 months'),('later','Later this year'),('exploring','Just exploring')])}</select></div></div>
<div class="field"><label for="lf-budget">Budget range <span class="opt">optional</span></label><select id="lf-budget" name="budget">{opt([('','Prefer not to say'),('lt5k','Under AED 5,000'),('5to15k','AED 5,000 to 15,000'),('15to40k','AED 15,000 to 40,000'),('gt40k','Above AED 40,000'),('unsure','Not sure yet')])}</select></div>
<div class="field"><fieldset><legend>How would you like us to reply?</legend><label class="check"><input type="radio" name="reply" value="email" checked><span>By email</span></label><label class="check"><input type="radio" name="reply" value="call"><span>With a short call</span></label></fieldset></div>
<input type="hidden" name="tier"><input type="hidden" name="source"><input type="hidden" name="page"><input type="hidden" name="utm_source"><input type="hidden" name="utm_medium"><input type="hidden" name="utm_campaign">
<div class="hp" aria-hidden="true"><label>Leave this field empty<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
<label class="check"><input type="checkbox" name="privacyAcknowledged" required><span>I have read the <a href="{esc(c.url('legal/privacy/'))}">privacy notice</a> and agree that Siyawat Consultancy may use these details to reply to my enquiry.</span></label>
<p class="field-error" data-form-error role="alert" hidden></p>
<div class="btn-row"><button class="btn btn-secondary" type="button" data-back>Back</button><button class="btn btn-primary" type="submit">Send my brief{icon('arrow_forward','icon icon-sm')}</button></div></div>
<p class="form-status" role="status" aria-live="polite"></p></form></div></section>'''
page('contact/', 'Contact', 'Send Siyawat Consultancy a short brief and receive a reply within 24 hours with a suggested next step: a call, a written proposal or honest advice.', contact, 'Contact', sticky_bar=False)

def reply_line():
    t = CONTACT['reply_target']
    return f"We aim to reply within {esc(t)}." if t else 'We read every enquiry and reply by email.'

def thanks(c):
    return f'''<section class="page-hero"><div class="container"><div class="done-circle" aria-hidden="true">{icon('mail','icon icon-xl')}</div>{tag('ENQUIRY RECEIVED')}<h1>thank you. we have it.</h1>
<p class="lead">Your enquiry is saved<span data-ref-wrap hidden> under reference <strong class="data" data-ref></strong></span>. {reply_line()} Check your spam folder for our acknowledgement email.</p>
<ol class="steps steps-mini"><li><span class="data num">01</span><div><h3>We read your brief</h3><p>A person reads it, not an automatic sequence.</p></div></li><li><span class="data num">02</span><div><h3>We reply by email</h3><p>With a suggested time for a call, a written proposal, or honest advice.</p></div></li><li><span class="data num">03</span><div><h3>You decide</h3><p>Nothing starts without your written approval.</p></div></li></ol><p class="micro note">{contact_note()}</p></div></section>
<section class="section section-white"><div class="container">{sec_head('01','While you wait','useful things to read.')}<div class="art-grid">{''.join(article_card(c,a) for a in ARTICLES[:3])}</div><p class="after-list">{tlink(c,'Compare indicative prices','pricing/')}</p></div></section>'''
page('thank-you/', 'Thank you', 'Your enquiry has been received by Siyawat Consultancy.', thanks, None, noindex=True, sticky_bar=False)

def guide(c):
    stages = [('Attract',['Your first screen names the service and the audience.','One main button, with the same wording on every page.','Your offer page says who the service is not for.']),
              ('Capture',['The enquiry form works on a phone in under two minutes.','The form asks only for what you will use.','The confirmation says what happens next.']),
              ('Qualify',['You have a written definition of a qualified enquiry.','Each enquiry records its source.','Unsuitable enquiries get a polite, useful reply.']),
              ('Follow up',['Every enquiry has a named owner and a status.','You know your real reply time and you publish only what you can keep.','You review lead quality monthly with the people who answer.'])]
    out = ''.join(f'<section class="guide-stage"><h2><span class="data num">0{i+1}</span>{esc(n)}</h2><ul class="list list-box">{"".join(f"<li>{esc(x)}</li>" for x in items)}</ul></section>' for i, (n, items) in enumerate(stages))
    return f'''<section class="page-hero"><div class="container">{tag('FREE CHECKLIST')}<h1>the enquiry flow checklist.</h1><p class="lead">Twelve checks across four stages. Tick what is true today. The first stage with unticked boxes is where to start.</p><button class="btn btn-secondary" type="button" data-print>Print this page</button></div></section>
<section class="section section-white"><div class="container guide">{out}</div></section>{cta_band(c,'want a second pair of eyes?','Bring your unticked boxes to a call and we will help you rank them.',source='checklist')}'''
page('guide/enquiry-checklist/', 'The enquiry flow checklist', 'A one-page checklist for turning website visitors into qualified enquiries.', guide, None, noindex=True, nl=False)

# ---------------- LEGAL ----------------
def legal_page(k, name, sub, secs):
    def f(c):
        body = ''.join(f'<h2>{esc(h)}</h2><p>{esc(p)}</p>' for h, p in secs)
        others = ''.join(f'<li><a href="{esc(c.url(f"legal/{x}/"))}">{esc(v[0])}</a></li>' for x, v in LEGAL.items() if x != k)
        return f'''<section class="page-hero"><div class="container">{crumbs(c,[('Home','')])}{tag('LEGAL • DRAFT')}<h1>{esc(name)}</h1><p class="lead">{esc(sub.capitalize())}</p>
<div class="notice" role="note"><strong>Not approved for publication.</strong> This is a working draft. Company details, jurisdictions and wording must be reviewed by qualified counsel before launch. Text in [square brackets] is a placeholder.</div></div></section>
<section class="section section-white"><div class="container reading legal">{body}<h2>Other policies</h2><ul class="list">{others}</ul></div></section>'''
    return f
for k, (name, sub, secs) in LEGAL.items():
    page(f'legal/{k}/', name, f'Draft {name.lower()} policy for Siyawat Consultancy, pending legal review.', legal_page(k, name, sub, secs), None, noindex=True)


# ---------------- BOOKING ----------------
def book_page(c):
    svc = ''.join(f'<option value="{esc(s["slug"])}">{esc(s["name"])}</option>' for s in SERVICES)
    return f"""<section class="page-hero"><div class="container">{crumbs(c,[('Home','')])}{tag('BOOK A CALL')}<h1 data-book-h1>pick a time that suits you.</h1>
<p class="lead">A 30 minute call with no obligation. You choose the time, we call you or send a video link, and we send a calendar invitation and reminders. If we are not the right fit, we will say so.</p></div></section>
<section class="section section-white"><div class="container book-wrap">
<div class="book" data-book><p class="sr-only" role="status" aria-live="polite" data-book-live></p><noscript><p>Booking needs JavaScript. You can {tlink(c,'send a written brief','contact/')} instead, or email {esc(CONTACT['email'])}.</p></noscript></div>
<aside class="book-side"><h2 class="h3">what happens next.</h2><ol class="steps steps-mini"><li><span class="data num">01</span><div><h3>You choose a time</h3><p>Weekdays, Dubai time, 30 minutes.</p></div></li><li><span class="data num">02</span><div><h3>We confirm by email</h3><p>With a calendar invitation and a link to change or cancel.</p></div></li><li><span class="data num">03</span><div><h3>We remind you</h3><p>One day before and one hour before.</p></div></li></ol>
<p class="micro note">Prefer to write? {tlink(c,'Send a written brief','contact/')}. We reply within 24 hours. Or reach us at {esc(CONTACT['email'])}, {esc(CONTACT['phone'])} (Dubai) or {esc(CONTACT['phone_india'])} (India).</p></aside></div></section>"""
page('book/', 'Book a call', 'Book a 30 minute call with Siyawat Consultancy. Choose a weekday time, get a calendar invitation and automatic reminders. No obligation.', book_page, None, sticky_bar=False, nl=False)

def book_done(c):
    return f"""<section class="page-hero"><div class="container"><div class="done-circle" aria-hidden="true">{icon('event','icon icon-xl')}</div>{tag('YOUR BOOKING')}<h1 data-done-h1>checking your booking.</h1>
<div data-done><p class="lead">Loading your booking.</p></div></div></section>
<section class="section section-white"><div class="container"><ol class="steps steps-mini"><li><span class="data num">01</span><div><h3>Check your email</h3><p>Your confirmation and calendar invitation are on the way. Look in spam if you cannot find them.</p></div></li><li><span class="data num">02</span><div><h3>Prepare one thing</h3><p>The one result you want from your website, marketing or automation. Two lines is enough.</p></div></li><li><span class="data num">03</span><div><h3>We speak</h3><p>We call you at the time you chose, or send the video link.</p></div></li></ol></div></section>"""
page('book/confirmed/', 'Call booked', 'Your call with Siyawat Consultancy is booked.', book_done, None, noindex=True, sticky_bar=False, nl=False)

# ---------------- 404 ----------------
def nf(c):
    return f'''<section class="page-hero"><div class="container">{tag('404')}<h1>we cannot find that page.</h1><p class="lead">The address may be mistyped or out of date. Try the services, or tell us what you were looking for.</p><div class="btn-row">{btn(c,'See services','services/','secondary',False)}{btn(c,'Book a Call','book/')}</div></div></section>'''

# ---------------- WRITE ----------------
if OUT.exists(): shutil.rmtree(OUT)
OUT.mkdir(parents=True)
shutil.copytree(PUB / 'assets', OUT / 'assets', ignore=shutil.ignore_patterns('favicon-src*'))
(OUT / 'assets' / 'css').mkdir(exist_ok=True); (OUT / 'assets' / 'js').mkdir(exist_ok=True)
(OUT / 'assets' / 'css' / 'site.css').write_bytes(BUILT['css/site.css'])
(OUT / 'assets' / 'js' / 'site.js').write_bytes(BUILT['js/site.js'])
shutil.copy(PUB / 'assets' / 'og-share.jpg', OUT / 'assets' / 'og-share.jpg')
problems = []
for route, doc, title in PAGES:
    p = OUT / route / 'index.html'; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(doc, encoding='utf-8')
    txt = re.sub(r'<script.*?</script>|<style.*?</style>|<[^>]+>', ' ', doc, flags=re.S)
    txt = html.unescape(txt)
    if '—' in txt or '–' in txt: problems.append(f'dash in {route}')
    for w in BANNED:
        if w in txt.lower(): problems.append(f'banned word {w} in {route}')
    if re.search(r'\{[a-z_]+\(|\{\w+\}', txt): problems.append(f'template marker in {route}')
# 404 page: render the home shell with root-relative links around the 404 body
_c = Ctx('')
_doc = [d for r, d, t in PAGES if r == ''][0]
_s = _doc.index('<main id="main">') + len('<main id="main">'); _e = _doc.index('</main>')
_head = _doc[:_s].replace(esc('Siyawat Consultancy | Strategy, simplified'), 'Page not found | Siyawat Consultancy')
_nf = _head + nf(_c) + _doc[_e:]
_nf = re.sub(r'(href|src)="(?!https?:|/|#|mailto:|tel:|data:)', r'\1="/', _nf)   # works from any URL depth
(OUT / '404.html').write_text(_nf, encoding='utf-8')
try:
    from PIL import Image
    Image.open(OUT / 'assets' / 'logos' / 'siyawat-monogram-180.png').convert('RGBA').save(OUT / 'favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)])
except Exception as e: print('favicon.ico skipped:', e)

# ---------------- CMS TEMPLATES (filled by the server from the Siyawat workspace; never part of the sitemap) ----------------
def _cms_templates():
    def art(c):
        return f'''<article><header class="art-hero"><div class="container">{crumbs(c,[('Home',''),('Insights','insights/')])}<p class="data meta">ZZMETAZZ</p><h1>ZZH1ZZ</h1></div></header>
<div class="container reading">ZZSHORTZZ<div class="cms-body">ZZBODYZZ</div>
<aside class="next-card"><p class="label">Next step</p><h2>want this checked on your site?</h2><p>Book a call and bring one example. We will tell you what we would fix first.</p>{btn(c,'Book a Call','book/?source=insight-cms')}</aside></div></article>'''
    def pg(c):
        return f'''<section class="page-hero"><div class="container"><h1>ZZH1ZZ</h1></div></section><section class="section section-white"><div class="container reading"><div class="cms-body">ZZBODYZZ</div></div></section>{cta_band(c,source='cms-page')}'''
    (OUT / '_tpl').mkdir(parents=True, exist_ok=True)
    for name, route, fn, active in (('article', '_tpl/article/', art, 'Insights'), ('page', '_tplpage/', pg, None)):
        page(route, 'ZZTITLEZZ', 'ZZDESCZZ', fn, active)
        r, doc, t = PAGES.pop()
        doc = re.sub(r'<meta name="robots"[^>]*>', '', doc)
        doc = doc.replace('<meta name="theme-color"', 'ZZROBOTSZZ<meta name="theme-color"', 1)
        if A.base_url:
            doc = doc.replace(f'<link rel="canonical" href="{esc(A.base_url + "/" + route)}">', 'ZZCANONZZ')
            doc = doc.replace(f'<meta property="og:url" content="{esc(A.base_url + "/" + route)}">', 'ZZOGURLZZ')
        doc = re.sub(r'<script type="application/ld\+json">(?:(?!</script>).)*BreadcrumbList.*?</script>', 'ZZJSONLDZZ', doc, flags=re.S)
        if 'ZZJSONLDZZ' not in doc: doc = doc.replace('</head>', 'ZZJSONLDZZ</head>', 1)
        doc = re.sub(r'(href|src)="(?!https?:|/|#|mailto:|tel:|data:|ZZ)', r'\1="/', doc)
        (OUT / '_tpl' / f'{name}.html').write_text(doc, encoding='utf-8')
    (OUT / '_tpl' / 'meta.json').write_text(json.dumps({'index': bool(A.index), 'base_url': A.base_url or ''}))
if not A.no_backend: _cms_templates()

# robots and sitemap
if A.index and A.base_url:
    (OUT / 'robots.txt').write_text(f'User-agent: *\nAllow: /\nDisallow: /guide/\nDisallow: /thank-you/\nDisallow: /book/confirmed/\nSitemap: {A.base_url}/sitemap.xml\n')
    urls = [r for r, d, t in PAGES if not r.startswith(('legal/', 'guide/', 'thank-you/', 'book/confirmed/'))]
    (OUT / 'sitemap.xml').write_text('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + ''.join(f'<url><loc>{A.base_url}/{u}</loc></url>' for u in urls) + '</urlset>')
else:
    (OUT / 'robots.txt').write_text('User-agent: *\nDisallow: /\n# Staging build. Replace only on approved production launch.\n')
if problems:
    print('BUILD PROBLEMS:'); [print(' -', p) for p in problems]; sys.exit(1)
print(f'Built {len(PAGES)} pages + 404 into {OUT} (static={A.static}, backend={"off" if A.no_backend else "on"})')
