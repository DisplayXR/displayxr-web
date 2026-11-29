// The player's VR projection (js/player/vr.js): DeoVR file-name flags, direction → uv for each
// projection, the rectified-window models, and the comfort (HIT + FOV) fit — including an end-to-end
// loop on a synthetic VR180 pair at known depths: render the windows on the CPU through the same
// `sampleUV` the shader mirrors, measure them with the 3D call's block matcher, fit, re-render and
// check the measured disparity lands inside 0.14 % / 0.42 % of the panel width.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseVrFilename,
  baseNameOf,
  resolveVrLayout,
  packingFromAspect,
  aspectPlausible,
  dirToLocalUV,
  computeWindow,
  rayDir,
  sampleUV,
  clampView,
  lifeSizeHFovDeg,
  fitComfort,
  disparityRange,
  quantile,
  modelFor,
  vrEyeRect,
  projectionLabel,
  COMFORT_FRONT,
  COMFORT_BEHIND,
} from '../js/player/vr.js';
import { normalizePlayerOptions, resolveVrSource } from '../js/inline3d-player.js';
import { blockDisparities } from '../js/camera/disparity.js';
import { MEASURE_OPTS, boxLuma2 } from '../js/player/vr-projector.js';
import { SCENES, BASELINE_M, renderFrame, markerMaxTanDisparity } from '../tools/vr-capture/vr-scene.mjs';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const D2R = Math.PI / 180;

// ── file-name flags ─────────────────────────────────────────────────────────────────────────────

test('DeoVR flags: projection, lens FOV and packing, case-insensitive and in any order', () => {
  const cases = [
    ['beach_180_LR.mp4', 'equirect180', 180, 'sbs'],
    ['Beach_LR_180.mp4', 'equirect180', 180, 'sbs'],
    ['city_360_TB.mp4', 'equirect360', 180, 'tb'],
    ['city_3dv_360.webm', 'equirect360', 180, 'tb'],
    ['city_360_OverUnder.mp4', 'equirect360', 180, 'tb'],
    ['clip_180_3DH.mp4', 'equirect180', 180, 'sbs'],
    ['clip_SBS_180.mkv', 'equirect180', 180, 'sbs'],
    ['cam_fisheye_LR.mp4', 'fisheye', 180, 'sbs'],
    ['cam_FISHEYE190_sbs.mp4', 'fisheye', 190, 'sbs'],
    ['cam_MKX200_LR.mp4', 'fisheye', 200, 'sbs'],
    ['cam_mkx220_LR.mp4', 'fisheye', 220, 'sbs'],
    ['cam_VRCA220_LR.mp4', 'fisheye', 220, 'sbs'],
    ['canon_RF52_LR.mp4', 'fisheye', 190, 'sbs'],
    ['canon_180_rf52.mp4', 'fisheye', 190, null], // a lens flag wins over _180
    ['mono_360.mp4', 'equirect360', 180, null],
    ['plain_movie.mp4', null, 180, null],
    ['flat_sbs.mp4', null, 180, 'sbs'],
  ];
  for (const [name, p, fov, lay] of cases) {
    const r = parseVrFilename(name);
    assert.equal(r.projection, p, name);
    assert.equal(r.fisheyeFovDeg, fov, name);
    assert.equal(r.layout, lay, name);
  }
});

test('flags come from the FILE name only: not the folder, query or extension; words are not tokens', () => {
  assert.equal(parseVrFilename('https://cdn.example/360/videos/talk.mp4?v=180').projection, null);
  assert.equal(parseVrFilename('C:\\vr\\180\\walk.mp4').projection, null);
  assert.equal(parseVrFilename('https://x.example/a/walk_180_LR.mp4#t=3').projection, 'equirect180');
  assert.equal(parseVrFilename('lr-test.mp4').layout, 'sbs'); // '-' separates tokens too
  assert.equal(parseVrFilename('color_blur.mp4').layout, null); // 'lr' inside a word is not a flag
  assert.equal(parseVrFilename('walk_1800.mp4').projection, null);
  assert.equal(baseNameOf('https://x.example/a/my%20clip_180.mp4'), 'my clip_180');
  assert.equal(parseVrFilename('').projection, null);
  assert.equal(parseVrFilename(undefined).projection, null);
});

