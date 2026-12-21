// @displayxr/inline3d/commands: the plain-English command bar (js/inline3d-commands.js).
// The parser is pure, so most of this is a table of sentences and what they must mean. The bar is
// driven through handle.run() with no DOM (the module is inert without a document, but run() still
// works) against a recording pose target, so what is asserted is what a viewer would be told.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCommand,
  normalizeCommand,
  splitCommands,
  matchPage,
  installCommandBar,
  COMMAND_VIEWS,
} from '../js/inline3d-commands.js';

test('normalizeCommand strips politeness, case and trailing punctuation', () => {
  assert.equal(normalizeCommand('  Please, Rotate it LEFT!  '), 'rotate it left');
  assert.equal(normalizeCommand('Can you zoom in please?'), 'zoom in');
  assert.equal(normalizeCommand("OK let's spin"), 'spin');
});

test('splitCommands splits on then / and then / ; / newlines', () => {
  assert.deepEqual(splitCommands('rotate left then zoom in; top view\nreset'), ['rotate left', 'zoom in', 'top view', 'reset']);
  assert.deepEqual(splitCommands('rotate left and then spin'), ['rotate left', 'spin']);
});

test('rotate: left / right are yaw, up / down are pitch, in the SDK viewer convention', () => {
  // Ry(+yaw) swings the near face right; Rx(+pitch) swings it down (js/inline3d-viewer.js).
  assert.deepEqual(parseCommand('rotate left 45'), { kind: 'rotate', yaw: -45, pitch: 0, roll: 0 });
  assert.deepEqual(parseCommand('turn it right'), { kind: 'rotate', yaw: 30, pitch: 0, roll: 0 });
  assert.deepEqual(parseCommand('tilt up'), { kind: 'rotate', yaw: 0, pitch: -20, roll: 0 });
  assert.deepEqual(parseCommand('rotate down ninety'), { kind: 'rotate', yaw: 0, pitch: 90, roll: 0 });
  assert.deepEqual(parseCommand('rotate left a little'), { kind: 'rotate', yaw: -15, pitch: 0, roll: 0 });
  assert.deepEqual(parseCommand('turn it around'), { kind: 'rotate', yaw: 180, pitch: 0, roll: 0 });
  assert.deepEqual(parseCommand('flip it upside down'), { kind: 'rotate', yaw: 0, pitch: 180, roll: 0 });
  assert.deepEqual(parseCommand('roll clockwise 10'), { kind: 'rotate', yaw: 0, pitch: 0, roll: -10 });
  assert.deepEqual(parseCommand('rotate a quarter turn right'), { kind: 'rotate', yaw: 90, pitch: 0, roll: 0 });
});

test('zoom: default step, a lot, percent and multiples', () => {
  assert.equal(parseCommand('zoom in').factor, 1.4);
  assert.ok(Math.abs(parseCommand('zoom in a lot').factor - 1.96) < 1e-9);
  assert.ok(Math.abs(parseCommand('zoom out 50%').factor - 1 / 1.5) < 1e-9);
  assert.equal(parseCommand('zoom in 2x').factor, 2);
  assert.equal(parseCommand('closer').kind, 'zoom');
  assert.ok(parseCommand('farther').factor < 1);
});

test('views: named sides, including the spoken forms', () => {
  for (const [s, v] of [['back view', 'back'], ['show me the top', 'top'], ['look from the left', 'left'], ['front', 'front'],
    ['bottom view', 'bottom'], ['view from behind', 'back'], ['side view', 'right']]) {
    assert.deepEqual(parseCommand(s), { kind: 'view', name: v }, s);
  }
  assert.equal(COMMAND_VIEWS.left.yaw, 90); // the subject's left side faces the viewer
  assert.equal(COMMAND_VIEWS.top.pitch, 90);
});

test('spin / stop / reset', () => {
  assert.deepEqual(parseCommand('spin'), { kind: 'spin', on: true, speed: 20 });
  assert.deepEqual(parseCommand('spin slowly to the left'), { kind: 'spin', on: true, speed: -8 });
  assert.deepEqual(parseCommand('stop spinning'), { kind: 'spin', on: false });
  assert.deepEqual(parseCommand('stop'), { kind: 'spin', on: false });
  assert.deepEqual(parseCommand('reset'), { kind: 'reset' });
  assert.equal(parseCommand('spin left 45').kind, 'rotate'); // a number makes it a turn, not a turntable
});

test('navigation and scrolling', () => {
  assert.deepEqual(parseCommand('go back'), { kind: 'nav', action: 'back' });
  assert.deepEqual(parseCommand('reload'), { kind: 'nav', action: 'reload' });
  assert.deepEqual(parseCommand('next demo'), { kind: 'nav', action: 'next' });
  assert.deepEqual(parseCommand('open the next demo'), { kind: 'nav', action: 'next' });
  assert.deepEqual(parseCommand('previous sample'), { kind: 'nav', action: 'previous' });
  assert.deepEqual(parseCommand('open the splat demo'), { kind: 'nav', action: 'open', page: 'splat' });
  assert.deepEqual(parseCommand('take me to the earth sample'), { kind: 'nav', action: 'open', page: 'earth' });
  assert.deepEqual(parseCommand('go home'), { kind: 'nav', action: 'home' });
  assert.deepEqual(parseCommand('scroll down'), { kind: 'scroll', to: 'down' });
  assert.deepEqual(parseCommand('scroll to the top'), { kind: 'scroll', to: 'top' });
  assert.deepEqual(parseCommand('page up'), { kind: 'scroll', to: 'up' });
  assert.equal(parseCommand('back view').kind, 'view'); // not "go back"
  assert.equal(parseCommand('show me the back').kind, 'view'); // not "open <back>"
});

