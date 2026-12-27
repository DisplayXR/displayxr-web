// inline3d-depth-prims.js — optional helpers for a page that renders its own scene: where the
// glass goes for one subject, which rig to start on, when the eyes moved, and how deep the surface
// is under a screen point. Re-exported by `./depth` (and, for three.js pages, by `./three`).
//
// GUIDELINES ONLY, like groundPlaneRig(): every function here returns numbers, a descriptor or a
// verdict and applies nothing. Nothing is pushed to a layer, nothing is clamped, nothing renders.
// The page decides what to do with the answer, including ignoring it.
//
// Engine-neutral and dependency-free. Matrices are column-major 16-float arrays (three.js
// `matrixWorld.elements`, PlayCanvas `Mat4.data`, WebGL uniforms). A "surface" is what
// sampleSurfaceByArea() returns: points spread over the subject's surface by AREA, each part in
// its own LOCAL space with its live world matrix, so a moving or turning part needs no resample.
//
// The rules were tuned on real 3D panels and are kept as they were tuned (thresholds included):
//   - the glass for an object sits a third of the way into the subject's range of DISTANCES from
//     the camera (radial, so turning the camera never moves it), the range taken between the 5th
//     and 95th percentile of the surface by area (a thin tail falls outside it); never clamped by
//     the page's clip planes;
//   - the object test is strict: a display rig only for one compact, settled subject that fits
//     the frame, with the camera well outside it and nothing else in the scene but a floor or dome;
//   - an in-scene label sits just in front of the nearest surface in its footprint, one offset for
//     the whole label.

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** Defaults of the glass rule (a third in front, the 5..95 % range by area). */
export const GLASS_DEFAULTS = Object.freeze({ front: 1 / 3, trim: 0.05 });

/** Defaults of the strict object test. */
export const OBJECT_TEST_DEFAULTS = Object.freeze({
  /** The subject's radius about the frame centre is at most this × the frame's half-size there ... */
  fitMax: 1.3,
  /** ... at least this × (a speck is not the point of the page) ... */
  fitMin: 0.08,
  /** ... and the camera stands at least this × that radius from the frame centre. */
  standoff: 1.2,
});

/** Default point budget and triangle cap of sampleSurfaceByArea. */
export const SURFACE_DEFAULTS = Object.freeze({ budget: 12000, maxTris: 24000 });

const v3 = (p) => (Array.isArray(p) || ArrayBuffer.isView(p) ? [+p[0], +p[1], +p[2]] : p && typeof p === 'object' ? [+p.x, +p.y, +p.z] : null);

// The k-th smallest of a[0..n) (quickselect, in place).
export function selectKth(a, n, k) {
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const pv = a[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pv) i++;
      while (a[j] > pv) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return a[k];
  }
  return a[k];
}

const IDENT = Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

function mul4(a, b, o = new Float64Array(16)) {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

/** Inverse of a column-major 4x4 (general). Null when singular. */
export function invert4(m) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  const o = new Float64Array(16);
  o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return o;
}

/** `projection × inverse(world)`: the view-projection of a camera from its two matrices. */
export function viewProjectionOf(projectionMatrix, cameraWorldMatrix) {
  const inv = invert4(cameraWorldMatrix);
  return inv ? mul4(projectionMatrix, inv) : null;
}

// ------------------------------------------------------------------------------------------------
// The surface

/**
 * Spread `budget` points over a set of parts BY AREA, so a big surface gets many points and a thin
 * tail, strap or antenna few. Each candidate is one of
 *   { m, P, I?, stride? }   triangles: P = vertex positions (xyz every `stride` floats, default 3)
 *                           in the part's LOCAL space; I = indices, or null (then every 3 vertices)
 *   { m, min, max }         a LOCAL bounding box, for a part whose vertices cannot be read
 *                           (skinned, instanced, freed after upload): points fill the box
 *   { m, pts, k?, stride? } ready points (a point cloud, splat centres): kept, thinned to the budget
 * m = the part's column-major world matrix (areas are measured in world space; the points stay
 * local, so a part that moves later needs no resample). Pass the LIVE matrix array and later reads
 * follow the part. At most `maxTris` triangles are read per part. A fixed seed: the same parts
 * always give the same points.
 *
 * @param {object[]} cands
 * @param {{budget?:number, maxTris?:number}} [opts]
 * @returns {{pts:Float32Array, k:number, stride:number, m:ArrayLike<number>, name?:string, box?:boolean}[]}
 */
