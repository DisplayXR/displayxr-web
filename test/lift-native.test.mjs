// Tests for js/lift/native.js — the DisplayXR Browser's vendor 2D→3D module seen from the SDK:
// liftCapabilities (inside / outside the browser's lift world), the dxr-lift attribute controller
// (native live mode), the `native` depth provider (parsing, no fallback), the `native-gaussians`
// lift provider and its selection.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeFrame,
  gaussiansAvailable,
  liftCapabilities,
  parseNativeCaps,
  createNativeLiveAttrs,
  normalizePriority,
  LIFT_ATTRS,
  parseNativeDepthResponse,
  createNativeDepthProvider,
  createNativeGaussiansLift,
  ensureNativeProviders,
  defaultLiftProviderFor,
  sniffSplatFormat,
  NATIVE_CAPS_URL,
  NATIVE_DEPTH_URL,
  NATIVE_GAUSSIANS_URL,
  NATIVE_GAUSSIANS_TIMEOUT_MS,
  plyColourStats,
  BLACK_SCENE_LUMA,
} from '../js/lift/native.js';
import { createLiftMachine, STATES, resolveLiftMode } from '../js/lift/state.js';
import { getRegistry } from '../js/lift/providers/registry.js';

const CAPS = { native: true, provider: 'neurd-directml', modes: ['depth', 'sbs', 'nview', 'gaussians'], maxStreams: 2, approxMsPerConvert: 18, state: 'ready' };

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}

/** A fetch that answers displayxr-lift:// the way the browser's lift world does. */
function browserFetch(routes, calls = []) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    const h = routes[String(url)];
    if (!h) throw new TypeError('Failed to fetch'); // an unknown scheme / route
    return h(init);
  };
}
const outsideFetch = async () => {
  throw new TypeError('Failed to fetch'); // displayxr-lift:// does not resolve on an ordinary page
};
const noGpu = { gpu: undefined };

// ── liftCapabilities ──────────────────────────────────────────────────────────────────────

test('liftCapabilities inside the browser: native caps, asked afresh on EVERY call (no cache)', async () => {
  const calls = [];
  const fetch = browserFetch({ [NATIVE_CAPS_URL]: () => jsonResponse(CAPS) }, calls);
  const c = await liftCapabilities({ fetch, navigator: noGpu });
  assert.equal(c.native, true);
  assert.equal(c.provider, 'neurd-directml');
  assert.deepEqual(c.modes, ['depth', 'sbs', 'nview', 'gaussians']);
  assert.equal(c.maxStreams, 2);
  assert.equal(c.approxMsPerConvert, 18);
  assert.equal(c.state, 'ready');
  assert.equal(c.webFallback, undefined, 'there is no web path to report');
  assert.equal(c.liftState, 'ready');
  await liftCapabilities({ fetch, navigator: noGpu });
  assert.equal(calls.filter((x) => x.url === NATIVE_CAPS_URL).length, 2, 'not cached: a second call re-asks');
});

// The named failure (runtime conversion-providers §8.1): the first query came before the runtime's
// module was READY and its answer was kept for the whole document, so the session stayed on the
// in-page converter. A later query must see the module come up.
test('liftCapabilities: a cold-boot non-READY answer is never latched — the next call sees READY', async () => {
  let state = 'unavailable';
  const fetch = browserFetch({ [NATIVE_CAPS_URL]: () => jsonResponse({ ...CAPS, native: state !== 'unavailable', state }) });
  let c = await liftCapabilities({ fetch, navigator: noGpu });
  assert.equal(c.native, false);
  assert.equal(c.liftState, 'unavailable');
  state = 'activating';
  c = await liftCapabilities({ fetch, navigator: noGpu });
  assert.equal(c.native, true, 'warming is native (wait, do not switch paths)');
  assert.equal(c.liftState, 'waiting');
  state = 'ready';
  c = await liftCapabilities({ fetch, navigator: noGpu });
  assert.equal(c.liftState, 'ready');
});

test('parseNativeCaps: liftState is the coarse waiting | ready | unavailable', () => {
  assert.equal(parseNativeCaps({ ...CAPS, state: 'activating' }).liftState, 'waiting');
  assert.equal(parseNativeCaps({ ...CAPS, state: 'ready' }).liftState, 'ready');
  assert.equal(parseNativeCaps({ ...CAPS, state: 'unavailable' }).liftState, 'unavailable');
  // the browser's own coarse field wins over the mapped one
  const w = parseNativeCaps({ ...CAPS, state: 'unavailable', liftState: 'waiting' });
  assert.equal(w.liftState, 'waiting');
  assert.equal(w.native, true, 'waiting is native even when the raw state says unavailable');
  const u = parseNativeCaps({ ...CAPS, state: 'activating', liftState: 'unavailable' });
  assert.equal(u.native, false, 'unavailable is the only answer that is not native');
  assert.equal(parseNativeCaps({ ...CAPS, liftState: 'bogus' }).liftState, 'ready');
});

test('liftCapabilities outside the browser: fetch rejects → native:false', async () => {
  const c = await liftCapabilities({ fetch: outsideFetch, navigator: noGpu });
  assert.equal(c.native, false);
  assert.equal(c.provider, undefined);
});

test('parseNativeCaps: liftReason is kept only with unavailable', () => {
  assert.equal(parseNativeCaps({ ...CAPS, liftState: 'unavailable', liftReason: 'download' }).liftReason, 'download');
  assert.equal('liftReason' in parseNativeCaps({ ...CAPS, liftState: 'waiting', liftReason: 'download' }), false);
  assert.equal('liftReason' in parseNativeCaps({ ...CAPS, liftState: 'unavailable', liftReason: '' }), false);
});