test('packing: explicit, then token, then frame aspect (each eye 1:1 for 180, 2:1 for 360)', () => {
  assert.equal(packingFromAspect('equirect180', 2), 'sbs');
  assert.equal(packingFromAspect('equirect180', 1), 'mono');
  assert.equal(packingFromAspect('equirect180', 0.5), 'tb');
  assert.equal(packingFromAspect('equirect360', 4), 'sbs');
  assert.equal(packingFromAspect('equirect360', 2), 'mono');
  assert.equal(packingFromAspect('equirect360', 1), 'tb');
  assert.equal(packingFromAspect('fisheye', 2), 'sbs');
  assert.ok(aspectPlausible('equirect180', 2));
  assert.ok(!aspectPlausible('equirect180', 1.5));
  assert.equal(resolveVrLayout('equirect180', { explicit: 'tb', token: 'sbs', frameAspect: 2 }), 'tb');
  assert.equal(resolveVrLayout('equirect180', { token: 'tb', frameAspect: 2 }), 'tb');
  assert.equal(resolveVrLayout('equirect360', { frameAspect: 1 }), 'tb');
  assert.equal(resolveVrLayout('equirect180', {}), 'sbs');
});

test('player options: projection is additive (default flat), auto reads the name, format stays explicit', () => {
  const o = normalizePlayerOptions();
  assert.equal(o.projection, 'flat');
  assert.equal(o.comfort, 'fit');
  assert.equal(resolveVrSource(o, 'a_180_LR.mp4'), null);
  const auto = normalizePlayerOptions({ projection: 'auto' });
  assert.equal(resolveVrSource(auto, 'plain.mp4'), null);
  const r = resolveVrSource(auto, 'a_mkx200_LR.mp4');
  assert.deepEqual([r.projection, r.fisheyeFovDeg, r.layout, r.tokenLayout], ['fisheye', 200, null, 'sbs']);
  const file = { name: 'b_360_TB.webm' }; // a File: its name
  assert.equal(resolveVrSource(auto, file).projection, 'equirect360');
  const ex = normalizePlayerOptions({ projection: 'fisheye', fisheyeFovDeg: 220, format: 'tb' });
  const r2 = resolveVrSource(ex, 'x_mkx200_LR.mp4');
  assert.deepEqual([r2.fisheyeFovDeg, r2.layout], [220, 'tb']);
  const real = console.warn;
  console.warn = () => {};
  try {
    assert.equal(normalizePlayerOptions({ projection: 'cubemap' }).projection, 'flat');
    assert.equal(normalizePlayerOptions({ comfort: 'max' }).comfort, 'fit');
  } finally {
    console.warn = real;
  }
});

// ── direction → uv ──────────────────────────────────────────────────────────────────────────────

test('equirect180: centre, edges, poles, and nothing behind', () => {
  const uv = (d) => dirToLocalUV('equirect180', d);
  assert.deepEqual([uv([0, 0, 1]).u, uv([0, 0, 1]).v], [0.5, 0.5]);
  assert.ok(near(uv([1, 0, 0]).u, 1) && uv([1, 0, 0]).inside);
  assert.ok(near(uv([-1, 0, 0]).u, 0));
  assert.ok(near(uv([0, 1, 0]).v, 0) && near(uv([0, -1, 0]).v, 1));
  const a = 45 * D2R;
  assert.ok(near(uv([Math.sin(a), 0, Math.cos(a)]).u, 0.75));
  assert.equal(uv([0, 0, -1]).inside, false);
  assert.equal(uv([Math.sin(100 * D2R), 0, Math.cos(100 * D2R)]).inside, false);
});