export function sampleSurfaceByArea(cands, { budget = SURFACE_DEFAULTS.budget, maxTris = SURFACE_DEFAULTS.maxTris } = {}) {
  const work = [];
  let total = 0;
  for (const c of cands || []) {
    if (!c) continue;
    const m = c.m || IDENT;
    const e = { src: c, m, area: 0 };
    work.push(e);
    if (c.pts) continue;
    if (!c.P) {
      if (!c.min || !c.max) continue;
      const sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
      const ex = (c.max[0] - c.min[0]) * sx, ey = (c.max[1] - c.min[1]) * sy, ez = (c.max[2] - c.min[2]) * sz;
      e.area = 2 * (ex * ey + ey * ez + ez * ex);
      total += e.area > 0 && Number.isFinite(e.area) ? e.area : 0;
      continue;
    }
    const P = c.P, I = c.I && c.I.length >= 3 ? c.I : null, sp = c.stride || 3, nV = Math.floor(P.length / sp);
    const nTri = Math.floor((I ? I.length : nV) / 3), step = Math.max(1, Math.ceil(nTri / maxTris)), nt = Math.ceil(nTri / step);
    const tri = new Float32Array(nt * 9), cum = new Float64Array(nt);
    let k = 0;
    let acc = 0;
    for (let t = 0; t < nTri; t += step) {
      const i0 = (I ? I[t * 3] : t * 3) * sp, i1 = (I ? I[t * 3 + 1] : t * 3 + 1) * sp, i2 = (I ? I[t * 3 + 2] : t * 3 + 2) * sp;
      if (i0 + 2 >= P.length || i1 + 2 >= P.length || i2 + 2 >= P.length) continue;
      const o9 = k * 9;
      tri[o9] = P[i0]; tri[o9 + 1] = P[i0 + 1]; tri[o9 + 2] = P[i0 + 2];
      tri[o9 + 3] = P[i1]; tri[o9 + 4] = P[i1 + 1]; tri[o9 + 5] = P[i1 + 2];
      tri[o9 + 6] = P[i2]; tri[o9 + 7] = P[i2 + 1]; tri[o9 + 8] = P[i2 + 2];
      const ax = tri[o9 + 3] - tri[o9], ay = tri[o9 + 4] - tri[o9 + 1], az = tri[o9 + 5] - tri[o9 + 2];
      const bx = tri[o9 + 6] - tri[o9], by = tri[o9 + 7] - tri[o9 + 1], bz = tri[o9 + 8] - tri[o9 + 2];
      const e1x = m[0] * ax + m[4] * ay + m[8] * az, e1y = m[1] * ax + m[5] * ay + m[9] * az, e1z = m[2] * ax + m[6] * ay + m[10] * az;
      const e2x = m[0] * bx + m[4] * by + m[8] * bz, e2y = m[1] * bx + m[5] * by + m[9] * bz, e2z = m[2] * bx + m[6] * by + m[10] * bz;
      const area = 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
      acc += area > 0 && Number.isFinite(area) ? area : 0;
      cum[k++] = acc;
    }
    e.tri = tri;
    e.cum = cum;
    e.nt = k;
    e.area = acc * step;
    total += e.area;
  }
  let seed = 0x9e3779b9;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const parts = [];
  for (const e of work) {
    const c = e.src;
    const m = e.m;
    if (c.pts) {
      const st4 = c.stride || 3;
      const k0 = num(c.k) ? c.k : Math.floor(c.pts.length / st4);
      const stepS = Math.max(1, Math.ceil(k0 / budget));
      let pts = c.pts;
      let k = k0;
      if (stepS > 1) {
        k = Math.floor(k0 / stepS);
        pts = new Float32Array(k * st4);
        for (let i = 0; i < k; i++) for (let j = 0; j < st4; j++) pts[i * st4 + j] = c.pts[i * stepS * st4 + j];
      }
      if (k > 0) parts.push({ pts, k, stride: st4, m, name: c.name });
      continue;
    }
    if (!(total > 0) || !(e.area > 0) || !Number.isFinite(e.area)) continue;
    const k = Math.max(8, Math.round((budget * e.area) / total));
    const pts = new Float32Array(k * 3);
    if (!c.P) {
      for (let i = 0; i < k; i++) for (let j = 0; j < 3; j++) pts[i * 3 + j] = c.min[j] + rnd() * (c.max[j] - c.min[j]);
    } else {
      const tri = e.tri, cum = e.cum, nt = e.nt, top = nt ? cum[nt - 1] : 0;
      if (!(top > 0)) continue;
      for (let i = 0; i < k; i++) {
        const r = rnd() * top;
        let lo = 0;
        let hi = nt - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (cum[mid] < r) lo = mid + 1;
          else hi = mid;
        }
        let u = rnd();
        let v = rnd();
        if (u + v > 1) {
          u = 1 - u;
          v = 1 - v;
        }
        const o9 = lo * 9;
        for (let j = 0; j < 3; j++) pts[i * 3 + j] = tri[o9 + j] + u * (tri[o9 + 3 + j] - tri[o9 + j]) + v * (tri[o9 + 6 + j] - tri[o9 + j]);
      }
    }
    parts.push({ pts, k, stride: 3, m, name: c.name, box: !c.P });
  }
  return parts;
}

/** A surface may be the parts array or anything holding one in `.parts` (three's sampleSurface()). */
const partsOf = (s) => (Array.isArray(s) ? s : s && Array.isArray(s.parts) ? s.parts : null);

// ------------------------------------------------------------------------------------------------
// The glass

/**
 * Where the glass goes for ONE subject: the distance from the camera at which a third of the
 * subject's range of distances lies in front, the range taken between the 5th and the 95th
 * percentile of its surface by area.
 *
 * RADIAL, not depth along the view axis: turning the camera in place never moves the glass, and
 * the rule has an answer wherever the camera stands or looks. A thin tail, strap or antenna carries
 * little area, so it falls outside the 5..95 % range and moves nothing. Not clamped by anything
 * (in particular not by the page's near/far planes). Re-read it whenever the camera or the subject
 * moves; it is a fixed function of shape and viewpoint, so it never hunts.
 *
 * @param {object[]|{parts:object[]}} surface  sampleSurfaceByArea()'s parts (or three's sampleSurface()).
 * @param {number[]|{x:number,y:number,z:number}} camera  the camera's WORLD position.
 * @param {{front?:number, trim?:number}} [opts]  the share in front (1/3) and the percentile trim (0.05).
 * @returns {{d:number, lo:number, hi:number, n:number}|null}  null with fewer than 16 points.
 */