test('liftCapabilities: an unavailable module or a non-OK answer is not native; an abort is not cached', async () => {
  let c = await liftCapabilities({ fetch: browserFetch({ [NATIVE_CAPS_URL]: () => jsonResponse({ ...CAPS, state: 'unavailable' }) }), navigator: noGpu });
  assert.equal(c.native, false);
  assert.equal(c.state, 'unavailable');
  c = await liftCapabilities({ fetch: browserFetch({ [NATIVE_CAPS_URL]: () => jsonResponse({}, 500) }), navigator: noGpu, refresh: true });
  assert.equal(c.native, false);
  // activating counts as native (the browser queues until ready)
  assert.equal(parseNativeCaps({ ...CAPS, state: 'activating' }).native, true);
  assert.deepEqual(parseNativeCaps({ native: true, modes: ['depth', 'bogus'] }).modes, ['depth']);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(liftCapabilities({ fetch: browserFetch({ [NATIVE_CAPS_URL]: () => jsonResponse(CAPS) }), navigator: noGpu, signal: ac.signal }));
  c = await liftCapabilities({ fetch: browserFetch({ [NATIVE_CAPS_URL]: () => jsonResponse(CAPS) }), navigator: noGpu });
  assert.equal(c.native, true, 'an aborted query leaves nothing behind');
});

// ── native live: the attributes ───────────────────────────────────────────────────────────

function fakeEl(attrs = {}) {
  const a = new Map(Object.entries(attrs));
  return {
    a,
    hasAttribute: (n) => a.has(n),
    getAttribute: (n) => (a.has(n) ? a.get(n) : null),
    setAttribute: (n, v) => a.set(n, String(v)),
    removeAttribute: (n) => a.delete(n),
  };
}

test('native attrs: apply sets dxr-lift + options; setters map; clear restores exactly', () => {
  const el = fakeEl({ [LIFT_ATTRS.priority]: 'low', 'data-x': '1' });
  const n = createNativeLiveAttrs(el, { depth: 1.4, convergence: 'auto', priority: 'high' });
  assert.equal(el.a.has(LIFT_ATTRS.lift), false, 'nothing before apply()');
  n.apply();
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  assert.equal(el.getAttribute('dxr-lift-strength'), '1.4');
  assert.equal(el.getAttribute('dxr-lift-convergence'), 'auto');
  assert.equal(el.getAttribute('dxr-lift-priority'), 'high');
  n.setStrength(0.75);
  n.setConvergence(0.3);
  assert.equal(el.getAttribute('dxr-lift-strength'), '0.75');
  assert.equal(el.getAttribute('dxr-lift-convergence'), '0.3');
  n.setConvergence('nonsense');
  assert.equal(el.getAttribute('dxr-lift-convergence'), 'auto');
  assert.equal(n.setPriority('turbo'), false);
  assert.equal(el.getAttribute('dxr-lift-priority'), 'high');
  for (const p of ['high', 'normal', 'low', 'paused']) {
    assert.equal(n.setPriority(p), true);
    assert.equal(el.getAttribute('dxr-lift-priority'), p);
  }
  n.setPriority('normal');
  n.hold('paused'); // tab hidden
  assert.equal(el.getAttribute('dxr-lift-priority'), 'paused');
  n.hold(null);
  assert.equal(el.getAttribute('dxr-lift-priority'), 'normal');
  n.setOff(true); // explore owns the pixels
  assert.equal(el.getAttribute('dxr-lift'), 'off');
  n.setOff(false);
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  n.clear();
  assert.deepEqual([...el.a.entries()].sort(), [['data-x', '1'], [LIFT_ATTRS.priority, 'low']], 'page attributes restored, ours removed');
  n.clear(); // idempotent
  assert.equal(normalizePriority('paused'), 'paused');
  assert.equal(normalizePriority(''), null);
});

/**
 * Native-mode control flow, as lift.js wires it: the machine runs with kind 'video' (an <img> too),
 * `startLive` applies the attributes, `enterExplore` turns the browser's conversion off,
 * `exitExplore` turns it back on, `suspend` holds priority 'paused', `dispose` clears.
 */
function nativeHarness(tag, { mode, preset = {}, ownLiftAttr = false } = {}) {
  const el = fakeEl(preset);
  const attrs = createNativeLiveAttrs(el, { depth: 1, priority: 'normal', ownLiftAttr });
  const effects = [];
  let paused = tag === 'IMG';
  const kind = tag === 'VIDEO' ? 'video' : 'still';
  // exactly what lift.js runs: resolveLiftMode, a still is a still unless explicitly 'live'
  const machineMode = resolveLiftMode({ native: true, kind, mode });
  const machineKind = kind === 'still' && machineMode === 'live' ? 'video' : kind;
  if (kind === 'still' && machineMode === 'explore' && ownLiftAttr) attrs.drop();
  // lift.js's one live hold: the tab is hidden (suspend) OR a scene is being made (freeze / lift)
  let suspended = false;
  let liftBusy = false;
  const syncLiveHold = () => attrs.hold(suspended || liftBusy ? 'paused' : null);
  const m = createLiftMachine({
    kind: machineKind,
    mode: machineMode,
    isPaused: () => kind === 'still' || paused,
    setTimer: (fn) => (fn(), 1),
    clearTimer: () => {},
    onState: (from, to) => {
      liftBusy = to === STATES.FREEZING || to === STATES.LIFTING;
      syncLiveHold();
    },
    onEffect: (name) => {
      effects.push(name);
      if (name === 'startLive') attrs.apply();
      if (name === 'enterExplore') attrs.setOff(true);
      if (name === 'exitExplore') attrs.setOff(false);
      if (name === 'suspend') { suspended = true; syncLiveHold(); }
      if (name === 'resume') { suspended = false; syncLiveHold(); }
      if (name === 'dispose') attrs.clear();
    },
  });
  return { el, m, effects, setPaused: (p) => (paused = p) };
}

