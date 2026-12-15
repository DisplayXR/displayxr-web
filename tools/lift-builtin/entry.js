// entry.js — the DisplayXR Browser's built-in "Convert to 3D".
//
// Built by tools/lift-builtin/build.mjs into ONE classic script (IIFE) the browser injects into its
// lift isolated world (displayxr-browser-pvt patches 0220/0221) once per document. Then, per
// context-menu pick:
//
//     __dxrLift.convertAt(x, y, 'image'|'video'|'canvas')   // x,y: visual-viewport CSS px
//
// It exposes exactly `globalThis.__dxrLift = { convertAt, convertMain, mainMedia, cancelAll,
// setLiftState, status, version, liveStills, convertState }` (frozen).
//
// LIVE STILLS. convertAt's 4th argument may carry `mode: 'live'` (browser patch 0459+): a picture
// is then converted IN PLACE by the browser on the runtime's live stream, exactly like a video, and
// gets the same chip (Explore / Exit) — instead of going straight to the explore view. Convert and
// explore are separate: Explore on the chip is the explicit way into the splat view. `liveStills:
// true` advertises the option, so a browser can tell this bundle from an older one that ignores it.
//
// CONVERT STATE. The browser keeps one "Convert to 3D" state per tab (its shortcut, app menu and
// context menu read it). This bundle tells it how many lifts are live in this document — after a
// lift is established, when a handle is disposed (the chip's Exit, a toggle-off, an eviction) and
// from cancelAll — with `POST displayxr-lift://convert {"lifts": n}` (report.js has the contract).
// `convertState: true` advertises it. A browser that does not serve the host costs one console
// line, once.
// Everything else — the SDK, the PlayCanvas engine slice — lives in this IIFE's closure. (The real isolation is
// Chromium's: isolated worlds share the DOM, never the JS heap, so page script cannot reach even
// `__dxrLift`.)
//
// THE RUNTIME CONVERTS (ADR-053). This bundle carries no model, no ONNX Runtime and no in-page
// converter: there is nothing here to fall back to. The browser's menu decides whether the runtime's
// conversion stack takes the element and passes it as convertAt's 4th argument `{native, liftState}`
// (browser patch 0331); an older browser passes nothing and convertAt asks `liftCapabilities()`
// itself (GET displayxr-lift://caps — asked afresh on every pick, NEVER cached: a cached non-READY
// answer once latched the wrong path for the whole session after a cold boot). When the runtime
// converts, a <video>/<img> is converted by the BROWSER in place — lift() only sets
// `dxr-lift="auto"` and mounts the chip (Explore / Exit / ↓ SOG). Explore asks the runtime for a
// Gaussian scene (`displayxr-lift://lift/gaussians`). Up to caps.maxStreams conversions may run
// side by side.
//
// Readiness (runtime conversion-providers §7.4/§8.1): the browser's coarse state is
// `waiting | ready | unavailable`. `waiting` is a reason to WAIT — the element keeps its own 2D frame
// and the chip shows a spinner; the browser lifts it by itself once its converter is READY. Only
// `unavailable` ends the lift: the element stays the page's own 2D element. The browser pushes every
// change with `__dxrLift.setLiftState(s, reason)`. `unavailable` without a reason = no converter at
// all (an old runtime whose module never came up): a lift that never reached READY is removed. With a
// reason (`download | failed | timeout`: the converter is there but could not start) the lift and its
// chip stay, the chip says why, and a later `waiting` or `ready` carries on from there.
//
// Test hook: `globalThis.__dxrLiftConfig = { schemeMap: { 'displayxr-lift://': 'http://…/' }, workers:
// 'worker'|'main-thread', lift: <stand-in for lift()> }` set BEFORE the bundle runs rewrites those
// prefixes, forces the worker mode, and (unit tests only: test/lift-builtin-report.test.mjs) replaces
// lift() with a fake handle factory. The browser never sets it.

import { lift } from '../../js/lift/lift.js';
import { liftCapabilities } from '../../js/lift/native.js';
import { resolveMediaAt, findMainMedia, noLiftHint } from '../../js/lift/placement.js';
import { probeWorkers, workerState, forceWorkerMode } from './workers.js';
import { decideLift, LIFT_STATES } from './decide.js';
import { createConvertReporter } from './report.js';