export function glassDistance(surface, camera, opts = {}) {
  const parts = partsOf(surface);
  const c = v3(camera);
  if (!parts || !c || !c.every(num)) return null;
  const front = Math.min(0.98, Math.max(0.02, num(opts.front) ? opts.front : GLASS_DEFAULTS.front));
  const trim = Math.min(0.3, Math.max(0, num(opts.trim) ? opts.trim : GLASS_DEFAULTS.trim));
  let total = 0;
  for (const p of parts) total += p.k || 0;
  const z = new Float32Array(total);
  let n = 0;
  const [cx, cy, cz] = c;
  for (const p of parts) {
    const m = p.m || IDENT, q = p.pts, st4 = p.stride || 3;
    for (let i = 0, end = (p.k || 0) * st4; i < end; i += st4) {
      const x = q[i], y = q[i + 1], w = q[i + 2];
      const d = Math.hypot(m[0] * x + m[4] * y + m[8] * w + m[12] - cx, m[1] * x + m[5] * y + m[9] * w + m[13] - cy, m[2] * x + m[6] * y + m[10] * w + m[14] - cz);
      if (Number.isFinite(d)) z[n++] = d;
    }
  }
  if (n < 16) return null;
  const lo = selectKth(z, n, Math.floor(trim * (n - 1)));
  const hi = selectKth(z, n, Math.floor((1 - trim) * (n - 1)));
  return { d: Math.max(lo + front * (hi - lo), 1e-6), lo, hi, n };
}

// ------------------------------------------------------------------------------------------------
// The strict object test

// Is this part STAGE, not subject? (wx, wy, wz, wr): its world bounding sphere; (ex, ey, ez): its
// box extents in any consistent units; F = { px, py, pz (camera), tx, ty, tz (the frame's centre at
// the target distance), Rf (the frame's half-size there) }. 0 = subject; 1 holds the camera (a dome,
// a room, a big floor), 3 a flat part larger than the frame (a floor, a backdrop): the furniture of a
// model viewer, left out; 2 far larger than the frame, 4 wholly off the frame: OTHER GEOMETRY, which
// makes the page more than one object.
function stageKind(wx, wy, wz, wr, ex, ey, ez, F) {
  if (Math.hypot(wx - F.px, wy - F.py, wz - F.pz) <= wr) return 1;
  const big = Math.max(ex, ey, ez), thin = Math.min(ex, ey, ez);
  if (thin < 0.03 * big && wr > 1.5 * F.Rf) return 3;
  if (wr > 4 * F.Rf) return 2;
  return Math.hypot(wx - F.tx, wy - F.ty, wz - F.tz) - wr > 1.5 * F.Rf ? 4 : 0;
}

// A candidate's local box (from its vertices, points or given box) and bounding sphere.
function boundsOf(c) {
  let min = c.min, max = c.max;
  const src = c.P || c.pts;
  if ((!min || !max) && src) {
    const st = c.stride || 3, k = c.pts && num(c.k) ? c.k : Math.floor(src.length / st);
    min = [Infinity, Infinity, Infinity];
    max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < 3; j++) {
        const v = src[i * st + j];
        if (v < min[j]) min[j] = v;
        if (v > max[j]) max[j] = v;
      }
    }
  }
  if (!min || !max || !(max[0] >= min[0])) return null;
  const sph = c.sphere;
  const center = sph && sph.center ? v3(sph.center) : [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = sph && num(sph.radius) ? sph.radius : 0.5 * Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  return { min, max, center, radius };
}

/**
 * Advice for a page's FIRST rig decision: the strict object test. `'display'` only when the page is
 * surely one simple object that is the point of the experience; `'camera'` otherwise. A default for
 * one decision, made once the scene has settled; the page may ignore it, and nothing is applied.
 *
 * All of these must hold for `'display'`:
 *   settled     the scene stopped changing (the caller says so: `settled`, see settleWatch());
 *   at rest     the camera target is not moving (`targetAtRest`: a follow camera, a pan or a
 *               scripted path is not an object page);
 *   compact     the subject's radius about the frame centre (95th percentile of its surface) is
 *               0.08..1.3 × the frame's half-size there, and the camera stands at least 1.2 radii away;
 *   alone       nothing in the scene besides the subject but stage: a part that holds the camera
 *               (a dome, a room) or a flat part larger than the frame (a floor, a backdrop);
 *   no overlay  no page element is pinned to a 3D point over the canvas (`overlay`).
 * A page that fails only "alone" or "no overlay" is `objectLike`: worth keeping on the camera rig
 * with its convergence on the subject's glass distance.
 *
 * @param {object} o
 * @param {object[]} o.parts  the scene's parts, in sampleSurfaceByArea()'s candidate format, each
 *        optionally with `sphere: {center (local), radius (local)}` (else the box's).
 * @param {number[]} [o.cameraMatrix]  the camera's column-major WORLD matrix (looks down −z), or:
 * @param {{position:number[], forward:number[]}} [o.camera]
 * @param {number[]} o.target  the camera target (an orbit's centre), world.
 * @param {number} o.verticalFov  FULL vertical angle, radians.
 * @param {number} [o.aspect=1]  the frame's width / height.
 * @param {boolean} [o.settled=true]  the scene has stopped changing.
 * @param {boolean} [o.targetAtRest=true]
 * @param {boolean|(() => boolean)} [o.overlay=false]  a page element is pinned to a 3D point over the canvas.
 * @param {number} [o.budget=12000]
 * @returns {{rig:'display'|'camera', objectLike:boolean, settled:boolean, why:string, measures:object}}
 */