test('native state machine: <img> with an EXPLICIT mode:\'live\' is browser-converted until explore(); resume goes back', async () => {
  const { el, m, effects } = nativeHarness('IMG', { mode: 'live' });
  m.send('start');
  m.send('loaded');
  assert.equal(m.state, STATES.LIVE, 'an image is LIVE in native mode, not lifted at once');
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  m.send('explore-request');
  assert.equal(m.state, STATES.FREEZING);
  m.send('frozen', { gen: m.gen });
  m.send('lifted', { gen: m.gen });
  assert.equal(m.state, STATES.EXPLORE);
  assert.equal(el.getAttribute('dxr-lift'), 'off');
  m.send('resume-request');
  assert.equal(m.state, STATES.LIVE, 'resume is synchronous');
  assert.equal(el.getAttribute('dxr-lift'), 'auto', 'the browser converts again in the same tick');
  // a failed lift on an image is NOT fatal in native mode: it goes back to the browser's live view
  m.send('explore-request');
  m.send('lift-failed', { gen: m.gen, error: new Error('x') });
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  m.send('remove');
  assert.equal(el.a.size, 0, 'attributes cleared on remove');
  assert.ok(effects.includes('dispose'));
});

test('native state machine: <video> with an EXPLICIT mode:\'auto\' keeps the old behaviour: pause → explore, hidden → priority paused, play → live', () => {
  const { el, m, setPaused } = nativeHarness('VIDEO', { mode: 'auto' });
  m.send('start');
  m.send('loaded');
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  m.send('hidden');
  assert.equal(el.getAttribute('dxr-lift-priority'), 'paused');
  m.send('visible');
  assert.equal(el.getAttribute('dxr-lift-priority'), 'normal');
  setPaused(true);
  m.send('pause'); // debounce fires at once in the harness
  assert.equal(m.state, STATES.FREEZING);
  m.send('frozen', { gen: m.gen });
  m.send('lifted', { gen: m.gen });
  assert.equal(el.getAttribute('dxr-lift'), 'off');
  setPaused(false);
  m.send('play');
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
});

test('native: the live conversion is held (priority paused) while Explore makes the scene, then released', () => {
  const { el, m } = nativeHarness('IMG', { mode: 'live' });
  m.send('start');
  m.send('loaded');
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift-priority'), 'normal');
  m.send('explore-request');
  assert.equal(m.state, STATES.FREEZING);
  assert.equal(el.getAttribute('dxr-lift-priority'), 'paused', 'held while the frame is taken');
  m.send('frozen', { gen: m.gen });
  assert.equal(m.state, STATES.LIFTING);
  assert.equal(el.getAttribute('dxr-lift-priority'), 'paused', 'held while the splats are made');
  m.send('lifted', { gen: m.gen });
  assert.equal(m.state, STATES.EXPLORE);
  assert.equal(el.getAttribute('dxr-lift-priority'), 'normal', 'released once the scene is up');
  assert.equal(el.getAttribute('dxr-lift'), 'off');
});

test('native: a hidden tab keeps the live hold when the scene finishes (one hold, two reasons)', () => {
  const { el, m } = nativeHarness('VIDEO', { mode: 'auto' });
  m.send('start');
  m.send('loaded');
  m.send('explore-request');
  assert.equal(el.getAttribute('dxr-lift-priority'), 'paused');
  m.send('hidden');
  m.send('frozen', { gen: m.gen });
  m.send('lifted', { gen: m.gen });
  assert.equal(el.getAttribute('dxr-lift-priority'), 'paused', 'still hidden: stays held');
  m.send('visible');
  assert.equal(el.getAttribute('dxr-lift-priority'), 'normal');
});

test('native: play while the explore work is in flight → live + dxr-lift="auto" in the same tick', () => {
  const { el, m, effects, setPaused } = nativeHarness('VIDEO', { mode: 'auto' });
  m.send('start');
  m.send('loaded');
  setPaused(true);
  m.send('pause'); // → freezing (the lift/depth fetch would be in flight)
  const gen = m.gen;
  m.send('frozen', { gen }); // → lifting (the generator / gaussians POST in flight)
  assert.equal(m.state, STATES.LIFTING);
  setPaused(false);
  m.send('play');
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  assert.ok(effects.includes('cancelLift'));
  assert.equal(m.send('lifted', { gen }), false, 'the abandoned lift cannot land explore');
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  // Resume from explore: dxr-lift back to auto before the video's play event arrives
  setPaused(true);
  m.send('pause');
  m.send('frozen', { gen: m.gen });
  m.send('lifted', { gen: m.gen });
  assert.equal(el.getAttribute('dxr-lift'), 'off');
  m.send('resume-request');
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  assert.ok(!effects.includes('playMedia'), 'Resume returns to the paused frame, it never plays');
});

test('native Resume from explore: live on the PAUSED frame, dxr-lift="auto", no play; a later play stays live', () => {
  const { el, m, effects, setPaused } = nativeHarness('VIDEO');
  m.send('start');
  m.send('loaded');
  setPaused(true);
  m.send('pause');
  m.send('explore-request'); // chip Explore
  m.send('frozen', { gen: m.gen });
  m.send('lifted', { gen: m.gen });
  assert.equal(m.state, STATES.EXPLORE);
  assert.equal(el.getAttribute('dxr-lift'), 'off');
  m.send('resume-request'); // chip Resume
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift'), 'auto', 'the browser converts the paused frame again');
  assert.ok(!effects.includes('playMedia'));
  const n = effects.length;
  m.send('pause-settled'); // a stray settle: native default mode never re-lifts the paused frame
  assert.equal(m.state, STATES.LIVE);
  setPaused(false);
  m.send('play'); // the page's own controls
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift'), 'auto');
  assert.deepEqual(effects.slice(n), []);
});

