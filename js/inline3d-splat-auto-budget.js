// inline3d-splat-auto-budget.js — `perf: { splatBudget: 'auto' }` on a Streamed SOG: find the splat
// count this device can draw smoothly, by measuring it.
//
// Why measure. The same scene runs at full detail on a laptop and at half the frame rate on a
// tablet, and no device name or GPU string says which. Measured on an Android 3D tablet (two views,
// a 1.18M-gaussian scene): the splat COUNT was the main lever (1.18M → 600k about doubled the frame
// rate), while half the resolution per axis gave about a third more. So this moves the count only.
//
// How. Start low, so the first seconds are smooth. Once the count on screen is steady, measure the
// frames that really arrive (the interval between draws; GPU work is not visible in the time a draw
// call takes). Smooth means 60 a second, also on a faster display: it does not pay with detail for
// frames few people miss. While it is smooth, double the count; the first slow
// count and the last smooth one then close in on each other, and the search ends on the highest
// count that was smooth. After that it only watches: if the device gets clearly slower later (heat,
// another app), it steps down again, never up.
//
// If fewer splats do not help, something else sets the rate (a 30 or 50 Hz display, a browser that
// delivers every second frame, a busy page). Then that rate is the one to hold, and the search
// starts again from there: no detail is given up for a rate this page cannot reach.
//
// Opt-in, and pure: no engine, no DOM, no timers. The adapter calls frame() once per drawn frame.

export const AUTO_BUDGET = Object.freeze({
  start: 300000,
  min: 150000,
  up: 2,
  down: 0.7,
  close: 1.2, // the slow and the smooth count are this near: done
  aim: 60, // frames a second to hold, where the display and the page can
  smooth: 0.93, // of that rate counts as holding it
  watch: 0.8, // once settled: step down only below this share, twice in a row
  settleMs: 1500, // after a change, before measuring
  settleMaxMs: 10000, // … and at most this long when the count never gets steady
  windowMs: 2000,
  minFrames: 20,
  pauseMs: 250, // a longer gap is a pause (hidden tab, scrolled away), not a slow frame
  helps: 1.07, // a step down that gains less than this did not help
  useless: 3, // this many in a row: the splats are not the limit
});

/**
 * @param {{ max: number, apply: (budget:number) => void, start?: number, min?: number }} o
 *        `max`: the finest level's count (or the page's own limit).
 * @returns {{ frame(t:number, drawn:number):void, restart(t?:number):void, readonly budget:number,
 *            readonly state:'measuring'|'settled', readonly fps:number|null, readonly aim:number }}
 */
export function createAutoBudget(o) {
  const C = { ...AUTO_BUDGET, ...o };
  const max = Math.max(1, Math.floor(C.max));
  const min = Math.min(max, Math.floor(C.min));
  let budget = Math.min(max, Math.max(min, Math.floor(C.start)));
  let state = 'measuring';
  let fps = null;
  let aim = C.aim;
  let good = 0; // the highest count that was smooth
  let bad = Infinity; // the lowest that was not
  let before = budget; // where the search began: the detail to go back to
  let prevFps = null;
  let uselessRun = 0;
  let slowRun = 0;

  let last = NaN;
  let changedAt = NaN;
  let drawnRef = NaN;
  let steadyAt = NaN;
  let n = 0;
  let sum = 0;

  const clearWindow = () => {
    n = 0;
    sum = 0;
  };
  const set = (b) => {
    if (b === budget) return;
    budget = b;
    changedAt = NaN;
    drawnRef = NaN;
    clearWindow();
    C.apply(b);
  };
  const lower = () => Math.max(min, Math.floor(budget * C.down));

  function judge() {
    if (state !== 'measuring') {
      slowRun = fps < C.watch * aim ? slowRun + 1 : 0;
      if (slowRun >= 2) {
        slowRun = 0;
        set(lower());
      }
      return;
    }
    if (fps >= C.smooth * aim) good = Math.max(good, budget);
    else bad = Math.min(bad, budget);

    if (good && bad === Infinity) {
      if (budget >= max) state = 'settled';
      else set(Math.min(max, Math.ceil(budget * C.up)));
      return;
    }
    if (good) {
      // A count can be smooth once and slow the next time; never end on one that was slow.
      if (bad / good <= C.close) {
        state = 'settled';
        set(good < bad ? good : Math.max(min, Math.floor(bad * C.down)));
      } else set(Math.round(Math.sqrt(good * bad)));
      return;
    }
    // Slow so far. Do fewer splats help at all?
    uselessRun = prevFps !== null && fps < prevFps * C.helps ? uselessRun + 1 : 0;
    prevFps = fps;
    if (uselessRun >= C.useless || (budget <= min && uselessRun > 0)) {
      aim = fps;
      bad = Infinity;
      prevFps = null;
      uselessRun = 0;
      set(before);
    } else if (budget <= min) state = 'settled';
    else set(lower());
  }

  C.apply(budget);
  return {
    frame(t, drawn) {
      const d = t - last;
      last = t;
      if (!(d > 0) || d > C.pauseMs) {
        // First frame, or back from a pause: measure afresh (the settling clock too).
        changedAt = t;
        steadyAt = t;
        drawnRef = drawn;
        clearWindow();
        return;
      }
      if (!Number.isFinite(changedAt)) {
        changedAt = t;
        steadyAt = t;
        drawnRef = drawn;
      }
      // Levels still streaming in: the count moves, so a measurement now says nothing.
      if (!(Math.abs(drawn - drawnRef) <= 0.02 * Math.max(1, drawnRef))) {
        drawnRef = drawn;
        steadyAt = t;
        if (t - changedAt < C.settleMaxMs) clearWindow();
      }
      const steady = drawn > 0 && t - steadyAt >= C.settleMs;
      if (!steady && t - changedAt < C.settleMaxMs) return;
      n++;
      sum += d;
      if (sum < C.windowMs || n < Math.min(C.minFrames, C.windowMs / C.pauseMs)) return;
      fps = (1000 * n) / sum;
      clearWindow();
      judge();
    },
    /** The canvas changed size: the old answer no longer holds. Search again from here. */
    restart() {
      state = 'measuring';
      aim = C.aim;
      good = 0;
      bad = Infinity;
      before = budget;
      prevFps = null;
      uselessRun = 0;
      slowRun = 0;
      changedAt = NaN;
      drawnRef = NaN;
      clearWindow();
    },
    get budget() {
      return budget;
    },
    get state() {
      return state;
    },
    get fps() {
      return fps;
    },
    get aim() {
      return aim;
    },
  };
}
