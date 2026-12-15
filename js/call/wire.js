// call/wire.js — the pure half of @displayxr/inline3d/call: the wire format, the routing table,
// the convergence math, room ids and invite links. No DOM, no WebRTC, so every rule the module
// relies on is checkable under `node --test` (test/call.test.mjs).
//
// PREVIEW tier — see docs/sdk-stability.md and docs/rfcs/0002-video-call.md.

/** Wire-format version carried in every `hello`. Bumped only for an incompatible change. */
export const WIRE_VERSION = 1;

/** The SDK version string a `hello` reports (informational; never used for routing). */
export const CALL_SDK = 'inline3d-call/1';

/** Formats a sender may declare. Anything else — or no hello at all — is read as `'mono'`. */
export const CALL_FORMATS = Object.freeze(['sbs', 'mono']);

// The side-by-side geometry (what counts as a pair, eye crops, the mirror-and-swap self view)
// moved to js/camera/geometry.js in C2 — `/camera` owns it, `/call` consumes it. Re-exported here
// so every in-tree import and test path keeps resolving.
export { SBS_ASPECT_MIN, looksSbs, eyeCropRect, eyeOutputSize, mirrorSwapOps, mirrorSwapPixels } from '../camera/geometry.js';
export { CONVERGENCE_ALPHA, CONVERGENCE_MAX_FRACTION, DEPTH_RANGE_FRACTION } from '../camera/converge.js';

/** Default and hard cap of participants in a full-mesh call (including yourself). */
export const DEFAULT_MAX_PEERS = 4;
export const MESH_HARD_CAP = 4;

/** `hint` messages are rate-limited to this many per second, on the sender AND the receiver. */
export const HINT_MAX_HZ = 5;

/**
 * `conv` (sender-measured auto-convergence, docs/call.md): a sender broadcasts at most this many
 * per second; a receiver accepts at most `CONV_RECV_MAX_HZ`. A sender whose value has not changed
 * still sends one every `CONV_HEARTBEAT_MS`; a receiver that has heard nothing for `CONV_FRESH_MS`
 * goes back to measuring the received frames itself.
 */
export const CONV_MAX_HZ = 5;
export const CONV_RECV_MAX_HZ = 10;
export const CONV_HEARTBEAT_MS = 400;
export const CONV_FRESH_MS = 1200;
/** `conv.d` is a fraction of the per-eye width; anything beyond ±this is not a face's disparity. */
export const CONV_MAX_FRAC = 0.5;

/**
 * App messages (`handle.send` / `handle.broadcast`, docs/call.md § Headless): `{ type: 'app', d }`
 * on the call's data channel. The serialised message is at most `APP_MAX_BYTES` (UTF-8), and a
 * sender sends at most `APP_MAX_PER_SEC` to one peer in any second (a receiver drops anything
 * beyond `APP_RECV_MAX_PER_SEC`: network jitter can bunch a legal burst).
 */
export const APP_MAX_BYTES = 16 * 1024;
export const APP_MAX_PER_SEC = 20;
export const APP_RECV_MAX_PER_SEC = 40;
/** A display name (`hello.name`, the `name` option) is at most this many characters. */
export const NAME_MAX_CHARS = 64;

/** Plausible subject distances, mm. A hint outside this is ignored as noise. */
export const SUBJECT_Z_MIN_MM = 150;
export const SUBJECT_Z_MAX_MM = 5000;

// ── room ids and invite links ──────────────────────────────────────────────────────────────

/** Room ids are base64url, at least 16 chars (96 bits). Generated ones are 22 chars (128 bits). */
export const ROOM_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
export const ROOM_ID_BYTES = 16;

/**
 * An unguessable, URL-safe room id: 128 random bits, base64url (22 chars). The id IS the only
 * access control an anonymous call has, so it comes from `crypto.getRandomValues`, never
 * `Math.random`.
 * @param {(a: Uint8Array) => Uint8Array} [getRandomValues]  injectable for tests
 */