test('native default mode is live: a paused <video> stays live — no freeze, no lift, no depth fetch', () => {
  const { el, m, effects, setPaused } = nativeHarness('VIDEO'); // no mode stated
  assert.equal(m.mode, 'live');
  m.send('start');
  m.send('loaded');
  setPaused(true);
  m.send('pause'); // the harness fires the debounce at once
  m.send('pause-settled');
  m.send('ended');
  assert.equal(m.state, STATES.LIVE);
  assert.equal(el.getAttribute('dxr-lift'), 'auto', 'the vendor module keeps weaving the paused frame');
  // freeze is what starts the depth fetch (doFreeze → stillDepthFor → POST lift/depth) and the lift
  for (const e of ['freeze', 'lift', 'enterExplore', 'pauseMedia']) assert.ok(!effects.includes(e), `no ${e}`);
});

test('native default mode: explore() still lifts the paused frame', () => {
  const { el, m, effects, setPaused } = nativeHarness('VIDEO');
  m.send('start');
  m.send('loaded');
  setPaused(true);
  m.send('pause');
  assert.equal(m.state, STATES.LIVE);
  m.send('explore-request'); // chip Explore / handle.explore()
  assert.equal(m.state, STATES.FREEZING);
  assert.ok(effects.includes('freeze'));
  m.send('frozen', { gen: m.gen });
  m.send('lifted', { gen: m.gen });
  assert.equal(m.state, STATES.EXPLORE);
  assert.equal(el.getAttribute('dxr-lift'), 'off');
});

test('native <img> (default): straight to explore — no live phase, no dxr-lift ever set; the menu\'s pre-set "auto" is dropped', () => {
  const { el, m, effects } = nativeHarness('IMG', { preset: { 'dxr-lift': 'auto' }, ownLiftAttr: true });
  assert.equal(el.hasAttribute('dxr-lift'), false, 'the browser menu\'s pre-set is taken away at once');
  const seen = [];
  const set = el.setAttribute;
  el.setAttribute = (n, v) => (seen.push([n, v]), set(n, v));
  const states = [];
  m.send('start');
  states.push(m.state);
  m.send('loaded');
  states.push(m.state);
  assert.equal(m.state, STATES.FREEZING, 'loaded → freezing: no live phase');
  m.send('frozen', { gen: m.gen });
  m.send('lifted', { gen: m.gen });
  assert.equal(m.state, STATES.EXPLORE);
  assert.deepEqual(states, ['loading', 'freezing']);
  assert.ok(!effects.includes('startLive'), 'no native live stream');
  assert.deepEqual(seen, [], 'no dxr-lift* attribute written, ever');
  // Resume does not apply to a picture; Exit removes it
  assert.equal(m.send('resume-request'), false);
  assert.equal(m.state, STATES.EXPLORE);
  m.send('remove');
  assert.equal(el.a.size, 0);
});

test('native <img> lift failure is an error (nothing live to fall back to)', () => {
  const { m } = nativeHarness('IMG', { ownLiftAttr: true });
  m.send('start');
  m.send('loaded');
  m.send('lift-failed', { gen: m.gen, error: new Error('x') });
  assert.equal(m.state, STATES.ERROR);
});

test('resolveLiftMode: native defaults to live, stated modes are honoured; the web path is unchanged', () => {
  // web path
  assert.equal(resolveLiftMode({ native: false, kind: 'video' }), 'auto');
  assert.equal(resolveLiftMode({ native: false, kind: 'still' }), 'auto');
  assert.equal(resolveLiftMode({ native: false, kind: 'video', mode: 'live' }), 'live');
  assert.equal(resolveLiftMode({ native: false, kind: 'video', mode: 'explore' }), 'explore');
  // native: the default flips to live for videos AND stills
  assert.equal(resolveLiftMode({ native: true, kind: 'video' }), 'live');
  assert.equal(resolveLiftMode({ native: true, kind: 'still' }), 'explore', 'a picture goes straight to explore');
  assert.equal(resolveLiftMode({ native: true, kind: 'video', mode: 'bogus' }), 'live');
  // …but what the caller states is honoured
  assert.equal(resolveLiftMode({ native: true, kind: 'video', mode: 'auto' }), 'auto');
  assert.equal(resolveLiftMode({ native: true, kind: 'video', mode: 'explore' }), 'explore');
  assert.equal(resolveLiftMode({ native: true, kind: 'still', mode: 'explore' }), 'explore');
  assert.equal(resolveLiftMode({ native: true, kind: 'still', mode: 'auto' }), 'explore', "'auto' on a still lifts at once");
  assert.equal(resolveLiftMode({ native: true, kind: 'still', mode: 'live' }), 'live', 'an explicit live is honoured');
});

