// player/vr.js — VR180 / VR360 geometry for the player: a mouse-steered window into a spherical
// stereo source, with the pair kept RECTIFIED (rows aligned) at every view. PREVIEW tier.
//
// Pure: no DOM, no WebGL. js/player/vr-projector.js runs the same mapping in a fragment shader
// (keep `sampleUV` below and its GLSL twin identical), and the tests check it here.
//
// Ported from the native DisplayXR Media Player (src/media/VrView.h / VrView.cpp, shaders/sbs.frag
// VrLocalUV). The design points carried over:
//
//  * A VR source is a PROJECTION, not a packing. Each eye's half of the frame (SBS / TB / whole)
//    holds that eye's picture of the sphere: equirect over a half (180) or full (360) sphere, or an
//    equidistant fisheye. Each eye samples its OWN half through a virtual window; nothing is
//    re-rendered monoscopically.
//  * Stereo 180 / fisheye use the PLANE model: the two source cameras share a horizontal baseline,
//    and two pinhole images of them stay a rectified pair only while both image planes contain the
//    baseline. Pitch rotates about the baseline (fine). Yaw would turn the baseline out of the
//    image plane (vertical disparity, the baseline foreshortened by ~cos(yaw)), so yaw does NOT
//    rotate: the window pans OFF-AXIS across the baseline-parallel plane, clamped to ±panMax.
//  * Stereo 360 is omni-directional stereo (ODS): no single baseline, but a scene point has the
//    same elevation in both eyes. The CYLINDER model makes the row a function of elevation alone
//    (row = tan(elevation)), so rows align at every heading, which wraps freely.
//  * Mono sources use the FREE model: yaw and pitch both rotate.
//
// COORDINATES: camera space is x right, y up, z forward. A window maps the eye viewport's (s, t)
// in [0,1]² (t DOWN) to tangent coordinates (tx, ty) = (x0 + s·sx, y0 + t·sy). Longitude is 0 at the
// eye image's centre column, positive right; latitude positive up. Eye-local uv is [0,1]² over ONE
// eye's rect, v down.

export const VR_PROJECTIONS = Object.freeze(['flat', 'equirect180', 'equirect360', 'fisheye']);
/** Numeric ids the shader uses (VrView.h Projection order). */
export const PROJ_ID = Object.freeze({ flat: 0, equirect180: 1, equirect360: 2, fisheye: 3 });
export const MODEL = Object.freeze({ plane: 0, cylinder: 1, free: 2 });

/** Pan / pitch / zoom bounds (VrView.h Limits). */
export const VR_LIMITS = Object.freeze({ panMaxDeg: 65, pitchMaxDeg: 60, fovMinDeg: 10, fovMaxDeg: 120 });

/**
 * The comfort budget on the Leia SR panel, as a fraction of the WHOLE PANEL's width: crossed
 * (in front of the glass) and uncrossed (behind). A named constant until the runtime reports one.
 */
export const COMFORT_FRONT = 0.0014;
export const COMFORT_BEHIND = 0.0042;

const PI = Math.PI;
export const rad = (d) => (d * PI) / 180;
export const deg = (r) => (r * 180) / PI;
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const wrapDeg = (d) => {
  let x = (d + 180) % 360;
  if (x < 0) x += 360;
  return x - 180;
};

export const isFullSphere = (p) => p === 'equirect360';

/** 'plane' | 'cylinder' | 'free' for a projection and whether the source is a stereo pair. */
export function modelFor(projection, stereo) {
  if (!stereo) return 'free';
  return isFullSphere(projection) ? 'cylinder' : 'plane';
}

/** Each eye's own picture aspect: 2:1 for a 360 equirect, 1:1 for a half sphere / fisheye circle. */
export const eyeAspectOf = (p) => (p === 'equirect360' ? 2 : 1);

/**
 * The window's horizontal FOV that looks life-size: the window's physical width seen from the
 * viewing distance. 40° when either is unknown.
 */
export function lifeSizeHFovDeg(windowWidthM, viewerDistM) {
  if (!(windowWidthM > 0) || !(viewerDistM > 0)) return 40;
  return deg(2 * Math.atan((0.5 * windowWidthM) / viewerDistM));
}

/**
 * Clamp a view `{ yawDeg, pitchDeg, fovDeg }` in place to its limits (VrView.cpp Clamp). `hfovDeg`
 * is the effective horizontal FOV, `aspect` the window's width / height. Returns the view.
 */
