# -*- coding: utf-8 -*-
import os, json
import numpy as np
from PIL import Image, ImageDraw

root = r'D:\MINIMAX_work\suige-museum'
assets = os.path.join(root, 'assets')
tools = os.path.join(root, '_tools')
sheet_dir = os.path.join(root, '_preview', 'sheets')
os.makedirs(sheet_dir, exist_ok=True)
os.makedirs(os.path.join(assets, 'avatars'), exist_ok=True)

seed = json.load(open(os.path.join(tools, 'seed.json'), encoding='utf-8'))

def load(name):
    return np.asarray(Image.open(os.path.join(assets, os.path.basename(name))).convert('RGB')).astype(np.int16)

def bg_color(arr):
    H, W, _ = arr.shape
    sub = arr[int(H*0.12):int(H*0.88), :, :].reshape(-1, 3)
    q = (sub // 8).astype(np.int32)
    key = q[:, 0]*1024 + q[:, 1]*32 + q[:, 2]
    vals, counts = np.unique(key, return_counts=True)
    k = vals[counts.argmax()]
    return sub[key == k].mean(axis=0)

def mask_of(arr, bg, thr=15):
    return np.abs(arr - bg).sum(axis=2) > thr

def runs(row, minlen):
    out = []
    x = 0
    n = len(row)
    while x < n:
        if row[x]:
            s = x
            while x < n and row[x]:
                x += 1
            if x - s >= minlen:
                out.append((s, x-1))
        else:
            x += 1
    return out

def snap_focus(arr, m, rough):
    H, W = m.shape
    x0, y0, x1, y1 = rough
    cx = int((x0+x1)/2*W)
    cy = int((y0+y1)/2*H)
    xa, xb = int(0.14*W), int(0.97*W)
    strip = m[max(cy-3, 0):cy+4, xa:xb]
    cols = np.where(strip.any(axis=0))[0]
    if len(cols) == 0:
        return None, 'no-strip'
    bx0, bx1 = int(cols.min())+xa, int(cols.max())+xa
    span = m[:, bx0:bx1+1]
    ratio = span.mean(axis=1)
    lim_top = max(0, int((y0-0.08)*H))
    lim_bot = min(H-1, int((y1+0.08)*H))
    top = cy; miss = 0
    while top-1 >= lim_top and miss < 4:
        if ratio[top-1] > 0.35:
            top -= 1; miss = 0
        else:
            miss += 1; top -= 1
    top += miss
    bot = cy; miss = 0
    while bot+1 <= lim_bot and miss < 4:
        if ratio[bot+1] > 0.35:
            bot += 1; miss = 0
        else:
            miss += 1; bot += 1
    bot -= miss
    nick_top = top
    blanks = 0
    for y in range(top-1, max(top-70, 0), -1):
        r = m[y, int(0.16*W):int(0.95*W)].mean()
        if 0.004 < r < 0.35:
            nick_top = y; blanks = 0
        elif r <= 0.004:
            blanks += 1
            if blanks >= 2:
                break
        else:
            break
    fx0 = 0.022
    fx1 = min(0.985, bx1/W + 0.015)
    fy0 = max(0.0, (nick_top-5)/H)
    fy1 = min(1.0, (bot+7)/H)
    return [round(fx0, 4), round(fy0, 4), round(fx1, 4), round(fy1, 4)], 'ok'

def detect_masks(arr, m, his, refs, log):
    H, W = m.shape
    mt = mask_of(arr, bg_color(arr), 10)
    xa, xb = int(0.025*W), int(0.15*W)
    col = m[:, xa:xb].mean(axis=1)
    isrow = col > 0.05
    blocks = []
    y = 0
    while y < H:
        if isrow[y]:
            s = y
            while y < H and isrow[y]:
                y += 1
            blocks.append([s, y-1])
        else:
            y += 1
    merged = []
    for b in blocks:
        if merged and b[0] - merged[-1][1] <= 8 and (b[1]-merged[-1][0]) <= 0.14*W:
            merged[-1][1] = b[1]
        else:
            merged.append(b)
    rects = []
    px0 = int(0.10*W)
    for s, e in merged:
        if e - s < 20:
            continue
        if s < 0.07*H or s > 0.87*H:
            continue
        fill = m[s:e+1, xa:xb].mean()
        if fill < 0.6:
            continue
        prof = m[s:e+1, px0:int(0.25*W)].mean(axis=0)
        gap = None
        x = 0
        while x < len(prof):
            if prof[x] < 0.15:
                gs = x
                while x < len(prof) and prof[x] < 0.15:
                    x += 1
                if x - gs >= 4:
                    gap = (px0+gs, px0+x-1)
                    break
            else:
                x += 1
        if gap is None:
            continue
        bc = (s+e)/2.0
        skip = False
        for h in his:
            if (h[1]-0.02)*H <= bc <= (h[3]+0.02)*H:
                skip = True; break
        avx0, avx1 = int(0.02*W), gap[0]
        crop = arr[s:e+1, avx0:avx1]
        score = None
        if crop.size:
            small = np.asarray(Image.fromarray(crop.astype(np.uint8)).resize((24, 24), Image.BILINEAR)).astype(np.int16)
            score = min(float(np.abs(small - r).mean()) for r in refs)
        log.append({'y': round(s/H, 3), 'score': None if score is None else round(score, 1), 'skip_his': skip})
        if skip:
            continue
        if score is not None and score < 26:
            continue  # this avatar is one of his
        av_x1 = gap[0]/W + 0.006
        rects.append([0.02, round(s/H-0.004, 4), round(av_x1, 4), round((e+1)/H+0.004, 4)])
        nx0 = gap[1]/W - 0.004
        probe = gap[1] + 10
        btop = None
        if probe < W-14:
            for y in range(max(1, s-int(0.03*H)), min(e+45, H-14)):
                if m[y, probe] and not m[y-1, probe]:
                    seg = m[y:y+13, probe]
                    if seg.all():
                        c = arr[y:y+13, probe]
                        if c.std(axis=0).max() < 9:
                            btop = y; break
        if btop is not None and btop >= s - 5:
            lo, hi = max(int(0.095*H), btop-int(0.045*H)), btop-4
        else:
            lo, hi = max(int(0.095*H), s-int(0.05*H)), s-3
        rows = []
        for y in range(lo, hi+1):
            r = mt[y, int(nx0*W):int(0.95*W)].mean()
            if 0.003 < r < 0.35:
                rows.append(y)
        groups = []
        for y in rows:
            if groups and y - groups[-1][-1] <= 4:
                groups[-1].append(y)
            else:
                groups.append([y])
        best = None
        for g in groups:
            if len(g) < 8:
                continue
            sub = mt[g[0]:g[-1]+1, int(nx0*W):int(0.95*W)]
            cols = np.where(sub.mean(axis=0) >= 0.25)[0]
            if len(cols) == 0 or cols.min() > 0.04*W:
                continue  # not left-aligned text
            if best is None or len(g) > len(best[0]):
                best = (g, cols)
        if best is not None:
            g, cols = best
            gt, gb = g[0], g[-1]
            nx1 = min(0.80, (int(nx0*W)+int(cols.max()))/W + 0.014)
            if nx1 - nx0 < 0.05:
                nx1 = nx0 + 0.25
            cand = [round(nx0, 4), round(gt/H-0.004, 4), round(nx1, 4), round((gb+1)/H+0.003, 4)]
        else:
            cand = None
        if cand is not None:
            cy = (cand[1]+cand[3])/2*H
            inside_his = any((h[1]-0.01)*H <= cy <= (h[3]+0.01)*H for h in his)
            if not inside_his and cand[1] >= 0.10:
                rects.append(cand)

    return rects

# avatars first (they double as reference images for recognising his avatars)
refs = []
for av in seed['avatars']:
    im = Image.open(os.path.join(assets, os.path.basename(av['src']))).convert('RGB')
    c = im.crop(tuple(av['box']))
    s = max(c.size)
    canvas = Image.new('RGB', (s, s), (255, 255, 255))
    canvas.paste(c, ((s-c.size[0])//2, (s-c.size[1])//2))
    canvas = canvas.resize((160, 160), Image.LANCZOS)
    canvas.save(os.path.join(assets, 'avatars', av['name'] + '.jpg'), quality=90)
    refs.append(np.asarray(canvas.resize((24, 24), Image.BILINEAR)).astype(np.int16))

report = []
out_ex = []
shots = {}
logs = {}
for ex in seed['exhibits']:
    arr = load(ex['img'])
    H, W, _ = arr.shape
    bg = bg_color(arr)
    m = mask_of(arr, bg)
    if 'manual_focus' in ex:
        focus, status = ex['manual_focus'], 'manual'
    else:
        focus, status = snap_focus(arr, m, ex['rough'])
        if focus is None:
            focus = ex['rough']
    his = [focus] + ex.get('his', [])
    log = []
    if 'manual_masks' in ex:
        masks = ex['manual_masks']
    else:
        masks = detect_masks(arr, m, his, refs, log)
    masks = masks + ex.get('extra_masks', [])
    logs[ex['id']] = log
    rec = dict(ex)
    for k in ('rough', 'manual_focus', 'manual_masks', 'his', 'extra_masks'):
        rec.pop(k, None)
    rec['w'] = int(W); rec['h'] = int(H)
    rec['focus'] = focus
    rec['masks'] = masks
    rec['bg'] = [int(v) for v in bg]
    out_ex.append(rec)
    shots[ex['id']] = (arr, focus, masks, status)
    report.append({'id': ex['id'], 'status': status, 'masks': len(masks)})

ids = [e['id'] for e in out_ex]
for i in range(0, len(ids), 2):
    pair = ids[i:i+2]
    tiles = []
    for pid in pair:
        arr, focus, masks, status = shots[pid]
        im = Image.fromarray(arr.astype(np.uint8))
        d = ImageDraw.Draw(im)
        H, W, _ = arr.shape
        for r in masks:
            d.rectangle([r[0]*W, r[1]*H, r[2]*W, r[3]*H], outline=(255, 40, 40), width=5)
        d.rectangle([focus[0]*W, focus[1]*H, focus[2]*W, focus[3]*H], outline=(0, 255, 120), width=7)
        tw = 400
        th = int(H*tw/W)
        tiles.append(im.resize((tw, th), Image.LANCZOS))
    hmax = max(t.size[1] for t in tiles)
    sheet = Image.new('RGB', (400*len(tiles)+10*(len(tiles)-1), hmax), (30, 30, 30))
    x = 0
    for t in tiles:
        sheet.paste(t, (x, 0)); x += 410
    sheet.save(os.path.join(sheet_dir, 'sheet_%s.jpg' % '_'.join(p[-2:] for p in pair)), quality=85)

seed_out = {'site': seed['site'], 'identities': seed['identities'], 'exhibits': out_ex}
with open(os.path.join(root, 'data.js'), 'w', encoding='utf-8') as f:
    f.write('window.MUSEUM_SEED = ')
    f.write(json.dumps(seed_out, ensure_ascii=False, indent=1))
    f.write(';\n')

print(json.dumps(report, ensure_ascii=False))
print(json.dumps(logs, ensure_ascii=False))
