// The `depth` check's verdict (no browser): comfort limits, "entirely behind/in front", and the
// display-rig front-share floor (about a third in front is the target; WARN under 10%).
//   node --test tools/inline3d-tools/test/depth-placement.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depthPlacement, shibataZoneMm, DEPTH_FRONT_SHARE_FLOOR, DEPTH_SPLIT_MIN_SPAN_MM } from '../lib/check/analyze.mjs';

const zone = shibataZoneMm(0.65);
const spread = (lo, hi, n = 40) => Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));

test('constants', () => {
  assert.equal(DEPTH_FRONT_SHARE_FLOOR, 0.1);
  assert.equal(DEPTH_SPLIT_MIN_SPAN_MM, 1.0);
});

test('a subject a third in front, two thirds behind: PASS', () => {
  const r = depthPlacement(spread(-1, 2), zone, 'display');
  assert.equal(r.status, 'pass', r.summary);
  assert.ok(r.details.frontShare > 0.25 && r.details.frontShare < 0.4, String(r.details.frontShare));
});

test('display rig, glass grazing the front of the subject (under 10% in front): WARN, never FAIL', () => {
  const r = depthPlacement(spread(-0.1, 4), zone, 'display');
  assert.equal(r.status, 'warn', r.summary);
  assert.match(r.summary, /% of the subject's depth is in front of the glass/);
  assert.match(r.summary, /about a third in front and two thirds behind/);
});

test('the same disparities on a camera-rig world: no front-share finding', () => {
  assert.equal(depthPlacement(spread(-0.1, 4), zone, 'camera').status, 'pass');
});

test('a near-flat scene (span under the floor) is never judged on its split', () => {
  assert.equal(depthPlacement(spread(-0.02, 0.8), zone, 'display').status, 'pass');
});

test('mostly in front (hello-robot, -1.4 … +0.6 mm) is not flagged by the floor', () => {
  assert.equal(depthPlacement(spread(-1.4, 0.6), zone, 'display').status, 'pass');
});

test('entirely behind keeps its own (single) finding, with the rig-specific hint', () => {
  const r = depthPlacement(spread(3, 6), zone, 'display');
  assert.equal(r.status, 'warn');
  assert.match(r.summary, /sits entirely behind the glass/);
  assert.doesNotMatch(r.summary, /% of the subject's depth/);
  assert.match(r.summary, /a world on a camera rig: convergence at the centre of interest/);
});

test('comfort limits still WARN', () => {
  assert.match(depthPlacement(spread(-zone.frontMm - 3, 1), zone).summary, /pops out/);
  assert.match(depthPlacement(spread(-1, zone.behindMm + 3), zone).summary, /recedes/);
});
