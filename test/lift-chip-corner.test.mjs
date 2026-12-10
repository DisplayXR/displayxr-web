// The Convert chip keeps off the page's own controls (js/lift/ui.js pickChipCorner): players put
// like / share / watch-later buttons in the top-right corner, where the chip's Exit used to land.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickChipCorner, pickChipSpot, chipBox, CHIP_CORNERS, createRetest } from '../js/lift/ui.js';

const rect = { left: 100, top: 50, right: 900, bottom: 500 };
const size = { w: 150, h: 30 };
const media = { name: 'video', contains: () => false };
const host = { name: 'host', contains: () => false };
const box = (l, t, r, b, extra = {}) => ({ getBoundingClientRect: () => ({ left: l, top: t, right: r, bottom: b }), contains: () => false, ...extra });
const inBox = (x, y, e) => { const r = e.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; };
/** A hit-test stack: the page's elements above the picture that contain the point, then the picture. */
const stackOf = (els) => (x, y) => [host, ...els.filter((e) => inBox(x, y, e)), media];
const isControl = (el) => !!el.control;
const pick = (els, keep) => pickChipCorner({ rect, size, stack: stackOf(els), media, host, isControl, keep });

test('corner: top-right when nothing is there', () => {
  assert.equal(pick([]), 'tr');
  assert.deepEqual(CHIP_CORNERS, ['tr', 'tl', 'bl', 'br']);
  assert.deepEqual(chipBox(rect, size, 'tr'), { left: 742, top: 58, right: 892, bottom: 88 });
  assert.deepEqual(chipBox(rect, size, 'bl'), { left: 108, top: 462, right: 258, bottom: 492 });
});

test('corner: a button in the top-right corner sends the chip to the top-left', () => {
  const like = box(850, 60, 890, 100, { control: true });
  assert.equal(pick([like]), 'tl');
});

test('corner: top corners taken, a control bar along the bottom: bottom corners are busy too, so top-right', () => {
  const like = box(850, 60, 890, 100, { control: true });
  const title = box(100, 50, 400, 100, { control: true });
  const bar = box(100, 450, 900, 500, { control: true });
  assert.equal(pick([like, title, bar]), 'tr', 'no free corner: the home corner');
  assert.equal(pick([like, title]), 'bl', 'without the bar the bottom-left is free');
});

test('corner: a sheet covering the picture is not a control, and things that are not controls do not count', () => {
  const sheet = box(100, 50, 900, 500, { control: true }); // click-to-play layer, as big as the picture
  const caption = box(700, 55, 895, 95); // a label, not a control
  assert.equal(pick([sheet, caption]), 'tr');
});

test('corner: the corner in use is kept while it is free, and left when a control appears there', () => {
  assert.equal(pick([], 'bl'), 'bl');
  const prev = box(110, 460, 150, 495, { control: true });
  assert.equal(pick([prev], 'bl'), 'tr');
});

test('corner: elements under the picture and the picture\'s own ancestors are ignored', () => {
  const under = box(850, 60, 890, 100, { control: true });
  const wrapper = { ...box(700, 55, 895, 95, { control: true }), contains: (e) => e === media };
  const stack = (x, y) => [host, ...(inBox(x, y, wrapper) ? [wrapper] : []), media, ...(inBox(x, y, under) ? [under] : [])];
  assert.equal(pickChipCorner({ rect, size, stack, media, host, isControl }), 'tr');
});

test('corner: a throwing hit test or missing inputs keep the current corner', () => {
  assert.equal(pickChipCorner({ rect, size, stack: () => { throw new Error('x'); }, media, host, isControl }), 'tr');
  assert.equal(pickChipCorner({ rect: null, size, stack: () => [], keep: 'tl' }), 'tl');
});

