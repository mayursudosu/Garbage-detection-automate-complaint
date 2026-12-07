"""Local static server for CleanStreet frontend that injects .env into /env.js.

Usage:
    python3 serve_frontend.py          # serves on http://localhost:8000
    python3 serve_frontend.py 8080     # serves on http://localhost:8080
"""

from __future__ import annotations

import json
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
FRONTEND_DIR = ROOT / "frontend"
ENV_FILE = ROOT / ".env"


def load_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        values[key] = val
    return values


class CleanStreetHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(FRONTEND_DIR), **kwargs)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/meisadmin":
            # Hidden admin portal entry point (not linked from anywhere in the app)
            self.path = "/admin.html"
        if path == "/env.js":
            env = load_dotenv(ENV_FILE)
            body = (
                f"window.__SUPABASE_URL__ = {json.dumps(env.get('SUPABASE_URL', ''))};\n"
                f"window.__SUPABASE_ANON_KEY__ = {json.dumps(env.get('SUPABASE_ANON_KEY', ''))};\n"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = ThreadingHTTPServer(("0.0.0.0", port), CleanStreetHandler)
    print(f"Serving CleanStreet frontend at http://localhost:{port} (reading .env)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
