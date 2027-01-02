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
// Splats: count and scale together, the count in whole levels of the scene. On an Android 3D tablet a
// third of 1.18M splats gave about 1.5 times the frame rate, and 0.5 instead of 0.8 of the resolution per
// axis the same: hence the two weights. Where only the scale can move, its weight is 1. While nothing has been slow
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
// That verdict can be missed: a slow spell while loading makes the first step look good, and a resize
// throws the comparison away. So at the lowest setting, still not smooth, it takes one small step up once.
// If that costs nothing, the detail comes back; if it does, the lowest setting is right (and is remembered).
//
// Scrolling is when a missed frame shows most, and one scroll is shorter than a window. So its frames
// are counted apart and added up over several scrolls. Slow there: lower, and never go back up to a load
// that was slow in a scroll, however calm the page is afterwards. If that gains nothing, measured over
// several seconds, scrolling is slow for another reason, and its frames are ignored from then on. A finger
// also disturbs what is measured around it: 'not the limit' is never concluded from a rate that was measured
// within seconds of a scroll. And that verdict about scrolling raises nothing by itself: it allows a trial,
// which is judged on the calm page.
//
// While a page starts, everything can be slow whatever is drawn. 'Not the limit' concluded in that time is
// checked once more when it is over, with one look at the lowest setting.
//
// Two targets. A device that stays clearly under 60 at the lowest setting would give up the picture and
// still not be smooth. With `target: 'auto'` it then aims for a steady 30 and spends the rest on the
// picture: the scale first, then the splats. Decided once per scene, not back and forth. The tiles then draw
// by time, every 33 ms: 30 to 60 frames a second as they come are uneven, and that is seen as judder.
//
// The next level of a scene can cost twice as much, and at a paced 30 the rate says nothing about the
// room. So before such a leap the tiles draw unpaced for one window, and the leap is made only if that
// rate says it fits. One that failed is not tried again in this scene.
//
// Pure: no engine, no DOM, no timers. The viewers call frame() once per drawn frame.

export const AUTO_QUALITY = Object.freeze({
  aim: 60, // frames a second to hold, where the display and the page can
  paced: 30, // no faster than this at the low target, so the rate hides the room
  first: 'scale', // at the low target, what comes back first: 'scale' or 'splats'
  low: 0, // the second target, when the lowest setting stays clearly under the first; 0: none
  smooth: 0.93, // of that rate counts as holding it
  watch: 0.8, // once settled: slow only below this share, twice in a row
  lowBelow: 1 / 1.2, // … under this share of the first target
  lowSmooth: 0.98, // the same two for the low target: a dropped frame shows more there
  lowWatch: 0.87,
  lowMiss: 0.96, // … and under this share for three windows: one step down, for good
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
  scrollSureMs: 4000, // … and this much before 'scrolling is slow for another reason'
  scrollNearMs: 3000, // a window this soon after a scroll says little
  scrollFreeMs: 10000, // calm for this long before the trial that follows 'slow for another reason'
  scrollMs: 800, // this much scrolling, over any number of scrolls, is a measurement
  farMs: 800, // a rate below `far` of the target needs no longer window than this
  far: 0.7,
  margin: 0.95, // aim this much below the load the measured rate asks for
  minFrames: 20,
  leap: 1.22, // a raise that costs more than this is a leap
  fits: 0.9, // … and fits when the unpaced rate is this share of what it needs
  probe: 1.5, // the one step up from the lowest setting, to see whether it helps at all
  probeFree: 1.04, // … it costs nothing when the rate drops by less than this
  probeAfter: 5, // … after this many windows there; twice as many after every verdict
  climb: 0.9, // from there up: the whole way may cost this much of the rate, not more
  againMs: 10000, // smooth for this long before a page judged 'not the limit' twice is judged again; doubles
  pauseMs: 250, // a longer gap is a pause (hidden tab, scrolled away), not a slow frame
  trial: 1.15, // a trial's step up
  stale: 1.3, // smooth at this many times the load that was slow before: that measurement no longer holds
  trialWaitMs: 120000, // after it got slower (heat passes)
  trialKnownMs: 240000, // after a search that just measured the next load as slow
  trialWaitMaxMs: 960000,
  warmMs: 30000, // after loading: a GPU may still be speeding up, so look once more after this
  doubtMs: 30000, // 'not the limit' concluded this soon after loading is checked once more, after it
  quickMs: 30000, // a new scene this soon after the last one: what was too much there probably is here too
  quickWaitMs: 4000, // … so go up by trials, the first after this long; doubles with every one that fails
  rememberMs: 30000, // only a state that held this long is worth remembering
  rememberLimitMs: 10000, // … or this long, at the lowest setting when a step up was shown to cost
  probeKnown: 60, // that step up again on the next visit: after this many windows, not probeAfter
  trialNextMs: 2000, // after a trial that held: there may be more room
});

