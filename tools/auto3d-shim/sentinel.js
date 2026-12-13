// DisplayXR auto-3D — the sentinel. PROTOTYPE, not a product.
//
// `function dxrSentinel(cfg, cap)`: the only part evaluated in every frame at document start
// (dist/auto3d-sentinel.js). The host calls it with the frozen per-frame `cfg` and the capability
// object `cap` (see core.js's header); neither is ever put on `window`. It is small on purpose:
// on a page with no engine it is all that ever runs, and the core (cap.loadCore()) is never parsed.
//
// What it owns:
//   - the DisplayXR check (inert anywhere else) and the double-injection marker: a value-only
//     `window[Symbol.for('dxr.auto3d')] = true`; the first injector wins (a dev extension and the
//     product injector in one browser);
//   - `S.intrinsics`: browser built-ins snapshotted before any page script can patch them (risk
//     R4 — the core and the chip load late);
//   - the `navigator.xr.requestSession` wrapper (risk R3): a page that asks for inline-3d /
//     immersive-* itself owns XR, and the core must hear of it even when the request comes first;
//   - engine DETECTION, and loading the core LAZILY, at most once, only when an engine is found:
//       three.js    the `__THREE_DEVTOOLS__` EventTarget (three r105+ announces its revision and
//                   every renderer / scene to it). The core loads synchronously inside the
//                   listener for the first 'register' / 'observe' event, and that event and every
//                   later one are forwarded to the core's three.js adapter.
//       PlayCanvas  the AppBase constructor's `AppBase._applications[canvas.id] = this`: a canvas
//                   `id` read arms a one-shot setter for exactly that key on Object.prototype for
//                   the rest of the task (removed at the next microtask checkpoint); the engine's
//                   assignment lands on it and hands over the app. The `id` read is watched with a
//                   PER-INSTANCE accessor on the canvas (never on Element.prototype: a prototype
//                   accessor slows every element's id read, risk R2), armed (a) on every <canvas>
//                   in the DOM at readystatechange → 'interactive' — before deferred / module
//                   scripts run, and `new Application(canvas)` reads the id BEFORE it creates the
//                   context (risk R1) — (b) on every <canvas> ADDED to the document, parser- or
//                   script-inserted, through one MutationObserver (childList + subtree on the
//                   document) from document start until an app is found / the traps come off / the
//                   first mutation after load + 10 s (it disconnects itself: no timer), and (c) on
//                   a canvas's first webgl / webgl2 / experimental-webgl / webgpu getContext(). On
//                   WebGPU the context ALWAYS exists before the id read (createGraphicsDevice →
//                   initWebGpu → getContext('webgpu'), then `new AppBase(canvas)`), so (c) alone
//                   finds a WebGPU app, script-created canvas or not. The first WebGL context also
//                   starts the
//                   globals search: `window.pc.app`, `pc.AppBase.getApplication()`, `window.app`,
//                   in the next microtask, at DOMContentLoaded / load, then every 500 ms, 40 times
//                   (once per document). There is NO `window.pc` accessor ('pc' in window stays
//                   false). A WebGPU context starts only the timer-free part of that search (the
//                   microtask, DOMContentLoaded / load looks) and owns no sweep timer: its trap expires
//                   lazily (§3.3), so a WebGPU page with no engine gets no sentinel timer. A canvas
//                   trap is removed once an app is found, on a '2d' context, or 10 s after load. The
//                   core loads only when an app is actually found.
//       Babylon.js  the ThinEngine constructor's `this._gl = canvas.getContext('webgl2', …)` (WebGPUEngine:
//                   `this._context = canvas.getContext('webgpu')` in initAsync): a getContext that LOOKS LIKE
//                   Babylon's arms a one-shot setter for `_gl` (`_context`) on Object.prototype for the rest of
//                   that task (removed at the next microtask checkpoint: two engines made in one task are both
//                   seen). Looks like Babylon's: WebGL, the context attributes are the engine's own options
//                   object, to which AbstractEngine's constructor has added `lockstepMaxSteps` and `timeStep`
//                   (7.x - 9.x); WebGPU, the call comes from WebGPUEngine's `_initializeContextAndSwapChain`
//                   (the stack, read only on a webgpu getContext; the method name survives minification). Any
//                   other getContext arms nothing, so on a page without Babylon `'_gl' in anyObject` /
//                   `'_context' in anyObject` never changes (David, review of #252). The
//                   engine's assignment lands on it, the setter re-creates the property as an ordinary own
//                   property and, when its receiver is a Babylon engine (runRenderLoop, scenes, …), hands
//                   it over: no global needed (ESM bundles), the core loads INSIDE the constructor, before
//                   the page has a scene. A UMD page (the CDN build) is also found through the globals
//                   search below (`BABYLON.EngineStore.Instances`). Not seen: an engine built on a WebGL
//                   context the page created itself in an EARLIER task (`new Engine(gl)`), with no global.
//     Not seen (PlayCanvas): a canvas created by script with no global AND handed to
//     `new Application()` in the SAME task that inserted it (or before inserting it) — the
//     observer's callback is a microtask, so the id is read before the trap exists, and before the
//     context does. The sentinel says so, once, in the console. A canvas inserted in one task and
//     used in a later one (the launcher pattern: create, insert, await config / scripts, then
//     `new Application`) is armed by the observer and found.
//   - once a canvas goes live (any engine), the core calls S.settle(canvas): the PlayCanvas search
//     (poll, id traps, observer) stops, unless a DIFFERENT canvas has a WebGL context, and restarts if
//     one gets one later. S.disarm() (the core standing down for good) takes everything off for good.
//   - a BARE WebGL context (v0.8.4 the globe route, v0.9.0 the GL level; cfg.engines.globe / .gl): no
//     engine to recognise by name, so the renderer must be recognised by what it DRAWS, which needs the
//     core. ONE hand-off serves both routes: every webgl / webgl2 context (at most GL_MAX) gets one check
//     timer (GL_WAIT_MS, re-armed while its canvas is not in the document or not bigger than 300 x 150, at
//     most GL_TRIES times); when it passes, the context goes to the core's bare-WebGL arbiter
//     (core.webgl.consider: the globe part looks first, the GL-level adapter gets what it gives away), which
//     loads the core on a page with no engine. A canvas an engine adapter claims is dropped at the check.
//     On a WebGL2 context ONE set of own-property wrappers is installed at its creation (item 5); both
//     routes attach to it (rec.slot), never a second layer.
//   - the page's opt-out, `<meta name="displayxr-auto3d" content="off">` (S.optedOut()): checked on
//     the first WebGL context and again when an engine is found; opted out = the core is never
//     loaded, the traps come off, one { status: 'optout' } report, one console line. Once the core
//     is loaded it asks S.optedOut() itself (before activating, and every 30 session frames).
//   - a USER block (cfg.decision === 'block', outside dev): detect-only. The core is NEVER loaded;
//     once an engine is detected the sentinel reports { status: 'off', engine } once (so the
//     browser can offer a re-enable) and takes its traps off. The requestSession wrapper stays
//     installed under block: it costs nothing and keeps the stand-down correct should the site be
//     enabled later in this document's life (a dev toggle). In dev the core still loads under
//     block (on detection): the HUD and Ctrl+Alt+3 need it.
//   - a page that owns XR (foreign) before any engine is found, outside dev: nothing to convert, so
//     the traps come off and the core is never loaded (the dev build still loads it, for the HUD).
//
// PAGE-VISIBLE surface (everything a page script could observe), with no engine on the page:
//   1. `window.__THREE_DEVTOOLS__` — a configurable, non-enumerable accessor holding an EventTarget
//      (only when cfg.engines.three !== false);
//   2. `HTMLCanvasElement.prototype.getContext` — replaced by a wrapper (the only prototype change;
//      only when cfg.engines.playcanvas, cfg.engines.babylon, cfg.engines.globe or cfg.engines.gl is not false);
//   3. `navigator.xr.requestSession` — replaced by a wrapper (own property of the XRSystem);
//   4. an own, non-enumerable `id` accessor on armed <canvas> elements (none on a page without
//      canvases), plus, for the rest of a task in which an armed canvas's id was read, a one-shot
//      non-enumerable setter for that key on Object.prototype; and, for the rest of a task in which a
//      Babylon engine created its WebGL (WebGPU) context, a one-shot non-enumerable `_gl` (`_context`)
//      setter on Object.prototype (only when cfg.engines.babylon !== false; never on a page without Babylon);
//   5. (cfg.engines.gl or cfg.engines.globe not false) on each WebGL2 context, from its creation, own-property
//      wrappers for GL_HOOKS and every other state-setting call (GL_NO_REC: not queries, creation / deletion,
//      shader compilation, pixel uploads); they forward until the globe part or the GL-level adapter attaches
//      to them (rec.slot / rec.tap); off when an engine adapter claims the canvas or the check gives up; and
//      one check timer per webgl / webgl2 context (the bare-WebGL hand-off above);
//   and the value-only symbol marker above. No timer (other than item 5's), no listener beyond one 'readystatechange' and
//   the one MutationObserver on the document (not page-visible), no other window key, no prototype
//   descriptor anywhere else.
function dxrSentinel(cfg, cap) {
  const TAG = '[dxr-auto3d]';
  const MARK = Symbol.for('dxr.auto3d');
  if (window[MARK]) return; // another injector armed this document first
  if (typeof window.XRDisplayLayer !== 'function' || !navigator.xr) return; // not the DisplayXR Browser: inert
  try { Object.defineProperty(window, MARK, { value: true }); } catch (e) { return; }

  // Built-ins the sentinel itself calls after page scripts ran (R4): captured now, called through
  // the captured Reflect.apply (never `.call`, which a page can patch).
  const apply = Reflect.apply;
  const defProp = Object.defineProperty;
  const ownNames = Object.getOwnPropertyNames;
  const qsa = Document.prototype.querySelectorAll;
  const byTag = Document.prototype.getElementsByTagName;
  const getAttr = Element.prototype.getAttribute;
  const micro = queueMicrotask;
  const sTimeout = setTimeout, cTimeout = clearTimeout;
  const MO = typeof MutationObserver === 'function' ? MutationObserver : null;
  const perfNow = performance.now.bind(performance);
  const hasOwn = Object.prototype.hasOwnProperty;
  const Err = Error;
  const info = (...a) => console.info(TAG, ...a);

  // ------------------------------------------------------------ intrinsics (R4)
  const gopd = (o, k) => { const d = Object.getOwnPropertyDescriptor(o, k); return d ? Object.freeze(d) : null; };
  const intrinsics = Object.freeze({
    attachShadow: Element.prototype.attachShadow,
    showPopover: HTMLElement.prototype.showPopover || null,
    elementsFromPoint: Document.prototype.elementsFromPoint,
    canvasWidth: gopd(HTMLCanvasElement.prototype, 'width'),
    canvasHeight: gopd(HTMLCanvasElement.prototype, 'height'),
    elementId: gopd(Element.prototype, 'id'),
    // The core's converted-canvas marker (data-dxr-auto3d) and its Convert-to-3D check (core.js).
    attr: Object.freeze({ set: Element.prototype.setAttribute, remove: Element.prototype.removeAttribute, has: Element.prototype.hasAttribute }),
  });

  // ------------------------------------------------------------ navigator.xr: yield to the page (R3)
  // Our own requests go straight to the captured original (S.xrRequest), so the wrapper only ever
  // sees the page's (or the immersive shim's, which reaches the real XRSystem through this object).
  let foreign = null;
  const foreignCbs = [];
  const xrObj = navigator.xr;
  const xrReqOrig = xrObj.requestSession;
  const xrRequest = (mode, init) => apply(xrReqOrig, xrObj, [mode, init]);
  try {
    xrObj.requestSession = function (mode, init) {
      if (mode === 'inline-3d' || mode === 'immersive-vr' || mode === 'immersive-ar') {
        const reason = `the page requested '${mode}'`;
        if (!foreign) { foreign = reason; onForeignEarly(); }
        for (const cb of foreignCbs.slice()) { try { cb(reason); } catch (e) { /* the core logs its own */ } }
      }
      return apply(xrReqOrig, xrObj, [mode, init]);
    };
  } catch (e) { console.warn(TAG, 'could not watch navigator.xr.requestSession — SDK pages may conflict', e); }

  // ------------------------------------------------------------ state
  const en = cfg.engines || {};
  const wantPC = en.playcanvas !== false, wantBJS = en.babylon !== false, wantGlobe = en.globe !== false, wantGL = en.gl !== false;
  let blocked = cfg.decision === 'block' && !cfg.dev; // (the browser's switch on lifts it while no engine was refused: onHost)
  let core = null;     // what dxrCore returned, once loaded
  let engineCore = false; // ... loaded because an ENGINE was found (not by the globe route or the GL-level fallback)
  let done = false;    // detection finished without a core (opted out / blocked and reported / foreign / load failed)

  // ------------------------------------------------------------ the browser's switch, live (v0.9.3)
  // cap.listen(fn), where the browser has it: fn({ enabled }) is the browser's 3D switch for this site (its
  // shortcut, bubble, menu), and its return tells the browser whether this document took it as it stands (true)
  // or needs a reload for it (false). Off is always taken live. On is live once the core is loaded, and "keep
  // looking" before that; a document that was loaded BLOCKED and has REFUSED an engine for it never loaded the
  // core and has stopped looking, so it asks for the reload.
  // ONLY THAT DOCUMENT (v0.9.5, tester 2026-12-02: "turning 3D back on reloads the page" on two sites). The browser
  // asks every frame of the tab and reloads when any one answers false. Until 0.9.4 a document with no core ended
  // its detection on "off" and then answered false to "on": the embedding page of an example in an iframe, an
  // analytics frame, any frame with no 3D in it, and with it the whole tab. Now "off" before a core only notes the
  // choice (detection goes on; a core loaded later is told at once), and "on" is refused only where a reload would
  // change something: an engine was found while blocked (needReload). A document that opted out, owns XR itself,
  // or has no engine has nothing a reload would convert, and answers true.
  let hostSaid = null;    // the browser's last live switch for this document, before a core was there to take it
  let needReload = false; // an engine was found while blocked: only a reload converts this document
  function onHost(m) {
    if (!m || typeof m.enabled !== 'boolean') return false;
    if (core && typeof core.hostEnabled === 'function') { try { return !!core.hostEnabled(m.enabled); } catch (e) { return false; } }
    hostSaid = m.enabled;
    if (!m.enabled) return true;
    if (needReload) return false;
    blocked = false;
    return true;
  }
  if (typeof cap.listen === 'function') { try { cap.listen(onHost); } catch (e) { /* an older browser: its switch reloads */ } }

  // ------------------------------------------------------------ the page's opt-out
  let opted = false;
  function optedOut() {
    if (opted) return true;
    let list = null;
    try { list = apply(qsa, document, ['meta[name="displayxr-auto3d" i]']); } catch (e) { return false; }
    for (let i = 0; i < list.length; i++) {
      const c = apply(getAttr, list[i], ['content']);
      if (typeof c === 'string' && c.trim().toLowerCase() === 'off') {
        opted = true; // sticky for the document
        disarm();
        return true;
      }
    }
    return false;
  }

  // ------------------------------------------------------------ reports the sentinel makes itself
  const reported = new Set();
  const reportOnce = (r) => {
    if (reported.has(r.status)) return;
    reported.add(r.status);
    try { cap.report(r); } catch (e) { /* ignore */ }
  };
  const reportOff = (engine) => reportOnce({ status: 'off', engine });

  // Every detection signal goes through here. engine = null for a bare WebGL context (only the
  // opt-out is checked); a name when an engine is found (the core loads, unless blocked). Returns
  // the core, or null.
  function signal(engine) {
    if (core) { if (engine && engine !== 'WebGL') engineCore = true; return core; }
    if (done) return null;
    if (optedOut()) {
      done = true;
      info('this page opted out (<meta name="displayxr-auto3d" content="off">): staying 2D');
      reportOnce({ status: 'optout' });
      return null;
    }
    if (!engine) return null;
    if (blocked) { done = true; needReload = true; disarm(); reportOff(engine); return null; }
    let make = null;
    try { make = cap.loadCore(); } catch (e) { console.warn(TAG, 'the core could not be loaded', e); }
    if (typeof make !== 'function') { done = true; disarm(); return null; }
    core = make(cfg, cap, S);
    // the browser's switch came before the core (onHost): the core starts from the stored decision it was loaded
    // with (cfg.decision), so it is told the live one
    if (hostSaid !== null && typeof core.hostEnabled === 'function') { try { core.hostEnabled(hostSaid); } catch (e) { /* as loaded */ } }
    engineCore = engine !== 'WebGL'; // 'WebGL' = the bare-context hand-off (globe / GL level), not an engine found
    return core;
  }
  // A page that owns XR before any engine was found: outside dev there is nothing left to detect.
  function onForeignEarly() {
    if (core || done || cfg.dev) return;
    done = true;
    disarm();
  }

  // ------------------------------------------------------------ three.js: __THREE_DEVTOOLS__
  let devtools = null;
  if (en.three !== false) {
    const onObserve = (e) => { const c = signal('three.js'); if (c && c.three) c.three.observe(e); };
    const onRegister = (e) => { const c = signal('three.js'); if (c && c.three) c.three.register(e); };
    const hooked = new WeakSet();
    const attachHook = (t) => {
      if (!t || typeof t.addEventListener !== 'function' || hooked.has(t)) return;
      hooked.add(t);
      t.addEventListener('observe', onObserve);
      t.addEventListener('register', onRegister);
    };
    devtools = window.__THREE_DEVTOOLS__ || new EventTarget();
    attachHook(devtools);
    try {
      // An accessor, so the real three.js devtools extension can still install its own object and
      // we keep listening on whatever is there.
      defProp(window, '__THREE_DEVTOOLS__', {
        configurable: true, enumerable: false,
        get: () => devtools,
        set: (v) => { devtools = v; attachHook(v); },
      });
    } catch (e) { window.__THREE_DEVTOOLS__ = devtools; }
  }

  // ------------------------------------------------------------ PlayCanvas
  const isApp = (a) =>
    !!a && typeof a === 'object' && typeof a.on === 'function' && typeof a.fire === 'function' && !!a.systems &&
    ((typeof a.tick === 'function' && 'graphicsDevice' in a) ||
      // In the constructor (the canvas-id trap) of an older AppBase (2.17.2) neither exists yet: tick
      // and graphicsDevice are set by init(). Newer engines declare both as class fields.
      (typeof a.init === 'function' && typeof a.start === 'function'));
  const nsOf = (pc) => (pc && typeof pc === 'object' && (pc.AppBase || pc.Application) ? pc : null);
  let pcFound = false;
  let retired = false;  // S.disarm(): nothing is armed again in this document
  function foundPC(app, how, ns) {
    if (pcFound || retired) return; // after S.disarm() nothing is found (a late 'load' look, a trap mid-flight)
    pcFound = true;
    disarmCanvases(); // the id traps have done their job
    stopPoll();
    unobserve();
    let g = null;
    try { g = window.pc; } catch (e) { /* ignore */ }
    const c = signal('PlayCanvas');
    if (c && c.playcanvas) c.playcanvas.consider(app, how, ns || nsOf(g));
  }

  // The per-instance canvas id traps (R1, R2).
  const ID = intrinsics.elementId;
  const armed = new Map(); // canvas -> the time its trap expires (Infinity until the page's load)
  let loaded = document.readyState === 'complete';
  let sweepT = 0;
  const keyTraps = new Set();
  function removeKeyTrap(key) {
    if (!keyTraps.has(key)) return;
    keyTraps.delete(key);
    try { delete Object.prototype[key]; } catch (e) { /* ignore */ }
  }
  function trapKey(key) {
    if (typeof key !== 'string' || keyTraps.has(key) || key === '__proto__' || key in Object.prototype) return;
    keyTraps.add(key);
    try {
      defProp(Object.prototype, key, {
        configurable: true, enumerable: false,
        get() { return undefined; },
        set(v) {
          removeKeyTrap(key);
          defProp(this, key, { value: v, writable: true, enumerable: true, configurable: true });
          if (isApp(v)) foundPC(v, 'AppBase constructor (canvas-id trap)');
        },
      });
    } catch (e) { keyTraps.delete(key); return; }
    micro(() => removeKeyTrap(key));
  }
  function arm(c) {
    if (done || pcFound || retired || armed.has(c) || !ID || !ID.get || !ID.set) return;
    try {
      defProp(c, 'id', {
        configurable: true, enumerable: false,
        get() {
          const v = apply(ID.get, this, []);
          if (!done && !pcFound) { if (expired(this)) unarm(this); else trapKey(v); }
          return v;
        },
        set(v) { apply(ID.set, this, [v]); },
      });
    } catch (e) { return; }
    armed.set(c, loaded ? perfNow() + 10000 : Infinity);
    scheduleSweep();
  }
  function unarm(c) {
    if (!armed.delete(c)) return;
    try { delete c.id; } catch (e) { /* ignore */ }
  }
  // Past its deadline a trap is taken off lazily (its own id read, the next mutation, the next
  // getContext) unless the page has a WebGL context: only then may the sweep own a timer. A page
  // that adds a plain canvas after load (google.com) and never asks for WebGL gets no timer (§3.3).
  function expired(c) { const t = armed.get(c); return t !== undefined && t <= perfNow(); }
  function sweepLazy() { if (!armed.size) return; const n = perfNow(); for (const [c, t] of [...armed]) if (t <= n) unarm(c); }
  function disarmCanvases() {
    for (const c of [...armed.keys()]) unarm(c);
    if (sweepT) { cTimeout(sweepT); sweepT = 0; }
  }
  function scheduleSweep() {
    if (sweepT || !loaded || !armed.size || !glCanvas) return; // no WebGL yet: lazy expiry only (above)
    let t = Infinity;
    for (const v of armed.values()) t = Math.min(t, v);
    sweepT = sTimeout(sweep, Math.max(0, t - perfNow()));
  }
  function sweep() {
    sweepT = 0;
    const n = perfNow();
    for (const [c, t] of [...armed]) if (t <= n) unarm(c);
    scheduleSweep();
  }

  // The globals search, started by the first WebGL context (once per document). A WebGPU context
  // starts only its timer-free looks (timed = false: the microtask, DOMContentLoaded, load).
  let polling = false, looking = false, polls = 0, pollT = 0, glCanvas = null;
  function lookGlobals() {
    if (done || retired) return;
    if (wantBJS) lookBabylon();
    if (pcFound || !wantPC) return;
    let pc = null;
    try { pc = window.pc; } catch (e) { /* ignore */ }
    if (pc && typeof pc === 'object') {
      const ns = nsOf(pc);
      try { if (isApp(pc.app)) { foundPC(pc.app, 'window.pc.app', ns); return; } } catch (e) { /* ignore */ }
      try { const a = pc.AppBase && pc.AppBase.getApplication && pc.AppBase.getApplication(); if (isApp(a)) { foundPC(a, 'pc.AppBase.getApplication()', ns); return; } } catch (e) { /* ignore */ }
    }
    try { if (isApp(window.app)) foundPC(window.app, 'window.app', nsOf(pc)); } catch (e) { /* ignore */ }
  }
  function startPoll(timed) {
    if (polling || retired) return;
    if (!looking) {
      looking = true;
      micro(lookGlobals);
      document.addEventListener('DOMContentLoaded', lookGlobals, { once: true });
      window.addEventListener('load', lookGlobals, { once: true });
    }
    if (timed === false) return;
    polling = true; polls = 0;
    pollT = sTimeout(poll, 500);
  }
  function poll() {
    pollT = 0;
    if (done || pcFound || bjsFound || retired) return;
    lookGlobals();
    if (done || pcFound || bjsFound) return;
    if (++polls < 40) { pollT = sTimeout(poll, 500); return; }
    if (core && engineCore) return; // three.js (or another engine) loaded the core: this canvas is accounted for (the globe route's load is not)
    // Nothing found, and nothing left that could find it: say why, once.
    let tag = null;
    try { tag = glCanvas ? apply(getAttr, glCanvas, ['data-engine']) : null; } catch (e) { tag = null; }
    info(`a WebGL canvas (${descCanvas(glCanvas)}${tag ? `, data-engine="${tag}"` : ''}) but no supported engine found — left 2D.`,
      'A three.js page announces itself (r105+); a PlayCanvas app is found through window.pc / window.app, or through its',
      'canvas id when the <canvas> is in the HTML before deferred / module scripts run; a Babylon.js engine through its',
      'constructor (in the task that created its context) or BABYLON.EngineStore. A canvas created by script with no',
      'global is not visible (an engine-side announce hook would fix it).');
  }
  function stopPoll() { if (pollT) { cTimeout(pollT); pollT = 0; } }

  // The parse-time observer (R1 (b) above). Cheap on purpose: the callback never walks the mutation
  // records (2,000 parser-inserted nodes cost ~0.5 ms to visit from JS); it reads ONE live
  // `document.getElementsByTagName('canvas')` collection, which the engine keeps cached, and arms any
  // canvas it has not seen yet. No timer: past its deadline (load + 10 s) the next mutation
  // disconnects it.
  let mo = null, canvasList = null;
  const moSeen = new WeakSet(); // arm each canvas at most once from here (a '2d' canvas stays unarmed)
  function onMutations() {
    if (done || pcFound || retired || (loaded && perfNow() > moDeadline)) { unobserve(); sweepLazy(); return; }
    sweepLazy();
    const l = canvasList;
    for (let i = 0; i < l.length; i++) { const c = l[i]; if (!moSeen.has(c)) { moSeen.add(c); arm(c); } }
  }
  let moDeadline = Infinity;
  function observe() {
    if (mo || !MO || done || pcFound || retired) return;
    try { canvasList = apply(byTag, document, ['canvas']); mo = new MO(onMutations); mo.observe(document, { childList: true, subtree: true }); } catch (e) { mo = null; }
  }
  function unobserve() { if (mo) { try { mo.disconnect(); } catch (e) { /* ignore */ } mo = null; canvasList = null; } }

  // A canvas went live (S.settle): the PlayCanvas search has found what this document converts,
  // unless another canvas has a WebGL context (an app we have not found may still be there).
  let settledOn = null;
  function settle(canvas) {
    settledOn = canvas;
    for (const c of glCanvases) if (c !== canvas) return;
    disarmCanvases(); stopPoll(); unobserve();
    polling = false; looking = false; // a WebGL context on another canvas later starts the search again
  }
  const glCanvases = [];
  const descCanvas = (c) => {
    if (!c) return 'canvas';
    let id = '';
    try { id = ID && ID.get ? apply(ID.get, c, []) : ''; } catch (e) { /* ignore */ }
    return 'canvas' + (id ? '#' + id : '');
  };

  const disarm = () => {
    retired = true; disarmCanvases(); stopPoll(); unobserve(); glDropAll(); for (const k of [...keyTraps]) removeKeyTrap(k); for (const k of [...bjsKeys]) removeBjsKey(k);
    document.removeEventListener('DOMContentLoaded', lookGlobals);
    window.removeEventListener('load', lookGlobals);
  };

  // ------------------------------------------------------------ Babylon.js
  const isBjsEngine = (e) =>
    !!e && typeof e === 'object' && typeof e.runRenderLoop === 'function' && Array.isArray(e.scenes) &&
    typeof e.getRenderWidth === 'function' && !!e.onNewSceneAddedObservable;
  const bjsSeen = new WeakSet();
  let bjsFound = false;
  function foundBabylon(engine, how, ns, canvas) {
    if (retired || bjsSeen.has(engine)) return;
    bjsSeen.add(engine);
    bjsFound = true;
    if (canvas) settle(canvas); // this canvas is accounted for: the PlayCanvas search stops unless another has a context
    else stopPoll();
    let B = ns;
    if (!B) { try { B = window.BABYLON; } catch (e) { B = null; } }
    const c = signal('Babylon.js');
    if (c && c.babylon) c.babylon.consider(engine, how, B && typeof B === 'object' && B.Engine ? B : null);
  }
  // The constructor trap: a one-shot `_gl` (WebGL) / `_context` (WebGPU) setter on Object.prototype for
  // the rest of the task that created the context. Any other object assigning that key meanwhile gets
  // an ordinary own property, as it would have without us.
  // Is this getContext Babylon's? WebGL: the attributes are the engine's own options object (AbstractEngine
  // has added lockstepMaxSteps and timeStep to it before ThinEngine asks for the context). WebGPU: called
  // from WebGPUEngine._initializeContextAndSwapChain (the only signal before it assigns _context). A stack
  // is taken only on a webgpu getContext, which Babylon makes once per engine and most pages once per
  // canvas. It is not cached per canvas, since a page may make a new engine on the same canvas.
  // A page's small Error.stackTraceLimit (0 turns stacks off) would hide that frame and leave the page 2D:
  // the limit is raised for this one Error (the call sits 4 frames down) and put back as the page had it
  // (v0.7.2). A limit the page made read-only is left alone.
  const STACK_FRAMES = 16;
  function bjsLikely(kind, attrs) {
    if (kind === 1) {
      try { return !!attrs && typeof attrs === 'object' && apply(hasOwn, attrs, ['lockstepMaxSteps']) && apply(hasOwn, attrs, ['timeStep']); } catch (e) { return false; }
    }
    let s = '', had = false, lim, raised = false;
    try {
      had = apply(hasOwn, Err, ['stackTraceLimit']); lim = Err.stackTraceLimit;
      if (!(lim >= STACK_FRAMES)) { Err.stackTraceLimit = STACK_FRAMES; raised = Err.stackTraceLimit === STACK_FRAMES; }
    } catch (e) { /* read-only: the page's limit */ }
    try { s = String(new Err().stack || ''); } catch (e) { s = ''; }
    if (raised) { try { if (had) Err.stackTraceLimit = lim; else delete Err.stackTraceLimit; } catch (e) { /* ignore */ } }
    return s.indexOf('_initializeContextAndSwapChain') >= 0;
  }
  const bjsKeys = new Set();
  function removeBjsKey(key) {
    if (!bjsKeys.delete(key)) return;
    try { delete Object.prototype[key]; } catch (e) { /* ignore */ }
  }
  function trapBjs(kind, canvas) {
    const key = kind === 2 ? '_context' : '_gl';
    if (bjsKeys.has(key) || key in Object.prototype) return;
    bjsKeys.add(key);
    try {
      defProp(Object.prototype, key, {
        configurable: true, enumerable: false,
        get() { return undefined; },
        set(v) {
          try { defProp(this, key, { value: v, writable: true, enumerable: true, configurable: true }); } catch (e) { return; }
          if (!isBjsEngine(this)) return;
          try { foundBabylon(this, kind === 2 ? 'WebGPUEngine (_context trap)' : 'Engine constructor (_gl trap)', null, canvas); } catch (e) { /* never break the page's engine */ }
        },
      });
    } catch (e) { bjsKeys.delete(key); return; }
    micro(() => removeBjsKey(key));
  }
  // UMD pages (the CDN build): every engine the page has made, from the globals search.
  function lookBabylon() {
    let B = null;
    try { B = window.BABYLON; } catch (e) { return; }
    if (!B || typeof B !== 'object') return;
    let list = null;
    try { list = (B.EngineStore && B.EngineStore.Instances) || (B.Engine && B.Engine.Instances) || null; } catch (e) { list = null; }
    if (!list || typeof list.length !== 'number') return;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!isBjsEngine(e) || bjsSeen.has(e)) continue;
      let cv = null;
      try { cv = typeof e.getRenderingCanvas === 'function' ? e.getRenderingCanvas() : null; } catch (x) { cv = null; }
      foundBabylon(e, 'BABYLON.EngineStore.Instances', B, cv);
    }
  }

  // ------------------------------------------------------------ bare WebGL contexts (v0.8.4 globe, v0.9.0 GL level)
  // ONE hand-off for both routes (see the header): a context no engine adapter has claimed goes to the core's
  // bare-WebGL arbiter (core.webgl.consider) GL_WAIT_MS after it was created, once its canvas is in the document
  // and bigger than the default 300 x 150 (re-checked every GL_WAIT_MS, GL_TRIES times). Decided by behaviour:
  // the globe part watches the draws first and keeps a tiled world; what draws with one camera for every draw
  // (an engine's layout) it gives to the GL-level adapter, which converts only a canvas drawn with a perspective
  // camera. The core is loaded for it (signal('WebGL')): on a page with WebGL and no engine adapter, it is parsed.
  // THE WRAPPERS (WebGL2): from the context's creation, own-property wrappers on THAT context (never a prototype)
  // for every state-setting call, so that an engine that caches method references still goes through them.
  // Until a route attaches (rec.slot[name], rec.tap) they forward, and record what cannot be read back later:
  // texImage2D / texStorage2D (a render target's size and format, to twin it), getUniformLocation (a uniform's
  // name, to tell the vertex shader's matrices) and bufferData (a buffer's size). Cost on a WebGL2 page with no
  // engine adapter: one extra JS call per wrapped GL call (and ~300 own properties defined per context). They come
  // off (unwrap) when an engine adapter claims the canvas or the check gives up (a reference the page cached keeps
  // forwarding). A WebGL1 context gets no wrappers (only the globe part reads WebGL1, and wraps it itself).
  const GL_WAIT_MS = 2000, GL_TRIES = 30, GL_MAX = 8;
  const glLive = new Set(); // the contexts whose check is pending
  let glHanded = 0;
  // WebGL2RenderingContext is read only once a WebGL2 context exists: touching the interface object at document
  // start makes the engine build it (and its ~400 methods) on every page (s-cost: 0.2 -> 2 ms).
  let GL2P = null, getParam = null;
  const glSeenCtx = new WeakSet();
  const CW = intrinsics.canvasWidth, CH = intrinsics.canvasHeight;
  // The calls the GL-level adapter hooks while it converts. They are wrapped HERE, at the context's
  // creation, because engines cache method references when they build their programs and uniforms (a
  // wrapper installed later never sees those calls). Until the core attaches a handler (rec.slot[name])
  // each wrapper only forwards (and records, for the three below).
  const GL_HOOKS = ['useProgram', 'bindFramebuffer', 'viewport', 'scissor', 'enable', 'disable', 'activeTexture', 'bindTexture',
    'uniformMatrix4fv', 'uniform1i', 'uniform1iv', 'drawBuffers', 'framebufferTexture2D', 'framebufferRenderbuffer', 'texImage2D', 'texStorage2D',
    'getUniformLocation', 'generateMipmap', 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer',
    'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
  // v0.9.2, the REPLAY: every other call that changes what a draw does (uniforms, buffers, vertex arrays, blend /
  // depth / stencil state, samplers, ...) is wrapped the same way, at creation, because engines cache those too
  // (Sketchfab: every uniform*() setter but uniformMatrix4fv went past an own property installed 8 s after load).
  // Those wrappers only forward, and hand the call to rec.tap when the adapter has set it (the adapter records
  // the page's last frame there, to replay it with new eyes on a page that has stopped drawing). Queries,
  // object creation / deletion, shader compilation and pixel uploads are not wrapped (GL_NO_REC).
  const GL_NO_REC = /^(get|is[A-Z]|check|readPixels|create|delete|finish|flush|compile|link|attach|detach|shaderSource|bindAttribLocation|transformFeedbackVaryings|validate|fenceSync|clientWaitSync|waitSync|beginQuery|endQuery|makeXRCompatible|getExtension|tex(Image|SubImage|Storage)|compressedTex|copyTex|pixelStorei|renderbufferStorage|drawingBufferStorage|constructor$)/;
  let GL_ALL = null; // [name, records?] for every wrapped method (GL_HOOKS first)
  // buffer target -> its binding's getParameter name (client-side state: no round trip)
  const BUF_BINDING = { 0x8892: 0x8894, 0x8893: 0x8895, 0x8F36: 0x8F36, 0x8F37: 0x8F37, 0x88EB: 0x88ED, 0x88EC: 0x88EF, 0x8C8E: 0x8C8F, 0x8A11: 0x8A28 };
  function glRecord(canvas, ctx) {
    if (!ctx || glSeenCtx.has(ctx) || glHanded >= GL_MAX) return;
    glSeenCtx.add(ctx); glHanded++;
    if (typeof WebGL2RenderingContext === 'function' && ctx instanceof WebGL2RenderingContext) { if (!GL2P) { GL2P = WebGL2RenderingContext.prototype; getParam = GL2P.getParameter; } }
    else { glWatch(canvas, ctx, null); return; } // WebGL1: the hand-off only (no wrappers)
    if (!GL_ALL) {
      const seen = new Set(GL_HOOKS);
      GL_ALL = GL_HOOKS.map((n) => [n, !GL_NO_REC.test(n)]);
      for (const n of ownNames(GL2P)) {
        if (seen.has(n) || GL_NO_REC.test(n)) continue;
        const d = gopd(GL2P, n);
        if (d && typeof d.value === 'function') GL_ALL.push([n, true]);
      }
    }
    const tex = new WeakMap(), loc = new WeakMap(), bufs = new WeakMap(), own = [], slot = Object.create(null), base = Object.create(null);
    const R = { tex, loc, bufs, slot, base, tap: null, unwrap() { R.tap = null; for (const n in slot) delete slot[n]; for (const n of own) { try { delete ctx[n]; } catch (e) { /* ignore */ } } own.length = 0; } };
    const post = {
      texImage2D(gl, a) {
        if (a[0] !== 0x0DE1 || a.length < 8 || typeof a[3] !== 'number' || typeof a[4] !== 'number') return; // TEXTURE_2D, the sized form
        const t = apply(getParam, gl, [0x8069]); // TEXTURE_BINDING_2D (client-side state)
        if (!t) return;
        let sp = tex.get(t);
        if (!sp || sp.k !== 'img') tex.set(t, (sp = { k: 'img', l: {} }));
        sp.l[a[1]] = [a[2], a[3], a[4], a[6], a[7]];
      },
      texStorage2D(gl, a) {
        if (a[0] !== 0x0DE1) return;
        const t = apply(getParam, gl, [0x8069]);
        if (t) tex.set(t, { k: 'sto', levels: a[1], ifmt: a[2], w: a[3], h: a[4] });
      },
      getUniformLocation(gl, a, r) { if (r) loc.set(r, String(a[1])); },
      // a buffer's size in bytes (v0.9.2: the surface read's vertex range, with no getBufferParameter round trip)
      bufferData(gl, a) {
        const bind = BUF_BINDING[a[0]];
        if (!bind) return;
        const b = apply(getParam, gl, [bind]);
        if (!b) return;
        const d = a[1];
        let n = 0;
        if (typeof d === 'number') n = d;
        else if (d && typeof d.byteLength === 'number') n = typeof d.BYTES_PER_ELEMENT === 'number' ? ((a[4] | 0) > 0 ? a[4] : d.length - (a[3] | 0)) * d.BYTES_PER_ELEMENT : d.byteLength;
        bufs.set(b, n);
      },
    };
    for (const [name, records] of GL_ALL) {
      const orig = GL2P[name];
      if (typeof orig !== 'function') continue;
      const p = post[name];
      // base: the page's call as it would run without the core (the original, plus the record)
      const b = p ? function () { const r = apply(orig, this, arguments); try { p(this, arguments, r); } catch (e) { /* never break the page's call */ } return r; } : orig;
      base[name] = b;
      try {
        defProp(ctx, name, { configurable: true, writable: true, enumerable: false, value: records ? function () {
          const t = R.tap;
          if (t !== null) t(this, name, arguments);
          const h = slot[name];
          return h ? h(this, arguments) : apply(b, this, arguments);
        } : function () {
          const h = slot[name];
          return h ? h(this, arguments) : apply(b, this, arguments);
        } });
        own.push(name);
      } catch (e) { /* a frozen context: nothing recorded */ }
    }
    glWatch(canvas, ctx, R);
  }
  function glWatch(canvas, ctx, rec) {
    const r = { canvas, ctx, tries: 0, t: 0, dead: false, rec };
    glLive.add(r);
    r.t = sTimeout(() => glCheck(r), GL_WAIT_MS);
  }
  function glDrop(r) { r.dead = true; glLive.delete(r); if (r.t) { cTimeout(r.t); r.t = 0; } try { if (r.rec) r.rec.unwrap(); } catch (e) { /* ignore */ } }
  function glDropAll() { for (const r of [...glLive]) glDrop(r); }
  function glCheck(r) {
    r.t = 0;
    if (r.dead) return;
    if (done || retired) { glDrop(r); return; }
    const c = r.canvas;
    let claimed = false;
    try { claimed = !!(core && core.claims && core.claims(c)); } catch (e) { claimed = false; }
    if (claimed) { glDrop(r); return; }
    let w = 0, h = 0;
    try { w = apply(CW.get, c, []); h = apply(CH.get, c, []); } catch (e) { /* ignore */ }
    if (c.isConnected && w * h > 300 * 150) {
      // Under a user block nothing is reported for a bare context: it is not known to be 3D (the core would
      // have to load to tell), and 'off' would offer a re-enable on every WebGL page.
      if (blocked && !core) { glDrop(r); return; }
      const k = signal('WebGL');
      if (k && k.webgl) { r.dead = true; glLive.delete(r); try { k.webgl.consider(c, r.ctx, r.rec); } catch (e) { console.warn(TAG, 'could not watch a WebGL context', e); } }
      else glDrop(r);
      return;
    }
    if (++r.tries < GL_TRIES) r.t = sTimeout(() => glCheck(r), GL_WAIT_MS);
    else glDrop(r);
  }

  if (wantPC || wantBJS || wantGlobe || wantGL) {
    const GC = HTMLCanvasElement.prototype.getContext;
    const WEBGL = { webgl: 1, webgl2: 1, 'experimental-webgl': 1, webgpu: 2 };
    const seenGL = new WeakSet();
    const onContext = (c, type, attrs, ctx) => {
      if (done) return;
      const kind = WEBGL[type];
      if (kind && wantBJS && !retired && bjsLikely(kind, attrs)) trapBjs(kind, c); // first: a Babylon engine assigns the context right after this call
      if (pcFound) return;
      sweepLazy();
      if (type === '2d') { unarm(c); return; }
      if (!kind || seenGL.has(c)) return;
      seenGL.add(c);
      if (kind === 1 && !glCanvas) glCanvas = c;
      if (c !== settledOn) glCanvases.push(c);
      signal(null); // the first engine / graphics-context signal: the page's opt-out
      if (done) return;
      if (wantPC) arm(c);
      if (kind === 2) { startPoll(false); return; } // WebGPU: the traps find the app / engine; no timer (above)
      scheduleSweep(); // the first WebGL context: traps armed before it (no timer until now) expire on time
      startPoll();
    };
    try {
      HTMLCanvasElement.prototype.getContext = function getContext(type) {
        const ctx = apply(GC, this, arguments);
        try { onContext(this, type, arguments[1], ctx); } catch (e) { /* never break the page's getContext */ }
        try { if ((wantGL || wantGlobe) && !done && !retired && WEBGL[type] === 1) glRecord(this, ctx); } catch (e) { /* never break the page's getContext */ }
        return ctx;
      };
    } catch (e) { console.warn(TAG, 'could not watch getContext — PlayCanvas apps / Babylon.js engines may not be found', e); }
  }

  if (wantPC) {
    // Every <canvas> already in the DOM, before deferred / module scripts run (R1).
    const armDom = () => {
      if (done || pcFound) return;
      if (optedOut()) return; // the report comes with the first WebGL / engine signal
      const list = apply(byTag, document, ['canvas']);
      for (let i = 0; i < list.length; i++) arm(list[i]);
    };
    const onReady = () => {
      const s = document.readyState;
      if (s === 'loading') return;
      if (!loaded && s === 'complete') {
        loaded = true;
        const t = perfNow() + 10000;
        moDeadline = t;
        for (const c of armed.keys()) armed.set(c, t);
        scheduleSweep();
      }
      if (!armedDom) { armedDom = true; armDom(); }
      if (loaded) document.removeEventListener('readystatechange', onReady);
    };
    let armedDom = false;
    if (loaded) moDeadline = perfNow() + 10000; // injected into an already-loaded document
    observe();
    if (document.readyState === 'loading') document.addEventListener('readystatechange', onReady);
    else onReady();
  }

  const S = Object.freeze({
    get devtools() { return devtools; }, // the __THREE_DEVTOOLS__ EventTarget the sentinel listens on
    intrinsics,
    xrRequest,
    foreign: () => foreign,       // why the page owns XR in this document, or null
    onForeign(cb) { foreignCbs.push(cb); },
    optedOut,                     // <meta name="displayxr-auto3d" content="off"> (sticky once seen)
    disarm,                       // take every trap off, for good (the core: standing down for this document)
    settle,                       // a canvas went live: stop the PlayCanvas search unless another canvas has WebGL
  });
}