export function clampView(v, projection, stereo, hfovDeg, aspect, lim = VR_LIMITS) {
  if (v.fovDeg) v.fovDeg = clamp(v.fovDeg, lim.fovMinDeg, lim.fovMaxDeg);
  if (projection === 'flat') {
    v.yawDeg = 0;
    v.pitchDeg = 0;
    return v;
  }
  const hw = Math.tan(0.5 * rad(clamp(hfovDeg, lim.fovMinDeg, lim.fovMaxDeg)));
  const hh = hw / (aspect > 0 ? aspect : 1);
  const halfV = deg(Math.atan(hh));
  const m = modelFor(projection, stereo);
  // Pitch: within the limit, and the window's top / bottom edge short of the pole.
  const pitchMax = Math.max(0, Math.min(lim.pitchMaxDeg, 89 - halfV));
  v.pitchDeg = clamp(v.pitchDeg, -pitchMax, pitchMax);
  if (m === 'plane') {
    // The off-axis window centre, its outer edge short of ±88° (the plane runs to infinity at 90).
    const edgeMax = Math.tan(rad(88)) - hw;
    const panMax = Math.max(0, Math.min(lim.panMaxDeg, edgeMax > 0 ? deg(Math.atan(edgeMax)) : 0));
    v.yawDeg = clamp(v.yawDeg, -panMax, panMax);
  } else if (isFullSphere(projection)) {
    v.yawDeg = wrapDeg(v.yawDeg);
  } else {
    // Mono 180: the heading keeps the window inside the half sphere.
    const yawMax = Math.max(0, 90 - deg(Math.atan(hw)));
    v.yawDeg = clamp(v.yawDeg, -yawMax, yawMax);
  }
  return v;
}

/**
 * One eye's sampling window (VrView.cpp ComputeWindow). `shiftFrac` = how far the picture moves
 * RIGHT, as a fraction of the eye's width: +shift for the left eye, −shift for the right. A point
 * with disparity d (xLeft − xRight, fraction of the width; + = in front) shows at d + 2·shift. In
 * the VR viewer the shift is a horizontal lens shift of the window — still rectified, and the scene
 * continues past the edge, so there is no de-occlusion strip.
 */
export function computeWindow(projection, stereo, view, hfovDeg, aspect, shiftFrac = 0) {
  const model = modelFor(projection, stereo);
  const hw = Math.tan(0.5 * rad(hfovDeg));
  const hh = hw / (aspect > 0 ? aspect : 1);
  const w = { x0: -hw, y0: hh, sx: 2 * hw, sy: -2 * hh, pitchRad: 0, headingRad: 0, model };
  if (model === 'plane') {
    w.x0 = Math.tan(rad(view.yawDeg || 0)) - hw;
    w.pitchRad = rad(view.pitchDeg || 0);
  } else if (model === 'cylinder') {
    w.headingRad = rad(view.yawDeg || 0);
    w.y0 = Math.tan(rad(view.pitchDeg || 0)) + hh;
  } else {
    w.headingRad = rad(view.yawDeg || 0);
    w.pitchRad = rad(view.pitchDeg || 0);
  }
  w.x0 -= shiftFrac * w.sx; // the picture moves right = the window moves left
  return w;
}

/** World direction (unnormalised) of the ray through tangent coordinates (tx, ty). */
export function rayDir(w, tx, ty) {
  if (w.model === 'cylinder') {
    const a = w.headingRad + Math.atan(tx);
    const e = Math.atan(ty);
    return [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)];
  }
  const cp = Math.cos(w.pitchRad);
  const sp = Math.sin(w.pitchRad);
  const cx = tx;
  const cy = ty * cp + sp;
  const cz = -ty * sp + cp;
  const ch = Math.cos(w.headingRad);
  const sh = Math.sin(w.headingRad);
  return [cx * ch + cz * sh, cy, -cx * sh + cz * ch];
}

/**
 * Eye-local source uv of a direction: `{ u, v, inside }`. `eyeAspect` = the eye rect's pixel
 * width / height (the fisheye image circle is inscribed in its shorter side). `inside` is false
 * where the projection has no picture (behind a 180 source, outside the fisheye circle).
 */
