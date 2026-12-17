// call/codec.js — which codec each video SENDER encodes, picked per sender after negotiation.
//
// Negotiation (call/sdp.js) offers VP9 > VP8 > AV1 > H.264, so by default every sender encodes VP9.
// That is wrong in one place: an Android device encodes VP8 / VP9 in software (libvpx on the CPU)
// but H.264 in hardware (MediaCodec), and a software encoder at side-by-side sizes starves the
// face tracker and the weave. So each sender may switch its OWN encoder with
// `RTCRtpSender.setParameters({ encodings: [{ codec }] })` (Chromium 126+), which changes what this
// side sends and nothing the far end sends.
//
// The rule (`videoCodec: 'auto'`, the default) switches a sender to H.264 only when ALL hold:
//   (0) this is an Android device (the only platform this is for; see below why desktop never is);
//   (a) H.264 is in the sender's negotiated codecs, so the far end can decode it;
//   (b) mediaCapabilities.encodingInfo says H.264 at this sender's size is supported AND
//       powerEfficient (a hardware encoder);
//   (c) the same query for VP9 is NOT powerEfficient (a machine with hardware VP9 keeps VP9).
// Failing (a) or (b), the same test runs for H.265. A desktop peer never negotiates H.264: the
// desktop browser cannot encode it, and a sendrecv transceiver only negotiates codecs both send and
// receive. Where both ends have hardware H.265, that is the Android sender's hardware option.
// Anything unknown (no mediaCapabilities, a query that throws, no track size) keeps the default.
// `'vp9' | 'h264' | 'h265' | 'vp8'` force that codec on every sender when it was negotiated
// (testing). A sender that picks neither H.264 nor H.265 is set to VP9 explicitly where VP9 was
// negotiated, so it can never end up on H.264 because the far end's answer happened to list it first.
//
// WHY (0). `powerEfficient: true` is a promise, not proof. Chrome 158 on macOS (headless and
// headed) answers `supported + powerEfficient` for H.264 Baseline / Main / High (VideoToolbox) and
// VP9 `powerEfficient: false`, so (a)-(c) alone pick H.264 — and then the WebRTC VideoToolbox
// encoder never emits a frame (any size, camera or canvas source), and the attempt also stops the
// page's camera from delivering frames, so even switching back to VP9 sends nothing: the far end
// sees a black tile for the whole call. Desktop gains nothing from H.264 anyway (VP9 is cheap
// there), so only an Android sender is ever switched by 'auto'.
//
// THE ENCODE WATCHDOG, for the senders that do switch (Android, or a forced 'h264' / 'h265'): the
// transport watches the sender's outbound-rtp `framesEncoded` (`watchEncode`): no new frame for
// ENCODE_WATCH_MS while the track is live, enabled and unmuted, its source keeps delivering frames
// (a camera that pauses, e.g. while another tab takes it, is not an encoder failure) and the pair
// is connected → that
// codec is not tried again by that transport, and the rule picks again: H.265 after a failed H.264
// where it holds, else VP9 (`send-codec-fallback`).
//
// THE DECODE WATCHDOG, on the receiving side (`watchDecode`): an H.264 / H.265 stream whose bytes
// keep arriving with no frame decoded for DECODE_WATCH_MS since its codec started (a receiver that
// negotiated the codec but cannot decode it), or for DECODE_STALL_MS once that codec decoded frames
// (a dead decoder: a frozen tile) → the receiver tells the sender once (`undecodable`), and the
// sender stops using that codec for that peer only. Pure, except `queryEncoding`, which calls the
// injected mediaCapabilities.

export { isAndroid } from '../inline3d-platform.js';

/** The `videoCodec` option's values. */
export const VIDEO_CODEC_CHOICES = Object.freeze(['auto', 'vp9', 'h264', 'h265', 'vp8']);

/**
 * H.264 needs more bits than VP9 for the same picture (roughly 30-40% at these sizes), so an H.264
 * sender's `maxBitrate` is the VP9 budget times this.
 */
export const H264_BITRATE_FACTOR = 1.4;

/** `videoCodec` option → one of VIDEO_CODEC_CHOICES ('auto' for anything else). Pure. */
export function normalizeVideoCodec(v) {
  const s = typeof v === 'string' ? v.toLowerCase() : '';
  return VIDEO_CODEC_CHOICES.includes(s) ? s : 'auto';
}

const nameOf = (c) => String((c && c.mimeType) || '').split('/')[1]?.toUpperCase() || '';

