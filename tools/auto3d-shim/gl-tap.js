// DisplayXR auto-3D — the GENERIC WebGL tap (v0.8.4). PROTOTYPE, not a product.
//
// `function dxrGlTap(core)`, a part of the core bundle (build.mjs). Engine-agnostic: it knows WebGL,
// not any site or renderer. It returns `tap(gl, hooks)`, which wraps ONE context (own, non-enumerable
// properties on that context object: nothing on any prototype, nothing on any other context) and
//
//   OBSERVES, per page frame (the draws of one task: the frame ends at the microtask checkpoint after
//   the first draw, i.e. right after the page's rAF callback, with the drawing buffer still intact):
//   how many draws hit the screen (the default framebuffer, or a framebuffer whose colour attachment is
//   the drawing buffer's size), how many of them carry a CLIP matrix (a mat4 uniform that produces clip
//   coordinates: perspective P, VP or MVP; affine / orthographic matrices do not count), and, for each
//   such draw, the clip position of its model origin (column 3 of that matrix: u = x·w-ish, v, w). The
//   frame summary goes to hooks.frame(F) in that microtask.
//
//   DRAWS SIDE BY SIDE while tap.stereo = { k: [kL, kR], C } is set: every screen draw is issued once
//   per eye, into the left / right half of the target (viewport halved, scissored to the half):
//     - a draw with clip matrices: each clip matrix M of the program is replaced for that eye by
//         M' = M + k · (row3 − C · e_w)  (added to row 0 only; e_w = (0, 0, 0, 1) in M's input space)
//       i.e. clip x' = clip x + k · (w − C): content at view depth C keeps its place, content at depth z
//       moves k · (1 − C / z) in NDC (→ k at infinity). That is exactly an off-axis eye: an eye shifted
//       along the camera's x axis by e with its frustum sheared to converge at C, where k = P00 · e / C.
//       Only row 0 changes, so the depth convention (reversed-Z, log depth, clip control) and the
//       engine's own jitter terms are untouched, and the frustum is complete in each half (the shear
//       is in the matrix, not a viewport shift: nothing uncovered at the inner edges, no seam);
//     - a draw with NO clip matrix (screen-space text, icons, full-screen passes): drawn into both
//       halves unchanged, i.e. at the glass in both eyes — unless it samples a texture this tap filled
//       side by side (a screen-sized framebuffer drawn in stereo: TAINTED), which is copied once,
//       through, with the page's own viewport (its halves are already the eyes);
//     - draws into other framebuffers (shadow maps, glyph atlases, picking targets) are left alone.
//   A scissored clear of the screen is issued once per half. Every piece of state the page can read
//   back (program uniforms, viewport, scissor box, scissor enable) is restored after each draw.
//
// Not handled (counted in F.skipped, drawn once as the page issued them): WEBGL_multi_draw draws and
// clip matrices delivered through uniform buffers / vec4 arrays. A program whose clip matrix was
// uploaded before the tap was installed is not known to have one until the page uploads it again.
//
// tap(gl, hooks, rec) -> { stereo, frames, uninstall(), stats() }
//   rec (v0.9.0): the sentinel's wrappers on a WebGL2 context, installed at its creation (sentinel.js, bare
//                    WebGL contexts). The tap then defines NO second layer for the calls they cover: its handler
//                    goes into rec.slot[name] and the page's call as it runs without us is rec.base[name]. Only
//                    the calls the sentinel does not wrap (queries, object creation, ...) get own properties
//                    here, as before. uninstall() empties the slots it filled. null (a WebGL1 context): own
//                    properties for everything, as in v0.8.4.
//   hooks.frame(F)   per page frame, in the drawing task: F = { draws, screen, clip, flat, through,
//                    skipped, offscreen, tiles: [[u, v, w], …] (≤ 4096), p11: [...] , stereo: bool }
function dxrGlTap(core) {
  const near1 = (a, b, e) => Math.abs(a - b) <= e * Math.max(1, Math.abs(a), Math.abs(b));
  // column-major m[c*4 + r]; row r = (m[r], m[4 + r], m[8 + r], m[12 + r])
  function isClip(m, o) {
    const r30 = m[o + 3], r31 = m[o + 7], r32 = m[o + 11], r33 = m[o + 15];
    if (Math.abs(r30) < 1e-9 && Math.abs(r31) < 1e-9 && Math.abs(r32) < 1e-9 && near1(r33, 1, 1e-6)) return false; // affine
    const n3 = Math.hypot(r30, r31, r32);
    if (n3 < 1e-12) return false;
    // rows 2 and 3 (xyz) parallel, or row 2 (xyz) zero (an infinite / reversed far plane): a projection of view depth
    const a = m[o + 2], b = m[o + 6], c = m[o + 10], n2 = Math.hypot(a, b, c);
    const cross = Math.hypot(b * r32 - c * r31, c * r30 - a * r32, a * r31 - b * r30);
    return n2 < 1e-9 * n3 || cross < 1e-3 * n2 * n3;
  }
  const DRAWS = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];

  return function tap(gl, hooks, REC) {
    const G = gl;
    const O = {}; // originals, bound to the prototype functions
    const own = []; // own props we defined (uninstall deletes them)
    const FB = G.FRAMEBUFFER, DRAW_FB = 0x8CA9, COLOR0 = G.COLOR_ATTACHMENT0, SCISSOR = G.SCISSOR_TEST, TEX2D = G.TEXTURE_2D;
    const s = { prog: null, fbo: null, vp: [0, 0, G.drawingBufferWidth, G.drawingBufferHeight], sc: [0, 0, G.drawingBufferWidth, G.drawingBufferHeight], scOn: false, unit: 0, units: [], rb: null };
    try {
      s.prog = G.getParameter(G.CURRENT_PROGRAM);
      s.fbo = G.getParameter(G.FRAMEBUFFER_BINDING);
      const v = G.getParameter(G.VIEWPORT); if (v) s.vp = [v[0], v[1], v[2], v[3]];
      const b = G.getParameter(G.SCISSOR_BOX); if (b) s.sc = [b[0], b[1], b[2], b[3]];
      s.scOn = G.isEnabled(SCISSOR);
      s.unit = G.getParameter(G.ACTIVE_TEXTURE) - G.TEXTURE0;
      s.units[s.unit] = G.getParameter(G.TEXTURE_BINDING_2D);
    } catch (e) { /* a lost context: defaults */ }
    const texSize = new WeakMap(), rbSize = new WeakMap(), fboSize = new WeakMap(), fboColor = new WeakMap();
    // program -> Map(key -> { loc, m: Float32Array(16) }), clip matrices only. key = the uniform's NAME when the
    // tap saw the location handed out (a page may ask for a location again every frame: a new object for the
    // same uniform), else the location object itself (handed out before the tap was installed).
    const progU = new WeakMap();
    const locName = new WeakMap();
    let taint = new WeakSet(); // textures this tap filled side by side (cleared when stereo ends: clearTaint)
    const T = {
      stereo: null, frames: 0, F: null, sampleVerts: true, labels: false, ground: null,
      uninstall() {
        try { flushEye(); } catch (e) { /* lost */ }
        for (const k of own) { try { delete G[k]; } catch (e) { /* ignore */ } } own.length = 0;
        if (REC) for (const k of slotted) { if (REC.slot[k] === slotFn[k]) delete REC.slot[k]; }
        slotted.length = 0; T.stereo = null;
      },
    };
    // Every wrapper records its call while recording is on (T.record), for replay() (below).
    const slotted = [], slotFn = Object.create(null);
    const def = (name, fn) => {
      const viaSlot = !!(REC && REC.base && typeof REC.base[name] === 'function');
      const orig = viaSlot ? REC.base[name] : G[name];
      if (typeof orig !== 'function') return;
      O[name] = orig;
      const rec = !NO_REPLAY.test(name);
      const f = fn || orig; // no fn: a pass-through (recorded, nothing else)
      const w = function () { if (recOn && rec && !replaying) record(G, name, arguments); return f.apply(G, arguments); };
      if (viaSlot) { slotFn[name] = REC.slot[name] = (self, args) => w.apply(self, args); slotted.push(name); return; } // the sentinel's wrapper calls it
      try { Object.defineProperty(G, name, { configurable: true, writable: true, enumerable: false, value: w }); own.push(name); } catch (e) { /* frozen */ }
    };

    // ---- recording and replay
    // REPLAY: a frame the page did not draw (the flip on a page that is idle, the first stereo frame, a
    // fade step, the mono frame of a turn-off, an eye pair that moved) is made by replaying the page's
    // last screen frame: every call it made on this context in that task, in order, through the same
    // wrappers (so the replay is side by side when stereo is on), arguments copied at record time.
    // Never replayed: object creation / deletion, queries, shader compilation, texture uploads (the
    // texture keeps its last contents) and buffer uploads over REPLAY_MAX_UPLOAD bytes (likewise). Around a replay the context state the page could have changed since that
    // frame (bindings, enables, blend / depth / stencil / mask state, viewport, scissor) is saved and
    // put back, so the page's own state caches stay true.
    const NO_REPLAY = /^(create|delete|get|is[A-Z]|check|read|validate|compile|link|attach|detach|shaderSource|bindAttribLocation|finish|makeXRCompatible|tex(Image|SubImage|Storage)|compressedTex|copyTex|generateMipmap|pixelStorei|transformFeedbackVaryings|uniformBlockBinding|fenceSync|clientWaitSync|waitSync|beginQuery|endQuery|drawingBuffer|getExtension)/;
    const REPLAY_MAX_UPLOAD = 512 * 1024;
    let recOn = false, replaying = false, cur = [], last = null, curBig = false;
    const copyArg = (a) => {
      if (a && typeof a === 'object') {
        if (ArrayBuffer.isView(a)) return a instanceof DataView ? new DataView(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength)) : a.slice();
        if (a instanceof ArrayBuffer) return a.slice(0);
        if (Array.isArray(a)) return a.slice();
      }
      return a;
    };
    function record(target, name, args) {
      if (cur.length > 60000) return;
      // a big upload is not recorded (the buffer keeps its contents: a replay reuses them); the frame still is
      if ((name === 'bufferData' || name === 'bufferSubData') && args[1] && typeof args[1] === 'object' && (args[1].byteLength || 0) > REPLAY_MAX_UPLOAD) return;
      const a = new Array(args.length);
      for (let i = 0; i < args.length; i++) a[i] = copyArg(args[i]);
      cur.push(target, name, a);
    }
    // ---- the context state around a replay, kept as a SHADOW. Every state call the page makes goes through
    // a wrapper of ours, so the state a replay must put back is known without asking the context: the
    // shadow is read from the context ONCE (here, at install) and then follows every state call. Asking
    // the context instead (getParameter, ~130 queries a replay) is a synchronous round trip to the GPU
    // process each time, ~50 ms a replay in Chrome, and a tracked viewer asks for a replay in nearly every
    // frame the page itself does not draw.
    const SAVE_ENABLES = ['BLEND', 'DEPTH_TEST', 'CULL_FACE', 'SCISSOR_TEST', 'STENCIL_TEST', 'POLYGON_OFFSET_FILL', 'SAMPLE_ALPHA_TO_COVERAGE', 'DITHER', 'RASTERIZER_DISCARD'].filter((k) => G[k] !== undefined);
    const ENABLE_IX = new Map(SAVE_ENABLES.map((k, i) => [G[k], i]));
    const TEX_T = [G.TEXTURE_2D, G.TEXTURE_CUBE_MAP, G.TEXTURE_3D, G.TEXTURE_2D_ARRAY];
    const TEX_IX = new Map(TEX_T.map((t, i) => [t, i]).filter(([t]) => t !== undefined));
    const SEED_UNITS = 16;
    const SH = (() => {
      const P = (k) => { try { return G[k] === undefined ? undefined : G.getParameter(G[k]); } catch (e) { return undefined; } };
      const A = (v) => (v && typeof v.length === 'number' ? Array.from(v) : v);
      const o = {
        en: SAVE_ENABLES.map((k) => { try { return G.isEnabled(G[k]); } catch (e) { return false; } }),
        prog: P('CURRENT_PROGRAM'), arrayBuf: P('ARRAY_BUFFER_BINDING'), ubo: P('UNIFORM_BUFFER_BINDING'),
        fbo: P('FRAMEBUFFER_BINDING'), readFbo: P('READ_FRAMEBUFFER_BINDING'), rb: P('RENDERBUFFER_BINDING'),
        vao: P('VERTEX_ARRAY_BINDING'), vaoOES: undefined, unit: P('ACTIVE_TEXTURE'), tex: [],
        vp: A(P('VIEWPORT')), sc: A(P('SCISSOR_BOX')),
        blendF: [P('BLEND_SRC_RGB'), P('BLEND_DST_RGB'), P('BLEND_SRC_ALPHA'), P('BLEND_DST_ALPHA')], blendE: [P('BLEND_EQUATION_RGB'), P('BLEND_EQUATION_ALPHA')], blendC: A(P('BLEND_COLOR')),
        depthF: P('DEPTH_FUNC'), depthM: P('DEPTH_WRITEMASK'), colorM: A(P('COLOR_WRITEMASK')), cull: P('CULL_FACE_MODE'), front: P('FRONT_FACE'),
        // stencil, per face: [func, ref, valueMask, fail, zfail, zpass, writeMask]
        st: [[P('STENCIL_FUNC'), P('STENCIL_REF'), P('STENCIL_VALUE_MASK'), P('STENCIL_FAIL'), P('STENCIL_PASS_DEPTH_FAIL'), P('STENCIL_PASS_DEPTH_PASS'), P('STENCIL_WRITEMASK')],
          [P('STENCIL_BACK_FUNC'), P('STENCIL_BACK_REF'), P('STENCIL_BACK_VALUE_MASK'), P('STENCIL_BACK_FAIL'), P('STENCIL_BACK_PASS_DEPTH_FAIL'), P('STENCIL_BACK_PASS_DEPTH_PASS'), P('STENCIL_BACK_WRITEMASK')]],
        clrC: A(P('COLOR_CLEAR_VALUE')), clrD: P('DEPTH_CLEAR_VALUE'), clrS: P('STENCIL_CLEAR_VALUE'), poly: [P('POLYGON_OFFSET_FACTOR'), P('POLYGON_OFFSET_UNITS')], lineW: P('LINE_WIDTH'), dRange: A(P('DEPTH_RANGE')),
      };
      try {
        for (let u = 0; u < SEED_UNITS; u++) { G.activeTexture(G.TEXTURE0 + u); o.tex.push(TEX_T.map((t, i) => (t === undefined ? null : P(['TEXTURE_BINDING_2D', 'TEXTURE_BINDING_CUBE_MAP', 'TEXTURE_BINDING_3D', 'TEXTURE_BINDING_2D_ARRAY'][i]) || null))); }
        G.activeTexture(o.unit);
      } catch (e) { /* lost */ }
      return o;
    })();
    // the shadow setters (wrappers, below): the face of a stencil call
    const faces = (f) => (f === G.FRONT ? [0] : f === G.BACK ? [1] : [0, 1]);
    function saveState() {
      const o = Object.assign({}, SH);
      for (const k of ['en', 'vp', 'sc', 'blendF', 'blendE', 'blendC', 'colorM', 'clrC', 'poly', 'dRange']) if (o[k]) o[k] = o[k].slice();
      o.st = [SH.st[0].slice(), SH.st[1].slice()];
      o.tex = SH.tex.map((t) => t.slice());
      return o;
    }
    function restoreState(o) {
      const g = G, C = (n, ...a) => { try { (O[n] || g[n]).apply(g, a); } catch (e) { /* ignore */ } };
      SAVE_ENABLES.forEach((k, i) => { if (o.en[i] !== SH.en[i]) C(o.en[i] ? 'enable' : 'disable', g[k]); });
      for (let u = 0; u < o.tex.length; u++) {
        const t = o.tex[u], now = SH.tex[u] || [];
        if (t.every((x, i) => x === now[i])) continue;
        C('activeTexture', g.TEXTURE0 + u);
        for (let i = 0; i < TEX_T.length; i++) if (TEX_T[i] !== undefined && t[i] !== now[i]) C('bindTexture', TEX_T[i], t[i]);
      }
      C('activeTexture', o.unit);
      if (o.vao !== undefined) C('bindVertexArray', o.vao);
      if (vaoExt && o.vaoOES !== undefined) { try { vaoExt.__dxrOrig.bindVertexArrayOES.call(vaoExt, o.vaoOES); } catch (e) { /* ignore */ } }
      C('useProgram', o.prog);
      C('bindBuffer', g.ARRAY_BUFFER, o.arrayBuf);
      if (o.ubo !== undefined) C('bindBuffer', g.UNIFORM_BUFFER, o.ubo);
      if (o.readFbo !== undefined) { C('bindFramebuffer', 0x8CA8, o.readFbo); C('bindFramebuffer', 0x8CA9, o.fbo); }
      else C('bindFramebuffer', g.FRAMEBUFFER, o.fbo);
      C('bindRenderbuffer', g.RENDERBUFFER, o.rb);
      const v = o.vp, b = o.sc;
      if (v) C('viewport', v[0], v[1], v[2], v[3]);
      if (b) C('scissor', b[0], b[1], b[2], b[3]);
      C('blendFuncSeparate', o.blendF[0], o.blendF[1], o.blendF[2], o.blendF[3]);
      C('blendEquationSeparate', o.blendE[0], o.blendE[1]);
      if (o.blendC) C('blendColor', o.blendC[0], o.blendC[1], o.blendC[2], o.blendC[3]);
      C('depthFunc', o.depthF); C('depthMask', o.depthM);
      if (o.colorM) C('colorMask', o.colorM[0], o.colorM[1], o.colorM[2], o.colorM[3]);
      C('cullFace', o.cull); C('frontFace', o.front);
      const F0 = o.st[0], B0 = o.st[1];
      C('stencilFuncSeparate', g.FRONT, F0[0], F0[1], F0[2]); C('stencilFuncSeparate', g.BACK, B0[0], B0[1], B0[2]);
      C('stencilOpSeparate', g.FRONT, F0[3], F0[4], F0[5]); C('stencilOpSeparate', g.BACK, B0[3], B0[4], B0[5]);
      C('stencilMaskSeparate', g.FRONT, F0[6]); C('stencilMaskSeparate', g.BACK, B0[6]);
      if (o.clrC) C('clearColor', o.clrC[0], o.clrC[1], o.clrC[2], o.clrC[3]);
      C('clearDepth', o.clrD); C('clearStencil', o.clrS);
      C('polygonOffset', o.poly[0], o.poly[1]); C('lineWidth', o.lineW);
      if (o.dRange) C('depthRange', o.dRange[0], o.dRange[1]);
      Object.assign(SH, o);
      // the older shadows follow the restored state
      s.prog = o.prog; s.fbo = o.fbo; s.unit = o.unit - g.TEXTURE0; arrayBuf = o.arrayBuf; s.rb = o.rb;
      if (v) s.vp = [v[0], v[1], v[2], v[3]];
      if (b) s.sc = [b[0], b[1], b[2], b[3]];
      s.scOn = o.en[SAVE_ENABLES.indexOf('SCISSOR_TEST')];
      for (let u = 0; u < o.tex.length; u++) s.units[u] = o.tex[u][0];
    }
    // Replays the last recorded screen frame now (its frame hook runs before this returns, with
    // F.replay set); false when there is none.
    T.replay = function () {
      if (!last || replaying || queued || (G.isContextLost && G.isContextLost())) return false;
      flushEye();
      const saved = saveState();
      replaying = true;
      F = newF(true);
      const L = last;
      try {
        for (let i = 0; i < L.length; i += 3) { const tg = L[i], fn = tg[L[i + 1]]; try { fn.apply(tg, L[i + 2]); } catch (e) { /* a deleted object: GL drops the call */ } }
      } finally {
        replaying = false;
        flushEye();
        restoreState(saved);
        // a replayed call on an object the page has deleted since raises a GL error: never let the page
        // read ours (an engine that checks getError may stop drawing)
        try { for (let i = 0; i < 16 && O.getError.call(G) !== G.NO_ERROR; i++); } catch (e) { /* lost */ }
      }
      const f = F; F = null;
      T.frames++; T.F = f;
      try { hooks.frame(f); } catch (e) { core.warnOnce('gltap-frame', "the WebGL tap's frame hook failed", e); }
      return true;
    };
    Object.defineProperty(T, 'record', { get: () => recOn, set: (v) => { recOn = !!v; if (!recOn) { cur = []; last = null; } } });
    Object.defineProperty(T, 'canReplay', { get: () => !!last });

    // ---- the page frame
    let F = null, queued = false, pageSerial = 0;
    // ps: the page frame's serial (a replay carries the serial of the frame it replays)
    const newF = (rep) => ({ replay: !!rep, ps: rep ? pageSerial : ++pageSerial, labels: 0, cells: null, lverts: [], draws: 0, screen: 0, clip: 0, flat: 0, through: 0, skipped: 0, offscreen: 0, tiles: [], verts: [], wq: [], p11: [], stereo: !!T.stereo });
    function touch() {
      if (!F) F = newF();
      if (!queued && !replaying) { queued = true; queueMicrotask(endFrame); }
    }
    function endFrame() {
      queued = false;
      flushEye();
      const f = F; F = null;
      if (recOn) { if (f && f.screen > 0 && !curBig) last = cur; cur = []; curBig = false; }
      if (!f) return;
      T.frames++;
      T.F = f;
      try { hooks.frame(f); } catch (e) { core.warnOnce('gltap-frame', 'the WebGL tap\'s frame hook failed', e); }
    }

    // ---- targets
    const dbw = () => G.drawingBufferWidth, dbh = () => G.drawingBufferHeight;
    function sizeOfFbo(f) {
      let z = fboSize.get(f);
      if (z === undefined) {
        z = null;
        try { // a framebuffer made before the tap: ask what is attached
          const prev = s.fbo;
          if (prev !== f) O.bindFramebuffer.call(G, FB, f);
          const t = G.getFramebufferAttachmentParameter(FB, COLOR0, G.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE);
          const o = G.getFramebufferAttachmentParameter(FB, COLOR0, G.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME);
          if (t === G.RENDERBUFFER && o) { const p = G.getParameter(G.RENDERBUFFER_BINDING); O.bindRenderbuffer.call(G, G.RENDERBUFFER, o); z = [G.getRenderbufferParameter(G.RENDERBUFFER, G.RENDERBUFFER_WIDTH), G.getRenderbufferParameter(G.RENDERBUFFER, G.RENDERBUFFER_HEIGHT)]; O.bindRenderbuffer.call(G, G.RENDERBUFFER, p); }
          else if (t === G.TEXTURE && o) { z = texSize.get(o) || null; fboColor.set(f, o); }
          if (prev !== f) O.bindFramebuffer.call(G, FB, prev);
        } catch (e) { z = null; }
        fboSize.set(f, z);
      }
      return z;
    }
    const isScreen = () => {
      if (!s.fbo) return true;
      const z = sizeOfFbo(s.fbo);
      return !!z && z[0] === dbw() && z[1] === dbh();
    };
    const targetW = () => (s.fbo ? (sizeOfFbo(s.fbo) || [dbw()])[0] : dbw());
    const targetH = () => (s.fbo ? (sizeOfFbo(s.fbo) || [0, dbh()])[1] : dbh());

    // ---- state shadows
    def('useProgram', function (p) { if (eye && p !== s.prog) flushMatrices(); s.prog = p; SH.prog = p; return O.useProgram.call(G, p); });
    def('bindFramebuffer', function (t, f) { if (t === FB || t === DRAW_FB) { s.fbo = f; SH.fbo = f; } if ((t === FB || t === 0x8CA8) && SH.readFbo !== undefined) SH.readFbo = f; return O.bindFramebuffer.call(G, t, f); });
    def('viewport', function (x, y, w, h) { s.vp = [x, y, w, h]; SH.vp = s.vp; return O.viewport.call(G, x, y, w, h); });
    def('scissor', function (x, y, w, h) { s.sc = [x, y, w, h]; SH.sc = s.sc; return O.scissor.call(G, x, y, w, h); });
    def('enable', function (c) { if (c === SCISSOR) s.scOn = true; const i = ENABLE_IX.get(c); if (i !== undefined) SH.en[i] = true; return O.enable.call(G, c); });
    def('disable', function (c) { if (c === SCISSOR) s.scOn = false; const i = ENABLE_IX.get(c); if (i !== undefined) SH.en[i] = false; return O.disable.call(G, c); });
    def('activeTexture', function (u) { s.unit = u - G.TEXTURE0; SH.unit = u; return O.activeTexture.call(G, u); });
    def('bindTexture', function (t, x) {
      if (t === TEX2D) s.units[s.unit] = x;
      const i = TEX_IX.get(t);
      if (i !== undefined && s.unit >= 0 && s.unit < 64) { while (SH.tex.length <= s.unit) SH.tex.push(TEX_T.map(() => null)); SH.tex[s.unit][i] = x; }
      return O.bindTexture.call(G, t, x);
    });
    def('texImage2D', function () {
      const a = arguments, x = s.units[s.unit];
      if (x && a[0] === TEX2D && a[1] === 0) { if (a.length >= 8) texSize.set(x, [a[3], a[4]]); else if (a[5] && a[5].width) texSize.set(x, [a[5].width, a[5].height]); }
      return O.texImage2D.apply(G, a);
    });
    def('texStorage2D', function (t, l, f, w, h) { const x = s.units[s.unit]; if (x && t === TEX2D) texSize.set(x, [w, h]); return O.texStorage2D.call(G, t, l, f, w, h); });
    def('bindRenderbuffer', function (t, r) { s.rb = r; SH.rb = r; return O.bindRenderbuffer.call(G, t, r); });
    def('renderbufferStorage', function (t, f, w, h) { if (s.rb) rbSize.set(s.rb, [w, h]); return O.renderbufferStorage.call(G, t, f, w, h); });
    def('renderbufferStorageMultisample', function (t, n, f, w, h) { if (s.rb) rbSize.set(s.rb, [w, h]); return O.renderbufferStorageMultisample.call(G, t, n, f, w, h); });
    def('framebufferTexture2D', function (t, att, tt, tex, l) {
      if (att === COLOR0 && s.fbo && (t === FB || t === DRAW_FB)) { fboColor.set(s.fbo, tex); fboSize.set(s.fbo, (tex && texSize.get(tex)) || null); }
      return O.framebufferTexture2D.call(G, t, att, tt, tex, l);
    });
    def('framebufferRenderbuffer', function (t, att, rt, rb) {
      if (att === COLOR0 && s.fbo && (t === FB || t === DRAW_FB)) { fboColor.delete(s.fbo); fboSize.set(s.fbo, (rb && rbSize.get(rb)) || null); }
      return O.framebufferRenderbuffer.call(G, t, att, rt, rb);
    });
    def('getUniformLocation', function (p, name) {
      const l = O.getUniformLocation.call(G, p, name);
      if (l) { try { locName.set(l, String(name)); } catch (e) { /* ignore */ } }
      return l;
    });
    def('uniformMatrix4fv', function (loc, tr, d, off, len) {
      try {
        const p = s.prog, o = off | 0;
        if (p && loc && d && d.length - o >= 16) {
          let M = progU.get(p);
          const key = locName.get(loc) || loc;
          if (d.length - o > 16 || tr) { if (M) M.delete(key); } // arrays / transposed: not ours
          else if (isClip(d, o)) {
            if (!M) progU.set(p, (M = new Map()));
            let e = M.get(key); if (!e) M.set(key, (e = { loc, m: new Float32Array(16) }));
            e.loc = loc;
            const m = e.m; for (let i = 0; i < 16; i++) m[i] = d[o + i];
          } else if (M) M.delete(key);
        }
      } catch (e) { /* never break the upload */ }
      markUniform();
      return O.uniformMatrix4fv.apply(G, arguments);
    });
    def('clear', function (mask) {
      flushEye();
      if (T.stereo && s.scOn && isScreen()) {
        const sc = s.sc, W = targetW();
        try { for (let i = 0; i < 2; i++) { O.scissor.call(G, i * W / 2 + sc[0] / 2, sc[1], sc[2] / 2, sc[3]); O.clear.call(G, mask); } }
        finally { O.scissor.call(G, sc[0], sc[1], sc[2], sc[3]); }
        return;
      }
      return O.clear.call(G, mask);
    });

    // ---- draws
    const tmp = new Float32Array(16);
    function eyeMatrix(m, k, C) {
      tmp.set(m);
      tmp[0] += k * m[3]; tmp[4] += k * m[7]; tmp[8] += k * m[11]; tmp[12] += k * m[15] - k * C;
      return tmp;
    }
    function samplesTainted() {
      for (let i = 0; i < s.units.length; i++) { const x = s.units[i]; if (x && taint.has(x)) return true; }
      return false;
    }
    // THE EYE STATE IS PUT BACK LAZILY. A sheared draw leaves the viewport, the scissor box (and the scissor
    // test, if the page had it off) and its program's clip matrices at the right eye's values; they go back
    // to the page's own only where something could see them (flushEye): another kind of draw or clear, a
    // read of the state, pixels or the framebuffer, a program switch (the matrices), the end of the page's
    // task, a replay. A run of tile draws then costs two uniform uploads, two viewports, two scissors and
    // two draws each, not that plus five restores (the tap's work is most of a converted frame's CPU time).
    let eye = null; // null, or { scOn: we enabled the scissor test, prog, M: the program whose matrices hold an eye's }
    function flushEye() {
      const e = eye;
      if (!e) return;
      eye = null;
      if (e.M && e.prog === s.prog) for (const x of e.M.values()) O.uniformMatrix4fv.call(G, x.loc, false, x.m);
      const vp = s.vp, sc = s.sc;
      O.viewport.call(G, vp[0], vp[1], vp[2], vp[3]);
      O.scissor.call(G, sc[0], sc[1], sc[2], sc[3]);
      if (e.scOn && !s.scOn) O.disable.call(G, SCISSOR);
    }
    // the current program's matrices back to the page's, before it switches program
    function flushMatrices() {
      if (eye && eye.M && eye.prog === s.prog) { for (const x of eye.M.values()) O.uniformMatrix4fv.call(G, x.loc, false, x.m); eye.M = null; }
    }
    function inHalves(fn, args, M) {
      const vp = s.vp, sc = s.sc, scOn = s.scOn, W = targetW(), H = targetH(), st = T.stereo;
      const C = st.C > 0 ? st.C : 1;
      if (M && F) { if (F.usedC === undefined) F.usedC = C; else if (F.usedC !== C) F.mixedC = true; } // the focus this frame's sheared draws used
      if (!eye) eye = { scOn: false, prog: null, M: null };
      if (!scOn && !eye.scOn) { O.enable.call(G, SCISSOR); eye.scOn = true; }
      if (M) { if (eye.M && eye.M !== M) flushMatrices(); eye.prog = s.prog; eye.M = M; }
      const k0 = +st.k[0] || 0, k1 = +st.k[1] || 0;
      for (let i = 0; i < 2; i++) {
        if (M) { const k = i ? k1 : k0; for (const e of M.values()) O.uniformMatrix4fv.call(G, e.loc, false, eyeMatrix(e.m, k, C)); }
        const x0 = i * W / 2;
        O.viewport.call(G, x0 + vp[0] / 2, vp[1], vp[2] / 2, vp[3]);
        let a = x0, b = x0 + W / 2, y0 = 0, y1 = H;
        if (scOn) { a = Math.max(a, x0 + sc[0] / 2); b = Math.min(b, x0 + (sc[0] + sc[2]) / 2); y0 = sc[1]; y1 = sc[1] + sc[3]; }
        O.scissor.call(G, a, y0, Math.max(0, b - a), Math.max(0, y1 - y0));
        fn.apply(G, args);
      }
      if (s.fbo) { const c = fboColor.get(s.fbo); if (c) taint.add(c); }
    }
    // ---- vertex samples: WHERE the drawn surface is, not only where each tile's model origin is (an
    // origin is often a corner of a bounding box, off the surface). The first HEAD_BYTES of every
    // ARRAY_BUFFER upload are kept (a copy; never the page's array), and at a screen draw with a clip
    // matrix the program's position attribute (the attribute its gl_Position statement multiplies) is
    // read from that copy with the draw's own vertex layout: up to VERTS_PER_DRAW of its first vertices,
    // transformed by the clip matrix, go to F.verts as [u, v, w] (clip x, y, w). Queries only on the
    // client-side vertex state; nothing waits on the GPU.
    const HEAD_BYTES = 16384, VERTS_PER_DRAW = 6, LABEL_VERTS = 48; // the focus reads VERTS_PER_DRAW of the first 4 x that many vertices (as first written);
    // the labels' nearest surface reads LABEL_VERTS more, spread over the whole kept head (F.lverts: more than a corner of each tile)
    const bufHead = new WeakMap(), posAttr = new WeakMap(), posUse = new WeakMap(), layouts = new WeakMap();
    // beyond the head: SPREAD_N slices of SPREAD_B bytes spread evenly over the rest of a big upload, so the labels'
    // nearest surface sees the whole tile (a tall building is often far into a photogrammetry tile's vertex data)
    const SPREAD_N = 96, SPREAD_B = 64, bufSpread = new WeakMap();
    let arrayBuf = null;
    try { arrayBuf = G.getParameter(G.ARRAY_BUFFER_BINDING); } catch (e) { /* ignore */ }
    def('bindBuffer', function (t, b) { if (t === G.ARRAY_BUFFER) { arrayBuf = b; SH.arrayBuf = b; } else if (t === G.UNIFORM_BUFFER) SH.ubo = b; return O.bindBuffer.call(G, t, b); });
    for (const n of Object.getOwnPropertyNames(Object.getPrototypeOf(G)).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(Object.getPrototypeOf(G)) || {}))) {
      if (!/^uniform(?!BlockBinding)/.test(n) || n === 'uniformMatrix4fv' || O[n] || typeof G[n] !== 'function') continue;
      def(n, function () { markUniform(); return O[n].apply(G, arguments); });
    }
    for (const n of ['getParameter', 'isEnabled', 'getUniform', 'readPixels', 'blitFramebuffer', 'copyTexImage2D', 'copyTexSubImage2D', 'copyTexSubImage3D']) {
      def(n, function () { flushEye(); return O[n].apply(G, arguments); });
    }
    // the rest of the state a replay puts back (saveState / restoreState): the shadow follows each call
    const setter = (name, f) => def(name, function () { try { f.apply(null, arguments); } catch (e) { /* never break the call */ } return O[name].apply(G, arguments); });
    setter('bindVertexArray', (v) => { SH.vao = v; });
    setter('blendFunc', (a, b) => { SH.blendF = [a, b, a, b]; });
    setter('blendFuncSeparate', (a, b, c, d) => { SH.blendF = [a, b, c, d]; });
    setter('blendEquation', (m) => { SH.blendE = [m, m]; });
    setter('blendEquationSeparate', (a, b) => { SH.blendE = [a, b]; });
    setter('blendColor', (r, g, b, a) => { SH.blendC = [r, g, b, a]; });
    setter('depthFunc', (f) => { SH.depthF = f; });
    setter('depthMask', (m) => { SH.depthM = !!m; });
    setter('colorMask', (r, g, b, a) => { SH.colorM = [!!r, !!g, !!b, !!a]; });
    setter('cullFace', (m) => { SH.cull = m; });
    setter('frontFace', (m) => { SH.front = m; });
    setter('stencilFunc', (f, r, m) => { for (const i of [0, 1]) { SH.st[i][0] = f; SH.st[i][1] = r; SH.st[i][2] = m; } });
    setter('stencilFuncSeparate', (face, f, r, m) => { for (const i of faces(face)) { SH.st[i][0] = f; SH.st[i][1] = r; SH.st[i][2] = m; } });
    setter('stencilOp', (a, b, c) => { for (const i of [0, 1]) { SH.st[i][3] = a; SH.st[i][4] = b; SH.st[i][5] = c; } });
    setter('stencilOpSeparate', (face, a, b, c) => { for (const i of faces(face)) { SH.st[i][3] = a; SH.st[i][4] = b; SH.st[i][5] = c; } });
    setter('stencilMask', (m) => { SH.st[0][6] = m; SH.st[1][6] = m; });
    setter('stencilMaskSeparate', (face, m) => { for (const i of faces(face)) SH.st[i][6] = m; });
    setter('clearColor', (r, g, b, a) => { SH.clrC = [r, g, b, a]; });
    setter('clearDepth', (d) => { SH.clrD = d; });
    setter('clearStencil', (v) => { SH.clrS = v; });
    setter('polygonOffset', (f, u) => { SH.poly = [f, u]; });
    setter('lineWidth', (w) => { SH.lineW = w; });
    setter('depthRange', (n, f) => { SH.dRange = [n, f]; });
    def('bufferData', function (t, d) {
      if (t === G.ARRAY_BUFFER && arrayBuf) {
        try {
          if (d && typeof d === 'object' && arguments.length <= 3) {
            const u8 = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, Math.min(d.byteLength, HEAD_BYTES)) : new Uint8Array(d, 0, Math.min(d.byteLength, HEAD_BYTES));
            bufHead.set(arrayBuf, u8.slice());
            const all = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);
            if (all.length > HEAD_BYTES + SPREAD_B) {
              const offs = new Int32Array(SPREAD_N), data = new Uint8Array(SPREAD_N * SPREAD_B), span = all.length - HEAD_BYTES - SPREAD_B;
              for (let i = 0; i < SPREAD_N; i++) { const o = HEAD_BYTES + Math.floor(span * (i + 0.5) / SPREAD_N); offs[i] = o; data.set(all.subarray(o, o + SPREAD_B), i * SPREAD_B); }
              bufSpread.set(arrayBuf, { offs, data });
            } else bufSpread.delete(arrayBuf);
          } else { bufHead.delete(arrayBuf); bufSpread.delete(arrayBuf); }
          layouts.delete(arrayBuf);
        } catch (e) { /* ignore */ }
      }
      return O.bufferData.apply(G, arguments);
    });
    def('bufferSubData', function (t, off, d) {
      if (t === G.ARRAY_BUFFER && arrayBuf) bufSpread.delete(arrayBuf); // its slices may be stale: the head alone from now
      if (t === G.ARRAY_BUFFER && arrayBuf && off < HEAD_BYTES) {
        try {
          const h = bufHead.get(arrayBuf);
          if (h && d && typeof d === 'object' && arguments.length <= 3) {
            const u8 = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d);
            h.set(u8.subarray(0, Math.max(0, Math.min(u8.length, h.length - off))), off);
            layouts.delete(arrayBuf);
          }
        } catch (e) { /* ignore */ }
      }
      return O.bufferSubData.apply(G, arguments);
    });
    function positionAttrib(prog) {
      let a = posAttr.get(prog);
      if (a !== undefined) return a;
      a = -1;
      try {
        const sh = G.getAttachedShaders(prog) || [];
        let src = '';
        for (const x of sh) if (G.getShaderParameter(x, G.SHADER_TYPE) === G.VERTEX_SHADER) src = G.getShaderSource(x) || '';
        const attrs = [...src.matchAll(/\b(?:attribute|in)\s+(?:highp\s+|mediump\s+|lowp\s+)?(vec[234])\s+(\w+)/g)].map((m) => ({ type: m[1], name: m[2] }));
        const gp = (src.match(/gl_Position\s*=([^;]*)/) || ['', ''])[1];
        let pick = attrs.find((x) => new RegExp('\\b' + x.name + '\\b').test(gp)) || attrs.find((x) => x.type !== 'vec2') || null;
        if (pick) {
          a = O.getAttribLocation.call(G, prog, pick.name);
          // HOW the shader reads it: a quantised position is often a normalised vec4 whose .xyz the shader scales
          // back (`floor(F.xyz * 255. + .5)`) and whose .w is not a homogeneous weight at all (Google Maps packs a
          // fade-table index there and builds `vec4(..., 1)`). Read as given, such a vertex lands at xyz / w: on Maps
          // between the surface and the tile origin, i.e. too far by up to the tile's depth (the focus ~8 % behind
          // the ground: the whole view floated in front of the glass). So: .xyz used alone -> w = 1, and the
          // shader's own constant scale on .xyz, if any, is applied.
          const n = pick.name; // an identifier: nothing to escape
          const xyz = new RegExp('\\b' + n + '\\s*\\.\\s*(xyz|xy|rgb)\\b').test(src);
          const sc = src.match(new RegExp('\\b' + n + '\\s*\\.\\s*(?:xyz|xy|rgb)\\s*\\*\\s*(\\d+\\.?\\d*)'));
          posUse.set(prog, { xyz, scale: sc ? +sc[1] : 1 });
        }
      } catch (e) { a = -1; }
      posAttr.set(prog, a);
      return a;
    }
    const TYPES = { 0x1406: [4, 'getFloat32', 0], 0x1402: [2, 'getInt16', 32767], 0x1403: [2, 'getUint16', 65535], 0x1400: [1, 'getInt8', 127], 0x1401: [1, 'getUint8', 255] };
    function samplePositions(loc, use) {
      const xyzOnly = !!(use && use.xyz), scale = (use && use.scale) || 1;
      let buf, size, type, norm, stride, off;
      try {
        buf = G.getVertexAttrib(loc, G.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING);
        if (!buf || !G.getVertexAttrib(loc, G.VERTEX_ATTRIB_ARRAY_ENABLED)) return null;
        const head = bufHead.get(buf);
        if (!head) return null;
        size = G.getVertexAttrib(loc, G.VERTEX_ATTRIB_ARRAY_SIZE); type = G.getVertexAttrib(loc, G.VERTEX_ATTRIB_ARRAY_TYPE);
        norm = G.getVertexAttrib(loc, G.VERTEX_ATTRIB_ARRAY_NORMALIZED); stride = G.getVertexAttrib(loc, G.VERTEX_ATTRIB_ARRAY_STRIDE);
        off = G.getVertexAttribOffset(loc, G.VERTEX_ATTRIB_ARRAY_POINTER);
        const key = off + '/' + stride + '/' + type + '/' + size + '/' + (norm ? 1 : 0) + '/' + (xyzOnly ? 1 : 0) + '/' + scale;
        let L = layouts.get(buf);
        if (!L) layouts.set(buf, (L = new Map()));
        let P = L.get(key);
        if (P !== undefined) return P;
        P = null;
        const T0 = TYPES[type];
        if (T0 && size >= 2) {
          const st = stride || T0[0] * size, dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
          const all = Math.floor((head.length - off - T0[0] * size) / st) + 1, n = Math.min(VERTS_PER_DRAW * 4, all);
          if (n >= 1) {
            // x, y, z, w (w = 1 unless the attribute has 4 components): first the focus samples, then the labels' (P.nFocus)
            const nf = Math.min(n, VERTS_PER_DRAW), nl = Math.min(all, LABEL_VERTS);
            P = new Float32Array((nf + nl) * 4);
            P.nFocus = nf;
            const put = (j, i) => { for (let c = 0; c < 4; c++) { if (c >= size || (c === 3 && xyzOnly)) { P[j * 4 + c] = c === 3 ? 1 : 0; continue; } let v = dv[T0[1]](off + i * st + c * T0[0], true); if (norm && T0[2]) v = Math.max(-1, v / T0[2]); P[j * 4 + c] = c < 3 ? v * scale : v; } };
            const step = Math.max(1, Math.floor(n / VERTS_PER_DRAW));
            for (let i = 0, j = 0; j < nf && i < n; i += step, j++) put(j, i);
            const stepL = Math.max(1, Math.floor(all / LABEL_VERTS));
            for (let i = 0, j = 0; j < nl && i < all; i += stepL, j++) put(nf + j, i);
            const sp = bufSpread.get(buf), elem = T0[0] * size;
            if (sp && elem <= SPREAD_B) {
              const extra = [];
              for (let c = 0; c < SPREAD_N; c++) {
                const o0 = sp.offs[c], i = Math.ceil((o0 - off) / st), at = off + i * st;
                if (at + elem > o0 + SPREAD_B) continue;
                const v = [0, 0, 0, 1], dvs = new DataView(sp.data.buffer, c * SPREAD_B, SPREAD_B);
                for (let k = 0; k < Math.min(xyzOnly ? 3 : 4, size); k++) { let x = dvs[T0[1]](at - o0 + k * T0[0], true); if (norm && T0[2]) x = Math.max(-1, x / T0[2]); v[k] = k < 3 ? x * scale : x; }
                extra.push(v);
              }
              if (extra.length) { const Q = new Float32Array(P.length + extra.length * 4); Q.set(P); extra.forEach((v, j) => Q.set(v, P.length + j * 4)); Q.nFocus = nf; P = Q; }
            }
          }
        }
        L.set(key, P);
        return P;
      } catch (e) { return null; }
    }
    // Which of a program's clip matrices get the eye shear. A matrix whose model origin projects to w > 0
    // (a model-view-projection: the tile's) is the one that places the geometry; a pure projection
    // (w of the origin 0: it projects camera-relative vectors, e.g. a billboard's or a label's screen
    // offset) beside it is left alone, or that offset would be sheared too. A program with only pure
    // projections (P with a separate model-view) has them all sheared.
    const eyeSets = new WeakMap();
    function eyeSet(M0) {
      if (M0.size === 1) return M0;
      let mvp = 0;
      for (const e of M0.values()) if (e.m[15] > 1e-6 * (Math.abs(e.m[3]) + Math.abs(e.m[7]) + Math.abs(e.m[11]) + 1e-30)) mvp++;
      if (!mvp || mvp === M0.size) return M0;
      let sub = eyeSets.get(M0);
      if (!sub) eyeSets.set(M0, (sub = new Map()));
      sub.clear();
      for (const [k, e] of M0) if (e.m[15] > 1e-6 * (Math.abs(e.m[3]) + Math.abs(e.m[7]) + Math.abs(e.m[11]) + 1e-30)) sub.set(k, e);
      return sub;
    }
    // ---- the camera move of THIS frame, before its first sheared draw. A tile drawn in the previous page
    // frame and again in this one has the same model matrix in both, so M_now · M_prev⁻¹ is the camera's
    // move in clip space, the same for every tile. hooks.camera(mPrev, mNow) gets the pair at the first such
    // draw of the frame, so whatever the adapter derives from the camera (the focus) is moved into this
    // frame's camera before the frame is drawn, not one frame later. A tile is known by its position
    // attribute's buffer; the matrix kept is the first model-view-projection of the draw.
    const lastM = new WeakMap();
    function cameraStep(f, M) {
      let e0 = null;
      for (const e of M.values()) if (e.m[15] > 1e-9) { e0 = e; break; }
      if (!e0) return;
      const loc = positionAttrib(s.prog);
      let buf = null;
      try { buf = loc >= 0 ? G.getVertexAttrib(loc, G.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) : null; } catch (e) { buf = null; }
      if (!buf) return;
      let r = lastM.get(buf);
      if (!f.cam && T.stereo && r && r.ps === f.ps - 1) {
        f.cam = true;
        try { hooks.camera(r.m, e0.m); } catch (e) { core.warnOnce('gltap-camera', "the WebGL tap's camera hook failed", e); }
      }
      if (!r) lastM.set(buf, (r = { m: new Float32Array(16), ps: 0 }));
      r.m.set(e0.m); r.ps = f.ps;
    }

    // ---- LABELS AND ICONS ON TOP OF WHAT THEY LABEL. A map draws its labels, icons and pins in screen space
    // (no clip matrix: positions the page projected itself), blended, after the world. Drawn unchanged into
    // both halves they sit at the glass, i.e. inside or behind the buildings and the near ground they name.
    // Such a draw (no clip matrix, blending on, after this frame's first world draw, not sampling a texture
    // the tap filled) is drawn instead through a SHADOW PROGRAM: the page's own vertex shader with its main()
    // renamed and wrapped, which then moves gl_Position.x by an NDC shift read from a per-eye table of
    // LABEL_BANDS horizontal bands of the screen (linear between band centres), and the page's own fragment
    // shader. A band's shift is the disparity, in this eye, of the NEAREST surface sampled in that band and
    // the bands just under it, where the thing it names stands (this frame's vertex samples: the same frame, the same camera), brought LABEL_MARGIN
    // nearer: a label lands at or just in front of the nearest thing in its band, never behind it.
    //   Why bands and not each label's own footprint: a label's vertices are placed by the page's shader
    // (pixel coordinates and uniforms; Google Maps builds them from a data texture), so the tap cannot tell
    // where a label is or which glyph quads form it; a shift that depends on the screen row only is the
    // same for every glyph of a horizontal label (one coherent object) and for the label's icon beside it,
    // and it is fixed while the map is still. The cost: the nearest surface ACROSS THE ROW, not under the
    // label, so a label beside a much nearer building in the same row floats as near as that building.
    // Vertices at the screen's corners (a full-screen pass) are not moved. The shadow program gets the
    // page's uniform values (read back when the page changed them: getUniform), its attribute locations and
    // uniform-block bindings. A shader that cannot be wrapped (no plain main()) keeps the labels at the glass.
    const LABEL_BANDS = 24, LABEL_COLS = 16, LABEL_MARGIN = 0.03, LABEL_BELOW = 0.14, LABEL_ABOVE = 0.03, LABEL_SOFT_X = 4, LABEL_SOFT_Y = 8, LABEL_LIFT = 0; // NDC (resolution- and store-independent); n per NDC unit outside the footprint
    const BLEND_IX = SAVE_ENABLES.indexOf('BLEND');
    const labelProgs = new WeakMap(); // page program -> { sp, ent: [[locPage, locShadow, type, size]], l, d, dirty } | { failed }
    // the wrapped vertex shader: dxr_d holds the eye's NDC shift per CELL (LABEL_COLS x LABEL_BANDS, 4 columns a
    // vec4), read bilinearly between cell centres at the vertex's own clip position
    function labelSource(src) {
      const re = /\bvoid\s+main\s*\(\s*(?:void)?\s*\)/;
      if (!re.test(src)) return null;
      const NC = LABEL_COLS, NB = LABEL_BANDS, NV = NC * NB / 4;
      return src.replace(re, 'void dxr_main()') + '\nuniform vec4 dxr_l;\nuniform vec4 dxr_d[' + NV + '];\n' +
        'float dxr_cell(int b, int c) { vec4 v = dxr_d[b * ' + (NC / 4) + ' + c / 4]; int k = c - (c / 4) * 4; return k == 0 ? v.x : k == 1 ? v.y : k == 2 ? v.z : v.w; }\n' +
        'void main() {\n  dxr_main();\n  if (dxr_l.x > 0.5 && gl_Position.w > 0.0) {\n    vec2 dxr_n = gl_Position.xy / gl_Position.w;\n' +
        '    if (abs(dxr_n.x) < 0.999 || abs(dxr_n.y) < 0.999) {\n' +
        '      float dxr_ty = clamp((dxr_n.y * 0.5 + 0.5) * ' + NB + '.0 - 0.5, 0.0, ' + (NB - 1) + '.0), dxr_tx = clamp((dxr_n.x * 0.5 + 0.5) * ' + NC + '.0 - 0.5, 0.0, ' + (NC - 1) + '.0);\n' +
        '      float dxr_fy = floor(dxr_ty), dxr_fx = floor(dxr_tx);\n' +
        '      int dxr_b = int(dxr_fy), dxr_c = int(dxr_fx), dxr_b1 = dxr_b < ' + (NB - 1) + ' ? dxr_b + 1 : ' + (NB - 1) + ', dxr_c1 = dxr_c < ' + (NC - 1) + ' ? dxr_c + 1 : ' + (NC - 1) + ';\n' +
        '      float dxr_s = mix(mix(dxr_cell(dxr_b, dxr_c), dxr_cell(dxr_b, dxr_c1), dxr_tx - dxr_fx), mix(dxr_cell(dxr_b1, dxr_c), dxr_cell(dxr_b1, dxr_c1), dxr_tx - dxr_fx), dxr_ty - dxr_fy);\n' +
        '      gl_Position.x += dxr_s * gl_Position.w;\n' +
        '    }\n  }\n}\n';
    }
    function shadowProgram(p) {
      let L = labelProgs.get(p);
      if (L) return L.failed ? null : L;
      L = { failed: true };
      labelProgs.set(p, L);
      try {
        let vs = null, fs = null;
        for (const x of O.getAttachedShaders.call(G, p) || []) { if (O.getShaderParameter.call(G, x, G.SHADER_TYPE) === G.VERTEX_SHADER) vs = x; else fs = x; }
        const src = vs && fs ? labelSource(O.getShaderSource.call(G, vs) || '') : null;
        if (!src) return null;
        const v2 = O.createShader.call(G, G.VERTEX_SHADER);
        O.shaderSource.call(G, v2, src); O.compileShader.call(G, v2);
        if (!O.getShaderParameter.call(G, v2, G.COMPILE_STATUS)) { core.warnOnce('gltap-label-vs', 'globe labels: the label shader could not be wrapped (labels stay at the glass): ' + String(O.getShaderInfoLog.call(G, v2) || '').slice(0, 200)); O.deleteShader.call(G, v2); return null; }
        const sp = O.createProgram.call(G);
        O.attachShader.call(G, sp, v2); O.attachShader.call(G, sp, fs);
        const na = O.getProgramParameter.call(G, p, G.ACTIVE_ATTRIBUTES) || 0;
        for (let i = 0; i < na; i++) { const a = O.getActiveAttrib.call(G, p, i); if (!a) continue; const loc = O.getAttribLocation.call(G, p, a.name); if (loc >= 0) O.bindAttribLocation.call(G, sp, loc, a.name); }
        O.linkProgram.call(G, sp);
        if (!O.getProgramParameter.call(G, sp, G.LINK_STATUS)) { core.warnOnce('gltap-label-link', 'globe labels: the label program could not be linked (labels stay at the glass): ' + String(O.getProgramInfoLog.call(G, sp) || '').slice(0, 200)); O.deleteProgram.call(G, sp); O.deleteShader.call(G, v2); return null; }
        const ent = [];
        const nu = O.getProgramParameter.call(G, p, G.ACTIVE_UNIFORMS) || 0;
        for (let i = 0; i < nu; i++) {
          const u = O.getActiveUniform.call(G, p, i);
          if (!u || /^gl_/.test(u.name)) continue;
          const base = u.name.replace(/\[0\]$/, ''), n = u.size > 1 ? u.size : 1;
          for (let j = 0; j < n; j++) {
            const nm = u.size > 1 ? base + '[' + j + ']' : u.name;
            const lp = O.getUniformLocation.call(G, p, nm), ls = O.getUniformLocation.call(G, sp, nm);
            if (lp && ls) ent.push([lp, ls, u.type]);
          }
        }
        if (G.getUniformBlockIndex && G.UNIFORM_BLOCK_BINDING !== undefined) {
          const nb = O.getProgramParameter.call(G, p, G.ACTIVE_UNIFORM_BLOCKS) || 0;
          for (let i = 0; i < nb; i++) {
            const nm = O.getActiveUniformBlockName.call(G, p, i), j = O.getUniformBlockIndex.call(G, sp, nm);
            if (j !== G.INVALID_INDEX) O.uniformBlockBinding.call(G, sp, j, O.getActiveUniformBlockParameter.call(G, p, i, G.UNIFORM_BLOCK_BINDING));
          }
        }
        L = { sp, ent, l: O.getUniformLocation.call(G, sp, 'dxr_l'), d: O.getUniformLocation.call(G, sp, 'dxr_d[0]') || O.getUniformLocation.call(G, sp, 'dxr_d'), dirty: true };
        if (!L.l || !L.d) { O.deleteProgram.call(G, sp); L = { failed: true }; labelProgs.set(p, L); return null; }
        labelProgs.set(p, L);
        return L;
      } catch (e) { core.warnOnce('gltap-label', 'globe labels: the label program failed (labels stay at the glass)', e); return null; }
    }
    // the page's uniform values onto the shadow program (sp current)
    function syncUniforms(p, L) {
      const g = G;
      for (const [lp, ls, ty] of L.ent) {
        let v;
        try { v = O.getUniform.call(g, p, lp); } catch (e) { continue; }
        if (v === null || v === undefined) continue;
        switch (ty) {
          case g.FLOAT: O.uniform1f.call(g, ls, v); break;
          case g.FLOAT_VEC2: O.uniform2fv.call(g, ls, v); break;
          case g.FLOAT_VEC3: O.uniform3fv.call(g, ls, v); break;
          case g.FLOAT_VEC4: O.uniform4fv.call(g, ls, v); break;
          case g.INT_VEC2: case g.BOOL_VEC2: O.uniform2iv.call(g, ls, Array.from(v, Number)); break;
          case g.INT_VEC3: case g.BOOL_VEC3: O.uniform3iv.call(g, ls, Array.from(v, Number)); break;
          case g.INT_VEC4: case g.BOOL_VEC4: O.uniform4iv.call(g, ls, Array.from(v, Number)); break;
          case g.FLOAT_MAT2: O.uniformMatrix2fv.call(g, ls, false, v); break;
          case g.FLOAT_MAT3: O.uniformMatrix3fv.call(g, ls, false, v); break;
          case g.FLOAT_MAT4: O.uniformMatrix4fv.call(g, ls, false, v); break;
          default:
            if (typeof v === 'number' || typeof v === 'boolean') { if (g.UNSIGNED_INT !== undefined && ty === g.UNSIGNED_INT) O.uniform1ui.call(g, ls, +v); else O.uniform1i.call(g, ls, +v); }
            else if (v && v.length && g.uniformMatrix2x3fv && ty >= 0x8B65 && ty <= 0x8B6A) { const nm = { 0x8B65: 'uniformMatrix2x3fv', 0x8B66: 'uniformMatrix2x4fv', 0x8B67: 'uniformMatrix3x2fv', 0x8B68: 'uniformMatrix3x4fv', 0x8B69: 'uniformMatrix4x2fv', 0x8B6A: 'uniformMatrix4x3fv' }[ty]; O[nm].call(g, ls, false, v); }
            else if (v && v.length && v instanceof Uint32Array) O['uniform' + v.length + 'uiv'].call(g, ls, v);
        }
      }
      L.dirty = false;
    }
    // this frame's cells: per cell centre, the NEARNESS n = 1 − C / w (the shift is k · n) a label there takes:
    // the nearest sampled surface it may stand over, each sample counted as farther the further it lies
    // outside that footprint (LABEL_SOFT_X / _Y of n per NDC unit). The footprint, in NDC (a share of the view, never
    // drawing-buffer pixels: the store is 2:1 and its size follows the panel): half a cell to each side, LABEL_BELOW
    // under the label (what it names stands under it: an icon, then its text, over the point), LABEL_ABOVE over it. A soft footprint, not a hard window: a sample that walks into it while the map
    // pans raises the label gradually instead of in one step. Brought LABEL_MARGIN nearer.
    function cellsOf(f, C) {
      if (f.cells && f.cellsC === C) return f.cells;
      const NB = LABEL_BANDS, NC = LABEL_COLS;
      const P = [];
      for (const q of f.lverts) {
        const z = q[2];
        if (!(z > 0)) continue;
        const x = q[0] / z, y = q[1] / z;
        if (x < -1.05 || x > 1.05 || y < -1.05 || y > 1.05) continue;
        P.push(x, y, 1 - C / (z * (1 - LABEL_MARGIN)));
      }
      if (P.length < 9) { f.cells = null; return null; }
      // only the nearest sample of each 1/32 x 1/24 bin of the screen goes on (thousands of samples, a few
      // hundred bins: the footprint search below is per cell x bin, not per cell x sample)
      { const BX = 32, BY = 24, best = new Map();
        for (let i = 0; i < P.length; i += 3) { const k = Math.min(BY - 1, Math.max(0, Math.floor((P[i + 1] * 0.5 + 0.5) * BY))) * BX + Math.min(BX - 1, Math.max(0, Math.floor((P[i] * 0.5 + 0.5) * BX))); const o = best.get(k); if (o === undefined || P[i + 2] < P[o + 2]) best.set(k, i); }
        const Q = []; for (const i of best.values()) Q.push(P[i], P[i + 1], P[i + 2]); P.length = 0; P.push(...Q); }
      const RX = 1 / NC, out = new Float64Array(NB * NC);
      for (let b = 0; b < NB; b++) {
        const cy = (b + 0.5) / NB * 2 - 1;
        for (let c = 0; c < NC; c++) {
          const cx = (c + 0.5) / NC * 2 - 1;
          let v = Infinity;
          for (let i = 0; i < P.length; i += 3) {
            const dx = Math.abs(P[i] - cx) - RX, dy = cy - P[i + 1];
            const pen = LABEL_SOFT_X * (dx > 0 ? dx : 0) + LABEL_SOFT_Y * (dy >= 0 ? (dy > LABEL_BELOW ? dy - LABEL_BELOW : 0) : (-dy > LABEL_ABOVE ? -dy - LABEL_ABOVE : 0));
            const n = P[i + 2] + pen;
            if (n < v) v = n;
          }
          // the surface plane (the adapter's: the ground around the centre of the view, in this frame's camera) at the
          // bottom of the footprint: a label is never behind the ground it stands on where no vertex was sampled
          const gp = T.ground;
          if (gp) { const gx = cx, gy = cy - LABEL_BELOW, den = 1 - gp.a * gx - gp.b * gy; if (den > 1e-3) { const wg = gp.c / den; if (wg > 0) v = Math.min(v, 1 - C / (wg * (1 - LABEL_MARGIN))); } }
          out[b * NC + c] = v;
        }
      }
      // across the row: the nearest of each cell and its two neighbours, then a [1 2 1] blur. Each value blurred is
      // already as near as its middle cell's own surface, so the label stays in front of it; the blur bounds how
      // fast the shift changes across the screen, so the two ends of one label move alike (one coherent object).
      const sm = new Float64Array(NB * NC);
      for (let b = 0; b < NB; b++) {
        const r = b * NC, d = (c) => out[r + c];
        const dl = []; for (let c = 0; c < NC; c++) dl.push(d(c));
        for (let c = 0; c < NC; c++) sm[r + c] = (dl[Math.max(0, c - 1)] + 2 * dl[c] + dl[Math.min(NC - 1, c + 1)]) / 4;
      }
      // and the same down the columns (a label's icon sits under its text: both move alike)
      const sv = new Float64Array(NB * NC);
      for (let c = 0; c < NC; c++) {
        const v = (b) => sm[Math.min(NB - 1, Math.max(0, b)) * NC + c], d = v;
        for (let b = 0; b < NB; b++) sv[b * NC + c] = (d(b - 1) + 2 * d(b) + d(b + 1)) / 4;
      }
      f.cells = sv; f.cellsC = C;
      return sv;
    }
    const cellShift = new Float32Array(LABEL_BANDS * LABEL_COLS);
    function labelDraw(f, fn, args) {
      const p = s.prog;
      if (!p) return false;
      const L = shadowProgram(p);
      if (!L) return false;
      const st = T.stereo, C = st.C > 0 ? st.C : 1, near = cellsOf(f, C);
      if (!near) return false; // no surface sampled this frame: at the glass
      const vp = s.vp, sc = s.sc, scOn = s.scOn, W = targetW(), H = targetH();
      if (!eye) eye = { scOn: false, prog: null, M: null };
      if (!scOn && !eye.scOn) { O.enable.call(G, SCISSOR); eye.scOn = true; }
      O.useProgram.call(G, L.sp);
      try {
        if (L.dirty) syncUniforms(p, L);
        O.uniform4f.call(G, L.l, 1, 0, 0, 0);
        for (let i = 0; i < 2; i++) {
          const k = +st.k[i] || 0;
          // ... and LABEL_LIFT of NDC disparity nearer still (half per eye, crossed): the sampled surface is a few
          // vertices per tile, the surface between them can be a little nearer than the nearest one sampled
          const lift = k > 0 ? -LABEL_LIFT / 2 : k < 0 ? LABEL_LIFT / 2 : 0;
          for (let j = 0; j < near.length; j++) cellShift[j] = k * near[j] + lift;
          O.uniform4fv.call(G, L.d, cellShift);
          const x0 = i * W / 2;
          O.viewport.call(G, x0 + vp[0] / 2, vp[1], vp[2] / 2, vp[3]);
          let a = x0, b = x0 + W / 2, y0 = 0, y1 = H;
          if (scOn) { a = Math.max(a, x0 + sc[0] / 2); b = Math.min(b, x0 + (sc[0] + sc[2]) / 2); y0 = sc[1]; y1 = sc[1] + sc[3]; }
          O.scissor.call(G, a, y0, Math.max(0, b - a), Math.max(0, y1 - y0));
          fn.apply(G, args);
        }
      } finally {
        O.useProgram.call(G, p);
      }
      if (s.fbo) { const c = fboColor.get(s.fbo); if (c) taint.add(c); }
      return true;
    }
    // the page's uniform changes reach the shadow program at its next label draw; a relink drops it
    const markUniform = () => { const L = s.prog && labelProgs.get(s.prog); if (L && !L.failed) L.dirty = true; };
    def('linkProgram', function (p) { labelProgs.delete(p); return O.linkProgram.call(G, p); });
    function onDraw(fn, args) {
      touch();
      const f = F;
      f.draws++;
      if (!isScreen()) { f.offscreen++; flushEye(); return fn.apply(G, args); }
      f.screen++;
      const M0 = s.prog ? progU.get(s.prog) : null;
      const M = M0 && M0.size ? eyeSet(M0) : null;
      if (M) {
        f.clip++;
        if (hooks.camera && !f.replay) cameraStep(f, M);
        if (f.tiles.length < 4096) {
          for (const e of M.values()) {
            const m = e.m;
            if (m[15] > 1e-9) {
              f.tiles.push([m[12], m[13], m[15]]);
              const n3 = Math.hypot(m[3], m[7], m[11]);
              if (n3 > 0 && f.p11.length < 256) f.p11.push(Math.hypot(m[1], m[5], m[9]) / n3);
              if (T.sampleVerts && f.verts.length < 4096) {
                const loc = positionAttrib(s.prog), Pp = loc >= 0 ? samplePositions(loc, posUse.get(s.prog)) : null;
                if (Pp) for (let i = 0; i < Pp.length; i += 4) {
                  const x = Pp[i], y = Pp[i + 1], z = Pp[i + 2], q = Pp[i + 3];
                  if (!(q > 0)) continue;
                  // the point's own homogeneous weight: (u, v, w) scaled back to a weight of 1, so depths compare
                  const pt = [(m[0] * x + m[4] * y + m[8] * z + m[12] * q) / q, (m[1] * x + m[5] * y + m[9] * z + m[13] * q) / q, (m[3] * x + m[7] * y + m[11] * z + m[15] * q) / q];
                  if (i / 4 < Pp.nFocus) { f.verts.push(pt); if (f.wq.length < 64) f.wq.push(q); }
                  if (T.labels && f.lverts.length < 16384) f.lverts.push(pt);
                }
              }
              break;
            }
          }
        }
      } else f.flat++;
      if (!T.stereo) { flushEye(); return fn.apply(G, args); }
      if (!M && samplesTainted()) { f.through++; flushEye(); return fn.apply(G, args); }
      if (!M && f.clip > 0 && T.labels && SH.en[BLEND_IX] && labelDraw(f, fn, args)) { f.labels++; return; }
      return inHalves(fn, args, M);
    }
    for (const dn of DRAWS) { if (typeof G[dn] === 'function') def(dn, function () { return onDraw(O[dn], arguments); }); } // O[dn]: the page's call without us (with the sentinel's wrappers, rec.base: never G[dn], which is that wrapper)
    // ANGLE_instanced_arrays (WebGL 1): the extension object's own draw entry points, wrapped the same way
    // (own properties on that object).
    let vaoExt = null;
    // Extension entry points that change what a replayed draw reads (vertex arrays, instancing) are
    // recorded too: every method of those extension objects becomes an own, recording wrapper.
    const wrapExt = (x, drawNames) => {
      if (x.__dxrOrig) return;
      const orig = {};
      Object.defineProperty(x, '__dxrOrig', { value: orig });
      const names = new Set();
      for (let p = x; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) for (const k of Object.getOwnPropertyNames(p)) names.add(k);
      for (const k of names) {
        let fx; try { fx = x[k]; } catch (e) { continue; }
        if (typeof fx !== 'function' || k === 'constructor' || k.startsWith('__')) continue;
        orig[k] = fx;
        const isDraw = drawNames.includes(k), rec = !/^(create|delete|is[A-Z])/.test(k);
        Object.defineProperty(x, k, { configurable: true, writable: true, enumerable: false, value: function () {
          if (recOn && rec && !replaying) record(x, k, arguments);
          if (k === 'bindVertexArrayOES') SH.vaoOES = arguments[0];
          return isDraw ? onDraw(fx.bind(x), arguments) : fx.apply(x, arguments);
        } });
      }
    };
    def('getExtension', function (name) {
      const x = O.getExtension.call(G, name);
      try {
        if (x && /^OES_vertex_array_object$/i.test(String(name))) { if (!vaoExt) { try { SH.vaoOES = G.getParameter(x.VERTEX_ARRAY_BINDING_OES); } catch (e) { /* ignore */ } } wrapExt(x, []); vaoExt = x; }
        if (x && /^(ANGLE_instanced_arrays)$/i.test(String(name))) wrapExt(x, ['drawArraysInstancedANGLE', 'drawElementsInstancedANGLE']);
        if (x && /^WEBGL_multi_draw/i.test(String(name)) && !x.__dxrTap) {
          Object.defineProperty(x, '__dxrTap', { value: true });
          for (const k of Object.keys(Object.getPrototypeOf(x))) {
            const fx = x[k];
            if (/^multiDraw/.test(k) && typeof fx === 'function') Object.defineProperty(x, k, { configurable: true, writable: true, enumerable: false, value: function () { touch(); F.draws++; F.skipped++; return fx.apply(x, arguments); } });
          }
        }
      } catch (e) { /* the extension still works */ }
      return x;
    });
    // Every other WebGL entry point of the context: a recording pass-through (a replay needs the whole frame).
    for (let p = Object.getPrototypeOf(G); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      for (const k of Object.getOwnPropertyNames(p)) {
        if (k === 'constructor' || O[k]) continue;
        let v; try { v = G[k]; } catch (e) { continue; }
        if (typeof v !== 'function') continue;
        def(k, null);
      }
    }
    T.clearTaint = () => { taint = new WeakSet(); };
    return T;
  };
}