test('equirect360: the full circle, wrapping at the back', () => {
  const uv = (d) => dirToLocalUV('equirect360', d);
  assert.ok(near(uv([0, 0, 1]).u, 0.5));
  assert.ok(near(uv([1, 0, 0]).u, 0.75));
  assert.ok(near(uv([-1, 0, 0]).u, 0.25));
  const back = uv([0, 0, -1]).u;
  assert.ok(near(back, 0) || near(back, 1));
  assert.ok(uv([0, 0, -1]).inside);
  const lat = 30 * D2R;
  assert.ok(near(uv([0, Math.sin(lat), Math.cos(lat)]).v, 0.5 - 30 / 180));
});

test('fisheye: equidistant radius, the lens FOV, the circle inscribed in the shorter side', () => {
  const f = (d, fov, eyeAspect = 1) => dirToLocalUV('fisheye', d, { fisheyeFovDeg: fov, eyeAspect });
  const c = f([0, 0, 1], 180);
  assert.ok(near(c.u, 0.5) && near(c.v, 0.5));
  assert.ok(near(f([1, 0, 0], 180).u, 1)); // 90° off-axis on a 180° lens: the circle's edge
  assert.ok(near(f([1, 0, 0], 200).u, 0.5 + 0.5 * (90 / 100)));
  assert.ok(near(f([0, 1, 0], 180).v, 0)); // up is v = 0
  const at = (deg) => [Math.sin(deg * D2R), 0, Math.cos(deg * D2R)];
  assert.ok(f(at(99.5), 200).inside);
  assert.ok(!f(at(100.5), 200).inside);
  assert.ok(!f(at(95.5), 190).inside && f(at(94.5), 190).inside);
  assert.ok(near(f([1, 0, 0], 180, 2).u, 0.75)); // a 2:1 eye rect: the circle spans half its width
});

test('windows: plane = off-axis pan (rows identical in both eyes), cylinder = heading, free = rotation', () => {
  // Plane: the window centre sits at tan(yaw) on the baseline-parallel plane; no rotation.
  const w = computeWindow('equirect180', true, { yawDeg: 30, pitchDeg: 0 }, 60, 16 / 9);
  assert.equal(w.model, 'plane');
  assert.equal(w.headingRad, 0);
  const d = rayDir(w, w.x0 + 0.5 * w.sx, w.y0 + 0.5 * w.sy);
  assert.ok(near(Math.atan2(d[0], d[2]) / D2R, 30, 1e-9));
  // Opposite convergence shifts move only x0: every row (ty) is the same in both eyes.
  const L = computeWindow('equirect180', true, { yawDeg: 20, pitchDeg: 10 }, 70, 1.6, 0.01);
  const R = computeWindow('equirect180', true, { yawDeg: 20, pitchDeg: 10 }, 70, 1.6, -0.01);
  assert.equal(L.y0, R.y0);
  assert.equal(L.sy, R.sy);
  assert.equal(L.pitchRad, R.pitchRad);
  assert.ok(near(R.x0 - L.x0, 0.02 * L.sx, 1e-12));
  // Cylinder (stereo 360): heading rotates.
  const c = computeWindow('equirect360', true, { yawDeg: 90, pitchDeg: 0 }, 60, 16 / 9);
  assert.equal(c.model, 'cylinder');
  const dc = rayDir(c, c.x0 + 0.5 * c.sx, c.y0 + 0.5 * c.sy);
  assert.ok(near(dc[0], 1, 1e-9) && near(dc[2], 0, 1e-9));
  // Free (mono): yaw is a real rotation.
  const f = computeWindow('equirect180', false, { yawDeg: 40, pitchDeg: 0 }, 60, 16 / 9);
  assert.equal(f.model, 'free');
  assert.equal(modelFor('fisheye', true), 'plane');
  // The window's centre pixel through sampleUV on a VR180 eye at yaw 0 is the eye's centre.
  const s = sampleUV(computeWindow('equirect180', true, { yawDeg: 0, pitchDeg: 0 }, 60, 1.5), 'equirect180', 0.5, 0.5);
  assert.ok(near(s.u, 0.5) && near(s.v, 0.5));
});

