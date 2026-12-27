// A camera or microphone that is slow to open, or never opens, must not keep anyone out of a call:
// addCall() goes on after OPEN_WAIT_MS of GRANTED time and adds the late device when it arrives.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installCallDom, doc, channels, FakeTrack, FakeStream } from './call-dom.mjs';

installCallDom();
globalThis.requestAnimationFrame = () => 1;
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
const { addCall } = await import('../js/inline3d-call.js');
const { OPEN_WAIT_MS } = await import('../js/call/open-wait.js');

const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
const track = (kind) => Object.assign(new FakeTrack(kind), { getSettings: () => (kind === 'video' ? { width: 1280, height: 720, deviceId: 'cam' } : {}) });

/** Fake devices whose opens the test settles by hand; permission states it can change. */
function devices({ camera = 'granted', microphone = 'granted' } = {}) {
  const status = (state) => ({ state, cbs: new Set(), addEventListener(_t, cb) { this.cbs.add(cb); }, removeEventListener(_t, cb) { this.cbs.delete(cb); }, set(v) { this.state = v; for (const cb of [...this.cbs]) cb(); } });
  const d = { perm: { camera: status(camera), microphone: status(microphone) }, video: [], audio: [] };
  const nav = {
    permissions: { query: async ({ name }) => d.perm[name] },
    mediaDevices: {
      enumerateDevices: async () => [{ kind: 'videoinput', label: 'Webcam', deviceId: 'cam' }],
      getUserMedia: (c) => new Promise((resolve, reject) => {
        const kind = c.video ? 'video' : 'audio';
        const t = track(kind);
        d[kind].push({ t, arrive: () => resolve(new FakeStream([t])), fail: (name) => reject(Object.assign(new Error(name), { name })) });
      }),
    },
  };
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  return d;
}

function start(extra = {}) {
  const host = doc.body.appendChild(doc.createElement('div'));
  const signaling = { async join(_room, hooks) { return { id: hooks.id, peers: ['~~~~~~~~~~~'], send() {}, leave() {} }; } };
  const s = { call: null, events: [], signaling };
  s.done = addCall(null, host, { signaling, room: 'R'.repeat(22), ui: false, autoJoin: false, audio: false, selfView: false, camera: 'mono', sendConvergence: false, ...extra }).then((call) => {
    s.call = call;
    for (const t of ['camera', 'mic', 'error']) call.on(t, (e) => s.events.push([t, e.state || e.code]));
  });
  return s;
}
const live = (t) => t.readyState !== 'ended' && !t.stopped;

test('a camera that never opens: the call goes on after the limit, and join works', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  devices();
  const s = start();
  await flush();
  t.mock.timers.tick(OPEN_WAIT_MS - 1);
  await flush();
  assert.equal(s.call, null, 'still inside the limit');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(s.call?.state, 'lobby');
  assert.equal(s.call.camera, 'pending');
  await s.call.join();
  assert.equal(s.call.state, 'in-call');
  s.call.leave();
});

test('time on the permission prompt does not count', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices({ camera: 'prompt' });
  const s = start();
  await flush();
  t.mock.timers.tick(OPEN_WAIT_MS * 20);
  await flush();
  assert.equal(s.call, null);
  d.perm.camera.set('granted');
  t.mock.timers.tick(OPEN_WAIT_MS);
  await flush();
  assert.equal(s.call?.camera, 'pending');
  s.call.leave();
});

test('no way to read the permission: no limit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices();
  delete navigator.permissions;
  const s = start();
  await flush();
  t.mock.timers.tick(OPEN_WAIT_MS * 5);
  await flush();
  assert.equal(s.call, null);
  d.video[0].arrive();
  await flush();
  assert.equal(s.call?.camera, 'ok');
  s.call.leave();
});

async function slow(t, d, extra) {
  const s = start(extra);
  await flush();
  t.mock.timers.tick(OPEN_WAIT_MS);
  await flush();
  return s;
}