test('corner: no free corner, a button in each top corner: the chip steps down from the top-right', () => {
  const help = box(850, 60, 890, 84, { control: true });
  const follow = box(100, 50, 400, 90, { control: true });
  const bar = box(100, 450, 900, 500, { control: true });
  const spot = (els, keep) => pickChipSpot({ rect, size, stack: stackOf(els), media, host, isControl, keep });
  assert.deepEqual(spot([help, follow, bar]), { corner: 'tr', shift: 38 }, 'one row down clears the 24 px button');
  assert.deepEqual(chipBox(rect, size, 'tr', 8, 38), { left: 742, top: 96, right: 892, bottom: 126 });
  assert.deepEqual(spot([help, follow, bar], { corner: 'tr', shift: 38 }), { corner: 'tr', shift: 38 }, 'kept while it is free');
  assert.deepEqual(spot([bar], { corner: 'tr', shift: 38 }), { corner: 'tr', shift: 0 }, 'back in the corner once it is free');
  const tall = box(850, 60, 890, 110, { control: true }); // reaches 14 px into the first row down
  assert.deepEqual(spot([tall, follow, bar]), { corner: 'tr', shift: 76 }, 'a control at the edge of a row counts: the next row');
  const small = { left: 100, top: 50, right: 900, bottom: 230 }; // top third no longer holds a row at shift 76
  const kept = pickChipSpot({ rect: small, size, stack: () => [host, media], media, host, isControl, keep: { corner: 'tl', shift: 76 } });
  assert.equal(kept.shift, 0, 'a kept shift that no longer fits the picture is dropped');
  const column = box(850, 50, 890, 450, { control: true });
  assert.deepEqual(spot([column, follow, bar]), { corner: 'tr', shift: 0 }, 'nothing free in the top third: the home corner');
});

test('corner retest: pointer movement gets one test per period, a fresh show starts the period over', () => {
  // A player that hides its top bar with visibility:hidden shows nothing to the hit test until the
  // pointer arrives; the chip may already be showing then, so the test has to follow the pointer.
  const timers = new Map();
  let id = 0;
  let runs = 0;
  const o = { setTimer: (f) => (timers.set(++id, f), id), clearTimer: (i) => timers.delete(i) };
  const fire = () => { const [[i, f]] = timers; timers.delete(i); f(); };
  const r = createRetest(() => runs++, 400, o);
  r.soon(); r.soon(); r.soon();
  assert.equal(timers.size, 1, 'a burst of moves arms one test, not pushed back');
  fire();
  assert.equal(runs, 1);
  r.soon();
  assert.equal(timers.size, 1, 'the next move after it ran arms another');
  const first = [...timers.keys()][0];
  r.restart();
  assert.equal(timers.size, 1);
  assert.notEqual([...timers.keys()][0], first, 'a show replaces the pending test');
  r.cancel();
  assert.equal(timers.size, 0);
  assert.equal(runs, 1);
});

test('picture inset: a wide player box around a narrower picture, and boxes that are filled', async () => {
  const { pictureInset } = await import('../js/lift/lift.js');
  const v = (fit, cw, ch, vw, vh) => ({ tagName: 'VIDEO', videoWidth: vw, videoHeight: vh, clientWidth: cw, clientHeight: ch, ownerDocument: { defaultView: { getComputedStyle: () => ({ objectFit: fit }) } } });
  assert.deepEqual(pictureInset(v('contain', 1905, 640, 1280, 720)), { x: (1905 - 640 * (1280 / 720)) / 2, y: 0 });
  assert.deepEqual(pictureInset(v('', 800, 800, 1600, 800)), { x: 0, y: 200 });
  assert.deepEqual(pictureInset(v('cover', 1905, 640, 1280, 720)), { x: 0, y: 0 });
  assert.deepEqual(pictureInset(v('contain', 1280, 720, 1280, 720)), { x: 0, y: 0 });
  assert.deepEqual(pictureInset(v('contain', 0, 0, 1280, 720)), { x: 0, y: 0 });
  assert.deepEqual(pictureInset({ tagName: 'IMG' }), { x: 0, y: 0 });
});
