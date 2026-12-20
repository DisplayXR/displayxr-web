// The camera rig's near / far follow the SCENE (sceneDepthRange), so a scene uniformly scaled by k
// (a pair lifted at a large stereo baseline: the block's `metric.unit_scale`) draws exactly as the
// unscaled one — and every scene that fits the fixed planes keeps them, to the bit.
//
// Plain arithmetic plus the viewer against a stand-in engine: what matters is the near/far each
// camera path ends up with (mono capture camera, mono display camera, controls:'page', the located
// per-eye views with a finite and an infinite far), not pixels — the headless gate covers those.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  PlayCanvasSplatViewer,
  frustumFromProjection,
  clampProjectionDepth,
  applySceneDepth,
  captureProjection,
  perspectiveFov,
  perspectiveOffAxis,
  poseMatrix,
  resourceReach,
} from '../js/inline3d-splat-playcanvas.js';
import {
  MONO_NEAR,
  MONO_FAR,
  MONO_FOV,
  CAPTURE_FAR,
  SCENE_FAR_MARGIN,
  DEFAULT_SCENE_DEPTH,
  sceneDepthRange,
  boundReach,
  normalizeCameraPose,
} from '../js/inline3d-splat-shared.js';
import { sogCameraFromMeta } from '../js/inline3d-sog.js';
import { resolveRig, FOCUS_MIN_M, FOCUS_MAX_M, DEFAULT_FOCUS_M, focusUnitScale } from '../js/inline3d-splat-rig.js';
import { installDom, makeCanvas } from './stubs.mjs';

const K = 54.75; // a 43.8 m baseline over the lifter's 0.8 m
const LENS = { fx: 859.136, fy: 859.136, cx: 1024, cy: 682.5, width: 2048, height: 1365 };
const REST = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
const RIG = { rest: REST, intrinsics: LENS };
const bits = (a) => Array.from(a);
const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) <= eps, `${what} ${a} !~= ${b}`);

/** Clip-space of a view-space point (column-major P): [x/w, y/w, z/w]. */
function ndc(P, p) {
  const w = P[3] * p[0] + P[7] * p[1] + P[11] * p[2] + P[15];
  return [0, 1, 2].map((r) => (P[r] * p[0] + P[4 + r] * p[1] + P[8 + r] * p[2] + P[12 + r]) / w);
}

/** A viewer on a stand-in engine: the real _drawEntriesInner runs, and what it hands the engine is recorded. */
function standIn(opts = {}) {
  installDom();
  const canvas = makeCanvas(640, 360);
  const v = new PlayCanvasSplatViewer(canvas, { orbit: false, ...opts });
  const rec = { xr: [], views: [], ticks: 0 };
  const node = () => ({ setLocalPosition() {}, setLocalRotation() {} });
  v.pc = {
    RenderView: class {
      setView(proj) {
        rec.views.push(Array.from(proj));
      }
      setViewport() {}
    },
  };
  v.app = { tick: () => rec.ticks++, graphicsDevice: { scope: { resolve: () => ({ setValue() {} }) } }, destroy() {} };
  v.eye = { ...node(), camera: { camera: { xrViews: [], setXrProperties: (p) => rec.xr.push(p) } } };
  v._viewPath = 'renderview';
  v._views = [];
  v._afterTick = () => {};
  canvas.width = 1280;
  canvas.height = 360;
  return { v, rec, canvas };
}

/** Hand the viewer a located stereo pair, as the session frame does, and draw it. */
function locate(v, rec, P) {
  const views = [0, 1].map(() => ({ projectionMatrix: Float32Array.from(P), transform: { matrix: Float32Array.from(poseMatrix([0, 0, 0], [0, 0, 0, 1])) } }));
  v._cacheGood(views, [
    { x: 0, y: 0, width: 640, height: 360 },
    { x: 640, y: 0, width: 640, height: 360 },
  ]);
  rec.views.length = 0;
  rec.xr.length = 0;
  v._frustumKey = null;
  assert.equal(v._drawEntries(v._lastGood.entries, v._lastGood), true, 'drew');
  return { proj: v._lastGood.entries.map((e) => Float32Array.from(e.proj)), frustum: rec.xr.at(-1) };
}

