// The visitor's 3D depth: wall.setDepthScale (core), depthSetting / addDepthControl
// (./depth-control), and addModel's `glass` placement (GlassFollower.set, attachModelGlass).
import test from 'node:test';
import assert from 'node:assert/strict';

// ── a browser with view rigs and display modes, and a small DOM ──────────────────────────────
const flush = () => new Promise((r) => setTimeout(r, 0));

class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = { cssText: '' };
    this.attrs = {};
    this.listeners = {};
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  contains(n) { for (let p = n; p; p = p.parentNode) if (p === this) return true; return false; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  fire(t, e = {}) { for (const fn of this.listeners[t] || []) fn({ target: this, stopPropagation() {}, ...e }); }
  focus() {}
  part(name) {
    if (this.attrs['data-part'] === name) return this;
    for (const c of this.children) { const r = c.part(name); if (r) return r; }
    return null;
  }
}

function install({ viewRig = true, stored = {}, refuseStorage = false } = {}) {
  const layers = [];
  const modes = [
    { modeIndex: 0, viewCount: 1, isRequestable: true, isActive: false },
    { modeIndex: 1, viewCount: 2, isRequestable: true, isActive: true },
  ];
  class Layer {
    constructor(session, canvas, init) { this.init = init; this.rigs = []; layers.push(this); }
    getViewport() { return null; }
    close() {}
  }
  if (viewRig) Layer.prototype.setViewRig = function setViewRig(r) { this.rigs.push(r); };
  Layer.prototype.getDisplayInfo = async () => ({});
  Layer.prototype.getRenderingModes = async () => modes;
  Layer.prototype.requestRenderingMode = async () => {};
  let pending = null;
  const listeners = new Map();
  const session = {
    addEventListener(t, fn) { (listeners.get(t) || listeners.set(t, new Set()).get(t)).add(fn); },
    removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
    requestReferenceSpace: async () => ({}),
    requestAnimationFrame(cb) { pending = cb; return 1; },
    end() {},
  };
  const define = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  define('navigator', { xr: { requestSession: async () => session } });
  const map = new Map(Object.entries(stored));
  const refuse = () => { throw new Error('denied'); };
  define('localStorage', refuseStorage
    ? { getItem: refuse, setItem: refuse, removeItem: refuse }
    : { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) });
  const win = new El('window');
  globalThis.window = Object.assign(win, {
    XRDisplayLayer: Layer, devicePixelRatio: 1,
    removeEventListener(t, fn) { win.listeners[t] = (win.listeners[t] || []).filter((f) => f !== fn); },
  });
  globalThis.XRDisplayLayer = Layer;
  globalThis.document = undefined;
  globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  return {
    layers, map, win,
    dom() {
      const doc = new El('document');
      doc.body = new El('body');
      doc.createElement = (t) => new El(t);
      doc.removeEventListener = (t, fn) => { doc.listeners[t] = (doc.listeners[t] || []).filter((f) => f !== fn); };
      globalThis.document = doc;
      return doc;
    },
    /** One stereo session frame: display reads wait for a layer's first. */
    async frame() {
      const cb = pending;
      pending = null;
      cb?.(performance.now(), { getViewerPose: () => ({ views: [{ eye: 'left' }, { eye: 'right' }] }) });
      await flush();
    },
    async goActive(i) {
      for (const m of modes) m.isActive = m.modeIndex === i;
      for (const fn of listeners.get('renderingmodechange') || []) fn({ type: 'renderingmodechange', detail: { modeIndex: i } });
      await flush();
    },
  };
}

const canvas = () => ({
  style: {}, width: 0, height: 0, clientWidth: 300, clientHeight: 150, parentElement: null, contains: () => false,
  getContext: () => ({ clearRect() {}, drawImage() {} }),
  getBoundingClientRect: () => ({ x: 0, y: 0, width: 300, height: 150, right: 300, bottom: 150, left: 0, top: 0 }),
});

install();
const { createInline3D } = await import('../js/inline3d.js');
const { depthSetting, addDepthControl, DEPTH_STORAGE_KEY, parseStoredDepth } = await import('../js/inline3d-depth-control.js');
const { GlassFollower, resolveGlass, attachModelGlass, GLASS_FRONT } = await import('../js/inline3d-model-frame.js');

