// DisplayXR auto-3D — PlayCanvas adapter. PROTOTYPE, not a product.
//
// A part of the core bundle (build.mjs): `function dxrPlayCanvas(core)`, called by dxrCore with its
// internal API; returns { consider }. Turns an existing PlayCanvas (engine 2.x, WebGL2 or WebGPU) page into
// a woven inline-3D window with no change to the page and WITHOUT the engine's XrManager: the
// page's own camera renders both eyes through the engine's RenderView path — the same recipe
// @displayxr/inline3d's PlayCanvas splat backend uses (js/inline3d-splat-playcanvas.js):
// `camera.camera.xrViews = [RenderView, RenderView]`, each view = the runtime's projection +
// eye pose, viewport = its half of the side-by-side (SBS) backing store, and the camera's
// fov/aspect/near/far from `setXrProperties` so LOD and culling see the frustum the views have.
//
// Finding the app is the SENTINEL's (sentinel.js): `window.pc.app`, `pc.AppBase.getApplication()`,
// `window.app`, and — for ESM bundles with no global — the AppBase constructor's
// `AppBase._applications[canvas.id] = this`, caught through a per-canvas `id` trap. It loads the
// core when it finds an app and hands it over with consider(app, how, ns). Nothing else in the
// engine is reachable from a bare canvas: the tick is a closure, the device is created after the
// constructor and holds no back-pointer, input handlers are bound functions (see README "What the
// PlayCanvas adapter cannot see").
//
// What it stands down on (flat, with the reason on the HUD): several cameras rendering to the
// canvas (a UI camera, picture-in-picture), legacy post effects (camera.postEffects) that read the
// scene depth or sit on a camera with a viewport rect, frame passes that are not ONE CameraFrame, an
// orthographic camera, an app presenting WebXR through app.xr, and — via the core — SDK / WebXR pages.
//
// Legacy post effects (v0.7.9; camera.postEffects, the engine's PostEffectQueue, what PlayCanvas Editor
// apps use): the queue lends the camera its first effect's input target and runs the chain from
// camera.onPostprocessing. Both eyes render side by side into that target (the same xrViews path), and
// the chain runs once per eye over an eye-sized copy, the last effect into the eye's half of the store.
// See "legacy post effects" below and the README.
//
// CameraFrame (v0.6.2, P-W1c; the engine's post chain: scene -> SSAO / TAA / bloom / DOF -> compose):
// the page's FramePassCameraFrame (A) renders eye 0 and a second instance (B, built from A's own
// class, CameraFrame and options; CameraFrame.update() applied to it every frame) renders eye 1,
// each into ITS OWN half-width targets (sceneOptions.resizeSource = the eye size), so TAA history,
// SSAO, bloom and DOF are per eye and the memory is two half-width chains. camera.framePasses =
// [eye 0, eye 1] while converted; between the passes, marker passes (FramePass instances of the
// engine's own base class) switch device.xrCurrentViewIndex (the forward renderer then draws that ONE
// view of xrViews), the views' viewports (eye-target-local for the scene passes, the eye's half of the
// SBS store for the after pass), and the camera's TAA reprojection matrices. Each compose draws into
// its half (RenderPassShaderQuad.viewport / scissor); eye 1's does not clear. See playcanvas-adapter
// "CameraFrame" below and the README.
//
// WebGPU (v0.6.0): the same recipe. The engine's forward loop draws every RenderView of
// camera.xrViews with its own viewport and bind group on both backends; on WebGPU it wraps the passes
// in FramePassMultiView, which falls through to one plain render when device.xrSubImages is empty
// (only the engine's own XRGPUBinding path fills it, and we never touch app.xr). What differs sits
// behind the core's surface (surface.js): the eye projection goes through surface.toClip (the
// engine uses xrViews[i].projMat AS IS, and the runtime's is GL clip z -1..1), the out-cover is a
// copy of the canvas's current texture, the size limit is the device's maxTextureDimension2D. The
// gsplat footprint fix is re-done in WGSL at the device's createShaderModule. The store is resized
// through the same device.setResolution (WebGPU's writes canvas.width / height; the engine's
// frameStart re-creates its back buffer when getCurrentTexture() comes back another size, so
// GPUCanvasContext.configure is never re-called; maxPixelRatio only shapes the page's MONO store, the
// SBS store is sized by the core from the element's device pixels).
function dxrPlayCanvas(core) {
  core.registerEngine('PlayCanvas');
  const { info, warnOnce, desc, realW, realH } = core;
  const DEG = Math.PI / 180;

  const apps = new WeakMap(); // app -> state; null before the device exists, false when not convertible
  const via = new WeakMap();  // app -> how it was found
  let pcNS = null;            // the engine namespace, when the page has one (UMD / editor builds)
  core.meta.playcanvas = { detected: [] };

  // ------------------------------------------------------------ what the sentinel hands over
  const isApp = (a) =>
    !!a && typeof a === 'object' && typeof a.on === 'function' && typeof a.fire === 'function' && !!a.systems &&
    ((typeof a.tick === 'function' && 'graphicsDevice' in a) ||
      // In the constructor (the canvas-id trap) of an older AppBase (2.17.2) neither exists yet: tick
      // and graphicsDevice are set by init(). Newer engines declare both as class fields.
      (typeof a.init === 'function' && typeof a.start === 'function'));

  // ------------------------------------------------------------ convergence target: lookAt
  // GraphNode.prototype.lookAt, wrapped once, records the world point per entity (the core uses it
  // only while the camera still looks at it). Reached from app.root: an app found by the
  // constructor trap has no root yet, so the root assignment a few statements later is caught with
  // a one-shot accessor on the instance — early enough for a page's setup-time camera.lookAt().
  const lookAts = new WeakMap(); // entity -> { x, y, z }
  const hookedProtos = new WeakSet();
  function hookLookAt(node) {
    let p = node && Object.getPrototypeOf(node);
    while (p && !Object.prototype.hasOwnProperty.call(p, 'lookAt')) p = Object.getPrototypeOf(p);
    if (!p || hookedProtos.has(p) || typeof p.lookAt !== 'function') return;
    hookedProtos.add(p);
    const orig = p.lookAt;
    try {
      p.lookAt = function (x, y, z) {
        const v = x && typeof x === 'object' ? x : null;
        const t = v ? { x: v.x, y: v.y, z: v.z } : { x, y, z };
        if (isFinite(t.x) && isFinite(t.y) && isFinite(t.z)) lookAts.set(this, t);
        return orig.apply(this, arguments);
      };
    } catch (e) { warnOnce('pc-lookat', 'could not watch entity.lookAt — convergence falls back to the estimator', e); }
  }
  function hookRoot(app) {
    if (app.root) { hookLookAt(app.root); return; }
    try {
      Object.defineProperty(app, 'root', {
        configurable: true, enumerable: true,
        get() { return undefined; },
        set(v) {
          Object.defineProperty(app, 'root', { value: v, writable: true, enumerable: true, configurable: true });
          if (v) hookLookAt(v);
        },
      });
    } catch (e) { /* the engine's own field: fine, lookAt calls before the first frame are missed */ }
  }
  // Orbit scripts on the camera entity: orbit-camera.js (`pivotPoint`) and the engine's ESM
  // CameraControls (`focusPoint`). Only those two names, read only on the camera's own scripts.
  const TARGET_FIELDS = [['pivotPoint', 'orbit-camera pivotPoint'], ['focusPoint', 'CameraControls focusPoint']];

  // Called by the sentinel with each app it finds, and the engine namespace when the page has one.
  function consider(app, how, ns) {
    if (core.retired) return; // stood down for good: no app is taken on after that
    if (!pcNS && ns && typeof ns === 'object' && (ns.AppBase || ns.Application)) pcNS = ns;
    if (!isApp(app) || apps.has(app)) return;
    apps.set(app, null);
    hookRoot(app);
    via.set(app, how);
    core.meta.playcanvas.detected.push(how);
    info('PlayCanvas app found via', how);
    // Our handlers go on at once — the constructor trap fires before init(), before the device.
    app.on('postrender', () => onPostRender(app));
    app.on('prerender', () => onPreRender(app));
    app.on('destroy', () => { const st = apps.get(app); if (st && (st.active || st.pending || st.armed)) core.stand(st, 'the page destroyed the app'); });
  }

  // ------------------------------------------------------------ per-app state
  function stateFor(app) {
    let st = apps.get(app);
    if (st !== null && st !== undefined) return st || null; // false = seen and not convertible
    const dev = app.graphicsDevice;
    if (!dev || !app.root) return null; // still in the constructor / init
    const canvas = dev.canvas;
    if (!(canvas instanceof HTMLCanvasElement)) { warnOnce('pc-offscreen', 'PlayCanvas on an OffscreenCanvas — not supported, left 2D'); apps.set(app, false); return null; }
    st = core.newState('PlayCanvas', canvas, ad);
    Object.assign(st, {
      app, dev, depth: 0, cam: null, views: null, rvKind: null, frustumKey: '',
      L: { w: realW(canvas), h: realH(canvas), pr: 1 }, // what the PAGE believes: its mono store, in pixels
      frame: { drew: false }, footprint: { patched: 0, seen: 0 },
    });
    apps.set(app, st);
    wrapDevice(st);
    info(`PlayCanvas app on ${desc(canvas)} (${dev.isWebGPU ? 'WebGPU' : 'WebGL2'}, found via ${via.get(app)})`);
    return st;
  }

  // The engine sizes the canvas through device.setResolution (resizeCanvas / updateCanvasSize with
  // RESOLUTION_AUTO call it, every frame when the store differs from the element). While converted
  // it records what the page asked for and applies the SBS size instead. canvas.width itself is NOT
  // virtualised here: the engine reads it internally (device.width, the back-buffer resize check,
  // resizeCanvas's own compare), so it must report the real store. Since P0.2 the eye is sized from the
  // element's device pixels (core realSizeFor), so the SBS store is up to 2 × the mono store (3072
  // cap): page code that reads canvas.width directly sees the SBS width while converted. The engine's
  // own getters (device.width / clientRect) are what PlayCanvas apps use, and they see the store.
  function wrapDevice(st) {
    const dev = st.dev;
    const orig = dev.setResolution;
    // WebGPU: what the engine has encoded so far for this frame is submitted first. We resize from
    // postrender (the flip, the stand-down), i.e. mid-frame: the canvas's current texture, which this
    // frame's passes draw into, is destroyed by the canvas resize, and the engine's own submit at
    // frameEnd then failed validation ("Destroyed texture [D3DImageBacking_…WebGPUSwapBufferProvider]
    // used in a submit", at every conversion: #319). Submitted before the resize, the work is valid.
    st.setRes = (w, h) => {
      if (dev.isWebGPU && typeof dev.submit === 'function' && (realW(st.canvas) !== w || realH(st.canvas) !== h)) {
        try { dev.submit(); } catch (e) { warnOnce('pc-gpu-submit', 'could not submit the frame before a resize', e); }
      }
      st.depth++; try { orig.call(dev, w, h); } finally { st.depth--; }
    };
    dev.setResolution = function (w, h) {
      if (!st.active || st.depth > 0) { if (!st.active) { st.L.w = w; st.L.h = h; } return orig.call(dev, w, h); }
      st.L.w = w; st.L.h = h;
      if (applyRealSize(st)) st.app.renderNextFrame = true;
    };
    // The non-square-pixel footprint fix for gaussian splats (inline3d-splat-playcanvas.js
    // patchGsplatFootprint): an SBS eye is half-width over a full-height frustum, and the engine's
    // gsplatCornerVS derives ONE focal length from the viewport width. Applied at the GL boundary
    // because ShaderChunks is not reachable from an ESM app; square pixels are unchanged by it.
    // WebGPU: the same fix in WGSL, at the device's createShaderModule (patchGsplatFootprintWgsl).
    // Engines from 2.23 derive the footprint from a per-axis focal themselves (`vec2 focal`, J1.x / J1.y):
    // counted as footprint.native, left as is. core.T.pcFootprint === false (TEST ONLY, A/B) still counts.
    if (dev.isWebGPU) { wrapWgsl(st); return; }
    const gl = dev.gl;
    if (gl && typeof gl.shaderSource === 'function' && !dev.isWebGPU) {
      const ss = gl.shaderSource;
      gl.shaderSource = function (sh, src) {
        if (typeof src === 'string' && src.indexOf('J2') >= 0 && /vec2\s+J2\s*=/.test(src)) {
          st.footprint.seen++;
          if (nativeFootprint(src)) st.footprint.native = (st.footprint.native || 0) + 1;
          else if (core.T.pcFootprint !== false) {
            const p = patchGsplatFootprint(src);
            if (p.ok) { st.footprint.patched++; src = p.src; }
          }
        }
        return ss.call(this, sh, src);
      };
    }
  }
  // The engine compiles every WGSL module through `device.wgpu.createShaderModule({ code })` (its
  // WebgpuShader.createShaderModule): the per-instance method is wrapped once. A device restored after a
  // loss is a new GPUDevice, not wrapped: its splats keep the engine's single focal (half-height in
  // the eyes) until the page reloads.
  function wrapWgsl(st) {
    const w = st.dev.wgpu;
    if (!w || typeof w.createShaderModule !== 'function') return;
    const csm = w.createShaderModule;
    w.createShaderModule = function (desc) {
      const code = desc && desc.code;
      if (typeof code === 'string' && code.indexOf('J2') >= 0 && /let\s+J2\s*=/.test(code)) {
        st.footprint.seen++;
        if (nativeFootprint(code)) st.footprint.native = (st.footprint.native || 0) + 1;
        else if (core.T.pcFootprint !== false) {
          const p = patchGsplatFootprintWgsl(code);
          if (p.ok) { st.footprint.patched++; desc = { ...desc, code: p.src }; }
        }
      }
      return csm.call(this, desc);
    };
  }
  function applyRealSize(st) {
    const R = core.realSizeFor(st);
    st.R = R;
    if (realW(st.canvas) === R.W && realH(st.canvas) === R.H) return false;
    st.stats.resizes++;
    st.setRes(R.W, R.H);
    return true;
  }

  // ------------------------------------------------------------ the camera
  // The ONE enabled camera that renders to the canvas, or why there is not exactly one. cf: the
  // camera's FramePassCameraFrame when it renders through a CameraFrame (the page's own, also while
  // our per-eye pair stands in for it), else null.
  function pickCamera(app, st) {
    const list = (app.systems.camera && app.systems.camera.cameras) || [];
    const cams = list.filter((c) => c && c.enabled && c.entity && c.entity.enabled && (!c.renderTarget || queueOf(c)));
    if (!cams.length) return { why: 'no enabled camera renders to the canvas' };
    if (cams.length > 1) return { why: `${cams.length} cameras render to the canvas (UI / multi-view) — not split in this prototype`, flat: true };
    const c = cams[0];
    // The per-eye path is the engine's Camera.xrViews (an accessor on its Camera since 2.20): an older
    // engine draws XR views only from its own XrManager session, so it is left 2D, with the reason.
    if (!c.camera || !('xrViews' in c.camera)) return { why: 'this PlayCanvas engine has no Camera.xrViews (added in 2.20) — left 2D', flat: true };
    if (c.projection === 1) return { why: 'the camera is orthographic', flat: true };
    const pe = queueOf(c);
    const noPe = pe && postEffectsBlocker(st, c, pe);
    if (noPe) return { why: noPe, flat: true };
    const fp = getFP(c);
    let cf = null;
    if (fp && fp.length) {
      if (pe) return { why: 'post effects and frame passes on the same camera — not split', flat: true };
      if (st && st.cf && fp === st.cf.list) cf = st.cf.A;
      else if (fp.length === 1 && isCameraFramePass(fp[0])) cf = core.T.pcCameraFrame === false ? null : fp[0]; // false: TEST ONLY, unsplit
      else return { why: 'frame passes on the camera that are not one CameraFrame — not split', flat: true };
    }
    return { cam: c, cf, pe: pe && core.T.pcPostEffects !== 'unsplit' ? pe : null }; // 'unsplit': TEST ONLY (A/B)
  }
  // The page camera's OWN numbers (the public getters answer the XR properties while xrViews is set).
  function pageCam(st) {
    const c = st.cam.camera;
    const fov = c._fov !== undefined ? c._fov : c.fov;
    const hfov = c._horizontalFov !== undefined ? c._horizontalFov : c.horizontalFov;
    const near = c._nearClip !== undefined ? c._nearClip : c.nearClip;
    const far = c._farClip !== undefined ? c._farClip : c.farClip;
    const aspect = st.L.w / (st.L.h || 1);
    const vfov = hfov ? 2 * Math.atan(Math.tan((fov * DEG) / 2) / aspect) : fov * DEG;
    return { vfov, near, far, aspect };
  }

  function qualify(st) {
    const app = st.app;
    if (app.xr && app.xr.active) return 'the app is presenting WebXR';
    const pick = pickCamera(app, st);
    if (!pick.cam) return pick.flat ? flatWhy(st, pick.why) : pick.why;
    st.qualifyCam = pick.cam;
    const where = core.canvasPlacement(st.canvas);
    if (where) return where;
    if (!(st.L.w > 0 && st.L.h > 0)) return 'canvas has no size yet';
    if (core.T.pcNeeds3D !== false && !has3D(st, pick.cam)) return flatWhy(st, NOTHING_3D); // false: TEST ONLY
    return core.cssEffect(st.canvas);
  }

  // ------------------------------------------------------------ the adapter hooks the core calls
  const ad = {
    label: (st) => `PlayCanvas ${pcNS && pcNS.version ? pcNS.version : '2.x'}, ${via.get(st.app)}`,
    unqualified(st) {
      // A flat reason is logged once, when it starts; any other answer ends it (so it logs again if it
      // comes back), but the same flat reason on every activation attempt stays quiet.
      const why = qualify(st);
      if (why !== st.flatReason) st.flatReason = null;
      return why;
    },
    hasCamera: (st) => !!st.cam,
    depthRange(st) { const p = pageCam(st); return { near: p.near, far: p.far }; },
    rigFov: (st) => pageCam(st).vfov,
    sampler(st) {
      if (!st.cam) return null;
      const p = pageCam(st);
      return {
        cameraPose: st.cam.entity.getWorldTransform().data,
        verticalFov: p.vfov, aspect: p.aspect, near: p.near, far: p.far,
        forEachBounds: (cb) => forEachBounds(st, cb),
      };
    },
    coreSet: (st, s, ref) => coreSet(st, s, ref),
    sceneEmpty: (st) => { const C = coreCache.get(st); return !!(C && C.empty); },
    nearSet: (st) => nearSet(st),
    fakeViewParams(st) { const p = pageCam(st); return { near: p.near, far: p.far, t: p.near * Math.tan(p.vfov / 2), aspect: p.aspect }; },
    beforeActive(st) {
      // The canvas still holds the page's mono store here: a page that sizes it by writing
      // canvas.width / height itself (supersplat-viewer: resizeCanvas on 'framerender', never
      // device.setResolution) never told setResolution, so its size is taken from the canvas.
      st.L.w = realW(st.canvas); st.L.h = realH(st.canvas);
    },
    afterActive(st) {
      st.cam = st.qualifyCam;
      trapCanvasSize(st);
      applyRealSize(st);
      bindViews(st);
      const pick = pickCamera(st.app, st);
      syncCameraFrame(st, pick.cf || null);
      syncPostEffects(st, pick.pe || null);
    },
    firstDraw(st) { st.app.renderNextFrame = true; },
    redraw(st) {
      // Redraw every frame (woven-canvas rules): a render-on-demand app (autoRender false) is asked
      // for a frame every session frame; one that drew nothing since the last one counts as a replay.
      if (!st.frame.drew) st.stats.replays++;
      st.frame.drew = false;
      st.app.renderNextFrame = true;
    },
    restore(st, wasLive) {
      uninstallCameraFrame(st);
      uninstallPostEffects(st);
      restoreShadows(st);
      if (st.cam && st.cam.camera) { try { st.cam.camera.xrViews = null; } catch (e) { /* ignore */ } }
      st.cam = null; st.views = null; st.frustumKey = '';
      if (wasLive) {
        try { if (realW(st.canvas) !== st.L.w || realH(st.canvas) !== st.L.h) st.setRes(st.L.w, st.L.h); } catch (e) { /* ignore */ }
        st.app.renderNextFrame = true; // the mono frame: drawn on the engine's next tick, reported from postrender
      }
      untrapCanvasSize(st);
      return false;
    },
    wake(st) { st.app.renderNextFrame = true; }, // re-enabled: one frame, whose postrender considers activation
    // redraw() only ASKS for a frame; the engine draws it on its own tick. So the out-cover is taken
    // from postrender (onPostRender -> core.takeOutCover), right after that draw, not by the core
    // after redraw() — the drawing buffer is not preserved past the task that drew it.
    coverAfterDraw: true,
    // WebGL2: the context. WebGPU: the device + the canvas context, read live (a device restored after
    // a loss replaces both); flush = the engine's own submit, so a read in postrender (before the
    // engine's frameEnd) sees this frame; alphaMode from the engine's canvas configuration.
    surface(st) {
      const d = st.dev;
      if (!d) return null;
      if (d.isWebGPU) {
        if (!d.wgpu || !d.gpuContext) return null;
        return core.surfaces.gpu({
          get device() { return d.wgpu; }, get context() { return d.gpuContext; },
          flush: () => { if (typeof d.submit === 'function') d.submit(); },
          get alphaMode() { return d.canvasConfig ? d.canvasConfig.alphaMode : 'opaque'; },
        });
      }
      return d.gl ? core.surfaces.gl(d.gl) : null;
    },
    target(st) {
      const e = st.cam && st.cam.entity;
      if (!e) return null;
      const list = e.script && (e.script.scripts || e.script._scripts);
      if (Array.isArray(list)) {
        for (const sc of list) {
          if (!sc || sc.enabled === false) continue;
          for (const [f, via] of TARGET_FIELDS) {
            if (!(f in sc)) continue;
            let p = null;
            try { p = sc[f]; } catch (err) { p = null; }
            if (p && isFinite(p.x) && isFinite(p.y) && isFinite(p.z)) return { x: p.x, y: p.y, z: p.z, via };
          }
        }
      }
      const l = lookAts.get(e);
      return l ? { x: l.x, y: l.y, z: l.z, via: 'entity.lookAt' } : null;
    },
    // First-person / fly scripts on the camera entity (the open-scene walk signal, v0.7.12): a script
    // whose registered name reads as one (fly-camera, first-person-camera, fps-controller, walk...).
    walkControls(st) {
      const e = st.cam && st.cam.entity;
      const list = e && e.script && (e.script.scripts || e.script._scripts);
      if (!Array.isArray(list)) return null;
      for (const sc of list) {
        if (!sc || sc.enabled === false) continue;
        let name = '';
        try { name = (sc.__scriptType && sc.__scriptType.__name) || (sc.constructor && (sc.constructor.__name || sc.constructor.scriptName)) || ''; } catch (err) { name = ''; }
        if (/fly|first.?person|fps|walk|free.?cam/i.test(name)) return `script '${name}' on the camera`;
      }
      return null;
    },
    flipIdle(st) { st.app.renderNextFrame = true; }, // flips on the postrender of that frame
    describe: (st) => ({
      page: { w: st.L.w, h: st.L.h, pr: 1 },
      extra: {
        detection: via.get(st.app), renderView: st.rvKind, camera: st.cam ? st.cam.entity.name : null,
        footprint: { ...st.footprint }, device: st.dev.isWebGPU ? 'webgpu' : 'webgl2', autoRender: st.app.autoRender,
        surface: st.surf ? st.surf.kind : null, outCoverVia: st.outCoverVia || null,
        eyeProj0: st.views && st.views[0] ? Array.from(st.views[0].projMat.data) : null, // what the engine draws eye 0 with
        cameraFrame: describeCameraFrame(st), postEffects: describePostEffects(st), pageSizeWrites: st.pageSizeWrites || 0,
      },
    }),
  };
  // A camera whose layers hold nothing but screen-space UI (a 2D menu, a HUD-only page, a loading
  // screen) has no depth to show: converting it only duplicates the picture at half the horizontal
  // resolution (playcanvas.com/examples user-interface/*: 'halves identical'). Stays 2D with the
  // reason, re-checked on every activation attempt, so 3D content that arrives later converts.
  // Looked for: any visible mesh instance in the camera's enabled layers that is not a screen-space
  // element's, an enabled gsplat component, or immediate-mode lines.
  const NOTHING_3D = 'nothing 3D for the camera to render (screen-space UI only)';
  function has3D(st, cam) {
    const app = st.app, comp = app.scene && app.scene.layers;
    if (!comp || typeof comp.getLayerById !== 'function' || !Array.isArray(cam.layers)) return true; // unknown shape: do not block
    for (const id of cam.layers) {
      const layer = comp.getLayerById(id);
      if (!layer || layer.enabled === false) continue;
      let mis = layer.meshInstances;
      if (!mis) mis = [...(layer.opaqueMeshInstances || []), ...(layer.transparentMeshInstances || [])];
      for (const mi of mis) {
        if (!mi || mi.visible === false) continue;
        if (isMiniStats(mi)) continue; // the engine's stats overlay: screen-space, wherever it is added
        // An element's image / text draws from a node of its own, a child of the element's entity.
        let n = mi.node, el = null;
        for (let k = 0; n && k < 3 && !el; k++, n = n.parent) el = n.element || null;
        if (el && typeof el._isScreenSpace === 'function' && el._isScreenSpace()) continue;
        return true;
      }
    }
    try { for (const g of app.root.findComponents('gsplat')) if (g.enabled && g.entity.enabled) return true; } catch (e) { return true; }
    // Immediate-mode drawing (app.drawLine / drawLines / drawWireSphere, debug/wire-shapes): its mesh
    // instances join the layers only while the frame renders; the batches it has made are kept.
    const im = app.scene.immediate;
    if (im && ((im.allBatches && im.allBatches.size > 0) || (im.batchesMap && im.batchesMap.size > 0))) return true;
    return false;
  }
  // MiniStats (extras/mini-stats) draws one clip-space quad batch through a mesh instance of its own,
  // named so by every 2.x engine: added to the UI layer (2.21+) or drawn as an immediate mesh (<= 2.20).
  const isMiniStats = (mi) => !!(mi && mi.node && mi.node.name === 'MiniStatsMesh');
  function flatWhy(st, why) {
    if (st.flatReason !== why) { st.flatReason = why; info('PlayCanvas canvas stays 2D:', why); core.notify(); }
    return why;
  }

  // ------------------------------------------------------------ frame hooks
  function onPostRender(app) {
    const st = stateFor(app);
    if (!st) return;
    st.frame.drew = true;
    if (st.active) { core.drew(st); if (st.outCoverDue) core.takeOutCover(st); return; } // the flat pair was just drawn
    if (st.releasing) { core.monoDrawn(st); return; } // the mono frame after a staged stand-down
    if (st.armed) {
      const pick = pickCamera(app, st);
      if (!pick.cam) { core.stand(st, pick.why); if (pick.flat) flatWhy(st, pick.why); return; }
      st.qualifyCam = pick.cam;
      core.flip(st); // this task just drew the mono frame: it is the cover
      return;
    }
    core.considerActivation(st);
  }
  function onPreRender(app) {
    const st = stateFor(app); // created here at the latest: before the first frame compiles any shader
    if (!st || !st.active) return;
    const pick = pickCamera(app, st);
    if (pick.cam !== st.cam) {
      const why = pick.cam ? 'the page switched cameras' : pick.why;
      core.stand(st, why, { staged: true }); // this frame now renders mono; the layer goes after it
      if (pick.flat) flatWhy(st, pick.why);
      st.nextTry = core.now() + 1000;
      return;
    }
    syncCameraFrame(st, pick.cf || null); // the page may switch its CameraFrame on or off, or rebuild it
    syncPostEffects(st, pick.pe || null); // or add / remove a legacy post effect, or switch its queue on or off
    updateViews(st);
  }

  // ------------------------------------------------------------ the per-eye path
  // RenderView from the engine namespace when there is one, else an exact copy of the engine's
  // class (src/scene/render-view.js, MIT) built on the engine's OWN Mat4 / Vec4, reached from
  // live instances — an ESM app gives us no namespace.
  function makeViews(st) {
    if (pcNS && typeof pcNS.RenderView === 'function') { st.rvKind = 'engine'; return [new pcNS.RenderView(), new pcNS.RenderView()]; }
    const M4 = st.app.root.getWorldTransform().constructor;
    const V4 = st.cam.rect.constructor;
    const nm = st.app.root._normalMatrix;
    const M3 = nm && typeof nm.setFromMat4 === 'function' ? nm.constructor : null;
    const mat3 = () => (M3 ? new M3() : {
      data: new Float32Array(9),
      setFromMat4(m) { const s = m.data, d = this.data; d[0] = s[0]; d[1] = s[1]; d[2] = s[2]; d[3] = s[4]; d[4] = s[5]; d[5] = s[6]; d[6] = s[8]; d[7] = s[9]; d[8] = s[10]; return this; },
    });
    class RenderView {
      constructor() {
        this._positionData = new Float32Array(3); this._viewport = new V4(); this._projMat = new M4();
        this._projViewOffMat = new M4(); this._viewMat = new M4(); this._viewOffMat = new M4();
        this._viewMat3 = mat3(); this._viewInvMat = new M4(); this._viewInvOffMat = new M4();
      }
      get viewport() { return this._viewport; }
      get projMat() { return this._projMat; }
      get projViewOffMat() { return this._projViewOffMat; }
      get viewOffMat() { return this._viewOffMat; }
      get viewInvOffMat() { return this._viewInvOffMat; }
      get viewMat3() { return this._viewMat3; }
      get positionData() { return this._positionData; }
      setView(projMat, viewInvMat, viewMat) {
        this._projMat.set(projMat); this._viewInvMat.set(viewInvMat);
        if (viewMat) this._viewMat.set(viewMat); else this._viewMat.copy(this._viewInvMat).invert();
      }
      setViewport(x, y, w, h) { this._viewport.set(x, y, w, h); }
      updateTransforms(parent) {
        if (parent) { this._viewInvOffMat.mul2(parent, this._viewInvMat); this._viewOffMat.copy(this._viewInvOffMat).invert(); }
        else { this._viewInvOffMat.copy(this._viewInvMat); this._viewOffMat.copy(this._viewMat); }
        this._viewMat3.setFromMat4(this._viewOffMat);
        this._projViewOffMat.mul2(this._projMat, this._viewOffMat);
        this._positionData[0] = this._viewInvOffMat.data[12]; this._positionData[1] = this._viewInvOffMat.data[13]; this._positionData[2] = this._viewInvOffMat.data[14];
      }
    }
    st.rvKind = 'clone';
    return [new RenderView(), new RenderView()];
  }
  function bindViews(st) {
    st.views = makeViews(st);
    st.frustumKey = '';
    st.flatProj = new Float64Array(16);
    st.eyeInv = [new Float64Array(16), new Float64Array(16)];
    st.clipProj = [new Float64Array(16), new Float64Array(16)]; // WebGPU: the eye projections in clip z 0..1
    updateViews(st); // before the first draw: never a frame with an unset view
    st.cam.camera.xrViews = st.views.slice();
    hookSky(st);
  }
  // THE BACKDROP (core.backdropShift, v0.9.3): an infinite skybox is at infinity, the viewer's whole IPD behind an
  // object on the glass. The engine draws the sky with its own projection uniform (matrix_projectionSkybox), set per
  // view from the view's projMat (Renderer.setupViewUniforms, or inline in older 2.x): that one value is replaced,
  // for our views only, by projection x a small rotation, the angles a wall a little behind the glass is seen at.
  // The scene's own projection and view are untouched. A sky drawn as a mesh (dome / box) is a real place: left alone.
  const skyHooked = new WeakSet();
  let skySt = null;
  function hookSky(st) {
    skySt = st;
    const rd = st.app && st.app.renderer, id = rd && rd.projSkyboxId;
    if (!id || typeof id.setValue !== 'function' || skyHooked.has(id)) return;
    skyHooked.add(id);
    const orig = id.setValue;
    id.setValue = function (v) {
      try { const m = skyProj(v); if (m) v = m; } catch (e) { /* the engine's own value */ }
      return orig.call(this, v);
    };
  }
  function skyProj(v) {
    const st = skySt;
    if (!st || !st.active || !st.views || !st.haveViews || !st.app) return null;
    const i = st.views[0] && st.views[0].projMat.data === v ? 0 : st.views[1] && st.views[1].projMat.data === v ? 1 : -1;
    if (i < 0) return null;
    const sky = st.app.scene && st.app.scene.sky;
    if (sky && sky.type && sky.type !== 'infinite') return null;
    const a = core.backdropShift(st, i);
    if (!a) return null;
    // R = Ry(a0) x Rx(a1), column-major; out = P x R
    const cy = Math.cos(a[0]), sy = Math.sin(a[0]), cx = Math.cos(a[1]), sx = Math.sin(a[1]);
    const R = st.skyR || (st.skyR = new Float32Array(16));
    R[0] = cy; R[1] = 0; R[2] = -sy; R[3] = 0;
    R[4] = sy * sx; R[5] = cx; R[6] = cy * sx; R[7] = 0;
    R[8] = sy * cx; R[9] = -sx; R[10] = cy * cx; R[11] = 0;
    R[12] = 0; R[13] = 0; R[14] = 0; R[15] = 1;
    const o = st.skyP || (st.skyP = [new Float32Array(16), new Float32Array(16)]);
    mul4(v, R, o[i]);
    return o[i];
  }
  // Each render: the eyes from THIS frame's camera (prerender runs after the page's update, before
  // the engine syncs the hierarchy). A RenderView's pose is composed with the camera node's PARENT
  // (Camera.updateViewTransforms), so the attach pattern eye = camera world × view.transform is
  // RenderView pose = camera LOCAL × view.transform.
  // In the display rig the pose also carries the rig's pivot offset (core.pivotOffset), taken in the
  // camera's own axes from its WORLD transform: world × offset × view = parent × local × offset × view.
  function updateViews(st) {
    const R = st.R, local = st.cam.entity.getLocalTransform().data;
    // The engine draws xrViews with projMat AS IS; on WebGPU its clip z is 0..1, the runtime's is GL's
    // -1..1 (surface.toClip). frustumFromProjection below keeps reading the GL matrix.
    const sf = core.surfaceOf(st);
    const clip = sf && sf.kind === 'webgpu' && core.T.gpuDepthRange !== false ? sf : null;
    let P0;
    if (st.haveViews) {
      const world = st.cam.entity.getWorldTransform().data;
      for (let i = 0; i < 2; i++) {
        const pose = core.eyePose(st, i, world);
        mul4(local, pose, st.eyeInv[i]);
        if (i === 0) st.eyeAt = [0, 1, 2].map((k) => world[k] * pose[12] + world[4 + k] * pose[13] + world[8 + k] * pose[14] + world[12 + k]); // diagnostics (dev state(): eyeAt)
        st.views[i].setView(clip ? clip.toClip(st.V[i].proj, st.clipProj[i]) : st.V[i].proj, st.eyeInv[i]);
        st.views[i].setViewport(i * R.eyeW, 0, R.eyeW, R.eyeH);
      }
      P0 = st.V[0].proj;
      st.stats.stereo++;
    } else {
      // No eyes yet: the page's own frustum, flat into both halves — never a blank tile.
      const p = pageCam(st);
      perspective(p.vfov, p.aspect, p.near, p.far, st.flatProj);
      const fp = clip ? clip.toClip(st.flatProj, st.clipProj[0]) : st.flatProj;
      for (let i = 0; i < 2; i++) {
        st.views[i].setView(fp, local);
        st.views[i].setViewport(i * R.eyeW, 0, R.eyeW, R.eyeH);
      }
      P0 = st.flatProj;
      st.stats.flat++;
      if (st.stats.twoView > 0) st.stats.flatAfterEyes++;
    }
    // LOD and culling read camera.fov/aspect/near/far, which under xrViews come from the XR
    // properties — the frustum the views actually have, as XrManager does it.
    const f = frustumFromProjection(P0);
    const key = `${f.fov.toFixed(4)}|${f.aspectRatio.toFixed(4)}|${f.nearClip}|${f.farClip}`;
    if (key !== st.frustumKey) { st.frustumKey = key; st.cam.camera.setXrProperties({ ...f, horizontalFov: false }); }
    if (st.cf) cameraFrameJitter(st);
    offsetShadows(st);
  }

  // ------------------------------------------------------------ legacy post effects (v0.7.9)
  // camera.postEffects is the engine's PostEffectQueue (framework/components/camera/post-effect-queue.js).
  // Enabled, it sets camera.renderTarget = its first effect's input target (canvas-sized, with depth,
  // MSAA as the device's; `<camera>-posteffect-0`), keeps the page's own target as
  // destinationRenderTarget (null = the canvas), and sets camera.onPostprocessing, which the forward
  // renderer runs as a frame pass after the last layer before camera.disablePostEffectsLayer (UI by
  // default): effects[j].render(input j, input j+1 | destination, the camera's rect for the last one).
  // The layers from that one on draw straight to the canvas.
  // Under xrViews the scene passes already draw both views side by side into that target (it follows
  // the store: the queue resizes on the device's 'resizecanvas'), so the scene colour / depth grabs and
  // screen_size stay in ONE layout, as on the plain path. What must be per eye is the chain: one chain
  // over the pair blurs across the seam and centres vignettes / tilt-shift on the pair. So while
  // converted camera.onPostprocessing is ours: per eye, the eye's half of the queue's input target is
  // copied into an eye-sized target (WebGL2: a framebuffer blit from the target's resolved colour;
  // WebGPU: a texture copy on the frame's command encoder, from the target's resolve texture), then
  // the page's effects run over eye-sized targets of ours (one per effect, the formats the queue
  // chose, shared by the two eyes), and the last one draws into the eye's half of the canvas through
  // the `rect` argument the engine itself passes for a camera rect. The effects are the page's own objects: their settings are read live, and their
  // internal targets (a bloom's half-size pair) are sized from the input they are given, the eye's.
  // Not split (2D, with the reason): an effect that reads the scene depth (needsDepthBuffer: SSAO,
  // bokeh, edge outline; the depth map is the pair's), a camera with a viewport rect, a queue that
  // renders into a page target. (WebGPU: the engine wraps the camera's passes in FramePassMultiView,
  // which with no XR sub-images runs them once, the post-processing pass included; its debug build
  // warns that per-camera postprocessing is not supported in WebGPU stereo XR, which is about ITS
  // multiview loop, not this path.) An effect that ignores `rect` draws over the whole store; none of
  // the engine's posteffect-* scripts does. A chain that throws falls back to the page's own chain for
  // that frame and the canvas goes back to 2D on the next one.
  function queueOf(c) {
    const q = c && c.postEffects;
    if (!q || !q.enabled || !Array.isArray(q.effects) || !q.effects.length) return null;
    const e0 = q.effects[0];
    return e0 && e0.inputTarget && c.renderTarget === e0.inputTarget && !q.destinationRenderTarget ? q : null;
  }
  function postEffectsBlocker(st, c, q) {
    if (core.T.pcPostEffects === false) return 'post effects on the camera — per-eye split switched off'; // TEST ONLY
    if (st && st.peFailed) return 'the camera\'s post effects could not be run per eye';
    const r = c.rect;
    if (r && (r.x !== 0 || r.y !== 0 || r.z !== 1 || r.w !== 1)) return 'post effects on a camera with a viewport rect — not split';
    for (const e of q.effects) {
      const fx = e && e.effect;
      if (!fx || typeof fx.render !== 'function' || !e.inputTarget || !e.inputTarget.colorBuffer) return 'a post effect of an unknown shape on the camera — not split';
      if (fx.needsDepthBuffer) return 'a post effect that reads the scene depth on the camera — not split per eye';
    }
    const dev = st && st.dev;
    if (dev && !dev.isWebGPU && !(dev.gl && typeof dev.gl.blitFramebuffer === 'function')) return 'post effects on the camera — no framebuffer blit on this device';
    return null;
  }
  function syncPostEffects(st, q) {
    let P = st.pe;
    if (P && P.queue !== q) { uninstallPostEffects(st); P = null; }
    if (!q) return;
    const cam = st.cam;
    if (!P) {
      P = st.pe = { queue: q, cam, orig: null, fn: null, eye: [], rect: null, frames: 0, mono: 0, names: '' };
      P.fn = function () {
        if (st.pe === P && st.active && st.views && perEyeEffects(st, P)) return undefined;
        P.mono++;
        return typeof P.orig === 'function' ? P.orig.apply(this, arguments) : undefined;
      };
    }
    // queue.enable() sets its own closure again (the page switched the queue off and on).
    if (cam.onPostprocessing !== P.fn) { P.orig = cam.onPostprocessing; cam.onPostprocessing = P.fn; }
    const names = q.effects.map((e) => e.name || '?').join(', ');
    if (names !== P.names) { P.names = names; info(`legacy post effects run per eye: ${names}`); }
    // The queue follows the store on the device's resize event; a page that sized the canvas itself
    // never fired it.
    const src = q.effects[0].inputTarget, dev = st.dev;
    if (st.R && (src.width !== st.R.W || src.height !== st.R.H) && dev.width === st.R.W && dev.height === st.R.H && typeof q.resizeRenderTargets === 'function') {
      try { q.resizeRenderTargets(); } catch (e) { warnOnce('pc-pe-size', 'could not resize the post-effect targets to the side-by-side store', e); }
    }
  }
  function uninstallPostEffects(st) {
    const P = st.pe;
    if (!P) return;
    st.pe = null;
    try { if (P.cam.onPostprocessing === P.fn) P.cam.onPostprocessing = P.orig; } catch (e) { /* ignore */ }
    for (const rt of P.eye) { try { rt.destroyTextureBuffers(); rt.destroy(); } catch (e) { /* ignore */ } }
    P.eye.length = 0;
  }
  // The chain, once per eye (render time: the engine's post-processing frame pass). false = not run
  // (the caller then runs the page's own chain over the pair: a whole picture, never a blank one).
  function perEyeEffects(st, P) {
    const fx = P.queue.effects, n = fx.length, R = st.R;
    const src = n ? fx[0].inputTarget : null;
    if (!src || !R || P.failed || src.width !== R.W || src.height !== R.H) return false;
    try {
      const w = R.eyeW, h = R.eyeH;
      for (let j = 0; j < n; j++) {
        const like = fx[j].inputTarget, t = like.colorBuffer;
        let rt = P.eye[j];
        if (rt && rt.colorBuffer.format !== t.format) { rt.destroyTextureBuffers(); rt.destroy(); rt = null; }
        if (!rt) {
          const tex = new t.constructor(st.dev, { name: `DxrPostEffectEye-${j}`, width: w, height: h, format: t.format, mipmaps: false,
            minFilter: t.minFilter, magFilter: t.magFilter, addressU: t.addressU, addressV: t.addressV });
          rt = P.eye[j] = new like.constructor({ name: `DxrPostEffectEye-${j}`, colorBuffer: tex, depth: false });
        } else if (rt.width !== w || rt.height !== h) rt.resize(w, h);
      }
      while (P.eye.length > n) { const rt = P.eye.pop(); rt.destroyTextureBuffers(); rt.destroy(); }
      const rect = P.rect || (P.rect = P.cam.rect.clone());
      for (let i = 0; i < 2; i++) {
        if (!copyEye(st, src, P.eye[0], i)) throw new Error('the eye copy is not available on this device');
        for (let j = 0; j < n; j++) {
          const last = j === n - 1;
          if (last) rect.set(i * 0.5, 0, 0.5, 1);
          fx[j].effect.render(P.eye[j], last ? null : P.eye[j + 1], last ? rect : null);
        }
      }
    } catch (e) {
      // The page's own chain draws this frame (over the pair); pickCamera answers 2D from the next one.
      P.failed = true; st.peFailed = true;
      warnOnce('pc-pe', 'could not run the post effects per eye — the canvas goes back to 2D', e);
      return false;
    }
    P.frames++;
    return true;
  }
  // The eye's half of src's (resolved) colour -> dst, all of it.
  function copyEye(st, src, dst, i) {
    const dev = st.dev, w = dst.width, h = dst.height;
    if (typeof dev.initRenderTarget === 'function') dev.initRenderTarget(dst);
    if (dev.isWebGPU) {
      const enc = typeof dev.getCommandEncoder === 'function' ? dev.getCommandEncoder() : dev.commandEncoder;
      const s = src.colorBuffer.impl && src.colorBuffer.impl.gpuTexture, d = dst.colorBuffer.impl && dst.colorBuffer.impl.gpuTexture;
      if (!enc || !s || !d) return false;
      enc.copyTextureToTexture({ texture: s, origin: [i * w, 0, 0] }, { texture: d }, { width: w, height: h, depthOrArrayLayers: 1 });
      return true;
    }
    const gl = dev.gl, si = src.impl, di = dst.impl;
    const sfb = si && (si._glResolveFrameBuffer || si._glFrameBuffer), dfb = di && di._glFrameBuffer;
    if (!gl || !sfb || !dfb) return false;
    const pr = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), pd = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, sfb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dfb);
    dev.setScissor(0, 0, w, h); // a blit is scissored; through the device, whose cache then stays right
    gl.blitFramebuffer(i * w, 0, i * w + w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, pr);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, pd);
    return true;
  }
  function describePostEffects(st) {
    const P = st.pe;
    if (!P) return null;
    const src = P.queue.effects[0] && P.queue.effects[0].inputTarget;
    return { effects: P.queue.effects.map((e) => e.name || '?'), source: src ? [src.width, src.height] : null, samples: src ? src.samples : 0,
      eye: P.eye.map((rt) => [rt.width, rt.height]), frames: P.frames, mono: P.mono, hooked: P.cam.onPostprocessing === P.fn };
  }

  // ------------------------------------------------------------ CameraFrame (v0.6.2, P-W1c)
  // CameraFrame (extras/render-passes/camera-frame.js) sets camera.framePasses = [FramePassCameraFrame];
  // the frame graph then adds those passes instead of the camera's forward passes (forward-renderer.js
  // buildFrameGraph: renderAction.useCameraPasses). Its scene passes are RenderPassForwards, so under
  // xrViews they already loop over the views (renderForwardInternal), but every pass after them is a
  // full-screen quad over ONE scene texture sized to the canvas (sceneOptions.resizeSource = the back
  // buffer): TAA would reproject through one camera matrix, bloom / DOF would bleed across the seam,
  // vignette / fringing / sharpening would be centred on the pair. So each eye gets the whole chain:
  //   eye 0 = the page's pass A, eye 1 = B, a second FramePassCameraFrame built from A's own class with
  //   A's CameraFrame and options (no engine namespace needed). Each renders into its OWN targets of
  //   the eye's size (sceneOptions.resizeSource = st.eyeSrc; every other target of the chain resizes
  //   from the scene texture), so memory is two half-width chains, about one mono chain.
  //   camera.framePasses = [proxy 0, proxy 1]: disabled FramePasses (never rendered) whose
  //   beforePasses are [marker, A] and [marker, B, end marker]; the frame graph calls frameUpdate on
  //   each, then adds its before passes (frame-graph.js addRenderPass). The markers run at RENDER
  //   time, in pass order: device.xrCurrentViewIndex = eye (renderForwardInternal then draws only that
  //   RenderView, with its own bind group: the WebGPU multiview mechanism, frame-pass-multi-view.js),
  //   the views' viewports = the eye target's rect, and the camera's TAA reprojection matrices for this
  //   eye. A marker hung on each compose pass's afterPasses moves the viewports to the eye's half of the
  //   SBS store for the after pass (the layers after the post chain, e.g. UI). The compose pass draws
  //   its quad into the eye's half (RenderPassShaderQuad.viewport / scissor); eye 1's compose clears
  //   nothing (it would wipe eye 0: a WebGPU load-op clear ignores the scissor), and the frame graph's
  //   compile then makes eye 0's last pass on the back buffer store.
  //   B follows the page's settings: CameraFrame.update() is applied to B every frame (renderPassCamera
  //   swapped for the call), so bloom / grading / vignette / TAA / SSAO / DOF are the page's own; a
  //   layer change dirties both. The camera-use flags make the pair ONE camera use (EVENT_PRERENDER and
  //   the camera's before passes once, from eye 0; EVENT_POSTRENDER from eye 1).
  //   TAA: the engine applies no jitter and stores no reprojection matrices under xrViews
  //   (renderer.js setCameraUniforms), so both are done here: the engine's Halton jitter added to both
  //   eye projections (one sequence, eye-target pixels), and per eye the previous / inverse view-
  //   projection the resolve reads (render-pass-taa.js before()); each eye has its own history (B owns
  //   its RenderPassTAA).
  // A page that rebuilds or disables its CameraFrame is followed (syncCameraFrame on prerender);
  // CameraFrame.disable() destroys "its" framePasses, i.e. our proxies: proxy 0 destroys A as the page
  // asked, and B with it. Stand-down puts camera.framePasses = [A] back and A's targets back to the
  // canvas size.
  const isCameraFramePass = (p) => !!p && typeof p === 'object' && !!p.cameraFrame && !!p.composePass && !!p.sceneOptions &&
    typeof p.setupRenderPasses === 'function' && typeof p.update === 'function' && Array.isArray(p.beforePasses) && !!frameBase(p);
  // The engine's FramePass class: FramePassCameraFrame extends it directly.
  const frameBases = new WeakMap();
  function frameBase(p) {
    const K = p && p.constructor;
    if (typeof K !== 'function') return null;
    if (frameBases.has(K)) return frameBases.get(K);
    let B = Object.getPrototypeOf(K);
    try { if (!(typeof B === 'function' && B.prototype && typeof B.prototype.render === 'function' && Array.isArray(new B(p.device).beforePasses))) B = null; } catch (e) { B = null; }
    frameBases.set(K, B);
    return B;
  }
  const HALTON = [[0.5, 0.333333], [0.25, 0.666667], [0.75, 0.111111], [0.125, 0.444444], [0.625, 0.777778], [0.375, 0.222222], [0.875, 0.555556], [0.0625, 0.888889],
    [0.5625, 0.037037], [0.3125, 0.37037], [0.8125, 0.703704], [0.1875, 0.148148], [0.6875, 0.481481], [0.4375, 0.814815], [0.9375, 0.259259], [0.03125, 0.592593]]; // renderer.js _haltonSequence

  function syncCameraFrame(st, want) {
    const C = st.cf;
    if (C && C.A === want && getFP(st.cam) === C.list) return;
    if (!C && !want) return;
    if (C) uninstallCameraFrame(st);
    if (want) {
      try { installCameraFrame(st, want); } catch (e) {
        warnOnce('pc-cf', 'could not split the CameraFrame per eye — standing down', e);
        uninstallCameraFrame(st);
        core.stand(st, 'CameraFrame could not be split per eye', { staged: true });
      }
    }
  }
  function installCameraFrame(st, A) {
    const cam = st.cam, sc = cam.camera, dev = st.dev, FP = frameBase(A);
    if (!st.eyeSrc) st.eyeSrc = { get width() { return st.R ? st.R.eyeW : realW(st.canvas) >> 1; }, get height() { return st.R ? st.R.eyeH : realH(st.canvas); } };
    const C = (st.cf = {
      A, B: null, list: null, n: 0, frames: 0, shared: false, seen: [null, null], steps: new Map(), stores: new Map(), clears: null, taaEye0: null, jit: [0, 0, 0, 0], prev: [null, null],
      vp: [{ x: 0, y: 0, z: 1, w: 1 }, { x: 0, y: 0, z: 1, w: 1 }],
      saved: { idx: dev.xrCurrentViewIndex, prev: sc._viewProjPrevious && sc._viewProjPrevious.clone(), inv: sc._viewProjInverse && sc._viewProjInverse.clone(), jit: Array.isArray(sc._jitters) ? sc._jitters.slice() : null },
    });
    const mark = (name, fn) => { const m = new FP(dev); m.name = name; m.execute = fn; return m; };
    C.mS = [0, 1].map((i) => mark(`DxrEye${i}Scene`, () => eyeScene(st, i)));
    C.mA = [0, 1].map((i) => mark(`DxrEye${i}After`, () => eyeAfter(st, i)));
    C.mEnd = mark('DxrEyeEnd', () => eyeEnd(st));
    // Effect-based CameraFrame (2.24+: CameraFrameEffect objects own their passes and uniforms, one set
    // per effect): a second FramePassCameraFrame would take every effect's passes over from A, so A's
    // ONE chain is run twice instead (C.shared), see "one chain, run per eye" below.
    C.shared = sharedEffects(A);
    hookPass(st, A, 0);
    if (!C.shared) {
      C.B = new A.constructor(st.app, A.cameraFrame, cam, A.options);
      hookPass(st, C.B, 1);
      syncB(st);
    }
    const proxy = (i) => {
      const p = new FP(dev);
      p.name = `DxrEye${i}`;
      // Never executes: the frame graph runs its frameUpdate and adds its before passes. It stays
      // ENABLED (executeEnabled false instead): 2.24's FrameGraph.addPass skips a disabled pass with
      // its whole subtree (beforePasses included), where 2.22 / 2.23's addRenderPass still added them.
      p.executeEnabled = false;
      p.beforePasses = i ? (C.shared ? [C.mS[1], C.mEnd] : [C.mS[1], C.B, C.mEnd]) : [C.mS[0], A];
      p.frameUpdate = () => {
        if (st.cf !== C) return;
        if (C.shared) { if (i === 1) p.beforePasses = [C.mS[1], ...(C.A.internalBeforePasses || []), ...C.A.beforePasses, C.mEnd]; return; } // after A's frameUpdate: its current passes
        if (i === 0) { if (A.layersDirty) C.B.layersDirty = true; } else syncB(st);
      };
      p.destroy = () => { if (st.cf === C && i === 0) uninstallCameraFrame(st, true); }; // CameraFrame.disable(): the page destroys its pass
      return p;
    };
    C.list = [proxy(0), proxy(1)];
    setFP(cam, C.list);
    hookMiniStats(st);
    info('CameraFrame split per eye:', JSON.stringify(describeCameraFrame(st)));
  }
  // Adopt a FramePassCameraFrame's passes for eye i; re-run after each of its rebuilds (update() ->
  // reset() -> setupRenderPasses() on an options or layer change).
  function hookPass(st, P, i) {
    const own = Object.prototype.hasOwnProperty.call(P, 'setupRenderPasses');
    const orig = P.setupRenderPasses;
    P.setupRenderPasses = function (o) { const r = orig.call(this, o); if (st.cf && (st.cf.A === this || st.cf.B === this)) adoptPasses(st, this, i); return r; };
    P.__dxrSetup = own ? orig : null;
    // CameraFrame.disable() on 2.24 filters ITS pass out of camera.framePasses (our proxies stay) and
    // destroys it, never calling a proxy's destroy: the page's pass destroying itself is the signal.
    if (i === 0) {
      const ownD = Object.prototype.hasOwnProperty.call(P, 'destroy'), d = P.destroy;
      P.destroy = function () { if (st.cf && st.cf.A === this) uninstallCameraFrame(st, true, true); return d.apply(this, arguments); };
      P.__dxrDestroy = ownD ? d : null;
    }
    adoptPasses(st, P, i);
  }
  function adoptPasses(st, P, i) {
    const C = st.cf;
    if (P.sceneOptions) P.sceneOptions.resizeSource = st.eyeSrc; // scenePass / prePass hold this object (<= 2.23)
    setResizeSource(P, st.eyeSrc); // 2.24 copies the options into each pass
    const cp = P.composePass;
    if (cp) {
      cp.viewport = C.vp[i]; cp.scissor = C.vp[i];
      cp.afterPasses = [C.mA[i]];
      if (i === 1) { cp.setClearColor(undefined); cp.setClearDepth(undefined); cp.setClearStencil(undefined); }
    }
    if (C.shared) return; // the camera-use flags are switched per eye by the markers
    for (const pass of P.beforePasses) {
      const steps = pass && pass.layerRenderSteps;
      if (steps) for (const s of steps) { if (i === 1) s.firstCameraUse = false; else s.lastCameraUse = false; }
    }
  }
  function unhookPass(st, P, cam) {
    if (P.__dxrSetup === undefined) return;
    if (P.__dxrSetup) P.setupRenderPasses = P.__dxrSetup; else delete P.setupRenderPasses;
    delete P.__dxrSetup;
    if (P.__dxrDestroy !== undefined) { if (P.__dxrDestroy) P.destroy = P.__dxrDestroy; else delete P.destroy; delete P.__dxrDestroy; }
    if (P.sceneOptions) P.sceneOptions.resizeSource = cam.renderTarget;
    setResizeSource(P, cam.renderTarget);
    const cp = P.composePass;
    if (cp) { cp.viewport = undefined; cp.scissor = undefined; cp.afterPasses = []; }
    if (typeof P.updateCameraUseFlags === 'function') P.updateCameraUseFlags();
  }
  // CameraFrame.update() for B: the page's current settings, B's passes.
  function syncB(st) {
    const C = st.cf, cf = C.A.cameraFrame;
    if (!C.B) return;
    if (!cf || cf.renderPassCamera !== C.A || typeof cf.update !== 'function') return;
    cf.renderPassCamera = C.B;
    try { cf.update(); } finally { cf.renderPassCamera = C.A; }
  }
  function uninstallCameraFrame(st, pageDestroys, fromA) {
    const C = st.cf;
    if (!C) return;
    st.cf = null;
    const cam = st.cam || st.qualifyCam, sc = cam && cam.camera, dev = st.dev;
    try {
      const cur = cam && getFP(cam);
      if (cam && cur === C.list) setFP(cam, pageDestroys ? [] : [C.A]);
      else if (cam && pageDestroys && Array.isArray(cur) && cur.some((p) => C.list.includes(p))) setFP(cam, cur.filter((p) => !C.list.includes(p) && p !== C.A)); // 2.24 disable(): the page's filtered copy
    } catch (e) { /* ignore */ }
    try { unhookPass(st, C.A, cam); } catch (e) { /* ignore */ }
    if (C.B) { try { unhookPass(st, C.B, cam); C.B.destroy(); } catch (e) { warnOnce('pc-cf-b', 'eye 1 CameraFrame passes did not destroy cleanly', e); } }
    if (pageDestroys) { if (!fromA) { try { C.A.destroy(); } catch (e) { /* the page's own pass */ } } }
    else if (C.A.sceneDepthTexture && cam) {
      // B's reset() cleared the camera's scene-depth flags, which A (still the page's) needs.
      const sp = cam.shaderParams;
      sp.sceneDepthMapLinear = true; sp.sceneDepthMapPacked = false; sp.sceneDepthMapReciprocal = true;
    }
    if (C.shared) sharedEyeRestore(C);
    if (C.sbsDepth) { try { C.sbsDepth.tex.destroy(); } catch (e) { /* ignore */ } C.sbsDepth = null; }
    if (C.depthSrc) { for (const rt of C.depthSrc.values()) { try { rt.destroy(); } catch (e) { /* ignore */ } } C.depthSrc = null; }
    if (C.taaEye0) { try { C.taaEye0.rt.destroyTextureBuffers(); C.taaEye0.rt.destroy(); } catch (e) { /* ignore */ } C.taaEye0 = null; }
    try { dev.xrCurrentViewIndex = C.saved.idx; } catch (e) { /* ignore */ }
    if (sc) {
      try {
        if (C.saved.prev) sc._viewProjPrevious.copy(C.saved.prev);
        if (C.saved.inv) sc._viewProjInverse.copy(C.saved.inv);
        if (C.saved.jit) for (let k = 0; k < 4; k++) sc._jitters[k] = C.saved.jit[k];
      } catch (e) { /* ignore */ }
    }
    if (st.views && st.R) for (let k = 0; k < 2; k++) st.views[k].setViewport(k * st.R.eyeW, 0, st.R.eyeW, st.R.eyeH);
  }
  // MiniStats (2.21+) draws its quad batch on the FIRST render of its layer in a frame (Render2d
  // onPreRenderLayer: a `rendered` flag, reset on the app's prerender) and hides it again after
  // (shaderPassMask 0). Split per eye, the UI layer renders once per eye, so the stats showed in the
  // left eye only. Eye 1's render of that layer shows it again: same flag the engine uses, set from
  // the scene's own prerender:layer event, only while eye 1 of a split CameraFrame renders.
  const statsHooked = new WeakSet();
  function hookMiniStats(st) {
    const app = st.app, scene = app && app.scene;
    if (!scene || typeof scene.on !== 'function' || statsHooked.has(app)) return;
    statsHooked.add(app);
    scene.on('prerender:layer', (camera, layer, transparent) => {
      const s = apps.get(app);
      if (!s || !s.cf || !s.active || !s.dev || s.dev.xrCurrentViewIndex !== 1 || !layer) return;
      const mis = layer.meshInstances;
      if (!Array.isArray(mis)) return;
      for (const mi of mis) if (isMiniStats(mi) && mi.transparent === transparent && mi.shaderPassMask === 0) mi.shaderPassMask = 0xffffffff;
    });
  }
  // ---- per-eye camera for the volumetric fog passes (extras/effects/volumetric-fog, 2.24+)
  // RenderPassVolumetricFog / RenderPassVolumetricFogLocal march the fog from the camera they were
  // given: execute() reads camera._node (world transform, position, forward) and
  // camera.projectionMatrix (its [0] / [5] only: the shader rebuilds a SYMMETRIC ray from them), and
  // the local pass culls lights with camera.viewMatrix. The eye passes move the view index and the
  // viewports, never the node, so both eyes marched the fog from the centre camera: flat. While a
  // split CameraFrame renders eye i, those passes see the eye's camera instead: the eye's world
  // transform, its projection, and the eye's horizontal / vertical frustum shift (the runtime's eyes
  // are off-axis) folded into the inverse view as a shear of its z column, so the shader's
  // `invView * (ndc * projScale, -1, 0)` gives the eye's true ray. Found by shape, never by name.
  const isFogPass = (p) => !!p && typeof p.execute === 'function' && !!p.cameraComponent &&
    !!p.invViewId && !!p.projScaleId && !!p.cameraPosId && !!p.cameraFwdId;
  const fogWrapped = new WeakSet();
  function wrapFogPasses(st, root) {
    const seen = new Set(), stack = [root];
    while (stack.length) {
      const p = stack.pop();
      if (!p || typeof p !== 'object' || seen.has(p)) continue;
      seen.add(p);
      if (isFogPass(p) && !fogWrapped.has(p)) wrapFog(st, p);
      for (const k of ['beforePasses', 'internalBeforePasses', 'afterPasses']) if (Array.isArray(p[k])) stack.push(...p[k]);
    }
  }
  function wrapFog(st, pass) {
    fogWrapped.add(pass);
    const orig = pass.execute;
    pass.execute = function () {
      const cc = this.cameraComponent, eye = eyeCameraFor(st, cc);
      if (!eye) return orig.apply(this, arguments);
      this.cameraComponent = eye;
      if (st.cf) st.cf.fogRuns = (st.cf.fogRuns || 0) + 1;
      try { return orig.apply(this, arguments); } finally { this.cameraComponent = cc; }
    };
  }
  function eyeCameraFor(st, cc) {
    const C = st.cf, i = st.dev && st.dev.xrCurrentViewIndex;
    if (!C || !st.active || !st.views || !st.V || !st.haveViews || (i !== 0 && i !== 1) || !cc || !cc.camera || core.T.pcFogPerEye === false) return null;
    const v = st.views[i], P = st.V[i].proj, cam = cc.camera;
    if (!v || !P || !v.viewInvOffMat || !v.viewOffMat) return null;
    if (typeof cam.updateViewTransforms === 'function') { try { cam.updateViewTransforms(); } catch (e) { /* the engine updates them per frame anyway */ } }
    const E = (C.fogEye || (C.fogEye = [0, 1].map(() => ({ ws: new Float32Array(16), pos: { x: 0, y: 0, z: 0 }, fwd: { x: 0, y: 0, z: -1 }, proj: null, node: null, cam: null, cc: null, of: null }))))[i];
    const W = v.viewInvOffMat.data, ws = E.ws;
    const kx = -P[8] / P[0], ky = -P[9] / P[5];
    for (let k = 0; k < 16; k++) ws[k] = W[k];
    for (let r = 0; r < 3; r++) ws[8 + r] = W[8 + r] + kx * W[r] + ky * W[4 + r];
    E.pos.x = W[12]; E.pos.y = W[13]; E.pos.z = W[14];
    const fl = Math.hypot(W[8], W[9], W[10]) || 1;
    E.fwd.x = -W[8] / fl; E.fwd.y = -W[9] / fl; E.fwd.z = -W[10] / fl;
    if (!E.proj) { const M4 = v.projMat.constructor; E.proj = new M4(); }
    for (let k = 0; k < 16; k++) E.proj.data[k] = P[k]; // GL clip z: the passes read [0] / [5] and project light bounds with it
    if (!E.node) E.node = { getWorldTransform: () => ({ data: E.ws }), getPosition: () => E.pos, get forward() { return E.fwd; } };
    if (E.of !== cc) {
      const pass = (t, k) => { const val = Reflect.get(t, k, t); return typeof val === 'function' ? val.bind(t) : val; };
      E.cam = new Proxy(cam, { get: (t, k) => (k === '_node' ? E.node : k === 'projectionMatrix' ? E.proj : k === 'viewMatrix' ? st.views[i].viewOffMat : pass(t, k)) });
      E.cc = new Proxy(cc, { get: (t, k) => (k === 'camera' ? E.cam : pass(t, k)) });
      E.of = cc;
    }
    return E.cc;
  }
  // Markers (render time).
  function eyeScene(st, i) {
    const C = st.cf;
    if (!C || !st.views) return;
    const P = i && !C.shared ? C.B : C.A, sc = st.cam.camera, R = st.R;
    st.dev.xrCurrentViewIndex = i;
    if (i === 0 || !C.shared) wrapFogPasses(st, P);
    const rt = P.rt, w = rt ? rt.width : R.eyeW, h = rt ? rt.height : R.eyeH;
    for (const v of st.views) v.setViewport(0, 0, w, h);
    // The compose quad goes to this eye's half of the store.
    const vp = C.vp[C.shared ? 0 : i]; vp.x = i * R.eyeW; vp.y = 0; vp.z = R.eyeW; vp.w = R.eyeH;
    if (C.shared) sharedEye(st, C, i);
    if (taaOf(P) && sc._viewProjPrevious) {
      if (typeof sc.updateViewTransforms === 'function') sc.updateViewTransforms();
      const cur = st.views[i].projViewOffMat;
      const prev = C.prev[i] || (C.prev[i] = cur.clone());
      sc._viewProjPrevious.copy(prev);
      sc._viewProjInverse.invert(cur);
      prev.copy(cur);
      for (let k = 0; k < 4; k++) sc._jitters[k] = C.jit[k];
    }
  }
  function eyeAfter(st, i) {
    const R = st.R, C = st.cf;
    if (st.views && R) for (let k = 0; k < 2; k++) st.views[k].setViewport(k * R.eyeW, 0, R.eyeW, R.eyeH);
    if (!C) return;
    // One chain run per eye: its ONE compose pass carries eye 0's marker for both runs; the eye is the
    // view index eyeScene set.
    sbsSceneDepth(st, C, C.shared ? st.dev.xrCurrentViewIndex : i);
  }
  function eyeEnd(st) {
    const C = st.cf;
    if (!C) return;
    st.dev.xrCurrentViewIndex = C.saved.idx;
    if (C.shared) sharedEyeRestore(C);
    C.frames++;
  }
  // TAA jitter on both eye projections (prerender, after updateViews set them): the engine's own
  // sequence and amplitude (renderer.js setCameraUniforms), in eye-target pixels.
  function cameraFrameJitter(st) {
    const C = st.cf, A = C.A, j = C.jit, sc = st.cam.camera;
    j[2] = j[0]; j[3] = j[1];
    if (!taaOf(A) || !(sc.jitter > 0) || core.T.pcTaaJitter === false) { j[0] = j[1] = 0; return; }
    const o = HALTON[C.n++ % HALTON.length];
    const w = (A.rt && A.rt.width) || st.R.eyeW, h = (A.rt && A.rt.height) || st.R.eyeH;
    j[0] = (sc.jitter * (o[0] * 2 - 1)) / w; j[1] = (sc.jitter * (o[1] * 2 - 1)) / h;
    for (const v of st.views) { v.projMat.data[8] += j[0]; v.projMat.data[9] += j[1]; }
  }
  // ---- feature detection across engine versions (never a version number)
  // The camera's pass list: `framePasses` (2.18+), `renderPasses` before (2.17: CameraFrame's
  // RenderPassCameraFrame lands there). The component's own accessor first, else its Camera's.
  const fpKey = (o) => (o && 'framePasses' in o ? 'framePasses' : o && 'renderPasses' in o ? 'renderPasses' : null);
  function getFP(c) {
    const k = fpKey(c);
    if (k && c[k]) return c[k];
    const k2 = c && c.camera && fpKey(c.camera);
    return k2 ? c.camera[k2] : undefined;
  }
  function setFP(c, v) { const k = fpKey(c); if (k) c[k] = v; else if (c.camera && fpKey(c.camera)) c.camera[fpKey(c.camera)] = v; }
  // The CameraFrame's effects own their passes (CameraFrameEffect, 2.24+): CameraFrame.effects lists them.
  const sharedEffects = (A) => {
    const fx = A && A.cameraFrame && A.cameraFrame.effects;
    return Array.isArray(fx) && fx.some((e) => e && typeof e.createPasses === 'function');
  };
  // The chain's TAA resolve: a member (<= 2.23: taaPass) or, with effects, the pass that keeps a history pair.
  const taaOf = (P) => (P && (P.taaPass || (Array.isArray(P.beforePasses) && P.beforePasses.find((p) => p && Array.isArray(p.historyTextures) && Array.isArray(p.historyRenderTargets) && typeof p.update === 'function')))) || null;
  const hasEffect = (P, id) => !!(P && (P[`${id}Pass`] || (Array.isArray(P._passEffects) && P._passEffects.some((e) => e && e.id === id)) ||
    (P.cameraFrame && Array.isArray(P.cameraFrame._activeEffects) && P.cameraFrame._activeEffects.some((e) => e && e.id === id))));
  // The scene / prepass size from the eye: their own options object when the engine copied it (2.24).
  function setResizeSource(P, src) {
    for (const pass of [P.scenePass, P.prePass, P.scenePassTransparent]) {
      const o = pass && pass.options;
      if (o && typeof o === 'object' && 'resizeSource' in o && o !== P.sceneOptions) o.resizeSource = src;
    }
  }
  // ---- one chain, run per eye (effect-based CameraFrame). At render time, in pass order:
  //   eye 0: the camera's first use, not its last; the compose clears (the page's ops); TAA reads the
  //          eye-0 history kept below (not the pair's last output, which is eye 1's).
  //   eye 1: not the first use, the last; the compose does not clear (it would wipe eye 0); TAA reads
  //          the pass's own previous output (eye 1 wrote it last). After eye 0's TAA, its output is
  //          copied aside as eye 0's history for the next frame. Exposure / adaptation state is shared.
  function sharedEye(st, C, i) {
    const A = C.A, cp = A.composePass;
    for (const pass of A.beforePasses) {
      const steps = pass && pass.layerRenderSteps;
      if (!steps) continue;
      for (const s of steps) {
        let o = C.steps.get(s);
        if (!o) C.steps.set(s, (o = { f: s.firstCameraUse, l: s.lastCameraUse }));
        s.firstCameraUse = i ? false : o.f; s.lastCameraUse = i ? o.l : false;
      }
    }
    if (cp && cp.colorArrayOps) {
      const c0 = cp.colorArrayOps[0], ds = cp.depthStencilOps;
      if (!C.clears || C.clears.cp !== cp) C.clears = { cp, c: c0 ? c0.clear : false, d: ds ? ds.clearDepth : false, s: ds ? ds.clearStencil : false };
      if (c0) c0.clear = i ? false : C.clears.c;
      if (ds) { ds.clearDepth = i ? false : C.clears.d; ds.clearStencil = i ? false : C.clears.s; }
      C.seen[i] = { vp: { ...C.vp[0] }, clears: !!(c0 && c0.clear) };
    }
    // Eye 0's back-buffer passes (compose, after) must STORE: on an MSAA back buffer a pass stores only
    // when a later pass on the target loads it, which the frame graph's compile decides from the clear
    // flags it sees then, and it sees eye 1's compose as clearing (the same pass object, switched here
    // at render time). Without it eye 1's resolve wipes eye 0: a black left half (case pc-cf-*-aa@2.24).
    for (const p of core.T.pcEyeStore === false ? [] : [cp, A.afterPass]) { // false: TEST ONLY (A/B)
      const c0 = p && p.colorArrayOps && p.colorArrayOps[0], ds = p && p.depthStencilOps;
      if (!c0) continue;
      let o = C.stores.get(p);
      if (!o) C.stores.set(p, (o = { s: c0.store, d: ds ? ds.storeDepth : false }));
      c0.store = i ? o.s : true;
      if (ds) ds.storeDepth = i ? o.d : true;
    }
    const taa = taaOf(A);
    if (!taa || core.T.pcTaaEyeHistory === false) return;
    const k = taa.historyIndex, out = taa.historyRenderTargets[k], H = C.taaEye0 || (C.taaEye0 = taaHistory(st, taa));
    if (!H || !out) return;
    if (i === 0) {
      if (H.tex.width !== out.width || H.tex.height !== out.height) H.rt.resize(out.width, out.height);
      H.slot = 1 - k; H.saved = taa.historyTextures[H.slot]; taa.historyTextures[H.slot] = H.tex;
    } else if (H.saved) {
      taa.historyTextures[H.slot] = H.saved; H.saved = null;
      try { st.dev.copyRenderTarget(out, H.rt, true, false); } catch (e) { warnOnce('pc-taa-copy', 'could not keep eye 0\'s TAA history', e); }
    }
  }
  function taaHistory(st, taa) {
    try {
      const t0 = taa.historyTextures[0], r0 = taa.historyRenderTargets[0];
      const tex = new t0.constructor(st.dev, { name: 'DxrTaaHistoryEye0', width: t0.width, height: t0.height, format: t0.format, mipmaps: false,
        minFilter: t0.minFilter, magFilter: t0.magFilter, addressU: t0.addressU, addressV: t0.addressV });
      return { tex, rt: new r0.constructor({ colorBuffer: tex, depth: false }), slot: 0, saved: null };
    } catch (e) { warnOnce('pc-taa-eye', 'no eye-0 TAA history: eye 0 reads eye 1\'s', e); return null; }
  }
  function sharedEyeRestore(C) {
    for (const [s, o] of C.steps) { s.firstCameraUse = o.f; s.lastCameraUse = o.l; }
    C.steps.clear();
    const K = C.clears;
    if (K && K.cp.colorArrayOps) {
      if (K.cp.colorArrayOps[0]) K.cp.colorArrayOps[0].clear = K.c;
      if (K.cp.depthStencilOps) { K.cp.depthStencilOps.clearDepth = K.d; K.cp.depthStencilOps.clearStencil = K.s; }
    }
    C.clears = null;
    for (const [p, o] of C.stores) {
      const c0 = p.colorArrayOps && p.colorArrayOps[0];
      if (c0) c0.store = o.s;
      if (p.depthStencilOps) p.depthStencilOps.storeDepth = o.d;
    }
    C.stores.clear();
    const H = C.taaEye0, taa = H && H.saved && taaOf(C.A);
    if (taa) { taa.historyTextures[H.slot] = H.saved; H.saved = null; }
  }
  // ---- the scene depth, side by side, for the after pass (v0.7.6)
  // A material in a layer after the post chain that reads the scene depth at its own pixel does
  // `uv = gl_FragCoord.xy * screen_size.zw; texel = uv * textureSize(uSceneDepthMap)` (the engine's
  // getLinearScreenDepth(), a page's own ShaderMaterial). screen_size is the back buffer's
  // (renderer.js setSceneConstants, once a frame), and in mono so is the scene depth. Split per eye,
  // the after pass draws into the eye's half of the SBS back buffer but the depth the eye's scene pass
  // published is EYE-sized: eye 0 read the left half of its depth stretched twice as wide, eye 1 the
  // right half of its own. A depth-tested overlay (playcanvas.com/examples demos/villa-sales: outlines
  // hidden where the splats' depth is in front) then differed per eye: outlines in one eye only. So the
  // after pass gets a side-by-side depth in the back buffer's layout (what the engine's own XR path
  // publishes: one depth for the whole SBS target), each eye's depth copied into its half just before
  // the eye's after pass, and only when the engine had published that eye's depth (the uniform's
  // value). The other eye's half is left as it is: eye i's after pass draws in its own half.
  // (screen_size is left alone: set to the eye size in the eye passes it moved
  // camera-frame/dynamic-sky's water, which samples textures rendered once per frame.)
  function sbsSceneDepth(st, C, i) {
    if (core.T.pcSbsDepth === false || (i !== 0 && i !== 1)) return; // false: TEST ONLY (A/B)
    const P = i && !C.shared ? C.B : C.A, tex = P && P.sceneDepthTexture, dev = st.dev;
    if (!tex || !dev.scope) return;
    const id = dev.scope.resolve('uSceneDepthMap');
    if (id.value !== tex) return; // not what the engine published for this eye
    const w = tex.width, h = tex.height;
    let D = C.sbsDepth;
    try {
      if (!D || D.tex.format !== tex.format) {
        if (D) D.tex.destroy();
        D = C.sbsDepth = { tex: new tex.constructor(dev, { name: 'DxrSceneDepthSbs', width: 2 * w, height: h, format: tex.format, mipmaps: false,
          minFilter: tex.minFilter, magFilter: tex.magFilter, addressU: tex.addressU, addressV: tex.addressV }) };
      } else if (D.tex.width !== 2 * w || D.tex.height !== h) D.tex.resize(2 * w, h);
      if (!copyIntoHalf(st, C, tex, D.tex, i * w)) return;
    } catch (e) { warnOnce('pc-sbs-depth', 'could not lay the scene depth side by side (after-pass depth reads stay per-eye-sized)', e); return; }
    id.setValue(D.tex);
    C.sbsDepthRuns = (C.sbsDepthRuns || 0) + 1;
  }
  // tex -> dst at (x, 0), the whole of tex. WebGL: the device's copyTextureToTexture (copyTexSubImage2D
  // from a framebuffer over tex; one cached per source texture). WebGPU: a texture-to-texture copy on
  // the device's command encoder, between render passes (the markers run there).
  function copyIntoHalf(st, C, tex, dst, x) {
    const dev = st.dev;
    if (dev.isWebGPU) {
      const enc = typeof dev.getCommandEncoder === 'function' ? dev.getCommandEncoder() : dev.commandEncoder;
      const s = tex.impl && tex.impl.gpuTexture, d = dst.impl && dst.impl.gpuTexture;
      if (!enc || !s || !d) return false;
      enc.copyTextureToTexture({ texture: s }, { texture: d, origin: [x, 0, 0] }, { width: tex.width, height: tex.height, depthOrArrayLayers: 1 });
      return true;
    }
    if (typeof dev.copyTextureToTexture !== 'function') return false;
    const src = C.depthSrc || (C.depthSrc = new Map());
    let rt = src.get(tex);
    if (!rt) {
      const K = (C.A.rt && C.A.rt.constructor) || null;
      if (!K) return false;
      for (const [t, r] of src) { if (t !== C.A.sceneDepthTexture && !(C.B && t === C.B.sceneDepthTexture)) { try { r.destroy(); } catch (e) { /* ignore */ } src.delete(t); } }
      src.set(tex, (rt = new K({ name: 'DxrSceneDepthSrc', colorBuffer: tex, depth: false })));
    }
    return dev.copyTextureToTexture(tex, dst, { destX: x, destY: 0, sourceRenderTarget: rt }) !== false;
  }
  function describeCameraFrame(st) {
    const C = st.cf;
    if (!C) return null;
    const one = (P) => P && {
      target: P.rt ? [P.rt.width, P.rt.height] : null, taa: !!taaOf(P), bloom: hasEffect(P, 'bloom'), ssao: hasEffect(P, 'ssao'), dof: hasEffect(P, 'dof'),
      prepass: !!P.prePass, sceneDepth: !!P.sceneDepthTexture,
      compose: P.composePass ? { vp: P.composePass.viewport ? { ...P.composePass.viewport } : null, clears: !!(P.composePass.colorArrayOps && P.composePass.colorArrayOps[0] && P.composePass.colorArrayOps[0].clear) } : null,
    };
    // One chain run per eye: what each run applied (recorded by the markers).
    const eye = (i) => { const o = one(C.A); if (o && o.compose && C.seen[i]) o.compose = { ...C.seen[i] }; return o; };
    return { mode: C.shared ? 'shared' : 'pair', eyes: C.shared ? [eye(0), eye(1)] : [one(C.A), one(C.B)], frames: C.frames, jitter: C.jit.slice(0, 2), fogPerEye: C.fogRuns || 0, sbsDepth: C.sbsDepthRuns || 0 };
  }

  // ------------------------------------------------------------ pages that size the canvas themselves
  // supersplat-viewer (1.37) sizes the canvas by writing canvas.width / height on the app's
  // 'framerender' (its resizeCanvas, with app._allowResize = false), never through
  // device.setResolution, and does so whenever canvas.width differs from ITS size: every frame of a
  // converted SBS store. While converted, a write the adapter does not make itself (st.depth) is
  // recorded as the page's size (st.L) and the store stays side by side (resized only when the
  // element's size gives another SBS size). Reads stay REAL (the engine reads canvas.width). The
  // instance accessors come off at stand-down, after the mono store is put back.
  function trapCanvasSize(st) {
    if (st.trapped || core.T.pcCanvasTrap === false) return;
    const c = st.canvas;
    const def = (prop, D, isW) => Object.defineProperty(c, prop, {
      configurable: true, enumerable: true,
      get() { return D.get.call(this); },
      set(v) {
        if (!st.active || st.depth > 0) { D.set.call(this, v); return; }
        const n = Math.max(0, Math.floor(+v || 0));
        if (isW) st.L.w = n; else st.L.h = n;
        st.pageSizeWrites = (st.pageSizeWrites || 0) + 1;
        warnOnce('pc-rawsize', 'the page writes canvas.width / height itself (not device.setResolution): kept the side-by-side store, recorded as the page\'s size');
        if (applyRealSize(st)) st.app.renderNextFrame = true;
      },
    });
    def('width', core.CANVAS_W, true);
    def('height', core.CANVAS_H, false);
    st.trapped = true;
  }
  function untrapCanvasSize(st) {
    if (!st.trapped) return;
    st.trapped = false;
    try { delete st.canvas.width; delete st.canvas.height; } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------ shadow distance
  // The engine fades a light's shadow out where the view depth passes light.shadowDistance, and
  // measures that depth from the EYE. A display rig puts the eyes well behind the page camera (the
  // viewer's distance; ~9 m on the gaussian-splatting sample), so a ground the page framed inside
  // its shadowDistance is past it for both eyes: the shadow shows in 2D, not in 3D (panel,
  // 2026-09-27). Every shadow-casting light gets the page's own distance + the mean eye pull-back Δ
  // while converted; the page's value is kept per light and put back by restore(). Written only on a
  // change of more than 1 cm (the frustumKey pattern). Lights are re-listed every 30 frames, so a
  // light the page adds while converted is picked up. A value the page writes meanwhile becomes the
  // new original. core.T.pcShadowOffset === false turns it off (harness A/B only).
  const shadowOrig = new WeakMap(); // light component -> { orig, wrote }
  function offsetShadows(st) {
    if (core.T.pcShadowOffset === false) return;
    const d = st.haveViews ? Math.max(0, (st.V[0].pose[14] + st.V[1].pose[14]) / 2) * (st.eyeK > 0 ? st.eyeK : 1) + (st.piv ? Math.hypot(st.piv.t[0], st.piv.t[1], st.piv.t[2]) : 0) : 0;
    if (!st.shadowLights || ++st.shadowScan >= 30) {
      st.shadowScan = 0;
      try { st.shadowLights = st.app.root.findComponents('light'); } catch (e) { st.shadowLights = []; }
      if (!st.shadowTouched) st.shadowTouched = new Set();
    }
    for (const lc of st.shadowLights) {
      if (!lc || !lc.castShadows) continue;
      let rec = shadowOrig.get(lc);
      const cur = lc.shadowDistance;
      if (!rec) {
        if (!(d > 0.01)) continue; // nothing to offset: leave the light untouched
        shadowOrig.set(lc, (rec = { orig: cur, wrote: NaN }));
        st.shadowTouched.add(lc);
      } else if (cur !== rec.wrote) rec.orig = cur; // the page set its own value since our last write
      const want = rec.orig + d;
      if (Math.abs(want - cur) > 0.01) { lc.shadowDistance = want; rec.wrote = lc.shadowDistance; }
    }
  }
  function restoreShadows(st) {
    if (!st.shadowTouched) return;
    for (const lc of st.shadowTouched) {
      const rec = shadowOrig.get(lc);
      if (!rec) continue;
      // Unless the page wrote its own value after ours (then that one stands).
      try { if (lc.shadowDistance === rec.wrote || rec.wrote !== rec.wrote) lc.shadowDistance = rec.orig; } catch (e) { /* ignore */ }
      shadowOrig.delete(lc);
    }
    st.shadowTouched = null; st.shadowLights = null;
  }

  // ------------------------------------------------------------ convergence: the scene's bounds
  function layersMeet(a, b) {
    if (!a || !b) return true;
    for (let i = 0; i < a.length; i++) if (b.indexOf(a[i]) >= 0) return true;
    return false;
  }
  function forEachBounds(st, cb) {
    const root = st.app.root, camLayers = st.cam.layers;
    let more = true;
    const meshes = (comp) => {
      if (!more || !comp || !comp.enabled || !comp.entity || !comp.entity.enabled || !layersMeet(comp.layers, camLayers)) return;
      const mis = comp.meshInstances || [];
      for (const mi of mis) {
        if (!more) return;
        if (!mi || mi.visible === false) continue;
        const bb = mi.aabb;
        if (!bb) continue;
        const r = Math.hypot(bb.halfExtents.x, bb.halfExtents.y, bb.halfExtents.z);
        if (!(r >= 0) || !isFinite(r)) continue;
        more = cb(bb.center.x, bb.center.y, bb.center.z, r) !== false;
      }
    };
    for (const c of root.findComponents('render')) meshes(c);
    for (const c of root.findComponents('model')) meshes(c);
    for (const g of root.findComponents('gsplat')) {
      if (!more) break;
      if (!g.enabled || !g.entity.enabled || !layersMeet(g.layers, camLayers)) continue;
      const bb = g.customAabb;
      if (!bb) continue;
      const m = g.entity.getWorldTransform().data, c = bb.center;
      const wx = m[0] * c.x + m[4] * c.y + m[8] * c.z + m[12];
      const wy = m[1] * c.x + m[5] * c.y + m[9] * c.z + m[13];
      const wz = m[2] * c.x + m[6] * c.y + m[10] * c.z + m[14];
      const s = Math.sqrt(Math.max(m[0] * m[0] + m[1] * m[1] + m[2] * m[2], m[4] * m[4] + m[5] * m[5] + m[6] * m[6], m[8] * m[8] + m[9] * m[9] + m[10] * m[10]));
      const r = Math.hypot(bb.halfExtents.x, bb.halfExtents.y, bb.halfExtents.z) * s;
      if (!(r >= 0) || !isFinite(r)) continue;
      more = cb(wx, wy, wz, r, false, true) !== false; // a splat volume: holding the camera, it is a world (core estimateSubjectDistance)
    }
  }

  // ------------------------------------------------------------ the core surface (core.coreGlass, v0.8.0)
  // As the three.js adapter's: the subject's surface points by area, the stage left out (core.isStage).
  // Mesh instances: Mesh.getPositions / getIndices (the engine keeps vertex storage unless the page
  // freed it; then, and for a skinned mesh, the mesh's local box). gsplat components seen from outside:
  // the resource's centres (one point per splat, thinned).
  const CORE_POINTS = 12000, CORE_TRIS = 24000, CORE_CHECK_MS = 500;
  const coreCache = new WeakMap(); // state -> { at, key, set, empty }
  function splatCentres(g) {
    const cands = [g.resource, g._resource, g.instance && g.instance.resource, g.instance && g.instance.splat, g._placement && g._placement.resource, g._assetReference && g._assetReference.asset && g._assetReference.asset.resource, g.asset && st0AssetResource(g)];
    for (const r of cands) {
      if (!r) continue;
      let c = null;
      try { c = r.centers || r._centers || (r.gsplatData && (r.gsplatData._centers || (typeof r.gsplatData.getCenters === 'function' ? r.gsplatData.getCenters() : null))); } catch (e) { c = null; }
      if (c && c.length >= 48) return c;
    }
    return null;
  }
  function st0AssetResource(g) {
    try { const a = typeof g.asset === 'object' ? g.asset : null; return a && a.resource ? a.resource : null; } catch (e) { return null; }
  }
  // Real points of a world (core.nearGuardK): the centres of the splats the camera draws. Listed again every
  // second; the world matrices are the live ones.
  //   - kept on the CPU by the engine: read in place (splatCentres);
  //   - a COMPRESSED splat (SOG), alone or as the files of a streamed octree (levels of detail): the engine frees the
  //     centres once its sorter has them. Its own generateCenters() (one quad draw and a read-back of the positions)
  //     is asked again, OUTSIDE the frame, one file at a time and only for a file that has been loaded for two
  //     seconds (the engine's own call is long done); a thinned copy is kept and the engine's field is put back
  //     as it was.
  const nearCache = new WeakMap(), nearPts = new WeakMap(), nearSeen = new WeakMap();
  let nearBusy = false;
  function sogCentres(R, now) {
    const got = nearPts.get(R);
    if (got) return got.pts;
    const d = R && R.gsplatData;
    if (!d || d.destroyed || typeof d.generateCenters !== 'function' || !('_centers' in d)) return null;
    const t0 = nearSeen.get(R);
    if (!t0) { nearSeen.set(R, now); return null; }
    if (now - t0 < 2000 || nearBusy) return null;
    nearBusy = true;
    const slot = { pts: null };
    nearPts.set(R, slot);
    setTimeout(async () => {
      try {
        const prev = d._centers;
        if (!prev) await d.generateCenters();
        const c = d._centers;
        if (!prev) d._centers = null;
        if (c && c.length >= 48 && !d.destroyed) {
          const n = Math.floor(c.length / 3), step = Math.max(1, Math.ceil(n / 60000)), k = Math.floor(n / step), out = new Float32Array(k * 3);
          for (let a = 0; a < k; a++) { const b = a * step * 3; out[a * 3] = c[b]; out[a * 3 + 1] = c[b + 1]; out[a * 3 + 2] = c[b + 2]; }
          slot.pts = out;
        }
      } catch (e) { warnOnce('near-sog', 'near guard: the engine could not give the splat centres again', e); }
      nearBusy = false;
    }, 0);
    return null;
  }
  function nearSet(st) {
    const now = performance.now();
    let C = nearCache.get(st);
    if (!C || now - C.at > 1000) {
      C = { at: now, list: [] };
      const camLayers = st.cam.layers;
      for (const g of st.app.root.findComponents('gsplat')) {
        if (!g.enabled || !g.entity.enabled || !layersMeet(g.layers, camLayers)) continue;
        const ctr = splatCentres(g);
        if (ctr) { C.list.push({ g, pts: ctr, k: Math.floor(ctr.length / 3), stride: 3 }); continue; }
        let R = null, files = null;
        try { R = g.resource || g._resource || null; const o = R && R.octree; files = o && o.fileResources && typeof o.fileResources.values === 'function' ? Array.from(o.fileResources.values()) : null; } catch (e) { R = null; files = null; }
        for (const fr of files || (R ? [R] : [])) {
          if (!fr) continue;
          let c = null;
          try { c = sogCentres(fr, now); } catch (e) { c = null; }
          if (c) C.list.push({ g, pts: c, k: Math.floor(c.length / 3), stride: 3 });
        }
      }
      nearCache.set(st, C);
    }
    if (!C.list.length) return null;
    for (const p of C.list) p.m = p.g.entity.getWorldTransform().data;
    return { parts: C.list };
  }
  function coreSet(st, s, ref) {
    const now = performance.now(), C = coreCache.get(st);
    if (C && now - C.at < CORE_CHECK_MS) return C.set;
    const root = st.app.root, camLayers = st.cam.layers;
    const F = (ref && ref.F) || core.stageFrame(s, ref && ref.d > 0 ? ref.d : 0);
    const found = [];
    let key = '', skipped = 0, other = 0, world = false;
    const meshes = (comp) => {
      if (!comp || !comp.enabled || !comp.entity || !comp.entity.enabled || !layersMeet(comp.layers, camLayers)) return;
      for (const mi of comp.meshInstances || []) {
        if (!mi || mi.visible === false || !mi.mesh || !mi.node) continue;
        const bb = mi.aabb;
        if (!bb) continue;
        const h = bb.halfExtents, r = Math.hypot(h.x, h.y, h.z);
        if (!(r > 0) || !isFinite(r)) continue;
        const sg = core.isStage(bb.center.x, bb.center.y, bb.center.z, r, h.x, h.y, h.z, F);
        if (sg) { skipped++; if (sg === 2 || sg === 4) other++; continue; }
        found.push({ mi });
        key += `${mi.mesh.id}:${mi.node._guid || ''};`;
      }
    };
    for (const c of root.findComponents('render')) meshes(c);
    for (const c of root.findComponents('model')) meshes(c);
    for (const g of root.findComponents('gsplat')) {
      if (!g.enabled || !g.entity.enabled || !layersMeet(g.layers, camLayers)) continue;
      const ctr = splatCentres(g);
      let bb = g.customAabb || (g.instance && g.instance.resource && g.instance.resource.aabb) || (g.resource && g.resource.aabb) || null;
      if (!bb) continue;
      // No centres on the CPU (a compressed / streamed splat keeps them in textures): its bounding box.
      const m = g.entity.getWorldTransform().data, c = bb.center;
      const sc = Math.sqrt(Math.max(m[0] * m[0] + m[1] * m[1] + m[2] * m[2], m[4] * m[4] + m[5] * m[5] + m[6] * m[6], m[8] * m[8] + m[9] * m[9] + m[10] * m[10]));
      const wx = m[0] * c.x + m[4] * c.y + m[8] * c.z + m[12], wy = m[1] * c.x + m[5] * c.y + m[9] * c.z + m[13], wz = m[2] * c.x + m[6] * c.y + m[10] * c.z + m[14];
      if (Math.hypot(wx - F.px, wy - F.py, wz - F.pz) <= Math.hypot(bb.halfExtents.x, bb.halfExtents.y, bb.halfExtents.z) * sc) { skipped++; world = true; continue; } // a splat world: no core
      found.push({ g, ctr, m, bb });
      key += `g${g.entity._guid || ''}:${ctr ? ctr.length : 'box'};`;
    }
    const empty = !found.length && !other && !world;   // nothing, or only a floor / a backdrop
    if (C && C.key === key) { C.at = now; C.empty = empty; return C.set; }
    const t0 = performance.now(), cands = [];
    let boxed = 0;
    for (const e of found) {
      if (e.g && e.ctr) { cands.push({ m: e.m, pts: e.ctr, k: Math.floor(e.ctr.length / 3), stride: 3 }); continue; }
      if (e.g) {
        const c = e.bb.center, h = e.bb.halfExtents;
        boxed++;
        cands.push({ m: e.m, min: [c.x - h.x, c.y - h.y, c.z - h.z], max: [c.x + h.x, c.y + h.y, c.z + h.z] });
        continue;
      }
      const mi = e.mi, mesh = mi.mesh, m = mi.node.getWorldTransform().data;
      let P = null, I = null;
      if (!mi.skinInstance) {
        try {
          const pa = [];
          if (mesh.getPositions(pa) >= 3 && pa.length >= 9) {
            P = pa;
            const prim = mesh.primitive && mesh.primitive[0];
            if (prim && prim.indexed) { const ia = []; if (mesh.getIndices(ia) >= 3) I = prim.base || prim.count < ia.length ? ia.slice(prim.base || 0, (prim.base || 0) + prim.count) : ia; }
          }
        } catch (err) { P = null; }
      }
      if (!P) {
        const lb = mesh.aabb;
        if (!lb) continue;
        boxed++;
        cands.push({ m, min: [lb.center.x - lb.halfExtents.x, lb.center.y - lb.halfExtents.y, lb.center.z - lb.halfExtents.z], max: [lb.center.x + lb.halfExtents.x, lb.center.y + lb.halfExtents.y, lb.center.z + lb.halfExtents.z] });
        continue;
      }
      cands.push({ m, P, I });
    }
    const parts = core.sampleSurface(cands, CORE_POINTS, CORE_TRIS);
    const set = parts.length ? { parts, other, note: `${found.length} part(s) read${boxed ? `, ${boxed} by bounding box` : ''}, ${skipped} left out as stage (${other} of them other geometry); ${(performance.now() - t0).toFixed(1)} ms` } : null;
    coreCache.set(st, { at: now, key, set, empty });
    return set;
  }

  // ------------------------------------------------------------ math (the SDK adapter's, verbatim where it has one)
  function mul4(a, b, o) {
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      o[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      o[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      o[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      o[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return o;
  }
  function perspective(vfov, aspect, n, f, o) {
    const t = 1 / Math.tan(vfov / 2);
    o.fill(0);
    o[0] = t / aspect; o[5] = t; o[10] = -(f + n) / (f - n); o[11] = -1; o[14] = (-2 * f * n) / (f - n);
    return o;
  }
  // inline3d-splat-playcanvas.js frustumFromProjection (an infinite far is clamped to the capture far).
  function frustumFromProjection(P) {
    return {
      fov: (2 * Math.atan(1 / P[5])) / DEG,
      aspectRatio: P[5] / P[0],
      nearClip: P[14] / (P[10] - 1),
      farClip: Math.abs(P[10] + 1) < 1e-9 ? 1e4 : P[14] / (P[10] + 1),
    };
  }
  // The engine's own per-axis focal: J1 is a vec2 read per axis (2.23+, GLSL and WGSL alike).
  const nativeFootprint = (src) => /\bJ1\.y\b/.test(src) && !/dxrFocalY/.test(src);
  // inline3d-splat-playcanvas.js patchGsplatFootprint, verbatim.
  function patchGsplatFootprint(src) {
    if (typeof src !== 'string') return { src, ok: false };
    if (src.includes('dxrFocalY')) return { src, ok: true };
    const r1 = /vec2\s+J2\s*=\s*-J1\s*\/\s*vp\.z\s*\*\s*vp\.xy\s*;/;
    const r2 = /0\.0\s*,\s*J1\s*,\s*J2\.y\s*,/;
    if (!r1.test(src) || !r2.test(src)) return { src, ok: false };
    return {
      src: src
        .replace(r1, 'float J1y = (viewport_size.y * matrix_projection[1][1]) / vp.z; /* dxrFocalY */ ' +
          'vec2 J2 = vec2(-J1 / vp.z * vp.x, -J1y / vp.z * vp.y);')
        .replace(r2, '0.0, J1y, J2.y,'),
      ok: true,
    };
  }

  // The same fix in WGSL (WebGPU), for the engine's two splat footprint sites (playcanvas 2.22.3):
  //   the compute projector (GSPLAT_RENDERER_RASTER_GPU_SORT, WebGPU's default; computeSplatCov):
  //     let J1 = focal / vz;  let J2 = -J1 / vz * v.xy;  ...  let tt1 = J1 * w1 + J2.y * w2;
  //     focal = viewportWidth × projMat[0] is a scalar uniform; the y focal is viewportHeight × P[1][1],
  //     and P[1][1] = (viewProj × (w1, 0)).y: w1 is the camera's world Y axis (row 1 of the view
  //     rotation), so viewProj × (w1, 0) is P's column 1 (the depth-range row does not enter);
  //   the raster chunk (GSPLAT_RENDERER_RASTER_CPU_SORT): let focal = <ub>.viewport_size.x * ...; let J1 = focal / vp.z;
  //     let J2 = -J1 / vp.z * vp.xy;  mat3x3f(..., vec3f(0.0, J1, J2.y), ...) — the GLSL shape, with
  //     <ub>.viewport_size / <ub>.matrix_projection (<ub> = the view uniform block, ub_view in 2.22.3).
  // |P[1][1]|: a flipY target negates it, and the engine's single focal never flips; square pixels
  // (viewportWidth × P[0] = viewportHeight × |P[1][1]|) are unchanged by either rewrite. Each site is
  // patched only when ALL its anchors are found; otherwise it is left as is (counted in footprint.seen).
  function patchGsplatFootprintWgsl(src) {
    if (typeof src !== 'string') return { src, ok: false };
    if (src.includes('dxrFocalY')) return { src, ok: true };
    let out = src, ok = false;
    const c1 = /let\s+J2\s*=\s*-J1\s*\/\s*vz\s*\*\s*v\.xy\s*;/, c2 = /let\s+tt1\s*=\s*J1\s*\*\s*w1\s*\+\s*J2\.y\s*\*\s*w2\s*;/;
    if (c1.test(out) && c2.test(out) && /\bviewProj\b/.test(out) && /\bviewportHeight\b/.test(out) && /\blet\s+w1\b/.test(out)) {
      out = out
        .replace(c1, 'let J1y = (viewportHeight * abs((viewProj * vec4f(w1, 0.0)).y)) / vz; /* dxrFocalY */ let J2 = vec2f(-J1 / vz * v.x, -J1y / vz * v.y);')
        .replace(c2, 'let tt1 = J1y * w1 + J2.y * w2;');
      ok = true;
    }
    // The uniform block's name in the FINAL code is the engine's (`uniform.` in the chunk becomes
    // `ub_view.`): taken from the focal line itself, and matrix_projection must live in the same block.
    const r1 = /let\s+J2\s*=\s*-J1\s*\/\s*vp\.z\s*\*\s*vp\.xy\s*;/, r2 = /vec3f\(\s*0\.0\s*,\s*J1\s*,\s*J2\.y\s*\)/;
    const f = /let\s+focal\s*=\s*([A-Za-z_]\w*)\.viewport_size\.x\s*\*\s*center\.projMat00/.exec(out);
    const ub = f && f[1];
    if (ub && r1.test(out) && r2.test(out) && out.includes(`${ub}.matrix_projection`)) {
      out = out
        .replace(r1, `let J1y = (${ub}.viewport_size.y * abs(${ub}.matrix_projection[1][1])) / vp.z; /* dxrFocalY */ let J2 = vec2f(-J1 / vp.z * vp.x, -J1y / vp.z * vp.y);`)
        .replace(r2, 'vec3f(0.0, J1y, J2.y)');
      ok = true;
    }
    return { src: out, ok };
  }

  info(`PlayCanvas adapter armed (core v${core.VERSION})`);
  return { consider };
}
