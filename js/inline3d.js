// inline3d.js — the DisplayXR inline-3D SDK. Dependency-free.
//
// Turn any HTML <canvas> into a glasses-free-3D "window" on a DisplayXR display, inside an
// otherwise ordinary web page. One page, one WebXR session, MANY weaved windows — and any
// content:
//   • a still side-by-side (SBS) 3D photo          → wall.addImage(canvas, url)
//   • an SBS 3D video / movie                       → wall.addVideo(canvas, videoEl)
//   • a live-rendered stereo scene (three.js, WebGL) → wall.addScene(canvas, onFrame)
//
// The DisplayXR runtime batches every visible window into ONE weave call per frame, so a
// scrolling wall of many 3D windows stays cheap. This SDK keeps that easy: it owns the
// fiddly parts (the SBS buffer contract, correct feature-detection, the compositor-layer
// hint, and — for many windows — a lazy create/close lifecycle) so your page code is short.
//
// ── THE ONE CONTRACT ────────────────────────────────────────────────────────────────────
// A weaved window is a <canvas> whose BACKING BUFFER holds side-by-side stereo — the left
// eye in the left half, the right eye in the right half — while its on-screen CSS box is
// whatever shape you want the viewer to see. The weave un-squishes the two halves back onto
// the box. So a square 3D photo is a 2:1 buffer in a square box; a 16:9 3D movie is a 32:9
// buffer in a 16:9 box. addImage/addVideo maintain this for you; addScene hands you the two
// eye viewports and you render into them.
//
// On any non-DisplayXR browser (or a 2D monitor) createInline3D() resolves to
// { supported:false } and your page shows its normal 2D content — inline-3D is progressive
// enhancement, never a hard dependency.

// Undock lives in its own module (it is a page-level action, not a per-frame concern, and it
// works standalone on a browser with no inline-3D at all). Imported here for ONE reason: to hand
// it a resolver so its API-first path can find the live XRDisplayLayer behind an element. The
// dependency runs one way — inline3d-undock.js imports nothing — so there is no cycle, and the
// three entry points are re-exported below so a page has a single import site.
import { undock, undockAvailable, undockUrl, tileScreenRect, setUndockLayerResolver } from './inline3d-undock.js';
export { undock, undockAvailable, undockUrl, tileScreenRect };
import { setSessionViewerEase } from './inline3d-viewer-ease.js';
import { createInstallHint } from './inline3d-install-hint.js';
import { drawSamePicture } from './inline3d-same-picture.js';
import { isAndroid } from './inline3d-platform.js';
import { createFrameClock } from './inline3d-frame-clock.js';
// The tracking-acquisition ease, for pages that render their own addScene from the views.
export { ViewerEase, resolveViewerEaseOption, frameTrackingState, VIEWER_EASE_DEFAULT_MS } from './inline3d-viewer-ease.js';
export { DISPLAY_METRICS_DEFAULTS, displayMetricsFrom } from './inline3d-display-metrics.js';
import { displayMetricsFrom } from './inline3d-display-metrics.js';
// The depth budget: pure measurements (how deep is this scene, in % of the tile width) and the
// one-time rig warnings. Never a behaviour change — see ./inline3d-depth-budget.js.
export {
  DEPTH_EYE_SEPARATION_M,
  DEPTH_DEFAULT_VIEWER_M,
  disparityPct,
  cameraRigDisparityPct,
  depthBudgetFromBounds,
  comfortZone,
  comfortDepthFactor,
  backdropPlacement,
  cameraRigComfortFactor,
  withheldReasonHint,
} from './inline3d-depth-budget.js';
import { warnViewRigOnce, withheldReasonHint } from './inline3d-depth-budget.js';
import { noteCameraRigOrbit } from './inline3d-rig-hint.js';

// The eased 2D<->3D transition. A pure state machine (no DOM, no WebXR) ported from the native
// `dxr::ModeSwitch`, so the browser eases the disparity around a mode switch the same way — and in
// the same ORDER — as the native apps and the demos. See _requestRenderingModeEased.
// The device-limit clamp on a backing store (MAX_TEXTURE_SIZE & co.), shared with ./viewer,
// ./splat and ./model. Dependency-free.
import { probeBufferLimits, clampEyeBuffer, clampWarning, bufferScale, mismatchWarning } from './inline3d-buffer-limit.js';
// The same sizing, for an addScene page's own canvas.
export { sceneBufferSize } from './inline3d-buffer-limit.js';

import {
  ModeSwitch,
  MODE_SWITCH_DEFAULT_DURATION_MS,
  MODE_SWITCH_DEFAULT_EASING,
  MODE_SWITCH_EASINGS,
  normaliseModeSwitchEasing,
} from './inline3d-mode-switch.js';

// The document's single live manager. The browser's per-frame element-rect report is a
// WHOLE-WIDGET setter — each live session pushes the complete list of rects to weave — so two
// managers in one document overwrite each other frame by frame and neither one's tiles hold
// still. Tracked here only to warn: sequential sessions (a route change that closes one
// manager and opens the next) are legitimate and the common case, so nothing is refused.
let liveManager = null;

// How the undock helper's API-first path finds the layer behind an element. Registered here
// because only this module knows the canvas -> window -> layer map; the helper stays importable
// on its own (with no resolver, every call takes the protocol fallback).
setUndockLayerResolver((el) => {
  const m = liveManager;
  if (!m || !m._running || !el) return null;
  // The canvas itself, then a woven canvas INSIDE the element (a card wrapping its tile), then
  // the element sitting inside a window's own container (a button in the tile's box). Anything
  // further away is not this window's rect and takes the fallback.
  // The session rides along: the viewer's exit is the XRSession's `undockend` event.
  const hit = (win) => ({ layer: win.layer, session: m.session });
  for (const win of m._windows.values()) if (win.canvas === el && win.layer) return hit(win);
  for (const win of m._windows.values()) {
    if (win.layer && typeof el.contains === 'function' && el.contains(win.canvas)) return hit(win);
  }
  for (const win of m._windows.values()) {
    const box = win.canvas.parentElement;
    if (win.layer && box && typeof box.contains === 'function' && box.contains(el)) return hit(win);
  }
  return null;
});

const hasWebXR = () => typeof navigator !== 'undefined' && !!navigator.xr;
const hasLayer = () =>
  typeof window !== 'undefined' && typeof window.XRDisplayLayer === 'function';
// Overlay exclusion (browser#18): 2D DOM painted OVER a weaved window (hover plates,
// badges) would otherwise be woven along with the content and come out garbled. Browsers
// with XRDisplayLayer.excludeElement punch a per-pixel 2D hole in the weave there
// (final = M·weave + (1−M)·2D, M=0 inside the overlay rect). Older browsers: silent
// no-op — the page still works, the overlay just weaves like before.
const hasExclusion = () =>
  hasLayer() && 'excludeElement' in window.XRDisplayLayer.prototype;
// View rigs (XR_DXR_view_rig, browser-side `XRDisplayLayer.setViewRig`). The browser has always
// chained a rig descriptor onto its per-frame xrLocateViews — a DISPLAY rig with an identity
// pose whose only knob was `virtualDisplayHeight`. setViewRig opens the whole descriptor: a
// posed display rig, or a CAMERA rig that puts the app's own camera in the runtime's hands.
//
// The capability signal is the METHOD's presence, and that is deliberate: a Blink IDL attribute
// getter throws `Illegal invocation` when read off the prototype (the trap documented at length
// under occlusionByDrawOrder below), so an attribute would be undetectable on exactly the
// browser that has it. `'setViewRig' in prototype` calls nothing and is safe.
const hasViewRig = () => {
  if (!hasLayer()) return false;
  try {
    return 'setViewRig' in window.XRDisplayLayer.prototype;
  } catch {
    return false; // a prototype that refuses to be probed is not a capability
  }
};
// Viewer-independent content (runtime XR_DXR_display_info v25, `XrViewLocateFixedViewerDXR`). A
// window whose picture is the same wherever the viewer stands — a stereo photo, a side-by-side
// video — DECLARES so with `XRDisplayLayer.setViewerIndependent(true)` (or the init member). The
// browser then locates for the display's nominal viewer while everything its foreground tab shows
// is viewer-independent, so a viewer-tracking provider (a webcam tracker on a display that does
// not track by itself) is never started just to play a movie. Advisory: it changes no pixel the
// SDK paints, and a 3D scene stays head-tracked. Probed as a METHOD for the setViewRig reason.
const hasViewerIndependent = () => {
  if (!hasLayer()) return false;
  try {
    return 'setViewerIndependent' in window.XRDisplayLayer.prototype;
  } catch {
    return false;
  }
};
// Display modes —the display's own capabilities, and the one thing a page can ask it to
// change. Three methods, all on XRDisplayLayer, all promise-returning:
//
//   getDisplayInfo()          the panel: physical size, pixel size, the view scale it
//                             RECOMMENDS. Null on a machine with no glasses-free display.
//   getRenderingModes()       every mode the runtime can put the panel in — view count, tile
//                             grid, per-view pixels, whether it is a hardware-3D mode, which
//                             one is active, and whether the browser may request it.
//   requestRenderingMode(i)   switch the panel to mode i. The browser renders exactly TWO
//                             views, so a mode with viewCount > 2 is listed and refused; a
//                             ONE-view mode IS requestable and is how a page goes flat.
//
// THE HARDWARE DISPLAY STATE (2D/3D) IS NOT A SEPARATE CONTROL, and that is the whole shape of
// this API. It is a CONSEQUENCE of the active rendering mode: request a one-view mode and the
// browser puts the panel in its 2D state and reports that mode active (the runtime carries on
// weaving the same fixed two-view atlas); request the two-view mode and the panel goes back to
// 3D. The transition arrives as `hardwaredisplaystatechange`. There is deliberately NO
// page-facing request for the hardware state on its own: a page that could move the panel flat
// while still submitting stereo would be showing the woven atlas flat, which is a blurry double
// image rather than 2D. Tying the two together makes that state unreachable.
//
// Probed the same way as setViewRig, and for the same reason: these are METHODS, so reading
// them off the prototype is a plain data-property read that calls nothing (an IDL *attribute*
// getter would throw `Illegal invocation` on the very browser that has it). All three are
// required — a browser with a partial set is a browser mid-implementation, and treating it as
// supported would hand a page a `requestRenderingMode is not a function` at the worst moment.
const DISPLAY_MODE_METHODS = ['getDisplayInfo', 'getRenderingModes', 'requestRenderingMode'];

// The two display events, fired on the XRSession rather than the layer — so a page hears about a
// mode or hardware-state change even while its tile's layer is closed (lazy mode), and one
// subscription covers every window in the document.
const DISPLAY_EVENTS = ['renderingmodechange', 'hardwaredisplaystatechange'];
// TRACKING STATE — is anyone in the display's 3D zone right now?
//
// `session.trackingState` is a DOMString ('tracking' | 'searching' | 'unknown', filled in on every
// frame) and `trackingstatechange` is a PLAIN Event with no payload, so the state is always READ
// off the session and never parsed out of the event. It comes from the DisplayXR runtime, which
// may hand the decision to the vendor plug-in (DisplayXR Browser patch 0195).
//
// 'searching' means the runtime's derived isTracking went false: nobody is in the display's
// supported 3D zone, or the display is in an untracked / 2D mode. It does NOT necessarily mean the
// tracker lost a face that is still there, and a page must not word its UI as if it did.
//
// An older browser has NEITHER the attribute NOR the event. That is not warning-worthy — it is
// every release up to and including 1.0.5 — so the SDK reports 'unknown', silently, and every
// consumer of this surface treats 'unknown' as "no opinion".
const TRACKING_EVENT = 'trackingstatechange';
const TRACKING_STATES = ['unknown', 'tracking', 'searching'];
// Everything on()/off() accept. `onDisplayModeChange` deliberately still fans out over
// DISPLAY_EVENTS alone: pages pass it one callback shaped for a mode event.
// LIFT (2D→3D CONVERSION) STATE. The browser converts a <video>/<img> in place while it carries
// `dxr-lift` ('auto' while live, 'off' while the explore view owns its pixels) — whether the user
// asked (the browser's Convert to 3D, its conversion key) or the page did (lift()). The SDK watches
// that attribute and reports each change as `liftchange` `{type, element, on, state}`. Read-only:
// the page hears what the user chose and adapts its UI; it cannot veto it.
const LIFT_EVENT = 'liftchange';
const LIFT_ATTR = 'dxr-lift';
// USER DEPTH. `wall.setDepthScale(k)`: one multiplier on every rendered scene's stereo, on top of
// what the page authored (./inline3d-depth-control.js is the ready-made UI over it). Reported when
// the scale changes and when it starts or stops having something to act on.
const DEPTH_SCALE_EVENT = 'depthscalechange';
const MANAGER_EVENTS = [...DISPLAY_EVENTS, TRACKING_EVENT, LIFT_EVENT, DEPTH_SCALE_EVENT];

// While any window of any manager is registered, `<html data-inline3d-weaving>` tells the
// browser's built-in conversion that this page weaves its own 3D: its media is ranked after
// other candidates and converting it logs a warning (a hint, never a block — tools/lift-builtin).
const WEAVING_ATTR = 'data-inline3d-weaving';
let weavingWindows = 0;
function markWeaving(delta) {
  weavingWindows = Math.max(0, weavingWindows + delta);
  const html = typeof document !== 'undefined' && document.documentElement;
  if (!html || !html.setAttribute) return;
  try {
    if (weavingWindows > 0) html.setAttribute(WEAVING_ATTR, '');
    else html.removeAttribute(WEAVING_ATTR);
  } catch {
    /* a document that refuses attributes: the hint is advisory */
  }
}
/** This session's tracking state, or null when the browser does not expose one at all. */
function readTrackingState(session) {
  try {
    const v = session ? session.trackingState : undefined;
    return TRACKING_STATES.includes(v) ? v : null;
  } catch {
    return null; // an attribute that refuses to be read is not a capability
  }
}
const hasDisplayModes = () => {
  if (!hasLayer()) return false;
  try {
    const proto = window.XRDisplayLayer.prototype;
    return DISPLAY_MODE_METHODS.every((m) => typeof proto[m] === 'function');
  } catch {
    return false; // a prototype that refuses to be probed is not a capability
  }
};
// Undock (XRDisplayLayer.undock / getUndockCapabilities) — lifting this window's asset out of
// the page into a floating native viewer over the desktop. Same METHOD probe, same reason. The
// helper in ./inline3d-undock.js falls back to the `displayxr-view:` OS protocol where this is
// absent, so a page never has to branch on it; what it IS good for is deciding whether to show
// an "undock" affordance at all (see `wall.undock`).
const hasUndock = () => {
  if (!hasLayer()) return false;
  try {
    return typeof window.XRDisplayLayer.prototype.undock === 'function';
  } catch {
    return false;
  }
};
// ── draw-order occlusion (browser Phase 2, browser patches 0063/0064) ─────────────────────
//
// The browser composites ANY 2D content over a woven tile per-pixel BY DRAW ORDER — headers,
// badges, dropdowns, translucent scrims, even a full-tile plate — with nothing declared by the
// page. Every exclusion mechanism in this file (auto-chrome, page-global overlays,
// data-inline3d-overlay, handle.exclude) exists only to fake that on browsers without it, so
// where it is on, all of it stands down.
//
// DETECTION IS A CAPABILITY READ, NEVER A VERSION. `excludeElement` is still fully present on a
// Phase-2 browser (the browser change is viz-side; it touches no Blink file, and the declarations
// are collected as before and simply have no effect downstream), so `hasExclusion()` cannot tell
// the generations apart — and a UA/version gate is worthless for a page that pins an SDK for
// years. The signal is a capability flag the browser exposes; ABSENT today, so this reads false
// on everything currently shipping and the legacy path below runs unchanged.
//
// TWO THINGS THE FLAG'S SHAPE HAS TO RESPECT, both learned the hard way:
//  1. NEVER read the value off `XRDisplayLayer.prototype`. A Blink IDL attribute getter throws
//     `TypeError: Illegal invocation` when its receiver is the prototype instead of an instance,
//     so the "obvious" probe `!!XRDisplayLayer.prototype.occlusionByDrawOrder` would THROW on
//     precisely the browser it is meant to detect. `'x' in prototype` is safe (no getter call)
//     but reports only presence.
//  2. Presence is not the answer. The browser's split is switch-gated
//     (`--inline-3d-occlusion`, off by default until it becomes the default), so a build that
//     HAS the attribute can still legitimately report false, and the truth is process-wide
//     rather than per-layer.
// Hence the shape asked of the browser: a STATIC readonly boolean on the interface object,
// `XRDisplayLayer.occlusionByDrawOrder` — process-wide like the switch it reflects, readable
// with no session and no layer (a page decides its DOM before it ever creates one), and immune
// to (1) because there is no prototype receiver involved. Should the flag instead land as a
// per-instance attribute, sampleDrawOrderOcclusion() below picks it up off the first live layer.
let drawOrderOcclusion = null; // null = not decided yet for this document
function hasDrawOrderOcclusion() {
  if (drawOrderOcclusion !== null) return drawOrderOcclusion;
  if (!hasLayer()) return false;
  try {
    const v = window.XRDisplayLayer.occlusionByDrawOrder;
    if (typeof v === 'boolean') return (drawOrderOcclusion = v); // static flag: authoritative
  } catch {
    /* a capability flag that throws is no capability — fall through to the instance path */
  }
  return false; // undecided reads as false: the legacy path is the safe default
}

/**
 * Per-instance fallback: read the flag off a real layer, once, if that is the shape it landed
 * in. Presence is probed on the prototype with `in` (safe) and the VALUE is read from the
 * instance (the only legal receiver). Returns the decided value, or null if the browser exposes
 * no flag at all — in which case nothing is cached and the legacy path stays on.
 */
function sampleDrawOrderOcclusion(layer) {
  if (drawOrderOcclusion !== null) return drawOrderOcclusion;
  if (!layer || !hasLayer()) return null;
  if (!('occlusionByDrawOrder' in window.XRDisplayLayer.prototype)) return null;
  try {
    return (drawOrderOcclusion = !!layer.occlusionByDrawOrder);
  } catch {
    return null;
  }
}

// The "you don't need this any more" notice, at most once per document: the legacy calls stay
// live API (they must, so one page runs on both generations), so this is not a warning — it is
// the one line that stops an author debugging an exclusion that is correctly doing nothing.
let notedAutomaticOcclusion = false;
function noteAutomaticOcclusion() {
  if (notedAutomaticOcclusion) return;
  notedAutomaticOcclusion = true;
  console.info(
    '[inline3d] This browser composites 2D over woven 3D automatically, per-pixel by draw ' +
      'order — overlay exclusion is obsolete here, so exclude()/addGlobalOverlay()/' +
      'data-inline3d-overlay/autoChrome are accepted and ignored. Your 2D chrome already ' +
      'occludes the tiles correctly. The calls are harmless (keep them if you also ship to ' +
      'older DisplayXR Browsers); gate on inline3dOcclusionByDrawOrder() to drop them.'
  );
}

/**
 * Cheap, synchronous "can this browser even attempt inline-3D?" gate — true only in the
 * DisplayXR Browser with the feature enabled. Use it to decide page UI up front.
 *
 * It deliberately does NOT call navigator.xr.isSessionSupported('inline-3d'): that is an
 * async round-trip to the OS weave service which resolves FALSE if it runs before the
 * service has bound (typically at page load), a false-negative that silently drops you to
 * 2D. The authoritative signal is whether createInline3D() actually acquires a session.
 */
export function inline3DAvailable() {
  return hasWebXR() && hasLayer();
}

/**
 * Opt-in "View in 3D" chip for the 2D fallback (./inline3d-install-hint.js). Shown only where
 * inline3DAvailable() is false — never inside the DisplayXR Browser — and only until the visitor
 * closes it. Never shown by default.
 */
export function installHint(opts = {}) {
  return createInstallHint(opts, inline3DAvailable);
}

/**
 * True when 2D painted ON a woven tile (hover plate, badge, sticky header) composites as
 * crisp 2D over the woven 3D instead of being woven — by declaration (browser#18 overlay
 * exclusion) or, on a newer browser, automatically. Use it to choose the on-image overlay
 * path when available and a weave-safe fallback (e.g. a caption band below the tile)
 * otherwise. That question has the same answer on both generations, so this stays true on a
 * draw-order-occlusion browser; ask inline3dOcclusionByDrawOrder() when you need to know
 * WHICH mechanism you are on. Implies inline3DAvailable(). Sync + cheap.
 */
export function inline3dOverlaySupported() {
  return hasExclusion() || hasDrawOrderOcclusion();
}

/**
 * True when the browser occludes woven tiles with 2D content AUTOMATICALLY — any 2D that
 * paints over a tile (header, badge, dropdown, translucent scrim) composites per-pixel by
 * draw order, with nothing declared. When true, this SDK's exclusion machinery is off:
 * `autoChrome` does not scan, `data-inline3d-overlay` is not watched, and
 * `exclude()`/`addGlobalOverlay()` are accepted (so one page runs on both generations) but do
 * nothing — including the `will-change` promotion they used to force on your elements.
 *
 * Pages need not branch on this at all: the legacy calls are harmless where it is true, and
 * still required where it is false. Branch only to skip work of your own — a `data-` attribute
 * you would otherwise maintain, a full-tile plate the legacy path has to refuse, or a
 * near-solid background you only keep because a translucent bar used to be risky.
 *
 * Sync + cheap. Reads a readonly capability flag on `XRDisplayLayer`, never a version or UA
 * string; false on every browser that has not exposed the flag, which is the safe answer (the
 * SDK then runs the legacy exclusion path, which is what such a browser needs).
 *
 * One caveat if the flag lands as a per-layer attribute rather than the static one this SDK asks
 * for: it can only be read once a layer exists, so a call made before the first window activates
 * answers false and the same call answers true a frame later. Nothing in the SDK depends on the
 * early answer, but a page that wants to branch its DOM up front should re-check (or just leave
 * the legacy calls in — they are harmless).
 */
export function inline3dOcclusionByDrawOrder() {
  return hasDrawOrderOcclusion();
}

/**
 * True when this browser accepts a full VIEW RIG descriptor — `handle.setViewRig(rig)` and
 * `addScene`'s `viewRig` option, i.e. a posed display rig or a camera rig, instead of only the
 * scalar `virtualDisplayHeight`. Sync + cheap; implies {@link inline3DAvailable}.
 *
 * Reads a capability (the presence of `XRDisplayLayer.prototype.setViewRig`), never a version or
 * UA string. False on every browser that predates the rig API — where `virtualDisplayHeight`
 * still works, which is why a page needs to branch on this only if a camera rig is load-bearing
 * for it: `setViewRig` no-ops loudly-once rather than throwing, so a page that just wants the
 * extra control when it is there can call it unconditionally.
 */
export function inline3dViewRigSupported() {
  return inline3DAvailable() && hasViewRig();
}

/**
 * True when this browser takes the VIEWER-INDEPENDENT declaration — `addImage` / `addVideo` /
 * `addScene`'s `viewerIndependent` option and `handle.setViewerIndependent()` reach the browser,
 * which then asks the runtime for fixed (nominal-viewer) views instead of tracked ones while
 * everything on screen is viewer-independent. Sync + cheap; implies {@link inline3DAvailable}.
 *
 * Reads a capability (the presence of `XRDisplayLayer.prototype.setViewerIndependent`). A page
 * never needs to branch on it: the declaration is advisory, stored either way, and on an older
 * browser simply not sent — the window weaves exactly as before.
 */
export function inline3dViewerIndependentSupported() {
  return inline3DAvailable() && hasViewerIndependent();
}

/**
 * True when this browser exposes the DISPLAY-MODE API — `getDisplayInfo()`,
 * `getRenderingModes()` and `requestRenderingMode()` on the tile handle, i.e. the page can read
 * what the panel is and ask it to change. Sync + cheap; implies {@link inline3DAvailable}.
 *
 * Reads a capability (the presence of all three methods on `XRDisplayLayer.prototype`), never a
 * version or UA string, and demands ALL THREE: a browser shipping half the set is one mid-
 * implementation, and calling it supported would surface as a `not a function` inside a click
 * handler rather than as a feature that is simply absent.
 *
 * Everything the API drives is optional enhancement — the window weaves identically without it —
 * so a page needs this only to decide whether to SHOW display controls. The handle methods
 * themselves reject with a clear Error rather than throwing at import or create time.
 */
export function inline3dDisplayModesSupported() {
  return inline3DAvailable() && hasDisplayModes();
}

/**
 * True when this browser can UNDOCK a window's asset into a floating native viewer through
 * `XRDisplayLayer.undock()` — i.e. without the `displayxr-view:` protocol prompt the fallback
 * path needs. Sync + cheap; implies {@link inline3DAvailable}.
 *
 * A page does not have to branch on this to undock (the helper falls back on its own); it is the
 * probe for whether `wall.undock` carries capabilities, and for a UI that wants to say WHICH
 * asset kinds this build can float.
 */
export function inline3dUndockSupported() {
  return inline3DAvailable() && hasUndock();
}

