// The optional depth primitives (./depth + ./three): glass distance, the strict object test, the
// eye watch, the surface under a point and in-scene labels, the rig morph, the ground-locked map
// rig, and orbitDisplayRig's zoom-in-step. Pinned against independent geometry, no three.js.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  sampleSurfaceByArea,
  glassDistance,
  suggestRig,
  settleWatch,
  onEyesMoved,
  depthUnder,
  placeLabel,
  rigTransition,
  rigCameraForm,
  pageCameraRig,
  groundLockedRig,
  groundLockProjection,
  groundPlaneRig,
  viewProjectionOf,
} from '../js/inline3d-depth-budget.js';
import { orbitDisplayRig, sampleSurface, suggestSceneRig, placeSceneLabel } from '../js/inline3d-three-subject.js';

const near = (a, b, eps, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b} (eps ${eps})`);
const RAD = Math.PI / 180;

// ---------------------------------------------------------------- geometry builders (local space)
function boxTris(cx, cy, cz, sx, sy, sz) {
  const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], [0, 4, 5], [0, 5, 1], [3, 2, 6], [3, 6, 7], [0, 3, 7], [0, 7, 4], [1, 5, 6], [1, 6, 2]];
  const P = new Float32Array(v.flat());
  const I = new Uint32Array(f.flat());
  return { P, I };
}
// A flat square in the z = cz plane (two triangles).
function quad(cx, cy, cz, sx, sy) {
  const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2;
  return { P: new Float32Array([x0, y0, cz, x1, y0, cz, x1, y1, cz, x0, y1, cz]), I: new Uint32Array([0, 1, 2, 0, 2, 3]) };
}
const T = (x = 0, y = 0, z = 0) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const part = (g, m = T()) => ({ m, P: g.P, I: g.I });

// A camera world matrix at `pos` looking at `at` (three's lookAt convention: −z forward, +y up).
function lookAt(pos, at, up = [0, 1, 0]) {
  const f = [at[0] - pos[0], at[1] - pos[1], at[2] - pos[2]];
  const fl = Math.hypot(...f);
  const z = f.map((x) => -x / fl);
  let x = [up[1] * z[2] - up[2] * z[1], up[2] * z[0] - up[0] * z[2], up[0] * z[1] - up[1] * z[0]];
  const xl = Math.hypot(...x);
  x = x.map((a) => a / xl);
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, pos[0], pos[1], pos[2], 1];
}
function perspective(fovRad, aspect, n = 0.05, f = 100) {
  const t = 1 / Math.tan(fovRad / 2);
  return [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, -(f + n) / (f - n), -1, 0, 0, (-2 * f * n) / (f - n), 0];
}
function project(VP, p) {
  const w = VP[3] * p[0] + VP[7] * p[1] + VP[11] * p[2] + VP[15];
  return { x: (VP[0] * p[0] + VP[4] * p[1] + VP[8] * p[2] + VP[12]) / w, y: (VP[1] * p[0] + VP[5] * p[1] + VP[9] * p[2] + VP[13]) / w, w };
}

// ---------------------------------------------------------------- glassDistance

test('glassDistance: a third into the 5..95 % distance range; null under 16 points', () => {
  // 100 points evenly spread from 1 to 2 units away along the axis: lo/hi are the 5th/95th points.
  const pts = new Float32Array(300);
  for (let i = 0; i < 100; i++) pts[i * 3 + 2] = -(1 + i / 99);
  const g = glassDistance([{ pts, k: 100, stride: 3, m: T() }], [0, 0, 0]);
  near(g.lo, 1 + 4 / 99, 1e-6);
  near(g.hi, 1 + 94 / 99, 1e-6);
  near(g.d, g.lo + (g.hi - g.lo) / 3, 1e-9);
  assert.equal(g.n, 100);
  assert.equal(glassDistance([{ pts: pts.slice(0, 30), k: 10, stride: 3 }], [0, 0, 0]), null);
});

test('glassDistance: turning the camera in place never moves the glass (radial, via orbitDisplayRig)', () => {
  const S = { parts: sampleSurfaceByArea([part(boxTris(0, 0, 0, 1, 0.6, 2))]) };
  const pos = [0.3, 0.4, 4];
  const cam = (at) => ({ fov: 40, aspect: 1.5, zoom: 1, matrixWorld: { elements: lookAt(pos, at) } });
  const ds = [[0, 0, 0], [2, 1, 0], [-3, -1, 1], [0, 5, 0]].map((at) => {
    const o = orbitDisplayRig(cam(at), [0, 0, 0], S);
    o.update();
    return o.distance;
  });
  for (const d of ds) near(d, ds[0], 1e-9, 'glass moved when the camera turned');
});

test('glassDistance: a long subject is neither recessed side-on nor pushed far out end-on', () => {
  const L = 4;
  const rod = { parts: sampleSurfaceByArea([part(boxTris(0, 0, 0, 0.2, 0.2, L))]) }; // along z
  const D = 6;
  const side = glassDistance(rod, [D, 0, 0]); // looking at its middle, side-on
  const end = glassDistance(rod, [0, 0, D]); // looking down its length
  // Side-on: the rod straddles the glass close to its own distance.
  assert.ok(side.d > D - 0.1 - 0.05 && side.d < D + 0.3, `side-on glass ${side.d}`);
  // End-on: a third into the near-to-far range, not at the near tip and not at the centre.
  near(end.lo, D - L / 2 + 0.05 * L, 0.25);
  assert.ok(end.d > D - L / 2 + 0.2 && end.d < D - 0.2, `end-on glass ${end.d}`);
  near(end.d, end.lo + (end.hi - end.lo) / 3, 1e-9);
});

test('glassDistance: a thin tail carries little area and moves the glass by almost nothing', () => {
  const body = part(boxTris(0, 0, 0, 1, 1, 1));
  const tail = part(boxTris(0, 0, -3.5, 0.01, 0.01, 6)); // 6 units long, 1 cm thick
  const a = glassDistance({ parts: sampleSurfaceByArea([body]) }, [0, 0, 5]);
  const b = glassDistance({ parts: sampleSurfaceByArea([body, tail]) }, [0, 0, 5]);
  near(b.d, a.d, 0.02 * a.d, 'the tail moved the glass');
  // Without the trim the tail would reach the far end of the range.
  const raw = glassDistance({ parts: sampleSurfaceByArea([body, tail]) }, [0, 0, 5], { trim: 0 });
  assert.ok(raw.hi > b.hi + 3, 'trim 0 should see the tail');
});

test('glassDistance: a flat-faced subject (a watch) — the range rule, not an area percentile', () => {
  // Facing the camera at +z: a big dial, a deep stack of internal plates just behind it (most of the
  // area, all near the face) and a bracelet running far back.
  const parts = [part(quad(0, 0, 0, 1, 1))];
  for (let i = 1; i <= 6; i++) parts.push(part(quad(0, 0, -0.01 * i, 0.95, 0.95)));
  parts.push(part(boxTris(0, 0.55, -1.0, 0.4, 0.05, 2)), part(boxTris(0, -0.55, -1.0, 0.4, 0.05, 2)));
  const S = { parts: sampleSurfaceByArea(parts) };
  const cam = [0, 0, 3];
  const g = glassDistance(S, cam);
  // The surface-by-area third (the cut that was dropped) lands on the dial.
  const ds = [];
  for (const p of S.parts) for (let i = 0; i < p.k; i++) ds.push(Math.hypot(p.pts[i * 3] - cam[0], p.pts[i * 3 + 1] - cam[1], p.pts[i * 3 + 2] + p.m[14] - cam[2]));
  ds.sort((x, y) => x - y);
  const areaThird = ds[Math.floor(ds.length / 3)];
  assert.ok(areaThird < 3.08, `area third on the face: ${areaThird}`);
  assert.ok(g.d > areaThird + 0.2 * (g.hi - g.lo), `range rule ${g.d} vs area third ${areaThird}`);
  near(g.d, g.lo + (g.hi - g.lo) / 3, 1e-9);
});

test('sampleSurfaceByArea: fixed seed (same points every time), budget shared by area', () => {
  const a = sampleSurfaceByArea([part(boxTris(0, 0, 0, 1, 1, 1)), part(boxTris(3, 0, 0, 2, 2, 2))], { budget: 1000 });
  const b = sampleSurfaceByArea([part(boxTris(0, 0, 0, 1, 1, 1)), part(boxTris(3, 0, 0, 2, 2, 2))], { budget: 1000 });
  assert.deepEqual(Array.from(a[0].pts), Array.from(b[0].pts));
  near(a[1].k / a[0].k, 4, 0.05); // 4x the area -> 4x the points
});

// ---------------------------------------------------------------- suggestRig

const camAt = (pos, at) => ({ cameraMatrix: lookAt(pos, at), target: at, verticalFov: 40 * RAD, aspect: 1.5 });

test('suggestRig: one compact subject -> display rig, with the shim-style reason', () => {
  const r = suggestRig({ parts: [part(boxTris(0, 0, 0, 1, 1, 1))], ...camAt([0, 0, 4], [0, 0, 0]) });
  assert.equal(r.rig, 'display');
  assert.equal(r.objectLike, true);
  assert.match(r.why, /^one compact subject, \d\.\d\d x the frame, camera \d+\.\d radii away, nothing else in the scene$/);
  assert.ok(r.measures.standoff > 1.2);
});

test('suggestRig: a floor under the subject is stage, not "other geometry"', () => {
  const r = suggestRig({ parts: [part(boxTris(0, 0, 0, 1, 1, 1)), part(quad(0, 0, 0, 40, 40), [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, -0.5, 0, 1])], ...camAt([0, 1, 4], [0, 0, 0]) });
  assert.equal(r.rig, 'display', r.why);
  assert.equal(r.measures.stageParts, 1);
});

test('suggestRig: object + extra geometry -> camera rig, object-like', () => {
  const r = suggestRig({ parts: [part(boxTris(0, 0, 0, 1, 1, 1)), part(boxTris(12, 0, 0, 1, 1, 1))], ...camAt([0, 0, 4], [0, 0, 0]) });
  assert.equal(r.rig, 'camera');
  assert.equal(r.objectLike, true);
  assert.equal(r.why, '1 other part(s) in the scene besides the subject');
});

test('suggestRig: a room (the camera inside) -> camera rig', () => {
  const r = suggestRig({ parts: [part(boxTris(0, 1.5, 0, 8, 3, 8))], ...camAt([0, 1.6, 2], [0, 1.6, 0]) });
  assert.equal(r.rig, 'camera');
  assert.equal(r.objectLike, false);
  assert.equal(r.why, 'no subject found in the scene');
});

test('suggestRig: a moving target, an unsettled scene, a pinned overlay, a close-up', () => {
  const base = { parts: [part(boxTris(0, 0, 0, 1, 1, 1))], ...camAt([0, 0, 4], [0, 0, 0]) };
  assert.equal(suggestRig({ ...base, targetAtRest: false }).why, 'the camera target moves (a follow camera, a pan or a scripted path)');
  const u = suggestRig({ ...base, settled: false });
  assert.equal(u.rig, 'camera');
  assert.equal(u.settled, false);
  const o = suggestRig({ ...base, overlay: () => true });
  assert.equal(o.rig, 'camera');
  assert.equal(o.objectLike, true);
  const c = suggestRig({ parts: base.parts, ...camAt([0, 0, 0.9], [0, 0, 0]) });
  assert.equal(c.rig, 'camera');
  assert.match(c.why, /too close to, or inside|larger than the frame/);
});

test('settleWatch: settles after the target rests for settleMs; a moving target never does until late', () => {
  const w = settleWatch({ settleMs: 1000, maxMs: 8000 });
  let r;
  for (let t = 0; t <= 1200; t += 100) r = w.update({ target: [0, 0, 0], distance: 4, key: 'a', now: t });
  assert.equal(r.settled, true);
  assert.equal(r.targetAtRest, true);
  const m = settleWatch({ settleMs: 1000, maxMs: 8000 });
  for (let t = 0; t <= 5000; t += 100) r = m.update({ target: [Math.sin(t / 300), 0, 0], distance: 4, key: 'a', now: t });
  assert.equal(r.settled, false);
  assert.equal(r.targetAtRest, false);
  for (let t = 5100; t <= 8100; t += 100) r = m.update({ target: [Math.sin(t / 300), 0, 0], distance: 4, key: 'a', now: t });
  assert.equal(r.late, true);
  assert.equal(r.targetAtRest, false); // so suggestRig reports the moving target
});

// ---------------------------------------------------------------- the display rig, located (reference)

// The runtime's display-rig locate, written out independently: the portal is the rig's z = 0 plane at
// (0, 0, rig.z), virtualDisplayHeight tall; a physical eye at (ex, ey, ez) metres from the canvas
// centre sits at rig + eye × m2v (m2v = vH / H); Kooima off-axis frustum through the portal.
function locateDisplay(rig, eyeM, H, aspect, n = 0.05, f = 100) {
  const vH = rig.virtualDisplayHeight, m2v = vH / H, W = vH * aspect;
  const e = [eyeM[0] * m2v, eyeM[1] * m2v, eyeM[2] * m2v];
  const l = ((-W / 2 - e[0]) * n) / e[2], r = ((W / 2 - e[0]) * n) / e[2], b = ((-vH / 2 - e[1]) * n) / e[2], t = ((vH / 2 - e[1]) * n) / e[2];
  const P = [(2 * n) / (r - l), 0, 0, 0, 0, (2 * n) / (t - b), 0, 0, (r + l) / (r - l), (t + b) / (t - b), -(f + n) / (f - n), -1, 0, 0, (-2 * f * n) / (f - n), 0];
  const X = T(rig.position.x + e[0], rig.position.y + e[1], rig.position.z + e[2]);
  return { projectionMatrix: Float32Array.from(P), transform: { matrix: Float32Array.from(X) } };
}

test('orbitDisplayRig: portal facing the camera at the glass distance, as tall as the view there, factors 1', () => {
  const S = { parts: sampleSurfaceByArea([part(boxTris(0, 0, 0, 1, 1, 1))]) };
  const cam = { fov: 40, aspect: 1.6, zoom: 1, matrixWorld: { elements: lookAt([0, 0, 5], [0, 0, 0]) } };
  const o = orbitDisplayRig(cam, [0, 0, 0], S);
  const rig = o.update();
  assert.equal(rig.type, 'display');
  near(rig.position.z, -o.glass.d, 1e-12);
  near(rig.virtualDisplayHeight, 2 * o.glass.d * Math.tan(20 * RAD), 1e-12);
  assert.deepEqual([rig.orientation.x, rig.orientation.y, rig.orientation.z, rig.orientation.w], [0, 0, 0, 1]);
  assert.deepEqual([rig.ipdFactor, rig.parallaxFactor, rig.perspectiveFactor], [1, 1, 1]);
  assert.equal(o.eyeScale, 1);
});

test('orbitDisplayRig: zoom in step — scaling the located eyes gives the views of re-pushing the rig', () => {
  const S = { parts: sampleSurfaceByArea([part(boxTris(0, 0, 0, 1, 1, 1))]) };
  const cam = { fov: 40, aspect: 1.6, zoom: 1, matrixWorld: { elements: lookAt([0, 0, 6], [0, 0, 0]) } };
  const o = orbitDisplayRig(cam, [0, 0, 0], S);
  const rig0 = { ...o.update(), position: { ...o.rig.position } }; // pushed at d0, frozen
  cam.matrixWorld.elements = lookAt([0, 0, 2.5], [0, 0, 0]); // the page's controls zoom in
  const rigSame = o.update();
  near(rigSame.position.z, rig0.position.z, 0, 'the pushed rig must not move under a zoom');
  assert.ok(o.eyeScale < 0.6, `eyeScale ${o.eyeScale}`);
  const live = { type: 'display', position: { x: 0, y: 0, z: -o.distance }, virtualDisplayHeight: 2 * o.distance * Math.tan(20 * RAD) };
  const H = 0.19, aspect = 1.6;
  for (const eyeM of [[-0.0315, 0.1, 0.6], [0.0315, 0.1, 0.6], [0.12, -0.05, 0.45], [-0.08, 0.17, 0.9]]) {
    const atD0 = locateDisplay(rig0, eyeM, H, aspect); // what the browser delivers (rig at d0)
    const atD = locateDisplay(live, eyeM, H, aspect); // what re-pushing the rig would deliver (later)
    const scaled = o.eyeMatrix(atD0);
    for (let i = 0; i < 16; i++) near(scaled[i], atD.transform.matrix[i], 1e-5, `transform[${i}]`);
    for (let i = 0; i < 16; i++) near(atD0.projectionMatrix[i], atD.projectionMatrix[i], 1e-5, `projection[${i}]`);
  }
});

test('orbitDisplayRig: a re-frozen distance is assumed in the views only after the locate lag', () => {
  const S = { parts: sampleSurfaceByArea([part(boxTris(0, 0, 0, 1, 1, 1))]) };
  const cam = { fov: 40, aspect: 1.6, zoom: 1, matrixWorld: { elements: lookAt([0, 0, 6], [0, 0, 0]) } };
  const o = orbitDisplayRig(cam, [0, 0, 0], S, { locateLagFrames: 2 });
  o.update();
  cam.matrixWorld.elements = lookAt([0, 0, 3], [0, 0, 0]);
  o.update();
  const k = o.eyeScale;
  o.reset();
  o.update(); // re-frozen now; the views still carry the old d0 for 2 frames
  near(o.eyeScale, k, 1e-12);
  o.update();
  near(o.eyeScale, 1, 1e-12);
});

test('orbitDisplayRig: works from a three-like Object3D through sampleSurface (cached)', () => {
  const g = boxTris(0, 0, 0, 1, 1, 1);
  const mesh = { isMesh: true, id: 1, visible: true, children: [], material: {}, matrixWorld: { elements: T() }, geometry: { id: 2, attributes: { position: { array: g.P, count: 8, itemSize: 3 } }, index: { array: g.I, count: 36 }, boundingBox: { min: { x: -0.5, y: -0.5, z: -0.5 }, max: { x: 0.5, y: 0.5, z: 0.5 } }, boundingSphere: { center: { x: 0, y: 0, z: 0 }, radius: 0.87 } } };
  const group = { visible: true, children: [mesh] };
  const s1 = sampleSurface(group);
  assert.ok(s1.points > 1000);
  assert.equal(sampleSurface(group), s1);
  const cam = { fov: 40, aspect: 1.6, zoom: 1, matrixWorld: { elements: lookAt([0, 0, 5], [0, 0, 0]) } };
  const o = orbitDisplayRig(cam, [0, 0, 0], group);
  o.update();
  assert.ok(o.glass && o.glass.d > 4.4 && o.glass.d < 5);
  const r = suggestSceneRig({ visible: true, children: [group] }, cam, [0, 0, 0]);
  assert.equal(r.rig, 'display', r.why);
});

// ---------------------------------------------------------------- onEyesMoved

function eyePair(dx = 0, shear = 0) {
  const P = (s) => Float32Array.from([2, 0, 0, 0, 0, 2, 0, 0, s, 0, -1, -1, 0, 0, -0.1, 0]);
  const X = (x) => Float32Array.from(T(x, 0, 0.6));
  return [
    { projectionMatrix: P(0.05 + shear), transform: { matrix: X(-0.0315 + dx) } },
    { projectionMatrix: P(-0.05 + shear), transform: { matrix: X(0.0315 + dx) } },
  ];
}

test('onEyesMoved: fires once at go-live, then only past the threshold; never on a short list', () => {
  const calls = [];
  const w = onEyesMoved((v) => calls.push(v), { threshold: 2e-4 });
  assert.equal(w.check([]), false);
  assert.equal(w.check(null), false);
  assert.equal(w.check(eyePair()), true); // go-live
  assert.equal(w.check(eyePair()), false);
  assert.equal(w.check(eyePair(0, 0.00005)), false); // 2 x 5e-5 = 1e-4 < 2e-4
  assert.equal(w.check(eyePair(0, 0.0002)), true); // 4e-4 > 2e-4
  assert.equal(w.check(eyePair(0, 0.0002)), false);
  assert.equal(w.check(eyePair(0.001, 0.0002)), true); // 1 mm > 1 % of a 63 mm separation
  assert.equal(w.check([eyePair()[0]]), false);
  assert.equal(calls.length, 3);
  w.reset();
  assert.equal(w.check(eyePair(0.001, 0.0002)), true, 'reset -> go-live again');
});

test('onEyesMoved: drawn(views) moves the reference to what is on screen', () => {
  const w = onEyesMoved(null);
  w.check(eyePair());
  w.drawn(eyePair(0, 0.001));
  assert.equal(w.check(eyePair(0, 0.001)), false);
  assert.equal(w.check(eyePair()), true);
});

// ---------------------------------------------------------------- depthUnder / placeLabel

test('depthUnder: the nearest sampled surface under the point; disparity < 0 in front of the glass', () => {
  // A wall at z = 0 and a small box sticking out of it toward the camera.
  const S = { parts: sampleSurfaceByArea([part(quad(0, 0, 0, 4, 4)), part(boxTris(0, 0, 0.5, 0.4, 0.4, 0.4))]) };
  const cw = lookAt([0, 0, 3], [0, 0, 0]);
  const VP = viewProjectionOf(perspective(40 * RAD, 1), cw);
  const hit = depthUnder(S, { u: 0.5, v: 0.5, viewProjection: VP, cameraPosition: [0, 0, 3] });
  near(hit.point[2], 0.7, 1e-4, 'the box front face');
  near(hit.distance, 2.3, 0.05);
  const side = depthUnder(S, { u: 0.8, v: 0.5, viewProjection: VP });
  near(side.point[2], 0, 1e-6, 'off the box: the wall');
  // Eyes converged on the wall plane (z = 0): the box front is crossed (< 0), the wall ~0.
  const eye = (x) => {
    const n = 0.05, f = 100, D = 3, t = Math.tan(20 * RAD);
    const l = (-t * D - x) * (n / D), r = (t * D - x) * (n / D);
    const P = [(2 * n) / (r - l), 0, 0, 0, 0, 1 / t, 0, 0, (r + l) / (r - l), 0, -(f + n) / (f - n), -1, 0, 0, (-2 * f * n) / (f - n), 0];
    return viewProjectionOf(P, T(x, 0, 3));
  };
  const st = depthUnder(S, { u: 0.5, v: 0.5, viewProjection: VP, eyes: [eye(-0.03), eye(0.03)] });
  assert.ok(st.disparity < 0, `box front disparity ${st.disparity}`);
  const wall = depthUnder(S, { u: 0.85, v: 0.5, viewProjection: VP, eyes: [eye(-0.03), eye(0.03)] });
  near(wall.disparity, 0, 1e-4);
  assert.equal(depthUnder(S, { u: 0.5, v: 0.5, viewProjection: perspective(40 * RAD, 1) /* camera looking away */, cameraPosition: [0, 0, 3] }), null);
});

test('placeLabel: never behind the surface in its footprint; lifted just in front; stable', () => {
  const wall = part(quad(0, 0, 0, 6, 6));
  const bump = part(boxTris(0.2, -0.3, 0.4, 0.5, 0.5, 0.8)); // in front of the wall, under the label
  const S = { parts: sampleSurfaceByArea([wall, bump]) };
  const cw = lookAt([0, 0, 4], [0, 0, 0]);
  const VP = viewProjectionOf(perspective(40 * RAD, 1.5), cw);
  for (const anchor of [[0, 0, 0], [0.2, 0, 0], [-1, 0.5, 0], [0.3, 0.2, -0.5]]) {
    const r = placeLabel(S, { anchor, viewProjection: VP, cameraPosition: [0, 0, 4] });
    const A = project(VP, anchor);
    // Every sampled point inside the hard footprint is at least as far as the label / (1 − margin).
    let nearest = Infinity;
    for (const p of S.parts) {
      for (let i = 0; i < p.k; i++) {
        const q = [p.pts[i * 3] + p.m[12], p.pts[i * 3 + 1] + p.m[13], p.pts[i * 3 + 2] + p.m[14]];
        const s = project(VP, q);
        if (Math.abs(s.x - A.x) <= 1 / 16 && A.y - s.y <= 0.14 && s.y - A.y <= 0.03) nearest = Math.min(nearest, s.w);
      }
    }
    assert.ok(r.depth <= nearest * (1 - 0.03) + 1e-9, `label at ${r.depth}, surface at ${nearest}`);
    assert.ok(r.depth <= r.anchorDepth + 1e-12, 'never pushed back past its anchor');
    // On the camera->anchor ray: the same place on screen.
    const L = project(VP, r.position);
    near(L.x, A.x, 1e-9);
    near(L.y, A.y, 1e-9);
    near(r.scale, r.depth / r.anchorDepth, 1e-12);
    const again = placeLabel(S, { anchor, viewProjection: VP, cameraPosition: [0, 0, 4] });
    assert.deepEqual(again, r, 'a still scene gives the same label');
  }
  // An anchor on the wall with nothing nearer: lifted by the margin only.
  const lone = placeLabel({ parts: sampleSurfaceByArea([wall]) }, { anchor: [0, 0, 0], viewProjection: VP, cameraPosition: [0, 0, 4] });
  near(lone.depth / lone.anchorDepth, 0.97, 0.01);
  assert.equal(lone.lifted, true);
});

test('placeSceneLabel: three-camera wrapper agrees with the core', () => {
  const S = { parts: sampleSurfaceByArea([part(quad(0, 0, 0, 6, 6))]) };
  const cw = lookAt([0, 0, 4], [0, 0, 0]);
  const P = perspective(40 * RAD, 1.5);
  const cam = { matrixWorld: { elements: cw }, projectionMatrix: { elements: P } };
  const a = placeSceneLabel(S, cam, { x: 0, y: 0, z: 0 });
  const b = placeLabel(S, { anchor: [0, 0, 0], viewProjection: viewProjectionOf(P, cw), cameraPosition: [0, 0, 4] });
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------------- rigTransition

const INFO = { H: 0.19, N: 0.6 };
const halfHeightAt = (rig, x) => {
  const c = rigCameraForm(rig, INFO);
  return (x + c.z) * c.tanV; // the half-height a rig frames on the plane x ahead of the page camera
};

test('rigTransition: endpoints are the two rigs; the shared plane keeps its size; monotonic', () => {
  const d = 2.4, fov = 45 * RAD;
  const display = { type: 'display', position: { x: 0, y: 0, z: -d }, orientation: { x: 0, y: 0, z: 0, w: 1 }, virtualDisplayHeight: 2 * d * Math.tan(fov / 2), ipdFactor: 1, parallaxFactor: 1, perspectiveFactor: 1 };
  const flat = pageCameraRig({ verticalFov: fov, distance: d });
  const a = rigCameraForm(display, INFO), b = rigCameraForm(flat, INFO);
  // The plane both frame alike: here the glass plane (d), by construction of the page framing.
  near(halfHeightAt(display, d), halfHeightAt(flat, d), 1e-9);
  const t = rigTransition(display, flat, 700, { info: INFO, now: 0 });
  assert.equal(t.mode, 'morph');
  const s0 = t.step(0);
  const c0 = rigCameraForm(s0.rig, INFO);
  for (const k of ['z', 'tanV', 'invd']) near(c0[k], a[k], 1e-9, `start ${k}`);
  near(c0.e, a.e, 1e-9);
  const end = t.step(700);
  assert.equal(end.done, true);
  assert.equal(end.rig, flat);
  let lastU = -1, lastFov = -Infinity, lastE = Infinity;
  for (let ms = 0; ms < 700; ms += 35) {
    const s = t.step(ms);
    assert.ok(s.u >= lastU, 'u monotonic');
    near(s.plane, d, 1e-6, 'the shared plane');
    near(halfHeightAt(s.rig, d), halfHeightAt(display, d), 1e-6, `plane size at ${ms} ms`);
    assert.ok(s.rig.verticalFov >= lastFov - 1e-12, 'fov monotonic');
    const e = s.rig.ipdFactor * s.rig.metersToVirtual;
    assert.ok(e <= lastE + 1e-12, 'eye scale monotonic');
    lastU = s.u;
    lastFov = s.rig.verticalFov;
    lastE = e;
  }
});

test('rigTransition: camera rig -> display rig, and a plain switch without the panel size', () => {
  const cam = { type: 'camera', position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, verticalFov: 50 * RAD, convergenceDiopters: 1 / 3, metersToVirtual: 1.5, ipdFactor: 1, parallaxFactor: 1 };
  const disp = { type: 'display', position: { x: 0, y: 0, z: -3 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, virtualDisplayHeight: 2 * 3 * Math.tan(25 * RAD), ipdFactor: 1, parallaxFactor: 1, perspectiveFactor: 1 };
  const t = rigTransition(cam, disp, 500, { info: INFO, now: 0 });
  assert.equal(t.mode, 'morph');
  for (let ms = 0; ms < 500; ms += 50) near(halfHeightAt(t.step(ms).rig, 3), halfHeightAt(cam, 3), 1e-6);
  const sw = rigTransition(cam, disp, 500, {});
  assert.equal(sw.mode, 'switch');
  assert.match(sw.why, /panel size or the nominal viewer is unknown/);
  assert.equal(sw.step().rig, disp);
  assert.equal(sw.step().done, true);
});

// ---------------------------------------------------------------- groundLockedRig

test('groundLockedRig: every ground point has zero disparity, for any eye offset', () => {
  const lock = groundLockedRig({ height: 10, tiltDeg: 40, fovDeg: 45, tileHeightM: 0.2, objectHeight: 2 });
  const camW = (() => {
    // Camera 10 up, pitched so its axis is 40 deg from straight down, looking along -z world.
    const t = 40 * RAD;
    const fwd = [0, -Math.cos(t), -Math.sin(t)];
    return lookAt([0, 10, 0], [fwd[0], 10 + fwd[1], fwd[2]]);
  })();
  const P = perspective(45 * RAD, 1.6, 0.1, 1000);
  for (const [eL, eR] of [lock.eyeOffsets, [-0.2, 0.05], [0.3, 0.7], [-1, 1]]) {
    const L = viewProjectionOf(groundLockProjection(P, lock, eL), camW);
    const R = viewProjectionOf(groundLockProjection(P, lock, eR), camW);
    for (const g of [[0, 0, -8.4], [3, 0, -6], [-5, 0, -20], [1, 0, -50], [-2, 0, -9]]) {
      const a = project(L, g), b = project(R, g);
      near(b.x - a.x, 0, 1e-6, `ground ${g}`);
      near(b.y - a.y, 0, 1e-9);
    }
  }
  near(lock.convergence, 10 / Math.cos(40 * RAD), 1e-9);
  near(lock.normal[1], Math.sin(40 * RAD), 1e-12);
});

test('groundLockedRig: an object of height h gets the disparity the report states', () => {
  const o = { height: 10, tiltDeg: 35, fovDeg: 45, tileHeightM: 0.2, objectHeight: 2, viewerM: 0.6 };
  const lock = groundLockedRig(o);
  const t = 35 * RAD, fov = 45 * RAD, aspect = 1.6;
  const camW = lookAt([0, 10, 0], [0, 10 - Math.cos(t), -Math.sin(t)]);
  const P = perspective(fov, aspect, 0.1, 1000);
  const L = viewProjectionOf(groundLockProjection(P, lock, lock.eyeOffsets[0]), camW);
  const R = viewProjectionOf(groundLockProjection(P, lock, lock.eyeOffsets[1]), camW);
  // The ground point at the bottom edge of the view, and the top of a 2-unit object standing on it.
  const a = t - fov / 2; // ray angle from straight down at the bottom edge
  const foot = [0, 0, -10 * Math.tan(a)];
  const top = [foot[0], 2, foot[2]];
  const d = project(R, top).x - project(L, top).x; // NDC
  const onGlassMm = (d / 2) * aspect * o.tileHeightM * 1000;
  near(onGlassMm, lock.report.objectNearMm, 1e-6 * Math.abs(onGlassMm) + 1e-9);
  assert.ok(onGlassMm < 0, 'crossed: in front of the glass');
  assert.equal(lock.report.groundMm, 0);
  // minHeight puts the same object exactly on the budget.
  const at = groundLockedRig({ ...o, height: lock.minHeight });
  near(Math.abs(at.report.objectNearMm), at.report.budgetMm, 1e-6);
  // Along the view axis it agrees with the plain ground-plane rig's convergence.
  near(lock.convergence, groundPlaneRig(o).convergence, 1e-12);
});
