// call/sdp.js — video codec preference: VP9 > VP8 > AV1 > H.264, then whatever else the browser
// offers. This decides what is NEGOTIATED and the default a sender encodes (the first one: VP9);
// which codec each sender actually encodes is then picked per sender (call/codec.js).
//
// The facts this order rests on (DisplayXR Browser, current Chromium):
// - Desktop (Windows / macOS / Linux) has no H.264 ENCODER (no OpenH264). Windows decodes H.264 in
//   hardware; macOS / Linux builds may not decode it at all. So a call never REQUIRES H.264, and
//   VP9 stays the default everywhere.
// - Android offers H.264 for WebRTC through the platform's MediaCodec, and on Snapdragon-class
//   devices that encoder is hardware, while VP8 and VP9 are encoded in software (libvpx on the CPU,
//   which competes with face tracking and the weave). It decodes VP9 and AV1 in hardware, VP8 in
//   software.
// So the right codec differs by direction: H.264 must stay NEGOTIABLE whenever both ends can do it
// (right after AV1, packetization-mode=1 first), so an Android sender can switch its own encoder to
// it with RTCRtpSender.setParameters (call/codec.js), while everything else keeps sending VP9.
// Safari negotiates VP8 (and VP9 on recent builds).
//
// Two mechanisms, same order: `RTCRtpTransceiver.setCodecPreferences` where it exists (every
// current engine), and SDP munging of the `m=video` line as the fallback. Both are pure here.

/** Preferred video codecs, best first (mime subtype, upper case). */
export const VIDEO_CODEC_ORDER = Object.freeze(['VP9', 'VP8', 'AV1', 'H264']);

/**
 * Within one codec's rank: H.264 with `packetization-mode=1` (non-interleaved, what every hardware
 * encoder and Chromium's MediaCodec path produce) before mode 0. 0 = first. Pure.
 * @param {string} name  codec name, upper case
 * @param {string} [fmtp]  its fmtp parameters (`sdpFmtpLine`, or the SDP `a=fmtp` value)
 */
export function codecSubRank(name, fmtp) {
  if (name !== 'H264') return 0;
  return /(^|;)\s*packetization-mode=1\b/.test(String(fmtp || '')) ? 0 : 1;
}

/** Rank of a codec name: its index in VIDEO_CODEC_ORDER, or order.length for everything else. */
export function codecRank(name, order = VIDEO_CODEC_ORDER) {
  const i = order.indexOf(String(name || '').toUpperCase());
  return i < 0 ? order.length : i;
}

/**
 * Sort `RTCRtpCodecCapability[]` (from `RTCRtpReceiver.getCapabilities('video').codecs`) into
 * our preference order. Stable within a rank, so the browser's own order among VP9 profiles, and
 * RTX/RED/FEC placement, is kept. Pure.
 */
export function sortCodecCapabilities(codecs, order = VIDEO_CODEC_ORDER) {
  const nameOf = (c) => String(c.mimeType || '').split('/')[1] || '';
  return codecs
    .map((c, i) => ({ c, i, r: codecRank(nameOf(c), order), sr: codecSubRank(nameOf(c).toUpperCase(), c.sdpFmtpLine) }))
    .sort((a, b) => a.r - b.r || a.sr - b.sr || a.i - b.i)
    .map((x) => x.c);
}

/**
 * Reorder the payload types on the `m=video` line so VP9 > VP8 > AV1 > H.264 come first (H.264
 * `packetization-mode=1` before mode 0), each followed
 * by its RTX (`a=fmtp:<rtx> apt=<pt>`). Everything else keeps its relative order behind them.
 * Returns the SDP unchanged if there is no video section. Pure.
 * @param {string} sdp
 */
export function preferVideoCodecs(sdp, order = VIDEO_CODEC_ORDER) {
  if (!sdp) return sdp;
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(eol);
  const mi = lines.findIndex((l) => l.startsWith('m=video'));
  if (mi < 0) return sdp;
  let end = lines.findIndex((l, i) => i > mi && l.startsWith('m='));
  if (end < 0) end = lines.length;
  const section = lines.slice(mi, end);
  const nameOf = new Map(); // pt -> codec name
  const rtxFor = new Map(); // apt -> [rtx pts]
  const fmtpOf = new Map(); // pt -> fmtp parameters
  for (const l of section) {
    const fp = l.match(/^a=fmtp:(\d+) (.*)$/);
    if (fp) fmtpOf.set(fp[1], fp[2]);
    const m = l.match(/^a=rtpmap:(\d+) ([\w-]+)\//);
    if (m) nameOf.set(m[1], m[2].toUpperCase());
    const f = l.match(/^a=fmtp:(\d+) apt=(\d+)/);
    if (f) {
      if (!rtxFor.has(f[2])) rtxFor.set(f[2], []);
      rtxFor.get(f[2]).push(f[1]);
    }
  }
  const parts = lines[mi].split(' ');
  const pts = parts.slice(3);
  const picked = [];
  for (const want of order) {
    const same = pts.filter((pt) => nameOf.get(pt) === want);
    same.sort((a, b) => codecSubRank(want, fmtpOf.get(a)) - codecSubRank(want, fmtpOf.get(b))); // stable
    for (const pt of same) {
      if (!picked.includes(pt)) {
        picked.push(pt);
        for (const rtx of rtxFor.get(pt) || []) if (pts.includes(rtx) && !picked.includes(rtx)) picked.push(rtx);
      }
    }
  }
  if (!picked.length) return sdp;
  const rest = pts.filter((p) => !picked.includes(p));
  lines[mi] = [...parts.slice(0, 3), ...picked, ...rest].join(' ');
  return lines.join(eol);
}

/** The codec names on the `m=video` line, in order (for tests and diagnostics). */
export function videoCodecOrder(sdp) {
  const lines = String(sdp || '').split(/\r?\n/);
  const mi = lines.findIndex((l) => l.startsWith('m=video'));
  if (mi < 0) return [];
  const names = new Map();
  for (const l of lines) {
    const m = l.match(/^a=rtpmap:(\d+) ([\w-]+)\//);
    if (m) names.set(m[1], m[2].toUpperCase());
  }
  return lines[mi].split(' ').slice(3).map((pt) => names.get(pt) || pt);
}