const FINITE = Float32Array.from(perspectiveOffAxis(-0.06, 0.04, 0.03, -0.03, 0.05, 1000)); // a runtime view, finite far
const INFINITE = (() => {
  const P = Float32Array.from(FINITE);
  P[10] = -1;
  P[14] = -2 * 0.05;
  return P;
})();

// ── the range itself ────────────────────────────────────────────────────────────────────────

test('sceneDepthRange: every scene that fits the fixed planes gets them, as the same object', () => {
  const same = [
    undefined,
    {},
    { unitScale: null, reach: null },
    { unitScale: 1 },
    { unitScale: 0.5 }, // never shrinks
    { unitScale: 0 },
    { unitScale: -3 },
    { unitScale: NaN },
    { unitScale: Infinity },
    { unitScale: '54.75' },
    { reach: 239 }, // the street scene's scatter
    { reach: CAPTURE_FAR }, // exactly at the plane: still fits
    { reach: NaN },
    { reach: Infinity },
    { reach: -1 },
  ];
  for (const o of same) assert.equal(sceneDepthRange(o), DEFAULT_SCENE_DEPTH, JSON.stringify(o));
  assert.equal(DEFAULT_SCENE_DEPTH.near, MONO_NEAR);
  assert.equal(DEFAULT_SCENE_DEPTH.far, CAPTURE_FAR);
  assert.equal(DEFAULT_SCENE_DEPTH.scaled, false);
  assert.ok(Object.isFrozen(DEFAULT_SCENE_DEPTH));
});

test('sceneDepthRange: unit_scale k multiplies BOTH planes; a bound past the far plane raises far only', () => {
  const s = sceneDepthRange({ unitScale: K });
  assert.deepEqual(s, { near: MONO_NEAR * K, far: CAPTURE_FAR * K, k: K, reachFar: null, scaled: true });
  // the helicopter-class scene: focus ~690 m, sky ~5.5 km, scatter to ~12 km — all inside
  for (const z of [687, 5500, 12000, 13700]) assert.ok(z < s.far && z > s.near, `${z} m inside ${s.near}..${s.far}`);
  // the scaled scene's bound is the unscaled one × k: still inside k × 5000, so far is not moved again
  assert.equal(sceneDepthRange({ unitScale: K, reach: 250 * K }).far, CAPTURE_FAR * K);
  // no unit_scale, but the scene reaches past 5000 m: far follows the bound, near is left alone
  const r = sceneDepthRange({ reach: 12000 });
  assert.deepEqual(r, { near: MONO_NEAR, far: SCENE_FAR_MARGIN * 12000, k: 1, reachFar: SCENE_FAR_MARGIN * 12000, scaled: true });
  // both: a scaled scene with a stray bound past k × 5000
  const b = sceneDepthRange({ unitScale: 2, reach: 30000 });
  assert.deepEqual([b.near, b.far, b.k, b.reachFar], [MONO_NEAR * 2, 60000, 2, 60000]);
});

test('boundReach / resourceReach: centre distance + half diagonal, from the rest camera; null without a box', () => {
  assert.equal(boundReach([0, 0, 10], [3, 4, 0]), 15);
  assert.equal(boundReach({ x: 0, y: 0, z: 10 }, { x: 3, y: 4, z: 0 }, [0, 0, 4]), 11);
  assert.equal(boundReach(null, [1, 1, 1]), null);
  assert.equal(boundReach([0, 0, NaN], [1, 1, 1]), null);
  assert.equal(resourceReach(null, REST), null);
  assert.equal(resourceReach({}, REST), null);
  assert.equal(resourceReach({ aabb: { center: { x: 0, y: 0, z: 10 }, halfExtents: { x: 3, y: 4, z: 0 } } }, { position: [0, 0, 4] }), 11);
  const throwing = Object.defineProperty({}, 'aabb', { get() { throw new Error('released'); } });
  assert.equal(resourceReach(throwing, REST), null);
});