test('native attrs ownLiftAttr: a pre-set dxr-lift="auto" (the browser menu) is REMOVED on clear, with the rest', () => {
  const el = fakeEl({ [LIFT_ATTRS.lift]: 'auto', [LIFT_ATTRS.priority]: 'high', 'data-x': '1' });
  const n = createNativeLiveAttrs(el, { depth: 1, ownLiftAttr: true });
  n.apply();
  n.setConvergence(0.4);
  n.setOff(true); // explore
  n.clear(); // remove() / chip Exit / toggle-off
  for (const name of Object.values(LIFT_ATTRS)) assert.equal(el.hasAttribute(name), false, `${name} gone`);
  assert.equal(el.getAttribute('data-x'), '1', 'other attributes untouched');
  // removed before it ever applied (e.g. Exit while loading): the menu's pre-set still goes
  const el2 = fakeEl({ [LIFT_ATTRS.lift]: 'auto' });
  createNativeLiveAttrs(el2, { ownLiftAttr: true }).clear();
  assert.equal(el2.hasAttribute(LIFT_ATTRS.lift), false);
});

test('native attrs without ownLiftAttr: a page-owned dxr-lift survives (old restore behaviour)', () => {
  const el = fakeEl({ [LIFT_ATTRS.lift]: 'auto', [LIFT_ATTRS.strength]: '0.7' });
  const n = createNativeLiveAttrs(el, { depth: 1.5 });
  n.apply();
  n.setOff(true);
  assert.equal(el.getAttribute(LIFT_ATTRS.lift), 'off');
  n.clear();
  assert.equal(el.getAttribute(LIFT_ATTRS.lift), 'auto', 'restored');
  assert.equal(el.getAttribute(LIFT_ATTRS.strength), '0.7');
  assert.equal(el.hasAttribute(LIFT_ATTRS.priority), false);
  const el2 = fakeEl({ [LIFT_ATTRS.lift]: 'auto' });
  createNativeLiveAttrs(el2).clear(); // never applied, not owned: untouched
  assert.equal(el2.getAttribute(LIFT_ATTRS.lift), 'auto');
});

// ── the native depth provider ─────────────────────────────────────────────────────────────

const frame = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }); // encodeFrame passes Blobs through

test('parseNativeDepthResponse: binary + headers, JSON base64 / array, semantics, focal', async () => {
  const f = new Float32Array([1, 2, 3, 4, 5, 6]);
  let d = await parseNativeDepthResponse(new Response(f.buffer, {
    headers: { 'content-type': 'application/octet-stream', 'x-dxr-depth-width': '3', 'x-dxr-depth-height': '2', 'x-dxr-depth-semantics': 'metric', 'x-dxr-depth-focalpx': '2.5' },
  }));
  assert.equal(d.w, 3);
  assert.equal(d.h, 2);
  assert.equal(d.space, 'metric');
  assert.deepEqual([...d.data], [1, 2, 3, 4, 5, 6]);
  assert.equal(d.intrinsics.focalPx, 2.5);
  const b64 = Buffer.from(f.buffer).toString('base64');
  d = await parseNativeDepthResponse(jsonResponse({ w: 2, h: 3, semantics: 'inverse-depth', data: b64 }));
  assert.equal(d.space, 'disparity');
  assert.equal(d.data.length, 6);
  assert.equal(d.intrinsics, undefined);
  d = await parseNativeDepthResponse(jsonResponse({ width: 1, height: 2, semantics: 'disparity', data: [0.5, 0.25], focalPx: 9 }));
  assert.deepEqual([...d.data], [0.5, 0.25]);
  await assert.rejects(parseNativeDepthResponse(jsonResponse({ w: 2, h: 2, semantics: 'depth-ish', data: [1, 2, 3, 4] })), { code: 'format' });
  await assert.rejects(parseNativeDepthResponse(jsonResponse({ w: 2, h: 2, semantics: 'metric', data: [1, 2, 3] })), { code: 'format' });
});

test('native depth provider: POSTs the frame; an error rejects (no in-page fallback), 404 sticks', async () => {
  const calls = [];
  let status = 200;
  const fetch = browserFetch({
    [NATIVE_DEPTH_URL]: () =>
      status === 200 ? jsonResponse({ w: 1, h: 1, semantics: 'metric', data: [2], focalPx: 1 }) : new Response('no', { status }),
  }, calls);
  const p = createNativeDepthProvider({ kind: 'still', fetch });
  await p.load();
  let d = await p.estimate({ source: frame });
  assert.equal(d.space, 'metric');
  assert.equal(p.info.source, 'native');
  assert.equal(calls[0].method, 'POST');
  status = 500; // a transient error rejects this frame; the next one tries the module again
  await assert.rejects(p.estimate({ source: frame }), (e) => e.name === 'NativeLiftError');
  assert.equal(p.info.unsupported, false);
  assert.match(p.info.lastError, /500/);
  status = 200;
  d = await p.estimate({ source: frame });
  assert.equal(d.space, 'metric', 'native again after a transient error');
  status = 404;
  await assert.rejects(p.estimate({ source: frame }));
  assert.equal(p.info.unsupported, true);
  const n = calls.length;
  status = 200;
  await assert.rejects(p.estimate({ source: frame }), (e) => e.code === 'unsupported');
  assert.equal(calls.length, n, 'after a 404 the module is not asked again');
});

test('native depth: registered at priority 100 for stills only and wins for model names', () => {
  const r = getRegistry();
  const offOrt = r.registerDepthProvider('t-ort', () => ({ id: 't-ort' }), { priority: 0 });
  try {
    const names = ensureNativeProviders(CAPS, { registry: r, fetch: outsideFetch });
    assert.ok(names.includes('native'));
    assert.equal(r.resolve('still').name, 'native');
    assert.notEqual(r.resolve('video')?.name, 'native', 'live video is the browser\'s job, not a provider');
    const p = r.getDepthProvider('moge3', { quality: 'medium', modelSource: {} });
    assert.equal(p.id, 'native');
    assert.deepEqual(ensureNativeProviders({ native: false }, { registry: r }), []);
  } finally {
    offOrt();
    r.registerDepthProvider('native', () => null, {})(); // unregister
    r.registerLiftProvider?.('native-gaussians', () => null, {})();
  }
});

