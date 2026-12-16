// On Android the browser may not know which of two overlapping tiles is in front; then the canvas
// that had a layer first wins, for the life of the page (displayxr-browser-pvt#458). Pinned here: the
// self view's canvas gets a layer, closed at once, before any other tile exists, also while it is flat.

import test from 'node:test';
import assert from 'node:assert/strict';

import { installCallDom, doc, FakeTrack, FakeStream } from './call-dom.mjs';

installCallDom();
const { addCall } = await import('../js/inline3d-call.js');

const monoStream = () => new FakeStream([Object.assign(new FakeTrack('video'), { getSettings: () => ({ width: 720, height: 1280 }) })]);

async function run({ platform, selfView = true, supported = true, refuse = false }) {
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevLayer = globalThis.XRDisplayLayer;
  const layers = [];
  const session = { addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgentData: { platform }, userAgent: '', mediaDevices: globalThis.navigator?.mediaDevices } });
  globalThis.XRDisplayLayer = class {
    constructor(s, canvas) {
      if (refuse) throw new Error('refused');
      this.session = s;
      this.canvas = canvas;
      this.closed = 0;
      layers.push(this);
    }
    close() {
      this.closed++;
    }
  };
  const wall = { supported, session, close() {}, addImage: () => ({ remove() {} }) };
  const host = doc.body.appendChild(doc.createElement('div'));
  const signaling = { async join(room, hooks) { return { id: hooks.id, peers: [], send() {}, leave() {} }; } };
  const call = await addCall(wall, host, { signaling, room: 'R'.repeat(22), autoJoin: false, audio: false, selfView, camera: monoStream(), format: 'mono' });
  return {
    call,
    layers,
    session,
    done() {
      call.leave();
      if (nav) Object.defineProperty(globalThis, 'navigator', nav);
      else delete globalThis.navigator;
      globalThis.XRDisplayLayer = prevLayer;
    },
  };
}

test('Android: a flat self view still gets the first layer, closed at once', async () => {
  const r = await run({ platform: 'Android' });
  try {
    assert.equal(r.call.diagnostics().self.route, 'flat', 'the self view is 2D');
    assert.equal(r.layers.length, 1, 'one layer, before anyone joined');
    assert.equal(r.layers[0].session, r.session);
    assert.equal(r.layers[0].closed, 1);
    r.call.setSelfView(false);
    r.call.setSelfView(true);
    assert.equal(r.layers.length, 1, 'once per canvas');
  } finally {
    r.done();
  }
});

test('Android: a self view first turned on later gets its layer then', async () => {
  const r = await run({ platform: 'Android', selfView: false });
  try {
    assert.equal(r.layers.length, 0);
    r.call.setSelfView(true);
    assert.equal(r.layers.length, 1);
  } finally {
    r.done();
  }
});

test('no extra layer on other platforms or without a 3D wall; a refused layer does not stop the call', async () => {
  for (const o of [{ platform: 'Windows' }, { platform: 'Android', supported: false }, { platform: 'Android', refuse: true }]) {
    const r = await run(o);
    try {
      assert.equal(r.layers.length, 0, JSON.stringify(o));
      assert.equal(r.call.state, 'lobby');
    } finally {
      r.done();
    }
  }
});
