// inline3d-same-picture.js — both eyes of a side-by-side <video> from ONE picture. Internal.
//
// A browser may put a new picture in a <video> at any moment, also between two drawImage() calls of
// one task (Chromium reads the current picture anew for each call, and another thread replaces it).
// A tile that draws its left and right half separately can then show two different pictures: wrong
// depth on anything that moves, or a flicker. The busier the main thread, the more often.
//
// The check costs no pixels: the picture's timestamp is read before and after the draws, and the
// draws are repeated only when it moved. `new VideoFrame(video)` is a reference to the decoded
// picture, not a copy. The drawing itself stays `drawImage(video)`: drawing from the VideoFrame
// would hold one picture too, but Chromium then prepares it once per draw instead of once per picture
// (and through a full-size copy when it was decoded in software).

/** How often one paint may draw. A picture lasts 16 ms or more, so a second repeat is already rare. */
const MAX_DRAWS = 3;

/** Videos the page may not read (cross-origin without CORS), by the source that refused. */
const refused = new WeakMap();

const sourceOf = (v) => v.srcObject || v.currentSrc || v.src || null;

/** The timestamp of the picture `video` shows now; null when it cannot be told. */
function pictureStamp(video) {
  if (typeof VideoFrame !== 'function' || !video || !video.videoWidth) return null;
  if (refused.has(video) && refused.get(video) === sourceOf(video)) return null;
  let frame = null;
  try {
    frame = new VideoFrame(video);
    return frame.timestamp;
  } catch (err) {
    if (err && err.name === 'SecurityError') refused.set(video, sourceOf(video));
    return null;
  } finally {
    // At once: a hardware decoder has few buffers, and an open frame holds one.
    if (frame) frame.close();
  }
}

/**
 * Run `draw(attempt)`, which draws from `video` more than once, so that all its draws come from the
 * same picture. `draw` must cover what an earlier attempt left. A source that is not a <video>, or
 * one whose picture cannot be identified, is drawn once, as without this.
 */
export function drawSamePicture(video, draw) {
  let before = pictureStamp(video);
  draw(0);
  for (let n = 1; n < MAX_DRAWS && before !== null; n++) {
    const after = pictureStamp(video);
    if (after === null || after === before) return;
    before = after;
    draw(n);
  }
}
