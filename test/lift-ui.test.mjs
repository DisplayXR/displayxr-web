// The builtin chip's auto-hide timer (js/lift/ui.js createAutoHide): DOM-free, fake timers.
// Native mode defaults it on because the browser's lift crop weaves anything inside the element's
// rect — the chip included (docs/lift.md § Chrome over the tile).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutoHide } from '../js/lift/ui.js';

function rig(ms = 2500) {
  const timers = new Map();
  let id = 0;
  const flips = [];
  const a = createAutoHide({
    ms,
    onChange: (v) => flips.push(v),
    setTimer: (fn, t) => (timers.set(++id, { fn, t }), id),
    clearTimer: (i) => timers.delete(i),
  });
  const fire = () => {
    const all = [...timers.values()];
    timers.clear();
    for (const t of all) t.fn();
  };
  return { a, flips, timers, fire };
}

test('chip auto-hide: hides after the quiet period, pointer activity shows it and restarts the timer', () => {
  const { a, flips, timers, fire } = rig();
  assert.equal(a.enabled, true);
  a.poke(); // mount
  assert.equal(a.visible, true);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].t, 2500);
  fire();
  assert.equal(a.visible, false);
  assert.deepEqual(flips, [false]);
  a.poke(); // pointermove over the element
  assert.equal(a.visible, true);
  assert.equal(timers.size, 1, 'one timer at a time');
  a.poke(); // more activity restarts, never stacks
  assert.equal(timers.size, 1);
  fire();
  assert.equal(a.visible, false);
  assert.deepEqual(flips, [false, true, false]);
});

test('chip auto-hide: keyboard focus pins it visible; releasing re-arms', () => {
  const { a, timers, fire } = rig();
  a.poke();
  fire();
  assert.equal(a.visible, false);
  a.hold(true); // focusin on a chip button
  assert.equal(a.visible, true);
  assert.equal(timers.size, 0, 'no countdown while focused');
  a.poke(); // activity while focused does not arm a hide either
  assert.equal(timers.size, 0);
  a.hold(false); // focus left the chip
  assert.equal(timers.size, 1);
  fire();
  assert.equal(a.visible, false);
});

test('chip auto-hide: 0 disables it (web-path default) — always visible, no timers', () => {
  const { a, timers, flips } = rig(0);
  assert.equal(a.enabled, false);
  a.poke();
  a.hold(false);
  assert.equal(a.visible, true);
  assert.equal(timers.size, 0);
  assert.deepEqual(flips, []);
});

test('chip auto-hide: dispose stops a pending hide', () => {
  const { a, timers } = rig();
  a.poke();
  a.dispose();
  assert.equal(timers.size, 0);
  assert.equal(a.visible, true);
});

// ── the input shield: explore drags / clicks must never reach the page's player ───────────────
import { shieldInput, SHIELDED_EVENTS } from '../js/lift/ui.js';

function fakeTarget() {
  const ls = new Map();
  return {
    ls,
    addEventListener: (t, f, o) => ls.set(t, { f, o }),
    removeEventListener: (t) => ls.delete(t),
  };
}
function fakeEvent(type, cancelable = true) {
  return { type, cancelable, stopped: false, prevented: false, stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; } };
}

test('input shield: pointer/mouse/click/touch on the explore overlay stop propagating and are prevented', () => {
  const t = fakeTarget();
  const off = shieldInput(t);
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'click', 'mousedown', 'mouseup', 'dblclick', 'touchstart', 'touchmove', 'touchend']) {
    assert.ok(t.ls.has(type), `${type} shielded`);
    const e = fakeEvent(type);
    t.ls.get(type).f(e);
    assert.equal(e.stopped, true, `${type} does not reach the player`);
    assert.equal(e.prevented, true, `${type} default prevented`);
  }
  assert.equal(t.ls.get('touchstart').o.passive, false, 'touch listeners can preventDefault');
  assert.ok(!SHIELDED_EVENTS.includes('contextmenu'), "the browser's Convert-to-3D menu still opens");
  assert.ok(!SHIELDED_EVENTS.includes('wheel'), 'page scroll untouched');
  off();
  assert.equal(t.ls.size, 0);
});

test('input shield: the chip variant stops propagation only; isActive gates it', () => {
  const t = fakeTarget();
  shieldInput(t, { preventDefault: false });
  const e = fakeEvent('click');
  t.ls.get('click').f(e);
  assert.equal(e.stopped, true);
  assert.equal(e.prevented, false, 'button clicks / focus keep their default');
  let on = false;
  const t2 = fakeTarget();
  shieldInput(t2, { isActive: () => on });
  const e2 = fakeEvent('click');
  t2.ls.get('click').f(e2);
  assert.equal(e2.stopped, false);
  on = true;
  t2.ls.get('click').f(e2);
  assert.equal(e2.stopped, true);
});