// ── native gaussians ──────────────────────────────────────────────────────────────────────

test('native gaussians: .sog passes through, .ply needs X-DXR-Lift-Meta, 404 sticks, errors fall back', async () => {
  let reply = () => new Response(new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]));
  const calls = [];
  const fetch = browserFetch({ [NATIVE_GAUSSIANS_URL]: () => reply() }, calls);
  const g = createNativeGaussiansLift({ fetch });
  assert.equal(g.needsDepth, false);
  let res = await g.generateLift({ rgb: frame });
  assert.ok(res.sog instanceof Uint8Array);
  assert.equal(sniffSplatFormat(res.sog), 'sog');
  const ply = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\n');
  reply = () => new Response(ply, { headers: { 'x-dxr-lift-meta': JSON.stringify({ focalPx: 800, w: 1024, h: 576, pivotZ: 1.5 }) } });
  res = await g.generateLift({ rgb: frame });
  assert.ok(res.ply instanceof ArrayBuffer);
  assert.equal(res.meta.focalPx, 800);
  assert.equal(res.meta.pivotZ, 1.5);
  reply = () => new Response(ply);
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'format' && e.fallback === true);
  reply = () => new Response(new Uint8Array([1, 2, 3, 4]));
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'format');
  reply = () => new Response('nope', { status: 404 });
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'unsupported' && e.fallback === true);
  const n = calls.length;
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'unsupported');
  assert.equal(calls.length, n + 1, 'a 404 is not remembered: a converter can come up at any time');
  reply = () => new Response(ply, { headers: { 'x-dxr-lift-meta': JSON.stringify({ focalPx: 800, w: 1024, h: 576 }) } });
  assert.ok((await g.generateLift({ rgb: frame })).ply, 'and it works once there is one');
  reply = () => new Response('no', { status: 502, headers: { 'x-dxr-lift-reason': 'load' } });
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'http' && e.reason === 'load');
});

test('native gaussians: a .ply whose meta names no convention is OpenCV (the generator\'s shape) — not explore\'s opengl default', async () => {
  // NP02J: the runtime's sim fake answered a +z PLY with {focalPx,w,h} only; under the opengl
  // default the scene sat behind the camera and explore drew solid black.
  const ply = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\n');
  let meta = { focalPx: 554.25, w: 640, h: 360 };
  const g = createNativeGaussiansLift({ fetch: browserFetch({ [NATIVE_GAUSSIANS_URL]: () => new Response(ply, { headers: { 'x-dxr-lift-meta': JSON.stringify(meta) } }) }) });
  let res = await g.generateLift({ rgb: frame });
  assert.equal(res.meta.axes, 'opencv');
  assert.equal(res.meta.pivotZ, 2);
  const { rigFromMeta } = await import('../js/lift/orbit.js');
  assert.equal(rigFromMeta(res.meta).axes.fwd, 1, 'the rig looks down +z, where the splats are');
  // a module that states its convention is taken at its word
  meta = { focalPx: 554.25, w: 640, h: 360, axes: 'opengl' };
  res = await g.generateLift({ rgb: frame });
  assert.equal(res.meta.axes, 'opengl');
  meta = { focalPx: 554.25, w: 640, h: 360, convention: 'opengl' };
  res = await g.generateLift({ rgb: frame });
  assert.equal(res.meta.axes, undefined);
  assert.equal(res.meta.convention, 'opengl');
});

test('gaussians provider selection: native-gaussians is the default only when the module lifts', () => {
  assert.equal(defaultLiftProviderFor(CAPS), 'native-gaussians');
  assert.equal(defaultLiftProviderFor({ ...CAPS, modes: ['depth', 'sbs'] }), null);
  assert.equal(defaultLiftProviderFor({ native: false, modes: ['gaussians'] }), null);
  assert.equal(defaultLiftProviderFor(CAPS, { lift: 'local' }), 'local', 'the caller\'s choice wins');
  const r = getRegistry();
  if (typeof r.registerLiftProvider !== 'function') return; // a registry without lift providers
  try {
    const names = ensureNativeProviders(CAPS, { registry: r, fetch: outsideFetch });
    assert.ok(names.includes('native-gaussians'));
    const p = r.getLiftProvider('native-gaussians', {});
    assert.equal(p.id, 'native-gaussians');
    assert.equal(r.getLiftProvider('auto', {}).id, 'native-gaussians', 'picked over the local generator');
    assert.equal(r.getLiftProvider('local', {}), null);
  } finally {
    r.registerDepthProvider('native', () => null, {})();
    r.registerLiftProvider('native-gaussians', () => null, {})();
  }
  assert.equal(r.getLiftProvider('auto', {}), null, 'without a native module: the local generator');
  // no gaussians mode → not registered
  assert.deepEqual(ensureNativeProviders({ ...CAPS, modes: ['depth'] }, { registry: r }), ['native']);
  r.registerDepthProvider('native', () => null, {})();
});

// ── no in-page converter ──────────────────────────────────────────────────────────────────

test('lift(): with no converter (runtime not native, no providers.lift) it rejects with NativeLiftError "unavailable"', async () => {
  const { lift } = await import('../js/lift/lift.js');
  const { NativeLiftError } = await import('../js/lift/native.js');
  const el = { nodeType: 1, tagName: 'VIDEO' };
  await assert.rejects(
    lift(el, { native: false }),
    (e) => e instanceof NativeLiftError && e.code === 'unavailable',
  );
  const asked = [];
  await assert.rejects(
    lift(el, { native: { native: false, liftState: 'unavailable', modes: [] } }),
    (e) => e instanceof NativeLiftError && e.code === 'unavailable' && asked.length === 0,
  );
});

