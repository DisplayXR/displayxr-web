// inline3d-viewer.js — a framed, orbitable three.js object inside an inline-3D window.
//
// EXPERIMENTAL. Not covered by the SDK's 1.x semver promise — see docs/sdk-stability.md.
//
// inline3d.js hands a scene window the two eye XRViews each frame and stops there: what you
// render is your problem. That is the right boundary for the core, but every product that
// shows "one object in a tile, look around it, drag to spin" then rewrites the same five
// things — and gets at least one of them subtly wrong. This module is those five things:
//
//   1. The side-by-side render loop, with the pixelRatio/viewport rule that fails deceptively.
//   2. Auto-FRAMING: put the subject at z=0 (the zero-disparity plane, i.e. in focus) and size
//      it to the tile — including the depth clamp that a naive "fit" forgets.
//   3. Orbit + zoom, rotating about the SUBJECT rather than the world origin.
//   4. An idle turntable, because a still product reads as a photo.
//   5. The mono fallback, so the same page works in any browser.
//
// It is content-agnostic: put anything in `viewer.content`. `./splat` and `./model` are thin
// wrappers that load an asset into it. Use this directly if you have your own three.js content
// and just want the framing and interaction.
//
//   import * as THREE from 'three';
//   import { createInline3D } from '@displayxr/inline3d';
//   import { EyeCamera } from '@displayxr/inline3d/three';
//   import { SceneViewer } from '@displayxr/inline3d/viewer';
//
//   const viewer = new SceneViewer(THREE, canvas, { virtualDisplayHeight: 0.18 });
//   viewer.useEyeCamera(EyeCamera);            // REQUIRED for stereo; ./splat and ./model do it
//   viewer.content.add(myMesh);
//   viewer.fitTo(center, extent);              // model-space bounds of the subject
//   const wall = await createInline3D();
//   if (wall.supported)
//     wall.addScene(canvas, viewer.onFrame, {
//       virtualDisplayHeight: 0.18,
//       onLayerLost: viewer.onLayerLost,   // the session ended: go flat rather than show raw SBS
//     });
//   else viewer.startMono();
//
// WHY FRAMING IS SCENE-GRAPH WORK AND NOT A RIG FIELD. The native display rig
// (XrDisplayRigDXR) carries a POSE as well as a virtual display height, and the native viewers
// auto-frame by setting both: pose.position = the subject's centre, virtualDisplayHeight = its
// extent. The web session exposes only the height. That costs nothing, because the SDK's
// authoring contract already says "put focused content at z=0" — so we move the content to the
// origin and scale it, instead of moving the display to the content. Identical framing, no
// browser or runtime change.

// Every tuning constant — damping, idle delay, focus ease, wheel, zoom and pitch clamps, the
// mono camera — lives in ./inline3d-splat-shared.js, where the PlayCanvas splat backend reads the
// same numbers. The reasoning behind each value is documented there.
import {
  DEFAULT_DEPTH_LIMIT,
  IDLE_DELAY_MS,
  FOCUS_EASE,
  DAMP_BASE,
  MAX_DT_S,
  PITCH_LIMIT,
  DRAG_DEG_PER_TILE,
  WHEEL_LINE_PX,
  WHEEL_PAGE_PX,
  WHEEL_MAX_PX,
  ZOOM_PER_PX,
  ZOOM_MIN,
  ZOOM_MAX,
  MONO_FOV,
  MONO_NEAR,
  MONO_FAR,
} from './inline3d-splat-shared.js';
import {
  glBufferLimits,
  clampEyeBuffer,
  clampWarning,
  bufferScale,
  scaleViewport,
  mismatchWarning,
} from './inline3d-buffer-limit.js';
import { GlassFollower } from './inline3d-model-frame.js';
import { viewerEaseFor, frameTrackingState } from './inline3d-viewer-ease.js';
import { parseClearColor } from './inline3d-splat-shared.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
// NaN/Infinity into a transform silently blanks the tile — three propagates it into the
// matrix and every vertex lands undefined. Reject at the setter instead.
const finite = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/**
 * The k-th smallest of the first `n` entries of `a` — exactly what `a.subarray(0, n).sort()[k]`
 * returns, NaN placement included (a TypedArray sort puts NaN last) — by quickselect, reordering
 * `a` in place. O(n) on average.
 */
export function selectKth(a, n, k) {
  // NaN to the end first, as the numeric TypedArray sort does; select among the rest.
  let m = n;
  for (let i = 0; i < m; ) {
    if (a[i] !== a[i]) {
      m--;
      const t = a[i];
      a[i] = a[m];
      a[m] = t;
    } else i++;
  }
  if (k >= m) return NaN;
  let left = 0;
  let right = m - 1;
  while (right > left) {
    // Median-of-three pivot keeps sorted / reverse-sorted input O(n).
    const mid = (left + right) >> 1;
    if (a[mid] < a[left]) swap(a, mid, left);
    if (a[right] < a[left]) swap(a, right, left);
    if (a[right] < a[mid]) swap(a, right, mid);
    const pivot = a[mid];
    let i = left;
    let j = right;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        swap(a, i, j);
        i++;
        j--;
      }
    }
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else return a[k];
  }
  return a[k];
}

function swap(a, i, j) {
  const t = a[i];
  a[i] = a[j];
  a[j] = t;
}

/**
 * Robust model-space bounds from a flat array of splat/vertex centres.
 *
 * TWO STAGES, because one percentile box cannot do both jobs. A raw min/max is useless on
 * captured content — one stray floater a hundred metres out and the subject shrinks to a speck —
 * but a trimmed box is equally useless as an EXTENT, because the tail it drops on a dense subject
 * is the subject's own outer shell. Trimming 5% per axis under-reported seven scanned products by
 * 10-15%, which the fit then faithfully turned into a subject overflowing its tile.
 *
 * So: percentiles REJECT, true min/max MEASURES.
 *   1. Percentile core (lo..hi per axis) — an outlier-proof estimate of where the subject is.
 *   2. True min/max over centres inside `expand` x that core, centred on it.
 * A floater sits orders of magnitude outside the core and is still rejected; a shell splat sits
 * just past the percentile cut and is now kept.
 *
 * This is the CHEAP path. The native viewers additionally run an opacity-weighted voxel
 * flood-fill (`getMainObjectBounds`) that isolates the dominant contiguous object from an
 * air-gap-separated background — which matters on image→splat scenes, where the background
 * wall is part of the reconstruction. That is deliberately NOT reimplemented here: it wants
 * every centre resident and a 64³ pass before the first frame. Compute it at conversion time
 * and pass the result to `fitTo()` instead; fall back to this when there is no such sidecar.
 * (Precedent: the Adreno/mobile native renderer ships exactly this percentile-only path.)
 *
 * @param {ArrayLike<number>} xyz  flat [x,y,z, x,y,z, …] centres in model space.
 * @param {object} [opts]
 * @param {number} [opts.lo=0.05] lower percentile bounding the rejection core.
 * @param {number} [opts.hi=0.95] upper percentile bounding the rejection core.
 * @param {number} [opts.expand=2.5]  how many core-extents wide the acceptance window is. A real
 *        subject reaches well past its own percentile core; a floater does not sit at 2.5x it.
 *        Set 0 to get the old percentile-only box back.
 * @returns {{center:number[], extent:number[]}|null} null if there is nothing to measure.
 */
export function boundsFromPositions(xyz, opts) {
  const it = boundsSteps(xyz, opts);
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}

/**
 * boundsFromPositions, in steps: the same code, the same numbers bit for bit, but a caller can
 * give the main thread back between the per-axis selections and the window pass. On a 1.18M
 * gaussian cloud under 4× CPU throttling the one-shot version was a single 60-80 ms task.
 * `await boundsFromPositionsAsync(xyz, opts, yielder)` runs it with `yielder()` between steps.
 */
export async function boundsFromPositionsAsync(xyz, opts, yielder) {
  const it = boundsSteps(xyz, opts);
  let r = it.next();
  while (!r.done) {
    await yielder();
    r = it.next();
  }
  return r.value;
}

