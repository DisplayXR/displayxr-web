// player/vr-projector.js — the VR stage of the player: renders each eye's window into a spherical
// source (VR180 / VR360 equirect, fisheye) into a side-by-side canvas that `wall.addVideo()` weaves
// exactly as it weaves a <video>. PREVIEW tier. The geometry is ./vr.js; the fragment shader below
// is its `sampleUV`, line for line (keep them identical).
//
// Each eye samples ITS OWN half of the source frame through its own window (a rectified pair: see
// vr.js), so the depth is the source's baked disparity — nothing is re-rendered monoscopically.
// The convergence (HIT) and the window's FOV are fitted to the comfort budget from a MEASUREMENT of
// what the eyes are shown: a small render of both windows (no shift), read back and block-matched
// (camera/disparity.js, the same estimator as the 3D call), ~4 times a second while the picture or
// the view changes. See vr.js fitComfort for what the fit can and cannot do.

import {
  PROJ_ID,
  MODEL,
  VR_LIMITS,
  modelFor,
  clampView,
  computeWindow,
  vrEyeRect,
  resolveVrLayout,
  lifeSizeHFovDeg,
  fitComfort,
  disparityRange,
  rad,
  COMFORT_FRONT,
  COMFORT_BEHIND,
} from './vr.js';
import { blockDisparities } from '../camera/disparity.js';

