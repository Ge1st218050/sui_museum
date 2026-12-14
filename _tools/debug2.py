# -*- coding: utf-8 -*-
import os, numpy as np
from PIL import Image
root = r'D:\MINIMAX_work\suige-museum'
arr = np.asarray(Image.open(os.path.join(root,'assets','shot_09.jpg')).convert('RGB')).astype(np.int16)
H,W,_ = arr.shape
bg = np.array([17.1,17.1,17.2])
m = np.abs(arr-bg).sum(axis=2) > 15
for s,e in [(352,444),(626,719),(1094,1189)]:
    sub = m[s:e+1, :int(0.3*W)]
    cols = np.where(sub.mean(axis=0) > 0.3)[0]
    print('block', s, e, 'cols with content:', cols.min(), cols.max(), 'as frac', round(cols.min()/W,3), round(cols.max()/W,3))
    # column profile
    prof = sub.mean(axis=0)
    print('  profile 0.10-0.22:', [round(float(v),2) for v in prof[int(0.10*W):int(0.22*W):4]])