export function suggestRig(o = {}) {
  const T = OBJECT_TEST_DEFAULTS;
  const measures = { distance: NaN, radius: NaN, frameRadius: NaN, fit: NaN, standoff: NaN, subjectParts: 0, stageParts: 0, other: 0, points: 0 };
  const out = (object, like, why, settled = true) => ({ rig: object ? 'display' : 'camera', objectLike: !!like, settled, why, measures });
  if (o.settled === false) return out(false, false, 'the scene has not settled yet: ask again once it has', false);
  let pos, fwd;
  if (o.cameraMatrix) {
    const cm = o.cameraMatrix, fl = Math.hypot(cm[8], cm[9], cm[10]) || 1;
    pos = [cm[12], cm[13], cm[14]];
    fwd = [-cm[8] / fl, -cm[9] / fl, -cm[10] / fl];
  } else if (o.camera) {
    pos = v3(o.camera.position);
    fwd = v3(o.camera.forward);
    const fl = fwd ? Math.hypot(fwd[0], fwd[1], fwd[2]) : 0;
    if (fl > 0) fwd = fwd.map((x) => x / fl);
  }
  const tgt = v3(o.target);
  const d = pos && tgt ? Math.hypot(tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]) : 0;
  if (!pos || !fwd || !(d > 0) || !num(o.verticalFov)) return out(false, false, 'no camera target to measure from');
  measures.distance = d;
  if (o.targetAtRest === false) return out(false, false, 'the camera target moves (a follow camera, a pan or a scripted path)');
  const tanV = Math.tan(o.verticalFov / 2);
  const F = { px: pos[0], py: pos[1], pz: pos[2], tx: pos[0] + fwd[0] * d, ty: pos[1] + fwd[1] * d, tz: pos[2] + fwd[2] * d, Rf: d * tanV * Math.max(1, num(o.aspect) ? o.aspect : 1) };
  measures.frameRadius = F.Rf;
  const subject = [];
  for (const c of o.parts || []) {
    if (!c) continue;
    const b = boundsOf(c);
    if (!b || !(b.radius > 0) || !Number.isFinite(b.radius)) continue;
    const m = c.m || IDENT;
    const sc = Math.max(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]));
    const [x, y, z] = b.center;
    const sg = stageKind(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14], b.radius * sc, b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2], F);
    if (sg) {
      measures.stageParts++;
      if (sg === 2 || sg === 4) measures.other++;
      continue;
    }
    subject.push(c);
  }
  const set = subject.length ? sampleSurfaceByArea(subject, { budget: num(o.budget) ? o.budget : SURFACE_DEFAULTS.budget }) : [];
  measures.subjectParts = set.length;
  let n = 0;
  for (const p of set) n += p.k;
  measures.points = n;
  if (!n) return out(false, false, 'no subject found in the scene');
  const r = new Float32Array(n);
  let j = 0;
  for (const p of set) {
    const m = p.m, q = p.pts, st4 = p.stride || 3;
    for (let i = 0, end = p.k * st4; i < end; i += st4) {
      const x = m[0] * q[i] + m[4] * q[i + 1] + m[8] * q[i + 2] + m[12] - F.tx;
      const y = m[1] * q[i] + m[5] * q[i + 1] + m[9] * q[i + 2] + m[13] - F.ty;
      const z = m[2] * q[i] + m[6] * q[i + 1] + m[10] * q[i + 2] + m[14] - F.tz;
      r[j++] = Math.hypot(x, y, z);
    }
  }
  const R = selectKth(r, n, Math.min(n - 1, Math.floor(0.95 * (n - 1))));
  const fit = R / F.Rf;
  measures.radius = R;
  measures.fit = fit;
  measures.standoff = d / R;
  if (!(fit <= T.fitMax)) return out(false, false, `the scene is larger than the frame (${fit.toFixed(2)} x)`);
  if (!(fit >= T.fitMin)) return out(false, false, `the subject is a speck in the frame (${fit.toFixed(3)} x)`);
  if (!(d >= T.standoff * R)) return out(false, false, `the camera is too close to, or inside, the subject (${(d / R).toFixed(2)} radii)`);
  if (measures.other > 0) return out(false, true, `${measures.other} other part(s) in the scene besides the subject`);
  const ov = typeof o.overlay === 'function' ? !!o.overlay() : !!o.overlay;
  if (ov) return out(false, true, 'page elements over the canvas follow the 3D scene (hotspots, labels)');
  return out(true, true, `one compact subject, ${fit.toFixed(2)} x the frame, camera ${(d / R).toFixed(1)} radii away, nothing else in the scene`);
}