export function newRoomId(getRandomValues) {
  const bytes = new Uint8Array(ROOM_ID_BYTES);
  const fill = getRandomValues || ((a) => globalThis.crypto.getRandomValues(a));
  fill(bytes);
  return base64url(bytes);
}

/** A random peer id: 64 bits, base64url (11 chars). Unique within a room, not a secret. */
export function newPeerId(getRandomValues) {
  const bytes = new Uint8Array(8);
  const fill = getRandomValues || ((a) => globalThis.crypto.getRandomValues(a));
  fill(bytes);
  return base64url(bytes);
}

export function base64url(bytes) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + A[(n >> 6) & 63] + A[n & 63];
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i] << 16;
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63];
  } else if (rest === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + A[(n >> 6) & 63];
  }
  return out;
}

export function isValidRoomId(room) {
  return typeof room === 'string' && ROOM_ID_RE.test(room);
}

/**
 * The room carried by an invite link, or null. Reads the URL FRAGMENT only (`#room=…`), which a
 * browser never sends to a server, so the room never lands in an access log. Accepts a full URL,
 * a bare fragment (`#room=…` / `room=…`), or a `Location`. Other fragment params are ignored.
 * @param {string | {hash?: string, href?: string}} link
 */
export function parseInviteLink(link) {
  if (!link) return null;
  let hash = '';
  if (typeof link === 'object') hash = link.hash || (link.href ? String(link.href).split('#')[1] || '' : '');
  else {
    const s = String(link);
    const at = s.indexOf('#');
    hash = at >= 0 ? s.slice(at + 1) : s.includes('=') && !s.includes('://') ? s : '';
  }
  hash = hash.replace(/^#/, '');
  for (const part of hash.split('&')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (decodeURIComponent(part.slice(0, eq)) !== 'room') continue;
    const room = decodeURIComponent(part.slice(eq + 1));
    return isValidRoomId(room) ? room : null;
  }
  return null;
}

/**
 * Build an invite link: `base` with its fragment replaced by `#room=<room>`. The query string is
 * kept (a sample's `?signal=` must survive the hop); any existing fragment is dropped.
 */
export function buildInviteLink(base, room) {
  if (!isValidRoomId(room)) throw new Error(`@displayxr/inline3d/call: invalid room id "${room}"`);
  const b = String(base || '').split('#')[0];
  return `${b}#room=${room}`;
}

// ── hello / hint / state / conv ────────────────────────────────────────────────────────────

/**
 * Validate an incoming `hello`, filling the defaults a receiver may assume. Returns null for
 * something that is not a hello at all. Never throws: this reads data from another browser.
 *
 * `rectified` defaults to FALSE — a raw stereo camera (unrectified, possibly grayscale) is the
 * common case in the field, and a receiver must never assume more than it was told.
 */
export function normalizeHello(msg) {
  if (!msg || typeof msg !== 'object' || msg.type !== 'hello') return null;
  const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
  return {
    type: 'hello',
    v: typeof msg.v === 'number' ? msg.v : WIRE_VERSION,
    format: CALL_FORMATS.includes(msg.format) ? msg.format : 'mono',
    width: num(msg.width, 1, 16384),
    height: num(msg.height, 1, 16384),
    baselineMm: num(msg.baselineMm, 1, 1000),
    hfovDeg: num(msg.hfovDeg, 5, 170),
    rectified: msg.rectified === true,
    sdk: typeof msg.sdk === 'string' ? msg.sdk.slice(0, 64) : null,
    // The sender measures its own convergence and sends `conv` messages. Absent (an older sender) =
    // false: the receiver measures the decoded frames itself, as before.
    conv: msg.conv === true,
    // The sender's display name (`name` option, 1.48+), sanitised; null when absent or empty.
    name: sanitizeName(msg.name),
    // This side can carry a SECOND video track, the content tile (3D app share). Absent (an older
    // SDK) = false: the offerer then never adds the content transceiver for this pair.
    content: msg.content === true,
  };
}

/**
 * A display name as it may travel and be shown: a string, control characters removed (C0, DEL,
 * C1, and the bidi / zero-width format controls that can disguise a name), whitespace collapsed
 * and trimmed, at most `NAME_MAX_CHARS` characters (code points). Null for anything else or an
 * empty result. Never throws: this reads data from another browser. Pure.
 * @param {unknown} v
 * @returns {string|null}
 */
export function sanitizeName(v) {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const clean = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  const cps = Array.from(clean);
  return cps.length > NAME_MAX_CHARS ? cps.slice(0, NAME_MAX_CHARS).join('').trim() : clean;
}

/**
 * Build the `hello` this side sends. `conv: true` (advertised for a side-by-side sender only)
 * says this side sends `conv` messages.
 */
export function makeHello({ format, width, height, baselineMm, hfovDeg, rectified, conv, name, content } = {}) {
  const h = {
    type: 'hello',
    v: WIRE_VERSION,
    format: CALL_FORMATS.includes(format) ? format : 'mono',
    width: width || 0,
    height: height || 0,
    rectified: !!rectified,
    sdk: CALL_SDK,
  };
  if (Number.isFinite(baselineMm)) h.baselineMm = baselineMm;
  if (Number.isFinite(hfovDeg)) h.hfovDeg = hfovDeg;
  if (h.format === 'sbs' && conv) h.conv = true;
  const n = sanitizeName(name);
  if (n) h.name = n;
  if (content) h.content = true;
  return h;
}

// ── content (3D app share: a second, per-peer video track) ────────────────────────────────

/** A content stream's size is at most this on either side (a receiver ignores anything bigger). */
export const CONTENT_MAX_DIM = 16384;

/**
 * `content {on, format, width, height, convergence: {known, frac}, appName?}`: what this side is
 * sharing on its content track (docs/call.md § Sharing a 3D app). `on: false` = stopped (only `on`
 * is sent). `convergence.known` = the frames are display-referred and `frac` IS the disparity of
 * the sender's display plane as a fraction of the per-eye width (`zeroDisparityShiftFrac`, 0 for
 * a DisplayXR app in v1): a receiver applies it and never measures. Pure.
 */
export function makeContent({ on = true, format, width, height, convergence, appName } = {}) {
  if (!on) return { type: 'content', on: false };
  const fmt = CALL_FORMATS.includes(format) ? format : 'sbs';
  const dim = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= CONTENT_MAX_DIM ? Math.round(v) : 0);
  const known = !!(convergence && convergence.known);
  const f = known ? convergence.frac : null;
  const m = {
    type: 'content',
    on: true,
    format: fmt,
    width: dim(width),
    height: dim(height),
    convergence: known ? { known: true, frac: typeof f === 'number' && Number.isFinite(f) ? Math.max(-CONV_MAX_FRAC, Math.min(CONV_MAX_FRAC, f)) : 0 } : { known: false, frac: null },
  };
  const n = sanitizeName(appName);
  if (n) m.appName = n;
  return m;
}