// ── the block ───────────────────────────────────────────────────────────────────────────────

const block = (extra = {}) => ({
  convention: 'opencv',
  rig: 'camera',
  rest: REST,
  intrinsics: LENS,
  focus: { point: [0, 0, 11.005], source: 'convergence' },
  dxr: { ipd_factor: 1, parallax_factor: 1 },
  ...extra,
});

test('the camera block: metric.unit_scale is read as unitScale; absent or unusable is null', () => {
  const wrap = (c) => ({ extras: { displayxr: { version: 1, camera: c } } });
  assert.equal(sogCameraFromMeta(wrap(block())).unitScale, null);
  assert.equal(sogCameraFromMeta({ camera: block() }).unitScale, null, 'a v2 top-level block');
  assert.equal(sogCameraFromMeta(wrap(block({ metric: { scale: 1, source: 'local-align' } }))).unitScale, null, 'a metric record without a unit_scale');
  assert.equal(sogCameraFromMeta(wrap(block({ metric: { unit_scale: K, work_baseline_m: 0.8 } }))).unitScale, K);
  for (const bad of [0, -2, 'big', null]) assert.equal(sogCameraFromMeta(wrap(block({ metric: { unit_scale: bad } }))).unitScale, null, String(bad));
  // the scaled file's own factors come through as they always did
  const c = sogCameraFromMeta(wrap(block({ metric: { unit_scale: K }, dxr: { ipd_factor: K, parallax_factor: K }, stereo: { baseline_m: 43.8 } })));
  assert.deepEqual(c.dxr, { ipdFactor: K, parallaxFactor: K });
  assert.deepEqual(c.stereo, { baseline_m: 43.8 });
});

// ── the focus band (the waterfall's fallbacks) ──────────────────────────────────────────────

/** A rest-space sample: `n` splats straight ahead at depth `z`. */
function cloudAt(z, n = 200) {
  const tx = new Float64Array(n);
  const ty = new Float64Array(n);
  const invz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    tx[i] = ((i % 20) - 9.5) * 0.01;
    ty[i] = (Math.floor(i / 20) - 4.5) * 0.01;
    invz[i] = 1 / (z * (1 + (i % 7) * 1e-3));
  }
  return { tx, ty, invz, n };
}

test('the derived focus: the 0.2–60 m band is unchanged without a unit_scale, and × k with one', () => {
  assert.equal(focusUnitScale(null), 1);
  assert.equal(focusUnitScale({ unitScale: 0.5 }), 1);
  assert.equal(focusUnitScale({ unitScale: K }), K);
  // No focus in the block and no lens: the median-disparity rung, clamped to the band.
  const noFocus = (extra) => ({ convention: 'opencv', rig: 'camera', rest: REST, intrinsics: null, focus: null, dxr: {}, unitScale: null, ...extra });
  const far = resolveRig({ camera: noFocus(), cloud: cloudAt(300) });
  assert.equal(far.focusSource, 'median-disparity');
  assert.equal(far.convergence, FOCUS_MAX_M, 'today: capped at 60 m');
  const inBand = resolveRig({ camera: noFocus(), cloud: cloudAt(12) });
  // the same scene × k, with the block saying so: the same focus × k (not 60 m)
  const scaled = resolveRig({ camera: noFocus({ unitScale: K }), cloud: cloudAt(12 * K) });
  near(scaled.convergence, inBand.convergence * K, 1e-9 * K, 'focus scales with the scene');
  assert.ok(scaled.convergence > FOCUS_MAX_M);
  assert.equal(resolveRig({ camera: noFocus({ unitScale: K }), cloud: cloudAt(300 * K) }).convergence, FOCUS_MAX_M * K);
  assert.equal(resolveRig({ camera: noFocus({ unitScale: K }), cloud: cloudAt(0.01 * K) }).convergence, FOCUS_MIN_M * K);
  // the nearest-clump rung (a lens, no focus) takes the same band
  const lensOnly = (extra) => noFocus({ intrinsics: LENS, ...extra });
  const c1 = resolveRig({ camera: lensOnly(), cloud: cloudAt(300) });
  assert.equal(c1.focusSource, 'nearest-clump');
  assert.equal(c1.convergence, FOCUS_MAX_M);
  const cK = resolveRig({ camera: lensOnly({ unitScale: K }), cloud: cloudAt(40 * K) });
  assert.equal(cK.focusSource, 'nearest-clump');
  assert.ok(cK.convergence > 39 * K && cK.convergence < 41 * K, `${cK.convergence}`);
  // nothing at all to go on: 2 m, × k
  assert.equal(resolveRig({ camera: noFocus() }).convergence, DEFAULT_FOCUS_M);
  assert.equal(resolveRig({ camera: noFocus({ unitScale: K }) }).convergence, DEFAULT_FOCUS_M * K);
});