/**
 * The "settled" and "at rest" inputs of suggestRig(), measured over time: the scene's content key
 * unchanged and the camera target still frame to frame (it moves less than 0.001 × its distance)
 * for `settleMs`. A page that never settles is reported `late` after `maxMs`: decide then (the
 * object test with `targetAtRest` from here fails a target that never rests).
 *
 * @param {{settleMs?:number, maxMs?:number}} [opts]  1000 ms and 8000 ms.
 * @returns {{update(s:{target:number[], distance:number, key?:unknown, now?:number}):{settled:boolean, targetAtRest:boolean, late:boolean}, reset():void}}
 */
export function settleWatch({ settleMs = 1000, maxMs = 8000 } = {}) {
  let t0 = null, tgt = null, tgtAt = 0, key, keyAt = 0;
  return {
    update({ target, distance, key: k, now = typeof performance !== 'undefined' ? performance.now() : Date.now() } = {}) {
      const p = v3(target);
      if (t0 === null) {
        t0 = now;
        tgtAt = now;
        keyAt = now;
        key = k;
      }
      if (!p || !tgt || Math.hypot(p[0] - tgt[0], p[1] - tgt[1], p[2] - tgt[2]) > 0.001 * (num(distance) && distance > 0 ? distance : 1)) tgtAt = now;
      tgt = p;
      if (k !== key) {
        key = k;
        keyAt = now;
      }
      const targetAtRest = now - tgtAt >= settleMs;
      const late = now - t0 >= maxMs;
      return { settled: (targetAtRest && now - keyAt >= settleMs) || late, targetAtRest, late };
    },
    reset() {
      t0 = null;
      tgt = null;
    },
  };
}

// ------------------------------------------------------------------------------------------------
// When the eyes moved

/**
 * For a render-on-demand page: tells you when the located eye pair has moved since the last frame
 * you drew, and once when stereo first arrives (go-live). Feed it every frame's views from
 * `addScene`'s `onFrame`; it never renders, never skips a frame and never touches the layer.
 *
 * Moved = the two eyes' projections changed by more than `threshold` (summed |Δ| of the shear and
 * scale terms, entries 0, 5, 8 and 9, over both eyes; 2e-4 by default) or an eye's position moved by
 * more than `positionThreshold` × the distance between the eyes (0.01). A head move changes the
 * off-axis projections, so the first catches tracking; the second catches a rig the page moved.
 *
 * `check(views)` returns true (and calls `cb(views)`) when the page should draw a new picture. The
 * pair checked against is the one at the last `true`, or at your last `drawn(views)`: call that
 * when you draw for your own reasons (the scene changed), so the next check compares with what is
 * on screen. A short view list (fewer than two views) returns false and changes nothing.
 *
 * @param {((views:ArrayLike<any>) => void)|null} [cb]
 * @param {{threshold?:number, positionThreshold?:number}} [opts]
 * @returns {{check(views:ArrayLike<any>|null|undefined):boolean, drawn(views?:ArrayLike<any>):void, reset():void, readonly live:boolean}}
 */
export function onEyesMoved(cb, { threshold = 2e-4, positionThreshold = 0.01 } = {}) {
  const ref = new Float64Array(2 * 7);
  let have = false;
  const cur = new Float64Array(2 * 7);
  let lastViews = null;
  const read = (views, o) => {
    for (let i = 0; i < 2; i++) {
      const v = views[i];
      const p = v.projectionMatrix, t = v.transform && v.transform.matrix ? v.transform.matrix : v.transform;
      o[i * 7] = p[0]; o[i * 7 + 1] = p[5]; o[i * 7 + 2] = p[8]; o[i * 7 + 3] = p[9];
      o[i * 7 + 4] = t[12]; o[i * 7 + 5] = t[13]; o[i * 7 + 6] = t[14];
    }
  };
  const usable = (views) => !!views && views.length >= 2 && views[0] && views[1] && views[0].projectionMatrix && views[1].projectionMatrix;
  const api = {
    check(views) {
      if (!usable(views)) return false;
      read(views, cur);
      let moved = !have;
      if (!moved) {
        let s = 0;
        for (let i = 0; i < 2; i++) for (let j = 0; j < 4; j++) s += Math.abs(cur[i * 7 + j] - ref[i * 7 + j]);
        const sep = Math.hypot(cur[4] - cur[11], cur[5] - cur[12], cur[6] - cur[13]);
        let dp = 0;
        for (let i = 0; i < 2; i++) dp = Math.max(dp, Math.hypot(cur[i * 7 + 4] - ref[i * 7 + 4], cur[i * 7 + 5] - ref[i * 7 + 5], cur[i * 7 + 6] - ref[i * 7 + 6]));
        moved = s > threshold || (sep > 0 ? dp > positionThreshold * sep : dp > 0);
      }
      if (!moved) return false;
      ref.set(cur);
      have = true;
      lastViews = views;
      if (typeof cb === 'function') cb(views);
      return true;
    },
    drawn(views) {
      const v = views || lastViews;
      if (!usable(v)) return;
      read(v, ref);
      have = true;
    },
    reset() {
      have = false;
      lastViews = null;
    },
    get live() {
      return have;
    },
  };
  return api;
}

// ------------------------------------------------------------------------------------------------
// The surface under a screen point, and in-scene labels

