# -*- coding: utf-8 -*-
"""把 styles.css / app.js 打包成 source-data.js。

file:// 下 fetch 读不到本地文件，导出单文件网页时改用这里打包的源码。
改过 app.js 或 styles.css 之后，重新跑一次：
    python _tools/source_data.py
"""
import json
import pathlib

root = pathlib.Path(__file__).resolve().parent.parent
payload = {
    "css": (root / "styles.css").read_text(encoding="utf-8"),
    "js": (root / "app.js").read_text(encoding="utf-8"),
}
text = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
out = root / "source-data.js"
out.write_text("window.MUSEUM_SOURCE = " + text + ";\n", encoding="utf-8")
print(out, out.stat().st_size, "bytes")