// The rig `virtualDisplayHeight` is shorthand for: a display rig, identity pose, all factors 1.
// Written out here because the automatic 1-view collapse has to be able to say "the default rig,
// but flat", and there is no way to express that as a scalar — the whole descriptor has to be sent.
function defaultDisplayRig(win) {
  return {
    type: 'display',
    position: { x: 0, y: 0, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    virtualDisplayHeight: win.virtualDisplayHeight > 0 ? win.virtualDisplayHeight : 0.24,
    ipdFactor: 1,
    parallaxFactor: 1,
    perspectiveFactor: 1,
  };
}

// The page's rig with the stereo dialled DOWN by `factor`: eye separation and head-tracking
// response scaled together, so `factor` 0 renders both eyes from the SAME place (the woven atlas
// carries one image twice) and `factor` 1 is exactly what the page asked for. Everything between
// is the eased 2D<->3D transition (see ModeSwitch) — which is why this is a scale and not a
// boolean: a flat panel and a full-disparity one are the two ENDS of one continuum.
//
// A COPY, never a mutation. A page driving a rig per frame reuses one descriptor object
// (cameraRigFromCamera's `out`), so scaling the factors in place would write the flattening into
// the page's own state and it would never come back — the restore would restore 0.
//
// An unset factor is the runtime's default of 1, so it scales like an explicit 1 rather than
// staying absent: a rig that says nothing about disparity still goes flat.
function scaledRig(rig, factor) {
  const ipd = Number.isFinite(rig.ipdFactor) ? rig.ipdFactor : 1;
  const parallax = Number.isFinite(rig.parallaxFactor) ? rig.parallaxFactor : 1;
  return { ...rig, ipdFactor: ipd * factor, parallaxFactor: parallax * factor };
}

// Which windows `wall.setDepthScale()` reaches: scenes the page renders from the session's views. A
// photo's or a video's disparity is in its pixels (blending the two eyes toward each other, as the
// 180 ms 2D<->3D ramp does, would ghost if it were held), and a scene declared viewer-independent
// draws a fixed pair for the same reason.
const takesDepthScale = (win) => win.kind === 'scene' && !win.viewerIndependent;

// How often the fallback tick advances a transition when session frames are NOT arriving (a
// background tab, every tile scrolled away). Roughly one 60 Hz frame — the ramp is time-based, so
// this is a floor on smoothness, never on duration.
const MODE_SWITCH_TICK_MS = 16;

// Wall clock for the transition ramp, in ms. Read through the global on every call (never
// captured) so a test can install its own clock, and so a page that runs before `performance`
// exists still gets a monotonic-enough source. Frame COUNTS are deliberately not used: the ramp
// has to take the same time at 30 fps and at 144 fps.
function nowMs() {
  return typeof performance !== 'undefined' && performance && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

// First-woven hold (web#36 follow-up): how long after a window's layer is constructed the SDK
// assumes the browser MAY still be failing to join the canvas, and therefore still showing the
// page's own raster of it — the raw side-by-side pair. The browser measures that window at
// 0.4–1.2 s for a canvas that is fresh to its compositor (a same-document navigation creates
// one); this is its upper bound. Nothing the page can observe today says when the join actually
// landed (docs/proposals/layer-joined-signal.md), so `handle.firstWoven` is this timer, not a
// report. Per-window override: `firstWovenHoldMs` on any add*() call.
const FIRST_WOVEN_HOLD_MS = 1200;

// The browser's own join report (DisplayXR Browser PR #258, Windows, behind a feature flag):
// `XRDisplayLayer.wovenState` — 'pending' (no presented frame has reported this layer yet: from
// construction, again after close(), and whenever the reply does not list it), 'woven' (the
// latest swapped frame put this layer's rect into the weave) or 'withheld' (with a why-token in
// `withheldReason`: no-quad / no-identity / no-join / cross-pass:mono / cross-pass:mono(cover,2:1)
// / resolve-dropped). It is a per-frame LEVEL, nothing latched, read off the GetLatestViews reply,
// and the layer is not an EventTarget — so polling it once per session frame is the whole API.
//
// Where it exists, firstWoven/rewoven settle on it (`confirmed: true`) instead of on the hold.
// Where it does not (mac, Linux, Android, and every Windows build without the patch: the
// attribute is deliberately absent there, so `in` on the prototype is an honest feature test)
// the hold below is used exactly as before.
const WOVEN_STATES = new Set(['pending', 'woven', 'withheld']);
// The report trails the join by 1-3 renderer frames. After a rect change that never reads
// anything but 'woven' (a move the browser rejoins without a gap), a 'woven' read only means the
// NEW rect once this many session frames have passed since the change was seen; before that it
// can still be the old rect's.
const WOVEN_STATE_LAG_FRAMES = 3;

// The display calls that wait for a layer's first frame (see Inline3D._layerCall). All three
// answer from the browser's weave session, which only exists once a layer has delivered a frame:
// before that getDisplayInfo() is null, getRenderingModes() is [] and requestRenderingMode() is
// `false` ("not forwarded").
const LAYER_CALLS_AFTER_FIRST_FRAME = new Set(['getDisplayInfo', 'getRenderingModes', 'requestRenderingMode']);
// The two READS among them. A read that comes back null / empty before the cap is not an answer
// yet (the weave session can lag the release signal by a few frames): it is asked again on the
// next release signal. requestRenderingMode resolves void, so it is forwarded once, not retried.
const LAYER_READS_RETRIED_WHEN_EMPTY = new Set(['getDisplayInfo', 'getRenderingModes']);

/** A display read's "nothing yet" shape: null / undefined, or an empty list. */
function isEmptyLayerAnswer(r) {
  return r === null || r === undefined || (Array.isArray(r) && r.length === 0);
}

/** Does this browser build report `XRDisplayLayer.wovenState`? Feature-tested on the prototype. */
function hasWovenState() {
  try {
    const L = typeof XRDisplayLayer === 'function' ? XRDisplayLayer : null;
    return !!(L && L.prototype && 'wovenState' in L.prototype);
  } catch {
    return false;
  }
}

/** This layer's woven state, or null when the read fails or returns something not in the contract. */
function readWovenState(layer) {
  try {
    const s = layer ? layer.wovenState : null;
    return WOVEN_STATES.has(s) ? s : null;
  } catch {
    return null;
  }
}

/** The why-token while 'withheld', else null. */
function readWithheldReason(layer) {
  try {
    const r = layer ? layer.withheldReason : null;
    return typeof r === 'string' && r ? r : null;
  } catch {
    return null;
  }
}

// The easing option, validated here rather than in the state machine: the sequencer falls back
// silently (it has no opinion about a caller's config), but a typo in `createInline3D` is worth
// exactly one warning — a page that asked for 'ease-in-out' and got smoothstep should know.
let notedModeSwitchEasing = false;
function resolveModeSwitchEasing(easing) {
  if (easing === undefined || easing === null) return MODE_SWITCH_DEFAULT_EASING;
  const known = normaliseModeSwitchEasing(easing);
  if (known) return known;
  if (!notedModeSwitchEasing) {
    notedModeSwitchEasing = true;
    console.warn(
      `[inline3d] createInline3D({ modeSwitch: { easing: ${JSON.stringify(easing)} } }) is not a ` +
        `curve this SDK knows (${MODE_SWITCH_EASINGS.join(' / ')}); using ` +
        `'${MODE_SWITCH_DEFAULT_EASING}'.`
    );
  }
  return MODE_SWITCH_DEFAULT_EASING;
}

// Why the SDK collapses the rig behind the page's back, said once, where the code is.
let notedAutoCollapse = false;
function noteAutoCollapse() {
  if (notedAutoCollapse) return;
  notedAutoCollapse = true;
  console.info(
    '[inline3d] The active rendering mode is 1-view, so this SDK has zeroed every window rig ' +
      '(ipdFactor/parallaxFactor -> 0) — both eyes now render from one place. The runtime keeps ' +
      'weaving the same two-view atlas whatever the page submits, so leaving stereo in it would ' +
      'put two slightly different images on a flat panel, i.e. a blurry double image instead of ' +
      '2D. Your rendering is unchanged; the flattening is a copy applied on the way to the layer ' +
      'and it is undone the moment a 2-view mode goes active again.'
  );
}

// ── reading the two display events ──────────────────────────────────────────────────────
//
// The payload is read DEFENSIVELY, in the shape the 0128-era handling already established: an
// event's own `detail` when it carries one, and otherwise the event object itself. A browser
// mid-implementation carried nothing at all and the state had to be read back — which still
// works, because an unreadable payload leaves the value unknown and the mode list answers it.
// `!== undefined` rather than `in`: a CustomEvent always HAS a `detail` property, and a null one
// is not a payload.
function eventDetail(e) {
  return e && e.detail !== undefined && e.detail !== null ? e.detail : undefined;
}
function eventPayloads(e) {
  const d = eventDetail(e);
  return d !== undefined ? [d, e] : [e];
}
/** The new active mode index an event carries — a bare number, `.modeIndex`, or `.mode`. -1 = not stated. */
function eventModeIndex(e) {
  for (const src of eventPayloads(e)) {
    if (typeof src === 'number' && Number.isFinite(src)) return src;
    if (src && typeof src === 'object') {
      const v = src.modeIndex !== undefined ? src.modeIndex : src.mode;
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
  }
  return -1;
}
/** The hardware display state an event carries — a bare '2d'/'3d' or `.state`. null = not stated. */
function eventHardwareState(e) {
  for (const src of eventPayloads(e)) {
    if (src === '2d' || src === '3d') return src;
    if (src && typeof src === 'object') {
      const v = src.state !== undefined ? src.state : src.hardwareDisplayState;
      if (v === '2d' || v === '3d') return v;
    }
  }
  return null;
}

// One-shot notices about view rigs. Both are per-document, and both describe a situation that is
// identical on every frame — so warning per call would bury the page's own logs in a rAF loop.
let notedNoViewRig = false;
function noteNoViewRig() {
  if (notedNoViewRig) return;
  notedNoViewRig = true;
  console.warn(
    '[inline3d] This browser has no XRDisplayLayer.setViewRig, so the view rig was ignored ' +
      '(the window still weaves — the runtime keeps the default display rig, scaled by ' +
      "virtualDisplayHeight). Gate on inline3dViewRigSupported() if your page's framing " +
      'depends on the rig; further calls are silent.'
  );
}

let notedRigWinsOverHeight = false;
function noteRigWinsOverHeight() {
  if (notedRigWinsOverHeight) return;
  notedRigWinsOverHeight = true;
  console.warn(
    '[inline3d] addScene got BOTH viewRig and virtualDisplayHeight; on a browser with rig ' +
      'support the rig wins and the height is dropped. They describe the same slot — ' +
      'virtualDisplayHeight is shorthand for exactly one rig (display, identity pose, all ' +
      'factors 1) — so there is no merge. This is only worth passing as a PAIR deliberately: ' +
      'the height is what a browser without setViewRig will use, so a camera-rig scene can ' +
      'name its own fallback framing. Otherwise say it once, inside the rig.'
  );
}

/**
 * Open the page's inline-3D session and return a manager you add windows to.
 *
 * @param {object} [opts]
 * @param {string} [opts.referenceSpace='viewer']  WebXR reference space for the eye poses.
 * @param {boolean} [opts.lazy=true]  Create each window's weave layer only while it is
 *        (near-)visible and close it when it scrolls away — so a long wall only pays for
 *        what's on screen. Set false for a single always-on element.
 * @param {string} [opts.rootMargin='50% 0px']  IntersectionObserver margin for lazy mode;
 *        the default pre-arms a window half a viewport early so a fast scroll never shows a
 *        raw (un-woven) frame.
 * @param {boolean} [opts.autoChrome=true]  Auto-exclude page chrome: sticky/fixed elements
 *        near the top of the DOM (headers, toolbars) are registered as page-global overlays
 *        automatically — the bar itself plus its text/replaced descendants — so woven
 *        windows scroll UNDER the chrome without any per-app wiring. Opt an element (and
 *        its subtree) out with `data-inline3d-no-overlay`; set false to manage chrome
 *        exclusively via addGlobalOverlay()/data-inline3d-overlay. Ignored (nothing is
 *        scanned, no `will-change` is set on your DOM) on a browser with draw-order
 *        occlusion, where chrome occludes tiles by itself.
 * @param {object} [opts.modeSwitch]  The EASED 2D<->3D transition, on by default.
 *        `{ durationMs=180, easing='smoothstep'|'linear'|'easeoutcubic', enabled=true }` — the
 *        same defaults the native DisplayXR apps configure. Instead of snapping the stereo rig
 *        the moment the panel's mode changes, a page-initiated switch ramps every window's
 *        `ipdFactor`/`parallaxFactor` between 0 and what the page asked for, in the order that
 *        looks right: going FLAT ramps the disparity out first and only then asks the panel to
 *        switch, and coming BACK asks first and eases the disparity in once the panel reports
 *        3D. `enabled:false` restores the plain snap. It is aesthetic policy only — the runtime
 *        keeps the eye set coherent either way — and a mode change the page did NOT request
 *        (another tab, the shell, a panel opening flat) always snaps, because there is nothing
 *        to ramp from. Read the live state on `wall.modeSwitch`.
 * @param {'none'|'mono'} [opts.untrackedFallback='none']  What the SDK does to the image and video
 *        windows it owns the pixels of while NOBODY IS TRACKED (`wall.trackingState ===
 *        'searching'`). WHOSE JOB THIS IS depends on the display's eye-tracking mode (runtime
 *        spec docs/specs/vendor/eye-tracking-modes.md). MANAGED — the default, and Leia's — the
 *        vendor owns tracking loss: it eases the eyes together and only reports 'searching' once
 *        the display is already 2D, so leave this at `'none'` (a flatten here would be a second
 *        transition). MANUAL — the vendor does nothing and the app handles it: set `'mono'`.
 *        `'none'` (default) changes nothing. `'mono'` eases each image/video window to its LEFT
 *        EYE IN BOTH HALVES of its side-by-side buffer on 'searching' (still a valid pair for the
 *        layer; no buffer reallocation) and back on 'tracking', over the mode switch's duration;
 *        'unknown' leaves it where it is. Scene windows are never touched: the page owns those
 *        pixels — listen for `trackingstatechange` and do the same for a scene.
 * @param {boolean|{enabled?:boolean,durationMs?:number,easing?:string}} [opts.viewerEase]  The
 *        default, for every SDK renderer drawing through this session (`./viewer`'s SceneViewer,
 *        `./splat`, `./model`, both engines), of the TRACKING EASE: when a viewer is acquired
 *        (the views jump from the runtime's nominal viewer to the tracked eyes) or lost, the eye
 *        views glide from where they were drawn to the new ones over `durationMs` (300) on
 *        `easing` ('smoothstep' | 'linear' | 'easeOutCubic') instead of snapping in one frame.
 *        On by default; `false` restores the snap. A renderer's own `viewerEase` option
 *        overrides this. A page rendering its own addScene uses the exported `ViewerEase`.
 * @returns {Promise<Inline3D | {supported:false, trackingState:'unknown', close():void, error?:Error}>} the
 *        manager, which also carries
 *        the display API (`getDisplayInfo` / `getRenderingModes` / `requestRenderingMode` /
 *        `setStereoEnabled`, `on`/`off`) and `undock` — `{model, splat}` on a browser with
 *        `XRDisplayLayer.undock`, `null` on one without.
 */
export async function createInline3D(opts = {}) {
  const {
    referenceSpace = 'viewer',
    lazy = true,
    rootMargin = '50% 0px',
    autoChrome = true,
    modeSwitch = null,
    untrackedFallback = 'none',
    viewerEase,
  } = opts;
  // The unsupported shapes carry `trackingState` and a no-op `close()` too, so a page can read the
  // one and call the other (on pagehide, say) without branching on `supported` first. There is no
  // on() here to pair with them: nothing would ever fire.
  if (!inline3DAvailable()) return unsupportedWall();
  let session;
  try {
    // requestSession is Blink-local and resolves immediately when the feature is present —
    // the correct detection path (see inline3DAvailable's note on isSessionSupported).
    session = await navigator.xr.requestSession('inline-3d');
  } catch (e) {
    return unsupportedWall(e);
  }
  if (viewerEase !== undefined) setSessionViewerEase(session, viewerEase);
  let refSpace = null;
  try {
    refSpace = await session.requestReferenceSpace(referenceSpace);
  } catch {
    /* rAF still fires without a ref space; views are just null (fine for image/video). */
  }
  return new Inline3D(session, refSpace, { lazy, rootMargin, autoChrome, modeSwitch, untrackedFallback });
}

/** `createInline3D`'s answer where inline 3D is unavailable: nothing to close, so close() is a no-op. */
function unsupportedWall(error) {
  const w = { supported: false, trackingState: 'unknown', close() {} };
  if (error !== undefined) w.error = error;
  return w;
}

// The one shared creation in flight, so two callers racing before the first session resolves
// (a <dxr-call> and a player both mounting on load) share ONE createInline3D() rather than
// opening two sessions. Cleared once it settles: from then on `liveManager` is the answer.
let sharedPending = null;

/**
 * The document's shared manager: the live `createInline3D()` result if one exists, else a new one
 * (registered as the shared one by construction, since every manager is). Woven-canvas rule 1 —
 * one inline-3D session per document — is what this exists for: a module that needs a wall it
 * did not create (`mountCall`, `<dxr-call>`) must not open a second session next to the page's
 * own, and a page that made its wall first and then adds such a module gets that same wall back.
 *
 * `opts` are `createInline3D`'s and apply only when this call creates the manager; a manager
 * that already exists is returned as it was configured. An unsupported browser resolves to the
 * same `{ supported: false }` shape as `createInline3D`, and it is NOT cached: nothing was
 * created, and a later call re-probes (the weave service can bind after page load).
 *
 * Closing: whoever `close()`s the shared manager ends the document's session for everyone using
 * it; the next `sharedInline3D()` opens a fresh one. Modules that borrow the wall must not close
 * it (the call module never does; it only closes a wall it created — which it no longer does).
 *
 * @param {object} [opts]  see {@link createInline3D}
 * @returns {Promise<Inline3D | {supported:false, trackingState:'unknown', close():void, error?:Error}>}
 */
export function sharedInline3D(opts = {}) {
  if (liveManager && liveManager._running) return Promise.resolve(liveManager);
  if (sharedPending) return sharedPending;
  sharedPending = createInline3D(opts).finally(() => {
    sharedPending = null;
  });
  return sharedPending;
}

/**
 * Back-compatible single-scene helper: open a session, weave one canvas, drive a render
 * callback with the two eye views each frame. Equivalent to
 *   createInline3D({lazy:false}) → addScene(canvas, onFrame).
 * Returns { supported, close() } (plus the manager as .wall) or { supported:false }.
 */
export async function startInline3D(
  canvas,
  { onFrame, referenceSpace = 'viewer', virtualDisplayHeight = 0.24 } = {}
) {
  const wall = await createInline3D({ referenceSpace, lazy: false });
  if (!wall.supported) return wall;
  // Forward the scene-scale knob: without it addScene's default applies, and a caller who
  // authored for a different virtual display size has no way to say so.
  wall.addScene(canvas, onFrame, { virtualDisplayHeight });
  return { supported: true, wall, session: wall.session, close: () => wall.close() };
}

// Mutual rect-overlap fraction at which an overlay becomes indistinguishable from the canvas
// it sits on — the same >=70% the browser's own layer matcher uses. See _isFullTileOverlay.
const FULL_TILE_OVERLAP = 0.7;

/**
 * Elements inside `root` worth their own overlay plate: anything with a direct
 * non-whitespace text node, plus replaced/painted elements (img, svg, video,
 * canvas, form controls). See _scanChrome for why chrome text is plated
 * per-element instead of relying on the bar's own raster (browser#83).
 */
const CHROME_REPLACED = new Set(['IMG', 'SVG', 'VIDEO', 'CANVAS', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA']);
function chromeTextPlates(root) {
  const plates = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.nextNode(); el; el = walker.nextNode()) {
    if (el.closest('[data-inline3d-no-overlay]')) continue;
    if (CHROME_REPLACED.has(el.tagName.toUpperCase())) {
      plates.push(el);
      continue;
    }
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE && child.nodeValue.trim()) {
        plates.push(el);
        break;
      }
    }
  }
  return plates;
}

/** A pending rewoven() settles anyway ('hold-capped') after this many holds from the call. */
const REWOVEN_MAX_HOLDS = 4;

/**
 * Does one woven eye tile (`vw` x `vh` store px, as getViewport() reports it) have the shape the
 * display wants for the canvas box (`bw` x `bh` CSS px)? Each eye's image spans the whole box, so
 * its aspect is the box's times `k` = recommendedViewScaleX / recommendedViewScaleY: 1 on a display
 * whose views keep the panel's pixel aspect (Leia SR: 0.5 x 0.5), 0.5 on one whose stereo mode
 * halves each view's width only (a 2x1 mode at 960x1080 on a 1920x1080 panel). There a correct
 * side-by-side store is exactly box-shaped, so `k` must come from the display, never be assumed 1.
 * A store sized 1:1 to the box on a k = 1 display fails by a factor of two: each eye gets half the
 * scene. The tolerance absorbs rounding only (an integer CSS box, a rounded store): 4 px or 2 %.
 */
function storeShapeOk(vw, vh, bw, bh, k = 1) {
  if (!(vw > 0 && vh > 0 && bw > 0 && bh > 0)) return true; // nothing to judge
  const want = ((vh * bw) / bh) * k;
  return Math.abs(vw - want) <= Math.max(4, 0.02 * want);
}

/**
 * The eye-tile aspect factors a display allows (see storeShapeOk): [vsX / vsY] from its info, or
 * [1] when there is none. A CACHED info (another page's display, maybe another monitor) also
 * allows 1, so a stale cache never fires the warning before this document reads its own.
 */
function eyeAspectFactors(info) {
  const x = info && Number(info.recommendedViewScaleX);
  const y = info && Number(info.recommendedViewScaleY);
  const k = x > 0 && y > 0 && Number.isFinite(x / y) ? x / y : 1;
  if (Math.abs(k - 1) < 1e-6) return [1];
  return info.cached ? [k, 1] : [k];
}

// The last display info this origin read (`wall.displayInfo` before this document has read its
// own): the six numbers sceneBufferSize and displayMetrics use, nothing else.
const DISPLAY_INFO_KEY = 'dxr-inline3d:displayInfo';
const DISPLAY_INFO_FIELDS = [
  'displayWidthMeters',
  'displayHeightMeters',
  'displayPixelWidth',
  'displayPixelHeight',
  'recommendedViewScaleX',
  'recommendedViewScaleY',
];

/** The stored display info, frozen and marked `cached: true`; null when absent or unreadable. */
function readCachedDisplayInfo() {
  try {
    const ls = typeof localStorage !== 'undefined' ? localStorage : null;
    const raw = ls ? ls.getItem(DISPLAY_INFO_KEY) : null;
    if (!raw) return null;
    const o = JSON.parse(raw);
    const out = { cached: true };
    for (const k of DISPLAY_INFO_FIELDS) {
      if (!Number.isFinite(o[k])) return null;
      out[k] = o[k];
    }
    return Object.freeze(out);
  } catch {
    return null;
  }
}

/** Store the numeric fields of a live answer (read one by one: browser objects have getters). */
function writeCachedDisplayInfo(info) {
  try {
    const ls = typeof localStorage !== 'undefined' ? localStorage : null;
    if (!ls) return;
    const o = {};
    for (const k of DISPLAY_INFO_FIELDS) {
      if (!Number.isFinite(info[k])) return;
      o[k] = info[k];
    }
    ls.setItem(DISPLAY_INFO_KEY, JSON.stringify(o));
  } catch {
    /* private mode / blocked storage: the live value still serves this document */
  }
}

/**
 * The CSS size + dpr + PAGE position of a window's canvas: what a pending rewoven() restarts on,
 * and what a rect cover goes up on.
 *
 * Position joined the key in 1.38: a canvas moved to another place on the page, at the same size,
 * goes through the same identity gap as a resized one (a kiosk demo moving ONE woven canvas between
 * screens measured 0.4-1.2 s of black at the new rect). It is measured in PAGE coordinates
 * (viewport rect + document scroll) so that scrolling the document is not a move: a scrolled
 * canvas keeps its identity (rule 11). Rounded to whole CSS px so sub-pixel layout jitter is not
 * a move either. A scroll inside a nested scroller still reads as one; that is the price of one
 * getBoundingClientRect per frame instead of walking the scroll ancestors.
 */
function boxKeyOf(canvas) {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  let pos = '';
  if (typeof canvas.getBoundingClientRect === 'function') {
    const r = canvas.getBoundingClientRect() || {};
    const sx = (typeof window !== 'undefined' && window.scrollX) || 0;
    const sy = (typeof window !== 'undefined' && window.scrollY) || 0;
    pos = `+${Math.round((r.left ?? r.x ?? 0) + sx)},${Math.round((r.top ?? r.y ?? 0) + sy)}`;
  }
  return `${canvas.clientWidth}x${canvas.clientHeight}@${dpr}${pos}`;
}

/** A scene canvas's CSS box and dpr, as addScene's `onResize` receives it. */
/** The inline styles _register promotes a window's canvas with (restored by _restoreCanvasStyle). */
const PROMOTE_WILL_CHANGE = 'transform';
const PROMOTE_TRANSFORM = 'translateZ(0)';

function sceneBoxOf(canvas) {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  return { width: canvas.clientWidth || 0, height: canvas.clientHeight || 0, dpr };
}

/**
 * The `rectCover` option of every add*(): null (off) or `{ color, snapshot, live }`. Off by default
 * in the core (frozen defaults); `./splat` and `./model` pass 'auto'. A bad value throws at the
 * call: a typo here would otherwise silently leave a page without the cover it asked for.
 *
 * `live` (1.52, default true with a snapshot): while the cover is up, its picture follows the
 * canvas, so a window DRAG shows the moving content in 2D instead of a still frame for the whole
 * drag (each box change restarts the wait, up to REWOVEN_MAX_HOLDS holds).
 */
function resolveRectCover(v) {
  if (v === undefined || v === null || v === false || v === 'off') return null;
  // color null: the page named none, so each raise fills with what is behind the canvas (coverFillBehind).
  if (v === 'auto' || v === true) return { color: null, snapshot: true, live: true, auto: true };
  if (typeof v === 'object') {
    if (v.color !== undefined && typeof v.color !== 'string') {
      throw new TypeError('[inline3d] rectCover.color must be a CSS color string.');
    }
    const snapshot = v.snapshot !== false;
    return { color: v.color || null, snapshot, live: snapshot && v.live !== false };
  }
  throw new TypeError(`[inline3d] rectCover: expected 'auto', 'off' or { color?, snapshot?, live? }; got ${JSON.stringify(v)}.`);
}

/**
 * The cover's fill when the page named no color: the background behind the canvas, so a cover
 * that shows for a frame or two (a tile that drops out of the weave mid-drag) reads as the page's
 * own 2D, not as a black box. The fill has to be OPAQUE, because it hides the canvas's own raster
 * under the cover (black, or the squeezed pair); its being black never mattered. So: the first
 * background color from the canvas up, if that color is opaque; the document's own canvas color
 * (CSS `Canvas`, which follows color-scheme) when nothing from the canvas up paints one; black when
 * the backdrop is not one opaque color (a translucent color, an image or gradient) or cannot be read.
 * Read at each raise, so a theme switch between two raises is followed.
 */
function coverFillBehind(canvas) {
  if (typeof getComputedStyle !== 'function') return '#000';
  try {
    for (let el = canvas; el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      if (!cs) return '#000';
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return '#000';
      const a = cssColorAlpha(cs.backgroundColor);
      if (a === 0) continue;
      return a === 1 ? cs.backgroundColor : '#000';
    }
    return 'Canvas';
  } catch {
    return '#000';
  }
}

/** Alpha of a computed CSS color (`rgb()` / `rgba()` / `transparent`), or null when it is not one of those. */
function cssColorAlpha(c) {
  if (typeof c !== 'string') return null;
  const s = c.trim();
  if (s === 'transparent') return 0;
  const m = /^rgba?\(([^)]*)\)$/i.exec(s);
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 4) return 1;
  const a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
  return Number.isFinite(a) ? Math.min(1, Math.max(0, a)) : null;
}

/**
 * A live cover frame is only taken once the page has redrawn FOR the new box: the left eye's
 * aspect (half the side-by-side buffer) within this of the box's. Until then the last picture stays,
 * so a page that resizes its buffer a frame late never flashes a stretched or cleared frame.
 */
const RECT_COVER_LIVE_ASPECT_TOL = 0.03;