test('limits: pan clamped to ±65°, pitch short of the pole, 360 heading wraps, life-size FOV', () => {
  const v = clampView({ yawDeg: 120, pitchDeg: 80, fovDeg: 300 }, 'equirect180', true, 60, 16 / 9);
  assert.equal(v.yawDeg, 65);
  assert.equal(v.pitchDeg, 60);
  assert.equal(v.fovDeg, 120);
  assert.equal(clampView({ yawDeg: 190, pitchDeg: 0 }, 'equirect360', true, 60, 1.6).yawDeg, -170);
  assert.ok(near(lifeSizeHFovDeg(0.2, 0.6), 2 * Math.atan(1 / 6) / D2R, 1e-9));
  assert.equal(lifeSizeHFovDeg(0, 0.6), 40);
  assert.deepEqual(vrEyeRect('tb', true), { x: 0, y: 0.5, w: 1, h: 0.5 });
  assert.equal(projectionLabel('fisheye', 200), 'fisheye 200°');
});

// ── the comfort fit ─────────────────────────────────────────────────────────────────────────────

test('fit, in range: no zoom, the budgets split in proportion (both ends at the same share)', () => {
  const r = fitComfort({ near: 0.004, far: 0, hfovDeg: 60, requestedFovDeg: 60, windowFrac: 0.5 });
  assert.equal(r.fits, true);
  assert.ok(near(r.fovDeg, 60, 1e-9));
  assert.ok(near(r.nearPct / (COMFORT_FRONT * 100), -r.farPct / (COMFORT_BEHIND * 100), 1e-9));
  assert.ok(r.nearPct <= COMFORT_FRONT * 100 + 1e-12 && r.farPct >= -COMFORT_BEHIND * 100 - 1e-12);
  assert.ok(near(r.nearPct, 0.05, 1e-9)); // 0.004 → (0.004 − 0.003) × 0.5 = 0.05 %
});

test('fit, too deep: the window widens exactly until the range fills the budget', () => {
  const r = fitComfort({ near: 0.05, far: 0, hfovDeg: 20, requestedFovDeg: 20, windowFrac: 0.5 });
  const need = 2 * Math.atan((Math.tan(10 * D2R) * 0.05) / ((COMFORT_FRONT + COMFORT_BEHIND) / 0.5)) / D2R;
  assert.ok(near(r.fovDeg, need, 1e-9));
  assert.ok(r.fits);
  assert.ok(near(r.nearPct, 0.14, 1e-9) && near(r.farPct, -0.42, 1e-9));
});

test('fit never zooms IN past what the viewer asked, and caps at 120° (then front first, fits=false)', () => {
  const wide = fitComfort({ near: 0.002, far: 0, hfovDeg: 90, requestedFovDeg: 90, windowFrac: 0.6 });
  assert.ok(near(wide.fovDeg, 90, 1e-9));
  const deep = fitComfort({ near: 0.5, far: 0, hfovDeg: 60, requestedFovDeg: 60, windowFrac: 0.6 });
  assert.ok(near(deep.fovDeg, 120, 1e-9));
  assert.equal(deep.fits, false);
  assert.ok(near(deep.nearPct, 0.14, 1e-9));
  assert.ok(deep.farPct < -0.42);
});

test('hit keeps the FOV and only shifts; off leaves the raw disparity', () => {
  const hit = fitComfort({ near: 0.003, far: 0.001, hfovDeg: 30, requestedFovDeg: 30, windowFrac: 0.6, mode: 'hit' });
  assert.ok(near(hit.fovDeg, 30, 1e-9) && hit.fits);
  const hitDeep = fitComfort({ near: 0.1, far: 0, hfovDeg: 30, requestedFovDeg: 30, windowFrac: 0.6, mode: 'hit' });
  assert.ok(near(hitDeep.fovDeg, 30, 1e-9) && !hitDeep.fits && near(hitDeep.nearPct, 0.14, 1e-9));
  const off = fitComfort({ near: 0.1, far: 0, hfovDeg: 30, requestedFovDeg: 30, windowFrac: 0.6, mode: 'off' });
  assert.equal(off.shiftFrac, 0);
  assert.ok(near(off.nearPct, 6, 1e-9));
});

