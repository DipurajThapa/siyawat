import sys, asyncio
from playwright.sync_api import sync_playwright
base, outdir = sys.argv[1], sys.argv[2]
jobs = [a.split('@') for a in sys.argv[3:]]  # route@width
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    for route, w in jobs:
        pg = b.new_page(viewport={'width': int(w), 'height': 900})
        pg.goto(base + route); pg.wait_for_timeout(300)
        h = pg.evaluate('document.body.scrollHeight')
        for y in range(0, h, 500): pg.evaluate(f'window.scrollTo(0,{y})'); pg.wait_for_timeout(60)
        pg.evaluate('window.scrollTo(0,0)'); pg.wait_for_timeout(300)
        name = (route.strip('/').replace('/', '_') or 'home') + f'_{w}.png'
        pg.screenshot(path=f'{outdir}/{name}', full_page=True)
        print(name, pg.evaluate('document.documentElement.scrollWidth'), pg.evaluate('document.documentElement.clientWidth'))
    b.close()
