// inline3d-splat-viewpoints.js — named viewpoints in a splat scene (`views` in a `.sog`): the
// list the handle exposes, what each view resolves to, and the transition math between two of them.
//
// EXPERIMENTAL. Internal to `./splat` (PlayCanvas backend). Not covered by the SDK's 1.x semver
// promise — see docs/sdk-stability.md. docs/playcanvas-adapter.md §Viewpoints.
//
// PURE ARITHMETIC, like ./inline3d-splat-rig.js: numbers and arrays in, numbers and arrays out, so
// every rule here is unit-testable without a GPU. The adapter does the one thing that needs the
// engine — applying an interpolated state to the viewer each frame.
//
// THE MOVE IS A PORT, NOT A NEW INTERPOLATOR. displayxr-common's dxr_rig_transition
// (include/dxr_view_math.h ~:283-341, include/dxr_view_math.c) is what the native viewers use, and
// `rigTransition` below is it, line for line: if the two rigs differ in type, `from` is first
// CONVERTED into `to`'s type with the exact converters (dxr_view_rig_display_to_camera /
// _camera_to_display, ported as rigDisplayToCamera / rigCameraToDisplay), then every parameter is
// lerped in that type's space — pose = slerp orientation (shortest arc) + linear position;
// convergence linear in DIOPTERS (1/d, so it sails through infinity); vertical FOV in ANGLE;
// virtual display height and perspective factor log-linear; ipd / parallax linear. One deliberate
// difference, because this is the web SDK: NO comfort clamp on a camera-typed output (the SDK's
// rule is "guidelines, not guardrails": it warns, it never clamps a page's numbers).
// The POSE of a viewpoint move is not that routine's (a straight line between two eyes cuts through
// the subject when they face each other across it): rigPath swings about the focus, the native
// viewer's GsViewRigPath.
// What is NOT part of dxr_rig_transition and sits on top: that path, the easing (smoothstep), the duration
// and the mid-flight stereo dip, both scaled by the size of the move (rigMoveSize).

import { rotate } from './inline3d-splat-rig.js';

const DEG = Math.PI / 180;

// ── defaults (none of these was measured on a panel — see the CHANGELOG / PR) ─────────────────

// The move's timing is the native viewer's (displayxr-demo-gaussiansplat 3dgs_common/gs_viewpoints.h),
// constant for constant, so both viewers pace a step the same way.

/** A short hop's duration (a move of size ≤ 1, rigMoveSize). */
export const VIEW_MOVE_MS = 800;
/** Added per unit of move size past a short hop... */
export const VIEW_MOVE_MS_PER_UNIT = 300;
/** ...up to this, the longest move. */
export const VIEW_MOVE_MAX_MS = 2000;
/** Stereo spread (ipd multiplier) mid-flight for a short hop (size 1)... */
export const VIEW_HOP_IPD_DIP = 0.4;
/** ...and for a big move (size ≥ VIEW_BIG_MOVE_SIZE); linear in between, shallower below size 1. */
export const VIEW_BIG_MOVE_IPD_DIP = 0.15;
export const VIEW_BIG_MOVE_SIZE = 4;
/** One unit of move size: this turn (degrees), this travel (× the scene scale), or one doubling of size. */
export const VIEW_HOP_DEG = 20;
export const VIEW_HOP_TRAVEL = 0.5;
export const VIEW_HOP_SIZE_LOG2 = 1;
/** The camera rig's comfort cone about the capture pivot (the orbit's 15°). */
export const VIEW_CONE_DEG = 15;
/** setView's `transition` values. */
export const VIEW_SET_TRANSITIONS = Object.freeze(['move', 'cut']);
/** addSplat's `viewpoints`. */
export const VIEWPOINT_MODES = Object.freeze(['ui', 'api', false]);

// ── scalar interpolation (dxr_view_math.c: rig_lerpf / rig_loglerpf / rig_htan_lerp) ────────

export const lerp = (a, b, t) => a + (b - a) * t;

/** Multiplicative lerp for strictly positive values; linear otherwise (rig_loglerpf). */
export function logLerp(a, b, t) {
  return a > 0 && b > 0 ? a * Math.pow(b / a, t) : lerp(a, b, t);
}

