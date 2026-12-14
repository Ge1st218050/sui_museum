# -*- coding: utf-8 -*-
import os, json, numpy as np
from PIL import Image
root = r'D:\MINIMAX_work\suige-museum'
arr = np.asarray(Image.open(os.path.join(root,'assets','shot_08.jpg')).convert('RGB')).astype(np.int16)
H,W,_ = arr.shape
sub = arr[int(H*0.12):int(H*0.88)].reshape(-1,3)
q = (sub//8).astype(np.int32); key = q[:,0]*1024+q[:,1]*32+q[:,2]
vals,counts = np.unique(key, return_counts=True); k = vals[counts.argmax()]; bg = sub[key==k].mean(axis=0)
m = np.abs(arr-bg).sum(axis=2) > 15
mt = np.abs(arr-bg).sum(axis=2) > 10
xa,xb = int(0.025*W), int(0.15*W)
col = m[:, xa:xb].mean(axis=1)
isrow = col > 0.05
blocks=[]; y=0
while y<H:
    if isrow[y]:
        s=y
        while y<H and isrow[y]: y+=1
        blocks.append([s,y-1])
    else: y+=1
px0 = int(0.10*W)
for s,e in blocks:
    if e-s < 20 or s < 0.07*H or s > 0.87*H: continue
    prof = m[s:e+1, px0:int(0.25*W)].mean(axis=0)
    gap=None; x=0
    while x < len(prof):
        if prof[x] < 0.15:
            gs=x
            while x < len(prof) and prof[x] < 0.15: x+=1
            if x-gs >= 4: gap=(px0+gs, px0+x-1); break
        else: x+=1
    if gap is None: continue
    probe = gap[1]+10
    btop=None
    for y in range(max(1, s-int(0.03*H)), min(e+45, H-14)):
        if m[y,probe] and not m[y-1,probe]:
            seg = m[y:y+13, probe]
            if seg.all() and arr[y:y+13,probe].std(axis=0).max() < 9:
                btop=y; break
    print('block', round(s/H,3), round(e/H,3), 'gap', gap, 'probe', probe, 'btop', None if btop is None else round(btop/H,3), 's', round(s/H,3))
    if btop is not None:
        lo, hi = max(int(0.095*H), btop-int(0.045*H)), btop-4
        nx0 = gap[1]/W - 0.004
        rows = [y for y in range(lo, hi+1) if 0.003 < mt[y, int(nx0*W):int(0.95*W)].mean() < 0.35]
        print('   band', round(lo/H,3), round(hi/H,3), 'rows', len(rows), rows[:6], rows[-6:] if rows else [])
        if rows:
            g0,g1 = rows[0], rows[-1]
            sub2 = mt[g0:g1+1, int(nx0*W):int(0.95*W)]
            cols = np.where(sub2.mean(axis=0) >= 0.25)[0]
            print('   cols', (cols.min(), cols.max()) if len(cols) else None, 'n', len(cols))
