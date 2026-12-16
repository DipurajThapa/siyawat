"""End to end checks with Playwright against the real server (console email mode, temp DB).
Run: python3 tests/e2e.py   (needs a built ./dist, Node 24.12+, Playwright Chromium)"""
import os, re, sys, json, time, sqlite3, subprocess, tempfile, shutil, urllib.request
from urllib.parse import urljoin, urlparse
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 4777; BASE = f'http://127.0.0.1:{PORT}'
tmp = tempfile.mkdtemp(); db = os.path.join(tmp, 'e2e.sqlite')
env = dict(os.environ, NODE_ENV='test', HOST='127.0.0.1', WHATSAPP_ENABLED='0', OWNER_EMAIL='', ENQUIRY_TO='', LEAD_WEBHOOK_URL='', BOOKING_CONFIG='', PORT=str(PORT), BASE_URL=BASE, DATABASE_PATH=db, TOKEN_SECRET='x'*40, ADMIN_SECRET='admin-secret-for-tests-123456', EMAIL_MODE='console', WORKER='0', LEAD_RATE_MAX='100', SITE_DIR=os.path.join(ROOT, 'dist'))
srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'server/server.mjs')], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, text=True)
for _ in range(50):
    try: urllib.request.urlopen(BASE + '/healthz', timeout=2); break
    except Exception: time.sleep(0.2)
results = []; fails = []
def check(name, ok, detail=''):
    results.append((name, ok, detail))
    if not ok: fails.append(f'{name}: {detail}')
def q(sql, *a):
    c = sqlite3.connect(db); c.row_factory = sqlite3.Row
    try: return c.execute(sql, a).fetchall()
    finally: c.close()

ROUTES = ['/', '/services/', '/solutions/', '/pricing/', '/insights/', '/about/', '/process/', '/work/', '/contact/', '/thank-you/', '/guide/enquiry-checklist/'] \
  + [f'/services/{s}/' for s in ['marketing','lead-generation','branding','websites','software','ai-automation']] \
  + [f'/insights/{s}/' for s in ['website-checklist','lead-quality','automation-readiness','choosing-agency']] \
  + [f'/legal/{s}/' for s in ['privacy','cookies','terms','cancellation','security','accessibility']]