const VS = `
attribute vec2 aPos;
varying vec2 vST;
void main() {
  vST = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// vr.js sampleUV (rayDir + dirToLocalUV) in GLSL ES 1.0. t runs DOWN, like vr.js.
const FS = `
precision highp float;
varying vec2 vST;
uniform sampler2D uTex;
uniform vec4 uWin;      // x0, y0, sx, sy
uniform vec2 uRot;      // pitch, heading (radians)
uniform float uModel;   // 0 plane, 1 cylinder, 2 free
uniform float uProj;    // 1 equirect180, 2 equirect360, 3 fisheye
uniform float uFishHalf;
uniform vec4 uRect;     // the eye's rect in frame uv (x, y, w, h)
uniform vec2 uEyePx;    // the eye rect in source pixels
uniform vec3 uBg;
const float PI = 3.14159265358979;
void main() {
  vec2 t = vec2(uWin.x + vST.x * uWin.z, uWin.y + vST.y * uWin.w);
  vec3 d;
  if (uModel > 0.5 && uModel < 1.5) {
    float a = uRot.y + atan(t.x);
    float e = atan(t.y);
    d = vec3(cos(e) * sin(a), sin(e), cos(e) * cos(a));
  } else {
    float cp = cos(uRot.x), sp = sin(uRot.x);
    vec3 c = vec3(t.x, t.y * cp + sp, -t.y * sp + cp);
    float ch = cos(uRot.y), sh = sin(uRot.y);
    d = vec3(c.x * ch + c.z * sh, c.y, -c.x * sh + c.z * ch);
  }
  vec2 uv;
  float inside = 1.0;
  if (uProj > 2.5) {
    float len = length(d);
    float th = acos(clamp(len > 0.0 ? d.z / len : 1.0, -1.0, 1.0));
    float r = 0.5 * th / uFishHalf;
    float rho = length(d.xy);
    vec2 dir = rho > 1e-8 ? d.xy / rho : vec2(0.0);
    float aspect = uEyePx.y > 0.0 ? uEyePx.x / uEyePx.y : 1.0;
    vec2 k = aspect > 1.0 ? vec2(1.0 / aspect, 1.0) : vec2(1.0, aspect);
    uv = vec2(0.5 + dir.x * r * k.x, 0.5 - dir.y * r * k.y);
    inside = th <= uFishHalf ? 1.0 : 0.0;
  } else {
    float lon = atan(d.x, d.z);
    float lat = atan(d.y, length(d.xz));
    float v = 0.5 - lat / PI;
    if (uProj < 1.5) {
      uv = vec2(lon / PI + 0.5, v);
      inside = abs(lon) <= 0.5 * PI ? 1.0 : 0.0;
    } else {
      uv = vec2(fract(lon / (2.0 * PI) + 0.5), v);
    }
  }
  // Half a texel inside the eye's rect: bilinear taps never reach the other eye.
  vec2 h = 0.5 / max(uEyePx, vec2(1.0));
  vec2 f = uRect.xy + clamp(uv, h, 1.0 - h) * uRect.zw;
  vec3 col = texture2D(uTex, f).rgb;
  gl_FragColor = vec4(inside > 0.5 ? col : uBg, 1.0);
}`;

/** Mid grey outside the picture (behind a 180 source, outside a fisheye circle): never transparent. */
const BG = [0.5, 0.5, 0.5];
const MEASURE_EYE_W = 320;
// Fit to 80 % of the budget: the estimator reads to ~0.2 px at 320 px per eye, and an independent
// read-back of the woven pair (480 px per eye) measured up to 0.025 % of the panel more in front.
const FIT_MARGIN = 0.8;
const MEASURE_EVERY_MS = 250;
const EASE_S = 0.35;
/**
 * The estimator's settings for a projected pair: rows are aligned by construction (dyMax 0), so a
 * dense grid (12 px blocks every 8 px over the whole window: an object at the edge counts too) is affordable, and a small near
 * object still gets enough blocks at a wide window.
 */
export const MEASURE_OPTS = (E) => ({ block: 12, step: 8, dyMax: 0, dMin: -Math.round(E * 0.08), dMax: Math.round(E * 0.3), roiX0: 0.01, roiX1: 1, roiY0: 0.02, roiY1: 0.98 });

/** RGBA read back bottom-up at 2× → luma at 1×, top-down (2×2 box). */
export function boxLuma2(rgba, W, H) {
  const w = W >> 1;
  const h = H >> 1;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const r0 = (H - 1 - 2 * y) * W * 4;
    const r1 = (H - 2 - 2 * y) * W * 4;
    for (let x = 0; x < w; x++) {
      const i = r0 + x * 8;
      const j = r1 + x * 8;
      const l = (k) => rgba[k] * 77 + rgba[k + 1] * 150 + rgba[k + 2] * 29;
      out[y * w + x] = (l(i) + l(i + 4) + l(j) + l(j + 4)) >> 10;
    }
  }
  return out;
}
const MAX_EYE_W = 2048;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('[inline3d/player] VR shader: ' + gl.getShaderInfoLog(s));
  return s;
}

/**
 * @param {object} cfg
 * @param {() => (HTMLVideoElement|HTMLCanvasElement)} cfg.upstream  the source frame
 * @param {HTMLCanvasElement} cfg.tile  the woven canvas (its CSS box sets the window's aspect)
 * @param {'equirect180'|'equirect360'|'fisheye'} cfg.projection
 * @param {number} [cfg.fisheyeFovDeg=180]
 * @param {'sbs'|'tb'|'mono'|null} [cfg.layout]  explicit packing; null = token, then frame aspect
 * @param {'sbs'|'tb'|null} [cfg.tokenLayout]  the packing a file-name token named
 * @param {'fit'|'hit'|'off'} [cfg.comfort='fit']
 * @param {{yawDeg?:number,pitchDeg?:number,fovDeg?:number}} [cfg.view]  the initial view (fovDeg 0 = life-size)
 * @param {() => {windowWidthM:number, viewerM:number, windowFrac:number}} cfg.metrics
 * @param {(state:object) => void} [cfg.onComfort]  after each fit
 */
export function createVrProjector(cfg) {
  const el = document.createElement('canvas');
  el.width = 2;
  el.height = 1;
  el.readyState = 0;
  const gl = el.getContext('webgl', { preserveDrawingBuffer: true, antialias: false, premultipliedAlpha: false, alpha: false });
  if (!gl) throw new Error('[inline3d/player] VR projection needs WebGL.');
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('[inline3d/player] VR program: ' + gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const U = {};
  for (const n of ['uTex', 'uWin', 'uRot', 'uModel', 'uProj', 'uFishHalf', 'uRect', 'uEyePx', 'uBg']) U[n] = gl.getUniformLocation(prog, n);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.uniform1i(U.uTex, 0);
  gl.uniform3f(U.uBg, BG[0], BG[1], BG[2]);
  // The measurement target: both eyes at MEASURE_EYE_W wide, read back.
  const mTex = gl.createTexture();
  const mFbo = gl.createFramebuffer();
  let mW = 0;
  let mH = 0;

  let projection = cfg.projection;
  let fisheyeFovDeg = cfg.fisheyeFovDeg || 180;
  let explicitLayout = cfg.layout || null;
  let tokenLayout = cfg.tokenLayout || null;
  let comfortMode = cfg.comfort || 'fit';
  const view = { yawDeg: cfg.view?.yawDeg || 0, pitchDeg: cfg.view?.pitchDeg || 0, fovDeg: cfg.view?.fovDeg || 0 };
  const initialView = { ...view };
  // The applied (eased) and target convergence shift / window FOV.
  let shift = 0;
  let shiftT = 0;
  let fovEff = 0;
  let fovT = 0;
  let haveFit = false;
  let comfort = null;
  let srcW = 0;
  let srcH = 0;
  let lastFrameKey = '';
  let dirty = true;
  let changedSinceMeasure = true;
  let lastMeasure = -1e9;
  let lastPaint = 0;
  let destroyed = false;
  let uploadWarned = false;

  const layout = () => resolveVrLayout(projection, { explicit: explicitLayout, token: tokenLayout, frameAspect: srcW && srcH ? srcW / srcH : 0 });
  const stereo = () => layout() !== 'mono';
  const aspect = () => {
    const w = cfg.tile.clientWidth || cfg.tile.width || 16;
    const h = cfg.tile.clientHeight || cfg.tile.height || 9;
    return w / h;
  };
  const requestedFov = () => {
    if (view.fovDeg) return view.fovDeg;
    const m = cfg.metrics();
    return Math.min(VR_LIMITS.fovMaxDeg, Math.max(VR_LIMITS.fovMinDeg, lifeSizeHFovDeg(m.windowWidthM, m.viewerM)));
  };

  function sizeOutput() {
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    let w = Math.max(16, Math.round((cfg.tile.clientWidth || 640) * dpr));
    let h = Math.max(16, Math.round((cfg.tile.clientHeight || 360) * dpr));
    if (w > MAX_EYE_W) {
      h = Math.round((h * MAX_EYE_W) / w);
      w = MAX_EYE_W;
    }
    if (el.width !== 2 * w || el.height !== h) {
      el.width = 2 * w;
      el.height = h;
      dirty = true;
    }
  }

  function drawEyes(eyeW, eyeH, shiftFrac, hfov) {
    const lay = layout();
    const st = lay !== 'mono';
    const a = eyeW / eyeH;
    const v = clampView(view, projection, st, hfov, a);
    gl.uniform1f(U.uModel, MODEL[modelFor(projection, st)]);
    gl.uniform1f(U.uProj, PROJ_ID[projection]);
    gl.uniform1f(U.uFishHalf, 0.5 * rad(fisheyeFovDeg));
    for (let e = 0; e < 2; e++) {
      const r = vrEyeRect(lay, e === 1);
      const w = computeWindow(projection, st, v, hfov, a, st ? (e ? -shiftFrac : shiftFrac) : 0);
      gl.viewport(e * eyeW, 0, eyeW, eyeH);
      gl.uniform4f(U.uWin, w.x0, w.y0, w.sx, w.sy);
      gl.uniform2f(U.uRot, w.pitchRad, w.headingRad);
      gl.uniform4f(U.uRect, r.x, r.y, r.w, r.h);
      gl.uniform2f(U.uEyePx, r.w * srcW, r.h * srcH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  function upload(src) {
    const w = src.videoWidth || src.width;
    const h = src.videoHeight || src.height;
    if ((src.readyState ?? 4) < 2 || !w || !h) return false;
    // A playing video, a seek, or a canvas stage (the crossfade mixer) is a new frame.
    const key = src.tagName === 'VIDEO' ? `${src.currentSrc}|${src.currentTime}|${w}x${h}` : `c${performance.now()}`;
    if (key === lastFrameKey && el.readyState) return true;
    lastFrameKey = key;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } catch (err) {
      // A cross-origin source without CORS cannot be sampled by WebGL at all.
      if (!uploadWarned) console.warn('[inline3d/player] VR: the source cannot be read (cross-origin without CORS?)', err);
      uploadWarned = true;
      return false;
    }
    if (w !== srcW || h !== srcH) {
      srcW = w;
      srcH = h;
    }
    dirty = true;
    changedSinceMeasure = true;
    return true;
  }

  function measure(now) {
    const st = stereo();
    if (!st || comfortMode === 'off') {
      shiftT = 0;
      fovT = requestedFov();
      comfort = { mode: comfortMode, shiftFrac: 0, fovDeg: fovT, measured: false, stereo: st };
      return;
    }
    const a = aspect();
    const E = MEASURE_EYE_W;
    const H = Math.max(32, Math.round(E / Math.max(0.25, a)));
    // Rendered at 2× and box-filtered to E: a wide window undersamples the source (no mipmaps), and
    // the two eyes alias differently, which read as ~0.6 px less disparity at ~115°.
    if (mW !== 4 * E || mH !== 2 * H) {
      mW = 4 * E;
      mH = 2 * H;
      gl.bindTexture(gl.TEXTURE_2D, mTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mW, mH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.bindFramebuffer(gl.FRAMEBUFFER, mFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mTex, 0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, mFbo);
    const hfov = fovEff || requestedFov();
    drawEyes(2 * E, 2 * H, 0, hfov);
    const rgba = new Uint8Array(mW * mH * 4);
    gl.readPixels(0, 0, mW, mH, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const img = boxLuma2(rgba, mW, mH);
    const blocks = blockDisparities(img, 2 * E, H, MEASURE_OPTS(E));
    const range = disparityRange(blocks, E);
    lastMeasure = now;
    changedSinceMeasure = false;
    if (!range) {
      comfort = { ...(comfort || {}), measured: false, blocks: blocks.length };
      if (!haveFit) fovT = requestedFov();
      return;
    }
    const m = cfg.metrics();
    const fit = fitComfort({ near: range.near, far: range.far, hfovDeg: hfov, requestedFovDeg: requestedFov(), windowFrac: m.windowFrac, mode: comfortMode, front: COMFORT_FRONT * FIT_MARGIN, behind: COMFORT_BEHIND * FIT_MARGIN });
    if (haveFit && comfortMode === 'fit') {
      // Damped, with a dead band: the measurement of a wider window is not exactly 1/hw of a
      // narrower one (new content enters at the edges), so a full step wobbles by a few degrees.
      const step = fit.fovDeg - fovEff;
      fovT = Math.abs(step) < 1.5 ? fovT : fovEff + 0.5 * step;
      const at = fitComfort({ near: range.near, far: range.far, hfovDeg: hfov, requestedFovDeg: fovT, windowFrac: m.windowFrac, mode: 'hit', front: COMFORT_FRONT * FIT_MARGIN, behind: COMFORT_BEHIND * FIT_MARGIN });
      shiftT = at.shiftFrac;
    } else {
      shiftT = fit.shiftFrac;
      fovT = fit.fovDeg;
    }
    if (!haveFit) {
      // The first fit snaps (nothing comfortable has been shown yet to glide from).
      shift = shiftT;
      fovEff = fovT;
      haveFit = true;
    }
    comfort = { ...fit, measured: true, stereo: true, blocks: range.blocks, measuredNear: range.near, measuredFar: range.far, measuredAtFovDeg: hfov, windowFrac: m.windowFrac };
    dirty = true;
    cfg.onComfort?.(comfort);
  }

  function paint(now = performance.now()) {
    if (destroyed) return;
    const dt = lastPaint ? Math.min(0.1, (now - lastPaint) / 1000) : 0;
    lastPaint = now;
    sizeOutput();
    const src = cfg.upstream();
    if (!upload(src)) return; // keep the last frame
    if (!fovEff) fovEff = fovT = requestedFov();
    if (changedSinceMeasure && now - lastMeasure >= MEASURE_EVERY_MS) measure(now);
    // Ease the applied shift / FOV toward the fit.
    const k = dt > 0 ? 1 - Math.exp(-dt / EASE_S) : 0;
    const ds = (shiftT - shift) * k;
    const df = (fovT - fovEff) * k;
    if (Math.abs(shiftT - shift) > 1e-6 || Math.abs(fovT - fovEff) > 1e-4) {
      shift += Math.abs(ds) < 1e-6 ? shiftT - shift : ds;
      fovEff += Math.abs(df) < 1e-4 ? fovT - fovEff : df;
      dirty = true;
      changedSinceMeasure = true;
    }
    if (!dirty) return;
    dirty = false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    drawEyes(el.width / 2, el.height, shift, fovEff);
    el.readyState = 4;
  }

  function viewChanged() {
    dirty = true;
    changedSinceMeasure = true;
  }

  // ── input: drag to look, wheel to zoom, R to re-centre ──────────────────────────────────────
  let drag = null;
  const listeners = [];
  const on = (t, type, fn, o) => {
    t.addEventListener(type, fn, o);
    listeners.push(() => t.removeEventListener(type, fn, o));
  };
  function attachInput(canvas, container) {
    on(canvas, 'pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      canvas.style.cursor = 'grabbing';
    });
    on(canvas, 'pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const k = (fovEff || requestedFov()) / Math.max(1, canvas.clientWidth);
      // Grab the picture: drag right turns the view left.
      view.yawDeg -= (e.clientX - drag.x) * k;
      view.pitchDeg += (e.clientY - drag.y) * k;
      drag.x = e.clientX;
      drag.y = e.clientY;
      clampView(view, projection, stereo(), fovEff || requestedFov(), aspect());
      viewChanged();
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      canvas.style.cursor = '';
    };
    on(canvas, 'pointerup', end);
    on(canvas, 'pointercancel', end);
    on(canvas, 'wheel', (e) => {
      e.preventDefault();
      const cur = view.fovDeg || requestedFov();
      view.fovDeg = Math.min(VR_LIMITS.fovMaxDeg, Math.max(VR_LIMITS.fovMinDeg, cur * Math.exp(e.deltaY * 0.001)));
      viewChanged();
    }, { passive: false });
    on(container || canvas, 'keydown', (e) => {
      if (e.key === 'r' || e.key === 'R') {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        recenter();
        e.preventDefault();
      }
    });
  }

  function recenter() {
    Object.assign(view, initialView);
    viewChanged();
  }

  return {
    el,
    /** Always true: input and the comfort ease move the picture on frames the video does not produce. */
    active: true,
    paint,
    attachInput,
    recenter,
    getView: () => ({ ...view, effectiveFovDeg: fovEff, requestedFovDeg: requestedFov() }),
    setView(v = {}) {
      if (v.yawDeg !== undefined) view.yawDeg = +v.yawDeg || 0;
      if (v.pitchDeg !== undefined) view.pitchDeg = +v.pitchDeg || 0;
      if (v.fovDeg !== undefined) view.fovDeg = +v.fovDeg || 0;
      clampView(view, projection, stereo(), fovEff || requestedFov(), aspect());
      viewChanged();
    },
    /** A new source: its projection / packing, and a fresh fit (the cut hides the jump). */
    setSource({ projection: p, fisheyeFovDeg: f, layout: l, tokenLayout: tl } = {}) {
      if (p) projection = p;
      if (f) fisheyeFovDeg = f;
      if (l !== undefined) explicitLayout = l || null;
      if (tl !== undefined) tokenLayout = tl || null;
      srcW = srcH = 0;
      lastFrameKey = '';
      haveFit = false;
      Object.assign(view, initialView);
      viewChanged();
    },
    setComfort(mode) {
      comfortMode = mode;
      viewChanged();
    },
    /** What is shown now: projection, packing, model, the view and the last comfort fit. */
    state: () => ({
      projection,
      fisheyeFovDeg,
      layout: layout(),
      model: modelFor(projection, stereo()),
      stereo: stereo(),
      shiftFrac: shift,
      effectiveFovDeg: fovEff,
      view: { ...view },
      comfort: comfort ? { ...comfort } : null,
      sourceSize: [srcW, srcH],
    }),
    destroy() {
      destroyed = true;
      for (const off of listeners) off();
      listeners.length = 0;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