/**
 * Do two RTCRtpCodec dictionaries name the same codec? Both missing (the negotiated default) counts
 * as the same. Pure.
 */
export function sameCodec(a, b) {
  if (!a || !b) return !a && !b;
  return (
    String(a.mimeType).toLowerCase() === String(b.mimeType).toLowerCase() &&
    (a.clockRate || 0) === (b.clockRate || 0) &&
    (a.sdpFmtpLine || '') === (b.sdpFmtpLine || '')
  );
}

/**
 * The negotiated codec entry (from `sender.getParameters().codecs`) for a codec name, or null.
 * H.264: a `packetization-mode=1` entry first; VP9: profile 0 first (what every engine decodes);
 * H.265: Main profile (`profile-id=1`) first.
 * @param {Array<{mimeType: string, sdpFmtpLine?: string}>} codecs
 * @param {string} name  'VP9' | 'H264' | 'H265' | 'VP8' | 'AV1' (any case)
 */
export function findCodec(codecs, name) {
  const want = String(name || '').toUpperCase();
  const all = (Array.isArray(codecs) ? codecs : []).filter((c) => nameOf(c) === want);
  if (!all.length) return null;
  const fmtp = (c) => String(c.sdpFmtpLine || '');
  if (want === 'H264') return all.find((c) => /packetization-mode=1\b/.test(fmtp(c))) || all[0];
  if (want === 'VP9') return all.find((c) => !/profile-id=[1-9]/.test(fmtp(c))) || all[0];
  if (want === 'H265') return all.find((c) => /profile-id=1\b/.test(fmtp(c))) || all[0];
  return all[0];
}

/**
 * Which codec this sender should encode. Returns the codec NAME ('H264' | 'H265' | 'VP9' | 'VP8') to
 * set on `encodings[0].codec`: H.264 or H.265 when the rule (or a forced choice) picks it, else VP9
 * whenever VP9 was negotiated — explicitly, so the sender never falls onto H.264 as a negotiated default — and
 * null only when VP9 was not negotiated either (= leave the negotiated default). Pure — the truth
 * table is in test/call-codec.test.mjs.
 * @param {object} p
 * @param {string} [p.pref]  the `videoCodec` option
 * @param {Array<{mimeType: string, sdpFmtpLine?: string}>} p.codecs  the sender's negotiated codecs
 * @param {{supported?: boolean, powerEfficient?: boolean}|null} [p.h264]  encodingInfo for H.264 at this size (null = unknown)
 * @param {{supported?: boolean, powerEfficient?: boolean}|null} [p.h265]  encodingInfo for H.265 at this size (null = unknown)
 * @param {{supported?: boolean, powerEfficient?: boolean}|null} [p.vp9]  encodingInfo for VP9 at this size (null = unknown)
 * @param {boolean} [p.h264Failed]  this transport's H.264 encoder already failed the watchdog: never H.264 again (forced or not)
 * @param {boolean} [p.h265Failed]  the same for H.265
 * @param {boolean} [p.android]  (0) this device is Android (`isAndroid`); 'auto' never switches anywhere else
 * @returns {'H264'|'H265'|'VP9'|'VP8'|null}
 */
export function decideSendCodec({ pref = 'auto', codecs, h264 = null, h265 = null, vp9 = null, h264Failed = false, h265Failed = false, android = false }) {
  const fallback = findCodec(codecs, 'VP9') ? 'VP9' : null;
  const failed = { H264: h264Failed, H265: h265Failed };
  const choice = normalizeVideoCodec(pref);
  if (choice !== 'auto') {
    const name = choice.toUpperCase();
    if (failed[name]) return fallback;
    return findCodec(codecs, name) ? /** @type {any} */ (name) : fallback;
  }
  if (!android) return fallback; // (0) desktop never switches
  if (!vp9 || vp9.powerEfficient) return fallback; // (c) VP9 is hardware here too (or unknown): keep it
  const hw = (name, info) => !failed[name] && findCodec(codecs, name) && info && info.supported && info.powerEfficient; // (a) + (b)
  if (hw('H264', h264)) return 'H264';
  if (hw('H265', h265)) return 'H265';
  return fallback;
}

/** How long an H.264 / H.265 sender may go without a new encoded frame before it drops that codec (ms). */
export const ENCODE_WATCH_MS = 2500;
/** How often the transport samples a watched sender's outbound-rtp (ms). */
export const ENCODE_CHECK_MS = 1000;