import { chipLayout } from '../js/lift/ui.js';

const on = (L) => Object.entries(L).filter(([k, v]) => v && k !== 'label').map(([k]) => k).sort();

test('chip: a picture shows exactly ↓ SOG + Exit in explore — no Explore / Resume / "3D" label', () => {
  const L = chipLayout('explore', { kind: 'still', canDownload: true });
  assert.deepEqual(on(L), ['exit', 'sog']);
  assert.equal(L.label, false, 'no "3D" label');
  // while it converts: the progress/note line + Exit
  for (const s of ['loading', 'freezing', 'lifting']) {
    const B = chipLayout(s, { kind: 'still', canDownload: true });
    assert.deepEqual(on(B), ['exit'], s);
    assert.equal(B.label, true, `${s}: progress line`);
  }
  assert.deepEqual(on(chipLayout('error', { kind: 'still', canDownload: true })), ['exit']);
});

test('chip: a video keeps the vetted layout (live: Explore + Exit; explore: ↓ SOG + Resume + Exit)', () => {
  assert.deepEqual(on(chipLayout('live', { kind: 'video', canDownload: true })), ['exit', 'explore']);
  assert.deepEqual(on(chipLayout('explore', { kind: 'video', canDownload: true })), ['exit', 'resume', 'sog']);
  assert.deepEqual(on(chipLayout('lifting', { kind: 'video', canDownload: true })), []);
  assert.equal(chipLayout('live', { kind: 'video' }).label, true);
});

test('chipLayout: a native lift waiting for the converter shows the label (spinner) + Exit, no Explore', () => {
  const on = (L) => Object.keys(L).filter((k) => L[k]).sort();
  assert.deepEqual(on(chipLayout('live', { kind: 'video', canDownload: true, waiting: true })), ['exit', 'label']);
  assert.deepEqual(on(chipLayout('live', { kind: 'video', canDownload: true, waiting: false })), ['exit', 'explore', 'label']);
  // waiting only matters while live
  assert.deepEqual(on(chipLayout('explore', { kind: 'video', canDownload: true, waiting: true })), on(chipLayout('explore', { kind: 'video', canDownload: true })));
});

test('chipLayout: no converter makes Gaussians -> no Explore on a live video (web#341)', () => {
  const on = (L) => Object.keys(L).filter((k) => L[k]).sort();
  assert.deepEqual(on(chipLayout('live', { kind: 'video', canDownload: true, canExplore: false })), ['exit', 'label']);
  assert.deepEqual(on(chipLayout('live', { kind: 'video', canDownload: true, canExplore: true })), ['exit', 'explore', 'label']);
  // Omitted keeps the old behaviour (a caller that never says).
  assert.equal(chipLayout('live', { kind: 'video' }).explore, true);
});

test('chipLayout: a converter that failed -> Explore is hidden, never greyed out', () => {
  // A leftover reason from an older caller changes nothing.
  const L = chipLayout('live', { kind: 'video', canDownload: true, canExplore: false, exploreReason: 'x' });
  assert.equal(L.explore, false);
  assert.equal('exploreBlocked' in L, false);
});

// ── the waiting hold: "Starting 3D…" stays on screen until the converter is READY ──────────────
// A conversion asked for while the runtime's converter warms shows nothing converted for seconds;
// the chip is the only sign that it is coming, so it must not auto-hide in that time.

test('chip auto-hide: holds are per reason — the waiting hold survives focus leaving the chip', () => {
  const { a, timers, fire } = rig();
  a.poke();
  a.hold(true, 'waiting');
  assert.equal(a.held, true);
  assert.equal(timers.size, 0, 'no countdown while waiting');
  a.hold(true); // keyboard focus on a chip button
  a.hold(false); // focus left: the waiting hold still pins it
  assert.equal(a.held, true);
  assert.equal(timers.size, 0);
  assert.equal(a.visible, true);
  a.hold(false, 'waiting'); // READY: the quiet-period countdown starts only now
  assert.equal(a.held, false);
  assert.equal(timers.size, 1);
  fire();
  assert.equal(a.visible, false);
});

import { mock } from 'node:test';
import { createChip, FAILURE_LABELS, failureLabel, WAITING_LABEL } from '../js/lift/ui.js';

