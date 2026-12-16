// camera/pair-format.js — is the frame on screen still a PAIR? (pure; shared by /camera and /call)
//
// A device's stereo pair is side by side only while its two lenses are. Turn a tablet or a phone by
// a quarter and the baseline is vertical: there is no horizontal stereo to send, so the browser
// delivers ONE upright eye on the same track (2560x720 becomes 720x1280). Nothing else says so: the
// track, its label and its `displayxrStereo` hint stay as they were. The frame's shape does.
//
// The rule. A pair of aspect A holds two eyes of aspect A/2; one eye turned upright has aspect 2/A.
// A and 2/A are always on opposite sides of sqrt(2), so a frame is the pair while it is on the
// pair's own side of sqrt(2), and one eye on the other:
//
//   2560x720  (3.56)  <->  720x1280 (0.56)      landscape eyes
//   1440x1280 (1.13)  <->  1280x720 (1.78)      portrait eyes: NOT "portrait = mono"
//
// It needs no list of sizes, ignores a rescale (1280x480 to 2560x720 is still a pair) and a half
// turn (same shape), and works on a receiver, where WebRTC changes the size but not the aspect.

/** A frame this small is a placeholder some engines show before the first picture, not a size. */
const MIN_PX = 16;
// Below this a "pair" would hold eyes narrower than 0.4 (a 9:20 phone eye is 0.45): it is one
// upright eye, and the pair it came from has aspect 2/a.
const PAIR_ASPECT_MIN = 0.8;

/** How long a new shape must hold before the format follows it: about three camera frames. */
export const FORMAT_SETTLE_MS = 100;

const known = (w, h) => w >= MIN_PX && h >= MIN_PX;

/**
 * The aspect of the pair behind a w x h frame of a source known to be stereo: the frame's own, or,
 * when the frame is too narrow to hold two eyes (the camera was OPENED turned), that of the pair
 * the single eye came from. Null for an unknown size. Pure.
 */
export function pairAspect(w, h) {
  if (!known(w, h)) return null;
  const a = w / h;
  return a >= PAIR_ASPECT_MIN ? a : 2 / a;
}

/**
 * What a w x h frame of a source declared `format` holds: 'sbs' | 'mono', or null when the size says
 * nothing yet (0x0). `pair` is the pair's aspect ({@link pairAspect}). Pure.
 * @param {'sbs'|'mono'} format
 * @param {number|null} pair
 */
export function frameFormat(format, pair, w, h) {
  if (!known(w, h)) return null;
  if (format !== 'sbs') return 'mono';
  if (!pair) return pairAspect(w, h) === w / h ? 'sbs' : 'mono';
  return w / h > Math.SQRT2 === pair > Math.SQRT2 ? 'sbs' : 'mono';
}

/**
 * Is a w x h frame the pair that a `monoW` x `monoH` upright eye came from (its aspect is 2/a, within
 * 5 %)? For a receiver told "mono" whose frames are still, or already, the pair: the message and the
 * video of a turn arrive in either order. A plain webcam turned by a quarter never matches. Pure.
 */
export function isPairOfEye(monoW, monoH, w, h) {
  if (!known(monoW, monoH) || !known(w, h)) return false;
  return Math.abs(((w / h) * (monoW / monoH)) / 2 - 1) < 0.05;
}

/**
 * The pair's aspect as an opened TRACK states it, or null (then the first frame decides). A track
 * that describes itself as stereo lists the pair as its largest mode, whatever way the device is
 * held when it opens; for any other only a size wide enough to be a pair by itself counts (a canvas
 * stream reports a placeholder size until it is painted). Pure apart from the track's getters.
 */
export function trackPairAspect(track) {
  let s = {};
  let c = {};
  try {
    s = track?.getSettings?.() || {};
    c = track?.getCapabilities?.() || {};
  } catch {
    /* no settings or capabilities: the first frame decides */
  }
  if (s.displayxrStereo && c.width?.max && c.height?.max) return pairAspect(c.width.max, c.height.max);
  return s.width / s.height > 2.5 ? pairAspect(s.width, s.height) : null;
}
