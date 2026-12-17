// Per-sender video codec (call/codec.js) and the outbound quality report (wire.js). Pinned here:
//  - negotiation keeps H.264 negotiable: right after AV1, packetization-mode=1 first, in both the
//    setCodecPreferences order and the SDP-munging fallback; VP9 stays first (the default sent);
//  - the 'auto' rule's truth table — (a) H.264 negotiated, (b) H.264 hardware at this size,
//    (c) VP9 not hardware — and the forced choices;
//  - tuneSenders: sets `encodings[0].codec` + the H.264 budget only when the rule fires, explicit
//    VP9 otherwise (where negotiated), and never throws where the engine ignores or refuses the codec;
//  - the encode watchdog: an H.264 sender that encodes no frame while it could falls back to VP9,
//    and H.264 is never tried again by that transport;
//  - the decode watchdog: a receiver that gets H.264 / H.265 bytes but decodes nothing tells the
//    sender once, and the sender stops using that codec for that peer only;
//  - quality.out: the camera's outbound-rtp is picked by mid, never the idle content sender's.
import test from 'node:test';
import assert from 'node:assert/strict';

import { preferVideoCodecs, sortCodecCapabilities, videoCodecOrder, VIDEO_CODEC_ORDER } from '../js/call/sdp.js';
import { decideSendCodec, findCodec, bitrateForCodec, encodingConfig, normalizeVideoCodec, queryEncoding, H264_BITRATE_FACTOR, watchEncode, canEncode, framesEncodedOf, sourceFramesOf, isAndroid, ENCODE_WATCH_MS, watchDecode, inboundVideoOf, DECODE_WATCH_MS, DECODE_STALL_MS, DECODE_GAP_MS } from '../js/call/codec.js';
import { MeshTransport } from '../js/call/transport.js';
import { maxBitrateKbps, outboundVideoQuality } from '../js/call/wire.js';
import { normalizeCallOptions } from '../js/call/options.js';

// ── negotiation order ────────────────────────────────────────────────────────────────────────

const H264_PM0 = 'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42e01f';
const H264_PM1 = 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f';

