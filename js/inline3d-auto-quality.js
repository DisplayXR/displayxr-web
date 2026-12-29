// inline3d-auto-quality.js — `autoQuality`: draw as much as this device can show smoothly, found by
// measuring it. Slightly softer 3D instead of stutter; on a fast device the full picture.
//
// One controller per PAGE. Every tile shares one frame rate, so two controllers would answer each
// other's changes. It owns one number, `load` (1 = everything, down to the floor), and each tile turns
// that number into its own render scale and splat count (qualityOf).
//
// Why measure. No device name or GPU string says how much a page can draw. The signal is the interval
// between the frames that really arrive; GPU work is not visible in the time a draw call takes.
//
// Splats: count and scale together. On an Android 3D tablet with a 1.18M-gaussian scene, half the
// splats about doubled the frame rate; 0.6 of the resolution per axis gave about a third more. So
// PIXEL_WEIGHT is small for splats, and 1 where only the scale can move. While nothing has been slow
// yet the search moves the count alone, so a fast device never sees its buffer change.
//
// The search. Smooth means 60 a second, also on a faster display. Smooth: double the load. Slow: go in
// one step to the load the measured rate asks for, so a device that is far too slow is there in about two seconds. The first slow load and the last smooth one then close in on each other. After that it watches:
// clearly slower later (heat, another app) starts a new search downward; long calm allows one careful
// trial upward, with a wait that doubles when the trial fails.
//
// Lowering must pay. If three steps in a row gain under 7 %, or the floor gained under 7 % in total,
// something else sets the rate (a 30 or 50 Hz display, the CPU, a video). Then that rate is the one to
// hold and the detail comes back: softer AND still slow is the worst result. With vsync a real gain
// can stay hidden until the frame fits, so steps are not judged before the predicted load is reached.
//
// Pure: no engine, no DOM, no timers. The viewers call frame() once per drawn frame.

export const AUTO_QUALITY = Object.freeze({
  aim: 60, // frames a second to hold, where the display and the page can
  smooth: 0.93, // of that rate counts as holding it
  watch: 0.8, // once settled: slow only below this share, twice in a row
  up: 2,
  down: 0.7,
  raise: 1.25, // back up after a slow window: in steps small enough not to stutter
  close: 1.2, // the slow and the smooth load are this near: done
  helps: 1.07, // a step down that gains less than this did not help
  useless: 3, // this many in a row: the load is not the limit
  settleMs: 500, // after a change, before measuring
  loadMs: 1200, // … and at the start, while the page is still busy loading
  settleMaxMs: 10000, // … and at most this long when the drawn count never gets steady
  windowMs: 2000,
  farMs: 800, // a rate below `far` of the target needs no longer window than this
  far: 0.7,
  margin: 0.95, // aim this much below the load the measured rate asks for
  minFrames: 20,
  pauseMs: 250, // a longer gap is a pause (hidden tab, scrolled away), not a slow frame
  trial: 1.15, // a trial's step up
  trialWaitMs: 120000, // after it got slower (heat passes)
  trialKnownMs: 240000, // after a search that just measured the next load as slow
  trialWaitMaxMs: 960000,
  trialNextMs: 2000, // after a trial that held: there may be more room
});

export const START_SPLATS = 300000;
export const MIN_SPLATS = 150000;
export const FLOOR_SCALE = 0.5; // of the window, per axis: below it the fine disparity is lost
/** How much the pixels weigh beside the splat count (cost ~ count x pixels^this). */
export const PIXEL_WEIGHT = 0.3;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * One tile's limits: `count` = its splats at full detail (0: the count cannot move, or the page chose
 * it), `minCount` = the fewest, `scale` = the highest render scale, `floor` the lowest, `scaleFixed` = the page chose it.
 */
export function tileRange({ count = 0, scale = 1, floor = FLOOR_SCALE, scaleFixed = false, minCount = MIN_SPLATS } = {}) {
  const byCount = count > minCount;
  const lo = Math.min(scale, floor);
  const byScale = !scaleFixed && lo < scale;
  const minShare = byCount ? minCount / count : 1;
  const weight = byCount ? PIXEL_WEIGHT : 1;
  const minPixels = byScale ? (lo / scale) ** 2 : 1;
  return {
    count, scale, lo, byCount, byScale, minShare, minPixels, weight,
    min: minShare * minPixels ** weight,
    start: byCount ? clamp(START_SPLATS / count, minShare, 1) : 1,
  };
}

