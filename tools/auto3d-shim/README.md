# auto-3D for existing three.js, PlayCanvas and Babylon.js pages, and WebGL2 pages at the GL level (prototype)

Turns an ordinary, already-published three.js, PlayCanvas or Babylon.js page into a woven glasses-free-3D
window in the DisplayXR Browser, **with no change to the page**: no SDK import, no WebXR, no source
edit. It is a prototype for measuring coverage on real sites, in the same spirit as
`tools/immersive-shim/` (which does the same for WebXR `immersive-vr` pages). It is not a product
and must not ship as one. How it would fold into the browser: [`docs/proposals/auto3d-browser-integration.md`](../../docs/proposals/auto3d-browser-integration.md).

## Architecture: a sentinel, one core, one adapter per engine

The sources are **part files**, each one top-level `function dxr…`, and `build.mjs` (Node, no
dependencies, no bundler: concatenation plus a version stamp) assembles them into `dist/`:

```
dist/auto3d-sentinel.js   (function (cfg, cap) { sentinel.js ... return dxrSentinel(cfg, cap); })
dist/auto3d-core.js       (function (cfg, cap, S) { core.js surface.js guard.js chip.js dev.js
                            three-adapter.js playcanvas-adapter.js babylon-adapter.js gl-tap.js globe-adapter.js gl-adapter.js
                            ... return dxrCore(cfg, cap, S); })
dist/auto3d-dev.js        (() => { host-dev.js sentinel.js  const CORE = function (cfg, cap, S) {…};
                            dxrSentinel(dxrDevHost(() => CORE)…) })()   <- manifest.json (dev extension)
VENDOR.json               { name, version, sourceCommit, sourceSha256, files: { <f>: { bytes, sha256 } } }
```

The browser vendors `dist/auto3d-sentinel.js` + `dist/auto3d-core.js` **verbatim** and checks them
against `VENDOR.json`: fix here, `node build.mjs`, re-vendor. `node build.mjs --check` fails when the
committed `dist/` is not what the sources build to. `sourceCommit` in `VENDOR.json` is the commit the build ran
on, usually a PR branch, so after a squash or rebase merge it is often not on main.
`sourceSha256` is the identity. When re-vendoring, record the commit
`node build.mjs --locate` prints: the commit on `origin/main` whose sources hash to it. The two product files are **expressions**: the
host evaluates the sentinel in the page's main world at document start and calls it with a frozen
`cfg` and a capability object `cap`; the sentinel asks `cap.loadCore()` for the core. Parts hand
each other plain function arguments inside one lexical scope; nothing is put on `window` except a
value-only double-injection marker, `window[Symbol.for('dxr.auto3d')] = true` (the first injector
wins: the dev extension, or the browser's).

```
cfg = { decision: 'allow'|'offer'|'block', depths: { camera, display } (0.02..1), rig: 'camera'|'display',
        convScale (0.05..20, 1 = automatic), dev, engines: { three, playcanvas, babylon, globe, gl }, test }   // frozen
        // engines: an engine set to false is never detected; a missing key means on
cap = { loadCore() -> function, save({ decision?, depths?, rig?, convScale? }), report({ status, engine?, reason? }) }
      // report: 'live' | 'converting' | 'standdown' | 'optout' | 'guard' | 'offer' | 'off' | 'flat' | 'idle' — transitions only
```

**What a page can see of us.** Before an engine is found, exactly four things (five on a page with a WebGL2 context: item 5) (the sentinel's
header has the details; `test/cases/sentinel.mjs` `s-cost` checks them on a 2,000-element page with
no engine: no other window key, no other prototype descriptor, no timer, `'pc' in window` false):

1. `window.__THREE_DEVTOOLS__`, a non-enumerable accessor holding an `EventTarget`;
2. `HTMLCanvasElement.prototype.getContext`, wrapped (the only prototype change);
3. `navigator.xr.requestSession`, wrapped;
4. an own, non-enumerable `id` accessor on armed `<canvas>` elements (plus, for the rest of a task
   in which one was read, a one-shot setter for that id on `Object.prototype`), and, for the rest of
   a task in which a Babylon engine created its WebGL (WebGPU) context, a one-shot non-enumerable
   `_gl` (`_context`) setter on `Object.prototype` (the Babylon.js constructor trap, v0.7.0; gone at the
   next microtask checkpoint; since v0.7.1 armed only by a getContext that looks like Babylon's, so
   never on a page without Babylon).

5. (v0.9.0, the bare-WebGL routes, `cfg.engines.gl` / `cfg.engines.globe` not false) on each **WebGL2** context,
   from its creation: ONE set of own-property wrappers for every call that changes state (`GL_HOOKS` and the rest;
   not queries, object creation / deletion, shader compilation or pixel uploads: `GL_NO_REC`), which only forward
   until a route attaches to them (`rec.slot`, `rec.tap`); and, on every `webgl` / `webgl2` context (at most 8), one 2 s
   check timer (re-armed every 2 s while its canvas is small or detached, at most 30 times) that hands the context to
   the core's bare-WebGL arbiter. The wrappers come off when an engine adapter claims the canvas or nothing takes it.
   This replaces v0.8.4's one-shot 3 s globe look (`RAW_LOOK_MS`).

Plus one `MutationObserver` on the document (not page-visible; it arms `<canvas>` elements as they are
added, see R1 below) until an app is found or the first mutation after load + 10 s.

Plus the value-only symbol marker. After an engine is found the core adds what converting needs:

5. per-instance wrappers on the renderer / app (three.js `render` / `setSize` / getters, plus
   `Object3D.prototype.lookAt` wrapped when the first Scene is announced; PlayCanvas
   `GraphNode.prototype.lookAt` and the camera's `xrViews`; Babylon.js observers on each scene
   (`onBeforeRender`, `onAfterRender`, `onActiveCameraChanged`, `onDispose`), the scene's own
   `addCamera`, the scene's `postProcessManager._finalizeFrame`, `TargetCamera.prototype.setTarget`,
   two `dxrEyePass*` shaders in the engine's shader store, and while converted the page camera's
   `cameraRigMode` / `_rigCameras`, two eye cameras in `scene.cameras`, two eye-target post-processes in
   `scene.postProcesses`, and the engine's hardware scaling level while the store is rescaled), and the
   canvas `width` / `height` virtualisation while converted (three.js, and a PlayCanvas page that writes them);
6. during a switch, for ~1.2 s: the cover `<img>` inserted as a **sibling** of the canvas, and the
   canvas's inline `will-change` / `transform` (risk R7: layout-visible while they last);
7. the **chip host**: one element on `<html>` carrying `popover="manual"` and a
   `data-dxr-auto3d-chip` attribute, `position:fixed`, 0×0, in the top layer, with a **closed**
   shadow root (page code sees the host, never its contents). The chip's own input events stop at
   the shadow root, but page **capture-phase** listeners on `window` / `document` still see them;
8. possibly **one** `document.adoptedStyleSheets` entry, a single rule
   (`[data-dxr-auto3d-chip]::backdrop{…transparent…}`), appended only when a page-wide `::backdrop`
   rule would otherwise dim the whole page behind the top-layer chip (risk R9);
9. on a bare WebGL context (no engine the adapters know; the globe route, v0.8.4), from 3 s after it
   was created: own, non-enumerable function properties on **that context object** (every WebGL entry
   point, wrapped by `gl-tap.js`) and on its `ANGLE_instanced_arrays` / `OES_vertex_array_object` /
   `WEBGL_multi_draw` extension objects (plus a non-enumerable `__dxrOrig` there). Taken off again
   when another adapter turns out to own the canvas. Nothing on any prototype;
10. while a canvas is converted (v0.5.6): the attribute **`data-dxr-auto3d="live"`** on that canvas
   (see [Coexistence with Convert to 3D](#coexistence-with-convert-to-3d-v056)). A page's own
   `MutationObserver` sees exactly one set and one remove per conversion.

`test/cases/chip.mjs` `chip-layout` checks that the page's DOM, attributes, boxes and computed styles
are identical before and after go-live, minus the host and the cover, with item 6 allowlisted and
item 10 asserted on its own (the only attribute added).

**Opt-out.** `<meta name="displayxr-auto3d" content="off">` (name and content case-insensitive,
content trimmed). The sentinel checks it on the first WebGL (or, since v0.6.0, WebGPU) context and when an engine is found:
the core is never loaded, one `{ status: 'optout' }` report, one console line. Inserted later, the
core refuses to activate, and a live canvas goes back to 2D within 30 session frames.

A user `block` outside dev never loads the core (the sentinel stays detect-only, and reports
`{ status: 'off', engine }` once when it finds one). The `requestSession` wrapper stays installed
under block. The dev extension
emulates the host with `host-dev.js` over the page's `localStorage` (the v0.4 behaviour, including
the v0.3 single-depth migration); `window.__dxrAuto3DTestCfg` is read only there, and only in dev.

| file | owns |
|---|---|
| `sentinel.js` | `dxrSentinel(cfg, cap)`: the DisplayXR check, the marker, `S.intrinsics` (built-ins snapshotted before page scripts: `attachShadow`, `showPopover`, `elementsFromPoint`, the canvas `width`/`height` and `Element.id` descriptors), the `navigator.xr.requestSession` wrapper (a page that asks for `inline-3d` / `immersive-*` owns XR; our own requests use `S.xrRequest`), **engine detection** (`__THREE_DEVTOOLS__`, the `getContext` wrap, the PlayCanvas routes incl. the parse-time canvas observer, the Babylon.js `_gl` / `_context` constructor trap and `BABYLON.EngineStore`), the page's `<meta>` opt-out (`S.optedOut()`), `S.settle(canvas)` (a canvas went live: the PlayCanvas search stops unless another canvas has a WebGL context) and `S.disarm()` (the core stands down for good: every trap and poll off, for good), and the **lazy** core: `cap.loadCore()` only when an engine is found (three.js: inside the listener for its first `register` / `observe` event; PlayCanvas: when an app is found; Babylon.js: when an engine is found, inside its constructor on the trap route). On a page with no engine the core is never parsed. |
| `core.js` | `dxrCore(cfg, cap, S)`: everything that is not about one engine. **Document state:** one inline-3D session per document, standing down for good when the page owns XR; `site` (this document's copy of the host's decision, depths, rig, convScale) and `on()`. **Lifecycle:** activate → armed → flip on the page's next draw → per-session-frame → stand; `turnOff(st, reason)` (fade to flat, out-cover, staged stand) shared by the site switch and the frame-rate guard. **Sizing:** the side-by-side (SBS) rule (the SBS store = the element's full device size, each eye half of it, whatever store the page keeps; capped by one factor for both axes: 3072 wide, the GL limits and the 5760² area cap, since v0.7.11; see [Tuning](#tuning-keys-v052)) and the `canvas.width` virtualisation helper. **Rig builder:** the automatic rig (v0.7.13: display for an object on a turntable, else camera) until the user picks one, `Ctrl+Alt+P` to toggle (see [Rigs](#rigs-camera-by-default-display-on-ctrlaltp)), pushed every frame. **Convergence:** the page's explicit target when it has one, else the estimator (below). **Covers and depth fade:** an `<img>` still of the last mono frame over the canvas for 1.2 s after the layer (the `firstWoven` hold, [woven-canvas rules](../../docs/woven-canvas-rules.md) rule 5), a depth fade in after it and out before a turn-off, and an `<img>` out-cover read back from WebGL for the 3D→2D swap (see [Transitions](#transitions-covers-and-the-depth-fade)). **Turn-off order:** mono frame first, layer released after it is committed (below). **Control:** `ctl` (`status`, `setEnabled(on, {remember})`, `setRig`, `setDepth`, `nudgeFocus(-1\|0\|+1)`, `reset`, `onChange`), shared by the chip and the dev hotkeys, and `notify()`, which fans every change out to the chip, the dev HUD and `cap.report`. Tuning constants (`T`) are overridable only from `cfg.test` in dev. |
| `surface.js` | `dxrSurface(core)`: the per-graphics-API **surface** seam (v0.6.0, see [WebGPU](#webgpu-v060)). `core.surfaces.gl(gl)` / `core.surfaces.gpu({ device, context, flush, alphaMode })` build the object an adapter returns from `ad.surface(st)`: `kind`, `limit()`, `flush()`, `readEye(st, target)`, `readFrame(st, target)`, `async`, `toClip(projGL, out)`. The GL read-back (`readGlEye`) lives here, unchanged |
| `guard.js` | `dxrGuard(core)`: the frame-rate guard (see [The guard](#the-frame-rate-guard-the-gl-clamp-reduced-motion)). Hooks: `draw` (the page's 2D rate, from the top of `considerActivation`; also the re-measure after a trip with no baseline), `onFlip`, `tick`, `tripped` (`statusOf` → `'guard'`), `measuring` (`statusOf` → `'converting'`) |
| `chip.js` | `dxrChip(ctl, S)`: the "3D" chip and its menu (see [The chip](#the-3d-chip)). Uses only `ctl` and `S.intrinsics`; the core calls `frame(st)` per session frame and exposes it as `core.chip` (`__dxrAuto3D.chip()` in dev). While the site is off the core still qualifies a **candidate** canvas (`considerCandidate`) so offer mode has something to offer 3D on |
| `dev.js` | `dxrDev(core, ctl)`, only when `cfg.dev`: the HUD, the Ctrl+Alt hotkeys, `window.__dxrAuto3D` (`state()`, `probe()`, `set()`) |
| `host-dev.js` | `dxrDevHost(loadCore)`: the dev extension's stand-in for the browser host, over `localStorage` |
| `three-adapter.js` | `dxrThree(core)`: the three.js prototype's own code, unchanged in behaviour. Fed by the sentinel's `__THREE_DEVTOOLS__` listener (`observe`, `register`); per-instance wrapping of `render` / `setSize` / getters, per-eye render into each half, flat HUD / post passes, render-on-demand replay, reversed-Z; on a `WebGPURenderer`, the `RenderPipeline` quad per eye (v0.8.2: the node frame's `updateBeforeNode` wrapped on the instance) |
| `playcanvas-adapter.js` | `dxrPlayCanvas(core)`: takes the app the sentinel found (`consider(app, how, ns)`), drives the page's camera through the engine's `RenderView` path, resizes the store through `device.setResolution`, supplies bounds from `render` / `model` / `gsplat` components, and applies the gsplat footprint fix |
| `babylon-adapter.js` | `dxrBabylon(core)` (v0.7.0): takes the engine the sentinel found (`consider(engine, how, ns)`), hooks its scenes as they are created, and renders both eyes through the engine's own camera-rig path (two eye cameras on `RIG_MODE_CUSTOM`, as Babylon's WebXR camera does). Sizes the store to the element's device pixels through the engine's hardware scaling level (picking is in store pixels), supplies bounds from the scene's meshes. See [Babylon.js](#babylonjs-7--9x-webgl2-webgl1-webgpu-v070) |
| `gl-tap.js` | `dxrGlTap(core)` (v0.8.4): the GENERIC WebGL tap, engine-agnostic. `tap(gl, hooks, rec)` wraps ONE context (v0.9.0: on a WebGL2 context through the sentinel's wrappers, `rec.slot`; own properties only for the calls those do not cover) (own, non-enumerable properties on that context and on its `ANGLE_instanced_arrays` / `OES_vertex_array_object` / `WEBGL_multi_draw` objects; no prototype), reports each page frame (draws on screen, draws carrying a clip matrix, each tile's model-origin clip position, sampled vertex positions) and, while `tap.stereo = { k: [kL, kR], C }`, issues every screen draw once per eye into the halves: clip matrices get `row0 += k · (row3 − C · e_w)` (an off-axis eye, the shear in the matrix: no seam), matrix-less draws (labels, icons, full-screen passes) go into both halves unchanged (at the glass), a draw sampling a texture the tap filled side by side is copied through once. `tap.replay()` redraws the page's last screen frame from its recorded calls (state saved and restored around it). See [Globes and 3D maps](#globes-and-3d-maps-raw-webgl-v084) |
| `globe-adapter.js` | `dxrGlobe(core, glTap)` (v0.8.4): the globe-specific part on that tap: recognition of a TILED WORLD by behaviour (many per-draw clip matrices, their tiles on one surface with relief in view), the world rig (`ad.world()`: open scene, camera rig, fixed focus), the focus rule (the surface at the centre of the view, from sampled vertices, capped at 2 × the nearest surface), replay where the core needs a frame the page did not draw. See [Globes and 3D maps](#globes-and-3d-maps-raw-webgl-v084) |
| `gl-adapter.js` | `dxrGl(core)` (v0.9.0): the GL-level fallback for a WebGL2 canvas no engine adapter claims (`consider(canvas, gl, rec)` from the sentinel). Per-eye twins of the page's screen-shaped render targets, the camera matrix recognised by value, the orbit pivot read from the camera's motion, the surface read back through the page's vertex shader , the page's last frame recorded and replayed with the current eyes when it stops drawing . See [the GL level](#pages-no-engine-adapter-recognises-the-gl-level-v090-gl-adapterjs) |
| `build.mjs` | the build above; `--check` for drift |

**Convergence: the page's target first.** When the page says what it is looking at, that is the
convergence distance: the depth, along the camera's axis, of

- three.js: the point of the camera's last `lookAt()`. OrbitControls, MapControls and
  TrackballControls all end `update()` with `this.object.lookAt(this.target)`, so this is their
  `.target`; `Object3D.prototype.lookAt` is wrapped when the first Scene is announced (before the
  page builds its camera and controls). The controls object itself is not reachable (its canvas
  listeners are bound functions), except from a `window.controls` / `orbitControls` /
  `cameraControls` global whose `.object` is the page camera;
- PlayCanvas: `pivotPoint` of an `orbit-camera.js` script, or `focusPoint` of the engine's
  `CameraControls` script, on the camera entity; otherwise the camera entity's last `lookAt()`
  (`GraphNode.prototype.lookAt`, wrapped from `app.root`).
- Babylon.js: an `ArcRotateCamera`'s orbit `target`; a camera's `lockedTarget` (a point or a mesh,
  `FollowCamera` included); otherwise the camera's last `setTarget()` (`TargetCamera.prototype
  .setTarget`, wrapped from the first camera a scene adds: the playground template's
  `camera.setTarget(Vector3.Zero())` is seen).

It is used only while the camera is still looking at it (within a quarter of the half-FOV of the
axis) and it is in `[2·near, 0.9·far]`; a stale `lookAt` falls back to the estimator. The target is
followed every frame, eased by 0.25 per frame. The HUD and `state().renderers[].convergenceSource`
say which one is in use: `target`, `estimator`, `fixed`, or `manual` once `Ctrl+Alt+0` / `9` (the
chip's Focus nearer / farther) has scaled it (`convergenceVia` names the target's origin, e.g.
`camera.lookAt`, or `open scene`).

**Convergence, three tiers** (David's call for open scenes, 2026-09-28; the open rule and its latch
v0.7.11, #319):

1. **The page's target** (above), when there is one and the camera is looking at it.
2. **The estimator** (below) on what is in view, when the camera is outside every sampled bound (an
   object viewer: a model, a SplatMesh seen from outside).
3. **An open scene** (no target, and the camera stands inside a world: a sampled bound holds it, or it
   stands among a volume's pieces: a World Labs / Marble world, an arrival.space space, a sky + floor).
   **Not only splats (v0.7.12):** a scene is also open, and latched, when **the camera walks** or
   **geometry surrounds it** — a first-person shooter, a mesh walk-through level. The three signals,
   any one of which latches (logged once, naming it: `open scene: <signal> — fixed focus for the rest
   of this page`):
   - **(c) a world holds the camera** (above): a splat volume encloses it (`the camera stands inside a
     world (a splat volume holds it)`), or a bound encloses it with nothing bounded in view (`… (nothing
     bounded in view)`, the pre-0.7.11 rule);
   - **(b) surrounded** (`T.openSurround`): the camera is inside the union box of the scene's bounded
     items (anything whose sphere does not enclose it) AND bounded items that span the camera's height
     sit on at least `T.surroundSides` (**3**) of its 4 horizontal sides (front / right / back / left of
     its heading, world +Y up), on `T.surroundRuns` (2) consecutive estimates. A floor never counts (it
     encloses the camera, or it is below eye height), so a model viewer on a 40-unit floor (harness case
     `a`'s scene) has one side and stays an object viewer;
   - **(a) the camera walks** (`T.openWalk`, sampled every `T.walkEveryFrames` frames): pointer lock on
     the canvas (or an ancestor: `PointerLockControls(camera, document.body)`), first-person / fly
     controls the adapter recognises (three: a `window.controls` / `fpsControls` / `flyControls` /
     `firstPersonControls` / `pointerLockControls` whose `.object` is the page camera, duck-typed as
     PointerLockControls, FirstPersonControls or FlyControls; PlayCanvas: a camera script named like
     `fly` / `first-person` / `fps` / `walk` / `free-cam`), or the camera's **motion**. The motion
     classifier is conservative: each sample's change is split, as the display rig's pivot is, into a
     rotation about the point of the view axis that moved least plus the translation that pivot does not
     explain; it walks only when that unexplained translation sums to `T.walkTravel` (0.5) × the scene's
     scale (min(convergence, the bounded items' half-extent)) **and** the camera has turned
     `T.walkTurnDeg` (20°) about a point within `T.walkPivotFrac` (0.25) × that scale of itself. An
     orbit (any radius, scripted turntables included) turns about a far pivot and leaves no
     translation; a dolly / zoom toward a target, a pan and a scripted slide translate without turning;
     a cut (> 30° or > the scale in one sample) is skipped. A page's explicit target still wins over
     all three, with one exception: once a **walk** latched, a `lookAt` / `setTarget` point is a look
     direction, not a subject (three's FirstPersonControls `lookAt`s a point 100 ahead every frame), so
     only a controls' orbit target (OrbitControls `.target`, CameraControls `focusPoint`, an
     ArcRotateCamera) still wins there.
   **Bounded props in view do not veto it** (v0.7.11; before, any one sent the scene back to the
   estimator, and arrival.space, ~400 meshes inside its splat world, flipped between `estimator` and
   `fixed` as the viewer walked: the depth kept changing, and the estimator's m2v lifted the eyes metres
   above the page camera). **Open latches:** once a canvas's scene has been open it stays `fixed: open
   scene` for the rest of the page (logged once: `open scene: the camera stands inside a world`), even
   if the camera later leaves every bound; the page's target still wins over it. **No dynamic convergence**. A FIXED focus, as legacy WebXR had:
   converge `T.openSceneConvM` (**2**) units in front of the page camera, at **real scale**. The rig
   declares `metersToVirtual = 1` (one scene unit = one metre, so the viewer's own IPD applies) and
   `convergenceDiopters = 1/2`; the user's depth scales the eye separation instead of m2v:
   `ipdFactor = parallaxFactor = rampK × clamp(depth / T.openSceneRealDepth, 0, 1)` with
   `openSceneRealDepth` 0.5, so the default depth 0.5 is the real IPD and 0.25 halves it (never above
   real). Comfort by the camera-rig formula: `ipd × m2v × diopters × 0.5 = 1 × 1 × 0.5 × 0.5 = 0.25`,
   the legacy-WebXR level, whatever the room's size. HUD: `conv 2.00 (fixed)`; the chip's Focus row
   reads `auto (fixed)`.

   **The metric assumption.** The 2 m reads as 2 m only if the scene is in metres (Marble worlds and
   most three.js scenes are). As a sanity check the core still computes the 70th-percentile
   (`T.convRoomPercentile`) apparent-size-weighted depth in view and, once per canvas, logs a console
   note when it is below 0.2 or above 200 units (`the scene may not be metric; use Focus nearer /
   farther`). It does not act on it: **Focus nearer / farther** (`Ctrl+Alt+9` / `0`, or the chip) is the
   escape, and scales the fixed focus at real scale.

   Before v0.7.11 a subject that appeared later (a model that loads into the world) took over
   (`fixed` -> `estimator`), and back when it left the view; the latch ends that. The fixed
   focus is constant: it snaps rather than eases. `T.openSceneMode = 'percentile'` restores the 0.5.3
   room rule (below) instead of the fixed focus, for an A/B on the panel:
   `window.__dxrAuto3DTestCfg = { openSceneMode: 'percentile' }` on a dev build.

**The convergence interface.** `core.estimateSubjectDistance(sampler)` takes
`{ cameraPose, viewMatrix?, verticalFov, tanHalfFov?, aspect, near, far, forEachBounds(cb) }`. The
adapter calls `cb(wx, wy, wz, worldRadius, among?)` for each drawable its camera can see, and stops
when `cb` returns `false`. The rule is the prototype's: a sphere that contains the camera is not a
subject. If the camera is outside the rest, the result is the distance to their centre. If it
stands among them, the result is the apparent-size-weighted median depth. `among = true` marks an
item as a piece of a volume that holds the camera (a room-scale splat world fed as its splats in
view). With `estimateSubjectDistance(sampler, out)` and `T.openSceneMode` `'fixed'` (the default),
a scene whose in-view items are all such pieces (or with nothing in view but spheres that hold the
camera) sets `out.open` and the caller uses the fixed focus (tier 3 above); a bounded item among the
pieces is converged on by itself. In `'percentile'` mode the room rule applies whatever the centroid test says — not the median but the
`T.convRoomPercentile` (default **0.7**) percentile of the apparent-size-weighted depths, i.e. the
space the camera looks INTO, not the nearest surface. Why: apparent-size weighting lets the floor /
wall just ahead dominate, so the weighted median lands on it (a Marble world on the panel converged
at 1.62 with the room beyond, "disparity is huge"). With `metersToVirtual ∝ d` (`buildRig`), content
at depth `z` sits at `depth × (1 − d/z)` IPD of disparity: behind the glass it is capped at `depth`
whatever `d` is, so a near `d` packs the whole room into the far band, while a farther `d` spreads it
across the band and costs only crossed disparity `depth × (d/z − 1)` on the nearer share. The key is
dev-overridable (`window.__dxrAuto3DTestCfg = { convRoomPercentile: 0.6 }` on a dev build; 0.5 = the
old median rule). The value is clamped to
`[2·near, 0.9·far]` and eased by 0.25 every 30 frames.

**The adapter contract** (hooks the core calls on `st.ad`) is written out at the top of `core.js`:
`unqualified`, `hasCamera`, `depthRange`, `rigFov`, `sampler`, `target`, `beforeActive` /
`afterActive`, `firstDraw`, `redraw`, `restore`, `flipIdle`, `wake`, `describe`, `surface` (v0.6.0; was `gl`
and `readEye`: everything graphics-API-specific now sits behind it, see [WebGPU](#webgpu-v060)), and
`coverAfterDraw` for the out-cover. The adapter calls back `core.drew(st)` after every draw or replay
on the live store (it starts the no-eyes timer) and `core.takeOutCover(st)` right after a draw when
one is due. A third engine means one new file that implements those hooks.

**Turning off: mono first, release after.** A live canvas that goes back to 2D while it stays on
screen (`Ctrl+Alt+3`, a camera switch, no eyes) does it in this order:

1. the store goes back to its mono size and a mono frame is drawn, **with the layer still bound**
   (three.js: the page's last frame, replayed mono in the same task; PlayCanvas: the engine's next
   tick, reported from `postrender`);
2. the layer is closed and the session ended on the **second** animation frame after that frame
   was drawn, i.e. once it has been committed (at most `releaseMaxMs` 500 ms later, for a page that
   stopped drawing).

The reverse order (release, then draw) was what v0.2.0 did. `layer.close()` reaches the browser on
its own channel, not with the next commit, so the browser can stop weaving while the last
*committed* frame is still the side-by-side pair: shown unwoven, that is the raw-pair flash
([woven-canvas rules](../../docs/woven-canvas-rules.md) §1). The first panel run logged one
`inline-3D withheld ids=[no-identity@…]` 8 ms after a three.js turn-off, which is this window. With
the new order the frames around the switch are either the woven pair or the page's own mono pixels:
in the one frame where a mono store sits under a still-bound layer, its resource has changed, so the
browser cannot join it and shows the page's pixels (mono) rather than weave it. A join-window cover
still up at turn-off stays until the release. Leaving for good (the page asked for inline-3D /
WebXR itself, the canvas or document is going away) still releases at once: the page needs the
session back.

**Going live: the layer after the commit (v0.7.10, #339).** The flip (the page's mono frame just
drawn) puts the go-live cover up, resizes the store to the side-by-side size and starts the session,
but `new XRDisplayLayer()` waits until a frame has been drawn on the side-by-side store and two
animation frames have passed, i.e. until the pair and the cover are **committed** (at most `bindMaxMs`
500 ms after the flip, for a page that draws nothing). Through v0.7.9 the layer was created in the
flip task. Like `layer.close()`, it reaches the browser on its own channel, ahead of the task's commit,
and a canvas the page has had for a while is joined at once, so the browser could weave the frame
committed before it: the page's mono picture, with no cover yet. Woven as a pair, each eye got half of
it at twice the width: one horizontally stretched frame on the panel as the canvas went 3D (DisplayXR
Browser 1.10.6: three.js `webgl_animation_keyframes` 2 of 5 switches, the PlayCanvas car configurator
now and then). Until the layer exists the adapter draws the flat pair under the cover; the cover hold,
the no-eyes timer and the frame-rate guard count from the layer, as before. Harness: the commit model
records the frame committed before each layer, on the canvas that goes live (`a-golive`, `b-golive`,
`a-golive-decoy`; every `commits` case).
`T.bindAfterCommit = false` (TEST ONLY) restores the old order.

**Re-enabling a page that draws on demand.** `Ctrl+Alt+3` back on asks each adapter for one frame
(`wake`): three.js replays the page's last mono frame through the wrapped renderer, PlayCanvas sets
`app.renderNextFrame`. Without it a render-on-demand page (three.js `webgl_geometry_teapot`,
supersplat-viewer with `autoRender = false`) stayed 2D until the next input.

**No eyes: back to 2D, timed from the first draw (v0.4.0).** With no 2-view frame for `noViewsMs`
(4 s) and no display behind the layer confirmed, the canvas goes back to 2D and retries later. The
timer starts at the first draw or replay on the side-by-side store after activation, not when the
layer is created: a render-on-demand page, or one busy loading, may not draw for a while, and until
the tile has content there is nothing to locate eyes for. Until that first draw there is no timeout;
the join-window cover (which only drops after a stereo frame) keeps the page's own picture up.

## Transitions: covers and the depth fade

Panel-verified with David on 2026-09-27 (three.js `webgl_animation_keyframes`: "works perfect";
PlayCanvas `gaussian-splatting/simple`: "works good too").

**2D → 3D.** The cover over the join window is an **`<img>`**, not a `<canvas>`. A canvas congruent
with the tile was woven with it (weave dumps showed the mono cover as the pair input: each eye got
half of the mono picture, a big double image at go-live); an image stays plain 2D over the tile.
Under the cover the rig is flat (`rampK` 0: both eyes on the page camera, the mono picture). When the
cover drops, a hard cut between two identical pictures, the depth fades in over `rampMs` (500 ms,
smoothstep): `rampK` scales the rig's ipd and parallax factors from 0 to 1. `cfg.coverImg = false`
restores the canvas cover (diagnostics).

**Cover max hold (v0.5.1, risk R6).** The cover normally drops `holdMs` (1.2 s) after the layer, at the
first stereo frame. With a display behind the layer (`displayOk`) but nobody tracked, no stereo frame
ever comes (and the no-eyes timer does not apply, since a display is there), so the cover used to stay
up for good and the chip never appeared. After `coverMaxMs` (5 s) it drops anyway: with no views the
pair under it is flat, i.e. the mono picture; `rampK` stays 0 and the depth fades in from the first
stereo frame. Since v0.5.2 that state is **no display** (a session that never delivered two views
in 5 s is most likely a second browser instance, `XR_ERROR_LIMIT_REACHED`): the chip shows the
outline pill with the tooltip *3D display not available to this window*, and the report is
`{ status: 'flat', reason: 'no-display' }` (never `'live'`) until a two-view frame arrives.

On the display rig the fade is also the morph to the page's camera, in both directions (v0.8.3, below: *flat is the page*).

**3D → 2D (`Ctrl+Alt+3` off).** The depth fades out to `rampK` 0 first and holds two frames (a rig
drives the NEXT locate). Then the **out-cover** goes over the canvas: one eye of that flat pair, which
IS the mono picture. The mono draw and the layer release (mono first, release after, above) happen
under it, and it is removed once the canvas has re-rastered as a plain 2D layer (6 frames and
150 ms after the release).

**How the out-cover gets its pixels.** `drawImage()` from a canvas with an `XRDisplayLayer` bound
returns nothing on the panel, so an out-cover taken that way only ever showed its CSS background:
the blank frame at 3D→2D. The out-cover is read back with **`gl.readPixels`** of the left eye
(`readGlEye`, the WebGL surface in `surface.js`; on WebGPU a GPU copy of the current texture, see [WebGPU](#webgpu-v060)), which does work under a bound layer, but only in the **same task as the draw**:
the drawing buffer is not preserved, and the session frame is a different task from the page's own
draw. So each adapter takes it at its own "frame just drawn" point through `core.takeOutCover()`:
three.js at the end of the wrapped scene render or replay, PlayCanvas on `postrender`. The read
restores every GL binding and pack parameter it touches, and falls back to `drawImage()` with a
console warning if it fails (no context, lost context, an all-zero read). The `<img>` is inserted
only once decoded (`decoding = 'sync'`): inserted earlier, its box paints its background for a frame.

### Back to 3D on a page that was live (v0.9.4)

Switching 3D off and on again on a live page (the browser's auto-3D toggle, or the pill) took 1.5 to 2.7 s to show 3D
again, and the pill disappeared on the way (panel, 2026-12-02). Two rules for a canvas this document has already
shown in 3D:

- **The cover goes when the browser says the canvas is woven** (`reHoldMs`, 200): `holdMs` (1200) is a guess from
  before `XRDisplayLayer.wovenState` existed. On a re-activation, where the browser reports `wovenState`, the cover
  is dropped as soon as it reads `woven`, `reHoldMs` after the layer at the earliest. A first activation, and a
  browser without `wovenState`, keep `holdMs`.
- **The pill stays, amber, while the page comes back** (`resumeMs`, 3000, then for as long as that activation's
  cover is up). The status reported to the browser is unchanged. `resumeMs: 0` is the 0.9.3 behaviour.

Tests: `p-live-switch-fast` (cover down about 230 ms after the layer with `wovenState`), `p-live-switch-fast-old`
(1200 ms without it), `chip-resume`, `chip-resume-off`.

### Three fixes from the first tester pass on the comfort rules (v0.9.5)

All three were reported on a 3D panel on 2026-12-02 against v0.9.4.

- **The switch back on reloaded the page** where the 3D lives in an iframe (an examples page, an embedded viewer).
  The browser asks every frame of the tab and reloads when any one answers false. A document with no core ended
  its detection on "off" and then answered false to "on", so a main frame with no engine in it reloaded the tab.
  Now "off" before a core only notes the choice, a core loaded later is told at once, and "on" is refused only by a
  document that was loaded blocked AND refused an engine for it: the one case a reload changes anything.
- **The background snapped into depth at the end of the fade.** The wall of the backdrop rule (`backdropDepth`) was
  applied on the display rig only, and the depth fade's rigs are that rig in camera form: the background was at
  infinity for the whole fade and jumped to the wall in the frame the fade ended. The same wall is now seen from
  the fade's eyes too (`backdropFade: false` is 0.9.4).
- **A re-taken focus left what is near far in front** (`convNearCap`, 0.5). In a chase view the estimate is the
  middle of everything in view, and the scale goes with the focus: scenery behind the subject took the focus from
  21 to 110 units while the car stayed about 28 away, about 3 x the IPD in front of the glass. A re-take to a
  farther focus now stops at (1 + `convNearCap`) x the nearest compact thing in frame, where that thing stands
  `convNearCap` x the IPD in front. The first focus is held to the same limit where a re-take would move it anyway
  (more than `convRetake` beyond it), and a focus already that far beyond it is re-taken back in (in the browser on a panel, a first focus was taken at 78 units with the car 36 away and stayed
  there for a minute). A re-take to a nearer focus is unchanged. On the same drive the focus now stays
  between 17 and 43 units.

Tests: `p-live-switch-no-engine`, `p-live-switch-off-early`, `p-live-switch-blocked-early`, `comfort-backdrop-fade`,
`comfort-retake-near`, `comfort-retake-near-off` (page `three-chase.html`).

### A page opened in a background tab gets the same rig (v0.9.6)

Reported on a 3D panel on 2026-12-04 against v0.9.5, on the three.js glTF loader sample (one model on a turntable):
opened in a foreground tab it went to the display rig, opened in a background tab and shown later it went to the
camera rig, `the camera target moves`, and stayed there (the verdict is the page's). The page's camera target changes
once during start-up, when the model has loaded. A background tab runs no frames, so the object test saw that change
in the first frame after the tab was shown, with every clock of the test as old as the hidden time: the wait for a
moving target to rest (`settleMoveMs`, counted from the last look at rest) had long run out, and the verdict was due
at once.

- **The object test counts observed time only** (`settleGapMs`, 250). Time between two looks more than `settleGapMs`
  apart, or while the document is hidden, moves every clock of the test on by its length (the start of the test, the
  motion clock, the rest clocks). A target that changes once and then rests settles as it does in a foreground tab; a
  target that keeps moving (a follow camera, a pan, a scripted path) is still `a target that moves`. The frame-rate
  guard already left such gaps out (intervals over 250 ms, hidden time). `settleGapMs: 0` is the 0.9.5 behaviour.

Tests: `rig-bg-load` (the tab hidden for 14 s after go-live, the model loads meanwhile: display rig),
`rig-bg-load-off` (`settleGapMs: 0`: camera rig, `the camera target moves`), `rig-bg-follow` (a follow camera hidden
the same way: still the camera rig). The background tab is simulated in the page (`cases/autorig.mjs` `bgHold`:
`document.hidden` true and no animation frame, the page's or the session's, for the hold; timers keep running).

### The window's 2D / 3D switch (v0.9.7)

The browser can put one window in 2D (its window 2D/3D switch: Ctrl+Shift+2 for 2D, Ctrl+Shift+1 for 3D,
Ctrl+Shift+3 toggles). In a 2D window the browser stops weaving that window's canvases and draws each side-by-side
canvas as its left eye. Until 0.9.6 the core did not know: the page kept drawing two eyes that nobody wove, and the
pill stayed green.

- **How the core learns it.** The inline-3d session gets `renderingmodechange` on both edges. The core then reads
  the layer's `getRenderingModes()`: the window is in 2D when the active mode has one view and the display also
  offers a mode with two or more. A mode change that leaves a multi-view mode active changes nothing. The same
  read is made once when the layer is created, so a page loaded in a window that is already in 2D goes back to its
  own picture under the go-live cover.
- **In 2D** the core turns the page off the usual way (the depth fade, then the page's own single picture at its
  full size) and **ends its session**. Nothing converts on the page while the window is in 2D. The status reported
  to the browser is `{ status: 'flat', reason: 'window-2d' }`.
- **The way back is heard by a watch session** on a 2x1 canvas of the core's own (fixed at the bottom-left corner,
  no context, so it draws nothing), opened once the page's session has ended and closed with its canvas when the
  window is 3D again. It is tried every 500 ms, `watchTries` (40) times; after that the core converts again and
  the next mode read decides.
- **The pill** is outlined with a hollow dot; its tooltip reads *This window is in 2D. Ctrl+Shift+1 brings 3D
  back*. A click opens the menu. The site's saved choice is not touched.
- **Back in 3D** the core converts again at once, with the amber pill of
  [Back to 3D on a page that was live](#back-to-3d-on-a-page-that-was-live-v094).

Measured in the browser on a panel (2026-12-07, three.js keyframes, a simulated viewer), and why it is built this
way:

- Left alone (0.9.6), the session of a 2D window still gets two views, with `wovenState` `pending` and a square
  projection for the whole display in place of the window's. The pair drawn with it, shown as its left eye, is
  the small off-centre picture testers saw.
- While any session holds the canvas, a 2D window shows the canvas's **left half at twice the width**, also after
  `layer.close()` and with the canvas back at its mono size. Only the end of the session clears it. So the page's
  session cannot be the one kept to listen.
- A session whose canvas is not in the document, or that runs no frame loop, never gets `renderingmodechange`
  and keeps reading the 3D mode as active. So the watch canvas is in the document and its session runs an empty
  loop.
- With 0.9.7: the page's own picture 1.1 s after Ctrl+Shift+2 (the fade), live again 0.7 s after Ctrl+Shift+1,
  and a page reloaded in a 2D window is back on its own picture 0.2 s after it went live.

Tests: `chip-window-2d`, `chip-mode-event-not-flat`.

## What each adapter converts, and where it stands down

### three.js (r105+ `WebGLRenderer`; r178+ `WebGPURenderer`)

| Page | Result |
|---|---|
| one `WebGLRenderer`, a `PerspectiveCamera` drawn straight to the screen | **3D** |
| render-on-demand (draws only on input) | **3D**, idle frames replayed |
| reversed-depth renderer (`reversedDepthBuffer: true`) | **3D** (eye projection converted to reversed-Z) |
| extra screen passes after the scene (HUD, overlay) | **3D** scene, flat overlay |
| a second full-view perspective pass over the scene with a camera of its own, `autoClear` off and `scene.background` null for it, both restored after (a gizmo pass) | **3D** since v0.8.3 on an announced renderer (an unannounced `WebGPURenderer` stays 2D, see *Known open* under v0.8.3): both passes per eye; the scene camera (the pass that drew the most) stays the page camera, and idle replays draw each pass with the `autoClear` flags, background and camera layer mask it ran with. Harness case `a-gizmo`. Before: replays ran the overlay with the restored `autoClear`, which cleared each eye (only the background showed), and its camera became the page camera (rig FOV, a convergence estimator that saw nothing) |
| several viewports in one canvas | flat per viewport |
| post-processing chain: the scene into a render target, full-screen passes, a final pass to the screen (EffectComposer, pmndrs postprocessing, a page's own) | **3D** through per-eye render-target twins (below). Harness case `e-postfx`; **not yet seen on the panel** |
| a camera the page frames with `setViewOffset` and keeps (a lens shift, a crop zoom: `visual-learning.app/sandworm`, `/strandbeest`, `/robotic-bee`), through a chain or straight to the screen | **3D** since v0.6.3: the view window is carried into each eye's projection (see [view windows](#view-windows-setviewoffset-v063)). Harness cases `e-postfx-view0`, `e-postfx-shift`, `e-postfx-crop`, `e-direct-shift`. Before: a chain stayed 2D (`not converting … the screen camera is not a PerspectiveCamera`), and a direct draw converted but never drew a stereo frame |
| a chain whose scene pass sets `setViewOffset` for that draw only (TAA / SSAA jitter) | **2D**, reported `flat` with `the scene pass jitters camera.setViewOffset (TAA / SSAA) — not split`. Harness case `e-postfx-jitter` |
| a chain whose camera keeps a sub-pixel jitter set across frames (a page's own TAA that never clears it) | **2D** since v0.6.4, the same `flat` reason; a live canvas that starts it stands down. Harness cases `e-postfx-taa`, `e-postfx-taa-late`, `e-postfx-taa-short`, `e-postfx-taa-half`. Before (v0.6.3), it converted and froze once the accumulation settled (#226) |
| a camera whose `setViewOffset` moves by sub-pixel steps along one axis, turning back often (a lerped mouse parallax, a spring's tail, an idle bob) | **3D** since v0.6.5: framing, not jitter. Harness cases `e-postfx-bob`, `e-postfx-spring`, `e-postfx-parallax`. In v0.6.4 it was taken for jitter within 8 frames and stayed 2D for good (#231) |
| a chain that flips its picture left-right (a pass sampling `1.0 - vUv.x`: `visual-learning.app/sandworm`) | **3D** since v0.6.3, each eye drawn mirrored so that the page's own flip gives the right pair (see [mirroring chains](#chains-that-mirror-their-picture-v063)). Harness cases `e-postfx-mirror`, `-mirror-eyes`, control `-mirror-ctl`. Before, the pair came out pseudoscopic (seen on the panel) |
| `WebGPURenderer` r178+ (harness-verified through r188), WebGPU backend or the WebGL2 fallback (`forceWebGL`, or no adapter) | **3D** since v0.6.1 (see [three.js WebGPURenderer](#threejs-webgpurenderer-v061)); before, 2D with `WebGPURenderer — the prototype drives WebGL renderers only` (v0.5.7) |
| `WebGPURenderer` + three's `RenderPipeline` / `PostProcessing` (TSL `pass(scene, camera)` node chains: bloom, blur, RTT, …) | **3D** since v0.8.2, the whole chain run once per eye (see [three.js RenderPipeline](#threejs-renderpipeline--postprocessing-v082)). Harness cases `three-webgpu-chain*`, `three-webgpu-postfx`; live: `bruno-simon.com`, threejs.org `webgpu_postprocessing_bloom`. **Not yet seen on the panel**. Before, 2D with `WebGPU PostProcessing — not split yet …` |
| the same, with a node that carries a history from frame to frame (`TRAANode`, `TAAUNode`, `AfterImageNode`, `RecurrentDenoiseNode`, `TemporalReprojectNode`) or makes its own stereo pair (`StereoPassNode`, `AnaglyphPassNode`, `ParallaxBarrierPassNode`, `StereoCompositePassNode`) | **2D**, reported `flat` with `WebGPU RenderPipeline with a node of type … — not split (…)`. Harness case `three-webgpu-chain-temporal` |
| `WebGPURenderer` + the page's own chain of top-level `render()` calls into targets, then a quad to the screen (a TSL node material: `norio.github.io/tokyo-platform`) | **3D** since v0.9.8, the WebGL chain path with the quad's texture nodes swapped per eye (see [the page's own top-level chain](#the-pages-own-top-level-chain-on-webgpurenderer-v098)). Harness cases `three-webgpu-topchain`, `-live`, `-compiled`, `-raw`, controls `-raw-ctl`, `-nohook`. Before, 2D with `WebGPU post chain drawn as top-level render() calls into targets — not split …` |
| `WebGPURenderer` newer than the last verified revision (`GPU_VERIFIED`, r188) | **3D** since v0.7.3, with one console note (`WebGPURenderer r189 is newer than the last verified r187; converting …`), as long as every hook the driver uses is present. Through v0.7.2 a revision ceiling (r186) left every newer release 2D, which is how threejs.org's `webgpu_loader_gltf` went 2D when the examples moved to r187. Harness case `three-webgpu-newer` |
| `WebGPURenderer` from a build that dropped three's module-level `register` event (tree-shaken side effects: lepoly.com, r187 through Vite / Rolldown), so no revision is ever known | **3D** since v0.9.2 (v0.8.3 behind `gpuUnannounced`, off: one eye came out blank; fixed by a frame-buffer target per eye, `gpuEyeFb`): the renderer still announces itself from its constructor, which three does from r178 on only, so it is gated on the hooks alone, with one console note (`WebGPURenderer r? (revision not announced): …; converting`). Harness case `three-webgpu-norev` (the test page's `?norev=1` drops the event). Before: 2D, `WebGPURenderer r? — the driver needs r178 or later` |
| `WebGPURenderer` below r178 (never announced in practice), or one missing a hook the driver uses (the common `Renderer` API, `hasInitialized()` / `_initialized`, `needsFrameBufferTarget` / `_getFrameBufferTarget()`) | **2D**, reported `flat` with the reason, naming what is missing (`WebGPURenderer r190 without what the driver uses: …`). Nothing on the renderer or its canvas is touched. Harness cases `p-webgpu`, `p-webgpu-api` |
| r104 and older, OffscreenCanvas / worker rendering | **2D** / not seen |
| a second renderer in the same document | 2D (one converted canvas per document) |
| Spark Gaussian splats (`@sparkjsdev/spark` 2.x, World Labs worlds) | **3D** (below) |

**Spark (World Labs' splat renderer).** Spark draws inside the page's own
`renderer.render(scene, camera)`: a `SparkRenderer` is a `THREE.Mesh` in the scene, and its
`onBeforeRender` regenerates the splat accumulator for the camera it is given and starts an async
sort (GPU readback + worker), **once per renderer frame** (`renderer.info.render.frame`). Its splat
shader reads the camera's `projectionMatrix` as is, so the eyes' off-axis frusta (and reversed-Z)
pass straight through. Its pixel sizes (the `renderSize` uniform: the projection-to-pixel focal,
the low-pass filter, the pixel-radius limits, the LoD's pixel-scale limit) come from
`getDrawingBufferSize()`, which the adapter answers with the page's mono size to every other
caller. Since v0.5.2 the eye is sized from the element's device pixels, so the eye is not that mono
size (Spark's hello-world: pixel ratio 1 on a 2.5× panel); **since v0.5.4 a call made from inside a
`SparkRenderer`'s `onBeforeRender` during an eye draw is answered with the EYE** (`eyeW × eyeH`,
the viewport it draws into, as three's WebXR path gives Spark its per-view size). `SparkRenderer`s
are found among the scene's direct children (where Spark's examples and its auto-created one put
it); one nested deeper keeps the mono answer. Harness: the `spark` cases assert that Spark's
`renderSize` during a stereo frame equals the eye. The one change it needed is engine-generic: **the two eye
renders of a pair are one renderer frame** (the adapter restores `info.render.frame` between the
eyes), as a three WebXR frame is. Counted per eye, Spark regenerated and re-sorted twice per frame
and its single sort order ping-ponged between the eyes' viewpoints (case `spark-eyes` measures 2
updates, 1 regenerate and 1 sort per frame on a static scene without it; 1, 0 and 0 with it). Both
eyes now share one sort, made from the left eye's viewpoint, which is what Spark does for its own
WebXR (one sort for both views). Exact per-eye order would need a second `SparkRenderer` for the
right eye (`SparkRenderer.sparkOverride` during that eye), at twice the generate + sort cost: not
done. **Convergence on splats.** A `SplatMesh` is a `THREE.Object3D`, not a mesh: no geometry
bounds, so the estimator used to miss it and a Spark page with no target fell back to its default
distance (hello-world: `conv 5.00 (estimator)`). The three adapter now recognises it (duck-typed:
`forEachSplat` + `getBoundingBox` + `numSplats`) and samples its splats itself. Spark's own
`getBoundingBox()` walks every splat per call, so the adapter reads <= 50k centres through
`splats.getSplat(i)` (packed / ext stores) or `forEachSplat` (a paged LoD world), once per splat
count (a streaming world at most once a second, and at most 5 % of the time), caches them per mesh
and applies `matrixWorld` per call. From **outside**, the mesh is one sphere (centroid of the
centres, 98th-percentile radius so a capture's floaters do not inflate it) and the camera converges
on its middle, as PlayCanvas's gsplat AABB does. From **inside** (a World Labs / Marble room, whose
sphere holds the camera and would be dropped), the mesh is fed as its <= 1500 sampled splats in view,
each a sphere of its own scale, flagged `among`: an open scene, so the fixed 2 m focus at real
scale applies (tier 3 above); with `T.openSceneMode` `'percentile'`, the 70th percentile
(`T.convRoomPercentile`) of their apparent-size-weighted depths: the glass sits inside the room, not
on the floor in front of it. The `SparkRenderer` (an instanced quad) is skipped.
The target (`camera.lookAt`, `OrbitControls`) still wins when there is one.

**Post-processing chains (three.js).** Each eye needs its own copy of the whole chain, so the
adapter duplicates every chain draw at the moment the page makes it:

- **Seed.** A draw with the page camera into a target shaped like the canvas (same aspect, at least
  half its size, not a cube / 3D / array target) starts the chain. The left eye
  draws into the page's target, the right eye into a **twin** (`rt.clone()`, kept the target's size,
  viewport and scissor). The aspect test is what keeps a PMREM / cube-face draw (square camera,
  atlas-shaped target) and a picking draw (tiny target) out of it.
- **Chain draws.** A draw that writes a chain target, or whose materials sample a chain texture
  (uniform values, uniform arrays, `map` & co., the depth texture), runs twice. For the right eye the
  target is the twin, and every chain texture it samples is swapped to the twin's for that one draw,
  then put back. Only small objects are scanned (a full-screen quad, or a scene holding a few
  meshes), so a scene draw never pays for it.
- **The screen pass** that samples the chain runs once per eye, into its half.

Because each draw is duplicated as it happens, a material whose uniforms the page rewrites between
passes (a two-pass blur on one material, as `UnrealBloomPass` does) is right for both eyes, and a
temporal effect gets a history per eye (its history target is a chain target too). Clears of a
chain target clear its twin. Idle frames replay the final screen passes, sampling each eye's own
chain. Twins are disposed when the canvas goes back to 2D. Cost: every chain pass runs twice, at
the page's own target sizes. A page qualifies for this path when a frame draws the scene into such a
target and then a non-perspective pass to the screen, with no perspective draw to the screen in the
same frame. When a frame draws its scene into a target that is not taken as a seed, the 2D line says
why (v0.6.3): `not converting canvas yet: the screen camera is not a PerspectiveCamera (the scene went
into a render target first, but not as a post chain's input: target 320x180 is under half the
canvas's 1280x720 px)`. Harness case `e-postfx-miss`.

#### View windows (`setViewOffset`, v0.6.3)

`visual-learning.app/sandworm` (#221) frames its camera with `setViewOffset`. At rest it calls
`setViewOffset(w, h, 0, h/2 − centre, w, h)`, a lens shift that centres the subject between the HUD
panels. `__STAGE.setCrop(z, …)` makes it a crop zoom. Its EffectComposer chain stayed 2D because a
seed with a view offset was refused, a rule meant for TAA jitter.

Now the view is the page's framing, carried into each eye. three draws a view as a sub-window of the
camera's image plane. In NDC that window is a 2D scale + offset, so in clip space (`x' = a·x + b·w`,
`y' = c·y + d·w`, x / y rows only) it applies to the runtime's off-axis eye projections as is. This
equals three r180's `updateProjectionMatrix` to 4e-16, on symmetric and off-axis frusta. Both eyes
get the same window. The convergence plane keeps zero disparity, and a crop zoom magnifies the
disparity with the picture, as zooming into a stereo photo does: `e-postfx-crop` asserts the pair
shift doubles. The direct path (`isMainPerspective`) and the chain path (`isSeed`) both take it.

TAA and SSAA also use `setViewOffset`. Those chains stay 2D: TAA stops drawing the scene once its
accumulation completes, so the eyes would freeze on the held frame while the head moves. A jitter is
told from framing in two ways.

- **Set for the draw only.** three's `TAARenderPass` and `SSAARenderPass` set a sub-pixel jitter for
  the scene draw and clear it afterwards. A view cleared by the end of the frame's task is jitter, and
  so are several views of one camera in one frame.
- **Left set and moved (v0.6.4, #226, from the #222 review).** A page's own TAA may never clear its
  offset and only move it, so the view reaches the end of every frame. `viewTrend` keeps the view as
  it stands at the end of each frame, in the scene target's pixels (the units a TAA jitters in)
  whatever units the page passes. A run of sub-pixel steps (< 1 px) that stays within 1.5 px and turns
  back at least twice on **both** axes is jitter. A TAA jitters both axes, and Halton and random jitter
  turn back almost every frame, so a TAA is caught on its 4th to 6th sample. Everything else is framing:
  - a view unchanged since the last frame;
  - a move of 1 px or more (a shift, a cut);
  - a new window size (a zoom);
  - sub-pixel steps that keep one direction for 8 frames (a slow pan, `e-postfx-pan`);
  - sub-pixel steps along one axis, however often they turn back (v0.6.5, #231, from the #227 review):
    a lerped mouse parallax (`e-postfx-parallax`), a spring's tail (`e-postfx-spring`), an idle bob
    (`e-postfx-bob`). v0.6.4 asked for the turns on one axis only, so each of these was taken for jitter
    within 8 frames, and the verdict is for good.

  Two cases came out of a second look at the first cut, which took 8 frames that turned back 3 times
  and measured in drawing-buffer pixels. A TAA that settles after fewer than 8 samples and stops
  drawing the scene converted and stayed live (`e-postfx-taa-short`). On a half-size scene target, the
  jitter's ±0.5 target px is ±1 buffer px: its steps reset the run as moves, so it converted
  (`e-postfx-taa-half`).

Jitter leaves the canvas `flat` with the reason. This is sticky for that renderer, and a converted
canvas that starts jittering stands down (`e-postfx-taa-late`).

A chain whose seed has a view offset qualifies once a frame has ended with the view still set and
`viewTrend` says framing. A steady view takes 2 frames; a sub-pixel pan takes 8. A page that stops
drawing before then qualifies 1 s after its last frame. It turned back at most once before it
stopped, so it is not taken for jitter. A TAA of 3 samples or fewer is too short to tell from a nudge,
until its next run of samples carries on from the last; since v0.6.5, so is a 4-sample one on some
Halton phases. A 2-D random shake that decays below a pixel can trip the rule; it cannot be told from
a random-sample TAA. The rule also keeps a
page that sets and clears a framing view around every frame 2D, which was the behaviour before v0.6.3
anyway.

The convergence estimator and `rigFov` still use the camera's full, unwindowed frustum. For a
lens shift that changes nothing. For a crop zoom, the estimator also counts bounds outside the crop.

#### Chains that mirror their picture (v0.6.3)

`visual-learning.app/sandworm`'s chain has a ShaderPass that flips the picture left-right:
`texture2D(tDiffuse, vec2(1.0 - vUv.x, vUv.y))`. Converted, each eye's image went through that flip.
That inverts its disparity, so the pair read as pseudoscopic on the panel. `three-keyframes` and
`webgl_postprocessing_unreal_bloom` read right on the same panel.

**The fix.** Flipping the screen is the same as drawing through the camera C·S, with
S = diag(−1, 1, 1). So, for a mirroring chain, the seed draws each eye as S·E·S with the projection
S·P·S: the eye's x offset and the frustum's x skew are negated. The page's own flip then turns that
into eye E of C·S, head motion included. Swapping the halves instead would fix a still pair but
invert the look-around.
- Order in `eyeProjection`: S·P·S first, then the view window, then the depth conversions.
- The display rig's pivot offset stays in the page camera's own axes.

**How it is found (`probeMirror`).** The probe looks at the picture, so it works however the page
mirrors: a pass's UVs, a flipped quad.
- **What is compared.** In a mono chain frame, two draws are made again, each into a 192-px RGBA8
  target of the shim's own: the chain's screen pass that was just drawn, and the scene by the page
  camera. The same 9 rows of the two are compared, each reduced to 64 bins and high-passed (minus a
  ±6-bin moving average). The shim's targets are always readable; the page's half-float or MSAA ones
  may not be.
- **Never the canvas.** The first version read the drawing buffer instead. On the panel it never
  reached a correlation (`mirrorCorr` null), where the same page decided on its first ask headless.
- **The main seed.** On the panel, sandworm seeded three targets a frame with the page camera: the
  scene, then two overlay scenes of one child each (points / lines, nothing in view). The probe drew
  the last one (`2 calls, 0 triangles, luminance 189..189`), found no structure, and fell back to
  not mirrored. Each seed now records what its own draw drew (triangles + points + lines). The one
  that drew the most is the frame's `main` seed, and the probe, the convergence estimator
  (`st.lastScene`), the mono replay and the flip all use it. Harness case
  `e-postfx-mirror-overlay`.
- **Why high-pass.** Compared raw, the sandworm page's vignette, grading and light gradients
  (left-right symmetric) matched its scene as drawn almost as well as mirrored (r 0.6 vs 0.8).
  High-passed, over its whole tour, as drawn stays near r 0 and mirrored reads 0.4–0.9; as drawn
  never won.
- **Deciding.** A reading that wins with r > 0.4 by 0.25 decides. A blank or ambiguous frame is asked
  again, at most 4 times a second. The page qualifies only once there is a decision.
- **Fallback.** Still undecided 3 s after the first ask means not mirrored, which is how every chain
  was drawn before, so a page that drew one frame and stopped still converts.
- **Cost.** Two extra 192 × 108 draws (the scene and one full-screen pass) and two reads per ask,
  usually one ask. The sandworm page decides on its first chain frame: r 0.88 mirrored vs 0.01 as
  drawn.
- **Diagnostics.** `state()` reports `chainMirror`, `mirrorCorr` ([as drawn, mirrored]), `mirrorAsks`
  and `mirrorWhy`, which says how the last ask ended. A blank frame names what each draw drew
  (calls, triangles, luminance range) and the frame's seeds.
- **Switches.** `chainMirror` is test only. `false` turns the probe off. `'force'` draws every chain
  mirrored whatever the probe found, live from the console with
  `__dxrAuto3D.set('chainMirror', 'force')`. That is how the panel confirmed the eye conjugation
  before the probe was fixed.

### PlayCanvas (engine 2.x, WebGL2 and WebGPU)

**Finding the app** (the sentinel's job; the first hit wins, and the core loads only then):

1. **Globals**: `window.pc.app`, `pc.AppBase.getApplication()`, `window.app` (when it is an
   AppBase). Searched in the microtask after the document's first WebGL `getContext`, at
   `DOMContentLoaded` / `load`, then every 500 ms, 40 times (once per document). There is no
   `window.pc` accessor, so `'pc' in window` stays false. supersplat-viewer 1.35.2 sets no
   `window.app`; it is found through route 2 (verified on the panel, 2026-09-26).
2. **ESM bundles with no global.** The first statement of the AppBase constructor is
   `AppBase._applications[canvas.id] = this`, a plain-object store keyed by the canvas id. The
   sentinel puts a **per-instance** `id` accessor on each candidate canvas; a read of it puts a
   one-shot setter for exactly that key on `Object.prototype`, for the rest of that task (removed
   at the next microtask checkpoint). The engine's assignment lands on the setter, which hands
   over `this` (the app) and re-creates the property as an ordinary own property, so the engine's
   store is unchanged. The constructor reads the id **before** it creates the context, so a canvas
   is armed at `readystatechange → interactive` (every `<canvas>` in the DOM, before deferred and
   module scripts run) and on its first WebGL or WebGPU `getContext`. A trap comes off once an app is found,
   on a `'2d'` context, or 10 s after `load`. (v0.4 wrapped `Element.prototype.id` instead: every
   element's id read paid for it.)

**Per-eye path.** This is the SDK adapter's recipe (`js/inline3d-splat-playcanvas.js`). The
adapter sets `camera.camera.xrViews = [RenderView, RenderView]`. Each view gets the runtime's
`projectionMatrix`, and a pose of camera **local** × `view.transform`. The local transform is used
because `Camera.updateViewTransforms` composes each view with the camera node's *parent*, so the
eye still equals camera world × `view.transform` (the attach pattern). Each view's viewport is
half of the SBS store. `setXrProperties` gets the fov, aspect, near and far read from the eye
projection, so that LOD and culling see the frustum the views actually have. The views are set on
`prerender`, after the page's update and before the engine syncs the hierarchy. On stand-down,
`xrViews = null`. When there is no `pc` namespace (every ESM app), the adapter builds its own
`RenderView`: the engine's class copied line for line (MIT), on the engine's own `Mat4` / `Vec4`,
reached from live instances. The engine's `XrManager` is never touched.

**Sizing.** The engine sizes the canvas only through `device.setResolution` (`resizeCanvas` and
`RESOLUTION_AUTO`'s per-frame `updateCanvasSize` both call it). While converted, the adapter
records what the page asked for and applies the SBS size instead. `canvas.width` is **not**
virtualised on PlayCanvas: the engine reads it internally (`device.width`, the back-buffer resize
check, `resizeCanvas`'s own compare), so it has to report the real store. Since v0.5.2 the eye is
sized from the element's device pixels, so the SBS store is the element's device size (3072 cap), larger than the mono store on a page that renders below device resolution:
page code that reads `canvas.width` directly sees the SBS width while converted (the engine's own
getters are what PlayCanvas apps use).

**A page that writes `canvas.width / height` itself** (v0.6.2). supersplat-viewer 1.37 sets
`app._allowResize = false` and sizes the canvas in its own `resizeCanvas` on the app's `framerender`
event, by assignment, whenever `canvas.width` differs from its size: on a converted canvas, every
frame (the SBS store is narrower than its own wherever the 3072 cap applies: 3840 px at 250 % on the
panel). `device.setResolution` never sees it. So while converted the adapter puts instance accessors
on the canvas: reads stay **real** (the engine reads `canvas.width`), and a write the adapter does
not make itself is recorded as the page's size (`st.L`), the SBS store kept (re-sized only when the
element's size gives another SBS size). The accessors come off at stand-down, after the mono store
is put back. Without them the viewer pulls the store back to its own size every frame (control
`ssv-webgl-trap-ctl`). `state()` counts the writes (`pageSizeWrites`).

**Gaussian splats.** A side-by-side eye has non-square pixels, and the engine's `gsplatCornerVS`
derives one focal length from the viewport width, which draws every splat at half height. The
SDK's `patchGsplatFootprint` rewrite is applied at `gl.shaderSource`, installed before the app's first
frame, because `ShaderChunks` is not reachable from an ESM app. Square pixels are unchanged by it
(the SDK measured MAE 2.5e-6). The sort and LOD stay centred on the page's camera node; the eyes
are offset from it by a few ipd × m2v.

| Page | Result |
|---|---|
| one enabled camera rendering to the canvas, meshes and/or gsplat | **3D** |
| `autoRender = false` (render on demand) | **3D**. The adapter sets `renderNextFrame` every session frame |
| WebGPU device | **3D** since v0.6.0 (see [WebGPU](#webgpu-v060)); before, 2D with `WebGPU device — the prototype drives WebGL2 apps only` |
| two or more cameras render to the canvas (UI camera, picture-in-picture) | **2D**, HUD reason |
| `CameraFrame` (the engine's post chain: SSAO, TAA, bloom, DOF, grading, vignette, fringing, sharpening) | **3D** since v0.6.2, the whole chain per eye (see [CameraFrame](#playcanvas-cameraframe-v062)); before, 2D with `CameraFrame / frame passes on the camera — needs per-eye targets (next)` |
| legacy post effects (`camera.postEffects`, the engine's `PostEffectQueue`: `posteffect-bloom` and friends, what PlayCanvas Editor apps use) | **3D** since v0.7.9, the page's chain run per eye, WebGL2 and WebGPU (see [legacy post effects](#playcanvas-legacy-post-effects-v079)); before, 2D. Still **2D**, HUD reason: an effect that reads the scene depth (`needsDepthBuffer`: SSAO, bokeh, outline), or a camera with a viewport `rect` |
| `framePasses` that are not one `CameraFrame` | **2D**, HUD reason |
| the page sizes the canvas by writing `canvas.width / height` itself (supersplat-viewer) | **3D** since v0.6.2: the writes are recorded as the page's size, the store stays side by side (below) |
| orthographic camera | **2D**, HUD reason |
| nothing 3D for the camera: its layers hold only screen-space UI (a 2D menu, a loading screen; playcanvas.com/examples `user-interface/*`) | **2D** since v0.7.4, `nothing 3D for the camera to render (screen-space UI only)`; re-checked on every activation attempt, so 3D content that arrives later converts (cases `pc-ui-only`, `pc-ui-then-3d`; immediate-mode lines count as 3D, `pc-ui-lines`). Before, two identical halves at half the horizontal resolution. The engine's MiniStats overlay is screen-space too (v0.7.5: with the examples' stats toggle on, those pages converted; `pc-ui-stats`), and the reason is logged once, not on every attempt |
| an engine without `Camera.xrViews` (before 2.20) | **2D** since v0.7.4, HUD reason (see [engine versions](#playcanvas-engine-versions-v074-v075)) |
| the app presents WebXR through `app.xr` | stands down (the immersive path owns it) |
| OffscreenCanvas / worker | not converted |

**What the PlayCanvas adapter cannot see.**
- An ESM app, with no global, on a canvas **created by script** after the document became
  `interactive` (`document.createElement('canvas')` then `new Application(canvas)`): its id is
  read before its context exists, so no trap is armed in time. It stays 2D and the sentinel says so
  in one console line when its globals search ends (~20 s; harness case `s-pc-dyn`). Closing it
  needs a parse-time `MutationObserver` (a cost on every page) or the engine-side hook below.
- An ESM app whose canvas id collides with a property that already exists on `Object.prototype`.
  That takes an id such as `constructor` or `toString`.
- An app constructed before `document_start`: never, for a content script.
- An app built on an **OffscreenCanvas in a worker**. There is no canvas id read on the main
  thread, and nothing to weave.
- An ESM app whose AppBase is constructed a second time on the same canvas id. The key is then
  already an own property of `_applications`, so the trap never fires. Only the first app is
  seen, which suits a one-session document anyway.
- Nothing else in the engine is reachable from a bare canvas. The tick is a closure, the device is
  created after the constructor and holds no back-pointer, and input handlers are bound
  functions. If the constructor trap ever stops working (an engine that renames `_applications`,
  or stores apps in a `Map`), the fix is an engine-side hook, not a smarter search. A one-line
  upstream change would do it: `AppBase` firing a `window` event or calling a registered global
  hook at construction, the way three.js announces renderers to `__THREE_DEVTOOLS__`. See the
  integration proposal.

### Babylon.js (7+ / 9.x; WebGL2, WebGL1, WebGPU) (v0.7.0)

**Finding the engine** (the sentinel's job; the core loads only then):

1. **The constructor trap (no global needed: ESM bundles).** The `ThinEngine` constructor assigns
   `this._gl = canvas.getContext('webgl2', …)`; `WebGPUEngine.initAsync` assigns
   `this._context = canvas.getContext('webgpu')`. When that `getContext` looks like Babylon's, the
   sentinel's `getContext` wrapper arms a one-shot, non-enumerable `_gl` (`_context`) setter on
   `Object.prototype` for the rest of that task (removed at the next microtask checkpoint).
   - **WebGL:** the context attributes are the engine's own options object, to which AbstractEngine's
     constructor has added `lockstepMaxSteps` and `timeStep` (7.x, 8.x, 9.x).
   - **WebGPU:** the call comes from `WebGPUEngine._initializeContextAndSwapChain`. The stack is read
     only on a `webgpu` getContext, which Babylon makes once per engine. The method name survives
     minification in all three versions. A page's small `Error.stackTraceLimit` (0 turns stacks off)
     would hide that frame, so the limit is raised to 16 for this one `Error` and put back as the page
     had it (v0.7.2, from David's review of #253). A limit the page made read-only is left alone.
   - **Any other getContext arms nothing** (v0.7.1, from David's review of #252). Before that, every
     WebGL / WebGPU context armed it, so for the rest of that task `'_context' in anyObject` was true on
     any page, and `_context` is a common private name. Corpus metric `bjsTrapArms`: 0 on every
     non-Babylon site. The engine's
   assignment lands on it; the setter re-creates the property as an ordinary own data property (the
   engine's `_gl` is then exactly what it would have been) and, when its receiver is a Babylon engine
   (`runRenderLoop`, `scenes`, `getRenderWidth`, `onNewSceneAddedObservable`), hands it over. Any other
   object that assigns `_gl` / `_context` in that task gets an ordinary own property, as it would have
   without us. The core loads inside the engine constructor, before the page has a scene.
2. **Globals (UMD pages, the CDN build).** `BABYLON.EngineStore.Instances`, in the same globals
   search as PlayCanvas's (the microtask after the first WebGL context, `DOMContentLoaded` / `load`,
   then every 500 ms, 40 times). It finds an engine the trap cannot: one built on a WebGL context the
   page created itself in an earlier task (`new Engine(gl)`, harness case `bjs-global`).

The adapter hooks every scene of the engine (`engine.scenes`, then `onNewSceneAddedObservable`):
`onBeforeRender` / `onAfterRender` (the frame hooks), `onActiveCameraChanged`, `onDispose`, and the
scene's own `addCamera` (to wrap `TargetCamera.prototype.setTarget` before the page's setup calls it).

**Per-eye path: the engine's camera rig.** This is how Babylon's own WebXR camera renders two views,
so the engine already knows how to draw a camera with rig cameras: `Scene._processSubCameras` renders
the scene once per rig camera, into its viewport. While converted, the page camera gets
`cameraRigMode = RIG_MODE_CUSTOM` (22: no rig maths of the engine's own) and two eye cameras in
`_rigCameras`:
- **The eye cameras** are instances of the engine's base `Camera` class, reached from the page
  camera's prototype chain (`getClassName() === 'Camera'`; an ESM page gives us no namespace), added
  to the scene as WebXR's are. Viewport `(0, 0, 0.5, 1)` / `(0.5, 0, 0.5, 1)`.
- **Projection:** frozen (`freezeProjectionMatrix`) on a matrix of their own, rewritten in place.
- **View:** recomputed on every `getViewMatrix()` from the page camera's CURRENT world matrix, so a
  camera the page moves in `onBeforeRender` (after `camera.update()`) is followed in the same frame.
- **Change detection:** a rewrite that changes a value bumps the matrix's `updateFlag`
  (`markAsUpdated()`); the scene's transform cache and every effect's uniform cache key on it.
- **Before the first 2-view frame** both eyes get the page camera's own view and projection: the
  flat picture, never a blank tile.

What the engine then does per eye on its own: shadow maps, render targets and the scene's render
target textures, a fullscreen GUI (a layer: flat per eye), utility layers (gizmos:
`UtilityLayerRenderer` swaps the rig cameras' scene), and post-processes (the page camera's chain is
cascaded to the eye cameras by `_cascadePostProcessesToRigCams`; each eye runs it at the canvas's
size into its half, as Babylon's side-by-side stereo cameras do). Stand-down puts the camera's rig
mode back and disposes the eye cameras (their post-process list emptied first: never the page's).

**Handedness and depth conventions.** The runtime's poses and projections are GL's (right-handed, the
eye looks down −Z, clip z −1..1). Babylon is left-handed unless `scene.useRightHandedSystem`. With
H = diag(1, 1, −1):
- eye world = camera world × H × pose × H (for a right-handed scene, H is the identity);
- eye projection = P × H, then the engine's own conventions: `useReverseDepthBuffer` negates the z
  row (Babylon swaps near and far), and a half-z-range engine (`isNDCHalfZRange`: WebGPU) maps the z
  row to 0..1 (z := (z + w) / 2);
- the core's `eyePose` (the display rig's pivot) and estimator get the camera's world × H (the
  runtime's camera convention).

**Sizing: the element's device pixels, through the engine's hardware scaling level.** The side-by-side
store is the element's device size, each eye half of it (the core's rule), but reached UNIFORMLY through
the engine's own hardware scaling level (`_hardwareScalingLevel` = the page's level / s, then the
engine's `resize()`), not by sizing a store the engine does not know about. Babylon picks in store
pixels (`CreatePickingRayToRef` divides the pointer's CSS px by the hardware scaling level, against
`getRenderWidth()`), so the store must stay what `resize()` makes of the level; then picking stays exact.
- **Why.** Babylon's default (`adaptToDeviceRatio` false) renders at CSS pixels. On the panel
  (2026-11-06) the default playground converted at its own store, `SBS 636x495 (eye 318x495)`: heavy
  aliasing, and the sphere read flat (its relief is a pixel or two of disparity at that size). The
  same page at DPR 2 in the harness (`bjs-dpr2`) now converts at 2560 × 1440 for a 1280 × 720 CSS
  canvas, hardware scaling 0.5, and `scene.pick` at the canvas centre still hits the sphere there.
- **Never below the page's own density;** capped by the zero-copy width (`maxSbsWidth`, 3072), the
  context's limits and the area cap (`maxSbsArea`) the same way (uniformly: the eye's aspect is kept, as
  the core does since v0.7.11). Harness case `bjs-cap`: 1024 × 576 from 1280 × 720.
- **A fullscreen GUI laid out in pixels** (an `AdvancedDynamicTexture` on a scene layer, without
  `adjustToEngineHardwareScalingLevel` or an ideal size) keeps the page's density: its controls are
  sized in store pixels and would shrink by the same factor (`bjs-gui`). State: `pixelGui`.
- **A page that sizes its store itself** (not `engine.resize()`: store ≠ CSS size / hardware scaling
  level at go-live) is left as it is. State: `followsResize`.
- While scaled, the page's own `setHardwareScalingLevel()` is recorded (an own method on the engine for
  that time) and re-scaled; stand-down puts the page's level back and resizes. `state()` reports
  `scale` (× the page's density) and `hwScale`.

**Pages that stop drawing.** A page whose render loop stopped (render on demand) for two session
frames gets the scene re-rendered: `scene.render(false, true)` (cameras not updated, animations not
advanced; the page's `onBeforeRender` observers do run, which is why it is used only then). On WebGPU
the replay is bracketed by `engine.beginFrame()` / `endFrame()`: the engine submits only there.
Re-enabling, flipping from idle and the mono frame after a stand-down use the same replay, deferred
to the next animation frame and skipped when the page drew meanwhile (never from inside a render).

**WebGPU.** The same rig. The surface is the device and canvas context (`engine._device`,
`engine._context`, read live); its flush is the engine's own `flushFramebuffer()` (it ends the
current pass and starts new encoders, so the rest of the frame goes on), so the out-cover read in
`onAfterRender` sees this frame. The engine configures the canvas with `COPY_SRC`. Harness cases
`bjs-gpu`, `bjs-gpu-kill`. Not yet seen on the panel.

| Page | Result |
|---|---|
| one scene, one active camera (ArcRotate / Universal / Free / Follow / any `TargetCamera`), drawn to the whole canvas | **3D**, at the element's device pixels |
| `scene.useRightHandedSystem`, `useReverseDepthBuffer` | **3D** (harness `bjs-rh`, `bjs-est-rev`) |
| a fullscreen GUI (`AdvancedDynamicTexture`), utility layers (gizmos) | **3D** scene, the GUI flat per eye (`bjs-gui`; at the page's own density when laid out in pixels); gizmos not yet in the harness |
| spatial post-processes (`DefaultRenderingPipeline` bloom / FXAA / image processing / sharpen / grain / chromatic aberration, a page's own `PostProcess`) | **3D**, the chain per eye (harness `bjs-fx`) |
| the geometry buffer (`enableGeometryBufferRenderer`: GI with `GIRSMManager`, IBL shadows, SSAO2 / SSR forced onto it) | **3D, EXPERIMENTAL**: the G-buffer is drawn again for the second eye (`bjs-gbuf`; below). IBL shadows' temporal accumulation stays one history for both eyes |
| depth of field, SSAO on a depth renderer, SSAO2 / SSR / motion blur on the prepass renderer (drawn once per frame with the page camera) | **2D**, HUD reason (`bjs-flat-dof`) |
| a temporal post-process (TAA, motion blur, SSR: one history for both eyes) | **2D**, HUD reason |
| render on demand (the page's loop stops) | **3D**, idle frames re-rendered |
| WebGPU engine | **3D** since v0.7.0 (`bjs-gpu`); WebGPU snapshot rendering stays **2D** |
| an orthographic camera | **2D**, HUD reason (`bjs-flat-ortho`) |
| several active cameras (`scene.activeCameras`: split screen, a UI or minimap camera) | **2D**, HUD reason (`bjs-flat-two`) |
| a camera that draws into part of the canvas (a configurator under its UI: Nike By You, viewport `(0, 0.39, 1, 0.61)`) | **3D**: each eye draws into the same sub-rectangle of its half, at the page's framing (`bjs-vp`; below) |
| a camera that renders into a texture, or one with its own rig (stereoscopic / VR cameras) | **2D**, HUD reason |
| two scenes rendering to one canvas (an overlay scene with `autoClear` off) | **2D**, HUD reason |
| `scene.customRenderFunction` | **2D**, HUD reason |
| the page switches `scene.activeCamera` while converted | **3D**: the eyes move to the new camera at once (from the setter), or back to 2D when it does not qualify |
| the page asks for WebXR (`createDefaultXRExperienceAsync` and an `immersive-*` session) | stands down (the core's `requestSession` wrapper) |
| an engine on an OffscreenCanvas / in a worker, `NullEngine`, Babylon Native | not converted |

**A camera that draws into part of the canvas.** A configurator often keeps its 3D in the top of a
canvas and its UI over the rest: Nike By You sets `camera.viewport = (0, 0.39, 1, 0.61)` once its
builder opens (panel, 2026-11-06: it went live, then back to 2D on the v0.7.0 draft's "part of the
canvas" rule). Each eye now draws into the same sub-rectangle of its half (eye i: `x = i/2 + x/2`,
`width = w/2`, the same `y` / `height`). The rig declares the WHOLE canvas's vertical FOV,
`2·atan(tan(fov/2) / h)`, so the runtime's eye projections cover the canvas, and each is scaled to the
sub-rectangle (x row × 1/w, y row × 1/h). The page's own framing on its viewport, the camera's axis
through its centre, and the same physical disparity as on the whole canvas. Harness case `bjs-vp`: a
marker above the axis lands at the page's own projection (91.5 px vs 91.6), nothing is drawn below the
viewport.

**The geometry buffer, per eye (EXPERIMENTAL, `T.bjsGBuffer`).** `enableGeometryBufferRenderer()` is
gathered once per frame (`Scene._gatherRenderTargetsStage`) and drawn in the first eye's pass only (the
scene resets its render-target list after each camera), so the second eye sampled the first eye's
G-buffer. The adapter queues it again from `onBeforeCameraRender` of the second eye, before that pass
draws its render targets. What samples it in the eye's own pass then sees that eye's view:
- `GIRSMManager`: its GI pass runs in `onBeforeDrawPhase`, per camera.
- IBL shadows and SSAO2 / SSR forced onto the G-buffer: post-processes, cascaded to the eye cameras.

Two engine facts needed handling:
- **Viewport-mapped passes.** With a post-process chain, the eye renders the scene into the chain's FULL
  texture, as the page camera does. But some passes map their textures through
  `scene.activeCamera.viewport`: SSAO2's combine samples `uv = viewport.xy + vUV · viewport.zw`, and
  GIRSM resets the viewport from it mid-pass. So for the rest of its pass the eye camera reports the
  PAGE camera's viewport. The chain's last pass still draws into the eye's half: `_finalizeFrame` is
  wrapped per scene to put the engine's viewport back first. Without this the first try drew each
  eye's SSAO picture stretched over half its width.
- **History (IBL shadows).** Its accumulation output is drawn after every G-buffer draw (so per eye).
  Its history is copied once per frame, at frame start: `oldAccumulationRT` (the last output) and
  `oldLocalPositionRT` (the last G-buffer positions). The G-buffer's velocity always refers to the
  view drawn before, i.e. the other eye:
  - the left eye's history and velocity both refer to the right eye of the previous frame: consistent;
  - the right eye's velocity referred to the left eye, but its history was still its own.

  Both copies are now made again before the right eye's pass (`T.bjsIblHistory`), so each eye
  reprojects the other eye's accumulated shadows through the velocity, as a TAA follows a moving
  camera.

Harness cases:
- `bjs-gbuf`: SSAO2 on the geometry buffer, the pair matches at the fake's shift with residual 0.44.
- `bjs-gbuf-shared` (A/B, `bjsGBuffer: 'shared'`): the second draw left out, residual 1.60.

Live, headless with the fake session, both playground samples convert: `#VW8IG3#156` (GIRSM, the
right lighting per eye against its 2D frame) and `#8R5SSE#587` (IBL shadows).

**Render targets the page draws from its camera, per eye (v0.7.1, `T.bjsCustomRT`).**
`scene.customRenderTargets` are drawn once per frame, from the page camera, before any camera's pass.
A material that samples one at `gl_FragCoord`, a screen-space refraction for example, then shows both
eyes the same mono picture.
- **Found on the panel** (Nike By You, 2026-11-06). Its translucent parts sample its
  `shared_refraction_texture`, so the shoe showed a flat "transparent texture" in 3D.
- **The fix.** Each such target is queued into each eye's pass, as the geometry buffer is. It is then
  drawn again with that eye's view, right after `onBeforeCameraRenderObservable`. This covers every
  target with no `activeCamera` of its own, redrawn every frame (`refreshRate` 1), with a non-empty
  render list. The mono draw stays: the page may read it between frames, and Babylon's `GPUPicker`
  reads its picking texture right after that draw.
- **Cost.** Each such target is drawn three times a frame instead of once, and its observables fire
  three times. The frame-rate guard covers a page where that is too much.
- **Targets with a view of their own are drawn once (v0.7.2, `T.bjsCustomRTOwnView`, from David's
  review of #253).** Some targets set their own view in `onBeforeRender`, one that no eye changes:
  Babylon's `ReflectiveShadowMap` (`GIRSMManager`'s MRT, drawn from the light, as on playground
  `#VW8IG3#156`), a cube probe. Drawn per eye, they only repeat the mono draw.
  - A probe on each queued target reads the view and projection it is drawn with in each eye's pass,
    after every `onBeforeRender` observer (`ObjectRenderer.onBeforeRenderingManagerRenderObservable`,
    7.x to 9.x).
  - When both eyes drew it with the same view, neither eye's own, while the eyes' views differ, three
    frames running, the target is left to the scene's single draw. It logs `render target <name> draws
    from a view of its own …`.
  - A mirror (a view of its own, but the reflected eye's) and a screen-space refraction (the eye's
    view) stay per eye.
  - Static bakes were never redrawn (`refreshRate` 0). `ReflectionProbe` does not use
    `customRenderTargets`.
  - **The decision is re-checked (v0.7.8, `T.bjsCustomRTOwnViewRecheck`, from David's review of
    #257).** A target left to the scene's single draw is no longer drawn in the eyes' passes, so the
    check moves to that single draw: drawn with the page camera's view three frames running (a target
    that switched from a light to the camera), it is released and drawn per eye again. It logs `render
    target <name> now draws from the camera …`.
  - **A probe goes with its target (v0.7.8, `T.bjsRtProbeDispose`).** It is dropped on the target's
    `onDisposeObservable`, not kept until the rig is removed. `state()` reports
    `customRtOwnViewReleased` and `customRtProbes`.
- **Harness.**
  - `bjs-refr`: a window in front of the scene samples such a target at `gl_FragCoord`. The pair
    matches at the fake's shift through it (residual 0.04). `bjs-refr-mono` (A/B, not drawn per
    eye): residual 5.19.
  - `bjs-rt-own`: next to it, a target drawn from a fixed light view, as `ReflectiveShadowMap` is. It
    is drawn once a frame over the last 40 frames, and the window still matches per eye.
    `bjs-rt-own-ab` (A/B, the probe off): three times a frame.
  - `bjs-rt-own-cam`: the same light target switches to the camera's view after it was recognised. It
    is released once and drawn three times a frame again over the last 40 frames.
    `bjs-rt-own-cam-ab` (A/B, no re-check): never released, once a frame.
  - `bjs-rt-own-dispose`: the page disposes the light target. One probe is left, the refraction
    target's. `bjs-rt-own-dispose-ab` (A/B, kept on dispose): two.

**Eye targets: each eye renders like a mono frame (`T.bjsEyeTarget`).** An eye drawn straight into
half the canvas breaks every screen-space lookup keyed to the render target, `uv = gl_FragCoord.xy /
getRenderWidth()`. The IBL shadows material plugin read the left / right HALF of the eye's own shadow
image (panel, 2026-11-06: the ground shadow under playground `#8R5SSE#587` differed between the eyes,
"a glitch"). GIRSM's plugin without a chain, depth peeling and a transmission pass work the same way.

So each eye renders into its own target, the size of its viewport, and a pass copies it into its half:
- the slot is Babylon's own rig post-process, `_rigPostProcess`, cascaded after the page's chain
  (`_cascadePostProcessesToRigCams`; `isIntermediate` is cleared: the cascade marks a lone pass
  intermediate, as for a VR rig);
- the copy is NEAREST and 1:1, MSAA as the canvas has it;
- in its own target the eye's `gl_FragCoord` and `getRenderWidth()` are the eye's.

It is built from the page's own `PostProcess` class (the `BABYLON` namespace, or any post-process
instance in the scene) and our own copy shaders, `dxrEyePass`: GLSL for WebGL, WGSL for WebGPU. They
are registered through the engine's public `Effect.RegisterShader` (7.x / 8.x / 9.x), reached from any
compiled effect. The engine's `pass` shader is registered lazily, so it cannot be relied on. The pass
is attached once ready.

Not available yet: no `PostProcess` class or no compiled effect reachable. A page can go live before
its first material compiles (Nike By You on a fast load, panel 2026-11-06: the shoe looked subtly
different per eye again). Since v0.7.1 the targets are tried again about once a second, for a minute,
and come on once an effect has compiled. Until then, and for good in a tree-shaken ESM bundle with no
post-process at all, the eyes draw straight into their halves. `state()` reports `eyeTargets`.

Harness cases:
- `bjs-ss`: a backdrop coloured by `gl_FragCoord.x / renderTargetSize.x` shows the same ramp in both
  halves (2 → 253).
- `bjs-ss-direct` (A/B, eye targets off): the halves read 1 → 127 and 128 → 254.
- `bjs-gpu-ss` / `bjs-gpu-ss-direct`: the same on a WebGPU engine (a WGSL backdrop, the WGSL pass):
  2 → 253 in both halves, against 1 → 127 / 128 → 254.
- `bjs-ss-late` (v0.7.1): the meshes come 1.5 s after the first frame, so nothing has compiled when
  the page goes live. The targets come on after a retry, and both halves read the same ramp. On
  v0.7.0 the targets never came on (1 → 127 / 128 → 254).
- `bjs-fx`, `bjs-global`: still pixel-exact at the fake's shift (residual 0.00) through the pass.
- Live, headless: playground `?webgpu#8R5SSE#587` (IBL shadows on WebGPU) showed the other eye's
  ghost without the WGSL pass, and matching shadows with it.

**What the Babylon.js adapter cannot see.**
- An ESM page that builds its engine on a WebGL context it created itself in an earlier task
  (`new Engine(gl)`), with no `window.BABYLON`: the trap is gone by then and there is no global.
- An engine created before `document_start` (never, for a content script).
- Not yet verified on the panel. The harness drives Babylon 9.32.0 only; 7.x / 8.x share the code
  paths used here (`_gl` assignment, `RIG_MODE_CUSTOM`, `_processSubCameras`), not run.

### Globes and 3D maps (raw WebGL, v0.8.4)

A globe or a 3D map is usually not built on an engine the adapters above know: it is a renderer of
its own on a bare WebGL context. It is recognised by **what it draws**, never by its site: two new
parts, kept apart so the generic one can be shared,

- `gl-tap.js`, the **generic WebGL tap**: wraps one context (own, non-enumerable properties on that
  context and on its `ANGLE_instanced_arrays` / `OES_vertex_array_object` / `WEBGL_multi_draw`
  objects; nothing on any prototype), reports each page frame, draws the side-by-side pair and
  replays a frame (below);
- `globe-adapter.js`, the **globe part**: recognition, the world rig, the focus rule.

**How a context reaches it.** The sentinel notes every bare `webgl` / `webgl2` context (at most 8)
and, 3 s after the first, hands them to `core.globe.consider()`; on a page with no engine that is
when the core loads. A canvas another adapter tracks is left alone (`g-globe-three`). The tap then
watches the context's frames; recording for replay starts only once the canvas is recognised.

**Recognition: a tiled world.** A frame qualifies when it draws, on screen, at least 12 draws that
each carry their own clip matrix (one camera, many model origins: the relative-to-centre tiles every
globe / 3D-map renderer uses for float precision at planet scale), the tiles' origins lie on one
surface (a least-squares plane in clip space `(u, v, w)`, median residual under 12 % of its depth)
and that surface has relief in view (far tiles at least 1.15 × as deep as near ones). Six qualifying
frames recognise the canvas for the rest of the page. What never qualifies: an engine's layout (one
view-projection for every draw plus per-draw model matrices: `g-globe-split`), an orthographic 2D
map (no clip matrix at all: `g-globe-ortho`), a perspective map seen straight down on flat ground
(no relief: `g-globe-flat`). Google Maps draws its plain 2D map and its flat satellite view in a
worker the shim never enters, so those stay 2D there whatever the rule says.

**The rig: a world.** The adapter answers `ad.world()` (a new optional hook), and the core latches
the open scene at once: camera rig, fixed focus, real scale (`metersToVirtual` 1, converged
`openSceneConvM` ahead), decided once for the page and kept, whatever the page's own controls do.
The runtime returns off-axis eyes for that rig; the adapter reads each eye's horizontal frustum shear
`k = −P[8]` (the NDC shift of content at infinity) and hands the tap `{ k, C }`. The page's own
controls drive everything; nothing of ours is drawn or added.

**How the pair is drawn (gl-tap.js).** Each screen draw is issued once per eye into its half
(viewport halved, scissored to the half, the page's own viewport and scissor mapped into it):

- a draw with clip matrices: each one is replaced for that eye by `M' = M + k · (row3 − C · e_w)`
  (row 0 only; `e_w = (0, 0, 0, 1)`), i.e. clip `x' = x + k · (w − C)`: content at view depth `C`
  stays put, content at depth `z` moves `k · (1 − C / z)` of NDC. That is an eye shifted along the
  camera's x axis with its frustum sheared to converge at `C` (`k = P00 · e / C`). Only row 0
  changes, so depth conventions and engine jitter are untouched. The shear is in the matrix, not a
  viewport shift, so each half is a complete frustum: **no seam** (the spike's ~50 px gap at the
  centre came from shifting the viewport);
- a draw with no clip matrix (screen-space labels, icons, pins, full-screen passes) goes into both
  halves unchanged: **at the glass, in both eyes**; one that samples a texture the tap itself filled
  side by side is copied through once instead;
- other framebuffers (shadow maps, atlases, picking) are left alone; a scissored clear is issued per half.

Every piece of state the page can read back is restored after each draw.

**The focus (the comfort rule).** `C` is the depth of the **surface at the centre of the view**: a
plane through the drawn vertices the tap samples around the centre (the first bytes of every vertex
buffer upload are kept, and each tile's first vertices are read with the draw's own layout and
transformed by its matrix), read on the view axis; failing that, their median depth at the centre;
failing that, the plane through the tile origins (a tile's origin is often a bounding-box corner
well off the surface). Never more than 2 × the nearest surface in view (its 10th percentile), times
the user's Focus. A pure function of the page camera and what it draws: no estimator, no easing,
nothing to hunt. Then content at depth `z` sits at `k · (1 − C / z)`: 0 at the centre of the view,
`k` at infinity (the open scene's comfort, a quarter of the viewer's IPD at the default depth) and
at most `−k` for the nearest surface, at every zoom from the whole globe to street level.

**The focus follows the camera in the same frame.** The focus is read from a frame's vertices when the
frame ends, after its draws; on its own that shears every frame with the PREVIOUS frame's camera (during
a wheel zoom each frame one camera step late, then a second jump when the next frame or a replay
catches up: the panel's "laggy zoom"). The tap hands the adapter the camera's move at the first tile
the previous frame drew too (`M_now · M_prev⁻¹` of that tile, the same for every tile); the surface
plane the focus was read on is moved with it and read on the new view axis before the frame's first
sheared draw. What a camera move cannot carry (new tiles, a jump of the estimate) is caught when the
frame ends: a frame whose focus is off by more than 1 % is drawn again at once, in the same task.
`T.globeFocusFollow` false is the first cut's behaviour (A/B).

**Labels and icons on top of what they name.** A screen-space draw after the world's draws in the same
frame, with blending on and no clip matrix (labels, icons, pins: Google Maps draws them from pixel
coordinates and a data texture) is drawn through a shadow program: the page's vertex shader with its
`main()` wrapped, which moves `gl_Position.x` by an NDC shift read bilinearly from a per-eye table of
16 × 24 screen cells, and the page's fragment shader (uniform values copied over with `getUniform`
when the page changed them, attribute locations and uniform-block bindings kept). A cell's shift is
the disparity of the nearest surface a label there may stand over: this frame's label vertex samples
(48 a draw, from the kept head of each vertex buffer and from 96 slices spread over the rest of a big
upload, so a tower deep in a photogrammetry tile is seen) within a soft footprint in NDC, never in
drawing-buffer pixels (half a cell to each side, 0.14 under the label, 0.03 over it; a sample outside
it counts as farther the further out it lies), floored by the surface plane at the bottom of the
footprint, brought 3 % nearer, then a [1 2 1] blur over neighbouring cells (v0.8.5, after the vertex
fix below: no extra lift, no min over neighbouring bands, a weaker penalty across the row). (A first cut measured its footprint in drawing-
buffer pixels: on the panel's 2:1 store of 4152 × 1581 it was a third of the size tuned headless, and
the labels landed 2–3 px BEHIND the ground; panel atlas check, 2026-11-28.) Limits: the tap cannot tell where a label
is or which quads form it (the page's shader places them), so the depth is that of the nearest
surface in the label's screen region, not of the object it names: a label next to a much nearer
building floats at that building's depth; the field is smooth, so the two ends of one label can
differ by a pixel or two; a buffer uploaded before the tap was installed has no vertex samples until
the page uploads it again (WebGL 1 cannot read it back). `T.globeLabels` false keeps them at the glass.

**Cost.** A replay used to save and restore the context state with ~130 `getParameter` calls, each a
synchronous round trip to the GPU process (~50 ms a replay, and a tracked viewer asks for a replay in
nearly every frame the page does not draw); the state is now a shadow the wrappers keep. A sheared
draw's viewport, scissor and matrices are put back lazily (at the next point anything could read
them), pass-through wrappers are one layer, and an eye-pair replay waits while the page is drawing
frames of its own (its next frame takes the new eyes). Still: every 3D draw is issued twice and every
call is recorded for replay; on the synthetic page a converted frame's CPU time is ~20 ms against
~3–10 ms in 2D (`g-globe-zoom-cost`, noisy on a shared box).

**Replay.** A map draws only when something changes. Where the core needs a frame the page did not
draw (the flip, the first stereo frame, every step of the depth fade, an eye pair that moved, the
out-cover and the mono frame of a turn-off) the tap replays the page's last screen frame from its
recorded calls (arguments copied; object creation / deletion, queries, shader work and texture
uploads are never replayed), through the same wrappers, so the replay is side by side or mono as
needed. The context state is saved before and restored after, and GL errors a replay raises are
drained so the page never reads them.

**Harness** (`cases/globe.mjs`, page `pages/globe-tiles.html`: raw WebGL, 256 tiles with their own
model-view-projection in two passes, a sky and labels / pins with no matrix, a 2D overlay canvas,
render on demand, tile origins 150 units below the ground, vertex buffers streamed again after 5 s):

- `g-globe-live`: recognised and live as a world (camera rig, open scene latched with the globe
  reason); at three camera distances the halves show disparity by depth (far behind, near in
  front), bounded by the rule above, no vertical disparity, no seam at the inner edges, the
  magenta labels at identical positions in both halves; the surface at the centre of the view
  within 1 px of the glass, focus read from the drawn vertices;
- `g-globe-golive-off`: the page idle (render on demand) at go-live and at turn-off: the frame
  committed before the layer is the side-by-side store under the cover, no raw pair is committed at or
  after the close, and the page drew nothing itself meanwhile (the frames came from replay);
- `g-globe-flat`, `g-globe-ortho`, `g-globe-split`: never converted (no session);
- `g-globe-three`: a three.js page is converted by the three.js adapter, the globe part stays out;
- `g-globe-zoom` (`?clear=1`, eased wheel zoom, a swaying tracked head, session frames before the page's): every page frame
  sheared with the focus of its own camera (or re-drawn at once with it), the ground at the centre within 0.5 px of the glass
  through the zoom (first cut: −2.4 px / +1.5 px jumps on the first frame of each wheel step; `ZOOM_AB=off`), no eye-pair replay
  while the page draws; `g-globe-zoom-cost` reports a frame's cost (`COST_AB=off|v083`, `PROFILE=1`);
- `g-globe-labels` (`?labels=top`: labelled yellow roofs, glyph-atlas text and icons in pixel coordinates, blended, one draw
  each): every label at or in front of its roof (first cut, at the glass: up to 5 px behind it; `LABELS_AB=off`), its ends and its
  icon moving alike, still when the map is still, never behind its roof while panning.

**Live, headless (stock Chrome, the dev build, the fake inline-3D session with the runtime's camera
rig model; no sign-in, no API key).** `test/gl-level/globe-live.mjs` drives Google Maps into Globe view
+ 3D and grabs the side-by-side store in the drawing task; `disparity.py` block-matches the halves.
Horizontal disparity in eye pixels (640-px eye; + = behind the glass; the rule's bound is ±18 px at
the runtime model's eye shear k = ±0.0285, ±10 px at globe scale where Maps widens its field of view):

| view (Google Maps, Globe view + 3D) | focus C | p5 .. p95 (min .. max) | vertical (median dy) |
|---|---|---|---|
| whole globe ("space" zoom, Europe / Africa) | 2.2·10⁷ m | −1 .. +1 (−1 .. +2) | 0 |
| region (California / France) | 1.7·10⁶ m | −3 .. +2 | 0 |
| city, Paris, 900 m, 39° tilt | 1.86 km | −5 .. +3 (−6 .. +4) | 0 |
| city, San Francisco piers, 836 m, 39° tilt | 1.18 km | −7 .. +1 (−8 .. +3) | 0 |
| city, after a Ctrl+drag tilt toward the horizon | 1.30 km | −18 .. 0 (−23 .. +10) | 0 |
| street (San Francisco, ~80 m to the roofs) | 77 m | −12 .. +1 (−16 .. +2) | 0 |

Converted: terrain, the photorealistic 3D buildings, the globe; labels and pins in both eyes at the
same place (at the glass); no seam (each half shows a full frustum; the unfilled band at the left of
each half is where Maps itself does not draw, under its own left rail / side panel, and lands back
under that panel in the woven picture). Frame rate during a scripted pan: 2D 34.9–47.1 fps (four
runs), converted 18.6–40.6 fps (five runs; median 21): every 3D draw is issued twice, and the
photorealistic mesh is vertex-heavy. The plain 2D map and the flat satellite view are drawn by Maps
in a worker: the shim never sees them and they stay 2D.

Explained and fixed in v0.8.5: on the San Francisco views the zero of disparity sat ~2–3 px (crossed) off
the centre of the view: the tap divided Maps' quantised positions by a `.w` that is not a weight (see the
v0.8.5 changelog).

**Fragility.** Nothing here names a site, a function or a property of one: recognition, the focus
and the pair only read WebGL calls. What a renderer change can break: a renderer that stops giving
each tile its own clip matrix (one shared view-projection plus model matrices) stops qualifying and
stays 2D; clip matrices delivered through uniform buffers or vec4 arrays are not seen (Google Earth
on the web works that way, below); a renderer that moves its 3D drawing into a worker
(`OffscreenCanvas`) is out of reach of a main-world shim; draws made with `WEBGL_multi_draw` are
drawn once, flat.

**Google Earth on the web: not converted.** Its renderer runs on the MAIN thread (no worker
injection would be needed) and draws its 3D into the default framebuffer, but it does not draw a
tiled world the way this part recognises one: a shared projection (`uProjectionMatrix`, uploaded once
per frame), an affine model-view and per-mesh matrices with data packed into their last row, the clip
position assembled inside shader functions (`1000.0 * pos_in_clip * ComputeMasking(masks)`), and an
inverse projection (`matrixEyeFromClip`) for the sky. Measured: the tap sees ~27 clip draws per frame
but one tile origin, so the page is never recognised and stays 2D, untouched. A probe that sheared only
the projection matrix (spike hook, `--only '^uProjectionMatrix$'`) made the terrain and buildings
vanish: the projection is not the last word on the position there. Converting it would need the
shader's data flow (which matrix reaches `gl_Position`), uniform names for programs linked before the
tap is installed, and a recognition of its own: out of scope here.

### Pages no engine adapter recognises: the GL level (v0.9.0, `gl-adapter.js`)

The fallback for a **WebGL2** canvas whose engine none of the adapters above recognises (first target:
Sketchfab's viewer, its own engine, embed iframe and model page). Decided by **behaviour**, never by a site
list: the adapter watches the canvas's WebGL calls and converts only a canvas drawn with a perspective camera.

**Taking a canvas.** The sentinel wraps the hooked calls (`GL_HOOKS`) on every WebGL2 context **at its
creation** (own properties of that context, never a prototype): engines cache method references when they
build their programs (Sketchfab does), so a wrapper installed later never sees their uniform uploads. Every other
state-setting call is wrapped the same way, for the replay below (measured on Sketchfab:
every `uniform*()` setter but `uniformMatrix4fv` went past an own property installed 8 s after load,
`test/gl-level/probe-cache.mjs`). Until the core attaches handlers the wrappers only forward, and record four
things that cannot be read back later without a round trip (a texture's size and format, a uniform location's
name, a buffer's size). 2 s after the context was created (re-checked every
2 s, 30 times), a canvas in the document bigger than 300 × 150 that no adapter has claimed is handed to the
core's bare-WebGL arbiter (`signal('WebGL')`: on such a page the core is parsed), which gives it to the globe part
first and to this adapter when the globe part gives it away (see [one hand-off for both bare-WebGL
routes](#v090-the-gl-level-own-engine-model-viewers-one-hand-off-for-bare-webgl-the-return-from-2d)). An engine adapter that claims
the canvas later wins: the GL-level adapter backs off for good (`core.claims`, harness `gl-three-untouched`).
`cfg.engines.gl === false` turns it off.

**Drawing each eye.** The page keeps drawing its own mono frame; the camera-dependent draws are issued once
per eye:

| draw | per eye |
|---|---|
| with the **camera** into a target shaped like the screen (the page's aspect, ≥ 0.45 × its width): a *seed* | twice: the page's target, then its **twin** |
| into any target that samples a chain texture (bloom mips, SSAO, TAA history, refraction, resolves by blit) | twice, eye 1 with every chain texture swapped for its twin |
| to the **screen** | once into each eye's offscreen *screen* (the page's own size, its viewport untouched: a pass that reads `gl_FragCoord` sees 2D coordinates), composed into the halves of the 2:1 store at the frame's end |
| anything else: shadow maps, environment / PMREM passes, picking | once, as drawn |

So each eye has the whole pipeline at the page's own resolution, and post-processing runs per eye with no seam.
**The camera** is recognised by value: a `mat4` uniform of the vertex shader that projects (a pure P, or a VP /
MVP) and whose y : x focal ratio is the target's aspect, which keeps a square spot-light shadow projection out
(Sketchfab uploads one to the same programs). Per eye it becomes `P_eye · inv(E)` (`· inv(P) · C` for a VP / MVP):
`E` is the core's located eye in the page camera's space (`core.eyePose`), `P_eye` the page's own P with the
runtime's per-eye shears added and its focal made the eye's: on the camera rig the page's times the runtime's (a lean
in), on the **display rig the runtime's own**, so the virtual display exactly fills each eye's image whatever the
eye position. The depth row is **re-fitted per eye** (`eyeDepth`): the page's near / far moved by the eye's own
depth offset (the same planes in the scene, so a pass that linearises the depth with the page's near / far reads
the eye's depth shifted by that offset), widened until every read subject point inside the eye's frustum lies
between 0.8 x the nearest and 1.1 x the farthest of them. The page's planes only ever widen; nothing is clipped by
them. The convention is kept (the new row maps the eye's planes onto the values the page's planes had: reversed or
infinite far work). A VP / MVP with no P in the frame gets the clip-space form of the same correction. Programs whose
`gl_Position` is `.xyww` (a skybox) get the shear only.

*The display rig on the panel (2026-11-28), and why the GL level now owns the eye's planes and focal.* Until then
rows 2 and 3 were never touched and the display rig kept the page's focal. Sketchfab fits its near plane at ~0.9 x
the distance to the model's front and uses a long lens (a car at 22 units, a 12-degree view), so the display rig puts
the eyes at the viewer's distance, several units NEARER than the page camera, and 13 cm above the canvas centre:
the page's near plane, measured from the moved eye, cut the car (the interior in one eye, no car at all in the
other), and the page's focal zoomed each eye in by d / ez and slid the display centre off the image centre by
(1 - d / ez) x the eye's offset (0.44 of the half-height there). The harness never saw it: the fake session modelled
only the camera rig, so a pushed display rig was drawn with camera-rig eyes. `fake-xr.js` now places a display rig as
the runtime does (`displayViews`: Kooima through the canvas's edges, m2v = virtualDisplayHeight / the canvas's
physical height); `test/gl-level/probe-frustum.mjs` sweeps the head over x {-12, 0, 12} cm, y {-10, 0, 10, 17, 25} cm,
z {45, 60, 71.5, 90} cm on a 345 x 194 mm panel, per eye checking the display's corners against the clip corners, the
read subject against the depth clip, and (on `gl-object.html?tight=1&post=1&fov=12&dist=18`, the viewer's shape) the
drawn silhouette against the same page with generous planes; case `gl-obj-tight-display`. `T.glEyeFocal` /
`T.eyeDepth` false are the A/B (the old matrices). Not handled: a page that culls draws on the CPU against its own
frustum loses what only the moved eye would see (a viewer that frames the whole model loses nothing of it); passes
that read the camera's matrices in the fragment shader (SSAO kernels projected with the page's P) get the mono
matrices, as before.

**Convergence and rig.** The page's target is the **orbit pivot read from the camera's own motion**: any static
object's model-view moves exactly as the view, `MV_t · inv(MV_t-1) = Δ`, and an orbit turns about the point of
the view axis that `Δ` leaves in place (accumulated over frames until the turn exceeds 0.6°, so a slow turntable
is read too; carried by `Δ` between turns, so a dolly brings it nearer). Before the first turn, the estimator over
the camera draws' origins. The page's near plane is reported 4× looser to the core (a viewer that fits near to
its model would put its own target inside the core's `2 × near` guard). The rig is
decided by the strict object test, on the surface below (v0.9.0 had none to give, and kept every such page on the
camera rig).

**The surface: the drawn vertices, read back through the page's own vertex shader.** The strict object test
and the core glass need the subject's surface by area (`coreSet`). A raw WebGL page has no scene graph, and its vertex
data is often not positions at all: quantised attributes decoded in the shader or by a matrix (Sketchfab), skinning,
morphs. So the positions are taken where the page makes them:

- for each **camera draw** (one that carries the camera; triangles, strips or fans; not a skybox drawn at `.xyww`, not
  instanced) a **copy of its program** is linked once: the page's vertex shader with its `main` renamed and a new
  `main` that calls it and writes `gl_Position` to one more output, a trivial fragment shader, the page's attribute
  locations (`KHR_parallel_shader_compile` when the context has it, so nothing waits on the compile);
- right after the page's draw, in the page's own state (its vertex array, buffers, textures, uniform blocks), the copy
  takes the program's uniform values (the vertex shader's only) and draws the draw's vertex range as points, the
  rasterizer discarded, into a buffer of the adapter's (**transform feedback**, at most 131 072 vertices), a fence after it;
- frames later, once the fence has passed (no stall), the clip positions and the draw's indices are read back (the
  indices through a vertex array of the adapter's, so the page's bindings never move), brought to the page camera's
  space with the inverse of the frame's projection, and spread **by area** over the draw's triangles
  (`core.sampleSurface`, 2 048 points kept per draw).

So the points are what the GPU rasterised for that draw, dequantisation included: nothing about the page's vertex
format or decode is assumed. A draw is read **once**, keyed by its vertex array, index buffer, range and mode and by
its occurrence in the frame (the same mesh drawn again with another model matrix is another instance; the same
instance redrawn by a depth pre-pass and a colour pass reads back the same points and is merged into one part). The
scene is the draws of the last 30 frames that drew with the camera. At most 4 ms of captures and 4 ms of read-backs
per page frame (one capture can overrun it), 24 ms per replay and 12 ms per page frame while the object test waits on
the read (the depth is flat until it decides), and only until the object test has decided: the set is then frozen and
nothing more is read. The copy gets the vertex shader's uniforms from the **uniform shadow** (the page's
last value of each, kept by name from its own calls) instead of a `getUniform` round trip per uniform per capture
(`getUniform` once per program for a uniform the page has not set since the adapter took the context), and a geometry's
vertex range is read once per vertex array, from the buffer sizes the sentinel saw uploaded. **The read does not depend
on the page continuing to draw**: a draw not captured yet is captured from the adapter's own replay of the
page's last frame (below), and the strict object test **holds its verdict** past its 8 s cap while the read is still
making progress (`ad.surfacePending`: a draw captured, read or given up on within the last 15 s; at most 90 s,
`T.settleHoldMs`). A first cut froze the set at the 8 s cap, so a viewer that went idle within a few frames of load (a
cached reload of a Sketchfab embed) had most of its draws unread and got `no subject found in the scene`, camera rig.
The verdict is also taken **at rest**: while the camera target moves (a viewer's intro orbit or dolly, or the
estimator's convergence still easing) the test waits, the rig flat, up to `T.settleMoveMs` (12 s), and only a target
still moving then is `the camera target moves`. A capture made during a replay takes each uniform's value AT that
draw (the uniform shadow follows the replayed calls too), so per-draw model matrices are right. The camera must be at
rest too (`ad.cameraStillMs`: no motion of the page's rigid model-view matrices for the settle time). And since the
GL level's target is **inferred** (`ad.inferredTarget`: an orbit pivot or the estimator, either of which an intro or a
model whose mesh origin is not its centre can read short or long), the test measures **at the subject**: the target
is moved along the view axis to the depth of the read surface (its area-weighted mean) and the set is classified again
in that frame, before the fit, standoff and alone tests. The surface set's cache is keyed by the frame it was
classified in (a set built for the glass mid-intro is never the verdict's). Camera uniforms are keyed by NAME: a page
that asks for a uniform location again every frame (a new object each time) left the first frame's value in place, so
the camera's motion, the orbit pivot and the estimator's origins all stayed on the intro's first frame. Measured on a Sketchfab car model (188 camera draws, 121
parts after merging): all read in ~7 s of its load, ~0.8 s of capture and ~0.5 s of read-back spread over ~120 page
frames; its frame rate converted afterwards unchanged (59.5 vs 59.5 fps in 2D, headless). Between reads the parts follow the
camera through the motion of the page's rigid model-view matrices since their capture (the change most of them agree
on, as for the orbit pivot), so a turn needs no new read. Before a part is used: every position finite, the frame's P
to undo, at least half of the draw's triangles inside the captured range. The core's test then runs as for the engine
adapters (settled, fixed target, compact, alone, no overlay), with the stage left out by its rules (holds the camera, a
flat part larger than the frame, far larger, off the frame), plus two that a draw stream needs:

- **a viewer's furniture**: a flat part of at most 16 triangles, at least a tenth of the frame's size, beside other
  geometry (a ground or shadow quad, a backdrop card) is stage;
- **separate objects**: a model is many draws (a body, its wheels, its glass), so draws whose bounding spheres touch
  (within 2 % of the subject's size) are one group, and every further group holding 2 % or more of the area is
  another object: the page is then object-like at most (camera rig, core focus). Detached specks below 2 % are ignored.

Unread draws (instanced, a program that would not copy or link, past 256 distinct draws in the scene's recent frames:
the table forgets the draws the scene no longer makes, a loading screen's, before it counts one) count as other
geometry, so a page with any is never on the display rig. A context with no transform feedback, or a scene none of whose draws can be
read, tells the core why (`set.none`, logged as the object test's reason) and keeps the camera rig. The diagnostics are
in `state().renderers[].gl.surface` (parts read, unread and why, the set's note). Not done: a bounding-volume fallback
(the raw vertex bytes cannot be trusted without the decode, which only the shader knows).

**Redraw every frame.** The composed store is copied at the end of every page frame and repainted on a session
frame the page drew nothing for; the copy also gives the go-live cover (on `flipIdle`), the mono frame at
turn-off and the out-cover.

**Replay: a page that renders on demand.** A viewer that stops drawing once its picture settles
(Sketchfab) often draws its last frame before the session has located any eyes, or before the scale and the depth
fade: the copy of it is a flat pair, and it stays flat, and frozen while the viewer's head moves, until the user
drags (the panel, 2026-11-28: "no depth until I started dragging"). So the adapter **records** the page's frame
(every state-setting call through the sentinel's wrappers, arguments copied, only the range a `srcOffset` / length
names; not queries, creation / deletion, shader compilation, pixel uploads, a `bufferData` that only allocates, or
an upload over 512 KB, which keep what the page put there) and, on a session frame the page drew nothing for,
**replays** it through its own handlers, i.e. with the camera draws doubled with the **current** eyes, whenever the
eye pair the store was drawn with has moved (the located eyes, the runtime's shears, the rig's focal, over 2e-4: the
views arriving, every step of the depth fade, a head move) or the object test is waiting on draws not read yet. No
state is queried around it (each query is a round trip to the GPU process): the replay ends where the page's frame
left the context, and the page's calls since that frame (state only) are applied again, so the context is as the
page left it; one `getError` drains what a replayed call on an object the page deleted since may raise. Otherwise the
copy is repainted. **A temporal pass** (TAA, a progressive accumulator: a chain texture sampled before anything drew into it in
the frame, i.e. last frame's history) cannot be replayed as recorded: its blend weight is the page's (an accumulator's
1/n keeps falling while the page's camera rests), so it would blend a history drawn with other eyes into each eye
forever (the panel's doubled antenna: the left eye's picture in the right eye). In a replay the history sampler is
bound to the same-sized chain texture the pass also samples that was drawn this frame (its input; for eye 1, its
twin), so the pass outputs its input: sharp, each eye its own, no temporal smoothing in replayed frames (`historySub`;
page frames keep the page's TAA). Harness: `gl-od-taa` (`DXR_AB=1` adds `gl-od-taa-ab`, `T.glReplayHistory` false: the
ghost); `gl-od-rest` (the page idle from before the eyes: a correct pair at rest, following the
eyes with no page frame), `gl-od-object` (the surface read finished from replays: object, display rig);
`test/gl-level/probe-rest.mjs` runs the same checks on a live page, first load and reloads; `probe-taa.mjs` saves both eyes' crops of a region and a trace of one replay.

**Back to 3D on an idle viewer** (panel 2026-11-28, Sketchfab's Porsche on the display rig: "ctrl+alt+3 to switch to 2d
works well but coming back the scene shows a bad transient with the car blown up in 2d"). Two GL-level faults, both
only on a viewer that stops drawing after its camera moved in 3D:
- **The picture a go-live starts from** (`g.mono`: what `wake`, `flipIdle` and `firstDraw` paint, so the go-live cover
  and the flat pair under it) was copied only while a canvas was pending a go-live, so the switch back started from
  the frame of the **first** go-live (before the user's zoom), flat, for about 1.5 s. Now it is the picture on screen:
  `restore` copies the mono frame it paints at the stand, and every 2D frame the page draws on a canvas that has been
  live refreshes it.
- **The surface's pose since its capture** (`sinceCapture`) is read from the camera's motion since the last camera
  frame; a frame with no camera draw (the adapter's own paint) replaced that frame with an empty set, so the
  re-activation put the glass where the camera stood at the first capture. Such a frame now keeps the last one.

The return itself is the exact reverse of going flat, for every adapter (see the v0.9.0 notes): it starts from the page
camera's picture and moves through the dolly to the display rig while the depth comes back.

Harness: `test/cases/rigtoggle.mjs` records every presented frame of 3D -> 2D -> 3D on the display rig (the subject's
size per eye, the disparity, which push each frame's views were located with; the fake's views lag the pushes by three
frames, `rigLagFrames`).
`test/gl-level/probe-toggle.mjs <url>` runs it on a live page.

**Extension points** (`GLX` in `gl-adapter.js`, for another renderer folded in later): `cameraOf` (which uniform
values are the camera), `isSeedTarget` (which framebuffers hold the picture), `isInfinite`, `single` (a draw that
must stay single on a chain target), `target` (the convergence target).

**What a page can see of it, beyond the core's usual items:** the own-property wrappers on its WebGL2
contexts (`GL_HOOKS` and the state-setting calls; from creation; removed when another adapter claims the canvas), `drawingBufferWidth` /
`drawingBufferHeight` own accessors on the converted context while live (they report the mono size), the canvas
`width` / `height` virtualisation and the 2:1 store while live. No DOM element beyond the core's cover, chip and
`data-dxr-auto3d` marker. While the surface is read (until the object test decides): the
`KHR_parallel_shader_compile` extension enabled on the context, and GL objects the page never sees (one program copy per
camera program, a transform feedback object, a vertex array, a buffer and a fence per draw read, deleted after the read);
every binding the reads touch is put back before the page's next call.

**Harness** (`test/cases/gl.mjs`, page `test/pages/gl-multipass.html`: raw WebGL2, a shadow pass with a square
perspective light, the scene into a screen-sized target with P as its own uniform, a half-size bloom, a composite
that reads `gl_FragCoord`, a HUD): `gl-multipass` (+ go-live commit model), `gl-21` (2:1 store), `gl-static`
(estimator), `gl-pdb0`, `gl-idle-kill` (replay, turn-off, out-cover, re-enable on a frozen page), `gl-idle-aa`
(the textured-triangle replay on a multisampled screen), `gl-ortho` (stays 2D), `gl-three-untouched`, `gl-resize`.
The surface (`test/cases/gl-object.mjs`, page `test/pages/gl-object.html`: raw WebGL2, P + model-view uniforms, indexed and
interleaved geometry, a background pass with no camera, a turntable then rest; product defaults): `gl-obj-one` (one object:
display rig, core glass), `gl-obj-floor-sky` (+ ground quad, shadow quad, skybox, dome: still the display rig, 3 parts left
out as stage), `gl-obj-quant` / `gl-obj-quant-mat` (positions as normalized SHORTs decoded in the shader / by a matrix:
display rig), `gl-obj-many` (five separate objects: object-like, camera rig), `gl-obj-inside` (the camera inside a room:
camera rig). Live: `test/gl-level/probe-skf.mjs <url> --eval "$(cat test/gl-level/surf-check.js)"` projects the read-back
subject points with the page's current camera and counts how many land in the frame and on non-background pixels.
Live probe: `test/gl-level/probe-skf.mjs <url> [--iframe]` (dev build, fake session with the runtime's eye model,
scripted orbit / zoom, saves the store, measures the frame rate converted and in 2D); `disparity.py` measures a
saved pair.

**Not converted, or limits.**
- WebGL1 contexts, OffscreenCanvas / worker rendering, `WEBGL_multi_draw` draws, UBO-held camera matrices.
- A screen drawn in several camera viewports stays 2D.
- An orthographic camera stays 2D (no perspective to shift).
- A viewer that stops drawing when still (Sketchfab, a few seconds after its last change): the last pair is
  replayed, so head motion does not re-render until the page draws again; and if it stops before the depth has
  faded in, it shows the flat pair until the first interaction (seen on a Sketchfab character model).
- Passes that compute screen-space effects from the camera's FS-side matrices (TAA reprojection) get the mono
  matrices for both eyes.
- HiDPI: the eyes are sized by the core's rule (element device pixels, capped at 3072 wide), so a page that renders
  larger than an eye is downscaled into it (Sketchfab at DPR 2: its store 1921 x 1080, each eye 1536 x 863).
- Not yet seen on the panel.

## Try it on the display (Windows box)

**A — in your own DisplayXR Browser (recommended).** `chrome://extensions` → *Developer mode* →
*Load unpacked* → select this folder. Then open or reload a three.js / PlayCanvas page. The
extension loads the committed `dist/auto3d-dev.js`; after editing a source file run
`node build.mjs` here, then reload the extension.

A browser that ships its own auto-3D injects that copy first, and the first injector wins
(`Symbol.for('dxr.auto3d')`). The extension then does nothing on the page. You can tell from the
console: `auto3d-core.js … core armed (v<the browser's>)` is the browser's copy, and
`auto3d-dev.js … core armed (v<manifest.json>)` is this one. To test this copy, start the browser
with `--disable-auto-3d`, or use B.

**B — a separate profile.** Close **every** DisplayXR Browser window first: a second browser
instance gets no weave slot and stays 2D forever
([displayxr-browser#162](https://github.com/DisplayXR/displayxr-browser/issues/162)). Then run
`launch.cmd [url]` (non-elevated).

Pages to start with:

| Page | What it exercises |
|---|---|
| `https://threejs.org/examples/webgl_animation_keyframes.html` | three.js: a continuous loop, a model on a turntable |
| `https://threejs.org/examples/webgl_geometry_teapot.html` | three.js: render-on-demand (the replay path) |
| `https://threejs.org/examples/webgl_shadowmap.html` | three.js: a reversed-depth renderer |
| the PlayCanvas engine examples browser (`playcanvas.github.io`), a mesh example | PlayCanvas: meshes. The examples browser runs each example in an iframe; the script runs in all frames |
| the same, a gaussian-splatting example | PlayCanvas: gsplat (footprint fix) |
| a supersplat-viewer page, `…/scene/<id>?webgl` (the query starts with `?`, not `&webgl`) | PlayCanvas: an ESM app found through the canvas-id trap (route 2), `autoRender = false`. Without `webgl` the viewer picks WebGPU (2D before v0.6.0; since then the WebGPU path, not yet seen on the panel). Note that on `superspl.at/scene/<id>` the viewer runs in an iframe whose own URL decides the device, so `?webgl` on the scene page may not reach it. A standalone copy of the viewer (its built `index.html` served locally) needs the scene's `settings.json` next to it (`./settings.json`); without it the viewer never starts |
| the PlayCanvas engine examples, `loaders/glb` | PlayCanvas: the camera alternates perspective / orthographic every 2 s (3D, then 2D; see below) |
| `https://playground.babylonjs.com/` (any playground; the render canvas is the right-hand pane) | Babylon.js: the UMD build, found by the constructor trap; the default template's `camera.setTarget(Vector3.Zero())` is the convergence target |
| `https://www.babylonjs.com/` | Babylon.js: the hero scene |
| a Babylon.js page built with Vite / webpack (ESM, no `window.BABYLON`) | Babylon.js: the constructor trap is the only route |

### Hardware verification checklist (for the tester)

1. **It converts.** The console shows `[dxr-auto3d] three.js r… renderer found`, `PlayCanvas app found via …` or `Babylon.js engine found via …`, then `live on canvas…`.
   The go-live line carries the convergence of the first frame, often a fallback (`5.00 units
   (estimator)`) before the page's splats or model have loaded. Since v0.5.4 one follow-up line,
   `convergence settled: 2.95 units (estimator)`, follows once the source or the value has moved
   (> 5 %) and the eased value is at rest; at most one such line per 2 s and three per document. The
   source (`fixed: open scene`, `target: camera.lookAt`, `estimator`, `manual`) is also on the HUD and
   in the chip's `auto` tooltip.
   The HUD (bottom left) reads `DXR auto-3D ● camera rig · depth 0.50 · conv … · 3D <growing> · flat <small>`.
   `window.__dxrAuto3D.state()` reports `active: true`, the engine, the detection route, `real` =
   the SBS store, and `eye`.
2. **It weaves.** Close each eye in turn: the views must differ. Depth must read sensibly at the
   convergence (objects there sit on the glass).
3. **No raw pair at the switch.** Launch with `--enable-logging --v=1` (`launch.cmd` does), reload,
   and read `%TEMP%\dxr_auto3d_chrome.log` for
   `[DisplayXR] inline-3D withheld N of M weave rects: … ids=[<token>=<why>@<rect> …]`. The `why`
   token is the one to report. `no-identity` during the first ~1.2 s is the window the cover
   hides; `no-identity` after the cover drops means `holdMs` is too short on that box;
   `cross-pass:mono` means an ancestor CSS effect (rule 7); `no-quad` means the canvas is not
   drawing. The line is throttled (the first three, then one in 300), so a missing line proves
   nothing on its own. Do the same at **turn-off** (`Ctrl+Alt+3`): the console logs `layer released
   N ms after the stand (mono frame drawn first)`, and no raw pair may show between the stand and
   the release.
4. **Comfort.** Try `Ctrl+Alt+=` / `-` (depth) and `Ctrl+Alt+0` / `9` (convergence farther /
   nearer), and write down the values that felt right, per page and per rig. Note which convergence
   source the HUD shows (`target` / `estimator` / `manual`). On an object-centric page (a product, a
   model on a turntable) try `Ctrl+Alt+P` (display rig, depth 1.00 by default) and say which rig
   reads better; `Ctrl+Alt+-` on the display rig must flatten the stereo AND damp the look-around
   together.
5. **Stand-down.** Open an SDK sample (for example `samples/splat/`): the HUD must read
   `standing down (the page requested 'inline-3d')`, and **detection stops there** (since v0.5.4):
   no `PlayCanvas app found` / `renderer found` line may follow the `standing down for this
   document` line (the sentinel's traps, polls and `load` look are off, and the adapters' `consider` /
   `observe` / `register` are no-ops once the core has stood down for good). Press `Ctrl+Alt+3` on a converted page: back
   to 2D at once, the page intact. Press it again, without touching the page: 3D again within a
   second or so, including on render-on-demand pages (`webgl_geometry_teapot`, supersplat-viewer).
6. **Frame rate.** Every converted draw runs twice. Note the page's fps before and after.

## Controls

### The browser's keys

Under the DisplayXR-wide key plan (2026-12-04) **auto-3D has no key**: the address-bar icon (its
bubble) and the app-menu item turn it on and off for the site. The browser's keys, all handled before
the page sees them (Control on macOS too, never Cmd):

- **`Ctrl+Shift+3`**: the window's 2D/3D switch, the same key as every other DisplayXR app
  (`Ctrl+Shift+1` = 3D, `Ctrl+Shift+2` = 2D). It is user-configurable in the DisplayXR Dashboard;
  `Ctrl+Shift+3` is the default. It never toggles auto-3D.
- **`Ctrl+Shift+4`**: "Convert video to 3D", the browser's own conversion of the video it picks on
  screen. That is not auto-3D (which converts a page's WebGL canvas); the two are independent.

A browser older than that plan still uses `Ctrl+Shift+3` for auto-3D.

### The 3D chip

The product control, in both product and dev mode. A small pill (at most 64×28 CSS px; 44 tall on
a coarse pointer) in the **top-right** corner of the converted canvas, inset 8 px; if page UI covers
that corner it tries bottom-right, top-left, bottom-left, and shows **no chip** when all four are
taken (a corner counts only when `elementsFromPoint` at its box's corners + centre first hits the
canvas or its cover). States: **offer** (outlined; a click converts and saves `allow`), **live**
(green dot; amber after 1 s continuously without two-view frames, while the depth fade runs, or
while the frame-rate guard waits to retry; expanded for 3 s when it first appears), **off**
(outlined; expanded for 5 s after a turn-off), **no display** (v0.5.2: outlined, hollow dot, tooltip
*3D display not available to this window*; a click opens the menu), **window in 2D** (v0.9.7: outlined, hollow
dot, tooltip *This window is in 2D. Ctrl+Shift+1 brings 3D back*; a click opens the menu). The dot is **debounced**: eye
tracking flips `isTracking` 0/1 every few seconds in normal use, so it turns amber only after
`eyesOffMs` (1 s) without two-view frames and back to green after `eyesOnMs` (300 ms) with them.
**No display** is shown when the session is live but no two-view frame has arrived in the
`coverMaxMs` (5 s) since the layer (a second browser instance, whose session got
`XR_ERROR_LIMIT_REACHED`, stays mono), or when the layer's display API answered "no display"
(`displayOk === false`, back to 2D at once); the core then reports
`{ status: 'flat', reason: 'no-display' }`. The `noViewsMs` stand-down is unchanged. A click on the pill toggles the
site (`block` / `allow` saved); the caret opens a menu: site toggle, depth slider (live, saved on
release), Style (camera / display rig), Focus (nearer / auto / farther), Reset, and **Just this
time** (on or off now, nothing saved). Menu keys: arrows, Home / End, Escape (closes and returns
focus to the pill). It hides while a page modal (`<dialog>`) covers the canvas, and shows nothing
after a guard trip or an opt-out. **In fullscreen** (v0.5.1): a fullscreen element enters the top layer
after the chip and would paint over it, so when the fullscreen element is (or contains) the converted
canvas the chip host is torn down and a **fresh** one is built and shown once (the newest top-layer
entry paints on top); on leaving fullscreen, the same again. The pill hides after 3 s without pointer
movement and comes back on the next move. Measured headless: Chromium **paints** the fresh chip over
the fullscreen canvas but routes pointer input there to the fullscreen element, not to a later
non-modal popover, so in fullscreen the chip shows the state but does not take clicks (panel check).

It must stay out of the weave: a **plain quad** (no opacity, filter, transform, blend, mask or
clip-path anywhere; fades are colour alpha only), always smaller than the tile, hidden with
`display:none` inside its shadow root, its popover shown **once** and never toggled (a second
`showPopover()` would lift it above a page modal opened since). Its live moment keys off the cover
drop or `layerAt + holdMs`, whichever comes first (risk R6). Whether it composites crisp over the
woven tile is **not yet judged on the panel** (see [Verified](#verified-and-what-is-not)).

### The frame-rate guard, the GL clamp, reduced motion

- **Guard** (`guard.js`). A page that cannot afford the conversion (two eye draws, the replay, the
  weave) goes back to 2D for the rest of the document instead of stuttering in 3D. Baseline: the
  page's own 2D rate from its last 60 draws before the flip (intervals ≤ 250 ms, ≥ 20 needed, else
  no baseline; a render-on-demand page has none). Sampling starts 1 s after the fade-in settles;
  hitches > 250 ms and hidden time are excluded, and a `visibilitychange` starts over. **Warm-up
  (v0.5.2):** no window starts within `guardWarmupMs` (4 s) of the cover drop, so a page that is
  still loading its assets is not judged by its load (Spark hello-world / streaming-lod tripped at
  25-39 fps 4-5 s after go-live on the panel, then run at a steady 60 / ~44). **Still loading
  (v0.7.7):** after the warm-up, no window counts while the document is not complete or a resource
  (fetch / XHR / image / script) finished within `guardLoadQuietMs` (1 s), up to `guardLoadMaxMs`
  (20 s) after the cover drop (Lume Pad 2, villa-sales: still pulling assets past the warm-up, it
  tripped at 15 fps with no baseline and blipped to 2D for the retry). A load that makes no requests
  (pure CPU) is not seen and keeps the trip + one retry. Trip: under
  `guardFps` (**15** since v0.5.3; 24 in v0.5.2, 40 before; David, 2026-09-28: 24 still reverted heavy splat worlds that read well at 25-44 fps) over `guardMs` (2 s) **and**, when there is a baseline, under **0.6** × baseline (0.8 before; David, 2026-09-28: heavy splat worlds run 25-44 fps in 3D on the panel and look great) (a
  page that already runs at 30 fps in 2D is not the conversion's fault).
  **Retry once (v0.5.2).** On ANY first trip in a document: the ordinary turn-off (fade, out-cover,
  staged stand), then a wait (report `'converting'`, chip amber): at least `guardRetryMs` (6 s), then until the page's own 2D rate has been steady for `guardSteadyMs` (2 s: four 500 ms buckets within 1.3× of each other; a page that draws almost nothing counts as steady), at most `guardRetryMaxMs` (30 s). Panel, Marble / streaming-lod: a fixed 6 s retry landed while the world was still streaming and tripped again at 20.0 fps against a 2D rate of 25.4. Then ONE
  retry whatever the page's 2D rate meanwhile. v0.5.1 retried only when the page was slow in 2D too,
  which blocked the Spark pages (58 fps in 2D: their slow phase was the load, not the conversion).
  The page's 2D draws during the wait are the retry's baseline, so the second trip is judged with
  the 0.6 × baseline rule when there are enough of them. A second trip blocks for the rest of the
  document: report `'guard'`, nothing saved.
- **GL clamp.** The SBS store fits the zero-copy width cap (3072) **and** the context's own limits
  (`MAX_TEXTURE_SIZE`, `MAX_RENDERBUFFER_SIZE`, `MAX_VIEWPORT_DIMS`, read once per canvas): a 2×-wide
  store is over those on many Android GPUs) **and** Chromium's drawing-buffer area cap (`maxSbsArea`,
  5760², past which the browser silently draws a smaller buffer). Since v0.7.11 one factor scales both
  axes (v0.5.2 to v0.7.9 capped each axis on its own; see [Eye size](#tuning-keys-v052)).
- **Reduced motion.** Under `prefers-reduced-motion: reduce` the depth fade is 1 ms, never 0:
  `rampMs` 0 skips the turn-off's out-cover and the raw side-by-side flash comes back (risk R5).
  Followed live (`change` listener).
- **PlayCanvas shadow offset.** The engine fades a light's shadow where view depth passes
  `shadowDistance`, measured from the eye; the display rig puts the eyes metres behind the page
  camera, so a ground inside the page's distance was past it for both eyes (panel,
  `gaussian-splatting/simple`: shadow in 2D, none in 3D). While converted, every shadow-casting
  light gets its own distance + the mean eye pull-back (mean eye-local z of the two views), written
  only on a > 1 cm change; the page's value is kept per light and put back on restore (the staged
  stand included); lights are re-listed every 30 frames. three.js has no distance fade.

### Tuning keys (v0.5.2)

Constants in `core.js` (`TUNING`), not per site; the harness overrides them through `cfg.test` in a
dev build only.

| Key | Default | Meaning |
|---|---|---|
| `guardWarmupMs` | 4000 | no frame-rate-guard window starts within this long after the cover drop |
| `guardFps` | 15 | the guard's absolute floor (and 0.6 × the page's 2D rate when it has one) |
| `guardRetryMs` | 6000 | after a first guard trip, wait at least this long before the one retry ... |
| `guardSteadyMs` | 2000 | ... and until the page's 2D rate has been steady this long ... |
| `guardRetryMaxMs` | 30000 | ... or this long at the latest |
| `guardLoadQuietMs` | 1000 | no window counts while a resource finished within this long, or the document is not complete (v0.7.7) ... |
| `guardLoadMaxMs` | 20000 | ... up to this long after the cover drop |
| `eyesOffMs` | 1000 | the chip's dot goes amber only after this long without two-view frames |
| `eyesOnMs` | 300 | ... and back to green after this long with them |
| `eyeScale` | 0.5 | per-eye width / the element's device width (before v0.5.2: of the page's store) |
| `maxEyeDpr` | 3 | the device-pixel ratio the eye is sized at, at most |
| `maxSbsWidth` | 3072 | the SBS store's width cap (browser-pvt#24), then the GL limits |
| `maxSbsArea` | 5760² | the SBS store's area cap (Chromium's WebGL `kMaxArea`, as `@displayxr/inline3d`'s `MAX_DRAWING_BUFFER_AREA`) (v0.7.11) |
| `coverMaxMs` | 5000 | the join cover's longest hold; also the "no display" threshold |
| `openWalk` / `openSurround` | `true` | the v0.7.12 open-scene signals (walk: `walkEveryFrames` 6, `walkTravel` 0.5, `walkTurnDeg` 20, `walkPivotFrac` 0.25; surround: `surroundSides` 3, `surroundRuns` 2); `false` = off (A/B) |
| `eyeAnchor` / `eyeLeanMax` | `true` / `0.5` | v0.7.12: the nominal viewer on the page camera (camera rig); the scaled head deviation clamped to this × the nearest surface in view (estimator / target scale) |
| `openSceneMode` | `'fixed'` | open scenes (no target, the camera inside a world; latched, v0.7.11): `'fixed'` focus at real scale, or `'percentile'` (the 0.5.3 room rule) |
| `scaleSamples` / `scaleSpread` / `scaleMaxWaitMs` | 3 / 0.1 / 8000 | the rig's scale is decided once per activation: from this many consistent estimates within this spread, on a quiet page, or after this long (v0.7.11) |
| `scaleLoadMaxMs` | 45000 | v0.8.3: with no real estimate yet, on a loading page or with nothing in view, the wait before the fallback scale |
| `openSceneConvM` | 2 | `'fixed'`: the focus distance in front of the page camera, in scene units read as metres |
| `follow` / `followTravel` / `followMs` / `followLostMs` | true / 1 / 1200 / 700 | `'fixed'`: the focus and the scale go to a character the camera follows (v0.9.10); see [A camera that follows a character](#a-camera-that-follows-a-character-v0910) |
| `shareFrame` | false | three: both eyes under one `info.render.frame` on every page, not only with Spark (test only; v0.9.10) |
| `openSceneRealDepth` | 0.5 | `'fixed'`: the camera-rig depth that means the viewer's real IPD (`ipdFactor` 1); less scales it down linearly |
| `convRoomPercentile` | 0.7 | `'percentile'`: the percentile of the in-view apparent-size-weighted depths; `'fixed'`: only the scale-sanity note |

**Eye size (v0.5.2).** `eyeW = round(cssW × min(devicePixelRatio, maxEyeDpr) × eyeScale)`,
`eyeH = round(cssH × min(devicePixelRatio, maxEyeDpr))`, from the canvas's layout box, regardless of
the page's own store (Spark hello-world keeps a 1038-px store on a 1038-px CSS canvas on a 2.5×
panel: its eyes were 519×703, "a little low res"; now 1298×1758, the same as a three.js page at
`setPixelRatio(2.5)`). The SBS store is the element's full device size: two eyes side by side at
half width each. **Caps (v0.7.11): one factor for both axes**, the smallest of `maxSbsWidth` / 2 per
eye, the GL limit on each axis and `maxSbsArea` (`core.fitEyes`), so the eye keeps the SBS aspect and
its store pixels keep their shape (the weave still un-squeezes the half-width eye, as uncapped). v0.5.2
to v0.7.9 capped each axis on its own, so a width cap never cost height; on the 8K panel at 300 % a
maximised window (2560 × 1305 CSS, eye 3840 × 3915 wanted) then got **1536 × 3915**: store pixels 2.5×
taller than wide and 2.5× the pixels the width allows, which arrival.space could not afford (#319). It
now gets 1536 × 1566 (SBS 3072 × 1566). A window that fits under the caps is unchanged. The Babylon
adapter applies the same caps through its hardware scaling level. The page keeps reading its own mono store, and `restore()` puts it back. A canvas
with no CSS size (laid out at its store size) gets its current used width / height pinned inline
while converted (the same box), and unpinned after.

### Coexistence with Convert to 3D (v0.5.6)

The DisplayXR Browser's **Convert to 3D** (lift) converts an image, video or canvas from an isolated
world. On a canvas auto-3D has converted the drawing buffer is side by side with an `XRDisplayLayer`
bound: lifted, those pixels would be taken for a flat picture and a second inline-3D session would
open on the element. So each feature refuses the other's element. The isolated world shares the
DOM, so **DOM attributes are the contract**, both tested by presence:

- **Out: `data-dxr-auto3d="live"`** on the canvas element auto-3D converts, set when the canvas is
  claimed (before its store first becomes side by side, so it covers `converting` and the go-live
  cover) and removed once the store is mono again and the layer is released, on **every** exit path:
  the user (chip, `Ctrl+Alt+3`, the host's decision), the frame-rate guard (including the wait before
  its retry), a stand-down because the page asked for `inline-3d` / WebXR, the opt-out meta, no
  display / no eyes, the session ending, `pagehide`. One pair of helpers in `core.js`
  (`claim` / `unclaim`) owns both the marker and `owner`, so the two cannot drift. It is output only:
  nothing in the shim reads it, and no selector of ours matches it (ours are the exact names
  `[data-dxr-auto3d-cover]` / `-chip` / `-hud`). The sentinel's `MutationObserver` watches
  `childList` only, so the write does not reach it.
- **In: `LIFT_MARKERS = ['dxr-lift']`** (one constant in `core.js`), tested by presence (any value,
  `off` included) on the canvas or an ancestor (across shadow roots). A canvas carrying it is never
  converted: not at first, not from the chip of an `offer` page (it is not offered), not on the
  guard's retry. One console line (`not converting canvas…: element is lifted (Convert to 3D,
  [dxr-lift])`), report `{ status: 'standdown', reason: 'lifted' }`, the page untouched. A canvas
  that gets it **while live** (checked every 30 session frames, ~2/s, next to the opt-out check: no
  observer, no timer) goes back to 2D the normal way (fade, out-cover, staged release). Either way it
  **stays refused for the rest of the document, until the user turns auto-3D on again** (chip,
  `Ctrl+Alt+3`), which looks again.

  What lift puts on the DOM today: a `<video>` on the native path carries `dxr-lift` (`auto` while
  live, `off` while explore owns the pixels) plus `dxr-lift-strength` / `-convergence` / `-priority`,
  removed on the second Convert to 3D and on Exit / disposal (browser patches 0328, 0331, 0335,
  0337). A lifted `<img>` or `<canvas>` **source carries no attribute**: the only trace is a sibling
  host `div[data-inline3d-lift]`, removed on Exit, which we do not key on (a sibling, not an
  ancestor, and due to be replaced by a marker on the source when canvas lift returns). Convert to 3D
  is **not offered on canvases** in browser v1.2.0 / v1.2.1, so this check is forward-looking: today
  it fires only when a page author puts `dxr-lift` on a canvas or a container, where staying 2D is
  right.

### Opting out, and the dev switches

- **A page** opts out with `<meta name="displayxr-auto3d" content="off">` (see
  [Architecture](#architecture-a-sentinel-one-core-one-adapter-per-engine)): the core never loads;
  inserted later, a live canvas goes back to 2D within 30 session frames.
- **Dev mode** (the unpacked extension) is on unless the page's `localStorage.dxrAuto3DDev === '0'`;
  with it off the dev bundle behaves as the product (no HUD, no hotkeys, no `window.__dxrAuto3D`, no
  `__dxrAuto3DTestCfg`, and a `block` never loads the core).
- **`launch.cmd`** passes `--disable-auto-3d`, which keeps the browser's own auto-3D injector off the
  page so the dev extension is the only one (the first injector would win anyway, through the
  `Symbol.for('dxr.auto3d')` marker).

### Dev hotkeys

`Ctrl+Alt+…`: **3** turns it on or off for this site · **P** camera rig / display rig · **=** /
**-** depth of the active rig (×1.25 / ÷1.25, 0.02 to 1) · **0** / **9** convergence farther /
nearer · **8** reset the active rig's depth and the convergence · **D** HUD. Everything is
remembered per origin, and **depth per rig**: camera 0.50, display 1.00 by default, and toggling
the rig brings back that rig's own value. The HUD and `state().depth` show the active rig's depth
(`state().depths` has both). The HUD also shows the rig, the convergence distance and its source,
and counts of stereo / flat / replayed frames.

**Depth is one joint control on both rigs**: it scales the eye separation and the head-motion
parallax together, so less depth flattens the stereo and damps the look-around by the same factor.
On the camera rig that is `metersToVirtual` (it scales both); on the display rig it is
`ipdFactor = parallaxFactor = depth`. When a page is left 2D for
a structural reason (WebGPU, post effects, several cameras), the HUD shows that reason too.

### v0.9.3: comfort rules by geometry (in-frame glass, depth budget, backdrop, one focus, labels, near guard), Babylon surfaces, the live switch

Tester reports on browser v1.11.1 (2026-11-30): zooming in on a subject strains, an environment
background is too deep to fuse, a driving game's focus ticks sideways, labels do not meet their points,
things passed close to in a scanned place come out too far. Every rule below is decided by what is in
the picture; none is keyed to a site, and each has a tuning key that switches it off (the A/B cases).

- **The glass follows what is in frame (`coreGlass`).** The third is taken over the part of the core in
  the page camera's frame, each point weighted by its apparent size (1/d², the more so the less of the
  subject is in frame); with the whole subject in frame the weights are equal and the rule is the
  v0.8.0 one. The glass is never further than `glassNearMax` (0.25) x the nearest part beyond it. It
  moves with the camera in the same frame; when only the subject moves it is re-read at most every
  `glassStillMs` and eased over `glassEaseMs`.
- **A depth budget (`depthBudget`, 0.5).** When the part in frame spans more than half the viewer's IPD
  of disparity, nearest to furthest, `ipdFactor` and `parallaxFactor` are scaled down together by the
  excess. At or under the budget the portal is the true one.
- **The backdrop (`backdropDepth`, 1).** A background at infinity is drawn as a wall this many portal
  heights behind the glass: each eye's background is turned by the angle that wall is seen at from
  that eye. three.js: `scene.backgroundRotation` (r162+), set per eye draw and put back. PlayCanvas:
  the sky's projection uniform (`matrix_projectionSkybox`) for an infinite skybox; a dome or box sky
  mesh is a real place and is left alone. Babylon.js: a mesh the page declares at infinity
  (`infiniteDistance`, as `createDefaultSkybox` makes) has its world matrix turned about the eye for
  each eye's draw and put back after it; a sky box with a place of its own is left alone.
- **Babylon.js `coreSet`.** The adapter reads mesh positions and indices (bounding box for skinned
  meshes, thin instances, or a freed CPU copy): a Babylon page gets the object test and, when it
  passes, the display rig. Before, every Babylon page stayed on the camera rig.
- **One focus and one scale for a scene with no target (`convFreeze`, `lateOpen`, `convRetake`).** The
  focus of an estimated scene is the distance its scale was decided at; after that decision only the
  walk classifier latches a scene open. It is re-taken only when what is in view has been more than
  `convRetake` (35 %) away for `convRetakeMs` (3 s): a change of scene, as one glide of focus and scale
  together over `convGlideMs` (1.5 s). `convFreeze: false` is the v0.9.2 behaviour.
- **The focus at the labels (`overlayGlass`).** A page element is drawn on the glass. On a page whose
  overlays follow the scene, the focus is the surface under the labels that show (weighted median by
  opacity and nearness to the centre), inside the subject's depth range, held as a ratio of the core
  glass and reached over `overlayGlassMs`. One focus plane cannot meet labels at different depths.
- **The near guard (`nearGuard`, 0.5).** On every camera rig: a world keeps its fixed focus, and a scaled
  camera rig (a page target or the estimate) keeps the scale it decided once. When the nearest
  content in frame (the low `nearGuardPct` of the depths of the adapter's points) would stand more than
  half the IPD in front of the glass, the eye separation and the look-around are scaled so that it
  stands at that limit: down in `nearGuardDropMs`, back in `nearGuardRiseMs`. Points come from the
  optional adapter call `nearSet`. PlayCanvas implements it for splats, including compressed (SOG) and
  streamed ones whose centres the engine frees: its own `generateCenters()` is asked again outside the
  frame, one file at a time, and a thinned copy kept. Where there is no `nearSet`, or it has nothing,
  the points are the subject's surface as the glass reads it (`coreSet`, the stage left out): a long
  subject in a narrow window fails the object test, takes the camera rig, and a zoom then brings its
  near side in front of the glass.
- **The browser's switch, live (`cap.listen`, `hostEnabled`).** Where the host offers `cap.listen(fn)`,
  `fn({ enabled })` switches 3D for the document as it stands (the fade to the page's own picture and
  back) and returns whether it was taken live; a document loaded blocked returns false and the host
  reloads. Hosts without `cap.listen` are unaffected.
- **Harness:** `test/cases/comfort.mjs` (A/B per rule), `rig-hotspot` / `rig-hotspot-off`,
  `comfort-near-guard` / `-off` (need a `.sog` in `SOG_DIR`), `spark-est-head` (the hold, the single
  re-take, the glide) / `spark-est-head-live` (`convFreeze: false`), `p-live-switch*`. Full run on the
  sources of this version: 341 cases, 338 pass; `bjs-cap` and `pc-cf-kill` failed in the full run and
  pass alone.
- **Known open:** `nearSet` for PlayCanvas splats only; no Babylon skybox cap; the focus at the labels
  and the near guard were checked by capture, not seated.

### v0.9.2: a frame-buffer target per eye (three.js `WebGPURenderer`); the asset hub converts

The v0.8.3 open item, understood. On three's frame-buffer path (`WebGPURenderer` with tone mapping or an
output colour space, the usual case) every screen `render()` draws into ONE intermediate frame-buffer
target, which three clears WHOLE (`loadOp: 'clear'` ignores the scissor), and an output quad then copies
it into the viewport. Per eye, a frame with two clearing screen passes (the asset hub: layer masks 21,
then 10) cleared the target the other eye had just filled, so one eye's output copied an empty picture:
the left eye blank, the right complete. In 2D there is one view, so nothing is lost. The frame-number
dependence noted in v0.8.3 was three making (or not) that shared target, not the cause.

- **`eyeFrameBuffer` (three-adapter, `gpuEyeFb`, on):** each eye gets a frame-buffer target of its own,
  swapped into three's `_frameBufferTargets` map (keyed by the output target) before the eye's passes;
  three makes the second one on first use and keeps an output quad per target (`_quadCache`). Only where
  that map and cache exist (r18x); r178–r181 builds with a single `_quad` keep the shared target (their
  output node is cached per texture, so swapping blanks the left eye instead). A thrown access (the
  private API moved) falls back to the shared target.
- **`gpuUnannounced` is on by default (v0.9.2):** an unannounced `WebGPURenderer` converts on the driver's hooks.
- **Panel (Leia SR, runtime 2.63.2, 2026-11-28/29):** lepoly.com's embed of a car (r187, unannounced):
  both eyes complete, seated Pass on v0.8.5 + this change (core glass 33 % in front, 7.24 units); not re-seated after the rebase onto v0.9.1; Byungju confirmed lepoly in 3D on the panel on this branch (2026-11-29): depth good, no flicker.
  Before (v0.7.x branch, same fix absent): seated "foggy, not crisp, hurts your eyes": one eye blank.
- **Harness:** the three.js WebGPU cases (`three-webgpu*`, `p-three-webgpu`) pass on the default r180
  (no `_quadCache`: unchanged path) and on r187 (`THREE_VERSION=0.187.0 node deps.mjs`: the per-eye
  path). No harness page draws the hub's two clearing passes yet; the panel is the check.
- **Known (not changed here):** the hub's car runs about 13–15 fps in 3D on the panel box (the guard
  only notes it now); halving the eye pixels did not raise it (v0.7.x experiment), so the cost is not
  resolution.

### v0.9.1: the GL level keeps a square shadow map out of the eyes

**The defect (seen on the panel).** A model viewer in a narrow window (its canvas about square) showed large blocky,
stair-stepped dark patches on a car body in both eyes, at rest and in the 2D picture after Ctrl+Alt+3. The page draws
its shadow maps into square power-of-two targets (1024, 2048) with a spot light's square perspective projection. With
the canvas square, the GL level's two tests that are by aspect alone both matched: the shadow map was taken for a
picture target (screen aspect, at least 0.45 x the drawing buffer, no upper bound) and the light's projection for the
camera (its focal ratio = the target's aspect). The shadow map was then twinned and redrawn per eye with the light's
projection replaced by the eyes', so every lit pass read a wrong shadow. The page redraws its shadow maps only when they
change, so the damage stayed until then, in 3D and in 2D. In a wide window the aspects differ and only the hood / roof
specks below remained.

**The fix, by behaviour:**
- a picture target is at most the drawing buffer's size (2 % + 2 px): the picture is drawn at or below the canvas's
  resolution, and a larger target with the screen's aspect is a coincidence;
- on a target that is not exactly the drawing buffer's size (1 px of rounding), a projecting matrix counts as the
  camera only when its focal is the page camera's (2 %; 5 % for a VP / MVP read off its rows), learned from draws to
  the screen or to a target of exactly the drawing buffer's size. Before one is seen, no other-sized target is seeded
  (a frame later at most). Half-size post-processing targets are unaffected: they are chained by what they sample.

Harness cases `gl-square-shadow` (1024: above the canvas size) and `gl-square-shadow-512` (512: inside the picture
range, so only the focal test holds it); `pages/gl-multipass.html?square=1&shadow=N` draws its shadow with a separate
light P and view, as the viewer does. Both fail on v0.9.0 (the page never converts: the light became the camera).

**Known open: specks on surfaces seen from well above the page camera (display rig).** With a viewer high above the
canvas (on the display rig the eyes then stand several units above the page camera), the hood and roof show dark /
rust-coloured specks in both eyes; with the viewer at the canvas's height they are gone. Not a depth-plane or history
effect (eye focal, history substitution, the near-plane margin and fragment-shader projections were each A/B'd with no
change). Likely cause, not proven: the GL level moves the eye inside the projection, so the page's shaders still see
the page camera's view space; its screen-space reflections and other view-dependent shading are computed for the page
camera's grazing view of those surfaces and then seen from far above. A fix would give the shaders the eye's view space
(rewrite the model-view, not only the projection).

### v0.9.0: the GL level (own-engine model viewers), one hand-off for bare WebGL, the return from 2D

**The GL level (`gl-adapter.js`).** A WebGL2 viewer with an engine of its own (no three.js / PlayCanvas / Babylon.js;
first target Sketchfab's viewer, embed and model page) is converted at the WebGL level, by behaviour only (see
[the GL level](#pages-no-engine-adapter-recognises-the-gl-level-v090-gl-adapterjs)):
- the camera recognised by value, per-eye twins of the screen-shaped targets, a per-eye screen, the pair composed into
  the 2:1 store; the orbit pivot read from the camera's own motion;
- **the surface read by replaying the page's draws**: the drawn vertices read back through the page's own vertex
  shader (transform feedback), finished from the adapter's replays when the page stops drawing; the strict object test
  measured at the subject, at rest, on a set classified in its own frame: a single object gets the **display rig** and
  the core glass, anything else the camera rig;
- **replay at rest**: the page's last frame is recorded and replayed with the current eyes when the page stops drawing
  (render on demand), so the pair follows the viewer's head; a temporal pass (TAA, an accumulator) keeps **its history
  per eye** (no history drawn with the other eye's camera);
- **per-eye focal and depth planes for off-axis viewers**: on the display rig (and every blend of the flat morph) each
  eye takes the runtime's own focal and shear, and depth planes that hold the page's slab widened to the subject from
  where the eye stands (a viewer that fits its near plane tightly round the model no longer cuts it);
- not converted: WebGL1, OffscreenCanvas / workers, `WEBGL_multi_draw`, camera matrices in UBOs, several camera
  viewports per screen, orthographic cameras.

**One hand-off for both bare-WebGL routes (the sentinel unified).** v0.8.4's globe route (one 3 s look, the tap's own
wrappers installed then) and the GL level (wrappers from the context's creation) are one mechanism now:
- **one set of wrappers**: the sentinel installs own-property wrappers on every WebGL2 context at its creation (engines
  cache method references); the GL level attaches through `rec.slot` / `rec.tap`, and the globe tap (`gl-tap.js`)
  fills `rec.slot` with its handlers instead of wrapping a second time (only the calls the sentinel does not wrap,
  queries and object creation, get own properties from the tap, as before). A WebGL1 context gets no sentinel wrappers;
  only the globe part reads it, with its own, as in v0.8.4;
- **one check per context** (2 s after creation, the canvas in the document and bigger than 300 x 150; at most 8
  contexts) hands it to the core's **bare-WebGL arbiter** (`core.webgl.consider`);
- **one owner**: the globe part looks first and keeps a tiled world (unchanged rule); a context that draws like an
  engine (10 frames whose clip-matrix draws share at most 2 camera matrices) or with no clip matrix at all (10 frames)
  is given away at once to the GL level, the tap uninstalled first. A recognised globe is never given away; the GL level
  never sees a globe's context. On a page with an engine adapter both stand down (the claim at the check).
- Cost on a page with neither: unchanged on a page with no WebGL context (`s-cost`, `s-late-canvas`, `s-webgpu-plain`:
  no core, no sentinel timer); on a WebGL page one check timer per context (was one per page) and, on WebGL2, the
  wrappers until an engine adapter claims the canvas.

**The return from 2D is the exact reverse of going flat, for every adapter.** Since v0.8.3 going flat on the display
rig is the dolly to the page camera; coming back now retraces it, and three faults that drew some frames of the
switch at the wrong size are gone:
- **one rig decision per page**: a turn-off and on keeps the object test's verdict (and so the rig and the set the
  glass is read from) instead of testing the page again on whatever it shows then;
- **the fade is drawn at one scale**: the depth fade's camera-form rigs are pushed at the display rig's frozen scale
  (`dp0`, `zoomLocal`) and scaled to the live glass as the display rig is (`eyeScale`); a view located three frames
  late with ANY rig of the fade is then drawn right. Before, after a zoom in 3D the first frames of the switch were
  drawn 13-18 % too large on three.js and PlayCanvas;
- **the eye anchor keeps the rig's own pose**: a camera-form rig stands back along its axis; the anchor took that for
  a head lean and clamped it (the GL level's eyes at blend 0.5 missed the portal's corners by 0.10 of the half-frame);
- **the GL level takes the runtime's focal at every blend** of the morph, not only on the display rig.

Harness: `test/cases/rigtoggle.mjs` (`tog-*`, with `rigLagFrames` 3 in the fake): a card facing the camera on the glass
keeps its size within 2 % on every frame of both directions on the GL level, three.js and PlayCanvas, still and on
demand with the camera moved while in 3D; `gl-obj-blend*` (each eye's clip corners on the portal at rampK 0 / 0.5 / 1).
The fake now places a camera rig's eyes at the rig's own position (the morph's dolly; before, it narrowed the field of
view with the camera standing still) and can delay the views by N frames.

### v0.8.5: the ground on the glass (quantised vertex positions)

On Google Maps the top-down view (Globe view, the tilt button pressed again) floated the whole map ~6 px
in front of the glass on the panel, and the tilted view had its zero ~2–3 px crossed off the centre of the
view (v0.8.3 notes: "as if the surface were ~15 % nearer than the drawn vertices say"). Cause: the tap
read each sampled vertex as `M · (x, y, z, w) / w`, but Maps stores positions as a normalised
unsigned-byte `vec4` whose `.xyz` its shader scales back (`floor(F.xyz * 255. + .5)`) and whose `.w` is an
index into a uniform table, not a homogeneous weight; the shader builds `vec4(…, 1)`. Divided by that
"weight", a vertex landed between the surface and its tile's origin (a corner of the tile's box, below
the ground), so the focus read ~8 % too far and everything at the ground had crossed disparity. The tap
now reads how the shader uses the position attribute: `.xyz` used alone → `w = 1`, and the shader's own
constant scale on `.xyz` is applied. Headless on the live page (2560 × 1440 store, k ±0.034): top-down
bands −3 … −4 → 0 (one band −1), blocks above the ground nearer (2nd percentile −5 px); tilted, the
centre band −5 → 0; after a large camera change while tilted, then idle, the centre band −1. The labels' footprint was retuned on the corrected samples (headless, label minus the
scene under it: waterfront −2 … −1 eye px, a pan south −4 … −1, downtown −7 … 0, mostly −2 … −4; on the
offline page a label can trail its roof by ~1.5 px in a frame mid-pan, whose label layout now follows the
map's: the text beside its icon). New case
`g-globe-quant` (the offline page's ground quantised that way): before C 11 % too far and the centre
ground −2 / −1 / −7 px (tilted / top-down / after a large change), after 0 / 0 / −1.

The plain Satellite view (Globe view off) draws nothing on the main thread: its canvas is handed to a
worker (`transferControlToOffscreen`), no WebGL draw reaches a main-world shim.

### v0.8.4: raw-WebGL globes and 3D maps

A bare WebGL context that draws a tiled world (a globe, a 3D map: many draws, each with its own clip
matrix, their tiles on one surface with relief in view) is converted as a world, by behaviour only:
the generic WebGL tap (`gl-tap.js`) and the globe part (`globe-adapter.js`); see *Globes and 3D maps*.
On Google Maps: Satellite, Globe view on (Layers → More), then the 3D / tilt button. In it:

- the focus follows the page camera **in the same frame** (a wheel zoom was drawn one camera step late,
  then caught up: two jumps per step); a frame still off by more than 1 % is drawn again in its task;
- **cheap replays**: the context state around a replay is a shadow the wrappers keep (a replay used to
  ask the context ~130 times, ~50 ms, in nearly every idle frame of a tracked viewer), the eye state is
  put back lazily, eye-pair replays wait while the page draws;
- **labels, icons and pins raised** to the nearest surface in their screen region (a shadow program per
  label shader); the depth is the region's nearest surface, not the named object's, so a label beside a
  much nearer building floats at that building's depth.

Judged by eye on a 3D panel: depth, the zoom, the labels on the San Francisco waterfront view. Not
judged there: the labels downtown (headless: 5–11 eye px nearer than the scene under them around towers).
A converted globe frame still costs several times its 2D CPU time (every 3D draw issued twice and recorded).

### v0.8.3: flat is the page (the 2D <-> 3D switch on the display rig)

The switch is a depth fade: 3D loses its depth, and once flat the lens switches (and the reverse on the
way in). "Flat" has to be the page's own 2D picture, since that is what the page draws once the layer
is gone. On the camera rig it always was (both eyes on the page camera). On the display rig it was
not: with its factors at 0 the display rig is the portal seen from the nominal viewer, with the
display's field of view, and only the glass plane agrees with the page, so everything off the glass
changed size when the cover came off.

Since v0.8.3 (`flatMorph`, `rigFlatten`) the display rig's depth fade is also the dolly zoom to the
page's camera, through the rig correspondence the rig morph uses (`blendForm`): at `rampK` 1 the
display rig as declared, at 0 the page camera itself, and between them one camera-form rig whose
glass plane keeps its size. Both directions use it; nothing changes on the camera rig. It needs the
panel size and the nominal viewer (`rigDisplayInfo`); without them the display rig fades by its
factors alone, as before. `flatMorph: false` restores 0.8.2. Cases `rig-flat`, `rig-flat-off`.

**A canvas under a loading overlay (`waitUncovered`, `overCanvas`).** An opaque page element over the
canvas makes the compositor drop the canvas's quad, so the browser reports it `withheld` and, at the
cover's maximum, the canvas goes back to 2D. It used to try again 30 s later, and only if the page was
still drawing: a viewer that streams its model under a full-size overlay stayed 2D for good. Now the
elements lying over the canvas at that moment are watched (on a timer) and 3D is tried again as soon as
one of them is gone; at most 4 times per canvas. Nothing is guessed up front: only a canvas the browser
refused is watched. Cases `rig-uncover`, `rig-uncover-off`.

**3D turned back on during the switch to 2D** no longer stays flat: after the fade has ended and before
the swap, and once the out-cover is already up (it stayed under the still for good).

**Idle replays (three.js).** Each replayed pass runs with the viewport and scissor it was drawn with
(`replayViewport`), and the frame replayed is the page's last paint in its own order, not what it drew
between two session-frame callbacks (`replayByFrame`, `pushOp`).

**Also in v0.8.3 (three.js; found on a browser 3D asset hub built on r187 `WebGPURenderer`):** a renderer
announced without a revision (a build that tree-shook three's `register` event) can be gated on the
driver's hooks alone, but only with `gpuUnannounced` (off by default): on a panel that page draws two
full-view screen passes per frame whose outcome depends on three's frame counter, and per eye the
second one blanked the left eye (atlas capture, 2026-11-28). Until that is understood such a page stays
2D with a reason, as before; an overlay pass (a gizmo drawn after the scene with `autoClear` off and no background) is
replayed with the state it ran with; the scene camera is the stereo draw that drew the most, not the
last; and the scale waits for a page that is still loading (`scaleLoadMaxMs`, a camera whose `far` is
not finite yet bounds nothing). Cases `three-webgpu-norev`, `a-gizmo`.

**Known open (v0.8.3), resolved in v0.9.2 (see there): the unannounced-`WebGPURenderer` asset hub is not converted.** What was
established on the panel (2026-11-28), for whoever picks it up:

- The page draws two full-view, clearing screen passes per frame with the same scene and camera
  (fov 20), the camera's layer mask set to 21 and then to 10; a Color background; `info.autoReset` on.
- Pass 1 alone gives a correct stereo pair. Pass 2 alone gives the background only (it draws one
  triangle). With both, per eye, the LEFT eye is blank and the right eye is complete.
- The right eye survives only because `eyeFrame` reuses `info.render.frame` for eye 1; without that
  reuse both eyes are blank. So three treats the second pass differently by frame number, and the
  page's own 2D frame is not blanked by it. Why is not understood.
- Ruled out: the per-pass viewport (both are full view), the order of the passes in the replay (it
  stays 21 then 10), eye 1 skipping its clear (both eyes then come out empty).
- To reproduce: `cfg: { gpuUnannounced: true }` (dev build: the same key in the stored tuning), then an
  atlas capture with a viewer seated or simulated. Enable `gpuUnannounced` by default only once the
  pair is complete in both eyes.

### v0.8.2: three.js WebGPU post-processing per eye

- **three's `RenderPipeline` / `PostProcessing` converts** (it was `flat`): the chain's one quad draw runs once per eye, the
  page camera swapped for the eye's in the passes it renders, eye 1 under its own node-frame id, the chain's
  targets eye-sized. `bruno-simon.com` and threejs.org's `webgpu_postprocessing_*` go live headless. A temporal
  node (TRAA, after-image, …) or a node that makes its own stereo pair stays `flat`, with the reason. See
  [three.js RenderPipeline](#threejs-renderpipeline--postprocessing-v082).
- `test/probe-live.mjs` prints the stats and the chain diagnostics, and `SHOT=<png>` saves a screenshot.

### v0.8.1: the 3D cursor, an exact target followed at once, declared hotspots

**Zoom in step with the page camera (`zoomLocal`, `eyeScale`).** A rig pushed to the layer reaches the located eyes three frames after the page camera moved, so one wheel step of a zoom was drawn as two jumps about 50 ms apart. With the angle fixed, a display rig's eyes are linear in the portal distance, so the rig is pushed at a frozen distance and the live distance is applied to the located eyes when the adapter composes them: the same views, in the frame the camera moved. Measured per frame on a three.js WebGPU sample: one jump per wheel step. `dev.js` reports the rig as drawn (`rigNow.k` is the factor).

- **The 3D cursor (`cursorTick`, `cursorDepth`).** Where the browser draws its own cursor at depth
  (`XRDisplayLayer.getCursorDepthSupport()` answers `runtime`), the script reports the depth of the
  content under the pointer every frame: `setCursorDepth({ u, v, disparityPx })`, raw, in device px
  between the two eyes. The runtime applies the policy (never behind the glass) and draws; the script
  draws nothing. The content is read from the surface points the core glass already holds, projected
  through the frame's two eyes: so object and object-like pages only, and never a part that was read as a
  bounding box. Elsewhere the cursor is the ordinary one on the glass.
- **An exact target is followed in the same frame.** The convergence of a page that gives its own target
  was eased toward it; under a zoom the focus read as catching up with the page's controls. The ease
  stays for the estimator and for a change of source.
- **Declared hotspots.** A canvas in a shadow root (`<model-viewer>`): the host's light-DOM children are
  scanned as overlays too, and `slot="hotspot-..."` children are taken at their word before the decision,
  so such a page starts on the camera rig and never changes.
- `corpus/panel-sites.json`: the sites to look at by eye before a release, with the expected decision.

### v0.8.0: the strict object test, the core glass, the rig morph, the raw-pair guard

Decided on the panel on 2026-11-27 (Model Viewer runs on a helmet, an elongated fox and a long-tailed
dinosaur; then a watch product viewer, three.js samples and two superspl.at scenes in the browser).
This replaces the v0.7.13 rule below ("any page target is an object").

**The strict object test (`objectVerdict`).** The display rig replaces the author's perspective with the
viewer's own, so it is used only for *a simple object that is the point of the page*. All of:

| test | measured | rules out |
|---|---|---|
| settled | the surface set unchanged for `settleMs`, the page not loading, the target at rest frame to frame | a model that loads late, an intro still running |
| compact | the subject's radius about the frame centre is `objFitMin`..`objFitMax` x the frame's half-size, and the camera stands `objStandoff` radii away | rooms, landscapes, close-ups |
| alone | nothing left out as stage but a floor under it or a dome around it (`set.other === 0`) | an object in a scene |
| no overlay | no page element over the canvas whose positions, seen from cameras >= 12 degrees apart, all point at one 3D point (`pinnedTo3D`) | hotspots and labels placed with the page's own camera maths |

No page target is needed (a splat viewer with its own controls qualifies). A page that fails only
"alone" or "no overlay" is **object-like**: it keeps the camera rig but takes its focus from the same
core glass.

**One decision per page** (panel 2026-11-27). The verdict is made once, before any depth is shown, and
kept: an object page keeps the display rig in orbit, fly and zoom; any other page keeps the camera rig,
an orbit mode included. Nothing is decided again and no rig changes under the user. The page's own
controls drive everything; the only difference from the 2D page is the rig and its field of view. A
demote / promote cycle (fly out, orbit back in) was tried and dropped: every change read as the scene
leaving and coming back. The one late change left is a page whose pinned overlays are found after
go-live (they need 12 degrees of camera motion to tell): it goes to the camera rig, once.

**The core glass (`coreGlass`).** On the display rig (and on the camera rig of an object-like page) the
glass sits a third (`glassFront`) of the way into the subject's **distance range** from the page camera
(`glassMetric: 'radial'`), the range taken between
the `glassTrim` percentiles of its surface *by area* (adapters' `coreSet` -> `core.sampleSurface`), read
whenever the camera or the subject moves. Distance from the camera, not depth along its axis: turning
the camera never moves the glass, and the rule has an answer wherever the camera stands (inside the
subject, past it, looking away). It is not clamped by the page's clip planes (a viewer that sets far
0.01 in its fly mode dragged the glass to 0.009 units: the scene shrank away and came back). By area: a thin tail, strap or
antenna falls outside the range. The stage (anything that holds the camera, a flat part larger than the
frame, parts off the frame) is left out, and the set is frozen at the verdict. Every angle: a long
subject is never recessed side-on nor pushed far out end-on, and a zoom (the page's camera moving in) is
a smaller virtual display, so the subject stays on the glass. It is a fixed function of shape and view:
it never hunts. Two cuts were tried and dropped: a fixed offset from the pivot (recessed side-on), and a
third of the surface *area* in front (a watch whose area is mostly in its case put the glass on the dial).
Fallbacks: unreadable vertex data, skinned or instanced meshes, and compressed splats whose centres are
on the GPU use the part's bounding box.

**The frame-rate guard only notes** (`guardStandDown: false`). A page that is live in 3D stays in 3D:
going back to 2D and retrying 6 s later read as the scene leaving and coming back, worse than a slow 3D
picture. The guard logs the rate once per canvas (`... staying in 3D (the guard only notes)`).
`guardStandDown: true` restores the 0.7 stand-down and retry (the harness's guard cases use it).

**The rig morph (`rigMorph`).** The two rigs are one family (the contract: runtime
`docs/specs/extensions/XR_DXR_view_rig.md` section 4; the code: displayxr-common `dxr_rig_transition`). A
rig change after go-live writes the rig that was showing in camera form and moves to the new rig's as a
**dolly zoom**: the field of view moves in angle and the camera position follows it so that the plane the
two rigs frame alike keeps its size (moving the two independently shrank the subject by a fifth
mid-way); the focus plane moves in diopters as seen from the page camera. With one decision per page it
runs only for the late overlay change above. Needs the panel size and the nominal viewer; without them
the change is the old fade.

**The raw-pair guard.** A canvas must never reach the screen as its raw side-by-side store:

- **A 2:1 store** (`eyeScale: 1`): the store is twice as wide as the canvas box. The browser's join
  recognises a canvas by that shape (browser-pvt#257's rescue, patch 0390); with the 0.7.x store (the
  box's own shape) a mis-join at the first page of a fresh browser showed each eye the whole store,
  persistently, and nothing a page can read reports it. Panel: 3 of 3 fresh launches wrong before,
  11 of 11 right after.
- **The cover is never an opaque occluder** (`coverOpacity` 0.996): under an opaque cover the compositor
  drops the canvas's quad and the join cannot start until the cover goes.
- **The cover waits for the browser's word** (`XRDisplayLayer.wovenState === 'woven'`), not only `holdMs`.
- **No join by `coverMaxMs`:** back to 2D (the store is mono before the cover goes), not an uncovered pair.
- **A live canvas reported `withheld` for `withheldMs`:** back to 2D, and another try in 3 s.

The harness keeps the 0.7.x store, glass and rig for its older cases (`run.mjs`: `eyeScale 0.5`,
`coreGlass false`, `rig 'camera'`); `test/cases/autorig.mjs` runs the product defaults. `test/probe-live.mjs
<url>` runs the dev build on a live page in headless Chrome and prints what it decided.

### Rigs: camera by default, display on Ctrl+Alt+P

**The automatic rig (v0.7.13, David: "obviously an object-centric scene").** Until the user picks a
style in the chip, the core picks the rig itself, once per activation, at the moment the rig's
scale is decided (`setScaleOnce`; the rig is still flat then, so the choice never shows as a jump).
It uses the signals the convergence tiers already compute:

| the scene | rig | why |
|---|---|---|
| the page's own target (tier 1: an orbit target, or the `lookAt` / `setTarget` the camera looks at), the scene not open (not latched, no world holds the camera, not surrounded), no walk hint (pointer lock, first-person / fly controls) | **display** ("Object on the glass") | an object on a turntable: the portal pivots about the target, natural IPD and full head parallax |
| an open scene (tier 3, any of the latch signals) | camera ("Scene camera") | the fixed 2 m focus at real scale |
| no page target (tier 2, the estimator's object viewer) | camera | no orbit to pivot the portal about; kept on the author's camera until panel passes say otherwise |

An open scene that latches **later** (a walk, a surround) moves an automatic display rig back to the
camera rig. One console line per decision names the style and the reason (`style: Object on the glass
(display rig), automatic: object on a turntable (target: camera.lookAt)`), and the go-live line says
`rig camera (automatic: decided with the scale)`. **A choice in the chip (or `Ctrl+Alt+P`) ends the
automatic rig** for the document and, remembered, for the site: the host passes it back as
`cfg.rig`. `cfg.rig` other than `'camera'` / `'display'` (absent, `'auto'`) means no choice. The dev
host (`host-dev.js`) no longer defaults it to `'camera'`; the harness (`test/run.mjs`) does, for every
case except the automatic-rig cases (`test/cases/autorig.mjs`). **The browser needs a follow-up:** its
host passes `kAuto3DDefaultRig = kCamera` when the site stored nothing (browser-pvt patch 0281), so
until it passes no rig the product never reaches the automatic rig.

**Eyes anchored on the page camera (v0.7.12, David: "keep the page's original camera; add only IPD +
convergence", for games too).** What the runtime's camera rig does with the head (XR_DXR_view_rig §3,
`dxr_camera3d_compute_view`): the eye relative to the **canvas centre**, its z minus the nominal
distance, its centre pulled toward the canvas axis by `parallaxFactor`, × m2v. So the nominal distance
is already subtracted, but the nominal viewer's height above the window (0.1 m on most panels) and the
canvas's own offset on the panel are not: at rest the eyes sat m2v × pf × (nominal − canvas centre) off
the page camera (2.2 units right and 0.4 down at m2v 8 for the harness's off-centre canvas, case
`anchor-est-off`), reframing the author's shot and, in a mesh room, pushing the eyes toward a wall.
Now (`core.anchorEyes`, camera rig only, every session frame): that rest offset is subtracted from both
eyes and each frustum is re-sheared for the eye's new position (the runtime's own
`dxr_offaxis_projection` relation, `P[8] = −shear.x / ro`, `P[0] = (1 + shear.z) / ro`, applied as a
delta), so the screen window stays centred on the page camera's axis at the convergence distance:
**at the nominal head the eyes straddle the page camera and see the author's frustum exactly** (each
sheared only by its own ±IPD/2); off-axis per eye; the convergence plane keeps zero disparity. Only the
head's **deviation** from nominal moves the eyes, × m2v × pf as before. On an estimator / target scale
that deviation is **clamped** to `T.eyeLeanMax` (0.5) × the nearest surface in view (the estimator's
nearest bounded sphere, `z − r`, and the convergence distance): normal parallax is unchanged, but
leaning in cannot carry the eyes into the model (a 0.6 m lean at m2v 8 is 4.8 units; with the knot 6.9
ahead it stops at 3.47). **Open (fixed) scenes keep the anchor** (rest = page camera, so arrival.space at
rest renders from the page camera) **without the clamp**: at real scale the deviation is the viewer's
real head motion. The display rig is untouched (a portal: the eyes belong at the viewer's distance).
Inputs: the panel's size from `XRDisplayInfo`, the nominal viewer, and the canvas centre on the panel,
estimated as the SDK's `tileScreenRect` does (`screenX/Y` + browser chrome + the client rect; exact at
100 % page zoom, refreshed every 30 frames). **The nominal viewer:** `XRDisplayInfo.nominalViewerPosition`
when the browser reports it; DisplayXR Browser 1.10.6 does not (its `getDisplayInfo()` has the panel size
and the view scale only), so the fallback is `T.nominalFallback` = **(0, 0.1, 0.6) m**, the nominal the
runtime itself uses on the shipping displays: the Leia SR plug-in reports it (`displayxr-cli info`: "SR
nominal viewing position: (0.0, 100.0, 600.0) mm"), sim_display seats its viewer 0.1 m up too, and the
camera rig takes only its y and z (x is 0). Only x / y enter the anchor (the runtime subtracts z). One
console line per canvas says which: `eye anchor: nominal viewer (0.000, 0.100, 0.600) m by fallback …` or
`… as the display reports it`. Without a panel size the views are used as they come.
`T.eyeAnchor: false` is the A/B.

**The scale is set once (v0.7.11, David: "if we ever use m2v it cannot change, the scale is set once and
we'd better get it right").** A rig's scale multiplies the viewer's head offset (since v0.7.12 only its
deviation from nominal) into the eyes' offset from the page camera, so a scale that follows the estimate moves the eyes through the scene as the viewer walks
(arrival.space on the panel, #319: page camera at y 1.23, eyes at y 6.8). So, per activation:
- **open scene:** m2v 1, at once (and for good: open latches). It is the one change allowed after a
  decision: an estimator scale is replaced once if the scene turns out to be open (logged).
- **page target:** its distance, at once (exact);
- **estimator:** `T.scaleSamples` (3) consecutive estimates (every 10 frames until decided) within
  `T.scaleSpread` (10 %) of their median, on a quiet page (the guard's loading test: document complete,
  no resource for 1 s), else what there is `T.scaleMaxWaitMs` (8 s) after the flip. With **no real
  estimate yet** on a page still loading or with nothing in view yet, it waits up to
  `T.scaleLoadMaxMs` (45 s) instead (v0.8.3: lepoly.com streams its model for 20 s+ through one
  request the loading test does not see, and the 8 s fallback froze a guess for the whole
  activation). Until then the rig is flat (both eyes on the page camera) and the depth fades in once
  it is set. The page camera's depth range bounds the convergence (2 × near .. 0.9 × far) only where
  it is usable: a camera that fits near / far to content not loaded yet (lepoly: far = -Infinity)
  bounds nothing (v0.8.3; before, every clamp gave -Infinity and the scale froze at m2v 1e-6).
- logged once: `scale set: m2v X (basis; distance D units)` (display rig: the portal's height).
Then frozen: the camera rig's `metersToVirtual = depth × d_scale × Focus / 0.5` and the whole display
rig (portal distance and height = `d_scale × Focus`). The camera rig's **convergence** (`1/d`) keeps
following the estimate / target. Only the user changes the scale afterwards: Focus nearer / farther,
the depth keys, reset, or a new activation (a turn-off and on, a guard retry, a stand-down and
re-conversion each decide again).

- **Camera rig (default).** `{type:'camera', verticalFov, convergenceDiopters = 1/d,
  metersToVirtual = depth·d_scale/0.5, ipd/parallax 1}`, attached to the page camera (identity pose).
  It keeps the author's FOV and framing; comfort = ipd × m2v × diopters × 0.5 = `depth` while the
  convergence is where the scale was set (`depth × d_scale / d` after it moves).
  In an **open scene** (fixed focus, see Convergence): `metersToVirtual = 1` (real scale),
  `convergenceDiopters = 1/2`, `ipd/parallax = clamp(depth / 0.5, 0, 1)`: comfort 0.25 at depth 0.5.
- **Display rig (`Ctrl+Alt+P`).** For object-centric scenes, like the P key in the legacy WebXR
  apps. `{type:'display', position (0, 0, −d_scale), identity orientation, virtualDisplayHeight =
  2·d_scale·tan(vfov/2), ipdFactor = parallaxFactor = depth, perspective 1}`, in the page camera's space. The
  canvas becomes a portal on the convergence plane, square to the page camera and exactly as tall
  as the page camera's view there, so what the author framed at the subject is what the portal
  shows, sitting on the glass. The runtime puts the eyes at the viewer's real distance (m2v = portal
  height / physical canvas height), so the FOV becomes the display's own and the stereo is
  scale-invariant. A display rig's comfort number is its `ipdFactor`, so `depth` keeps one meaning
  on both rigs. The far plane is pushed out by however far behind the page camera the runtime put
  the eyes. Declared, never computed: no Kooima in the page.
  **Rule (v0.5.5): the virtual display's centre is the object view's pivot, and on entering the
  display rig it is the centre of the screen on the convergence plane (page camera + forward ×
  convergence distance).** Mechanism (`core.pivotOffset` / `core.eyePose`, both adapters): the eyes
  hang from a render camera whose rotations — the page camera's, whatever the page's controls pivot
  about — are re-applied about the display's centre; `T.displayPivot: false` is the 0.5.4 rigid
  attach (harness A/B only).

Defaults (`DEFAULT_DEPTH`, one line at the top of `core.js`, David's call: 0.30 on 2026-09-27, raised to 0.50 on 2026-09-28 after a panel pass where 0.3 read shallow): **camera rig
0.50**, **display rig 1.00**. Display depth 1 is the physically true portal: natural IPD and full
head parallax. It is also the ceiling, on both rigs: the display rig's factors are `[0, 1]` in the
`XR_DXR_view_rig` contract (the runtime currently accepts more, as a widening it documents as
temporary while validating the rig converters), and a camera-rig depth above 1 breaks the runtime's
comfort rule. So there is no headroom above 1: on the display rig at its default, `=` does nothing
and `-` is the only way to go. A site stored under v0.3 (one depth for both rigs, tuned on the camera
rig) keeps that value for the camera rig; its display rig starts at 1.00. Both depths are scaled by
the transition fade (`rampK`), which is 1 once settled.

### Cameras that switch projection (PlayCanvas `loaders/glb`)

The adapter goes 3D on the perspective camera and 2D on the orthographic one, and the 1.2 s cover
eats most of each 2 s 3D phase. Skipping the cover on the way back to perspective would need the
browser's join to survive the orthographic phase, and it does not: going 2D **ends the session and
closes the layer**. In the browser, ending an inline-3D session clears the document's weave rects
and retracts its 3D demand (browser-pvt patch 0058), so the panel itself drops to 2D after its
300 ms debounce, and the per-target weave state of a canvas that stops appearing is pruned after
30 frames (~0.5 s, patch 0061). The element's identity token does survive (it is derived from the
DOM node, patch 0060), but everything keyed to the live session is gone, so each perspective phase
is a fresh session and a fresh layer, and it keeps the full cover. The harness pins this (case
`b-flip`).

The alternative is a product decision, not a timing fix: keep the session and the layer through
the orthographic phase and draw it flat into both halves (what the three.js adapter already does
for ortho passes). The join then survives and the way back to 3D needs no cover, but the
orthographic phase becomes a flat woven picture (the panel stays in 3D) instead of true 2D.

`window.__dxrAuto3D.state()` reports every canvas seen, which engine drew it, what was converted,
and why the rest were not. `window.__dxrAuto3D.probe()` asks the live layer for `getDisplayInfo()`
and `getRenderingModes()`. Console lines are tagged `[dxr-auto3d]`.

## Testing without a display

`test/` holds a headless harness: real-GPU Chrome through `puppeteer-core`, driven against a
**fake** inline-3D session (`test/fake-xr.js`). The fake provides `isSessionSupported` /
`requestSession('inline-3d')`, an `XRDisplayLayer` that records `setViewRig`, and frames with two
views: identity poses, with an off-axis skew of ±0.1 in `P[8]`. That skew moves every pixel by
0.1 NDC whatever its depth, so the right half must equal the left half shifted by 0.1 × eye width
(**64 px** on a 640 px eye). The scripts are injected with `page.evaluateOnNewDocument` (main
world, before any page script, the same timing as the extension's content scripts) rather than
`--load-extension`, so the pre-split `content.js` can be swapped in for the parity run. `run.mjs`
builds `dist/` **in memory** from the sources (`build.mjs`'s `build()`), so it always tests the
working tree, never a stale committed `dist/`. Cases are a registry: every `test/cases/*.mjs`
default-exports `(env) => case[]`, loaded in file-name order; a case may carry its own
`run(page, helpers)` / `check(r, t, helpers)`. Dev-mode cases inject `dist/auto3d-dev.js` and read
`window.__dxrAuto3D`; product-mode cases (`productShim(hostCfg)`) inject `test/fake-host.js`, which
evaluates `dist/auto3d-sentinel.js` + `dist/auto3d-core.js` with an indirect `eval` as the browser
would and records `loadCore` calls, `cap.save` and `cap.report` on `window.__dxrFakeHost`.

```bash
cd tools/auto3d-shim/test
npm install                      # puppeteer-core only
node deps.mjs                    # three@0.180.0 + playcanvas@2.22.3 + playcanvas@2.23.0 + @sparkjsdev/spark@2.2.0 + @playcanvas/supersplat-viewer@1.37.0 + babylonjs@9.32.0 + babylonjs-gui@9.32.0 into .deps/ (npm pack; local overrides below)
node run.mjs                     # every case; `node run.mjs a a-legacy` for one; KEEP=1 writes out/<case>.png
```

**Engines, and a box with no registry access.** `deps.mjs` fails loudly (non-zero exit, the file
and the override to use) instead of leaving a page that never converts, and `run.mjs` checks the
same files and the Chrome binary before it starts (exit 2), and fails a case at once, naming
the file, if a page gets a 404 for anything under `/deps/`. Every file can come from a local copy:
`THREE_BUILD_DIR` (`three.module.js` + `three.core.js`), `PLAYCANVAS_MJS`, and for the addons
`THREE_ORBIT_CONTROLS` / `PLAYCANVAS_CAMERA_CONTROLS`, or found next to the first two when they point
into an npm package layout (`<THREE_BUILD_DIR>/../examples/jsm/controls/OrbitControls.js`,
`<PLAYCANVAS_MJS>/../../scripts/esm/camera-controls.mjs`). The Spark page also needs
`SPARK_DIST` (a dir holding `spark.module.js`; default `npm pack @sparkjsdev/spark@2.2.0`) and
three's `postprocessing/Pass.js` (`THREE_PASS_JS`, or next to `THREE_BUILD_DIR` in an npm layout).
The CameraFrame pages need playcanvas 2.23.0 (`PLAYCANVAS_CF_MJS`, its `build/playcanvas.mjs`) and the
real-viewer cases supersplat-viewer 1.37.0's `public/` (`SUPERSPLAT_VIEWER_DIR`, holding `index.html`,
`index.js`, `index.css`). The Babylon.js pages need babylonjs 9.32.0's UMD `babylon.js` (`BABYLON_JS`) and babylonjs-gui
9.32.0's `babylon.gui.js` (`BABYLON_GUI_JS`).
With all of them set, nothing is fetched. (On the Windows box `npm` may not
be on the shell `deps.mjs` spawns: point the overrides at `npm pack`ed copies.)

A converting case settles only once the go-live depth fade has finished (`rampK` exactly 1, no ramp
running), so the rig is always sampled at the configured depth.

| case | page | asserts |
|---|---|---|
| `a` | `pages/three-keyframes.html`: keyframe turntable, shadowed floor, flat HUD pass; freezes after 60 frames (replay from then on) | SBS = 2 × eye, the page still sees its mono `canvas.width`, halves differ, 64 px shift, stereo > 0, no flat scene frame after the eyes arrive, rig fields, convergence 8 ± 5 % |
| `spark` | `pages/three-spark.html`: Spark 2.2.0, a procedural `SplatMesh` (~3k splats), `setAnimationLoop`, `lookAt` the lattice 5 units ahead | as `a`, plus: ONE Spark update per stereo frame, no regenerate / re-sort once settled, the last sort made for the camera of the last update, Spark's `renderSize` = the eye (fails without v0.5.4: the page's mono store) |
| `spark-eyes` | the same page, the fake's eyes 0.04 apart (`eyeX` 0.02) | skew shift minus the eyes' parallax (≈ 56 px), stable frame, the same Spark assertions (fail without the one-frame-per-pair change) |
| `spark-idle` | `three-spark.html?freeze=30`: stops drawing once sorted | as `spark`, with every frame a replay |
| `spark-est` | `three-spark.html?at=7`: no `lookAt`, the lattice 7 units ahead | as `a`, convergence 7 ± 5 % from the `estimator` (the SplatMesh's sampled centres; 5.00, the default, before) |
| `spark-room` | `three-spark.html?room=1`: no `lookAt`, the camera inside the mesh (lattice 8 ahead + a sparse 15-unit shell of large splats around the camera): an open scene | as `a`, convergence exactly 2 from `fixed` (via `open scene`), rig at real scale: `metersToVirtual` 1, ipd = parallax = 1 at depth 0.5 |
| `spark-room-percentile` | the same page, cfg `openSceneMode: 'percentile'` | convergence 8.6 ± 5 % from the `estimator` (the 0.5.3 room rule, 70th percentile: the back of the lattice; the weighted median gave 8.06, the r²-weighted centroid 10.4) |
| `spark-room-percentile-p50` | the same, plus cfg `convRoomPercentile: 0.5` | convergence 8 ± 5 % (the weighted median: the key is live) |
| `spark-room-subject` | `three-spark.html?room=1`, a 0.4-unit box added 3 units ahead 1 s after settling | v0.7.11: `fixed` (2, m2v 1, latched) before AND 5 s after the box, no settle line (≤ 0.7.9: `estimator` after, converging on the box) |
| `spark-room-props` | `three-spark.html?room=1&subject=1`: the box in view from the start | open with a bounded prop in view: `fixed`, convergence 2 (v0.7.11) |
| `spark-room-latch` | `three-spark.html?room=1`, fake head offset (0, 0.1, 0.6) m, then `__leaveRoom()` (camera 40 back, outside every bound) | `fixed` 2, latched, m2v 1, eye 0 within 0.7 of the page camera before AND 4 s after (v0.7.11) |
| `walk-room-still` | `pages/three-walk.html?scene=room&cam=still`: a mesh room (floor + four separate wall meshes 3 high + crates), no `lookAt`, the camera still inside at eye height | v0.7.12: open by **surround**: `fixed` 2, m2v 1, latched, one `open scene: surrounded: …` line |
| `walk-room-fps` | `?scene=room&cam=walk`: a first-person stroll round the room | open (walk or surround, whichever first), one line |
| `walk-field` | `?scene=field&cam=walk`: open ground, pillars 40 ahead only (never surrounded), walking forward and looking ±20° | open by the **walk** motion classifier (`walk: the camera moved … and turned …`) |
| `walk-plc` | `?scene=model&cam=plc`: the model page with a PointerLockControls-shaped `window.controls` on the camera | open by `walk: PointerLockControls (window.controls)` |
| `walk-fpc` | `?scene=field&cam=fpc`: a FirstPersonControls-shaped `window.controls`, the page `lookAt`s 100 ahead every frame | open by `walk: FirstPersonControls`; the lookAt target no longer wins: `fixed` 2 |
| `walk-model-still` / `-orbit` / `-dolly` | `?scene=model`: case `a`'s scene (a knot on a 40-unit floor, camera 8 back) still, orbiting it (radius 8, facing it, no `lookAt`), dollying 4–8 along the axis | stay the **estimator** for 8 s: not latched, no open line, m2v ≠ 1 |
| `walk-room-off` | `?scene=room&cam=still`, cfg `openWalk` / `openSurround` false | the A/B: the estimator |
| `anchor-est-rest` | `?scene=model&cam=still`, the fake's **runtime model** (`fake.nominal` [0, 0.1, 0.65]: eyes as `dxr_camera3d_compute_view` places them, relative to the canvas centre; frusta sheared by eye × diopters), head at nominal | v0.7.12: estimator m2v 8; eye midpoint on the page camera (< 1e-4); the two eyes' P[8] opposite, P[9] 0 (the author's frustum ± IPD/2); the removed rest offset > 0.5 units |
| `anchor-est-unreported` / `anchor-fixed-unreported` | the runtime model at the runtime's nominal (0, 0.1, 0.6), **not reported** (the real panel's `getDisplayInfo()` shape) | the fallback nominal: eye midpoint on the page camera (< 1e-4), one `eye anchor: … by fallback` line |
| `anchor-default-fake` | the default fake: the real panel shape, the legacy views plus the runtime's rest offset at its nominal | the offset (> 0.5 units) is taken off again: midpoint on the page camera. Every other case runs on this (so its views are what they were); `a` + `a-legacy` (byte parity: the rest offset and the anchor round-trip the float32 frustum by an ulp, so both run without them) and the two pre-0.7.12 head-model cases (`spark-est-head`, `spark-room-latch`) take `fake.noRest` + `eyeAnchor` off |
| `anchor-est-off` | the same, cfg `eyeAnchor: false` | the A/B: eye midpoint at m2v × (nominal − canvas centre) |
| `anchor-fixed-rest` / `-lean` | `?scene=room&cam=still`, runtime model, head at nominal / (0.1, 0.1, 0.48) | fixed rig (m2v 1): midpoint on the page camera / exactly (0.1, 0, −0.17), unclamped |
| `anchor-est-lean` / `-clamp` | `?scene=model&cam=still`, head (0.02, 0.1, 0.62) / (0, 0.1, 0.05) | a small lean is m2v × the deviation, unclamped; a 0.6 m lean (4.8 units) is clamped to 0.5 × the nearest surface (6.94 → 3.47), toward the scene, short of it |
| `spark-est-head` | `three-spark.html?at=7`, the same head offset, then a 3-unit box 3 ahead | estimator scale set once (d 7, m2v 7, logged once); eye 0 at head × m2v (4.3) from the camera; the box moves the convergence > 5 %, m2v stays one value over 4 s, the eye never farther than head × m2v (v0.7.11) |
| `e-postfx-view0` | `three-postfx.html?view=identity`: the chain, its camera kept at `setViewOffset(w, h, 0, 0, w, h)` (the sandworm page at rest), an unlit magenta marker at (0, 1.5, 3) | as `a`, plus the marker's height in the left eye = the page's own projection of it (`window.__expectNdcY`, ± 0.02 NDC). The fake skews x only, so without the view both halves are equally wrong and only this check sees it. Fails before v0.6.3: never converts, with the sandworm page's 2D line |
| `e-postfx-shift` | `?view=shift`: a kept lens shift, 12 % of the height down | as `e-postfx-view0` (marker at 0.515; 0.275 without the view) |
| `e-postfx-crop` | `?view=crop`: a kept 2× crop, off centre | as `e-postfx-view0` (marker at −0.051; 0.275 without the view), the pair shift doubled: 128 px (`pairShift` 0.2) |
| `e-direct-shift` | `?view=shift&chain=0`: the scene straight to the screen | as `e-postfx-shift`. Before v0.6.3 it converted but drew flat, and the cover never dropped |
| `e-postfx-jitter` | `?view=jitter`: a sub-pixel `setViewOffset` around the scene pass only, cleared after it (SSAA / TAA) | no session requested, `flat` with the jitter reason in `state()` and on the HUD, the `stays 2D` console line |
| `e-postfx-taa` | `?view=taa`: a sub-pixel Halton jitter set every frame and never cleared (a page's own TAA) | no session requested, `flat` with the jitter reason in `state()` and on the HUD. Fails on v0.6.3: converts |
| `e-postfx-taa-late` | `?view=taa-late`: the identity view for 30 frames, then the same jitter, left on | converts (one session, one layer), then `back to 2D: the scene pass jitters …`, ends not live with the reason. Fails on v0.6.3: stays live |
| `e-postfx-taa-short` | `?view=taa-short`: sample 1 held for 20 frames (a TAA while the camera moves), then samples 2–6 left set, then the scene pass stops (settled) | `back to 2D: the scene pass jitters …`, ends not live with the reason. Fails on the first v0.6.4 cut: stays live |
| `e-postfx-taa-half` | `?view=taa&rtScale=0.5`: the same jitter on a half-size scene target, in that target's px (±1 canvas px) | no session requested, `flat` with the jitter reason. Fails on the first v0.6.4 cut: converts |
| `e-postfx-bob` | `?view=bob`: the 12 % lens shift bobs 0.5 px on y, period 8 frames | converts and stays live, the marker at the page's own projection, no jitter line. Fails on v0.6.4: stays 2D |
| `e-postfx-spring` | `?view=spring`: an underdamped spring's tail on x (0.9 px decaying, period 7 frames) | as `e-postfx-bob`. Fails on v0.6.4: stays 2D |
| `e-postfx-parallax` | `?view=parallax`: a lerped mouse parallax on x (the mouse wobbles by whole px, the offset follows at 0.2 a frame) | as `e-postfx-bob`. Fails on v0.6.4: stays 2D |
| `e-postfx-pan` | `?view=pan`: the lens shift drifts 0.3 px a frame, one way, set every frame | converts, the marker at the page's own projection: a slow pan is framing, not jitter |
| `e-postfx-miss` | `?rtScale=0.25`: the scene into a quarter-size target | 2D, and the 2D line names the near miss: `target 320x180 is under half the canvas's 1280x720 px` |
| `e-postfx-eyes` | `three-postfx.html`, the fake's eyes 0.2 apart (`eyeX` 0.1): real parallax | the pair shift is 39 px: the skew's 64 minus the eyes' parallax at the subject (≈ 25). Swapped eyes would give 64 + 25. Until this case, the chain path's eye order was checked with the skew only (depth-independent) |
| `e-postfx-mirror` | `?mirror=1`: the composite samples `vec2(1.0 - vUv.x, vUv.y)`, and a pillar stands off centre | as `a` (64 px, the right way round); `chainMirror` true; the console line `the post chain … mirrors its picture left-right` |
| `e-postfx-mirror-overlay` | `?mirror=1&overlay=1`: after the scene, two overlay scenes (one child each, nothing in view) seeded into targets of their own: three seeds a frame, the last blank, as sandworm's on the panel | as `e-postfx-mirror`, decided on the first ask, convergence 8 from the estimator on the main seed. Fails when the last seed is used instead: never decided (the 3 s fallback, not mirrored), and convergence 5.00 (the default: the overlay's bounds) |
| `e-postfx-mirror-ctl` | the same page, cfg `chainMirror: false` | the pair shift is −64 px: pseudoscopic, the panel's report reproduced |
| `e-postfx-mirror-eyes` | `?mirror=1`, eyes 0.2 apart | 39 px, as `e-postfx-eyes`: eye order and parallax direction kept through the mirror |
| `a-legacy` | the same page with the **pre-split** `content.js` (commit `84b14f7`) | the same, plus **parity with `a`**: byte-identical frame (MAE 0.000), identical rig and convergence |
| `a-off` | the same page, site switched off | no session requested, nothing converted |
| `b` | `pages/pc-mesh.html`: ESM PlayCanvas, **no globals**, `RESOLUTION_AUTO`, render-on-demand after 60 frames | found through the constructor trap, SBS, 64 px shift, counters, rig, convergence 8 ± 5 % |
| `a-kill` / `b-kill` | three.js keyframes / PlayCanvas meshes, both frozen (render on demand): `Ctrl+Alt+3` while live, then again | back to 2D (PlayCanvas: `xrViews` released), the canvas shows one mono view; **no raw pair after `close()`** in the commit model (below); the **out-cover holds a real picture** (textured, and matching the mono canvas the right way up); on again, **3D again within 4 s** with the page not drawing |
| `a-target` | `pages/three-orbit.html`: real `OrbitControls`, target 5 units away, scene centre 8 | convergence 5 ± 5 %, source `target` on the HUD and in `state()` |
| `b-target` | `pages/pc-orbit.html`: the engine's `CameraControls`, `focusPoint` 5 units away | the same |
| `a-display` | three.js keyframes: `-` on the camera rig, `P`, `-`, `=` `=`, `-`, `P`, `P`, then a reload | camera depth 0.5 → 0.4 (m2v 0.4·d/0.5); the display rig declared (portal at −d, height 2·d·tan(fov/2)) at **its** 1.0 with `ipdFactor = parallaxFactor = 1`; `-` there gives **both** 0.8 and leaves the camera rig at 0.4; `=` twice caps at 1.0; each toggle restores that rig's own depth; HUD + `state().depth` show the active rig's; `localStorage` and a reload give camera 0.4 / display 0.8 |
| `a-migrate` | three.js keyframes with a v0.3 `{depth: 0.35}` pre-seeded in `localStorage` | camera 0.35, display 1.0 |
| `b-late` | `pc-mesh.html?stallMs=2500`: the page draws nothing for 2.5 s once the layer exists; the fake has no eyes until 3.2 s and no display API; `noViewsMs` 1.5 s | converts with ONE layer and no false no-eyes stand-down (the timer starts at the first draw, ~2.5 s in) |
| `b-noviews` | `pc-mesh.html`, no eyes ever, no display API, `noViewsMs` 1.5 s | back to 2D (layer closed) 1.5-2.5 s after the FIRST DRAW, with the reason in the console: the timer still fires |
| `b-flip` | `pages/pc-flip.html`: one camera alternating perspective / orthographic every 2 s | 2D in each ortho phase, 3D in each perspective phase, a fresh session + layer each time with the full cover (the behaviour documented above), no raw pair at any close |
| `a-golive` / `b-golive` | three.js keyframes / PlayCanvas meshes, `maxSbsWidth` 1024 (the store 1024 wide on a 1280 page, as 3072 on a 3840 panel), commit model | as `a` / `b`, plus the go-live (#339): the frame committed before the layer is the side-by-side store (1024 × 720), under the cover |
| `a-golive-ab` / `b-golive-ab` | the same, `bindAfterCommit: false` (TEST ONLY: the layer in the flip task, v0.7.9) | the frame committed before the layer is the page's mono picture (1280 × 720), uncovered: the check sees the bug |
| `a-golive-decoy` / `a-golive-decoy-ab` | `a-golive` / `a-golive-ab` with a 96 × 48 2D canvas (a logo) ahead of the 3D one in the DOM (`?decoy=1`) | as `a-golive` / `a-golive-ab`: the go-live check and the pixel reads use the canvas that goes live, not the page's first (a harness that read the first canvas compared the 96 × 48 logo with the store) |
| `c` | `pages/pc-gsplat.html`: `ports_25.sog` (from the gallery repo's `public/bench/`; `SOG_DIR` to override), `window.app` | as `b`, plus the footprint shader patched; convergence = 2.5 bounding radii ± 5 % |
| `d` | the SDK's `samples/splat/?engine=playcanvas&url=/bench/ports_25.sog` | the shim stands down: `foreign` set, no session of its own, nothing converted, the HUD says so, no `app found` line after the stand-down |
| `d-pc` | `pc-mesh.html?xrFirst=1`: the page asks for `inline-3d` before its app exists | as `d`; fails without v0.5.4 (the app's constructor loaded the core, which stood down, and the same find then took the app on: `PlayCanvas app found` after `standing down`) |
| `p-smoke` | three.js keyframes in **product mode** (fake host, `decision: 'allow'`), with a hostile `__dxrAuto3DTestCfg` | goes live; `loadCore` once; reports are transitions only (converting before live); nothing saved; no `__dxrAuto3D` / HUD; the test config is ignored; the only window symbol is the value-only marker |
| `p-block` | product mode, `decision: 'block'` | the core is never loaded, no session |
| `p-double` / `p-double-dev` | the product injector and the dev bundle both injected, in either order | the first injector wins: one core, one session, one layer |
| `s-cost` | `pages/plain-2000.html`: 2,000 elements, no engine, product mode | `loadCore` never called; only `HTMLCanvasElement.prototype.getContext` changed; `'pc' in window` false; no timers; only new window key `__THREE_DEVTOOLS__`; sentinel eval < 0.5 ms (median of 5); `div.id` reads within ±5 % of a control |
| `s-late-canvas` | `pages/plain-late-canvas.html`: a canvas added after load (id read, never a context) and a `2d` canvas, product mode | `loadCore` never called; no sentinel timer pending or ever created (fails without v0.5.4: the observer's arm scheduled the 10 s expiry sweep, the corpus's google.com finding) |
| `s-meta` / `s-meta-boot` / `s-meta-late` | `pages/meta-off.html`: the meta static, inserted before the first draw, inserted 2.5 s in while live | core never loaded / never activates / turned off within 30 session frames; report `optout`; one console line |
| `s-block-pc` | PlayCanvas, product `block` | detect-only: one `{ off, PlayCanvas }` report, no session, the id trap removed |
| `s-cost` (v0.5.1 addition) | the same | the parse-time canvas observer's callbacks < 0.5 ms per load (median of 5) while the 2,000 elements go in |
| `s-pc-dyn` | `pages/pc-dyn.html`: a script-created canvas, inserted and handed to `new Application` in the **same task**, no globals | still **2D**: the observer's callback is a microtask, so the id is read before the trap exists (and before the context); the page keeps working, one console line says why, the trap expires |
| `s-pc-dyn-defer` | `pc-dyn.html?defer=1`: the launcher pattern, inserted then `new Application` in a later task | **3D**, found through the id trap the observer armed; no sentinel timer 1 s after go-live |
| `s-three-settle` | three.js keyframes, product | once live, no PlayCanvas search timer (poll / sweep) pending 1 s after go-live, none created in the next 3 s, id trap off |
| `s-three-extra-gl` | three.js keyframes + a second WebGL canvas | the search goes on after go-live (another canvas has WebGL); the page then asks for `immersive-vr` → stand-down for good → `S.disarm()`: no timer, the extra canvas's id trap off |
| `s-dev-plain` | the dev bundle on the plain page | the core is not loaded (no `__dxrAuto3D`, no HUD) |
| `g-trip` | PlayCanvas orbit, `frameCostMs` 90 in the fake session rAF (3D ~10 fps), no 2D baseline | the guard trips, waits `guardRetryMs` (report `converting`), retries ONCE with the wait's 2D rate as baseline, trips again → blocks; two sessions, still two 5 s later, report `guard`, no raw pair at either close (commit model), the out-cover holds a picture |
| `g-retry` | PlayCanvas orbit, the page's own rAF burns 90 ms from the start (no baseline) | first trip → ONE retry, whose baseline is the ~10 fps drawn during the wait → **live**, two sessions, no `guard` report |
| `g-loading` | PlayCanvas orbit, the page burns 90 ms a frame (~10 fps) for 5 s after go-live, then runs clean | ends **live**, no `guard` report (the warm-up) |
| `g-loading-long` | the same, 8 s of burn | first trip during the load, 2D fast meanwhile, ONE retry anyway → **live** (v0.5.1 blocked here) |
| `g-steady` | the page alternates 120 / 60 ms burns every 700 ms for 15 s after go-live (still streaming) | the retry waits past `guardRetryMs` until the 2D rate is steady (after 16.2 s), names it, and ends **live** |
| `g-30fps` | the page's own rAF burns 90 ms a frame (~10 fps in 2D and 3D; below `guardFps` 15, never below 0.6 × baseline) | the guard does **not** trip |
| `g-clamp-three` / `g-clamp-pc` | `glLimit` 512 | eye ≤ 512 with the aspect kept, the skew shift still ≈ 0.1 × eye width |
| `a-dpr2` | `three-keyframes.html?pr=1&w=600&h=400` on a DPR 2 viewport (`deviceScaleFactor` 2) | eye 600×800 (half the device width, the full device height), SBS 1200×800, skew shift 60 px; the page reads 600×400 at pixel ratio 1; its store is 600×400 again after the turn-off |
| `g-reduced` | `prefers-reduced-motion: reduce` | `rampMs` 1, and the turn-off still takes the out-cover |
| `pivot-three-orbit` / `pivot-pc-orbit` | `three-orbit.html` (OrbitControls, target 5 ahead) / `pc-orbit.html` (CameraControls), camera rig → display rig (`ctl.setRig`) | the display's centre (page camera × (pivot offset + rig position)) = the camera rig's convergence point (screen centre on the convergence plane) within 1 %, `virtualDisplayHeight` = the camera rig's framing there (2·d·tan(vfov/2)) within 1 %; three: after a 25° orbit about the controls' target the centre is still on the target; back on the camera rig, no offset |
| `pivot-spark-room` / `pivot-pc-mesh` | `three-spark.html?room=1` (Spark open world, fixed 2 m) / `pc-mesh.html`, the same toggle, then a 25° first-person turn (the camera rotates about itself, 5 × 5°) | as above, plus: the display's centre moves < 1 % of d across the view axis; eye 0 as the adapter composed it sits at centre − forward·d (the render camera orbits the display), not at the page camera; A/B with `displayPivot: false` the same turn swings it by > 30 % of d (0.5.4) |
| `g-shadow` / `g-shadow-ctl` | `pages/pc-shadow.html`, display rig, eyes pulled far back | with the offset the ground patch in each eye tile is shadowed (~20 levels darker) and `shadowDistance` is restored after; with it off (control) the eyes lose the shadow |
| `chip-place` / `chip-fallback` / `chip-none` | three.js keyframes; `pages/three-corner-ui.html` (fixed UI in one or all corners) | top layer, top-right inset 8, ≤ 64×28, no render-surface CSS, hit test hits the host; bottom-right when top-right is taken; none when all four are |
| `chip-click` / `chip-offer` | product host | click → off + `block`, again → on + `allow`, "Just this time" saves nothing; offer → outlined pill, click converts + saves `allow` |
| `chip-input` | three.js keyframes | a drag starting on the pill reaches no page bubble listener and moves nothing |
| `chip-layout` | three.js keyframes | **no layout change**: DOM, attributes, boxes and computed styles identical before / after go-live (host + cover excluded, R7 allowlisted); the only attribute added is the canvas's `data-dxr-auto3d="live"` |
| `chip-dialog` | `pages/three-dialog.html` | a page `<dialog>` modal over the canvas hides the chip; closed, it comes back; the R9 `::backdrop` neutraliser |
| `chip-a11y` | three.js keyframes | roles, menu arrows / Home / End, Escape closes and returns focus, the slider |
| `chip-fs` | three.js, a real `canvas.requestFullscreen()` | a new host (old one gone, one in the document, top layer), **painted** above the fullscreen canvas (pill region differs shown vs hidden), hidden after 3 s idle, back on a move; a fresh host again on exit |
| `chip-cover-max` | three.js, `displayOk` but never two views | cover still up at 2.5 s, gone at ~5 s, layer open and flat; chip **no display** (outline, hollow dot, tooltip), reports end at `{ flat, no-display }`, never `live` |
| `chip-no-display` | three.js, the fake's display API answers "no display" | back to 2D at ~1.5 s; chip **no display** with the tooltip, report `{ flat, no-display }`; a click opens the menu, saves nothing |
| `chip-amber-debounce` | three.js, the fake's views on / off every 500 ms, then gone from 6.5 s | the dot stays green through the flips, turns amber 1-1.6 s after the views stop, and the chip stays live |
| `m-order` | `three-keyframes.html?pr=0.5` (a 640-wide mono store, 1280 SBS), a page-side `MutationObserver` recording the marker and `width` | `data-dxr-auto3d` set before the first write of the SBS width and removed after the write back to mono; on at the first `converting` report |
| `m-three` / `m-pc` | three.js keyframes / PlayCanvas meshes | marker `live` while converted; gone after `Ctrl+Alt+3`, back on re-enable, gone after the page's own `inline-3d` request (three) / a `pagehide` (PlayCanvas, in the same task); the page sees exactly set, remove, set, remove; every `converting` / `live` report made with it on, the `standdown` one with it gone |
| `g-trip` (v0.5.6 addition) | the same | marker set, removed, set, removed: off before the retry's session is requested, off after the block |
| `m-lifted-three` / `m-lifted-pc` | `dxr-lift` on the canvas / on its parent, from insertion | never converted: no session, layer, cover or marker; one `element is lifted` line; report `standdown` / `lifted` |
| `m-lifted-offer` | the same (three.js), product host, `offer` | not offered (chip hidden), report `standdown` / `lifted`, no session |
| `pc-webgpu-mesh` | `pages/pc-webgpu-mesh.html`: `pc-mesh.html` on a WebGPU device (`createGraphicsDevice` + `AppBase`, no globals) | as `b`, plus device and surface `webgpu`, found through the id trap, the eye projection the engine draws with = the fake's GL projection through `toClip`, and the go-live cover `<img>` holds a picture (GPU read-back) |
| `pc-webgpu-dyn` | the same, `?dyn=1`: the canvas is created by script and inserted only after the app exists | found through the trap its `getContext('webgpu')` armed, converts |
| `pc-webgpu-kill` | the same, frozen: `Ctrl+Alt+3` off, then on | as `b-kill` (commit model, out-cover holds a real picture, 3D again), plus the out-cover came from the GPU read-back (`outCoverVia: 'readback'`) |
| `pc-webgpu-near` / `-near-ctl` | `?near=1`: near 0.2, a magenta box 0.3 in front of the camera (clip z -0.33 in GL) | visible in both eyes (> 200 px each); the control (`gpuDepthRange: false`, the GL matrix as is) clips it in both |
| `pc-webgpu-gsplat` / `-cpu` / `-ctl` | `pages/pc-webgpu-gsplat.html`: a 3 × 3 grid of round splats from a PLY written in the page; the fake's `pixelAspect: 2` (a store pixel twice as wide as tall, as on the panel) | as `b`, convergence 5; the WGSL footprint shader patched (GPU sort: the compute projector; `-cpu`: the raster chunk); the white centre splat about 2:1 tall in store pixels in each eye, i.e. round on the display. The control (`pcFootprint: false`): nothing patched, about 1:1 (half height) |
| `s-webgpu-plain` | `pages/plain-webgpu.html`: a webgpu context on a canvas never inserted, no engine, product mode | the canvas carries the id trap; no core, no report, no timer at all |
| `three-webgpu` | `pages/three-webgpu-orbit.html`: `three-orbit.html` (plus a floor) on a real three r180 `WebGPURenderer`, ACES + sRGB output (the frame-buffer target path), three's own `setAnimationLoop`, one `render()` before `init()` | as `a-target` (convergence 5, source `target`), plus backend and surface `webgpu`, clear path `fb`, the eye cameras' `coordinateSystem` = the renderer's (WebGPU), the eye projection three draws with = the fake's GL projection through `toClip` (off-axis x / y kept), the pre-init `render()` passed through (three's own warning only), the go-live cover holds a picture (GPU read-back) |
| `three-webgpu-raw` / `-raw-ctl` | `?raw=1`: `NoToneMapping`, output = the working colour space (the direct path) | both eyes drawn (the generic shift check) and the same clear colour in both halves' corners; the control (`gpuClearFix: false`) leaves eye 0 wiped by eye 1's clear (no scene pixel in the left half) |
| `three-webgpu-pr2` | `?pr=2`: a 2560-wide mono store, a 1280-wide SBS store | converts, the page sees its pixel-ratio-2 canvas, no WebGPU validation error (with three's own size reads answered with the page's numbers, every submit is invalid) |
| `three-webgpu-fallback` | `?webgl=1`: `forceWebGL` (WebGL2 backend), no WebGPU adapter needed | converts; backend `webgl2`, surface `webgl`, `coordinateSystem` WebGL, the GL projection as is |
| `three-webgpu-near` / `-near-ctl` | `?near=1`: near 0.2, a magenta box 0.3 in front of the camera | visible in both eyes; the control (`gpuDepthRange: false`) clips it in both |
| `three-webgpu-kill` | the default page, frozen: `Ctrl+Alt+3` off, then on | as `b-kill`, plus `outCoverVia: 'readback'` |
| `three-webgpu-postfx` | `?postfx=1`: `PostProcessing` with `TSL.pass(scene, camera)`, product mode | goes `live` (engine three.js), one layer, never `flat` (v0.8.2; before, `flat` with the `WebGPU PostProcessing` reason) |
| `three-webgpu-chain` / `-live` / `-fallback` / `-pr2` | `pages/three-webgpu-postfx.html`: `PostProcessing` with `pass(scene, camera)` → `rtt()` → a 4-tap blur, a spot light's perspective shadow camera nested in the scene pass; frozen after 60 frames (render on demand) / `?live=1` / `?webgl=1` (WebGL2 backend) / `?pr=2` | as `three-webgpu` (64 px shift, convergence 5 from the target), plus `gpuChain`, the node frame found, the page camera swapped once per eye (`ppSubs` [1, 1]: the shadow camera is not), the pass and the RTT targets eye-sized, eye 0's projection = the fake's through `toClip` (GL as is on the fallback), no validation error, one layer |
| `three-webgpu-chain-ctl` | the same, `?live=1`, `gpuChainSwap: false` (the chain run per eye, the page camera not swapped) | both halves the same picture (best shift 0, residual 0) |
| `three-webgpu-chain-size-ctl` | the same, `gpuChainEyeSize: false` | the pass and the RTT targets store-sized (2 × the eye wide) |
| `three-webgpu-chain-temporal` | `?temporal=1`: a node of type `AfterImageNode` in the chain (a stand-in for three's addon), product mode | last report `flat` naming the `AfterImageNode`, never live, no layer, the canvas keeps its mono store |
| `p-three-webgpu` | the default page, product mode | goes `live` (engine three.js), one layer, never `flat` |
| `pc-cf-kill` / `pc-cf-webgpu-kill` | `pages/pc-cf-mesh.html?taa=0&vignette=0`: PlayCanvas 2.23, a `CameraFrame` with bloom (an HDR emissive sphere) and SSAO, WebGL2 / WebGPU, frozen | as `b-kill` (64 px shift, rig, convergence 8, commit model, out-cover, on again; WebGPU: `outCoverVia: 'readback'`), plus the split in `state()`: two chains on 640 × 720 targets, eye 0's compose into the left half (clears), eye 1's into the right (no clear); after the stand-down no split is left |
| `pc-cf` / `pc-cf-webgpu` | `pc-cf-mesh.html`: bloom + SSAO + TAA + grading + vignette on a grey clear colour; then the same page with `?bloom=0` | split with taa / bloom / ssao in both chains; the jitter non-zero and moving frame to frame; the sphere in both eyes, 64 px apart; the ring around it brighter than without bloom in BOTH eyes (~205 vs ~110); the vignette per eye (both edges of each eye alike, ~146, centre ~205) |
| `pc-cf-unsplit-ctl` | `pc-cf-mesh.html?taa=0`, `pcCameraFrame: false` (approach a: the CameraFrame left as is under `xrViews`) | a pair comes out, but the vignette is the pair's: each eye's seam side ~205, its outer edge ~146 |
| `pc-cf-toggle` | `pc-cf-mesh.html` on WebGPU; the page sets `cf.enabled = false`, then `true` + `update()` while converted | off: still converted, no split, the camera's `framePasses` empty, both eyes drawn by the plain path; on: the new pass split, same session, both eyes; no stand-down |
| `pc-pe` / `-aa` / `-webgpu` / `-webgpu-aa`, `pc-pe@2.20`, `pc-pe@2.24`, `pc-pe-aa@2.24`, `pc-pe-webgpu@2.24` | `pages/pc-postfx.html`: LEGACY post effects (`camera.postEffects`), two `pc.PostEffect` subclasses (a bloom with its own half-size targets, then a vignette; GLSL + WGSL) over `pc-cf-mesh.html`'s scene; `?aa=1` an MSAA device; then the same page with `?bloom=0` | converts; `state().postEffects`: both effects, the hook ours, the queue's target = the store (1280 × 720; `-aa`: 4 samples), one 640 × 720 eye target per effect, every frame per eye (`mono` 0); the bloom's own targets built once at 320 × 360; the sphere in both eyes, 64 px apart; the ring around it ~137 in BOTH eyes vs ~112 without bloom; the vignette per eye (both edges of each eye ~43, centre 127) |
| `pc-pe-unsplit-ctl` | `pcPostEffects: 'unsplit'` (one chain over the pair) | a pair comes out, but the vignette is the pair's: each eye's seam side 127, its outer edge ~41 |
| `pc-pe-depth` / `pc-pe-rect` / `pc-pe-off-ctl` | `?depth=1` (an effect with `needsDepthBuffer`) / `?rect=1` (a camera rect) / `pcPostEffects: false` | stays 2D: no session, the reason in `state()` and on the HUD |
| `pc-pe-kill` | `pc-postfx.html`, `Ctrl+Alt+3` off, then on | off: `postEffects` null, `xrViews` released, the queue enabled with the camera on its input target at the mono size, ONE vignette over the canvas (41 / 127 / 41), no pair; on: the chain per eye again |
| `pc-pe-toggle` | the page removes both effects, then adds them again, while converted | removed: still converted, plain eyes, `camera.renderTarget` null and no hook left; added: the chain per eye again, same session, no stand-down |
| `pc-cf-gsplat` / `-webgpu` | `pages/pc-cf-gsplat.html`: a unified gsplat (the 3 × 3 grid) under the viewer's CameraFrame configuration; fake `pixelAspect: 2` | split (bloom compiled out on the RGBA8 target, as on the viewer); 64 px shift; the white centre splat ~2:1 tall in store px in each eye (round on the display) |
| `ssv` / `ssv-webgl` | the REAL supersplat-viewer 1.37.0 (WebGPU / `?webgl`) on `.deps/gen/grid.ply` with post effects on; `maxSbsWidth` 1024 so the SBS store (1024) is narrower than the viewer's (1280), as on the panel | converts (found through the id trap); the viewer's own `canvas.width` writes recorded (~300) and the store kept 1024 × 720; the split; 51 px shift; round centre splat in each eye |
| `ssv-webgl-trap-ctl` | the same, `pcCanvasTrap: false` | the viewer pulls the store back to its own 1280 |
| `m-lift-live-three` / `m-lift-live-pc` | the lift attribute added while live | back to 2D in < 3 s through the staged path (out-cover, `mono frame drawn first`), no raw pair at close (commit model), marker removed after the close, no retry 3 s later |

**The commit model** (`window.__fakeXRTrackCommits`, cases `a-kill`, `b-kill`, `b-flip`). After
every frame's rAF callbacks (in a ResizeObserver callback, which runs after them and before paint)
the fake takes a 128×72 copy of the bound canvas: the frame this document commits. `close()` is
modelled as reaching the browser at once, so the frame committed before it, and the next few, are
what the browser shows unwoven; none may be a side-by-side pair unless the cover is up. It is a
model of the browser, not the browser: it catches an ordering that closes before the mono frame is
committed, and says nothing about the real compositor's timing. The same holds at go-live (v0.7.10):
while no layer is open every canvas on the page is watched, each on its own (`committedBy`), and every
`commits` case asserts that the frame committed on the layer's canvas before each `new XRDisplayLayer()`
is the side-by-side store under the cover (`committedAtCreate`). The pixel reads use the canvas last
bound to a layer (`window.__fakeXRCanvas()`), so a page with a smaller canvas ahead of its 3D one reads
the right one (`a-golive-decoy`).

**WebGPU cases** carry `webgpu: true`; when the browser has no WebGPU adapter they are **skipped**
with a loud line (the startup line names the adapter, or why there is none). Chrome 154 headless on
the Windows box needs no extra flag (no `--enable-unsafe-webgpu`): a localhost page gets the NVIDIA
Ampere adapter. A presented WebGPU canvas reads back empty, so the WebGPU pages provide
`window.__grabFrame()` (one frame drawn and read in its drawing task, after the engine's submit) and
the harness uses it instead of its between-frames `drawImage`. The commit model's `ResizeObserver`
snapshot runs after the frame's rAF callbacks, before present, so it works on WebGPU unchanged.

The harness proves the plumbing: detection, sizing, the per-eye matrices, counters, rig numbers,
the convergence estimate and its source, the turn-off ordering, and parity. It cannot prove the
weave, the join timing, or comfort. Those need the display (checklist above).

On Windows the harness uses the installed Chrome (`CHROME=` to override) with ANGLE D3D11. Chrome
is launched with `--disable-features=OpenXR,WebXR`: the fake provides `navigator.xr`, and PlayCanvas's
`xrCompatible` context otherwise makes Chrome load the box's REAL OpenXR runtime, which on a box
with DisplayXR installed can block context creation (every PlayCanvas page then times out on load).

## WebGPU (v0.6.0)

**What works.** PlayCanvas on a WebGPU device (`createGraphicsDevice(canvas, { deviceTypes: ['webgpu'] })`,
then `AppBase`) converts exactly like WebGL2: the same `xrViews` recipe, the same sizing, covers,
turn-off order, guard, rig and convergence. On WebGPU the engine wraps the passes in
`FramePassMultiView`, which falls through to one plain forward render when `device.xrSubImages` is
empty (only the engine's own `XRGPUBinding` path fills it; we never touch `app.xr`), and that forward
loop draws each `RenderView` with its own viewport and bind group, as on WebGL2. Gaussian splats work
on both WebGPU renderers (GPU sort, the default, and CPU sort), with the footprint fix. **three.js
`WebGPURenderer`** converts since v0.6.1 through a second renderer driver in `three-adapter.js`
([below](#threejs-webgpurenderer-v061)), on the same surface. Spark has no WebGPU path at all.

**The surface seam.** Everything in the core that depends on the canvas's graphics API sits behind one
object per canvas, `surface.js`, which the adapter returns from `ad.surface(st)`:

| | WebGL (`surfaces.gl`) | WebGPU (`surfaces.gpu`) |
|---|---|---|
| `limit()` | min of `MAX_TEXTURE_SIZE`, `MAX_RENDERBUFFER_SIZE`, `MAX_VIEWPORT_DIMS` | the **device's** `limits.maxTextureDimension2D` (a canvas texture over it fails `getCurrentTexture()`; there is no separate viewport maximum) |
| `flush()` | nothing | the engine's own `submit()`: at `postrender` PlayCanvas has encoded the frame but not yet submitted it (`frameEnd` does), and a read queued before that submit sees a cleared texture |
| `readEye` (out-cover) | `gl.readPixels`, synchronous, flipped (bottom-up) | `copyTextureToBuffer` of `getCurrentTexture()` in the drawing task, `bytesPerRow` 256-aligned, then `mapAsync`: no Y flip, `bgra8unorm` swizzled, premultiplied alpha divided out, forced opaque. Asynchronous |
| `readFrame` (go-live cover) | `false`: the core's own `drawImage` of the canvas, in the drawing task (unchanged) | the same GPU copy, of the whole store |
| `toClip(proj)` | the matrix itself | **the depth-range rule**, below |

**Both covers are GPU read-backs on WebGPU, never `drawImage` / `toDataURL` of the canvas.** Measured
(Chrome 154, P-W0 probe and this harness): after a WebGPU frame is presented, `drawImage()` of the
canvas into a (GPU-backed) 2D canvas comes back **empty**; inside the drawing task, after the engine's
submit, it is correct. So the go-live cover is read back first and the flip waits for it: the armed
canvas's mono frame starts the read, the flip happens on the first mono frame drawn after the read
landed (the cover is one frame old: a still either way), and a page that stopped drawing is asked for
one more frame (`flipIdle`). The out-cover is inserted once its read has landed (one frame later than
on WebGL, risk R-W6); a `drawImage` still taken in the drawing task stands in only if the read fails.
A canvas configured without `COPY_SRC` (hand-written WebGPU; PlayCanvas and three both set it), or in
an HDR format (`rgba16float`, PlayCanvas's choice when `(dynamic-range: high)` matches), gets no
read-back: one console warning, covers from the drawing task's `drawImage`.

**The depth-range rule.** The runtime's `XRView.projectionMatrix` is **GL clip space** (z -1..1): the
inline-3d session's graphics API stays WebGL unless the session asked for the `webgpu` feature, which
we do not (it is policy-gated and belongs to `XRGPUBinding`). WebGPU clips z to **0..1**. PlayCanvas
converts its own projections (`Camera.applyShaderProjectionTransform`) but uses `xrViews[i].projMat`
**as is**, because its `XRGPUBinding` path already hands out 0..1 matrices. So every eye projection
the shim hands a WebGPU engine goes through `surface.toClip`: **z row := (z row + w row) / 2**
(column-major `m[c*4+2] = (m[c*4+2] + m[c*4+3]) / 2`), the engine's own `_webGpuDepthRangeMatrix`.
Without it, everything nearer than 2 × near is clipped (an object at 1.5 × near is at clip z -0.33)
and half the depth range is wasted. Frustum maths read back from the matrix (`setXrProperties`' fov /
near / far) keeps the GL matrix. three's `WebGPURenderer` driver does the same, plus
`coordinateSystem` on its eye cameras (below).

**What is WebGPU-specific in the adapter.**
- **Gsplat footprint in WGSL**, at the device's `createShaderModule` (the GLSL rewrite is at
  `gl.shaderSource`). Two sites in playcanvas 2.22.3: the compute projector (GPU sort, WebGPU's
  default; `let J1 = focal / vz; let J2 = -J1 / vz * v.xy;`, the y focal from
  `viewportHeight × |(viewProj × (w1, 0)).y|` = `viewportHeight × |P[1][1]|`) and the raster chunk (CPU
  sort; the GLSL shape, with the view uniform block's `viewport_size` / `matrix_projection`, named
  `ub_view` in the final code). A site is patched only when all its anchors match; `footprint.seen /
  patched` counts it. Square pixels are unchanged (`|P[1][1]|`: a flipY target never flips the
  engine's single focal either).
- **Resize.** WebGPU's `setResolution` writes `canvas.width / height`, and the engine's `frameStart`
  re-creates its back buffer when `getCurrentTexture()` comes back another size, so the existing
  `setResolution` wrapper works unchanged and `GPUCanvasContext.configure` is never re-called. The
  engine's WebGPU `maxPixelRatio` (1 by default) shapes only the page's mono store; the SBS store is
  sized by the core from the element's device pixels. **Mid-frame resize (v0.7.11):** the flip and the
  stand-down resize from `postrender`, before the engine's `frameEnd` submit; the canvas resize
  destroys the current texture that frame's passes draw into, so that submit failed validation at every
  conversion (`Destroyed texture [Texture "D3DImageBacking_D3DSharedImage_WebGPUSwapBufferProvider_…"]
  used in a submit`, #319). The adapter now calls the engine's own `device.submit()` before it resizes
  (the same call the cover read-back uses); headless on arrival.space: 3 warnings per run before, 0 after.
- **Finding the app.** On WebGPU the context always exists before the AppBase constructor reads the
  canvas id (`createGraphicsDevice` → `initWebGpu` → `getContext('webgpu')`, then `new AppBase(canvas)`).
  The sentinel arms a canvas on its first `getContext('webgpu')` exactly as on a WebGL context, so a
  script-created canvas that is not even in the document is found (case `pc-webgpu-dyn`; the WebGL
  equivalent, `s-pc-dyn`, stays 2D). A webgpu context is also a signal for the page's opt-out. It
  starts only the **timer-free** part of the globals search (the microtask, `DOMContentLoaded`,
  `load`) and owns no sweep timer (its trap expires lazily), so a WebGPU page with no engine gets no
  sentinel timer (§3.3, case `s-webgpu-plain`).
- **The frame-rate guard** is unchanged: it is fed by the page's draws (`considerActivation`) and the
  session frames, not by the graphics API.

**Open, for the panel (P-W0 probe):** that a WebGPU canvas joins and weaves at all (R-W1: Dawn D3D12
writer, ANGLE D3D11 weave reader, the fence); HDR canvases (R-W3); whether `drawImage` of a
layer-bound WebGPU canvas is empty in the drawing task too (only the fallback depends on it); the
iframe off-axis error on superspl.at (Q5, a Blink fix, independent of WebGPU).

**P-W0 answers (2026-10-08, the real browser and runtime on the panel):** a WebGPU canvas bound to an
`XRDisplayLayer` weaves, including `rgba16float` with `toneMapping: 'extended'` (so HDR canvases are
not refused) and `alphaMode: 'premultiplied'`. An HDR canvas gets no GPU read-back (no 8-bit format
to copy): its covers come from the in-task `drawImage`, which works inside the frame task, before and
while bound (after present it returns the other eye, or nothing). The depth-range conversion matters
on the panel too: near content clips without it.

### three.js `WebGPURenderer` (v0.6.1)

`WebGPURenderer` is three's common `Renderer` over a backend: WebGPU, or the WebGL2 fallback
(`forceWebGL: true`, or no WebGPU adapter at `init()`). It is a different renderer class from
`WebGLRenderer`, not a backend of it, so `three-adapter.js` has a second **renderer driver**
(`st.common`). Everything else (finding the scene camera, the SBS store and the page's virtualised
sizes, replay of render-on-demand frames, the convergence target, covers, turn-off) is shared. One
driver serves both backends: the backend only picks the surface (`surfaces.gpu` from
`renderer.backend.device` + `renderer.getContext()`; `surfaces.gl` from the fallback's context) and
the clip space. Read and tested at three **r180** (the harness's pin); the API it relies on was read at
r178, r182, r184 and r186; the whole harness was run at **r187** (v0.7.3). **Supported: r178 and later**, gated
on the hooks the driver uses rather than on a revision ceiling (see
[Keeping up with three.js](#keeping-up-with-threejs-v073)). r177 and older never announce a `WebGPURenderer`
on `__THREE_DEVTOOLS__` (nothing to find).

How each difference was resolved:

| | WebGLRenderer driver | WebGPURenderer driver |
|---|---|---|
| **init** | the renderer is ready when constructed | it announces itself from its constructor, before `init()` has chosen the backend. It is tracked (wrapped) at once, but a `render()` before `hasInitialized()` passes straight through (r178–r181: three forwards it to `renderAsync`; r182+: three throws, as without the shim), and `unqualified()` answers `WebGPURenderer not initialised yet`. `renderAsync()` (deprecated in r181, common on r178–r180 pages) is routed through the wrapped `render()` once initialised |
| **projection** | the runtime's GL matrix, or reversed-Z | the common renderer calls `updateProjectionMatrix()` (a **symmetric** frustum: the runtime's off-axis one lost) on any camera whose `coordinateSystem` differs from its own, or, with `reversedDepthBuffer` (r182+), that is not marked reversed. So the eye cameras get `coordinateSystem = renderer.coordinateSystem` and `_reversedDepth` before each `render()`, and the matrix in that system's clip space: reversed-Z when `reversedDepthBuffer`, else `surface.toClip` on WebGPU (clip z 0..1), else GL's as is. Frustum culling reads the same pair, so it culls what is drawn |
| **clears** | the scissor confines `autoClear` to the eye's half | a clear covers the **whole** attachment (WebGPU `loadOp: 'clear'` ignores the scissor), so it depends on the output path. **Default** (`fb`: tone mapping on, or the output colour space is not the working one, i.e. sRGB output): each `render()` draws into an intermediate frame-buffer target (cleared whole), then an output pass with `autoClear` off samples it at `screenUV` into the renderer's viewport and scissor on the canvas, which is loaded, never cleared. Two renders into two halves just work. **Direct** (`NoToneMapping` + output = working colour space): the scene draws straight to the canvas, and eye 1's clear would wipe eye 0. Eye 0 then clears with the scissor off (one clear colour in both halves; its draw is still confined by its viewport) and eye 1 draws with `autoClearColor = false` (depth / stencil still clear). The path is read per draw (`needsFrameBufferTarget`, r182+; `_getFrameBufferTarget()` before) and shown as `clearPath` in `state()` |
| **size reads** | the page's numbers, even inside a render | three itself reads `getDrawingBufferSize`, `getViewport`, `getPixelRatio` … (its frame-buffer target, the backend's colour buffer, the screen nodes the output pass samples with). Inside the shim's own calls those see the **real** store; the page's own calls still see its mono one |
| **frame counter** | the eye pair shares one `info.render.frame` | nothing to do: the common `Info` has no `render.frame`, and FRAME-scoped node updates advance only with three's own animation loop, so both eyes already share a frame |
| **post-processing** | per-eye twins of an `EffectComposer` chain | since v0.8.2 the `RenderPipeline` / `PostProcessing` quad runs once per eye, the page camera swapped for the eye's in the chain's nested renders ([below](#threejs-renderpipeline--postprocessing-v082)); a chain that cannot be split is `flat` with the reason |
| **readback** | `readPixels` in the drawing task | WebGPU: the surface's GPU copy (three configures `COPY_SRC`, `alphaMode` premultiplied by default and submits each pass in `finishRender`, so `flush()` is a no-op); the WebGL2 fallback: `readPixels`, as `WebGLRenderer` |

Not done: `ArrayCamera` / multi-view (`renderer.render` with an `ArrayCamera` stays flat per the
existing rule) and WebXR on the WebGPU renderer (`renderer.xr` presenting stands down, as on WebGL).
Spark is WebGL-only.

### three.js `RenderPipeline` / `PostProcessing` (v0.8.2)

`bruno-simon.com` and every threejs.org `webgpu_postprocessing_*` example stayed 2D (`WebGPU PostProcessing — not split
yet`). **Why it was not split:** three's `RenderPipeline` (`PostProcessing` before r183) puts ONE call on the
screen: `renderer.render(quadMesh, orthoCamera)`. Everything else happens inside that draw, from the nodes'
`updateBefore`: a `PassNode` renders the scene with the page camera into its own target, a `BloomNode` runs its
blur quads, an `rtt()` renders its input. The WebGL driver splits an `EffectComposer` by duplicating each
top-level draw as it happens (twins); here there is no top-level chain draw to duplicate, only nested ones,
and the adapter only noted the nested perspective render and reported the page `flat`
(`three-adapter.js` `gpuPostfx`, called from the screen-draw branch and, while converted, as a stand-down).
And running the quad twice is not enough by itself: every chain node is a FRAME node (`NodeUpdateType.FRAME`),
which three runs once per node-frame id, and the id only moves with three's animation loop, so a second
draw in the same frame re-samples the first eye's targets.

**How it is split (`renderGpuChain`).** The chain's quad (a top-level screen draw that nested a
perspective render into a target) is remembered, and while converted it is drawn once per eye:

- into the eye's half (the eye viewport). The pipeline turns tone mapping off and output to the working
  colour space for its quad, so it always draws straight to the canvas; eye 1 keeps eye 0 there
  (`autoClearColor` off for the canvas draw only, the `direct` clear path). Neither eye keeps the scissor
  test on: the WebGL2 backend restores the viewport, not the scissor, after a nested render into a target,
  which clipped eye 1 away (`three-webgpu-chain-fallback` caught it);
- a nested render with the page camera into a target is drawn with that eye's camera instead
  (`nestedRender`): the runtime's off-axis projection in the renderer's clip space, as in a direct
  draw. Any other camera (a spot light's shadow camera, a reflector's) is left alone; the page camera is
  the first perspective camera drawn into a target in the frame's chain draw;
- eye 1 runs under a node-frame id of its own (`nodeFrame.frameId + 0.5`, never reached by three's own
  `++`, put back after), so each FRAME node runs again for it;
- a node sizing itself in `updateBefore` (`PassNode`: `getSize` × `getPixelRatio` to r182,
  `getDrawingBufferSize` since; `BloomNode`, `RTTNode`) is answered with the EYE, so the chain's targets
  are eye-sized, as they are mono-sized on a mono page. The node frame's `updateBeforeNode` is wrapped on
  the instance (`hookNodeFrame`) to know when that is; the nested renders themselves see the real store.
  Without it (`gpuChainEyeSize: false`, the control) the targets take the whole store: still a right pair,
  at twice the pixels, and a bloom blurred half as wide per eye;
- the nested renders see the page's `autoClearColor`, except where the node sets the clears itself
  (r183+'s `PassNode`).

**What stays 2D.** A node that carries a history from frame to frame (TRAA, TAAU, after-image, temporal
denoise / reprojection: each eye would read the other eye's history), or that already makes its own
stereo pair, by the node's type (`node.constructor.type`, which minifiers keep); and a renderer without
`_nodes.nodeFrame`. (A chain of top-level `render()` calls into targets on a `WebGPURenderer` stayed 2D
here too until v0.9.8: see [the page's own top-level chain](#the-pages-own-top-level-chain-on-webgpurenderer-v098).)
A node of that kind added while converted stands
the canvas down with the reason. A chain switched on while converted (or a second one) is split from its
next frame on; the frame it appears in is drawn flat.

**Cost.** Every chain pass runs twice, at eye size (the same pixels as one mono frame of a
full-width chain, plus the per-draw overhead). The shadow map renders for each eye (its node keys on the
camera). The chain's mirror probe (`probeMirror`, WebGL chains) is not run: a node chain that flips its
picture left-right would come out pseudoscopic.

**Verified.** Harness, three r180 (the pin) and r187: `three-webgpu-chain` (render on demand: idle
frames replay the chain per eye), `-live`, `-fallback` (WebGL2 backend), `-pr2`, the controls `-ctl` (no
camera swap: both halves the same picture) and `-size-ctl`, `-temporal`, and `three-webgpu-postfx`
(product mode, live). Live, headless (`test/probe-live.mjs`, three r187): `bruno-simon.com` and
threejs.org `webgpu_postprocessing_bloom` go live, both eyes' page camera swapped once per frame, the
pass targets eye-sized (1280 × 720 of a 2560 × 720 store). **Not seen on the panel**: the pair has not
been judged by eye, and bloom / DOF / SSAO strength per eye against mono is unmeasured.

### The page's own top-level chain on `WebGPURenderer` (v0.9.8)

`norio.github.io/tokyo-platform` stayed 2D with `WebGPU post chain drawn as top-level render() calls into targets —
not split …`. It does not use three's `RenderPipeline`: the page draws its own chain, `setRenderTarget(rt)` +
`render(scene, camera)`, more passes into targets, then a TSL quad to the screen. On a `WebGLRenderer` that shape is
the `EffectComposer` case and has converted since v0.5 (twins: the scene drawn per eye into the target and its
twin, the screen pass per eye with the right eye sampling the twins). **Why it was left flat on WebGPU:** the
screen pass is found, and its textures swapped, by `taintedSwaps`, which reads a WebGL material's `uniforms` and
map properties. A node material keeps its textures in texture nodes, and a TSL pass often makes them inside an
`Fn` body, which no walk of the node graph reaches.

**What changed.**

- `hookNodeTextures` wraps the renderer's `_nodes.getForRender` (on the instance, at its first top-level
  `render()`) and records, per material, the texture nodes of the bindings three built for it
  (`NodeSampledTexture.textureNode`): every texture the material samples, however its graph made them.
- `taintedSwaps` swaps such a node's `.value` to the twin for the right eye. A sampled clone
  (`texNode.sample(uv)`) forwards `.value` to its reference node, so one swap covers every sample of it, and three
  rebinds on the change (`NodeSampledTexture.update` compares the texture).
- The page's own top-level chain on a `WebGPURenderer` takes that path in place of `gpuPostfx(WHY_GPU_TOPCHAIN)`.
  Where the hook did not take (a three that moved `_nodes.getForRender`), it stays flat with that reason: the screen
  quad could never be found, and a live canvas would draw every frame flat.
- `renderPostScreen` applies the WebGPU clear path per eye (`eyeBegin` / `eyeEnd`, as `renderStereo` does): on the
  direct path a whole-attachment clear ignores the scissor, and eye 1's clear would wipe eye 0.

**On the panel** (Browser 1.14.6, this build loaded as an unpacked dev build, 2026-12-15): tokyo-platform goes live
and stays 3D while walking and through its time travel to 2126 and back; flat 5, all before go-live, none after the
eyes arrived. 124 fps in 3D against 240 in 2D (RTX 4090 Laptop; an earlier run of the same path measured 72 against
164). The JS heap stays level (49.1 → 49.8 MB over 20 s in 3D). It draws on three's direct path (no frame-buffer
target), so the per-eye clear in `renderPostScreen` is what keeps its left eye.

**What stays one picture for both eyes.** Values the page computes on the CPU from its camera stay the page
camera's, as on WebGL. On tokyo-platform: its motion blur stays consistent (it reconstructs a pixel's position with
the page camera and reprojects it with the page camera's previous view-projection, so the eye offset cancels); the
sun-shaft origin (a screen position, no disparity) and the puddle reflections (drawn with their own camera, a single
draw) come out flat. Its TAA history target gets a twin like any other, one history per eye; its jitter is lost
(the eye projections come from the runtime), so the TAA only smooths. The mirror probe
(`probeMirror`) gives up on WebGPU (the seed is not a `WebGLRenderTarget`, `mirrorX` false), so a top-level WebGPU
chain that flips its picture left-right would come out pseudoscopic.

**Tests.** `test/pages/three-webgpu-postfx.html?top=1`: the scene into a half-float target, then a
`MeshBasicNodeMaterial` quad whose `colorNode` is an `Fn` that makes its `texture(rt.texture)` node inside its body.
`three-webgpu-topchain` (render on demand: idle frames replayed), `-live`, `-compiled` (`?compile=1`: the materials
built by `compileAsync()` before the page's first `render()`) and `-raw` (`?raw=1`: three's direct path) convert,
right = left shifted by the fake's parallax. Controls: `-raw-ctl` (`gpuClearFix: false`: the right eye's quad clears
the whole canvas and wipes the left eye) and `-nohook` (`gpuNodeTex: false`, test only: as if the renderer had no
`getForRender` to wrap: flat with the v0.9.7 reason, nothing converted).

### three.js r188 (v0.9.12)

The harness runs on r188 (`GPU_VERIFIED` 188). One thing had changed: a page with its own chain of `render()` calls that
builds its materials with `compileAsync()` first stayed flat. three now hands the render objects `compileAsync()` made
to the first `render()`, so `Nodes.getForRender` is not called again, and `hookNodeTextures`, installed at that
`render()`, never saw which textures the chain's quad samples. It is now installed as soon as `init()` resolves.

**Test.** `three-webgpu-topchain-compiled` on r188. r188 also moved the node system into a file of its own
(`three.nodes.js`); `deps.mjs` now stages whatever build files three's own files import.

### A model that arrives after the test (v0.9.11)

three.js's `webgpu_loader_gltf` example on the panel, 2026-12-26: the background only, on the camera rig. The model's
host was answering 503, so there was nothing to test, and the page converted correctly once it loaded. But the same
page with the model 14 s late kept the camera rig for good: the object test gives up after `T.settleMaxMs` (8 s), and
its verdict is the page's.

A verdict on a scene with nothing in it but a floor or a backdrop is now provisional (`verdict.empty`, from the
adapters' `sceneEmpty()`: three.js and PlayCanvas). `verdictWatch` looks for the first geometry, starts the test afresh
when it appears, and an object then gets the display rig through the morph or the fade, never a cut. It is still one
decision per page: any other verdict stays, and a splat world or other geometry around the camera is not empty.

**Test.** `rig-object-late-12s`: the turntable page with its subject 12 s late.

### A camera that follows a character (v0.9.10)

`swingverse.app`, a third-person game in a city, on the panel with 0.9.9: the buildings look flat, and the character is
uncomfortable to look at from some angles. The page is an open scene (the camera stands inside a world), so the focus was
2 units ahead at real scale. Measured over a run of walking, sprinting, turning and swinging, the character stays 5.4 to
8 units from the camera, near the middle of the frame: always well behind the glass, with almost no depth in the scene.

In an **open scene only**, the shim now looks for what the camera follows (`followTick`): a compact thing that keeps its
place near the middle of the frame, at about the same distance, while the camera travels `followTravel` x that distance.
Something that just stands in the world leaves the frame or changes distance before that. An animated figure wins over
anything else, then the largest in the picture. Left out: what the camera carries (its children: a weapon, a cockpit),
instanced crowds, and what is drawn over everything (`depthTest` off). three.js only so far (`followItems`).

- The **focus** is on the followed thing, every frame.
- The **scale** is the one a page target at that distance gets. It is taken once, and again only if the distance stays
  more than 1.6 x away from it for `convRetakeMs`.
- Both glide in over `followMs`, and back to the fixed 2 units at real scale once it has been gone (hidden, removed, out
  of frame) for `followLostMs`.

The near guard still applies. Content far beyond the character still looks fairly flat: past a few times the focus
distance, all of it sits near the depth limit. The same run on `swingverse.app`: "Rook" picked up half a second into
the first move, then held to the end. **Not yet seen on the panel.**

Harness cases (`three-follow.html`): `follow-skinned`, `follow-mesh`, `follow-off` (A/B), and what must not be followed:
`follow-none`, `follow-weapon`, `follow-skyline`.

### A page that uploads its own camera (v0.9.10)

The other half of "the buildings look flat" on `swingverse.app`, and the larger one: the buildings were drawn with the
left eye's camera in **both** eyes, so they had no depth at all whatever the focus. Only the character, the sky and a few
effects were in 3D. The page puts its camera in a uniform buffer of its own, filled in `onBeforeRender` when
`renderer.info.render.frame` has moved. The shim gave both eyes the same frame number (for Spark, which sorts its splats
once per number), so the second eye never got its camera.

Each eye's render now keeps its own number, as two `render()` calls of the page would. Both eyes share one only where
the scene holds a Spark renderer (`hasSpark`). `WebGPURenderer` pages are unchanged: one of them went blank
without the shared number (v0.8.3). `shareFrame: true` is the old rule (harness A/B). What three itself does
once per number (geometry checks, skeletons, video textures, uniform groups) is done per eye.

Harness cases (`three-own-camera.html`): `own-camera`, `own-camera-shared` (the old rule: one camera for both eyes).

**Black after a second conversion** (the panel, 3 of 14 runs, always the first game after loading). The browser
withheld the canvas while page elements covered it, the shim went back to 2D, and when the canvas was uncovered it
converted again. Re-enabling redraws the page's last mono frame (`wake`, meant for pages that draw on demand), and
that redraw had no `opsFreed` guard: the page had resized its targets in the meantime, three brought the freed
`DepthTexture` back at its old size, and every blit into the resized target failed ("Framebuffer is incomplete:
Attachments are not all the same size"), the scene black for seconds. Same fault as the replay's in v0.9.9, on the
other path. `wake` now skips a frame whose passes sample a freed target: the page's own next frame is the repaint.

### A chain that starts, or is resized, while converted (v0.9.9)

`swingverse.app` went black in 3D on an M1 Pro (Chrome, Metal): the city gone, only the page's own DOM left, and the
HUD said 3D while nearly every frame was flat (10 in 3D, 3259 flat). It is a `WebGLRenderer` page. Two faults, both ours:

- **The chain came later than the conversion.** The page draws its title view straight to the screen and turns its
  post effects on when the game starts. A canvas converted in between had no chain, and was never asked again. Now
  a converted canvas whose frame puts the scene into a target, never on the screen, and ends in a full-screen pass
  is split from its next frame on (`noteLateSeed`, `lateChain`; the mirror probe decides first, as before a
  conversion). On a box where the chain was already running at conversion the page always worked (the panel, v0.9.7).
- **The replay brought back a freed depth texture.** The page resizes its targets between two frames, which frees
  them. The shim's replay fell in that gap and drew the page's last full-screen pass, which samples the scene's
  `DepthTexture`. three uploads a depth texture a material samples, so it came back at its old 320x180 size; the
  page's next draw into its 1280x720 target found it there: `Framebuffer is incomplete: Attachments are not all the
  same size`, black from then on. `opsFreed` now skips a replay whose passes sample a freed target
  (`renderer.properties` has no entry for it). The page's own next frame is the repaint.

Not the cause: the small target in the same frame (448x252, under half the canvas) is a helper pass, not the scene.
With both fixes, the same run: 2628 frames in 3D, 17 flat, both eyes whole. **Not yet seen on the panel.**

Harness cases `e-postfx-late` (`three-postfx.html?late=1`), `e-postfx-freed` (`?freed=1`) and its control
`e-postfx-freed-ctl` (`replayFreed: true`, test only: the left eye is black).

### Keeping up with three.js (v0.7.3)

three ships about once a month, and threejs.org's examples move to each release the day it ships.
Through v0.7.2 the `WebGPURenderer` driver had a revision ceiling (r178–r186), so every new release
silently turned the WebGPU examples 2D: `webgpu_loader_gltf` went flat when the examples moved to
r187 (2026-11), while Little Tokyo and SuperSplat, on older or non-three engines, kept working.

So the gate is now **what the driver uses**, not the revision (`three-adapter.js` `missingHooks`):
the common `Renderer` API, plus the two hooks that have already moved once, readiness
(`hasInitialized()` r182+ / `_initialized` r178–r181) and the output path (`needsFrameBufferTarget`
r182+ / `_getFrameBufferTarget()` r178–r181). A revision above `GPU_VERIFIED` converts and logs one
console note; one with a hook missing stays 2D and names it.

The hooks being present does not prove the frame is right, so there is an early warning:
**`test/three-canary.mjs`**, run weekly by `.github/workflows/auto3d-three-canary.yml` (no GPU, no
browser: it fetches `three@latest`'s `three.webgpu.js` and looks for the same hooks):

| exit | meaning | what to do |
|---|---|---|
| 0 | latest ≤ `GPU_VERIFIED`, every hook present | nothing |
| 2 | a newer release, every hook present: it converts, untested | run the harness on it, raise `GPU_VERIFIED`, cut a patch |
| 1 | a hook is **gone**: pages on that release go 2D | fix the driver first |

On exit 1 or 2 the workflow opens (or comments on) one issue, `auto3d: three rNNN canary`. Running
the harness on a release:

```
cd tools/auto3d-shim/test
rm -rf .deps/three && THREE_VERSION=0.188.0 node deps.mjs && node run.mjs
```

(`THREE_VERSION` takes an npm version or `latest`; `.deps/three` must be cleared, since `deps.mjs`
keeps files already present. `deps.mjs` also stages the other build files these import, such as r188's `three.nodes.js`.)

## PlayCanvas `CameraFrame` (v0.6.2)

`CameraFrame` (`extras/render-passes/camera-frame.js`) is how PlayCanvas 2.x pages get post-processing,
and what superspl.at's viewer builds whenever a scene's settings turn on any post effect or high-precision
rendering. It sets `camera.framePasses = [FramePassCameraFrame]`, and the frame graph then adds those
passes instead of the camera's own forward passes (`scene/renderer/forward-renderer.js`
`buildFrameGraph`, `renderAction.useCameraPasses`). Read at playcanvas **2.23.0** (the viewer's own
devDependency) and 2.22.3; the two differ only in bloom's threshold and the scene-half source.

**Why the engine's own XR path is not enough (approach a, measured).** The chain's scene passes are
`RenderPassForward`s, so under `xrViews` they already loop over the views
(`renderForwardInternal`: one draw per `RenderView`, each with its viewport and bind group) and draw
the pair into the scene target. But that target is sized to the canvas
(`setupRenderPasses`: `sceneOptions.resizeSource = cameraComponent.renderTarget`, null = the back
buffer), and every pass after it is one full-screen quad over the pair: one vignette and one
fringing centred on the pair, sharpening and bloom across the seam, SSAO reconstructing with the
pair's aspect, and TAA reprojecting through ONE camera matrix: under `xrViews` the renderer applies
no jitter and never calls `Camera._storeShaderMatrices` (`renderer.js` `setCameraUniforms`), so the
resolve reads stale matrices. The control case `pc-cf-unsplit-ctl` (TEST ONLY `pcCameraFrame: false`)
shows it: a pair comes out, with the vignette's dark edges on the outside of the pair only.

**What it does (approach c, with b's per-eye targets).** The whole chain runs once per eye, each eye
into its own targets of the **eye's** size:

- **Two chains.** Eye 0 is the page's own `FramePassCameraFrame` (A). Eye 1 is B, a second instance
  built from A's own class (`new A.constructor(app, A.cameraFrame, camera, A.options)`, no engine
  namespace needed). Both get `sceneOptions.resizeSource` = the eye size; every other target of the
  chain (SSAO, TAA history, the half-res scene, bloom, DOF) resizes from the scene texture, so
  memory is two half-width chains, about one mono chain. A rebuild of either (an option or layer
  change: `update()` → `reset()` → `setupRenderPasses()`) is re-adopted through a per-instance
  wrapper on `setupRenderPasses`.
- **The page's settings drive both.** `CameraFrame.update()` writes into `renderPassCamera`; once per
  frame it is applied to B with `renderPassCamera` swapped for the call, so bloom, grading, vignette,
  TAA, SSAO and DOF are always the page's own. A's `layersDirty` is passed on to B.
- **Ordering.** `camera.framePasses = [eye 0, eye 1]`: two disabled `FramePass`es (never rendered; the
  frame graph runs their `frameUpdate` and adds their before passes, `frame-graph.js`
  `addRenderPass`) holding `[marker, A]` and `[marker, B, end marker]`. The markers are `FramePass`es
  of the engine's own base class (A's prototype parent) whose `execute` runs at render time, in pass
  order: `device.xrCurrentViewIndex` = the eye, so the forward renderer draws only that view (the
  mechanism the engine's WebGPU multiview path uses, `frame-pass-multi-view.js`), with the view's
  viewport set to the eye target; on WebGPU the whole list still sits in the engine's
  `FramePassMultiView`, which falls through to a plain render. A marker on each compose pass's
  `afterPasses` moves the views back to the eye's half of the store for the after pass (the layers
  after the post chain, e.g. UI). The end marker restores the view index.
- **Compose into the half.** Each compose pass draws its quad into its eye's half
  (`RenderPassShaderQuad.viewport` / `scissor`). Eye 1's compose clears nothing (a WebGPU load-op
  clear ignores the scissor and would wipe eye 0); the frame graph's `compile` then makes eye 0's last
  pass on the back buffer store. The camera-use flags make the pair one camera use: the scene
  `prerender` event and the camera's before passes once, from eye 0; `postrender` from eye 1.
- **TAA.** Each eye has its own history (B owns its `RenderPassTAA`). The engine's Halton jitter
  (same sequence and amplitude, in eye-target pixels) is added to both eye projections, and before
  each eye's resolve the camera carries that eye's previous / inverse view-projection and jitters
  (`render-pass-taa.js` `before()` reads `_viewProjPrevious`, `_viewProjInverse`, `_jitters`).
- **A page that changes its CameraFrame** is followed on `prerender`: a new pass is split again, a
  disabled one leaves the plain `xrViews` path. `CameraFrame.disable()` destroys "its" frame passes,
  i.e. the two proxies: eye 0's destroys A as the page asked, and B with it (case `pc-cf-toggle`).
- **Stand-down** puts `camera.framePasses = [A]` back, A's targets back to the canvas size, its
  compose back to full screen, and destroys B (re-asserting the camera's scene-depth flags, which B's
  `reset()` clears and A still needs).

**Gaussian splats under a CameraFrame.** The splats are drawn by the scene pass, per eye like any
mesh. The footprint fix is unchanged (device-level, `gl.shaderSource` / `createShaderModule`), but
**2.23 fixed the footprint upstream**: `gsplatCorner` (GLSL and WGSL) now takes
`focal = viewport_size.xy * (projMat00, projMat11)`, and the WebGPU compute projector a separate
`focalY` (`compute-gsplat-projector.js`). The patch still sees its `J2` marker but none of the 2.22.3
anchors, so it patches nothing (`footprint` `0/1` on WebGL2, `0/2` on WebGPU; since v0.7.4 these count
as `footprint.native`), and the splats come
out round in each eye on the engine's own maths. The roundness is asserted on the pixels (cases
`pc-cf-gsplat*`, `ssv*`); on 2.22.3 pages the patch is still what makes it (`pc-webgpu-gsplat*`, `c`).

**The real viewer in the harness.** `@playcanvas/supersplat-viewer@1.37.0`'s standalone build (its
`public/`, engine bundled) is served from `.deps/supersplat-viewer/`, pointed at a generated 3 × 3
splat grid (`.deps/gen/grid.ply`, written by `run.mjs`) with every post effect on in its settings
(`pages/ssv-settings.json`): it builds its CameraFrame exactly as superspl.at does, on WebGPU (its
default) and WebGL2 (`?webgl`). With `highPrecisionRendering` off it asks for an RGBA8 scene target
(`renderFormats = []`), on which the engine compiles bloom out: sharpening, grading, vignette and
fringing run, per eye.

**Limits.** SSAO keeps the engine's screen-space maths over a squeezed eye (its sample disc uses the
target's pixel aspect, half the eye's frustum aspect). `renderTargetScale` < 1 scales both eye
targets (the views' viewports follow the actual target size). A CameraFrame on a camera with a
`renderTarget`, or a non-full `rect`, is not a case the adapter takes (one camera to the canvas). TAA
under motion (the per-eye reprojection) was checked by reading `taaResolve` and by the jitter moving
per frame in `state()`, not on pixels; image quality under motion is the panel's call. Test switches
(harness only): `pcCameraFrame: false` (unsplit, approach a), `pcTaaJitter: false`, `pcCanvasTrap: false`,
`pcTaaEyeHistory: false` (2.24: eye 0 reads eye 1's TAA history), `pcSbsDepth: false` (the after pass reads the eye-sized scene depth, as before v0.7.6).

## PlayCanvas legacy post effects (v0.7.9)

`camera.postEffects` is the engine's older post-processing path: a `PostEffectQueue` of `pc.PostEffect`
objects (`scripts/posteffects/posteffect-*.js`: bloom, vignette, FXAA, sepia, and a page's own).
PlayCanvas **Editor** apps use it a lot. arrival.space is the page this was done for (#319): every space
is an Editor app on engine 2.22.6 with gaussian splats, a few hundred meshes and one camera carrying a
`BloomEffect` of its own (bloom plus brightness / contrast / saturation / sharpening, GLSL and WGSL).
Read at playcanvas 2.22.6 (`framework/components/camera/post-effect-queue.js`); the queue is the same
from 2.20 to 2.24.

**What the queue does.** Enabled, it sets `camera.renderTarget` to its first effect's input target (a
canvas-sized target with depth, multisampled as the device is, named `<camera>-posteffect-0`), keeps the
page's own target as `destinationRenderTarget` (null = the canvas), and sets
`camera.onPostprocessing`. The forward renderer runs that as a frame pass after the last layer before
`camera.disablePostEffectsLayer` (UI by default): `effects[j].effect.render(input j, input j+1, null)`,
and for the last one `render(input, destination, camera.rect)`. The layers from that one on draw
straight to the canvas.

**Why it stayed 2D.** `pickCamera` dropped every camera with a `renderTarget` (`no enabled camera renders
to the canvas`), and refused a camera with effects (`post effects on the camera — needs per-eye targets
(next)`). Checked first on a live space: with the bloom removed from the queue (so the camera draws to
the canvas again) v0.7.8 converted at once, convergence `fixed: open scene`, both eyes drawn. The
queue was the only blocker.

**What is done.** A camera whose `renderTarget` is its own enabled queue's input target, with no
destination target, counts as a canvas camera. Under `xrViews` the scene passes then draw **both eyes
side by side into the queue's input target**: it follows the store (the queue resizes on the device's
`resizecanvas`; the adapter asks for a resize itself on a page that sizes the canvas by hand), so the
scene colour / depth grabs and `screen_size` stay in one layout, exactly as on the plain path. What
has to be per eye is the chain: one chain over the pair blurs across the seam and centres a vignette
on the pair (control case `pc-pe-unsplit-ctl`: each eye's seam side 127, its outer edge 41). So while
converted `camera.onPostprocessing` is the adapter's:

1. the eye's half of the queue's input target is copied into an eye-sized target (WebGL2:
   `blitFramebuffer` from the target's resolve framebuffer; WebGPU: `copyTextureToTexture` on the
   frame's command encoder, from the target's resolve texture);
2. the page's effects run in order over eye-sized targets of the adapter's (one per effect, in the
   format the queue chose for that effect's input, shared by the two eyes);
3. the last effect draws into the eye's half of the canvas, through the `rect` argument the engine
   itself passes for a camera rect (`PostEffect.drawQuad` turns it into the viewport).

The effects are the page's own objects: their settings are read live, and an effect's internal targets
(a bloom's half-size pair) are sized from the input it is given, the eye's, so they are built once.
The page adding or removing an effect, or switching the queue off and on, is followed on the next
`prerender` (`queue.enable()` sets its own hook again; the adapter re-wraps it). Stand-down puts the
page's hook back and destroys the eye targets; the queue shrinks its targets with the store.
`state().renderers[0].postEffects` = `{ effects, source, samples, eye, frames, mono, hooked }`:
`frames` counts frames through the per-eye chain, `mono` frames that went through the page's own chain
over the pair (0 in every run).

**Stays 2D, with the reason on the HUD:**
- an effect with `needsDepthBuffer` (the engine's `posteffect-ssao`, `-bokeh`, `-outline`...): it samples
  `uSceneDepthMap` with the quad's UV, and the depth map is the pair's (`a post effect that reads the
  scene depth on the camera — not split per eye`);
- a camera with a viewport `rect` (`post effects on a camera with a viewport rect — not split`);
- post effects together with `framePasses` on one camera; a queue that renders into a page target is
  not a canvas camera, as before.
- A chain that throws while it runs per eye: that frame goes through the page's own chain (a whole
  picture, over the pair), the canvas goes back to 2D on the next frame and stays there
  (`the camera's post effects could not be run per eye`).

**Limits.**
- An effect that ignores its `rect` argument on its last draw would cover the whole store with one eye.
  None of the engine's `posteffect-*` scripts does (a camera rect needs it too); it is not detected.
- A kernel measured in pixels (blur taps, FXAA, sharpening) works on the eye target. Where the eye is
  narrower than the page's mono store (the 3072 cap, a half-width eye) a glow is wider, relative to
  the picture, than in 2D. The same holds for a CameraFrame's bloom.
- An effect that keeps a history between frames would share it between the eyes (none of the engine's does).
- `effect.hdr` (a float input target) takes the same path; no case exercises it.
- WebGPU: the engine wraps the camera's passes in `FramePassMultiView`, which with no XR sub-images
  runs them once, the post-processing pass included. Its debug build logs `per-camera postprocessing
  [is] not yet supported with WebGPU stereo XR` once: that is about its own multiview loop, which this
  path never enters.
- Cost: one eye-sized copy and one run of the chain per eye; the scene is drawn as on the plain path.
- Test switches (harness only): `pcPostEffects: false` (v0.7.8's behaviour: 2D), `'unsplit'` (convert
  with ONE chain over the pair).

## PlayCanvas engine versions (v0.7.4, v0.7.5)

Sites ship the engine they were built with (superspl.at 2.23.0, others 2.22.x and older 2.x), and
playcanvas.com/examples runs **2.24.0**. Every PlayCanvas path is chosen by **which members exist**,
never by a version number, and the harness runs the same cases on several engines at once
(`cases/pc-engines.mjs`: a page served under `/pc-<X.Y>/` gets every PlayCanvas import pointed at
`.deps/playcanvas-<X.Y>`; `deps.mjs` stages 2.24.0, 2.20.6 and 2.17.2; `PC_ENGINE=<X.Y> node run.mjs`
runs EVERY PlayCanvas page on one engine).

| engine | what differs | what the adapter does |
|---|---|---|
| 2.24 | `FrameGraph.addPass` returns at once on a **disabled** pass, subtree included (2.22 / 2.23's `addRenderPass` still added its `beforePasses`). The split's two proxies were disabled, so nothing of the CameraFrame rendered and the canvas froze on the last mono frame: every `camera-frame/*` example (and every example with a CameraFrame) on v0.7.3 | the proxies stay enabled with `executeEnabled = false` (never execute, on every version) |
| 2.24 | `CameraFrame` is effect-based: `CameraFrame.effects` (`CameraFrameEffect`s) **own** their passes and uniforms, one set per effect (`TaaEffect._pass`, `BloomEffect._pass`, …). A second `FramePassCameraFrame` (eye 1's chain B) re-creates every effect's passes and takes them over from A | when `CameraFrame.effects` lists effects with `createPasses`, **one chain, run per eye**: proxy 1 holds `[marker, …A's passes, end marker]` (refreshed after A's `frameUpdate`); the markers switch, at render time, the camera-use flags (first use eye 0, last use eye 1), the compose clears (eye 1 clears nothing) and the compose viewport. Otherwise the pair of chains, as before |
| 2.24 | TAA under one chain: the resolve keeps ONE history pair, which eye 1 writes last | eye 0 gets its own history: after eye 0's resolve its output is copied aside (`device.copyRenderTarget`), and swapped in as the history eye 0 reads next frame (case `pc-cf-taa@2.24`; control `pc-cf-taa-ctl@2.24`). Auto-exposure state stays shared (one exposure for both eyes, as it should) |
| 2.24 | `RenderPass.options` is **copied** on assignment, so `sceneOptions.resizeSource` no longer reaches the scene pass: eye targets came out canvas-sized | the scene / prepass / transparent pass's own `options.resizeSource` is set too |
| 2.24 | `CameraFrame.disable()` filters its own pass out of `framePasses` and destroys it, never calling a proxy's `destroy` (the toggle page hung) | a per-instance wrapper on A's `destroy` is the signal: the split comes off, the proxies are filtered out |
| 2.24 | no `taaPass` / `bloomPass` / `ssaoPass` members | TAA found as the pass with a history pair; bloom / SSAO / DOF from the active effects (diagnostics) |
| 2.24 | volumetric fog (`CameraFrame.volumetricFog`, `RenderPassVolumetricFog` / `…Local`) marches from `camera._node` and `camera.projectionMatrix` ([0] / [5] only: a symmetric ray), which the eye passes never move: both eyes got the centre camera's fog, flat (device run of v0.7.4) | v0.7.5: while eye i of a split CameraFrame renders, those passes (found by shape: `invViewId` / `projScaleId` / `cameraPosId` / `cameraFwdId`) see the eye's camera: its world transform, projection and view matrix, with the eye's off-axis frustum shift folded into the inverse view as a shear of its z column, so the shader's `invView · (ndc · projScale, -1, 0)` is the eye's true ray. `fogPerEye` in `state().cameraFrame` counts the runs |
| 2.21+ | MiniStats joins the UI layer as a mesh instance (`MiniStatsMesh`) and draws only on the FIRST render of that layer in a frame (`Render2d.onPreRenderLayer`'s `rendered` flag): split per eye it showed in the left eye only (device run of v0.7.4) | v0.7.5: on eye 1's render of that layer the adapter shows it again (`shaderPassMask`, the flag the engine itself uses), from the scene's `prerender:layer` (cases `pc-cf-stats`, `pc-cf-stats@2.24`, `-webgpu`). ≤ 2.20 draws it as an immediate mesh, in both eyes already |
| 2.22+ | a CameraFrame that renders the **scene depth** (`sceneTextureDepth`: SSAO combine, TAA, DOF, fog on ≤ 2.23; any effect asking for `FRAMERESOURCE_DEPTH` on 2.24) publishes it as `uSceneDepthMap`, eye-sized under the split. A material in a layer after the post chain reads it at its own pixel, `uv = gl_FragCoord.xy * screen_size.zw` (the engine's `getLinearScreenDepth()`, a page's own `ShaderMaterial`), with `screen_size` the back buffer's (`renderer.setSceneConstants`, once a frame). In the eye's half of the side-by-side store eye 0 read the left half of its depth stretched, eye 1 the right half of its own: playcanvas.com/examples `demos/villa-sales` hides its roof outlines where the splats' depth is in front, and they showed in one eye only (device run of v0.7.5) | v0.7.6: just before each eye's after pass, its scene depth is copied into its half of a side-by-side depth texture (back-buffer layout, 2 × eye width; WebGL `copyTextureToTexture`, WebGPU a texture copy on the command encoder) and that is bound as `uSceneDepthMap`, only when the engine had published that eye's depth. `screen_size` stays the back buffer's (the eye passes' own `gl_FragCoord` runs over the eye target; setting it to the eye size there moved `camera-frame/dynamic-sky`'s water, which samples textures rendered once per frame, so it was left). `sbsDepth` in `state().cameraFrame` counts the copies (cases `pc-cf-depth`, `@2.24`, `-webgpu@2.24`; control `pc-cf-depth-ctl@2.24`). Headless on `demos/villa-sales` (fake eyes sharing one viewpoint, so right must equal left shifted 64 px): 8,612 px differing → 0 on WebGL2, 8,629 → 0 on WebGPU |
| 2.23+ | the splat footprint uses a per-axis focal (`J1.x` / `J1.y`) | counted as `footprint.native`, not patched (the 2.22 patch is still applied on 2.22) |
| ≤ 2.19 | no `Camera.xrViews` (an accessor on `Camera` from 2.20): XR views are drawn only from the engine's own `XrManager` session | left 2D, with the reason `this PlayCanvas engine has no Camera.xrViews` |
| 2.17 | the AppBase constructor sets neither `tick` nor `graphicsDevice` (both come from `init()`), so the constructor trap's app test failed | an app is also an object with `on` / `fire` / `systems` / `init` / `start` (sentinel and adapter) |
| ≤ 2.17 | `camera.renderPasses` instead of `framePasses` | read / written through whichever exists |

## Why a renderer shim, not the alternatives

- **Duplicating WebGL commands** (the 3D Vision approach) works for any engine, but it has to guess
  which draws depend on the view: shadow maps, post-processing passes and UI all look alike at the
  GL level. NVIDIA needed per-game profiles for exactly this.
- **Synthesising the second eye from the depth buffer** costs one render, but it leaves holes at
  edges, gives transparent objects and particles the depth of what is behind them, and has no
  meaningful depth under post-processing. The runtime also has no view synthesis by design: the app
  renders every view.
- **Doing either inside Chromium** keeps the same trade-offs and adds a patch to carry on a fork
  that is rebased every month.
- **An engine-level shim** renders real geometry for each eye from the runtime's own views, uses
  only the public inline-3D surface, and can ship the way the immersive shim did (as a component
  extension) once it earns it.

## Verified, and what is not

**v0.7.6 (after a device run of v0.7.5):** `demos/villa-sales` showed some roof outlines in one eye only. Not a shared depth: each eye's after pass did read its own eye's scene depth, but at the wrong place (engine table, scene depth row). Reproduced headless: with the fake's eyes on one viewpoint (right = left shifted 0.1 × eye width), 8,612 px of the pair differed (WebGL2; 8,629 on WebGPU), 1,539 neon px in the left eye only and 581 in the right only; after the fix 0 and 0, the halves identical at the shift. A layer after the post chain that sizes a line in pixels from `screen_size` (`clipPosition` maths: the engine's wide lines, pixel snap) still sees the back buffer's width over an eye's half there, as on the engine's own XR path; not changed.

**Device run of v0.7.4 (DisplayXR Browser on a desktop panel), and v0.7.5:** 23 examples checked by hand,
18 PASS, 2 partial, 3 fail; superspl.at (2.23, WebGPU, the CameraFrame path) PASS. Fixed in v0.7.5:
- `camera-frame/volumetric-fog` (and `-local-lights`, `-shafts`) flat: the fog now marches per eye (engine
  table). Headless before / after, best shift / residual at the expected shift: `volumetric-fog` 0 / 6.23 →
  32 / 1.44, `-local-lights` 0 / 5.33 → 32 / 0.26, `-shafts` 0 / 12.34 → 32 / 0.70 (the fog followed the
  centre camera before; it now moves with each eye's frustum exactly).
- `user-interface/*` with the site's stats toggle on converted to two identical halves: MiniStats no longer
  counts as 3D, and the "stays 2D" line is logged once (it repeated about twice a second).
- MiniStats in the left eye only on CameraFrame pages: shown in both.
- The harness's skew test passes a renderer that draws both eyes from ONE viewpoint (a skew moves every
  pixel the same whatever the view). `run-pc-examples.mjs` now adds a **viewpoint probe** (skew 0, the eyes
  ±5 % of the convergence distance apart; halves that stay identical are REVIEW), `--device webgpu|webgl2`,
  and records the rig the shim sent. The fake session's `skew` / `eyeX` / `eyeZ` are read live.

All 277 examples headless, v0.7.4 → v0.7.5 (`corpus/results/2026-11-11-pc-examples-v0.7.5.json`, with the
probe): **PASS 207 → 212, REVIEW 33 → 28, FLAT 36, ERROR 1**, no regressions. Up: the three
`volumetric-fog` examples, `gaussian-splatting-fx/depth-effects`, `loaders/bundle`. The probe flagged no
example (every live example's halves differ with the eyes apart). Two examples timed out loading in the
full run and were re-run alone (marked `recheck` in the file), with their v0.7.4 verdicts.

Open after the device run (not fixed here):
- `graphics/water`: the reflection and refraction are rendered to textures ONCE per frame by the example's
  own scripts (`WaterReflection` / `WaterRefraction`, cameras with a render target and no XR views) and
  sampled in screen space by both eyes, so they sit at screen depth: flat. The same holds for the planar
  floor reflection in `demos/car-showcase` (`PlanarRenderer`). A fix renders the reflection camera per eye
  and swaps the texture per eye; that touches the page's own scripts' materials, so it is not attempted.
- `demos/villa-sales` measured nearly flat on the panel (−1 to +2 px) (its outlines in one eye only: fixed in v0.7.6, above). **Not reproduced headless:** on WebGL2
  and on WebGPU (its unified gsplat on the hybrid compute path) the viewpoint probe gives strongly different
  halves (splats and meshes both move), and the rig sent is a camera rig converged on the CameraControls
  focus point (80.7 units, `metersToVirtual` 80.7). The panel's `__dxrAuto3D.state()` (convergence, rig,
  `eyeAt`, `stats`) on that page is the next datum.
- `demos/car-showcase`: the car body's reflections differ between the eyes. They are the box-projected
  environment and the area lights' highlights, which are view-dependent and correctly per eye (as they are
  in life); with a clear coat and low roughness they differ a lot, which crosstalk makes tiring. Not a bug.

**Headless, v0.7.11 (arrival.space too slow in 3D on the 8K panel, #319: one factor for both eye axes,
WebGPU submit before a mid-frame resize), Windows, ANGLE D3D11 + WebGPU (RTX 3080).** Measured with
`corpus/profile-2d-3d.mjs` (one page, 2D and 3D toggled in place, 2560 × 1305 CSS at DPR 3 = the panel's
maximised window, vsync and the frame-rate limit off, the guard off), `arrival.space/16538486_8412`.
- **Profile (v0.7.9).** The space draws ~15 M splats. The page is GPU-bound in both modes, and 3D was not
  slower than 2D headless: WebGL2 2D 14-27 fps, 3D 30-41 fps; WebGPU 2D 18-25, 3D 24-32. WebGPU's pass
  timings: the forward pass (splat raster) 30 ms of a 34 ms frame in 3D (46 of 50 ms in 2D), the
  splat sort + projection ~3 ms, once per frame for both eyes (2.22's stereo projector: no per-eye sort,
  no thrash), the per-eye bloom chain and its copies under 0.3 ms. On WebGL2 the CPU time is GL calls
  waiting on the GPU (`uniformMatrix4fv`, `viewport`), not the adapter. So the page's own cost does not
  explain the panel's 3D at 7-9 fps against 2D at 34 on WebGPU; what differs there is the browser's weave
  of the canvas, not measurable headless. Fewer store pixels is what this side can give it.
- **Before / after** (v0.7.9's committed `dist/` against v0.7.11's, alternated, two runs each, two 6 s
  3D phases per run; the 2D rows are the page's own and only show the streaming noise):

  | backend | v0.7.9: 3D store, fps, GPU ms | v0.7.11: 3D store, fps, GPU ms | 2D fps (both) |
  |---|---|---|---|
  | WebGL2 | 3072 × 3915: 30.5-41.5 fps, GPU 30-57 ms | 3072 × 1566: 49-63 fps, GPU 19-27 ms | 14-27 |
  | WebGPU | 3072 × 3915: 24-32 fps, GPU 32-43 ms | 3072 × 1566: 29-49 fps (3 of 4 phases 42-49), GPU 20-36 ms | 18-29 |

  `Destroyed texture … used in a submit`: 3 per WebGPU run before (one per conversion), 0 after.
- **Harness.** 216 run, 2 skipped (`c` / `d`: no `ports_25.sog`), all green; new cases `a-cap-square-three`,
  `a-cap-square-pc` (DPR 3: eye 1536 × 1728, not 1536 × 2160) and `a-cap-area`; `g-clamp-*` now expect
  the one-factor 256 × 288.
- **PlayCanvas examples** (`corpus/run-pc-examples.mjs`, 277, engine 2.24, 1280 × 720 at DPR 1, so under
  every cap: only the WebGPU submit is exercised): **PASS 211 → 210, REVIEW 29, FLAT 36, NONE 0 → 1, ERROR 1**
  (`corpus/results/2026-11-25-pc-examples-v0.7.10.json`). The two that changed are run-to-run noise:
  `loaders/glb` (PASS → REVIEW `shift 64 != 32`, the known flip) and `demos/car-showcase` (REVIEW
  `still converting` → NONE), each re-run twice with `--only`: PASS and REVIEW, as in v0.7.9.
- **Open world + scale once (second change in this PR, from David's panel pass on v0.7.11).** On the
  panel the depth kept changing on arrival.space: the source flipped between `estimator` (2.56, and
  10.3 on WebGPU after 63 s) and `fixed: open scene`, because any of the space's meshes in view vetoed
  the open scene; and in estimator mode m2v = depth × d / 0.5 put the eyes at the head offset × m2v,
  measured at y 6.8 against the page camera's 1.23 ("head on top of a tree"). Now a splat volume
  holding the camera makes the scene open whatever else is in view, open latches, and the rig's scale is
  set once per activation (see [Rigs](#rigs-camera-by-default-display-on-ctrlaltp) and Convergence).
  Headless check on arrival.space (fake head offset (0, 0.1, 0.6) m, the page's own WASD + drag-turns
  for 70-110 s, camera over x −4.6…10.5, z −8.3…8.1), WebGL2 and WebGPU: the source `fixed: open scene`
  in every sample, one `scale set: m2v 1 (open scene)` line, m2v 1 throughout, eye 0 at 0.61 from the
  render camera at every rest (head 0.61 m × m2v 1). The space feeds one unified gsplat (radius 93)
  that holds the camera, plus 21 enclosing meshes (grid plane, glass, boxes). The same walk on the
  pre-latch build did not flip either: this path never put a vetoing prop in view headless, so the
  flip itself is covered by the harness cases (`spark-room-props`, `-subject`, `-latch`), not this walk.
  Harness after this change: **219 run, 2 skipped, all green** (3 new cases + `spark-est-head`).
  PlayCanvas examples (`corpus/results/2026-11-25-pc-examples-v0.7.10-latch.json`): PASS 211, REVIEW 28,
  FLAT 36, NONE 1, ERROR 1; against the first v0.7.11 run the only change is `loaders/glb` (REVIEW ->
  PASS, its known flip).
- **Panel (8K Dell, DisplayXR Browser, dev extension), 2026-11-25.** arrival.space WebGL2 and `?webgpu=1`:
  3D at 35-51 fps (6-9 before), no guard trip, no `Destroyed texture`. With the open latch: the log keeps
  `fixed: open scene` with one `scale set: m2v 1 (open scene)` line through two 8-minute runs (the old build
  flipped to `estimator` at ~63 s); David walked it: no sky lift, no depth drift ("perfect now").

**v0.7.12 (open scenes beyond splats: walk / surround; eyes anchored on the page camera; see Convergence
and Rigs).**
- **Headless, 2026-11-26.** Harness: **239 run, 2 skipped (`c`, `d`: no ports_25.sog), all green**, with
  the 16 new `walk-*` / `anchor-*` cases. PlayCanvas examples
  (`corpus/results/2026-11-26-pc-examples-v0.7.12.json`): PASS 210, REVIEW 29, FLAT 36, NONE 1, ERROR 1,
  against v0.7.10-latch: `demos/car-showcase` NONE -> PASS and `gaussian-splatting-fx/depth-effects`
  PASS -> NONE (both PASS on a re-run: load timing), `loaders/glb` PASS -> REVIEW (its known flip; REVIEW
  on the v0.7.11 bundle too, same night). New open latches: `xr/ar-basic`, `xr/ar-camera-color`,
  `xr/xr-hands` by **surround** (a room of meshes round the camera); no example latched by walk headless
  (`camera/first-person` and `camera/fly` take no input there). Every verdict of an example that went
  open is unchanged.
- **`loaders/glb` flaps 2D <-> 3D every ~4 s on the panel**: by design, and the same on v0.7.11 (headless,
  same night: 7 conversions / 9 orthographic stand-downs in 30 s on the v0.7.11 bundle, 6 / 9 on v0.7.12).
  The example's camera switches projection every 2 s; see "Cameras that switch projection" above.
- **Panel, first pass (8K Dell, Browser 1.10.6):** arrival.space latched by its splat volume at 9 s, one
  `scale set: m2v 1`, stable 150 s; games_fps latched by `the camera stands inside a world (nothing
  bounded in view)` at 2 s; keyframes `target: camera.lookAt`, m2v 9.52, no open line. The eye anchor was
  inert there (the browser reports no nominal viewer): fixed by the fallback above.
- **Not yet on the panel.** To check: arrival.space unchanged (open, `m2v 1`, at rest the eyes on the page
  camera), a mesh FPS-style page (`open scene: walk: …` or `surrounded: …`), an object viewer (estimator;
  leaning in stops short of the model).

**v0.7.10 (#339: one stretched frame at go-live; the layer now follows the committed side-by-side store,
"Going live" under [Architecture](#architecture-a-sentinel-one-core-one-adapter-per-engine)), Windows:**
- **Panel.** Leia 15.6" 4K, DisplayXR Browser 1.10.6 with its built-in auto-3D off and the dev extension,
  bundle 2.9.41 (runtime 2.70.3, Leia SR plug-in 2.23.4), LeiaSR 1.39.0+3697. The stretched frame shows
  when a page goes 3D while it is still loading (a reload; the browser's own Ctrl+Shift+3 reloads too):
  the flip task's commit comes late and the layer gets there first. The PlayCanvas car configurator,
  reloaded: on nearly every reload on v0.7.9, none in 20 on v0.7.10 (the runtime logged 20 go-lives).
  three.js keyframes did not show it on this box on v0.7.9 (10 dev-hotkey switches, 10 reloads; 2 of 5
  Ctrl+Shift+3 switches in the 2026-11-24 dry run) nor on v0.7.10 (5 reloads). `Ctrl+Alt+3` on a page
  that has finished loading commits at once, so it rarely shows there.
- **Headless.** 6 new cases (`test/cases/golive.mjs`: `a-golive`, `b-golive`, `a-golive-decoy` and their
  `-ab` controls, which see the mono frame with `bindAfterCommit: false`), plus the go-live check on every
  `commits` case (`a-kill`, `b-kill`, `b-flip`, `bjs-cap`). The `-decoy` pair puts a small 2D canvas ahead
  of the 3D one: the commit model and the pixel reads follow the canvas that goes live (with the first
  canvas, `a-golive-decoy` compared the 96 × 48 logo with the store and failed). Full run: 219 run,
  2 skipped (`c` / `d`: no `ports_25.sog`), 216 pass. `bjs-global`, `bjs-ss-late` and `a-legacy` fail on
  this box on main as well. An earlier run had `pc-cf-webgpu` fail once on its TAA read (two reads in one
  frame); it passes 3 of 3 alone and passed in the full run.

**Headless, v0.7.9 (PlayCanvas legacy post effects per eye, #319), Windows, ANGLE D3D11 + WebGPU
(RTX 3080):** 14 new cases in `test/cases/pc-posteffects.mjs` (table above), page `pages/pc-postfx.html`.
- **Full pass.** 213 run, 2 skipped (`c` / `d`: no `ports_25.sog`), all green (199 before this change, all green).
- **arrival.space, live, headless** (the dev bundle + the fake session, 1280 x 720, three spaces). v0.7.8's
  committed bundle never converts: `the camera is orthographic` for the loading camera, then `no enabled
  camera renders to the canvas` (the HUD keeps showing the orthographic line). v0.7.9 converts as soon
  as the real camera appears (20 to 28 s after navigation), logs `legacy post effects run per eye:
  BloomEffect`, and keeps drawing: `postEffects.frames` follows `stats.twoView`, `mono` 0, no page error
  of ours. Frames between two reads 8 s apart on the first space, still loading: 81 with the chain per
  eye, 71 with the bloom removed (v0.7.8's behaviour, the step-1 check); a second WebGL2 space drew
  838 frames in its first 14 s. The canvas read back as a side-by-side pair, both halves with the 2D
  page's toning (with the bloom removed the pair is visibly darker; the camera had moved between the
  runs). WebGPU: `?webgpu` on the first space and a space that runs WebGPU by its own setting both
  convert (735 frames in 14 s), checked on compositor screenshots (a WebGPU canvas does not read back
  between frames): a pair, both halves drawn.
- **Corpus** (`corpus/run-corpus.mjs --only arrival-space`, the product bundle): `converted`, no new
  console error, sentinel 0.2 ms warm. PASS on one run and REVIEW on two (`fps 8 converted vs 23
  control`). The runner no longer ends a watch on `flat` (see `corpus/README.md`).
- **Frame rate on that space (WebGL2, headless, 1280 x 720).** 2D ran at 23 to 36 fps; converted it
  settled at ~13.6 fps (82 frames per 6 s over 80 s), and ~9 to 10 fps while the space was still loading.
  The cost is the stereo draw itself, not the chain: with the bloom removed the converted page drew at
  the same rate (71 frames in 8 s against 81). The same space on WebGPU ran ~53 fps converted, and a
  lighter WebGL2 space 60. With the product's `guardFps` 40 the frame-rate guard did what it is for:
  `back to 2D: frame-rate guard: 9.4 fps in 3D over 2.0 s (2D ran at 35.8) — retrying once in 6.0 s`,
  then its one retry, which stayed live. **On the panel a heavy WebGL2 space may be sent back to 2D by
  the guard**; that is the guard working, and the number to bring back.
- **PlayCanvas examples** (`corpus/run-pc-examples.mjs`, 277 examples, engine 2.24, v0.7.8's committed
  dev bundle against these sources, both runs on this box the same night): **PASS 209 → 211, REVIEW 31 → 29, FLAT 36, ERROR 1** (`corpus/results/2026-11-20-pc-examples-v0.7.9.json`; v0.7.8's run of the same night is not committed). No example uses legacy post effects, so this is a regression check only. The two that changed, `loaders/bundle` and `loaders/glb`, flip between REVIEW (`shift 64 != 32`) and PASS from run to run on either bundle (re-run three times: the capture lands while the model is still loading); every other verdict is identical.
- **Not verified: the panel.** Nothing here was woven. For the tester, on
  `https://arrival.space/16538486_8412` (WebGL2) and on a space that runs WebGPU (add `?webgpu`):
  1. it converts once the space has loaded (the chip goes 3D; the console shows `legacy post effects
     run per eye: BloomEffect`, then `live on canvas…`); `__dxrAuto3D.state().renderers[0].postEffects`
     has `frames` growing and `mono` 0;
  2. the splats and meshes are in real stereo, and the picture's brightness / glow matches the 2D
     page in BOTH eyes (close each eye in turn), with no bright or dark band down the middle of the
     window (a chain run over the pair shows there);
  3. the page's own UI (the profile badge, the buttons, the `Click to Start` overlay) stays 2D and sharp;
  4. `Ctrl+Alt+3` off and on: back to the page's own picture, then 3D again; walk around (WASD, drag);
  5. frame rate before and after (every converted draw runs twice, plus the chain twice at half width);
  6. glow width: bright edges should not look wider than in 2D (limit 2 above).

**Headless, v0.7.8 (from David's review of #257: the own-view decision re-checked; a probe dropped with its
target), Windows, ANGLE D3D11 + WebGPU:** 4 new cases in `test/cases/babylon.mjs`.
- **Full pass.** 197 run, 2 skipped (`c` / `d`: no `ports_25.sog`), all green.
- **Re-check** (`bjs-rt-own-cam`, `bjs-rt-own-cam-ab`). The light target of `bjs-rt-own` switches to the
  camera's view at frame 170, after it was recognised. It is released once, logged, and drawn three times a
  frame over the last 40 frames. Without the re-check (A/B): never released, once a frame.
- **Dispose** (`bjs-rt-own-dispose`, `bjs-rt-own-dispose-ab`). The page disposes the light target at frame
  170: one probe left, the refraction target's. Without the drop (A/B): two.
- The third note (a page's `Error.prepareStackTrace` sees the raised limit during the WebGPU check) is left
  as is: the effect is negligible.

**Headless, v0.7.4 (PlayCanvas 2.24 and engine versions side by side), macOS, ANGLE Metal + WebGPU (Apple
M1 Pro):** the official PlayCanvas examples (playcanvas.com/examples, engine 2.24.0), every one of the
277 listed (`corpus/run-pc-examples.mjs`, results `corpus/results/2026-11-10-pc-examples-{v0.7.3,v0.7.4}.json`):
each example's iframe page loaded top-level with the fake session and the dev bundle, scored on a
screenshot of the canvas (the right eye must be the left shifted by the fake's 0.1 × eye width; DOM over
the canvas hidden for the shot).
- **v0.7.3 → v0.7.4: PASS 161 → 207, REVIEW 105 → 33, FLAT 10 → 36, ERROR 1 → 1.** v0.7.3 froze every
  example with a CameraFrame on its last mono frame (all 14 `camera-frame/*`, and the CameraFrame users in
  graphics, demos, lights-and-shadows, gaussian-splatting-fx, animation); the WebGPU compute examples with a
  CameraFrame then lost eye 0 to the MSAA store (fixed with them); the 20 `user-interface/*` and 5 `xr/ar-*`
  pages (screen UI only) now stay 2D with the reason instead of two identical halves.
- **Left 2D by design:** several cameras to the canvas (`compute/scene-maps`, `gizmos/camera`,
  `graphics/multi-view`, `gaussian-splatting/multi-view`), orthographic (`integrations/spine*`,
  `misc/*sprite*`), frame passes that are not a CameraFrame (`render-targets/render-pass-camera`).
- **Converted, flagged by the score, by nature:** screen-space content sits at screen depth in both eyes
  (UI text over the post chain, a halftone compose shader, picture-in-picture thumbnails, a 3D view shown
  through a render-target quad: `edge-detect`, `multi-render-targets`, `texture-renderer`).
- **Open (not fixed here):** a few gsplat effects differ between the eyes (`gaussian-splatting-fx/relighting`
  shows sort artifacts in eye 0; `shader-rings`, `depth-effects`, `clipping`, `particle-blast`), refraction
  through the scene-colour grab (`materials/dispersion`), custom MSAA render-target passes
  (`render-targets/msaa-depth-fog`, `custom-msaa-resolve`), volumetric fog (low contrast, the score cannot
  tell). The harness: whole suite on the default pins, and every PlayCanvas page on 2.24, 2.23 and 2.20
  (`PC_ENGINE`), plus `cases/pc-engines.mjs` (2.24 / 2.20 / 2.17) in the default run.

**Headless, v0.7.3 (no `WebGPURenderer` revision ceiling), Windows, ANGLE D3D11 + WebGPU:** the full
harness on **three r187** (`THREE_VERSION=0.187.0`) and on the r180 pin: 166 cases each, 2 skipped (`c` / `d`: no `ports_25.sog`), all green. On r187 before the change,
`three-webgpu` and `p-three-webgpu` never got a layer (flat, `verified on r178–r186 only`). After it:
every `three-webgpu*` case green; `p-webgpu` / `p-webgpu-api` rewritten for the new gate (r177; r190 with
no Renderer API); new `three-webgpu-newer` (`gpuVerified: 177` forced: converts, one note). The page's
pre-`init()` render now logs the r182+ throw, so its check holds on both sides of r182.

**Headless, v0.7.2 (from David's review of #253: render targets with a view of their own drawn once; the
WebGPU check survives a small `Error.stackTraceLimit`), Windows, ANGLE D3D11 + WebGPU:** 3 new cases in
`test/cases/babylon.mjs`.
- **Full pass.** 165 run, 2 skipped (`c` / `d`: no `ports_25.sog`), all green.
- **A view of its own** (`bjs-rt-own`, `bjs-rt-own-ab`). A target drawn from a fixed light view is
  recognised, logged once, and drawn once a frame (the last 40 frames); the refraction target next to
  it stays per eye, residual 0.04. With the probe off (A/B): three times a frame. Green on babylonjs
  9.32.0, 8.56.2 and 7.54.3.
- **`Error.stackTraceLimit = 0`** (`bjs-scope-bjs-gpu-stl`). A `WebGPUEngine` page that set it before
  the engine: the `_context` trap is armed, the page goes live, and its limit is still 0 afterwards.
  With v0.7.1's `sentinel.js`: never armed, 2D. Green on 9.32.0, 8.56.2 and 7.54.3.
- **On the panel, 2026-11-09.**
  - DisplayXR Browser v1.10.1 (v0.7.1 built in) converts each of these: the default playground,
    `#VW8IG3#156` (GI, 49-60 fps), `#8R5SSE#587` (IBL shadows) on WebGL and on `?webgpu`, Nike By
    You, and a three.js page and a PlayCanvas page.
  - The v0.7.2 dev build on `#VW8IG3#156` logs `render target RSMmrt_spotLight draws from a view of its
    own …` and converts at about the same frame rate: the RSM there is 1/8 of the render size each way,
    so its two extra draws were cheap.

**Headless, v0.7.1 (the Babylon trap only for Babylon's getContext, from David's review of #252; eye targets
retried; the page's render targets per eye), Windows, ANGLE D3D11 + WebGPU:** 8 new cases in
`test/cases/babylon.mjs`.
- **Full pass.** 159 run, 2 skipped (`c` / `d`: no `ports_25.sog`), all green. `bjs-ss-late`,
  `bjs-refr` and `bjs-refr-mono` were added after it; all 34 Babylon cases plus `pivot-bjs-*` are green
  with them.
- **The trap's scope** (`bjs-scope-*`; a probe injected before the shim counts every `_gl` / `_context`
  accessor defined on `Object.prototype`). three.js, PlayCanvas and a raw WebGPU page: never armed.
  Babylon WebGL and `WebGPUEngine`: armed, and live. Green on babylonjs 9.32.0, 8.56.2 and 7.54.3.
  With v0.7.0's `sentinel.js` under the same cases: three.js `_gl` 1, PlayCanvas `_gl` 1, the raw
  WebGPU page `_context` 1.
- **Render targets the page draws from its camera, per eye** (`bjs-refr`, `bjs-refr-mono`): see above.
  Found on the panel too: Nike By You's translucent parts sample `shared_refraction_texture`.
- **Eye targets on a page live before any material compiled** (`bjs-ss-late`): on after a retry, the
  same ramp in both halves. With v0.7.0's adapter: never on, 1 → 127 / 128 → 254. Found on the panel:
  Nike By You on one load logged `eye targets: no Effect class reachable` and looked subtly different
  per eye again.
- **Corpus** (`corpus/results/2026-11-06-only.*`, 12 sites, the trap-scope build): no harm, 10 PASS, 2
  REVIEW. `bjsTrapArms` is 0 on every site without Babylon, and 1 on `babylon-playground`, which
  converts. Sites that made a context in the main frame: Google Maps (3 WebGL), Google Earth (4),
  deck.gl (2), ArcGIS SceneView (1), the WebGPU samples (1 WebGPU), babylonjs.com (1 WebGPU). MapLibre,
  Cesium Sandcastle and mapbox.com made none there headless. With v0.7.0's bundle: Google Earth
  `_gl` 3, babylonjs.com `_context` 1.
  - **The two REVIEWs are not this change.** ArcGIS: our MutationObserver, 5-8 ms in ~78 callbacks
    (longest 0.6 ms). Google Earth: a Zone.js window key.
  - **Google Earth's cost is not judged** (`noWarmCache`). Each reload lands in a new renderer
    process, so its warm samples are cold ones: 1.66 ms on v0.7.0 and v0.7.1 alike. A local page with
    the same COOP / COEP headers is warm at 0.01 ms.
  - **Corrected.** `babylon-home` goes back to `plain`: babylonjs.com runs no Babylon engine in the
    main frame. `webgpu-samples` points at the sample page; the gallery runs it in an iframe.
- **On the panel** (2026-11-06, Byungju):
  - The trap-scope build: Nike By You (ESM: `_gl` trap), the default playground, `?webgpu` and threejs.org
    `unreal_bloom` all convert.
  - The final build: Nike By You logs `eye targets: made on try 2` and
    `… drawn again for each eye: shared_refraction_texture`. Its translucent parts read right; no guard trip.

**Headless, v0.7.0 (Babylon.js), Windows, ANGLE D3D11 + WebGPU:** 28 new cases in `test/cases/babylon.mjs`
plus `pivot-bjs-orbit` / `pivot-bjs-yaw`, all green on babylonjs **9.32.0, 8.56.2 and 7.54.3** (the UMD
build swapped under the same pages):
- **Basics.** `bjs`, `bjs-rh`, `bjs-est-rev`, `bjs-global`, `bjs-gpu`: the pair at the fake's shift
  (residual 0.00), the page's FOV on the rig, the convergence on the target / the scene.
- **Display rig and pivot.** `bjs-display`, `pivot-bjs-*`.
- **Turn-off.** `bjs-kill`, `bjs-gpu-kill`: mono first, the out-cover, on again on a page that stopped
  drawing.
- **Sizing.** `bjs-dpr2`, `bjs-cap`, `bjs-gui`: `scene.pick` still hits at device pixels and under the cap.
- **The rest.** The partial viewport (`bjs-vp`), the per-eye G-buffer (`bjs-gbuf` + A/B), eye targets
  on WebGL and WebGPU (`bjs-ss`, `bjs-gpu-ss` + A/Bs), post-processes (`bjs-fx`), the 2D reasons
  (`bjs-flat-*`), product mode (`bjs-product`, `bjs-block`, `bjs-trap-clean`).
- **Per-version notes.** The engine option `useReverseDepthBuffer` is 9.x's, so the page sets the
  property, which 7.x / 8.x have too. On 7.54.3, `bjs-rh`'s two reads can differ by 1 LSB at one
  pixel (`unstableBytes`), while 90 reads through one readback canvas never change.

Full pass with the three.js and PlayCanvas cases: see the PR.

**On the panel** (Windows box, DisplayXR Browser via `launch.cmd`, 2026-11-06, Byungju):
- **The default playground** (`playground.babylonjs.com`, Babylon 9.33.3, UMD, the constructor trap)
  converts. At its own CSS-pixel store (`SBS 636x495`, eye 318 px) it was jagged and read flat;
  now 1910 × 1485 at the element's device pixels.
- **`#VW8IG3#156`** (GIRSM global illumination on the geometry buffer) converts and reads right.
- **`#8R5SSE#587`** (IBL shadows) first showed different ground shadows per eye; after the history
  copy and the eye targets, "much better".
- **Nike By You**, the shoe customizer (`nike.com/u/custom-ja-3-by-you-10002432/5274852793#Builder`
  and `custom-sabrina-4-by-you…`, Babylon 9.6.2, ESM, the constructor trap):
  - converts at SBS 3072 × 1384 under the cap, with its camera viewport `(0, 0.39, 1, 0.61)` under the
    builder UI;
  - works normally, rotating and customizing included, with the eye targets. Before them the eyes looked
    subtly different ("see-through").
- **WebGPU** (the playground's `?webgpu`: `WebGPUEngine`, found by the `_context` trap, the WGSL eye
  pass): the default scene, `?webgpu#8R5SSE#587` (IBL shadows) and `?webgpu#VW8IG3#156` (GIRSM) all
  read right.
- **Not seen yet.** A fullscreen GUI, gizmos.

**Not verified.** Babylon 7.x / 8.x on the panel (headless: green on 7.54.3 and 8.56.2; the panel saw
9.6.2 and 9.33.3). The corpus (`corpus/sites.json`, `babylon-playground` and `babylon-home` now in the
engine group) has not been re-run.

**Headless, v0.6.5 (one-axis framing is not jitter, #231), Windows, ANGLE D3D11 + WebGPU:** 128 cases, of
which 3 are new: `e-postfx-bob`, `e-postfx-spring` and `e-postfx-parallax`.
- **Full pass.** 126 run, 2 skipped (`c` / `d`: no `ports_25.sog`), 125 green. `a-legacy` fails as before,
  with the same numbers, on this Windows box only.
- **On v0.6.4.** All three new cases stay 2D with the jitter reason: the bug.
- **TAA still caught.** The TAA cases (`e-postfx-jitter`, `-taa`, `-taa-late`, `-taa-short`, `-taa-half`)
  pass unchanged. With the rule fed synthetic offsets, a Halton TAA is caught at frame 4–5 (each start
  phase), a 4-sample rotated grid at 6, random jitter at 5.

**Headless, v0.6.4 (a TAA jitter left set, #226), Windows, ANGLE D3D11 + WebGPU:** 125 cases, of which 5
are new: `e-postfx-taa`, `e-postfx-taa-late`, `e-postfx-taa-short`, `e-postfx-taa-half` and `e-postfx-pan`.
- **Full pass.** 123 run, 2 skipped (`c` / `d`: no `ports_25.sog`), 122 green.
- **The second look.** The first cut of the rule missed two TAAs: `e-postfx-taa-short` stays live on it,
  and `e-postfx-taa-half` converts. Both pass with the rule above. Re-run after it:
  - the real pages below, driven like a visitor, at DPR 1, at DPR 2, and at the panel's DPR 3 and
    725×585 (SBS 3072×2700, as on the panel): live in every sample, no jitter stand-down;
  - threejs.org `webgl_postprocessing_taa` and `_ssaa` stay 2D with the jitter reason, and
    `webgl_postprocessing_unreal_bloom` converts.
- **The one red is not from this change.** `a-legacy` fails as before, with the same numbers, and only
  on this Windows box: the #222 review ran 120/120 on macOS, `a-legacy` included.
- **On v0.6.3.** `e-postfx-taa` converts and `e-postfx-taa-late` stays live: the bug.
  `e-postfx-pan` passes there too, and still passes: a slow pan is not taken for jitter.
- **The real pages, headless with the fake session.** `visual-learning.app/sandworm`, `/strandbeest`
  and `/robotic-bee`:
  - 30 s of their tours each: all three stay live, with no jitter stand-down;
  - about 70 s each, driven like a visitor (view keys 1–6, a drag, the wheel, X-ray on and off, pause):
    live in every once-a-second sample after going live.
- **On the panel** (Windows box, DisplayXR Browser via `launch.cmd`, 2026-11-03), with the first cut and
  again with the final rule: all three convert and read right, and `flatReason` stays `null`. This is
  strandbeest's and robotic-bee's first panel check. With the final rule, threejs.org
  `webgl_postprocessing_taa` and `three-postfx.html` (served locally) with `?view=taa`,
  `?view=taa&rtScale=0.5` and `?view=taa-short` stay 2D, and `?view=pan` converts.

**Headless, v0.6.3 (three.js view windows + mirroring chains, #221), Windows, ANGLE D3D11 + WebGPU:**
120 cases, 11 of them new:
- view windows: `e-postfx-view0`, `e-postfx-shift`, `e-postfx-crop`, `e-direct-shift`, `e-postfx-jitter`
  and `e-postfx-miss`;
- mirroring chains and real parallax: `e-postfx-eyes`, `e-postfx-mirror`, `e-postfx-mirror-overlay`,
  `e-postfx-mirror-ctl` and `e-postfx-mirror-eyes`.

Results:
- **Full pass.** 118 run, 2 skipped (`c` / `d`: no `ports_25.sog`), 117 green.
- **The one red is not from this change.** `a-legacy` fails its rig-parity check (convergence 8.0747
  vs 8.0413; the frame is still byte-identical). It failed identically on `main` before this change,
  so it broke after the v0.6.2 run.
- **Controls.**
  - Without `applyView`, the marker checks of `-shift`, `-crop` and `e-direct-shift` fail, and
    `-crop`'s pair shift is 64 px, not 128. The generic 64 px check still passes on `-shift`, which
    is why the marker check exists.
  - With the v0.6.2 adapter, `e-postfx-view0` never converts and logs the sandworm page's exact 2D
    line, and `e-direct-shift` never draws a stereo frame.
- **The real page.** `visual-learning.app/sandworm` (three r186), headless with the fake session:
  - it converts: `SBS 1600x900`, 1200 stereo frames, no flat frame after the eyes, convergence from
    its `camera.lookAt`;
  - its own crop zoom (`__STAGE.setCrop(2, …)`) stays live in stereo;
  - its mirroring chain is found on the first chain frame (r 0.88 mirrored vs 0.01 as drawn);
  - with the fake's eyes 2 units apart, the pair shifts +32 px. That is the skew's +80 less the
    parallax, the same sign as any unmirrored page. With `chainMirror: false` it shifts −34 px:
    pseudoscopic, the panel's report reproduced.
- **The same site's `strandbeest` and `robotic-bee`.** Both frame with a per-shot
  `setViewOffset(w, h, -sx, -sy, w, h)` and do not mirror. With v0.6.2 they stayed 2D with
  sandworm's exact line. Now:
  - both convert, and the probe takes them as not mirrored (r 0.56 vs −0.06, 0.93 vs 0.00);
  - with real parallax the pair is the right way round. strandbeest with eyes 0.06 apart reads
    +55 px (`'force'`: −55); robotic-bee with eyes 0.2 apart reads +41 px.

**On the panel (Windows box, DisplayXR Browser via `launch.cmd`), sandworm, 2026-11-02:**
1. **Before the mirror fix.** It converted, but the pair read as pseudoscopic. `three-keyframes` and
   `webgl_postprocessing_unreal_bloom` read right on the same panel, and removing `#app`'s CSS
   scale changed nothing.
2. **First probe.** It never reached a correlation (`mirrorCorr` null) and fell back to not
   mirrored.
3. **Second probe (re-draws, last seed).** It found the frame's last seed blank (above).
   `chainMirror: 'force'` read right, which confirmed the eye conjugation.
4. **Final probe (main seed).** It decides on its own, and the tester confirmed that the pair reads
   right.

**Headless, v0.6.2 (PlayCanvas CameraFrame, P-W1c), Windows, ANGLE D3D11 + WebGPU (NVIDIA Ampere):** 109
cases (98 + 11 new: `pc-cf-kill`, `pc-cf-webgpu-kill`, `pc-cf`, `pc-cf-webgpu`, `pc-cf-unsplit-ctl`,
`pc-cf-toggle`, `pc-cf-gsplat`, `pc-cf-gsplat-webgpu`, `ssv`, `ssv-webgl`, `ssv-webgl-trap-ctl`), 107 run,
2 skipped (`c` / `d`: no `ports_25.sog`), no WebGPU case skipped, one full pass: 105 green, the two
`pc-cf-*-kill` cases failing only the out-cover's flipped-orientation test (the cover was a real picture,
luma std 15, but the page was up-down symmetric). A dark bar low in `pc-cf-mesh.html` fixed that and
those two plus `pc-cf` / `pc-cf-toggle` (same page) were re-run green; the rest was not re-run. Every
existing case, all WebGPU ones included, passes unchanged. The real supersplat-viewer 1.37.0 converts
on both backends with its CameraFrame split. Nothing on the panel: the real superspl.at page is the
next check.

**Headless, v0.6.1 (three.js WebGPURenderer, P-W1b), Windows, ANGLE D3D11 + WebGPU (NVIDIA Ampere):** 98
cases (87 + 11 new: `three-webgpu`, `-raw`, `-raw-ctl`, `-pr2`, `-fallback`, `-kill`, `-near`, `-near-ctl`,
`-postfx`, `p-three-webgpu`, `p-webgpu-api`; `p-webgpu` now runs the stub at an unverified revision),
96 run, 2 skipped (`c` / `d`: no `ports_25.sog`), no WebGPU case skipped, one full pass. Every new case
passes and each control shows what its fix prevents (`-raw-ctl`: eye 0 wiped; `-near-ctl`: the near box
clipped; with three's own size reads answered with the page's numbers, `-pr2` logs invalid command
buffers). One failure, outside the changed code: `s-cost`'s div.id benchmark at +6.2 % (bound ±5 %),
the known box noise. three was run at r180 only (the harness pin); r178–r186 were checked by reading
their sources. Nothing on the panel.

**Headless, v0.6.0 (WebGPU, P-W1a), Windows, ANGLE D3D11 + WebGPU (NVIDIA Ampere, no extra flag):** 87 cases
(78 registered on `main`, whose count above said 76, + 9 new: `pc-webgpu-mesh`, `-dyn`, `-kill`, `-near`, `-near-ctl`, `-gsplat`, `-gsplat-cpu`,
`-gsplat-ctl`, `s-webgpu-plain`), 85 run, 2 skipped (`c` / `d`: no `ports_25.sog` on the box), no WebGPU
case skipped. Every WebGPU case passes, and each control (`-near-ctl`, `-gsplat-ctl`) shows exactly
what its fix prevents. Two flakes, neither in the changed code: `a-kill` once committed only 2 frames
after `close()` (the release took 490 ms on a busy box; it passes on rerun), and `s-cost`'s div.id
benchmark reads the shim 6-11 % FASTER than the control, which `origin/main` reproduces on the same
box (-6.4 %). The full pass was interrupted once by the headless browser exiting during `g-retry`;
the remaining 55 cases were rerun. Nothing on the panel yet: the P-W0 probe comes first.

**v0.5.7 (corpus follow-ups, 2026-10-04): not yet run.** Adds `p-webgpu` (76 cases). Validation is
pending a quiet-box window.

**Headless, v0.5.6, Windows, ANGLE D3D11:** 75 cases (67 + `m-order`, `m-three`, `m-pc`,
`m-lifted-three`, `m-lifted-pc`, `m-lifted-offer`, `m-lift-live-three`, `m-lift-live-pc`; marker
assertions added to `g-trip` and `chip-layout`), 0 failures in one full run. Nothing here has run against
the browser's lift code: the cases set `dxr-lift` themselves.

**Headless, v0.5.4 (P0.3), Windows, ANGLE D3D11:** 65 cases (63 + `d-pc`, `s-late-canvas`); new assertions: no
detection after a stand-down (`d`, `d-pc`), Spark's `renderSize` = the eye (`spark`, `spark-eyes`),
one settle line (`spark-room-subject`), no sentinel timer when a canvas is added after load on a
page that never asks for WebGL (`s-late-canvas`: the canvas-id trap's 10 s expiry sweep owns a timer
only once a WebGL context exists; before that a trap expires lazily, on its own id read, the next
mutation or the next `getContext`).

**Headless, v0.5.2 (P0.2), Windows, ANGLE D3D11:** 60 cases (52 + `g-loading`, `g-loading-long`, `g-steady`, `spark-est`, `spark-room`,
`chip-no-display`, `chip-amber-debounce`, `a-dpr2`); `a` pins `eyeScale` 0.5 to stay
byte-identical with `a-legacy`.

**Headless, v0.5.1 (P0.1 follow-ups), Windows, ANGLE D3D11:** 48 cases (19 earlier + 10 sentinel +
8 guard + 11 chip); `a` / `a-legacy` still byte-identical; `node build.mjs --check` clean.
**+ post-processing (`e-postfx`) and Spark (3 cases, `spark*`)**: pass with the one-frame-per-pair
change; `spark-eyes` fails without the change. Not yet on the panel: a Spark
page (`https://sparkjs.dev/examples/hello-world/index.html`; World Labs Marble worlds in
`https://sparkjs.dev/examples/streaming-lod/index.html`, streamed `.rad` LoD).

**Not yet on the panel (v0.5.2), and open:**

- **The chip's woven safety is not judged**: whether it composites as crisp 2D over the woven
  tile, at every corner and with the menu open. This is the blocking gate before anything ships.
- **The chip in fullscreen takes no clicks** (headless: Chromium paints the fresh popover over the
  fullscreen canvas but hit-tests the fullscreen element). Check on the panel; if confirmed, the
  fullscreen chip is status-only (exit fullscreen to change it) unless the host draws it natively.
- **R1, still a gap for one order**: a script-created canvas inserted and handed to
  `new Application()` in the same task (`s-pc-dyn`) stays 2D: the observer's callback is a
  microtask, and PlayCanvas reads `canvas.id` before `getContext`. The launcher order (insert, then
  create the app in a later task) is now covered (`s-pc-dyn-defer`). Closing the rest still needs the
  upstream `AppBase` announce hook, which should become **blocking**, not optional.
- The guard's warm-up and retry-once (v0.5.2) are headless-verified with synthetic loading pages
  only (`g-loading`, `g-loading-long`); not yet re-run on the Spark pages on the panel.
- The device-pixel eye (v0.5.2) is headless-verified at an emulated DPR 2 (`a-dpr2`); whether Spark
  hello-world now reads sharp on the 2.5× panel, and what the larger store costs in frame rate, need
  the panel.

**On the display (2026-09-23, three.js only, pre-split v0.1.0):** loaded unpacked into the
DisplayXR Browser 154.0.8037.17 on an SR display, `webgl_animation_keyframes` converts and shows.
That was a first look. Depth comfort, flicker at the switch and frame rate have not been assessed
yet.

**On the display (2026-09-26, v0.2.0, Windows Leia panel):** both engines convert at 60 fps and
read well. The findings of that run are what v0.3.0 fixes: re-enabling a render-on-demand page, the
turn-off ordering, `deps.mjs` on Windows, the supersplat-viewer detection route; plus the display
rig and the target-first convergence.

**On the display (2026-09-27, v0.3.0 + the transition fixes, Windows Leia panel, with David):**
2D→3D and 3D→2D are clean on three.js `webgl_animation_keyframes` and PlayCanvas
`gaussian-splatting/simple`; every out-cover is a full picture (4.4-4.7 MB / 1.2 MB data URLs).
Not yet on the panel: the v0.4.0 per-rig depth (display rig at 1.0) and the joint control, and the
no-eyes timer change.

**Headless, v0.4.0, M1 Pro, ANGLE Metal:** every case in the table above passes (0 failures), and
each v0.4.0 case was checked to fail with its fix reverted. The
three.js path renders byte-identical frames before and after the split (case `a`, with the target
source off so the comparison is about the machinery).

**Not verified: needs the display and a human.** That the weave shows 3D for either engine, with
real runtime views. The cover timing against the real join. Whether `depth` 0.5 (camera rig; one panel pass says so) and the automatic
convergence are comfortable. Frame rate. PlayCanvas on real sites (UMD builds, the examples
browser's iframes, supersplat-viewer). The gsplat sort artefacts from sorting around the page
camera rather than the eyes.

Measured earlier on a weave-less instance, and handled: a canvas with a layer bound is withheld
from the page and never woven (a blank tile), and `getDisplayInfo()` resolves `null` with no
rendering modes, so the script goes back to 2D within ~1.5 s there. `drawImage()` from a bound
canvas also returns an empty image, which is why the cover is a still.
