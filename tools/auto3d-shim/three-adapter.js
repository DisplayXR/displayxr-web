// DisplayXR auto-3D — three.js adapter. PROTOTYPE, not a product.
//
// The three.js half of the original auto-3D prototype (content.js v0.1.0, PR #47), unchanged in
// behaviour; the session / layer / rig / cover machinery lives in core.js. A part of the core bundle
// (build.mjs): `function dxrThree(core)`, called by dxrCore with its internal API. Returns the
// devtools listeners { observe, register }; the sentinel owns the hook and forwards to them.
//
// How it finds three.js on a bundled / minified page: three (r105+) announces every WebGLRenderer
// and Scene it constructs to a global `__THREE_DEVTOOLS__` EventTarget ('observe'), if one exists.
// The sentinel defines it before any page script runs, so every renderer reaches it. render(),
// setSize() & co. are instance properties, so they are wrapped per instance.
//
// What a converted renderer does:
//   - its canvas backing store becomes the side-by-side (SBS) pair the weave expects, while the page
//     keeps seeing its mono size (getSize / getPixelRatio / getViewport / canvas.width … are
//     virtualised, so the common `canvas.width !== clientWidth * dpr` resize check stays quiet);
//   - each render(scene, perspectiveCamera) to the screen becomes one render per eye, into its
//     half, from the eye poses + off-axis projections the session reports (attach pattern:
//     eye world = page camera × view.transform, the rig pose is identity); a camera the page frames
//     with setViewOffset (a lens shift, a crop zoom) keeps that framing in each eye (applyView), and a
//     post chain that flips its picture left-right gets eyes mirrored to match (probeMirror);
//   - anything else aimed at the screen (an ortho HUD pass, a post-processing chain's final quad) is
//     drawn identically into both halves: flat, but never a broken tile;
//   - a frame the page did not draw (render-on-demand pages) is replayed from the page's last
//     screen draws, so the tile is redrawn every frame (woven-canvas rules) and head motion still
//     looks around.
// It stands down when a renderer presents through renderer.xr (and, via the core, for SDK / WebXR
// pages).
//
// Two renderer DRIVERS share all of the above (v0.6.1, P-W1b): WebGLRenderer, and three's common
// `Renderer` behind WebGPURenderer (st.common), on either of its backends — WebGPU, or the WebGL2
// fallback (`forceWebGL`, or no adapter at init). The common renderer differs where it matters, and
// only there does its driver differ (see "WebGPURenderer" below): it is tracked from its constructor
// but converts only once init() has resolved (the backend is final then); its eye cameras carry the
// renderer's coordinateSystem and get the runtime's projection in that system's clip space
// (surface.toClip on WebGPU, reversed-Z when reversedDepthBuffer); its clears ignore the scissor, so
// the eye pair is drawn the way its output path allows (eyeBegin); three's own reads of its size /
// viewport getters see the REAL store (its screen nodes and output pass sample by them); and a
// RenderPipeline / PostProcessing chain has its one quad draw run once per eye, the page camera swapped for
// the eye's in the passes it renders (renderGpuChain, v0.8.2). Revision gate: GPU_MIN / GPU_VERIFIED.
function dxrThree(core) {
  core.registerEngine('three.js');
  const { info, warnOnce, desc, realW, realH } = core;
  // A duck-typed Vector2 for three's getSize(target), which only calls target.set().
  const vec2 = () => ({ x: 0, y: 0, set(x, y) { this.x = x; this.y = y; return this; } });

  const states = new WeakMap(); // renderer -> state
  let revision = null;
  Object.defineProperty(core.meta, 'revision', { enumerable: true, get: () => revision });

  // ------------------------------------------------------------ the three.js devtools listeners
  // The sentinel owns `__THREE_DEVTOOLS__` and forwards every 'observe' / 'register' event here,
  // starting with the one that made it load the core.
  // Both are no-ops once the core has stood down for good (core.retired: the page owns XR, opted
  // out, the guard blocked): nothing new is detected or wrapped in this document.
  const onObserve = (e) => {
    if (core.retired) return;
    const o = e && e.detail;
    if (!o) return;
    if (o.isScene) { hookLookAt(o); return; }
    if (o.isWebGPURenderer) { trackCommon(o); return; }
    if (o.isWebGLRenderer || (o.domElement && typeof o.render === 'function' && typeof o.getContext === 'function')) track(o);
  };
  // WebGPURenderer (three r178+ announces it on __THREE_DEVTOOLS__ from its constructor; earlier
  // revisions never do, so they are never seen). Gated on WHAT THE DRIVER USES, not on a revision
  // ceiling (v0.7.3). three ships about monthly and threejs.org's examples move with it, so a ceiling
  // turned every new release into "the WebGPU examples silently went 2D" (r187, 2026-11: the
  // webgpu_loader_gltf example). Instead:
  //   - below GPU_MIN: never announced, nothing to drive;
  //   - every revision: the common Renderer API, plus the two version-dependent hooks the driver reads
  //     (readiness: hasInitialized() r182+ / _initialized r178-r181; the output path:
  //     needsFrameBufferTarget r182+ / _getFrameBufferTarget() r178-r181). One missing = flat, with a
  //     reason naming it;
  //   - above GPU_VERIFIED (the newest revision the harness was run on): converted, with ONE console
  //     note. The headless harness on three@latest is the canary (README 'Keeping up with three.js').
  const GPU_MIN = 178, GPU_VERIFIED = 188;
  const COMMON_API = ['render', 'setSize', 'setPixelRatio', 'getPixelRatio', 'getSize', 'getDrawingBufferSize', 'setViewport', 'setScissor', 'setScissorTest', 'getRenderTarget', 'setRenderTarget', 'getContext'];
  function missingHooks(r) {
    const miss = [];
    if (!r.backend) miss.push('backend');
    if (!('autoClearColor' in r)) miss.push('autoClearColor');
    for (const k of COMMON_API) if (typeof r[k] !== 'function') miss.push(k + '()');
    if (typeof r.hasInitialized !== 'function' && !('_initialized' in r)) miss.push('hasInitialized() / _initialized');
    if (!('needsFrameBufferTarget' in r) && typeof r._getFrameBufferTarget !== 'function') miss.push('needsFrameBufferTarget / _getFrameBufferTarget()');
    return miss;
  }
  const seenCommon = new WeakSet();
  function trackCommon(r) {
    if (seenCommon.has(r)) return;
    seenCommon.add(r);
    if (!(r.domElement instanceof HTMLCanvasElement)) { warnOnce('webgpu', 'WebGPURenderer seen (no canvas element) — not converted, left 2D'); return; }
    // No revision: three's module-level `register` dispatch (the only place REVISION is announced) is
    // a side effect a bundler can drop (tree-shaking with sideEffects:false; seen on lepoly.com, three
    // r187 through Vite/Rolldown, 2026-11). The renderer itself still announced itself from its
    // constructor, which three does from r178 on only, so an unknown revision is >= GPU_MIN: gate on
    // the hooks alone, and say once that the revision is unknown.
    const rev = revision == null ? null : parseInt(revision, 10);
    const tag = rev == null ? 'r? (revision not announced)' : `r${rev}`;
    const miss = missingHooks(r);
    let why = null;
    // Unannounced: converted with T.gpuUnannounced (v0.9.2: on). The one page of this kind seen on a
    // panel draws two full-view clearing screen passes per frame; per eye the second one blanked the
    // left eye (v0.8.3 kept it 2D). The cause: three's ONE shared frame-buffer target, cleared whole by
    // each pass; fixed by a target per eye (eyeFrameBuffer). false = 2D with the reason, as in v0.8.3.
    if (rev == null && core.T.gpuUnannounced !== true) why = 'WebGPURenderer with no revision announced (the build dropped the register event of three)';
    else if (rev != null && !(rev >= GPU_MIN)) why = `WebGPURenderer r${revision} — the driver needs r${GPU_MIN} or later`;
    else if (miss.length) why = `WebGPURenderer ${tag} without what the driver uses: ${miss.join(', ')}`;
    if (why) { core.noteFlat('three.js', r.domElement, why); return; }
    const verified = core.T.gpuVerified || GPU_VERIFIED;
    if (rev == null) warnOnce('webgpu-rev', `WebGPURenderer ${tag}: the page's build dropped three's register event; converting (every hook the driver uses is present)`);
    else if (rev > verified) warnOnce('webgpu-rev', `WebGPURenderer r${rev} is newer than the last verified r${verified}; converting (every hook the driver uses is present)`);
    track(r, true);
  }
  const onRegister = (e) => { if (core.retired) return; if (e && e.detail && e.detail.revision) revision = e.detail.revision; };

  // ------------------------------------------------------------ convergence target: camera.lookAt
  // OrbitControls / MapControls / TrackballControls all end their update() in
  // `this.object.lookAt(this.target)`, and a page that aims its camera once calls lookAt too. The
  // controls' handlers are bound functions, so the controls instance itself is not reachable from
  // the canvas; the lookAt call is. Object3D.prototype.lookAt is wrapped the first time a Scene is
  // announced (a Scene is built before the camera and its controls on every page seen), recording
  // the world point per CAMERA. Nothing else is touched, and the call goes through unchanged. The
  // core only uses the point while the camera still looks at it.
  const lookAts = new WeakMap(); // camera -> { x, y, z } (world), the last lookAt
  const hookedProtos = new WeakSet();
  function hookLookAt(obj) {
    let p = Object.getPrototypeOf(obj);
    while (p && !Object.prototype.hasOwnProperty.call(p, 'lookAt')) p = Object.getPrototypeOf(p);
    if (!p || hookedProtos.has(p) || typeof p.lookAt !== 'function') return;
    hookedProtos.add(p);
    const orig = p.lookAt;
    try {
      p.lookAt = function (x, y, z) {
        if (this && this.isCamera) {
          const v = x && typeof x === 'object' ? x : null;
          const t = v ? { x: v.x, y: v.y, z: v.z } : { x, y, z };
          if (isFinite(t.x) && isFinite(t.y) && isFinite(t.z)) lookAts.set(this, t);
        }
        return orig.apply(this, arguments);
      };
    } catch (e) { warnOnce('lookat', 'could not watch camera.lookAt — convergence falls back to the estimator', e); }
  }
  // Globals some pages keep their controls in. Conservative: only an object whose .object IS the
  // page camera and whose .target is a Vector3.
  const CONTROL_GLOBALS = ['controls', 'orbitControls', 'cameraControls'];
  // First-person / fly controls (the open-scene walk signal, v0.7.12), duck-typed (minified builds
  // lose class names): PointerLockControls (isLocked + lock() + unlock()), FirstPersonControls
  // (movementSpeed + lookSpeed), FlyControls (movementSpeed + rollSpeed). Only from a global whose
  // .object (or .camera) IS the page camera: the instance is not reachable otherwise.
  const WALK_GLOBALS = ['controls', 'fpsControls', 'firstPersonControls', 'flyControls', 'pointerLockControls', 'cameraControls'];
  function walkKind(c) {
    if (!c || typeof c !== 'object') return null;
    if (typeof c.isLocked === 'boolean' && typeof c.lock === 'function' && typeof c.unlock === 'function') return 'PointerLockControls';
    if (typeof c.movementSpeed === 'number' && typeof c.lookSpeed === 'number') return 'FirstPersonControls';
    if (typeof c.movementSpeed === 'number' && typeof c.rollSpeed === 'number') return 'FlyControls';
    return null;
  }

  // ------------------------------------------------------------ the adapter hooks the core calls
  const ad = {
    label: (st) => `three r${revision || '?'}` + (st && st.common ? ` (WebGPURenderer, ${backendOf(st) || 'not initialised'})` : ''),
    unqualified(st) {
      if (st.viewJitter) return st.flatReason;
      if (st.common) {
        if (!ready(st)) return 'WebGPURenderer not initialised yet';
        if (st.gpuPostfx) return st.flatReason;
      }
      const camera = st.qualifyCam;
      if (!camera || !camera.isPerspectiveCamera || camera.isArrayCamera) return 'the screen camera is not a PerspectiveCamera';
      const where = core.canvasPlacement(st.canvas);
      if (where) return where;
      if (!(st.L.w > 0 && st.L.h > 0)) return 'renderer has no size yet';
      return core.cssEffect(st.canvas);
    },
    hasCamera: (st) => !!st.mainCam,
    depthRange: (st) => ({ near: st.mainCam.near, far: st.mainCam.far }),
    rigFov: (st) => { const cam = st.mainCam; return 2 * Math.atan(Math.tan(((cam.fov || 50) * Math.PI) / 360) / (cam.zoom || 1)); },
    sampler(st) {
      const scene = st.lastScene, cam = st.mainCam;
      if (!scene || !cam || !cam.matrixWorldInverse) return null;
      return {
        cameraPose: cam.matrixWorld.elements,
        viewMatrix: cam.matrixWorldInverse.elements,
        tanHalfFov: Math.tan(((cam.fov || 50) * Math.PI) / 360) / (cam.zoom || 1),
        aspect: cam.aspect || 1,
        near: cam.near, far: cam.far,
        forEachBounds: (cb) => forEachBounds(scene, cam, cb),
      };
    },
    coreSet: (st, s, ref) => coreSet(st, s, ref),
    sceneEmpty: (st) => { const C = coreCache.get(st); return !!(C && C.empty); },
    fakeViewParams(st) {
      const cam = st.mainCam;
      return {
        near: cam.near, far: cam.far,
        t: (cam.near * Math.tan(((cam.fov || 50) * Math.PI) / 360)) / (cam.zoom || 1),
        aspect: st.L.w / (st.L.h || 1),
      };
    },
    beforeActive: (st) => core.virtualizeCanvas(st, () => { if (applyRealSize(st)) repaintNow(st); }),
    afterActive(st) {
      applyRealSize(st);
      const camera = st.mainCam;
      if (camera.parent === null) camera.updateMatrixWorld();
    },
    firstDraw(st) {
      if (st.idleOps) {
        // Flipped from idle (flipIdle): repaint the page's whole last frame (HUD passes included),
        // not just the scene, and keep it as the frame the session replays.
        const ops = st.idleOps.map((op) => (op[0] === 'clear' ? op : carryDraw(op, ['render', op[1], op[2], isMainPerspective(st, op[2]), false, st.chainQuads.has(op[1])])));
        st.idleOps = null;
        replay(st, ops);
        st.lastOps = ops;
        return;
      }
      if (st.postfx && st.monoOps && st.monoOps.length) {
        // A post-processing page: its screen draws are the chain's final passes, whose render targets
        // still hold the last composed frame. Repaint those, flat, instead of the bare scene.
        const ops = st.monoOps.map((op) => (op[0] === 'clear' ? op : carryDraw(op, ['render', op[1], op[2], false])));
        replay(st, ops);
        st.lastOps = ops;
        return;
      }
      if (st.gpuChain && st.chainOp) {
        // A WebGPU RenderPipeline page: its last mono frame, the chain's quad drawn per eye.
        const src = st.monoOps && st.monoOps.length ? st.monoOps : [['render', st.chainOp[0], st.chainOp[1]]];
        const ops = src.map((op) => (op[0] === 'clear' ? op : ['render', op[1], op[2], false, false, st.chainQuads.has(op[1])]));
        replay(st, ops);
        st.lastOps = ops;
        return;
      }
      renderFlat(st, st.lastScene, st.mainCam); // repaint NOW: the resize just cleared the store
      st.lastOps = [['render', st.lastScene, st.mainCam, true]];
    },
    redraw(st) {
      // A page that drew nothing since the last session frame gets its last screen draws replayed.
      paintMark();
      if (st.frame.drew) st.lastOps = st.frame.ops.length <= 32 ? st.frame.ops : null;
      else {
        // The page's last PAINT, whole and in its own order (pushOp), in place of "what it drew
        // between two of our callbacks" when the two differ.
        const k = st.tick;
        if (k && k.ops.length && k.ops.length <= 32 && k.stamp !== frameStamp() && core.T.replayByFrame !== false) { st.lastOps = k.ops; st.tick = null; }
        if (st.lastOps) replay(st, st.lastOps);
      }
      st.frame = { drew: false, ops: [] };
    },
    // The out-cover's pixels: the left eye of the pair just drawn, read back from the GL context —
    // drawImage() of the layer-bound canvas is empty. Taken by takeCover() below, not by the core.
    coverAfterDraw: true,
    // WebGLRenderer: its WebGL context (readPixels, the GL limits). WebGPURenderer: chosen from its
    // backend once init() has resolved (null before: the core asks again). WebGPU: the backend's device
    // and the canvas context (read live: r186's canvas targets swap it), no flush (three submits each
    // render pass in finishRender, so a read right after render() sees the frame), and the alphaMode
    // three configured (alpha, default true -> 'premultiplied'). WebGL2 fallback: its context, as above.
    surface(st) {
      const r = st.r;
      if (st.common) {
        if (!ready(st) || !r.backend) return null;
        if (r.backend.isWebGPUBackend) {
          return core.surfaces.gpu({
            get device() { return r.backend.device; }, get context() { return r.getContext(); },
            flush() {},
            get alphaMode() { const a = typeof r.alpha === 'boolean' ? r.alpha : r.backend.parameters && r.backend.parameters.alpha; return a === false ? 'opaque' : 'premultiplied'; },
          });
        }
        const gl = r.backend.gl || r.getContext();
        return gl ? core.surfaces.gl(gl) : null;
      }
      const gl = r && typeof r.getContext === 'function' ? r.getContext() : null;
      return gl ? core.surfaces.gl(gl) : null;
    },
    restore(st, wasLive) {
      const last = st.lastOps;
      st.lastOps = null; st.frame = { drew: false, ops: [] }; st.idleOps = null; st.tick = null;
      disposeChain(st);
      core.unvirtualizeCanvas(st);
      if (wasLive) {
        try {
          st.call('setPixelRatio', st.L.pr);
          st.call('setSize', st.L.w, st.L.h, false);
          st.call('setViewport', ...st.L.vp);
          st.call('setScissor', ...st.L.sc);
          st.call('setScissorTest', st.L.scTest);
          // The resize cleared the store: redraw the page's last frame, mono, in this same task, so
          // the store holds a mono picture before the core releases the layer. It is also the frame
          // a later re-enable replays (wake).
          const mono = last && last.length ? last.map((op) => (op[0] === 'clear' ? op : ['render', op[1], op[2]]))
            : st.lastMono ? [['render', st.lastMono.scene, st.lastMono.camera]] : null;
          if (mono) { monoReplay(st, mono); st.monoOps = mono; }
        } catch (e) { /* the page's next frame repaints */ }
      }
      return true; // drawn now (or cleared by the resize): never the side-by-side pair
    },
    flipIdle(st) {
      if (st.armed && st.lastMono) {
        const { scene, camera } = st.lastMono;
        const ops = st.monoOps && st.monoOps.length ? st.monoOps : [['render', scene, camera]];
        monoReplay(st, ops); // the page's whole last frame: the cover is taken from it
        st.idleOps = ops;
        flip(st, scene, camera);
      }
    },
    // Re-enabled on a page that draws on demand: replay its last mono frame through the wrapped
    // renderer, which is the page's own draw as far as activation is concerned.
    wake(st) {
      const ops = st.monoOps;
      if (!ops || !ops.length || st.active) return;
      // v0.9.10 (swingverse.app on the panel, black in 3 of 14 runs): not where a pass samples a target the page freed
      // since (opsFreed, as in replay): three brought the freed DepthTexture back at its old size, the page's next blit
      // into the resized target failed ("Attachments are not all the same size"), black for seconds.
      if (opsFreed(st, ops)) return;
      const r = st.r;
      const prevRT = st.call('getRenderTarget');
      if (prevRT !== null) st.call('setRenderTarget', null);
      try {
        for (const op of ops) { if (op[0] === 'clear') r.clear(op[1], op[2], op[3]); else r.render(op[1], op[2]); }
      } finally { if (prevRT !== null) st.call('setRenderTarget', prevRT); }
    },
    target(st) {
      const cam = st.mainCam;
      if (!cam) return null;
      for (const k of CONTROL_GLOBALS) {
        try {
          const c = window[k];
          if (c && c.object === cam && c.target && c.target.isVector3) return { x: c.target.x, y: c.target.y, z: c.target.z, via: `window.${k}.target` };
        } catch (e) { /* ignore */ }
      }
      const l = lookAts.get(cam);
      return l ? { x: l.x, y: l.y, z: l.z, via: 'camera.lookAt' } : null;
    },
    // What a camera could follow (core followTick): meshes, never the camera's own children (a weapon, a cockpit),
    // an instanced crowd, or something drawn over everything (a crosshair).
    followItems(st, cb) {
      if (!st.lastScene || !st.mainCam) return;
      st.lastScene.traverseVisible((o) => { if (o.isMesh && !o.isInstancedMesh) { const it = followRead(st, o); if (it) cb(it); } });
    },
    followItem(st, o) {
      for (let p = o; p; p = p.parent) { if (!p.visible) return null; if (p === st.lastScene) return followRead(st, o); }
      return null;
    },
    walkControls(st) {
      const cam = st.mainCam;
      if (!cam) return null;
      for (const k of WALK_GLOBALS) {
        try {
          const c = window[k];
          if (!c || (c.object !== cam && c.camera !== cam)) continue;
          const kind = walkKind(c);
          if (kind) return `${kind} (window.${k})`;
        } catch (e) { /* ignore */ }
      }
      return null;
    },
    describe: (st) => ({
      page: { w: st.L.w, h: st.L.h, pr: st.L.pr, canvasWidthSeenByPage: st.canvas.width },
      extra: st.common ? {
        renderer: 'WebGPURenderer', backend: backendOf(st), surface: st.surf ? st.surf.kind : null, clearPath: st.clearPath || null,
        coordinateSystem: ready(st) ? st.r.coordinateSystem : null, outCoverVia: st.outCoverVia || null,
        eyeProj0: st.eyes ? Array.from(st.eyes[0].projectionMatrix.elements) : null, // what three draws eye 0 with
        eyeCoord0: st.eyes ? st.eyes[0].coordinateSystem : null,
        gpuChain: st.gpuChain, nodeFrame: !!st.nf, ppSubs: st.ppSubs.slice(), ppTarget: st.ppRT || null, gpuUnsplit: st.gpuTemporal, // RenderPipeline split per eye (renderGpuChain)
        topChain: st.postfx, nodeTexHook: st.ntHook === true, twins: st.twins.size, // the page's own top-level chain (v0.9.8: twins + node texture swaps)
      } : st.postfx ? {
        chainMirror: st.mirrorX === undefined ? null : st.mirrorX, mirrorCorr: st.mirrorCorr, // [as drawn, mirrored] (probeMirror)
        mirrorWhy: st.mirrorWhy, mirrorAsks: st.mirrorAsks,
      } : undefined,
    }),
  };

  // ------------------------------------------------------------ per-renderer wrapping
  const ready = (st) => !st.common || (typeof st.r.hasInitialized === 'function' ? st.r.hasInitialized() === true : st.r._initialized === true);
  const backendOf = (st) => { const b = st.common && ready(st) ? st.r.backend : null; return !b ? null : b.isWebGPUBackend ? 'webgpu' : b.isWebGLBackend ? 'webgl2' : 'unknown'; };
  function track(r, common = false) {
    if (states.has(r)) return;
    const canvas = r.domElement;
    if (!(canvas instanceof HTMLCanvasElement)) { warnOnce('offscreen', 'renderer on an OffscreenCanvas — not supported, left 2D'); return; }
    const st = core.newState('three.js', canvas, ad);
    Object.assign(st, {
      r, depth: 0, orig: {}, common,
      // WebGPURenderer: a screen draw with a non-perspective camera whose render (nested) drew a
      // perspective camera into a render target — a PostProcessing chain (pass(scene, camera)).
      nestPersp: null, gpuPostfx: false, clearPath: null,
      // WebGPURenderer + a RenderPipeline / PostProcessing chain, split per eye (renderGpuChain): the
      // chain's full-screen quads (top-level screen draws that nested the page camera), the node frame
      // (hookNodeFrame; undefined until looked up, null when absent), the eye being drawn, whether a
      // node's updateBefore is sizing itself (answered with the EYE), the node in updateBefore, the
      // page-camera substitutions per eye in the last chain frame, a temporal node seen (flat).
      gpuChain: false, chainQuads: new WeakSet(), chainOp: null, nf: undefined, ppEye: null, ppSizing: false, curNode: null,
      ppSubs: [0, 0], ppRT: null, gpuTemporal: null,
      L: { w: 0, h: 0, pr: 1, vp: [0, 0, 0, 0], sc: [0, 0, 0, 0], scTest: false }, // what the PAGE believes
      eyes: null, eyesFor: null, m4: null,
      mainCam: null, lastScene: null, lastMono: null, qualifyCam: null,
      frame: { drew: false, ops: [] }, lastOps: null,
      monoOps: null, monoCur: null, monoOpen: false, idleOps: null, // the page's last MONO frame (draws before / between conversions)
      // Post-processing (see "post-processing chains" below): set once the page is seen drawing its
      // scene into a render target and then a full-screen pass to the screen.
      postfx: false, seedTask: null, lateSeed: null, twins: new Map(), texTwin: new Map(), chainStereo: false,
      // The scene pass's view offset (see "the page camera's view window" below): viewOk once frames end
      // with it still set and viewTrend calls it framing; viewJitter once a frame cleared it, or it
      // dithered from frame to frame (TAA / SSAA).
      viewOk: false, viewJitter: false, seedMiss: null, missLogged: null,
      viewHist: [], viewSteps: 0, viewWait: null, // the view at the end of each frame (viewTrend)
      // Whether the chain flips its picture left-right (probeMirror): undefined until a frame decides.
      mirrorX: undefined, mirrorCorr: null, mirrorNext: 0, mirrorGiveUp: null, mirrorWhy: null, mirrorAsks: 0,
    });
    states.set(r, st);
    wrap(st);
    try {
      const s = st.call('getSize', vec2());
      st.L.w = s.x; st.L.h = s.y;
      st.L.pr = st.call('getPixelRatio');
      st.L.vp = [0, 0, st.L.w, st.L.h];
      st.L.sc = [0, 0, st.L.w, st.L.h];
      st.L.scTest = !!st.call('getScissorTest');
    } catch (e) { /* an old three without these: the page's own setSize fills L in */ }
    info(`three.js r${revision || '?'} ${common ? 'WebGPURenderer' : 'renderer'} found on`, desc(canvas));
  }

  function wrap(st) {
    const r = st.r;
    // Call an original with the depth guard up: three's own nested calls (setPixelRatio -> setSize,
    // setSize -> setViewport, render -> clear / setRenderTarget, a Reflector's onBeforeRender) then
    // pass straight through the wrappers instead of being re-mapped a second time.
    st.call = (name, ...a) => {
      const f = st.orig[name] || r[name];
      st.depth++;
      try { return f.apply(r, a); } finally { st.depth--; }
    };
    const W = (name, impl) => {
      const f = r[name];
      if (typeof f !== 'function') return;
      st.orig[name] = f;
      r[name] = function (...a) { return impl(...a); };
    };
    const top = () => st.depth === 0;
    const v4 = (x, y, w, h) => (x && x.isVector4 ? [x.x, x.y, x.z, x.w] : [x, y, w, h]);

    // Before anything can be built: r188's compileAsync() leaves its render objects to the first render(),
    // which then never asks Nodes.getForRender, so a hook made at that render() misses their textures.
    if (st.common) W('init', (...a) => {
      const p = st.call('init', ...a);
      return p && typeof p.then === 'function' ? p.then((v) => { hookNodeTextures(st); return v; }) : p;
    });
    W('setSize', (w, h, updateStyle = true) => {
      if (!top()) return st.call('setSize', w, h, updateStyle);
      st.L.w = w; st.L.h = h; st.L.vp = [0, 0, w, h]; // three resets the viewport on setSize
      if (!st.active) return st.call('setSize', w, h, updateStyle);
      if (updateStyle !== false) { st.canvas.style.width = w + 'px'; st.canvas.style.height = h + 'px'; }
      if (applyRealSize(st)) repaintNow(st);
    });
    W('setPixelRatio', (v) => {
      if (!top() || v === undefined) return st.call('setPixelRatio', v);
      st.L.pr = v;
      if (!st.active) return st.call('setPixelRatio', v);
      if (applyRealSize(st)) repaintNow(st);
    });
    W('setDrawingBufferSize', (w, h, pr) => {
      if (!top()) return st.call('setDrawingBufferSize', w, h, pr);
      st.L.w = w; st.L.h = h; st.L.pr = pr; st.L.vp = [0, 0, w, h];
      if (!st.active) return st.call('setDrawingBufferSize', w, h, pr);
      if (applyRealSize(st)) repaintNow(st);
    });
    // Getters answer with the PAGE's numbers while converted, even when called from inside a render
    // (an effect sizing itself in onBeforeRender must see the mono canvas it was written for).
    // WebGPURenderer: three ITSELF reads these (screen-space nodes: screenUV / screenSize / viewport, the
    // output pass sampling the frame-buffer target, the backend sizing its colour buffer). Those reads
    // happen inside our own calls (st.depth > 0) and must see the real store; the page's see its own.
    const real = () => st.common && !top();
    W('getSize', (t) => {
      const inner = real();
      const out = st.call('getSize', t);
      if (st.active && out && !inner) { if (typeof out.set === 'function') out.set(st.L.w, st.L.h); else { out.width = st.L.w; out.height = st.L.h; } }
      else if (inner && st.ppSizing && out && typeof out.set === 'function') { const pr = st.call('getPixelRatio') || 1; out.set(st.R.eyeW / pr, st.R.eyeH / pr); }
      return out;
    });
    W('getPixelRatio', () => (st.active && !real() ? st.L.pr : st.call('getPixelRatio')));
    // One exception: Spark's own per-pixel terms (see "Spark's pixel size" below) get the EYE.
    W('getDrawingBufferSize', (t) => {
      const inner = real();
      const out = st.call('getDrawingBufferSize', t);
      if (st.active && out && typeof out.set === 'function' && !inner) {
        if (sparkIn > 0 && st.inEye && st.R) out.set(st.R.eyeW, st.R.eyeH);
        else out.set(Math.floor(st.L.w * st.L.pr), Math.floor(st.L.h * st.L.pr));
      } else if (inner && st.ppSizing && out && typeof out.set === 'function') out.set(st.R.eyeW, st.R.eyeH); // a chain node sizing itself for one eye
      return out;
    });
    W('setViewport', (x, y, w, h) => {
      if (!top()) return st.call('setViewport', x, y, w, h);
      st.L.vp = v4(x, y, w, h);
      if (!st.active) return st.call('setViewport', x, y, w, h);
    });
    W('getViewport', (t) => {
      const inner = real();
      const out = st.call('getViewport', t);
      if (st.active && out && typeof out.set === 'function' && !inner) out.set(...st.L.vp);
      return out;
    });
    W('setScissor', (x, y, w, h) => {
      if (!top()) return st.call('setScissor', x, y, w, h);
      st.L.sc = v4(x, y, w, h);
      if (!st.active) return st.call('setScissor', x, y, w, h);
    });
    W('getScissor', (t) => {
      const inner = real();
      const out = st.call('getScissor', t);
      if (st.active && out && typeof out.set === 'function' && !inner) out.set(...st.L.sc);
      return out;
    });
    W('setScissorTest', (b) => {
      if (!top()) return st.call('setScissorTest', b);
      st.L.scTest = !!b;
      if (!st.active) return st.call('setScissorTest', b);
    });
    W('getScissorTest', () => (st.active && !real() ? st.L.scTest : st.call('getScissorTest')));
    W('clear', (color, depth, stencil) => {
      const rt = st.call('getRenderTarget');
      if (top() && st.active && st.postfx && rt && st.twins.has(rt)) return clearChain(st, rt, color, depth, stencil);
      if (!top() || rt !== null) return st.call('clear', color, depth, stencil);
      if (!st.active) { recordMono(st, ['clear', color, depth, stencil]); return st.call('clear', color, depth, stencil); }
      st.frame.drew = true;
      pushOp(st, ['clear', color, depth, stencil]);
      forEyes(st, () => st.call('clear', color, depth, stencil));
    });
    W('render', (scene, camera) => {
      if (st.common && !top()) return nestedRender(st, scene, camera);
      if (!top() || !scene || !camera) return st.call('render', scene, camera);
      // WebGPURenderer before init(): three forwards to renderAsync (r178-r181) or throws (r182+). Not
      // ours to count: the backend (WebGPU, or the WebGL2 fallback) is not decided yet.
      if (st.common && !ready(st)) return st.call('render', scene, camera);
      if (st.common) { st.nestPersp = null; if (st.nf === undefined) hookNodeFrame(st); hookNodeTextures(st); }
      st.stats.calls++;
      const target = st.call('getRenderTarget');
      const toScreen = target === null;
      const xrLive = !!(r.xr && r.xr.enabled && r.xr.isPresenting);
      if (!st.active) {
        const before = drawnSoFar(st);
        const out = st.call('render', scene, camera);
        if (!toScreen && !xrLive) {
          const why = seedWhy(st, target, camera);
          if (why === null) markSeed(st, scene, camera, target, drawnSince(st, before));
          else if (why) noteSeedMiss(st, why);
        }
        if (toScreen && !xrLive) {
          recordMono(st, snapDraw(st, ['render', scene, camera], scene, camera));
          const persp = camera.isPerspectiveCamera && !camera.isArrayCamera;
          // Of several perspective screen draws in one task, the scene is the one that drew the most
          // (as markSeed picks a chain's main seed); a smaller one is an overlay with a camera of its
          // own (lepoly.com: a gizmo pass after the scene, autoClear off, gizmoCamera). Qualifying /
          // flipping on the last one made the overlay's camera the page camera.
          const overlay = persp && overlayDraw(st, drawnSince(st, before));
          if (overlay) { /* a bigger perspective draw in this task is the scene: keep it */ }
          else if (persp) {
            if (st.seedTask) st.seedTask.direct = true; // the scene also went straight to the screen: not a composer
            st.lastMono = { scene, camera }; st.sawPersp = true;
            hookLookAt(camera); // fallback for a page that built no Scene before its camera (rare)
            // Flip / qualify only on the scene draw itself — never on an ortho background, HUD or
            // post quad drawn in the same frame (the throttle would otherwise keep landing on it).
            if (st.armed) flip(st, scene, camera);
            else { st.qualifyCam = camera; core.considerActivation(st); }
          } else if (st.common && st.nestPersp && (st.gpuChain || !st.sawPersp)) {
            gpuChainFrame(st, scene, camera); // WebGPURenderer + a RenderPipeline / PostProcessing chain
          } else if (st.common && st.seedTask && !st.seedTask.direct && st.ntHook !== true) {
            // The page's own top-level chain on a WebGPURenderer whose node bindings cannot be read
            // (hookNodeTextures did not take: three moved its private API): the screen quad would never
            // be found, every frame drawn flat on a live canvas. Flat with the reason, as through v0.9.7.
            gpuPostfx(st, WHY_GPU_TOPCHAIN);
          } else if (st.seedTask && !st.seedTask.direct) {
            // A post-processing frame: the scene went into a render target earlier in this task, and
            // this full-screen pass put the result on the screen. Qualify / flip on it, with the
            // scene's own camera, after the pass is drawn (the cover is taken from it).
            const sd = st.seedTask, main = sd.main; // the seed that drew the most: the scene (markSeed)
            st.postfx = true; st.sawPersp = true;
            st.lastMono = { scene: main.scene, camera: main.camera };
            hookLookAt(main.camera);
            st.qualifyCam = main.camera;
            // Does the chain flip the picture left-right? Read off this frame (probeMirror); until it
            // knows (a blank frame), the page is not qualified.
            if (st.mirrorX === undefined) probeMirror(st, sd, scene, camera);
            // A scene pass with a view offset qualifies once a frame has ENDED with it still set: TAA /
            // SSAA set it for their draws only and clear it before the task ends (markSeed).
            if (sd.view && !st.viewOk) sd.toScreen = true;
            else if (st.mirrorX === undefined) { /* qualified on a later frame, or by probeMirror's give-up */ }
            else if (st.armed) flip(st, main.scene, main.camera);
            else core.considerActivation(st);
          } else if (!st.sawPersp && (!st.lastWhy || (st.seedMiss && st.seedMiss !== st.missLogged))) {
            st.lastWhy = 'the screen camera is not a PerspectiveCamera';
            st.missLogged = st.seedMiss;
            info('not converting', desc(st.canvas), 'yet:', st.lastWhy, st.seedMiss
              ? `(the scene went into a render target first, but not as a post chain's input: ${st.seedMiss})`
              : '(a post-processing chain, or an ortho-only scene)');
          }
        }
        return out;
      }
      if (xrLive) { core.stand(st, 'the renderer is presenting WebXR'); return st.call('render', scene, camera); }
      if (!toScreen) {
        if (st.postfx) {
          // The scene pass seeds the per-eye chain; any pass writing a chain target or sampling one
          // is part of it. Everything else (picking, PMREM, cube cameras) stays a single mono draw.
          if (isSeed(st, target, camera)) {
            st.mainCam = camera; st.chainStereo = st.haveViews;
            const before = drawnSoFar(st);
            const out = renderIntoChain(st, scene, camera, target, true);
            // A view offset that turns out to be jitter stands down (viewJitter). The estimator and
            // Spark's hook read the frame's main seed, not an overlay seeded after it.
            markSeed(st, scene, camera, target, drawnSince(st, before));
            st.lastScene = st.seedTask.main.scene;
            return out;
          }
          if (st.twins.has(target) || taintedSwaps(st, scene)) return renderIntoChain(st, scene, camera, target, false);
        }
        // Shadow / picking / other targets: untouched, mono. The scene by the page camera is noted, though:
        // it may be the first pass of a chain the page has just switched on (lateChain).
        if (!st.postfx && !(st.common && st.gpuChain) && isSeed(st, target, camera)) {
          const before = drawnSoFar(st);
          const out = st.call('render', scene, camera);
          noteLateSeed(st, scene, camera, target, drawnSince(st, before));
          return out;
        }
        return st.call('render', scene, camera);
      }
      st.frame.drew = true;
      if (st.gpuChain && st.chainQuads.has(scene)) {
        // WebGPURenderer: the chain's full-screen quad, drawn once per eye into its half; the page camera
        // its passes render with is swapped for that eye's camera (nestedRender).
        pushOp(st, ['render', scene, camera, false, false, true]);
        const out = renderGpuChain(st, scene, camera);
        takeCover(st);
        return out;
      }
      if (st.postfx && !isMainPerspective(st, camera) && taintedSwaps(st, scene)) {
        // The chain's final pass to the screen: once per eye, the right eye sampling the twins.
        pushOp(st, snapDraw(st, ['render', scene, camera, false, true], scene, camera));
        const out = renderPostScreen(st, scene, camera);
        takeCover(st);
        return out;
      }
      const stereo = isMainPerspective(st, camera);
      pushOp(st, snapDraw(st, ['render', scene, camera, stereo], scene, camera));
      const out = stereo ? renderStereo(st, scene, camera, st.frame.main || (st.frame.main = { drawn: -1 })) : renderFlat(st, scene, camera);
      if (stereo) takeCover(st); // after the scene draw, never after a background/HUD pass alone
      // WebGPURenderer: a flat screen pass that drew the page camera into a target (a RenderPipeline
      // switched on while converted, or a second one): split from its next frame on, or, when it cannot
      // be split, stand down, flat with the reason.
      if (st.common && !stereo && st.nestPersp && st.nestPersp.camera === st.mainCam) {
        const why = gpuChainWhy(st);
        if (why) { gpuPostfx(st, why); core.stand(st, why); }
        else { st.gpuChain = true; st.chainQuads.add(scene); st.chainOp = [scene, camera]; }
      } else if (!stereo && st.lateSeed && !st.postfx && !st.frame.main) lateChain(st, scene, camera);
      return out;
    });
    // WebGPURenderer: renderAsync() (deprecated in r181, still common on r178-r180 pages) renders through
    // _renderScene, bypassing render(): once initialised, route it through the wrapped render().
    if (st.common) {
      W('renderAsync', (scene, camera) => {
        if (top() && ready(st)) { try { r.render(scene, camera); return Promise.resolve(); } catch (e) { return Promise.reject(e); } }
        return st.call('renderAsync', scene, camera);
      });
    }
    W('dispose', (...a) => {
      if (st.active || st.pending || st.armed) core.stand(st, 'the page disposed the renderer');
      return st.call('dispose', ...a);
    });
  }
  function flip(st, scene, camera) {
    st.mainCam = camera; st.lastScene = scene;
    core.flip(st);
  }
  // ------------------------------------------------------------ WebGPURenderer post-processing
  // three's RenderPipeline (PostProcessing before r183) draws ONE full-screen QuadMesh with an
  // orthographic camera to the screen. Its node graph does the rest from INSIDE that draw: each node's
  // updateBefore runs once per node frame, and a PassNode's renders the scene with the page camera into
  // its own render target (nested), a BloomNode's runs its blur quads, and so on. Nothing of the chain
  // is a top-level call, so the WebGL driver's twins (one draw at a time) do not apply. Instead the
  // whole quad draw runs once per eye (renderGpuChain):
  //   - into the eye's half (its viewport), eye 1 keeping eye 0 on the canvas (eyeBegin 'direct': the
  //     pipeline turns tone mapping off for its quad, so it always draws straight to the canvas);
  //   - a nested render with the page camera into a target is drawn with that eye's camera instead
  //     (nestedRender): the runtime's off-axis projection, in the renderer's clip space;
  //   - eye 1 runs under a node frame id of its own (frameId + 0.5, put back after), so every
  //     once-per-frame node (the passes, the blurs) runs again for it instead of reusing eye 0's;
  //   - a node sizing itself in updateBefore (PassNode: getSize / getDrawingBufferSize; BloomNode,
  //     RTTNode) is answered with the EYE, so the chain's targets are eye-sized, as they are mono-sized
  //     on a mono page (hookNodeFrame + the size getters); the nested renders themselves see the store.
  // What cannot be split stays flat with the reason: a node that carries a history from frame to frame
  // (TRAA, TAAU, after-image, temporal denoise / reprojection: each eye would read the other eye's
  // history) or that already makes its own stereo pair (Stereo / Anaglyph / ParallaxBarrier passes), and
  // a renderer without the node frame. The page's own chain of top-level render() calls into targets
  // takes the WebGL chain path since v0.9.8 (twins, the screen pass per eye, its node textures swapped:
  // hookNodeTextures); WHY_GPU_TOPCHAIN is left for a renderer whose node bindings cannot be read.
  const WHY_GPU_TOPCHAIN = 'WebGPU post chain drawn as top-level render() calls into targets — not split (three.js RenderPipeline / pass() chains are)';
  const WHY_GPU_NOFRAME = 'WebGPU RenderPipeline — the renderer has no node frame to run the chain once per eye; left 2D';
  const GPU_UNSPLIT = new Set(['TRAANode', 'TAAUNode', 'AfterImageNode', 'RecurrentDenoiseNode', 'TemporalReprojectNode',
    'StereoPassNode', 'AnaglyphPassNode', 'ParallaxBarrierPassNode', 'StereoCompositePassNode']);
  const whyUnsplit = (t) => `WebGPU RenderPipeline with a node of type ${t} — not split (${/Stereo|Anaglyph|Parallax/.test(t) ? 'the page already makes its own stereo pair' : 'it carries a history from frame to frame, which each eye would read from the other'})`;
  // The first perspective camera the renderer draws into a target inside a top-level draw: a PassNode's
  // render comes before anything nested in it (a spot light's shadow camera, a reflector's).
  function noteNested(st, scene, camera) {
    if (st.nestPersp || !camera || !camera.isPerspectiveCamera || camera.isArrayCamera) return;
    if (st.call('getRenderTarget') !== null) st.nestPersp = { camera, scene };
  }
  function nestedRender(st, scene, camera) {
    noteNested(st, scene, camera);
    const i = st.ppEye;
    if (i === null) return st.call('render', scene, camera);
    // Inside an eye of renderGpuChain. The render's own internals see the real store (not the eye size
    // a node sizing itself is given), and the page's autoClearColor (eye 1's "keep eye 0" is for the
    // canvas only) unless the node in updateBefore sets the clears itself (r183+'s PassNode does).
    const sz = st.ppSizing, acc = st.r.autoClearColor;
    const n = st.curNode, ownClears = !!(n && 'autoClearColor' in n);
    st.ppSizing = false;
    if (st.acc !== undefined && !ownClears) st.r.autoClearColor = st.acc;
    try {
      const rt = camera === st.mainCam && st.eyes && core.T.gpuChainSwap !== false ? st.call('getRenderTarget') : null; // gpuChainSwap: test only (the control)
      if (!rt) return st.call('render', scene, camera);
      st.ppSubs[i]++; st.ppRT = [rt.width, rt.height]; // diagnostics (state(): ppTarget)
      return st.call('render', scene, aimEye(st, camera, st.eyes, i, false));
    } finally {
      st.ppSizing = sz;
      if (st.acc !== undefined && !ownClears) st.r.autoClearColor = acc;
    }
  }
  // The renderer's node frame (r178+: renderer._nodes.nodeFrame, ONE object whose updateBeforeNode runs
  // every node's updateBefore). Its updateBeforeNode is wrapped on the instance: it notes a node that
  // cannot be split, and during an eye of renderGpuChain marks the node being updated (ppSizing,
  // curNode). Outside an eye it calls straight through.
  function hookNodeFrame(st) {
    if (st.nf !== undefined) return st.nf;
    let nf = null;
    try { const nodes = st.r._nodes; nf = nodes && nodes.nodeFrame; } catch (e) { nf = null; }
    if (!nf || typeof nf.updateBeforeNode !== 'function' || typeof nf.frameId !== 'number') return (st.nf = null);
    const f = nf.updateBeforeNode;
    nf.updateBeforeNode = function (node) {
      let t = null;
      try { t = node && node.constructor && node.constructor.type; } catch (e) { t = null; }
      if (t && !st.gpuTemporal && GPU_UNSPLIT.has(t)) st.gpuTemporal = t;
      if (st.ppEye === null) return f.call(this, node);
      const sz = st.ppSizing, cn = st.curNode;
      st.ppSizing = core.T.gpuChainEyeSize !== false; st.curNode = node;
      try { return f.call(this, node); } finally { st.ppSizing = sz; st.curNode = cn; }
    };
    return (st.nf = nf);
  }
  function gpuChainWhy(st) {
    if (!st.nf) return WHY_GPU_NOFRAME;
    if (st.gpuTemporal) return whyUnsplit(st.gpuTemporal);
    return null;
  }
  // A mono frame whose screen quad drew the page camera into a target: qualify / flip on it, with the
  // scene and camera of that pass (the convergence estimator, the target, the eyes use them).
  function gpuChainFrame(st, quad, ortho) {
    const why = gpuChainWhy(st);
    if (why) { gpuPostfx(st, why); return; }
    const { scene, camera } = st.nestPersp;
    if (!st.gpuChain) info('three.js canvas', desc(st.canvas), 'draws through a WebGPU RenderPipeline: splitting it per eye');
    st.gpuChain = true; st.chainQuads.add(quad); st.chainOp = [quad, ortho];
    st.sawPersp = true;
    st.lastMono = { scene, camera };
    hookLookAt(camera);
    st.qualifyCam = camera;
    if (st.armed) flip(st, scene, camera);
    else core.considerActivation(st);
  }
  function gpuPostfx(st, why) {
    if (st.gpuPostfx) return;
    st.gpuPostfx = true; st.flatReason = why;
    info('three.js canvas', desc(st.canvas), 'stays 2D:', why);
    if (st.pending || st.armed) core.stand(st, why);
    core.notify();
  }
  // The chain's quad, once per eye (above). No eyes yet, or no page camera: flat into both halves.
  function renderGpuChain(st, quad, ortho) {
    const camera = st.mainCam;
    if (!st.haveViews || !camera || !st.nf) {
      if (st.haveViews && st.stats.twoView > 0) st.stats.flatAfterEyes++;
      return renderFlat(st, quad, ortho);
    }
    if (typeof camera.updateWorldMatrix === 'function') camera.updateWorldMatrix(true, false);
    else if (camera.parent === null) camera.updateMatrixWorld();
    eyeCameras(st, camera);
    const nf = st.nf, f0 = nf.frameId;
    st.ppSubs = [0, 0];
    st.inEye = true;
    try {
      for (let i = 0; i < 2; i++) {
        setEyeViewport(st, i);
        eyeBegin(st, i, 'direct');
        // No scissor for either eye (the quad fills its viewport, and eye 1 clears no colour): with the
        // renderer's scissor test on, the chain's nested renders into its targets set a scissor that the
        // WebGL2 backend does not put back for the outer draw (it restores the viewport only), which
        // clipped eye 1's quad away entirely.
        if (!st.L.scTest) st.call('setScissorTest', false);
        if (i === 1) nf.frameId = f0 + 0.5; // never reached by three's own ++: every frame node runs again
        st.ppEye = i;
        try { st.call('render', quad, ortho); } finally { st.ppEye = null; }
      }
    } finally {
      st.ppEye = null; st.inEye = false;
      nf.frameId = f0;
      eyeEnd(st);
      st.call('setScissorTest', false);
    }
    const [a, b] = st.ppSubs;
    if ((a > 0 && b > 0) || core.T.gpuChainSwap === false) st.stats.stereo++; // (the control: drawn per eye, unswapped)
    else {
      st.stats.flat++;
      // The page camera was not drawn this frame: follow the one the chain did draw, from the next frame.
      if (st.nestPersp && st.nestPersp.camera !== camera) st.mainCam = st.nestPersp.camera;
    }
    if (st.gpuTemporal) { const why = whyUnsplit(st.gpuTemporal); gpuPostfx(st, why); core.stand(st, why); }
    core.drew(st);
  }
  // The state a screen draw ran with, kept on its op (op.draw) so a replay draws it the same way. A page
  // that draws an overlay pass after its scene typically turns autoClear off, nulls scene.background
  // (a Color background clears even with autoClear off) and restores both afterwards (lepoly.com's
  // gizmo pass; three's own examples' HUD scenes). A replay run with the state the page left behind
  // cleared each eye on the overlay pass and wiped the scene. The camera's layer mask is kept too: a
  // page may toggle a layer around one draw (lepoly: layer 0 off for its deferred ground plane).
  function snapDraw(st, op, scene, camera) {
    const r = st.r;
    // And the page's viewport + scissor for this draw (in its own units, with the size they are of): a
    // corner pass (a gizmo in a 128 px viewport, with a background of its own) replayed at the viewport
    // the page left behind covered the whole eye and wiped the scene (left eye blank, panel 2026-11-28).
    const L = st.L;
    op.draw = { ac: [r.autoClear, r.autoClearColor, r.autoClearDepth, r.autoClearStencil], bg: scene.background, layers: camera.layers ? camera.layers.mask : undefined,
      view: L && L.vp && L.sc && L.w > 0 && L.h > 0 ? { vp: L.vp.slice(), sc: L.sc.slice(), scTest: !!L.scTest, w: L.w, h: L.h } : null };
    return op;
  }
  const carryDraw = (from, to) => { if (from.draw) to.draw = from.draw; return to; };
  // Run fn with op's recorded draw state applied, then put back what the page has now.
  function withDraw(st, op, fn) {
    const d = op.draw;
    if (!d) return fn();
    const r = st.r, scene = op[1], camera = op[2];
    const L = st.L;
    const was = { ac: [r.autoClear, r.autoClearColor, r.autoClearDepth, r.autoClearStencil], bg: scene.background, layers: camera.layers ? camera.layers.mask : undefined,
      view: d.view && L && L.vp && L.sc ? { vp: L.vp, sc: L.sc, scTest: !!L.scTest, w: L.w, h: L.h } : null };
    const put = (v) => {
      [r.autoClear, r.autoClearColor, r.autoClearDepth, r.autoClearStencil] = v.ac;
      if (scene.background !== v.bg) scene.background = v.bg;
      if (camera.layers && v.layers !== undefined) camera.layers.mask = v.layers;
      const V = v.view;
      if (V && was.view && core.T.replayViewport !== false) {
        // In the page's units as they are now (a resize since the draw scales the rectangle with it).
        const kx = L.w / V.w, ky = L.h / V.h, sc4 = (a) => [a[0] * kx, a[1] * ky, a[2] * kx, a[3] * ky];
        L.vp = v === was ? V.vp : sc4(V.vp); L.sc = v === was ? V.sc : sc4(V.sc); L.scTest = V.scTest;
        if (!st.active) { st.call('setViewport', ...L.vp); st.call('setScissor', ...L.sc); st.call('setScissorTest', L.scTest); } // mono: the renderer's own
      }
    };
    put(d);
    try { return fn(); } finally { put(was); }
  }
  // Not converted yet: is this perspective screen draw (drawn primitives) an overlay, i.e. smaller than
  // one already drawn in this task?
  function overlayDraw(st, drawn) {
    const t = st.perspTask;
    if (t) { if (drawn <= t.drawn) return true; t.drawn = drawn; return false; }
    st.perspTask = { drawn };
    queueMicrotask(() => { st.perspTask = null; });
    return false;
  }
  // The page's screen draws while NOT converted, one list per task (a page draws its frame in one
  // callback). The last complete list is the mono frame wake / flipIdle replay.
  // A page's frame is what reaches ONE paint, not what it draws between two of our session-frame
  // callbacks. A page that clears the screen with nothing in view from a task after each paint and
  // draws its scene in the next animation frame (an asset viewer, panel 2026-11-28: the clear is never
  // seen in 2D, the scene always lands before the paint) had its draws kept as [scene, empty clear]:
  // every idle replay ended on the empty pass (one eye blank, then both). So each screen op is also
  // filed under a paint group: a counter moved by a task posted from our session-frame callback,
  // which runs after that frame's paint. A group is the draws after one paint up to the next.
  let paintGroup = 1, paintPosted = false, paintChan = null;
  function paintMark() {
    if (paintPosted) return;
    paintPosted = true;
    const done = () => { paintPosted = false; paintGroup++; };
    try {
      if (!paintChan && typeof MessageChannel === 'function') { paintChan = new MessageChannel(); paintChan.port1.onmessage = () => paintChan.cb && paintChan.cb(); }
      if (paintChan) { paintChan.cb = done; paintChan.port2.postMessage(0); } else setTimeout(done, 0);
    } catch (e) { setTimeout(done, 0); }
  }
  const frameStamp = () => paintGroup;
  function pushOp(st, op) {
    st.frame.ops.push(op);
    const ts = frameStamp();
    if (ts == null) { st.tick = null; return; }
    if (!st.tick || st.tick.stamp !== ts) st.tick = { stamp: ts, ops: [] };
    st.tick.ops.push(op);
  }
  function recordMono(st, op) {
    if (!st.monoOpen) {
      st.monoOpen = true;
      const cur = (st.monoCur = []);
      queueMicrotask(() => { st.monoOpen = false; if (cur.length && cur.length <= 32) st.monoOps = cur; });
    }
    st.monoCur.push(op);
  }
  // Draw ops as the page drew them: mono, through the originals, to the screen.
  function monoReplay(st, ops) {
    const prevRT = st.call('getRenderTarget');
    if (prevRT !== null) st.call('setRenderTarget', null);
    try {
      for (const op of ops) { if (op[0] === 'clear') st.call('clear', op[1], op[2], op[3]); else withDraw(st, op, () => st.call('render', op[1], op[2])); }
    } finally { if (prevRT !== null) st.call('setRenderTarget', prevRT); }
  }

  // ------------------------------------------------------------ sizing
  // Returns true when the backing store actually changed (and was therefore cleared).
  function applyRealSize(st) {
    const R = core.realSizeFor(st);
    st.R = R;
    const pr1 = st.call('getPixelRatio') === 1;
    // A no-op setSize still writes canvas.width, which reallocates and CLEARS the buffer (porting pitfall 18).
    if (pr1 && realW(st.canvas) === R.W && realH(st.canvas) === R.H) return false;
    st.stats.resizes++;
    if (!pr1) st.call('setPixelRatio', 1);
    st.call('setSize', R.W, R.H, false);
    return true;
  }

  // ------------------------------------------------------------ drawing
  function isMainPerspective(st, camera) {
    if (!camera.isPerspectiveCamera || camera.isArrayCamera) return false;
    // A view offset (setViewOffset) is the page's framing, carried into the eyes (applyView). Tiles drawn
    // into several viewports fail the full-viewport test below.
    const [x, y, w, h] = st.L.vp;
    return x === 0 && y === 0 && Math.abs(w - st.L.w) < 1 && Math.abs(h - st.L.h) < 1;
  }
  // The page's logical viewport / scissor, mapped into eye half i of the SBS store.
  function setEyeViewport(st, i) {
    const R = st.R, L = st.L;
    const sx = R.eyeW / (L.w || 1), sy = R.eyeH / (L.h || 1), ox = i * R.eyeW;
    const [vx, vy, vw, vh] = L.vp;
    st.call('setViewport', ox + vx * sx, vy * sy, vw * sx, vh * sy);
    const [cx, cy, cw, ch] = L.scTest ? L.sc : [0, 0, L.w, L.h];
    const x0 = Math.max(0, cx * sx), y0 = Math.max(0, cy * sy);
    const x1 = Math.min(R.eyeW, (cx + cw) * sx), y1 = Math.min(R.eyeH, (cy + ch) * sy);
    st.call('setScissor', ox + x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
    st.call('setScissorTest', true); // confines three's autoClear to this eye's half
    eyeFrameBuffer(st, i);
  }
  // WebGPURenderer, 'fb' clear path: three draws every screen render() through ONE intermediate
  // frame-buffer target and clears it whole (loadOp 'clear' ignores the scissor). With two screen draws
  // in a frame (the unannounced-r187 asset hub, lepoly.com: two full-view clearing passes, layer masks 21
  // then 10), the second pass's clear wiped the half the first had drawn for the OTHER eye: the left
  // eye came out blank, the right complete (README 'Known open (v0.8.3)'; seated: "foggy, hurts your
  // eyes", v0.8.6). Each eye gets a frame-buffer target of its own, so an eye's colour and
  // depth survive the other eye's passes. Newer three keeps them in _frameBufferTargets (keyed by the
  // output target) with a quad per target (_quadCache); older three is left on its one shared target.
  function eyeFrameBuffer(st, i) {
    if (!st.common || core.T.gpuEyeFb === false) return;
    const r = st.r;
    // Only where three keeps an output quad per frame-buffer target (_quadCache, r18x). r180's single
    // _quad keeps sampling the texture it was first built for (its output-node cache is per texture),
    // so the left eye output the right eye's target: blank (harness three-webgpu).
    if (!(r._quadCache instanceof Map)) return;
    try {
      const fbt = st.eyeFbt || (st.eyeFbt = [undefined, undefined]);
      if (r._frameBufferTargets instanceof Map) {
        const key = r._outputRenderTarget || r._canvasTarget;
        if (!key) return;
        const cur = r._frameBufferTargets.get(key), j = st.eyeFbAt === undefined ? i : st.eyeFbAt;
        fbt[j] = cur; // whatever three made (or resized) for the last eye drawn
        if (fbt[i]) r._frameBufferTargets.set(key, fbt[i]); else r._frameBufferTargets.delete(key); // three makes one on first use
      } else return;
      st.eyeFbAt = i;
    } catch (e) { /* private API moved: one shared target, as before */ }
  }
  function forEyes(st, fn) {
    try { for (let i = 0; i < 2; i++) { setEyeViewport(st, i); fn(i); } }
    finally { st.call('setScissorTest', false); }
  }
  function perspectiveClass(cam) {
    for (let p = Object.getPrototypeOf(cam); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      if (Object.prototype.hasOwnProperty.call(p, 'setFocalLength')) return p.constructor; // PerspectiveCamera.prototype
    }
    return cam.constructor;
  }
  function eyeCameras(st, camera) {
    if (st.eyes && st.eyesFor === camera.constructor) return st.eyes;
    const P = perspectiveClass(camera);
    const mk = () => {
      const e = new P();
      e.name = 'dxr-auto3d-eye';
      e.matrixAutoUpdate = false;                                        // the matrices are the runtime's
      if ('matrixWorldAutoUpdate' in e) e.matrixWorldAutoUpdate = false; // and render() must not recompose them
      return e;
    };
    st.eyes = [mk(), mk()];
    st.eyesFor = camera.constructor;
    st.m4 = camera.matrixWorld.clone(); // a Matrix4 of the page's own three, as scratch
    return st.eyes;
  }
  const invertFrom = (m, src) => { if (typeof m.invert === 'function') m.copy(src).invert(); else m.getInverse(src); return m; };
  const reversedDepth = (st) => {
    const d = st.r.state && st.r.state.buffers && st.r.state.buffers.depth;
    return !!(d && typeof d.getReversed === 'function' && d.getReversed());
  };
  // A GL projection (z_ndc -1..1) to three's reversed-Z form (near 1, far 0): z row := (w row − z row) / 2.
  // Touches only the depth row, so the runtime's off-axis x / y terms survive exactly. Checked against
  // three r180 Matrix4.makePerspective(…, reversedDepth): c = n/(f−n), d = f·n/(f−n).
  function toReversedZ(e) {
    for (const c of [0, 4, 8, 12]) e[c + 2] = (e[c + 3] - e[c + 2]) / 2;
  }
  // Eye i's projection, from the runtime's (GL clip z -1..1), in the clip space the renderer draws with.
  // WebGLRenderer: as is, or reversed-Z (above). WebGPURenderer: the common Renderer re-derives
  // (updateProjectionMatrix: a SYMMETRIC frustum, the runtime's off-axis one lost) any camera whose
  // coordinateSystem differs from the renderer's, or that is not marked reversed on a
  // reversedDepthBuffer renderer (r182+), so both are set here, before render(); and the matrix is put in
  // that system's clip space: reversed-Z (the same row for both systems, Matrix4.makePerspective), else
  // WebGPU's z 0..1 (surface.toClip) on the WebGPU backend, else GL's as is (the WebGL2 fallback).
  // Frustum culling reads the matrix with the same coordinateSystem, so it culls what is drawn.
  // mirror: the post chain flips the picture left-right (probeMirror): S·P·S, before the view window.
  // view: the page camera's view window (setViewOffset), applied next (applyView).
  function eyeProjection(st, e, i, rev, view, mirror) {
    const m = e.projectionMatrix.elements;
    e.projectionMatrix.fromArray(st.V[i].proj);
    if (mirror) conjX(m);
    if (view) applyView(m, view);
    if (st.common) {
      e.coordinateSystem = st.r.coordinateSystem;
      if (st.r.reversedDepthBuffer === true) { toReversedZ(m); e._reversedDepth = true; }
      else {
        const sf = core.surfaceOf(st);
        if (sf && sf.kind === 'webgpu' && core.T.gpuDepthRange !== false) sf.toClip(m, m);
      }
    } else if (rev) {
      // Marked BEFORE render: on a reversed-depth renderer three otherwise calls
      // updateProjectionMatrix() on any camera not marked, which would replace the runtime's
      // off-axis frustum with a symmetric one (porting guide: never do that to an eye camera).
      toReversedZ(m);
      e._reversedDepth = true;
    }
    if (e.projectionMatrixInverse) invertFrom(e.projectionMatrixInverse, e.projectionMatrix);
  }

  // WebGPURenderer: how the pair is drawn into the one store. The common Renderer clears the WHOLE
  // attachment (WebGPU: loadOp 'clear', which ignores the scissor), so the WebGL driver's "the scissor
  // confines autoClear to this eye's half" does not hold. Two paths (st.clearPath, in state()):
  //   'fb'      the default (tone mapping, or an output colour space other than the working one, i.e.
  //             sRGB output): three draws each render() into an intermediate frame-buffer target, cleared
  //             whole, then an output pass (autoClear off) samples it at screenUV into the renderer's
  //             viewport + scissor on the canvas, which is loaded, never cleared. Per eye: clear the
  //             intermediate, draw this half, output this half. Nothing to change.
  //   'direct'  NoToneMapping + output = working colour space: the scene draws straight to the canvas,
  //             and eye 1's clear would wipe eye 0. Eye 0 clears the whole store (scissor off: one clear
  //             colour in both halves, the draw itself still confined by its viewport); eye 1 draws with
  //             autoClearColor off (depth / stencil still clear: harmless, eye 0 is done with them). A
  //             colour scene.background forces a clear, but only of what autoClearColor allows.
  function clearPathFor(st) {
    if (!st.common) return null;
    const r = st.r;
    let fb = true;
    try {
      if (typeof r.needsFrameBufferTarget === 'boolean') fb = r.needsFrameBufferTarget; // r182+: side-effect free
      else if (typeof r._getFrameBufferTarget === 'function') fb = st.call('_getFrameBufferTarget') !== null; // r178-r181 (sized by the real store: st.call)
    } catch (e) { fb = true; }
    return (st.clearPath = fb ? 'fb' : 'direct');
  }
  function eyeBegin(st, i, cp) {
    if (cp !== 'direct' || core.T.gpuClearFix === false) return;
    if (i === 0) { if (!st.L.scTest) st.call('setScissorTest', false); }
    else { st.acc = st.r.autoClearColor; st.r.autoClearColor = false; }
  }
  function eyeEnd(st) { if (st.acc !== undefined) { st.r.autoClearColor = st.acc; st.acc = undefined; } }

  // With Spark, both eyes of a pair are ONE renderer frame, as they are when three renders WebXR (one render()
  // call, one info.render.frame for both views). three itself keys its once-per-frame work on that
  // counter (geometry / attribute uploads, video textures, UBOs), and so do engines riding on three:
  // Spark (World Labs' splat renderer) re-generates and re-sorts its splats in onBeforeRender only
  // when the counter moved. Counted per eye, Spark regenerated and sorted twice per frame and the
  // shared sort order ping-ponged between the two eyes' viewpoints. So the second eye's render
  // reuses the first one's frame number; afterwards the counter is left at the highest value either
  // eye reached (nested renders — an engine's own render-target passes — advance it too), so the
  // next frame never reuses a number.
  // ONLY WHERE THERE IS A SPARK RENDERER (v0.9.10). A page that uploads its camera ITSELF once per frame number
  // (a uniform buffer of its own, filled in onBeforeRender when info.render.frame moved: swingverse.app's city, every
  // building of it) got the left eye's camera in both eyes: the buildings had no depth at all on the panel (tester,
  // 2026-12-16). Everywhere else each eye's render keeps its own number, as two render() calls of the page would have.
  // WebGLRenderer only: a WebGPURenderer page went blank without the shared number (README, "Known open (v0.8.3)"),
  // so it keeps it. core.T.shareFrame: true = for every page, as through 0.9.9 (harness A/B).
  const sparkScan = new WeakMap(); // scene -> { n: draws until the next look, has }
  function hasSpark(scene) {
    if (!scene || typeof scene.traverse !== 'function') return false;
    let S = sparkScan.get(scene);
    if (!S) sparkScan.set(scene, S = { n: 0, has: false });
    if (!S.has && S.n-- <= 0) { S.n = 60; scene.traverse((o) => { if (!S.has && isSparkRenderer(o)) S.has = true; }); }
    return S.has;
  }
  const frameInfo = (st, scene) => {
    const ri = st.r.info && st.r.info.render;
    if (!ri || typeof ri.frame !== 'number') return null;
    return st.common || core.T.shareFrame === true || hasSpark(scene) || (st.lastScene !== scene && hasSpark(st.lastScene)) ? ri : null;
  };
  function eyeFrame(fi, i, f) {
    if (!fi) return f;
    if (i === 0) return { f0: fi.frame, hi: fi.frame };
    f.hi = Math.max(f.hi, fi.frame);
    fi.frame = f.f0;
    return f;
  }
  const endFrame = (fi, f) => { if (fi && f && fi.frame < f.hi) fi.frame = f.hi; };

  // Spark's pixel size. A SparkRenderer's onBeforeRender sizes its splats in PIXELS from
  // renderer.getDrawingBufferSize() when it draws to the screen (the renderSize uniform: the
  // projection-to-pixel focal, the 0.3 px anti-alias blur, the min / max pixel radius, and the LoD's
  // pixel-scale limit). The getter answers the page's mono store while converted, which since P0.2
  // is smaller than the eye (the eye is sized from the element's device pixels; hello-world keeps a
  // pixel-ratio-1 store): Spark's pixel terms were off by that ratio. So, during an eye draw only, a
  // call made from inside a SparkRenderer's onBeforeRender sees the eye viewport (eyeW x eyeH) —
  // exactly what three's WebXR path hands Spark (its XR target's per-view size). Every other caller
  // keeps the mono answer. SparkRenderers are found among the scene's direct children (Spark's
  // examples add it there, and Spark's auto-created one is added there too), re-scanned every 60
  // eye draws or when the scene changes; one nested deeper keeps the mono size (flat terms, as before).
  let sparkIn = 0;
  const sparkHooked = new WeakSet();
  function hookSpark(st, scene) {
    const n = st.stats.stereo + st.stats.flat;
    if (scene === st.sparkScene && n - st.sparkScan < 60) return;
    st.sparkScene = scene; st.sparkScan = n;
    const ch = scene && scene.children;
    if (!ch) return;
    for (const o of ch) {
      if (!o || sparkHooked.has(o) || !isSparkRenderer(o) || typeof o.onBeforeRender !== 'function') continue;
      sparkHooked.add(o);
      const f = o.onBeforeRender;
      o.onBeforeRender = function () { sparkIn++; try { return f.apply(this, arguments); } finally { sparkIn--; } };
    }
  }
  // fm: this frame's { drawn } so far. Of several stereo draws in one frame, the one that drew the most
  // is the scene; a smaller one is an overlay with a camera of its own (a gizmo / HUD pass: lepoly.com's
  // gizmoCamera). Every one is drawn per eye, but only the scene's camera becomes the page camera (the
  // rig, the convergence estimator, the depth range). The scene's camera is taken before its draw (the
  // eyes are composed from it); an overlay drawn first is replaced once the scene has drawn more.
  function renderStereo(st, scene, camera, fm = null) {
    const before = fm ? drawnSoFar(st) : 0;
    if (!fm || fm.drawn < 0) { st.mainCam = camera; st.lastScene = scene; }
    hookSpark(st, scene);
    if (!st.haveViews) { // no eyes yet: flat into both halves, never a blank tile
      if (st.stats.twoView > 0) st.stats.flatAfterEyes++;
      return renderFlat(st, scene, camera);
    }
    // This frame's camera pose, parents included, before the eyes are composed from it. The scene
    // itself is updated by three inside each eye's render(), as it would be for the page's own.
    if (typeof camera.updateWorldMatrix === 'function') camera.updateWorldMatrix(true, false);
    else if (camera.parent === null) camera.updateMatrixWorld();
    const eyes = eyeCameras(st, camera);
    const rev = reversedDepth(st);
    const cp = clearPathFor(st);
    const sm = st.r.shadowMap, smAuto = sm ? sm.autoUpdate : undefined;
    const fi = frameInfo(st, scene);
    let fr = null;
    st.inEye = true;
    try {
      for (let i = 0; i < 2; i++) {
        fr = eyeFrame(fi, i, fr);
        const e = eyes[i];
        st.m4.fromArray(core.eyePose(st, i, camera.matrixWorld.elements)); // + the display rig's pivot (core.pivotOffset)
        e.matrixWorld.multiplyMatrices(camera.matrixWorld, st.m4); // attach pattern: identity rig pose
        if (i === 0) st.eyeAt = e.matrixWorld.elements.slice(12, 15); // diagnostics (dev state(): eyeAt)
        e.matrix.copy(e.matrixWorld);
        invertFrom(e.matrixWorldInverse, e.matrixWorld);
        eyeProjection(st, e, i, rev, viewOf(camera));             // the runtime's off-axis frustum + the page's view window
        e.near = camera.near; e.far = camera.far; e.fov = camera.fov; e.aspect = camera.aspect; e.zoom = camera.zoom;
        if (e.layers && camera.layers) e.layers.mask = camera.layers.mask;
        setEyeViewport(st, i);
        eyeBegin(st, i, cp);
        if (i === 1 && sm) sm.autoUpdate = false; // shadow maps are view-independent: render them once
        const bd = backdropSet(st, scene, camera, i);
        try { st.call('render', scene, e); } finally { backdropRestore(scene, bd); }
      }
    } finally {
      st.inEye = false;
      eyeEnd(st);
      endFrame(fi, fr);
      if (sm) sm.autoUpdate = smAuto;
      st.call('setScissorTest', false);
    }
    if (fm) { // eye 1's own count (WebGLRenderer, autoReset), or both eyes' (accumulating): one measure per frame
      const d = drawnSince(st, before);
      if (d > fm.drawn) { fm.drawn = d; st.mainCam = camera; st.lastScene = scene; }
    }
    st.stats.stereo++;
    core.drew(st);
  }
  function renderFlat(st, scene, camera) {
    hookSpark(st, scene);
    const cp = clearPathFor(st);
    const sm = st.r.shadowMap, smAuto = sm ? sm.autoUpdate : undefined;
    const fi = frameInfo(st, scene);
    let fr = null;
    st.inEye = true;
    try {
      for (let i = 0; i < 2; i++) {
        fr = eyeFrame(fi, i, fr);
        setEyeViewport(st, i);
        eyeBegin(st, i, cp);
        if (i === 1 && sm) sm.autoUpdate = false;
        st.call('render', scene, camera);
      }
    } finally {
      st.inEye = false;
      eyeEnd(st);
      endFrame(fi, fr);
      if (sm) sm.autoUpdate = smAuto;
      st.call('setScissorTest', false);
    }
    st.stats.flat++;
    core.drew(st);
  }
  // Redraw the page's last screen draws (render-on-demand pages, or a resize that just cleared the
  // store). Stereo draws re-run with THIS frame's eyes, so an idle page still looks around.
  function replay(st, ops) {
    if (opsFreed(st, ops)) { st.lastOps = null; return; } // its sources are gone: the page's next draw is the repaint
    const prevRT = st.call('getRenderTarget');
    if (prevRT !== null) st.call('setRenderTarget', null);
    let drew = false;
    try {
      const fm = { drawn: -1 }; // the replayed frame's scene: its largest stereo draw (renderStereo)
      for (const op of ops) {
        if (op[0] === 'clear') forEyes(st, () => st.call('clear', op[1], op[2], op[3]));
        else if (op[5]) withDraw(st, op, () => renderGpuChain(st, op[1], op[2]));
        else if (op[4]) withDraw(st, op, () => renderPostScreen(st, op[1], op[2]));
        else if (op[3]) withDraw(st, op, () => renderStereo(st, op[1], op[2], fm));
        else withDraw(st, op, () => renderFlat(st, op[1], op[2]));
      }
      st.stats.replays++;
      drew = true;
    } catch (e) {
      warnOnce('replay', 'replaying the last frame threw; idle frames will not be redrawn', e);
      st.lastOps = null;
    } finally {
      if (prevRT !== null) st.call('setRenderTarget', prevRT);
    }
    if (drew) takeCover(st); // the whole replayed frame, HUD passes included
  }
  // The out-cover is read right after a screen draw, in the SAME task: the drawing buffer is not
  // preserved, and the XR session frame is a different task from the page's own rAF draw.
  function takeCover(st) {
    if (st.outCoverDue) core.takeOutCover(st); // clears outCoverDue: at most once per frame
  }
  function repaintNow(st) {
    const ops = st.frame.ops.length ? st.frame.ops : st.lastOps;
    if (ops && ops.length) replay(st, ops);
  }

  // ------------------------------------------------------------ post-processing chains
  // A composer (three's EffectComposer, pmndrs postprocessing, or a page's own) draws the scene into
  // a render target with the page camera, runs full-screen passes between targets, and puts the
  // last one on the screen. Each eye needs its own copy of that whole chain. So:
  //   - SEED: a draw with the page camera into a target shaped like the canvas starts the chain.
  //     It runs twice: the left eye into the page's target, the right eye into a TWIN of it.
  //   - A draw that writes a chain target, or samples a chain texture, is part of the chain. It
  //     runs twice too; for the right eye its target is the twin, and every chain texture its
  //     materials sample is swapped to its twin for that one draw (and put back right after).
  //   - The pass that samples the chain onto the screen runs once per eye, into its half.
  // Each draw is duplicated the moment it happens, so a material whose uniforms the page rewrites
  // between passes (a two-pass blur on one material) is right for both eyes. Replaying a recorded
  // frame would not be. A target the chain never touches (picking, PMREM, a cube camera) keeps its
  // single mono draw.
  const TEX_PROPS = ['map', 'alphaMap', 'emissiveMap', 'envMap', 'lightMap', 'aoMap'];
  // Why a draw into render target rt is NOT a chain's seed: null when it is one, '' when it is not
  // even a candidate (no perspective camera, a cube / 3D / array target), else the reason, which the
  // 2D log line names (a page whose chain is missed says why).
  function seedWhy(st, rt, camera) {
    if (!rt || rt.isWebGLCubeRenderTarget || rt.isWebGL3DRenderTarget || rt.isWebGLArrayRenderTarget) return '';
    if (!camera || !camera.isPerspectiveCamera || camera.isArrayCamera) return '';
    if (st.active && st.mainCam && camera !== st.mainCam) return 'not the page camera';
    const L = st.L;
    if (!(L.w > 0 && L.h > 0 && rt.width > 0 && rt.height > 0)) return 'the renderer or the target has no size yet';
    const a = L.w / L.h, near = (x) => Math.abs(x - a) / a < 0.1;
    const tgt = `target ${Math.round(rt.width)}x${Math.round(rt.height)}`;
    // Shaped like the canvas: excludes a PMREM / cube-face draw (square camera, atlas-shaped
    // target) and a picking draw (tiny target).
    if (!near(rt.width / rt.height)) return `${tgt} is not shaped like the ${L.w}x${L.h} canvas`;
    if (!near(camera.aspect || a)) return `camera aspect ${(+camera.aspect).toFixed(3)} is not the canvas's ${a.toFixed(3)}`;
    if (!(rt.width >= 0.5 * L.w * L.pr && rt.height >= 0.5 * L.h * L.pr)) return `${tgt} is under half the canvas's ${Math.round(L.w * L.pr)}x${Math.round(L.h * L.pr)} px`;
    return null;
  }
  const isSeed = (st, rt, camera) => seedWhy(st, rt, camera) === null;
  // drawn: what the seed's own draw drew (triangles + points + lines; drawnSoFar). A frame may seed more
  // than one target with the page camera (visual-learning.app/sandworm, on the panel: the scene, then
  // two overlay scenes of points / lines into targets of their own). `main` is the one that drew the
  // most: the scene, which probeMirror compares the chain's output with.
  function markSeed(st, scene, camera, rt, drawn = 0) {
    const prev = st.seedTask, view = viewSnap(camera);
    // Two seeds of one camera with different views in one frame: SSAA's per-sample jitter.
    const mixed = !!prev && (prev.mixed || (prev.camera === camera && !sameView(prev.view, view)));
    const main = !prev || drawn > prev.main.drawn ? { scene, camera, rt, drawn } : prev.main;
    st.seedTask = { scene, camera, rt, view, mixed, n: prev ? prev.n + 1 : 1, main };
    if (prev) return;
    queueMicrotask(() => { // a page draws its frame in one task
      const sd = st.seedTask;
      st.seedTask = null;
      if (!sd || !sd.view) return;
      // A view offset still set when the task ends is the page's framing; one set for the scene pass
      // alone (set, draw, cleared), or several in one frame, is TAA / SSAA jitter. So is one left set
      // that dithers frame to frame (viewTrend).
      if (sd.mixed || !sameView(sd.view, viewSnap(sd.camera))) { viewJitter(st); return; }
      const trend = viewTrend(st, sd.view, sd.rt);
      if (trend === 'jitter') { viewJitter(st); return; }
      if (st.viewOk) return;
      if (trend === 'framing') { viewReady(st, sd); return; }
      // Not known yet (a view that moved by less than a pixel, fewer than VIEW_FRAMES frames ago). A
      // page that stops drawing here is not jittering: framing, 1 s after its last frame.
      clearTimeout(st.viewWait);
      st.viewWait = setTimeout(() => { if (!st.viewOk && !st.viewJitter) viewReady(st, sd); }, 1000);
    });
  }
  // A CHAIN SWITCHED ON WHILE CONVERTED (v0.9.9). A page may draw its scene straight to the screen at
  // first (a title screen, a loading view) and go through a chain of targets later: swingverse.app turns
  // its post effects on once the game starts. A page converted before that had no postfx, so the scene
  // went into the target once, by the page camera, and the chain's screen pass was drawn flat for good.
  // So while converted too: a frame whose scene went into a target, never to the screen, and that ends in
  // a full-screen pass, is a chain, and its next frame is split. The frame that shows it is drawn flat.
  // Cleared with the task, like a seed (markSeed): a page draws its frame in one task.
  function noteLateSeed(st, scene, camera, rt, drawn) {
    const prev = st.lateSeed;
    const main = !prev || drawn > prev.main.drawn ? { scene, camera, rt, drawn } : prev.main;
    st.lateSeed = { n: prev ? prev.n + 1 : 1, main };
    if (!prev) queueMicrotask(() => { st.lateSeed = null; });
  }
  function lateChain(st, pass, passCam) {
    if (st.common && st.ntHook !== true) { gpuPostfx(st, WHY_GPU_TOPCHAIN); core.stand(st, WHY_GPU_TOPCHAIN); return; }
    if (st.mirrorX === undefined) probeMirror(st, st.lateSeed, pass, passCam);
    if (st.mirrorX === undefined) return; // not known yet (a blank frame): flat until it is
    st.postfx = true;
    info(`${desc(st.canvas)}: the page switched its post chain on while converted; split per eye from the next frame on`);
  }
  function viewReady(st, sd) {
    st.viewOk = true;
    clearTimeout(st.viewWait);
    // The frame that put the chain on the screen waited for this (render()): qualify it now.
    if (sd.toScreen && st.mirrorX !== undefined && !st.active && !st.pending && !st.armed) { st.qualifyCam = sd.main.camera; core.considerActivation(st); }
  }
  // Primitives the renderer has counted. render() zeroes the count first (info.autoReset, the default),
  // so after one render() the count is that render's own; a page that turned autoReset off accumulates,
  // and the caller takes the difference around the render.
  const drawnSoFar = (st) => { const ri = st.r.info && st.r.info.render; return ri ? (ri.triangles || 0) + (ri.points || 0) + (ri.lines || 0) : 0; };
  // What the draw(s) since `before` (a drawnSoFar reading) drew. WebGLRenderer with info.autoReset zeroes
  // the count at the start of every render(), so after one render() the count IS that render's own.
  // WebGPURenderer resets once per FRAME, not per render(): a second render() in the frame counts on top
  // of the first (lepoly.com: its gizmo pass read 1 154 410 against the scene's 1 154 409 and "drew
  // more"), so take the difference there, as for autoReset off. A reset between the two readings (a new
  // frame) leaves a count below `before`: that count is then the draw's own.
  function drawnSince(st, before) {
    const a = drawnSoFar(st), info = st.r.info;
    if (!(st.common || (info && info.autoReset === false))) return a;
    return a >= before ? a - before : a;
  }
  // The last near-miss seed of this task, for the 2D log line.
  function noteSeedMiss(st, why) {
    if (st.seedMiss === null) queueMicrotask(() => { st.seedMiss = null; });
    st.seedMiss = why;
  }

  // ------------------------------------------------------------ the page camera's view window
  // A page may frame its picture with camera.setViewOffset: a lens shift (visual-learning.app keeps
  // the subject centred between its HUD panels), a crop zoom, a tile of a larger image. three draws
  // that view as a SUB-WINDOW of the camera's image plane, which in NDC is a 2D scale + offset:
  // x' = a·x + b, y' = c·y + d (a = fullWidth / width, b = a·(1 − 2·offsetX / fullWidth) − 1; c, d
  // likewise, with offsetY measured down from the top). In clip space (x' = a·x + b·w) it applies to
  // any projection, so each eye's off-axis frustum gets the page's framing exactly (equal to three
  // r180's updateProjectionMatrix to 4e-16, symmetric and off-axis). Both eyes get the same window:
  // the convergence plane keeps zero disparity, and a crop zoom magnifies the disparity with the
  // picture, as zooming into a stereo photo does. Touches the x / y rows only, so it commutes with the
  // reversed-Z and WebGPU depth conversions (z row).
  //
  // TAA / SSAA also use setViewOffset: a sub-pixel jitter set for the scene draw and cleared after
  // it. Those stay 2D (viewJitter): TAA stops drawing the scene once its accumulation completes, so
  // the eyes would freeze on the held frame while the head moves.
  const viewOf = (cam) => (cam && cam.view && cam.view.enabled ? cam.view : null);
  const viewSnap = (cam) => { const v = viewOf(cam); return v ? [v.fullWidth, v.fullHeight, v.offsetX, v.offsetY, v.width, v.height] : null; };
  const sameView = (p, q) => (p === null || q === null ? p === q : p.every((x, i) => x === q[i]));
  function applyView(m, v) {
    const a = v.fullWidth / v.width, c = v.fullHeight / v.height;
    if (!(isFinite(a) && isFinite(c))) return;
    const b = a * (1 - (2 * v.offsetX) / v.fullWidth) - 1;
    const d = 1 - c * (1 - (2 * v.offsetY) / v.fullHeight);
    for (let k = 0; k < 16; k += 4) {
      const w = m[k + 3];
      m[k] = a * m[k] + b * w;
      m[k + 1] = c * m[k + 1] + d * w;
    }
  }
  // ------------------------------------------------------------ a chain that mirrors its picture
  // visual-learning.app/sandworm's chain flips its picture left-right in a ShaderPass
  // (texture2D(tDiffuse, vec2(1.0 - vUv.x, vUv.y))). Mirroring each eye's image inverts its disparity,
  // so the pair came out pseudoscopic (#221, on the panel). Mirroring the screen is drawing through the
  // camera C·S (S = diag(−1, 1, 1)); so each eye is drawn as S·E·S with the projection S·P·S (the eye's
  // x offset and the frustum's x skew negated), and the page's own mirror turns that into eye E of C·S,
  // head motion included. Swapping the halves would fix a still pair but invert the look-around.
  //
  // Found on the picture, however the page mirrors (a pass's UVs, a flipped quad): in a mono chain
  // frame, the chain's screen pass and the scene by the page camera are each drawn again into a small
  // RGBA8 target of our own (two extra, small draws, until decided), and the same rows of the two are
  // compared. Each row is high-passed first (minus its ±6-bin moving average): a chain's vignette,
  // grading and the scene's own light gradients are left-right symmetric and, compared raw, made the
  // sandworm page match its scene as drawn almost as well as mirrored (r 0.6 vs 0.8); high-passed,
  // what is left is where things are (r ~0 vs 0.4-0.9 over its whole tour, never the other way).
  // Decided when one reading wins with r > 0.4 by 0.25; a blank or ambiguous frame decides nothing
  // and is asked again on a later frame (at most 4 times a second). Still undecided 3 s after the first
  // ask: not mirrored, which is how every chain was drawn before (and a page that drew one frame and
  // stopped still converts).
  const MIRROR_ROWS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], MIRROR_BINS = 64, MIRROR_PW = 192, MIRROR_HP = 6;
  // S·M·S for S = diag(−1, 1, 1, 1), in place on a column-major 4x4: row 0 and column 0 negated, (0, 0) kept.
  const conjX = (m) => { for (const k of [1, 2, 3, 4, 8, 12]) m[k] = -m[k]; return m; };
  // st.mirrorWhy says how the last ask ended (state(): mirrorWhy, mirrorAsks). pass / passCam: the
  // chain's screen pass that was just drawn.
  function probeMirror(st, sd, pass, passCam) {
    if (core.T.chainMirror === false) { st.mirrorX = false; st.mirrorWhy = 'probe off (chainMirror: false)'; return; }
    const t = performance.now();
    if (t < st.mirrorNext) return;
    st.mirrorNext = t + 250;
    st.mirrorAsks++;
    const r = st.r, gl = typeof r.getContext === 'function' ? r.getContext() : null;
    const main = sd.main; // the frame's main seed: the scene, not an overlay seeded after it (markSeed)
    const RT = main.rt && main.rt.isWebGLRenderTarget ? main.rt.constructor : null;
    if (!gl || !RT || typeof r.readRenderTargetPixels !== 'function') {
      st.mirrorX = false; st.mirrorWhy = `cannot probe: ${!gl ? 'no WebGL context' : !RT ? 'the seed is not a WebGLRenderTarget' : 'no readRenderTargetPixels'}`;
      return;
    }
    if (!st.mirrorGiveUp) {
      st.mirrorGiveUp = setTimeout(() => {
        if (st.mirrorX !== undefined) return;
        st.mirrorX = false; st.mirrorWhy = `undecided after 3 s (${st.mirrorAsks} asks; last: ${st.mirrorWhy}): taken as not mirrored`;
        if (!st.active && !st.pending && !st.armed && st.qualifyCam) core.considerActivation(st);
      }, 3000);
    }
    try {
      const ph = Math.max(8, Math.round((MIRROR_PW * st.L.h) / (st.L.w || 1)));
      const out = drawRows(st, RT, MIRROR_PW, ph, pass, passCam);   // the chain's output: its screen pass, drawn again
      const scn = drawRows(st, RT, MIRROR_PW, ph, main.scene, main.camera); // the scene, as the page camera sees it
      const o = highPass(out), s = highPass(scn), f = [];
      for (let k = 0; k < MIRROR_ROWS.length; k++) for (let b = MIRROR_BINS - 1; b >= 0; b--) f.push(s[k * MIRROR_BINS + b]);
      const so = spread(o), ss = spread(s);
      if (so < 0.5 || ss < 0.5) { // ask again later
        st.mirrorWhy = `blank frame (structure: screen ${so.toFixed(2)}, scene ${ss.toFixed(2)}; screen pass ${out.stats}; scene ${scn.stats}, ` +
          `${sd.n} seed(s) this frame, the main one (${main.drawn} primitives) a ${main.scene.type} of ${main.scene.children ? main.scene.children.length : 0} children, camera layers ${main.camera.layers ? main.camera.layers.mask : '?'})`;
        return;
      }
      const asDrawn = corr(s, o), mirrored = corr(f, o);
      st.mirrorCorr = [+asDrawn.toFixed(3), +mirrored.toFixed(3)];
      if (Math.max(asDrawn, mirrored) <= 0.4 || Math.abs(mirrored - asDrawn) < 0.25) { st.mirrorWhy = 'ambiguous'; return; } // ask again later
      st.mirrorX = mirrored > asDrawn;
      st.mirrorWhy = 'decided';
      if (st.mirrorX) info(`the post chain on ${desc(st.canvas)} mirrors its picture left-right (r ${mirrored.toFixed(2)} mirrored vs ${asDrawn.toFixed(2)} as drawn): each eye is drawn mirrored to match`);
    } catch (e) {
      warnOnce('mirror', 'could not compare the post chain with its scene: taken as not mirrored', e);
      st.mirrorX = false; st.mirrorWhy = `error: ${e && e.message}`;
    }
  }
  // Each row minus its moving average (±MIRROR_HP bins, cut short at the ends): what is left is where things are.
  function highPass(v) {
    const out = [];
    for (let k = 0; k < v.length; k += MIRROR_BINS) {
      for (let b = 0; b < MIRROR_BINS; b++) {
        const lo = Math.max(0, b - MIRROR_HP), hi = Math.min(MIRROR_BINS - 1, b + MIRROR_HP);
        let s = 0;
        for (let j = lo; j <= hi; j++) s += v[k + j];
        out.push(v[k + b] - s / (hi - lo + 1));
      }
    }
    return out;
  }
  // MIRROR_ROWS of one draw (the scene by the page camera, or the chain's screen pass), made again into
  // a pw x ph RGBA8 target of our own, as MIRROR_BINS mean luminances each. Both sides are read the
  // same way, and neither from the canvas: the first version read the drawing buffer, and on the panel
  // (#221) it never reached a correlation (mirrorCorr null, not mirrored by the 3 s fallback) where the
  // same page decided on its first ask headless. Nor from the page's own targets (half-float or
  // multisampled ones may not be readable). This target always is.
  function drawRows(st, RT, pw, ph, scene, camera) {
    const r = st.r, rt = new RT(pw, ph), px = new Uint8Array(pw * ph * 4), out = [];
    const prev = st.call('getRenderTarget');
    const sm = r.shadowMap, smAuto = sm ? sm.autoUpdate : undefined;
    try {
      if (sm) sm.autoUpdate = false; // the page's own draw this frame rendered them
      st.call('setRenderTarget', rt);
      st.call('clear', true, true, true);
      st.call('render', scene, camera);
      const ri = r.info && r.info.render; // reset by render() itself (info.autoReset): this draw alone
      r.readRenderTargetPixels(rt, 0, 0, pw, ph, px);
      // For mirrorWhy: what the draw drew (calls / triangles) and the luminance it left.
      let lo = 255, hi = 0, sum = 0;
      for (let i = 0; i < px.length; i += 4) { const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; lo = Math.min(lo, l); hi = Math.max(hi, l); sum += l; }
      out.stats = `${ri ? ri.calls : '?'} calls, ${ri ? ri.triangles : '?'} triangles, luminance ${lo.toFixed(0)}..${hi.toFixed(0)} (mean ${(sum / (px.length / 4)).toFixed(0)})`;
    } finally {
      if (sm) sm.autoUpdate = smAuto;
      st.call('setRenderTarget', prev);
      rt.dispose();
    }
    for (const f of MIRROR_ROWS) binRow(px, Math.min(ph - 1, Math.floor(f * ph)) * pw * 4, pw, out);
    return out;
  }
  function binRow(px, at, w, out) {
    for (let b = 0; b < MIRROR_BINS; b++) {
      const x0 = Math.floor((b * w) / MIRROR_BINS), x1 = Math.max(x0 + 1, Math.floor(((b + 1) * w) / MIRROR_BINS));
      let s = 0;
      for (let x = x0; x < x1; x++) { const i = at + x * 4; s += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; }
      out.push(s / (x1 - x0));
    }
  }
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const spread = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) * (x - m)))); };
  function corr(a, b) {
    const ma = mean(a), mb = mean(b);
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
    return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
  }

  // A jitter left set (#226, from the #222 review). three's TAARenderPass / SSAARenderPass clear their
  // offset after the draw (caught above, in markSeed), but a page's own TAA may leave it set and only
  // move it: the view then reaches the end of every frame, and passed for framing. One entry per frame,
  // the view as it stands at the end of the frame, in the scene target's pixels (the units a TAA
  // jitters in: ±0.5 px of a half-size target is ±1 canvas px) whatever units the page passes to
  // setViewOffset:
  //   framing    unchanged since the last frame; or moved by 1 px or more (a deliberate shift, a cut);
  //              or a new window size (a zoom); or VIEW_FRAMES frames of sub-pixel steps that do not
  //              keep turning back (a slow pan)
  //   jitter     a run of sub-pixel steps (its last VIEW_FRAMES frames at most) that stays within 1.5 px
  //              and turns back at least twice on BOTH axes. A TAA jitters both, and Halton / random
  //              jitter turns back almost every frame, so it is caught on its 4th to 6th sample: one
  //              that settles after a few samples and stops drawing the scene is caught too. Framing
  //              that moves along one axis may turn back as often (a lerped mouse parallax, a spring's
  //              tail, an idle bob: #231, from the #227 review) and is not jitter. A pan or a tween
  //              does not turn back twice in a few frames.
  //   unknown    neither, so far
  const VIEW_FRAMES = 8;
  function viewTrend(st, v, rt) {
    const bw = (rt && rt.width) || st.L.w * st.L.pr || 1, bh = (rt && rt.height) || st.L.h * st.L.pr || 1;
    const e = { x: (v[2] / (v[0] || 1)) * bw, y: (v[3] / (v[1] || 1)) * bh, w: v[4] / (v[0] || 1), h: v[5] / (v[1] || 1) };
    const hist = st.viewHist, prev = hist[hist.length - 1];
    hist.push(e);
    if (hist.length > VIEW_FRAMES) hist.shift();
    if (!prev) return 'unknown';
    const dx = e.x - prev.x, dy = e.y - prev.y;
    if (e.w !== prev.w || e.h !== prev.h || (dx === 0 && dy === 0) || Math.abs(dx) >= 1 || Math.abs(dy) >= 1) { st.viewSteps = 0; return 'framing'; }
    st.viewSteps++;
    const run = hist.slice(-Math.min(st.viewSteps + 1, VIEW_FRAMES)); // this run of sub-pixel steps
    const turns = (k) => {
      let n = 0;
      for (let i = 2; i < run.length; i++) {
        const a = run[i - 1][k] - run[i - 2][k], b = run[i][k] - run[i - 1][k];
        if (a * b < 0) n++;
      }
      return n;
    };
    const span = (k) => Math.max(...run.map((p) => p[k])) - Math.min(...run.map((p) => p[k]));
    if (Math.min(turns('x'), turns('y')) >= 2 && span('x') <= 1.5 && span('y') <= 1.5) return 'jitter';
    return st.viewSteps >= VIEW_FRAMES - 1 ? 'framing' : 'unknown';
  }
  const WHY_JITTER = 'the scene pass jitters camera.setViewOffset (TAA / SSAA) — not split';
  function viewJitter(st) {
    if (st.viewJitter) return;
    st.viewJitter = true; st.flatReason = WHY_JITTER;
    info('three.js canvas', desc(st.canvas), 'stays 2D:', WHY_JITTER);
    if (st.active) core.stand(st, WHY_JITTER, { staged: true });
    else if (st.pending || st.armed) core.stand(st, WHY_JITTER);
    core.notify();
  }
  // The materials of a small object (a full-screen quad, or a scene holding one): a pass. A big
  // scene is not scanned, so a scene draw never pays for this.
  function passMaterials(obj) {
    const mats = [];
    let meshes = 0, seen = 0;
    const stack = [obj];
    while (stack.length) {
      const o = stack.pop();
      if (++seen > 64) return null;
      if (o.isMesh || o.isPoints || o.isLine || o.isSprite) {
        if (++meshes > 8) return null;
        const m = o.material;
        if (Array.isArray(m)) { for (const x of m) if (x) mats.push(x); } else if (m) mats.push(m);
      }
      const ch = o.children;
      if (ch) for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
    }
    if (obj.overrideMaterial) mats.push(obj.overrideMaterial);
    return mats;
  }
  // The texture nodes a node material samples, as three binds them (v0.9.8). A WebGPURenderer page's
  // own chain of top-level render() calls ends in a node material (a TSL quad) whose textures are
  // texture nodes, not the uniforms / map properties taintedSwaps reads on a WebGL material. TSL
  // passes often reference them inside Fn bodies, which no walk of the node graph reaches; the built
  // bindings list every one (NodeSampledTexture.textureNode). Collected from Nodes.getForRender,
  // wrapped on the renderer's instance once init() resolves (v0.9.12; or at its first top-level render()). A sampled clone
  // (texNode.sample(uv)) forwards .value to its reference node, so setting it swaps the texture for
  // every sample of that node, and three rebinds on the change (NodeSampledTexture.update).
  // gpuNodeTex: false (test only): as if three had no getForRender to wrap, so a top-level chain stays flat.
  const matTexNodes = new WeakMap();
  function hookNodeTextures(st) {
    if (st.ntHook !== undefined) return;
    st.ntHook = false;
    if (core.T.gpuNodeTex === false) return;
    let nodes = null;
    try { nodes = st.r._nodes; } catch (e) { nodes = null; }
    if (!nodes || typeof nodes.getForRender !== 'function') return;
    const f = nodes.getForRender;
    nodes.getForRender = function (ro) {
      const s = f.apply(this, arguments);
      try {
        const m = ro && ro.material;
        if (m && s && s.bindings) {
          let set = matTexNodes.get(m);
          for (const g of s.bindings) for (const b of (g && g.bindings) || []) {
            const n = b && b.textureNode;
            if (n && n.isTextureNode) { if (!set) matTexNodes.set(m, (set = new Set())); set.add(n); }
          }
        }
      } catch (e) { /* private API moved: no node swaps */ }
      return s;
    };
    st.ntHook = true;
  }
  // Does a full-screen pass among these recorded draws sample a render target the page has freed since?
  // A page that resizes its targets between two of its frames disposes them (RenderTarget.setSize), and a
  // replay in that gap would draw from nothing. It would also do harm (v0.9.9, swingverse.app went
  // black): three uploads a DepthTexture a material samples, so the replay brought the freed one back at
  // its OLD size, and the page's next draw into the resized target found it there: an incomplete
  // framebuffer, the scene black for good. WebGLRenderer: `properties` holds an entry per live texture.
  // replayFreed: true (test only) replays regardless.
  function opsFreed(st, ops) {
    const props = st.r.properties;
    if (st.common || !props || typeof props.has !== 'function' || core.T.replayFreed === true) return false;
    const gone = (x) => !!x && x.isTexture && (x.isRenderTargetTexture || x.isDepthTexture) && !props.has(x);
    for (const op of ops) {
      if (op[0] !== 'render' || op[3]) continue; // the scene by the page camera: not a pass over targets
      const mats = passMaterials(op[1]);
      if (!mats) continue;
      for (const m of mats) {
        for (const k in m.uniforms || {}) {
          const v = m.uniforms[k] && m.uniforms[k].value;
          if (Array.isArray(v) ? v.some(gone) : gone(v)) return true;
        }
        for (const k of TEX_PROPS) if (gone(m[k])) return true;
      }
    }
    return false;
  }
  // [holder, key, chain texture, its twin] for every chain texture the object's materials sample,
  // or null when there is none.
  function taintedSwaps(st, obj) {
    if (!st.texTwin.size) return null;
    const mats = passMaterials(obj);
    if (!mats) return null;
    let out = null;
    const hit = (holder, key, tex) => {
      const tw = tex && tex.isTexture ? st.texTwin.get(tex) : null;
      if (tw) (out || (out = [])).push([holder, key, tex, tw]);
    };
    for (const m of mats) {
      const u = m.uniforms;
      if (u) {
        for (const k in u) {
          const e = u[k], v = e && e.value;
          if (!v) continue;
          if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) hit(v, i, v[i]); } else hit(e, 'value', v);
        }
      }
      for (const k of TEX_PROPS) hit(m, k, m[k]);
      if (m.isNodeMaterial) { const set = matTexNodes.get(m); if (set) for (const n of set) hit(n, 'value', n.value); } // texture nodes (hookNodeTextures)
    }
    return out;
  }
  const swapIn = (sw) => { if (sw) for (const s of sw) s[0][s[1]] = s[3]; };
  const swapOut = (sw) => { if (sw) for (let i = sw.length - 1; i >= 0; i--) { const s = sw[i]; s[0][s[1]] = s[2]; } };
  // The right eye's copy of a chain target, created on first use and kept the target's size.
  function twinOf(st, rt) {
    let tw = st.twins.get(rt);
    if (!tw) {
      tw = rt.clone();
      st.twins.set(rt, tw);
      const a = rt.textures || [rt.texture], b = tw.textures || [tw.texture];
      for (let i = 0; i < a.length; i++) if (a[i] && b[i]) st.texTwin.set(a[i], b[i]);
      if (rt.texture && tw.texture) st.texTwin.set(rt.texture, tw.texture);
    }
    if (rt.depthTexture && !tw.depthTexture) tw.depthTexture = rt.depthTexture.clone();
    if (rt.depthTexture && tw.depthTexture) st.texTwin.set(rt.depthTexture, tw.depthTexture);
    if (tw.width !== rt.width || tw.height !== rt.height) tw.setSize(rt.width, rt.height, rt.depth);
    if (tw.viewport && rt.viewport) tw.viewport.copy(rt.viewport);
    if (tw.scissor && rt.scissor) tw.scissor.copy(rt.scissor);
    tw.scissorTest = rt.scissorTest;
    return tw;
  }
  // THE BACKDROP (core.backdropShift): a scene.background texture is at infinity; for this eye's draw it is turned
  // (scene.backgroundRotation, three r162+) by the angles a wall a little behind the glass would be seen at, and
  // put back after the draw. A page whose own rotation is not about the vertical is left alone.
  function backdropSet(st, scene, camera, i) {
    const br = scene.backgroundRotation, bg = scene.background;
    if (!br || !bg || !bg.isTexture || typeof br.setFromQuaternion !== 'function' || !camera.quaternion || br.x !== 0 || br.z !== 0) return null;
    const a = core.backdropShift(st, i);
    if (!a) return null;
    const Q = camera.quaternion.constructor, m = camera.matrixWorld.elements;
    const q = st.bdQ || (st.bdQ = [new Q(), new Q(), new Q(), { x: 0, y: 1, z: 0 }]);
    const ax = q[3], sg = core.T.backdropSign === -1 ? -1 : 1;
    let l = Math.hypot(m[4], m[5], m[6]) || 1; ax.x = m[4] / l; ax.y = m[5] / l; ax.z = m[6] / l;
    q[0].setFromAxisAngle(ax, sg * a[0]);
    l = Math.hypot(m[0], m[1], m[2]) || 1; ax.x = m[0] / l; ax.y = m[1] / l; ax.z = m[2] / l;
    q[1].setFromAxisAngle(ax, sg * a[1]);
    q[2].setFromEuler(br);
    const was = [br.x, br.y, br.z, br.order];
    q[0].multiply(q[1]).multiply(q[2]);
    br.setFromQuaternion(q[0], br.order);
    return was;
  }
  function backdropRestore(scene, was) { if (was) scene.backgroundRotation.set(was[0], was[1], was[2], was[3]); }
  // An eye camera aimed from the page camera, as renderStereo does it. A chain that mirrors its
  // picture (st.mirrorX) gets the eye S·E·S; the display rig's pivot offset (in the page camera's own
  // axes, which are not mirrored) is kept as it was.
  const mirroredPose = new Float32Array(16);
  const mirrorOf = (st) => (core.T.chainMirror === 'force' ? true : !!st.mirrorX);
  function aimEye(st, camera, eyes, i, rev) {
    const e = eyes[i], mirror = mirrorOf(st);
    let pose = core.eyePose(st, i, camera.matrixWorld.elements);
    if (mirror) {
      mirroredPose.set(pose);
      conjX(mirroredPose);
      const t = st.piv && st.piv.t;
      if (t) mirroredPose[12] += 2 * t[0];
      pose = mirroredPose;
    }
    st.m4.fromArray(pose);
    e.matrixWorld.multiplyMatrices(camera.matrixWorld, st.m4);
    e.matrix.copy(e.matrixWorld);
    invertFrom(e.matrixWorldInverse, e.matrixWorld);
    eyeProjection(st, e, i, rev, viewOf(camera), mirror);
    e.near = camera.near; e.far = camera.far; e.fov = camera.fov; e.aspect = camera.aspect; e.zoom = camera.zoom;
    if (e.layers && camera.layers) e.layers.mask = camera.layers.mask;
    return e;
  }
  // One chain draw, twice: the left eye into the page's target, the right eye into its twin.
  function renderIntoChain(st, scene, camera, rt, seed) {
    const stereo = seed && st.haveViews;
    let eyes = null, rev = false;
    if (stereo) {
      if (typeof camera.updateWorldMatrix === 'function') camera.updateWorldMatrix(true, false);
      else if (camera.parent === null) camera.updateMatrixWorld();
      eyes = eyeCameras(st, camera); rev = reversedDepth(st);
    }
    const tw = twinOf(st, rt);
    const face = st.call('getActiveCubeFace'), level = st.call('getActiveMipmapLevel');
    const sw = seed ? null : taintedSwaps(st, scene); // read before the left draw: the same textures
    const sm = st.r.shadowMap, smAuto = sm ? sm.autoUpdate : undefined;
    const fi = frameInfo(st, scene); // with Spark the eye pair is one renderer frame here too (see eyeFrame)
    let fr = null;
    try {
      fr = eyeFrame(fi, 0, fr);
      st.call('render', scene, stereo ? aimEye(st, camera, eyes, 0, rev) : camera);
      swapIn(sw);
      st.call('setRenderTarget', tw, face, level);
      if (sm) sm.autoUpdate = false; // shadow maps are view-independent: rendered by the left draw
      fr = eyeFrame(fi, 1, fr);
      st.call('render', scene, stereo ? aimEye(st, camera, eyes, 1, rev) : camera);
    } finally {
      endFrame(fi, fr);
      swapOut(sw);
      if (sm) sm.autoUpdate = smAuto;
      st.call('setRenderTarget', rt, face, level);
    }
  }
  function clearChain(st, rt, color, depth, stencil) {
    const tw = twinOf(st, rt);
    const face = st.call('getActiveCubeFace'), level = st.call('getActiveMipmapLevel');
    st.call('clear', color, depth, stencil);
    try { st.call('setRenderTarget', tw, face, level); st.call('clear', color, depth, stencil); }
    finally { st.call('setRenderTarget', rt, face, level); }
  }
  // The chain's last pass onto the screen: the left eye's half from the page's targets, the right
  // eye's half from the twins.
  function renderPostScreen(st, scene, camera) {
    const sw = taintedSwaps(st, scene);
    const sm = st.r.shadowMap, smAuto = sm ? sm.autoUpdate : undefined;
    const fi = frameInfo(st, scene);
    const cp = clearPathFor(st); // a WebGPURenderer's clear ignores the scissor (eyeBegin); null on WebGL
    let fr = null;
    try {
      fr = eyeFrame(fi, 0, fr);
      setEyeViewport(st, 0);
      eyeBegin(st, 0, cp);
      st.call('render', scene, camera);
      setEyeViewport(st, 1);
      eyeBegin(st, 1, cp);
      swapIn(sw);
      if (sm) sm.autoUpdate = false;
      fr = eyeFrame(fi, 1, fr);
      st.call('render', scene, camera);
    } finally {
      eyeEnd(st);
      endFrame(fi, fr);
      swapOut(sw);
      if (sm) sm.autoUpdate = smAuto;
      st.call('setScissorTest', false);
    }
    if (st.chainStereo) st.stats.stereo++; else st.stats.flat++;
    core.drew(st);
  }
  function disposeChain(st) {
    for (const tw of st.twins.values()) { try { tw.dispose(); } catch (e) { /* ignore */ } }
    st.twins.clear(); st.texTwin.clear(); st.chainStereo = false;
  }

  // ------------------------------------------------------------ convergence: the scene's bounds
  // Bounding spheres of what the camera's layers can see (meshes, points, lines, sprites, Spark
  // splats), in world space, for core.estimateSubjectDistance.
  function forEachBounds(scene, cam, cb) {
    let more = true;
    scene.traverseVisible((o) => {
      if (!more) return;
      const splat = isSplatMesh(o);
      if (!splat && !(o.isMesh || o.isPoints || o.isLine || o.isSprite)) return;
      if (cam.layers && o.layers && typeof cam.layers.test === 'function' && !cam.layers.test(o.layers)) return;
      if (splat) { more = splatBounds(o, cam, cb); return; }
      if (isSparkRenderer(o)) return; // Spark's draw quad, not scene content
      let bs = o.boundingSphere || null;
      const g = o.geometry;
      if (!bs && g) {
        if (!g.boundingSphere && typeof g.computeBoundingSphere === 'function') { try { g.computeBoundingSphere(); } catch (e) { /* ignore */ } }
        bs = g.boundingSphere;
      }
      if (!bs || !(bs.radius >= 0) || !isFinite(bs.radius)) return;
      const m = o.matrixWorld.elements, c = bs.center;
      more = cb(xfX(m, c.x, c.y, c.z), xfY(m, c.x, c.y, c.z), xfZ(m, c.x, c.y, c.z), bs.radius * maxScale(m)) !== false;
    });
  }
  const followGeo = new WeakMap();
  function followRead(st, o) {
    const g = o.geometry, mt = o.material, cam = st.mainCam;
    if (!g || !mt || mt.depthTest === false || (cam.layers && o.layers && !cam.layers.test(o.layers))) return null;
    for (let p = o.parent; p; p = p.parent) if (p === cam) return null;
    let bs = g.boundingSphere;
    if (!bs) { if (followGeo.has(g)) return null; followGeo.set(g, 1); try { g.computeBoundingSphere(); bs = g.boundingSphere; } catch (e) { return null; } }
    if (!bs || !(bs.radius > 0) || !isFinite(bs.radius)) return null;
    const m = o.matrixWorld.elements, it = { key: o, x: 0, y: 0, z: 0, r: bs.radius * maxScale(m), skinned: false, name: o.name || '' };
    const B = o.isSkinnedMesh && o.skeleton && o.skeleton.bones;
    if (B && B.length) {
      // where the figure IS: its bones move it, often without the mesh or its bounds moving
      const step = Math.max(1, Math.floor(B.length / 16));
      let n = 0, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < B.length; i += step) {
        if (!B[i]) continue;
        const e = B[i].matrixWorld.elements;
        it.x += e[12]; it.y += e[13]; it.z += e[14]; n++;
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], e[12 + k]); hi[k] = Math.max(hi[k], e[12 + k]); }
      }
      if (!n) return null;
      it.x /= n; it.y /= n; it.z /= n; it.skinned = true;
      it.r = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 || it.r;
    } else { const c = bs.center; it.x = xfX(m, c.x, c.y, c.z); it.y = xfY(m, c.x, c.y, c.z); it.z = xfZ(m, c.x, c.y, c.z); }
    return it;
  }
  const xfX = (m, x, y, z) => m[0] * x + m[4] * y + m[8] * z + m[12];
  const xfY = (m, x, y, z) => m[1] * x + m[5] * y + m[9] * z + m[13];
  const xfZ = (m, x, y, z) => m[2] * x + m[6] * y + m[10] * z + m[14];
  const maxScale = (m) => Math.sqrt(Math.max(m[0] * m[0] + m[1] * m[1] + m[2] * m[2], m[4] * m[4] + m[5] * m[5] + m[6] * m[6], m[8] * m[8] + m[9] * m[9] + m[10] * m[10]));

  // Spark splats (@sparkjsdev/spark 2.x). A SplatMesh is a THREE.Object3D, not a Mesh: no geometry,
  // no bounds, so the walk above never saw it (Spark pages without a lookAt fell back to the
  // default distance). Its splats live in an object-local store (`.splats`: PackedSplats /
  // ExtSplats / PagedSplats) behind getNumSplats() and getSplat(i) (packed, ext: decodes one) or
  // forEachSplat(cb) (every store, a paged LoD world included: decodes them all). Spark's own
  // SplatMesh.getBoundingBox() walks every splat on every call, so the shim takes a sample of
  // <= SPLAT_SAMPLES centres (+ each splat's largest scale) once per splat count and caches it per
  // mesh; matrixWorld is applied per call, so a moved or scaled mesh needs no resample. A paged world
  // that is still streaming changes its count every few frames: it is resampled at most every
  // SPLAT_RESAMPLE_MS, and never more often than 20 x the last sample's cost (<= 5 % of the time).
  //
  // Seen from outside, a splat mesh is ONE sphere (centroid of the centres, 98th-percentile radius:
  // a capture's stray floaters do not inflate it), as PlayCanvas's gsplat AABB is: the camera
  // converges on the middle of the subject. A sphere that holds the camera (a World Labs / Marble
  // room) is no subject, and the core would drop it, so from inside the mesh is fed as its sampled
  // splats in front of the camera (<= SPLAT_POINTS, each a sphere of its own scale), flagged `among`:
  // the core then takes their apparent-size-weighted median depth, the depth of what fills most of
  // the view (never the centroid shortcut, whose r^2 weighting lets a few large, far, dim splats of
  // the room's walls outvote the thing in front of the camera).
  const SPLAT_SAMPLES = 50000, SPLAT_POINTS = 1500, SPLAT_RESAMPLE_MS = 1000;
  const splatCache = new WeakMap(); // SplatMesh -> { src, n, at, cost, pts: Float32Array [x y z r]*, k, cx, cy, cz, r }
  const isSplatMesh = (o) => !!o && !o.isMesh && typeof o.forEachSplat === 'function' && typeof o.getBoundingBox === 'function' && 'numSplats' in o;
  const isSparkRenderer = (o) => typeof o.updateInternal === 'function' && 'orderingTexture' in o;
  function splatCount(o, src) {
    try {
      const n = src && typeof src.getNumSplats === 'function' ? src.getNumSplats() : src && src.numSplats !== undefined ? src.numSplats : o.numSplats;
      return n > 0 && isFinite(n) ? n : 0;
    } catch (e) { return 0; }
  }
  function splatSample(o) {
    const src = o.splats || o.packedSplats || o.extSplats || null, n = splatCount(o, src);
    const c = splatCache.get(o);
    if (!n) return null; // not loaded yet
    if (c && c.src === src && c.n === n) return c.k ? c : null;
    const now = performance.now();
    if (c && c.src === src && now - c.at < Math.max(SPLAT_RESAMPLE_MS, 20 * c.cost)) return c.k ? c : null;
    const step = Math.max(1, Math.ceil(n / SPLAT_SAMPLES));
    const pts = new Float32Array(Math.ceil(n / step) * 4);
    let k = 0;
    const take = (ctr, sc) => {
      if (k >= pts.length || !ctr || !isFinite(ctr.x) || !isFinite(ctr.y) || !isFinite(ctr.z)) return;
      const r = sc ? Math.max(sc.x, sc.y, sc.z) : 0;
      pts[k] = ctr.x; pts[k + 1] = ctr.y; pts[k + 2] = ctr.z; pts[k + 3] = r > 0 && isFinite(r) ? r : 1e-4;
      k += 4;
    };
    const walk = () => o.forEachSplat((i, ctr, sc) => { if (i % step === 0) take(ctr, sc); });
    try {
      if (src && typeof src.getSplat === 'function') for (let i = 0; i < n; i += step) { const s = src.getSplat(i); take(s.center, s.scales); }
      else walk();
    } catch (e) {
      k = 0;
      try { walk(); } catch (e2) { warnOnce('spark-bounds', 'could not read Spark splat centres: convergence falls back', e2); k = 0; }
    }
    const e = { src, n, at: now, cost: performance.now() - now, pts, k: k / 4, cx: 0, cy: 0, cz: 0, r: 0 };
    splatCache.set(o, e);
    if (!e.k) return null;
    for (let i = 0; i < k; i += 4) { e.cx += pts[i]; e.cy += pts[i + 1]; e.cz += pts[i + 2]; }
    e.cx /= e.k; e.cy /= e.k; e.cz /= e.k;
    const d = new Float32Array(e.k);
    for (let i = 0, j = 0; i < k; i += 4, j++) d[j] = Math.hypot(pts[i] - e.cx, pts[i + 1] - e.cy, pts[i + 2] - e.cz) + pts[i + 3];
    d.sort();
    e.r = d[Math.min(e.k - 1, Math.floor(e.k * 0.98))];
    return e;
  }
  function splatBounds(o, cam, cb) {
    const S = splatSample(o);
    if (!S) return true;
    const m = o.matrixWorld.elements, sc = maxScale(m), cw = cam.matrixWorld.elements;
    const wx = xfX(m, S.cx, S.cy, S.cz), wy = xfY(m, S.cx, S.cy, S.cz), wz = xfZ(m, S.cx, S.cy, S.cz), wr = S.r * sc;
    if (Math.hypot(wx - cw[12], wy - cw[13], wz - cw[14]) > wr) return cb(wx, wy, wz, wr) !== false;
    // Inside: the sampled splats ahead of the camera and roughly in view, thinned to SPLAT_POINTS.
    const vm = cam.matrixWorldInverse.elements, p = S.pts;
    const tanV = Math.tan(((cam.fov || 50) * Math.PI) / 360) / (cam.zoom || 1), tanH = tanV * (cam.aspect || 1), near = cam.near || 0;
    const ahead = [];
    for (let i = 0; i < S.k * 4; i += 4) {
      const x = xfX(m, p[i], p[i + 1], p[i + 2]), y = xfY(m, p[i], p[i + 1], p[i + 2]), z = xfZ(m, p[i], p[i + 1], p[i + 2]);
      const vz = -(vm[2] * x + vm[6] * y + vm[10] * z + vm[14]);
      if (!(vz > near)) continue;
      const vx = vm[0] * x + vm[4] * y + vm[8] * z + vm[12], vy = vm[1] * x + vm[5] * y + vm[9] * z + vm[13];
      if (Math.abs(vx) > vz * tanH * 1.2 || Math.abs(vy) > vz * tanV * 1.2) continue;
      ahead.push(i);
    }
    const step = Math.max(1, ahead.length / SPLAT_POINTS);
    for (let j = 0; j < ahead.length; j += step) {
      const i = ahead[Math.floor(j)];
      if (cb(xfX(m, p[i], p[i + 1], p[i + 2]), xfY(m, p[i], p[i + 1], p[i + 2]), xfZ(m, p[i], p[i + 1], p[i + 2]), p[i + 3] * sc, true) === false) return false;
    }
    return true;
  }

  // ------------------------------------------------------------ the core surface (core.coreGlass, v0.8.0)
  // Points spread over the subject's surface BY AREA, per mesh in the mesh's local space (its live
  // matrixWorld is applied by the core, so a turning subject needs no resample). Area weighting is what
  // makes a thin tail / strap / antenna count for little. The STAGE is left out: anything whose bounding
  // sphere holds the camera (a dome, a room, a big floor), shadow catchers, a flat part far larger than
  // the framed subject (a floor, a backdrop), and parts wholly outside the frame at the target.
  // Read once and cached; looked at again at most every CORE_CHECK_MS, and rebuilt when the set of
  // meshes (or their geometry) changed: a model that loads late is picked up.
  // Fallbacks: a mesh whose vertex data cannot be read (freed after upload), a skinned or instanced
  // mesh -> points spread through its bounding box; Spark splats -> their sampled centres.
  const CORE_POINTS = 12000, CORE_TRIS = 24000, CORE_CHECK_MS = 500;
  const coreCache = new WeakMap(); // state -> { at, key, set, empty }
  // A position attribute as a plain xyz Float32Array (its own array when it already is one).
  function positionsOf(pos) {
    if (!pos || !(pos.count >= 3)) return null;
    const arr = pos.array;
    if (arr instanceof Float32Array && pos.itemSize === 3 && !pos.isInterleavedBufferAttribute && !pos.normalized) return arr.length >= 9 ? arr : null;
    const has = arr ? arr.length > 0 : !!(pos.data && pos.data.array && pos.data.array.length);
    if (!has || typeof pos.getX !== 'function') return null;
    const out = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { out[i * 3] = pos.getX(i); out[i * 3 + 1] = pos.getY(i); out[i * 3 + 2] = pos.getZ(i); }
    return out;
  }
  function coreSet(st, s, ref) {
    const scene = st.lastScene, cam = st.mainCam;
    if (!scene || !cam) return null;
    const now = performance.now(), C = coreCache.get(st);
    if (C && now - C.at < CORE_CHECK_MS) return C.set;
    const F = (ref && ref.F) || core.stageFrame(s, ref && ref.d > 0 ? ref.d : 0);
    const found = [];
    let key = '', skipped = 0, other = 0, world = false;
    scene.traverseVisible((o) => {
      const splat = isSplatMesh(o);
      if (!splat && !(o.isMesh || o.isPoints)) return;
      if (isSparkRenderer(o)) return;
      if (cam.layers && o.layers && typeof cam.layers.test === 'function' && !cam.layers.test(o.layers)) return;
      const m = o.matrixWorld.elements, sc = maxScale(m);
      if (splat) {
        const S = splatSample(o);
        if (!S) return;
        const wx = xfX(m, S.cx, S.cy, S.cz), wy = xfY(m, S.cx, S.cy, S.cz), wz = xfZ(m, S.cx, S.cy, S.cz);
        if (Math.hypot(wx - F.px, wy - F.py, wz - F.pz) <= S.r * sc) { skipped++; world = true; return; } // a splat world: no core
        found.push({ o, splat: S }); key += `s${o.id}:${S.n};`;
        return;
      }
      const g = o.geometry, mat = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!g || (mat && (mat.isShadowMaterial || mat.visible === false || (mat.transparent && mat.opacity < 0.05)))) return;
      if (!g.boundingBox && typeof g.computeBoundingBox === 'function') { try { g.computeBoundingBox(); } catch (e) { /* ignore */ } }
      if (!g.boundingSphere && typeof g.computeBoundingSphere === 'function') { try { g.computeBoundingSphere(); } catch (e) { /* ignore */ } }
      const bs = o.boundingSphere || g.boundingSphere, bb = o.boundingBox || g.boundingBox;
      if (!bs || !bb || !(bs.radius > 0) || !isFinite(bs.radius)) return;
      const c = bs.center;
      const sg = core.isStage(xfX(m, c.x, c.y, c.z), xfY(m, c.x, c.y, c.z), xfZ(m, c.x, c.y, c.z), bs.radius * sc, bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z, F);
      if (sg) { skipped++; if (sg === 2 || sg === 4) other++; return; }
      const pos = g.attributes && g.attributes.position;
      found.push({ o, g, pos, bb });
      key += `${o.id}:${g.id}:${pos ? pos.count + '.' + (pos.version || 0) : 0};`;
    });
    const empty = !found.length && !other && !world;   // nothing, or only a floor / a backdrop
    if (C && C.key === key) { C.at = now; C.empty = empty; return C.set; }
    const t0 = performance.now(), cands = [];
    let boxed = 0;
    for (const e of found) {
      const m = e.o.matrixWorld.elements;
      if (e.splat) { cands.push({ m, pts: e.splat.pts, k: e.splat.k, stride: 4 }); continue; }
      const P = e.o.isSkinnedMesh || e.o.isInstancedMesh ? null : positionsOf(e.pos);
      if (e.o.isPoints) { if (P) cands.push({ m, pts: P, k: Math.floor(P.length / 3), stride: 3 }); continue; }
      if (!P) { boxed++; cands.push({ m, min: [e.bb.min.x, e.bb.min.y, e.bb.min.z], max: [e.bb.max.x, e.bb.max.y, e.bb.max.z] }); continue; }
      { const mt = Array.isArray(e.o.material) ? e.o.material[0] : e.o.material; cands.push({ m, P, I: e.g.index && e.g.index.count >= 3 ? e.g.index.array : null, name: `${e.o.name || e.o.type}|${mt ? mt.type + (mt.transparent ? ' transp ' + (+mt.opacity).toFixed(2) : '') + (mt.depthWrite === false ? ' noDepthWrite' : '') : ''}|ro${e.o.renderOrder}` }); }
    }
    const parts = core.sampleSurface(cands, CORE_POINTS, CORE_TRIS);
    const set = parts.length ? { parts, other, note: `${found.length} mesh(es) read${boxed ? `, ${boxed} by bounding box` : ''}, ${skipped} left out as stage (${other} of them other geometry); ${(performance.now() - t0).toFixed(1)} ms` } : null;
    coreCache.set(st, { at: now, key, set, empty });
    return set;
  }

  info(`three.js adapter armed (core v${core.VERSION})`);
  return { observe: onObserve, register: onRegister };
}
