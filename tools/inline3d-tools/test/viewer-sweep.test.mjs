// The viewer sweep's verdicts (run.mjs sweepFindings): positions, and what gets flagged. The pixels
// come from a headless run; here the per-position measurements are given directly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SWEEP_MM, sweepFindings } from '../lib/check/run.mjs';

const pos = (o) => ({ contentL: 0.3, contentR: 0.3, identical: false, blankL: false, blankR: false, eyeW: 160, dLo: -2, dHi: 3, blocks: 20, ...o });

test('27 positions: x -120/0/+120, y -100/0/+170 (a laptop seen from above), z 450/600/900 mm', () => {
  assert.equal(SWEEP_MM.length, 27);
  assert.ok(SWEEP_MM.some(([x, y, z]) => x === 0 && y === 170 && z === 450));
  assert.deepEqual([...new Set(SWEEP_MM.map((p) => p[2]))], [450, 600, 900]);
});

test('a clean sweep has no findings', () => {
  assert.deepEqual(sweepFindings({ base: pos({}), positions: [{ mm: [0, 170, 450], ...pos({ dLo: -4, dHi: 5 }) }] }), []);
});

test('flat, clipped, blank and outlier positions are named', () => {
  const f = sweepFindings({
    base: pos({}),
    positions: [
      { mm: [120, 0, 600], ...pos({ identical: true, blocks: 0 }) },
      { mm: [0, 170, 450], ...pos({ contentL: 0.1 }) },
      { mm: [-120, -100, 450], ...pos({ blankR: true, contentR: 0 }) },
      { mm: [0, 0, 450], ...pos({ dLo: -30, dHi: 2 }) },
    ],
  });
  assert.equal(f.length, 4);
  assert.match(f[0].issue, /flat/);
  assert.match(f[1].issue, /left eye shows 33 %/);
  assert.match(f[2].issue, /right eye blank/);
  assert.match(f[3].issue, /disparity up to 30\.0 px/);
});

test('no base snapshot: nothing to judge', () => {
  assert.equal(sweepFindings(null), null);
  assert.equal(sweepFindings({ base: null, positions: [] }), null);
});
