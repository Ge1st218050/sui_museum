# -*- coding: utf-8 -*-
import os, json
import numpy as np
from PIL import Image, ImageDraw
root = r'D:\MINIMAX_work\suige-museum'
assets = os.path.join(root,'assets')

def bg_color(arr):
    H, W, _ = arr.shape
    sub = arr[int(H*0.12):int(H*0.88), :, :].reshape(-1, 3)
    q = (sub // 8).astype(np.int32)
    key = q[:, 0]*1024 + q[:, 1]*32 + q[:, 2]
    vals, counts = np.unique(key, return_counts=True)
    k = vals[counts.argmax()]
    return sub[key == k].mean(axis=0)

specs = [
    ('av_blue', 'shot_01.jpg', 0.62),
    ('av_cat',  'shot_09.jpg', 0.35),
    ('av_blob', 'shot_12.jpg', 0.25),
    ('av_duo',  'shot_05.jpg', 0.66),
    ('av_hat',  'shot_04.jpg', 0.31),
]
tiles = []
for name, src, yf in specs:
    arr = np.asarray(Image.open(os.path.join(assets, src)).convert('RGB')).astype(np.int16)
    H, W, _ = arr.shape
    bg = bg_color(arr)
    m = np.abs(arr - bg).sum(axis=2) > 15
    xa, xb = int(0.02*W), int(0.16*W)
    col = m[:, xa:xb].mean(axis=1)
    isrow = col > 0.05
    blocks = []
    y = 0
    while y < H:
        if isrow[y]:
            s = y
            while y < H and isrow[y]:
                y += 1
            blocks.append((s, y-1))
        else:
            y += 1
    merged = []
    for b in blocks:
        if merged and b[0] - merged[-1][1] <= 8:
            merged[-1] = (merged[-1][0], b[1])
        else:
            merged.append(b)
    target = yf*H
    s, e = min(merged, key=lambda b: abs((b[0]+b[1])/2 - target))
    prof = m[s:e+1, :int(0.3*W)].mean(axis=0)
    cols = np.where(prof > 0.5)[0]
    cols = cols[cols < int(0.2*W)]
    x0 = int(cols.min()) if len(cols) else xa
    # right edge: first column after x0 where the profile drops (gap before the bubble)
    x1 = x0
    for x in range(x0+10, int(0.3*W)):
        if prof[x] < 0.15:
            x1 = x; break
    else:
        x1 = int(0.16*W)
    box = (max(0, x0-2), max(0, s-2), min(W, x1+2), min(H, e+2))
    im = Image.open(os.path.join(assets, src)).convert('RGB').crop(box)
    w, h = im.size
    side = max(w, h)
    canvas = Image.new('RGB', (side, side), tuple(int(v) for v in bg))
    canvas.paste(im, ((side-w)//2, (side-h)//2))
    canvas = canvas.resize((160, 160), Image.LANCZOS)
    canvas.save(os.path.join(assets, 'avatars', name + '.jpg'), quality=92)
    tiles.append((name, canvas, box, (w, h)))

w = 170*len(tiles)
sheet = Image.new('RGB', (w, 190), (20,20,20))
for i, (n, t, box, sz) in enumerate(tiles):
    sheet.paste(t, (i*170, 0))
d = ImageDraw.Draw(sheet)
for i, (n, t, box, sz) in enumerate(tiles):
    d.text((i*170+6, 166), '%s %s %s' % (n, box, sz), fill=(255,255,255))
sheet.save(os.path.join(root, '_preview', 'avatars_sheet.jpg'), quality=90)
print('ok')
