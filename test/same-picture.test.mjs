// Both eyes of a live side-by-side video come from ONE picture (js/inline3d-same-picture.js).
//
// The browser may replace a <video>'s picture between two drawImage() calls of one task. The fake
// video here does exactly that on chosen draws; what is pinned is the picture each half ends up with,
// through the real core window and the real camera view (the call's tile: call-headless.test.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';

import { installCallDom, doc, FakeTrack, FakeStream } from './call-dom.mjs';
import { liveVideo, recordingCtx, halves } from './same-picture-util.mjs';

installCallDom();
const { drawSamePicture } = await import('../js/inline3d-same-picture.js');

test('steady picture: drawn once, every VideoFrame closed', () => {
  const v = liveVideo();
  let n = 0;
  drawSamePicture(v, () => n++);
  assert.equal(n, 1);
  assert.equal(v.framesOpen(), 0);
});

test('the picture moves between the draws: drawn again, all from the new one', () => {
  const v = liveVideo({ changeAfter: [1] });
  const g = recordingCtx(v);
  const attempts = [];
  drawSamePicture(v, (n) => {
    attempts.push(n);
    g.drawImage(v, 0, 0, 1, 1, 0, 0, 1, 1);
    g.drawImage(v, 0, 0, 1, 1, 1, 0, 1, 1);
  });
  assert.deepEqual(attempts, [0, 1]);
  assert.deepEqual(halves(g), [2, 2]);
  assert.equal(v.framesOpen(), 0);
});

test('a picture that never holds still is bounded; no VideoFrame, a canvas or an unreadable video draws once', () => {
  const restless = liveVideo({ changeAfter: Array.from({ length: 99 }, (_, i) => i + 1) });
  const g = recordingCtx(restless);
  let n = 0;
  drawSamePicture(restless, () => (n++, g.drawImage(restless, 0, 0, 1, 1, 0, 0, 1, 1)));
  assert.equal(n, 3);

  const once = (v) => {
    let k = 0;
    drawSamePicture(v, () => k++);
    return k;
  };
  assert.equal(once(null), 1);
  assert.equal(once({ width: 10, height: 10 }), 1, 'a canvas source');

  const tainted = liveVideo({ refuse: true });
  assert.equal(once(tainted), 1);
  assert.equal(once(tainted), 1);
  assert.equal(tainted.asked, 1, 'a refused source is not asked again');
  tainted.currentSrc = 'other';
  once(tainted);
  assert.equal(tainted.asked, 2, 'a new source is');

  const VF = globalThis.VideoFrame;
  globalThis.VideoFrame = undefined;
  try {
    assert.equal(once(liveVideo()), 1);
  } finally {
    globalThis.VideoFrame = VF;
  }
});

for (const mirror of [true, false]) {
  test(`addCameraView (mirror: ${mirror}): both halves show the same picture`, async () => {
    const { openCamera, addCameraView } = await import('../js/inline3d-camera.js');
    const cam = await openCamera({ prefer: new FakeStream([Object.assign(new FakeTrack('video'), { getSettings: () => ({ width: 1280, height: 480 }) })]), format: 'sbs' });
    const live = liveVideo();
    Object.assign(cam.video, { readyState: 4, videoWidth: 1280, videoHeight: 480, _frame: live._frame });
    const bufs = [];
    const wall = { supported: true, addImage: (c, src) => (bufs.push(src), { remove() {} }) };
    const view = addCameraView(wall, doc.createElement('canvas'), cam, { _loop: false, mirror, autoConverge: false });
    const g = recordingCtx(cam.video);
    cam.video._drawn = live._drawn;
    bufs[0].getContext = () => g;
    live.changeAfter([1]);
    view.paint();
    const [l, r] = halves(g);
    assert.equal(l, r);
    assert.equal(g.draws.length, 4, 'two halves, drawn twice');
    view.paint();
    assert.equal(g.draws.length, 6, 'a steady picture costs no second draw');
    view.remove();
    cam.close();
  });
}

test('addVideo: decorated eyes and the 2D/3D ramp use one picture; the plain pair stays one draw', async () => {
  let frameCb = null;
  const session = {
    trackingState: 'tracking',
    addEventListener() {},
    removeEventListener() {},
    requestReferenceSpace: async () => ({}),
    requestAnimationFrame: (cb) => ((frameCb = cb), 1),
    end() {},
  };
  class Layer {
    getViewport() {
      return { x: 0, y: 0, width: 150, height: 150 };
    }
    close() {}
  }
  Object.defineProperty(globalThis, 'navigator', { value: { xr: { requestSession: async () => session } }, configurable: true, writable: true });
  globalThis.window = { XRDisplayLayer: Layer, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  globalThis.XRDisplayLayer = Layer;
  globalThis.IntersectionObserver = undefined;
  const { createInline3D } = await import('../js/inline3d.js');
  const frame = (t) => {
    const cb = frameCb;
    frameCb = null;
    const eye = (x) => ({ transform: { position: { x, y: 0, z: 0.6 } } });
    cb(t, { getViewerPose: () => ({ views: [eye(-0.03), eye(0.03)] }) });
  };
  const setup = async (opts) => {
    session.trackingState = 'tracking';
    const wall = await createInline3D({ lazy: false, autoChrome: false, untrackedFallback: 'mono' });
    const v = liveVideo({ width: 800, height: 200 });
    const g = recordingCtx(v);
    const canvas = { style: {}, width: 0, height: 0, clientWidth: 300, clientHeight: 150, parentElement: null, contains: () => false, getBoundingClientRect: () => ({ x: 0, y: 0, width: 300, height: 150, right: 300, bottom: 150, left: 0, top: 0 }), getContext: () => g };
    g.canvas = canvas;
    wall.addVideo(canvas, v, opts);
    await new Promise((r) => setTimeout(r, 0));
    frame(0);
    return { v, g };
  };
  {
    const { v, g } = await setup({ cornerRadius: 8 });
    v.changeAfter([1]);
    frame(16);
    assert.equal(g.draws.length, 2, 'the first attempt was cleared');
    assert.equal(g.draws[0].pic, g.draws[1].pic);
  }
  {
    const { v, g } = await setup();
    const asked = v.asked;
    frame(16);
    assert.equal(g.draws.length, 1);
    assert.equal(v.asked, asked, 'one draw: nothing to check');
    session.trackingState = 'searching';
    frame(32);
    frame(120);
    v.changeAfter([2]); // L, L | R
    frame(136);
    assert.equal(g.draws.length, 3);
    assert.equal(new Set(g.draws.map((d) => d.pic)).size, 1);
  }
});