// ── (a) today's scenes: identical near / far on every path ──────────────────────────────────

test('(a) mono capture camera: near 0.001 / far 5000 and the same projection, to the bit', () => {
  const { v } = standIn();
  v.setSceneDepth(sceneDepthRange({ unitScale: null, reach: 239 }));
  assert.equal(v.sceneDepth, DEFAULT_SCENE_DEPTH);
  v.useCaptureCamera(RIG);
  assert.equal(v.mono.near, MONO_NEAR);
  assert.equal(v.mono.far, CAPTURE_FAR);
  const want = captureProjection(LENS, 640 / 360, MONO_NEAR, CAPTURE_FAR, new Float64Array(16), 'height');
  assert.deepEqual(bits(v.mono.proj), bits(want));
  // setView's flight camera: the same lens
  v.useFlightCamera([0, 0, 1], [0, 0, 0, 1], LENS);
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR, CAPTURE_FAR]);
  assert.deepEqual(bits(v.mono.proj), bits(want));
  v.dispose();
});

test('(a) mono display camera: near 0.001 / far 1000, whatever the scene range (the fit scales the scene)', () => {
  const { v } = standIn();
  const want = perspectiveFov(MONO_FOV, 640 / 360, MONO_NEAR, MONO_FAR, new Float64Array(16));
  v._updateMonoProjection();
  assert.deepEqual(bits(v.mono.proj), bits(want));
  v.setSceneDepth(sceneDepthRange({ unitScale: K })); // a display-rig view of a scaled file
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR, MONO_FAR]);
  assert.deepEqual(bits(v.mono.proj), bits(want));
  assert.equal(v._viewDepth(), null, 'the display rig is not on the scene range');
  // camera rig and back: the display camera returns to its own planes
  v.useCaptureCamera(RIG);
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR * K, CAPTURE_FAR * K]);
  v.useDisplayCamera();
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR, MONO_FAR]);
  v._updateMonoProjection();
  assert.deepEqual(bits(v.mono.proj), bits(want));
  v.dispose();
});

test('(a) located per-eye views: the runtime projection is not touched (finite far, and infinite far → 5000)', () => {
  const { v, rec } = standIn();
  v.useCaptureCamera(RIG);
  const fin = locate(v, rec, FINITE);
  for (const p of fin.proj) assert.deepEqual(bits(p), bits(FINITE));
  assert.deepEqual(fin.frustum, { ...frustumFromProjection(FINITE), horizontalFov: false });
  const inf = locate(v, rec, INFINITE);
  for (const p of inf.proj) assert.deepEqual(bits(p), bits(INFINITE));
  assert.equal(inf.frustum.farClip, CAPTURE_FAR);
  assert.equal(inf.frustum.nearClip, frustumFromProjection(INFINITE).nearClip);
  for (const sent of rec.views) assert.deepEqual(sent, bits(INFINITE), 'what the engine draws through');
  v.dispose();
});

