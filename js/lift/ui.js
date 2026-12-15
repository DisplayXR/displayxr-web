// lift/ui.js — the builtin chip: a small pill in the lifted element's top-right corner.
//
// Lives inside the placement's CLOSED shadow root, so page CSS cannot restyle it and it cannot
// restyle the page. It is 2D DOM painted over a woven canvas, so lift.js registers it with the
// window's exclude() (a no-op on draw-order-occlusion browsers, where it is automatic).
//
// Shows: loading/converting progress, and the actions that apply to the current state —
//   live → "Explore"   explore → "SOG" (download) + "Resume" (videos) + "Exit"   error → "Exit"
// `ui: 'none'` never creates it; the page drives the handle itself.
//
// Auto-hide (`autoHideMs`, lift.js defaults it ON in native mode): the chip fades out after
// `autoHideMs` without pointer activity over the element (or the chip) and comes back on the next
// move/press, so the picture stays clean while it is viewed. While the browser's converter is
// still warming ("Starting 3D…" + spinner) the chip is held visible: the conversion was asked for
// and nothing is converted yet, so the chip is the only sign that it is coming. The hold ends when
// the converter is READY or the lift fails; the quiet-period countdown starts only then. When the
// converter could not start (setFailure) the spinner is replaced by the reason, held the same way.

const CSS = `
.chip{position:absolute;top:8px;right:8px;display:flex;gap:4px;align-items:center;
  font:600 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;
  background:rgba(20,20,24,.92);border-radius:999px;padding:4px 4px 4px 10px;
  pointer-events:auto;user-select:none;-webkit-user-select:none;
  box-shadow:0 1px 4px rgba(0,0,0,.35)}
/* No backdrop-filter: frosted chrome over a woven tile makes the DisplayXR Browser send the tile
   RAW (SBS visible on the panel) — docs/authoring-inline-3d.md: near-solid background, no blur. */
.chip[hidden]{display:none}
.chip{transition:opacity .15s ease,visibility 0s linear 0s}
.chip.autohidden{opacity:0;visibility:hidden;pointer-events:none;
  transition:opacity .15s ease,visibility 0s linear .15s}
.label{white-space:nowrap;padding-right:4px;font-variant-numeric:tabular-nums}
.label[hidden]{display:none}
/* The failure message is a sentence: on a small picture it wraps instead of running off it. */
.chip.failed{box-sizing:border-box;max-width:calc(100% - 16px);border-radius:15px}
.chip.failed .label{white-space:normal;line-height:1.3}
.label.waiting::before,.label.busy::before{content:"";display:inline-block;width:9px;height:9px;margin-right:6px;
  vertical-align:-1px;border:2px solid rgba(255,255,255,.35);border-top-color:#fff;border-radius:50%;
  animation:dxrspin .8s linear infinite}
@keyframes dxrspin{to{transform:rotate(360deg)}}
.chip:has(.label[hidden]){padding-left:4px}
button{all:unset;cursor:pointer;padding:4px 9px;border-radius:999px;background:rgba(255,255,255,.16)}
button:hover{background:rgba(255,255,255,.3)}
button:focus-visible{outline:2px solid #7cb7ff;outline-offset:1px}
button[hidden]{display:none}
button[disabled]{opacity:.6;cursor:progress}
`;

/** The chip's label while a native lift waits for the runtime's converter (2D source shown). */
export const WAITING_LABEL = 'Starting 3D…';

/**
 * Why a conversion the user asked for is not coming, by the browser's `liftReason`:
 * `download` (the converter's model could not be downloaded) | `failed` (the converter failed) |
 * `timeout` (it did not start in time).
 */
export const FAILURE_LABELS = Object.freeze({
  download: "3D unavailable: the converter's model couldn't be downloaded",
  failed: '3D unavailable: the converter failed to start',
  timeout: "3D unavailable: the converter didn't start in time",
});

