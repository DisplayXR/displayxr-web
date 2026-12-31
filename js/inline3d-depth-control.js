// inline3d-depth-control.js — `@displayxr/inline3d/depth-control`: let the visitor set the 3D depth.
//
//   import { addDepthControl } from '@displayxr/inline3d/depth-control';
//   addDepthControl(wall);                       // a "..." button: 3D depth, Restore 3D defaults
//
//   import { depthSetting } from '@displayxr/inline3d/depth-control';
//   const depth = depthSetting(wall);            // the same without the SDK's UI
//   depth.set(0.6); depth.reset(); depth.on('change', (e) => …);
//
// OPT-IN. A page that never imports this has no button and applies no remembered value.
//
// ONE VALUE for the site: every scene the page renders (models, splats, addScene windows) is scaled
// together, on top of the depth its author gave it, through the core's `wall.setDepthScale()`. It
// is remembered in localStorage for this origin; other open tabs of the site follow. Photos and
// videos are not scaled (their depth is in the picture), so the button shows only while there is a
// rendered scene in 3D: `wall.depthScaleAvailable`.
//
// STYLING. Inline styles only (set through the CSSOM, so a strict Content-Security-Policy is
// fine), with custom properties for what a page usually changes, and `data-part` on every element.

export const DEPTH_STORAGE_KEY = 'dxr-3d-depth';
/** The depth as authored. */
export const DEPTH_DEFAULT = 1;

const TAG = '[inline3d/depth-control]';
const POSITIONS = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
const DEFAULT_Z = 900; // as installHint: above page chrome, below the usual modal layers

/** The one setting per wall, so a button and a page's own slider move together. */
const settings = new WeakMap();

function storage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // private mode, a sandboxed iframe: the value lasts for this page view
  }
}

/** A stored value as a depth, or null when there is none or it is not one. */
export function parseStoredDepth(v) {
  if (typeof v !== 'string' || !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function checkDepth(v, what) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new RangeError(`${TAG} ${what} takes a finite number >= 0, 1 = as authored (got ${String(v)}).`);
  }
  return v;
}

/**
 * The visitor's 3D depth on this wall, without UI. The first call applies the remembered value; a
 * second call for the same wall returns the same object (its options are then the first call's).
 * On an unsupported wall it works and changes nothing on screen.
 */
export function depthSetting(wall, { storageKey = DEPTH_STORAGE_KEY, remember = true } = {}) {
  if (!wall || typeof wall !== 'object') throw new TypeError(`${TAG} the first argument is the wall from createInline3D().`);
  const known = settings.get(wall);
  if (known) return known;

  const live = wall.supported && typeof wall.setDepthScale === 'function' ? wall : null;
  const listeners = new Set();
  let value = DEPTH_DEFAULT;
  let available = !!live && live.depthScaleAvailable;

  const emit = () => {
    const e = { type: 'change', value, available, isDefault: value === DEPTH_DEFAULT };
    for (const cb of [...listeners]) {
      try {
        cb(e);
      } catch (err) {
        console.error(`${TAG} change listener threw`, err);
      }
    }
  };
  const save = () => {
    if (!remember) return;
    try {
      // The default is stored as nothing: only a visitor who changed it leaves an entry.
      if (value === DEPTH_DEFAULT) storage()?.removeItem(storageKey);
      else storage()?.setItem(storageKey, String(value));
    } catch {
      /* storage full or refused: this page view only */
    }
  };
  // The wall reports back through `depthscalechange` (below), which is what tells the listeners:
  // a page that calls wall.setDepthScale() itself is seen here too.
  const apply = (v) => {
    if (v === value) return;
    if (live) live.setDepthScale(v);
    if (value !== v) {
      value = v;
      emit();
    }
  };

  const unbind = [];
  if (live) {
    unbind.push(
      live.on('depthscalechange', (e) => {
        if (e.scale === value && e.available === available) return;
        value = e.scale;
        available = e.available;
        emit();
      }),
    );
  }
  if (remember) {
    let stored = null;
    try {
      stored = parseStoredDepth(storage()?.getItem(storageKey));
    } catch {
      stored = null;
    }
    if (stored !== null) apply(stored);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      // Another tab of this site changed it. `key` null = localStorage.clear().
      const onStorage = (e) => {
        if (e.key !== null && e.key !== storageKey) return;
        apply((e.key === null ? null : parseStoredDepth(e.newValue)) ?? DEPTH_DEFAULT);
      };
      window.addEventListener('storage', onStorage);
      unbind.push(() => window.removeEventListener('storage', onStorage));
    }
  }

  const setting = {
    /** 1 = as authored. */
    get value() {
      return value;
    },
    get isDefault() {
      return value === DEPTH_DEFAULT;
    },
    /** True while a change is visible: a rendered scene is on the page, in 3D. */
    get available() {
      return available;
    },
    set(v) {
      apply(checkDepth(v, 'set()'));
      save();
    },
    reset() {
      apply(DEPTH_DEFAULT);
      save();
    },
    on(type, cb) {
      if (type !== 'change' || typeof cb !== 'function') throw new TypeError(`${TAG} on() takes ('change', function).`);
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    /** Stop listening. The depth in force stays; the remembered value stays. */
    dispose() {
      for (const off of unbind.splice(0)) off();
      listeners.clear();
      settings.delete(wall);
    },
  };
  settings.set(wall, setting);
  return setting;
}

