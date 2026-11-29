// DisplayXR auto-3D — the GL-LEVEL adapter (v0.9.0; the surface v0.9.1; replay v0.9.2). PROTOTYPE, not a product.
//
// `function dxrGl(core)`, a part of the core bundle (build.mjs). The fallback for a WebGL2 canvas whose
// engine no other adapter recognises (Sketchfab's own engine, a hand-written renderer): it converts by
// BEHAVIOUR at the level of the WebGL calls, never by a site list. It never takes a canvas the three.js,
// PlayCanvas or Babylon.js adapter has (core.claims), and yields at once if one of them claims it later.
//
// HOW A FRAME IS DRAWN TWICE. The page keeps drawing its own frame, mono, into its own render targets;
// the adapter wraps the context's methods (own properties of that one context, never a prototype) and
// re-issues the draws that depend on the camera, once per eye:
//   - a CHAIN target is a framebuffer the page draws its picture into: one whose size has the page's
//     aspect and is at least half its size, drawn with the CAMERA (a seed), or any target drawn by a draw
//     that samples a chain texture (bloom mips, TAA history, a resolve), learned as the page draws;
//   - each chain target gets a TWIN (same size, same formats, its attachments twinned), so each eye has a
//     whole pipeline at the page's own resolution: post-processing (SSAO, TAA, bloom, DOF) runs per eye
//     and stays correct, with no seam;
//   - a draw into a chain target runs twice: eye 0 into the page's target, eye 1 into the twin with every
//     chain texture it samples swapped for its twin; a draw to the SCREEN runs once per eye into that eye's
//     own offscreen screen (the page's size, its viewport untouched: gl_FragCoord reads as in 2D), and the
//     two are composed into the halves of the 2:1 side-by-side store (core.realSizeFor) at the frame's end;
//   - everything else (shadow maps, environment / PMREM passes, picking, any target not shaped like the
//     screen that samples no chain texture) is drawn ONCE, as the page drew it.
// THE CAMERA MATRIX is recognised by value (cameraOf): a mat4 uniform in the vertex shader that projects
// (a pure perspective P, or a VP / MVP) and whose x : y focal ratio is the target's aspect (so a square
// spot-light shadow projection is not the camera). Per eye it becomes P_eye · inv(E_eye) [· inv(P) · C]:
// E_eye is the core's located eye in the page camera's space (core.eyePose), and P_eye is the page's own P
// with the runtime's per-eye shears added and its focal made the eye's (display rig: the runtime's own, so the
// virtual display exactly fills each eye's image; camera rig: the page's times the runtime's lean). Its depth
// row is re-fitted per eye (eyeDepth): the page's slab moved by the eye's depth offset, widened to hold the read
// subject from where the eye is, in the page's own depth convention (reversed / infinite far kept); a page's tight
// near plane never cuts the subject for an eye the rig moved nearer. A VP / MVP with no P in the frame gets the
// clip-space form of the same correction (eyeClipFallback).
//
// EXTENSION POINTS (what a GL-level adapter for another renderer changes, e.g. a map engine):
//   GLX.cameraOf(st, pi, target)       which uniform values are the camera (default: by value, above)
//   GLX.isSeedTarget(st, fi)           which framebuffers hold the picture (default: screen-shaped)
//   GLX.isInfinite(pi)                 draws at infinity (skyboxes: gl_Position.xyww): shear only, no eye shift
//   GLX.single(st, pi, target)         a draw that must stay single even on a chain target (default: none)
//   GLX.target(st)                     the convergence target (default: the orbit pivot read from the
//                                      camera's own motion, orbitTick)
// They are plain functions on one object so another engine's file can replace one without forking this.
//
// THE CORE'S MACHINERY, unchanged: one session per document, the go-live cover and the layer after the
// commit, the 2:1 store, wovenState, the rig (decided by the strict object test, on the surface read back
// through the page's own vertex shader: see 'the surface' below, v0.9.1), the convergence tiers (the orbit pivot as the page's target,
// else the estimator over the draws' origins), the depth fade, the out-cover, the guard.
//
// REDRAW EVERY FRAME: the default framebuffer is copied (blit) at the end of every page frame; a session
// frame the page drew nothing for repaints that copy (a viewer that stops drawing once its accumulation
// settles) — or, when the eyes the copy was drawn with have moved or the surface read waits on the page's
// draws, REPLAYS the page's last frame with the current eyes (v0.9.2: see 'REPLAY' below). The copy is also
// the go-live cover's source on flipIdle, the mono frame at turn-off and the out-cover's pixels.
//
// PAGE-VISIBLE: the sentinel's own-property wrappers on the context (sentinel.js GL_HOOKS and, v0.9.2, every
// state-setting call, from its creation; this adapter only attaches handlers to them and the recorder, rec.tap), drawingBufferWidth / drawingBufferHeight own accessors while
// live (they report the page's mono size), the core's
// canvas width / height virtualisation while live, and the store's real size (2:1). Nothing in the DOM
// beyond what the core adds for every engine (the cover, the chip, data-dxr-auto3d).
function dxrGl(core) {
  const { info, warnOnce, now, realW, realH, CANVAS_W, CANVAS_H } = core;
  const ENGINE = 'WebGL';
  const GL2 = typeof WebGL2RenderingContext === 'function' ? WebGL2RenderingContext.prototype : null;
  const apply = Reflect.apply;

  // ------------------------------------------------------------ GL constants (numbers: no prototype reads)
  const FRAMEBUFFER = 0x8D40, DRAW_FB = 0x8CA9, READ_FB = 0x8CA8, TEXTURE_2D = 0x0DE1, TEXTURE0 = 0x84C0;
  const SCISSOR_TEST = 0x0C11, COLOR_BIT = 0x4000, DEPTH_BIT = 0x0100, STENCIL_BIT = 0x0400, NEAREST = 0x2600, LINEAR = 0x2601;
  const COLOR_ATT0 = 0x8CE0, DEPTH_ATT = 0x8D00, STENCIL_ATT = 0x8D20, DEPTH_STENCIL_ATT = 0x821A;
  const ATT_TYPE = 0x8CD0, ATT_NAME = 0x8CD1, ATT_LEVEL = 0x8CD2, RENDERBUFFER = 0x8D41, TEXTURE = 0x1702;
  const RB_W = 0x8D42, RB_H = 0x8D43, RB_FMT = 0x8D44, RB_SAMPLES = 0x8CAB;
  const VERTEX_SHADER = 0x8B31, SHADER_TYPE = 0x8B4F, ACTIVE_UNIFORMS = 0x8B86;
  const TEX_BINDING_2D = 0x8069, ACTIVE_TEXTURE = 0x84E0, FB_BINDING = 0x8CA6, READ_FB_BINDING = 0x8CAA, CURRENT_PROGRAM = 0x8B8D;
  const RB_BINDING = 0x8CA7, VIEWPORT = 0x0BA2, SCISSOR_BOX = 0x0C10, MAX_UNITS = 0x8B4D, MAX_DRAW_BUFFERS = 0x8824, MAX_COLOR_ATT = 0x8CDF;
  const MIN_FILTER = 0x2801, MAG_FILTER = 0x2800, WRAP_S = 0x2802, WRAP_T = 0x2803, CMP_MODE = 0x884C, CMP_FUNC = 0x884D;
  const SAMPLERS = new Set([0x8B5E, 0x8B62, 0x8DCA, 0x8DD2]); // sampler2D, sampler2DShadow, isampler2D, usampler2D (TEXTURE_2D units)

  // ------------------------------------------------------------ small maths (column-major)
  const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  function mul4(a, b, o) {
    o = o || new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  }
  const near = (a, b, e = 1e-4) => Math.abs(a - b) <= e * Math.max(1, Math.abs(a), Math.abs(b));
  // 'P' (a perspective projection: row 3 = [0 0 ±1 0], no x/y cross terms), 'clip' (a VP / MVP: row 3
  // parallel to row 2's direction), 'rigid' / 'affine' (row 3 = [0 0 0 1]), or null.
  function classify(m) {
    if (near(m[3], 0) && near(m[7], 0) && near(m[11], 0) && near(m[15], 1)) {
      const c0 = Math.hypot(m[0], m[1], m[2]), c1 = Math.hypot(m[4], m[5], m[6]), c2 = Math.hypot(m[8], m[9], m[10]);
      const ortho = near(c0, c1, 1e-3) && near(c1, c2, 1e-3) && Math.abs(m[0] * m[4] + m[1] * m[5] + m[2] * m[6]) < 1e-3 * c0 * c1;
      return ortho ? 'rigid' : 'affine';
    }
    const n3 = Math.hypot(m[3], m[7], m[11]), n2 = Math.hypot(m[2], m[6], m[10]);
    if (n3 < 1e-9) return null;
    const cross = Math.hypot(m[6] * m[11] - m[10] * m[7], m[10] * m[3] - m[2] * m[11], m[2] * m[7] - m[6] * m[3]);
    if (n2 < 1e-9 * Math.max(1, n3) || cross < 1e-3 * n2 * n3) {
      if (near(m[3], 0) && near(m[7], 0) && near(Math.abs(m[11]), 1) && near(m[15], 0) && near(m[4], 0) && near(m[1], 0) && near(m[2], 0) && near(m[6], 0)) return 'P';
      return 'clip';
    }
    return null;
  }
  // A perspective P's near / far (GL convention; reversed / infinite: far = near x 1e4) and vertical FOV.
  function frustumOf(P) {
    let n = P[14] / (P[10] - 1), f = P[14] / (P[10] + 1);
    if (!(n > 0)) n = Math.abs(P[14] / (P[10] + 1)) || 0.1;
    if (!(f > n) || !isFinite(f)) f = n * 1e4;
    return { near: n, far: f, fov: 2 * Math.atan(1 / Math.abs(P[5] || 1)), tan: 1 / Math.abs(P[5] || 1), aspect: Math.abs(P[5] / (P[0] || 1)) };
  }
  // The clip-space form of the eye correction, for a VP / MVP with no P to factor out: the eye's shift t
  // (page camera space) and the runtime's extra shear (sx, sy) applied to the rows, x and y focal read
  // off the matrix (|row.xyz| / |row3.xyz|). Depth (row 2) is left as the page made it.
  // V (display rig): the focal becomes the eye's own (V[0], V[5]), as in eyeMatrix.
  function eyeClipFallback(C, t, sx, sy, o, V) {
    o.set(C);
    const n3 = Math.hypot(C[3], C[7], C[11]) || 1;
    let a = Math.hypot(C[0], C[4], C[8]) / n3, b = Math.hypot(C[1], C[5], C[9]) / n3;
    if (V && a > 1e-12 && b > 1e-12) {
      const kx = V[0] / a, ky = V[5] / b;
      for (let k = 0; k < 4; k++) { o[k * 4] *= kx; o[k * 4 + 1] *= ky; }
      a *= kx; b *= ky; C = o.slice();
    }
    for (let k = 0; k < 4; k++) { o[k * 4] -= sx * C[k * 4 + 3]; o[k * 4 + 1] -= sy * C[k * 4 + 3]; }
    o[12] -= a * t[0] * C[15] + sx * t[2] * C[15]; o[13] -= b * t[1] * C[15] + sy * t[2] * C[15];
    o[15] += t[2] * C[15];
    return o;
  }

  // ------------------------------------------------------------ extension points
  const GLX = {
    // The camera matrices of a draw: [[loc, value, kind], ...] among the program's projecting mat4s in the
    // vertex shader whose y : x focal ratio is the target's aspect (2 %; 5 % for a VP / MVP).
    // fi: the target's framebuffer facts (null: the screen). THE PAGE CAMERA, NOT ANOTHER CAMERA OF THE SAME ASPECT
    // (v0.9.1): on a target that is not the page's drawing-buffer size, a projection counts only when its focal is the
    // page camera's (st.g.P, learned from draws to the screen or a target of exactly the drawing buffer's size). Aspect
    // alone cannot tell them apart when the canvas is square: a spot light's square shadow projection then matches a
    // square shadow map, the shadow map was redrawn per eye from the eyes (both eyes' shadows wrong: blocky dark
    // patches on a car body, kept in the 2D picture too, since the page draws its shadow maps only when they change).
    cameraOf(st, pi, aspect, fi) {
      const out = st.camBuf; out.length = 0;
      const ref = fi && !isPictureSize(st, fi) ? st.g.P : null;
      for (const [loc, e] of pi.clip) {
        if (!e.vs) continue;
        const m = e.m;
        let r;
        if (e.kind === 'P') r = Math.abs(m[5] / (m[0] || 1e-9));
        else { const n0 = Math.hypot(m[0], m[4], m[8]), n1 = Math.hypot(m[1], m[5], m[9]); r = n1 / (n0 || 1e-9); }
        if (Math.abs(r / aspect - 1) > (e.kind === 'P' ? 0.02 : 0.05)) continue;
        if (fi && !isPictureSize(st, fi) && !sameFocal(e, ref)) continue;
        out.push(e.loc || loc, e);
      }
      return out;
    },
    // A target that holds the page's picture: the screen's aspect, at least 0.45 x and at most the drawing buffer's size
    // (v0.9.1: the upper bound; a target larger than the screen with its aspect is a coincidence, a power-of-two shadow
    // or environment map on a square canvas, and the picture is drawn at or below the canvas's resolution).
    isSeedTarget: (st, fi) => fi.w > 0 && fi.h > 0 && Math.abs((fi.w / fi.h) / (st.L.w / st.L.h) - 1) < 0.03 && fi.w >= 0.45 * st.L.w && fi.w <= 1.02 * st.L.w + 2 && fi.h <= 1.02 * st.L.h + 2,
    isInfinite: (pi) => pi.infinite,
    single: () => false,
    target: (st) => orbitTarget(st),
  };

  // A target of exactly the page's drawing-buffer size (1 px of rounding): where the page camera's projection is learned.
  const isPictureSize = (st, fi) => Math.abs(fi.w - st.L.w) <= 1 && Math.abs(fi.h - st.L.h) <= 1;
  // Is camera-matrix entry e drawn with the page camera's focal (ref: its P; null: not learned yet, so no)? A P: its
  // x / y focal within 2 %. A VP / MVP: its x / y focal read off the rows (|row.xyz| / |row 3.xyz|) within 5 %.
  function sameFocal(e, ref) {
    if (!ref) return false;
    const m = e.m, fx = Math.abs(ref[0]), fy = Math.abs(ref[5]);
    let ax, ay;
    if (e.kind === 'P') { ax = Math.abs(m[0]); ay = Math.abs(m[5]); }
    else { const n3 = Math.hypot(m[3], m[7], m[11]) || 1; ax = Math.hypot(m[0], m[4], m[8]) / n3; ay = Math.hypot(m[1], m[5], m[9]) / n3; }
    const tol = e.kind === 'P' ? 0.02 : 0.05;
    return Math.abs(ax / fx - 1) <= tol && Math.abs(ay / fy - 1) <= tol;
  }
  const NEAR_LOOSEN = 0.25;
  const DEV = !!core.cfg.dev;
  const states = new Map(); // gl -> st
  let registered = false;

  // ------------------------------------------------------------ entry point (the sentinel's GL signal)
  function consider(canvas, gl, rec) {
    if (core.retired || !GL2 || !(gl instanceof WebGL2RenderingContext) || states.has(gl)) return;
    if (!rec || !rec.slot || !rec.base) return; // only a context the sentinel recorded from its creation (sentinel.js GL_HOOKS)
    if (core.claims(canvas, ENGINE)) { try { rec.unwrap(); } catch (e) { /* ignore */ } return; }
    if (!registered) { registered = true; core.registerEngine(ENGINE); }
    const st = core.newState(ENGINE, canvas, ad);
    st.gl = gl; st.rec = rec;
    st.L = { w: realW(canvas), h: realH(canvas), pr: 1 };
    st.camBuf = [];
    st.g = newGlState(gl);
    st.depth = 0;
    st.sf = newSurf(gl);
    st.r = { cur: [], last: null, over: false, frames: 0, calls: 0, lossy: 0, replays: 0, ms: 0, why: null };
    states.set(gl, st);
    hook(st);
    rec.tap = recTap(st);
    info(`WebGL canvas ${core.desc(canvas)} handed to the GL-level adapter (no engine adapter claimed it): watching its draws`);
    core.notify();
  }
  // Another adapter claimed this canvas (core.newState): back off for good.
  function yieldCanvas(canvas) {
    for (const st of states.values()) {
      if (st.canvas !== canvas || st.dead) continue;
      retire(st, 'an engine adapter claimed the canvas');
    }
  }
  function retire(st, why) {
    if (st.dead) return;
    if (st.active || st.pending || st.armed) core.stand(st, why);
    unhook(st);
    freeSurf(st);
    st.dead = true; st.flatReason = why;
    try { st.rec.unwrap(); } catch (e) { /* ignore */ }
    states.delete(st.gl);
    info(`GL-level adapter left ${core.desc(st.canvas)}: ${why}`);
    core.notify();
  }

  // ------------------------------------------------------------ per-context state
  function newGlState(gl) {
    const g = {
      prog: null, dfb: null, rfb: null, vp: [0, 0, 1, 1], sc: [0, 0, 1, 1], scOn: false, unit: 0, units: [],
      progs: new WeakMap(), fbos: new WeakMap(), chain: new WeakSet(), chainTex: new WeakSet(), texFbo: new WeakMap(),
      twins: new WeakMap(), twinFbos: new WeakMap(), drawBufs: new WeakMap(), noTwin: new WeakSet(),
      frame: newFrame(), frames: 0, camFrames: 0, lastCamFrame: -1, pres: false, queued: false,
      P: null, Pframe: -1, origins: [], aff: new Map(), affPrev: null, tgt: null, tgtAt: 0,
      copy: null, mono: null, internal: 0, drewSince: false, lastViewports: 0, calls: {}, uv: new WeakMap(), replaying: false, drawnKey: null,
    };
    try {
      g.prog = gl.getParameter(CURRENT_PROGRAM);
      g.dfb = gl.getParameter(FB_BINDING); g.rfb = gl.getParameter(READ_FB_BINDING);
      g.vp = Array.from(gl.getParameter(VIEWPORT)); g.sc = Array.from(gl.getParameter(SCISSOR_BOX)); g.scOn = gl.isEnabled(SCISSOR_TEST);
      g.unit = gl.getParameter(ACTIVE_TEXTURE) - TEXTURE0;
      const n = Math.min(32, gl.getParameter(MAX_UNITS) | 0);
      for (let u = 0; u < n; u++) { GL2.activeTexture.call(gl, TEXTURE0 + u); g.units[u] = gl.getParameter(TEX_BINDING_2D); }
      GL2.activeTexture.call(gl, TEXTURE0 + g.unit);
    } catch (e) { /* a lost context: the adapter never qualifies */ }
    return g;
  }
  const newFrame = () => ({ draws: 0, cam: 0, camScreen: 0, camChain: 0, doubled: 0, single: 0, screen: 0, vps: new Set(), clip: {}, drawn: new Set(), at: new Map(), hist: false });

  // Program facts, lazily: the vertex shader's mat4 names, the sampler uniforms and their units, the
  // projecting mat4 values the page has uploaded (by location), the affine ones (for the orbit pivot and
  // the estimator's origins).
  function progInfo(st, p) {
    const g = st.g;
    let pi = g.progs.get(p);
    if (pi) return pi;
    pi = { clip: new Map(), aff: new Map(), vsNames: null, samplers: new Map(), units: new Map(), infinite: false, id: ++progIds };
    g.progs.set(p, pi);
    const gl = st.gl;
    g.internal++;
    try {
      const shs = gl.getAttachedShaders(p) || [];
      for (const sh of shs) {
        if (gl.getShaderParameter(sh, SHADER_TYPE) !== VERTEX_SHADER) continue;
        const src = gl.getShaderSource(sh) || '';
        pi.vsNames = new Set([...src.matchAll(/uniform\s+(?:(?:highp|mediump|lowp)\s+)?mat4\s+(\w+)/g)].map((m) => m[1]));
        pi.infinite = /gl_Position\s*=[^;]*\.xyww/.test(src);
      }
      const n = gl.getProgramParameter(p, ACTIVE_UNIFORMS) | 0;
      for (let i = 0; i < n; i++) {
        const u = gl.getActiveUniform(p, i);
        if (!u || !SAMPLERS.has(u.type)) continue;
        const base = u.name.replace(/\[0\]$/, '');
        for (let k = 0; k < Math.max(1, u.size); k++) {
          const name = u.size > 1 ? `${base}[${k}]` : u.name;
          pi.samplers.set(name, true);
          const l = GL2.getUniformLocation.call(gl, p, name);
          if (l) { const v = gl.getUniform(p, l); pi.units.set(name, typeof v === 'number' ? v : 0); }
        }
      }
    } catch (e) { /* a program we cannot read: treated as no camera, no samplers */ } finally { g.internal--; }
    return pi;
  }
  let progIds = 0;
  const uniKey = (st, loc) => { const n = st.rec.loc.get(loc); return n === undefined ? loc : n; };
  const inVS = (st, pi, loc) => {
    if (!pi.vsNames) return true;
    const name = st.rec.loc.get(loc);
    return name === undefined ? true : pi.vsNames.has(name.replace(/\[.*$/, ''));
  };

  // Framebuffer facts (with it bound to DRAW_FRAMEBUFFER): size and attachments, cached until the page
  // re-attaches something.
  function fboInfo(st, fb) {
    const g = st.g;
    let fi = g.fbos.get(fb);
    if (fi) return fi;
    const gl = st.gl;
    fi = { w: 0, h: 0, atts: [] };
    g.internal++;
    try {
      const nCol = Math.min(8, gl.getParameter(MAX_COLOR_ATT) | 0);
      const points = [];
      for (let i = 0; i < nCol; i++) points.push(COLOR_ATT0 + i);
      points.push(DEPTH_STENCIL_ATT, DEPTH_ATT, STENCIL_ATT);
      for (const a of points) {
        const type = gl.getFramebufferAttachmentParameter(DRAW_FB, a, ATT_TYPE);
        if (!type) continue;
        const obj = gl.getFramebufferAttachmentParameter(DRAW_FB, a, ATT_NAME);
        if (!obj) continue;
        if (a === DEPTH_ATT || a === STENCIL_ATT) { if (fi.atts.some((x) => x.a === DEPTH_STENCIL_ATT && x.obj === obj)) continue; }
        const e = { a, kind: type === TEXTURE ? 'tex' : 'rb', obj, level: type === TEXTURE ? gl.getFramebufferAttachmentParameter(DRAW_FB, a, ATT_LEVEL) : 0 };
        if (e.kind === 'tex') {
          const sp = st.rec.tex.get(obj);
          const sz = sp ? (sp.k === 'sto' ? [sp.w >> e.level, sp.h >> e.level] : sp.l[e.level] ? [sp.l[e.level][1], sp.l[e.level][2]] : null) : null;
          e.spec = sp || null;
          if (sz && !fi.w) { fi.w = sz[0]; fi.h = sz[1]; }
          g.texFbo.set(obj, fb);
        } else {
          const prev = gl.getParameter(RB_BINDING);
          GL2.bindRenderbuffer.call(gl, RENDERBUFFER, obj);
          e.rb = [gl.getRenderbufferParameter(RENDERBUFFER, RB_SAMPLES) | 0, gl.getRenderbufferParameter(RENDERBUFFER, RB_FMT), gl.getRenderbufferParameter(RENDERBUFFER, RB_W), gl.getRenderbufferParameter(RENDERBUFFER, RB_H)];
          GL2.bindRenderbuffer.call(gl, RENDERBUFFER, prev);
          if (!fi.w) { fi.w = e.rb[2]; fi.h = e.rb[3]; }
        }
        fi.atts.push(e);
      }
    } catch (e) { /* unreadable: not a chain candidate */ } finally { g.internal--; }
    g.fbos.set(fb, fi);
    return fi;
  }
  function markChain(st, fb) {
    const g = st.g;
    if (g.chain.has(fb)) return;
    g.chain.add(fb);
    const fi = g.fbos.get(fb);
    if (fi) for (const e of fi.atts) if (e.kind === 'tex') g.chainTex.add(e.obj);
  }
  // Does this draw sample a chain texture? (the program's sampler uniforms' units, TEXTURE_2D bindings)
  function samplesChain(st, pi) {
    const g = st.g;
    for (const u of pi.units.values()) { const t = g.units[u]; if (t && g.chainTex.has(t)) return true; }
    return false;
  }

  // ------------------------------------------------------------ twins (live only)
  function twinTex(st, tex) {
    const g = st.g, gl = st.gl;
    let t = g.twins.get(tex);
    if (t) return t;
    const sp = st.rec.tex.get(tex);
    if (!sp) return null;
    t = gl.createTexture();
    const prev = g.units[g.unit] || null;
    GL2.bindTexture.call(gl, TEXTURE_2D, t);
    if (sp.k === 'sto') GL2.texStorage2D.call(gl, TEXTURE_2D, sp.levels, sp.ifmt, sp.w, sp.h);
    else for (const lv of Object.keys(sp.l)) { const a = sp.l[lv]; GL2.texImage2D.call(gl, TEXTURE_2D, +lv, a[0], a[1], a[2], 0, a[3], a[4], null); }
    // the page's sampling state, read from its texture
    GL2.bindTexture.call(gl, TEXTURE_2D, tex);
    const params = [MIN_FILTER, MAG_FILTER, WRAP_S, WRAP_T, CMP_MODE, CMP_FUNC].map((k) => [k, gl.getTexParameter(TEXTURE_2D, k)]);
    GL2.bindTexture.call(gl, TEXTURE_2D, t);
    for (const [k, v] of params) if (typeof v === 'number') GL2.texParameteri.call(gl, TEXTURE_2D, k, v);
    GL2.bindTexture.call(gl, TEXTURE_2D, prev);
    g.twins.set(tex, t);
    (st.made || (st.made = [])).push(t);
    return t;
  }
  function twinRb(st, rb, spec) {
    const g = st.g, gl = st.gl;
    let t = g.twins.get(rb);
    if (t) return t;
    t = gl.createRenderbuffer();
    const prev = gl.getParameter(RB_BINDING);
    GL2.bindRenderbuffer.call(gl, RENDERBUFFER, t);
    if (spec[0] > 0) GL2.renderbufferStorageMultisample.call(gl, RENDERBUFFER, spec[0], spec[1], spec[2], spec[3]);
    else GL2.renderbufferStorage.call(gl, RENDERBUFFER, spec[1], spec[2], spec[3]);
    GL2.bindRenderbuffer.call(gl, RENDERBUFFER, prev);
    g.twins.set(rb, t);
    (st.made || (st.made = [])).push(t);
    return t;
  }
  // The twin of a chain framebuffer (attachments twinned, the page's draw buffers), or null when one of
  // its attachments cannot be twinned (a texture specified in a way the recorder did not see): that
  // target is then drawn once, and the right eye reads the left eye's picture there (logged once).
  function twinFbo(st, fb) {
    const g = st.g, gl = st.gl;
    if (g.noTwin.has(fb)) return null;
    let t = g.twinFbos.get(fb);
    if (t) return t;
    const fi = fboInfo(st, fb);
    g.internal++;
    try {
      const objs = [];
      for (const e of fi.atts) {
        const o = e.kind === 'tex' ? twinTex(st, e.obj) : twinRb(st, e.obj, e.rb);
        if (!o) { g.noTwin.add(fb); warnOnce('gl-notwin', 'GL-level: a render target could not be twinned (texture specified before the recorder saw it): that pass is drawn once'); return null; }
        objs.push(o);
      }
      t = gl.createFramebuffer();
      GL2.bindFramebuffer.call(gl, DRAW_FB, t);
      fi.atts.forEach((e, i) => {
        if (e.kind === 'tex') GL2.framebufferTexture2D.call(gl, DRAW_FB, e.a, TEXTURE_2D, objs[i], e.level);
        else GL2.framebufferRenderbuffer.call(gl, DRAW_FB, e.a, RENDERBUFFER, objs[i]);
      });
      const db = g.drawBufs.get(fb);
      if (db) GL2.drawBuffers.call(gl, db);
      GL2.bindFramebuffer.call(gl, DRAW_FB, g.dfb);
      g.twinFbos.set(fb, t);
      (st.made || (st.made = [])).push(t);
      return t;
    } catch (e) { g.noTwin.add(fb); return null; } finally { g.internal--; }
  }
  function disposeTwins(st) {
    const g = st.g, gl = st.gl;
    // WeakMaps cannot be walked: the twins made are kept in a list for this.
    for (const o of st.made || []) { try { if (o instanceof WebGLTexture) gl.deleteTexture(o); else if (o instanceof WebGLRenderbuffer) gl.deleteRenderbuffer(o); else gl.deleteFramebuffer(o); } catch (e) { /* ignore */ } }
    st.made = [];
    g.twins = new WeakMap(); g.twinFbos = new WeakMap(); g.noTwin = new WeakSet();
  }

  // ------------------------------------------------------------ the per-eye camera matrices
  // Eye i's matrix for a camera uniform value m of kind 'P' or 'clip'. Before the views (or flat under
  // the cover), the page's own value.
  const eyeOut = [new Float32Array(16), new Float32Array(16)], tmpA = new Float32Array(16), tmpB = new Float32Array(16);
  //
  // THE EYE'S FRUSTUM (v0.9.2, the display rig on the panel 2026-11-28). x / y: on the DISPLAY rig the eye's image is exactly the virtual display seen from
  // that eye (the runtime's off-axis projection: its focal AND its shear), so the display's corners land on the
  // image's corners for any eye position. Until then the eyes kept the page's focal and got only the runtime's shear: right
  // only when the eye happened to sit at the page camera's distance from the display; with the eyes nearer (a
  // viewer at 0.6 m and a portal 22 units off) the picture was zoomed in by d / ez and the display centre slid off
  // the image centre by (1 - d / ez) x the eye's offset (the panel 2026-11-28, eyes 13 cm above the canvas centre:
  // 0.44 of the half-height). On the camera rig the page's focal times the runtime's lean, as before.
  // DEPTH (rows 2 / 3): the page's own planes were kept, i.e. measured from the moved eye: a viewer that fits its near
  // plane tightly round the model (Sketchfab: ~0.9 x the distance to the model's front) then cut the model wherever the
  // eye stood nearer than the page camera (the display rig puts it several units nearer): the panel saw the car's
  // interior in one eye and no car in the other. Now (eyeDepth) each eye gets planes that hold the page's slab in
  // the world (the page's near / far moved by the eye's own depth offset, so a depth buffer still means what the page's
  // passes think it means up to that offset) widened to hold the read subject from where the eye actually is. The
  // page's planes only ever widen; nothing is clipped by them. The depth convention (which end maps to -1 / +1,
  // reversed or infinite far) is kept: the new row maps the eye's planes onto the values the page's planes had.
  function eyeMatrix(st, i, e, pi) {
    const m = e.m, o = eyeOut[i];
    if (!st.haveViews) { o.set(m); return o; }
    const E = core.eyePose(st, i, null) || IDENT;
    const V = st.V[i].proj;
    // the runtime's ABSOLUTE focal: on the display rig, and on a rig in camera form between the page camera and the
    // display rig (core rigFlatten / rigMorph: st.rigs.morph, a field of view of its own at every blend of the dolly)
    const disp = !!(st.rig && (st.rig.type === 'display' || (st.rigs && st.rig === st.rigs.morph)));
    const P = e.kind === 'P' ? m : st.g.P;
    if (!P) {
      eyeClipFallback(m, [E[12], E[13], E[14]], V[8], V[9], o, disp && core.T.glEyeFocal !== false ? V : null);
      eyeDepth(st, i, E, null, o, m, null);
      return o;
    }
    let kx, ky;
    if (disp && core.T.glEyeFocal !== false) { kx = Math.abs(P[0]) > 1e-12 ? V[0] / Math.abs(P[0]) : 1; ky = Math.abs(P[5]) > 1e-12 ? V[5] / Math.abs(P[5]) : 1; }
    else {
      const fy = st.rig && st.rig.type === 'camera' && st.rig.verticalFov > 0 ? 1 / Math.tan(st.rig.verticalFov / 2) : 0;
      kx = ky = fy > 0 && V[5] > 0 ? Math.min(2, Math.max(0.5, V[5] / fy)) : 1; // the runtime's focal change (a lean in), as a ratio
    }
    // P_eye: the page's P, its focal scaled to the eye's, the runtime's shears added (signed as the page's axes:
    // a page that flips y into a render target keeps its flip).
    tmpA.set(P); tmpA[0] *= kx; tmpA[5] *= ky; tmpA[8] += V[8] * (P[0] < 0 ? -1 : 1); tmpA[9] += V[9] * (P[5] < 0 ? -1 : 1);
    if (GLX.isInfinite(pi)) { // at infinity: the shear only (no eye shift reaches a skybox)
      if (e.kind === 'P') { o.set(tmpA); return o; }
    }
    const inv = invRigid(E, tmpB); // inv(E): a rigid eye pose
    const fr = frXY[i]; fr[0] = tmpA[0]; fr[1] = tmpA[8]; fr[2] = tmpA[5]; fr[3] = tmpA[9];
    mul4(tmpA, inv, o);
    if (e.kind === 'P') { eyeDepth(st, i, E, P, o, null, fr); return o; }
    // VP / MVP with the frame's P: P_eye · inv(E) · inv(P) · C
    const iP = st.g.Pinv || (st.g.Pinv = core.invert4(P));
    mul4(o, iP, tmpA); mul4(tmpA, m, o);
    eyeDepth(st, i, E, P, o, null, fr);
    return o;
  }
  // The page's depth mapping as ndc(D) = -a + b / D (D: distance along the view axis; GL clip, w = D): from a
  // perspective P (a = P[10], b = P[14]), or recovered from a VP / MVP C whose w row is -z_view of an affine model
  // (row 2 = -a · row 3 + b · [0 0 0 1]). null when the matrix is not of that form.
  function depthMap(P, C) {
    if (P) return Math.abs(P[11] + 1) < 1e-4 && Math.abs(P[3]) < 1e-6 && Math.abs(P[7]) < 1e-6 ? { a: P[10], b: P[14] } : null;
    const r3 = Math.hypot(C[3], C[7], C[11]);
    if (!(r3 > 1e-12)) return null;
    const a = -(C[2] * C[3] + C[6] * C[7] + C[10] * C[11]) / (r3 * r3);
    // the row must really be a multiple of row 3 plus a constant (else it is not a plain perspective depth)
    if (Math.hypot(C[2] + a * C[3], C[6] + a * C[7], C[10] + a * C[11]) > 1e-4 * Math.hypot(C[2], C[6], C[10], 1e-9)) return null;
    return { a, b: C[14] + a * C[15] };
  }
  // Eye i's planes and the depth row that maps them (see eyeMatrix). Cached per eye on the eye's pose and the
  // page's mapping, so the parts are walked once per eye per change, not per draw.
  const frXY = [new Float64Array(4), new Float64Array(4)]; // the eye's x / y projection terms (P_eye[0], [8], [5], [9])
  const depthCache = [{ key: new Float64Array(8), n: 0, f: 0, ok: false }, { key: new Float64Array(8), n: 0, f: 0, ok: false }];
  function eyeDepth(st, i, E, P, o, C, fr) {
    if (core.T.eyeDepth === false) return;
    const map = P ? depthMap(P, null) : depthMap(null, C);
    if (!map) return;
    const { a, b } = map;
    // the page's slab: the D where ndc = -1 and +1 (either order: reversed depth), far possibly infinite
    const d1 = b / (a - 1), d2 = b / (a + 1);
    let Dn, Df;
    if (d1 > 0 && d2 > 0 && isFinite(d1) && isFinite(d2)) { Dn = Math.min(d1, d2); Df = Math.max(d1, d2); }
    else if (d1 > 0 && isFinite(d1)) { Dn = d1; Df = Infinity; } else if (d2 > 0 && isFinite(d2)) { Dn = d2; Df = Infinity; } else return;
    const vN = -a + b / Dn, vF = isFinite(Df) ? -a + b / Df : -a;
    const S = st.sf, set = S && (S.frozen && S.frozen !== true ? S.frozen : S.set);
    const c = depthCache[i], K = c.key;
    const sig = set ? set.parts.length + (S.Dframe || 0) * 1e3 : -1;
    if (c.ok && K[0] === E[12] && K[1] === E[13] && K[2] === E[14] && K[3] === a && K[4] === b && K[5] === sig && K[6] === E[8] && K[7] === E[9]) { applyDepth(o, c.A, c.B); return; }
    K[0] = E[12]; K[1] = E[13]; K[2] = E[14]; K[3] = a; K[4] = b; K[5] = sig; K[6] = E[8]; K[7] = E[9];
    // the eye's depth axis in the page camera's space: D_eye(p) = -(row 2 of inv(E)) · p
    const r0 = E[8], r1 = E[9], r2 = E[10], rt = -(E[8] * E[12] + E[9] * E[13] + E[10] * E[14]);
    // the page's planes where they cross the page's axis, as depths along the eye's axis (axis-parallel eye: D + E14)
    let n = r2 * Dn - rt, f = isFinite(Df) ? r2 * Df - rt : Infinity;
    if (!(n > 0)) n = Infinity;
    // the read subject from this eye: its surface points (the set the object test and the glass use, ~2 k points, live
    // pose) that fall inside the eye's frustum (10 % margin; a point behind the eye or off the image cannot be cut by
    // its near plane), their depth along the eye's axis, and a margin below for what the sample missed
    let sn = Infinity, sf = 0;
    if (set) {
      const X = [E[0], E[1], E[2], -(E[0] * E[12] + E[1] * E[13] + E[2] * E[14])], Y = [E[4], E[5], E[6], -(E[4] * E[12] + E[5] * E[13] + E[6] * E[14])];
      for (const q of set.parts) {
        const M = q.m, P3 = q.pts, s4 = q.stride || 3;
        const row = (R) => [R[0] * M[0] + R[1] * M[1] + R[2] * M[2], R[0] * M[4] + R[1] * M[5] + R[2] * M[6], R[0] * M[8] + R[1] * M[9] + R[2] * M[10], R[0] * M[12] + R[1] * M[13] + R[2] * M[14] + R[3]];
        const z = row([r0, r1, r2, rt]), xr = row(X), yr = row(Y);
        for (let j = 0, end = q.k * s4; j < end; j += s4) {
          const px = P3[j], py = P3[j + 1], pz = P3[j + 2];
          const D = -(z[0] * px + z[1] * py + z[2] * pz + z[3]);
          if (!(D > 0)) continue;
          if (fr) {
            const xe = xr[0] * px + xr[1] * py + xr[2] * pz + xr[3], ye = yr[0] * px + yr[1] * py + yr[2] * pz + yr[3];
            if (Math.abs((fr[0] * xe - fr[1] * D) / D) > 1.1 || Math.abs((fr[2] * ye - fr[3] * D) / D) > 1.1) continue;
          }
          if (D < sn) sn = D;
          if (D > sf) sf = D;
        }
      }
    }
    if (isFinite(sn)) n = Math.min(n, 0.8 * sn);
    if (sf > 0 && isFinite(f)) f = Math.max(f, 1.1 * sf);
    if (!(n > 0) || !isFinite(n)) n = 0.05 * Dn;
    if (!(f > n * 1.0001)) f = n * 1e3;
    // ndc(D) = -A + B / D with ndc(n) = vN, ndc(f) = vF
    const B = (vN - vF) / (1 / n - (isFinite(f) ? 1 / f : 0)), A = B / n - vN;
    c.A = A; c.B = B; c.n = n; c.f = f; c.ok = true; c.Dn = Dn; c.Df = Df;
    applyDepth(o, A, B);
  }
  // row 2 := -A · row 3 + B · [0 0 0 1]  (z_clip = -A w + B, w = the eye's distance)
  function applyDepth(o, A, B) { o[2] = -A * o[3]; o[6] = -A * o[7]; o[10] = -A * o[11]; o[14] = -A * o[15] + B; }
  function invRigid(E, o) {
    // transpose the rotation, t' = -R^T t
    o[0] = E[0]; o[1] = E[4]; o[2] = E[8]; o[3] = 0;
    o[4] = E[1]; o[5] = E[5]; o[6] = E[9]; o[7] = 0;
    o[8] = E[2]; o[9] = E[6]; o[10] = E[10]; o[11] = 0;
    o[12] = -(E[0] * E[12] + E[1] * E[13] + E[2] * E[14]);
    o[13] = -(E[4] * E[12] + E[5] * E[13] + E[6] * E[14]);
    o[14] = -(E[8] * E[12] + E[9] * E[13] + E[10] * E[14]);
    o[15] = 1;
    return o;
  }

  // ------------------------------------------------------------ the hooks
  // Attached to the sentinel's wrappers (rec.slot, installed on the context when it was created, so calls
  // through method references the engine cached are seen too); `o` is the page's call as it would run
  // without us (rec.base). st.g.internal > 0: our own calls, passed straight through.
  const HOOKS = ['useProgram', 'bindFramebuffer', 'viewport', 'scissor', 'enable', 'disable', 'activeTexture', 'bindTexture',
    'uniformMatrix4fv', 'uniform1i', 'uniform1iv', 'drawBuffers', 'framebufferTexture2D', 'framebufferRenderbuffer', 'texImage2D',
    'generateMipmap', 'clear', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi', 'blitFramebuffer',
    'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
  function hook(st) {
    const g = st.g, rec = st.rec;
    for (const name of HOOKS) {
      const o = rec.base[name], h = HANDLERS[name];
      if (typeof o !== 'function' || !h) continue;
      rec.slot[name] = (self, args) => {
        if (g.internal > 0 || st.dead) return apply(o, self, args);
        if (DEV) g.calls[name] = (g.calls[name] || 0) + 1;
        return h(st, o, self, args);
      };
    }
  }
  function unhook(st) {
    unvirtualizeBuffer(st);
    for (const name of HOOKS) delete st.rec.slot[name];
  }
  const live = (st) => st.active && !st.releasing;

  const HANDLERS = {
    useProgram(st, o, gl, a) { st.g.prog = a[0]; return apply(o, gl, a); },
    bindFramebuffer(st, o, gl, a) {
      const g = st.g;
      if (a[0] === FRAMEBUFFER || a[0] === DRAW_FB) g.dfb = a[1];
      if (a[0] === FRAMEBUFFER || a[0] === READ_FB) g.rfb = a[1];
      return apply(o, gl, a);
    },
    viewport(st, o, gl, a) { const v = st.g.vp; v[0] = a[0]; v[1] = a[1]; v[2] = a[2]; v[3] = a[3]; return apply(o, gl, a); },
    scissor(st, o, gl, a) { const v = st.g.sc; v[0] = a[0]; v[1] = a[1]; v[2] = a[2]; v[3] = a[3]; return apply(o, gl, a); },
    enable(st, o, gl, a) { if (a[0] === SCISSOR_TEST) st.g.scOn = true; return apply(o, gl, a); },
    disable(st, o, gl, a) { if (a[0] === SCISSOR_TEST) st.g.scOn = false; return apply(o, gl, a); },
    activeTexture(st, o, gl, a) { st.g.unit = a[0] - TEXTURE0; return apply(o, gl, a); },
    bindTexture(st, o, gl, a) { if (a[0] === TEXTURE_2D) st.g.units[st.g.unit] = a[1]; return apply(o, gl, a); },
    uniformMatrix4fv(st, o, gl, a) {
      const g = st.g, loc = a[0], d = a[2];
      if (g.prog && loc && d && typeof d.length === 'number') {
        const off = a[3] | 0, len = a[4] ? a[4] : d.length - off;
        const pi = progInfo(st, g.prog);
        if (len === 16) {
          // keyed by the uniform's NAME when known: a page that asks for a location again every frame gets a new
          // location object each time (keyed by object, the stale first value stayed and the camera's motion was
          // never seen: no orbit pivot, the estimator stuck on the intro's first frames); e.loc is the latest object
          const key = uniKey(st, loc);
          let e = pi.clip.get(key) || pi.aff.get(key);
          const m = e ? e.m : new Float32Array(16);
          for (let i = 0; i < 16; i++) m[i] = d[off + i];
          if (a[1]) { for (let r = 0; r < 4; r++) for (let c = r + 1; c < 4; c++) { const x = m[c * 4 + r]; m[c * 4 + r] = m[r * 4 + c]; m[r * 4 + c] = x; } }
          const kind = classify(m);
          if (kind === 'P' || kind === 'clip') { pi.aff.delete(key); if (!e || e.kind !== kind || !pi.clip.has(key)) pi.clip.set(key, e = { m, kind, vs: inVS(st, pi, loc) }); e.loc = loc; }
          else { pi.clip.delete(key); if (kind === 'rigid' && inVS(st, pi, loc)) { pi.aff.set(key, e = { m, kind }); e.loc = loc; } else pi.aff.delete(key); }
        } else { const key = uniKey(st, loc); pi.clip.delete(key); pi.aff.delete(key); }
      }
      return apply(o, gl, a);
    },
    uniform1i(st, o, gl, a) {
      const g = st.g;
      if (g.prog && a[0]) { const pi = progInfo(st, g.prog), name = st.rec.loc.get(a[0]); if (name !== undefined && pi.samplers.has(name)) pi.units.set(name, a[1] | 0); }
      return apply(o, gl, a);
    },
    uniform1iv(st, o, gl, a) {
      const g = st.g;
      if (g.prog && a[0] && a[1]) {
        const pi = progInfo(st, g.prog), name = st.rec.loc.get(a[0]);
        if (name !== undefined) { const base = name.replace(/\[0\]$/, ''); for (let i = 0; i < a[1].length; i++) { const n = i === 0 && pi.samplers.has(name) ? name : `${base}[${i}]`; if (pi.samplers.has(n)) pi.units.set(n, a[1][i] | 0); } }
      }
      return apply(o, gl, a);
    },
    drawBuffers(st, o, gl, a) {
      const g = st.g;
      if (g.dfb) { g.drawBufs.set(g.dfb, Array.from(a[0])); const t = g.twinFbos.get(g.dfb); if (t) { g.internal++; try { GL2.bindFramebuffer.call(gl, DRAW_FB, t); GL2.drawBuffers.call(gl, a[0]); GL2.bindFramebuffer.call(gl, DRAW_FB, g.dfb); } finally { g.internal--; } } }
      return apply(o, gl, a);
    },
    framebufferTexture2D(st, o, gl, a) { return refb(st, o, gl, a); },
    framebufferRenderbuffer(st, o, gl, a) { return refb(st, o, gl, a); },
    texImage2D(st, o, gl, a) {
      const r = apply(o, gl, a);
      const g = st.g, tex = g.units[g.unit];
      const tw = tex && g.twins.get(tex);
      if (tw && a[0] === TEXTURE_2D && a.length >= 8 && typeof a[3] === 'number') {
        g.internal++;
        try { GL2.bindTexture.call(gl, TEXTURE_2D, tw); GL2.texImage2D.call(gl, TEXTURE_2D, a[1], a[2], a[3], a[4], 0, a[6], a[7], null); GL2.bindTexture.call(gl, TEXTURE_2D, tex); } finally { g.internal--; }
        g.fbos = new WeakMap(); // sizes changed: re-read every framebuffer
      }
      return r;
    },
    generateMipmap(st, o, gl, a) {
      const r = apply(o, gl, a);
      const g = st.g, tex = g.units[g.unit], tw = tex && a[0] === TEXTURE_2D && g.twins.get(tex);
      if (tw && live(st)) { g.internal++; try { GL2.bindTexture.call(gl, TEXTURE_2D, tw); GL2.generateMipmap.call(gl, TEXTURE_2D); GL2.bindTexture.call(gl, TEXTURE_2D, tex); } finally { g.internal--; } }
      return r;
    },
    clear(st, o, gl, a) { return onClear(st, o, gl, a); },
    clearBufferfv(st, o, gl, a) { return onClear(st, o, gl, a); },
    clearBufferiv(st, o, gl, a) { return onClear(st, o, gl, a); },
    clearBufferuiv(st, o, gl, a) { return onClear(st, o, gl, a); },
    clearBufferfi(st, o, gl, a) { return onClear(st, o, gl, a); },
    blitFramebuffer(st, o, gl, a) { return onBlit(st, o, gl, a); },
    drawArrays(st, o, gl, a) { const r = onDraw(st, o, gl, a); if (st.g.sdraw) surfAfter(st, gl, a, 'A'); return r; },
    drawElements(st, o, gl, a) { const r = onDraw(st, o, gl, a); if (st.g.sdraw) surfAfter(st, gl, a, 'E'); return r; },
    drawArraysInstanced(st, o, gl, a) { const r = onDraw(st, o, gl, a); if (st.g.sdraw) surfAfter(st, gl, a, 'I'); return r; },
    drawElementsInstanced(st, o, gl, a) { const r = onDraw(st, o, gl, a); if (st.g.sdraw) surfAfter(st, gl, a, 'I'); return r; },
    drawRangeElements(st, o, gl, a) { const r = onDraw(st, o, gl, a); if (st.g.sdraw) surfAfter(st, gl, a, 'R'); return r; },
  };
  // The page re-attached something to the bound framebuffer: its facts are read again; a twin is rebuilt.
  function refb(st, o, gl, a) {
    const r = apply(o, gl, a);
    const g = st.g, fb = a[0] === READ_FB ? g.rfb : g.dfb;
    if (g.trace) g.trace.push({ attach: `${fb ? idOf(fb) : '-'} ${a[1].toString(16)} <- ${a[3] ? idOf(a[3]) : 'null'}` });
    if (fb) {
      g.fbos.delete(fb);
      const t = g.twinFbos.get(fb);
      if (t) { g.twinFbos.delete(fb); g.internal++; try { gl.deleteFramebuffer(t); } finally { g.internal--; } }
      if (g.chain.has(fb)) { g.chain.delete(fb); markChainLater(st, fb); }
    }
    return r;
  }
  function markChainLater(st, fb) { (st.rechain || (st.rechain = new Set())).add(fb); }

  // ------------------------------------------------------------ frames
  function noteScreen(st) {
    const g = st.g;
    if (g.replaying) return; // a replay ends where replayFrame says, synchronously
    g.pres = true;
    if (!g.queued) { g.queued = true; queueMicrotask(() => { g.queued = false; frameEnd(st); }); }
  }
  // The end of a page frame (the microtask after a draw to the screen): still the drawing task, so the
  // default framebuffer is readable (the go-live cover, the out-cover, the copy).
  function frameEnd(st) {
    const g = st.g;
    if (!g.pres || st.dead) return;
    g.pres = false;
    const f = g.frame;
    g.frames++;
    recFrame(st, f);
    if (f.cam > 0) { g.camFrames++; g.lastCamFrame = g.frames; }
    g.lastViewports = f.vps.size;
    st.lastFrame = f;
    g.frame = newFrame();
    if (g.trace) { st.lastTrace = g.trace; g.trace = null; }
    if (g.traceNext) { g.traceNext = false; g.trace = []; }
    orbitTick(st);
    surfFrame(st);
    if (st.sf) st.sf.waitPage = surfWants(st); // the object test waits on the read (the rig flat until it decides): a larger budget
    if (!st.active) {
      g.drawnKey = null;
      if (!st.pending && !st.armed) st.L = { w: realW(st.canvas), h: realH(st.canvas), pr: 1 };
      core.considerActivation(st);
      // g.mono is the picture a later go-live starts from (wake, flipIdle, firstDraw). A canvas that has been live keeps it
      // current through every 2D frame the page draws: an on-demand viewer that then stops drawing would otherwise start
      // its next go-live from the frame of the FIRST one (the panel 2026-11-28: the car blown up, flat, coming back to 3D
      // after a zoom). Canvases never live pay nothing (no g.mono yet).
      if (st.pending || st.armed || g.mono) copyBuffer(st, 'mono');
      if (st.armed) core.flip(st);
      return;
    }
    if (st.releasing) return;
    if (g.scrDirty) { g.scrDirty = false; composeScreens(st); }
    copyBuffer(st, 'copy');
    g.drewSince = true;
    if (f.cam > 0 && f.doubled > 0) g.drawnKey = eyeKey(st);
    if (f.cam > 0 && f.doubled > 0) {
      if (st.haveViews) st.stats.stereo++;
      else { st.stats.flat++; if (st.stats.twoView > 0) st.stats.flatAfterEyes++; }
    }
    core.drew(st);
    if (st.outCoverDue) { g.internal++; st.depth++; try { core.takeOutCover(st); } finally { st.depth--; g.internal--; } }
  }

  // ------------------------------------------------------------ the draw
  function onDraw(st, o, gl, a) {
    const g = st.g, f = g.frame;
    f.draws++;
    g.sdraw = null;
    const tgt = g.dfb, prog = g.prog;
    if (!prog) return apply(o, gl, a);
    const pi = progInfo(st, prog);
    let chain = false, fi = null;
    if (tgt) {
      chain = g.chain.has(tgt);
      if (!chain) {
        fi = fboInfo(st, tgt);
        const aspect = fi.w > 0 ? fi.w / fi.h : 1;
        const cam = pi.clip.size ? GLX.cameraOf(st, pi, aspect, fi) : st.camBuf;
        if ((cam.length && GLX.isSeedTarget(st, fi)) || samplesChain(st, pi) || (st.rechain && st.rechain.has(tgt))) { markChain(st, tgt); chain = true; if (st.rechain) st.rechain.delete(tgt); }
      }
    } else noteScreen(st);
    if (chain) { const i3 = fi || (fi = fboInfo(st, tgt)); for (const e of i3.atts) if (e.kind === 'tex' && !g.chainTex.has(e.obj)) { g.chainTex.add(e.obj); g.texFbo.set(e.obj, tgt); } }
    // HISTORY (v0.9.2): a chain texture sampled before anything drew into it this frame is last frame's (a TAA /
    // accumulation history): in a replay it is substituted (historySub)
    if (!f.hist && pi.units.size) for (const u of pi.units.values()) { const tx = g.units[u]; if (tx && g.chainTex.has(tx)) { const fb = g.texFbo.get(tx); if (fb && fb !== tgt && !f.drawn.has(fb)) { f.hist = true; break; } } }
    if (tgt) { f.drawn.add(tgt); f.at.set(tgt, f.draws); }
    // The camera: by value, for this target's aspect (the page's believed screen for the default framebuffer).
    let aspect = st.L.w / (st.L.h || 1);
    if (tgt) { const i2 = fi || fboInfo(st, tgt); if (i2.w > 0 && i2.h > 0) aspect = i2.w / i2.h; } else if (g.vp[2] > 0 && g.vp[3] > 0) aspect = g.vp[2] / g.vp[3];
    const cam = pi.clip.size && (chain || !tgt) ? GLX.cameraOf(st, pi, aspect, tgt ? fi || fboInfo(st, tgt) : null) : (st.camBuf.length = 0, st.camBuf);
    if (cam.length && st.sf && st.sf.on) g.sdraw = pi; // a camera draw: its vertices may be read back once (surfAfter)
    if (DEV && pi.clip.size && f.draws < 4000) { // diagnostics (dev builds only) (state().renderers[].gl.last.clip): what projecting matrices the draws carry, per target size
      const key = (tgt ? `${(fi || fboInfo(st, tgt)).w}x${(fi || fboInfo(st, tgt)).h}` : 'screen') + (chain ? '*' : '');
      for (const e of pi.clip.values()) { const k = `${key} ${e.kind}${e.vs ? '' : '(fs)'} ${(e.kind === 'P' ? Math.abs(e.m[5] / (e.m[0] || 1)) : Math.hypot(e.m[1], e.m[5], e.m[9]) / (Math.hypot(e.m[0], e.m[4], e.m[8]) || 1)).toFixed(3)}`; f.clip[k] = (f.clip[k] || 0) + 1; }
    }
    if (cam.length) {
      f.cam++;
      f.vps.add((tgt ? 'fb:' : 'screen:') + g.vp.join(','));
      if (tgt) f.camChain++; else f.camScreen++;
      if (!g.replaying) noteAff(st, pi);
      for (let i = 1; i < cam.length; i += 2) if (cam[i].kind === 'P') { const m = cam[i].m; if (!g.P || !arrEq(g.P, m)) { g.P = Float32Array.from(m); g.Pinv = null; } g.Pframe = g.frames; break; }
      noteOrigin(st, pi, cam);
    }
    if (g.trace) g.trace.push({ p: pi.id, t: tgt ? idOf(tgt) : 'screen', sz: tgt ? `${(fi || fboInfo(st, tgt)).w}x${(fi || fboInfo(st, tgt)).h}` : '', chain, cam: cam.length / 2, tw: tgt ? !!g.twinFbos.get(tgt) : null, nt: tgt ? g.noTwin.has(tgt) : null, att: tgt ? (fi || fboInfo(st, tgt)).atts.map((e) => `${e.a.toString(16)}:${idOf(e.obj)}`).join(' ') : '',
      s: [...pi.units.entries()].map(([n, u]) => { const tx = g.units[u]; return `${n}@${u}:${tx ? idOf(tx) : '-'}${tx && g.chainTex.has(tx) ? (g.twins.get(tx) ? '*T' : '*') : ''}${tx && !g.chainTex.has(tx) ? '[' + Object.prototype.toString.call(tx) + ' fb=' + (g.texFbo.get(tx) ? idOf(g.texFbo.get(tx)) : '-') + ']' : ''}`; }).join(' '), at3: tgt ? (fi || fboInfo(st, tgt)).atts.map((e) => `${e.kind}:${idOf(e.obj)}:${g.chainTex.has(e.obj)}`).join(' ') : '' });
    if (!live(st) || (tgt && !chain) || GLX.single(st, pi, tgt)) { f.single++; return apply(o, gl, a); }
    // ---- doubled: eye 0 then eye 1
    f.doubled++; if (!tgt) f.screen++;
    const twin = tgt ? twinFbo(st, tgt) : null;
    if (tgt && !twin) { f.single++; return apply(o, gl, a); }
    const scr = tgt ? null : eyeScreens(st);
    if (!tgt && !scr) { f.single++; return apply(o, gl, a); }
    const hsub = g.replaying && f.hist && core.T.glReplayHistory !== false ? historySub(st, pi, tgt, f) : null;
    const swaps = chainUnits(st, pi);
    g.internal++;
    let res;
    try {
      for (let i = 0; i < 2; i++) {
        for (let j = 0; j < cam.length; j += 2) GL2.uniformMatrix4fv.call(gl, cam[j], false, eyeMatrix(st, i, cam[j + 1], pi));
        if (!tgt) GL2.bindFramebuffer.call(gl, DRAW_FB, scr[i].fb);
        if (i === 1) {
          if (tgt) GL2.bindFramebuffer.call(gl, DRAW_FB, twin);
          for (const u of swaps) { GL2.activeTexture.call(gl, TEXTURE0 + u); GL2.bindTexture.call(gl, TEXTURE_2D, g.twins.get(g.units[u]) || g.units[u]); }
          if (swaps.length) GL2.activeTexture.call(gl, TEXTURE0 + g.unit);
        }
        res = apply(o, gl, a);
      }
    } finally {
      for (let j = 0; j < cam.length; j += 2) GL2.uniformMatrix4fv.call(gl, cam[j], false, cam[j + 1].m);
      GL2.bindFramebuffer.call(gl, DRAW_FB, tgt);
      if (hsub) for (const [u, tx] of hsub) g.units[u] = tx; // the page's history binding back
      if (swaps.length || hsub) { for (const u of swaps) { GL2.activeTexture.call(gl, TEXTURE0 + u); GL2.bindTexture.call(gl, TEXTURE_2D, g.units[u]); } if (hsub) for (const [u] of hsub) { GL2.activeTexture.call(gl, TEXTURE0 + u); GL2.bindTexture.call(gl, TEXTURE_2D, g.units[u]); } GL2.activeTexture.call(gl, TEXTURE0 + g.unit); }
      g.internal--;
    }
    if (!tgt) g.scrDirty = true;
    return res;
  }
  // HISTORY IN A REPLAY (v0.9.2). A temporal pass (TAA, a progressive accumulator) blends this frame's picture with
  // last frame's (a chain texture it samples that nothing drew into yet this frame). Its blend weight is the page's
  // (an accumulator's 1/n keeps falling while the page's camera rests), so a replay with moved eyes would blend in a
  // history drawn with other eyes — in the right eye, the left eye's picture (the panel's doubled antenna) — and
  // never converge. So in a replay the history is THIS frame's picture: the history sampler is bound to the
  // same-sized chain texture the pass also samples that was drawn this frame (its input; for eye 1, that input's
  // twin): the pass then outputs its input, sharp, each eye its own (no temporal smoothing in replayed frames).
  // Returns [[unit, page texture]] to put back, or null.
  // a texture's internal format, from what the sentinel saw allocated (null when it did not)
  function texFormat(st, t) {
    const sp = st.rec.tex.get(t);
    if (!sp) return null;
    return sp.k === 'sto' ? sp.ifmt : sp.l && sp.l[0] ? sp.l[0][0] : null;
  }
  function historySub(st, pi, tgt, f) {
    const g = st.g, gl = st.gl;
    let out = null;
    for (const u of pi.units.values()) {
      const tx = g.units[u];
      if (!tx || !g.chainTex.has(tx)) continue;
      const fb = g.texFbo.get(tx);
      if (!fb || fb === tgt || f.drawn.has(fb)) continue; // not a history
      const fi = fboInfo(st, fb), fmt = texFormat(st, tx);
      // the input: a same-sized chain texture of the same format drawn this frame; of several (a packed depth and
      // the lit picture), the one drawn LAST (the picture the temporal pass resolves)
      let inp = null, best = -1;
      for (const v of pi.units.values()) {
        const tv = g.units[v];
        if (v === u || !tv || !g.chainTex.has(tv)) continue;
        const fv = g.texFbo.get(tv);
        if (!fv || fv === tgt || !f.drawn.has(fv)) continue;
        const iv = fboInfo(st, fv);
        if (iv.w !== fi.w || iv.h !== fi.h) continue;
        const fv2 = texFormat(st, tv);
        if (fmt && fv2 && fmt !== fv2) continue;
        const at = f.at.get(fv) || 0;
        if (at > best) { best = at; inp = tv; }
      }
      if (!inp) continue;
      (out || (out = [])).push([u, tx]);
      g.units[u] = inp;
      g.internal++;
      try { GL2.activeTexture.call(gl, TEXTURE0 + u); GL2.bindTexture.call(gl, TEXTURE_2D, inp); GL2.activeTexture.call(gl, TEXTURE0 + g.unit); } finally { g.internal--; }
    }
    if (out) st.r.hsubs = (st.r.hsubs || 0) + 1;
    return out;
  }
  const ids = new WeakMap(); let nid = 0;
  const idOf = (o) => { let i = ids.get(o); if (!i) ids.set(o, (i = ++nid)); return i; };
  const arrEq = (a, b) => { for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false; return true; };
  function chainUnits(st, pi) {
    const g = st.g, out = [];
    for (const u of pi.units.values()) { const t = g.units[u]; if (t && g.chainTex.has(t) && g.twins.get(t) && !out.includes(u)) out.push(u); }
    // a chain texture sampled before its twin exists: make it (its framebuffer is twinned on its next draw)
    for (const u of pi.units.values()) { const t = g.units[u]; if (t && g.chainTex.has(t) && !g.twins.get(t)) { const fb = g.texFbo.get(t); if (fb && twinFbo(st, fb) && !out.includes(u)) out.push(u); } }
    return out;
  }
  // Clears: a chain target's twin is cleared too; a scissored clear of the screen is mapped per eye.
  function onClear(st, o, gl, a) {
    const g = st.g, tgt = g.dfb;
    if (!live(st)) return apply(o, gl, a);
    if (tgt) {
      const r = apply(o, gl, a);
      if (g.chain.has(tgt)) {
        const t = twinFbo(st, tgt);
        if (t) { g.internal++; try { GL2.bindFramebuffer.call(gl, DRAW_FB, t); apply(o, gl, a); GL2.bindFramebuffer.call(gl, DRAW_FB, tgt); } finally { g.internal--; } }
      }
      return r;
    }
    const scr = eyeScreens(st);
    if (!scr) return apply(o, gl, a);
    g.internal++;
    try { for (let i = 0; i < 2; i++) { GL2.bindFramebuffer.call(gl, DRAW_FB, scr[i].fb); apply(o, gl, a); } } finally { GL2.bindFramebuffer.call(gl, DRAW_FB, null); g.internal--; }
    g.scrDirty = true;
  }
  // Blits: chain -> chain (a resolve) is repeated twin -> twin, and its destination joins the chain;
  // chain -> screen is drawn per eye into each half.
  function onBlit(st, o, gl, a) {
    const g = st.g, src = g.rfb, dst = g.dfb;
    if (g.trace) g.trace.push({ blit: `${src ? idOf(src) : 'screen'}->${dst ? idOf(dst) : 'screen'}`, mask: a[8], src: [a[0], a[1], a[2], a[3]], dst: [a[4], a[5], a[6], a[7]] });
    if (!dst) noteScreen(st);
    const srcChain = src && g.chain.has(src);
    if (srcChain && dst && !g.chain.has(dst)) { fboInfo(st, dst); markChain(st, dst); }
    if (!live(st)) return apply(o, gl, a);
    if (dst && !srcChain) return apply(o, gl, a);
    if (!dst && !src) return apply(o, gl, a); // the screen onto itself
    const tsrc = srcChain ? twinFbo(st, src) : src, tdst = dst ? twinFbo(st, dst) : null;
    if (dst && (!tsrc || !tdst)) return apply(o, gl, a);
    g.internal++;
    try {
      if (dst) {
        apply(o, gl, a);
        GL2.bindFramebuffer.call(gl, READ_FB, tsrc); GL2.bindFramebuffer.call(gl, DRAW_FB, tdst);
        apply(o, gl, a);
      } else {
        // to the screen: into each eye's screen, as the page asked (the halves are composed at the frame's end)
        const scr = eyeScreens(st);
        if (!scr) return apply(o, gl, a);
        for (let i = 0; i < 2; i++) {
          if (i === 1 && tsrc) GL2.bindFramebuffer.call(gl, READ_FB, tsrc);
          GL2.bindFramebuffer.call(gl, DRAW_FB, scr[i].fb);
          apply(o, gl, a);
        }
        g.scrDirty = true;
      }
    } finally { GL2.bindFramebuffer.call(gl, READ_FB, src); GL2.bindFramebuffer.call(gl, DRAW_FB, dst); g.internal--; }
  }

  // ------------------------------------------------------------ the eyes' screens
  // While live, what the page draws to the screen goes to one offscreen 'screen' per eye, at the size the
  // page believes its drawing buffer has, with its own viewport and scissor untouched: a pass that reads
  // gl_FragCoord (a resolution uniform, a dither, a TAA resolve) sees exactly the coordinates it would in
  // 2D. The two are composed into the halves of the 2:1 store at the frame's end (composeScreens).
  function eyeScreens(st) {
    const g = st.g, gl = st.gl;
    const w = Math.max(1, Math.floor(st.L.w)), h = Math.max(1, Math.floor(st.L.h));
    if (g.scr && g.scr[0].w === w && g.scr[0].h === h) return g.scr;
    g.internal++;
    try {
      freeScreens(st);
      const at = gl.getContextAttributes ? gl.getContextAttributes() || {} : {};
      const ds = at.stencil ? 0x88F0 /* DEPTH24_STENCIL8 */ : at.depth !== false ? 0x81A6 /* DEPTH_COMPONENT24 */ : 0;
      const prevT = g.units[g.unit] || null, prevR = gl.getParameter(RB_BINDING);
      g.scr = [0, 1].map(() => {
        const e = { w, h, ok: true, tex: gl.createTexture(), fb: gl.createFramebuffer(), rb: ds ? gl.createRenderbuffer() : null };
        GL2.bindTexture.call(gl, TEXTURE_2D, e.tex);
        GL2.texStorage2D.call(gl, TEXTURE_2D, 1, at.alpha === false ? 0x8051 /* RGB8 */ : 0x8058 /* RGBA8 */, w, h);
        GL2.texParameteri.call(gl, TEXTURE_2D, MIN_FILTER, LINEAR); GL2.texParameteri.call(gl, TEXTURE_2D, MAG_FILTER, LINEAR);
        GL2.bindFramebuffer.call(gl, DRAW_FB, e.fb);
        GL2.framebufferTexture2D.call(gl, DRAW_FB, COLOR_ATT0, TEXTURE_2D, e.tex, 0);
        if (e.rb) {
          GL2.bindRenderbuffer.call(gl, RENDERBUFFER, e.rb);
          GL2.renderbufferStorage.call(gl, RENDERBUFFER, ds, w, h);
          GL2.framebufferRenderbuffer.call(gl, DRAW_FB, ds === 0x88F0 ? DEPTH_STENCIL_ATT : DEPTH_ATT, RENDERBUFFER, e.rb);
        }
        return e;
      });
      GL2.bindTexture.call(gl, TEXTURE_2D, prevT); GL2.bindRenderbuffer.call(gl, RENDERBUFFER, prevR);
      GL2.bindFramebuffer.call(gl, DRAW_FB, g.dfb);
      return g.scr;
    } catch (e) { warnOnce('gl-scr', 'GL-level: could not make the eyes\' screens', e); g.scr = null; return null; } finally { g.internal--; }
  }
  function freeScreens(st) {
    const g = st.g, gl = st.gl;
    if (!g.scr) return;
    for (const e of g.scr) { try { gl.deleteTexture(e.tex); gl.deleteFramebuffer(e.fb); if (e.rb) gl.deleteRenderbuffer(e.rb); } catch (x) { /* ignore */ } }
    g.scr = null;
  }
  function composeScreens(st) {
    const scr = st.g.scr, R = st.R;
    if (!scr || !R) return;
    paint(st, scr[0], 0, 0, scr[0].w, scr[0].h, 0, 0, R.eyeW, R.eyeH);
    paint(st, scr[1], 0, 0, scr[1].w, scr[1].h, R.eyeW, 0, 2 * R.eyeW, R.eyeH);
  }

  // ------------------------------------------------------------ the copy of the screen (replay, covers)
  // which: 'mono' (the page's last mono frame, before the flip) or 'copy' (the last side-by-side frame).
  function copyBuffer(st, which) {
    const g = st.g, gl = st.gl;
    const w = GL2_DBW(gl), h = GL2_DBH(gl);
    if (!(w > 0 && h > 0)) return;
    let c = g[which];
    g.internal++;
    try {
      if (!c || c.w !== w || c.h !== h) {
        if (c) { gl.deleteTexture(c.tex); gl.deleteFramebuffer(c.fb); }
        c = g[which] = { w, h, tex: gl.createTexture(), fb: gl.createFramebuffer(), ok: false };
        const prevT = g.units[g.unit] || null;
        GL2.bindTexture.call(gl, TEXTURE_2D, c.tex);
        GL2.texStorage2D.call(gl, TEXTURE_2D, 1, 0x8058 /* RGBA8 */, w, h);
        GL2.bindTexture.call(gl, TEXTURE_2D, prevT);
        GL2.bindFramebuffer.call(gl, DRAW_FB, c.fb);
        GL2.framebufferTexture2D.call(gl, DRAW_FB, COLOR_ATT0, TEXTURE_2D, c.tex, 0);
      }
      GL2.bindFramebuffer.call(gl, READ_FB, null); GL2.bindFramebuffer.call(gl, DRAW_FB, c.fb);
      const sc = g.scOn; if (sc) GL2.disable.call(gl, SCISSOR_TEST);
      GL2.blitFramebuffer.call(gl, 0, 0, w, h, 0, 0, w, h, COLOR_BIT, NEAREST);
      if (sc) GL2.enable.call(gl, SCISSOR_TEST);
      c.ok = true;
    } catch (e) { warnOnce('gl-copy', 'GL-level: could not copy the screen', e); } finally {
      GL2.bindFramebuffer.call(gl, READ_FB, g.rfb); GL2.bindFramebuffer.call(gl, DRAW_FB, g.dfb); g.internal--;
    }
  }
  // Draws a copy onto the screen: src rect (in the copy) -> dst rect (in the store). Blit when the
  // default framebuffer is single-sampled, else a textured full-screen triangle.
  function paint(st, c, sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1) {
    const g = st.g, gl = st.gl;
    if (!c || !c.ok) return false;
    g.internal++;
    try {
      if (!msaa(st)) {
        GL2.bindFramebuffer.call(gl, READ_FB, c.fb); GL2.bindFramebuffer.call(gl, DRAW_FB, null);
        const sc = g.scOn; if (sc) GL2.disable.call(gl, SCISSOR_TEST);
        GL2.blitFramebuffer.call(gl, sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, COLOR_BIT, (sx1 - sx0 === dx1 - dx0 && sy1 - sy0 === dy1 - dy0) ? NEAREST : LINEAR);
        if (sc) GL2.enable.call(gl, SCISSOR_TEST);
        GL2.bindFramebuffer.call(gl, READ_FB, g.rfb); GL2.bindFramebuffer.call(gl, DRAW_FB, g.dfb);
      } else quad(st, c, sx0 / c.w, sy0 / c.h, sx1 / c.w, sy1 / c.h, dx0, dy0, dx1, dy1);
      return true;
    } catch (e) { warnOnce('gl-paint', 'GL-level: could not repaint the screen', e); return false; } finally { g.internal--; }
  }
  const msaa = (st) => { if (st.msaa === undefined) { const at = st.gl.getContextAttributes && st.gl.getContextAttributes(); st.msaa = !!(at && at.antialias); } return st.msaa; };
  // The textured-triangle repaint for a multisampled screen (blit cannot write one): every piece of
  // state it touches is read first and put back.
  function quad(st, c, u0, v0, u1, v1, dx0, dy0, dx1, dy1) {
    const gl = st.gl;
    if (!st.qp) {
      const vs = '#version 300 es\nuniform vec4 r;out vec2 uv;void main(){vec2 p=vec2(float(gl_VertexID&1),float(gl_VertexID>>1))*2.0;uv=mix(r.xy,r.zw,p);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}';
      const fs = '#version 300 es\nprecision mediump float;uniform sampler2D t;in vec2 uv;out vec4 o;void main(){o=texture(t,uv);}';
      const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
      const p = gl.createProgram(); gl.attachShader(p, mk(VERTEX_SHADER, vs)); gl.attachShader(p, mk(0x8B30, fs)); gl.linkProgram(p);
      st.qp = { p, r: GL2.getUniformLocation.call(gl, p, 'r'), t: GL2.getUniformLocation.call(gl, p, 't'), vao: gl.createVertexArray() };
    }
    const q = st.qp;
    const caps = [0x0BE2 /* BLEND */, 0x0B71 /* DEPTH_TEST */, 0x0B90 /* STENCIL_TEST */, 0x0B44 /* CULL_FACE */, SCISSOR_TEST, 0x8C89 /* RASTERIZER_DISCARD */];
    const was = caps.map((k) => gl.isEnabled(k));
    const vao = gl.getParameter(0x85B5 /* VERTEX_ARRAY_BINDING */), prog = gl.getParameter(CURRENT_PROGRAM), at = gl.getParameter(ACTIVE_TEXTURE);
    const cm = gl.getParameter(0x0C23 /* COLOR_WRITEMASK */), vp = gl.getParameter(VIEWPORT), dfb = gl.getParameter(FB_BINDING);
    GL2.activeTexture.call(gl, TEXTURE0); const t0 = gl.getParameter(TEX_BINDING_2D), s0 = gl.getParameter(0x8919 /* SAMPLER_BINDING */);
    try {
      for (const k of caps) gl.disable(k);
      gl.colorMask(true, true, true, true);
      GL2.bindFramebuffer.call(gl, DRAW_FB, null);
      gl.bindVertexArray(q.vao); GL2.useProgram.call(gl, q.p);
      GL2.bindTexture.call(gl, TEXTURE_2D, c.tex); gl.bindSampler(0, null);
      gl.uniform4f(q.r, u0, v0, u1, v1); GL2.uniform1i.call(gl, q.t, 0);
      GL2.viewport.call(gl, dx0, dy0, dx1 - dx0, dy1 - dy0);
      GL2.drawArrays.call(gl, 0x0005 /* TRIANGLE_STRIP */, 0, 4);
    } finally {
      caps.forEach((k, i) => (was[i] ? gl.enable(k) : gl.disable(k)));
      gl.colorMask(cm[0], cm[1], cm[2], cm[3]);
      GL2.bindTexture.call(gl, TEXTURE_2D, t0); gl.bindSampler(0, s0); GL2.activeTexture.call(gl, at);
      gl.bindVertexArray(vao); GL2.useProgram.call(gl, prog);
      GL2.viewport.call(gl, vp[0], vp[1], vp[2], vp[3]); GL2.bindFramebuffer.call(gl, DRAW_FB, dfb);
    }
  }
  // The real drawing-buffer size (the prototype getters: our virtualised own accessors are bypassed).
  const DBW = GL2 && Object.getOwnPropertyDescriptor(GL2, 'drawingBufferWidth');
  const DBH = GL2 && Object.getOwnPropertyDescriptor(GL2, 'drawingBufferHeight');
  const GL2_DBW = (gl) => (DBW ? DBW.get.call(gl) : gl.drawingBufferWidth);
  const GL2_DBH = (gl) => (DBH ? DBH.get.call(gl) : gl.drawingBufferHeight);
  // While live the page reads its mono store from drawingBufferWidth / Height (it sizes its passes from it).
  function virtualizeBuffer(st) {
    const gl = st.gl, g = st.g;
    const def = (k, D) => { try { Object.defineProperty(gl, k, { configurable: true, enumerable: false, get() { return g.internal > 0 || st.depth > 0 || !st.active ? D.get.call(this) : Math.floor(k === 'drawingBufferWidth' ? st.L.w : st.L.h); } }); } catch (e) { /* ignore */ } };
    if (DBW) def('drawingBufferWidth', DBW);
    if (DBH) def('drawingBufferHeight', DBH);
  }
  function unvirtualizeBuffer(st) { try { delete st.gl.drawingBufferWidth; delete st.gl.drawingBufferHeight; } catch (e) { /* ignore */ } }

  // ------------------------------------------------------------ REPLAY: the page's last frame, drawn again (v0.9.2)
  // A viewer that renders on demand (Sketchfab) stops drawing once its picture settles: often within a few
  // frames of load, i.e. before the session has located any eyes, and again whenever the user lets go. Its
  // last frame is then all there is, and the copy of it (redraw) is a pair drawn with eyes that are no longer
  // there: flat at go-live (drawn before the views, or before the scale / depth fade), and frozen while the
  // viewer's head moves. So the adapter RECORDS the page's frame and REPLAYS it:
  //   - recording: every state-setting call the page makes on the context (the sentinel's wrappers, made at
  //     the context's creation so cached method references are seen too: rec.tap), arguments copied (only the
  //     range a srcOffset / length names), from one page frame's end to the next; the frame that drew to the
  //     screen is kept (st.r.last). Not recorded: queries, creation / deletion, shader compilation, pixel
  //     uploads, storage allocations (sentinel GL_NO_REC), a bufferData that only allocates, and an upload over
  //     REC.MAX_UPLOAD bytes (the buffer keeps what the page put there: counted in st.r.lossy). A frame over
  //     REC.MAX_CALLS calls is not kept;
  //   - replaying: those calls again, in order, through the context's own wrappers, i.e. through this
  //     adapter's handlers, so the camera draws are doubled per eye with the CURRENT eyes, exactly as in a live
  //     page frame, then the page's calls since that frame (state only) again, so the context ends as the page
  //     left it with no state query (replay, below), and the GL error a replayed call on an object the page
  //     deleted since may raise is drained (the page never reads ours);
  //   - when: per session frame the page drew nothing for (redraw), if the eye pair it was last drawn with
  //     moved (eyeKey: the located eyes, the runtime's shears, the rig's focal; > REC.EYE_EPS) — the views
  //     arriving, every step of the depth fade, a head move — or while the object test still waits on draws
  //     the surface read has not captured yet (surfWants: the read is driven by the replays, not by the page
  //     continuing to draw). Otherwise the copy is repainted, as before.
  const REC = { MAX_CALLS: 150000, MAX_UPLOAD: 512 * 1024, EYE_EPS: 2e-4 };
  const isView = (a) => !!a && typeof a === 'object' && ArrayBuffer.isView(a) && !(a instanceof DataView);
  // [data index, srcOffset index] for the calls whose data may be a slice of a larger array
  function srcSpan(name) {
    if (name === 'bufferData') return [1, 3];
    if (name === 'bufferSubData' || name.startsWith('uniformMatrix')) return [2, 3];
    if (/^uniform[1-4](f|i|ui)v$/.test(name)) return [1, 2];
    return null;
  }
  function recTap(st) {
    const R = st.r, g = st.g;
    return (self, name, args) => {
      if (self !== st.gl || g.internal > 0 || st.dead) return;
      if (g.replaying) {
        // a replayed call: not recorded again, but the uniform shadow must follow it, draw by draw (a capture during
        // a replay reads the value each uniform has AT that draw, not the frame's last one: per-draw model matrices)
        if (name.charCodeAt(0) === 117 && name.startsWith('uniform') && name !== 'uniformBlockBinding' && g.prog) {
          const nm = st.rec.loc.get(args[0]);
          if (nm !== undefined) { let m = g.uv.get(g.prog); if (!m) g.uv.set(g.prog, (m = new Map())); m.set(nm, [name, Array.from(args)]); }
        }
        return;
      }
      const n = args.length;
      let a = null;
      const sp = srcSpan(name);
      if (sp) {
        const d = args[sp[0]];
        if (name === 'bufferData' && !isView(d) && !(d instanceof ArrayBuffer)) return; // an allocation: the store persists
        if (isView(d) && ((args[sp[1]] | 0) > 0 || (args[sp[1] + 1] | 0) > 0)) {
          // only the range the call reads: srcOffset / length (elements)
          const off = args[sp[1]] | 0, len = (args[sp[1] + 1] | 0) > 0 ? args[sp[1] + 1] | 0 : d.length - off;
          if (len * d.BYTES_PER_ELEMENT > REC.MAX_UPLOAD) { R.lossy++; return; }
          a = new Array(n);
          for (let i = 0; i < n; i++) a[i] = args[i];
          a[sp[0]] = d.slice(off, off + len); a[sp[1]] = 0; if (n > sp[1] + 1) a[sp[1] + 1] = 0;
        } else if (((d && d.byteLength) || 0) > REC.MAX_UPLOAD) { R.lossy++; return; }
      }
      if (!a) {
        a = new Array(n);
        for (let i = 0; i < n; i++) {
          const x = args[i];
          a[i] = isView(x) ? x.slice() : x instanceof ArrayBuffer ? x.slice(0) : Array.isArray(x) ? x.slice() : x;
        }
      }
      // the UNIFORM SHADOW: the last value the page gave each uniform of the bound program, by name (the
      // surface read hands the vertex shader's to its copy without a getUniform round trip: capture)
      if (name.charCodeAt(0) === 117 /* u */ && name.startsWith('uniform') && name !== 'uniformBlockBinding' && g.prog) {
        const nm = st.rec.loc.get(args[0]);
        if (nm !== undefined) { let m = g.uv.get(g.prog); if (!m) g.uv.set(g.prog, (m = new Map())); m.set(nm, [name, a]); }
      }
      if (R.over) return;
      if (R.cur.length >= 2 * REC.MAX_CALLS) { R.over = true; return; }
      R.cur.push(name, a); R.calls++;
    };
  }
  // The end of a page frame that drew to the screen: it becomes the frame a replay draws.
  function recFrame(st, f) {
    const R = st.r;
    if (!R) return;
    // a 'frame' with no draw of the page's (the adapter's own repaint on wake) keeps the last real one
    let drew = R.over;
    for (let i = 0; !drew && i < R.cur.length; i += 2) if (R.cur[i].charCodeAt(0) === 100 /* d */ && R.cur[i].startsWith('draw')) drew = true;
    if (!drew) return;
    R.lastHist = !!(f && f.hist);
    R.last = R.over ? null : R.cur;
    R.why = R.over ? `the page's frame is over ${REC.MAX_CALLS} calls` : null;
    R.cur = []; R.over = false; R.frames++;
  }
  // What the eyes a frame is drawn with depend on, scale-free: per eye the runtime's projection terms that
  // reach eyeMatrix (focal, shears) and the eye pose (rotation, translation / the convergence distance).
  function eyeKey(st) {
    if (!st.haveViews || !st.V) return null;
    const d = st.conv && st.conv.d > 0 ? st.conv.d : 1;
    const out = new Float64Array(32);
    for (let i = 0; i < 2; i++) {
      const E = core.eyePose(st, i, null) || IDENT, V = st.V[i].proj, o = i * 16;
      out[o] = V[0]; out[o + 1] = V[5]; out[o + 2] = V[8]; out[o + 3] = V[9];
      out[o + 4] = E[0]; out[o + 5] = E[1]; out[o + 6] = E[2]; out[o + 7] = E[4]; out[o + 8] = E[5]; out[o + 9] = E[6]; out[o + 10] = E[8]; out[o + 11] = E[9]; out[o + 12] = E[10];
      out[o + 13] = E[12] / d; out[o + 14] = E[13] / d; out[o + 15] = E[14] / d;
    }
    return out;
  }
  function keyMoved(st) {
    const k = eyeKey(st), o = st.g.drawnKey;
    if (!k) return false;
    if (!o) return true;
    let s = 0;
    for (let i = 0; i < 32; i++) s += Math.abs(k[i] - o[i]);
    return s > REC.EYE_EPS;
  }
  // The object test is waiting on the surface read, and the read needs the page's draws issued again.
  function surfWants(st) {
    if (st.verdict && st.verdict.done) return false;
    // captures in flight count too: a fence's status reaches the page only as the context keeps presenting frames
    // (measured: with the page idle and no replay, the last 8 captures of a Sketchfab model sat unread for 15 s+)
    return surfPending(st, false);
  }
  // Draws of the scene's recent frames not read yet: 'new' (not captured: a copy linking, the frame's budget
  // spent), and with captures in flight too unless onlyNew.
  function surfPending(st, onlyNew) {
    const S = st.sf;
    if (!S || !S.on || S.why || S.frozen || !S.lastKeys) return false;
    for (const k of S.lastKeys) {
      const p = S.parts.get(k);
      if (p ? p.st === 'new' || (!onlyNew && p.st === 'capt') : roomFor(S)) return true;
    }
    return false;
  }
  // A draw of the scene's recent frames that has no part yet can still get one: the table has room, or holds
  // parts of draws the scene no longer makes (evictParts). Once the window of recent frames has moved past a
  // loading screen's draws (the replays advance it too), they are forgotten and the scene's own draws are read.
  function roomFor(S) {
    if (S.parts.size < SURF.MAX_PARTS) return true;
    for (const k of S.parts.keys()) if (!S.seen.has(k)) return true;
    // full of recent draws: those of a loading screen age out of the window as frames (or replays) go by
    return S.camf - S.fullAt < 2 * SURF.KEEP;
  }
  // The parts table is full: forget the draws the scene no longer makes (a loading screen's, a level of
  // detail since swapped), so the scene's own draws can be read.
  function evictParts(st) {
    const S = st.sf;
    for (const [k, p] of S.parts) {
      if (S.seen.has(k) || S.keys.has(k)) continue;
      dropCapture(st.gl, p); S.parts.delete(k); S.evicted++;
    }
    // the overflow so far was those forgotten draws' (a loading screen): it no longer counts against the scene
    if (S.parts.size < SURF.MAX_PARTS) { S.fullAt = -1; S.ovfFrame = -1e9; }
  }
  // Replays the last recorded page frame now; the replay's frame stats, or null when there is none.
  // STATE: no query (every getParameter / getError is a round trip to the GPU process; ~0.5-5 ms each on a slow
  // box). The replay starts from the context as the page left it and ends where frame N left it, on every
  // piece of state frame N set; what the page set since (st.r.cur: calls in tasks after the frame, a texture
  // upload's binds) is then applied again, its draws, clears and blits left out. The context is then as the
  // page left it, and the adapter's shadows (g.prog, g.dfb, the units, ...) followed through the handlers.
  // One getError after it: a replayed call on an object the page deleted since raises a GL error, and the page
  // must never read ours (an engine that checks may stop drawing).
  const NO_REAPPLY = /^(draw|clear|blitFramebuffer|invalidate|generateMipmap|beginTransformFeedback|endTransformFeedback|pauseTransformFeedback|resumeTransformFeedback)/;
  function replay(st) {
    const R = st.r, g = st.g, gl = st.gl;
    if (!R || !R.last || R.over || g.replaying || st.dead) return null;
    try { if (gl.isContextLost()) return null; } catch (e) { return null; }
    const t0 = performance.now();
    const f0 = g.frame;
    g.frame = newFrame();
    g.replaying = true;
    const C = R.cur, L = R.last;
    // (a temporal pass's history is this frame's picture in a replay: historySub)
    try {
      for (let i = 0; i < L.length; i += 2) { const fn = gl[L[i]]; try { apply(fn, gl, L[i + 1]); } catch (e) { /* a deleted object: GL drops the call */ } }
      for (let i = 0; i < C.length; i += 2) { if (NO_REAPPLY.test(C[i])) continue; const fn = gl[C[i]]; try { apply(fn, gl, C[i + 1]); } catch (e) { /* ignore */ } }
    } finally {
      g.replaying = false;
      g.internal++;
      try { for (let i = 0; i < 16 && gl.getError() !== 0; i++); } catch (e) { /* lost */ } finally { g.internal--; }
    }
    const f = g.frame;
    g.frame = f0;
    R.replays++; R.ms += performance.now() - t0;
    st.lastReplay = f;
    return f;
  }
  // A replay as a session frame: composed into the store, copied, counted; the surface read advances.
  function replayFrame(st, forSurf) {
    const g = st.g;
    // a replay the object test waits on (the depth is flat until it decides): a larger capture / read budget
    if (st.sf) { st.sf.boost = !!forSurf; st.sf.ms = 0; st.sf.rms = 0; }
    const f = replay(st);
    surfFrame(st);
    if (st.sf) st.sf.boost = false;
    if (!f) return false;
    if (!live(st)) return false;
    if (g.scrDirty) { g.scrDirty = false; composeScreens(st); }
    if (!(f.screen > 0)) return false; // nothing reached the screen: the caller repaints the copy
    copyBuffer(st, 'copy');
    g.drawnKey = f.cam > 0 && f.doubled > 0 ? eyeKey(st) : null;
    st.stats.replays++;
    if (f.cam > 0 && f.doubled > 0) { if (st.haveViews) st.stats.stereo++; else st.stats.flat++; }
    core.drew(st);
    if (st.outCoverDue) { g.internal++; st.depth++; try { core.takeOutCover(st); } finally { st.depth--; g.internal--; } }
    return true;
  }

  // ------------------------------------------------------------ convergence: origins and the orbit pivot
  // The estimator's points: each camera draw's model origin in camera space (a P with a rigid model-view
  // in the vertex shader: its translation, the farthest of them as the spike did; an MVP: its clip w).
  function noteOrigin(st, pi, cam) {
    const o = st.g.origins;
    if (o.length >= 512) return;
    for (let j = 1; j < cam.length; j += 2) {
      const e = cam[j];
      if (e.kind === 'clip' && e.m[15] > 0) { o.push(0, 0, -e.m[15]); return; }
      let best = null;
      for (const a of pi.aff.values()) if (-a.m[14] > 0 && (!best || -a.m[14] > -best[14])) best = a.m;
      if (best) { o.push(best[12], best[13], best[14]); return; }
    }
  }
  // Per page frame: the camera's motion between frames, read from the rigid model-view / view matrices
  // the camera draws upload (any static object's MV moves exactly as the view: MV_t · inv(MV_t-1) = Δ).
  // An orbit turns about the point of the view axis that Δ leaves in place: that is the page's target.
  // Between turns it is carried by Δ (a dolly brings it nearer); a pan takes it off the axis, where the
  // core stops using it until the next turn re-reads it.
  function orbitTick(st) {
    const g = st.g;
    const cur = new Map();
    // the frame's rigid matrices, by program + location (only the ones the camera draws used)
    for (const [k, m] of g.aff) cur.set(k, m);
    g.aff = new Map();
    // A frame with no camera draw (the adapter's own paint on wake / at the stand, a 2D-only frame) says nothing about
    // the camera: it keeps the last camera frame as the reference. Replacing it with an empty set made every surface
    // part's pose since its capture read as identity, so a re-activation of an idle viewer put the glass where the
    // camera stood at the FIRST capture (the dolly since lost: the subject far behind the glass, a 7 % disparity).
    if (!cur.size) { g.ow = 'no rigid matrices'; return; }
    const prev = g.affPrev;
    g.affPrev = cur;
    // this frame's motion (carries the target), and the motion since the reference frame (reads a turn:
    // a slow turntable turns too little per frame for float32 matrices to place its pivot)
    const D = prev ? motion(cur, prev) : null;
    if (D) g.camMovedAt = now(); // the camera moved this frame (the object test waits for it to rest: cameraStillMs)
    if (D && g.tgt) { const p = g.tgt; g.tgt = [D[0] * p[0] + D[4] * p[1] + D[8] * p[2] + D[12], D[1] * p[0] + D[5] * p[1] + D[9] * p[2] + D[13], D[2] * p[0] + D[6] * p[1] + D[10] * p[2] + D[14]]; }
    if (!g.affRef || g.frames - g.affRefAt > 90) { g.affRef = cur; g.affRefAt = g.frames; return; }
    const A = motion(cur, g.affRef);
    if (!A) { g.ow = `no motion (${cur.size} keys)`; return; }
    const u = [A[8], A[9], A[10] - 1], t = [A[12], A[13], A[14]];
    const uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
    if (uu < 1e-4) return; // under ~0.6 degrees since the reference: keep accumulating
    g.affRef = cur; g.affRefAt = g.frames;
    const d = (t[0] * u[0] + t[1] * u[1] + t[2] * u[2]) / uu;
    if (!(d > 0)) { g.ow = `pivot behind (d ${d.toPrecision(3)})`; return; }
    const res = Math.hypot(t[0] - d * u[0], t[1] - d * u[1], t[2] - d * u[2]);
    g.ow = `turn: d ${d.toPrecision(4)} res ${(res / (d * Math.sqrt(uu))).toFixed(3)}`;
    if (res > 0.15 * d * Math.sqrt(uu)) return; // not a turn about a point of the axis (a walk, a pan + turn)
    g.tgt = g.tgt && Math.abs(g.tgt[0]) + Math.abs(g.tgt[1]) < 0.05 * d ? [0, 0, g.tgt[2] + 0.5 * (-d - g.tgt[2])] : [0, 0, -d];
    g.tgtAt = now();
  }
  // The camera motion between two frames' sets of rigid matrices: the one most of them agree on, identity
  // excluded (a static model matrix reads as no motion), or null.
  function motion(cur, prev) {
    const deltas = [];
    for (const [k, m] of cur) {
      const p = prev.get(k);
      if (!p) continue;
      deltas.push(mul4(m, invAffine(p), new Float32Array(16)));
      if (deltas.length >= 12) break;
    }
    const moving = deltas.filter((D) => Math.abs(D[12]) + Math.abs(D[13]) + Math.abs(D[14]) + Math.abs(D[8]) + Math.abs(D[9]) + Math.abs(D[10] - 1) > 1e-6);
    if (!moving.length) return null;
    let D = moving[0], votes = -1;
    for (const a of moving) {
      let v = 0;
      for (const b of moving) { let d = 0; for (let i = 0; i < 16; i++) d += Math.abs(a[i] - b[i]); if (d < 1e-3 * (1 + Math.abs(a[14]))) v++; }
      if (v > votes) { votes = v; D = a; }
    }
    return D;
  }
  // inverse of a rigid x uniform-scale matrix
  function invAffine(m) {
    const s2 = m[0] * m[0] + m[1] * m[1] + m[2] * m[2] || 1;
    const o = invRigid(m, new Float32Array(16));
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 4 + j] /= s2;
    o[12] /= s2; o[13] /= s2; o[14] /= s2;
    return o;
  }
  function orbitTarget(st) {
    const t = st.g.tgt;
    return t ? { x: t[0], y: t[1], z: t[2], via: 'orbit pivot (the camera\'s own motion)' } : null;
  }
  // The rigid matrices a camera draw used, kept per frame for orbitTick (keyed by program + location).
  function noteAff(st, pi) {
    const g = st.g;
    if (g.aff.size >= 24) return;
    for (const [key, e] of pi.aff) { const k = pi.id + ':' + (typeof key === 'string' ? key : st.rec.loc.get(key) || '?'); if (!g.aff.has(k)) g.aff.set(k, Float32Array.from(e.m)); }
  }

  // ------------------------------------------------------------ the surface: the drawn vertices, read back (v0.9.1)
  // The strict object test and the core glass need the subject's SURFACE (core.objectVerdict, core.coreGlass,
  // adapters' coreSet). A raw WebGL page has no scene graph, and its vertex data may be quantised and decoded
  // in the shader (or by a matrix): the bytes the page uploads are not positions. So the positions are taken
  // where the page itself makes them, from its own VERTEX SHADER, run once more per geometry through transform
  // feedback. For each camera draw (one that carries the camera; not a skybox, not instanced; triangles):
  //   - a COPY of the draw's program: the page's vertex shader with its main renamed and a new main that calls
  //     it and writes gl_Position to one more output, a trivial fragment shader, the page's attribute
  //     locations. Linked once per program (KHR_parallel_shader_compile when the context has it, else looked
  //     at a frame later); never page-visible;
  //   - right after the page's draw, in the page's own state (its vertex array, buffers, textures, uniform
  //     blocks), the copy takes the program's uniform values (getUniform: the vertex shader's only) and draws
  //     the draw's vertex range as POINTS, rasterizer discarded, into a buffer of ours (at most SURF.CAP_V
  //     vertices); a fence after it;
  //   - frames later, once the fence has passed (nothing waits on the GPU), the clip positions and the draw's
  //     indices are read back (the indices through a vertex array of ours, so the page's bindings never move),
  //     brought to the page camera's space with the inverse of the frame's projection, and spread BY AREA
  //     over the draw's triangles (core.sampleSurface; SURF.PART_PTS points kept per draw).
  // So the points are what the GPU rasterised for that draw: dequantisation, skinning and morphs included.
  // Each draw is read once, keyed by its vertex array, index buffer, range, mode and its occurrence in the frame
  // (a mesh redrawn with another model matrix is another instance; one instance redrawn by several passes reads
  // back the same points and is merged in coreSet); at most SURF.BUDGET_MS of captures and SURF.READ_MS of
  // read-backs per page frame (SURF.WAIT_MS per page frame, SURF.IDLE_MS per replay, while the object test waits on
  // the read), and only until the object test has decided (the set is then frozen and nothing more is read).
  // v0.9.2: the read does not need the page to keep drawing (a replay issues its draws again, and the object test
  // holds its verdict while the read progresses: ad.surfacePending); the uniforms reach the copy from the uniform
  // shadow (recTap: the page's last value of each, by name), not a getUniform per uniform per capture. The parts follow the camera through the
  // motion of the page's rigid model-view matrices since their capture (motion(), as the orbit pivot reads
  // it), so a turn needs no new read.
  // Checked before it is trusted: every position finite, the frame's P to undo, at least half of the draw's
  // triangles inside the captured range. A draw that fails, an instanced draw, or one past SURF.MAX_PARTS is
  // UNREAD and counts as other geometry (the page is then object-like at most). No transform feedback, or no
  // draw that could be read: the core is told why (set.none) and the rig stays the camera's.
  const SURF = { CAP_V: 131072, MAX_IDX: 600000, PART_PTS: 2048, PART_TRIS: 24000, POINTS: 12000, BUDGET_MS: 4, READ_MS: 4, IDLE_MS: 24, WAIT_MS: 12, STALL_MS: 15000, MAX_PARTS: 256, LINKS_PER_FRAME: 2, FLAT_TRIS: 16, APART: 0.02, KEEP: 30 };
  const TFB = 0x8C8E, TFO = 0x8E22, RAST_DISCARD = 0x8C89, COPY_READ = 0x8F36, ELEMENT = 0x8893, VAO_BINDING = 0x85B5, ELEMENT_BINDING = 0x8895;
  const TF_BINDING = 0x8E25, TF_ACTIVE = 0x8E24, TFB_BINDING = 0x8C8F, SYNC_STATUS = 0x9114, SIGNALED = 0x9119;
  function newSurf(gl) {
    const S = { on: !!(GL2 && GL2.transformFeedbackVaryings && GL2.fenceSync), why: null, copies: new WeakMap(), parts: new Map(), keys: new Set(), lastKeys: null, seen: new Map(), camf: 0, pollFrame: -1, occ: new Map(), capMs: 0, rms: 0, tries: 0, firstAt: -1, readMs: 0, skipBudget: 0,
      overflow: 0, ovfFrame: -1e9, fullAt: -1, tick: 0, evicted: 0, gets: 0, vlim: new Map(), tf: null, vao: null, par: null, ms: 0, links: 0, set: null, setKey: '', frozen: null, D: new Map(), Dframe: -1, captured: 0, reads: 0 };
    if (!S.on) S.why = 'this context cannot read its vertices back (no transform feedback)';
    try { S.par = S.on && GL2.getExtension.call(gl, 'KHR_parallel_shader_compile') ? 0x91B1 /* COMPLETION_STATUS_KHR */ : null; } catch (e) { S.par = null; }
    return S;
  }
  function freeSurf(st) {
    const S = st.sf, gl = st.gl;
    if (!S) return;
    S.on = false;
    for (const p of S.parts.values()) dropCapture(gl, p);
    try { if (S.tf) GL2.deleteTransformFeedback.call(gl, S.tf); if (S.vao) GL2.deleteVertexArray.call(gl, S.vao); } catch (e) { /* lost */ }
    S.tf = S.vao = null;
  }
  function dropCapture(gl, p) {
    try { if (p.buf) GL2.deleteBuffer.call(gl, p.buf); if (p.fence) GL2.deleteSync.call(gl, p.fence); } catch (e) { /* lost */ }
    p.buf = p.fence = null;
  }
  // After a camera draw (onDraw set g.sdraw): note it for this frame, and read it back if it is new.
  function surfAfter(st, gl, a, kind) {
    const S = st.sf, g = st.g, pi = g.sdraw;
    g.sdraw = null;
    if (!S || !S.on || !pi || pi.infinite) return; // a skybox (gl_Position.xyww) is stage by construction
    const mode = a[0];
    if (!(mode >= 4 && mode <= 6)) return; // points and lines carry no surface
    let key, vao, ebo = null, geo;
    try {
      vao = gl.getParameter(VAO_BINDING);
      if (kind === 'E' || kind === 'R') ebo = gl.getParameter(ELEMENT_BINDING);
      // the vertex array names the geometry; on the default one, attribute 0's buffer and offset do
      if (vao) geo = 'v' + idOf(vao);
      else { const b0 = gl.getVertexAttrib(0, 0x889F); geo = 'b' + (b0 ? idOf(b0) : 0) + '+' + gl.getVertexAttribOffset(0, 0x8645); }
    } catch (e) { return; }
    if (kind === 'A') key = `A${geo}:${mode}:${a[1]}:${a[2]}`;
    else if (kind === 'E') key = `E${geo}:${ebo ? idOf(ebo) : 0}:${mode}:${a[1]}:${a[2]}:${a[3]}`;
    else if (kind === 'R') key = `E${geo}:${ebo ? idOf(ebo) : 0}:${mode}:${a[3]}:${a[4]}:${a[5]}`;
    else key = `I${geo}:${mode}`;
    // the same geometry drawn again in a frame is another instance of it (a mesh reused with another model
    // matrix); a pass that redraws the same instance (a depth pre-pass) is merged after the read (coreSet)
    const nth = S.occ.get(key) || 0;
    S.occ.set(key, nth + 1);
    key += '#' + nth;
    S.keys.add(key);
    let p = S.parts.get(key);
    if (!p) {
      if (S.parts.size >= SURF.MAX_PARTS) evictParts(st);
      if (S.parts.size >= SURF.MAX_PARTS) { S.overflow++; S.ovfFrame = S.camf; if (S.fullAt < 0) S.fullAt = S.camf; return; }
      S.parts.set(key, (p = { key, st: kind === 'I' ? 'bad' : 'new', why: kind === 'I' ? 'instanced' : null }));
    }
    if (p.st !== 'new') return;
    if (S.ms > (S.boost ? SURF.IDLE_MS : S.waitPage ? SURF.WAIT_MS : SURF.BUDGET_MS)) { S.skipBudget++; return; }
    const t0 = performance.now();
    g.internal++;
    try { capture(st, gl, p, a, kind, ebo, geo); } catch (e) { p.st = 'bad'; p.why = 'capture failed: ' + (e && e.message); dropCapture(gl, p); } finally { g.internal--; }
    const dt = performance.now() - t0;
    S.ms += dt; S.capMs += dt; S.tries++;
    if (S.firstAt < 0) S.firstAt = now();
  }
  const MAT_COLS = { 0x8B5A: 2, 0x8B5B: 3, 0x8B5C: 4, 0x8B65: 2, 0x8B66: 2, 0x8B67: 3, 0x8B68: 3, 0x8B69: 4, 0x8B6A: 4 };
  const TYPE_BYTES = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x140B: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140C: 4 };
  // How many vertices every enabled per-vertex attribute the program reads can supply (a range past it is a GL
  // error). Only the copy's own attribute locations are asked about, and the answer is kept per geometry (its
  // vertex array): each query is a round trip to the GPU process.
  function vertexLimit(st, gl, c, geo) {
    const S = st.sf;
    const hit = S.vlim.get(geo);
    if (hit !== undefined) return hit;
    let n = Infinity;
    const prev = gl.getParameter(COPY_READ);
    try {
      for (const i of c.locs) {
        if (!gl.getVertexAttrib(i, 0x8622)) continue; // ENABLED
        const b = gl.getVertexAttrib(i, 0x889F); // BUFFER_BINDING
        if (!b) return 0;
        if (gl.getVertexAttrib(i, 0x88FE)) continue; // DIVISOR: per instance
        const type = gl.getVertexAttrib(i, 0x8625), size = gl.getVertexAttrib(i, 0x8623);
        const bytes = type === 0x8D9F || type === 0x8368 ? 4 : size * (TYPE_BYTES[type] || 4), stride = gl.getVertexAttrib(i, 0x8624) || bytes;
        const off = gl.getVertexAttribOffset(i, 0x8645);
        let len = st.rec.bufs ? st.rec.bufs.get(b) : undefined; // the size the sentinel saw uploaded
        if (len === undefined) { GL2.bindBuffer.call(gl, COPY_READ, b); len = gl.getBufferParameter(COPY_READ, 0x8764) | 0; } // BUFFER_SIZE
        n = Math.min(n, len >= off + bytes ? Math.floor((len - off - bytes) / stride) + 1 : 0);
      }
    } finally { GL2.bindBuffer.call(gl, COPY_READ, prev); }
    n = n === Infinity ? 0 : n;
    if (S.vlim.size > 4096) S.vlim.clear();
    S.vlim.set(geo, n);
    return n;
  }
  function capture(st, gl, p, a, kind, ebo, geo) {
    const S = st.sf, g = st.g;
    const c = copyOf(st, gl, g.prog);
    if (c === false) { p.st = 'bad'; p.why = 'its program could not be copied'; return; }
    if (!c) return; // still linking: the next time it is drawn
    if (!g.P || g.Pframe !== g.frames) return; // no projection in this frame (yet) to undo
    let first, n;
    if (kind === 'A') { first = a[1] | 0; n = a[2] | 0; }
    else if (kind === 'R') { first = a[1] | 0; n = (a[2] | 0) - first + 1; }
    else { first = 0; n = Infinity; }
    n = Math.min(n, Math.max(0, vertexLimit(st, gl, c, geo) - first), SURF.CAP_V);
    if (!(n >= 3)) { p.st = 'bad'; p.why = 'no vertex range'; return; }
    if (gl.getParameter(TF_ACTIVE) || gl.isEnabled(RAST_DISCARD)) return; // the page's own transform feedback: not now
    if (!S.tf) S.tf = GL2.createTransformFeedback.call(gl);
    const prevTf = gl.getParameter(TF_BINDING), prevTfb = gl.getParameter(TFB_BINDING);
    const buf = GL2.createBuffer.call(gl);
    p.buf = buf;
    try {
      GL2.bindBuffer.call(gl, TFB, buf);
      GL2.bufferData.call(gl, TFB, n * 16, 0x88E1 /* STREAM_READ */);
      GL2.useProgram.call(gl, c.prog);
      copyUniforms(st, gl, c, g.prog);
      GL2.bindTransformFeedback.call(gl, TFO, S.tf);
      GL2.bindBufferBase.call(gl, TFB, 0, buf);
      GL2.enable.call(gl, RAST_DISCARD);
      GL2.beginTransformFeedback.call(gl, 0 /* POINTS */);
      GL2.drawArrays.call(gl, 0, first, n);
      GL2.endTransformFeedback.call(gl);
    } finally {
      GL2.disable.call(gl, RAST_DISCARD);
      try { GL2.bindBufferBase.call(gl, TFB, 0, null); GL2.bindBuffer.call(gl, TFB, null); } catch (e) { /* ignore */ }
      GL2.bindTransformFeedback.call(gl, TFO, prevTf);
      GL2.bindBuffer.call(gl, TFB, prevTfb);
      GL2.useProgram.call(gl, g.prog);
    }
    p.fence = GL2.fenceSync.call(gl, 0x9117 /* SYNC_GPU_COMMANDS_COMPLETE */, 0);
    GL2.flush.call(gl); // a fence only signals once it reaches the GPU: on an idle page nothing else flushes it
    p.first = first; p.n = n; p.mode = a[0];
    p.Pinv = core.invert4(g.P); p.ref = g.replaying ? g.affPrev : g.aff; // a replay draws the last page frame's camera
    if (kind === 'E' || kind === 'R') { p.ebo = ebo; p.count = kind === 'E' ? a[1] | 0 : a[3] | 0; p.itype = kind === 'E' ? a[2] : a[4]; p.ioff = kind === 'E' ? a[3] | 0 : a[5] | 0; }
    else { p.ebo = null; p.count = n; }
    if (!p.ebo && (kind === 'E' || kind === 'R')) { p.st = 'bad'; p.why = 'no index buffer'; dropCapture(gl, p); return; }
    p.st = 'capt';
    S.captured++;
  }
  // The program's copy: null while it links (or before it is made), false when it cannot be made.
  function copyOf(st, gl, prog) {
    const S = st.sf;
    let c = S.copies.get(prog);
    if (c === undefined) {
      if (S.links >= (S.boost ? 4 * SURF.LINKS_PER_FRAME : SURF.LINKS_PER_FRAME)) return null;
      S.links++;
      c = makeCopy(gl, prog);
      if (c) c.at = S.tick;
      S.copies.set(prog, c);
      if (!c) warnOnce('gl-surf-copy', 'GL-level: a camera program could not be copied to read its vertices back: those draws stay unread');
      return c ? null : false;
    }
    if (!c) return false;
    if (!c.ready) {
      if (S.par && !gl.getProgramParameter(c.prog, S.par)) return null;
      if (!S.par && c.at === S.tick) return null; // at least a frame (a page frame or a replay) to link
      if (!gl.getProgramParameter(c.prog, 0x8B82 /* LINK_STATUS */)) {
        warnOnce('gl-surf-link', 'GL-level: a copied camera program did not link: those draws stay unread', gl.getProgramInfoLog(c.prog));
        try { GL2.deleteProgram.call(gl, c.prog); } catch (e) { /* ignore */ }
        S.copies.set(prog, false);
        return false;
      }
      finishCopy(gl, prog, c);
      c.ready = true;
    }
    return c;
  }
  function makeCopy(gl, prog) {
    let src = '';
    for (const sh of gl.getAttachedShaders(prog) || []) if (gl.getShaderParameter(sh, SHADER_TYPE) === VERTEX_SHADER) src = gl.getShaderSource(sh) || '';
    const MAIN = /\bvoid\s+main\s*\(\s*(?:void\s*)?\)/;
    if (!MAIN.test(src)) return false;
    const v3 = /^\s*#\s*version\s+300\s+es/.test(src);
    const vs = src.replace(MAIN, 'void dxr_tf_main()') + (v3 ? '\nout highp vec4 dxr_tf_p;\n' : '\nvarying highp vec4 dxr_tf_p;\n') + 'void main(){dxr_tf_main();dxr_tf_p=gl_Position;}\n';
    const fs = v3 ? '#version 300 es\nprecision mediump float;\nout vec4 dxr_tf_o;\nvoid main(){dxr_tf_o=vec4(0.0);}\n' : 'precision mediump float;\nvoid main(){gl_FragColor=vec4(0.0);}\n';
    const p = GL2.createProgram.call(gl);
    for (const [type, s] of [[VERTEX_SHADER, vs], [0x8B30 /* FRAGMENT_SHADER */, fs]]) {
      const sh = GL2.createShader.call(gl, type);
      GL2.shaderSource.call(gl, sh, s); GL2.compileShader.call(gl, sh); GL2.attachShader.call(gl, p, sh); GL2.deleteShader.call(gl, sh);
    }
    const nA = gl.getProgramParameter(prog, 0x8B89) | 0; // ACTIVE_ATTRIBUTES: the page's locations
    const locs = [];
    for (let i = 0; i < nA; i++) {
      const at = gl.getActiveAttrib(prog, i);
      if (!at || /^gl_/.test(at.name)) continue;
      const l = gl.getAttribLocation(prog, at.name);
      if (l < 0) continue;
      GL2.bindAttribLocation.call(gl, p, l, at.name);
      const cols = MAT_COLS[at.type] || 1; // a matrix attribute takes one location per column, an array one per element
      for (let k = 0; k < cols * Math.max(1, at.size); k++) locs.push(l + k);
    }
    GL2.transformFeedbackVaryings.call(gl, p, ['dxr_tf_p'], 0x8C8D /* SEPARATE_ATTRIBS */);
    GL2.linkProgram.call(gl, p);
    return { prog: p, ready: false, at: -1, unis: [], blocks: [], fixed: new Map(), bound: false, locs };
  }
  // The copy's active uniforms (the vertex shader's: its fragment shader has none), paired with the page
  // program's locations; its uniform blocks, paired by name.
  function finishCopy(gl, prog, c) {
    const n = gl.getProgramParameter(c.prog, ACTIVE_UNIFORMS) | 0;
    const idx = [];
    for (let i = 0; i < n; i++) idx.push(i);
    const inBlock = n ? gl.getActiveUniforms(c.prog, idx, 0x8A3A /* UNIFORM_BLOCK_INDEX */) : [];
    let budget = 1024;
    for (let i = 0; i < n && budget > 0; i++) {
      if (inBlock[i] !== -1) continue;
      const u = gl.getActiveUniform(c.prog, i);
      if (!u) continue;
      const base = u.name.replace(/\[0\]$/, '');
      for (let k = 0; k < Math.max(1, u.size) && budget > 0; k++, budget--) {
        const name = u.size > 1 ? `${base}[${k}]` : u.name;
        const lc = GL2.getUniformLocation.call(gl, c.prog, name), lp = GL2.getUniformLocation.call(gl, prog, name);
        if (lc && lp) c.unis.push({ type: u.type, lc, lp, name });
      }
    }
    const nb = gl.getProgramParameter(c.prog, 0x8A36 /* ACTIVE_UNIFORM_BLOCKS */) | 0;
    for (let i = 0; i < nb; i++) {
      const pb = gl.getUniformBlockIndex(prog, gl.getActiveUniformBlockName(c.prog, i));
      if (pb !== 0xFFFFFFFF) c.blocks.push({ ci: i, pi: pb });
    }
  }
  // The vertex shader's uniform values onto the copy: the page's last value of each (the uniform shadow, recTap:
  // the setter it used, replayed on the copy's location), else getUniform, once per program (a value the page
  // has not set since the adapter took the context is one it set before: it does not change per draw).
  // An array uploaded through its first element covers the elements after it.
  function copyUniforms(st, gl, c, prog) {
    const sh = st.g.uv.get(prog);
    let whole = null;
    for (const u of c.unis) {
      const nm = u.name, k = nm.lastIndexOf('['), base = k > 0 ? nm.slice(0, k) : nm;
      let sv = sh && sh.get(nm);
      if (!sv && sh) {
        if (nm === base + '[0]') sv = sh.get(base);
        else if (nm === base) sv = sh.get(base + '[0]');
      }
      if (sv) {
        const a = sv[1].slice();
        a[0] = u.lc;
        try { apply(GL2[sv[0]], gl, a); } catch (e) { /* a mismatched setter: the copy keeps its default */ }
        if (k > 0 || nm === base) (whole || (whole = new Set())).add(base);
        continue;
      }
      if (k > 0 && whole && whole.has(base)) continue; // set with the array's first element
      let v = c.fixed.get(nm);
      if (v === undefined) { v = gl.getUniform(prog, u.lp); c.fixed.set(nm, v); st.sf.gets++; }
      if (v !== null && v !== undefined) setUniform(gl, u.type, u.lc, v);
    }
    if (!c.bound) { c.bound = true; for (const b of c.blocks) GL2.uniformBlockBinding.call(gl, c.prog, b.ci, gl.getActiveUniformBlockParameter(prog, b.pi, 0x8A3F /* UNIFORM_BLOCK_BINDING */)); }
  }
  function setUniform(gl, type, l, v) {
    const iv = (x) => (typeof x === 'number' || typeof x === 'boolean' ? +x : Int32Array.from(x, Number));
    switch (type) {
      case 0x1406: return GL2.uniform1f.call(gl, l, v);
      case 0x8B50: return GL2.uniform2fv.call(gl, l, v);
      case 0x8B51: return GL2.uniform3fv.call(gl, l, v);
      case 0x8B52: return GL2.uniform4fv.call(gl, l, v);
      case 0x8B53: case 0x8B57: return GL2.uniform2iv.call(gl, l, iv(v));
      case 0x8B54: case 0x8B58: return GL2.uniform3iv.call(gl, l, iv(v));
      case 0x8B55: case 0x8B59: return GL2.uniform4iv.call(gl, l, iv(v));
      case 0x1405: return GL2.uniform1ui.call(gl, l, v);
      case 0x8DC6: return GL2.uniform2uiv.call(gl, l, v);
      case 0x8DC7: return GL2.uniform3uiv.call(gl, l, v);
      case 0x8DC8: return GL2.uniform4uiv.call(gl, l, v);
      case 0x8B5A: return GL2.uniformMatrix2fv.call(gl, l, false, v);
      case 0x8B5B: return GL2.uniformMatrix3fv.call(gl, l, false, v);
      case 0x8B5C: return GL2.uniformMatrix4fv.call(gl, l, false, v);
      case 0x8B65: return GL2.uniformMatrix2x3fv.call(gl, l, false, v);
      case 0x8B66: return GL2.uniformMatrix2x4fv.call(gl, l, false, v);
      case 0x8B67: return GL2.uniformMatrix3x2fv.call(gl, l, false, v);
      case 0x8B68: return GL2.uniformMatrix3x4fv.call(gl, l, false, v);
      case 0x8B69: return GL2.uniformMatrix4x2fv.call(gl, l, false, v);
      case 0x8B6A: return GL2.uniformMatrix4x3fv.call(gl, l, false, v);
      default: return GL2.uniform1i.call(gl, l, iv(v)); // int, bool, the samplers
    }
  }
  // Per page frame: the frame's draw keys, the frame budget, and the read-backs whose fence has passed
  // (coreSet polls too, for a page that stopped drawing).
  function surfFrame(st) {
    const S = st.sf;
    if (!S) return;
    S.ms = 0; S.rms = 0; S.links = 0; S.occ.clear(); S.tick++;
    // the scene: the draws of the last SURF.KEEP frames that drew with the camera (a viewer may draw a pass only
    // on some frames: one frame alone would make the set flicker and never settle)
    if (S.keys.size) {
      S.camf++;
      for (const k of S.keys) S.seen.set(k, S.camf);
      S.keys = new Set();
      const keep = [];
      for (const [k, f] of S.seen) { if (S.camf - f < SURF.KEEP) keep.push(k); else S.seen.delete(k); }
      S.lastKeys = keep.sort();
    }
    surfPoll(st);
  }
  function surfPoll(st) {
    const S = st.sf, gl = st.gl;
    if (!S || !S.on) return;
    for (const p of S.parts.values()) {
      if (p.st !== 'capt' || S.rms > (S.boost ? SURF.IDLE_MS : S.waitPage ? SURF.WAIT_MS : SURF.READ_MS)) continue;
      let ok = false;
      try { ok = gl.getSyncParameter(p.fence, SYNC_STATUS) === SIGNALED; } catch (e) { p.st = 'bad'; p.why = 'fence lost'; dropCapture(gl, p); continue; }
      if (!ok) continue;
      const t0 = performance.now();
      st.g.internal++;
      try { readBack(st, gl, p); } catch (e) { p.st = 'bad'; p.why = 'read-back failed: ' + (e && e.message); } finally { st.g.internal--; dropCapture(gl, p); }
      S.rms += performance.now() - t0; S.readMs += performance.now() - t0;
    }
  }
  function readBack(st, gl, p) {
    const S = st.sf;
    const clip = new Float32Array(p.n * 4);
    const prev = gl.getParameter(COPY_READ);
    try { GL2.bindBuffer.call(gl, COPY_READ, p.buf); GL2.getBufferSubData.call(gl, COPY_READ, 0, clip); } finally { GL2.bindBuffer.call(gl, COPY_READ, prev); }
    // the draw's indices (made relative to the captured range), as a triangle list
    let I = null;
    if (p.ebo) {
      const cnt = Math.min(p.count, SURF.MAX_IDX), T = p.itype === 0x1401 ? Uint8Array : p.itype === 0x1403 ? Uint16Array : Uint32Array;
      I = new T(cnt);
      if (!S.vao) S.vao = GL2.createVertexArray.call(gl);
      const pv = gl.getParameter(VAO_BINDING);
      try { GL2.bindVertexArray.call(gl, S.vao); GL2.bindBuffer.call(gl, ELEMENT, p.ebo); GL2.getBufferSubData.call(gl, ELEMENT, p.ioff, I); GL2.bindBuffer.call(gl, ELEMENT, null); } finally { GL2.bindVertexArray.call(gl, pv); }
    }
    const tri = [];
    let total = 0;
    const nIdx = I ? I.length : p.count;
    const at = I ? (i) => I[i] - p.first : (i) => i;
    const push = (x, y, z) => { total++; if (x >= 0 && y >= 0 && z >= 0 && x < p.n && y < p.n && z < p.n) tri.push(x, y, z); };
    if (p.mode === 4) for (let i = 0; i + 2 < nIdx; i += 3) push(at(i), at(i + 1), at(i + 2));
    else if (p.mode === 5) for (let i = 0; i + 2 < nIdx; i++) push(at(i), at(i + 1), at(i + 2));
    else for (let i = 1; i + 1 < nIdx; i++) push(at(0), at(i), at(i + 1));
    p.tris = total;
    if (!total || tri.length / 3 < 0.5 * total) { p.st = 'bad'; p.why = `only ${tri.length / 3} of ${total} triangle(s) inside the captured range`; return; }
    // clip -> the page camera's space (the frame's P undone)
    const M = p.Pinv, P3 = new Float32Array(p.n * 3);
    let bad = 0, inView = 0;
    for (let v = 0; v < p.n; v++) {
      const x = clip[v * 4], y = clip[v * 4 + 1], z = clip[v * 4 + 2], w = clip[v * 4 + 3];
      const hw = M[3] * x + M[7] * y + M[11] * z + M[15] * w;
      if (!isFinite(x + y + z + w) || !(Math.abs(hw) > 1e-12)) { bad++; continue; }
      P3[v * 3] = (M[0] * x + M[4] * y + M[8] * z + M[12] * w) / hw;
      P3[v * 3 + 1] = (M[1] * x + M[5] * y + M[9] * z + M[13] * w) / hw;
      P3[v * 3 + 2] = (M[2] * x + M[6] * y + M[10] * z + M[14] * w) / hw;
      if (w > 0 && Math.abs(x) <= 1.05 * w && Math.abs(y) <= 1.05 * w) inView++;
    }
    if (bad) { p.st = 'bad'; p.why = `${bad} vertex position(s) not finite`; return; }
    const cand = { m: IDENT, P: P3, I: Uint32Array.from(tri) };
    const parts = core.sampleSurface([cand], SURF.PART_PTS, SURF.PART_TRIS);
    if (!parts.length || !(cand.area > 0)) { p.st = 'bad'; p.why = 'no area'; return; }
    const q = parts[0].pts, k = parts[0].k;
    // centre, radius and principal extents (the stage test: a flat part reads thin at any orientation)
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < k * 3; i += 3) { cx += q[i]; cy += q[i + 1]; cz += q[i + 2]; }
    cx /= k; cy /= k; cz /= k;
    let r = 0;
    const C = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < k * 3; i += 3) {
      const x = q[i] - cx, y = q[i + 1] - cy, z = q[i + 2] - cz;
      r = Math.max(r, Math.hypot(x, y, z));
      C[0] += x * x; C[1] += y * y; C[2] += z * z; C[3] += x * y; C[4] += x * z; C[5] += y * z;
    }
    p.pts = q; p.k = k; p.area = cand.area; p.c = [cx, cy, cz]; p.r = r; p.ext = eig3(C.map((x) => x / k)).map((x) => Math.sqrt(Math.max(0, x)));
    p.inView = +(inView / p.n).toFixed(3);
    p.st = 'done';
    S.reads++;
  }
  // Eigenvalues of a symmetric 3x3 (xx, yy, zz, xy, xz, yz): Jacobi sweeps.
  function eig3(c) {
    const a = [[c[0], c[3], c[4]], [c[3], c[1], c[5]], [c[4], c[5], c[2]]];
    for (let sweep = 0; sweep < 12; sweep++) {
      for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
        if (Math.abs(a[i][j]) < 1e-30) continue;
        const th = 0.5 * Math.atan2(2 * a[i][j], a[j][j] - a[i][i]), cs = Math.cos(th), sn = Math.sin(th);
        for (let k = 0; k < 3; k++) { const x = a[k][i], y = a[k][j]; a[k][i] = cs * x - sn * y; a[k][j] = sn * x + cs * y; }
        for (let k = 0; k < 3; k++) { const x = a[i][k], y = a[j][k]; a[i][k] = cs * x - sn * y; a[j][k] = sn * x + cs * y; }
      }
    }
    return [a[0][0], a[1][1], a[2][2]];
  }
  // The camera's motion since a part was captured, as a matrix on page-camera-space points: the rigid
  // model-view matrices of the capture frame against the last frame's (motion(): the change most of them
  // agree on); identity when the camera has not moved or nothing tells.
  function sinceCapture(st, ref) {
    const S = st.sf, g = st.g;
    if (S.Dframe !== g.frames) { S.D.clear(); S.Dframe = g.frames; }
    let D = S.D.get(ref);
    if (D === undefined) {
      D = (ref && g.affPrev && ref !== g.affPrev && motion(g.affPrev, ref)) || IDENT;
      S.D.set(ref, D);
    }
    return D;
  }
  // adapters' coreSet (core.objectVerdict, core.coreGlass, core.cursorTick): the subject's surface, in the
  // page camera's space (the sampler's camera is the identity).
  function coreSet(st, s, ref) {
    const S = st.sf;
    if (!S) return null;
    if (S.why) return { none: S.why };
    if (st.g.frames === S.pollFrame) S.rms = 0; // a page that stopped drawing: the budget is per session frame then
    S.pollFrame = st.g.frames;
    const done = st.verdict && st.verdict.done;
    if (done && !S.frozen) { S.frozen = S.set || true; S.on = false; for (const p of S.parts.values()) if (p.st === 'capt') dropCapture(st.gl, p); }
    if (done) { if (S.frozen === true) return null; livePose(st, S.frozen); return S.frozen; }
    surfPoll(st);
    const keys = S.lastKeys;
    if (!keys || !keys.length) { S.nullWhy = 'no keys'; return null; }
    let pending = 0, unread = S.camf - S.ovfFrame < SURF.KEEP ? 1 : 0; // draws past SURF.MAX_PARTS in the scene's recent frames
    const use = [];
    for (const k of keys) {
      const p = S.parts.get(k);
      if (!p) { if (roomFor(S)) pending++; else unread++; } // a draw with no part yet: read on a later draw / replay, unless the scene really has too many
      else if (p.st === 'new' || p.st === 'capt') pending++;
      else if (p.st === 'bad') unread++;
      else use.push(p);
    }
    if (pending) { S.nullWhy = `pending ${pending} of ${keys.length}`; return null; } // the whole frame is read before anything is decided from it
    // one instance drawn by several passes: the same geometry with the same points (centre, size, area) is one part
    const live = (p) => { const m = sinceCapture(st, p.ref), c = p.c; return [m[0] * c[0] + m[4] * c[1] + m[8] * c[2] + m[12], m[1] * c[0] + m[5] * c[1] + m[9] * c[2] + m[13], m[2] * c[0] + m[6] * c[1] + m[10] * c[2] + m[14]]; };
    for (const p of use) p.lc = live(p);
    for (let i = use.length - 1; i > 0; i--) {
      const a = use[i], base = a.key.replace(/#\d+$/, '');
      const same = (b) => b.key.replace(/#\d+$/, '') === base && Math.abs(b.area - a.area) <= 1e-4 * a.area && Math.abs(b.r - a.r) <= 1e-4 * a.r &&
        Math.hypot(b.lc[0] - a.lc[0], b.lc[1] - a.lc[1], b.lc[2] - a.lc[2]) <= 1e-3 * (a.r + Math.hypot(a.lc[0], a.lc[1], a.lc[2]));
      if (use.slice(0, i).some(same)) use.splice(i, 1);
    }
    if (!use.length) {
      const why = [...S.parts.values()].map((p) => p.why).filter(Boolean)[0] || 'unread';
      return { none: `none of the scene's draws could be read back (${why})` };
    }
    const F = (ref && ref.F) || core.stageFrame(s, ref && ref.d > 0 ? ref.d : 0);
    // the cache is per frame too: which parts are stage or other depends on the frame they are judged in (a set built
    // for another caller's frame, e.g. the glass's mid-intro, must not be the verdict's)
    const setKey = use.map((p) => p.key).join('|') + '#' + unread + '@' + [F.tx, F.ty, F.tz, F.Rf].map((x) => (isFinite(x) ? x.toPrecision(4) : 'inf')).join(',');
    if (S.set && S.setKey === setKey) { livePose(st, S.set); return S.set; }
    const subj = [];
    let skipped = 0, other = 0, total = 0;
    for (const p of use) {
      const m = p.m || (p.m = new Float32Array(16));
      m.set(sinceCapture(st, p.ref));
      const x = m[0] * p.c[0] + m[4] * p.c[1] + m[8] * p.c[2] + m[12], y = m[1] * p.c[0] + m[5] * p.c[1] + m[9] * p.c[2] + m[13], z = m[2] * p.c[0] + m[6] * p.c[1] + m[10] * p.c[2] + m[14];
      let sg = core.isStage(x, y, z, p.r, p.ext[0], p.ext[1], p.ext[2], F);
      // a few flat triangles, not small, beside other geometry (a floor, a shadow catcher, a backdrop card): a viewer's furniture
      if (!sg && use.length > 1 && p.tris <= SURF.FLAT_TRIS && p.r >= 0.1 * F.Rf && Math.min(...p.ext) < 0.03 * Math.max(...p.ext)) sg = 3;
      p.stage = sg;
      p.wc = [x, y, z];
      if (sg) { skipped++; if (sg === 2 || sg === 4) other++; continue; }
      subj.push(p); total += p.area;
    }
    // SEPARATE OBJECTS. A page's draws are parts (a body, its wheels, its glass), not objects: the parts whose
    // bounding spheres touch are joined, and every further group holding SURF.APART of the area is another
    // object in the scene (set.other: the page is then object-like at most).
    const apart = groups(subj, total);
    other += apart;
    const parts = subj.map((p) => {
      const k = Math.min(p.k, Math.max(8, Math.round((SURF.POINTS * p.area) / total)));
      return { pts: k === p.k ? p.pts : p.pts.subarray(0, k * 3), k, stride: 3, m: p.m, name: p.key };
    });
    if (!parts.length) S.nullWhy = `every part is stage (${use.length} read, ${skipped} stage: ${JSON.stringify(use.slice(0, 6).map((p) => [p.stage, +p.r.toPrecision(3), p.wc.map((x) => +x.toPrecision(3))]))})`;
    const set = parts.length ? { parts, other: other + unread, note: `${use.length} draw(s) read back from the page's vertex shader, ${skipped} left out as stage (${other - apart} of them other geometry)${apart ? `, ${apart + 1} separate objects` : ''}${unread ? `, ${unread} unread` : ''}` } : null;
    S.set = set; S.setKey = setKey;
    return set;
  }
  // How many groups of touching parts beyond the largest hold at least SURF.APART of the subject's area.
  function groups(subj, total) {
    const n = subj.length, up = subj.map((_, i) => i);
    const find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of subj) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], p.wc[c] - p.r); hi[c] = Math.max(hi[c], p.wc[c] + p.r); }
    const gap = 0.02 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = subj[i], b = subj[j];
      if (Math.hypot(a.wc[0] - b.wc[0], a.wc[1] - b.wc[1], a.wc[2] - b.wc[2]) <= a.r + b.r + gap) up[find(i)] = find(j);
    }
    const area = new Map();
    subj.forEach((p, i) => { const r = find(i); area.set(r, (area.get(r) || 0) + p.area); });
    const big = [...area.values()].filter((x) => x >= SURF.APART * total).length;
    return Math.max(0, big - 1);
  }
  function livePose(st, set) { for (const q of set.parts) { const p = st.sf.parts.get(q.name); if (p) q.m.set(sinceCapture(st, p.ref)); } }
  function surfStats(st) {
    const S = st.sf;
    if (!S) return null;
    const n = { new: 0, capt: 0, done: 0, bad: 0 }, why = {};
    for (const p of S.parts.values()) { n[p.st]++; if (p.why) why[p.why] = (why[p.why] || 0) + 1; }
    const parts = DEV ? [...S.parts.values()].filter((p) => p.st === 'done').slice(0, 40).map((p) => ({ key: p.key, tris: p.tris, area: +p.area.toPrecision(3), c: p.c.map((x) => +x.toPrecision(4)), r: +p.r.toPrecision(3), ext: p.ext.map((x) => +x.toPrecision(3)), inView: p.inView, stage: p.stage })) : undefined;
    return { on: S.on, why: S.why, parts: S.parts.size, ...n, frameKeys: S.lastKeys ? S.lastKeys.length : 0, overflow: S.overflow, captured: S.captured, reads: S.reads, unread: why, tries: S.tries, capMs: +S.capMs.toFixed(1), readMs: +S.readMs.toFixed(1), gets: S.gets, evicted: S.evicted, skipBudget: S.skipBudget, sinceFirst: S.firstAt < 0 ? null : Math.round(now() - S.firstAt), camf: S.camf,
      set: S.set ? S.set.note : null, frozen: !!S.frozen, nullWhy: S.nullWhy || null, list: parts };
  }

  // ------------------------------------------------------------ the adapter hooks the core calls
  const ad = {
    label: () => 'WebGL2 (GL level)',
    unqualified(st) {
      if (st.dead) return st.flatReason || 'left';
      const g = st.g;
      if (core.claims(st.canvas, ENGINE)) { retire(st, 'an engine adapter claimed the canvas'); return 'an engine adapter claimed the canvas'; }
      const where = core.canvasPlacement(st.canvas);
      if (where) return where;
      if (g.frames < 3) return `watching the WebGL stream (${g.frames} frames so far)`;
      if (g.lastCamFrame < 0 || g.frames - g.lastCamFrame > 30) return 'no perspective camera draw seen at the WebGL level (a 2D / orthographic canvas)';
      if (!g.P && !(st.lastFrame && st.lastFrame.cam)) return 'no camera projection recognised';
      if (g.lastViewports > 1) return 'the screen is drawn in several viewports';
      if (!(st.L.w > 0 && st.L.h > 0)) return 'canvas has no size yet';
      return core.cssEffect(st.canvas);
    },
    hasCamera: (st) => !!st.g.P || (st.g.frames - st.g.lastCamFrame) < 120,
    // The page's near / far from its P, near loosened 4x: a viewer that fits its clip planes tightly round the
    // model (Sketchfab: near ~ 0.9 x the distance to the model's front) would otherwise put its own orbit target
    // inside the core's 2 x near guard and pin the convergence there. Only the core's clamps read it: the eye
    // matrices keep the page's own depth rows.
    depthRange: (st) => { const P = st.g.P; if (!P) return { near: 0.1, far: 1000 }; const f = frustumOf(P); return { near: f.near * NEAR_LOOSEN, far: f.far }; },
    rigFov: (st) => (st.g.P ? frustumOf(st.g.P).fov : Math.PI / 4),
    sampler(st) {
      const P = st.g.P;
      if (!P) return null;
      const f = frustumOf(P);
      const pts = st.g.origins.slice();
      st.g.origins.length = 0;
      if (pts.length) st.lastOrigins = pts; // the last frames that had any
      const use = pts.length ? pts : st.lastOrigins || [];
      return {
        cameraPose: IDENT, viewMatrix: IDENT, tanHalfFov: f.tan, aspect: f.aspect, near: f.near * NEAR_LOOSEN, far: f.far,
        forEachBounds(cb) { for (let i = 0; i < use.length; i += 3) if (cb(use[i], use[i + 1], use[i + 2], 0) === false) return; },
      };
    },
    target: (st) => GLX.target(st),
    coreSet: (st, s, ref) => coreSet(st, s, ref),
    // The target here is inferred (an orbit pivot read from the camera's motion, or the estimator), never the page's:
    // the object test measures at the depth of the read surface (core objectVerdict, AT THE SUBJECT).
    inferredTarget: () => true,
    // How long the page's camera has been still (its rigid model-view matrices unchanged), ms; Infinity if never seen moving.
    cameraStillMs: (st) => (st.g.camMovedAt ? now() - st.g.camMovedAt : Infinity),
    // The surface read is still under way (draws not read yet, and a recorded frame to replay them from):
    // the strict object test holds its verdict past T.settleMaxMs (core objectVerdict, up to T.settleHoldMs).
    // Held while the read makes progress (a draw captured, read or given up on within SURF.STALL_MS): a read that
    // has stalled has definitively failed, and the verdict is then made from what there is.
    surfacePending(st) {
      const S = st.sf;
      if (!S || !surfPending(st, false)) return false;
      let bad = 0;
      for (const p of S.parts.values()) if (p.st === 'bad') bad++;
      const sig = S.captured * 1e6 + S.reads * 1e3 + bad + S.evicted * 1e9 + S.parts.size * 1e12;
      const t = now();
      if (sig !== S.progSig || !S.progAt) { S.progSig = sig; S.progAt = t; }
      const ok = t - S.progAt < SURF.STALL_MS;
      if (!ok) warnOnce('gl-surf-stall', `GL-level: the surface read made no progress for ${SURF.STALL_MS} ms (${JSON.stringify({ parts: S.parts.size, captured: S.captured, reads: S.reads, bad, keys: S.lastKeys && S.lastKeys.length, camf: S.camf })}): the object test decides from what there is`);
      return ok;
    },
    fakeViewParams(st) { const f = frustumOf(st.g.P || IDENT); return { near: f.near, far: f.far, t: f.near * f.tan, aspect: st.L.w / (st.L.h || 1) }; },
    beforeActive(st) {
      st.L = { w: realW(st.canvas), h: realH(st.canvas), pr: 1 };
      core.virtualizeCanvas(st, () => { if (applyRealSize(st)) repaint(st); });
    },
    afterActive(st) {
      st.made = st.made || [];
      applyRealSize(st);
      virtualizeBuffer(st);
    },
    firstDraw(st) {
      // the mono frame just copied, into both halves: the flat pair under the cover
      const c = st.g.mono, R = st.R;
      if (!c) return;
      paint(st, c, 0, 0, c.w, c.h, 0, 0, R.eyeW, R.eyeH);
      paint(st, c, 0, 0, c.w, c.h, R.eyeW, 0, 2 * R.eyeW, R.eyeH);
      copyBuffer(st, 'copy');
      core.drew(st);
    },
    redraw(st) {
      const g = st.g;
      if (g.drewSince) { g.drewSince = false; return; }
      // the page drew nothing since the last session frame: its last frame again, with the current eyes,
      // when the pair it was drawn with moved or the surface read is waiting on its draws (REPLAY, above)
      if (st.r && st.r.last) {
        const R = st.r, sw = surfWants(st), mv = keyMoved(st);
        if ((sw || mv) && replayFrame(st, sw)) return;
      }
      const c = g.copy, R = st.R;
      if (!c || !R || c.w !== R.W || c.h !== R.H) return;
      if (paint(st, c, 0, 0, c.w, c.h, 0, 0, c.w, c.h)) {
        st.stats.replays++;
        core.drew(st);
        if (st.outCoverDue) { g.internal++; st.depth++; try { core.takeOutCover(st); } finally { st.depth--; g.internal--; } }
      }
    },
    coverAfterDraw: true,
    surface: (st) => core.surfaces.gl(st.gl),
    restore(st, wasLive) {
      const g = st.g, gl = st.gl;
      core.unvirtualizeCanvas(st);
      unvirtualizeBuffer(st);
      if (wasLive) {
        st.depth++;
        try {
          const c = g.copy, R = st.R;
          const w = Math.floor(st.L.w), h = Math.floor(st.L.h);
          if (realW(st.canvas) !== w) CANVAS_W.set.call(st.canvas, w);
          if (realH(st.canvas) !== h) CANVAS_H.set.call(st.canvas, h);
          // the left eye of the last pair (flat by now: the depth faded out first), as the mono frame
          if (c && R) {
            paint(st, c, 0, 0, Math.min(R.eyeW, c.w), Math.min(R.eyeH, c.h), 0, 0, w, h);
            copyBuffer(st, 'mono'); // the picture on screen now is where the next go-live starts (wake), not the last go-live's
          }
        } catch (e) { /* the page's next frame repaints */ } finally { st.depth--; }
      }
      disposeTwins(st);
      freeScreens(st);
      g.copy = null;
      return true;
    },
    flipIdle(st) {
      if (!st.armed || !st.g.mono) return;
      const c = st.g.mono;
      paint(st, c, 0, 0, c.w, c.h, 0, 0, c.w, c.h); // the page's last frame back on the screen: the cover is taken from it
      core.flip(st);
    },
    wake(st) {
      const c = st.g.mono || st.g.copy;
      if (!c || st.active) return;
      paint(st, c, 0, 0, c.w, c.h, 0, 0, GL2_DBW(st.gl), GL2_DBH(st.gl));
      noteScreen(st);
    },
    describe: (st) => ({
      page: { w: st.L.w, h: st.L.h, pr: 1, canvasWidthSeenByPage: st.canvas.width },
      extra: { gl: glStats(st) },
    }),
  };
  function glStats(st) {
    const g = st.g, f = st.lastFrame || newFrame();
    return {
      frames: g.frames, camFrames: g.camFrames, calls: g.calls, P: g.P ? Array.from(g.P, (x) => +x.toPrecision(5)) : null,
      last: { clip: f.clip, draws: f.draws, cam: f.cam, camScreen: f.camScreen, camChain: f.camChain, doubled: f.doubled, single: f.single, screen: f.screen, viewports: [...f.vps] },
      ow: g.ow, affKeys: g.affPrev ? [...g.affPrev.keys()] : null, twins: (st.made || []).length, target: g.tgt ? g.tgt.map((x) => +x.toPrecision(4)) : null, msaa: st.msaa === undefined ? null : st.msaa,
      surface: surfStats(st),
      replay: st.r ? { frames: st.r.frames, calls: st.r.calls, last: st.r.last ? st.r.last.length / 2 : 0, lossy: st.r.lossy, hist: !!st.r.lastHist, hsubs: st.r.hsubs || 0, replays: st.r.replays, ms: +st.r.ms.toFixed(1), cur: st.r.cur.length / 2, why: st.r.why, lastFrame: st.lastReplay ? { draws: st.lastReplay.draws, cam: st.lastReplay.cam, doubled: st.lastReplay.doubled, screen: st.lastReplay.screen } : null } : null,
    };
  }
  // The 2:1 store (core.realSizeFor), the page keeping its mono view of it.
  function applyRealSize(st) {
    const R = core.realSizeFor(st);
    st.R = R;
    if (realW(st.canvas) === R.W && realH(st.canvas) === R.H) return false;
    st.stats.resizes++;
    st.depth++;
    try { CANVAS_W.set.call(st.canvas, R.W); CANVAS_H.set.call(st.canvas, R.H); } finally { st.depth--; }
    return true;
  }
  // A resize while live cleared the store: the last pair, rescaled, until the page's next frame.
  function repaint(st) {
    const c = st.g.copy, R = st.R;
    if (c && R) paint(st, c, 0, 0, c.w, c.h, 0, 0, R.W, R.H);
  }

  // DEV ONLY: the last side-by-side frame as drawn (the copy), as a PNG data URL, for the live probes
  // (test/gl-level/probe-skf.mjs): a page that keeps preserveDrawingBuffer false reads back empty between frames.
  if (core.cfg.dev) {
    window.__dxrGlState = () => [...states.values()][0];
    window.__dxrGlId = (o) => idOf(o);
    window.__dxrGlReplayTrace = () => { const st = [...states.values()][0]; if (!st) return null; st.g.trace = []; replayFrame(st, false); const t = st.g.trace; st.g.trace = null; return t; };
    window.__dxrGlKey = () => { const st = [...states.values()][0]; if (!st) return null; const k = eyeKey(st), o = st.g.drawnKey; return { now: k && Array.from(k), drawn: o && Array.from(o), moved: keyMoved(st) }; };
    // Per eye, the matrix eyeMatrix gives the page's last camera P (page camera space -> clip), the eye's planes, and
    // the rig as drawn: the probes check the display rectangle against the clip corners (test/gl-level/probe-frustum.mjs).
    window.__dxrGlEyes = () => {
      const st = [...states.values()][0];
      if (!st || !st.g.P || !st.haveViews) return null;
      const e = { m: st.g.P, kind: 'P' }, pi = { infinite: false };
      const M = [0, 1].map((i) => Array.from(eyeMatrix(st, i, e, pi)));
      const r = st.rig, k = st.eyeK > 0 ? st.eyeK : 1;
      return { P: Array.from(st.g.P), M, E: [0, 1].map((i) => Array.from(core.eyePose(st, i, null) || IDENT)), V: [0, 1].map((i) => Array.from(st.V[i].proj)),
        planes: depthCache.map((c) => ({ n: c.n, f: c.f, Dn: c.Dn, Df: c.Df })),
        rig: r && { type: r.type, z: r.position && r.position.z * (r.type === 'display' ? k : 1), vdh: r.virtualDisplayHeight * (r.type === 'display' ? k : 1) }, aspect: st.L.w / st.L.h,
        // the display rig's portal at the live glass (the plane every blend of the flat morph frames alike), and the fade
        portal: st.dpLive > 0 ? { z: -st.dpLive, vdh: 2 * st.dpLive * Math.tan(ad.rigFov(st) / 2) } : null, rampK: core.rampK(st) };
    };
    window.__dxrGlTrace = (fetch) => { for (const st of states.values()) { if (fetch) return st.lastTrace || null; st.g.traceNext = true; } return null; };
    window.__dxrGlGrab = (which) => {
      for (const st of states.values()) {
        const c = st.g[which || 'copy'];
        if (!c || !c.ok) continue;
        const gl = st.gl, g = st.g, px = new Uint8Array(c.w * c.h * 4);
        g.internal++;
        try {
          GL2.bindFramebuffer.call(gl, READ_FB, c.fb);
          gl.readPixels(0, 0, c.w, c.h, 0x1908 /* RGBA */, 0x1401 /* UNSIGNED_BYTE */, px);
        } finally { GL2.bindFramebuffer.call(gl, READ_FB, g.rfb); g.internal--; }
        const cv = document.createElement('canvas'); cv.width = c.w; cv.height = c.h;
        const id = new ImageData(c.w, c.h), row = c.w * 4;
        for (let y = 0; y < c.h; y++) { id.data.set(px.subarray((c.h - 1 - y) * row, (c.h - y) * row), y * row); }
        for (let i = 3; i < id.data.length; i += 4) id.data[i] = 255;
        cv.getContext('2d').putImageData(id, 0, 0);
        return { w: c.w, h: c.h, png: cv.toDataURL('image/png') };
      }
      return null;
    };
  }
  return { consider, yieldCanvas, GLX, states };
}
