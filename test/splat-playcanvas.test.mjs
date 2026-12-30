// Tests for the PlayCanvas splat backend's PURE parts — everything that decides a number or a
// string before the engine is touched: the perf mapping, the two shader-chunk rewrites, the
// projection/frustum extraction, the pivot and its inverse (which is how the eyes, not the
// splat, move), the fit, the capture camera, the source-format routing, the engine switch, the
// handle's pre-load queue, and the three-free camera-rig builder.
//
// No `playcanvas` here, and none needed: ./inline3d-splat-playcanvas.js imports the engine
// DYNAMICALLY, which is the same property that keeps it off a Spark-only page. The GPU half is
// measured in the browser (docs/playcanvas-adapter.md §Gates).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  playcanvasPerfSettings,
  patchPlayCanvasQuadExtent,
  PLAYCANVAS_QUAD_SIGMA,
  SPLAT_PERF_PRESETS,
} from '../js/inline3d-splat-perf.js';
import {
  patchGsplatFootprint,
  perspectiveFov,
  perspectiveOffAxis,
  frustumFromProjection,
  pivotMatrix,
  pivotInverseTRS,
  poseMatrix,
  quatFromMatrix,
  mat4Mul,
  mat4Invert,
  transformPoint,
  fitScale,
  captureProjection,
  capturePose,
  engineFormatFor,
  nearestCentreToRay,
  buildPickIndex,
  queryPickIndex,
  pickViewPath,
  attachPlayCanvasSplat,
  describeResource,
  readCloud,
  validateSetRig,
  SET_RIG_DISPLAY_DEFAULTS,
} from '../js/inline3d-splat-playcanvas.js';
import { coverageExponent } from '../js/inline3d-splat-shared.js';
import {
  resolveSplatEngine,
  sampleCloudRestSpace,
  sampleCloudCentres,
  centresVisitor,
  RIG_SAMPLE_CAP,
} from '../js/inline3d-splat-rig.js';
import { cameraRigFromCamera, cameraRigFromPose } from '../js/inline3d-three.js';
import { SceneViewer } from '../js/inline3d-viewer.js';
import { installDom, makeCanvas, makeTHREE } from './stubs.mjs';

const near = (a, b, eps, what = '') => assert.ok(Math.abs(a - b) < eps, `${what} ${a} !~= ${b}`);
const nearArr = (a, b, eps, what = '') => {
  assert.equal(a.length, b.length, `${what} length`);
  for (let i = 0; i < a.length; i++) near(a[i], b[i], eps, `${what}[${i}]`);
};
const I16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// The two engine chunks, quoted from playcanvas@2.22.3's npm build — TABS and all, because the
// build re-indents and the anchors must survive that.
const CORNER_2_22_3 = [
  '#else',
  '\t\tvec3 vp = camera_params.w == 1.0 ? vec3(0.0, 0.0, 1.0) : v;',
  '\t\tfloat J1 = focal / vp.z;',
  '\t\tvec2 J2 = -J1 / vp.z * vp.xy;',
  '\t\tmat3 J = mat3(',
  '\t\t\tJ1, 0.0, J2.x,',
  '\t\t\t0.0, J1, J2.y,',
  '\t\t\t0.0, 0.0, 0.0',
  '\t\t);',
  '\t#endif',
].join('\n');
const COMMON_2_22_3 = [
  'void clipCorner(inout SplatCorner corner, float alpha) {',
  '\tfloat alphaClipValue = alphaClipForward;',
  '\tfloat clip = min(1.0, sqrt(max(0.0, log(alpha / alphaClipValue))) * 0.5);',
  '\tcorner.offset *= clip;',
  '\tcorner.uv *= clip;',
  '}',
].join('\n');

// ── 1. engine switch ────────────────────────────────────────────────────────────────────────

test('engine: unset is PlayCanvas (1.63.0; it was Spark); "spark" is the legacy backend; anything else throws', () => {
  assert.equal(resolveSplatEngine(undefined), 'playcanvas');
  assert.equal(resolveSplatEngine({}), 'playcanvas');
  assert.equal(resolveSplatEngine({ engine: null }), 'playcanvas');
  assert.equal(resolveSplatEngine({ engine: 'spark' }), 'spark');
  assert.equal(resolveSplatEngine({ engine: 'playcanvas' }), 'playcanvas');
  assert.throws(() => resolveSplatEngine({ engine: 'PlayCanvas' }), /unknown engine "PlayCanvas"/);
  assert.throws(() => resolveSplatEngine({ engine: 'babylon' }), /expected 'playcanvas' or 'spark' \(default 'playcanvas'\)/);
});

test('no engine given: a format only Spark reads still goes to Spark (legacy), everything else to PlayCanvas', async () => {
  const { sparkOnlyFormat, playcanvasCannotRead } = await import('../js/inline3d-splat-shared.js');
  for (const u of ['a.spz', 'https://x/y/a.splat?v=2', 'a.ksplat', 'a.rad']) assert.ok(sparkOnlyFormat(u), u);
  for (const u of ['a.sog', 'a.ply', 'https://x/scene/lod-meta.json', 'https://x/scene/', 'https://x/blob-id']) assert.equal(sparkOnlyFormat(u), null, u);
  assert.equal(sparkOnlyFormat('a.bin', { fileType: 'pcsogszip' }), null, 'a fileType PlayCanvas reads');
  assert.equal(sparkOnlyFormat('a.sog', { fileType: 'spz' }), 'spz', 'a Spark-only fileType');
  assert.equal(sparkOnlyFormat(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])), null, 'zip bytes are a .sog');
  assert.equal(sparkOnlyFormat(new Uint8Array([0x1f, 0x8b, 0x08, 0, 0, 0])), 'these bytes', 'gzip bytes (.spz)');
  // an explicit engine:'playcanvas' still refuses them by name
  assert.match(playcanvasCannotRead('a.spz'), /Pass engine:'spark'/);
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../js/inline3d-splat.js', import.meta.url), 'utf8');
  const i = src.indexOf('const legacy = sparkOnlyFormat(src, opts);');
  assert.ok(i > 0 && i < src.indexOf("if (engine === 'playcanvas') {"), 'decided before the engine split');
  assert.match(src, /if \(opts\.engine === undefined \|\| opts\.engine === null\) \{/, 'only when the page gave no engine');
});