// ── the ready-made button ────────────────────────────────────────────────────────────────────

const DEFAULT_LABELS = {
  button: '3D settings',
  depth: '3D depth',
  reset: 'Restore 3D defaults',
};

function len(v, fallback) {
  if (typeof v === 'number' && Number.isFinite(v)) return `${v}px`;
  if (typeof v === 'string' && v.trim() && !/[;{}]/.test(v)) return v.trim();
  return fallback;
}

const FG = 'var(--dxr-depth-fg,#fff)';
const BG = 'var(--dxr-depth-bg,rgba(24,24,28,0.92))';
const EDGE = '1px solid var(--dxr-depth-border,rgba(255,255,255,0.28))';
const FONT = 'font:500 13px/1.3 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif';

function rootCss(position, offset, zIndex, inside) {
  const [v, h] = position.split('-');
  return [
    `position:${inside ? 'absolute' : 'fixed'}`,
    `${v}:var(--dxr-depth-y,${len(offset.y, '12px')})`,
    `${h}:var(--dxr-depth-x,${len(offset.x, '12px')})`,
    `z-index:var(--dxr-depth-z,${Number.isFinite(zIndex) ? Math.round(zIndex) : DEFAULT_Z})`,
    'display:none',
    `flex-direction:${v === 'bottom' ? 'column-reverse' : 'column'}`,
    `align-items:${h === 'right' ? 'flex-end' : 'flex-start'}`,
    'gap:6px',
    FONT,
    `color:${FG}`,
  ].join(';');
}
// 44px: a finger's target on a tablet. No `all:unset`, so the browser's focus ring stays.
const BUTTON_CSS = `cursor:pointer;box-sizing:border-box;width:44px;height:44px;padding:0;margin:0;font:inherit;font-size:20px;line-height:1;color:${FG};background:${BG};border:${EDGE};border-radius:999px`;
const PANEL_CSS = `display:none;box-sizing:border-box;width:240px;max-width:calc(100vw - 24px);padding:12px;margin:0;background:${BG};border:${EDGE};border-radius:12px;color:${FG}`;
const ROW_CSS = 'display:flex;justify-content:space-between;gap:12px;margin:0 0 6px';
const SLIDER_CSS = 'display:block;box-sizing:border-box;width:100%;height:28px;margin:0 0 8px;cursor:pointer;touch-action:none;accent-color:var(--dxr-depth-accent,#7ab8ff)';
const RESET_CSS = `cursor:pointer;display:block;box-sizing:border-box;width:100%;min-height:36px;margin:0;padding:6px 10px;font:inherit;color:${FG};background:transparent;border:${EDGE};border-radius:8px`;

/** One "..." button per container and wall: a second call returns the first one's handle. */
const controls = new WeakMap();

/**
 * Add the "..." button with "3D depth" and "Restore 3D defaults". It is there only while a
 * rendered scene is on the page in 3D, so in a 2D browser nothing appears.
 */
