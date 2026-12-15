// A <video> whose picture moves on after chosen draws, and a 2D context that records which picture
// each draw took. `VideoFrame` reads the current picture, as the browser's does.

export function liveVideo({ width = 1280, height = 480, changeAfter = [], refuse = false } = {}) {
  let left = new Set(changeAfter);
  let drawn = 0;
  let open = 0;
  const v = {
    readyState: 4,
    videoWidth: width,
    videoHeight: height,
    currentSrc: 'a',
    picture: 1,
    asked: 0,
    framesOpen: () => open,
    /** Count draws from now; the picture moves on after these ones (1 = after the next draw). */
    changeAfter(list) {
      left = new Set(list);
      drawn = 0;
    },
    _drawn() {
      const pic = v.picture;
      if (left.has(++drawn)) v.picture++;
      return pic;
    },
    _frame() {
      v.asked++;
      if (refuse) throw Object.assign(new Error('tainted'), { name: 'SecurityError' });
      open++;
      return { timestamp: v.picture * 33333, close: () => open-- };
    },
  };
  return v;
}

globalThis.VideoFrame = class {
  constructor(v) {
    Object.assign(this, v._frame());
  }
};

export function recordingCtx(video) {
  const state = {
    draws: [],
    x: 0,
    clearRect: () => (state.draws.length = 0),
    translate: (x) => (state.x = x),
    restore: () => (state.x = 0),
    drawImage: (src, ...a) => state.draws.push({ pic: src === video ? video._drawn() : null, dx: a.length >= 8 ? a[4] : a[0], at: state.x }),
  };
  return new Proxy(state, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, val) => ((t[k] = val), true) });
}

/** The picture each half ended up with: the last draw at each of the two destinations. */
export function halves(g) {
  const by = new Map();
  for (const d of g.draws) by.set(`${d.at}:${d.dx}`, d.pic);
  return [...by.values()];
}
