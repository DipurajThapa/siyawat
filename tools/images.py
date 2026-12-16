"""Builds optimised web images from the Siyawat Creatives (text-free art crops).
Usage: python3 tools/images.py "<folder with Banner N.png and Extra-*.png>"   (originals are never copied into the project)"""
import sys, json
from pathlib import Path
from PIL import Image
SRC = Path(sys.argv[1]); IMG = Path(__file__).resolve().parent.parent / 'public' / 'assets' / 'img'
# slug: (banner number, crop box). Crops keep only the artwork, never the baked-in headline, logo or kicker.
CROPS = {
 'home-hero': (1, (260, 0, 2048, 1420)), 'collab': (2, (1330, 0, 2720, 1400)),
 'branding': (5, (0, 0, 2048, 1380)), 'software': (6, (820, 0, 2048, 1420)), 'automation': (7, (0, 0, 2048, 1380)),
 'marketing': (8, (0, 0, 2048, 1400)), 'leadgen': (9, (0, 0, 2048, 1290)), 'brand-system': (10, (0, 0, 2048, 1380)),
 'websites': (11, (0, 0, 2048, 1380)), 'multi-agent': (12, (0, 0, 2048, 1320)),
 'analytics': (13, (0, 430, 1530, 1700)), 'operations': (14, (0, 430, 1530, 1750)),
 'designer': (15, (1850, 60, 3000, 1280)), 'engineering': (16, (1760, 0, 3000, 1200)),
}
EXTRA = {  # supplied as Extra-<file>.png
 'founder': ('founder', (0, 0, 1817, 1930)),       # crop removes the baked-in logo
 'wide-software': ('software-wide', None), 'wide-branding': ('branding-wide', None),
}
man = {}
def save(slug, im, wide=False):
    # two sizes: 480 px for small screens, 960 px covers a 480 px slot on 2x screens (wide banners get 1400)
    for tag, w in (('full', 1400 if wide else 960), ('640', 640 if wide else 480)):  # 'full' is saved first
        t = im.copy(); t.thumbnail((w, 4000), Image.LANCZOS)
        t.save(IMG / f'creative-{slug}-{tag}.webp', quality=74, method=6)
        if tag == 'full': man[slug] = [t.width, t.height]
        else: man[slug].append(t.width)
for slug, (n, box) in CROPS.items(): save(slug, Image.open(SRC / f'Banner {n}.png').convert('RGB').crop(box))
for slug, (f, box) in EXTRA.items():
    im = Image.open(SRC / f'Extra-{f}.png').convert('RGB'); save(slug, im.crop(box) if box else im, wide=box is None)
# share image for link previews: 1200 x 630 JPEG (the strategy banner, centre-cropped to 1.91:1)
sh = Image.open(SRC / 'Extra-strategy-share.png').convert('RGB'); w, h = sh.size; nh = round(w / 1.905); y0 = (h - nh) // 2
sh.crop((0, y0, w, y0 + nh)).resize((1200, 630), Image.LANCZOS).save(IMG.parent / 'og-share.jpg', quality=78, optimize=True, progressive=True)
(IMG / 'creative-manifest.json').write_text(json.dumps(man))
print(len(man), 'images', man)
