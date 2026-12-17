// The call's camera ended by itself (a 3D runtime restart): call/camera-back.js finds and opens the
// same camera again, and the Call sends it. A fake device list stands in for the browser's.
import test from 'node:test';
import assert from 'node:assert/strict';

import { installCallDom, doc, FakeTrack, FakeStream } from './call-dom.mjs';

installCallDom();
globalThis.requestAnimationFrame = () => 1;
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};

const { findLostCamera, bringCameraBack } = await import('../js/call/camera-back.js');
const { addCall } = await import('../js/inline3d-call.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(5)) if (f()) return true;
  return false;
};
const CAM = { kind: 'videoinput', deviceId: 'cam3d', label: '3D Camera (DisplayXR)' };
const LENS = { kind: 'videoinput', deviceId: 'front', label: 'camera 1, facing front' };

/** navigator.mediaDevices + permissions with a device list the test edits. */
function browser(devices) {
  const on = new Set();
  const b = { devices, opened: [], tracks: [], permission: 'granted', fail: null };
  b.md = {
    addEventListener: (_, f) => on.add(f),
    removeEventListener: (_, f) => on.delete(f),
    enumerateDevices: async () => [...b.devices],
    async getUserMedia({ video }) {
      const id = video && video.deviceId && video.deviceId.exact;
      b.opened.push(id || 'default');
      const d = id ? b.devices.find((x) => x.deviceId === id) : b.devices[0];
      if (!d || b.fail) throw Object.assign(new Error('x'), { name: b.fail || 'NotFoundError' });
      const ls = new Map();
      const t = Object.assign(new FakeTrack('video'), {
        label: d.label,
        getSettings: () => ({ width: 1280, height: 480, deviceId: d.deviceId }),
        addEventListener: (e, f) => ls.set(e, f),
        removeEventListener: (e) => ls.delete(e),
        die() {
          t.readyState = 'ended';
          ls.get('ended')?.();
        },
      });
      b.tracks.push(t);
      return new FakeStream([t]);
    },
  };
  b.permissions = { query: async () => ({ state: b.permission }) };
  b.change = () => [...on].forEach((f) => f());
  b.listeners = on;
  return b;
}

test('findLostCamera: the same id, else the only one with the same label, never another camera', () => {
  assert.equal(findLostCamera([LENS, CAM], { deviceId: 'cam3d', label: 'x' }), CAM);
  const moved = { ...CAM, deviceId: 'new' };
  assert.equal(findLostCamera([LENS, moved], { deviceId: 'cam3d', label: CAM.label }), moved);
  assert.equal(findLostCamera([LENS], { deviceId: 'cam3d', label: CAM.label }), null);
  assert.equal(findLostCamera([moved, { ...moved, deviceId: 'b' }], { deviceId: 'cam3d', label: CAM.label }), null, 'two alike: no guess');
  assert.equal(findLostCamera([{ ...LENS, label: '' }], { deviceId: 'cam3d', label: '' }), null);
});

/** bringCameraBack over a fake browser, short times. */
function search(b, over = {}) {
  const r = { back: [], gone: [], hidden: false };
  r.stop = bringCameraBack({
    lost: { deviceId: CAM.deviceId, label: CAM.label }, mediaDevices: b.md, permissions: b.permissions, hidden: () => r.hidden,
    open: async (id) => ({ id, stream: await b.md.getUserMedia({ video: { deviceId: { exact: id } } }), closed: 0, close() { this.closed++; } }),
    onBack: (c) => r.back.push(c), onGiveUp: (why) => r.gone.push(why), windowMs: 100, stepMs: 20, firstMs: 5, ...over,
  });
  return r;
}

test('bringCameraBack: a devicechange is looked at at once; then it stops listening', async () => {
  const b = browser([LENS]);
  const r = search(b, { windowMs: 60000, stepMs: 30000 });
  await sleep(30);
  assert.deepEqual(b.opened, [], 'the front lens is left alone');
  b.devices = [LENS, CAM];
  b.change();
  assert.ok(await until(() => r.back.length));
  assert.deepEqual(b.opened, ['cam3d']);
  assert.equal(b.listeners.size, 0);
});

test('bringCameraBack: gives up after the window; a busy camera is tried again meanwhile', async () => {
  const b = browser([CAM]);
  b.fail = 'NotReadableError';
  const r = search(b);
  assert.ok(await until(() => r.gone.length));
  assert.deepEqual(r.gone, ['timeout']);
  assert.ok(b.opened.length > 2);
  assert.equal(b.listeners.size, 0);
});

test('bringCameraBack: the time a slow try takes counts', async () => {
  const b = browser([CAM]);
  let n = 0;
  const r = search(b, { open: async () => (n++, await sleep(60), Promise.reject(Object.assign(new Error('x'), { code: 'camera-busy' }))) });
  assert.ok(await until(() => r.gone.length));
  assert.equal(n, 2, 'two tries of 60 ms fill a window of 100 ms');
});

