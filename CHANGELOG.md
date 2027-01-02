# Changelog — `@displayxr/inline3d`

Versioning follows [`docs/sdk-stability.md`](docs/sdk-stability.md). Read that first: the core
entry points (`.`, `./three`) are frozen for 1.x, while the **scene subpaths** (`./viewer`,
`./splat`, `./model`) are a preview tier whose options may change in any release. Entries below say
which tier they touch, because that is what tells you whether an upgrade can move your pixels.

## Unreleased

## 1.75.0 — 2026-12-31

### Added — `./depth-control` (preview): let visitors set the 3D depth

- `addDepthControl(wall)` adds a "..." button with "3D depth" and "Restore 3D defaults". One value for
  every model, splat and `addScene` window on the page, on top of the depth you authored, remembered for
  your site. It shows only while such a scene is on the page in 3D. Position, range, texts and colours
  can be changed.
- `depthSetting(wall)` is the same without our UI: `value`, `set()`, `reset()`, `on('change')`.
- Photos and videos are not scaled: their depth is in the picture.

### Added — core: `wall.setDepthScale(k)`

- Multiplies every rendered scene's `ipdFactor` and `parallaxFactor` together on the way to the display;
  your own rigs are not written to. `wall.depthScale`, `wall.depthScaleAvailable` and the
  `depthscalechange` event read it. 1 is the default and changes nothing.

### Added — `/model` (preview): `glass: { front, follow }` and `handle.setGlass()`

- `front` is the share of the model's depth in front of the glass (default a third); `follow: false`
  keeps the front view's position instead of keeping that share as the model turns. The defaults are
  unchanged.

### Changed — `./splat` (PlayCanvas engine): `autoQuality`

- A fast device that was busy while the page loaded is back at the full resolution about 20 s sooner, and a
  remembered lower setting is tried one step up after 30 s instead of 2 minutes.
- A device that is too slow at any resolution is remembered after about 10 s at the lowest one (it took over a
  minute), and the next visit starts there without trying a higher one in the first 2 minutes.
- At 30 frames a second it no longer rests a little under the target when a device warms up: it goes one small
  step lower.

### Added — `/splat` (PlayCanvas): `handle.setConvergence(distance | null, { snap })`

- Moves only the zero-disparity plane of a camera rig, eased: a "focus" slider next to a depth slider.
  Unlike `setFocus` it leaves the orbit pivot alone. `null`, a new asset, `setRig`, `setView` and
  `setFocus` return to their own convergence. `handle.rig.convergenceDefault` is the asset's own.

### Fixed — `/splat` (PlayCanvas): `setStereo()` right after `addSplat()` made the scene fail to load

- `setStereo` or `setDepthEnvelope` called before the engine had loaded threw during start-up and
  took the scene with it. They now apply from the first frame. A bad `setStereo` argument throws at
  the call; any other queued call that fails is reported and skipped.

## 1.74.0 — 2026-12-29

### Added — `./splat` (PlayCanvas engine): `autoQuality`

- With `autoQuality: true` the SDK finds out how much this device can draw smoothly, by measuring the
  frames that arrive. A fast device shows the full picture; a slow one gets a lower render scale. With
  `autoQuality: { count: true }` a Streamed SOG also gets fewer splats; turn that on for scenes whose
  coarser levels you have checked. Frames missed while the page scrolls count too, and the detail that was
  too much for a scroll does not come back when the scroll ends. `target: 'auto'` takes an even 30 frames
  a second and a better picture where 60 is out of reach. If lowering does not help (a 30 Hz display, a busy page), the detail
  comes back. `onChange` and `handle.stats().autoQuality` say what it did and why. Off by default, and a
  `renderScale` or `perf.splatBudget` you set is left alone.
- When even the lowest setting is not smooth, `target: 'auto'` goes to an even 30 frames a second, and what that
  leaves goes back to the picture: `first: 'scale'` (default) or `first: 'splats'` says which part first.
  `target: 25` accepts a slower rate for more detail.

### Fixed — `./splat` (PlayCanvas engine)

- `handle.stats()` now includes the window's frame clock in 3D (`frameIntervalMs`, `cbMs`, `paced`), as
  on every other scene window.
- `setRenderScale()` no longer restarts the viewer easing: a new buffer size moves no projection.

### Added — `/call`: a `mic` event for a microphone that was slow to open

- After the warning `mic-slow`, the new `mic` event says `{ state: 'ready' }` when the microphone has
  arrived and is being sent, or `{ state: 'failed' }` if it did not open. A page no longer has to watch
  `localStream` for it.

### Added — `./splat` (PlayCanvas engine): a warning when splats are drawn in no order

- If the browser fails to compile the shader that computes the splat centres, the scene still appears, but not
  sorted back to front: parts can be missing, and it looks faster than it is. The console now says so, once.

## 1.73.1 — 2026-12-27

### Fixed — `/call`: a camera or microphone that is slow to open no longer blocks joining

- `addCall()` waited for the camera without a limit, so with an overloaded camera driver nobody could
  join. After 10 s with the permission granted (time on the permission prompt does not count), the
  call now goes on without the camera or microphone and adds it when it arrives. Until then
  `handle.camera` is `'pending'`; then the new `camera` event says `{ state: 'ready' }`, or `error`
  says why it failed. New `warning` codes: `camera-slow`, `mic-slow`.

## 1.73.0 — 2026-12-27

### Changed — `/model` (and `/viewer`): a third of the model in front of the glass, at every angle

- `addModel`'s default framing now keeps a third of the model's depth in front of the glass and two
  thirds behind **as the model turns**, on both engines. Before, the plane was fixed at load at the
  surface's 75th-percentile depth, so a long or lopsided model could end up mostly in front of the
  glass, or wholly behind it, at some angles. **This moves pixels**: size and turn pivot are unchanged,
  depth placement is not. `framing: 'area'` keeps the previous rule.
- `handle.frame.screenPlaneZ` is the plane at yaw 0, pitch 0. A `frame:` of your own, a `screenPlaneZ`
  you set, or a saved copy of `handle.frame` stays a fixed plane, as before.
- Fixed: with PlayCanvas, a model with quantized positions (`KHR_mesh_quantization`, what
  `gltf-transform optimize` writes) fell back to the bounding box. It now gets the same framing as its
  uncompressed version, so its size and turn pivot can change slightly too.
- `SceneViewer.fitTo(center, extent, { glassPoints })` gives a page's own subject the same rule.

## 1.72.1 — 2026-12-26

### Fixed — `/splat`, `/model`: PlayCanvas splats are no longer blurred or black on Chromium 160 (Android, Linux)

- Chromium 160's OpenGL shader compiler rejects a helper in the engine's splat shader that nothing
  uses, because it takes a long array as a parameter. The splat was then spread over the whole tile
  or not drawn. The SDK now removes the helper before the shader compiles. Pictures are unchanged
  everywhere else.

### Fixed — `/splat`: Space typed in a text field is no longer swallowed

- With the pointer resting on a splat window, Space reset the focus even while the user was
  typing in an input, textarea, select or contenteditable element, and the space was lost. The key is
  now left alone there. Space still resets the focus everywhere else.

## 1.72.0 — 2026-12-21

### Changed — core: `installHint()` takes `offset` and `zIndex`, and sits below modal layers

- New options `offset: { x, y }` (pixels, or any CSS length such as
  `'calc(56px + env(safe-area-inset-bottom))'`) and `zIndex`. Page CSS can set `--dxr-hint-x`,
  `--dxr-hint-y` and `--dxr-hint-z` instead (they win over the options), for example under a
  breakpoint.
- The default stacking order is now 900 (was the top of the page): the chip stays above ordinary page
  chrome and below typical modal sheets and fullscreen viewers. Additive; nothing else changes.

## 1.71.0 — 2026-12-20

### Added — core: `installHint()`, an opt-in "View in 3D" chip for the 2D fallback

- `installHint({ position, text, href, onShow, onDismiss })` puts one compact chip in a corner of a
  page that is in its 2D fallback, linking (new tab) to `https://displayxr.org/get?from=<page URL>`.
  It uses the same gate as `inline3DAvailable()`, so it never appears inside the DisplayXR Browser.
  One click on its close button hides it, and the dismissal is kept in `localStorage`
  (`dxr-install-hint-dismissed`) where storage is available. Returns `{ shown, element?, remove() }`.
- Opt-in only: the SDK never shows it on its own. Additive to the core entry (`.`); nothing existing
  changes. Guidance: [authoring guide](docs/authoring-inline-3d.md#an-install-hint-for-2d-visitors--installhint).

### Changed — samples load PlayCanvas 2.25.0 (samples only; no SDK change)

- The splat, model, call and Shopify samples and the cursor e2e pages now load `playcanvas@2.25.0`
  (was 2.24.0), and it is the recommended pin. Compared with 2.24.0 on a 3D panel and a 3D tablet:
  same stereo, splat look, depth and frame rate. The peer range (`>=2.22.3 <3`) is unchanged, so apps pinned to an
  earlier engine keep working. 2.25.0 also reads SOG version 3, which 2.24.0 drew smeared.

## 1.70.1 — 2026-12-16

### Fixed in `./call`: a call through a relay could freeze for a moment when its relay was renewed

- A call through a relay moves to a new relay before its credentials expire. After that move the SDK
  set the same codec and bitrate on the camera again, and Chromium restarts the video encoder for
  that. On some hardware the picture could stop in both directions for a second or two. The sender is
  now left alone when nothing changes.

## 1.70.0 — 2026-12-16

### Fixed in `./call`: an Android camera sent a few frames per second to a desktop peer

- With `videoCodec: 'auto'`, an Android sender switches to its hardware H.264 encoder, but only
  where H.264 was negotiated, and a desktop peer never negotiates it (the desktop browser cannot
  encode H.264). So an Android device kept encoding side-by-side VP9 in software, at a few frames
  per second. It now switches to hardware **H.265** where H.264 is not available and both ends
  negotiated H.265. Same rule otherwise (Android only, VP9 not hardware, `encodingInfo` says
  hardware), same encode watchdog (no frame for 2.5 s: that codec is not tried again in that call,
  and the sender picks again: H.265 after a failed H.264 where it holds, else VP9).
- New decode watchdog: a peer that receives H.264 or H.265 but decodes no frame with it for 10 s
  (30 s once it has decoded frames with it) tells the sender, which sends it VP9 for the rest of the
  call. Before, that peer's tile stayed frozen.
- New forced choice `videoCodec: 'h265'` (for testing).

## 1.69.2 — 2026-12-16

### Fixed — `./call` (preview tier): the self view could disappear behind another participant's tile on Android

- With the phone held sideways at the start of a call and then turned upright, the self view kept its
  labels but its picture was missing where it overlaps another tile. Its canvas is now made known to the
  browser before the other tiles. A self view first turned on during the call can still be affected.

## 1.69.1 — 2026-12-15

### Fixed — `./camera`, `./call` (preview tier): `frameRate` / `cameraFrameRate` was ignored on a first visit

- Before the camera permission is saved, the SDK opens the default camera without any request. Where
  that is the DisplayXR 3D camera, it was kept at its full rate. The open camera is now asked for the
  page's rate. Pages that set no rate are unchanged.

## 1.69.0 — 2026-12-15

### Fixed — a very wide or very tall tile showed a distorted picture (`./call` with `tileAspect: 'fill'`, `addCameraView` with `aspect: 'fill'`)

- The crop stopped at an aspect of 4:1 (or 0.3:1) while the tile itself went further, so the picture was
  stretched to fit: a thin strip on a phone held in landscape showed people squashed. The crop now has
  the tile's own aspect.

### Fixed — `rectCover: 'auto'` on Android showed a stretched picture after a resize (core; default on `./splat`, `./model`, `./call` with `layout: 'none'`)

- The browser on Android keeps weaving a tile while it moves or resizes, so the 2D cover was woven as a
  left/right pair: one picture, twice as wide and doubled, for about a second after every change (for
  example when a tablet is turned). `'auto'` now raises no cover there. `rectCover: { ... }` still does.

### Fixed — `./call`, `./camera` (preview tier): a 3D camera turned on its side showed a double image

- A tablet or phone turned so that its two lenses are one above the other delivers one upright eye
  on the same track, and the SDK still cut it into two halves. The self view and the call now follow
  the frame's shape: one eye is shown and sent as mono, and the pair comes back when the device is
  turned back. This also holds for a camera opened while turned.
- The sender announces the change with a new `hello`. A receiver also checks the frames themselves,
  so it shows a turned sender correctly when that sender runs an older SDK.
- `camera.format`, `stereo`, `width` and `height` follow. New: `camera.on('format', cb)`.

### Fixed — a live side-by-side video could show two different pictures in the two eyes

- A tile that draws each eye separately took the left and the right half from the `<video>` one after
  the other, and the browser can replace the picture in between: wrong depth on moving things, or a
  flicker, mostly on a busy device. Both eyes now come from the same picture. Affected: the tiles and
  self view of `./call`, `addCameraView()`, `addVideo()` with `cornerRadius` or `feather` or during a
  2D/3D transition, and `./player` with `fit` or a letterbox band. Needs WebCodecs (`VideoFrame`);
  without it nothing changes.

### Fixed — `./call`: a relayed call ended when its relay credentials expired

- The TURN credentials of a join were used for the whole call, and the hosted server's last 10 minutes
  without a key (an hour with one). A call through a relay now asks for fresh ones before that and
  moves to a new relay without a gap; a reconnect after an outage also uses fresh ones. Direct calls
  ask for nothing. Your own `iceServers` are never replaced.
- Protocol `dxr-signal/1`: new message `turn`. It needs the updated server; against an older one the
  call behaves as before. Custom adapters can offer the same with `renewIceServers()`.

## 1.68.0 — 2026-12-15

### Added — `./lift` (preview tier): the chip says why 3D did not start

- `handle.setLiftState('unavailable', reason)` with `download`, `failed` or `timeout`: the spinner
  stops and the chip stays visible with the reason and *Exit*, until the next `waiting` or `ready`.
  "Starting 3D…" used to spin with no end when the converter's model could not be downloaded.
  New: `handle.liftReason`, `reason` on `liftstatechange`, `liftReason` in `liftCapabilities()`.
  Without a reason nothing changes.
- Built-in Convert: an `unavailable` from before the user asked is no longer applied to the new lift,
  so Exit and Convert again really starts over.

### Fixed — `./player` (preview tier): a list of sources stopped at the first file that failed

- `addPlayer`, `attachPlayer`, `setSource()` and playlist titles: a candidate that errors before its
  first frame now gives way to the next one in the list. The player used to commit to the first file
  `canPlayType` accepted, so a browser whose answer is wrong (it says "probably" for a sound codec it
  cannot decode) showed a black tile although the next file would have played.
- The handle's `'error'` event now fires only when no candidate is left, and the SDK controls then
  show "This video could not be played." With a single source the event is unchanged.

### Fixed — `./call`: no microphone looked unmuted to the others

- A participant whose microphone was refused or missing (or who joined with `audio: false`) is now
  shown as muted to everyone else, and as unmuted once `setMic()` opens one. `handle.muted` still
  reports the user's own choice.

## 1.67.0 — 2026-12-14

### Added — `./splat` (preview tier): named viewpoints, `views` in a `.sog`

- **The reader.** A `.sog`'s `meta.json` (and a Streamed SOG's `lod-meta.json`) may carry an
  ordered `views` list next to its `camera` block, in `extras.displayxr.views` (or a top-level
  `views` beside a top-level `camera`). An entry is `{ id, name, ref: "camera" }` (the default view,
  by reference) or a full block read by the same validator as `camera` (`convention: "opencv"`
  required in each). Additive: `camera` stays one object, nothing changes version, and a file with
  no `views` reads exactly as before. A bad entry, a duplicate id or a second `ref` is dropped on
  its own with a warning; a `ref` whose camera block is refused is dropped, never filled in. A
  view's rig follows the waterfall's order unchanged (caller › entry › block present › display);
  with no `intrinsics` it takes the default view's resolved lens, with no `focus.point` a camera-rig view looks
  straight ahead at the default view's convergence distance, while a display-rig view keeps the fit
  centre and fit size and takes only its heading. No cloud pass per view. A display-rig
  view is placed by the definition the native viewer shares: pivot = the focus point, orbit = the
  absolute heading of its `rest` (roll dropped), size = virtual display height
  `|focus.point| · H / N` from the browser's display info (the virtual eye stands at `rest`); its
  `dxr` factors are declared.
