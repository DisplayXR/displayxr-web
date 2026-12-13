// Pure helpers of the "Convert to 3D" placement + option resolution.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFit, isContentSized } from '../js/lift/placement.js';

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('computeFit: fill maps the whole source onto the box', () => {
  const f = computeFit('fill', 400, 300, 1920, 1080);
  assert.deepEqual(f, { dx: 0, dy: 0, dw: 400, dh: 300, sx: 0, sy: 0, sw: 1920, sh: 1080 });
});

test('computeFit: contain letterboxes a 16:9 video in a 4:3 box', () => {
  const f = computeFit('contain', 400, 300, 1920, 1080);
  assert.ok(near(f.dw, 400));
  assert.ok(near(f.dh, 225));
  assert.ok(near(f.dy, 37.5));
  assert.equal(f.sw, 1920);
  assert.equal(f.sh, 1080);
});

test('computeFit: cover crops the source, canvas = the box', () => {
  const f = computeFit('cover', 300, 300, 1280, 720);
  assert.ok(near(f.dw, 300) && near(f.dh, 300) && f.dx === 0 && f.dy === 0);
  assert.ok(near(f.sw, 720) && near(f.sh, 720));
  assert.ok(near(f.sx, 280), 'centred crop');
});

test('computeFit: cover honours object-position', () => {
  const f = computeFit('cover', 300, 300, 1280, 720, '0% 50%');
  assert.ok(near(f.sx, 0));
  const g = computeFit('cover', 300, 300, 1280, 720, 'right');
  assert.ok(near(g.sx, 560));
});

test('computeFit: scale-down never upscales', () => {
  const f = computeFit('scale-down', 800, 800, 200, 100);
  assert.ok(near(f.dw, 200) && near(f.dh, 100) && near(f.dx, 300) && near(f.dy, 350));
});

test('computeFit: unknown intrinsic size falls back to the box', () => {
  const f = computeFit('contain', 400, 300, 0, 0);
  assert.equal(f.dw, 400);
  assert.equal(f.dh, 300);
});

test('isContentSized: Immersity Lens filters (>=50 px, aspect 0.2..5)', () => {
  assert.equal(isContentSized(640, 360), true);
  assert.equal(isContentSized(40, 400), false);
  assert.equal(isContentSized(600, 60), false, 'aspect 10 is a UI strip');
  assert.equal(isContentSized(250, 50), true);
});

// ---- picking the main video: stacked ad + content, nested shadow roots, no pick point ----
import { resolveMediaAt, findMainMedia, videoRank } from '../js/lift/placement.js';

function fakeEl(tag, rect, extra = {}) {
  const r = { left: rect[0], top: rect[1], width: rect[2], height: rect[3] };
  r.right = r.left + r.width; r.bottom = r.top + r.height;
  return {
    tagName: tag, nodeType: 1, parentElement: null, children: [], shadowRoot: null,
    getBoundingClientRect: () => r, closest: () => null, querySelectorAll: () => [],
    paused: true, ended: false, readyState: 0, duration: NaN, ...extra,
  };
}
const root = (hits, all = hits) => ({
  elementsFromPoint: () => hits,
  querySelectorAll: (sel) => (sel === '*' ? all : all.filter((e) => sel.split(',').includes(e.tagName.toLowerCase()))),
  defaultView: { innerWidth: 1920, innerHeight: 1080 },
});

test('videoRank: playing + long beats a short ad', () => {
  const content = fakeEl('VIDEO', [0, 0, 1280, 720], { paused: false, readyState: 4, duration: 2400 });
  const ad = fakeEl('VIDEO', [0, 0, 1280, 720], { paused: false, readyState: 4, duration: 15 });
  assert.ok(videoRank(content) > videoRank(ad));
});

test('resolveMediaAt: stacked videos resolve to the main one, not the topmost', () => {
  const overlay = fakeEl('DIV', [0, 0, 1280, 720]);
  const ad = fakeEl('VIDEO', [0, 0, 1280, 720], { paused: true, readyState: 4, duration: 15 });
  const content = fakeEl('VIDEO', [0, 0, 1280, 720], { paused: false, readyState: 4, duration: 2400 });
  assert.equal(resolveMediaAt(100, 100, root([overlay, ad, content])), content);
});

test('resolveMediaAt: a video two open shadow roots deep is found', () => {
  const v = fakeEl('VIDEO', [0, 0, 640, 360], { paused: false, readyState: 4, duration: 600 });
  const inner = fakeEl('DIV', [0, 0, 640, 360]);
  inner.shadowRoot = root([v]);
  const outer = fakeEl('FAKE-PLAYER', [0, 0, 640, 360]);
  outer.shadowRoot = root([inner]);
  assert.equal(resolveMediaAt(10, 10, root([outer])), v);
});

test('findMainMedia: largest playing on-screen video; skips 0x0 and off-screen', () => {
  const tiny = fakeEl('VIDEO', [0, 0, 0, 0], { paused: false, readyState: 4, duration: 600 });
  const off = fakeEl('VIDEO', [0, 3000, 1280, 720], { paused: false, readyState: 4, duration: 600 });
  const preview = fakeEl('VIDEO', [1500, 100, 320, 180], { paused: true, readyState: 1, duration: 10 });
  const main = fakeEl('VIDEO', [0, 0, 1280, 720], { paused: false, readyState: 4, duration: 600 });
  assert.equal(findMainMedia('video', root([], [tiny, off, preview, main])), main);
  assert.equal(findMainMedia('video', root([], [tiny, off])), null);
});

// ---- the page's "already 3D" hint: data-inline3d-no-lift / data-inline3d-weaving ----
import { noLiftHint } from '../js/lift/placement.js';

const htmlWith = (attrs) => ({ documentElement: { hasAttribute: (k) => attrs.includes(k) } });
const marked = (el) => Object.assign(el, { closest: (sel) => (sel === '[data-inline3d-no-lift]' ? el : null) });

test('noLiftHint: element attribute, a shadow host, the weaving page, or nothing', () => {
  const plain = fakeEl('VIDEO', [0, 0, 640, 360], { ownerDocument: htmlWith([]) });
  assert.equal(noLiftHint(plain), null);
  assert.equal(noLiftHint(marked(fakeEl('VIDEO', [0, 0, 640, 360]))), 'element');
  const host = marked(fakeEl('FAKE-PLAYER', [0, 0, 640, 360]));
  const inner = fakeEl('VIDEO', [0, 0, 640, 360], { getRootNode: () => ({ host }) });
  assert.equal(noLiftHint(inner), 'element', 'crosses an open shadow root to its host');
  const weaving = fakeEl('VIDEO', [0, 0, 640, 360], { ownerDocument: htmlWith(['data-inline3d-weaving']) });
  assert.equal(noLiftHint(weaving), 'weaving');
});

test('findMainMedia: a hinted video ranks last but is still picked when alone', () => {
  const tile = marked(fakeEl('VIDEO', [0, 0, 1600, 900], { paused: false, readyState: 4, duration: 600 }));
  const clip = fakeEl('VIDEO', [0, 0, 640, 360], { paused: true, readyState: 1, duration: 30 });
  assert.equal(findMainMedia('video', root([], [tile, clip])), clip, 'the larger playing one is hinted: ranked after');
  assert.equal(findMainMedia('video', root([], [tile])), tile, 'a hint, never a filter');
});