console.info = () => {};
const RIG = { type: 'camera', position: { x: 0, y: 0, z: 0 }, verticalFov: 0.8, ipdFactor: 2, parallaxFactor: 0.5 };
const makeWall = () => createInline3D({ lazy: false, autoChrome: false });

// ── wall.setDepthScale ───────────────────────────────────────────────────────────────────────

test('setDepthScale multiplies both eye factors of every scene and never writes to the page rig', async () => {
  const env = install();
  const wall = await makeWall();
  const a = wall.addScene(canvas(), () => {}, {});
  wall.addScene(canvas(), () => {}, { virtualDisplayHeight: 0.3 });
  a.setViewRig(RIG);
  wall.setDepthScale(0.5);
  const [la, lb] = env.layers;
  assert.equal(la.rigs.at(-1).ipdFactor, 1);
  assert.equal(la.rigs.at(-1).parallaxFactor, 0.25);
  assert.equal(la.rigs.at(-1).verticalFov, 0.8);
  assert.equal(lb.rigs.at(-1).ipdFactor, 0.5, 'a window with no rig of its own gets the default one, scaled');
  assert.equal(lb.rigs.at(-1).virtualDisplayHeight, 0.3);
  assert.equal(RIG.ipdFactor, 2);
  a.setViewRig(RIG);
  assert.equal(la.rigs.at(-1).ipdFactor, 1, 'a page that drives its rig every frame keeps the scale');
  wall.addScene(canvas(), () => {}, { viewRig: RIG });
  assert.equal(env.layers[2].init.viewRig.ipdFactor, 1, 'a scene added later starts scaled');
  wall.setDepthScale(1);
  assert.equal(la.rigs.at(-1), RIG);
  assert.equal(lb.rigs.at(-1).ipdFactor, 1, 'and the synthesised rig is sent back at full depth');
  wall.close();
});

test('photos and viewer-independent scenes are left alone', async () => {
  const env = install();
  const wall = await makeWall();
  wall.addImage(canvas(), canvas());
  wall.addScene(canvas(), () => {}, { viewerIndependent: true, viewRig: RIG });
  assert.equal(wall.depthScaleAvailable, false);
  wall.setDepthScale(0.5);
  assert.deepEqual(env.layers.map((l) => l.rigs.length), [0, 0]);
  wall.close();
});

test('2D stays flat under a depth scale, and 3D comes back at the scaled depth', async () => {
  const env = install();
  const wall = await makeWall();
  wall.setDepthScale(0.5);
  const s = wall.addScene(canvas(), () => {}, { viewRig: RIG });
  assert.equal(wall.depthScaleAvailable, true);
  await env.frame();
  await env.goActive(0);
  assert.equal(env.layers[0].rigs.at(-1).ipdFactor, 0);
  assert.equal(wall.depthScaleAvailable, false, 'nothing to see in 2D');
  await env.goActive(1);
  assert.equal(env.layers[0].rigs.at(-1).ipdFactor, 1, 'half of the authored 2');
  s.remove();
  assert.equal(wall.depthScaleAvailable, false);
  wall.close();
});

test('depthscalechange reports the scale and availability, once per change; bad values throw', async () => {
  install();
  const wall = await makeWall();
  const seen = [];
  wall.on('depthscalechange', (e) => seen.push([e.scale, e.available]));
  wall.addScene(canvas(), () => {}, {});
  wall.addScene(canvas(), () => {}, {});
  wall.setDepthScale(0.4);
  wall.setDepthScale(0.4);
  for (const bad of [NaN, -1, Infinity, '0.5', undefined]) assert.throws(() => wall.setDepthScale(bad), RangeError);
  wall.close();
  assert.deepEqual(seen, [[1, true], [0.4, true], [0.4, false]]);
});

test('a browser without view rigs: nothing to act on, and nothing breaks', async () => {
  install({ viewRig: false });
  const wall = await makeWall();
  wall.addScene(canvas(), () => {}, {});
  wall.setDepthScale(0.5);
  assert.equal(wall.depthScaleAvailable, false);
  wall.close();
});

// ── depthSetting ─────────────────────────────────────────────────────────────────────────────