test("(a) controls:'page': the defaults (0.001 / 5000) and a page's own near/far, as before", () => {
  const { v, rec } = standIn({ pageCamera: true });
  const M = poseMatrix([0, 0, 0], [0, 0, 0, 1]);
  v.setSceneDepth(sceneDepthRange({ reach: 800 }));
  v.setPageCamera(normalizeCameraPose(M, { verticalFovDeg: 60 }), { near: true, far: true });
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR, CAPTURE_FAR]);
  assert.deepEqual(bits(v.mono.proj), bits(perspectiveFov(60, 640 / 360, MONO_NEAR, CAPTURE_FAR, new Float64Array(16))));
  let got = locate(v, rec, FINITE);
  for (const p of got.proj) assert.deepEqual(bits(p), bits(FINITE), 'inside the page range: untouched');
  assert.equal(locate(v, rec, INFINITE).frustum.farClip, CAPTURE_FAR);
  // the page's own planes: a floor and a cap on the runtime's
  v.setPageCamera(normalizeCameraPose(M, { verticalFovDeg: 60, near: 0.1, far: 300 }), { near: false, far: false });
  assert.deepEqual([v.mono.near, v.mono.far], [0.1, 300]);
  got = locate(v, rec, FINITE);
  const want = clampProjectionDepth(Float32Array.from(FINITE), 0.1, 300);
  for (const p of got.proj) assert.deepEqual(bits(p), bits(want));
  // a caller without the second argument (./model): the pose's numbers, as before
  v.setPageCamera(normalizeCameraPose(M, { verticalFovDeg: 60 }));
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR, CAPTURE_FAR]);
  v.dispose();
});

// ── (b) a scene × 54.75: planes × 54.75, nothing inside its bound is cut ────────────────────

test('(b) mono capture camera: near and far × k, and the scaled scene lands on the same clip-space points', () => {
  const a = standIn().v;
  const b = standIn().v;
  a.useCaptureCamera(RIG);
  b.setSceneDepth(sceneDepthRange({ unitScale: K, reach: 250 * K }));
  b.useCaptureCamera(RIG);
  assert.deepEqual([b.mono.near, b.mono.far], [MONO_NEAR * K, CAPTURE_FAR * K]);
  near(b.mono.fov, a.mono.fov, 1e-9, 'the same lens');
  // P[10] is the same number (the frustum is the unscaled one × k); P[14] × k
  near(b.mono.proj[10], a.mono.proj[10], 1e-15);
  near(b.mono.proj[14], a.mono.proj[14] * K, 1e-12);
  // view-space points of the unscaled scene (focus 11 m, sky ~100 m, scatter ~250 m, a near leaf)
  for (const p of [[0.2, -0.1, -11.005], [-30, 12, -100.5], [40, -60, -250], [0.001, 0.0005, -0.004]]) {
    const u = ndc(a.mono.proj, p);
    const s = ndc(b.mono.proj, p.map((x) => x * K));
    for (let i = 0; i < 3; i++) near(s[i], u[i], 1e-9, `ndc[${i}] of ${p}`);
    assert.ok(Math.abs(s[2]) <= 1, `${p} × k is inside the depth range`);
  }
  // the scene's real reach (scatter to ~13.7 km) is inside; under the fixed planes it was cut
  assert.ok(Math.abs(ndc(b.mono.proj, [0, 0, -13700])[2]) < 1);
  assert.ok(ndc(a.mono.proj, [0, 0, -13700])[2] > 1, 'the fixed 5000 m plane cuts it');
  // loading an ordinary scene after it puts the fixed planes back
  b.setSceneDepth(sceneDepthRange({}));
  assert.deepEqual([b.mono.near, b.mono.far], [MONO_NEAR, CAPTURE_FAR]);
  assert.deepEqual(bits(b.mono.proj), bits(a.mono.proj));
  a.dispose();
  b.dispose();
});

