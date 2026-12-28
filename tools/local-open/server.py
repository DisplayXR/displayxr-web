"""Loopback file server for DisplayXR local HTML.

Every mounted project gets its own origin, http://<token>.localhost:17880/, so a
page opened from one folder cannot read another. *.localhost is loopback to
Chromium and a secure context, so inline-3d / WebXR can run. file:// cannot.

What it refuses:
- any Host header other than <known token>.localhost:17880 (this also defeats
  DNS rebinding: a rebound attacker hostname never matches);
- any path segment that starts with "." (.git, .env, .vscode, ...);
- anything that resolves outside the mount root, and directory listings.

Only mounts written by launch.py are served, and the process binds loopback only
(127.0.0.1, plus ::1 when available). It exits after IDLE_SECONDS without a
request; launch.py starts it again on the next open.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import socket
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

PORT = 17880
IDLE_SECONDS = int(os.environ.get("DXR_LOCAL_OPEN_IDLE_SECONDS", "3600"))
STATE_DIR = Path(os.environ.get("LOCALAPPDATA", ".")) / "DisplayXR" / "local-open"
MOUNTS_PATH = STATE_DIR / "mounts.json"
PID_PATH = STATE_DIR / "server.pid"

TOKEN_RE = re.compile(r"^[0-9a-f]{16}$")
MOUNT_HOST_RE = re.compile(r"^([0-9a-f]{16})\.localhost:%d$" % PORT)
HEALTH_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}", f"[::1]:{PORT}"}
NO_SUCH_FILE = str(STATE_DIR / "__no_such_file__")

# Samples load glTF / splats / video; stock types miss several of these.
EXTRA_TYPES = {
    ".mjs": "text/javascript",
    ".wasm": "application/wasm",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".bin": "application/octet-stream",
    ".spz": "application/octet-stream",
    ".ply": "application/octet-stream",
    ".ksplat": "application/octet-stream",
    ".sog": "application/octet-stream",
    ".ktx2": "image/ktx2",
    ".webm": "video/webm",
    ".mp4": "video/mp4",
}

_last_request = time.monotonic()


def load_mounts() -> dict[str, Path]:
    try:
        data = json.loads(MOUNTS_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    out = {}
    if not isinstance(data, dict):
        return out
    for token, raw in data.items():
        if isinstance(token, str) and TOKEN_RE.match(token) and isinstance(raw, str):
            p = Path(raw)
            if p.is_dir():
                out[token] = p.resolve()
    return out


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _host(self) -> str:
        return (self.headers.get("Host") or "").strip().lower()

    def _mount_root(self) -> Path | None:
        m = MOUNT_HOST_RE.match(self._host())
        if not m:
            return None
        return load_mounts().get(m.group(1))

    def _guard(self) -> bool:
        """True when the request may proceed; otherwise an error was sent."""
        global _last_request
        _last_request = time.monotonic()
        if self.path.split("?", 1)[0] == "/__dxr/health" and self._host() in HEALTH_HOSTS:
            body = json.dumps({"ok": True, "pid": os.getpid()}).encode("ascii")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
            return False
        if self._mount_root() is None:
            self.send_error(403, "Unknown host")
            return False
        return True

    def do_GET(self):
        if self._guard():
            super().do_GET()

    def do_HEAD(self):
        if self._guard():
            super().do_HEAD()

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404, "Directory listing disabled")
        return None

    def translate_path(self, path):
        root = self._mount_root()
        if root is None:
            return NO_SUCH_FILE
        path = unquote(path.split("?", 1)[0].split("#", 1)[0])
        parts = [p for p in re.split(r"[\\/]", path) if p]
        # No "..", and no dot-files or dot-folders anywhere in the path.
        if any(p.startswith(".") or ":" in p for p in parts):
            return NO_SUCH_FILE
        candidate = (root.joinpath(*parts) if parts else root).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            return NO_SUCH_FILE
        return str(candidate)


def serve(httpd: ThreadingHTTPServer) -> threading.Thread:
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return t


class V6Server(ThreadingHTTPServer):
    address_family = socket.AF_INET6


def main():
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    for ext, mime in EXTRA_TYPES.items():
        mimetypes.add_type(mime, ext)

    servers = [ThreadingHTTPServer(("127.0.0.1", PORT), Handler)]
    try:
        servers.append(V6Server(("::1", PORT), Handler))
    except OSError:
        pass  # no IPv6 loopback; Chromium falls back to 127.0.0.1

    PID_PATH.write_text(str(os.getpid()), encoding="ascii")
    try:
        for s in servers:
            serve(s)
        while time.monotonic() - _last_request < IDLE_SECONDS:
            time.sleep(5)
    except KeyboardInterrupt:
        pass
    finally:
        for s in servers:
            s.shutdown()
            s.server_close()
        try:
            if PID_PATH.read_text(encoding="ascii").strip() == str(os.getpid()):
                PID_PATH.unlink(missing_ok=True)
        except OSError:
            pass


if __name__ == "__main__":
    try:
        main()
    except OSError as exc:
        sys.stderr.write(f"local-open server failed: {exc}\n")
        sys.exit(1)