/** What a tile draws at `load`. `split`: something was slow, so scale and count move together. */
export function qualityOf(r, load, split) {
  let share = 1;
  let pixels = 1;
  if (r.byCount && r.byScale && split) {
    const u = r.min < 1 ? clamp(Math.log(load) / Math.log(r.min), 0, 1) : 0;
    share = r.minShare ** u;
    pixels = r.minPixels ** u;
  } else if (r.byCount) share = clamp(load, r.minShare, 1);
  else if (r.byScale) pixels = clamp(load, r.minPixels, 1);
  const scale = pixels === 1 ? r.scale : pixels <= r.minPixels * 1.0001 ? r.lo : clamp(Math.round(20 * r.scale * Math.sqrt(pixels)) / 20, r.lo, r.scale);
  return { scale, count: r.count ? Math.round(r.count * share) : null };
}

/**
 * The controller. `apply(load, split, reason)` is called on every change and once at the start.
 * Reasons: 'start' 'restored' 'room' 'slow' 'search' 'not-the-limit' 'slower' 'trial' 'trial-failed'.
 *
 * @param {{ apply: Function, min?: number, start?: number, restored?: {load:number, split:boolean}|null,
 *           onSettled?: Function }} o
 */
export function createAutoQuality(o) {
  const C = { ...AUTO_QUALITY, ...o };
  let min = clamp(C.min ?? 0.1, 1e-3, 1);
  let load = clamp(C.start ?? 1, min, 1);
  let split = false;
  let state = 'measuring';
  let fps = null;
  let aim = C.aim;
  let good = 0; // the highest load that was smooth
  let bad = Infinity; // the lowest that was not
  let before = load; // where the lowering began: the detail to go back to
  let first = null; // { load, fps } of the first slow window
  let prevFps = null;
  let uselessRun = 0;
  let slowRun = 0;
  let trialFrom = 0; // > 0: on trial, and this is the load to go back to
  let calmMs = 0;
  let waitMs = C.trialWaitMs;
  let failMs = C.trialWaitMs; // the wait after a failed trial, doubled each time
  let hot = false; // this search began because a settled page got slower

  let last = NaN;
  let changedAt = NaN;
  let drawnRef = NaN;
  let steadyAt = NaN;
  let grew = false; // settled on a part of the scene, and then the rest arrived
  let n = 0;
  let sum = 0;

  if (C.restored && C.restored.load > 0) {
    load = clamp(C.restored.load, min, 1);
    split = C.restored.split === true;
    state = 'settled';
  }

  const clearWindow = () => {
    n = 0;
    sum = 0;
  };
  const remeasure = () => {
    changedAt = NaN;
    drawnRef = NaN;
    clearWindow();
  };
  const set = (to, reason, toSplit = split) => {
    const v = clamp(to, min, 1);
    if (v === load && toSplit === split) return;
    load = v;
    split = toSplit;
    calmMs = 0;
    remeasure();
    C.apply(load, split, reason);
  };
  const settle = () => {
    state = 'settled';
    slowRun = 0;
    calmMs = 0;
    C.onSettled?.({ load, split });
  };
  const beginLowering = () => {
    before = load;
    first = null;
    prevFps = null;
    uselessRun = 0;
  };

  function lowerFrom(reason) {
    if (!first) {
      first = { load, fps };
      before = load;
    } else {
      // Judge the last step, but not before the load where the frame should have fitted.
      if (load <= first.load * (first.fps / aim) * 1.001) uselessRun = fps < prevFps * C.helps ? uselessRun + 1 : 0;
      const floorUseless = load <= min && fps < first.fps * C.helps;
      if (uselessRun >= C.useless || floorUseless) {
        aim = fps; // hold what the page can reach
        good = 0;
        bad = Infinity;
        const back = before;
        beginLowering();
        set(back, 'not-the-limit', false);
        return;
      }
    }
    prevFps = fps;
    if (load <= min) settle();
    else set(load * Math.min(C.down, (C.margin * fps) / aim), reason, true);
  }

  function judge() {
    // A rate the page merely reaches (not the display's own) wanders: allow it more.
    const smooth = fps >= (aim < C.aim ? C.watch : C.smooth) * aim;
    if (trialFrom) {
      const from = trialFrom;
      trialFrom = 0;
      if (smooth) waitMs = C.trialNextMs;
      else {
        failMs = Math.min(C.trialWaitMaxMs, failMs * 2);
        waitMs = failMs;
        set(from, 'trial-failed');
      }
      settle();
      return;
    }
    if (state === 'settled') {
      if (fps >= C.smooth * C.aim) aim = C.aim; // what held the rate down is gone
      slowRun = fps < C.watch * aim ? slowRun + 1 : 0;
      if (slowRun >= (grew ? 1 : 2)) {
        slowRun = 0;
        if (load <= min) return;
        state = 'measuring';
        hot = true;
        aim = C.aim; // judge from scratch
        good = 0;
        bad = load;
        beginLowering();
        lowerFrom('slower');
        return;
      }
      calmMs = smooth ? calmMs + C.windowMs : 0;
      if (load < 1 && calmMs >= waitMs) {
        const from = load;
        set(load * C.trial, 'trial');
        trialFrom = from;
      }
      return;
    }
    if (smooth) {
      good = Math.max(good, load);
      if (bad === Infinity) {
        if (load >= 1) settle();
        else set(load * C.up, 'room');
        return;
      }
    } else {
      bad = Math.min(bad, load);
      if (!split) good = 0; // measured with the count alone: not the same picture any more
    }
    if (good) {
      // A load can be smooth once and slow the next time; never end on one that was slow.
      if (bad / good <= C.close) {
        set(good < bad ? good : bad * C.down, 'search');
        waitMs = hot ? C.trialWaitMs : C.trialKnownMs;
        failMs = waitMs / 2;
        hot = false;
        settle();
      } else set(Math.min(Math.sqrt(good * bad), good * C.raise), 'search', true);
      return;
    }
    lowerFrom('slow');
  }

  C.apply(load, split, state === 'settled' ? 'restored' : 'start');
  return {
    /** Once per drawn frame: the time in ms, and how many splats are on screen (0 while loading; 1 for a mesh). */
    frame(t, drawn = 1) {
      const d = t - last;
      last = t;
      if (!(d > 0) || d > C.pauseMs || !Number.isFinite(changedAt)) {
        changedAt = t;
        steadyAt = t;
        drawnRef = drawn;
        clearWindow();
        return;
      }
      // Levels still streaming in: the count moves, so a measurement now says nothing.
      if (!(Math.abs(drawn - drawnRef) <= 0.02 * Math.max(1, drawnRef))) {
        if (drawn > 1.2 * drawnRef) grew = true;
        drawnRef = drawn;
        steadyAt = t;
        if (t - changedAt < C.settleMaxMs) clearWindow();
      }
      if (!(drawn > 0)) return;
      if (t - steadyAt < (fps === null ? C.loadMs : C.settleMs) && t - changedAt < C.settleMaxMs) return;
      n++;
      sum += d;
      const now = (1000 * n) / sum;
      // Far too slow shows quickly; a near miss needs the whole window.
      const far = (state === 'measuring' || grew) && now < C.far * aim;
      if (sum < (far ? C.farMs : C.windowMs) || n < Math.min(far ? 8 : C.minFrames, (far ? C.farMs : C.windowMs) / C.pauseMs)) return;
      fps = now;
      clearWindow();
      judge();
      grew = false;
    },
    /** New limits, same answer: nothing to search again. */
    limit(range) {
      min = clamp(range.min, 1e-3, 1);
      if (load < min) set(min, 'start');
    },
    /** Something else decides the frame rate now (a reveal, a transition): measure afresh after it. */
    pause: remeasure,
    /** The canvas, the mode or the tiles changed: the old answer no longer holds. Search again from here. */
    restart(range) {
      if (range) min = clamp(range.min, 1e-3, 1);
      state = 'measuring';
      fps = null;
      aim = C.aim;
      good = 0;
      bad = Infinity;
      slowRun = 0;
      trialFrom = 0;
      waitMs = failMs = C.trialWaitMs;
      hot = false;
      beginLowering();
      remeasure();
      if (load < min) set(min, 'start');
    },
    get load() { return load; },
    get split() { return split; },
    get state() { return trialFrom ? 'trial' : state; },
    get fps() { return fps; },
    get aim() { return aim; },
  };
}