/**
 * Validate an incoming `content`. Null for anything that is not one. `on` must be `true` to mean
 * on; a bad `format` reads as `'mono'` (never assume more than was said); sizes outside
 * 1..16384 read as null; a `convergence.frac` that is not finite or beyond ±CONV_MAX_FRAC makes
 * the convergence UNKNOWN; `appName` is sanitised (≤ 64 characters). Never throws: this reads data
 * from another browser.
 */
export function normalizeContent(msg) {
  if (!msg || typeof msg !== 'object' || msg.type !== 'content') return null;
  if (msg.on !== true) return { type: 'content', on: false, format: null, width: null, height: null, convergence: { known: false, frac: null }, appName: null };
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= CONTENT_MAX_DIM ? v : null);
  let convergence = { known: false, frac: null };
  try {
    const c = msg.convergence;
    if (c && typeof c === 'object' && c.known === true && typeof c.frac === 'number' && Number.isFinite(c.frac) && Math.abs(c.frac) <= CONV_MAX_FRAC) convergence = { known: true, frac: c.frac };
  } catch {
    /* a hostile getter */
  }
  return {
    type: 'content',
    on: true,
    format: CALL_FORMATS.includes(msg.format) ? msg.format : 'mono',
    width: num(msg.width),
    height: num(msg.height),
    convergence,
    appName: sanitizeName(msg.appName),
  };
}