class Inline3D {
  constructor(
    session,
    refSpace,
    { lazy, rootMargin, autoChrome = true, modeSwitch = null, untrackedFallback = 'none' }
  ) {
    this.supported = true;
    this.session = session;
    this.refSpace = refSpace;
    this._windows = new Map(); // canvas -> window record
    // Double-attach detection. `_claims`: canvases a scene subpath entry (addSplat / addModel) has
    // taken before its core window exists (canvas -> { token, method }); `_doubleWarned`:
    // canvases already warned about, so a page calling add*() per render warns once.
    this._claims = new Map();
    this._doubleWarned = new WeakSet();
    this._globalOverlays = new Set(); // page-global overlays excluded from EVERY window
    // el -> Set(window) currently excluding it. Isolation (will-change) is a GLOBAL
    // property of the element while exclusion is PER-WINDOW, so the promotion has to
    // be reference-counted: without this the first window to drop an element
    // un-promotes it while other windows still need it isolated, and the element
    // silently falls back into the canvas layer (→ it lands in that tile's SBS weave
    // input and gets woven). Page-global overlays span many windows, so they are
    // exactly the case that breaks.
    this._isolatedBy = new WeakMap();
    // Auto-chrome (sticky/fixed page furniture found by _scanChrome). Tracked apart
    // from _globalOverlays so pruning disconnected chrome never touches overlays the
    // app registered itself.
    this._autoChrome = autoChrome;
    this._autoChromeEls = new Set();
    this._lastChromeScan = 0;
    // Elements already reported as full-tile overlays, so the refusal is logged once per
    // element instead of on every re-activate / overlay-scan sync.
    this._fullTileWarned = new WeakSet();
    // Set once the legacy occlusion machinery has been retired (draw-order browser whose
    // capability flag could only be read from a live layer). See _standDownLegacyOcclusion.
    this._stoodDown = false;
    // ── display state ────────────────────────────────────────────────────────────────
    // What the panel is doing, as last REPORTED (the first getRenderingModes read, then every
    // renderingmodechange / hardwaredisplaystatechange). Never what was last requested: a
    // refused request must leave every one of these untouched.
    this._activeModeIndex = -1;
    this._activeViewCount = 0; // 0 = not read yet
    this._hardwareDisplayState = null; // '2d' | '3d' | null (never reported)
    this._modes = null; // last getRenderingModes() result, for the viewCount lookup
    // The rig-collapse latch, MANAGER-wide because the mode is the display's, not a window's.
    // While true every rig that leaves for a layer is pushed flat (a copy — each window's own
    // `viewRig` always holds what the page asked for, untouched).
    this._stereoCollapsed = false;
    this._displayListeners = new Map(); // event type -> Set(callback), for on()/off()
    // wall.displayInfo: the last getDisplayInfo() answer this document read (any window, any
    // caller), else the last one this origin stored, else null. See _noteDisplayInfo.
    this._displayInfo = readCachedDisplayInfo();
    this._primedDisplayState = false;
    // ── the eased 2D<->3D transition (opts.modeSwitch) ───────────────────────────────
    // The collapse above is a LATCH; what actually reaches each layer is that latch turned into a
    // SCALE — `_stereoFactor`, 0 (flat) to 1 (exactly the rig the page set). With the sequencer
    // off, or for a mode change the page did not request, the scale is only ever 0 or 1 and
    // nothing looks different. With it on, a page-initiated switch walks the scale across that
    // range over `durationMs` and holds the mode request until the right end of the ramp.
    const msOpts = modeSwitch && typeof modeSwitch === 'object' ? modeSwitch : {};
    this._msEnabled = msOpts.enabled !== false;
    this._modeSwitch = new ModeSwitch(
      (Number.isFinite(msOpts.durationMs) ? Math.max(0, msOpts.durationMs) : MODE_SWITCH_DEFAULT_DURATION_MS) / 1000,
      resolveModeSwitchEasing(msOpts.easing)
    );
    this._stereoFactor = 1; // what every window's ipd/parallax is multiplied by on the way out
    this._depthScale = 1; // the page's / visitor's own multiplier on rendered scenes (setDepthScale)
    this._depthScaleAvailable = false; // as last reported by `depthscalechange`
    this._msFire = null; // a ->2D request HELD until the ramp-down lands
    this._msArmedUp = false; // a ->3D request went out; the up-ramp waits for the panel to say 3D
    this._msLastMs = null; // wall clock of the previous advance (null = the ramp has not ticked)
    this._msTick = null; // the frames-stopped fallback timer; see _armModeSwitchTick
    // ── tracking state (see TRACKING_EVENT) ───────────────────────────────────────────
    // Read once here so `wall.trackingState` is honest before any event arrives. A page can open
    // with nobody in front of the display, and that is a starting value, not a CHANGE, so nothing
    // is emitted for it. A browser without the attribute reads null and stays 'unknown'.
    this._trackingSupported = readTrackingState(session) !== null;
    this._trackingState = this._trackingSupported ? readTrackingState(session) : 'unknown';
    // What to do to image/video windows while nobody is tracked. 'none' is the default so every
    // page that predates the option renders bit-identically (and MANAGED displays need nothing).
    this._untrackedFallback = untrackedFallback === 'mono' ? 'mono' : 'none';
    // ── untrackedFallback:'mono' — baked stereo eased to flat (see _trackBakedStereo) ───────
    // An image/video tile's stereo is in its source pixels, so neither the rig collapse above nor
    // the runtime's own easing of the views can reach it. 0..1 = how much of that baked disparity
    // to show, eased toward the target the tracking state sets, over the mode switch's duration.
    this._bakedStereo = 1;
    this._bakedTarget = 1;
    this._bakedAt = null; // frame time (ms) of the last ease step
    this._bakedEaseS =
      (Number.isFinite(msOpts.durationMs) ? Math.max(0, msOpts.durationMs) : MODE_SWITCH_DEFAULT_DURATION_MS) / 1000;
    this._applyUntrackedTarget(); // a page that opens with nobody tracked starts heading flat
    // Undock capabilities, refreshed off the first live layer (see _refreshUndock). Null is the
    // load-bearing value: it means this browser has no XRDisplayLayer.undock at all.
    this.undock = hasUndock() ? { model: false, splat: false } : null;
    this._undockRead = false;
    this._running = true;
    this._lazy = lazy;
    this._observer =
      lazy && typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => this._onIntersect(entries), { rootMargin })
        : null;
    // Frame-loop bookkeeping: one loop, identified, so a restart can retire a stalled
    // predecessor instead of running two (see _requestFrame / _watchForStalledFrames).
    this._loopId = 0;
    this._framePending = false;
    this._frameCount = 0;
    this._frameWatchdog = null;
    this._suspended = null;
    if (liveManager && liveManager._running && liveManager !== this) {
      console.warn(
        '[inline3d] A second inline-3D session is live in this document. The browser\'s ' +
          'element-rect channel is a whole-widget setter, so both managers clobber each ' +
          "other's rect list every frame — tiles may flicker, ghost, or weave at a stale " +
          'rect. Use ONE createInline3D() per document and add every window to it; if you ' +
          'are switching views, close() the previous manager first.'
      );
    }
    liveManager = this;
    session.addEventListener('end', () => this._teardown());
    this._bindDisplayEvents();
    this._bindTrackingEvents();
    this._scanChrome(); // page chrome usually exists before the session does
    this._bindLifecycle();
    this._armDprWatch();
    this._requestFrame();
  }

  /**
   * The panel, SYNCHRONOUSLY: the last getDisplayInfo() answer this document read, else the one
   * the last page on this origin read (frozen, `cached: true`), else null. For sizing the first
   * woven frames: sceneBufferSize(canvas, { viewScale: wall.displayInfo }) in the same task as
   * addScene. The SDK reads it on the first live layer, so it is current within a few frames.
   */
  get displayInfo() {
    return this._displayInfo;
  }

  _noteDisplayInfo(r) {
    if (!r || typeof r !== 'object') return;
    this._displayInfo = r;
    writeCachedDisplayInfo(r);
  }

  /** Number of windows whose weave layer is currently live (on-screen in lazy mode). */
  get liveCount() {
    let n = 0;
    for (const w of this._windows.values()) if (w.layer) n++;
    return n;
  }

  /**
   * Register a PAGE-GLOBAL 2D overlay (a fixed/sticky header, a floating toolbar) —
   * an element that lives OUTSIDE any tile's container and can overlap MANY tiles as
   * they scroll under it. It's excluded from every window's weave (current and future),
   * re-applied automatically whenever a lazy window re-activates, so you register it ONCE
   * instead of calling handle.exclude(el) per tile (which races window lifecycles).
   *
   * Note (browser#18, pre-#22): this keeps the element out of each tile's SBS weave input,
   * but the per-tile present can still seam page-global chrome that spans tile gaps during
   * scroll — the systematic fix is the DP-composited whole-window present (browser#22).
   * No-op on browsers without excludeElement (progressive enhancement).
   *
   * @deprecated on a browser with draw-order occlusion (inline3dOcclusionByDrawOrder()):
   * page chrome occludes every tile there with nothing registered. The call is accepted and
   * stored, does nothing, and stays required on older browsers — so keep it unless your page
   * targets Phase-2 browsers only.
   */
  addGlobalOverlay(el) {
    if (!el || this._globalOverlays.has(el)) return;
    // Store it even where occlusion is automatic: the registration is API, a page may read
    // nothing back but must be able to run unchanged on both browser generations. The
    // exclusion below is a no-op there (see _applyExclusion).
    if (hasDrawOrderOcclusion()) noteAutomaticOcclusion();
    this._globalOverlays.add(el);
    for (const win of this._windows.values()) if (win.layer) this._applyExclusion(win, el);
  }

  /** Stop treating `el` as a page-global overlay and drop it from every live window. */
  removeGlobalOverlay(el) {
    if (!el || !this._globalOverlays.delete(el)) return;
    for (const win of this._windows.values()) if (win.layer) this._dropExclusion(win, el);
  }

  /**
   * Auto-chrome scan: find sticky/fixed page furniture and register it as page-global
   * overlays, no app wiring required. Runs at session start and again on every layer
   * activation (throttled) so late-mounted chrome is picked up as tiles churn.
   *
   * Two deliberate choices:
   *  - SHALLOW scan (top 3 DOM levels under <body>): page chrome lives there; a deep
   *    sticky element (a table header inside a scroller) is content, not chrome.
   *  - Besides the chrome element itself, its TEXT / replaced descendants are registered
   *    individually (browser#83): the browser re-composites an excluded element by
   *    geometrically matching its rect to a composited-layer quad (>=70% area overlap),
   *    and a full-width bar can raster as several cc tile quads — each a fraction of the
   *    bar's rect, so none match and the bar never stages. A near-solid bar hides that
   *    failure everywhere except its text (a uniform color weaves to itself). The small
   *    per-text plates each promote to their own layer and match ~1:1, closing the
   *    visible failure regardless of how the bar rasters.
   *
   * Opt-out: `data-inline3d-no-overlay` on an element skips it and its whole subtree.
   * Elements containing a woven window are never plated (that would hand the weave
   * input back to the compositor as crisp 2D).
   */
  _scanChrome() {
    // Draw-order occlusion makes this whole scan pointless work: the chrome already occludes
    // every tile per-pixel. Bail BEFORE the DOM walk, so a Phase-2 page pays neither the
    // querySelectorAll + getComputedStyle sweep (once a second, at every layer activation)
    // nor the `will-change` promotions it would hand out across the page's furniture.
    if (hasDrawOrderOcclusion()) return;
    if (!this._autoChrome || !hasExclusion() || typeof document === 'undefined') return;
    const now = Date.now();
    if (now - this._lastChromeScan < 1000) return; // activations burst during scroll
    this._lastChromeScan = now;
    const body = document.body;
    if (!body) return;
    const found = new Set();
    const candidates = body.querySelectorAll(':scope > *, :scope > * > *, :scope > * > * > *');
    for (const el of candidates) {
      if (el.closest('[data-inline3d-no-overlay]')) continue;
      const pos = getComputedStyle(el).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      let containsWindow = false;
      for (const canvas of this._windows.keys()) {
        if (el === canvas || el.contains(canvas)) {
          containsWindow = true;
          break;
        }
      }
      if (containsWindow) continue;
      found.add(el);
      for (const plate of chromeTextPlates(el)) found.add(plate);
    }
    // Prune auto-registrations that (a) left the document, or (b) NOW contain a woven
    // window (windows register after the constructor's first scan — leaving such a
    // wrapper plated would hand the tile back to the compositor as crisp 2D). Connected,
    // window-free elements are left alone even when no longer detected: a still-connected
    // element may also have been registered by the app, and _globalOverlays is one set —
    // never yank something the app might be counting on.
    for (const el of this._autoChromeEls) {
      let containsWindow = false;
      if (el.isConnected) {
        for (const canvas of this._windows.keys()) {
          if (el === canvas || el.contains(canvas)) {
            containsWindow = true;
            break;
          }
        }
      }
      if (!el.isConnected || containsWindow) {
        this._autoChromeEls.delete(el);
        this.removeGlobalOverlay(el);
      }
    }
    for (const el of found) {
      if (!this._globalOverlays.has(el)) {
        this._autoChromeEls.add(el);
        this.addGlobalOverlay(el);
      }
    }
  }

  /**
   * Weave a still side-by-side 3D image into `canvas`.
   * @param {HTMLCanvasElement} canvas  a 2D canvas; the SDK owns its backing buffer.
   * @param {string|HTMLImageElement|ImageBitmap|HTMLCanvasElement} source  full SBS content
   *        (left eye = left half). A URL string is loaded for you.
   * @param {object} [opts]
   * @param {number} [opts.width] [opts.height]  per-eye buffer resolution in px; defaults to
   *        the canvas's CSS box size × devicePixelRatio (so the box shape sets the aspect).
   * @param {number} [opts.cornerRadius=0]  round each eye's corners in buffer px (CSS
   *        border-radius can't: it would round the packed SBS square's outer corners and
   *        come out lopsided after the eye-split).
   * @param {'auto'|'off'|{color?:string, snapshot?:boolean}} [opts.rectCover='off']  (every add*())
   *        cover the canvas across a later move/resize until rewoven() settles (where the browser
   *        reports wovenState: only while the tile is out of the weave); see _rectCoverCheck.
   * @param {number} [opts.feather=0]  fade each eye's outer edges to transparent over this
   *        many buffer px, so the 3D window dissolves into the page instead of ending at a
   *        hard rectangle. Same reason CSS can't do it: a mask/filter on the canvas applies
   *        across the packed SBS pair, so each eye would get an inner fade along the split
   *        line and only half its outer edge.
   * @param {boolean} [opts.viewerIndependent=true]  (every add*()) declare that this window's
   *        picture is the same wherever the viewer stands, so the browser may locate it for the
   *        display's nominal viewer and no viewer tracker (webcam) starts for it. Default `true`
   *        for `addImage`/`addVideo`, `false` for `addScene`. Advisory; see
   *        `handle.setViewerIndependent()`.
   * @returns {{remove():void}}
   */
  addImage(canvas, source, opts = {}) {
    this._warnDoubleAttach(canvas, 'addImage', opts._dxrClaim);
    const win = this._register(canvas, 'image', opts);
    win.method = 'addImage';
    win.ready = loadImage(source).then((img) => {
      win.img = img;
      win.repaint();
    });
    return this._handle(canvas, win);
  }

  /**
   * Weave a playing SBS 3D video into `canvas` (redrawn every frame while visible).
   * @param {HTMLCanvasElement} canvas  a 2D canvas; the SDK owns its backing buffer.
   * @param {HTMLVideoElement} video  a full-SBS 3D video, already play()-ing (left = left).
   * @param {object} [opts]  same width/height/cornerRadius as addImage.
   * @returns {{remove():void}}
   */
  addVideo(canvas, video, opts = {}) {
    this._warnDoubleAttach(canvas, 'addVideo', opts._dxrClaim);
    const win = this._register(canvas, 'video', opts);
    win.method = 'addVideo';
    win.video = video;
    return this._handle(canvas, win);
  }

  /**
   * Weave a live-rendered stereo scene into `canvas`. YOU own the canvas (its size, its
   * WebGL/2D context); the SDK only creates the weave layer and calls you each frame with
   * the two eye views. Render each view into `layer.getViewport(view)` (an {x,y,width,
   * height} into the canvas) using `view.projectionMatrix` + `view.transform.matrix`.
   * See inline3d-three.js for three.js glue (camera + element-scale helpers).
   * The session reports per-eye off-axis (Kooima) views already scaled to your scene by
   * `virtualDisplayHeight` (the display-rig m2v knob): author your scene in metres for a
   * display that tall, put focused content at z=0, and render the views DIRECTLY — the
   * runtime owns the projection AND the scale, so there is no per-frame world scaling in
   * your app.
   * @param {HTMLCanvasElement} canvas
   * @param {(views:XRView[], layer:XRDisplayLayer, frame:XRFrame)=>void} onFrame
   * @param {object} [opts]
   * @param {number} [opts.virtualDisplayHeight=0.24]  metres of virtual display the scene is
   *        composed for. Larger = the element shows a bigger slice of the world.
   * @param {object} [opts.viewRig]  a full view-rig descriptor (XRViewRigInit) instead of the
   *        scalar height: a POSED display rig, or a CAMERA rig that hands the runtime your app
   *        camera's pose/FOV/convergence and lets eye tracking perturb its frustum. Supersedes
   *        virtualDisplayHeight (which is one particular display rig), and can be replaced per
   *        frame with `handle.setViewRig()`. Ignored on a browser without rig support, which
   *        falls back to `virtualDisplayHeight` if one was given (that pair is the one reason
   *        to pass both) — either way the window still weaves.
   * @param {Element} [opts.observe=canvas]  element whose visibility gates lazy create/close.
   * @param {boolean} [opts.viewerIndependent=false]  declare that this scene's picture does NOT
   *        depend on where the viewer stands (rare for a scene: e.g. a canvas that only plays a
   *        pre-rendered stereo pair). See `handle.setViewerIndependent()`. `addImage`/`addVideo`
   *        default to `true`.
   * @param {(box:{width:number, height:number, dpr:number}) => void} [opts.onResize]  called
   *        inside the ResizeObserver callback when the canvas's CSS box or dpr changes, i.e.
   *        before the paint: resize your backing store and draw one frame here and the old store
   *        is never shown stretched onto the new box. Only on a real change; errors are caught.
   * @param {() => void} [opts.onLayerLost]  called once when this window's weave layer goes away
   *        for good — the session ended, or the layer could not be created. YOU own a scene
   *        canvas's pixels, so this is the SDK's only way to tell you that the side-by-side pair
   *        in it is no longer being woven and is now just squeezed 2D on the page; take the
   *        canvas flat here (`SceneViewer.startMono`, or your own mono path). NOT called when a
   *        lazy tile merely scrolls off screen — that layer is coming back. Errors are caught.
   * @returns {{remove():void}}
   */
  addScene(canvas, onFrame, opts = {}) {
    // The rig and the height describe the same one slot in the layer init, so warn where a
    // caller has said it twice — silently dropping one of two things the page explicitly asked
    // for is how a scene ends up framed at a scale nobody chose.
    this._warnDoubleAttach(canvas, 'addScene', opts._dxrClaim);
    if (opts.viewRig && opts.virtualDisplayHeight !== undefined) noteRigWinsOverHeight();
    const win = this._register(canvas, 'scene', { virtualDisplayHeight: 0.24, ...opts });
    win.method = 'addScene';
    win.onFrame = onFrame;
    win.ownsBuffer = false; // the app sizes a scene canvas; we never touch canvas.width/height
    // The SDK's own renderers (./viewer, ./splat, ./model) clamp their buffers before sizing and
    // say so, so the core never inspects (or creates!) their GL context — see _checkSceneBuffer.
    if (opts.bufferClamped === true) win.warnedBufMismatch = true;
    // The page-owned store's SHAPE is checked every stereo frame (_checkSceneStore); the SDK's
    // renderers size their own and are left alone.
    win.storeCheck = opts.bufferClamped !== true;
    return this._handle(canvas, win);
  }

  // ── double-attach detection ───────────────────────────────────────────────────────────
  //
  // A second add*() on a canvas that is still registered closes its layer and builds a new one: a
  // fresh identity gap (rule 2), and for ./splat and ./model a second renderer on the same
  // context. A kiosk demo attached its stage twice per screen visit this way without noticing.
  // The SDK says so, once per canvas, and then does exactly what it always did: a WARNING, so no
  // page changes behavior (a page that re-adds to swap pictures keeps working).

  /** The live registration on `canvas` other than the one `token` belongs to: its method, or null. */
  _liveRegistration(canvas, token) {
    const claim = this._claims.get(canvas);
    if (claim && claim.token !== token) return claim.method;
    const win = this._windows.get(canvas);
    return win ? win.method || 'add*' : null;
  }

  _warnDoubleAttach(canvas, method, token) {
    const live = this._liveRegistration(canvas, token);
    if (!live || this._doubleWarned.has(canvas)) return;
    this._doubleWarned.add(canvas);
    console.warn(
      `[inline3d] ${method}() on a canvas that is already registered on this inline-3D session ` +
        `(by ${live}(), not yet removed). This call is rebuilding the canvas's layer (a fresh ` +
        '0.4-1.2 s identity gap) or putting a second renderer on its context. Change what is IN ' +
        'the canvas instead (setSource, your onFrame, a redrawn source canvas), or call ' +
        'handle.remove() on the first registration first. (Warned once per canvas.)',
      canvas
    );
  }

  /**
   * For the scene subpath entries (via guardedAttach in ./inline3d-splat-shared.js), which build
   * their renderer BEFORE the core window exists, so the core's own check would come too late.
   * Warns on a live registration, then claims the canvas for this call either way: returns
   * `{ opts, own }` — attach with `opts` (it carries the claim token down to this entry's own
   * addScene, which then does not warn a second time), then `own(handle)`. A nested entry
   * (./model's engine:'three' route calls ./model/three's addModel) inherits the claim.
   */
  _attachGuard(canvas, method, opts = {}) {
    const claim = this._claims.get(canvas);
    if (opts && opts._dxrClaim && claim && claim.token === opts._dxrClaim) return { opts, own: () => {} };
    this._warnDoubleAttach(canvas, method, null);
    const token = {};
    return { opts: { ...opts, _dxrClaim: token }, own: (out) => this._claim(canvas, method, out, token) };
  }

  /**
   * Remember that a subpath handle holds `canvas` until that handle's remove() (the latest call
   * wins). The adapters REASSIGN `out.remove` when their module loads, so the release rides an
   * accessor that wraps whatever is assigned.
   */
  _claim(canvas, method, out, token) {
    if (!this._running || !out || typeof out !== 'object') return;
    const claim = { token, method };
    this._claims.set(canvas, claim);
    let impl = out.remove;
    const remove = (...args) => {
      if (this._claims.get(canvas) === claim) this._claims.delete(canvas);
      return typeof impl === 'function' ? impl.apply(out, args) : undefined;
    };
    Object.defineProperty(out, 'remove', {
      configurable: true,
      enumerable: true,
      get: () => remove,
      set: (fn) => {
        impl = fn;
      },
    });
  }

  /**
   * The handle every add*() returns. `exclude(el)` marks 2D DOM painted over this window
   * (a hover plate, a play badge) so the weave leaves it crisp 2D instead of garbling it
   * (browser#18). Queued if the layer isn't live yet (lazy mode) and re-applied on every
   * re-activate; a browser without excludeElement silently ignores it (the overlay weaves
   * like before — progressive enhancement, like the rest of this SDK). Prefer the
   * declarative `data-inline3d-overlay` attribute (see _startOverlayScan) unless you need
   * to exclude an element outside the window's container.
   *
   * On a browser with draw-order occlusion the overlay is already composited over the woven
   * 3D per-pixel, so exclude()/unexclude() are stored-and-ignored (see _applyExclusion).
   */
  _handle(canvas, win) {
    const mgr = this; // for the getters below: an object-literal getter's `this` is the handle
    return {
      remove: () => this._remove(canvas),
      exclude: (el) => {
        if (!el) return;
        // Stored, not honoured, where occlusion is automatic — same reason as
        // addGlobalOverlay: one page, both browser generations.
        if (hasDrawOrderOcclusion()) noteAutomaticOcclusion();
        win.excluded.add(el);
        this._applyExclusion(win, el);
      },
      unexclude: (el) => {
        if (!el || !win.excluded.delete(el)) return;
        this._dropExclusion(win, el);
      },
      /**
       * Replace this window's VIEW RIG — the descriptor the runtime locates views against.
       * Cheap enough to call every frame (that is the intended use: a rig is per-locate, so
       * animating one means sending new values, not tweening anything).
       *
       * Remembered on the window as well as pushed at the layer, so the lazy lifecycle cannot
       * quietly lose it (see `viewRig` in _register). Returns whether it reached a LIVE layer:
       * false also means "stored, and it will build the next layer" for a window that is
       * currently scrolled away — which is the honest answer for a page driving this per frame,
       * and the reason it is a boolean rather than void.
       *
       * ONE FRAME OF LAG, by construction. The browser locates views BEFORE the page's rAF, so
       * the rig you set during frame N drives the views delivered in frame N+1. For a slow
       * knob (a slider, a settled camera) that is invisible; for a camera that moves with the
       * pointer it is not, and the fix is not to fight it — send an IDENTITY-posed camera rig
       * and parent your eye cameras under the app camera, so three composes the world pose with
       * zero lag (see `cameraRigFromCamera(..., {attach:true})` + `EyeCamera.setLocalFromView`).
       *
       * While `setStereoEnabled(false)` is in force the rig you pass here is STORED AS GIVEN and
       * pushed FLAT (ipd/parallax 0) — the flattening is a latch on the way out, not a value
       * written into your descriptor, so a page driving a rig every frame cannot undo the 2D
       * state by simply carrying on, and `setStereoEnabled(true)` restores exactly what you last
       * asked for. During the eased 2D<->3D transition the same applies with a FRACTION in place
       * of the 0: what leaves for the layer is your rig scaled by `wall.modeSwitch.factor`.
       */
      /** The manager's `trackingState`, on the tile handle too ('tracking' | 'searching' | 'unknown'). */
      get trackingState() {
        return mgr._trackingState;
      },
      setViewRig: (rig) => {
        win.viewRig = rig || null;
        // One-time console warnings for a rig that looks like a mistake (convergence at infinity,
        // factors > 1, a FOV in degrees). Read only: the rig goes out exactly as given.
        if (rig) warnViewRigOnce(win.rigWarned, rig);
        // One-time console.info when a camera rig orbits a fixed point (a subject viewer that
        // would sit better on a display rig). Read only, like the warnings above.
        if (rig) noteCameraRigOrbit(win.orbitHint, rig);
        return this._pushViewRig(win);
      },
      /** Whether this window is declared viewer-independent (see setViewerIndependent). */
      get viewerIndependent() {
        return win.viewerIndependent;
      },
      /**
       * Declare whether this window's picture depends on where the viewer stands (runtime
       * XR_DXR_display_info v25). `true` for content rendered from a fixed image pair (a stereo
       * photo or video, a flat UI); `false` for a live 3D scene. While everything the foreground
       * tab shows is viewer-independent the browser locates for the display's nominal viewer, so
       * no viewer tracker (a webcam) starts for it. Advisory only — nothing the SDK paints changes.
       * Returns whether a LIVE layer took it; the value is stored either way and builds the next
       * layer, and a browser without the capability just never receives it.
       */
      setViewerIndependent: (flag) => {
        win.viewerIndependent = flag === true;
        this._checkDepthScaleAvailable();
        const layer = win.layer;
        if (!layer || typeof layer.setViewerIndependent !== 'function') return false;
        try {
          layer.setViewerIndependent(win.viewerIndependent);
          return true;
        } catch {
          return false;
        }
      },
      /**
       * Runtime ADR-046 Amendment 4: the depth under the pointer for THIS window, forwarded to its
       * live layer's `setCursorDepth` — `{ disparityPx, u, v }` (device px between the outermost
       * views, < 0 in front, RAW content disparity; u/v element-normalised, v down; no
       * `disparityPx` = nothing 3D there), or nothing / null to withdraw. Returns whether a live
       * layer took it. The depth cursors call this for you under `cursor: 'depth'`.
       */
      setCursorDepth: (depth) => {
        const layer = win.layer;
        if (!layer || typeof layer.setCursorDepth !== 'function') return false;
        try {
          if (depth) layer.setCursorDepth(depth);
          else layer.setCursorDepth();
          return true;
        } catch {
          return false;
        }
      },
      /**
       * "runtime" when the browser AND the runtime draw this window's cursor (the page then supplies
       * only the depth, setCursorDepth); "none" otherwise — including no live layer yet, so ask
       * again later. Never rejects.
       * @returns {Promise<'runtime'|'none'>}
       */
      getCursorDepthSupport: () => {
        const layer = win.layer;
        if (!layer || typeof layer.getCursorDepthSupport !== 'function') return Promise.resolve('none');
        try {
          return Promise.resolve(layer.getCursorDepthSupport()).then(
            (s) => (s === 'runtime' ? 'runtime' : 'none'),
            () => 'none',
          );
        } catch {
          return Promise.resolve('none');
        }
      },
      /**
       * The panel this window is weaving on: physical size in metres, pixel size, and the view
       * scale the runtime RECOMMENDS. Resolves null on a machine with no glasses-free display.
       *
       * `recommendedViewScaleX/Y` are ADVISORY. The browser cannot resize a page's canvas, so
       * nothing applies them for you: a page honours them by sizing its OWN backing store
       * (canvas.width/height, `renderer.setSize`) to `viewPixels x scale`. Ignoring them costs
       * sharpness or fill rate, never correctness.
       *
       * @returns {Promise<object|null>}
       */
      getDisplayInfo: () => this._layerCall(win, 'getDisplayInfo', 'getDisplayInfo()'),
      /**
       * This window in PHYSICAL units: the canvas's size in metres, metres per CSS px, the panel,
       * the nominal viewer distance and the eye separation — from getDisplayInfo(), with every
       * value that could not be measured filled from a stated default (see `source`). Never
       * rejects: no display API, no live layer, no glasses-free display all resolve the defaults.
       * The canvas size is re-read at each call (call it again after a resize).
       *
       * @returns {Promise<object>}
       */
      displayMetrics: async () => {
        let info = null;
        try {
          info = await this._layerCall(win, 'getDisplayInfo', 'getDisplayInfo()');
        } catch {
          /* no display API / no live layer: the defaults */
        }
        return displayMetricsFrom(info, canvas.getBoundingClientRect(), globalThis.devicePixelRatio || 1);
      },
      /**
       * Every rendering mode the runtime can put this display in, as reported by the runtime:
       * `{modeIndex, modeName, viewCount, viewScaleX, viewScaleY, tileColumns, tileRows,
       * viewWidthPixels, viewHeightPixels, hardwareDisplay3D, isActive, isRequestable}`.
       *
       * The list is the DISPLAY's, not the browser's, so it includes modes this browser cannot
       * drive: the browser is fixed at TWO views, so any mode with `viewCount !== 2` is reported
       * with `isRequestable: false` and `requestRenderingMode` refuses it. Show those rows — they
       * are what the panel can do — but mark them, don't offer them.
       *
       * @returns {Promise<ReadonlyArray<object>>}
       */
      getRenderingModes: () => this._getRenderingModes(win),
      /**
       * Ask the runtime to switch the display to the mode with this `modeIndex`. A thin
       * pass-through — it resolves and rejects exactly as the browser does.
       *
       * Rejects with a `TypeError` for a mode with `viewCount > 2` (the browser renders exactly
       * two views and cannot fill a 4-view atlas — no view synthesis exists anywhere in this
       * stack) or an unknown index, and with a `NotSupportedError` `DOMException` when the
       * request was not forwardable. The browser raises the TypeError SYNCHRONOUSLY; this
       * pass-through is async, so it reaches you as a rejection either way and one `.catch()`
       * covers both. On a browser without the API at all it rejects with a plain Error saying so.
       *
       * A ONE-VIEW MODE IS REQUESTABLE, and requesting it is how a page goes flat: the browser
       * puts the panel in its 2D hardware state and reports that mode active. The SDK then
       * collapses every window's rig automatically (see {@link setStereoEnabled}) off the
       * resulting `renderingmodechange` — so the request itself changes nothing about your
       * rendering, and a REFUSED request changes nothing at all.
       *
       * On success the session fires `renderingmodechange` — see {@link on}. That event, not
       * this promise, is when the new mode is in effect.
       *
       * EASED BY DEFAULT (`createInline3D({modeSwitch})`). A GOING-FLAT request (`viewCount === 1`)
       * is HELD while the disparity ramps out, and forwarded only when it lands — so this promise
       * resolves when the browser actually got the request, roughly `durationMs` later, and the
       * panel flips on already-flat content. A request that a reversal drops in that window
       * rejects with an `Error` named `superseded`; nothing was ever asked of the display. Coming
       * BACK is unchanged in timing: the request goes out at once and the disparity eases in when
       * the panel reports 3D.
       *
       * @param {number} modeIndex
       * @returns {Promise<void>}
       */
      requestRenderingMode: (modeIndex) => this._requestRenderingModeEased(modeIndex, win),
      /**
       * SUGAR over {@link requestRenderingMode}, and nothing more. `false` requests the first
       * mode with `viewCount === 1 && isRequestable`; `true` requests the first with
       * `viewCount === 2 && isRequestable`. It never touches the hardware display state
       * directly — there is no such call in this API — and it never touches your rig.
       *
       * THE RIG COLLAPSE IS NOT PART OF THIS CALL. When a 1-view mode actually goes ACTIVE the
       * SDK zeroes every window's `ipdFactor`/`parallaxFactor` on the way to the layer, and
       * restores them when a 2-view mode goes active; that is driven by the
       * `renderingmodechange` event (and by the first `getRenderingModes()` read), so it happens
       * however the mode changed — this call, another tab, the shell — and a request that is
       * REFUSED leaves everything exactly as it was, in both directions.
       *
       * The flattening is a COPY pushed at the layer, never a write into your descriptor: a page
       * driving `setViewRig` every frame keeps having its rig stored intact and pushed flat, and
       * the restore is exactly the rig it last asked for. A page that never set a rig gets the
       * exact descriptor equivalent of its `virtualDisplayHeight`.
       *
       * Rejects when no such mode is listed (a plain Error naming what was looked for), and
       * otherwise exactly as `requestRenderingMode` does. Resolves to the boolean asked for —
       * the request was accepted; the mode is in force when the event says so.
       *
       * Eased by default, exactly as {@link requestRenderingMode} is: `false` ramps the disparity
       * out before the request goes anywhere, `true` requests first and eases the disparity back
       * in once the panel reports 3D, and pressing the pair in quick succession reverses cleanly
       * rather than firing a stale switch.
       *
       * @param {boolean} enabled
       * @returns {Promise<boolean>}
       */
      setStereoEnabled: (enabled) => this._setStereoEnabled(enabled, win),
      /**
       * Subscribe to one display event, re-emitted on this handle:
       *
       *   `renderingmodechange`        `{type, modeIndex, viewCount, mode, detail}`
       *   `hardwaredisplaystatechange` `{type, state:'2d'|'3d', detail}`
       *
       * They originate on the XRSession, not on the layer — so they arrive even for a window
       * whose layer is currently closed, and a page that only wants to KNOW does not have to
       * hold a live tile. `detail` is the browser's own payload, kept as-is.
       *
       * Returns an unsubscribe function; `off(type, cb)` does the same. Inert (returns a no-op)
       * on a browser without the API.
       *
       * @param {'renderingmodechange'|'hardwaredisplaystatechange'} type
       * @param {(e:object) => void} cb
       * @returns {() => void}
       */
      on: (type, cb) => this.on(type, cb),
      /** Drop a listener registered with {@link on}. */
      off: (type, cb) => this.off(type, cb),
      /**
       * BOTH display events through one callback — the older shape, kept because pages use it.
       * The callback gets the same normalised object `on()` delivers (`{type, ...}` plus
       * `detail`). Returns an unsubscribe function.
       *
       * @param {(e:{type:string, detail:any}) => void} cb
       * @returns {() => void}
       */
      onDisplayModeChange: (cb) => this._onDisplayModeChange(cb),
      // Read-only counters, for pages that want to see the load-induced mono fallback rather
      // than wait for a bug report about "blinking". Scene windows only; 0/0 elsewhere.
      // Plus (web#278) the scene's frame clock — interval and callback-time percentiles, the
      // display rate when the session reports one, and the `paced` hint. Never changes behaviour.
      stats: () => this._sceneStats(win),
      /**
       * The browser's own report for this window's layer, read live: 'pending' | 'woven' |
       * 'withheld', or null on a browser that does not report it (the attribute is absent: mac,
       * Linux, Android, Windows builds without it). 'pending' too while the window has no live
       * layer (lazy, scrolled away), matching what the browser says of a closed layer. For
       * diagnostics and pages; firstWoven/rewoven already settle on it.
       */
      get wovenState() {
        if (!hasWovenState()) return null;
        if (!win.layer) return 'pending';
        return readWovenState(win.layer);
      },
      /** The browser's why-token while `wovenState` is 'withheld' (e.g. 'no-identity'), else null. */
      get withheldReason() {
        if (!hasWovenState() || !win.layer) return null;
        return readWovenState(win.layer) === 'withheld' ? readWithheldReason(win.layer) : null;
      },
      /**
       * Resolves ONCE, never rejects: `{ woven, confirmed, reason, ms }`.
       *
       * `woven: true` — the window has drawn a stereo frame on a layer that has existed for
       * `firstWovenHoldMs` (default 1200). That is the moment to drop a poster covering the
       * canvas. On a browser without `XRDisplayLayer.wovenState` this is the browser's worst
       * case, measured by the SDK (`confirmed: false`, reason 'hold-elapsed'). On one that has it,
       * it is the browser's report: `confirmed: true`, reason 'woven', on the first 'woven' read
       * once a stereo frame is drawn, with no hold. Same page code on both.
       *
       * On the report, a layer that stays 'withheld' still settles after a cap (four holds, at
       * least 4.8 s): `woven: false, confirmed: true, reason: <withheldReason>` (or 'pending').
       * That is a level, not a loss: the canvas is NOT taken flat, and `rewoven()` keeps working.
       *
       * `woven: false` — this window will not weave: `reason` is `'layer-failed'`,
       * `'session-ended'` or `'removed'`. The SDK has already taken an image/video canvas flat,
       * and a scene's `onLayerLost` has already run. Release the poster onto the 2D fallback.
       *
       * `ms` is the time from the add*() call to settling.
       */
      get firstWoven() {
        return win.fwPromise;
      },
      /**
       * Callback form of {@link firstWoven}: `cb(result)` once, asynchronously, even when it has
       * already settled. Returns an unsubscribe function.
       */
      onFirstWoven: (cb) => {
        if (typeof cb !== 'function') throw new TypeError('[inline3d] onFirstWoven() takes a function.');
        let live = true;
        win.fwPromise.then((r) => {
          if (!live) return;
          try {
            cb(r);
          } catch (err) {
            console.error('[inline3d] onFirstWoven callback threw', err);
          }
        });
        return () => {
          live = false;
        };
      },
      /**
       * {@link firstWoven}, measured from NOW: resolves once this canvas, as it is at the call,
       * has drawn a stereo frame and then held for `firstWovenHoldMs`. For a canvas that is
       * already woven but whose rect is about to change (fullscreen, a layout resize): the
       * browser re-registers the moved rect and the same identity gap as a fresh canvas
       * applies, so cover the canvas across the change and release on this. A change of the
       * canvas's CSS size, devicePixelRatio or page position (since 1.38: a moved canvas goes
       * through the same gap; document scroll is not a move) while it is pending restarts the
       * hold (checked every frame, for every window kind), and it settles
       * anyway with `reason: 'hold-capped'` four holds after the call, so a size that never stops
       * animating cannot keep a cover up. Calling it again while pending returns the same
       * promise, restarted. Before the first join it IS `firstWoven`; on a window that will not
       * weave it resolves that `woven: false` result. Same shape, never rejects.
       *
       * On a browser with `XRDisplayLayer.wovenState` it settles on the report (`confirmed: true`,
       * reason 'woven'): on a 'woven' read that follows a 'withheld'/'pending' read seen after the
       * call, or three session frames after the last box change, so a stale 'woven' from the old
       * rect never settles it. The cap stays: a layer that never leaves 'withheld' settles `woven:
       * false, confirmed: true, reason: <withheldReason>` four holds after the call.
       */
      rewoven: () => this._rewoven(win),
    };
  }

  // ── the display (wall level) ──────────────────────────────────────────────────────────
  //
  // The panel is the DOCUMENT's, not a tile's: one display, one active rendering mode, one
  // hardware state. These four are the same calls the tile handles carry (kept there because
  // pages use them), routed through whichever window currently holds a live layer — so they
  // keep working while a lazy tile is scrolled away, as long as ANY tile is live.

  /** The panel: physical size, pixel size, the view scale it recommends. Null where there is none. */
  getDisplayInfo() {
    return this._layerCall(this._liveWindow(null), 'getDisplayInfo', 'getDisplayInfo()');
  }

  /** Every rendering mode the runtime can put this display in. See the handle's doc comment. */
  getRenderingModes() {
    return this._getRenderingModes(null);
  }

  /** Ask the runtime to switch the display to `modeIndex`. Pass-through; see the handle's doc. */
  requestRenderingMode(modeIndex) {
    return this._requestRenderingModeEased(modeIndex, null);
  }

  /** Sugar over {@link requestRenderingMode}: false -> a 1-view mode, true -> the 2-view mode. */
  setStereoEnabled(enabled) {
    return this._setStereoEnabled(enabled, null);
  }

  /**
   * The hardware display state as last REPORTED by `hardwaredisplaystatechange` — `'2d'`,
   * `'3d'`, or `null` when the browser has not said yet. Never what was last requested.
   */
  /**
   * Is anyone being tracked in front of this display right now?
   *
   *   `'tracking'`   a viewer is in the display's 3D zone.
   *   `'searching'`  the runtime's derived isTracking is FALSE — nobody is in the zone, or the
   *                  display is in an untracked / 2D mode. NOT "the tracker glitched".
   *   `'unknown'`    this browser has no tracking-state surface, or the session has ended.
   *
   * Mirrors `session.trackingState` as last read. Changes arrive as
   * `on('trackingstatechange', (state, ev) => …)`. Pages use it for "step back into view" hints;
   * `untrackedFallback: 'mono'` uses it to flatten image/video windows.
   */
  get trackingState() {
    return this._trackingState;
  }

  get hardwareDisplayState() {
    return this._hardwareDisplayState;
  }

  /** The active mode's index and view count as last read/reported. `viewCount` 0 = not read yet. */
  get activeMode() {
    return { modeIndex: this._activeModeIndex, viewCount: this._activeViewCount };
  }

  /** True while the SDK is holding every window's rig flat because a 1-view mode is active. */
  get stereoCollapsed() {
    return this._stereoCollapsed;
  }

  /**
   * The eased 2D<->3D transition, live: `{active, factor}`.
   *
   * `factor` is what every window's `ipdFactor`/`parallaxFactor` is being multiplied by on the way
   * to the layer — `1` in 3D, `0` flat, in between mid-ramp. `active` is true while a
   * page-initiated switch is in any of its phases: ramping the disparity out, holding the ->2D
   * request until it lands, waiting for the panel to report 3D, or easing back in.
   *
   * Read-only and purely informational — a page that wants to grey a button or cross-fade some 2D
   * chrome alongside the panel can, and one that does not care never has to look. The SDK adds no
   * UI of its own for this, and never will: which key or button toggles the display is the page's.
   */
  get modeSwitch() {
    return { active: this._msTransitionActive(), factor: this._stereoFactor };
  }

  /**
   * The multiplier on every rendered scene's stereo depth, on top of what the page authored: 1 =
   * as authored (the default), 0 = flat. See {@link setDepthScale}.
   */
  get depthScale() {
    return this._depthScale;
  }

  /**
   * True while {@link depthScale} has something to act on: this browser takes view rigs, the
   * display is not in a 2D mode, and the page has at least one rendered scene (a model, a splat,
   * an addScene window). Photos and videos carry their depth in the picture and do not count.
   */
  get depthScaleAvailable() {
    if (!this._running || !hasViewRig() || this._stereoCollapsed) return false;
    for (const win of this._windows.values()) if (takesDepthScale(win)) return true;
    return false;
  }

  /**
   * Scale the depth of every rendered scene on this wall, now and for scenes added later: each
   * window's `ipdFactor` and `parallaxFactor` are multiplied by `k` together on the way to the
   * layer, so the point on the glass stays where it is and the look-around shrinks with the
   * stereo. The page's own rigs are never written to. Applied from the next frame. Fires
   * `depthscalechange`. Not remembered: `@displayxr/inline3d/depth-control` does that.
   */
  setDepthScale(k) {
    if (typeof k !== 'number' || !Number.isFinite(k) || k < 0) {
      throw new RangeError(`[inline3d] setDepthScale() takes a finite number >= 0 (got ${String(k)}).`);
    }
    if (k === this._depthScale) return;
    this._depthScale = k;
    for (const win of this._windows.values()) if (takesDepthScale(win)) this._pushViewRig(win);
    this._emitDepthScale();
  }

  _emitDepthScale() {
    this._depthScaleAvailable = this.depthScaleAvailable;
    this._emitDisplay({ type: DEPTH_SCALE_EVENT, scale: this._depthScale, available: this._depthScaleAvailable });
  }

  /** Tell listeners when `depthScaleAvailable` moved (a scene came or went, 2D <-> 3D, the end). */
  _checkDepthScaleAvailable() {
    if (this.depthScaleAvailable !== this._depthScaleAvailable) this._emitDepthScale();
  }

  close() {
    try {
      this.session.end();
    } catch {
      /* end() also fires our 'end' handler → _teardown */
    }
    this._teardown();
  }

  // ── internals ───────────────────────────────────────────────────────────────────────

  // ── view rig + display modes ──────────────────────────────────────────────────────────

  /**
   * The rig this window's layer should actually be holding right now: what the page asked for,
   * scaled by the manager's current stereo factor (0 while a 1-view mode is active, 1 in 3D, and
   * everything between during an eased transition) and, for a rendered scene, by `depthScale`. Null means "say nothing" — leave the browser
   * on the `virtualDisplayHeight` shorthand it was built with.
   *
   * Used in BOTH directions (push at a live layer, build a new one), which is the point: a tile
   * that scrolls away and rebuilds while stereo is off must not come back in 3D.
   */
  _effectiveViewRig(win) {
    const depth = takesDepthScale(win) ? this._depthScale : 1;
    if (this._stereoFactor >= 1 && depth === 1) {
      // `stereoSynthRig`: this window never had a rig of its own, so going flat had to SEND one
      // (there is no way to say "the default, but flat" as a scalar). Coming back therefore has
      // to send the un-flat version explicitly too — returning null here would leave the layer
      // holding the flattened rig forever. The descriptor it sends is the exact equivalent of the
      // `virtualDisplayHeight` the layer was built with, so nothing about the framing moves.
      return win.viewRig || (win.stereoSynthRig ? defaultDisplayRig(win) : null);
    }
    // Going flat has to SEND a descriptor even for a window that never had a rig of its own
    // (there is no way to say "the default, but flat" as a scalar), and that fact has to be
    // remembered: coming back must then send the un-flat version explicitly, or the layer would
    // hold the flattened rig forever. Recorded here rather than in the collapse itself because a
    // window CREATED while the panel is already flat goes down this path on its first activate.
    if (!win.viewRig) win.stereoSynthRig = true;
    return scaledRig(win.viewRig || defaultDisplayRig(win), this._stereoFactor * depth);
  }

  /**
   * Latch (or release) the manager-wide rig collapse and push every window's rig again.
   *
   * Driven ONLY by what the display reports — the first `getRenderingModes()` read and every
   * `renderingmodechange` — never by a request. That is what makes a refused request a no-op in
   * both directions: nothing here runs unless the mode actually changed.
   *
   * THE REPORT OWNS THE FACTOR ONLY WHEN THE SEQUENCER DOES NOT. A mode change the page did not
   * ask for (another tab, the shell, a panel that opened flat) snaps, because there is nothing to
   * ramp FROM — the transition is a page-initiated aesthetic, not a correctness step. The two
   * exceptions are the two halves of a page-initiated switch: while a ramp is in flight it owns
   * the factor outright, and a report of 3D that a `->3D` request armed starts the up-ramp here
   * rather than snapping (the whole reason that request fires first and eases second).
   */
  _setStereoCollapsed(collapsed) {
    const next = !!collapsed;
    if (this._stereoCollapsed === next) return;
    this._stereoCollapsed = next;
    if (next) noteAutoCollapse();
    if (!next && this._msArmedUp) {
      this._msArmedUp = false;
      this._startUpRamp(); // the panel is in 3D at last — ease the disparity back in
    } else if (!this._modeSwitch.active()) {
      this._stereoFactor = next ? 0 : 1;
    }
    for (const win of this._windows.values()) {
      // Diagnostics only: the factors that were in force when the panel went flat. The restore
      // itself just re-pushes `win.viewRig`, which was never mutated.
      if (next) {
        const rig = win.viewRig || defaultDisplayRig(win);
        win.stereoSaved = { ipdFactor: rig.ipdFactor, parallaxFactor: rig.parallaxFactor };
      } else {
        win.stereoSaved = null;
      }
      this._pushViewRig(win);
    }
    this._checkDepthScaleAvailable();
  }

  /**
   * Push the effective rig at the live layer. Returns whether it reached one — the boolean
   * `handle.setViewRig` documents ("false = stored, and it will build the next layer").
   */
  _pushViewRig(win) {
    if (!hasViewRig()) {
      noteNoViewRig();
      return false;
    }
    if (!win.layer) return false;
    const rig = this._effectiveViewRig(win);
    try {
      win.layer.setViewRig(rig);
      return true;
    } catch {
      // A closed layer or a descriptor the browser refused. Neither is worth throwing over in a
      // per-frame call — the window keeps weaving on the rig it already has.
      return false;
    }
  }

  /**
   * Forward one display-mode call to this window's live layer, as a promise.
   *
   * Two ways it cannot proceed, and they are DIFFERENT failures worth different messages: the
   * browser has no such API at all (nothing will ever make this work — check
   * `inline3dDisplayModesSupported()` first), or the API is there but this window has no live
   * layer yet (lazy mode, scrolled away, or called before the first activation — try again once
   * the tile is on screen). Neither throws synchronously: these sit behind click handlers and a
   * rejected promise is what a page can actually handle.
   */
  _layerCall(win, method, label, args = []) {
    if (method === 'getDisplayInfo') {
      // One read in flight per layer: the SDK's own first-layer read (wall.displayInfo) and a
      // page's call made at the same time share it rather than asking the browser twice.
      const layer = win && win.layer;
      if (layer && win.diPending && win.diPending.layer === layer) return win.diPending.p;
      const p = this._layerCallRaw(win, method, label, args).then(
        (r) => {
          if (win && win.diPending && win.diPending.p === p) win.diPending = null;
          this._noteDisplayInfo(r);
          return r;
        },
        (e) => {
          if (win && win.diPending && win.diPending.p === p) win.diPending = null;
          throw e;
        },
      );
      if (layer) win.diPending = { layer, p };
      return p;
    }
    return this._layerCallRaw(win, method, label, args);
  }

  _layerCallRaw(win, method, label, args = [], waitedForLayer = false) {
    if (!hasDisplayModes()) {
      return Promise.reject(
        new Error(
          `[inline3d] ${label} needs a DisplayXR Browser with the display-mode API ` +
            '(XRDisplayLayer.getDisplayInfo/getRenderingModes/requestRenderingMode). ' +
            'Gate on inline3dDisplayModesSupported().'
        )
      );
    }
    // Lazy mode, just added: the observer has not reported yet, so the layer does not exist YET
    // (it is built on the first report when the tile is on screen). The natural call site, right
    // after add*() in the same task, used to land here and fail although the layer came up a few
    // ms later. Wait for that report (capped, as the first-frame wait is), then ask once.
    if (win && !win.layer && win.ioPending && !waitedForLayer) {
      return new Promise((resolve) => {
        const t = setTimeout(resolve, this._layerFramedCap(win));
        win.layerWaiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      }).then(() => this._layerCallRaw(win, method, label, args, true));
    }
    // `win` is null when the WALL-level call ran with no window live at all — the same failure
    // as a window whose layer is closed, and the same message covers both.
    if (!win || !win.layer) {
      return Promise.reject(
        new Error(
          `[inline3d] ${label} needs a live weave layer, and this window has none right now ` +
            '(lazy mode closes the layer while the tile is off screen). Call it once the tile ' +
            'is visible, or create the manager with { lazy: false }.'
        )
      );
    }
    // A layer that has not delivered a frame yet answers getDisplayInfo() with null and
    // getRenderingModes() with an empty list, and null is documented as "no glasses-free
    // display". A page that asks right after add*() (the natural place) would be told there is
    // no display. So wait for this layer's release signal (see _tickLayerFramed) and ask then.
    // Capped at the first-woven cap, so a layer that never frames still answers (null/empty, as
    // a real absence). Re-entered after the wait: the layer may have closed (-> the rejection
    // above) or been rebuilt (-> wait for the new one) meanwhile.
    const deferred = LAYER_CALLS_AFTER_FIRST_FRAME.has(method);
    if (deferred && !win.layerFramed && this._layerReadPending(win)) {
      return this._whenLayerFramed(win).then(() => this._layerCallRaw(win, method, label, args));
    }
    // Wrapped so a SYNCHRONOUS throw from the browser (requestRenderingMode raises TypeError
    // that way for a non-2-view mode) arrives as a rejection like every other failure.
    let p;
    try {
      p = Promise.resolve(win.layer[method](...args));
    } catch (e) {
      return Promise.reject(e);
    }
    if (!LAYER_READS_RETRIED_WHEN_EMPTY.has(method) || !this._layerReadPending(win)) return p;
    // Released, but not answered for real yet on this layer. The weave session can trail the
    // release signal, so a null / empty answer before the cap is "not ready", never returned:
    // wait for the next release signal (the next 'woven' read, or the next stereo frame) and ask
    // again. The first real answer marks the layer answered, and later calls go straight through.
    const layer = win.layer;
    return p.then((r) => {
      if (win.layer !== layer) return r; // that layer's own answer; the window moved on
      if (!isEmptyLayerAnswer(r)) {
        win.lfAnswered = true;
        return r;
      }
      if (!this._layerReadPending(win)) return r; // at the cap: null / [] is a real absence
      return this._whenLayerFramed(win).then(() => this._layerCallRaw(win, method, label, args));
    });
  }

  /** The first-frame wait cap: the first-woven cap (four holds, never under four default holds). */
  _layerFramedCap(win) {
    return REWOVEN_MAX_HOLDS * Math.max(win.fwHoldMs, FIRST_WOVEN_HOLD_MS);
  }

  /**
   * Is a display read on `win` still owed a real answer by its current layer — not yet answered
   * non-empty, and the cap not passed? (Whether it waits for the FIRST release is `layerFramed`.)
   */
  _layerReadPending(win) {
    if (!win.layer || win.lfAnswered || win.lfCapped) return false;
    if (nowMs() - win.lfAt >= this._layerFramedCap(win)) {
      win.lfCapped = true;
      return false;
    }
    return true;
  }

  /**
   * Resolves once `win`'s current layer has delivered its first frame, when the layer goes away
   * or is rebuilt, or at the cap (measured from the layer's construction, as firstWoven's is).
   * Never rejects. The cap is checked per session frame on the same clock as firstWoven, and
   * backed by a real timer for a session whose frames have stopped altogether.
   */
  _whenLayerFramed(win) {
    return new Promise((resolve) => {
      const layer = win.layer;
      const waiter = { resolve, timer: null };
      const left = Math.max(0, this._layerFramedCap(win) - (nowMs() - win.lfAt));
      waiter.timer = setTimeout(() => {
        const i = win.framedWaiters.indexOf(waiter);
        if (i >= 0) win.framedWaiters.splice(i, 1);
        if (win.layer === layer) win.lfCapped = true;
        resolve();
      }, left);
      if (waiter.timer && typeof waiter.timer.unref === 'function') waiter.timer.unref();
      win.framedWaiters.push(waiter);
    });
  }

  /**
   * Per session frame, after the draw, until the current layer has framed and while reads wait.
   * The release signal: where the browser reports `wovenState`, a 'woven' read (a 'withheld'
   * read right after construction comes before the weave session can answer, so it does not
   * count); elsewhere, a frame once this layer has carried a stereo frame (the firstWoven signal,
   * with no hold). Every such frame releases the waiting reads, so a read that came back empty
   * is asked again on the next one. Capped at _layerFramedCap from the layer's construction.
   */
  _tickLayerFramed(win) {
    const ws = win.wsLive ? readWovenState(win.layer) : null;
    if (ws ? ws === 'woven' : win.lfStereo) this._noteLayerFramed(win, true);
    else if (win.framedWaiters.length && !this._layerReadPending(win)) this._noteLayerFramed(win, false);
  }

  /** The layer framed (mark = true), or went away / capped (false): release every waiting read. */
  _noteLayerFramed(win, mark = true) {
    if (mark) win.layerFramed = true;
    const ws = win.framedWaiters.splice(0);
    for (const w of ws) {
      clearTimeout(w.timer);
      w.resolve();
    }
  }

  /** The first window currently holding a live layer, or null. Every display call needs one. */
  _liveWindow(preferred) {
    if (preferred && preferred.layer) return preferred;
    for (const win of this._windows.values()) if (win.layer) return win;
    return preferred || null;
  }

  /**
   * `getRenderingModes()` with the manager's cache kept honest — every read updates the list the
   * event path looks `viewCount` up in, and the first one PRIMES the display state (a page can
   * open with the panel already flat, and the rig has to be collapsed for that too).
   */
  async _getRenderingModes(win) {
    const list = await this._layerCall(
      this._liveWindow(win),
      'getRenderingModes',
      'getRenderingModes()'
    );
    const modes = Array.isArray(list) ? list : [];
    this._modes = modes;
    const active = modes.find((m) => m.isActive);
    if (active) {
      this._activeModeIndex = active.modeIndex;
      this._activeViewCount = active.viewCount;
      if (active.viewCount === 1 || active.viewCount === 2) {
        this._setStereoCollapsed(active.viewCount === 1);
      }
    }
    this._primedDisplayState = true;
    return list;
  }

  /** `requestRenderingMode()` — a pass-through; see the handle's doc comment for the contract. */
  _requestRenderingMode(modeIndex, win) {
    return this._layerCall(
      this._liveWindow(win),
      'requestRenderingMode',
      'requestRenderingMode()',
      [modeIndex]
    );
  }

  // ── the eased 2D<->3D transition ──────────────────────────────────────────────────────
  //
  // Every PAGE-INITIATED mode request goes through here; a mode change reported from elsewhere
  // does not (see _setStereoCollapsed). The asymmetry below is the whole helper, and it is the
  // native `dxr::ModeSwitch` contract, unchanged:
  //
  //   -> 2D : ramp the disparity out FIRST, and fire the request only when it lands, so the panel
  //           flips on already-flat content instead of snapping a stereo image flat.
  //   -> 3D : fire the request FIRST and ease the disparity in afterwards — and in the browser,
  //           only once the panel REPORTS 3D, because until then the disparity would be going up
  //           on a flat panel, which is the double-image the whole mode API exists to prevent.
  //
  // Everything else is fall-through: the sequencer disabled, a browser with no `setViewRig` (there
  // is nothing to ramp), an unknown target or current view count, a `viewCount > 2` mode the
  // browser will refuse anyway, and a same-dimensionality change (2D->2D, 3D->3D) which needs no
  // flatten at all.

  /** True while a page-initiated transition is in flight in any of its phases. */
  _msTransitionActive() {
    return this._modeSwitch.active() || this._msArmedUp || this._msFire !== null;
  }

  /**
   * `requestRenderingMode()` with the transition applied. Resolves when the request has actually
   * been FORWARDED to the browser (so, for a ->2D switch, after the ramp) and rejects exactly as
   * the pass-through does — plus one new failure: an `Error` named `superseded` when a second
   * request replaced this one before it ever fired.
   */
  async _requestRenderingModeEased(modeIndex, win) {
    if (!this._msEnabled || !hasViewRig()) return this._requestRenderingMode(modeIndex, win);
    // The mode table is what says whether this index is 2D or 3D. It is normally already cached
    // (the first activation primes it), and a read that fails just means the sequencer has no
    // opinion — the request still goes out.
    let modes = this._modes;
    if (!Array.isArray(modes) || modes.length === 0) {
      try {
        modes = await this._getRenderingModes(win);
      } catch {
        modes = null;
      }
    }
    const target = (Array.isArray(modes) ? modes : []).find((m) => m && m.modeIndex === modeIndex);
    const targetViews = target && Number.isFinite(target.viewCount) ? target.viewCount : 0;
    const currentViews = this._activeViewCount;
    if (targetViews < 1 || targetViews > 2 || currentViews < 1) {
      return this._requestRenderingMode(modeIndex, win);
    }
    if (targetViews === 1) {
      if (currentViews === 1) return this._requestRenderingMode(modeIndex, win); // 2D -> 2D
      return this._rampDownThenRequest(modeIndex, win);
    }
    return this._requestThenRampUp(modeIndex, win);
  }

  /**
   * 3D -> 2D. Ramp the disparity to 0, THEN forward the request (see _advanceModeSwitch, which is
   * what actually fires it). The returned promise is the page's, and it settles on the forwarded
   * request — so `await wall.setStereoEnabled(false)` still means "the browser has it".
   *
   * A second ->2D request for the SAME mode mid-ramp is idempotent: the page gets the promise
   * already in flight rather than a superseded rejection, because mashing one button twice is not
   * an error. A different target retargets from the CURRENT disparity, seamlessly.
   */
  _rampDownThenRequest(modeIndex, win) {
    if (this._msFire && this._msFire.modeIndex === modeIndex) return this._msFire.promise;
    this._settlePendingDown('superseded', `a request for mode ${modeIndex} replaced it`);
    const pending = { modeIndex, win, resolve: null, reject: null, promise: null };
    pending.promise = new Promise((resolve, reject) => {
      pending.resolve = resolve;
      pending.reject = reject;
    });
    this._msFire = pending;
    this._modeSwitch.request({
      targetMode: modeIndex,
      targetViewCount: 1,
      currentMode: this._activeModeIndex,
      currentViewCount: this._activeViewCount,
      // The value ON SCREEN right now: the ramp's own output mid-flight, and the page's steady
      // rig (factor 1) when idle. Passing the sequencer's internal 0 while idle is the classic
      // first-press snap — there would be nothing to ramp down from.
      current: this._stereoFactor,
      steady: 1,
    });
    this._msLastMs = nowMs();
    this._armModeSwitchTick();
    return pending.promise;
  }

  /**
   * -> 3D. Forward the request NOW (the browser needs the panel moving before the disparity can
   * mean anything), then ease the disparity in — starting only when the panel REPORTS 3D, which
   * is `_setStereoCollapsed(false)` releasing the latch.
   *
   * The one case that does not wait: a REVERSAL of a ramp-down that never fired. The panel never
   * left 3D, so there is no report coming; the disparity just walks back up from wherever the
   * ramp got to, and the stale 2D request is dropped rather than fired.
   */
  _requestThenRampUp(modeIndex, win) {
    const reversal = this._msFire !== null;
    const noopReversal = reversal && modeIndex === this._activeModeIndex;
    this._settlePendingDown('superseded', `a request for mode ${modeIndex} reversed it`);
    // A reversal back to the mode that is STILL active asks the browser for nothing: the runtime
    // never changed mode, so the only thing owed is the disparity.
    const forwarded = noopReversal
      ? Promise.resolve(undefined)
      : this._requestRenderingMode(modeIndex, win);
    if (this._stereoFactor < 1) {
      if (this._stereoCollapsed) {
        // The panel is really flat: hold at 0 and wait for it to say otherwise.
        this._msArmedUp = true;
        this._modeSwitch.cancel();
        this._stereoFactor = 0;
      } else {
        this._startUpRamp();
      }
    }
    return forwarded.catch((err) => {
      // Refused. Nothing about the panel moved, so neither may the disparity: drop the armed
      // up-ramp and settle back on whatever the display last REPORTED.
      if (this._msArmedUp) {
        this._msArmedUp = false;
        if (!this._modeSwitch.active()) this._stereoFactor = this._stereoCollapsed ? 0 : 1;
      }
      throw err;
    });
  }

  /**
   * Start (or restart) the up-ramp from the current disparity to the page's steady rig. Used both
   * when the panel reports 3D after a `->3D` request and when a ->2D request was REFUSED — a
   * refusal must leave the page in 3D, not flat.
   *
   * No request is ever fired from here: whatever there was to send went out before the ramp
   * started, which is why `_msFire` is empty by construction.
   */
  _startUpRamp() {
    this._settlePendingDown('superseded', 'the display returned to 3D');
    this._modeSwitch.request({
      targetMode: this._activeModeIndex,
      targetViewCount: 2,
      currentMode: this._activeModeIndex, // equal ⇒ the sequencer fires nothing
      currentViewCount: 2,
      current: this._stereoFactor,
      steady: 1,
    });
    this._msLastMs = nowMs();
    this._armModeSwitchTick();
  }

  /** Settle a held ->2D request that will now never fire. Never throws into the caller. */
  _settlePendingDown(name, why) {
    const pending = this._msFire;
    if (!pending) return;
    this._msFire = null;
    const err = new Error(
      `[inline3d] the request for rendering mode ${pending.modeIndex} was never forwarded: ${why}. ` +
        'A ->2D switch is held until the disparity has ramped out, so a request that is reversed ' +
        'or replaced in that window is dropped rather than fired late.'
    );
    err.name = name;
    pending.reject(err);
  }

  /**
   * Advance the transition by WALL-CLOCK dt and act on what it says. Called from the session's
   * frame loop and from the fallback tick; both are safe because the ramp is time-based, so a
   * double advance in one frame moves it by dt = 0.
   *
   * Rigs are pushed only when the factor actually MOVED — an idle manager must not re-push every
   * frame, and a landed ramp pushes its last value once.
   */
  _advanceModeSwitch() {
    if (!this._modeSwitch.active()) {
      this._msLastMs = null;
      this._disarmModeSwitchTick();
      return;
    }
    const now = nowMs();
    const dt = typeof this._msLastMs === 'number' ? Math.max(0, (now - this._msLastMs) / 1000) : 0;
    this._msLastMs = now;
    const out = this._modeSwitch.update(dt);
    if (out.factor !== this._stereoFactor) {
      this._stereoFactor = out.factor;
      for (const win of this._windows.values()) this._pushViewRig(win);
    }
    if (out.fire && this._msFire) {
      const pending = this._msFire;
      this._msFire = null;
      this._requestRenderingMode(pending.modeIndex, pending.win).then(
        (v) => pending.resolve(v),
        (err) => {
          // The panel refused to go flat, so the page must not be left flat either — ease the
          // disparity back to steady before handing the rejection on.
          this._startUpRamp();
          pending.reject(err);
        }
      );
    }
    if (!this._modeSwitch.active()) {
      this._msLastMs = null;
      this._disarmModeSwitchTick();
    }
  }

  /**
   * A timer that advances the ramp when SESSION FRAMES are not arriving. The frame loop is the
   * normal driver, but a held ->2D request must not sit forever because every tile scrolled away,
   * the tab went background, or the page simply has no live layer — the page awaited a promise
   * and the browser is owed a request.
   */
  _armModeSwitchTick() {
    if (this._msTick !== null || typeof setTimeout !== 'function') return;
    this._msTick = setTimeout(() => {
      this._msTick = null;
      if (!this._running) return;
      this._advanceModeSwitch();
      if (this._modeSwitch.active()) this._armModeSwitchTick();
    }, MODE_SWITCH_TICK_MS);
  }

  _disarmModeSwitchTick() {
    if (this._msTick === null) return;
    if (typeof clearTimeout === 'function') clearTimeout(this._msTick);
    this._msTick = null;
  }

  /**
   * The sugar behind `setStereoEnabled` — pick a mode by view count and request it. Nothing
   * else: the rig follows the resulting `renderingmodechange` (eased, when a transition is
   * configured), not this call.
   */
  async _setStereoEnabled(enabled, win) {
    const want = enabled ? 2 : 1;
    const modes = await this._getRenderingModes(win);
    const list = Array.isArray(modes) ? modes : [];
    const mode = list.find((m) => m.viewCount === want && m.isRequestable);
    if (!mode) {
      throw new Error(
        `[inline3d] setStereoEnabled(${!!enabled}) found no requestable ${want}-view mode on ` +
          `this display (${list.length} mode(s) listed). It is sugar over requestRenderingMode() ` +
          'and cannot invent one — read getRenderingModes() and drive the list yourself.'
      );
    }
    // Already there ⇒ the request would be a no-op... UNLESS a transition is in flight, in which
    // case this is the user reversing the toggle and the disparity still has to walk back. Taking
    // the early-out there would leave a page that pressed 2D then 3D stuck part-way flat.
    if (mode.isActive && !this._msTransitionActive()) return !!enabled;
    await this._requestRenderingModeEased(mode.modeIndex, win);
    return !!enabled;
  }

  // ── display events ────────────────────────────────────────────────────────────────────

  /**
   * Subscribe the manager ONCE to each session event and fan out from there. One subscription
   * per document rather than one per caller, because the SDK has to act on these itself (the
   * automatic rig collapse) whether or not the page is listening.
   */
  _bindDisplayEvents() {
    const session = this.session;
    if (!session || typeof session.addEventListener !== 'function') return;
    if (!hasDisplayModes()) return;
    session.addEventListener('renderingmodechange', (e) => {
      this._onRenderingModeChange(e).catch(() => {});
    });
    session.addEventListener('hardwaredisplaystatechange', (e) => {
      this._onHardwareDisplayStateChange(e).catch(() => {});
    });
  }

  /**
   * The hardware display state moved. The browser's event is payload-free (an XRSessionEvent),
   * so the state is READ, not parsed: under the mode-only contract the page-facing active mode's
   * `hardwareDisplay3D` IS the hardware state by construction (a 1-view mode is presented for
   * exactly as long as the hardware is in the state it declares; a 2-view mode's default state
   * is what the runtime restored). A payload, if a future browser adds one, wins over the read.
   */
  _onHardwareDisplayStateChange(e) {
    const stated = eventHardwareState(e);
    const detail = eventDetail(e);
    const deliver = (state) => {
      if (state) this._hardwareDisplayState = state;
      this._emitDisplay({
        type: 'hardwaredisplaystatechange',
        state: state || this._hardwareDisplayState,
        detail,
      });
    };
    // A stated payload is delivered synchronously (a page can act in the same task); the
    // browser's payload-free event is delivered once the table has been read below.
    if (stated) deliver(stated);
    // Re-read the table either way and adopt what it says the active mode is. This is what
    // carries the 1-view -> 2-view RETURN: the browser presents a 1-view mode on top of the
    // runtime's unchanged 2-view mode, so when the page asks for the 2-view mode back the
    // runtime has no mode change to report and fires no renderingmodechange - only the
    // hardware moves. Read here, that return still restores the rig, and in the right order
    // (hardware back in 3D first, then the parallax comes back).
    // _getRenderingModes adopts the active mode (and moves the rig) itself; remember what was
    // active BEFORE the read so a change can still be told to the page afterwards.
    const prevIndex = this._activeModeIndex;
    const prevViews = this._activeViewCount;
    return this._getRenderingModes(null)
      .then((list) => {
        const active = (Array.isArray(list) ? list : []).find((m) => m.isActive) || null;
        if (active && (active.modeIndex !== prevIndex || active.viewCount !== prevViews)) {
          this._emitDisplay({
            type: 'renderingmodechange',
            modeIndex: this._activeModeIndex,
            viewCount: this._activeViewCount || null,
            mode: active,
            detail: null,
          });
        }
        if (!stated) {
          const read = active && typeof active.hardwareDisplay3D === 'boolean' ? (active.hardwareDisplay3D ? '3d' : '2d') : null;
          deliver(read);
        }
      })
      .catch(() => {
        // no live layer / no API: the stated payload already went out; a payload-free event is
        // still delivered with whatever was last known.
        if (!stated) deliver(null);
      });
  }

  /**
   * A rendering mode went active. Two jobs, in this order: learn its VIEW COUNT (which is what
   * the rig collapse turns on, and which only the mode list carries), then tell the page.
   *
   * The list is re-read rather than trusted from cache — it is the runtime's, and a mode can
   * change under us — but the read is best-effort: with no live layer the index the event
   * carried is all there is, and the event is still worth delivering.
   */
  async _onRenderingModeChange(e) {
    const detail = eventDetail(e);
    const evIndex = eventModeIndex(e);
    let mode = null;
    try {
      const list = await this._getRenderingModes(null);
      const arr = Array.isArray(list) ? list : [];
      mode = (evIndex >= 0 ? arr.find((m) => m.modeIndex === evIndex) : null) || arr.find((m) => m.isActive) || null;
    } catch {
      /* no live layer / no API — fall through to what the event itself said */
    }
    if (mode) {
      this._activeModeIndex = mode.modeIndex;
      this._activeViewCount = mode.viewCount;
    } else if (evIndex >= 0) {
      this._activeModeIndex = evIndex;
    }
    // Only ever driven by a REPORTED view count. An unknown one (the read failed) leaves the rig
    // exactly as it is — half-collapsing on a guess is worse than being one event late.
    if (this._activeViewCount === 1 || this._activeViewCount === 2) {
      this._setStereoCollapsed(this._activeViewCount === 1);
    }
    this._emitDisplay({
      type: 'renderingmodechange',
      modeIndex: this._activeModeIndex,
      viewCount: this._activeViewCount || null,
      mode,
      detail,
    });
  }

  /**
   * Deliver one normalised event to every listener. A throwing page handler is contained.
   *
   * `args` overrides what the callback is CALLED with (the event object still selects the listener
   * set): `trackingstatechange` leads with the state string, because a page listening to it wants
   * the one value and not a wrapper.
   */
  _emitDisplay(ev, args) {
    const set = this._displayListeners.get(ev.type);
    if (!set) return;
    const argv = args || [ev];
    for (const cb of [...set]) {
      try {
        cb(...argv);
      } catch (err) {
        console.error(`[inline3d] ${ev.type} listener threw`, err);
      }
    }
  }

  /**
   * Listen for `renderingmodechange` / `hardwaredisplaystatechange` / `trackingstatechange` on
   * this manager. See the handle's `on()` doc for the payload shapes — the tracking callback is
   * handed the STATE STRING first: `(state, { type, state })`. Returns an unsubscribe function.
   *
   * Subscribing to `trackingstatechange` on a browser with no tracking state is legal and silent:
   * the listener is kept, nothing fires it, and `trackingState` stays 'unknown'.
   */
  on(type, cb) {
    if (typeof cb !== 'function') throw new TypeError('[inline3d] on() takes (type, function).');
    if (!MANAGER_EVENTS.includes(type)) {
      throw new TypeError(
        `[inline3d] on() knows ${MANAGER_EVENTS.join(' / ')}, got ${JSON.stringify(type)}.`
      );
    }
    let set = this._displayListeners.get(type);
    if (!set) this._displayListeners.set(type, (set = new Set()));
    set.add(cb);
    if (type === LIFT_EVENT) this._armLiftObserver();
    return () => this.off(type, cb);
  }

  /**
   * Watch `dxr-lift` across the document for `liftchange` (see LIFT_EVENT). Armed by the first
   * liftchange listener only, so a page that never asks pays nothing. Light DOM only: an element
   * inside a shadow root is not observed.
   */
  _armLiftObserver() {
    if (this._liftObserver || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    const root = document.documentElement;
    if (!root) return;
    this._liftObserver = new MutationObserver((records) => {
      for (const r of records) {
        const el = r.target;
        const state = el.getAttribute ? el.getAttribute(LIFT_ATTR) : null;
        if (state === r.oldValue) continue;
        const ev = { type: LIFT_EVENT, element: el, on: state !== null, state };
        this._emitDisplay(ev, [ev]);
      }
    });
    this._liftObserver.observe(root, { subtree: true, attributes: true, attributeFilter: [LIFT_ATTR], attributeOldValue: true });
  }

  /** Drop a listener registered with {@link on}. */
  off(type, cb) {
    const set = this._displayListeners.get(type);
    if (set) set.delete(cb);
  }

  /** Both display events through one callback — the older shape. Returns an unsubscribe. */
  _onDisplayModeChange(cb) {
    if (typeof cb !== 'function') {
      throw new TypeError('[inline3d] onDisplayModeChange() takes a function.');
    }
    const offs = DISPLAY_EVENTS.map((type) => this.on(type, cb));
    return () => {
      for (const off of offs) off();
    };
  }

  // ── undock ────────────────────────────────────────────────────────────────────────────

  /**
   * Re-read `layer.getUndockCapabilities()` into `wall.undock`.
   *
   * `undock` starts as `{model:false, splat:false}` on a browser that HAS the API, because the
   * capabilities can only be read off a live layer and there is none at create time — false is
   * the honest pre-read value ("not known to work"), and `null` is reserved for the thing a page
   * actually branches on: no `XRDisplayLayer.undock` at all. Called automatically on the first
   * layer activation; call it again whenever a page wants a fresh answer.
   *
   * @returns {Promise<{model:boolean, splat:boolean}|null>}
   */
  async refreshUndock() {
    if (!hasUndock()) return (this.undock = null);
    const win = this._liveWindow(null);
    if (!win || !win.layer || typeof win.layer.getUndockCapabilities !== 'function') {
      return this.undock;
    }
    try {
      const caps = await win.layer.getUndockCapabilities();
      this.undock = { model: !!(caps && caps.model), splat: !!(caps && caps.splat) };
    } catch {
      /* a refusal is not a capability change — keep the last answer */
    }
    return this.undock;
  }

  _register(canvas, kind, opts) {
    if (this._windows.has(canvas)) this._remove(canvas);
    // Own compositing layer: makes the canvas a distinct quad the weave can track. Harmless
    // when the compositor would have promoted it anyway. The page's own inline values are kept
    // on the window and put back when it is removed or the session ends (_restoreCanvasStyle).
    const priorStyle = { willChange: canvas.style.willChange || '', transform: canvas.style.transform || '' };
    canvas.style.willChange = PROMOTE_WILL_CHANGE;
    canvas.style.transform = PROMOTE_TRANSFORM;
    const win = {
      canvas,
      priorStyle,
      kind,
      layer: null,
      img: null,
      video: null,
      onFrame: null,
      // Scene windows only (addScene's `onLayerLost`): the layer went away for good. See
      // _notifyLayerLost — `layerLostSent` keeps it one-shot per loss. Read from the options
      // HERE rather than after `_register` returns, because a non-lazy window activates (and can
      // therefore already fail to build its layer) inside this call.
      onLayerLost: typeof opts.onLayerLost === 'function' ? opts.onLayerLost : null,
      layerLostSent: false,
      // Scene windows only (addScene's `onResize`): called inside the ResizeObserver callback, so
      // a page-drawn window can resize its store and draw before the paint. Read here for the same
      // reason as onLayerLost: a non-lazy window starts its size watch inside this call.
      onResize: kind === 'scene' && typeof opts.onResize === 'function' ? opts.onResize : null,
      resizeBox: null,
      inResize: false,
      ready: null,
      ownsBuffer: kind !== 'scene',
      cornerRadius: opts.cornerRadius || 0,
      feather: opts.feather || 0,
      reqW: opts.width || 0,
      reqH: opts.height || 0,
      virtualDisplayHeight: opts.virtualDisplayHeight || 0,
      // The rig this window's NEXT layer is built with. Latest wins, and it is kept on the
      // window rather than only pushed at the live layer because the lazy lifecycle destroys
      // and rebuilds layers behind the page's back: a tile that scrolls away and back would
      // otherwise silently revert to the default display rig mid-scene.
      viewRig: opts.viewRig || null,
      // Does this window's picture depend on where the viewer stands? A still or video stereo
      // pair does not (default true for 'image'/'video'); a live scene does (default false — look-
      // around is the point). Declared to the browser, never enforced: the SDK paints the same
      // pixels either way. Kept on the window, like viewRig, so a lazily rebuilt layer gets it.
      // One exception to the image/video default: under `untrackedFallback: 'mono'` the page has
      // asked to follow the viewer's tracking state, and a viewer-independent page locates for no
      // viewer, so its tracking state would never move. An explicit option still wins.
      viewerIndependent:
        opts.viewerIndependent === undefined
          ? kind !== 'scene' && this._untrackedFallback !== 'mono'
          : opts.viewerIndependent === true,
      // Which one-time rig warnings this window has given (setViewRig / opts.viewRig), and
      // whether its 'withheld' reason has been logged. Diagnostics only.
      rigWarned: new Set(),
      orbitHint: {},
      warnedWithheld: false,
      // The automatic 1-view collapse (the latch itself is manager-wide — the mode is the
      // display's, not this window's). `stereoSaved` records the factors in force when the panel
      // went flat, for diagnostics; the restore just re-pushes `viewRig`, which the flattening
      // never touched. `stereoSynthRig` records that this window's LAYER has been handed an
      // explicit rig at least once, so coming back has to send the un-flat one explicitly.
      stereoSaved: null,
      stereoSynthRig: false,
      observeEl: opts.observe || canvas,
      ctx: kind === 'scene' ? null : canvas.getContext('2d'),
      repaint: () => this._paint(win, null),
      // Overlay exclusion (browser#18): explicit handle.exclude() elements and
      // [data-inline3d-overlay] descendants found by the auto-scan. Applied to the
      // layer on every (re-)activate; the browser clears its own set on layer close.
      excluded: new Set(),
      autoExcluded: new Set(),
      overlayObserver: null,
      // Box/dpr watch, live only while the window is (see _startSizeWatch).
      sizeObserver: null,
      resizePending: false,
      // Scene diagnostics (web#12), read back through the handle's stats(). frames counts
      // onFrame deliveries; monoFrames counts the ones that carried fewer than two views.
      frames: 0,
      monoFrames: 0,
      // web#278: interval/callback-time rings for stats(); allocated once, written per delivery.
      clock: kind === 'scene' ? createFrameClock() : null,
      // handle.firstWoven (web#36 follow-up). One-shot per window: `fwResult` is the settled
      // value, null while pending. `fwLayerAt` is when the CURRENT layer was built (null = none);
      // `fwStereo` whether that layer has since carried a real stereo frame. _activate resets both
      // for every new layer of a pending window, so a lazy tile that scrolls away before settling
      // earns it again on its next layer rather than inheriting time from the closed one (a
      // window with no layer is skipped by _frame, so nothing ticks in between).
      fwResult: null,
      fwResolve: null,
      fwPromise: null,
      fwHoldMs: firstWovenHold(opts.firstWovenHoldMs),
      fwRegAt: nowMs(),
      fwLayerAt: null,
      fwStereo: false,
      // The scene store's shape (_checkSceneStore): wrong now, stereo frames drawn wrong (ever),
      // and when / at which session frame it last became right after being wrong (null = never
      // wrong on this layer). firstWoven waits while it is wrong and holds from storeOkAt.
      storeCheck: false,
      storeWrong: false,
      storeBadFrames: 0,
      storeOkAt: null,
      storeOkFrame: null,
      // handle.rewoven(): null, or the pending { promise, resolve, calledAt, at, stereo, box } —
      // firstWoven's two halves again, counted from the call (and from each later box change).
      rw: null,
      rwGone: null, // the reason this window will never weave again, once one arrived
      // Whether the CURRENT layer is on a browser that reports `wovenState` (set per layer in
      // _activate). False keeps firstWoven/rewoven on the hold, exactly as before the report.
      wsLive: false,
      // The rect cover (opts.rectCover; see _rectCoverCheck), or null when off.
      rc: null,
      // Display reads wait for the current layer's first frame (see _layerCall). `layerFramed`:
      // its release signal has been seen; `lfAnswered`: a read got a real (non-empty) answer from
      // it; `lfStereo`: it has carried a stereo frame; `lfAt`: when it was built; `lfCapped`: the
      // wait cap ran out for it; `framedWaiters`: reads queued meanwhile.
      layerFramed: false,
      lfAnswered: false,
      lfStereo: false,
      lfAt: 0,
      lfCapped: false,
      framedWaiters: [],
    };
    const rcCfg = resolveRectCover(opts.rectCover);
    if (rcCfg) {
      // box: the last key seen (null = not looked yet); el: the cover element, made on first use;
      // up: showing; snapped/snapWanted: this cycle's one snapshot; waiting: the rewoven promise
      // that takes it down; w/h: the CSS box at the last look (the snapshot's source aspect).
      // armed/armedAt/changeFrame: the report path's episode (see _rectCoverFollowReport) — open
      // from a change until a 'woven' read is about the new rect, when it started, and the session
      // frame of its last change.
      win.rc = {
        cfg: rcCfg,
        box: null,
        el: null,
        up: false,
        snapped: false,
        snapWanted: false,
        waiting: null,
        w: 0,
        h: 0,
        armed: false,
        armedAt: 0,
        changeFrame: null,
      };
    }
    win.fwPromise = new Promise((resolve) => {
      win.fwResolve = resolve;
    });
    if (win.viewRig) warnViewRigOnce(win.rigWarned, win.viewRig); // as handle.setViewRig: read only
    this._windows.set(canvas, win);
    markWeaving(+1);
    if (this._lazy && this._observer) {
      // Until the observer's first report the window has no layer yet but may be about to get
      // one (it usually is: a page adds the tile it is looking at). Layer reads made in that gap
      // wait for the report instead of failing (_layerCallRaw).
      win.ioPending = true;
      win.layerWaiters = [];
      this._observer.observe(win.observeEl);
    } else {
      this._activate(win);
    }
    this._checkDepthScaleAvailable();
    return win;
  }

  _remove(canvas) {
    const win = this._windows.get(canvas);
    if (!win) return;
    this._releaseLayerWaiters(win);
    if (this._observer) this._observer.unobserve(win.observeEl);
    this._deactivate(win);
    this._windows.delete(canvas);
    markWeaving(-1);
    this._settleFirstWoven(win, false, 'removed');
    this._dropCover(win);
    this._restoreCanvasStyle(win);
    this._checkDepthScaleAvailable();
  }

  /**
   * Undo _register's compositing promotion on a window's canvas, restoring the inline
   * `will-change` / `transform` the page had (which may be none), the way _unpromote does for an
   * isolated element. A property the page has rewritten since is the page's and is left alone.
   * One-shot per registration.
   */
  _restoreCanvasStyle(win) {
    const prior = win.priorStyle;
    if (!prior) return;
    win.priorStyle = null;
    const style = win.canvas && win.canvas.style;
    if (!style) return;
    if (style.willChange === PROMOTE_WILL_CHANGE) style.willChange = prior.willChange;
    if (style.transform === PROMOTE_TRANSFORM) style.transform = prior.transform;
  }

  _onIntersect(entries) {
    for (const e of entries) {
      // The observed element may be a wrapper; find the window it belongs to.
      let win = null;
      for (const w of this._windows.values()) {
        if (w.observeEl === e.target) {
          win = w;
          break;
        }
      }
      if (!win) continue;
      if (e.isIntersecting) this._activate(win);
      else this._deactivate(win);
      this._releaseLayerWaiters(win);
    }
  }

  /** The observer has reported on `win` (or it is gone): reads waiting for its layer ask now. */
  _releaseLayerWaiters(win) {
    win.ioPending = false;
    const ws = win.layerWaiters;
    win.layerWaiters = [];
    if (ws) for (const r of ws) r();
  }

  _activate(win) {
    if (win.layer) return;
    // Pick up page chrome (incl. late-mounted) before the exclusion loop below —
    // layers churn with scroll, so activations double as cheap rescan points.
    this._scanChrome();
    try {
      // What scale/pose the runtime should report views at. virtualDisplayHeight (display-rig
      // m2v) is the scalar shorthand; a viewRig is the whole descriptor and therefore replaces
      // it rather than combining with it. Building the layer WITH the rig (instead of
      // constructing then calling setViewRig) matters for a re-activated window: the layer's
      // very first located frame is already on the page's rig, so a tile scrolling back into
      // view never shows one frame of default framing.
      //
      // The rig is only offered to a browser that HAS rigs. An older one would take the init
      // object, find no member it knows, and fall back to its own default height — so a page
      // that passed both (a camera rig plus the height an older browser should use) would get
      // neither. Gating here is what makes that fallback pair actually work.
      //
      // _effectiveViewRig, not win.viewRig: while setStereoEnabled(false) is latched the rig is
      // the FLAT one, and a window with no rig of its own still gets one (the exact descriptor
      // equivalent of its virtualDisplayHeight, with the factors zeroed) — otherwise a tile that
      // scrolled away in 2D would rebuild itself in 3D behind the page's back.
      const rig = hasViewRig() ? this._effectiveViewRig(win) : null;
      const init = rig
        ? { viewRig: rig }
        : win.virtualDisplayHeight > 0
          ? { virtualDisplayHeight: win.virtualDisplayHeight }
          : {};
      // Only offered to a browser that knows the member (same reasoning as the rig): an older
      // one ignores an unknown dictionary member anyway, but keeping the init byte-identical
      // there keeps what an older browser sees exactly what it saw before.
      if (hasViewerIndependent()) init.viewerIndependent = win.viewerIndependent;
      win.layer = new XRDisplayLayer(this.session, win.canvas, init);
    } catch (err) {
      win.layer = null;
      // Say so, once per window, and take the canvas flat. Swallowed silently this was
      // undiagnosable in the field AND left a re-activated tile holding the SBS pair it wove
      // with last time — nothing repaints it, and the IntersectionObserver does not re-fire
      // while the tile stays intersecting. No retry: a constructor that refused this canvas will
      // refuse it again, and a retry loop would run per frame with nothing to report (web#28).
      if (!win.layerFailWarned) {
        win.layerFailWarned = true;
        console.warn(
          '[inline3d] new XRDisplayLayer() failed for this window — it will show FLAT 2D ' +
            'instead of woven 3D, and the SDK will not retry. The canvas has been repainted ' +
            'mono so it cannot be left holding a raw side-by-side pair.',
          err
        );
      }
      this._paintMono(win);
      this._notifyLayerLost(win);
      // After the mono paint and the scene's own notification, so a page that releases its
      // poster on this finds the canvas already flat underneath it.
      this._settleFirstWoven(win, false, 'layer-failed');
      return;
    }
    if (!win.fwResult) {
      win.fwLayerAt = nowMs();
      win.fwStereo = false;
      win.storeWrong = false;
      win.storeOkAt = null;
      win.storeOkFrame = null;
    }
    win.wsLive = hasWovenState();
    // A new layer has delivered nothing yet (see _layerCall). Reads queued on the previous one
    // were released by _deactivate and re-enter against this one.
    win.layerFramed = false;
    win.lfAnswered = false;
    win.lfStereo = false;
    win.lfCapped = false;
    win.lfAt = nowMs();
    this._restartRewoven(win);
    win.layerLostSent = false; // a live layer again: a future loss is worth reporting again
    // Nothing about the hardware state is re-asserted here, and that is the point: the panel's
    // mode is the DISPLAY's, it survives a tile scrolling away, and this SDK never requests it
    // behind the page's back. The rig went into the init above already flattened if a 1-view
    // mode is active (_effectiveViewRig), which is the only half a new layer has to be told.
    //
    // FIRST LAYER, FIRST READ. The display's capabilities can only be read off a live layer, so
    // this is the earliest point the SDK can learn (a) which mode is active — a page can open
    // with the panel already flat, and the rig has to be collapsed for that too — and (b) what
    // this build can undock. Both best-effort and unawaited: they run inside the scroll-driven
    // activation path and must never break it.
    // (c) The panel's view scale, for wall.displayInfo — so a page sizing its next store has it.
    if (!this._primedDisplayInfo && hasDisplayModes()) {
      this._primedDisplayInfo = true;
      this._layerCall(win, 'getDisplayInfo', 'getDisplayInfo()').catch(() => {
        this._primedDisplayInfo = false;
      });
    }
    if (!this._primedDisplayState && hasDisplayModes()) {
      this._primedDisplayState = true; // one attempt per manager, not one per activation
      this._getRenderingModes(win).catch(() => {
        this._primedDisplayState = false; // the read failed; let the next activation try again
      });
    }
    if (hasUndock() && this.undock && !this._undockRead) {
      this._undockRead = true;
      this.refreshUndock().catch(() => {});
    }
    // First real layer: if the occlusion capability is per-instance, this is the earliest point
    // it can be read (see sampleDrawOrderOcclusion) — and if it says the browser occludes by
    // draw order, retire whatever legacy machinery already started before we could know.
    if (sampleDrawOrderOcclusion(win.layer) === true) this._standDownLegacyOcclusion();
    // Re-apply overlay exclusions (browser#18): the browser's layer-side set died with
    // the previous layer (lazy close), so a re-activated window must re-declare its own
    // explicit exclusions, the page-global overlays, and the attribute-scanned overlays,
    // then resume watching for changes.
    for (const el of win.excluded) this._applyExclusion(win, el);
    for (const el of this._globalOverlays) this._applyExclusion(win, el);
    this._startOverlayScan(win);
    if (win.ownsBuffer) {
      this._sizeBuffer(win, /*sbs*/ true);
      this._paint(win, null); // first SBS paint (video will refresh each frame)
    }
    this._startSizeWatch(win);
  }

  _deactivate(win) {
    this._noteLayerFramed(win, false); // queued display reads re-check and fail as before
    this._stopOverlayScan(win);
    this._stopSizeWatch(win);
    if (win.layer) {
      try {
        win.layer.close();
      } catch {
        /* already closed */
      }
      win.layer = null;
    }
    // Leave a flat (left-eye-only) frame so an off-screen image/video still shows 2D.
    //
    // A SCENE is deliberately NOT notified here (see _notifyLayerLost): its layer is coming
    // back the moment the tile scrolls into view again, and `SceneViewer.onFrame` takes the
    // backing store back to SBS by itself — collapsing on every scroll would make the lazy
    // lifecycle visible as a mode change.
    this._paintMono(win);
  }

  /**
   * Take a window whose layer is gone back to the ONE state a canvas nothing weaves may be left
   * in: a flat, left-eye-only frame in a 1:1 buffer (web#28).
   *
   * Shared by _deactivate, _teardown and the _activate failure path precisely so the three
   * cannot drift — _teardown used to skip it entirely, which left every image and video tile on
   * the page holding its last side-by-side frame, forever, the moment the session ended.
   * Scene canvases are the page's pixels and are handled by _notifyLayerLost instead.
   */
  _paintMono(win) {
    if (!win.ownsBuffer || win.kind === 'scene') return;
    this._sizeBuffer(win, /*sbs*/ false);
    this._paint(win, null);
  }

  /**
   * The scene half of the same problem. The SDK does not own a scene canvas's backing store, so
   * the most it can do is SAY the layer went away and let the owner take itself flat —
   * `SceneViewer` wires its `startMono()` here (`addScene({ onLayerLost })`), and `./splat` and
   * `./model` do that for you. Without it a scene tile keeps its last woven side-by-side frame
   * on screen after the session ends, because every mono fallback in this SDK and its samples is
   * a one-shot `!supported` branch decided at boot.
   *
   * One-shot per loss and never allowed to throw: this runs inside teardown, where a page
   * callback that raises must not strand the windows behind it.
   */
  _notifyLayerLost(win) {
    if (win.kind !== 'scene' || typeof win.onLayerLost !== 'function' || win.layerLostSent) return;
    win.layerLostSent = true;
    try {
      win.onLayerLost();
    } catch (err) {
      console.warn('[inline3d] a scene window\'s onLayerLost callback threw', err);
    }
  }

  // ── overlay exclusion (browser#18) ─────────────────────────────────────────────────

  /**
   * Refuse a FULL-TILE overlay — an element whose rect is (near-)congruent with its own
   * window's canvas.
   *
   * The browser re-composites an excluded element by geometrically matching its rect to a
   * composited-layer quad (>=70% area overlap, see _scanChrome). A plate that covers the whole
   * tile matches the tile's OWN canvas quad, so the CANVAS gets staged as the overlay: it
   * leaves the weave input entirely and the tile presents its raw side-by-side buffer —
   * squished halves, no 3D. That is a destroyed tile, not a degraded one, so skip the
   * exclusion and say why instead of honouring it.
   *
   * The test is MUTUAL (>=70% of both rects) so page-global chrome stays legal: a sticky
   * header may cover a small tile completely, but the tile is a small fraction of the header,
   * so the header never looks congruent with any one canvas.
   *
   * Limit: it judges the rect it can measure now. A plate that is display:none at
   * registration measures empty (and excluding it is harmless while hidden), so a plate that
   * only becomes full-tile once shown slips through — the authoring rule stands on its own
   * (docs/authoring-inline-3d.md § 2D overlays ON a 3D window).
   */
  _isFullTileOverlay(win, el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const e = el.getBoundingClientRect();
    const c = win.canvas.getBoundingClientRect();
    const eArea = e.width * e.height;
    const cArea = c.width * c.height;
    if (eArea <= 0 || cArea <= 0) return false; // hidden / detached — nothing to judge
    const iw = Math.min(e.right, c.right) - Math.max(e.left, c.left);
    const ih = Math.min(e.bottom, c.bottom) - Math.max(e.top, c.top);
    if (iw <= 0 || ih <= 0) return false;
    const inter = iw * ih;
    if (inter / eArea < FULL_TILE_OVERLAP || inter / cArea < FULL_TILE_OVERLAP) return false;
    if (!this._fullTileWarned.has(el)) {
      this._fullTileWarned.add(el);
      console.warn(
        '[inline3d] Refusing a full-tile overlay: this element covers its own woven canvas, ' +
          "and the browser's geometric matcher cannot tell the two apart — it would stage " +
          'the CANVAS as the overlay and the tile would show its raw side-by-side buffer ' +
          'instead of 3D. Make the overlay a PARTIAL region of the tile (a caption band, a ' +
          'badge, a corner plate), or move it outside the tile and register it with ' +
          'addGlobalOverlay().',
        el
      );
    }
    return true;
  }

  _applyExclusion(win, el) {
    // Automatic occlusion: nothing to declare, and nothing to promote. Returning here (before
    // the full-tile guard) is also why a full-tile plate is legal on such a browser — there is
    // no geometric matcher to confuse, so there is no refusal and no warning.
    if (hasDrawOrderOcclusion()) return;
    if (!win.layer || !hasExclusion()) return;
    if (this._isFullTileOverlay(win, el)) return;
    // Force the overlay onto its OWN composited layer so the browser can grab it
    // as an isolated resource (the element rastered on transparency) and
    // composite it OVER the woven 3D — final = plate + (1−plate.a)·woven, true
    // 2D-over-3D. `will-change: transform` reliably promotes to a compositing
    // layer even in the single-render-pass weave config (a CSS filter does NOT —
    // its render surface is flattened away there). Remember we set it so
    // unexclude can restore.
    let refs = this._isolatedBy.get(el);
    if (!refs) {
      refs = new Set();
      this._isolatedBy.set(el, refs);
    }
    refs.add(win);
    if (!el.dataset.inline3dIsolated) {
      el.dataset.inline3dPriorWillChange = el.style.willChange || '';
      const wc = el.style.willChange && el.style.willChange !== 'auto'
        ? el.style.willChange + ', transform'
        : 'transform';
      el.style.willChange = wc;
      el.dataset.inline3dIsolated = '1';
    }
    try {
      win.layer.excludeElement(el);
    } catch {
      /* closed layer / detached element — the per-frame report drops empties anyway */
    }
  }

  _dropExclusion(win, el) {
    // Nothing was ever excluded or promoted, so there is nothing to undo — and in particular
    // this must not touch the element's `will-change`, which is the page's own here.
    if (hasDrawOrderOcclusion()) return;
    const refs = this._isolatedBy.get(el);
    if (refs) refs.delete(win);
    // Only un-promote once NO window needs this element isolated any more.
    if (!refs || refs.size === 0) this._unpromote(el);
    if (!win.layer || !hasExclusion()) return;
    try {
      win.layer.unexcludeElement(el);
    } catch {
      /* ignore */
    }
  }

  /**
   * Undo the SDK's own compositing promotion on `el`, restoring the `will-change` the page had
   * (which may be none). Only ever touches an element the SDK promoted — the marker dataset
   * flag is what says so. Returns whether there was anything to undo.
   */
  _unpromote(el) {
    if (!el || !el.dataset || !el.dataset.inline3dIsolated) return false;
    el.style.willChange = el.dataset.inline3dPriorWillChange || '';
    delete el.dataset.inline3dPriorWillChange;
    delete el.dataset.inline3dIsolated;
    return true;
  }

  /**
   * Retire the legacy occlusion machinery, once, on learning the browser occludes by draw order.
   *
   * Only reachable when the capability could not be read until the first layer existed (the
   * per-instance flag shape): by then one auto-chrome scan may have run and promoted page
   * furniture. Where the flag is readable up front — the shape this SDK asks for — nothing has
   * started and this finds nothing to do.
   *
   * Registrations the APP made are kept as API state (its `removeGlobalOverlay(el)` must still
   * find `el` registered); only the SDK's own side effects on the page's DOM are reversed. The
   * auto-chrome set is dropped entirely: it was never the app's, and nothing will re-add it.
   */
  _standDownLegacyOcclusion() {
    if (this._stoodDown) return;
    this._stoodDown = true;
    let retired = false;
    for (const win of this._windows.values()) {
      if (win.overlayObserver) {
        this._stopOverlayScan(win);
        retired = true;
      }
      for (const el of win.excluded) if (this._unpromote(el)) retired = true;
    }
    for (const el of this._autoChromeEls) {
      this._globalOverlays.delete(el);
      this._unpromote(el);
      retired = true;
    }
    this._autoChromeEls.clear();
    for (const el of this._globalOverlays) if (this._unpromote(el)) retired = true;
    this._isolatedBy = new WeakMap(); // every promotion is gone; the refcounts with them
    if (retired) noteAutomaticOcclusion(); // only worth saying if work was actually thrown away
  }

  // Declarative overlays: any element marked `data-inline3d-overlay` inside the window's
  // container (the canvas's parent — where an over-the-window plate must live to be
  // positioned over it) is auto-excluded while the window is live, and tracked through
  // add/remove/toggle by one MutationObserver per active window. Hidden overlays cost
  // nothing: a display:none element reports an empty rect browser-side, so show/hide of a
  // hover plate needs no attribute churn — mark it once, toggle `display` freely. (Hide
  // with display, not opacity/visibility: those still report a full rect, so the weave
  // hole would stay punched under an invisible plate.)
  _startOverlayScan(win) {
    // No observer at all where occlusion is automatic: `data-inline3d-overlay` needs no
    // honouring, so a page keeps its attributes (harmless, portable) and pays no
    // MutationObserver per live tile.
    if (hasDrawOrderOcclusion()) return;
    if (!hasExclusion() || typeof MutationObserver !== 'function') return;
    const container = win.canvas.parentElement;
    if (!container) return;
    const sync = () => {
      const marked = new Set(container.querySelectorAll('[data-inline3d-overlay]'));
      for (const el of win.autoExcluded) {
        if (!marked.has(el)) {
          win.autoExcluded.delete(el);
          this._dropExclusion(win, el);
        }
      }
      for (const el of marked) {
        if (!win.autoExcluded.has(el)) {
          win.autoExcluded.add(el);
          this._applyExclusion(win, el);
        }
      }
    };
    sync();
    win.overlayObserver = new MutationObserver(sync);
    win.overlayObserver.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-inline3d-overlay'],
    });
  }

  _stopOverlayScan(win) {
    if (win.overlayObserver) {
      win.overlayObserver.disconnect();
      win.overlayObserver = null;
    }
    // The browser clears the layer-side set on close; mirror that so a re-activate
    // re-scans from scratch (the container's overlays may have changed while dark).
    win.autoExcluded.clear();
  }

  /**
   * The per-eye buffer size this window should have right now: explicit, or box × dpr — capped
   * at the SOURCE's own per-eye resolution for image and video windows.
   *
   * WHY THE CAP (measured, NP02J tablet, DisplayXR Browser 1.0.6): the player sample's 90vw
   * tile at dpr 2 asked for a 4608×1296 backing store for a 640×360-per-eye clip — 13× the
   * source's pixels, re-drawn every frame. The page fell to 25 fps and dropped 47 of 97 video
   * frames; the same clip in a 45vw tile (2304×648) ran at 57 fps with 0 dropped. Drawing a
   * source into a buffer larger than itself adds no detail: the compositor scales the layer to
   * the box either way, so upscaling here only spends GPU fill-rate. The cap keeps the BOX
   * aspect (the eyes stay correctly shaped) and only shrinks, never grows past box × dpr.
   * An explicit {width, height} is the page's call and is never capped by the source.
   *
   * THEN THE DEVICE LIMIT, on every window including an explicit size: the whole store (2 × eye
   * wide in SBS) must fit min(MAX_TEXTURE_SIZE, MAX_RENDERBUFFER_SIZE, MAX_VIEWPORT_DIMS), or
   * the weave cannot take it as one texture. An Android 3D tablet (Adreno 740) reports 4096 where
   * desktops report 16384. Both axes shrink by one factor (./inline3d-buffer-limit.js), warned
   * once per window. `win.bufScale` records the total shrink so buffer-px decoration
   * (cornerRadius, feather) keeps its on-screen size.
   */
  _eyeSize(win, sbs = true) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = win.reqW || Math.round((win.canvas.clientWidth || 256) * dpr);
    let h = win.reqH || Math.round((win.canvas.clientHeight || 256) * dpr);
    let scale = 1;
    const eye = !win.reqW && !win.reqH && this._sourceEyeSize(win);
    if (eye) {
      // The smallest buffer that still holds every source pixel along the axis that fills the box.
      const s = Math.max(eye.w / w, eye.h / h);
      if (s < 1) {
        scale = s;
        w = Math.max(1, Math.round(w * s));
        h = Math.max(1, Math.round(h * s));
      }
    }
    const c = clampEyeBuffer(w, h, probeBufferLimits(), { cols: sbs ? 2 : 1 });
    if (c.clamped) {
      scale *= c.scale;
      w = c.eyeW;
      h = c.eyeH;
      if (!win.warnedBufClamp) {
        win.warnedBufClamp = true;
        console.warn(clampWarning('[inline3d]', c));
      }
    }
    win.bufScale = scale;
    return { w, h };
  }

  /** One eye of an image/video window's source (an SBS pair: left eye = left half), or null. */
  _sourceEyeSize(win) {
    if (win.kind !== 'video' && win.kind !== 'image') return null;
    const src = win.kind === 'video' ? win.video : win.img;
    if (!src) return null;
    const sw = src.videoWidth || src.naturalWidth || src.width;
    const sh = src.videoHeight || src.naturalHeight || src.height;
    if (!(sw > 1) || !(sh > 0)) return null;
    return { w: sw / 2, h: sh };
  }

  /**
   * A scene canvas is the app's to size, so the core cannot clamp it — but it can SEE the browser
   * clamp it. Where the store exceeds the device's MAX_TEXTURE_SIZE (4096 on an Adreno 740 tablet)
   * the drawing buffer silently comes out smaller than canvas.width, while getViewport() keeps
   * splitting canvas.width: the eye boundary lands off-centre and the panel shows a double image.
   * Say so once. ./viewer, ./splat and ./model clamp before sizing and never trip this.
   *
   * Only called after the app's onFrame has run a stereo frame. For a page that draws there, the
   * canvas already HAS its context: getContext() of the same type returns it, of another type
   * returns null. NOT for an engine that boots asynchronously (PlayCanvas: the onFrame runs, draws
   * nothing, the device is created later). There getContext() here CREATES the context — with the
   * default attributes, antialias:true among them — and the engine's own getContext() then gets
   * that one back, its attributes ignored: a multisampled default framebuffer the engine never
   * asked for, which its MSAA resolve cannot blit into (GL_INVALID_OPERATION, nothing drawn —
   * every addModel tile, 1.28.0–1.32.0). The SDK's renderers opt out (`bufferClamped`); a page
   * with an async engine should create its context before addScene.
   */
  _checkSceneBuffer(win) {
    const c = win.canvas;
    if (!c || typeof c.getContext !== 'function') return;
    if (win.sceneGl === undefined) {
      let gl = null;
      try {
        gl = c.getContext('webgl2') || c.getContext('webgl');
      } catch {
        gl = null;
      }
      win.sceneGl = gl && typeof gl.drawingBufferWidth === 'number' ? gl : null;
    }
    if (!win.sceneGl) return;
    const b = bufferScale(c, win.sceneGl);
    if (b.mismatch) {
      win.warnedBufMismatch = true;
      console.warn(
        mismatchWarning(
          '[inline3d]',
          c,
          b,
          'getViewport() splits canvas.width, so the eyes are off-centre in the woven buffer. This ' +
            'scene canvas is sized by the page: keep 2 × eye width and the height within ' +
            'MAX_TEXTURE_SIZE / MAX_RENDERBUFFER_SIZE / MAX_VIEWPORT_DIMS, or map getViewport() onto ' +
            'gl.drawingBufferWidth/Height.',
        ),
      );
    }
  }

  /**
   * The SHAPE of a woven, page-sized scene store, every stereo frame: each eye tile must have the
   * canvas box's aspect times the display's recommendedViewScaleX / Y (storeShapeOk). The usual failure is a store still sized for flat (1:1 to the box) on
   * the first woven frames, because the page resized it after an await or in a later rAF: each
   * eye then shows half the scene, which reads as broken 3D until the resize lands.
   *
   * A warning and a count, nothing else — the store is the page's, and it is never resized here.
   * firstWoven waits while it is wrong (see _tickFirstWoven), so a page that reveals on it hides
   * those frames.
   */
  _checkSceneStore(win, views) {
    const c = win.canvas;
    const bw = c.clientWidth || 0;
    const bh = c.clientHeight || 0;
    if (!(bw > 0 && bh > 0 && c.width > 0 && c.height > 0) || !views || !views.length) return;
    let vp = null;
    try {
      vp = win.layer.getViewport(views[0]);
    } catch {
      vp = null;
    }
    if (!vp || !(vp.width > 0 && vp.height > 0)) return;
    // The right eye aspect depends on the display (storeShapeOk). A layer that can say which
    // display it is on, and has not yet answered (the SDK's own read is released by the first
    // frame), is not judged: a guess of k = 1 would call a correct store wrong on a k = 0.5 display.
    if (!this._displayInfo && win.layer && typeof win.layer.getDisplayInfo === 'function') return;
    const ks = eyeAspectFactors(this._displayInfo);
    if (!ks.some((k) => storeShapeOk(vp.width, vp.height, bw, bh, k))) {
      win.storeBadFrames++;
      win.storeWrong = true;
      if (!win.warnedStoreShape) {
        win.warnedStoreShape = true;
        // Flat-shaped = the store is 1:1 to the box. Only a diagnosis when the display wants a
        // different eye aspect: with k = 0.5 a box-shaped store is the CORRECT one and passed above.
        const mono = storeShapeOk(c.width, c.height, bw, bh);
        console.warn(
          `[inline3d] this woven scene canvas's store is ${c.width}×${c.height}, so each eye tile is ` +
            `${vp.width}×${vp.height}, but the canvas box is ${bw}×${bh}: ` +
            (mono
              ? 'the store is still shaped for FLAT, so each eye shows half the scene. '
              : 'the eye tiles do not have the box aspect, so each eye is stretched. ') +
            'Size it for side-by-side before the first woven frame, in the same task as addScene ' +
            '(sceneBufferSize(canvas, { sbs: true, viewScale: wall.displayInfo })), never after an ' +
            'await or in a later rAF. firstWoven waits until it is right.',
          c,
        );
      }
    } else if (win.storeWrong) {
      win.storeWrong = false;
      win.storeOkAt = nowMs();
      win.storeOkFrame = this._frameCount;
      if (typeof console !== 'undefined' && console.debug) {
        console.debug(
          `[inline3d] scene store now ${c.width}×${c.height}, eye tiles match the box; ` +
            `${win.storeBadFrames} stereo frame(s) so far were drawn into a wrong-shaped store.`,
        );
      }
    }
  }

  _sizeBuffer(win, sbs) {
    const { w: boxW, h: boxH } = this._eyeSize(win, sbs);
    win.eyeW = boxW;
    win.eyeH = boxH;
    win.canvas.width = sbs ? boxW * 2 : boxW; // SBS = two eye tiles wide
    win.canvas.height = boxH;
    win.sbs = sbs;
  }

  // ── box / devicePixelRatio changes ──────────────────────────────────────────────────
  //
  // _sizeBuffer runs at activate and deactivate ONLY, so a live window whose CSS box or
  // devicePixelRatio changes underneath it keeps its old backing store: the same SBS pixels
  // are stretched onto a differently-shaped box and the two eyes come out mis-squeezed, with
  // no error, until the tile happens to re-activate. A responsive reflow, a flex sibling
  // appearing, a browser zoom or a drag to a different-scale monitor all do it. So: watch the
  // box while the window is live, and re-derive the buffer when it actually moves.

  _startSizeWatch(win) {
    if (typeof ResizeObserver !== 'function') return;
    if (win.sizeObserver) return;
    if (win.kind === 'scene') {
      // The SDK never sizes a scene canvas; it only hands the page the moment to (opts.onResize).
      if (!win.onResize) return;
      win.resizeBox = sceneBoxOf(win.canvas);
      win.sizeObserver = new ResizeObserver(() => this._onSceneResize(win));
      win.sizeObserver.observe(win.canvas);
      return;
    }
    // Scene canvases are the app's (ownsBuffer false) — never touch their width/height.
    // An explicit {width, height} is box-independent by definition, so nothing to watch.
    if (!win.ownsBuffer || (win.reqW && win.reqH)) return;
    win.sizeObserver = new ResizeObserver(() => this._onBoxChange(win));
    win.sizeObserver.observe(win.canvas);
  }

  /**
   * addScene's `onResize(box)`, run INSIDE the ResizeObserver callback. That callback runs after
   * the frame's animation callbacks and before its paint, so a page that resizes its store and
   * draws here never shows the old backing store stretched onto the new box for a frame — which
   * is what deferring to the next animation frame shows. Only on a real change of the CSS box or
   * dpr (an observer fires on plenty that moves neither), never re-entrantly, and a throw is
   * contained and warned about once: this is a browser callback and must not take the page down.
   */
  _onSceneResize(win) {
    if (!win.layer || !win.onResize || win.inResize) return;
    const box = sceneBoxOf(win.canvas);
    const last = win.resizeBox;
    if (last && last.width === box.width && last.height === box.height && last.dpr === box.dpr) return;
    win.resizeBox = box;
    win.inResize = true;
    try {
      win.onResize(box);
    } catch (err) {
      if (!win.resizeThrewWarned) {
        win.resizeThrewWarned = true;
        console.warn("[inline3d] a scene window's onResize threw; further throws from it are silent.", err);
      }
    } finally {
      win.inResize = false;
    }
  }

  _stopSizeWatch(win) {
    if (win.sizeObserver) {
      win.sizeObserver.disconnect();
      win.sizeObserver = null;
    }
    win.resizePending = false;
  }

  /**
   * Re-derive one live window's SBS buffer and repaint it. Debounced to one animation frame:
   * ResizeObserver and a dpr flip both fire in bursts during a drag-resize or a zoom, and
   * every resize reallocates the backing store and clears it.
   */
  _onBoxChange(win) {
    if (!win.layer || !win.ownsBuffer || win.resizePending) return;
    win.resizePending = true;
    const run = () => {
      if (!win.resizePending) return;
      win.resizePending = false;
      if (!win.layer || !win.ownsBuffer) return;
      // The on-screen box and the buffer are separate questions since the source cap (#88): a
      // box that moves (fullscreen) re-joins the weave at a new rect even when a capped buffer
      // stays the same size, so a pending rewoven() restarts on the BOX, not on the buffer.
      this._noteRewovenBox(win);
      const { w, h } = this._eyeSize(win);
      if (w === win.eyeW && h === win.eyeH) return; // observer fired, the buffer didn't move
      this._sizeBuffer(win, /*sbs*/ true);
      this._paint(win, null); // repaint NOW: setting canvas.width cleared the buffer
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else run();
  }

  /**
   * devicePixelRatio is invisible to ResizeObserver — a browser zoom or a move to a
   * different-scale monitor leaves the CSS box the same number of CSS px while the buffer
   * that box deserves changes. A `(resolution: Ndppx)` query flips exactly when dpr leaves
   * its current value, so arm one, and re-arm it on the new value each time. Buffer-owning
   * windows re-derive their buffer; scene windows get their onResize(box) (it compares dpr).
   */
  _armDprWatch() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    this._disarmDprWatch();
    let q;
    try {
      q = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    } catch {
      return; // no resolution-query support: box changes are still covered
    }
    const onChange = () => {
      if (!this._running) return;
      this._armDprWatch(); // this query is stale the moment it fires
      // A scene window's buffer is the page's (ownsBuffer false, so _onBoxChange ignores it):
      // its onResize(box) is the only way the page hears of a dpr-only change (web#267).
      for (const win of this._windows.values()) {
        if (!win.layer) continue;
        if (win.kind === 'scene') this._onSceneResize(win);
        else this._onBoxChange(win);
      }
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

  _paint(win, _views) {
    if (win.kind === 'scene' || !win.ctx) return;
    // NOTHING IS WEAVING THIS CANVAS (web#28, browser-pvt#99). A dead manager or a window with
    // no layer means the browser is not consuming this canvas as a stereo pair any more — so an
    // SBS paint here puts the raw squeezed left|right pair on screen as ordinary 2D page
    // content, permanently, because nothing ever repaints it. The path that makes this a FIELD
    // bug rather than a theoretical one is a slow download: `addImage`'s load resolves after the
    // session ended and calls `win.repaint()` straight into a canvas whose layer is gone.
    // Forced here rather than at each call site because the call sites are the async ones.
    // The buffer comes with it — the mono branch below stretches ONE eye across the whole
    // backing store, so leaving a 2:1 store would show a double-width half-image.
    const live = this._running && !!win.layer;
    if (!live && win.sbs) this._sizeBuffer(win, /*sbs*/ false);
    const src = win.kind === 'video' ? win.video : win.img;
    if (!src) return;
    if (win.kind === 'video' && (src.readyState || 0) < 2) {
      // Buffering: no new frame to draw, and drawing an unready <video> is a no-op per spec (it
      // would leave the clearRect below as the only thing that happened, i.e. blank the tile).
      // Skipping the paint entirely is what the old code did, and that is its own bug — see
      // _frame: a canvas that is not redrawn can have its layer dropped from the aggregated
      // frame. So re-commit what the canvas already holds instead.
      if (live) this._recommitLastFrame(win);
      return;
    }
    const c = win.canvas;
    const ctx = win.ctx;
    const srcW = src.videoWidth || src.naturalWidth || src.width;
    const srcH = src.videoHeight || src.naturalHeight || src.height;
    if (!srcW || !srcH) return;
    // The buffer is capped at the source's per-eye resolution (_eyeSize), and a source's size is
    // only known once it has decoded — or changes on a new title. Re-derive on a change; the
    // resize clears the buffer, and the paint right below refills it.
    const srcKey = srcW + 'x' + srcH;
    if (win.srcKey !== srcKey) {
      win.srcKey = srcKey;
      if (win.ownsBuffer && !(win.reqW && win.reqH)) {
        const { w, h } = this._eyeSize(win, win.sbs);
        if (w !== win.eyeW || h !== win.eyeH) this._sizeBuffer(win, win.sbs);
      }
    }
    // cornerRadius / feather are buffer px at the UNCAPPED size; keep their on-screen size.
    const k = win.bufScale || 1;
    const radius = win.cornerRadius * k;
    const feather = win.feather * k;
    ctx.clearRect(0, 0, c.width, c.height);
    if (!win.sbs) {
      // Flat fallback: left eye only, stretched to the square buffer.
      drawEye(ctx, src, 0, 0, srcW / 2, srcH, 0, 0, c.width, c.height, radius, feather);
      return;
    }
    const halfDst = c.width / 2;
    // The eyes are drawn one by one below: from a <video>, both from the same picture.
    const video = win.kind === 'video' ? src : null;
    // How much of the source's baked disparity to show: the eased 2D<->3D ramp (the mode) and
    // the runtime's tracking state (_trackBakedStereo), whichever is flatter. Below 1 the RIGHT half becomes
    // the left eye with the right eye blended over it, so 0 is the left eye in both halves —
    // flat, and still a valid SBS pair for the live layer (a 1:1 mono buffer here would be woven
    // as a squeezed pair). See _trackBakedStereo.
    const stereo = Math.min(this._stereoFactor, this._bakedStereo);
    if (stereo < 1) {
      drawSamePicture(video, (again) => {
        if (again) ctx.clearRect(0, 0, c.width, c.height);
        drawEye(ctx, src, 0, 0, srcW / 2, srcH, 0, 0, halfDst, c.height, radius, feather); // L
        drawEyeBlend(ctx, src, srcW / 2, srcH, halfDst, c.height, stereo, radius, feather); // L+R
      });
      return;
    }
    // A single stretched draw maps SBS source → SBS buffer (left→left, right→right); the
    // per-eye path is only needed to bake decoration (rounded corners / edge feather), which
    // MUST be applied to each eye separately — see drawEye/featherEye.
    if (radius > 0 || feather > 0) {
      drawSamePicture(video, (again) => {
        if (again) ctx.clearRect(0, 0, c.width, c.height);
        drawEye(ctx, src, 0, 0, srcW / 2, srcH, 0, 0, halfDst, c.height, radius, feather); // L
        drawEye(ctx, src, srcW / 2, 0, srcW / 2, srcH, halfDst, 0, halfDst, c.height, radius, feather); // R
      });
    } else {
      ctx.drawImage(src, 0, 0, srcW, srcH, 0, 0, c.width, c.height);
    }
  }

  /**
   * Subscribe to `trackingstatechange`, once per manager, and only where the ATTRIBUTE exists: the
   * event is payload-free, so a browser that fired it without `session.trackingState` would leave
   * nothing to read. Independent of `_bindDisplayEvents` — a browser may ship them in either order.
   */
  _bindTrackingEvents() {
    const session = this.session;
    if (!session || typeof session.addEventListener !== 'function') return;
    if (!this._trackingSupported) return;
    session.addEventListener(TRACKING_EVENT, () => {
      this._setTrackingState(readTrackingState(session) || 'unknown'); // READ, never parse
    });
  }

  /**
   * Adopt a new tracking state: act on it first (the fallback target, so a listener sees the state
   * it is told about already in effect), then tell the page. On CHANGE only — a repeated state is
   * not an event, and the value read at construction is a starting value, not a change.
   */
  _setTrackingState(state) {
    const next = TRACKING_STATES.includes(state) ? state : 'unknown';
    if (next === this._trackingState) return;
    this._trackingState = next;
    this._applyUntrackedTarget();
    const ev = { type: TRACKING_EVENT, state: next };
    this._emitDisplay(ev, [next, ev]);
  }

  /**
   * Where baked stereo is heading under `untrackedFallback`. `'none'`: always the full pair.
   * `'mono'`: `'searching'` heads to flat, `'tracking'` back; `'unknown'` (no display yet, the
   * first frame, a session that ended) leaves it where it is — never read as flat.
   */
  _applyUntrackedTarget() {
    if (this._untrackedFallback !== 'mono') {
      this._bakedTarget = 1;
      return;
    }
    if (this._trackingState === 'searching') this._bakedTarget = 0;
    else if (this._trackingState === 'tracking') this._bakedTarget = 1;
  }

  /**
   * One frame of the baked-stereo ease (untrackedFallback:'mono'): toward the target the tracking
   * state set, at a rate that
   * crosses 0..1 in the mode switch's duration, so an untracked flatten looks like a page-requested
   * 2D switch. Scene tiles are not involved — they render from the views, which the runtime
   * eases itself.
   */
  _trackBakedStereo(t) {
    // `trackingState` is filled in on every frame; reading it here as well as on the event keeps
    // the state right even if an event was coalesced away. Emits only on a real change.
    if (this._trackingSupported) this._setTrackingState(readTrackingState(this.session) || 'unknown');
    const dt = this._bakedAt === null || !Number.isFinite(t) ? 0 : Math.max(0, (t - this._bakedAt) / 1000);
    this._bakedAt = Number.isFinite(t) ? t : this._bakedAt;
    const cur = this._bakedStereo;
    const tgt = this._bakedTarget;
    if (cur === tgt) return;
    const step = this._bakedEaseS > 0 ? dt / this._bakedEaseS : 1;
    this._bakedStereo = tgt > cur ? Math.min(tgt, cur + step) : Math.max(tgt, cur - step);
  }

  /**
   * Re-commit the pixels the canvas already holds, unchanged — the cheapest "last decoded frame"
   * there is, because the last decoded frame is already in the backing store.
   *
   * Drawing the canvas onto itself is one same-size blit that dirties the canvas (which is the
   * whole point: see the every-frame-repaint note in _frame), and `globalCompositeOperation =
   * 'copy'` is what makes it a true identity — source-over would composite a feathered buffer's
   * transparent edges onto themselves and darken the ramp a little more every stalled frame.
   * Only ever reached while a source has nothing new, so a healthy video never pays for it.
   */
  _recommitLastFrame(win) {
    const c = win.canvas;
    if (!c.width || !c.height) return;
    const ctx = win.ctx;
    try {
      ctx.save();
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(c, 0, 0);
      ctx.restore();
    } catch {
      /* a context that refuses a self-blit: leave the stale pixels rather than blank the tile */
    }
  }

  /**
   * Arm the next session frame. `force` starts a NEW loop even though one is nominally
   * pending: each loop carries an id and only the current id re-arms, so a stalled
   * predecessor (a bfcache restore whose callback never fired) is retired rather than
   * doubled if it ever does fire.
   */
  _requestFrame(force) {
    if (!this._running) return;
    if (this._framePending && !force) return;
    const id = force ? ++this._loopId : this._loopId;
    this._framePending = true;
    try {
      this.session.requestAnimationFrame((t, f) => {
        if (id !== this._loopId) return; // superseded loop — let it die here
        this._framePending = false;
        this._frameCount++;
        this._frame(t, f);
      });
    } catch {
      this._framePending = false; // session going away; 'end' → _teardown handles it
    }
  }

  /**
   * handle.stats() for any window (web#12 counters + the web#278 frame clock). Image/video windows
   * have no clock and report nulls. `displayHz` comes only from the session (XRSession.frameRate):
   * a cadence estimate cannot tell a 30 Hz panel from a 60 Hz one delivering every second vsync,
   * which is exactly the case this exists for, so the SDK does not guess.
   */
  _sceneStats(win) {
    let hz = null;
    try {
      const r = this.session && this.session.frameRate;
      if (Number.isFinite(r) && r > 0) hz = r;
    } catch {
      /* a session that throws on the read: unknown */
    }
    const c = win.clock
      ? win.clock.read(hz)
      : { frameIntervalMs: null, cbMs: null, frameClockSamples: 0, displayHz: hz, displayHzSource: hz === null ? null : 'session', paced: null };
    return { frames: win.frames, monoFrames: win.monoFrames, ...c };
  }

  _frame(t, f) {
    if (!this._running) return;
    this._requestFrame();
    // The 2D<->3D ramp, on WALL-CLOCK dt (never a frame count, so it lasts the same wall time at
    // 30 fps and 144 fps). Before the windows, so the rig this frame's views are located against
    // is the ramped one. No-op — and pushes nothing — when no transition is in flight.
    this._advanceModeSwitch();
    const pose = this.refSpace ? f.getViewerPose(this.refSpace) : null;
    const views = pose ? pose.views : null;
    this._trackBakedStereo(t);
    for (const win of this._windows.values()) {
      if (!win.layer) continue;
      // Before the draw: a moved/resized canvas is covered before anything else happens to it.
      if (win.rc) this._rectCoverCheck(win);
      if (win.kind === 'scene') {
        if (views && win.onFrame) {
          // Count the SHORT view lists and hand them over unchanged. Under GPU load the session
          // can report a single view (a per-frame mono fallback) where it normally reports two,
          // and a renderer that clears before it validates turns that into a dark tile
          // (web#12 — ./viewer now validates first and replays its last good frame instead).
          //
          // The core deliberately does NOT filter or synthesise: the contract is "here is what
          // the frame reported", and a window that can do something sensible with one view
          // (a mono preview, say) must be allowed to. What the core owes you is VISIBILITY —
          // this is otherwise invisible from the page, since nothing throws and nothing logs.
          win.frames++;
          if (win.clock) win.clock.tick(t, this._frameCount);
          if (views.length < 2) {
            win.monoFrames++;
            // 1-in-300 so a sustained rate is reported without the log itself becoming the load;
            // `% 300 === 1` also names the FIRST one immediately.
            if (win.monoFrames % 300 === 1 && typeof console !== 'undefined' && console.debug) {
              const pct = ((100 * win.monoFrames) / Math.max(1, win.frames)).toFixed(1);
              console.debug(
                `[inline3d] scene window: ${win.monoFrames} non-stereo view lists in ` +
                  `${win.frames} frames (${pct}%). The viewer replays its last good stereo ` +
                  'frame for these; a rising rate means the session is falling back under load.',
              );
            }
          }
          // Contained, and warned about once. A scene that throws (a texture that 404s, a
          // decoder that gives up) used to abort this loop body for every window AFTER it in the
          // map — and an un-redrawn canvas can have its layer dropped from the aggregated frame
          // (see the note below), so one broken tile took its neighbours' weave with it (web#28).
          const cbAt = win.clock ? performance.now() : 0;
          try {
            win.onFrame(views, win.layer, f);
            if (win.clock) win.clock.cb(performance.now() - cbAt);
            // A stereo frame the page drew without throwing. A short view list is the load
            // fallback (a mono frame), which is not what a poster is waiting for.
            if (views.length >= 2) {
              win.fwStereo = true;
              win.lfStereo = true;
              if (!win.warnedBufMismatch) this._checkSceneBuffer(win);
              if (win.storeCheck) this._checkSceneStore(win, views);
              if (win.rw) win.rw.stereo = true;
            }
          } catch (err) {
            if (!win.frameThrewWarned) {
              win.frameThrewWarned = true;
              console.warn(
                "[inline3d] a scene window's onFrame threw; this window will keep whatever it " +
                  'last drew, and the other windows carry on. Further throws from it are silent.',
                err
              );
            }
          }
        }
      } else {
        // Repaint image AND video every frame. The weave reads each window's
        // composited canvas quad per frame; a canvas that isn't redrawn can have
        // its layer dropped from the aggregated frame, so the weave reads a stale
        // sub-rect and the window flickers to a horizontal smear. A still image's
        // redraw is one cheap GPU drawImage — keep it live.
        this._paint(win, views);
        // An SBS paint with a real source behind it. Before the image has loaded (or while a
        // video has never had a frame) the tile holds nothing worth revealing yet.
        // A canvas source counts once it has pixels: an empty (0x0) buffer is a page that has not
        // drawn its first frame yet (a camera view before the camera's first frame), and settling
        // firstWoven on it reported a tile woven that had never shown anything.
        if (win.sbs && (win.kind === 'video' ? ((win.video && win.video.readyState) || 0) >= 2 : sourceHasPixels(win.img))) {
          win.fwStereo = true;
          win.lfStereo = true;
          if (win.rw) win.rw.stereo = true;
        }
      }
      // After the draw: the one snapshot of this cover cycle reads the frame just committed to
      // the backing store, in the same task, which is the one moment a WebGL drawing buffer is
      // guaranteed readable without preserveDrawingBuffer.
      if (win.rc && win.rc.snapWanted) this._rectCoverSnap(win);
      else if (win.rc && win.rc.up && win.rc.snapped && win.rc.cfg.live) this._rectCoverLive(win);
      if (!win.layerFramed || win.framedWaiters.length) this._tickLayerFramed(win);
      this._tickFirstWoven(win);
    }
  }

  /**
   * Settle `firstWoven` as woven once BOTH halves hold: the current layer has carried a stereo
   * frame, and it has existed for the hold. Per session frame, per live window — two compares
   * while pending, one while settled.
   *
   * This is where a browser-reported join would plug in (a confirmed result, no hold). No
   * browser exposes one today; see docs/proposals/layer-joined-signal.md. It is deliberately
   * NOT inferred from anything the session does report: views arrive from the runtime's locate,
   * which knows nothing about whether the compositor has matched this canvas yet.
   */
  _tickFirstWoven(win) {
    // The browser's report, where it has one. An unreadable or out-of-contract value falls back
    // to the hold for this frame rather than guessing.
    const ws = win.wsLive && win.layer ? readWovenState(win.layer) : null;
    if (ws) {
      this._tickWovenState(win, ws);
      return;
    }
    if (win.rw) {
      // Every frame, for every window kind: the ResizeObserver only watches SDK-sized buffers, and
      // no observer sees a dpr-only change.
      this._noteRewovenBox(win);
      const rw = win.rw;
      const t = nowMs();
      if (rw.stereo && t - rw.at >= win.fwHoldMs) this._settleRewoven(win, true, 'hold-elapsed');
      // A box that never stops changing (a long CSS transition on width) would restart the hold
      // forever and leave a cover up for good: once it has restarted, give up waiting
      // REWOVEN_MAX_HOLDS holds after the call.
      else if (rw.at > rw.calledAt && t - rw.calledAt >= REWOVEN_MAX_HOLDS * win.fwHoldMs) {
        this._settleRewoven(win, true, 'hold-capped');
      }
    }
    if (win.fwResult || !win.fwStereo || win.fwLayerAt === null) return;
    const t = nowMs();
    // A wrong-shaped store (see _checkSceneStore) is not "safe to reveal": wait for it, then run
    // the whole hold from when it became right. Capped like every other wait, so a page that
    // never fixes its store does not keep its cover up for good.
    if (win.storeWrong) {
      if (t - win.fwLayerAt >= this._layerFramedCap(win)) this._settleFirstWoven(win, true, 'store-capped');
      return;
    }
    const from = win.storeOkAt !== null && win.storeOkAt > win.fwLayerAt ? win.storeOkAt : win.fwLayerAt;
    if (t - from < win.fwHoldMs) return;
    this._settleFirstWoven(win, true, 'hold-elapsed');
  }

  /**
   * firstWoven / rewoven on the browser's report (`wovenState`, see WOVEN_STATES). Per session
   * frame, per live window, one attribute read.
   *
   * firstWoven: the first 'woven' read once the layer has carried a stereo frame — no hold.
   *
   * rewoven(): a 'woven' read is only trusted as the NEW rect's once it follows a 'withheld' or
   * 'pending' read seen after the call (the rect left the weave and came back), or once
   * WOVEN_STATE_LAG_FRAMES frames have passed since the last box change seen after the call (a
   * move rejoined without a gap). A call that sees no box change and no gap settles on a 'woven'
   * read WOVEN_STATE_LAG_FRAMES session frames after the call: the report is a live per-frame
   * level trailing the join by at most that many frames, so such a read reflects the rect as it
   * was at the call (the usual case: the page moved the canvas, THEN called rewoven()). Never on
   * the frame of the call itself. Either way it needs a stereo frame since the last restart, as
   * on the hold path.
   *
   * The cap stays, as a safety: the report is a level, and a layer that never leaves 'withheld'
   * (a CSS effect on an ancestor, rule 7) must not hold a cover up for good. Four holds (never
   * fewer than four default holds, so `firstWovenHoldMs: 0` does not mean "give up at once")
   * after the call, it settles anyway: `woven: false` with the browser's reason while withheld,
   * or `'hold-capped'` if the last read was 'woven' but never qualified.
   */
  _tickWovenState(win, state) {
    const t = nowMs();
    const cap = REWOVEN_MAX_HOLDS * Math.max(win.fwHoldMs, FIRST_WOVEN_HOLD_MS);
    if (win.rw) {
      this._noteRewovenBox(win); // first, so a change seen this frame is not credited to this read
      const rw = win.rw;
      if (state !== 'woven') rw.gap = true;
      else if (
        rw.stereo &&
        (rw.gap ||
          (rw.boxFrame !== null && this._frameCount - rw.boxFrame >= WOVEN_STATE_LAG_FRAMES) ||
          (rw.boxFrame === null && this._frameCount - rw.callFrame >= WOVEN_STATE_LAG_FRAMES))
      ) {
        this._settleRewoven(win, true, 'woven', true);
      }
      if (win.rw && t - rw.calledAt >= cap) {
        if (state === 'woven') this._settleRewoven(win, true, 'hold-capped', true);
        else this._settleRewoven(win, false, readWithheldReason(win.layer) || state, true);
      }
    }
    if (win.fwResult || win.fwLayerAt === null) return;
    // The report trails the frame by a few frames, so a store that just became right is trusted
    // only WOVEN_STATE_LAG_FRAMES later (an earlier 'woven' read can be of the wrong store).
    const storeReady =
      !win.storeWrong && (win.storeOkFrame === null || this._frameCount - win.storeOkFrame >= WOVEN_STATE_LAG_FRAMES);
    if (win.fwStereo && state === 'woven' && storeReady) this._settleFirstWoven(win, true, 'woven', true);
    else if (t - win.fwLayerAt >= cap) {
      if (state === 'woven') this._settleFirstWoven(win, true, win.storeWrong ? 'store-capped' : 'hold-capped', true);
      else this._settleFirstWoven(win, false, readWithheldReason(win.layer) || state, true);
    }
  }

  /**
   * One-shot: the first call wins, later ones are ignored. `confirmed` marks a result read off
   * the browser's report; a confirmed `woven: false` is a capped 'withheld' level, which can still
   * recover, so it is NOT a terminal "will not weave" and leaves rewoven() usable.
   */
  /**
   * The browser REPORTED this layer withheld long enough to settle a firstWoven / rewoven on it:
   * say why, once per window (the reason is otherwise only in the settled result). A console line,
   * nothing else — the window keeps doing exactly what it did.
   */
  _noteWithheld(win, woven, reason, confirmed) {
    if (woven || !confirmed || win.warnedWithheld || !reason || reason === 'pending' || reason === 'hold-capped') return;
    win.warnedWithheld = true;
    console.warn(`[inline3d] the browser withheld this canvas from the weave (${reason}): ${withheldReasonHint(reason)}.`, win.canvas);
  }

  _settleFirstWoven(win, woven, reason, confirmed = false) {
    this._noteWithheld(win, woven, reason, confirmed);
    // Every "will not weave" path lands here, so a pending rewoven() is released with it, and a
    // later one answers at once (firstWoven may have settled woven:true long before).
    if (!woven && !confirmed) {
      if (!win.rwGone) win.rwGone = reason;
      this._settleRewoven(win, false, reason);
    }
    if (win.fwResult) return;
    win.fwResult = Object.freeze({ woven, confirmed, reason, ms: Math.round(nowMs() - win.fwRegAt) });
    win.fwResolve(win.fwResult);
    win.fwResolve = null;
  }

  /** handle.rewoven(): see the handle's doc comment. */
  _rewoven(win) {
    if (!win.fwResult) return win.fwPromise; // still on the first join: the same question
    // A terminal no-weave answers at once. A CONFIRMED woven:false (the first join capped while
    // the browser reported 'withheld') is a level that can recover, so it is measured again.
    if (!win.fwResult.woven && !win.fwResult.confirmed) return Promise.resolve(win.fwResult);
    if (win.rwGone) return Promise.resolve(Object.freeze({ woven: false, confirmed: false, reason: win.rwGone, ms: 0 }));
    if (win.rw) {
      this._restartRewoven(win);
      return win.rw.promise;
    }
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    const t = nowMs();
    // `gap` / `boxFrame` / `callFrame` are the wovenState path's (see _tickWovenState): a
    // 'withheld'/'pending' read since the last restart, the session frame of the last box change
    // (null = none), and the session frame the call was made in.
    win.rw = {
      promise,
      resolve,
      calledAt: t,
      at: t,
      stereo: false,
      box: boxKeyOf(win.canvas),
      gap: false,
      boxFrame: null,
      callFrame: this._frameCount,
    };
    return promise;
  }

  /** A pending rewoven() restarts when the canvas's CSS size or dpr differs from the last look. */
  _noteRewovenBox(win) {
    const rw = win.rw;
    if (!rw) return;
    const box = boxKeyOf(win.canvas);
    if (box === rw.box) return;
    rw.box = box;
    this._restartRewoven(win);
  }

  /** The canvas moved again (a box change, a new layer): the hold starts over from here. */
  _restartRewoven(win) {
    if (!win.rw) return;
    win.rw.at = nowMs();
    win.rw.stereo = false;
    win.rw.gap = false;
    win.rw.boxFrame = this._frameCount;
  }

  _settleRewoven(win, woven, reason, confirmed = false) {
    const rw = win.rw;
    if (!rw) return;
    this._noteWithheld(win, woven, reason, confirmed);
    win.rw = null;
    rw.resolve(Object.freeze({ woven, confirmed, reason, ms: Math.round(nowMs() - rw.calledAt) }));
  }

  // ── rect cover (opts.rectCover) ──────────────────────────────────────────────────────
  //
  // A canvas that is already woven and then moves or resizes goes back through the identity gap
  // (rule 11): until the browser rejoins it at the new rect, the screen shows the page's own
  // raster of it — black, or the squeezed pair. A kiosk demo that moves ONE woven canvas between
  // screens measured 0.4-1.2 s of that, and every page that hit it hand-rolled the same cover.
  // This is that cover, owned by the SDK: a sibling element over the canvas (never a second woven
  // canvas: two 2:1 candidates in one region are refused as ambiguous, rule 6), raised on the
  // frame the change is seen and cut when rewoven() settles.

  /**
   * Per frame, before the draw: has the box (size, dpr, page position) changed since the last look?
   *
   * Where the browser reports `wovenState`, the cover follows that report instead of the hold
   * (_rectCoverFollowReport): a cover is only useful over a tile that is NOT in the weave. Over a
   * tile the browser is still weaving it is worse than nothing, because it is part of the picture
   * that gets woven: a 2D left eye, read as a side-by-side pair, puts each half of it, stretched
   * twice as wide, into one eye (browser-pvt#364, a corner-drag resize on Windows, where the tile
   * stays 'woven' through every step of the drag). Android reports nothing and behaves the same, so
   * 'auto' raises no cover there (_rectCoverChanged).
   */
  _rectCoverCheck(win) {
    const rc = win.rc;
    const ws = win.wsLive && win.layer ? readWovenState(win.layer) : null;
    const key = boxKeyOf(win.canvas);
    if (key !== rc.box) this._rectCoverChanged(win, key, ws);
    if (ws && rc.armed) this._rectCoverFollowReport(win, ws);
  }

  /** The box changed this frame (@p ws: the browser's report this frame, or null where it has none). */
  _rectCoverChanged(win, key, ws) {
    const rc = win.rc;
    const first = rc.box === null;
    const prevW = rc.w;
    const prevH = rc.h;
    rc.box = key;
    rc.w = win.canvas.clientWidth || 0;
    rc.h = win.canvas.clientHeight || 0;
    if (first) return; // the first look is the baseline, not a change
    if (rc.up) this._placeCover(win); // already up: follow the canvas
    // Before the first join the page's own poster covers the canvas (rule 5), and a window that
    // will not weave has nothing to wait for. A confirmed withheld first result still covers.
    const fw = win.fwResult;
    if (!fw || win.rwGone || !(fw.woven || fw.confirmed)) return;
    if (ws) {
      // The report path: nothing is raised on the change itself. The episode stays open until a
      // 'woven' read is about the new rect; a 'pending' / 'withheld' read inside it raises the cover.
      if (!rc.armed) {
        rc.armed = true;
        rc.armedAt = nowMs();
      }
      rc.changeFrame = this._frameCount;
      return;
    }
    // No report on Android, and the browser keeps weaving the tile across the change: the cover would
    // be woven with it, so its one left eye shows as a stretched, doubled picture until the hold is
    // over. 'auto' raises nothing there; a cover the page described itself ({ ... }) still goes up.
    if (rc.cfg.auto && isAndroid(globalThis.navigator)) return;
    if (!rc.up) {
      if (!rc.snapped) rc.aspect = prevH > 0 ? prevW / prevH : 0; // what the eye looked like on screen
      this._raiseCover(win);
    }
    if (rc.cfg.snapshot && !rc.snapped && rc.w > 0 && rc.h > 0) rc.snapWanted = true;
    let p;
    if (win.rw) {
      this._noteRewovenBox(win); // a second change while pending restarts it
      p = win.rw.promise;
    } else {
      p = this._rewoven(win);
      if (win.rw) win.rw.boxFrame = this._frameCount; // the change was seen THIS frame
    }
    if (rc.waiting !== p) {
      rc.waiting = p;
      p.then(() => {
        if (rc.waiting !== p) return;
        rc.waiting = null;
        this._lowerCover(win);
      });
    }
  }

  /**
   * The report path, once per session frame while an episode is open (a change seen, no 'woven'
   * read about the new rect yet):
   *
   * - 'woven': the tile is in the weave, so the cover comes down on this frame if it is up. The
   *   report trails the weave by 1-3 frames (WOVEN_STATE_LAG_FRAMES), so a cover raised over a
   *   rejoin shows woven for at most that long. The episode closes once the read is that many
   *   frames past the last change: it is about the new rect.
   * - 'pending' / 'withheld': the tile left the weave, and the page's own raster of it (black, or
   *   the squeezed pair) is what is on screen. The cover goes up over it, as plain 2D.
   *
   * A layer that never comes back (a CSS effect on an ancestor, rule 7) must not keep a cover up
   * for good: the same cap as rewoven()'s, from the start of the episode, lowers it and closes it.
   */
  _rectCoverFollowReport(win, ws) {
    const rc = win.rc;
    if (ws === 'woven') {
      if (rc.up) this._lowerCover(win);
      if (this._frameCount - rc.changeFrame >= WOVEN_STATE_LAG_FRAMES) rc.armed = false;
      return;
    }
    const cap = REWOVEN_MAX_HOLDS * Math.max(win.fwHoldMs, FIRST_WOVEN_HOLD_MS);
    if (nowMs() - rc.armedAt >= cap) {
      if (rc.up) this._lowerCover(win);
      rc.armed = false;
      return;
    }
    if (rc.up) return;
    // Raised a frame or more after the change, so the page has usually drawn at the new size by
    // now: the snapshot crops from the buffer's own eye aspect rather than the old box's.
    rc.aspect = 0;
    this._raiseCover(win);
    if (rc.cfg.snapshot && rc.w > 0 && rc.h > 0) rc.snapWanted = true;
  }

  _raiseCover(win) {
    const rc = win.rc;
    if (!rc.el) {
      if (typeof document === 'undefined' || !document || typeof document.createElement !== 'function') return;
      if (!win.canvas.parentElement) return;
      const el = document.createElement('canvas');
      el.setAttribute?.('aria-hidden', 'true');
      if (el.dataset) el.dataset.inline3dCover = '';
      const st = el.style;
      st.position = 'absolute';
      st.pointerEvents = 'none'; // the canvas under it keeps its input (orbit, clicks)
      st.margin = '0';
      st.border = '0';
      st.padding = '0';
      st.display = 'none';
      // Stack with the canvas, not under it: a canvas the page raised gets the same z-index.
      try {
        const z = typeof getComputedStyle === 'function' ? getComputedStyle(win.canvas).zIndex : 'auto';
        if (z && z !== 'auto') st.zIndex = z;
      } catch {
        /* no computed style: DOM order alone puts it on top */
      }
      rc.el = el;
    }
    this._placeCover(win);
    rc.el.style.background = rc.cfg.color || coverFillBehind(win.canvas);
    rc.el.style.display = 'block';
    rc.up = true;
    // Declared through the existing exclusion path. On a draw-order browser that is a no-op and
    // the cover is crisp 2D where the tile has left the weave; over a tile still in the weave it is
    // woven with it (_rectCoverCheck). On an older one the full-tile guard refuses it, on purpose:
    // a congruent plate would stage the CANVAS as the overlay. Pre-marked as warned so the SDK's own cover does not trip the page-facing warning.
    this._fullTileWarned.add(rc.el);
    this._applyExclusion(win, rc.el);
  }

  /** Put the cover exactly over the canvas, as its next sibling (the canvas may have been re-parented). */
  _placeCover(win) {
    const rc = win.rc;
    const el = rc.el;
    const c = win.canvas;
    if (!el) return;
    const parent = c.parentElement;
    if (parent && (el.parentElement !== parent || el.previousSibling !== c)) {
      parent.insertBefore(el, c.nextSibling);
    }
    const st = el.style;
    if (c.offsetParent) {
      // Same containing block as the canvas (its offsetParent), so offsets are directly usable.
      st.position = 'absolute';
      st.left = `${c.offsetLeft}px`;
      st.top = `${c.offsetTop}px`;
      st.width = `${c.offsetWidth}px`;
      st.height = `${c.offsetHeight}px`;
    } else {
      // A fixed canvas (no offsetParent): cover its viewport rect.
      const r = c.getBoundingClientRect();
      st.position = 'fixed';
      st.left = `${r.left ?? r.x ?? 0}px`;
      st.top = `${r.top ?? r.y ?? 0}px`;
      st.width = `${r.width}px`;
      st.height = `${r.height}px`;
    }
  }

  /**
   * The last frame, once per cover cycle: the LEFT eye of the side-by-side buffer, cover-fit into a
   * 2D canvas the size of the new CSS box (CSS px, not device px: it is on screen for about a second
   * and must not cost a full-resolution copy). The eye's on-screen aspect was the OLD box's (each
   * eye is stretched to the box by the weave), so the crop is computed from that aspect, not from
   * the buffer's. Never toDataURL: one drawImage, at this moment only. Any failure (a lost
   * context, a tainted source) leaves the solid color.
   */
  _rectCoverSnap(win) {
    const rc = win.rc;
    rc.snapWanted = false;
    const el = rc.el;
    const src = win.canvas;
    if (!el || !rc.up || !(src.width > 1) || !(src.height > 0)) return;
    const bw = Math.max(1, Math.round(rc.w));
    const bh = Math.max(1, Math.round(rc.h));
    const target = bw / bh;
    // A canvas that was hidden (0x0) before the change has no old box to read: the eye half of the
    // buffer, still at its old size at this point, has the same aspect.
    const aspect = rc.aspect > 0 ? rc.aspect : src.width / 2 / src.height;
    let fw = 1;
    let fh = 1;
    if (target > aspect) fh = aspect / target; // wider box: keep the width, crop height
    else fw = target / aspect; // taller box: keep the height, crop width
    const sw = (src.width / 2) * fw;
    const sh = src.height * fh;
    const sx = (src.width / 2 - sw) / 2;
    const sy = (src.height - sh) / 2;
    try {
      el.width = bw;
      el.height = bh;
      const ctx = el.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, bw, bh);
      rc.snapped = true;
    } catch {
      /* the solid color stays */
    }
  }

  /**
   * A live cover (rectCover.live): after each draw while the cover is up, the left eye of the frame
   * just committed, drawn into the cover at the CURRENT box. One drawImage at CSS px per frame, for
   * the second or so the cover is up. The frame is rendered for the box it was drawn at, so it is
   * drawn whole (no crop) — but only once the buffer matches the box (RECT_COVER_LIVE_ASPECT_TOL);
   * before that the previous picture stays.
   */
  _rectCoverLive(win) {
    const rc = win.rc;
    const el = rc.el;
    const src = win.canvas;
    if (!el || !(src.width > 1) || !(src.height > 0) || !(rc.w > 0) || !(rc.h > 0)) return;
    const eye = src.width / 2 / src.height;
    const box = rc.w / rc.h;
    if (Math.abs(eye / box - 1) > RECT_COVER_LIVE_ASPECT_TOL) return;
    const bw = Math.max(1, Math.round(rc.w));
    const bh = Math.max(1, Math.round(rc.h));
    try {
      if (el.width !== bw) el.width = bw;
      if (el.height !== bh) el.height = bh;
      const ctx = el.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(src, 0, 0, src.width / 2, src.height, 0, 0, bw, bh);
    } catch {
      /* the last picture stays */
    }
  }

  _lowerCover(win) {
    const rc = win.rc;
    if (!rc) return;
    rc.up = false;
    rc.snapped = false; // the next cycle takes its own snapshot
    rc.snapWanted = false;
    if (!rc.el) return;
    rc.el.style.display = 'none';
    this._dropExclusion(win, rc.el);
  }

  /** remove() / session end: the cover leaves the DOM with its window. */
  _dropCover(win) {
    const rc = win.rc;
    if (!rc) return;
    rc.waiting = null;
    this._lowerCover(win);
    if (rc.el && rc.el.parentElement) rc.el.parentElement.removeChild(rc.el);
    rc.el = null;
  }

  // ── page lifecycle: bfcache, freeze, restore (browser#87) ───────────────────────────
  //
  // A weaved window's rect reaches the compositor from the session's own rAF: every frame the
  // live session pushes the full list of rects to weave, and the ONLY way to clear a rect is
  // to push a list without it. So a page that simply stops running frames leaves its last
  // list standing — the rects keep weaving over whatever is on screen now. Back/forward
  // navigation does exactly that: bfcache freezes the page mid-loop, the woven tiles stay
  // pinned where they were, and the next page inherits ghost 3D windows (browser#87).
  //
  // The fix is to make the LAST frames before suspension report an empty list: deactivate
  // every live window while frames still run, remember which ones were live, and restore them
  // on the way back. pagehide covers bfcache entry and unload; freeze covers a discarded
  // background tab where pagehide does not fire.

  _bindLifecycle() {
    if (typeof window === 'undefined') return;
    this._onPageHide = () => this._suspend();
    this._onPageShow = (e) => this._resume(!!(e && e.persisted));
    window.addEventListener('pagehide', this._onPageHide);
    window.addEventListener('pageshow', this._onPageShow);
    // Page Lifecycle API (Blink): a frozen tab never gets pagehide/pageshow.
    if (typeof document !== 'undefined' && 'onfreeze' in document) {
      this._onFreeze = () => this._suspend();
      this._onResume = () => this._resume(true);
      document.addEventListener('freeze', this._onFreeze);
      document.addEventListener('resume', this._onResume);
    }
  }

  _unbindLifecycle() {
    if (typeof window === 'undefined') return;
    if (this._onPageHide) window.removeEventListener('pagehide', this._onPageHide);
    if (this._onPageShow) window.removeEventListener('pageshow', this._onPageShow);
    if (this._onFreeze && typeof document !== 'undefined') {
      document.removeEventListener('freeze', this._onFreeze);
      document.removeEventListener('resume', this._onResume);
    }
    this._onPageHide = this._onPageShow = this._onFreeze = this._onResume = null;
    if (this._frameWatchdog) {
      clearTimeout(this._frameWatchdog);
      this._frameWatchdog = null;
    }
  }

  /** Close every live layer so the outgoing frames report an empty rect list. */
  _suspend() {
    if (!this._running || this._suspended) return;
    const was = [];
    for (const win of this._windows.values()) {
      if (win.layer) {
        was.push(win);
        this._deactivate(win);
      }
    }
    this._suspended = was;
  }

  /**
   * Coming back: re-arm the windows that were live. In lazy mode the IntersectionObserver
   * owns that decision, and re-observing re-delivers the CURRENT intersection state — so a
   * tile the user scrolled away from before leaving stays dark, and only what is actually on
   * screen re-weaves. Chrome is rescanned because a restored page may have remounted it.
   */
  _resume(persisted) {
    if (!this._running) return;
    const was = this._suspended;
    this._suspended = null;
    if (was) {
      for (const win of was) {
        if (!this._windows.has(win.canvas)) continue; // removed while we were away
        if (this._lazy && this._observer) {
          this._observer.unobserve(win.observeEl);
          this._observer.observe(win.observeEl);
        } else {
          this._activate(win);
        }
      }
    }
    this._lastChromeScan = 0; // the 1 s throttle must not swallow the restore rescan
    this._scanChrome();
    this._armDprWatch(); // the restore may be on a different-scale display
    if (persisted) this._watchForStalledFrames();
  }

  /**
   * A bfcache restore can hand back a session whose pending animation frame never arrives —
   * the loop was suspended between request and callback, and nothing re-issues it. The
   * manager then looks alive (`_running`) while no window ever paints again. Give it a second
   * to prove otherwise, then start a fresh loop (which retires the stalled one by id).
   */
  _watchForStalledFrames() {
    if (this._frameWatchdog || typeof setTimeout !== 'function') return;
    const before = this._frameCount;
    this._frameWatchdog = setTimeout(() => {
      this._frameWatchdog = null;
      if (!this._running || this._frameCount !== before) return; // frames arrived
      this._requestFrame(/*force*/ true);
    }, 1000);
  }

  _teardown() {
    if (!this._running) return;
    this._running = false;
    if (liveManager === this) liveManager = null;
    this._unbindLifecycle();
    this._disarmDprWatch();
    // A transition in flight dies with the session: nothing will drive the ramp, and the held
    // request has nowhere to go — so the page's promise is settled rather than left pending.
    this._disarmModeSwitchTick();
    this._modeSwitch.cancel();
    this._msArmedUp = false;
    this._settlePendingDown('closed', 'the inline-3D session closed first');
    if (this._observer) this._observer.disconnect();
    for (const win of this._windows.values()) {
      this._stopOverlayScan(win);
      this._stopSizeWatch(win);
      if (win.layer) {
        try {
          win.layer.close();
        } catch {
          /* ignore */
        }
        win.layer = null;
      }
      // The repaint _deactivate has always done, which this path used to skip (web#28). Closing
      // the layer also clears the browser's tracked rect, so from here nothing suppresses these
      // canvases and nothing will ever repaint them either — whatever is in the backing store
      // when the session ends is what the page shows from now on. A side-by-side pair is the one
      // thing that must not be. AFTER the close, so the flat frame is the last thing committed.
      this._paintMono(win);
      this._notifyLayerLost(win);
      this._settleFirstWoven(win, false, 'session-ended');
      this._dropCover(win);
      this._noteLayerFramed(win, false);
      this._restoreCanvasStyle(win);
    }
    this._checkDepthScaleAvailable(); // before the windows and listeners go
    markWeaving(-this._windows.size);
    this._windows.clear();
    this._claims.clear();
    // Nobody is tracked through a session that has ended: say so ONCE, before the listeners are
    // dropped, so a page that gated its UI on 'tracking' is released rather than left latched. A
    // browser that never reported one is already 'unknown' and this is silent.
    this._setTrackingState('unknown');
    // Page listeners go with the session that fed them: a manager whose session has ended will
    // never emit again, and holding the callbacks would keep the page's closures alive.
    this._displayListeners.clear();
    if (this._liftObserver) {
      this._liftObserver.disconnect();
      this._liftObserver = null;
    }
  }
}