export function dirToLocalUV(projection, d, { fisheyeFovDeg = 180, eyeAspect = 1 } = {}) {
  if (projection === 'fisheye') {
    const len = Math.hypot(d[0], d[1], d[2]);
    const c = clamp(len > 0 ? d[2] / len : 1, -1, 1);
    const th = Math.acos(c);
    const half = 0.5 * rad(fisheyeFovDeg);
    const r = (0.5 * th) / half;
    const rho = Math.hypot(d[0], d[1]);
    const dx = rho > 1e-8 ? d[0] / rho : 0;
    const dy = rho > 1e-8 ? d[1] / rho : 0;
    const kx = eyeAspect > 1 ? 1 / eyeAspect : 1;
    const ky = eyeAspect > 1 ? 1 : eyeAspect;
    return { u: 0.5 + dx * r * kx, v: 0.5 - dy * r * ky, inside: th <= half + 1e-9 };
  }
  const lon = Math.atan2(d[0], d[2]);
  const lat = Math.atan2(d[1], Math.hypot(d[0], d[2]));
  const v = 0.5 - lat / PI;
  if (projection === 'equirect180') return { u: lon / PI + 0.5, v, inside: Math.abs(lon) <= 0.5 * PI + 1e-9 };
  const x = lon / (2 * PI) + 0.5; // equirect360: wraps
  return { u: x - Math.floor(x), v, inside: true };
}

/** The whole per-pixel mapping: eye viewport (s, t) → eye-local source uv. The shader's twin. */
export function sampleUV(w, projection, s, t, opts) {
  return dirToLocalUV(projection, rayDir(w, w.x0 + s * w.sx, w.y0 + t * w.sy), opts);
}

/** The rect one eye samples, in frame uv: SBS / TB halves or the whole frame. */
export function vrEyeRect(layout, secondEye) {
  if (layout === 'sbs') return secondEye ? { x: 0.5, y: 0, w: 0.5, h: 1 } : { x: 0, y: 0, w: 0.5, h: 1 };
  if (layout === 'tb') return secondEye ? { x: 0, y: 0.5, w: 1, h: 0.5 } : { x: 0, y: 0, w: 1, h: 0.5 };
  return { x: 0, y: 0, w: 1, h: 1 };
}

/**
 * The packing a VR frame's aspect implies, each eye's picture having a known aspect (1:1 for 180 /
 * fisheye, 2:1 for 360): nearest in log terms of SBS 2×, mono 1×, TB 0.5×.
 * 360: mono 2:1, TB 1:1, SBS 4:1; 180: SBS 2:1, mono 1:1, TB 1:2.
 */
export function packingFromAspect(projection, frameAspect) {
  if (projection === 'flat' || !(frameAspect > 0)) return 'mono';
  const r = Math.log(frameAspect / eyeAspectOf(projection));
  if (r > Math.log(Math.SQRT2)) return 'sbs';
  if (r < -Math.log(Math.SQRT2)) return 'tb';
  return 'mono';
}

/** True when the frame aspect is within ~15 % of one of the packings above. */
export function aspectPlausible(projection, frameAspect) {
  if (projection === 'flat' || !(frameAspect > 0)) return false;
  const e = eyeAspectOf(projection);
  return [0.5, 1, 2].some((k) => Math.abs(Math.log(frameAspect / (e * k))) < Math.log(1.15));
}

// ── file-name tokens (DeoVR's convention) ─────────────────────────────────────────────────────
//
// DeoVR reads flags from the file name: `_180`, `_360`, `_fisheye` (180°), `_fisheye190`,
// `_mkx200` (200°), `_mkx220` / `_vrca220` (220°), `_rf52` (Canon RF 5.2 mm dual fisheye, 190°),
// stereo `_LR` / `_3dh` / `_SBS` (side by side) and `_TB` / `_3dv` / `_OverUnder`. Case-insensitive,
// any order. The tokens of the FILE name only (not the folder or the query); `vr180` / `vr360` are
// accepted too (the native player's names).

const FISHEYE_TOKENS = Object.freeze({ fisheye: 180, fisheye180: 180, fisheye190: 190, mkx200: 200, mkx220: 220, vrca220: 220, rf52: 190 });
const SBS_TOKENS = new Set(['lr', '3dh', 'sbs']);
const TB_TOKENS = new Set(['tb', '3dv', 'overunder']);

