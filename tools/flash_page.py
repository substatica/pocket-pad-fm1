#!/usr/bin/env python3
"""The flash page (web/) on this computer:  python tools/flash_page.py [--port 8137] [--no-browser] [--prepare]

Copies the built firmware into web/firmware/ with its checksums, then serves web/ on localhost, where browsers allow
WebUSB, Web Serial and Web MIDI. --prepare only does the copying: web/ can then go to any https host as it is.
Needs tools/build_base.sh and tools/build.sh to have run. No packages needed.
"""
import argparse
import datetime
import functools
import hashlib
import http.server
import json
import pathlib
import re
import sys
import webbrowser

ROOT = pathlib.Path(__file__).resolve().parent.parent
FILES = {"app": "build/PocketHost.bin", "boot": "build/base/boot.bin", "install": "build/base/install.bin",
         "restore": "build/base/restore.bin"}


def firmware_version():
    """Pocket Pad FM-1's version, as the sketch says it (FIRMWARE_VERSION) and answers it over MIDI."""
    m = re.search(r'FIRMWARE_VERSION\[\] = "([^"]+)"', (ROOT / "sketches/PocketHost/PocketHost.ino").read_text(encoding="utf-8"))
    return m.group(1)


def prepare():
    missing = [f for f in FILES.values() if not (ROOT / f).exists()]
    if missing:
        sys.exit(f"!! missing {', '.join(missing)}: run tools/build_base.sh and tools/build.sh first")
    out = ROOT / "web" / "firmware"
    out.mkdir(exist_ok=True)
    meta = {}
    for key, f in FILES.items():
        src = ROOT / f
        data = src.read_bytes()
        (out / src.name).write_bytes(data)
        built = datetime.datetime.fromtimestamp(src.stat().st_mtime).strftime("%Y-%m-%d %H:%M")
        meta[key] = {"file": src.name, "sha256": hashlib.sha256(data).hexdigest(), "built": built}
    meta["app"]["version"] = firmware_version()
    (out / "firmware.json").write_text(json.dumps(meta, indent=1) + "\n")


class Handler(http.server.SimpleHTTPRequestHandler):
    # not from the Windows registry, where .js is sometimes text/plain and modules then do not load
    extensions_map = {".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", "": "application/octet-stream"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=8137)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--prepare", action="store_true")
    a = ap.parse_args()
    prepare()
    if a.prepare:
        return
    url = f"http://localhost:{a.port}/"
    server = http.server.ThreadingHTTPServer(("127.0.0.1", a.port), functools.partial(Handler, directory=str(ROOT / "web")))
    print(f"{url}  (open it in Chrome or Edge; Ctrl+C stops it)", flush=True)
    if not a.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
