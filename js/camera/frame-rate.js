// The frame rate every camera open asks for (mono, the stereo probe, a half-SBS camera's native
// mode). `ideal`, never `min`: a camera that tops out at 30 still opens, at 30.
//
// 60, not 30 (David, 2026-11-29): at 30 the self view and the sent video step visibly against a
// 60 Hz panel while the head tracker runs at 60. The cost is encode load, roughly twice the frames
// through a software VP8/VP9/AV1 encoder at the same bitrate (so fewer bits per frame). Senders
// keep `degradationPreference: 'maintain-resolution'` (call/transport.js), so a sender that cannot
// keep up drops frames rather than resolution; read the real rate in `chrome://webrtc-internals`
// (outbound-rtp `framesPerSecond`, `qualityLimitationReason`) or `__call.diagnostics()`.
export const CAMERA_FRAME_RATE = 60;