function* boundsSteps(xyz, { lo = 0.05, hi = 0.95, expand = 2.5 } = {}) {
  const n = Math.floor(xyz.length / 3);
  if (n < 1) return null;
  // Below a few hundred points the percentiles are noise — just use the true box.
  const trim = n >= 512;
  const center = [0, 0, 0];
  const extent = [0, 0, 0];
  const axisVals = new Float64Array(n);
  const kLo = trim ? Math.floor(lo * (n - 1)) : 0;
  const kHi = trim ? Math.floor(hi * (n - 1)) : n - 1;
  for (let axis = 0; axis < 3; axis++) {
    for (let i = 0; i < n; i++) axisVals[i] = xyz[i * 3 + axis];
    // Only two ORDER STATISTICS are needed, not a sorted array: selecting them is O(n) where the
    // sort was O(n log n) — the same two values, bit for bit (a sort's k-th element IS the k-th
    // order statistic), at a fraction of the main-thread time on a 200k-point sample (1.10.1).
    const loV = selectKth(axisVals, n, kLo);
    const hiV = selectKth(axisVals, n, kHi);
    center[axis] = 0.5 * (loV + hiV);
    extent[axis] = Math.max(hiV - loV, 1e-6);
    yield;
  }
  // Untrimmed already IS the true box, and expand 0 asks for the old behaviour.
  if (!trim || expand <= 0) return { center, extent };

  // Stage 2. Note the window is per-axis but membership is joint: a point must be inside on all
  // three axes to count, so a distant floater cannot widen one axis while sitting far off another.
  const wLo = [0, 0, 0];
  const wHi = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const half = 0.5 * expand * extent[a];
    wLo[a] = center[a] - half;
    wHi[a] = center[a] + half;
  }
  const tLo = [Infinity, Infinity, Infinity];
  const tHi = [-Infinity, -Infinity, -Infinity];
  let kept = 0;
  for (let i = 0; i < n; i++) {
    const x = xyz[i * 3], y = xyz[i * 3 + 1], z = xyz[i * 3 + 2];
    if (x < wLo[0] || x > wHi[0] || y < wLo[1] || y > wHi[1] || z < wLo[2] || z > wHi[2]) continue;
    kept++;
    if (x < tLo[0]) tLo[0] = x; if (x > tHi[0]) tHi[0] = x;
    if (y < tLo[1]) tLo[1] = y; if (y > tHi[1]) tHi[1] = y;
    if (z < tLo[2]) tLo[2] = z; if (z > tHi[2]) tHi[2] = z;
  }
  // A window that somehow caught nothing leaves the core standing rather than returning junk.
  if (kept === 0) return { center, extent };
  const c2 = [0, 0, 0];
  const e2 = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    c2[a] = 0.5 * (tLo[a] + tHi[a]);
    e2[a] = Math.max(tHi[a] - tLo[a], 1e-6);
  }
  return { center: c2, extent: e2 };
}

/**
 * A single framed object in an inline-3D window: SBS render loop, auto-framing, orbit, idle
 * turntable, and a mono fallback.
 */