/** A half-tangent FOV lerped in ANGLE space (rig_htan_lerp). */
export function htanLerp(a, b, t) {
  return Math.tan(lerp(Math.atan(a), Math.atan(b), t));
}

/** Hermite 3t² − 2t³ (common/rig_transition.h Easing::SmoothStep), t clamped to [0, 1]. */
export function smoothstep(t) {
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return x * x * (3 - 2 * x);
}

/**
 * The stereo spread multiplier at raw time fraction `u` of a move (native
 * GsViewTransition::IpdScaleAt): eases from `start` (the spread when the move began — a retarget
 * keeps it continuous) down to `dip` by the middle, then back up to 1, smoothstep on each half.
 */
export function moveIpdScale(u, start, dip) {
  const x = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return x < 0.5 ? lerp(start, dip, smoothstep(2 * x)) : lerp(dip, 1, smoothstep(2 * x - 1));
}

// ── quaternions (xyzw) ─────────────────────────────────────────────────────────────────

export function qmul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
export const qconj = (q) => [-q[0], -q[1], -q[2], q[3]];
function qnorm(q) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return n > 1e-12 ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : [0, 0, 0, 1];
}

/** Shortest-arc slerp — dxr_display3d_pose_slerp's orientation half, line for line. */
export function quatSlerp(q0, q1, t) {
  let b = q1;
  let dot = q0[0] * b[0] + q0[1] * b[1] + q0[2] * b[2] + q0[3] * b[3];
  if (dot < 0) {
    b = [-b[0], -b[1], -b[2], -b[3]];
    dot = -dot;
  }
  let k0;
  let k1;
  if (dot > 0.9995) {
    k0 = 1 - t;
    k1 = t;
  } else {
    const theta = Math.acos(dot);
    const st = Math.sin(theta);
    k0 = Math.sin((1 - t) * theta) / st;
    k1 = Math.sin(t * theta) / st;
  }
  return qnorm([k0 * q0[0] + k1 * b[0], k0 * q0[1] + k1 * b[1], k0 * q0[2] + k1 * b[2], k0 * q0[3] + k1 * b[3]]);
}

/** The rotation between two orientations, in degrees, along the shortest arc. */
export function quatAngleDeg(q0, q1) {
  const a = qnorm(q0);
  const b = qnorm(q1);
  const d = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
  return (2 * Math.acos(d)) / DEG;
}

/** dxr_display3d_pose_slerp: position linear, orientation shortest-arc slerp. */
export function poseSlerp(a, b, t) {
  return {
    position: [lerp(a.position[0], b.position[0], t), lerp(a.position[1], b.position[1], t), lerp(a.position[2], b.position[2], t)],
    orientation: quatSlerp(a.orientation, b.orientation, t),
  };
}

// ── rig equivalence / conversion (dxr_view_math.c, "Rig equivalence / conversion") ─────────
//
// A rig is `{ type: 'camera', pose, ipdFactor, parallaxFactor, invConvergence, halfTanVfov, m2v }`
// or `{ type: 'display', pose, virtualDisplayHeight, ipdFactor, parallaxFactor, perspectiveFactor }`,
// `pose = { position: [x,y,z], orientation: [x,y,z,w] }` — a camera pose looks down its −z, a
// display pose's +z faces the viewer (GL axes). `info = { physicalHeight, nominalDistance }`
// (metres): H and N in dxr's notation. Units of positions / vH / 1/invd are the rig's world units.

function rotv(q, v) {
  return rotate(q, v);
}

/** dxr_view_rig_display_to_camera — always exact (the camera rig is a superset). */
export function rigDisplayToCamera(d, info) {
  const H = info.physicalHeight;
  const N = info.nominalDistance;
  const persp = d.perspectiveFactor ?? 1;
  const es = (persp * d.virtualDisplayHeight) / H; // display eye scale
  const dWorld = es * N;
  const fwd = rotv(d.pose.orientation, [0, 0, dWorld]);
  const p = d.pose.position;
  return {
    type: 'camera',
    pose: { position: [p[0] + fwd[0], p[1] + fwd[1], p[2] + fwd[2]], orientation: d.pose.orientation.slice(0, 4) },
    halfTanVfov: H / (2 * N) / persp,
    m2v: 1,
    ipdFactor: d.ipdFactor * es,
    parallaxFactor: d.parallaxFactor * es,
    invConvergence: 1 / dWorld,
  };
}

