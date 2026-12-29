// autoQuality — the search, on simulated devices (no GPU, no clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageQuality, tileRange, qualityOf, resolveAutoQuality, MIN_SPLATS, START_SPLATS } from '../js/inline3d-auto-quality.js';

const FULL = 1179648;
const memory = () => {
  const m = new Map();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};

/** A device: `ms({count, scale})` per frame, driving a page with one tile (or `tiles` ranges). */
function device(ms, o = {}) {
  const log = [];
  const ranges = o.tiles || [{ count: FULL, ...o.range }];
  const page = createPageQuality({ store: o.store ?? null, wall: o.wall ?? (() => 1e12), key: 'p' });
  const tiles = ranges.map((range, i) => ({
    range: () => range,
    apply(q) {
      this.q = q;
      log.push({ i, ...q });
    },
  }));
  for (const t of tiles) page.add(t);
  let t = 1000;
  const drawn = tiles.map(() => 0);
  const run = (seconds, f = ms, busy = false) => {
    const end = t + seconds * 1000;
    while (t < end) {
      const seen = tiles.map((tile, i) => {
        const want = tile.q.count ?? 1;
        drawn[i] += (want - drawn[i]) * (o.stream ?? 1);
        if (Math.abs(want - drawn[i]) < 10) drawn[i] = want;
        return { count: drawn[i], scale: tile.q.scale };
      });
      t += f(...seen);
      tiles.forEach((tile, i) => page.frame(tile, t + i * 0.3, Math.round(drawn[i]), busy));
    }
  };
  return { page, tiles, log, run, gap: (x) => (t += x), q: () => tiles[0].q, state: () => page.report(tiles[0]).state };
}
const free = (cost, hz = 60) => Math.max(1000 / hz, cost);
const vsync = (cost, hz = 60) => Math.ceil(cost / (1000 / hz) - 1e-9) * (1000 / hz);
const mesh = { count: 0 };

test('a fast device ends at the full scene, and its buffer never changes on the way', () => {
  const d = device(() => free(4));
  d.run(60);
  assert.equal(d.state(), 'settled');
  assert.deepEqual([d.q().count, d.q().scale], [FULL, 1]);
  assert.equal(d.log[0].count, START_SPLATS);
  assert.ok(d.log.every((q) => q.scale === 1));
  const n = d.log.length;
  d.run(600);
  assert.equal(d.log.length, n);
});

test('a fast device with a mesh: nothing changes at all', () => {
  const d = device(() => free(4), { range: mesh });
  d.run(120);
  assert.equal(d.log.length, 1);
  assert.deepEqual([d.q().count, d.q().scale], [null, 1]);
});

// 27 fps at 1.18M, 51 at 600k; 0.6 of the resolution about a third faster.
const tablet = ({ count, scale }) => 2.5 + count * 29.2e-6 * (0.45 + 0.55 * scale * scale);
for (const [name, clock] of [['free-running', free], ['vsync', vsync]]) {
  test(`the measured tablet (${name}): smooth, settled, and not at the floor`, () => {
    const d = device((q) => clock(tablet(q)));
    d.run(90);
    assert.equal(d.state(), 'settled');
    assert.ok(tablet(d.q()) <= 1000 / 55, JSON.stringify(d.q()));
    assert.ok(d.q().count > 300000 && d.q().scale > 0.5 && d.q().scale < 1, JSON.stringify(d.q()));
    const n = d.log.length;
    d.run(100);
    assert.equal(d.log.length, n, 'no swinging');
  });
}

for (const hz of [24, 29.85, 48, 50]) {
  for (const [name, range] of [['splats', {}], ['a mesh', mesh]]) {
    test(`frames arrive at ${hz} whatever is drawn, ${name}: the detail comes back`, () => {
      const d = device(() => 1000 / hz, { range });
      d.run(120);
      assert.equal(d.state(), 'settled');
      assert.equal(d.q().scale, 1);
      assert.equal(d.q().count, range === mesh ? null : FULL);
      assert.ok(d.log.some((q) => q.reason === 'not-the-limit') || hz > 55);
      const n = d.log.length;
      d.run(600);
      assert.equal(d.log.length, n, 'and it does not try again on a timer');
    });
  }
}

test('a busy page whose rate wanders by 12 %: the detail comes back once and stays', () => {
  let i = 0;
  const d = device(() => 53 + 6 * Math.sin(i++ / 37)); // windows differ, as measured on a real page
  d.run(300);
  assert.equal(d.log.filter((q) => q.reason === 'not-the-limit').length, 1);
  assert.deepEqual([d.q().count, d.q().scale, d.state()], [FULL, 1, 'settled']);
});