/**
 * Wrap a page's app payload: `{ type: 'app', d: data }` serialised, or null when `data` cannot be
 * serialised (undefined, a function, a cycle, a BigInt) or the message is over `APP_MAX_BYTES`
 * (UTF-8). Returns the JSON string the data channel carries. Pure.
 * @param {unknown} data
 * @returns {{ json: string, bytes: number } | null}
 */
export function makeAppMessage(data) {
  if (data === undefined || typeof data === 'function') return null;
  let json;
  try {
    json = JSON.stringify({ type: 'app', d: data });
  } catch {
    return null;
  }
  if (typeof json !== 'string') return null;
  const bytes = utf8Length(json);
  return bytes > APP_MAX_BYTES ? null : { json, bytes };
}

/** An incoming `app` message: `{ data }`, or null when it is not one. Only this type reaches a page. */
export function normalizeApp(msg) {
  if (!msg || typeof msg !== 'object' || msg.type !== 'app' || !('d' in msg)) return null;
  return { data: msg.d };
}

function utf8Length(s) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(s).length;
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * A sliding-window counter: `gate(nowMs)` is true at most `max` times in any `windowMs`. The app
 * channel's per-peer cap (a burst of `max` is fine; the next one waits for the window). Pure.
 */
export function windowGate(max, windowMs = 1000) {
  const at = [];
  return (now) => {
    while (at.length && now - at[0] >= windowMs) at.shift();
    if (at.length >= max) return false;
    at.push(now);
    return true;
  };
}

/**
 * `conv {d, c?}`: the sender's measured disparity of the point between its subject's eyes, as a
 * FRACTION of its per-eye width (resolution-free: a receiver multiplies by the width of the frame it
 * decodes), `null` = nothing measured yet (the receiver holds what it had). `c` = the match
 * confidence (NCC, 0..1), informational.
 * @param {number|null} frac
 * @param {number|null} [ncc]
 */
export function makeConv(frac, ncc) {
  const m = { type: 'conv', d: typeof frac === 'number' && Number.isFinite(frac) ? Math.max(-CONV_MAX_FRAC, Math.min(CONV_MAX_FRAC, frac)) : null };
  if (typeof ncc === 'number' && Number.isFinite(ncc)) m.c = Math.max(0, Math.min(1, ncc));
  return m;
}

/**
 * Validate an incoming `conv`. Null for anything that is not one, or whose `d` is neither null nor
 * a finite number within ±CONV_MAX_FRAC. `c` is clamped to 0..1, or dropped. Never throws: this
 * reads data from another browser.
 */
export function normalizeConv(msg) {
  if (!msg || typeof msg !== 'object' || msg.type !== 'conv') return null;
  const d = msg.d;
  if (d !== null && !(typeof d === 'number' && Number.isFinite(d) && Math.abs(d) <= CONV_MAX_FRAC)) return null;
  const out = { type: 'conv', d };
  if (typeof msg.c === 'number' && Number.isFinite(msg.c)) out.c = Math.max(0, Math.min(1, msg.c));
  return out;
}