test('a late camera is added to the running call, and everyone is told', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices();
  const s = await slow(t, d);
  await s.call.join();
  const sent = [];
  channels.at(-1).send = (m) => sent.push(JSON.parse(m));
  const retry = s.call.retryCamera();
  assert.equal(d.video.length, 1, 'retry waits for the open that is running');
  d.video[0].arrive();
  await flush();
  assert.equal(s.call.camera, 'ok');
  assert.equal(s.call.localStream.getVideoTracks()[0], d.video[0].t);
  assert.deepEqual(s.events, [['camera', 'ready']]);
  assert.equal((await retry).width, 1280);
  if (channels.at(-1).readyState === 'open') assert.ok(sent.some((m) => m.type === 'hello'));
  s.call.leave();
  assert.ok(!live(d.video[0].t), 'leaving closes it like any other camera');
});

test('a late camera that fails is reported', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices();
  const s = await slow(t, d);
  for (let i = 0; i < 4; i++) {
    d.video.at(-1).fail('NotReadableError');
    await flush();
  }
  assert.equal(s.call.camera, 'busy');
  assert.deepEqual(s.events, [['error', 'camera-busy']]);
  s.call.leave();
});

test('a camera that arrives after leaving, or after another was chosen, is closed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let d = devices();
  let s = await slow(t, d);
  s.call.leave();
  d.video[0].arrive();
  await flush();
  assert.ok(!live(d.video[0].t));
  assert.deepEqual(s.events, []);

  d = devices();
  s = await slow(t, d);
  const chosen = track('video');
  await s.call.setCamera(new FakeStream([chosen]), { format: 'mono' });
  d.video[0].arrive();
  await flush();
  assert.ok(!live(d.video[0].t));
  assert.equal(s.call.localStream.getVideoTracks()[0], chosen);
  assert.equal(s.call.camera, 'ok');
  s.call.leave();
});

test('a slow microphone does not block either, and is added when it arrives', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices();
  const s = start({ audio: true });
  await flush();
  d.video[0].arrive();
  await flush();
  t.mock.timers.tick(OPEN_WAIT_MS);
  await flush();
  assert.equal(s.call?.camera, 'ok');
  assert.equal(s.call.localStream.getAudioTracks().length, 0);
  d.audio[0].arrive();
  await flush();
  assert.equal(s.call.localStream.getAudioTracks()[0], d.audio[0].t);
  assert.equal(s.call.localStream.getVideoTracks()[0], d.video[0].t, 'the camera is kept');
  assert.deepEqual(s.events, [['mic', 'ready']]);
  s.call.leave();
});

test('a slow microphone that fails says so', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices();
  const s = start({ audio: true });
  await flush();
  d.video[0].arrive();
  await flush();
  t.mock.timers.tick(OPEN_WAIT_MS);
  await flush();
  assert.deepEqual(s.events, []);
  d.audio[0].fail('NotReadableError');
  await flush();
  assert.deepEqual(s.events, [['mic', 'failed']]);
  s.call.leave();
});

test('a slow camera that arrives while the microphone is still opening is kept', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices();
  const s = await slow(t, d, { audio: true });
  assert.equal(s.call, null, 'now waiting for the microphone');
  d.video[0].arrive();
  await flush();
  d.audio[0].arrive();
  await flush();
  assert.equal(s.call?.camera, 'ok');
  assert.equal(s.call.localStream.getVideoTracks()[0], d.video[0].t);
  assert.ok(live(d.video[0].t));
  assert.equal(s.call.localStream.getAudioTracks()[0], d.audio[0].t);
  s.call.leave();
});

test('a microphone that arrives after leaving is stopped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = devices();
  const s = start({ audio: true });
  await flush();
  d.video[0].arrive();
  await flush();
  t.mock.timers.tick(OPEN_WAIT_MS);
  await flush();
  s.call.leave();
  d.audio[0].arrive();
  await flush();
  assert.ok(!live(d.audio[0].t));
  assert.deepEqual(s.events, []);
});
