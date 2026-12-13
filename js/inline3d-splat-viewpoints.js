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
// (include/dxr_view_math.h, include/dxr_view_math.c) is what the native viewers use: pose = slerp
// orientation (shortest arc) + linear position; convergence linear in DIOPTERS (1/d, so it sails
// through infinity); vertical FOV in ANGLE; virtual display height and perspective factor
// log-linear; ipd / parallax linear. `rigTransition` below is that function for two rigs of the
// SAME type. Two deliberate differences, both because this is the web SDK:
//   - no comfort clamp on the output (the SDK's rule is "guidelines, not guardrails": it warns,
//     it never clamps a page's numbers);
//   - no cross-type conversion (the converters need the panel's physical facts; a rig change goes
//     through the flatten-and-crossfade jump instead, which never shows the in-between rig).
// The mid-flight stereo dip (`ipdDip`) is NOT part of dxr_rig_transition; it multiplies on top.

import { aheadOfRest, toRestSpace, rotate } from './inline3d-splat-rig.js';

const DEG = Math.PI / 180;

// ── defaults (none of these was measured on a panel — see the CHANGELOG / PR) ─────────────────

/** The short hop's duration. */
export const VIEW_MOVE_MS = 800;
/** The jump's flatten (and restore) phases, each. */
export const VIEW_FLATTEN_MS = 250;
/** The jump's image crossfade (or dip) between the flatten and the restore. */
export const VIEW_FADE_MS = 400;
/** Stereo depth at the middle of a hop, as a fraction of what it was. */
export const VIEW_MOVE_IPD_FLOOR = 0.4;
/** Above this rotation between two views, 'auto' jumps (flatten → crossfade) instead of flying. */
export const VIEW_AUTO_MOVE_MAX_DEG = 20;
/** The camera rig's comfort cone about the capture pivot (the orbit's 15°). */
export const VIEW_CONE_DEG = 15;
/** setView's `transition` values. */
export const VIEW_SET_TRANSITIONS = Object.freeze(['auto', 'move', 'fade', 'cut']);
/** addSplat's `viewpointJump`: how a big jump looks. */
export const VIEW_JUMP_STYLES = Object.freeze(['crossfade', 'dip']);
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
 * The mid-flight stereo dip: 1 at both ends, `floor` at the middle, zero slope at the ends (so the
 * depth leaves and comes back without a kink). Multiplies the interpolated ipd factor. `u` is the
 * RAW time fraction, not the eased one, so the dip is symmetric in time.
 */
