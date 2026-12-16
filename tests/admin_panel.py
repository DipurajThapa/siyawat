from playwright.sync_api import sync_playwright
import subprocess,time,os,tempfile,shutil
d=tempfile.mkdtemp()
env=dict(os.environ, NODE_ENV='test', HOST='127.0.0.1', WHATSAPP_ENABLED='0', OWNER_EMAIL='', ENQUIRY_TO='', LEAD_WEBHOOK_URL='', BOOKING_CONFIG='',PORT='4310',BASE_URL='http://127.0.0.1:4310',EMAIL_MODE='off',DATABASE_PATH=d+'/t.sqlite',TOKEN_SECRET='q'*40,ADMIN_SECRET='panel-secret-0123456789abcdef',WORKER='0')
srv=subprocess.Popen(['node','--no-warnings','server/server.mjs'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);time.sleep(2)
res=[]
def chk(n,c): res.append((n,bool(c))); print(('PASS ' if c else 'FAIL ')+n)
try:
  with sync_playwright() as p:
    b=p.chromium.launch(channel=os.getenv('BROWSER_CHANNEL'));pg=b.new_page(viewport={'width':1280,'height':900})
    errs=[];pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None);pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:4310/admin/');pg.wait_for_selector('input[type=password]')
    pg.fill('input[type=password]','wrong');pg.click('button[type=submit]');pg.wait_for_timeout(400)
    chk('wrong password shows an error',pg.locator('[role=alert]').first.inner_text()!='')
    pg.fill('input[type=password]','panel-secret-0123456789abcdef');pg.click('button[type=submit]');pg.wait_for_selector('text=Add a client')
    chk('signed in, client list shown',pg.locator('h1',has_text='Clients').count()==1)
    for nm in ['Alpha Realty','Beta Clinic']:
      pg.fill('form:has-text("Add a client") input >> nth=0',nm);pg.click('text=Create client workspace');pg.wait_for_selector('h1:has-text("%s")'%nm);pg.click('text=All clients');pg.wait_for_selector('text=Add a client')
    chk('two clients listed',pg.locator('a.card h3').count()==2)
    pg.click('a.card:has-text("Alpha Realty")');pg.wait_for_selector('h1:has-text("Alpha Realty")')
    pg.click('nav.tabs >> text=CRM');pg.wait_for_selector('text=Add a contact')
    pg.fill('form:has-text("Add a contact") input >> nth=0','Secret Buyer');pg.click('button:has-text("Add contact")');pg.wait_for_selector('.lead:has-text("Secret Buyer")')
    pg.click('.lead:has-text("Secret Buyer")');pg.wait_for_selector('dialog[open]');pg.select_option('dialog select','won');pg.click('dialog >> text=Save');pg.wait_for_selector('.col:has-text("won (1)")')
    chk('contact moved to won on the board',pg.locator('.col:has-text("won (1)") .lead').count()==1)
    pg.click('nav.tabs >> text=Blog');pg.wait_for_selector('button:has-text("Create draft")');pg.fill('form input >> nth=0','Launch notes');pg.click('text=Create draft');pg.wait_for_selector('text=Edit post')
    pg.fill('textarea >> nth=0','# Hi\n\nHello **world**');pg.click('button:has-text("Save")');pg.wait_for_timeout(500);pg.click('button:has-text("Publish now")');pg.wait_for_selector('text=Status: published')
    chk('post published',True)
    pg.click('nav.tabs >> text=Reports');pg.wait_for_selector('.report h1');chk('report shows won deal','AED' in pg.inner_text('.report'))
    # other client is empty
    pg.goto('http://127.0.0.1:4310/admin/#/');pg.wait_for_selector('a.card');pg.click('a.card:has-text("Beta Clinic")');pg.click('nav.tabs >> text=CRM');pg.wait_for_selector('text=Add a contact')
    chk('Beta Clinic has none of Alpha data','Secret Buyer' not in pg.inner_text('body'))
    pg.click('nav.tabs >> text=Blog');pg.wait_for_selector('text=No posts yet');chk('Beta has no posts',True)
    pg.screenshot(path='shots/panel-beta.png')
    pg.set_viewport_size({'width':390,'height':844});pg.goto('http://127.0.0.1:4310/admin/#/');pg.wait_for_selector('a.card');chk('mobile no sideways scroll',pg.evaluate('document.documentElement.scrollWidth')<=392)
    pg.screenshot(path='shots/panel-mobile.png')
    errs=[e for e in errs if '401' not in e];chk('no console or CSP errors',not errs)
    if errs: print(errs[:3])
    pg.set_viewport_size({'width':1280,'height':900});pg.goto('http://127.0.0.1:4310/admin/#/');pg.wait_for_selector('a.card');pg.screenshot(path='shots/panel-list.png')
finally:
  srv.kill(); srv.wait();shutil.rmtree(d,ignore_errors=True)
print(sum(1 for _,c in res if c),'/',len(res))

raise SystemExit(0 if all(ok for _,ok in res) else 1)
