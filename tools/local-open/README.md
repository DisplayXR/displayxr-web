# local-open — disk HTML as localhost

WebXR (`inline-3d` included) needs a **secure context**. `file://` is not one, so a
double-clicked sample stays 2D even in the DisplayXR Browser. This helper does not
patch Chromium. It intercepts the DisplayXR Browser's HTML ProgId: `http(s)` still
goes straight to the browser; a file inside a project is served on
`http://<token>.localhost:17880/` and DisplayXR is pointed at that URL.

The served folder is the project: the folder that already has `js/inline3d.js`,
or else the git root, so sample imports like `../../js/inline3d.js` still resolve.
A file in neither (a download, a file on the desktop) is **not** served; it opens
on `file://` as before and stays 2D. This is a **developer-machine helper**, not a
published SDK API, and must not be documented as one.

## What keeps it safe

- **One origin per project.** Each project gets a random 16-hex token, and the
  token is the host name: `http://<token>.localhost:17880/`. Chromium resolves
  `*.localhost` to loopback and treats it as a secure context. A page from one
  project cannot read another project's files, and the tokens are random, so they
  cannot be worked out from a path.
- **Host check.** The server answers only `Host: <known token>.localhost:17880`
  (403 otherwise). That also stops DNS rebinding: a rebound attacker host name
  never matches.
- **No dot-files.** Any path segment starting with `.` is 404: `.git/`, `.env`,
  `.vscode/` and so on. No directory listings, nothing outside the project root.
- **Loopback only.** It binds `127.0.0.1` (and `::1` when present), and exits
  after an hour without a request. The next double-click starts it again.

## Install

DisplayXR Browser must already be the Windows default for `.html` / `http` /
`https` (Settings → Apps → Default apps). Then:

```powershell
powershell -ExecutionPolicy Bypass -File tools/local-open/install.ps1
```

That copies this folder to `%LOCALAPPDATA%\DisplayXR\local-open`, saves the
ProgId's current command, and points the ProgId at `open.cmd`. Double-click
`samples/hello-cube/index.html` and the address bar should be
`http://<token>.localhost:17880/samples/hello-cube/index.html`, not `file://`.

Needs Python 3 on `PATH` (`python` / `pythonw`). Re-run the install after a
browser update: Chromium may rewrite its ProgId when it updates.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File tools/local-open/install.ps1 -Uninstall
```

Puts back the ProgId command saved at install and stops the loopback server.

## What it does not do

- It does not make `file://` a secure context. The tab never stays on `file://`
  for a project file; a file outside a project stays on `file://` (2D).
- It does not bind anything other than loopback.
- It does not change the DisplayXR Browser binary or the `@displayxr/inline3d` package.