/**
 * Can this sender be expected to encode right now? Its track is live, enabled and not muted (a
 * muted source delivers no frames; a disabled one, black frames at a trickle), and its pair is
 * connected (the engine pauses the encoder while the transport is down). Pure.
 * @param {{readyState?: string, enabled?: boolean, muted?: boolean}|null} track
 * @param {boolean} connected
 */
export function canEncode(track, connected) {
  if (!connected || !track) return false;
  if (track.readyState !== undefined && track.readyState !== 'live') return false;
  return track.enabled !== false && track.muted !== true;
}

/**
 * One step of the encode watchdog for a sender switched to H.264 or H.265. `w` is the watch:
 * `{ frames, progressAt }` = the last `framesEncoded` seen (null = no baseline yet) and when it last
 * moved (start: the switch time). A sample that cannot encode (`canEncode` false) restarts the
 * clock; a lower count (a new stream) re-baselines; a higher one is progress. Returns the next
 * watch and `fallback`: null, or the reason to drop the codec (no new frame for `windowMs` while it
 * could encode). Pure — the cases are in test/call-codec.test.mjs.
 * @param {{frames: number|null, progressAt: number}} w
 * @param {{now: number, framesEncoded?: number|null, encodable: boolean}} s
 * @param {number} [windowMs]
 * @returns {{ w: {frames: number|null, progressAt: number}, fallback: string|null }}
 */
export function watchEncode(w, { now, framesEncoded, encodable }, windowMs = ENCODE_WATCH_MS) {
  const f = typeof framesEncoded === 'number' && framesEncoded >= 0 ? framesEncoded : null;
  if (!encodable) return { w: { frames: f !== null ? f : w.frames, progressAt: now }, fallback: null };
  if (f !== null && w.frames === null) return { w: { frames: f, progressAt: w.progressAt }, fallback: null }; // first baseline
  if (f !== null && f < w.frames) return { w: { frames: f, progressAt: now }, fallback: null }; // a new stream
  if (f !== null && f > w.frames) return { w: { frames: f, progressAt: now }, fallback: null }; // encoding
  const idle = now - w.progressAt;
  if (idle < windowMs) return { w, fallback: null };
  return { w, fallback: `no frame encoded in ${Math.round(idle)} ms (framesEncoded ${f === null ? 'n/a' : f})` };
}

/** `framesEncoded` of a sender's outbound video stream from its getStats() report, or null. Pure. */
export function framesEncodedOf(report) {
  let n = null;
  if (!report || typeof report.forEach !== 'function') return null;
  report.forEach((s) => {
    if (s && s.type === 'outbound-rtp' && (s.kind || s.mediaType) === 'video' && typeof s.framesEncoded === 'number') n = Math.max(n === null ? 0 : n, s.framesEncoded);
  });
  return n;
}

/**
 * How long a received H.264 / H.265 stream may arrive without a decoded frame before the far end is
 * told (ms). A hardware H.265 stream from a tablet pauses 2-4 s now and then and recovers by itself;
 * telling the sender then would cost the whole call its hardware encoder.
 */
export const DECODE_WATCH_MS = 10000;

/**
 * The same, for a stream that decoded frames since its codec started (ms). A busy receiver can stall
 * its decoder for 10 s and recover; the sender would then drop its hardware encoder for the call.
 */
export const DECODE_STALL_MS = 30000;

/**
 * A gap between two decode samples longer than this (ms) restarts the clock: the page was paused
 * (a tablet switched apps), so the time without a decoded frame says nothing about the decoder.
 */
export const DECODE_GAP_MS = 3000;

/**
 * One step of the decode watchdog for a received H.264 / H.265 stream. `w` is the watch, new for
 * each codec: `{ bytes, frames, start, progressAt, at }` (null = no baseline yet; `start` = frames
 * decoded at the first sample, as the count goes on across a codec switch; `at` = the last sample's
 * time). Bytes not arriving (the far end's camera is off, the pair is down), a decoded frame or a gap
 * since the last sample longer than DECODE_GAP_MS restarts the clock; lower counts (a new stream)
 * re-baseline. Returns the next watch and `stall`: null, or the reason to tell the sender (bytes kept
 * arriving but no frame decoded for DECODE_WATCH_MS, or DECODE_STALL_MS once frames decoded since
 * `start`). Pure.
 * @param {{bytes: number|null, frames: number|null, start?: number|null, progressAt: number, at?: number}} w
 * @param {{now: number, bytes?: number|null, frames?: number|null}} s
 * @returns {{ w: {bytes: number|null, frames: number|null, start: number|null, progressAt: number, at: number}, stall: string|null }}
 */