test('setCodecPreferences order: VP9 > VP8 > AV1 > H.264 (packetization-mode=1 first), then the rest', () => {
  assert.deepEqual([...VIDEO_CODEC_ORDER], ['VP9', 'VP8', 'AV1', 'H264']);
  const caps = [
    { mimeType: 'video/H264', sdpFmtpLine: H264_PM0 },
    { mimeType: 'video/rtx' },
    { mimeType: 'video/H264', sdpFmtpLine: H264_PM1 },
    { mimeType: 'video/VP8' },
    { mimeType: 'video/red' },
    { mimeType: 'video/AV1' },
    { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=0' },
  ].map((c, i) => ({ ...c, i }));
  const sorted = sortCodecCapabilities(caps).map((c) => c.i);
  assert.deepEqual(sorted, [6, 3, 5, 2, 0, 1, 4]);
});

test('SDP munging: H.264 negotiable right after AV1, mode 1 before mode 0, each with its RTX', () => {
  const sdp = [
    'v=0',
    'm=video 9 UDP/TLS/RTP/SAVPF 102 103 106 107 96 97 98 99 45 116',
    'a=rtpmap:102 H264/90000',
    `a=fmtp:102 ${H264_PM0}`,
    'a=rtpmap:103 rtx/90000',
    'a=fmtp:103 apt=102',
    'a=rtpmap:106 H264/90000',
    `a=fmtp:106 ${H264_PM1}`,
    'a=rtpmap:107 rtx/90000',
    'a=fmtp:107 apt=106',
    'a=rtpmap:96 VP8/90000',
    'a=rtpmap:97 rtx/90000',
    'a=fmtp:97 apt=96',
    'a=rtpmap:98 VP9/90000',
    'a=rtpmap:99 rtx/90000',
    'a=fmtp:99 apt=98',
    'a=rtpmap:45 AV1/90000',
    'a=rtpmap:116 red/90000',
    '',
  ].join('\r\n');
  const out = preferVideoCodecs(sdp);
  assert.equal(out.split('\r\n')[1], 'm=video 9 UDP/TLS/RTP/SAVPF 98 99 96 97 45 106 107 102 103 116');
  assert.deepEqual(videoCodecOrder(out).slice(0, 6), ['VP9', 'RTX', 'VP8', 'RTX', 'AV1', 'H264']);
});

// ── the rule ─────────────────────────────────────────────────────────────────────────────────

const NEG = [
  { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=0' },
  { mimeType: 'video/VP8' },
  { mimeType: 'video/H264', sdpFmtpLine: H264_PM0 },
  { mimeType: 'video/H264', sdpFmtpLine: H264_PM1 },
  { mimeType: 'video/rtx', sdpFmtpLine: 'apt=98' },
];
const NO_H264 = NEG.filter((c) => c.mimeType !== 'video/H264');
const HW = { supported: true, powerEfficient: true };
const SW = { supported: true, powerEfficient: false };
const NO = { supported: false, powerEfficient: false };

test("'auto' truth table: H.264 only when (a) negotiated, (b) hardware, (c) VP9 is not", () => {
  const rows = [
    // codecs, h264, vp9, expected
    // Not H.264 = VP9 set explicitly (it was negotiated), never the negotiated default.
    [NEG, HW, SW, 'H264'], // the Android sender
    [NO_H264, HW, SW, 'VP9'], // (a) far end cannot decode H.264
    [NEG, SW, SW, 'VP9'], // (b) software H.264 (desktop with OpenH264 off: not even supported)
    [NEG, NO, SW, 'VP9'], // (b) not supported
    [NEG, { supported: false, powerEfficient: true }, SW, 'VP9'], // (b) needs BOTH flags
    [NEG, null, SW, 'VP9'], // (b) unknown (no mediaCapabilities, query threw)
    [NEG, HW, HW, 'VP9'], // (c) hardware VP9 here: keep VP9
    [NEG, HW, null, 'VP9'], // (c) unknown: keep VP9
    [NEG.filter((c) => c.mimeType !== 'video/VP9'), HW, HW, null], // no VP9 negotiated: the negotiated default
  ];
  for (const [codecs, h264, vp9, want] of rows) {
    assert.equal(decideSendCodec({ pref: 'auto', codecs, h264, vp9, android: true }), want, JSON.stringify({ h: !!codecs.find((c) => c.mimeType === 'video/H264'), h264, vp9 }));
  }
  // (0) Not Android: never H.264 by 'auto', even where encodingInfo promises hardware (Chrome on
  // macOS: VideoToolbox says powerEfficient and then encodes nothing).
  assert.equal(decideSendCodec({ pref: 'auto', codecs: NEG, h264: HW, vp9: SW }), 'VP9');
  assert.equal(decideSendCodec({ pref: 'auto', codecs: NEG, h264: HW, vp9: SW, android: false }), 'VP9');
  // After the watchdog saw H.264 fail here: VP9 even where the rule would pick H.264.
  assert.equal(decideSendCodec({ pref: 'auto', codecs: NEG, h264: HW, vp9: SW, h264Failed: true, android: true }), 'VP9');
});

test('forced videoCodec: that codec when negotiated, else the default; bad values read as auto', () => {
  assert.equal(decideSendCodec({ pref: 'h264', codecs: NEG }), 'H264');
  assert.equal(decideSendCodec({ pref: 'h264', codecs: NO_H264 }), 'VP9');
  assert.equal(decideSendCodec({ pref: 'h264', codecs: NEG, h264Failed: true }), 'VP9', 'a failed H.264 encoder is not forced back');
  assert.equal(decideSendCodec({ pref: 'vp8', codecs: NEG }), 'VP8');
  assert.equal(decideSendCodec({ pref: 'vp9', codecs: NEG, h264: HW, vp9: SW }), 'VP9', 'forced VP9 beats the rule');
  assert.equal(decideSendCodec({ pref: 'vp9', codecs: [] }), null);
  assert.equal(decideSendCodec({ pref: 'vp8', codecs: [{ mimeType: 'video/H264', sdpFmtpLine: H264_PM1 }] }), null);
  assert.equal(normalizeVideoCodec('H264'), 'h264');
  assert.equal(normalizeVideoCodec('hevc'), 'auto');
  assert.equal(normalizeVideoCodec(undefined), 'auto');
  assert.equal(normalizeCallOptions({}).videoCodec, 'auto');
  assert.equal(normalizeCallOptions({ videoCodec: 'vp8' }).videoCodec, 'vp8');
});

test('findCodec: packetization-mode=1 H.264, profile-0 VP9', () => {
  assert.equal(findCodec(NEG, 'H264').sdpFmtpLine, H264_PM1);
  assert.equal(findCodec([{ mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=2' }, { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=0' }], 'vp9').sdpFmtpLine, 'profile-id=0');
  assert.equal(findCodec(NEG, 'AV1'), null);
});

test('bitrate: H.264 gets the VP9 budget ×1.4; every other codec the budget as is', () => {
  assert.equal(H264_BITRATE_FACTOR, 1.4);
  assert.equal(bitrateForCodec(6000, 'video/H264'), 8400);
  assert.equal(bitrateForCodec(6000, 'video/VP9'), 6000);
  assert.equal(bitrateForCodec(6000, null), 6000);
});

test('encodingInfo: the fmtp rides on the content type; a bad size or a throw is unknown (null)', async () => {
  const cfg = encodingConfig(findCodec(NEG, 'H264'), { width: 2560, height: 720, framerate: 30, bitrate: 8400000 });
  assert.deepEqual(cfg, { type: 'webrtc', video: { contentType: `video/H264;${H264_PM1}`, width: 2560, height: 720, bitrate: 8400000, framerate: 30 } });
  const mc = { encodingInfo: async () => ({ supported: true, powerEfficient: true, smooth: true }) };
  assert.deepEqual(await queryEncoding(mc, NEG[0], { width: 1280, height: 720, framerate: 30, bitrate: 1e6 }), HW);
  assert.equal(await queryEncoding(mc, NEG[0], { width: 0, height: 0, framerate: 30, bitrate: 1e6 }), null);
  assert.equal(await queryEncoding({ encodingInfo: async () => { throw new TypeError('x'); } }, NEG[0], { width: 1, height: 1, framerate: 1, bitrate: 1 }), null);
  assert.equal(await queryEncoding(null, NEG[0], { width: 1, height: 1, framerate: 1, bitrate: 1 }), null);
});

// ── tuneSenders with a fake sender ───────────────────────────────────────────────────────────

/** A sender that behaves like Chromium's: a transaction per getParameters, codecs, optional codec support. */
function fakeSender({ codecs = NEG, width = 2560, height = 720, frameRate = 30, codecField = true, refuseCodec = false } = {}) {
  return {
    track: { kind: 'video', getSettings: () => ({ width, height, frameRate }) },
    params: { encodings: [{}], codecs },
    sets: [],
    getParameters() {
      return { ...this.params, encodings: this.params.encodings.map((e) => ({ ...e })) };
    },
    async setParameters(p) {
      if (refuseCodec && p.encodings[0].codec) throw new DOMException('codec not supported', 'InvalidModificationError');
      const enc = p.encodings.map((e) => {
        const c = { ...e };
        if (!codecField) delete c.codec; // an engine that does not know the member drops it
        return c;
      });
      this.params = { ...p, encodings: enc };
      this.sets.push(enc[0]);
    },
  };
}

function meshWith(sender, { videoCodec, mc, android = true } = {}) {
  const t = new MeshTransport({ signaling: {}, id: 'a', videoCodec, mediaCapabilities: mc, android, RTCPeerConnection: class {} });
  const pc = { getSenders: () => [sender], getTransceivers: () => [] };
  t.peers.set('b', { id: 'b', pc, noDecode: new Set(), decWatch: new Map() });
  t.sendFormat = 'sbs';
  return t;
}

/** mediaCapabilities with fixed answers per codec, recording each query. */
function fakeMC(answers) {
  const calls = [];
  return {
    calls,
    async encodingInfo(cfg) {
      calls.push(cfg.video);
      const name = cfg.video.contentType.split(';')[0].split('/')[1].toUpperCase();
      return answers[name] || NO;
    },
  };
}

const SBS1 = maxBitrateKbps('sbs', 1);

test('tuneSenders: an Android-like sender (HW H.264, SW VP9) encodes H.264 with the H.264 budget', async () => {
  const s = fakeSender();
  const mc = fakeMC({ H264: HW, VP9: SW });
  await meshWith(s, { mc }).tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H264');
  assert.equal(s.params.encodings[0].codec.sdpFmtpLine, H264_PM1);
  assert.equal(s.params.encodings[0].maxBitrate, Math.round(SBS1 * 1.4) * 1000);
  assert.equal(s.params.degradationPreference, 'maintain-resolution');
  // Asked at the real send size, with the H.264 bitrate.
  assert.equal(mc.calls[0].width, 2560);
  assert.equal(mc.calls[0].height, 720);
  assert.equal(mc.calls[0].bitrate, Math.round(SBS1 * 1.4) * 1000);
});

test('tuneSenders: nothing to change = no setParameters (Chromium would restart the encoder after an ICE restart)', async () => {
  const s = fakeSender();
  const t = meshWith(s, { android: false });
  await t.tuneSenders();
  assert.equal(s.sets.length, 1);
  await t.tuneSenders(); // what every re-offer runs
  assert.equal(s.sets.length, 1);
  // A renegotiation that lost the codec, or an engine that changed the rate, is set again.
  delete s.params.encodings[0].codec;
  await t.tuneSenders();
  assert.equal(s.sets.length, 2);
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/VP9');
  s.params.encodings[0].maxBitrate = 1;
  await t.tuneSenders();
  assert.equal(s.sets.length, 3);
  assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
});

test('tuneSenders: hardware VP9, software H.264, or no H.264 negotiated → explicit VP9, VP9 budget', async () => {
  for (const [s, answers] of [
    [fakeSender(), { H264: HW, VP9: HW }],
    [fakeSender(), { H264: SW, VP9: SW }],
    [fakeSender({ codecs: NO_H264 }), { H264: HW, VP9: SW }],
  ]) {
    await meshWith(s, { mc: fakeMC(answers) }).tuneSenders();
    assert.equal(s.params.encodings[0].codec.mimeType, 'video/VP9');
    assert.equal(s.params.encodings[0].codec.sdpFmtpLine, 'profile-id=0');
    assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
  }
  // No mediaCapabilities at all: unknown, VP9 kept (explicitly).
  const s = fakeSender();
  await meshWith(s, { mc: null }).tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/VP9');
  // VP9 not negotiated (a VP8-only far end): no codec set, the negotiated default.
  const v8 = fakeSender({ codecs: [{ mimeType: 'video/VP8' }, { mimeType: 'video/H264', sdpFmtpLine: H264_PM1 }] });
  await meshWith(v8, { mc: fakeMC({ H264: SW, VP9: SW }) }).tuneSenders();
  assert.equal(v8.params.encodings[0].codec, undefined);
});

test('tuneSenders: a new send size re-evaluates (H.264 → back to the default)', async () => {
  const s = fakeSender();
  const mc = { async encodingInfo(cfg) { return cfg.video.contentType.startsWith('video/H264') ? (cfg.video.width >= 2560 ? HW : SW) : SW; } };
  const t = meshWith(s, { mc });
  await t.tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H264');
  s.track = { kind: 'video', getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }) }; // replaceTrack
  await t.tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/VP9', 'back to VP9');
  assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
});