/* global __DXR_LIFT_VERSION__ */
const VERSION = typeof __DXR_LIFT_VERSION__ === 'string' ? __DXR_LIFT_VERSION__ : 'dev';

(function install() {
  const G = globalThis;
  if (G.__dxrLift && G.__dxrLift.version) return; // injected twice into one document: keep the first

  const cfg = G.__dxrLiftConfig || {};
  const map = cfg.schemeMap || null;
  const rewrite = (u) => {
    if (!map || typeof u !== 'string') return u;
    for (const k of Object.keys(map)) if (u.startsWith(k)) return map[k] + u.slice(k.length);
    return u;
  };
  if (cfg.workers) forceWorkerMode(cfg.workers);
  const liftImpl = typeof cfg.lift === 'function' ? cfg.lift : lift;

  const nativeFetch = map
    ? (input, init) => G.fetch(typeof input === 'string' ? rewrite(input) : input, init)
    : undefined;

  /** element → handle. Up to caps.maxStreams conversions at a time (oldest evicted first). */
  const lifts = new Map();
  // The browser's tab-level Convert state follows this count (report.js). Fire-and-forget.
  // MAIN FOLLOW. A lift started by convertMain (the browser's command, no pick point) is a request
  // for "this player in 3D", not for one element: players replace the <video> element between
  // clips (a pre-roll, the next item), the old element leaves the document and its lift ends with
  // it. While following, the next main video is converted in its place, and the count reported to
  // the browser stays up over the gap so the tab's Convert state does not blink off. The chip's
  // Exit, a toggle-off and cancelAll end the following.
  const FOLLOW_MS = 8000;
  const FOLLOW_POLL_MS = 250;
  let follow = null; // null | { type, mode, hint, el }
  let seekTimer = null;
  let seeking = false;
  // Set when the following gave up (the player's video went away and no other came): the next
  // report of 0 carries `lost: true`. Cleared by that report and by anything the user does.
  let lostMain = false;
  const reporter = createConvertReporter({
    count: () => lifts.size + (seeking ? 1 : 0),
    lost: () => {
      const l = lostMain;
      lostMain = false;
      return l;
    },
    fetch: nativeFetch,
  });
  const report = () => {
    reporter.report();
  };
  let lastCaps = null;
  let chain = Promise.resolve();

  function toClient(x, y) {
    // The browser hands visual-viewport CSS px; elementsFromPoint wants layout-viewport client px.
    const vv = G.visualViewport;
    if (!vv || !vv.scale) return [x, y];
    return [vv.offsetLeft + x / vv.scale, vv.offsetTop + y / vv.scale];
  }

  const TAGS = { image: 'IMG', video: 'VIDEO', canvas: 'CANVAS' };

  function pick(x, y, mediaType) {
    const want = TAGS[mediaType];
    const el = resolveMediaAt(x, y, document);
    if (!want || (el && el.tagName === want)) return el;
    // The menu said what it hit; prefer an element of that kind at the point over a neighbour.
    for (const e of document.elementsFromPoint(x, y)) if (e.tagName === want) return e;
    return el;
  }

  function stopFollow() {
    follow = null;
    lostMain = false;
    if (seekTimer !== null) G.clearTimeout(seekTimer);
    seekTimer = null;
    seeking = false;
  }

  /** The followed element left the document: convert the next main video when one shows up. */
  function seekNext() {
    if (seeking || !follow) return;
    const f = follow;
    const t0 = Date.now();
    seeking = true;
    const giveUp = () => {
      if (follow === f) {
        follow = null;
        lostMain = true;
      }
      seeking = false;
      seekTimer = null;
      report();
    };
    const poll = () => {
      seekTimer = null;
      if (follow !== f) return giveUp();
      let next = null;
      try {
        next = findMainMedia(f.type, document);
      } catch {
        next = null;
      }
      const usable = next && next !== f.el && next.isConnected !== false && !lifts.has(next) && !(next.tagName === 'VIDEO' && next.mediaKeys);
      if (!usable) {
        if (Date.now() - t0 >= FOLLOW_MS) return giveUp();
        seekTimer = G.setTimeout(poll, FOLLOW_POLL_MS);
        return;
      }
      chain = chain
        .then(async () => {
          if (follow !== f) return;
          const r = await liftElement(next, await decide(f.hint), f.mode);
          if (r && r.ok) f.el = next;
          else if (follow === f) {
            follow = null;
            lostMain = true;
          }
        })
        .catch(() => {
          if (follow === f) follow = null;
        })
        .then(() => {
          seeking = false;
          report();
        });
    };
    seekTimer = G.setTimeout(poll, FOLLOW_POLL_MS);
  }

  function removeHandle(el) {
    const h = lifts.get(el);
    lifts.delete(el);
    if (h) try { h.remove(); } catch { /* already gone */ }
    report();
  }

  /**
   * The page marked this element "already 3D" (data-inline3d-no-lift, or the page weaves its own
   * inline3d tile). A hint only: the user asked, so the conversion goes ahead and the page's
   * author hears about it in the console.
   */
  function warnNoLift(el) {
    const why = noLiftHint(el);
    if (!why) return null;
    console.warn(
      '[DisplayXR lift] converting a <' + el.tagName.toLowerCase() + '> the page marked as not for conversion (' +
        (why === 'weaving' ? 'the page weaves its own 3D' : 'data-inline3d-no-lift') + '): the user asked for it'
    );
    return why;
  }

  /** The browser's last pushed coarse state (null until the first push). */
  let pushedState = null;
  /** The reason that came with it ('' = none), and how many pushes there have been. */
  let pushedReason = '';
  let pushes = 0;
  /** element → true once its lift has seen READY. */
  const sawReady = new WeakMap();

  /**
   * What to do for this pick: the browser's own decision when it gave one (0331's 4th argument),
   * else a FRESH caps query. Never a cached answer.
   */
  async function decide(hint) {
    const caps = await liftCapabilities(nativeFetch ? { fetch: nativeFetch } : {}).catch(() => ({ native: false, liftState: 'unavailable' }));
    return decideLift(caps, hint);
  }

  async function convert(x, y, mediaType, hint, asked) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'bad-point' };
    if (mediaType && !TAGS[mediaType]) return { ok: false, reason: 'bad-media-type' };
    const [cx, cy] = toClient(x, y);
    const el = pick(cx, cy, mediaType);
    if (!el) return { ok: false, reason: 'no-media-at-point' };
    // Toggle: converting a lifted element again turns it back.
    if (lifts.has(el)) {
      removeHandle(el);
      return { ok: true, action: 'removed' };
    }
    if (el.tagName === 'VIDEO' && el.mediaKeys) return { ok: false, reason: 'encrypted-media' };
    if (el.tagName === 'IMG' && !(el.complete && el.naturalWidth > 0)) return { ok: false, reason: 'image-not-loaded' };
    // The runtime converts <video> and <img>; nothing in this bundle converts a <canvas>.
    if (el.tagName === 'CANVAS') return { ok: false, reason: 'canvas-not-supported' };
    warnNoLift(el);
    // Only 'live' is taken from the browser: a still the browser converts in place (see LIVE
    // STILLS above). Anything else keeps lift()'s defaults (video live, picture explore).
    const mode = hint && typeof hint === 'object' && hint.mode === 'live' ? 'live' : undefined;
    return liftElement(el, await decide(hint), mode, asked);
  }

  /** Convert the document's main video (no pick point), or turn it back if it is already converted. */
  async function convertMain(mediaType, hint, asked) {
    if (mediaType && mediaType !== 'video' && mediaType !== 'image') return { ok: false, reason: 'bad-media-type' };
    const el = findMainMedia(mediaType || 'video', document);
    if (!el) return { ok: false, reason: 'no-media-in-document' };
    if (lifts.has(el)) {
      stopFollow();
      removeHandle(el);
      return { ok: true, action: 'removed' };
    }
    if (el.tagName === 'VIDEO' && el.mediaKeys) return { ok: false, reason: 'encrypted-media' };
    if (el.tagName === 'IMG' && !(el.complete && el.naturalWidth > 0)) return { ok: false, reason: 'image-not-loaded' };
    warnNoLift(el);
    const mode = hint && typeof hint === 'object' && hint.mode === 'live' ? 'live' : undefined;
    const r = await liftElement(el, await decide(hint), mode, asked);
    if (r.ok && el.tagName === 'VIDEO') {
      stopFollow();
      follow = { type: mediaType || 'video', mode, hint, el };
    }
    return r;
  }

  /** `asked`: the push count when the user asked (omitted by the follower, whose hint is an old one). */
  async function liftElement(el, caps, mode, asked = -1) {
    lastCaps = caps;
    // The runtime's converter takes the element — while it warms too. When it does not (`unavailable`:
    // no converter in the runtime), there is no in-page path: the element stays the page's own 2D.
    if (!caps.native) return { ok: false, reason: 'converter-unavailable' };

    // Up to caps.maxStreams conversions coexist; the oldest is evicted for a new one.
    const maxNative = Math.max(1, Number.isFinite(caps.maxStreams) && caps.maxStreams > 0 ? caps.maxStreams : 1);
    const keep = [...lifts.keys()];
    while (keep.length >= maxNative) removeHandle(keep.shift());

    await probeWorkers(); // decides the gsplat sorter's worker path before anything is created
    let h;
    try {
      // ownLiftAttr: the built-in owns the element's lift state by definition — the browser's menu
      // (lift_trigger.cc) sets dxr-lift="auto" BEFORE this runs, and restoring that on Exit /
      // toggle-off left the element converting with no handle (a second Convert double-converted).
      h = await liftImpl(el, { ui: 'builtin', native: caps, ownLiftAttr: true, ...(mode ? { mode } : {}) });
    } catch (e) {
      return { ok: false, reason: 'lift-failed: ' + ((e && e.message) || e) };
    }
    lifts.set(el, h);
    // A push that arrived while lift() was being set up wins over the pick-time answer.
    // Not an `unavailable` from BEFORE the user asked: asking again makes the browser start a fresh
    // attempt, and its answer (`waiting`) is the newer one.
    const stale = pushedState === 'unavailable' && pushes === asked;
    if (pushedState && !stale && pushedState !== h.liftState && h.setLiftState) h.setLiftState(pushedState, pushedReason);
    if (h.liftState === 'ready') sawReady.set(el, true);
    report(); // established: the browser's tab state is "converting" from now on
    h.on('statechange', ({ state, reason }) => {
      if (state !== 'disposed') return;
      if (lifts.get(el) === h) lifts.delete(el);
      // The followed element left the document (the player replaced it): look for the next one.
      // Anything else that ends it (the chip's Exit, a toggle-off, an eviction) ends the following.
      if (follow && follow.el === el) {
        if (reason === 'disconnected') seekNext();
        else stopFollow();
      }
      report(); // the chip's Exit, a toggle-off, an eviction: the browser's tab state follows
    });
    h.on('error', ({ error, fatal }) => {
      if (fatal) console.warn('[DisplayXR lift]', (error && error.message) || error);
    });
    return { ok: true, action: 'lifted', element: el.tagName.toLowerCase(), workers: workerState.mode, mode: 'native', liftState: h.liftState };
  }

  /** The browser's state push (OnLiftTaskStateChanged, forwarded to the lift world). */
  function onLiftState(s, reason) {
    if (!LIFT_STATES.includes(s)) return;
    const why = s === 'unavailable' && typeof reason === 'string' ? reason : '';
    const news = s !== pushedState || why !== pushedReason;
    pushedState = s;
    pushedReason = why;
    pushes++;
    const drop = [];
    for (const [el, h] of lifts) {
      if (h.setLiftState) h.setLiftState(s, why);
      if (s === 'ready') sawReady.set(el, true);
      // Unavailable = this runtime will not convert (an old runtime whose module never came up, or
      // none at all): a lift that never saw READY ends here, and the element is the page's own 2D.
      // With a reason the converter exists but could not start: the lift stays and its chip says why.
      else if (s === 'unavailable' && !why && !sawReady.get(el)) drop.push(el);
    }
    if (why && news && lifts.size) console.warn(`[DisplayXR lift] the converter could not start (${why}); left as 2D`);
    for (const el of drop) {
      removeHandle(el);
      console.warn('[DisplayXR lift] the runtime has no converter for this element; left as 2D');
    }
  }

  const api = {
    version: VERSION,
    /** convertAt honours `hint.mode === 'live'` for a picture (in place + chip, not explore). */
    liveStills: true,
    /** The live-lift count is reported to the browser (`POST displayxr-lift://convert`, report.js). */
    convertState: true,
    /**
     * Convert the media under (x, y) — visual-viewport CSS px — or turn it back if it is already
     * converted. Calls are serialised. Resolves {ok, reason?, action?}; never rejects.
     */
    convertAt(x, y, mediaType, hint) {
      const asked = pushes;
      const p = chain.then(() => convert(+x, +y, mediaType, hint, asked)).catch((e) => ({ ok: false, reason: 'internal: ' + ((e && e.message) || e) }));
      chain = p;
      return p;
    },
    /**
     * Convert this document's main video (or image) with no pick point — for a browser command or
     * menu entry that works where the page cancels `contextmenu` or an overlay hides the element.
     * Same results as convertAt, plus reason 'no-media-in-document'. A cross-origin frame has its
     * own __dxrLift: the browser asks each frame's mainMedia() and calls convertMain in the winner.
     */
    convertMain(mediaType, hint) {
      const asked = pushes;
      const p = chain.then(() => convertMain(mediaType, hint, asked)).catch((e) => ({ ok: false, reason: 'internal: ' + ((e && e.message) || e) }));
      chain = p;
      return p;
    },
    /**
     * What convertMain would pick, without converting: {found, element (tag name), area, playing,
     * encrypted, lifted, duration (s; -1 live, 0 unknown), noLift ('element' | 'weaving' | null:
     * the page's "already 3D" hint — rank such a frame after the others, never refuse it)}.
     */
    mainMedia(mediaType) {
      const el = findMainMedia(mediaType || 'video', document);
      if (!el) return { found: false };
      const r = el.getBoundingClientRect();
      const d = el.tagName === 'VIDEO' ? el.duration : NaN;
      // Flat JSON only (strings, numbers, booleans): the browser reads it across the isolated-world boundary.
      return { found: true, element: el.tagName.toLowerCase(), area: Math.round(r.width * r.height), playing: el.tagName === 'VIDEO' && !el.paused && !el.ended, encrypted: !!el.mediaKeys, lifted: lifts.has(el), duration: d === Infinity ? -1 : Number.isFinite(d) ? d : 0, noLift: noLiftHint(el) };
    },
    /**
     * The browser's coarse lift state changed: 'waiting' | 'ready' | 'unavailable'. Called by the
     * browser only (it runs in the lift world, which page script cannot reach). `reason`, only with
     * 'unavailable': 'download' | 'failed' | 'timeout' = the converter could not start, and the chip
     * says so; none = there is no converter.
     */
    setLiftState(s, reason) {
      onLiftState(String(s), reason);
    },
    /** Remove every lift in this document (elements are restored). */
    cancelAll() {
      stopFollow();
      for (const el of [...lifts.keys()]) removeHandle(el);
      report(); // also when there was nothing to remove: the browser asked, so answer with 0
    },
    /** Plain-data snapshot for diagnostics (no handles, no elements). */
    status() {
      return {
        version: VERSION,
        workers: { ...workerState },
        caps: lastCaps ? { ...lastCaps } : null,
        liftState: pushedState,
        liftReason: pushedReason || null,
        lifts: [...lifts.entries()].map(([el, h]) => ({ element: el.tagName.toLowerCase(), state: h.state, woven: !!h.woven, native: !!h.native, stats: { ...h.stats } })),
      };
    },
  };
  Object.defineProperty(G, '__dxrLift', { value: Object.freeze(api), writable: false, configurable: false, enumerable: false });
})();
