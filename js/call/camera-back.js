// call/camera-back.js — the call's camera ended by itself (the 3D runtime restarted, a USB camera was unplugged for a
// moment): open the SAME camera again as soon as it is back.
//
//  - Only the camera that was lost, by its deviceId, else by its label. Never "any camera": on some
//    phones the plain front lenses are the 3D camera's own pair, and opening one while the runtime
//    comes back would take it from head tracking.
//  - It looks after firstMs, on every `devicechange` and every stepMs, for windowMs, then gives up.
//  - A hidden page neither tries nor counts the time: on Android the app in front owns the camera.
//  - Only while the camera permission reads 'granted', so it never shows a prompt, and a camera the
//    user blocked stays off.
//
// No DOM and no globals besides timers: everything else is passed in.

/** How long, in visible time, the call looks for the camera it lost (ms). */
export const CAMERA_BACK_MS = 30000;
/** How often it looks in between `devicechange` events (ms). */
export const CAMERA_BACK_STEP_MS = 3000;
/** The first look (ms): a camera that just died can still be listed, and even open, for a moment. */
export const CAMERA_BACK_FIRST_MS = 1000;
/** A camera that was brought back and ends again within this time (ms) lived short; */
export const CAMERA_BACK_MIN_LIFE_MS = 30000;
/** after this many short lives in a row the call stops bringing it back. */
export const CAMERA_BACK_SHORT_MAX = 3;

/**
 * The listed camera that is the lost one, or null: the same deviceId, else the only camera with the
 * same (non-empty) label. Pure.
 * @param {Array<{kind: string, deviceId: string, label: string}>} devices
 * @param {{deviceId?: string|null, label?: string}} lost
 */
export function findLostCamera(devices, lost) {
  const cams = (devices || []).filter((d) => d.kind === 'videoinput' && d.deviceId);
  const byId = lost.deviceId ? cams.find((d) => d.deviceId === lost.deviceId) : null;
  if (byId) return byId;
  const named = lost.label ? cams.filter((d) => d.label === lost.label) : [];
  return named.length === 1 ? named[0] : null;
}

/**
 * Look for the lost camera and open it. `open(deviceId)` resolves with the opened camera;
 * `onBack(camera)` gets it; `onGiveUp(reason)` ('timeout' | 'permission') ends the search without
 * one. Returns `stop()`: no callback comes after it, and a camera that still opens is closed.
 * @param {{
 *   lost: {deviceId?: string|null, label?: string},
 *   mediaDevices: any, permissions: any, hidden: () => boolean,
 *   open: (deviceId: string) => Promise<any>, onBack: (camera: any) => void, onGiveUp: (reason: string) => void,
 *   log?: (tag: string, obj: object) => void, windowMs?: number, stepMs?: number, firstMs?: number,
 * }} o
 * @returns {() => void}
 */
export function bringCameraBack(o) {
  const { lost, mediaDevices: md, permissions, hidden, open, onBack, onGiveUp, log = () => {}, windowMs = CAMERA_BACK_MS, stepMs = CAMERA_BACK_STEP_MS, firstMs = CAMERA_BACK_FIRST_MS } = o;
  let live = true;
  let busy = false;
  let again = false; // a devicechange during an attempt: look once more right after it
  let left = windowMs;
  let timer = null;

  const stop = () => {
    live = false;
    clearTimeout(timer);
    md?.removeEventListener?.('devicechange', look);
  };
  const giveUp = (reason) => {
    stop();
    log('camera-back', { ok: false, reason });
    onGiveUp(reason);
  };
  const next = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!hidden()) left -= ms;
      look();
    }, ms);
  };
  async function look() {
    if (!live) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    again = false;
    let camera = null;
    let reason = null;
    if (!hidden()) {
      const t0 = Date.now(); // a try counts too: a runtime can take seconds to refuse
      try {
        if ((await permissions.query({ name: 'camera' })).state !== 'granted') reason = 'permission';
      } catch {
        reason = 'permission'; // cannot tell: opening it could show a prompt
      }
      if (live && !reason) {
        try {
          const d = findLostCamera(await md.enumerateDevices(), lost);
          if (d && live) camera = await open(d.deviceId);
        } catch (err) {
          log('camera-back-try', { error: String((err && (err.code || err.name)) || err) });
        }
      }
      left -= Date.now() - t0;
    }
    busy = false;
    if (!live) {
      camera?.close?.();
      return;
    }
    if (camera) {
      stop();
      log('camera-back', { ok: true });
      onBack(camera);
    } else if (reason) giveUp(reason);
    else if (left <= 0) giveUp('timeout');
    else next(again ? 0 : Math.min(stepMs, left));
  }

  md?.addEventListener?.('devicechange', look);
  log('camera-back-wait', { label: lost.label || '', ms: windowMs });
  next(Math.min(firstMs, left));
  return stop;
}