export function ipdDip(u, floor = VIEW_MOVE_IPD_FLOOR) {
  const x = u <= 0 ? 0 : u >= 1 ? 1 : u;
  const s = Math.sin(Math.PI * x);
  return 1 - (1 - floor) * s * s;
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

/**
 * dxr_rig_transition for two rigs of the SAME type (see the header). A rig is
 * `{ type: 'camera', pose, ipdFactor, parallaxFactor, invConvergence, halfTanVfov, m2v }` or
 * `{ type: 'display', pose, virtualDisplayHeight, ipdFactor, parallaxFactor, perspectiveFactor }`,
 * `pose = { position: [x,y,z], orientation: [x,y,z,w] }`. `t` is raw [0, 1]; easing is the
 * caller's. t ≤ 0 returns `from`'s values, t ≥ 1 copies `to`. Throws on mixed types.
 */
export function rigTransition(from, to, t) {
  if (from.type !== to.type) {
    throw new Error('rigTransition: the two rigs must be the same type (a rig change goes through the jump).');
  }
  if (t >= 1) return { ...to, pose: { position: to.pose.position.slice(), orientation: to.pose.orientation.slice() } };
  const tt = t < 0 ? 0 : t;
  const pose = poseSlerp(from.pose, to.pose, tt);
  if (to.type === 'display') {
    return {
      type: 'display',
      pose,
      virtualDisplayHeight: logLerp(from.virtualDisplayHeight, to.virtualDisplayHeight, tt),
      perspectiveFactor: logLerp(from.perspectiveFactor ?? 1, to.perspectiveFactor ?? 1, tt),
      ipdFactor: lerp(from.ipdFactor, to.ipdFactor, tt),
      parallaxFactor: lerp(from.parallaxFactor, to.parallaxFactor, tt),
    };
  }
  return {
    type: 'camera',
    pose,
    invConvergence: lerp(from.invConvergence, to.invConvergence, tt),
    halfTanVfov: htanLerp(from.halfTanVfov, to.halfTanVfov, tt),
    m2v: lerp(from.m2v ?? 1, to.m2v ?? 1, tt),
    ipdFactor: lerp(from.ipdFactor, to.ipdFactor, tt),
    parallaxFactor: lerp(from.parallaxFactor, to.parallaxFactor, tt),
  };
}

// ── the adapter's camera-rig flight, expressed through rigTransition ─────────────────────────

/**
 * A resolved camera rig (the waterfall's result: `rest`, `intrinsics`, `focus`, factors) as a
 * dxr camera rig plus the two things dxr's rig does not carry and the viewer needs: the focus's
 * DIRECTION in the rest camera's frame (an off-axis focus stays off-axis) and the lens's principal
 * point.
 */
export function cameraFlightState(r) {
  const local = toRestSpace(r.rest, r.focus);
  const z = local[2] > 1e-6 ? local[2] : r.convergence > 0 ? r.convergence : 1;
  const K = r.intrinsics;
  return {
    rig: {
      type: 'camera',
      pose: { position: r.rest.position.slice(0, 3), orientation: r.rest.rotation.slice(0, 4) },
      invConvergence: 1 / z,
      halfTanVfov: K.height / (2 * K.fy),
      m2v: 1,
      ipdFactor: r.ipdFactor,
      parallaxFactor: r.parallaxFactor,
    },
    dir: [local[0] / z, local[1] / z],
    hTan: K.width / (2 * K.fx),
    principal: [K.cx / K.width, K.cy / K.height],
    aspect: K.width / K.height,
    K: { ...K },
  };
}

/**
 * One frame of a camera-rig hop at eased time `s`: the rest pose, the lens and the focus point (in
 * model space) the viewer should show, and the factors. Endpoints are exact (s = 1 is `b`).
 */
export function cameraFlightAt(a, b, s) {
  const r = rigTransition(a.rig, b.rig, s);
  const rest = { position: r.pose.position, rotation: r.pose.orientation };
  const d = r.invConvergence > 1e-9 ? 1 / r.invConvergence : 1e9;
  const dir = s >= 1 ? b.dir : [lerp(a.dir[0], b.dir[0], s), lerp(a.dir[1], b.dir[1], s)];
  const p = rotate(rest.rotation, [dir[0] * d, dir[1] * d, d]);
  const focus = [rest.position[0] + p[0], rest.position[1] + p[1], rest.position[2] + p[2]];
  // The lens: vertical extent from dxr's FOV-in-angle lerp, horizontal the same way, principal
  // point linear, in a nominal 1000 px-tall frame (only ratios matter); s = 1 is `b`'s lens exactly.
  let intrinsics;
  if (s >= 1) intrinsics = { ...b.K };
  else {
    const height = 1000;
    const width = height * lerp(a.aspect, b.aspect, s);
    const hTan = htanLerp(a.hTan, b.hTan, s);
    const pr = [lerp(a.principal[0], b.principal[0], s), lerp(a.principal[1], b.principal[1], s)];
    intrinsics = { fx: width / (2 * hTan), fy: height / (2 * r.halfTanVfov), cx: pr[0] * width, cy: pr[1] * height, width, height };
  }
  return { rest, focus, convergence: d, intrinsics, ipdFactor: r.ipdFactor, parallaxFactor: r.parallaxFactor };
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
 * The orbit (pivot) rotation that shows a DISPLAY-rig view: the display rig is subject-centric —
 * the subject turns about its focus in front of a fixed eye — so a view's `rest` orientation
 * becomes the turn that brings the subject round to face the eye the way that camera saw it,
 * RELATIVE to the default view's rest. The default view therefore comes out as the identity, which
 * is what a display rig shows today (it never turned the subject by the block's rest).
 * `rest.position` matters only through the focus (straight ahead of it, when the entry has no
 * focus point); the distance is the framing's, as on every display rig.
 *
 * @returns {number[]} quaternion xyzw for the pivot (R = Rz(roll)·Rx(pitch)·Ry(yaw)).
 */
export function displayViewQuat(viewRest, defaultRest, flipY = true) {
  const qv = captureRotation(viewRest.rotation, flipY);
  const q0 = captureRotation(defaultRest.rotation, flipY);
  return qnorm(qmul(q0, qconj(qv)));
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
 * dropped), the view the file opens on is put FIRST as `{ id: 'default', name: 'Default' }` — the
 * default view always exists, because it is what loading the file shows.
 *
 * @param {Array<object>} parsed
 * @param {{callerRig?: string, camera?: object|null}} o  `camera`: the block the load resolved
 *        the default view from (null for none, or under rig:'display').
 * @returns {Array<object>} internal entries `{ id, name, block, ref, isDefault, transition, thumbnail, rig }`.
 */
export function buildViewList(parsed, { callerRig, camera = null } = {}) {
  if (!parsed || !parsed.length) return [];
  const list = parsed.map((v) => ({
    id: v.id,
    name: v.name,
    ref: !!v.ref,
    isDefault: !!v.ref,
    block: v.ref ? camera : v.block,
    transition: v.transition ?? null,
    thumbnail: v.thumbnail ?? null,
  }));
  if (!list.some((v) => v.isDefault)) {
    const ids = new Set(list.map((v) => v.id));
    let id = 'default';
    while (ids.has(id)) id = `_${id}`;
    list.unshift({ id, name: 'Default', ref: false, isDefault: true, block: camera, transition: null, thumbnail: null, synthesized: true });
  }
  for (const v of list) v.rig = viewRigType(v.block, callerRig);
  return list;
}

/** The frozen public form: `{ id, name, rig, transition, thumbnail, isDefault }` per view. */
export function publicViews(list) {
  return Object.freeze(
    list.map((v) => Object.freeze({ id: v.id, name: v.name, rig: v.rig, transition: v.transition, thumbnail: v.thumbnail, isDefault: v.isDefault })),
  );
}

/**
 * The camera block to run the waterfall on for a NON-default view: the entry itself, with what it
 * left out inherited from the DEFAULT view as resolved — never re-estimated from the cloud (so no
 * view costs a cloud pass):
 *   - no `intrinsics` → the default view's resolved lens (block, caller, estimated or fallback);
 *   - no `focus.point` → straight ahead of the entry's `rest` at the default view's convergence
 *     distance.
 * Returns `{ block, inheritedLens, inheritedFocus }`.
 */
export function viewBlockFor(view, defaultRig) {
  const b = view.block;
  const inheritedLens = !b.intrinsics;
  const inheritedFocus = !b.focus;
  const block = {
    ...b,
    intrinsics: b.intrinsics || defaultRig.intrinsics,
    focus: b.focus || {
      point: aheadOfRest(b.rest, defaultRig.convergence),
      subject_m: null,
      near_m: null,
      far_m: null,
      source: 'view-default-distance',
    },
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

/**
 * Which transition a setView call plays. An explicit 'move' / 'fade' / 'cut' is honoured — except
 * a 'move' between two DIFFERENT rigs, which becomes 'fade' with `warn` set (there is no in-between
 * rig to fly through; see the header). 'auto' takes the target view's advisory `transition` when it
 * has one, else a short hop (same rig, rotation under VIEW_AUTO_MOVE_MAX_DEG) is a 'move' and
 * anything else a 'fade'.
 *
 * @returns {{transition: 'move'|'fade'|'cut', warn: string|null}}
 */
export function pickTransition({ requested = 'auto', advisory = null, fromRig, toRig, angleDeg }) {
  let t = requested;
  if (t === 'auto') t = advisory || (fromRig === toRig && angleDeg < VIEW_AUTO_MOVE_MAX_DEG ? 'move' : 'fade');
  if (t === 'move' && fromRig !== toRig) {
    return { transition: 'fade', warn: `a 'move' between a ${fromRig} rig and a ${toRig} rig plays as 'fade'` };
  }
  return { transition: t, warn: null };
}

/** The UI label: "Fountain · camera · 2 / 3". */
export function viewLabel(view, index, count) {
  return `${view.name} · ${view.rig} · ${index + 1} / ${count}`;
}