test('(b) located per-eye views: the runtime near/far × k, once — a replay does not multiply again', () => {
  const { v, rec } = standIn();
  v.setSceneDepth(sceneDepthRange({ unitScale: K }));
  v.useCaptureCamera(RIG);
  const f0 = frustumFromProjection(FINITE);
  const got = locate(v, rec, FINITE);
  near(got.frustum.nearClip, f0.nearClip * K, 1e-4 * K);
  near(got.frustum.farClip / (f0.farClip * K), 1, 1e-3);
  near(got.frustum.fov, f0.fov, 1e-12, 'fov untouched');
  for (const p of got.proj) for (const i of [0, 5, 8, 9, 11]) assert.equal(p[i], FINITE[i], `element ${i}`);
  const first = bits(v._lastGood.entries[0].proj);
  v._replayLastGood();
  v._replayLastGood();
  assert.deepEqual(bits(v._lastGood.entries[0].proj), first, 'idempotent across replays');
  // infinite far: stays infinite, near × k, and the engine is told the scene's far
  const inf = locate(v, rec, INFINITE);
  assert.equal(inf.proj[0][10], -1);
  near(inf.frustum.nearClip, 0.05 * K, 1e-4 * K);
  assert.equal(inf.frustum.farClip, CAPTURE_FAR * K);
  v.dispose();
});

test('(b) a scene with no unit_scale that reaches past 5000 m: far follows its bound, near is not moved', () => {
  const { v, rec } = standIn();
  v.setSceneDepth(sceneDepthRange({ reach: 12000 }));
  v.useCaptureCamera(RIG);
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR, 24000]);
  const fin = locate(v, rec, FINITE);
  near(fin.frustum.nearClip, 0.05, 1e-6);
  near(fin.frustum.farClip / 24000, 1, 1e-2);
  const inf = locate(v, rec, INFINITE);
  assert.deepEqual(bits(inf.proj[0]), bits(INFINITE), 'k = 1 and an infinite far: nothing to rewrite');
  assert.equal(inf.frustum.farClip, 24000);
  v.dispose();
});

test("(b) controls:'page': planes the page left out follow the scene; planes it gave are kept", () => {
  const { v, rec } = standIn({ pageCamera: true });
  const M = poseMatrix([0, 0, 0], [0, 0, 0, 1]);
  v.setPageCamera(normalizeCameraPose(M, { verticalFovDeg: 60 }), { near: true, far: true });
  v.setSceneDepth(sceneDepthRange({ unitScale: K })); // the asset arrives after the first pose
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR * K, CAPTURE_FAR * K]);
  assert.equal(locate(v, rec, INFINITE).frustum.farClip, CAPTURE_FAR * K);
  const fin = locate(v, rec, FINITE);
  near(fin.frustum.farClip / (1000 * K), 1, 1e-3);
  // far given, near left out
  v.setPageCamera(normalizeCameraPose(M, { verticalFovDeg: 60, far: 9000 }), { near: true, far: false });
  assert.deepEqual([v.mono.near, v.mono.far], [MONO_NEAR * K, 9000]);
  near(locate(v, rec, INFINITE).frustum.farClip / 9000, 1, 1e-3);
  v.dispose();
});

test('applySceneDepth: only the depth rows move; null / unscaled / non-perspective are left alone', () => {
  const P = Float64Array.from(perspectiveOffAxis(-0.06, 0.04, 0.03, -0.03, 0.05, 1000));
  const p0 = bits(P);
  assert.equal(applySceneDepth(P, null), P);
  applySceneDepth(P, DEFAULT_SCENE_DEPTH);
  assert.deepEqual(bits(P), p0);
  applySceneDepth(P, sceneDepthRange({ unitScale: K }));
  const f = frustumFromProjection(P);
  near(f.nearClip, 0.05 * K, 1e-9);
  near(f.farClip, 1000 * K, 1e-6);
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 15]) assert.equal(P[i], p0[i], `element ${i}`);
  const ortho = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -0.002, 0, 0, 0, -1, 1]);
  const o0 = bits(ortho);
  applySceneDepth(ortho, sceneDepthRange({ unitScale: K }));
  assert.deepEqual(bits(ortho), o0);
});

