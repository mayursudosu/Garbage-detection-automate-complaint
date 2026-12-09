"""Local static server for CleanStreet frontend that injects .env into /env.js.

Usage:
    python3 serve_frontend.py          # serves on http://localhost:8000
    python3 serve_frontend.py 8080     # serves on http://localhost:8080
    python3 serve_frontend.py 8000 0.0.0.0   # also reachable from other devices on your network (e.g. a phone)
"""

from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
FRONTEND_DIR = ROOT / "frontend"
ENV_FILE = ROOT / ".env"
BACKEND_ENV_FILE = ROOT / "backend" / ".env"
SIGN_EXPIRES_SEC = 3600
MAX_SIGN_PATHS = 200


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
        if path.rstrip("/") == "/meisadmin":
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

    def do_POST(self):
        route = self.path.split("?", 1)[0]
        if route not in ("/admin-api/sign-photos", "/admin-api/delete-photos"):
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 64_000:
                return self._json(413, {"error": "Request too large."})
            body = json.loads(self.rfile.read(length) or b"{}")
            token = str(body.get("token") or "")
            paths = [p for p in body.get("paths") or [] if isinstance(p, str) and p and ".." not in p]
            if not token or len(paths) > MAX_SIGN_PATHS:
                return self._json(400, {"error": "Bad request."})
            env = {**load_dotenv(ENV_FILE), **load_dotenv(BACKEND_ENV_FILE)}
            url = env.get("SUPABASE_URL", "").rstrip("/")
            anon = env.get("SUPABASE_ANON_KEY", "")
            service = env.get("SUPABASE_SERVICE_ROLE_KEY", "")
            bucket = env.get("SUPABASE_STORAGE_BUCKET", "complaint-photo")
            if not (url and anon and service):
                return self._json(500, {"error": "Admin storage API is not configured (need SUPABASE_SERVICE_ROLE_KEY in .env)."})

            # 1. Verify the admin session token (raises -> HTTP error if invalid/expired).
            try:
                _supabase_post(f"{url}/rest/v1/rpc/admin_whoami", anon, {"p_token": token})
            except urllib.error.HTTPError:
                return self._json(401, {"error": "Admin session expired or invalid."})
            if not paths:
                return self._json(200, {"urls": {}} if route == "/admin-api/sign-photos" else {"deleted": 0})

            if route == "/admin-api/delete-photos":
                _supabase_request(
                    f"{url}/storage/v1/object/{bucket}",
                    service,
                    {"prefixes": paths},
                    method="DELETE",
                )
                return self._json(200, {"deleted": len(paths)})

            # 2. Sign with the service-role key, which never leaves this server.
            signed = _supabase_post(
                f"{url}/storage/v1/object/sign/{bucket}",
                service,
                {"expiresIn": SIGN_EXPIRES_SEC, "paths": paths},
            )
            urls = {
                row["path"]: f"{url}/storage/v1{row['signedURL']}"
                for row in signed or []
                if row.get("signedURL") and row.get("path")
            }
            return self._json(200, {"urls": urls})
        except (ValueError, urllib.error.URLError) as exc:
            return self._json(502, {"error": f"Storage request failed: {exc}"})

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def _supabase_request(url: str, key: str, payload: dict, method: str = "POST"):
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        method=method,
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read() or b"null")


def _supabase_post(url: str, key: str, payload: dict):
    return _supabase_request(url, key, payload, method="POST")


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    # Local-only by default; pass 0.0.0.0 explicitly to expose it on the network.
    host = sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1"
    server = ThreadingHTTPServer((host, port), CleanStreetHandler)
    print(f"Serving CleanStreet frontend at http://{host}:{port} (reading .env)")
    if host != "127.0.0.1":
        print("Warning: reachable from other devices on this network.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
