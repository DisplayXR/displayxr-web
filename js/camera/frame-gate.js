// camera/frame-gate.js — does this tile need its picture copied again? (/camera and /call)
//
// The self view and the call's tiles run on the page's animation frames, usually 60 a second, while a
// camera or a call delivers 30 pictures a second or fewer. Copying a 2560x720 video frame into a
// canvas again when nothing changed buys nothing, and on a tablet in a call those copies compete
// with the encoders, face tracking and the weave.
//
// This gates only the copy OUT OF THE VIDEO. A woven canvas is still repainted every session frame,
// by the core, from the canvas the copy went into: the weave needs that (inline3d.js `_frame`).
//
// The signal is `requestVideoFrameCallback`. `currentTime` is not one: on a live MediaStream Chrome
// advances it on every animation frame, whether a picture arrived or not.

/** No frame callback for this long: stop relying on it and copy on every paint, as without a gate (ms). */
export const FRAME_SIGNAL_MS = 500;
/** A depth shift that moved this far since the last copy needs a new one (source px per eye). */
const SHIFT_PX = 1;

/**
 * One gate per <video>. `due()` is true when the copy must be made: a new video frame, another target
 * canvas or layout (`key`), `force` (a depth cursor is drawn over the picture, so the picture under
 * it must be restored), or a depth shift that moved. It is always true while the video gives no
 * recent frame callback: a browser without it, a stalled stream, a fake video in a test.
 * `reset()` makes the next one due; `stop()` ends the callbacks.
 */
export function createFrameGate(video, { clock = () => performance.now() } = {}) {
  const can = typeof video?.requestVideoFrameCallback === 'function';
  let id = 0;
  let stopped = false;
  let signalAt = -Infinity; // the last frame callback
  let fresh = true;
  let canvas = null;
  let key = '';
  let forced = false;
  let drawn = 0;
  const arm = () => {
    if (can && !stopped) id = video.requestVideoFrameCallback(onFrame);
  };
  function onFrame() {
    fresh = true;
    signalAt = clock();
    arm();
  }
  arm();
  return {
    reset() {
      fresh = true;
    },
    stop() {
      stopped = true;
      if (can && id) video.cancelVideoFrameCallback?.(id);
    },
    /**
     * @param {object} target  the canvas the copy goes into
     * @param {string} k  everything else the copy depends on (sizes, route, mirror)
     * @param {boolean} [force]
     * @param {number} [shift]  the depth shift the copy is made with, source px
     */
    due(target, k, force = false, shift = 0) {
      const yes = fresh || force || forced || target !== canvas || k !== key || Math.abs(shift - drawn) >= SHIFT_PX || clock() - signalAt >= FRAME_SIGNAL_MS;
      forced = force; // one more copy after the cursor leaves: it takes the arrow out of the picture
      if (!yes) return false;
      fresh = false;
      canvas = target;
      key = k;
      drawn = shift;
      return true;
    },
  };
}
