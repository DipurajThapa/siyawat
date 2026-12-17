"""Browser checks for the booking flow. Run: python3 tests/book_e2e.py (needs ./dist built, Node 24.12+)"""
import os, re, sys, time, sqlite3, subprocess, tempfile, shutil, urllib.request
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 4888; BASE = f'http://127.0.0.1:{PORT}'
tmp = tempfile.mkdtemp(); db = os.path.join(tmp, 'b.sqlite')
env = dict(os.environ, NODE_ENV='test', HOST='127.0.0.1', WHATSAPP_ENABLED='0', OWNER_EMAIL='', ENQUIRY_TO='', LEAD_WEBHOOK_URL='', BOOKING_CONFIG='', PORT=str(PORT), BASE_URL=BASE, DATABASE_PATH=db, TOKEN_SECRET='x'*40, ADMIN_SECRET='admin-secret-for-tests-123456', EMAIL_MODE='console', WORKER='0', TEST_MODE='1', BOOK_RATE_MAX='100', LEAD_RATE_MAX='100', SITE_DIR=os.path.join(ROOT, 'dist'))
srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'server/server.mjs')], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(50):
    try: urllib.request.urlopen(BASE + '/healthz', timeout=2); break
    except Exception: time.sleep(0.2)
res = []
def check(n, ok, d=''): res.append((n, ok, d)); print(('PASS ' if ok else 'FAIL ') + n + ('' if ok else ' :: ' + str(d)))
def q(sql, *a):
    c = sqlite3.connect(db); c.row_factory = sqlite3.Row
    try: return c.execute(sql, a).fetchall()
    finally: c.close()
