# -*- coding: utf-8 -*-
"""测试用：把页面 POST 上来的导出结果写到 _preview/ 下。
    python _tools/recv.py   然后页面 POST http://127.0.0.1:8766/save?name=xxx
"""
import http.server
import pathlib
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent / "_preview"


class H(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(n)
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        name = (q.get("name") or ["out.bin"])[0]
        p = ROOT / name
        p.write_bytes(body)
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(str(p.stat().st_size).encode())

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    http.server.ThreadingHTTPServer(("127.0.0.1", 8766), H).serve_forever()
