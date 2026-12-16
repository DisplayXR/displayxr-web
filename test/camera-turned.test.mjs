// A stereo camera on a device that is turned: side by side while the lenses are, ONE upright eye when
// they are one above the other (the DisplayXR Browser on Android, same track, 2560x720 <-> 720x1280).
// The camera, the self view, the call's hello and every receiver must follow (camera/pair-format.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { installCallDom, doc, channels, FakeTrack, FakeStream } from './call-dom.mjs';

installCallDom();
let rafCb = null;
globalThis.requestAnimationFrame = (cb) => ((rafCb = cb), 1);
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
const { addCall } = await import('../js/inline3d-call.js');
const { openCamera, addCameraView } = await import('../js/inline3d-camera.js');
const { frameFormat, isPairOfEye, pairAspect, trackPairAspect, FORMAT_SETTLE_MS } = await import('../js/camera/pair-format.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => sleep(FORMAT_SETTLE_MS + 40);
const HINT = { layout: 'side-by-side', rectified: true, baselineMm: 15, horizontalFovDeg: 68 };
/** The browser's 3D camera: the hint and the 2560x720 capability stay, whatever way it is held. */
const track3D = (w = 2560, h = 720, caps = { width: { min: 1, max: 2560 }, height: { min: 1, max: 720 } }) =>
  Object.assign(new FakeTrack('video'), { getSettings: () => ({ width: w, height: h, displayxrStereo: HINT }), ...(caps ? { getCapabilities: () => caps } : {}) });
const open = (t) => openCamera({ prefer: new FakeStream([t]), format: 'sbs', calibration: { baselineMm: 15, hfovDeg: 68, rectified: true } });
const size = (v, w, h) => {
  Object.assign(v, { readyState: 4, videoWidth: w, videoHeight: h });
  v.fire('resize');
};

test('frameFormat: the pair, one upright eye, and neither rescale nor half turn confused for it', () => {
  const tablet = pairAspect(2560, 720);
  assert.equal(frameFormat('sbs', tablet, 2560, 720), 'sbs');
  assert.equal(frameFormat('sbs', tablet, 720, 1280), 'mono');
  assert.equal(frameFormat('sbs', tablet, 1280, 360), 'sbs', 'scaled down on the way');
  assert.equal(frameFormat('sbs', tablet, 360, 640), 'mono', 'scaled down on the way');
  assert.equal(frameFormat('sbs', pairAspect(1280, 480), 2560, 720), 'sbs', 'another mode of a pair');
  const phone = pairAspect(1440, 1280);
  assert.equal(frameFormat('sbs', phone, 1440, 1280), 'sbs', 'portrait eyes are a pair');
  assert.equal(frameFormat('sbs', phone, 1280, 720), 'mono', 'and one of them, turned, is landscape');
  assert.equal(frameFormat('sbs', tablet, 0, 0), null);
  assert.equal(frameFormat('sbs', tablet, 2, 2), null, 'a placeholder frame');
  assert.equal(frameFormat('mono', null, 2560, 720), 'mono', 'never guessed from a mono source');
  // Opened turned, nothing known but the frame: it cannot hold two eyes.
  assert.equal(pairAspect(720, 1280), 1280 / 360);
  assert.equal(frameFormat('sbs', null, 720, 1280), 'mono');
  assert.equal(frameFormat('sbs', null, 1440, 1280), 'sbs');
});

test('isPairOfEye: the pair behind one upright eye, at any scale; never a webcam turned by a quarter', () => {
  assert.ok(isPairOfEye(720, 1280, 2560, 720));
  assert.ok(isPairOfEye(720, 1280, 1278, 360));
  assert.ok(isPairOfEye(1280, 720, 1440, 1280));
  assert.ok(!isPairOfEye(720, 1280, 1280, 720));
  assert.ok(!isPairOfEye(720, 1280, 720, 1280));
  assert.ok(!isPairOfEye(1280, 720, 2560, 720));
  assert.ok(!isPairOfEye(null, null, 2560, 720));
  assert.ok(!isPairOfEye(720, 1280, 0, 0));
});

test('trackPairAspect: the capabilities of a track that says it is stereo, else only an evident pair', () => {
  assert.equal(trackPairAspect(track3D(720, 1280)), 2560 / 720);
  assert.equal(trackPairAspect(Object.assign(new FakeTrack('video'), { getSettings: () => ({ width: 300, height: 150 }) })), null, 'a canvas stream not painted yet');
  assert.equal(trackPairAspect(Object.assign(new FakeTrack('video'), { getSettings: () => ({ width: 1280, height: 480 }) })), 1280 / 480);
  assert.equal(trackPairAspect(null), null);
});

test('camera: sbs -> mono -> sbs as the device is turned; a half turn and a short glitch change nothing', async () => {
  const cam = await open(track3D());
  const seen = [];
  cam.on('format', (e) => seen.push(e));
  size(cam.video, 2560, 720);
  assert.equal(cam.format, 'sbs');
  size(cam.video, 720, 1280);
  assert.equal(cam.format, 'sbs', 'not before it has held');
  assert.equal(cam._steady, false);
  size(cam.video, 2560, 720);
  await settle();
  assert.deepEqual(seen, [], 'a glitch');
  size(cam.video, 720, 1280);
  await settle();
  assert.equal(cam.format, 'mono');
  assert.equal(cam.stereo, null);
  assert.equal(cam.eyeWidth, 720);
  assert.equal(await cam.measureConvergence(), null);
  size(cam.video, 2560, 720);
  await settle();
  assert.equal(cam.format, 'sbs');
  assert.equal(cam.stereo.baselineMm, 15);
  assert.equal(cam.eyeWidth, 1280);
  cam.video.fire('resize'); // 180 degrees: the same size
  await settle();
  assert.deepEqual(seen, [{ format: 'mono', width: 720, height: 1280 }, { format: 'sbs', width: 2560, height: 720 }]);
  cam.close();
});

test('camera opened in portrait: mono from the first frame, whatever the track reports; then the pair', async () => {
  for (const t of [track3D(720, 1280), track3D(2560, 720), track3D(720, 1280, null)]) {
    const cam = await open(t);
    size(cam.video, 720, 1280);
    assert.equal(cam.format, 'mono', 'at once, no settling');
    size(cam.video, 2560, 720);
    await settle();
    assert.equal(cam.format, 'sbs');
    cam.close();
  }
  const known = await open(track3D(720, 1280));
  assert.equal(known.format, 'mono', 'before any frame where the track says so');
  known.close();
});

test('self view: leaves the weave while turned, comes back, and never draws in between', async () => {
  const cam = await open(track3D());
  size(cam.video, 2560, 720);
  let layers = 0;
  const wall = { supported: true, addImage: () => (layers++, { firstWoven: new Promise(() => {}), remove: () => layers-- }) };
  const canvas = doc.createElement('canvas');
  Object.assign(canvas, { clientWidth: 320, clientHeight: 180 });
  const routes = [];
  const view = addCameraView(wall, canvas, cam, { onRouteChange: (r) => routes.push(r) });
  let drawn = 0;
  view._paintWoven = () => drawn++;
  view._paintFlat = () => drawn++;
  view.paint();
  assert.equal(drawn, 1);
  size(cam.video, 720, 1280);
  view.paint();
  assert.equal(drawn, 1, 'held while the shape settles');
  await settle();
  assert.equal(view.route, 'flat');
  assert.equal(layers, 0);
  view.paint();
  assert.equal(drawn, 2);
  size(cam.video, 2560, 720);
  view.paint();
  assert.equal(drawn, 2);
  await settle();
  assert.equal(view.route, 'woven-sbs');
  assert.equal(layers, 1);
  assert.deepEqual(routes.filter((r, i) => r !== routes[i - 1]), ['woven-sbs', 'flat', 'woven-sbs']);
  cam.close();
});

// ── the call ───────────────────────────────────────────────────────────────────────────────────

const PEER = '~~~~~~~~~~~';
const signaling = { async join(room, hooks) { return { id: hooks.id, peers: [PEER], send() {}, leave() {} }; } };
async function inCall(extra = {}) {
  const host = doc.body.appendChild(doc.createElement('div'));
  const call = await addCall({ supported: false }, host, { signaling, room: 'R'.repeat(22), ui: false, audio: false, selfView: false, camera: new FakeStream([new FakeTrack('video')]), format: 'mono', sendConvergence: false, ...extra });
  const dc = channels.at(-1);
  const sent = [];
  dc.send = (d) => sent.push(JSON.parse(d));
  const recv = (m) => dc.onmessage({ data: JSON.stringify(m) });
  const v = doc.created.filter((e) => e.tagName === 'VIDEO' && (e.listeners.playing || []).length).at(-1);
  return { call, sent, recv, v, format: () => call.diagnostics().peers[0].format, route: () => call.diagnostics().peers[0].route };
}
const hello = (format, width, height) => ({ type: 'hello', v: 1, format, width, height });

test('sender: a turn updates localFormat and says hello again with the new size, both ways', async () => {
  const cam = await open(track3D());
  size(cam.video, 2560, 720);
  const c = await inCall({ camera: cam, format: undefined, sendConvergence: true });
  assert.equal(c.call.localFormat, 'sbs');
  size(cam.video, 720, 1280);
  await settle();
  assert.equal(c.call.localFormat, 'mono');
  const h = c.sent.filter((m) => m.type === 'hello').at(-1);
  assert.deepEqual([h.format, h.width, h.height, h.conv, h.baselineMm], ['mono', 720, 1280, undefined, undefined]);
  size(cam.video, 2560, 720);
  await settle();
  const b = c.sent.filter((m) => m.type === 'hello').at(-1);
  assert.deepEqual([b.format, b.width, b.height, b.conv, b.baselineMm], ['sbs', 2560, 720, true, 15]);
  c.call.leave();
  size(cam.video, 720, 1280);
  await settle(); // a page's own camera outlives the call: nothing throws
  cam.close();
});

test('receiver: an older sender says sbs once; the frames decide', async () => {
  const c = await inCall();
  c.recv(hello('sbs', 2560, 720));
  size(c.v, 2560, 720);
  assert.deepEqual([c.format(), c.route()], ['sbs', 'flat-left']);
  size(c.v, 720, 1280);
  assert.equal(c.format(), 'sbs', 'settling');
  await settle();
  assert.deepEqual([c.format(), c.route()], ['mono', 'flat']);
  size(c.v, 1280, 360);
  await settle();
  assert.deepEqual([c.format(), c.route()], ['sbs', 'flat-left'], 'back, at a lower WebRTC size');
  c.call.leave();
});

test('receiver: a sender that joined in portrait, with either size in its hello', async () => {
  for (const [w, h] of [[2560, 720], [720, 1280]]) {
    const c = await inCall();
    const routes = [];
    c.call.on('display', () => routes.push(c.route()));
    c.recv(hello('sbs', w, h));
    size(c.v, 720, 1280);
    assert.deepEqual([c.format(), c.route()], ['mono', 'flat']);
    assert.ok(!routes.includes('flat-left'), 'never routed as a pair');
    size(c.v, 2560, 720);
    await settle();
    assert.equal(c.format(), 'sbs');
    c.call.leave();
  }
});

test('receiver: the hello and the frames of a turn arrive in either order', async () => {
  const c = await inCall();
  c.recv(hello('sbs', 2560, 720));
  size(c.v, 2560, 720);
  c.recv(hello('mono', 720, 1280)); // ahead of its frames
  assert.equal(c.format(), 'sbs', 'the frames are still the pair');
  size(c.v, 720, 1280);
  await settle();
  assert.equal(c.format(), 'mono');
  c.recv(hello('sbs', 2560, 720)); // ahead again
  assert.equal(c.format(), 'mono');
  size(c.v, 2560, 720);
  await settle();
  assert.equal(c.format(), 'sbs');
  size(c.v, 720, 1280); // frames first
  await settle();
  c.recv(hello('mono', 720, 1280));
  assert.equal(c.format(), 'mono');
  size(c.v, 2560, 720); // frames first, back: never the packed pair as a flat picture
  await settle();
  assert.deepEqual([c.format(), c.route()], ['sbs', 'flat-left']);
  c.call.leave();
});

test('receiver: another camera (a plain webcam) is mono at once, and stays mono when it is turned', async () => {
  const c = await inCall();
  c.recv(hello('sbs', 2560, 720));
  size(c.v, 2560, 720);
  c.recv(hello('mono', 1280, 720));
  assert.equal(c.format(), 'mono');
  size(c.v, 1280, 720);
  size(c.v, 720, 1280);
  await settle();
  assert.equal(c.format(), 'mono');
  c.recv(hello('mono', 720, 1280));
  size(c.v, 1280, 720);
  await settle();
  assert.equal(c.format(), 'mono');
  c.call.leave();
});

test('receiver: a 1440x1280 pair stays a pair', async () => {
  const c = await inCall();
  c.recv(hello('sbs', 1440, 1280));
  size(c.v, 1440, 1280);
  await settle();
  assert.equal(c.format(), 'sbs');
  size(c.v, 1280, 720);
  await settle();
  assert.equal(c.format(), 'mono');
  c.call.leave();
});