test('depthSetting remembers a changed value, restores it on the next wall, and reset forgets it', async () => {
  const env = install();
  let wall = await makeWall();
  wall.addScene(canvas(), () => {}, {});
  const s = depthSetting(wall);
  assert.equal(depthSetting(wall), s, 'one per wall');
  const seen = [];
  s.on('change', (e) => seen.push([e.value, e.isDefault]));
  s.set(0.6);
  assert.equal(wall.depthScale, 0.6);
  assert.equal(env.map.get(DEPTH_STORAGE_KEY), '0.6');
  wall.close();
  wall = await makeWall();
  assert.equal(wall.depthScale, 1, 'not applied before the page asks for the setting');
  const s2 = depthSetting(wall);
  assert.equal(wall.depthScale, 0.6);
  s2.reset();
  assert.equal(wall.depthScale, 1);
  assert.equal(env.map.has(DEPTH_STORAGE_KEY), false);
  assert.deepEqual(seen, [[0.6, false], [0.6, false]], 'the second is the wall closing (available: false)');
  wall.close();
});

test('another tab, a refused storage, junk in storage, remember: false, and an unsupported wall', async () => {
  let env = install();
  let wall = await makeWall();
  let s = depthSetting(wall);
  env.win.fire('storage', { key: 'other', newValue: '0.2' });
  assert.equal(s.value, 1);
  env.win.fire('storage', { key: DEPTH_STORAGE_KEY, newValue: '0.3' });
  assert.equal(wall.depthScale, 0.3);
  env.win.fire('storage', { key: DEPTH_STORAGE_KEY, newValue: null });
  assert.equal(s.value, 1);
  s.dispose();
  assert.equal(env.win.listeners.storage.length, 0);
  wall.close();

  install({ refuseStorage: true });
  wall = await makeWall();
  s = depthSetting(wall);
  s.set(0.5);
  assert.equal(wall.depthScale, 0.5);
  wall.close();

  for (const junk of ['', 'abc', '-1', 'Infinity', null]) assert.equal(parseStoredDepth(junk), null);
  env = install({ stored: { [DEPTH_STORAGE_KEY]: '0.3' } });
  wall = await makeWall();
  s = depthSetting(wall, { remember: false });
  assert.equal(s.value, 1);
  s.set(0.8);
  assert.equal(env.map.get(DEPTH_STORAGE_KEY), '0.3');
  wall.close();

  s = depthSetting({ supported: false });
  assert.equal(s.available, false);
  s.set(0.5);
  assert.equal(s.value, 0.5);
  assert.throws(() => s.set(-1), RangeError);
});

// ── addDepthControl ──────────────────────────────────────────────────────────────────────────

test('the button is there only for a scene in 3D; slider and reset drive the setting', async () => {
  const env = install();
  const wall = await makeWall();
  const doc = env.dom();
  const c = addDepthControl(wall);
  assert.equal(addDepthControl(wall), c, 'one per container');
  assert.equal(c.element.style.display, 'none', 'no scene yet');
  const scene = wall.addScene(canvas(), () => {}, {});
  await flush();
  assert.equal(c.shown, true);
  assert.equal(c.element.style.display, 'flex');
  const part = (n) => c.element.part(n);
  part('button').fire('click');
  assert.equal(part('panel').style.display, 'block');
  assert.equal(part('button').getAttribute('aria-expanded'), 'true');
  assert.deepEqual([part('slider').min, part('slider').max, part('slider').step], ['10', '100', '10']);
  part('slider').value = '60';
  part('slider').fire('input');
  assert.equal(wall.depthScale, 0.6);
  assert.equal(part('value').textContent, '60%');
  assert.equal(part('reset').disabled, false);
  part('reset').fire('click');
  assert.equal(wall.depthScale, 1);
  assert.equal(part('slider').value, '100');
  doc.fire('pointerdown', { target: part('slider') });
  assert.equal(part('panel').style.display, 'block', 'a press inside keeps it open');
  doc.fire('pointerdown', { target: doc.body });
  assert.equal(part('panel').style.display, 'none');
  c.open();
  c.element.fire('keydown', { key: 'Escape' });
  assert.equal(part('panel').style.display, 'none');
  c.open();
  scene.remove();
  assert.equal(c.shown, false);
  assert.equal(part('panel').style.display, 'none');
  c.remove();
  assert.equal(doc.body.children.length, 0);
  assert.equal(doc.listeners.pointerdown.length, 0);
  assert.notEqual(addDepthControl(wall), c, 'and it can be added again');
  globalThis.document = undefined;
  wall.close();
});