// ── the page's controller ──

const REMEMBER_MS = 24 * 3600 * 1000; // a device that was hot must not stay soft when it is cool
const KEY = 'dxr-auto-quality:';

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The tiles of one page around one controller. Made by pageQuality(); a test makes its own.
 * A tile is `{ range(): object for tileRange, apply({scale, count, previous, reason}), mode?(), remember? }`.
 * What is remembered is kept per page and per mode (2D, 3D).
 */
export function createPageQuality({ store = storage(), key = '', wall = () => Date.now(), options = {} } = {}) {
  const tiles = new Map(); // tile -> { range, now }
  let ctl = null;
  let lead = null; // the tile whose frames are the clock
  let leadAt = -Infinity;

  const id = () => `${KEY}${[...tiles.keys()][0]?.mode?.() ?? ''}:${key}`;
  const read = () => {
    try {
      const v = JSON.parse(store?.getItem(id()) || 'null');
      return v && v.load > 0 && v.load <= 1 && wall() - v.at >= 0 && wall() - v.at < REMEMBER_MS ? v : null;
    } catch {
      return null;
    }
  };
  const write = ({ load, split }) => {
    if (![...tiles.keys()].some((t) => t.remember !== false)) return;
    try {
      store?.setItem(id(), JSON.stringify({ load: Math.round(load * 1000) / 1000, split, at: wall() }));
    } catch {
      /* private mode, full store: it only costs a new search next time */
    }
  };
  const push = (tile, load, split, reason) => {
    const e = tiles.get(tile);
    const q = qualityOf(e.range, load, split);
    const p = e.now;
    if (p && p.scale === q.scale && p.count === q.count) return;
    e.now = q;
    tile.apply({ ...q, previous: p, reason });
  };
  const pushAll = (load, split, reason) => {
    for (const tile of tiles.keys()) push(tile, load, split, reason);
  };
  const limits = () => {
    const rs = [...tiles.values()].map((e) => e.range);
    return { min: Math.min(1, ...rs.map((r) => r.min)), start: Math.min(1, ...rs.map((r) => r.start)) };
  };
  /** Its limits changed (loaded, resized, 2D <-> 3D, the page fixed a value). */
  function update(tile, { search = true } = {}) {
    if (!tiles.has(tile)) return;
    tiles.get(tile).range = tileRange(tile.range());
    if (!ctl) return;
    push(tile, ctl.load, ctl.split, 'start');
    if (search) ctl.restart(limits());
    else ctl.limit(limits());
  }

  return {
    add(tile) {
      if (tiles.has(tile)) {
        tiles.get(tile).now = null; // another asset: say everything again
        return update(tile);
      }
      tiles.set(tile, { range: tileRange(tile.range()), now: null });
      if (ctl) update(tile);
      else ctl = createAutoQuality({ ...options, ...limits(), restored: tile.remember === false ? null : read(), apply: pushAll, onSettled: write });
    },
    update,
    remove(tile) {
      if (!tiles.delete(tile)) return;
      if (lead === tile) lead = null;
      if (tiles.size) ctl.restart(limits());
      else ctl = null;
    },
    /** From each tile, once per frame it draws. One tile is the clock; another takes over when it stops. */
    frame(tile, t, drawn, busy = false) {
      if (!ctl || !tiles.has(tile)) return;
      if (busy) return void ctl.pause();
      if (lead !== tile) {
        if (lead && t - leadAt < AUTO_QUALITY.pauseMs) return;
        lead = tile;
      }
      leadAt = t;
      ctl.frame(t, drawn);
    },
    /** For stats(): what a tile draws now, and where the search is. */
    report(tile) {
      const q = tiles.get(tile)?.now;
      if (!ctl || !q) return null;
      const r1 = (x) => (x === null ? null : Math.round(x * 10) / 10);
      return { ...q, state: ctl.state, fps: r1(ctl.fps), aimFps: r1(ctl.aim) };
    },
  };
}

