# 3D video calls — `@displayxr/inline3d/call`

A peer-to-peer video call widget for any web page. On the DisplayXR Browser with a 3D display,
the other people are in glasses-free 3D: a stereo camera is sent as a real side-by-side pair and
converged on the face; a plain webcam is lifted from 2D to 3D on the receiving side. In every
other browser the same widget is a complete, fully working 2D call: lobby, invite link + QR,
controls, up to four participants. No accounts, no backend of your own.

**Tier: preview.** `/call` is not yet under the 1.x semver promise
([`sdk-stability.md`](sdk-stability.md)); option names can still move between minor releases,
and the [migration plan](rfcs/0003-call-developer-experience.md#7-migration-and-stability-plan)
says which ones. This page describes the **C2** surface (1.30): the 1.29 spellings keep working
for one release with a console warning — see the [CHANGELOG](../CHANGELOG.md). Design: [RFC 0002](rfcs/0002-video-call.md) (the call itself) and
[RFC 0003](rfcs/0003-call-developer-experience.md) (this developer surface). Live demo:
[`samples/call-embed/`](../samples/call-embed/).

---

## Quickstart — three lines, no build step

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@displayxr/inline3d@1/dist/call.js"></script>
<dxr-call></dxr-call>
```

That is the whole page. The bundle registers the `<dxr-call>` custom element; the element mounts a
call in itself when it connects to the document, uses the hosted signalling server, opens the best
camera it can find, shows the lobby, and leaves the call when it is removed. Open the page in two
browsers, start a call in one, paste the invite link into the other.

`@1` follows the 1.x line. **Pin an exact version in production**
(`@displayxr/inline3d@1.x.y/dist/call.js`) so a release never moves your call under you; the
version that ships is in the bundle's banner comment and in [`CHANGELOG.md`](../CHANGELOG.md).

### npm / bundlers

```sh
npm install @displayxr/inline3d
```

```js
import { mountCall } from '@displayxr/inline3d/call';
const call = await mountCall(document.querySelector('#call'));
```

`mountCall(el, opts?)` is the primitive; `<dxr-call>` is sugar over it. With no options it does
exactly what the element does: hosted signalling, `camera: 'auto'`, full SDK chrome. It finds the
document's inline-3D session or creates one (see [How it gets the wall](#how-it-gets-the-wall)),
so it is safe to add to a page that already has a player or a splat tile.

`addCall(wall, el, opts)` — the explicit form, same shape as `addPlayer` / `addModel` — stays for
pages that manage their own `createInline3D()` session.

### `/call/full` vs `/call` + lift — which import

2D callers are lifted to 3D on a 3D display by the **lift** module (`@displayxr/inline3d/lift`).
The call does not bundle it, because most calls do not need the depth-model plumbing and a page
should not pay for it by default. Under a bundler you have to say that you want it:

| You want | Import |
|---|---|
| The call, with 2D callers lifted to 3D | `import { mountCall } from '@displayxr/inline3d/call/full';` — `mountCall` with `mono3D` pre-wired to a statically imported `lift`. The bundler sees the static import and code-splits it. |
| The call, your own lift wiring | `import { mountCall } from '@displayxr/inline3d/call'; import { lift } from '@displayxr/inline3d/lift'; await mountCall(el, { mono3D: lift });` |
| The call, 2D callers stay 2D | `import { mountCall } from '@displayxr/inline3d/call';` (and optionally `mono3D: 'off'` to skip the probe) |
| CDN, no build step | `dist/call.js` — lift is a lazy chunk next to the bundle, resolved from the bundle's own URL, so it just works |

**Why the bundler note exists.** Plain `/call` with the default `mono3D: 'auto'` imports lift
lazily through a computed specifier. Without a bundler (CDN, or ESM by file) that resolves fine.
Under Vite, webpack or esbuild it resolves against the chunk's URL, 404s, and 2D callers stay 2D.
That used to be a silent `console.info`. It now fails loudly: one `console.warn` naming the fix,
a **`warning` event `{ code: 'lift-not-bundled' }`**, and the lobby badge reads "2D→3D
unavailable in this build". You see it in the DisplayXR Browser the first time a 2D peer joins.
Fix: either row above.

A display that genuinely cannot lift (no WebGPU, no native provider) is a different case: no
warning, `handle.mono3D.reason` says why (`'no-webgpu'` / `'no-provider'`), and there is nothing
to fix.

---

## `<dxr-call>` — attributes, properties, events

Attributes are the string-typed subset of the options. Anything that is not a string (a
`MediaStream`, a custom signalling adapter, a `lift` function) is set as a JS property **before
the element connects**, or you use `mountCall` directly.

| Attribute | Option | Values |
|---|---|---|
| `room` | `room` | a room id or a full invite link. Default: the `#room=` in this page's URL, else a new room on join |
| `signaling` | `signaling` | a `wss://` URL of your own `dxr-signal/1` server. Default: the hosted server |
| `key` | `key` | a publishable key for the hosted service (`pk_…`, issued by hand — [`signaling/README.md` § Access](../signaling/README.md#access-anonymous-tier-and-publishable-keys-rfc-0003-5a)). Public by design; binds the session to the key's origin list and its 10× limits, and keeps TURN when anonymous sessions are shed. Without it the page is on the anonymous tier |
| `camera` | `camera` | `auto` (default) · `stereo` · `mono` · a `deviceId` |
| `layout` | `layout` | `grid` (default) · `speaker` |
| `accent` | `theme.accent` | a named accent (`azure` `violet` `magenta` `sunset` `amber` `lime` `mint` `ice`) or any CSS colour |
| `max-peers` | `maxPeers` | 2–4, including you (default 4) |
| `no-ui` | `ui: false` | boolean attribute: no SDK chrome (see [Headless](#headless-mode)) |
| `ui="tiles"` | `ui: 'tiles'` | badges and plates only — your bar, the module's per-tile chrome |
| `auto-join` | `autoJoin` | boolean attribute: skip the lobby |
| `self-content-view` | `selfContentView` | boolean attribute: a woven preview of what you share (see [Sharing a 3D app](#sharing-a-3d-app)) |
| `mono3d` | `mono3D` | `off` to keep 2D callers 2D; default `auto` |
| `cursor` | `cursor` | `depth`: a depth cursor over the 3D tiles (see [Options](#options)) |

```html
<dxr-call accent="violet" layout="speaker" max-peers="3"></dxr-call>
```

```js
// Non-string options: set before the element is connected.
const el = document.createElement('dxr-call');
el.options = { camera: myMediaStream, format: 'sbs', signaling: myAdapter, theme: { accent: 'violet' } };
document.body.append(el);

// The handle, once mounted (same object mountCall resolves to):
el.call.inviteLink();
```

**Events.** Every call event is re-dispatched on the element as a DOM `CustomEvent` named
`dxr-call:<event>` with the payload in `detail`, and bubbles:

```js
el.addEventListener('dxr-call:joined', (e) => console.log('in room', e.detail.room));
el.addEventListener('dxr-call:error',  (e) => toast(e.detail.message));
```

Disconnecting the element (`el.remove()`, a framework unmounting it) leaves the call.

---

## Options

`mountCall(el, opts)` / `addCall(wall, el, opts)`. Everything is optional.

| Option | Default | What |
|---|---|---|
| `wall` | the document's shared session | An `Inline3D` from `createInline3D()`; pass it if you manage your own |
| `room` | `'auto'` | Room id or invite link. `'auto'` = this page's `#room=` fragment, else a new one on join |
| `signaling` | `dxrSignaling()` | A `SignalingAdapter`. `dxrSignaling(url)` for your own server, or any object with `join()` |
| `key` | — | Hosted-service publishable key (`pk_…`; anonymous tier without one) |
| `iceServers` | server's list | Override STUN/TURN. Default: public STUN + the TURN the signalling server hands out |
| `camera` | `'auto'` | `'auto'` opens the best camera through [`/camera`](camera.md): a stereo device when one is present (the DisplayXR Browser's "3D Camera", or a wide side-by-side device) else the default webcam; `'stereo'` prefers the pair and falls back; `'mono'` never probes; a `deviceId` string; a `MediaStream` you own; or a `StereoCamera` from `openCamera()` (left open when the call ends) |
| `format` | `'mono'` | The format of a page-supplied `MediaStream` (`'sbs'` or `'mono'`). 3D-ness is never guessed from a stream |
| `audio` | `true` | Microphone, with echo cancellation and noise suppression |
| `name` | — | Your display name, sent to everyone in `hello` (`CallPeer.name`, the `name` event). ≤ 64 characters, control characters stripped; `setName()` changes it. `<dxr-call name="…">` |
| `cameraExclude` | the built-in list | Devices the camera probe never opens (`openCamera`'s [`exclude`](camera.md#opencameraopts)): strings match a label or a deviceId, RegExps a label. Sensors — hand tracking, eye tracking, a "tracking camera", a depth camera — are always left out; `false` turns that off. See [Troubleshooting](#troubleshooting) |
| `cameraFrameRate` | 60 | The rate the camera is opened at (an `ideal` constraint). A call on a phone or tablet may pass 30: a DisplayXR Browser that honours the rate opens its 3D Camera with that cap, the runtime rectifies only the pairs taken, and head tracking keeps the full camera rate. The self view and the sent video then update 30 times a second |
| `tileCover` | `'auto'` with `layout: 'none'`, else `'off'` | Cover each woven tile (and a stereo self view) across a resize or move until it is woven again: the core's `rectCover` on its registration |
| `autoConverge` | `true` | Put each stereo peer at the display plane: shift its two eyes by half the disparity of the point between that person's eyes. The disparity comes from the sender when it measures it (see [below](#auto-convergence-is-measured-by-the-sender)); from an older sender this side measures the received frames. No calibration needed. Also governs your own stereo self view |
| `sendConvergence` | `true` | With a stereo camera, measure that disparity on your own raw camera frames and send it to every peer (a few bytes, ≤ 5 times a second). `false` sends nothing, and receivers measure your compressed frames as before 1.48. `<dxr-call no-send-convergence>` |
| `cursor` | off | `'depth'` (or `{ height, pointerScope, soften }`): over a 3D tile — a stereo peer or your stereo self view — where the person under the pointer comes out of the screen, the normal arrow is drawn just in front of them instead of on the glass behind them (runtime ADR-046); everywhere else it is the plain OS arrow on the screen plane, never inside the display. The lifted arrow is softened against crosstalk (blur + fade with its lift, zero on the glass; `soften: 'off'` for the crisp arrow; see [A cursor that respects depth](authoring-inline-3d.md#a-cursor-that-respects-depth)). The depth is measured off the tile's two halves, so nothing extra is sent or computed until the pointer is over a 3D tile. Lifted (2D→3D) and flat tiles keep the normal cursor |
| `mono3D` | `'auto'` | Lift 2D peers to 3D: `'auto'` · `'off'` · a `lift` function (see [`/call/full`](#callfull-vs-call--lift--which-import)) |
| `liftOptions` | — | Extra `lift()` options, e.g. `{ models }` for where the depth model is served from, plus `max` (default 4): concurrent lifted tiles; further 2D peers stay flat |
| `maxPeers` | `4` | Participants including you, clamped to 2–4 (full mesh) |
| `videoCodec` | `'auto'` | Which codec your video senders encode — see [Video codecs](#video-codecs). `'vp9'` · `'h264'` · `'h265'` · `'vp8'` force one where it was negotiated (for testing) |
| `layout` | `'grid'` | `'grid'` · `'speaker'` (the active speaker spans the row) · `'none'` (the page lays tiles out — see [Headless](#headless-mode)) |
| `ui` | `true` | `true` full chrome · `'tiles'` badges and plates only · `false` nothing |
| `autoJoin` | `ui !== true` | Join without the lobby |
| `selfView` | `true` | The small mirrored self view — an [`addCameraView`](camera.md#addcameraviewwall-canvas-cam-opts--the-self-view): a stereo self view is mirrored **and** eye-swapped, which is what a mirror does |
| `selfContentView` | `false` | While you [share a 3D app](#sharing-a-3d-app), also show it to yourself as a woven tile (`tile('self', 'content')`). Off by default: the app is already on your display |
| `theme` | — | `{ accent, ink, shell, danger, radius, font, tileAspect, strings }` — see [Theming](#theming). `tileAspect: 'fill'`: each tile's crop follows its own box (for `layout: 'none'`) |
| `invite` | — | `{ base, updateUrl }`: the link's base (default this page's URL, query kept, fragment replaced); write `#room=` into the page URL on join so a reload rejoins (default `ui === true`) |
| `landing` | — | `{ browserUrl, allow2D }`: where the "see it in 3D" offer links; `allow2D: false` for 3D-only kiosk pages |
| `debug` | `false` | Verbose console logging; `call.diagnostics()` has the rest |

Camera calibration and rectification (`calibration`, `rectify`) are [`openCamera()`](camera.md)
options now: open the camera there and pass it as `camera`. Re-opening the inline-3D session if
the runtime ends it is a property of the document's session (`sharedInline3D()`), not of the
call; a call always recovers it.

### Video codecs

Each direction of a call picks its own codec. Every pair negotiates **VP9 > VP8 > AV1 > H.264**
(H.264 `packetization-mode=1` first), so a sender encodes VP9 by default. Then each video sender —
your camera, and your [shared app](#sharing-a-3d-app) — may switch its own encoder (with
`RTCRtpSender.setParameters`); what the far end sends you is its own choice.

With `videoCodec: 'auto'` (the default), a sender switches to **H.264** only when all of these hold:

0. this is an Android device;
1. H.264 was negotiated with that peer, so the far end can decode it;
2. this device encodes H.264 at the sender's actual size in hardware
   (`navigator.mediaCapabilities.encodingInfo` says `supported` and `powerEfficient`);
3. this device does **not** encode VP9 in hardware (a machine with a hardware VP9 encoder keeps VP9).

If 1 or 2 fails, the sender switches to **H.265** when the same holds for H.265. This is the case
with a desktop peer: the desktop browser has no H.264 encoder, so H.264 is never negotiated with it
(each pair negotiates only codecs both ends can send and receive), while H.265 is, where both ends
have hardware H.265.

That is an Android sender: the DisplayXR Browser there encodes H.264 through the platform's
hardware encoder, while VP8 and VP9 are software-only and compete with face tracking and the weave
for the CPU. Desktop senders always send VP9: `encodingInfo` is not proof there — Chrome on macOS
reports H.264 `powerEfficient` (VideoToolbox), then its WebRTC encoder emits no frame and the camera
stops delivering frames to the page, so the far end would see black for the whole call. H.264 is
never *required*, so a peer that cannot decode it keeps receiving VP9. A sender that does not pick
H.264 is set to VP9 explicitly (where VP9 was negotiated), never left to whatever the far end's
answer listed first.

**Encode watchdog.** After a sender switches to H.264 or H.265 (on Android, or forced with
`videoCodec: 'h264'` / `'h265'`), its outbound `framesEncoded` is sampled every second. If no new frame is
encoded for 2.5 s while its track is live, enabled and unmuted, its source keeps delivering frames
(a camera that pauses is not an encoder failure) and the pair is connected, that
codec is not tried again for the rest of the call and every sender picks again: H.265 after a
failed H.264 where the rule above holds for it, else VP9. `send-codec-fallback` is logged with
the reason and the codec it moved to (with `debug: true`). The choice is made
again whenever the send size changes (`setCamera`, starting or stopping a share). An H.264 sender
gets a larger bitrate budget than VP9 (×1.4), since H.264 needs more bits for the same picture. Where
the browser cannot select a sender codec (before Chromium 126, other engines), nothing changes.

**Decode watchdog.** A receiver can negotiate H.264 or H.265 and still decode nothing (its tile
stays frozen while the bytes arrive). Every receiver samples its inbound H.264 / H.265 video every
second; if bytes keep arriving with no frame decoded with that codec for 10 s, or for 30 s once it
has decoded frames (a busy receiver can stall for a few seconds and recover), it tells that sender
once, and the sender stops sending that codec to that peer for the rest of the call (other peers
keep it). The
sender logs `send-codec-fallback`, the receiver `recv-decode-stall` (with `debug: true`). A gap of more
than 3 s between samples (the page was paused, say a tablet switched apps) restarts the clock.

To check what a device actually sends, read `quality.out` (the `quality` event, or
`call.diagnostics().peers[i].quality.out`): `codec` (`'video/H264'` / `'video/H265'` / `'video/VP9'`), `encoder`
(the browser's encoder implementation) and `powerEfficient` (true for a hardware encoder), plus
`width`, `height`, `fps` and `kbps`. With `debug: true` each change of a sender's codec is logged
as `send-codec`.

### Auto-convergence is measured by the sender

A stereo participant should appear at the display plane: the point between their eyes has zero
parallax, and the depth slider moves them from there. That needs the disparity of that point, in
the pair. The sender has the raw, uncompressed frames, so it measures it there, once for everyone,
and sends the result; each receiver still **applies** it, as a per-eye crop of the frame it
decodes. The stream itself is never shifted: it keeps the full picture, every receiver keeps its
own depth slider, and a receiver on a 2D screen simply shows the left eye.

- **On the wire.** A side-by-side sender's `hello` carries `conv: true`. It then sends
  `{ type: 'conv', d, c }` on the call's data channel: `d` is the measured disparity as a
  **fraction of its per-eye width** (positive = in front of the plane; `null` = nothing measured
  yet), so it stays right when WebRTC changes the resolution it sends; `c` is the match confidence
  (0–1). At most 5 a second when the person moves, one every 400 ms while they hold still, and the
  latest one right after `hello` to a participant who joins later. Measured on the sender's own
  camera frames whatever its self view does, including `selfView: false`; nothing is sent while
  the camera is off, from a mono camera, or with `sendConvergence: false`. A receiver accepts at
  most 10 a second and drops anything outside ±0.5.
- **Fresh for 1.2 s.** A receiver uses the sender's value while the last `conv` is under 1.2 s old.
  After that it measures the received frames itself, holding the last value until it locks.
- **Older senders.** A `hello` without `conv` (an SDK before 1.48, or another client) means the
  receiver measures the decoded frames itself, exactly as before. An older receiver ignores `conv`
  and does the same. The wire version stays 1: nothing else changed.
- **The depth cursor** (`cursor: 'depth'`) still copies the received frames while it hovers a
  tile: it measures the depth under the pointer, not the face.

`diagnostics().peers[i].autoConverge.source` says which one a tile is using: `'sender'`, `'local'`
or `null` (off, or nothing measured yet); `senderFrac` is the last value received.

### The handle

```ts
import type { CallFormat, CallPeer, CallEvents, CallContent, ContentDescriptor } from '@displayxr/inline3d/call';
import type { StereoCamera } from '@displayxr/inline3d/camera';

interface CallHandle {
  readonly room: string | null;  readonly id: string;
  readonly state: 'lobby' | 'joining' | 'in-call' | 'full' | 'left';
  readonly camera: 'ok' | 'busy' | 'none' | 'pending';
  readonly localFormat: CallFormat | null;    // what YOU send: 'sbs' | 'mono'
  readonly muted: boolean;  readonly cameraOff: boolean;
  readonly depth: number;  readonly speaker: string | null;
  readonly peers: ReadonlyArray<CallPeer>;    // id, format, display, state, muted, cameraOff, speaking, name, content
  readonly mono3D: { on: boolean; state: string; reason: string | null; provider: string | null; lifted: number; max: number };
  join(): Promise<void>;  leave(): void;
  inviteLink(): string | null;                // …#room=<id>; null before a room exists
  mute(on?: boolean): boolean;  setCameraOff(on?: boolean): boolean;   // no argument toggles; returns the new state
  setCamera(src: string | MediaStream | StereoCamera, opts?: { format?: CallFormat }): Promise<{ format: CallFormat; width: number; height: number; label: string }>;
  retryCamera(): Promise<{ format: CallFormat; width: number; height: number; label: string }>;
  setDepth(v: number): number;                // the ONE depth control, [-1, 1], + = push back
  setMono3D(on?: boolean): boolean;
  tile(peerId: string, kind?: 'camera' | 'content'): HTMLElement | null;   // for layout: 'none'; 'self' = your self view; 'content' = their shared app
  shareContent(src: MediaStream | MediaStreamTrack, opts?: ContentDescriptor): Promise<CallContent>;   // 3D app share
  stopContent(opts?: { stopTrack?: boolean }): Promise<boolean>;
  readonly content: CallContent | null;       // what you share, or null
  readonly name: string | null;  setName(name: string | null): string | null;
  send(peerId: string, data: unknown): boolean;   broadcast(data: unknown): boolean;   // app messages
  readonly signal: 'connected' | 'reconnecting' | 'closed' | null;
  setSelfView(on?: boolean): boolean;
  setMic(deviceId: string | null): Promise<boolean>;  setAudioOutput(sinkId: string): Promise<boolean>;
  readonly localStream: MediaStream | null;   // what you send, read-only
  on<K extends keyof CallEvents>(type: K, cb: (e: CallEvents[K]) => void): () => void;
  off<K extends keyof CallEvents>(type: K, cb: (e: CallEvents[K]) => void): void;
  diagnostics(): Record<string, unknown>;     // explicitly UNSTABLE: the wall, the transport, per-peer hello / route / convergence / lift / quality, the self view's weave state
}
```

`CallPeer.display` is how **this side** shows a participant — `'3D'` (a woven pair), `'2D→3D'`
(lifted), `'2D'` (flat). Everything that was debug data on the 1.29 handle and peers (`wall`,
`route`, `hello`, `convergencePx`, `autoConverge`, `lift`, `quality`) is in `diagnostics()`,
whose shape is free to change.

The self view follows the same rule as a remote tile: its "3D" badge is shown only while its
layer is on the woven route. If the wall reports that the self view's tile will not weave (its
`firstWoven` settles `woven: false`, e.g. `'layer-failed'`), the self view drops to its flat,
mirrored left eye with a `2D` badge and re-tries the layer a few times; a recovered session
re-weaves it. `diagnostics().self` is `{ route, woven, reason, firstWoven, layerRetries }`, so a
self view that looks wrong on the panel can be read off directly
([web#131](https://github.com/DisplayXR/displayxr-web/issues/131)).

---

## Events

`call.on(type, cb)` returns an unsubscribe function. On `<dxr-call>` the same events are
`dxr-call:<type>` DOM events with the payload in `detail`.

| Event | Payload | When |
|---|---|---|
| `joined` | `{ room, id }` | You are in the room |
| `left` | `{ room, reason }` | You left (`'left'`: `leave()` / the element was removed; `'pagehide'`) |
| `peer` | `{ id }` | A participant appeared |
| `peerleft` | `{ id, reason }` | A participant is gone |
| `state` | `{ id, state }` | A participant's connection changed: `new` `connecting` `connected` `reconnecting` `unreachable` `left` |
| `display` | `{ id, display, kind }` | How this side shows a participant changed: `'3D'` · `'2D→3D'` · `'2D'` (a hello arrived, lift went live, the wall came back). Route detail is in `diagnostics()` |
| `speaker` | `{ id \| null }` | The active speaker changed |
| `quality` | `{ id, in, out, path, rttMs }` | Per peer every 2 s: resolution, fps, codec, kbps (and on `out`, your camera's `encoder` and `powerEfficient` — see [Video codecs](#video-codecs)); `path` = the selected ICE pair's route (`'host'` · `'srflx'` · `'prflx'` · `'relay'` = through TURN; null before one is selected), `rttMs` its round-trip time. With `id: null` and `lift`: the web lift provider is degrading the page's frame rate, or has recovered. Shape stable, values informative |
| `error` | `{ code, message, error }` | Something a feature depends on failed — see [Troubleshooting](#troubleshooting). Never fatal to the widget: a camera error joins audio-only, an unreachable peer keeps retrying. Codes are typed (`CallErrorCode`) |
| `warning` | `{ code, message }` | Degraded, not broken. Today: `lift-not-bundled`, `turn-shed`, `content-unsupported` (you share, and a participant's SDK predates content: they see your camera only) |
| `name` | `{ id, name }` | A participant's display name arrived or changed (`null` = cleared) |
| `message` | `{ from, data }` | An app message from a participant (`send` / `broadcast`). Only app messages surface; the call's own wire messages never do |
| `signal` | `{ state, code? }` | The signalling connection: `connected` (join, reconnect) · `reconnecting` (media keeps flowing) · `closed` (`code` says why, e.g. `expired`) |
| `weave` | `{ id, state, reason?, ms, kind }` | A tile's weave settled: its first join, or its re-join after a resize. `id` is a participant's or `'self'`; `kind` `'camera'` or `'content'` (their shared app); `state` `'woven'` or `'flat'` (the wall will not weave it — `reason`) |
| `camera` | `{ state }` | `ready`: a camera that was slow to open has arrived and is being sent (`handle.camera` was `'pending'` until then) |
| `mic` | `{ state }` | After the warning `mic-slow`. `ready`: the microphone has arrived, is in `localStream` and is being sent. `failed`: it did not open; the call goes on without it |
| `speaking` | `{ id, on, kind }` | A participant (or `'self'`) started / stopped speaking (`kind` is always `'camera'`) |
| `content` | `{ id, on, appName, reason? }` | A participant (or `'self'`) started / stopped [sharing a 3D app](#sharing-a-3d-app). Your own stop says why: `'stopped'`, `'ended'` (the app exited), `'left'` |

---

## Headless mode

`ui: false` (or `<dxr-call no-ui>`) draws no chrome: no lobby, no invite panel, no bottom bar, no
badges. You bring the buttons; the handle does the rest:

```js
import { mountCall } from '@displayxr/inline3d/call/full';

const call = await mountCall(document.getElementById('call'), { ui: false });
joinBtn.onclick  = () => call.join();
muteBtn.onclick  = () => (muteBtn.ariaPressed = String(call.mute()));
shareBtn.onclick = () => navigator.share({ url: call.inviteLink() });
depth.oninput    = () => call.setDepth(depth.valueAsNumber);
call.on('peer',     ({ id }) => roster.add(id));
call.on('peerleft', ({ id }) => roster.remove(id));
call.on('error',    ({ code, message }) => toast(`${code}: ${message}`));
```

The **tiles stay module-owned** even headless. They are woven canvases and have to obey the
[woven-canvas rules](woven-canvas-rules.md) — cover-until-joined, no effects on ancestors,
partial chrome only — and enforcing those is the point of the module. The module places them in
`el` and lays them out as `layout` says.

**`ui: 'tiles'`** is the middle ground most branded apps want: no lobby, bar, banner or invite
panel, but the badges and state plates on each tile stay (they are the module's job to get
right: partial regions, never a plate the size of the tile). **`layout: 'none'`** makes the module
create the tiles but not position them: each carries `data-dxr-peer="<id>"`, `call.tile(id)`
returns it, and your CSS lays them out on the host (the grid box steps aside with
`display: contents`). Style a tile **in place** — never move it; a DOM move is a teardown
([rule 2](woven-canvas-rules.md#2-never-remount-a-woven-canvas-inside-a-screen)).

```js
import { mountCall } from '@displayxr/inline3d/call';

const call = await mountCall(document.getElementById('call'), { ui: 'tiles', layout: 'none' });
call.on('peer', ({ id }) => call.tile(id).style.gridArea = nextArea());
```

Chrome you draw yourself has to follow the same rules as the module's. In practice: keep controls
**below or beside** the tiles where you can; if something must sit on a tile, make it a partial
region (a pill, a bar — never a plate the size of the tile); hide with `display: none`, never
`opacity: 0`. Frosted chrome (`backdrop-filter`) **over** a tile works on DisplayXR Browser
0.1.16+: the compositor draws the tile mono inside the frosted rect (displayxr-browser#120;
`samples/composition`'s sticky header is the validated case). Never frost a whole tile while it
is visible, and never put an effect on a tile or its ancestors
([rules 7 and 10](woven-canvas-rules.md#10-backdrop-filter-over-the-weave-only-on-displayxr-browser-0116-never-over-a-whole-tile)).
On older browsers use a translucent tint instead.

### Hooks for an app that owns its layout

A chat app that lays the call out itself (`ui: false`, `layout: 'none'`) gets everything it needs
from the handle and the events; the tiles stay module-owned.

| Need | Hook |
|---|---|
| Who is who | `name` option / `setName()`; `CallPeer.name`; the `name` event |
| Chat, reactions, app state | `send(peerId, data)` / `broadcast(data)` → the other side's `message` event. JSON, ≤ 16 KiB serialised, ≤ 20 a second per participant (beyond that: `false`, nothing sent). Participants on an SDK before 1.48 drop them silently |
| "Reconnecting…" banner | the `signal` event, `call.signal` |
| A tile's own cover / spinner | the `weave` event (`'woven'`, or `'flat'` + `reason`), per participant and `'self'` |
| Moving / resizing tiles | `tileCover: 'auto'` (the default with `layout: 'none'`) covers a tile across the change until it re-joins — the core's `rectCover`; no cover of your own |
| Tiles of different shapes | `theme: { tileAspect: 'fill' }`: no aspect is imposed; each tile's crop follows its own box |
| Placing the self view | `call.tile('self')` (`data-dxr-peer="self"`); with `layout: 'none'` the footer and self slot are `display: contents`, so it is laid out by your CSS on the host like the others |
| Hiding the self view | `setSelfView(false)` removes its layer (never a hidden live tile); `true` brings it back |
| Speaking rings | the `speaking` event (`'self'` too) |
| A shared app | `shareContent()` / `stopContent()`; the `content` event; `call.tile(id, 'content')` (`data-dxr-kind="content"`) — see [Sharing a 3D app](#sharing-a-3d-app) |
| Device menus | `setCamera(deviceId)`, `setMic(deviceId)`, `setAudioOutput(sinkId)` (also for tiles that join later); `call.localStream` is what you send |
| A network badge | `quality.path` (`'relay'` = through TURN) and `quality.rttMs` |

A hidden tile (`display: none`, or a 0×0 box) costs nothing: it is not painted or measured.

```js
import { mountCall } from '@displayxr/inline3d/call/full';

const call = await mountCall(document.getElementById('call'), { ui: false, layout: 'none', name: 'Ada', theme: { tileAspect: 'fill' } });
call.on('name', ({ id, name }) => (call.tile(id).dataset.label = name ?? ''));
call.on('message', ({ from, data }) => chat.append(from, data));
sendBtn.onclick = () => call.broadcast({ text: input.value });
call.on('weave', ({ id, state }) => call.tile(id)?.classList.toggle('flat', state === 'flat'));
call.on('signal', ({ state }) => (banner.hidden = state === 'connected'));
selfToggle.onclick = () => call.setSelfView();
```

---

## Sharing a 3D app

**Preview.** In the DisplayXR Browser a participant can share a running DisplayXR app — a model
viewer, a game, a CAD view — and everyone else sees it **in 3D on their own display**: what is sent
is the app's two views before weaving (side by side), which each receiver weaves for its own panel
and its own eyes. It is a **second video track** next to the camera, so people stay on their own
tiles while the app is shown big.

```js
import { mountCall, listShareableApps, watchShareableApps, openAppShare } from '@displayxr/inline3d/call';

const call = await mountCall(document.getElementById('call'), { ui: 'tiles', layout: 'none' });

// 1. Which apps can be shared? (needs camera permission first — the browser lists none before.)
const stopWatching = watchShareableApps((apps) => renderMenu(apps)); // [{ deviceId, label, appName }]

// 2. Share one. The runtime asks the user on THIS machine ("Share Model Viewer with …?") now.
async function share(deviceId) {
  const app = await openAppShare(deviceId);            // rejects with code 'share-denied' on Deny
  await call.shareContent(app.stream, app.descriptor);
  app.track.addEventListener('ended', () => toast('the app closed'));
}

// 3. Stop (and end the runtime's share).
stopBtn.onclick = () => call.stopContent({ stopTrack: true });

// Everyone's side: a content tile appears and goes.
call.on('content', ({ id, on, appName }) => {
  const el = call.tile(id, 'content');                 // data-dxr-peer="<id>" data-dxr-kind="content"
  if (on && el) el.style.gridArea = 'main';
});
```

A browser tab shares the same way: `const tab = await openTabShare();` opens the browser's tab
picker (its consent), then `call.shareContent(tab.stream, tab.descriptor)`. `tab.stereo` says
whether it came back side-by-side; a window or a screen comes back flat.

- **Discovery.** The DisplayXR Browser lists each shareable app as a camera-like `videoinput`
  labelled `DisplayXR: <app> (3D)` (device id `dxr-app:…`, runtime ADR-061). `listShareableApps()`
  / `watchShareableApps(cb)` filter them out of `enumerateDevices()`; `isAppShareDevice(device)`
  is the test (label, id prefix, or the track's `displayxrStereo.source === 'app'`). They are
  listed only once the page holds **camera** permission, so join the call (or open the camera)
  first. Every other browser lists none. No camera probe ever opens one: `camera: 'auto'` can't
  send your app as your face.
- **Browsers without the app-share device patch** (DisplayXR Browser 1.9.x) list an app through
  their 3D-camera device instead, as `3D Camera (DisplayXR) - <app>` — and once the runtime offers
  more than one source they give the **real** camera the same shape (`3D Camera (DisplayXR) -
  Built-in camera`), so the label cannot tell them apart. With no `DisplayXR: <app> (3D)` device
  listed, `listShareableApps()` returns those entries as candidates (`legacy: true`; a real camera
  can be among them), and `openAppShare()` checks the opened track: an app advertises
  `baselineMm: 0` and `horizontalFovDeg: 0` in `displayxrStereo`, a camera never has baseline 0, so
  a camera is closed again with `code: 'not-app-share'`. The camera probe does the same check on
  every device it opens: such an app is skipped as `reason: 'app-share'`, the suffixed camera is
  used as usual.
- **Consent is the runtime's.** `openAppShare()` opens the device, and that is when the runtime
  prompts on the sender's machine, every time. A Deny rejects with `code: 'share-denied'`; nothing
  is sent. The runtime shows its own "Sharing <app>" indicator while the share is open.
- **`shareContent(src, opts)`** takes the stream (or its track) and, optionally, a descriptor —
  `openAppShare()`'s `descriptor` fits as is. Any side-by-side track works too (a stereo video, a
  canvas capture): pass `{ format: 'sbs', convergence: { known: true, frac } }` when you know its
  zero-parallax plane. It replaces a previous share; `handle.content` says what is shared.
- **Display-referred convergence.** A camera pair is converged on the face (measured). An app's
  views are not a camera: the runtime renders them with the display plane at zero disparity, so
  the content message carries that plane's disparity as a fraction of the eye width
  (`convergence: { known: true, frac }`, 0 for every app today) and receivers apply it **directly**
  — nothing is measured, and the depth slider still adds to it. Content with an unknown
  convergence is shown as sent.
- **Stopping.** `stopContent()` empties the content track and tells everyone (`content` with
  `on: false`); `stopContent({ stopTrack: true })` also stops the track, which ends the runtime's
  share. The track is yours: the call leaves it running otherwise. When the app exits the track
  ends and the share stops by itself (`content` with `reason: 'ended'`). Leaving the call stops it
  too.
- **Layout.** With the module's layout, the content tile goes first and spans the row; the people
  form a strip under it. With `layout: 'none'` it is yours: `tile(id, 'content')` (or
  `[data-dxr-kind="content"]`) — content main, people in a strip beside or under it, is the layout
  that reads. Like every tile it is a woven canvas: style it in place, never move it. The sharer
  does not see their own content tile unless `selfContentView: true` (they have the app itself).
- **Who can see it.** The content track exists only between participants whose SDKs both support
  it (`hello.content`, this release on). An older participant keeps seeing your camera only, and
  you get one `warning { code: 'content-unsupported' }` for them. On a 2D screen a receiver sees
  the left view, flat. Bandwidth: the content track gets the side-by-side budget and holds its
  resolution; your camera drops to 60% of its budget while you share.

On the wire: a `content` message on the data channel (`{ type: 'content', on, format, width,
height, convergence: { known, frac }, appName }`, re-sent to anyone who joins later) and a second
video transceiver, added by the pair's offerer with a same-generation re-offer once both hellos say
`content: true`. Sharing itself is a `replaceTrack` on that sender — no renegotiation.

---

## Theming

Three hooks — and the `dxr-call-*` class names are none of them (they change without notice).

**CSS custom properties** on the host. Set them on `<dxr-call>` / the mount element or any
ancestor:

```css
dxr-call {
  --dxr-accent: #9b7bff;               /* buttons, active badge, speaking bar */
  --dxr-ink:    #fff;                  /* text on chrome */
  --dxr-shell:  rgba(16, 17, 22, .92); /* chrome background — near-solid on purpose (no blur) */
  --dxr-danger: #ff5a5f;               /* leave, muted */
  --dxr-radius: 12px;                  /* chrome corners — never a tile */
  --dxr-font:   system-ui, sans-serif; /* chrome text */
}
```

**`theme`** (the option) sets the same properties from JS, plus the tile aspect and the strings:

```js
import { mountCall } from '@displayxr/inline3d/call';

await mountCall(document.getElementById('call'), {
  theme: { accent: 'violet', radius: 8, font: 'Inter, sans-serif', tileAspect: 4 / 3, strings: { start: 'Start the call' } },
});
```

`theme.accent` (and the `accent` attribute) takes the eight named accents the player shares
(`azure` `violet` `magenta` `sunset` `amber` `lime` `mint` `ice`) or any CSS colour.

**Parts.** The chrome carries `part` names — `bar`, `invite`, `badge`, `plate`, `lobby`,
`banner`, `self`, `tile`, `grid` — and they, not the classes, are the selector contract:

```css
dxr-call [part="bar"]   { gap: 10px; }
dxr-call [part="badge"] { font-weight: 500; }
```

They are reached as attribute selectors rather than `::part()` because the chrome is **light
DOM** on purpose: a woven canvas has to live in the document's own tree, so the element has no
shadow root. If the chrome ever moves into one, the same names become `::part(bar)`.

**Strings** (`theme.strings`) override any subset of the chrome's text by key, which is also how
you localise it. Keys and defaults: lobby — `lobbyStartTitle` ("Start a 3D call"),
`lobbyJoinTitle`, `lobbyFullTitle`, `lobbyLeftTitle`, `lobbyFullText` (`{maxPeers}`),
`lobbyText` (`{camera}`, `{kind}`), `cameraDefault`, `kindBusy`, `kindNone`, `kindPending`, `kindSbs` /
`kindMono` (`{width}`, `{height}`), `liftOff`, `liftChecking`, `liftMissing`, `liftNoProvider`,
`liftNative` (`{provider}`), `liftWeb`, `liftProven`, `liftUnproven`, `start`, `join`, `rejoin`,
`retryCamera`, `cameraSelect`, `joining`; invite — `waitingTitle`, `waitingText`, `inviteTitle`,
`inviteText`, `inviteLink`, `copyLink`, `copied`, `pressCopy`, `qrLabel`; banner — `banner2D`,
`bannerLink`; bar — `mute`, `unmute`, `cameraOn`, `cameraOff`, `cameraRetry`, `cameraBusyRetry`
(`{cameraBusy}`), `depth`, `invite`, `leave`; tiles — `connecting`, `reconnecting`, `leftCall`,
`cameraOffPlate`, `noCamera`, `cameraStarting`, `unreachable`, `cameraBusy`, `you`, `badge3D`, `badge2D3D`,
`badge2D`, `badgePending`. `{…}` placeholders are filled by the module.

**What theming cannot reach, by design.** A woven tile and every ancestor of it must be visually
bare: no `filter`, `opacity < 1`, `border-radius`, `box-shadow`, `mask`, `backdrop-filter`
([rule 7](woven-canvas-rules.md#7-no-css-effects-on-a-woven-canvas-or-on-any-of-its-ancestors)).
The chrome's own translucent surfaces use a near-solid tint instead of a blur, so one build works
on browsers before DisplayXR Browser 0.1.16 too
([rule 10](woven-canvas-rules.md#10-backdrop-filter-over-the-weave-only-on-displayxr-browser-0116-never-over-a-whole-tile)). The
variables and parts above only ever style chrome (`--dxr-radius` is never applied to a tile), so
a theme cannot break a tile — that constraint is enforced by the module, not documented at you.

---

## What each user sees

| | DisplayXR Browser on a 3D display | Any other browser |
|---|---|---|
| Stereo senders | woven 3D, converged on the face | their left eye, flat |
| 2D (webcam) senders | lifted to 3D (with lift; badge `2D→3D`) | flat |
| Self view | 3D, mirrored and eye-swapped | mirrored 2D |
| Lobby, invite link + QR, controls, badges | yes | yes, identical |
| Who can join | anyone | anyone |

A 2D user is never a second-class participant. When the page is opened from an invite in a
browser without inline 3D, the widget shows **"Join now"** first (2D, never blocked) and, on a
platform that could run the DisplayXR Browser, a secondary "see the others in 3D on a 3D display"
offer; after joining, a dismissible one-line banner below the grid. `landing.browserUrl` points
that offer at your own distribution if you have one; `landing.allow2D: false` is for 3D-only
kiosk pages.

**What 3D needs on each side.** To *send* 3D: a stereo camera — the DisplayXR Browser's built-in
"3D Camera" device on a 3D laptop, or a side-by-side USB pair (a device delivering wider than
2.5:1 frames is treated as one). To *see* 3D: the DisplayXR Browser on a 3D display. Neither is
needed to take part.

---

## Embedding scope

| Host | Works? | Notes |
|---|---|---|
| Plain site / CMS page | yes | CDN bundle + `<dxr-call>` |
| SPA (React, Vue, Svelte, …) | yes | `mountCall` on mount, `leave()` on unmount — the element does both itself. **Do not remount the widget mid-call** on a route change ([rule 2](woven-canvas-rules.md#2-never-remount-a-woven-canvas-inside-a-screen)): mount it in a layout that survives navigation |
| Third-party page (a widget you ship to other people's sites) | yes | the widget uses the embedding page's document and its shared inline-3D session |
| Native app | 2D: yes. 3D: where the web view is the DisplayXR path | a system web view (WKWebView, Android WebView, WebView2) gives a working 2D call; inline 3D needs the DisplayXR Browser/runtime path |
| Cross-origin `<iframe>` | **2D only** | needs `allow="camera; microphone"` on the frame. A woven canvas lives in the top-level document's weave list; 3D inside a cross-origin iframe is not verified on the browser side, so the widget reports no inline 3D there and runs flat. Same-origin iframes and the plain page are the 3D path |

### How it gets the wall

[Rule 1](woven-canvas-rules.md#1-one-inline-3d-session-per-document): one inline-3D session per
document — two live sessions overwrite each other's rect list every frame and every tile goes
flat with no error. So `mountCall` never creates a private session. It uses
`opts.wall ?? await sharedInline3D()`, a core helper that returns the document's live session or
creates it; `createInline3D()` registers the session it returns as the shared one when none
exists. A page that made its own wall first and then adds `<dxr-call>` gets the same session.

```js
import { sharedInline3D } from '@displayxr/inline3d';
const wall = await sharedInline3D();   // the same object mountCall will use
```

---

## Invite links

The shared artifact is an ordinary `https://` link to the page that created the call, with the
room in the **`#room=` fragment**. Browsers never send a fragment to a server, so the room id
never appears in a URL log — not the page's, not the signalling server's (which addresses rooms
by a SHA-256 of the id). The link opens everywhere, previews in messengers, and keeps *your*
origin in charge of the product.

- `call.inviteLink()` — the link for the current room (`null` before one exists).
- `room: 'auto'` (default) picks up `#room=` from the page's own URL, so a recipient who opens the
  link lands in the room; `updateUrl` writes it on join so a reload rejoins. It is read when the
  call is mounted: changing only the `#room=` fragment of a page with a live call does not re-join;
  reload or navigate with a changed query.
- `invite.base` sets the link's base when the page that mounts the widget is not the page a
  recipient should open (a modal, a route with private query parameters); `invite.updateUrl`
  controls the `#room=` write-back.
- `parseInviteLink(linkOrLocation) → room | null` is public so an SPA router can read the room
  and route to the call screen **without** mounting a call first.

Room ids are ≥ 96 random bits (generated ones: 128), base64url. Anyone with the link can join
until the room is full; there are no private rooms on the hosted service — bring your own
adapter for that (below).

---

## Self-hosting signalling and TURN

The hosted server (`DXR_SIGNAL_DEFAULT`, `wss://signal.displayxr.org`; the same server still
answers on its old host `wss://dxr-signal.displayxr.workers.dev`, and `dxrSignaling()` fails over
between the two by itself — [`signaling-domain.md`](signaling-domain.md)) is what the widget
uses with no `signaling` given. It relays offers/answers/ICE and mints short-lived TURN
credentials; it is fine for demos, prototypes and small sites. It has an **anonymous tier** (no
key: 20 joins/min and 5 open rooms per address, 2 h rooms, short TURN credentials) and a **keyed
tier** (`key: 'pk_…'`, issued by hand: 10× the limits, 8 h rooms, origin-bound) and an org-wide
monthly **relay budget** with a hard cap — the limits, the budget and what the server sees are in
[`signaling/README.md`](../signaling/README.md) and [`privacy-call.md`](privacy-call.md).
Self-hosting is first-class and always free:

```js
mountCall(el, { signaling: dxrSignaling('wss://signal.example.com') });
```
```html
<dxr-call signaling="wss://signal.example.com"></dxr-call>
```

[`signaling/README.md`](../signaling/README.md) has the protocol (`dxr-signal/1`, JSON over
WebSocket), a Cloudflare Worker + Durable Object reference server (`signaling/worker.mjs`,
`wrangler.toml`, one command to deploy, TURN credentials via `TURN_KEY_ID` /
`TURN_KEY_API_TOKEN` / `TURN_TTL`), and a zero-dependency Node server for local work
(`node signaling/dev-server.mjs` → `ws://localhost:8787`).

- **TURN.** About 10–20 % of networks cannot connect peer-to-peer and need a relay. Without TURN
  those calls show a participant as `unreachable`. Configure it on your server, or pass your own
  `iceServers` to the widget (they override the server's list).
- **Your own accounts / private rooms.** The `SignalingAdapter` seam is any object with
  `join(room, hooks) → Promise<SignalingSession>` (`call.d.ts`): a backend that mints join tokens,
  a push service, an existing WebSocket. The call only needs a way to exchange opaque blobs
  between peers.
- `getUserMedia` needs a secure context: `localhost` counts, a LAN IP over plain `http` does not.

---

## React recipe

There is no `@displayxr/inline3d-react` package on purpose: the element already carries every
capability, and a wrapper would be one more thing to version against React majors.

**React 19** sets properties and listens to custom events on custom elements natively:

```jsx
import '@displayxr/inline3d/call';   // registers <dxr-call>

export function Call({ room }) {
  return (
    <dxr-call
      room={room}
      accent="violet"
      ondxr-call:joined={(e) => console.log('joined', e.detail.room)}
      ondxr-call:error={(e) => toast(e.detail.message)}
    />
  );
}
```

**React 18** (and any framework with a ref): a small hook around `mountCall`. The ref target
must not be re-created by a re-render — keep it in a component that survives navigation
([rule 2](woven-canvas-rules.md#2-never-remount-a-woven-canvas-inside-a-screen)), and remember
Strict Mode mounts twice in development.

```jsx
import { useEffect, useRef, useState } from 'react';
import { mountCall } from '@displayxr/inline3d/call/full';

export function useCall(opts) {
  const ref = useRef(null);
  const [call, setCall] = useState(null);
  useEffect(() => {
    let handle, cancelled = false;
    mountCall(ref.current, opts).then((h) => {
      if (cancelled) { h.leave(); return; }
      handle = h; setCall(h);
    });
    return () => { cancelled = true; handle?.leave(); setCall(null); };
  }, []);                                   // mount once; options are read at mount
  return [ref, call];
}

export function Call() {
  const [ref, call] = useCall({ ui: 'tiles' });
  return (
    <>
      <div ref={ref} />
      <button onClick={() => call?.join()} disabled={!call}>Join</button>
    </>
  );
}
```

---

## Troubleshooting

Each row is what the widget emits (`error` / `warning` events, `handle.camera`,
`handle.mono3D.reason`), the cause, and the fix.

| Symptom | Code | Cause → fix |
|---|---|---|
| A tile says "Can't reach this participant" | `error` `unreachable` (`error.peer` = the tile) | That pair has had no connection for ~10 s: one side is on a network that needs a relay (TURN). Retries continue in the background and the plate clears on its own if it connects. Fix: TURN on your signalling server, or your own `iceServers`; on the hosted server, check its health endpoint's `turn` |
| "Camera busy" plate on your self view; `handle.camera === 'busy'` | `error` `camera-busy` | Every camera is held by another process. **On 3D laptops that is usually the eye tracker**, which owns the camera while tracking; the call joins audio-only. Fix: the "Retry camera" button / `call.retryCamera()` once it is free, or `camera: <deviceId>` for a different device. The DisplayXR Browser's built-in "3D Camera" device reads the pair *without* taking it from tracking, so prefer it where present (`camera: 'auto'` does) |
| "Starting camera…" on your self view; `handle.camera === 'pending'` after `addCall()` resolved | `warning` `camera-slow` (`mic-slow` for the microphone) | The browser has permission but the camera did not open within 10 s, for example on an overloaded computer. Joining works without it. It is added when it arrives (`camera` or `mic` event, `ready`). If the camera fails, an `error` says why; if the microphone fails, the `mic` event says `failed` |
| The call sends a hand tracker's (or another sensor's) IR picture as its camera | — (`diagnostics().local.skipped` lists left-out devices as `excluded`) | Before 1.48 the last-resort probe opened any video input, and a hand-tracking camera can be wide enough to look like a pair (seen on Windows). Fixed: sensor labels are never probed. A sensor with an unusual label: `cameraExclude: ['its label']` |
| No camera prompt, or denied | `error` `permission-denied` / `no-camera` | `permission-denied`: the prompt was refused, a policy forbids it, or the context is insecure (`http://` on a LAN IP). `no-camera`: no device. Fix: serve over `https://` or `localhost`; reset the site's camera permission in the browser's site settings (the lock icon in the address bar) and reload |
| Cannot reach the signalling server | `error` `signaling-unreachable` | The URL is wrong, the server is down, or a proxy blocks WebSockets. Check `signaling`; for self-hosted, that `wss://` (not `ws://`) is used from an `https://` page |
| Tiles went flat mid-call in the DisplayXR Browser, then came back | `error` `session-ended` | The inline-3D session ended without the page closing it (a runtime service restart). The widget re-opens it and re-weaves the tiles by itself; media is not interrupted. Nothing to do unless it does not come back, in which case reload |
| 2D callers stay 2D **in my bundled build** | `warning` `lift-not-bundled` | The lift module could not be imported from the bundle. Fix: `import { mountCall } from '@displayxr/inline3d/call/full'`, or import `lift` yourself and pass `mono3D: lift` ([above](#callfull-vs-call--lift--which-import)) |
| 2D callers stay 2D in the DisplayXR Browser, no warning | `handle.mono3D.reason` = `no-webgpu` / `no-provider` | This display can't lift; expected. `mono3D.state` says `unavailable` |
| Everyone flat, even a stereo sender, in the DisplayXR Browser | — | Either the page is not on the inline-3D path (`inline3DAvailable()` is false: a cross-origin iframe, a system web view), or a [woven-canvas rule](woven-canvas-rules.md) is broken — most often an effect (`border-radius`, `opacity`, `filter`, `backdrop-filter`) on the mount element or one of its ancestors, or a second `createInline3D()` in the document. The browser's `withheld` log line says which |
| "This call is full" | `error` `room-full` | Four is the mesh limit (`maxPeers` can only lower it). More participants is RFC 0002 P3 (an SFU) |
| The join is refused: "too many joins" / "too many open rooms" | `error` `rate-limited` (`error.retryMs` = when the window reopens), `quota` | A limit of the hosted service's tier: anonymous = 20 joins/min and 5 concurrent rooms per address, keyed = 10×, per key ([`signaling/README.md` § Limits](../signaling/README.md#limits-rfc-0003-5b)). A reconnect retries after `retryMs` by itself. Fix: a publishable key (`key: 'pk_…'`), or self-host |
| The join is refused with "unknown or revoked key" / "not allowed from origin" | `error` `bad-key`, `origin-not-allowed` | The `key` is malformed, revoked or unknown to this server, or the page's origin is not on the key's list. Fix: check the key and its origins (`node tools/signal-keys.mjs show pk_…`); a self-hosted server without a `KEYS` namespace refuses every key — drop the `key` there |
| "Relay capacity for this month is used up" | `error` `turn-cap` | The hosted service's monthly TURN cap (RFC 0003 §5c): the call still joins and direct connections work, but nobody gets a relay until next month — a participant behind a strict NAT shows `unreachable`. Fix: your own `iceServers` (they override the server's), or self-host with your own TURN |
| "No relay (TURN) for this session" | `warning` `turn-shed` | Only this session got no TURN: an anonymous session while the relay budget is nearly spent, or too many credential requests from this address this hour. The call runs STUN-only. Fix: a publishable key keeps TURN |
| Everyone dropped at once after hours in a call | `error` `expired` | The room's lifetime on the hosted server is up (2 h anonymous, 8 h keyed). Media that was flowing is not touched, but no one new can join and reconnects stop. Start a new room |

---

## Privacy — what the server sees

The signalling server sees the SHA-256 of the room id (in the connect URL), the room id itself
(inside the `join` message, so it can check the hash; never logged), random peer ids, the SDP and
ICE candidates each peer sends (which contain the peers' IP addresses, codecs and DTLS
fingerprints), the connecting IP, `Origin`, `User-Agent` and the key if any; a TURN relay sees
IPs and byte counts. It **never sees audio or video**: media is DTLS-SRTP between the browsers,
and relayed media is still encrypted end to end. One honest caveat: DTLS keys are exchanged
through the signalling server, so a *malicious operator* of that server could man-in-the-middle a
call — the standard WebRTC trust model. Pages that need more than that self-host signalling
(above). Room state lives in memory and is dropped when a room empties; there is no database of
rooms. The full statement — retention, the salted rate-limit counters, per-key monthly
aggregates, the blocklist, abuse contact — is [`privacy-call.md`](privacy-call.md).

---

## Read next

- [`samples/call-embed/`](../samples/call-embed/) — the copy-this-snippet demo; [`samples/call/`](../samples/call/) — the explicit `addCall` form with test switches (synthetic stereo pair, local dev server); [`samples/camera/`](../samples/camera/) — the 3D selfie page.
- [`camera.md`](camera.md) — the camera primitive the call is built on: `openCamera`, the mirrored self view, `capturePhoto` / `record`.
- [`woven-canvas-rules.md`](woven-canvas-rules.md) — what a page hosting a woven tile must and must not do.
- [`authoring-inline-3d.md`](authoring-inline-3d.md) — the inline-3D model under the widget.
- [`signaling/README.md`](../signaling/README.md) — protocol, reference servers, TURN.
- [RFC 0003](rfcs/0003-call-developer-experience.md) — the full surface, the phases (C1–C5) and what is frozen when `/call` goes stable.