/**
 * dxr_view_rig_camera_to_display — exact for ANY convergence (vH carries the convergence distance,
 * ipd / parallax are rescaled by f = m2v·invd·N so the per-eye disparity matches too).
 */
export function rigCameraToDisplay(c, info) {
  const H = info.physicalHeight;
  const N = info.nominalDistance;
  const persp = H / (2 * N) / c.halfTanVfov;
  const m2v = c.m2v ?? 1;
  const f = m2v * c.invConvergence * N;
  const invd = c.invConvergence > 1e-6 ? c.invConvergence : 1e-6; // → 0 = convergence at infinity
  const vH = (2 * c.halfTanVfov) / invd;
  const es = (persp * vH) / H;
  const back = rotv(c.pose.orientation, [0, 0, -es * N]);
  const p = c.pose.position;
  return {
    type: 'display',
    pose: { position: [p[0] + back[0], p[1] + back[1], p[2] + back[2]], orientation: c.pose.orientation.slice(0, 4) },
    virtualDisplayHeight: vH,
    perspectiveFactor: persp,
    ipdFactor: c.ipdFactor * f,
    parallaxFactor: c.parallaxFactor * f,
  };
}

/** A rig in the other parameterization (dxr_rig_toggle); `type` picks which, the rig's own = a copy. */
export function rigAs(r, type, info) {
  if (r.type === type) return { ...r, pose: { position: r.pose.position.slice(0, 3), orientation: r.pose.orientation.slice(0, 4) } };
  return type === 'camera' ? rigDisplayToCamera(r, info) : rigCameraToDisplay(r, info);
}

/**
 * dxr_rig_transition, convert-then-lerp (see the header). The output is `to`'s type; t ≤ 0 is
 * `from` CONVERTED (renders identically to `from`), t ≥ 1 copies `to`. `t` is raw [0, 1]: easing
 * is the caller's. PURE, so a flight can be overtaken from wherever it is: evaluate it, keep that
 * as the next flight's `from`. No comfort clamp (the native one clamps a camera-typed output).
 */
export function rigTransition(from, to, t, info) {
  if (t >= 1) return rigAs(to, to.type, info);
  const tt = t < 0 ? 0 : t;
  const a = rigAs(from, to.type, info);
  const pose = poseSlerp(a.pose, to.pose, tt);
  if (to.type === 'display') {
    return {
      type: 'display',
      pose,
      virtualDisplayHeight: logLerp(a.virtualDisplayHeight, to.virtualDisplayHeight, tt),
      perspectiveFactor: logLerp(a.perspectiveFactor ?? 1, to.perspectiveFactor ?? 1, tt),
      ipdFactor: lerp(a.ipdFactor, to.ipdFactor, tt),
      parallaxFactor: lerp(a.parallaxFactor, to.parallaxFactor, tt),
    };
  }
  return {
    type: 'camera',
    pose,
    invConvergence: lerp(a.invConvergence, to.invConvergence, tt),
    halfTanVfov: htanLerp(a.halfTanVfov, to.halfTanVfov, tt),
    m2v: lerp(a.m2v ?? 1, to.m2v ?? 1, tt),
    ipdFactor: lerp(a.ipdFactor, to.ipdFactor, tt),
    parallaxFactor: lerp(a.parallaxFactor, to.parallaxFactor, tt),
  };
}

// ── the move's path: about the focus (native GsViewRigPath, GsRigFocusFrame) ───────────────

/** Opposite headings within this (radians) turn the + way: counter-clockwise seen from above. */
const PATH_OPPOSITE_EPS = 1e-3;
/** cos(pitch) under this is straight up / down: the heading is the image's, the roll 0. */
const PATH_VERTICAL_EPS = 1e-4;

const quatY = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
const quatX = (a) => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
const quatZ = (a) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];