export class SceneViewer {
  /**
   * @param {object} THREE  your imported three.js module namespace.
   * @param {HTMLCanvasElement} canvas
   * @param {object} [opts]
   * @param {number} [opts.virtualDisplayHeight=0.24]  metres of world the tile's HEIGHT spans.
   *        Pass the SAME value to addScene — this module frames against it but does not set it.
   * @param {'contain'|'height'|'cover'|'none'} [opts.fit='contain']  how fitTo() sizes the
   *        subject. `contain` caps BOTH dimensions at `margin` of the tile — neither width nor
   *        height exceeds it, whatever the subject's proportions. `height` instead pins the
   *        height to `margin` and only guards against running off the sides, which gives a
   *        consistent apparent size across a catalogue at the cost of letting wide subjects run
   *        to the edges.
   * @param {number} [opts.margin=0.8]  fraction of the tile the subject may occupy.
   * @param {number} [opts.depthLimit=4.0]  backstop on total subject depth, in display heights.
   *        Rarely binds — depth placement is a z decision, not a scale one. See fitTo().
   * @param {boolean} [opts.fitSweep=true]  fit the horizontal against the box's DIAGONAL
   *        (width and depth), so a long subject still fits once the turntable turns it.
   * @param {boolean} [opts.orbit=true]  drag to spin, wheel/pinch to zoom.
   * @param {number} [opts.idleSpin=0]  degrees/second of turntable after IDLE_DELAY_MS.
   *        Ignored under prefers-reduced-motion.
   * @param {number} [opts.renderScale=1]  per-eye buffer scale. After the interlace each eye
   *        receives roughly half the panel's samples, so 0.5–0.7 is usually free on a splat.
   * @param {number} [opts.feather=0]  edge fade in buffer px (needs ./three's EdgeFeather).
   * @param {number[]} [opts.pitchLimit=[-60,60]]  degrees; stops the viewer rolling under the
   *        subject, which reads as broken rather than as a feature.
   * @param {number[]|string} [opts.clearColor]  OPT-IN eye clear, `[r,g,b,a]` in 0..1 or a CSS
   *        colour. Unset: the transparent clear (0,0,0,0), exactly as before. An opaque clear
   *        avoids stale / black pixels on the weave (web#198); match the page colour behind the
   *        canvas.
   */
  constructor(THREE, canvas, opts = {}) {
    const {
      virtualDisplayHeight = 0.24,
      fit = 'contain',
      margin = 0.8,
      depthLimit = DEFAULT_DEPTH_LIMIT,
      fitSweep = true,
      orbit = true,
      idleSpin = 0,
      renderScale = 1,
      feather = 0,
      pitchLimit = PITCH_LIMIT,
      viewerEase,
    } = opts;

    this._THREE = THREE;
    // The tracking-acquisition ease (./inline3d-viewer-ease.js): undefined = the session's
    // createInline3D({ viewerEase }) default. Built on the first 3D frame, which knows the session.
    this._viewerEaseOpt = viewerEase;
    this.viewerEase = null;
    this.canvas = canvas;
    this.vH = virtualDisplayHeight;
    this.fit = fit;
    this.margin = margin;
    this.depthLimit = depthLimit;
    this.fitSweep = fitSweep;
    this.renderScale = renderScale;
    // The device-limit clamp on the backing store (./inline3d-buffer-limit.js): the factor _resize
    // last had to apply on top of renderScale, 1 when the request fit. effectiveRenderScale reports
    // the product. Warned once per viewer (one viewer per handle).
    this._bufClamp = 1;
    this._warnedBufClamp = false;
    this._warnedBufMismatch = false;
    /** Prefix for this viewer's warnings; ./splat and ./model set their own. */
    this.logTag = opts.logTag || '[inline3d/viewer]';
    this.pitchLimit = pitchLimit;
    this.idleSpin = idleSpin;
    // Opt-in (null = off, and then nothing below differs from before it existed).
    this.clearColor = parseClearColor(opts.clearColor, this.logTag);

    // alpha + a zero-alpha clear so the tile can dissolve into the page rather than ending at
    // a hard rectangle. An opaque scene.background would defeat both this and the feather.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setClearColor(0x000000, 0);
    // clearColor (opt-in) replaces that clear. three reads a hex as sRGB, as a CSS colour is.
    if (this.clearColor) {
      const [r, g, b, a] = this.clearColor;
      const hex = (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
      this.renderer.setClearColor(hex, a);
    }
    // MUST be 1. layer.getViewport() reports BACKING-STORE px, but three.js multiplies whatever
    // you pass setViewport()/setScissor() by the renderer's pixelRatio — so any other value
    // silently scales every eye viewport (at dpr 2 the left eye covers the whole canvas). It
    // fails deceptively: the scene still head-tracks perfectly, it is merely zoomed and
    // off-centre, so it reads as a projection bug. We size the backing store ourselves below.
    this.renderer.setPixelRatio(1);
    this.renderer.autoClear = false;

    this.scene = new THREE.Scene();
    this.scene.background = null;

    // pivot ── rotated + scaled by orbit/fit
    //   └── centering ── translated by -subjectCentre
    //         └── content ── YOUR object goes here
    // Rotating the pivot therefore orbits about the SUBJECT, not the model's arbitrary origin.
    this._pivot = new THREE.Group();
    this._centering = new THREE.Group();
    this.content = new THREE.Group();
    this._centering.add(this.content);
    this._pivot.add(this._centering);
    this.scene.add(this._pivot);

    this._fitScale = 1;
    this._zoom = 1;
    // FOCUS — the point everything turns about, eased. `_focus` is where it is now, `_target`
    // where it is going; `_orbitCentre` is where the pivot sits afterwards, and it is what
    // separates the two rigs: a DISPLAY rig brings the focused point to the middle of the tile
    // (centre 0), a CAMERA rig leaves the capture exactly where it was placed and only moves
    // what the rotation turns about (centre = the focus point). See setFocus().
    // Plain triples, not THREE.Vector3: this module takes its THREE by injection and is tested
    // against a stub, so every three.js type it reaches for is one more thing a consumer has to
    // supply. Three numbers need no library.
    this._focus = { x: 0, y: 0, z: 0 };
    this._targetFocus = { x: 0, y: 0, z: 0 };
    this._orbitCentre = { x: 0, y: 0, z: 0 };
    this._focusRecentres = true;
    this._focusSettled = true;
    /** Called after every focus ease step, with the live focus. Set by ./splat. */
    this.onFocusChange = null;
    /** Called at the end of every _tick, after the transform is applied. */
    this.onTick = null;
    this._targetZoom = 1;
    // Author-driven slide along the depth axis, display metres, +z toward the viewer. Applied
    // by _applyTransform, PRESERVED by fitTo, cleared by resetPose. Default 0 means every page
    // that never touches it is bit-identical to 1.5.x.
    this._depthOffset = 0;
    // Subject half-extents in MODEL units, from the last fitTo. getSubjectBounds turns these
    // into a display-space box under the live pose; without them it would have to re-measure
    // the content every call.
    this._subjectHalf = [0, 0, 0];
    // fitTo's opts.screenPlaneZ, as model units the pivot sits in front of the glass (0 = none).
    this._screenPlaneShift = 0;
    this._glass = null; // fitTo's opts.glassPoints: re-reads the shift as the subject turns
    this._framedDepth = null;
    this._yaw = 0;
    this._pitch = 0;
    this._targetYaw = 0;
    this._targetPitch = 0;
    // Roll about the VIEW axis, degrees. Only the two-hand gesture (./inline3d-hands.js) and an
    // explicit setPose({ roll }) ever write it, so every existing page is bit-identical at 0.
    this._roll = 0;
    this._targetRoll = 0;
    this._lastInput = now(); // so the turntable waits out the load-in rather than starting mid-pop
    this._lastTick = 0;
    this._monoRaf = 0;
    this._mode = '3d'; // drives the backing-store shape; see _resize
    this._disposed = false;
    this._resizePending = false;
    // Last frame this viewer actually DREW, as raw matrices + viewport rects — never XRViews,
    // which are only valid inside their own frame callback. See _cacheGood / _replayLastGood.
    this._lastGood = null;
    this._vps = []; // scratch, reused per frame so validation allocates nothing
    this._warnedNoEye = false;

    this._reduceMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

    this._eye = null; // lazily built (needs ./three); see _ensureEye
    this._feather = null;
    this._featherPx = feather;

    // Mono fallback camera. Deliberately a plain perspective camera: in 2D there is no display
    // plane to be in focus at, so we just look at the framed subject from the front.
    this.monoCamera = new THREE.PerspectiveCamera(MONO_FOV, 1, MONO_NEAR, MONO_FAR);

    // Coalesced: ResizeObserver and window resize both fire in BURSTS during a drag-resize or a
    // zoom, and every genuine resize reallocates (and clears) the backing store. One rAF per
    // burst, exactly as the core does for its own windows (inline3d.js _onBoxChange).
    this._onResize = () => this._scheduleResize();
    this._ro = typeof ResizeObserver === 'function' ? new ResizeObserver(this._onResize) : null;
    if (this._ro) this._ro.observe(canvas);
    else addEventListener('resize', this._onResize);
    // devicePixelRatio is invisible to ResizeObserver (a browser zoom, a drag to a monitor at a
    // different scale): the box keeps its CSS size while the buffer it deserves changes (web#267).
    this._dprWatch = null;
    this._armDprWatch();

    if (orbit) this._bindOrbit();
    this._resize();

    // Bound so they can be passed straight to addScene without a wrapper closure.
    this.onFrame = this.onFrame.bind(this);
    this.onLayerLost = this.onLayerLost.bind(this);
  }

  /**
   * The weave layer went away for good — pass this to `wall.addScene(canvas, viewer.onFrame,
   * { onLayerLost: viewer.onLayerLost })` (`./splat` and `./model` do it for you).
   *
   * Without it the canvas keeps its last woven side-by-side frame on screen as ordinary squeezed
   * 2D, because `_mode` stays `'3d'` and every mono fallback in this SDK is a one-shot decision
   * made at boot (web#28). Going mono here is safe even if a tile is later re-woven: `onFrame`
   * calls `stopMono()` on the first 3D frame it gets.
   */
  onLayerLost() {
    if (this._disposed) return;
    this.startMono();
  }

  /**
   * Frame the subject: centre it on the zero-disparity plane and scale it to the tile.
   *
   * Two clamps, not one. The obvious one fits the subject's width and height to the tile. The
   * second clamps its DEPTH: a deep object scaled to fill the tile's height can extend a metre
   * of virtual space through the glass, which is uncomfortable to look at and pushes content
   * past where the display can hold focus. `depthLimit` caps that in display-height units.
   *
   * @param {number[]|{x:number,y:number,z:number}} center  subject centre, model space: the turn
   *        pivot, and (without `opts.screenPlaneZ`) the point on the zero-disparity plane.
   * @param {number[]|{x:number,y:number,z:number}} extent  subject size, model space.
   * @param {object} [opts]
   * @param {number} [opts.screenPlaneZ]  model-space z to put on the zero-disparity plane, when it
   *        is not the pivot's (addModel's robust framing passes the depth
   *        a third of the way in). The subject still turns about `center`; the slide is applied in display space
   *        and scales with fit × zoom, so this depth stays on the glass under zoom. Unset: the
   *        centre is on the glass, exactly as before.
   * @param {ArrayLike<number>} [opts.glassPoints]  points spread over the subject's surface by area
   *        (xyz triplets, model space). The zero-disparity plane then follows the turn, with a third
   *        of the subject's depth in front of it at every angle; overrides `screenPlaneZ`.
   * @param {number[]} [opts.depthRange]  `[back, front]` model-space z of the subject as the
   *        `depth: 'auto'` comfort measure should see it (addModel's robust framing passes the
   *        surface's 1st–99th percentile depth). Unset: the fit box, as before.
   */
  fitTo(center, extent, opts) {
    const c = Array.isArray(center) ? center : [center.x, center.y, center.z];
    const e = Array.isArray(extent) ? extent : [extent.x, extent.y, extent.z];
    // Model units the pivot sits IN FRONT of the screen plane (0 = the centre on the glass).
    const zp = opts && opts.screenPlaneZ;
    this._screenPlaneShift = Number.isFinite(zp) && Number.isFinite(c[2]) ? c[2] - zp : 0;
    // opts.glassPoints: the plane follows the turn (a third of the depth in front at every angle),
    // read in _applyTransform; `screenPlaneZ` is then only its value at yaw 0, pitch 0.
    this._glass = opts && opts.glassPoints ? new GlassFollower(opts.glassPoints, c) : null;
    // opts.depthRange: the subject's [back, front] model z as the `depth` option should measure it
    // (robust framing: the surface's 1st–99th percentile), kept relative to the glass. Null = the
    // fit box (±extent/2 about the centre), as before.
    const dr = opts && opts.depthRange;
    const glassZ = c[2] - this._screenPlaneShift;
    this._framedDepth = Array.isArray(dr) && Number.isFinite(dr[0]) && Number.isFinite(dr[1]) ? [Math.min(dr[0], dr[1]) - glassZ, Math.max(dr[0], dr[1]) - glassZ] : null;

    // Through the focus, not around it: framing a subject IS pointing the viewer at its centre,
    // and keeping the two in one place is what stops an orbit turning about somewhere the fit
    // has since moved away from. Snapped — a refit is not a gesture.
    this.setFocus(c, { snap: true });
    // Recorded for getSubjectBounds(). Model units; the fit scale is applied at read time so a
    // later zoom or orbit needs no re-measure.
    this._subjectHalf = [Math.abs(e[0]) / 2, Math.abs(e[1]) / 2, Math.abs(e[2]) / 2];

    if (this.fit === 'none') {
      this._fitScale = 1;
    } else {
      const box = this.canvas.getBoundingClientRect();
      const aspect = box.height > 0 ? box.width / box.height : 1;
      const vH = this.vH;
      const vW = vH * aspect;
      const ex = Math.max(e[0], 1e-6);
      const ey = Math.max(e[1], 1e-6);
      const ez = Math.max(e[2], 1e-6);

      // THE HORIZONTAL EXTENT IS NOT THE WIDTH — it is the width the subject will occupy once
      // it turns. Both the idle turntable and drag-orbit rotate about Y, which swings DEPTH into
      // the horizontal, so fitting to `ex` alone means anything long fits face-on and then hangs
      // out of the tile the moment it moves. A fox 25 wide and 155 deep is 1.57x the tile width
      // at 90 degrees. Use the box's horizontal diagonal, which bounds every yaw.
      const horiz = this.fitSweep ? Math.hypot(ex, ez) : ex;

      let s;
      if (this.fit === 'cover') {
        s = Math.max((this.margin * vH) / ey, (this.margin * vW) / horiz);
      } else if (this.fit === 'contain') {
        s = Math.min((this.margin * vH) / ey, (this.margin * vW) / horiz);
      } else {
        // 'height' (the default): the subject occupies `margin` of the tile's HEIGHT, whatever
        // its proportions. This is the only mode that gives a consistent APPARENT SIZE across a
        // catalogue — 'contain' hands the decision to whichever axis happens to bind, so a wide
        // subject and a deep one end up visibly different sizes for no reason a shopper can see.
        s = (this.margin * vH) / ey;
        // Hard guard at the full tile width (not margin-reduced): a wide subject may run to the
        // edges, it may not run past them.
        if (horiz * s > vW) s = vW / horiz;
      }

      // DEPTH: the subject sits CENTRED on the zero-disparity plane, and that is the whole rule
      // for a page that calls fitTo(center, extent). (addModel's robust framing, web#327, passes
      // `glassPoints` instead: a third of the depth in front of the glass at every angle, the
      // shared rule for one object; it is a different rule from the biased variant below, which
      // pushed the whole box back.)
      //
      // It is the native convention — displayxr-demo-gaussiansplat sets the rig pose to the
      // subject centre on all three axes, and displayxr-demo-modelviewer states it outright:
      // "subject stays pinned + centered at the ZDP". Those apps also take vH straight from the
      // subject height (`kAutoFitVerticalComfort = 1.0`) with no width or depth constraint; the
      // margin and the swept-width fit above are this SDK's refinement, but the z convention is
      // theirs and matching it keeps web and native looking alike.
      //
      // A biased variant that slid the subject behind the glass was tried and dropped: on
      // hardware it read WORSE, and it moved content the wrong way besides. Do not re-add it
      // without a hardware comparison. `depthOffset` is NOT that variant: it is an author
      // asking for a specific placement, and it stays 0 unless someone sets it — so the
      // default framing this comment defends is unchanged.

      // Backstop only: something pathologically deep still gets scaled down.
      const sz = (this.depthLimit * vH) / ez;
      if (sz < s) s = sz;
      this._fitScale = s;
    }
    this._applyTransform();
    // Frame the mono camera on the same subject. Distance to make the frustum exactly vH tall
    // at z=0; the subject is vH×margin tall after the fit, so it lands with an even border.
    const fov = (this.monoCamera.fov * Math.PI) / 180;
    this.monoCamera.position.set(0, 0, 0.5 * this.vH / Math.tan(fov / 2));
    this.monoCamera.lookAt(0, 0, 0);
  }

  /**
   * Set the pose directly. Angles in degrees; zoom is a multiplier on the fit scale;
   * depthOffset is display metres along the depth axis (+ toward the viewer).
   *
   * This SNAPS — it writes the eased value and its target together. The easing in _tick exists
   * for input, not for programmatic placement.
   */
  setPose({ yaw, pitch, zoom, roll, depthOffset } = {}) {
    if (yaw !== undefined) this._targetYaw = this._yaw = yaw;
    if (pitch !== undefined) {
      this._targetPitch = this._pitch = clamp(pitch, this.pitchLimit[0], this.pitchLimit[1]);
    }
    if (zoom !== undefined) this._targetZoom = this._zoom = clamp(zoom, ZOOM_MIN, ZOOM_MAX);
    if (roll !== undefined) this._targetRoll = this._roll = roll;
    if (depthOffset !== undefined) this._depthOffset = finite(depthOffset, this._depthOffset);
    this._applyTransform();
  }

  /**
   * What the pose IS right now — the counterpart to setPose, and the reason an app no longer
   * has to read `_zoom` to know where its subject sits.
   *
   * `_tick` eases yaw/pitch/zoom toward their targets, so during an orbit or a wheel-zoom the
   * two answers genuinely differ and consumers want different ones: a readout that describes
   * what is ON SCREEN wants the eased value (the default), while "remember this view" wants
   * the target it is settling on. depthOffset never eases, so both agree.
   *
   * @param {object} [opts]
   * @param {boolean} [opts.target=false]  report the values being eased TOWARD.
   * @returns {{yaw:number, pitch:number, zoom:number, depthOffset:number}} degrees / multiplier
   *          / metres.
   */
  getPose({ target = false } = {}) {
    return {
      yaw: target ? this._targetYaw : this._yaw,
      pitch: target ? this._targetPitch : this._pitch,
      zoom: target ? this._targetZoom : this._zoom,
      roll: target ? this._targetRoll : this._roll,
      depthOffset: this._depthOffset,
    };
  }

  /**
   * Where the subject actually IS, in display metres, under the pose being drawn.
   *
   * This is the viewer's output surface. Everything a page needs in order to reason about
   * depth — a pop-out readout, a depth-budget check, a HUD that must clear the subject — is a
   * function of this box, and none of it is derivable from the outside: the fit scale, the
   * live zoom and the orbit are all viewer state.
   *
   * THE ORBIT IS WHY THIS CANNOT BE CACHED. The pivot rotates about Y (and X), so yaw swings
   * the subject's DEPTH into the display's z and its width out of it. A page that measures its
   * model once at load and scales by zoom is correct at yaw 0 and wrong everywhere else — and
   * with `idleSpin` on, yaw 0 is a passing instant. Call this per frame; it allocates one
   * object and does no matrix work.
   *
   * SIGNS. Display space puts the viewer at +z and the glass at z = 0, so `front` (the surface
   * nearest the viewer) is the LARGER z and a positive `front` means the subject pops out of
   * the glass. `back` is the far side; a negative `back` is depth behind the glass. See
   * docs/authoring-inline-3d.md § "Which way is out".
   *
   * The box is axis-aligned in display space and encloses the oriented subject — the standard
   * conservative bound, so it never under-reports pop-out.
   *
   * @returns {{center:{x:number,y:number,z:number}, extent:{x:number,y:number,z:number},
   *           front:number, back:number, scale:number}} metres, except `scale` which is the
   *          model-unit → metre factor currently in force (fit x zoom).
   */
  getSubjectBounds() {
    const s = this._fitScale * this._zoom;
    const [hx, hy, hz] = this._subjectHalf;
    const p = (this._pitch * Math.PI) / 180;
    const y = (this._yaw * Math.PI) / 180;
    const r = (this._roll * Math.PI) / 180;
    // Rows of R = Rz(roll) . Rx(pitch) . Ry(yaw) — the same product _applyTransform builds, and
    // the same order, which is the part that matters (see its comment on why pitch is outside
    // yaw, and roll outside both). |row| . half gives the AABB half-extent along that world axis.
    // At roll 0 the first two rows reduce to the old Rx . Ry rows exactly.
    const cp = Math.cos(p);
    const sp = Math.sin(p);
    const cy = Math.cos(y);
    const sy = Math.sin(y);
    const cr = Math.cos(r);
    const sr = Math.sin(r);
    // Rx . Ry rows
    const a0 = cy, a1 = 0, a2 = sy;
    const b0 = sp * sy, b1 = cp, b2 = -sp * cy;
    const ex = s * (Math.abs(cr * a0 - sr * b0) * hx + Math.abs(cr * a1 - sr * b1) * hy + Math.abs(cr * a2 - sr * b2) * hz);
    const ey = s * (Math.abs(sr * a0 + cr * b0) * hx + Math.abs(sr * a1 + cr * b1) * hy + Math.abs(sr * a2 + cr * b2) * hz);
    const ez = s * (Math.abs(cp * sy) * hx + Math.abs(sp) * hy + Math.abs(cp * cy) * hz);
    const cz = this._depthOffset + this._screenPlaneShift * s;
    return {
      center: { x: 0, y: 0, z: cz },
      extent: { x: 2 * ex, y: 2 * ey, z: 2 * ez },
      front: cz + ez,
      back: cz - ez,
      scale: s,
    };
  }

  /**
   * Slide the whole subject along the depth axis, display metres, + toward the viewer.
   *
   * Survives `fitTo` — a refit reframes the subject without discarding where the author put
   * it — and is cleared by `resetPose`, which is where "back to default" belongs.
   */
  get depthOffset() {
    return this._depthOffset;
  }

  set depthOffset(m) {
    this._depthOffset = finite(m, this._depthOffset);
    this._applyTransform();
  }

  /**
   * Point the viewer at something — the one point that is simultaneously the orbit centre, the
   * pivot plane and (on a camera rig) the convergence distance.
   *
   * Those three are the same thing and saying so is the point of this method. A viewer that lets
   * them drift apart orbits about one place, converges at another and rotates the picture around
   * a third, which is how "the scene swings away when I turn it" happens.
   *
   * The two rigs differ in what MOVES, and only in that:
   *
   * - **`recentre: true`** (a display rig, the default) — the focused point is brought to the
   *   middle of the tile and onto the zero-disparity plane. That is what a portal does: you
   *   chose a subject, so the subject is what the window shows.
   * - **`recentre: false`** (a camera rig) — the capture stays exactly where it was placed and
   *   only the rotation centre moves. Translating a camera-rig scene would move the viewpoint,
   *   and the neutral view IS the photograph; nothing may move it.
   *
   * Eased at {@link FOCUS_EASE} per frame unless `snap`.
   *
   * @param {{x:number,y:number,z:number}|number[]|null} point  in CONTENT space (the space your
   *        object sits in, i.e. `viewer.content`'s local space). Null resets to the origin.
   * @param {object} [opts]
   * @param {boolean} [opts.snap=false]  arrive immediately.
   * @param {boolean} [opts.recentre]  see above. Sticky: set once when the rig is chosen.
   */
  setFocus(point, { snap = false, recentre } = {}) {
    if (recentre !== undefined) this._focusRecentres = !!recentre;
    const p = point == null ? [0, 0, 0] : Array.isArray(point) ? point : [point.x, point.y, point.z];
    this._targetFocus = { x: finite(p[0], 0), y: finite(p[1], 0), z: finite(p[2], 0) };
    this._focusSettled = false;
    if (snap) {
      this._focus = { ...this._targetFocus };
      this._focusSettled = true;
      this._applyFocus();
      this._applyTransform();
      this.onFocusChange?.(this._focus);
    }
    return this;
  }

  /**
   * Where the viewer is pointed, in content space.
   *
   * @param {object} [opts]
   * @param {boolean} [opts.target=false]  the value being eased TOWARD, as with getPose().
   */
  getFocus({ target = false } = {}) {
    const v = target ? this._targetFocus : this._focus;
    return { x: v.x, y: v.y, z: v.z };
  }

  /** Return to the framed default pose, depth slide included. */
  /**
   * Move the pose by a delta, EASED — what an input device does, as opposed to `setPose`'s snap.
   * Angles in degrees to add, `zoom` a ratio to multiply; pitch is clamped, zoom bounded. Counts
   * as interaction for the idle turntable, exactly like a pointer drag. The hands
   * (`@displayxr/inline3d/hands`) drive the viewer through this; a page may too.
   */
  nudgePose({ yaw = 0, pitch = 0, zoom = 1, roll = 0 } = {}) {
    if (yaw) this._targetYaw += yaw;
    if (pitch) this._targetPitch = clamp(this._targetPitch + pitch, this.pitchLimit[0], this.pitchLimit[1]);
    if (zoom && zoom !== 1) this._targetZoom = clamp(this._targetZoom * zoom, ZOOM_MIN, ZOOM_MAX);
    if (roll) this._targetRoll += roll;
    this._lastInput = now();
  }

  resetPose() {
    this.setPose({ yaw: 0, pitch: 0, zoom: 1, roll: 0, depthOffset: 0 });
    this._lastInput = now();
  }

  /**
   * The per-frame callback for `wall.addScene`. Renders the scene once per eye into the
   * side-by-side halves the layer reports.
   *
   * VALIDATE BEFORE YOU CLEAR — the dark-blink rule (web#12). `r.clear()` is the point of no
   * return: after it the canvas is transparent-black, and if the frame then fails to draw
   * anything over it, that empty buffer is what the weave consumes. Under GPU load the session
   * can hand this callback a SHORT view list (one view, or none — a per-frame mono fallback),
   * and the old loop cleared first and rendered what it could: a single origin-camera view whose
   * content is entirely near-plane-clipped, i.e. a fully transparent side-by-side buffer, i.e.
   * one dark woven tile. The blink was ours, not the weave's.
   *
   * So: everything that can disqualify a frame is checked while the canvas still holds the last
   * good image, and only a frame that WILL draw is allowed to clear. A frame that cannot draw
   * REPLAYS the last good one instead (see _replayLastGood) rather than skipping the commit —
   * the SDK's every-frame-repaint invariant is real (inline3d.js `_frame`: a canvas that isn't
   * redrawn can have its layer dropped from the aggregated frame and the weave then reads a
   * stale sub-rect, which smears). A one-frame-stale eye pose is imperceptible; a smear and a
   * black frame are not.
   */
  onFrame(views, layer, frame) {
    if (this._disposed) return;
    // A lazily-activated tile can start weaving after the page already fell back to mono (or
    // after a scroll-away/scroll-back). Take the buffer back to the SBS shape when that happens
    // — otherwise the first 3D frames render into a 1:1 store and each eye is half a subject.
    if (this._mode !== '3d') this.stopMono();
    // Before the validation gate on purpose: a replayed frame still damps and still turns on the
    // turntable, so only the EYE pose is one frame stale, not the whole scene.
    this._tick();

    // 1. A short view list is the load-induced mono fallback. Stereo needs two.
    if (!views || views.length < 2) {
      this._replayOrFlat();
      return;
    }

    // 2. No ./three glue: the 3D path has no eye camera to build. This used to clear and draw
    //    NOTHING, silently, forever — and this module's own header example omitted
    //    useEyeCamera() until now, so the failure was reachable by copy-paste. Both ends are
    //    fixed: the example passes it, and this says so once and renders the mono camera, which
    //    at least shows the subject (flat, both halves the same) instead of a dark tile.
    const eye = this._ensureEye();
    if (!eye && !this._warnedNoEye) {
      this._warnedNoEye = true;
      console.warn(
        '[inline3d] SceneViewer.onFrame without useEyeCamera(): falling back to the mono camera. ' +
          'Pass the ./three glue — viewer.useEyeCamera(EyeCamera, EdgeFeather) — for real ' +
          'off-axis stereo. (./splat and ./model do this for you.)',
      );
    }

    // 3. Every eye must have a viewport to render into. A missing or degenerate one means this
    //    frame cannot fill the buffer, so it must not empty it either.
    const vps = this._vps;
    vps.length = 0;
    for (const view of views) {
      const vp = layer && typeof layer.getViewport === 'function' ? layer.getViewport(view) : null;
      if (!vp || !(vp.width > 0) || !(vp.height > 0)) {
        this._replayOrFlat();
        return;
      }
      vps.push(vp);
    }

    // Validated: this frame WILL draw over everything it clears. Copy the matrices first (the
    // last-good cache), ease a tracking acquisition/loss on the copies, and draw from them, so
    // the live draw and a later replay are the same numbers.
    this._cacheGood(views, vps, !eye);
    const g = this._lastGood;
    if (eye) (this.viewerEase ||= viewerEaseFor(frame, this._viewerEaseOpt)).apply(g.entries, frameTrackingState(frame));
    // cursor: 'depth' (ADR-046) — only when a page opted in; null otherwise.
    if (this.cursorDepth) {
      this.scene.updateMatrixWorld(); // the hit test reads THIS frame's subject pose
      // The layer too: where the runtime draws the web cursor (ADR-046 Amendment 4) the depth goes to it.
      this.cursorDepth.update(g.entries.map((e) => ({ projectionMatrix: e.proj, transformMatrix: e.pose })), { layer });
    }
    const r = this.renderer;
    // getViewport() splits canvas.width; a drawing buffer the browser clamped behind our back
    // (bufferScale().mismatch) gets the same split mapped onto its real size, never canvas.width/2.
    const b = this._bufScale();
    r.clear();
    r.setScissorTest(true);
    for (let i = 0; i < views.length; i++) {
      const vp = scaleViewport(vps[i], b.sx, b.sy);
      r.setViewport(vp.x, vp.y, vp.width, vp.height);
      r.setScissor(vp.x, vp.y, vp.width, vp.height);
      if (eye) {
        eye.setFromMatrices(g.entries[i].proj, g.entries[i].pose);
        r.render(this.scene, eye.camera);
      } else {
        r.render(this.scene, this.monoCamera);
      }
      if (this._feather) this._feather.render(r, vp);
    }
    r.setScissorTest(false);
  }

  /**
   * Supply the ./three glue. Optional: without it the 3D path cannot build its eye camera, so
   * `./splat` and `./model` pass it for you. Kept injectable so this module never imports
   * three.js itself and stays usable with any EyeCamera-shaped object.
   */
  useEyeCamera(EyeCameraClass, EdgeFeatherClass) {
    this._EyeCamera = EyeCameraClass;
    if (EdgeFeatherClass && this._featherPx > 0) {
      this._feather = new EdgeFeatherClass(this._THREE, { px: this._featherPx });
    }
    return this;
  }

  /**
   * `cursor: 'depth'` (ADR-046): a cursor that rises to the subject under it instead of being
   * drawn on the glass behind content that pops out. Called by ./model and ./splat on opt-in
   * only — without it nothing is built and every hook below is skipped. Injected, like
   * useEyeCamera, so this module never imports three.js itself.
   * @param {Function} DepthCursorClass  ./three's DepthCursor.
   * @param {(content: object) => Function} hitTestFor  builds the hit test over the subject group.
   * @param {object} [opts]  extra DepthCursor options (./splat passes `raysPerFrame`).
   */
  useDepthCursor(DepthCursorClass, hitTestFor, opts = {}) {
    if (this.cursorDepth) return this;
    this.cursorDepth = new DepthCursorClass(this._THREE, { ...opts, canvas: this.canvas, hitTest: hitTestFor(this.content) });
    this.scene.add(this.cursorDepth.object);
    return this;
  }

  /** Drive a flat, single-camera render loop for browsers without inline-3D. */
  startMono() {
    if (this._monoRaf || this._disposed) return;
    this._mode = 'mono'; // BEFORE the resize — the mode is what picks the buffer shape
    this._resize();
    const loop = () => {
      if (this._disposed) return;
      this._monoRaf = requestAnimationFrame(loop);
      this._tick();
      this.cursorDepth?.update(null); // 2D: no sprite, the normal cursor
      const r = this.renderer;
      r.clear();
      const b = this._bufScale();
      r.setViewport(0, 0, b.w, b.h);
      r.render(this.scene, this.monoCamera);
    };
    this._monoRaf = requestAnimationFrame(loop);
  }

  stopMono() {
    if (this._monoRaf) cancelAnimationFrame(this._monoRaf);
    this._monoRaf = 0;
    this._mode = '3d';
    this._resize();
  }

  /** True while the side-by-side backing store is in use (the 3D path is driving this viewer). */
  get is3D() {
    return this._mode === '3d';
  }

  dispose() {
    this._disposed = true;
    this._resizePending = false;
    this._lastGood = null;
    this.stopMono();
    if (this._ro) this._ro.disconnect();
    else removeEventListener('resize', this._onResize);
    this._disarmDprWatch();
    this._unbindOrbit();
    this.cursorDepth?.dispose();
    this.cursorDepth = null;
    this.renderer.dispose();
  }

  // ── internals ─────────────────────────────────────────────────────────────────────────

  _ensureEye() {
    if (!this._eye && this._EyeCamera) this._eye = new this._EyeCamera(this._THREE);
    return this._eye;
  }

  /**
   * Remember the frame just drawn, so a frame that CANNOT draw has something to put on the
   * canvas instead of a clear (web#12).
   *
   * COPIES, never references. An `XRView` — and the `projectionMatrix` / `transform.matrix`
   * hanging off it — is valid only inside the frame callback that delivered it; the UA is free
   * to recycle that memory afterwards. Retaining one would give a replay that reads whatever
   * the next frame happened to write there, which is a worse bug than the blink. So each eye
   * gets two `Float32Array(16)` copies, allocated once and overwritten in place: the cache
   * costs 128 bytes an eye and zero allocations per frame.
   *
   * The buffer dimensions go in too, so a replay after a resize can scale the rects (the SBS
   * split is proportional, so the scaling is exact).
   */
  _cacheGood(views, vps, mono) {
    const el = this.renderer.domElement || this.canvas;
    let g = this._lastGood;
    if (!g || g.entries.length !== views.length) {
      g = this._lastGood = { entries: [], mono, bufW: 0, bufH: 0 };
      for (let i = 0; i < views.length; i++) {
        g.entries.push({
          proj: new Float32Array(16),
          pose: new Float32Array(16),
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        });
      }
    }
    g.mono = mono;
    g.bufW = el.width || 0;
    g.bufH = el.height || 0;
    for (let i = 0; i < views.length; i++) {
      const e = g.entries[i];
      const vp = vps[i];
      if (!mono) {
        const view = views[i];
        e.proj.set(view.projectionMatrix);
        e.pose.set(view.transform.matrix);
      }
      e.x = vp.x;
      e.y = vp.y;
      e.width = vp.width;
      e.height = vp.height;
    }
  }

  /**
   * A session frame that cannot draw its own views still PRESENTS (1.38): the last good frame,
   * or, before there is one, the mono camera into both halves — flat, but drawn. An undrawn
   * woven canvas can drop out of the frame the compositor aggregates (woven-canvas-rules,
   * "redraw every frame"), and this viewer used to leave exactly the frames before the first
   * stereo one undrawn. Every clear here is followed by a draw, so the dark-blink rule (web#12)
   * still holds.
   */
  _replayOrFlat() {
    return this._replayLastGood() || this._drawFlatPair();
  }

  _drawFlatPair() {
    if (this._disposed) return false;
    const r = this.renderer;
    const b = this._bufScale();
    if (!(b.w > 1) || !(b.h > 0)) return false;
    const half = Math.floor(b.w / 2);
    r.clear();
    r.setScissorTest(true);
    for (const x of [0, half]) {
      const vp = { x, y: 0, width: half, height: b.h };
      r.setViewport(vp.x, vp.y, vp.width, vp.height);
      r.setScissor(vp.x, vp.y, vp.width, vp.height);
      r.render(this.scene, this.monoCamera);
      if (this._feather) this._feather.render(r, vp);
    }
    r.setScissorTest(false);
    return true;
  }

  /**
   * Re-render the last good frame from the cached matrices. Returns false when there is no
   * cache yet (onFrame then draws the flat pair, see _replayOrFlat; a resize leaves the
   * freshly cleared store to the next session frame).
   */
  _replayLastGood() {
    const g = this._lastGood;
    if (!g || this._disposed) return false;
    const r = this.renderer;
    const eye = g.mono ? null : this._ensureEye();
    const el = this.renderer.domElement || this.canvas;
    // A resize between the cache and the replay changes the buffer, not the split. The cache is in
    // canvas-attribute px (getViewport's space); the target is the REAL drawing buffer.
    const b = this._bufScale();
    const sx = g.bufW > 0 && b.w ? b.w / g.bufW : 1;
    const sy = g.bufH > 0 && b.h ? b.h / g.bufH : 1;
    const scaled = sx !== 1 || sy !== 1;
    r.clear();
    r.setScissorTest(true);
    for (const e of g.entries) {
      const vp = scaled
        ? {
            x: Math.round(e.x * sx),
            y: Math.round(e.y * sy),
            width: Math.max(1, Math.round(e.width * sx)),
            height: Math.max(1, Math.round(e.height * sy)),
          }
        : e;
      r.setViewport(vp.x, vp.y, vp.width, vp.height);
      r.setScissor(vp.x, vp.y, vp.width, vp.height);
      if (eye) {
        eye.setFromMatrices(e.proj, e.pose);
        r.render(this.scene, eye.camera);
      } else {
        r.render(this.scene, this.monoCamera);
      }
      if (this._feather) this._feather.render(r, vp);
    }
    r.setScissorTest(false);
    return true;
  }

  /**
   * A `(resolution: Ndppx)` query flips exactly when devicePixelRatio leaves its current value,
   * so arm one and re-arm it on the new value each time it fires (the core does the same for
   * its own windows, inline3d.js _armDprWatch). The resize itself is the coalesced one.
   */
  _armDprWatch() {
    this._disarmDprWatch();
    if (this._disposed) return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    let q;
    try {
      q = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    } catch {
      return; // no resolution-query support: box changes are still covered
    }
    const onChange = () => {
      if (this._disposed) return;
      this._armDprWatch(); // this query is stale the moment it fires
      this._scheduleResize();
    };
    try {
      q.addEventListener('change', onChange);
    } catch {
      return;
    }
    this._dprWatch = { q, onChange };
  }

  _disarmDprWatch() {
    if (!this._dprWatch) return;
    try {
      this._dprWatch.q.removeEventListener('change', this._dprWatch.onChange);
    } catch {
      /* ignore */
    }
    this._dprWatch = null;
  }

  /** One rAF per burst of observer callbacks. See the _onResize comment. */
  _scheduleResize() {
    if (this._disposed || this._resizePending) return;
    this._resizePending = true;
    const run = () => {
      if (!this._resizePending) return;
      this._resizePending = false;
      this._resize();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else run();
  }

  /**
   * Put the last good frame back on a buffer that was just cleared, NOW — not on the next
   * animation frame. A ResizeObserver callback runs after rAF and before paint, so the frame
   * that reallocated the buffer is the frame that gets committed: without this the tile weaves
   * one black frame per box change, with nothing on the way to repaint it. Mirrors the core's
   * "repaint NOW: setting canvas.width cleared the buffer" (inline3d.js _onBoxChange).
   */
  _repaintAfterResize() {
    if (this._disposed) return;
    if (this._mode === 'mono') {
      const r = this.renderer;
      r.clear();
      const b = this._bufScale();
      r.setViewport(0, 0, b.w, b.h);
      r.render(this.scene, this.monoCamera);
      return;
    }
    this._replayLastGood();
  }

  _applyTransform() {
    const s = this._fitScale * this._zoom;
    if (this._glass) this._screenPlaneShift = -this._glass.depthAt(this._yaw, this._pitch);
    this._pivot.scale.setScalar(s);
    // The depth slide lives here, not in fitTo, so it survives a refit and cannot be left
    // stale by a code path that forgets it. x/y are never written: the fit centres the subject
    // on the tile and sliding it sideways is a scene concern, not a viewer one.
    // The orbit centre is where the pivot SITS; the depth slide rides on top of it. Both are
    // zero for the ordinary framed subject, so this is identity for every existing page.
    this._pivot.position.set(
      this._orbitCentre.x,
      this._orbitCentre.y,
      this._orbitCentre.z + this._depthOffset + this._screenPlaneShift * s,
    );
    // Order 'XYZ' == R = Rx(pitch) · Ry(yaw), and the order is the whole point.
    //
    // Yaw must act in the subject's OWN frame (spin it on its axis); pitch must act in the
    // VIEWER's frame (tilt it toward or away from you), and stay screen-horizontal however far
    // the subject has been spun. Rx outermost gives exactly that: Ry never moves the Y axis, so
    // the subject's up-vector after the pair is Rx(pitch)·(0,1,0) — independent of yaw.
    //
    // 'YXZ' (R = Ry · Rx) was the bug: it applies pitch INSIDE the yawed frame, so the pitch
    // axis is itself yawed. At yaw 90° that axis has swung onto world Z and dragging up/down
    // rolls the subject instead of tilting it. Correct head-on, wrong the moment you turn it —
    // which is why it survived review and only showed up when two controls were combined.
    //
    // Roll (the two-hand twist) is about the VIEW axis, so it goes OUTSIDE both: 'ZXY' == R =
    // Rz(roll) · Rx(pitch) · Ry(yaw). At roll 0 that is the 'XYZ' product above, bit for bit.
    this._pivot.rotation.set((this._pitch * Math.PI) / 180, (this._yaw * Math.PI) / 180, (this._roll * Math.PI) / 180, 'ZXY');
  }

  /**
   * Size the drawing buffer. In 3D it is DOUBLE-WIDTH in device pixels, because
   * getViewport() splits canvas.width in half for the two eyes — the browser squashing that
   * 2:1 buffer into the 1:1 CSS box IS the side-by-side squeeze, and the weave un-squeezes it.
   * In mono it must stay 1:1 or the flat render is stretched.
   *
   * NON-DESTRUCTIVE (web#12). `setSize` writes `canvas.width`/`canvas.height` UNCONDITIONALLY,
   * and writing either one reallocates and CLEARS the drawing buffer even when the value does
   * not change. Since a ResizeObserver fires on plenty of things that leave the buffer's
   * dimensions exactly where they were (a sub-pixel reflow, a scrollbar appearing and going, a
   * sibling settling), the old unconditional call meant a black frame for every no-op. So:
   * compare first, and when it IS a real change, put the picture back before the frame commits.
   */
  _resize() {
    if (this._disposed) return;
    const box = this.canvas.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    this.viewerEase?.reset(); // a new window size moves every projection: not a viewer jump
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * this.renderScale;
    // Clamp to the device's GL limits BEFORE sizing (./inline3d-buffer-limit.js): a store past
    // MAX_TEXTURE_SIZE is silently clamped by the browser while getViewport() keeps splitting
    // canvas.width, which puts the eye boundary off-centre in the woven buffer.
    const c = clampEyeBuffer(
      Math.max(1, Math.round(box.width * dpr)),
      Math.max(1, Math.round(box.height * dpr)),
      glBufferLimits(this._gl()),
      { cols: this._mode === 'mono' ? 1 : 2 },
    );
    this._noteClamp(c);
    const bufW = c.bufW;
    const h = c.bufH;
    // Cheap and always correct to refresh, whether or not the backing store moves.
    this.monoCamera.aspect = box.width / box.height;
    this.monoCamera.updateProjectionMatrix();
    const el = this.renderer.domElement || this.canvas;
    if (el.width === bufW && el.height === h) {
      this._bufScale(); // observer fired, geometry didn't move; still name a browser-side clamp
      return;
    }
    this.renderer.setSize(bufW, h, false);
    this._bufScale(); // warns once if the browser clamped anyway
    this._repaintAfterResize();
  }

  /**
   * The renderScale actually in force: the request (`renderScale`) times the device-limit clamp
   * the last resize applied. Equal to renderScale wherever the store fits.
   */
  get effectiveRenderScale() {
    return this.renderScale * this._bufClamp;
  }

  _gl() {
    try {
      return this.renderer?.getContext?.() || null;
    } catch {
      return null;
    }
  }

  /** Record a resize's clamp; warn once per viewer the first time the device limit bites. */
  _noteClamp(c) {
    this._bufClamp = c.scale;
    if (c.clamped && !this._warnedBufClamp) {
      this._warnedBufClamp = true;
      console.warn(clampWarning(this.logTag, c, this.renderScale));
    }
  }

  /**
   * The drawing buffer's real size and its ratio to canvas.width/height (the space getViewport()
   * reports in). Identity unless the browser clamped a store the limit query did not predict;
   * warns once per viewer when it did.
   */
  _bufScale() {
    const el = this.renderer.domElement || this.canvas;
    const b = bufferScale(el, this._gl());
    if (b.mismatch && !this._warnedBufMismatch) {
      this._warnedBufMismatch = true;
      console.warn(mismatchWarning(this.logTag, el, b));
    }
    return b;
  }

  /** Damping + idle turntable. Called once per rendered frame, 3D or mono. */
  _tick() {
    const t = now();
    const dt = this._lastTick ? Math.min((t - this._lastTick) / 1000, MAX_DT_S) : 0;
    this._lastTick = t;

    if (this.idleSpin && !this._reduceMotion && t - this._lastInput > IDLE_DELAY_MS) {
      this._targetYaw += this.idleSpin * dt;
    }
    // Critically-damped-ish approach. Instant snapping reads as jitter on a head-tracked
    // display, where the viewer is already moving relative to the content.
    const k = dt > 0 ? 1 - Math.pow(DAMP_BASE, dt) : 1;
    this._yaw += (this._targetYaw - this._yaw) * k;
    this._pitch += (this._targetPitch - this._pitch) * k;
    if (this._roll !== this._targetRoll) this._roll += (this._targetRoll - this._roll) * k;
    // Zoom eases on the same curve. Multiplicatively, because zoom is a ratio: approaching 2x
    // linearly spends most of its time near the start and then lurches, while a ratio approach
    // covers equal PERCEPTUAL steps per frame.
    if (Math.abs(this._targetZoom - this._zoom) > 1e-4) {
      this._zoom *= Math.pow(this._targetZoom / this._zoom, k);
    } else {
      this._zoom = this._targetZoom;
    }
    this._easeFocus();
    this._applyTransform();
    this.onTick?.();
  }

  /**
   * Walk the live focus toward its target. A no-op — not even a vector compare — for every
   * viewer that never sets one.
   */
  _easeFocus() {
    if (this._focusSettled) return;
    const f = this._focus;
    const t = this._targetFocus;
    const dx = t.x - f.x;
    const dy = t.y - f.y;
    const dz = t.z - f.z;
    if (dx * dx + dy * dy + dz * dz < 1e-10) {
      f.x = t.x;
      f.y = t.y;
      f.z = t.z;
      this._focusSettled = true;
    } else {
      f.x += dx * FOCUS_EASE;
      f.y += dy * FOCUS_EASE;
      f.z += dz * FOCUS_EASE;
    }
    this._applyFocus();
    this.onFocusChange?.(f);
  }

  /** Write the current focus into the scene graph. */
  _applyFocus() {
    const f = this._focus;
    this._centering.position.set(-f.x, -f.y, -f.z);
    const c = this._orbitCentre;
    c.x = this._focusRecentres ? 0 : f.x;
    c.y = this._focusRecentres ? 0 : f.y;
    c.z = this._focusRecentres ? 0 : f.z;
  }

  _bindOrbit() {
    const el = this.canvas;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    this._onDown = (ev) => {
      dragging = true;
      lastX = ev.clientX;
      lastY = ev.clientY;
      this._lastInput = now();
      el.setPointerCapture?.(ev.pointerId);
    };
    this._onMove = (ev) => {
      if (!dragging) return;
      const box = el.getBoundingClientRect();
      // A full drag across the tile is a half turn — predictable regardless of tile size.
      //
      // BOTH axes must make the near face follow the cursor, and the signs are not symmetric.
      // Ry(+yaw) swings the near face toward +x (right), so yaw ADDS dx. Rx(+pitch) swings it
      // toward −y (down), so pitch must also ADD dy — subtracting it sends the face the wrong
      // way and reads as an inverted axis next to a correct one, which is worse than both being
      // inverted.
      this._targetYaw += ((ev.clientX - lastX) / Math.max(box.width, 1)) * DRAG_DEG_PER_TILE;
      this._targetPitch = clamp(
        this._targetPitch + ((ev.clientY - lastY) / Math.max(box.height, 1)) * DRAG_DEG_PER_TILE,
        this.pitchLimit[0],
        this.pitchLimit[1],
      );
      lastX = ev.clientX;
      lastY = ev.clientY;
      this._lastInput = now();
    };
    this._onUp = (ev) => {
      dragging = false;
      this._lastInput = now();
      el.releasePointerCapture?.(ev.pointerId);
    };
    this._onWheel = (ev) => {
      ev.preventDefault();
      // Scale by the delta's MAGNITUDE, not just its sign. The previous version applied a fixed
      // 8% step per event, which is roughly right for one mouse notch and badly wrong for a
      // trackpad: a two-finger flick emits dozens of small events, so an 8% step compounded per
      // event sent the subject to the clamp on a gesture the user read as gentle.
      //
      // deltaMode has to be normalised first or the same code means different things per browser:
      // Chrome reports pixels, Firefox reports LINES for a mouse wheel (deltaY 3, not 100), and
      // a page-mode device would otherwise be ~200x more sensitive than a trackpad.
      let px = ev.deltaY;
      if (ev.deltaMode === 1) px *= WHEEL_LINE_PX;
      else if (ev.deltaMode === 2) px *= WHEEL_PAGE_PX;
      // OS pointer acceleration can spike a single event past 500px. Clamping per event keeps one
      // hard flick from teleporting the subject while leaving the gesture's total travel intact,
      // since the events keep coming.
      px = clamp(px, -WHEEL_MAX_PX, WHEEL_MAX_PX);

      // exp() rather than a multiply-add: zoom is a ratio, so equal deltas should give equal
      // ratios in both directions. `1 + d` and `1 - d` are not inverses, and the asymmetry is
      // felt as zooming out being weaker than zooming in.
      this._targetZoom = clamp(this._targetZoom * Math.exp(-px * ZOOM_PER_PX), ZOOM_MIN, ZOOM_MAX);
      this._lastInput = now();
      // No _applyTransform() here: _tick() eases toward the target and applies it, which is what
      // makes a wheel notch glide instead of step.
    };

    el.style.touchAction = 'none'; // or the browser eats the drag as a scroll
    el.addEventListener('pointerdown', this._onDown);
    el.addEventListener('pointermove', this._onMove);
    el.addEventListener('pointerup', this._onUp);
    el.addEventListener('pointercancel', this._onUp);
    el.addEventListener('wheel', this._onWheel, { passive: false });
  }

  _unbindOrbit() {
    const el = this.canvas;
    if (!this._onDown) return;
    el.removeEventListener('pointerdown', this._onDown);
    el.removeEventListener('pointermove', this._onMove);
    el.removeEventListener('pointerup', this._onUp);
    el.removeEventListener('pointercancel', this._onUp);
    el.removeEventListener('wheel', this._onWheel);
  }
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
