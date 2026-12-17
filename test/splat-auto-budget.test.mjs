// perf: { splatBudget: 'auto' } — the search, on simulated devices (no GPU, no clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoBudget, AUTO_BUDGET } from '../js/inline3d-splat-auto-budget.js';
import { playcanvasPerfSettings, tileSplatBudget, STREAMED_SPLAT_BUDGET } from '../js/inline3d-splat-perf.js';

/** A device: `ms(splats)` per frame. Runs `seconds` of frames; returns every budget applied. */
function device(ms, opts = {}) {
  const applied = [];
  const full = opts.full ?? 1179648;
  let t = 1000;
  let drawn = 0;
  const ab = createAutoBudget({ max: full, apply: (b) => applied.push(b), ...opts.auto });
  const run = (seconds, f = ms) => {
    const end = t + seconds * 1000;
    while (t < end) {
      const want = Math.min(full, ab.budget);
      drawn += (want - drawn) * (opts.stream ?? 1); // levels stream in over some frames
      if (Math.abs(want - drawn) < 10) drawn = want;
      t += f(drawn);
      ab.frame(t, Math.round(drawn));
    }
  };
  return { ab, applied, run, gap: (ms_) => (t += ms_) };
}
const vsync = (cost, hz = 60) => Math.max(1000 / hz, cost);
// The measured tablet: 27 fps at 1.18M, 51 at 600k, 60 at 272k.
const tablet = (n) => vsync(2.5 + n * 29.2e-6);

test('a fast device ends at the full scene and stays there', () => {
  const d = device(() => vsync(4));
  d.run(60);
  assert.equal(d.ab.state, 'settled');
  assert.equal(d.ab.budget, 1179648);
  const n = d.applied.length;
  d.run(120);
  assert.equal(d.applied.length, n);
});

const rate = (ms, n) => 1000 / ms(n);
const holds = AUTO_BUDGET.smooth * AUTO_BUDGET.aim;

test('the measured tablet: the highest smooth count between the steps, without swinging', () => {
  const d = device(tablet);
  d.run(90);
  assert.equal(d.ab.state, 'settled');
  assert.ok(rate(tablet, d.ab.budget) >= holds, String(d.ab.budget));
  assert.ok(rate(tablet, d.ab.budget * AUTO_BUDGET.close * 1.01) < holds, `more was possible: ${d.ab.budget}`);
  const n = d.applied.length;
  d.run(300);
  assert.equal(d.applied.length, n);
});

test('a heavier page on the same tablet goes below the start value', () => {
  const heavy = (n) => vsync(4 + n * 60e-6);
  const d = device(heavy);
  d.run(90);
  assert.equal(d.ab.state, 'settled');
  assert.ok(d.ab.budget < AUTO_BUDGET.start);
  assert.ok(rate(heavy, d.ab.budget) >= holds);
});

for (const hz of [24, 30, 48, 50]) {
  test(`frames arrive at ${hz} whatever is drawn: no detail is given up for it`, () => {
    const d = device(() => 1000 / hz);
    d.run(120);
    assert.equal(d.ab.state, 'settled');
    assert.equal(d.ab.budget, 1179648);
    assert.ok(Math.abs(d.ab.aim - hz) < 1);
  });
}

test('a 120 Hz display does not pay with detail for frames above 60', () => {
  const ms = (n) => vsync(n > 400000 ? 14 : 5, 120);
  const d = device(ms);
  d.run(60);
  assert.equal(d.ab.budget, 1179648);
});

test('a device too slow for everything ends at the floor, not below', () => {
  const d = device((n) => 20 + n * 200e-6);
  d.run(120);
  assert.equal(d.ab.budget, AUTO_BUDGET.min);
  assert.ok(Math.min(...d.applied) >= AUTO_BUDGET.min);
  assert.equal(d.ab.state, 'settled');
});

test('it waits while levels stream in', () => {
  const d = device(() => vsync(4), { stream: 0.01 });
  d.run(3);
  assert.deepEqual(d.applied, [AUTO_BUDGET.start]);
  d.run(120);
  assert.equal(d.ab.budget, 1179648);
});

test('slower later (heat): one step down at a time, never up again', () => {
  const d = device(tablet);
  d.run(60);
  const settled = d.ab.budget;
  d.run(30, (n) => tablet(n) * 1.7);
  assert.ok(d.ab.budget < settled);
  const hot = d.ab.budget;
  d.run(120);
  assert.equal(d.ab.budget, hot);
});

test('a pause is not a slow frame', () => {
  const d = device(() => vsync(4));
  d.run(60);
  for (let i = 0; i < 20; i++) {
    d.gap(5000);
    d.run(1);
  }
  assert.equal(d.ab.budget, 1179648);
  assert.equal(d.ab.state, 'settled');
});

test('restart (a resized canvas) searches again from the current count', () => {
  const d = device((n) => vsync(n > 700000 ? 40 : 10));
  d.run(60);
  assert.ok(d.ab.budget < 700000);
  d.ab.restart();
  assert.equal(d.ab.state, 'measuring');
  d.run(60, () => vsync(5));
  assert.equal(d.ab.budget, 1179648);
});

test('a small scene never asks for more than it has', () => {
  const d = device(() => vsync(4), { full: 100000 });
  d.run(30);
  assert.ok(Math.max(...d.applied) <= 100000);
});

test("the option: 'auto'; a number is unchanged; perf:false stays off", () => {
  const a = playcanvasPerfSettings({ splatBudget: 'auto', lodUnderfillLimit: 3 });
  assert.deepEqual(a.autoBudget, { max: null });
  assert.equal(a.settings.splatBudget, undefined);
  assert.equal(a.settings.lodUnderfillLimit, 3);
  assert.equal(tileSplatBudget(a, 'streamed'), STREAMED_SPLAT_BUDGET);
  assert.equal(tileSplatBudget(a, 'flat'), undefined);
  assert.deepEqual(playcanvasPerfSettings({ splatBudget: 'auto', splatBudgetMax: 9e5 }).autoBudget, { max: 900000 });
  for (const p of [undefined, false, 'balanced', { splatBudget: 5e5 }]) assert.equal(playcanvasPerfSettings(p).autoBudget, null);
  assert.equal(tileSplatBudget(playcanvasPerfSettings({ splatBudget: 5e5 }), 'streamed'), 500000);
});
