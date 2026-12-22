// Space resets the focus of the window under the pointer, but never eats a space being typed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFocusGestures } from '../js/inline3d-splat-shared.js';

function setup(t) {
  const page = new EventTarget();
  const canvas = new EventTarget();
  canvas.tagName = 'CANVAS';
  const saved = {};
  for (const [k, v] of Object.entries({
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page),
    document: { activeElement: null },
  })) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  let resets = 0;
  const off = bindFocusGestures(canvas, { onDoubleClick: () => false, onReset: () => resets++ });
  t.after(() => {
    off();
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });
  const space = (target, inner) => {
    const e = new Event('keydown', { cancelable: true });
    Object.defineProperties(e, {
      code: { value: 'Space' },
      key: { value: ' ' },
      target: { value: target },
      composedPath: { value: () => [inner || target] },
    });
    const before = resets;
    page.dispatchEvent(e);
    return { reset: resets > before, prevented: e.defaultPrevented };
  };
  return { canvas, space, hover: () => canvas.dispatchEvent(new Event('pointerenter')) };
}

const ACTS = { reset: true, prevented: true };
const IGNORED = { reset: false, prevented: false };

test('Space over the window resets the focus', (t) => {
  const { space, hover } = setup(t);
  assert.deepEqual(space({ tagName: 'BODY' }), IGNORED, 'not hovered');
  hover();
  assert.deepEqual(space({ tagName: 'BODY' }), ACTS);
});

test('Space on the focused canvas resets, even inside a contenteditable page', (t) => {
  const { canvas, space } = setup(t);
  document.activeElement = canvas;
  canvas.isContentEditable = true;
  assert.deepEqual(space(canvas), ACTS);
});

test('Space typed in a field is left alone while the window is hovered', (t) => {
  const { space, hover } = setup(t);
  hover();
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'input']) {
    assert.deepEqual(space({ tagName }), IGNORED, tagName);
  }
  assert.deepEqual(space({ tagName: 'DIV', isContentEditable: true }), IGNORED, 'contenteditable');
  assert.deepEqual(space({ tagName: 'MY-BAR' }, { tagName: 'INPUT' }), IGNORED, 'field in a shadow root');
});