test('the robust range: cluster-supported extremes, immune to a lone false match, not a share of the area', () => {
  assert.ok(near(quantile([0, 10], 0.5), 5));
  // 200 backdrop blocks at ~2 px, 12 blocks of a small near object at ~9 px, 2 lone false matches.
  const blocks = [];
  for (let i = 0; i < 200; i++) blocks.push({ d: 2 + ((i % 7) - 3) * 0.05 });
  for (let i = 0; i < 12; i++) blocks.push({ d: 9 + ((i % 3) - 1) * 0.1 });
  blocks.push({ d: 40 }, { d: -20 });
  const r = disparityRange(blocks, 100);
  assert.ok(r.near > 0.088 && r.near < 0.0915, `near ${r.near}`); // the object, not the 40 px outlier
  assert.ok(r.far > 0.0184 && r.far < 0.0186, `far ${r.far}`); // the backdrop, not the −20 px outlier
  assert.equal(disparityRange(blocks.slice(0, 5), 100), null);
});

// ── end to end on synthetic content ─────────────────────────────────────────────────────────────

/** One eye's window rendered on the CPU through sampleUV (bilinear inside the eye rect). */
function renderWindowPair(frame, projection, layout, view, hfovDeg, E, H, shiftFrac) {
  const out = new Uint8ClampedArray(2 * E * H * 4);
  for (let e = 0; e < 2; e++) {
    const r = vrEyeRect(layout, e === 1);
    const w = computeWindow(projection, true, view, hfovDeg, E / H, e ? -shiftFrac : shiftFrac);
    const ex0 = r.x * frame.width;
    const ey0 = r.y * frame.height;
    const ew = r.w * frame.width;
    const eh = r.h * frame.height;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < E; x++) {
        const uv = sampleUV(w, projection, (x + 0.5) / E, (y + 0.5) / H);
        const o = (y * 2 * E + e * E + x) * 4;
        if (!uv.inside) {
          out[o] = out[o + 1] = out[o + 2] = 128;
          out[o + 3] = 255;
          continue;
        }
        const fx = Math.min(ew - 1.001, Math.max(0, uv.u * ew - 0.5));
        const fy = Math.min(eh - 1.001, Math.max(0, uv.v * eh - 0.5));
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        const ax = fx - ix;
        const ay = fy - iy;
        for (let c = 0; c < 3; c++) {
          const at = (xx, yy) => frame.data[((ey0 + yy) * frame.width + ex0 + xx) * 4 + c];
          out[o + c] = (at(ix, iy) * (1 - ax) + at(ix + 1, iy) * ax) * (1 - ay) + (at(ix, iy + 1) * (1 - ax) + at(ix + 1, iy + 1) * ax) * ay;
        }
        out[o + 3] = 255;
      }
    }
  }
  return out;
}

/**
 * What the projector measures: both windows rendered at 2× (no shift unless given), box-filtered,
 * block-matched with its settings. `boxLuma2` reads bottom-up rows (a GL read-back), so flip first.
 */
function measure(frame, scene, view, fov, E, H, shift = 0) {
  const big = renderWindowPair(frame, scene.projection, frame.layout, view, fov, 2 * E, 2 * H, shift);
  const W = 4 * E;
  const flipped = new Uint8ClampedArray(big.length);
  for (let y = 0; y < 2 * H; y++) flipped.set(big.subarray(y * W * 4, (y + 1) * W * 4), (2 * H - 1 - y) * W * 4);
  return disparityRange(blockDisparities(boxLuma2(flipped, W, 2 * H), 2 * E, H, MEASURE_OPTS(E)), E);
}

