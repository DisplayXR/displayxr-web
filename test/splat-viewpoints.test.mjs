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
//   4. The move's endpoints are exact, its slerp takes the short way, its convergence moves in
//      diopters and its stereo dip has the documented shape.

import test from 'node:test';
import assert from 'node:assert/strict';

import { sogCameraFromMeta, sogViewsFromMeta } from '../js/inline3d-sog.js';
import { resolveRig, aheadOfRest } from '../js/inline3d-splat-rig.js';
import {
  buildViewList,
  publicViews,
  viewRigType,
  viewBlockFor,
  viewConeDeg,
  pickTransition,
  viewLabel,
  quatSlerp,
  quatAngleDeg,
  rigTransition,
  cameraFlightState,
  cameraFlightAt,
  ipdDip,
  smoothstep,
  htanLerp,
  logLerp,
  eulerZXYFromQuat,
  quatFromEulerZXY,
  displayViewQuat,
  VIEW_MOVE_IPD_FLOOR,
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
  assert.equal(views[1].transition, 'move');
  assert.equal(views[1].thumbnail, 'views/fountain.webp');
  assert.equal(views[1].block.intrinsics, null, 'absent intrinsics stay absent (inherited at resolve time)');
  assert.equal(views[2].block.rig, 'display');
  assert.equal(views[2].block.dxr.ipdFactor, 0.8);
  assert.equal(views[2].transition, 'fade');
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

test('advisory fields: an unknown transition or a non-string thumbnail is ignored with a warning, the view kept', () => {
  const meta = extras({ camera: CAMERA, views: [{ ...FOUNTAIN, transition: 'zoom', thumbnail: 42 }] });
  const { value, got } = warnings(() => sogViewsFromMeta(meta));
  assert.equal(value.length, 1);
  assert.equal(value[0].transition, null);
  assert.equal(value[0].thumbnail, null);
  assert.equal(got.length, 2);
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

test('buildViewList: the ref entry is the default; with none, the opening view is put first as "Default"', () => {
  const cam = sogCameraFromMeta(extras({ camera: CAMERA }));
  const parsed = sogViewsFromMeta(extras({ camera: CAMERA, views: [FOUNTAIN, { id: 'home', name: 'Home', ref: 'camera' }, DOOR] }));
  const list = buildViewList(parsed, { callerRig: 'auto', camera: cam });
  assert.deepEqual(list.map((v) => [v.id, v.isDefault, v.rig]), [['fountain', false, 'camera'], ['home', true, 'camera'], ['door', false, 'display']]);
  const noRef = buildViewList(sogViewsFromMeta(extras({ views: [{ ...DOOR, id: 'default' }] })), { callerRig: 'auto', camera: null });
  assert.deepEqual(noRef.map((v) => [v.id, v.name, v.isDefault, v.rig]), [['_default', 'Default', true, 'display'], ['default', 'Doorway', false, 'display']]);
  // under addSplat({ rig: 'display' }) the camera block was never read: the default is a display view
  const forced = buildViewList(parsed, { callerRig: 'display', camera: null });
  assert.ok(forced.every((v) => v.rig === 'display'));
  const pub = publicViews(list);
  assert.ok(Object.isFrozen(pub) && Object.isFrozen(pub[0]));
  assert.deepEqual(Object.keys(pub[0]).sort(), ['id', 'isDefault', 'name', 'rig', 'thumbnail', 'transition']);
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
  assert.ok(closeArr(block.focus.point, aheadOfRest(FOUNTAIN.rest, def.convergence)));
  // and the waterfall needs no cloud for it: lens + trusted focus answer everything
  const r = resolveRig({ camera: block, opts: {}, cloud: null });
  assert.equal(r.intrinsicsSource, 'block');
  assert.equal(r.focusSource, 'block');
  assert.ok(close(r.convergence, def.convergence, 2e-3), 'same distance, straight ahead of the view (the fixture quaternion is not quite unit)');
  // a view that states its own lens / focus keeps them
  const own = viewBlockFor({ block: { ...v.block, intrinsics: { fx: 1, fy: 1, cx: 0.5, cy: 0.5, width: 1, height: 1 }, focus: { point: [1, 2, 3] } } }, def);
  assert.equal(own.inheritedLens || own.inheritedFocus, false);
  assert.deepEqual(own.block.focus.point, [1, 2, 3]);
});

test('viewConeDeg: the angle at the capture pivot between the view camera and the capture camera', () => {
  const def = { focus: [0, 0, 2], rest: { position: [0, 0, 0] } };
  assert.ok(close(viewConeDeg({ position: [0, 0, 0] }, def), 0));
  const deg = viewConeDeg({ position: [2 * Math.tan((20 * Math.PI) / 180), 0, 0] }, def);
  assert.ok(close(deg, 20, 1e-9), String(deg));
  assert.equal(viewConeDeg({ position: [0, 0, 2] }, def), null);
});

test('pickTransition: auto = short hop on the same rig → move, else fade; advisory honoured; move across rigs → fade + warn', () => {
  assert.equal(pickTransition({ requested: 'auto', fromRig: 'camera', toRig: 'camera', angleDeg: 10 }).transition, 'move');
  assert.equal(pickTransition({ requested: 'auto', fromRig: 'camera', toRig: 'camera', angleDeg: 25 }).transition, 'fade');
  assert.equal(pickTransition({ requested: 'auto', fromRig: 'camera', toRig: 'display', angleDeg: 0 }).transition, 'fade');
  assert.equal(pickTransition({ requested: 'auto', advisory: 'cut', fromRig: 'camera', toRig: 'camera', angleDeg: 5 }).transition, 'cut');
  assert.equal(pickTransition({ requested: 'cut', advisory: 'move', fromRig: 'camera', toRig: 'camera', angleDeg: 5 }).transition, 'cut');
  const x = pickTransition({ requested: 'move', fromRig: 'display', toRig: 'camera', angleDeg: 5 });
  assert.equal(x.transition, 'fade');
  assert.ok(x.warn);
});

// ── transition math ──────────────────────────────────────────────────────────────────────

const camRig = (pos, q, d, htan, ipd = 1) => ({ type: 'camera', pose: { position: pos, orientation: q }, invConvergence: 1 / d, halfTanVfov: htan, m2v: 1, ipdFactor: ipd, parallaxFactor: 1 });

test('rigTransition: endpoints exact (t = 0 is from, t = 1 is to), mixed types refused', () => {
  const a = camRig([0, 0, 0], [0, 0, 0, 1], 2, 0.5, 1);
  const b = camRig([1, 2, 3], quatFromEulerZXY(30, 0, 0), 5, 0.3, 0.6);
  const r0 = rigTransition(a, b, 0);
  const r1 = rigTransition(a, b, 1);
  assert.ok(closeArr(r0.pose.position, a.pose.position) && closeArr(r0.pose.orientation, a.pose.orientation));
  assert.ok(close(r0.invConvergence, a.invConvergence) && close(r0.halfTanVfov, a.halfTanVfov, 1e-12));
  assert.deepEqual(r1, b);
  assert.throws(() => rigTransition(a, { ...b, type: 'display' }, 0.5));
});

test('rigTransition: convergence moves in DIOPTERS, FOV in angle, vH log-linear', () => {
  const a = camRig([0, 0, 0], [0, 0, 0, 1], 1, Math.tan(0.2));
  const b = camRig([0, 0, 0], [0, 0, 0, 1], 4, Math.tan(0.6));
  const m = rigTransition(a, b, 0.5);
  assert.ok(close(1 / m.invConvergence, 1 / ((1 + 0.25) / 2)), 'harmonic mean of 1 m and 4 m = 1.6 m, not 2.5 m');
  assert.ok(close(Math.atan(m.halfTanVfov), 0.4, 1e-12));
  assert.ok(close(htanLerp(Math.tan(0.2), Math.tan(0.6), 0.5), Math.tan(0.4), 1e-12));
  const d = rigTransition(
    { type: 'display', pose: { position: [0, 0, 0], orientation: [0, 0, 0, 1] }, virtualDisplayHeight: 0.1, perspectiveFactor: 1, ipdFactor: 1, parallaxFactor: 1 },
    { type: 'display', pose: { position: [0, 0, 0], orientation: [0, 0, 0, 1] }, virtualDisplayHeight: 0.4, perspectiveFactor: 1, ipdFactor: 1, parallaxFactor: 1 },
    0.5,
  );
  assert.ok(close(d.virtualDisplayHeight, 0.2, 1e-12));
  assert.ok(close(logLerp(-1, 1, 0.5), 0), 'non-positive: linear');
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

test('ipdDip: 1 at both ends, the floor at the middle, symmetric, zero slope at the ends', () => {
  assert.equal(ipdDip(0), 1);
  assert.ok(close(ipdDip(1), 1, 1e-12));
  assert.ok(close(ipdDip(0.5), VIEW_MOVE_IPD_FLOOR, 1e-12));
  assert.ok(close(ipdDip(0.2), ipdDip(0.8), 1e-12));
  assert.ok(1 - ipdDip(0.001) < 1e-4, 'flat at the start');
  for (let u = 0; u <= 1; u += 0.05) assert.ok(ipdDip(u) >= VIEW_MOVE_IPD_FLOOR - 1e-12 && ipdDip(u) <= 1);
  assert.equal(smoothstep(0), 0);
  assert.equal(smoothstep(1), 1);
  assert.equal(smoothstep(0.5), 0.5);
});

test('cameraFlightAt: s = 0 is the from view, s = 1 the to view exactly; the focus keeps its off-axis direction', () => {
  const r = (pos, rot, focus, K) => ({ rest: { position: pos, rotation: rot }, focus, intrinsics: K, convergence: 0, ipdFactor: 1, parallaxFactor: 1 });
  const K1 = { fx: 1000, fy: 1000, cx: 500, cy: 400, width: 1000, height: 800 };
  const K2 = { fx: 1500, fy: 1500, cx: 960, cy: 540, width: 1920, height: 1080 };
  const A = r([0, 0, 0], [0, 0, 0, 1], [0.2, -0.1, 2], K1);
  const B = r([0.3, 0, 0.2], quatFromEulerZXY(-10, 0, 0), [0, 0.15, 1.6], K2);
  const a = cameraFlightState(A);
  const b = cameraFlightState(B);
  const s0 = cameraFlightAt(a, b, 0);
  const s1 = cameraFlightAt(a, b, 1);
  assert.ok(closeArr(s0.focus, A.focus, 1e-9), s0.focus.join());
  assert.ok(closeArr(s0.rest.position, A.rest.position) && closeArr(s0.rest.rotation, A.rest.rotation));
  assert.ok(close(s0.intrinsics.fy / s0.intrinsics.height, K1.fy / K1.height, 1e-12));
  assert.ok(closeArr(s1.focus, B.focus, 1e-9));
  assert.deepEqual(s1.intrinsics, K2);
  assert.ok(closeArr(s1.rest.rotation, B.rest.rotation, 1e-12));
  // mid-way: convergence is the diopter mean of the two plane distances
  const m = cameraFlightAt(a, b, 0.5);
  assert.ok(close(m.convergence, 1 / ((a.rig.invConvergence + b.rig.invConvergence) / 2), 1e-12));
});

test('display views: the rest orientation becomes the orbit turn RELATIVE to the default view, and back to yaw/pitch/roll exactly', () => {
  const rest = (q) => ({ position: [0, 0, 0], rotation: q });
  // the default view (any rest) is unturned: today's display rig
  const q0 = quatFromEulerZXY(12, -5, 0);
  assert.ok(quatAngleDeg(displayViewQuat(rest(q0), rest(q0)), [0, 0, 0, 1]) < 1e-6);
  // a view turned 20° about the vertical from the default is a 20° orbit
  const q20 = displayViewQuat(rest([0, Math.sin((20 * Math.PI) / 360), 0, Math.cos((20 * Math.PI) / 360)]), rest([0, 0, 0, 1]));
  assert.ok(close(quatAngleDeg(q20, [0, 0, 0, 1]), 20, 1e-9));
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