test('tuneSenders: a desktop sender (not Android) stays on VP9 and never asks mediaCapabilities', async () => {
  const s = fakeSender();
  const mc = fakeMC({ H264: HW, VP9: SW }); // what Chrome on macOS answers
  await meshWith(s, { mc, android: false }).tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/VP9');
  assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
  assert.equal(mc.calls.length, 0);
});

test('isAndroid: userAgentData.platform first, else the user agent', () => {
  assert.equal(isAndroid({ userAgentData: { platform: 'Android' }, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }), true, 'request desktop site');
  assert.equal(isAndroid({ userAgentData: { platform: 'macOS' }, userAgent: '' }), false);
  assert.equal(isAndroid({ userAgent: 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36' }), true);
  assert.equal(isAndroid({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) HeadlessChrome/158.0.0.0' }), false);
  assert.equal(isAndroid(null), false);
});

test("tuneSenders: forced 'vp8' sets VP8 without asking mediaCapabilities", async () => {
  const s = fakeSender();
  const mc = fakeMC({ H264: HW, VP9: SW });
  await meshWith(s, { videoCodec: 'vp8', mc }).tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/VP8');
  assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
  assert.equal(mc.calls.length, 0);
});

test('tuneSenders: an engine without encodings[].codec, or one that refuses it, keeps the default and the VP9 budget; never throws', async () => {
  const silent = fakeSender({ codecField: false });
  const t1 = meshWith(silent, { mc: fakeMC({ H264: HW, VP9: SW }) });
  await t1.tuneSenders();
  assert.equal(silent.params.encodings[0].codec, undefined);
  assert.equal(silent.params.encodings[0].maxBitrate, SBS1 * 1000, 'budget put back');
  assert.equal(t1._codecUnsupported, true);
  const refusing = fakeSender({ refuseCodec: true });
  const t2 = meshWith(refusing, { videoCodec: 'h264' });
  await t2.tuneSenders();
  assert.equal(refusing.params.encodings[0].codec, undefined);
  assert.equal(refusing.params.encodings[0].maxBitrate, SBS1 * 1000);
  // A sender whose parameters carry no codecs list (older engines): untouched codec, budget set.
  const bare = fakeSender({ codecs: null });
  await meshWith(bare, { videoCodec: 'h264' }).tuneSenders();
  assert.equal(bare.params.encodings[0].codec, undefined);
  assert.equal(bare.params.encodings[0].maxBitrate, SBS1 * 1000);
});

// ── the encode watchdog ──────────────────────────────────────────────────────────────────────

test('watchEncode: frames moving = fine; none for the window while it could encode = fall back', () => {
  const W = ENCODE_WATCH_MS;
  // First sample sets the baseline (unknown at the switch); it is never a verdict by itself.
  let r = watchEncode({ frames: null, progressAt: 0 }, { now: W + 500, framesEncoded: 38, encodable: true });
  assert.deepEqual(r, { w: { frames: 38, progressAt: 0 }, fallback: null });
  // Stuck at 38 (headless macOS: VideoToolbox H.264 never emits a frame) → fall back.
  r = watchEncode(r.w, { now: W + 1500, framesEncoded: 38, encodable: true });
  assert.match(r.fallback, /no frame encoded in \d+ ms \(framesEncoded 38\)/);
  // Encoding: progress moves the clock; a stall shorter than the window is tolerated.
  r = watchEncode({ frames: 10, progressAt: 0 }, { now: 1000, framesEncoded: 40, encodable: true });
  assert.deepEqual(r, { w: { frames: 40, progressAt: 1000 }, fallback: null });
  r = watchEncode(r.w, { now: 1000 + W - 1, framesEncoded: 40, encodable: true });
  assert.equal(r.fallback, null);
  r = watchEncode(r.w, { now: 1000 + W, framesEncoded: 40, encodable: true });
  assert.ok(r.fallback);
  // No stats at all for the whole window counts as no progress.
  r = watchEncode({ frames: 5, progressAt: 0 }, { now: W, framesEncoded: null, encodable: true });
  assert.match(r.fallback, /framesEncoded n\/a/);
  // A sender that cannot encode (muted / disabled track, pair down) never accrues: the clock restarts.
  r = watchEncode({ frames: 5, progressAt: 0 }, { now: 10 * W, framesEncoded: 5, encodable: false });
  assert.deepEqual(r, { w: { frames: 5, progressAt: 10 * W }, fallback: null });
  r = watchEncode(r.w, { now: 10 * W + W - 1, framesEncoded: 5, encodable: true });
  assert.equal(r.fallback, null);
  // A lower count is a new stream: re-baseline, not a stall.
  r = watchEncode({ frames: 900, progressAt: 0 }, { now: W * 2, framesEncoded: 3, encodable: true });
  assert.deepEqual(r, { w: { frames: 3, progressAt: W * 2 }, fallback: null });
});

test('canEncode: live, enabled, unmuted track on a connected pair', () => {
  const live = { readyState: 'live', enabled: true, muted: false };
  assert.equal(canEncode(live, true), true);
  assert.equal(canEncode(live, false), false, 'pair not connected: the engine pauses the encoder');
  assert.equal(canEncode({ ...live, enabled: false }, true), false);
  assert.equal(canEncode({ ...live, muted: true }, true), false);
  assert.equal(canEncode({ ...live, readyState: 'ended' }, true), false);
  assert.equal(canEncode(null, true), false);
  assert.equal(canEncode({ kind: 'video' }, true), true, 'fields an engine does not report do not block');
});

test('framesEncodedOf: the outbound video stream of a sender report', () => {
  const rep = (rows) => ({ forEach: (fn) => rows.forEach(fn) });
  assert.equal(framesEncodedOf(rep([{ type: 'outbound-rtp', kind: 'video', framesEncoded: 12 }, { type: 'outbound-rtp', kind: 'audio' }, { type: 'codec' }])), 12);
  assert.equal(framesEncodedOf(rep([{ type: 'outbound-rtp', kind: 'video' }])), null);
  assert.equal(framesEncodedOf(null), null);
});

/** A sender whose outbound-rtp reports `frames()` encoded frames. */
function statsSender(frames, opts) {
  const s = fakeSender(opts);
  s.track = { kind: 'video', readyState: 'live', enabled: true, muted: false, getSettings: () => ({ width: 2560, height: 720, frameRate: 30 }) };
  s.getStats = async () => ({ forEach: (fn) => [{ type: 'outbound-rtp', kind: 'video', framesEncoded: frames() }].forEach(fn) });
  return s;
}

test('watchdog: an H.264 sender that encodes nothing falls back to VP9 (logged, sticky); one that encodes stays', async () => {
  const logs = [];
  const stuck = statsSender(() => 0);
  const t = meshWith(stuck, { mc: fakeMC({ H264: HW, VP9: SW }) });
  t.log = (tag, o) => logs.push([tag, o]);
  t.peers.get('b').state = 'connected';
  await t.tuneSenders();
  assert.equal(stuck.params.encodings[0].codec.mimeType, 'video/H264');
  assert.ok(t._encWatch.has(stuck) && t._encTimer, 'watched, timer armed');
  const t0 = Date.now();
  await t._checkEncoders(t0 + 1000); // baseline 0, inside the window
  assert.equal(stuck.params.encodings[0].codec.mimeType, 'video/H264');
  await t._checkEncoders(t0 + 3000); // still 0 after the window
  assert.equal(stuck.params.encodings[0].codec.mimeType, 'video/VP9', 'back on VP9');
  assert.equal(stuck.params.encodings[0].maxBitrate, SBS1 * 1000, 'with the VP9 budget');
  const fb = logs.find(([tag]) => tag === 'send-codec-fallback');
  assert.ok(fb, 'send-codec-fallback logged');
  assert.equal(fb[1].slot, 'camera');
  assert.match(fb[1].reason, /no frame encoded/);
  assert.equal(t._h264Failed, true);
  assert.equal(t._encWatch.size, 0);
  assert.equal(t._encTimer, null, 'timer stops when nothing is watched');
  // Sticky: a later re-tune (new size, peer joins) does not try H.264 again.
  await t.tuneSenders();
  assert.equal(stuck.params.encodings[0].codec.mimeType, 'video/VP9');

  let n = 0;
  const good = statsSender(() => (n += 30));
  const t2 = meshWith(good, { mc: fakeMC({ H264: HW, VP9: SW }) });
  t2.peers.get('b').state = 'connected';
  await t2.tuneSenders();
  const t1 = Date.now();
  for (let i = 1; i <= 6; i++) await t2._checkEncoders(t1 + i * 1000);
  assert.equal(good.params.encodings[0].codec.mimeType, 'video/H264', 'encoding: stays on H.264');
  assert.equal(t2._h264Failed, false);
  clearInterval(t2._encTimer);
});

test('watchdog: a muted track or a pair that is not connected is never a stall', async () => {
  const s = statsSender(() => 0);
  const t = meshWith(s, { mc: fakeMC({ H264: HW, VP9: SW }) });
  t.peers.get('b').state = 'reconnecting';
  await t.tuneSenders();
  const t0 = Date.now();
  for (let i = 1; i <= 6; i++) await t._checkEncoders(t0 + i * 1000);
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H264', 'pair down: no verdict');
  t.peers.get('b').state = 'connected';
  s.track.muted = true;
  for (let i = 7; i <= 12; i++) await t._checkEncoders(t0 + i * 1000);
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H264', 'muted source: no verdict');
  assert.equal(t._h264Failed, false);
  clearInterval(t._encTimer);
});

// ── quality.out from a recorded outbound-rtp ─────────────────────────────────────────────────

// Trimmed from a real getStats() of a pair that negotiated the content transceiver: the camera
// (mid 1) is sending; the content sender (mid 3) exists but has no track. Map order puts the idle
// content report LAST, which is what the old "last one wins" loop reported (0×0, 0 fps, no encoder).
function recordedReport(t = 10000, bytes = 5_000_000) {
  const rows = [
    { id: 'COT01_98_profile-id=0', type: 'codec', mimeType: 'video/VP9', payloadType: 98, sdpFmtpLine: 'profile-id=0', timestamp: t },
    { id: 'COT01_106_level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f', type: 'codec', mimeType: 'video/H264', payloadType: 106, timestamp: t },
    { id: 'SV2', type: 'media-source', kind: 'video', trackIdentifier: 'cam-track-1', width: 2560, height: 720, framesPerSecond: 30, timestamp: t },
    {
      id: 'OT01V1234',
      type: 'outbound-rtp',
      kind: 'video',
      mid: '1',
      ssrc: 1234,
      mediaSourceId: 'SV2',
      codecId: 'COT01_106_level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
      bytesSent: bytes,
      framesEncoded: 900,
      frameWidth: 2560,
      frameHeight: 720,
      framesPerSecond: 30,
      qualityLimitationReason: 'none',
      encoderImplementation: 'MediaCodecVideoEncoder',
      powerEfficientEncoder: true,
      timestamp: t,
    },
    { id: 'OT01V5678', type: 'outbound-rtp', kind: 'video', mid: '3', ssrc: 5678, bytesSent: 1200, framesEncoded: 0, qualityLimitationReason: 'none', timestamp: t },
  ];
  const m = new Map(rows.map((r) => [r.id, r]));
  return { forEach: (fn) => m.forEach((v) => fn(v)), get: (id) => m.get(id) };
}

test('quality.out: the camera outbound-rtp by mid, with codec, size, fps, encoder, powerEfficient, kbps', () => {
  const first = outboundVideoQuality(recordedReport(10000, 5_000_000), { mid: '1' });
  assert.deepEqual(first.out, {
    width: 2560,
    height: 720,
    fps: 30,
    codec: 'video/H264',
    kbps: null,
    limitation: 'none',
    encoder: 'MediaCodecVideoEncoder',
    powerEfficient: true,
  });
  const second = outboundVideoQuality(recordedReport(12000, 6_000_000), { mid: '1', prev: first.prev });
  assert.equal(second.out.kbps, 4000); // 1 MB in 2 s
});

test('quality.out: without a mid, the idle content sender is never picked (most frames encoded wins)', () => {
  const r = outboundVideoQuality(recordedReport(), {});
  assert.equal(r.out.width, 2560);
  assert.equal(r.out.encoder, 'MediaCodecVideoEncoder');
  // Excluding the camera's own track (as if it were the content one) leaves only the idle sender.
  const ex = outboundVideoQuality(recordedReport(), { excludeTrackIds: new Set(['cam-track-1']) });
  assert.equal(ex.out.width, 0);
  assert.equal(ex.out.powerEfficient, null);
  assert.deepEqual(outboundVideoQuality({ forEach() {}, get() {} }, {}), { out: null, prev: null });
});

// ── H.265: the Android sender's hardware option when H.264 is not negotiated ───────────────────

// What an Android sender negotiates with a desktop peer: no H.264 (the desktop cannot encode it),
// H.265 Main and Main 10.
const DESKTOP_PEER = [
  { mimeType: 'video/VP9', sdpFmtpLine: 'profile-id=0' },
  { mimeType: 'video/VP8' },
  { mimeType: 'video/AV1' },
  { mimeType: 'video/H265', sdpFmtpLine: 'level-id=180;profile-id=2;tier-flag=0;tx-mode=SRST' },
  { mimeType: 'video/H265', sdpFmtpLine: 'level-id=180;profile-id=1;tier-flag=0;tx-mode=SRST' },
];
const BOTH = [...NEG, ...DESKTOP_PEER.slice(3)];

test("'auto' with H.265: when H.264 is not negotiated or not hardware; H.264 still first", () => {
  const rows = [
    // codecs, h264, h265, vp9, expected
    [DESKTOP_PEER, null, HW, SW, 'H265'], // Android to a desktop peer
    [BOTH, SW, HW, SW, 'H265'], // H.264 negotiated but software
    [BOTH, HW, HW, SW, 'H264'], // both hardware: H.264 as before
    [DESKTOP_PEER, null, SW, SW, 'VP9'], // software H.265
    [DESKTOP_PEER, null, null, SW, 'VP9'], // unknown
    [DESKTOP_PEER, null, HW, HW, 'VP9'], // hardware VP9 here: keep VP9
    [NO_H264, null, HW, SW, 'VP9'], // H.265 not negotiated
  ];
  for (const [codecs, h264, h265, vp9, want] of rows) {
    assert.equal(decideSendCodec({ pref: 'auto', codecs, h264, h265, vp9, android: true }), want, JSON.stringify({ h264, h265, vp9, want }));
  }
  assert.equal(decideSendCodec({ pref: 'auto', codecs: DESKTOP_PEER, h265: HW, vp9: SW }), 'VP9', '(0) not Android');
  assert.equal(decideSendCodec({ pref: 'auto', codecs: DESKTOP_PEER, h265: HW, vp9: SW, h265Failed: true, android: true }), 'VP9', 'after an H.265 failure');
  assert.equal(decideSendCodec({ pref: 'auto', codecs: BOTH, h264: HW, h265: HW, vp9: SW, h264Failed: true, android: true }), 'H265', 'H.264 failed: H.265 next');
});

test('encodingInfo for H.265 leaves out level-id (the far end\'s decode level, not the encode level)', () => {
  const cfg = encodingConfig(findCodec(DESKTOP_PEER, 'H265'), { width: 2560, height: 720, framerate: 30, bitrate: 4e6 });
  assert.equal(cfg.video.contentType, 'video/H265;profile-id=1;tier-flag=0;tx-mode=SRST');
});

test("forced 'h265': when negotiated and not failed, else VP9; findCodec picks Main", () => {
  assert.equal(normalizeVideoCodec('H265'), 'h265');
  assert.equal(decideSendCodec({ pref: 'h265', codecs: DESKTOP_PEER }), 'H265');
  assert.equal(decideSendCodec({ pref: 'h265', codecs: NEG }), 'VP9');
  assert.equal(decideSendCodec({ pref: 'h265', codecs: DESKTOP_PEER, h265Failed: true }), 'VP9');
  assert.match(findCodec(DESKTOP_PEER, 'h265').sdpFmtpLine, /profile-id=1;/);
  assert.equal(bitrateForCodec(6000, 'video/H265'), 6000);
});

test('tuneSenders: an Android sender with a desktop peer (HW H.265, SW VP9) encodes H.265 with the VP9 budget', async () => {
  const s = fakeSender({ codecs: DESKTOP_PEER });
  const mc = fakeMC({ H265: HW, VP9: SW });
  await meshWith(s, { mc }).tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H265');
  assert.match(s.params.encodings[0].codec.sdpFmtpLine, /profile-id=1;/);
  assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
  // The same sender on a desktop stays on VP9 and asks nothing.
  const d = fakeSender({ codecs: DESKTOP_PEER });
  const dmc = fakeMC({ H265: HW, VP9: SW });
  await meshWith(d, { mc: dmc, android: false }).tuneSenders();
  assert.equal(d.params.encodings[0].codec.mimeType, 'video/VP9');
  assert.equal(dmc.calls.length, 0);
});

test('watchdog: an H.265 sender that encodes nothing falls back to VP9; H.265 is not tried again', async () => {
  const logs = [];
  const stuck = statsSender(() => 0, { codecs: DESKTOP_PEER });
  const t = meshWith(stuck, { mc: fakeMC({ H265: HW, VP9: SW }) });
  t.log = (tag, o) => logs.push([tag, o]);
  t.peers.get('b').state = 'connected';
  await t.tuneSenders();
  assert.equal(stuck.params.encodings[0].codec.mimeType, 'video/H265');
  assert.ok(t._encWatch.has(stuck), 'watched');
  const t0 = Date.now();
  await t._checkEncoders(t0 + 1000);
  await t._checkEncoders(t0 + 3000);
  assert.equal(stuck.params.encodings[0].codec.mimeType, 'video/VP9');
  const fb = logs.find(([tag]) => tag === 'send-codec-fallback');
  assert.equal(fb[1].from, 'video/H265');
  assert.equal(t._h265Failed, true);
  assert.equal(t._h264Failed, false);
  await t.tuneSenders();
  assert.equal(stuck.params.encodings[0].codec.mimeType, 'video/VP9', 'sticky');
});

// ── the decode watchdog: a receiver that negotiated H.264 / H.265 but decodes nothing ─────────

test('watchDecode: bytes arriving with no frame decoded for the window = stall; anything else restarts the clock', () => {
  const W = DECODE_WATCH_MS;
  // The first sample is a baseline, never a verdict.
  let r = watchDecode({ bytes: null, frames: null, progressAt: 0 }, { now: 100, bytes: 5000, frames: 0 });
  assert.deepEqual(r, { w: { bytes: 5000, frames: 0, start: 0, progressAt: 100, at: 100 }, stall: null });
  // Sampled every second, as the transport does.
  for (let ms = 1000; ms < W; ms += 1000) {
    r = watchDecode(r.w, { now: 100 + ms, bytes: 5000 + ms, frames: 0 });
    assert.equal(r.stall, null);
  }
  r = watchDecode(r.w, { now: 100 + W, bytes: 5000 + W, frames: 0 });
  assert.match(r.stall, /no frame decoded in \d+ ms \(0 decoded with this codec\)/);
  // The 2-4 s pauses a tablet's hardware H.265 shows now and then are not a stall.
  assert.equal(watchDecode({ bytes: 1000, frames: 5, start: 5, progressAt: 0, at: 3000 }, { now: 4000, bytes: 9000, frames: 5 }).stall, null);
  // A page paused longer than DECODE_GAP_MS (a tablet switched apps): the first sample back restarts the clock.
  r = watchDecode({ bytes: null, frames: null, progressAt: 0 }, { now: 1000, bytes: 1000, frames: 10 });
  r = watchDecode(r.w, { now: 2000, bytes: 2000, frames: 40 });
  r = watchDecode(r.w, { now: 32000, bytes: 2500, frames: 40 });
  assert.deepEqual(r, { w: { bytes: 2500, frames: 40, start: 10, progressAt: 32000, at: 32000 }, stall: null });
  assert.equal(watchDecode({ bytes: 1000, frames: 5, start: 5, progressAt: 0, at: 0 }, { now: DECODE_GAP_MS + 1, bytes: 9000, frames: 5 }).w.progressAt, DECODE_GAP_MS + 1);
  // Decoding: progress.
  r = watchDecode({ bytes: 1000, frames: 10, start: 10, progressAt: 0, at: 10 * W - 1000 }, { now: 10 * W, bytes: 9000, frames: 11 });
  assert.deepEqual(r, { w: { bytes: 9000, frames: 11, start: 10, progressAt: 10 * W, at: 10 * W }, stall: null });
  // Nothing arriving (camera off, pair down) is not a decode failure.
  r = watchDecode({ bytes: 1000, frames: 10, start: 10, progressAt: 0, at: 10 * W - 1000 }, { now: 10 * W, bytes: 1000, frames: 10 });
  assert.equal(r.stall, null);
  assert.equal(r.w.progressAt, 10 * W);
  // A new stream (lower counts) or missing stats re-baselines.
  r = watchDecode({ bytes: 1e6, frames: 900, start: 0, progressAt: 0, at: 10 * W - 1000 }, { now: 10 * W, bytes: 4000, frames: 0 });
  assert.equal(r.stall, null);
  assert.equal(r.w.progressAt, 10 * W);
  assert.equal(r.w.start, 0);
  r = watchDecode({ bytes: 1000, frames: 10, start: 10, progressAt: 0, at: 10 * W - 1000 }, { now: 10 * W, bytes: null, frames: null });
  assert.deepEqual(r, { w: { bytes: null, frames: null, start: null, progressAt: 10 * W, at: 10 * W }, stall: null });
});

test('watchDecode: a stream that decoded with this codec is told after DECODE_STALL_MS, not DECODE_WATCH_MS', () => {
  let r = watchDecode({ bytes: null, frames: null, progressAt: 0 }, { now: 0, bytes: 1000, frames: 100 });
  r = watchDecode(r.w, { now: 1000, bytes: 2000, frames: 130 });
  assert.equal(r.w.start, 100);
  let ms = 1000;
  while (ms < 1000 + DECODE_STALL_MS - 1000) {
    ms += 1000;
    r = watchDecode(r.w, { now: ms, bytes: 1000 + ms, frames: 130 });
    assert.equal(r.stall, null, `at ${ms}`);
  }
  r = watchDecode(r.w, { now: 1000 + DECODE_STALL_MS, bytes: 9e6, frames: 130 });
  assert.match(r.stall, /no frame decoded in 30000 ms \(30 decoded with this codec\)/);
});

test('inboundVideoOf: every inbound video stream with its codec, bytes and frames decoded', () => {
  const report = [
    { type: 'codec', id: 'c1', mimeType: 'video/H265' },
    { type: 'codec', id: 'c2', mimeType: 'video/VP9' },
    { type: 'inbound-rtp', kind: 'video', id: 'i1', codecId: 'c1', bytesReceived: 500, framesDecoded: 0 },
    { type: 'inbound-rtp', kind: 'video', id: 'i2', codecId: 'c2', bytesReceived: 0 },
    { type: 'inbound-rtp', kind: 'audio', id: 'a1', codecId: 'c3', bytesReceived: 9 },
  ];
  assert.deepEqual(inboundVideoOf({ forEach: (fn) => report.forEach(fn) }), [
    { id: 'i1', codec: 'video/H265', bytes: 500, frames: 0 },
    { id: 'i2', codec: 'video/VP9', bytes: 0, frames: null },
  ]);
  assert.deepEqual(inboundVideoOf(null), []);
});

/** A receiving pair: inbound video `codec` whose counts come from `sample()`; records what it sends. */
function receiverMesh(codec, sample) {
  const t = new MeshTransport({ signaling: {}, id: 'a', RTCPeerConnection: class {} });
  const sent = [];
  const report = () => {
    const { bytes, frames } = sample();
    const rows = [
      { type: 'codec', id: 'c', mimeType: codec },
      { type: 'inbound-rtp', kind: 'video', id: 'in', codecId: 'c', bytesReceived: bytes, framesDecoded: frames },
    ];
    return { forEach: (fn) => rows.forEach(fn) };
  };
  const pc = { getSenders: () => [], getTransceivers: () => [], getStats: async () => report() };
  const dc = { readyState: 'open', send: (j) => sent.push(JSON.parse(j)) };
  t.peers.set('b', { id: 'b', pc, dc, state: 'connected', noDecode: new Set(), decWatch: new Map() });
  t.log = () => {};
  return { t, sent };
}

test('decode watchdog: H.265 bytes arriving with nothing decoded tell the sender once; VP9 or a decoding stream never do', async () => {
  let bytes = 0;
  const stuck = receiverMesh('video/H265', () => ({ bytes: (bytes += 40000), frames: 0 }));
  const t0 = Date.now();
  await stuck.t._checkDecoders(t0);
  for (let ms = 1000; ms < DECODE_WATCH_MS; ms += 1000) await stuck.t._checkDecoders(t0 + ms);
  assert.deepEqual(stuck.sent, [], 'inside the window');
  await stuck.t._checkDecoders(t0 + DECODE_WATCH_MS);
  assert.deepEqual(stuck.sent, [{ type: 'undecodable', codec: 'video/H265' }]);
  await stuck.t._checkDecoders(t0 + DECODE_WATCH_MS + 1000);
  assert.equal(stuck.sent.length, 1, 'once');

  let frames = 0;
  const fine = receiverMesh('video/H265', () => ({ bytes: (bytes += 40000), frames: (frames += 30) }));
  const vp9 = receiverMesh('video/VP9', () => ({ bytes: (bytes += 40000), frames: 0 }));
  for (const m of [fine, vp9]) {
    for (let i = 0; i <= 4; i++) await m.t._checkDecoders(t0 + i * DECODE_WATCH_MS);
    assert.deepEqual(m.sent, []);
  }
});

test('decode watchdog: frames decoded before a codec switch on the same stream do not count for the new codec', async () => {
  let codec = 'video/H265';
  let bytes = 0;
  let frames = 0;
  const m = receiverMesh('', () => ({}));
  m.t.peers.get('b').pc.getStats = async () => {
    const rows = [
      { type: 'codec', id: 'c', mimeType: codec },
      { type: 'inbound-rtp', kind: 'video', id: 'in', codecId: 'c', bytesReceived: (bytes += 40000), framesDecoded: codec === 'video/H265' ? (frames += 30) : frames },
    ];
    return { forEach: (fn) => rows.forEach(fn) };
  };
  const t0 = Date.now();
  for (let ms = 0; ms <= 5000; ms += 1000) await m.t._checkDecoders(t0 + ms);
  codec = 'video/H264'; // the count goes on at 180; H.264 decodes nothing
  for (let ms = 6000; ms < 6000 + DECODE_WATCH_MS; ms += 1000) await m.t._checkDecoders(t0 + ms);
  assert.deepEqual(m.sent, []);
  await m.t._checkDecoders(t0 + 6000 + DECODE_WATCH_MS);
  assert.deepEqual(m.sent, [{ type: 'undecodable', codec: 'video/H264' }]);
});

test('decode watchdog: H.265 that decoded and then stalls is told at DECODE_STALL_MS, not before', async () => {
  let bytes = 0;
  let frames = 0;
  let decoding = true;
  const m = receiverMesh('video/H265', () => ({ bytes: (bytes += 40000), frames: decoding ? (frames += 30) : frames }));
  const t0 = Date.now();
  for (let ms = 0; ms <= 3000; ms += 1000) await m.t._checkDecoders(t0 + ms);
  decoding = false;
  for (let ms = 4000; ms < 3000 + DECODE_STALL_MS; ms += 1000) await m.t._checkDecoders(t0 + ms);
  assert.deepEqual(m.sent, [], 'a 10 s stall after decoding keeps H.265');
  await m.t._checkDecoders(t0 + 3000 + DECODE_STALL_MS);
  assert.deepEqual(m.sent, [{ type: 'undecodable', codec: 'video/H265' }]);
});

test('undecodable: that peer gets VP9 from now on, the other peer keeps H.265; the log says where it went', async () => {
  const logs = [];
  const toB = statsSender(() => 0, { codecs: DESKTOP_PEER });
  const toC = statsSender(() => 0, { codecs: DESKTOP_PEER });
  const t = meshWith(toB, { mc: fakeMC({ H265: HW, VP9: SW }) });
  t.peers.set('c', { id: 'c', pc: { getSenders: () => [toC], getTransceivers: () => [] }, noDecode: new Set(), decWatch: new Map() });
  t.log = (tag, o) => logs.push([tag, o]);
  await t.tuneSenders();
  assert.equal(toB.params.encodings[0].codec.mimeType, 'video/H265');
  assert.equal(toC.params.encodings[0].codec.mimeType, 'video/H265');
  await t._onUndecodable(t.peers.get('b'), { type: 'undecodable', codec: 'video/H265' });
  assert.equal(toB.params.encodings[0].codec.mimeType, 'video/VP9');
  assert.equal(toC.params.encodings[0].codec.mimeType, 'video/H265', 'only that peer');
  const fb = logs.find(([tag]) => tag === 'send-codec-fallback');
  assert.deepEqual(fb[1], { peer: 'b', from: 'video/H265', to: 'video/VP9', reason: 'the far end decodes no frame' });
  assert.equal(t._h265Failed, false, 'not a failure of this encoder');
  await t.tuneSenders();
  assert.equal(toB.params.encodings[0].codec.mimeType, 'video/VP9', 'sticky for that peer');
  // Anything but H.264 / H.265 is ignored.
  await t._onUndecodable(t.peers.get('c'), { type: 'undecodable', codec: 'video/VP9' });
  assert.equal(t.peers.get('c').noDecode.size, 0);
});

test('encode watchdog: a failed H.264 encoder moves to H.265 where it holds, and the log says H.265', async () => {
  const logs = [];
  const s = statsSender(() => 0, { codecs: BOTH });
  const t = meshWith(s, { mc: fakeMC({ H264: HW, H265: HW, VP9: SW }) });
  t.log = (tag, o) => logs.push([tag, o]);
  t.peers.get('b').state = 'connected';
  await t.tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H264');
  const t0 = Date.now();
  await t._checkEncoders(t0 + 1000);
  await t._checkEncoders(t0 + 3000);
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H265');
  const fb = logs.find(([tag]) => tag === 'send-codec-fallback');
  assert.equal(fb[1].from, 'video/H264');
  assert.equal(fb[1].to, 'video/H265');
});

test('sourceFramesOf: frames the video media-source delivered, or null', () => {
  const rep = (rows) => ({ forEach: (fn) => rows.forEach(fn) });
  assert.equal(sourceFramesOf(rep([{ type: 'media-source', kind: 'audio', frames: 9 }, { type: 'media-source', kind: 'video', frames: 120 }])), 120);
  assert.equal(sourceFramesOf(rep([{ type: 'outbound-rtp', kind: 'video', framesEncoded: 5 }])), null);
  assert.equal(sourceFramesOf(null), null);
});

test('encode watchdog: a camera that delivers nothing is not an encoder failure; one that delivers while nothing is encoded is', async () => {
  const logs = [];
  let source = 100;
  const s = statsSender(() => 0, { codecs: DESKTOP_PEER });
  s.getStats = async () => ({ forEach: (fn) => [{ type: 'outbound-rtp', kind: 'video', framesEncoded: 0 }, { type: 'media-source', kind: 'video', frames: source }].forEach(fn) });
  const t = meshWith(s, { mc: fakeMC({ H265: HW, VP9: SW }) });
  t.log = (tag, o) => logs.push([tag, o]);
  t.peers.get('b').state = 'connected';
  await t.tuneSenders();
  const t0 = Date.now();
  // The camera pauses (another tab took it): 10 s without a source frame or an encoded one.
  for (let i = 1; i <= 10; i++) await t._checkEncoders(t0 + i * 1000);
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H265', 'paused camera: kept');
  assert.equal(t._h265Failed, false);
  // The camera delivers again and the encoder still produces nothing: that is a failure.
  for (let i = 11; i <= 14; i++) {
    source += 30;
    await t._checkEncoders(t0 + i * 1000);
  }
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/VP9');
  assert.equal(t._h265Failed, true);
});
