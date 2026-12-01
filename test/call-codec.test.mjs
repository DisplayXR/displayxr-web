// Per-sender video codec (call/codec.js) and the outbound quality report (wire.js). Pinned here:
//  - negotiation keeps H.264 negotiable: right after AV1, packetization-mode=1 first, in both the
//    setCodecPreferences order and the SDP-munging fallback; VP9 stays first (the default sent);
//  - the 'auto' rule's truth table — (a) H.264 negotiated, (b) H.264 hardware at this size,
//    (c) VP9 not hardware — and the forced choices;
//  - tuneSenders: sets `encodings[0].codec` + the H.264 budget only when the rule fires, clears it
//    when it no longer does, and never throws where the engine ignores or refuses the codec;
//  - quality.out: the camera's outbound-rtp is picked by mid, never the idle content sender's.
import test from 'node:test';
import assert from 'node:assert/strict';

import { preferVideoCodecs, sortCodecCapabilities, videoCodecOrder, VIDEO_CODEC_ORDER } from '../js/call/sdp.js';
import { decideSendCodec, findCodec, bitrateForCodec, encodingConfig, normalizeVideoCodec, queryEncoding, H264_BITRATE_FACTOR } from '../js/call/codec.js';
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
    [NEG, HW, SW, 'H264'], // the Android sender
    [NO_H264, HW, SW, null], // (a) far end cannot decode H.264
    [NEG, SW, SW, null], // (b) software H.264 (desktop with OpenH264 off: not even supported)
    [NEG, NO, SW, null], // (b) not supported
    [NEG, { supported: false, powerEfficient: true }, SW, null], // (b) needs BOTH flags
    [NEG, null, SW, null], // (b) unknown (no mediaCapabilities, query threw)
    [NEG, HW, HW, null], // (c) hardware VP9 here: keep VP9
    [NEG, HW, null, null], // (c) unknown: keep the default
  ];
  for (const [codecs, h264, vp9, want] of rows) {
    assert.equal(decideSendCodec({ pref: 'auto', codecs, h264, vp9 }), want, JSON.stringify({ h: !!codecs.find((c) => c.mimeType === 'video/H264'), h264, vp9 }));
  }
});

test('forced videoCodec: that codec when negotiated, else the default; bad values read as auto', () => {
  assert.equal(decideSendCodec({ pref: 'h264', codecs: NEG }), 'H264');
  assert.equal(decideSendCodec({ pref: 'h264', codecs: NO_H264 }), null);
  assert.equal(decideSendCodec({ pref: 'vp8', codecs: NEG }), 'VP8');
  assert.equal(decideSendCodec({ pref: 'vp9', codecs: NEG, h264: HW, vp9: SW }), 'VP9', 'forced VP9 beats the rule');
  assert.equal(decideSendCodec({ pref: 'vp9', codecs: [] }), null);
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

function meshWith(sender, { videoCodec, mc } = {}) {
  const t = new MeshTransport({ signaling: {}, id: 'a', videoCodec, mediaCapabilities: mc, RTCPeerConnection: class {} });
  const pc = { getSenders: () => [sender], getTransceivers: () => [] };
  t.peers.set('b', { id: 'b', pc });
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

test('tuneSenders: hardware VP9, software H.264, or no H.264 negotiated → no codec set, VP9 budget', async () => {
  for (const [s, answers] of [
    [fakeSender(), { H264: HW, VP9: HW }],
    [fakeSender(), { H264: SW, VP9: SW }],
    [fakeSender({ codecs: NO_H264 }), { H264: HW, VP9: SW }],
  ]) {
    await meshWith(s, { mc: fakeMC(answers) }).tuneSenders();
    assert.equal(s.params.encodings[0].codec, undefined);
    assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
  }
  // No mediaCapabilities at all: unknown, default kept.
  const s = fakeSender();
  await meshWith(s, { mc: null }).tuneSenders();
  assert.equal(s.params.encodings[0].codec, undefined);
});

test('tuneSenders: a new send size re-evaluates (H.264 → back to the default)', async () => {
  const s = fakeSender();
  const mc = { async encodingInfo(cfg) { return cfg.video.contentType.startsWith('video/H264') ? (cfg.video.width >= 2560 ? HW : SW) : SW; } };
  const t = meshWith(s, { mc });
  await t.tuneSenders();
  assert.equal(s.params.encodings[0].codec.mimeType, 'video/H264');
  s.track = { kind: 'video', getSettings: () => ({ width: 1280, height: 720, frameRate: 30 }) }; // replaceTrack
  await t.tuneSenders();
  assert.equal(s.params.encodings[0].codec, undefined, 'cleared: the negotiated default again');
  assert.equal(s.params.encodings[0].maxBitrate, SBS1 * 1000);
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
