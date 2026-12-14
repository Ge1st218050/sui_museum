# -*- coding: utf-8 -*-
import os
from PIL import Image, ImageDraw
root = r'D:\MINIMAX_work\suige-museum'
names = ['av_blue','av_cat','av_blob','av_duo','av_hat']
tiles = []
for n in names:
    im = Image.open(os.path.join(root,'assets','avatars',n+'.jpg')).convert('RGB')
    tiles.append(im)
w = 160*len(tiles) + 10*(len(tiles)-1)
sheet = Image.new('RGB', (w, 190), (20,20,20))
x = 0
for t in tiles:
    sheet.paste(t, (x, 0)); x += 170
d = ImageDraw.Draw(sheet)
for i, n in enumerate(names):
    d.text((i*170+6, 166), n, fill=(255,255,255))
sheet.save(os.path.join(root,'_preview','avatars_sheet.jpg'), quality=90)
print('ok')
