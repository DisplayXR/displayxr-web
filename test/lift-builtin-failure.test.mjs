// The built-in (tools/lift-builtin/entry.js) when the converter cannot start: with a reason the lift
// and its chip stay and say why; without one there is no converter and a lift that never saw READY is
// removed, as before. lift() is replaced by a fake handle factory.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const tick = () => new Promise((r) => setTimeout(r, 0));

function fakeVideo() {
  return {
    tagName: 'VIDEO', paused: false, ended: false, readyState: 4, duration: 600, mediaKeys: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }),
    getAttribute: () => null, setAttribute() {}, removeAttribute() {}, hasAttribute: () => false,
  };
}

/** A handle as lift() makes it: it starts from the caps and records every push. */
function fakeHandle(caps) {
  const ls = [];
  const h = {
    liftState: caps.liftState,
    state: 'live',
    pushes: [],
    setLiftState(s, reason) {
      h.liftState = s;
      h.pushes.push([s, reason || '']);
    },
    on(type, cb) {
      if (type === 'statechange') ls.push(cb);
    },
    remove() {
      h.state = 'disposed';
      for (const cb of ls) cb({ state: 'disposed' });
    },
  };
  return h;
}

const prev = { fetch: globalThis.fetch, document: globalThis.document, cfg: globalThis.__dxrLiftConfig, warn: console.warn };
const warns = [];
const handles = [];
let duringSetup = null; // runs while lift() is being set up
globalThis.fetch = async () => ({ ok: true, status: 204, json: async () => ({}) });
globalThis.document = {
  defaultView: { innerWidth: 1280, innerHeight: 720 },
  querySelectorAll: (sel) => (sel === 'video' ? [video] : []),
  elementsFromPoint: () => [],
};
globalThis.__dxrLiftConfig = {
  workers: 'main-thread',
  lift: async (el, o) => {
    const h = fakeHandle(o.native);
    handles.push(h);
    if (duringSetup) duringSetup();
    return h;
  },
};
console.warn = (m) => warns.push(String(m));
let video = fakeVideo();
await import('../tools/lift-builtin/entry.js');
const L = globalThis.__dxrLift;
test.after(() => {
  globalThis.fetch = prev.fetch;
  globalThis.document = prev.document;
  globalThis.__dxrLiftConfig = prev.cfg;
  console.warn = prev.warn;
});

const WAIT = { native: true, liftState: 'waiting' };
const live = () => L.status().lifts.length;
async function start(hint = WAIT) {
  duringSetup = null;
  L.cancelAll();
  video = fakeVideo();
  const r = await L.convertMain('video', hint);
  assert.equal(r.action, 'lifted');
  await tick();
  return handles.at(-1);
}

test('unavailable WITHOUT a reason: a lift that never saw READY is removed (unchanged)', async () => {
  for (const args of [['unavailable'], ['unavailable', ''], ['unavailable', undefined]]) {
    await start();
    L.setLiftState('waiting');
    assert.equal(live(), 1);
    L.setLiftState(...args);
    assert.equal(live(), 0);
  }
  await start({ native: true, liftState: 'ready' });
  L.setLiftState('unavailable');
  assert.equal(live(), 1, 'one that had been READY stays');
});

test('unavailable WITH a reason: the lift stays, before and after READY, and the reason reaches the handle', async () => {
  for (const reason of ['download', 'failed', 'timeout']) {
    let h = await start();
    L.setLiftState('unavailable', reason);
    assert.equal(live(), 1);
    assert.deepEqual(h.pushes.at(-1), ['unavailable', reason]);
    assert.equal(L.status().liftReason, reason);
    h = await start({ native: true, liftState: 'ready' });
    L.setLiftState('unavailable', reason);
    assert.equal(live(), 1);
    assert.deepEqual(h.pushes.at(-1), ['unavailable', reason]);
  }
});

test('a later waiting or ready goes to the same lift, with no reason left over', async () => {
  const h = await start();
  L.setLiftState('unavailable', 'download');
  L.setLiftState('waiting', 'download'); // a reason only means something with unavailable
  assert.deepEqual(h.pushes.at(-1), ['waiting', '']);
  L.setLiftState('unavailable', 'timeout');
  L.setLiftState('ready');
  assert.deepEqual(h.pushes.at(-1), ['ready', '']);
  assert.equal(L.status().liftReason, null);
  assert.equal(live(), 1);
});

test('Exit, then Convert again: the old unavailable is not put over the new attempt', async () => {
  const h = await start();
  L.setLiftState('unavailable', 'download');
  h.remove(); // the chip's Exit
  assert.equal(live(), 0);
  const again = await start();
  assert.equal(again.liftState, 'waiting');
  assert.deepEqual(again.pushes, []);
});

test('a failure that arrives while the lift is being set up is applied to it', async () => {
  L.setLiftState('waiting');
  L.cancelAll();
  video = fakeVideo();
  duringSetup = () => L.setLiftState('unavailable', 'failed');
  await L.convertMain('video', WAIT);
  duringSetup = null;
  assert.deepEqual(handles.at(-1).pushes, [['unavailable', 'failed']]);
  assert.equal(live(), 1);
});

test('one console line per failure, not one per repeated push', async () => {
  await start();
  L.setLiftState('waiting');
  const n = warns.length;
  L.setLiftState('unavailable', 'download');
  L.setLiftState('unavailable', 'download');
  assert.equal(warns.length, n + 1);
});