test('bringCameraBack: a hidden page neither tries nor runs out of time', async () => {
  const b = browser([CAM]);
  const r = search(b, { windowMs: 60 });
  r.hidden = true;
  await sleep(200);
  b.change();
  await sleep(20);
  assert.deepEqual([b.opened, r.gone], [[], []]);
  r.hidden = false;
  assert.ok(await until(() => r.back.length));
});

test('bringCameraBack: no prompt without a granted permission', async () => {
  for (const state of ['prompt', 'denied']) {
    const b = browser([CAM]);
    b.permission = state;
    const r = search(b);
    assert.ok(await until(() => r.gone.length));
    assert.deepEqual([r.gone, b.opened], [['permission'], []]);
  }
  const b = browser([CAM]);
  b.permissions = { query: async () => { throw new TypeError('camera is not a permission name'); } };
  const r = search(b);
  assert.ok(await until(() => r.gone.length));
  assert.deepEqual([r.gone, b.opened], [['permission'], []]);
});

test('bringCameraBack: stopped during an open = the camera is closed, nobody is told', async () => {
  const b = browser([CAM]);
  let cam = null;
  let release;
  const r = search(b, { open: () => new Promise((res) => (release = () => res((cam = { closed: 0, close() { this.closed++; } })))) });
  assert.ok(await until(() => release));
  r.stop();
  release();
  await sleep(10);
  assert.deepEqual([cam.closed, r.back, r.gone], [1, [], []]);
});

/** A real Call on a fake browser. */
async function withCall(devices, opts, fn) {
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const b = browser(devices);
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: b.md, permissions: b.permissions, userAgent: '' } });
  const el = doc.createElement('div');
  el.clientWidth = 800;
  el.clientHeight = 600;
  doc.body.appendChild(el);
  const signaling = { join: async (_, h) => ({ id: h.id, peers: [], send() {}, leave() {} }) };
  const call = await addCall({ supported: false }, el, { camera: 'cam3d', audio: false, autoJoin: true, room: 'R'.repeat(22), signaling, ...opts });
  const states = [];
  const errors = [];
  call.on('camera', (e) => states.push(e.state));
  call.on('error', (e) => errors.push(e.code));
  try {
    await fn({ b, call, states, errors });
  } finally {
    call.leave();
    if (was) Object.defineProperty(globalThis, 'navigator', was);
  }
}

test('call: a camera that ends by itself is opened again and sent', async () => {
  await withCall([LENS, CAM], {}, async ({ b, call, states, errors }) => {
    assert.equal(call.camera, 'ok');
    const first = b.tracks.at(-1);
    b.devices = [LENS]; // the runtime is gone
    first.die();
    assert.deepEqual([states, errors, call.camera], [['reopening'], ['no-camera'], 'none']);
    const n = b.opened.length;
    b.change();
    await sleep(20);
    assert.equal(b.opened.length, n, 'no other camera is opened');
    await assert.rejects(call.retryCamera(), 'too early');
    b.devices = [LENS, CAM];
    b.change();
    assert.ok(await until(() => states.includes('back')), 'a failed manual retry does not end the search');
    assert.equal(call.camera, 'ok');
    const now = call.localStream.getVideoTracks()[0];
    assert.equal(now, b.tracks.at(-1));
    assert.notEqual(now, first);
    assert.equal(now.readyState, 'live');
  });
});

test('call: a camera that keeps ending is left after a few times', async () => {
  await withCall([CAM], {}, async ({ b, states }) => {
    for (let i = 1; i <= 3; i++) {
      b.tracks.at(-1).die();
      b.change();
      assert.ok(await until(() => states.filter((s) => s === 'back').length === i));
    }
    b.tracks.at(-1).die();
    assert.equal(states.at(-1), 'lost');
    assert.equal(b.listeners.size, 0);
  });
});

test('call: turned off, turned off while looking, a page-owned camera, leave: not opened again', async () => {
  await withCall([CAM], {}, async ({ b, call, states }) => {
    call.setCameraOff(true);
    b.tracks.at(-1).die();
    assert.deepEqual([states, b.listeners.size], [['lost'], 0]);
  });
  await withCall([CAM], {}, async ({ b, call, states }) => {
    b.tracks.at(-1).die();
    call.setCameraOff(true);
    assert.deepEqual([states, b.listeners.size], [['reopening', 'lost'], 0]);
  });
  await withCall([CAM], {}, async ({ b, call, states }) => {
    const mine = await b.md.getUserMedia({ video: { deviceId: { exact: 'cam3d' } } });
    await call.setCamera(mine, { format: 'mono' });
    b.tracks.at(-1).die();
    assert.deepEqual([states, b.listeners.size], [['lost'], 0]);
  });
  await withCall([CAM], {}, async ({ b, call, states }) => {
    b.tracks.at(-1).die();
    call.leave();
    assert.deepEqual([states, b.listeners.size], [['reopening'], 0]);
  });
});