/** The handful of DOM createChip touches: elements, classList, listeners, a document. */
function chipDom() {
  const mkEl = (tag) => {
    const cls = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      hidden: false,
      textContent: '',
      title: '',
      attrs: {},
      ls: new Map(),
      classList: {
        add: (c) => cls.add(c),
        remove: (c) => cls.delete(c),
        toggle: (c, on) => ((on === undefined ? !cls.has(c) : on) ? cls.add(c) : cls.delete(c)),
        contains: (c) => cls.has(c),
      },
      set className(v) {
        cls.clear();
        String(v).split(/\s+/).filter(Boolean).forEach((c) => cls.add(c));
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      append(...c) {
        this.children.push(...c);
      },
      remove() {},
      contains: () => false,
      addEventListener(t, f) {
        this.ls.set(t, f);
      },
      removeEventListener(t) {
        this.ls.delete(t);
      },
    };
    return el;
  };
  const doc = { createElement: mkEl, addEventListener() {}, removeEventListener() {} };
  const root = mkEl('shadow');
  root.ownerDocument = doc;
  return { doc, root };
}

function mountChip() {
  const { doc, root } = chipDom();
  const prev = globalThis.document;
  globalThis.document = doc;
  const chip = createChip(root, { kind: 'video', onExplore() {}, onResume() {}, onExit() {} }, { autoHideMs: 2500, activityRect: () => null });
  const label = chip.el.children[0];
  const shown = () => !chip.el.classList.contains('autohidden');
  const restore = () => {
    chip.dispose();
    globalThis.document = prev;
  };
  return { chip, label, shown, restore };
}

test('chip: while the converter is waiting the chip stays visible past the auto-hide time; after READY it hides normally', (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const { chip, label, shown, restore } = mountChip();
  t.after(restore);
  chip.setWaiting(true); // lift.js right after createChip, before the machine reaches live
  chip.setState('live');
  assert.equal(label.textContent, WAITING_LABEL);
  mock.timers.tick(2600);
  assert.equal(shown(), true, 'still visible after 2.5 s while waiting');
  mock.timers.tick(60_000);
  assert.equal(shown(), true, 'still visible a minute later while waiting');
  chip.setWaiting(false); // READY
  assert.notEqual(label.textContent, WAITING_LABEL);
  assert.equal(shown(), true, 'READY is feedback: shown at once');
  mock.timers.tick(2400);
  assert.equal(shown(), true);
  mock.timers.tick(200);
  assert.equal(shown(), false, 'hides 2.5 s after READY');
});

test('chip: a converter that could not start — spinner stops, the reason is held visible, Explore hidden; waiting / READY clear it', (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const { chip, label, shown, restore } = mountChip();
  t.after(restore);
  const [, bExplore, , , bExit] = chip.el.children;
  chip.setWaiting(true);
  chip.setState('live');
  assert.equal(label.classList.contains('waiting'), true);
  chip.setWaiting(false); // lift.js's order on setLiftState('unavailable', 'download')
  chip.setFailure(failureLabel('download'));
  assert.equal(label.textContent, FAILURE_LABELS.download);
  assert.equal(label.classList.contains('waiting'), false, 'no spinner');
  assert.equal(label.hidden, false);
  assert.equal(bExplore.hidden, true);
  assert.equal(bExit.hidden, false);
  mock.timers.tick(60_000);
  assert.equal(shown(), true, 'still visible a minute later');

  chip.setWaiting(true); // a fresh attempt
  chip.setFailure(null);
  assert.equal(label.textContent, WAITING_LABEL);
  mock.timers.tick(60_000);
  assert.equal(shown(), true, 'the waiting hold took over');

  chip.setWaiting(false);
  chip.setFailure(failureLabel('timeout'));
  assert.equal(label.textContent, FAILURE_LABELS.timeout);
  chip.setFailure(null); // READY by itself
  assert.equal(label.textContent, '3D');
  assert.equal(bExplore.hidden, false);
  assert.equal(chip.el.classList.contains('failed'), false);
  mock.timers.tick(2600);
  assert.equal(shown(), false, 'hides as usual again');
});

test('failureLabel: one text per reason, none without a reason, a general one for a reason this bundle does not know', () => {
  assert.equal(new Set(['download', 'failed', 'timeout'].map(failureLabel)).size, 3);
  for (const none of [undefined, null, '', 3]) assert.equal(failureLabel(none), null);
  for (const odd of ['later', 'toString']) assert.match(failureLabel(odd), /^3D unavailable: /);
});

test('chip: a failed lift releases the waiting hold (the error chip then auto-hides)', (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const { chip, shown, restore } = mountChip();
  t.after(restore);
  chip.setWaiting(true);
  chip.setState('live');
  mock.timers.tick(5000);
  assert.equal(shown(), true);
  chip.setState('error');
  mock.timers.tick(2600);
  assert.equal(shown(), false);
});

test('chip: without a wait the chip auto-hides as before (visible at mount, gone after 2.5 s)', (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const { chip, shown, restore } = mountChip();
  t.after(restore);
  chip.setState('live');
  mock.timers.tick(2600);
  assert.equal(shown(), false);
});
