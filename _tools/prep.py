# -*- coding: utf-8 -*-
import os, json, glob
from PIL import Image

root = r'D:\MINIMAX_work\suige-museum'
src = os.path.join(root, '_src')
assets = os.path.join(root, 'assets')
prev = os.path.join(root, '_preview')
os.makedirs(assets, exist_ok=True)
os.makedirs(prev, exist_ok=True)

files = sorted(glob.glob(os.path.join(src, '17-12-32-*.jpg')))
info = []
for i, f in enumerate(files, 1):
    dst = os.path.join(assets, 'shot_%02d.jpg' % i)
    im = Image.open(f)
    w, h = im.size
    im.save(dst, quality=88)
    pw = 500
    ph = int(round(h * pw / w))
    p = im.convert('RGB').resize((pw, ph), Image.LANCZOS)
    p.save(os.path.join(prev, 'p_%02d.jpg' % i), quality=80)
    info.append({'id': i, 'w': w, 'h': h, 'kb': round(os.path.getsize(dst)/1024), 'src': os.path.basename(f)})

print(json.dumps(info, ensure_ascii=False))