/** `hint {subjectZmm}`: a number in range, or null (ignored). */
export function normalizeHint(msg) {
  if (!msg || msg.type !== 'hint') return null;
  const z = msg.subjectZmm;
  return typeof z === 'number' && Number.isFinite(z) && z >= SUBJECT_Z_MIN_MM && z <= SUBJECT_Z_MAX_MM
    ? { type: 'hint', subjectZmm: z }
    : null;
}

/** `state {muted, cameraOff, speaking}` — booleans only. */
export function normalizeState(msg) {
  if (!msg || msg.type !== 'state') return null;
  return { type: 'state', muted: msg.muted === true, cameraOff: msg.cameraOff === true, speaking: msg.speaking === true };
}

/**
 * A minimum-interval gate: `gate(nowMs)` is true at most `hz` times a second (`slackMs` shortens
 * the interval by that much). Used on both ends
 * of `hint` so a chatty (or hostile) sender cannot drive the receiver's convergence at frame rate.
 */
export function rateGate(hz, slackMs = 0) {
  // `slackMs`: a timer-paced caller at exactly `hz` (the sender's `conv` tick) lands a few ms early
  // now and then; without slack every such tick is refused and the rate halves.
  const minMs = 1000 / hz - Math.max(0, slackMs);
  let last = -Infinity;
  return (now) => {
    if (now - last < minMs) return false;
    last = now;
    return true;
  };
}

// ── connection quality ─────────────────────────────────────────────────────────────────────

/**
 * The selected ICE candidate pair of one getStats() report: `{ path, rttMs }`. `path` is
 * `'relay'` when either end is relayed (TURN), else the local candidate's type (`'host'` /
 * `'srflx'` / `'prflx'`); null when no pair is selected yet. Chrome names the pair on the
 * `transport` stats; Firefox flags it `selected`. Pure: reads an RTCStatsReport (maplike).
 */
export function selectedPath(report) {
  const { pair, lc, rc } = selectedPair(report);
  if (!pair) return { path: null, rttMs: null };
  const lt = lc ? lc.candidateType : null;
  const path = lt === 'relay' || (rc && rc.candidateType === 'relay') ? 'relay' : ['host', 'srflx', 'prflx'].includes(lt) ? lt : null;
  const rtt = typeof pair.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null;
  return { path, rttMs: rtt };
}

/** Does the selected pair run through THIS side's relay (so on this side's TURN credentials)? Pure. */
export function usesOwnRelay(report) {
  const { lc } = selectedPair(report);
  return !!lc && lc.candidateType === 'relay';
}

function selectedPair(report) {
  const all = [];
  report.forEach((s) => all.push(s));
  const byId = (id) => (id && typeof report.get === 'function' ? report.get(id) : all.find((s) => s.id === id)) || null;
  const tr = all.find((s) => s.type === 'transport' && s.selectedCandidatePairId);
  const pair = (tr && byId(tr.selectedCandidatePairId)) || all.find((s) => s.type === 'candidate-pair' && s.selected) || all.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
  return pair ? { pair, lc: byId(pair.localCandidateId), rc: byId(pair.remoteCandidateId) } : { pair: null, lc: null, rc: null };
}

/**
 * The camera's outbound video quality from one getStats() report (`quality.out`). A pair can carry
 * TWO outbound video streams — the camera and the content sender (3D app share), which exists on
 * every pair that negotiated it and sits idle with no track until someone shares — so "the"
 * outbound-rtp is chosen, not taken as whichever comes last (taking the last one is what reported
 * 0×0 at 0 fps with no encoder while the camera was sending):
 *  1. the report whose `mid` is the camera transceiver's (`mid`), when known;
 *  2. never one whose media source (`mediaSourceId` → media-source `trackIdentifier`; outbound-rtp
 *     itself has no trackIdentifier in current engines) is in `excludeTrackIds` (the content track);
 *  3. of what is left, the one that has encoded the most frames (then sent the most bytes).
 * `prev` is the previous call's second return value (kbps needs two samples of the same stream).
 * Pure: reads an RTCStatsReport (maplike).
 * @param {any} report
 * @param {{ mid?: string|null, excludeTrackIds?: Set<string>, prev?: {id: string, bytes: number, t: number}|null }} [o]
 * @returns {{ out: { width: number, height: number, fps: number, codec: string|null, kbps: number|null, limitation: string|null, encoder: string|null, powerEfficient: boolean|null }|null, prev: {id: string, bytes: number, t: number}|null }}
 */