// ── web#341: a Gaussians converter that never answers ────────────────────────────────────

// A fetch that never settles unless its signal aborts (the browser holding a failed job as
// not-ready until its own deadline).
const hangingFetch = () => (url, init = {}) =>
  new Promise((_, reject) => {
    const s = init.signal;
    if (s) s.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  });

test('native gaussians: no answer within timeoutMs ends in a timeout error, not a hang', async () => {
  const g = createNativeGaussiansLift({ fetch: hangingFetch(), timeoutMs: 40 });
  const ticks = [];
  await assert.rejects(g.generateLift({ rgb: frame, onProgress: (p) => ticks.push(p) }), (e) => e.code === 'timeout' && e.fallback === true);
  assert.ok(ticks.length >= 1, 'progress was reported');
});

test('native gaussians: the caller aborting mid-wait is an abort, not a timeout', async () => {
  const g = createNativeGaussiansLift({ fetch: hangingFetch(), timeoutMs: 5000 });
  const ctl = new AbortController();
  const p = g.generateLift({ rgb: frame, signal: ctl.signal });
  setTimeout(() => ctl.abort(), 10);
  await assert.rejects(p, (e) => e.code === 'aborted');
});

test('native gaussians: the default wait is bounded, and covers a cold start plus a slow conversion', () => {
  // 60 s: the runtime's cap on a cold start; 69 s: a conversion measured on a PC that runs it on the CPU.
  assert.ok(NATIVE_GAUSSIANS_TIMEOUT_MS >= (60 + 69) * 1000);
  assert.ok(NATIVE_GAUSSIANS_TIMEOUT_MS <= 180000, "no longer than the browser's own limit for the job");
});

test('parseNativeCaps: gaussiansState is passed through when the browser reports it, absent otherwise', () => {
  const a = parseNativeCaps({ native: true, state: 'ready', liftState: 'ready', modes: ['sbs', 'gaussians'], gaussiansState: { state: 'failed', reason: 'load' } });
  assert.deepEqual(a.gaussiansState, { state: 'failed', reason: 'load' });
  assert.deepEqual(a.modes, ['sbs', 'gaussians']);
  const b = parseNativeCaps({ native: true, state: 'ready', modes: ['sbs', 'gaussians'] });
  assert.equal(b.gaussiansState, undefined);
  assert.equal(parseNativeCaps({ native: true, gaussiansState: { state: '' } }).gaussiansState, undefined);
});