for (const fits of [0.85, 0.7, 0.55, 0.5]) {
  test(`vsync mesh that fits at scale ${fits}: never judged "not the limit"`, () => {
    const d = device(({ scale }) => vsync(16.6 * (scale / fits) ** 2), { range: mesh });
    d.run(120);
    assert.ok(!d.log.some((q) => q.reason === 'not-the-limit'), JSON.stringify(d.log.map((q) => [q.scale, q.reason])));
    assert.ok(d.q().scale <= fits && d.q().scale >= fits - 0.1 - 1e-9, String(d.q().scale));
  });
}

test('too slow for everything: the floor, not below, and no swinging there', () => {
  const d = device(({ count, scale }) => 20 + count * 200e-6 * scale);
  d.run(300);
  assert.deepEqual([d.q().count, d.q().scale], [MIN_SPLATS, 0.5]);
  assert.ok(d.log.every((q) => q.scale >= 0.5 && q.count >= MIN_SPLATS));
  const n = d.log.length;
  d.run(300);
  assert.equal(d.log.length, n);
});

test('slower later (heat): down, and back up only after a long calm', () => {
  const d = device((q) => free(tablet(q)));
  d.run(90);
  const cool = d.q().count;
  d.run(60, (q) => free(tablet(q) * 1.8));
  const hot = d.q().count;
  assert.ok(hot < cool);
  d.run(60);
  assert.ok(d.q().count <= hot * 1.3);
  d.run(1500);
  assert.ok(d.q().count > hot);
});

test('a failed trial goes back and waits longer each time', () => {
  const d = device((q) => free(tablet(q)));
  d.run(3600);
  const trials = d.log.filter((q) => q.reason === 'trial').length;
  assert.ok(trials >= 2 && trials <= 7, String(trials));
  assert.equal(d.log.filter((q) => q.reason === 'trial-failed').length, trials);
});

test('it waits while levels stream in, and does not measure a reveal', () => {
  const d = device(() => free(4), { stream: 0.01 });
  d.run(3);
  assert.equal(d.log.length, 1);
  const e = device(() => free(4));
  e.run(20, () => 60, true);
  assert.equal(e.log.length, 1);
  e.run(60);
  assert.equal(e.q().count, FULL);
});

test('a pause is not a slow frame', () => {
  const d = device(() => free(4));
  d.run(60);
  for (let i = 0; i < 20; i++) {
    d.gap(5000);
    d.run(1);
  }
  assert.equal(d.q().count, FULL);
});

test('several tiles: one clock, one load, each its own numbers', () => {
  const d = device((a, b) => free(tablet(a) + 10 * b.scale ** 2), { tiles: [{ count: FULL }, { count: 0, scale: 0.75 }] });
  d.run(120);
  const [a, b] = d.tiles.map((t) => t.q);
  assert.ok(a.count < FULL && b.scale < 0.75 && b.scale >= 0.5);
  assert.equal(d.state(), 'settled');
  d.page.remove(d.tiles[0]); // the clock goes: the other tile takes over
  d.run(60, () => free(4));
  assert.equal(d.tiles[1].q.scale, 0.75);
});

test('remembered for a day, then forgotten', () => {
  const store = memory();
  let clock = 1e12;
  const slow = (q) => free(tablet(q));
  const a = device(slow, { store, wall: () => clock });
  a.run(90);
  const b = device(slow, { store, wall: () => clock });
  assert.equal(b.log[0].reason, 'restored');
  assert.ok(Math.abs(b.q().count - a.q().count) < 0.02 * FULL);
  b.run(30);
  assert.equal(b.log.length, 1);
  clock += 25 * 3600 * 1000;
  assert.equal(device(slow, { store, wall: () => clock }).log[0].reason, 'start');
  store.setItem([...store.m.keys()][0], '{broken');
  assert.equal(device(slow, { store, wall: () => clock }).log[0].reason, 'start');
});

test('what the page fixed stays fixed; the recommended scale is the ceiling', () => {
  const r = tileRange({ count: FULL, scale: 0.6, scaleFixed: true });
  for (const load of [1, 0.5, 0.13]) assert.equal(qualityOf(r, load, true).scale, 0.6);
  const s = tileRange({ count: FULL, scale: 0.75 });
  assert.equal(qualityOf(s, 1, true).scale, 0.75);
  assert.equal(qualityOf(s, s.min, true).scale, 0.5);
  assert.equal(qualityOf(tileRange({ count: 0, scale: 0.4 }), 0.1, true).scale, 0.4, 'recommended below the floor');
});

test('the option', () => {
  assert.equal(resolveAutoQuality(undefined), null);
  assert.equal(resolveAutoQuality(false), null);
  assert.deepEqual(resolveAutoQuality(true), { floor: 0.5, maxSplats: null, method: 'resize', remember: true, onChange: null });
  for (const bad of [1, 'on', { floor: 0.1 }, { floor: '1' }, { maxSplats: 0 }, { method: 'x' }, { onChange: 3 }]) assert.throws(() => resolveAutoQuality(bad), TypeError);
});
