import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrameGate, FRAME_SIGNAL_MS } from '../js/camera/frame-gate.js';

const C = {};
/** A <video> whose frame callbacks the test fires, on a clock the test sets. */
function rig() {
  let cb = null;
  let now = 0;
  const video = { requestVideoFrameCallback: (f) => ((cb = f), 1), cancelVideoFrameCallback: () => (cb = null) };
  const gate = createFrameGate(video, { clock: () => now });
  return { gate, at: (t) => (now = t), frame: () => { const f = cb; cb = null; f?.(); }, armed: () => !!cb };
}
/** One second of 60 Hz paints over a video at `fps`; returns how many copies were due. */
function second(fps) {
  const r = rig();
  let n = 0;
  let sent = -1;
  for (let i = 0; i < 60; i++) {
    r.at((i * 1000) / 60);
    const f = Math.floor((i * fps) / 60);
    if (f !== sent) r.frame();
    sent = f;
    if (r.gate.due(C, 'k')) n++;
  }
  return n;
}

test('a 60 Hz page copies a 30 fps video 30 times a second, and a 60 fps one 60 times', () => {
  assert.equal(second(30), 30);
  assert.equal(second(15), 15);
  assert.equal(second(60), 60);
});

test('no frame callback, or none any more: copied on every paint, as without a gate', () => {
  const g = createFrameGate({});
  assert.equal(g.due(C, 'k'), true);
  assert.equal(g.due(C, 'k'), true);
  const r = rig();
  r.frame();
  r.gate.due(C, 'k');
  r.at(FRAME_SIGNAL_MS - 1);
  assert.equal(r.gate.due(C, 'k'), false);
  r.at(FRAME_SIGNAL_MS);
  assert.equal(r.gate.due(C, 'k'), true);
  assert.equal(r.gate.due(C, 'k'), true);
});

test('a hovering cursor copies every paint, and once more after it leaves', () => {
  const r = rig();
  r.frame();
  assert.equal(r.gate.due(C, 'k', true), true);
  assert.equal(r.gate.due(C, 'k', true), true);
  assert.equal(r.gate.due(C, 'k'), true, 'the arrow is taken out of the picture');
  assert.equal(r.gate.due(C, 'k'), false);
});

test('another canvas, another layout, a moved depth shift, reset(): copied without a new frame', () => {
  const r = rig();
  r.frame();
  r.gate.due(C, 'k');
  assert.equal(r.gate.due(C, 'k', false, 0.5), false);
  assert.equal(r.gate.due(C, 'k', false, 1.2), true);
  assert.equal(r.gate.due(C, 'k', false, 1.2), false);
  assert.equal(r.gate.due({}, 'k', false, 1.2), true);
  assert.equal(r.gate.due(C, 'k2', false, 1.2), true);
  r.gate.reset();
  assert.equal(r.gate.due(C, 'k2', false, 1.2), true);
});

test('stop() ends the callbacks', () => {
  const r = rig();
  assert.equal(r.armed(), true);
  r.gate.stop();
  assert.equal(r.armed(), false);
});