/** A GL pose's { yaw, pitch, roll } (radians): q = Ry(yaw) · Rx(pitch) · Rz(roll), looking down −z. */
export function pathAngles(q) {
  const n = qnorm(q);
  const f = rotv(n, [0, 0, -1]);
  const pitch = Math.asin(Math.max(-1, Math.min(1, f[1])));
  if (Math.hypot(f[0], f[2]) < PATH_VERTICAL_EPS) {
    const x = rotv(n, [1, 0, 0]);
    return { yaw: Math.atan2(-x[2], x[0]), pitch, roll: 0 };
  }
  const yaw = Math.atan2(-f[0], -f[2]);
  const x = rotv(qmul(qconj(qmul(quatY(yaw), quatX(pitch))), n), [1, 0, 0]);
  return { yaw, pitch, roll: Math.atan2(x[1], x[0]) };
}

/** An angle lerped the short way; the + way when the two are opposite. */
function angleLerp(a, b, t) {
  const turn = 2 * Math.PI;
  let d = (b - a) % turn;
  if (d > Math.PI) d -= turn;
  else if (d <= -Math.PI) d += turn;
  if (d < 0 && d <= -Math.PI + PATH_OPPOSITE_EPS) d += turn;
  return a + d * t;
}

/** Where a rig looks: its focus, orientation and eye-to-focus distance (`dist` not finite = none). */
export function rigFocusFrame(r, info) {
  const q = r.pose.orientation;
  const p = r.pose.position;
  if (r.type === 'display') {
    return { focus: p.slice(0, 3), q, dist: ((r.perspectiveFactor ?? 1) * r.virtualDisplayHeight * info.nominalDistance) / info.physicalHeight };
  }
  const dist = r.invConvergence > 0 ? 1 / r.invConvergence : Infinity;
  const v = rotv(q, [0, 0, -dist]);
  return { focus: [p[0] + v[0], p[1] + v[1], p[2] + v[2]], q, dist };
}

/**
 * The move between two viewpoints: rigTransition for everything that is not the pose, and a pose
 * that keeps looking at the focus. The focus is lerped, the distance to it log-lerped, and yaw,
 * pitch and roll are lerped SEPARATELY, so the horizon stays level where a slerp would roll. Two
 * views of one focus from opposite sides orbit it; two near views with one heading slide. One
 * formula for every move. `t` is eased by the caller. No comfort ceiling mid-flight (native has one).
 */
export function rigPath(from, to, t, info) {
  const out = rigTransition(from, to, t, info);
  if (t <= 0 || t >= 1) return out;
  const a = rigFocusFrame(rigAs(from, to.type, info), info);
  const b = rigFocusFrame(to, info);
  const A = pathAngles(a.q);
  const B = pathAngles(b.q);
  const q = qnorm(qmul(qmul(quatY(angleLerp(A.yaw, B.yaw, t)), quatX(lerp(A.pitch, B.pitch, t))), quatZ(angleLerp(A.roll, B.roll, t))));
  const focus = [0, 1, 2].map((i) => lerp(a.focus[i], b.focus[i], t));
  const dist = logLerp(a.dist, b.dist, t);
  if (to.type === 'display') {
    out.pose = { position: focus, orientation: q };
    out.virtualDisplayHeight = (dist * info.physicalHeight) / (out.perspectiveFactor * info.nominalDistance);
    return out;
  }
  const back = rotv(q, [0, 0, dist]);
  out.pose = { position: [focus[0] + back[0], focus[1] + back[1], focus[2] + back[2]], orientation: q };
  out.invConvergence = 1 / dist;
  return out;
}

/** Every number a rig carries is finite and the ones that must be positive are (else no flight). */
export function rigIsFlyable(r) {
  if (!r || (r.type !== 'camera' && r.type !== 'display')) return false;
  const nums = [...r.pose.position, ...r.pose.orientation, r.ipdFactor, r.parallaxFactor];
  if (r.type === 'camera') nums.push(r.invConvergence, r.halfTanVfov, r.m2v ?? 1);
  else nums.push(r.virtualDisplayHeight, r.perspectiveFactor ?? 1);
  if (!nums.every(Number.isFinite)) return false;
  return r.type === 'camera' ? r.halfTanVfov > 0 && r.invConvergence > 0 : r.virtualDisplayHeight > 0 && (r.perspectiveFactor ?? 1) > 0;
}