export function addDepthControl(wall, opts = {}) {
  const { min = 0.1, max = 1, step = 0.1, storageKey, remember } = opts;
  checkDepth(min, 'min');
  checkDepth(max, 'max');
  if (!(max > min)) throw new RangeError(`${TAG} max must be greater than min (got ${min} to ${max}).`);
  if (typeof step !== 'number' || !(step > 0)) throw new RangeError(`${TAG} step must be greater than 0 (got ${String(step)}).`);
  if (opts.position !== undefined && !POSITIONS.includes(opts.position)) {
    throw new Error(`${TAG} position must be ${POSITIONS.map((p) => `'${p}'`).join(', ')} (got ${String(opts.position)}).`);
  }
  const setting = depthSetting(wall, { ...(storageKey !== undefined ? { storageKey } : {}), ...(remember !== undefined ? { remember } : {}) });
  const parent = opts.container || (typeof document !== 'undefined' ? document.body : null);
  if (!parent) return { setting, element: null, shown: false, open() {}, close() {}, remove() {} };
  const byParent = controls.get(wall) || new WeakMap();
  controls.set(wall, byParent);
  if (byParent.has(parent)) return byParent.get(parent);

  const labels = { ...DEFAULT_LABELS, ...(opts.labels || {}) };
  const el = (tag, part, css) => {
    const e = document.createElement(tag);
    e.setAttribute('data-part', part);
    e.style.cssText = css;
    return e;
  };
  const position = opts.position || 'bottom-right';
  const root = el('div', 'root', rootCss(position, opts.offset || {}, opts.zIndex, !!opts.container));
  root.setAttribute('data-dxr-depth-control', '');
  root.setAttribute('data-inline3d-overlay', ''); // a browser without draw-order occlusion needs it
  if (typeof opts.className === 'string' && opts.className) root.className = opts.className;

  const button = el('button', 'button', BUTTON_CSS);
  button.type = 'button';
  button.textContent = '\u22ef';
  button.title = labels.button;
  button.setAttribute('aria-label', labels.button);
  button.setAttribute('aria-expanded', 'false');

  const panel = el('div', 'panel', PANEL_CSS);
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', labels.button);
  const row = el('div', 'row', ROW_CSS);
  const name = el('span', 'label', '');
  name.textContent = labels.depth;
  const readout = el('span', 'value', 'font-variant-numeric:tabular-nums');
  row.appendChild(name);
  row.appendChild(readout);
  const slider = el('input', 'slider', SLIDER_CSS);
  slider.type = 'range';
  // In percent, so the steps are whole numbers and the slider has no float drift.
  const pct = (v) => Math.round(v * 100);
  slider.min = String(pct(min));
  slider.max = String(pct(max));
  slider.step = String(step * 100);
  slider.setAttribute('aria-label', labels.depth);
  const reset = el('button', 'reset', RESET_CSS);
  reset.type = 'button';
  reset.textContent = labels.reset;
  panel.appendChild(row);
  panel.appendChild(slider);
  panel.appendChild(reset);
  root.appendChild(button);
  root.appendChild(panel);

  let isOpen = false;
  let removed = false;
  const setOpen = (v) => {
    isOpen = v && setting.available && !removed;
    panel.style.display = isOpen ? 'block' : 'none';
    button.setAttribute('aria-expanded', String(isOpen));
  };
  const render = () => {
    const text = `${pct(setting.value)}%`;
    slider.value = String(pct(setting.value));
    slider.setAttribute('aria-valuetext', text);
    readout.textContent = text;
    reset.disabled = setting.isDefault;
    reset.style.opacity = setting.isDefault ? '0.5' : '1';
    root.style.display = setting.available ? 'flex' : 'none';
    if (!setting.available && isOpen) setOpen(false);
  };

  button.addEventListener('click', () => setOpen(!isOpen));
  slider.addEventListener('input', () => setting.set(Number(slider.value) / 100));
  reset.addEventListener('click', () => setting.reset());
  // Inside a tile's container the page's (or the viewer's) own drag, wheel and key handling must
  // not see what is meant for the control.
  for (const type of ['pointerdown', 'wheel', 'dblclick', 'keydown']) {
    root.addEventListener(
      type,
      (e) => {
        if (type === 'keydown' && e.key === 'Escape' && isOpen) {
          setOpen(false);
          button.focus?.();
        }
        e.stopPropagation?.();
      },
      type === 'wheel' ? { passive: true } : undefined,
    );
  }
  const onOutside = (e) => {
    if (isOpen && !root.contains(e.target)) setOpen(false);
  };
  document.addEventListener?.('pointerdown', onOutside, true);
  const off = setting.on('change', render);
  render();
  parent.appendChild(root);

  const handle = {
    setting,
    element: root,
    /** Whether the button is on screen now. */
    get shown() {
      return !removed && setting.available;
    },
    open: () => setOpen(true),
    close: () => setOpen(false),
    /** Take the button away. The depth in force and the remembered value stay. */
    remove() {
      if (removed) return;
      setOpen(false);
      removed = true;
      off();
      document.removeEventListener?.('pointerdown', onOutside, true);
      root.remove();
      byParent.delete(parent);
    },
  };
  byParent.set(parent, handle);
  return handle;
}
