# Real-browser test of the owner panel: CRM and CMS through the actual UI, forms and APIs, with synthetic data. No real email is sent.
from playwright.sync_api import sync_playwright
import subprocess,time,os,tempfile,shutil,json,urllib.request
d=tempfile.mkdtemp(); PORT='4310'; B='http://127.0.0.1:'+PORT; SECRET='panel-secret-0123456789abcdef'
env=dict(os.environ,PORT=PORT,BASE_URL=B,EMAIL_MODE='off',DATABASE_PATH=d+'/t.sqlite',TOKEN_SECRET='q'*40,ADMIN_SECRET=SECRET,WORKER='0',LEAD_RATE_MAX='100')
srv=subprocess.Popen(['node','--no-warnings','server/server.mjs'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);time.sleep(2)
res=[]
def chk(n,c): res.append((n,bool(c))); print(('PASS ' if c else 'FAIL ')+n)
def post(path,body):
  r=urllib.request.Request(B+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json','Origin':B}); return urllib.request.urlopen(r).status
try:
  with sync_playwright() as p:
    b=p.chromium.launch();pg=b.new_page(viewport={'width':1280,'height':900})
    errs=[];pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None);pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B+'/admin/');pg.wait_for_selector('input[type=password]')
    pg.fill('input[type=password]','wrong');pg.click('button[type=submit]');pg.wait_for_timeout(400)
    chk('wrong password shows an error',pg.locator('[role=alert]').first.inner_text()!='')
    pg.fill('input[type=password]',SECRET);pg.click('button[type=submit]');pg.wait_for_selector('text=Add a client')
    chk('Siyawat is workspace #1',pg.locator('a.card h3').first.inner_text().startswith('Siyawat'))
    # a real enquiry through the public form API shows up in the CRM without any duplicate entry
    chk('site enquiry accepted',post('/api/lead',{'name':'Browser Test Lead','email':'browser.lead@example.com','message':'We want a new website and a lead plan for Q1.','service':'websites','privacyAcknowledged':True,'utm_campaign':'ui-test'})==201)
    pg.click('a.card:has-text("Siyawat")');pg.wait_for_selector('h1:has-text("Siyawat")')
    chk('home has newsletter and health tabs',pg.locator('nav.tabs >> text=Newsletter').count()==1 and pg.locator('nav.tabs >> text=Site health').count()==1)
    pg.click('nav.tabs >> text=Leads');pg.wait_for_selector('td:has-text("Browser Test Lead")')
    chk('website lead is in the list with its campaign','ui-test' in pg.inner_text('tbody'))
    # lead dialog: status, timeline, template
    pg.click('button:has-text("Browser Test Lead")');pg.wait_for_selector('dialog[open]')
    pg.fill('dialog textarea >> nth=0','Called and agreed a discovery meeting.');pg.select_option('dialog select >> nth=-0','call') if False else None
    pg.click('dialog >> text=Add to timeline');pg.wait_for_selector('dialog[open] li:has-text("Called and agreed")')
    chk('timeline entry saved',True)
    pg.select_option('dialog .grid select >> nth=0','qualified');pg.click('dialog button:has-text("Save")');pg.wait_for_timeout(600)
    pg.click('button:has-text("Board view")');pg.wait_for_selector('.col[data-stage=qualified] .lead')
    chk('lead is on the qualified column',pg.locator('.col[data-stage=qualified] .lead:has-text("Browser Test Lead")').count()==1)
    # drag and drop on the board
    pg.drag_and_drop('.col[data-stage=qualified] .lead','.col[data-stage=nurture]');pg.wait_for_selector('.col[data-stage=nurture] .lead')
    chk('drag and drop moved the lead',pg.locator('.col[data-stage=nurture] .lead').count()==1)
    pg.select_option('.col[data-stage=nurture] .lead select','qualified');pg.wait_for_selector('.col[data-stage=qualified] .lead')
    chk('keyboard-friendly move control works',True)
    # add a lead by hand, convert to a deal, win it
    pg.click('button:has-text("List view")');pg.click('button:has-text("Add lead")');pg.wait_for_selector('dialog[open] form')
    pg.fill('dialog input >> nth=0','Manual Lead');pg.fill('dialog input[type=email]','manual@example.com');pg.click('dialog button[type=submit]');pg.wait_for_selector('td:has-text("Manual Lead")')
    pg.click('button:has-text("Manual Lead")');pg.wait_for_selector('dialog[open]');pg.click('dialog >> text=Convert to deal');pg.wait_for_selector('dialog[open] input >> nth=-1');pg.click('dialog:last-of-type >> text=Continue')
    pg.wait_for_selector('h2:has-text("Manual Lead")',timeout=8000) if False else pg.wait_for_selector('text=Back to deals')
    chk('convert to deal opens the deal page',pg.locator('text=Back to deals').count()==1)
    pg.select_option('.grid.g2 select >> nth=0','won');pg.click('button:has-text("Save")');pg.wait_for_selector('.badge:has-text("won")')
    chk('deal marked won',True)
    pg.click('nav.tabs >> text=Tasks');pg.wait_for_selector('text=Onboarding')
    pg.locator('tr:has-text("Onboarding")').nth(4).wait_for();n=pg.locator('tr:has-text("Onboarding")').count();chk('won deal created the onboarding checklist',n==5)
    linked_task = pg.get_by_role('checkbox', name='Done: Onboarding:', exact=False).first
    with pg.expect_response(lambda r: '/tasks/' in r.url and r.request.method == 'PATCH') as response:
      linked_task.click()
    chk('task completes from the Tasks tab',response.value.ok)
    pg.get_by_text('Show completed tasks too').click()
    done = pg.locator('tr:has-text("Onboarding") input:checked').first
    done.wait_for()
    pg.reload()
    done.wait_for()
    with pg.expect_response(lambda r: '/tasks/' in r.url and r.request.method == 'PATCH') as response:
      done.click()
    chk('completed task can be reopened after reload', response.value.ok)
    # content: write, check, publish, view the public page
    pg.click('nav.tabs >> text=Content');pg.wait_for_selector('button:has-text("Create draft")');pg.fill('form input >> nth=0','Browser written guide');pg.click('text=Create draft');pg.wait_for_selector('h2:has-text("Edit")')
    pg.fill('textarea >> nth=0','## First point\n\nA clear paragraph for a busy owner, with a [link to services](/services/) and enough words to pass the check.\n\nA second paragraph so the article has some body to read.')
    pg.click('button:has-text("Save")');pg.wait_for_selector('text=Saved');pg.wait_for_timeout(700);pg.wait_for_selector('h3:has-text("Checks")');n=pg.locator('h3:has-text("Checks")').count();chk('checks panel shown',n>=1)
    pg.click('button:has-text("Publish now")');pg.wait_for_selector('.badge:has-text("published")')
    pg.goto(B+'/insights/browser-written-guide/');chk('public article renders from the template','Browser written guide' in pg.inner_text('h1') and 'A clear paragraph' in pg.inner_text('main'))
    chk('article keeps the site header and footer',pg.locator('header').count()>=1 and pg.locator('footer').count()==1)
    pg.goto(B+'/insights/');chk('article is listed on the insights page','Browser written guide' in pg.inner_text('main'))
    # media upload with a real file, resized in the browser
    pg.goto(B+'/admin/#/');pg.wait_for_selector('a.card');pg.click('a.card:has-text("Siyawat")');pg.click('nav.tabs >> text=Content');pg.click('nav.tabs >> text=Media');pg.wait_for_selector('input[type=file]')
    pg.set_input_files('input[type=file]','tests/fixture-image.png');pg.fill('input[placeholder^="Describe"]','A one pixel test image');pg.click('button:has-text("Upload")');pg.wait_for_selector('td:has-text("A one pixel test image")')
    chk('image uploaded and listed',True)
    src=pg.locator('td img').first.get_attribute('src');chk('uploaded image is served as WebP',urllib.request.urlopen(B+src).headers['Content-Type']=='image/webp')
    # redirects and link check
    pg.click('nav.tabs >> text=Redirects and links');pg.wait_for_selector('input[placeholder="/old-address"]');pg.fill('input[placeholder="/old-address"]','/old-ui-page');pg.fill('input[placeholder^="/new-address"]','/services/');pg.click('button:has-text("Save redirect")');pg.wait_for_selector('td:has-text("/old-ui-page")')
    chk('redirect saved',True)
    pg.click('button:has-text("Check links")');pg.wait_for_selector('text=No broken internal links');chk('link check passes',True)
    # newsletter dry run, health, report
    pg.click('nav.tabs >> text=Newsletter');pg.wait_for_selector('text=Write a newsletter');pg.fill('input[maxlength="200"]','Dry run subject');pg.fill('textarea','A body long enough for the dry run.');pg.click('button:has-text("Dry run")');pg.wait_for_selector('text=Nothing was sent')
    chk('newsletter dry run sends nothing',True)
    pg.click('nav.tabs >> text=Site health');pg.wait_for_selector('text=Website to CRM sync');chk('health panel shows sync and email',pg.locator('h3:has-text("Email")').count()==1)
    pg.click('nav.tabs >> text=Reports');pg.wait_for_selector('.report h1');rt=pg.inner_text('.report');chk('report shows the funnel and sources','From enquiry to client' in rt and 'Where leads came from' in rt)
    pg.click('nav.tabs >> text=Automation');pg.wait_for_selector('text=What runs by itself');pg.click('button:has-text("Run the rules now")');pg.wait_for_selector('text=marked late')
    chk('automation rules can be run and explain themselves',True)
    # isolation: a client sees none of Siyawat's data
    pg.goto(B+'/admin/#/');pg.wait_for_selector('a.card');pg.fill('form:has-text("Add a client") input >> nth=0','Beta Clinic');pg.click('text=Create client workspace');pg.wait_for_selector('h1:has-text("Beta Clinic")')
    chk('client has no newsletter or health tab',pg.locator('nav.tabs >> text=Newsletter').count()==0)
    pg.click('nav.tabs >> text=Leads');pg.wait_for_selector('text=No leads match');chk('Beta Clinic has none of the Siyawat leads','Browser Test Lead' not in pg.inner_text('body'))
    pg.click('nav.tabs >> text=Content');pg.wait_for_selector('text=Nothing here yet');chk('Beta Clinic has no content','Browser written guide' not in pg.inner_text('body'))
    # mobile
    pg.set_viewport_size({'width':390,'height':844});pg.goto(B+'/admin/#/');pg.wait_for_selector('a.card');chk('mobile client list has no sideways scroll',pg.evaluate('document.documentElement.scrollWidth')<=392)
    pg.screenshot(path='/tmp/panel-mobile.png')
    errs=[e for e in errs if '401' not in e and '404' not in e];chk('no console or CSP errors',not errs)
    if errs: print(errs[:3])
    pg.set_viewport_size({'width':1280,'height':900});pg.goto(B+'/admin/#/');pg.wait_for_selector('a.card');pg.screenshot(path='/tmp/panel-list.png')
finally:
  srv.kill();shutil.rmtree(d,ignore_errors=True)
print(sum(1 for _,c in res if c),'/',len(res))
