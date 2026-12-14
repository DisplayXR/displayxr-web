// Tests for named viewpoints in a splat scene (`views` beside the `camera` block of a `.sog`):
// the parser (js/inline3d-sog.js sogViewsFromMeta), the list the handle exposes and what each view
// resolves to (js/inline3d-splat-viewpoints.js), and the transition math ported from
// displayxr-common's dxr_rig_transition.
//
// What is worth pinning:
//   1. ADDITIVE. A file with no `views` key reads exactly as before (no list, no warning, the same
//      camera block), and `camera` as an ARRAY is still refused — a list never sneaks in there.
//   2. One bad entry never costs the others, and nothing is invented: a `ref` whose camera block
//      is refused is dropped, not filled in.
//   3. A view that states no rig takes resolveRig's order unchanged.
//   4. The move is dxr_rig_transition, convert-then-lerp: endpoints exact across rig types, no jump
//      anywhere in flight, an overtaken flight restarts from exactly where it was, slerp takes the
//      short way, convergence moves in diopters, and the duration / dip grow with the move.

import test from 'node:test';
import assert from 'node:assert/strict';

import { sogCameraFromMeta, sogViewsFromMeta } from '../js/inline3d-sog.js';
import { resolveRig, aheadOfRest, blockFocusModel, rotate } from '../js/inline3d-splat-rig.js';
import {
  buildViewList,
  publicViews,
  viewRigType,
  viewBlockFor,
  viewConeDeg,
  viewLabel,
  quatSlerp,
  quatAngleDeg,
  rigTransition,
  rigPath,
  qmul,
  rigFocusFrame,
  rigDisplayToCamera,
  rigCameraToDisplay,
  rigAs,
  rigIsFlyable,
  rigMoveSize,
  moveDurationMs,
  moveIpdDip,
  moveIpdScale,
  smoothstep,
  htanLerp,
  logLerp,
  eulerZXYFromQuat,
  quatFromEulerZXY,
  displayViewHeading,
  viewRestDistance,
  displayViewHeight,
  VIEW_MOVE_MS,
  VIEW_MOVE_MAX_MS,
  VIEW_HOP_IPD_DIP,
  VIEW_BIG_MOVE_IPD_DIP,
} from '../js/inline3d-splat-viewpoints.js';
import { viewKeyAction } from '../js/inline3d-splat-playcanvas.js';

// ── fixtures ─────────────────────────────────────────────────────────────────────────────