for (const [name, scene] of Object.entries(SCENES)) {
  test(`${name}: measured window disparity matches the scene depth, and the fit lands it in the budget`, () => {
    const frame = renderFrame(scene, 1024);
    const E = 320;
    const H = 180;
    const view = { yawDeg: 0, pitchDeg: 0 };
    const windowFrac = 0.6;
    // Raw (no shift) at 60°: the nearest marker is 2 m away (z ≈ 1.93–1.95 m along the view axis), so
    // its tangent disparity is baseline / z, a fraction baseline / z / (2·tan 30°) of the window.
    let fov = 60;
    const raw = measure(frame, scene, view, fov, E, H);
    assert.ok(raw && raw.blocks > 100, 'enough blocks matched');
    // The nearest marker (2.5 m) as the measurement sees it: its NEAREST part, i.e. the exact
    // maximum of the displayed disparity over its face (vr-scene.mjs markerMaxTanDisparity: plane
    // window baseline / z; ODS + cylinder window tan(φ ± asin(b / 2ρ))), not its centre — on the
    // cylinder window the outer, lower corner reads ~8 % above the centre. The far end is the
    // backdrop straight ahead (10 / 15 m).
    // Tolerance, one-sided on purpose: disparityRange takes EXTREMES of a cluster of noisy sub-pixel
    // estimates (the 4th of ~600 backdrop blocks is ~2.5σ into the noise tail), so the measured range
    // is the true range widened OUTWARD by up to ~0.5 px of the 320 px eye (measured: near +0.17 /
    // +0.27 px, far −0.18 / −0.42 px on VR180 / VR360) — conservative for comfort. Inward, it must
    // stay within 0.15 px.
    const w60 = 2 * Math.tan(30 * D2R);
    const expectNear = markerMaxTanDisparity(scene, 0) / w60;
    const expectFar = BASELINE_M / scene.backdropM / w60;
    const px = 1 / E;
    assert.ok(raw.near >= expectNear - 0.15 * px && raw.near <= expectNear + 0.5 * px, `near ${raw.near} vs ${expectNear} (exact max over the marker)`);
    assert.ok(raw.far <= expectFar + 0.15 * px && raw.far >= expectFar - 0.5 * px, `far ${raw.far} vs ${expectFar}`);
    // The live loop (vr-projector.js measure()): fit, damped FOV step with a dead band, shift at
    // that FOV; re-measure at the new window.
    const opts = { windowFrac, front: COMFORT_FRONT * 0.8, behind: COMFORT_BEHIND * 0.8 };
    let shift = 0;
    for (let i = 0; i < 6; i++) {
      const m = measure(frame, scene, view, fov, E, H);
      const fit = fitComfort({ near: m.near, far: m.far, hfovDeg: fov, requestedFovDeg: 60, ...opts });
      const next = i === 0 ? fit.fovDeg : Math.abs(fit.fovDeg - fov) < 1.5 ? fov : fov + 0.5 * (fit.fovDeg - fov);
      shift = fitComfort({ near: m.near, far: m.far, hfovDeg: fov, requestedFovDeg: next, mode: 'hit', ...opts }).shiftFrac;
      fov = next;
    }
    assert.ok(fov > 80 && fov < 120, `fov ${fov}`);
    // What the eyes are SHOWN (with the shift), measured the same way.
    const shown = measure(frame, scene, view, fov, E, H, shift);
    const nearPct = shown.near * windowFrac * 100;
    const farPct = shown.far * windowFrac * 100;
    assert.ok(nearPct <= COMFORT_FRONT * 100 + 0.01, `front ${nearPct.toFixed(3)} %`);
    assert.ok(farPct >= -COMFORT_BEHIND * 100 - 0.01, `behind ${farPct.toFixed(3)} %`);
    assert.ok(nearPct > 0 && farPct < 0, 'the subject straddles the glass');
  });
}