// World point of sample i of part p, written into w.
function ptWorld(p, i, w) {
  const m = p.m || IDENT, q = p.pts, s = (p.stride || 3) * i;
  const x = q[s], y = q[s + 1], z = q[s + 2];
  w[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
  w[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  w[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  return w;
}

/**
 * The nearest surface under a screen point: the sampled surface points (not bounding-box parts)
 * whose projection falls within `radius` (NDC, the arrow footprint of the 3D cursor: 0.05) of
 * (u, v), and of those the nearest — by disparity when `eyes` are given (the one most in front of
 * the glass), else by depth from the camera.
 *
 * Cost: one 4×4 transform per sampled point per call (12 000 by default, well under a millisecond),
 * no GPU work and no readback. Its precision is the sampling's: a feature smaller than the point
 * spacing can be missed. Not for HTML over the canvas: HTML has no depth.
 *
 * @param {object[]|{parts:object[]}} surface
 * @param {object} o
 * @param {number} o.u  element-normalised x, 0 at the left.
 * @param {number} o.v  element-normalised y, 0 at the TOP.
 * @param {ArrayLike<number>} [o.viewProjection]  the page camera's projection × view (the footprint
 *        is tested here; else in eyes[0]).
 * @param {ArrayLike<number>[]} [o.eyes]  [left, right] eye view-projections: adds `disparity`.
 * @param {number[]} [o.cameraPosition]  adds `distance` (radial, world units).
 * @param {number} [o.radius=0.05]  footprint radius, NDC (x scaled by `aspect`).
 * @param {number} [o.aspect=1]  the canvas's width / height.
 * @returns {{point:number[], depth:number, distance:number|null, disparity:number|null, count:number}|null}
 *   `depth` = view depth (clip w) from the camera; `disparity` = (x_right − x_left) / 2 in NDC, i.e.
 *   a share of one eye's width, < 0 in front of the glass (× the canvas's device-px width = the
 *   `disparityPx` the 3D cursor takes); null when nothing is under the point.
 */
export function depthUnder(surface, o = {}) {
  const parts = partsOf(surface);
  const VP = o.viewProjection || (o.eyes && o.eyes[0]);
  if (!parts || !VP || !num(o.u) || !num(o.v)) return null;
  const L = o.eyes && o.eyes[0], R = o.eyes && o.eyes[1];
  const nx = 2 * o.u - 1, ny = 1 - 2 * o.v, asp = num(o.aspect) && o.aspect > 0 ? o.aspect : 1;
  const r = num(o.radius) ? o.radius : 0.05, r2 = r * r;
  const w = [0, 0, 0];
  let best = Infinity, bestP = null, bestW = 0, bestD = null, count = 0;
  for (const p of parts) {
    if (p.box) continue;
    for (let i = 0; i < (p.k || 0); i++) {
      const [x, y, z] = ptWorld(p, i, w);
      const cw = VP[3] * x + VP[7] * y + VP[11] * z + VP[15];
      if (!(cw > 1e-9)) continue;
      const dx = ((VP[0] * x + VP[4] * y + VP[8] * z + VP[12]) / cw - nx) * asp;
      if (dx * dx > r2) continue;
      const dy = (VP[1] * x + VP[5] * y + VP[9] * z + VP[13]) / cw - ny;
      if (dx * dx + dy * dy > r2) continue;
      let key = cw, disp = null;
      if (L && R) {
        const wl = L[3] * x + L[7] * y + L[11] * z + L[15], wr = R[3] * x + R[7] * y + R[11] * z + R[15];
        if (!(wl > 1e-9) || !(wr > 1e-9)) continue;
        disp = 0.5 * ((R[0] * x + R[4] * y + R[8] * z + R[12]) / wr - (L[0] * x + L[4] * y + L[8] * z + L[12]) / wl);
        key = disp;
      }
      count++;
      if (key < best) {
        best = key;
        bestP = [x, y, z];
        bestW = cw;
        bestD = disp;
      }
    }
  }
  if (!bestP) return null;
  const c = v3(o.cameraPosition);
  return { point: bestP, depth: bestW, distance: c ? Math.hypot(bestP[0] - c[0], bestP[1] - c[1], bestP[2] - c[2]) : null, disparity: bestD, count };
}

/** Defaults of placeLabel's footprint (NDC) and lift. */
export const LABEL_DEFAULTS = Object.freeze({ halfWidth: 1 / 16, below: 0.14, above: 0.03, margin: 0.03, softX: 12, softY: 8 });

/**
 * Where to put an IN-SCENE label (a billboard, a sprite, a text mesh) so it sits just in front of
 * the nearest surface it stands over, instead of inside or behind it.
 *
 * The label stays on the ray from the camera through its anchor (so it does not move on screen) and
 * is brought nearer only: to the nearest surface in its footprint, minus a small lift (`margin`, 3 %
 * of that depth). The footprint, in NDC: `halfWidth` to each side of the anchor, `below` under it
 * (what a label names stands under it) and `above` over it; a sample outside it counts as farther
 * the further out it lies (`softX`, `softY` of nearness per NDC unit), so a surface sliding into the
 * footprint raises the label gradually. One offset for the whole label, a fixed function of the
 * scene and the camera: still scene, still label.
 *
 * HTML over the canvas cannot be given a depth (it is composited on the glass); this is for labels
 * drawn in the scene.
 *
 * @param {object[]|{parts:object[]}} surface
 * @param {object} o
 * @param {number[]} o.anchor  the point the label names, world.
 * @param {ArrayLike<number>} o.viewProjection  the page camera's projection × view.
 * @param {number[]} o.cameraPosition  the page camera's world position.
 * @param {number} [o.halfWidth=1/16] [o.below=0.14] [o.above=0.03] [o.margin=0.03] [o.softX=12] [o.softY=8]
 * @returns {{position:number[], scale:number, depth:number, anchorDepth:number, lifted:boolean}|null}
 *   `position` on the camera→anchor ray; `scale` = depth / anchorDepth (multiply the label's size by
 *   it to keep its size on screen); depths are view depths (clip w). Null on bad input.
 */
export function placeLabel(surface, o = {}) {
  const parts = partsOf(surface) || [];
  const VP = o.viewProjection, a = v3(o.anchor), c = v3(o.cameraPosition);
  if (!VP || !a || !c) return null;
  const D = LABEL_DEFAULTS;
  const hw = num(o.halfWidth) ? o.halfWidth : D.halfWidth, below = num(o.below) ? o.below : D.below, above = num(o.above) ? o.above : D.above;
  const margin = num(o.margin) ? o.margin : D.margin, softX = num(o.softX) ? o.softX : D.softX, softY = num(o.softY) ? o.softY : D.softY;
  const aw = VP[3] * a[0] + VP[7] * a[1] + VP[11] * a[2] + VP[15];
  if (!(aw > 1e-9)) return null;
  const ax = (VP[0] * a[0] + VP[4] * a[1] + VP[8] * a[2] + VP[12]) / aw, ay = (VP[1] * a[0] + VP[5] * a[1] + VP[9] * a[2] + VP[13]) / aw;
  // Nearness n = 1 − C / (w (1 − margin)) with C = the anchor's depth: < 0 nearer than the anchor.
  let v = Infinity;
  const w = [0, 0, 0];
  for (const p of parts) {
    if (p.box) continue;
    for (let i = 0; i < (p.k || 0); i++) {
      const [x, y, z] = ptWorld(p, i, w);
      const cw = VP[3] * x + VP[7] * y + VP[11] * z + VP[15];
      if (!(cw > 1e-9)) continue;
      const sx = (VP[0] * x + VP[4] * y + VP[8] * z + VP[12]) / cw, sy = (VP[1] * x + VP[5] * y + VP[9] * z + VP[13]) / cw;
      if (sx < -1.05 || sx > 1.05 || sy < -1.05 || sy > 1.05) continue;
      const dx = Math.abs(sx - ax) - hw, dy = ay - sy;
      const pen = softX * (dx > 0 ? dx : 0) + softY * (dy >= 0 ? (dy > below ? dy - below : 0) : -dy > above ? -dy - above : 0);
      const n = 1 - aw / (cw * (1 - margin)) + pen;
      if (n < v) v = n;
    }
  }
  let depth = aw;
  if (v < 0 && 1 - v > 0) depth = aw / (1 - v);
  const s = depth / aw;
  return { position: [c[0] + (a[0] - c[0]) * s, c[1] + (a[1] - c[1]) * s, c[2] + (a[2] - c[2]) * s], scale: s, depth, anchorDepth: aw, lifted: s < 1 };
}

// ------------------------------------------------------------------------------------------------
// The rig morph

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * A rig in canonical CAMERA form: { z, tanV, invd, e, q }. z = the camera's position along its own
 * axis in the space the rigs are posed in (+ = back), tanV = tan(vertical fov / 2), invd = the
 * convergence in diopters, e = ipdFactor × metersToVirtual, q = parallaxFactor × metersToVirtual.
 *
 * With H the canvas's physical height and N the nominal viewer distance, a display rig {position z,
 * virtualDisplayHeight vH, perspectiveFactor p, ipd, parallax} IS the camera rig
 * tan(vfov/2) = (H / 2N) / p, convergence D = es N (es = p vH / H), placed D behind the portal,
 * metersToVirtual 1, ipd and parallax × es: the same eyes and frusta for every viewer position.
 */
export function rigCameraForm(rig, info) {
  if (!rig) return null;
  const pz = rig.position && num(rig.position.z) ? rig.position.z : 0;
  if (rig.type === 'display') {
    if (!info || !(info.H > 0) || !(info.N > 0)) return null;
    const p = rig.perspectiveFactor > 0 ? rig.perspectiveFactor : 1;
    const vH = num(rig.virtualDisplayHeight) ? rig.virtualDisplayHeight : 0.24;
    const es = (p * vH) / info.H;
    const ipd = num(rig.ipdFactor) ? rig.ipdFactor : 1, par = num(rig.parallaxFactor) ? rig.parallaxFactor : 1;
    return { z: pz + es * info.N, tanV: info.H / (2 * info.N) / p, invd: 1 / (es * info.N), e: ipd * es, q: par * es };
  }
  const m = rig.metersToVirtual > 0 ? rig.metersToVirtual : 1;
  const ipd = num(rig.ipdFactor) ? rig.ipdFactor : 1, par = num(rig.parallaxFactor) ? rig.parallaxFactor : 1;
  return { z: pz, tanV: Math.tan((num(rig.verticalFov) ? rig.verticalFov : (50 * Math.PI) / 180) / 2), invd: +rig.convergenceDiopters || 0, e: ipd * m, q: par * m };
}

// Two rigs in camera form, a fraction u of the way from a to b: a DOLLY ZOOM. The field of view
// moves in angle and the camera position follows it, so the plane both rigs frame alike keeps its
// size (moving the two independently shrank the subject by a fifth mid-way and brought it back);
// the convergence plane moves in diopters as seen from the space's origin (the page camera).
function blendForm(a, b, u) {
  const lerp = (x, y) => x + (y - x) * u;
  const c = { z: lerp(a.z, b.z), tanV: Math.tan(lerp(Math.atan(a.tanV), Math.atan(b.tanV))), invd: lerp(a.invd, b.invd), e: lerp(a.e, b.e), q: lerp(a.q, b.q) };
  const dt = a.tanV - b.tanV, xs = Math.abs(dt) > 1e-9 ? (b.z * b.tanV - a.z * a.tanV) / dt : NaN;
  c.plane = Number.isFinite(xs) && xs > 0 ? xs : null;
  if (c.plane !== null && c.tanV > 1e-9) c.z = ((xs + a.z) * a.tanV) / c.tanV - xs;
  const pa = a.invd > 0 ? 1 / a.invd - a.z : 0, pb = b.invd > 0 ? 1 / b.invd - b.z : 0;
  if (pa > 0 && pb > 0) {
    const pc = 1 / lerp(1 / pa, 1 / pb);
    if (pc + c.z > 1e-9) c.invd = 1 / (pc + c.z);
  }
  return c;
}

// A camera form as a camera-rig descriptor. The scale m goes in metersToVirtual so both factors
// stay in [0, 1].
function declareForm(c, out) {
  const r = out || {};
  const m = Math.max(c.e, c.q, 1e-9);
  r.type = 'camera';
  r.position = { x: 0, y: 0, z: c.z };
  r.orientation = { x: 0, y: 0, z: 0, w: 1 };
  r.verticalFov = 2 * Math.atan(c.tanV);
  r.convergenceDiopters = c.invd;
  r.metersToVirtual = m;
  r.ipdFactor = clamp01(c.e / m);
  r.parallaxFactor = clamp01(c.q / m);
  return r;
}

/**
 * The FLAT page camera as a rig: both eyes on the page camera, its own field of view, converged on
 * the glass distance. The end point of a "2D" switch on a display rig, so that 2D is the page's own
 * picture and not the portal seen from the nominal viewer (rigTransition(displayRig, pageCameraRig(…))).
 *
 * @param {{verticalFov:number, distance:number}} o  the page camera's FULL vertical fov (radians) and
 *        the distance to keep on the glass (the glass distance, or the target distance).
 */
export function pageCameraRig({ verticalFov, distance } = {}) {
  return {
    type: 'camera',
    position: { x: 0, y: 0, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    verticalFov,
    convergenceDiopters: distance > 0 ? 1 / distance : 0,
    metersToVirtual: 1,
    ipdFactor: 0,
    parallaxFactor: 0,
  };
}

/**
 * A morph between two rigs with no flat phase: both are written in camera form and interpolated as
 * a dolly zoom, so the plane both rigs frame alike keeps its size on screen, the eye scale moves
 * linearly and the convergence in diopters; smoothstep timing. A stepper: call `step()` once a frame
 * and push what it returns with `handle.setViewRig()`. It never touches the handle.
 *
 * Both rigs are posed in ONE space with the same orientation, differing along that space's z (the
 * page camera's space of the attach pattern: orbitDisplayRig(), pageCameraRig(),
 * `cameraRigFromCamera(THREE, cam, { attach: true })`). Their x/y position is not morphed.
 *
 * A display rig needs the panel: `info.H` (the canvas's physical height, metres:
 * `displayMetrics().canvasSizeM[1]`) and `info.N` (the nominal viewer distance). Without them, or
 * with `ms <= 0`, it is a plain switch: `mode: 'switch'` with the reason in `why`.
 *
 * @param {object} from  the rig showing now (mid-morph: the last step's rig).
 * @param {object} to  the rig to end on (returned as-is at the end).
 * @param {number} [ms=700]
 * @param {{info?:{H:number,N:number}, now?:number}} [opts]
 * @returns {{mode:'morph'|'switch', why:string|null, step(now?:number):{rig:object, u:number, done:boolean, plane:number|null}}}
 */
export function rigTransition(from, to, ms = 700, opts = {}) {
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const info = opts.info || null;
  const a = rigCameraForm(from, info), b = rigCameraForm(to, info);
  let why = null;
  if (!from || !to) why = 'no rig to morph from';
  else if (!(ms > 0)) why = 'a zero-length transition';
  else if (!a || !b) why = 'the panel size or the nominal viewer is unknown: a plain switch';
  const mode = why ? 'switch' : 'morph';
  const t0 = num(opts.now) ? opts.now : clock();
  const rig = {};
  return {
    mode,
    why,
    step(now = clock()) {
      if (mode === 'switch') return { rig: to, u: 1, done: true, plane: null };
      const u0 = clamp01((now - t0) / ms);
      if (u0 >= 1) return { rig: to, u: 1, done: true, plane: null };
      const u = u0 * u0 * (3 - 2 * u0);
      const c = blendForm(a, b, u);
      return { rig: declareForm(c, rig), u, done: false, plane: c.plane };
    },
  };
}
