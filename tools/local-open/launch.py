"""Open a local HTML file in DisplayXR as http://127.0.0.1 — a secure context.

http(s) and chrome: URLs pass straight through. Local paths / file:// are mounted
on the loopback server (see server.py) as http://<token>.localhost:17880/, one
origin per project, so inline-3d can acquire a session.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PORT = 17880
DEFAULT_BROWSER = Path(r"C:\Program Files\DisplayXR\Browser\chrome.exe")
STATE_DIR = Path(os.environ.get("LOCALAPPDATA", ".")) / "DisplayXR" / "local-open"
MOUNTS_PATH = STATE_DIR / "mounts.json"
LOG_PATH = STATE_DIR / "launch.log"
HERE = Path(__file__).resolve().parent

PASSTHROUGH = (
    "http://",
    "https://",
    "about:",
    "chrome:",
    "chrome-extension:",
    "devtools:",
    "edge:",
    "data:",
)


def browser_path() -> Path:
    """The installed DisplayXR Browser: the installer records it in
    HKLM\\Software\\DisplayXR\\Browser\\InstallPath (the user may pick the folder)."""
    try:
        import winreg  # noqa: PLC0415 - Windows only

        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(
                    winreg.HKEY_LOCAL_MACHINE, r"Software\DisplayXR\Browser", 0, winreg.KEY_READ | view
                ) as key:
                    install, _ = winreg.QueryValueEx(key, "InstallPath")
                exe = Path(install) / "chrome.exe"
                if exe.is_file():
                    return exe
            except OSError:
                continue
    except ImportError:
        pass
    return DEFAULT_BROWSER


def log(msg: str) -> None:
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    line = msg.rstrip() + "\n"
    try:
        with LOG_PATH.open("a", encoding="utf-8") as fh:
            fh.write(line)
    except OSError:
        pass


def strip_arg(arg: str) -> str:
    arg = arg.strip()
    if len(arg) >= 2 and arg[0] == arg[-1] and arg[0] in "\"'":
        arg = arg[1:-1]
    return arg


def coalesce_target(args: list[str]) -> str:
    """Rebuild a path cmd.exe split on spaces (e.g. C:\\Users\\SR Laptop\\file.html).

    Chromium's --single-argument flag treats the rest of the command line as one
    value. open.cmd is not Chromium, so an unquoted %1 becomes several argv
    tokens. Prefer the joined string when that path exists — a truncated first
    token can also exist (this machine has C:\\Users\\SR next to 'SR Laptop').
    """
    parts = [strip_arg(a) for a in args if strip_arg(a)]
    if not parts:
        return ""
    if len(parts) == 1:
        return parts[0]
    joined = " ".join(parts)
    if Path(joined).exists() or joined.lower().startswith("file:"):
        return joined
    return parts[0]


def is_passthrough(arg: str) -> bool:
    lower = arg.strip().lower()
    return lower.startswith(PASSTHROUGH)


def to_path(arg: str) -> Path | None:
    arg = strip_arg(arg)
    if not arg:
        return None
    if arg.lower().startswith("file:"):
        parsed = urllib.parse.urlparse(arg)
        path = urllib.parse.unquote(parsed.path)
        if parsed.netloc and parsed.netloc.lower() not in ("", "localhost", "127.0.0.1"):
            path = "//" + parsed.netloc + path
        if re.match(r"^/[A-Za-z]:", path):
            path = path[1:]
        return Path(path)
    candidate = Path(arg)
    if candidate.exists() or re.match(r"^[A-Za-z]:[\\/]", arg) or arg.startswith("\\\\"):
        return candidate
    return None


def find_root(html: Path) -> Path | None:
    """The project folder to serve, so ../../js/inline3d.js (samples) resolves.

    Prefer a folder that already has the SDK, then a git root. A file in neither
    (a download, a desktop file) gets None and is left on file://: serving its
    whole folder would let that page read every file next to it.
    """
    start = html.resolve().parent
    found_sdk = None
    cur = start
    seen: set[Path] = set()
    while cur not in seen:
        seen.add(cur)
        if (cur / "js" / "inline3d.js").is_file():
            found_sdk = cur
        if (cur / ".git").exists():
            return found_sdk or cur
        if cur.parent == cur:
            break
        cur = cur.parent
    return found_sdk


def load_mounts() -> dict[str, str]:
    try:
        data = json.loads(MOUNTS_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def mount(root: Path) -> str:
    """Return the root's token, making a random one the first time.

    The token is the page's origin (<token>.localhost), so it must not be
    guessable from the path: a page from one project must not be able to name
    another project's origin.
    """
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    mounts = load_mounts()
    key = str(root.resolve())
    for token, raw in mounts.items():
        if os.path.normcase(raw) == os.path.normcase(key):
            return token
    token = secrets.token_hex(8)
    mounts[token] = key
    tmp = MOUNTS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(mounts, indent=2), encoding="utf-8")
    os.replace(tmp, MOUNTS_PATH)
    return token


def server_up() -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/__dxr/health", timeout=0.4) as resp:
            return resp.status == 200
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def ensure_server() -> None:
    if server_up():
        return
    creation = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    if os.name == "nt":
        creation |= 0x08000000  # CREATE_NO_WINDOW
    subprocess.Popen(
        [sys.executable.replace("pythonw.exe", "python.exe"), str(HERE / "server.py")],
        cwd=str(STATE_DIR),
        creationflags=creation if os.name == "nt" else 0,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
    )
    for _ in range(40):
        if server_up():
            return
        time.sleep(0.05)
    raise RuntimeError("local-open server did not start on 127.0.0.1:%s" % PORT)


def open_browser(url: str | None = None) -> None:
    exe = browser_path()
    if not exe.is_file():
        raise FileNotFoundError(f"DisplayXR Browser not found: {exe}")
    subprocess.Popen([str(exe), "--single-argument", url] if url else [str(exe)])


def main(argv: list[str]) -> int:
    args = list(argv)
    no_open = False
    if "--no-open" in args:
        args.remove("--no-open")
        no_open = True
    while args and args[0] in ("--", "--single-argument"):
        args = args[1:]

    if not args:
        if not no_open:
            open_browser()
        return 0

    target = coalesce_target(args)
    if is_passthrough(target):
        log(f"pass {target}")
        if not no_open:
            open_browser(target)
        return 0

    path = to_path(target)
    if path is None or not path.exists():
        log(f"missing {target}")
        # Last resort: let Chromium try (file:// still won't weave).
        if not no_open:
            open_browser(target)
        return 1

    path = path.resolve()
    if path.is_dir():
        index = path / "index.html"
        if not index.is_file():
            log(f"pass dir without index.html {path}")
            if not no_open:
                open_browser(str(path))
            return 0
        path = index

    root = find_root(path)
    if root is None:
        # Not in a project: keep it on file:// (2D) rather than expose its folder.
        log(f"pass not-in-project {path}")
        if no_open:
            sys.stdout.write(path.as_uri() + "\n")
        else:
            open_browser(path.as_uri())
        return 0

    token = mount(root)
    ensure_server()

    rel = path.relative_to(root).as_posix()
    url = f"http://{token}.localhost:{PORT}/{urllib.parse.quote(rel, safe='/')}"
    log(f"open {path} -> {url}")
    if no_open:
        sys.stdout.write(url + "\n")
        return 0
    open_browser(url)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as exc:  # noqa: BLE001 — launcher must not throw into pythonw
        log(f"error {exc}")
        raise
