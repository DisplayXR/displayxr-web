// DisplayXR auto-3D 0.9.10 — built by tools/auto3d-shim/build.mjs from displayxr-web. Do not edit: fix the source, rebuild, re-vendor.
(function (cfg, cap) {
'use strict';
function dxrSentinel(cfg, cap) {
  const TAG = '[dxr-auto3d]';
  const MARK = Symbol.for('dxr.auto3d');
  if (window[MARK]) return; // another injector armed this document first
  if (typeof window.XRDisplayLayer !== 'function' || !navigator.xr) return; // not the DisplayXR Browser: inert
  try { Object.defineProperty(window, MARK, { value: true }); } catch (e) { return; }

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

  const gopd = (o, k) => { const d = Object.getOwnPropertyDescriptor(o, k); return d ? Object.freeze(d) : null; };
  const intrinsics = Object.freeze({
    attachShadow: Element.prototype.attachShadow,
    showPopover: HTMLElement.prototype.showPopover || null,
    elementsFromPoint: Document.prototype.elementsFromPoint,
    canvasWidth: gopd(HTMLCanvasElement.prototype, 'width'),
    canvasHeight: gopd(HTMLCanvasElement.prototype, 'height'),
    elementId: gopd(Element.prototype, 'id'),
    attr: Object.freeze({ set: Element.prototype.setAttribute, remove: Element.prototype.removeAttribute, has: Element.prototype.hasAttribute }),
  });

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

  const en = cfg.engines || {};
  const wantPC = en.playcanvas !== false, wantBJS = en.babylon !== false, wantGlobe = en.globe !== false, wantGL = en.gl !== false;
  let blocked = cfg.decision === 'block' && !cfg.dev; // (the browser's switch on lifts it while no engine was refused: onHost)
  let core = null;     // what dxrCore returned, once loaded
  let engineCore = false; // ... loaded because an ENGINE was found (not by the globe route or the GL-level fallback)
  let done = false;    // detection finished without a core (opted out / blocked and reported / foreign / load failed)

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

  const reported = new Set();
  const reportOnce = (r) => {
    if (reported.has(r.status)) return;
    reported.add(r.status);
    try { cap.report(r); } catch (e) { /* ignore */ }
  };
  const reportOff = (engine) => reportOnce({ status: 'off', engine });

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
    if (hostSaid !== null && typeof core.hostEnabled === 'function') { try { core.hostEnabled(hostSaid); } catch (e) { /* as loaded */ } }
    engineCore = engine !== 'WebGL'; // 'WebGL' = the bare-context hand-off (globe / GL level), not an engine found
    return core;
  }
  function onForeignEarly() {
    if (core || done || cfg.dev) return;
    done = true;
    disarm();
  }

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
      defProp(window, '__THREE_DEVTOOLS__', {
        configurable: true, enumerable: false,
        get: () => devtools,
        set: (v) => { devtools = v; attachHook(v); },
      });
    } catch (e) { window.__THREE_DEVTOOLS__ = devtools; }
  }

  const isApp = (a) =>
    !!a && typeof a === 'object' && typeof a.on === 'function' && typeof a.fire === 'function' && !!a.systems &&
    ((typeof a.tick === 'function' && 'graphicsDevice' in a) ||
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
    let tag = null;
    try { tag = glCanvas ? apply(getAttr, glCanvas, ['data-engine']) : null; } catch (e) { tag = null; }
    info(`a WebGL canvas (${descCanvas(glCanvas)}${tag ? `, data-engine="${tag}"` : ''}) but no supported engine found — left 2D.`,
      'A three.js page announces itself (r105+); a PlayCanvas app is found through window.pc / window.app, or through its',
      'canvas id when the <canvas> is in the HTML before deferred / module scripts run; a Babylon.js engine through its',
      'constructor (in the task that created its context) or BABYLON.EngineStore. A canvas created by script with no',
      'global is not visible (an engine-side announce hook would fix it).');
  }
  function stopPoll() { if (pollT) { cTimeout(pollT); pollT = 0; } }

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

  const GL_WAIT_MS = 2000, GL_TRIES = 30, GL_MAX = 8;
  const glLive = new Set(); // the contexts whose check is pending
  let glHanded = 0;
  let GL2P = null, getParam = null;
  const glSeenCtx = new WeakSet();
  const CW = intrinsics.canvasWidth, CH = intrinsics.canvasHeight;
  const GL_HOOKS = ['useProgram', 'bindFramebuffer', 'viewport', 'scissor', 'enable', 'disable', 'activeTexture', 'bindTexture',
    'uniformMatrix4fv', 'uniform1i', 'uniform1iv', 'drawBuffers', 'framebufferTexture2D', 'framebufferRenderbuffer', 'texImage2D', 'texStorage2D',
    'getUniformLocation', 'generateMipmap', 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer',
    'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
  const GL_NO_REC = /^(get|is[A-Z]|check|readPixels|create|delete|finish|flush|compile|link|attach|detach|shaderSource|bindAttribLocation|transformFeedbackVaryings|validate|fenceSync|clientWaitSync|waitSync|beginQuery|endQuery|makeXRCompatible|getExtension|tex(Image|SubImage|Storage)|compressedTex|copyTex|pixelStorei|renderbufferStorage|drawingBufferStorage|constructor$)/;
  let GL_ALL = null; // [name, records?] for every wrapped method (GL_HOOKS first)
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
return dxrSentinel(cfg, cap);
})
