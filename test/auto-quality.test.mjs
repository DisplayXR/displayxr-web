// autoQuality — the search, on simulated devices (no GPU, no clock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPageQuality, createAutoQuality, tileRange, qualityOf, resolveAutoQuality, } from '../js/inline3d-auto-quality.js';

const FULL = 1179648;
const LEVELS = [FULL, 412877, 294912];
const memory = () => {
  const m = new Map();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};

/** A device: `ms({count, scale})` per frame, driving a page with one tile (or `tiles` ranges). */
function device(ms, o = {}) {
  const log = [];
  const ranges = o.tiles || [{ levels: LEVELS, ...o.range }];
  const page = createPageQuality({ store: o.store ?? null, wall: o.wall ?? (() => 1e12), key: 'p' });
  const tiles = ranges.map((range, i) => ({
    range: () => range,
    target: o.target, first: o.first,
    pace(ms) {
      this.ms = o.pace === false ? 0 : ms;
    },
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
      t += Math.max(f(...seen), tiles[0].ms || 0);
      tiles.forEach((tile, i) => page.frame(tile, t + i * 0.3, Math.round(drawn[i]), busy));
    }
  };
  return { page, tiles, log, run, gap: (x) => (t += x), q: () => tiles[0].q, state: () => page.report(tiles[0]).state };
}
const free = (cost, hz = 60) => Math.max(1000 / hz, cost);
const vsync = (cost, hz = 60) => Math.ceil(cost / (1000 / hz) - 1e-9) * (1000 / hz);
const mesh = { levels: [] };

test('a fast device ends at the full scene, and its buffer never changes on the way', () => {
  const d = device(() => free(4));
  d.run(60);
  assert.equal(d.state(), 'settled');
  assert.deepEqual([d.q().count, d.q().scale], [FULL, 1]);
  assert.equal(d.log[0].count, 294912);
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
  assert.deepEqual([d.q().count, d.q().scale], [294912, 0.5]);
  assert.ok(d.log.every((q) => q.scale >= 0.5));
  const n = d.log.length;
  d.run(300);
  assert.equal(d.log.length, n);
});

test('slower later (heat): down, and back up only after a long calm', () => {
  const d = device((q) => free(tablet(q)));
  d.run(90);
  const cool = tablet(d.q());
  d.run(60, (q) => free(tablet(q) * 1.8));
  const hot = tablet(d.q());
  assert.ok(hot < cool);
  d.run(60);
  assert.ok(tablet(d.q()) <= hot * 1.3);
  d.run(1500);
  assert.ok(tablet(d.q()) > hot);
});

test('a failed trial goes back and waits longer each time', () => {
  const d = device(({ scale }) => free(27 * scale ** 2), { range: mesh });
  d.run(3600);
  const trials = d.log.filter((q) => q.reason === 'trial').length;
  assert.ok(trials >= 2 && trials <= 7, String(trials));
  assert.ok(d.log.filter((q) => q.reason === 'trial-failed').length >= trials - 1);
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

test('settled on the first small level: slow soon after the whole scene arrives', () => {
  let n = 147456;
  const log = [];
  let t = 0;
  const c = createAutoQuality({ min: 0.25, apply: (load, split, reason) => log.push({ t, load, reason }) });
  const run = (s) => { for (const end = t + s * 1000; t < end;) c.frame((t += free(2.5 + n * 29.2e-6 * c.load)), n); };
  run(6);
  assert.equal(c.state, 'settled');
  n = FULL;
  run(2);
  assert.equal(log.at(-1).reason, 'slower');
});

test('more splats come one scene level at a time', () => {
  const d = device(() => 5);
  d.run(20);
  assert.deepEqual(d.log.map((x) => x.count), [294912, 412877, FULL]);
});

// 37 fps at the lowest setting, 15 with everything, as a slow tablet did.
const weak = ({ count, scale }) => 27 * (count / 294912) ** 0.55 * (scale / 0.5) ** 0.35;
for (const [name, clock] of [['free-running', free], ['vsync', vsync]]) {
  test(`too slow for 60 (${name}): target 'auto' takes a steady 30 and a better picture`, () => {
    const plain = device((q) => clock(weak(q)));
    plain.run(60);
    assert.deepEqual([plain.q().scale, plain.q().count], [0.5, 294912]);
    const store = memory();
    const d = device((q) => clock(weak(q)), { target: 'auto', store });
    d.run(25);
    const r = d.page.report(d.tiles[0]);
    assert.equal(r.target, 30);
    assert.ok(Math.abs(d.tiles[0].ms - 33.3) < 0.1);
    assert.equal(r.state, 'settled');
    assert.ok(d.q().scale > 0.5, JSON.stringify(d.log));
    assert.ok(clock(weak(d.q())) <= 1000 / 29.5, JSON.stringify(d.log));
    const n = d.log.length;
    d.run(90);
    assert.ok(d.log.length <= n + 2, JSON.stringify(d.log));
    assert.equal(d.page.report(d.tiles[0]).target, 30);
    const again = device((q) => clock(weak(q)), { target: 'auto', store });
    again.run(20);
    assert.equal(again.log.length, 1);
    assert.equal(again.log[0].reason, 'restored');
    assert.equal(again.page.report(again.tiles[0]).target, 30);
  });
}

test("target 'auto' stays at 60 where the lowest setting is about smooth, and where it changes nothing", () => {
  const near = device((q) => free(weak(q) * 0.72), { target: 'auto' }); // 51 fps at the lowest
  near.run(60);
  assert.equal(near.page.report(near.tiles[0]).target, 60);
  assert.deepEqual([near.q().scale, near.q().count], [0.5, 294912]);
  const fixed = device(() => 40, { target: 'auto' });
  fixed.run(60);
  assert.equal(fixed.q().scale, 1);
  assert.equal(fixed.q().count, FULL);
});

test("target 'auto' under 30 at the lowest: it stays there and says so", () => {
  const d = device((q) => free(weak(q) * 1.6), { target: 'auto' });
  d.run(60);
  assert.deepEqual([d.q().scale, d.q().count, d.state()], [0.5, 294912, 'limit']);
});

// A rate that nothing here can change, met at a bad moment.
for (const [name, ms, restarts] of [['a restart in the middle of lowering', () => 33.5, [3.5]], ['many restarts', () => 33.5, [3, 6, 9, 12, 15]], ['a slow spell at the start', (t) => (t < 2 ? 70 : 33.5), []]]) {
  test(`a fixed 30 fps and ${name}: the detail comes back`, () => {
    let t = 0;
    let held = null;
    const c = createAutoQuality({ min: 0.25, apply() {}, onHeld: (x) => (held = x) });
    const todo = [...restarts];
    while (t < 120) {
      t += ms(t) / 1000;
      if (t >= todo[0]) {
        todo.shift();
        c.restart();
      }
      c.frame(1e4 + t * 1000);
    }
    assert.equal(c.load, 1);
    assert.equal(held.load, 1);
  });
}

test('a page that is only now and then slow for another reason does not pump', () => {
  let t = 0;
  let changes = 0;
  const c = createAutoQuality({ min: 0.25, apply: () => changes++ });
  while (t < 600000) c.frame(1e4 + (t += t % 12000 < 3000 ? 16.67 : 33.5));
  assert.ok(changes < 15, String(changes));
  assert.equal(c.load, 1);
});

test('at a paced 30 the full scene is not tried when it cannot fit, and is taken when it can', () => {
  // 38 fps unpaced at 414k and 0.75, as measured on a tablet
  const at = (k) => ({ count, scale }) => k * 26.3 * (count / 412877) ** 0.7 * (scale / 0.75) ** 0.35;
  const d = device((q) => free(at(1)(q)), { target: 30, range: { scale: 0.75 } });
  d.run(400);
  assert.ok(d.log.every((q) => q.count !== FULL), JSON.stringify(d.log));
  assert.deepEqual([d.q().count, d.q().scale], [412877, 0.75]);
  assert.ok(Math.abs(d.tiles[0].ms - 33.3) < 0.1, 'paced again after the look');
  const fast = device((q) => free(at(0.4)(q)), { target: 30, range: { scale: 0.75 } });
  fast.run(60);
  assert.equal(fast.q().count, FULL);
});

test('a scene level that was too much is not tried again', () => {
  const d = device(({ count }) => free(count === FULL ? 30 : 12), {});
  d.run(3000);
  assert.equal(d.log.filter((q) => q.count === FULL).length, 1, JSON.stringify(d.log));
});

// A slower tablet, measured at three states: 37.6, 19.6 and 15.7 frames a second.
const slowTablet = ({ count, scale }) => 18.5 + 27.6e-6 * count + ((scale * scale - 0.25) * 32.6 * count) / 1179648;
test('first: splats: more of the scene before more pixels', () => {
  const a = device((q) => free(slowTablet(q)), { target: 30, range: { scale: 0.8 } });
  a.run(120);
  const b = device((q) => free(slowTablet(q)), { target: 30, first: 'splats', range: { scale: 0.8 } });
  b.run(120);
  assert.deepEqual([b.q().count, b.q().scale], [412877, 0.5], JSON.stringify(b.log));
  assert.ok(a.q().count <= b.q().count && a.q().scale >= b.q().scale, JSON.stringify(a.log));
  assert.ok(b.log.every((q) => q.count !== FULL), 'the full scene does not fit');
  const c = device((q) => free(slowTablet(q) * 0.5), { target: 25, first: 'splats', range: { scale: 0.8 } });
  c.run(300);
  assert.equal(c.q().count, FULL);
  assert.ok(c.q().scale > 0.5);
});

test('target 30: a device that could do 60 with less keeps more', () => {
  const d = device((q) => free(tablet(q)), { target: 30 });
  d.run(60);
  assert.ok(d.q().count === 412877 || d.q().count === FULL, JSON.stringify(d.log));
  assert.ok(tablet(d.q()) <= 1000 / 28.8);
});

test('from the floor: the scale first, then the count', () => {
  const r = tileRange({ levels: LEVELS });
  let p = qualityOf(r, r.min, 'scale');
  assert.deepEqual([p.scale, p.count], [0.5, 294912]);
  for (let l = r.min; l < 1; l *= 1.02) {
    const q = qualityOf(r, l, 'scale');
    assert.ok(q.scale >= p.scale && q.count >= p.count);
    if (q.scale < 1) assert.equal(q.count, 294912);
    p = q;
  }
  assert.deepEqual(Object.values(qualityOf(r, 1, 'scale')), [1, FULL]);
});

// 1 s of scrolling every 6 s; `extra` ms a frame on top while it scrolls.
function scroller(cost, extra) {
  const log = [];
  let t = 0;
  const c = createAutoQuality({ min: 0.25, apply: (load, split, reason) => log.push({ t: t / 1000, load, reason }) });
  const run = (s, scroll = true) => {
    for (const end = t + s * 1000; t < end;) {
      const on = scroll && t % 6000 < 1000;
      c.frame((t += free(cost * c.load + (on ? extra(c.load) : 0))), 1, on);
    }
  };
  return { c, log, run };
}

test('smooth at rest, slow in a scroll: it lowers, and stays down after the scroll', () => {
  const { c, log, run } = scroller(14, (load) => 12 * load);
  run(40);
  assert.equal(log[1].reason, 'scroll');
  assert.ok(log[1].t < 8, String(log[1].t));
  assert.ok(26 * c.load < 1000 / 48, String(c.load));
  const n = log.length;
  run(120);
  assert.equal(log.length, n);
  run(3600, false); // nobody scrolls for an hour
  assert.ok(26 * c.load < 26 * 0.9, 'never back to the load that was slow in a scroll');
  assert.ok(log.length < n + 8);
});

test('a scroll that is slow for another reason: the detail comes back, for good', () => {
  const { c, log, run } = scroller(2, () => 36);
  run(200);
  assert.equal(c.load, 1);
  const n = log.length;
  run(600);
  assert.equal(log.length, n);
});

// The tablet's own numbers, and a finger: scroll frames are uneven, and so are some just after one.
const np = (count, scale) => 1000 / (57 / ((count / 294912) ** 0.38 * (scale / 0.5) ** 0.84));
test('finger scrolling: no wrong verdict that the lowest setting did not help', () => {
  for (let seed = 1; seed <= 40; seed++) {
    let r = seed * 7919;
    const rnd = () => (r = (r * 48271) % 2147483647) / 2147483647;
    const store = memory();
    const log = [];
    let busy = false;
    const page = createPageQuality({ store, key: 'p', wall: () => 1e12, scrolling: () => busy });
    const tile = { range: () => ({ levels: LEVELS, scale: 0.8 }), apply: (q) => log.push({ t, ...q }) };
    let t = 0;
    page.add(tile);
    let until = 3000;
    let after = 0;
    while (t < 180000) {
      if (t >= until) {
        busy = !busy;
        until = t + (busy ? 300 + 1500 * rnd() : 500 + 4000 * rnd());
        if (!busy) after = t + 2500 * rnd();
      }
      const q = log.at(-1);
      let ms = free(np(q.count, q.scale));
      if (!busy && t < after) ms = Math.max(ms, 25 * (0.7 + 0.6 * rnd())); // the page's own work, just after a scroll
      page.frame(tile, (t += ms), q.count);
    }
    assert.ok(!log.some((q) => q.reason === 'not-the-limit'), `${seed}: ${JSON.stringify(log.map((q) => [Math.round(q.t / 100) / 10, q.scale, q.count, q.reason]))}`);
    assert.ok(log.length <= 14, `${seed}: ${log.length} changes`);
  }
});

test('a page that never stops scrolling is measured too', () => {
  let t = 0;
  const c = createAutoQuality({ min: 0.25, apply() {} });
  while (t < 20000) c.frame((t += free(40 * c.load)), 1, true);
  assert.ok(40 * c.load <= 1000 / 48, String(c.load));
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
  const d = device((a, b) => free(tablet(a) + 10 * b.scale ** 2), { tiles: [{ levels: LEVELS }, { scale: 0.75 }] });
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
  const r = tileRange({ levels: LEVELS, scale: 0.6, scaleFixed: true });
  for (const load of [1, 0.5, 0.13]) assert.equal(qualityOf(r, load, true).scale, 0.6);
  const s = tileRange({ levels: LEVELS, scale: 0.75 });
  assert.equal(qualityOf(s, 1, true).scale, 0.75);
  assert.equal(qualityOf(s, s.min, true).scale, 0.5);
  assert.equal(qualityOf(tileRange({ scale: 0.4 }), 0.1, true).scale, 0.4, 'recommended below the floor');
});

test('the option', () => {
  assert.equal(resolveAutoQuality(undefined), null);
  assert.equal(resolveAutoQuality(false), null);
  assert.deepEqual(resolveAutoQuality(true), { floor: 0.5, count: false, maxSplats: null, method: 'resize', target: 60, first: 'scale', pace: true, remember: true, onChange: null });
  for (const bad of [1, 'on', { floor: 0.1 }, { floor: '1' }, { maxSplats: 0 }, { count: 1 }, { method: 'x' }, { target: 45 }, { first: 'x' }, { onChange: 3 }]) assert.throws(() => resolveAutoQuality(bad), TypeError);
});

test('far too slow: near its end within about two seconds, in one step', () => {
  for (const range of [{}, mesh]) {
    const d = device(({ count, scale }) => 5 + (range === mesh ? 90 * scale ** 2 : count * 200e-6 * scale), { range });
    d.run(2.6);
    assert.equal(d.log.length, 2, JSON.stringify(d.log));
    assert.ok(d.q().scale <= 0.55, String(d.q().scale));
  }
});

// The cases shared with the C++ controller (displayxr-common, tests/auto_render_scale; the loop is in
// its README). Only the scale moves here, so `load` is the pixel share.
/** One tile whose frame costs `fixed + pixels * scale²` refreshes, `ramp(t)` times the pixels while it starts. */
function starting(fixed, pixels, ramp, clock, seconds = 200) {
  const range = tileRange({});
  let t = 0;
  const log = [];
  const scaleNow = () => qualityOf(range, c.load, c.split).scale;
  const c = createAutoQuality({ min: range.min, apply: (l, s, reason) => log.push({ t: t / 1000, reason }) });
  c.frame(1e4);
  while (t < seconds * 1000) {
    t += clock((1000 / 60) * (fixed + pixels * ramp(t / 1000) * scaleNow() ** 2));
    c.frame(1e4 + t);
  }
  return { scale: scaleNow(), fps: c.fps, log };
}
const ramp = (k, s) => (t) => (t < s ? k - ((k - 1) * t) / s : 1);

test('slow at every scale while the page starts: it still ends smooth, for any mix of costs', () => {
  for (const [k, s] of [[2.5, 12], [3, 25]]) for (const clock of [free, vsync]) {
    for (let fixed = 0; fixed <= 0.9; fixed += 0.1) for (let pixels = 0.2; pixels <= 3.8; pixels += 0.3) {
      if (fixed + pixels * 0.25 > 0.98) continue;
      const r = starting(fixed, pixels, ramp(k, s), clock);
      assert.ok(r.fps > 55.8, `${k}x over ${s} s, ${fixed.toFixed(1)} + ${pixels.toFixed(1)}: ${r.fps} at ${r.scale}`);
    }
  }
  assert.ok(starting(0.6, 1.52, ramp(2.5, 12), vsync).fps > 59);
  assert.ok(starting(0.8, 0.72, () => 1, free).fps > 55.8);
});

test('the same rate whatever is drawn: checked once more after the start, for a moment, and then never again', () => {
  const { scale, log } = starting(2.01, 0, () => 1, free, 900);
  assert.equal(scale, 1);
  assert.equal(log.filter((x) => x.reason === 'not-the-limit').length, 2);
  const [down, back] = log.slice(-2);
  assert.ok(down.t > 30 && down.t < 35 && back.t - down.t < 2, JSON.stringify(log));
});

test('a slideshow: heavy scenes hardly miss, and light ones after them get the full picture back', () => {
  const range = tileRange({});
  let t = 0;
  let slow = 0;
  const c = createAutoQuality({ min: range.min, apply() {} });
  const play = (pixels, seconds) => {
    c.restart();
    c.restart(); // the limits of the new scene arrive before its first frame
    for (const end = t + seconds * 1000; t < end; ) {
      const ms = Math.max(1000 / 60, (1000 / 60) * pixels * qualityOf(range, c.load, c.split).scale ** 2);
      if (ms > 18) slow += ms;
      t += ms;
      c.frame(1e4 + t);
    }
  };
  c.frame(1e4);
  for (let i = 0; i < 30; i++) play(1.53, 10);
  assert.ok(slow / t < 0.1, `slow ${(slow / t).toFixed(2)} of the time`);
  for (let i = 0; i < 12; i++) play(0.4, 10);
  assert.equal(qualityOf(range, c.load, c.split).scale, 1);
  play(1.53, 60);
  play(0.4, 8);
  assert.equal(qualityOf(range, c.load, c.split).scale, 1, 'after a longer scene: at once');
});

test('too slow at any scale, with an uneven frame rate: it comes to rest, whatever the mix of costs', () => {
  for (const target of [60, 30, 'auto']) for (const whole of [false, true]) for (const [fixed, pixels] of [[42.9, 32.6], [30, 38], [40, 62], [45, 38], [20, 62], [25, 44], [45, 8], [30, 8]]) for (const noise of [0.03, 0.08]) {
    let seed = 7919 + fixed;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let t = 0;
    let scale = 1;
    let late = 0;
    const page = createPageQuality({ store: { getItem: () => null, setItem() {} }, key: 'p', wall: () => 1e12, scrolling: () => false });
    const tile = { target, range: () => ({ levels: [], scale: 0.8 }), apply: (q) => { scale = q.scale; if (t > 120000) late++; } };
    page.add(tile);
    while (t < 600000) {
      const ms = (fixed + pixels * scale * scale) * (1 + noise * (2 * random() - 1));
      page.frame(tile, (t += whole ? Math.ceil(ms / (1000 / 60)) * (1000 / 60) : ms), 1);
    }
    assert.ok(late <= 8, `${late} changes in 8 minutes: target ${target}, ${fixed} + ${pixels} ms, noise ${noise}, ${whole ? 'whole refreshes' : 'free'}`);
  }
});

/** One tile, all splats: `ms(t, scale)` per frame, at most 60 a second. */
function scaleOnly(ms, { target = 60, seconds = 200, store = memory(), scale: top = 1 } = {}) {
  let t = 0;
  const log = [];
  const page = createPageQuality({ store, key: 'p', wall: () => 1e12, scrolling: () => false });
  const tile = { target, range: () => ({ levels: [], scale: top }), apply: (q) => log.push({ t: t / 1000, scale: q.scale, reason: q.reason }) };
  page.add(tile);
  while (t < seconds * 1000) page.frame(tile, (t += Math.max(1000 / 60, ms(t / 1000, log.at(-1).scale))), 1);
  return log;
}

test('a fast computer that was busy while the page loaded is back at the full picture soon', () => {
  const fast = (s) => 3 + 4 * s * s;
  const busy = (s) => 8 + 30 * s * s;
  for (const until of [5, 10, 20]) {
    const log = scaleOnly((t, s) => (t < until ? busy(s) : fast(s)));
    assert.ok(Math.min(...log.map((x) => x.scale)) < 0.7);
    assert.ok(log.at(-1).scale === 1 && log.at(-1).t < 50, JSON.stringify(log));
  }
  // Busy for longer, and remembered: the next visit does not wait two minutes.
  const store = memory();
  scaleOnly((t, s) => busy(s), { store });
  const next = scaleOnly((t, s) => fast(s), { store });
  assert.equal(next[0].reason, 'restored');
  assert.ok(next[0].scale < 0.7 && next.at(-1).scale === 1 && next.at(-1).t < 75, JSON.stringify(next));
});

test('target 30 on a tablet that warms up: one small step down instead of a rest at 28', () => {
  const at = (t, s) => (21.5 + 27.5 * s * s) * (1 + 0.07 * Math.min(1, t / 120));
  const log = scaleOnly(at, { target: 30, scale: 0.75, seconds: 600 });
  const end = log.at(-1).scale;
  assert.ok(end > 0.5 && 1000 / at(600, end) > 28.8, `${(1000 / at(600, end)).toFixed(1)} at ${end}`);
  const late = log.filter((x) => x.t > 30);
  assert.ok(late.length <= 6, JSON.stringify(late));
  for (let i = 1; i < log.length; i++) if (log[i].t > 30) assert.ok(Math.abs(log[i].scale - log[i - 1].scale) < 0.11, JSON.stringify(log));
});

test('too slow at any scale: remembered within half a minute, and the next visit starts there and stays quiet', () => {
  const store = memory();
  const slow = (t, s) => 20 + 37.6 * s * s;
  scaleOnly(slow, { scale: 0.75, seconds: 32, store });
  const next = scaleOnly(slow, { scale: 0.75, seconds: 110, store });
  assert.deepEqual(next.map((x) => [x.scale, x.reason]), [[0.5, 'restored']]);
  // And when the device has become fast, it is not held down.
  const fast = scaleOnly((t, s) => 3 + 4 * s * s, { scale: 0.75, store });
  assert.ok(fast.at(-1).scale === 0.75 && fast.at(-1).t < 75, JSON.stringify(fast));
});

const shared = JSON.parse(readFileSync(new URL('./fixtures/auto-render-scale-cases.json', import.meta.url), 'utf8'));
const DIFFERENT = {
  'gets slower later (heat), then recovers': 'at t = 130 it is trying one step up (0.8), and goes back to 0.75 at 133',
  'the same panel, when 120 Hz is wanted': 'this controller aims at 60',
  'slow for 12 s after a load: lowered, soon back at 1, and nothing of it remembered': 'it waits at 0.95 and is back at 1 with the extra look 30 s after the load',
  'slower after a load: the first raise comes too early, and it is still back at 1 soon': 'the same',
  'not pixel-bound: nothing low is remembered': 'it remembers the full picture, which is right here',
  'raises that fail, then a lighter scene without a reset: the larger raise step comes back': 'at t = 100 it is at 0.95, one step from 1',
  '33.5 ms whatever is drawn, without judging: the lowest scale, and it stays there': 'it looks up again now and then where native\'s default stays at the lowest scale',
  'mostly fixed cost, without judging: the lowest scale, and it stays there': 'it looks up again now and then where native\'s default stays at the lowest scale',
  'too slow in whole refreshes, with a reset every 10.5 s: never sent up to 1': 'it looks up again now and then where native\'s default stays at the lowest scale',
  'too slow at any scale: 5 periods': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'too slow at any scale: 12 periods': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'too slow at any scale: the lowest state is remembered after 30 s there': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'too slow at any scale, with an extra step: the lowest state is the one with it': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'too slow at any scale after a load: the 30 s start when the load is over': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'too slow at any scale after a load: the 30 s start when the load is over and it is confirmed': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'too slow at any scale after a load that counts for 60 s: confirmed sooner, but nothing of that time counts': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'one re-test does not confirm the lowest state, two that agree do': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'confirmed where a climb ended, then a much heavier scene: the lowest state has to be confirmed too': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'confirmed at the lowest state, then a lighter scene that misses a window now and then': 'it remembers the lowest scale after 10 s there, once one step up did not pay',
  'mostly fixed cost: small gains, step after step: the scale goes back up as far as the budget allows': 'it goes to the floor first and looks up again from there, at other times and with other steps',
  'mostly fixed cost, at rest where the climb ended, then a little slower: accepted': 'it goes to the floor first and looks up again from there, at other times and with other steps',
  'mostly fixed cost: from 0.5 to 1 the interval grows by 20 % in small steps, and most of the way is not worth it': 'it goes to the floor first and looks up again from there, at other times and with other steps',
  'mostly fixed cost: from 0.5 to 1 the interval grows by 45 % in small steps, and most of the way is not worth it': 'it goes to the floor first and looks up again from there, at other times and with other steps',
  'mostly fixed cost, then 43 ms whatever is drawn: what was spent does not keep the scale down': 'it goes to the floor first and looks up again from there, at other times and with other steps',
  'mostly fixed cost, and a reset: the way up has its whole budget again': 'it goes to the floor first and looks up again from there, at other times and with other steps',
  'mostly fixed cost, then everything costs twice as much: the way up has its whole budget again': 'it goes to the floor first and looks up again from there, at other times and with other steps',
  'judged: 33.5 ms whatever is drawn, then pixel-bound content that is a little faster than that': 'it tests an accepted rate again only once, after the start',
  'judged: lowering is tried again while misses are accepted, ever more rarely': 'it tests an accepted rate again only once, after the start',
  'judged: no climb in the 30 s after a load, and then it goes up': 'it judges during the load too, and checks that once more (own tests above)',
  'fits at 0.7 with part of the cost fixed, vsync, buffered, after a load that starts 2.5 x as heavy': 'it looks one step up at the moment of the check, and goes back',
  'fits at 0.9 with part of the cost fixed, vsync, buffered, after a load that starts 2.5 x as heavy': 'it looks one step up at the moment of the check, and goes back',
  'a limit that comes and goes: 8 s on time, 4 s at 33.5 ms, 50 times': 'one change more than allowed',
  '33.5 ms whatever is drawn, and 60 ms for 1.5 s in every 7 s: the re-tests still find the way back to 1': 'other waits before it looks up or goes down again',
  'confirmed at the lowest state, then 33.5 ms whatever is drawn, without a reset: back at 1, and no longer held': 'other waits before it looks up or goes down again',
  'a limit that came back five times, 65 s on time, and then pixel-bound content': 'other waits before it looks up or goes down again',
  'on time at 1, then a much heavier scene with a reset every 40 s: 1 does not stay the state to remember': 'only its latest state counts as held, from the first change on',
  'on time at 1, and 12 s of a heavier scene: 1 stays the state to remember': 'the same, and it waits 120 s before it looks up',
  'on time at 1, then 3 s of a heavier scene, a reset, and the same again: the time below 1 adds up': 'it is held for 30 s after loading, not from t = 0',
  'long after a load the usual wait applies': 'two slow windows before it lowers again: 0.75 at 64.7 s instead of by 63 s',
};
const usable = (c) => !DIFFERENT[c.name] && !c.config?.startScale && !(c.events || []).some((e) => e.restore || e.allowExtraStep !== undefined || e.frames?.periodMs === 0)
  && !(c.config?.extraStep && c.device.extraSaves);

function runShared(c) {
  const dev = { periodMs: 1000 / 60, fixed: 0, pixels: 1, vsync: 'buffered', pacing: 1, jitter: 0, ...c.device };
  const range = tileRange({ floor: c.config?.floor ?? 0.5 });
  let clock = 0;
  let debt = 0;
  let boosted = 0;
  let pausedTo = -1;
  let loadedAt = -Infinity;
  let kept = 1; // the scale that would be remembered
  let held = false;
  const keptSeen = [];
  let scale = 1;
  const changes = [];
  // doubtMs 0: without the one extra look 30 s after loading, which only this controller has (its own tests are above).
  const ctl = createAutoQuality({ min: range.min, doubtMs: 0, apply(load, split, reason) {
    const s = qualityOf(range, load, split).scale;
    if (s !== scale) changes.push({ t: clock, s, reason });
    scale = s;
    held = false;
  }, onHeld({ load, split }) {
    kept = qualityOf(range, load, split).scale;
    held = true;
  } });
  const frame = (ms) => {
    clock += ms / 1000;
    if (clock < pausedTo) ctl.pause();
    else ctl.frame(1e4 + clock * 1000);
  };
  const todo = (c.events || []).flatMap((e) => Array.from({ length: e.times ?? 1 }, (_, k) => ({ ...e, t: e.t + k * (e.everyS ?? 0) }))).sort((a, b) => a.t - b.t);
  const end = Math.max(...c.checks.map((k) => k.t ?? k.to));
  const seen = [[0, 1]];
  ctl.frame(1e4);
  while (clock < end) {
    while (todo.length && todo[0].t <= clock) {
      const e = todo.shift();
      if (e.device) Object.assign(dev, e.device);
      if (e.pause) pausedTo = clock + e.pause.forS;
      if (e.load) loadedAt = clock;
      if (e.reset || e.load) {
        ctl.restart();
        held = false;
      }
      for (let i = 0; i < (e.frames?.count ?? 0); i++) {
        if (e.frames.pauseS) pausedTo = clock + e.frames.pauseS;
        frame(e.frames.intervalMs);
        seen.push([clock, scale]);
      }
    }
    const ramp = dev.ramp ? 1 + dev.ramp.extra * Math.max(0, 1 - (clock - loadedAt) / dev.ramp.forS) : 1;
    let cost = dev.fixed + dev.pixels * scale * scale * (loadedAt < 0 ? 1 : ramp);
    const high = dev.boost && scale > dev.boost.above;
    if (high && boosted < dev.boost.forS) cost = dev.boost.cost;
    let n = Math.max(1, cost - 1e-6);
    if (dev.vsync === 'buffered') {
      debt += n;
      n = Math.floor(debt + 1e-9);
      debt -= n;
    } else if (dev.vsync === 'whole') n = Math.ceil(n);
    n *= dev.pacing + dev.jitter * Math.sin(clock * 1.7);
    frame(n * dev.periodMs);
    boosted = high ? boosted + (n * dev.periodMs) / 1000 : 0;
    seen.push([clock, scale]);
    keptSeen.push([clock, kept, held, n]);
  }
  const bad = [];
  const inside = (v, [a, b]) => v >= a - 1e-4 && v <= b + 1e-4;
  for (const k of c.checks) {
    const during = changes.filter((x) => x.t >= k.from && x.t <= k.to);
    if (k.t !== undefined && k.scale) {
      const s = seen.findLast(([t]) => t <= k.t)[1];
      if (!inside(s, k.scale)) bad.push(`t=${k.t}: ${s}, not in ${k.scale}`);
    }
    if (k.remembered) {
      const at = k.t !== undefined ? [keptSeen.findLast(([t]) => t <= k.t)] : keptSeen.filter(([t]) => t >= k.from && t <= k.to);
      const out = at.find(([, s, h]) => !inside(s, k.remembered.scale) || (k.remembered.held ?? h) !== h);
      if (out) bad.push(`remembered ${out}, not ${JSON.stringify(k.remembered)}`);
    }
    if (k.missing) {
      // The fixture's README: blocks of at least 6 frames and 30 periods, missing when the mean is over 1.12 periods.
      let all = 0, missed = 0, periods = 0, frames = 0;
      for (const [t, , , p] of keptSeen) {
        if (t < k.from || t > k.to) continue;
        periods += p;
        if (++frames < 6 || periods < 30) continue;
        all += periods;
        if (periods > 1.12 * frames) missed += periods;
        periods = frames = 0;
      }
      if (!inside(all ? missed / all : 0, k.missing)) bad.push(`${k.from}-${k.to}: missing ${(missed / all).toFixed(3)} of the time, not ${k.missing}`);
    }
    if (k.from !== undefined) {
      if (k.changes && !inside(during.length, k.changes)) bad.push(`${k.from}-${k.to}: ${during.length} changes, not ${k.changes}`);
      const out = k.scale && seen.find(([t, s]) => t >= k.from && t <= k.to && !inside(s, k.scale));
      if (out) bad.push(`${k.from}-${k.to}: ${out}, not in ${k.scale}`);
      if (k.reasons?.NotPixelBound?.[1] === 0 && during.some((x) => x.reason === 'not-the-limit')) bad.push('judged not the limit');
    }
    if (k.t !== undefined && k.reason === 'NotPixelBound' && !changes.some((x) => x.t <= k.t && x.reason === 'not-the-limit')) bad.push(`t=${k.t}: not judged`);
  }
  return bad.length ? [...bad, changes.slice(0, 14).map((x) => `${x.t.toFixed(1)}:${x.s} ${x.reason}`).join(' | ')] : [];
}
for (const c of shared.cases.filter(usable)) test(`shared: ${c.name}`, () => assert.deepEqual(runShared(c), []));