WIDTHS = [320, 390, 768, 1024, 1440]
BANNED = ['revolutionise','revolutionize','unlock','supercharge','seamless','cutting-edge','game-changing','transform your business']
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel=os.getenv('BROWSER_CHANNEL'))
        # ---- per-page content checks (desktop) ----
        titles = {}; descs = {}; links = set(); consoles = []
        ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page()
        pg.on('console', lambda m: consoles.append((pg.url, m.text)) if m.type == 'error' else None)
        pg.on('pageerror', lambda e: consoles.append((pg.url, str(e))))
        for r in ROUTES:
            resp = pg.goto(BASE + r); pg.wait_for_timeout(150)
            check(f'200 {r}', resp.status == 200, str(resp.status))
            txt = pg.inner_text('body'); html = pg.content()
            check(f'no template markers {r}', not re.search(r'\{[a-z_]+\(|\{\{|\{blog|\{section|\{[a-z_]+\}', re.sub(r'<script[^>]*>.*?</script>', '', html, flags=re.S)), '')
            check(f'no em/en dash {r}', '—' not in txt and '–' not in txt, '')
            check(f'no banned words {r}', not any(w in txt.lower() for w in BANNED), '')
            check(f'no "Consulting" brand slip {r}', 'Siyawat Consulting' not in txt, '')
            check(f'one h1 {r}', pg.locator('h1').count() == 1, str(pg.locator('h1').count()))
            t = pg.title(); d = pg.locator('meta[name=description]').get_attribute('content') or ''
            check(f'title+description {r}', bool(t) and 20 <= len(d) <= 175, f'{len(d)}')
            if r not in ('/thank-you/', '/guide/enquiry-checklist/'):
                check(f'unique title {r}', t not in titles, f'dup of {titles.get(t)}'); titles[t] = r
                check(f'unique description {r}', d not in descs, f'dup of {descs.get(d)}'); descs[d] = r
            robots = pg.locator('meta[name=robots]').get_attribute('content') or ''
            check(f'noindex by default {r}', 'noindex' in robots, robots)
            check(f'header logo loads {r}', pg.evaluate("[...document.querySelectorAll('header img')].every(i=>i.complete&&i.naturalWidth>0)"))
            check(f'images have alt {r}', pg.evaluate("[...document.images].every(i=>i.hasAttribute('alt'))"))
            check(f'header nav one-word items {r}', pg.evaluate("[...document.querySelectorAll('header nav a:not(.btn)')].every(a=>a.textContent.trim().split(/\\s+/).length===1)"))
            check(f'single CTA wording Book a Call in header {r}', 'Book a Call' in pg.inner_text('header'))
            check(f'newsletter + footer present {r}', pg.locator('footer').count() >= 1 and (pg.locator('[data-newsletter]').count() >= 1 or r.startswith(('/guide/','/book/'))))
            for a in pg.eval_on_selector_all('a[href]', 'els=>els.map(e=>e.getAttribute("href"))'):
                if a.startswith(('mailto:', 'tel:', '#', 'http')): continue
                links.add(urljoin(BASE + r, a).split('#')[0])
        check('no console errors', not consoles, str(consoles[:3]))
        bad = []
        for l in sorted(links):
            u = urlparse(l); path = u.path + (('?' + u.query) if u.query else '')
            try: code = urllib.request.urlopen(BASE + path).status
            except Exception as e: code = getattr(e, 'code', 'ERR')
            if code != 200: bad.append((path, code))
        check(f'link crawl ({len(links)} internal links)', not bad, str(bad[:5]))
        for lg in ['/legal/privacy/','/legal/terms/','/legal/cancellation/']:
            pg.goto(BASE + lg); check(f'legal marked unapproved {lg}', 'not approved' in pg.inner_text('body').lower() or 'draft' in pg.inner_text('body').lower())
        pg.goto(BASE + '/pricing/'); check('pricing says indicative proposal', 'indicative' in pg.inner_text('body').lower())
        check('robots.txt disallows all', 'Disallow: /' in urllib.request.urlopen(BASE + '/robots.txt').read().decode())
        ctx.close()
        # ---- breakpoint sweep ----
        for w in WIDTHS:
            c = b.new_context(viewport={'width': w, 'height': 900}); pp = c.new_page(); over = []; small = []
            for r in ROUTES:
                pp.goto(BASE + r); pp.wait_for_timeout(80)
                sw, cw = pp.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]')
                if sw > cw: over.append((r, sw, cw))
                if w <= 390:
                    t = pp.evaluate("[...document.querySelectorAll('a.btn,button.btn,input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select')].filter(e=>e.offsetParent&&e.getBoundingClientRect().height>0&&e.getBoundingClientRect().height<40).length")
                    if t: small.append((r, t))
            check(f'no horizontal overflow at {w}px ({len(ROUTES)} pages)', not over, str(over[:4]))
            if w <= 390: check(f'tap targets >=40px at {w}px', not small, str(small[:4]))
            c.close()
        # ---- mobile menu, keyboard ----
        c = b.new_context(viewport={'width': 390, 'height': 800}); pp = c.new_page(); pp.goto(BASE + '/')
        tog = pp.locator('.menu-toggle'); check('mobile menu toggle visible', tog.is_visible())
        tog.click(); check('mobile menu opens (aria-expanded)', tog.get_attribute('aria-expanded') == 'true')
        pp.keyboard.press('Escape'); pp.wait_for_timeout(100)
        check('mobile menu closes on Escape', tog.get_attribute('aria-expanded') == 'false')
        pp.mouse.wheel(0, 1400); pp.wait_for_timeout(500); check('sticky bottom bar visible on mobile after the hero', pp.locator('.sticky-cta').first.is_visible())
        c.close()
        c = b.new_context(viewport={'width': 1440, 'height': 900}); pp = c.new_page(); pp.goto(BASE + '/')
        pp.keyboard.press('Tab'); focus = pp.evaluate("(()=>{const e=document.activeElement;const s=getComputedStyle(e);return [e.tagName,s.outlineStyle,s.outlineWidth]})()")
        check('first Tab stops on skip link or nav with visible focus', focus[1] != 'none' and focus[2] != '0px', str(focus))
        c.close()
        # ---- reduced motion ----
        c = b.new_context(viewport={'width': 1440, 'height': 900}, reduced_motion='reduce'); pp = c.new_page(); pp.goto(BASE + '/solutions/'); pp.wait_for_timeout(200)
        anim = pp.evaluate("[...document.querySelectorAll('*')].filter(e=>{const s=getComputedStyle(e);return parseFloat(s.animationDuration)>0.01&&s.animationName!=='none'||parseFloat(s.transitionDuration)>0.01}).length")
        check('reduced motion removes animation and transitions', anim == 0, str(anim))
        check('solutions story readable without motion', pp.locator('.story-step').count() >= 6 and all(pp.locator('.story-step').nth(i).is_visible() for i in range(pp.locator('.story-step').count())))
        c.close()
        # ---- finder ----
        c = b.new_context(viewport={'width': 1440, 'height': 900}); pp = c.new_page(); pp.goto(BASE + '/solutions/')
        for _ in range(3):
            pp.locator('[data-finder] button').filter(has_not_text='Start again').first.click(); pp.wait_for_timeout(80)
        res = pp.locator('[data-finder]').inner_text()
        check('finder returns a recommendation with Book a Call', 'Book a Call' in res, res[:120])
        href = pp.locator('[data-finder] a:has-text("Book a Call")').first.get_attribute('href')
        check('finder CTA carries service + source', 'service=' in href and 'source=finder' in href, href)
        pp.goto(BASE + '/contact/' + href[href.index('?'):]); 
        check('contact form prefilled from finder', pp.locator('select[name=service]').input_value() not in ('', None) and pp.locator('select[name=timeline]').input_value() != '', pp.locator('select[name=timeline]').input_value())
        c.close()
        # ---- lead form end to end ----
        c = b.new_context(viewport={'width': 390, 'height': 800}); pp = c.new_page(); pp.goto(BASE + '/contact/?service=websites&tier=standard&source=pricing&utm_source=test')
        pp.locator('[data-next]').click(); check('step 1 validation blocks empty form', pp.locator('[aria-invalid=true]').count() >= 2)
        pp.fill('[name=name]', 'Test Person'); pp.fill('[name=email]', 'test.person@example.com'); pp.locator('[data-next]').click()
        check('step 2 shown', pp.locator('[name=message]').is_visible())
        pp.locator('form[data-lead] button[type=submit]').click(); check('step 2 validation blocks empty message', pp.locator('[data-form-error]').is_visible() or pp.locator('[aria-invalid=true]').count() >= 1)
        pp.fill('[name=message]', 'We need a new website that turns visitors into enquiries for our Dubai clinic network.')
        pp.select_option('[name=region]', 'UAE'); pp.select_option('[name=budget]', '5to15k'); pp.select_option('[name=timeline]', 'asap'); pp.check('[name=privacyAcknowledged]')
        pp.locator('form[data-lead] button[type=submit]').click(); pp.wait_for_url('**/thank-you/**', timeout=8000)
        check('redirects to thank-you with reference', 'ref=' in pp.url)
        rows = q("SELECT * FROM leads WHERE email='test.person@example.com'")
        check('lead stored in database', len(rows) == 1 and rows[0]['service'] == 'websites' and rows[0]['tier'] == 'standard' and rows[0]['source'] == 'pricing' and rows[0]['utm_source'] == 'test', str([dict(r) for r in rows])[:200])
        check('lead scored', rows and rows[0]['priority'] in ('hot', 'warm'), rows[0]['priority'] if rows else '')
        c.close()
        # ---- audit fixes ----
        c = b.new_context(viewport={'width': 390, 'height': 800}); pp = c.new_page()
        pp.goto(BASE + '/a/b/c/'); pp.wait_for_timeout(200)
        check('404 on nested URL is styled with logo', pp.evaluate("getComputedStyle(document.body).fontFamily.includes('Manrope')") and pp.evaluate("[...document.querySelectorAll('header img')].every(i=>i.naturalWidth>0)"))
        pp.goto(BASE + '/thank-you/?ref=fake123'); pp.wait_for_url('**/contact/**', timeout=4000); check('thank-you without valid reference redirects to contact', '/contact/' in pp.url)
        pp.goto(BASE + '/contact/'); pp.locator('[data-next]').click()
        pp.fill('[name=name]', 'A B'); pp.fill('[name=email]', 'a@example.com'); pp.select_option('[name=service]', 'websites'); pp.locator('[data-next]').click()
        hts = pp.evaluate("['lf-company','lf-phone','lf-region'].map(i=>document.getElementById(i).getBoundingClientRect().height)")
        check('company, phone and region fields are full height', all(h >= 40 for h in hts), str(hts))
        pp.fill('[name=message]', 'x' * 30); check('character counter updates', '30 of 2,500' in pp.locator('[data-count]').inner_text())
        pp.check('[name=privacyAcknowledged]'); pp.locator('form[data-lead] button[type=submit]').click(); pp.wait_for_timeout(200)
        check('region is required before sending', pp.locator('#lf-region[aria-invalid=true]').count() == 1 and '/contact/' in pp.url)
        pp.goto(BASE + '/'); check('home h1 states the outcome', 'qualified enquiries' in pp.locator('h1').inner_text())
        check('home shows all six services in the hero', pp.locator('.hero-chips a').count() == 6 and pp.evaluate("document.querySelector('.hero-chips').getBoundingClientRect().top < 1700"))
        pp.goto(BASE + '/pricing/'); t = pp.inner_text('body'); check('pricing: CRM capitalised and worked example present', 'cRM' not in t and 'worked example' in t.lower())
        pp.goto(BASE + '/services/websites/'); check('service heading grammar', 'how the work runs' in pp.inner_text('body').lower())
        pp.goto(BASE + '/solutions/')
        for _ in range(3): pp.locator('[data-finder] button').filter(has_not_text='Start again').first.click(); pp.wait_for_timeout(60)
        ft = pp.locator('[data-finder]').inner_text(); check('finder result shows price and next steps', 'aed' in ft.lower() and 'what happens next' in ft.lower(), ft[:200])
        check('favicon.ico served', urllib.request.urlopen(BASE + '/favicon.ico').status == 200)
        c.close()
        # ---- newsletter double opt-in via browser ----
        c = b.new_context(viewport={'width': 1440, 'height': 900}); pp = c.new_page(); pp.goto(BASE + '/')
        nl = pp.locator('[data-newsletter]').first
        nl.locator('[name=email]').fill('reader@example.com'); nl.locator('button[type=submit]').click(); pp.wait_for_timeout(300)
        check('newsletter blocked without consent tick', len(q("SELECT 1 FROM subscribers WHERE email='reader@example.com'")) == 0)
        nl.locator('[name=newsletterConsent]').check(); nl.locator('button[type=submit]').click(); pp.wait_for_timeout(600)
        s = q("SELECT * FROM subscribers WHERE email='reader@example.com'")
        check('subscribe stores pending, inactive subscriber', len(s) == 1 and s[0]['newsletter_active'] == 0 and s[0]['marketing_requested'] == 0)
        body = q("SELECT body FROM outbox WHERE email='reader@example.com' AND type='confirmation'")[0]['body']
        link = re.search(r'(http\S+/api/confirm\?token=\S+)', body).group(1)
        pp.goto(link); pp.locator('main button[type=submit]').click(); pp.wait_for_load_state()
        check('confirm page branded and success', 'you are confirmed' in pp.inner_text('body').lower() and pp.locator('img[alt="Siyawat Consultancy"]').is_visible())
        s = q("SELECT * FROM subscribers WHERE email='reader@example.com'")[0]
        check('subscriber active only after confirm', s['newsletter_active'] == 1 and s['marketing_active'] == 0)
        ub = q("SELECT body FROM outbox WHERE email='reader@example.com' AND type='newsletter'")[0]['body']
        ul = re.search(r'(http\S+/api/unsubscribe\?\S+)', ub).group(1)
        pp.goto(ul); pp.locator('main button[type=submit]').click(); pp.wait_for_load_state()
        check('unsubscribe works via button', q("SELECT newsletter_active a FROM subscribers WHERE email='reader@example.com'")[0]['a'] == 0)
        c.close()
        # ---- screenshots for review ----
        os.makedirs(os.path.join(ROOT, 'shots'), exist_ok=True)
        for r, w in [] if os.getenv('SKIP_SCREENSHOTS') == '1' else [('/services/', 390), ('/pricing/', 390), ('/pricing/', 1440), ('/contact/', 390), ('/insights/', 1440), ('/insights/website-checklist/', 390), ('/legal/privacy/', 390), ('/services/websites/', 1440), ('/work/', 390), ('/about/', 1440)]:
            c = b.new_context(viewport={'width': w, 'height': 900}); pp = c.new_page(); pp.goto(BASE + r)
            h = pp.evaluate('document.body.scrollHeight')
            for y in range(0, h, 500): pp.evaluate(f'window.scrollTo(0,{y})'); pp.wait_for_timeout(40)
            pp.evaluate('window.scrollTo(0,0)'); pp.wait_for_timeout(200)
            pp.screenshot(path=os.path.join(ROOT, 'shots', ('home' if r == '/' else r.strip('/').replace('/', '_')) + f'_{w}.png'), full_page=True); c.close()
        b.close()
finally:
    srv.terminate(); srv.wait(); shutil.rmtree(tmp, ignore_errors=True)
ok = sum(1 for _, o, _ in results if o)
print(f'\n{ok}/{len(results)} checks passed')
for f in fails: print('FAIL', f)
open(os.path.join(ROOT, 'shots', 'e2e-last-run.json'), 'w').write(json.dumps([{'check': n, 'pass': o, 'detail': d} for n, o, d in results], indent=1))
sys.exit(1 if fails else 0)