/** The chip's message for a reason: null without one, and a general one for a reason newer than this bundle. */
export function failureLabel(reason) {
  if (typeof reason !== 'string' || !reason) return null;
  return Object.hasOwn(FAILURE_LABELS, reason) ? FAILURE_LABELS[reason] : "3D unavailable: the converter didn't start";
}

const LABELS = {
  idle: '3D',
  loading: 'Loading 3D',
  live: '3D',
  freezing: 'Converting',
  lifting: 'Converting',
  explore: '3D',
  suspended: '3D',
  error: '3D unavailable',
  disposed: '',
};

/** Every input a drag/click on our own overlay produces — incl. the synthetic `click` after a drag,
 *  the compat mouse events and touch. Not `contextmenu` (the browser's Convert-to-3D menu lives
 *  there) and not `wheel` (page scroll). */
export const SHIELDED_EVENTS = Object.freeze([
  'pointerdown', 'pointermove', 'pointerup', 'pointercancel',
  'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'auxclick',
  'touchstart', 'touchmove', 'touchend', 'touchcancel',
]);

/**
 * Keep input on our overlay (the explore canvas, the chip) away from the PAGE: a player under it
 * (YouTube toggles play on click) must never see the drag's pointerup / the click after it — an
 * orbit drag used to unpause the video on release. stopPropagation + preventDefault, bubble phase
 * on the target, so our own listeners on the same node still run. `isActive()` gates it (default
 * always). Returns an `off()`.
 * @param {EventTarget} target
 * @param {{isActive?:() => boolean, preventDefault?:boolean}} [o]
 */
export function shieldInput(target, o = {}) {
  const isActive = o.isActive || (() => true);
  const prevent = o.preventDefault !== false;
  const onEv = (ev) => {
    if (!isActive()) return;
    ev.stopPropagation();
    if (prevent && ev.cancelable) ev.preventDefault();
  };
  const opt = { passive: false }; // touchstart/move must be cancelable
  for (const t of SHIELDED_EVENTS) target.addEventListener(t, onEv, opt);
  return () => {
    for (const t of SHIELDED_EVENTS) target.removeEventListener(t, onEv, opt);
  };
}

/**
 * The auto-hide timer, DOM-free (unit-tested): `poke()` shows and restarts the countdown,
 * `hold(on, reason)` pins it visible while ANY reason holds it (`'focus'`: keyboard focus inside the
 * chip, the default; `'waiting'`: the converter is warming), `onChange(visible)` fires on every flip.
 * Releasing the last reason re-arms the countdown. `ms <= 0` disables it (always visible).
 * @param {{ms:number, onChange:(visible:boolean)=>void, setTimer?:Function, clearTimer?:Function}} o
 */
// ── which corner ─────────────────────────────────────────────
// The chip's home is the element's top-right corner, where many players put their own buttons
// (like, share, watch later). So before the chip shows, the corners are tested for page controls
// and the chip goes to the first free one: top-right, top-left, bottom-left, bottom-right. With no
// free corner (a player with buttons at both ends of a top bar, above a full-width control bar) it
// steps down from the top-right, one chip height at a time, to the first free row in the top third;
// failing that it stays top-right. A control counts even while the player has faded it out: it
// comes back with the pointer, which is exactly when the chip is used.
export const CHIP_CORNERS = ['tr', 'tl', 'bl', 'br'];
const CONTROL_SEL = 'button,a[href],input,select,textarea,summary,[role="button"],[role="slider"],[role="link"],[role="menuitem"],[onclick]';

/** The chip's box (client px) in `corner` of `rect`, `margin` px in. */
export function chipBox(rect, size, corner, margin = 8, shift = 0) {
  const left = corner === 'tl' || corner === 'bl' ? rect.left + margin : rect.right - margin - size.w;
  const top = corner === 'tl' || corner === 'tr' ? rect.top + margin + shift : rect.bottom - margin - size.h - shift;
  return { left, top, right: left + size.w, bottom: top + size.h };
}

