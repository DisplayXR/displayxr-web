// inline3d-splat-playcanvas.js — `addSplat(…, { engine: 'playcanvas' })`: the same splat window,
// rendered by the PlayCanvas engine instead of three + Spark.
//
// EXPERIMENTAL. Internal to `./splat`, which imports this module DYNAMICALLY and only when a
// caller asks for `engine: 'playcanvas'` — so a page that never asks never resolves
// `playcanvas`. Not covered by the SDK's 1.x semver promise; see docs/sdk-stability.md and
// docs/playcanvas-adapter.md (what differs from the Spark path, and why).
//
// WHAT IS THE SAME. The handle surface (`ready`, `remove`, `exclude/unexclude`, `setPose`,
// `resetPose`, `setFocus`, `getFocus`, `onFocusChange`, `pick`, `rig`, `camera`, `frame`, `perf`,
// `viewer`, `mesh`), the rig/lens/focus WATERFALL (./inline3d-splat-rig.js, shared verbatim), the
// `.sog` camera block (./inline3d-sog.js), the pose model (yaw/pitch/zoom/depth/focus, eased the
// same way, with the same constants), the auto-fit arithmetic, the mono fallback's cameras, the
// buffer-shape rule (double-width in 3D, 1:1 in mono) and the validate-before-clear +
// last-good-replay rule (web#12). The views still come from the runtime; nothing here builds an
// off-axis projection for the 3D path.
//
// WHAT IS NOT. The subject does not move — the EYES do. SceneViewer rotates and scales the
// content under a fixed camera; here the splat entity never moves and the camera's parent carries
// the INVERSE of that same pivot transform. `RenderView.updateTransforms` multiplies the camera's
// parent world transform into every view, so the runtime's display-space eye poses are
// re-expressed in content space for free, and the engine never re-bakes its work buffer for a
// moving placement. The picture is identical: view × model is the same product either way.
//
// ENGINE SHAPE (one set per tile, same as one WebGLRenderer per tile on the Spark path):
//   AppBase (no XrManager, no mouse/keyboard/touch) on our own WebGL2 device
//   └── root
//       ├── splat   gsplat component, 180° about X (the OpenCV → GL flip)
//       └── rig     ← inverse(pivot), written by THIS module's tick and nothing else
//           └── eye camera, ONE CameraComponent with N `RenderView`s (the engine's own WebXR
//               stereo path, driven without WebXR) — one gsplat manager, one sort, one work
//               buffer for all views.

import {
  resolveRig,
  planeDistance,
  sampleCloudRestSpace,
  rigNeedsCloud,
  sampleCloudCentres,
  centresVisitor,
  RIG_SAMPLE_CAP,
  RIG_MIN_OPACITY,
  FRAME_SAMPLE_CAP,
} from './inline3d-splat-rig.js';
import { readSogMeta, sogCameraFromMeta, sogEngineNote, sogViewsFromMeta } from './inline3d-sog.js';
import {
  buildViewList,
  publicViews,
  viewBlockFor,
  viewConeDeg,
  viewLabel,
  displayViewHeading,
  viewRestDistance,
  displayViewHeight,
  eulerZXYFromQuat,
  qconj,
  rigTransition,
  rigDisplayToCamera,
  rigIsFlyable,
  rigMoveSize,
  moveDurationMs,
  moveIpdDip,
  smoothstep,
  moveIpdScale,
  lerp,
  VIEW_CONE_DEG,
  VIEW_SET_TRANSITIONS,
  VIEWPOINT_MODES,
} from './inline3d-splat-viewpoints.js';
import {
  playcanvasPerfSettings,
  patchPlayCanvasQuadExtent,
  tileSplatBudget,
  budgetPerManager,
} from './inline3d-splat-perf.js';
import { pageQuality, resolveAutoQuality } from './inline3d-auto-quality.js';
import { boundsFromPositions, boundsFromPositionsAsync } from './inline3d-viewer.js';
import { cameraRigFromPose, displayRig } from './inline3d-three.js';
import { displayMetricsFrom } from './inline3d-display-metrics.js';
import {
  SplatEffects,
  ENVELOPE_MAX_RECTS,
  EFFECTS,
  EASINGS,
  resolveRevealOption,
  resolveEffectOptions,
  validateEffectCall,
  PARTICLE_TRANSITIONS,
  PARTICLE_TRANSITION_OPTIONS,
  particleSpan,
  SEQUENCE_REVEALS,
  SEQUENCE_TRANSITIONS,
  emptyAtZero,
  sequenceSpans,
} from './inline3d-splat-effects.js';
import { LiveOutgoing, resolveOutgoingOption, defaultOutgoing, yieldIdle } from './inline3d-splat-live.js';
import { GlassFollower } from './inline3d-model-frame.js';
import { viewerEaseFor, frameTrackingState } from './inline3d-viewer-ease.js';
import { VideoPlane, validateSetVideo, PAGE_VIDEO_ERROR, eyeSplit, EYE_SPLIT_UNIFORM, makeSbsMaterial } from './inline3d-splat-video.js';
import { LayerRigCameras, validateLayerRig, validateLayerRigOptions, DEFAULT_VIEWER_DISTANCE_M } from './inline3d-splat-layer-rig.js';
import { RigTracker, remapViews, nodePose, sameRig, cameraPortal } from './inline3d-splat-rig-map.js';
import { resolveDiag, DiagRecorder, startDiagLoop, registerDiag, watchContent, DIAG_SWITCHES } from './inline3d-splat-diag.js';
import {
  glBufferLimits,
  probeBufferLimits,
  clampEyeBuffer,
  clampWarning,
  bufferScale,
  mismatchWarning,
} from './inline3d-buffer-limit.js';
import {
  clamp,
  finite,
  now,
  toArray3,
  canvasNdc,
  bindFocusGestures,
  DEFAULT_DEPTH_LIMIT,
  IDLE_DELAY_MS,
  FOCUS_EASE,
  DAMP_BASE,
  MAX_DT_S,
  PITCH_LIMIT,
  ORBIT_MAX_DEG,
  ORBIT_TAU_DRAG_S,
  ORBIT_TAU_REST_S,
  DRAG_DEG_PER_TILE,
  WHEEL_LINE_PX,
  WHEEL_PAGE_PX,
  WHEEL_MAX_PX,
  ZOOM_PER_PX,
  ZOOM_WHEEL_IDLE_MS,
  ZOOM_RELAX_MIN_RATE,
  resolveZoomOption,
  MONO_FOV,
  MONO_NEAR,
  MONO_FAR,
  CAPTURE_FAR,
  captureWindow,
  captureVerticalFovDeg,
  engineFormatFor,
  pathOf,
  streamedBytesError,
  resolveControls,
  normalizeCameraPose,
  coverageExponent,
  declareViewRig,
  parseClearColor,
  validateConvergence,
  validateSetStereo,
  stereoScalarOf,
  attachComfortDepth,
  resolveDepthOption,
  framedSubjectBounds,
} from './inline3d-splat-shared.js';
import { resolveCursorOption } from './inline3d-cursor-option.js';
import { installShaderCacheRelease } from './inline3d-pc-shader-cache.js';
import { installAutoProgramRelease } from './inline3d-pc-auto-release.js';
import { releaseEntity as releaseEntityIn } from './inline3d-pc-release.js';

/**
 * The component systems the tile's `AppBase` registers. Camera + GSplat draw the splat; Render,
 * Light and Anim are what a page needs to put a glTF — skinned and animated included — and its
 * lights under `handle.engine.root` (1.9.1; before that the page had to register them itself).
 * Nothing else from the engine's full `Application` list (physics, UI, audio, particles, scripts
 * and so on are the page's own business if it wants them).
 */
export const PLAYCANVAS_SYSTEMS = Object.freeze([
  'CameraComponentSystem',
  'GSplatComponentSystem',
  'RenderComponentSystem',
  'LightComponentSystem',
  'AnimComponentSystem',
]);

/**
 * The resource handlers the tile's loader registers. Texture + GSplat load a splat (a bundled
 * .sog is a zip of webp planes the loader registers as textures); Container loads a .glb/.gltf.
 * The container's sub-assets (render, material, animation) arrive already loaded, so they need no
 * handler of their own.
 */
export const PLAYCANVAS_HANDLERS = Object.freeze(['TextureHandler', 'GSplatHandler', 'ContainerHandler']);

/**
 * Registering a component system the app already has THROWS in the engine ("already
 * registered"). Pages written before 1.9.1 add Render/Light/Anim themselves, so a second `add` of
 * an id that exists is made a no-op that returns the registered system (the duplicate the page
 * constructed is destroyed, so it leaves no listeners behind).
 */
function guardDuplicateSystems(app) {
  const reg = app.systems;
  if (!reg || typeof reg.add !== 'function' || reg._dxrGuarded) return;
  const add = reg.add.bind(reg);
  reg.add = (system) => {
    const existing = system?.id ? reg[system.id] : null;
    if (existing && existing !== system) {
      try {
        system.destroy?.();
      } catch {
        /* a half-built duplicate: nothing to release */
      }
      return existing;
    }
    return add(system);
  };
  reg._dxrGuarded = true;
}

/** The engine release this adapter was built and measured against (npm peer floor). */
export const PLAYCANVAS_TESTED = '2.22.3';

const PICK_CONE_RAD = 0.02;

const PAGE_POSE_ERROR =
  "@displayxr/inline3d/splat: setPose()/resetPose() are not available with controls:'page' — the " +
  'page owns the camera. Drive it with handle.setCameraPose(matrixWorld, { verticalFovDeg, near, far }).';

const DEG = Math.PI / 180;

/** Tone-mapping names the viewer takes → the engine's constant names. */
export const TONE_MAPPINGS = Object.freeze({
  none: 'TONEMAP_NONE',
  linear: 'TONEMAP_LINEAR',
  neutral: 'TONEMAP_NEUTRAL',
  aces: 'TONEMAP_ACES',
  aces2: 'TONEMAP_ACES2',
  filmic: 'TONEMAP_FILMIC',
  hejl: 'TONEMAP_HEJL',
});

// ── pure matrix arithmetic (column-major, the layout XRView, three and the engine all use) ──

/** three's `Matrix4.makePerspective(left, right, top, bottom, near, far)`, element for element. */
export function perspectiveOffAxis(left, right, top, bottom, near, far, out = new Float64Array(16)) {
  const x = (2 * near) / (right - left);
  const y = (2 * near) / (top - bottom);
  const a = (right + left) / (right - left);
  const b = (top + bottom) / (top - bottom);
  const c = -(far + near) / (far - near);
  const d = (-2 * far * near) / (far - near);
  out.fill(0);
  out[0] = x;
  out[5] = y;
  out[8] = a;
  out[9] = b;
  out[10] = c;
  out[11] = -1;
  out[14] = d;
  return out;
}

/** three's `PerspectiveCamera.updateProjectionMatrix()` (zoom 1, no film offset, no view). */
export function perspectiveFov(fovDeg, aspect, near, far, out) {
  const top = near * Math.tan(DEG * 0.5 * fovDeg);
  const height = 2 * top;
  const width = aspect * height;
  const left = -0.5 * width;
  return perspectiveOffAxis(left, left + width, top, top - height, near, far, out);
}

/**
 * What a projection matrix says about itself — vertical FOV, aspect, near and far — the same
 * extraction the engine's XrManager does for a headset's views, so LOD and culling see the
 * frustum the views actually have (the engine reads `camera.fov`, not the matrix).
 */
export function frustumFromProjection(P) {
  return {
    fov: (2 * Math.atan(1 / P[5])) / DEG,
    aspectRatio: P[5] / P[0],
    nearClip: P[14] / (P[10] - 1),
    // An infinite-far projection has P[10] = -1 exactly (three's and WebXR's reversed/infinite
    // forms both land here), which would put -Infinity/NaN into setXrProperties. Clamp to the
    // same large finite far the capture camera uses.
    farClip: Math.abs(P[10] + 1) < 1e-9 ? CAPTURE_FAR : P[14] / (P[10] + 1),
  };
}

/**
 * Raise a perspective projection's near plane to at least `nearFloor` and lower its far plane to
 * at most `farCap`, IN PLACE, leaving the frustum's shape (fov, skew, principal point) untouched —
 * only the depth mapping (P[10], P[14]) is rewritten. Idempotent. A null bound is left alone.
 */
export function clampProjectionDepth(P, nearFloor, farCap) {
  const f0 = frustumFromProjection(P);
  let n = f0.nearClip;
  let f = f0.farClip;
  if (nearFloor !== null && nearFloor !== undefined && nearFloor > n) n = nearFloor;
  if (farCap !== null && farCap !== undefined && farCap < f) f = farCap;
  if (!(f > n)) f = n * 1.0001 + 1e-6;
  if (n === f0.nearClip && f === f0.farClip) return P;
  P[10] = -(f + n) / (f - n);
  P[14] = (-2 * f * n) / (f - n);
  return P;
}

/** Rigid pose (position + unit quaternion xyzw) as a column-major 4×4. */
export function poseMatrix(p, q, out = new Float64Array(16)) {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  out[0] = 1 - (yy + zz); out[1] = xy + wz; out[2] = xz - wy; out[3] = 0;
  out[4] = xy - wz; out[5] = 1 - (xx + zz); out[6] = yz + wx; out[7] = 0;
  out[8] = xz + wy; out[9] = yz - wx; out[10] = 1 - (xx + yy); out[11] = 0;
  out[12] = p[0]; out[13] = p[1]; out[14] = p[2]; out[15] = 1;
  return out;
}

/** Unit quaternion (xyzw) of the rotation part of a rigid column-major 4×4. */
export function quatFromMatrix(m) {
  const m11 = m[0], m12 = m[4], m13 = m[8];
  const m21 = m[1], m22 = m[5], m23 = m[9];
  const m31 = m[2], m32 = m[6], m33 = m[10];
  const tr = m11 + m22 + m33;
  let x, y, z, w;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s; x = (m32 - m23) * s; y = (m13 - m31) * s; z = (m21 - m12) * s;
  } else if (m11 > m22 && m11 > m33) {
    const s = 2 * Math.sqrt(1 + m11 - m22 - m33);
    w = (m32 - m23) / s; x = 0.25 * s; y = (m12 + m21) / s; z = (m13 + m31) / s;
  } else if (m22 > m33) {
    const s = 2 * Math.sqrt(1 + m22 - m11 - m33);
    w = (m13 - m31) / s; x = (m12 + m21) / s; y = 0.25 * s; z = (m23 + m32) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m33 - m11 - m22);
    w = (m21 - m12) / s; x = (m13 + m31) / s; y = (m23 + m32) / s; z = 0.25 * s;
  }
  return [x, y, z, w];
}

/** a × b, column-major. */
export function mat4Mul(a, b, out = new Float64Array(16)) {
  const r = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let row = 0; row < 4; row++) {
      r[c * 4 + row] =
        a[row] * b[c * 4] + a[4 + row] * b[c * 4 + 1] + a[8 + row] * b[c * 4 + 2] + a[12 + row] * b[c * 4 + 3];
    }
  }
  out.set(r);
  return out;
}

/** General 4×4 inverse (column-major); null when singular. */
export function mat4Invert(m, out = new Float64Array(16)) {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  const id = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * id;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * id;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * id;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * id;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * id;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * id;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * id;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * id;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * id;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * id;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * id;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * id;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * id;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * id;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * id;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * id;
  return out;
}

/** m · (x, y, z, 1), perspective-divided. */
export function transformPoint(m, x, y, z) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
  ];
}

/** Hamilton product a ⊗ b, xyzw. */
function qmul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** Rotate v by unit quaternion q (xyzw). */
function qrot(q, v) {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** The half turn about X that takes an OpenCV-frame splat (+y down, +z forward) into GL axes. */
const FLIP_Q = [1, 0, 0, 0];

/**
 * SceneViewer's pivot as ONE matrix: content space → display space.
 *
 *   M = T(orbitCentre + (0,0,depthOffset)) · Rz(roll) · Rx(pitch) · Ry(yaw) · S(fit × zoom) · T(−focus)
 *
 * which is exactly the product of its `_pivot` (position, 'ZXY' rotation, scale) and
 * `_centering` (−focus) groups. Kept as a pure function so a test can hold the two together.
 * Roll (the two-hand twist) is about the VIEW axis, so it sits outside yaw and pitch; at roll 0
 * this is the old Rx · Ry product bit for bit.
 */
export function pivotMatrix({ yaw = 0, pitch = 0, roll = 0, scale = 1, focus = [0, 0, 0], orbitCentre = [0, 0, 0], depthOffset = 0 }) {
  const q = pivotQuat(yaw, pitch, roll);
  const R = poseMatrix([0, 0, 0], q);
  const out = new Float64Array(16);
  // columns of R·S
  for (let i = 0; i < 12; i++) out[i] = (i % 4 === 3 ? 0 : R[i] * scale);
  const t = [orbitCentre[0], orbitCentre[1], orbitCentre[2] + depthOffset];
  const rf = qrot(q, focus);
  out[12] = t[0] - scale * rf[0];
  out[13] = t[1] - scale * rf[1];
  out[14] = t[2] - scale * rf[2];
  out[15] = 1;
  return out;
}

/**
 * R = Rz(roll)·Rx(pitch)·Ry(yaw) — three's Euler order 'ZXY', SceneViewer's — as a quaternion.
 * With roll 0 the Rz factor is the identity quaternion and the product is exactly Rx·Ry.
 */
function pivotQuat(yawDeg, pitchDeg, rollDeg = 0) {
  const a = (pitchDeg * DEG) / 2;
  const b = (yawDeg * DEG) / 2;
  const q = qmul([Math.sin(a), 0, 0, Math.cos(a)], [0, Math.sin(b), 0, Math.cos(b)]);
  if (!rollDeg) return q;
  const c = (rollDeg * DEG) / 2;
  return qmul([0, 0, Math.sin(c), Math.cos(c)], q);
}

/**
 * The INVERSE pivot, as the TRS the engine's rig node takes. M⁻¹ = T(f)·S(1/s)·Rᵀ·T(−t), and a
 * uniform scale commutes with a rotation, so it is position f − Rᵀt/s, rotation Rᵀ, scale 1/s.
 */
export function pivotInverseTRS({ yaw = 0, pitch = 0, roll = 0, scale = 1, focus = [0, 0, 0], orbitCentre = [0, 0, 0], depthOffset = 0 }) {
  const q = pivotQuat(yaw, pitch, roll);
  const qi = [-q[0], -q[1], -q[2], q[3]];
  const t = [orbitCentre[0], orbitCentre[1], orbitCentre[2] + depthOffset];
  const rt = qrot(qi, t);
  const inv = 1 / scale;
  return {
    position: [focus[0] - rt[0] * inv, focus[1] - rt[1] * inv, focus[2] - rt[2] * inv],
    rotation: qi,
    scale: inv,
  };
}

/**
 * controls:'page' — the rig node's TRS from the page's camera matrix.
 *
 * `matrixWorld` is the page camera's world matrix in the SPLAT's model space (the space of the
 * `.sog` camera block's `rest`), a three.js-convention camera (looks down −Z, +Y up). The splat
 * entity carries the OpenCV → GL half-turn about X under `flipY`, so the camera rides the same
 * turn: rig = F · M, F = Rx(180°) (or the identity without the flip). A uniform scale in M is
 * kept — it is how a page whose world scales the splat (F1000: S(2.5)) expresses "page units",
 * and it puts the runtime's eye offsets (metres) and the page's near/far into page units for free.
 *
 * @returns {{position:number[], rotation:number[], scale:number, uniform:boolean}}
 */
export function pageRigTRS(M, flipY = true) {
  const m = Float64Array.from(M);
  if (flipY) {
    for (const c of [0, 4, 8, 12]) {
      m[c + 1] = -m[c + 1];
      m[c + 2] = -m[c + 2];
    }
  }
  const len = (c) => Math.hypot(m[c], m[c + 1], m[c + 2]);
  const lx = len(0), ly = len(4), lz = len(8);
  const s = Math.cbrt(lx * ly * lz);
  const uniform = Math.abs(lx - s) < 1e-4 * s && Math.abs(ly - s) < 1e-4 * s && Math.abs(lz - s) < 1e-4 * s;
  const R = new Float64Array(16);
  R[0] = m[0] / lx; R[1] = m[1] / lx; R[2] = m[2] / lx;
  R[4] = m[4] / ly; R[5] = m[5] / ly; R[6] = m[6] / ly;
  R[8] = m[8] / lz; R[9] = m[9] / lz; R[10] = m[10] / lz;
  R[15] = 1;
  return { position: [m[12], m[13], m[14]], rotation: quatFromMatrix(R), scale: s, uniform };
}

/** pageRigTRS as a column-major matrix (the pick ray and the tests read it this way). */
export function pageRigMatrix(M, flipY = true) {
  const t = pageRigTRS(M, flipY);
  const out = poseMatrix(t.position, t.rotation);
  for (let i = 0; i < 12; i++) if (i % 4 !== 3) out[i] *= t.scale;
  return out;
}

/**
 * The page camera's view axis in MODEL space: its position and unit forward (−Z of the matrix),
 * plus the matrix's uniform scale (model units per page unit).
 */
export function pageViewAxis(M) {
  const s = Math.cbrt(Math.hypot(M[0], M[1], M[2]) * Math.hypot(M[4], M[5], M[6]) * Math.hypot(M[8], M[9], M[10]));
  const fl = Math.hypot(M[8], M[9], M[10]) || 1;
  return { origin: [M[12], M[13], M[14]], forward: [-M[8] / fl, -M[9] / fl, -M[10] / fl], scale: s };
}

/**
 * handle.setViewOffset — the mono camera moved IN ITS OWN PLANE, off-axis, with the focus plane
 * pinned. A head-parallax analogue for the 2D tier (a phone's tilt), where there are no tracked
 * eyes: the eye slides sideways/up, the window through the focus plane stays where it was, so the
 * focus stays put on screen while nearer content moves against the farther. Not a rotation — the
 * orbit (setPose / the drag) turns the SCENE about the focus; this moves the EYE, and the two
 * compose.
 *
 *   e = (ox, oy) · c · tan(maxDeg)          camera-plane displacement, display units
 *   pose' = pose · T(e.x, e.y, 0)
 *   P'[8] = P[8] − P[0]·e.x / c,  P'[9] = P[9] − P[5]·e.y / c    (the window shifted by −e·n/c)
 *
 * `c` is the focus's distance along the camera's view axis, so |offset| = 1 swings the line of
 * sight to the focus by `maxDeg` — the same comfort cone as the drag orbit (orbitMaxDeg, 15°).
 * Being an ANGLE it is scale-free: zoom scales the scene about the focus, and c does not move.
 * Writes into outPose/outProj and returns true; false (outputs untouched) when the offset is zero
 * or the focus is not in front of the camera — the caller then draws the unshifted camera.
 */
export function offsetMonoView(pose, proj, ox, oy, c, maxDeg, outPose, outProj) {
  if ((!ox && !oy) || !(c > 1e-6) || !Number.isFinite(c)) return false;
  const k = c * Math.tan(maxDeg * DEG);
  const ex = ox * k;
  const ey = oy * k;
  outPose.set(pose);
  // pose · T(e): translate along the camera's own x/y axes (columns 0 and 1).
  outPose[12] = pose[12] + pose[0] * ex + pose[4] * ey;
  outPose[13] = pose[13] + pose[1] * ex + pose[5] * ey;
  outPose[14] = pose[14] + pose[2] * ex + pose[6] * ey;
  outProj.set(proj);
  outProj[8] = proj[8] - (proj[0] * ex) / c;
  outProj[9] = proj[9] - (proj[5] * ey) / c;
  return true;
}

/**
 * The attach-pattern camera rig for controls:'page' — the auto-3D shim's buildRig, field for
 * field: identity pose, the page's vertical FOV, convergence d, metersToVirtual = depth · d / 0.5
 * (so comfort = ipd × m2v × (1/d) × 0.5 = depth by construction).
 */
export function pageViewRig({ verticalFovDeg, convergence, comfortDepth, ipdFactor = 1, parallaxFactor = 1 }, out = {}) {
  const d = Math.max(1e-6, convergence);
  return cameraRigFromPose(
    { fov: verticalFovDeg },
    { attach: true, convergence: d, ipdFactor, parallaxFactor, metersToVirtual: (comfortDepth * d) / 0.5, out },
  );
}

/**
 * SceneViewer.fitTo's scale, as a function. Same arithmetic, same order, same clamps — see the
 * reasoning there (swept width, 'height' guard, depth backstop).
 */
export function fitScale({ extent, fit = 'contain', margin = 0.8, vH = 0.24, aspect = 1, fitSweep = true, depthLimit = DEFAULT_DEPTH_LIMIT }) {
  if (fit === 'none') return 1;
  const vW = vH * aspect;
  const ex = Math.max(extent[0], 1e-6);
  const ey = Math.max(extent[1], 1e-6);
  const ez = Math.max(extent[2], 1e-6);
  const horiz = fitSweep ? Math.hypot(ex, ez) : ex;
  let s;
  if (fit === 'cover') s = Math.max((margin * vH) / ey, (margin * vW) / horiz);
  else if (fit === 'contain') s = Math.min((margin * vH) / ey, (margin * vW) / horiz);
  else {
    s = (margin * vH) / ey;
    if (horiz * s > vW) s = vW / horiz;
  }
  const sz = (depthLimit * vH) / ez;
  if (sz < s) s = sz;
  return s;
}

/**
 * The capture camera's mono projection — applyCaptureCamera's off-axis window, principal point
 * honoured, vertical kept and horizontal fitted to the canvas aspect.
 */
export function captureProjection(intrinsics, aspect, near = MONO_NEAR, far = CAPTURE_FAR, out, captureFit = 'height') {
  const w = captureWindow(intrinsics, aspect, near, captureFit);
  return perspectiveOffAxis(w.left, w.right, w.top, w.bottom, near, far, out);
}

/**
 * The capture camera's POSE in content space — applyCaptureCamera's two half-turns: the OpenCV →
 * GL camera convention on the right always, the content flip on the left under `flipY`.
 */
export function capturePose(rest, flipY) {
  let p = rest.position.slice(0, 3);
  let q = rest.rotation.slice(0, 4);
  if (flipY) {
    p = qrot(FLIP_Q, p);
    q = qmul(FLIP_Q, q);
  }
  q = qmul(q, FLIP_Q);
  return { position: p, rotation: q, matrix: poseMatrix(p, q) };
}

/**
 * The shader override for the engine's non-square-pixel footprint bug.
 *
 * `gsplatCornerVS` derives ONE focal length from the viewport WIDTH and uses it for both axes of
 * the projection Jacobian, which is only right when pixels are square. A side-by-side eye is
 * half-width over a full-height frustum, so every splat was drawn at half its true height:
 * visible vertical stipple, MAE 11.5 against a square-pixel reference in the P0 spike, 1.7 with
 * this. On square pixels (the mono view) it changes nothing (MAE 2.5e-6). Upstream fix pending
 * (epic #36, P4d); until then the anchors are regexes (the npm build re-indents chunks with
 * tabs) and a miss warns once and renders unpatched rather than failing.
 *
 * PlayCanvas 2.23 fixed it upstream: its perspective branch takes the focal length per axis
 * (`vec2 focal = viewport_size.xy * vec2(center.projMat00, center.projMat11)`). That chunk is
 * returned untouched with `native: true` and counts as fixed — it is not a miss, and must not
 * warn that splats will draw at half height.
 *
 * The rewritten lines are adapted from PlayCanvas engine src/scene/shader-lib/glsl/chunks/gsplat/vert/
 * gsplatCorner.js (the `gsplatCornerVS` chunk) @ v2.22.3, MIT (THIRD_PARTY_NOTICES.md).
 *
 * @returns {{src:string, ok:boolean, native?:boolean}}
 */
export function patchGsplatFootprint(src) {
  if (typeof src !== 'string') return { src, ok: false };
  if (src.includes('dxrFocalY')) return { src, ok: true };
  if (/vec2\s+focal\s*=\s*viewport_size\.xy\s*\*\s*vec2\s*\(\s*center\.projMat00\s*,\s*center\.projMat11\s*\)/.test(src)) {
    return { src, ok: true, native: true };
  }
  const r1 = /vec2\s+J2\s*=\s*-J1\s*\/\s*vp\.z\s*\*\s*vp\.xy\s*;/;
  const r2 = /0\.0\s*,\s*J1\s*,\s*J2\.y\s*,/;
  if (!r1.test(src) || !r2.test(src)) return { src, ok: false };
  return {
    src: src
      .replace(
        r1,
        'float J1y = (viewport_size.y * matrix_projection[1][1]) / vp.z; /* dxrFocalY */ ' +
          'vec2 J2 = vec2(-J1 / vp.z * vp.x, -J1y / vp.z * vp.y);',
      )
      .replace(r2, '0.0, J1y, J2.y,'),
    ok: true,
  };
}

let warnedFootprint = false;
let warnedQuadExtent = false;

/**
 * Drop an unused helper that Chromium 160 cannot compile. The engine's `gsplatPackingPS` chunk
 * carries `resolveCodebook(vec3 s, vec4 codebook[64])`, which nothing calls. ANGLE's OpenGL
 * backend (Android, Linux) gained a sampler-count check in 51fdd109746b that counts ANY array
 * parameter, samplers or not, so 64 > 16 fails the whole shader ("'codebook' : sampler count is
 * above the per-stage limit") and splats draw as a blur over the tile, or not at all. Removed only
 * when no other chunk mentions it, so an engine that starts to use it keeps it.
 *
 * @param {Iterable<[string,string]> & {get:Function,set:Function}} chunks the engine's GLSL store
 * @returns {boolean} whether the chunk was rewritten
 */
export function dropUnusedCodebookHelper(chunks) {
  const src = chunks?.get?.('gsplatPackingPS');
  if (typeof src !== 'string') return false;
  const out = src.replace(/vec3\s+resolveCodebook\s*\([^)]*\)\s*\{[^{}]*\}/, '');
  if (out === src || out.includes('resolveCodebook')) return false;
  for (const [name, code] of chunks) {
    if (name !== 'gsplatPackingPS' && typeof code === 'string' && code.includes('resolveCodebook')) return false;
  }
  chunks.set('gsplatPackingPS', out);
  return true;
}

/**
 * Are these splat centres all zero? The engine computes a .sog's centres on the GPU and sorts by
 * them. When that shader does not compile, everything still draws, with the same counts and no
 * error, but in the wrong order: parts of the scene can be missing, and it looks FASTER than it is.
 */
export function centresAreBlank(xyz) {
  const n = Math.floor((xyz?.length ?? 0) / 3);
  if (n < 2) return false; // one splat may sit at the origin
  for (let i = 0; i < n * 3; i++) if (xyz[i] !== 0) return false; // a real scene: over at the first few
  return true;
}

let warnedUnsorted = false;
function warnUnsorted(gl) {
  if (warnedUnsorted) return;
  warnedUnsorted = true;
  console.warn(
    '[inline3d/splat] engine:playcanvas — the splat centres are all zero, so splats are NOT drawn back to front: ' +
      'parts of the scene can be missing or wrong, and the frame rate says nothing. Most likely the shader that ' +
      'computes them did not compile in this browser. Update the browser and @displayxr/inline3d.',
    gl ? { version: gl.getParameter(gl.VERSION), userAgent: globalThis.navigator?.userAgent } : '',
  );
}

/**
 * Apply patchGsplatFootprint to the engine's GLSL chunk store (anything with get/set): rewrite the
 * chunk on an engine that has the bug (≤ 2.22), leave it alone on one that fixed it (≥ 2.23,
 * `native`), and warn once only when neither shape is there. Feature-detected on the chunk text,
 * never on the engine version, so one SDK build serves the whole peer range.
 *
 * Through SDK 1.51.1 the native case fell into the warning branch: every 2.23.x / 2.24.x page logged
 * "side-by-side splats will draw at half height" although they drew correctly.
 *
 * @returns {{ok:boolean, native?:boolean}}
 */
export function installGsplatFootprint(chunks) {
  const corner = patchGsplatFootprint(chunks.get('gsplatCornerVS'));
  if (corner.native) return corner;
  if (corner.ok) {
    chunks.set('gsplatCornerVS', corner.src);
    return corner;
  }
  if (!warnedFootprint) {
    warnedFootprint = true;
    console.warn(
      '[inline3d/splat] engine:playcanvas — this engine build does not have the gsplatCornerVS ' +
        'lines the non-square-pixel footprint fix rewrites, so it is SKIPPED: side-by-side ' +
        'splats will draw at half height (vertical stipple). Report the engine version; the ' +
        'anchors are in js/inline3d-splat-playcanvas.js.',
    );
  }
  return corner;
}

/**
 * Which way the engine gets N views into one canvas. `renderview` — one camera, N `RenderView`s
 * — is the design; `cameras` — N cameras with `rect` + `calculateProjection`, all public API,
 * bit-identical in the P0 spike at N× the gsplat memory — is the fallback for an engine build
 * that lacks the XR view plumbing.
 */
export function pickViewPath(pc, forced) {
  if (forced === 'cameras' || forced === 'renderview') return forced;
  const ok = typeof pc?.RenderView === 'function' && !!pc?.Camera?.prototype && 'xrViews' in pc.Camera.prototype;
  return ok ? 'renderview' : 'cameras';
}

// Source routing lives in ./inline3d-splat-shared.js (./splat also needs it, synchronously, to
// refuse a format this engine cannot read at call time); re-exported for the tests.
export { engineFormatFor, isStreamedUrl, streamedBytesError } from './inline3d-splat-shared.js';

/**
 * The URL the engine loads for a streamed source: a directory URL gets `lod-meta.json` appended
 * (before any query/hash, which are kept); a `lod-meta.json` URL is returned as is. The engine
 * resolves every chunk relative to this URL's directory, so it must name the file itself.
 */
export function streamedEntryUrl(src) {
  if (typeof src !== 'string') return src;
  const m = /^([^?#]*)(.*)$/.exec(src);
  const path = m[1];
  const tail = m[2];
  return path.endsWith('/') ? `${path}lod-meta.json${tail}` : src;
}

/**
 * The pick fallback on flat arrays: the gaussian whose CENTRE is nearest the ray — by angle,
 * then nearest along the ray inside a small cone. Same rule as the Spark path's
 * nearestGaussianToRay, on content-space centres.
 *
 * @param {Float32Array} xyz  centres, in whatever space `origin`/`dir` are in.
 * @param {Uint8Array} [alpha8]  optional peak opacity per splat, 0–255; below RIG_MIN_OPACITY skipped.
 * @returns {number[]|null} a point in the same space.
 */
export function nearestCentreToRay(xyz, origin, dir, coneRad = PICK_CONE_RAD, alpha8 = null, count = Math.floor(xyz.length / 3)) {
  const n = count;
  let bestInCone = null;
  let bestInConeT = Infinity;
  let bestAngle = Infinity;
  let bestAny = null;
  const minA = Math.ceil(RIG_MIN_OPACITY * 255);
  for (let i = 0; i < n; i++) {
    if (alpha8 && alpha8[i] < minA) continue; // haze is not what was clicked
    const rx = xyz[i * 3] - origin[0];
    const ry = xyz[i * 3 + 1] - origin[1];
    const rz = xyz[i * 3 + 2] - origin[2];
    const t = rx * dir[0] + ry * dir[1] + rz * dir[2];
    if (!(t > 0)) continue;
    const perp = Math.sqrt(Math.max(0, rx * rx + ry * ry + rz * rz - t * t));
    const angle = perp / t;
    if (angle <= coneRad) {
      if (t < bestInConeT) {
        bestInConeT = t;
        bestInCone = [xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]];
      }
    } else if (!bestInCone && angle < bestAngle) {
      bestAngle = angle;
      bestAny = [xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]];
    }
  }
  return bestInCone || bestAny;
}

/** Cells per side of a pick index (PICK_INDEX_GRID² cells over the view's direction square). */
export const PICK_INDEX_GRID = 128;

/**
 * A pick INDEX over one centre set, for one eye position: every usable centre (opacity at or above
 * RIG_MIN_OPACITY, in front of the eye) bucketed by its DIRECTION from the eye — its gnomonic
 * coordinates (u, v) = ((p − eye)·right, (p − eye)·up) / ((p − eye)·fwd) on a PICK_INDEX_GRID² grid
 * over [−U, U] × [−V, V] (centres outside land in the border cells). One pass over the set, about
 * one full-scan pick's cost; every later pick from the same eye then reads only the few cells
 * around its ray (queryPickIndex), not the whole set.
 *
 * Why (a photo slideshow app, on the panel): a page that picks in bursts — 24 rays to plan a
 * companion's waypoints, then an 81-ray depth grid, on every photo swap — ran 105 full scans of a
 * 1.18M-centre photo on the main thread, two long tasks of ~0.3 s and ~1 s right at the swap's
 * end: no session frames, so the woven image stopped following the head.
 *
 * `f`, `r`, `up`: an orthonormal frame (any; the eye's own is the tightest). Returns null when
 * nothing usable is in front of the eye.
 */
export function buildPickIndex(xyz, count, alpha8, eye, f, r, up, U, V, G = PICK_INDEX_GRID) {
  const n = count;
  const cells = G * G;
  const su = G / (2 * U);
  const sv = G / (2 * V);
  const minA = Math.ceil(RIG_MIN_OPACITY * 255);
  const cellOf = new Uint16Array(n); // G ≤ 255: cells < 65535, which marks "not indexed"
  const start = new Uint32Array(cells + 1);
  const [ex, ey, ez] = eye;
  const [f0, f1, f2] = f;
  const [r0, r1, r2] = r;
  const [u0, u1, u2] = up;
  let m = 0;
  for (let i = 0; i < n; i++) {
    if (alpha8 && alpha8[i] < minA) {
      cellOf[i] = 65535;
      continue;
    }
    const rx = xyz[i * 3] - ex;
    const ry = xyz[i * 3 + 1] - ey;
    const rz = xyz[i * 3 + 2] - ez;
    const z = rx * f0 + ry * f1 + rz * f2;
    if (!(z > 0)) {
      cellOf[i] = 65535;
      continue;
    }
    // z > 0 held, so every coordinate is finite (a NaN or ∞ one makes z NaN). Truncation, not
    // floor: below the grid's edge both land in the border cell after the clamp.
    const iz = 1 / z;
    let cu = ((rx * r0 + ry * r1 + rz * r2) * iz + U) * su;
    let cv = ((rx * u0 + ry * u1 + rz * u2) * iz + V) * sv;
    cu = cu < 0 ? 0 : cu >= G ? G - 1 : cu | 0;
    cv = cv < 0 ? 0 : cv >= G ? G - 1 : cv | 0;
    const c = cv * G + cu;
    cellOf[i] = c;
    start[c + 1]++;
    m++;
  }
  if (!m) return null;
  for (let c = 0; c < cells; c++) start[c + 1] += start[c];
  const order = new Uint32Array(m);
  const cursor = start.slice(0, cells);
  for (let i = 0; i < n; i++) {
    const c = cellOf[i];
    if (c !== 65535) order[cursor[c]++] = i;
  }
  return { eye: [ex, ey, ez], f: [f0, f1, f2], r: [r0, r1, r2], up: [u0, u1, u2], U, V, G, su, sv, start, order, size: m };
}

/**
 * nearestCentreToRay's IN-CONE answer from a pick index: the same point, exactly (the same
 * arithmetic on the same centres, ties to the lowest index as the full scan's first-wins), read
 * from the cells the cone can reach. The ray must pass through the index's eye (any pick ray of
 * that view does: it runs from its near-plane point through the eye). Returns the point, or
 * undefined when the index cannot answer — no centre inside the cone (the full scan's
 * nearest-by-angle fallback needs every centre), a ray not through the eye, or one too far off
 * the index's axis — and the caller runs the full scan.
 *
 * Why the cells suffice: along a ray through the eye, t from the near-plane origin is t from the
 * eye minus the near distance, so perp / t (the cone test) ≥ perp / t_eye = tan of the angle at
 * the eye. A centre inside the cone is within atan(coneRad) of the ray AT THE EYE, and a cap of
 * angular radius θ around a direction φ0 off the axis projects (gnomonic) inside a radius of
 * tan(φ0 + θ) − tan(φ0) around the ray's own (u, v). The search square takes 1.25× that plus a
 * cell.
 */
export function queryPickIndex(ix, xyz, origin, dir, coneRad = PICK_CONE_RAD) {
  const { eye, f, r, up, U, V, G, su, sv, start, order } = ix;
  // the ray must pass through the eye (a relative tolerance: numerical noise, not a design gap)
  const ox = eye[0] - origin[0], oy = eye[1] - origin[1], oz = eye[2] - origin[2];
  const along = ox * dir[0] + oy * dir[1] + oz * dir[2];
  const off2 = ox * ox + oy * oy + oz * oz - along * along;
  if (!(along < 0) || off2 > 1e-12 * (along * along) + 1e-18) return undefined; // the eye sits BEHIND the near-plane origin
  const dz = dir[0] * f[0] + dir[1] * f[1] + dir[2] * f[2];
  if (!(dz > 0)) return undefined;
  const du = (dir[0] * r[0] + dir[1] * r[1] + dir[2] * r[2]) / dz;
  const dv = (dir[0] * up[0] + dir[1] * up[1] + dir[2] * up[2]) / dz;
  const rho = Math.hypot(du, dv);
  const phi0 = Math.atan(rho);
  const th = Math.atan(coneRad) * 1.05 + 1e-6;
  if (phi0 + th >= 1.4) return undefined; // ~80°: the projection's stretch is no longer worth bounding
  const R = (Math.tan(phi0 + th) - rho) * 1.25;
  const clampCell = (x) => (x < 0 ? 0 : x >= G ? G - 1 : x);
  const cu0 = clampCell(Math.floor((du - R + U) * su) - 1);
  const cu1 = clampCell(Math.floor((du + R + U) * su) + 1);
  const cv0 = clampCell(Math.floor((dv - R + V) * sv) - 1);
  const cv1 = clampCell(Math.floor((dv + R + V) * sv) + 1);
  if (!(cu0 <= cu1 && cv0 <= cv1)) return undefined;
  let bestT = Infinity;
  let bestI = -1;
  for (let cv = cv0; cv <= cv1; cv++) {
    const row = cv * G;
    for (let k = start[row + cu0], k1 = start[row + cu1 + 1]; k < k1; k++) {
      const i = order[k];
      // nearestCentreToRay's own arithmetic, term for term
      const rx = xyz[i * 3] - origin[0];
      const ry = xyz[i * 3 + 1] - origin[1];
      const rz = xyz[i * 3 + 2] - origin[2];
      const t = rx * dir[0] + ry * dir[1] + rz * dir[2];
      if (!(t > 0)) continue;
      const perp = Math.sqrt(Math.max(0, rx * rx + ry * ry + rz * rz - t * t));
      const angle = perp / t;
      if (angle <= coneRad && (t < bestT || (t === bestT && i < bestI))) {
        bestT = t;
        bestI = i;
      }
    }
  }
  if (bestI < 0) return undefined;
  return [xyz[bestI * 3], xyz[bestI * 3 + 1], xyz[bestI * 3 + 2]];
}

// ── the viewer: pose state + frame loop + the engine ────────────────────────────────────────

/**
 * The PlayCanvas counterpart of SceneViewer, as far as ./splat uses it: the same pose model and
 * public methods, with the engine behind them instead of three. Not a SceneViewer subclass and
 * not field-compatible with one (docs/playcanvas-adapter.md §Divergences).
 */
/**
 * The light argument and view uniform format the forward renderer hands `getShaderInstance` /
 * `getShaderVariant` for a mesh drawn in `layer`, so a warm-up issues the program the first draw
 * looks up (the program library keys on the generated source, and the view uniform block is in it).
 * Detected by shape, never by version:
 * - PlayCanvas 2.23+: `getShaderInstance(pass, lightList, scene, shaderParams, viewUniformFormat)`,
 *   the format per light list from `renderer.getViewUniformFormat(clustered, lightList)`;
 *   `renderer.viewUniformFormat` no longer exists.
 * - 2.22: `getShaderInstance(pass, lightHash, scene, shaderParams, renderer.viewUniformFormat,
 *   layer.splitLights)`.
 * `probe` only asks whether either shape is present (no layer needed). Returns null when neither is.
 */
export function rendererViewArgs(renderer, scene, layer, probe = false) {
  if (!renderer) return null;
  const clustered = !!scene?.clusteredLightingEnabled;
  if (typeof renderer.getViewUniformFormat === 'function' && renderer.getViewUniformFormat.length >= 2) {
    if (probe) return { modern: true };
    const lightList = layer?.getLightList?.(clustered);
    if (!lightList) return null;
    return { modern: true, light: lightList, lightList, viewUniformFormat: renderer.getViewUniformFormat(clustered, lightList), sortedLights: undefined };
  }
  if (typeof renderer.viewUniformFormat === 'undefined') return null;
  if (probe) return { modern: false };
  return { modern: false, light: layer?.getLightHash?.(clustered) ?? 0, viewUniformFormat: renderer.viewUniformFormat, sortedLights: layer?.splitLights };
}

/**
 * The light and view-format fields of a `getShaderVariant` params object for an unlit draw in the
 * world layer (splat chunk variants, the transition overlay): `lightList` + its view uniform format
 * on 2.23+, `sortedLights: []` + the renderer's format on 2.22.
 */
function variantViewParams(app, pc) {
  const scene = app?.scene;
  const layer = scene?.layers?.getLayerById?.(pc?.LAYERID_WORLD ?? 0);
  const va = rendererViewArgs(app?.renderer, scene, layer);
  if (va?.modern) return { lightList: va.lightList, viewUniformFormat: va.viewUniformFormat };
  return { sortedLights: [], viewUniformFormat: va?.viewUniformFormat ?? null };
}

export class PlayCanvasSplatViewer {
  constructor(canvas, opts = {}) {
    const {
      virtualDisplayHeight = 0.24,
      fit = 'contain',
      margin = 0.8,
      depthLimit = DEFAULT_DEPTH_LIMIT,
      fitSweep = true,
      orbit = true,
      idleSpin = 0,
      renderScale = 1,
      pitchLimit = PITCH_LIMIT,
      orbitMaxDeg = ORBIT_MAX_DEG,
      orbitEase = {},
      orbitStyle = 'tilt',
      zoom,
      feather = 0,
      captureFit = 'height',
      nearClip,
      farClip,
      sky = false,
      pageCamera = false,
      toneMapping = 'none',
      viewerEase,
      cursor = null,
    } = opts;
    this.canvas = canvas;
    // `clearColor` (opt-in): the eye cameras' clear, [r,g,b,a] in 0..1, or null = the transparent
    // clear every tile had before it existed. An OPAQUE clear avoids stale / black pixels where the
    // weave reads an alpha-0 hole (web#198).
    this.clearColor = parseClearColor(opts.clearColor, opts.logTag || '[inline3d/splat]');
    // `cursor: 'depth'` (ADR-046): the depth-aware cursor. OPT-IN AND FREE OTHERWISE — its module
    // is imported only when asked for (attachEngine), and every per-frame hook is an optional call
    // on `cursorDepth`, which stays null without it.
    this._cursorOpt = resolveCursorOption(cursor, opts.logTag || '[inline3d/splat]'); // null = off
    this.cursorDepth = null;
    // The tracking-acquisition ease (./inline3d-viewer-ease.js): undefined = the session's
    // createInline3D({ viewerEase }) default. Built on the first 3D frame, which knows the session.
    this._viewerEaseOpt = viewerEase;
    this.viewerEase = null;
    // controls:'page': the PAGE owns the camera (setPageCamera). No orbit, no idle, no fit; the
    // rig node carries the page's matrix instead of the inverse pivot.
    this.pageCamera = pageCamera === true;
    this.page = this.pageCamera
      ? { matrix: poseMatrix([0, 0, 0], [0, 0, 0, 1]), fov: MONO_FOV, near: MONO_NEAR, far: CAPTURE_FAR, set: false }
      : null;
    // The engine draws a sky box whenever the scene has something to draw it from — and
    // `scene.envAtlas` counts: a page that sets one to light its own meshes under
    // handle.engine.root got a grey gradient box behind the splat the instant the splat was
    // hidden (mid-setSource, or a page showing only its meshes). The SDK's contract is a
    // transparent canvas the page shows through, so the sky layer is off unless asked for.
    this.sky = sky === true;
    // The eye camera's tone mapping, by name (the engine constant is looked up once the engine has
    // loaded). 'none' for splats — their colours are already display-referred; ./model's mesh
    // tiles pass 'neutral' (Khronos PBR Neutral), the glTF Sample Viewer's default.
    this.toneMapping = toneMapping;
    this.sceneColor = false;
    // Depth range for a MIXED scene (meshes under handle.engine.root depth-test against each
    // other; splats only test against them). The projections' own near/far stay the adapter's —
    // these only raise the near (floor) and lower the far (cap). Unset: untouched.
    this.nearClip = Number.isFinite(nearClip) && nearClip > 0 ? nearClip : null;
    this.farClip = Number.isFinite(farClip) && farClip > 0 ? farClip : null;
    // The tilt-and-relax orbit (./inline3d-splat-shared.js §ORBIT): drag tilts up to ±orbitMaxDeg
    // from where the press started, easing with τ = orbitEase.drag; release relaxes back with
    // τ = orbitEase.rest. `_orbitMode` is 'drag' | 'rest' | null (null = ordinary damping).
    this.orbitMaxDeg = orbitMaxDeg;
    // 'tilt' (the default; photo splats: a capped tilt that relaxes) or 'turntable' (./model: an
    // object you turn all the way round — SceneViewer's cumulative drag, DRAG_DEG_PER_TILE per
    // tile width, no relax).
    this.orbitStyle = orbitStyle === 'turntable' ? 'turntable' : 'tilt';
    this.orbitEase = { drag: orbitEase.drag ?? ORBIT_TAU_DRAG_S, rest: orbitEase.rest ?? ORBIT_TAU_REST_S };
    this._orbitMode = null;
    // Zoom bounds + relax (./inline3d-splat-shared.js §ZOOM). Wheel and pinch clamp to
    // [zoomOpts.min, zoomOpts.max]; with relax, the zoom eases back to `_restZoom` (1×, or the
    // last setPose zoom) once the wheel is idle or the pinch ends. `_zoomMode` is 'rest' while
    // relaxing, else null (the ordinary damping). `_pinching` holds the relax off.
    this.zoomOpts = resolveZoomOption(zoom);
    this._zoomMode = null;
    this._restZoom = clamp(1, this.zoomOpts.min, this.zoomOpts.max);
    this._lastWheel = 0;
    this._pinching = false;
    /** handle.setVideo: orbit/zoom input ignored while a video plane is on. */
    this.inputLocked = false;
    /** handle.setVideo's plane (./inline3d-splat-video.js) while a video is on, else null. */
    this._videoPlane = null;
    /** handle.setLayerRig's per-rig cameras (./inline3d-splat-layer-rig.js), made on first use. */
    this.layerRigs = null;
    /** () => the view-rig descriptor currently declared to the runtime (or null). */
    this.layerRigSource = null;
    /** That descriptor as it stood when THIS frame's views were pulled (snapshotted in onFrame). */
    this._rigSnap = null;
    /**
     * The rigs this tile declared and which one each frame's views were located for
     * (./inline3d-splat-rig-map.js). Null = the kill switch (diag 'oldrig'): views drawn as
     * located, the live outgoing on its pre-1.24 node chain.
     */
    this.rigTrack = null;
    /** This frame's rig mapping: { located, eye, remapped, entries } (see _mapViews). */
    this.rigFrame = null;
    this._eyeMap = [];
    this._rigAtPull = null;
    this._eyeSplit = NaN;
    this.boxAspect = 1;
    this.featherPx = feather > 0 ? feather : 0;
    this.captureFit = captureFit;
    /** Called when the capture camera's vertical FOV changes (captureFit 'cover' on a resize). */
    this.onCaptureFov = null;
    /** Per-frame hooks, `(tMs) => boolean` — return false to be removed. setSource's crossfade. */
    this._hooks = [];
    /** captureFrame() callers waiting for the next drawn frame. */
    this._captureWaiters = [];
    /** The crossfade's frame snapshot: { w, h, tex, rt, mi, mat } once captured. */
    this._snap = null;
    /** setSource's live outgoing asset (./inline3d-splat-live.js), made on first use. */
    this._live = null;
    /** (entries, rect) => void: once per drawn frame, after the views are set, before the engine renders. */
    this.onBeforeRender = null;
    this.vH = virtualDisplayHeight;
    this.fit = fit;
    this.margin = margin;
    this.depthLimit = depthLimit;
    this.fitSweep = fitSweep;
    this.renderScale = renderScale;
    // The device-limit clamp on the backing store (./inline3d-buffer-limit.js), as SceneViewer:
    // the factor the last _resize applied on top of renderScale; warned once per viewer.
    this._bufClamp = 1;
    // Draw smaller than the store and stretch, instead of resizing it (setDrawScale). 1 = off.
    this._drawScale = 1;
    this._stretch = null; // { fb, rb, w, h }
    /** (t, resident) => void, once per frame drawn from the session or the 2D loop. */
    this.onDrawn = null;
    this.paceMs = 0; // > 0: draw no more often than this (autoQuality at 30)
    this._drewAt = -Infinity;
    /** ({ mode, px }) => void: the box, the pixel ratio or the 2D/3D mode changed (not the render scale). */
    this.onBoxChange = null;
    this._warnedBufClamp = false;
    this._warnedBufMismatch = false;
    /** Prefix for this viewer's warnings; ./model sets its own. */
    this.logTag = opts.logTag || '[inline3d/splat]';
    this.pitchLimit = pitchLimit;
    this.idleSpin = this.pageCamera ? 0 : idleSpin;
    this.flipY = opts.flipY !== false;

    this._fitScale = 1;
    this._zoom = this._restZoom;
    this._targetZoom = this._restZoom;
    this._depthOffset = 0;
    this._subjectHalf = [0, 0, 0];
    // fitTo's opts.screenPlaneZ, as model units the pivot sits in front of the glass (0 = none):
    // SceneViewer's, same use.
    this._screenPlaneShift = 0;
    this._glass = null; // fitTo's opts.glassPoints
    this._framedDepth = null;
    this._yaw = 0;
    this._pitch = 0;
    this._targetYaw = 0;
    this._targetPitch = 0;
    // Roll about the VIEW axis, degrees — SceneViewer's. Only the two-hand gesture
    // (./inline3d-hands.js) and an explicit setPose({ roll }) write it, so every existing page is
    // bit-identical at 0.
    this._roll = 0;
    this._targetRoll = 0;
    this._focus = { x: 0, y: 0, z: 0 };
    this._targetFocus = { x: 0, y: 0, z: 0 };
    this._orbitCentre = { x: 0, y: 0, z: 0 };
    this._focusRecentres = true;
    this._focusSettled = true;
    // handle.setViewOffset: normalised camera-plane eye offset, mono only (offsetMonoView).
    this._viewOffset = [0, 0];
    this._offPose = new Float64Array(16);
    this._offProj = new Float64Array(16);
    this.onFocusChange = null;
    this.onTick = null;
    /** controls:'page' — `(views|null) => void`, run once per frame before anything else. */
    this._beforeFrame = null;
    this._lastInput = now();
    this._lastTick = 0;
    this._monoRaf = 0;
    this._mode = '3d';
    this._disposed = false;
    this._resizePending = false;
    this._lastGood = null;
    this._vps = [];
    this._reduceMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

    // The mono camera, as numbers. `pose` is display space (the viewer's world), `proj` is
    // recomputed on resize; `capture` swaps in the camera rig's off-axis window.
    this.mono = {
      fov: MONO_FOV,
      near: MONO_NEAR,
      far: MONO_FAR,
      pose: poseMatrix([0, 0, 1], [0, 0, 0, 1]),
      proj: new Float64Array(16),
      capture: null, // intrinsics when on a camera rig
    };
    if (this.pageCamera) {
      // The mono camera IS the page camera: identity under the rig node, the page's lens.
      this.mono.fov = this.page.fov;
      this.mono.near = this.page.near;
      this.mono.far = this.page.far;
      this.mono.pose = poseMatrix([0, 0, 0], [0, 0, 0, 1]);
    }
    this._placeMonoForFit();

    // Engine objects — null until attachEngine().
    this.pc = null;
    this.app = null;
    this.eye = null; // camera entity
    this.rigNode = null;
    this.splat = null; // splat entity
    this._views = []; // RenderViews (renderview path) or camera entities (cameras path)
    this._viewPath = null;
    this._frustumKey = '';

    // Per-frame splat accounting (handle.stats()). `resident` is what the engine put in the
    // tile's work buffer on the LAST tick — the budget-enforced, LOD-selected set every view of
    // the tile draws from (before per-view frustum culling). `firstFrameAt` is performance.now()
    // (ms since navigation start) of the first tick that drew a non-empty set.
    this.resident = 0;
    this.peakResident = 0;
    this.firstFrameAt = null;
    this._tileBudget = undefined; // undefined = the engine's own default
    this._budgetViews = 1;

    // Resize AND draw inside the observer callback (it runs after the frame's animation callbacks
    // and before the paint). Deferring to the next animation frame, as this used to, let one
    // paint show the old backing store stretched onto the new box: a visible jolt on every
    // CSS resize of a woven canvas. See _resizeNow for the two cases that still defer.
    this._onResize = () => this._resizeNow();
    this._ro = typeof ResizeObserver === 'function' ? new ResizeObserver(this._onResize) : null;
    if (this._ro) this._ro.observe(canvas);
    else if (typeof addEventListener === 'function') addEventListener('resize', this._onResize);

    if (orbit && !this.pageCamera) this._bindOrbit();
    this._resize();

    this.onFrame = this.onFrame.bind(this);
    this.onLayerLost = this.onLayerLost.bind(this);
  }

  // ── public surface (the SceneViewer methods ./splat and pages use) ──

  get is3D() {
    return this._mode === '3d';
  }

  get depthOffset() {
    return this._depthOffset;
  }

  set depthOffset(m) {
    this._depthOffset = finite(m, this._depthOffset);
    this._applyTransform();
  }

  /**
   * SceneViewer.fitTo, same arithmetic. `opts.screenPlaneZ` (addModel's robust framing): the
   * model-space z put on the glass when it is not the pivot's; the subject still turns about
   * `center`. Unset: the centre is on the glass, as before. `opts.glassPoints`: that plane follows
   * the turn (SceneViewer.fitTo). `opts.depthRange`: the subject's
   * [back, front] model z for the `depth` option's measure (SceneViewer's, same use).
   */
  fitTo(center, extent, opts) {
    if (this.pageCamera) return; // the page frames its own camera
    const c = Array.isArray(center) ? center : [center.x, center.y, center.z];
    const e = Array.isArray(extent) ? extent : [extent.x, extent.y, extent.z];
    const zp = opts && opts.screenPlaneZ;
    this._screenPlaneShift = Number.isFinite(zp) && Number.isFinite(c[2]) ? c[2] - zp : 0;
    // opts.glassPoints: the plane follows the turn (a third of the depth in front at every angle),
    // read in _applyTransform; `screenPlaneZ` is then only its value at yaw 0, pitch 0.
    this._glass = opts && opts.glassPoints ? new GlassFollower(opts.glassPoints, c) : null;
    // opts.depthRange: the subject's [back, front] model z as the `depth` option should measure it
    // (robust framing: the surface's 1st–99th percentile), kept relative to the glass. Null = the
    // fit box (±extent/2 about the centre), as before.
    const dr = opts && opts.depthRange;
    const glassZ = c[2] - this._screenPlaneShift;
    this._framedDepth = Array.isArray(dr) && Number.isFinite(dr[0]) && Number.isFinite(dr[1]) ? [Math.min(dr[0], dr[1]) - glassZ, Math.max(dr[0], dr[1]) - glassZ] : null;
    this.setFocus(c, { snap: true });
    this._subjectHalf = [Math.abs(e[0]) / 2, Math.abs(e[1]) / 2, Math.abs(e[2]) / 2];
    const box = this.canvas.getBoundingClientRect();
    this._fitScale = fitScale({
      extent: e,
      fit: this.fit,
      margin: this.margin,
      vH: this.vH,
      aspect: box.height > 0 ? box.width / box.height : 1,
      fitSweep: this.fitSweep,
      depthLimit: this.depthLimit,
    });
    this._applyTransform();
    this._placeMonoForFit();
  }

  setPose({ yaw, pitch, zoom, roll, depthOffset } = {}) {
    if (this.pageCamera) throw new Error(PAGE_POSE_ERROR);
    // A snap, as on SceneViewer; it also ends an orbit relax (the page is driving now).
    if (yaw !== undefined || pitch !== undefined) this._orbitMode = null;
    if (yaw !== undefined) this._targetYaw = this._yaw = yaw;
    if (pitch !== undefined) {
      this._targetPitch = this._pitch = clamp(pitch, this.pitchLimit[0], this.pitchLimit[1]);
    }
    if (roll !== undefined) this._targetRoll = this._roll = roll;
    if (zoom !== undefined) {
      // A snap, and the new rest: a relax comes home HERE, not to 1×.
      this._targetZoom = this._zoom = this._restZoom = clamp(zoom, this.zoomOpts.min, this.zoomOpts.max);
      this._zoomMode = null;
    }
    if (depthOffset !== undefined) this._depthOffset = finite(depthOffset, this._depthOffset);
    this._applyTransform();
  }

  getPose({ target = false } = {}) {
    return {
      yaw: target ? this._targetYaw : this._yaw,
      pitch: target ? this._targetPitch : this._pitch,
      zoom: target ? this._targetZoom : this._zoom,
      roll: target ? this._targetRoll : this._roll,
      depthOffset: this._depthOffset,
    };
  }

  /**
   * Move the pose by a delta, eased — SceneViewer.nudgePose's twin, what the hands
   * (`@displayxr/inline3d/hands`) drive. Degrees to add, zoom a ratio to multiply (within
   * `zoomOpts`, and it becomes the new REST, as a setPose zoom does, so a relax does not undo a
   * two-hand zoom). Roll (the two-hand twist) is degrees about the view axis, as on SceneViewer.
   * Counts as interaction for the idle turntable and ends an orbit relax, like a drag.
   */
  nudgePose({ yaw = 0, pitch = 0, zoom = 1, roll = 0 } = {}) {
    if (this.pageCamera) throw new Error(PAGE_POSE_ERROR);
    if (yaw || pitch) this._orbitMode = null;
    if (yaw) this._targetYaw += yaw;
    if (pitch) this._targetPitch = clamp(this._targetPitch + pitch, this.pitchLimit[0], this.pitchLimit[1]);
    if (roll) this._targetRoll += roll;
    if (zoom && zoom !== 1) {
      const from = this._zoomMode === 'rest' ? this._zoom : this._targetZoom;
      this._targetZoom = this._restZoom = clamp(from * zoom, this.zoomOpts.min, this.zoomOpts.max);
      this._zoomMode = null;
    }
    this._lastInput = now();
  }

  resetPose() {
    if (this.pageCamera) throw new Error(PAGE_POSE_ERROR);
    this.setPose({ yaw: 0, pitch: 0, zoom: 1, roll: 0, depthOffset: 0 });
    this._lastInput = now();
  }

  /** SceneViewer.getSubjectBounds, same arithmetic. */
  getSubjectBounds() {
    const s = this._fitScale * this._zoom;
    const [hx, hy, hz] = this._subjectHalf;
    // SceneViewer's exact arithmetic (degrees → radians as `(d * Math.PI) / 180`), so the two
    // viewers report bit-identical boxes (pinned by the behavioural-trace test). Rows of
    // R = Rz(roll) · Rx(pitch) · Ry(yaw), |row| · half = the AABB half-extent along that axis;
    // at roll 0 the first two rows are the old Rx · Ry rows exactly.
    const p = (this._pitch * Math.PI) / 180;
    const y = (this._yaw * Math.PI) / 180;
    const r = (this._roll * Math.PI) / 180;
    const cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
    const cr = Math.cos(r), sr = Math.sin(r);
    // Rx . Ry rows
    const a0 = cy, a1 = 0, a2 = sy;
    const b0 = sp * sy, b1 = cp, b2 = -sp * cy;
    const ex = s * (Math.abs(cr * a0 - sr * b0) * hx + Math.abs(cr * a1 - sr * b1) * hy + Math.abs(cr * a2 - sr * b2) * hz);
    const ey = s * (Math.abs(sr * a0 + cr * b0) * hx + Math.abs(sr * a1 + cr * b1) * hy + Math.abs(sr * a2 + cr * b2) * hz);
    const ez = s * (Math.abs(cp * sy) * hx + Math.abs(sp) * hy + Math.abs(cp * cy) * hz);
    const cz = this._depthOffset + this._screenPlaneShift * s;
    return {
      center: { x: 0, y: 0, z: cz },
      extent: { x: 2 * ex, y: 2 * ey, z: 2 * ez },
      front: cz + ez,
      back: cz - ez,
      scale: s,
    };
  }

  setFocus(point, { snap = false, recentre } = {}) {
    if (recentre !== undefined) this._focusRecentres = !!recentre;
    const p = point == null ? [0, 0, 0] : Array.isArray(point) ? point : [point.x, point.y, point.z];
    this._targetFocus = { x: finite(p[0], 0), y: finite(p[1], 0), z: finite(p[2], 0) };
    this._focusSettled = false;
    if (snap) {
      this._focus = { ...this._targetFocus };
      this._focusSettled = true;
      this._applyFocus();
      this._applyTransform();
      this.onFocusChange?.(this._focus);
    }
    return this;
  }

  getFocus({ target = false } = {}) {
    const v = target ? this._targetFocus : this._focus;
    return { x: v.x, y: v.y, z: v.z };
  }

  /**
   * controls:'page' — take the page's camera for the next frame drawn (last call wins; no call
   * keeps the last pose). `pose` is normalizeCameraPose()'s output. The rig node is written here
   * and by the tick, through _applyTransform (still its only writer).
   */
  setPageCamera(pose) {
    if (!this.pageCamera) throw new Error("setPageCamera needs controls:'page'");
    const p = this.page;
    p.matrix.set(pose.matrixWorld);
    p.set = true;
    if (pose.verticalFovDeg !== p.fov || pose.near !== p.near || pose.far !== p.far) {
      p.fov = pose.verticalFovDeg;
      p.near = pose.near;
      p.far = pose.far;
      this.mono.fov = p.fov;
      this.mono.near = p.near;
      this.mono.far = p.far;
      this._updateMonoProjection();
    }
    this._applyTransform();
  }

  /**
   * The rig node's matrix (eye space → content space): the inverse pivot on the viewer's own
   * controls, F · matrixWorld on controls:'page'.
   */
  rigMatrix() {
    if (this.pageCamera) return pageRigMatrix(this.page.matrix, this.flipY);
    return mat4Invert(pivotMatrix(this.pivotState()));
  }

  /** Pose + lens the mono camera as the recording camera (applyCaptureCamera's counterpart). */
  useCaptureCamera(rig) {
    if (this.pageCamera) return; // the page's lens, not the recording's
    const pose = capturePose(rig.rest, this.flipY);
    this.mono.pose = pose.matrix;
    this.mono.capture = rig.intrinsics;
    this.mono.fov = captureVerticalFovDeg(rig.intrinsics, NaN, this.mono.near, 'height');
    this.mono.far = Math.max(this.mono.far, CAPTURE_FAR);
    this._updateMonoProjection();
  }

  /**
   * Switch the eye camera(s) to another tone mapping, by name (TONE_MAPPINGS). Live: the engine
   * picks the new shader variant on the next draw. handle.setRig's display rig uses it to give a
   * page's meshes addModel's 'neutral' while the splat is hidden.
   */
  setToneMapping(name) {
    const key = TONE_MAPPINGS[name] ? name : 'none';
    this.toneMapping = key;
    const pc = this.pc;
    if (!pc) return;
    const v = pc[TONE_MAPPINGS[key]] ?? pc.TONEMAP_NONE;
    if (this.eye?.camera) this.eye.camera.toneMapping = v;
    if (this._viewPath === 'cameras') for (const c of this._views) if (c?.camera) c.camera.toneMapping = v;
  }

  /**
   * Turn the scene-colour grab pass on (true) or off on every eye camera — what a
   * KHR_materials_transmission material samples (./model's prepareTransmission). Idempotent: the
   * engine's `renderSceneColorMap` setter counts one request per camera. Cameras made later (a
   * view-path switch) inherit it via `_makeCamera`.
   */
  /**
   * Compile the forward programs `entity`'s meshes will draw with — through the RENDERER's own
   * call (MeshInstance.getShaderInstance with the pass, layer light hash, sorted lights, view
   * uniform format and each eye camera's live shaderParams it will pass), so the variant is the
   * very one the first draw asks for, cached on the mesh instance — then finish each link in idle
   * periods (KHR_parallel_shader_compile) instead of on that draw. PlayCanvas's forward renderer
   * links synchronously on first use (asyncCompile = false): a glTF with ~13 lit materials froze
   * 0.8–0.95 s on a panel. Calling material.getShaderVariant with hand-built params instead
   * produces broken variants (`#include "litMainVS"` unresolved) — do not.
   *
   * Warm in the state you will draw in: lights, fog, the layer and the camera's render target
   * key the variant. Needs one frame rendered (the cameras' shaderParams). Resolves the number of
   * programs warmed (0: nothing to do, or an engine whose internals differ).
   */
  async warmEntity(entity, { timeoutMs = 4000 } = {}) {
    const pc = this.pc;
    const app = this.app;
    if (!pc || !app || this._disposed || !entity) return 0;
    const device = app.graphicsDevice;
    const scene = app.scene;
    const renderer = app.renderer;
    if (!rendererViewArgs(renderer, scene, null, true)) return 0;
    // [meshInstance, the layer ids it draws in] — a render/model component's own `layers`
    const groups = [];
    for (const c of [...(entity.findComponents?.('render') || []), ...(entity.findComponents?.('model') || [])]) {
      if (c.meshInstances?.length) groups.push([c.meshInstances, c.layers?.length ? c.layers : [pc.LAYERID_WORLD]]);
    }
    if (!groups.length) return 0;
    // Every camera that may draw it: the eye(s), and the layer rig's display/post cameras (a layer on
    // the display rig — Home's round stage — is drawn ONLY by those, with their own shaderParams;
    // warming through the eye camera alone missed it and issued a variant nobody draws).
    const rig = this.layerRigs?.cams;
    const cams = [this.eye, ...(this._viewPath === 'cameras' ? this._views : []), ...(rig?.display || []), ...(rig?.post || [])]
      .map((c) => c?.camera)
      .filter((c) => c?.camera?.shaderParams);
    const forward = pc.SHADER_FORWARD ?? 0;
    const shaders = new Set();
    // Issuing a program compiles its two shaders on THIS thread: 13 lit programs at once were one
    // 65 ms frame. Time-slice — yield to idle whenever a slice passes SLICE_MS.
    const SLICE_MS = 8;
    let slice = now();
    try {
      for (const cc of cams) {
        const shaderParams = cc.camera.shaderParams;
        // the renderer's own pick (renderForwardLayer): the camera's shader pass, else forward
        const pass = cc.camera.shaderPassInfo?.index ?? forward;
        for (const [mis, layerIds] of groups) {
          for (const layerId of layerIds) {
            if (cc.layers && !cc.layers.includes(layerId)) continue; // this camera never draws it
            const layer = scene.layers.getLayerById(layerId);
            if (!layer) continue;
            const va = rendererViewArgs(renderer, scene, layer);
            if (!va) continue;
            for (const mi of mis) {
              if (!mi?.mesh || !mi.material) continue;
              if (((mi.shaderPassMask ?? ~0) & (1 << pass)) === 0) continue;
              mi.ensureMaterial?.(device);
              mi.material._scene = scene;
              mi.material.prepareForRender?.(device, scene);
              const si = mi.getShaderInstance(pass, va.light, scene, shaderParams, va.viewUniformFormat, va.sortedLights);
              if (si?.shader) shaders.add(si.shader);
              if (now() - slice > SLICE_MS) {
                await yieldIdle(50);
                if (this._disposed) return 0;
                slice = now();
              }
            }
          }
        }
      }
    } catch (err) {
      console.info(`${this.logTag} warmEntity: could not issue the programs (engine internals differ?)`, err);
      return 0;
    }
    const pending = () => [...shaders].filter((x) => !x.ready && !x.failed && x.impl?.finalize);
    const t0 = now();
    while (pending().length && now() - t0 < timeoutMs && !this._disposed) {
      for (const x of pending()) if (x.impl.isLinked?.(device)) x.impl.finalize(device, x) || (x.failed = true);
      if (pending().length) await yieldIdle(50);
    }
    // still linking (or no completion query): finalize now — a block here, not on the first draw
    for (const x of pending()) x.impl.finalize(device, x) || (x.failed = true);
    return shaders.size;
  }

  /**
   * Destroy `entity` (content a page added under `engine.root`) and release the programs its
   * materials linked, plus its glTF container (`asset`) when nothing else draws from it —
   * ./inline3d-pc-release.js, docs/content-lifecycle-rules.md. Returns { programs, container }.
   */
  releaseEntity(entity, { asset = null } = {}) {
    if (!this.app || this._disposed) return { programs: 0, container: null };
    const r = releaseEntityIn(this.app, entity, { asset });
    this.onContentReleased?.(r);
    return r;
  }

  useSceneColor(on = true) {
    this.sceneColor = !!on;
    const cams = [this.eye, ...(this._viewPath === 'cameras' ? this._views : [])];
    for (const c of cams) if (c?.camera && c.camera.renderSceneColorMap !== undefined) c.camera.renderSceneColorMap = this.sceneColor;
  }

  /** Forget the auto-fit (scale 1, no subject box) — the camera rig's framing. */
  resetFit() {
    this._fitScale = 1;
    this._subjectHalf = [0, 0, 0];
    this._screenPlaneShift = 0;
    this._glass = null; // fitTo's opts.glassPoints
    this._framedDepth = null;
    this._applyTransform();
  }

  /**
   * setView's flight (./inline3d-splat-viewpoints.js): the pivot as ONE similarity, written
   * straight in — no pitch / zoom clamp, no easing, no relax, no screen-plane slide — so a flight
   * frame shows exactly the interpolated rig. `scale` is the whole fit × zoom. The arrival
   * re-applies the view the normal way (applyRig), which puts every clamp and fit back.
   */
  setFlightPivot({ yaw, pitch, roll, scale, focus, recentre }) {
    if (this.pageCamera) return;
    this._orbitMode = null;
    this._zoomMode = null;
    this._yaw = this._targetYaw = yaw;
    this._pitch = this._targetPitch = pitch;
    this._roll = this._targetRoll = roll;
    this._depthOffset = 0;
    this._screenPlaneShift = 0;
    this._glass = null;
    const fs = this._fitScale > 0 ? this._fitScale : 1;
    this._zoom = this._targetZoom = this._restZoom = scale / fs;
    this._focusRecentres = !!recentre;
    this._focus = { x: focus[0], y: focus[1], z: focus[2] };
    this._targetFocus = { ...this._focus };
    this._focusSettled = true;
    this._applyFocus();
    this._applyTransform();
    this._lastInput = now();
  }

  /** setView's flight on a camera-typed rig: the mono camera at `pose` (display space) with lens `K`. */
  useFlightCamera(position, orientation, K) {
    if (this.pageCamera) return;
    this.mono.pose = poseMatrix(position, orientation);
    this.mono.capture = K;
    this.mono.fov = captureVerticalFovDeg(K, NaN, this.mono.near, 'height');
    this.mono.far = Math.max(this.mono.far, CAPTURE_FAR);
    this._updateMonoProjection();
  }

  /** Back to the display rig's mono camera (setSource from a photo lift to an object). */
  useDisplayCamera() {
    if (this.pageCamera) return;
    this.mono.capture = null;
    this.mono.fov = MONO_FOV;
    this.mono.far = MONO_FAR;
    this._placeMonoForFit();
    this._updateMonoProjection();
  }

  onLayerLost() {
    if (this._disposed) return;
    this.startMono();
  }

  /** Is it time to draw? By time and not by counting frames: a display may switch between 60 and 120 Hz. */
  _due() {
    const t = now();
    if (this.paceMs > 0 && t - this._drewAt < 0.82 * this.paceMs) return false;
    this._drewAt = t;
    return true;
  }

  /** wall.addScene's frame callback. Validate BEFORE drawing; replay the last good frame else. */
  onFrame(views, layer, frame) {
    if (this._disposed) return;
    if (this._mode !== '3d') this.stopMono();
    if (this._lastGood && !this._due()) return; // the canvas keeps its last frame, and it stays woven
    // cursor: 'depth' hands its depth to this layer where the runtime draws the web cursor (ADR-046 Amendment 4).
    this._frameLayer = layer || null;
    // The rig these views were located with: Blink chained the rig declared BEFORE this callback,
    // and the tick below may declare a new one (a focus ease) for the NEXT locate.
    if (this.layerRigs?.active) {
      this._rigSnap = snapshotRig(this.layerRigSource?.(), this._rigSnap);
      // n for the layer rig: the browser's nominal viewer, asked once (async; no-op after).
      this.layerRigs.noteLayer(layer);
    }
    // Same moment, for the rig map: the rig these views were most likely located for (a tie-break).
    this._rigAtPull = this.rigTrack ? this.rigTrack.latest : null;
    // BEFORE the tick: a pose the page sets in here is the one this very frame renders.
    this._beforeFrame?.(views || null);
    this._tick();
    if (!views || views.length < 2) {
      this._replayOrFlat();
      return;
    }
    const vps = this._vps;
    vps.length = 0;
    for (const view of views) {
      const vp = layer && typeof layer.getViewport === 'function' ? layer.getViewport(view) : null;
      if (!vp || !(vp.width > 0) || !(vp.height > 0)) {
        this._replayOrFlat();
        return;
      }
      vps.push(vp);
    }
    this._cacheGood(views, vps);
    // Ease a tracking acquisition/loss on the copies (never the XRViews), before anything —
    // the rig map, the layer rig, the live outgoing photo — reads them.
    (this.viewerEase ||= viewerEaseFor(frame, this._viewerEaseOpt)).apply(this._lastGood.entries, frameTrackingState(frame));
    this._drawEntries(this._lastGood.entries, this._lastGood);
    this.onDrawn?.(now(), this.resident);
  }

  startMono() {
    if (this._monoRaf || this._disposed) return;
    this._mode = 'mono';
    this._resize();
    const loop = () => {
      if (this._disposed) return;
      this._monoRaf = requestAnimationFrame(loop);
      if (!this._due()) return;
      this._beforeFrame?.(null);
      if (this._disposed || this._mode !== 'mono') return; // the callback removed or re-wove us
      this._frameLayer = null;
      this.cursorDepth?.inactive(); // 2D: the normal cursor
      this._tick();
      this._drawMono();
      this.onDrawn?.(now(), this.resident);
    };
    this._monoRaf = requestAnimationFrame(loop);
  }

  stopMono() {
    if (this._monoRaf) cancelAnimationFrame(this._monoRaf);
    this._monoRaf = 0;
    this._mode = '3d';
    this._resize();
  }

  dispose() {
    this._disposed = true;
    this._resizePending = false;
    this._lastGood = null;
    if (this._monoRaf) cancelAnimationFrame(this._monoRaf);
    this._monoRaf = 0;
    if (this._ro) this._ro.disconnect();
    else if (typeof removeEventListener === 'function') removeEventListener('resize', this._onResize);
    this._unbindOrbit();
    for (const w of this._captureWaiters.splice(0)) {
      clearTimeout(w.timer);
      w.resolve(false);
    }
    this._live?.destroy();
    this._live = null;
    this._videoPlane?.destroy();
    this._videoPlane = null;
    this.cursorDepth?.dispose();
    this.cursorDepth = null;
    this.layerRigs = null; // its cameras go with the app
    try {
      this.app?.destroy();
    } catch (err) {
      console.warn('[inline3d/splat] PlayCanvas app.destroy() threw', err);
    }
    this.app = null;
  }

  // ── engine ──

  /**
   * Build the engine on this canvas. Async only because `createGraphicsDevice` is.
   *
   * @param {object} pc  the `playcanvas` module namespace.
   * @param {object} o
   * @param {boolean} [o.preserveDrawingBuffer=false]  the knob for the weave's zero-copy read
   *        race on large canvases (browser-pvt#24); off by default, like three's path.
   * @param {object} o.perf  the resolved playcanvasPerfSettings().
   * @param {string} [o.viewPath]  force 'cameras' | 'renderview' (diagnostics).
   */
  async attachEngine(pc, { preserveDrawingBuffer = false, perf, viewPath, antialias = false, patchSplats = true, shaderCacheRelease = true, programRelease = true } = {}) {
    this.pc = pc;
    const device = await pc.createGraphicsDevice(this.canvas, {
      deviceTypes: [pc.DEVICETYPE_WEBGL2],
      alpha: true,
      premultipliedAlpha: true,
      // Off for splats (alpha-blended quads gain nothing from MSAA); ./model turns it on, as
      // three's SceneViewer has it, because mesh silhouettes alias visibly without it.
      antialias,
      xrCompatible: false,
      preserveDrawingBuffer,
    });
    if (this._disposed) {
      device.destroy?.();
      return null;
    }
    // The engine keeps every compiled shader until the device dies, even once its program is
    // destroyed: count them per program and free the last one out (./inline3d-pc-shader-cache.js).
    // `?dxrdiag=keepshaders` leaves the engine's cache as it ships (A/B; page-wide, first tile wins).
    if (shaderCacheRelease) installShaderCacheRelease(device);
    else device.__dxrShaderCache ??= 'off (keepshaders)';
    const opts = new pc.AppOptions();
    opts.graphicsDevice = device;
    // No xr (AppBase constructs XrManager only when asked, and XrManager is what probes and
    // can request immersive sessions), no mouse/keyboard/touch: the SDK owns input. Beyond the
    // splat itself, exactly what a glTF-with-animation under `handle.engine.root` needs — see
    // PLAYCANVAS_SYSTEMS / PLAYCANVAS_HANDLERS.
    opts.componentSystems = PLAYCANVAS_SYSTEMS.map((n) => pc[n]).filter(Boolean);
    opts.resourceHandlers = PLAYCANVAS_HANDLERS.map((n) => pc[n]).filter(Boolean);
    const app = new pc.AppBase(this.canvas);
    app.init(opts);
    guardDuplicateSystems(app);
    // A material the page destroys (entity.destroy, a container's unload) keeps every program it
    // linked for the device's life: release them a frame later, when nothing else uses them
    // (./inline3d-pc-auto-release.js). `?dxrdiag=keepprograms` leaves the engine as it ships (A/B).
    if (programRelease) installAutoProgramRelease(app, pc.Material);
    else device.__dxrAutoRelease ??= 'off (keepprograms)';
    // The SDK sizes the buffer (double-width in 3D, 1:1 in mono), so the engine must never
    // resize it. RESOLUTION_FIXED is AppBase's DEFAULT, and with it `updateCanvasSize()` is a
    // no-op. Deliberately NOT calling setCanvasResolution/setCanvasFillMode: without explicit
    // sizes both write the canvas (a NaN buffer width → 0, and inline `style.width`), which
    // would break the page's own responsive CSS.
    //
    // INVARIANT: the canvas buffer is written ONLY by this module's _resize (canvas.width/height,
    // already in device pixels). Never route a size through the engine: setCanvasResolution →
    // device.resizeCanvas multiplies by DPR a second time (a 2560×720 SBS buffer would become
    // 5120×1440 on a DPR-2 display while the SDK still believes 2560×720). If a future engine
    // changes the default away from FIXED, say so rather than "fixing" it through the engine.
    if (app.resolutionMode !== pc.RESOLUTION_FIXED) {
      console.warn(
        '[inline3d/splat] engine:playcanvas — AppBase.resolutionMode is not RESOLUTION_FIXED on ' +
          'this engine build; the engine may resize the canvas behind the SDK. Tested: ' +
          PLAYCANVAS_TESTED + '.',
      );
    }
    // The SDK's frame drives the engine: no second rAF. `tick` is the engine's own loop body.
    app.requestAnimationFrame = () => {};
    this.app = app;
    // The store may have been sized before the engine existed (from the probed limits, or none):
    // re-check it against THIS context's. A no-op when nothing moves.
    this._scheduleResize();

    // Footprint fix (§ patchGsplatFootprint) and the perf quad-extent cap, both as chunk
    // overrides. The gsplat chunks are registered by GSplatComponentSystem during init, so
    // after it; before any gsplat material compiles.
    // ./model passes patchSplats:false: its subject is a mesh, and a page adding a splat under
    // handle.engine.root on a model tile gets the engine's stock footprint (documented).
    const glsl = pc.ShaderChunks.get(device, pc.SHADERLANGUAGE_GLSL);
    // Every tile, ./model included: without it a splat does not compile at all on Chromium 160.
    dropUnusedCodebookHelper(glsl);
    const chunks = patchSplats ? glsl : null;
    const corner = chunks ? installGsplatFootprint(chunks) : { ok: false, skipped: true };
    this.footprintPatched = corner.ok;
    if (chunks && perf?.quadExtent) {
      const q = patchPlayCanvasQuadExtent(chunks.get('gsplatCommonVS'), perf.quadExtent);
      if (q.ok) chunks.set('gsplatCommonVS', q.src);
      else if (!warnedQuadExtent) {
        warnedQuadExtent = true;
        console.warn(
          '[inline3d/splat] perf.maxStdDev on engine:playcanvas: the gsplatCommonVS anchor is ' +
            'missing, so the quad extent is left at the engine default (everything else applies).',
        );
      }
    }
    for (const [k, v] of Object.entries(perf?.settings || {})) {
      if (k !== 'splatBudget') app.scene.gsplat[k] = v;
    }
    // The budget goes through setTileBudget: it is a PER-TILE contract, and the N-camera
    // fallback has to split it (SPLAT_BUDGET_MODEL).
    this.setTileBudget(perf?.settings?.splatBudget);

    // EVERY Entity gets its app EXPLICITLY. The constructor's default is the engine's global
    // "current app" (`getApplication()`), which is whichever AppBase last init'ed or ticked — so
    // with two tiles on a page, the first tile's splat silently joined the second tile's scene
    // and rendered nowhere (found by running two tiles, not by reading).
    this.rigNode = new pc.Entity('inline3d-rig', app);
    app.root.addChild(this.rigNode);
    this._viewPath = pickViewPath(pc, viewPath);
    if (this._viewPath === 'renderview') {
      this.eye = this._makeCamera('inline3d-eye', null);
    }
    if (this.featherPx > 0) this._makeFeather();
    this._applyTransform();
    app.start();
    if (this._cursorOpt) {
      const cursorOpts = this._cursorOpt;
      import('./inline3d-cursor-depth-playcanvas.js')
        .then(({ PlayCanvasDepthCursor }) => {
          if (!this._disposed) this.cursorDepth = new PlayCanvasDepthCursor(pc, this, { ...cursorOpts, canvas: this.canvas });
        })
        .catch((err) => console.warn(`${this.logTag || '[inline3d/splat]'} cursor: 'depth' could not load; the normal cursor stays.`, err));
    }
    return app;
  }

  /**
   * `feather`: fade each eye's edges to transparent — EdgeFeather's pass, engine-native.
   *
   * A clip-space quad in the UI layer (drawn after the World layer's splats), rendered by the
   * same camera, so the engine draws it once per view into THAT view's viewport: each eye fades
   * all four of ITS OWN edges, which a CSS mask on the canvas cannot do. Blend ZERO/SRC_ALPHA on
   * colour and alpha multiplies whatever is there by the ramp (dst *= ramp), exactly
   * EdgeFeather's blend; the ramp is the same `smoothstep` in both uv axes, sized in BUFFER px
   * per eye viewport so the fade is px-uniform on screen despite the side-by-side squeeze.
   */
  _makeFeather() {
    const pc = this.pc;
    const device = this.app.graphicsDevice;
    const mesh = new pc.Mesh(device);
    mesh.setPositions(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]));
    mesh.setUvs(0, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]));
    mesh.setIndices([0, 1, 2, 0, 2, 3]);
    mesh.update();
    const mat = new pc.ShaderMaterial({
      uniqueName: 'inline3dEdgeFeather',
      attributes: { vertex_position: pc.SEMANTIC_POSITION, vertex_texCoord0: pc.SEMANTIC_TEXCOORD0 },
      vertexGLSL: `
        attribute vec3 vertex_position;
        attribute vec2 vertex_texCoord0;
        varying vec2 vUv;
        void main() { vUv = vertex_texCoord0; gl_Position = vec4(vertex_position.xy, 0.0, 1.0); }`,
      fragmentGLSL: `
        varying vec2 vUv;
        uniform float dxrFeatherFx;
        uniform float dxrFeatherFy;
        void main() {
          float ax = smoothstep(0.0, dxrFeatherFx, vUv.x) * smoothstep(0.0, dxrFeatherFx, 1.0 - vUv.x);
          float ay = smoothstep(0.0, dxrFeatherFy, vUv.y) * smoothstep(0.0, dxrFeatherFy, 1.0 - vUv.y);
          gl_FragColor = vec4(1.0, 1.0, 1.0, ax * ay);
        }`,
    });
    mat.blendState = new pc.BlendState(
      true,
      pc.BLENDEQUATION_ADD,
      pc.BLENDMODE_ZERO,
      pc.BLENDMODE_SRC_ALPHA,
      pc.BLENDEQUATION_ADD,
      pc.BLENDMODE_ZERO,
      pc.BLENDMODE_SRC_ALPHA,
    );
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.cull = pc.CULLFACE_NONE;
    mat.setParameter('dxrFeatherFx', 0.1);
    mat.setParameter('dxrFeatherFy', 0.1);
    mat.update();
    const mi = new pc.MeshInstance(mesh, mat, new pc.GraphNode('inline3d-feather'));
    mi.cull = false;
    this.app.scene.layers.getLayerById(pc.LAYERID_UI).addMeshInstances([mi]);
    this._feather = { mat, mi };
  }

  /** Size the feather ramp to this frame's eye viewport (buffer px → uv fraction, per axis). */
  _updateFeather(w, h) {
    if (!this._feather) return;
    // 3D ONLY, as on the Spark path: SceneViewer runs EdgeFeather in onFrame (the woven eyes)
    // and not in its flat mono loop, where a page styles the canvas box itself.
    this._feather.mi.visible = this._mode === '3d';
    this._feather.mat.setParameter('dxrFeatherFx', Math.min(0.5, this.featherPx / Math.max(1, w)));
    this._feather.mat.setParameter('dxrFeatherFy', Math.min(0.5, this.featherPx / Math.max(1, h)));
  }

  /**
   * The tile's splat budget, all views included (SPLAT_BUDGET_MODEL). `undefined` leaves the
   * engine's own default alone. On the RenderView path it is the scene budget as is (one manager
   * for all views); on the N-camera fallback it is split across the N per-camera managers.
   */
  setTileBudget(budget) {
    this._tileBudget = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : undefined;
    this._applyBudget();
  }

  get tileBudget() {
    if (this._tileBudget !== undefined) return this._tileBudget;
    return this.app ? this.app.scene.gsplat.splatBudget : undefined;
  }

  _applyBudget() {
    if (!this.app || this._tileBudget === undefined) return;
    const per = budgetPerManager(this._tileBudget, this._viewPath, this._budgetViews);
    if (this.app.scene.gsplat.splatBudget !== per) this.app.scene.gsplat.splatBudget = per;
  }

  /**
   * Copy the frame just drawn (the whole buffer: both eyes in 3D) into a texture, on the next
   * drawn frame. Resolves true once copied, false if no frame is drawn within `timeoutMs` (a
   * hidden tab) or the engine cannot copy. setSource's crossfade (FRAME_SNAPSHOT).
   */
  captureFrame(timeoutMs = 250) {
    return new Promise((resolve) => {
      if (!this.app || this._disposed || !this.pc?.RenderTarget) return resolve(false);
      const waiter = { resolve, timer: 0 };
      waiter.timer = setTimeout(() => {
        const i = this._captureWaiters.indexOf(waiter);
        if (i >= 0) this._captureWaiters.splice(i, 1);
        resolve(false);
      }, timeoutMs);
      this._captureWaiters.push(waiter);
    });
  }

  _doCapture() {
    const run = this._captureWaiters.splice(0);
    let ok = false;
    try {
      const pc = this.pc;
      const device = this.app.graphicsDevice;
      const w = this.canvas.width;
      const h = this.canvas.height;
      let s = this._snap;
      if (!s || !s.tex || s.w !== w || s.h !== h) {
        // A new size, or the texture was released after the last transition: a new texture.
        // The overlay quads (and their compiled materials) are kept.
        const parts = s?.parts || null;
        s?.rt?.destroy?.();
        s?.tex?.destroy?.();
        const tex = new pc.Texture(device, {
          name: 'inline3d-snapshot',
          width: w,
          height: h,
          format: pc.PIXELFORMAT_RGBA8,
          mipmaps: false,
          minFilter: pc.FILTER_NEAREST,
          magFilter: pc.FILTER_NEAREST,
          addressU: pc.ADDRESS_CLAMP_TO_EDGE,
          addressV: pc.ADDRESS_CLAMP_TO_EDGE,
        });
        s = this._snap = { w, h, tex, rt: new pc.RenderTarget({ colorBuffer: tex, depth: false }), parts };
      }
      // null source = the back buffer, still holding this frame (same task, before compositing).
      ok = device.copyRenderTarget(null, s.rt, true, false) !== false;
      if (ok) this._ensureSnapshotOverlay();
    } catch (err) {
      console.warn('[inline3d/splat] frame snapshot failed; the crossfade falls back to one pass', err);
      ok = false;
    }
    for (const w of run) {
      clearTimeout(w.timer);
      w.resolve(ok);
    }
  }

  /**
   * FRAME_SNAPSHOT: the captured frame lerped with the live scene, in two clip-space quads in the
   * UI layer (under the edge feather), drawn once per view like the feather. Each samples the
   * capture at gl_FragCoord, so an eye's viewport reads its own half. Quad 1 scales what the scene
   * drew by (1 − α) (blend ZERO / SRC_ALPHA, colour AND alpha); quad 2 adds α·A (ONE / ONE). The
   * result is the plain lerp of the two premultiplied images, `α·A + (1 − α)·B` — alpha included,
   * so a region only one of the two photos covers fades against the page, not against black.
   */
  _ensureSnapshotOverlay() {
    const s = (this._snap ||= { w: 0, h: 0, tex: null, rt: null, parts: null }); // prewarm: no capture yet
    if (s.parts) {
      if (!s.tex) return;
      for (const p of s.parts) {
        p.mat.setParameter('dxrSnap', s.tex);
        p.mat.setParameter('dxrSnapInvSize', [1 / s.w, 1 / s.h]);
        p.mat.update();
      }
      return;
    }
    const pc = this.pc;
    const mesh = new pc.Mesh(this.app.graphicsDevice);
    mesh.setPositions(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]));
    mesh.setIndices([0, 1, 2, 0, 2, 3]);
    mesh.update();
    const part = (name, body, src, dst, drawOrder) => {
      const mat = new pc.ShaderMaterial({
        uniqueName: name,
        attributes: { vertex_position: pc.SEMANTIC_POSITION },
        vertexGLSL: `
        attribute vec3 vertex_position;
        void main() { gl_Position = vec4(vertex_position.xy, 0.0, 1.0); }`,
        fragmentGLSL: `
        uniform sampler2D dxrSnap;
        uniform vec2 dxrSnapInvSize;
        uniform float dxrSnapAlpha;
        uniform vec3 dxrSnapWipe; // t, band, views across (t < -1: no wipe)
        uniform float dxrSnapOver; // 0 = lerp, 1 = A OVER the scene (the particle transitions)
        float dxrSnapWeight() {
          if (dxrSnapWipe.x < -1.0) return dxrSnapAlpha;
          float vw = 1.0 / (dxrSnapInvSize.x * dxrSnapWipe.z);
          float u = mod(gl_FragCoord.x, vw) / vw;
          // wavefrontCommit(): column u has committed lt of the way to the new photo
          float lt = clamp((dxrSnapWipe.x - u * (1.0 - dxrSnapWipe.y)) / dxrSnapWipe.y, 0.0, 1.0);
          return dxrSnapAlpha * (1.0 - smoothstep(0.0, 1.0, lt));
        }
        void main() { ${body} }`,
      });
      mat.blendState = new pc.BlendState(true, pc.BLENDEQUATION_ADD, src, dst, pc.BLENDEQUATION_ADD, src, dst);
      mat.depthTest = false;
      mat.depthWrite = false;
      mat.cull = pc.CULLFACE_NONE;
      if (s.tex) {
        mat.setParameter('dxrSnap', s.tex);
        mat.setParameter('dxrSnapInvSize', [1 / s.w, 1 / s.h]);
      }
      mat.setParameter('dxrSnapAlpha', 0);
      mat.setParameter('dxrSnapWipe', [-2, 0.1, 1]);
      mat.setParameter('dxrSnapOver', 0);
      mat.update();
      const mi = new pc.MeshInstance(mesh, mat, new pc.GraphNode(name));
      mi.cull = false;
      mi.drawOrder = drawOrder; // both before the edge feather (drawOrder 0)
      mi.visible = false;
      return { mat, mi };
    };
    s.parts = [
      // lerp: dst·(1 − w); over: dst·(1 − w·A.a) — premultiplied A over the scene
      part(
        'inline3dSnapshotScale',
        'float w = dxrSnapWeight(); float a = texture2D(dxrSnap, gl_FragCoord.xy * dxrSnapInvSize).a; gl_FragColor = vec4(0.0, 0.0, 0.0, mix(1.0 - w, 1.0 - w * a, dxrSnapOver));',
        pc.BLENDMODE_ZERO,
        pc.BLENDMODE_SRC_ALPHA,
        -2,
      ),
      part('inline3dSnapshotAdd', 'gl_FragColor = texture2D(dxrSnap, gl_FragCoord.xy * dxrSnapInvSize) * dxrSnapWeight();', pc.BLENDMODE_ONE, pc.BLENDMODE_ONE, -1),
    ];
    this.app.scene.layers.getLayerById(pc.LAYERID_UI).addMeshInstances(s.parts.map((p) => p.mi));
  }

  /**
   * Lerp the snapshot over the scene at `alpha` (0 hides it). Returns false when the canvas buffer
   * no longer matches the capture (resize, 2D/3D switch): the caller ends its fade.
   */
  setSnapshotAlpha(alpha, wipe = null, mix = null) {
    const s = this._snap;
    if (!s?.parts) return false;
    const fits = !!s.tex && s.w === this.canvas.width && s.h === this.canvas.height;
    const show = alpha > 0 && fits;
    // What the overlay shows, for diagnostics (diagImageState): its weight on screen.
    const st = (this._snapState ||= { alpha: 0, wipe: -2, over: false, live: false });
    st.alpha = show ? Math.min(1, alpha) : 0;
    st.wipe = wipe ? wipe.t : -2;
    st.over = !!mix?.over;
    for (const p of s.parts) {
      p.mi.visible = show;
      if (show) {
        p.mat.setParameter('dxrSnapAlpha', Math.min(1, alpha));
        // WIPE (setSource's wavefront): the frozen frame gives way behind a vertical front at the
        // SAME viewport-relative x in every eye — a front at the zero-disparity plane, so both
        // eyes agree. `views` = eye viewports side by side across the buffer.
        p.mat.setParameter('dxrSnapWipe', wipe ? [wipe.t, wipe.band, wipe.views] : [-2, 0.1, 1]);
        // setSource's particle transitions: the live outgoing image OVER the incoming one
        p.mat.setParameter('dxrSnapOver', mix?.over ? 1 : 0);
        p.mat.update();
      }
    }
    return alpha <= 0 || fits;
  }

  /**
   * The overlay's source: the live outgoing target, or null for the frozen capture. The same two
   * quads, the same lerp / wipe — only the texture changes.
   */
  setSnapshotSource(tex) {
    const s = this._snap;
    if (!s?.parts) return;
    (this._snapState ||= { alpha: 0, wipe: -2, over: false, live: false }).live = !!tex;
    for (const p of s.parts) {
      p.mat.setParameter('dxrSnap', tex || s.tex);
      p.mat.update();
    }
  }

  /**
   * This frame's rig mapping (./inline3d-splat-rig-map.js): which declared rig the views were
   * located for (`located`), which the current photo wants (`eye`, the last declared), and — only
   * when those differ and both are camera rigs — the views remapped to `eye` (`entries`: proj,
   * viewInv, view per view; `cull`: the same as { proj, pose } entries; `node`: the first eye's
   * rigid pose). Otherwise `remapped` is false and the views are drawn exactly as located.
   */
  _mapViews(entries, prefer = null) {
    const rt = this.rigTrack;
    const rf = (this.rigFrame ||= { located: null, eye: null, remapped: false, entries: null, cull: [], node: new Float64Array(16) });
    rf.remapped = false;
    rf.located = rf.eye = null;
    if (!rt || this._mode !== '3d' || entries.length < 2) return rf;
    rf.located = rt.locate(entries, prefer);
    rf.eye = rt.latest;
    const L = rf.located;
    const T = rf.eye;
    if (!L || !T?.portal || L === T || sameRig(L.rig, T.rig)) return rf;
    const r = remapViews(entries, L.portal, T.portal, this._eyeMap);
    if (!r) return rf;
    rf.remapped = true;
    rf.entries = r;
    rf.cull.length = r.length;
    for (let i = 0; i < r.length; i++) {
      const c = (rf.cull[i] ||= {});
      c.proj = r[i].proj;
      c.pose = r[i].viewInv;
      c.x = r[i].x;
      c.y = r[i].y;
      c.width = r[i].width;
      c.height = r[i].height;
      c.node = null;
    }
    nodePose(T.portal, r[0].eye, rf.node);
    rf.cull[0].node = rf.node; // a rigid pose for a camera NODE (the views are affine)
    return rf;
  }

  /**
   * The mono/capture camera as a lens frame, for the live outgoing's rig chain
   * (./inline3d-splat-live.js): the rig node's matrix, the camera pose in rig space, the
   * convergence distance c (along the view axis to the focus, which the pivot puts at the orbit
   * centre) and t = tan(vertical fov / 2).
   */
  lensFrame() {
    const pose = Float64Array.from(this.mono.pose);
    const o = this._orbitCentre;
    const fz = o.z + this._liveDepthOffset();
    let c = -((o.x - pose[12]) * pose[8] + (o.y - pose[13]) * pose[9] + (fz - pose[14]) * pose[10]);
    if (!(c > 1e-6)) c = 1;
    return { rig: this.rigMatrix(), pose, c, t: Math.tan((this.mono.fov * DEG) / 2) };
  }

  /**
   * One camera's eye views as the engine composes them this frame (RenderView.updateTransforms:
   * the camera node's PARENT world transform · each view's pose), packed for the wavefront's cull
   * (EFFECTS.wipecull): V = the view matrix, X / W = rows 0 and 3 of proj · V, K = (the engine's
   * focal f = viewport width · proj[0], 1 / viewport width, the view's squared scale). `into` is
   * reused frame to frame. Null when a matrix is singular.
   */
  cullViews(cam, entries, rect, into = []) {
    const parent = cam?.parent?.getWorldTransform?.()?.data ?? null;
    // A camera drawing remapped views (./inline3d-splat-rig-map.js) publishes them as _dxrViews.
    if (cam?._dxrViews?.length === entries.length) entries = cam._dxrViews;
    into.length = entries.length;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const V = mat4Invert(parent ? mat4Mul(parent, e.pose) : e.pose);
      if (!V) return null;
      const C = mat4Mul(e.proj, V);
      const w = Math.max(1, rect(e)[2]);
      const o = (into[i] ||= { V: new Float32Array(16), X: new Float32Array(4), W: new Float32Array(4), K: new Float32Array(4) });
      o.V.set(V);
      o.X[0] = C[0]; o.X[1] = C[4]; o.X[2] = C[8]; o.X[3] = C[12];
      o.W[0] = C[3]; o.W[1] = C[7]; o.W[2] = C[11]; o.W[3] = C[15];
      o.K[0] = w * e.proj[0];
      o.K[1] = 1 / w;
      // The view's largest column scale² (1 for a rigid view; a remapped view is affine).
      o.K[2] = Math.max(V[0] * V[0] + V[1] * V[1] + V[2] * V[2], V[4] * V[4] + V[5] * V[5] + V[6] * V[6], V[8] * V[8] + V[9] * V[9] + V[10] * V[10]);
      o.K[3] = 0;
    }
    return into;
  }

  /** Can this tile render a live outgoing asset (the single-camera RenderView path)? */
  get canLiveOutgoing() {
    return LiveOutgoing.supported(this);
  }

  /** Start rendering `entity` live into its own target (see ./inline3d-splat-live.js). */
  startLiveOutgoing(entity, oldFrame) {
    this._live ||= new LiveOutgoing(this);
    return this._live.start(entity, oldFrame) ? this._live : null;
  }

  /**
   * Diagnostics: what the transition overlay puts on screen this frame — 'none', or the 'frozen'
   * capture / the 'live' outgoing target with `w`, the share of the picture it covers (the wipe's
   * uncommitted part times the lerp weight).
   */
  diagImageState() {
    const st = this._snapState;
    if (!st || !(st.alpha > 0)) return { overlay: 'none', w: 0 };
    const left = st.wipe < -1 ? 1 : Math.min(1, Math.max(0, 1 - st.wipe));
    return { overlay: st.live ? 'live' : 'frozen', w: st.alpha * left };
  }

  /** Pre-sort the live outgoing camera on `entity` before a swap (see LiveOutgoing.warm). */
  warmLiveOutgoing(entity) {
    this._live ||= new LiveOutgoing(this);
    return this._live.warm(entity);
  }

  /**
   * Resolves true once the pre-sorted live manager has drawn a sorted frame, false after
   * `timeoutMs` (a hidden tab, a stalled sorter) or once the pre-sort was dropped.
   */
  liveWarmed(timeoutMs = 1500) {
    const live = this._live;
    if (!live?.warming) return Promise.resolve(false);
    if (live.warmReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const end = (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      };
      const timer = setTimeout(() => end(false), timeoutMs);
      this._hooks.push(() => {
        if (done) return false;
        if (this._disposed || !live.warming) return end(false), false;
        if (live.warmReady) return end(true), false;
        return true;
      });
    });
  }

  /** Drop a pre-sort that is not going to become a live window. */
  cancelLiveWarm() {
    this._live?.cancelWarm();
  }

  /** End the live window: overlay back on the frozen capture, camera off, target freed. */
  stopLiveOutgoing() {
    if (!this._live?.active) return;
    this.setSnapshotSource(null);
    this._live.stop();
  }

  /**
   * A transition has ended: free the frozen frame's texture (7 MB at 2560×720; it used to stay
   * allocated until the next swap). The overlay quads stay, hidden; the next capture makes a new
   * texture.
   */
  releaseSnapshot() {
    const s = this._snap;
    if (!s?.tex) return;
    for (const p of s.parts || []) p.mi.visible = false;
    s.rt?.destroy?.();
    s.tex.destroy?.();
    s.rt = s.tex = null;
    s.w = s.h = 0;
  }

  /** How many eye viewports sit side by side in the buffer right now (1 in mono). */
  get viewsAcross() {
    return this._mode === '3d' && this._lastGood ? this._lastGood.entries.length : 1;
  }

  _destroySnapshot() {
    const s = this._snap;
    if (!s) return;
    this._snap = null;
    if (s.parts) {
      this.app?.scene?.layers?.getLayerById(this.pc.LAYERID_UI)?.removeMeshInstances?.(s.parts.map((p) => p.mi));
      s.parts[0].mi.mesh?.destroy?.();
    }
    s.rt?.destroy?.();
    s.tex?.destroy?.();
  }

  /** Read back what the tick just did. Cheap: two numbers off the renderer. */
  _afterTick() {
    if (this._captureWaiters.length) this._doCapture();
    const n = this.app?.renderer?._gsplatCount ?? 0;
    this.resident = n;
    if (n > this.peakResident) this.peakResident = n;
    if (n > 0 && this.firstFrameAt === null) this.firstFrameAt = now();
    if (n > 0 && !this._centresChecked) {
      const xyz = this.centres?.();
      if (xyz?.length) {
        this._centresChecked = true;
        if (centresAreBlank(xyz)) warnUnsorted(this.app?.graphicsDevice?.gl);
      }
    }
  }

  /** A camera entity under the rig node. Tonemapping OFF: splat colours are already display-referred. */
  _makeCamera(name, rect) {
    const pc = this.pc;
    const e = new pc.Entity(name, this.app);
    e.addComponent('camera', {
      clearColor: this.clearColor ? new pc.Color(this.clearColor[0], this.clearColor[1], this.clearColor[2], this.clearColor[3]) : new pc.Color(0, 0, 0, 0),
      nearClip: MONO_NEAR,
      farClip: MONO_FAR,
      fov: MONO_FOV,
      ...(rect ? { rect } : {}),
    });
    // No sky unless the page asked (see the constructor): the image-based lighting a page sets
    // still lights its meshes — only the BACKGROUND the sky layer would draw is dropped.
    if (!this.sky && Array.isArray(e.camera.layers)) {
      e.camera.layers = e.camera.layers.filter((id) => id !== pc.LAYERID_SKYBOX);
    }
    // The engine's default camera tonemap is LINEAR, which routes every splat colour through
    // decodeGamma → toneMap → gammaCorrectOutput. Spark writes the stored colour straight out;
    // NONE is the same thing here (GAMMA_SRGB alone leaves a gamma-space colour untouched).
    e.camera.toneMapping = TONE_MAPPINGS[this.toneMapping] ? pc[TONE_MAPPINGS[this.toneMapping]] ?? pc.TONEMAP_NONE : pc.TONEMAP_NONE;
    if (this.sceneColor) e.camera.renderSceneColorMap = true;
    this.rigNode.addChild(e);
    return e;
  }

  /** Add the loaded asset as the splat entity. */
  addSplatAsset(asset) {
    const pc = this.pc;
    const e = new pc.Entity('inline3d-splat', this.app);
    e.addComponent('gsplat', { asset });
    if (this.flipY) e.setLocalEulerAngles(180, 0, 0);
    this.content.addChild(e);
    this.splat = e;
    return e;
  }

  /**
   * The content root: the entity the splat hangs under, in the splat's CONTENT space (engine
   * world — the flip lives on each splat entity, not here). A page may add its own entities under
   * it through `handle.engine.root`; they are destroyed with the app.
   */
  get content() {
    if (!this._content && this.app) {
      this._content = new this.pc.Entity('inline3d-content', this.app);
      this.app.root.addChild(this._content);
    }
    return this._content;
  }

  // ── internals ──

  _placeMonoForFit() {
    // SceneViewer.fitTo: distance to make the frustum exactly vH tall at z = 0, looking down −z.
    if (this.mono.capture || this.pageCamera) return;
    const d = (0.5 * this.vH) / Math.tan((this.mono.fov * DEG) / 2);
    this.mono.pose = poseMatrix([0, 0, d], [0, 0, 0, 1]);
  }

  _updateMonoProjection() {
    const box = this.canvas.getBoundingClientRect();
    const aspect = box.height > 0 ? box.width / box.height : 1;
    this.boxAspect = aspect; // setVideo's plane reads it per frame (no layout read in the draw)
    // and this, for its on-screen rect: a NEW object only when the size changed (the plane's rect
    // check compares identity, so an unchanged frame allocates nothing).
    if (!this.boxCss || this.boxCss.w !== (box.width || 0) || this.boxCss.h !== (box.height || 0)) this.boxCss = { w: box.width || 0, h: box.height || 0 };
    if (this.mono.capture) {
      captureProjection(this.mono.capture, aspect, this.mono.near, this.mono.far, this.mono.proj, this.captureFit);
      if (this.captureFit !== 'height') {
        const fov = captureVerticalFovDeg(this.mono.capture, aspect, this.mono.near, this.captureFit);
        if (fov !== this.mono.fov) {
          this.mono.fov = fov;
          this.onCaptureFov?.();
        }
      }
    } else perspectiveFov(this.mono.fov, aspect, this.mono.near, this.mono.far, this.mono.proj);
  }

  /**
   * handle.setViewOffset — a normalised eye offset in the mono camera's plane (see offsetMonoView),
   * clamped to the unit disc. Mono only: in woven 3D the head tracker owns the eyes and this is
   * stored but not drawn; on controls:'page' the page owns the camera and it is ignored. A snap,
   * like setPose, so the page eases it (and the frame loop draws it next frame).
   */
  setViewOffset(x, y) {
    const r = Math.hypot(x, y);
    const k = r > 1 ? 1 / r : 1;
    this._viewOffset[0] = x * k;
    this._viewOffset[1] = y * k;
  }

  /** The mono camera as drawn: the offset one when setViewOffset is engaged, else mono itself. */
  _monoView() {
    const m = this.mono;
    const [ox, oy] = this._viewOffset;
    if (this.pageCamera || (!ox && !oy)) return { proj: m.proj, pose: m.pose };
    const o = this._orbitCentre;
    const p = m.pose;
    // The focus's distance along the view axis (−z): the pivot puts it at the orbit centre.
    const c = -((o.x - p[12]) * p[8] + (o.y - p[13]) * p[9] + (o.z + this._liveDepthOffset() - p[14]) * p[10]);
    return offsetMonoView(p, m.proj, ox, oy, c, this.orbitMaxDeg, this._offPose, this._offProj)
      ? { proj: this._offProj, pose: this._offPose }
      : { proj: m.proj, pose: m.pose };
  }

  _drawMono() {
    const c = this.canvas;
    this._monoEntry ||= [{ proj: this.mono.proj, pose: this.mono.pose, x: 0, y: 0, width: 0, height: 0 }];
    const e = this._monoEntry[0];
    const v = this._monoView();
    e.proj = v.proj;
    e.pose = v.pose;
    const b = this._bufScale();
    e.width = b.w || c.width;
    e.height = b.h || c.height;
    this._drawEntries(this._monoEntry, null);
  }

  /**
   * Put these views on the canvas: N RenderViews on the one camera (or N cameras), then one
   * engine tick. Every entry is {proj, pose, x, y, width, height} in BUFFER pixels.
   */
  _drawEntries(entries, cache) {
    // `_drawing` is what _resizeNow checks: never reallocate the buffer under a running render.
    if (this._drawing) return this._drawEntriesInner(entries, cache);
    this._drawing = true;
    try {
      return this._drawEntriesInner(entries, cache);
    } finally {
      this._drawing = false;
    }
  }

  _drawEntriesInner(entries, cache) {
    const app = this.app;
    if (!app || !this.pc) return false;
    const pc = this.pc;
    const { b, sx: fx, sy: fy } = this._entryScale(cache);
    const ds = this._activeDrawScale();
    const sx = fx * ds;
    const sy = fy * ds;
    if (this.pageCamera) {
      // The page's near/far join the caller's nearClip/farClip as a floor and a cap: only the
      // depth mapping moves, the runtime's frustum (fov, skew, principal point) stays untouched.
      const p = this.page;
      const nf = this.nearClip !== null ? Math.max(this.nearClip, p.near) : p.near;
      const fc = this.farClip !== null ? Math.min(this.farClip, p.far) : p.far;
      for (const e of entries) clampProjectionDepth(e.proj, nf, fc);
    } else if (this.nearClip !== null || this.farClip !== null) {
      for (const e of entries) clampProjectionDepth(e.proj, this.nearClip, this.farClip);
    }
    const rect = (e) =>
      sx !== 1 || sy !== 1
        ? [Math.round(e.x * sx), Math.round(e.y * sy), Math.max(1, Math.round(e.width * sx)), Math.max(1, Math.round(e.height * sy))]
        : [e.x, e.y, e.width, e.height];

    if (this._viewPath === 'renderview') {
      const rvs = this._views;
      if (rvs.length !== entries.length) {
        rvs.length = 0;
        for (let i = 0; i < entries.length; i++) rvs.push(new pc.RenderView());
        this.eye.camera.camera.xrViews = rvs.slice();
      }
      // The current photo through ITS rig (the last declared): the views are remapped only while
      // they were located for another one (a declaration still in flight, ./inline3d-splat-rig-map.js).
      const rf = this._mapViews(entries, cache ? cache.rigAt : null);
      const eyeViews = rf.remapped ? rf.entries : null;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (eyeViews) rvs[i].setView(eyeViews[i].proj, eyeViews[i].viewInv, eyeViews[i].view);
        else rvs[i].setView(e.proj, e.pose);
        const [x, y, w, h] = rect(e);
        rvs[i].setViewport(x, y, w, h);
      }
      this.eye._dxrViews = eyeViews ? rf.cull : null;
      // LOD and FOV-compensation read camera.fov/near/far, which under xrViews come from the
      // XR properties — the frustum the views actually have, as XrManager does it.
      const f = frustumFromProjection(entries[0].proj);
      const key = `${f.fov.toFixed(4)}|${f.aspectRatio.toFixed(4)}|${f.nearClip}|${f.farClip}`;
      if (key !== this._frustumKey) {
        this._frustumKey = key;
        this.eye.camera.camera.setXrProperties({ ...f, horizontalFov: false });
      }
      // The camera NODE drives the sort direction and LOD distance; the views ignore it (they
      // compose the node's PARENT with their own pose). Park it on the first eye.
      placeNode(this.eye, eyeViews ? rf.node : entries[0].pose);
      // setSource's live outgoing: the same views on its own camera (through ITS photo's rig),
      // into its own target.
      if (this._live?.active || this._live?.warming) this._live.sync(entries, rect, f, rf);
      // setSource's wavefront: this frame's eye views, as the engine is about to compose them.
      this.onBeforeRender?.(entries, rect);
      // handle.setLayerRig: the display / post run cameras, on the same views (display: rounded).
      if (this.layerRigs) {
        this.layerRigs.frame(eyeViews ? rf.cull : entries, rect, f, eyeViews ? rf.eye.rig : rf.located ? rf.located.rig : cache ? cache.rig : null, {
          located: this.rigTrack && entries.length > 1 ? !!rf.located : null,
          residual: this.rigTrack?.lastResidual ?? null,
        });
      }
    } else {
      // Fallback: one camera per view, `rect` + `calculateProjection`.
      const cams = this._views;
      while (cams.length < entries.length) {
        const cam = this._makeCamera(`inline3d-eye-${cams.length}`, new pc.Vec4(0, 0, 1, 1));
        cam._dxrProj = new Float64Array(16);
        cam.camera.calculateProjection = (out) => out.set(cam._dxrProj);
        // Every camera clears its OWN rect: the WebGL device keeps SCISSOR_TEST on and scissors
        // to the camera rect, so a clear cannot wipe the neighbouring eye.
        cams.push(cam);
      }
      for (let i = 0; i < cams.length; i++) cams[i].enabled = i < entries.length;
      if (this._budgetViews !== entries.length) {
        // One manager per enabled camera here, each reading the scene budget: split it.
        this._budgetViews = entries.length;
        this._applyBudget();
      }
      const W = b.w || 1;
      const H = b.h || 1;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const cam = cams[i];
        cam._dxrProj.set(e.proj);
        const f = frustumFromProjection(e.proj);
        cam.camera.fov = f.fov;
        cam.camera.nearClip = f.nearClip;
        cam.camera.farClip = f.farClip;
        const [x, y, w, h] = rect(e);
        cam.camera.rect = new pc.Vec4(x / W, y / H, w / W, h / H);
        placeNode(cam, e.pose);
      }
      // handle.setLayerRig on the N-camera path: N display / post cameras mirroring these, the
      // views as located (this path draws the photo through them too — no remap here).
      if (this.layerRigs) {
        const rf = this._mapViews(entries, cache ? cache.rigAt : null);
        this.layerRigs.frame(entries, rect, null, rf.located ? rf.located.rig : cache ? cache.rig : null, {
          located: this.rigTrack && entries.length > 1 ? !!rf.located : null,
          residual: this.rigTrack?.lastResidual ?? null,
        });
      }
    }
    this._updateFeather(entries[0].width * sx, entries[0].height * sy);
    // handle.makeSbsMaterial: the eye split, scene-wide (a material only declares the uniform).
    const split = eyeSplit(entries, rect);
    if (split !== this._eyeSplit) {
      this._eyeSplit = split;
      app.graphicsDevice?.scope?.resolve?.(EYE_SPLIT_UNIFORM)?.setValue(split);
    }
    // handle.setVideo's plane: size, eye split, and a new frame's upload (./inline3d-splat-video.js).
    this._videoPlane?.beforeDraw(entries, rect);
    // cursor: 'depth' — place the sprite and queue its lines for the tick below (no-op unless opted in).
    this.cursorDepth?.frame(entries, this._frameLayer);
    app.tick(now());
    if (ds !== 1) this._stretchEyes(entries, rect, fx, fy);
    this._afterTick();
    return true;
  }

  /**
   * Draw each eye at `s` (0..1] of its size in the store and stretch it back, instead of resizing the
   * canvas: the browser never gets a new buffer, so a change cannot leave it without one for a frame.
   * Costs two blits an eye. Needs a WebGL2 context without antialiasing (a scaled blit cannot write
   * to a multisampled canvas). @returns {boolean} false: not possible here, resize instead.
   */
  setDrawScale(s) {
    const gl = this.app?.graphicsDevice?.gl;
    if (s !== 1 && (!gl?.blitFramebuffer || gl.getContextAttributes?.()?.antialias)) return false;
    this._drawScale = s;
    return true;
  }

  /** Transitions sample the whole store at gl_FragCoord (FRAME_SNAPSHOT, the live outgoing): full size then. */
  _activeDrawScale() {
    const busy = this._captureWaiters.length || this._hooks.length || this._live?.active || this._live?.warming;
    return busy ? 1 : this._drawScale;
  }

  _stretchEyes(entries, rect, fx, fy) {
    const device = this.app.graphicsDevice;
    const gl = device.gl;
    const [, , w, h] = rect(entries[0]);
    let t = this._stretch;
    if (!t || t.gl !== gl || t.w !== w || t.h !== h) {
      if (!t || t.gl !== gl) t = this._stretch = { gl, fb: gl.createFramebuffer(), rb: gl.createRenderbuffer(), w: 0, h: 0 };
      gl.bindRenderbuffer(gl.RENDERBUFFER, t.rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.getContextAttributes().alpha === false ? gl.RGB8 : gl.RGBA8, w, h);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, t.rb);
      t.w = w;
      t.h = h;
    }
    // The engine keeps the scissor on, and a blit honours it. One eye at a time through a buffer of
    // its own size, so the linear filter never mixes the two eyes at their shared edge. Last eye
    // first: stretched, the left one reaches over the place where the right one was drawn.
    gl.disable(gl.SCISSOR_TEST);
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      const [x, y] = rect(e);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.fb);
      gl.blitFramebuffer(x, y, x + w, y + h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.fb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      const X = Math.round(e.x * fx);
      const Y = Math.round(e.y * fy);
      gl.blitFramebuffer(0, 0, w, h, X, Y, X + Math.round(e.width * fx), Y + Math.round(e.height * fy), gl.COLOR_BUFFER_BIT, gl.LINEAR);
    }
    gl.enable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, device.activeFramebuffer ?? null);
  }

  _cacheGood(views, vps) {
    const el = this.canvas;
    let g = this._lastGood;
    if (!g || g.entries.length !== views.length) {
      g = this._lastGood = { entries: [], bufW: 0, bufH: 0 };
      for (let i = 0; i < views.length; i++) {
        g.entries.push({ proj: new Float32Array(16), pose: new Float32Array(16), x: 0, y: 0, width: 0, height: 0 });
      }
    }
    g.bufW = el.width || 0;
    g.bufH = el.height || 0;
    g.boxAspect = this.boxAspect || 0; // the CSS shape these views were located for (see _replayLastGood)
    g.rig = this._rigSnap ? { ...this._rigSnap } : null; // a replay re-uses the rig of its views
    g.rigAt = this._rigAtPull ?? null;
    for (let i = 0; i < views.length; i++) {
      const e = g.entries[i];
      const vp = vps[i];
      e.proj.set(views[i].projectionMatrix);
      e.pose.set(views[i].transform.matrix);
      e.x = vp.x;
      e.y = vp.y;
      e.width = vp.width;
      e.height = vp.height;
    }
  }

  /**
   * A session frame that cannot draw its own views still PRESENTS: the last good frame, or —
   * before there is one — the mono camera into both halves (flat, the subject if loaded, else
   * the clear colour). A woven canvas that is not redrawn can drop out of the frame the
   * compositor aggregates (woven-canvas-rules, "redraw every frame"), and a load-fallback frame
   * before the first stereo one is exactly when no cache exists. The only frame this cannot
   * cover is one before the engine has attached: there is no GL context yet, and creating one
   * here would create it with the wrong attributes.
   */
  _replayOrFlat() {
    return this._replayLastGood() || this._drawFlatPair();
  }

  _drawFlatPair() {
    if (this._disposed || !this.app || !this.pc) return false;
    const b = this._bufScale();
    const W = b.w || this.canvas.width;
    const H = b.h || this.canvas.height;
    if (!(W > 1) || !(H > 0)) return false;
    const half = Math.floor(W / 2);
    const v = this._monoView();
    const pair = (this._flatPair ||= [0, 1].map(() => ({ proj: null, pose: null, x: 0, y: 0, width: 0, height: 0 })));
    for (let i = 0; i < 2; i++) {
      const e = pair[i];
      e.proj = v.proj;
      e.pose = v.pose;
      e.x = i * half;
      e.y = 0;
      e.width = half;
      e.height = H;
    }
    return this._drawEntries(pair, null);
  }

  _replayLastGood() {
    const g = this._lastGood;
    if (!g || this._disposed) return false;
    // A box whose aspect changed since the cache (a CSS resize replayed before the runtime has
    // located views for the new rect): the cached frustum was built for the OLD shape, and the
    // viewports map onto the new buffer proportionally, so the picture would be stretched by
    // exactly the aspect ratio change. Widen (or narrow) the frustum by the same factor —
    // dividing the projection's x row by it — so the replayed frame keeps its proportions. One
    // frame's approximation: the next located views carry the true frustum for the new window.
    const f = g.boxAspect > 0 && this.boxAspect > 0 ? this.boxAspect / g.boxAspect : 1;
    if (Math.abs(f - 1) < 1e-6) return this._drawEntries(g.entries, g);
    const fixed = (this._aspectFixed ||= []);
    fixed.length = g.entries.length;
    for (let i = 0; i < g.entries.length; i++) {
      const e = g.entries[i];
      const o = (fixed[i] ||= { proj: new Float32Array(16), pose: null, x: 0, y: 0, width: 0, height: 0 });
      o.proj.set(e.proj);
      o.proj[0] /= f;
      o.proj[4] /= f;
      o.proj[8] /= f;
      o.proj[12] /= f;
      o.pose = e.pose;
      o.x = e.x;
      o.y = e.y;
      o.width = e.width;
      o.height = e.height;
    }
    return this._drawEntries(fixed, g);
  }

  /**
   * The observer's resize, synchronous. Two cases still take the debounced path instead: a call
   * that arrives while this viewer is already resizing (re-entrancy: setting canvas.width can
   * queue more observer work), and one that arrives while it is drawing (a nested dispatch from
   * inside the engine's tick). Reallocating the drawing buffer under a running render would
   * leave that render half on a cleared store.
   */
  _resizeNow() {
    if (this._disposed) return;
    if (this._inResize || this._drawing) {
      this._scheduleResize();
      return;
    }
    this._resizePending = false; // this run supersedes a debounced one already queued
    this._inResize = true;
    try {
      this._resize();
    } finally {
      this._inResize = false;
    }
  }

  _scheduleResize() {
    if (this._disposed || this._resizePending) return;
    this._resizePending = true;
    const run = () => {
      if (!this._resizePending) return;
      this._resizePending = false;
      this._resize();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else run();
  }

  /** SceneViewer._resize: double-width in 3D, 1:1 in mono, non-destructive, repaint after. */
  _resize() {
    if (this._disposed) return;
    const box = this.canvas.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    const ratio = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    const limits = glBufferLimits(this.app?.graphicsDevice?.gl) || probeBufferLimits();
    const cols = this._mode === 'mono' ? 1 : 2;
    const boxKey = `${box.width}|${box.height}|${ratio}|${this._mode}`;
    if (boxKey !== this._boxKey) {
      // A new window size moves every projection: not a viewer jump. A new render scale moves none.
      this.viewerEase?.reset();
      this._boxKey = boxKey;
      /** The highest render scale this device's buffer limit allows for this box. */
      this.scaleCap = clampEyeBuffer(Math.max(1, Math.round(box.width * ratio)), Math.max(1, Math.round(box.height * ratio)), limits, { cols }).scale;
      this.boxPx = box.width * box.height * ratio * ratio;
      this.onBoxChange?.({ mode: this._mode, px: this.boxPx });
    }
    const dpr = ratio * this.renderScale;
    // Clamp to the device's GL limits BEFORE sizing (./inline3d-buffer-limit.js). Measured on an
    // Adreno 740 tablet: MAX_TEXTURE_SIZE 4096, a 5120-wide request silently became a 4096-wide
    // drawing buffer, getViewport() still split 5120, and the eye boundary sat at 62.5%.
    const c = clampEyeBuffer(
      Math.max(1, Math.round(box.width * dpr)),
      Math.max(1, Math.round(box.height * dpr)),
      limits,
      { cols },
    );
    this._noteClamp(c);
    const bufW = c.bufW;
    const h = c.bufH;
    this._updateMonoProjection();
    const el = this.canvas;
    if (el.width === bufW && el.height === h) {
      this._bufScale(); // unchanged; still name a browser-side clamp (once)
      return;
    }
    el.width = bufW;
    el.height = h;
    this._bufScale(); // warns once if the browser clamped anyway
    if (this._mode === 'mono') this._drawMono();
    else this._replayLastGood();
  }

  /** The renderScale in force: the request times the device-limit clamp (SceneViewer's twin). */
  get effectiveRenderScale() {
    return this.renderScale * this._drawScale * this._bufClamp;
  }

  _noteClamp(c) {
    this._bufClamp = c.scale;
    if (c.clamped && !this._warnedBufClamp) {
      this._warnedBufClamp = true;
      console.warn(clampWarning(this.logTag, c, this.renderScale));
    }
  }

  /**
   * How a frame's entries map into the buffer. Entries are in canvas-attribute px (getViewport()
   * splits canvas.width), cached with that size; they are drawn into the REAL drawing buffer.
   * Identity unless a resize happened since the cache or the browser clamped the buffer behind
   * the SDK (the device-limit clamp in _resize normally prevents that).
   */
  _entryScale(cache) {
    const b = this._bufScale();
    const sx = cache && cache.bufW > 0 && b.w ? b.w / cache.bufW : 1;
    const sy = cache && cache.bufH > 0 && b.h ? b.h / cache.bufH : 1;
    return { b, sx, sy };
  }

  /** The real drawing buffer vs canvas.width/height; warns once per viewer on a mismatch. */
  _bufScale() {
    const el = this.canvas;
    const b = bufferScale(el, this.app?.graphicsDevice?.gl || null);
    if (b.mismatch && !this._warnedBufMismatch) {
      this._warnedBufMismatch = true;
      console.warn(mismatchWarning(this.logTag, el, b));
    }
    return b;
  }

  _tick() {
    const t = now();
    const dt = this._lastTick ? Math.min((t - this._lastTick) / 1000, MAX_DT_S) : 0;
    this._lastTick = t;
    // The idle turntable waits out a drag AND its relax, then the usual idle delay.
    if (this.idleSpin && !this._reduceMotion && !this._orbitMode && t - this._lastInput > IDLE_DELAY_MS) {
      this._targetYaw += this.idleSpin * dt;
    }
    const k = dt > 0 ? 1 - Math.pow(DAMP_BASE, dt) : 1;
    // Orbit easing: k = 1 − exp(−dt/τ), τ per phase; no time elapsed, no motion.
    const tau = this._orbitMode === 'drag' ? this.orbitEase.drag : this._orbitMode === 'rest' ? this.orbitEase.rest : 0;
    const ko = tau > 0 ? (dt > 0 ? 1 - Math.exp(-dt / tau) : 0) : k;
    this._yaw += (this._targetYaw - this._yaw) * ko;
    this._pitch += (this._targetPitch - this._pitch) * ko;
    // Roll has no drag / relax phase (only the hands and setPose write it): the ordinary damping.
    if (this._roll !== this._targetRoll) this._roll += (this._targetRoll - this._roll) * k;
    if (
      this._orbitMode === 'rest' &&
      Math.abs(this._targetYaw - this._yaw) < 0.01 &&
      Math.abs(this._targetPitch - this._pitch) < 0.01
    ) {
      this._orbitMode = null; // at rest: the ordinary damping (and the idle turntable) take over
    }
    // Zoom relax: the wheel has gone idle (or the pinch ended) away from rest — head home.
    if (
      this.zoomOpts.relax &&
      !this._zoomMode &&
      !this._pinching &&
      t - this._lastWheel > ZOOM_WHEEL_IDLE_MS &&
      Math.abs(this._targetZoom - this._restZoom) > 1e-6
    ) {
      this._targetZoom = this._restZoom;
      this._zoomMode = 'rest';
    }
    // Relaxing eases with τ = zoomOpts.ease (the orbit's 0.6 s by default); the wheel's own
    // damping otherwise. Both in log space, so 2× → 1× reads like 1× → ½×.
    if (this._zoomMode === 'rest') {
      // The exponential (τ = zoomOpts.ease) with a landing floor: it never moves slower than
      // ZOOM_RELAX_MIN_RATE (log-zoom per second), so it ARRIVES — 2× is home in ≈3 s — instead of
      // creeping in forever or popping at a snap. Above ~1 % from home the floor never binds.
      const gap = Math.log(this._targetZoom / this._zoom);
      const ko = dt > 0 ? 1 - Math.exp(-dt / this.zoomOpts.ease) : 0;
      const step = Math.min(Math.abs(gap), Math.max(Math.abs(gap) * ko, ZOOM_RELAX_MIN_RATE * dt));
      if (Math.abs(gap) - step < 1e-6) {
        this._zoom = this._targetZoom;
        this._zoomMode = null;
      } else {
        this._zoom *= Math.exp(Math.sign(gap) * step);
      }
    } else if (Math.abs(this._targetZoom - this._zoom) > 1e-4) {
      this._zoom *= Math.pow(this._targetZoom / this._zoom, k);
    } else {
      this._zoom = this._targetZoom;
    }
    this._easeFocus();
    this._applyTransform();
    if (this._hooks.length) {
      // A hook may push another (the crossfade schedules the release): run a snapshot, keep both.
      const run = this._hooks;
      this._hooks = [];
      const keep = run.filter((h) => h(t) !== false);
      this._hooks = keep.concat(this._hooks);
    }
    // Splat effects (./inline3d-splat-effects.js): clocks + uniforms, before the engine renders.
    this.onEffectsTick?.(t);
    this.onTick?.();
  }

  /**
   * The eyes' frame in WORLD (content) space, for effects keyed on "where the viewer is":
   * `origin` = the midpoint of the eyes drawn last (the mono camera in 2D), `axis`/`right`/`up` =
   * the first eye's forward/right/up, `tanHalfFovX` / `tanHalfFovY` its lens half-extents.
   */
  eyeFrame() {
    const R = this.rigMatrix();
    const es = this._mode === '3d' && this._lastGood ? this._lastGood.entries : [this._monoView()];
    const o = [0, 0, 0];
    for (const e of es) {
      const M = mat4Mul(R, e.pose);
      o[0] += M[12] / es.length;
      o[1] += M[13] / es.length;
      o[2] += M[14] / es.length;
    }
    const M = mat4Mul(R, es[0].pose);
    const unit = (x, y, z) => {
      const l = Math.hypot(x, y, z) || 1;
      return [x / l, y / l, z / l];
    };
    const p0 = es[0].proj?.[0];
    const Mn = mat4Mul(R, es[es.length - 1].pose);
    return {
      origin: o,
      // first ↔ last eye, world units (0 in 2D)
      separation: es.length > 1 ? Math.hypot(Mn[12] - M[12], Mn[13] - M[13], Mn[14] - M[14]) : 0,
      axis: unit(-M[8], -M[9], -M[10]),
      right: unit(M[0], M[1], M[2]),
      up: unit(M[4], M[5], M[6]),
      tanHalfFovX: p0 > 0 ? 1 / p0 : 0.5,
      tanHalfFovY: es[0].proj?.[5] > 0 ? 1 / es[0].proj[5] : 0,
    };
  }

  /**
   * The MONO camera's frame in WORLD (content) space — the rig the page declared, not the tracked
   * eyes: `origin`, unit `axis`/`right`/`up`, and `scale` = world units per rig unit (the rig
   * node's uniform scale). The depth envelope keys on it, so it holds still under head motion.
   */
  monoFrame() {
    const M = mat4Mul(this.rigMatrix(), this.mono.pose);
    const len = (x, y, z) => Math.hypot(x, y, z) || 1;
    const sx = len(M[0], M[1], M[2]);
    const sy = len(M[4], M[5], M[6]);
    const sz = len(M[8], M[9], M[10]);
    return {
      origin: [M[12], M[13], M[14]],
      axis: [-M[8] / sz, -M[9] / sz, -M[10] / sz],
      right: [M[0] / sx, M[1] / sx, M[2] / sx],
      up: [M[4] / sy, M[5] / sy, M[6] / sy],
      scale: Math.cbrt(sx * sy * sz),
    };
  }

  _easeFocus() {
    if (this._focusSettled) return;
    const f = this._focus;
    const t = this._targetFocus;
    const dx = t.x - f.x, dy = t.y - f.y, dz = t.z - f.z;
    if (dx * dx + dy * dy + dz * dz < 1e-10) {
      f.x = t.x; f.y = t.y; f.z = t.z;
      this._focusSettled = true;
    } else {
      f.x += dx * FOCUS_EASE; f.y += dy * FOCUS_EASE; f.z += dz * FOCUS_EASE;
    }
    this._applyFocus();
    this.onFocusChange?.(f);
  }

  _applyFocus() {
    const f = this._focus;
    const c = this._orbitCentre;
    c.x = this._focusRecentres ? 0 : f.x;
    c.y = this._focusRecentres ? 0 : f.y;
    c.z = this._focusRecentres ? 0 : f.z;
  }

  /** The pose state as pivotMatrix()'s arguments. */
  pivotState() {
    const f = this._focus;
    const o = this._orbitCentre;
    return {
      yaw: this._yaw,
      pitch: this._pitch,
      roll: this._roll,
      scale: this._fitScale * this._zoom,
      focus: [f.x, f.y, f.z],
      orbitCentre: [o.x, o.y, o.z],
      depthOffset: this._liveDepthOffset(),
    };
  }

  /**
   * The display-space depth slide in force: the author's `depthOffset` plus the framing's
   * screen-plane slide (fitTo's `screenPlaneZ`, which scales with fit × zoom). Equal to
   * `depthOffset` for every subject framed without `screenPlaneZ`.
   */
  _liveDepthOffset() {
    return this._depthOffset + this._screenPlaneShift * this._fitScale * this._zoom;
  }

  /**
   * THE ONLY WRITER of the rig node (the 1.7 ownership rule: the tick owns the pivot). The rig
   * node carries the inverse pivot, so the eyes move and the splat stays put.
   */
  _applyTransform() {
    if (this._glass) this._screenPlaneShift = -this._glass.depthAt(this._yaw, this._pitch);
    if (!this.rigNode) return;
    const trs = this.pageCamera ? pageRigTRS(this.page.matrix, this.flipY) : pivotInverseTRS(this.pivotState());
    this.rigNode.setLocalPosition(trs.position[0], trs.position[1], trs.position[2]);
    this.rigNode.setLocalRotation(trs.rotation[0], trs.rotation[1], trs.rotation[2], trs.rotation[3]);
    this.rigNode.setLocalScale(trs.scale, trs.scale, trs.scale);
  }

  /**
   * The built-in orbit: TILT-AND-RELAX, not SceneViewer's cumulative turntable drag.
   *
   * The drag is a FRACTION of the canvas box (dx = Δx / width, dy = Δy / height, measured from
   * the press), so a tablet thumb-swipe and a mouse agree whatever the tile's pixel size. The
   * target is ABSOLUTE from the press — rest + clamp(dx · 2·max, ±max) — so a half-width swipe
   * reaches the cap (orbitMaxDeg, 15° by default). +dx ⇒ +yaw and +dy ⇒ +pitch, SceneViewer's
   * signs (the near face follows the pointer). Release relaxes back to the rest pose — the pose
   * the press started from, which is yaw = pitch = 0 for a page that never setPose'd — rather
   * than snapping. `pitchLimit` still clamps. `setPose` stays a snap, so page-driven easing works.
   */
  _bindOrbit() {
    const el = this.canvas;
    if (typeof el.addEventListener !== 'function') return;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let restYaw = 0;
    let restPitch = 0;
    // Pinch: two pointers down zoom by the ratio of their spread, about the focus (the pivot's
    // scale is S(fit × zoom) about it), within zoomOpts' bounds. The drag ends when the second
    // finger lands (its tilt relaxes); the finger left after a pinch does not orbit.
    const pointers = new Map(); // pointerId → [clientX, clientY]
    let pinchD0 = 0;
    let pinchZ0 = 1;
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    };
    const endDrag = () => {
      dragging = false;
      if (this.orbitStyle === 'turntable') return; // stays where it was turned
      this._targetYaw = restYaw;
      this._targetPitch = clamp(restPitch, this.pitchLimit[0], this.pitchLimit[1]);
      this._orbitMode = 'rest';
    };
    this._onDown = (ev) => {
      if (this.inputLocked) return; // handle.setVideo: a screen-locked plane has nothing to orbit
      if (ev.pointerId !== undefined) pointers.set(ev.pointerId, [ev.clientX, ev.clientY]);
      try {
        el.setPointerCapture?.(ev.pointerId);
      } catch {
        // An inactive pointer id (a synthetic event) throws; the gesture works without capture.
      }
      if (pointers.size === 2) {
        if (dragging) endDrag();
        this._pinching = true;
        this._zoomMode = null; // a new gesture takes over from a relax
        pinchD0 = Math.max(spread(), 1);
        pinchZ0 = this._zoom;
        this._targetZoom = this._zoom;
        this._lastInput = now();
        return;
      }
      if (pointers.size > 2) return;
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      // Rest = where the pose was heading when pressed (an idle turntable's yaw included).
      restYaw = this._orbitMode ? restYaw : this._targetYaw;
      restPitch = this._orbitMode ? restPitch : this._targetPitch;
      // turntable: the ordinary damping (no drag ease, no relax), as SceneViewer
      this._orbitMode = this.orbitStyle === 'turntable' ? null : 'drag';
      this._lastInput = now();
    };
    this._onMove = (ev) => {
      if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, [ev.clientX, ev.clientY]);
      if (this._pinching) {
        if (pointers.size < 2) return;
        const { min, max } = this.zoomOpts;
        this._targetZoom = clamp(pinchZ0 * (spread() / pinchD0), min, max);
        this._lastInput = now();
        return;
      }
      if (!dragging) return;
      const box = el.getBoundingClientRect();
      if (this.orbitStyle === 'turntable') {
        // SceneViewer's drag (./inline3d-viewer.js): a full drag across the tile is a half turn,
        // accumulated from the last move, near face following the pointer on both axes.
        this._targetYaw += ((ev.clientX - startX) / Math.max(box.width, 1)) * DRAG_DEG_PER_TILE;
        this._targetPitch = clamp(
          this._targetPitch + ((ev.clientY - startY) / Math.max(box.height, 1)) * DRAG_DEG_PER_TILE,
          this.pitchLimit[0],
          this.pitchLimit[1],
        );
        startX = ev.clientX;
        startY = ev.clientY;
        this._lastInput = now();
        return;
      }
      const dx = (ev.clientX - startX) / Math.max(box.width, 1);
      const dy = (ev.clientY - startY) / Math.max(box.height, 1);
      const max = this.orbitMaxDeg;
      this._targetYaw = restYaw + clamp(dx * 2 * max, -max, max);
      this._targetPitch = clamp(
        restPitch + clamp(dy * 2 * max, -max, max),
        this.pitchLimit[0],
        this.pitchLimit[1],
      );
      this._lastInput = now();
    };
    this._onUp = (ev) => {
      const had = pointers.delete(ev.pointerId);
      if (this._pinching && pointers.size < 2) {
        // The pinch ends when either finger lifts: the zoom relaxes (zoomOpts.relax) from here.
        this._pinching = false;
        this._lastWheel = now() - ZOOM_WHEEL_IDLE_MS - 1;
        this._lastInput = now();
      }
      try {
        if (had || ev.pointerId === undefined) el.releasePointerCapture?.(ev.pointerId);
      } catch {
        // see pointerdown
      }
      if (!dragging) return;
      endDrag();
      this._lastInput = now();
    };
    this._onWheel = (ev) => {
      if (this.inputLocked) return;
      ev.preventDefault();
      let px = ev.deltaY;
      if (ev.deltaMode === 1) px *= WHEEL_LINE_PX;
      else if (ev.deltaMode === 2) px *= WHEEL_PAGE_PX;
      px = clamp(px, -WHEEL_MAX_PX, WHEEL_MAX_PX);
      // A wheel tick during a relax restarts from where the zoom IS, not from the rest target.
      const from = this._zoomMode === 'rest' ? this._zoom : this._targetZoom;
      this._zoomMode = null;
      this._targetZoom = clamp(from * Math.exp(-px * ZOOM_PER_PX), this.zoomOpts.min, this.zoomOpts.max);
      this._lastWheel = now();
      this._lastInput = now();
    };
    if (el.style) el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this._onDown);
    el.addEventListener('pointermove', this._onMove);
    el.addEventListener('pointerup', this._onUp);
    el.addEventListener('pointercancel', this._onUp);
    el.addEventListener('pointerleave', this._onUp);
    el.addEventListener('wheel', this._onWheel, { passive: false });
  }

  _unbindOrbit() {
    const el = this.canvas;
    if (!this._onDown) return;
    el.removeEventListener('pointerdown', this._onDown);
    el.removeEventListener('pointermove', this._onMove);
    el.removeEventListener('pointerup', this._onUp);
    el.removeEventListener('pointercancel', this._onUp);
    el.removeEventListener('pointerleave', this._onUp);
    el.removeEventListener('wheel', this._onWheel);
    this._onDown = null;
    this._pinching = false;
  }

  /** The camera currently on screen: [proj, pose] of the first eye in 3D, the mono camera else. */
  currentView() {
    if (this._mode === '3d' && this._lastGood) return this._lastGood.entries[0];
    return this._monoView();
  }
}

/**
 * A copy of the declared rig's frame fields (the SDK rewrites its camera-rig descriptor in place),
 * or null. Only what the layer rig reads: kind, pose, convergence, metres-to-virtual.
 */
export function snapshotRig(rig, into = null) {
  if (!rig || typeof rig !== 'object') return null;
  const o = into || { position: {}, orientation: {} };
  o.type = rig.type;
  const p = rig.position || {};
  const q = rig.orientation || {};
  o.position = { x: p.x || 0, y: p.y || 0, z: p.z || 0 };
  o.orientation = { x: q.x || 0, y: q.y || 0, z: q.z || 0, w: q.w === undefined ? 1 : q.w };
  o.convergenceDiopters = rig.convergenceDiopters;
  o.metersToVirtual = rig.metersToVirtual;
  return o;
}

/** Put an engine node at a rigid display-space pose (position + rotation; no scale). */
function placeNode(node, m) {
  node.setLocalPosition(m[12], m[13], m[14]);
  const q = quatFromMatrix(m);
  node.setLocalRotation(q[0], q[1], q[2], q[3]);
}

// ── the cloud, from the engine's own resource ───────────────────────────────────────────────

/**
 * Centres (+ peak opacities where the format has them) from a loaded FLAT gsplat resource, for
 * the rig waterfall, the auto-frame and the pick. Model space — the file's own frame, before the
 * flip — which is what Spark's forEachSplat reports too.
 *
 * STRIDED AT COPY TIME to at most FRAME_SAMPLE_CAP splats, the largest sample any consumer takes
 * (the frame pass; the rig pass and the pick stride further, to RIG_SAMPLE_CAP). A copy, because
 * the engine may hand its own arrays to a sort worker, which detaches them — but only the copy it
 * needs: on the 1.18M-gaussian bench asset that is 196,608 splats × 16 B ≈ 3.1 MB instead of
 * 1,179,648 × 16 B ≈ 18.9 MB, and the caller drops it once `ready` has resolved.
 *
 * Centres come from `resource.centers` (the engine computes them for its own sort). Opacities
 * come from the SOG `sh0` plane — alpha is the sigmoid'd opacity in a v2 SOG — through the
 * engine's texture read (a PBO + fence readback, asynchronous; the full plane is transient), or
 * from a PLY's `opacity` property.
 *
 * @returns {Promise<{xyz:Float32Array, opacity:Float32Array|null, total:number, stride:number,
 *          sourceTotal:number}|null>} `total` is the number of splats IN the sample.
 */
/**
 * A `performance.measure` named `inline3d:<name>` from `t0` to now — so a load's stages show up in
 * DevTools' Performance panel and in `performance.getEntriesByType('measure')`. Never throws.
 */
/**
 * Give the main thread back for one turn — input, rAF, the engine's own tick — before the next
 * chunk of cloud work. `scheduler.yield()` where the browser has it (keeps our task's priority),
 * else a macrotask.
 */
function yieldToMain() {
  if (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function') return scheduler.yield();
  return new Promise((r) => setTimeout(r, 0));
}

function perfSpan(name, t0) {
  try {
    performance.measure?.(`inline3d:${name}`, { start: t0, end: performance.now() });
  } catch {
    /* no User Timing L3 here */
  }
}

export async function readCloud(resource, yielder = yieldToMain) {
  if (!resource) return null;
  const centers = resource.centers;
  const data = resource.gsplatData;
  const sourceTotal = data?.numSplats || (centers ? Math.floor(centers.length / 3) : 0);
  if (!centers || !sourceTotal) return null;
  const stride = Math.max(1, Math.ceil(sourceTotal / FRAME_SAMPLE_CAP));
  const total = Math.ceil(sourceTotal / stride);
  // Not in the task that delivered the asset: the engine's own end-of-load work (its centre
  // readback unpack) runs there, and stacking ours on it made one long task.
  await yielder();
  let t0 = performance.now();
  const xyz = new Float32Array(total * 3);
  for (let j = 0, i = 0; j < total; j++, i += stride) {
    xyz[j * 3] = centers[i * 3];
    xyz[j * 3 + 1] = centers[i * 3 + 1];
    xyz[j * 3 + 2] = centers[i * 3 + 2];
  }
  perfSpan('readCloud:copy', t0);
  await yielder();
  let opacity = null;
  // Full-resolution peak opacity, ONE BYTE per splat, kept for the exact pick (which walks the
  // engine's own full centre set at pick time): 1.18 MB on the 1.18M bench asset.
  let alpha8 = null;
  try {
    if (data?.isSog && data.sh0?.read) {
      t0 = performance.now();
      const px = await data.sh0.read(0, 0, data.sh0.width, data.sh0.height, { mipLevel: 0, face: 0, immediate: true });
      perfSpan('readCloud:sh0-readback(async)', t0);
      await yielder();
      t0 = performance.now();
      if (px && px.length >= sourceTotal * 4) {
        const v2 = data.meta?.version === 2;
        // SOG v3 stores opacity as a fixed byte, A = (b / 204)², which can exceed 1 (up to
        // 1.5625, merged gaussians). Read as b / 255 it would put every threshold in the wrong
        // place. The 8-bit copy for the pick clamps at 1.
        const v3 = data.meta?.version === 3;
        const mn = data.meta?.sh0?.mins?.[3];
        const mx = data.meta?.sh0?.maxs?.[3];
        const op = (i) => {
          if (v3) {
            const s = px[i * 4 + 3] / 204;
            return s * s;
          }
          const a = px[i * 4 + 3] / 255;
          return v2 || mn === undefined ? a : 1 / (1 + Math.exp(-(mn + (mx - mn) * a)));
        };
        opacity = new Float32Array(total);
        for (let j = 0, i = 0; j < total; j++, i += stride) opacity[j] = op(i);
        alpha8 = new Uint8Array(sourceTotal);
        if (!v3 && (v2 || mn === undefined)) for (let i = 0; i < sourceTotal; i++) alpha8[i] = px[i * 4 + 3];
        else for (let i = 0; i < sourceTotal; i++) alpha8[i] = Math.min(255, Math.round(op(i) * 255));
      }
      perfSpan('readCloud:opacity', t0);
    } else if (typeof data?.getProp === 'function') {
      const o = data.getProp('opacity');
      if (o && o.length >= sourceTotal) {
        opacity = new Float32Array(total);
        for (let j = 0, i = 0; j < total; j++, i += stride) opacity[j] = 1 / (1 + Math.exp(-o[i]));
        alpha8 = new Uint8Array(sourceTotal);
        for (let i = 0; i < sourceTotal; i++) alpha8[i] = Math.round(255 / (1 + Math.exp(-o[i])));
      }
    }
  } catch (err) {
    console.warn('[inline3d/splat] could not read splat opacities — the cloud pass runs unfiltered', err);
    opacity = null;
    alpha8 = null;
  }
  return { xyz, opacity, alpha8, total, stride, sourceTotal };
}

/**
 * A point sample standing in for a Streamed SOG's cloud, from its octree alone: every leaf node
 * contributes points in proportion to its finest-level splat count, spread deterministically
 * through its box. That is enough for the SAME percentile framing a flat source gets
 * (boundsFromPositions), which the octree's root bound cannot give — the root is the raw
 * container of every chunk, sky shells and floaters included (a captured castle: 391×821×390 m
 * root against 65×25×76 m measured on the flat file; a museum room: ±240 m around a 2 m statue).
 *
 * Coarse by construction (a node is a box, not its splats), so framing lands within a node size
 * of the flat measurement, not on it. Nothing is downloaded: lod-meta.json already lists every
 * node's box and count.
 *
 * @param {Array<{min:number[], max:number[], count:number}>} nodes
 * @param {number} [cap]  points to emit in total (default 20k).
 * @returns {Float32Array|null} xyz, model space.
 */
export function octreeSample(nodes, cap = 20000) {
  if (!Array.isArray(nodes) || !nodes.length) return null;
  let total = 0;
  for (const n of nodes) total += n.count > 0 ? n.count : 0;
  if (!(total > 0)) return null;
  const pts = [];
  let seed = 0x9e3779b9;
  const rnd = () => {
    // xorshift32: deterministic, so a test (and a reload) frames the same way every time.
    seed ^= seed << 13; seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5; seed >>>= 0;
    return seed / 4294967296;
  };
  let carry = 0;
  for (const n of nodes) {
    if (!(n.count > 0)) continue;
    carry += (n.count / total) * cap;
    const k = Math.floor(carry);
    carry -= k;
    for (let i = 0; i < k; i++) {
      pts.push(
        n.min[0] + (n.max[0] - n.min[0]) * rnd(),
        n.min[1] + (n.max[1] - n.min[1]) * rnd(),
        n.min[2] + (n.max[2] - n.min[2]) * rnd(),
      );
    }
  }
  return pts.length ? Float32Array.from(pts) : null;
}

/** The engine octree's leaf nodes as octreeSample() input. */
function octreeNodes(res) {
  const nodes = res?.octree?.nodes;
  if (!Array.isArray(nodes)) return [];
  const out = [];
  for (const n of nodes) {
    const b = n?.bounds;
    const c = n?.lods?.[0]?.count ?? 0;
    if (!b || !b.center || !b.halfExtents || !(c > 0)) continue;
    out.push({
      min: [b.center.x - b.halfExtents.x, b.center.y - b.halfExtents.y, b.center.z - b.halfExtents.z],
      max: [b.center.x + b.halfExtents.x, b.center.y + b.halfExtents.y, b.center.z + b.halfExtents.z],
      count: c,
    });
  }
  return out;
}

/**
 * What kind of resource the engine handed back, and what can be known about it without a cloud.
 *
 * A Streamed SOG (`lod-meta.json`) loads as a `GSplatOctreeResource`: no `centers`, no
 * `gsplatData`, splats arriving by LOD as the camera asks. Its framing comes from the octree's
 * leaf boxes (octreeSample → the same percentile bounds a flat cloud gets), else from the root
 * bound (`resource.aabb`, the lod-meta `tree.bound` — the engine nulls `data.tree` after
 * reading it); its camera block from lod-meta.json (extras.displayxr.camera, else the top level); its count from the octree's
 * finest level (`numSplats`; lod-meta's `count` sums every level). What is on screen in a given
 * frame is `handle.stats().resident`, capped by the tile budget (SPLAT_BUDGET_MODEL); `pick`
 * searches the chunks currently resident.
 *
 * @returns {{kind:'flat'|'streamed'|null, numSplats:number, meta:object|null,
 *            bounds:{center:number[],extent:number[]}|null, boundsSource?:string,
 *            rootBounds?:object|null}}  bounds in MODEL space.
 */
export function describeResource(res) {
  if (!res) return { kind: null, numSplats: 0, meta: null, bounds: null };
  if (!res.gsplatData && res.octree !== undefined) {
    const a = res.aabb;
    const bounds =
      a && a.center && a.halfExtents
        ? {
            center: [a.center.x, a.center.y, a.center.z],
            extent: [2 * a.halfExtents.x, 2 * a.halfExtents.y, 2 * a.halfExtents.z],
          }
        : null;
    let n = 0;
    try {
      n = res.numSplats || 0;
    } catch {
      n = 0;
    }
    const sample = octreeSample(octreeNodes(res));
    const sampled = sample ? boundsFromPositions(sample) : null;
    return {
      kind: 'streamed',
      numSplats: n || res.data?.count || 0,
      meta: res.data || null,
      bounds: sampled || bounds,
      boundsSource: sampled ? 'octree-sample' : bounds ? 'octree-root' : null,
      rootBounds: bounds,
    };
  }
  return { kind: 'flat', numSplats: res.gsplatData?.numSplats ?? 0, meta: res.gsplatData?.meta || null, bounds: null };
}

// ── the handle ──────────────────────────────────────────────────────────────────────────────

/**
 * setSource's crossfade.
 *
 * The 1.11 fade multiplied each splat's alpha by t and drew both assets in ONE sorted pass. That
 * is not a crossfade: whichever photo sits in FRONT wins. Measured on SHARP photo pairs (the blend
 * fraction c, least squares of the frame between A-alone and B-alone): the incoming photo in front
 * reached c = 0.64 at t = 0.2 (a snap), behind it c = 0.18 at t = 0.5 (a late pop). No per-splat
 * alpha remap fixes that, because a pixel's coverage depends on how many splats stack there and
 * which asset is nearer — both vary across the picture and between photos (docs/splat-effects.md
 * §Crossfade has the numbers).
 *
 * FRAME_SNAPSHOT: blend IMAGES instead. The last frame of the outgoing asset (both eyes) is copied
 * into a texture, the outgoing asset is released at once, and the incoming one is drawn untouched;
 * two overlay quads then lerp the frozen frame with it, `out = (1 − t)·A + t·B` per premultiplied
 * pixel, alpha included (PlayCanvasSplatViewer._ensureSnapshotOverlay). Linear by construction,
 * whatever the depth order, coverage or framing; each eye samples its own half of the capture, so
 * the eyes stay consistent. End state: overlay hidden — exactly the untouched incoming asset.
 * Trade-offs: the outgoing frame is frozen for the fade (camera and head motion stop for it), and
 * the new asset's rig applies at once (each photo is seen through its own rig).
 *
 * Fallback (no frame drawn within 250 ms — a hidden tab — or no copy on this engine build): the
 * one-pass fade, with the coverage-linear alpha remap on both assets.
 */

/**
 * handle.setRig's DISPLAY-rig defaults: addModel's, so a mesh framed through setRig('display')
 * sits exactly where `addModel(url, { engine: 'playcanvas' })` puts it (docs/playcanvas-adapter.md
 * §setRig). `toneMapping` applies to the page's meshes while the splat is hidden (the splat keeps
 * 'none' whenever it is shown); `environment` installs addModel's IBL of the same name when the
 * page has no `scene.envAtlas` of its own, and removes it again when the rig changes back —
 * `'neutral'` (default, the Sample Viewer's studio) or `'room'` (three's RoomEnvironment; its
 * tone mapping defaults to `'none'`, three's, unless `toneMapping` is passed).
 */
export const SET_RIG_DISPLAY_DEFAULTS = Object.freeze({
  virtualDisplayHeight: 0.24,
  fit: 'contain',
  margin: 0.8,
  depthLimit: DEFAULT_DEPTH_LIMIT,
  fitSweep: true,
  idleSpin: 8,
  ipdFactor: 1,
  parallaxFactor: 1,
  perspectiveFactor: 1,
  toneMapping: 'neutral',
  environment: 'neutral',
});

/** The tone mapping each setRig environment defaults to (addModel's ENVIRONMENT_TONE_MAPPING). */
const SET_RIG_ENV_TONE_MAPPING = Object.freeze({ neutral: 'neutral', room: 'none', none: 'neutral' });

export const SET_RIG_TYPES = Object.freeze(['display', 'camera', 'auto']);
const SET_RIG_FITS = ['contain', 'cover', 'height', 'none'];
let warnedSetRigKeys = false;
// ── the viewpoint chrome (handle.setView's UI) ───────────────────────────────────────────────
//
// Prev / next chevrons and a label ("Fountain · camera · 2 / 3") in a small pill at the bottom of
// the tile; the label opens the list. It follows the overlay contract the player's transport does
// (docs/authoring-inline-3d.md § "2D overlays ON a 3D window"): every element is a PARTIAL region of
// the tile marked `data-inline3d-overlay`, no `backdrop-filter`, promotion by `will-change`.
// Touch: buttons only (a horizontal drag on the canvas is the orbit). Keys only while the tile (its
// canvas or this chrome) has focus: PageDown / `]` next, PageUp / `[` previous, Home the default
// view. No global listener, no chords, no auto-cycling.

const VIEW_UI_STYLE_ID = 'dxr-viewpoints-style';
const VIEW_UI_CSS = `
.dxr-views{--dxr-accent:#4da3ff;--dxr-ink:#fff;--dxr-shell:rgba(10,11,15,.92);
  position:absolute;z-index:2;display:flex;align-items:center;gap:2px;padding:3px;box-sizing:border-box;
  transform:translate(-50%,-100%);will-change:transform;border-radius:999px;background:var(--dxr-shell);
  color:var(--dxr-ink);font:13px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  box-shadow:0 2px 10px rgba(0,0,0,.35);max-width:90%;user-select:none;-webkit-user-select:none;}
.dxr-views *{box-sizing:border-box;}
.dxr-views-btn{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:inherit;
  height:30px;min-width:30px;padding:0 8px;border-radius:999px;cursor:pointer;font:inherit;flex:none;
  display:inline-flex;align-items:center;justify-content:center;transition:background-color .14s ease;}
.dxr-views-btn:hover{background:rgba(255,255,255,.16);}
.dxr-views-btn:active{transform:scale(.94);}
.dxr-views-btn:focus-visible{outline:2px solid var(--dxr-accent);outline-offset:1px;}
.dxr-views-btn svg{width:16px;height:16px;fill:currentColor;display:block;}
.dxr-views-label{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-variant-numeric:tabular-nums;}
.dxr-views-list{--dxr-accent:#4da3ff;--dxr-ink:#fff;--dxr-shell:rgba(10,11,15,.92);
  position:absolute;z-index:3;transform:translate(-50%,-100%);will-change:transform;
  display:flex;flex-direction:column;gap:1px;padding:4px;border-radius:10px;background:var(--dxr-shell);
  color:var(--dxr-ink);font:13px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  box-shadow:0 2px 10px rgba(0,0,0,.35);max-height:40%;overflow:auto;}
.dxr-views-list[hidden]{display:none;}
.dxr-views-item{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:inherit;
  font:inherit;text-align:left;padding:5px 10px;border-radius:6px;cursor:pointer;white-space:nowrap;}
.dxr-views-item:hover{background:rgba(255,255,255,.16);}
.dxr-views-item[aria-current="true"]{color:var(--dxr-accent);}
.dxr-views-item:focus-visible{outline:2px solid var(--dxr-accent);outline-offset:-2px;}
`;
const VIEW_PREV_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.4 5.4 14 4l-8 8 8 8 1.4-1.4L8.8 12z"/></svg>';
const VIEW_NEXT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.6 5.4 10 4l8 8-8 8-1.4-1.4 6.6-6.6z"/></svg>';

/** The key → action map (exported for the tests): null for a key the chrome leaves alone. */
export function viewKeyAction(e) {
  if (!e || e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case 'PageDown':
    case ']':
      return 'next';
    case 'PageUp':
    case '[':
      return 'prev';
    case 'Home':
      return 'home';
    default:
      return null;
  }
}

function buildViewChrome(canvas, { onPrev, onNext, onHome, onPick, exclude }) {
  const doc = canvas.ownerDocument || document;
  const container = canvas.parentElement;
  if (!doc.getElementById(VIEW_UI_STYLE_ID)) {
    const st = doc.createElement('style');
    st.id = VIEW_UI_STYLE_ID;
    st.textContent = VIEW_UI_CSS;
    (doc.head || doc.documentElement).appendChild(st);
  }
  // Undone in dispose(), and only if made here: the container and canvas are the page's.
  const setPosition = getComputedStyle(container).position === 'static';
  if (setPosition) container.style.position = 'relative';
  const setTab = !canvas.hasAttribute('tabindex');
  if (setTab) canvas.tabIndex = 0;

  const bar = doc.createElement('div');
  bar.className = 'dxr-views';
  bar.setAttribute('data-inline3d-overlay', '');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Viewpoints');
  const mk = (cls, html, label) => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = cls;
    if (html) b.innerHTML = html;
    if (label) b.setAttribute('aria-label', label);
    return b;
  };
  const prev = mk('dxr-views-btn', VIEW_PREV_ICON, 'Previous viewpoint');
  const label = mk('dxr-views-btn dxr-views-label', '', null);
  label.setAttribute('aria-haspopup', 'listbox');
  label.setAttribute('aria-expanded', 'false');
  const next = mk('dxr-views-btn', VIEW_NEXT_ICON, 'Next viewpoint');
  bar.append(prev, label, next);

  const list = doc.createElement('div');
  list.className = 'dxr-views-list';
  list.setAttribute('data-inline3d-overlay', '');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Viewpoints');
  list.hidden = true;
  container.append(bar, list);
  exclude?.(bar);
  exclude?.(list);

  let source = () => ({ list: [], current: -1 });
  function place() {
    const cx = canvas.offsetLeft + canvas.offsetWidth / 2;
    const bottom = canvas.offsetTop + canvas.offsetHeight - 10;
    bar.style.left = `${cx}px`;
    bar.style.top = `${bottom}px`;
    list.style.left = `${cx}px`;
    list.style.top = `${bottom - (bar.offsetHeight || 36) - 6}px`;
  }
  function renderList() {
    const { list: views, current } = source();
    list.textContent = '';
    views.forEach((v, i) => {
      const it = mk('dxr-views-item', '', null);
      it.setAttribute('role', 'option');
      it.setAttribute('aria-current', String(i === current));
      it.textContent = `${v.name} · ${v.rig}`;
      it.addEventListener('click', () => {
        close();
        onPick(i);
      });
      list.appendChild(it);
    });
  }
  function open() {
    renderList();
    list.hidden = false;
    label.setAttribute('aria-expanded', 'true');
    place();
  }
  function close() {
    list.hidden = true;
    label.setAttribute('aria-expanded', 'false');
  }
  function update() {
    const { list: views, current } = source();
    const i = current >= 0 ? current : 0;
    const v = views[i];
    label.textContent = v ? viewLabel(v, i, views.length) : '';
    label.setAttribute('aria-label', v ? `Viewpoint: ${v.name}, ${i + 1} of ${views.length}. Show the list.` : 'Viewpoints');
    if (!list.hidden) renderList();
  }
  const onKey = (e) => {
    if (e.key === 'Escape' && !list.hidden) {
      close();
      e.preventDefault();
      return;
    }
    const a = viewKeyAction(e);
    if (!a) return;
    e.preventDefault();
    if (a === 'next') onNext();
    else if (a === 'prev') onPrev();
    else onHome();
  };
  prev.addEventListener('click', onPrev);
  next.addEventListener('click', onNext);
  label.addEventListener('click', () => (list.hidden ? open() : close()));
  canvas.addEventListener('keydown', onKey);
  bar.addEventListener('keydown', onKey);
  list.addEventListener('keydown', onKey);
  let ro = null;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(place);
    ro.observe(canvas);
    ro.observe(container);
  }
  place();
  return {
    setViews(fn) {
      source = fn;
      update();
      place();
    },
    update,
    dispose() {
      ro?.disconnect();
      canvas.removeEventListener('keydown', onKey);
      bar.remove();
      list.remove();
      if (setPosition) container.style.position = '';
      if (setTab) canvas.removeAttribute('tabindex');
    },
  };
}

const VIDEO_BUSY = (what) =>
  `@displayxr/inline3d/splat: ${what}() while a video is on — call handle.setVideo(null) first ` +
  '(the video holds the display rig and hides the splat until it exits).';

const PAGE_SETRIG_ERROR =
  "@displayxr/inline3d/splat: setRig() is not available with controls:'page' — the page owns the " +
  'camera (its camera IS the rig). Drive it with handle.setCameraPose(matrixWorld, { verticalFovDeg, near, far }).';

/** handle.setDepthEnvelope's defaults, metres on the panel (Ride Spatial's depth rules v2). */
export const DEPTH_ENVELOPE_DEFAULTS = Object.freeze({ maxFrontM: 0.02, edgeM: 0.001, bandM: 0.016 });

/**
 * handle.setDepthEnvelope's argument, validated and merged onto the current one (throws at the
 * call). A key given replaces; `null` (the whole argument) turns the envelope off. Rects are kept
 * as given (canvas fractions, y DOWN) plus `f` — [l, r, b, t] canvas-normalised, y UP — for the
 * shader; more than ENVELOPE_MAX_RECTS keeps the heaviest (then largest) ones.
 */
export function validateDepthEnvelope(o, prev) {
  if (o === null) return null;
  const E = '@displayxr/inline3d/splat: setDepthEnvelope';
  if (typeof o !== 'object' || Array.isArray(o)) throw new TypeError(`${E} takes an object or null.`);
  const keys = ['maxFrontM', 'edgeM', 'bandM', 'stage', 'rects', 'viewerM', 'canvasSizeM'];
  const unknown = Object.keys(o).filter((k) => !keys.includes(k));
  if (unknown.length) throw new Error(`${E} — unknown option(s) ${unknown.join(', ')}.`);
  const next = { ...DEPTH_ENVELOPE_DEFAULTS, stage: { x: 0, y: 0, w: 1, h: 1 }, rects: [], viewerM: null, canvasSizeM: null, ...(prev || {}) };
  const num = (k, v, min, max = Infinity) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new RangeError(`${E} — ${k} must be a finite number in [${min}, ${max}] (got ${v}).`);
    return v;
  };
  const rect = (r, what) => {
    if (!r || typeof r !== 'object') throw new TypeError(`${E} — ${what} must be { x, y, w, h }.`);
    const x = num(`${what}.x`, r.x, -10, 10);
    const y = num(`${what}.y`, r.y, -10, 10);
    const w = num(`${what}.w`, r.w, 0, 20);
    const h = num(`${what}.h`, r.h, 0, 20);
    return { x, y, w, h, f: [2 * x - 1, 2 * (x + w) - 1, 1 - 2 * (y + h), 1 - 2 * y] };
  };
  for (const k of ['maxFrontM', 'edgeM', 'bandM']) if (k in o && o[k] !== undefined) next[k] = num(k, o[k], k === 'bandM' ? 1e-5 : 0, 1);
  if ('viewerM' in o && o.viewerM !== undefined) next.viewerM = o.viewerM === null ? null : num('viewerM', o.viewerM, 0.05, 10);
  if ('canvasSizeM' in o && o.canvasSizeM !== undefined) {
    const c = o.canvasSizeM;
    if (c === null) next.canvasSizeM = null;
    else {
      if (!Array.isArray(c) || c.length !== 2) throw new TypeError(`${E} — canvasSizeM must be [width, height] in metres, or null.`);
      next.canvasSizeM = [num('canvasSizeM[0]', c[0], 1e-4, 10), num('canvasSizeM[1]', c[1], 1e-4, 10)];
    }
  }
  if ('stage' in o && o.stage !== undefined) next.stage = o.stage === null ? { x: 0, y: 0, w: 1, h: 1 } : rect(o.stage, 'stage');
  next.stage = next.stage.f ? next.stage : rect(next.stage, 'stage');
  if ('rects' in o && o.rects !== undefined) {
    if (o.rects !== null && !Array.isArray(o.rects)) throw new TypeError(`${E} — rects must be an array.`);
    next.rects = (o.rects || [])
      .map((r, i) => ({ ...rect(r, `rects[${i}]`), weight: r.weight === undefined ? 1 : num(`rects[${i}].weight`, r.weight, 0, 1) }))
      .filter((r) => r.weight > 0 && r.w > 0 && r.h > 0)
      .sort((a, b) => b.weight - a.weight || b.w * b.h - a.w * a.h)
      .slice(0, ENVELOPE_MAX_RECTS);
  }
  if (next.edgeM > next.maxFrontM) next.edgeM = next.maxFrontM;
  return next;
}

/**
 * prepareSource's `warmEffects`: an array of effect names, or of { name, opts } (validated as a
 * playEffect call, at prepareSource's own line). Returns [{ name, opts }].
 */
export function validateWarmEffects(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new TypeError('@displayxr/inline3d/splat: prepareSource warmEffects must be an array of effect names or { name, opts }.');
  return list.map((w) => {
    const e = typeof w === 'string' ? { name: w, opts: {} } : { name: w?.name, opts: w?.opts ?? {} };
    validateEffectCall(e.name, e.opts, 'play');
    return e;
  });
}

// validateSetStereo lives in ./inline3d-splat-shared.js now (./model's setStereo shares it); it is
// re-exported from here so every name this module exported before still resolves.
export { validateSetStereo };

/**
 * handle.setRig's arguments, validated and resolved (throws at the call, before anything runs).
 * @returns {{type:'display'|'camera'|'auto', o?:object}}
 */
export function validateSetRig(type, o = {}, pageMode = false) {
  if (pageMode) throw new Error(PAGE_SETRIG_ERROR);
  if (!SET_RIG_TYPES.includes(type)) {
    throw new Error(`@displayxr/inline3d/splat: setRig("${type}") — expected 'display', 'camera' or 'auto'.`);
  }
  if (o === null || typeof o !== 'object') throw new TypeError('@displayxr/inline3d/splat: setRig options must be an object.');
  if (type !== 'display') return { type };
  const D = SET_RIG_DISPLAY_DEFAULTS;
  const known = new Set([...Object.keys(D), 'frame']);
  const unknown = Object.keys(o).filter((k) => !known.has(k));
  if (unknown.length && !warnedSetRigKeys) {
    warnedSetRigKeys = true;
    console.warn(
      `[inline3d/splat] setRig('display') ignores ${unknown.join(', ')}` +
        (unknown.includes('transitionMs') ? ' — a rig switch is a clean cut (no eased transition in this version)' : '') +
        '.',
    );
  }
  const num = (k, ok) => {
    const v = o[k] === undefined ? D[k] : o[k];
    if (!Number.isFinite(v) || !ok(v)) throw new Error(`@displayxr/inline3d/splat: setRig('display') — bad ${k}: ${o[k]}.`);
    return v;
  };
  const fit = o.fit === undefined ? D.fit : o.fit;
  if (!SET_RIG_FITS.includes(fit)) throw new Error(`@displayxr/inline3d/splat: setRig('display') — fit "${fit}", expected ${SET_RIG_FITS.join(' | ')}.`);
  const environment = o.environment === undefined ? D.environment : o.environment;
  if (!['room', 'neutral', 'none'].includes(environment)) {
    throw new Error(`@displayxr/inline3d/splat: setRig('display') — environment "${environment}", expected 'room' | 'neutral' | 'none'.`);
  }
  const toneMapping = o.toneMapping === undefined ? SET_RIG_ENV_TONE_MAPPING[environment] : o.toneMapping;
  if (!TONE_MAPPINGS[toneMapping]) {
    throw new Error(`@displayxr/inline3d/splat: setRig('display') — toneMapping "${toneMapping}", expected ${Object.keys(TONE_MAPPINGS).join(' | ')}.`);
  }
  let frame = null;
  if (o.frame != null) {
    const c = o.frame.center;
    const e = o.frame.extent;
    const v3 = (v) => (Array.isArray(v) || ArrayBuffer.isView(v) ? v.length >= 3 && [0, 1, 2].every((i) => Number.isFinite(v[i])) : v && [v.x, v.y, v.z].every(Number.isFinite));
    if (!v3(c) || !v3(e)) throw new Error("@displayxr/inline3d/splat: setRig('display') — frame must be { center: [x,y,z], extent: [x,y,z] }.");
    const a3 = (v) => (Array.isArray(v) || ArrayBuffer.isView(v) ? [v[0], v[1], v[2]] : [v.x, v.y, v.z]);
    frame = { center: a3(c), extent: a3(e) };
  }
  return {
    type,
    o: {
      vH: num('virtualDisplayHeight', (v) => v > 0),
      fit,
      margin: num('margin', (v) => v > 0),
      depthLimit: num('depthLimit', (v) => v > 0),
      fitSweep: o.fitSweep === undefined ? D.fitSweep : o.fitSweep !== false,
      idleSpin: num('idleSpin', () => true),
      ipdFactor: num('ipdFactor', (v) => v >= 0),
      parallaxFactor: num('parallaxFactor', (v) => v >= 0),
      perspectiveFactor: num('perspectiveFactor', (v) => v > 0),
      toneMapping,
      environment,
      frame,
    },
  };
}

/** setSource's transitions and their defaults. */
export const SOURCE_TRANSITIONS = Object.freeze({
  cut: {},
  crossfade: {},
  flip: { durationMs: 2200, easing: 'easeInOutSine' },
  wavefront: { durationMs: 2000, easing: 'easeInOutSine', band: 0.18, ridge: 0.03, ridgeMaxDisparity: 0.004 },
  // the particle transitions (./inline3d-splat-effects.js PARTICLE_TRANSITIONS)
  ...Object.fromEntries(Object.entries(PARTICLE_TRANSITIONS).map(([k, v]) => [k, { durationMs: v.durationMs, easing: v.easing, particle: true }])),
  // the named sequences (./inline3d-splat-effects.js SEQUENCE_TRANSITIONS); the general form is
  // `transition: { type: 'sequence', out, in }`
  ...Object.fromEntries(Object.entries(SEQUENCE_TRANSITIONS).map(([k, v]) => [k, { durationMs: v.durationMs, easing: v.easing, sequence: true }])),
});

/** A sequence's own defaults (the general form, `{ type: 'sequence', out, in }`). */
const SEQUENCE_DEFAULTS = Object.freeze({ durationMs: 3000, easing: 'linear', beat: 0.1 });

/**
 * A sequence transition's plan: { name, out: { effect, opts }, in: { effect, opts }, beat } —
 * each side's defaults (SEQUENCE_REVEALS), then the page's shared particle options (particle
 * sides only), then `outgoingFx` / `incomingFx`. Every side is validated as its effect, and must
 * draw nothing at amount 0 (the swap happens there). `spec` = the named sequence or the object.
 */
export function resolveSequence(name, spec, o = {}) {
  const want = (k) => {
    const e = spec[k];
    if (typeof e !== 'string' || !(e in SEQUENCE_REVEALS)) {
      throw new Error(
        `@displayxr/inline3d/splat: setSource sequence ${k} '${e}' — expected one of ${Object.keys(SEQUENCE_REVEALS).join(', ')} ` +
          "(a reveal that draws nothing at its start; inflate's start is a flat photo — use transition 'flip').",
      );
    }
    return e;
  };
  const outEffect = want('out');
  const inEffect = want('in');
  for (const k of ['outgoingFx', 'incomingFx']) {
    if (o[k] !== undefined && (o[k] === null || typeof o[k] !== 'object')) throw new TypeError(`@displayxr/inline3d/splat: setSource ${k} must be an object of effect options.`);
  }
  const beat = o.beat ?? spec.beat ?? SEQUENCE_DEFAULTS.beat;
  if (!(typeof beat === 'number' && beat >= 0 && beat <= 0.9)) throw new RangeError(`@displayxr/inline3d/splat: setSource beat must be a number in [0, 0.9], got ${o.beat ?? spec.beat}.`);
  const side = (which, effect, extra) => {
    const shared = {};
    // sweep / fade take only the origin of the shared options
    const keys = EFFECTS[effect].particle ? PARTICLE_TRANSITION_OPTIONS : ['origin'];
    for (const k of keys) if (o[k] !== undefined) shared[k] = o[k];
    const opts = { ...SEQUENCE_REVEALS[effect][which], ...shared, ...(extra || {}) };
    if (opts.order === 'layers') {
      throw new Error(`@displayxr/inline3d/splat: setSource sequence: order 'layers' is a reveal-only order (it needs the file index, which a render-time body does not have).`);
    }
    const r = resolveEffectOptions(effect, { ...opts, scope: 'tile' }, 'set', { internal: true }); // throws on a bad one
    if (!emptyAtZero(effect, r)) {
      throw new Error(`@displayxr/inline3d/splat: setSource sequence ${which}: '${effect}' with these options still draws at its start (vanish 0?) — the swap would pop. Give it vanish > 0.`);
    }
    return { effect, opts };
  };
  return { name, out: side('out', outEffect, o.outgoingFx), in: side('in', inEffect, o.incomingFx), beat };
}

/**
 * A particle transition's two sides, resolved: { out: { effect, opts }, in: { effect, opts },
 * overlap } — the table's defaults, then the page's shared particle options, then its
 * per-side `outgoingFx` / `incomingFx` overrides. Every side is validated as its effect (throws).
 */
export function resolveParticleTransition(name, o = {}) {
  const spec = PARTICLE_TRANSITIONS[name];
  const shared = {};
  for (const k of PARTICLE_TRANSITION_OPTIONS) if (o[k] !== undefined) shared[k] = o[k];
  for (const k of ['outgoingFx', 'incomingFx']) {
    if (o[k] !== undefined && (o[k] === null || typeof o[k] !== 'object')) throw new TypeError(`@displayxr/inline3d/splat: setSource ${k} must be an object of effect options.`);
  }
  const overlap = o.overlap ?? spec.overlap ?? 0;
  if (!(typeof overlap === 'number' && overlap >= 0 && overlap <= 1)) throw new RangeError(`@displayxr/inline3d/splat: setSource overlap must be a number in [0, 1], got ${o.overlap}.`);
  const side = (which, dflt, extra) => {
    const effect = dflt.effect;
    const opts = { ...dflt.opts, ...shared, ...(extra || {}) };
    resolveEffectOptions(effect, { ...opts, scope: 'entity' }, 'set', { internal: true }); // throws on a bad one
    return { effect, opts };
  };
  const out = side('out', spec.out, o.outgoingFx);
  const inc = side('in', spec.in, o.incomingFx);
  // Both photos run ONE render-time body, compiled for one `order`; `layers` reads splat.index,
  // which is a file index only in a work-buffer modifier (not at render time).
  const order = (x) => x.opts.order ?? EFFECTS[x.effect].defaults.order;
  if (order(out) !== order(inc)) throw new Error(`@displayxr/inline3d/splat: setSource ${name}: both photos take the same order (got '${order(out)}' and '${order(inc)}').`);
  if (order(inc) === 'layers') throw new Error(`@displayxr/inline3d/splat: setSource ${name}: order 'layers' is a reveal-only order (it needs the file index, which a transition's render-time body does not have).`);
  return { out, in: inc, overlap };
}

/** resolveSwap for a sequence: the plan carries `sequence` (resolveSequence) and no outgoing image. */
function resolveSequenceSwap(name, spec, o) {
  if (resolveRevealOption(o.reveal)) throw new Error(`@displayxr/inline3d/splat: setSource reveal plays with transition 'cut' or 'crossfade'; '${name}' is its own reveal.`);
  if (o.outgoing !== undefined && o.outgoing !== null) {
    resolveOutgoingOption(o.outgoing); // a bad value is still a bad value
    throw new Error(`@displayxr/inline3d/splat: setSource outgoing does not apply to '${name}' — one photo at a time, no outgoing image.`);
  }
  const durationMs = o.durationMs ?? spec.durationMs ?? SEQUENCE_DEFAULTS.durationMs;
  if (!Number.isFinite(durationMs) || durationMs < 0) throw new RangeError(`@displayxr/inline3d/splat: setSource durationMs must be ≥ 0, got ${o.durationMs}.`);
  const easing = o.easing ?? spec.easing ?? SEQUENCE_DEFAULTS.easing;
  if (typeof easing !== 'function' && !EASINGS[easing]) throw new Error(`@displayxr/inline3d/splat: unknown easing '${easing}'.`);
  const sequence = resolveSequence(name, spec, o);
  return { transition: 'sequence', durationMs, easing, reveal: null, outgoing: null, particles: null, sequence };
}

/** Validate setSource's options into a plan (throws on a page bug, before anything loads). */
export function resolveSwap(o = {}) {
  if (o === null || typeof o !== 'object') throw new TypeError('@displayxr/inline3d/splat: setSource options must be an object.');
  // The general sequence form: transition: { type: 'sequence', out, in, durationMs?, beat?, easing? }
  // — its own keys read like setSource's (setSource's win when both are given).
  if (o.transition !== null && typeof o.transition === 'object') {
    const { type, out: outName, in: inName, ...rest } = o.transition;
    if (type !== 'sequence') throw new Error(`@displayxr/inline3d/splat: setSource transition object — expected { type: 'sequence', out, in }, got type '${type}'.`);
    return resolveSequenceSwap('sequence', { out: outName, in: inName, ...SEQUENCE_DEFAULTS }, { ...rest, ...o, transition: 'sequence' });
  }
  const fadeMs = Number.isFinite(o.fadeMs) && o.fadeMs > 0 ? o.fadeMs : 0;
  const transition = o.transition ?? (fadeMs > 0 ? 'crossfade' : 'cut');
  if (SOURCE_TRANSITIONS[transition]?.sequence) return resolveSequenceSwap(transition, SEQUENCE_TRANSITIONS[transition], o);
  if (!(transition in SOURCE_TRANSITIONS)) {
    throw new Error(`@displayxr/inline3d/splat: setSource transition '${transition}' — expected one of ${Object.keys(SOURCE_TRANSITIONS).join(', ')}.`);
  }
  const d = SOURCE_TRANSITIONS[transition];
  const durationMs = o.durationMs ?? (transition === 'crossfade' ? fadeMs || 800 : d.durationMs ?? 0);
  if (!Number.isFinite(durationMs) || durationMs < 0) throw new RangeError(`@displayxr/inline3d/splat: setSource durationMs must be ≥ 0, got ${o.durationMs}.`);
  const easing = o.easing ?? d.easing ?? 'linear';
  if (typeof easing !== 'function' && !EASINGS[easing]) throw new Error(`@displayxr/inline3d/splat: unknown easing '${easing}'.`);
  const reveal = resolveRevealOption(o.reveal);
  if (reveal && (transition === 'flip' || transition === 'wavefront' || d.particle)) {
    throw new Error(`@displayxr/inline3d/splat: setSource reveal plays with transition 'cut' or 'crossfade'; '${transition}' is its own reveal.`);
  }
  const particles = d.particle ? resolveParticleTransition(transition, o) : null;
  const band = o.band ?? d.band ?? 0.18;
  const ridge = o.ridge ?? d.ridge ?? 0.03;
  const ridgeMaxDisparity = o.ridgeMaxDisparity ?? d.ridgeMaxDisparity ?? 0.004;
  if (transition === 'wavefront') {
    EFFECTS.wavefront.validate({ band, ridge, ridgeMaxDisparity });
  }
  const outgoing = resolveOutgoingOption(o.outgoing);
  return { transition, durationMs: transition === 'crossfade' && durationMs === 0 ? 800 : durationMs, easing, reveal, band, ridge, ridgeMaxDisparity, outgoing, particles };
}

/**
 * Fill `out` — the handle ./splat already returned synchronously — with the PlayCanvas
 * implementation, and replay whatever the page called on it while this module was loading.
 *
 * @param {object} out  the handle, holding queueing stubs.
 * @param {Array} pending  [[method, args], …] called on the stubs before this ran.
 * @returns {Promise<object>} resolves to `out` once loaded and framed (or removed). The caller
 *          owns `out.ready`; this never writes it.
 */
export function attachPlayCanvasSplat(out, wall, canvas, src, opts, pending = []) {
  const {
    virtualDisplayHeight = 0.24,
    frame = null,
    flipY = true,
    idleSpin = 8,
    orbit = true,
    fit = 'contain',
    margin = 0.8,
    depthLimit = DEFAULT_DEPTH_LIMIT,
    fitSweep = true,
    renderScale = 1,
    feather = 0,
    perf,
    rig = 'auto',
    captureFit = 'height',
    focusInput = true,
    observe,
    firstWovenHoldMs,
    preserveDrawingBuffer = false,
    antialias = false,
  } = opts;
  // `sortIntervalMs` is accepted and has no effect here: the engine re-sorts when the camera
  // ROTATES (one directional sort serves every view), not on a timer — docs/playcanvas-adapter.md.

  // controls:'page' — validated again here (./splat already did, at call time) because a test or
  // an advanced caller may reach this function directly.
  const ctl = resolveControls(opts);
  const pageMode = ctl.page;
  const depthOption = resolveDepthOption(opts.depth);
  if (pageMode && ctl.ignored.length) {
    console.info(
      `[inline3d/splat] controls:'page' — the page owns the camera, so ${ctl.ignored.join(', ')} ` +
        `${ctl.ignored.length === 1 ? 'is' : 'are'} ignored.`,
    );
  }
  // The rig question is answered by the page: its camera IS the rig.
  const rigOpts = pageMode ? { ...opts, rig: 'camera' } : opts;
  // `views` (docs/playcanvas-adapter.md §Viewpoints): 'ui' (default) | 'api' | false.
  const viewpointsMode = opts.viewpoints === undefined ? 'ui' : opts.viewpoints;
  if (!VIEWPOINT_MODES.includes(viewpointsMode)) {
    throw new TypeError(`@displayxr/inline3d/splat: viewpoints "${opts.viewpoints}" — expected 'ui', 'api' or false.`);
  }

  const perfResolved = playcanvasPerfSettings(perf);
  const aqOpt = resolveAutoQuality(opts.autoQuality);
  const viewer = new PlayCanvasSplatViewer(canvas, {
    pageCamera: pageMode,
    virtualDisplayHeight,
    fit,
    margin,
    depthLimit,
    fitSweep,
    orbit,
    idleSpin,
    renderScale,
    flipY,
    orbitMaxDeg: opts.orbitMaxDeg,
    orbitEase: opts.orbitEase,
    zoom: opts.zoom,
    feather,
    captureFit,
    nearClip: opts.nearClip,
    farClip: opts.farClip,
    sky: opts.sky,
    viewerEase: opts.viewerEase,
    cursor: opts.cursor,
    // Opt-in; undefined = the viewer's own default (a transparent clear).
    clearColor: opts.clearColor,
  });

  let handle = null;
  let unbindFocusInput = null;
  // `depth: 'auto'` (opt-in): the comfort factor, multiplied under setStereo's on the DISPLAY rig
  // declareDisplay sends (camera rigs and setVideo's own rig never carry it). Without the option:
  // inert, `depthFactor` 1, nothing measured, nothing declared.
  const depth = attachComfortDepth(out, {
    option: depthOption,
    canvas,
    getTile: () => handle,
    getBounds: () => (out.rig && out.rig.type !== 'camera' && !vid?.on ? framedSubjectBounds(viewer) : null),
    getVH: () => viewer.vH,
    apply: () => {
      if (!pageMode && !vid?.on && out.rig?.type !== 'camera' && lastDisplayBase) declareDisplay(lastDisplayBase);
    },
    tag: '[inline3d/splat]',
  });
  if (pageMode) depth.ignore("controls:'page' (the page's camera rig)");

  // ── diagnostics (diag / ?dxrdiag — ./inline3d-splat-diag.js) ──
  const diagCfg = resolveDiag(opts.diag);
  if (diagCfg.unknown.length) console.warn(`[inline3d/splat] diag: unknown switch(es) ${diagCfg.unknown.join(', ')} — known: ${DIAG_SWITCHES.join(', ')}.`);
  const diag = diagCfg.on ? new DiagRecorder({ switches: diagCfg.switches }) : null;
  /** norig: armed by the first setSource — from then on the declared rig is kept. */
  let rigLockArmed = false;
  if (diag) {
    diag.imageState = () => viewer.diagImageState();
    diag.rigState = () => {
      const rf = viewer.rigFrame;
      if (!viewer.rigTrack || !rf) return null;
      return {
        at: rf.located ? rf.located.id : null,
        in: rf.eye ? `${rf.eye.id}${rf.remapped ? '+' : ''}` : null,
        out: viewer._live?.active ? viewer._live.path : null,
      };
    };
    diag.observeLongTasks();
    diag.observeLongFrames();
    diag.log(`on — switches [${[...diag.switches].join(', ') || 'none'}]; dump: copy(__dxrDiag.dump())`);
  }
  let removed = false;
  // ── autoQuality (./inline3d-auto-quality.js): this tile on the page's one controller ──
  const quality = aqOpt ? makeQuality(aqOpt) : null;
  function makeQuality(o) {
    const page = pageQuality();
    let scaleFixed = opts.renderScale !== undefined;
    let recommended = 1; // of the window, in 3D: the display's own view scale
    let asked = false;
    let on = false;
    const countFixed = Number.isFinite(perfResolved.settings.splatBudget);
    const top = () => (scaleFixed ? viewer.renderScale : Math.min(viewer.scaleCap ?? 1, viewer._mode === 'mono' ? 1 : recommended));
    // The scene's own levels, finest first. Whole levels only: a budget between two of them gives a mix
    // that cannot be predicted, or no change at all.
    const counts = () => {
      const c = current?.kind === 'streamed' ? current.res?.data?.counts : null;
      return Array.isArray(c) ? c : [];
    };
    const levels = () => {
      const all = counts();
      const fit = all.filter((c) => c <= (o.maxSplats ?? Infinity));
      return fit.length ? fit : all.slice(-1);
    };
    const tile = {
      remember: o.remember,
      target: o.target, first: o.first,
      pace(ms) {
        viewer.paceMs = o.pace ? ms : 0;
      },
      mode: () => viewer._mode,
      range: () => ({
        // Fewer splats only where the page says the levels are clean: a badly reduced level has holes.
        levels: o.count && !countFixed ? levels() : [],
        scale: top(),
        floor: o.floor,
        scaleFixed,
      }),
      apply(q) {
        const level = counts().indexOf(q.count);
        if (level >= 0) {
          const g = current.entity?.gsplat;
          if (g) g.lodRangeMin = level; // nothing finer than this
          viewer.setTileBudget(Math.ceil(q.count * 1.02)); // … and room for all of it
        }
        if (!scaleFixed) {
          const full = top();
          const stretch = o.method === 'stretch' && viewer.setDrawScale(q.scale / full);
          if (!stretch) viewer.setDrawScale(1);
          const store = stretch ? full : q.scale;
          if (viewer.renderScale !== store) {
            viewer.renderScale = store;
            viewer._scheduleResize();
          }
        }
        o.onChange?.(q);
      },
    };
    /** The display's recommended view scale, once, from the live layer. The larger axis: never too soft. */
    const ask = () => {
      asked = true;
      Promise.resolve(handle?.getDisplayInfo?.()).then((i) => {
        const x = i?.recommendedViewScaleX;
        const y = i?.recommendedViewScaleY;
        if (removed || !(x > 0) || !(y > 0)) return;
        // It is a share of the window's real pixels; the store counts at most 2 per CSS px.
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const v = Math.min(1, (Math.max(x, y) * dpr) / Math.min(dpr, 2));
        if (v === recommended) return;
        recommended = v;
        if (on) page.update(tile, { search: false });
      }, () => {});
    };
    // A phone's address bar or a caption that wraps moves the box a little: the answer still holds.
    let seen = { mode: viewer._mode, px: viewer.boxPx || 1 };
    viewer.onBoxChange = ({ mode, px }) => {
      const search = mode !== seen.mode || Math.abs(Math.log(px / seen.px)) > Math.log(1.25);
      if (search) seen = { mode, px };
      if (on) page.update(tile, { search });
    };
    viewer.onDrawn = (t, drawn) => {
      if (!asked && viewer._mode === '3d') ask();
      if (!on) return;
      // A reveal or a transition sets its own cost: not a measurement of this scene.
      const busy = viewer._hooks.length > 0 || (!!fx?.active && fx.list().some((e) => e.playing || e.waiting));
      page.frame(tile, t, drawn, busy);
    };
    return {
      /** The asset is in (the first, or a setSource): its count is known now. */
      loaded() {
        on = true;
        page.add(tile);
      },
      fixScale() {
        if (scaleFixed) return;
        scaleFixed = true;
        viewer.setDrawScale(1);
        if (on) page.update(tile);
      },
      report: () => page.report(tile),
      dispose() {
        on = false;
        viewer.onDrawn = viewer.onBoxChange = null;
        page.remove(tile);
      },
    };
  }
  // ── handle.setView state (docs/playcanvas-adapter.md §Viewpoints). Declared up here: remove(),
  // replayed from the deferred stub during attach, and the handle's `views` / `view` getters read it.
  /** The current asset's views, internal entries (./inline3d-splat-viewpoints.js buildViewList). */
  let viewList = [];
  /** handle.views: the frozen public list. */
  let viewPublic = Object.freeze([]);
  /** handle.view: the current view's id; null with no views, or after setRig moved the pose. */
  let viewId = null;
  /** Where the latest setView is heading (index), so next / previous step from the destination. */
  let viewTarget = -1;
  let viewSeq = 0;
  /** The pending setView's resolver, or null. */
  let viewPending = null;
  /** setView's stereo multiplier on the declared rig's ipd (1 outside a transition). */
  let viewDepthK = 1;
  /** How long a view-driven declaration keeps the viewer ease from easing the jump it causes
   * (the runtime's views follow a declaration a frame or more later). */
  const VIEW_EASE_HOLD_MS = 250;
  /** Views already warned about (the camera-rig comfort cone), per asset. */
  let viewWarned = new Set();
  /** The tile chrome (chevrons + label), or null. */
  let viewUi = null;
  /**
   * The flight state on screen — `{ rig, lens }`, the content-space dxr rig the viewer shows right
   * now — while a setView move is in flight or was overtaken mid-flight; null once a view (or any
   * rig) is applied the normal way. Non-null means the declared rig is the flight's, not out.rig's.
   */
  let viewLive = null;
  /** The panel facts the rig converters need, from getDisplayInfo() (defaults until it lands). */
  let viewMetrics = null;
  // handle.setLayerRig: the per-rig cameras and where they read the declared rig from.
  // Kill switch `nolayerrig`: requests are recorded but every layer stays on the eye camera.
  function layerRigs() {
    if (!viewer.layerRigs) {
      viewer.layerRigs = new LayerRigCameras(viewer);
      viewer.layerRigs.disabled = !!diag?.has('nolayerrig');
      viewer.layerRigSource = () => out.viewRig || null;
    }
    return viewer.layerRigs;
  }
  /** prepareSource: prepared handle → { loaded, state: 'ready' | 'used' | 'disposed', dispose }. */
  const preparedAssets = new WeakMap();
  const livePrepared = new Set();
  /** The asset on screen: its resource, kind, the pick data it keeps. */
  let current = null; // { asset, entity, res, kind, streamedBounds, alpha8, pickCentres }
  // handle.setVideo (below). Declared up here: a remove() queued before load runs during attach.
  let vid = null;
  let videoSeq = 0;
  /** The pending setVideo's canceller (a newer call, setVideo(null) or remove() supersedes it). */
  let cancelPendingVideo = null;
  let warnedAutoplayMuted = false;

  // The per-eye buffer scale IN FORCE: the request (the `renderScale` option, or the last
  // setRenderScale) times the device-limit clamp — e.g. 0.8 for a request of 1 on a device whose
  // MAX_TEXTURE_SIZE cannot hold the full SBS store (./inline3d-buffer-limit.js).
  // `renderScaleRequested` is the request as given. Real accessors: Object.assign below would
  // copy a getter's value once.
  Object.defineProperty(out, 'renderScale', { get: () => viewer.effectiveRenderScale, enumerable: true, configurable: true });
  Object.defineProperty(out, 'renderScaleRequested', { get: () => viewer.renderScale, enumerable: true, configurable: true });
  // setVideo's current element: the <video> the plane is SHOWING (not one still waiting for its first
  // frame), else null. Read-only. A player attached to this handle (./player attachPlayer) reads it
  // to notice another setVideo taking the slot, which no event reports.
  Object.defineProperty(out, 'videoElement', { get: () => (vid && vid.on ? vid.el : null), enumerable: true, configurable: true });
  // The tile's canvas, for page chrome that sits beside it (attachPlayer's controls are its siblings).
  Object.defineProperty(out, 'canvas', { value: canvas, enumerable: true, configurable: true });
  // The current eye offset (after the unit-disc clamp), a fresh object per read.
  Object.defineProperty(out, 'viewOffset', {
    get: () => ({ x: viewer._viewOffset[0], y: viewer._viewOffset[1] }),
    enumerable: true,
    configurable: true,
  });
  Object.assign(out, {
    backend: 'playcanvas',
    engine: null, // { app, root, camera } once the engine has booted — see below
    viewer,
    mesh: null,
    frame: null,
    camera: null,
    rig: null,
    perf: perfResolved.applied,
    setPose: (p) => viewer.setPose(p),
    // On a display-rig view (setView) the rest pose is that view's turn of the subject.
    resetPose: () => {
      viewer.resetPose();
      if (out.rig?.placement && !pageMode) applyViewPlacement(out.rig, false);
    },
    /**
     * controls:'page' — the page's camera for the next frame drawn. See normalizeCameraPose for
     * the arguments; last call wins; a page that stops calling keeps its last pose.
     */
    setCameraPose(matrixWorld, o) {
      if (!pageMode) {
        throw new Error(
          "@displayxr/inline3d/splat: setCameraPose() needs addSplat(…, { controls:'page' }) — " +
            'with the default controls the SDK owns the camera (use setPose).',
        );
      }
      const pose = normalizeCameraPose(matrixWorld, o);
      if (!warnedNonUniform && !pageRigTRS(pose.matrixWorld, flipY).uniform) {
        warnedNonUniform = true;
        console.warn(
          "[inline3d/splat] controls:'page' — matrixWorld has a NON-uniform scale; the adapter uses " +
            'its geometric mean. A camera pose is rotation + translation + at most a uniform scale.',
        );
      }
      lastPagePose = pose;
      viewer.setPageCamera(pose);
      return out;
    },
    /** The last pose the page set (a copy), or null before the first setCameraPose. */
    getCameraPose() {
      if (!lastPagePose) return null;
      return {
        matrixWorld: Float32Array.from(lastPagePose.matrixWorld),
        verticalFovDeg: lastPagePose.verticalFovDeg,
        near: lastPagePose.near,
        far: lastPagePose.far,
        convergence: lastPagePose.convergence,
      };
    },
    getFocus: (o) => {
      if (pageMode) return pageFocusPoint();
      // In MODEL space, like setFocus takes it.
      const f = viewer.getFocus(o);
      return contentToModel([f.x, f.y, f.z]);
    },
    setFocus(point, o = {}) {
      if (!out.mesh || !out.rig) return out;
      if (pageMode) return pageSetFocus(point, o);
      const model = point == null ? out.rig.focusDefault : toArray3(point);
      out.rig.focus = model;
      out.rig.focusSource = point == null ? out.rig.focusDefaultSource : 'set';
      out.rig.convergence = planeDistance(out.rig.rest, model);
      releaseConvergence(o); // the latest call wins: the glass goes back to following the focus
      viewer.setFocus(modelToContent(model), o);
      return out;
    },
    pick(clientX, clientY) {
      return pickModel(clientX, clientY);
    },
    setSource,
    /**
     * End a running setSource transition now (its end state at once); a no-op when none runs.
     * The same thing a newer setSource does to an older one in flight (`pendingSwap.finish()`),
     * exposed for a page that leaves the photo mid-crossfade and must not wait for it.
     */
    finishSwap() {
      pendingSwap?.finish();
      return out;
    },
    prepareSource,
    setRig,
    setView,
    /**
     * Compile `entity`'s mesh programs (content under handle.engine.root) off the frame, before
     * it is shown — viewer.warmEntity. Resolves the number of programs warmed.
     */
    async warmEntity(entity, o) {
      await booted;
      await first.catch(() => null);
      return removed ? 0 : viewer.warmEntity(entity, o);
    },
    /**
     * Destroy `entity` (content under handle.engine.root) and release the programs its materials
     * linked, and its container `asset` when nothing else draws from it — viewer.releaseEntity.
     * Returns { programs, container }.
     */
    releaseEntity(entity, o) {
      return removed ? { programs: 0, container: null } : viewer.releaseEntity(entity, o);
    },
    setStereo,
    setConvergence,
    setDepthEnvelope,
    /**
     * This tile in physical units (core TileHandle.displayMetrics, from getDisplayInfo()). Never
     * rejects: defaults, flagged in `source`, where the display cannot say.
     */
    async displayMetrics() {
      let info = null;
      try {
        info = (await handle?.getDisplayInfo?.()) ?? null;
      } catch {
        /* no display API / no live layer: the defaults */
      }
      return displayMetricsFrom(info, canvas.getBoundingClientRect(), globalThis.devicePixelRatio || 1);
    },
    setVideo,
    /**
     * Draw a layer of this tile's engine through the DISPLAY rig (round, physical-depth stage
     * objects) while the splat and the declared view rig stay on the photo's camera rig — or back
     * on the camera rig ('camera'). No second full pass: one extra camera over the named layers,
     * into the same target, in composition order. docs/playcanvas-adapter.md §setLayerRig and
     * docs/proposals/layer-display-rig.md (the exact mapping, and why it is not Kooima).
     * Options (`viewerDistance`, `gain`, `planeOffset`, `planeDistance`) are tile-wide and MERGE
     * (a key given replaces; `null` clears) — see setLayerRigOptions.
     * Works on both view paths (RenderViews and the N-camera fallback); layerRigState() says
     * whether it engaged and, if not, why.
     */
    setLayerRig(layer, rig, o = {}) {
      const r = validateLayerRig(layer, rig, o);
      layerRigs().set(layer, r.rig, r.opts);
      return out;
    },
    /**
     * Change the per-eye buffer scale live (the `renderScale` option): e.g. full resolution on a
     * screen that hides the splat and draws only stage quads, 0.6 elsewhere. The backing store is
     * resized on the next animation frame (never mid-frame). The request is kept as given
     * (`renderScaleRequested`); the store is still clamped to the device's GL limits, and
     * `renderScale` reports what is in force. Returns the handle.
     */
    setRenderScale(s) {
      if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0 || s > 4) {
        throw new RangeError('@displayxr/inline3d/splat: setRenderScale takes a number in (0, 4].');
      }
      if (viewer.renderScale !== s) {
        viewer.renderScale = s;
        viewer._scheduleResize();
      }
      quality?.fixScale(); // the page chose: autoQuality leaves the scale alone from here
      return out;
    },
    /**
     * The 2D tier's eye offset: `{x, y}` normalised in the mono camera's plane (+x right, +y up),
     * clamped to the unit disc; |offset| = 1 swings the line of sight to the focus by orbitMaxDeg
     * (15°), off-axis so the focus plane stays put — a head-parallax analogue (a phone's tilt)
     * where there are no tracked eyes. Composes with the orbit. A snap: ease it in the page.
     * `null` = {0, 0}. Mono only — a no-op for the pixels in woven 3D (the head tracker owns the
     * eyes; the value is kept for a later fall back to 2D) and on controls:'page'.
     */
    setViewOffset(o) {
      const x = o == null ? 0 : o.x ?? 0;
      const y = o == null ? 0 : o.y ?? 0;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw new TypeError('@displayxr/inline3d/splat: setViewOffset takes {x, y} finite numbers (or null).');
      }
      viewer.setViewOffset(x, y);
      return out;
    },
    /** Change the layer rig's tile-wide options live (no layer change): merge, `null` clears. */
    setLayerRigOptions(o = {}) {
      layerRigs().setOptions(validateLayerRigOptions(o, 'setLayerRigOptions'));
      return out;
    },
    /**
     * What setLayerRig is doing: `path` ('renderviews' | 'ncamera' | 'mono') and `engaged` (the
     * display-rig views were applied on the last drawn frame), `reason` when not, and the numbers
     * (`viewerDistance`, `gain`, `planeM` — the plane that lands on the glass, as a distance from
     * the photo's camera — `photoConvergenceM`, `planeOffset`, `located`).
     */
    layerRigState() {
      const lr = viewer.layerRigs;
      if (lr) return lr.state();
      return { display: [], disabled: false, path: null, engaged: false, rounded: false, reason: 'no layer on the display rig', viewerDistance: DEFAULT_VIEWER_DISTANCE_M, viewerDistanceSource: 'default', gain: null, planeM: null, photoConvergenceM: null, planeOffset: 0, located: null };
    },
    /**
     * An unlit material showing the left half of `texture` to left-eye views and the right half to
     * right-eye views (format 'sbs' | 'tb' | 'mono'), on any mesh — mono / 2D: the left half. Needs
     * the engine (after `ready`). docs/playcanvas-adapter.md §makeSbsMaterial.
     */
    makeSbsMaterial(texture, o = {}) {
      if (!viewer.app || !viewer.pc) throw new Error('@displayxr/inline3d/splat: makeSbsMaterial() needs the engine — call it after `await handle.ready`.');
      return makeSbsMaterial(viewer.pc, texture, o);
    },
    /**
     * Play a transition effect (inflate, deflate, sweep, dissolve, fade, pulse, custom) — see
     * docs/splat-effects.md. Validated now; runs once the first asset is on screen. Resolves
     * { finished } (false when stopped or replaced).
     */
    playEffect(name, o = {}) {
      validateEffectCall(name, o, 'play');
      return first.then(() => (fx && !removed ? fx.play(name, o) : { finished: false }));
    },
    warmEffect,
    /** Set a persistent effect (grade, clip, custom), hold a transition at `progress`, or null to remove. */
    setEffect(name, params) {
      validateEffectCall(name, params, 'set');
      if (fx) fx.set(name, params);
      else fxPending.push(['set', name, params]);
      return out;
    },
    /** Stop one effect (or all): `finish: true` jumps to its end state, else removes it. */
    stopEffect(name, o = {}) {
      if (fx) fx.stop(name, o);
      else fxPending.push(['stop', name, o]);
      return out;
    },
    /** What is on: [{ name, scope, stage, playing, waiting, progress }]. */
    effects: () => (fx ? fx.list() : []),
    remove() {
      removed = true;
      cancelViewFlight({ resetDepth: false });
      viewUi?.dispose();
      viewUi = null;
      depth.dispose();
      dropVideo(); // before the app goes: the plane's rVFC, and a <video> this handle made
      current = null;
      for (const p of [...livePrepared]) p.dispose();
      fx?.dispose();
      fx = null;
      unbindFocusInput?.();
      viewer.onFocusChange = null;
      diagLoop?.remove();
      diag?.dispose();
      handle?.remove();
      quality?.dispose(); // before the viewer: it may still be asked to resize
      viewer.dispose(); // app.destroy(): every entity — ours and any a page added — goes with it
    },
    exclude: (el) => handle?.exclude(el),
    unexclude: (el) => handle?.unexclude(el),
    stats: () => splatStats(),
  });
  // `onFocusChange` is a plain data property of the handle, read at CALL time — so a callback
  // assigned before this module loaded (on the stub ./splat returned) is the one that fires.
  if (!('onFocusChange' in out)) out.onFocusChange = null;
  // `onViewChange` likewise: ({ from, to, transition }) on a setView's arrival.
  if (!('onViewChange' in out)) out.onViewChange = null;
  // handle.views / handle.view: real accessors (Object.assign above would copy a value once).
  Object.defineProperty(out, 'views', { get: () => viewPublic, enumerable: true, configurable: true });
  Object.defineProperty(out, 'view', { get: () => viewId, enumerable: true, configurable: true });

  /** Model (the file's own frame) → content (the engine world, after the flip). */
  function modelToContent(m) {
    return flipY ? [m[0], -m[1], -m[2]] : [m[0], m[1], m[2]];
  }
  function contentToModel(c) {
    return flipY ? [c[0], -c[1], -c[2]] : [c[0], c[1], c[2]];
  }

  // ── splat effects (./inline3d-splat-effects.js) ──
  let fx = null;
  const fxPending = []; // setEffect / stopEffect before the first asset landed
  const revealSpec = resolveRevealOption(opts.reveal); // throws on a bad one (./splat did too)
  /** A promise resolved after `n` more viewer ticks: the first draw of a new asset builds its
   * work buffer (hundreds of ms on a big file) and must not eat an effect's clock. */
  const afterTicks = (n) =>
    new Promise((resolve) => {
      let k = 0;
      viewer._hooks.push(() => {
        if (++k < n) return true;
        resolve();
        return false;
      });
    });
  function makeEffects(pc) {
    const ctx = {
      pc: () => pc,
      app: () => viewer.app,
      now: () => now(),
      eyes: () => viewer.eyeFrame(),
      focus: () => {
        if (pageMode) {
          const f = pageFocusPoint();
          return f ? modelToContent(f) : viewer.eyeFrame().origin;
        }
        const f = viewer.getFocus();
        return [f.x, f.y, f.z];
      },
      framing: () => out.frame,
      pick: (x, y) => {
        const m = pickModel(x, y);
        return m ? modelToContent(m) : null;
      },
      modelToContent,
      entity: () => current?.entity ?? null,
    };
    const f = new SplatEffects(ctx);
    viewer.onEffectsTick = (t) => {
      if (!f.active) return;
      f.tick(t);
      f.flush();
    };
    return f;
  }

  // ── controls:'page' state (null/unused on the viewer's own controls) ──
  let lastPagePose = null; // what the page last handed setCameraPose, validated
  let warnedNonUniform = false;
  // The convergence the adapter owns when the page gives none, in MODEL units (so it is stable
  // while the camera moves): the waterfall's on load / setSource, a setFocus after that. Eased
  // toward `target` at the viewer's FOCUS_EASE unless snapped.
  const pageFocus = { d: Number.NaN, target: Number.NaN, fired: Number.NaN, source: null };

  let initialViewRig = null; // the rig addScene is created with (controls:'page'), else the shorthand
  if (wall && wall.supported) {
    const onFrame = diag
      ? (views, layer, frame) => {
          const t = performance.now();
          viewer.onFrame(views, layer, frame);
          diag.frame(views, t); // after the draw: the overlay state is what this frame showed
        }
      : viewer.onFrame;
    handle = wall.addScene(canvas, onFrame, {
      // controls:'page' starts on a camera rig (attach, provisional FOV/convergence until the page
      // and the waterfall say otherwise); the display rig's height means nothing there.
      ...(pageMode
        ? { viewRig: (initialViewRig = pageViewRig({ verticalFovDeg: viewer.page.fov, convergence: 2, comfortDepth: ctl.comfortDepth })) }
        : { virtualDisplayHeight }),
      onLayerLost: viewer.onLayerLost,
      bufferClamped: true, // this viewer clamps its own buffer; the core must never touch its context
      ...(observe ? { observe } : {}),
      ...(firstWovenHoldMs !== undefined ? { firstWovenHoldMs } : {}),
      // The SDK covers this canvas across a move/resize (core rectCover): on by default here, the
      // preview tier; 'off' for a page that runs its own cover.
      rectCover: opts.rectCover === undefined ? 'auto' : opts.rectCover,
      // The entry's double-attach claim (guardedAttach): lets THIS registration through.
      _dxrClaim: opts._dxrClaim,
    });
  } else {
    viewer.startMono();
  }
  const coreStats = handle && typeof handle.stats === 'function' ? handle.stats.bind(handle) : null;
  // Every rig this tile declares, by VALUE (./inline3d-splat-rig-map.js): which one a frame's
  // views were located for is read off the views, so each photo can be drawn through its own rig
  // while a declaration is in flight or while a live outgoing photo is still on screen.
  // `?dxrdiag=oldrig` turns it off (views drawn as located; the live outgoing's node chain).
  if (handle && typeof handle.setViewRig === 'function' && !diag?.has('oldrig')) {
    const rt = (viewer.rigTrack = new RigTracker());
    rt.note(initialViewRig || { type: 'display', virtualDisplayHeight });
    const push = handle.setViewRig;
    handle.setViewRig = (rig) => {
      const r = push.call(handle, rig);
      rt.note(rig);
      return r;
    };
  }
  let diagLoop = null;
  if (diag) {
    // Every rig push, logged with its values; under `norig`, every push after the first
    // setSource is DROPPED (the rig declared before it stays in force).
    if (handle && typeof handle.setViewRig === 'function') {
      const push = handle.setViewRig;
      handle.setViewRig = (rig) => {
        if (diag.has('norig') && rigLockArmed) {
          diag.rig(rig, { dropped: true });
          return false;
        }
        diag.rig(rig);
        return push(rig);
      };
    }
    diagLoop = startDiagLoop(diag, { overlay: !diag.has('nooverlay') && !!handle });
    // 2D DOM over the woven canvas: out of the weave (a no-op where occlusion is automatic).
    if (diagLoop?.el) handle?.exclude?.(diagLoop.el);
    registerDiag(diag);
  }
  // Settle the stub's `firstWoven` (addSplatDeferred) with the core handle's own.
  if (typeof out._resolveFirstWoven === 'function') {
    out._resolveFirstWoven(handle ? handle.firstWoven : Promise.resolve(Object.freeze({ woven: false, confirmed: false, reason: 'unsupported', ms: 0 })));
    delete out._resolveFirstWoven;
  }
  // The core window's `rewoven()`, forwarded like `firstWoven`: a page covers the canvas across a
  // rect change (a shared canvas moved into a box, fullscreen) and releases on this. Without a
  // session it settles `woven: false, reason: 'unsupported'` at once, the same shape. Replaces the
  // deferred stub's forwarder, as `setSource` does.
  out.rewoven = () => (handle && typeof handle.rewoven === 'function' ? handle.rewoven() : Promise.resolve(Object.freeze({ woven: false, confirmed: false, reason: 'unsupported', ms: 0 })));

  // addSplat's `displayRigLayers` sugar: [layer, …] or { layers: [...], viewerDistance, gain }.
  if (opts.displayRigLayers !== undefined) {
    const d = opts.displayRigLayers;
    const list = Array.isArray(d) ? d : d && Array.isArray(d.layers) ? d.layers : null;
    if (!list) throw new TypeError('@displayxr/inline3d/splat: displayRigLayers — expected an array of layers, or { layers, viewerDistance?, gain?, planeOffset?, planeDistance? }.');
    const o = Array.isArray(d) ? {} : Object.fromEntries(Object.entries(d).filter(([k]) => k !== 'layers'));
    for (const l of list) out.setLayerRig(l, 'display', o);
  }
  // ── controls:'page': focus = the convergence point on the page camera's view axis ──
  /** The convergence distance for THIS frame, in page units, and where it came from. */
  function pageConvergence() {
    const ax = pageViewAxis(viewer.page.matrix);
    if (lastPagePose && lastPagePose.convergence !== null) {
      return { d: lastPagePose.convergence, ax, source: 'page' };
    }
    const dm = Number.isFinite(pageFocus.d) ? pageFocus.d : 2;
    return { d: dm / (ax.scale || 1), ax, source: out.rig?.focusSource ?? 'default' };
  }
  function pageFocusPoint() {
    if (!out.rig) return null;
    const { d, ax } = pageConvergence();
    const dm = d * ax.scale;
    return [ax.origin[0] + ax.forward[0] * dm, ax.origin[1] + ax.forward[1] * dm, ax.origin[2] + ax.forward[2] * dm];
  }
  function pageSetFocus(point, { snap = false } = {}) {
    let dm;
    if (point == null) {
      dm = out.rig.convergenceDefault;
      out.rig.focus = out.rig.focusDefault;
      out.rig.focusSource = out.rig.focusDefaultSource;
    } else {
      const m = toArray3(point);
      const ax = pageViewAxis(viewer.page.matrix);
      dm = (m[0] - ax.origin[0]) * ax.forward[0] + (m[1] - ax.origin[1]) * ax.forward[1] + (m[2] - ax.origin[2]) * ax.forward[2];
      if (!(dm > 0)) {
        console.warn('[inline3d/splat] setFocus: that point is behind the page camera — focus unchanged');
        return out;
      }
      out.rig.focus = m;
      out.rig.focusSource = 'set';
    }
    pageFocus.target = dm;
    if (snap || !Number.isFinite(pageFocus.d)) pageFocus.d = dm;
    return out;
  }
  /** Per tick (before the draw, so the rig drives the next locate): ease, declare, notify. */
  function pageTick() {
    if (Number.isFinite(pageFocus.target) && pageFocus.d !== pageFocus.target) {
      const dd = pageFocus.target - pageFocus.d;
      pageFocus.d = Math.abs(dd) < 1e-6 ? pageFocus.target : pageFocus.d + dd * FOCUS_EASE;
    }
    const { d, source } = pageConvergence();
    out.viewRig = pageViewRig(
      {
        verticalFovDeg: viewer.page.fov,
        convergence: d,
        comfortDepth: ctl.comfortDepth,
        ipdFactor: out.rig ? out.rig.ipdFactor : Number.isFinite(opts.ipdFactor) ? opts.ipdFactor : 1,
        parallaxFactor: out.rig ? out.rig.parallaxFactor : Number.isFinite(opts.parallaxFactor) ? opts.parallaxFactor : 1,
      },
      out.viewRig || {},
    );
    declareViewRig(handle, out.viewRig);
    if (!out.rig) return;
    out.rig.convergence = d;
    if (Math.abs(d - pageFocus.fired) > 1e-3 || source !== pageFocus.source) {
      pageFocus.fired = d;
      pageFocus.source = source;
      const cb = out.onFocusChange;
      if (typeof cb === 'function') cb(pageFocusPoint(), { focusSource: source });
    }
  }
  if (pageMode) viewer.onTick = pageTick;

  // onBeforeFrame: the page's game step INSIDE this adapter's frame, before the tick and the
  // draw — so a setCameraPose made in it is what this frame renders (zero lag, the attach
  // pattern). The session rAF (3D) and the window rAF have no guaranteed order, so a pose set
  // from the page's own rAF may be one frame late. A throw is the page's bug: warned once, and
  // the frame still renders (with whatever pose it had).
  if (pageMode && typeof opts.onBeforeFrame === 'function') {
    const cb = opts.onBeforeFrame;
    let lastT = 0;
    let warned = false;
    viewer._beforeFrame = (views) => {
      const t = now();
      const dt = lastT ? Math.min((t - lastT) / 1000, MAX_DT_S) : 0;
      lastT = t;
      try {
        cb({ time: t, views, dt });
      } catch (err) {
        if (!warned) {
          warned = true;
          console.warn('[inline3d/splat] onBeforeFrame threw (warned once; frames keep rendering)', err);
        }
      }
    };
  }

  // ── focus → view rig ──
  let lastConvergence = Number.NaN;
  // The camera rig's descriptor object (rewritten in place per focus change) and the DISPLAY rig
  // declared through setViewRig, if any. `declaredDisplay` null + no camera rig pushed = the
  // `virtualDisplayHeight` shorthand addScene was built with, which is where every non-page tile
  // starts. A display rig after a camera rig has to be SENT (the shorthand cannot be restored),
  // as the explicit descriptor it is shorthand for (displayRig: identity pose, factors 1).
  let camRigObj = null;
  let declaredDisplay = pageMode ? 'page' : 'shorthand';
  // handle.setConvergence: the glass at a distance of its own instead of at the focus. `target`
  // null = follow the focus; `cur` is what is declared (NaN = no override, nothing easing). Both in
  // MODEL units along the rest camera's axis, as rig.convergence. `early`: set before the first asset.
  const conv = { target: null, cur: Number.NaN, early: false };
  let warnedConvDisplay = false;
  /** The focus's distance along the rest camera's view axis — the PLANE, not the ray length. */
  function focusPlaneDistance() {
    const pose = viewer.mono.pose;
    const f = viewer.getFocus();
    // three looks down −z
    return (f.x - pose[12]) * -pose[8] + (f.y - pose[13]) * -pose[9] + (f.z - pose[14]) * -pose[10];
  }
  /** Back to following the focus: eased by the tick, or now. */
  function releaseConvergence({ snap = false } = {}) {
    conv.target = null;
    conv.early = false;
    if (snap) conv.cur = Number.NaN;
  }
  /**
   * handle.setConvergence(distance | null, { snap }) — move ONLY the zero-disparity plane of a
   * camera rig (a "focus" slider). The focus point, the orbit pivot, the pose, the lens and the
   * stereo scalars stay; setFocus moves the pivot too. null: back to the focus's own distance, as
   * is every new asset (setSource), setRig, setView and setFocus. Never clamped.
   */
  function setConvergence(distance, { snap = false } = {}) {
    if (pageMode) {
      throw new Error("@displayxr/inline3d/splat: setConvergence() is not available with controls:'page' — pass `convergence` to setCameraPose().");
    }
    validateConvergence(distance);
    if (out.rig && out.rig.type !== 'camera') {
      if (!warnedConvDisplay) {
        warnedConvDisplay = true;
        console.warn('[inline3d/splat] setConvergence: a display rig has no convergence distance (its glass is the virtual display) — ignored.');
      }
      return out;
    }
    if (distance === null) releaseConvergence({ snap: snap || !out.rig });
    else {
      conv.target = distance;
      conv.early = !out.rig;
      if (snap || !out.rig) conv.cur = distance;
      // From where the glass is now (an ease already running carries on from its own value).
      else if (!Number.isFinite(conv.cur)) conv.cur = out.rig.convergence;
    }
    if (snap) pushViewRig(true);
    return out;
  }
  /** Per tick: ease the override toward its distance, or back to the focus, and declare it. */
  function convergenceTick() {
    if (!Number.isFinite(conv.cur)) return;
    // Held while something else owns the rig (the mono pose is not the photo's then either).
    if (vid?.on || viewLive || out.rig?.type !== 'camera') return;
    const goal = conv.target ?? focusPlaneDistance();
    if (!(goal > 0)) {
      conv.cur = Number.NaN;
      return;
    }
    const dd = goal - conv.cur;
    const there = Math.abs(dd) <= 1e-4 * goal;
    conv.cur = there ? goal : conv.cur + dd * FOCUS_EASE;
    // Relative, not pushViewRig's absolute threshold: a scene can be 0.005 units deep.
    const moved = !(Math.abs(conv.cur - lastConvergence) <= 1e-9 * goal);
    if (there && conv.target === null) conv.cur = Number.NaN; // the focus drives it again
    if (moved) pushViewRig(true);
  }
  function pushViewRig(force) {
    if (pageMode) return; // pageTick declares the rig every frame
    if (vid?.on) return; // setVideo holds the display rig; exit re-declares what was there
    if (viewLive) return; // a setView flight declares its own rig every frame
    if (!out.rig || out.rig.type !== 'camera') return;
    const pose = viewer.mono.pose;
    // Convergence: setConvergence's distance while one is in force, else the focus's.
    const d = Number.isFinite(conv.cur) ? conv.cur : focusPlaneDistance();
    // A focus at or behind the camera has no zero-disparity plane in front of it: a transient
    // before the first focus lands, or a focus moved behind the camera. Keep the rig as declared;
    // convergence at infinity would put the whole scene in front of the glass.
    if (!(d > 0)) return;
    if (!force && Math.abs(d - lastConvergence) < 1e-3) return;
    lastConvergence = d;
    out.rig.convergence = d;
    const q = quatFromMatrix(pose);
    camRigObj ||= {};
    declaredDisplay = null;
    out.viewRig = camRigObj = cameraRigFromPose(
      {
        position: { x: pose[12], y: pose[13], z: pose[14] },
        orientation: { x: q[0], y: q[1], z: q[2], w: q[3] },
        fov: viewer.mono.fov,
      },
      {
        convergence: d,
        // × setView's transition multiplier (1 outside a transition): the hop's dip, the jump's flatten
        ipdFactor: out.rig.ipdFactor * viewDepthK,
        parallaxFactor: out.rig.parallaxFactor,
        out: camRigObj,
      },
    );
    declareViewRig(handle, out.viewRig);
  }
  viewer.onFocusChange = (f) => {
    pushViewRig(false);
    const cb = out.onFocusChange;
    // Second argument: which waterfall step the focus came from ('block', 'nearest-clump', …).
    if (typeof cb === 'function') cb(contentToModel([f.x, f.y, f.z]), { focusSource: out.rig?.focusSource ?? null });
  };
  // captureFit 'cover' re-crops on resize, which changes the rig's vertical FOV: re-declare it.
  viewer.onCaptureFov = () => pushViewRig(true);

  // ── stats ──
  function splatStats() {
    const c = current;
    const oct = c?.kind === 'streamed' ? c.res?.octree : null;
    const budget = viewer.tileBudget;
    return {
      // The window's own counters and frame clock (handle.stats() of any scene window), in 3D.
      ...(coreStats ? coreStats() : null),
      autoQuality: quality ? quality.report() : null,
      kind: c?.kind ?? null,
      resident: viewer.resident,
      peakResident: viewer.peakResident,
      budget: Number.isFinite(budget) ? budget : null,
      numSplats: out.mesh?.numSplats ?? 0,
      views: viewer._lastGood && viewer.is3D ? viewer._lastGood.entries.length : 1,
      lodLevels: oct ? oct.lodLevels : null,
      files: oct ? oct.files.length : null,
      filesLoaded: oct ? oct.fileResources.size : null,
      firstFrameMs: viewer.firstFrameAt,
    };
  }

  // ── pick ──
  /** The ray under a client point, in MODEL space (through the inverse pivot and the flip). */
  function modelRay(clientX, clientY) {
    const ndc = canvasNdc(canvas, clientX, clientY);
    if (!ndc) return null;
    const v = viewer.currentView();
    const invP = mat4Invert(v.proj);
    if (!invP) return null;
    const toContent = mat4Mul(viewer.rigMatrix(), v.pose);
    const a = transformPoint(invP, ndc.x, ndc.y, -1);
    const b = transformPoint(invP, ndc.x, ndc.y, 1);
    const o = contentToModel(transformPoint(toContent, a[0], a[1], a[2]));
    const e = contentToModel(transformPoint(toContent, b[0], b[1], b[2]));
    const d = [e[0] - o[0], e[1] - o[1], e[2] - o[2]];
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    return { o, d: [d[0] / len, d[1] / len, d[2] / len] };
  }

  /** The centres the engine sorts by, of the scene on screen (a Streamed SOG: of one loaded chunk). */
  viewer.centres = () => {
    const files = current?.kind === 'streamed' ? current.res?.octree?.fileResources : null;
    if (!files) return current?.res?.centers ?? null;
    for (const chunk of files.values?.() ?? []) if (chunk?.centers?.length) return chunk.centers;
    return null;
  };

  /**
   * EXACT nearest-centre pick over the FULL centre set, at pick time: the engine keeps every
   * centre for its own sort (`resource.centers`), and the adapter keeps one opacity byte per
   * splat to skip haze. A Streamed SOG picks over the chunks currently RESIDENT (no opacity
   * filter there yet). Returns a MODEL-space point.
   */
  function pickModel(clientX, clientY) {
    const c = current;
    if (!c) return null;
    const ray = modelRay(clientX, clientY);
    if (!ray) return null;
    if (c.kind === 'streamed') {
      let best = null;
      let bestT = Infinity;
      const res = c.res?.octree?.fileResources;
      if (res && typeof res.values === 'function') {
        for (const chunk of res.values()) {
          const xyz = chunk?.centers;
          if (!xyz || !xyz.length) continue;
          const p = nearestCentreToRay(xyz, ray.o, ray.d);
          if (!p) continue;
          const t = (p[0] - ray.o[0]) * ray.d[0] + (p[1] - ray.o[1]) * ray.d[1] + (p[2] - ray.o[2]) * ray.d[2];
          if (t < bestT) {
            bestT = t;
            best = p;
          }
        }
      }
      return best;
    }
    const full = c.res?.centers;
    if (full && full.length) return pickFull(c, full, ray);
    // The engine released its centres: fall back to the strided set kept at load.
    return c.pickCentres ? nearestCentreToRay(c.pickCentres, ray.o, ray.d) : null;
  }

  /**
   * The eye of the view on screen and an orthonormal frame at it, in MODEL space, plus the
   * direction extent of its frustum (gnomonic, per axis): what a pick index is built for. Every
   * pick ray of this view passes through `eye`. null when the view is not a plain perspective one.
   */
  function pickFrame() {
    const v = viewer.currentView();
    const invP = mat4Invert(v.proj);
    if (!invP) return null;
    const T = mat4Mul(viewer.rigMatrix(), v.pose);
    const at = (x, y, z) => contentToModel(transformPoint(T, x, y, z));
    const eye = at(0, 0, 0);
    const sub = (p) => [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const norm = (a) => {
      const l = Math.hypot(a[0], a[1], a[2]);
      return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : null;
    };
    const f = norm(sub(at(0, 0, -1)));
    if (!f) return null;
    let r = sub(at(1, 0, 0));
    const rf = dot(r, f);
    r = norm([r[0] - rf * f[0], r[1] - rf * f[1], r[2] - rf * f[2]]);
    if (!r) return null;
    const up = [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]];
    let U = 0;
    let V = 0;
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const d = sub(at(...transformPoint(invP, x, y, 1)));
      const z = dot(d, f);
      if (!(z > 0)) return null;
      U = Math.max(U, Math.abs(dot(d, r) / z));
      V = Math.max(V, Math.abs(dot(d, up) / z));
    }
    if (!(U > 0 && V > 0)) return null;
    // a margin past the frustum: a pick at its edge reaches a little outside it
    U = U * 1.1 + 0.02;
    V = V * 1.1 + 0.02;
    return { eye, f, r, up, U, V, key: [...eye, ...f, ...r, U, V].join(',') };
  }

  /**
   * A pick over the full centre set. The first pick from an eye position is the plain full scan
   * (a page picking once per frame pays what it always did); a SECOND pick from the same eye
   * builds a pick index for it (buildPickIndex: about one scan) and every further pick from there
   * reads a few cells — a burst of N picks costs ~2 scans, not N. Same answer as the full scan
   * (queryPickIndex falls back to it when it cannot answer exactly). `?dxrdiag=oldpick`: always
   * the full scan (the 1.21.1 path), for A/B.
   */
  function pickFull(c, full, ray) {
    const t0 = diag ? performance.now() : 0;
    let how = 'scan';
    let hit;
    if (!diag?.has('oldpick')) {
      const fr = pickFrame();
      if (fr) {
        const same = (p) => p && p.key === fr.key && p.xyz === full && p.alpha8 === c.alpha8;
        let ix = same(c.pickIx) ? c.pickIx.ix : null;
        if (!ix && same(c.pickPrev)) {
          const count = Math.floor(full.length / 3);
          ix = buildPickIndex(full, count, c.alpha8, fr.eye, fr.f, fr.r, fr.up, fr.U, fr.V);
          c.pickIx = ix ? { key: fr.key, xyz: full, alpha8: c.alpha8, ix } : null;
          how = 'build';
        }
        c.pickPrev = { key: fr.key, xyz: full, alpha8: c.alpha8 };
        if (ix) {
          hit = queryPickIndex(ix, full, ray.o, ray.d);
          if (hit !== undefined && how === 'scan') how = 'index';
        }
      }
    }
    if (hit === undefined) {
      hit = nearestCentreToRay(full, ray.o, ray.d, undefined, c.alpha8);
      if (how === 'build') how = 'build+scan';
      else if (how === 'index') how = 'scan';
    }
    if (diag) diag.pick(performance.now() - t0, how);
    return hit;
  }

  function bindFocusInput() {
    // controls:'page' binds no input at all: gestures are the page's (pick + setFocus remain).
    if (pageMode || focusInput === false || unbindFocusInput) return;
    unbindFocusInput = bindFocusGestures(canvas, {
      onDoubleClick: (e) => {
        if (vid?.on) return false; // a video plane: nothing to focus on
        const m = pickModel(e.clientX, e.clientY);
        if (!m) return false;
        out.rig.focus = m;
        out.rig.focusSource = 'picked';
        out.rig.convergence = planeDistance(out.rig.rest, out.rig.focus);
        releaseConvergence();
        viewer.setFocus(modelToContent(m));
        return true;
      },
      onReset: () => out.setFocus(null),
    });
  }

  // ── load ──
  let byteSeqLocal = 0;
  /** Fetch/parse one source into an engine asset, and read what the waterfall needs from it. */
  async function loadOne(pc, app, source, { background = false } = {}) {
    // prepareSource: our own passes run in idle periods; setSource: at the task's own priority.
    const y = background ? yieldIdle : yieldToMain;
    let bytes = null;
    if (typeof source !== 'string') {
      const buf = source instanceof Blob ? await source.arrayBuffer() : source;
      bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    }
    if (bytes) {
      // Also caught synchronously by ./splat for Uint8Array/ArrayBuffer; a Blob, and setSource,
      // only arrive here.
      const streamedErr = streamedBytesError(bytes, opts.fileName);
      if (streamedErr) throw new Error(`[inline3d/splat] ${streamedErr}`);
    }
    const fmt = engineFormatFor(source, bytes, opts.fileName, opts.fileType);
    if (!fmt) {
      throw new Error(
        "[inline3d/splat] engine:'playcanvas' reads .sog, .ply and a Streamed-SOG lod-meta.json; " +
          "this source is none of those. Pass engine:'spark' for .spz/.splat/.ksplat.",
      );
    }
    // The camera block off the SAME bytes, before the engine takes them (as the Spark path).
    let camera = null;
    let meta = null;
    let t0 = performance.now();
    if (bytes && (rigOpts.rig !== 'display' || viewpointsMode !== false)) meta = await readSogMeta(bytes);
    if (bytes && rigOpts.rig !== 'display') camera = sogCameraFromMeta(meta);
    perfSpan('readSogMeta(async)', t0);

    const url = bytes
      ? `inline3d-bytes-${++byteSeq}-${++byteSeqLocal}.${fmt.ext}`
      : fmt.streamed
        ? streamedEntryUrl(source)
        : source;
    const file = bytes
      ? { url, filename: url, contents: new Response(bytes) }
      : { url, filename: pathOf(url).split('/').pop() || url };
    const asset = new pc.Asset(url, 'gsplat', file);
    app.assets.add(asset);
    t0 = performance.now();
    await new Promise((resolve, reject) => {
      asset.ready(resolve);
      asset.once('error', (err) => reject(err instanceof Error ? err : new Error(String(err))));
      app.assets.load(asset);
    });
    perfSpan('engine-load(async)', t0);
    const res = asset.resource;
    const desc = describeResource(res);
    // A URL `.sog` carries its meta in the resource (the engine keeps unknown keys); a Streamed
    // SOG carries it in lod-meta.json (extras.displayxr.camera, else the top level). Both validated by the same reader.
    if (!bytes && rigOpts.rig !== 'display') camera = sogCameraFromMeta(desc.meta);
    if (!bytes) meta = desc.meta;
    // `views` (docs/playcanvas-adapter.md §Viewpoints): off the same meta as the camera block.
    const views = viewpointsMode === false ? [] : sogViewsFromMeta(meta);
    // SOG version 3 on an engine older than 2.24.1 (or a version this SDK does not know) loads
    // with no error and draws wrong: say so by name, once per file.
    const sogNote = sogEngineNote(desc.meta?.version, pc.version);
    if (sogNote) console.warn(`[inline3d/splat] ${sogNote}`, typeof source === 'string' ? source : '(bytes)');
    const cloud = desc.kind === 'flat' ? await readCloud(res, y) : null;
    // The cloud passes, each in its OWN task: framing, the rest-space sample and the pick set
    // were one ~60 ms main-thread block on a 1.18M-gaussian swap — pointer input waited on it.
    // Split with a yield between them (and a linear-time percentile in boundsFromPositions),
    // no single step is a long task any more. Same numbers, same order.
    const pre = { local: null, rest: null, pickCentres: null };
    if (cloud) {
      const walk = centresVisitor(cloud.xyz, cloud.opacity, cloud.total);
      await y();
      let t = performance.now();
      const framed = sampleCloudCentres(cloud.total, walk) || [];
      perfSpan('cloud:frame-sample', t);
      await y();
      // The percentile core per axis + the window pass, each in its own task (bit-identical to
      // boundsFromPositions): one ~60-80 ms task per 1.18M gaussians at 4× CPU before.
      t = performance.now();
      pre.local = await boundsFromPositionsAsync(framed, undefined, y);
      perfSpan('cloud:bounds', t);
      await y();
      t = performance.now();
      if (rigNeedsCloud(camera)) pre.rest = sampleCloudRestSpace(cloud.total, walk, camera?.rest);
      perfSpan('cloud:rest-sample', t);
      await y();
      t = performance.now();
      const s = sampleCloudCentres(cloud.total, walk, { cap: RIG_SAMPLE_CAP });
      pre.pickCentres = s ? s.slice() : null;
      perfSpan('cloud:pick-set', t);
      await y();
    }
    return { asset, res, desc, camera, cloud, pre, views };
  }

  /**
   * THE WATERFALL for one loaded asset: bounds, rig, lens, focus — then frame it. Shared by the
   * first load and every setSource, so a swapped-in file is judged exactly like a first one.
   */
  function applyLoaded(loaded) {
    const { cloud, desc } = loaded;
    const tB = performance.now();
    const local = loaded.pre?.local || null;
    const lift = (b) => ({ center: modelToContent(b.center), extent: b.extent.slice(0, 3) });
    // Measured first — the Spark path's order (a supplied frame is only a fallback there too).
    // A Streamed SOG has no cloud: there a caller's `frame` beats the octree-derived bounds
    // (describeResource: a count-weighted sample of the leaf boxes, else the raw root bound),
    // because both are coarser than a real measurement.
    const bounds = local
      ? lift(local)
      : desc.kind === 'streamed' && frame
        ? lift(frame)
        : desc.bounds
          ? lift(desc.bounds)
          : frame
            ? lift(frame)
            : null;

    // What the waterfall was fed, kept with the asset: handle.setRig re-resolves from exactly this
    // (never from a stale copy of the result), so setRig('camera') / ('auto') land where a load did.
    const rigIn = { camera: loaded.camera, sample: loaded.pre?.rest || null, bounds };
    // A setRig choice is STICKY across setSource: the new asset is resolved on the chosen rig.
    const resolved = resolveFor(rigIn, rigOverride ? rigOverride.type : 'auto');
    perfSpan('applyLoaded:rig', tB);
    out.camera = loaded.camera;
    out.rig = resolved;
    out.frame = bounds;
    // The tile budget, now that the kind is known: the caller's, else the streamed default on a
    // Streamed SOG, else the engine's (STREAMED_SPLAT_BUDGET, SPLAT_BUDGET_MODEL).
    const budget = tileSplatBudget(perfResolved, desc.kind);
    viewer.setTileBudget(budget);
    if (perfResolved.applied) {
      out.perf = budget !== undefined ? { ...perfResolved.applied, splatBudget: budget } : perfResolved.applied;
    }

    // The strided pick fallback (used only if the engine releases its full centre set).
    const pickCentres = loaded.pre?.pickCentres || null;

    if (pageMode) {
      // The page owns the pose; the waterfall only supplies the convergence (re-estimated here,
      // on load and on setSource, never per frame). Until the page's first setCameraPose the
      // camera sits at the asset's rest pose (the block's, else the origin looking down +z) with
      // the resolved lens, so the first frame is not an empty tile.
      pageFocus.target = pageFocus.d = resolved.convergence;
      pageFocus.fired = Number.NaN;
      if (!lastPagePose) {
        const r = resolved.rest;
        viewer.setPageCamera(
          normalizeCameraPose(poseMatrix(r.position, qmul(r.rotation, FLIP_Q)), {
            verticalFovDeg: captureVerticalFovDeg(resolved.intrinsics, NaN, MONO_NEAR, 'height'),
          }),
        );
      }
    } else {
      applyRig(resolved, bounds, false);
    }
    adoptViews(loaded, resolved);
    return { pickCentres, alpha8: cloud?.alpha8 || null, rigIn };
  }

  /** resolveRig on an asset's kept inputs: 'auto' = the load-time waterfall, else forced. */
  function resolveFor(rigIn, type) {
    const box = canvas.getBoundingClientRect();
    const resolved = resolveRig({
      camera: rigIn.camera,
      opts: type === 'auto' ? rigOpts : { ...rigOpts, rig: type },
      cloud: rigIn.sample,
      canvasAspect: box.height > 0 ? box.width / box.height : 4 / 3,
    });
    if (type !== 'auto') resolved.typeSource = 'setRig';
    // What the asset (or addSplat's options) asked for, kept so setStereo(null) can go back to it.
    resolved.stereoDefault = { ipdFactor: resolved.ipdFactor, parallaxFactor: resolved.parallaxFactor };
    applyStereoTo(resolved);
    resolved.focusDefault = resolved.focus.slice();
    resolved.focusDefaultSource = resolved.focusSource;
    resolved.convergenceDefault = resolved.convergence;
    return resolved;
  }

  /** The framing knobs the viewer's fit reads, as addSplat was booted with. */
  const bootFraming = { vH: virtualDisplayHeight, fit, margin, depthLimit, fitSweep };
  function setFraming(f) {
    viewer.vH = f.vH;
    viewer.fit = f.fit;
    viewer.margin = f.margin;
    viewer.depthLimit = f.depthLimit;
    viewer.fitSweep = f.fitSweep;
  }

  /** Declare a DISPLAY rig to the runtime, unless that exact one is already declared. */
  function declareDisplay(base, { raw = false } = {}) {
    // raw: setVideo's own display rig — not the page's rig, so neither setStereo's factors nor
    // the base setStereo re-declares from.
    if (!raw) lastDisplayBase = base;
    // The `depth` option's comfort factor (1 without it), × setStereo's: never on setVideo's rig.
    const kd = raw ? 1 : depth.factor;
    // setView's transition multiplier (the hop's dip, the jump's flatten): ipd only, never on setVideo's rig.
    const kv = raw ? 1 : viewDepthK;
    const f =
      (stereoOverride || kd !== 1 || kv !== 1) && !raw
        ? { ...base, ipdFactor: stereoScalar(base.ipdFactor ?? 1, 'ipd') * kd * kv, parallaxFactor: stereoScalar(base.parallaxFactor ?? 1, 'parallax') * kd }
        : base;
    const key = `${f.vH}|${f.ipdFactor ?? 1}|${f.parallaxFactor ?? 1}|${f.perspectiveFactor ?? 1}`;
    if (declaredDisplay === key) return;
    // Back at the boot rig from the shorthand it was built with: nothing to say.
    if (declaredDisplay === 'shorthand' && key === `${bootFraming.vH}|1|1|1`) return;
    declaredDisplay = key;
    lastConvergence = Number.NaN;
    out.viewRig = displayRig({
      virtualDisplayHeight: f.vH,
      ipdFactor: f.ipdFactor ?? 1,
      parallaxFactor: f.parallaxFactor ?? 1,
      perspectiveFactor: f.perspectiveFactor ?? 1,
    });
    declareViewRig(handle, out.viewRig);
  }

  /**
   * Put the viewer on a resolved rig: lens, framing, focus, and the rig declared to the runtime.
   * Shared by every load / setSource (reset=false: the pose is kept) and handle.setRig
   * (reset=true: the pose goes back to the rig's rest, yaw = pitch = 0, zoom 1, depth 0).
   */
  function applyRig(resolved, bounds, reset) {
    const disp = rigOverride?.type === 'display' ? rigOverride.o : null;
    // A new rig brings its own convergence; only a setConvergence made before the first asset
    // (it was made FOR it) stands.
    if (conv.early && resolved.type === 'camera') conv.early = false;
    else releaseConvergence({ snap: true });
    if (reset) viewer.resetPose();
    if (resolved.type === 'camera') {
      setFraming(bootFraming);
      if (!('idleSpin' in opts)) viewer.idleSpin = 0;
      else if (reset) viewer.idleSpin = idleSpin;
      // The camera rig never auto-fits (the capture IS the framing): a scale left by a previous
      // display-rig asset (setSource) must not shrink this one.
      viewer.resetFit();
      viewer.useCaptureCamera(resolved);
      viewer.setFocus(modelToContent(resolved.focus), { snap: true, recentre: false });
      lastConvergence = Number.NaN;
      pushViewRig(true);
      depth.ignore('a camera rig');
      return;
    }
    if (viewer.mono.capture) viewer.useDisplayCamera();
    // The display rig orbits the frame centre (SceneViewer's recentre), whatever a camera rig
    // before it left in the viewer.
    viewer._focusRecentres = true;
    const target = disp ? displayTarget(disp) : null;
    if (target) {
      // setRig('display') framing the page's content: addModel's fit, on addModel's defaults.
      setFraming(disp);
      viewer.idleSpin = disp.idleSpin;
      viewer.fitTo(target.center, target.extent);
      resolved.focus = contentToModel(target.center);
      resolved.focusSource = 'frame';
      resolved.focusDefault = resolved.focus.slice();
      resolved.focusDefaultSource = 'frame';
      resolved.frame = target;
      declareDisplay(disp);
      depth.resume();
      return;
    }
    // The splat itself, as a display-rig addSplat frames it (the load-time path).
    setFraming(disp || bootFraming);
    if (reset) viewer.idleSpin = disp ? disp.idleSpin : idleSpin;
    if (bounds) viewer.fitTo(bounds.center, bounds.extent);
    else console.warn('[inline3d/splat] no usable bounds — subject is UNFRAMED (model scale)', src);
    if (resolved.focusSource === 'caller' || resolved.focusSource === 'block') {
      viewer.setFocus(modelToContent(resolved.focus), { snap: true, recentre: true });
    }
    if (disp) resolved.frame = bounds ? { center: bounds.center.slice(), extent: bounds.extent.slice(), source: 'splat' } : null;
    // A display-rig VIEW's own `dxr` factors (native applies them on the display rig too).
    declareDisplay(disp || { vH: bootFraming.vH, ...(resolved.displayDxr || {}) });
    if (bounds) depth.resume();
  }

  // ── handle.setStereo: live stereo strength on whatever rig is declared ──
  /** { ipdFactor?, parallaxFactor? } set by handle.setStereo — sticky across setSource; null = none. */
  let stereoOverride = null;
  /** The display rig declareDisplay was last asked for, BEFORE setStereo's factors (to re-declare). */
  let lastDisplayBase = null;
  /** setStereo's factors onto a resolved rig, over the asset's own (stereoDefault). */
  function applyStereoTo(r) {
    const d = r.stereoDefault;
    r.ipdFactor = stereoScalar(d.ipdFactor, 'ipd');
    r.parallaxFactor = stereoScalar(d.parallaxFactor, 'parallax');
  }
  /** One scalar under setStereo: its absolute value, else `base` × its scale, else `base`. */
  function stereoScalar(base, k) {
    return stereoScalarOf(stereoOverride, base, k);
  }

  /**
   * handle.setStereo({ ipdFactor, parallaxFactor }) — re-declare the rig in force with new stereo
   * scalars, next frame, with no cut: the pose, focus and framing stay. A key given replaces, a key
   * set to null goes back to the asset's own value, `null` clears both. Sticky across setSource and
   * setRig. On a camera rig the values are ABSOLUTE (like addSplat's options); on a display rig
   * they replace the declared display rig's factors.
   */
  function setStereo(o) {
    const next = validateSetStereo(o, stereoOverride);
    stereoOverride = next;
    if (out.rig?.stereoDefault) applyStereoTo(out.rig);
    redeclareStereo();
    return out;
  }
  /** Re-declare the rig in force with setStereo's factors (deduplicated on a display rig). */
  function redeclareStereo() {
    if (pageMode || vid?.on || !out.rig) return; // pageTick reads out.rig; video exit calls this
    if (out.rig.type === 'camera') pushViewRig(true);
    else if (lastDisplayBase) declareDisplay(lastDisplayBase);
  }

  // ── handle.setDepthEnvelope: the frame envelope (./inline3d-splat-effects.js EFFECTS.envelope) ──
  /** validateDepthEnvelope's result, or null (off). */
  let envelope = null;
  /** displayMetricsFrom(getDisplayInfo()) — metres per CSS px and the viewer; defaults until it lands. */
  let envMetrics = null;
  let envMetricsSeq = 0;
  function refreshEnvelopeMetrics() {
    const seq = ++envMetricsSeq;
    const done = (info) => {
      if (seq === envMetricsSeq) envMetrics = displayMetricsFrom(info ?? null, null, globalThis.devicePixelRatio || 1);
    };
    let p = null;
    try {
      p = handle?.getDisplayInfo?.();
    } catch {
      /* no display API: the defaults */
    }
    if (p && typeof p.then === 'function') p.then(done, () => done(null));
    else done(null);
  }
  /**
   * The envelope's inputs for this frame, all from the DECLARED rig (never the tracked eyes): null
   * = off — no envelope, not a camera rig (a display rig is a portal; its depth is the page's), a
   * stereo video holding the rig, no disparity to cap (ipdFactor 0), or no canvas box.
   */
  function envelopeState() {
    const E = envelope;
    const r = out.viewRig;
    if (!E || !r || r.type !== 'camera' || vid?.on) return null;
    const k = (r.ipdFactor ?? 1) * (r.metersToVirtual ?? 1);
    if (!(k > 0) || !(r.verticalFov > 0)) return null;
    // clientWidth/Height: no layout flush on a clean frame (a real canvas always has them)
    const box = canvas.clientWidth === undefined ? canvas.getBoundingClientRect() : null;
    const cw = box ? box.width : canvas.clientWidth;
    const ch = box ? box.height : canvas.clientHeight;
    if (!(cw > 0 && ch > 0)) return null;
    const m = envMetrics || displayMetricsFrom(null, null, 1);
    const W = E.canvasSizeM ? E.canvasSizeM[0] : cw * m.metersPerCssPx;
    const H = E.canvasSizeM ? E.canvasSizeM[1] : ch * m.metersPerCssPx;
    const tanY = Math.tan(r.verticalFov / 2);
    const fr = viewer.monoFrame();
    return {
      origin: fr.origin,
      axis: fr.axis,
      right: fr.right,
      up: fr.up,
      tanX: tanY * (cw / ch),
      tanY,
      halfW: W / 2,
      halfH: H / 2,
      // world units = rig units × fr.scale: the convergence and the eye baseline both scale with it
      invD: (r.convergenceDiopters || 0) / fr.scale,
      kfp: fr.scale * k * (H / (2 * tanY)),
      viewer: E.viewerM ?? m.nominalViewerM,
      maxFront: E.maxFrontM,
      stage: E.stage.f,
      band: E.bandM,
      edge: E.edgeM,
      rects: E.rects,
    };
  }
  /** Install / update / remove the tile-scope envelope effect (no-op until the effects exist). */
  function syncEnvelope() {
    if (!fx) return;
    fx.setInternal('tile', 'envelope', envelope ? { state: envelopeState } : null);
    const inst = fx.scopes.get('tile')?.get('envelope');
    if (inst) inst.hidden = true; // the SDK's, not the page's: never in effects(), never stopEffect()ed
  }
  /**
   * handle.setDepthEnvelope(opts | null) — cap how far the splat may come OUT of the glass by where
   * it lands on the canvas (docs/splat-effects.md §Depth envelope). Tile-wide and LIVE: every asset
   * shown — an incoming one included, from its first frame, and both sides of a crossfade — is
   * judged through the rig declared right now. A key given replaces; null turns it off.
   */
  function setDepthEnvelope(o) {
    const next = validateDepthEnvelope(o, envelope);
    if (next && !envelope) {
      refreshEnvelopeMetrics();
      // a lazy layer may not answer getDisplayInfo yet: ask again once the tile is woven
      Promise.resolve(out.firstWoven).then(() => envelope && refreshEnvelopeMetrics());
    }
    envelope = next;
    syncEnvelope();
    return out;
  }

  // ── handle.setRig: a live, reversible rig switch (docs/playcanvas-adapter.md §setRig) ──
  /** null = 'auto' (the per-asset waterfall); else { type: 'camera' } | { type: 'display', o }. */
  let rigOverride = null;
  let rigSeq = 0;
  /** The IBL setRig('display') installed ({ kind, atlas, prev }), and what it replaced — or null. */
  let rigEnv = null;
  /** ./inline3d-pc-look.js once a display rig has loaded it (transmission, environments). Never the
   *  model module: that one holds the optional meshoptimizer import, which ./splat must not reach. */
  let rigModelModule = null;
  /** Mesh instances / materials prepareTransmission has handled, and whether it turned the grab on. */
  const rigTransmissionSeen = new WeakSet();
  let rigGrab = false;
  let rigTick = 0;
  const baseToneMapping = viewer.toneMapping;

  /** Is the splat on screen: its entity (and every ancestor) enabled. */
  function splatShown() {
    let e = current?.entity || null;
    if (!e) return false;
    for (; e; e = e.parent) if (e.enabled === false) return false;
    return true;
  }

  /**
   * World AABB of the page's meshes under handle.engine.root — enabled render components only,
   * union of their mesh instances' `aabb` (the engine's world box, skinning included). Content
   * space. The same measurement addModel's boundsOfEntity takes of its glTF.
   */
  function rootMeshBounds() {
    const root = viewer.content;
    const renders = root?.findComponents ? root.findComponents('render') : [];
    let min = null;
    let max = null;
    for (const r of renders) {
      if (r.enabled === false || r.entity?.enabled === false) continue;
      for (const mi of r.meshInstances || []) {
        const b = mi.aabb;
        if (!b) continue;
        const c = b.center;
        const h = b.halfExtents;
        const lo = [c.x - h.x, c.y - h.y, c.z - h.z];
        const hi = [c.x + h.x, c.y + h.y, c.z + h.z];
        if (!lo.every(Number.isFinite) || !hi.every(Number.isFinite)) continue;
        if (!min) {
          min = lo;
          max = hi;
        } else {
          for (let i = 0; i < 3; i++) {
            if (lo[i] < min[i]) min[i] = lo[i];
            if (hi[i] > max[i]) max[i] = hi[i];
          }
        }
      }
    }
    return min ? { min, max } : null;
  }

  /**
   * What setRig('display') frames: the caller's `frame`, else the meshes under root (plus the
   * splat's measured box if it is shown), else null — the splat, as a display-rig addSplat would.
   */
  function displayTarget(disp) {
    if (disp.frame) {
      return { center: toArray3(disp.frame.center), extent: toArray3(disp.frame.extent).map((v) => Math.max(Math.abs(v), 1e-6)), source: 'caller' };
    }
    const m = rootMeshBounds();
    if (!m) return null;
    let { min, max } = m;
    let source = 'root';
    const sb = splatShown() ? out.frame : null;
    if (sb) {
      source = 'root+splat';
      min = min.map((v, i) => Math.min(v, sb.center[i] - sb.extent[i] / 2));
      max = max.map((v, i) => Math.max(v, sb.center[i] + sb.extent[i] / 2));
    }
    return {
      center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
      extent: [Math.max(max[0] - min[0], 1e-6), Math.max(max[1] - min[1], 1e-6), Math.max(max[2] - min[2], 1e-6)],
      source,
    };
  }

  /** Per tick: addModel's tone mapping for the page's meshes while the splat is hidden. */
  viewer.onTick = pageMode
    ? viewer.onTick
    : () => {
        convergenceTick();
        const display = rigOverride?.type === 'display';
        const want = display && !splatShown() ? rigOverride.o.toneMapping : baseToneMapping;
        if (want !== viewer.toneMapping) viewer.setToneMapping(want);
        // A transmissive glTF the page hangs under root on the display rig (a glass
        // lantern): addModel's grab pass + pass order + per-eye grab UV. Re-checked every 30
        // frames, since a page adds its meshes whenever they load — before or after setRig.
        if (display && rigModelModule && pcModule && (rigTick++ % 30 === 0)) syncRigTransmission();
      };

  /** prepareTransmission over root; the grab pass on while a transmissive mesh is there. */
  function syncRigTransmission() {
    const n = rigModelModule.prepareTransmission(pcModule, viewer.content, viewer.app?.graphicsDevice, rigTransmissionSeen);
    if ((n > 0) !== rigGrab) {
      rigGrab = n > 0;
      viewer.useSceneColor(rigGrab);
    }
  }

  /** Install addModel's IBL (`disp.environment`) for the display rig, if the page has none of its own. */
  async function ensureRigEnvironment(disp, seq) {
    const m = (rigModelModule ||= await import('./inline3d-pc-look.js'));
    if (removed || seq !== rigSeq || rigOverride?.type !== 'display') return;
    rigTick = 0; // transmission check on the next tick
    const kind = disp.environment;
    if (rigEnv && rigEnv.kind === kind) return;
    dropRigEnvironment(); // a different environment of ours (setRig('display') called again)
    if (kind === 'none' || viewer.sky) return;
    const app = viewer.app;
    const scene = app?.scene;
    if (!scene || scene.envAtlas) return; // the page lights its own meshes: leave it alone
    const prev = { skyboxIntensity: scene.skyboxIntensity, exposure: scene.exposure, skyboxRotation: scene.skyboxRotation };
    const atlas = kind === 'room' ? m.useRoomEnvironment(pcModule, app, m.ROOM_YAW_DEG) : m.useNeutralStudio(pcModule, app, m.ENV_YAW_DEG);
    rigEnv = { kind, atlas, prev };
  }

  /** Undo ensureRigEnvironment (only what it installed, only if the page has not replaced it). */
  function dropRigEnvironment() {
    if (!rigEnv) return;
    const scene = viewer.app?.scene;
    const { atlas, prev } = rigEnv;
    rigEnv = null;
    if (!scene || scene.envAtlas !== atlas) return;
    scene.envAtlas = null;
    scene.skyboxIntensity = prev.skyboxIntensity;
    scene.exposure = prev.exposure;
    if (prev.skyboxRotation !== undefined) scene.skyboxRotation = prev.skyboxRotation;
    atlas.destroy?.();
  }

  /**
   * handle.setRig(type, options) — switch the rig the window is seen through, live: no remount,
   * no reload, no new session. 'display' frames the page's meshes under handle.engine.root (plus
   * the splat when shown) on addModel's defaults; 'camera' is the asset's capture rig re-resolved
   * from the waterfall's own inputs; 'auto' is exactly what the load resolved. The pose resets to
   * the new rig's rest. Sticky across setSource until setRig('auto'). Resolves to the handle once
   * applied (the display rig's default environment included).
   */
  function setRig(type, o = {}) {
    const req = validateSetRig(type, o, pageMode);
    if (vid) throw new Error(VIDEO_BUSY('setRig'));
    const seq = ++rigSeq;
    return first.then(async () => {
      if (removed || seq !== rigSeq || !current) return out;
      rigOverride = req.type === 'auto' ? null : req;
      if (req.type !== 'display') {
        dropRigEnvironment();
        if (rigGrab) {
          rigGrab = false;
          viewer.useSceneColor(false);
        }
      }
      // The page moved the pose: no named view is current any more (a transition in flight ends).
      cancelViewFlight({ resetDepth: true });
      setCurrentView(null);
      const resolved = resolveFor(current.rigIn, req.type);
      out.rig = resolved;
      applyRig(resolved, current.rigIn.bounds, true);
      viewer.onTick?.(); // tone mapping now, not a frame late
      if (req.type === 'display') await ensureRigEnvironment(req.o, seq);
      return out;
    });
  }

  // ── handle.setView: named viewpoints (`views` in the .sog — docs/playcanvas-adapter.md §Viewpoints) ──

  /** The new asset's views, after its waterfall: the list, the default as current, the chrome. */
  function adoptViews(loaded, resolved) {
    cancelViewFlight({ resetDepth: true });
    viewWarned = new Set();
    viewList = buildViewList(loaded.views || [], { callerRig: rigOpts.rig, camera: loaded.camera });
    viewPublic = publicViews(viewList);
    const def = viewList.find((v) => v.isDefault) || null;
    // A sticky setRig choice is not the default view's rig: no named view is current then.
    viewId = def && !rigOverride ? def.id : null;
    viewTarget = viewId ? viewList.indexOf(def) : -1;
    if (viewList.length && !pageMode && resolved) {
      warnViewCone(resolved);
      // A display-rig opening view with a `rest` is PLACED (heading, pivot) like every display-rig
      // view, so Home lands exactly where loading did — only when the file has a views list.
      if (viewId && resolved.type === 'display') {
        decorateDisplayView(resolved, def.block);
        if (resolved.displayDxr) declareDisplay({ vH: bootFraming.vH, ...resolved.displayDxr });
        // Sized here too, not only once the panel's facts land: until then the auto-fit size would
        // show, and on a scanned site that is the whole scene from far away.
        applyViewPlacement(resolved, true);
      }
      refreshViewMetrics();
    }
    syncViewUi();
  }

  /** viewMetrics from the tile's display (async; the defaults until it answers). */
  function refreshViewMetrics() {
    const done = (info) => {
      viewMetrics = displayMetricsFrom(info ?? null, null, globalThis.devicePixelRatio || 1);
      // the size of a placed display-rig view depends on H / N: redo it once they are the panel's
      if (!removed && !viewLive && !pageMode) sizeViewPlacement(out.rig);
    };
    let p = null;
    try {
      p = handle?.getDisplayInfo?.();
    } catch {
      /* no display API: the defaults */
    }
    if (p && typeof p.then === 'function') p.then(done, () => done(null));
    else done(null);
  }

  /**
   * dxr's `info` for the rig converters: the display rig's virtual display is the CANVAS, so H is
   * the canvas's physical height and N the nominal viewer distance (both from getDisplayInfo(),
   * defaults until it lands — a wrong H/N only bends the path's middle, never its ends).
   */
  function viewInfo() {
    const m = viewMetrics || displayMetricsFrom(null, null, 1);
    const ch = canvas.clientHeight || canvas.getBoundingClientRect?.().height || 0;
    const H = ch > 0 ? ch * m.metersPerCssPx : m.displaySizeM[1];
    return { physicalHeight: H > 0 ? H : 0.2, nominalDistance: m.nominalViewerM > 0 ? m.nominalViewerM : 0.6 };
  }

  /**
   * A camera-rig view far outside the capture's ±15° cone (about the default view's focus) shows
   * the holes a photo lift has there. Warned once per view, at load; never refused.
   */
  function warnViewCone(def) {
    if (def.type !== 'camera') return;
    for (const v of viewList) {
      if (v.isDefault || v.rig !== 'camera' || !v.block || viewWarned.has(v.id)) continue;
      const deg = viewConeDeg(v.block.rest, def);
      if (deg !== null && deg > VIEW_CONE_DEG) {
        viewWarned.add(v.id);
        console.warn(
          `[inline3d/splat] view "${v.id}" sits ${deg.toFixed(1)}° from the capture camera (seen from the ` +
            `focus); a photo-lifted scene has no data much past ±${VIEW_CONE_DEG}°, so expect holes. Shown as authored.`,
        );
      }
    }
  }

  function setCurrentView(id) {
    viewId = id;
    if (id === null) viewTarget = -1;
    viewUi?.update();
  }

  /** The default view's resolved rig: exactly the load-time waterfall on the asset's kept inputs. */
  function defaultViewRig() {
    return resolveFor(current.rigIn, 'auto');
  }

  /**
   * A DISPLAY-rig view's placement, the shared definition (displayViewHeading): the orbit's
   * absolute heading from `rest`, the size from the rest-to-pivot distance (the virtual eye stands
   * at `rest`), and the block's `dxr` factors. The pivot itself is the waterfall's focus
   * (blockFocusModel). Kept on the resolved rig so a resetPose comes back to it.
   */
  function decorateDisplayView(r, block) {
    // No focus.point: heading only — the fit centre and fit size stand (native's rule).
    r.placement = block?.rest ? { ...displayViewHeading(block.rest, flipY), dist: viewRestDistance(block) } : null;
    const x = block?.dxr;
    r.displayDxr = x && (x.ipdFactor !== null || x.parallaxFactor !== null) ? { ipdFactor: x.ipdFactor ?? 1, parallaxFactor: x.parallaxFactor ?? 1 } : null;
  }

  /**
   * What a view resolves to. The default view: the load-time waterfall. Any other: the same
   * waterfall on the entry's own block (lens and focus inherited from the default view when it
   * left them out — no cloud pass), with addSplat's `rig` option still first in the rig order.
   */
  function resolveView(v) {
    const def = defaultViewRig();
    if (v.isDefault) {
      def.viewId = v.id;
      if (def.type === 'display') decorateDisplayView(def, v.block);
      return def;
    }
    const { block, inheritedLens } = viewBlockFor(v, def, rigOpts.rig);
    const box = canvas.getBoundingClientRect();
    const r = resolveRig({
      camera: block,
      opts: { rig: rigOpts.rig, ipdFactor: rigOpts.ipdFactor, parallaxFactor: rigOpts.parallaxFactor },
      cloud: null,
      canvasAspect: box.height > 0 ? box.width / box.height : 4 / 3,
    });
    if (inheritedLens) r.intrinsicsSource = 'view-inherited';
    r.viewId = v.id;
    r.stereoDefault = { ipdFactor: r.ipdFactor, parallaxFactor: r.parallaxFactor };
    applyStereoTo(r);
    r.focusDefault = r.focus.slice();
    r.focusDefaultSource = r.focusSource;
    r.convergenceDefault = r.convergence;
    if (r.type === 'display') decorateDisplayView(r, block);
    return r;
  }

  /** Put the viewer on a view at once (the arrival of every transition, and 'cut'). */
  function applyView(r) {
    viewer.viewerEase?.hold(VIEW_EASE_HOLD_MS); // an arrival or a cut: not a viewer jump to ease
    viewLive = null; // the viewer shows out.rig again, declared the normal way
    rigOverride = null; // a view's rig is the view's, not a sticky setRig choice
    // setRig('display')'s environment and grab pass belong to that override, not to a view.
    dropRigEnvironment();
    if (rigGrab) {
      rigGrab = false;
      viewer.useSceneColor(false);
    }
    out.rig = r;
    applyRig(r, current.rigIn.bounds, true);
    applyViewPlacement(r, true);
    viewer.onTick?.();
  }

  /**
   * A display-rig view's placement onto the viewer: the heading as the orbit's rest, and (`scale`,
   * on arrival only — a resetPose keeps the size it has) the size that stands the virtual eye at
   * the view's `rest`, in place of the auto-fit.
   */
  function applyViewPlacement(r, scale) {
    const pl = r?.type === 'display' ? r.placement : null;
    if (!pl) return;
    const [lo, hi] = viewer.pitchLimit;
    if ((pl.pitch < lo || pl.pitch > hi) && !viewWarned.has(`pitch:${r.viewId}`)) {
      viewWarned.add(`pitch:${r.viewId}`);
      console.warn(`[inline3d/splat] view "${r.viewId}" looks ${pl.pitch.toFixed(1)}° up/down; the orbit's pitch limit is [${lo}, ${hi}]°, so it is shown at the limit.`);
    }
    viewer.setPose({ yaw: pl.yaw, pitch: pl.pitch, roll: 0 });
    if (scale) sizeViewPlacement(r);
  }

  /** The size half of a placement, alone: a late panel answer must not undo an orbit under way. */
  function sizeViewPlacement(r) {
    const dist = r?.type === 'display' ? r.placement?.dist : 0;
    const vHc = dist ? displayViewHeight(dist, viewInfo()) : 0;
    if (!(vHc > 0)) return;
    viewer._fitScale = viewer.vH / vHc;
    viewer._screenPlaneShift = 0; // the pivot is on the glass
    viewer._glass = null;
    viewer._applyTransform();
  }

  // ── the flight: everything as content-space dxr rigs ──
  /** Display space → content space: the rig node's TRS (the inverse pivot). */
  function toContent(trs, p, q) {
    const v = qrot(trs.rotation, [p[0] * trs.scale, p[1] * trs.scale, p[2] * trs.scale]);
    return { position: [trs.position[0] + v[0], trs.position[1] + v[1], trs.position[2] + v[2]], orientation: qmul(trs.rotation, q) };
  }
  const canvasLens = () => {
    const box = canvas.getBoundingClientRect();
    return { aspect: box.height > 0 ? box.width / box.height : 4 / 3, principal: [0.5, 0.5] };
  };
  const lensOf = (K) => (K && K.width > 0 && K.height > 0 ? { aspect: K.width / K.height, principal: [K.cx / K.width, K.cy / K.height] } : canvasLens());

  /**
   * What the viewer shows right now as ONE content-space dxr rig (+ the lens's aspect / principal
   * point, which dxr's rig does not carry): the DECLARED rig pulled back through the pivot, so the
   * page's orbit / zoom is in it. The transition multiplier is divided back out (the flight
   * carries it separately).
   */
  function stateRig() {
    if (viewLive) return viewLive;
    const trs = pivotInverseTRS(viewer.pivotState());
    const d = out.viewRig;
    const k = viewDepthK > 1e-6 ? viewDepthK : 0;
    if (d?.type === 'camera') {
      const pose = toContent(trs, [d.position.x, d.position.y, d.position.z], [d.orientation.x, d.orientation.y, d.orientation.z, d.orientation.w]);
      return {
        rig: {
          type: 'camera',
          pose,
          invConvergence: (d.convergenceDiopters || 0) / trs.scale,
          halfTanVfov: Math.tan(d.verticalFov / 2),
          m2v: (d.metersToVirtual ?? 1) * trs.scale,
          ipdFactor: k ? d.ipdFactor / k : (out.rig?.ipdFactor ?? 1),
          parallaxFactor: d.parallaxFactor,
        },
        lens: lensOf(viewer.mono.capture),
      };
    }
    const disp = d?.type === 'display' ? d : null;
    const p = disp ? [disp.position.x, disp.position.y, disp.position.z] : [0, 0, 0];
    const q = disp ? [disp.orientation.x, disp.orientation.y, disp.orientation.z, disp.orientation.w] : [0, 0, 0, 1];
    const base = lastDisplayBase || { vH: bootFraming.vH };
    return {
      rig: {
        type: 'display',
        pose: toContent(trs, p, q),
        virtualDisplayHeight: (disp ? disp.virtualDisplayHeight : viewer.vH) * trs.scale,
        perspectiveFactor: disp?.perspectiveFactor ?? 1,
        ipdFactor: disp ? (k ? disp.ipdFactor / k : stereoScalar(base.ipdFactor ?? 1, 'ipd') * depth.factor) : 1,
        parallaxFactor: disp ? disp.parallaxFactor : 1,
      },
      lens: canvasLens(),
    };
  }

  /**
   * Show one flight frame: a content-space dxr rig onto the viewer and the runtime, with `k` (the
   * dip) on its ipd. A camera-typed rig: the mono camera at the rig's pose, the pivot the identity,
   * a camera rig declared. A display-typed rig: the display rig declared at the boot height, the
   * pivot the similarity that brings the rig's virtual display onto it.
   */
  function applyFlightRig(r, lens, k) {
    viewer.viewerEase?.hold(VIEW_EASE_HOLD_MS); // the flight moves the eyes itself
    viewDepthK = k;
    viewLive = { rig: r, lens };
    lastConvergence = Number.NaN;
    declaredDisplay = null;
    const pos = r.pose.position;
    const q = r.pose.orientation;
    if (r.type === 'camera') {
      let ipd = r.ipdFactor;
      let par = r.parallaxFactor;
      let m2v = r.m2v ?? 1;
      // m2v multiplies the eye exactly as ipd and parallax do (dxr_view_math.c): move a large eye
      // scale (a display rig converted in big scene units) into it, render-identical.
      const g = Math.max(ipd, par);
      if (g > 1) {
        m2v *= g;
        ipd /= g;
        par /= g;
      }
      const d = r.invConvergence > 1e-9 ? 1 / r.invConvergence : 1e6;
      const f = qrot(q, [0, 0, -d]);
      viewer.setFlightPivot({ yaw: 0, pitch: 0, roll: 0, scale: 1, focus: [pos[0] + f[0], pos[1] + f[1], pos[2] + f[2]], recentre: false });
      const H = 1000;
      const W = H * lens.aspect;
      const fy = H / (2 * r.halfTanVfov);
      viewer.useFlightCamera(pos, q, { fx: fy, fy, cx: lens.principal[0] * W, cy: lens.principal[1] * H, width: W, height: H });
      camRigObj ||= {};
      out.viewRig = camRigObj = cameraRigFromPose(
        { position: { x: pos[0], y: pos[1], z: pos[2] }, orientation: { x: q[0], y: q[1], z: q[2], w: q[3] }, fov: (2 * Math.atan(r.halfTanVfov)) / DEG },
        { convergence: d, ipdFactor: ipd * k, parallaxFactor: par, metersToVirtual: m2v, out: camRigObj },
      );
    } else {
      if (viewer.mono.capture) viewer.useDisplayCamera();
      const e = eulerZXYFromQuat(qconj(q));
      viewer.setFlightPivot({ yaw: e.yaw, pitch: e.pitch, roll: e.roll, scale: viewer.vH / r.virtualDisplayHeight, focus: pos, recentre: true });
      out.viewRig = displayRig({
        virtualDisplayHeight: viewer.vH,
        ipdFactor: r.ipdFactor * k,
        parallaxFactor: r.parallaxFactor,
        perspectiveFactor: r.perspectiveFactor ?? 1,
      });
    }
    declareViewRig(handle, out.viewRig);
    // A declaration reaches the runtime's views a frame or more later, and a flight changes the
    // pivot in the same frame — harmless while both rigs are camera rigs (the rig tracker remaps
    // views located for the old one), a one-frame jump at a display ↔ camera switch, because the
    // tracker cannot locate a display rig. It can, given N: a display rig IS a camera portal
    // (rigDisplayToCamera, exact; the window does not even depend on H / N). So give the flight's
    // display declarations one, and the switch frames are remapped like any camera-rig change.
    const L = viewer.rigTrack?.latest;
    if (L && L.rig.type === 'display' && !L.portal && out.viewRig.type === 'display') L.portal = displayPortal(out.viewRig);
  }

  /** A DISPLAY-rig descriptor's portal, through its exact camera equivalent (rig space), or null. */
  function displayPortal(d) {
    const p = d.position || { x: 0, y: 0, z: 0 };
    const o = d.orientation || { x: 0, y: 0, z: 0, w: 1 };
    const c = rigDisplayToCamera(
      { pose: { position: [p.x, p.y, p.z], orientation: [o.x, o.y, o.z, o.w] }, virtualDisplayHeight: d.virtualDisplayHeight, perspectiveFactor: d.perspectiveFactor ?? 1, ipdFactor: d.ipdFactor ?? 1, parallaxFactor: d.parallaxFactor ?? 1 },
      viewInfo(),
    );
    return cameraPortal({
      type: 'camera',
      position: { x: c.pose.position[0], y: c.pose.position[1], z: c.pose.position[2] },
      orientation: o,
      convergenceDiopters: c.invConvergence,
      verticalFov: 2 * Math.atan(c.halfTanVfov),
      metersToVirtual: c.m2v,
      ipdFactor: c.ipdFactor,
      parallaxFactor: c.parallaxFactor,
    });
  }

  /** setView's stereo multiplier, applied to whatever rig is declared now (a frozen flight's too). */
  function setViewDepth(k) {
    viewDepthK = k;
    if (pageMode || vid?.on || !out.rig) return;
    if (viewLive) applyFlightRig(viewLive.rig, viewLive.lens, k);
    else if (out.rig.type === 'camera') pushViewRig(true);
    else declareDisplay(lastDisplayBase || { vH: bootFraming.vH });
  }

  /**
   * End the setView in flight: its promise resolves { superseded: true }. `resetDepth`: back to full stereo at once (setRig / setSource / setVideo take the rig
   * over, and the flight state goes); a newer setView keeps the state where it is and carries on
   * from there.
   */
  function cancelViewFlight({ resetDepth }) {
    viewSeq++;
    const p = viewPending;
    viewPending = null;
    p?.resolve({ superseded: true });
    if (resetDepth) {
      viewLive = null;
      if (viewDepthK !== 1) {
        viewDepthK = 1;
        if (!removed) setViewDepth(1);
      }
    }
  }

  /** Run `step(u)` once per drawn frame for `ms` (u: 0 → 1). Resolves false if superseded. */
  function animateView(ms, step, seq) {
    return new Promise((resolve) => {
      if (removed || seq !== viewSeq) return resolve(false);
      if (!(ms > 0)) {
        step(1);
        return resolve(true);
      }
      let t0 = null;
      viewer._hooks.push((t) => {
        if (removed || seq !== viewSeq) {
          resolve(false);
          return false;
        }
        if (t0 === null) t0 = t;
        const u = Math.min(1, Math.max(0, (t - t0) / ms));
        viewer._lastInput = now(); // the idle turntable waits out the transition
        step(u);
        if (u >= 1) {
          resolve(true);
          return false;
        }
        return true;
      });
    });
  }

  /**
   * The move: dxr_rig_transition from `A` (where the viewer is — mid-flight included) to `B` (the
   * view), convert-then-lerp, smoothstep-eased, with the stereo dip on top (its depth scaled with
   * the size of the move, native's moveIpdScale). The stereo multiplier starts where it was (`k0`)
   * and ends at 1.
   */
  function flyToView(A, B, ms, size, k0, seq) {
    const info = viewInfo();
    const dip = moveIpdDip(size);
    return animateView(ms, (u) => {
      const s = smoothstep(u);
      const r = rigTransition(A.rig, B.rig, s, info);
      const lens = { aspect: lerp(A.lens.aspect, B.lens.aspect, s), principal: [lerp(A.lens.principal[0], B.lens.principal[0], s), lerp(A.lens.principal[1], B.lens.principal[1], s)] };
      applyFlightRig(r, lens, moveIpdScale(u, k0, dip));
    }, seq);
  }

  /**
   * handle.setView(idOrIndex, { transition, ms }) — go to a named view. Latest wins: a newer call
   * (or setRig / setSource / setVideo / remove) overtakes this one, which then resolves
   * { superseded: true }. Resolves { superseded: false, view, transition } on arrival, after
   * `onViewChange` fired. The pose resets to the view's rest (as setRig does).
   */
  function setView(target, o = {}) {
    if (pageMode) {
      throw new Error("@displayxr/inline3d/splat: setView() is not available with controls:'page' — the page owns the camera (handle.views still lists the file's viewpoints).");
    }
    if (vid) throw new Error(VIDEO_BUSY('setView'));
    if (o === null || typeof o !== 'object') throw new TypeError('@displayxr/inline3d/splat: setView options must be an object.');
    const requested = o.transition === undefined ? 'move' : o.transition;
    if (!VIEW_SET_TRANSITIONS.includes(requested)) {
      throw new Error(`@displayxr/inline3d/splat: setView — transition "${o.transition}", expected ${VIEW_SET_TRANSITIONS.map((v) => `'${v}'`).join(' | ')}.`);
    }
    if (o.ms !== undefined && !(typeof o.ms === 'number' && Number.isFinite(o.ms) && o.ms >= 0)) {
      throw new TypeError(`@displayxr/inline3d/splat: setView — ms must be a finite number >= 0, got ${o.ms}.`);
    }
    if (typeof target !== 'string' && !(Number.isInteger(target) && target >= 0)) {
      throw new TypeError('@displayxr/inline3d/splat: setView takes a view id (string) or an index (integer >= 0).');
    }
    // Latest wins from the CALL, not from when the asset lands.
    cancelViewFlight({ resetDepth: false });
    const seq = viewSeq;
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    const pending = { resolve };
    viewPending = pending;
    const settle = (v) => {
      if (viewPending === pending) viewPending = null;
      resolve(v);
    };
    first.then(async () => {
      if (removed || seq !== viewSeq) return;
      if (!current || !viewList.length) {
        settle(Promise.reject(new Error('@displayxr/inline3d/splat: setView — this asset has no views (no `views` list in its meta, or viewpoints: false).')));
        return;
      }
      const index = typeof target === 'string' ? viewList.findIndex((v) => v.id === target) : target < viewList.length ? target : -1;
      if (index < 0) {
        settle(Promise.reject(new Error(`@displayxr/inline3d/splat: setView — no view ${typeof target === 'string' ? `"${target}"` : `#${target}`} (views: ${viewList.map((v) => v.id).join(', ')}).`)));
        return;
      }
      pendingSwap?.finish(); // a setSource transition in flight ends at its end state (the overlay is one)
      const v = viewList[index];
      viewTarget = index;
      viewUi?.update();
      const from = viewId;
      const to = resolveView(v);
      // Where the viewer is now — a flight overtaken mid-air included (latest wins FROM HERE).
      const live = out.rig ? stateRig() : null;
      let transition = live ? requested : 'cut';
      let ok = true;
      const cannotFly = (what) => {
        console.warn(`[inline3d/splat] setView("${v.id}"): ${what} cannot be interpolated (non-finite or degenerate numbers), so the view is placed at once.`);
        transition = 'cut';
      };
      if (transition === 'move' && !rigIsFlyable(live.rig)) cannotFly('the current rig');
      if (transition === 'cut') {
        applyView(to);
        if (viewDepthK !== 1) setViewDepth(1);
      } else {
        const k0 = viewDepthK;
        // The target as the viewer will show it: apply it (no frame is drawn inside this task),
        // read it back as a rig, then put the viewer back where it was and fly. So the flight
        // lands on exactly what the arrival applies — fit, focus, placement and all.
        viewDepthK = 1;
        applyView(to);
        const target = stateRig();
        if (!rigIsFlyable(target.rig)) {
          cannotFly("the view's rig"); // and it is applied already: that IS the cut
        } else {
          applyFlightRig(live.rig, live.lens, k0);
          const size = rigMoveSize(live.rig, target.rig, viewInfo());
          const ms = o.ms ?? moveDurationMs(size);
          // native's INFO line, word for word in substance (console.debug: hidden unless asked for)
          console.debug(`[inline3d/splat] viewpoint move: size ${size.toFixed(2)} hop units -> ${(ms / 1000).toFixed(2)} s, depth dips to ${Math.round(moveIpdDip(size) * 100)}%`);
          ok = await flyToView(live, target, ms, size, k0, seq);
          if (ok) {
            viewDepthK = 1;
            applyView(to); // lands exactly: the flight's last frame IS this state
          }
        }
      }
      if (!ok || removed || seq !== viewSeq) return; // overtaken: already resolved { superseded }
      viewDepthK = 1;
      setCurrentView(v.id);
      const ev = { from, to: v.id, transition };
      const cb = out.onViewChange;
      if (typeof cb === 'function') {
        try {
          cb(ev);
        } catch (err) {
          console.warn('[inline3d/splat] onViewChange threw', err);
        }
      }
      settle({ superseded: false, view: v.id, transition });
    }, (err) => settle(Promise.reject(err)));
    return promise;
  }

  /** Step through the list from where the latest setView is heading (wraps). */
  function stepView(dir) {
    if (viewList.length < 2) return;
    const base = viewTarget >= 0 ? viewTarget : Math.max(0, viewList.findIndex((v) => v.id === viewId));
    const next = (base + dir + viewList.length) % viewList.length;
    setView(next).catch((err) => console.warn('[inline3d/splat] viewpoint step failed', err));
  }
  function homeView() {
    const i = viewList.findIndex((v) => v.isDefault);
    if (i >= 0) setView(i).catch((err) => console.warn('[inline3d/splat] viewpoint step failed', err));
  }

  /** The chrome: shown with `viewpoints: 'ui'`, 2+ views, the viewer's own controls, a DOM. */
  function syncViewUi() {
    const want = viewpointsMode === 'ui' && !pageMode && viewList.length >= 2 && typeof document !== 'undefined' && !!canvas.parentElement;
    if (!want) {
      viewUi?.dispose();
      viewUi = null;
      return;
    }
    if (!viewUi) viewUi = buildViewChrome(canvas, { onPrev: () => stepView(-1), onNext: () => stepView(1), onHome: homeView, onPick: (i) => setView(i).catch((err) => console.warn('[inline3d/splat] viewpoint pick failed', err)), exclude: (el) => out.exclude?.(el) });
    viewUi.setViews(() => ({ list: viewList, current: viewTarget >= 0 ? viewTarget : viewList.findIndex((v) => v.id === viewId) }));
  }

  // Replay what the page did before this module arrived — exclude() above all, which a product
  // page calls on the very next line after addSplat. HERE, below every `let` of this function and
  // just above the boot: a replayed setStereo / setDepthEnvelope writes state declared above, and
  // replaying earlier threw (temporal dead zone) and took the whole load with it. A call that
  // throws (a bad argument) is reported and skipped; it must not cost the page its scene.
  for (const [name, args] of pending) {
    if (name === 'remove') {
      out.remove();
      break;
    }
    try {
      out[name]?.(...args);
    } catch (err) {
      console.warn(`[inline3d/splat] ${name}(), called before the scene had loaded, was ignored:`, err);
    }
  }

  let pcModule = null;
  const booted = (async () => {
    // Named re-exports, not the package namespace: lets a bundler drop the ~40% of the engine the
    // SDK never touches (./inline3d-playcanvas-engine.js).
    const pc = opts.playcanvas || (await import('./inline3d-playcanvas-engine.js'));
    if (removed) return null;
    const app = await viewer.attachEngine(pc, {
      preserveDrawingBuffer,
      perf: perfResolved,
      viewPath: opts.playcanvasViewPath,
      antialias: antialias === true,
      shaderCacheRelease: !diag?.has('keepshaders'),
      programRelease: !diag?.has('keepprograms'),
    });
    if (!app || removed) return null;
    pcModule = pc;
    // diag: count the GL calls that can block (compile, link, status queries, readbacks, syncs),
    // from before the first asset's compile on
    // + the live program / shader counts and the content-swap leak watch
    if (diag) watchContent(diag, app, viewer);
    /**
     * ADVANCED, not covered by the semver promise: the engine objects behind this window.
     * `app` is the tile's `pc.AppBase`; `root` the content root, in the splat's content space
     * (engine world) — add your own entities under it (a glTF through the engine's container
     * loader, skinned and animated included); `camera` the eye-rig camera entity. Everything is
     * destroyed with the app by `remove()`.
     */
    out.engine = Object.freeze({ app, root: viewer.content, camera: viewer.eye || null });
    return app;
  })();

  const first = booted.then(async (app) => {
    if (!app || removed) return null;
    // Asked while the asset loads, so a placed opening view is usually sized from the panel's own
    // facts on its first frame rather than from the defaults and then corrected.
    if (viewpointsMode !== false && !pageMode) refreshViewMetrics();
    const loaded = await loadOne(pcModule, app, src);
    if (removed) return null;
    const entity = viewer.addSplatAsset(loaded.asset);
    out.mesh = {
      numSplats: loaded.desc.numSplats || loaded.cloud?.sourceTotal || 0,
      entity,
      asset: loaded.asset,
      resource: loaded.res,
    };
    const kept = applyLoaded(loaded);
    current = { asset: loaded.asset, entity, res: loaded.res, kind: loaded.desc.kind, ...kept };
    quality?.loaded();
    fx = makeEffects(pcModule);
    syncEnvelope(); // a setDepthEnvelope before the first asset
    // `reveal`: installed at its START state before the asset's first frame, played once the
    // tile is woven (handle.firstWoven — which is immediate in 2D) and the first frames are built.
    if (revealSpec) {
      const gate = Promise.resolve(out.firstWoven).then(() => afterTicks(2));
      // The splat stays HIDDEN until the gate opens, so the first frame anyone sees is the first
      // frame of motion. The gate is `firstWoven`, a worst-case hold of up to 1.2 s past the
      // layer's birth (docs/woven-canvas-rules.md §5), and the browser usually joins the canvas
      // well before it ends. Drawn meanwhile, the start state (a particle reveal's scatter) sat
      // frozen on the woven panel for the rest of the hold and then jumped into motion. Hidden,
      // the tile is empty for that span, which also keeps stereo pixels off a canvas that may
      // not be joined yet (rule 5). Registered after fx.play's own `.then`, so it lands in the
      // same microtask that releases the effect: the clock starts on the frame it first shows.
      entity.enabled = false;
      fx.play(revealSpec.type, revealSpec.raw, { gate });
      gate.then(() => {
        if (removed || current?.entity !== entity) return;
        // setVideo took the splat off screen meanwhile: its exit restores what it saved.
        if (vid?.saved?.entity === entity) vid.saved.splatEnabled = true;
        else entity.enabled = true;
      });
    }
    for (const [what, name, arg] of fxPending.splice(0)) {
      if (what === 'set') fx.set(name, arg);
      else fx.stop(name, arg);
    }
    bindFocusInput();
    return out;
  });

  // ── handle.setVideo: a stereo video on this handle (docs/playcanvas-adapter.md §setVideo) ──
  /**
   * The video state: null = no video. `on` once the plane is up (the splat hidden, the display rig
   * declared); `saved` is everything the entry changed, restored exactly by setVideo(null).
   */
  // (state: `vid`, `videoSeq`, `cancelPendingVideo` — declared with `current`, above: remove() reads them)

  /** The <video> for a URL: made here, owned (and released) by this handle. */
  function makeVideoElement(url) {
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous'; // WebGL refuses a tainted frame; same-origin is unaffected
    v.playsInline = true;
    v.preload = 'auto';
    v.src = url;
    return v;
  }
  /** Let go of a <video> this handle made: stop it and free its decoder. */
  function releaseOwned(v) {
    try {
      v.pause();
      v.removeAttribute('src');
      v.load();
    } catch {
      /* already gone */
    }
  }
  /** Resolves once `v` has a current frame (readyState ≥ 2); rejects on error or cancel. */
  function waitForFrame(v, seq) {
    return new Promise((resolve, reject) => {
      const off = () => {
        v.removeEventListener('loadeddata', ok);
        v.removeEventListener('error', bad);
        if (cancelPendingVideo === cancel) cancelPendingVideo = null;
      };
      const ok = () => (off(), resolve());
      const bad = () => {
        off();
        const e = v.error;
        reject(new Error(`@displayxr/inline3d/splat: setVideo — the video failed to load${e ? ` (${e.message || `code ${e.code}`})` : ''}.`));
      };
      const cancel = () => {
        off();
        const err = new Error('@displayxr/inline3d/splat: setVideo — superseded by a later setVideo / remove() before its first frame.');
        err.name = 'AbortError';
        reject(err);
      };
      cancelPendingVideo = cancel;
      if (seq !== videoSeq) return cancel();
      if ((v.readyState || 0) >= 2 && v.videoWidth > 0) return ok();
      v.addEventListener('loadeddata', ok);
      v.addEventListener('error', bad);
    });
  }
  function autoplay(v) {
    const p = v.play?.();
    if (!p || typeof p.catch !== 'function') return;
    p.catch((err) => {
      // No user gesture yet: the browser allows a MUTED play. The page unmutes on its next gesture.
      if (err?.name !== 'NotAllowedError' || v.muted) return;
      v.muted = true;
      if (!warnedAutoplayMuted) {
        warnedAutoplayMuted = true;
        console.info('[inline3d/splat] setVideo: autoplay with sound was refused (no user gesture yet) — playing MUTED; set video.muted = false on a gesture.');
      }
      v.play().catch(() => {});
    });
  }

  /** Everything the entry changes, for an exact restore. */
  function snapshotForVideo() {
    const v = viewer;
    const entity = current?.entity || null;
    return {
      entity,
      splatEnabled: entity ? entity.enabled : null,
      vH: v.vH,
      idleSpin: v.idleSpin,
      mono: { fov: v.mono.fov, near: v.mono.near, far: v.mono.far, pose: Float64Array.from(v.mono.pose), capture: v.mono.capture },
      pose: {
        _yaw: v._yaw, _pitch: v._pitch, _targetYaw: v._targetYaw, _targetPitch: v._targetPitch,
        _roll: v._roll, _targetRoll: v._targetRoll,
        // The author's slide and the framing's screen-plane slide (fitTo's screenPlaneZ, web#327)
        // are kept APART, as the viewer holds them: exitVideo assigns these back, so recording the
        // effective sum in _depthOffset would apply the screen-plane slide twice on restore.
        _zoom: v._zoom, _targetZoom: v._targetZoom, _depthOffset: v._depthOffset,
        _screenPlaneShift: v._screenPlaneShift, _glass: v._glass, _framedDepth: v._framedDepth,
        _focusSettled: v._focusSettled, _focusRecentres: v._focusRecentres, _orbitMode: v._orbitMode, _lastInput: v._lastInput,
      },
      focus: { ...v._focus },
      targetFocus: { ...v._targetFocus },
      viewRig: out.viewRig,
      declaredDisplay,
      lastConvergence,
    };
  }

  /** Enter: the splat hidden, the display camera + rig, the plane up. One task: one frame sees it all. */
  function enterVideo(state) {
    const v = viewer;
    state.saved = snapshotForVideo();
    if (state.saved.entity) state.saved.entity.enabled = false;
    v.inputLocked = true;
    v.idleSpin = 0;
    v.vH = state.vH;
    if (v.mono.capture) v.useDisplayCamera(); // camera rig → the display rig's mono camera
    else {
      v._placeMonoForFit();
      v._updateMonoProjection();
    }
    declareDisplay({ vH: state.vH }, { raw: true });
    state.stereoAtEnter = stereoOverride;
    state.on = true;
  }

  /** Exit: put back exactly what enterVideo changed, and the declaration that was there. */
  function exitVideo(state) {
    const v = viewer;
    const s = state.saved;
    v._videoPlane?.destroy();
    v._videoPlane = null;
    if (s.entity) s.entity.enabled = s.splatEnabled;
    v.vH = s.vH;
    v.idleSpin = s.idleSpin;
    Object.assign(v.mono, { fov: s.mono.fov, near: s.mono.near, far: s.mono.far, pose: s.mono.pose, capture: s.mono.capture });
    Object.assign(v, s.pose);
    v._focus = { ...s.focus };
    v._targetFocus = { ...s.targetFocus };
    v._updateMonoProjection(); // recomputed, not copied: the box may have been resized meanwhile
    v._applyTransform();
    v.inputLocked = false;
    lastConvergence = s.lastConvergence;
    if (declaredDisplay !== s.declaredDisplay) {
      if (s.declaredDisplay === 'shorthand') {
        // The boot shorthand cannot be restored: its explicit form (what it is shorthand for).
        declaredDisplay = null;
        declareDisplay({ vH: bootFraming.vH });
      } else {
        declaredDisplay = s.declaredDisplay;
        out.viewRig = s.viewRig;
        declareViewRig(handle, out.viewRig);
      }
    } else out.viewRig = s.viewRig;
    lastConvergence = s.lastConvergence;
    state.on = false;
    if (stereoOverride !== state.stereoAtEnter) redeclareStereo(); // a setStereo made while the video held the rig
    depth.refresh(); // the `depth` option holds still under a video; measure again (no-op without it)

  }

  /** Tear the video down now (setVideo(null) / remove()). */
  function dropVideo() {
    videoSeq++;
    cancelPendingVideo?.();
    const state = vid;
    vid = null;
    if (!state) return;
    if (state.on) exitVideo(state);
    if (state.owned) releaseOwned(state.el);
  }

  /**
   * handle.setVideo(src, options) — play a stereo video on THIS handle: no new canvas, layer or
   * session. The splat is hidden and a screen-locked plane on the display rig shows the video, each
   * eye its own half (sbs: left/right, tb: top/bottom); flat (mono), the left half at full
   * resolution. Applies on the first frame the video has; `transition: 'crossfade'` (with
   * `durationMs`, `easing`) dissolves from a video already on the plane, on the GPU, and is a cut
   * from the splat. Resolves to `{ video, transition, remove(), stats() }`;
   * the page drives transport through `video`. setVideo(null) exits and restores the splat, the rig
   * and its declaration exactly as they were. Throws during an in-flight setSource.
   */
  function setVideo(src, o = {}) {
    if (src === null || src === undefined) {
      if (pageMode) throw new Error(PAGE_VIDEO_ERROR);
      dropVideo();
      return Promise.resolve(null);
    }
    const r = validateSetVideo(src, o, pageMode);
    if (sourceInFlight > 0) {
      throw new Error(
        '@displayxr/inline3d/splat: setVideo() during an in-flight setSource() — await the swap first ' +
          '(a video and a transition cannot share the tile).',
      );
    }
    const seq = ++videoSeq;
    cancelPendingVideo?.();
    cancelViewFlight({ resetDepth: true }); // a video holds its own rig: a viewpoint transition ends here
    const prev = vid;
    const owned = typeof r.src === 'string';
    const el = owned ? makeVideoElement(r.src) : r.src;
    if (r.loop !== undefined) el.loop = r.loop;
    if (r.muted !== undefined) el.muted = r.muted;
    if (owned ? r.autoplay !== false : r.autoplay === true) autoplay(el);
    // The guard state is taken NOW (setSource / setRig refuse from this call on), the pixels change
    // on the first frame the video has.
    const state = { seq, el, owned, format: r.format, fit: r.fit, band: r.band, vH: r.vH ?? bootFraming.vH, on: false, saved: null, pending: true, rectOffs: new Set() };
    if (!prev || !prev.on) vid = state; // a pending one it supersedes is cancelled above
    return first
      .catch(() => null)
      .then(() => waitForFrame(el, seq))
      .then(() => {
        if (removed || seq !== videoSeq || !viewer.app) throw Object.assign(new Error('@displayxr/inline3d/splat: setVideo — superseded.'), { name: 'AbortError' });
        const live = vid && vid.on ? vid : null;
        if (live) {
          // Another video on screen: keep ITS snapshot (the pre-video state), swap the source.
          state.saved = live.saved;
          state.on = true;
          state.stereoAtEnter = live.stereoAtEnter;
          // S2: the plane outlives this swap; the replaced video's rect subscriptions go with it.
          for (const off of live.rectOffs) off();
          live.rectOffs.clear();
          if (live.owned && live.el !== el) releaseOwned(live.el);
          if (state.vH !== live.vH) {
            viewer.vH = state.vH;
            viewer._placeMonoForFit();
            viewer._updateMonoProjection();
            declareDisplay({ vH: state.vH }, { raw: true });
          }
        } else enterVideo(state);
        vid = state;
        state.pending = false;
        // A crossfade only dissolves between two videos: from the splat (entry) it is a cut.
        const fade = live && r.transition.type === 'crossfade' && r.transition.durationMs > 0 ? r.transition : null;
        viewer._videoPlane ||= new VideoPlane(viewer);
        const faded = viewer._videoPlane.setSource(el, { format: state.format, fit: state.fit, vH: state.vH, band: state.band }, fade);
        const plane = viewer._videoPlane;
        return Object.freeze({
          video: el,
          format: state.format,
          fit: state.fit,
          /** The letterbox band's aspect, or null. */
          band: state.band,
          /**
           * Where the picture is on screen, in CSS px from the canvas's top-left, clipped to the
           * canvas: `{ x, y, width, height }`. The bars are the canvas minus this. Null once
           * another setVideo replaced this one, or before the first drawn frame.
           */
          get rect() {
            return vid === state && viewer._videoPlane === plane ? plane.rect : null;
          },
          /** Called with the new rect whenever it changes (resize, band, a new size). Returns an unsubscribe. */
          onRectChange(cb) {
            if (typeof cb !== 'function') throw new TypeError('@displayxr/inline3d/splat: onRectChange(cb) — expected a function.');
            if (vid !== state) return () => {};
            // S2: never outlives this video — every subscription is dropped at the swap that
            // replaces it (and with the plane on setVideo(null)).
            // Each subscription is its own entry on the plane, so calling this twice is harmless.
            const off = plane.onRect(cb);
            const unsubscribe = () => {
              off();
              state.rectOffs.delete(unsubscribe);
            };
            state.rectOffs.add(unsubscribe);
            return unsubscribe;
          },
          /** What this swap did: 'crossfade' only when a fade actually started, else 'cut'. */
          transition: faded ? 'crossfade' : 'cut',
          /** Exit (setVideo(null)) — a no-op once another setVideo replaced this one. */
          remove: () => (vid === state ? setVideo(null) : Promise.resolve(null)),
          /** Upload accounting: frames drawn with the plane up, and texture uploads (new frames). */
          stats: () => ({ frames: plane.frames, uploads: plane.uploads }),
        });
      })
      .catch((err) => {
        // Failed or superseded before it showed: nothing changed on screen; free what we made.
        if (vid === state) vid = null;
        if (owned && (!vid || vid.el !== el)) releaseOwned(el);
        throw err;
      });
  }

  // ── prepareSource: load the next asset in the background, for a setSource with no load ──
  /**
   * Fetch, decode and upload `src` now, without rendering it: the engine's load (its own unpack
   * runs when it must) and our cloud passes (framing, rig sample, pick set — in IDLE periods).
   * Resolves to an opaque handle for setSource(prepared, opts), which then starts on the next
   * frame with no load on the transition frame. `dispose()` if the page changes its mind.
   * Memory: the prepared asset is fully resident (a 1.18M-gaussian SOG: its GPU textures plus the
   * engine's centre array) alongside the current one until it is used or disposed.
   */
  async function prepareSource(src, po = {}) {
    if (po === null || typeof po !== 'object') throw new TypeError('@displayxr/inline3d/splat: prepareSource options must be an object.');
    const warmList = validateWarmEffects(po.warmEffects);
    const swapOpts = po.warmEffects === undefined ? po : Object.fromEntries(Object.entries(po).filter(([k]) => k !== 'warmEffects'));
    const warm = po.transition !== undefined ? resolveSwap(swapOpts) : null; // the setSource options it will get; throws on a bad one
    const app = await booted;
    await first.catch(() => null);
    if (!app || removed) throw new Error('@displayxr/inline3d/splat: prepareSource on a removed tile.');
    const t0 = performance.now();
    if (diag && diag.phase === 'idle') diag.setPhase('prepare');
    // A SEQUENCE keeps one splat resident: its prepare only FETCHES the bytes (nothing goes to the
    // engine — no decode, no GPU upload) and compiles its shaders; the engine load runs at the swap,
    // once the current asset is gone, in the empty beat. `resident: true` opts back into the full
    // prepare (decoded + uploaded now, not in the scene): no load at the swap, two assets resident
    // during the dwell.
    if (po.resident !== undefined && typeof po.resident !== 'boolean') throw new TypeError('@displayxr/inline3d/splat: prepareSource resident must be a boolean.');
    const fetchOnly = !!warm?.sequence && po.resident !== true;
    let loaded = null;
    let source = null;
    try {
      if (fetchOnly) {
        const got = await fetchSourceBytes(src);
        if (!got.ok) throw new Error(`@displayxr/inline3d/splat: prepareSource could not fetch ${src} (HTTP ${got.status}).`);
        source = got.source;
      }
      else loaded = await loadOne(pcModule, app, src, { background: true });
    } finally {
      if (diag?.phase === 'prepare') diag.setPhase('idle');
    }
    perfSpan('prepareSource', t0);
    diag?.mark('prepared', { ms: Math.round(performance.now() - t0), fetchOnly });
    // The transition the page declared: compile its shader now, in the dwell, not on its first frame.
    await prewarmTransition(warm); // null (no transition declared): the overlay only
    // And the effects the page will play once this asset is in (a reveal after the swap).
    for (const w of warmList) await warmEffect(w.name, w.opts);
    const entry = { loaded, source, state: 'ready', dispose: null };
    const prepared = {
      [PREPARED_TAG]: true,
      /** The asset's own count (every splat of a flat source); null for a fetch-only (sequence) prepare. */
      numSplats: loaded ? loaded.desc.numSplats || loaded.cloud?.sourceTotal || 0 : null,
      /** 'ready' until setSource uses it ('used') or dispose() drops it ('disposed'). */
      get state() {
        return entry.state;
      },
      dispose() {
        if (entry.state !== 'ready') return;
        entry.state = 'disposed';
        livePrepared.delete(entry);
        entry.source = null;
        if (loaded) {
          app.assets.remove(loaded.asset);
          loaded.asset.unload?.();
        }
      },
    };
    entry.dispose = prepared.dispose;
    preparedAssets.set(prepared, entry);
    if (removed) {
      prepared.dispose();
      throw new Error('@displayxr/inline3d/splat: prepareSource on a removed tile.');
    }
    livePrepared.add(entry);
    return prepared;
  }

  // ── shader pre-warm for the particle transitions ──
  const prewarmed = new Set();
  /**
   * Compile + link the render-time variant a particle transition will install, ahead of it. The
   * first frame of a transition otherwise blocks on the link (GetProgramiv: 35–45 ms on an M1,
   * measured with a trace) — on the very transition a user sees first. A throwaway material with
   * the eye renderer's own description, defines and chunks, plus the transition's chunk, asks the
   * engine's program library for the same variant the renderer will ask for (the library keys on
   * the generated source + processing options, not on the material), so the compile is issued
   * now and, with KHR_parallel_shader_compile, finishes off the main thread. Best effort: an
   * engine whose internals differ just compiles on the transition's first frame, as before.
   */
  async function prewarmTransition(plan) {
    if (diag?.has('nowarm')) return;
    // The chunk variant the transition installs (particles, wavefront), and the overlay's two quads
    // (crossfade, wavefront and the particles all composite through them; created on the first
    // capture otherwise, and compiled on its draw: 30–180 ms on the first frames of the window).
    // [key, code()] per variant: a particle transition's one body, the wavefront's ridge + cull, a
    // sequence's two (its out body, then its in body — one program each, or one when they match).
    const orderOf = (side) => (EFFECTS[side.effect].particle ? { order: side.opts.order } : {});
    const variants = plan?.particles
      ? [[`${plan.particles.in.effect}|${plan.particles.in.opts.order ?? ''}`, () => fx.sharedChunkCode('transition', plan.particles.in.effect, { order: plan.particles.in.opts.order })]]
      : plan?.transition === 'wavefront'
        ? [['wavefront', () => fx.sharedChunkCodeFor([['transition', 'wavefront', {}], ['transition-cull', 'wipecull', {}]])]]
        : plan?.sequence
          ? [plan.sequence.out, plan.sequence.in].map((side) => [`${side.effect}|${side.opts.order ?? ''}`, () => fx.sharedChunkCode('transition', side.effect, orderOf(side))])
          : [];
    const wantChunks = fx ? variants.filter(([k], i) => !prewarmed.has(k) && variants.findIndex((v) => v[0] === k) === i) : [];
    // A sequence draws through no overlay: nothing to warm there.
    const wantOverlay = !prewarmed.has('overlay') && !plan?.sequence;
    if (!wantChunks.length && !wantOverlay) return;
    await yieldIdle();
    if (removed) return;
    try {
      const pc = pcModule;
      const made = [];
      for (const [chunkKey, codeOf] of fx ? wantChunks : []) {
        const got = issueChunkVariants(pc, codeOf());
        made.push(...got);
        if (got.length) prewarmed.add(chunkKey);
      }
      const cam = viewer.eye?.camera?.camera;
      if (wantOverlay && cam?.shaderParams) {
        viewer._ensureSnapshotOverlay();
        let issued = 0;
        for (const p of viewer._snap?.parts || []) {
          const v = p.mat.getShaderVariant?.({
            device: viewer.app.graphicsDevice,
            scene: viewer.app.scene,
            objDefs: p.mi._shaderDefs,
            cameraShaderParams: cam.shaderParams,
            pass: 0,
            ...variantViewParams(viewer.app, pc),
            vertexFormat: p.mi.mesh?.vertexBuffer?.format,
          });
          if (v) (made.push(v), issued++);
        }
        if (issued) prewarmed.add('overlay');
      }
      await finalizeWhenLinked(made.filter(Boolean));
    } catch (err) {
      console.info('[inline3d/splat] transition shader pre-warm skipped', err);
    }
  }


  /**
   * Issue (compile + link, not wait for) the gsplat render variant with `code` as its tile
   * `gsplatModifyVS` chunk, on every eye camera's splat material: a throwaway material with the
   * renderer's own description, defines and chunks asks the engine's program library for the
   * variant the renderer will ask for (the library keys on the generated source + processing
   * options, not on the material). Returns the issued shaders, for finalizeWhenLinked.
   */
  function issueChunkVariants(pc, code) {
    const made = [];
    for (const cam of [viewer.eye, viewer._live?.cam].filter(Boolean)) {
      const mi = managerMi(cam, null);
      const src = mi?.material;
      const camera = cam.camera?.camera;
      if (!src?.shaderDesc || !camera?.shaderParams || typeof src.getShaderVariant !== 'function') continue;
      const m = new pc.ShaderMaterial(src.shaderDesc);
      src.defines.forEach((v, k) => m.setDefine(k, v));
      m.shaderChunks.copy(src.shaderChunks);
      m.getShaderChunks(pc.SHADERLANGUAGE_GLSL).set('gsplatModifyVS', code);
      m.blendState = src.blendState;
      const v = m.getShaderVariant({
        device: viewer.app.graphicsDevice,
        scene: viewer.app.scene,
        objDefs: mi._shaderDefs,
        cameraShaderParams: camera.shaderParams,
        pass: 0, // SHADER_FORWARD
        ...variantViewParams(viewer.app, pc),
        vertexFormat: mi.mesh?.vertexBuffer?.format,
      });
      if (v) made.push(v);
    }
    return made;
  }

  /**
   * handle.warmEffect(name, opts) — compile the program playEffect(name, opts) will need, now,
   * finishing the link in idle periods (KHR_parallel_shader_compile), so the effect's first frame
   * does not block on it (a particle reveal's link: 250–300 ms on a panel). Keyed on the chunk
   * the play would install with the tile effects on NOW — warm in the state you will play from.
   * Resolves `true` once warm (or already warm), `false` where nothing could be warmed (an
   * entity-scope effect, a custom fragment stage, no engine yet, an engine whose internals
   * differ: it then compiles on its first frame, as before). Never throws after validation.
   */
  async function warmEffect(name, o = {}) {
    validateEffectCall(name, o, 'play');
    await first.catch(() => null);
    if (removed || !fx || !pcModule || diag?.has('nowarm')) return false;
    let code;
    try {
      code = fx.playChunkCode(name, o);
    } catch {
      return false;
    }
    if (!code) return false;
    const key = `play|${code}`;
    if (prewarmed.has(key)) return true;
    await yieldIdle();
    if (removed) return false;
    try {
      const made = issueChunkVariants(pcModule, code);
      if (!made.length) return false;
      await finalizeWhenLinked(made);
      prewarmed.add(key);
      return true;
    } catch (err) {
      console.info('[inline3d/splat] warmEffect skipped', err);
      return false;
    }
  }

  /**
   * Creating a program only ISSUES its compile + link; the browser resolves the link when the
   * program is first queried — the engine's first draw, blocking (the 35–50 ms GetProgramiv the
   * trace shows, even for a program created seconds earlier). So finish the engine's own
   * finalize here, in the dwell: wait (in idle periods, not blocking) for the link to complete
   * where the browser reports it (KHR_parallel_shader_compile), then finalize.
   */
  async function finalizeWhenLinked(shaders) {
    const dev = viewer.app?.graphicsDevice;
    if (!dev) return;
    const pending = () => shaders.filter((x) => x && !x.ready && !x.failed && x.impl?.finalize);
    for (let i = 0; i < 40 && pending().length; i++) {
      for (const x of pending()) if (x.impl.isLinked?.(dev)) x.impl.finalize(dev, x) || (x.failed = true);
      if (pending().length) await yieldIdle(50);
      if (removed) return;
    }
    // still linking (or no completion query): finalize now — a block in the dwell, not on the
    // transition's first frame
    for (const x of pending()) x.impl.finalize(dev, x) || (x.failed = true);
  }

  // ── setSource: swap the asset — a cut, a crossfade, or a transition ──
  let sourceGen = 0;
  /** setSource calls between their call and their settle (setVideo refuses to start inside one). */
  let sourceInFlight = 0;
  let pendingSwap = null;
  /** setSource's crossfade FALLBACK: the coverage remap on one entity (null clears it). */
  const setFade = (entity, k) => fx?.setInternal(entity, 'xfade', k === null ? null : { k });
  /**
   * Load `next` behind the current asset, then swap to it:
   *   transition 'cut' (fadeMs 0, the default) — at once;
   *   'crossfade' (fadeMs > 0) — the IMAGES lerp over fadeMs (FRAME_SNAPSHOT);
   *   'flip' — the outgoing photo flattens onto its convergence plane (zero disparity), the swap
   *            happens there, the incoming one inflates out of its own plane;
   *   'wavefront' — a soft front crosses the picture left → right; behind it the new photo, with
   *            a thin depth ridge riding the front.
   * `reveal` (cut/crossfade only) plays an entity-scope reveal on the INCOMING asset while the
   * outgoing one fades. The rig waterfall re-runs for the new file (rig, lens, focus, frame;
   * `onFocusChange` fires); the pose is kept unless `resetPose: true`. A newer call supersedes an
   * older one still loading. Resolves to the handle once the swap has finished.
   */
  function setSource(next, o = {}) {
    // A video owns the tile (display rig, splat hidden) until setVideo(null).
    if (vid) return Promise.reject(new Error(VIDEO_BUSY('setSource')));
    sourceInFlight++;
    return setSourceNow(next, o).finally(() => sourceInFlight--);
  }
  async function setSourceNow(next, o = {}) {
    const plan = resolveSwap(o);
    // A viewpoint transition on the outgoing asset ends now; the new asset brings its own views.
    cancelViewFlight({ resetDepth: true });
    if (diag?.has('frozen')) plan.outgoing = 'frozen'; // kill switch: the 1.12.1 frozen outgoing
    const { resetPose = false } = o;
    const gen = ++sourceGen;
    if (diag) {
      rigLockArmed = true;
      diag.contentSwap('setSource'); // the previous swap's outgoing asset is released by now
      diag.setPhase('swap', {
        transition: plan.sequence ? `${plan.sequence.name}(${plan.sequence.out.effect}>${plan.sequence.in.effect})` : plan.transition,
        outgoing: plan.sequence ? 'none (one splat)' : plan.outgoing || 'default',
        prepared: preparedAssets.has(next),
      });
    }
    // A prepareSource() result: already fetched, decoded and uploaded — no load on this path.
    const prep = preparedAssets.get(next) || null;
    if (prep) {
      if (prep.state !== 'ready') {
        throw new Error(`@displayxr/inline3d/splat: setSource got a prepared source that was already ${prep.state === 'used' ? 'used' : 'disposed'}.`);
      }
      prep.state = 'used';
      livePrepared.delete(prep);
    } else if (next && typeof next === 'object' && next[PREPARED_TAG]) {
      throw new Error('@displayxr/inline3d/splat: setSource got a prepared source from another handle.');
    }
    const app = await booted;
    await first.catch(() => null); // a failed first asset may be replaced
    if (!app || removed) return out;
    const pc = pcModule;
    // A sequence: one splat at a time (playSequence). Without the effects runner (no asset ever
    // loaded) there is nothing to play out or in: a cut.
    if (plan.sequence && fx) return playSequence({ next, plan, gen, prep, resetPose, app, pc });
    // Not prepared: compile what the transition draws with (its chunk, the overlay) while the asset
    // loads, rather than on the window's first frames. Best effort, not awaited.
    if (!prep && current && plan.transition !== 'cut' && !plan.sequence) prewarmTransition(plan);
    // (a fetch-only prepare — prepareSource for a sequence — loads here, from its bytes)
    const loaded = prep ? prep.loaded || (await loadOne(pc, app, prep.source)) : await loadOne(pc, app, next);
    if (removed || gen !== sourceGen) {
      app.assets.remove(loaded.asset);
      loaded.asset.unload?.();
      return out;
    }
    const prev = current;
    pendingSwap?.finish();
    const transition = prev && !plan.sequence ? plan.transition : 'cut';
    const particle = plan.particles && transition in PARTICLE_TRANSITIONS ? plan.particles : null;
    // FRAME_SNAPSHOT: freeze the outgoing frame BEFORE anything of the new asset (or its rig) is
    // drawn. The overlay goes up in the same task, so no frame shows neither photo.
    const wantsSnapshot = transition === 'crossfade' || transition === 'wavefront' || !!particle;
    const outgoingMode = plan.outgoing || (particle ? 'live' : defaultOutgoing(viewer.is3D));
    // PRE-SORT the live outgoing camera on the current asset BEFORE the swap (LiveOutgoing.warm):
    // its first sort runs while the photo is still on screen and live, so the frozen capture has
    // nothing to bridge. The transition starts once it has sorted (bounded; a hidden tab or a
    // stalled sorter falls back to the bridge). `?dxrdiag=cold` skips it (the 1.19.2 path).
    if (wantsSnapshot && outgoingMode === 'live' && viewer.canLiveOutgoing && !diag?.has('cold') && viewer.warmLiveOutgoing(prev.entity)) {
      const tw = performance.now();
      const ok = await viewer.liveWarmed();
      perfSpan('setSource:presort(async)', tw);
      diag?.mark('presorted', { ok, ms: Math.round(performance.now() - tw) });
      if (removed || gen !== sourceGen) {
        // A newer setSource owns the pre-sort now (it warms the same asset, or drops it).
        app.assets.remove(loaded.asset);
        loaded.asset.unload?.();
        return out;
      }
    }
    const snapped = wantsSnapshot ? await viewer.captureFrame() : false;
    if (removed || gen !== sourceGen) {
      app.assets.remove(loaded.asset);
      loaded.asset.unload?.();
      return out;
    }
    if (snapped) viewer.setSnapshotAlpha(1, transition === 'wavefront' ? { t: 0, band: plan.band, views: viewer.viewsAcross } : null);
    // LIVE outgoing (default in 3D): the old asset stays resident and keeps rendering, through the
    // same eye views, into its own target; the frozen capture above bridges the first frames until
    // its camera has drawn a sorted frame. Its lens frame is read BEFORE adopt() switches the rig.
    // A particle transition's outgoing photo MOVES, so it is live in 2D too (where the engine has
    // the RenderView path); 'frozen' there = its snapshot fades out while the new one plays in.
    const live =
      snapped && outgoingMode === 'live' && viewer.canLiveOutgoing ? viewer.startLiveOutgoing(prev.entity, viewer.lensFrame()) : null;
    if (!live) viewer.cancelLiveWarm(); // a pre-sort that is not becoming a live window
    diag?.mark('outgoing', { mode: live ? (live.warmed ? 'live (pre-sorted)' : 'live (cold: frozen bridge until sorted)') : snapped ? 'frozen' : 'none' });
    /** Each frame of the window: once the live camera is ready, the overlay samples it. */
    let liveShown = false;
    const pumpLive = () => {
      if (!live || liveShown || !live.active || !live.ready) return;
      viewer.setSnapshotSource(live.texture);
      liveShown = true;
      diag?.mark('live-shown');
    };
    // Pre-sorted: the live target is already sorted, so the overlay samples it from the swap on.
    if (live?.warmed) pumpLive();

    const release = (p) => {
      if (!p) return;
      // Disable first, destroy + unload a few frames LATER: the engine's gsplat world keeps the
      // old placement in its list until its next rebuild, and tearing the resource down in the
      // same frame throws inside the engine's update (found by running the swap).
      p.entity.enabled = false;
      fx?.dropEntity(p.entity);
      let frames = 0;
      viewer._hooks.push(() => {
        if (++frames < 4) return true;
        p.entity.destroy?.();
        app.assets.remove(p.asset);
        p.asset.unload?.();
        return false;
      });
    };
    /** The incoming asset becomes THE asset: waterfall, rig, handle fields. */
    const adopt = (entity) => {
      out.mesh = {
        numSplats: loaded.desc.numSplats || loaded.cloud?.sourceTotal || 0,
        entity,
        asset: loaded.asset,
        resource: loaded.res,
      };
      const kept = applyLoaded(loaded);
      current = { asset: loaded.asset, entity, res: loaded.res, kind: loaded.desc.kind, ...kept };
    quality?.loaded();
      if (resetPose && !pageMode) viewer.resetPose(); // the page owns the pose on controls:'page'
      diag?.setPhase('window');
    };

    const entity = viewer.addSplatAsset(loaded.asset);
    let settle = () => {};
    const done = new Promise((resolve) => (settle = resolve));
    let finished = false;
    const finishers = [];
    const finish = () => {
      if (finished) return;
      finished = true;
      const ts = performance.now();
      for (const f of finishers) f();
      perfSpan('settle:teardown', ts);
      if (gen === sourceGen) diag?.setPhase('settle');
      if (pendingSwap?.finish === finish) pendingSwap = null;
      settle();
      if (gen === sourceGen) diag?.settled(performance.now() - ts);
    };
    pendingSwap = { finish };

    if (transition === 'flip') {
      // Phase 1: the outgoing photo flattens onto ITS convergence plane under ITS rig; the new
      // asset is resident but hidden (its first frames build its work buffer meanwhile), held
      // flat for phase 2. The rig switches at the flat moment — zero disparity on both sides.
      const half = plan.durationMs / 2;
      setFade(entity, 0);
      let openGate = () => {};
      const gate = new Promise((r) => (openGate = r));
      const flatOut = fx.play('deflate', { durationMs: half, easing: plan.easing, scope: 'entity' }, { entity: prev.entity });
      const inflateIn = fx.play('inflate', { durationMs: half, easing: plan.easing, scope: 'entity' }, { entity, gate });
      finishers.push(() => {
        openGate();
        fx?.stop('inflate', { finish: true, entity });
      });
      flatOut.then(() => {
        if (finished || removed) return;
        setFade(entity, null);
        release(prev);
        adopt(entity);
        afterTicks(2).then(openGate);
      });
      inflateIn.then(finish);
      await done;
      if (current?.entity !== entity && !removed) {
        // superseded before the flat moment: this asset never showed
        release(prev);
        adopt(entity);
      }
      return out;
    }

    if (particle && snapped) {
      playParticleTransition({ particle, plan, prev, entity, live, adopt, release, finishers, finish, isFinished: () => finished, pumpLive, isLiveShown: () => liveShown });
      await done;
      return out;
    }

    adopt(entity);
    if (transition === 'cut') {
      release(prev);
      if (plan.reveal) fx.play(plan.reveal.type, { ...plan.reveal.raw, scope: 'entity' }, { entity, gate: afterTicks(2) });
      finish();
      return out;
    }

    if (transition === 'wavefront' && snapped) {
      if (live) {
        finishers.push(() => {
          viewer.stopLiveOutgoing();
          release(prev);
        });
      } else release(prev); // the snapshot shows it from here on
      const band = plan.band;
      finishers.push(() => {
        viewer._transitionState = null;
        viewer.setSnapshotAlpha(0);
        viewer.releaseSnapshot();
      });
      if (fx && managerMi(viewer.eye, null)) {
        playWavefrontRender({ plan, entity, live, finishers, finish, isFinished: () => finished, pumpLive });
        await done;
        return out;
      }
      // FALLBACK (an engine whose managers are not reachable): the ridge as an entity-scope
      // modifier — correct, but it rewrites the new photo's work buffer and re-sorts it every frame.
      viewer._transitionPath = 'entity';
      const ridge = fx.play(
        'wavefront',
        { durationMs: plan.durationMs, easing: plan.easing, band, ridge: plan.ridge, ridgeMaxDisparity: plan.ridgeMaxDisparity, scope: 'entity' },
        { entity, gate: afterTicks(2), internal: true },
      );
      viewer._hooks.push(() => {
        if (finished || removed) return false;
        if (live && !live.fits) {
          fx?.stop('wavefront', { finish: true, entity });
          finish();
          return false;
        }
        pumpLive();
        const inst = fx?.scopes.get(entity)?.get('wavefront');
        const amount = inst ? inst.amount : 1;
        if (!viewer.setSnapshotAlpha(1, { t: amount, band, views: viewer.viewsAcross })) {
          fx?.stop('wavefront', { finish: true, entity });
          finish();
          return false;
        }
        return true;
      });
      ridge.then(finish);
      await done;
      return out;
    }

    // crossfade — also the wavefront's fallback when no frame could be captured (a hidden tab):
    // the 1.12.1 one-pass fade, over the same duration.
    const fade = plan.durationMs;
    if (plan.reveal) fx.play(plan.reveal.type, { ...plan.reveal.raw, scope: 'entity' }, { entity, gate: afterTicks(2) });
    if (snapped) {
      if (!live) release(prev); // the snapshot shows it from here on
    } else {
      setFade(entity, 0);
      setFade(prev.entity, 1);
    }
    finishers.push(() => {
      if (snapped) {
        viewer.setSnapshotAlpha(0);
        viewer.releaseSnapshot();
        if (live) {
          viewer.stopLiveOutgoing();
          release(prev);
        }
      } else {
        setFade(entity, null);
        release(prev);
      }
    });
    // The fade clock starts on the SECOND tick after the swap, not now: the first frame that
    // draws the new asset also builds its work buffer (hundreds of ms for a 1M-splat file), and
    // a clock started before it would spend the whole fade inside that one frame — a cut, not a
    // crossfade (found by screenshotting mid-fade).
    let t0 = null;
    let ticks = 0;
    viewer._hooks.push((t) => {
      if (removed) return (finish(), false);
      if (finished) return false; // superseded: already finished
      pumpLive();
      if (++ticks < 2) return true;
      if (t0 === null) t0 = t;
      const k = Math.min(1, Math.max(0, (t - t0) / fade));
      if (snapped) {
        // A resize or a 2D/3D switch mid-fade: the capture no longer fits the buffer — end now.
        if (!viewer.setSnapshotAlpha(1 - k) || (live && !live.fits)) {
          finish();
          return false;
        }
      } else {
        setFade(entity, coverageExponent(k));
        setFade(prev.entity, coverageExponent(1 - k));
      }
      if (k >= 1) {
        finish();
        return false;
      }
      return true;
    });
    await done;
    return out;
  }

  /**
   * The BYTES of a source, fetched without touching the engine (a sequence's preload: CPU memory
   * only — no decode, no GPU upload). Bytes / a Blob are returned as they are. A URL the engine
   * must resolve itself (a Streamed SOG, an unbundled SOG's meta.json) is returned as the URL, and
   * so is any URL whose fetch THROWS here (CORS, a scheme fetch does not take…): the engine's own
   * load then runs at the swap. Resolves { source, ok }: ok = false only when the server answered
   * and it was not the file (an HTTP error) — the one case known before the current photo goes.
   */
  async function fetchSourceBytes(src, signal) {
    if (typeof src !== 'string') return { source: src, ok: true };
    const fmt = engineFormatFor(src, null, opts.fileName, opts.fileType);
    if (!fmt || fmt.streamed || fmt.ext === 'json' || typeof fetch !== 'function') return { source: src, ok: true };
    try {
      const r = await fetch(src, signal ? { signal } : undefined);
      if (!r.ok) return { source: src, ok: false, status: r.status };
      return { source: new Uint8Array(await r.arrayBuffer()), ok: true };
    } catch (err) {
      if (signal?.aborted) return { source: null, ok: false, aborted: true };
      return { source: src, ok: true, fetchError: err };
    }
  }

  /** The sequence on screen: the asset its effect is on and how much of it shows (a newer sequence starts from there). */
  let seqShown = null;

  /**
   * setSource's SEQUENCE transitions ('reassemble', { type: 'sequence', out, in }): ONE splat at
   * a time.
   *   out   — the current photo plays `out` backwards on the eye camera (a tile-scope body at
   *           render time) until nothing of it is drawn. Meanwhile the next file's BYTES are
   *           fetched (a URL; a prepareSource() result is already in hand).
   *   swap  — the current asset is released and DESTROYED (entity + GPU resource) before the next
   *           one is given to the engine; then it is decoded, uploaded, placed and adopted (rig
   *           waterfall, rig declared) in one task with its effect at amount 0, so its first frame
   *           draws nothing.
   *   in    — after the empty beat (and at least 3 frames, for its work buffer and sort and the
   *           rig to land), its effect's frame is re-taken under the new rig and it plays `in`
   *           forwards. The end removes the body: the exact baseline.
   * No second camera, layer, target, overlay or capture. Latest wins: a newer sequence takes over
   * from where this one stands (its out phase starts at the amount shown); a newer other call
   * ends this one when its asset has loaded (or at once, once this one's photo is gone).
   */
  async function playSequence({ next, plan, gen, prep, resetPose, app, pc }) {
    const seq = plan.sequence;
    const ease = typeof plan.easing === 'function' ? plan.easing : EASINGS[plan.easing] || EASINGS.linear;
    const spans = sequenceSpans(seq.beat);
    const outMs = plan.durationMs * spans.out;
    const beatMs = plan.durationMs * spans.beat;
    const inMs = plan.durationMs * spans.in;
    let finished = false;
    const finishers = [];
    /** Resolvers of the waits in flight: ending this call resolves them at once, not on a later frame. */
    const wakers = new Set();
    const finish = () => {
      if (finished) return;
      finished = true;
      const ts = performance.now();
      for (const f of finishers) f();
      perfSpan('settle:teardown', ts);
      for (const w of [...wakers]) w();
      wakers.clear();
      viewer._transitionState = null;
      if (gen === sourceGen) diag?.setPhase('settle');
      if (pendingSwap?.finish === finish) pendingSwap = null;
      if (gen === sourceGen) diag?.settled(performance.now() - ts);
    };
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    finishers.push(() => ac?.abort());
    let shown = null; // this call's seqShown
    finishers.push(() => {
      if (seqShown && seqShown === shown) seqShown = null;
    });
    const dropLoaded = (l) => {
      if (!l) return;
      app.assets.remove(l.asset);
      l.asset.unload?.();
    };
    /** Superseded (a newer setSource) or removed: this call stops at its next step. */
    const stale = () => finished || removed || gen !== sourceGen;
    /** Run `step(k, s)` over `ms` of viewer ticks (k 0 → 1, s = seconds); false if ended early. */
    const span = (ms, step) =>
      new Promise((resolve) => {
        let t0 = null;
        const wake = () => resolve(false);
        wakers.add(wake);
        viewer._hooks.push((t) => {
          if (finished || removed) return (resolve(false), false);
          if (!wakers.has(wake)) return false;
          if (t0 === null) t0 = t;
          const k = ms > 0 ? Math.min(1, Math.max(0, (t - t0) / ms)) : 1;
          step(k, (t - t0) / 1000);
          if (k >= 1) return (wakers.delete(wake), resolve(true), false);
          return true;
        });
      });
    // The next asset's bytes, fetched during the out phase. Nothing of it goes to the engine yet.
    const sourceP = prep ? Promise.resolve({ source: prep.loaded ? null : prep.source, ok: true }) : fetchSourceBytes(next, ac?.signal);
    // Both bodies compiled before the clock starts. The photo stays on screen meanwhile, live — and
    // a sequence already playing on it keeps playing: it is taken over only once this one can run.
    await prewarmTransition(plan);
    if (stale()) {
      if (prep) dropLoaded(prep.loaded);
      finish();
      return out;
    }
    // a sequence already on this photo: take over from how much of it shows, in this same task
    const startAmount = seqShown && current && seqShown.entity === current.entity ? seqShown.amount : 1;
    pendingSwap?.finish(); // latest wins: whatever was in flight ends now (at its end state)
    pendingSwap = { finish };
    viewer._transitionPath = 'sequence'; // diagnostics
    diag?.mark('sequence', { name: seq.name, out: seq.out.effect, in: seq.in.effect, beat: seq.beat, from: +startAmount.toFixed(3), prepared: prep ? (prep.loaded ? 'resident' : 'fetched') : 'no' });

    // ── out ──
    const prev = current;
    diag?.setPhase('window');
    if (prev) {
      const fxOut = fx.driveTile('transition', seq.out.effect, seq.out.opts); // its frame: the current rig's
      finishers.push(() => fxOut.remove());
      fxOut.set(startAmount, 0);
      shown = seqShown = { entity: prev.entity, amount: startAmount };
      const full = await span(outMs * startAmount, (k, s) => {
        const a = startAmount * (1 - ease(k));
        fxOut.set(a, s);
        shown.amount = a;
        viewer._transitionState = { phase: 'out', raw: k }; // diagnostics
      });
      if (!full) {
        // taken over (a newer call finished this one) or removed
        if (prep) dropLoaded(prep.loaded);
        return out;
      }
      diag?.mark('out-done');
      // Nothing of the current photo is drawn now. Its file must have arrived before it is let go:
      // if the next one cannot be fetched, the current one comes back instead.
      const got = await sourceP;
      if (!got.ok && !got.aborted && !stale()) {
        diag?.mark('fetch-failed', { status: got.status ?? null });
        viewer._transitionState = { phase: 'back', raw: 0 };
        await span(inMs, (k, s) => {
          const a = ease(k);
          fxOut.set(a, s);
          shown.amount = a;
        });
        finish();
        throw new Error(`@displayxr/inline3d/splat: setSource could not fetch ${typeof next === 'string' ? next : 'the source'} (HTTP ${got.status}); the current photo stays.`);
      }
      // COMMITTED: release it, and wait until it is gone (entity destroyed, resource unloaded)
      // before the next one is made resident. A newer call from here on finds nothing on screen.
      current = null;
      out.mesh = null;
      shown = null;
      seqShown = null;
      await new Promise((resolve) => {
        prev.entity.enabled = false;
        fx?.dropEntity(prev.entity);
        let frames = 0;
        // the engine's gsplat world keeps the placement until its next rebuild: destroy a few frames later
        viewer._hooks.push(() => {
          if (++frames < 4 && !removed) return true;
          prev.entity.destroy?.();
          app.assets.remove(prev.asset);
          prev.asset.unload?.();
          resolve();
          return false;
        });
      });
      diag?.mark('released');
    }
    const outEndAt = now();
    if (stale()) {
      if (prep) dropLoaded(prep.loaded);
      finish();
      return out;
    }

    // ── swap ──
    let loaded;
    try {
      const got = await sourceP;
      viewer._transitionState = { phase: 'load', raw: 0 };
      const loadP = prep?.loaded ? Promise.resolve(prep.loaded) : loadOne(pc, app, got.source ?? next);
      // a newer call ends this one at once; the asset, when it lands, is dropped unseen
      const r = await Promise.race([loadP.then((l) => ({ l })), new Promise((resolve) => wakers.add(() => resolve(null)))]);
      if (!r) {
        loadP.then(dropLoaded, () => {});
        return out;
      }
      loaded = r.l;
    } catch (err) {
      finish();
      if (stale()) return out;
      throw err; // the tile is empty: the current photo was already gone
    }
    if (stale()) {
      dropLoaded(loaded);
      finish();
      return out;
    }
    diag?.mark('loaded');
    const entity = viewer.addSplatAsset(loaded.asset);
    out.mesh = { numSplats: loaded.desc.numSplats || loaded.cloud?.sourceTotal || 0, entity, asset: loaded.asset, resource: loaded.res };
    const kept = applyLoaded(loaded); // the rig waterfall; the rig is declared here, before any frame of it
    current = { asset: loaded.asset, entity, res: loaded.res, kind: loaded.desc.kind, ...kept };
    quality?.loaded();
    if (resetPose && !pageMode) viewer.resetPose();
    // same task: the in body at amount 0 (tile material values), so its first frame draws nothing
    const fxIn = fx.driveTile('transition', seq.in.effect, seq.in.opts);
    finishers.push(() => fxIn.remove());
    fxIn.set(0, 0);
    shown = seqShown = { entity, amount: 0 };
    diag?.mark('adopted');

    // ── the empty beat: at least `beat` since the old photo went, and 3 frames of the new one ──
    await new Promise((resolve) => {
      let ticks = 0;
      wakers.add(resolve);
      viewer._hooks.push((t) => {
        if (finished || removed) return (resolve(), false);
        viewer._transitionState = { phase: 'beat', raw: 0 };
        if (++ticks >= 3 && t - outEndAt >= beatMs) return (resolve(), false);
        return true;
      });
    });
    if (finished || removed) return out;

    // ── in ──
    fxIn.restart(); // its frame: the new photo under its own rig, now declared and drawn
    diag?.mark('in-start');
    const full = await span(inMs, (k, s) => {
      const a = ease(k);
      fxIn.set(a, s);
      shown.amount = a;
      viewer._transitionState = { phase: 'in', raw: k }; // diagnostics
    });
    if (full) finish(); // removes the body: the plain render, exactly
    return out;
  }

  /** The mesh instance of the gsplat manager that `cam` draws `layer` with (any layer: null). */
  const managerMi = (cam, layer) => {
    const cd = viewer.app?.renderer?.gsplatDirector?.camerasMap?.get?.(cam?.camera?.camera);
    if (!cd?.layersMap) return null;
    if (layer) return cd.layersMap.get(layer)?.gsplatManager?.renderer?.meshInstance ?? null;
    for (const ld of cd.layersMap.values()) if (ld?.gsplatManager?.renderer?.meshInstance) return ld.gsplatManager.renderer.meshInstance;
    return null;
  };

  /**
   * setSource's wavefront, RENDER-TIME (the default): the ridge is a tile-scope body whose values
   * sit on the eye camera's manager (the incoming photo), as the particle transitions do — no
   * work-buffer rewrite and no re-sort per frame. Each photo is drawn only on its side of the
   * front (EFFECTS.wipecull, the last stage): the incoming one left of where its commit starts,
   * the outgoing one (on the live camera) right of where it ends, so the two share only the
   * `band`. The overlay still wipes the same two live images on the same lt; the frame is the
   * one the full draws give, bit for bit. The clock starts on the second tick (the incoming
   * asset's first frame builds its work buffer), as the crossfade's does.
   */
  function playWavefrontRender({ plan, entity, live, finishers, finish, isFinished, pumpLive }) {
    const band = plan.band;
    const ease = typeof plan.easing === 'function' ? plan.easing : EASINGS[plan.easing] || EASINGS.linear;
    const eyeMi = () => managerMi(viewer.eye, null);
    const liveMi = () => (live?.active ? managerMi(live.cam, live.layer) : null);
    const ridgeFx = fx.driveShared('transition', 'wavefront', {});
    const cullFx = fx.driveShared('transition-cull', 'wipecull', {});
    const ridgeIn = ridgeFx.side(eyeMi, { band, ridge: plan.ridge, ridgeMaxDisparity: plan.ridgeMaxDisparity });
    const cull = { in: null, out: null };
    const cullIn = cullFx.side(eyeMi, { cull: () => cull.in });
    const cullOut = live ? cullFx.side(liveMi, { cull: () => cull.out }) : null;
    const views = { in: [], out: [] };
    let amount = 0;
    ridgeIn.set(0);
    viewer._transitionPath = 'render';
    // Where each photo still shows, in each eye's viewport-relative NDC (setSnapshotAlpha's wipe:
    // column u has committed lt = clamp((t − u·(1 − band)) / band, 0, 1) to the new photo).
    const clampEdge = (x) => Math.min(3, Math.max(-3, x));
    viewer.onBeforeRender = (entries, rect) => {
      if (isFinished()) return;
      const span = 1 - band;
      // band 1: the whole picture is the band — draw both in full. `_wipeCull = false`: the
      // diagnostics switch the exactness gate compares against (docs §Gates).
      if (!(span > 1e-6) || viewer._wipeCull === false) {
        cull.in = cull.out = null;
        cullIn.set(amount);
        cullOut?.set(amount);
        return;
      }
      const vin = viewer.cullViews(viewer.eye, entries, rect, views.in);
      cull.in = vin ? { side: -1, edge: clampEdge((2 * amount) / span - 1), views: vin } : null;
      cullIn.set(amount);
      if (cullOut) {
        const vout = viewer.cullViews(live.cam, entries, rect, views.out);
        cull.out = vout ? { side: 1, edge: clampEdge((2 * (amount - band)) / span - 1), views: vout } : null;
        cullOut.set(amount);
      }
    };
    finishers.push(() => {
      if (viewer.onBeforeRender) viewer.onBeforeRender = null;
      ridgeFx.remove();
      cullFx.remove();
    });
    let t0 = null;
    let ticks = 0;
    viewer._hooks.push((t) => {
      if (removed) return (finish(), false);
      if (isFinished()) return false;
      if (live && !live.fits) {
        finish(); // a resize or a 2D/3D switch mid-window: end now
        return false;
      }
      pumpLive();
      if (++ticks >= 2 && t0 === null) {
        t0 = t;
        ridgeIn.restart(); // the eyes' frame, now the new rig and first frames are in
      }
      const raw = t0 === null ? 0 : plan.durationMs > 0 ? Math.min(1, Math.max(0, (t - t0) / plan.durationMs)) : 1;
      amount = ease(raw);
      viewer._transitionState = { raw, live: !!live }; // diagnostics
      ridgeIn.set(amount);
      if (!viewer.setSnapshotAlpha(1, { t: amount, band, views: viewer.viewsAcross }) || raw >= 1) {
        finish();
        return false;
      }
      return true;
    });
  }

  /**
   * setSource's particle transitions (swarm, burst, shimmer-cross, dust), once the frame snapshot
   * is up. The OUTGOING asset plays its effect in reverse, on the live camera, keyed on its own
   * frame (taken here, before the rig switches); the INCOMING one plays forwards on the eye camera,
   * its frame re-taken when the clock starts. One clock drives both, on overlapping spans
   * (particleSpan). The overlay puts the live outgoing image OVER the incoming one, per eye. With
   * no live camera (outgoing:'frozen', or an engine without the RenderView path) the frozen frame
   * fades out over the outgoing span while the incoming asset plays its side. The end: effects
   * removed (modifiers deleted), overlay hidden, live camera off, old asset released — the frame
   * is a plain cut's.
   */
  function playParticleTransition({ particle, plan, prev, entity, live, adopt, release, finishers, finish, isFinished, pumpLive, isLiveShown }) {
    const ease = typeof plan.easing === 'function' ? plan.easing : EASINGS[plan.easing] || EASINGS.linear;
    const overlap = particle.overlap;
    // RENDER-TIME (the default): one tile-scope body, each photo's values on the mesh instance of
    // the gsplat manager that draws it — the eye camera's (incoming) and the live camera's
    // (outgoing). No work-buffer rewrite and no re-sort per frame. An engine that does not expose
    // the managers' mesh instances gets the entity-scope modifiers instead (a full work-buffer
    // rewrite + a re-sort per asset per frame: correct, but it hitches on a 1.18M photo).
    const eyeMi = () => managerMi(viewer.eye, null);
    const liveMi = () => (live?.active ? managerMi(live.cam, live.layer) : null);
    const shared = particle.out.effect === particle.in.effect && eyeMi() ? fx.driveShared('transition', particle.in.effect, { order: particle.in.opts.order }) : null;
    // the outgoing side, BEFORE adopt(): its frame (eyes, focus, framing) is the old asset's
    let outFx = null;
    if (live) {
      outFx = shared ? shared.side(liveMi, particle.out.opts) : fx.drive(prev.entity, particle.out.effect, particle.out.opts);
      outFx.set(1, 0);
    } else {
      release(prev); // the frozen frame shows it from here on
    }
    adopt(entity);
    // the incoming side, hidden (amount 0) until the clock starts
    const inFx = shared ? shared.side(eyeMi, particle.in.opts) : fx.drive(entity, particle.in.effect, particle.in.opts);
    inFx.set(0, 0);
    viewer._transitionPath = shared ? 'render' : 'entity'; // diagnostics (docs §Gates)
    finishers.push(() => {
      viewer._transitionState = null;
      if (shared) shared.remove();
      else {
        outFx?.remove();
        inFx.remove();
      }
      viewer.setSnapshotAlpha(0);
      viewer.releaseSnapshot();
      if (live) {
        viewer.stopLiveOutgoing();
        release(prev);
      }
    });
    const dur = plan.durationMs;
    let t0 = null;
    let ticks = 0;
    viewer._hooks.push((t) => {
      if (removed) return (finish(), false);
      if (isFinished()) return false;
      if (live && !live.fits) {
        finish(); // a resize or a 2D/3D switch mid-window: end now
        return false;
      }
      pumpLive();
      // The clock starts on the SECOND tick (the incoming asset's first frame builds its work
      // buffer) and, live, once the live camera has drawn a sorted frame (until then the frozen
      // capture stands in for the outgoing photo, untouched).
      if (++ticks < 2 || (live && !isLiveShown())) {
        if (shared) {
          // the managers (and their mesh instances) may be new: keep both photos' values on them
          outFx?.set(1, 0);
          inFx.set(0, 0);
        }
        if (!viewer.setSnapshotAlpha(1)) {
          finish();
          return false;
        }
        return true;
      }
      if (t0 === null) {
        t0 = t;
        inFx.restart(); // the incoming asset's frame, now its rig and first frames are in
      }
      const raw = dur > 0 ? Math.min(1, Math.max(0, (t - t0) / dur)) : 1;
      const te = ease(raw);
      const timeS = (t - t0) / 1000;
      viewer._transitionState = { raw, live: !!live }; // diagnostics (docs §Gates)
      const outSpan = particleSpan(te, overlap, 'out');
      outFx?.set(1 - outSpan, timeS);
      inFx.set(particleSpan(te, overlap, 'in'), timeS);
      const ok = live ? viewer.setSnapshotAlpha(1, null, { over: true }) : viewer.setSnapshotAlpha(1 - outSpan);
      if (!ok || raw >= 1) {
        finish();
        return false;
      }
      return true;
    });
  }

  // The load promise is RETURNED, never written to `out.ready`: ./splat's addSplat owns that
  // field (one promise, one owner).
  return first
    .then((r) => r || out)
    .catch((err) => {
      console.warn('[inline3d/splat] failed to load (engine:playcanvas)', src, err);
      throw err;
    });
}

let byteSeq = 0;
/** Marks a prepareSource() result (so one from another handle is caught, not loaded as bytes). */
const PREPARED_TAG = Symbol.for('@displayxr/inline3d/splat.prepared');