export function outboundVideoQuality(report, { mid = null, excludeTrackIds = null, prev = null } = {}) {
  const all = [];
  report.forEach((s) => all.push(s));
  const byId = (id) => (id && typeof report.get === 'function' ? report.get(id) : all.find((s) => s.id === id)) || null;
  let cands = all.filter((s) => s.type === 'outbound-rtp' && (s.kind || s.mediaType) === 'video');
  if (mid !== null && mid !== undefined) {
    const m = cands.filter((s) => s.mid !== undefined && String(s.mid) === String(mid));
    if (m.length) cands = m;
  }
  if (excludeTrackIds && excludeTrackIds.size) {
    cands = cands.filter((s) => {
      const src = byId(s.mediaSourceId);
      const tid = (src && src.trackIdentifier) || s.trackIdentifier;
      return !(tid && excludeTrackIds.has(tid));
    });
  }
  if (!cands.length) return { out: null, prev: null };
  const s = cands.reduce((a, b) => ((b.framesEncoded || 0) > (a.framesEncoded || 0) || ((b.framesEncoded || 0) === (a.framesEncoded || 0) && (b.bytesSent || 0) > (a.bytesSent || 0)) ? b : a));
  const src = byId(s.mediaSourceId);
  const codec = byId(s.codecId);
  const same = prev && prev.id === s.id && s.timestamp > prev.t;
  const out = {
    width: s.frameWidth || 0,
    height: s.frameHeight || 0,
    fps: s.framesPerSecond || (src && src.framesPerSecond) || 0,
    codec: (codec && codec.mimeType) || null,
    kbps: same ? Math.round(((s.bytesSent - prev.bytes) * 8) / (s.timestamp - prev.t)) : null,
    limitation: s.qualityLimitationReason || null,
    encoder: s.encoderImplementation || null,
    powerEfficient: typeof s.powerEfficientEncoder === 'boolean' ? s.powerEfficientEncoder : null,
  };
  return { out, prev: { id: s.id, bytes: s.bytesSent || 0, t: s.timestamp } };
}

// ── routing (RFC §3) ───────────────────────────────────────────────────────────────────────

/**
 * How a remote tile is drawn. The ONE table every tile goes through:
 *
 * | remote sends | local wall woven      | local wall 2D / absent |
 * |--------------|-----------------------|------------------------|
 * | `sbs`        | `woven-sbs`           | `flat-left`            |
 * | `mono`       | `lifted` (or `flat`)  | `flat`                 |
 * | no hello     | treated as `mono`     | `flat`                 |
 *
 * A mono peer on a woven wall is `lifted` — one lift() stream per peer (call/lift.js) — when the
 * `mono3D` option is on, a lift function resolved (`lift: true`) and a lift slot is free. Otherwise
 * it is `flat`, and `mono3d` says why: `'off'` (the page turned it off), `'unavailable'` (no lift
 * module, no provider, or it is still loading), `'budget'` (every lift slot is taken), or
 * `'failed'` (lift() failed for this tile).
 *
 * @param {{ format?: string|null, woven: boolean, mono3D?: 'auto'|'off'|Function, lift?: boolean, overBudget?: boolean, failed?: boolean }} p
 * @returns {{ route: 'woven-sbs'|'flat-left'|'flat'|'lifted', mono3d?: 'unavailable'|'off'|'lifted'|'budget'|'failed' }}
 */