/**
 * How big a move is, in hop units (native GsViewMoveSize): `from` converted into `to`'s rig type,
 * then the largest of the turn (÷ VIEW_HOP_DEG), the travel (÷ VIEW_HOP_TRAVEL of the scene scale —
 * the geometric mean of the two virtual display heights, or of the two convergence distances) and
 * the size change (|log2| of the height ratio; of the FOV or convergence ratio for a camera rig).
 * Unbounded; drives the duration and the dip — not part of dxr_rig_transition.
 */
export function rigMoveSize(from, to, info) {
  const a = rigAs(from, to.type, info);
  const b = to;
  const turn = quatAngleDeg(a.pose.orientation, b.pose.orientation) / VIEW_HOP_DEG;
  let scale;
  let sizeLog2;
  if (b.type === 'display') {
    const va = Math.max(1e-6, a.virtualDisplayHeight);
    const vb = Math.max(1e-6, b.virtualDisplayHeight);
    scale = Math.sqrt(va * vb);
    sizeLog2 = Math.abs(Math.log2(vb / va));
  } else {
    const da = a.invConvergence > 1e-6 ? 1 / a.invConvergence : 1e6;
    const db = b.invConvergence > 1e-6 ? 1 / b.invConvergence : 1e6;
    scale = Math.min(1e5, Math.sqrt(da * db));
    const ha = Math.max(1e-6, a.halfTanVfov);
    const hb = Math.max(1e-6, b.halfTanVfov);
    sizeLog2 = Math.max(Math.abs(Math.log2(hb / ha)), Math.abs(Math.log2(db / da)));
  }
  const pa = a.pose.position;
  const pb = b.pose.position;
  const travel = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]) / Math.max(1e-6, scale) / VIEW_HOP_TRAVEL;
  const m = Math.max(turn, travel, sizeLog2 / VIEW_HOP_SIZE_LOG2);
  return Number.isFinite(m) ? Math.max(0, m) : VIEW_BIG_MOVE_SIZE;
}

/** The move's duration (ms) for a size from rigMoveSize: VIEW_MOVE_MS up to size 1, then +VIEW_MOVE_MS_PER_UNIT per unit, capped. */
export function moveDurationMs(size) {
  const extra = Math.max(0, (size || 0) - 1);
  return Math.min(VIEW_MOVE_MAX_MS, VIEW_MOVE_MS + VIEW_MOVE_MS_PER_UNIT * extra);
}

/**
 * The mid-flight spread for a size: VIEW_HOP_IPD_DIP at size 1, VIEW_BIG_MOVE_IPD_DIP from
 * VIEW_BIG_MOVE_SIZE, linear between; below size 1 it shrinks toward 1 (no dip for an identical view).
 */
export function moveIpdDip(size) {
  const m = Math.max(0, size || 0);
  if (m < 1) return lerp(1, VIEW_HOP_IPD_DIP, m);
  return lerp(VIEW_HOP_IPD_DIP, VIEW_BIG_MOVE_IPD_DIP, Math.min(1, (m - 1) / (VIEW_BIG_MOVE_SIZE - 1)));
}

// ── display rig: a view's rest as an orbit orientation ─────────────────────────────────────

/** The half turn about X between OpenCV (+y down, +z forward) and GL camera axes. */
const FLIP_Q = [1, 0, 0, 0];

/** capturePose's rotation (./inline3d-splat-playcanvas.js): a rest rotation as a GL camera in content space. */
function captureRotation(rot, flipY) {
  let q = rot.slice(0, 4);
  if (flipY) q = qmul(FLIP_Q, q);
  return qmul(q, FLIP_Q);
}