export const START_SPLATS = 300000;
export const MIN_SPLATS = 150000;
export const FLOOR_SCALE = 0.5; // of the window, per axis: below it the fine disparity is lost
/** What a frame costs, roughly: splats^this x pixels^that. Measured on the tablet. */
export const COUNT_WEIGHT = 0.45;
export const PIXEL_WEIGHT = 0.42;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * One tile's limits: `levels` = the splat counts it can show, finest first (one or none: the count cannot
 * move), `scale` = the highest render scale, `floor` the lowest, `scaleFixed` = the page chose it.
 */
export function tileRange({ levels = [], scale = 1, floor = FLOOR_SCALE, scaleFixed = false } = {}) {
  const ls = levels.filter((c, k) => k === 0 || c >= MIN_SPLATS);
  const byCount = ls.length > 1;
  const lo = Math.min(scale, floor);
  const byScale = !scaleFixed && lo < scale;
  const minShare = byCount ? ls.at(-1) / ls[0] : 1;
  const weight = byCount ? PIXEL_WEIGHT : 1;
  const minPixels = byScale ? (lo / scale) ** 2 : 1;
  const first = byCount ? (ls.find((c) => c <= START_SPLATS) ?? ls.at(-1)) / ls[0] : 1;
  return {
    levels: ls, scale, lo, byCount, byScale, minShare, minPixels, weight,
    min: minShare ** COUNT_WEIGHT * minPixels ** weight,
    start: first ** COUNT_WEIGHT,
  };
}

/** The level nearest to a share of the finest one (as a ratio: 0.5 is as far from 1 as from 0.25). */
function nearest(levels, share) {
  const off = (c) => Math.abs(Math.log(c / levels[0] / share));
  return levels.reduce((a, b) => (off(b) < off(a) - 1e-9 ? b : a));
}

/**
 * What a tile draws at `load`. `split`: something was slow, so scale and count move together (true), or up
 * from the floor the scale first and then the count ('scale').
 */
export function qualityOf(r, load, split) {
  let share = 1;
  let pixels = 1;
  if (r.byCount && r.byScale && split === 'splats') {
    const knee = r.minPixels ** r.weight; // every splat, at the lowest scale
    share = clamp((load / knee) ** (1 / COUNT_WEIGHT), r.minShare, 1);
    pixels = clamp(load ** (1 / r.weight), r.minPixels, 1);
  } else if (r.byCount && r.byScale && split === 'scale') {
    const knee = r.minShare ** COUNT_WEIGHT; // the coarsest level at full scale
    pixels = clamp((load / knee) ** (1 / r.weight), r.minPixels, 1);
    share = clamp(load ** (1 / COUNT_WEIGHT), r.minShare, 1);
  } else if (r.byCount && r.byScale && split) {
    const u = r.min < 1 ? clamp(Math.log(load) / Math.log(r.min), 0, 1) : 0;
    share = r.minShare ** u;
    pixels = r.minPixels ** u;
  } else if (r.byCount) share = clamp(load ** (1 / COUNT_WEIGHT), r.minShare, 1);
  else if (r.byScale) pixels = clamp(load, r.minPixels, 1);
  const scale = pixels === 1 ? r.scale : pixels <= r.minPixels * 1.0001 ? r.lo : clamp(Math.round(20 * r.scale * Math.sqrt(pixels)) / 20, r.lo, r.scale);
  return { scale, count: r.byCount ? nearest(r.levels, share) : null };
}