function defaultIsControl(el) {
  try {
    if (el.closest && el.closest(CONTROL_SEL)) return true;
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    return !!view && view.getComputedStyle(el).cursor === 'pointer';
  } catch {
    return false;
  }
}

/**
 * The corner for the chip. `stack(x, y)` is the hit-test stack at a client point, topmost first
 * (document.elementsFromPoint). Elements at and below `media` are the picture, not controls; `host`
 * is the chip's own mount; a layer covering most of the picture (a click-to-play sheet) is not a
 * control either. `keep` is the corner in use: it is kept while it is free.
 * @returns {'tr'|'tl'|'bl'|'br'}
 */
export function pickChipCorner(o) {
  return pickChipSpot(o).corner;
}

/**
 * The spot for the chip: a corner and `shift`, px toward the middle from it (0 = in the corner).
 * `keep` may be a corner or a spot; `keepShift` goes with a corner.
 * @returns {{corner:'tr'|'tl'|'bl'|'br', shift:number}}
 */
export function pickChipSpot(o) {
  const { rect, size, stack, media, host } = o;
  const keep = o.keep && typeof o.keep === 'object' ? o.keep.corner : o.keep;
  const keepShift = Math.max(0, (o.keep && typeof o.keep === 'object' ? o.keep.shift : o.keepShift) || 0);
  const isControl = o.isControl || defaultIsControl;
  const margin = Number.isFinite(o.margin) ? o.margin : 8;
  if (!rect || !size || typeof stack !== 'function') return { corner: keep || 'tr', shift: keep ? keepShift : 0 };
  const area = Math.max(1, (rect.right - rect.left) * (rect.bottom - rect.top));
  const big = (el) => {
    try {
      const r = el.getBoundingClientRect();
      return (r.right - r.left) * (r.bottom - r.top) >= area * 0.5;
    } catch {
      return false;
    }
  };
  const busyAt = (x, y) => {
    let els = [];
    try {
      els = stack(x, y) || [];
    } catch {
      els = [];
    }
    for (const el of els) {
      if (el === media) return false; // reached the picture: nothing above it here
      if (el === host || (host && host.contains && host.contains(el))) continue;
      if (media && el.contains && el.contains(media)) continue; // the picture's own ancestors
      if (big(el)) continue;
      if (isControl(el)) return true;
    }
    return false;
  };
  const free = (corner, shift = 0) => {
    const b = chipBox(rect, size, corner, margin, shift);
    // Three rows of three points: a control that only reaches into the box's top or bottom edge counts.
    for (const fy of [0.1, 0.5, 0.9]) {
      const y = b.top + (b.bottom - b.top) * fy;
      for (const fx of [0.1, 0.5, 0.9]) if (busyAt(b.left + (b.right - b.left) * fx, y)) return false;
    }
    return true;
  };
  const order = keep && CHIP_CORNERS.includes(keep) ? [keep, ...CHIP_CORNERS.filter((c) => c !== keep)] : CHIP_CORNERS;
  const step = size.h + margin;
  const max = (rect.bottom - rect.top) / 3 - size.h - margin;
  // (A kept shift is dropped when the picture has shrunk and it no longer fits in the top third.)
  if (keep && keepShift && keepShift <= max && free(keep, keepShift)) {
    // A stepped-down spot is kept while it is free, unless a corner has come free again.
    for (const c of CHIP_CORNERS) if (free(c)) return { corner: c, shift: 0 };
    return { corner: keep, shift: keepShift };
  }
  for (const c of order) if (free(c)) return { corner: c, shift: 0 };
  for (let shift = step; shift <= max; shift += step) if (free('tr', shift)) return { corner: 'tr', shift };
  return { corner: 'tr', shift: 0 };
}

/**
 * The later corner test. `soon()` runs `fn` once, `ms` after the first call of a burst: calls made
 * while one is pending do not push it back, so steady pointer movement still gets a test every
 * `ms`. `restart()` is for a fresh show: the pending test starts over from now.
 */
