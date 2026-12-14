# -*- coding: utf-8 -*-
import os, base64, json, pathlib
root = str(pathlib.Path(__file__).resolve().parent.parent)
assets = os.path.join(root, 'assets')
out = {}
for name in sorted(os.listdir(assets)):
    p = os.path.join(assets, name)
    if os.path.isfile(p) and name.lower().endswith(('.jpg', '.jpeg', '.png')):
        with open(p, 'rb') as f:
            data = base64.b64encode(f.read()).decode('ascii')
        mime = 'image/jpeg' if name.lower().endswith(('.jpg', '.jpeg')) else 'image/png'
        out['assets/' + name] = 'data:' + mime + ';base64,' + data
av = os.path.join(assets, 'avatars')
for name in sorted(os.listdir(av)):
    p = os.path.join(av, name)
    if os.path.isfile(p) and name.lower().endswith(('.jpg', '.jpeg', '.png')):
        with open(p, 'rb') as f:
            data = base64.b64encode(f.read()).decode('ascii')
        out['assets/avatars/' + name] = 'data:image/jpeg;base64,' + data
with open(os.path.join(root, 'assets-data.js'), 'w', encoding='utf-8') as f:
    f.write('window.MUSEUM_ASSETS = ')
    f.write(json.dumps(out, ensure_ascii=False))
    f.write(';\n')
print('files:', len(out), 'size MB:', round(os.path.getsize(os.path.join(root, 'assets-data.js'))/1048576, 2))