// ── small helpers ─────────────────────────────────────────────────────────────────────

/** `firstWovenHoldMs`, validated: a finite number >= 0, else the default. */
function firstWovenHold(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : FIRST_WOVEN_HOLD_MS;
}

/**
 * True when an image source has something to draw: a loaded image, a sized canvas or bitmap. A
 * source that reports no size at all (a test double) keeps the old rule: present = drawable.
 */
function sourceHasPixels(src) {
  if (!src) return false;
  const w = src.naturalWidth ?? src.videoWidth ?? src.width;
  const h = src.naturalHeight ?? src.videoHeight ?? src.height;
  if (w === undefined && h === undefined) return true;
  return w > 0 && h > 0;
}

function loadImage(source) {
  if (typeof source !== 'string') return Promise.resolve(source); // element/bitmap/canvas
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = source;
  });
}

// Draw one eye region with optional baked rounded corners. Corners are left transparent so
// the canvas's page background shows through (as a CSS radius would have).
function drawEye(ctx, src, sx, sy, sw, sh, dx, dy, dw, dh, radius, feather) {
  if (radius > 0 && ctx.roundRect) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(dx, dy, dw, dh, radius);
    ctx.clip();
    ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
    ctx.restore();
  } else {
    ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
  }
  if (feather > 0) {
    featherEye(ctx, dx, dy, dw, dh, feather);
  }
}

