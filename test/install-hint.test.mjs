// installHint(): the opt-in "View in 3D" chip (js/inline3d-install-hint.js). Shown only in the 2D
// fallback (inline3DAvailable() false), never inside the DisplayXR Browser, and a close is
// remembered. A tiny recording DOM, not jsdom — what is asserted is whether a chip exists and
// what its link says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installHint } from '../js/inline3d.js';
import { INSTALL_HINT_STORAGE_KEY, installHintHref } from '../js/inline3d-install-hint.js';

class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.style = {};
    this.attrs = {};
    this.listeners = {};
    this.textContent = '';
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  appendChild(c) {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  remove() {
    if (!this.parentNode) return;
    const p = this.parentNode;
    p.children = p.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click || []) fn({ preventDefault() {} });
  }
}

const saved = {};
const GLOBALS = ['document', 'window', 'navigator', 'location', 'localStorage'];

/** A 2D-fallback page by default; `{ displayxr: true }` adds what the DisplayXR Browser exposes. */
function installPage({ displayxr = false, storage = 'memory', href = 'https://example.com/demo?a=1&b=2' } = {}) {
  for (const k of GLOBALS) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  const body = new El('body');
  const document = { body, createElement: (t) => new El(t) };
  const window = displayxr ? { XRDisplayLayer: function XRDisplayLayer() {} } : {};
  const navigator = displayxr ? { xr: {} } : {};
  const map = new Map();
  const store =
    storage === 'memory'
      ? { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) }
      : {
          getItem() {
            throw new Error('SecurityError');
          },
          setItem() {
            throw new Error('SecurityError');
          },
        };
  const defs = { document, window, navigator, location: { href }, localStorage: store };
  for (const [k, v] of Object.entries(defs)) {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  return { body, map };
}

function restore() {
  for (const k of GLOBALS) {
    if (saved[k]) Object.defineProperty(globalThis, k, saved[k]);
    else delete globalThis[k];
  }
}

const chips = (body) => body.children.filter((c) => c.getAttribute('data-dxr-install-hint') !== null);

test('install hint: never shown inside the DisplayXR Browser', () => {
  const { body } = installPage({ displayxr: true });
  try {
    let shown = 0;
    const h = installHint({ onShow: () => shown++ });
    assert.equal(h.shown, false);
    assert.equal(chips(body).length, 0);
    assert.equal(shown, 0);
    h.remove(); // harmless
  } finally {
    restore();
  }
});

test('install hint: shown in the 2D fallback, bottom-right by default, a link that opens a new tab', () => {
  const { body } = installPage();
  try {
    let shown = 0;
    const h = installHint({ onShow: () => shown++ });
    assert.equal(h.shown, true);
    assert.equal(shown, 1);
    const [chip] = chips(body);
    assert.ok(chip);
    assert.equal(h.element, chip);
    assert.match(chip.style.cssText, /position:fixed;bottom:var\(--dxr-hint-y,12px\);right:var\(--dxr-hint-x,12px\);z-index:var\(--dxr-hint-z,900\)/);
    assert.doesNotMatch(chip.style.cssText, /animation|transition/);
    const [link, close] = chip.children;
    assert.equal(link.tagName, 'A');
    assert.equal(link.textContent, 'View in 3D');
    assert.equal(link.target, '_blank');
    assert.equal(link.rel, 'noopener');
    assert.ok(link.getAttribute('aria-label'));
    assert.equal(close.tagName, 'BUTTON');
    assert.equal(close.type, 'button');
    assert.ok(close.getAttribute('aria-label'));
    h.remove();
    assert.equal(chips(body).length, 0);
  } finally {
    restore();
  }
});

test('install hint: href carries from=<encoded page URL>; href, text and position can be overridden', () => {
  const page = 'https://example.com/demo?a=1&b=2';
  const { body } = installPage({ href: page });
  try {
    const h = installHint();
    assert.equal(h.element.children[0].href, `https://displayxr.org/get?from=${encodeURIComponent(page)}`);
    assert.equal(installHintHref('x y'), 'https://displayxr.org/get?from=x%20y');
    h.remove();
    const o = installHint({ href: 'https://example.org/get', text: 'See it in 3D', position: 'top-left' });
    assert.equal(o.element.children[0].href, 'https://example.org/get');
    assert.equal(o.element.children[0].textContent, 'See it in 3D');
    assert.match(o.element.style.cssText, /top:var\(--dxr-hint-y,12px\);left:var\(--dxr-hint-x,12px\)/);
    o.remove();
    const bad = installHint({ position: 'middle' });
    assert.match(bad.element.style.cssText, /bottom:var\(--dxr-hint-y,12px\);right:var\(--dxr-hint-x,12px\)/, 'unknown position falls back to the default');
    bad.remove();
    assert.equal(chips(body).length, 0);
  } finally {
    restore();
  }
});

test('install hint: one click on close dismisses it, and it stays dismissed', () => {
  const { body, map } = installPage();
  try {
    let dismissed = 0;
    const h = installHint({ onDismiss: () => dismissed++ });
    h.element.children[1].click();
    assert.equal(dismissed, 1);
    assert.equal(chips(body).length, 0);
    assert.equal(map.get(INSTALL_HINT_STORAGE_KEY), '1');
    const again = installHint();
    assert.equal(again.shown, false, 'a later page load does not show it again');
    assert.equal(chips(body).length, 0);
  } finally {
    restore();
  }
});

test('install hint: remove() alone does not record a dismissal', () => {
  const { map } = installPage();
  try {
    installHint().remove();
    assert.equal(map.has(INSTALL_HINT_STORAGE_KEY), false);
    const again = installHint();
    assert.equal(again.shown, true);
    again.remove();
  } finally {
    restore();
  }
});

test('install hint: throwing storage is tolerated (shown, and close still works for this view)', () => {
  const { body } = installPage({ storage: 'throws' });
  try {
    const h = installHint();
    assert.equal(h.shown, true);
    h.element.children[1].click();
    assert.equal(chips(body).length, 0);
  } finally {
    restore();
  }
});

test('install hint: offset and zIndex reach the style; bad values fall back', () => {
  const { body } = installPage();
  try {
    installHint({ position: 'bottom-left', offset: { x: 20, y: 'calc(56px + env(safe-area-inset-bottom))' }, zIndex: 40 });
    const css = chips(body)[0].style.cssText;
    assert.match(css, /bottom:var\(--dxr-hint-y,calc\(56px \+ env\(safe-area-inset-bottom\)\)\)/);
    assert.match(css, /left:var\(--dxr-hint-x,20px\)/);
    assert.match(css, /z-index:var\(--dxr-hint-z,40\)/);
  } finally {
    restore();
  }
  const page = installPage();
  try {
    installHint({ offset: { x: 'x;color:red', y: NaN }, zIndex: 'high' });
    const css = chips(page.body)[0].style.cssText;
    assert.match(css, /bottom:var\(--dxr-hint-y,12px\);right:var\(--dxr-hint-x,12px\);z-index:var\(--dxr-hint-z,900\)/);
    assert.doesNotMatch(css, /color:red/);
  } finally {
    restore();
  }
});
