"""Local launcher for the snowfall app: keeps lake temperatures fresh and serves the page.

Run:  python3 serve.py [--port 8642] [--no-open]
Publish:  python3 serve.py --build _site
"""
import argparse
import json
import math
import os
import re
import shutil
import subprocess
import threading
import time
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
TEMPS = os.path.join(ROOT, "js", "lake-temps.js")
CELLS = 95 * 195  # must match LAKE_GRID in js/lake-mask.js
URL = ("https://apps.glerl.noaa.gov/erddap/griddap/GLSEA_ACSPO_GCS.json"
       "?sst%5B(last)%5D%5B(41.2):6:(49.1)%5D%5B(-92.3):6:(-75.95)%5D")
REFRESH_SECONDS = 12 * 3600
RETRY_SECONDS = 600
lock = threading.Lock()
last_try = 0.0


def refresh_lake_temps(force=False):
    """Download NOAA's latest lake surface analysis. On failure the existing file is kept."""
    global last_try
    with lock:
        age = time.time() - os.path.getmtime(TEMPS) if os.path.exists(TEMPS) else math.inf
        if not force and (age < REFRESH_SECONDS or time.time() - last_try < RETRY_SECONDS):
            return
        last_try = time.time()
        try:
            out = subprocess.run(["curl", "-sf", "--max-time", "30", URL], capture_output=True, check=True).stdout
            rows = json.loads(out)["table"]["rows"]
            if len(rows) != CELLS:
                raise ValueError(f"expected {CELLS} cells, got {len(rows)}")
            date = rows[0][0][:10]
            if not re.fullmatch(r"\d{4}-\d\d-\d\d", date):
                raise ValueError("unexpected date")
            temps = ",".join("" if r[3] is None else f"{float(r[3]):.1f}" for r in rows)
            text = ("// Great Lakes surface temperature (°C) from NOAA GLERL's GLSEA analysis, on LAKE_GRID.\n"
                    "// Rewritten by serve.py. Empty values are land.\n"
                    f"const LAKE_TEMPS = {{ date: '{date}', csv: '{temps}' }};\n")
            with open(TEMPS + ".tmp", "w", encoding="utf-8") as f:
                f.write(text)
            os.replace(TEMPS + ".tmp", TEMPS)
            print(f"Lake temperatures updated ({date})")
        except (subprocess.SubprocessError, OSError, ValueError, KeyError, IndexError, TypeError) as e:
            print(f"Lake temperatures not updated: {e}")


def saved_date(text):
    """Date of a lake-temps.js file, or '' if it isn't exactly the format written above."""
    m = re.search(r"^const LAKE_TEMPS = \{ date: '(\d{4}-\d\d-\d\d)', csv: '([-\d.,]*)' \};\n\Z", text, re.M)
    return m[1] if m and m[2].count(",") == CELLS - 1 else ""


def version():
    """Such as 'Version 1.23 · Dec 16, 2026': the number of saved changes, and the date of the last one."""
    def git(*args):
        return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, check=True, text=True).stdout.strip()
    try:
        if git("rev-parse", "--is-shallow-repository") != "false":
            raise ValueError("the full history is needed to count changes")
        return f"Version 1.{int(git('rev-list', '--count', 'HEAD'))} · {git('log', '-1', '--format=%cd', '--date=format:%b %d, %Y')}"
    except (subprocess.SubprocessError, OSError, ValueError) as e:
        print(f"No version number: {e}")
        return ""


def single_page():
    """index.html with our own scripts and styles inside it, so the page can't load with a file missing or out of date."""
    def read(name):
        with open(os.path.join(ROOT, name), encoding="utf-8") as f:
            return f.read()

    def script(m):
        code = read(m[1])
        if re.search(r"</script|<!--", code, re.I):
            raise ValueError(f"{m[1]} can't be placed inside the page")
        return f"<script>\n{code}</script>"

    page, styles = re.subn(r'<link rel="stylesheet" href="style\.css">', lambda m: f"<style>\n{read('style.css')}</style>", read("index.html"))
    page, scripts = re.subn(r'<script src="(js/[\w-]+\.js)"></script>', script, page)
    page, versions = re.subn(r'(<p id="version">)[^<]*', lambda m: m[1] + version(), page)
    if styles != 1 or versions != 1 or not scripts or 'src="js/' in page:
        raise ValueError("index.html doesn't have the expected script, style and version tags")
    return page


def build(target, live_site):
    """Write the publishable site. If NOAA is down, keep the newest temperatures already online."""
    refresh_lake_temps(force=True)
    if live_site:
        r = subprocess.run(["curl", "-sfL", "--max-time", "30", live_site.rstrip("/") + "/js/lake-temps.js"],
                           capture_output=True)
        online = r.stdout.decode("utf-8", "replace")
        with open(TEMPS, encoding="utf-8") as f:
            current = saved_date(f.read())
        if saved_date(online) > current:
            with open(TEMPS, "w", encoding="utf-8") as f:
                f.write(online)
            print(f"Kept the online lake temperatures ({saved_date(online)})")
    os.makedirs(target)  # fails rather than overwrite an existing folder
    with open(os.path.join(target, "index.html"), "w", encoding="utf-8") as f:
        f.write(single_page())
    for name in ("manifest.webmanifest", "sw.js"):
        shutil.copy(os.path.join(ROOT, name), target)
    shutil.copytree(os.path.join(ROOT, "icons"), os.path.join(target, "icons"))
    os.makedirs(os.path.join(target, "js"))
    shutil.copy(TEMPS, os.path.join(target, "js"))  # only read by the next build, above
    print(f"Site written to {target}")


class Server(ThreadingHTTPServer):
    request_queue_size = 64  # browsers open many connections at once


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?")[0] == "/js/lake-temps.js":
            refresh_lake_temps()
        super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8642)
    p.add_argument("--no-open", action="store_true")
    p.add_argument("--build", metavar="DIR", help="write the publishable site to a new folder and exit")
    p.add_argument("--live-site", default="", help="published address, used if NOAA is unavailable")
    a = p.parse_args()
    if a.build:
        build(a.build, a.live_site)
        raise SystemExit(0)
    url = f"http://localhost:{a.port}"
    try:
        server = Server(("127.0.0.1", a.port), partial(Handler, directory=ROOT))
    except OSError:
        print(f"Port {a.port} is in use; the app is probably already running at {url}")
        if not a.no_open:
            webbrowser.open(url)
        raise SystemExit(0)
    print(f"SnowFall: {url}  (Ctrl+C to stop)")
    if not a.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