/** The file name of a URL / path / File name, without folders, query, hash or extension. */
export function baseNameOf(name) {
  if (typeof name !== 'string') return '';
  let s = name.split('#')[0].split('?')[0];
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = decodeURIComponent(new URL(s).pathname);
  } catch {
    /* not a URL: a plain path */
  }
  s = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
  const dot = s.lastIndexOf('.');
  return dot > 0 ? s.slice(0, dot) : s;
}

/**
 * Projection and packing from DeoVR file-name flags. Returns
 * `{ projection, fisheyeFovDeg, layout, tokens, camera }` — `projection` null when the name names
 * none, `layout` null when it names no packing ('sbs' / 'tb'), `camera` the fisheye lens token.
 */
export function parseVrFilename(name) {
  const tokens = baseNameOf(name).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let is180 = false;
  let is360 = false;
  let fish = 0;
  let camera = null;
  let layout = null;
  const hit = [];
  for (const t of tokens) {
    if (t === '180' || t === 'vr180') { is180 = true; hit.push(t); }
    else if (t === '360' || t === 'vr360') { is360 = true; hit.push(t); }
    else if (FISHEYE_TOKENS[t]) { fish = FISHEYE_TOKENS[t]; camera = t; hit.push(t); }
    else if (SBS_TOKENS.has(t)) { layout = 'sbs'; hit.push(t); }
    else if (TB_TOKENS.has(t)) { layout = 'tb'; hit.push(t); }
  }
  let projection = null;
  if (fish) projection = 'fisheye';
  else if (is360) projection = 'equirect360';
  else if (is180) projection = 'equirect180';
  return { projection, fisheyeFovDeg: fish || 180, layout, tokens: hit, camera };
}

/**
 * The packing to use for a VR source: an explicit one wins, then the file-name token, then the
 * frame aspect (unknown aspect: SBS, the common VR180 release). `'mono'` is a single picture.
 */
export function resolveVrLayout(projection, { explicit = null, token = null, frameAspect = 0 } = {}) {
  if (explicit === 'sbs' || explicit === 'tb' || explicit === 'mono') return explicit;
  if (token === 'sbs' || token === 'tb') return token;
  if (frameAspect > 0) return packingFromAspect(projection, frameAspect);
  return projection === 'equirect360' ? 'tb' : 'sbs';
}

// ── the comfort fit ─────────────────────────────────────────────────────────────────────────────
//
// A parallel-camera VR video has ZERO disparity at infinity and everything nearer is crossed (in
// front). Shown life-size, its disparity on the panel is the full IPD scale — 0.063 · D / Z metres
// for a point Z away, viewed from D — which on a 34 cm panel is 10–40× the 0.14 % / 0.42 % budget.
// Two levers keep the pair valid (no view synthesis, no eye blending):
//   1. the HIT (horizontal image translation): a lens shift of each eye's window that moves the
//      whole disparity range (d → d + 2·shift) — it cannot compress it;
//   2. the window's FOV: disparity as a fraction of the window is (angular disparity) / (2·tan(hfov/2)),
//      so a wider window scales the whole range down.
// 'fit' widens the window only as far as the measured range needs (never narrower than asked),
// then splits the budgets in proportion with the HIT. 'hit' keeps the FOV and only shifts. When the
// range still does not fit (the FOV hit its limit), the near end goes to the front limit and the
// far end overflows behind — and the result says so (`fits: false`).

/**
 * @param {object} p
 * @param {number} p.near  measured nearest disparity, fraction of the WINDOW width (+ = in front), at shift 0
 * @param {number} p.far   measured farthest disparity (same units)
 * @param {number} p.hfovDeg  the window's FOV the measurement was taken at
 * @param {number} p.requestedFovDeg  the FOV the viewer asked for (life-size default, or their zoom)
 * @param {number} p.windowFrac  the window's width / the panel's width (0..1]
 * @param {'fit'|'hit'|'off'} [p.mode='fit']
 * @param {number} [p.front=COMFORT_FRONT] @param {number} [p.behind=COMFORT_BEHIND]  fractions of the panel width
 * @param {number} [p.fovMaxDeg=VR_LIMITS.fovMaxDeg]
 * @returns {{ shiftFrac:number, fovDeg:number, nearPct:number, farPct:number, fits:boolean, mode:string }}
 *   `nearPct` / `farPct` are the PREDICTED displayed disparities in percent of the panel width
 *   (+ in front, − behind) after the shift and FOV.
 */