/**
 * The controller. `apply(load, split, reason)` is called on every change and once at the start.
 * Reasons: 'start' 'restored' 'room' 'slow' 'scroll' 'search' 'not-the-limit' 'slower' 'trial' 'trial-failed'.
 *
 * @param {{ apply: Function, min?: number, start?: number, restored?: {load:number, split:boolean|'scale', goal?:number}|null,
 *           step?: (from:number, to:number, split:boolean) => number,
 *           key?: (load:number, split:boolean) => string, onHeld?: Function }} o
 * `step(from, to, split)`: a raise that is not too large: one scene level at a time.
 * `cost(load, split)`: roughly what that costs. `onLook(on)`: draw unpaced for a moment.
 * `key`: what is drawn at a load. A step that would draw the same is made larger until it does not.
 * `onGoal(fps)`: the target, at the start and when it changes.
 * `onHeld`: this state lasted; worth remembering.
 */
export function createAutoQuality(o) {
  const C = { step: (from, to) => to, cost: (l) => l, key: (l, s) => `${l}|${s}`, ...AUTO_QUALITY, ...o };
  let min = clamp(C.min ?? 0.1, 1e-3, 1);
  let load = clamp(C.start ?? 1, min, 1);
  let split = false;
  let state = 'measuring';
  let fps = null;
  let goal = C.aim; // C.aim, or C.low
  let aim = goal; // … or what the page can reach
  let good = 0; // the highest load that was smooth
  let bad = Infinity; // the lowest that was not
  let before = load; // where the lowering began: the detail to go back to
  let first = null; // { load, fps } of the first slow window
  let prevFps = null;
  let uselessRun = 0;
  let slowRun = 0;
  let missRun = 0; // at the low target: a little under it
  let trialFrom = 0; // > 0: on trial, and this is the load to go back to
  let calmMs = 0;
  let waitMs = C.trialWaitMs;
  let failMs = C.trialWaitMs; // the wait after a failed trial, doubled each time
  let hot = false; // this search began because a settled page got slower

  // While the page scrolls.
  let ceil = 1; // no load above this: it was slow in a scroll
  let scrollFirst = null; // { load, fps } of the first slow scroll
  let scrollIgnore = false;
  let scrollN = 0;
  let lowN = 0; // the same at a load low enough to tell, over a longer time
  let lowSum = 0;
  let scrolledAt = -Infinity;
  let near = false; // this window was soon after a scroll
  let scrollSum = 0;

  let early = 0; // the wait before the one extra trial after loading
  let bornAt = NaN; // the first measured frame of this scene
  let heldMs = 0;
  let paid = false; // the lowest setting was shown to help
  let tooMuch = Infinity; // the lowest cost that a raise showed to be too much
  let raised = false; // the last change was a raise
  let look = null; // { to, reason }: unpaced for one window, to see whether this leap fits
  let floorRun = 0;
  let probeFps = 0; // > 0: on that one step up, and this was the rate below it
  let verdicts = 0; // how often the load was not the limit
  let quick = 0; // scenes follow each other quickly: the wait before the next trial
  let unsure = false; // … and judged while the page or the GPU was still starting: judge once more
  let onMs = 0; // smooth at the target, in one piece

  let last = NaN;
  let changedAt = NaN;
  let drawnRef = NaN;
  let steadyAt = NaN;
  let grew = false; // settled on a part of the scene, and then the rest arrived
  let n = 0;
  let sum = 0;

  if (C.restored && C.restored.load > 0) {
    load = clamp(C.restored.load, min, 1);
    split = C.restored.split || false;
    if (C.low && C.restored.goal === C.low) aim = goal = C.low;
    ceil = clamp(C.restored.ceil ?? 1, load, 1);
    state = 'settled';
    if (load < ceil) waitMs = early = C.warmMs; // the device may have been busy then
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
    const v = clamp(to, min, Math.max(min, ceil));
    if (v === load && toSplit === split) return;
    raised = v > load;
    load = v;
    scrollN = scrollSum = lowN = lowSum = 0;
    heldMs = 0;
    split = toSplit;
    calmMs = 0;
    remeasure();
    C.apply(load, split, reason);
  };
  const settle = () => {
    state = 'settled';
    slowRun = missRun = 0;
    calmMs = 0;
  };
  /** The first load from `to` on, up or down, that draws something else than now; null when none does. */
  const other = (to, toSplit = split) => {
    const now = C.key(load, split);
    const end = to > load ? Math.max(min, ceil) : min;
    const f = to > load ? 1.04 : 1 / 1.04;
    let v = clamp(to, min, Math.max(min, ceil));
    while (C.key(v, toSplit) === now) {
      if (v === end) return null;
      v = f > 1 ? Math.min(end, v * f) : Math.max(end, v * f);
    }
    return v;
  };
  const isLow = () => goal === C.low || C.aim <= 30;
  const how = () => (isLow() ? C.first : true);
  /** At the low target the measured rate says it: a step up would not fit. (Exactly the target: vsync hides the room.) */
  const full = () => isLow() && fps > 1.03 * aim && (C.margin * fps) / aim < 1.05;
  const endLook = () => {
    if (look) C.onLook?.(false);
    look = null;
  };
  const isLeap = (to) => C.cost(to, split) > C.leap * C.cost(load, split);
  /** Up to `to`, unless it is a leap that failed before or does not fit. False: it stays here. */
  const raise = (to, reason, looked = false) => {
    if (to === null) return false;
    if (isLeap(to)) {
      if (C.cost(to, split) > 0.7 * tooMuch) return false;
      if (isLow()) {
        if (!looked && fps <= 1.03 * Math.max(aim, C.paced)) {
          look = { to, reason };
          C.onLook?.(true);
          remeasure();
          return true;
        }
        if (fps * C.cost(load, split) < C.fits * aim * C.cost(to, split)) {
          tooMuch = Math.min(tooMuch, C.cost(to, split));
          return false;
        }
      }
    }
    const from = load;
    set(to, reason);
    if (reason === 'trial') trialFrom = from;
    return true;
  };
  const starting = () => last - bornAt < C.doubtMs;
  /** Settled while the page was still starting: one extra look upward after it, on top of the usual ones. */
  const lookSoon = () => {
    early = Math.max(0, C.warmMs - (last - bornAt));
    if (early) waitMs = early = Math.max(C.trialNextMs, early);
  };
  const beginLowering = () => {
    before = load;
    first = null;
    prevFps = null;
    uselessRun = 0;
  };

  function lowerFrom(reason) {
    if (!first) {
      first = { load, fps, near };
      before = load;
    } else {
      // Judge the last step, but not before the load where the frame should have fitted.
      if (load <= first.load * (first.fps / aim) * 1.001) uselessRun = fps < prevFps * C.helps ? uselessRun + 1 : 0;
      const floorUseless = load <= min && fps < first.fps * C.helps;
      if (first.near || near) uselessRun = 0; // not comparable; at the lowest setting the step up finds out
      else if (uselessRun >= C.useless || floorUseless) {
        aim = fps; // hold what the page can reach
        verdicts++;
        unsure ||= starting();
        tooMuch = Infinity; // that was not the load either
        onMs = 0;
        good = 0;
        bad = Infinity;
        const back = before;
        beginLowering();
        set(back, 'not-the-limit', isLow() && split);
        return;
      }
    }
    prevFps = fps;
    if (load <= min) {
      lookSoon();
      settle();
    } else set(other(load * Math.min(C.down, (C.margin * fps) / aim), how()) ?? min, reason, how());
  }

  function judgeScroll() {
    const now = (1000 * scrollN) / scrollSum;
    lowN += scrollN;
    lowSum += scrollSum;
    scrollN = scrollSum = 0;
    if (now >= C.watch * aim) return;
    if (!scrollFirst) scrollFirst = { load, fps: now };
    else if (load <= scrollFirst.load / 2 || load <= min) {
      if (lowSum < C.scrollSureMs) {
        if (load <= min) return;
      } else if ((1000 * lowN) / lowSum < scrollFirst.fps * C.helps) {
        scrollIgnore = true;
        ceil = 1;
        waitMs = failMs = C.scrollFreeMs;
        return;
      }
    }
    if (load <= min) return;
    ceil = Math.max(min, load / C.trial);
    bad = Math.min(bad, load);
    endLook();
    trialFrom = early = probeFps = 0;
    waitMs = failMs = C.trialKnownMs;
    set(other(load * Math.min(C.down, (C.margin * now) / aim), how()) ?? min, 'scroll', how());
    settle();
  }

  const setGoal = (g) => {
    if (g === goal) return;
    goal = g;
    C.onGoal?.(g);
  };
  /** Not smooth even at the lowest: the second target, and what it leaves goes back to the picture. */
  function goLow() {
    aim = goal = C.low;
    good = 0;
    bad = Infinity;
    ceil = 1;
    scrollFirst = null;
    scrollIgnore = false;
    trialFrom = early = 0;
    waitMs = failMs = C.trialWaitMs;
    slowRun = 0;
    hot = false;
    split = how(); // the same picture at the lowest load
    C.onGoal?.(goal);
    state = 'measuring';
    beginLowering();
    judge();
  }

  function judge() {
    if (look) {
      const { to, reason } = look;
      endLook();
      remeasure();
      if (!raise(to, reason, true)) settle();
      return;
    }
    if (probeFps) {
      const free = !near && fps * C.probeFree > probeFps;
      const sure = !near;
      const top = Math.max(fps, probeFps);
      probeFps = 0;
      if (!free) {
        paid = sure;
        floorRun = 0;
        set(min, 'trial-failed');
        settle();
        return;
      }
      aim = top;
      verdicts++;
      unsure ||= starting();
      tooMuch = Infinity; // that was not the load either
      onMs = 0;
      good = 0;
      bad = Infinity;
      state = 'measuring'; // and from here up again
      beginLowering();
    }
    // A rate the page merely reaches (not the display's own) wanders: allow it more.
    const smooth = fps >= (aim < goal ? (state === 'measuring' || trialFrom ? C.climb : C.watch) : isLow() ? C.lowSmooth : C.smooth) * aim;
    if (trialFrom) {
      const from = trialFrom;
      trialFrom = 0;
      const extra = early;
      early = 0;
      if (smooth) {
        waitMs = C.trialNextMs;
        paid = false; // smooth above the lowest setting: that was another scene, or another time
        if (!quick && aim >= goal && load < ceil && load >= C.stale * bad) {
          // Something else kept the device busy then. Search again instead of one small step after the other.
          state = 'measuring';
          good = load;
          bad = tooMuch = Infinity;
          judge();
          return;
        }
        if (quick) quick = C.quickWaitMs;
      } else {
        if (quick) quick = Math.min(C.quickMs, quick * 2);
        if (extra) waitMs = Math.max(C.trialWaitMs, failMs * 2 - extra);
        else waitMs = failMs = Math.min(C.trialWaitMaxMs, failMs * 2);
        tooMuch = Math.min(tooMuch, C.cost(load, split));
        set(from, 'trial-failed');
      }
      settle();
      return;
    }
    if (state === 'settled') {
      if (goal < C.aim && load >= 1 && fps >= C.smooth * C.aim) setGoal(C.aim); // it was only hot, or still starting
      onMs = fps >= C.smooth * goal ? onMs + C.windowMs : 0;
      if (unsure && !near && !starting()) {
        // Everything is slow while a page starts, whatever is drawn. Now it is not starting any more.
        unsure = false;
        if (aim < goal && fps < C.smooth * goal) {
          aim = goal;
          onMs = floorRun = slowRun = 0;
          if (load > min) {
            state = 'measuring';
            good = 0;
            bad = Infinity; // what was slow while starting may fit now
            tooMuch = Infinity;
            beginLowering();
            first = { load, fps, near };
            prevFps = fps;
            set(min, 'slower', how()); // one look at the lowest setting answers it
            return;
          }
        }
      }
      if (onMs && (verdicts < 2 || onMs >= C.againMs * 2 ** (verdicts - 2))) aim = goal; // what held the rate down is gone
      floorRun = load <= min && min < 1 && !smooth && !near && !(C.low && goal > C.low) ? floorRun + 1 : 0;
      if (floorRun >= (C.restored?.limit && !verdicts ? C.probeKnown : C.probeAfter) * 2 ** Math.min(verdicts, 6) && !paid) {
        const to = other(load * C.probe);
        const was = fps;
        if (to !== null) {
          set(to, 'trial');
          probeFps = was;
          return;
        }
      }
      missRun = isLow() && aim >= goal && load > min && !near && fps < C.lowMiss * aim ? missRun + 1 : 0;
      if (missRun >= 3 && fps >= C.lowWatch * aim) {
        const to = other(load / C.trial, how());
        bad = Math.min(bad, load);
        waitMs = failMs = C.trialKnownMs;
        set(to ?? min, 'slower', how());
        settle();
        return;
      }
      slowRun = fps < (load <= min && C.low && goal > C.low ? C.lowBelow : isLow() && aim >= goal ? C.lowWatch : C.watch) * aim ? slowRun + 1 : 0;
      if (slowRun >= (grew ? 1 : 2)) {
        slowRun = 0;
        if (load <= min && C.low && goal > C.low && min < 1) return void goLow();
        if (load > min) {
          state = 'measuring';
          hot = true;
          aim = goal; // judge from scratch
          good = 0;
          bad = load;
          beginLowering();
          lowerFrom('slower');
          return;
        }
      }
      calmMs = smooth ? calmMs + C.windowMs : 0;
      heldMs = smooth || (isLow() && fps >= C.smooth * aim) || (load <= min && paid) ? heldMs + C.windowMs : 0;
      const limit = load <= min && paid; // too slow at any setting: that hardly changes
      const hold = limit ? C.rememberLimitMs : C.rememberMs;
      if (heldMs >= hold && heldMs < hold + C.windowMs) C.onHeld?.({ load, split, ceil, goal, limit });
      if (load < ceil && calmMs >= waitMs && !full()) {
        const to = other(load * C.trial);
        calmMs = 0;
        raise(to, 'trial');
      }
      return;
    }
    if (smooth) {
      good = Math.max(good, load);
      if (bad === Infinity) {
        if (load >= ceil || full()) settle();
        else if (quick) {
          const calm = calmMs; // adds up from scene to scene
          settle();
          calmMs = calm + C.windowMs;
          waitMs = failMs = quick;
        } else {
          const up = isLow() ? clamp((C.margin * fps) / aim, C.trial, C.up) : C.up;
          const to = other(C.step(load, load * up, split));
          if (!raise(to, 'room')) settle();
        }
        return;
      }
    } else {
      bad = Math.min(bad, load);
      if (raised && !hot) tooMuch = Math.min(tooMuch, C.cost(load, split));
      raised = false;
      if (!split) good = 0; // measured with the count alone: not the same picture any more
    }
    if (good) {
      if (good >= ceil) return void settle();
      // A load can be smooth once and slow the next time; never end on one that was slow.
      const next = bad / good <= C.close ? null : other(Math.min(Math.sqrt(good * bad), good * C.raise), how());
      const again = next !== null && C.cost(next, how()) > C.leap * C.cost(load, split) && C.cost(next, how()) > 0.7 * tooMuch;
      if (next === null || again || next >= bad || C.key(next, how()) === C.key(bad, how())) {
        set(good < bad ? good : bad * C.down, 'search');
        waitMs = hot ? C.trialWaitMs : C.trialKnownMs;
        failMs = waitMs / 2;
        lookSoon();
        hot = false;
        settle();
      } else set(next, 'search', how());
      return;
    }
    lowerFrom('slow');
  }

  C.onGoal?.(goal);
  C.apply(load, split, state === 'settled' ? 'restored' : 'start');
  return {
    /** Once per drawn frame: the time in ms, and how many splats are on screen (0 while loading; 1 for a mesh). */
    frame(t, drawn = 1, scrolling = false) {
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
      if (scrolling) {
        scrolledAt = t;
        if (scrollIgnore || t - changedAt < C.settleMs) return;
        scrollN++;
        scrollSum += d;
        if (scrollSum >= C.scrollMs && scrollN >= 8) judgeScroll();
        return;
      }
      if (t - steadyAt < (fps === null ? C.loadMs : C.settleMs) && t - changedAt < C.settleMaxMs) return;
      n++;
      sum += d;
      if (!Number.isFinite(bornAt)) bornAt = t;
      const now = (1000 * n) / sum;
      // Far too slow shows quickly; a near miss needs the whole window.
      const far = (state === 'measuring' || grew) && now < C.far * aim;
      if (sum < (far ? C.farMs : C.windowMs) || n < Math.min(far ? 8 : C.minFrames, (far ? C.farMs : C.windowMs) / C.pauseMs)) return;
      fps = now;
      near = t - sum - scrolledAt < C.scrollNearMs;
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
      const known = bad < Infinity || tooMuch < Infinity || quick > 0;
      if (known && last - bornAt < C.quickMs) {
        quick ||= C.quickWaitMs;
        if (trialFrom) {
          set(trialFrom, 'trial-failed'); // cut short: nothing known, so again early in the new scene
          calmMs = quick;
        }
      } else if (Number.isFinite(bornAt)) quick = 0; // not measured yet: a second restart for the same scene
      state = 'measuring';
      fps = null;
      bornAt = NaN;
      heldMs = floorRun = probeFps = 0;
      paid = unsure = false;
      tooMuch = Infinity;
      endLook();
      aim = C.aim;
      setGoal(C.aim);
      good = 0;
      bad = Infinity;
      slowRun = 0;
      trialFrom = 0;
      waitMs = failMs = C.trialWaitMs;
      hot = false;
      ceil = 1;
      scrollFirst = null;
      scrollIgnore = false;
      scrollN = scrollSum = 0;
      beginLowering();
      remeasure();
      if (load < min) set(min, 'start');
    },
    get load() { return load; },
    get split() { return split; },
    /** 'limit': as low as it may go, and still not smooth. */
    get state() {
      if (trialFrom || probeFps || look) return 'trial';
      return state === 'settled' && load <= min && min < 1 && fps !== null && fps < C.watch * goal ? 'limit' : state;
    },
    get fps() { return fps; },
    get aim() { return aim; },
    /** The target it chose: 60, or 30. */
    get goal() { return goal; },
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
 * A tile is `{ range(): object for tileRange, apply({scale, count, previous, reason}), mode?(), remember?, target?, first?, pace?(ms) }`.
 * `pace(ms)`: draw no more often than this (0: every frame).
 * The first tile's `target` (60, 30 or 'auto') is the page's.
 * What is remembered is kept per page and per mode (2D, 3D).
 */
export function createPageQuality({ store = storage(), key = '', wall = () => Date.now(), scrolling = () => false, options = {} } = {}) {
  const tiles = new Map(); // tile -> { range, now }
  let ctl = null;
  let lead = null; // the tile whose frames are the clock
  let leadAt = -Infinity;
  let target = 60;
  let first = 'scale';

  const id = () => `${KEY}${[...tiles.keys()][0]?.mode?.() ?? ''}:${target === 60 ? '' : `${target}:`}${first === 'scale' ? '' : `${first}:`}${key}`;
  const read = () => {
    try {
      const v = JSON.parse(store?.getItem(id()) || 'null');
      return v && v.load > 0 && v.load <= 1 && wall() - v.at >= 0 && wall() - v.at < REMEMBER_MS ? v : null;
    } catch {
      return null;
    }
  };
  const write = ({ load, split, ceil, goal, limit }) => {
    if (![...tiles.keys()].some((t) => t.remember !== false)) return;
    try {
      store?.setItem(id(), JSON.stringify({ load: Math.round(load * 1000) / 1000, split, ceil, goal, limit, at: wall() }));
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
  let paceMs = 0;
  const pace = (ms) => {
    for (const tile of tiles.keys()) tile.pace?.(ms);
  };
  const onGoal = (goal) => pace((paceMs = goal <= 30 ? 1000 / 30 : 0));
  const onLook = (on) => pace(on ? 0 : paceMs);
  const cost = (load, split) => {
    let sum = 0;
    for (const { range: r } of tiles.values()) {
      const q = qualityOf(r, load, split);
      sum += (r.byCount ? (q.count / r.levels[0]) ** COUNT_WEIGHT : 1) * (q.scale / r.scale) ** (2 * r.weight);
    }
    return sum;
  };
  const pushAll = (load, split, reason) => {
    for (const tile of tiles.keys()) push(tile, load, split, reason);
  };
  /** Raise by one scene level at most: the next one may cost several times as much. */
  const step = (from, to, split) => {
    let v = to;
    for (const { range: r } of tiles.values()) {
      const at = (x) => r.levels.indexOf(qualityOf(r, x, split).count);
      while (r.byCount && v > from && at(v) < at(from) - 1) v = Math.max(from, v / 1.04);
    }
    return v;
  };
  const drawnAt = (load, split) => [...tiles.values()].map((e) => Object.values(qualityOf(e.range, load, split)).join()).join('|');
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
      if (ctl) {
        tile.pace?.(paceMs);
        update(tile);
      }
      else {
        target = tile.target ?? 60;
        first = tile.first ?? 'scale';
        const goals = { first, aim: target === 'auto' ? 60 : target, low: target === 'auto' ? 30 : 0 };
        ctl = createAutoQuality({ ...goals, ...options, ...limits(), restored: tile.remember === false ? null : read(), apply: pushAll, key: drawnAt, step, cost, onHeld: write, onGoal, onLook });
      }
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
      ctl.frame(t, drawn, scrolling());
    },
    /** For stats(): what a tile draws now, and where the search is. */
    report(tile) {
      const q = tiles.get(tile)?.now;
      if (!ctl || !q) return null;
      const r1 = (x) => (x === null ? null : Math.round(x * 10) / 10);
      return { ...q, state: ctl.state, fps: r1(ctl.fps), aimFps: r1(ctl.aim), target: ctl.goal };
    },
  };
}

let page = null;
/** This document's one controller. */
export function pageQuality() {
  const path = typeof location === 'undefined' ? '' : location.pathname;
  if (page) return page;
  let at = -Infinity;
  if (typeof document !== 'undefined') document.addEventListener?.('scroll', () => (at = performance.now()), { passive: true, capture: true });
  page = createPageQuality({ key: path, scrolling: () => performance.now() - at < 150 });
  return page;
}

/** The `autoQuality` option: true or an object → its settings; unset / false → null. Throws on a bad value. */
export function resolveAutoQuality(v) {
  if (v === undefined || v === null || v === false) return null;
  const fail = (m) => {
    throw new TypeError(`@displayxr/inline3d: autoQuality ${m}`);
  };
  if (v !== true && typeof v !== 'object') fail('is true, false or an object.');
  const { floor = FLOOR_SCALE, count = false, maxSplats = null, method = 'resize', target = 60, first = 'scale', pace = true, remember = true, onChange = null } = v === true ? {} : v;
  if (typeof floor !== 'number' || !(floor >= 0.25 && floor <= 1)) fail('floor: a number from 0.25 to 1.');
  if (typeof count !== 'boolean') fail('count: true or false.');
  if (maxSplats !== null && !(Number.isFinite(maxSplats) && maxSplats > 0)) fail('maxSplats: a number above 0.');
  if (method !== 'resize' && method !== 'stretch') fail("method: 'resize' or 'stretch'.");
  if (![60, 30, 25, 'auto'].includes(target)) fail("target: 60, 30, 25 or 'auto'.");
  if (first !== 'scale' && first !== 'splats') fail("first: 'scale' or 'splats'.");
  if (typeof pace !== 'boolean') fail('pace: true or false.');
  if (onChange !== null && typeof onChange !== 'function') fail('onChange: a function.');
  return { floor, count, maxSplats, method, target, first, pace, remember: remember !== false, onChange };
}
