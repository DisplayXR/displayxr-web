// inline3d-install-hint.js — the opt-in "View in 3D" chip for the 2D fallback.
//
// A page made for spatial-display owners (a demo, a showcase app) can call installHint() to put
// one small chip in a corner, linking to where the DisplayXR Browser is installed. It is a
// guideline, not a guardrail: the SDK never shows it by default, never blocks or clamps anything,
// and it is only ever shown where the page is ALREADY in 2D.
//
// "Already in 2D" is the SDK's own up-front gate, inline3DAvailable() — injected by inline3d.js
// rather than imported, so this module imports nothing and there is no cycle. Inside the
// DisplayXR Browser that gate is true and the chip never appears.
//
// One click on its close button hides it for good on this origin (localStorage). Storage that is
// unavailable (private mode, a sandboxed iframe, a throwing getter) just means the dismissal
// lasts for this page view.

export const INSTALL_HINT_STORAGE_KEY = 'dxr-install-hint-dismissed';
export const INSTALL_HINT_BASE_URL = 'https://displayxr.org/get';
const POSITIONS = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
// Below the usual modal / fullscreen layers (modal libraries sit around 1000-1400), above ordinary
// page chrome. A page that needs it elsewhere passes zIndex, or sets --dxr-hint-z in CSS.
const DEFAULT_Z = 900;

// A length for the offset: a number is pixels, a string is any CSS length (e.g.
// 'calc(56px + env(safe-area-inset-bottom))'). Anything else falls back.
function len(v, fallback) {
  if (typeof v === 'number' && Number.isFinite(v)) return `${v}px`;
  if (typeof v === 'string' && v.trim() && !/[;{}]/.test(v)) return v.trim();
  return fallback;
}

function storage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function isDismissed() {
  try {
    return storage()?.getItem(INSTALL_HINT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberDismissed() {
  try {
    storage()?.setItem(INSTALL_HINT_STORAGE_KEY, '1');
  } catch {
    /* storage unavailable: dismissed for this page view only */
  }
}

/** The default link: the install page, told which page sent the visitor. */
export function installHintHref(pageUrl) {
  let from = pageUrl;
  if (from === undefined) {
    try {
      from = typeof location !== 'undefined' ? location.href : '';
    } catch {
      from = '';
    }
  }
  return `${INSTALL_HINT_BASE_URL}?from=${encodeURIComponent(String(from || ''))}`;
}

function css(position, offset = {}, zIndex) {
  const [v, h] = position.split('-');
  const y = len(offset.y, '12px');
  const x = len(offset.x, '12px');
  const z = Number.isFinite(zIndex) ? Math.round(zIndex) : DEFAULT_Z;
  return [
    'position:fixed',
    // Page CSS can move or re-layer the chip without options: --dxr-hint-x / -y / -z.
    `${v}:var(--dxr-hint-y,${y})`,
    `${h}:var(--dxr-hint-x,${x})`,
    `z-index:var(--dxr-hint-z,${z})`,
    'display:inline-flex',
    'align-items:center',
    'gap:2px',
    'max-width:calc(100vw - 24px)',
    'font:500 13px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
    // Opaque dark chip with a light edge: legible on light and dark pages alike.
    'color:#fff',
    'background:rgba(24,24,28,0.92)',
    'border:1px solid rgba(255,255,255,0.28)',
    'border-radius:999px',
    'box-shadow:0 1px 4px rgba(0,0,0,0.25)',
    'padding:0',
    'margin:0',
  ].join(';');
}

const LINK_CSS =
  'color:inherit;text-decoration:none;padding:6px 4px 6px 12px;border-radius:999px;white-space:nowrap';
// No `all:unset`: it would drop the browser's focus ring, and the chip must stay keyboard-usable.
// No transition or animation anywhere, so there is nothing for prefers-reduced-motion to calm.
const CLOSE_CSS =
  'cursor:pointer;color:inherit;background:transparent;border:0;font:inherit;font-size:15px;opacity:0.8;padding:6px 10px 6px 6px;margin:0;border-radius:999px;line-height:1';

/**
 * Show the chip if — and only if — the page is in the 2D fallback and the visitor has not closed
 * it before. `available` is the SDK's inline-3D gate (inline3d.js passes inline3DAvailable).
 * Always returns a handle; `shown` says whether a chip was added.
 */
export function createInstallHint(opts = {}, available = () => false) {
  const noop = { shown: false, remove() {} };
  let in3D = false;
  try {
    in3D = !!available();
  } catch {
    in3D = false;
  }
  if (in3D || typeof document === 'undefined' || !document.body || isDismissed()) return noop;

  const position = POSITIONS.includes(opts.position) ? opts.position : 'bottom-right';
  const text = typeof opts.text === 'string' && opts.text ? opts.text : 'View in 3D';
  const href = typeof opts.href === 'string' && opts.href ? opts.href : installHintHref();

  const root = document.createElement('div');
  root.setAttribute('role', 'complementary');
  root.setAttribute('aria-label', 'Spatial display hint');
  root.setAttribute('data-dxr-install-hint', '');
  const offset = opts.offset && typeof opts.offset === 'object' ? opts.offset : {};
  root.style.cssText = css(position, offset, opts.zIndex);

  const link = document.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = text;
  link.setAttribute('aria-label', `${text}: get the browser for spatial displays (opens in a new tab)`);
  link.style.cssText = LINK_CSS;

  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '\u00d7';
  close.setAttribute('aria-label', 'Dismiss the spatial display hint');
  close.style.cssText = CLOSE_CSS;

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    root.remove();
  };
  close.addEventListener('click', (e) => {
    e?.preventDefault?.();
    rememberDismissed();
    remove();
    try {
      opts.onDismiss?.();
    } catch (err) {
      console.warn('[inline3d] installHint onDismiss threw', err);
    }
  });

  root.appendChild(link);
  root.appendChild(close);
  document.body.appendChild(root);
  try {
    opts.onShow?.();
  } catch (err) {
    console.warn('[inline3d] installHint onShow threw', err);
  }
  return { shown: true, element: root, remove };
}