// The provider's degree-0 layout (14 floats, no normals, no f_rest), every splat one colour.
function degree0Ply(n, rgb) {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const hb = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${props.map((p) => `property float ${p}\n`).join('')}end_header\n`);
  const data = new Float32Array(n * 14);
  for (let i = 0; i < n; i++) {
    data[i * 14 + 2] = 1 + i / n;
    for (let k = 0; k < 3; k++) data[i * 14 + 3 + k] = (rgb[k] - 0.5) / 0.28209479177387814;
    data[i * 14 + 6] = 5;
    data[i * 14 + 10] = 1;
  }
  const u8 = new Uint8Array(hb.length + data.byteLength);
  u8.set(hb);
  u8.set(new Uint8Array(data.buffer), hb.length);
  return u8;
}

test('plyColourStats: reads f_dc by name; black and lit scenes are told apart; no verdict on a header-only PLY', () => {
  const black = plyColourStats(degree0Ply(5000, [0.01, 0.01, 0.01]));
  assert.ok(black.p99 < BLACK_SCENE_LUMA && black.samples > 1000);
  const lit = plyColourStats(degree0Ply(5000, [0.2, 0.5, 0.8]));
  assert.ok(lit.p99 > 0.4);
  assert.equal(plyColourStats(new TextEncoder().encode('ply\nformat binary_little_endian 1.0\n')), null);
});

test('native gaussians: a black scene (made from a black frame) is a "black" error, not an empty explore (web#341)', async () => {
  const meta = { focalPx: 800, w: 1024, h: 576, pivotZ: 1.5, axes: 'opencv' };
  let ply = degree0Ply(2000, [0.005, 0.005, 0.005]);
  const g = createNativeGaussiansLift({ fetch: browserFetch({ [NATIVE_GAUSSIANS_URL]: () => new Response(ply, { headers: { 'x-dxr-lift-meta': JSON.stringify(meta) } }) }) });
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'black' && e.colour.p99 < BLACK_SCENE_LUMA);
  ply = degree0Ply(2000, [0.3, 0.3, 0.3]);
  const res = await g.generateLift({ rgb: frame });
  assert.ok(res.ply instanceof ArrayBuffer);
});

// ── Explore on a cross-origin picture, and when Explore is on offer ─────────────────────────────

/** Canvases with the browser's taint rules: drawing a cross-origin source taints, and then
 *  convertToBlob refuses EVERY world while getImageData refuses all but the lift world. */
function taintCanvases({ liftWorld }) {
  const made = [];
  const refuse = () => new DOMException('tainted', 'SecurityError');
  const createCanvas = (w, h) => {
    const c = { w, h, tainted: false, px: null };
    c.getContext = () => ({
      drawImage: (src) => ((c.px = src.px), (c.tainted = !!src.crossOrigin)),
      getImageData: () => {
        if (c.tainted && !liftWorld) throw refuse();
        return { px: c.px };
      },
      putImageData: (d) => (c.px = d.px),
    });
    c.convertToBlob = async () => {
      if (c.tainted) throw refuse();
      return new Blob([c.px]);
    };
    made.push(c);
    return c;
  };
  return { createCanvas, made };
}

test('encodeFrame: a cross-origin (or file://) picture is read with getImageData in the lift world', async () => {
  const t = taintCanvases({ liftWorld: true });
  const b = await encodeFrame({ width: 4, height: 2, crossOrigin: true, px: 'PIXELS' }, { createCanvas: t.createCanvas });
  assert.equal(await b.text(), 'PIXELS');
  assert.equal(t.made.length, 2, 'encoded from a canvas of our own');
  const same = taintCanvases({ liftWorld: true });
  await encodeFrame({ width: 4, height: 2, px: 'P' }, { createCanvas: same.createCanvas });
  assert.equal(same.made.length, 1, 'a same-origin picture takes the direct path');
});

test('encodeFrame: outside the lift world a cross-origin picture is `unreadable`, not a converter failure', async () => {
  const t = taintCanvases({ liftWorld: false });
  await assert.rejects(encodeFrame({ width: 4, height: 2, crossOrigin: true, px: 'P' }, { createCanvas: t.createCanvas }), (e) => e.code === 'unreadable');
});

test('gaussiansAvailable: the task state decides, not the list of installed modes', () => {
  const caps = (state) => ({ native: true, modes: ['sbs', 'gaussians'], ...(state ? { gaussiansState: { state } } : {}) });
  for (const s of ['ready', 'warming', 'installed', 'evicted', null]) assert.equal(gaussiansAvailable(caps(s)), true, String(s));
  for (const s of ['failed', 'absent', 'incompatible', 'unlicensed', 'disabled', 'downloading']) {
    assert.equal(gaussiansAvailable(caps(s)), false, s);
    assert.equal(defaultLiftProviderFor(caps(s)), null, s);
  }
  assert.equal(gaussiansAvailable({ native: true, modes: ['sbs'] }), false);
  assert.equal(gaussiansAvailable(null), false);
});

// ── a converter that was asleep: 503 is a wait, never a failure ─────────────────────────────────

/** lift/gaussians answers 503 until `up` is called; caps report `state`. */
function sleepy(state = 'warming', coarse = 'activating') {
  const s = { posts: 0, up: false, state, coarse };
  const ply = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\n');
  s.fetch = async (url) => {
    if (url === 'displayxr-lift://caps')
      return new Response(JSON.stringify({ native: true, state: s.coarse, modes: ['sbs', 'gaussians'], gaussiansState: { state: s.state, reason: s.state === 'failed' ? 'load' : undefined } }));
    s.posts++;
    if (!s.up) return new Response('starting', { status: 503 });
    return new Response(ply, { headers: { 'x-dxr-lift-meta': JSON.stringify({ focalPx: 800, w: 1024, h: 576 }) } });
  };
  return s;
}

test('native gaussians: warming then ready -> waits, says so, and goes on by itself', async () => {
  const s = sleepy();
  const stages = [];
  const g = createNativeGaussiansLift({ fetch: s.fetch, retryMs: 5 });
  const p = g.generateLift({ rgb: frame, onProgress: (x) => stages.push(x.stage) });
  setTimeout(() => ((s.up = true), (s.state = 'ready'), (s.coarse = 'ready')), 40);
  assert.ok((await p).ply);
  assert.ok(s.posts > 2, 'asked again while it was starting');
  assert.ok(stages.includes('starting'));
});

test('native gaussians: warming then failed -> ends at once with the reason, and Explore is withdrawn', async () => {
  const s = sleepy();
  const g = createNativeGaussiansLift({ fetch: s.fetch, retryMs: 5, timeoutMs: 5000 });
  setTimeout(() => (s.state = 'failed'), 30);
  const t0 = Date.now();
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'unavailable' && e.reason === 'load');
  assert.ok(Date.now() - t0 < 2000, 'not at the timeout');
  assert.equal(gaussiansAvailable(await liftCapabilities({ fetch: s.fetch })), false);
});

test('native gaussians: never ready -> a timeout that says it was still starting; the next try asks again', async () => {
  const s = sleepy();
  const g = createNativeGaussiansLift({ fetch: s.fetch, retryMs: 5, timeoutMs: 60 });
  await assert.rejects(g.generateLift({ rgb: frame }), (e) => e.code === 'timeout' && e.starting === true);
  assert.equal(gaussiansAvailable(await liftCapabilities({ fetch: s.fetch })), true, 'warming keeps Explore on offer');
  Object.assign(s, { up: true, state: 'ready', coarse: 'ready' });
  assert.ok((await g.generateLift({ rgb: frame })).ply);
});

test('native gaussians: leaving while the converter starts aborts the wait', async () => {
  const s = sleepy();
  const ctl = new AbortController();
  const g = createNativeGaussiansLift({ fetch: s.fetch, retryMs: 5 });
  const p = g.generateLift({ rgb: frame, signal: ctl.signal });
  setTimeout(() => ctl.abort(), 20);
  await assert.rejects(p, (e) => e.code === 'aborted');
  const n = s.posts;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.posts, n, 'no request after leaving');
});

test('native gaussians: a request the browser holds while the converter starts is shown as starting; its 504 is a timeout', async () => {
  const stages = [];
  const g = createNativeGaussiansLift({
    fetch: async (url) => {
      if (url === 'displayxr-lift://caps') return new Response(JSON.stringify({ native: true, state: 'activating', modes: ['gaussians'], gaussiansState: { state: 'installed' } }));
      await new Promise((r) => setTimeout(r, 2300));
      return new Response('', { status: 504 });
    },
  });
  await assert.rejects(g.generateLift({ rgb: frame, onProgress: (x) => stages.push(x.stage) }), (e) => e.code === 'timeout' && e.status === 504);
  assert.ok(stages.includes('starting'));
});