- **A block's `focus.point` is read in its rest-camera frame** (model point = `rest.position +
  R(rest.rotation) · focus.point`), as the native viewer reads it — for `camera` and every entry.
  Unchanged for a block whose `rest` is the identity (every lifted photo).
- **`handle.views`** (frozen `{ id, name, rig, thumbnail, isDefault }`), **`handle.view`**
  (the current id; `null` after `setRig`), **`handle.setView(idOrIndex, { transition, ms })`** and
  **`handle.onViewChange`** — PlayCanvas backend; Spark lists `views` read-only and its `setView`
  throws, as does `controls:'page'`. Latest wins: an overtaken call resolves `{ superseded: true }`.
  The pose resets to the view's rest, as `setRig` does.
- **The move.** One transition, `'move'` (default): a smooth interpolation of
  the rig's pose and parameters between ANY two views — display ↔ camera and big jumps included —
  ported from displayxr-common's `dxr_rig_transition` (exact convert-then-lerp: position linear,
  orientation slerped, convergence in diopters, FOV in angle, ipd / parallax linear; no comfort
  clamp). Smoothstep-eased; its length (800 ms for a short hop, +300 ms per unit of move size,
  at most 2000 ms) and its mid-flight stereo dip (40 % for a hop, down to 15 % for a big move)
  scale with the size of the move — the native viewer's numbers and size metric, so both viewers
  pace a step alike. A newer `setView` flies on from wherever the viewer is, mid-flight included.
  `'cut'` places the view at once, when the page asks or, with a warning, when a rig cannot be
  interpolated. A file entry's `transition` key is ignored. The viewer ease does not glide the eyes
  across a rig switch the page itself declared (new `ViewerEase.hold()`). A camera-rig view far outside the capture's
  ±15° gets a console warning, never a refusal. None of these timings has been checked on a 3D
  panel yet.
- **The chrome** (`viewpoints: 'ui'`, the default, with two or more views): prev / next chevrons and
  a label (`Fountain · camera · 2 / 3`) at the bottom of the tile; the label opens the list. Keys
  only while the tile has focus: PageDown / `]`, PageUp / `[`, Home. `viewpoints: 'api'` keeps the
  API without the chrome; `false` does not read the list. `docs/playcanvas-adapter.md` §Viewpoints.

### Fixed — lift: Explore works on cross-origin and `file://` pictures, and is offered only when it can run

- **Cross-origin pictures.** The frame is now read with `getImageData` when the browser refuses `convertToBlob`
  (every picture on a `file://` page, and one served by another site). Explore used to fail before asking the runtime.
- **Explore is hidden**, not greyed out, while the runtime's converter is failed, absent, turned off or still
  downloading, and appears when the browser reports it usable.
- **A converter that was asleep** (the runtime unloads an idle one) is a wait: the chip says it is starting and
  Explore goes on by itself. Only a real failure, or no answer in 180 s (was 90), is reported.
- **After a failure** the converter's live state is read again instead of hiding Explore for a minute; a 404 is
  no longer remembered; the chip names the step that failed, and the console has the detail.

### Fixed — lift built-in: the chip follows a player that moves its video without resizing it

- A player can park its `<video>` above the page until playback starts and then slide it into
  place at the same size. The chip's host was re-derived only on a size change or a rendered
  frame, and a native live lift renders no frames, so with Convert turned on before pressing play
  the chip stayed above the top of the page. The host is now re-derived on the media events that go
  with such a move and on pointer activity.

### Fixed — call: a peer that comes back after a long drop keeps its tile and reconnects at once

- **The tile no longer disappears.** A peer that rejoined within 2.5 s of the server letting it go reused the
  "left" tile together with its removal timer, so a slower link could end up connected with no tile until a
  reload. It now gets a fresh tile (#449).
- **The redial no longer waits out the outage's backoff** (up to about 30 s). A rejoin or a restart ask from the
  other side shows the peer is reachable, so the backoff resets and the redial goes out in about 1 s (#449).

### Fixed — lift: the Convert chip keeps off player buttons that appear late

- A player can hide its top bar until the pointer arrives, so the chip could end up over one of its buttons. The
  corner is now tested again while the pointer moves over the element. When all four corners hold a control, the
  chip steps down from the top-right corner, within the top third (#448).

## 1.66.0 — 2026-12-08

### Docs: where the glass goes on a display rig

- `docs/making-3d-look-right.md` rule 1 and the authoring guide now give a target: for a subject on
  a display rig, about a third of its depth (its range along the view axis) in front of the glass
  and two thirds behind, inside the comfort limits, holding as the subject turns. All-behind is a
  deliberate choice (under a 2D UI), not a default. A world on a camera rig follows rule 4. The page
  checker's `depth` check warns when a display-rig subject has almost nothing in front (#437, #438).

### Added — core: `close()` on the unsupported result is a no-op

- `createInline3D()` / `sharedInline3D()` now return `{ supported: false, trackingState: 'unknown',
  close() }` where inline 3D is unavailable: `close()` does nothing. A page that closes its wall on
  `pagehide` without checking `supported` first no longer throws "wall.close is not a function" in
  the 2D fallback. Additive; `Inline3DUnsupported.close` is optional in the types, so a page's own
  `{ supported: false }` literal passed to `addCall` and the like still typechecks.

### Changed — lift built-in: the chip keeps off the player's own buttons

- On a native lift (the browser's Convert to 3D) the chip tests the corners of the element for page
  controls before it shows and takes the first free one: top-right, top-left, bottom-left,
  bottom-right. With none free it stays top-right. It is tested again each time the chip comes
  back and once 0.4 s later, and never moved from under the pointer. A page that lifts its own
  media keeps the fixed top-right chip.

### Added — lift built-in (`tools/lift-builtin`): the browser's Convert state; the chip waits visibly

- **The built-in reports its live-lift count to the browser** (`POST displayxr-lift://convert`
  `{"lifts": n}`; `__dxrLift.convertState: true`). The DisplayXR Browser keeps one "Convert to 3D"
  state per tab, read by its shortcut, its app menu and its context menu; only the lift world knows
  when a lift ends (the chip's *Exit*, a toggle-off, an eviction), so the bundle reports after a lift
  is established, when a handle is disposed and from `cancelAll()`. One request at a time, always
  the full count. A browser that does not serve the host costs one console line; nothing throws.
  Contract: `docs/lift-builtin.md` § Convert state, `tools/lift-builtin/BROWSER-SYNC.md` §4.
- **A lift started by `convertMain` follows the player.** Players replace their `<video>` element
  between clips (a pre-roll, the next item); the old element leaves the document and its lift ends
  with it. The next main video is now converted in its place (looked for up to 8 s), and the count
  reported to the browser stays up over the gap. The chip's Exit, a toggle-off and `cancelAll` end
  the following. A lift started at a point (`convertAt`) is for that element and does not follow.
- **A report of 0 says when the lift was lost** (`"lost": true`): the following gave up, as opposed
  to Exit or a toggle-off. The browser can then convert the player another way.
- **No side-by-side frame when leaving explore.** On Resume and Exit the explore canvas left the 3D
  session one frame before it was hidden and showed its two views side by side for that frame. It
  is now hidden first and leaves the session two frames later.
- **`__dxrLift.convertMain(type, hint)` / `mainMedia(type)`** (#426, listed here because the browser's
  shortcut uses them with the report above): convert the document's main video with no pick point.
- **Fix: "Starting 3D…" no longer disappears while the converter warms** (`./lift` chip, native mode).
  The chip auto-hid after 2.5 s even while the runtime's converter was still warming, so a conversion
  asked for from a keyboard shortcut showed nothing for seconds. It is now held visible while the
  label says "Starting 3D…" and released on READY or on failure; the 2.5 s auto-hide applies after
  that. `createAutoHide().hold(on, reason)` takes a reason, so keyboard focus and the wait are
  separate holds (`hold(on)` is unchanged: reason `'focus'`).

### The DisplayXR Browser's 2D/3D keys: hear conversion, hint "already 3D"

The DisplayXR Browser's key plan (from v1.14.0): Ctrl+Shift+1 = 3D, 2 = 2D, 3 = switch 2D/3D,
4 = "Convert video to 3D" (converts the video the browser picks on screen).
Auto-3D no longer has a key: the address-bar icon and the menu item turn it on and off.

- **New event `liftchange`** (core, additive): `on('liftchange', ({element, on, state}) => …)` on the
  manager and on every handle. Fires when the browser starts or stops converting a page element
  from 2D to 3D (its `dxr-lift` attribute moves), whoever asked: right-click Convert to 3D or the
  page's own `lift()`. The browser's Ctrl+Shift+4 converts the picture on screen without touching a
  page element, so it fires nothing here. Read-only, light DOM only, and the
  SDK observes nothing until a page subscribes. The 2D/3D keys need no new event: they arrive as the
  existing `hardwaredisplaystatechange` / `renderingmodechange`.
- **New hint `data-inline3d-no-lift`**: on an element, an ancestor or `<html>`, it says "already 3D".
  The browser's built-in conversion (right-click Convert to 3D, `convertMain`) ranks such media after
  the rest when it picks the page's main video, and logs a warning when the user converts it anyway.
  Ctrl+Shift+4 picks its video on screen and does not read the hint. It never blocks the user's key. A
  page that weaves its own tile gets the same treatment automatically: the SDK keeps
  `data-inline3d-weaving` on `<html>` while any of its windows is registered.
- **Page checker: `browser-chords`** (`check_files` / `check_url`, WARN only). It presses
  Ctrl+Shift+1..4 at the loaded page and warns when the page `preventDefault()`s one, since the
  browser takes those keys first.
- Docs: a *browser's keys* section in the authoring guide. The auto-3D shim README and the
  browser-integration proposal now say auto-3D has no key (it was Ctrl+Shift+3, which becomes the
  window's 2D/3D switch); it stays on the address-bar icon and the menu.

## 1.65.1 — 2026-12-04

### Call: recover from a dead signalling socket; 3D tiles show at once on Windows

- **Fix: a signalling socket that dies without closing is noticed and reopened** (`dxrSignaling`).
  After a host's Wi-Fi drop, other peers' sockets could stay "open" but dead for about 100 s, so
  their reconnect requests were lost. The client now reconnects with the same id when nothing (not
  even a pong) arrives for `deadMs` (new option, default 2.5 × `pingMs`), pings a non-hosted server
  every 5 s (the hosted server keeps 20 s), and retries at once on the browser's `online` event.
  The dev server gains `idleMs` / `--idle-ms`. Host-only drop on a 3-way LAN call: 133 s → 24 s (#422).
- **Fix: a new 3D tile no longer waits 4.8 s to appear on Windows** (call UI). The tile's cover was
  fully opaque, so the browser culled the canvas under it and never reported the tile woven;
  `firstWoven` then waited for its cap. The cover is now just short of opaque (0.996). Share and
  camera tiles: 4.8 s → about 0.1 s (#423).

## 1.65.0 — 2026-12-03

### Call: `cameraFrameRate` option; reconnect faster after a network drop

- **New call option `cameraFrameRate`** (`@displayxr/inline3d/call`, preview tier; also `frameRate` on
  `openCamera` of `/camera`). The rate the camera is opened at (an `ideal` constraint); default 60, so
  nothing changes unless a page asks. On a 3D tablet in a call, opening the DisplayXR Browser's 3D
  Camera at 30 made the runtime rectify only the pairs taken (its camera thread fell from about 56 %
  to 42 % of a core) and the panel weave about 20 % more frames; head tracking keeps the full camera
  rate. The self view and the sent video update 30 times a second.
- **Fix: a peer dropped by a network blip is redialled above its last generation** (call transport).
  When signalling reported a peer as left and back, the offerer started again at generation 1 while
  the other side could still hold a higher one from the recovery ladder, so the pair stayed down
  for 30 s or more. Measured on a 4-way offline call with a 20–45 s Wi-Fi drop: 44 s → 21 s to all
  connected (#418).

## 1.64.0 — 2026-12-02

### Change (splat, experimental tier): `addSplat` renders with PlayCanvas by default; Spark is the legacy engine

- **`addSplat(wall, canvas, src)` with no `engine` now renders with PlayCanvas.** It was Spark.
  PlayCanvas is the engine to build on: several times cheaper in stereo, streams large scenes,
  has the effects, `setSource`, `setRig`, `setVideo` and `controls: 'page'`, and reads SOG
  version 3 (with `playcanvas` 2.24.1 or later). Prefer `@displayxr/inline3d/splat/playcanvas`,
  which downloads neither three nor Spark.
- **Spark stays, as the legacy engine** (`engine: 'spark'`, from `@displayxr/inline3d/splat`). It is
  not recommended for new pages. It reads SOG version 2 only: a later version given as bytes is
  now refused with a clear error instead of drawing noise.
- **SOG version 3 on an engine that cannot draw it now warns by name.** `playcanvas` older than
  2.24.1 loads a version 3 `.sog` with no error and draws it smeared. `addSplat` now logs one
  console warning for such a file, naming the fix (`playcanvas` 2.24.1 or later, or re-encode as
  version 2). A SOG version newer than 3 warns on every engine. Versions 1 and 2 are unaffected,
  and the `playcanvas` peer range is unchanged (`>=2.22.3 <3`).
- **What can move on a page that passed no `engine`:**
  - It needs the `playcanvas` peer installed (or mapped in its import map).
  - The handle is still returned synchronously, but `handle.viewer` and `handle.mesh` are null
    until `await handle.ready`; `handle.viewer` is the PlayCanvas viewer, not a three.js
    `SceneViewer`. A page that reaches into `viewer.scene` or the Spark mesh must pass
    `engine: 'spark'`.
  - Rendering differs slightly between the engines (sorting, antialiasing, the `perf` mapping):
    see `docs/playcanvas-adapter.md`.
  - `.spz`, `.splat`, `.ksplat` and `.rad` sources keep rendering with Spark, with one console
    warning. Pass `engine: 'spark'` to keep that without the warning, or convert the asset to
    `.sog`.
- To keep the old behaviour exactly, pass `engine: 'spark'`.

## 1.63.1 — 2026-12-02

### Perf (call): one convergence measurement per camera, and a back-off when nothing is found

- **The self view takes the sender's measurement** (`@displayxr/inline3d/call`). In a call that
  sends `conv`, the sender meter and the self view measured the SAME camera, each at 5 Hz. The self
  view now applies the meter's held disparity and measures only while the call is not sending
  (lobby, camera off). `diagnostics().self.convergence` says which: `{ source: 'sender' | 'self' | null, disparityPx }`.
- **A measurement that finds no subject backs off** (camera view and `createConvergenceMeter`): 400,
  800, then 1000 ms between tries, back to 200 ms on the next hit. Finding nothing is the
  expensive case, a full search; an empty room ran it 10 times a second.
- Measured on a 3D tablet in a call (busy CPU, nobody in view): convergence work went from 60 % of
  the page's main thread to 5 %, the main thread from 11 % idle to 55 %, and the page's frame rate
  from about 15 to 20/s.
## 1.63.0 — 2026-12-01

### Splat: the `.sog` camera block is also read from SOG v3 `extras` (`extras.displayxr.camera`)

- **`readSogCamera` / `addSplat` look for the camera block in `extras.displayxr.camera` first**,
  then at the top level of `meta.json` / `lod-meta.json` as before (`./splat`, preview tier).
  SOG v3 carries application data in `extras`, which splat-transform keeps on re-encode
  (`--sog-extras`), so that is where the block moves once every reader decodes v3. The top-level
  location stays supported, so files written so far keep their camera. Same shape and validation
  in both places. Nothing changes for a file without `extras`.
- **SOG v3 opacity is decoded correctly in the PlayCanvas cloud pass** (subject bounds, the pick):
  v3's fixed-byte opacity `(b / 204)²` was read as `b / 255`. Rendering was never affected; the
  engine decodes it. A v3 `.sog` needs playcanvas **2.24.1 or later**: 2.24.0 predates the v3
  rotations in `quats.webp` and draws a current v3 file with wrong rotations and no error.

## 1.62.1 — 2026-12-01

### Fix (call): a camera switch that fails no longer leaves the call without its camera

- **`setCamera` now rejects when the camera cannot be opened** (`code` `camera-busy` / `no-camera`)
  instead of resolving with a mono 0x0 result, so an app's picker can say so and keep its selection
  on the camera that is really sending. `retryCamera` rejects the same way.
- **The camera that was working is reopened if the attempt took it.** On a 3D phone the plain front
  lenses are the 3D camera's pair and the head tracker holds them: opening one ended the 3D camera
  and delivered no picture, and the call went audio-only. The previous choice is now opened again
  (`camera-restore` in the log). `retryCamera` retries the last camera that opened.

## 1.62.0 — 2026-12-01

### Call: an Android sender encodes H.264 in hardware when the receiver can decode it (VP8/VP9 there are software-only)

- **Each video sender now picks its own encode codec** (`@displayxr/inline3d/call`, preview tier).
  Negotiation still prefers VP9 > VP8 > AV1 and now keeps H.264 negotiable right after them; VP9
  stays what every sender encodes by default. A sender switches to H.264 only when the far end
  negotiated it, this device encodes it in hardware at the send size, and VP9 is not hardware here
  — in practice an Android device, whose VP8/VP9 encoders run on the CPU next to face tracking and
  the weave. Re-checked on `setCamera` and when a share starts or stops; an H.264 sender gets a
  larger bitrate budget. New option `videoCodec: 'auto' | 'vp9' | 'h264' | 'vp8'` (default
  `'auto'`; the others force a codec, for testing). See [docs/call.md § Video codecs](docs/call.md#video-codecs).
- **Only Android switches, and an H.264 sender that encodes nothing falls back to VP9.** Chrome on
  macOS reports H.264 as hardware (`powerEfficient`) and then encodes no frame — and the attempt
  stops the camera delivering frames — so a desktop sender always sends VP9, set explicitly (never
  left to the far end's answer order). An H.264 sender is watched: no new encoded frame for 2.5 s
  while its track is live and the pair connected → back to VP9 (`send-codec-fallback`), and H.264 is
  not retried in that call.
- **Fix: `quality.out` reported 0×0 at 0 fps with no encoder while the camera was sending.** A pair
  that negotiated the content sender (3D app share) has a second, idle outbound video stream, and
  its report was the one read. The camera's stream is now picked by its transceiver's `mid`.
  `quality.out` also gains `powerEfficient` (hardware encoder) next to `encoder`.

## 1.61.2 — 2026-11-30

### Fix: iPhone Safari stuck on "waiting for camera" on a first visit

- **The first-visit path no longer waits on a camera iOS has ended.** Before any camera opens, iOS
  lists cameras without names, so `'auto'` primes the default camera, re-reads the list and tries
  the named lenses ("Back Dual Camera"), which ends the primed one; asking that dead track for the
  usual mode (`applyConstraints`) never settles on iOS. The primed camera is now reopened when it
  was ended, and a mode change is skipped on an ended track and bounded to 3 s on a live one.

## 1.61.1 — 2026-11-30

### Fix: iPhone Safari stuck on "waiting for camera"

- **`openCamera` no longer returns a camera that iOS has already ended.** iOS Safari runs one camera
  at a time and ends the one in hand when another opens. With no 3D camera found, `'auto'` kept the
  default lens and then test-opened every other lens for a side-by-side shape, ending the default
  each time, and handed back a dead track; the call then never started (1.60.3, after the
  cropped-pair fix stopped a "Dual" lens being taken as a pair). Probing now stops as soon as the
  camera in hand is ended, and that camera is reopened in the usual mode.

### Camera: ask for 60 fps, not 30

- **`openCamera` asks every camera for 60 fps** (`frameRate: { ideal: 60 }`: the mono open, the stereo
  probe and a half-SBS camera's native mode; one constant, `js/camera/frame-rate.js`). At 30 the self
  view and the sent video stepped against a 60 Hz panel. `ideal`, never `min`, so a camera that tops
  out at 30 still opens at 30. Cost: about twice the encode work at the same bitrate (software
  VP8/VP9/AV1), so fewer bits per frame; senders keep `maintain-resolution`, so one that cannot keep
  up drops frames, not resolution. App and tab share stay at 30.

## 1.61.0 — 2026-11-30

### Added — depth (`./depth`, `./three`): optional depth primitives (preview)

Opt-in helpers for a page that renders its own scene, in the same spirit as `groundPlaneRig()`:
each returns numbers, a descriptor or a verdict, and nothing is applied behind the page's back.
No new dependencies. Engine-neutral maths in `./depth` (also re-exported by `./three`); three.js
conveniences in `./three`. Their option names may still move (see `docs/sdk-stability.md`); the
rules behind them are the ones tuned on 3D panels for the automatic converter and are not new.

- **`glassDistance(surface, cameraPosition)`**: where the glass goes for one subject, a third of the
  way into its range of distances from the camera, the range between the 5th and 95th percentile of
  its surface by area. Radial (turning the camera never moves it), never clamped. With
  `sampleSurfaceByArea(parts)` (any engine) and **`sampleSurface(object3D)`** (three.js: by area,
  fixed seed, cached, live matrices; skinned / instanced / unreadable meshes by bounding box).
- **`orbitDisplayRig(camera, target, subject)`** (`./three`): the display rig for a page that keeps
  its orbit camera (portal facing the camera at the glass distance, as tall as the view there,
  factors 1), pushed at a frozen distance, with `eyeMatrix(view)` scaling the located eyes so a zoom
  reaches the picture in the frame the camera moved.
- **`onEyesMoved(cb?, opts?)`**: for render-on-demand pages, true once at go-live and whenever the
  located eye pair moved past a small threshold since the last drawn frame. It never renders.
- **`suggestRig(...)`** / **`suggestSceneRig(scene, camera, target)`** (`./three`) and
  **`settleWatch()`**: the strict object test as advice for a first rig decision, with a plain
  reason string and the measures behind it.
- **`depthUnder(...)`** / **`depthUnderPoint(...)`** and **`placeLabel(...)`** /
  **`placeSceneLabel(...)`** (`./three`): the nearest surface under a screen point, and where an
  in-scene label goes so it sits just in front of the surface it names (one offset per label).
- **`rigTransition(from, to, ms)`**, **`pageCameraRig(...)`**, **`rigCameraForm(...)`**: a morph
  between rigs as a dolly zoom (the plane both frame alike keeps its size), as a per-frame stepper;
  a plain switch, said so in `mode` / `why`, when the panel size or nominal viewer is unknown.
- **`groundLockedRig(...)`** and **`groundLockProjection(...)`**: the ground on the glass for a
  tilted map or board, a per-eye sheared projection with the ground as the zero-disparity surface,
  with the pop-out and zoom-in-limit report `groundPlaneRig` gives.
- New sample: `samples/orbit-labels/` (orbitDisplayRig, onEyesMoved with render on demand, two
  in-scene labels, a 2D button using rigTransition, suggestSceneRig advice in the readout).

### Added — `@displayxr/inline3d-tools` checker: a viewer sweep

- The page check re-locates the views from 27 simulated viewer positions (x ±120 mm, y −100 to
  +170 mm, z 450 to 900 mm from a 0.6 m nominal, scaled to the checker's display) and reports, per
  position, a flat pair, an eye with much less content than on axis (clipped or missing) and gross
  disparity outliers. It warns at most. `--no-viewer-sweep` skips it. The fake environment's
  `__dxrCheck.setViewer({x, y, z})` is the test hook behind it (checker only, not a browser API).

### Docs — what fitting depth on real panels taught

- **`making-3d-look-right.md` gains rules 11 and 12.** Once in 3D, stay in the same 3D: one rig for
  the whole experience, and no drop to 2D when the frame rate dips (both read as the scene leaving
  and coming back). Flat means the page as its author drew it: on a display rig, fade the depth and
  move the rig to the page camera. Rule 1 points an orbit viewer at the distance-range glass; rule 6
  adds labels over a deep scene (the disparity of the nearest surface in their region).
- **`authoring-inline-3d.md`.** The orbit-viewer snippet no longer puts the orbit target on the
  glass: the glass sits a third of the way into the subject's range of distances from the camera
  (distance, not depth along the view axis), with a self-contained three.js version. *Which rig*
  says to decide once and describes the rig correspondence (a dolly zoom, no flat phase). *The
  latency caveat* covers a display rig's zoom (eyes scaled by `d / d0` in the frame drawn) and the
  same-frame rule. *How addModel frames a model* notes its two limits (measured once in the rest
  pose; an area percentile can land on a large flat face). *Whose job the flat switch is* and the
  `groundPlaneRig` section gain the flat-is-the-page and map-label notes.
- **`woven-canvas-rules.md`.** Rule 5: a cover just short of opaque, since a fully opaque one makes
  the compositor drop the canvas and the join waits for it. Redraw every frame: draw with this
  frame's eyes, so a render-on-demand page does not freeze the pair while idle.
- **`porting-three-js-apps.md`.** Render-on-demand apps draw when the eyes move; hardware checklist
  items for a seated viewer at several positions (well above the panel's centre too) and a fresh
  browser launch; pitfalls 29 (stereo values from the clip planes) and 30 (temporal history shared
  by the eyes).
- The rule count (nine/ten → twelve) in `README.md`, `AGENTS.md`, `llms.txt` and the `inline3d`
  skill, which also carries the new points (AGENTS.md and the Codex plugin regenerated by
  `sync-agents.mjs`).

## 1.60.3 — 2026-11-27

### Fixed — camera (`./camera`, `./call`): a plain camera is no longer sent as a side-by-side pair

- **A 16:9 camera cropped by the browser was taken for a stereo pair.** The probe for a pair asks a
  camera for its widest mode (3840x1080), and Chromium and Safari meet that by default with
  `resizeMode: 'crop-and-scale'`: an ordinary webcam or phone camera came back cropped to exactly
  3840x1080, wider than the 2.5:1 pair test, and was sent as `sbs`. Seen after switching cameras
  with `setCamera(deviceId)` in the DisplayXR Browser, and on a phone in Safari.
- The probe now asks for `resizeMode: 'none'` (as an `ideal`, so an engine that ignores it still
  opens the camera), and a frame's shape counts as a pair only when it is the camera's own: never
  when the track reports `resizeMode: 'crop-and-scale'`, and, where the engine reports no
  `resizeMode`, only when the camera's largest mode (`getCapabilities()`) is itself wider than
  2.5:1. A track that describes itself as stereo (the DisplayXR Browser's "3D Camera (DisplayXR)")
  and the half-SBS path are unchanged; a native 2560x720 or 3840x1080 USB pair is still `sbs`.

### Changed — lift (`./lift`, preview tier): Explore is faster, and the chip no longer hides

- **The live conversion is held while Explore makes the scene.** From *Explore* until the
  Gaussian scene is up (FREEZING / LIFTING), the element's native live stream is held at priority
  `paused`: the frame to lift is already taken, and the live stream only competed with the
  runtime's splat job for the GPU (win box: a Gaussians job 2.3 s alone, 3.4–3.7 s next to a live
  stream on the same picture). One hold with the hidden-tab one, so neither releases the other.
- The chip keeps auto-hiding in native mode (`ui.autoHideMs` 2500): a product choice, the
  picture stays clean while it is viewed; a pointer move over the element shows it. (Briefly
  defaulted to always visible on main; reverted before any release.)

### Added — lift (`./lift`, preview tier): the wait and the arrival of the 3D scene are visible

- **A pulse while the scene is made.** From *Explore* until the Gaussian scene is ready, a soft
  light breathes over the element (native lift only, where the element itself stays on screen),
  and the chip's label shows its spinner next to "Converting". Under
  `prefers-reduced-motion` the light is steady.
- **The scene assembles.** The explore view now arrives with an `assemble` reveal: the splats fly
  in as particles and settle into the picture, the centre first, over 1.1 s. It replaces the
  350 ms depth-only reveal, which was easy to miss. `lift(el, { explore: { reveal: 'inflate' } })`
  keeps the old one. Both eyes of a woven tile see the same particle in the same place (the
  effect reads the splat's world position and time only), a particle is never drawn nearer than
  where it settles, and the settled frame is the same frame as before, bit for bit.
  `createExplore().fadeIn(ms, { assemble: true, assembleMs })` for a page that drives the
  renderer itself.

## 1.60.2 — 2026-11-26

### Fixed — lift: a black Gaussians scene is reported, not opened (web#341)

- When the runtime's Gaussians converter was handed a black frame (a runtime readback without
  its keyed mutex, runtime #2830), Explore opened a scene of black splats. The native result is
  now checked: when 99 % of its splats are darker than 0.08 luminance (read from `f_dc_*` by name,
  any PLY layout) `generateLift` rejects with `NativeLiftError` code `black` and the chip says
  "3D failed: the frame came out black". Explore stays on offer for the next frame.
- `js/lift/native.js` gains `plyColourStats(u8)` and `BLACK_SCENE_LUMA` (internal; not re-exported from `./lift`).

### Fixed — lift: Explore no longer hangs when the runtime's Gaussians converter fails (web#341)

- With a Gaussians converter installed but unable to load, Explore paused the video and then
  waited for minutes: caps list `gaussians` for any installed converter, ready or not, and the
  browser reads a failed job as not-ready until its own 180 s deadline. The native Gaussians wait
  is now bounded (`NATIVE_GAUSSIANS_TIMEOUT_MS`, 90 s) and ends in a `timeout` error. The chip
  counts the wait ("Making 3D… 12s") so it never looks frozen.
- After the runtime's converter fails or times out, the chip flashes why and keeps Explore
  greyed out with the reason as its tooltip. `canExplore` reads false and `explore()` emits a
  non-fatal `unavailable` error. The block lifts after 60 s (`EXPLORE_RETRY_MS`), or at once
  when the browser reports that converter ready.
- `liftCapabilities()` passes through an optional `gaussiansState: {state, reason?}` for
  browsers that report the Gaussians task's own readiness. `failed` greys Explore out, and any
  other state lifts the block. No browser sends it yet.
- A page-supplied lift provider is untouched.

## 1.60.1 — 2026-11-25

### Fixed — lazy mode: a display read right after add*() no longer fails

- With `createInline3D()`'s default `lazy: true`, a tile has no layer until the viewport observer
  first reports it on screen, a few ms after `add*()` returns. `handle.getDisplayInfo()` (and the
  other layer reads) made in that gap rejected with "needs a live weave layer", although the layer
  came up immediately after. That is the call site docs/porting-three-js-apps.md §4 recommends, so a
  lazy page could never refine its store from the view scale, and 1.59.0's store-shape guard then
  held firstWoven to its cap. A read made before the first report now waits for it (capped like the
  first-frame wait): on screen it answers, off screen it rejects as before. Found by the
  inline3d-tools checker on the starter template.

## 1.60.0 — 2026-11-25

### Fixed — the store-shape guard (1.59.0) misfired on a display whose views halve the width only

- On a display with recommendedViewScaleX / Y = 0.5 / 1 (a 2x1 stereo mode at 960x1080 per view on a
  1920x1080 panel) the correct side-by-side store is exactly box-shaped, and 1.59.0 warned that it was
  "still shaped for FLAT" and held firstWoven. The check now expects each eye tile to have the box
  aspect times the display's recommendedViewScaleX / Y, and does not judge a layer that can report
  its display until the SDK has read it. A cached display info (another page's) also allows the
  panel-aspect shape, so a stale cache never fires it. Found by the inline3d-tools checker's fake
  panel. Leia SR displays (0.5 x 0.5) were not affected.

### Added — `@displayxr/inline3d/lift` ("Convert to 3D", experimental, preview tier)

- **The lift module lands on main** (was the `feat/lift` branch, displayxr-web#289). `lift(element, opts)`
  converts a `<video>` or `<img>` in place in the DisplayXR Browser: the runtime's conversion stack does
  the work (live conversion, and Gaussians for Explore), `js/lift/native.js` is the only provider, and
  no model or ONNX Runtime ships with the SDK. A video gets a chip (Explore / Exit; ↓ SOG while
  exploring); Explore turns the paused frame into a Gaussian scene with a bounded drag orbit, rendered by
  the PlayCanvas splat viewer. Types in `lift.d.ts`; guides in `docs/lift.md`, `docs/lift-explore.md`
  and `docs/lift-builtin.md`. `tools/lift-builtin` (`npm run build:lift-builtin`) builds the browser's
  built-in bundle. This replaces the placeholder `js/lift/index.js`, so `./call/full` now gets a real
  `lift` (2D participants can be lifted where a converter exists).
- The chip shows Explore only when a converter makes Gaussians, and re-reads the converter caps when
  the browser re-reports the lift state READY (#341).

## 1.59.0 — 2026-11-24

### Added — `wall.displayInfo` (synchronous display info)

- The last `getDisplayInfo()` answer this document read, else the one the last page on this
  origin read (a frozen copy of the six numeric fields, `cached: true`, in `localStorage`), else
  `null`. The SDK now reads the display itself on the first live layer, and concurrent reads on
  one layer share one browser call. A display read needs a layer that has delivered a frame, so
  this is how a page sizes its FIRST woven frames at the view scale:
  `sceneBufferSize(canvas, { sbs: true, viewScale: wall.displayInfo })` in the same task as
  `addScene`. The hello-cube and camera-rig samples do.

### Fixed — the first woven frames of a wrong-shaped scene store

- Every stereo frame, a page-sized scene canvas (`addScene` without `bufferClamped`) is checked:
  each eye tile (`getViewport`) must have the canvas box's aspect. A store still shaped for flat
  on the first woven frames (sized after an `await` or in a later rAF) gave each eye half the
  scene until the page caught up. The SDK warns once, reports the count of wrong frames in one
  `console.debug` line when it is right, and never resizes the store.
- `firstWoven` waits while the store is wrong and runs its hold from when it became right (with
  `wovenState`, a 'woven' read counts only `WOVEN_STATE_LAG_FRAMES` frames after the fix). Capped
  at four holds: `woven: true, reason: 'store-capped'`.
- Docs (porting §4, llms.txt): size the store before the first woven frame, in the same task as
  `addScene`.

## 1.58.1 — 2026-11-24

### Fixed — `sceneBufferSize` ignores `viewScale` for the flat store (`sbs: false`)

The recommended view scale belongs to the 3D mode (half the width per eye on a Leia panel). A page
that kept passing it after falling back to 2D got a flat canvas at half resolution. The mono store
is now always the full window (CSS box × devicePixelRatio ≤ 2), whatever `viewScale` says.

## 1.58.0 — 2026-11-24

### Added — `sceneBufferSize(canvas, opts)` sizes an `addScene` canvas the way a native app does (core)

An `addScene` page sizes its own canvas, and the porting guide and samples taught
`clientWidth × devicePixelRatio × 2`. On an 8K panel at 300% scaling that is a 15360×4320 store
full screen; the browser silently shrank the drawing buffer to 10861×3054 (its area cap; no GL
limit was hit) while `canvas.width` kept 15360, so `getViewport()` split the wrong width and the
panel showed both images in one eye. `sceneBufferSize` returns the store to set: per eye, window
device px × the display's recommended view scale when you pass `getDisplayInfo()` (the native
rule: 3840×2160 per eye on that panel, a quarter of the pixels), else CSS box × devicePixelRatio
capped at 2; then `renderScale`; then fitted to the GL limits **and** the browser's drawing-buffer
area cap, warning once if it shrank. The porting guide (§4) and the `hello-cube` and `camera-rig`
samples now use it.

### Changed — the SDK's own buffers also respect the browser's drawing-buffer area cap

The internal clamp behind `addImage`, `addVideo`, `./viewer`, `./splat` and `./model` now also
caps the store's area at Chromium's own drawing-buffer cap (5760², 33.2 Mpx), not only the per-axis GL
limits. It changes nothing below that size.

### Fixed — the robust-framing fit guard now matches the native viewer to the last bit (`./model`)

1.57.1 matched displayxr-common's sampling exactly, but the full-box guard on the fit extent was
still computed in double. It now follows common's `RobustFitExtent` in float32, so the fit extent,
and with it the model's scale, is identical between web and native when the guard binds. The change
is in the last float bits only.

## 1.57.1 — 2026-11-23

### Changed — `addModel`'s robust framing now samples exactly as the native model viewer does

The surface sampler behind `framing: 'robust'` now uses displayxr-common's specification
(`common/robust_frame.h`, v2.35.0): the same 64-bit generator and seed, float32 arithmetic where
the native code uses float, zero-area triangles skipped, and the same percentile index. The web
and the native model viewer now draw the same samples and get the same pivot, screen plane and
fit for a model (dino.glb's screen plane was 0.219 on the web vs 0.221 natively, only because the
generators differed), so an undocked product keeps its exact size and placement. A model's frame
moves by sampling noise only (well under 1% of its size).

## 1.57.0 — 2026-11-23

### Changed — `addModel` frames a mesh robustly by default (`./model`, preview tier: default pixels move)

`addModel` used to frame a mesh on its axis-aligned bounding box: the box centre was both the turn
pivot and the point on the screen plane, and the full box set the scale. One thin outlier (a tail,
an antenna, a strap) skewed all three: the subject came out smaller, turned about a point behind
its body, and most of it popped out of the glass. On both engines it now samples the surface at
load (65 536 points, uniform by triangle area, fixed seed, in the bind / rest pose; a few tens of
ms) and takes three numbers from it:

- **Screen plane:** the surface's area-weighted 75th-percentile depth toward the viewer, so about
  25% of the surface is in front of the glass. The 25% target matches the runtime's own default
  for auto-convergence.
- **Turn pivot:** the area-weighted median in x and z (y stays the box centre).
- **Fit extent:** the per-axis 1st–99th percentile, with the same `margin`, swept width
  (`fitSweep`) and `depthLimit` as before, but never tighter than the full box (measured about the
  pivot) at 90% of the tile.

Weighting by area, not vertex count, keeps dense detail (eyes, text) from dominating. A compact
model with no outlier comes out at most ~12% larger than before; a model with an outlier is larger
and sits further back. `handle.frame` now also carries `screenPlaneZ`, `depthRange` and the
original `box`. `depth: 'auto'` measures the robust depth range against the new screen plane.
Geometry the sampler cannot read (an InstancedMesh on three, an unreadable vertex stream) falls
back to the box with one console line.

**To keep the old framing,** pass `framing: 'box'`, which reproduces the previous numbers exactly;
`frame:` still overrides everything. Any other `framing` value throws at the call. Details:
[authoring-inline-3d.md § How addModel frames a model](docs/authoring-inline-3d.md#how-addmodel-frames-a-model).

### Added — `fitTo(center, extent, { screenPlaneZ, depthRange })` (`./viewer`, `./splat` viewers)

`SceneViewer.fitTo` and `PlayCanvasSplatViewer.fitTo` take an optional third argument:
`screenPlaneZ` puts that model-space depth on the glass while the subject still turns about
`center` (the slide scales with fit × zoom, so the depth stays on the glass under zoom), and
`depthRange` is the `[back, front]` depth the `depth` option measures. The two-argument call is
unchanged, bit for bit. `addSplat` does not use it.

### Added — `backdropPlacement()`: where a backdrop plane goes behind a subject (core, `./depth`, `./three`)

A pure helper, like `comfortDepthFactor`: give it how far the subject reaches behind the glass (at
any turn and the largest zoom you allow, tile heights) and the canvas's physical height, and it
returns the depth for a backdrop plane fixed to the display, at roughly 40% of the rear comfort
budget and at least a small margin behind the subject. It also returns the plane size that hides
its edge from any head position within 20 cm, the share of the budget used and the plane's
disparity. It measures and never clamps: a subject past the budget gets a plane past it too, and
`budgetUsed > 1` says so. The defaults reproduce the depth a page chose by eye on a 15.6" panel.

### Docs — rule 10: a backdrop sits behind the subject, never on the glass

`making-3d-look-right.md` gains a tenth rule. A CSS image behind a transparent canvas sits on the
glass, so any part of the subject behind the glass hides a surface that disparity puts in front of
it. Draw a photo backdrop in the scene instead: one unlit plane fixed to the display (on PlayCanvas,
a child of `viewer.rigNode`), behind the subject, pre-blurred, mid-tone. No skybox, which is past
the rear comfort zone on a display rig. `PlayCanvasSplatViewer.rigNode` and `.vH` are now in the
types, marked ADVANCED; they already existed.

## 1.56.3 — 2026-11-20

### Docs — a depth floor for camera rigs, not just a ceiling (docs only; no API change)

The guidance gave a camera rig's comfort product as a ceiling (≤ 1) and no floor or default, and
pages built to it came out nearly flat. Every SDK-owned surface now carries one rule
([authoring-inline-3d.md § Aim for real depth](docs/authoring-inline-3d.md#aim-for-real-depth)):
use most of the comfort zone, since too little depth is a failure too; converge on the centre of
interest so the subject straddles the glass; never rescale the world, set `metersToVirtual` (the
true conversion, or `convergence / 2` for a world with no true scale, re-set per frame if the camera
zooms a lot); then `ipdFactor` ≈ 1 for an open scene, or 0.8–1× of `cameraRigComfortFactor` for a
bounded one. The comfort product stays the divergence ceiling. A display rig's `ipdFactor` /
`parallaxFactor` 1 are its natural depth. Covered: `llms.txt`, `making-3d-look-right.md` rules 1
and 4, `porting-three-js-apps.md` (Comfort, mistakes 13 and 14), the `metersToVirtual` /
`ipdFactor` / `convergenceDiopters` doc comments in `index.d.ts` and `three.d.ts`, and
`cameraRigComfortFactor` in `depth.d.ts`. `samples/camera-rig/` follows the rule: `ipdFactor` from
the helper with a depth slider, the share of the zone in its readout, a textured floor in place of
a line grid, a cover until `firstWoven`, and a flat view on `onLayerLost`.

## 1.56.2 — 2026-11-20

### Changed — `rectCover`'s fill comes from the page behind the canvas, not black (core; `'auto'` on `./splat` and `./model`)

Without a `color`, the cover is now filled with the page's background behind the canvas: the first
background color from the canvas up, if it is opaque, or the document's canvas color (CSS `Canvas`,
which follows `color-scheme`) when nothing paints one. It is read at each raise, so a theme switch is
followed. It stays black when the backdrop is not one opaque color (a translucent color, an image or
a gradient). The fill only has to be opaque to hide the canvas's own raster, and a black one stood
out: since the cover goes up only when a tile drops out of the weave, it is often a single frame in a
drag, and on a light page that read as a black flash. A `color` the page names is used as before.

### Docs — `createInline3D()` can still reject

The `createInline3D` JSDoc and the README quick start now say so: it resolves `{ supported: false }`
where inline 3D is unavailable, but the promise can reject, so catch it, log the error and show the
2D view. No code change.

## 1.56.1 — 2026-11-18

### Fixed — `rectCover` no longer covers a tile the browser is still weaving (core; `'auto'` on `./splat` and `./model`)

On a browser that reports `XRDisplayLayer.wovenState` (DisplayXR Browser on Windows), the cover now
follows that report. Nothing is raised while the tile stays `woven` through a move or resize; the
cover goes up only when the tile leaves the weave (`pending` / `withheld`) and comes down on the
first `woven` read. Before, it went up on every change and stayed up for a hold. On browser 1.10.3
the tile stays woven through a corner-drag resize, so the cover was woven with it: each eye got half
of its 2D left eye, twice as wide, over the black fill (browser-pvt#364). Browsers without the report
(macOS, Linux, Android, older Windows builds) keep the hold-based cover as before.

### Fixed — a devicePixelRatio-only change now reaches scene windows (core + `./viewer`)

A browser zoom or a drag to a monitor at a different scale changes devicePixelRatio without moving
the CSS box, so ResizeObserver never fires. The core's `(resolution: Ndppx)` watcher only
re-derived the buffers it owns, so an `addScene` window's `onResize(box)` never heard of the change
and the page kept a backing store sized for the old dpr. It now runs `onResize` (which already
compares dpr) for scene windows. `SceneViewer` (`./viewer`, and the Spark `./splat` / three-engine
`./model` paths built on it) had only a ResizeObserver; it now arms its own re-arming resolution
query, released in `dispose()`. (web#267)

### Fixed — `cameraRigFromCamera` honours `camera.zoom`; a non-perspective camera no longer sends NaN (`./three`)

`cameraRigFromCamera` read `camera.fov` only, so a zoomed `PerspectiveCamera` sent the runtime a wider
frustum than the one it renders, and an `OrthographicCamera` (no `.fov`) produced a NaN
`verticalFov`. It now uses `getEffectiveFOV()` when `zoom` is not 1 (at zoom 1 the descriptor is
bit-identical to before), and a camera with no perspective FOV logs one console warning and gets a
50° stand-in (three's default) instead of NaN. (web#268)

### Fixed — removing a window gives the canvas back its own inline `will-change` / `transform` (core)

Every `add*()` promotes the canvas with inline `will-change: transform` and `transform:
translateZ(0)`, and nothing put the page's own inline values back. `handle.remove()` and the session
ending now restore them; a value the page has rewritten since is left alone. (web#268)

## 1.56.0 — 2026-11-13

### Added — `./player`: `firstWoven` and `rewoven()` on the player handle (preview tier)

`addPlayer()` handles now carry `firstWoven` and `rewoven()`, forwarded from the woven `addVideo`
window the player is built on (settled at once with `reason: 'unsupported'` for a `'mono'` title or
a wall without a session). A page cover over a player had no correct release signal: `'ready'` and
`loadeddata` fire before the browser joins the layer, so a cover released there showed the raw
side-by-side pair for up to a hold. Additive; nothing changes for pages that do not read them.

### Docs — the mistakes agents and authors make most

- `docs/authoring-inline-3d.md`: a player's cover releases on `player.firstWoven`; what shows
  around a splat (the page, pre-blended flat) and when to pass `clearColor`; `addScene`'s
  `onLayerLost` must draw a mono view, not no-op; the draw-order occlusion Rollout table now says
  what ships (on by default since August 2026) instead of "not the default yet".
- `docs/woven-canvas-rules.md`: the "transparent canvas weaves black" limitation is removed
  (browser-pvt #255 closed: the black box was a page cover; transparent pixels are pre-blended).
- `samples/hello-cube`: passes `onLayerLost` and drops to its mono loop.
- `docs/woven-canvas-rules.md`: rule 5 names video/player signals that fire before the join;
  rule 9 separates accidental full-tile covers from deliberate partial chrome.
- `llms.txt`: the four most common mistakes up front.

## 1.55.1 — 2026-11-11

### Docs — a user depth slider on a camera (or display) rig

`docs/authoring-inline-3d.md` § "A user depth slider": drive `ipdFactor` and `parallaxFactor`
together (authored × s on a camera rig, s on a display rig) and hold `convergenceDiopters`,
`verticalFov` and `metersToVirtual` (or `virtualDisplayHeight` / `perspectiveFactor`), so the
zero-disparity plane never moves; ranges per rig; how the comfort product scales with s; why
`metersToVirtual` is not the dial; the one-frame latency of a factor change (the attach pattern
removes pose lag only); and going flat by easing s to 0 where `setStereoEnabled(false)` is
refused. `cameraRigFromCamera`, `cameraRigFromPose` and `displayRig` already pass both factors
through unchanged; a test now pins that, and that no other field depends on them. No code change.

## 1.55.0 — 2026-11-11

### Added — `groundPlaneRig()`: a suggested camera rig for a tilted map / strategy camera (`./depth`)

A pure helper for a camera looking down at a ground plane with some tilt: it suggests the
convergence that puts the ground at the view centre on the glass (`height / cos(tilt)`), reports
the ground's disparity at the near and far edges, the near-edge pop-out of an object of given
height and the far-edge recession (on-glass mm and perceived mm), the comfort factor and the
runtime's comfort product, and returns `minHeight`, the zoom-in limit that keeps that object
within a pop-out budget (`maxPopOutMm`, or the comfort zone's front side), and the
`ipdFactorForBudget` alternative. It carries the canvas-size factor (`tileHeightM`, from
`handle.displayMetrics()`): on-glass disparity scales with the canvas's physical height. Guideline
only: it never applies, clamps or changes a rig. Typed in `depth.d.ts`; documented in
`docs/authoring-inline-3d.md` § "A tilted map or strategy camera".

## 1.54.0 — 2026-11-11

### Added — the depth cursor for a page-owned scene: `cursorDisparityPxAt` and a documented recipe (`./cursor-depth`)

A page that owns its scene and its picking on core `addScene` had to read the SDK source to feed
`layer.setCursorDepth({ disparityPx, u, v })`. `docs/authoring-inline-3d.md` now has "Your own
scene and your own picking": `DepthCursor` with your pick as `hitTest` on three.js, and
`CursorRuntimeLink` + the new `cursorDisparityPxAt(views, u, v, point, canvasPx)` without it, plus
the contract spelled out: device px between the two outermost rendered views, < 0 in front of the
glass, raw (the runtime applies the policy), computed from the views you render (the rig and
`ipdFactor` are already in them), `{ u, v }` with no depth over the canvas with nothing 3D under it,
a single withdrawal over HTML chrome or off the canvas, the SDK-drawn fallback when support is not
`"runtime"`, and the cost (once per frame; the runtime drops a depth 500 ms after the last frame
that carried it). `cursorDisparityPxAt` is the maths every SDK depth cursor already uses, pulled
out for one point; it returns `null` instead of guessing.

## 1.53.1 — 2026-11-11

### Fixed — the rig builders allocate nothing when given `opts.out` (`./three`, core)

`cameraRigFromCamera`, `cameraRigFromPose` and `displayRig` took an `out` descriptor to reuse but
still assigned fresh `position` / `orientation` literals on every call, so a rig declared every
frame (as the docs recommend for a camera rig whose convergence follows the camera) cost two
objects per frame regardless. They now write into `out.position` / `out.orientation` when those
exist and create them only on the first call. Values are still copied, never aliased to the
caller's vectors; the descriptor's fields and values are unchanged.

## 1.53.0 — 2026-11-11

### Added — `handle.stats()` reports the scene's frame clock (core, additive)

A scene window's `stats()` now also returns `frameIntervalMs` and `cbMs` (`{ p50, p95 }` over the
last 120 `onFrame` deliveries: the interval on the XR frame timestamp, and the wall time the
callback took), `frameClockSamples`, `displayHz` / `displayHzSource` (from `XRSession.frameRate`
when the session reports it, else `null`; the SDK does not guess it from the cadence), and a
`paced` hint: `true` when the interval is steady, the callback uses at most half of it and, with a
known refresh, the interval is a whole number of refresh periods. That is the signature of a
compositor-capped frame, which an adaptive resolution scaler cannot fix by scaling down (a
full-window woven canvas on an Android 3D tablet sits at a flat ≈ 33.5 ms whatever the scene
costs). Typed as `SceneStats` / `SceneFrameClock` in `index.d.ts`; "Capped or slow?" in
`docs/authoring-inline-3d.md` says how to read it. Two rings allocated once per scene window, no
per-frame allocation; nothing is throttled or clamped. `frames` / `monoFrames` are unchanged.

## 1.52.3 — 2026-11-11

### Fixed — `./splat` and `./splat/playcanvas` types declare every runtime export (types only)

Both entries have exported `readSogCamera`, `readSogMeta`, `applySplatPerf`, `SPLAT_PERF_PRESETS` and
`resolveRig` at runtime for several releases, but `splat.d.ts` declared none of them, so a
TypeScript app importing e.g. `readSogCamera` from `@displayxr/inline3d/splat` failed to type-check
and had to declare it itself. All five are now declared in `splat.d.ts` and re-exported from
`splat-playcanvas.d.ts`. No JavaScript changed.

## 1.52.2 — 2026-11-11

### Added — `./splat/rig`, and `readCloud` / `roomRGBE` / `ROOM_YAW_DEG` on `./splat/playcanvas` (experimental)

For an app that builds its own scenes around a captured splat and so far reached into the SDK's
internal files for the viewers' own math (which only works from a vendored copy, never from npm):

- **`@displayxr/inline3d/splat/rig`**: `captureWindow` (the capture camera's off-axis window, the
  projection the camera rigs draw the flat view through), `toRestSpace`, `aheadOfRest`,
  `planeDistance`, `medianDisparityDistance`, `FOCUS_MIN_M`, `FOCUS_MAX_M`. Pure functions, no
  engine or peer dependency, typed in `splat-rig.d.ts`.
- **`@displayxr/inline3d/splat/playcanvas`** gains `readCloud(resource)` (centres + opacities of a
  loaded gsplat resource, strided as the viewers sample them), `roomRGBE()` and `ROOM_YAW_DEG` (the
  generated room environment). `readCloud` loads the viewer module on first call, so the entry stays
  as light as before.

All are re-exports of the functions the viewers themselves call (same module instances), so an app
using them agrees with the SDK's own framing exactly. Experimental tier (`docs/sdk-stability.md`).

### Fixed — `warmEntity` / `warmEffect` warm the right programs on PlayCanvas 2.23+ (`./splat`, `./model`, preview tier)

PlayCanvas 2.23 changed how the forward renderer asks a mesh for its program: `getShaderInstance`
now takes the layer's light list and a view uniform format built per light list
(`renderer.getViewUniformFormat(clustered, lightList)`), and `renderer.viewUniformFormat` is gone.
`warmEntity` checked for that property first, so on 2.23 and 2.24 it gave up at once and resolved
0: a glTF was no longer compiled ahead of its first draw. `warmEffect` and the transition pre-warm
asked for a variant with no view uniform block, which is not the program the draw uses. Both now
detect the renderer's shape and pass exactly what it passes; 2.22.3 is unchanged. Measured in
headless Chrome on a fresh copy of a glTF: programs warmed 0 → 1 on 2.23.3 and 2.24.0 (1 on
2.22.3 before and after), and the first draw then creates no new variant.

## 1.52.1 — 2026-11-11

### Changed — PlayCanvas 2.24.0 supported alongside 2.22.3 and 2.23.x; samples load 2.24.0 (`./splat`, `./model`, preview tier)

The peer range stays `playcanvas >=2.22.3 <3`, and one SDK build now works on 2.22.3, 2.23.x and
2.24.0 at once: where an engine release changed something the SDK relies on, the SDK checks what it
finds (shader chunk text, uniform names), never the version number. Three fixes came out of
checking 2.24.0:

- **`./model`: a transmissive (glass) glTF went black on PlayCanvas 2.23 and later.** The per-eye
  grab-UV rewrite of `refractionDynamicPS` named `uScreenSize`, which 2.23 renamed `screen_size`
  (moved into the view uniform block), so the material failed to compile. The rewrite now uses
  whichever name the engine's chunk uses.
- **Depth cursor (`cursor: 'depth'`) on splats found nothing on PlayCanvas 2.24**, so the arrow
  stayed on the glass. The pick camera draws the eye camera's splats; 2.24 now applies a mesh
  instance's per-camera visibility test even with frustum culling off, which hid them from the
  pick pass. The SDK now lends the eye's splat draw to the pick camera for that one pass.
- **The false "footprint fix SKIPPED … half height" warning is really gone on 2.23+.** The 1.51.0
  fix detected 2.23's native footprint but still went down the warning branch.

Samples and the cursor e2e pages now load `playcanvas@2.24.0`. The splat sample also takes
`?pc=<x.y.z>` to swap the engine build and `?viewPath=cameras` to render each eye with its own
camera, so a device A/B needs no rebuild. **2.22.3, 2.23.3 and 2.24.0 are all validated on a 3D
panel and an Android 3D tablet** (splat stereo through orbit, zoom, resize and rotation; the depth
cursor on a splat; glass glTF refracting in stereo; no footprint warning), and **2.24.0 is now the
recommended pin** (`docs/playcanvas-adapter.md`). The earlier 2.23.3 tablet stereo loss did not
reproduce on a page with one woven canvas.

Tests: `test/playcanvas-chunks.test.mjs` runs every SDK shader rewrite against the real chunks of
each engine version (copies in `test/playcanvas-chunks/`, refreshed with
`node tools/playcanvas-chunks.mjs <version>`).

## 1.52.0 — 2026-11-10

### Added — a one-time hint when a camera rig orbits a fixed point; rig choice up front for agents (core, docs)

`handle.setViewRig` now logs one `console.info` per window when a **camera** rig keeps its
convergence point still while the camera swings 45° around it — the shape of a subject viewer on
the wrong rig. It points to a display rig posed at the orbit target (`displayRig({ position:
target, orientation: camera.quaternion, virtualDisplayHeight: 2·d·tan(fov/2) })`), which keeps the
target on the glass at any window size and zoom. Read only: the rig is sent exactly as given, and
first-person turns, walking and following a moving subject never trigger it. The docs gain that
recipe (README, `docs/authoring-inline-3d.md` § *Which rig*), a depth-after-resize step in the
porting checklist, and the rig decision in `llms.txt`. `docs/authoring-inline-3d.md` and
`docs/porting-three-js-apps.md` now ship in the npm package: `llms.txt` and `AGENTS.md` already
pointed agents at them, but an agent reading `node_modules` could not open either.

### Changed — `rectCover` is live: a window drag shows moving 2D, not one frozen frame (core option, subpath default)

While the cover is up, it now redraws the left eye of each new frame (one `drawImage` at CSS px per
frame), once the page has redrawn for the new box (the eye's aspect within 3 % of the box's; until
then the last picture stays, so a buffer resized a frame late never shows stretched). Before, the
cover held the one snapshot taken at the change, and since every step of a window drag restarts the
wait, a page with the cover on (`./splat`, `./model`, or `rectCover: 'auto'`) showed a still frame
for the whole drag plus a hold. New field `rectCover: { live: false }` restores the still.
`docs/woven-canvas-rules.md` §11 gains a resize checklist.

### Added — `viewerIndependent`: stereo photos and video no longer start a viewer tracker (core)

Every `add*()` takes `viewerIndependent` (default `true` for `addImage` / `addVideo`, `false` for
`addScene`; image/video default to `false` under `untrackedFallback: 'mono'`), and every tile
handle gains `setViewerIndependent(bool)` and a `viewerIndependent` getter. New export
`inline3dViewerIndependentSupported()`. The SDK passes the declaration to the DisplayXR Browser
(`XRDisplayLayerInit.viewerIndependent`, `XRDisplayLayer.setViewerIndependent`), which, while
everything a page shows is viewer-independent, asks the runtime for the display's nominal viewer
(runtime `XR_DXR_display_info` v25) — so a page that only plays stereo video never turns on a
webcam viewer tracker. Advisory only: no pixel the SDK paints changes, and on a browser or runtime
without the capability nothing is sent. While a page is viewer-independent its `trackingState`
keeps its last value. See `docs/authoring-inline-3d.md` § *Viewer-independent content*.

## 1.51.1 — 2026-11-09

### Fixed — `./call`: `listShareableApps()` no longer lists stereo cameras as apps

With two runtime stereo cameras (for example two 3D screens) and no app running, a DisplayXR Browser
1.9.3+ gives both cameras the multi-source `3D Camera (DisplayXR) - <name>` label, and the listing
took them for an older browser's app candidates. The legacy candidates now come only from a
DisplayXR Browser that reports a release before 1.9.3; any other browser, or an unknown version,
lists only real app-share devices. `openAppShare()` already refused a camera, so nothing wrong was
ever sent; the list was wrong.

## 1.51.0 — 2026-11-08

### Added — `./call`: `openTabShare()`, share a browser tab in 3D

Opens the browser's tab picker and returns a track for `shareContent`. In a DisplayXR Browser with
stereo tab capture (1.9.4+), a picked tab comes back as a true side-by-side track, so receivers need
nothing new; a window, a screen or any other browser comes back flat. Needs
`MediaStreamTrackProcessor` for the stereo path.

### Fixed — `./splat` (`engine: 'playcanvas'`): no false "footprint fix SKIPPED" warning on PlayCanvas 2.23

Preview tier. PlayCanvas 2.23 fixed the side-by-side splat footprint upstream, so the SDK now
leaves that shader chunk untouched there instead of warning that splats will draw at half height.
2.22.3 is still patched as before, and remains the only version validated on a panel.

## 1.50.0 — 2026-11-04

### Fixed — `./camera`, `./call`: half-width side-by-side webcams keep their aspect ratio

A USB stereo webcam that sends 3840x2160 half-SBS came through as a 3840x1080 centre crop: each eye
2x too tall, with half the vertical view. Such a camera (listed by USB id, since its shape matches
a 4K webcam's) is now read in its native mode and sent as 2560x720 with square-pixel eyes. Needs
`MediaStreamTrackProcessor`; without it the camera opens as before. `prefer: 'mono'` stays raw.

### Added — `@displayxr/inline3d/hands`: tracked hands, and pinch controls for every viewer (`./hands`, `./viewer`, `./model`, `./splat`)

Preview tier. The DisplayXR Browser 1.8.0+ (Windows, with a hand provider such as an Ultraleap
tracker) exposes standard WebXR Hand Input on an inline-3D session: one `XRInputSource` per hand
with a 25-joint `XRHand`, located in the same rig frame as the eye views. The new subpath reads it
and turns it into controls:

- `watchHands(wall, onFrame)` — the tracked hands every session frame (`poses`, `radii`,
  `joint(name)`, `thumbTip`, `indexTip`, `palmLength`), the browser's per-frame gate
  (`state.gate`: `'available'` or why hands are withheld) and the hand `inputsourceschange`.
- `HandGestureController` / `PinchDetector` — the DisplayXR Model Viewer's gesture math, ported:
  hand-relative throughout — the pinch thresholds (2.5 cm enter / 4 cm exit), the orbit gain
  (10 rad/m) and the two-hand separation guard are all stated for a 9.5 cm palm and scale by the
  hand's own palm length, so a hand that arrives scaled turns the subject by the same angle for
  the same finger travel; one pinched hand orbits, two pinched hands zoom (separation ratio), roll
  (twist) and orbit (midpoint drag); EMA-smoothed, anchored on every mode change.
- `handControls(wall, target)` — drives anything with the viewer pose surface from those
  gestures; and the option **`hands: true`** on `addModel` / `addSplat` (both engines, every
  entry) wires it for you, exposed as `handle.hands`. Pointer and wheel keep working alongside.
- `SceneViewer.nudgePose(delta)` and `PlayCanvasSplatViewer.nudgePose(delta)` — move the pose by
  an eased delta, counting as input for the idle turntable (what the hands call; a page may too).
- `OrbitPose.roll` on both viewers — degrees about the view axis, outside yaw and pitch (Euler
  order `'ZXY'`; the PlayCanvas pivot quaternion gains the same Rz factor), bit-identical to
  before at roll 0; `getPose()` now reports `roll`. (The first cut left the PlayCanvas viewer
  without a roll axis, so the two-hand twist did nothing on the default engine — found on the
  panel 2026-11-04.)

Inert everywhere else: no hands, nothing moves, no errors. New sample `samples/hands/` (the raw
surface), and `?hands` on `samples/model/` and `samples/splat/`. The porting guide's "no input
sources" row is corrected (web#229). Tracks DisplayXR/displayxr-web#228.
## 1.49.3 — 2026-11-04

### Fixed — a camera view is not "woven" before the camera's first frame; `frameAgeMs` tells a stalled track (`.`, `./camera`, `./call`)

Core and preview tier. A camera view (`addCameraView`, and the call's self view, which is one)
registers its tile on the wall with an SBS buffer it fills from the camera. That buffer started
as a blank default 300x150 canvas, and the wall counted any image source as a stereo frame, so
`firstWoven` settled `woven: true` (`hold-elapsed`) on a tile that had never shown the camera.
On an Android 3D tablet whose camera track was `live` but delivered no frames, the call reported
the self view woven over a black tile.

- **Core:** an `addImage` source that is a canvas or image with no pixels (0x0) is not a stereo
  frame: `firstWoven` / `rewoven()` wait for one. Sources that report no size keep the old rule.
- **`./camera`:** the woven buffer starts 0x0 until the first camera frame is painted into it.
- **New: `view.frameAgeMs`** and `weaveState().frameAgeMs` (also `call.diagnostics().self`): ms
  since the camera last delivered a new frame to the view, null before the first. A stalled track
  keeps its last frame on screen; a growing age is how a page shows "no video".

## 1.49.2 — 2026-11-04

### Fixed — the camera probe waits for the DisplayXR 3D camera before opening a plain lens (`./camera`, `./call`)

Preview tier. In a DisplayXR Browser the runtime lists its 3D camera lazily. On a phone it is
missing from the list right after a runtime restart, or after the camera service restarted. With
the 3D camera absent, `camera: 'auto'` read the list once more and then opened the plain front lens.
On some phones that open crashes the camera HAL while head tracking streams. The HAL restart takes
the 3D camera down again, so the call never got it back: the self view stayed 2D, or the call
reported "Camera busy".

- **The wait:** with camera labels visible and no stereo-named device listed, `'auto'` / `'stereo'`
  now wait up to `stereoWaitMs` (new option, default **2500 ms in a DisplayXR Browser**, 0
  elsewhere) before opening any plain lens. They re-read the list on every `devicechange` and every
  500 ms, and open the 3D camera as soon as it appears. `'mono'`, an explicit `deviceId` and
  `label:` never wait. The rule is in [`docs/camera.md`](docs/camera.md), "Waiting for the 3D camera".
- **No shape probe of a second lens in a DisplayXR Browser:** once a plain lens is in hand, the
  last-resort probe no longer opens the other plain lenses to test whether one is a side-by-side
  pair. There, a stereo webcam (a USB SBS one included, through the runtime's UVC source) is the
  runtime's named "3D Camera". The extra open is the one that can crash a phone's camera HAL. Other
  browsers keep the shape probe, which is how a USB stereo webcam is found there.
- **Pinned:** when the default camera opens but delivers no picture (0x0), a lens that opens by id
  is kept as the fallback, never stopped and reported as busy. This has worked since 1.48.0; a test
  now covers it.

## 1.49.1 — 2026-11-03

### Fixed — app share on browsers without the app-share device patch (`./call`, `./camera`)

Preview tier. A DisplayXR Browser that predates the app-share device patch (1.9.x) lists a running
app through its 3D-camera device, as `3D Camera (DisplayXR) - <app>` with no `source` in
`displayxrStereo` — and once the runtime offers more than one source it suffixes the REAL camera the
same way, so the label cannot tell an app from a camera. On such a browser `camera: 'auto'` could
open the app and send it as your face, and `listShareableApps()` found nothing.

- **Detection by the opened track**: an app source advertises `baselineMm: 0` and
  `horizontalFovDeg: 0` (runtime ADR-061 decision 2); a real camera never has baseline 0.
  `isAppShareDevice()` now accepts that hint as well as `source: 'app'`. The legacy label alone is
  never enough.
- **Camera probe**: every probe path checks the opened track; an app is closed again and reported
  in `skipped` with `reason: 'app-share'`, and probing goes on. Suffixed real cameras open as before.
- **Discovery**: with no `DisplayXR: <app> (3D)` device listed, `listShareableApps()` returns the
  `3D Camera (DisplayXR) - <name>` entries as candidates (`ShareableApp.legacy: true`, `appName`
  from the label). `openAppShare()` verifies the opened track and rejects a real camera with
  `code: 'not-app-share'` (stopped again); the descriptor's `appName` falls back to the label's name.

## 1.49.0 — 2026-11-03

### Added — the content tile: share a running 3D app into a call (`./call`, `./camera`)

Preview tier. In the DisplayXR Browser a participant can share a running DisplayXR app, and every
other participant sees it in 3D on their own display (runtime ADR-061, "3D screen share"). What is
sent is the app's two views before weaving, side by side, on a **second video track** next to the
camera; each receiver weaves it for its own panel. See [`docs/call.md` § Sharing a 3D app](docs/call.md#sharing-a-3d-app).

- **Discovery** (`./call`): `listShareableApps()`, `watchShareableApps(cb)`, `isAppShareDevice()`,
  `openAppShare(deviceId)`. The browser lists each app as a `videoinput` labelled
  `DisplayXR: <app> (3D)` (id `dxr-app:…`); detection takes the label, the id prefix or the track's
  `displayxrStereo.source === 'app'`, so browsers that do not expose the hint fields yet work, and a
  missing `zeroDisparityShiftFrac` reads as 0. `openAppShare` is when the runtime asks the user on
  the sender's machine; a Deny rejects with `code: 'share-denied'`.
- **Sharing**: `handle.shareContent(stream, descriptor)`, `handle.stopContent({ stopTrack })`,
  `handle.content`; the `content` event (`{ id | 'self', on, appName }`); `CallPeer.content`;
  `tile(id, 'content')` (`data-dxr-kind="content"`); `selfContentView` (`<dxr-call self-content-view>`)
  for a woven preview of your own share.
- **Display-referred convergence**: the content message carries the disparity of the sender's
  display plane (`convergence: { known: true, frac }`, 0 for every app today); a receiver applies
  it directly, never measures the frames, and its depth slider still adds.
- **Wire**: `hello.content: true` (capability) and a `content` message, both additive (wire version
  stays 1). The content transceiver is added only when both hellos say `content`, by the pair's
  offerer with a same-generation re-offer, so an older participant never gets a second video
  m-line (nor a second camera sender) — they keep seeing your camera, and you get
  `warning { code: 'content-unsupported' }`. While content is on, the camera sends at 60% of its
  bitrate; the content track gets the side-by-side budget and holds its resolution.
- `weave`, `speaking` and `display` events now carry `kind: 'camera' | 'content'`.
- **`./camera`: a running app is never a camera.** Its label says "3D", so `stereoLabelHint` would
  have preferred it: no probe path of `openCamera` (and so `camera: 'auto'`) opens an app-share
  device, `exclude: false` included, and `label:` searches skip them. They are in `skipped` with
  `reason: 'app-share'` (`CameraSkip.reason`, new).

### Fixed — the Ultraleap hand tracker is excluded by its bare brand name; the default camera is not opened blind (`./camera`, `./call`)

1.48.0's built-in exclusion list is generic words (hand tracking, tracking camera, eye tracking,
depth camera). On Windows an Ultraleap (Leap 2 / Leap Motion Controller) enumerates as a UVC device
labelled just **"Ultraleap"**, with modes of 2:1 or squarer, so neither the list nor the pair shape
caught it; with its tracking service stopped it was free and, as the browser's *default* camera on
that box, became the call's self view (win box, 2026-11-04). The list now also names `ultraleap`,
`leap motion`, `infrared` and `ir camera`.

While an excluded device is listed and labels are visible, the default camera is no longer opened
blind and closed again: the first camera that is not excluded is opened by id, so a sensor is never
started (an eye tracker's camera must not be). With labels hidden the prime stays blind, as before.

### Added — `prefer: 'label:<text>'` opens the first camera whose label contains the text (`./camera`, `./call`)

For a URL or a config, where a per-origin `deviceId` is useless: `openCamera({ prefer: 'label:hd webcam' })`,
`addCall(wall, el, { camera: 'label:brio' })`. Case-insensitive; with no permission yet the default
camera is primed once and let go so the labels become visible; no match rejects with `no-camera`.
Explicit like a `deviceId`, so it opens an excluded device too. The call sample passes
`?camera=label:…` (and a bare `?camera=<deviceId>`) straight through.

## 1.48.0 — 2026-11-03

### Changed — auto-convergence is measured on the sender's raw frames (`./call`)

Preview tier. A stereo participant was converged by each RECEIVER, which measured the disparity of
the point between the person's eyes on the frame it decoded: a compressed copy, often downscaled
by WebRTC, measured again by every participant. The sender now measures it on its own raw camera
frames, before encoding, and sends the result on the data channel (`conv { d, c }`, `d` a
fraction of the per-eye width; at most 5 a second while the person moves, one every 400 ms while
they hold still). Each receiver still applies it as a per-eye crop, so the stream keeps the full
picture and every receiver keeps its own depth slider and display. The sender measures whatever
its self view does, including `selfView: false`, and sends nothing while its camera is off or from
a mono camera.

- New option **`sendConvergence`** (default `true`; `<dxr-call no-send-convergence>`). `false`
  sends nothing and leaves the measuring to the receivers.
- Additive on the wire, so the wire version stays 1. A sender advertises it with `hello.conv:
  true`. A sender without it (1.47 and earlier), or one silent for 1.2 s, is measured by the
  receiver exactly as before, and an older receiver ignores `conv`. The depth cursor still copies
  the received frames while it hovers a tile.
- `diagnostics().peers[i].autoConverge` gains `source` (`'sender'` / `'local'` / `null`),
  `senderFrac` and `samples`. A failed local measurement no longer drops a value held from the
  sender.
- `docs/call.md` § *Auto-convergence is measured by the sender*.

### Added — headless-mode hooks for an app that owns its layout (`./call`)

Preview tier. Everything a chat app that lays out the call itself (`ui: false`, `layout: 'none'`)
needed and had to work around; the tiles stay module-owned. Docs: `docs/call.md` § *Hooks for an
app that owns its layout*.

- **Names.** Option `name` (≤ 64 characters, control and bidi characters stripped), sent in
  `hello`; `CallPeer.name`; `handle.setName()` re-sends it; event `name { id, name }`. Additive on
  the wire (wire version stays 1): an older peer ignores it.
- **App messages.** `handle.send(peerId, data)` / `handle.broadcast(data)` on the call's data
  channel (`{ type: 'app', d }`): JSON, ≤ 16 KiB serialised, ≤ 20 a second per participant (over a
  cap: `false`, nothing sent); event `message { from, data }`. Only app messages reach the page.
  An older peer drops them silently.
- **Events.** `signal { state, code? }` (+ `handle.signal`): connected / reconnecting / closed.
  `weave { id, state, reason?, ms }`: a tile's first join and its re-join after a resize, per
  participant and `'self'`. `speaking { id, on }`, for participants and `'self'`.
- **Layout.** `tileCover` (default `'auto'` with `layout: 'none'`): the core's `rectCover` on every
  woven tile and a stereo self view. `theme.tileAspect: 'fill'`: no aspect imposed, each tile's
  crop follows its own box (the numeric default is unchanged). `handle.tile('self')`
  (`data-dxr-peer="self"`); under `layout: 'none'` the footer and self slot are
  `display: contents` so the page places the self tile. `handle.setSelfView(on)` removes / restores
  its layer. A hidden (0×0) tile is no longer painted or measured.
- **Devices.** `handle.setMic(deviceId)`, `handle.setAudioOutput(sinkId)` (tiles that join later
  too), `handle.localStream`.
- **Quality.** The `quality` event gains `path` (`'host'` / `'srflx'` / `'prflx'` / `'relay'`, from
  the selected ICE candidate pair) and `rttMs`.
- `<dxr-call>`: `name` attribute, `tile-aspect="fill"`, and the five new events as `dxr-call:*`.

### Fixed — the camera probe opened a hand-tracking camera (`./camera`, `./call`)

Preview tier. Found on hardware (Windows, DisplayXR Browser 1.9.1): with no stereo pair open,
`camera: 'auto'`'s last-resort "try every device" loop opened a hand-tracking camera — an ordinary
video input, wide enough to pass for a side-by-side pair — and the call sent its picture as 3D.
Every probe path (the named-pair fast path, the default camera, the last resort) now skips devices
whose label marks a sensor (hand tracking, eye tracking, a "tracking camera", a depth camera), plus
the new `openCamera({ exclude })` / call `cameraExclude` list; `false` turns the built-in list off.
Left-out devices appear in `skipped` with `excluded: true`; an explicit `deviceId` is opened
regardless. Also: the browser's "3D Camera (DisplayXR)" is listed LAST on Windows, so the probe no
longer assumes it is the default — a default that is a pair only by its shape no longer wins over a
camera that names itself a pair, and with an excluded default the first plain camera is the
fallback. `addCameraView` gains `aspect: 'fill'` and `rectCover`.

### Added — the dev signalling server ships in the package

`signaling/dev-server.mjs` and the five modules it imports are in the published files (not an
`exports` entry): run it by path, or import `startDevServer` from the file. Copy it unbundled
(`signaling/README.md`).

### Docs — frosted chrome over a tile works on DisplayXR Browser 0.1.16+

`docs/woven-canvas-rules.md` rule 10 and §5, and `docs/call.md`: since DisplayXR Browser 0.1.16 the
compositor draws a tile mono inside each `backdrop-filter` rect (displayxr-browser#120;
`samples/composition` is the validated case), so partial frosted chrome over a tile is fine. Never
frost a whole visible tile; effects on a tile or its ancestors (rule 7) are unchanged. The SDK's
own chrome keeps its near-solid tint. `docs/call.md` also notes that changing only the `#room=`
fragment of a page with a live call does not re-join (reload, or navigate with a changed query).

## 1.47.6 — 2026-11-03

### Fixed — a page that destroys PlayCanvas materials no longer keeps their programs (`./splat`, `./model`)

Preview tier. When a page destroys a material on a PlayCanvas tile the SDK created, either
directly or through a glTF container's `asset.unload()`, the SDK now destroys the programs that
material linked, one frame later, when no mesh instance in the app, no material asset in the
registry and no still-alive material holds them. A page that follows the engine's own teardown
(`entity.destroy()` plus destroying or unloading what it drew with) is bounded without calling
`handle.releaseEntity`. Measured on macOS, 24 swaps of distinct products under one tile: 2 live
programs (25 created, 23 deleted), against 25 (none deleted) before. A kiosk app with one
persistent stage had reached 170 live programs over 28 screen changes.

Content shown again after its material was destroyed recompiles on its first draw
(`handle.warmEntity` hides that). A material the page keeps alive keeps its programs.
`?dxrdiag=keepprograms` turns the release off for an A/B, and the overlay shows
`release patched (−N)`. It installs only on PlayCanvas 2.22.x's `Material` shape and otherwise
reports `release skipped: …`. `docs/content-lifecycle-rules.md` rule 1 and §6 are updated.

### Added — `handle.releaseEntity`: swap content in a PlayCanvas tile without leaking its programs (`./splat`, `./model`)

Preview tier. PlayCanvas never frees a shader program by itself: its `ProgramLibrary` caches every
variant for the device's life, and `Material.destroy()` (which `entity.destroy()` and a container's
`asset.unload()` reach) only empties `material.variants`. A page that swaps glTFs under
`handle.engine.root` (a carousel, a catalogue) therefore kept every program it ever showed, and a
desktop driver keeps each linked program's compiled form (about 5 MB per program, measured on one
Linux driver): a production page's GPU process grew about 8 MB/min for as long as it was open.

- `handle.releaseEntity(entity, { asset })` on `addSplat(…, { engine: 'playcanvas' })` and
  PlayCanvas `addModel` handles: collects the programs the entity's materials linked, destroys the
  entity, unloads its glTF container `asset` unless something else in the tile still draws from it,
  then destroys each collected program nothing left uses (`Shader.destroy()`, the engine's own
  release). Returns `{ programs, container }`. A no-op on Spark and three.
  Measured over 24 distinct models: live programs 5 → 47 without it, bounded at 5–16 (the model on
  screen) with it.

### Fixed — the engine kept every compiled shader until the device died (`./splat`, `./model`)

Preview tier. PlayCanvas 2.22.3 keeps every compiled vertex and fragment shader in a
module-private cache keyed by source, and `WebglShader.destroy()` deletes only the program. So
even with the programs destroyed, two compiled shaders per program stayed (10 → 91 over the same 24
swaps). The SDK now counts, per cached shader, the programs that use it and deletes it with the last
one, on every PlayCanvas device it creates (`js/inline3d-pc-shader-cache.js`: a run-time patch of the
engine's `WebglShader` prototype, since the engine is the page's own dependency; it installs only on
the 2.22.x shape and otherwise steps aside). With `releaseEntity`, shaders stay at exactly twice the
live programs. `?dxrdiag=keepshaders` turns it off for an A/B.

### Added — live GL object counts and a leak warning in `?dxrdiag` (`./splat`, `./model`)

The diagnostics overlay shows live programs and shaders on the tile's context (created and deleted
since diag attached) and the shader-cache fix's state; the dump carries them under `glObjects`. At
each content swap the SDK sees (`setSource`, a glTF container loaded into the tile's registry,
`releaseEntity`) it samples the live program count, and warns once when it has not dropped across
10 swaps of one kind and rose at more than 60% of them. `addModel`'s PlayCanvas tile now honours
`?dxrdiag` too. Nothing runs when diag is off.

### Docs

- New [`docs/content-lifecycle-rules.md`](docs/content-lifecycle-rules.md): what a swap must release,
  PlayCanvas and three.js engine facts, the hook-and-plateau pass test, the SDK's own swap paths
  measured, and what the SDK does vs what the page owns.

## 1.47.5 — 2026-11-01

### Fixed — the camera permission prime could open a phone lens and crash its camera (`./camera`, `./call`)

Before camera permission, `openCamera('auto')` primed on `{1280x720, facingMode: 'environment'}`.
On a phone whose lenses all report the same facing, that picked camera 0, one lens of the 3D
camera's pair, and on some phones a plain open of that lens, or its teardown, crashes the camera
service. The prime now asks for the default camera with no constraints. The DisplayXR Browser lists
its 3D camera first, so the prime opens the pair directly and no lens is opened. A desktop webcam is
still opened once and kept, and is then asked for the usual 1280x720 mode without a second start.
With labels visible but no 3D camera listed, the list is read once more before the fallback, since
a runtime 3D camera can appear late after a runtime restart.

## 1.47.4 — 2026-10-31

### Fixed — a declared 3D camera with portrait eyes was dropped for a plain one (`./camera`, `./call`)

- `openCamera` kept a device as a pair only if it was wider than 2.5:1. A phone's front pair with
  portrait eyes (720x1280 each, so a 1440x1280 frame) failed that test: the SDK stopped the
  "3D Camera (DisplayXR)" track and fell back to the plain default camera. A track whose settings
  say `displayxrStereo.layout === 'side-by-side'` is now a pair whatever its aspect, so the SDK no
  longer falls back once the browser offers a stereo track. Shape is still the guess for devices
  that say nothing (USB pairs).

### Fixed — before camera permission, `openCamera` opened a phone's front (head-tracker) lens (`./camera`, `./call`)

Touches `./camera` (`openCamera`'s `auto` / `stereo` probe) and so `./call`'s camera. With camera
permission already granted, nothing changes.

- Without permission the device labels are empty, so the probe used to open the platform default
  camera just to get them: on a phone that is the front lens the head tracker holds, and opening
  it coincided with every camera dropping out for about 2.4 s. It now primes permission on an
  environment-facing camera (`facingMode: { ideal: 'environment' }`), reads the list again, and
  opens a camera that names itself stereo **by id before the default**. A desktop webcam that
  reports no facing is opened once and kept as the mono fallback (no extra camera start); a phone
  with no pair still falls back to the default (front) camera for a self view.
- `camera-busy` now reads "camera unavailable: in use by another app (e.g. eye tracking) or unable
  to deliver a picture". A 3D camera that is listed but cannot deliver also fails with
  `NotReadableError`, so "every camera is in use" was wrong for it.

## 1.47.3 — 2026-10-31

### Fixed — a rear 3D camera's view was mirrored (`./camera`, `./call`)

Touches `./camera` (`addCameraView`, new read-only `StereoCamera.facing`) and `./call` (its self
tile). Front cameras and webcams behave exactly as before.

- `addCameraView`'s `mirror` now defaults to true **unless the track faces the environment**
  (`getSettings().facingMode === 'environment'`, a rear camera). Mirroring is right for a self view
  and wrong for a camera pointed at the world: on a tablet's rear 3D camera the scene came out
  mirrored (each half flipped and the eyes swapped). An unknown facing (most desktop webcams) still
  mirrors; an explicit `mirror` still wins.
- `StereoCamera.facing`: the track's `facingMode` (`'user'`, `'environment'`, `'left'`, `'right'`)
  or null when the browser does not say.
- `./call`'s self tile uses the same default (it passed `mirror: true`), and `samples/camera`
  initialises its Mirror checkbox from the view.

## 1.47.2 — 2026-10-30

### Docs only — two more panel findings in the shipped guide

No code change. `docs/making-3d-look-right.md` and `docs/woven-canvas-rules.md` (both in the
package):

- **Rule 9:** a `firstWoven` of `woven: false` is not "no 3D here". Drop the cover and keep drawing
  both eyes, since the layer can still join, and go flat only on `onLayerLost` or with no session.
  Never draw one full-width flat picture into a canvas the browser is still weaving: each eye
  would see a different half of it. To show a flat picture on purpose, remove the scene, or call
  `setStereoEnabled(false)` and keep drawing every view.
- **Rule 5:** in front of the glass, contrast matters more than the depth number. Keep bright
  subjects off near-black backgrounds, above all the ones that come closest; dark grey is the
  minimum, not the target.

## 1.47.1 — 2026-10-29

### Fixed — a splat on a camera rig briefly declared convergence at infinity (`./splat`, PlayCanvas)

Touches the preview tier (`./splat` on PlayCanvas) only.

- When a camera-rig splat's focus sat at or behind its camera — in practice the first push, before
  the first focus has landed — the adapter declared `convergence: 0` (infinity), which asks for
  the whole scene in front of the glass, for one push. It now keeps the rig as declared until the
  focus is in front of the camera. Seen on a panel as one such rig in the first 0.3–2 s of each
  page of an app built on 1.47.0 (and silently in earlier versions); 1.47.0's one-time
  convergence-0 warning is what surfaced it, and it no longer fires from the SDK's own rigs.

## 1.47.0 — 2026-10-29

The look-right release: a short guide for people and coding agents (`docs/making-3d-look-right.md`,
`llms.txt`), depth measurements and comfort-zone helpers, and opt-in `clearColor`, `setStereo` on
`./model` and `depth: 'auto'`. Every addition is opt-in: without the new options a page renders
exactly as on 1.46.0; the only default change is a few one-time console warnings.

### Comfort depth: zone-of-comfort helpers and an opt-in `depth` option

Touches the core (`.`: new pure exports), `./three` and `./depth` (the same pure exports), and the
preview tier (`./model`, `./splat`: one new opt-in option, one read-only handle field). Without
`depth`, every page renders exactly as before: no rig is declared that was not, nothing is measured.

- **`comfortZone({ viewerM = 0.6, zone = 'shibata' })`** → `{ zone, viewerM, frontD, behindD,
  frontMm, behindMm }`: the vergence–accommodation comfort zone at a viewing distance, in diopters
  and on-screen mm. `'shibata'` (Shibata et al. 2011: ≈ 0.57 D in front / 0.63 D behind at 0.6 m;
  behind unbounded once the far limit passes infinity), `'percival'` (±1/3 D), or a number.
- **`comfortDepthFactor({ frontH, backH, tileHeightM, viewerM, zone })`** → the largest `k ≤ 1` that
  puts a display-rig subject (depth in tile heights) inside the zone, from the exact geometry at
  real proportions. Only ever lowers depth; 1 on missing / invalid input.
- **`cameraRigComfortFactor({ zNear, zFar, convergence | convergenceDiopters, verticalFov, aspect,
  tileHeightM, viewerM, zone, ipdFactor, metersToVirtual })`** → the multiplier on a camera rig's
  eye separation that puts its nearest / farthest points at the zone's edge. A measurement, **no
  cap**: a camera rig's ipdFactor 1 is only physical in metre-scale worlds, so this may be well
  above 1. Infinity with nothing off the plane, NaN on bad input. No warning is added for camera
  factors above 1.
- **`depth: 'auto' | { zone }`** on `addModel` (both engines) and `addSplat` (Spark and
  PlayCanvas), display rig only: the framed subject's depth (zoom 1, no orbit), the canvas's
  physical height (`displayMetrics()`) and the display's NOMINAL viewer distance (0.6 m when it
  reports none) give `k = comfortDepthFactor(…)`, applied to the display rig's `ipdFactor` and
  `parallaxFactor` together, multiplied with `setStereo`'s values (Spark, which has no setStereo:
  the whole factor). Re-measured on first framing, a canvas resize, the first weave and a display
  event; never on zoom, orbit or per frame; re-declared only when k changes. Ignored with one
  warning on a camera rig / `controls: 'page'`; an invalid value throws at the call.
  `handle.depthFactor` reads the factor in force (1 without the option).

### Making 3D look right: depth measurements, opt-in helpers and one-time warnings

Touches the core (`.`: new pure exports, console warnings only), `./three` (re-exports, one
warning), the new `./depth` subpath, and the preview tier (`./viewer`, `./model`, `./splat`), all
opt-in. **Nothing clamps, refuses or overrides what a page asks for**: without the new options
every page renders exactly as on 1.46.0; the only default change is the console warnings below.

- **Depth measurements** (`./depth`, also on the root; the pure helpers on `./three`):
  `disparityPct({ depthH, aspect, viewerM, heightM, ipdFactor })` (display rig: `e·z/(V∓z)` over
  the tile width, the small-depth limit without `heightM`),
  `cameraRigDisparityPct({ z, convergence, ipdFactor, metersToVirtual, verticalFov, aspect })`
  (`100·b·(1/D − 1/z)/(2·tan(fov/2)·aspect)`, + behind, − in front), and `depthBudgetFromBounds`
  (a `getSubjectBounds()` box → tile heights and % of the tile width). Pure; for a raw `addScene`
  page or an agent checking its numbers. No budget tiers are built in: depth ranges measured on a
  panel are in `docs/authoring-inline-3d.md`, as reference points.
- **`clearColor`** on `SceneViewer` / `addModel` / `addSplat` (three and PlayCanvas):
  `[r, g, b, a]` in 0..1 or a CSS colour. Unset = the transparent clear, as before. An opaque clear
  avoids the stale / black pixels the weave can show where it reads alpha 0 (web#198); match the
  page colour behind the canvas.
- **`ModelHandle.setStereo({ ipdFactor, parallaxFactor } | null)`** (both engines), mirroring
  `SplatHandle.setStereo`: a depth slider. RELATIVE on the display rig (1 = by construction), sticky,
  `null` restores; `ipdScale` / `parallaxScale` accepted. Re-declares the display rig explicitly
  from the first call (nothing is declared before it). `handle.rig` reads the values in force;
  under `controls: 'page'` the page's camera rig takes them, absolute.
- **One-time console warnings** (`[inline3d]`, once per handle, the rig still sent as given): a
  camera rig with `convergenceDiopters` 0 / unset ("convergence at infinity puts the whole scene in
  front of the glass …"; also once per page from `cameraRigFromCamera` / `cameraRigFromPose` at
  convergence 0, not repeated by `setViewRig` for that descriptor), a display rig with
  `ipdFactor` or `parallaxFactor` above 1, a camera rig whose `verticalFov` is above π (degrees).
  And a layer the browser keeps `'withheld'` until `firstWoven` / `rewoven()` settles on it now
  logs its `withheldReason` once, with a hint (`cross-pass:*` / `no-quad`: a `filter`,
  `opacity < 1`, `mask`, `clip-path`, `mix-blend-mode` or `backdrop-filter` on the canvas or an
  ancestor). A transient withheld (a move, a resize) says nothing. `withheldReasonHint` is exported.
- **Docs corrected**: the camera-rig comfort note said N ≈ 0.5 m and "the runtime clamps". The
  nominal viewer is 0.6 m on a desktop panel, and the runtime does NOT comfort-clamp an
  app-declared rig (XR_DXR_view_rig §3); it clamps only values outside a field's sanity range.
- Internal: `validateSetStereo` moved to `js/inline3d-splat-shared.js` (still exported from the
  PlayCanvas splat module); new `js/inline3d-depth-budget.js` is in the published file set.

## 1.46.0 — 2026-10-14

### Depth cursor: when the runtime draws the web cursor, hand it the depth (runtime ADR-046 Amendment 4)

Touches `./cursor-depth`, `./three` (`DepthCursor`), the core tile handle, and the preview tier
(`./model`, `./splat`, `./call`, `./camera`), all only under `cursor: 'depth'`.

- In a DisplayXR Browser whose runtime draws the web cursor (`XRDisplayLayer.getCursorDepthSupport()`
  → `"runtime"`: Windows, `XR_DXR_cursor_depth` spec ≥ 8), the depth cursor draws **no sprite** and
  never hides the CSS cursor. Each frame it calls `layer.setCursorDepth({ disparityPx, u, v })` with
  the **raw** content disparity under the footprint in **device px between the outermost views**
  (< 0 = in front; no margin, clamp or filter: the runtime applies the one policy), `{ u, v }` with no
  `disparityPx` over the element with nothing 3D under it, and `setCursorDepth()` once to withdraw
  (pointer off the element, 2D, teardown). The runtime draws the browser's own cursor (`grab`,
  `pointer`, `url(…)`), lifted, softened and late-latched.
- `"none"`, an older browser, or any other browser: unchanged — the SDK sprite, its softening and
  CSS-shape mirroring, exactly as before. The browser answers `"none"` until its weave session is
  live, so a `"none"` is re-asked (below).
- The support probe: a `"none"` is re-asked every 2 s for the first 6 asks, then every 10 s with no
  cap (`CURSOR_RUNTIME_SLOW_RETRY_MS`), so a weave session that reports late (tens of seconds on a
  cold GPU) still hands the cursor to the runtime. A browser without the API is never probed.
- Covered: `DepthCursor` (pass `update(views, { layer })`; `./model`/`./splat` on three do it),
  the PlayCanvas cursor (`./model`, `./splat`), and the stereo-pair cursor (`./call`, `./camera`,
  through the tile handle; its matched output-px disparity → device px).
- New: `CursorRuntimeLink`, `cursorRuntimeCapable`, `cursorDisparityPx`, `CURSOR_RUNTIME_RETRY_MS`,
  `CURSOR_RUNTIME_PROBES`, `CURSOR_RUNTIME_SLOW_RETRY_MS` (`./cursor-depth`); `CursorPlacement.contentDisparity` /
  `contentDisparityPx` / `runtime`; tile handle `setCursorDepth()` / `getCursorDepthSupport()`;
  `XRDisplayLayer.setCursorDepth?` / `getCursorDepthSupport?` and `XRCursorDepthInit` in the types.
  `DepthCursor.update`'s second argument may now be `{ nowMs, layer }` (a number still works).
- Needs DisplayXR Browser with page API patch 0409 (browser-pvt #285) and runtime spec 8 (runtime
  #2088); safe to ship earlier, since it only activates on `"runtime"`.


## 1.45.1 — 2026-10-13

### Fixed — `cursor: 'depth'` showed up under a finger (touch)

- On a touch device, dragging a finger over a scene drew the 3D cursor, though the browser shows no
  cursor there. Since 1.44.0 the pointer took every `pointermove` / `pointerrawupdate` whatever
  its `pointerType`. Now only a **mouse** or a **hovering pen** places the cursor. A touch or a pen
  in contact clears it, including a tap that never moves (so no stale mouse hover stays up), and
  the CSS cursor is never hidden for them. This covers every backend (three.js `./model`,
  PlayCanvas `./model` / `./splat`, the `./call` / `./camera` pair cursor). They all share
  `CursorPointer`.
- New `cursorPointerHovers(e)` in `./cursor-depth`. An event with no `pointerType` (synthetic)
  counts as a mouse, as before.

## 1.45.0 — 2026-10-13

### Packaging

- `js/inline3d-cursor-shape.js` (new in this release, imported by `./cursor-depth` and so by
  `./three`) is now in the published file set. A new unit test fails whenever a published module
  imports a file the package does not ship.

### Depth cursor: the sprite is the page's CSS cursor — any keyword, and `url()` images (ADR-046 §C, page side)

Touches `./cursor-depth`, `./three` (`DepthCursor`) and the preview tier (`./model`, `./splat`,
`./call`, `./camera`), all only under `cursor: 'depth'`.

- The lifted cursor was always the arrow, so over a model whose page cursor is `grab` it showed an
  arrow. It now draws what the browser would show: the page's computed CSS cursor under the pointer.
  - **Every standard keyword** has a procedural sprite in the arrow's style (white fill, dark
    outline, the OS cursor's 19 CSS px, its hotspot at its natural point): `pointer`, `grab`,
    `grabbing`, `move` / `all-scroll`, `text` / `vertical-text`, `crosshair`, `not-allowed` /
    `no-drop`, `help`, `wait`, `progress`, `copy`, `alias`, `context-menu`, `cell`, every resize
    cursor (`n/s/e/w/ne/nw/se/sw-resize`, `ns/ew/nesw/nwse-resize`, `col-resize`, `row-resize`),
    `zoom-in`, `zoom-out`; `auto` / `default` and anything unknown → the arrow.
  - **`none`** draws nothing and keeps the OS cursor hidden: a page that hides its cursor on purpose
    stays that way.
  - **`url(a) x y, url(b), fallback`**: the first url that loads as an image (crossOrigin
    'anonymous' — same-origin and `data:` always do; cross-origin without CORS falls to the next
    item), at its natural CSS size capped at 128 px; hotspot = the explicit `x y`, else a `.cur`
    file's own, else 0 0. Loaded async and cached per URL; the keyword fallback is drawn until it is
    ready.
  - All of it softened like the arrow, in the cursor's own material (keyword sprites and images are
    textures on one soft quad: one shader program, the same 13-tap blur and opacity). No CSS filter,
    no CSS opacity.
- **`cursor: { shape }`**: `'auto'` (default, mirror the CSS), `'none'`, or a sprite name
  (`CURSOR_SHAPES`) to fix it. **`cursor: { shapeFor(hit) }`**: decide per drawn frame
  (`{ u, v, point, css, cssValue }` → a name, or nothing for `shape`'s answer).
- **Behaviour change — the CSS hide.** The cursor no longer writes `canvas.style.cursor = 'none'`
  while it draws: it sets a `data-inline3d-cursor-hidden` attribute (on the canvas, or on `<html>`
  for `pointerScope: 'window'`, replacing the `inline3d-cursor-hidden` class) plus one injected
  `cursor: none !important` rule. The page's own cursor value is never touched, so it can be read
  back (the attribute is lifted for the read and put back in the same task, so nothing paints).
  Reads happen only on frames that draw the sprite, after pointer moves (at most every 100 ms) and
  at once on pointerdown / pointerup. A page that checked `style.cursor === 'none'` should check
  the attribute (or `getComputedStyle(canvas).cursor`).
- `tools/cursor-shape-capture/run.mjs`: headless per-sprite captures over the lifted model sample
  (keywords, a `data:` url() image, `none`), hotspot stability and the Shop grab → grabbing → grab
  sequence, failing on any GL error; the samples take `&shape=`.

### Fixed — `cursor: 'depth'` (PlayCanvas) over a layer on the display rig (#185)

- A layer moved with `handle.setLayerRig(name, 'display')` is drawn by the layer rig's cameras, not
  the eye camera, so the pick never saw it and the cursor stayed on the glass over it (a round
  stage, a map tile under a camera-rig photo). The layer rig's post run, and its display run when
  it is not rounded, now join the eye pick. A ROUNDED display run (a camera rig, gain ≠ 1) gets a
  second low-res pick pass through the same round views, and each hit becomes the point the photo
  views show at the same pixels in both eyes, so the placement (unchanged) puts the arrow in front
  of the stage as the panel shows it. The two passes merge by the nearest point. Same cadence and
  readback as before (every other frame, asynchronous); the second pass exists only while a layer
  is on the display rig, and nothing at all without `cursor: 'depth'`.

### Added — a `pc.ShaderMaterial` can take part in the depth pick

- `CURSOR_DEPTH_PICK_GLSL` and `CURSOR_DEPTH_PICK_WGSL` (`./cursor-depth`): `{ declarations, output }`
  snippets that write the pick id and, under `DEPTH_PICK_PASS`, the pick depth with the engine's own
  `pickPS` chunk. Since 1.44.0 the pick pass leaves out a ShaderMaterial that does not write the
  depth target; with these it is hit like any engine material. docs/authoring-inline-3d.md §A cursor
  that respects depth.

## 1.44.0 — 2026-10-13

Touches the **core** `./three` (`DepthCursor`), `./cursor-depth`, and the **preview tier** (`./model`,
`./splat`, `./call`, `./camera`: `cursor: 'depth'`). **One deliberate look change:** a LIFTED depth
cursor is now softened by default. On the glass nothing changes (nothing is drawn there).

### Depth cursor responsiveness (`./model`, three.js)

- The arrow follows the **newest** pointer position every frame, and the pick is amortised (3 rays a
  frame) instead of casting the whole footprint synchronously.
- BVH pick: three-mesh-bvh 0.9.15 (MeshBVH only, MIT) is vendored at `js/vendor/three-mesh-bvh.js`
  and loaded **only** with `cursor: 'depth'`. Nothing on the page is mutated. Skinned, morphing,
  instanced and batched meshes, and partial draw ranges, keep three's own raycast.
- The pointer comes from `pointerrawupdate` (coalesced samples) where the browser has it.
- CarConcept, headless: `update()` 8.2 → 0.16 ms mean, 50.6 → 0.5 ms max.
- New `cursor: { debug: true | 'both' }`: rolling cost stats; `'both'` keeps the OS cursor visible
  beside the sprite (the latency check).
- If you vendor the SDK, copy `js/vendor/` too. The BVH slice imports bare `three`.

### Depth cursor: crosstalk softening of the lifted arrow (runtime ADR-046 Amendment 2 §B.7 parity)

- On a lenticular panel a lifted, white, sharp-edged arrow ghosts: crosstalk leaks a copy one
  disparity away, and its visibility scales with contrast × edge sharpness. The runtime softens its
  cursor by lift; every web depth cursor now does the same, constant for constant, so web and
  native cursors look alike: an edge blur of 0.1 × the ghost offset (the neighbouring views' split,
  panel px), capped at 6% of the arrow's drawn height and 8 px, and an opacity easing from 1 to 0.5
  with a smoothstep over 0.03 eye baselines of lift. Both are exactly zero on the glass, and the
  tip (the click point) never moves. Defaults tuned on a Windows Leia panel and confirmed on a Mac.
- **`cursor.soften`** on `./model`, `./splat`, `./call`, `./camera`, and `soften` on `DepthCursor`:
  `'both'` (default), `'off'` (the crisp arrow, pixel-identical to 1.43), `'alpha'`, `'blur'`, or
  `{ mode, blurK, blurMaxPx, blurMaxFrac, alphaMin, fullD }` over the defaults. Validated at the call.
- Drawn in the cursor's own material: a quad padded by the blur radius whose fragment shader
  evaluates the arrow analytically at the runtime's 13 blur taps (three and PlayCanvas), or the
  same function rasterised into the woven buffer (stereo pairs). Never a CSS `filter` or `opacity`.
  A frame with nothing to soften draws the crisp mesh as before; zero cost without `cursor: 'depth'`.
- `./cursor-depth` exports the pieces: `cursorSoften`, `cursorGhostPx`, `cursorProjectToCanvas`,
  `cursorPlacementSoften`, `cursorSoftArrowGLSL`, `cursorSoftArrowRaster`, `cursorSoftArrowSample`,
  `resolveCursorSoften`, `parseCursorSoften`, `CURSOR_SOFTEN_DEFAULTS`, `CURSOR_SOFTEN_KERNEL`, and
  more. The samples take `&soften=both|off|alpha|blur` next to `?cursor=depth`.
- docs/authoring-inline-3d.md §A cursor that respects depth.

### Fixed — `cursor: 'depth'` (PlayCanvas): no GL error storm from an app's own `ShaderMaterial`

- The depth pick pass renders into two colour targets (pick id + pick depth). A mesh whose
  `pc.ShaderMaterial` writes only one output (a custom backdrop, frame or chrome quad) had every
  pick draw rejected with `GL_INVALID_OPERATION: Active draw buffers with missing fragment shader
  outputs` — hundreds a second on a panel, until Chromium stopped reporting them. Such meshes are now
  left out of the pick pass (they never reached the pick buffer anyway), so nothing the cursor sees
  changes. Materials that handle `DEPTH_PICK_PASS`, followed through their `#include`s (the
  engine's gsplat material included), stay in.

### Fixed — the depth cursor drifted off a still pointer while the camera moved

- With `cursor: 'depth'` and the default `anchor: 'hybrid'`, a still pointer's arrow was pinned in
  the SCENE, so anything that moved the camera rig under it carried it away: `./model`'s idle
  turntable (8°/s) put it ~0.26 of the canvas off the pointer within ~6 s, and a damped drag or a
  scripted camera did the same. The kept line of sight now lives in the display's frame (relative
  to the canvas, in canvas heights), as in the runtime's `u_cursor_depth`, which works in display
  space: a rig orbit, pan or zoom leaves the arrow on the pointer, and a head move still
  parallaxes it like content. A canvas whose shape changes under a still pointer (a resize)
  re-anchors, as does the head pulling back past the anchor eye. `'screen'` and `'world'` are
  unchanged (neither keeps state across frames).

## 1.43.1 — 2026-10-13

### Fixed — `warmEntity` on a display-rig layer

- `warmEntity` warmed only through the eye camera(s). A mesh on a layer moved to the display rig
  (`setLayerRig`, e.g. a round stage) is drawn **only** by the layer rig's cameras, with their own
  `shaderParams`, so its real program still linked on first draw while the warm issued a variant
  nobody draws. It now warms through the layer rig's display/post cameras too.

## 1.43.0 — 2026-10-12

### `./splat` (PlayCanvas) — `warmEffect`: no frozen frame when a reveal first plays

- **`handle.warmEffect(name, opts)`** compiles the program `playEffect(name, opts)` will need and
  links it in idle time (`KHR_parallel_shader_compile`), so the effect's first frame no longer
  blocks on the link. On a Windows panel `'assemble'` froze for 250–300 ms on every cold session.
  Resolves `true` once warm, `false` when nothing could be warmed (entity scope, custom fragment
  stage). It is also on the deferred handle, so it can be called right after `addSplat`.
- **`prepareSource(src, { warmEffects: [...] })`** warms effects you will play once that asset is
  in (names or `{ name, opts }`), after its load and its transition pre-warm.
- docs/splat-effects.md §Warming an effect.

### `./splat` + `./model` (PlayCanvas) — `warmEntity`: a glTF's first draw without the freeze

- **`handle.warmEntity(entity)`** (splat handle: content under `handle.engine.root`; model
  handle: defaults to the model) compiles the entity's lit programs in idle time through the
  renderer's own `MeshInstance.getShaderInstance`, with its exact pass, light hash, lights, view
  format and the eye cameras' live shader params. It then links them off the frame
  (`KHR_parallel_shader_compile`, time-sliced issuing), so the first draw no longer blocks.
  PlayCanvas links every new lit program synchronously on first draw: a 13-material car froze
  0.8–0.95 s on a panel. On Khronos CarConcept (13 programs), headless: 0 links on show (from 13),
  worst frame 20 ms (from 102 ms with the shader cache warm, 2.69 s cold), pixel-identical. Spark
  and three resolve 0. docs/playcanvas-adapter.md §warmEntity.

## 1.42.1 — 2026-10-12

Touches the **preview tier** (`./call`, `./camera`) only: auto-convergence and the stereo-tile depth
cursor are steadier on a wide-baseline camera. No API change.

### Auto-convergence holds the face on a 120 mm-baseline camera

- Found on the SR laptop's built-in stereo camera (120 mm baseline, grayscale): auto-convergence
  flipped between the face and the background. On a dim frame the sparse block grid (1.5 blocks
  apart) matched ~9 blocks, 3-4 on the face, too few to form the subject mode, so the background
  won. The grid is now one block apart (~36 blocks: the face on every frame, ±1 px instead of ±4),
  and a mode's bin widens with its disparity (10%), so a near face's own relief stays one group.
- The convergence shift may now reach 20% of the eye width (was 12%): that camera sees a face at
  0.6 m at ~22% of the eye width, ~11% per eye, which left no room to lean in.

### Stereo-tile depth cursor: steady at foreground edges

- The footprint was matched from the left eye's image only. At a foreground edge the left eye's
  block can sit on the subject while the right eye's sits on the background, and the arrow jumped
  out and back frame to frame. Each footprint point is now matched from BOTH eyes, every match must
  pass a left-right consistency check (matched back, it lands within 1 px of where it started), and
  the nearest value counts only when a second sample agrees; otherwise the arrow stays on the
  glass. Over 20 live frames across a face edge: 200 → 35 large jumps.

## 1.42.0 — 2026-10-11

Touches the **core** `./three` (`DepthCursor`) and the **preview tier** (`./model`, `./splat`,
`./call`, `./camera`: `cursor: 'depth'`), plus `./cursor-depth` (`CURSOR_DEFAULT_TUNING`). **One
deliberate default change.**

- **Depth-cursor margin 0.03 → 0.015 eye baselines (default change),** about 1 mm of crossed
  on-screen disparity at a 63–65 mm IPD instead of about 2 mm. Runtime ADR-046 Amendment 2 A.2 was
  halved after a Windows panel check, because 0.03 floated visibly off the content. The runtime
  makes the same change (`U_CURSOR_DEPTH_DEFAULT_MARGIN`), so web and native cursors still agree.
  Every depth cursor takes the default from `CURSOR_DEFAULT_TUNING`: `DepthCursor`,
  `cursor: 'depth'` on both engines, and the stereo-tile pair cursor. `margin` still overrides it:
  pass `margin: 0.03` for the 1.41.0 look.

## 1.41.0 — 2026-10-11

Touches the **core** `./three` (`DepthCursor`'s look and two defaults) and the **preview tier**
(`./model`, `./splat`, `./call`, `./camera`: `cursor: 'depth'`), plus `./cursor-depth` (additive
exports, one deprecation). **Two deliberate default changes**, per runtime ADR-046 Amendment 2
("one cursor policy everywhere"): pages that use a depth cursor will see it sit further forward and
stop going behind the glass.

### Depth cursor: one policy everywhere, and the arrow

- **Never behind the glass (default change).** The target is now `d < 0 ? max(d − margin, −0.6) : 0`:
  the cursor only comes forward, to stay ahead of content that comes out of the screen. Over content
  on or behind the glass it stays on the glass. The clamp is `[−0.6, 0]` (was `[−0.6, +0.6]`), and
  `cursorTarget` never returns more than 0 whatever a tuning's `maxDisparity` says.
- **Margin 0.005 → 0.03 eye baselines (default change),** about 2 mm of on-screen disparity at a
  65 mm IPD: the value native apps and the runtime use. `margin` still overrides it.
- **On the plane it is the OS cursor.** Nothing is drawn unless the filtered disparity is at or past
  −0.005 baselines (about 0.3 mm) and at least 0.5 panel px. Off the subject the sprite is now
  **hidden**, not drawn at zero disparity, and the CSS cursor the page set is left alone (a cursor
  the page changes while the sprite hides it is no longer overwritten on restore).
- **The arrow replaces the crosshair.** Every depth cursor (three, PlayCanvas, and the stereo-tile
  cursor on `./call` / `./camera`) draws the same classic arrow: 12 × 19 px proportions, white with a
  dark outline, its **tip** on the hotspot. Its default size is the OS cursor's, 19 CSS px of the
  canvas, recomputed as the canvas resizes; `height` still overrides. `DepthCursor`'s `color`
  default is now white. Mirroring a page's CSS cursor (`grab`, `url(…)`) into the sprite is future
  work (ADR-046 Amendment 2 §C).
- **The stereo-tile cursor runs on the shared core.** `./call` / `./camera` take the target, margin,
  threshold, filter and arrow from `./cursor-depth` instead of their own copies. Tile pixels convert
  to eye baselines through the tile's `displayMetrics()` (the panel's pixel pitch, × the eye
  separation; the CSS reference px until it answers).
  - This subsumes 1.40.2's change (#164), which already moved the stereo
    tile's margin from ~1–2 buffer px to **2 mm** of on-screen disparity (0.3 mm hand-back),
    converted through `displayMetrics()`. That conversion is kept. The margin and threshold are now
    the core's 0.03 / 0.005 **eye baselines** (≈1.9 mm / 0.3 mm at the default 63 mm eye
    separation) rather than fixed millimetres, so stereo tiles, lifted tiles (runtime #1908) and
    scenes share one rule.
  - The comfort cap is now the core's −0.6 baselines (it was 8 % of the eye width).
  - The pair cursor's own constants (`PAIR_CURSOR_MARGIN_M`, `PAIR_CURSOR_SHOW_M`,
    `PAIR_CURSOR_SHOW_MIN_PX`, `PAIR_CURSOR_CLAMP`; an internal module, not public API) are gone.
- **`./cursor-depth`, additive:** `cursorShouldDraw`, `CURSOR_DRAW_THRESHOLD`, `CURSOR_DRAW_MIN_PX`,
  `cursorDefaultHeight`, `CURSOR_ARROW_CSS_PX`, `CURSOR_ARROW`, `CURSOR_ARROW_FILL`,
  `cursorArrowInset`, `cursorArrowMesh`, `cursorArrowFootprint`, `cursorFootprint` (typed now),
  `CURSOR_FILL_COLOR` / `CURSOR_OUTLINE_COLOR`. `CursorPlacement` gains `solved` and
  `pxPerBaseline`, and `active` now means "drawn". `CursorDepthPlacer.update` takes an optional
  `canvasPx` for the pixel floor. **Deprecated:** `cursorCrosshairMesh` (unused by the SDK; removed
  in 2.0).

## 1.40.2 — 2026-10-11

Touches the **preview tier** (`./call`, `./camera`) only; no API change.

### Stereo-tile depth cursor: the margin is 2 mm on the glass

- The arrow now floats **2 mm** (of on-screen disparity) in front of content that comes out of the
  screen, and hands back to the OS arrow under **0.3 mm** — the runtime's 0.03 / 0.005 of the eye
  baseline, so a stereo tile's cursor and a lifted tile's (runtime #1908) sit identically. 1.40.1
  used ~1–2 buffer px, which on a small tile was a fraction of a millimetre. Physical units come from
  the tile's `displayMetrics()` (the panel's pixel pitch); before it answers, the CSS reference px.

## 1.40.1 — 2026-10-11

Touches the **preview tier** (`./call`, `./camera`) only: how `cursor: 'depth'` looks and moves. No
API change.

### Stereo-tile depth cursor: the normal arrow, and only ever in front of the screen

- **It never goes inside the display.** 1.40.0 put the cursor at the depth of whatever was under
  it, so over a background behind the glass it sank behind the glass too. Now the depth only moves
  to keep content that comes OUT of the screen from overlapping it; over anything on or behind the
  glass it stays on the screen plane.
- **It is the normal arrow, not a crosshair.** On the plane nothing is drawn: it is the OS cursor,
  untouched. Only while the person under it pops out is the arrow drawn into both halves, just in
  front of them, at the OS arrow's size (19 CSS px; `height` still overrides it), with the OS
  cursor hidden exactly then. The footprint now covers the arrow's body, not a ring round its tip.
- Same filter as before: it comes forward fast and hands back to the OS arrow smoothly as the
  content sinks. Matches the native lifted-content cursor (runtime #1908).

## 1.40.0 — 2026-10-10

Touches the **preview tier** (`./call`, `./camera`) only: one new option, off by default. New type
`PairCursorOptions`; nothing removed, no default changes.

### `./call` + `./camera` — a depth cursor on stereo tiles (`cursor: 'depth'`)

- The scene cursor of 1.36.0 (runtime ADR-046) comes to the call and the camera view. Over a 3D
  tile — a stereo peer, or your own stereo self view — a crosshair just in front of the person
  under the pointer replaces the CSS cursor. Before, the flat cursor sat on the glass, drawn over a
  face whose disparity says it is in front: the depth violation ADR-046 is about.
- A pair has no scene and no depth buffer, so the depth is **measured**: the cursor's footprint is
  block-matched between the two halves of the tile's own frames (the same matcher auto-convergence
  uses), the nearest confident match wins, and the crosshair is drawn into both halves with that
  disparity plus a small margin. Nothing matched → the display plane. Same fast-rise / slow-sink
  filter as the scene cursor. A mirrored self view flips the pointer, never the disparity.
- Zero cost when off: the option is validated at the call, and the cursor module is a dynamic
  import made only on opt-in. When on, it costs nothing until the pointer is over a woven tile,
  then a ~15 Hz grayscale copy of that tile's source (it shares the auto-convergence copy) and a
  9-block match when the pointer or the copy changes.
- `addCall(…, { cursor: 'depth' })`, `<dxr-call cursor="depth">`, `addCameraView(…, { cursor:
  'depth' })`; `{ height, pointerScope }` tune it (`margin` / `anchor` are scene-only and refused).
  Lifted (2D→3D) and flat tiles keep the normal cursor. `diagnostics().peers[i].cursor` reads the
  last placement. The `call`, `call-embed` and `camera` samples turn it on (`?cursor=0` turns it off).

## 1.39.0 — 2026-10-09

Core (`.`) changes are **additive**, with every existing default unchanged: `firstWoven` and
`rewoven()` settle on the browser's `wovenState` report where it exists (the hold path elsewhere,
byte for byte), the optional `onResize` on `addScene`, a warning on a double attach (the call
proceeds as before), and the display reads (`getDisplayInfo()` / `getRenderingModes()` /
`requestRenderingMode()`) waiting for a layer's first frame instead of answering `null` / `[]`
early. One **preview-tier default** changes: `rectCover` is `'auto'` on `./splat` and `./model`
(`'off'` in the core). New types only (`WovenState`, `WovenWithheldReason`, `RectCoverOption`);
nothing removed.

### Core: `firstWoven` / `rewoven()` settle on the browser's join report (`.`, additive)

- **`XRDisplayLayer.wovenState`** (`'pending' | 'woven' | 'withheld'`, plus `withheldReason`) is
  the browser's per-frame report of whether a layer's rect went into the weave (DisplayXR Browser
  draft PR #258, Windows, feature-flagged). Detected with `'wovenState' in
  XRDisplayLayer.prototype`. Where it is absent (mac, Linux, Android, Windows builds without it)
  nothing changes: the hold, `confirmed: false`, byte for byte.
- Where it is present:
  - **`firstWoven`** settles `{ woven: true, confirmed: true, reason: 'woven' }` on the first
    `'woven'` read once a stereo frame is drawn, with no hold.
  - **`rewoven()`** settles on a `'woven'` read that follows a `'withheld'`/`'pending'` read seen
    after the call, or three session frames after the last box change seen after the call, or,
    when no box change is seen after the call, three session frames after the call. The report
    is a live per-frame level trailing the join by 1–3 frames, so a read three frames on reflects
    the rect as it was at the call; a `'woven'` from the old rect, or one read on the frame of the
    call, never settles it. A stereo frame since the call is still required, and the cap stays.
    - The no-change case is the common one: a page that moves the canvas, then calls
      `rewoven()`. It used to wait a full hold of steady `'woven'` reads (a kiosk panel run:
      46/46 calls confirmed, median 1206 ms, the same as the timer path). It now settles about
      three frames after the call (~50 ms). The timer path (no `wovenState`) is unchanged.
  - **The cap stays, as a safety.** A layer that never leaves `'withheld'` (a CSS effect on an
    ancestor) settles `{ woven: false, confirmed: true, reason: <withheldReason> }` (or
    `'pending'`) four holds after the call, never sooner than 4.8 s. That is a level, not a loss:
    the canvas is not taken flat and `rewoven()` keeps working.
- **New read-only `handle.wovenState` / `handle.withheldReason`** on the `TileHandle`, read live
  (`null` where the browser does not report it, `'pending'` while the window has no layer). Types:
  `WovenState`, `WovenWithheldReason`; `FirstWovenResult.reason` gains `'woven'`, `'pending'` and
  the withheld tokens.
- "Woven" means submitted to the weave. A GPU-stage failure after submit is not reflected.

### Cover across a rect change, owned by the SDK (`rectCover`; core primitive, subpath default)

- **New `rectCover` option on every `add*()`**: `'auto' | 'off' | { color?, snapshot? }`. Once a
  window has woven, a change of its canvas's CSS size, dpr or page position raises a cover on the
  frame the change is seen, and cuts it when `rewoven()` settles. A further change while it is up
  restarts the wait. `remove()` and session end take it out of the DOM.
  - **What the cover is:** a 2D canvas placed as the canvas's next sibling, never a second woven
    canvas. It has `pointer-events: none` and `data-inline3d-cover`, and it is filled with `color`
    (default `#000`).
  - **The snapshot:** with `snapshot` (the default), the cover also shows the last frame: the left
    eye, cover-fit to the new box. It is taken once per change, with one `drawImage` into a canvas
    the size of the CSS box. Never `toDataURL`, never per frame.
  - **Not before the first join:** cover a fresh canvas yourself until `firstWoven` (rule 5).
- **Defaults.** `'off'` on the core `addScene` / `addImage` / `addVideo` (frozen tier, unchanged).
  **`'auto'` on `./splat` and `./model`, all engines.** That is a default change in the preview
  tier: a page that already runs its own cover passes `rectCover: 'off'`.
- **`rewoven()` now also restarts on a pure move** (core, timing only). The box it watches gained
  the canvas's page position (viewport rect plus document scroll, whole CSS px). A canvas moved
  to another place at the same size goes through the same identity gap. Scrolling the document is
  not a move. A scroll inside a nested scroller does read as one.
- From a kiosk demo that keeps one woven canvas and moves it between screens: a black box at the
  new rect for 0.4–1.2 s, covered by hand on timers until now.

### Resize and draw in the same task (`./splat`, `./model`; core `onResize`, additive)

- **The PlayCanvas viewer** (`./splat` `engine: 'playcanvas'`, `./model`'s default engine) now
  resizes its backing store and replays the last frame inside the ResizeObserver callback, which
  runs before the paint. Before, it waited for the next animation frame, and for one paint the
  old store was shown stretched onto the new box.
  - **The replay keeps its proportions.** The cached frustum's x row is scaled by the aspect
    change, until the runtime's next views carry the true one.
  - **Guards.** A callback that arrives while the viewer is drawing, or re-entrantly while it is
    resizing, takes the old one-frame debounce instead.
  - **Not covered:** `./splat` on Spark and `./model` `engine: 'three'` (`SceneViewer`) keep the
    one-frame debounce for now.
- **Core `addScene(…, { onResize(box) })`**, optional. It is called in the same ResizeObserver
  callback with `{ width, height, dpr }`, so a page-drawn window can resize and draw before the
  paint too. It runs only on a real change, and a throw is caught. Without it, nothing changes:
  no observer is attached to a scene canvas.

### Display reads wait for the layer's first frame (core `.`, additive, no new API)

- **`getDisplayInfo()` / `getRenderingModes()` / `requestRenderingMode()`**, on a tile handle or
  the wall, called before the window's layer has delivered its first frame now **wait for it** and
  ask the layer then. Before, a page calling them right after `add*()` got `null` / `[]` (and a
  request answered "not forwarded"): the browser only answers once the layer has a weave session,
  and `null` is documented as "no glasses-free display". Found by the samples panel test (#151),
  which worked around it page-side with `await handle.firstWoven`; that is no longer needed.
  - **Released by** the first `'woven'` read where the browser reports `wovenState`, or the
    layer's first stereo frame elsewhere. No first-woven hold. A `'withheld'` read does not
    release: the layer reads it right after creation, before the weave session can answer
    (measured on a Chromium 156 panel build: released on it, `getDisplayInfo()` answered `null`
    at 1.55 s while the layer only read `'woven'` at ~3.9 s).
  - **A `null` / `[]` answer before the cap is not returned.** The read is asked again on each
    later release signal (the next `'woven'` read, or the next session frame once a stereo frame
    has been drawn) and resolves with the first non-empty answer, on both paths.
    `requestRenderingMode()` is forwarded once on the release, not retried.
  - **Capped** at the first-woven cap: four holds from the layer's construction, never under
    4.8 s. Only past it is the layer's `null` / `[]` returned, as a real absence.
  - **Unchanged:** once a read on the layer has answered for real, later calls go straight
    through; no session, no live layer, a failed layer, or a window removed / session ended
    mid-wait settles at once, as before.

### Double-attach warning (core, and the `./splat` / `./model` entries)

- `addScene` / `addImage` / `addVideo` / `addSplat` / `addModel` on a canvas that is still
  registered on the same wall (not yet `remove()`d) now **warns**, once per canvas. The warning
  names the method and the live registration, and says the call is rebuilding the layer (a fresh
  0.4–1.2 s identity gap) or putting a second renderer on the context.
- **It is a warning only, so no page changes behavior.** The call proceeds exactly as before: the
  core closes and rebuilds the layer, the subpaths attach a new renderer, and the call returns its
  own new handle. A page that re-adds to swap pictures keeps working.
- To swap content, redraw a source canvas or use `setSource`. To re-register on purpose,
  `remove()` first.
- `./splat` and `./model` check at their entry, not only in `addScene`: their renderer exists
  before their core window, so a second call during the first one's load is caught too.
- From a kiosk demo that attached its stage twice per screen visit.

### Every session frame presents (`./splat`, `./model`, `./viewer`)

- The viewers behind the scene subpaths now draw on **every** session frame they are handed. This
  covers the PlayCanvas viewer (`./splat` `engine: 'playcanvas'`, `./model`'s default) and
  `SceneViewer` (`./splat` on Spark, `./model` `engine: 'three'`, `./viewer`).
  - **Before the first good frame,** a frame they cannot draw (a short view list, a missing or
    degenerate viewport) used to draw nothing. It now draws the mono camera into both halves: the
    subject flat if it is loaded, a cleared frame if not. Afterwards they replay the last good
    frame, as before.
  - **No source, or nothing visible,** still draws a frame.
  - **Before the engine has created its GL context,** nothing can be presented, and creating one
    early would give it the wrong attributes.
  - The dark-blink rule holds: no clear without a draw.
- **Note for `addScene` pages:** the SDK cannot enforce this for a window your page draws. Draw on
  every `onFrame` ([`woven-canvas-rules.md`](docs/woven-canvas-rules.md), "redraw every frame").
  A fully transparent woven frame weaves **black**: a browser bug (browser-pvt #255), listed there
  as a known limitation.

## 1.38.0 — 2026-10-09

Touches the **preview tier** (`./call`, `./splat`) only: one default and two additive handle
methods. No export changes; `SplatHandle` gains two methods in `splat.d.ts`.

### `./call` — the stereo self view auto-converges too

- The call's self view now follows the call's **`autoConverge`** option (default `true`) instead of
  being hard-wired off, so your own stereo camera feed sits at the display plane like the remote
  tiles. `autoConverge: false` turns it off for both. (`samples/camera` also starts with
  auto-convergence on.)

### Splat handle: `finishSwap()` and `rewoven()` (scene subpath `./splat`, additive)

- **`handle.finishSwap()`** ends a running `setSource` transition now: the incoming asset at its
  end state, the outgoing one gone, in this task. A no-op when none runs. The sequencer already
  did this internally when a newer swap landed; it is now a page call. Needed by a page that keeps
  ONE woven canvas across screens and leaves a photo screen mid-crossfade: without it the next
  screen waited a transition out (about 1 s measured) before it could draw, and the canvas showed
  nothing meanwhile.
- **`handle.rewoven()`** forwards the core window's `TileHandle.rewoven()` (1.1x), which the splat
  handle had left out while forwarding `firstWoven`. Cover the canvas across a rect change (moved
  into a box, fullscreen, a layout resize) and release on it; `{ woven: false, reason:
  'unsupported' }` at once without a session.
- Both came from a kiosk demo's fast screen switching (black box in the moved canvas, a stalled
  stage queue), vendored there as a local patch first.

## 1.37.1 — 2026-10-07

### Depth cursor: hybrid anchor keeps the line of sight, not the foot

- 1.37.0's `'hybrid'` held the sprite's foot on the glass while the pointer was still. When the
  depth under a still pointer changed (content animating under a resting mouse, or the first
  frames after load), the sprite then rose along the display NORMAL. For an off-axis viewer that
  pulls it off the pointer (27 px in the runtime's off-axis capture).
- It now keeps the line of sight from the last pointer move, and sits on that line at the current
  depth:
  - **head moves:** the sprite stays put (it parallaxes, as in 1.37.0);
  - **depth changes:** the sprite slides along that line, so it stays on the click point for the
    viewer who placed it;
  - **stop frame:** still continuous.
- Matches the runtime's `XR_DXR_cursor_depth` v3 rule. Tests cover it, including an off-axis
  depth-change case and a head moving nearer; each mutant is caught.

## 1.37.0 — 2026-10-07

Driven by a tester's run on a head-tracked panel (the depth cursor shipped in 1.36.0). Additive
API, plus two deliberate default changes to the cursor, which is opt-in, so nothing changes for a
page that does not use it.

### Depth cursor: parallax, margin, overlays, visibility

- **The cursor now parallaxes like the content (new default `anchor: 'hybrid'`).** 1.36.0 kept
  the sprite on the line of sight through the pointer. Its image on the glass then never moved
  with the head: disparity without motion parallax. On a head-tracked display that reads as "at
  the glass", behind the content it should sit on.
  - **Hybrid:** follows the pointer exactly while it moves, and stays world-fixed while the
    pointer is still, so it parallaxes with the content as you look around. It is continuous at
    the moment the pointer stops.
  - **`anchor: 'screen'`:** the 1.36 behaviour.
  - **`anchor: 'world'`:** always straight in front of the pointer's canvas point.
- **Default margin 0.03 → 0.005** (eye-baseline units, about 1.5 mm at 60 cm). The old default
  floated 1–2 cm off shallow content; the cursor now rests on what it hovers. There's also a
  `margin` option.
- **`pointerScope: 'window'`:** the cursor stays active over DOM layered on the canvas (overlay
  buttons), and the CSS cursor is hidden page-wide while it shows.
- **Filled, outlined crosshair** instead of 1 px lines, which read too thin through the lens.
  Both engines draw it the same way.
- **`./model` / `./splat`:** `cursor` also takes an object, `{ margin, anchor, height,
  pointerScope }`, validated at the call.
- **`./cursor-depth`:** `CURSOR_ANCHOR_MODES`, `CursorOptions`, `resolveCursorOption`,
  `cursorCrosshairMesh`, `cursorModelMatrix`; `CursorDepthPlacer` takes `{ anchor }`.
- **Docs:** `hitTest` must be cheap and cover everything that sticks out.
- **e2e:** `test:e2e:cursor` adds a head-move check on the real viewers. Hybrid and world stay
  world-fixed and screen slides; this holds on both engines, for models and splats.

## 1.36.0 — 2026-10-07

Additive everywhere it touches: the **core** `./three` (new helpers, minor per
`docs/sdk-stability.md`), the **preview-tier** `./model` and `./splat` (one new option,
`cursor: 'depth'`), and a new dependency-free subpath `./cursor-depth`. Nothing existing changes;
nothing runs unless a page asks for it (`cursor: 'depth'`, or constructs a `DepthCursor`).

### Depth-aware cursor — `DepthCursor` (`./three`) + `./cursor-depth`

- **The cursor rises to the content it hovers.** The CSS cursor is drawn on the glass (zero
  disparity), so over content that pops out it sits *behind* what it covers: a depth violation.
  `new DepthCursor(THREE, { canvas, hitTest: raycastHitTest(THREE, [model]) })` tracks the pointer,
  hit-tests the cursor footprint against your content, and places a crosshair just in front of the
  nearest hit (add `cursor.object` to the scene; call `cursor.update(views)` each frame before
  rendering). It hides the CSS cursor exactly while the crosshair replaces it, and gives it back in
  2D and off the canvas.
- **Same maths as native apps.** `./cursor-depth` is a line-for-line port of the runtime's
  `u_cursor_depth` (displayxr-runtime ADR-046, `XR_DXR_cursor_depth`): the same geometry
  (solved from the views alone, so display and camera rigs, scale and head tracking just work),
  the same defaults (margin, comfort clamp, fast rise / slow sink), and the same test numbers.
- **Head motion leaves it put.** The crosshair stays under the mouse on the glass while you look
  around; only its depth follows the content under that line of sight.
- **`./model` and `./splat`: `cursor: 'depth'`** (preview tier, additive). This is one option on
  both engines:
  - **PlayCanvas:** hit-tests with the engine's own depth picker. One low-res pass covers meshes
    and splats; it runs every other frame, only while the pointer is over the tile.
  - **three / Spark:** raycasts the subject. On Spark that is about 8 ms a ray, so it's amortised
    to one ray a frame; PlayCanvas is the cheaper engine for splats with the cursor.
  - **No option, no cost:** nothing is built, and on PlayCanvas the cursor module isn't even
    downloaded.
  - **Samples:** `samples/model/?cursor=depth`, `samples/splat/?cursor=depth`.
- `DepthCursor` option `raysPerFrame`, for an expensive hit test.
- **e2e:** `npm run test:e2e:cursor` drives the real viewers (both engines, model and splat) with
  two off-axis views and checks the crosshair sits at *content − margin* over the subject and on
  the glass off it.

## 1.35.0 — 2026-10-06

Touches the **preview tier** (`./camera`, `./call`) additively. The core is unchanged (one new
unit test pins its existing behaviour).

### `./call` + `./camera` — the self view never shows a squeezed pair (web#131)

- **The self view follows its tile's `firstWoven`.** Seen once in the DisplayXR Browser: a
  call's self view showed the whole packed L|R pair in each eye under a `You · 3D` badge, the
  look of a canvas the browser is not weaving. `addCameraView` now watches `handle.firstWoven`
  the way a remote tile does: on `woven: false` (`'layer-failed'`, `'session-ended'`) the view
  drops to `'flat-left'` (one eye, mirrored), re-registers a refused layer up to 4 times with
  backoff, and re-weaves on `_reroute(true, wall)` when a wall comes back.
- **The self badge is honest**: `3D` only while the view is on the woven route.
- **`CameraView` additions**: `fallbackReason`, `weaveState()` and the `onRouteChange` option
  (types: `CameraViewWeaveState` in `camera.d.ts`).
- **`call.diagnostics().self`** = `{ route, woven, reason, firstWoven, layerRetries }`, so the
  next occurrence can be diagnosed from devtools.
- Hardening, not a root-cause fix: `firstWoven` is the SDK's hold timer, so a layer the browser
  silently never joins still reads as woven.

## 1.34.0 — 2026-10-06

### `./model` — the PlayCanvas drag is a turntable again

- `addModel` on PlayCanvas (the default) had inherited `addSplat`'s photo-splat drag: a tilt capped
  at ±15° from the press that relaxes back to centre on release. On a mesh that reads as "the
  movement is too small and it snaps back". It now uses the three path's turntable: cumulative, a
  full drag across the tile is a half turn, and the model stays where you leave it. New option
  **`orbitStyle: 'turntable' | 'tilt'`** (PlayCanvas only; default `'turntable'` for addModel).
  `'tilt'` restores the photo mapping. `addSplat` is unchanged.

## 1.33.1 — 2026-10-06

### Fixed — woven `addModel` tiles drew nothing (1.28.0–1.32.0)

- On every DisplayXR Browser, an `addModel` tile (PlayCanvas, the default) loaded its glTF and then
  drew nothing in 3D, logging `GL_INVALID_OPERATION: glBlitFramebuffer: Invalid operation on
  multisampled framebuffer` every frame. **Cause:** the core's scene-buffer check (1.28.0) called
  `canvas.getContext('webgl2')` after the first stereo frame, before PlayCanvas had booted, so it
  CREATED the tile's context with the default attributes (`antialias: true`). PlayCanvas then got
  that context back, its own attributes ignored, and its MSAA resolve could not blit into the
  multisampled default framebuffer. `addSplat` tiles drew, but on a context they never asked for
  (MSAA on, `preserveDrawingBuffer` ignored).
- New `addScene` option **`bufferClamped`**. With it the core never inspects or creates the
  canvas's context. Every SDK renderer passes it (they clamp their own buffers). A page running an
  engine that creates its context after `addScene` should create the context first, or pass the
  option.

## 1.33.0 — 2026-10-06

Touches the **preview tier** (`./call`) only: one default value. No export is added, removed or
renamed, and no type changes.

### `./call` — the hosted signalling server is now `wss://signal.displayxr.org`

- **`DXR_SIGNAL_DEFAULT` is `wss://signal.displayxr.org`** (was
  `wss://dxr-signal.displayxr.workers.dev`), and the internal failover list `DXR_SIGNAL_ALIASES` is
  now `[signal.displayxr.org, dxr-signal.displayxr.workers.dev]`. A `dxrSignaling()` / `<dxr-call>`
  with no `signaling` connects to the vanity domain first and falls back to workers.dev if it
  cannot be reached, on the first join and on every reconnect (RFC 0003 §5g step 3; the custom
  domain went live on 2026-10-06 on the same Worker deployment, so rooms are shared and a caller
  on either host meets one on the other).
- **Nothing to do for existing pages.** A page that names either host explicitly
  (`signaling="wss://dxr-signal.displayxr.workers.dev"` or `"wss://signal.displayxr.org"`) still
  gets failover to the other. A self-hosted URL is untouched: it is tried as given, with only the
  `aliases` the page passes. SDKs up to 1.32.0 keep defaulting to workers.dev, which stays live as
  an alias for at least two minor releases and until its traffic is negligible; its retirement
  will get a CHANGELOG notice first (`docs/signaling-domain.md`).
- A page that compares a URL against `DXR_SIGNAL_DEFAULT` to detect "the hosted server" should
  compare hosts against both names during the transition.

## 1.32.0 — 2026-10-06

Touches the **core** additively (one new handle method, two new exports) and the **preview tier**
(`./splat`, PlayCanvas backend).

### Hosted signalling server (`signaling/`, not part of the npm package)

- **`welcome` is now always the first message a joined peer receives.** With a real TURN key the
  server awaits a credential mint between reserving a peer's slot and welcoming it; another peer
  joining or signalling in that window used to reach the first peer *before* its own welcome, and
  that welcome's `peers` then omitted the newcomer. Messages addressed to a not-yet-welcomed peer
  are now held and flushed behind its welcome, and the roster is read when the welcome is sent. The
  SDK was already tolerant of the old order (its transport replays early `peer-joined`s); raw
  `dxr-signal/1` clients were not. No protocol field changed.

### Core — `handle.displayMetrics()`

- **`handle.displayMetrics()`** → `{ canvasSizeM, metersPerCssPx, displaySizeM, nominalViewerM,
  eyeSeparationM, source }`: the tile in physical units, derived from `getDisplayInfo()` (panel
  pitch × `devicePixelRatio` × the canvas's CSS box). Never rejects. Anything the display can't
  report comes from `DISPLAY_METRICS_DEFAULTS` and is flagged in `source`. **Eye separation is
  always the 63 mm default**, because no browser or runtime surface reports one. Also exported as
  the pure `displayMetricsFrom(info, rect, dpr)`.

### `./splat` (PlayCanvas backend)

- **`handle.setStereo({ ipdFactor, parallaxFactor })`**: live stereo strength. It re-declares the
  rig in force on the next frame with no cut (pose, focus and framing kept). Keys merge, a `null`
  key returns to the asset's own value, and `setStereo(null)` clears both. Sticky across
  `setSource` / `setRig`. `handle.rig.stereoDefault` holds the asset's own values.
  docs/playcanvas-adapter.md §setStereo.
- **`handle.setDepthEnvelope({ maxFrontM, edgeM, bandM, stage, rects, viewerM, canvasSizeM })`**:
  the frame envelope. Content may come out of the glass only well inside the frame and away from 2D
  elements. Gaussians past the cap slide back along their own rays from the declared camera rig,
  so the picture, the sort order and the stereo rule all hold. It is tile-wide and keyed on the
  live declared rig (convergence, lens, `ipdFactor × metersToVirtual`), so every asset is covered
  from its first frame, through crossfades and through `setStereo`, with no per-asset install.
  Camera rigs only. docs/splat-effects.md §Depth envelope.
- `setStereo({ ipdScale, parallaxScale })`: the same scalars RELATIVE to each asset's own
  (`rig.stereoDefault`), re-applied to every asset `setSource` brings in. Per scalar, the absolute
  and relative keys are exclusive; the last one given wins.
- **`splatHandle.displayMetrics()`**: the core tile's `displayMetrics()`, on the splat handle.
- The deferred PlayCanvas handle (what `addSplat` returns before the engine module loads) now has
  `setStereo`, `setDepthEnvelope` and `displayMetrics`. A call right after `addSplat` was
  `not a function`. A test now pins this.
- `STAGE_ORDER` gains `'envelope'` (between `custom` and `cull`), so a page's custom effect runs
  before the cap.

## 1.31.0 — 2026-10-05

The 1.29 `./call` option spellings stay accepted (with their warning) for one more release; they go in 1.32.

Touches the **preview tier** (`./viewer`, `./splat`, `./model`: the eye cameras they draw) and adds
one **core** option and export. Pixels move only around a tracking acquisition or loss.

### Added — the tracking ease (`viewerEase`, default on)

- When a viewer is acquired (the views jump from the untracked fallback viewpoint to the tracked
  eyes) or lost, the SDK's renderers now glide the eye cameras from where they were drawn to the
  live views over 300 ms (smoothstep) instead of snapping in one frame. Triggered by a jump of more
  than 0.15 eye separations in one frame within 600 ms of a `trackingState` edge (the state and the
  jump need not land on the same frame; an edge with no jump changes nothing), or, where the browser
  reports no state, by a one-frame jump of more than half an eye separation. The eye positions for that test are read off the projections,
  so rig changes, scene scale and canvas size do not trigger it.
- Exact, not approximate: every DisplayXR frustum is affine in the eye position, so offsetting the
  pose (in the view's own frame) and the projection (element-wise) by the same weight gives the
  frustum the runtime would report for the eased eye. The rig map and the layer rig see consistent
  views throughout.
- Left alone: ordinary head motion, a vendor-animated ramp, view-count changes (2D<->3D mode switch),
  buffer resizes, replayed frames, mono.
- `createInline3D({ viewerEase })` sets the session default; `viewerEase` on `SceneViewer`,
  `addSplat` and `addModel` overrides it. `false` (or `{ durationMs: 0 }`) restores the snap;
  `{ durationMs, easing }` tunes it. Core exports `ViewerEase`, `resolveViewerEaseOption`,
  `frameTrackingState`, `VIEWER_EASE_DEFAULT_MS` for pages that render their own `addScene`.
  `handle.viewer.viewerEase.last` reports the last frame's weight and trigger.

## 1.30.0 — 2026-10-05

Touches the **preview tier** only (`./call`, `./call/full`, the new `./camera` and `./splat/playcanvas`). RFC 0003
**phase C2**: the `./call` public surface is trimmed to what a page needs (one warning release
for the old names), options are regrouped, theming gets a real API, and the stereo camera
becomes its own subpath. The core entry points are untouched.

### `./splat/playcanvas` — new preview subpath: splats without Spark/three on the page

- **`addSplat` from `@displayxr/inline3d/splat/playcanvas`** is `./splat`'s `addSplat` with the
  engine fixed to `'playcanvas'`: same options, same synchronous handle. `./splat` imports `three`
  and `@sparkjsdev/spark` statically (Spark is its default engine and its Spark path is
  synchronous), so a page passing `engine: 'playcanvas'` there still downloaded both, measured at
  ~1.7 MB gzipped on displayxr.org. This entry imports neither. `playcanvas` is still loaded on
  demand, at the first `addSplat`. Passing any other `engine` throws at the call.
- Internal: the deferred PlayCanvas handle moved from `inline3d-splat.js` to
  `inline3d-splat-deferred.js`, shared by both entries. `./splat` behaves exactly as before.
- `test/splat-pc-entry.test.mjs` walks the entry's static import graph and fails on any bare
  package import, so the property can't silently regress.

### `./camera` — new preview subpath (RFC 0003 §4)

- **`openCamera(opts)`** → a `StereoCamera`: device selection (`prefer: 'auto' | 'stereo' | 'mono'
  | deviceId | MediaStream`, the `displayxrStereo` hint, the > 2.5:1 pair heuristic, the
  busy-device skip), `calibration` / `rectify` (moved here from `./call`), `format` / `stereo`
  (`{ rectified, baselineMm, horizontalFovDeg }`) / `stream` / `video`, `on('ended')` (revoked,
  unplugged, taken — never fired by `close()`), `close()`. Rejects only when no camera opens, with
  `code` `'camera-busy'` | `'permission-denied'` (new: a refused prompt / policy / insecure
  context) | `'no-camera'`.
- **`addCameraView(wall, canvas, cam, { mirror, autoConverge, depth, aspect })`** — the self view:
  woven on a 3D wall, flat elsewhere, mirrored **correctly** (each half mirrored AND the halves
  swapped — pinned by a synthetic-pair test: a subject in front stays in front; the naive per-half
  mirror is proven pseudoscopic). `autoConverge` runs the call's disparity tracker on the face.
- **`cam.capturePhoto({ type, quality, name })`** → `{ blob, width, height, layout, convergencePx,
  stereo, suggestedName: '<base>_2x1.jpg', xmp }`: the RAW pair, with the stereo record written
  INTO the JPEG as XMP (`dxr:` namespace — layout, columns×rows, convergence, baseline, FOV,
  rectified, eye size, software). **`cam.record({ mimeType, mono, audio })`** → `stop()` →
  `{ blob, mono?, suggestedName: '<base>_2x1.webm', monoSuggestedName?, convergencePx, tagged }`,
  the record as `DXR_*` Matroska tags; `mono: true` adds a left-eye copy (Decision 13). Readers:
  `readJpegStereoMeta`, `readWebmStereoMeta`, `readJpegXmp`, `parseStereoXmp`. Decision 9: the
  metadata lives in the file, no sidecar. `suggestedName`, `isStereoCamera`, `CAMERA_SDK`.
- The call is built on it: `CallOptions.camera` accepts a `StereoCamera` (left open when the
  call ends), `camera: 'auto'` opens one through `openCamera()`, and the call's self view IS an
  `addCameraView` — one implementation of capture, mirroring and convergence. A camera that ends
  under a call (`ended`) drops it to audio-only with "Retry camera".
- Also in the CDN bundle `dist/call.js` (~153 KB min now, was ~124). `camera.d.ts`,
  `docs/camera.md`, `samples/camera/`.

### `./call` — the public surface (RFC 0003 §2)

**Renamed / regrouped options** (the 1.29 spelling still works for this release with one
`console.warn` per key; removed in 1.31):

| 1.29 | 1.30 |
|---|---|
| `accent` | `theme.accent` |
| `tileAspect` | `theme.tileAspect` |
| `inviteBase`, `updateUrl` | `invite: { base, updateUrl }` |
| `browserUrl` | `landing: { browserUrl, allow2D }` |
| `maxLifted` | `liftOptions.max` |
| `calibration`, `rectify` | `openCamera({ calibration, rectify })` of `./camera`, passed as `camera` |
| `log` | `debug: true` + `diagnostics()` |
| `recoverSession`, `wallOptions` | removed — a call always recovers the document's session (`sharedInline3D()`) |
| `scrollIntoView` | removed — always on with `ui: true` |

**New options:** `theme` (`accent`, `ink`, `shell`, `danger`, `radius`, `font`, `tileAspect`,
`strings`) → CSS custom properties `--dxr-accent/-ink/-shell/-danger/-radius/-font` on the host
and the string table; `ui: 'tiles'` (badges + plates only); `layout: 'none'` (tiles carry
`data-dxr-peer`, `call.tile(id)` returns them, the grid box steps aside); `landing.allow2D`.
`<dxr-call>` attributes are unchanged (`accent`, `tile-aspect`, `invite-base`, `browser-url` map
to the new groups) plus `ui="tiles"`.

**Handle renames:** `cameraOff(on)` → `setCameraOff(on)` with **`cameraOff` now the boolean
getter**; `format` → `localFormat`; `join()` resolves `void`; **new** `tile(peerId)`,
`diagnostics()` (explicitly unstable: the wall, the transport, per-peer `hello` / `route` /
`convergencePx` / `autoConverge` / `lift` / `quality`, the lift pool). **Removed from the public
handle** (kept as non-enumerable getters that warn once, gone in 1.31): `wall`, `format`,
`sendHint`, `_debug`. `CallPeer` is trimmed to `id`, `format`, `display` (`'3D' | '2D→3D' |
'2D'`), `state`, `muted`, `cameraOff`, `speaking`; the rest is in `diagnostics()`.
`handle.state` no longer lists `'idle'`.

**Events:** `format` → **`display`** `{ id, display }` (the old event still fires for a listener
that subscribes to it, with a warning; gone in 1.31); `session` is internal (subscribing warns);
`left` carries `reason`. New types `CallErrorCode` (adds `'permission-denied'`), `CallWarningCode`,
`CallDisplay`, `CallTheme`, `CallStrings`, `LiftFunction`.

**Removed from the `./call` entry — 38 internal helpers**, each kept for this release as a
`@deprecated` wrapper that `console.warn`s once on first use (a primitive constant cannot warn)
and removed in 1.31; all stay importable by file path from `js/call/*.js` / `js/camera/*.js`:
`normalizeCallOptions`, `newRoomId`, `isValidRoomId`, `buildInviteLink`, `normalizeHello`,
`makeHello`, `routeFor`, `badgeFor`, `createLiveGate`, `convergenceShiftPx`, `lowPass`,
`clampShift`, `eyeCropRect`, `mirrorSwapOps`, `mirrorSwapPixels`, `maxBitrateKbps`,
`measureFocusDisparity`, `preferVideoCodecs`, `sortCodecCapabilities`, `VIDEO_CODEC_ORDER`,
`MeshTransport`, `clampMaxPeers`, `qrEncode`, `roomKey`, `SIGNAL_PROTOCOL`, `WIRE_VERSION`,
`CALL_SDK`, `PLATE_TEXT` (→ `theme.strings`), `CALL_ACCENTS` (→ `theme.accent` takes the names),
`normalizeMono3D`, `resolveLift`, `createLiftPool`, `createFrameWatch`, `liftConvergenceFor`,
`liftPriorityFor`, `setLiftPriority`, `defaultLiftSpecifier`, `LIFT_PRIORITY`. Types gone with
them: `CallHello`, `CallCalibration`, `CallRoute`, `Mono3DReason`, `CallMono3DInfo`,
`CallLiftHandle`, `CallLiftFunction` (→ `LiftFunction`), `LiftStreamPriority`, `CallLiftPool`.
**Stays public:** `mountCall`, `addCall`, `dxrSignaling`, `DXR_SIGNAL_DEFAULT`,
`parseInviteLink` (Decision 7), `DxrCallElement`, `defineCallElement`, `attrsToOpts`,
`CALL_EVENT_PREFIX` — 9 value exports (from 47).

Internal moves (no API): `js/call/capture.js` → `js/camera/capture.js`, `js/call/disparity.js` →
`js/camera/disparity.js`, the SBS geometry and convergence math → `js/camera/geometry.js` /
`js/camera/converge.js`, option normalisation → `js/call/options.js`; the old paths re-export.

### Gates (RFC 0003 §7, C2)

- **API snapshot:** `tools/api-surface.mjs` pins the public surface of `call.d.ts`,
  `call-full.d.ts` and `camera.d.ts` in `test/api-snapshot/*.api.txt`; `npm test` (and CI) fail
  when the surface changes without `node tools/api-surface.mjs --update` in the same change. The
  deprecated set is part of the record, so 1.31's removal is a visible diff.
- **Snippets:** `tools/check-snippets.mjs` compiles every fenced `js`/`ts`/`jsx` block of
  `docs/call.md` + `docs/camera.md` and every call/camera sample against the public `.d.ts` only
  (and fails on a deprecated import); run by `npm test` where `typescript` is installed and by
  CI's typecheck job.
- **Tests:** camera unit tests (the mirror-and-swap proof, XMP/WebM round-trips, error codes,
  view routes), the surface tests (deprecation wrappers, legacy options, handle renames, theme /
  strings / parts / `ui: 'tiles'` / `layout: 'none'`), and a headless Chrome e2e
  (`npm run test:e2e:camera`: the mirrored pair's pixels on a mock woven wall, a JPEG whose XMP
  parses, a WebM whose tags parse). Panel runs still required: the mirrored self view on glass,
  an SBS photo opened in `/player`.

### `./call` + the hosted service (RFC 0003 §5, phase C3)

Also in this release: the hosted signalling service productised, with the **reference server**
(`signaling/`). Additive for pages; `dxr-signal/1` gains optional fields and new error codes only.

- **Publishable keys.** `mountCall(el, { key: 'pk_…' })` / `<dxr-call key="pk_…">` now mean
  something: the hosted server validates the key against its origin list on connect, applies the
  keyed tier's limits (10× anonymous), and attributes every session to the key id (billing
  identity from day one; billing is off). Issued by hand: `tools/signal-keys.mjs`. No key = the
  anonymous tier, as before, with tighter limits.
- **Limits** (RFC §5b): joins per address per minute, concurrent rooms per address / per key, room
  lifetime (2 h / 8 h → `expired`), TURN mints per address per hour. A refused join is an `error`
  with `rate-limited` (+ `error.retryMs`) / `quota` / `bad-key` / `origin-not-allowed` / `blocked`
  — never a silent hang; reconnects honour `retryMs`.
- **TURN metering and the monthly cap** (RFC §5c, Decision 2): the service meters minted
  credentials (and, when configured, Cloudflare's real per-key relay bytes) against the free
  1000 GB + a $100 hard cap. At 70 % anonymous credentials shorten, at 90 % anonymous sessions
  get none (`warning` **`turn-shed`**), at 100 % nobody does (`error` **`turn-cap`**) — the call
  still joins and direct P2P keeps working. `welcome.turn` / `SignalingSession.turn` carry the
  decision (`SignalingTurnStatus`).
- **Domain move prepared, not cut over** (RFC §5g): the hosted server answers on every host of
  `DXR_SIGNAL_ALIASES` (`dxr-signal.displayxr.workers.dev`, `signal.displayxr.org`) and
  `dxrSignaling()` fails over between them on connect and reconnect. `DXR_SIGNAL_DEFAULT` is
  unchanged; the alias list is internal (`js/call/signaling.js`, importable by path — the
  `./call` entry keeps its 9 exports). `dxrSignaling(url, { aliases })` adds fallbacks for a
  self-hosted URL. Options and the recommendation: `docs/signaling-domain.md`.
- **Docs:** `docs/privacy-call.md` (what the server sees, retention, the E2E caveat),
  `signaling/README.md` (keys, limits, budget, self-host vars, a coturn recipe, staging),
  `docs/call.md` troubleshooting rows for the new codes.
- **Server:** `signaling/gate.mjs` + `limits.mjs` + `keys.mjs` + `turn-budget.mjs`, shared by
  the Worker (Durable Objects per subject + one budget, a KV namespace for keys, an hourly
  analytics cron, `/admin/*` behind `ADMIN_TOKEN`) and the Node dev server (same admission in
  memory). Staging twin `signaling/deploy/staging.toml`; the C3 gate
  `test/e2e/signal-staging.e2e.mjs`.

## 1.29.0 — 2026-09-30

Touches the **core** (additive: `sharedInline3D()`, `handle.rewoven()`) and the **preview tier**
(`./call` — RFC 0003 C1, the one-line path; `./player`, `./splat` `engine: 'playcanvas'`). One
**removal** in the preview tier: `peerjsCloud`. Otherwise additive; no change for a page that does
not call the new API.

### `./call` — the one-line path (RFC 0003 §1, phase C1)

- **`mountCall(el, opts?)`** — `addCall` with every argument optional: the wall is the document's
  shared manager (`sharedInline3D()`, below), signalling defaults to the hosted server, the camera
  to `'auto'`, the SDK chrome to on. `addCall(wall, container, opts)` stays as the explicit form.
  A call's session recovery now re-opens through the shared manager too, so it joins a wall the
  page re-created rather than opening a second session.
- **`<dxr-call>`** — the same thing as markup, registered by importing `./call` (or `./call/full`,
  or the CDN bundle): mounts on connect, `leave()`s on disconnect (a DOM move IS a teardown —
  woven-canvas rule 2), re-dispatches every call event as a bubbling, composed `CustomEvent`
  named `dxr-call:<event>` with the payload in `detail`, and exposes the handle as `el.call`
  (plus a `ready` promise). Attributes are the string-typed options: `room`, `signaling` (a
  URL), `key`, `camera`, `layout`, `accent`, `max-peers`, `no-ui`, `auto-join`, `mono3d="off"`,
  `no-audio`, `no-self-view`, `no-auto-converge`, `tile-aspect`, `invite-base`, `browser-url`,
  `debug`; anything else is `el.options = { … }`, set before connect (options win). Light DOM, no
  shadow root, **no globals** (RFC 0003 Decision 11). `auto-join` joins during the mount, so the
  element replays `joined` and one `peer` per participant already in the room once it can
  subscribe. Exported: `DxrCallElement`, `defineCallElement`, `attrsToOpts`, `CALL_EVENT_PREFIX`.
- **`@displayxr/inline3d/call/full`** — `./call` with `mono3D` defaulted to a **statically
  imported** `lift`, the one shape a bundler can follow; importing it also points `<dxr-call>` at
  that `mountCall`. `liftBundled` says whether this copy of the SDK carries the module. **Until
  `./lift` lands on `main`, `js/lift/index.js` is a placeholder** (`lift === null`): the entry
  builds and behaves like `./call`, and `liftBundled` is `false`.
- **CDN bundle `dist/call.js`** — one pre-bundled ESM file (core + call + element, ~124 KB min,
  no three/PlayCanvas), built by `npm run build:dist` (esbuild) and by `prepack` into every
  published tarball, so jsDelivr serves it as `https://cdn.jsdelivr.net/npm/@displayxr/inline3d@1/dist/call.js`.
  `<script type="module">` only; lift is a lazy sibling chunk (`dist/lift.js`) once the module
  is present. `dist/` is not committed.
- **`warning` event, code `'lift-not-bundled'`** — a 2D participant is on a 3D display, `mono3D`
  is `'auto'`, and the lift module could not be imported from this build (a bundler that could
  not follow the computed import, or a copy without `./lift`). Emitted once per call with one
  `console.warn` naming the fix (`mono3D: lift` or `./call/full`); the lobby reads "2D→3D
  unavailable in this build". Previously a silent flat tile and an info line. A display that
  honestly cannot lift is unchanged (`handle.mono3D.reason`).
- **`key`** — `dxrSignaling(url, { key })` / `CallOptions.key` / `<dxr-call key>`: a publishable
  key for the hosted service (RFC 0003 §5a), sent as a query parameter on connect. Accepted and
  forwarded now; the server ignores it until C3.
- **Removed: `peerjsCloud`** (RFC 0003 Decision 12 — no known external user, so no warning
  release). The demo adapter over the public PeerJS broker lives on as
  `samples/call/peerjs-cloud.js`; the sample's `?signal=peerjs` still works. `dxrSignaling()`
  (the hosted server) has been the default since 1.28.
- **Types:** `mountCall`, `CallOptions.wall` / `.key`, `CallEvents.warning`, `DxrCallElement`,
  `attrsToOpts`, `defineCallElement`, `DxrCallEventMap` (+ `HTMLElementTagNameMap` /
  `HTMLElementEventMap` augmentations), `call-full.d.ts`.
- **Tests:** element unit tests (attribute→option table, events, disconnect = leave); a
  headless Chrome ↔ Chrome end-to-end run of `<dxr-call>` (source and CDN bundle) over the
  hosted server (`npm run test:e2e`); Vite/webpack/esbuild smoke builds of `./call/full` and
  `./call` that also run the bundles (`npm run test:bundlers`). Neither is part of `npm test`.

### Core — additive

- **`sharedInline3D(opts?)`** — the document's shared manager: the live `createInline3D()`
  result if one exists, else a new one (concurrent callers share one creation; an unsupported
  browser is never cached). Woven-canvas rule 1 as an API: a module that needs a wall it did not
  create (`mountCall`, `<dxr-call>`) uses this and never opens a second session next to the
  page's own; a page that made its wall first gets that same wall back here. Semver-covered.

- **`./splat` `setVideo` crossfade, band and on-screen rect** (#105, RFC 0001 A5.1-A5.3,
  `engine: 'playcanvas'`). `transition: 'crossfade'` (`durationMs` 600, `easing`
  'easeInOutSine', the player's defaults) dissolves on the GPU from the video already on the plane:
  its quad is frozen and drawn blended over the incoming one, the buffer opaque throughout; from the
  splat and on `setVideo(null)` it stays a cut. `band: 2.39 | '2.39:1'` fits the picture into a
  centred letterbox slot (`cover` fills the band and crops each eye about its centre). The result
  gains `transition`, `band`, `rect` (the picture in CSS px, canvas-relative, clipped) and
  `onRectChange(cb)`. `attachPlayer` now crossfades and takes `band` (controls in the bars) through
  these instead of cutting / ignoring them. **Behaviour change for `attachPlayer(…, { skin: 'call' })`:**
  that skin defaults `band` to 2.39, which surface mode used to ignore; the video now plays in a
  2.39 letterbox. Pass `band: null` to keep the full tile.
- **`handle.rewoven()`** — `firstWoven`, measured from the call, for a canvas that is already woven
  but whose rect is about to change (fullscreen, a layout resize). Same `{ woven, confirmed,
  reason, ms }` shape, never rejects; a change of the canvas's CSS size or devicePixelRatio while
  pending restarts the hold (checked every frame, every window kind), and it settles anyway with
  the new reason `'hold-capped'` four holds after the call if the size never stops changing;
  before the first join it is `firstWoven`. Woven-canvas rule 11.
- **Player: `fullscreenCover`** (opt-in, default false). Entering or leaving fullscreen puts an
  opaque cover over the canvas (on top, hard cut, below the controls) until `rewoven()` settles.
  Off by default because a blind A/B on the Leia panel showed no raw side-by-side pair without it
  and ~1.2 s of no picture with it; the flash that did show is browser-wide (rule 11).
- **Docs:** woven-canvas rules 9–11 (black goes under the canvas — previously only in the
  authoring guide; no `backdrop-filter` over the weave; a resize is a fresh-canvas moment). The
  authoring guide's short list now matches, 1–11.
- **`attachPlayer(splat, src, opts)`** — surface mode (RFC 0001 Addendum A): the player's
  transport, playlist and events on an existing PlayCanvas splat handle's `setVideo`, with no
  canvas of its own. `detach()` gives the slot back (`setVideo(null)`: scene, pose, lens and rig
  as they were); `'detached'` `{ reason: 'superseded' | 'released' }` when something else takes or
  empties the slot. Cut transitions only for now; `fullscreen` defaults off. Panel-checked on one
  persistent canvas: attach, next/back, detach, scene state identical after.
- **`addPlayer` refactor:** one player core on a surface adapter. No behaviour change.
- **`./splat`:** read-only `handle.videoElement` (the `<video>` the plane shows, or null) and
  `handle.canvas`.
- **Types:** `attachPlayer`, `AttachPlayerOptions`, `AttachedPlayerHandle`, `PlayerDetachedEvent`,
  `'detached'` in `PlayerEvent`; `SplatHandle.videoElement` / `.canvas`.

## 1.28.0 — 2026-09-27

Touches the **preview tier** (a new subpath, `./call`; the SBS store clamp below) and two **core**
fixes: image/video backing buffers are capped at the source's resolution, and every SBS store is
clamped to the device's GL limits.

### Fixed — core + preview: SBS backing stores clamped to the device's GL limits

- A woven canvas wider than the device's WebGL limit was **silently** clamped by the browser, and
  the SDK still laid the eyes out from `canvas.width / 2`. On an Android 3D tablet (Adreno 740,
  DisplayXR Browser 154) `MAX_TEXTURE_SIZE` is 4096 (Chromium's
  `webgl_or_caps_max_texture_size_limit_4096` workaround, browser-pvt#187) where Windows and Linux
  report 16384. A full-screen SBS canvas at `renderScale` 1 asked for 5120×1348, got a 4096-wide
  drawing buffer, and put the eye boundary at 62.5% of it while the weave split it at 50%: a large
  double image on the panel, nothing logged.
- Every path that sizes an SBS store now clamps the request **before** setting `canvas.width/height`,
  so 2 × eye width and the height stay within min(`MAX_TEXTURE_SIZE`, `MAX_RENDERBUFFER_SIZE`,
  `MAX_VIEWPORT_DIMS`). Both axes shrink by one factor, so the eye keeps its aspect and the store
  stays 2:1 of the per-eye size. Mono (the 2D tier) is clamped with one eye across. Limits are
  queried once per GL context and cached. One shared helper (`js/inline3d-buffer-limit.js`) serves
  the core (`addImage` / `addVideo`, explicit `{width, height}` included), `./viewer`, `./splat` on
  both engines and `./model` on both engines.
- Belt and braces: if the drawing buffer still differs from `canvas.width/height` after a resize (a
  browser clamp the query did not predict), the viewers map the layer's viewports onto the real
  drawing buffer instead of `canvas.width / 2`, for live frames, replays and mono. An `addScene`
  canvas is the page's to size; the core warns once if the browser clamped it.
- One warning per handle when the clamp bites, naming the limit and the numbers, e.g.
  `[inline3d/splat] SBS buffer 5120×1348 exceeds MAX_TEXTURE_SIZE 4096 on this device; rendering at
  4096×1078 (renderScale 1 → 0.8)`.
- `handle.renderScale` (`./splat`, both engines; `./model`, both engines) now reports the scale **in
  force** (0.8 in the case above); the new `handle.renderScaleRequested` is the request as given.
  `setRenderScale` still accepts (0, 4]. `SceneViewer` gains `effectiveRenderScale`. Nothing changes
  on a device whose limit holds the store.

### Added — call: auto-convergence on the point between the remote person's eyes

- SBS tiles now converge by MEASUREMENT: the receiver finds the disparity of the point between the
  remote person's eyes in the decoded frames and shifts each eye by half of it, so that person sits at
  the display plane. No calibration, works for any SBS sender. Tracks a small template after the first
  lock (~1 ms per measurement at 5 Hz). `autoConverge: false` restores the pair as sent; the depth
  slider stays an offset on top; lifted (mono) tiles are untouched. `measureFocusDisparity` is
  exported for pages that want to reuse it.

### Fixed — core: image/video buffers capped at the source's per-eye resolution

- An image or video window's backing buffer was sized box x devicePixelRatio per eye regardless of
  the source, so a large tile over a small clip re-drew many times the clip's pixels every frame.
  Measured on an NP02J tablet (DisplayXR Browser 1.0.6), the player sample's 90vw tile got a
  4608x1296 buffer for a 640x360-per-eye clip: 25 fps, 47 of 97 video frames dropped. The buffer
  is now capped at the source's per-eye size (box aspect kept, only ever shrinks), which on the same
  page gives 1280x360, 58 fps, 0 dropped. The compositor scales the layer to the box either way, so
  the picture is the same. An explicit `{width, height}` is never capped; `cornerRadius` / `feather`
  keep their on-screen size; the buffer re-derives when a new title has a different size.

### Docs — MP4 (H.264/AAC) plays in DisplayXR Browser 1.0.6+

- The codec guidance no longer says the DisplayXR Browser cannot play H.264/AAC. From **1.0.6** it
  plays MP4 through the operating system's decoders (Windows GPU + Media Foundation, Android
  MediaCodec). VP9/AV1 + Opus in WebM stays the recommended first source: it also plays in 1.0.5 and
  earlier, stock Chromium, and on machines with no hardware H.264 decode (where `canPlayType` still
  answers "probably" for H.264). Updated in the authoring guide (media traps, hosting video), the
  PlayCanvas adapter's `setVideo`, and `pickSource`'s doc comment and fallback log text (text only,
  no behaviour change). WebRTC calls are unaffected: the browser still ships no H.264 for WebRTC,
  so `./call` keeps preferring VP9.

### Added — call: mono→3D through `lift()` (P2a of RFC 0002)

- **Mono participants are lifted to 3D** on a 3D display: a mono peer on a woven wall is handed to
  `lift()` (`@displayxr/inline3d/lift`) with `{ mode: 'live', wall }` — one lifted tile per peer,
  in its own slot, lifted at once and re-created once when the weave session goes live (#172). `mono3D: 'auto'` (default) loads
  the lift module lazily and falls back to flat, with one log line, when it is missing or there is
  neither a native 2D→3D provider nor WebGPU; `'off'` keeps mono peers flat; a function injects your
  own `lift`. `setMono3D(on)` switches at runtime; `liftOptions` passes `models` / `ort` /
  `quality` through; `maxLifted` (default 4) caps concurrent lifts.
- **One depth control**: the depth slider is lift's convergence on lifted tiles (0 = `'auto'`) and
  the crop shift on stereo tiles.
- **Priority**: the active speaker's lifted stream is `high`, the others `normal`, offscreen or
  camera-off tiles `paused`, through `setLiftPriority()` — the hook for the native provider's
  per-stream priority (a no-op on the web path).
- **Badges** `3D` / `2D→3D` / `2D`; the lobby says what a mono participant will look like
  (`liftCapabilities()` when available); `handle.mono3D` reports the state. On the web provider a
  sustained frame-rate drop emits a `quality` event with `lift: { degraded, frameMs, tiles }`.
- **Changed:** `badgeFor('lifted')` is now `'2D→3D'` (was `'3D'`); `routeFor()` takes
  `overBudget` / `failed` and reports `mono3d: 'budget' | 'failed'`.

### Added — call (`@displayxr/inline3d/call`, P1 of RFC 0002)

- **`addCall(wall, container, opts)`** — a 3D video call in any page. Full-mesh WebRTC, up to 4
  participants (`maxPeers`, enforced on the client and the server), behind an internal `Transport`
  seam so an SFU can replace the mesh later. VP9 > VP8 > AV1 (never H.264, which the DisplayXR
  Browser does not have); senders hold resolution (`contentHint: 'detail'`,
  `degradationPreference: 'maintain-resolution'`) with a `maxBitrate` that falls as the mesh grows.
  A dropped pair walks ICE restart → rebuild with backoff; a peer that leaves shows "Left the call"
  instead of a black tile.
- **Stereo from any side-by-side camera**: `camera: 'auto'` picks a device delivering > 2.5:1
  frames (a raw 1280x480 stereo camera works — nothing is upscaled) and skips a camera held by an
  eye tracker instead of failing. The pair is sent raw with `rectified: false`; `opts.rectify` is
  the seam for a calibrated step (P2).
- **The receiver decides** (RFC §3): an SBS peer is woven with a convergence shift
  (`f·B/(2Z)` from `hello` + `hint`, low-passed, clamped, plus the depth slider) on the DisplayXR
  Browser and shown as its left eye elsewhere; a mono peer is flat (the `mono3D` hook is where
  `lift()` lands in P2). Plain Chrome/Safari/Firefox participants are first-class. Built on
  `wall.addImage` over a module-owned canvas, so the core still owns every woven buffer; a failed
  layer is retried and an ended session re-opened without a reload.
- **Signalling is pluggable** (`SignalingAdapter`): `dxrSignaling(url)` speaks the new
  `dxr-signal/1` protocol, with a reference Cloudflare Worker + Durable Object (template, not
  deployed; mints short-lived TURN credentials server-side) and a zero-dependency Node dev server
  in `signaling/`. `peerjsCloud()` is a demo-only zero-setup path. Rooms are 128-bit random ids
  carried in the invite link's `#room=` fragment, which never reaches a server.
- **SDK chrome** (`ui: true`; `ui: false` for headless): lobby with a 3D self-preview, invite link
  + QR code (a small built-in encoder, no dependency), bottom bar (mute, camera, depth, invite,
  leave), per-tile `3D`/`2D` badge, a "View in 3D with DisplayXR Browser" banner on other browsers,
  `grid` or `speaker` layout (active speaker from inbound audio levels). The mirrored stereo self
  view mirrors each half AND swaps them; the sent stream is never mirrored.
- **Hardened after the first panel run**: woven tiles (self view included) register only once the
  session delivers stereo frames, working around a browser bug where a tile registered before the
  weave session is live is fed the whole side-by-side frame per eye (displayxr-browser-pvt#172). A
  participant with no connection after ~10 s shows "Can't reach this participant — the network
  needs a relay (TURN)" and emits `error` `unreachable` while retries continue. A camera held by
  another app (e.g. eye tracking) gives `error` `camera-busy` and an audio-only join with
  `retryCamera()`, and no 0x0 video track is ever sent. `peerjsCloud()` no longer counts stale
  slots toward a full room and frees its slot on `pagehide`.
- Sample: [`samples/call/`](samples/call/). Types: `call.d.ts`.

## 1.27.0 — 2026-09-26

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only) and adds one optional field
to the core `XRDisplayInfo` type. A page on a browser that does not report the new field sees no
change.

- **`setLayerRig`'s default `viewerDistance` now comes from the browser.** Where
  `XRDisplayInfo.nominalViewerPosition` is reported (DisplayXR Browser patch 0221, Windows and
  Android), the layer rig's n is its **z** — the runtime's nominal viewer distance for the panel,
  the value its camera rig is calibrated to — instead of the fixed 0.6 m. The tile asks the frame's
  `XRDisplayLayer.getDisplayInfo()` once, asynchronously; frames drawn before it answers use 0.6 m.
  A page's `viewerDistance` still wins, and clearing it (`null`) falls back to the browser's value,
  then 0.6 m. **Pixels move** on a panel whose nominal distance is not 0.6 m: display-rig objects'
  pop-out scales by 0.6/n (that was the bug); the contact plane and the 2D picture do not move.
- **`layerRigState().viewerDistanceSource`** — `'page'` | `'browser'` | `'default'` — says where
  `viewerDistance` came from, and the WARN line prints it: `viewerDistance=0.45m(browser)`.
- **Types:** `XRDisplayInfo.nominalViewerPosition?: DOMPointReadOnly` (metres, display space, +z
  out of the glass; absent when unreported), `SplatLayerRigState.viewerDistanceSource`.

## 1.26.0 — 2026-09-25

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). Additive; nothing changes
for a page that does not call it.

- **`handle.setViewOffset({x, y})`** moves the 2D tier's mono EYE in its own plane, off-axis with
  the focus plane pinned — a head-parallax analogue for a flat screen with no tracked eyes (a
  phone's tilt). Normalised and clamped to the unit disc; |offset| = 1 swings the line of sight to
  the focus by `orbitMaxDeg` (15°), the drag orbit's cone. It moves the eye, not the scene, so it
  composes with the orbit instead of fighting its relax. A snap (ease it in the page); `null`
  resets. Mono only: a no-op for the pixels in woven 3D, where the head tracker owns the eyes, and
  ignored on `controls: 'page'`. **`handle.viewOffset`** reads it back. `pick()` and the effects'
  eye frame follow the offset camera.

## 1.25.1 — 2026-09-25

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). Additive; nothing changes
for a page that does not call it.

- **`handle.setRenderScale(s)`** changes the per-eye buffer scale (the `renderScale` option) live,
  in (0, 4], and resizes the backing store on the next animation frame; **`handle.renderScale`**
  reads it back. For an app whose screens differ: full resolution where the splat is hidden and
  only stage quads draw, a lower scale where a large splat is on screen. Replaces poking the
  viewer's internal field.

## 1.25.0 — 2026-09-25

Touches the **preview tier** (a new subpath, `./player`) and the **core** (`.`, frozen tier): new
tracking-state API and an opt-in `untrackedFallback`. No pixel change for a page that does not opt
in, and none on a browser without the tracking-state surface.

### Fixed — `./splat` (`engine: 'playcanvas'`), `setLayerRig`

Reported on the panel: layers set to the display rig still looked flat, with no way to tell why. 1.23
could fail silently; now it cannot:

- **Works on both view paths.** The N-camera fallback (one camera per view) used to leave the layer
  on the photo rig with a single warning at the call. It now gets one display camera per view, the
  shear carried in its projection, and measures identical to the RenderView path.
- **`layerRigState()` says what happened**: `path` ('renderviews' | 'ncamera' | 'mono'), `engaged`
  (the display-rig views were applied on the last frame), `reason` when not (e.g. a layer drawn by
  another camera, a layer not in the composition), `viewerDistance`, `gain`, `planeM`,
  `photoConvergenceM`, `planeOffset`, `located`. The same line is WARNed on the first 3D frame and on
  every change.
- A display layer that no camera draws is now drawn by the display camera. A layer another camera
  draws is named, not taken.
- **`planeOffset` / `planeDistance`** choose which stage plane lands on the glass (a stage whose
  "z = 0" is not the photo's convergence plane read as recessed). The change is exact, and the 2D
  picture does not move. **`handle.setLayerRigOptions(opts)`** changes these options live, and
  options now merge across calls (`null` clears a key).

### Added — core

- **Tracking state: `wall.trackingState` and `on('trackingstatechange', (state, ev) => …)`**, on
  every tile handle too (`'tracking' | 'searching' | 'unknown'`), mirroring the browser's
  `session.trackingState` (DisplayXR Browser patch 0195; browser-pvt#161). Read off the session at
  construction and on every frame, emitted on change only, released to `'unknown'` when the
  session ends. The unsupported shape carries `trackingState: 'unknown'`. A browser without the
  surface (1.0.5 and earlier) reports `'unknown'`, silently. Pages use it for "step back into
  view" hints. (API and tests from #35.)
- **`createInline3D({ untrackedFallback: 'none' | 'mono' })`**, default `'none'`. `'mono'` eases
  every image/video window to its left eye in both halves of its SBS buffer on `'searching'`, and
  back on `'tracking'`, over the mode switch's duration; `'unknown'` leaves it where it is. No
  buffer reallocation and no layer close, so there is no squeezed-pair flash. Scene windows are
  never touched. It is for **MANUAL** eye-tracking displays, where the app handles tracking loss;
  on **MANAGED** displays (the default, and Leia's) the vendor already goes 2D before it reports
  `'searching'`, so leave it off. Docs: authoring guide § Knowing when nobody is tracked. RFC
  0001 and the player header say where `untrackedFallback` lives again.

### Added — player

- **`addPlayer(wall, canvas, src, opts)` — a media player module (preview tier).** Built on
  `addVideo`: creates and owns a hidden `<video>`, and for `format:'sbs'` (default) hands it
  straight to `wall.addVideo()`, so the stereo paint, the SBS buffer contract and the
  display-mode fallback are inherited rather than re-implemented. Adds real transport
  (`play/pause/seek/currentTime/duration/volume/muted/setSource/remove`), an `on/off` event pair
  (`play|pause|ended|timeupdate|ready|error`), an SDK-drawn partial-region transport bar
  (`data-inline3d-overlay`, auto-hiding, keyboard-accessible), and a keyboard map
  (Space/K/←/→/J/L/M) scoped to the canvas/transport. `format:'mono'` paints genuinely flat
  content full-frame on a small paint loop of its own — see `js/inline3d-player.js`'s module doc
  comment for why this is a different code path from the unsupported-`wall` fallback, and why
  neither one is the RFC's `untrackedFallback`/`trackingState` mechanism, which does not exist in
  this codebase. v1 is narrower than `docs/rfcs/0001-media-player.md`: no `'tb'`/`'auto'` format
  detection, no `opts.group` one-active-player policy, no `opts.fit`/letterboxing. Sample:
  `samples/player/`.
- **`setSource()` transitions in `./splat`'s vocabulary.** `transition: 'cut' | 'crossfade'`,
  `durationMs` (600), `easing` (the same named curves, `'easeInOutSine'`), `outgoing: 'frozen'`,
  and `fadeMs` as the legacy alias. Per-call options override the player's own field by field.
  The crossfade dissolves from the outgoing title's last frame through an opt-in mixer canvas (a
  player built without one keeps the plain `addVideo` path). `./splat`'s other transitions,
  unknown easings and `outgoing: 'live'` throw by name.
- **Transport: title line, ±10 s skip, fullscreen.** `title` (a now-playing line in a bounded top
  band, its own overlay, fading with the bar; `setSource(src, { title })` changes it),
  `skipButtons` (default on, plain rewind / fast-forward glyphs, hidden under 420 px) and `fullscreen` (default on, plus `F`): the
  canvas's container goes fullscreen so the transport comes along, and the canvas is sized to fit
  at its own aspect — never `object-fit`, which would letterbox inside the woven rect. The sample
  gains chapter chips (real `setSource()` crossfades) and an honest caption for the mono tile.
- **`skin: 'dock'`** — a floating rounded dock, lit round buttons, an accent orb for play, a glowing
  scrub fill and knob, a title pill. `'classic'` stays the default. Every glow is inside its
  overlay's own box: a shadow outside the excluded rect would be woven with the canvas. The sample
  uses `'dock'` (`?skin=classic` for the band) and stacks its tiles at 90% of the window.
- **Developer customisation: `size: 's' | 'm' | 'l'` and `handle.setAppearance({ accent, size, skin })`**
  (live re-skin). Size is CSS `zoom` on each overlay's content, so icons, fonts and hit targets
  scale together and the centre badge stays centred (measured at all three). Round controls draw
  their own feathered edge (a 1.6 px mask) instead of relying on the border-radius clip, which can
  stair-step where an overlay is re-composited on its own. The sample gains a developer bar
  (accent picker, S/M/L, skin) showing the exact `setAppearance` call.
- **Docs: the overlay no-glow rule and three media traps** (codec: VP9/AV1 + Opus WebM only, no
  H.264/AAC; non-square-pixel sources play squashed, rewrap with square pixels; black picture with
  working sound = an opaque page background over the woven canvas), and a note that `addPlayer`
  shares `./splat` `setVideo`'s option names (`format`, later `fit`).
- **`group`: one decoding player at a time.** Players sharing a group take turns: a `play` pauses
  every other member, so a shelf of muted, looping previews decodes one video at a time. Leaving
  on `remove()`.
- **Controls inside the black bars, and skins `'bars'` / `'call'`** (the Show Spatial team's
  layouts). With a `band`, when the bottom bar is at least 44 CSS px (times `size`), every skin
  puts its controls in it and the title in the top bar; the centre button and key pip stand down,
  so nothing sits over the picture; a thinner bar falls back to the overlay. Re-measured on
  resize. `'bars'`: back / play / elapsed / scrub / remaining in one row (a solid bottom strip
  without a band). `'call'`: name + timer bar on top, controls at the bottom, band 2.39 by default.
- **Playlist API** (RFC 0001 Addendum A4, for the Show Spatial team's voice commands): `titles`
  (`[{ id, src, title?, poster? }]`, bare sources accepted), `loopList`, `autoAdvance`; on the
  handle `titles`, `current`, `setTitles()`, `play(id)`, `toggle()`, `next()`, `back()` (restart
  past 3 s, else the previous title), and a `'titlechange'` event. Switches go through
  `setSource`, so transitions, the title line and posters follow. `normalizeTitles`,
  `nextIndex` and `backTarget` are pure and tested.
- **For the Show Spatial team** (quick wins from their list): `format: 'tb'` (top/bottom, repacked
  into the woven pair; `setVideo`'s vocabulary); `band` — a letterbox slot of a target aspect
  (`2.39`, `'2.39:1'`) the picture is fitted into; `posterFormat: 'sbs' | 'tb'` — stereo poster
  stills painted eye by eye; `on('ended')` also fires once if the clip had already ended when the
  listener was attached; `src` / `setSource` take candidates best first and `pickSource()` plays
  the first the browser supports by full `canPlayType` string. Docs: woven-canvas rule 9 (nothing
  with a background above the woven canvas) and a Hosting video section (codec, range requests,
  cache headers, CORS, square pixels).
- **`fit: 'contain' | 'cover'`** — `./splat` `setVideo`'s names and meaning: contain letterboxes each
  eye (transparent bars), cover fills the tile and crops. Unset keeps the stretch-to-tile pixels.
  On the woven path a small per-eye fit canvas sits after the crossfade mixer (one extra draw per
  frame, only when set); the flat paths fit directly. `fitRect()` is exported and tested.
- **Named accents** — `accent: 'azure' | 'violet' | 'magenta' | 'sunset' | 'amber' | 'lime' | 'mint' |
  'ice'` (or any CSS colour), exported as `PLAYER_ACCENTS`. Each is light enough for the dock's dark
  play glyph. The sample shows them as swatches.

## 1.24.0 — 2026-09-25

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). No API change. Pixels change
during a live transition between two camera-rig photos (they were wrong), and for the frames in
which a newly declared rig has not yet reached the runtime's views.

- **No camera jump at the start of a live transition.** Crossfade, wavefront and the particle
  transitions keep the outgoing photo alive next to the incoming one. Between two photos with
  camera rigs (SOG camera blocks: each its own convergence and vertical FOV), the outgoing photo
  was drawn from eyes scaled by the two rigs' window ratio from the swap on, a jump in its
  disparity and head parallax. For the frame(s) before the declaration reached the views, both
  photos were drawn through the wrong rig. Each photo is now drawn through its own rig for the whole
  window. The SDK reads off the views which declared rig they were located for, and remaps them
  exactly (window onto window, eye onto eye; the runtime's projection verbatim, no Kooima) where
  they are not the photo's own. `reassemble` was never affected. Headless: 102–208 px of
  reference-point error → < 0.005 px, and the live outgoing image equals the frame before the swap
  (MAE 0.000). Docs: `docs/playcanvas-adapter.md` § Each photo through its own rig.
- **Kill switch `?dxrdiag=oldrig`** (the 1.23 behaviour). The diag's per-frame record gains
  `rigAt` / `rigIn` / `rigOut`: the rig the views were located for, the rig the current photo was
  drawn through (`+` = remapped), and how the live outgoing photo was drawn.
- `tools/rig-swap-capture`: the headless harness behind the numbers.

## 1.23.0 — 2026-09-25

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). New API; no pixel change for a
page that does not call it.

- **`handle.setLayerRig(layer, 'display' | 'camera', { viewerDistance?, gain? })`** (and
  `addSplat(…, { displayRigLayers: [...] })`): draw chosen engine layers through the display rig —
  round objects with physical pop-out — while the splat and the declared view rig stay on the
  photo's camera rig. The display-rig views are the runtime's own views times an exact shear that
  fixes the convergence plane (a contact point never moves); the runtime's projection matrices are
  used verbatim — no Kooima (docs/proposals/layer-display-rig.md). Mono / 2D is byte-identical to
  today. Kill switch `?dxrdiag=nolayerrig`. `handle.layerRigState()` reports what it did.
- **`handle.makeSbsMaterial(texture, { format })`**: per-eye side-by-side (or top/bottom) sampling
  on any quad — the left half to left views, the right half to right views, the left half in mono.
  The eye split is a scene-wide uniform, `dxr_eye_split`, set every draw.

## 1.22.0 — 2026-09-25

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). No API change; no pixel change.

- **A burst of `pick()` calls no longer blocks the main thread.** Each pick scanned every centre of
  the photo (~7.5 ms for 1.18M on an M1, more on a panel PC); a page that picks 24 then 81 times
  right after `setSource` resolves (a photo slideshow app planning its companion's path) stalled
  the main thread for ~1.3 s at every swap's end, so the woven image stopped following the head.
  A second pick from the same eye position now builds a pick index (about two scans), and every
  further pick from there reads a few cells: 105 picks went from ~820 ms to ~70 ms on an M1. The
  answer is unchanged (the full scan's, exactly; the full scan still runs when the pick's cone is
  empty). `?dxrdiag=oldpick` restores the full scan.
- **`?dxrdiag` names what is on the main thread.** Per transition phase: every GL call that can
  block (compile, link, status queries, readbacks, syncs; count and ms), `pick()` calls and their
  per-task bursts, how long the settle's task kept running after the SDK resolved `setSource` (the
  page's continuation), and long animation frames with their top scripts (file + function). The
  verdict names them. The settle teardown is a User Timing measure, `inline3d:settle:teardown`.
- **Measured: the SDK's settle does no GL work that can block.** Zero compile, link, status query,
  readback or sync from the `setSource` call to 1.5 s after the settle, for `reassemble`,
  `crossfade` and `wavefront` (docs/playcanvas-adapter.md § Diagnosing transition stalls).

## 1.21.1 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). No API change; nothing changes at rest.

- **A gated `reveal` no longer shows its start state frozen.** The splat is hidden until the reveal's clock
  starts, so its first visible frame is the first frame of motion; previously the start state (e.g.
  `assemble`'s scatter) sat still for up to the rest of the `firstWoven` hold, then jumped. On a cached
  asset the tile is empty for the rest of the hold instead.

## 1.21.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). Minor: a new `setSource`
option. No pixel change for any existing transition, and the default (`cut`) is unchanged.

### Added

- **Sequence transitions: one splat at a time** (#36). `setSource(next, { transition: 'reassemble' })`
  disperses the current photo (`assemble` played backwards), releases it, loads the next one and
  assembles it: 3000 ms, 45 % out, a 10 % empty beat, 45 % in. The general form
  `transition: { type: 'sequence', out, in, durationMs?, beat?, easing? }` runs any two of
  `assemble`, `dissolve-in`, `converge`, `shimmer`, `sweep`, `fade` (each draws nothing at its start,
  which is what makes the swap invisible; `inflate` and `dissolve` are refused).
  - No second camera, live-outgoing layer, overlay target or frozen capture: the eye camera renders
    every frame with one asset in the scene, so the transition machinery cannot hold an image still
    under a moving head. The fallback if a panel still pauses on the other transitions.
  - One splat resident: the next file is only FETCHED during the out phase, and reaches the engine
    after the old asset is destroyed and unloaded. `prepareSource(src, { transition: 'reassemble' })`
    therefore only fetches and compiles (`numSplats` is `null`); `resident: true` opts back into the
    full prepare. Measured peak: 1 asset, 1,179,648 gaussians, 58.8 MB of GPU textures, the still
    photo's (a live `crossfade`: 2 assets, 131.6 MB).
  - Latest wins: a newer sequence takes over from the amount on screen; any other call ends it as it
    ends any transition. An HTTP error on the next file brings the current photo back and rejects.
  - Both bodies are pre-warmed (by `prepareSource`, or before the out clock starts); `?dxrdiag`
    records the sequence with its steps. See `docs/splat-effects.md` § Sequence transitions.

## 1.20.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). No pixel change at rest; the
first frames of a live `crossfade` / `wavefront` / particle transition change (see Fixed).

### Added

- **Transition diagnostics: `diag` / `?dxrdiag`** (#36). Off by default. Records every woven
  frame (interval, whether its eye poses are bit-identical to the previous frame's, what the
  transition overlay shows), every `setViewRig` push with its values, long tasks and the
  `setSource` phases. Shows a small overlay excluded from the weave, logs one
  `[dxr-diag] transition #N <verdict>` line per transition, and exposes `window.__dxrDiag`
  (`copy(__dxrDiag.dump())`). Kill switches for A/B: `norig`, `frozen`, `nowarm`, `cold`,
  `nooverlay`. See `docs/playcanvas-adapter.md` § Diagnosing transition stalls.

### Fixed

- **The live outgoing photo no longer starts as a still** (#36). A live transition put the old
  photo on a FRESH gsplat manager at the swap, and until that manager's first sort came back the
  overlay showed the frozen capture at full weight: the whole picture stood still for 2–7 frames
  right as the transition started. The live camera now pre-sorts the current photo BEFORE the swap
  (it stays on screen, untouched, meanwhile), so the overlay samples the live image from the swap
  frame on: 0 frozen frames. The transition starts later by about the length of that sort instead
  (bounded at 1.5 s, then the old bridge). `?dxrdiag=cold` restores the 1.19.2 path.

## 1.19.3 — 2026-09-24

Touches the **preview tier** (`./splat`, `./model`). No API change and no pixel change on a core that
has view rigs.

### Fixed

- **A view rig the wall cannot take is no longer dropped silently** (#36).
  - Every scene backend (`./splat` Spark and PlayCanvas, `./model` PlayCanvas) declared its rig
    with `handle?.setViewRig?.(rig)`. On a handle from a core that predates view rigs, that call
    does nothing.
  - A page that vendors an older `inline3d.js` and hands that wall to `./splat` therefore had its
    CAMERA rig thrown away. The wall wove the metric photo scene on the `addScene` display-rig
    shorthand (`virtualDisplayHeight` 0.24): way off in convergence and scale in 3D, correct in 2D.
    That is how the gallery's Spatial View wall regressed; the rig this SDK declared was the same
    from 1.8.0 to 1.19.2.
  - Now it logs one `console.warn` per page ("the view rig was dropped: your inline3d core
    predates view rigs …") carrying the dropped rig.
  - The Spark path used `handle?.setViewRig(…)` without the second `?.`, so it would have THROWN
    there. It now takes the same warning path.
  - Regression tests pin the declared rig for a camera-rig asset with `zoom {1, 2, relax}` and the
    `assemble` reveal, at rest and after the reveal, on the fake engine.

## 1.19.2 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). No API change and no pixel
change: every frame of a `crossfade` or `wavefront` is the one 1.19.1 draws, and the end is still a
plain `cut` (MAE 0.000).

### Changed

- **The live `wavefront` costs about one photo's draw, not two** (#36).
  - Its depth ridge was an entity-scope work-buffer modifier: a full rewrite of the new photo's
    1.18M-gaussian work buffer and a CPU re-sort, every frame (0.9–1.0 of each per frame, measured).
    It now runs at render time on the eye camera's gsplat manager, as the particle transitions do:
    0 rewrites and 0 sorts in the window.
  - Each photo is drawn only on its side of the front: the new one left of where its commit
    starts, the old one right of where it ends, so the two overlap only in the band. A gaussian
    whose on-screen footprint (bounded the way the engine sizes its quad) lies wholly on the far
    side in every eye gets alpha 0, which the engine culls in the vertex stage. Frames with the
    cull on and off are bit-identical (both eyes, colour and alpha, 5 points of the window).
  - An engine whose managers are not reachable keeps the entity-scope ridge (`_transitionPath`
    says which ran).
- **No shader links inside a `crossfade` or `wavefront` window.** The overlay's two quads compiled
  on the window's first frames (30–180 ms on the M1). `prepareSource()` now warms them whatever
  transition follows, `prepareSource(src, { transition: 'wavefront' })` also builds the render-time
  ridge and cull, and an unprepared `setSource` warms them while its asset loads.

Measured pacing and GPU cost: [`docs/splat-effects.md` § Wavefront: one draw's worth](docs/splat-effects.md#wavefront-one-draws-worth).
The live `crossfade` still draws both photos in full: at mid-fade every pixel needs both images.

## 1.19.1 — 2026-09-24

Touches packaging only (`./splat` and `./model`, `engine: 'playcanvas'`). No pixels move: the
code is moved, not changed.

### Fixed

- **A bundled app that uses only `./splat` builds again without `meshoptimizer` installed**
  (#36). This was a regression in 1.16.0.
  - `setRig('display')` lazily imported `inline3d-model-playcanvas.js` for its look helpers. That
    module also contains `import('meshoptimizer/decoder')` for `./model`'s optional meshopt
    decoder.
  - Bundlers (webpack, Turbopack, Vite/rollup, esbuild) follow every `import()` in the graph, so
    the build failed with *Can't resolve 'meshoptimizer/decoder'*.
  - The two generated environments, their yaw constants and `prepareTransmission` now live in a
    new internal module, `js/inline3d-pc-look.js`. The splat adapter imports that module, which
    reaches nothing optional. `inline3d-model-playcanvas.js` re-exports every name it exported
    before.
  - `./model` still needs `meshoptimizer` only for EXT_meshopt_compression assets, as before.
  - A unit test walks the import graph from each package entry. It fails if `./splat` reaches
    meshoptimizer, and also if `./model` stops reaching it.
  - Gate, on a real GPU: `setRig('display')` vs `addModel` is still **MAE 0.0000** (max 0), mono
    and stereo, with `antialias: true`. The renders are pixel-identical to the 1.16 gate's.

## 1.19.0 — 2026-09-24

Touches the **preview tier** (`./splat` and `./model`, `engine: 'playcanvas'` only). The defaults
keep the wheel's pixels. One default does change: a two-finger touch now pinch-zooms (within the
old 0.2–6 range, with no relax) where it used to act as an erratic one-finger drag.

### Added

- **`zoom: { min, max, relax, ease }`** (#36), bounded zoom that relaxes back to rest.
  - Wheel, pinch and `setPose` clamp to `[min, max]`. Defaults are 0.2 and 6, as before.
  - `relax: true` eases back to rest (1×, or the last `setPose` zoom) once the wheel has been idle
    150 ms or the pinch ends. It uses the orbit's τ 0.6 s, with a landing floor so 2× is exactly
    home in about 2.9 s, and it never fights a live gesture.
  - The zoom scales about the focus, so the focus keeps its place and its disparity in both eyes.
  - The gallery's Spatial View passes `{ min: 1, max: 2, relax: true }`: you can't zoom out past
    the frame's edges, and a peek comes back on its own.
- **Two-finger pinch zoom** on the PlayCanvas viewer, with Pointer Events and the same bounds.
- Gates, on a real GPU (1280×720):
  - Zooming out is refused: MAE 0 against the rest render.
  - Wheel and pinch reach the 2× cap and return to **MAE 0** against rest 3 s after release.
  - In fake stereo, the focus's disparity is unchanged at 1×, 1.5× and 2×.

## 1.18.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). Additive: a page that never
calls `setVideo` renders the same pixels.

### Added

- **`handle.setVideo(src, options?)`** (#36): a stereo video on the persistent PlayCanvas splat
  handle, with no second canvas, layer or session. This is for pages that keep one woven canvas for
  the whole app, where a fresh `addVideo` canvas after a navigation is the side-by-side flash.
  - `src` is a URL (an SDK-owned `<video>`, autoplaying) or your `HTMLVideoElement`. Options:
    `format: 'sbs' | 'tb' | 'mono'`, `fit: 'contain' | 'cover'`, `rig: 'display'`,
    `virtualDisplayHeight`, `loop`, `muted`, `autoplay`.
  - It resolves on the video's first frame to `{ video, format, fit, remove(), stats() }`. The page
    drives transport through `video`.
  - The splat is hidden and a screen-locked plane on the display rig shows the video. Each eye
    samples only its own half. Flat (mono), it shows the left half at full resolution.
  - Upload is gated on `requestVideoFrameCallback`. The colour is `addVideo`'s own.
  - `setVideo(null)` restores the splat, the pose, the lens and the declared view rig exactly.
  - It throws during an in-flight `setSource`. While a video is on, `setSource` rejects and
    `setRig` throws. `controls:'page'` throws.
  - Gates, on a real GPU: each eye shows 0 px of the other half, exit renders **MAE 0.0000**
    against the pre-video frame with the same declared rig, and colour matches `addVideo`'s paint
    at MAE 0.003. At 3840×1080 the upload runs 29.9/s with `texImage2D` at p50 0.1 ms, and 0 video
    frames drop on a 120 Hz panel.
  - See [`docs/playcanvas-adapter.md` § setVideo](docs/playcanvas-adapter.md#setvideo--a-stereo-video-on-the-persistent-handle-36).

## 1.17.0 — 2026-09-24

Touches the **preview tier** (`./model` and `./splat`, `engine: 'playcanvas'` only). The default look
does not move except on glTFs that use `KHR_materials_transmission`.

### Changed

- **`environment: 'room'` is now three's room on the PlayCanvas backend** (#36). `addModel(…, {
  environment: 'room' })` and `setRig('display', { environment: 'room' })` light with three.js's
  procedural RoomEnvironment, regenerated in memory (ray cast, no asset, ~16 ms once per page), and
  default to tone mapping `'none'`, three's. Through 1.16 `'room'` was an alias of `'neutral'` on
  this engine, so a page that passed it to keep its three look got the Sample-Viewer studio with PBR
  Neutral. **The default is now spelled `'neutral'` and renders exactly as before** (Khronos gate
  re-run: 16.7 / 6.4 / 2.7 / 9.4, unchanged). On a four-item product catalogue, object MAE against three r180
  `room` goes from 20.5 / 54.4 / 29.5 / 23.3 (the default) to **10.2 / 11.0 / 7.1 / 6.3** (storm
  lantern / handbag / boot / compass). Tone mapping and the environment explain the gap, and what is
  left is where three departs from the Sample Viewer (PlayCanvas `room` is closer to the Sample
  Viewer lit by the same room than three is: handbag 4.8 vs 13.4). `setRig('display')` with
  `'room'` renders pixel-identical to `addModel` with it. See
  [`docs/playcanvas-model-backend.md` § Environments](docs/playcanvas-model-backend.md#environments--neutral-default-and-room-three).
- `setRig('display')`'s `toneMapping` now defaults to the environment's (`'none'` for `'room'`,
  `'neutral'` otherwise). A second `setRig('display')` with another environment swaps the IBL it
  installed.

### Fixed

- **`KHR_materials_transmission` / `_volume` on PlayCanvas** (#36), for `addModel` and for meshes
  under root on `setRig('display')`:
  - The scene-colour grab pass the material samples is now requested. Without it the storm lantern's
    burner rendered as a magenta blob inside the globe.
  - Transmissive draws sort ahead of blended ones, the pass order of the Sample Viewer and three.
    The lantern's opaque-alpha globe no longer shows the burner through it.
  - The grab UV is taken per view. The engine mapped each view's NDC over the whole target, so in
    stereo each eye sampled across both. Mono renders are identical.
  - Lantern object MAE vs the Sample Viewer (default look): 14.4 → 12.4.
  - See [§ Transmission](docs/playcanvas-model-backend.md#transmission-khr_materials_transmission--_volume).

## 1.16.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). Additive. A page that never
calls `setRig` renders the same pixels, except for the `setSource` fix below.

### Added

- **`handle.setRig(type, options?)`** (#36): a live, reversible rig switch on the PlayCanvas splat
  handle. It applies on the next frame with no remount, reload or new session, and returns a
  `Promise<handle>`.
  - `setRig('display', { virtualDisplayHeight, fit, margin, frame, … })` frames the enabled meshes
    under `handle.engine.root`, plus the splat when it is shown. The defaults are addModel's (0.24,
    `contain`, 0.8, depthLimit 4, idleSpin 8), and it declares a display rig.
  - While the splat is hidden, the page's meshes get addModel's tone mapping (`'neutral'`) and, if
    the scene has no `envAtlas` of its own, addModel's neutral-studio IBL. Both are removed when the
    rig switches away.
  - `setRig('camera')` goes back to the asset's capture rig, re-resolved from the waterfall's own
    inputs. `setRig('auto')` is the load-time result.
  - The pose resets to the new rig's rest. `handle.rig.typeSource` reads `'setRig'`. The choice
    sticks across `setSource` until `'auto'`, and `controls:'page'` throws.
  - Gates, on a real GPU: a hidden splat plus `setRig('display')` plus DamagedHelmet or Fox renders
    **MAE 0.0000** against `addModel(url, { engine: 'playcanvas' })`, in mono and fake stereo, with
    `antialias: true`. With the tile's default MSAA off the residual is 0.11–0.44, silhouette edges
    only. The round trip `setRig('display')` → `setRig('camera')` returns to the exact pre-switch
    render (**MAE 0.0000**) and the same camera-rig declaration.
  - See [`docs/playcanvas-adapter.md` § setRig](docs/playcanvas-adapter.md#setrig--switching-between-the-display-rig-and-the-camera-rig-36).
- **`addSplat(…, { engine: 'playcanvas', antialias: true })`** creates the tile's WebGL context with
  MSAA. The default stays off. Use it when a page draws meshes under `handle.engine.root`.

### Fixed

- **`setSource` from a camera-rig asset to a display-rig asset** now declares the display rig to the
  runtime. The camera rig used to stay declared. The new asset also orbits its frame centre again
  (the camera rig's `recentre: false` was left behind).

## 1.15.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). Additive; the existing transitions
and reveals render the same pixels.

### Added

- **Particle transitions for `setSource`** (#36): `transition: 'swarm' | 'burst' | 'shimmer-cross' | 'dust'`.
  They play the particle reveals across a slide change, with both photos live, in 3D and in 2D.
  The old photo plays its effect backwards while the new one plays it forwards, on overlapping
  spans of one clock (`overlap`).
  - `swarm`: the old photo disperses into a curl-noise swarm and the new one assembles out of one.
  - `burst`: the old photo collapses into its focus and the new one bursts out of its own.
  - `shimmer-cross`: twinkling points out and twinkling points in; nothing moves.
  - `dust`: drifting dust out, gathering dust in.

  Defaults are 2.6–2.8 s on a linear shared clock; each particle eases on its own path. The end
  state is a `cut`, MAE 0.000 in colour and alpha in both eyes, and VRAM goes back to baseline.
  A hidden tab gets the crossfade.
  See [`docs/splat-effects.md` § Particle transitions](docs/splat-effects.md#particle-transitions).
- They render at RENDER TIME. One tile-scope chunk serves both photos, and each photo's values
  sit on the mesh instance of the gsplat manager that draws it. A first cut used entity-scope
  work-buffer modifiers, which rewrote both 1.18M work buffers and re-sorted both every frame.
  Measured in a visible Chrome, that cost 2D pacing its 120 Hz: p95 went from 16.7 ms to 9.8–10.1.
  A photo with nothing to draw skips its draw.
- **`prepareSource(src, { transition, … })`**: with a particle transition, this also compiles and
  links its shaders in the dwell. Otherwise the first transition of each kind blocks its first
  frame on the link: 35–50 ms, and 190 + 260 ms on a variant the machine has never compiled.
- Particle options `vanish` (fade over the first part of the flight) and `density` (the share
  drawn in flight). Both are off for the reveals.

### Not changed

- The live `crossfade` / `wavefront` still run at about 40 Hz in stereo on an M1 (median 25.6 ms).
  They draw both photos in full for the whole window. The same skip-what-is-not-visible idea may
  apply there; that is a follow-up.

## 1.14.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). New particle reveals are additive. One default changes pixels
DURING a transition in a woven 3D session (the old photo is now live); end states and 2D are
unchanged.

### Changed

- **`crossfade` / `wavefront`: the outgoing photo is LIVE in a woven 3D session** (#36). Before, it
  was a frozen frame for the whole window, and on a tracked panel a still image under a moving head
  reads as "eye tracking hung, then resumed". The old asset now stays resident. A second camera
  with its own layer, RenderViews and render target keeps rendering it through the same eye views,
  and the overlay lerps or wipes the two live images per eye with the same maths as before. Measured
  on the GPU with a fake 2-view wall, the old photo at four head poses matches its own plain render
  with MAE 0.000 in both eyes, across the rig switch; 1.13.0 showed one image at every pose. End
  state == `cut`, MAE 0.000, colour and alpha, both eyes. Cost: about 2× splat draw for the
  window, and both assets resident (+73 MB of GPU textures at 1.18M gaussians).
  `outgoing: 'frozen'` restores 1.13.0; it stays the default in 2D. See
  [`docs/splat-effects.md` § Live or frozen outgoing](docs/splat-effects.md#live-or-frozen-outgoing).
- The frozen-frame texture is freed when a transition ends; it used to stay allocated (7 MB at
  2560×720).
- The framing pass (the percentile core per axis, then the window pass) runs in steps with yields
  between them, with bit-identical results. It was a single 60–80 ms main-thread task per 1.18M
  gaussians at 4× CPU. It now runs under 50 ms per step, so the longest task left in a load is the
  engine's own centre readback (≈60 ms at 4×).

### Added

- **`handle.prepareSource(src) → Promise<SplatPreparedSource>`**: fetch, decode and upload the next
  asset in the background, without rendering it. The SDK's own passes run in idle periods. Then
  `setSource(prepared, opts)` starts on the next frame, with no load on the transition path.
  `prepared.dispose()`, single use; `remove()` disposes what is left.
  Measured with 4× / 6× CPU throttling on an M1 (1,179,648 gaussians): from the `setSource` call to
  the first transition frame, the longest main-thread task goes from 104 / 159 ms to none over 50 ms, and the
  longest rAF gap from 138 / 196 ms to 18 / 17 ms. Memory: +22.5 MB of GPU textures plus the
  engine's centre array (≈14 MB) per prepared 1.18M SOG, until used.
- `setSource`'s `outgoing: 'live' | 'frozen'` option; `SplatPreparedSource` in `splat.d.ts`.
- **Particle reveals** ([`docs/splat-effects.md` §Particle reveals](docs/splat-effects.md#particle-reveals)),
  usable as `reveal: '<name>'`, `playEffect(name)` and `setSource(…, { reveal })`. Every gaussian is
  a particle with its own start time:
  - `assemble`: a swarm that flies home along spiralling curl-noise paths.
  - `dissolve-in`: a dissolve played backwards; dust drifts in and gathers patch by patch.
  - `converge`: a burst from the focus that flies out and settles.
  - `shimmer`: twinkling points that grow into the picture.
  - Options: `order` (`'radial'`, `'depth'`, `'noise'`, `'random'`, or `'layers'` for SHARP grid
    order via `splat.index`, which is entity scope only), `stagger`, `jitter`, `dotSize`, `grow`,
    `flightAlpha`, `color`/`glow`, `noiseScale`, plus per-effect shape options.
  - Comfort cap `maxDisparity` (default 0.004 of the view width, exact at every depth; nominal
    separation in 2D). The swarm never comes nearer the viewer than that.
  - Every effect ends bit-identical to the plain render. Measured on the real GPU: MAE 0.000,
    colour and alpha, mono and fake stereo, tile and entity scope; removal is exact too.
  - In-flight particles are ~1 px dots until nearly home, which hides the engine's
    original-centre sort order.
- The eye frame that effects receive now carries `tanHalfFovY` (internal; the `'radial'` key spans the
  view actually seen).

## 1.13.1 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). No pixel change.

### Fixed

- **An asset kept re-rendering its work buffer, and re-sorting, every frame after any entity-scope
  effect had ended**: the `wavefront` and `flip` transitions, a load-time `reveal`, a `setSource`
  `reveal`, and `playEffect`/`setEffect` with `scope: 'entity'`. The effects runner ended an effect
  with `workBufferUpdate = ONCE`. The engine's placement setter treats ONCE as a one-shot re-render
  and never leaves ALWAYS, so the photo shown after a wavefront paid a full work-buffer copy, a CPU
  sort and a 4.7 MB order-texture upload every frame until the next swap. Removal now sets AUTO,
  then ONCE, for one clean re-render. Measured on an M1 (headless Chrome, 1,179,648 gaussians,
  steady state after a `wavefront`, 3 runs): sorts went from 60/s (every frame) to 0. Main-thread
  frame time at 4× CPU throttling went from 1.9–2.1 ms to 0.2–0.7 ms. GPU-synced frame time at 1×
  went from 16.0 ms to 14.4–14.6 ms, the same as after a `crossfade` (14.3–14.7 ms), which never
  had the bug.
## 1.13.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only), additively. A page that
passes none of the new options renders the same pixels (rest view MAE 0.000 vs 1.12.1).

### Added

- **Splat shader effects** ([`docs/splat-effects.md`](docs/splat-effects.md)). Every effect is keyed
  on world position and time only, so both eyes of a woven tile agree (measured: coincident eyes,
  L == R, MAE 0.000, for every effect).
  - `addSplat(…, { reveal: 'inflate' | 'sweep' | 'dissolve' | 'fade' | { type, durationMs, holdMs,
    easing, origin } })`: installed at its start state before the first frame, played once
    `firstWoven` settles (at once in 2D).
  - `handle.playEffect(name, { durationMs, holdMs, easing, origin, direction, scope }) →
    Promise<{ finished }>`, `handle.setEffect(name, params | null)` (persistent effects, or any
    effect held at `{ progress }`), `handle.stopEffect(name?, { finish })`, `handle.effects()`.
  - Effects: `inflate` (the gallery's reveal, `z' = D + (z − D)·s` along rays from the eyes),
    `deflate`, `sweep` (radial, sized from the framing box), `fade` (coverage-linear to ±8 %),
    `dissolve` (the engine's dissolve script, as a reveal), `pulse`, `grade`, `clip`, and
    `custom` / `custom:<name>` GLSL (engine-shaped functions, `dxrProgress`, `dxrTime`,
    `splat.index` in entity scope; screen-space inputs refused).
  - The SDK owns ONE generated chunk per scope (tile: the unified material's `gsplatModifyVS`;
    entity: a work-buffer modifier), composed grade → clip → reveal → pulse → custom. Removing
    the last effect restores the engine's own chunk: MAE 0.000, colour and alpha.
  - `setSource(src, { transition: 'cut' | 'crossfade' | 'flip' | 'wavefront', durationMs, easing,
    reveal, ridge, ridgeMaxDisparity })`. **`wavefront`** is the photo-frame prototype's sweep:
    a soft left → right front, 0.18 of the travel wide, commits each column from the old photo
    (a frozen frame, wiped at the same viewport u in both eyes) to the new one, with a 0.03 m
    depth ridge riding it (capped at 0.4 % of the view width in disparity). It takes 2000 ms,
    ease-in-out, and falls back to the crossfade in a hidden tab. `flip` flattens the old photo
    onto its convergence plane, swaps at zero disparity and inflates the new one. `reveal`
    reveals the incoming asset (entity scope) while the old one fades. `fadeMs` keeps its 1.12.1
    meaning. For photo slideshows: `crossfade` or `wavefront`.
  - Frame cost within noise (stereo 18.10 ms → 18.73 ms with an animating inflate; hiding effects
    are cheaper).
  - Spark: `reveal`, `playEffect`, `setEffect`, `stopEffect` throw "PlayCanvas-only in this
    version".
- **`THIRD_PARTY_NOTICES.md`** (in the package): the MIT notices of PlayCanvas engine, three.js
  and Spark. Shader code adapted from the engine carries a provenance comment.

## 1.12.1 — 2026-09-24

### Fixed

- **`setSource(…, { fadeMs })` is a real crossfade** (`./splat`, `engine: 'playcanvas'`). The fade
  scaled every splat's alpha by t and drew both photos in one sorted pass, so whichever photo sat in
  front won: an incoming photo in front covered 64 % of the picture at t = 0.2 (an 800 ms fade read
  as a snap), one behind it only 18 % at t = 0.5 (a late pop). Now the last frame of the outgoing
  asset is frozen into a texture (both eyes) and lerped with the live incoming one, per
  premultiplied pixel, alpha included. Measured on three SHARP photo pairs, mono and a fake 2-view
  stereo pair: the blend fraction is **t to ±0.001** at every tenth, identical in both eyes; the
  frame at t = 0 equals the outgoing frame and the end state equals a `fadeMs: 0` swap (MAE 0.000,
  colour and alpha). The outgoing photo holds still during the fade. If no frame is drawn within
  250 ms (a hidden tab) the old one-pass fade runs, now with a coverage-linear alpha remap.

## 1.12.0 — 2026-09-24

Touches the **preview tier** (`./model`, and `./splat`'s `engine: 'playcanvas'` import path). A
page that calls `addModel` without `engine` now renders with PlayCanvas and **looks different**:
it is lit to match the Khronos glTF Sample Viewer instead of three's RoomEnvironment. Pass
`engine: 'three'` to keep 1.11 exactly. Epic [#36](https://github.com/DisplayXR/displayxr-web/issues/36);
design and measurements: [`docs/playcanvas-model-backend.md`](docs/playcanvas-model-backend.md).

### Changed

- **`addModel` defaults to PlayCanvas** (optional peer `playcanvas >=2.22.3 <3`). The handle is
  the same: `ready`, `firstWoven`, `setPose`, `resetPose`, `exclude`, `unexclude`, `remove`,
  `frame`, `model`, `viewer`. On PlayCanvas `model` is the render `pc.Entity`, and the handle also
  carries `backend`, `engine` (`{ app, root, camera }`) and `container`.
- **Both engines are imported dynamically** by `./model` (now `js/inline3d-model-entry.js`): a
  default page loads no three, an `engine: 'three'` page loads no PlayCanvas.
- **`handle.viewer` is null until the backend module has loaded**, on both engines (1.11 set it
  synchronously). Read it after `ready`, or import **`@displayxr/inline3d/model/three`**: the 1.11
  module, byte for byte, synchronous `viewer` included.
- **No `engine` and no `playcanvas` installed:** the tile renders on three with one console
  warning. Neither installed: `ready` rejects naming both. With no `engine`, a three.js object in
  `GLTFLoader` / `DRACOLoader` / `KTX2Loader` / `envMap` selects three (a 1.11 page that injects
  loaders keeps working unchanged).
- **The PlayCanvas adapters import `playcanvas` by name** (`js/inline3d-playcanvas-engine.js`), not
  as a namespace, so bundlers tree-shake the engine: 2,434,536 → 1,499,851 bytes minified,
  **626 → 397 KB gzip** (esbuild 0.28.2), for `addModel` and for `addSplat(…, {engine:'playcanvas'})`.

### Added (PlayCanvas backend)

- **Lighting matched to the Khronos glTF Sample Viewer** (not to three.js): an in-memory neutral
  studio fitted to the Sample Viewer's "Studio Neutral" (no asset, no licence), Khronos PBR Neutral
  tone mapping, exposure 1, sRGB output, MSAA on. On-object MAE vs the Sample Viewer (/255):
  DamagedHelmet 16.7 (three 36.2), Fox 6.4 (19.5), BrainStem 2.7 (26.7), MetalRoughSpheres 9.4 (26.4).
- `environment: 'neutral'` (alias of the default `'room'`), `environmentRotation` (degrees),
  `envMap` as a URL (equirect .hdr/.png/.jpg) or a `pc.Texture`; `'studio'` and `'none'` as on three.
- Compressed glTF with the **same served files as three**: Draco and KTX2/Basis through the
  engine's own workers, fed three's `libs/draco/` and `libs/basis/`; `decoderPath` unchanged; a
  mis-served folder rejects `ready` naming the extension, the file and the option.
  `EXT_meshopt_compression` via meshoptimizer's `MeshoptDecoder` (new optional peer
  `meshoptimizer >=1`, loaded only for an asset that declares it; `meshoptDecoder` injects it).
- `controls: 'page'` + `setCameraPose` / `getCameraPose` / `onBeforeFrame` / `comfortDepth` on
  models, as on splats (the rig converges on the model's bounds centre unless the pose says).
- `antialias`, `preserveDrawingBuffer`, `nearClip`, `farClip`, `orbitMaxDeg`, `orbitEase`, `playcanvas`.

### Throws at call time

- An unknown `engine` or `environment`; a PlayCanvas-only option with `engine: 'three'`; a three.js
  loader or texture with `engine: 'playcanvas'`; a `meshoptDecoder` without `decodeGltfBuffer`;
  `setCameraPose` without `controls: 'page'`; `setPose` / `resetPose` with it.

### Samples

- `samples/model/` (tiles A and C) and `samples/shopify/` render on the new default;
  `?engine=three` switches back. Tile B stays on three (it composes a Spark splat into a three scene).

## 1.11.0 — 2026-09-24

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only), additively. Nothing changes
for a page that does not pass `controls: 'page'`.

### Added

- **`controls: 'page'`: the page owns the camera.** This is for a game, or any page with its own
  camera (F1000's phase 1). With `addSplat(…, { engine: 'playcanvas', controls: 'page' })` the
  adapter runs no orbit, idle spin, auto-fit or focus gestures. It keeps the eye math: the
  `RenderView` list, the footprint fix, near/far and the mono fallback.
  - **`handle.setCameraPose(matrixWorld, { verticalFovDeg, near?, far?, convergence? })`**, called
    every frame. `matrixWorld` is the page camera in the splat's own space (three.js convention).
    A uniform scale is allowed: F1000 passes `inv(splatWorld) · camera.matrixWorld`, which carries
    0.4. The adapter applies the OpenCV → engine flip itself. The last call wins, and a page that
    stops calling keeps its last pose. **`handle.getCameraPose()`** returns a copy of it.
  - **`onBeforeFrame(frame)`** (`{ time, views, dt }`) runs once per adapter frame, before
    anything renders. A pose set inside it is what that frame draws, with zero lag. A throw is
    warned once and frames keep rendering.
  - **Mono** renders exactly that camera: fov × canvas aspect, principal point centred.
  - **3D** is the attach pattern. Each eye = `matrixWorld × view.transform`, with the runtime's
    projection untouched: the page's near/far rewrite only the depth mapping. The rig is declared
    every frame and is the auto-3D shim's, field for field: `type: 'camera'`, identity pose,
    `verticalFov`, `convergenceDiopters = 1/d`, `metersToVirtual = comfortDepth · d / 0.5`.
    **`comfortDepth`** is a new option, default 0.3, in (0, 1].
  - `d` is the page's `convergence`, else the focus waterfall's. It stays fixed while the camera
    moves and is re-estimated only on `setSource`. `setFocus(point)` sets `d` to the point's
    distance along the view axis. `getFocus` / `onFocusChange` report the convergence point.
  - `setPose` / `resetPose` throw, and `rig: 'display'` throws. `fit`, `virtualDisplayHeight`,
    `orbit`, `idleSpin`, `focusInput` and the other framing/orbit knobs are ignored, named once in
    a `console.info`.
  - **Spark:** `controls: 'page'` throws, naming `engine: 'playcanvas'`. Spark would need
    SceneViewer (shared with `./viewer` and `./model`) to take an external camera on both its
    paths.

## 1.10.1 — 2026-09-23

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only), and `boundsFromPositions` in
`./viewer` (same results, less time). Nothing changes for Spark callers' pixels.

### Fixed

- **No grey sky box behind the splat.** The engine draws a sky whenever the scene has something to
  draw it from, and `scene.envAtlas` counts. A page that set one to light its meshes under
  `handle.engine.root` got a grey gradient box the instant the splat was hidden (mid-`setSource`,
  or a page showing only its own meshes). The eye camera now renders without the Skybox layer, so
  the canvas stays transparent. Image-based lighting still lights the meshes. The new **`sky: true`**
  brings the engine's sky back.
  - Verified headless with `envAtlas` set and the splat hidden: the corner pixel reads
    `[140,140,140,255]` in 1.10.0 and `[0,0,0,0]` now (and `[140,140,140,255]` again with
    `sky: true`).
- **`setSource` no longer blocks input for its cloud passes.** The SDK's framing, rest-space sample
  and pick-set passes ran in one main-thread task stacked on the engine's end-of-load work. Now
  each runs in its own task (with `scheduler.yield()` where available).
  - `boundsFromPositions` takes its percentiles with a linear-time select instead of full sorts.
    The values are bit-identical, pinned by a test.
  - On a 1.18M-gaussian swap (headless, M1 Pro), the longest main-thread task went from
    **60–64 ms to under 50 ms** (none reported), and the longest frame gap from 65–77 to
    35–44 ms. At 4× CPU throttling it went from 218–238 ms to 60–65 ms, which is the engine's own
    remainder, documented per 1M gaussians with the recommended pre-load pattern.
  - The load stages are visible as `performance.measure` entries named `inline3d:*`.

## 1.10.0 — 2026-09-23

Touches the **core tier** (`.`), additively. The frozen 1.x surface gains one handle member and
one option, and nothing that exists changes behaviour. The preview subpaths (`./splat`,
`./model`) forward the new member. No pixels move for any page that does not read it.

### Added

- **`handle.firstWoven`**: a promise that tells the page when it is safe to reveal a woven canvas
  (core tier; web#36 follow-up).
  - It resolves once and never rejects, with `{ woven, confirmed, reason, ms }`.
  - `woven: true` means a real stereo frame is on a layer that has existed for
    `firstWovenHoldMs`.
  - `woven: false` (`'layer-failed'` / `'session-ended'` / `'removed'`) means the window will not
    weave. The canvas is already flat, or the scene's `onLayerLost` has already run.
  - `onFirstWoven(cb)` is the callback form.
  - It replaces the worst-case `setTimeout` that pages kept to hide the raw side-by-side pair a
    fresh canvas shows until the browser's compositor joins it.
- **`firstWovenHoldMs`** on every `add*()` (default **1200**, the browser's measured worst case
  for a canvas that is fresh to its compositor).
- **It is approximate, by design, and says so.** No browser reports the join yet (checked
  against the browser's JavaScript surface: the verdict exists only as a compositor log line). So
  `confirmed` is always `false` and the result is the hold. When a browser reports joins it
  becomes `confirmed: true` and earlier, with no change to the page. The browser ask is
  [`docs/proposals/layer-joined-signal.md`](docs/proposals/layer-joined-signal.md).
- `addSplat` (both engines) and `addModel` handles carry `firstWoven` and accept
  `firstWovenHoldMs` (preview tier). With no inline-3D session they resolve
  `{ woven: false, reason: 'unsupported' }` at once.
- Docs: **[`docs/woven-canvas-rules.md`](docs/woven-canvas-rules.md)**: eight rules for never
  showing a raw side-by-side frame. Each rule comes with its reason and the SDK call that
  satisfies it, plus a hardware checklist keyed on the browser's
  `withheld … ids=[<token>=<why>@<rect>]` log line. There is a summary section in the authoring
  guide, and links from the porting guide and the README.
  - It corrects two claims in circulation. **No shipping browser draws a flat frame instead of
    the raw pair** for a fresh canvas: that fallback was measured and not shipped. And the
    `withheld` line is logged at error level with throttling, so a missing line proves nothing.

## 1.9.1 — 2026-09-23

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only), plus the package manifest.
Nothing changes for Spark callers or for splat-only pages. The fixes affect only what a page can
do with `handle.engine`.

### Fixed

- **`handle.engine.root` is usable as documented.** The tile's `AppBase` now registers `Render`,
  `Light` and `Anim` component systems and a `Container` resource handler, next to `Camera`,
  `GSplat` and `Texture`/`GSplat`. That is exactly what a glTF needs, skinned and animated
  included. Before, a page had to register them itself or `instantiateRenderEntity()` produced
  nothing.
  - A page that still registers them now gets the existing system back instead of an engine
    "already registered" throw.
  - Cost: +0.1 ms boot (`AppBase.init` 0.4 → 0.5 ms). +41.8 KB gzip only for a hand-tree-shaken
    engine build; nothing for the SDK as shipped.
  - Verified with a skinned, animated `.glb` over a splat: composited, depth-tested against nearer
    splats, animation advancing.
- **`"./package.json"` is exported**, so `import pkg from '@displayxr/inline3d/package.json'` and
  `require.resolve('@displayxr/inline3d/package.json')` work instead of
  `ERR_PACKAGE_PATH_NOT_EXPORTED`.

### Added

- **`nearClip` / `farClip`** (PlayCanvas): a floor on the projection's near plane and a cap on its
  far plane, for depth precision in a mixed mesh + splat scene. The adapter still owns the
  projections, and unset leaves them untouched.
- Docs: `handle.engine` in [`docs/playcanvas-adapter.md`](docs/playcanvas-adapter.md). Covers what
  is registered, the cost, and two engine gotchas (lights shine along local −Y; use `AnimTrack.name`
  with `assignAnimation`).

## 1.9.0 — 2026-09-23

Touches the **preview tier** (`./splat`, `engine: 'playcanvas'` only). Additive: nothing changes for
Spark callers or for flat `.sog` files.

### Added

- **Streamed SOG on the PlayCanvas backend** (epic #36 P2).
  - Pass the URL of the `lod-meta.json`, or of the directory holding it. Bytes of a
    `lod-meta.json`, or a streamed URL with `engine: 'spark'`, throw at call time with a message
    saying what to pass instead.
  - `splatBudget` is **per tile, all views included**: one engine camera renders every view, so
    both eyes share one budget. It defaults to **600k** on a Streamed SOG when unset, and
    `perf: false` keeps the engine's 1M.
  - New `perf` keys pass through: `lodMode`, `lodUpdateDistance`, `lodUpdateAngle`,
    `lodUnderfillLimit` (unset = engine default).
  - New **`handle.stats()`**: `resident`, `peakResident`, `budget`, `numSplats`, `views`,
    `lodLevels`, `files`, `filesLoaded`, `firstFrameMs`.
  - Framed from its octree leaf boxes, not the root bound. The `camera` block is read from the
    top level of `lod-meta.json`.
  - Measured on a 5.88M-gaussian captured scene (M1 Pro): first frame 2.9 s against 20.8 s flat
    at 100 Mbit/s, and 9.6 ms against 117 ms for two 1080p views. It is not a byte saving at a
    close framing. Recipe and tables: [`docs/playcanvas-adapter.md`](docs/playcanvas-adapter.md)
    §Streamed SOG.

## 1.8.0 — 2026-09-22

Touches the **preview tier** (`./splat`, plus one additive `./three` export). **Existing callers get
the same engine and the same code path**: with no `engine` option, or `engine: 'spark'`, `addSplat`
renders with three.js + Spark as in 1.7.1. The PlayCanvas engine is **opt-in** with
`engine: 'playcanvas'`.

**One behaviour change, for one class of file.** The camera-rig focus waterfall gains a rung (see
*Changed*). A `.sog` whose `camera` block has **no `focus`**, or a `focus` its converter computed
as the whole-cloud median (`focus.source: "cloud-median"`), now converges on the **nearest
substantial clump** in the middle of the frame instead of the whole-scene median. On an open
landscape that is 2.4 m (the tree trunk), not 46.9 m, so that file's 3D will look different, as
intended. Blocks with a considered focus (`convergence`, `manual`, …, or no `source`), assets with
no block, and a caller's `focus` / `convergence` are unaffected. Both engines.

### Added

- **`addSplat(…, { engine: 'playcanvas' })`: the PlayCanvas engine as a second splat backend**
  (epic #36).
  - Same handle and the same rig/lens/focus waterfall as Spark. One camera renders every view
    through the engine's `RenderView` list, so one sort serves all eyes.
  - A shader-chunk fix for the engine's square-pixel footprint assumption, which a side-by-side
    buffer breaks.
  - `perf` presets map onto engine knobs, and `perf: false` leaves the engine alone.
  - A **URL** `.sog` yields its `camera` block too.
  - Needs the new **optional** peer `playcanvas >=2.22.3 <3`, loaded by a dynamic `import()` only
    when asked for.
  - Reads `.sog`, `.ply` and a Streamed-SOG `lod-meta.json`. With `engine: 'playcanvas'`, a
    `.spz` / `.splat` / `.ksplat` source (or a Spark-only `fileType`) **throws at call time**.
    Those stay Spark formats.
  - Differences from the Spark path: [`docs/playcanvas-adapter.md`](docs/playcanvas-adapter.md).
- On the PlayCanvas backend:
  - **`handle.setSource(src, { fadeMs, resetPose })`**: a crossfading in-place asset swap that
    re-runs the rig waterfall for the new file. The pose is kept unless `resetPose`. It throws on
    Spark.
  - **`feather`**: the per-eye edge fade, matching `EdgeFeather`.
  - **Tilt-and-relax `orbit`**: the drag is a fraction of the tile, capped at `orbitMaxDeg` (15°),
    and relaxes back on release (`orbitEase` `{ drag: 0.2, rest: 0.6 }` s). Spark keeps its
    turntable drag.
  - **Exact `pick`**: the nearest gaussian centre over the full centre set, with haze skipped.
- **`captureFit: 'height' | 'cover'`** on the camera rig, both backends. `'height'` (default) is
  the 1.7 window. `'cover'` fills the tile with photograph (a 4:3 capture in a 16:9 tile crops
  top/bottom).
- **`handle.engine`** (advanced, not semver-covered): `{ app, root, camera }` on PlayCanvas, and
  `{ renderer, scene, camera }` on Spark. **`handle.backend`**: `'playcanvas'` or `'spark'`.
- **`handle.getFocus()`** and **`handle.onFocusChange(point, { focusSource })`**, in the splat's
  own space, on both backends. `handle.rig` gains `blockFocusSource` and `clumpMassFrac`.
- **`cameraRigFromPose(pose, opts)`** in `./three`. It builds the camera-rig descriptor from a
  plain `{position, orientation, fov}`, bit-identical to `cameraRigFromCamera`, which is unchanged.

### Changed

- **Focus waterfall: `nearest-clump`** (the behaviour change above). The order is now: caller ›
  caller convergence › block focus (any source except `cloud-median` / `median-disparity`) ›
  **nearest-clump** (needs the block's or caller's lens) › `block-cloud-median` ›
  `median-disparity` › 2 m.
- **Viewer tuning constants are shared** (`inline3d-splat-shared.js`). SceneViewer reads the same
  damping, idle, focus-ease, wheel and zoom numbers as before, now from one module the PlayCanvas
  viewer also reads. The values are unchanged, and a side-by-side trace test pins the two viewers
  bit-identical.

## 1.7.1 — 2026-09-20

Touches the **preview tier** (`./model`) only, and fixes exactly one thing: under a bundler, a
compressed glTF never loaded at all. Uncompressed assets are unaffected, and so is every page that
loads compressed ones through a bare importmap — same pixels, same timing. If your page builds with
webpack / Turbopack / Vite / rollup and loads a Draco-, KTX2- or meshopt-compressed model, the tile
that used to stay empty with a rejected `handle.ready` now renders the product.

### Fixed

- **`addModel` could not load ANY compressed asset under a bundler — all three decoders**
  (preview tier). The decoders were resolved with `await import(spec.module)`, the specifier read
  out of the `DECODERS` table — an *expression*, which no bundler can follow. The build printed

  ```
  Critical dependency: the request of a dependency is an expression
  ```

  and shipped a stub that throws `Cannot find module 'three/addons/…'` at runtime, which `addModel`
  then reported honestly as a module-resolution failure in its own decoder error. Draco, KTX2/Basis
  **and** meshopt all went through that one call, so the blast radius was the whole compressed path
  — and a catalogue GLB out of a real pipeline is nearly always compressed, which is precisely the
  case `/model` exists for. Each decoder now has a literal `import()` of its own
  (`load: () => import('three/addons/loaders/DRACOLoader.js')`, and so on): that is what a build
  tool can analyse, and it resolves unchanged under the `"three/addons/"` importmap prefix the
  samples use.

  It survived four releases because neither path that was exercised has the fault — `samples/` runs
  on a bare importmap, which resolves specifiers at runtime and does not care, and the test suite is
  deliberately dependency-free, so it never imported a decoder at all. The guard added with this fix
  is therefore a source-level one: it reads `js/` the way a bundler does and fails if any `import()`
  is handed a computed specifier again.

  Nothing else moved. Injection (`{ DRACOLoader }`, `{ KTX2Loader }`, `{ meshoptDecoder }`, a class
  or a ready instance you configured yourself), the shared ref-counted decoder cache, `decoderPath`
  and the serve-the-decoder-files-yourself requirement are all as they were, and a decoder is still
  imported only for an asset that declares its extension — bundlers now code-split each one into its
  own chunk, so an uncompressed GLB downloads none of them.

  Verified in Chrome against a Next.js 15 / webpack app loading an `EXT_meshopt_compression` GLB:
  before, the build warning above plus `Cannot find module
  'three/addons/libs/meshopt_decoder.module.js'` and an empty stage; after, no warning, the meshopt
  decoder arriving as its own chunk, and the model on screen.

## 1.7.0 — 2026-09-19

Touches the **preview tier** (`./splat`) only, and additively: `addSplat` with no new options
renders exactly as it did in 1.6.1 — every Spark default stays where Spark put it and the display
rig with its auto-frame is still what an asset without a `camera` block gets.

### Added

- **`addSplat({ perf })` — cut a splat's overdraw** (preview tier). A splat scene's cost is the
  per-fragment composite, and splat COUNT is the weakest axis on it: decimating the reference
  1.18M-gaussian capture to 25 % breaks it visibly while removing less cost than these settings,
  which remove none of the picture. Two presets (`'balanced'`, `'aggressive'`) or an object of your
  own over Spark's `minAlpha` / `maxStdDev` / `minPixelRadius` / `maxPixelRadius` / `falloff` and
  its LOD budget, plus two of this SDK's own:
  - **`alphaRadius`** shrinks each splat's quad to the radius where its own alpha reaches
    `minAlpha`. Spark's fragment shader already discards everything past that radius, so this
    removes work and not pixels — **bit-exact**, measured: 457 of 3,686,400 channel bytes differ
    at 1280×720, every one of them by exactly 1. Spark 2.1.0 has no option for it (`maxStdDev` is
    one global uniform), so the SDK patches Spark's splat vertex shader through its supported
    `vertexShader` surface, rewriting Spark's OWN source off the live material rather than shipping
    a copy — a Spark upgrade brings its shader fixes along, and if the lines stop matching the
    patch declines with one warning and everything still renders.
  - **`alphaFloor`** moves that cut up: each tail is dropped where IT reaches the floor rather than
    where an 8-bit framebuffer stops representing it — the per-splat version of turning
    `maxStdDev` down.

  Two results from measuring it that are worth more than the options themselves, because both are
  the opposite of the obvious move (M1 Pro, Chrome/ANGLE-Metal, GPU timer queries, configs
  interleaved frame by frame):
  - **Decimating the asset buys nothing.** 50 % and 25 % decimations measured within noise of the
    full 1.18M-gaussian scene. Decimation drops the small gaussians and the few huge ones that
    cover the frame survive it. A decimated `.sog` is a download win, not a render-cost win.
  - **The bit-exact shrink buys little on a lifted photograph**, because 86 % of its gaussians are
    near-opaque and an opaque splat's own 1/255 radius is already wider than the σ Spark draws it
    at. It is exact and it stays — the scene it was built for is large low-alpha haze — but the
    preset that pays on the web (`'balanced'`, −5…−20 %) tightens the quad extent instead.

  `handle.perf` reports what was applied, and `applySplatPerf(spark, perf)` is exported for pages
  that build their own `SparkRenderer` — the knobs are live, so a quality menu can call it at any
  time. Measured numbers, and which knob is worth which pixels, are in
  [docs/authoring-inline-3d.md](docs/authoring-inline-3d.md#gaussian-splats-performance-and-the-camera-block).

- **A `.sog`'s `camera` block now picks the view rig, and a WATERFALL fills in the rest**
  (preview tier). A splat viewer needs BOTH rigs and the same call site loads both kinds of asset
  — a product hero wants the display rig and its auto-frame, while a photograph lifted into 3D
  wants the camera it was taken with. Nothing in the page can tell them apart; the file can.
  `addSplat` reads the `camera` block out of the `.sog` (a PKZip — ~40 bytes of central directory,
  never the webp planes, and only on the BYTES path) and resolves three questions from it:

  | | 1st | 2nd | 3rd | last |
  |---|---|---|---|---|
  | **rig** | caller | the block's `rig` | a block at all ⇒ camera | display |
  | **intrinsics** | the block | caller | **estimated from the cloud** | 28 mm-eq |
  | **focus** | caller | the block's `focus.point` | **median disparity** | 2 m ahead |

  Each resolved value carries the step that produced it (`handle.rig.focusSource`,
  `intrinsicsSource`, `typeSource`), because a number from a lower step is not a wrong number, it
  is a wrong SOURCE, and that is invisible in the picture.

  The block is now a **v2 superset**: `rig`, `focus` (one point that is the orbit centre, the pivot
  plane AND the convergence) and `dxr` (the camera rig's absolute scalars) join it, `intrinsics`
  becomes optional, and a v1 block still reads. `rig: "display"` beside a `rest` is meaningful —
  *a display rig, opened at this viewpoint*.

  **Estimating the lens** works because a capture's gaussians only exist where its camera could see
  them: P1/P99 of `x/z` and `y/z` about the rest camera ARE the frustum that made it, principal
  point included. Measured against a capture whose true half-tangents are ±0.857 and ±0.482:
  0.8635 and 0.4827, +0.75 % and +0.12 %. The implied 35 mm-equivalent focal is gated to
  [14, 85] mm, outside which the cloud is describing something that is not a camera. It matters
  because a splat rendered through the wrong focal is drawn at the wrong SIZE and nothing else —
  no artefact, just a picture that feels zoomed out.

  **Estimating the focus** is the median of 1/z, inverted — not of z. On the reference capture that
  is 2.17 m against the gallery's own 2.14 m; the centre of the measured bounds, which this
  replaced, was 39.8 m, because an open scene's percentile bounds are 128 m wide.

  On the camera path the subject is not reframed, the turntable is off, the mono camera is posed
  and lensed as the capture, and the rig is **declared** with `cameraRigFromCamera` — the off-axis
  projection stays in the runtime.

- **Pointing the window: double-click, Space and `handle.setFocus(point|null)`** (preview tier).
  The focus is one point — the orbit centre, the pivot plane and the convergence — and it is now
  something a viewer can move. Double-click focuses what was clicked (Spark's own
  `SplatMesh.raycast`, ~57 ms over 1.18M gaussians, with a nearest-gaussian-to-the-ray fallback
  documented as the approximation it is); Space returns to the resolved value; both ease at 0.18
  per frame, and while the ease runs a camera rig re-declares its convergence every frame. What
  moves depends on the rig and only on that: a camera rig moves the rotation centre and leaves the
  capture where it was placed, a display rig brings the focused point to the middle of the tile.
  `focusInput: false` turns the gestures off for a page that owns them itself, and
  `handle.pick(x, y)` exposes the raycast.

  New on the handle: **`handle.camera`** (the raw block), **`handle.rig`** (the resolved waterfall),
  `handle.viewRig`, `handle.perf`, `handle.setFocus`, `handle.pick`. New exports from `./splat`:
  `readSogCamera(bytes)`, `readSogMeta(bytes)`, `resolveRig`, `applySplatPerf`,
  `SPLAT_PERF_PRESETS`. **`SceneViewer` gains `setFocus` / `getFocus` / `onFocusChange` / `onTick`**
  (`./viewer`), and `fitTo` now goes through the focus, so a refit cannot leave the orbit turning
  about somewhere the framing has moved away from.

## 1.6.1 — 2026-09-09

Touches the **core tier** (`.`) with a behaviour fix only — no API changes — and the **preview tier**
(`./viewer`, `./splat`, `./model`) with one additive option. A page that ignores everything below
renders identically while it is weaving; the changes only decide what a canvas shows once nothing
weaves it any more.

### Fixed

- **A canvas nothing is weaving can no longer be left holding a raw side-by-side pair**
  ([#28](https://github.com/DisplayXR/displayxr-web/issues/28), field report
  [browser-pvt#99](https://github.com/DisplayXR/displayxr-browser-pvt/issues/99)). Every fallback in
  this SDK was decided once at boot, so four paths ended with a tile showing a flat squeezed
  left|right pair, permanently — the symptom users report as "3D element shows SBS", usually on a
  slow connection:
  - session `end` tore down without the mono repaint `_deactivate` does — every image and video
    canvas kept its last SBS frame; teardown, deactivate and a failed activate now share one
    `_paintMono`;
  - an image whose download landed **after** teardown painted a fresh SBS pair into a canvas with no
    layer — `_paint` now forces the mono branch (and a 1:1 buffer) whenever the manager is stopped or
    the window has no live layer, whatever `win.sbs` says;
  - a throwing `new XRDisplayLayer()` was swallowed silently and left the canvas as it was — it now
    warns once per window (with the error) and repaints mono; still no retry;
  - a buffering video (`readyState < 2`) skipped its paint entirely, so its canvas layer went idle and
    could drop out of the browser's aggregated frame — it now re-commits its last decoded frame with
    an identity blit.
- **One throwing scene no longer stops the windows after it from repainting.** `onFrame` is contained
  per window and warned about once; an un-redrawn canvas is exactly what the browser's weave join
  loses.

### Added

- **`addScene({ onLayerLost })`** (preview tier): called once when a scene window's layer goes away
  for good (session end, or the layer could not be created) — not when a lazy tile scrolls off. The
  SDK does not own a scene canvas's pixels, so this is how it tells the owner to go flat.
  `SceneViewer.onLayerLost` is the ready-made handler (`startMono()`), and `./splat` / `./model` wire
  it for you.

## 1.6.0 — 2026-09-08

Touches the **preview tier** (`./viewer`) and fixes a **documentation error in the core tier**.
Purely additive to the viewer's API: no framing behaviour changes and no existing option changes
meaning, so a page that ignores everything below renders identically to 1.5.1.

### Added

- **`SceneViewer` has an output surface** ([#26](https://github.com/DisplayXR/displayxr-web/issues/26)).
  It could frame, scale and orbit a subject but never say where the subject ended up, so pages
  that needed that — a pop-out readout, a depth-budget check, a HUD that must clear the model —
  had to read `_pivot`, `_fitScale` and `_zoom`. Three additions replace all of it:
  - **`getSubjectBounds()`** → `{center, extent, front, back, scale}` in **display metres**, for
    the pose being drawn. `front` is the surface nearest the viewer (`> 0` = out of the glass),
    `back` the far side, `scale` the model-unit → metre factor in force (fit × zoom).
    **Call it per frame.** The orbit rotates the *subject*, so yaw swings its depth into the
    display's `z`: a page-shaped subject 1 m × 0.02 m is 0.01 m deep face-on and 0.5 m deep
    turned side-on. Anything measured once at load is correct at yaw 0 and wrong everywhere
    else — and with `idleSpin` on, yaw 0 is a passing instant. The call allocates one object and
    does no matrix work.
  - **`depthOffset`** (get/set) — slides the subject along the depth axis in display metres,
    `+` toward the viewer. It **translates and never rescales**, so it moves the depth budget
    without resizing it.
  - **`getPose({target})`** — the counterpart to `setPose`. Yaw/pitch/zoom are eased, so
    mid-gesture "what is drawn" and "what it is settling toward" genuinely differ; the default
    reports the drawn value, `target: true` the destination.
  - `setPose()` now also accepts `depthOffset`.

### Changed

- **`fitTo()` no longer discards `depthOffset`.** It used to hardcode the pivot's z to 0, so
  reframing a subject silently threw away where the author had placed it. `resetPose()` clears
  it, which is where "back to default" belongs. **No effect on any 1.5.x page**: the offset is 0
  unless something sets it, and 0 is what `fitTo` used to write.
- `samples/model` reads `getSubjectBounds()` instead of `_fitScale`, and prints its footprint and
  pop-out **live** — the visible disagreement between that and the static fit numbers is the
  point, and is why the call is per-frame.

### Fixed

- **The depth axis was documented BACKWARDS.** `docs/authoring-inline-3d.md` and the header of
  `inline3d-three.js` both said "`+z` behind the glass, `−z` in front". It is the other way
  round: the runtime places the nominal viewer at `z = +0.6 m` with the glass at `z = 0`
  (`dxr_view_math`'s `nomv`), so **`+z` is toward the viewer, out of the glass**. Every mono
  fallback camera in this repo already sat at `+z` for that reason, so only the prose was wrong —
  but the prose is what authors code against, and the symptom is a depth control whose labels are
  inverted. Symmetric subjects hide it completely. New section:
  [Which way is out](docs/authoring-inline-3d.md#which-way-is-out).

## 1.5.1 — 2026-09-06

### Fixed

- **Undock: `ended` now means the viewer exited.** The browser contract (browser-pvt#25) resolves
  `layer.undock()` on a successful LAUNCH and reports the viewer's exit separately as the XRSession's
  `undockend` event; 1.4.0/1.5.0 derived `ended` from the launch promise, so it resolved a frame after
  the window opened. The helper now arms an `undockend` listener before launching and resolves
  `ended` on it; the browser's DOMException names (NotAllowedError, NotSupportedError,
  SecurityError, InvalidStateError, OperationError) map onto the four contract names. The
  fallback path is unchanged (`detached === true`, `ended` immediate).
- README: vendoring note — `inline3d-mode-switch.js` is a static dependency of `inline3d.js`.

## 1.5.0 — 2026-09-06

### Added

- **The 2D↔3D switch is EASED, and every page gets it for free.** 1.4.0 made the panel's mode a
  page-facing control and collapsed the stereo rig the moment a 1-view mode went active — correct,
  and a snap. The transition now ramps: a **page-initiated** switch walks every window's
  `ipdFactor`/`parallaxFactor` between 0 and what the page asked for over **180 ms**, **smoothstep**
  (Hermite `3t^2 - 2t^3`) — the defaults the native DisplayXR apps configure, because this is a port
  of the sequencer they already use (`dxr::ModeSwitch`, displayxr-common) rather than a second
  design. New dependency-free module `js/inline3d-mode-switch.js` holds the state machine;
  `test/mode-switch.test.mjs` mirrors the C++ smoke test case for case. *(core tier — additive)*

- **The ORDER is the feature, and it is asymmetric.** Going flat (a `viewCount === 1` target) ramps
  the disparity **out first** and forwards the mode request only when it lands, so the panel flips
  on already-flat content instead of snapping a stereo image flat. Coming back (a 2-view target)
  forwards the request **first** and eases the disparity in **only once the panel REPORTS 3D** —
  ramping up any earlier would put stereo on a still-flat panel, which is the blurry double image
  the whole mode API exists to make unreachable. A hand-rolled tween gets exactly this wrong.

- **`createInline3D({ modeSwitch: { durationMs, easing, enabled } })`** — `durationMs` default
  `180` (`0` keeps the ordering and lands in one frame), `easing` default `'smoothstep'` (also
  `'linear'`, `'easeoutcubic'`; an unknown name warns once and falls back), `enabled: false`
  restores 1.4.0's snap exactly. **`wall.modeSwitch`** is the read-only live state
  `{active, factor}` for a page that wants to move its own 2D chrome alongside the panel. The SDK
  adds **no UI** — which key or button toggles the display stays the page's call.
  *(core tier — additive)*

- **What a page can feel, spelled out.** The restore is to the **configured** steady factors (each
  window's own rig, never a hardcoded 1) and the ramp is a **copy** on the way to the layer, so the
  1.4.0 guarantees hold unchanged: a per-frame `setViewRig` loop cannot walk the page out of 2D,
  and a lazy tile that rebuilds mid-transition comes back at the current factor. The ramp is driven
  by **wall-clock dt** from the session's frame loop (never frame counts, so it lasts the same at
  30 fps and 144 fps), with a timer fallback so a held request still lands when frames stop.
  Reversing mid-flight retargets from the disparity **in force** — the first press never snaps —
  and a reversed going-flat switch **never fires**: nothing is asked of the display at all.

### Changed

- **`requestRenderingMode(i)` / `setStereoEnabled(false)` for a 1-view target now resolve when the
  request has been FORWARDED**, i.e. after the ramp (~`durationMs`), not on the call. They reject
  as before if the browser refuses — and a refusal ramps the disparity back **up**, because a
  refused switch must leave the page in 3D rather than flat. One new failure: a request dropped by
  a reversal before it ever fired rejects with an `Error` named **`superseded`**. Nothing changes
  for a page that only awaits the promise it already awaited; `{ enabled: false }` restores the old
  timing. *(core tier — behaviour change, opt-out)*

- A mode change the page did **not** request (another tab, the shell, a page that opens with the
  panel already flat) still **snaps** — there is nothing to ramp from, and the reported state stays
  the sole authority for the rig. `wall.stereoCollapsed` continues to mean what the display last
  **reported**, never what is mid-ramp.

## 1.4.0 — 2026-09-06

### Added

- **Display modes — the page can read what the panel IS, and ask it to change.** Until now a page
  could describe its own framing (a view rig) but knew nothing about the display it was framing
  *for*: not its size in metres, not its pixel count, not which of the runtime's rendering modes it
  was in, and it had no way to ask for a different one. Three pass-throughs close that:
  **`getDisplayInfo()`** (physical size, pixel size, recommended view scale; `null` where there is
  no glasses-free display), **`getRenderingModes()`** (every mode the runtime can put the display
  in — view count, tile grid, per-view pixels, `hardwareDisplay3D`, `isActive`, `isRequestable`)
  and **`requestRenderingMode(i)`**. They sit on the **`createInline3D()` result** — the panel is
  the document's, not a tile's — and under the same names on every tile handle, routed to whichever
  window currently holds a live layer. Gate the group with
  **`inline3dDisplayModesSupported()`**, which requires all three methods on
  `XRDisplayLayer.prototype` — a browser shipping half the set is one mid-implementation, and
  calling it supported would surface as a `not a function` inside a click handler.
  *(core tier — additive)*

- **The 2D/3D hardware state is a consequence of the mode, not a control.** There is deliberately
  **no page-facing request** for it. Asking for a mode with `viewCount === 1` puts the panel in its
  2D state and the browser reports that mode active — the runtime carries on weaving the same fixed
  two-view atlas — and asking for the 2-view mode puts it back. Tying the two together makes the
  one bad state (a flat panel showing a stereo atlas, i.e. a blurry double image rather than 2D)
  unreachable. **`requestDisplayMode('2d'|'3d')` is gone**, and so is every mention of a "lens".

- **The SDK collapses the stereo rig automatically.** When a 1-view mode goes **active** every
  window's `ipdFactor`/`parallaxFactor` is pushed to 0 (both eyes render from one place), and a
  2-view mode going active restores them. This is driven by the `renderingmodechange` event — plus
  the first `getRenderingModes()` read, so a page that OPENS with the panel already flat is
  collapsed too — and **not** by the request. So it happens however the mode changed (this page,
  another one, the shell), the page's own render loop is untouched, and **a refused request changes
  nothing in either direction**, which is now structural rather than a rollback.

  **The restore is exact, and that is a design property, not luck.** The flattening is a *copy*
  pushed at the layer — a page driving a rig every frame reuses one descriptor object, so zeroing
  it in place would write the flattening into the page's own state and the restore would restore
  0. So each window keeps what the page asked for, untouched, and the flat rig is derived on the
  way out. That latch also means a per-frame `setViewRig` loop cannot walk the page out of 2D, a
  lazy tile that scrolls away and rebuilds its layer comes back flat rather than in 3D, and a
  window that never set a rig at all is flattened (and restored) via the exact rig equivalent of
  its `virtualDisplayHeight`. *(core tier — additive)*

- **`setStereoEnabled(bool)` is now SUGAR, and only sugar** — `false` requests the first mode with
  `viewCount === 1 && isRequestable`, `true` the first with `viewCount === 2 && isRequestable`. It
  touches neither the hardware state (nothing can) nor the rig (the event does that). It rejects
  rather than inventing a mode when the panel lists none. *(core tier — behaviour change on an
  unreleased API)*

- **`on(type, cb)` / `off(type, cb)`** — the two events, which fire on the **XRSession** and not on
  the layer, re-emitted on the wall and on every handle: `renderingmodechange`
  `{type, modeIndex, viewCount, mode, detail}` and `hardwaredisplaystatechange`
  `{type, state:'2d'|'3d', detail}`. `on` returns an unsubscribe function;
  **`onDisplayModeChange(cb)`** remains as the both-events-one-callback shape.
  `wall.hardwareDisplayState`, `wall.activeMode` and `wall.stereoCollapsed` expose the last
  **reported** state — never the last requested one. *(core tier — additive)*

- **Undock — lift a window's asset into a floating native viewer over the desktop.**
  **`wall.undock`** is `{model, splat}` on a browser with `XRDisplayLayer.undock` and **`null`** on
  one without (plain Chrome, or an older DisplayXR browser) — that null is what a page branches on;
  **`wall.refreshUndock()`** re-reads it, **`inline3dUndockSupported()`** is the sync probe. The
  action is **`await undock(element, {src, type, env?, pose?, margin?, title?})`** (new module
  `js/inline3d-undock.js`, re-exported from the main entry): API-first through `layer.undock()`,
  falling back to the `displayxr-view:` OS protocol (hidden-iframe navigation, Chrome's one-time
  "Open DisplayXR…?" prompt) where the layer method is absent. **Call it synchronously inside the
  click** — both paths need the transient activation. Resolves to `{ended, viewer, detached}`;
  rejects with an Error named `not-installed` | `src-not-allowed` | `no-activation` | `busy`.
  *(core tier — additive)*

- **[`samples/display-modes/`](samples/display-modes/)** — the whole surface on one page: the
  `getDisplayInfo()` fields, the `getRenderingModes()` table with the active row marked, a request
  button on every requestable row (`viewCount` 1 **or** 2) and the rows needing more than two views
  greyed with the reason, one `setStereoEnabled` convenience button, a **read-only** hardware
  display state badge fed by the event, and a live event log. Every action prints a greppable
  `[display-modes] …` line so a harness can drive it from the console.

### Notes

- **Advisory scales.** `viewScaleX/Y` and `recommendedViewScaleX/Y` are what the runtime would like
  the per-view resolution to be. The browser cannot resize a page's canvas, so nothing applies them
  for you — a page honours them by sizing its own backing store. Ignoring them costs sharpness or
  fill rate, never correctness.
- **The browser is fixed at two views.** No view synthesis exists anywhere in this stack, so a mode
  needing MORE than two is listed (the panel really can do it) and refused. Show those rows; mark
  them. A **one**-view mode is requestable — the browser still submits two views and the runtime
  still weaves them; it is the panel that goes flat.

## 1.3.0 — 2026-09-04

### Added

- **View rigs — the page can hand the runtime its own CAMERA, not just a virtual-display height.**
  Every inline-3D frame is located against a *view rig*, and until now there was exactly one: a
  display rig with an identity pose whose only knob was `virtualDisplayHeight`. That is the right
  model for a portal — the canvas is a window onto a scene authored to fit it — and the wrong one
  for a scene that owns a camera. An orbit, a walkthrough, a game has a pose and a field of view
  already; it does not want to be told where the eyes are, it wants its own frustum perturbed by
  them. That could not be expressed at all, so those pages either fought the display rig or
  re-derived stereo themselves.

  `handle.setViewRig(rig)` and `addScene`'s `viewRig` option send the whole descriptor:
  `{type:'display'|'camera', position, orientation, virtualDisplayHeight, ipdFactor,
  parallaxFactor, perspectiveFactor, convergenceDiopters, verticalFov, metersToVirtual}`. A rig
  applies per-locate, so animating one is just sending new values each frame — nothing to tween,
  nothing to tear down. **No projection math lands in the SDK**: it fills in a descriptor and the
  off-axis (Kooima) frustum stays in the runtime, which is the same code the native apps consume.
  *(core tier — additive)*

- **`inline3dViewRigSupported()`**, and a fallback that actually falls back. The gate reads a
  capability (`XRDisplayLayer.prototype.setViewRig` being present), never a version or UA string.
  Without it `setViewRig()` warns once and returns `false` while the window keeps weaving — so a
  page that merely wants the extra control where it exists can call it unconditionally. And a
  `viewRig` is only put in the layer init on a browser that *has* rigs: an older one would take
  the init, find no member it recognised, and drop to its **own** default height, so passing a
  camera rig alongside a `virtualDisplayHeight` now genuinely names the older browser's framing.
  *(core tier — additive)*

- **`cameraRigFromCamera(THREE, camera, opts)` and `displayRig(opts)`** in
  `@displayxr/inline3d/three` — descriptor builders, both accepting an `out` object so a per-frame
  call allocates nothing. `cameraRigFromCamera` decomposes the pose from `matrixWorld` rather than
  reading `.position`/`.quaternion` (those are local, and an app camera parented under a dolly —
  the usual way to build an orbit — would otherwise report a pose in the wrong space), converts
  three's degrees to the descriptor's radians, and turns a convergence *distance* into diopters so
  "infinity" is a finite `0`. *(core tier — additive)*

- **`EyeCamera.setLocalFromView(view)` / `setLocalFromMatrices(proj, transform)`, for the attach
  pattern.** The browser locates views **before** the page's rAF, so a rig set during frame N
  drives the views delivered in frame N+1. On a slider that is invisible; on a camera moving under
  the pointer it reads as a soft, swimming misalignment. The fix is not prediction: send an
  identity-posed camera rig and parent the eye cameras under the app camera, and three's scene
  graph composes *this* frame's world pose with no lag. These setters write `camera.matrix` and
  leave `matrixWorld` to three's traversal, which is the whole of it — a scene-graph parent, not
  projection math. `setFromView` (world) is unchanged. *(core tier — additive)*

- **`samples/camera-rig/`** — an orbiting scene on a camera rig, with sliders for FOV, convergence
  and distance, an `attach` toggle, a live comfort readout, and `C` to cut between the camera rig
  and a display rig framed to match it at the home angle. `samples/hello-cube/?debug` gains the
  display rig's knobs; `samples/windows/`'s live scene tile moves to a camera rig in the attach
  pattern. The comfort rule the readout prints is the runtime's own
  (`ipdFactor × metersToVirtual × convergenceDiopters × N`, N ≈ 0.5 m): at 1 the viewer's eyes are
  parallel on infinitely far content and past it they diverge. The SDK documents it and never
  enforces it — the runtime clamps its own inputs, once, with a warning.

### Docs

- **[`docs/porting-three-js-apps.md`](docs/porting-three-js-apps.md) — porting an existing three.js
  app (WebXR or plain) to inline 3D.** The rig work above closed the gap that made this guide
  possible: an app that owns a camera can now hand it over, so "port your WebXR app" stops meaning
  "re-author it as a portal". The guide is the WebXR→inline-3d mapping table (what each of
  `isSessionSupported`, `renderer.xr`, `setAnimationLoop`, `XRWebGLLayer`, reference spaces,
  offset-reference-space locomotion, `ArrayCamera`, controllers and `updateRenderState` becomes, and
  why), the whole render loop with validate-before-clear and last-good replay, the Spark
  double-sort, DOM UI over a woven canvas, picking, a hardware checklist, and a 24-item pitfalls
  register. Linked from the README and from the top of the authoring guide.

## 1.2.1 — 2026-08-25

### Fixed

- **`./viewer` wheel zoom is proportional and eased.** It scaled by the delta's SIGN only — a flat
  8% step per wheel event — which is about right for one mouse notch and badly wrong for a
  trackpad, where a single two-finger flick emits dozens of small events. Measured: a 20-event
  flick reached **5.3x** and a longer swipe hit the 6x clamp, on gestures the user reads as gentle.

  The handler now scales by magnitude, normalises `deltaMode` (Chrome reports pixels; Firefox
  reports LINES for a mouse wheel, so identical hardware was ~2x more sensitive in one browser),
  clamps per event against OS pointer-acceleration spikes, and applies the zoom as `exp()` so equal
  deltas give equal ratios in both directions — `1 + d` and `1 - d` are not inverses, and the
  asymmetry was felt as zooming out being weaker than zooming in. Zoom then eases toward its target
  on the same damping curve yaw and pitch already used, so a notch glides instead of stepping.

  Same gestures after: trackpad flick **1.13x**, mouse 3 notches **1.35x**, and Chrome and Firefox
  now agree per notch. *(preview tier — no API change)*

## 1.2.0 — 2026-08-20

### Added

- **`./model` lights meshes with an image-based environment by default (`environment: 'room'`).**
  The previous default, `studio`, is three punctual lights and nothing else. A punctual light
  contributes a specular highlight but does not fill a metallic BRDF, so a `metalness: 1` surface
  sampled an empty environment and resolved to **black** — chrome rendering as a dark disc, glass
  lenses as opaque holes. The failure reads as a corrupt asset rather than a lighting choice, and
  it cost real debugging time: two perfectly good models were discarded as broken before the cause
  was found.

  `environment` now takes `'room' | 'studio' | 'none'` and defaults to `'room'`, which bakes a
  PMREM from three's procedural `RoomEnvironment` — generated in memory, so this buys IBL with no
  HDRI to fetch and keeps an offline or kiosk build free of a CDN in its critical path. `'studio'`
  remains for wholly dielectric matte content, and an explicit `envMap` still overrides both. Only
  meshes are affected: splats carry their own baked radiance and never enter this path.

  **This moves your pixels.** Metal and glass gain reflections they should always have had, and
  dielectric surfaces pick up a softer ambient. Pass `environment: 'studio'` to keep 1.1.1's look.
  *(preview tier — changed default)*

- **`./model` loads compressed glTF — Draco, meshopt and KTX2/Basis.** `addModel()` resolved
  `GLTFLoader` and called a bare `new Loader().loadAsync(src)`, so any asset carrying a compression
  extension threw outright: `"No DRACOLoader instance provided."` for
  `KHR_draco_mesh_compression`, `"setMeshoptDecoder must be called before loading compressed
  files"` for `EXT_meshopt_compression`, and a failed texture for `KHR_texture_basisu`. These are
  hard failures, not degraded loads, and Draco is close to universal in catalogue GLBs — so the
  module's own premise, that a retailer's existing glTF renders unchanged, was false for most real
  files.

  `addModel` now reads the asset's `extensionsUsed` / `extensionsRequired` **before** parsing and
  attaches exactly the decoders it declares. The inspection is a single `fetch` whose bytes go
  straight to `loader.parse()`, so it replaces the loader's own request rather than adding one, and
  an asset that declares no compression imports nothing, constructs nothing and costs exactly what
  it did in 1.1.1 (measured: zero decoder requests, one request for the asset). Decoders are shared
  across tiles and ref-counted by configuration, so a grid of twelve products stands up one Draco
  worker pool and one tile's `remove()` cannot tear down the pool the other eleven are decoding on.
  *(preview tier — additive)*

- **`decoderPath`, and the reason it is not a CDN.** three ships the Draco decoder and the Basis
  transcoder as *runtime* files that `DRACOLoader` / `KTX2Loader` fetch at decode time, so
  something has to say where they are. The default is **your own origin** —
  `{draco:'/draco/', basis:'/basis/'}`, the layout `cp -r node_modules/three/examples/jsm/libs/…`
  produces — and there is deliberately **no CDN fallback**: pages built on this SDK include offline
  kiosk builds, and a default that reached for `cdn.jsdelivr.net` the first time someone opened a
  compressed product would make the page's offline story depend on one asset's compression setting.
  A string is a parent directory holding both; an object overrides either key.
  `EXT_meshopt_compression` needs nothing served — its decoder is pure JS. *(preview tier —
  additive)*

- **`DRACOLoader` / `KTX2Loader` / `meshoptDecoder` injection**, mirroring the existing
  `GLTFLoader` escape. A **class** is constructed for you and pointed at `decoderPath`; an
  **instance** is used exactly as you configured it and its decoder path is left alone — rewriting
  it would defeat the one thing people inject for. `KTX2Loader.detectSupport()` is called for you
  with the tile's own `WebGLRenderer` (`SceneViewer` owns it, and it exists synchronously by the
  time the asset lands), and re-called per tile on a shared instance. *(preview tier — additive)*

- **A failure message aimed at the page author.** A missing or mis-served decoder rejects
  `handle.ready` with an error naming the **glTF extension**, the **option that fixes it** and the
  **path it actually looked in** — plus `err.gltfExtension` / `err.decoder` for programmatic
  handling. three's own message names a class the page never mentions and says nothing about the
  two things that resolve it. The 404 case reads: *needs the "KHR_draco_mesh_compression" decoder
  (Draco mesh compression) and it could not be used … Currently looking in "/draco/" — check that
  it is actually served … Underlying error: fetch for ".../draco_wasm_wrapper.js" responded with
  404*. *(preview tier — additive)*

- **KTX2's silent failure is now loud.** `GLTFLoader` swallows a texture-load rejection, so a
  mis-served Basis transcoder resolved a model with **zero textures and no error** — seven
  compressed textures became none and `ready` resolved (measured on three r180). `addModel` now
  loads the transcoder eagerly via `KTX2Loader.init()` once an asset declares
  `KHR_texture_basisu`, which converts that into the named rejection above. *(preview tier)*

- **`samples/model/` gains a Draco tile**, with three's Draco decoder served out of this repo at
  `vendor/draco/` and the sample passing `decoderPath` — because the site is hosted under a path
  prefix, which is exactly the case where the absolute default 404s. The tile is the same
  `addModel` call as the others; only the asset differs. Duck (CC0, Khronos glTF-Sample-Assets).

### Fixed

- **`remove()` releases compressed textures.** `disposeTree` disposed geometries and materials but
  not the materials' texture maps, which is real GPU memory as soon as KTX2 is in play and a
  catalogue churns through it. *(preview tier)*

## 1.1.1 — 2026-08-20

### Fixed

- **`./viewer` validates a frame before it clears the canvas — the dark blink under GPU load
  (web#12).** `SceneViewer.onFrame` cleared unconditionally and then rendered whatever it could.
  Under load the session hands the callback a **short view list** — one view, or none, a per-frame
  mono fallback — and the old loop turned that into a cleared buffer with a single origin-camera
  view drawn into it whose content is entirely near-plane-clipped: a fully transparent
  side-by-side buffer, i.e. **one dark woven tile**. The blink was the viewer's, not the weave's;
  it was reported as a compositor fault (glTF and splat tiles blinking on a busy box) with the
  whole submit/match path provably healthy.

  Now every disqualifying condition — a short view list, a `null` or degenerate
  `layer.getViewport(view)`, a disposed viewer — is checked **while the canvas still holds the
  last good image**, and only a frame that will draw is allowed to clear. A frame that cannot
  draw **replays the last good one** from per-eye `Float32Array(16)` copies of
  `projectionMatrix` / `transform.matrix` plus the viewport rects (copies, because an `XRView` is
  valid only inside its own frame callback), rather than skipping the commit — the SDK's
  every-frame-repaint invariant is real, and an un-redrawn canvas can drop out of the aggregated
  frame and leave the weave reading a stale sub-rect. A one-frame-stale eye pose is
  imperceptible; a black frame and a smear are not. Before the first good frame there is nothing
  to replay, and the frame simply returns without clearing.

  **This changes pixels only on frames that were previously black.** A frame that passed
  validation renders byte-for-byte as it did in 1.1.0 — same clear, same viewports, same
  matrices, same order. *(preview tier)*

- **A no-op resize no longer blanks the tile (web#12).** `renderer.setSize()` writes
  `canvas.width`/`canvas.height` unconditionally, and writing either — *including the same value*
  — reallocates and clears the drawing buffer. `ResizeObserver` fires on things that leave the
  buffer's dimensions exactly where they were (a sub-pixel reflow, a scrollbar coming and going, a
  sibling settling), and its callback runs after rAF and before paint, so each one committed a
  black frame with nothing on the way to repaint it. `_resize` now compares against
  `renderer.domElement.width/height` and returns early when nothing moved; a real change resizes
  and then **immediately** re-renders from the replay cache (rects scaled to the new buffer), so
  the cleared store never reaches the compositor. Observer bursts coalesce to one animation frame,
  matching what the core already does for its own windows. *(preview tier)*

- **`SceneViewer` without `useEyeCamera()` says so instead of rendering nothing.** With no
  `./three` glue the 3D path had no eye camera, so it cleared and drew nothing every frame,
  forever, in silence — and this module's own header example omitted the call, making the failure
  reachable by copy-paste. It now warns once and renders the **mono camera** into both eye
  viewports (flat, but visible), and the example passes `EyeCamera`. `./splat` and `./model` were
  never affected — they supply the glue for you. *(preview tier)*

### Added

- **`EyeCamera.setFromMatrices(projectionMatrix, transformMatrix)`** — the same two matrices an
  `XRView` carries, handed over separately, for re-drawing a frame you have already drawn.
  `setFromView` is now a one-line forward to it, so a replay path can never drift from the live
  one. *(core tier — additive)*
- **`handle.stats()` → `{ frames, monoFrames }`** on the handle every `add*()` returns. For scene
  windows, `monoFrames` counts the deliveries that carried fewer than two views — the
  load-induced fallback that used to be invisible from the page, since nothing throws and nothing
  logs. A rising ratio is the machine telling you the session is degrading before it becomes a bug
  report about "blinking"; one throttled `console.debug` (the first, then 1-in-300) names the
  rate. The core's own contract is unchanged: the view list is passed to `onFrame` exactly as
  reported, filtered by nothing and synthesised from nothing. *(core tier — additive)*
- **Unit tests.** `test/*.test.mjs` under `node --test`, with the DOM and three.js stubbed by
  hand (`test/stubs.mjs`) so the test run needs no dependency either. They pin the rules above:
  zero `clear()` calls for an empty view list, a one-eye list, a null viewport and a missing
  layer; a replay that renders the cached matrices and survives the UA recycling the views it
  cached from; no `setSize` on a no-op resize; an immediate repaint after a real one. 13 of the
  15 fail against 1.1.0. Wired into CI as a second job.

## 1.1.0 — 2026-08-19

### Added

- **`inline3dOcclusionByDrawOrder()` — and the whole overlay-exclusion machinery turns itself off
  where it's true.** The browser's Phase-2 compositor path composites ANY 2D content over woven
  tiles per-pixel by draw order: a header, a badge, a dropdown, a translucent scrim, even a
  full-tile plate occludes a tile with nothing declared. On such a browser this SDK stops working
  around it — no auto-chrome DOM scan (a `querySelectorAll` + `getComputedStyle` sweep at every
  layer activation), no `MutationObserver` per live tile for `data-inline3d-overlay`, and no
  `will-change: transform` promotions written onto the page's own elements. `exclude()`,
  `addGlobalOverlay()` and their `remove`/`unexclude` pairs still accept and store their argument
  and simply do nothing, so ONE page runs unchanged on both browser generations; one
  `console.info` says so the first time a page calls one.

  The probe is a **capability, not a version**: the browser change is compositor-side and leaves
  the JS API untouched, so `excludeElement` is present on both generations and only its effect
  differs — its presence cannot tell them apart, and neither can `inline3dOverlaySupported()`,
  whose question ("does 2D on a tile composite as crisp 2D?") is true on both. The gate is a
  readonly capability flag the browser exposes on `XRDisplayLayer` —
  `typeof XRDisplayLayer.occlusionByDrawOrder === 'boolean' ? XRDisplayLayer.occlusionByDrawOrder : …`,
  falling back to the same-named per-layer attribute read off the first live layer if that is the
  shape it lands in. **DisplayXR Browser 0.1.11 is the first build to expose it**, so on 0.1.11 and
  newer this release stands the machinery down; on 0.1.10 and earlier the legacy path runs, byte for
  byte as in 1.0 — verified by replaying one page against both SDK builds and diffing every
  exclusion call, promotion, warning and registration. A user-agent or version gate was rejected: a
  page pins an SDK for years, and a version string cannot describe a compositor behaviour that is
  switch-gated — which is also why the flag reads `false` on a 0.1.11 launched with
  `--disable-inline-3d-occlusion`, and the SDK correctly resumes the legacy path there.

  Note what the *obvious* probe would have done.
  `!!XRDisplayLayer.prototype.occlusionByDrawOrder` **throws** — a Blink IDL attribute getter
  raises `TypeError: Illegal invocation` when its receiver is the prototype rather than an
  instance — so the natural one-liner would have failed on precisely the browser it was looking
  for. Presence is therefore probed with `in` (which calls no getter) and every value read has a
  legal receiver: the interface object, or a real layer.

  Effects on an element that overlaps a tile remain the exception on both generations: a
  `backdrop-filter` (a function of what is behind it, and what is behind it is the woven buffer),
  and — new small print for the Phase-2 path — a pixel-moving `filter`, a non-normal blend mode or
  a 3D sorting context, none of which draw as the plain quad the split can lift. Plain chrome is
  unaffected. *(core tier — additive: one new helper, no behaviour change on current browsers. The
  exclusion APIs are deprecated-but-covered; see the stability policy.)*

- **`./viewer`, `./splat` and `./model` are now published exports.** 1.0.0 shipped `exports` for
  `.` and `./three` only, so `import { addSplat } from '@displayxr/inline3d/splat'` failed on an
  npm install even though the modules existed in the repo — vendoring the files was the only way to
  use a splat or a mesh tile. Additive, so nothing in 1.0.0 changes.
  *(preview tier — see the stability policy before depending on their option shapes)*
- `boundsFromPositions` takes `expand` (default 2.5), the width of the outlier-rejection window in
  core extents. `expand: 0` restores the 1.0-era percentile-only box. *(preview)*
- `addSplat` checks `THREE.REVISION` and throws a named error when three is older than 0.180,
  Spark's floor. npm cannot express a peer range per export, so the manifest states the
  package-wide `>=0.150` and an install on 0.16x succeeds; the failure used to surface from inside
  a Spark worker as something unrelated to versions. *(preview)*
- **A live window now tracks its own box and `devicePixelRatio`.** `addImage`/`addVideo` windows
  get a `ResizeObserver` while active, plus a `(resolution: Ndppx)` media query for the changes a
  `ResizeObserver` cannot see (browser zoom, a drag to a different-scale monitor); the
  side-by-side buffer is re-derived and repainted on the next animation frame. `addScene`
  canvases and windows given an explicit `{ width, height }` are box-independent and untouched.
  *(core tier — additive; no API change)*
- **Creating a second manager while one is live warns.** The browser's element-rect channel is a
  whole-widget setter, so two live sessions in one document overwrite each other's rect list
  every frame and neither one's tiles hold still. One `console.warn` says so; nothing is refused,
  because a route change that closes one manager and opens the next is the normal case.
  *(core tier)*
- **A full-tile overlay is refused with an explanation instead of destroying the tile.** The
  browser matches an excluded element to a composited quad by ≥70% area overlap, so a plate
  congruent with its own canvas matches the **canvas** — which then leaves the weave input and
  presents its raw side-by-side buffer. Both the imperative `exclude()` and the
  `data-inline3d-overlay` scan now measure mutual overlap and skip such an element. The test is
  mutual, so page-global chrome that fully covers a small tile is unaffected. Make the overlay a
  partial region of the tile, or page chrome via `addGlobalOverlay()`. *(core tier)*

### Changed — this moves existing pixels

- **A splat's framing changes: subjects that were 10–15% too large now render smaller.**
  `boundsFromPositions` returned a percentile-trimmed box as the subject's extent. Trimming is
  essential on captured content — one floater a hundred metres out and the subject is a speck — but
  the tail it drops on a DENSE subject is that subject's own outer shell, so the box came back
  small and the fit faithfully turned that into a subject overflowing its tile. A uniform cube of
  20k points measured 0.899 of its real size with no outliers present at all.

  Percentiles now bound a rejection window and the returned extent is the true min/max inside it;
  the same cube measures 1.000 and the floater is still rejected. Measured across seven scanned
  products, rendered silhouettes went from 0.849–0.980 of the tile to 0.739–0.880, against 0.856
  for the `./model` path whose `Box3` bounds were always exact.

  If a page compensated for the old behaviour with a reduced `margin`, remove that compensation.
  *(preview tier — `./viewer`, and `./splat` through it. `./model` is unaffected: its bounds were
  never percentile-based.)*

### Fixed

- **Back-navigation left ghost 3D windows woven over the next page.** A window's rect reaches the
  compositor from the session's own animation frames, and the only way to clear a rect is to push
  a list without it — so a page frozen into the bfcache mid-loop leaves its last list standing and
  its tiles keep weaving over whatever is on screen now (context:
  [displayxr-browser#87](https://github.com/DisplayXR/displayxr-browser/issues/87)). Every live
  window is now released on `pagehide` (and `freeze`, for a tab frozen without one) while frames
  still run, so the outgoing frames report an empty list, and re-armed on `pageshow`/`resume`
  through the existing lazy logic — re-observing re-delivers the current intersection state, so a
  tile scrolled away before leaving stays dark. Page chrome is rescanned on restore. *(core tier)*
- **A restored page could come back alive but never paint.** A bfcache restore can hand back a
  session whose pending animation frame never arrives, leaving the manager nominally running with
  a dead loop. A persisted `pageshow` now gives it a second to prove otherwise and then starts a
  fresh loop; loops carry an id and only the current one re-arms, so a stalled predecessor cannot
  double the loop if it later fires. *(core tier)*
- `addSplat` threw a `ReferenceError` on the **URL path** — every ordinary page — because the
  loader assigned `out.mesh` before `const out` was initialised. An async body runs synchronously
  to its first `await`, and the URL path has none. The throw escaped into `ready` *after* the mesh
  had joined the scene, so the splat rendered at raw model scale and never got framed: the symptom
  was "the fit is wrong" when the fit had never run. The Blob path awaited `arrayBuffer()` and so
  was unaffected, which is how it survived a commit about the bytes path. *(preview)*
- A rejected splat load now detaches its mesh, so a failed tile is empty as documented rather than
  an unframed subject spilling out of the window under the caller's error state. *(preview)*
- `addSplat` warns when no usable bounds could be measured, instead of silently drawing at model
  scale. *(preview)*

## 1.0.0 — 2026-07-20

First published release. Freezes the imperative authoring API — `createInline3D`, the `Inline3D`
manager (`addImage` / `addVideo` / `addScene`, global overlays), the `TileHandle`, the detection
helpers, the `data-inline3d-overlay` contract, and the side-by-side buffer contract — as the
supported surface for 1.x. Exports `.` and `./three`.