// ── (c) the caller's nearClip / farClip still floor and cap ─────────────────────────────────

test('(c) farClip caps and nearClip floors, on a scaled scene as on today’s — mono and per-eye, finite and infinite', () => {
  for (const depth of [sceneDepthRange({}), sceneDepthRange({ unitScale: K }), sceneDepthRange({ reach: 12000 })]) {
    const { v, rec } = standIn({ nearClip: 20, farClip: 2000 });
    v.setSceneDepth(depth);
    v.useCaptureCamera(RIG);
    const tag = JSON.stringify(depth);
    for (const P of [FINITE, INFINITE]) {
      const got = locate(v, rec, P);
      near(got.frustum.nearClip, 20, 1e-3, `near floor ${tag}`);
      assert.ok(got.frustum.farClip <= 2000 * (1 + 1e-3), `far cap ${got.frustum.farClip} ${tag}`);
      // FINITE's own far (1000) is below the cap on today's scenes and stays; everything else is capped to 2000
      const own = depth.scaled ? 2000 : P === FINITE ? 1000 : 2000;
      near(got.frustum.farClip / own, 1, 1e-3, `far ${tag}`);
    }
    // mono: the capture camera through the same floor / cap
    rec.xr.length = 0;
    v._frustumKey = null;
    v._drawMono();
    near(rec.xr.at(-1).nearClip, 20, 1e-6, `mono near ${tag}`);
    near(rec.xr.at(-1).farClip, 2000, 1e-3, `mono far ${tag}`);
    v.dispose();
  }
  // a cap ABOVE today's far never raised it, and still does not; on the scaled scene it is the limit
  const a = standIn({ farClip: 20000 });
  a.v.useCaptureCamera(RIG);
  a.v._drawMono();
  near(a.rec.xr.at(-1).farClip, CAPTURE_FAR, 1e-3);
  const b = standIn({ farClip: 20000 });
  b.v.setSceneDepth(sceneDepthRange({ unitScale: K }));
  b.v.useCaptureCamera(RIG);
  b.v._drawMono();
  near(b.rec.xr.at(-1).farClip / 20000, 1, 1e-6);
  a.v.dispose();
  b.v.dispose();
});

// ── wiring ──────────────────────────────────────────────────────────────────────────────────

test('applyLoaded sets the scene range before the rig is applied; setCameraPose says which planes the page left out', () => {
  const src = fs.readFileSync(new URL('../js/inline3d-splat-playcanvas.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('function applyLoaded('), src.indexOf('function resolveFor('));
  const set = body.indexOf('viewer.setSceneDepth(out.sceneDepth)');
  assert.ok(set > 0, 'applyLoaded sets it');
  assert.ok(body.indexOf('sceneDepthRange({ unitScale: loaded.camera?.unitScale') > 0 && body.indexOf('resourceReach(loaded.res') > 0);
  assert.ok(set < body.indexOf('applyRig(resolved, bounds, false)'), 'before the camera rig lenses the mono camera');
  assert.ok(set < body.indexOf('viewer.setPageCamera('), 'before the page camera’s first pose');
  assert.match(src, /viewer\.setPageCamera\(pose, \{ near: o\?\.near === undefined \|\| o\?\.nearAuto === true, far: o\?\.far === undefined \|\| o\?\.farAuto === true \}\)/);
  const deferred = fs.readFileSync(new URL('../js/inline3d-splat-deferred.js', import.meta.url), 'utf8');
  assert.match(deferred, /pose\.nearAuto = o\?\.near === undefined;\s+pose\.farAuto = o\?\.far === undefined;/);
});