// The right half of a partly flattened SBS paint: the LEFT eye, with the right eye over it at
// `amount` (0 = left only). Clipped and feathered once, as one eye, for the same reason drawEye is.
function drawEyeBlend(ctx, src, halfSrc, srcH, dx, dh, amount, radius, feather) {
  ctx.save();
  if (radius > 0 && ctx.roundRect) {
    ctx.beginPath();
    ctx.roundRect(dx, 0, dx, dh, radius);
    ctx.clip();
  }
  ctx.drawImage(src, 0, 0, halfSrc, srcH, dx, 0, dx, dh);
  if (amount > 0) {
    ctx.globalAlpha = amount;
    ctx.drawImage(src, halfSrc, 0, halfSrc, srcH, dx, 0, dx, dh);
  }
  ctx.restore();
  if (feather > 0) featherEye(ctx, dx, 0, dx, dh, feather);
}

// Fade this EYE's outer edges to transparent, so the 3D window dissolves into the page
// instead of ending at a hard rectangle. Same spirit as the runtime feathering a 3D zone's
// edge — but note that is the hardware WISH MASK (it drives the hardware display state, never
// content); this is the content-side equivalent, and the two are independent.
//
// Per-eye, like cornerRadius, and for the same reason: the weave splits the element's rect
// down the middle, so anything applied across the whole (side-by-side) buffer gets halved —
// each eye would get an inner fade along the split line that must not exist, and only half
// its outer edge. A CSS mask/filter on the canvas has exactly that bug.
//
// destination-out with an alpha ramp erases toward transparent, so it works on top of
// whatever was just drawn (image, video frame) without knowing the content.
function featherEye(ctx, x, y, w, h, px) {
  const f = Math.min(px, Math.floor(Math.min(w, h) / 2));
  if (f <= 0) return;
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  const edges = [
    // [x, y, w, h, gradient-from, gradient-to]
    [x, y, w, f, [x, y], [x, y + f]],                       // top
    [x, y + h - f, w, f, [x, y + h], [x, y + h - f]],       // bottom
    [x, y, f, h, [x, y], [x + f, y]],                       // left
    [x + w - f, y, f, h, [x + w, y], [x + w - f, y]],       // right
  ];
  for (const [ex, ey, ew, eh, from, to] of edges) {
    const g = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
    g.addColorStop(0, 'rgba(0,0,0,1)');   // fully erased at the outer edge
    g.addColorStop(1, 'rgba(0,0,0,0)');   // untouched inside
    ctx.fillStyle = g;
    ctx.fillRect(ex, ey, ew, eh);
  }
  ctx.restore();
}