export function watchDecode(w, { now, bytes, frames }) {
  const b = typeof bytes === 'number' ? bytes : null;
  const f = typeof frames === 'number' ? frames : null;
  const start = f === null || w.frames === null || f < w.frames ? f : w.start;
  const next = { bytes: b, frames: f, start, progressAt: now, at: now };
  if (b === null || f === null || w.bytes === null || w.frames === null) return { w: next, stall: null };
  if (b <= w.bytes || f !== w.frames) return { w: next, stall: null }; // nothing arriving, decoding, or a new stream
  if (now - w.at > DECODE_GAP_MS) return { w: next, stall: null };
  const idle = now - w.progressAt;
  const decoded = f - start;
  if (idle < (decoded > 0 ? DECODE_STALL_MS : DECODE_WATCH_MS)) return { w: { ...next, progressAt: w.progressAt }, stall: null };
  return { w: { ...next, progressAt: w.progressAt }, stall: `no frame decoded in ${Math.round(idle)} ms (${decoded} decoded with this codec)` };
}

/**
 * Every inbound video stream of a getStats() report: `{ id, codec, bytes, frames }` (codec = the
 * mimeType, bytes = bytesReceived, frames = framesDecoded). Pure.
 */
export function inboundVideoOf(report) {
  const out = [];
  if (!report || typeof report.forEach !== 'function') return out;
  const codecs = {};
  report.forEach((s) => {
    if (s && s.type === 'codec') codecs[s.id] = s.mimeType;
  });
  report.forEach((s) => {
    if (s && s.type === 'inbound-rtp' && (s.kind || s.mediaType) === 'video') {
      out.push({ id: s.id, codec: codecs[s.codecId] || null, bytes: s.bytesReceived ?? null, frames: s.framesDecoded ?? null });
    }
  });
  return out;
}

/** Frames the sender's video source delivered (media-source `frames`) from its getStats() report, or null. Pure. */
export function sourceFramesOf(report) {
  let n = null;
  if (!report || typeof report.forEach !== 'function') return null;
  report.forEach((s) => {
    if (s && s.type === 'media-source' && (s.kind || s.mediaType) === 'video' && typeof s.frames === 'number') n = Math.max(n === null ? 0 : n, s.frames);
  });
  return n;
}

/** `maxBitrate` (kbps) for a sender encoding `mimeType`, from the VP9-sized budget. Pure. */
export function bitrateForCodec(kbps, mimeType) {
  return nameOf({ mimeType }) === 'H264' ? Math.round(kbps * H264_BITRATE_FACTOR) : kbps;
}

/**
 * The `encodingInfo` configuration for one negotiated codec at a send size. The codec's fmtp
 * parameters ride on the content type (`video/H264;packetization-mode=1;profile-level-id=…`),
 * except H.265 `level-id`: that is the most the far end can decode (level 6 from a desktop), not
 * what this sender must encode, and an encoder that tops out lower answers `supported: false`. Pure.
 * @param {{mimeType: string, sdpFmtpLine?: string}} codec
 * @param {{width: number, height: number, framerate: number, bitrate: number}} size  bitrate in bps
 */
export function encodingConfig(codec, { width, height, framerate, bitrate }) {
  const h265 = nameOf(codec) === 'H265';
  const fmtp = String(codec.sdpFmtpLine || '')
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x && !(h265 && x.startsWith('level-id=')));
  return {
    type: 'webrtc',
    video: { contentType: [codec.mimeType, ...fmtp].join(';'), width, height, bitrate, framerate },
  };
}

/**
 * Ask `mediaCapabilities.encodingInfo` about one codec at one size. Returns
 * `{ supported, powerEfficient }`, or null when it cannot be asked or throws. Never rejects.
 * @param {any} mediaCapabilities
 * @param {{mimeType: string, sdpFmtpLine?: string}|null} codec
 * @param {{width: number, height: number, framerate: number, bitrate: number}} size
 */
export async function queryEncoding(mediaCapabilities, codec, size) {
  if (!codec || !mediaCapabilities || typeof mediaCapabilities.encodingInfo !== 'function') return null;
  if (!(size.width > 0 && size.height > 0 && size.framerate > 0 && size.bitrate > 0)) return null;
  try {
    const r = await mediaCapabilities.encodingInfo(encodingConfig(codec, size));
    return r ? { supported: !!r.supported, powerEfficient: !!r.powerEfficient } : null;
  } catch {
    return null;
  }
}