test('a control in its own container is absolute there; bad options throw; an unsupported wall shows nothing', () => {
  const env = install();
  const doc = env.dom();
  const box = new El('div');
  const wall = { supported: false };
  const c = addDepthControl(wall, { container: box, position: 'top-left', labels: { depth: 'Tiefe' } });
  assert.match(c.element.style.cssText, /^position:absolute;top:/);
  assert.equal(c.element.part('label').textContent, 'Tiefe');
  assert.equal(c.shown, false);
  assert.throws(() => addDepthControl(wall, { min: 1, max: 0.5 }), RangeError);
  assert.throws(() => addDepthControl(wall, { step: 0 }), RangeError);
  assert.throws(() => addDepthControl(wall, { position: 'middle' }), /position must be/);
  assert.equal(doc.body.children.length, 0);
  globalThis.document = undefined;
});

// ── the glass in a model ─────────────────────────────────────────────────────────────────────

/** A 1 x 1 x 4 block of points about the pivot: 4 deep head-on, 1 deep side-on. */
function block() {
  const p = [];
  for (let i = 0; i < 2000; i++) p.push(((i * 7) % 101) / 101 - 0.5, 0, 4 * (((i * 13) % 997) / 997 - 0.5));
  return p;
}
const near = (a, b, e = 0.03) => assert.ok(Math.abs(a - b) < e, `${a} !~= ${b}`);

test('GlassFollower.set: share in front, following or fixed, eased', (t) => {
  const g = new GlassFollower(block(), [0, 0, 0]);
  const lo = g.restDepth(1), hi = g.restDepth(0);
  near(hi - lo, 3.6);
  assert.equal(g.depthAt(0, 0), hi - GLASS_FRONT * (hi - lo));
  g.set({ front: 0.5 });
  near(g.depthAt(0, 0), 0);
  g.set({ front: 0, follow: true });
  near(g.depthAt(0, 0), 1.8);
  near(g.depthAt(90, 0), 0.45);
  g.set({ front: 0, follow: false });
  near(g.depthAt(90, 0), 1.8);
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  g.set({ front: 1, follow: false }, 200);
  near(g.depthAt(0, 0), 1.8);
  now += 100;
  near(g.depthAt(0, 0), 0);
  now += 100;
  near(g.depthAt(0, 0), -1.8);
});

test('attachModelGlass: option, live changes, frame.screenPlaneZ, the depth measure, and no effect elsewhere', () => {
  const make = (option, glass = new GlassFollower(block(), [0, 0, 10])) => {
    const viewer = { _glass: glass, _framedDepth: [-1, 1] };
    const out = { frame: { center: [0, 0, 10], extent: [1, 1, 4], screenPlaneZ: glass ? 10 + glass.restDepth() : 10 } };
    return { viewer, out, a: attachModelGlass(out, { viewer, option }) };
  };
  const pts = () => new GlassFollower(block().map((v, i) => (i % 3 === 2 ? v + 10 : v)), [0, 0, 10]);
  const { viewer, out, a } = make({ front: 0.5 }, pts());
  const loaded = out.frame;
  assert.equal(out.glass, null, 'not framed yet');
  a.framed();
  assert.deepEqual(out.glass, { front: 0.5, follow: true });
  near(out.frame.screenPlaneZ, 10);
  near(viewer._framedDepth[1], 1 + loaded.screenPlaneZ - 10);
  assert.equal(out.setGlass({ follow: false }), out);
  assert.deepEqual(out.glass, { front: 0.5, follow: false }, 'keys merge');
  out.setGlass(null);
  assert.deepEqual(out.glass, { front: GLASS_FRONT, follow: true });
  assert.equal(out.frame, loaded, 'the defaults give the loaded frame back');
  near(viewer._framedDepth[1], 1, 1e-9);

  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(m);
  const box = make({ front: 0.5 }, null);
  box.a.framed();
  box.out.setGlass({ front: 0.2 });
  console.warn = warn;
  assert.equal(box.out.glass, null);
  assert.equal(warned.length, 1);
  for (const bad of [{ front: 2 }, { front: '0.5' }, { follow: 1 }, { fornt: 0.5 }, 0.5]) assert.throws(() => resolveGlass(bad));
});