export function routeFor({ format, woven, mono3D = 'auto', lift = false, overBudget = false, failed = false }) {
  const fmt = format === 'sbs' ? 'sbs' : 'mono';
  if (fmt === 'sbs') return { route: woven ? 'woven-sbs' : 'flat-left' };
  if (!woven) return { route: 'flat' };
  if (mono3D === 'off' || mono3D === false) return { route: 'flat', mono3d: 'off' };
  if (!lift) return { route: 'flat', mono3d: 'unavailable' };
  if (failed) return { route: 'flat', mono3d: 'failed' };
  if (overBudget) return { route: 'flat', mono3d: 'budget' };
  return { route: 'lifted', mono3d: 'lifted' };
}

/**
 * The badge a tile shows for a route, from THIS side's point of view: `3D` for a woven stereo
 * pair, `2D→3D` for a mono peer this side lifts, `2D` for anything shown flat.
 */
export function badgeFor(route) {
  return route === 'woven-sbs' ? '3D' : route === 'lifted' ? '2D→3D' : '2D';
}

// ── convergence (RFC 0002 §3) — moved to js/camera/converge.js in C2 (the self view and the remote
// tiles share one convergence state); re-exported so in-tree imports and test paths keep resolving.
export { focalPx, convergenceShiftPx, clampShift, lowPass, createConvergence } from '../camera/converge.js';

// ── weave liveness (displayxr-browser-pvt#172) ─────────────────────────────────────────────

/**
 * Is the inline-3D session actually LIVE — delivering stereo frames — yet?
 *
 * Browser bug displayxr-browser-pvt#172: a woven canvas registered BEFORE the browser's weave
 * session is live gets the whole side-by-side frame in EACH eye (L|R|L|R, flat) until a reload.
 * A call's self view is created at page load, exactly the case. The core exposes no "weave is
 * live" signal, so the module watches the session's own frames (the frozen `wall.session` /
 * `wall.refSpace` fields) and registers woven tiles only once `need` CONSECUTIVE frames have
 * located two or more views — the runtime is up and locating eyes. A session with no reference
 * space (views never readable) counts as live after `needNoPose` frames. Pure: feed it view counts.
 *
 * @param {{need?: number, needNoPose?: number}} [o]
 */
export function createLiveGate({ need = 10, needNoPose = 30 } = {}) {
  let run = 0;
  let frames = 0;
  let live = false;
  return {
    /** @param {number|null} viewCount  views located this frame; null = no reference space */
    feed(viewCount) {
      if (live) return true;
      frames++;
      if (viewCount === null) live = frames >= needNoPose;
      else {
        // >= 1, not >= 2: the browser's inline session reports ONE view on the viewer pose
        // (per-eye views live on each layer), verified on a real panel.
        run = viewCount >= 1 ? run + 1 : 0;
        live = run >= need;
      }
      return live;
    },
    get live() {
      return live;
    },
  };
}

// ── sending ────────────────────────────────────────────────────────────────────────────────

/**
 * Video `maxBitrate` (kbps) for one outgoing stream in a mesh. Full mesh means one upload per
 * remote peer, so the per-peer budget falls as the call grows. SBS carries two eyes, so it gets
 * roughly twice mono's. Numbers from P0 (2560x720 VP9 30 fps at ~3-4 Mbps).
 */
export function maxBitrateKbps(format, remotePeers) {
  const n = Math.max(1, remotePeers | 0);
  const sbs = format === 'sbs';
  const table = sbs ? [6000, 4000, 3000] : [2500, 1800, 1400];
  return table[Math.min(n, table.length) - 1];
}

/** Exponential backoff with a cap, and ±20% jitter from `rand` (0..1). */
export function backoffMs(attempt, { baseMs = 1000, maxMs = 30000, rand = Math.random } = {}) {
  const raw = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt)));
  return Math.round(raw * (0.8 + 0.4 * rand()));
}
