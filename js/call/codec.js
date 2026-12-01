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
//   (a) H.264 is in the sender's negotiated codecs, so the far end can decode it;
//   (b) mediaCapabilities.encodingInfo says H.264 at this sender's size is supported AND
//       powerEfficient (a hardware encoder);
//   (c) the same query for VP9 is NOT powerEfficient (a machine with hardware VP9 keeps VP9).
// Anything unknown (no mediaCapabilities, a query that throws, no track size) keeps the default.
// `'vp9' | 'h264' | 'vp8'` force that codec on every sender when it was negotiated (testing).
// Pure, except `queryEncoding`, which calls the injected mediaCapabilities.

/** The `videoCodec` option's values. */
export const VIDEO_CODEC_CHOICES = Object.freeze(['auto', 'vp9', 'h264', 'vp8']);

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
 * The negotiated codec entry (from `sender.getParameters().codecs`) for a codec name, or null.
 * H.264: a `packetization-mode=1` entry first; VP9: profile 0 first (what every engine decodes).
 * @param {Array<{mimeType: string, sdpFmtpLine?: string}>} codecs
 * @param {string} name  'VP9' | 'H264' | 'VP8' | 'AV1' (any case)
 */
export function findCodec(codecs, name) {
  const want = String(name || '').toUpperCase();
  const all = (Array.isArray(codecs) ? codecs : []).filter((c) => nameOf(c) === want);
  if (!all.length) return null;
  const fmtp = (c) => String(c.sdpFmtpLine || '');
  if (want === 'H264') return all.find((c) => /packetization-mode=1\b/.test(fmtp(c))) || all[0];
  if (want === 'VP9') return all.find((c) => !/profile-id=[1-9]/.test(fmtp(c))) || all[0];
  return all[0];
}

/**
 * Which codec this sender should encode. Returns the codec NAME ('H264' | 'VP9' | 'VP8') to set on
 * `encodings[0].codec`, or null = leave the negotiated default (VP9). Pure — the truth table is in
 * test/call-codec.test.mjs.
 * @param {object} p
 * @param {string} [p.pref]  the `videoCodec` option
 * @param {Array<{mimeType: string, sdpFmtpLine?: string}>} p.codecs  the sender's negotiated codecs
 * @param {{supported?: boolean, powerEfficient?: boolean}|null} [p.h264]  encodingInfo for H.264 at this size (null = unknown)
 * @param {{supported?: boolean, powerEfficient?: boolean}|null} [p.vp9]  encodingInfo for VP9 at this size (null = unknown)
 * @returns {'H264'|'VP9'|'VP8'|null}
 */
export function decideSendCodec({ pref = 'auto', codecs, h264 = null, vp9 = null }) {
  const choice = normalizeVideoCodec(pref);
  if (choice !== 'auto') {
    const name = choice.toUpperCase();
    return findCodec(codecs, name) ? /** @type {any} */ (name) : null;
  }
  if (!findCodec(codecs, 'H264')) return null; // (a) the far end cannot decode it
  if (!h264 || !h264.supported || !h264.powerEfficient) return null; // (b) no hardware H.264 here
  if (!vp9 || vp9.powerEfficient) return null; // (c) VP9 is hardware here too (or unknown): keep it
  return 'H264';
}

/** `maxBitrate` (kbps) for a sender encoding `mimeType`, from the VP9-sized budget. Pure. */
export function bitrateForCodec(kbps, mimeType) {
  return nameOf({ mimeType }) === 'H264' ? Math.round(kbps * H264_BITRATE_FACTOR) : kbps;
}

/**
 * The `encodingInfo` configuration for one negotiated codec at a send size. The codec's fmtp
 * parameters ride on the content type (`video/H264;packetization-mode=1;profile-level-id=…`). Pure.
 * @param {{mimeType: string, sdpFmtpLine?: string}} codec
 * @param {{width: number, height: number, framerate: number, bitrate: number}} size  bitrate in bps
 */
export function encodingConfig(codec, { width, height, framerate, bitrate }) {
  const fmtp = String(codec.sdpFmtpLine || '')
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean);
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