export function fitComfort({ near, far, hfovDeg, requestedFovDeg, windowFrac, mode = 'fit', front = COMFORT_FRONT, behind = COMFORT_BEHIND, fovMaxDeg = VR_LIMITS.fovMaxDeg, fovMinDeg = VR_LIMITS.fovMinDeg }) {
  const c = windowFrac > 0 ? Math.min(1, windowFrac) : 1;
  const bF = front / c; // budgets in window fractions
  const bB = behind / c;
  const req = clamp(requestedFovDeg || hfovDeg, fovMinDeg, fovMaxDeg);
  if (near < far) [near, far] = [far, near];
  const pct = (x) => x * c * 100;
  if (mode === 'off' || !Number.isFinite(near) || !Number.isFinite(far)) {
    return { shiftFrac: 0, fovDeg: req, nearPct: pct(near || 0), farPct: pct(far || 0), fits: near <= bF && far >= -bB, mode };
  }
  const hw = Math.tan(0.5 * rad(hfovDeg));
  let hwT = Math.tan(0.5 * rad(req));
  if (mode === 'fit') {
    // Disparity scales as 1 / hw: the hw at which the range exactly fills the budget.
    const need = (hw * (near - far)) / (bF + bB);
    hwT = Math.min(Math.max(hwT, need), Math.tan(0.5 * rad(fovMaxDeg)));
  }
  const k = hw / hwT;
  const n = near * k;
  const f = far * k;
  let twoS;
  let fits;
  if (n - f <= bF + bB + 1e-12) {
    // In proportion: (n + 2s) / bF = −(f + 2s) / bB.
    twoS = -(bB * n + bF * f) / (bF + bB);
    fits = true;
  } else {
    twoS = bF - n; // front first; the far end overflows behind
    fits = false;
  }
  return { shiftFrac: twoS / 2, fovDeg: deg(2 * Math.atan(hwT)), nearPct: pct(n + twoS), farPct: pct(f + twoS), fits, mode };
}

/** The q-quantile (0..1) of a numeric array (linear interpolation); NaN for an empty one. */
export function quantile(values, q) {
  if (!values.length) return NaN;
  const a = [...values].sort((x, y) => x - y);
  const i = clamp(q, 0, 1) * (a.length - 1);
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}

/**
 * The near / far ends of a set of block disparities (input px, xLeft − xRight), as fractions of the
 * eye width `E`: the largest / smallest disparity that at least k blocks agree with (within
 * max(`tol` px, `relTol`·|d|)), k = max(`minK`, `frac` of the blocks). A lone false match (a step
 * edge that matches another step edge, NCC 1.0) never counts, and a small near object still does;
 * of what is left, the ceil(k/2)-th from each end.
 * A percentile was tried and rejected: widening the window shrinks the nearest object's share of the
 * blocks, so a 95th percentile slid off it onto the backdrop and the fit oscillated between two
 * FOVs. Null under `minBlocks`.
 */
export function disparityRange(blocks, E, { minK = 4, frac = 0.01, tol = 1, relTol = 0.1, minBlocks = 8 } = {}) {
  if (!blocks || blocks.length < minBlocks || !(E > 0)) return null;
  const ds = blocks.map((b) => b.d).sort((a, b) => a - b);
  const k = Math.min(ds.length, Math.max(minK, Math.ceil(frac * ds.length)));
  const support = (d) => {
    const t = Math.max(tol, relTol * Math.abs(d));
    let n = 0;
    for (const x of ds) if (Math.abs(x - d) <= t) n++;
    return n;
  };
  // Drop the isolated matches, then take the k-th from each end, so measurement noise inside a
  // cluster does not widen the range either.
  const kept = ds.filter((d) => support(d) >= k);
  const use = kept.length >= minK ? kept : ds;
  const kk = Math.min(use.length, Math.max(1, Math.ceil(k / 2)));
  return { near: use[use.length - kk] / E, far: use[kk - 1] / E, blocks: ds.length };
}

/** A short human label: "VR180", "VR360", "VR180 fisheye 200°", "flat". */
export function projectionLabel(projection, fisheyeFovDeg = 180) {
  if (projection === 'equirect180') return 'VR180';
  if (projection === 'equirect360') return 'VR360';
  if (projection === 'fisheye') return fisheyeFovDeg === 180 ? 'VR180 fisheye' : `fisheye ${fisheyeFovDeg}°`;
  return 'flat';
}