/**
 * Where a DISPLAY-rig view puts the orbit — the shared definition both viewers use (native
 * gs_viewpoints' GsDisplayRigPlacement; the alignment note for this slice):
 *   - orbit yaw / pitch = the HEADING of `rest.rotation`, ABSOLUTE in scene space (an entry means
 *     the same view whatever the default view is), roll dropped;
 *   - pivot = rest.position + R(rest.rotation) · focus.point (the block's focus point, model space —
 *     blockFocusModel), which the adapter puts on the glass;
 *   - size from the rest-to-pivot distance |focus.point|: virtual display height = |focus.point| ·
 *     H / N (displayViewHeight), so the virtual eye stands exactly at `rest` — never the viewer's
 *     auto-fit, which frames a whole environment shell from outside it.
 * The pivot is what pivotMatrix's `R` maps the content through, so the camera the view names ends
 * up looking down the display's −z: R = conj(that camera's orientation in content space), and
 * dropping the Z (view-axis) factor of R = Rz·Rx·Ry drops exactly the roll.
 *
 * @returns {{yaw:number, pitch:number}} degrees, the viewer's convention.
 */
export function displayViewHeading(rest, flipY = true) {
  const e = eulerZXYFromQuat(qconj(captureRotation(rest.rotation, flipY)));
  return { yaw: e.yaw, pitch: e.pitch };
}

/**
 * A display-rig view's rest-to-pivot distance |focus.point| (the block's focus point is in its
 * rest camera's frame), or null when it has none. The view's size follows from it: the virtual
 * display height in scene units is `dist · H / N` (displayViewHeight), which puts the display
 * rig's virtual eye exactly at the view's `rest`.
 */
export function viewRestDistance(block) {
  const p = block?.focus?.point;
  const l = Array.isArray(p) ? Math.hypot(p[0], p[1], p[2]) : NaN;
  return l > 1e-9 ? l : null;
}

/** The virtual display height (scene units) that stands the display rig's eye `dist` from the pivot. */
export function displayViewHeight(dist, info) {
  return (dist * info.physicalHeight) / info.nominalDistance;
}

/**
 * The pivot quaternion back as the viewer's yaw / pitch / roll in DEGREES, for
 * R = Rz(roll) · Rx(pitch) · Ry(yaw) (three's 'ZXY', the viewer's pivotQuat). Exact away from
 * pitch = ±90°.
 */
export function eulerZXYFromQuat(q) {
  const [x, y, z, w] = qnorm(q);
  // rotation matrix entries (row, col)
  const m01 = 2 * (x * y - w * z);
  const m11 = 1 - 2 * (x * x + z * z);
  const m20 = 2 * (x * z - w * y);
  const m21 = 2 * (y * z + w * x);
  const m22 = 1 - 2 * (x * x + y * y);
  const pitch = Math.asin(Math.max(-1, Math.min(1, m21)));
  const yaw = Math.atan2(-m20, m22);
  const roll = Math.atan2(-m01, m11);
  return { yaw: yaw / DEG, pitch: pitch / DEG, roll: roll / DEG };
}

/** The viewer's pivotQuat (yaw / pitch / roll in degrees → xyzw), for symmetric tests and flights. */
export function quatFromEulerZXY(yawDeg, pitchDeg, rollDeg = 0) {
  const a = (pitchDeg * DEG) / 2;
  const b = (yawDeg * DEG) / 2;
  let q = qmul([Math.sin(a), 0, 0, Math.cos(a)], [0, Math.sin(b), 0, Math.cos(b)]);
  if (rollDeg) {
    const c = (rollDeg * DEG) / 2;
    q = qmul([0, 0, Math.sin(c), Math.cos(c)], q);
  }
  return q;
}

// ── the list ────────────────────────────────────────────────────────────────────────────

/**
 * Which rig a view is on — resolveRig's order, UNCHANGED: the caller's `rig` option › the block's
 * `rig` › (a block at all ? camera : display). No new default: a view that states no rig is read
 * exactly the way a camera block that states none is.
 */
export function viewRigType(block, callerRig) {
  if (callerRig === 'camera' || callerRig === 'display') return callerRig;
  if (block?.rig === 'camera' || block?.rig === 'display') return block.rig;
  return block ? 'camera' : 'display';
}

/**
 * The parsed `views` (sogViewsFromMeta) as the handle's list. The default view is the `ref`
 * entry; with none (the file has no `ref` entry, or its camera block was refused and the entry
 * dropped), the view the file opens on is put FIRST as `{ id: 'default', name: 'Opening view' }`
 * (`'default-view'` when an entry already uses `'default'`; native's names) — the
 * default view always exists, because it is what loading the file shows.
 *
 * @param {Array<object>} parsed
 * @param {{callerRig?: string, camera?: object|null}} o  `camera`: the block the load resolved
 *        the default view from (null for none, or under rig:'display').
 * @returns {Array<object>} internal entries `{ id, name, block, ref, isDefault, thumbnail, rig }`.
 */