let page = null;
/** This document's one controller. */
export function pageQuality() {
  const path = typeof location === 'undefined' ? '' : location.pathname;
  return (page ||= createPageQuality({ key: path }));
}

/** The `autoQuality` option: true or an object → its settings; unset / false → null. Throws on a bad value. */
export function resolveAutoQuality(v) {
  if (v === undefined || v === null || v === false) return null;
  const fail = (m) => {
    throw new TypeError(`@displayxr/inline3d: autoQuality ${m}`);
  };
  if (v !== true && typeof v !== 'object') fail('is true, false or an object.');
  const { floor = FLOOR_SCALE, count = false, maxSplats = null, method = 'resize', remember = true, onChange = null } = v === true ? {} : v;
  if (typeof floor !== 'number' || !(floor >= 0.25 && floor <= 1)) fail('floor: a number from 0.25 to 1.');
  if (typeof count !== 'boolean') fail('count: true or false.');
  if (maxSplats !== null && !(Number.isFinite(maxSplats) && maxSplats > 0)) fail('maxSplats: a number above 0.');
  if (method !== 'resize' && method !== 'stretch') fail("method: 'resize' or 'stretch'.");
  if (onChange !== null && typeof onChange !== 'function') fail('onChange: a function.');
  return { floor, count, maxSplats, method, remember: remember !== false, onChange };
}