test('Spark refuses a SOG later than version 2 by name (bytes path)', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../js/inline3d-splat.js', import.meta.url), 'utf8');
  assert.match(src, /sogMeta\.version > 2\) \{\r?\n\s+throw new Error\(/);
  assert.match(src, /Spark \(the legacy ` \+\r?\n\s+"engine\) reads version 2 only/);
});

// ── 2. perf mapping ─────────────────────────────────────────────────────────────────────────

test('perf unset: engine defaults except minPixelSize 0 (Spark keeps sub-2px splats)', () => {
  for (const p of [undefined, null]) {
    const r = playcanvasPerfSettings(p);
    assert.deepEqual(r.settings, { minPixelSize: 0 });
    assert.equal(r.quadExtent, null);
    assert.equal(r.applied.preset, 'default');
  }
});

test('perf:false is the kill switch — nothing is touched, not even minPixelSize', () => {
  const r = playcanvasPerfSettings(false);
  assert.deepEqual(r.settings, {});
  assert.equal(r.quadExtent, null);
  assert.equal(r.applied, null);
});

test("'exact' maps minAlpha onto alphaClipForward and reports the engine's native alpha radius", () => {
  const r = playcanvasPerfSettings('exact');
  assert.equal(r.settings.alphaClipForward, SPLAT_PERF_PRESETS.exact.minAlpha);
  assert.equal(r.settings.minPixelSize, 0);
  assert.equal(r.quadExtent, null, 'exact never shrinks the quad');
  assert.equal(r.applied.alphaRadius, 'native');
});

test("'balanced' (and true) cap the quad at √6σ of the engine's √8σ", () => {
  for (const p of ['balanced', true]) {
    const r = playcanvasPerfSettings(p);
    near(r.quadExtent, Math.sqrt(6) / Math.sqrt(8), 1e-12, 'k');
    near(r.applied.maxStdDev, Math.sqrt(6), 1e-12, 'reported σ');
    assert.equal(r.settings.minPixelSize, 0);
    assert.equal(r.applied.preset, 'balanced');
  }
});

test("'aggressive' → 2σ quad and a 2 px diameter cull (Spark's 1 px RADIUS)", () => {
  const r = playcanvasPerfSettings('aggressive');
  near(r.quadExtent, 2 / PLAYCANVAS_QUAD_SIGMA, 1e-12);
  assert.equal(r.settings.minPixelSize, 2);
});

test('an options object: engine-native keys pass through and win; Spark-only keys are named, not applied', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const r = playcanvasPerfSettings({ splatBudget: 600000, minPixelSize: 1.5, maxStdDev: 3, lod: true, falloff: 0.5 });
  assert.equal(r.settings.splatBudget, 600000);
  assert.equal(r.settings.minPixelSize, 1.5);
  assert.equal(r.quadExtent, null, 'maxStdDev ≥ √8 is not a shrink and is not applied');
  assert.deepEqual(r.ignored.sort(), ['falloff', 'lod']);
  assert.equal(warn.mock.callCount(), 1, 'one warning names both');
});

test('an unknown preset warns and falls back to the default mapping', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const r = playcanvasPerfSettings('turbo');
  assert.deepEqual(r.settings, { minPixelSize: 0 });
  assert.equal(warn.mock.callCount(), 1);
});

// ── 3. shader-chunk rewrites ────────────────────────────────────────────────────────────────

test('footprint patch: separate y focal from viewport_size.y · P[1][1], on the tabbed 2.22.3 chunk', () => {
  const r = patchGsplatFootprint(CORNER_2_22_3);
  assert.equal(r.ok, true);
  assert.match(r.src, /float J1y = \(viewport_size\.y \* matrix_projection\[1\]\[1\]\) \/ vp\.z;/);
  assert.match(r.src, /vec2 J2 = vec2\(-J1 \/ vp\.z \* vp\.x, -J1y \/ vp\.z \* vp\.y\);/);
  assert.match(r.src, /0\.0, J1y, J2\.y,/);
  assert.ok(!/0\.0, J1, J2\.y,/.test(r.src), 'the old y row is gone');
  assert.equal(patchGsplatFootprint(r.src).src, r.src, 'idempotent');
});

test('footprint patch declines (ok:false, source untouched) when the anchor moved', () => {
  const moved = CORNER_2_22_3.replace('vec2 J2 = -J1 / vp.z * vp.xy;', 'vec2 J2 = someOtherForm(vp);');
  const r = patchGsplatFootprint(moved);
  assert.equal(r.ok, false);
  assert.equal(r.src, moved);
});

test('footprint patch: the engine\'s own per-axis focal (PlayCanvas ≥ 2.23) is fixed already — ok, native, untouched', () => {
  const corner223 = [
    '#else',
    '\t\tvec2 focal = viewport_size.xy * vec2(center.projMat00, center.projMat11);',
    '\t\tvec3 vp = camera_params.w == 1.0 ? vec3(0.0, 0.0, 1.0) : v;',
    '\t\tvec2 J1 = focal / vp.z;',
    '\t\tvec2 J2 = -J1 / vp.z * vp.xy;',
    '\t\tmat3 J = mat3(',
    '\t\t\tJ1.x, 0.0, J2.x,',
    '\t\t\t0.0, J1.y, J2.y,',
    '\t\t\t0.0, 0.0, 0.0',
    '\t\t);',
    '#endif',
  ].join('\n');
  const r = patchGsplatFootprint(corner223);
  assert.equal(r.ok, true);
  assert.equal(r.native, true);
  assert.equal(r.src, corner223);
});

test('quad-extent patch caps clipCorner at k, scaling offset AND uv together', () => {
  const r = patchPlayCanvasQuadExtent(COMMON_2_22_3, Math.sqrt(6) / Math.sqrt(8));
  assert.equal(r.ok, true);
  assert.match(r.src, /float clip = min\(0\.8660254 \/\* dxrQuadExtent \*\/, sqrt\(/);
  assert.match(r.src, /corner\.uv \*= clip;/, 'uv still rides the same factor — truncation, not squash');
  assert.equal(patchPlayCanvasQuadExtent(r.src, 0.5).src, r.src, 'idempotent');
  assert.equal(patchPlayCanvasQuadExtent(COMMON_2_22_3, 1).ok, false, 'k = 1 is not a shrink');
  assert.equal(patchPlayCanvasQuadExtent('no anchor here', 0.5).ok, false);
});

// ── 4. projections ──────────────────────────────────────────────────────────────────────────

test('frustumFromProjection recovers fov / aspect / near / far (the numbers LOD reads)', () => {
  const P = perspectiveFov(35, 16 / 9, 0.001, 1000);
  const f = frustumFromProjection(P);
  near(f.fov, 35, 1e-9, 'fov');
  near(f.aspectRatio, 16 / 9, 1e-12, 'aspect');
  near(f.nearClip, 0.001, 1e-9, 'near');
  near(f.farClip, 1000, 1e-3, 'far');
});

test('an off-axis skew does not change the recovered vertical fov (it lives in [2][0])', () => {
  const a = perspectiveOffAxis(-0.1, 0.1, 0.05, -0.05, 0.1, 100);
  const b = perspectiveOffAxis(-0.08, 0.12, 0.05, -0.05, 0.1, 100);
  assert.notEqual(b[8], 0, 'skewed');
  near(frustumFromProjection(a).fov, frustumFromProjection(b).fov, 1e-12);
});

test('perspectiveFov matches three.js PerspectiveCamera for the SceneViewer mono camera', () => {
  // three: top = near·tan(fov/2), makePerspective(left, left+width, top, top-height, near, far)
  const fov = 35, aspect = 1.5, n = 0.001, f = 1000;
  const P = perspectiveFov(fov, aspect, n, f);
  const t = 1 / Math.tan((fov * Math.PI) / 360);
  near(P[5], t, 1e-12, 'y focal');
  near(P[0], t / aspect, 1e-12, 'x focal');
  assert.equal(P[8], 0);
  assert.equal(P[9], 0);
  assert.equal(P[11], -1);
});

test('captureProjection: centred principal point is symmetric; an off-centre cx skews the right way', () => {
  const K = { fx: 1000, fy: 1000, cx: 1024, cy: 576, width: 2048, height: 1152 };
  const P = captureProjection(K, 2048 / 1152);
  near(P[8], 0, 1e-12, 'no horizontal skew');
  near(P[9], 0, 1e-12, 'no vertical skew');
  near(frustumFromProjection(P).fov, (2 * Math.atan(576 / 1000) * 180) / Math.PI, 1e-9, 'vertical fov is the lens');
  // Principal point LEFT of centre → the frustum's centre is RIGHT of the axis → +[2][0].
  const Q = captureProjection({ ...K, cx: 900 }, 2048 / 1152);
  assert.ok(Q[8] > 0, `skew ${Q[8]}`);
  // Canvas aspect widens the horizontal only.
  const W = captureProjection(K, 2);
  near(W[5], P[5], 1e-12, 'vertical kept');
  assert.ok(W[0] < P[0], 'horizontal widened');
});

test('capturePose: the identity rest pose under flipY is the identity camera (two half-turns cancel)', () => {
  const c = capturePose({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }, true);
  nearArr(Array.from(c.matrix), I16, 1e-12, 'pose');
  // Without the content flip only the camera-convention half-turn remains: looking down +z.
  const d = capturePose({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }, false);
  near(d.matrix[10], -1, 1e-12, 'z axis flipped');
  near(d.matrix[5], -1, 1e-12, 'y axis flipped');
});

// ── 5. the pivot, and why the eyes can carry it instead of the splat ────────────────────────

const POSES = [
  { yaw: 0, pitch: 0, scale: 1, focus: [0, 0, 0], orbitCentre: [0, 0, 0], depthOffset: 0 },
  { yaw: 37, pitch: -22, scale: 0.013, focus: [2.4, 18.2, -35.4], orbitCentre: [0, 0, 0], depthOffset: 0.02 },
  { yaw: -120, pitch: 50, scale: 3.5, focus: [0.1, -0.2, 1.7], orbitCentre: [0.1, -0.2, 1.7], depthOffset: -0.05 },
  // The two-hand twist: roll about the view axis, outside yaw and pitch.
  { yaw: 25, pitch: -10, roll: 40, scale: 0.8, focus: [0.3, 0.1, -0.6], orbitCentre: [0, 0, 0], depthOffset: 0.01 },
];

test('pivotInverseTRS is exactly the inverse of pivotMatrix', () => {
  for (const s of POSES) {
    const M = pivotMatrix(s);
    const t = pivotInverseTRS(s);
    const Minv = poseMatrix(t.position, t.rotation);
    for (let i = 0; i < 12; i++) if (i % 4 !== 3) Minv[i] *= t.scale;
    nearArr(Array.from(mat4Mul(M, Minv)), I16, 1e-9, 'M·M⁻¹');
  }
});

test('camera rig at rest: recentre:false with a focus is the identity (the capture does not move)', () => {
  const f = [0.3, -0.1, 1.68];
  const M = pivotMatrix({ yaw: 0, pitch: 0, scale: 1, focus: f, orbitCentre: f });
  nearArr(Array.from(M), I16, 1e-12, 'M');
  // …and while orbiting, the focus is the fixed point.
  const R = pivotMatrix({ yaw: 30, pitch: 10, scale: 1, focus: f, orbitCentre: f });
  nearArr(transformPoint(R, ...f), f, 1e-12, 'focus');
});

test('RenderView plumbing: eyes under inverse(pivot) see exactly what a pivoted splat shows fixed eyes', () => {
  // RenderView.updateTransforms: viewInvOff = parentWorld · viewInv, viewOff = inverse(that).
  // Moving-eyes: parent = M⁻¹, content point p. Moving-content (SceneViewer): no parent, M·p.
  const P = perspectiveOffAxis(-0.06, 0.04, 0.03, -0.03, 0.05, 50);
  const eye = poseMatrix([0.031, 0.01, 0.5], [0, 0.05, 0, Math.sqrt(1 - 0.0025)]);
  for (const s of POSES) {
    const M = pivotMatrix(s);
    const Minv = mat4Invert(M);
    const viewOff = mat4Invert(mat4Mul(Minv, eye));
    const viewFixed = mat4Invert(eye);
    for (const p of [[0, 0, 0], [1, 2, -3], [-0.4, 0.2, 0.9], s.focus]) {
      const a = transformPoint(mat4Mul(P, viewOff), ...p);
      const q = transformPoint(M, ...p);
      const b = transformPoint(mat4Mul(P, viewFixed), ...q);
      nearArr(a, b, 1e-9, `clip of ${p}`);
    }
  }
});

test('quatFromMatrix round-trips poseMatrix', () => {
  for (const q0 of [[0, 0, 0, 1], [1, 0, 0, 0], [0.2, -0.4, 0.1, Math.sqrt(1 - 0.21)], [0, 0.7071067811865476, 0, 0.7071067811865476]]) {
    const q = quatFromMatrix(poseMatrix([1, 2, 3], q0));
    const sign = Math.sign(q[3] || q[0]) === Math.sign(q0[3] || q0[0]) ? 1 : -1;
    nearArr(q.map((v) => v * sign), q0, 1e-9, 'q');
  }
});

test('fitScale is SceneViewer.fitTo’s scale, for every fit mode', () => {
  installDom();
  const { THREE } = makeTHREE();
  for (const fit of ['contain', 'height', 'cover', 'none']) {
    for (const [w, h] of [[400, 400], [640, 360], [300, 500]]) {
      for (const e of [[1, 1, 1], [127.6, 39.0, 69.4], [0.2, 0.5, 1.5]]) {
        const canvas = makeCanvas(w, h);
        const v = new SceneViewer(THREE, canvas, { fit, orbit: false, virtualDisplayHeight: 0.18 });
        v.fitTo([0, 0, 0], e);
        const s = fitScale({ extent: e, fit, margin: 0.8, vH: 0.18, aspect: w / h });
        assert.equal(s, v._fitScale, `${fit} ${w}x${h} ${e}`);
        v.dispose();
      }
    }
  }
});

// ── 6. sources, picking, view path ──────────────────────────────────────────────────────────

test('engineFormatFor routes by magic (bytes) or extension (URL), and refuses what the engine cannot read', () => {
  const sog = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0]);
  const ply = new TextEncoder().encode('ply\nformat');
  assert.deepEqual(engineFormatFor(null, sog), { ext: 'sog', streamed: false });
  assert.deepEqual(engineFormatFor(null, ply), { ext: 'ply', streamed: false });
  assert.equal(engineFormatFor(null, new Uint8Array([0x1f, 0x8b, 0, 0])), null, '.spz is Spark-only');
  assert.deepEqual(engineFormatFor('https://x/a/b.sog?v=2'), { ext: 'sog', streamed: false });
  assert.deepEqual(engineFormatFor('https://x/scene/lod-meta.json'), { ext: 'json', streamed: true });
  assert.equal(engineFormatFor('https://x/a.splat'), null);
});

test('nearestCentreToRay prefers the nearest centre INSIDE the cone over a closer-angled far one', () => {
  const xyz = new Float32Array([
    0.001, 0, -5, // nearly on the ray, far
    0.01, 0, -1, // inside a 0.02 cone, near → wins
    3, 0, -1, // way off
  ]);
  assert.deepEqual(Array.from(nearestCentreToRay(xyz, [0, 0, 0], [0, 0, -1])), [0.01, 0, -1].map((v) => Math.fround(v)));
  assert.equal(nearestCentreToRay(new Float32Array([0, 0, 5]), [0, 0, 0], [0, 0, -1]), null, 'behind the eye');
});

test('pickViewPath: RenderView when the engine has it, N cameras when it does not', () => {
  class Camera {}
  Object.defineProperty(Camera.prototype, 'xrViews', { get() { return null; }, set() {} });
  assert.equal(pickViewPath({ RenderView: class {}, Camera }), 'renderview');
  assert.equal(pickViewPath({ Camera }), 'cameras');
  assert.equal(pickViewPath({ RenderView: class {}, Camera: class {} }), 'cameras');
  assert.equal(pickViewPath({ RenderView: class {}, Camera }, 'cameras'), 'cameras', 'forced');
});

// ── 7. the cloud walkers both backends share ────────────────────────────────────────────────

test('sampleCloudCentres drops haze and keeps the rest, in order', () => {
  const xyz = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const got = sampleCloudCentres(3, centresVisitor(xyz, new Float32Array([0.9, 0.01, 0.5])));
  assert.deepEqual(Array.from(got), [1, 2, 3, 7, 8, 9]);
  assert.deepEqual(Array.from(sampleCloudCentres(3, centresVisitor(xyz))), Array.from(xyz), 'no opacity = no filter');
});

test('sampleCloudRestSpace strides above RIG_SAMPLE_CAP and keeps only what is in front of the lens', () => {
  const n = RIG_SAMPLE_CAP * 2 + 10;
  const xyz = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    xyz[i * 3] = 0.1;
    xyz[i * 3 + 1] = -0.2;
    xyz[i * 3 + 2] = i % 2 ? 2 : -1; // odd = in front, even = behind
  }
  const s = sampleCloudRestSpace(n, centresVisitor(xyz), null);
  // stride 3 → indices 0,3,6,…; only the odd ones are in front.
  assert.ok(s.n > 0 && s.n < RIG_SAMPLE_CAP, `n=${s.n}`);
  near(s.tx[0], 0.05, 1e-6, 'x/z');
  near(s.ty[0], -0.1, 1e-6, 'y/z');
  near(s.invz[0], 0.5, 1e-6, '1/z');
});

// ── 8. camera rig without three ─────────────────────────────────────────────────────────────

test('cameraRigFromPose builds the byte-identical descriptor cameraRigFromCamera does', () => {
  const THREE = {
    Vector3: class { set(x, y, z) { Object.assign(this, { x, y, z }); return this; } },
    Quaternion: class { set(x, y, z, w) { Object.assign(this, { x, y, z, w }); return this; } },
    MathUtils: { DEG2RAD: Math.PI / 180, degToRad: (d) => d * (Math.PI / 180) }, // three's own definition
  };
  const pose = { p: [0.25, -1.5, 3], q: [0.1, 0.2, -0.3, Math.sqrt(1 - 0.14)] };
  for (const fov of [21.997559456757255, 35, 60, 90.5]) {
    const cam = {
      fov,
      updateMatrixWorld() {},
      matrixWorld: { decompose: (p, q, s) => (p.set(...pose.p), q.set(...pose.q), s.set(1, 1, 1)) },
    };
    for (const o of [{}, { convergence: 1.683 }, { convergence: 2, ipdFactor: 0.5, parallaxFactor: 0.7, metersToVirtual: 2 }, { attach: true, convergence: 0.8 }]) {
      const a = cameraRigFromCamera(THREE, cam, o);
      const b = cameraRigFromPose(
        { position: { x: pose.p[0], y: pose.p[1], z: pose.p[2] }, orientation: { x: pose.q[0], y: pose.q[1], z: pose.q[2], w: pose.q[3] }, fov },
        o,
      );
      assert.equal(JSON.stringify(b), JSON.stringify(a), `fov ${fov} ${JSON.stringify(o)}`);
    }
  }
});

// ── 9. the handle before the engine arrives ─────────────────────────────────────────────────

test('attachPlayCanvasSplat replays calls made before it loaded — exclude() reaches the layer', async () => {
  installDom();
  globalThis.Blob ??= class {};
  const canvas = makeCanvas(320, 180);
  const excluded = [];
  const wall = {
    supported: true,
    addScene: () => ({ exclude: (el) => excluded.push(el), unexclude() {}, remove() {}, setViewRig() {} }),
  };
  // An engine whose device never arrives: everything synchronous runs, nothing GPU-side does.
  const pc = { createGraphicsDevice: () => new Promise(() => {}) };
  const out = {};
  const el = { id: 'buy' };
  attachPlayCanvasSplat(out, wall, canvas, 'x.sog', { playcanvas: pc }, [['exclude', [el]], ['setPose', [{ yaw: 20 }]]]);
  assert.deepEqual(excluded, [el]);
  assert.equal(out.viewer.getPose().yaw, 20);
  assert.equal(out.backend, 'playcanvas');
  assert.equal(canvas.width, 640, 'SBS buffer: double width in 3D');
  assert.equal(out.pick(10, 10), null, 'nothing to pick before load');
  out.remove();
});

test('a remove() queued before load disposes instead of booting the engine', async () => {
  installDom();
  const canvas = makeCanvas(320, 180);
  let booted = 0;
  const pc = {
    createGraphicsDevice: () => {
      booted++;
      return new Promise(() => {});
    },
  };
  const out = {};
  const r = await attachPlayCanvasSplat(out, null, canvas, 'x.sog', { playcanvas: pc }, [['remove', []]]);
  assert.equal(r, out, 'the load promise still resolves to the handle');
  assert.equal('ready' in out, false, 'attach never writes out.ready — ./splat owns it');
  assert.equal(booted, 0);
  assert.equal(out.viewer._disposed, true);
});

// ── 10. engine bootstrap, against a recording fake of the engine ────────────────────────────

/** Just enough of `playcanvas` for attachEngine, recording what the adapter does to it. */
function makeFakePc() {
  const rec = { entities: [], resolution: 0, fillMode: 0, chunks: new Map(), deviceOpts: null, started: 0, removed: [], queue: [], meshInstances: [] };
  let current = null; // the engine's global "current app" — the trap the adapter must avoid
  class Entity {
    constructor(name, app = current) {
      this.name = name;
      this.app = app;
      this.children = [];
      this.enabled = true;
      rec.entities.push(this);
    }
    destroy() {
      this.destroyed = true;
    }
    addChild(c) {
      this.children.push(c);
      c.parent = this;
    }
    findComponents(type) {
      const found = [];
      const walk = (e) => {
        if (e[type]) found.push(e[type]);
        for (const c of e.children || []) walk(c);
      };
      walk(this);
      return found;
    }
    addComponent(type, data) {
      if (type === 'camera') this.camera = { layers: [0, 1, 2, 4, 3], ...data, camera: { setXrProperties() {} } };
      if (type === 'gsplat') {
        const params = new Map();
        this.gsplat = {
          ...data,
          workBufferUpdate: 0,
          modifier: null,
          setParameter: (n, v) => params.set(n, v),
          getParameter: (n) => params.get(n),
          deleteParameter: (n) => params.delete(n),
          setWorkBufferModifier(m) {
            this.modifier = m;
          },
        };
      }
    }
    setLocalPosition() {}
    setLocalRotation() {}
    setLocalScale() {}
    setLocalEulerAngles(x, y, z) {
      this.euler = [x, y, z];
    }
  }
  class AppBase {
    constructor(canvas) {
      this.canvas = canvas;
      this.root = new Entity('root', this);
      const tileChunks = (rec.tileChunks = new Map());
      const tileParams = (rec.tileParams = new Map());
      const material = {
        getShaderChunks: () => ({ set: (k, v) => tileChunks.set(k, v), delete: (k) => tileChunks.delete(k), get: (k) => tileChunks.get(k) }),
        setParameter: (n, v) => tileParams.set(n, v),
        update() {},
      };
      this.scene = { gsplat: { minPixelSize: 2, alphaClipForward: 1 / 255, material } };
      this.resolutionMode = 'fixed';
      this.scene.layers = { getLayerById: (id) => ({ id, addMeshInstances: (mis) => rec.meshInstances.push(...mis) }) };
      this.graphicsDevice = {};
      this.assets = {
        add() {},
        remove: (a) => rec.removed.push(a),
        load: (a) => {
          a.resource = rec.queue.length ? rec.queue.shift() : rec.resource;
          queueMicrotask(() => a._ready?.(a));
        },
      };
      current = this;
    }
    init(o) {
      this.opts = o;
      current = this;
    }
    setCanvasResolution() {
      rec.resolution++;
    }
    setCanvasFillMode() {
      rec.fillMode++;
    }
    requestAnimationFrame() {
      rec.engineRaf = (rec.engineRaf || 0) + 1;
    }
    start() {
      rec.started++;
    }
    tick() {}
    destroy() {}
  }
  class Camera {}
  Object.defineProperty(Camera.prototype, 'xrViews', { get() { return null; }, set() {} });
  const pc = {
    DEVICETYPE_WEBGL2: 'webgl2',
    RESOLUTION_FIXED: 'fixed',
    SHADERLANGUAGE_GLSL: 'glsl',
    TONEMAP_NONE: 6,
    TONEMAP_NEUTRAL: 9,
    PIXELFORMAT_RGBA8: 'rgba8',
    TEXTURETYPE_RGBE: 'rgbe',
    TEXTUREPROJECTION_EQUIRECT: 'equirect',
    ADDRESS_REPEAT: 'repeat',
    ADDRESS_CLAMP_TO_EDGE: 'clamp',
    Texture: class { constructor(device, o) { this.o = o; } destroy() { this.destroyed = true; } },
    EnvLighting: {
      generateLightingSource: () => ({ destroy() {} }),
      generateAtlas: () => ({ isAtlas: true, destroy() { this.destroyed = true; } }),
    },
    createGraphicsDevice: async (canvas, o) => ((rec.deviceOpts = o), { canvas }),
    AppOptions: class {},
    AppBase,
    Entity,
    Camera,
    RenderView: class {},
    Asset: class {
      constructor(name, type, file) {
        Object.assign(this, { name, type, file });
        rec.assetFile = file;
      }
      ready(cb) {
        this._ready = cb;
      }
      once() {}
      unload() {
        this.unloaded = true;
      }
    },
    WORKBUFFER_UPDATE_ONCE: 1,
    WORKBUFFER_UPDATE_ALWAYS: 2,
    GraphNode: class { constructor(name) { this.name = name; } },
    Mesh: class {
      setPositions(p) { this.positions = p; }
      setUvs(i, u) { this.uvs = u; }
      setIndices(i) { this.indices = i; }
      update() {}
    },
    ShaderMaterial: class {
      constructor(desc) {
        this.desc = desc;
        this.params = new Map();
      }
      setParameter(n, v) { this.params.set(n, v); }
      update() {}
    },
    BlendState: class { constructor(...a) { this.args = a; } },
    MeshInstance: class { constructor(mesh, material, node) { Object.assign(this, { mesh, material, node, visible: true }); } },
    SEMANTIC_POSITION: 'POSITION',
    SEMANTIC_TEXCOORD0: 'TEXCOORD0',
    BLENDEQUATION_ADD: 'ADD',
    BLENDMODE_ZERO: 'ZERO',
    BLENDMODE_SRC_ALPHA: 'SRC_ALPHA',
    CULLFACE_NONE: 'NONE',
    LAYERID_UI: 4,
    LAYERID_SKYBOX: 2,
    Color: class { constructor(...a) { this.v = a; } },
    CameraComponentSystem: 'cam',
    GSplatComponentSystem: 'gsplat',
    TextureHandler: 'tex',
    GSplatHandler: 'gsh',
    RenderComponentSystem: 'render',
    LightComponentSystem: 'light',
    AnimComponentSystem: 'anim',
    ContainerHandler: 'container',
    ShaderChunks: {
      get: () => ({
        get: (k) => (k === 'gsplatCornerVS' ? CORNER_2_22_3 : k === 'gsplatCommonVS' ? COMMON_2_22_3 : ''),
        set: (k, v) => rec.chunks.set(k, v),
      }),
    },
  };
  return { pc, rec, makeOtherApp: () => new AppBase({}) };
}

test('attachEngine: our own device, AppBase with no xr/input, engine rAF off, canvas never resized', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  const v = new (await import('../js/inline3d-splat-playcanvas.js')).PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false });
  const app = await v.attachEngine(pc, { perf: playcanvasPerfSettings('balanced') });
  assert.deepEqual(rec.deviceOpts.deviceTypes, ['webgl2']);
  assert.equal(rec.deviceOpts.xrCompatible, false);
  assert.equal(rec.deviceOpts.alpha, true);
  assert.equal(rec.deviceOpts.premultipliedAlpha, true);
  assert.equal(rec.deviceOpts.preserveDrawingBuffer, false);
  assert.deepEqual(app.opts.componentSystems, ['cam', 'gsplat', 'render', 'light', 'anim'], 'splat + glTF-with-animation; no xr, no input');
  assert.deepEqual(app.opts.resourceHandlers, ['tex', 'gsh', 'container']);
  assert.equal(app.opts.xr, undefined);
  assert.equal(app.opts.mouse, undefined);
  assert.equal(rec.resolution, 0, 'setCanvasResolution would write a NaN buffer width without sizes');
  assert.equal(rec.fillMode, 0, 'setCanvasFillMode would write inline style.width');
  app.requestAnimationFrame();
  assert.equal(rec.engineRaf, undefined, 'the engine’s own rAF is a no-op; the SDK frame drives tick()');
  assert.match(rec.chunks.get('gsplatCornerVS'), /dxrFocalY/, 'footprint fix applied');
  assert.match(rec.chunks.get('gsplatCommonVS'), /dxrQuadExtent/, 'balanced quad extent applied');
  assert.equal(app.scene.gsplat.minPixelSize, 0);
  assert.equal(v.eye.camera.toneMapping, 6, 'tonemap NONE: splat colours go out as stored');
  assert.equal(rec.started, 1);
  v.dispose();
});

test('every engine Entity belongs to ITS tile’s app, never the engine’s global current app', async () => {
  installDom();
  const { pc, rec, makeOtherApp } = makeFakePc();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false });
  const app = await v.attachEngine(pc, { perf: playcanvasPerfSettings(undefined) });
  makeOtherApp(); // a second tile boots and becomes the engine's "current" app
  v.addSplatAsset({});
  const ours = rec.entities.filter((e) => e.name.startsWith('inline3d-'));
  assert.ok(ours.length >= 3, ours.map((e) => e.name).join());
  for (const e of ours) assert.equal(e.app, app, `${e.name} is on the wrong app`);
  assert.deepEqual(v.splat.euler, [180, 0, 0], 'the OpenCV → GL flip');
  v.dispose();
});

test('perf:false leaves the engine’s gsplat params and shader chunks untouched', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false });
  const app = await v.attachEngine(pc, { perf: playcanvasPerfSettings(false) });
  assert.equal(app.scene.gsplat.minPixelSize, 2);
  assert.equal(rec.chunks.has('gsplatCommonVS'), false);
  assert.equal(rec.chunks.has('gsplatCornerVS'), true, 'the footprint FIX is not a perf knob');
  v.dispose();
});

test('frustumFromProjection: an infinite-far projection gives a large FINITE far, never -Infinity/NaN', () => {
  // three/WebXR infinite form: P[10] = -1, P[14] = -2·near.
  const P = perspectiveFov(40, 1.5, 0.05, 100);
  P[10] = -1;
  P[14] = -2 * 0.05;
  const f = frustumFromProjection(P);
  assert.ok(Number.isFinite(f.farClip) && f.farClip >= 1000, `far ${f.farClip}`);
  near(f.nearClip, 0.05, 1e-12, 'near still recovered');
  near(f.fov, 40, 1e-9, 'fov still recovered');
});


// ── 11. review fixes ────────────────────────────────────────────────────────────────────────

test('onFocusChange assigned on the stub BEFORE the adapter loads is the one that fires', () => {
  installDom();
  const seen = [];
  const out = { onFocusChange: (p) => seen.push(p) }; // what ./splat's stub holds
  const pc = { createGraphicsDevice: () => new Promise(() => {}) };
  attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'x.sog', { playcanvas: pc }, []);
  out.viewer.setFocus([0.5, 0.25, -1], { snap: true });
  assert.equal(seen.length, 1, 'the pre-load callback survived attach');
  assert.deepEqual(seen[0], [0.5, -0.25, 1], 'reported in the splat’s own (unflipped) space');
  const later = [];
  out.onFocusChange = (p) => later.push(p);
  out.viewer.setFocus([0, 0, 0], { snap: true });
  assert.equal(later.length, 1, 'reassigning after load still works');
  assert.equal(seen.length, 1);
  out.remove();
});

test('./splat stub carries an onFocusChange slot; the adapter never writes out.ready (source check)', async () => {
  const fs = await import('node:fs');
  const splat = (fs.readFileSync(new URL('../js/inline3d-splat.js', import.meta.url), 'utf8') +
    // the engine:'playcanvas' handle lives in its own module since ./splat/playcanvas
    fs.readFileSync(new URL('../js/inline3d-splat-deferred.js', import.meta.url), 'utf8'));
  const stub = splat.slice(splat.indexOf('function addSplatDeferred'));
  assert.match(stub, /onFocusChange: null,/);
  assert.equal((stub.match(/out\.ready =/g) || []).length, 1, 'one owner of ready');
  const pcSrc = fs.readFileSync(new URL('../js/inline3d-splat-playcanvas.js', import.meta.url), 'utf8');
  assert.equal(/out\.ready\s*=/.test(pcSrc), false);
});

/** A GSplatOctreeResource as the engine hands it back: data.tree already nulled, aabb set. */
function fakeOctree({ camera } = {}) {
  return {
    octree: { nodes: [] },
    numSplats: 294912,
    aabb: { center: { x: 1, y: 2, z: 3 }, halfExtents: { x: 10, y: 5, z: 20 } },
    data: { version: 1, count: 516096, lodLevels: 3, tree: null, ...(camera ? { camera } : {}) },
  };
}

test('describeResource: a Streamed SOG frames from the octree bound and counts its finest level', () => {
  const d = describeResource(fakeOctree());
  assert.equal(d.kind, 'streamed');
  assert.equal(d.numSplats, 294912);
  assert.deepEqual(d.bounds, { center: [1, 2, 3], extent: [20, 10, 40] });
  assert.equal(describeResource({ gsplatData: { numSplats: 7, meta: { a: 1 } } }).kind, 'flat');
  assert.equal(describeResource(null).kind, null);
});

test('a Streamed SOG through the adapter: framed (not model scale); pick is nearest RESIDENT chunk centre', async (t) => {
  installDom();
  const warn = t.mock.method(console, 'warn', () => {});
  const { pc, rec } = makeFakePc();
  rec.resource = fakeOctree();
  const out = {};
  const canvas = makeCanvas(320, 180);
  await attachPlayCanvasSplat(out, null, canvas, 'https://x/scene/lod-meta.json', { playcanvas: pc, focusInput: false }, []);
  assert.equal(out.mesh.numSplats, 294912);
  assert.equal(out.rig.type, 'display');
  assert.deepEqual(out.frame, { center: [1, -2, -3], extent: [20, 10, 40] }, 'the flip applies to the bound');
  assert.notEqual(out.viewer._fitScale, 1, 'fitTo ran — not UNFRAMED at model scale');
  assert.ok(!warn.mock.calls.some((c) => /UNFRAMED/.test(String(c.arguments[0]))));
  assert.equal(out.pick(160, 90), null, 'nothing resident yet');
  // Two chunks become resident; the pick walks them.
  rec.resource.octree.fileResources = new Map([
    [0, { centers: new Float32Array([5, 5, 5]) }],
    [1, { centers: new Float32Array([1, 2, 3 + 0.001]) }],
  ]);
  assert.ok(out.pick(160, 90), 'picked a resident centre');
  out.remove();
});

test('a Streamed SOG with a top-level lod-meta camera block goes on the camera rig', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = fakeOctree({
    camera: {
      convention: 'opencv',
      rest: { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
      intrinsics: { fx: 1000, fy: 1000, cx: 640, cy: 360, width: 1280, height: 720 },
      focus: { point: [0, 0, 2] },
    },
  });
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'https://x/lod-meta.json', { playcanvas: pc, focusInput: false }, []);
  assert.equal(out.rig.type, 'camera');
  assert.equal(out.rig.intrinsicsSource, 'block', 'not the 28 mm fallback');
  assert.equal(out.camera.intrinsics.fx, 1000);
  out.remove();
});

test('readCloud strides at copy time: ≤ FRAME_SAMPLE_CAP splats kept, 16 B each, opacity aligned', async () => {
  const N = 1179648;
  const centers = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) centers[i * 3] = i;
  const w = 1024, h = Math.ceil(N / w);
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < N; i++) px[i * 4 + 3] = i % 256;
  const res = {
    centers,
    gsplatData: { numSplats: N, isSog: true, meta: { version: 2 }, sh0: { width: w, height: h, read: async () => px } },
  };
  const c = await readCloud(res);
  assert.equal(c.sourceTotal, N);
  assert.equal(c.stride, 6);
  assert.equal(c.total, 196608);
  assert.equal(c.xyz.length, 196608 * 3);
  assert.equal(c.xyz.byteLength + c.opacity.byteLength, 196608 * 16, '≈3.1 MB, was 18.9 MB for the full copy');
  assert.equal(c.xyz[3], 6, 'second kept splat is source index 6');
  near(c.opacity[1], (6 % 256) / 255, 1e-7, 'opacity follows the same stride');
  assert.equal(await readCloud(fakeOctree()), null, 'a Streamed SOG has no flat cloud');
});

test('sampleCloudCentres honours a cap (the pick set uses RIG_SAMPLE_CAP)', () => {
  const n = 100000;
  const xyz = new Float32Array(n * 3);
  const s = sampleCloudCentres(n, centresVisitor(xyz), { cap: RIG_SAMPLE_CAP });
  assert.equal(s.length / 3, Math.ceil(n / Math.ceil(n / RIG_SAMPLE_CAP)));
});

// ── 12. shared viewer constants, and the two viewers side by side ───────────────────────────

test('the viewer constants both backends read are pinned (values from SceneViewer 1.7)', async () => {
  const S = await import('../js/inline3d-splat-shared.js');
  assert.equal(S.IDLE_DELAY_MS, 2500);
  assert.equal(S.FOCUS_EASE, 0.18);
  assert.equal(S.DEFAULT_DEPTH_LIMIT, 4.0);
  assert.equal(S.DAMP_BASE, 0.001);
  assert.equal(S.MAX_DT_S, 0.1);
  assert.deepEqual(S.PITCH_LIMIT, [-60, 60]);
  assert.equal(S.DRAG_DEG_PER_TILE, 180);
  assert.deepEqual([S.WHEEL_LINE_PX, S.WHEEL_PAGE_PX, S.WHEEL_MAX_PX, S.ZOOM_PER_PX], [33, 400, 120, 0.001]);
  assert.deepEqual([S.ZOOM_MIN, S.ZOOM_MAX], [0.2, 6]);
  assert.deepEqual([S.MONO_FOV, S.MONO_NEAR, S.MONO_FAR, S.CAPTURE_FAR], [35, 0.001, 1000, 5000]);
});

test('SceneViewer and the PlayCanvas adapter keep NO private copy of a tuning constant (source check)', async () => {
  const fs = await import('node:fs');
  for (const f of ['inline3d-viewer.js', 'inline3d-splat-playcanvas.js']) {
    const src = fs.readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8');
    for (const name of ['IDLE_DELAY_MS', 'FOCUS_EASE', 'WHEEL_LINE_PX', 'ZOOM_PER_PX', 'ZOOM_MIN', 'ZOOM_MAX']) {
      assert.equal(new RegExp(`^const ${name}\\b`, 'm').test(src), false, `${f} redefines ${name}`);
    }
    assert.match(src, /from '\.\/inline3d-splat-shared\.js'/);
  }
});

test('behavioural trace: SceneViewer and PlayCanvasSplatViewer move identically (fit, focus ease, wheel, idle spin, setPose/resetPose)', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { THREE } = makeTHREE();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const opts = { virtualDisplayHeight: 0.18, fit: 'contain', margin: 0.75, fitSweep: true, depthLimit: 3, idleSpin: 8 };
  const sv = new SceneViewer(THREE, makeCanvas(640, 360), { ...opts, orbit: true });
  const pv = new PlayCanvasSplatViewer(makeCanvas(640, 360), { ...opts, orbit: true });
  const snap = (v) => JSON.stringify({ pose: v.getPose(), target: v.getPose({ target: true }), focus: v.getFocus(), fit: v._fitScale, bounds: v.getSubjectBounds() });
  const both = (fn) => { fn(sv); fn(pv); };
  const step = (ms, what) => { T += ms; sv._tick(); pv._tick(); assert.equal(snap(pv), snap(sv), what); };
  both((v) => v.fitTo([0.2, 0.1, -0.3], [1.2, 0.6, 2.0]));
  step(16, 'after fitTo');
  both((v) => v.setFocus([0.5, 0.25, -1]));
  for (let i = 0; i < 30; i++) step(16, `focus ease frame ${i}`);
  both((v) => v._onWheel({ deltaY: 100, deltaMode: 0, preventDefault() {} }));
  both((v) => v._onWheel({ deltaY: -3, deltaMode: 1, preventDefault() {} }));
  for (let i = 0; i < 20; i++) step(16, `wheel ease frame ${i}`);
  both((v) => v.setPose({ yaw: 30, pitch: 80, zoom: 9, depthOffset: 0.02 })); // pitch + zoom clamp
  step(16, 'setPose snap + clamps');
  step(3000, 'idle delay passes');
  for (let i = 0; i < 20; i++) step(16, `idle spin frame ${i}`);
  both((v) => v.resetPose());
  step(16, 'resetPose');
  sv.dispose();
  pv.dispose();
});

// ── 13. setSource: swap the asset, crossfading ──────────────────────────────────────────────

/** A flat (non-streamed) resource with a small grid of centres, offset so two differ. */
function fakeFlat(n, off) {
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    c[i * 3] = off + (i % 10) * 0.1;
    c[i * 3 + 1] = off + (Math.floor(i / 10) % 10) * 0.1;
    c[i * 3 + 2] = off + 2 + Math.floor(i / 100) * 0.1;
  }
  return { centers: c, gsplatData: { numSplats: n, meta: {} } };
}
const settle = async (cond) => {
  for (let i = 0; i < 50 && !cond(); i++) await new Promise((r) => setTimeout(r, 0));
  assert.ok(cond(), 'condition never became true');
};

test('setSource crossfade FALLBACK (no frame copy): coverage-linear exponents 0→1 / 1→0, old released after; rig re-runs; pose kept', async (t) => {
  installDom();
  const K = 'dxrFx_xfade_k';
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  rec.queue = [fakeFlat(600, 0), fakeFlat(600, 5)];
  const out = {};
  const seen = [];
  out.onFocusChange = (p) => seen.push(p);
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, []);
  const e1 = out.mesh.entity;
  const a1 = out.mesh.asset;
  const frame1 = JSON.stringify(out.frame);
  out.setPose({ yaw: 20 });
  seen.length = 0;
  const done = out.setSource('b.sog', { fadeMs: 100 });
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  await settle(() => e1.gsplat.getParameter(K) === 1);
  assert.equal(e2.gsplat.getParameter(K), 0, 'the new asset starts invisible');
  assert.match(e2.gsplat.modifier.glsl, /1\.0 - pow\(max\(1\.0 - col\.a, 0\.0200\), dxrFx_xfade_k\)/, 'alpha remapped, not scaled');
  assert.match(e2.gsplat.modifier.glsl, /if \(dxrFx_xfade_k >= 1\.0\) return;/, 'k = 1 leaves alpha untouched');
  assert.equal(e2.gsplat.workBufferUpdate, 2, 'work buffer re-rendered every frame while fading');
  // The clock starts on the second tick (the first frame builds the new work buffer): a slow
  // first frame must not eat the fade.
  T += 800; // a slow build frame
  out.viewer._tick();
  assert.equal(e2.gsplat.getParameter(K), 0, 'still 0 after the build frame');
  out.viewer._tick(); // clock starts here
  assert.equal(e2.gsplat.getParameter(K), 0);
  T += 50;
  out.viewer._tick();
  near(e2.gsplat.getParameter(K), coverageExponent(0.5), 1e-9, 'half way in');
  near(e1.gsplat.getParameter(K), coverageExponent(0.5), 1e-9, 'half way out');
  T += 60;
  out.viewer._tick();
  await done;
  assert.equal(e2.gsplat.modifier, null, 'fade modifier removed from the survivor');
  assert.equal(e2.gsplat.workBufferUpdate, 1, 'one clean re-render without it');
  assert.equal(e1.enabled, false, 'old one hidden at once');
  for (let i = 0; i < 4; i++) {
    T += 16;
    out.viewer._tick();
  }
  assert.equal(e1.destroyed, true, 'old entity destroyed a few frames later');
  assert.ok(rec.removed.includes(a1) && a1.unloaded, 'old asset released');
  assert.notEqual(JSON.stringify(out.frame), frame1, 'the waterfall re-ran for the new file');
  assert.ok(seen.length > 0, 'onFocusChange fired for the new focus');
  assert.equal(out.viewer.getPose().yaw, 20, 'pose kept');
  out.remove();
});

test('setSource: fadeMs 0 swaps at once; resetPose:true resets; a Spark-only format rejects', async (t) => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.queue = [fakeFlat(300, 0), fakeFlat(300, 3)];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  const e1 = out.mesh.entity;
  out.setPose({ yaw: 33 });
  await out.setSource('b.sog', { resetPose: true });
  assert.notEqual(out.mesh.entity, e1);
  assert.equal(e1.enabled, false);
  assert.equal(out.mesh.entity.gsplat.modifier, null, 'no fade machinery for a cut');
  assert.equal(out.viewer.getPose().yaw, 0);
  await assert.rejects(out.setSource('c.spz'), /reads \.sog, \.ply/);
  out.remove();
});

test('setSource crossfade = FRAME_SNAPSHOT: capture on the next drawn frame, old released at once, lerp 1→0, new asset untouched', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  pc.Texture = class { constructor(d, o) { this.o = o; } destroy() { this.destroyed = true; } };
  pc.RenderTarget = class { constructor(o) { this.o = o; } destroy() {} };
  Object.assign(pc, { PIXELFORMAT_RGBA8: 7, FILTER_NEAREST: 0, ADDRESS_CLAMP_TO_EDGE: 1, BLENDMODE_ONE: 'ONE', BLENDMODE_ONE_MINUS_SRC_ALPHA: 'OMSA' });
  rec.queue = [fakeFlat(600, 0), fakeFlat(600, 5)];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, []);
  const copies = [];
  out.viewer.app.graphicsDevice.copyRenderTarget = (src, dst, color, depth) => (copies.push({ src, dst, color, depth }), true);
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { fadeMs: 100 });
  await settle(() => out.viewer._captureWaiters.length === 1);
  assert.equal(out.mesh.entity, e1, 'nothing of the new asset before the capture');
  out.viewer._afterTick(); // a frame was drawn
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  assert.equal(copies.length, 1);
  assert.deepEqual([copies[0].src, copies[0].color, copies[0].depth], [null, true, false], 'back buffer → texture, colour only');
  assert.equal(copies[0].dst.o.colorBuffer.o.width, out.viewer.canvas.width, 'capture = the whole buffer');
  const parts = rec.meshInstances.filter((mi) => /Snapshot/.test(mi.material.desc.uniqueName));
  assert.equal(parts.length, 2, 'scale + add quads');
  assert.deepEqual(parts[0].material.blendState.args, [true, 'ADD', 'ZERO', 'SRC_ALPHA', 'ADD', 'ZERO', 'SRC_ALPHA'], 'dst *= 1 − α, colour and alpha');
  assert.deepEqual(parts[1].material.blendState.args, [true, 'ADD', 'ONE', 'ONE', 'ADD', 'ONE', 'ONE'], 'dst += α·A');
  assert.ok(parts.every((mi) => mi.drawOrder < 0), 'under the feather');
  assert.ok(parts.every((mi) => mi.visible), 'overlay up in the same task as the swap');
  assert.equal(parts[1].material.params.get('dxrSnapAlpha'), 1);
  assert.equal(e1.enabled, false, 'the snapshot shows the old asset: released at once');
  assert.equal(e2.gsplat.modifier, null, 'the new asset is drawn untouched (no work-buffer modifier)');
  out.viewer._tick(); // build frame
  T += 800;
  out.viewer._tick(); // clock starts
  assert.equal(parts[1].material.params.get('dxrSnapAlpha'), 1);
  T += 25;
  out.viewer._tick();
  near(parts[1].material.params.get('dxrSnapAlpha'), 0.75, 1e-9, 'linear');
  T += 100;
  out.viewer._tick();
  await done;
  assert.ok(parts.every((mi) => !mi.visible), 'overlay hidden at the end');
  assert.equal(e2.gsplat.modifier, null);
  out.remove();
});

test('FRAME_SNAPSHOT: a buffer resize mid-fade ends the fade (the capture no longer fits)', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  pc.Texture = class { destroy() {} };
  pc.RenderTarget = class { destroy() {} };
  rec.queue = [fakeFlat(300, 0), fakeFlat(300, 5)];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, []);
  out.viewer.app.graphicsDevice.copyRenderTarget = () => true;
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { fadeMs: 1000 });
  await settle(() => out.viewer._captureWaiters.length === 1);
  out.viewer._afterTick();
  await settle(() => out.mesh.entity !== e1);
  out.viewer._tick();
  out.viewer._tick();
  out.viewer.canvas.width = 999; // a resize / 2D↔3D switch
  T += 10;
  out.viewer._tick();
  await done;
  assert.ok(rec.meshInstances.filter((mi) => /Snapshot/.test(mi.material.desc.uniqueName)).every((mi) => !mi.visible));
  out.remove();
});

test('coverageExponent: exact ends, monotonic, inverts coverage 1 − e^{−kL}', () => {
  assert.equal(coverageExponent(0), 0);
  assert.equal(coverageExponent(-1), 0);
  assert.equal(coverageExponent(1), 1);
  assert.equal(coverageExponent(2), 1);
  let prev = 0;
  for (let c = 0.05; c < 1; c += 0.05) {
    const k = coverageExponent(c, 5);
    assert.ok(k > prev && k < 1);
    near((1 - Math.exp(-k * 5)) / (1 - Math.exp(-5)), c, 1e-12, 'coverage recovered');
    prev = k;
  }
});

test('reveal: installed at its START state before the first frame, played once woven, then removed', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  rec.queue = [fakeFlat(600, 0)];
  const out = {};
  let woven;
  out.firstWoven = new Promise((r) => (woven = r));
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0, reveal: { type: 'sweep', durationMs: 100, easing: 'linear' } }, []);
  assert.match(rec.tileChunks.get('gsplatModifyVS'), /dxrFx_sweep_color/, 'tile chunk up before any frame');
  assert.equal(rec.tileParams.get('dxrFx_sweep_amount'), 0, 'at its start state: nothing shows');
  for (let i = 0; i < 5; i++) ((T += 500), out.viewer._tick());
  assert.equal(rec.tileParams.get('dxrFx_sweep_amount'), 0, 'held until firstWoven');
  assert.deepEqual(out.effects().map((e) => [e.name, e.waiting]), [['sweep', true]]);
  woven({ woven: true });
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 3; i++) {
    out.viewer._tick(); // the two build frames, then the clock starts
    await new Promise((r) => setTimeout(r, 0));
  }
  out.viewer._tick();
  T += 50;
  out.viewer._tick();
  near(rec.tileParams.get('dxrFx_sweep_amount'), 0.5, 1e-9);
  T += 60;
  out.viewer._tick();
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false, 'removed at the end: the engine chunk again');
  assert.deepEqual(out.effects(), []);
  out.remove();
});

test('reveal: the splat stays HIDDEN while the gate holds, and first shows on the frame its clock starts', async (t) => {
  // David's panel report (gallery#100): the start state (assemble's scatter) sat frozen on screen
  // for the rest of the firstWoven hold, then jumped into motion. No frame may show the held start.
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  rec.queue = [fakeFlat(600, 0)];
  const out = {};
  let woven;
  out.firstWoven = new Promise((r) => (woven = r));
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0, reveal: { type: 'sweep', durationMs: 100, easing: 'linear' } }, []);
  const entity = out.mesh.entity;
  // One record per frame, as the renderer would see it: visibility + the effect's amount.
  const frames = [];
  const tick = async () => {
    out.viewer._tick();
    frames.push({ shown: entity.enabled !== false, amount: rec.tileParams.get('dxrFx_sweep_amount') });
    await new Promise((r) => setTimeout(r, 0)); // microtasks between frames, as between rAFs
  };
  assert.equal(entity.enabled, false, 'hidden from the first frame');
  for (let i = 0; i < 5; i++) ((T += 500), await tick());
  assert.ok(frames.every((f) => !f.shown), 'hidden for the whole hold');
  woven({ woven: true });
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 6; i++) ((T += 10), await tick());
  const shown = frames.filter((f) => f.shown);
  assert.ok(shown.length >= 4, 'shown once the gate opens');
  assert.equal(shown[0].amount, 0, 'the first shown frame is the clock start…');
  assert.ok(shown[1].amount > 0, '…and the next one is already moving');
  out.remove();
});

test('handle.playEffect / setEffect / stopEffect / effects on the adapter; bad calls throw at the call', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  rec.queue = [fakeFlat(300, 0)];
  const out = {};
  // a setEffect the page made on ./splat's stub before this module loaded (replayed, queued to load)
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, [['setEffect', ['grade', { saturation: 0 }]]]);
  assert.match(rec.tileChunks.get('gsplatModifyVS'), /dxrFx_grade_color/, 'the queued setEffect ran after load');
  assert.throws(() => out.playEffect('grade', {}), /persistent effect/);
  assert.throws(() => out.playEffect('nope'), /unknown effect/);
  assert.throws(() => out.setEffect('custom', { glsl: 'void modifySplatColor(vec3 c, inout vec4 col) { col.r = gl_FragCoord.x; }' }), /screen-space/);
  const p = out.playEffect('pulse', { durationMs: 100 });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(out.effects().map((e) => e.name).sort(), ['grade', 'pulse']);
  out.stopEffect('pulse');
  assert.deepEqual(await p, { finished: false });
  out.stopEffect();
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false);
  out.remove();
});

test('setSource fallback + reveal: the incoming asset carries ONE modifier (fade + reveal), the outgoing its own fade', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  rec.queue = [fakeFlat(600, 0), fakeFlat(600, 5)];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, []);
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { fadeMs: 100, reveal: 'sweep' });
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  const code = e2.gsplat.modifier.glsl;
  assert.match(code, /dxrFx_xfade_color\(center, color\)/);
  assert.match(code, /dxrFx_sweep_color\(center, color\)/);
  assert.equal(code.split('void modifySplatColor(').length - 1, 1, 'one composed modifier');
  assert.doesNotMatch(e1.gsplat.modifier.glsl, /sweep/, 'only the incoming asset reveals');
  for (let i = 0; i < 4; i++) ((T += 60), out.viewer._tick());
  await done;
  assert.equal(e1.enabled, false);
  out.remove();
});

test('wavefront with no frame to wipe from (hidden tab / no copy): falls back to the 1.12.1 crossfade', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc(); // no RenderTarget: captureFrame() → false
  rec.queue = [fakeFlat(300, 0), fakeFlat(300, 5)];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, []);
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { transition: 'wavefront', durationMs: 100 });
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  assert.match(e2.gsplat.modifier.glsl, /dxrFx_xfade_color/, 'the one-pass crossfade');
  assert.doesNotMatch(e2.gsplat.modifier.glsl, /wavefront/);
  for (let i = 0; i < 4; i++) ((T += 60), out.viewer._tick());
  await done;
  assert.equal(e2.gsplat.modifier, null, 'end state: the untouched asset');
  assert.equal(e1.enabled, false);
  out.remove();
});

test('setSource options: transitions validated before anything loads', async () => {
  const { resolveSwap } = await import('../js/inline3d-splat-playcanvas.js');
  assert.equal(resolveSwap({}).transition, 'cut');
  assert.equal(resolveSwap({ fadeMs: 300 }).transition, 'crossfade');
  assert.equal(resolveSwap({ fadeMs: 300 }).durationMs, 300);
  assert.equal(resolveSwap({ transition: 'flip' }).durationMs, 2200);
  assert.equal(resolveSwap({ transition: 'wavefront' }).band, 0.18);
  assert.throws(() => resolveSwap({ transition: 'spin' }), /transition 'spin'/);
  assert.throws(() => resolveSwap({ transition: 'flip', reveal: 'sweep' }), /its own reveal/);
  assert.throws(() => resolveSwap({ reveal: 'bogus' }), /reveal type 'bogus'/);
  assert.equal(resolveSwap({ transition: 'wavefront' }).durationMs, 2000, 'the approved default');
  assert.equal(resolveSwap({ transition: 'wavefront' }).easing, 'easeInOutSine');
  assert.equal(resolveSwap({ transition: 'wavefront' }).ridge, 0.03);
  assert.equal(resolveSwap({ transition: 'wavefront' }).ridgeMaxDisparity, 0.004);
  assert.throws(() => resolveSwap({ transition: 'wavefront', ridge: 2 }), /ridge/);
  assert.throws(() => resolveSwap({ transition: 'wavefront', ridgeMaxDisparity: 0.5 }), /ridgeMaxDisparity/);
  assert.throws(() => resolveSwap({ easing: 'wobble' }), /unknown easing/);
});

test('Spark refuses every effect entry point by name (source check: ./splat imports three)', async () => {
  const fs = await import('node:fs');
  const src = (fs.readFileSync(new URL('../js/inline3d-splat.js', import.meta.url), 'utf8') +
    // the engine:'playcanvas' handle lives in its own module since ./splat/playcanvas
    fs.readFileSync(new URL('../js/inline3d-splat-deferred.js', import.meta.url), 'utf8'));
  const spark = src.slice(src.indexOf("if (engine === 'playcanvas') {"));
  assert.match(spark, /if \(opts\.reveal !== undefined && opts\.reveal !== false\) throw effectsNotOnSpark\('reveal'\);/);
  for (const m of ['playEffect', 'setEffect', 'stopEffect']) assert.match(spark, new RegExp(`${m}\\(\\) \\{\\n\\s+throw effectsNotOnSpark\\('${m}\\(\\)'\\);`));
  const { effectsNotOnSpark } = await import('../js/inline3d-splat-effects.js');
  assert.match(effectsNotOnSpark('reveal').message, /PlayCanvas-only in this version/);
  assert.match(src, /resolveRevealOption\(opts\.reveal\);/, 'PlayCanvas branch validates reveal at the call');
});

// ── 14. feather ─────────────────────────────────────────────────────────────────────────────

test('feather: an edge-ramp quad in the UI layer, blend ZERO/SRC_ALPHA, ramp sized per eye viewport, 3D only', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false, feather: 24 });
  await v.attachEngine(pc, { perf: playcanvasPerfSettings(undefined) });
  assert.equal(rec.meshInstances.length, 1, 'one quad');
  const mi = rec.meshInstances[0];
  assert.deepEqual(mi.material.blendState.args, [true, 'ADD', 'ZERO', 'SRC_ALPHA', 'ADD', 'ZERO', 'SRC_ALPHA'], 'dst *= ramp, colour and alpha');
  assert.equal(mi.material.depthTest, false);
  assert.ok(mi.node, 'a mesh instance needs a node (the engine reads its world scale)');
  // A side-by-side eye: 320 px wide in a 640×180 buffer.
  v._mode = '3d';
  v._updateFeather(320, 180);
  near(mi.material.params.get('dxrFeatherFx'), 24 / 320, 1e-12);
  near(mi.material.params.get('dxrFeatherFy'), 24 / 180, 1e-12);
  assert.equal(mi.visible, true);
  v._updateFeather(30, 20);
  assert.equal(mi.material.params.get('dxrFeatherFx'), 0.5, 'clamped at half the eye');
  // Flat fallback: no feather, exactly as SceneViewer (EdgeFeather runs in onFrame only).
  v._mode = 'mono';
  v._updateFeather(320, 180);
  assert.equal(mi.visible, false);
  v.dispose();
});

test('feather 0 (the default) adds nothing to the scene', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false });
  await v.attachEngine(pc, { perf: playcanvasPerfSettings(undefined) });
  assert.equal(rec.meshInstances.length, 0);
  v.dispose();
});

// ── 15. orbit: tilt-and-relax ───────────────────────────────────────────────────────────────

test('orbit constants are pinned: ±15°, τ 0.2 s dragging, τ 0.6 s relaxing', async () => {
  const S = await import('../js/inline3d-splat-shared.js');
  assert.deepEqual([S.ORBIT_MAX_DEG, S.ORBIT_TAU_DRAG_S, S.ORBIT_TAU_REST_S], [15, 0.2, 0.6]);
});

test('orbit: press centre → +25 % width → 0.4 s ≈ 6.5° → release → 1.5 s ≈ 0.5°', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(400, 300), { orbit: true, idleSpin: 0 });
  const frames = (s) => {
    for (let i = 0; i < Math.round(s / 0.016); i++) {
      T += 16;
      v._tick();
    }
  };
  v._tick();
  v._onDown({ clientX: 200, clientY: 150, pointerId: 1 });
  v._onMove({ clientX: 300, clientY: 150 }); // +25 % of the width
  assert.equal(v.getPose({ target: true }).yaw, 7.5, 'target = 0.25 · 2 · 15');
  frames(0.4);
  const expDrag = 7.5 * (1 - Math.exp(-0.4 / 0.2)); // 6.49
  near(v.getPose().yaw, expDrag, 0.05, 'eased toward the target with τ 0.2 s');
  v._onUp({ pointerId: 1 });
  assert.equal(v.getPose({ target: true }).yaw, 0, 'release targets rest');
  frames(1.5);
  near(v.getPose().yaw, v.getPose().yaw > 0 ? expDrag * Math.exp(-1.5 / 0.6) : 0, 0.05, 'relaxed with τ 0.6 s (≈0.53°)');
  assert.ok(v.getPose().yaw > 0.4 && v.getPose().yaw < 0.7, `yaw ${v.getPose().yaw}`);
  v.dispose();
});

test('orbit: the cap, pitch, pitchLimit, re-press mid-relax, setPose snaps, idle spin waits for rest', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(400, 300), { orbit: true, idleSpin: 10, pitchLimit: [-5, 5], orbitMaxDeg: 20 });
  v._tick();
  v._onDown({ clientX: 200, clientY: 150, pointerId: 1 });
  v._onMove({ clientX: 400, clientY: 300 }); // a full half-width right, half-height down
  assert.equal(v.getPose({ target: true }).yaw, 20, 'capped at orbitMaxDeg');
  assert.equal(v.getPose({ target: true }).pitch, 5, 'pitchLimit still clamps');
  v._onMove({ clientX: 100, clientY: 150 });
  assert.equal(v.getPose({ target: true }).yaw, -10, 'absolute from the press, not cumulative (−¼ width)');
  v._onUp({ pointerId: 1 });
  T += 100;
  v._tick();
  // Re-press mid-relax: rest stays the ORIGINAL rest, not the mid-tilt pose.
  v._onDown({ clientX: 200, clientY: 150, pointerId: 1 });
  v._onUp({ pointerId: 1 });
  assert.equal(v.getPose({ target: true }).yaw, 0);
  // Idle turntable held off until the relax completes.
  T += 3000;
  v._tick();
  assert.equal(v.getPose({ target: true }).yaw, 0, 'no idle spin while relaxing');
  for (let i = 0; i < 400 && v._orbitMode; i++) {
    T += 16;
    v._tick();
  }
  assert.equal(v._orbitMode, null, 'rest reached');
  T += 16;
  v._tick();
  assert.ok(v.getPose({ target: true }).yaw > 0, 'idle spin resumes after rest');
  // setPose stays a snap, and ends any relax.
  v._onDown({ clientX: 200, clientY: 150, pointerId: 1 });
  v._onMove({ clientX: 260, clientY: 150 });
  v._onUp({ pointerId: 1 });
  v.setPose({ yaw: 42 });
  assert.equal(v.getPose().yaw, 42);
  assert.equal(v._orbitMode, null);
  v.dispose();
});

// ── 15b. zoom: bounds + relax (#36) ─────────────────────────────────────────────────────────

/** A zoom-test viewer with a mock clock; `frames(s)` ticks 16 ms frames for `s` seconds. */
async function zoomViewer(t, opts) {
  installDom();
  const clock = { T: 1000 };
  t.mock.method(performance, 'now', () => clock.T);
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(400, 300), { orbit: true, idleSpin: 0, ...opts });
  const frames = (s) => {
    for (let i = 0; i < Math.round(s / 0.016); i++) {
      clock.T += 16;
      v._tick();
    }
  };
  v._tick();
  return { v, clock, frames };
}
const wheel = (v, deltaY, n = 1) => {
  for (let i = 0; i < n; i++) v._onWheel({ deltaY, deltaMode: 0, preventDefault() {} });
};

test('zoom defaults are today’s: [0.2, 6], no relax, wheel damping unchanged', async (t) => {
  const S = await import('../js/inline3d-splat-shared.js');
  assert.deepEqual(S.resolveZoomOption(undefined), { min: 0.2, max: 6, relax: false, ease: 0.6 });
  assert.deepEqual([S.ZOOM_MIN, S.ZOOM_MAX, S.ZOOM_WHEEL_IDLE_MS, S.ZOOM_RELAX_MIN_RATE], [0.2, 6, 150, 0.025]);
  const { v, frames } = await zoomViewer(t);
  wheel(v, 120, 40); // far out
  near(v.getPose({ target: true }).zoom, 0.2, 1e-12, 'clamped at the old ZOOM_MIN');
  wheel(v, -120, 80);
  near(v.getPose({ target: true }).zoom, 6, 1e-12, 'clamped at the old ZOOM_MAX');
  frames(3);
  near(v.getPose().zoom, 6, 1e-3, 'no relax by default: it stays zoomed');
  v.dispose();
});

test('zoom {min:1, max:2}: wheel never goes below 1× nor above 2×', async (t) => {
  const { v } = await zoomViewer(t, { zoom: { min: 1, max: 2 } });
  wheel(v, 120);
  assert.equal(v.getPose({ target: true }).zoom, 1, 'zoom OUT from rest is refused');
  wheel(v, -120, 20);
  assert.equal(v.getPose({ target: true }).zoom, 2, 'zoom IN caps at 2×');
  v.setPose({ zoom: 0.5 });
  assert.equal(v.getPose().zoom, 1, 'setPose clamps to the same bounds');
  v.dispose();
});

test('zoom relax: wheel to 2×, idle → eases back to 1× with τ 0.6 s (at 1× within 3τ)', async (t) => {
  const { v, frames } = await zoomViewer(t, { zoom: { min: 1, max: 2, relax: true } });
  wheel(v, -120, 20);
  frames(0.1); // < 150 ms idle: still heading for 2×
  assert.equal(v.getPose({ target: true }).zoom, 2, 'no relax while the wheel is live');
  frames(1.0);
  assert.equal(v.getPose({ target: true }).zoom, 1, 'idle > 150 ms → target back to rest');
  assert.equal(v._zoomMode, 'rest');
  // From wherever it was, log-distance decays as exp(−t/τ).
  const z0 = v.getPose().zoom;
  frames(0.6);
  near(Math.log(v.getPose().zoom), Math.log(z0) * Math.exp(-1), 0.02, 'one τ closes 1 − 1/e of the log gap');
  frames(1.2); // ≈ 3τ since the relax began
  near(v.getPose().zoom, 1, 0.05, 'at 1× within ~3τ');
  frames(1.2); // ≈ 3.2 s since the wheel went idle: the landing floor has brought it home
  assert.equal(v.getPose().zoom, 1, 'exactly home, relax finished');
  assert.equal(v._zoomMode, null);
  v.dispose();
});

test('zoom relax from a settled 2× lands EXACTLY on 1× in ≈3 s, monotonically, never overshooting', async (t) => {
  const { v, frames } = await zoomViewer(t, { zoom: { min: 1, max: 2, relax: true } });
  v._zoom = v._targetZoom = 2; // as if held at the cap
  v._lastWheel = performance.now(); // …and the wheel just went idle
  let prev = 2, tLand = 0;
  for (let i = 1; i < 400; i++) {
    frames(0.016);
    const z = v.getPose().zoom;
    assert.ok(z <= prev && z >= 1, `monotone, no overshoot (${z})`);
    prev = z;
    if (z === 1) { tLand = i * 0.016; break; }
  }
  assert.ok(tLand > 2.8 && tLand < 3.2, `landed at ${tLand} s (150 ms idle + ≈2.9 s relax)`);
  assert.equal(v._zoomMode, null);
  v.dispose();
});

test('zoom relax does not fight a live wheel, and a wheel tick mid-relax restarts from where it is', async (t) => {
  const { v, frames } = await zoomViewer(t, { zoom: { min: 1, max: 2, relax: true } });
  for (let i = 0; i < 30; i++) {
    wheel(v, -40);
    frames(0.1); // a steady trackpad scroll, 100 ms apart
  }
  assert.equal(v._zoomMode, null, 'never relaxed while ticks keep coming');
  assert.ok(v.getPose().zoom > 1.9, `zoomed in ${v.getPose().zoom}`);
  frames(0.5); // relax under way
  const mid = v.getPose().zoom;
  assert.ok(mid < 1.9 && mid > 1, `mid-relax ${mid}`);
  wheel(v, -10);
  near(v.getPose({ target: true }).zoom, mid * Math.exp(0.01), 1e-9, 'from the current zoom, not from rest');
  v.dispose();
});

test('zoom relax comes home to the last setPose zoom, not always 1×', async (t) => {
  const { v, frames } = await zoomViewer(t, { zoom: { min: 1, max: 2, relax: true } });
  v.setPose({ zoom: 1.5 });
  wheel(v, -120, 10);
  frames(4);
  near(v.getPose().zoom, 1.5, 1e-3);
  v.resetPose();
  assert.equal(v.getPose().zoom, 1);
  v.dispose();
});

test('pinch: two pointers zoom by their spread ratio, clamped; drag ends; relax on release', async (t) => {
  const { v, frames } = await zoomViewer(t, { zoom: { min: 1, max: 2, relax: true } });
  v._onDown({ clientX: 150, clientY: 150, pointerId: 1 });
  v._onMove({ clientX: 170, clientY: 150, pointerId: 1 });
  assert.equal(v._orbitMode, 'drag', 'one finger orbits');
  v._onDown({ clientX: 250, clientY: 150, pointerId: 2 }); // spread 80
  assert.equal(v._orbitMode, 'rest', 'the second finger ends the drag (tilt relaxes)');
  assert.equal(v.getPose({ target: true }).yaw, 0);
  v._onMove({ clientX: 290, clientY: 150, pointerId: 2 }); // spread 120 → 1.5×
  near(v.getPose({ target: true }).zoom, 1.5, 1e-9);
  v._onMove({ clientX: 450, clientY: 150, pointerId: 2 }); // spread 280 → 3.5× → capped
  assert.equal(v.getPose({ target: true }).zoom, 2, 'capped at 2×');
  v._onMove({ clientX: 180, clientY: 150, pointerId: 2 }); // spread 10 → below 1 → floor
  assert.equal(v.getPose({ target: true }).zoom, 1, 'never below 1×');
  v._onMove({ clientX: 290, clientY: 150, pointerId: 2 });
  frames(2);
  assert.equal(v._zoomMode, null, 'no relax while pinching, however long');
  near(v.getPose().zoom, 1.5, 1e-3);
  v._onUp({ pointerId: 2 });
  // The remaining finger does not start an orbit.
  v._onMove({ clientX: 300, clientY: 150, pointerId: 1 });
  assert.equal(v.getPose({ target: true }).yaw, 0, 'leftover finger does not orbit');
  frames(0.02);
  assert.equal(v._zoomMode, 'rest', 'pinch end starts the relax at once');
  frames(1.8); // 3τ
  near(v.getPose().zoom, 1, 0.03, 'within ~3τ');
  frames(1.0);
  assert.equal(v.getPose().zoom, 1, 'landed (1.5× is home in ≈2.7 s)');
  v._onUp({ pointerId: 1 });
  // All up: an ordinary drag orbits again.
  v._onDown({ clientX: 200, clientY: 150, pointerId: 3 });
  v._onMove({ clientX: 300, clientY: 150, pointerId: 3 });
  assert.equal(v.getPose({ target: true }).yaw, 7.5);
  v._onUp({ pointerId: 3 });
  v.dispose();
});

test('zoom scales ABOUT the focus: its display position (on the glass → zero disparity) is zoom-invariant', async () => {
  const { pivotMatrix } = await import('../js/inline3d-splat-playcanvas.js');
  const apply = (M, p) => [0, 1, 2].map((r) => M[r] * p[0] + M[4 + r] * p[1] + M[8 + r] * p[2] + M[12 + r]);
  const focus = [0.3, -0.2, 1.7];
  for (const orbitCentre of [[0, 0, 0], [0.05, -0.02, 0]]) {
    const base = { yaw: 7, pitch: -3, focus, orbitCentre };
    const at1 = apply(pivotMatrix({ ...base, scale: 0.1 }), focus);
    const at2 = apply(pivotMatrix({ ...base, scale: 0.2 }), focus);
    nearArr(at1, orbitCentre, 1e-12, 'focus lands on the orbit centre');
    nearArr(at2, at1, 1e-12, 'and stays there at 2×');
    // A neighbour moves away from it by exactly the zoom ratio.
    const q = [focus[0] + 0.1, focus[1], focus[2]];
    const d1 = apply(pivotMatrix({ ...base, scale: 0.1 }), q).map((x, i) => x - at1[i]);
    const d2 = apply(pivotMatrix({ ...base, scale: 0.2 }), q).map((x, i) => x - at2[i]);
    nearArr(d2, d1.map((x) => 2 * x), 1e-12);
  }
});

test('zoom option validation', async () => {
  const { resolveZoomOption } = await import('../js/inline3d-splat-shared.js');
  assert.throws(() => resolveZoomOption({ min: 0 }), /zoom\.min/);
  assert.throws(() => resolveZoomOption({ min: 2, max: 1 }), /below zoom\.min/);
  assert.throws(() => resolveZoomOption({ relax: 'yes' }), /zoom\.relax/);
  assert.throws(() => resolveZoomOption(3), /expected \{ min, max, relax, ease \}/);
  assert.deepEqual(resolveZoomOption({ min: 1, max: 2, relax: true }), { min: 1, max: 2, relax: true, ease: 0.6 });
  assert.equal(resolveZoomOption({ ease: 0.3 }).ease, 0.3);
});

// ── 16. focus: the nearest disparity clump ──────────────────────────────────────────────────

const LENS = { fx: 1000, fy: 1000, cx: 640, cy: 360, width: 1280, height: 720 };

/** A central-crop cloud: a thin NEAR plane (2 % mass), a trunk at 2.3 m (10 %), a far wall (88 %). */
function clumpCloud() {
  const tx = [], ty = [], invz = [], w = [];
  const add = (count, z) => {
    for (let i = 0; i < count; i++) {
      tx.push(((i % 20) / 20 - 0.5) * 0.4); // stays inside the central half of a 1280-wide frame
      ty.push(((Math.floor(i / 20) % 20) / 20 - 0.5) * 0.3);
      invz.push(1 / (z * (1 + ((i % 7) - 3) * 0.004)));
      w.push(0.9);
    }
  };
  add(200, 0.8); // 2 %: a sliver of foreground — must be skipped
  add(1000, 2.3); // 10 %: the trunk — the answer
  add(8800, 30); // the far wall
  return { tx, ty, invz, w, n: tx.length };
}

test('nearestClumpDistance: skips a 2 % near sliver, lands on the 10 % trunk at 2.3 m', async () => {
  const { nearestClumpDistance } = await import('../js/inline3d-splat-rig.js');
  const r = nearestClumpDistance(clumpCloud(), LENS);
  near(r.distance, 2.3, 0.1, 'trunk');
  near(r.massFrac, 0.1, 0.02, 'its share of the crop');
  assert.equal(nearestClumpDistance(clumpCloud(), null), null, 'no lens → no rung');
});

test('the focus waterfall order: block(considered) › nearest-clump › block(cloud-median) › median-disparity', async () => {
  const { resolveRig } = await import('../js/inline3d-splat-rig.js');
  const cloud = clumpCloud();
  const cam = (focus, intrinsics = LENS) => ({
    rest: { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    intrinsics,
    focus,
  });
  // A considered block focus wins over the clump.
  let r = resolveRig({ camera: cam({ point: [0, 0, 5], source: 'convergence' }), cloud });
  assert.equal(r.focusSource, 'block');
  assert.equal(r.blockFocusSource, 'convergence');
  // An absent source counts as considered too.
  assert.equal(resolveRig({ camera: cam({ point: [0, 0, 5] }), cloud }).focusSource, 'block');
  // A converter's whole-cloud median ranks BELOW the clump.
  r = resolveRig({ camera: cam({ point: [0, 0, 46.9], source: 'cloud-median' }), cloud });
  assert.equal(r.focusSource, 'nearest-clump');
  near(r.convergence, 2.3, 0.1, 'the trunk, not 46.9 m');
  assert.equal(r.blockFocusSource, 'cloud-median');
  // Intrinsics-only block (no focus): the clump.
  assert.equal(resolveRig({ camera: cam(null), cloud }).focusSource, 'nearest-clump');
  // No lens: the clump rung is skipped; a median block still beats the recomputed median.
  r = resolveRig({ camera: cam({ point: [0, 0, 46.9], source: 'cloud-median' }, null), cloud });
  assert.equal(r.focusSource, 'block-cloud-median');
  assert.equal(resolveRig({ camera: null, cloud }).focusSource, 'median-disparity');
  // The caller still outranks everything.
  assert.equal(resolveRig({ camera: cam(null), cloud, opts: { convergence: 1.5 } }).focusSource, 'caller-convergence');
});

test('rigNeedsCloud: a lens + a considered focus answers everything; a median focus does not', async () => {
  const { rigNeedsCloud } = await import('../js/inline3d-splat-rig.js');
  assert.equal(rigNeedsCloud({ intrinsics: LENS, focus: { point: [0, 0, 2], source: 'manual' } }), false);
  assert.equal(rigNeedsCloud({ intrinsics: LENS, focus: { point: [0, 0, 2], source: 'cloud-median' } }), true);
  assert.equal(rigNeedsCloud({ intrinsics: LENS, focus: null }), true);
  assert.equal(rigNeedsCloud(null), true);
});

test('the adapter reports nearest-clump on handle.rig and through onFocusChange', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  // A flat resource whose centres ARE the clump cloud (identity rest: model = rest space).
  const cl = clumpCloud();
  const centers = new Float32Array(cl.n * 3);
  for (let i = 0; i < cl.n; i++) {
    const z = 1 / cl.invz[i];
    centers[i * 3] = cl.tx[i] * z;
    centers[i * 3 + 1] = cl.ty[i] * z;
    centers[i * 3 + 2] = z;
  }
  rec.queue = [{ centers, gsplatData: { numSplats: cl.n, meta: { camera: { convention: 'opencv', intrinsics: LENS } } } }];
  const out = {};
  const got = [];
  out.onFocusChange = (p, info) => got.push(info);
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'https://x/scene.sog', { playcanvas: pc, focusInput: false }, []);
  assert.equal(out.rig.type, 'camera');
  assert.equal(out.rig.focusSource, 'nearest-clump');
  near(out.rig.convergence, 2.3, 0.1);
  assert.ok(got.some((i) => i && i.focusSource === 'nearest-clump'));
  out.remove();
});

// ── 17. captureFit ──────────────────────────────────────────────────────────────────────────

test("captureWindow 'height' is the 1.7 capture window, arithmetic for arithmetic", async () => {
  const { captureWindow } = await import('../js/inline3d-splat-shared.js');
  const K = { fx: 1194.67, fy: 1194.67, cx: 1000, cy: 600, width: 2048, height: 1152 };
  for (const aspect of [16 / 9, 1, 0.6, 2.4]) {
    const near = 0.001;
    // The formula applyCaptureCamera always had, inlined.
    const top = (near * K.cy) / K.fy;
    const bottom = -(near * (K.height - K.cy)) / K.fy;
    const mid = (near * (K.width / 2 - K.cx)) / K.fx;
    const half = ((top - bottom) * aspect) / 2;
    assert.deepEqual(captureWindow(K, aspect, near), { left: mid - half, right: mid + half, top, bottom }, `aspect ${aspect}`);
  }
});

test("captureWindow 'cover': a 4:3 capture in a 16:9 tile keeps the width and crops top/bottom; narrower tiles = 'height'", async () => {
  const { captureWindow, captureVerticalFovDeg } = await import('../js/inline3d-splat-shared.js');
  const K = { fx: 1000, fy: 1000, cx: 800, cy: 600, width: 1600, height: 1200 }; // 4:3, centred
  const near = 1;
  const c = captureWindow(K, 16 / 9, near, 'cover');
  near_(c.left, -0.8);
  near_(c.right, 0.8);
  near_((c.right - c.left) / (c.top - c.bottom), 16 / 9, 'fills the tile');
  assert.ok(c.top - c.bottom < 1.2 - 1e-9, 'vertical cropped below the capture’s 1.2');
  near_((c.top + c.bottom) / 2, 0, 'crop centred on the frame');
  assert.deepEqual(captureWindow(K, 1, near, 'cover'), captureWindow(K, 1, near, 'height'), 'a narrower tile: identical');
  // The rig FOV follows the crop (so 3D crops like the flat view); 'height' is the lens's own.
  near_(captureVerticalFovDeg(K, 16 / 9, near, 'height'), (2 * Math.atan(600 / 1000) * 180) / Math.PI);
  assert.ok(captureVerticalFovDeg(K, 16 / 9, near, 'cover') < captureVerticalFovDeg(K, 16 / 9, near, 'height'));
  function near_(a, b, what = '') {
    assert.ok(Math.abs(a - b) < 1e-9, `${what} ${a} !~= ${b}`);
  }
});

test("the PlayCanvas viewer's mono camera honours captureFit, and re-declares the rig FOV on a resize", async () => {
  installDom();
  const { PlayCanvasSplatViewer, frustumFromProjection } = await import('../js/inline3d-splat-playcanvas.js');
  const K = { fx: 1000, fy: 1000, cx: 800, cy: 600, width: 1600, height: 1200 };
  const rig = { rest: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, intrinsics: K };
  const canvas = makeCanvas(640, 360);
  const h = new PlayCanvasSplatViewer(canvas, { orbit: false });
  const c = new PlayCanvasSplatViewer(makeCanvas(640, 360), { orbit: false, captureFit: 'cover' });
  let pushed = 0;
  c.onCaptureFov = () => pushed++;
  h.useCaptureCamera(rig);
  c.useCaptureCamera(rig);
  assert.ok(frustumFromProjection(c.mono.proj).fov < frustumFromProjection(h.mono.proj).fov, 'cover crops the vertical');
  near(frustumFromProjection(c.mono.proj).fov, c.mono.fov, 1e-9, 'the fov the rig sends matches the crop');
  assert.equal(pushed, 1);
  h.dispose();
  c.dispose();
});

test('addSplat validates captureFit at call time (source check — ./splat imports three)', async () => {
  const fs = await import('node:fs');
  const src = (fs.readFileSync(new URL('../js/inline3d-splat.js', import.meta.url), 'utf8') +
    // the engine:'playcanvas' handle lives in its own module since ./splat/playcanvas
    fs.readFileSync(new URL('../js/inline3d-splat-deferred.js', import.meta.url), 'utf8'));
  assert.match(src, /CAPTURE_FITS\.includes\(opts\.captureFit\)/);
});

// ── 18. handle.engine — the escape hatch ────────────────────────────────────────────────────

test('handle.engine is a frozen { app, root, camera }; the splat hangs under root; remove() destroys the app', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.queue = [fakeFlat(300, 0)];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  assert.equal(out.backend, 'playcanvas');
  const { app, root, camera } = out.engine;
  assert.ok(Object.isFrozen(out.engine));
  assert.ok(root.children.includes(out.mesh.entity), 'the content root holds the splat');
  assert.equal(root.app, app);
  assert.equal(camera, out.viewer.eye, 'the eye-rig camera entity');
  let destroyed = 0;
  app.destroy = () => destroyed++;
  out.remove();
  assert.equal(destroyed, 1, 'page-added entities under root die with the app');
});

// ── 19. parity: exact pick, formats refused at call time, renderScale ───────────────────────

test('pick is EXACT over the engine’s full centre set, skipping haze by the kept opacity byte', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  // 50k centres far off-axis, plus two on the view axis: a HAZE one nearer, a solid one behind it.
  const n = 50002;
  const centers = new Float32Array(n * 3);
  for (let i = 0; i < n - 2; i++) {
    centers[i * 3] = 50 + (i % 100);
    centers[i * 3 + 1] = 50;
    centers[i * 3 + 2] = 10;
  }
  centers.set([0, 0, 1.5], (n - 2) * 3); // haze
  centers.set([0.001, 0, 2.5], (n - 1) * 3); // solid — the answer
  const alpha = new Uint8Array(n * 4).fill(255);
  alpha[(n - 2) * 4 + 3] = 3; // ~1 % opacity
  const w = 256;
  const h = Math.ceil(n / w);
  const px = new Uint8Array(w * h * 4);
  px.set(alpha.subarray(0, n * 4));
  rec.queue = [{ centers, gsplatData: { numSplats: n, isSog: true, meta: { version: 2 }, sh0: { width: w, height: h, read: async () => px } } }];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, rig: 'display', fit: 'none' }, []);
  // Aim through the centre of the canvas along the model +z axis: use a camera at the origin.
  out.viewer.mono.pose = poseMatrix([0, 0, 0], [0, 0, 0, 1]); // content −z = model +z (the flip)
  out.viewer.setFocus([0, 0, 0], { snap: true, recentre: false });
  const p = out.pick(160, 90);
  assert.ok(p, 'hit something');
  near(p[2], 2.5, 1e-6, 'the solid splat, not the nearer haze — and not a strided sample (it is index n-1)');
  out.remove();
});

test('fileType: Spark names route to the engine parsers; Spark-only types are refused', async () => {
  const { engineFormatFor, playcanvasCannotRead } = await import('../js/inline3d-splat-shared.js');
  assert.deepEqual(engineFormatFor(null, new Uint8Array([1, 2, 3, 4]), undefined, 'pcsogszip'), { ext: 'sog', streamed: false });
  assert.equal(engineFormatFor(null, new Uint8Array(4), undefined, 'spz'), null);
  assert.equal(playcanvasCannotRead('https://x/a.sog'), null);
  assert.equal(playcanvasCannotRead('https://x/lod-meta.json'), null);
  assert.equal(playcanvasCannotRead('https://x/no-extension'), null, 'unknowable now → decided at load');
  assert.equal(playcanvasCannotRead(new Blob([])), null, 'a Blob is read at load');
  assert.match(playcanvasCannotRead('https://x/a.spz'), /engine:'spark'/);
  assert.match(playcanvasCannotRead(new Uint8Array([0x1f, 0x8b, 0, 0])), /engine:'spark'/);
  assert.match(playcanvasCannotRead('x.sog', { fileType: 'ksplat' }), /ksplat/);
});

test('renderScale sizes the buffer: min(dpr,2)·renderScale per eye, double-width in 3D, 1:1 flat', async () => {
  installDom();
  globalThis.window.devicePixelRatio = 3; // clamped to 2
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const canvas = makeCanvas(500, 300);
  const v = new PlayCanvasSplatViewer(canvas, { orbit: false, renderScale: 0.6 });
  assert.deepEqual([canvas.width, canvas.height], [2 * Math.round(500 * 2 * 0.6), Math.round(300 * 2 * 0.6)]);
  v.startMono();
  assert.deepEqual([canvas.width, canvas.height], [600, 360]);
  v.dispose();
  globalThis.window.devicePixelRatio = 1;
});


// ── 1.9.1: handle.engine.root usable for glTF — systems, handlers, idempotency, depth range ────

test('the registration list is pinned: splat + exactly what a glTF with animation needs', async () => {
  const { PLAYCANVAS_SYSTEMS, PLAYCANVAS_HANDLERS } = await import('../js/inline3d-splat-playcanvas.js');
  assert.deepEqual(PLAYCANVAS_SYSTEMS, [
    'CameraComponentSystem',
    'GSplatComponentSystem',
    'RenderComponentSystem',
    'LightComponentSystem',
    'AnimComponentSystem',
  ]);
  assert.deepEqual(PLAYCANVAS_HANDLERS, ['TextureHandler', 'GSplatHandler', 'ContainerHandler']);
  assert.ok(Object.isFrozen(PLAYCANVAS_SYSTEMS) && Object.isFrozen(PLAYCANVAS_HANDLERS));
});

test('a page that registers Render/Light/Anim again (the pre-1.9.1 pattern) does not throw', async () => {
  installDom();
  const { pc } = makeFakePc();
  // The engine's registry: add() THROWS on a duplicate id.
  const origInit = pc.AppBase.prototype.init;
  pc.AppBase.prototype.init = function (o) {
    origInit.call(this, o);
    const reg = { list: [] };
    reg.add = (sys) => {
      if (reg[sys.id]) throw new Error(`ComponentSystem name '${sys.id}' already registered or not allowed`);
      reg[sys.id] = sys;
      reg.list.push(sys);
    };
    for (const id of ['camera', 'gsplat', 'render', 'light', 'anim']) reg.add({ id });
    this.systems = reg;
  };
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const v = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false });
  const app = await v.attachEngine(pc, { perf: playcanvasPerfSettings(undefined) });
  const existing = app.systems.render;
  let destroyed = 0;
  const dup = { id: 'render', destroy: () => destroyed++ };
  assert.equal(app.systems.add(dup), existing, 'returns the registered system');
  assert.equal(destroyed, 1, 'the duplicate is released');
  assert.equal(app.systems.list.length, 5, 'nothing added twice');
  app.systems.add({ id: 'sound' });
  assert.ok(app.systems.sound, 'new ids still register');
  v.dispose();
});

test('clampProjectionDepth raises near / lowers far, keeps the frustum shape, is idempotent', async () => {
  const { clampProjectionDepth } = await import('../js/inline3d-splat-playcanvas.js');
  const P = perspectiveOffAxis(-0.06, 0.04, 0.03, -0.03, 0.001, 5000);
  const before = Float64Array.from(P);
  clampProjectionDepth(P, 0.05, 50);
  const f = frustumFromProjection(P);
  near(f.nearClip, 0.05, 1e-9);
  near(f.farClip, 50, 1e-6);
  for (const i of [0, 5, 8, 9, 11]) assert.equal(P[i], before[i], `element ${i} (fov, skew) untouched`);
  const again = Float64Array.from(P);
  clampProjectionDepth(P, 0.05, 50);
  assert.deepEqual(Array.from(P), Array.from(again), 'idempotent');
  const Q = perspectiveOffAxis(-0.06, 0.04, 0.03, -0.03, 0.2, 10);
  const q0 = Float64Array.from(Q);
  clampProjectionDepth(Q, 0.05, 50); // near already above the floor, far already below the cap
  assert.deepEqual(Array.from(Q), Array.from(q0), 'a floor/cap never widens the range');
  clampProjectionDepth(Q, null, null);
  assert.deepEqual(Array.from(Q), Array.from(q0));
});

test('nearClip / farClip reach the viewer as a floor and a cap (unset = untouched)', async () => {
  installDom();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const a = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false, nearClip: 0.05, farClip: 50 });
  assert.deepEqual([a.nearClip, a.farClip], [0.05, 50]);
  const b = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false, nearClip: -1 });
  assert.deepEqual([b.nearClip, b.farClip], [null, null]);
  a.dispose();
  b.dispose();
});

test('package.json is readable through the exports map ("./package.json")', async () => {
  const fs = await import('node:fs');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['./package.json'], './package.json');
});


// ── 1.10.1: no sky by default; the swap's cloud work off the long-task path ────────────────

test('sky: the eye camera renders no SKYBOX layer by default; sky:true keeps the engine’s sky', async () => {
  installDom();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  for (const [opts, hasSky] of [[{}, false], [{ sky: false }, false], [{ sky: true }, true]]) {
    const { pc } = makeFakePc();
    const v = new PlayCanvasSplatViewer(makeCanvas(320, 180), { orbit: false, ...opts });
    await v.attachEngine(pc, { perf: playcanvasPerfSettings(undefined) });
    assert.equal(v.eye.camera.layers.includes(2), hasSky, JSON.stringify(opts));
    assert.ok(v.eye.camera.layers.includes(0), 'the World layer (the splat) stays');
    assert.ok(v.eye.camera.layers.includes(4), 'the UI layer (feather) stays');
    v.dispose();
  }
});

test('selectKth is the sorted k-th element (NaN last, duplicates, extremes) — boundsFromPositions unchanged', async () => {
  const { selectKth, boundsFromPositions } = await import('../js/inline3d-viewer.js');
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let t = 0; t < 200; t++) {
    const n = 1 + Math.floor(rnd() * 2000);
    const a = new Float64Array(n);
    for (let i = 0; i < n; i++) a[i] = rnd() < 0.1 ? Math.round(rnd() * 4) : rnd() < 0.02 ? NaN : rnd() * 100 - 50;
    const sorted = Float64Array.from(a).sort();
    for (const k of [0, n >> 1, n - 1, Math.floor(0.05 * (n - 1)), Math.floor(0.95 * (n - 1))]) {
      const got = selectKth(Float64Array.from(a), n, k);
      assert.ok(Object.is(got, sorted[k]) || (got === 0 && sorted[k] === 0), `n ${n} k ${k}: ${got} vs ${sorted[k]}`);
    }
  }
  // The percentile box on a known cloud (the pre-1.10.1 sort-based answer, precomputed).
  const xyz = new Float32Array(3000 * 3);
  for (let i = 0; i < 3000; i++) {
    xyz[i * 3] = (i % 30) * 0.1;
    xyz[i * 3 + 1] = Math.floor(i / 30) % 10;
    xyz[i * 3 + 2] = i === 5 ? 1e4 : Math.floor(i / 300);
  }
  const b = boundsFromPositions(xyz);
  near(b.center[0], 1.45, 1e-6);
  near(b.extent[0], 2.9, 1e-6);
  near(b.center[2], 4.5, 1e-6, 'the floater at 1e4 is rejected');
  near(b.extent[2], 9, 1e-6);
});

test('the cloud passes yield between steps (source check: each in its own task; `y` = yieldToMain, or yieldIdle for prepareSource)', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../js/inline3d-splat-playcanvas.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function loadOne('), src.indexOf('function applyLoaded('));
  const order = ['cloud:bounds', 'cloud:rest-sample', 'cloud:pick-set'];
  let at = 0;
  for (const name of order) {
    const i = body.indexOf(`perfSpan('${name}'`, at);
    assert.ok(i > at, name);
    assert.ok(/await (yieldToMain|y)\(\)/.test(body.slice(at, i)), `a yield before ${name}`);
    at = i;
  }
});

// ── 13b. setSource: LIVE outgoing + prepareSource (./inline3d-splat-live.js) ─────────────────

/** The fake engine plus what the live path touches: layers, targets, RenderViews, the director. */
async function liveRig(t, { outgoing = 'live', transition = 'crossfade', durationMs = 100, presort = false, diag, withWall = false, queue } = {}) {
  installDom();
  // presort:false (the default here) = the 1.19.2 path these tests pin: `?dxrdiag=cold` skips the
  // live pre-sort, so the frozen capture bridges until the fresh manager sorts. The pre-sort
  // itself has its own tests (13c). The diag's console lines are muted.
  const diagOpt = diag !== undefined ? diag : presort ? undefined : 'cold,nooverlay';
  if (diagOpt !== undefined) t.mock.method(console, 'info', () => {});
  const clock = { T: 1000 };
  t.mock.method(performance, 'now', () => clock.T);
  const { pc, rec } = makeFakePc();
  pc.Texture = class { constructor(d, o) { this.o = o; } destroy() { this.destroyed = true; } };
  pc.RenderTarget = class { constructor(o) { this.o = o; } destroy() { this.destroyed = true; } };
  pc.Layer = class { constructor(o) { this.name = o.name; this.id = 1000; } };
  pc.RenderView = class {
    setView(p, v) { this.proj = Float64Array.from(p); this.pose = Float64Array.from(v); }
    setViewport(...a) { this.vp = a; }
  };
  Object.assign(pc, { PIXELFORMAT_RGBA8: 7, FILTER_NEAREST: 0, ADDRESS_CLAMP_TO_EDGE: 1, BLENDMODE_ONE: 'ONE', BLENDMODE_ONE_MINUS_SRC_ALPHA: 'OMSA' });
  pc.Entity.prototype.removeChild = function (c) { this.children = this.children.filter((x) => x !== c); };
  pc.Entity.prototype.getLocalPosition = () => ({ x: 0, y: 0, z: 0 });
  pc.Entity.prototype.getLocalRotation = () => ({ x: 0, y: 0, z: 0, w: 1 });
  rec.queue = queue || [fakeFlat(600, 0), fakeFlat(600, 5), fakeFlat(600, 9)];
  const out = {};
  // withWall: a woven session stub — records every rig pushed and hands back the frame callback.
  const wallRec = { rigs: [], excluded: [], onFrame: null };
  const wall = withWall
    ? {
        supported: true,
        addScene: (cv, onFrame) => {
          wallRec.onFrame = onFrame;
          return {
            setViewRig: (r) => (wallRec.rigs.push(JSON.parse(JSON.stringify(r))), true),
            exclude: (el) => wallRec.excluded.push(el),
            unexclude() {},
            remove() {},
            firstWoven: Promise.resolve({ woven: true }),
          };
        },
      }
    : null;
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0, ...(diagOpt !== undefined ? { diag: diagOpt } : {}) }, []);
  const v = out.viewer;
  v.app.graphicsDevice.copyRenderTarget = () => true;
  const pushed = [];
  v.app.scene.layers.push = (l) => pushed.push(l);
  const camerasMap = new Map();
  v.app.renderer = { gsplatDirector: { camerasMap } };
  const frame = (dt = 0) => {
    clock.T += dt;
    v._tick();
    v._drawMono();
  };
  const opts = { transition, durationMs, ...(outgoing ? { outgoing } : {}) };
  return { pc, rec, out, v, clock, frame, pushed, camerasMap, opts, wallRec };
}

/** Make the director report a sorted manager for the live camera (what `ready` reads). */
function sortLive(v, camerasMap) {
  const live = v._live;
  const world = { lastWorldStateVersion: 3, getState: (n) => (n === 3 ? { sortedBefore: true } : null) };
  camerasMap.set(live.cam.camera.camera, { layersMap: new Map([[live.layer, { gsplatManager: { world } }]]) });
}

test('LIVE outgoing: the old asset moves to its own layer + camera + target, keeps rendering, the overlay switches to it once sorted', async (t) => {
  const { rec, out, v, frame, pushed, camerasMap, opts, clock } = await liveRig(t);
  const e1 = out.mesh.entity;
  const a1 = out.mesh.asset;
  const done = out.setSource('b.sog', opts);
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick(); // the frozen bridge is captured
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  const live = v._live;
  assert.ok(live?.active, 'live window open');
  assert.equal(pushed.length, 1, 'one layer, added to the composition');
  assert.equal(pushed[0].name, 'inline3d-outgoing');
  assert.equal(e1.enabled, true, 'the outgoing asset stays resident and drawn');
  assert.deepEqual(e1.gsplat.layers, [pushed[0].id], 'ONLY on the live layer (one manager per camera × layer)');
  assert.equal(e2.gsplat.layers, undefined, 'the incoming asset keeps the default World layer (the eye camera)');
  assert.equal(live.cam.enabled, true);
  assert.deepEqual(live.cam.camera.layers, [pushed[0].id], 'the live camera sees only its layer');
  assert.equal(live.cam.camera.priority, -1, 'renders before the eye (whose overlay samples it)');
  assert.equal(live.cam.camera.renderTarget, live.rt);
  assert.equal(live.tex.o.width, v.canvas.width, 'target = the whole buffer, every eye where it sits');
  assert.equal(live.tex.o.height, v.canvas.height);
  const parts = rec.meshInstances.filter((mi) => /Snapshot/.test(mi.material.desc.uniqueName));
  const src = () => parts[1].material.params.get('dxrSnap');
  assert.equal(src(), v._snap.tex, 'the frozen capture bridges until the live camera has sorted');
  frame();
  assert.equal(src(), v._snap.tex, 'still frozen: no sorted manager yet');
  // The live camera's views are the eye's: same projection and pose, same viewport.
  assert.equal(live.views.length, 1);
  assert.deepEqual([...live.views[0].proj], [...v.mono.proj]);
  assert.deepEqual([...live.views[0].pose], [...v.mono.pose]);
  sortLive(v, camerasMap);
  frame(); // the hook sees `ready`
  assert.equal(src(), live.tex, 'overlay now samples the LIVE target');
  frame(); // clock starts (second tick)
  clock.T += 50;
  frame();
  near(parts[1].material.params.get('dxrSnapAlpha'), 0.5, 1e-9, 'the same lerp, now of two live images');
  assert.equal(e1.enabled, true);
  clock.T += 60;
  frame();
  await done;
  assert.equal(live.active, false, 'window closed');
  assert.equal(live.cam.enabled, false, 'camera off: the director drops its manager');
  assert.equal(live.rt, null, 'target freed');
  assert.equal(src(), v._snap.tex, 'overlay back on the frozen source for the next swap');
  assert.ok(parts.every((mi) => !mi.visible), 'overlay hidden: exactly the untouched incoming asset');
  assert.equal(e1.enabled, false, 'the outgoing asset released at the end');
  for (let i = 0; i < 4; i++) frame(16);
  assert.ok(e1.destroyed && rec.removed.includes(a1) && a1.unloaded, 'and destroyed + unloaded a few frames later');
  out.remove();
});

test("outgoing:'frozen' keeps the 1.12.1 path (old asset released at once, no live camera); a bad value throws before loading", async (t) => {
  const { out, v, opts } = await liveRig(t, { outgoing: 'frozen' });
  const e1 = out.mesh.entity;
  await assert.rejects(out.setSource('x.sog', { transition: 'crossfade', outgoing: 'moving' }), /outgoing 'moving' — expected 'live' or 'frozen'/);
  const done = out.setSource('b.sog', opts);
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  assert.equal(e1.enabled, false, 'frozen: the snapshot shows it — released at once');
  assert.ok(!v._live?.active, 'no live window');
  out.setSource('c.sog', { transition: 'cut' }); // supersedes; the crossfade finishes
  await done;
  out.remove();
});

test('LIVE outgoing with the wavefront: live during the wipe, stopped + released when it ends; a resize mid-window ends it', async (t) => {
  const { out, v, frame, camerasMap, opts } = await liveRig(t, { transition: 'wavefront', durationMs: 100 });
  const e1 = out.mesh.entity;
  let done = out.setSource('b.sog', opts);
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  assert.ok(v._live.active && e1.enabled);
  sortLive(v, camerasMap);
  for (let i = 0; i < 40; i++) {
    frame(10);
    await new Promise((r) => setTimeout(r, 0)); // the effect's gate resolves between frames
  }
  await done;
  assert.equal(v._live.active, false);
  assert.equal(e1.enabled, false);
  // A resize mid-window: the target no longer fits the buffer — the transition ends at once.
  const e2 = out.mesh.entity;
  done = out.setSource('c.sog', { ...opts, durationMs: 10000 });
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e2);
  frame(10);
  v.canvas.width = 999;
  frame(10);
  frame(10);
  await done;
  assert.equal(v._live.active, false, 'stopped');
  assert.equal(e2.enabled, false, 'released');
  out.remove();
});

/** A gsplat manager's mesh instance, as far as the render-time transitions touch it. */
function fakeManagerMi() {
  const parameters = {};
  return {
    parameters,
    visible: true,
    setParameter(n, v) { parameters[n] = { data: v }; },
    deleteParameter(n) { delete parameters[n]; },
    get: (n) => parameters[n]?.data,
  };
}

test('wavefront (render time): the ridge on the eye manager, no work-buffer modifier; each photo culled to its side of the front; the end is a cut', async (t) => {
  const { out, v, frame, camerasMap, rec } = await liveRig(t, { transition: 'wavefront' });
  const eyeMi = fakeManagerMi();
  camerasMap.set(v.eye.camera.camera, { layersMap: new Map([['World', { gsplatManager: { renderer: { meshInstance: eyeMi } } }]]) });
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { transition: 'wavefront', durationMs: 100, easing: 'linear', outgoing: 'live' });
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  const liveMi = fakeManagerMi();
  const world = { lastWorldStateVersion: 3, getState: (n) => (n === 3 ? { sortedBefore: true } : null) };
  camerasMap.set(v._live.cam.camera.camera, { layersMap: new Map([[v._live.layer, { gsplatManager: { world, renderer: { meshInstance: liveMi } } }]]) });
  assert.equal(v._transitionPath, 'render');
  const chunk = rec.tileChunks.get('gsplatModifyVS');
  assert.match(chunk, /dxrFx_transition_amount/, 'the ridge body, in the tile chunk');
  assert.match(chunk, /dxrFx_transition_cull_side/, 'the cull body');
  assert.ok(chunk.indexOf('// ── transition-cull') > chunk.indexOf('// ── transition '), 'the cull is the last stage: it sees the ridge’s centre and scale');
  assert.equal(e2.gsplat.modifier, null, 'no work-buffer modifier: no rewrite, no re-sort per frame');
  // the material default: ridge off (amount 1), cull off
  assert.equal(rec.tileParams.get('dxrFx_transition_amount'), 1);
  assert.equal(rec.tileParams.get('dxrFx_transition_cull_on'), 0);
  frame(10); // tick 1: held
  assert.equal(eyeMi.get('dxrFx_transition_cull_on'), 1);
  near(eyeMi.get('dxrFx_transition_cull_edge'), -1, 1e-12, 'before the clock: the new photo shows nowhere');
  frame(10); // tick 2: the clock starts
  frame(10);
  frame(10);
  frame(10); // raw = 0.3
  const tt = 0.3, band = 0.18;
  near(eyeMi.get('dxrFx_transition_amount'), tt, 1e-9, 'the ridge rides the clock');
  assert.equal(liveMi.get('dxrFx_transition_amount'), undefined, 'the old photo: no ridge (material default)');
  assert.equal(eyeMi.get('dxrFx_transition_cull_side'), -1, 'the new photo keeps the LEFT of its edge');
  near(eyeMi.get('dxrFx_transition_cull_edge'), (2 * tt) / (1 - band) - 1, 1e-9, 'where the commit starts: u = t / (1 − band)');
  assert.equal(liveMi.get('dxrFx_transition_cull_side'), 1, 'the old photo keeps the RIGHT of its edge');
  near(liveMi.get('dxrFx_transition_cull_edge'), (2 * (tt - band)) / (1 - band) - 1, 1e-9, 'where the commit ends: u = (t − band) / (1 − band)');
  assert.equal(eyeMi.get('dxrFx_transition_cull_n'), 1, 'one view in 2D');
  const K = eyeMi.get('dxrFx_transition_cull_K0');
  near(K[1], 1 / v.canvas.width, 1e-9, '1 / viewport width');
  near(K[0], v.canvas.width * v.mono.proj[0], 1e-3, 'the engine’s focal: viewport width · proj[0]');
  // the overlay wipes on the same t
  const wipe = v._snap.parts[0].mat.parameters?.dxrSnapWipe?.data ?? null;
  if (wipe) near(wipe[0], tt, 1e-9);
  // the diagnostics switch: cull off, both photos drawn in full
  v._wipeCull = false;
  frame(0);
  assert.equal(eyeMi.get('dxrFx_transition_cull_on'), 0);
  assert.equal(liveMi.get('dxrFx_transition_cull_on'), 0);
  v._wipeCull = true;
  for (let i = 0; i < 12; i++) frame(10);
  await done;
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false, 'chunk deleted: the engine default');
  assert.deepEqual(Object.keys(eyeMi.parameters).filter((k) => k.startsWith('dxrFx_')), [], 'values removed from the eye manager');
  assert.equal(v.onBeforeRender, null);
  assert.equal(v._live.active, false, 'live camera off');
  assert.equal(e1.enabled, false, 'old asset released');
  assert.equal(v._transitionState, null);
  out.remove();
});

test('a newer setSource supersedes a live window: it closes (camera off, old asset released) before the next swap starts', async (t) => {
  const { out, v, frame, opts } = await liveRig(t, { durationMs: 10000 });
  const e1 = out.mesh.entity;
  const first = out.setSource('b.sog', opts);
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  frame(10);
  assert.ok(v._live.active);
  const second = out.setSource('c.sog', { transition: 'cut' });
  await first;
  assert.equal(v._live.active, false);
  assert.equal(e1.enabled, false);
  await second;
  out.remove();
});

// ── 13c. the live outgoing PRE-SORT (the frozen bridge, removed) ────────────────────────────

test('PRE-SORT: the live camera sorts the CURRENT asset before the swap; the overlay samples the live target from the swap frame on (no frozen bridge)', async (t) => {
  const { out, v, frame, pushed, camerasMap, opts, rec, clock } = await liveRig(t, { presort: true });
  const e1 = out.mesh.entity;
  e1.gsplat.layers = [0]; // World, as the engine's default
  const done = out.setSource('b.sog', opts);
  await settle(() => v._live?.warming === true);
  const live = v._live;
  assert.equal(v._captureWaiters.length, 0, 'no capture yet: the swap waits for the pre-sort');
  assert.equal(out.mesh.entity, e1, 'the current asset is still THE asset');
  assert.deepEqual(e1.gsplat.layers, [0, pushed[0].id], 'on its own layer AND the live layer (the eye keeps drawing it)');
  assert.equal(live.cam.enabled, true, 'the live camera renders it into its target already');
  assert.equal(live.active, false, 'not a live window yet');
  frame(10); // drawn once, but the fresh manager has not sorted
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(v._captureWaiters.length, 0, 'still waiting: unsorted');
  assert.equal(live.views.length, 1, 'the live camera gets the eye views while warming');
  sortLive(v, camerasMap);
  frame(10); // the hook sees warmReady
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick(); // the capture (kept as the fallback source)
  await settle(() => out.mesh.entity !== e1);
  assert.equal(live.active, true);
  assert.equal(live.warmed, true, 'this window was pre-sorted');
  assert.deepEqual(e1.gsplat.layers, [pushed[0].id], 'off World only: the live layer keeps its placement (and its sorted manager)');
  const parts = rec.meshInstances.filter((mi) => /Snapshot/.test(mi.material.desc.uniqueName));
  assert.equal(parts[1].material.params.get('dxrSnap'), live.tex, 'the overlay samples the LIVE target in the swap task itself');
  assert.equal(v.diagImageState().overlay, 'live');
  frame(0);
  frame(0); // clock starts
  clock.T += 50;
  frame();
  near(parts[1].material.params.get('dxrSnapAlpha'), 0.5, 1e-9, 'the same lerp');
  clock.T += 60;
  frame();
  await done;
  assert.equal(live.active, false);
  assert.equal(live.warming, false);
  assert.equal(e1.enabled, false, 'released at the end');
  out.remove();
});

test('PRE-SORT dropped: cancelLiveWarm puts the asset back on only its own layers, camera off; a cut / frozen swap never warms', async (t) => {
  const { out, v, pushed, opts } = await liveRig(t, { presort: true });
  const e1 = out.mesh.entity;
  e1.gsplat.layers = [0];
  assert.equal(v.warmLiveOutgoing(e1), true);
  assert.deepEqual(e1.gsplat.layers, [0, pushed[0].id]);
  assert.equal(v.warmLiveOutgoing(e1), true, 'idempotent on the same asset');
  v.cancelLiveWarm();
  assert.deepEqual(e1.gsplat.layers, [0], 'back on World only');
  assert.equal(v._live.cam.enabled, false);
  assert.equal(v._live.rt, null, 'target freed');
  // a frozen swap: no pre-sort, no live window
  const done = out.setSource('b.sog', { ...opts, outgoing: 'frozen' });
  await settle(() => v._captureWaiters.length === 1);
  assert.equal(v._live.warming, false, 'frozen: nothing warmed');
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  out.setSource('c.sog', { transition: 'cut' }); // supersedes; the crossfade finishes
  await done;
  out.remove();
});

test('PRE-SORT times out (a hidden tab, a stalled sorter): the swap goes ahead on the frozen bridge', async (t) => {
  const { out, v, frame, camerasMap, opts } = await liveRig(t, { presort: true });
  const e1 = out.mesh.entity;
  // No frames at all for the pre-sort: liveWarmed resolves false on its timeout.
  const warmed = v.liveWarmed(5);
  assert.equal(await warmed, false, 'nothing warming: false at once');
  v.warmLiveOutgoing(e1);
  assert.equal(await v.liveWarmed(5), false, 'no frame within the timeout: false');
  v.cancelLiveWarm();
  const done = out.setSource('b.sog', opts);
  await settle(() => v._live?.warming === true);
  out.setSource('c.sog', { transition: 'cut' }); // supersedes during the pre-sort
  await done;
  assert.equal(v._live.warming, false, 'the newer (cut) swap dropped the pre-sort');
  assert.equal(v._live.active, false);
  sortLive(v, camerasMap);
  frame(10);
  out.remove();
});

// ── 13d. transition diagnostics (diag / ?dxrdiag — ./inline3d-splat-diag.js) ────────────────

/** Two eye views, head at x = hx, for the woven onFrame (fresh arrays each call, as a browser). */
function eyeViews(hx, proj = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0]) {
  return [-1, 1].map((sg) => {
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, hx + sg * 0.032, 0, 0, 1];
    return { eye: sg < 0 ? 'left' : 'right', projectionMatrix: Float32Array.from(proj), transform: { matrix: Float32Array.from(m) } };
  });
}
const halfLayer = { getViewport: (vw) => ({ x: vw.eye === 'left' ? 0 : 160, y: 0, width: 160, height: 180 }) };

test('diag: every woven frame is recorded — a bit-identical repeat is HELD, a moving head is not; the overlay is excluded from the weave', async (t) => {
  const { out, v, wallRec } = await liveRig(t, { withWall: true, diag: true });
  const d = globalThis.window.__dxrDiag.last;
  assert.ok(d, 'window.__dxrDiag.last is this tile');
  wallRec.onFrame(eyeViews(0), halfLayer);
  wallRec.onFrame(eyeViews(0.001), halfLayer);
  wallRec.onFrame(eyeViews(0.001), halfLayer); // the browser handed back the same views
  wallRec.onFrame(eyeViews(0.001), halfLayer);
  wallRec.onFrame(eyeViews(0.002), halfLayer);
  const f = d.frames.slice(-5);
  assert.deepEqual(f.map((x) => x.held), [false, false, true, true, false]);
  near(f[1].delta, 0.001, 1e-6, 'eye move in world units');
  near(f[1].rel, 0.001 / 0.064, 1e-4, 'in eye separations');
  near(f[1].ipd, 0.064, 1e-6);
  assert.equal(f[1].img, 'none');
  assert.ok(typeof d.dump() === 'string' && JSON.parse(d.dump()).frames.length >= 5, 'dump() is JSON');
  assert.ok(JSON.parse(globalThis.window.__dxrDiag.dump()).tiles.length >= 1);
  out.remove();
  assert.ok(!globalThis.window.__dxrDiag.tiles.includes(d), 'remove() unregisters the tile');
});

test('diag: a transition is summarised — phases, rig pushes with values, HELD run / frozen image / gap verdicts', async (t) => {
  const LENS_B = { ...LENS, fx: 1400, fy: 1400 };
  const cam = (lens, off) => ({ ...fakeFlat(600, off), gsplatData: { numSplats: 600, meta: { camera: { convention: 'opencv', intrinsics: lens } } } });
  const { out, v, frame, wallRec, camerasMap, clock } = await liveRig(t, { withWall: true, diag: 'cold,nooverlay', queue: [cam(LENS, 0), cam(LENS_B, 5)] });
  const d = globalThis.window.__dxrDiag.last;
  assert.equal(out.rig.type, 'camera');
  const rigs0 = wallRec.rigs.length;
  assert.ok(rigs0 >= 1, 'the first photo declared its camera rig');
  const done = out.setSource('b.sog', { transition: 'crossfade', durationMs: 100 });
  await settle(() => v._captureWaiters.length === 1);
  wallRec.onFrame(eyeViews(0), halfLayer); // draws → _afterTick → capture
  await settle(() => out.mesh.entity.gsplat.getParameter !== undefined && d.phase === 'window');
  assert.ok(wallRec.rigs.length > rigs0, 'the incoming photo re-declared ITS rig at the swap');
  const pushed = d.events.filter((e) => e.type === 'rig');
  assert.ok(pushed.length >= 2 && pushed.at(-1).sinceCall >= 0, 'every push logged, timed from the call');
  near(pushed.at(-1).rig.verticalFov, wallRec.rigs.at(-1).verticalFov, 1e-4, 'with its values');
  assert.notEqual(pushed.at(-1).rig.verticalFov, pushed[0].rig.verticalFov, 'a DIFFERENT lens: the new photo’s rig');
  // held frames, then the frozen bridge (cold: unsorted), then a big gap
  clock.T += 16; wallRec.onFrame(eyeViews(0), halfLayer); // held (same as previous)
  clock.T += 16; wallRec.onFrame(eyeViews(0), halfLayer); // held
  clock.T += 16; wallRec.onFrame(eyeViews(0.003), halfLayer);
  clock.T += 120; wallRec.onFrame(eyeViews(0.004), halfLayer); // a 120 ms gap
  sortLive(v, camerasMap);
  for (let i = 0; i < 12; i++) {
    clock.T += 16;
    wallRec.onFrame(eyeViews(0.004 + i * 0.001), halfLayer);
  }
  await done;
  assert.equal(d.phase, 'settle');
  clock.T += 1200;
  wallRec.onFrame(eyeViews(0.02), halfLayer); // a second after settle: the summary closes
  const s = d.transitions.at(-1);
  assert.ok(s, 'summary written');
  assert.deepEqual(s.phases.map((p) => p.phase), ['swap', 'window', 'settle']);
  assert.equal(s.detail.transition, 'crossfade');
  assert.ok(s.heldRunMax >= 2, 'the held run is counted');
  assert.ok(s.frozenImageFrames >= 2, 'the cold bridge shows as frozen-image frames');
  assert.ok(s.maxFrameGapMs >= 120, 'the gap');
  assert.match(s.verdict, /TRACKING-HELD/);
  assert.match(s.verdict, /IMAGE-FROZEN/);
  assert.match(s.verdict, /MAIN-THREAD gap/);
  assert.ok(s.marks.some((m) => m.name === 'outgoing' && /cold/.test(m.detail.mode)));
  assert.ok(s.rigs.length >= 1, 'the rig pushes inside the window');
  assert.ok(s.window.length >= 10, 'the frames kept for the frozen strip');
  out.remove();
});

test("diag kill switches: 'norig' drops every rig re-declaration after the first setSource; 'frozen' forces the frozen outgoing; 'nowarm' skips the shader pre-warm", async (t) => {
  const LENS_B = { ...LENS, fx: 1400, fy: 1400 };
  const cam = (lens, off) => ({ ...fakeFlat(600, off), gsplatData: { numSplats: 600, meta: { camera: { convention: 'opencv', intrinsics: lens } } } });
  const { out, v, wallRec } = await liveRig(t, { withWall: true, diag: 'norig,frozen,nowarm,nooverlay', queue: [cam(LENS, 0), cam(LENS_B, 5), cam(LENS, 9)] });
  const d = globalThis.window.__dxrDiag.last;
  assert.deepEqual([...d.switches].sort(), ['frozen', 'nooverlay', 'norig', 'nowarm']);
  const rigs0 = wallRec.rigs.length;
  const kept = JSON.stringify(wallRec.rigs.at(-1));
  let shaders = 0;
  const SM = v.pc.ShaderMaterial;
  v.pc.ShaderMaterial = class extends SM { constructor(desc) { super(desc); if (!/Snapshot/.test(desc.uniqueName || '')) shaders++; } };
  const prep = await out.prepareSource('b.sog', { transition: 'wavefront' });
  assert.equal(shaders, 0, 'nowarm: no pre-warm material built');
  const done = out.setSource(prep, { transition: 'crossfade', durationMs: 50 });
  await settle(() => v._captureWaiters.length === 1);
  assert.equal(v._live?.warming ?? false, false, "frozen: no live pre-sort");
  wallRec.onFrame(eyeViews(0), halfLayer);
  await settle(() => d.phase === 'window');
  assert.equal(wallRec.rigs.length, rigs0, 'norig: nothing new reached the layer');
  assert.equal(JSON.stringify(wallRec.rigs.at(-1)), kept, 'the first photo’s rig is still the declared one');
  assert.ok(d.events.some((e) => e.type === 'rig-dropped'), 'the dropped re-declaration is logged');
  assert.ok(!v._live?.active, "frozen: no live window (the 1.12.1 path)");
  for (let i = 0; i < 10; i++) wallRec.onFrame(eyeViews(i * 0.001), halfLayer);
  out.setSource('c.sog', { transition: 'cut' });
  await done;
  out.remove();
});

test('outgoingChain: N = R_o·K_o·D_o·(K_n·D_n)⁻¹ — the old lens frame seen through the new one; two identical frames cancel to R_o', async () => {
  const { outgoingChain } = await import('../js/inline3d-splat-live.js');
  const q = (deg) => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
  const compose = (ch) => {
    const trs = (x) => { const m = poseMatrix(x.position, x.rotation); for (let i = 0; i < 12; i++) if (i % 4 !== 3) m[i] *= x.scale; return m; };
    const S = poseMatrix([0, 0, 0], [0, 0, 0, 1]);
    S[0] = ch.scale[0]; S[5] = ch.scale[1]; S[10] = ch.scale[2];
    return mat4Mul(mat4Mul(trs(ch.n1), S), trs(ch.n3));
  };
  const D = (c, tt) => { const m = poseMatrix([0, 0, 0], [0, 0, 0, 1]); m[0] = c * tt; m[5] = c * tt; m[10] = c; return m; };
  const R = poseMatrix([0.1, -0.2, 0.3], q(12));
  for (let i = 0; i < 12; i++) if (i % 4 !== 3) R[i] *= 1.7; // the rig scale (fit)
  const oldF = { rig: R, pose: poseMatrix([0, 0, 0.4], q(-5)), c: 0.9, t: 0.35 };
  const newF = { rig: poseMatrix([0, 0, 0], [0, 0, 0, 1]), pose: poseMatrix([0.05, 0, 0.2], q(8)), c: 2.4, t: 0.52 };
  const N = compose(outgoingChain(oldF, newF));
  // N · K_n · D_n must equal R_o · K_o · D_o: the new window maps onto the old one.
  const lhs = mat4Mul(N, mat4Mul(newF.pose, D(newF.c, newF.t)));
  const rhs = mat4Mul(oldF.rig, mat4Mul(oldF.pose, D(oldF.c, oldF.t)));
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(lhs[i] - rhs[i]) < 1e-9, `N·K_n·D_n [${i}] ${lhs[i]} vs ${rhs[i]}`);
  const same = compose(outgoingChain(oldF, { ...oldF, rig: newF.rig }));
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(same[i] - R[i]) < 1e-9, 'same lens → the old rig node alone');
});

test('prepareSource: loads in the background, setSource(prepared) swaps with no load; single use; dispose() unloads; remove() drops what is left', async (t) => {
  const { rec, out, v, opts } = await liveRig(t, { outgoing: 'frozen' });
  const loads = [];
  const load0 = v.app.assets.load;
  v.app.assets.load = (a) => (loads.push(a.name), load0(a));
  const prepared = await out.prepareSource('b.sog');
  assert.deepEqual(loads, ['b.sog'], 'fetched + decoded + uploaded now');
  assert.equal(prepared.state, 'ready');
  assert.equal(prepared.numSplats, 600);
  const e1 = out.mesh.entity;
  const done = out.setSource(prepared, opts);
  await settle(() => v._captureWaiters.length === 1);
  assert.deepEqual(loads, ['b.sog'], 'no second load on the transition path');
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  assert.equal(out.mesh.asset.name, 'b.sog');
  assert.equal(prepared.state, 'used');
  await assert.rejects(out.setSource(prepared), /prepared source that was already used/);
  const p2 = await out.prepareSource('c.sog');
  p2.dispose();
  assert.equal(p2.state, 'disposed');
  const a2 = rec.removed.at(-1);
  assert.ok(a2.name === 'c.sog' && a2.unloaded, 'dispose() removes + unloads the asset');
  await assert.rejects(out.setSource(p2), /already disposed/);
  const p3 = await out.prepareSource('c.sog');
  await assert.rejects(out.setSource({ ...p3 }), /from another handle/); // a copy: not ours
  out.setSource('d.sog').catch(() => {});
  await done;
  out.remove();
  assert.equal(p3.state, 'disposed', 'remove() disposes a prepared asset nobody used');
});

test('boundsFromPositionsAsync: bit-identical to boundsFromPositions, yielding between the per-axis selections and the window pass', async () => {
  const { boundsFromPositions: sync, boundsFromPositionsAsync } = await import('../js/inline3d-viewer.js');
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const xyz = new Float32Array(30000 * 3).map((_, i) => (i % 3 === 2 ? 2 + rnd() : rnd() - 0.5) * (i === 99 ? 1e4 : 1));
  let yields = 0;
  const a = await boundsFromPositionsAsync(xyz, undefined, async () => { yields++; });
  assert.deepEqual(a, sync(xyz));
  assert.equal(yields, 3, 'one per axis (the last before the window pass)');
  assert.deepEqual(await boundsFromPositionsAsync(xyz.subarray(0, 30), undefined, async () => {}), sync(xyz.subarray(0, 30)), 'untrimmed small set');
});


test('an entity effect that ends puts the work buffer back on AUTO (ONCE alone left the engine placement on ALWAYS: re-render + re-sort every frame)', async (t) => {
  const { out, v, frame, opts } = await liveRig(t, { transition: 'wavefront', durationMs: 60, outgoing: 'frozen' });
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', opts);
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  const g = out.mesh.entity.gsplat;
  const seen = [];
  let val = g.workBufferUpdate;
  const first = val;
  Object.defineProperty(g, 'workBufferUpdate', { get: () => val, set: (x) => { seen.push(x); val = x; }, configurable: true });
  for (let i = 0; i < 30; i++) {
    frame(10);
    await new Promise((r) => setTimeout(r, 0));
  }
  await done;
  assert.ok(first === 2 || seen.includes(2), 'ALWAYS while the ridge plays');
  assert.deepEqual(seen.slice(-2), [0, 1], 'AUTO, then ONE clean re-render');
  out.remove();
});


// ── 13c. setSource: particle transitions (swarm, burst, shimmer-cross, dust) ─────────────────

test('particle transitions: validated before anything loads; linear shared clock, 2–3 s; no reveal; spans overlap', async () => {
  const { PARTICLE_TRANSITIONS, particleSpan } = await import('../js/inline3d-splat-effects.js');
  const { resolveSwap } = await import('../js/inline3d-splat-playcanvas.js');
  for (const name of ['swarm', 'burst', 'shimmer-cross', 'dust']) {
    const p = resolveSwap({ transition: name });
    assert.ok(PARTICLE_TRANSITIONS[name], name);
    assert.ok(p.durationMs >= 2000 && p.durationMs <= 3000, `${name}: ~2–3 s`);
    assert.equal(p.easing, 'linear', `${name}: each particle eases; the shared clock is linear`);
    assert.ok(p.particles, name);
    assert.throws(() => resolveSwap({ transition: name, reveal: 'sweep' }), /its own reveal/);
  }
  assert.equal(resolveSwap({ transition: 'swarm' }).particles.out.effect, 'assemble');
  assert.equal(resolveSwap({ transition: 'burst' }).particles.in.effect, 'converge');
  assert.equal(resolveSwap({ transition: 'shimmer-cross' }).particles.out.effect, 'shimmer');
  assert.equal(resolveSwap({ transition: 'dust' }).particles.in.effect, 'dissolve-in');
  assert.throws(() => resolveSwap({ transition: 'morph' }), /setSource transition 'morph'/, 'morph was prototyped and dropped');
  // shared particle options reach both sides; per-side overrides; bad values throw at the call
  const p = resolveSwap({ transition: 'swarm', order: 'noise', maxDisparity: 0, incomingFx: { spread: 0.2 } });
  assert.equal(p.particles.out.opts.order, 'noise');
  assert.equal(p.particles.in.opts.maxDisparity, 0);
  assert.equal(p.particles.in.opts.spread, 0.2);
  assert.throws(() => resolveSwap({ transition: 'swarm', stagger: 2 }), /stagger/);
  assert.throws(() => resolveSwap({ transition: 'dust', overlap: 1.5 }), /overlap/);
  assert.throws(() => resolveSwap({ transition: 'swarm', outgoingFx: 3 }), /outgoingFx/);
  // the spans: out over [0, (1+v)/2], in over [(1−v)/2, 1]
  near(particleSpan(0, 0.4, 'out'), 0, 1e-12);
  near(particleSpan(0.7, 0.4, 'out'), 1, 1e-12);
  near(particleSpan(0.3, 0.4, 'in'), 0, 1e-12);
  near(particleSpan(0.65, 0.4, 'in'), 0.5, 1e-12);
  near(particleSpan(1, 0.4, 'in'), 1, 1e-12);
});

test('swarm (LIVE): the outgoing asset plays assemble in reverse on the live camera, the incoming forwards; one clock; A OVER B; the end is a cut', async (t) => {
  const { rec, out, v, frame, camerasMap, clock } = await liveRig(t);
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { transition: 'swarm', durationMs: 1000 });
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  const live = v._live;
  assert.ok(live?.active, 'the outgoing photo is live (it moves)');
  assert.match(e1.gsplat.modifier.glsl, /dxrFx_assemble_center\(center\)/, 'outgoing: its own entity modifier');
  assert.match(e2.gsplat.modifier.glsl, /dxrFx_assemble_center\(center\)/, 'incoming: its own');
  assert.equal(e1.gsplat.workBufferUpdate, 2, 'both re-render their work buffers while they move');
  assert.equal(e2.gsplat.workBufferUpdate, 2);
  assert.equal(e1.gsplat.getParameter('dxrFx_assemble_amount'), 1, 'the outgoing one starts untouched');
  assert.equal(e2.gsplat.getParameter('dxrFx_assemble_amount'), 0, 'the incoming one starts hidden');
  assert.deepEqual(out.effects(), [], 'driven by setSource: not a page effect');
  const parts = rec.meshInstances.filter((mi) => /Snapshot/.test(mi.material.desc.uniqueName));
  const over = () => parts[0].material.params.get('dxrSnapOver');
  frame();
  assert.equal(over(), 0, 'bridge (frozen capture, not yet sorted): the old frame alone');
  sortLive(v, camerasMap);
  frame(); // ready → live source
  frame(); // clock starts
  assert.equal(parts[1].material.params.get('dxrSnap'), live.tex);
  assert.equal(over(), 1, 'the live outgoing image OVER the incoming one');
  assert.equal(v._transitionState.raw, 0);
  clock.T += 500;
  frame();
  near(v._transitionState.raw, 0.5, 1e-9);
  const ov = particleSpanOf('out', 0.5), iv = particleSpanOf('in', 0.5);
  near(e1.gsplat.getParameter('dxrFx_assemble_amount'), 1 - ov, 1e-9, 'outgoing amount = 1 − its span');
  near(e2.gsplat.getParameter('dxrFx_assemble_amount'), iv, 1e-9, 'incoming amount = its span');
  near(e2.gsplat.getParameter('dxrFx_assemble_time'), 0.5, 1e-9, 'time from the shared clock');
  clock.T += 600;
  frame();
  await done;
  assert.equal(e2.gsplat.modifier, null, 'incoming modifier deleted: the engine default, exactly');
  assert.equal(e2.gsplat.workBufferUpdate, 1, 'back off ALWAYS');
  assert.equal(live.active, false, 'live camera off');
  assert.ok(parts.every((mi) => !mi.visible), 'overlay hidden');
  assert.equal(e1.enabled, false, 'outgoing released');
  assert.equal(v._transitionState, null);
  out.remove();
});

function particleSpanOf(side, t) {
  const v = 0.45; // swarm's overlap
  const a = side === 'out' ? 0 : (1 - v) / 2;
  const b = side === 'out' ? (1 + v) / 2 : 1;
  return Math.min(1, Math.max(0, (t - a) / (b - a)));
}

test("particle transitions with outgoing:'frozen': the snapshot fades out over the outgoing span while the new photo plays in", async (t) => {
  const { rec, out, v, frame, clock } = await liveRig(t, { outgoing: 'frozen' });
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { transition: 'dust', durationMs: 1000, outgoing: 'frozen' });
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  assert.ok(!v._live?.active, 'no live camera');
  assert.equal(e1.enabled, false, 'the frozen frame shows the old photo: released at once');
  assert.match(e2.gsplat.modifier.glsl, /dxrFx_dissolve_in_center/);
  const parts = rec.meshInstances.filter((mi) => /Snapshot/.test(mi.material.desc.uniqueName));
  frame();
  frame();
  clock.T += 350; // dust: out span [0, 0.7]
  frame();
  near(parts[1].material.params.get('dxrSnapAlpha'), 0.5, 1e-9, 'frozen A fades over its span');
  clock.T += 700;
  frame();
  await done;
  assert.equal(e2.gsplat.modifier, null);
  out.remove();
});

test('particle transition with no frame to capture (hidden tab / no copy): the one-pass crossfade, no particles', async (t) => {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc(); // no RenderTarget: captureFrame() → false
  rec.queue = [fakeFlat(300, 0), fakeFlat(300, 5)];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, []);
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { transition: 'swarm', durationMs: 100 });
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  assert.match(e2.gsplat.modifier.glsl, /dxrFx_xfade_color/, 'the one-pass crossfade');
  assert.doesNotMatch(e2.gsplat.modifier.glsl, /assemble/);
  for (let i = 0; i < 4; i++) ((T += 60), out.viewer._tick());
  await done;
  assert.equal(e2.gsplat.modifier, null, 'end state: the untouched asset');
  assert.equal(e1.enabled, false);
  out.remove();
});

/** A fake engine mesh instance (what a gsplat manager's renderer draws with). */
function fakeMi(name) {
  return {
    name,
    visible: true,
    parameters: {},
    setParameter(n, v) {
      this.parameters[n] = { data: v };
    },
    deleteParameter(n) {
      delete this.parameters[n];
    },
  };
}

test('particle transitions render at RENDER TIME when the managers are reachable: one tile chunk, each photo on its own mesh instance, no work-buffer modifiers; a hidden photo is not drawn; the end is the default', async (t) => {
  const { rec, out, v, frame, camerasMap, clock } = await liveRig(t);
  const eyeMi = fakeMi('eye');
  camerasMap.set(v.eye.camera.camera, { layersMap: new Map([['world', { gsplatManager: { renderer: { meshInstance: eyeMi } } }]]) });
  const e1 = out.mesh.entity;
  const done = out.setSource('b.sog', { transition: 'swarm', durationMs: 1000 });
  await settle(() => v._captureWaiters.length === 1);
  v._afterTick();
  await settle(() => out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  assert.equal(v._transitionPath, 'render');
  assert.equal(e1.gsplat.modifier, null, 'no work-buffer modifier: no rewrite + re-sort per frame');
  assert.equal(e2.gsplat.modifier, null);
  assert.equal(e1.gsplat.workBufferUpdate, 0);
  const chunk = rec.tileChunks.get('gsplatModifyVS');
  assert.match(chunk, /dxrFx_transition_center\(center\)/, 'ONE body for both photos');
  assert.equal(chunk.split('void dxrFx_transition_center(').length - 1, 1);
  assert.equal(rec.tileParams.get('dxrFx_transition_amount'), 1, 'material value = the untouched photo');
  assert.deepEqual(out.effects(), []);
  const amt = (mi) => mi.parameters.dxrFx_transition_amount?.data;
  assert.equal(amt(eyeMi), 0, 'incoming: amount 0 on the eye manager');
  assert.equal(eyeMi.visible, false, 'nothing of it to draw: its draw is skipped');
  // the live manager appears (sorted) with its own mesh instance
  const liveMi = fakeMi('live');
  sortLive(v, camerasMap);
  camerasMap.get(v._live.cam.camera.camera).layersMap.get(v._live.layer).gsplatManager.renderer = { meshInstance: liveMi };
  frame();
  frame();
  frame();
  assert.equal(amt(liveMi), 1, 'outgoing: untouched at the clock start');
  clock.T += 500;
  frame();
  near(amt(liveMi), 1 - particleSpanOf('out', 0.5), 1e-9);
  near(amt(eyeMi), particleSpanOf('in', 0.5), 1e-9);
  assert.equal(eyeMi.visible, true, 'drawn again once its span has begun');
  assert.equal(liveMi.parameters.dxrFx_transition_time.data, 0.5);
  assert.equal(liveMi.parameters.dxrFx_transition_van.data, 0.45, "each photo's own options");
  assert.equal(eyeMi.parameters.dxrFx_transition_van.data, 0.35);
  clock.T += 600;
  frame();
  await done;
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false, 'chunk deleted: the engine default, exactly');
  assert.ok(!Object.keys(eyeMi.parameters).some((k) => k.startsWith('dxrFx_transition_')), 'its values removed from the eye mesh instance');
  assert.equal(eyeMi.visible, true);
  assert.equal(v._live.active, false);
  assert.equal(e1.enabled, false);
  out.remove();
});

test("particle transitions: one order for both photos; 'layers' refused (a render-time body has no file index)", async () => {
  const { resolveSwap } = await import('../js/inline3d-splat-playcanvas.js');
  assert.throws(() => resolveSwap({ transition: 'swarm', order: 'layers' }), /reveal-only order/);
  assert.throws(() => resolveSwap({ transition: 'dust', outgoingFx: { order: 'radial' } }), /same order/);
  assert.equal(resolveSwap({ transition: 'dust', order: 'random' }).particles.out.opts.order, 'random');
});

test('prepareSource(src, { transition }): validates the transition at the call, pre-warms best-effort, and still resolves a usable prepared source', async (t) => {
  const { out, v } = await liveRig(t);
  await assert.rejects(out.prepareSource('b.sog', { transition: 'nope' }), /setSource transition 'nope'/);
  await assert.rejects(out.prepareSource('b.sog', { transition: 'swarm', order: 'layers' }), /reveal-only order/);
  await assert.rejects(out.prepareSource('b.sog', 3), /prepareSource options must be an object/);
  v.eye.camera.camera.shaderParams = {}; // the fake has no renderers: only the overlay path runs
  const prep = await out.prepareSource('b.sog', { transition: 'swarm' });
  assert.equal(prep.state, 'ready');
  assert.ok(v._snap?.parts, 'the overlay quads exist already (their shaders compile in the dwell)');
  prep.dispose();
  out.remove();
});

// ── handle.setRig: live, reversible display/camera rig switch ───────────────────────────────

const CAM_BLOCK = {
  convention: 'opencv',
  rest: { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
  intrinsics: { fx: 900, fy: 900, cx: 640, cy: 360, width: 1280, height: 720 },
  focus: { point: [0, 0, 2.5] },
};
function camFlat(n = 600) {
  const r = fakeFlat(n, 0);
  r.gsplatData.meta = { camera: CAM_BLOCK };
  return r;
}
/** A glTF-ish render component under handle.engine.root, with one world AABB. */
function addMesh(pc, out, center, half) {
  const e = new pc.Entity('page-mesh', out.engine.app);
  e.render = { enabled: true, entity: e, meshInstances: [{ aabb: { center: { x: center[0], y: center[1], z: center[2] }, halfExtents: { x: half[0], y: half[1], z: half[2] } } }] };
  out.engine.root.addChild(e);
  return e;
}
function rigWall() {
  const pushed = [];
  return {
    pushed,
    wall: { supported: true, addScene: () => ({ exclude() {}, unexclude() {}, remove() {}, setViewRig: (r) => pushed.push(JSON.parse(JSON.stringify(r))) }) },
  };
}
const viewState = (v) => ({
  pose: Array.from(v.mono.pose),
  proj: Array.from(v.mono.proj),
  fov: v.mono.fov,
  far: v.mono.far,
  capture: v.mono.capture,
  rig: Array.from(v.rigMatrix()),
  fit: v._fitScale,
  idle: v.idleSpin,
  tone: v.toneMapping,
});

test("setRig('display'): frames the meshes under root on addModel's defaults, declares a display rig, pose to rest", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  assert.equal(out.rig.type, 'camera');
  assert.equal(pushed.at(-1).type, 'camera');
  out.setPose({ yaw: 12, zoom: 1.5 });
  addMesh(pc, out, [0.5, 1, -2], [0.1, 0.2, 0.05]);
  out.mesh.entity.enabled = false; // the page hides the splat
  const r = await out.setRig('display');
  assert.equal(r, out);
  assert.equal(out.rig.type, 'display');
  assert.equal(out.rig.typeSource, 'setRig');
  assert.equal(out.rig.frame.source, 'root', 'the hidden splat is not framed');
  assert.deepEqual(out.rig.frame.center, [0.5, 1, -2]);
  const v = out.viewer;
  assert.equal(v.mono.capture, null, 'off the capture lens');
  assert.equal(v.vH, 0.24);
  near(v._fitScale, fitScale({ extent: [0.2, 0.4, 0.1], fit: 'contain', margin: 0.8, vH: 0.24, aspect: 320 / 180, fitSweep: true, depthLimit: 4 }), 1e-12, 'addModel fit');
  assert.deepEqual(v.getFocus(), { x: 0.5, y: 1, z: -2 });
  assert.equal(v._focusRecentres, true, 'orbits the frame centre');
  assert.deepEqual(v.getPose(), { yaw: 0, pitch: 0, zoom: 1, roll: 0, depthOffset: 0 }, 'rest');
  assert.equal(v.idleSpin, 8, "addModel's idle spin");
  assert.deepEqual(pushed.at(-1), {
    type: 'display', position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 },
    virtualDisplayHeight: 0.24, ipdFactor: 1, parallaxFactor: 1, perspectiveFactor: 1,
  });
  assert.equal(v.toneMapping, 'neutral', "addModel's tone mapping while the splat is hidden");
  assert.equal(v.eye.camera.toneMapping, pc.TONEMAP_NEUTRAL);
  assert.equal(out.engine.app.scene.envAtlas?.isAtlas, true, "addModel's neutral studio (the page had none)");
  // Splat shown again: its colours are display-referred, tone mapping back to none on the next tick.
  out.mesh.entity.enabled = true;
  v._tick();
  assert.equal(v.eye.camera.toneMapping, pc.TONEMAP_NONE);
  out.remove();
});

test("setRig round trip: display → camera lands on the exact pre-switch rest and the same declared rig; 'auto' = load", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  const before = viewState(out.viewer);
  const rigBefore = { ...out.rig };
  const declBefore = pushed.at(-1);
  const focusBefore = out.getFocus();
  addMesh(pc, out, [0, 0, 1], [0.1, 0.1, 0.1]);
  const scene = out.engine.app.scene;
  await out.setRig('display', { virtualDisplayHeight: 0.3, fit: 'cover' });
  const atlas = scene.envAtlas;
  assert.ok(atlas);
  assert.equal(out.viewer.vH, 0.3);
  await out.setRig('camera');
  assert.deepEqual(viewState(out.viewer), before, 'bit-identical camera, lens, rig node, fit, idle, tone');
  assert.deepEqual(pushed.at(-1), declBefore, 'the same camera-rig descriptor');
  assert.deepEqual(out.getFocus(), focusBefore);
  assert.equal(out.rig.typeSource, 'setRig');
  for (const k of ['type', 'intrinsicsSource', 'focusSource', 'convergence']) assert.deepEqual(out.rig[k], rigBefore[k], k);
  assert.deepEqual(out.rig.focus, rigBefore.focus);
  assert.equal(scene.envAtlas, null, 'the IBL setRig installed is removed');
  assert.equal(atlas.destroyed, true);
  await out.setRig('auto');
  assert.equal(out.rig.typeSource, rigBefore.typeSource, 'the waterfall result, as at load');
  assert.deepEqual(viewState(out.viewer), before);
  out.remove();
});

test("setRig('display') with no meshes frames the splat like a display-rig addSplat; an explicit frame wins; env left alone if the page set one", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  const pageEnv = { mine: true };
  out.engine.app.scene.envAtlas = pageEnv;
  await out.setRig('display');
  assert.equal(out.rig.frame.source, 'splat');
  near(out.viewer._fitScale, fitScale({ extent: out.frame.extent, vH: 0.24, aspect: 320 / 180 }), 1e-12);
  assert.equal(out.engine.app.scene.envAtlas, pageEnv, "the page's own lighting is never replaced");
  await out.setRig('display', { frame: { center: [1, 2, 3], extent: { x: 2, y: 2, z: 2 } }, idleSpin: 0 });
  assert.equal(out.rig.frame.source, 'caller');
  assert.deepEqual(out.viewer.getFocus(), { x: 1, y: 2, z: 3 });
  assert.equal(out.viewer.idleSpin, 0);
  out.remove();
});

test('setRig is sticky across setSource until setRig("auto")', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.queue = [camFlat(), camFlat(), camFlat()];
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  addMesh(pc, out, [0, 0, 0], [0.2, 0.2, 0.2]);
  out.mesh.entity.enabled = false;
  await out.setRig('display', { environment: 'none' });
  await out.setSource('b.sog');
  assert.equal(out.rig.type, 'display', 'the new asset is resolved on the chosen rig');
  assert.equal(out.rig.typeSource, 'setRig');
  assert.equal(out.viewer.mono.capture, null);
  await out.setRig('auto');
  assert.equal(out.rig.type, 'camera');
  assert.equal(out.rig.typeSource, 'block-present');
  out.remove();
});

test("setRig('display', { environment: 'room' }): three's room IBL + tone mapping 'none'; switching environment swaps the IBL; an explicit toneMapping wins", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const sources = [];
  const gen = pc.EnvLighting.generateLightingSource;
  pc.EnvLighting.generateLightingSource = (src, o) => (sources.push(src.o.name), gen(src, o));
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  addMesh(pc, out, [0, 0, 0], [0.1, 0.1, 0.1]);
  out.mesh.entity.enabled = false;
  const scene = out.engine.app.scene;
  await out.setRig('display', { environment: 'room' });
  assert.deepEqual(sources, ['inline3d-room']);
  assert.equal(out.viewer.toneMapping, 'none', "room defaults to three's (untonemapped) look");
  const room = scene.envAtlas;
  assert.equal(room?.isAtlas, true);
  await out.setRig('display', { environment: 'room' });
  assert.equal(scene.envAtlas, room, 'the same environment again is kept, not rebuilt');
  await out.setRig('display');
  assert.deepEqual(sources, ['inline3d-room', 'inline3d-neutral-studio'], 'the default is the neutral studio');
  assert.equal(room.destroyed, true, 'the room atlas it replaced is released');
  assert.equal(out.viewer.toneMapping, 'neutral');
  await out.setRig('display', { environment: 'room', toneMapping: 'neutral' });
  assert.equal(out.viewer.toneMapping, 'neutral', 'an explicit toneMapping wins over the environment default');
  await out.setRig('camera');
  assert.equal(scene.envAtlas, null, 'removed on the way out');
  out.remove();
});

test("setRig('display'): a transmissive mesh under root gets the grab pass, transmissive-first sorting and the per-eye grab chunk; setRig('camera') drops the grab", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  // 2.23+-shaped (screen_size in the view block); the real chunks: test/playcanvas-chunks.test.mjs.
  const engineChunk = 'vec3 evalRefractionColor(vec3 v) {\n\tvec2 uv = getGrabScreenPos(projectionPoint);\n\tfloat refractionLod = log2(screen_size.x);\n}';
  pc.ShaderChunks = { get: () => ({ get: (k) => (k === 'refractionDynamicPS' ? engineChunk : ''), set() {} }) };
  pc.SHADERLANGUAGE_GLSL = pc.SHADERLANGUAGE_GLSL || 'glsl';
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  for (const c of [out.viewer.eye]) c.camera.renderSceneColorMap = false;
  const glass = addMesh(pc, out, [0, 0, 0], [0.1, 0.1, 0.1]);
  const chunks = new Map();
  const mat = { useDynamicRefraction: true, getShaderChunks: () => chunks, update() { this.updated = true; } };
  glass.render.meshInstances[0].material = mat;
  const plain = addMesh(pc, out, [0, 0, 1], [0.1, 0.1, 0.1]);
  plain.render.meshInstances[0].material = { useDynamicRefraction: false };
  out.mesh.entity.enabled = false;
  await out.setRig('display', { environment: 'none' });
  out.viewer._tick();
  assert.equal(out.viewer.eye.camera.renderSceneColorMap, true, 'grab pass on');
  const mi = glass.render.meshInstances[0];
  assert.equal(typeof mi.calculateSortDistance, 'function');
  const d = mi.calculateSortDistance(mi, { x: 0, y: 0, z: 5 }, { x: 0, y: 0, z: -1 });
  assert.ok(d > 1e5, 'sorted ahead of every blended draw');
  assert.equal(plain.render.meshInstances[0].calculateSortDistance, undefined, 'a non-transmissive draw is untouched');
  assert.match(chunks.get('refractionDynamicPS'), /inline3dGrabUV\(projectionPoint\)/);
  assert.match(chunks.get('refractionDynamicPS'), /vec2 inline3dGrabUV\(vec4 clipPos\)/);
  assert.equal(mat.updated, true);
  await out.setRig('camera');
  assert.equal(out.viewer.eye.camera.renderSceneColorMap, false, 'grab pass off with the display rig');
  out.remove();
});


// ── handle.setStereo: live stereo strength, no cut ───────────────────────────────────────────

test('setStereo re-declares the camera rig with new scalars and NO cut; null keys go back to the asset; sticky across setSource', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.queue = [camFlat(), camFlat()];
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  out.setPose({ yaw: 10, zoom: 1.3 });
  const poseBefore = out.viewer.getPose();
  const declBefore = pushed.at(-1);
  assert.equal(declBefore.type, 'camera');
  assert.deepEqual(out.rig.stereoDefault, { ipdFactor: 1, parallaxFactor: 1 });
  const n = pushed.length;
  assert.equal(out.setStereo({ ipdFactor: 0.4 }), out);
  assert.equal(pushed.length, n + 1, 'declared at once');
  const d = pushed.at(-1);
  assert.equal(d.type, 'camera');
  assert.equal(d.ipdFactor, 0.4);
  assert.equal(d.parallaxFactor, 1, 'an absent key keeps its value');
  assert.deepEqual({ ...d, ipdFactor: declBefore.ipdFactor }, declBefore, 'only the scalar changed');
  assert.deepEqual(out.viewer.getPose(), poseBefore, 'no cut: the pose stays');
  assert.equal(out.rig.ipdFactor, 0.4);
  out.setStereo({ parallaxFactor: 0.5 });
  assert.equal(pushed.at(-1).ipdFactor, 0.4, 'keys merge');
  assert.equal(pushed.at(-1).parallaxFactor, 0.5);
  await out.setSource('b.sog');
  assert.equal(out.rig.ipdFactor, 0.4, 'sticky across setSource');
  assert.equal(pushed.at(-1).ipdFactor, 0.4, "the incoming asset's rig carries it");
  out.setStereo({ ipdFactor: null });
  assert.equal(pushed.at(-1).ipdFactor, 1, "null key = the asset's own");
  assert.equal(pushed.at(-1).parallaxFactor, 0.5);
  out.setStereo(null);
  assert.deepEqual(pushed.at(-1), declBefore, 'cleared: the load-time descriptor');
  out.remove();
});

test('setStereo before the first load applies to it; on a display rig it replaces the declared factors; setRig keeps it', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall, pushed } = rigWall();
  const out = {};
  const p = attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  out.setStereo({ ipdFactor: 0.7 }); // before the asset has loaded
  await p;
  assert.equal(pushed.at(-1).ipdFactor, 0.7);
  addMesh(pc, out, [0, 0, 0], [0.1, 0.1, 0.1]);
  await out.setRig('display', { environment: 'none' });
  assert.equal(pushed.at(-1).type, 'display');
  assert.equal(pushed.at(-1).ipdFactor, 0.7, 'the display rig carries it');
  const n = pushed.length;
  out.setStereo({ ipdFactor: 0.7 });
  assert.equal(pushed.length, n, 'the same display rig is not re-sent');
  out.setStereo({ parallaxFactor: 0.2 });
  assert.equal(pushed.at(-1).type, 'display');
  assert.equal(pushed.at(-1).parallaxFactor, 0.2);
  assert.equal(pushed.at(-1).virtualDisplayHeight, 0.24, 'same display rig otherwise');
  await out.setRig('camera');
  assert.equal(pushed.at(-1).type, 'camera');
  assert.equal(pushed.at(-1).ipdFactor, 0.7);
  assert.equal(pushed.at(-1).parallaxFactor, 0.2);
  out.remove();
});

test('setStereo ipdScale/parallaxScale are RELATIVE to each asset’s own and re-apply across setSource; exclusive with the absolute keys', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  const withDxr = (ipd) => {
    const r = fakeFlat(600, 0);
    r.gsplatData.meta = { camera: { ...CAM_BLOCK, dxr: { ipd_factor: ipd, parallax_factor: 1 } } };
    return r;
  };
  rec.queue = [withDxr(0.8), withDxr(0.5)];
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  assert.equal(out.rig.stereoDefault.ipdFactor, 0.8);
  out.setStereo({ ipdScale: 0.5 });
  near(pushed.at(-1).ipdFactor, 0.4, 1e-12, 'asset 1 × 0.5');
  await out.setSource('b.sog');
  near(pushed.at(-1).ipdFactor, 0.25, 1e-12, 'asset 2 × 0.5 — no page-side re-read');
  out.setStereo({ ipdFactor: 0.3 });
  assert.equal(pushed.at(-1).ipdFactor, 0.3, 'absolute replaces the scale');
  out.setStereo({ ipdScale: 2 });
  assert.equal(pushed.at(-1).ipdFactor, 1, 'and back: the scale replaces the absolute');
  assert.throws(() => out.setStereo({ ipdFactor: 1, ipdScale: 1 }), /exclusive/);
  out.setStereo({ ipdScale: null });
  assert.equal(pushed.at(-1).ipdFactor, 0.5);
  out.remove();
});

test('splat handle displayMetrics() resolves from the tile’s getDisplayInfo, defaults without one', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const info = { displayWidthMeters: 0.6, displayHeightMeters: 0.3375, displayPixelWidth: 3840, displayPixelHeight: 2160, nominalViewerPosition: { z: 0.8 } };
  const wall = { supported: true, addScene: () => ({ exclude() {}, unexclude() {}, remove() {}, setViewRig() {}, getDisplayInfo: async () => info }) };
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  const m = await out.displayMetrics();
  assert.equal(m.nominalViewerM, 0.8);
  assert.equal(m.source.size, 'display');
  near(m.canvasSizeM[0], 320 * (0.6 / 3840) * (globalThis.devicePixelRatio || 1), 1e-12, 'w');
  out.remove();
  const bare = {};
  await attachPlayCanvasSplat(bare, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  assert.equal((await bare.displayMetrics()).source.size, 'default');
  bare.remove();
});

test('the deferred PlayCanvas handle carries every method the adapter adds (a call right after addSplat must not be "not a function")', async () => {
  const fs = await import('node:fs');
  const stub = fs.readFileSync(new URL('../js/inline3d-splat-deferred.js', import.meta.url), 'utf8');
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  // adapter-only by design: engine accessors and calls that need a loaded engine are listed here
  const adapterOnly = new Set(['setRenderScale', 'layerRigs', 'getLayerRig', 'debugCapture', 'diag', 'setPerf']);
  const missing = Object.keys(out).filter((k) => typeof out[k] === 'function' && !k.startsWith('_') && !adapterOnly.has(k) && !new RegExp(`\\b${k}\\s*[:(]`).test(stub));
  assert.deepEqual(missing.filter((k) => ['setStereo', 'setDepthEnvelope', 'displayMetrics'].includes(k)), [], 'the new ones');
  out.remove();
});

// ── handle.setDepthEnvelope: the frame envelope, tile-wide and live ─────────────────────────────

const ENV = (rec, k) => rec.tileParams.get(`dxrFx_envelope_${k}`);
const ENV_OPTS = { maxFrontM: 0.02, edgeM: 0.001, bandM: 0.016, canvasSizeM: [0.32, 0.18], viewerM: 0.6 };

test('setDepthEnvelope: a hidden tile-scope effect fed from the DECLARED camera rig; setStereo moves it; off on a display rig; null removes it', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  assert.equal(out.setDepthEnvelope(ENV_OPTS), out);
  assert.deepEqual(out.effects(), [], "the SDK's, not a page effect");
  assert.match([...rec.tileChunks.values()].join('\n'), /dxrFx_envelope_center/, 'in the tile chunk');
  out.viewer._tick();
  const rig = pushed.at(-1);
  assert.equal(rig.type, 'camera');
  assert.equal(ENV(rec, 'on'), 1);
  const fr = out.viewer.monoFrame();
  const tanY = Math.tan(rig.verticalFov / 2);
  const K = ENV(rec, 'K');
  near(K[0], rig.convergenceDiopters / fr.scale, 1e-12, '1/D in world units');
  near(K[1], fr.scale * rig.ipdFactor * rig.metersToVirtual * (0.18 / (2 * tanY)), 1e-12, 'k·f_p');
  assert.deepEqual([K[2], K[3]], [0.6, 0.02]);
  const T = ENV(rec, 'T');
  near(T[0], tanY * (320 / 180), 1e-12);
  assert.deepEqual([T[2], T[3]], [0.16, 0.09]);
  assert.deepEqual(ENV(rec, 'O'), fr.origin);
  out.setStereo({ ipdFactor: 0.5 });
  out.viewer._tick();
  near(ENV(rec, 'K')[1], K[1] / 2, 1e-12, 'half the eye baseline: half the disparity per depth');
  addMesh(pc, out, [0, 0, 0], [0.1, 0.1, 0.1]);
  await out.setRig('display', { environment: 'none' });
  out.viewer._tick();
  assert.equal(ENV(rec, 'on'), 0, 'a display rig is a portal: inert');
  await out.setRig('camera');
  out.viewer._tick();
  assert.equal(ENV(rec, 'on'), 1);
  out.stopEffect();
  out.viewer._tick();
  assert.equal(ENV(rec, 'on'), 1, 'stopEffect() leaves it');
  out.setDepthEnvelope(null);
  assert.doesNotMatch([...rec.tileChunks.values()].join('\n'), /dxrFx_envelope_/, 'gone from the chunk');
  out.remove();
});

test('setDepthEnvelope before the first asset installs with it; a key given replaces; rects land canvas-normalised, y up', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.queue = [camFlat(), camFlat()];
  const { wall } = rigWall();
  const out = {};
  const p = attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  out.setDepthEnvelope({ ...ENV_OPTS, rects: [{ x: 0.75, y: 0, w: 0.25, h: 0.1, weight: 0.5 }] });
  await p;
  out.viewer._tick();
  assert.equal(ENV(rec, 'on'), 1);
  assert.deepEqual(ENV(rec, 'F0'), [0.5, 1, 0.8, 1]);
  assert.deepEqual(ENV(rec, 'W0'), [0.5, 0, 0, 0]);
  assert.deepEqual(ENV(rec, 'F1'), [1, -1, 1, -1], 'an unused slot is empty');
  out.setDepthEnvelope({ maxFrontM: 0.01 });
  out.viewer._tick();
  assert.equal(ENV(rec, 'K')[3], 0.01);
  assert.deepEqual(ENV(rec, 'F0'), [0.5, 1, 0.8, 1], 'rects kept');
  await out.setSource('b.sog');
  out.viewer._tick();
  assert.equal(ENV(rec, 'on'), 1, 'the incoming asset is under it from its first frame');
  out.remove();
});

test("setDepthEnvelope reads the panel from the tile's getDisplayInfo (metres per CSS px, nominal viewer)", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const info = { displayWidthMeters: 0.6, displayHeightMeters: 0.3375, displayPixelWidth: 3840, displayPixelHeight: 2160, nominalViewerPosition: { z: 0.8 } };
  const wall = { supported: true, addScene: () => ({ exclude() {}, unexclude() {}, remove() {}, setViewRig() {}, getDisplayInfo: async () => info }) };
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  out.setDepthEnvelope({});
  await new Promise((r) => setTimeout(r, 0));
  out.viewer._tick();
  const mpp = (0.6 / 3840) * (globalThis.devicePixelRatio || 1);
  near(ENV(rec, 'T')[2], (320 * mpp) / 2, 1e-12);
  assert.equal(ENV(rec, 'K')[2], 0.8);
  out.remove();
});

test('setStereo throws at the call on a bad value or an unknown key', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  assert.throws(() => out.setStereo({ ipdFactor: -1 }), RangeError);
  assert.throws(() => out.setStereo({ ipdFactor: NaN }), RangeError);
  assert.throws(() => out.setStereo({ ipd: 1 }), /unknown option/);
  assert.throws(() => out.setStereo(3), TypeError);
  out.remove();
});

test("setRig throws at the call: controls:'page', an unknown type, a bad option", async () => {
  assert.throws(() => validateSetRig('display', {}, true), /controls:'page'/);
  assert.throws(() => validateSetRig('photo'), /expected 'display', 'camera' or 'auto'/);
  assert.throws(() => validateSetRig('display', { fit: 'stretch' }), /fit "stretch"/);
  assert.throws(() => validateSetRig('display', { virtualDisplayHeight: -1 }), /virtualDisplayHeight/);
  assert.throws(() => validateSetRig('display', { toneMapping: 'reinhard' }), /toneMapping/);
  assert.throws(() => validateSetRig('display', { frame: { center: [0, 0] } }), /frame must be/);
  const d = validateSetRig('display', {});
  assert.equal(d.o.vH, SET_RIG_DISPLAY_DEFAULTS.virtualDisplayHeight);
  assert.equal(d.o.toneMapping, 'neutral');
  assert.equal(d.o.environment, 'neutral');
  assert.equal(validateSetRig('display', { environment: 'room' }).o.toneMapping, 'none', "room's default tone mapping is three's");
  assert.equal(validateSetRig('display', { environment: 'room', toneMapping: 'aces' }).o.toneMapping, 'aces');
  assert.throws(() => validateSetRig('display', { environment: 'studio' }), /environment "studio"/);
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, controls: 'page', focusInput: false }, []);
  assert.throws(() => out.setRig('display'), /controls:'page'/);
  assert.throws(() => out.setRig('camera'), /controls:'page'/);
  out.remove();
});

test('./splat: setRig on the deferred stub queues until ready; Spark refuses it (source check)', async () => {
  const src = ((await (await import('node:fs/promises')).readFile(new URL('../js/inline3d-splat.js', import.meta.url), 'utf8')) +
    // the engine:'playcanvas' handle lives in its own module since ./splat/playcanvas
    (await (await import('node:fs/promises')).readFile(new URL('../js/inline3d-splat-deferred.js', import.meta.url), 'utf8')));
  assert.match(src, /setRig: page\s*\?\s*pageOnly\('setRig'\)/);
  assert.match(src, /setRig\(\) is implemented on the PlayCanvas backend only/);
});

test("setRig on a display-rig asset: the boot shorthand is never re-sent needlessly; a page's idleSpin survives the round trip", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = fakeFlat(600, 0); // no camera block → display rig
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 3 }, []);
  assert.equal(out.rig.type, 'display');
  assert.equal(pushed.length, 0, 'addScene’s virtualDisplayHeight shorthand is the declaration');
  const before = viewState(out.viewer);
  await out.setRig('display', { environment: 'none' });
  assert.equal(out.viewer.idleSpin, 8, "setRig('display') is on addModel's defaults");
  await out.setRig('camera');
  assert.equal(out.rig.type, 'camera');
  assert.equal(pushed.at(-1).type, 'camera');
  assert.equal(out.viewer.idleSpin, 3, "the page's own idleSpin, not the camera rig's 0");
  await out.setRig('auto');
  assert.equal(pushed.at(-1).type, 'display', 'back to a display rig: SENT (the shorthand cannot be restored)');
  assert.equal(pushed.at(-1).virtualDisplayHeight, 0.24);
  assert.deepEqual(viewState(out.viewer), before, 'exactly the load-time framing');
  out.remove();
});

// ── handle.setVideo: a stereo video on the persistent handle ────────────────────────────────

/** A recording <video>: listeners, rVFC (optional), transport calls. */
function fakeVideo({ w = 3840, h = 1080, ready = 4, rvfc = true } = {}) {
  const ls = new Map();
  const v = {
    videoWidth: w, videoHeight: h, readyState: ready, currentTime: 0, loop: false, muted: false, paused: true, src: '',
    plays: 0, loads: 0,
    addEventListener(t, f) { if (!ls.has(t)) ls.set(t, new Set()); ls.get(t).add(f); },
    removeEventListener(t, f) { ls.get(t)?.delete(f); },
    emit(t) { for (const f of [...(ls.get(t) || [])]) f(); },
    play() { this.paused = false; this.plays++; return Promise.resolve(); },
    pause() { this.paused = true; },
    load() { this.loads++; if (!this.src) { this.videoWidth = 0; this.videoHeight = 0; this.readyState = 0; } }, // as a real <video>: load() with no src drops to HAVE_NOTHING
    removeAttribute(k) { if (k === 'src') this.src = ''; },
  };
  if (rvfc) {
    const cbs = new Map();
    let id = 0;
    v.requestVideoFrameCallback = (cb) => (cbs.set(++id, cb), id);
    v.cancelVideoFrameCallback = (i) => cbs.delete(i);
    v.present = () => { const c = [...cbs.values()]; cbs.clear(); for (const f of c) f(); };
    v.pendingRvfc = () => cbs.size;
  }
  return v;
}

async function videoRig({ camera = true, stereo = false, opts = {} } = {}) {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.queue = [camera ? camFlat() : fakeFlat(600, 0), camFlat(), camFlat()];
  const textures = [];
  pc.Texture = class {
    constructor(d, o) { this.o = o; this.width = o.width; this.height = o.height; this.uploads = 0; textures.push(this); }
    // As PlayCanvas 2.22.3: the upload takes the size from `video.width || videoWidth` (the HTML attribute first).
    setSource(s) { this.src = s; this.uploads++; if (s) { this.width = s.width || s.videoWidth || this.width; this.height = s.height || s.videoHeight || this.height; } }
    upload() { this.uploads++; }
    destroy() { this.destroyed = true; }
  };
  pc.RenderView = class {
    setView(p, v) { this.proj = Float64Array.from(p); this.pose = Float64Array.from(v); }
    setViewport(...a) { this.vp = a; }
  };
  Object.assign(pc, { LAYERID_WORLD: 0, FILTER_LINEAR: 1, ADDRESS_CLAMP_TO_EDGE: 1, PIXELFORMAT_RGBA8: 7, BLENDMODE_ONE: 'ONE', BLENDMODE_ONE_MINUS_SRC_ALPHA: 'ONE_MINUS_SRC_ALPHA' });
  pc.GraphNode = class { constructor(name) { this.name = name; } setLocalScale(x, y, z) { this.scale = [x, y, z]; } };
  pc.Entity.prototype.removeChild = function (c) { this.children = this.children.filter((x) => x !== c); c.parent = null; };
  const removedMI = [];
  const AppBase = pc.AppBase;
  pc.AppBase = class extends AppBase {
    constructor(c) {
      super(c);
      this.scene.layers = { getLayerById: (id) => ({ id, addMeshInstances: (mis) => rec.meshInstances.push(...mis.map((mi) => ((mi.layerId = id), mi))), removeMeshInstances: (mis) => removedMI.push(...mis) }) };
    }
  };
  const { wall, pushed } = rigWall();
  let frameCb = null;
  const w = stereo ? { supported: true, addScene: (cv, f) => ((frameCb = f), wall.addScene()) } : wall;
  const canvas = makeCanvas(320, 180);
  const out = {};
  await attachPlayCanvasSplat(out, w, canvas, 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0, ...opts }, []);
  const v = out.viewer;
  const layer = { getViewport: (vw) => ({ x: vw.eye === 'left' ? 0 : 320, y: 0, width: 320, height: 180 }) };
  const views = () => ['left', 'right'].map((eye) => ({ eye, projectionMatrix: Float32Array.from(v.mono.proj), transform: { matrix: Float32Array.from(v.mono.pose) } }));
  /** One drawn frame: fake stereo through the scene callback, or the mono draw. */
  const frame = () => {
    if (stereo) { canvas.width = 640; canvas.height = 180; frameCb(views(), layer); }
    else { v._tick(); v._drawMono(); }
  };
  return { pc, rec, out, v, pushed, textures, removedMI, frame, canvas };
}
const plane = (rec) => rec.meshInstances.find((mi) => mi.material?.desc?.uniqueName === 'inline3dVideoPlane');

test('reveal + setVideo during the hold: the video keeps the splat hidden, and its exit shows it', async () => {
  const { out, frame } = await videoRig({ opts: { reveal: 'sweep' } });
  const entity = out.mesh.entity;
  assert.equal(entity.enabled, false, 'held reveal: hidden');
  await out.setVideo(fakeVideo(), { format: 'sbs' });
  for (let i = 0; i < 4; i++) {
    frame(); // the reveal gate opens in here (no firstWoven on this handle: two build frames)
    await new Promise((r) => setTimeout(r, 0));
  }
  assert.equal(entity.enabled, false, 'the gate opening does not put the splat over the video');
  await out.setVideo(null);
  assert.equal(entity.enabled, true, 'setVideo(null) restores it SHOWN, not the hidden state it entered on');
  out.remove();
});

test('setVideo pure parts: validation, eye regions, per-eye aspect, contain/cover, eye split', async () => {
  const { validateSetVideo, eyeRegions, eyeAspect, videoPlaneSize, eyeSplit } = await import('../js/inline3d-splat-video.js');
  const el = fakeVideo();
  assert.throws(() => validateSetVideo(el, {}, true), /controls:'page'/);
  assert.throws(() => validateSetVideo(42), /expected a URL string, an HTMLVideoElement/);
  assert.throws(() => validateSetVideo(el, { format: 'ou' }), /format "ou"/);
  assert.throws(() => validateSetVideo(el, { fit: 'fill' }), /fit "fill"/);
  assert.throws(() => validateSetVideo(el, { rig: 'camera' }), /display rig only/);
  assert.throws(() => validateSetVideo(el, { virtualDisplayHeight: 0 }), /virtualDisplayHeight/);
  assert.throws(() => validateSetVideo(el, null), /options must be an object/);
  const d = validateSetVideo('a.mp4');
  assert.deepEqual([d.format, d.fit, d.vH, d.loop, d.muted, d.autoplay], ['sbs', 'contain', undefined, undefined, undefined, undefined]);
  assert.deepEqual(eyeRegions('sbs'), { L: [0, 0, 0.5, 1], R: [0.5, 0, 0.5, 1] });
  assert.deepEqual(eyeRegions('tb'), { L: [0, 0, 1, 0.5], R: [0, 0.5, 1, 0.5] });
  assert.deepEqual(eyeRegions('mono').L, eyeRegions('mono').R);
  assert.equal(eyeAspect('sbs', 3840, 1080), 16 / 9);
  assert.equal(eyeAspect('tb', 1920, 2160), 16 / 9);
  assert.equal(eyeAspect('mono', 1920, 1080), 16 / 9);
  // 16:9 eye in a 16:9 box: the whole window, either fit
  assert.deepEqual(videoPlaneSize({ boxAspect: 16 / 9, eyeAspect: 16 / 9, vH: 0.24 }), { w: 0.24 * 16 / 9, h: 0.24 });
  // 2:1 eye in a 4:3 box: contain = full width, bars top/bottom; cover = full height, cropped sides
  const c = videoPlaneSize({ boxAspect: 4 / 3, eyeAspect: 2, vH: 0.3, fit: 'contain' });
  near(c.w, 0.4, 1e-12); near(c.h, 0.2, 1e-12);
  const k = videoPlaneSize({ boxAspect: 4 / 3, eyeAspect: 2, vH: 0.3, fit: 'cover' });
  near(k.w, 0.6, 1e-12); near(k.h, 0.3, 1e-12);
  const id = (e) => [e.x, 0, 0, 0];
  assert.equal(eyeSplit([{ x: 0 }], id), 1e9, 'mono: every fragment is the left eye');
  assert.equal(eyeSplit([{ x: 0 }, { x: 640 }], id), 640);
  assert.equal(eyeSplit([{ x: 0 }, { x: 10 }, { x: 20 }, { x: 30 }], id), 20, 'N views: the first half are left eyes');
});

test('setVideo on a camera-rig photo: display rig declared, splat hidden, screen-locked plane; setVideo(null) restores the exact pre-video state and declaration', async () => {
  const { out, v, pushed, rec, textures, removedMI, frame } = await videoRig();
  out.setPose({ yaw: 7, pitch: -3, zoom: 1.3 }); // a pose the page left: must come back exactly
  frame();
  const before = viewState(v);
  const poseBefore = v.getPose({ target: true });
  const focusBefore = v.getFocus();
  const declBefore = pushed.at(-1);
  const nPushed = pushed.length;
  assert.equal(declBefore.type, 'camera');
  const el = fakeVideo();
  const h = await out.setVideo(el, { format: 'sbs' });
  assert.equal(h.video, el);
  assert.equal(out.mesh.entity.enabled, false, 'the splat is hidden');
  assert.equal(v.inputLocked, true);
  assert.equal(pushed.at(-1).type, 'display', 'a display rig declared');
  assert.equal(pushed.at(-1).virtualDisplayHeight, 0.24, 'the boot virtualDisplayHeight by default');
  assert.equal(v.mono.capture, null, "the display rig's mono camera");
  const mi = plane(rec);
  assert.ok(mi && mi.visible, 'the plane is up');
  assert.equal(mi.layerId, 0, 'world layer');
  assert.equal(mi.node.parent, v.rigNode, 'under the rig node: fixed relative to the eyes');
  assert.deepEqual(mi.material.params.get('dxrVidL'), [0, 0, 0.5, 1]);
  assert.deepEqual(mi.material.params.get('dxrVidR'), [0.5, 0, 0.5, 1]);
  frame();
  assert.equal(mi.material.params.get('dxrVidSplit'), 1e9, 'mono: the left half only');
  near(mi.node.scale[0], 0.24 * 320 / 180, 1e-12, 'plane width = the window');
  near(mi.node.scale[1], 0.24, 1e-12, 'plane height = vH');
  const tex = textures.at(-1);
  assert.deepEqual([tex.width, tex.height, tex.o.mipmaps, tex.o.flipY], [3840, 1080, false, false]);
  await out.setVideo(null);
  assert.equal(out.mesh.entity.enabled, true);
  assert.equal(v.inputLocked, false);
  assert.equal(v._videoPlane, null);
  assert.ok(removedMI.includes(mi), 'plane removed from the layer');
  assert.equal(tex.destroyed, true, 'texture freed');
  assert.deepEqual(viewState(v), before, 'camera, lens, rig node, fit, idle, tone: bit-identical');
  assert.deepEqual(v.getPose({ target: true }), poseBefore);
  assert.deepEqual(v.getFocus(), focusBefore);
  assert.equal(pushed.length, nPushed + 2, 'one display rig in, one camera rig back');
  assert.deepEqual(pushed.at(-1), declBefore, 'the same camera-rig descriptor, byte for byte');
  assert.equal(el.paused, true, 'a page-owned <video> is never played or paused by the SDK');
  assert.equal(el.loads, 0);
  out.remove();
});

test('setVideo in fake stereo: the eye split is the right viewport; display-rig asset keeps its shorthand when vH matches, and gets it back explicitly otherwise', async () => {
  const { out, pushed, rec, frame } = await videoRig({ camera: false, stereo: true });
  assert.equal(out.rig.type, 'display');
  assert.equal(pushed.length, 0);
  await out.setVideo(fakeVideo(), { format: 'tb' });
  assert.equal(pushed.length, 0, 'same vH as the boot shorthand: nothing to declare');
  frame();
  const mi = plane(rec);
  assert.equal(mi.material.params.get('dxrVidSplit'), 320, 'fragments at x ≥ 320 are the right eye');
  assert.deepEqual(mi.material.params.get('dxrVidL'), [0, 0, 1, 0.5]);
  await out.setVideo(null);
  assert.equal(pushed.length, 0);
  await out.setVideo(fakeVideo(), { virtualDisplayHeight: 0.4 });
  assert.equal(pushed.at(-1).virtualDisplayHeight, 0.4);
  await out.setVideo(null);
  assert.equal(pushed.at(-1).type, 'display');
  assert.equal(pushed.at(-1).virtualDisplayHeight, 0.24, "the boot rig, as the shorthand's explicit form");
  out.remove();
});

test('setVideo upload gating: a new frame (rVFC) uploads once; no new frame, no upload; seeked forces one; without rVFC the clock gates it', async () => {
  const { out, textures, frame } = await videoRig();
  const el = fakeVideo();
  const h = await out.setVideo(el);
  frame(); // first frame: the setSource upload
  const tex = textures.at(-1);
  const u0 = tex.uploads;
  frame(); frame();
  assert.equal(tex.uploads, u0, 'no presented frame: no upload');
  el.currentTime = 0.033; el.present();
  frame();
  assert.equal(tex.uploads, u0 + 1, 'one presented frame: one upload');
  assert.equal(el.pendingRvfc(), 1, 're-armed');
  frame();
  assert.equal(tex.uploads, u0 + 1);
  el.emit('seeked');
  frame();
  assert.equal(tex.uploads, u0 + 2, 'a landed seek uploads');
  assert.equal(h.stats().uploads >= 2, true);
  const el2 = fakeVideo({ rvfc: false, w: 1920, h: 540 });
  await out.setVideo(el2);
  assert.equal(el.pendingRvfc(), 0, 'the old element is unwatched');
  frame();
  const t2 = textures.at(-1);
  assert.notEqual(t2, tex, 'a new size: a new texture');
  const u1 = t2.uploads;
  frame();
  assert.equal(t2.uploads, u1, 'clock unchanged');
  el2.currentTime = 1;
  frame();
  assert.equal(t2.uploads, u1 + 1, 'clock moved');
  await out.setVideo(null);
  out.remove();
});

test('setVideo transition options: cut by default; crossfade 600 ms easeInOutSine; splat-only names, outgoing:live, bad duration and easing throw', async () => {
  const { validateSetVideo, resolveVideoTransition } = await import('../js/inline3d-splat-video.js');
  const el = fakeVideo();
  assert.deepEqual(validateSetVideo(el).transition, { type: 'cut', durationMs: 600, easing: 'easeInOutSine' });
  assert.deepEqual(resolveVideoTransition({ transition: 'crossfade', durationMs: 250, easing: 'linear' }), { type: 'crossfade', durationMs: 250, easing: 'linear' });
  const f = (x) => x;
  assert.equal(resolveVideoTransition({ transition: 'crossfade', easing: f }).easing, f);
  assert.throws(() => resolveVideoTransition({ transition: 'flip' }), /transition 'flip'.*a video frame has none/);
  assert.throws(() => resolveVideoTransition({ transition: { type: 'sequence' } }), /transition 'sequence'/);
  assert.throws(() => resolveVideoTransition({ outgoing: 'live' }), /outgoing 'live'/);
  assert.throws(() => resolveVideoTransition({ durationMs: -1 }), /durationMs must be/);
  assert.throws(() => resolveVideoTransition({ easing: 'bounce' }), /unknown easing 'bounce'/);
});

test('setVideo crossfade: video -> video fades a FROZEN ghost over the incoming quad, then drops it; from the splat it is a cut', async () => {
  const realPerf = globalThis.performance;
  let t = 1000;
  Object.defineProperty(globalThis, 'performance', { value: { now: () => t }, configurable: true, writable: true });
  try {
    const { out, rec, textures, removedMI, frame } = await videoRig();
    const planes = () => rec.meshInstances.filter((mi) => mi.material?.desc?.uniqueName === 'inline3dVideoPlane' && !removedMI.includes(mi));
    const a = fakeVideo();
    const ha = await out.setVideo(a, { transition: 'crossfade' });
    assert.equal(ha.transition, 'cut', 'entering from the splat is a cut');
    frame();
    assert.equal(planes().length, 1);
    const texA = textures.at(-1);
    const b = fakeVideo({ w: 1920, h: 540 });
    const hb = await out.setVideo(b, { transition: 'crossfade', durationMs: 400, easing: 'linear' });
    assert.equal(hb.transition, 'crossfade');
    const [ghost, cur] = planes();
    assert.equal(planes().length, 2, 'the ghost and the incoming quad');
    assert.equal(ghost.material.params.get('dxrVid'), texA, 'the ghost keeps the outgoing texture');
    assert.ok(ghost.material.blendState, 'the ghost blends');
    assert.equal(ghost.material.blendState.args[5], 'ONE', 'alpha channel: ONE, so the buffer stays opaque under the incoming quad');
    assert.equal(ghost.material.depthTest, false);
    assert.equal(cur.material.blendState, undefined, 'the incoming quad is opaque');
    assert.equal(cur.material.params.get('dxrVidAlpha'), 1);
    assert.equal(a.pendingRvfc(), 0, 'the outgoing element is unwatched');
    const ua = texA.uploads;
    frame(); // the fade's clock starts here
    assert.equal(ghost.material.params.get('dxrVidAlpha'), 1);
    t += 100;
    a.present();
    frame();
    assert.equal(ghost.material.params.get('dxrVidAlpha'), 0.75, 'linear: 1 - 100/400');
    assert.equal(texA.uploads, ua, 'the ghost is frozen: never uploaded again');
    t += 300;
    frame();
    assert.equal(planes().length, 1, 'gone at the end of the fade');
    assert.ok(removedMI.includes(ghost));
    assert.equal(texA.destroyed, true);
    // A cut (the default) between two videos: no ghost.
    await out.setVideo(fakeVideo());
    assert.equal(planes().length, 1);
    await out.setVideo(null);
    assert.equal(planes().length, 0);
    out.remove();
  } finally {
    Object.defineProperty(globalThis, 'performance', { value: realPerf, configurable: true, writable: true });
  }
});

test('setVideo crossfade: a swap during a fade drops the old ghost and fades from the video on screen; setVideo(null) mid-fade drops everything', async () => {
  const { out, rec, removedMI, frame } = await videoRig();
  const planes = () => rec.meshInstances.filter((mi) => mi.material?.desc?.uniqueName === 'inline3dVideoPlane' && !removedMI.includes(mi));
  await out.setVideo(fakeVideo(), {});
  frame();
  await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 10000 });
  frame();
  const [g1] = planes();
  await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 10000 });
  assert.equal(planes().length, 2, 'one ghost at a time');
  assert.ok(removedMI.includes(g1), 'the first ghost is dropped');
  await out.setVideo(null);
  assert.equal(planes().length, 0);
  out.remove();
});

test('setVideo band (A5.2): parse, the slot, contain = a smaller quad, cover = the band with a centred texture crop', async () => {
  const { validateSetVideo, parseBandAspect, videoBandSlot, videoPlaneSize, videoCrop, cropRegion } = await import('../js/inline3d-splat-video.js');
  const el = fakeVideo();
  assert.equal(validateSetVideo(el).band, null);
  near(validateSetVideo(el, { band: '2.39:1' }).band, 2.39, 1e-12);
  assert.equal(validateSetVideo(el, { band: 2 }).band, 2);
  near(parseBandAspect('21/9'), 21 / 9, 1e-12);
  assert.equal(parseBandAspect('wide'), null);
  assert.throws(() => validateSetVideo(el, { band: 0 }), /bad band/);
  assert.throws(() => validateSetVideo(el, { band: 'wide' }), /bad band/);
  // A 2.39 band in a 16:9 window (vH 0.3): full width, bars top and bottom.
  const W = 0.3 * 16 / 9;
  const b = videoBandSlot(W, 0.3, 2.39);
  near(b.w, W, 1e-12); near(b.h, W / 2.39, 1e-12);
  // contain, a 16:9 eye in the 2.39 band: pillarboxed inside the band.
  const c = videoPlaneSize({ boxAspect: 16 / 9, eyeAspect: 16 / 9, vH: 0.3, fit: 'contain', band: 2.39 });
  near(c.h, b.h, 1e-12); near(c.w, b.h * 16 / 9, 1e-12);
  assert.deepEqual(videoCrop({ boxAspect: 16 / 9, eyeAspect: 16 / 9, fit: 'contain', band: 2.39 }), [1, 1]);
  // cover: the quad is the band, and the eye is cropped vertically to 16:9 -> 2.39.
  const k = videoPlaneSize({ boxAspect: 16 / 9, eyeAspect: 16 / 9, vH: 0.3, fit: 'cover', band: 2.39 });
  near(k.w, b.w, 1e-12); near(k.h, b.h, 1e-12);
  const [fx, fy] = videoCrop({ boxAspect: 16 / 9, eyeAspect: 16 / 9, fit: 'cover', band: 2.39 });
  near(fx, 1, 1e-12); near(fy, (16 / 9) / 2.39, 1e-12);
  const r = cropRegion([0.5, 0, 0.5, 1], [0.5, 0.8]);
  near(r[0], 0.625, 1e-12); near(r[1], 0.1, 1e-12); near(r[2], 0.25, 1e-12); near(r[3], 0.8, 1e-12);
  // No band: exactly the old sizes.
  assert.deepEqual(videoPlaneSize({ boxAspect: 4 / 3, eyeAspect: 2, vH: 0.3, fit: 'contain' }), videoPlaneSize({ boxAspect: 4 / 3, eyeAspect: 2, vH: 0.3, fit: 'contain', band: null }));
});

test('setVideo band on the plane: the quad takes the band, cover crops each eye about its centre, the result reports it', async () => {
  const { out, rec, frame, v } = await videoRig();
  const h = await out.setVideo(fakeVideo({ w: 3840, h: 1080 }), { band: 2.39, fit: 'cover' });
  assert.equal(h.band, 2.39);
  frame();
  const mi = plane(rec);
  const W = v.vH * v.boxAspect;
  const bandH = Math.min(v.vH, W / 2.39);
  near(mi.node.scale[1], bandH, 1e-9);
  const L = mi.material.params.get('dxrVidL');
  const eyeA = 16 / 9;
  const ba = Math.min(2.39, v.boxAspect) === 2.39 ? 2.39 : v.boxAspect;
  if (eyeA < ba) {
    near(L[3], eyeA / ba, 1e-9, 'rows cropped');
    near(L[1], (1 - eyeA / ba) / 2, 1e-9, 'about the centre');
  }
  near(L[0], 0, 1e-12);
  await out.setVideo(null);
  out.remove();
});

test('videoScreenRect (A5.3): window units map onto the canvas box, centred, clipped', async () => {
  const { videoScreenRect } = await import('../js/inline3d-splat-video.js');
  // A quad half as tall as the window, full width, on a 320x180 canvas: bars 45 px top and bottom.
  assert.deepEqual({ ...videoScreenRect({ w: 1.6, h: 0.45, W: 1.6, H: 0.9 }, 320, 180) }, { x: 0, y: 45, width: 320, height: 90 });
  // A cover quad wider than the window: clipped to the canvas.
  assert.deepEqual({ ...videoScreenRect({ w: 2.4, h: 0.9, W: 1.6, H: 0.9 }, 320, 180) }, { x: 0, y: 0, width: 320, height: 180 });
  // Pillarbox.
  assert.deepEqual({ ...videoScreenRect({ w: 0.8, h: 0.9, W: 1.6, H: 0.9 }, 320, 180) }, { x: 80, y: 0, width: 160, height: 180 });
});

test('setVideo rect (A5.3): the picture rect after the first frame; onRectChange on a band change and a resize; null once replaced', async () => {
  const { out, frame, v, canvas } = await videoRig();
  const h = await out.setVideo(fakeVideo({ w: 3840, h: 1080 }), { band: 2.39 });
  assert.equal(h.rect, null, 'nothing drawn yet');
  frame();
  const W = v.boxCss.w;
  const H = v.boxCss.h;
  const r = h.rect;
  assert.ok(r, 'a rect after the first drawn frame');
  // 16:9 eye contained in a 2.39 band of a 16:9 canvas: the band is full width, W/2.39 tall; the
  // eye is as tall as the band and pillarboxed inside it.
  near(r.height, W / 2.39, 0.02);
  near(r.width, (W / 2.39) * (16 / 9), 0.02);
  near(r.y, (H - W / 2.39) / 2, 0.02);
  const seen = [];
  const off = h.onRectChange((x) => seen.push(x));
  frame();
  await new Promise((res) => setTimeout(res, 0));
  assert.equal(seen.length, 0, 'no change, no call');
  canvas.setBox(640, 180); // a wider box (the viewer re-measures on resize)
  v._updateMonoProjection();
  frame();
  await new Promise((res) => setTimeout(res, 0));
  assert.equal(seen.length, 1, 'one call for the resize');
  assert.notDeepEqual({ ...seen[0] }, { ...r });
  off();
  const h2 = await out.setVideo(fakeVideo());
  frame();
  assert.equal(h.rect, null, 'the replaced result answers null');
  assert.ok(h2.rect);
  await out.setVideo(null);
  out.remove();
});

// ── #107 review regressions (B1, S1-S4, N1, N3, blend factors, eye split) ──────────────────

const livePlanes = (rec, removedMI) => rec.meshInstances.filter((mi) => mi.material?.desc?.uniqueName === 'inline3dVideoPlane' && !removedMI.includes(mi));

test('#107 B1: a CUT between two same-size videos re-points the texture at the new element', async () => {
  const { out, textures, frame } = await videoRig();
  const a = fakeVideo({ w: 1280, h: 360 });
  const b = fakeVideo({ w: 1280, h: 360 });
  await out.setVideo(a);
  frame();
  const tex = textures.at(-1);
  assert.equal(tex.src, a);
  await out.setVideo(b); // a cut (no transition), same size
  frame();
  assert.equal(textures.at(-1), tex, 'same size: the texture is reused');
  assert.equal(tex.src, b, 'but it samples the NEW element');
  // and a crossfade after that cut fades from B, not from A
  const c = fakeVideo({ w: 1280, h: 360 });
  await out.setVideo(c, { transition: 'crossfade', durationMs: 1000 });
  const ghostTex = out.viewer._videoPlane.ghost.tex;
  assert.equal(ghostTex.src, b, 'the ghost is B, the picture that was on screen');
  await out.setVideo(null);
  out.remove();
});

test('#107 S1: a cut during a running crossfade drops the ghost at once', async () => {
  const { out, rec, removedMI, frame } = await videoRig();
  await out.setVideo(fakeVideo());
  frame();
  await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 60000 });
  frame();
  assert.equal(livePlanes(rec, removedMI).length, 2, 'fading');
  const ghost = out.viewer._videoPlane.ghost.mi;
  await out.setVideo(fakeVideo()); // a cut
  assert.equal(out.viewer._videoPlane.ghost, null);
  assert.ok(removedMI.includes(ghost), 'the old ghost is gone, not fading over the new video');
  assert.equal(livePlanes(rec, removedMI).length, 1);
  await out.setVideo(null);
  out.remove();
});

test('#107 S2: onRectChange subscriptions do not outlive their video (10 swaps leave at most one)', async () => {
  const { out, frame, canvas } = await videoRig();
  const calls = [];
  for (let i = 0; i < 10; i++) {
    const h = await out.setVideo(fakeVideo({ w: 1280 + i * 2, h: 360 }));
    h.onRectChange((r) => calls.push([i, r]));
    frame();
  }
  const plane = out.viewer._videoPlane;
  assert.ok(plane._rectListeners.size <= 1, `listeners after 10 swaps: ${plane._rectListeners.size}`);
  await new Promise((r) => setTimeout(r, 0));
  calls.length = 0;
  canvas.setBox(640, 180); // a resize after all ten swaps
  out.viewer._updateMonoProjection();
  frame();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.map((c) => c[0]), [9], 'only the current video hears the resize');
  const h = await out.setVideo(fakeVideo());
  const off = h.onRectChange(() => {});
  off();
  assert.ok(plane._rectListeners.size <= 1, 'an unsubscribe removes it');
  await out.setVideo(null);
  out.remove();
});

test('#107 S3: rect is null after a swap until the new video has drawn a frame', async () => {
  const { out, frame } = await videoRig();
  const h1 = await out.setVideo(fakeVideo({ w: 3840, h: 1080 }));
  frame();
  assert.ok(h1.rect);
  const h2 = await out.setVideo(fakeVideo({ w: 3840, h: 1080 }), { band: 2.39 });
  assert.equal(h2.rect, null, "no stale rect: the new video hasn't drawn yet");
  assert.equal(h1.rect, null, 'the replaced one answers null');
  frame();
  assert.ok(h2.rect, 'a rect after its first frame');
  await out.setVideo(null);
  out.remove();
});

test('#107 S4: the ghost keeps its on-screen size when the incoming video refits the rig (new virtualDisplayHeight)', async () => {
  const { out, frame, v } = await videoRig();
  await out.setVideo(fakeVideo(), { virtualDisplayHeight: 0.2 });
  frame();
  const plane = v._videoPlane;
  const before = [...plane.node.scale];
  const frac0 = before[1] / 0.2;
  await out.setVideo(fakeVideo(), { virtualDisplayHeight: 0.4, transition: 'crossfade', durationMs: 60000 });
  frame();
  const g = plane.ghost;
  assert.ok(g, 'fading');
  near(g.node.scale[1] / 0.4, frac0, 1e-9, 'same fraction of the (refitted) window');
  near(g.node.scale[1], before[1] * 2, 1e-9, 'scaled by vH_new / vH_old');
  await out.setVideo(null);
  out.remove();
});

test('#107 N1: transition reports what happened, not what was asked', async () => {
  const { out, frame } = await videoRig();
  const el = fakeVideo();
  const h0 = await out.setVideo(el, { transition: 'crossfade' });
  assert.equal(h0.transition, 'cut', 'from the splat');
  frame();
  const h1 = await out.setVideo(el, { transition: 'crossfade' });
  assert.equal(h1.transition, 'cut', 'the same element again: nothing to fade from');
  const h2 = await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 0 });
  assert.equal(h2.transition, 'cut', 'durationMs 0');
  frame();
  const h3 = await out.setVideo(fakeVideo(), { transition: 'crossfade' });
  assert.equal(h3.transition, 'crossfade');
  await out.setVideo(null);
  out.remove();
});

test('#107 N3: an unchanged frame keeps the same rect object (no per-frame allocation)', async () => {
  const { out, frame } = await videoRig();
  const h = await out.setVideo(fakeVideo());
  frame();
  const r = h.rect;
  const n = out.viewer._videoPlane.rectComputes;
  frame(); frame(); frame();
  assert.equal(h.rect, r, 'identical object');
  assert.equal(out.viewer._videoPlane.rectComputes, n, 'not recomputed on an unchanged frame');
  await out.setVideo(null);
  out.remove();
});

test('#107: the ghost blend factors are pinned — straight colour over, ONE on alpha — and it draws over, depth off', async () => {
  const { out, frame } = await videoRig();
  await out.setVideo(fakeVideo());
  frame();
  await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 60000 });
  const m = out.viewer._videoPlane.ghost.mat;
  assert.deepEqual(m.blendState.args, [true, 'ADD', 'SRC_ALPHA', 'ONE_MINUS_SRC_ALPHA', 'ADD', 'ONE', 'ONE_MINUS_SRC_ALPHA']);
  assert.equal(m.depthTest, false);
  assert.equal(m.depthWrite, false);
  assert.equal(out.viewer._videoPlane.mat.blendState, undefined, 'the incoming quad stays opaque');
  await out.setVideo(null);
  out.remove();
});

test('#107: in stereo the ghost gets the same eye split as the incoming quad, every tick of the fade', async () => {
  const { out, frame } = await videoRig({ stereo: true });
  await out.setVideo(fakeVideo());
  frame();
  await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 60000 });
  frame();
  const plane = out.viewer._videoPlane;
  assert.equal(plane.mat.params.get('dxrVidSplit'), 320, 'incoming: the right eye starts at x = 320');
  assert.equal(plane.ghost.mat.params.get('dxrVidSplit'), 320, 'ghost: the same split, not mono');
  // The split moves mid-fade (a 1-view frame: the panel went 2D): the ghost follows it.
  out.viewer._tick(); out.viewer._drawMono();
  assert.equal(plane.mat.params.get('dxrVidSplit'), 1e9);
  assert.equal(plane.ghost.mat.params.get('dxrVidSplit'), 1e9, 'the ghost follows the split, tick by tick');
  await out.setVideo(null);
  out.remove();
});

// ── our own review of #107 (R1, R2, R4, R5, R7, R8) ─────────────────────────────────────────

test('#107 R1: two crossfades before a frame is drawn: the undrawn middle video is a cut, never a sizeless ghost', async () => {
  const { out, frame } = await videoRig();
  await out.setVideo(fakeVideo());
  frame();
  const hb = await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 60000 });
  assert.equal(hb.transition, 'crossfade', 'A was drawn: a real fade');
  const hc = await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 60000 }); // B never drawn
  assert.equal(hc.transition, 'cut', 'B was never drawn: no ghost from it');
  assert.equal(out.viewer._videoPlane.ghost, null);
  await out.setVideo(null);
  out.remove();
});

test('#107 R2: an easing that overshoots is clamped; one that throws ends the fade instead of breaking the draw', async () => {
  const realPerf = globalThis.performance;
  let t = 1000;
  Object.defineProperty(globalThis, 'performance', { value: { now: () => t }, configurable: true, writable: true });
  const realErr = console.error;
  const errs = [];
  console.error = (...a) => errs.push(a.join(' '));
  try {
    const { out, frame } = await videoRig();
    await out.setVideo(fakeVideo());
    frame();
    await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 100, easing: (x) => (x < 0.5 ? -0.5 : 1.7) });
    frame();
    t += 10;
    frame();
    const g = out.viewer._videoPlane.ghost;
    assert.equal(g.mat.params.get('dxrVidAlpha'), 1, 'undershoot clamped: alpha stays at most 1');
    t += 60;
    frame();
    assert.equal(g.mat.params.get('dxrVidAlpha'), 0, 'overshoot clamped: alpha at least 0');
    await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 100000, easing: () => { throw new Error('boom'); } });
    frame();
    t += 10;
    assert.doesNotThrow(() => frame(), 'the draw survives');
    assert.equal(out.viewer._videoPlane.ghost, null, 'the fade ended');
    assert.ok(errs.some((e) => e.includes('easing threw')));
    await out.setVideo(null);
    out.remove();
  } finally {
    console.error = realErr;
    Object.defineProperty(globalThis, 'performance', { value: realPerf, configurable: true, writable: true });
  }
});

test('#107 R4: a canvas resize mid-fade re-fits the ghost from its own aspect (no stretch)', async () => {
  const { out, frame, v, canvas } = await videoRig();
  await out.setVideo(fakeVideo({ w: 3840, h: 1080 })); // 16:9 eye
  frame();
  await out.setVideo(fakeVideo({ w: 1920, h: 1080 }), { transition: 'crossfade', durationMs: 60000 }); // 8:9 eye
  frame();
  canvas.setBox(640, 180); // much wider box
  v._updateMonoProjection();
  frame();
  const s = v._videoPlane.ghost.node.scale;
  near(s[0] / s[1], 16 / 9, 1e-9, "the ghost keeps the OUTGOING picture's 16:9");
  await out.setVideo(null);
  out.remove();
});

test('#107 R5 + R7: the ghost mesh instance is destroyed with it; inherited names are not easings', async () => {
  const { resolveVideoTransition } = await import('../js/inline3d-splat-video.js');
  assert.throws(() => resolveVideoTransition({ easing: 'constructor' }), /unknown easing 'constructor'/);
  assert.throws(() => resolveVideoTransition({ easing: 'toString' }), /unknown easing/);
  const { out, frame } = await videoRig();
  await out.setVideo(fakeVideo());
  frame();
  await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 60000 });
  const mi = out.viewer._videoPlane.ghost.mi;
  let destroyed = false;
  mi.destroy = () => { destroyed = true; };
  await out.setVideo(fakeVideo()); // a cut drops it
  assert.equal(destroyed, true);
  await out.setVideo(null);
  out.remove();
});

test('#107 R8: a listener removed after a change was queued is not called', async () => {
  const { out, frame, v, canvas } = await videoRig();
  const h = await out.setVideo(fakeVideo());
  frame();
  let n = 0;
  const off = h.onRectChange(() => n++);
  canvas.setBox(640, 180);
  v._updateMonoProjection();
  frame(); // queues the notification
  off(); // ...and unsubscribes before it runs
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(n, 0);
  await out.setVideo(null);
  out.remove();
});

test('#107 re-review: a URL-sourced crossfade keeps the ghost at the OUTGOING aspect although setVideo released that element', async () => {
  const { out, frame, v } = await videoRig();
  const made = [];
  globalThis.document = { createElement: (t) => (assert.equal(t, 'video'), made.push(fakeVideo({ w: made.length ? 3840 : 2880, h: 1080, ready: 4 })), made.at(-1)) };
  try {
    await out.setVideo('c_4x3_sbs.mp4'); // eye 1440x1080 = 4:3, in a 16:9 window: pillarboxed
    frame();
    const out4x3 = [...v._videoPlane.node.scale];
    await out.setVideo('a_16x9_sbs.mp4', { transition: 'crossfade', durationMs: 60000 }); // the SDK releases C here
    assert.equal(made[0].src, '', 'C was released (load() zeroed it)');
    assert.equal(made[0].videoWidth, 0);
    frame();
    const g = v._videoPlane.ghost;
    assert.ok(g, 'fading');
    near(g.node.scale[0] / g.node.scale[1], 4 / 3, 1e-9, 'the ghost stays 4:3 (pillarboxed), not stretched to the window');
    near(g.node.scale[0], out4x3[0], 1e-9);
    near(g.node.scale[1], out4x3[1], 1e-9);
    await out.setVideo(null);
  } finally {
    delete globalThis.document;
  }
  out.remove();
});

// ── deep review of #107 (S-A, N-A, N-B) ──────────────────────────────────────────────────────

test('#107 S-A: the same callback on two results keeps its own subscription; unsubscribe is idempotent', async () => {
  const { out, frame, v, canvas } = await videoRig();
  const h1 = await out.setVideo(fakeVideo());
  frame();
  const place = () => calls++;
  let calls = 0;
  const u1 = h1.onRectChange(place);
  const h2 = await out.setVideo(fakeVideo()); // the swap unsubscribes u1
  frame();
  const u2 = h2.onRectChange(place); // the SAME function, on the new result
  u1(); // a page cleaning up the old title late: must not remove the new subscription
  u1();
  canvas.setBox(640, 180);
  v._updateMonoProjection();
  frame();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls, 1, 'the new subscription still hears the resize');
  u2();
  u2();
  assert.equal(v._videoPlane._rectListeners.size, 0);
  await out.setVideo(null);
  out.remove();
});

test('#107 N-A: a <video width="640"> playing 1920 wide keeps one texture across a same-size swap (the rebind path)', async () => {
  const { out, frame, textures } = await videoRig();
  const a = Object.assign(fakeVideo({ w: 3840, h: 1080 }), { width: 640, height: 180 }); // the HTML attributes
  const b = Object.assign(fakeVideo({ w: 3840, h: 1080 }), { width: 640, height: 180 });
  await out.setVideo(a);
  frame();
  const n = textures.length;
  const tex = textures.at(-1);
  await out.setVideo(b); // same size: must re-point, not re-make
  frame();
  assert.equal(textures.length, n, 'no new texture');
  assert.equal(tex.src, b);
  await out.setVideo(null);
  out.remove();
});

test('#107 N-B: an option change on the same element, then a crossfade before the next frame, is a cut (the quad was never drawn that way)', async () => {
  const { out, frame } = await videoRig();
  const a = fakeVideo();
  await out.setVideo(a, { format: 'sbs' });
  frame();
  await out.setVideo(a, { format: 'tb' }); // same element, new layout: not drawn yet
  const h = await out.setVideo(fakeVideo(), { transition: 'crossfade', durationMs: 60000 });
  assert.equal(h.transition, 'cut');
  assert.equal(out.viewer._videoPlane.ghost, null);
  await out.setVideo(null);
  out.remove();
});

test('setVideo guards: throws during an in-flight setSource; setSource / setRig refuse while a video is on; prepareSource is allowed; controls:page throws', async () => {
  const { out } = await videoRig();
  const swap = out.setSource('b.sog');
  assert.throws(() => out.setVideo(fakeVideo()), /in-flight setSource/);
  await swap;
  await out.setVideo(fakeVideo());
  await assert.rejects(out.setSource('c.sog'), /setVideo\(null\) first/);
  assert.throws(() => out.setRig('display'), /setVideo\(null\) first/);
  const prep = await out.prepareSource('c.sog');
  assert.equal(prep.state, 'ready');
  await out.setVideo(null);
  await out.setSource(prep);
  out.remove();
  const p = await videoRig({ opts: { controls: 'page' } });
  assert.throws(() => p.out.setVideo(fakeVideo()), /controls:'page'/);
  assert.throws(() => p.out.setVideo(null), /controls:'page'/);
  p.out.remove();
});

test('setVideo(url): the SDK makes, autoplays and releases its own <video>; a pending one is cancelled (AbortError) and changes nothing', async () => {
  const { out, v, rec } = await videoRig();
  const made = [];
  globalThis.document = { createElement: (t) => (assert.equal(t, 'video'), made.push(fakeVideo({ ready: 0 })), made.at(-1)) };
  try {
    const p = out.setVideo('clip_sbs.mp4', { loop: true, muted: true });
    const el = made[0];
    assert.equal(el.src, 'clip_sbs.mp4');
    assert.equal(el.crossOrigin, 'anonymous');
    assert.deepEqual([el.loop, el.muted, el.plays], [true, true, 1], 'autoplay by default for a URL');
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(out.mesh.entity.enabled, true, 'nothing changes before the first frame');
    el.readyState = 2;
    el.emit('loadeddata');
    const h = await p;
    assert.equal(h.video, el);
    assert.equal(out.mesh.entity.enabled, false);
    await h.remove();
    assert.equal(el.paused, true);
    assert.equal(el.src, '', 'decoder freed');
    assert.equal(el.loads, 1);
    // pending, then exited before its first frame
    const q = out.setVideo('never.mp4', { autoplay: false });
    assert.equal(made[1].plays, 0);
    await out.setVideo(null);
    await assert.rejects(q, (e) => e.name === 'AbortError');
    assert.equal(out.mesh.entity.enabled, true);
    assert.equal(v._videoPlane, null);
    assert.equal(made[1].src, '');
    assert.equal(plane(rec).visible, true, 'the only plane ever shown was the first one (now destroyed)');
  } finally {
    delete globalThis.document;
  }
  out.remove();
});

test('./splat: setVideo on the deferred stub waits for ready; controls:page and Spark refuse it (source check)', async () => {
  const src = ((await (await import('node:fs/promises')).readFile(new URL('../js/inline3d-splat.js', import.meta.url), 'utf8')) +
    // the engine:'playcanvas' handle lives in its own module since ./splat/playcanvas
    (await (await import('node:fs/promises')).readFile(new URL('../js/inline3d-splat-deferred.js', import.meta.url), 'utf8')));
  assert.match(src, /setVideo: page \? pageOnly\('setVideo'\)/);
  assert.match(src, /setVideo\(\) is implemented on the PlayCanvas backend only/);
});

// ── the declared camera rig on the wall (gallery regression, #36) ───────────────────────────
//
// On the wall the runtime renders a camera-rig asset from the rig the adapter DECLARES, so the
// declaration is the oracle. The gallery shipped a wall whose core predated view rigs: every
// setViewRig was dropped by `handle?.setViewRig?.()` without a word and a metric photo scene
// wove on the 0.24 m display-rig shorthand. These pin the declaration for a camera-rig asset
// with the gallery's zoom + reveal options, and the loud failure on a handle that cannot take it.

async function wallRig(t, handleHasRig) {
  installDom();
  let T = 1000;
  t.mock.method(performance, 'now', () => T);
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  pc.RenderView = class { setView() {} setViewport() {} };
  Object.assign(pc, { LAYERID_WORLD: 0, FILTER_LINEAR: 1 });
  pc.GraphNode = class { constructor(n) { this.name = n; } setLocalScale() {} };
  pc.Entity.prototype.removeChild = function (c) { this.children = this.children.filter((x) => x !== c); };
  const pushed = [];
  const layerRigs = [];
  let frameCb = null;
  const wall = {
    supported: true,
    addScene: (cv, f) => {
      frameCb = f;
      const h = { exclude() {}, unexclude() {}, remove() {} };
      if (handleHasRig) h.setViewRig = (r) => pushed.push(JSON.parse(JSON.stringify(r)));
      return h;
    },
  };
  const canvas = makeCanvas(320, 180);
  const out = {};
  await attachPlayCanvasSplat(out, wall, canvas, 'a.sog', {
    playcanvas: pc, rig: 'auto', orbit: true, idleSpin: 0, flipY: true, focusInput: false,
    zoom: { min: 1, max: 2, relax: true }, reveal: 'assemble',
  }, []);
  const P = [1.5, 0, 0, 0, 0, 2.666, 0, 0, 0, 0, -1.0001, -1, 0, 0, -0.02, 0];
  const layer = {
    setViewRig: (r) => layerRigs.push(r),
    getViewport: (vw) => ({ x: vw.eye === 'left' ? 0 : 320, y: 0, width: 320, height: 180 }),
  };
  const frame = () => {
    T += 16.7;
    canvas.width = 640;
    canvas.height = 180;
    frameCb(['left', 'right'].map((eye, i) => ({
      eye, projectionMatrix: Float32Array.from(P), transform: { matrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i ? 0.032 : -0.032, 0, 0.6, 1]) },
    })), layer);
  };
  return { out, pushed, layerRigs, frame };
}

// CAM_BLOCK: fy 900 over a 720-px-tall frame, focus 2.5 m straight ahead of the capture camera.
const CAM_BLOCK_RIG = {
  type: 'camera', position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 },
  ipdFactor: 1, parallaxFactor: 1, convergenceDiopters: 1 / 2.5, verticalFov: 2 * Math.atan(360 / 900), metersToVirtual: 1,
};
const assertRig = (got, what) => {
  assert.ok(got, `${what}: nothing declared`);
  for (const [k, v] of Object.entries(CAM_BLOCK_RIG)) {
    if (typeof v === 'number') near(got[k], v, 1e-9, `${what} ${k}`);
    else assert.deepEqual(got[k], v, `${what} ${k}`);
  }
};

test('camera-rig asset with zoom {1,2,relax} + the assemble reveal: the declared rig is the capture camera, at rest and after the reveal', async (t) => {
  const { out, pushed, frame } = await wallRig(t, true);
  frame();
  assertRig(pushed.at(-1), 'first frame');
  assert.equal(out.viewer._fitScale, 1, 'a camera rig is never fitted');
  assert.equal(out.viewer._zoom, 1, 'zoom rests at 1×');
  for (let i = 0; i < 240; i++) frame(); // 4 s: the reveal is long over
  assertRig(pushed.at(-1), 'after the reveal');
  nearArr(Array.from(out.viewer.rigMatrix()), I16, 1e-12, 'no residual content transform');
  out.remove();
});

test('a scene handle without setViewRig (a core that predates view rigs): the camera rig is dropped LOUDLY, once, and nothing throws', async (t) => {
  const warns = [];
  t.mock.method(console, 'warn', (...a) => warns.push(a));
  const { out, frame } = await wallRig(t, false);
  frame();
  for (let i = 0; i < 30; i++) frame();
  const dropped = warns.filter((a) => /predates view rigs/.test(String(a[0])));
  assert.equal(dropped.length, 1, 'warned exactly once');
  assert.equal(dropped[0][1]?.type, 'camera', 'the warning carries the rig that was dropped');
  out.remove();
});

// ── 13f. setSource: SEQUENCE transitions ('reassemble', { type: 'sequence', out, in }) ───────

test('sequence: validated before anything loads — reassemble = assemble out then in, 3000 ms, 45/10/45; the general form; refusals', async () => {
  const { resolveSwap } = await import('../js/inline3d-splat-playcanvas.js');
  const { PARTICLE_TRANSITIONS, sequenceSpans, emptyAtZero, resolveEffectOptions } = await import('../js/inline3d-splat-effects.js');
  const p = resolveSwap({ transition: 'reassemble' });
  assert.equal(p.transition, 'sequence');
  assert.equal(p.durationMs, 3000);
  assert.equal(p.easing, 'linear');
  assert.equal(p.sequence.name, 'reassemble');
  assert.equal(p.sequence.out.effect, 'assemble');
  assert.equal(p.sequence.in.effect, 'assemble');
  assert.deepEqual(p.sequence.out.opts, PARTICLE_TRANSITIONS.swarm.out.opts, "the swarm's tuned out side");
  assert.deepEqual(p.sequence.in.opts, PARTICLE_TRANSITIONS.swarm.in.opts);
  assert.equal(p.outgoing, null, 'no outgoing image');
  const sp = sequenceSpans(p.sequence.beat);
  near(sp.out, 0.45, 1e-12);
  near(sp.beat, 0.1, 1e-12);
  near(sp.in, 0.45, 1e-12);
  // the general form; its own keys, setSource's winning; shared + per-side options
  const g = resolveSwap({ transition: { type: 'sequence', out: 'sweep', in: 'converge', durationMs: 2000, beat: 0.2 }, maxDisparity: 0, incomingFx: { spin: 0.3 } });
  assert.equal(g.sequence.name, 'sequence');
  assert.equal(g.durationMs, 2000);
  assert.equal(g.sequence.beat, 0.2);
  assert.equal(g.sequence.out.effect, 'sweep');
  assert.equal(g.sequence.out.opts.maxDisparity, undefined, 'particle options skip sweep');
  assert.equal(g.sequence.in.opts.maxDisparity, 0);
  assert.equal(g.sequence.in.opts.spin, 0.3);
  assert.equal(resolveSwap({ transition: { type: 'sequence', out: 'fade', in: 'fade', durationMs: 900 }, durationMs: 1200 }).durationMs, 1200, "setSource's own key wins");
  // every reveal a sequence runs draws NOTHING at amount 0 with its sequence options
  for (const e of ['assemble', 'dissolve-in', 'converge', 'shimmer', 'sweep', 'fade']) {
    const r = resolveSwap({ transition: { type: 'sequence', out: e, in: e } });
    for (const side of [r.sequence.out, r.sequence.in]) assert.ok(emptyAtZero(e, resolveEffectOptions(e, { ...side.opts, scope: 'tile' }, 'set', { internal: true })), `${e} empty at 0`);
  }
  assert.throws(() => resolveSwap({ transition: { type: 'sequence', out: 'inflate', in: 'assemble' } }), /use transition 'flip'/);
  assert.throws(() => resolveSwap({ transition: { type: 'sequence', out: 'dissolve', in: 'assemble' } }), /expected one of/, 'dissolve sways in depth');
  assert.throws(() => resolveSwap({ transition: { type: 'sequence', out: 'assemble' } }), /sequence in 'undefined'/);
  assert.throws(() => resolveSwap({ transition: { type: 'morph', out: 'fade', in: 'fade' } }), /type: 'sequence'/);
  assert.throws(() => resolveSwap({ transition: 'reassemble', incomingFx: { vanish: 0 } }), /still draws at its start/, 'a visible start would pop');
  assert.throws(() => resolveSwap({ transition: 'reassemble', order: 'layers' }), /reveal-only order/);
  assert.throws(() => resolveSwap({ transition: 'reassemble', reveal: 'sweep' }), /its own reveal/);
  assert.throws(() => resolveSwap({ transition: 'reassemble', outgoing: 'live' }), /no outgoing image/);
  assert.throws(() => resolveSwap({ transition: 'reassemble', outgoing: 'moving' }), /expected 'live' or 'frozen'/);
  assert.throws(() => resolveSwap({ transition: 'reassemble', beat: 1 }), /beat/);
  assert.throws(() => resolveSwap({ transition: 'reassemble', stagger: 2 }), /stagger/);
  assert.equal(resolveSwap({}).transition, 'cut', 'the default is unchanged');
});

/** The fake engine's resident splat assets: loaded (a resource) and not yet unloaded. */
const residentOf = (rec, loadedAssets) => loadedAssets.filter((a) => a.resource && !a.unloaded).length;
/** Wrap the fake engine's asset loader to keep every asset it loads. */
function trackLoads(v) {
  const loaded = [];
  const load = v.app.assets.load;
  v.app.assets.load = (a) => (loaded.push(a), load(a));
  return loaded;
}
const tileAmount = (rec) => rec.tileParams.get('dxrFx_transition_amount');
/** A frame, then let the adapter's async steps run (a sequence continues between frames). */
const flushAsync = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

test('reassemble: ONE splat at a time — out on the current photo, released and destroyed BEFORE the next loads, placed hidden, the rig adopted, then in; no live camera, no overlay; the end is the baseline', async (t) => {
  const { rec, out, v, frame, clock } = await liveRig(t);
  const loads = trackLoads(v);
  loads.push(out.mesh.asset);
  const e1 = out.mesh.entity;
  const a1 = out.mesh.asset;
  const rig1 = out.rig;
  let goneAtLoad = null; // was the old asset destroyed + unloaded when the next one reached the engine?
  const load0 = v.app.assets.load;
  v.app.assets.load = (a) => {
    if (goneAtLoad === null) goneAtLoad = !!e1.destroyed && !!a1.unloaded;
    return load0(a);
  };
  const done = out.setSource('b.sog', { transition: 'reassemble', durationMs: 1000 });
  await settle(() => /dxrFx_transition_center\(center\)/.test(rec.tileChunks.get('gsplatModifyVS') || ''));
  assert.equal(tileAmount(rec), 1, 'the out side starts untouched');
  assert.equal(v._transitionPath, 'sequence');
  assert.equal(rec.tileParams.get('dxrFx_transition_van'), 0.45, "the swarm's out side");
  assert.deepEqual(out.effects(), [], 'driven by setSource: not a page effect');
  (frame(), await flushAsync()); // the out clock starts
  (frame(16), await flushAsync());
  clock.T += 225 - 16; // half of the 450 ms out span
  (frame(), await flushAsync());
  near(tileAmount(rec), 0.5, 1e-9, 'half dispersed');
  assert.equal(e1.enabled, true);
  assert.equal(loads.length, 1, 'the next file has not been given to the engine');
  clock.T += 230;
  (frame(), await flushAsync());
  assert.equal(tileAmount(rec), 0, 'nothing of it drawn');
  // released: disabled at once, destroyed a few frames later — and only THEN is the next one loaded
  await settle(() => e1.enabled === false);
  const peak = [];
  for (let i = 0; i < 6 && !e1.destroyed; i++) {
    (frame(16), await flushAsync());
    peak.push(residentOf(rec, loads));
  }
  assert.ok(e1.destroyed, 'the old entity is destroyed');
  assert.ok(rec.removed.includes(a1) && a1.unloaded, 'and its resource unloaded');
  await settle(() => out.mesh && out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  assert.equal(loads.length, 2);
  assert.equal(goneAtLoad, true, 'the next file reached the engine only once the old one was destroyed and unloaded');
  assert.equal(residentOf(rec, loads), 1, 'one splat resident');
  assert.ok(Math.max(...peak) <= 1, 'never two');
  assert.notEqual(out.rig, rig1, 'the rig waterfall ran for the new file at the swap');
  assert.equal(tileAmount(rec), 0, 'placed with its effect at amount 0 in the same task: its first frame draws nothing');
  assert.equal(rec.tileParams.get('dxrFx_transition_van'), 0.35, "the swarm's in side");
  // the beat: 100 ms and 3 frames
  (frame(16), await flushAsync());
  (frame(16), await flushAsync());
  assert.equal(tileAmount(rec), 0, 'still hidden in the beat');
  (frame(100), await flushAsync());
  (frame(1), await flushAsync()); // in starts
  clock.T += 225;
  (frame(), await flushAsync());
  near(tileAmount(rec), 0.5, 1e-9, 'half assembled');
  assert.ok(!v._live?.active, 'no live outgoing camera, ever');
  assert.ok(!v._snap?.parts?.some((p) => p.mi.visible), 'no overlay');
  clock.T += 300;
  (frame(), await flushAsync());
  await done;
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false, 'chunk deleted: the engine default, exactly');
  assert.equal(e2.enabled, true);
  assert.equal(v._transitionState, null);
  assert.deepEqual(out.effects(), []);
  out.remove();
});

test('sequence interrupted by a newer sequence mid-out: it takes over from the amount on screen (no jump back), the older resolves, its next file is never loaded', async (t) => {
  const { rec, out, v, frame, clock } = await liveRig(t);
  const loads = trackLoads(v);
  const e1 = out.mesh.entity;
  const first = out.setSource('b.sog', { transition: 'reassemble', durationMs: 1000 });
  await settle(() => tileAmount(rec) === 1);
  (frame(), await flushAsync());
  clock.T += 225;
  (frame(), await flushAsync());
  near(tileAmount(rec), 0.5, 1e-9);
  const second = out.setSource('c.sog', { transition: 'reassemble', durationMs: 1000 });
  await first; // latest wins: the older one ends
  await settle(() => /dxrFx_transition_center/.test(rec.tileChunks.get('gsplatModifyVS') || '') && v._hooks.length > 0);
  near(tileAmount(rec), 0.5, 1e-9, 'the newer one starts where the photo stands');
  (frame(), await flushAsync());
  clock.T += 112.5; // half of the remaining 225 ms (450 × 0.5)
  (frame(), await flushAsync());
  near(tileAmount(rec), 0.25, 1e-9, 'and disperses the rest');
  clock.T += 120;
  (frame(), await flushAsync());
  await settle(() => e1.enabled === false);
  for (let i = 0; i < 5; i++) (frame(16), await flushAsync());
  await settle(() => out.mesh && out.mesh.entity !== e1);
  assert.equal(loads.length, 1, "only the newer one's file was loaded");
  for (let i = 0; i < 4; i++) (frame(40), await flushAsync());
  clock.T += 500;
  (frame(), await flushAsync());
  await second;
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false);
  assert.equal(out.mesh.entity.enabled, true);
  out.remove();
});

test('sequence interrupted by a cut in the beat: the cut lands on an empty tile, no leftover body hides it, the half-shown photo is released', async (t) => {
  const { rec, out, v, frame, clock } = await liveRig(t);
  const loads = trackLoads(v);
  const e1 = out.mesh.entity;
  const seqDone = out.setSource('b.sog', { transition: 'reassemble', durationMs: 1000 });
  await settle(() => tileAmount(rec) === 1);
  (frame(), await flushAsync());
  clock.T += 460;
  (frame(), await flushAsync()); // out done
  for (let i = 0; i < 6; i++) (frame(16), await flushAsync());
  await settle(() => out.mesh && out.mesh.entity !== e1);
  const e2 = out.mesh.entity;
  assert.equal(tileAmount(rec), 0, 'b placed hidden, in its beat');
  const cut = out.setSource('c.sog', { transition: 'cut' });
  await cut;
  await seqDone;
  const e3 = out.mesh.entity;
  assert.notEqual(e3, e2);
  assert.equal(e2.enabled, false, 'the hidden photo is released');
  assert.equal(e3.enabled, true);
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false, 'no sequence body left to hide the cut');
  for (let i = 0; i < 8; i++) (frame(40), await flushAsync());
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false, 'and the old sequence does not come back');
  assert.equal(loads.length, 2);
  out.remove();
});

test('sequence interrupted by a newer call while the tile is EMPTY (old released, next loading): the older one never places its asset', async (t) => {
  const { rec, out, v, frame, clock } = await liveRig(t);
  const loads = trackLoads(v);
  const e1 = out.mesh.entity;
  // hold the engine load of b: the tile is empty meanwhile
  const load = v.app.assets.load;
  let release = null;
  v.app.assets.load = (a) => (loads.length === 0 ? (loads.push(a), (release = () => load(a))) : (loads.push(a), load(a)));
  const seqDone = out.setSource('b.sog', { transition: 'reassemble', durationMs: 1000 });
  await settle(() => tileAmount(rec) === 1);
  (frame(), await flushAsync());
  clock.T += 460;
  (frame(), await flushAsync());
  for (let i = 0; i < 6; i++) (frame(16), await flushAsync());
  await settle(() => release !== null);
  assert.equal(out.mesh, null, 'nothing on screen: current and mesh are cleared');
  const next = out.setSource('c.sog', { transition: 'reassemble', durationMs: 1000 });
  await seqDone; // taken over
  release(); // b arrives late
  await settle(() => out.mesh && out.mesh.entity !== e1);
  const shown = out.mesh.entity;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(loads[0].unloaded, true, 'the stale b is unloaded, never placed');
  assert.equal(out.mesh.entity, shown);
  for (let i = 0; i < 4; i++) (frame(40), await flushAsync());
  clock.T += 500;
  (frame(), await flushAsync());
  await next;
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false);
  out.remove();
});

test('sequence: an HTTP error on the next file is known before the current photo goes — it comes back, and setSource rejects', async (t) => {
  const { rec, out, frame, clock } = await liveRig(t);
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 404 }));
  const e1 = out.mesh.entity;
  const done = out.setSource('https://example.invalid/missing.sog', { transition: 'reassemble', durationMs: 1000 });
  const failed = assert.rejects(done, /HTTP 404.*the current photo stays/);
  await settle(() => tileAmount(rec) === 1);
  (frame(), await flushAsync());
  clock.T += 460;
  (frame(), await flushAsync()); // out done
  await new Promise((r) => setTimeout(r, 0));
  (frame(), await flushAsync());
  clock.T += 460;
  (frame(), await flushAsync()); // back in
  await failed;
  assert.equal(out.mesh.entity, e1, 'the current photo stays');
  assert.equal(e1.enabled, true);
  assert.equal(rec.tileChunks.has('gsplatModifyVS'), false);
  out.remove();
});

test('prepareSource(src, { transition: reassemble }) only FETCHES: nothing reaches the engine until the swap; remove() mid-sequence does not throw', async (t) => {
  const { rec, out, v, frame, clock } = await liveRig(t);
  const loads = trackLoads(v);
  const prep = await out.prepareSource('b.sog', { transition: 'reassemble' });
  assert.equal(prep.numSplats, null, 'fetch-only: not decoded yet');
  assert.equal(loads.length, 0, 'no engine load, no GPU upload');
  const done = out.setSource(prep, { transition: 'reassemble', durationMs: 1000 });
  assert.equal(prep.state, 'used');
  await settle(() => tileAmount(rec) === 1);
  (frame(), await flushAsync());
  clock.T += 460;
  (frame(), await flushAsync());
  for (let i = 0; i < 6; i++) (frame(16), await flushAsync());
  await settle(() => loads.length === 1);
  (frame(16), await flushAsync());
  out.remove(); // mid-beat
  assert.equal(done instanceof Promise, true);
  // a fetch-only prepared result used with ANOTHER transition loads at the swap
  const r2 = await liveRig(t);
  await assert.rejects(r2.out.prepareSource('b.sog', { transition: 'reassemble', resident: 'yes' }), /resident must be a boolean/);
  const loads2 = trackLoads(r2.v);
  const res = await r2.out.prepareSource('b.sog', { transition: 'reassemble', resident: true });
  assert.equal(loads2.length, 1, 'resident: true — the full prepare (decoded and uploaded now)');
  assert.equal(typeof res.numSplats, 'number');
  res.dispose();
  const prep2 = await r2.out.prepareSource('b.sog', { transition: 'reassemble' });
  const e1 = r2.out.mesh.entity;
  await r2.out.setSource(prep2, { transition: 'cut' });
  assert.notEqual(r2.out.mesh.entity, e1);
  r2.out.remove();
});

test('diag records a sequence: its name, marks for each step, and no frozen image (there is no overlay)', async (t) => {
  const { out, v, wallRec, clock } = await liveRig(t, { withWall: true, diag: 'nooverlay' });
  const d = globalThis.window.__dxrDiag.last;
  const done = out.setSource('b.sog', { transition: 'reassemble', durationMs: 600 });
  let hx = 0;
  const step = (dt = 16) => {
    clock.T += dt;
    wallRec.onFrame(eyeViews((hx += 0.001)), halfLayer);
  };
  await settle(() => d.phase === 'window');
  for (let i = 0; i < 80; i++) {
    step();
    await new Promise((r) => setTimeout(r, 0));
  }
  await done;
  for (let i = 0; i < 70; i++) step(); // a second after settle: the summary closes
  const s = d.transitions.at(-1);
  assert.equal(s.detail.transition, 'reassemble(assemble>assemble)');
  assert.equal(s.detail.outgoing, 'none (one splat)');
  const marks = s.marks.map((m) => m.name);
  for (const m of ['sequence', 'out-done', 'released', 'loaded', 'adopted', 'in-start']) assert.ok(marks.includes(m), `mark ${m} in ${marks.join(',')}`);
  assert.ok(marks.indexOf('released') < marks.indexOf('loaded'), 'released before the next is loaded');
  assert.equal(s.frozenImageFrames, 0);
  assert.equal(s.heldRunMax, 0);
  assert.match(s.verdict, /CLEAN/, JSON.stringify(s));
  out.remove();
});

test('pick index: the same point as the full scan, for every ray of the view (in-cone), and only cone hits', () => {
  // a seeded cloud in front of an eye at (0.3, -0.2, 1) looking down -z, with haze and points behind
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const n = 60000;
  const xyz = new Float32Array(n * 3);
  const alpha8 = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    xyz[i * 3] = (rnd() - 0.5) * 3;
    xyz[i * 3 + 1] = (rnd() - 0.5) * 2;
    xyz[i * 3 + 2] = -rnd() * 4 + 1.5; // some behind the eye
    alpha8[i] = rnd() < 0.1 ? 3 : 200; // 10% haze
  }
  // duplicates: a tie the full scan resolves to the first index
  xyz.set([0.3, -0.2, -1], 0);
  xyz.set([0.3, -0.2, -1], 3);
  const eye = [0.3, -0.2, 1];
  const f = [0, 0, -1];
  const r = [1, 0, 0];
  const up = [0, 1, 0];
  const ix = buildPickIndex(xyz, n, alpha8, eye, f, r, up, 0.6, 0.45, 64);
  assert.ok(ix && ix.size > 0 && ix.size < n, 'haze and centres behind the eye are not indexed');
  let answered = 0;
  let fellBack = 0;
  for (let k = 0; k < 400; k++) {
    // a pick ray: from its near-plane point (0.05 in front of the eye) along a direction in the frustum
    const d = [(rnd() - 0.5) * 1.1, (rnd() - 0.5) * 0.8, -1];
    if (k === 0) (d[0] = 0), (d[1] = 0);
    const l = Math.hypot(...d);
    const dir = d.map((x) => x / l);
    const o = eye.map((e, i) => e + 0.05 * dir[i]);
    const full = nearestCentreToRay(xyz, o, dir, undefined, alpha8);
    const got = queryPickIndex(ix, xyz, o, dir);
    if (got === undefined) {
      // declined only when the cone is empty: the full scan's answer is then its by-angle fallback
      if (full) {
        const rv = full.map((x, i) => x - o[i]);
        const t = rv[0] * dir[0] + rv[1] * dir[1] + rv[2] * dir[2];
        const perp = Math.sqrt(Math.max(0, rv[0] ** 2 + rv[1] ** 2 + rv[2] ** 2 - t * t));
        assert.ok(perp / t > 0.02, `ray ${k}: declined with a centre inside the cone`);
      }
      fellBack++;
      continue;
    }
    answered++;
    assert.deepEqual(got, full, `ray ${k}`);
  }
  assert.ok(answered > 250, `most rays answered from the index (${answered}, ${fellBack} fell back)`);
  // a ray NOT through the eye: the index declines
  assert.equal(queryPickIndex(ix, xyz, [0.5, 0, 1], [0, 0, -1]), undefined);
  // wide-cone equivalence too (a bigger search square)
  const o = eye.map((e, i) => e + 0.05 * [0, 0, -1][i]);
  assert.deepEqual(queryPickIndex(ix, xyz, o, [0, 0, -1], 0.2), nearestCentreToRay(xyz, o, [0, 0, -1], 0.2, alpha8));
});

test('pick index: an empty cone declines (the full scan owns the nearest-by-angle fallback)', () => {
  const xyz = new Float32Array([1, 0, -1, -1, 0, -1]);
  const ix = buildPickIndex(xyz, 2, null, [0, 0, 1], [0, 0, -1], [1, 0, 0], [0, 1, 0], 1, 1, 16);
  assert.equal(queryPickIndex(ix, xyz, [0, 0, 0.9], [0, 0, -1]), undefined);
  assert.equal(buildPickIndex(new Float32Array([0, 0, 5]), 1, null, [0, 0, 1], [0, 0, -1], [1, 0, 0], [0, 1, 0], 1, 1), null, 'nothing in front');
});

// ── warmEntity: a glTF's lit programs through the renderer's OWN call, linked off the frame ──

test("warmEntity issues each mesh's forward program via getShaderInstance with exactly the renderer's arguments, skips layers the camera never draws, finalizes when linked, resolves the count", async () => {
  installDom();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const calls = [];
  let linkPolls = 0;
  const mkShader = (id) => {
    const sh = { id, ready: false, failed: false };
    sh.impl = { isLinked: () => ++linkPolls > 2, finalize: (dev, s) => ((s.ready = true), true) };
    return sh;
  };
  const shaders = new Map();
  const viewUniformFormat = { vuf: true };
  const sortedLights = [['sun'], [], []];
  const layers = new Map([
    [0, { getLightHash: (c) => (c ? 7 : 42), splitLights: sortedLights }],
    [5, { getLightHash: () => 99, splitLights: [[], [], []] }],
  ]);
  const shaderParams = { hash: 1234 };
  const mi = (name) => ({
    mesh: {},
    shaderPassMask: ~0,
    material: { prepareForRender() { this.prepared = true; } },
    ensureMaterial() { this.ensured = true; },
    getShaderInstance(pass, lightHash, scene, sp, vuf, sl) {
      calls.push({ name, pass, lightHash, sp, vuf, sl });
      const key = `${name}|${lightHash}`;
      if (!shaders.has(key)) shaders.set(key, mkShader(key));
      return { shader: shaders.get(key) };
    },
  });
  const a = mi('a');
  const b = mi('b');
  const hidden = mi('ui'); // in layer 5, which the eye camera does not draw
  const entity = {
    findComponents: (t) =>
      t === 'render'
        ? [
            { meshInstances: [a, b], layers: [0] },
            { meshInstances: [hidden], layers: [5] },
          ]
        : [],
  };
  const fake = {
    pc: { SHADER_FORWARD: 0, LAYERID_WORLD: 0 },
    app: { graphicsDevice: {}, scene: { clusteredLightingEnabled: false, layers: { getLayerById: (id) => layers.get(id) } }, renderer: { viewUniformFormat } },
    eye: { camera: { layers: [0], camera: { shaderParams } } },
    _views: [],
    _viewPath: 'renderViews',
    _disposed: false,
    logTag: '[t]',
  };
  const n = await PlayCanvasSplatViewer.prototype.warmEntity.call(fake, entity);
  assert.equal(n, 2, 'two distinct programs');
  assert.deepEqual(calls.map((c) => c.name), ['a', 'b'], 'the layer-5 mesh is not warmed for a camera that never draws layer 5');
  for (const c of calls) {
    assert.equal(c.pass, 0);
    assert.equal(c.lightHash, 42, "the layer's light hash (non-clustered)");
    assert.equal(c.sp, shaderParams, "the camera's LIVE shaderParams object (its hash keys the cache)");
    assert.equal(c.vuf, viewUniformFormat, "the renderer's viewUniformFormat");
    assert.equal(c.sl, sortedLights, "the layer's splitLights");
  }
  assert.ok(a.ensured && a.material.prepared, 'ensureMaterial + prepareForRender, as the renderer does');
  assert.ok([...shaders.values()].every((s) => s.ready), 'every issued program finalized');
  assert.ok(linkPolls > 2, 'waited on isLinked before finalizing');
  assert.equal(await PlayCanvasSplatViewer.prototype.warmEntity.call(fake, { findComponents: () => [] }), 0, 'nothing to warm');
});

test('warmEntity on the PlayCanvas 2.23+ renderer shape: the layer light list and its own view uniform format (no renderer.viewUniformFormat)', async () => {
  installDom();
  const { PlayCanvasSplatViewer, rendererViewArgs } = await import('../js/inline3d-splat-playcanvas.js');
  const calls = [];
  const lightList = { hash: 77, key: 'L' };
  const fmt = { vuf: 'for-L' };
  const formatCalls = [];
  const renderer = {
    // 2.23+: no viewUniformFormat property; a format per (clustered, lightList)
    getViewUniformFormat(isClustered, ll) { formatCalls.push([isClustered, ll]); return fmt; },
  };
  const layer = { getLightList: (c) => (c ? null : lightList) };
  const sh = { ready: true };
  const mi = {
    mesh: {},
    shaderPassMask: ~0,
    material: { prepareForRender() {} },
    ensureMaterial() {},
    getShaderInstance(...args) { calls.push(args); return { shader: sh }; },
  };
  const fake = {
    pc: { SHADER_FORWARD: 0, LAYERID_WORLD: 0 },
    app: { graphicsDevice: {}, scene: { clusteredLightingEnabled: false, layers: { getLayerById: () => layer } }, renderer },
    eye: { camera: { layers: [0], camera: { shaderParams: { hash: 1 } } } },
    _views: [], _viewPath: 'renderViews', _disposed: false, logTag: '[t]',
  };
  const n = await PlayCanvasSplatViewer.prototype.warmEntity.call(fake, { findComponents: (t) => (t === 'render' ? [{ meshInstances: [mi], layers: [0] }] : []) });
  assert.equal(n, 1, 'warmed (before the fix: 0, it gave up on the missing renderer.viewUniformFormat)');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], lightList, "the layer's light list, not a hash");
  assert.equal(calls[0][4], fmt, 'the view uniform format the renderer builds for that light list');
  assert.deepEqual(formatCalls, [[false, lightList]]);
  // neither shape: nothing
  assert.equal(rendererViewArgs({}, {}, layer), null);
  assert.equal(rendererViewArgs({ viewUniformFormat: 'old' }, {}, { getLightHash: () => 5, splitLights: 's' }).light, 5);
});

test('warmEntity also warms through the layer rig cameras: a mesh on a display-rig layer is drawn ONLY by them, with their own shaderParams', async () => {
  installDom();
  const { PlayCanvasSplatViewer } = await import('../js/inline3d-splat-playcanvas.js');
  const seen = [];
  const eyeParams = { hash: 1 };
  const rigParams = { hash: 2 };
  const mi = {
    mesh: {},
    material: { prepareForRender() {} },
    getShaderInstance(pass, lh, scene, sp) {
      seen.push(sp);
      return { shader: { ready: false, failed: false, impl: { isLinked: () => true, finalize: (d, s) => ((s.ready = true), true) } } };
    },
  };
  const fake = {
    pc: { SHADER_FORWARD: 0, LAYERID_WORLD: 0 },
    app: { graphicsDevice: {}, scene: { layers: { getLayerById: () => ({ getLightHash: () => 0, splitLights: [[], [], []] }) } }, renderer: { viewUniformFormat: {} } },
    eye: { camera: { layers: [0], camera: { shaderParams: eyeParams } } }, // the eye no longer draws layer 9 (moved to the rig)
    layerRigs: { cams: { display: [{ camera: { layers: [9], camera: { shaderParams: rigParams } } }], post: [] } },
    _views: [],
    _viewPath: 'renderViews',
    _disposed: false,
    logTag: '[t]',
  };
  const entity = { findComponents: (t) => (t === 'render' ? [{ meshInstances: [mi], layers: [9] }] : []) };
  const n = await PlayCanvasSplatViewer.prototype.warmEntity.call(fake, entity);
  assert.equal(n, 1);
  assert.deepEqual(seen, [rigParams], "warmed with the RIG camera's shaderParams only — the eye never draws layer 9");
});

// ── depth: 'auto' (opt-in comfort depth) on the PlayCanvas splat ────────────────────────────

import { comfortDepthFactor } from '../js/inline3d-depth-budget.js';
import { framedSubjectBounds } from '../js/inline3d-splat-shared.js';

/** rigWall plus displayMetrics: a small, close panel (H 0.12 m, nominal viewer 0.3 m). */
function metricsRigWall() {
  const pushed = [];
  const counts = { metrics: 0 };
  return {
    pushed,
    counts,
    wall: {
      supported: true,
      addScene: () => ({
        exclude() {},
        unexclude() {},
        remove() {},
        setViewRig: (r) => pushed.push(JSON.parse(JSON.stringify(r))),
        displayMetrics: async () => {
          counts.metrics++;
          return { canvasSizeM: [0.21, 0.12], nominalViewerM: 0.3, source: { size: 'display', viewer: 'display', eyeSeparation: 'default' } };
        },
      }),
    },
  };
}
const tickOnce = () => new Promise((r) => setTimeout(r, 0));

test("depth absent on a display-rig splat: the shorthand stays the only declaration, nothing measured", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = fakeFlat(600, 0);
  const { wall, pushed, counts } = metricsRigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  await tickOnce();
  assert.equal(out.rig.type, 'display');
  assert.equal(pushed.length, 0);
  assert.equal(counts.metrics, 0);
  assert.equal(out.depthFactor, 1);
  out.remove();
});

test("depth on a display-rig splat: the declared rig's factors = k, × setStereo's; a camera rig ignores it (one warning)", async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = fakeFlat(600, 0);
  const { wall, pushed } = metricsRigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, depth: { zone: 0.05 } }, []);
  await tickOnce();
  const b = framedSubjectBounds(out.viewer);
  const k = comfortDepthFactor({ frontH: b.front / 0.24, backH: -b.back / 0.24, tileHeightM: 0.12, viewerM: 0.3, zone: 0.05 });
  assert.ok(k < 1, String(k));
  near(out.depthFactor, k, 1e-12);
  assert.equal(pushed.at(-1).type, 'display');
  near(pushed.at(-1).ipdFactor, k, 1e-12);
  near(pushed.at(-1).parallaxFactor, k, 1e-12);
  out.setStereo({ ipdFactor: 0.5 });
  near(pushed.at(-1).ipdFactor, 0.5 * k, 1e-12);
  near(pushed.at(-1).parallaxFactor, k, 1e-12);
  out.remove();

  // A camera-rig asset: ignored, said once, the rig sent as declared.
  const fake2 = makeFakePc();
  fake2.rec.resource = camFlat();
  const w2 = metricsRigWall();
  const warns = [];
  const real = console.warn;
  console.warn = (...a) => warns.push(a.map(String).join(' '));
  const cam = {};
  try {
    await attachPlayCanvasSplat(cam, w2.wall, makeCanvas(320, 180), 'a.sog', { playcanvas: fake2.pc, focusInput: false, depth: 'auto' }, []);
    await tickOnce();
  } finally {
    console.warn = real;
  }
  assert.equal(cam.rig.type, 'camera');
  assert.equal(cam.depthFactor, 1);
  assert.equal(warns.filter((w) => /depth: 'auto' applies to the display rig only/.test(w)).length, 1);
  assert.equal(w2.pushed.at(-1).ipdFactor, 1, 'the camera rig untouched');
  cam.remove();
});

test('a camera-rig focus at or behind the camera never declares convergence at infinity (keeps the last rig)', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  out.viewer._tick();
  const good = pushed.filter((r) => r.type === 'camera');
  assert.ok(good.length > 0 && good.every((r) => r.convergenceDiopters > 0), 'a finite convergence first');
  const n = pushed.length;
  // A focus far behind the camera, along +z of the content frame (three looks down −z).
  const pose = out.viewer.mono.pose;
  out.viewer.setFocus([pose[12] + 10 * pose[8], pose[13] + 10 * pose[9], pose[14] + 10 * pose[10]], { snap: true });
  out.viewer._tick();
  const after = pushed.slice(n).filter((r) => r.type === 'camera');
  assert.ok(after.every((r) => r.convergenceDiopters > 0), `no convergence-0 rig after the focus went behind (got ${after.map((r) => r.convergenceDiopters)})`);
  out.remove();
});

// ── roll on the PlayCanvas viewer (the two-hand twist; SceneViewer's axis, test/viewer-roll.test.mjs) ──

test('pivotMatrix: roll is Rz OUTSIDE Rx·Ry, and roll 0 is the old quaternion bit for bit', () => {
  const base = { yaw: 37, pitch: -22, scale: 1, focus: [0, 0, 0], orbitCentre: [0, 0, 0], depthOffset: 0 };
  assert.deepEqual(Array.from(pivotMatrix({ ...base, roll: 0 })), Array.from(pivotMatrix(base)), 'roll 0 == no roll, bit for bit');
  assert.deepEqual(pivotInverseTRS({ ...base, roll: 0 }), pivotInverseTRS(base));
  // R(roll) = Rz(roll) · R(0): rotating the display-space result of the unrolled pivot about Z.
  const M0 = pivotMatrix(base);
  const M = pivotMatrix({ ...base, roll: 90 });
  for (const p of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.3, -0.7, 2]]) {
    const [x, y, z] = transformPoint(M0, ...p);
    nearArr(transformPoint(M, ...p), [-y, x, z], 1e-12, `Rz(90°) of ${p}`);
  }
  // …and the inverse TRS still inverts it (POSES carries a rolled pose through the test above too).
  const s = { ...base, roll: -33, scale: 2.5, focus: [0.2, 0.1, -1], orbitCentre: [0.2, 0.1, -1] };
  const t = pivotInverseTRS(s);
  const Minv = poseMatrix(t.position, t.rotation);
  for (let i = 0; i < 12; i++) if (i % 4 !== 3) Minv[i] *= t.scale;
  nearArr(Array.from(mat4Mul(pivotMatrix(s), Minv)), I16, 1e-9, 'M·M⁻¹ with roll');
});

test('PlayCanvasSplatViewer: setPose / getPose / nudgePose / resetPose carry roll; _tick eases it; the rig follows', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  const v = out.viewer;
  assert.equal(v.getPose().roll, 0, 'rest');
  const rig0 = Array.from(v.rigMatrix());
  v.setPose({ roll: 45 });
  assert.equal(v.getPose().roll, 45);
  assert.equal(v.getPose({ target: true }).roll, 45);
  assert.equal(v.pivotState().roll, 45, 'the pivot carries it');
  const rig45 = Array.from(v.rigMatrix());
  assert.notDeepEqual(rig45, rig0, 'the rig node moved under the roll');
  // nudgePose moves the TARGET; the eased value waits for _tick.
  v.nudgePose({ roll: -45 });
  assert.equal(v.getPose({ target: true }).roll, 0);
  assert.equal(v.getPose().roll, 45, 'eased value unchanged until the tick');
  v._lastTick = 1;
  v._tick();
  const r = v.getPose().roll;
  assert.ok(r < 45 && r > 0, `roll eases toward the target: ${r}`);
  v.setPose({ yaw: 12, pitch: 5, roll: 0 });
  v.setPose({ yaw: 0, pitch: 0 });
  nearArr(Array.from(v.rigMatrix()), rig0, 1e-12, 'back at rest the rig is the rest rig');
  v.nudgePose({ roll: 30 });
  v.resetPose();
  assert.equal(v.getPose().roll, 0);
  assert.equal(v.getPose({ target: true }).roll, 0, 'resetPose clears the target too');
  out.remove();
});

test('PlayCanvasSplatViewer.getSubjectBounds: a 90° roll swaps the x and y extents; depth never changes under a roll', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, []);
  const v = out.viewer;
  v.fitTo([0, 0, 0], [2, 1, 0.5]);
  const b0 = v.getSubjectBounds();
  assert.ok(b0.extent.x > b0.extent.y && b0.extent.y > b0.extent.z, 'unrolled: x > y > z');
  v.setPose({ roll: 90 });
  const b = v.getSubjectBounds();
  near(b.extent.x, b0.extent.y, 1e-12, 'x takes the old y');
  near(b.extent.y, b0.extent.x, 1e-12, 'y takes the old x');
  near(b.extent.z, b0.extent.z, 1e-12, 'z unchanged');
  v.setPose({ yaw: 40, pitch: 15, roll: 0 });
  const z0 = v.getSubjectBounds().extent.z;
  v.setPose({ roll: 33 });
  near(v.getSubjectBounds().extent.z, z0, 1e-12, 'depth under yaw+pitch is roll-invariant');
  out.remove();
});

// ── setConvergence, and calls queued before the adapter has loaded ──────────────────────────

test('setStereo / setDepthEnvelope / setConvergence queued before load: the scene loads, and its first declared rig carries them', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, [
    ['setStereo', [{ ipdFactor: 0.4 }]],
    ['setDepthEnvelope', [{ maxFrontM: 0.01 }]],
    ['setConvergence', [3]],
  ]);
  const cams = pushed.filter((r) => r.type === 'camera');
  for (const r of cams) {
    assert.equal(r.ipdFactor, 0.4);
    near(r.convergenceDiopters, 1 / 3, 1e-12, 'from the first push');
  }
  assert.ok(cams.length > 0);
  near(out.rig.convergenceDefault, 2.5, 1e-9);
  assert.deepEqual(out.getFocus().map((x) => +x.toFixed(6) + 0), [0, 0, 2.5], 'the focus is the asset\'s');
  out.remove();
});

test('a queued call that throws is reported and skipped; the scene still loads', async (t) => {
  installDom();
  const warn = t.mock.method(console, 'warn', () => {});
  const { pc, rec } = makeFakePc();
  rec.resource = camFlat();
  const out = {};
  await attachPlayCanvasSplat(out, null, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false }, [
    ['setDepthEnvelope', [{ nope: 1 }]],
    ['setPose', [{ yaw: 7 }]],
  ]);
  assert.equal(out.viewer.getPose().yaw, 7);
  assert.ok(warn.mock.calls.some((c) => /setDepthEnvelope\(\), called before/.test(c.arguments[0])));
  out.remove();
});

test('setConvergence moves only convergenceDiopters: eased, snap, null, and setFocus / setSource take over', async () => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.queue = [camFlat(), camFlat()];
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, focusInput: false, idleSpin: 0 }, []);
  const v = out.viewer;
  out.setPose({ yaw: 10 }); // turned: setFocus would swing the scene here
  v._tick();
  const still = () => ({ rig: Array.from(v.rigMatrix()), focus: v.getFocus(), centre: { ...v._orbitCentre }, view: viewState(v), handleFocus: out.getFocus() });
  const only = ({ convergenceDiopters, ...rest }) => rest;
  const before = still();
  const decl = pushed.at(-1);
  near(decl.convergenceDiopters, 1 / 2.5, 1e-9);

  assert.equal(out.setConvergence(3.75), out);
  const seen = [];
  for (let i = 0; i < 200; i++) {
    v._tick();
    seen.push(1 / pushed.at(-1).convergenceDiopters);
  }
  assert.ok(seen[0] > 2.5 && seen[0] < 3.75, 'eased, not a jump');
  assert.ok(seen.every((d, i) => i === 0 || d >= seen[i - 1] - 1e-9), 'monotonic');
  near(seen.at(-1), 3.75, 1e-9, 'arrives');
  near(out.rig.convergence, 3.75, 1e-9);
  assert.deepEqual(only(pushed.at(-1)), only(decl), 'nothing else in the declared rig');
  assert.deepEqual(still(), before, 'pose, pivot, focus, lens untouched');
  const n = pushed.length;
  for (let i = 0; i < 10; i++) v._tick();
  assert.equal(pushed.length, n, 'no push once settled');

  out.setStereo({ ipdFactor: 0.5 });
  near(1 / pushed.at(-1).convergenceDiopters, 3.75, 1e-9, 'setStereo keeps it');
  out.setStereo(null);

  out.setConvergence(null);
  for (let i = 0; i < 200; i++) v._tick();
  near(1 / pushed.at(-1).convergenceDiopters, 2.5, 1e-9, 'back to the asset');

  out.setConvergence(2, { snap: true });
  near(pushed.at(-1).convergenceDiopters, 0.5, 1e-12, 'snap: now');
  out.setConvergence(null, { snap: true });
  near(1 / pushed.at(-1).convergenceDiopters, 2.5, 1e-9);

  out.setConvergence(2, { snap: true });
  out.setFocus([0, 0, 4]);
  for (let i = 0; i < 400; i++) v._tick();
  near(1 / pushed.at(-1).convergenceDiopters, 4, 1e-3, 'setFocus takes the glass with it');

  out.setConvergence(2, { snap: true });
  await out.setSource('b.sog');
  near(1 / pushed.at(-1).convergenceDiopters, 2.5, 1e-9, 'a new asset brings its own');
  for (let i = 0; i < 20; i++) v._tick();
  near(1 / pushed.at(-1).convergenceDiopters, 2.5, 1e-9);

  for (const bad of [0, -1, NaN, Infinity, '2', undefined]) assert.throws(() => out.setConvergence(bad), RangeError);
  out.remove();
});

test('setConvergence on a display rig: ignored, one warning', async (t) => {
  installDom();
  const { pc, rec } = makeFakePc();
  rec.resource = fakeFlat(600, 0);
  const { wall, pushed } = rigWall();
  const out = {};
  await attachPlayCanvasSplat(out, wall, makeCanvas(320, 180), 'a.sog', { playcanvas: pc, rig: 'display', focusInput: false }, []);
  const n = pushed.length;
  const warn = t.mock.method(console, 'warn', () => {});
  out.setConvergence(2);
  out.setConvergence(3);
  out.viewer._tick();
  assert.equal(pushed.length, n);
  assert.equal(warn.mock.calls.filter((c) => /setConvergence/.test(c.arguments[0])).length, 1);
  out.remove();
});
