"""Packs Masterview's product photos into the sheets the map's 3D view uses (public/mapa-3d).

The app loads new and changed photos from Masterview by itself (src/lib/mapa/photos.ts). Run this when they are many
(it takes up to 256), or if a photo was replaced under the same link.
  1. Save {"SKU": "url", …} as JSON, from: select json_object_agg(sku, raw->>'Image URL') from mv_products where raw->>'Image URL' <> ''
  2. python3 scripts/fotos3d.py urls.json folder-for-downloads     (needs Pillow)
Each photo is cropped to the product. Photos already in the folder are not downloaded again.
"""
import hashlib, json, math, os, sys, urllib.parse, urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from PIL import Image, ImageChops

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'mapa-3d')
SIZE, PAD, SIDE = 4096, 2, 84  # a photo's area is SIDE², whatever its shape


def download(job):
    sku, url, path = job
    if os.path.exists(path):
        return None
    p = urllib.parse.urlsplit(url.strip())
    if p.scheme != 'https' or not p.netloc.endswith('.amazonaws.com'):
        return f'{sku}: {p.netloc}'
    clean = urllib.parse.urlunsplit((p.scheme, p.netloc, urllib.parse.quote(p.path, safe='/%+'), p.query, ''))
    error = ''
    for _ in range(3):
        try:
            data = urllib.request.urlopen(urllib.request.Request(clean, headers={'User-Agent': 'Mozilla/5.0'}), timeout=15).read(3_000_000)
            with open(path, 'wb') as f:
                f.write(data)
            return None
        except Exception as e:
            error = str(e)
    return f'{sku}: {error}'


def crop(job):
    sku, path = job
    try:
        src = Image.open(path).convert('RGBA')
    except Exception:
        return None
    img = Image.new('RGBA', src.size, 'white')
    img.alpha_composite(src)
    img = img.convert('RGB')
    w, h = img.size
    r, g, b = img.getpixel((w - 4, int(h * .08)))
    if b > 180 and r < 90 and g > 100:  # the blue CONGELADO ribbon
        img.paste((255, 255, 255), (int(w * .8), 0, w, int(h * .6)))
    white = Image.new('RGB', img.size, 'white')
    mask = ImageChops.difference(img, white).convert('L').point(lambda v: 255 if v > 14 else 0)
    box = mask.getbbox()
    if not box or box[2] - box[0] < 12 or box[3] - box[1] < 12:
        box = (0, 0, w, h)
    img, mask = img.crop(box), mask.crop(box)
    shape = max(.25, min(3.2, img.width / img.height))
    # The product's average color, for the sides of its box
    mean = Image.composite(img, white.crop(box), mask).resize((1, 1), Image.BOX).getpixel((0, 0))
    cover = max(.15, sum(mask.histogram()[128:]) / (mask.width * mask.height))
    color = '%02x%02x%02x' % tuple(max(0, min(255, round(255 - (255 - v) / cover))) for v in mean)
    W, H = round(SIDE * math.sqrt(shape)), round(SIDE / math.sqrt(shape))
    return sku, img.resize((W, H), Image.LANCZOS).tobytes(), W, H, color


def main():
    urls = json.load(open(sys.argv[1]))
    folder = sys.argv[2]
    os.makedirs(folder, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    skus = sorted(urls)
    at = {s: os.path.join(folder, s) for s in skus}
    with ThreadPoolExecutor(16) as ex:
        failed = [f for f in ex.map(download, [(s, urls[s], at[s]) for s in skus]) if f]
    with ProcessPoolExecutor(6) as ex:
        photos = [p for p in ex.map(crop, [(s, at[s]) for s in skus if os.path.exists(at[s])], chunksize=40) if p]
    photos.sort(key=lambda p: (-p[3], -p[2], p[0]))
    sheets, places = [], {}
    x = y = row = 0
    for sku, data, W, H, color in photos:
        if sheets and x + W + PAD > SIZE:
            x, y, row = 0, y + row, H + PAD
        if not sheets or y + H + PAD > SIZE:
            sheets.append(Image.new('RGB', (SIZE, SIZE), 'white'))
            x, y, row = 0, 0, H + PAD
        sheets[-1].paste(Image.frombytes('RGB', (W, H), data), (x, y))
        places[sku] = [len(sheets) - 1, x, y, W, H, color, hashlib.md5(urls[sku].encode()).hexdigest()[:8]]  # the link's mark, as in ic_product_photos
        x += W + PAD
    for old in os.listdir(OUT):
        if old.startswith('fotos-') and old.endswith('.webp'):
            os.remove(os.path.join(OUT, old))
    with ThreadPoolExecutor(4) as ex:
        list(ex.map(lambda k: sheets[k].save(os.path.join(OUT, f'fotos-{k + 1}.webp'), quality=74, method=4), range(len(sheets))))
    with open(os.path.join(OUT, 'fotos.json'), 'w') as f:
        json.dump({'size': SIZE, 'sheets': len(sheets), 'photos': places}, f, separators=(',', ':'))
    print(f'{len(places)} photos in {len(sheets)} sheets, {len(failed)} not downloaded', *failed[:10], sep='\n')


if __name__ == '__main__':
    main()