const CAMERA = {
  convention: 'opencv',
  rig: 'camera',
  rest: { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
  intrinsics: { fx: 1194.7, fy: 1194.7, cx: 1024, cy: 576, width: 2048, height: 1152 },
  focus: { point: [0.05, 0.1, 2.4] },
  stereo: { baseline_m: 0.063 },
};
const FOUNTAIN = {
  id: 'fountain',
  name: 'Fountain',
  convention: 'opencv',
  rig: 'camera',
  rest: { position: [0.3, 0, 0.2], rotation: [0, -0.087, 0, 0.996] },
  focus: { point: [0.0, 0.15, 1.6] },
  transition: 'move',
  thumbnail: 'views/fountain.webp',
};
const DOOR = {
  id: 'door',
  name: 'Doorway',
  convention: 'opencv',
  rig: 'display',
  rest: { position: [-0.4, 0, 0.5], rotation: [0, 0.131, 0, 0.991] },
  focus: { point: [-0.1, 0.0, 3.1] },
  dxr: { ipd_factor: 0.8 },
  transition: 'fade',
};
const extras = (displayxr) => ({ version: 3, count: 10, extras: { displayxr: { version: 1, ...displayxr } } });

/** Capture console.warn for the duration of fn. */
function warnings(fn) {
  const orig = console.warn;
  const got = [];
  console.warn = (...a) => got.push(a.map(String).join(' '));
  try {
    return { value: fn(), got };
  } finally {
    console.warn = orig;
  }
}

const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const closeArr = (a, b, eps = 1e-9) => a.length === b.length && a.every((v, i) => close(v, b[i], eps));

// ── the parser ───────────────────────────────────────────────────────────────────────────

test('no `views` key: no list, no warning, and the camera block reads exactly as before', () => {
  for (const meta of [extras({ camera: CAMERA }), { version: 2, camera: CAMERA }, { version: 2 }, null]) {
    const { value, got } = warnings(() => sogViewsFromMeta(meta));
    assert.deepEqual(value, []);
    assert.deepEqual(got, []);
  }
  // the camera block is untouched by the refactor that shares its validator with views
  const withViews = extras({ camera: CAMERA, views: [{ id: 'home', name: 'Home', ref: 'camera' }, FOUNTAIN] });
  assert.deepEqual(sogCameraFromMeta(withViews), sogCameraFromMeta(extras({ camera: CAMERA })));
});

test('the documented example parses: ref + full camera-rig entry + full display-rig entry, in order', () => {
  const meta = extras({ camera: CAMERA, views: [{ id: 'home', name: 'Courtyard', ref: 'camera' }, FOUNTAIN, DOOR] });
  const { value: views, got } = warnings(() => sogViewsFromMeta(meta));
  assert.deepEqual(got, []);
  assert.deepEqual(views.map((v) => v.id), ['home', 'fountain', 'door']);
  assert.equal(views[0].ref, true);
  assert.deepEqual(views[0].block, sogCameraFromMeta(meta), 'the ref takes the validated camera block');
  assert.equal(views[1].block.rig, 'camera');
  assert.equal(views[1].thumbnail, 'views/fountain.webp');
  assert.equal(views[1].block.intrinsics, null, 'absent intrinsics stay absent (inherited at resolve time)');
  assert.equal(views[2].block.rig, 'display');
  assert.equal(views[2].block.dxr.ipdFactor, 0.8);
});

test('top-level `views` next to a top-level camera (a v2 file) is read; extras wins when both exist', () => {
  const v2 = { version: 2, camera: CAMERA, views: [{ id: 'home', name: 'Home', ref: 'camera' }, FOUNTAIN] };
  assert.deepEqual(sogViewsFromMeta(v2).map((v) => v.id), ['home', 'fountain']);
  const both = { ...extras({ camera: CAMERA, views: [FOUNTAIN] }), views: [DOOR] };
  assert.deepEqual(sogViewsFromMeta(both).map((v) => v.id), ['fountain']);
});

test('a ref entry whose camera block is absent or refused is DROPPED with one warning — not invented', () => {
  for (const meta of [
    extras({ views: [{ id: 'home', name: 'Home', ref: 'camera' }, FOUNTAIN] }),
    extras({ camera: { ...CAMERA, convention: 'opengl' }, views: [{ id: 'home', name: 'Home', ref: 'camera' }, FOUNTAIN] }),
  ]) {
    const { value, got } = warnings(() => sogViewsFromMeta(meta));
    assert.deepEqual(value.map((v) => v.id), ['fountain']);
    assert.equal(got.length, 1, got.join('\n'));
    assert.match(got[0], /views\[0\].*no usable camera block/);
  }
});

test('bad entries are dropped one by one; the rest load', () => {
  const meta = extras({
    camera: CAMERA,
    views: [
      { id: 'home', name: 'Home', ref: 'camera' },
      { ...FOUNTAIN, convention: undefined }, // convention required in every entry, never defaulted
      { name: 'No id', convention: 'opencv' },
      { id: 'noname', convention: 'opencv' },
      'not an object',
      { id: 'weird-ref', name: 'W', ref: 'views/x' },
      DOOR,
    ],
  });
  const { value, got } = warnings(() => sogViewsFromMeta(meta));
  assert.deepEqual(value.map((v) => v.id), ['home', 'door']);
  assert.equal(got.length, 5, got.join('\n'));
});

test('duplicate ids and a second ref: the first wins, the rest are dropped with a warning', () => {
  const meta = extras({
    camera: CAMERA,
    views: [{ id: 'home', name: 'Home', ref: 'camera' }, FOUNTAIN, { ...DOOR, id: 'fountain' }, { id: 'home2', name: 'Again', ref: 'camera' }],
  });
  const { value, got } = warnings(() => sogViewsFromMeta(meta));
  assert.deepEqual(value.map((v) => v.id), ['home', 'fountain']);
  assert.equal(value[1].block.rig, 'camera', 'the FIRST "fountain" is kept');
  assert.equal(got.length, 2);
  assert.match(got[0], /repeats the id "fountain"/);
  assert.match(got[1], /second ref/);
});

test('a non-string thumbnail is ignored with a warning; a `transition` key is ignored silently; the view is kept', () => {
  const meta = extras({ camera: CAMERA, views: [{ ...FOUNTAIN, transition: 'zoom', thumbnail: 42 }, DOOR] });
  const { value, got } = warnings(() => sogViewsFromMeta(meta));
  assert.equal(value.length, 2);
  assert.ok(value.every((v) => !('transition' in v)), 'how a view is arrived at is not the file\'s to say');
  assert.equal(value[0].thumbnail, null);
  assert.equal(got.length, 1, got.join('\n'));
});

test('`camera` as an ARRAY is still refused (the list never moves into camera); `views` not an array is ignored', () => {
  const asArray = extras({ camera: [CAMERA, FOUNTAIN] });
  const { value: cam, got } = warnings(() => sogCameraFromMeta(asArray));
  assert.equal(cam, null);
  assert.equal(got.length, 1);
  assert.match(got[0], /convention "undefined"/);
  const { value: views } = warnings(() => sogViewsFromMeta(extras({ camera: CAMERA, views: { home: {} } })));
  assert.deepEqual(views, []);
});

// ── the list and what each view resolves to ───────────────────────────────────────────────

test('a view with no rig takes resolveRig order unchanged: caller › block.rig › block present › display', () => {
  const block = sogCameraFromMeta({ camera: { convention: 'opencv' } });
  assert.equal(block.rig, null);
  assert.equal(viewRigType(block, 'auto'), 'camera'); // a block at all = camera
  assert.equal(viewRigType(block, undefined), resolveRig({ camera: block }).type);
  assert.equal(viewRigType({ ...block, rig: 'display' }, 'auto'), 'display');
  assert.equal(viewRigType({ ...block, rig: 'display' }, 'camera'), 'camera'); // caller first
  assert.equal(viewRigType(null, 'auto'), 'display');
  assert.equal(viewRigType(null, undefined), resolveRig({ camera: null }).type);
});

test('buildViewList: the ref entry is the default; with none, the opening view is put first as "Opening view"', () => {
  const cam = sogCameraFromMeta(extras({ camera: CAMERA }));
  const parsed = sogViewsFromMeta(extras({ camera: CAMERA, views: [FOUNTAIN, { id: 'home', name: 'Home', ref: 'camera' }, DOOR] }));
  const list = buildViewList(parsed, { callerRig: 'auto', camera: cam });
  assert.deepEqual(list.map((v) => [v.id, v.isDefault, v.rig]), [['fountain', false, 'camera'], ['home', true, 'camera'], ['door', false, 'display']]);
  const noRef = buildViewList(sogViewsFromMeta(extras({ views: [{ ...DOOR, id: 'default' }] })), { callerRig: 'auto', camera: null });
  // native's names: 'default', or 'default-view' when an entry already uses 'default'
  assert.deepEqual(noRef.map((v) => [v.id, v.name, v.isDefault, v.rig]), [['default-view', 'Opening view', true, 'display'], ['default', 'Doorway', false, 'display']]);
  const noRef2 = buildViewList(sogViewsFromMeta(extras({ views: [DOOR] })), { callerRig: 'auto', camera: null });
  assert.equal(noRef2[0].id, 'default');
  // under addSplat({ rig: 'display' }) the camera block was never read: the default is a display view
  const forced = buildViewList(parsed, { callerRig: 'display', camera: null });
  assert.ok(forced.every((v) => v.rig === 'display'));
  const pub = publicViews(list);
  assert.ok(Object.isFrozen(pub) && Object.isFrozen(pub[0]));
  assert.deepEqual(Object.keys(pub[0]).sort(), ['id', 'isDefault', 'name', 'rig', 'thumbnail']);
  assert.equal(viewLabel(list[0], 0, 3), 'Fountain · camera · 1 / 3');
  assert.deepEqual(buildViewList([], {}), []);
});

test('lens and focus inheritance: absent intrinsics → the default view’s resolved lens; absent focus → ahead of rest at its convergence', () => {
  const def = resolveRig({ camera: sogCameraFromMeta(extras({ camera: CAMERA })) });
  const parsed = sogViewsFromMeta(extras({ camera: CAMERA, views: [{ ...FOUNTAIN, focus: undefined }] }));
  const v = buildViewList(parsed, { camera: def }).find((x) => !x.isDefault);
  const { block, inheritedLens, inheritedFocus } = viewBlockFor(v, def);
  assert.ok(inheritedLens && inheritedFocus);
  assert.deepEqual(block.intrinsics, def.intrinsics);
  // in the rest camera's frame (as every block focus is): straight ahead at the default distance
  assert.deepEqual(block.focus.point, [0, 0, def.convergence]);
  // and the waterfall needs no cloud for it: lens + trusted focus answer everything
  const r = resolveRig({ camera: block, opts: {}, cloud: null });
  assert.equal(r.intrinsicsSource, 'block');
  assert.equal(r.focusSource, 'block');
  assert.ok(closeArr(r.focus, aheadOfRest(FOUNTAIN.rest, def.convergence), 1e-9));
  assert.ok(close(r.convergence, def.convergence, 2e-3), 'same distance, straight ahead of the view (the fixture quaternion is not quite unit)');
  // a view that states its own lens / focus keeps them
  const own = viewBlockFor({ block: { ...v.block, intrinsics: { fx: 1, fy: 1, cx: 0.5, cy: 0.5, width: 1, height: 1 }, focus: { point: [1, 2, 3] } } }, def);
  assert.equal(own.inheritedLens || own.inheritedFocus, false);
  assert.deepEqual(own.block.focus.point, [1, 2, 3]);
  // a DISPLAY-rig view with no focus inherits none (native's rule): heading only, the fit stands
  const disp = viewBlockFor({ block: { ...v.block, rig: 'display', focus: null } }, def);
  assert.equal(disp.inheritedFocus, false);
  assert.equal(disp.block.focus, null);
  assert.equal(viewRestDistance(disp.block), null, 'no distance, so no size: the fit is kept');
  // the caller's rig decides the type (addSplat rig: 'display' on a camera-rig entry)
  assert.equal(viewBlockFor({ block: { ...v.block, focus: null } }, def, 'display').block.focus, null);
  assert.ok(viewBlockFor({ block: { ...v.block, rig: 'display', focus: null } }, def, 'camera').inheritedFocus);
});

test('a block focus point is in its REST CAMERA frame (native GsBlockFocusWorldRub); the raw point at an identity rest', () => {
  assert.deepEqual(blockFocusModel({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }, [0.05, 0.1, 2.4]), [0.05, 0.1, 2.4]);
  const h = Math.SQRT1_2; // 90° about +y: the camera's +z (forward) is model +x
  const p = blockFocusModel({ position: [1, 2, 3], rotation: [0, h, 0, h] }, [0, 0, 5]);
  assert.ok(closeArr(p, [6, 2, 3], 1e-12), p.join());
  // the waterfall reads it that way: an identity-rest file (every lifted photo) is unchanged
  const id = resolveRig({ camera: sogCameraFromMeta(extras({ camera: CAMERA })) });
  assert.ok(closeArr(id.focus, CAMERA.focus.point, 1e-12));
  const moved = resolveRig({ camera: sogCameraFromMeta(extras({ camera: { ...CAMERA, rest: { position: [1, 2, 3], rotation: [0, h, 0, h] }, focus: { point: [0, 0, 5] } } })) });
  assert.ok(closeArr(moved.focus, [6, 2, 3], 1e-9) && close(moved.convergence, 5, 1e-9));
});

test('viewConeDeg: the angle at the capture pivot between the view camera and the capture camera', () => {
  const def = { focus: [0, 0, 2], rest: { position: [0, 0, 0] } };
  assert.ok(close(viewConeDeg({ position: [0, 0, 0] }, def), 0));
  const deg = viewConeDeg({ position: [2 * Math.tan((20 * Math.PI) / 180), 0, 0] }, def);
  assert.ok(close(deg, 20, 1e-9), String(deg));
  assert.equal(viewConeDeg({ position: [0, 0, 2] }, def), null);
});

// ── transition math ──────────────────────────────────────────────────────────────────────

const INFO = { physicalHeight: 0.2, nominalDistance: 0.6 };
const camRig = (pos, q, d, htan, ipd = 1, m2v = 1) => ({ type: 'camera', pose: { position: pos, orientation: q }, invConvergence: 1 / d, halfTanVfov: htan, m2v, ipdFactor: ipd, parallaxFactor: 1 });
const dispRig = (pos, q, vH, ipd = 1, persp = 1) => ({ type: 'display', pose: { position: pos, orientation: q }, virtualDisplayHeight: vH, perspectiveFactor: persp, ipdFactor: ipd, parallaxFactor: 1 });
const rigClose = (a, b, eps = 1e-9) => {
  if (a.type !== b.type) return false;
  if (!closeArr(a.pose.position, b.pose.position, eps)) return false;
  if (quatAngleDeg(a.pose.orientation, b.pose.orientation) > 1e-5) return false;
  const keys = a.type === 'camera' ? ['invConvergence', 'halfTanVfov', 'm2v', 'ipdFactor', 'parallaxFactor'] : ['virtualDisplayHeight', 'perspectiveFactor', 'ipdFactor', 'parallaxFactor'];
  return keys.every((k) => close(a[k] ?? 1, b[k] ?? 1, eps * Math.max(1, Math.abs(b[k] ?? 1))));
};
/** The eye-separation factor a camera rig renders with (m2v multiplies the eye as ipd does). */
const eyeIpd = (c) => c.ipdFactor * (c.m2v ?? 1);

test('converters (dxr_view_rig_display_to_camera / _camera_to_display): exact, and round trips are identities', () => {
  const d = dispRig([0.1, -0.2, 0.3], quatFromEulerZXY(25, -10, 3), 0.5, 0.8, 1.2);
  const c = rigDisplayToCamera(d, INFO);
  // the camera sits es·N in front of the display plane, looking at it; FOV = physical / persp
  const es = (1.2 * 0.5) / 0.2;
  const ahead = rotate(d.pose.orientation, [0, 0, es * 0.6]);
  assert.ok(closeArr(c.pose.position, d.pose.position.map((v, i) => v + ahead[i]), 1e-12));
  assert.ok(close(c.halfTanVfov, 0.2 / (2 * 0.6) / 1.2, 1e-12));
  assert.ok(close(1 / c.invConvergence, es * 0.6, 1e-12) && close(c.ipdFactor, 0.8 * es, 1e-12) && c.m2v === 1);
  assert.ok(rigClose(rigCameraToDisplay(c, INFO), d, 1e-9), 'display → camera → display');
  // camera → display → camera, at ANY convergence (not just the display-compatible one)
  for (const dist of [0.3, 1.7, 40]) {
    const c0 = camRig([1, 2, 3], quatFromEulerZXY(-60, 15, 0), dist, Math.tan(0.35), 0.7);
    assert.ok(rigClose(rigDisplayToCamera(rigCameraToDisplay(c0, INFO), INFO), c0, 1e-9), `camera round trip at ${dist}`);
  }
  assert.ok(rigClose(rigAs(c, 'camera', INFO), c) && rigAs(c, 'camera', INFO) !== c, 'own type: a copy');
});

test('rigTransition across rig types: t = 0 is `from` CONVERTED (renders identically), t = 1 is `to` EXACTLY, in `to`\'s type', () => {
  const disp = dispRig([0, 0, 0], quatFromEulerZXY(10, 0, 0), 0.4, 0.9);
  const cam = camRig([0.4, 0.1, 1.2], quatFromEulerZXY(-30, 5, 0), 1.6, Math.tan(0.3), 0.6);
  for (const [from, to] of [[disp, cam], [cam, disp]]) {
    const r0 = rigTransition(from, to, 0, INFO);
    const r1 = rigTransition(from, to, 1, INFO);
    assert.equal(r0.type, to.type);
    assert.ok(rigClose(r0, rigAs(from, to.type, INFO), 1e-12), 't = 0: the exact conversion of from');
    assert.ok(rigClose(rigAs(r0, from.type, INFO), from, 1e-9), 'and it converts back to from: no disturbance at the start');
    assert.deepEqual(r1, rigAs(to, to.type, INFO));
    assert.ok(rigClose(r1, to, 0));
  }
  // same type: t = 0 is from itself
  const c2 = camRig([1, 2, 3], quatFromEulerZXY(30, 0, 0), 5, 0.3, 0.6);
  assert.ok(rigClose(rigTransition(cam, c2, 0, INFO), cam, 1e-12));
});

test('rigTransition: convergence moves in DIOPTERS, FOV in angle, vH log-linear (dxr\'s parameter spaces)', () => {
  const a = camRig([0, 0, 0], [0, 0, 0, 1], 1, Math.tan(0.2));
  const b = camRig([0, 0, 0], [0, 0, 0, 1], 4, Math.tan(0.6));
  const m = rigTransition(a, b, 0.5, INFO);
  assert.ok(close(1 / m.invConvergence, 1 / ((1 + 0.25) / 2)), 'harmonic mean of 1 m and 4 m = 1.6 m, not 2.5 m');
  assert.ok(close(Math.atan(m.halfTanVfov), 0.4, 1e-12));
  assert.ok(close(htanLerp(Math.tan(0.2), Math.tan(0.6), 0.5), Math.tan(0.4), 1e-12));
  const d = rigTransition(dispRig([0, 0, 0], [0, 0, 0, 1], 0.1), dispRig([0, 0, 0], [0, 0, 0, 1], 0.4), 0.5, INFO);
  assert.ok(close(d.virtualDisplayHeight, 0.2, 1e-12));
  assert.ok(close(logLerp(-1, 1, 0.5), 0), 'non-positive: linear');
});

test('mid-flight continuity: a display → camera flight (a 160° turn, a 3× zoom) never jumps between frames', () => {
  const from = dispRig([0, 0, 0], quatFromEulerZXY(0, 0, 0), 0.6, 1);
  const to = camRig([0.5, 0.2, -1], quatFromEulerZXY(160, 10, 0), 0.6, Math.tan(0.4), 0.5);
  const N = 400;
  let prev = rigAs(rigTransition(from, to, 0, INFO), 'camera', INFO);
  for (let i = 1; i <= N; i++) {
    const r = rigAs(rigTransition(from, to, smoothstep(i / N), INFO), 'camera', INFO);
    const dp = Math.hypot(...r.pose.position.map((v, k) => v - prev.pose.position[k]));
    assert.ok(dp < 0.02, `position step ${dp} at ${i}`);
    assert.ok(quatAngleDeg(r.pose.orientation, prev.pose.orientation) < 1.5, `turn step at ${i}`);
    assert.ok(Math.abs(r.invConvergence - prev.invConvergence) < 0.02 && Math.abs(Math.atan(r.halfTanVfov) - Math.atan(prev.halfTanVfov)) < 0.01);
    assert.ok(Math.abs(eyeIpd(r) - eyeIpd(prev)) < 0.05, `eye step at ${i}`);
    prev = r;
  }
});

test('an overtaken flight restarts from EXACTLY where it was (no snap to the old target), across rig types too', () => {
  const A = dispRig([0, 0, 0], [0, 0, 0, 1], 0.5, 1);
  const B = camRig([0.3, 0, 1], quatFromEulerZXY(-40, 0, 0), 1.2, Math.tan(0.3), 0.7);
  const C = dispRig([-0.5, 0.1, 0.2], quatFromEulerZXY(70, -10, 0), 0.25, 0.8);
  for (const s of [0.1, 0.37, 0.8]) {
    const X = rigTransition(A, B, s, INFO); // where the first flight was when overtaken
    for (const target of [C, B, A]) {
      const r0 = rigTransition(X, target, 0, INFO);
      assert.ok(rigClose(rigAs(r0, X.type, INFO), X, 1e-9), `restart at s=${s} towards a ${target.type} rig`);
      // and the first step of the new flight is small
      const r1 = rigAs(rigTransition(X, target, smoothstep(1 / 200), INFO), 'camera', INFO);
      const x = rigAs(X, 'camera', INFO);
      assert.ok(Math.hypot(...r1.pose.position.map((v, k) => v - x.pose.position[k])) < 0.01);
    }
  }
});

test("move size, duration and dip are native's (GsViewMoveSize / GsViewTransition::Prime)", () => {
  const home = camRig([0, 0, 0], [0, 0, 0, 1], 1.48, Math.tan(0.45));
  // native's photo test file: 8° to the left about the same focus — under one hop unit (20°)
  const left = camRig([0.2055, 0, 0.0144], quatFromEulerZXY(-8, 0, 0), 1.48, Math.tan(0.45));
  const small = rigMoveSize(home, left, INFO);
  assert.ok(small > 0.3 && small < 0.5, String(small));
  assert.equal(rigMoveSize(home, home, INFO), 0);
  // the turn: 20° is one unit, 160° eight (unbounded)
  assert.ok(close(rigMoveSize(home, camRig([0, 0, 0], quatFromEulerZXY(20, 0, 0), 1.48, Math.tan(0.45)), INFO), 1, 1e-9));
  assert.ok(close(rigMoveSize(home, camRig([0, 0, 0], quatFromEulerZXY(160, 0, 0), 1.48, Math.tan(0.45)), INFO), 8, 1e-9));
  // the travel: half the scene scale (√(d_a·d_b) for camera rigs) is one unit
  assert.ok(close(rigMoveSize(home, camRig([0.74, 0, 0], [0, 0, 0, 1], 1.48, Math.tan(0.45)), INFO), 1, 1e-9));
  // the size: one doubling of the convergence distance (or the FOV / the display height) is one unit
  assert.ok(close(rigMoveSize(home, camRig([0, 0, 0], [0, 0, 0, 1], 1.48 * 4, Math.tan(0.45)), INFO), 2, 1e-9));
  assert.ok(close(rigMoveSize(dispRig([0, 0, 0], [0, 0, 0, 1], 0.4), dispRig([0, 0, 0], [0, 0, 0, 1], 0.8), INFO), 1, 1e-9));
  // a display rig's scene scale is √(vH_a·vH_b): a travel of half of it is one unit
  assert.ok(close(rigMoveSize(dispRig([0, 0, 0], [0, 0, 0, 1], 0.4), dispRig([0.2, 0, 0], [0, 0, 0, 1], 0.4), INFO), 1, 1e-9));
  assert.ok(close(rigMoveSize(dispRig([0, 0, 0], [0, 0, 0, 1], 0.2), dispRig([1.2, 0, 0], [0, 0, 0, 1], 1.8), INFO), 2 * 1.2 / 0.6, 1e-9));
  // a camera rig's FOV alone: one doubling of tan(vfov/2) is one unit
  assert.ok(close(rigMoveSize(home, camRig([0, 0, 0], [0, 0, 0, 1], 1.48, 2 * Math.tan(0.45)), INFO), 1, 1e-9));
  // measured in the TARGET's rig type (from converted)
  assert.ok(Number.isFinite(rigMoveSize(home, dispRig([0, 0, 0], [0, 0, 0, 1], 0.4), INFO)));
  // duration: 0.8 s to size 1, +0.3 s per unit, at most 2.0 s
  assert.equal(moveDurationMs(0), VIEW_MOVE_MS);
  assert.equal(moveDurationMs(small), VIEW_MOVE_MS);
  assert.equal(moveDurationMs(1), 800);
  assert.ok(close(moveDurationMs(3), 1400, 1e-9));
  assert.equal(moveDurationMs(5), VIEW_MOVE_MAX_MS);
  assert.equal(moveDurationMs(8), 2000, 'capped');
  // dip: 40 % at a hop, 15 % from size 4, linear between; shallower below a hop, none at size 0
  assert.equal(moveIpdDip(1), VIEW_HOP_IPD_DIP);
  assert.ok(close(moveIpdDip(4), VIEW_BIG_MOVE_IPD_DIP, 1e-12));
  assert.ok(close(moveIpdDip(9), VIEW_BIG_MOVE_IPD_DIP, 1e-12));
  assert.ok(close(moveIpdDip(2.5), (0.4 + 0.15) / 2, 1e-12));
  assert.equal(moveIpdDip(0), 1);
  assert.ok(close(moveIpdDip(0.5), 0.7, 1e-12));
});

test('moveIpdScale: from the start spread down to the dip at mid-flight, back up to 1 (native IpdScaleAt)', () => {
  assert.equal(moveIpdScale(0, 1, 0.4), 1);
  assert.ok(close(moveIpdScale(0.5, 1, 0.4), 0.4, 1e-12));
  assert.equal(moveIpdScale(1, 1, 0.4), 1);
  // a retarget starts from the spread in force, no jump
  assert.ok(close(moveIpdScale(0, 0.55, 0.15), 0.55, 1e-12));
  assert.ok(close(moveIpdScale(0.5, 0.55, 0.15), 0.15, 1e-12));
  assert.ok(1 - moveIpdScale(0.001, 1, 0.4) < 1e-4, 'flat at the start');
  // smoothstep on each half: a quarter of the way it is half way down (and three quarters, half way up)
  assert.ok(close(moveIpdScale(0.25, 1, 0.4), 0.7, 1e-12));
  assert.ok(close(moveIpdScale(0.75, 1, 0.4), 0.7, 1e-12));
  assert.ok(close(moveIpdScale(0.6, 1, 0.4), 0.4 + 0.6 * 0.104, 1e-12));
  for (let u = 0; u <= 1; u += 0.05) assert.ok(moveIpdScale(u, 1, 0.4) >= 0.4 - 1e-12 && moveIpdScale(u, 1, 0.4) <= 1);
});

test('rigIsFlyable: finite numbers and positive sizes only', () => {
  assert.ok(rigIsFlyable(camRig([0, 0, 0], [0, 0, 0, 1], 2, 0.4)));
  assert.ok(rigIsFlyable(dispRig([0, 0, 0], [0, 0, 0, 1], 0.4)));
  assert.equal(rigIsFlyable({ ...camRig([0, 0, 0], [0, 0, 0, 1], 2, 0.4), invConvergence: 0 }), false, 'convergence at infinity has no focus to swing about (native places it at once too)');
  assert.equal(rigIsFlyable(camRig([NaN, 0, 0], [0, 0, 0, 1], 2, 0.4)), false);
  assert.equal(rigIsFlyable(dispRig([0, 0, 0], [0, 0, 0, 1], 0)), false);
  assert.equal(rigIsFlyable(null), false);
});

test('quatSlerp takes the SHORT way (q and −q are one rotation) and stays unit length', () => {
  const a = [0, 0, 0, 1];
  const b = quatFromEulerZXY(40, 0, 0);
  const negB = b.map((v) => -v);
  const m1 = quatSlerp(a, b, 0.5);
  const m2 = quatSlerp(a, negB, 0.5);
  assert.ok(close(quatAngleDeg(a, m1), 20, 1e-9));
  assert.ok(close(quatAngleDeg(a, m2), 20, 1e-9), 'through −b: still the 20° midpoint, not the 160° one');
  assert.ok(close(Math.hypot(...m2), 1, 1e-12));
  assert.ok(close(quatAngleDeg(a, quatSlerp(a, b, 0.25)), 10, 1e-9), 'constant angular speed');
});

test('smoothstep / htanLerp / logLerp', () => {
  assert.equal(smoothstep(0), 0);
  assert.equal(smoothstep(1), 1);
  assert.equal(smoothstep(0.5), 0.5);
});

test('display views: the orbit takes the rest\'s ABSOLUTE heading (roll dropped); zoom from the rest-to-pivot distances', () => {
  const FLIP = [1, 0, 0, 0];
  const qmulT = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const ident = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
  const h0 = displayViewHeading(ident);
  assert.ok(close(h0.yaw, 0, 1e-9) && close(h0.pitch, 0, 1e-9), 'an identity rest is unturned');
  // the camera the view names ends up looking down the display's −z
  for (const rot of [quatFromEulerZXY(25, 0, 0), quatFromEulerZXY(-40, 12, 0), [0.044931, 0.951261, 0.25488, -0.167692]]) {
    const n = Math.hypot(...rot);
    const rest = { position: [3, 1, 2], rotation: rot.map((v) => v / n) };
    const h = displayViewHeading(rest);
    const camContent = qmulT(qmulT(FLIP, rest.rotation), FLIP); // capturePose's rotation under flipY
    const fwd = rotate(camContent, [0, 0, -1]);
    const looked = rotate(quatFromEulerZXY(h.yaw, h.pitch, 0), fwd);
    assert.ok(closeArr(looked, [0, 0, -1], 1e-9), `${looked}`);
  }
  // roll in the rest does not change the heading
  const base = quatFromEulerZXY(30, 0, 0);
  const rolled = qmulT(base, [0, 0, Math.sin(0.3), Math.cos(0.3)]); // roll about the camera's own z
  const a = displayViewHeading({ position: [0, 0, 0], rotation: base });
  const b = displayViewHeading({ position: [0, 0, 0], rotation: rolled });
  assert.ok(close(a.yaw, b.yaw, 1e-9) && close(a.pitch, b.pitch, 1e-9));
  // size: the virtual eye stands at rest — vH = |focus.point| · H / N, so es·N = |focus.point|
  assert.equal(viewRestDistance({ focus: { point: [0, 3, 4] } }), 5);
  assert.equal(viewRestDistance({ focus: null }), null);
  const vH = displayViewHeight(70, INFO);
  assert.ok(close(vH, (70 * 0.2) / 0.6, 1e-12));
  const cam = rigDisplayToCamera(dispRig([0, 0, 0], [0, 0, 0, 1], vH), INFO);
  assert.ok(close(1 / cam.invConvergence, 70, 1e-9), 'the equivalent camera sits 70 from the pivot');
  for (const [y, p, r] of [[30, 0, 0], [-45, 20, 0], [10, -15, 5], [170, 30, -20]]) {
    const e = eulerZXYFromQuat(quatFromEulerZXY(y, p, r));
    assert.ok(close(e.yaw, y, 1e-9) && close(e.pitch, p, 1e-9) && close(e.roll, r, 1e-9), JSON.stringify(e));
  }
});

test('keys: PageDown/] next, PageUp/[ previous, Home default; never with a modifier (no chords)', () => {
  assert.equal(viewKeyAction({ key: 'PageDown' }), 'next');
  assert.equal(viewKeyAction({ key: ']' }), 'next');
  assert.equal(viewKeyAction({ key: 'PageUp' }), 'prev');
  assert.equal(viewKeyAction({ key: '[' }), 'prev');
  assert.equal(viewKeyAction({ key: 'Home' }), 'home');
  assert.equal(viewKeyAction({ key: 'ArrowRight' }), null, 'arrows stay the orbit / page’s');
  assert.equal(viewKeyAction({ key: 'PageDown', ctrlKey: true }), null);
  assert.equal(viewKeyAction({ key: ']', metaKey: true }), null);
});

// ── the path: about the focus ────────────────────────────────────────────────────────────

const PATH_INFO = { physicalHeight: 0.2, nominalDistance: 0.5 };
const RAD = Math.PI / 180;
const ypr = (y, p, r = 0) => {
  const q = qmul([0, Math.sin((y * RAD) / 2), 0, Math.cos((y * RAD) / 2)], [Math.sin((p * RAD) / 2), 0, 0, Math.cos((p * RAD) / 2)]);
  return qmul(q, [0, 0, Math.sin((r * RAD) / 2), Math.cos((r * RAD) / 2)]);
};
const D = (y, p, vH, c = [0, 0, 0]) => dispRig(c, ypr(y, p), vH);
const C = (y, p, eye, invd, htan, ipd = 1, roll = 0) => camRig(eye, ypr(y, p, roll), 1 / invd, htan, ipd);

// The native viewer's vectors (gs_viewpoints_test.cpp TestPathVectors), so both viewers move alike.
// V7's rotation is the exact one (half of a 30 degree roll). V5 gets a wider tolerance: native's
// single precision loses the pitch's last digits that close to straight down.
const VECTORS = [
  ['V1 display swing', D(0, -20, 1), D(90, -35, 2, [1, 0.5, -2]), 0.5, [2.717527, 1.882528, 1.217527], [-0.219593, 0.371717, 0.090958, 0.897403], 3.535534, 1.414214, 1],
  ['V2 display to camera', D(0, -10, 1), C(60, -25, [3, -1, 2], 0.4, 0.3, 2), 0.5, [1.711039, -0.276508, 2.498415], [-0.14694, 0.255807, 0.039372, 0.954684], 2.5, 0.249413, 3.5],
  ['V3 near 180 (+179)', D(0, -15, 1), D(179, -15, 1), 0.5, [2.414723, 0.647048, 0.021073], [-0.092698, 0.697992, 0.091892, 0.70411], 2.5, 1, 1],
  ['V4 near 180 (+181)', D(0, -15, 1), D(181, -15, 1), 0.5, [-2.414723, 0.647048, 0.021073], [-0.092698, -0.697992, -0.091892, 0.70411], 2.5, 1, 1],
  ['V5 from straight down', C(30, -89.9, [0, 5, 0], 0.2, 0.3), C(-60, -30, [4, 2, 4], 0.25, 0.4), 0.25, [1.90724, 4.566064, 1.780347], [-0.606965, 0.051926, 0.039796, 0.792031], 4.728708, 0.324433, 1],
  ['V6 across 180', D(170, -10, 1), D(-170, -10, 1), 0.5, [0, 0.43412, -2.46202], [0, -0.996195, -0.087156, 0], 2.5, 1, 1],
  ['V7 roll', C(0, -10, [0, 1, 4], 0.25, 0.3), C(40, -10, [2, 1, 3], 0.25, 0.3, 1, 30), 0.5, [1.081252, 1, 3.723238], ypr(20, -10, 15), 4, 0.3, 1],
  ['V8 across 180 back', D(-170, -10, 1), D(170, -10, 1), 0.25, [-0.214579, 0.43412, -2.452651], [-0.003802, -0.995247, -0.087073, 0.043453], 2.5, 1, 1],
  ['V9 same focus, opposite sides (display)', D(0, -20, 1), D(180, -20, 1), 0.5, [2.349232, 0.855051, 0], [-0.122788, 0.696364, 0.122788, 0.696364], 2.5, 1, 1],
  ['V10 same focus, opposite sides (camera)', C(0, 0, [0, 0, 4], 0.25, 0.3), C(180, 0, [0, 0, -6], 1 / 6, 0.3), 0.5, [4.89898, 0, 0], [0, 0.707107, 0, 0.707107], 4.89898, 0.3, 1],
];
for (const [name, from, to, t, eye, q, dist, fov, ipd] of VECTORS) {
  test(`rigPath: native vector ${name}`, () => {
    const r = rigPath(from, to, t, PATH_INFO);
    const f = rigFocusFrame(r, PATH_INFO);
    const eps = name.startsWith('V5') ? 4e-4 : 2e-6;
    const back = rotate(f.q, [0, 0, f.dist]);
    const gotEye = f.focus.map((v, i) => v + back[i]);
    assert.ok(closeArr(gotEye, eye, eps), `eye ${gotEye}`);
    const sign = Math.sign(f.q.reduce((s, v, i) => s + v * q[i], 0));
    assert.ok(closeArr(f.q.map((v) => v * sign), q, eps), `q ${f.q}`);
    assert.ok(close(f.dist, dist, 2e-6), `D ${f.dist}`);
    assert.ok(close(r.type === 'display' ? r.virtualDisplayHeight : r.halfTanVfov, fov, 2e-6));
    assert.ok(close(r.ipdFactor, ipd, 2e-6), `ipd ${r.ipdFactor}`);
  });
}

test('rigPath: ends are exact, the eye keeps its distance from a shared focus, and no frame jumps', () => {
  const from = D(0, -20, 1);
  for (const to of [D(180, -35, 2), C(120, -10, [3, 1, -2], 0.4, 0.3)]) {
    assert.deepEqual(rigPath(from, to, 1, PATH_INFO), rigTransition(from, to, 1, PATH_INFO));
    assert.deepEqual(rigPath(from, to, 0, PATH_INFO), rigTransition(from, to, 0, PATH_INFO));
    let prev = rigFocusFrame(rigPath(from, to, 0, PATH_INFO), PATH_INFO);
    for (let i = 1; i <= 400; i++) {
      const f = rigFocusFrame(rigPath(from, to, i / 400, PATH_INFO), PATH_INFO);
      assert.ok(quatAngleDeg(prev.q, f.q) < 1, `turn at ${i}`);
      assert.ok(f.focus.every((v, k) => Math.abs(v - prev.focus[k]) < 0.05), `focus at ${i}`);
      prev = f;
    }
  }
  for (let i = 0; i <= 20; i++) {
    const f = rigFocusFrame(rigPath(D(0, -20, 1), D(180, -20, 1), i / 20, PATH_INFO), PATH_INFO);
    assert.ok(close(f.dist, 2.5, 1e-9) && closeArr(f.focus, [0, 0, 0]), 'an orbit, never through the subject');
  }
});

test('rigPath: a newer move starts where the overtaken one is, display to camera included', () => {
  const mid = rigPath(D(0, -20, 1), C(120, -10, [3, 1, -2], 0.4, 0.3), 0.37, PATH_INFO);
  const next = rigPath(mid, D(-80, -30, 2, [1, 0, 0]), 1e-9, PATH_INFO);
  assert.ok(rigClose(next, rigPath(mid, D(-80, -30, 2, [1, 0, 0]), 0, PATH_INFO), 1e-6));
});