def fill(pg, name, email, phone='+971500000000'):
    pg.fill('#bk-name', name); pg.fill('#bk-email', email)
    if pg.is_visible('#bk-phone'): pg.fill('#bk-phone', phone)
    pg.check('input[name=privacyAcknowledged]')
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel=os.getenv('BROWSER_CHANNEL'))
        ctx = b.new_context(viewport={'width': 1280, 'height': 900}, timezone_id='Asia/Kolkata'); pg = ctx.new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(BASE + '/book/'); pg.wait_for_selector('.slot')
        check('slots load', pg.locator('.slot').count() > 0)
        check('visitor time zone shown with Dubai time', 'Dubai' in pg.inner_text('.slot'), pg.inner_text('.slot'))
        pg.locator('.slot').first.click(); pg.wait_for_selector('[data-book-form]')
        slot_iso = q("SELECT 1")  # placeholder to keep DB open check
        # validation
        pg.click('[data-book-form] button[type=submit]'); check('empty form is refused with messages', pg.locator('.field-error:visible').count() >= 1 or pg.locator('[aria-invalid=true]').count() >= 1)
        fill(pg, 'Browser Booker', 'browser@example.com')
        first_slot = pg.locator('.slot.is-on').get_attribute('data-slot')
        pg.click('[data-book-form] button[type=submit]'); pg.wait_for_url('**/book/confirmed/**', timeout=8000)
        check('lands on confirmed page', '/book/confirmed/' in pg.url)
        pg.wait_for_selector('[data-done] .btn'); txt = pg.inner_text('[data-done]')
        check('confirmed page shows the time and calendar link', 'Add to calendar' in txt and ('2026' in txt or '202' in txt), txt)
        row = q("SELECT * FROM bookings WHERE email='browser@example.com'")
        check('booking stored once', len(row) == 1)
        # manage link from the email in the outbox
        body = q("SELECT body FROM outbox WHERE email='browser@example.com' AND type='booking-new'")[0]['body']
        link = re.search(r'Change or cancel: (\S+)', body).group(1)
        check('email contains a manage link', '/api/booking/manage' in link, link)
        # conflict: second visitor picks the same slot
        pg2 = ctx.new_page(); pg2.goto(BASE + '/book/'); pg2.wait_for_selector('.slot')
        taken = pg2.locator(f'.slot[data-slot="{first_slot}"]').count()
        check('taken slot is no longer offered', taken == 0)
        # race in the UI: two visitors select the same slot, both submit
        pa = ctx.new_page(); pb = ctx.new_page()
        for x in (pa, pb): x.goto(BASE + '/book/'); x.wait_for_selector('.slot'); x.locator('.slot').first.click(); x.wait_for_selector('[data-book-form]')
        fill(pa, 'Racer A', 'a@example.com'); fill(pb, 'Racer B', 'b@example.com')
        pa.click('[data-book-form] button[type=submit]'); pa.wait_for_url('**/book/confirmed/**', timeout=8000)
        pb.click('[data-book-form] button[type=submit]'); pb.wait_for_selector('.form-status.err, [role=alert]:has-text("just taken")', timeout=8000)
        check('second visitor gets a clear conflict message', 'taken' in pb.inner_text('[data-book]').lower())
        check('and sees fresh times to choose from', pb.locator('.slot').count() > 0)
        # cancel through the manage page
        m = ctx.new_page(); m.goto(link); check('manage page loads', 'Cancel this call' in m.inner_text('body'))
        m.click('text=Cancel this call'); m.wait_for_selector('text=Yes, cancel the call'); m.click('text=Yes, cancel the call'); m.wait_for_selector('text=your call is cancelled')
        check('cancel marks booking cancelled', q("SELECT status FROM bookings WHERE email='browser@example.com'")[0]['status'] == 'cancelled')
        # reschedule via link from manage page (new booking)
        pr = ctx.new_page(); pr.goto(BASE + '/book/')
        pr.locator('.slot').first.click()
        pr.wait_for_selector('[data-book-form]')
        fill(pr, 'Mover', 'mover@example.com'); pr.click('[data-book-form] button[type=submit]'); pr.wait_for_url('**/book/confirmed/**')
        pr.wait_for_selector('[data-done] a:has-text("Change or cancel")'); pr.click('[data-done] a:has-text("Change or cancel")'); pr.click('text=Change the time')
        pr.wait_for_selector('.slot'); old = q("SELECT start_utc FROM bookings WHERE email='mover@example.com'")[0]['start_utc']
        # The notice window can leave only one time on the first available day.
        replacement = pr.locator('.slot').first
        selected = replacement.evaluate('button => Date.parse(button.dataset.slot)')
        replacement.click()
        pr.click('text=Confirm the new time')
        pr.wait_for_url('**/book/confirmed/**moved=1')
        new = q("SELECT start_utc FROM bookings WHERE email='mover@example.com'")[0]['start_utc']
        check('reschedule moves the booking to the selected time', new == selected and new != old)
        pr.wait_for_selector('[data-done] a:has-text("Change or cancel")')
        check('moved page says so', 'moved' in pr.inner_text('h1').lower())
        # CTA wiring
        bad = []
        for r in ['/', '/services/', '/services/websites/', '/about/', '/process/', '/work/', '/pricing/', '/solutions/']:
            pg.goto(BASE + r); pg.wait_for_timeout(100)
            for a in pg.locator('a:has-text("Book a Call")').all():
                h = a.evaluate('a => a.pathname')
                if h != '/book/': bad.append((r, h))
        check('every "Book a Call" goes to /book/', not bad, bad[:5])
        pg.goto(BASE + '/contact/'); check('contact page offers the booking route', pg.locator('a').evaluate_all('xs => xs.filter(a => a.pathname === "/book/").length') >= 1)
        check('footer has verified contact details', 'dipuraj.thapa@gmail.com' in pg.inner_text('footer') and '+971 56 356 5659' in pg.inner_text('footer') and 'FZ-LLC' in pg.inner_text('footer'))
        # confirmed page without params redirects
        pg.goto(BASE + '/book/confirmed/'); pg.wait_for_url('**/book/', timeout=5000); check('confirmed page without a booking redirects', '/book/' in pg.url)
        # mobile
        mc = b.new_context(viewport={'width': 390, 'height': 800}, is_mobile=True, has_touch=True); mp = mc.new_page(); mp.goto(BASE + '/book/'); mp.wait_for_selector('.slot')
        check('mobile: no horizontal overflow', mp.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        box = mp.locator('.slot').first.bounding_box(); check('mobile: slot buttons are touch sized', box['height'] >= 44, box)
        mp.locator('.slot').first.click(); mp.wait_for_selector('[data-book-form]'); check('mobile: form still fits', mp.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        check('no page errors', not errs, errs[:3])
        b.close()
finally:
    srv.kill(); srv.wait(); shutil.rmtree(tmp, ignore_errors=True)
f = [r for r in res if not r[1]]; print(f'\n{len(res)-len(f)}/{len(res)} checks passed'); sys.exit(1 if f else 0)