test('misc and unknown', () => {
  assert.deepEqual(parseCommand('fullscreen'), { kind: 'fullscreen' });
  assert.deepEqual(parseCommand('help'), { kind: 'help' });
  assert.equal(parseCommand('blorp the flarg'), null);
  assert.equal(parseCommand(''), null);
});

test('matchPage prefers the named page', () => {
  const pages = [
    { name: 'hello-cube', href: 'samples/hello-cube/' },
    { name: 'Splat', href: 'samples/splat/', words: 'gaussian butterfly' },
    { name: 'Earth', href: 'samples/earth/', words: 'globe planet world' },
  ];
  const best = (q) => pages.map((p) => [p.name, matchPage(q, p)]).sort((a, b) => b[1] - a[1])[0][0];
  assert.equal(best('the globe'), 'Earth');
  assert.equal(best('hello cube'), 'hello-cube');
  assert.equal(best('gaussian splat sample'), 'Splat');
  assert.equal(matchPage('nothing here', pages[0]), 0);
});

/** A pose target that records what it is told, like SceneViewer's surface. */
function recorder() {
  const calls = [];
  const pose = { yaw: 0, pitch: 0, zoom: 1, roll: 0 };
  return {
    calls,
    pose,
    nudgePose(d) {
      calls.push(['nudge', d]);
      pose.yaw += d.yaw || 0;
      pose.pitch += d.pitch || 0;
      pose.roll += d.roll || 0;
      if (d.zoom) pose.zoom *= d.zoom;
    },
    setPose(p) { calls.push(['set', p]); Object.assign(pose, p); },
    resetPose() { calls.push(['reset']); Object.assign(pose, { yaw: 0, pitch: 0, zoom: 1, roll: 0 }); },
    getPose() { return { ...pose }; },
  };
}

test('the bar drives a pose target: rotate, zoom, view (eased, the short way), reset', async () => {
  const tg = recorder();
  const bar = installCommandBar({ target: tg });
  assert.equal(bar.element, null); // no document: inert, but run() works
  let r = await bar.run('rotate left 45 then zoom in');
  assert.equal(r.ok, true);
  assert.equal(tg.pose.yaw, -45);
  assert.equal(tg.pose.zoom, 1.4);
  tg.pose.yaw = 170;
  r = await bar.run('back view');
  assert.equal(r.message, 'back view');
  assert.equal(tg.calls.at(-1)[0], 'nudge');
  assert.equal(tg.pose.yaw, 180); // +10, not -350
  await bar.run('reset');
  assert.deepEqual(tg.pose, { yaw: 0, pitch: 0, zoom: 1, roll: 0 });
  bar.remove();
});

test('page commands run first, and a failure stops a chain', async () => {
  const tg = recorder();
  const seen = [];
  const bar = installCommandBar({
    target: () => tg,
    commands: [{ match: /^fly to (.+)$/, run: (t, m) => { seen.push(m[1]); return `flying to ${m[1]}`; } }],
  });
  const r = await bar.run('Fly to Paris, please');
  assert.deepEqual(r, { ok: true, message: 'flying to paris' });
  assert.deepEqual(seen, ['paris']);
  const bad = await bar.run('blorp then rotate left');
  assert.equal(bad.ok, false);
  assert.match(bad.message, /Didn't understand/);
  assert.equal(tg.calls.length, 0); // the chain stopped at the failure
});

test('no target: 3D commands say why instead of throwing', async () => {
  const bar = installCommandBar({});
  const r = await bar.run('rotate left');
  assert.equal(r.ok, false);
  assert.match(r.message, /no 3D object/);
  const late = installCommandBar({ target: () => null });
  assert.match((await late.run('zoom in')).message, /not ready/);
});

test('pages: open / next / previous / home go through opts.navigate', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { href: 'https://x.test/samples/splat/' }, configurable: true, writable: true });
  try {
    const went = [];
    const pages = [
      { name: 'hello-cube', href: '/samples/hello-cube/' },
      { name: 'Splat', href: '/samples/splat/' },
      { name: 'Earth', href: '/samples/earth/', words: 'globe' },
    ];
    const bar = installCommandBar({ pages, navigate: (u) => went.push(u) });
    await bar.run('next demo');
    await bar.run('previous demo');
    await bar.run('open the globe');
    await bar.run('home');
    assert.deepEqual(went, [
      'https://x.test/samples/earth/',
      'https://x.test/samples/hello-cube/',
      'https://x.test/samples/earth/',
      'https://x.test/samples/hello-cube/',
    ]);
    const miss = await bar.run('open the moon base');
    assert.equal(miss.ok, false);
    assert.match(miss.message, /No page called/);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'location', saved);
    else delete globalThis.location;
  }
});

test('navigation: false turns off back / scroll', async () => {
  const bar = installCommandBar({ navigation: false });
  assert.equal((await bar.run('scroll down')).ok, false);
});

test('a page command returning false passes the command on to the built-ins', async () => {
  const tg = recorder();
  const bar = installCommandBar({
    target: tg,
    commands: [{ match: /^show me (.+)$/, run: (t, m) => (m[1] === 'paris' ? 'flying to paris' : false) }],
  });
  assert.equal((await bar.run('show me paris')).message, 'flying to paris');
  const r = await bar.run('show me the back');
  assert.deepEqual(r, { ok: true, message: 'back view' });
  assert.equal(Math.abs(tg.pose.yaw), 180); // ±180 is the same back view
});