export function createRetest(fn, ms, o = {}) {
  const setTimer = o.setTimer || ((f, t) => setTimeout(f, t));
  const clearTimer = o.clearTimer || ((id) => clearTimeout(id));
  let timer = null;
  const arm = () => {
    timer = setTimer(() => {
      timer = null;
      fn();
    }, ms);
  };
  return {
    soon() {
      if (timer === null) arm();
    },
    restart() {
      if (timer !== null) clearTimer(timer);
      arm();
    },
    cancel() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}

export function createAutoHide(o) {
  const ms = Number.isFinite(o.ms) ? o.ms : 0;
  const setTimer = o.setTimer || ((fn, t) => setTimeout(fn, t));
  const clearTimer = o.clearTimer || ((id) => clearTimeout(id));
  let visible = true;
  let held = false;
  const holds = new Set();
  let timer = null;
  const set = (v) => {
    if (v === visible) return;
    visible = v;
    o.onChange(v);
  };
  const stop = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const arm = () => {
    stop();
    if (ms > 0 && !held) {
      timer = setTimer(() => {
        timer = null;
        if (!held) set(false);
      }, ms);
    }
  };
  return {
    get enabled() {
      return ms > 0;
    },
    get visible() {
      return visible;
    },
    /** Activity (pointer over the element, a note, progress): show now, hide `ms` later. */
    poke() {
      set(true);
      arm();
    },
    /** Pin visible (true) — e.g. a chip button has keyboard focus — or release the pin (false).
     *  Pins are per `reason`: the chip stays pinned until every reason has released it. */
    hold(on, reason = 'focus') {
      if (on) holds.add(reason);
      else holds.delete(reason);
      held = holds.size > 0;
      set(true);
      if (held) stop();
      else arm();
    },
    /** True while any reason pins it visible. */
    get held() {
      return held;
    },
    dispose() {
      stop();
    },
  };
}

/**
 * What the chip shows for a state — pure (unit-tested).
 *   video: live → "3D" + Explore + Exit; explore → ↓ SOG + Resume + Exit.
 *   still (a picture — it converts straight to explore): ↓ SOG + Exit only; no Explore / Resume and
 *     no "3D" label; the label appears only while busy (progress / provider note) or on error.
 *     Exit is offered while it converts too.
 *   waiting (native, the browser's converter not READY yet): the label (with a spinner) + Exit; no
 *     Explore until the converter is up (explore would need the in-page converter).
 *   canExplore false (no converter makes Gaussians — the runtime's caps do not list `gaussians` and
 *     the page passed no lift provider): no Explore, ever; it would do nothing (web#341).
 *     A converter that is installed but failed counts the same: hidden, never greyed out.
 * @param {string} state
 * @param {{kind:'video'|'still', canDownload?:boolean, waiting?:boolean, canExplore?:boolean}} o
 * @returns {{label:boolean, explore:boolean, sog:boolean, resume:boolean, exit:boolean}}
 */
export function chipLayout(state, o) {
  const busy = state === 'loading' || state === 'freezing' || state === 'lifting';
  const still = o.kind === 'still';
  const wait = (!!o.waiting || !!o.failed) && state === 'live'; // no 3D yet, or none coming: the label says which
  const slot = !still && state === 'live' && !wait;
  return {
    label: still ? busy || state === 'error' || wait : true,
    explore: slot && o.canExplore !== false,
    sog: state === 'explore' && !!o.canDownload,
    resume: !still && state === 'explore',
    exit: still ? state !== 'disposed' && state !== 'idle' : state === 'explore' || state === 'error' || state === 'live',
  };
}

/**
 * @param {ShadowRoot} root
 * @param {{kind:'video'|'still', canExplore?:boolean, onExplore():void, onResume():void, onExit():void, onDownload?():void}} actions
 *        canExplore: false hides Explore until setCanExplore(true) (no working Gaussians converter).
 * @param {{autoHideMs?:number, activityRect?:() => DOMRect|{left:number,top:number,right:number,bottom:number}|null}} [opts]
 *        autoHideMs > 0: fade out after that long without pointer activity inside `activityRect()`
 *        (the lifted element's rect) or over the chip.
 */
export function createChip(root, actions, opts = {}) {
  const style = document.createElement('style');
  style.textContent = CSS;
  const chip = document.createElement('div');
  chip.className = 'chip';
  chip.setAttribute('part', 'chip');
  const label = document.createElement('span');
  label.className = 'label';
  const mk = (text, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      fn();
    });
    // Keep pointer input on the chip away from the explore orbit underneath.
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    return b;
  };
  const bExplore = mk('Explore', () => actions.onExplore());
  const bResume = mk('Resume', actions.onResume);
  const bExit = mk('Exit', actions.onExit);
  // "Download SOG": the lifted scene as a .sog with the camera block (lift.js downloadSog).
  const bSog = mk('↓ SOG', () => actions.onDownload?.());
  bSog.title = 'Download the 3D scene (.sog)';
  chip.append(label, bExplore, bSog, bResume, bExit);
  root.append(style, chip);
  // A click anywhere on the chip (its label too) must not reach a player under it.
  const offShield = shieldInput(chip, { preventDefault: false });

  let state = 'idle';
  let progress = null;
  let saving = false;
  let note = null; // a provider's own status ("Lifting with SHARP… 7s"), shown instead of the % while busy
  let waiting = false; // native: the browser's converter is not READY yet (2D source + spinner)
  let failure = null; // native: why the converter did not start (failureLabel), until it waits or is READY again
  let canExplore = actions.canExplore !== false; // a converter that makes Gaussians exists
  let flash = null; // a short message on the label (an explore that failed), cleared by a timer
  let flashTimer = 0;
  const render = () => {
    const base = LABELS[state] ?? '3D';
    const busy = state === 'loading' || state === 'freezing' || state === 'lifting';
    const failed = !!failure && state === 'live';
    const wait = waiting && !failed && state === 'live';
    label.textContent = failed ? failure : wait ? WAITING_LABEL : busy && note ? note : busy && progress != null ? `${base} ${Math.round(progress * 100)}%` : busy ? `${base}…` : flash || base;
    label.classList.toggle('waiting', wait);
    chip.classList.toggle('failed', failed);
    label.classList.toggle('busy', busy && !wait); // the same spinner while a scene is generated
    const L = chipLayout(state, { kind: actions.kind, canDownload: !!actions.onDownload, waiting, failed, canExplore });
    label.hidden = !L.label;
    bExplore.hidden = !L.explore;
    bSog.hidden = !L.sog;
    bSog.disabled = saving;
    bSog.textContent = saving ? 'Saving…' : '↓ SOG';
    bResume.hidden = !L.resume;
    bExit.hidden = !L.exit;
    chip.hidden = state === 'disposed';
  };
  render();

  // ── auto-hide ──────────────────────────────────────────────────────────────────────────
  // ── corner ───────────────────────────────────────────────────
  // opts.corner = { media, host, stack? }: keep the chip off the page's own controls (see
  // pickChipCorner). Re-tested each time the chip shows and once shortly after, because players
  // bring their buttons back with the pointer; and again while the pointer moves over the
  // element, because a chip that is already showing gets no "show" to test on (a player that
  // hides its top bar with visibility:hidden is invisible to the hit test until the pointer
  // arrives). Never moved from under the pointer.
  let corner = 'tr';
  let cornerShift = 0;
  let insetX = 0;
  let insetY = 0;
  // cfg.inset() = how far the picture sits inside the element's box on each side (a letterboxed
  // <video>): the chip belongs on the picture, not in the bars or over the page beside it.
  const readInset = () => {
    let i = null;
    try {
      i = opts.corner && opts.corner.inset ? opts.corner.inset() : null;
    } catch {
      i = null;
    }
    return { x: Math.max(0, Math.round((i && i.x) || 0)), y: Math.max(0, Math.round((i && i.y) || 0)) };
  };
  const applyCorner = (c, i, shift = 0) => {
    corner = c;
    cornerShift = shift;
    insetX = i.x;
    insetY = i.y;
    const s = chip.style;
    s.top = c === 'tl' || c === 'tr' ? 8 + i.y + shift + 'px' : 'auto';
    s.bottom = c === 'bl' || c === 'br' ? 8 + i.y + shift + 'px' : 'auto';
    s.right = c === 'tr' || c === 'br' ? 8 + i.x + 'px' : 'auto';
    s.left = c === 'tl' || c === 'bl' ? 8 + i.x + 'px' : 'auto';
  };
  const placeChip = () => {
    const cfg = opts.corner;
    if (!cfg || !opts.activityRect) return;
    try {
      if (chip.matches(':hover')) return;
      const box = opts.activityRect();
      if (!box) return;
      const i = readInset();
      const rect = { left: box.left + i.x, top: box.top + i.y, right: box.right - i.x, bottom: box.bottom - i.y };
      const cr = chip.getBoundingClientRect();
      const size = { w: cr.width || 150, h: cr.height || 30 };
      const doc = root.ownerDocument || document;
      const stack = cfg.stack || ((x, y) => doc.elementsFromPoint(x, y));
      const next = pickChipSpot({ rect, size, stack, media: cfg.media, host: cfg.host, keep: { corner, shift: cornerShift } });
      if (next.corner !== corner || next.shift !== cornerShift || i.x !== insetX || i.y !== insetY) applyCorner(next.corner, i, next.shift);
    } catch {
      /* placement is best effort: the chip keeps its corner */
    }
  };
  const retest = createRetest(placeChip, 400);
  const placeSoon = () => {
    placeChip();
    retest.restart();
  };
  if (opts.corner) placeSoon();

  const auto = createAutoHide({
    ms: opts.autoHideMs || 0,
    onChange: (v) => {
      if (v && opts.corner) placeSoon();
      chip.classList.toggle('autohidden', !v);
    },
  });
  let offActivity = () => {};
  // Document-level capture: the element may sit under a player's own overlay, and the chip's
  // buttons stop propagation. A rect test decides whether the pointer is "over the element".
  const inside = (ev) => {
    const r = opts.activityRect ? opts.activityRect() : null;
    if (!r) return false;
    return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
  };
  if (!auto.enabled && opts.corner) {
    // No auto-hide (autoHideMs: 0): the chip is always showing, so pointer movement is the only
    // moment a player's hidden controls can be seen and the corner re-tested.
    const onDocPointer = (ev) => {
      if (inside(ev)) retest.soon();
    };
    const doc = root.ownerDocument || document;
    const cap = { capture: true, passive: true };
    doc.addEventListener('pointermove', onDocPointer, cap);
    offActivity = () => doc.removeEventListener('pointermove', onDocPointer, cap);
  }
  if (auto.enabled) {
    // (A closed shadow root hides the chip from composedPath() at document level, so the chip
    // gets its own capture listeners — its buttons stop propagation of pointerdown.)
    const onDocPointer = (ev) => {
      if (!inside(ev)) return;
      auto.poke();
      if (opts.corner) retest.soon();
    };
    const onChipPointer = () => auto.poke();
    // KEYBOARD focus pins it (a mouse click also focuses the button — that must not pin it).
    const onFocusIn = (ev) => {
      let kb = false;
      try {
        kb = ev.target.matches(':focus-visible');
      } catch {
        kb = true; // no :focus-visible support: err on the side of staying visible
      }
      if (kb) auto.hold(true);
    };
    const onFocusOut = (ev) => auto.hold(!!(ev.relatedTarget && chip.contains(ev.relatedTarget)));
    const doc = root.ownerDocument || document;
    const cap = { capture: true, passive: true };
    doc.addEventListener('pointermove', onDocPointer, cap);
    doc.addEventListener('pointerdown', onDocPointer, cap);
    chip.addEventListener('pointermove', onChipPointer, cap);
    chip.addEventListener('pointerdown', onChipPointer, cap);
    chip.addEventListener('focusin', onFocusIn);
    chip.addEventListener('focusout', onFocusOut);
    offActivity = () => {
      doc.removeEventListener('pointermove', onDocPointer, cap);
      doc.removeEventListener('pointerdown', onDocPointer, cap);
      chip.removeEventListener('pointermove', onChipPointer, cap);
      chip.removeEventListener('pointerdown', onChipPointer, cap);
      chip.removeEventListener('focusin', onFocusIn);
      chip.removeEventListener('focusout', onFocusOut);
      auto.dispose();
    };
    auto.poke(); // visible at mount, hides after the first quiet period
  }
  // The waiting hold: pinned visible exactly while the label shows "Starting 3D…" (waiting AND
  // live) or the reason it did not start (setFailure), released on READY (setWaiting(false)), on failure (state 'error') or on any other state.
  // Only a change is applied, so a render never re-shows a chip the user let hide.
  let waitHeld = false;
  const syncWaitHold = () => {
    const want = (waiting || !!failure) && state === 'live';
    if (want === waitHeld) return;
    waitHeld = want;
    if (auto.enabled) auto.hold(want, 'waiting');
  };

  return {
    el: chip,
    /** Auto-hide: currently shown (always true when auto-hide is off). */
    get visible() {
      return auto.visible;
    },
    setState(s) {
      const changed = s !== state;
      state = s;
      if (!(s === 'loading' || s === 'freezing' || s === 'lifting')) progress = note = null;
      render();
      if (changed && auto.enabled) auto.poke(); // a new state is feedback: show it briefly
      syncWaitHold();
    },
    /** A long action in flight (only 'download' today): disables its button, relabels it. */
    setBusy(what, on) {
      if (what === 'download') saving = !!on;
      render();
    },
    /** Native: the browser's converter is warming (true) or READY (false) — a spinner, not an error. */
    setWaiting(on) {
      const v = !!on;
      if (v === waiting) return;
      waiting = v;
      render();
      if (auto.enabled) auto.poke();
      syncWaitHold();
    },
    /** Native: why the converter did not start (failureLabel's text), held visible in place of the
     *  spinner; null clears it. */
    setFailure(text) {
      const v = text ? String(text) : null;
      if (v === failure) return;
      failure = v;
      render();
      if (auto.enabled) auto.poke();
      syncWaitHold();
      if (opts.corner) placeSoon(); // the chip's width changed under it: test its corner again
    },
    /** Whether a converter that makes Gaussians exists: and works: Explore is shown only then. */
    setCanExplore(on) {
      const v = !!on;
      if (v === canExplore) return;
      canExplore = v;
      render();
      if (auto.enabled) auto.poke();
    },
    /** A short message on the label for `ms` (an explore that failed); null clears it. */
    flash(text, ms = 6000) {
      clearTimeout(flashTimer);
      flash = text ? String(text) : null;
      if (flash) flashTimer = setTimeout(() => ((flash = null), render()), ms);
      render();
      if (flash && auto.enabled) auto.poke();
    },
    /** A status line that replaces the percentage while busy (null clears it). */
    setNote(text) {
      note = text ? String(text) : null;
      render();
      if (note && auto.enabled) auto.poke(); // user feedback: re-show briefly, then the timer applies
    },
    setProgress(p) {
      progress = p == null ? null : Math.max(0, Math.min(1, p));
      render();
      if (progress != null && auto.enabled) auto.poke();
    },
    dispose() {
      retest.cancel();
      clearTimeout(flashTimer);
      offActivity();
      offShield();
      chip.remove();
      style.remove();
    },
  };
}