export function buildViewList(parsed, { callerRig, camera = null } = {}) {
  if (!parsed || !parsed.length) return [];
  const list = parsed.map((v) => ({
    id: v.id,
    name: v.name,
    ref: !!v.ref,
    isDefault: !!v.ref,
    block: v.ref ? camera : v.block,
    thumbnail: v.thumbnail ?? null,
  }));
  if (!list.some((v) => v.isDefault)) {
    const ids = new Set(list.map((v) => v.id));
    // native's names (gs_viewpoints): 'default', else 'default-view', else underscores
    let id = ids.has('default') ? 'default-view' : 'default';
    while (ids.has(id)) id = `_${id}`;
    list.unshift({ id, name: 'Opening view', ref: false, isDefault: true, block: camera, thumbnail: null, synthesized: true });
  }
  for (const v of list) v.rig = viewRigType(v.block, callerRig);
  return list;
}

/** The frozen public form: `{ id, name, rig, transition, thumbnail, isDefault }` per view. */
export function publicViews(list) {
  return Object.freeze(
    list.map((v) => Object.freeze({ id: v.id, name: v.name, rig: v.rig, thumbnail: v.thumbnail, isDefault: v.isDefault })),
  );
}

/**
 * The camera block to run the waterfall on for a NON-default view: the entry itself, with what it
 * left out inherited from the DEFAULT view as resolved — never re-estimated from the cloud (so no
 * view costs a cloud pass):
 *   - no `intrinsics` → the default view's resolved lens (block, caller, estimated or fallback);
 *   - no `focus.point` on a CAMERA-rig view → straight ahead of the entry's `rest` at the default
 *     view's convergence distance (`[0, 0, d]`: a block's focus point is in its rest camera's
 *     frame — blockFocusModel).
 *   - no `focus.point` on a DISPLAY-rig view → nothing inherited: the view keeps today's framing
 *     (the fit centre as pivot, the fit size) and takes only the heading of `rest`. Guessing a
 *     distance would size the view from it (native agrees: it zoomed a "Front" view into the subject).
 * Returns `{ block, inheritedLens, inheritedFocus }`.
 */
export function viewBlockFor(view, defaultRig, callerRig = null) {
  const b = view.block;
  const inheritedLens = !b.intrinsics;
  const inheritedFocus = !b.focus && viewRigType(b, callerRig) === 'camera';
  const block = {
    ...b,
    intrinsics: b.intrinsics || defaultRig.intrinsics,
    focus: b.focus || (!inheritedFocus ? null : {
      point: [0, 0, defaultRig.convergence],
      subject_m: null,
      near_m: null,
      far_m: null,
      source: 'view-default-distance',
    }),
  };
  return { block, inheritedLens, inheritedFocus };
}

/**
 * How far a camera-rig view's camera sits from the capture camera, as seen from the capture's
 * pivot (the default view's focus), in degrees. A photo lifted to 3D has no data much past the
 * orbit's ±15°, so a view further out shows holes — the adapter WARNS about it (never refuses).
 * Null when either distance is degenerate.
 */
export function viewConeDeg(viewRest, defaultRig) {
  const p = defaultRig.focus;
  const a = [viewRest.position[0] - p[0], viewRest.position[1] - p[1], viewRest.position[2] - p[2]];
  const c = defaultRig.rest.position;
  const b = [c[0] - p[0], c[1] - p[1], c[2] - p[2]];
  const la = Math.hypot(...a);
  const lb = Math.hypot(...b);
  if (!(la > 1e-9) || !(lb > 1e-9)) return null;
  const d = Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (la * lb)));
  return Math.acos(d) / DEG;
}

/** The UI label: "Fountain · camera · 2 / 3". */
export function viewLabel(view, index, count) {
  return `${view.name} · ${view.rig} · ${index + 1} / ${count}`;
}
