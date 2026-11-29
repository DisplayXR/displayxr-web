// Type definitions for @displayxr/inline3d/player.
// PREVIEW tier — not covered by the 1.x semver promise. See docs/sdk-stability.md.
//
// v1 slice of docs/rfcs/0001-media-player.md. Narrower than the RFC's full plan — no `'tb'`/
// `'auto'` format, no sidecar/filename format detection, no `opts.group` playback policy, no
// `opts.fit`/letterboxing — see the report that shipped this file for the reasoning. Widening
// any of those later is additive (new optional fields), so this stays forward-compatible.

/** `'sbs'` side-by-side, `'tb'` top/bottom (left eye on top) — ./splat setVideo's names — or `'mono'`. */
export type PlayerFormat = 'sbs' | 'tb' | 'mono';

/** A source: a URL or Blob, or candidates best-first for {@link pickSource}. */
export type PlayerSource = string | Blob | Array<string | Blob | { src: string | Blob; type?: string }>;
export type PlayerControls = 'sdk' | 'none';

export interface PlayerOptions {
  /**
   * `'sbs'` (default) is a real stereo pair, woven via `wall.addVideo()` — every fallback
   * `addVideo` already has (including the browser-unsupported / off-screen-lazy one) applies for
   * free. `'mono'` is genuinely flat content: painted full-frame, never split into eyes, on a
   * small paint loop this module owns (NOT the same code path as an unsupported wall — see
   * js/inline3d-player.js's module doc comment).
   */
  format?: PlayerFormat;
  /** Painted before the first frame, and again on the video's `error` event. */
  poster?: string;
  autoplay?: boolean;
  /** Default true — required for autoplay in every browser that has one. */
  muted?: boolean;
  loop?: boolean;
  /** Default `'sdk'`. `'none'` leaves chrome to the page (handle + events + its own overlays). */
  controls?: PlayerControls;
  /**
   * Space/K play-pause, ←/→ seek ±5 s, J/L seek ±10 s, M mute. Bound to the canvas and its
   * transport, never `document`, so a page with several players drives only the focused one.
   * Default true.
   */
  keyboard?: boolean;
  /**
   * What `setSource()` does by default — the `./splat` vocabulary, the part a video can mean.
   * `'crossfade'` is opt-in HERE: it creates the mixer canvas that runs it (one extra full-frame
   * draw per painted frame), so a player that never asks keeps the byte-identical
   * `addVideo(canvas, video)` paint path and pays nothing. Default `'cut'`.
   *
   * The crossfade runs from the outgoing title's LAST FRAME to the incoming one (`./splat`'s
   * `outgoing: 'frozen'`) — not a blend of two decoding streams. On an SBS video that is not
   * the "tracking paused" look it is on a splat: the frame's disparity is baked in either way.
   * `./splat`'s other transitions (`flip`, `wavefront`, particles, sequences) move a photo's
   * gaussians and are refused by name.
   */
  transition?: PlayerTransition;
  /** The crossfade's length, ms. Default 600. */
  durationMs?: number;
  /** A `./splat` easing name, or `(x) => y` on [0, 1]. Default `'easeInOutSine'`. */
  easing?: PlayerEasing;
  /** LEGACY (the 1.10 spelling, kept as `./splat` keeps it): `> 0` = `transition: 'crossfade'` of this length. */
  fadeMs?: number;
  /**
   * Accent colour for the transport — a named preset (`'azure'` default, `'violet'`, `'magenta'`,
   * `'sunset'`, `'amber'`, `'lime'`, `'mint'`, `'ice'`) or any CSS colour. Written to the
   * `--dxr-accent` custom property on the host, so it re-skins the scrub fill, the knob, the play
   * orb, the focus rings and the spinner in one value.
   */
  accent?: PlayerAccent | (string & {});
  /**
   * Show a small pill in the control row (`true` → "3D", or your own short string). Opt-in and
   * page-driven on purpose: the module will NOT infer it from `wall.supported`, because a
   * supported wall whose tile is scrolled out of view — or whose panel is in a 2D mode — is not
   * showing 3D at that moment, and a badge that says otherwise is worse than no badge.
   */
  badge3d?: boolean | string;
  /**
   * The transport's look: `'classic'` (default) — a full-width bottom band; `'dock'` — a floating
   * rounded dock with lit round buttons and an accent orb for play.
   * `'bars'` — one row inside the bottom black bar: back / play / elapsed / scrub / remaining.
   * `'call'` — the name and a timer bar on top, the controls at the bottom, and a 2.39:1 `band`
   * by default. With a `band`, every skin puts its controls INSIDE the black bars when the bottom
   * bar is tall enough, and nothing sits over the picture. Same controls, CSS only. Both
   * keep every glow inside the overlay's own box (a shadow outside it would be woven).
   */
  skin?: 'classic' | 'dock' | 'bars' | 'call';
  /**
   * How an eye image meets a tile of a different aspect — the same names and meaning as `./splat`
   * `setVideo`'s `fit`. `'contain'`: the whole eye image, transparent bars where the aspects
   * differ (the page shows through). `'cover'`: the tile is full and the overflow is cut. Unset:
   * stretched to the tile (the 1.x behaviour). On the woven path it costs one extra draw per frame.
   */
  fit?: 'contain' | 'cover';
  /**
   * A letterbox "band" slot: the picture is fitted into a centred band of this aspect inside the
   * tile (e.g. `2.39` or `'2.39:1'` for a scope band in a 16:9 tile); the rest stays clear.
   * Implies `fit: 'contain'` unless `fit` says otherwise.
   */
  band?: number | string | null;
  /**
   * What the poster image is: `'mono'` (one image for both eyes, the default), or a stereo still
   * laid out like the video (`'sbs'` / `'tb'`), painted eye by eye so it is 3D before the first frame.
   */
  posterFormat?: 'mono' | 'sbs' | 'tb';
  /**
   * A playlist. With `titles` and no `src`, the first title loads. Entries may be bare sources.
   * Drive it with `play(id)`, `next()`, `back()`; `'titlechange'` fires on each switch.
   */
  titles?: ReadonlyArray<PlayerSource | { id?: string; src: PlayerSource; title?: string; poster?: string }>;
  /** `next()` past the last title wraps to the first (and `back()` from the first to the last). Default false. */
  loopList?: boolean;
  /** A title that ends moves on to the next one and plays it. Default false. */
  autoAdvance?: boolean;
  /**
   * Players sharing a group decode one at a time: starting one pauses every other player in the
   * group. For a shelf of previews that each play muted and looped. Any string; unset = no group.
   */
  group?: string;
  /** Transport scale — `'s'` (0.84×), `'m'` (default), `'l'` (1.28×). Icons, fonts and hit targets scale together. */
  size?: 's' | 'm' | 'l';
  /** A now-playing line over the top of the tile, fading with the transport. `setSource(src, { title })` changes it. */
  title?: string;
  /** −10 s / +10 s buttons beside play. Default true (hidden on tiles narrower than 420 px). J / L work either way. */
  skipButtons?: boolean;
  /**
   * A fullscreen button (and the F key). The canvas's CONTAINER goes fullscreen, so the transport
   * comes with it and the tile letterboxes on black. Default true; absent where the browser has no
   * Fullscreen API.
   */
  fullscreen?: boolean;
  /**
   * Cover the canvas with black across a fullscreen change until `handle.rewoven()` settles
   * (woven-canvas rule 11). Default false: on the Leia panel fullscreen showed no raw side-by-side
   * pair without it, and the cover costs ~1.2 s with no picture.
   */
  fullscreenCover?: boolean;
  /** Default: `'anonymous'` iff `src` is a cross-origin URL; unset (browser default) otherwise. */
  crossOrigin?: 'anonymous' | 'use-credentials';
  /** Per-eye buffer resolution in px. `'sbs'` + supported wall only — see {@link TileOptions}. */
  width?: number;
  height?: number;
  /** `'sbs'` + supported wall only. */
  cornerRadius?: number;
  feather?: number;
  /** Element whose visibility gates the lazy create/close lifecycle (`'sbs'` path only). */
  observe?: Element;
  /**
   * PREVIEW. What the frame IS: `'flat'` (default — a picture, everything above applies), or a
   * spherical VR source each eye of which is that eye's picture of the sphere: `'equirect180'`
   * (VR180), `'equirect360'` (VR360), `'fisheye'` (equidistant, {@link fisheyeFovDeg}). `'auto'`
   * reads DeoVR's file-name flags (`_180`, `_360`, `_fisheye`, `_fisheye190`, `_mkx200`,
   * `_mkx220`, `_vrca220`, `_rf52`; stereo `_LR`/`_3dh`/`_SBS`, `_TB`/`_3dv`/`_OverUnder`) and
   * plays a name with no projection flag flat. Each eye samples its own half through a window the
   * viewer steers (drag to look, wheel to zoom, R to re-centre); the pair stays rectified (an
   * off-axis pan for stereo 180 / fisheye, a cylindrical window for stereo 360). With a
   * projection, an unset `format` comes from the file name, then the frame's aspect. `fit`, `band`
   * and `posterFormat` do not apply to the projected picture. Needs WebGL; a cross-origin source
   * needs CORS. The player's kind (VR or flat) is fixed at construction. See {@link PlayerComfort}.
   */
  projection?: PlayerProjection;
  /** A `'fisheye'` source's field of view, degrees (default 180, or the file-name flag's). */
  fisheyeFovDeg?: number;
  /**
   * PREVIEW. How a VR source's depth is fitted to the display's comfort budget (0.14 % of the
   * panel width in front of the glass, 0.42 % behind), from a measurement of what the eyes are
   * shown. Default `'fit'`.
   */
  comfort?: PlayerComfort;
  /** PREVIEW. The initial VR view. `fovDeg` 0 / unset = life-size (the window's real angular width). */
  view?: { yawDeg?: number; pitchDeg?: number; fovDeg?: number };
}

/** PREVIEW. {@link PlayerOptions.projection}. */
export type PlayerProjection = 'flat' | 'equirect180' | 'equirect360' | 'fisheye' | 'auto';

/**
 * PREVIEW. A parallel-camera VR video has zero disparity at infinity and everything nearer in
 * front; shown life-size, its disparity is the full eye-separation scale, many times the budget.
 * - `'fit'`: shift the eyes' windows (HIT) to split the budget in proportion, and widen the window
 *   (zoom out: never narrower than the viewer asked, at most 120°) as far as the measured range
 *   needs. When even 120° is not enough, the near end sits at the front limit and the far end is
 *   over the behind budget — `handle.vr.state().comfort.fits` is then false.
 * - `'hit'`: the shift only, at the asked FOV (life-size by default).
 * - `'off'`: the source's own disparity (infinity on the glass, everything in front).
 */
export type PlayerComfort = 'fit' | 'hit' | 'off';

/** PREVIEW. What `handle.vr.state()` reports. */
export interface PlayerVrState {
  readonly projection: 'equirect180' | 'equirect360' | 'fisheye';
  readonly label: string;
  readonly fisheyeFovDeg: number;
  readonly layout: 'sbs' | 'tb' | 'mono';
  readonly model: 'plane' | 'cylinder' | 'free';
  readonly stereo: boolean;
  /** True when the projected pair is woven (a supported wall and a stereo source). */
  readonly woven: boolean;
  /** The applied per-eye window shift, fraction of the eye width (+ moves the left eye's picture right). */
  readonly shiftFrac: number;
  readonly effectiveFovDeg: number;
  readonly view: { yawDeg: number; pitchDeg: number; fovDeg: number };
  readonly sourceSize: [number, number];
  /** The last comfort fit; null before the first measurement. */
  readonly comfort: {
    mode: PlayerComfort;
    measured: boolean;
    /** Predicted displayed disparity of the near / far ends, % of the panel width (+ in front). */
    nearPct?: number;
    farPct?: number;
    fits?: boolean;
    fovDeg?: number;
    shiftFrac?: number;
    blocks?: number;
  } | null;
}

/** PREVIEW. `handle.vr` for a player with a projection (null for a flat one). */
export interface PlayerVr {
  state(): PlayerVrState;
  getView(): { yawDeg: number; pitchDeg: number; fovDeg: number; effectiveFovDeg: number; requestedFovDeg: number };
  setView(v: { yawDeg?: number; pitchDeg?: number; fovDeg?: number }): void;
  /** Back to the initial view (the R key). */
  recenter(): void;
  setComfort(mode: PlayerComfort): void;
}

export type PlayerEvent = 'play' | 'pause' | 'ended' | 'timeupdate' | 'ready' | 'error' | 'titlechange' | 'detached';

/** One playlist entry (RFC 0001 Addendum A4). */
export interface PlayerTitle {
  /** Stable id for `play(id)`; defaults to the entry's index as a string. */
  readonly id: string;
  readonly src: PlayerSource;
  /** Shown in the title line while this title plays. */
  readonly title?: string;
  readonly poster?: string;
}

/** What {@link addPlayer} returns. Deliberately the `<video>` element's own vocabulary. */
export interface PlayerHandle {
  /** The hidden `<video>` this handle owns — escape hatch for anything not covered above. */
  readonly video: HTMLVideoElement;

  /**
   * Resolves once, when it is safe to reveal this player's canvas — the same signal as
   * `TileHandle.firstWoven` (woven-canvas rule 5), taken from the woven `addVideo` window the
   * player is built on. Release a page cover over the player on THIS, never on `'ready'`,
   * `loadeddata` or the first decoded frame: those fire before the browser has joined the layer,
   * so the raw side-by-side pair can show for up to a hold (~1.2 s). A `'mono'` title or a wall
   * without a session settles at once with `{ woven: false, reason: 'unsupported' }`: the canvas
   * is painted flat and there is nothing to wait for. Settles once and never rejects.
   */
  readonly firstWoven: Promise<import('./index.js').FirstWovenResult>;
  /** `TileHandle.rewoven()` of the underlying window: settle after a resize / fullscreen change. */
  rewoven(): Promise<import('./index.js').FirstWovenResult>;

  /** Resume; or, with an id (or an index into `titles`), switch to that title and play it. */
  play(id?: string | number): Promise<void>;
  pause(): void;
  /** Play if paused or ended, else pause. */
  toggle(): Promise<void>;
  /** The playlist, read-only. */
  readonly titles: ReadonlyArray<PlayerTitle>;
  /** The title playing now, or null (no playlist, or a source that is not one of its titles). */
  readonly current: PlayerTitle | null;
  /** Replace the playlist; the current title stays current if the new list has its id. */
  setTitles(list: PlayerOptions['titles']): void;
  /** The next title, playing. At the end: nothing, unless `loopList`. */
  next(): Promise<void>;
  /** A remote's "previous": restart if more than 3 s in, else the previous title. */
  back(): Promise<void>;
  /** Clamped to `[0, duration]` (or `[0, t]` before `duration` is known). */
  seek(t: number): void;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  volume: number;
  muted: boolean;

  /**
   * Swap the source in place (and its poster, if given). Each field of `opts` overrides the
   * player's own for this one swap — `{ durationMs: 1200 }` lengthens its crossfade,
   * `{ transition: 'cut' }` skips it. A crossfade cannot be switched ON here for a player built
   * with `transition: 'cut'`: the mixer would have to become the woven window's paint source
   * mid-flight, which rebuilds the weave layer (the blink a crossfade removes). That swap is a
   * cut, and a console warning says so once.
   *
   * With a cut the old frame holds until the new source reaches `readyState >= 2`. Throws, and
   * changes nothing, on an unknown transition or easing.
   */
  setSource(src: PlayerSource, opts?: PlayerSourceOptions): void;

  /**
   * Re-skin the SDK transport live — any of `accent` (a CSS colour; `''` = the default), `size`,
   * `skin`. Invalid values warn and are ignored; a no-op with `controls: 'none'`.
   */
  setAppearance(a: { accent?: PlayerAccent | (string & {}); size?: 's' | 'm' | 'l'; skin?: 'classic' | 'dock' | 'bars' | 'call' }): void;

  /** Mark a 2D element painted over this window so the weave leaves it crisp — `'sbs'` + a
   * supported wall only; a no-op everywhere else (there is no weave to protect it from). */
  exclude(el: Element): void;
  unexclude(el: Element): void;

  /** Stop the paint loop / weave window, tear down the transport, release the `<video>`. */
  remove(): void;

  /** PREVIEW. The VR view and comfort fit; null for a flat player. */
  readonly vr: PlayerVr | null;

  /** Returns an unsubscribe function, like {@link Inline3D.on}. */
  on(event: PlayerEvent, fn: (payload?: unknown) => void): () => void;
  off(event: PlayerEvent, fn: (payload?: unknown) => void): void;
}

/**
 * Load a media title into an inline-3D window with real transport, in one call. Safe with a
 * `null`/unsupported `wall` — it renders flat 2D instead, so pages need no branch.
 * @param wall  the manager from `createInline3D()`, or null/unsupported.
 * @param canvas  a 2D canvas ALREADY inside a container element — `controls:'sdk'` attaches the
 *        transport as a sibling of the canvas, inside `canvas.parentElement`.
 * @param src  the video URL, or a Blob/File (an object URL is created for you).
 */
export function addPlayer(
  wall: object | null | undefined,
  canvas: HTMLCanvasElement,
  /** `null` with `opts.titles` loads the first title. */
  src: PlayerSource | null,
  opts?: PlayerOptions,
): PlayerHandle;

/** {@link attachPlayer}'s options: the player's, plus where its controls go. */
export interface AttachPlayerOptions extends PlayerOptions {
  /** Where the SDK controls go. Default: the handle's canvas's parent element. */
  chromeContainer?: Element;
}

/** `'detached'`'s payload: something else took (`'superseded'`) or emptied (`'released'`) the slot. */
export interface PlayerDetachedEvent {
  reason: 'superseded' | 'released';
}

/** What {@link attachPlayer} returns: a {@link PlayerHandle} that can give its slot back. */
export interface AttachedPlayerHandle extends PlayerHandle {
  /**
   * Give the slot back: `setVideo(null)`, so the splat, pose, lens and declared rig are exactly as
   * they were, then tear down the controls and release the elements. Resolves once restored. Leave
   * a Watch screen with `await player.detach()` before the handle's own `setSource`.
   */
  detach(): Promise<void>;
}

/**
 * PREVIEW. Surface mode (RFC 0001 Addendum A): the same transport, playlist and events as
 * {@link addPlayer}, drawn through an EXISTING `addSplat(…, { engine: 'playcanvas' })` handle's
 * `setVideo` — no canvas, layer or session of its own. The scene stays on screen until the first
 * frame (it is the poster); a source swap lands at the next title's first frame, as a cut or, with
 * `transition: 'crossfade'`, `./splat` setVideo's GPU crossfade. Differences from `addPlayer`:
 * `fullscreen` defaults to false; `band` goes to setVideo's letterbox slot; `poster`, `posterFormat` and the tile options are ignored
 * (warns once). If another `setVideo` takes the slot, the player stops and emits `'detached'`
 * ({@link PlayerDetachedEvent}); it never fights for it.
 */
export function attachPlayer(
  splat: { setVideo: (...args: any[]) => Promise<unknown>; canvas?: HTMLCanvasElement; videoElement?: HTMLVideoElement | null },
  /** `null` with `opts.titles` loads the first title. */
  src: PlayerSource | null,
  opts?: AttachPlayerOptions,
): AttachedPlayerHandle;

/** The `setSource()` transitions a video can mean. */
export type PlayerTransition = 'cut' | 'crossfade';

/** `./splat`'s easing names (the same curves), or a function on [0, 1]. */
export type PlayerEasing =
  | 'linear'
  | 'easeInQuad'
  | 'easeOutQuad'
  | 'easeInOutQuad'
  | 'easeInCubic'
  | 'easeOutCubic'
  | 'easeInOutCubic'
  | 'easeInOutSine'
  | ((x: number) => number);

/** Per-call {@link PlayerHandle.setSource} options; each overrides the player's own. */
export interface PlayerSourceOptions {
  poster?: string;
  /** Replace the now-playing line ('' clears it). */
  title?: string;
  transition?: PlayerTransition;
  durationMs?: number;
  easing?: PlayerEasing;
  /** Only `'frozen'` — the player dissolves from the outgoing title's last frame. */
  outgoing?: 'frozen';
  /** LEGACY: `> 0` = a crossfade of this length, `0` = a cut. `durationMs` wins when both are given. */
  fadeMs?: number;
}

/** The resolved form `resolveTransition()` returns. */
export interface ResolvedPlayerTransition {
  type: PlayerTransition;
  /** 0 for a cut. */
  durationMs: number;
  easing: PlayerEasing;
  ease: (x: number) => number;
}

/** The named accent presets `accent` accepts (any CSS colour works too). */
export type PlayerAccent = 'azure' | 'violet' | 'magenta' | 'sunset' | 'amber' | 'lime' | 'mint' | 'ice';

/**
 * Pick the first source this browser can play from candidates listed best first; each is a URL, or
 * `{ src, type }` with a FULL `canPlayType` string (`'video/webm; codecs="vp9, opus"'`). Only
 * DisplayXR Browser 1.0.6+ plays H.264/AAC (via the OS decoders), and a codec-less `'video/mp4'`
 * still answers 'maybe' — so list a VP9 WebM first when you have one.
 */
export function pickSource(candidates: PlayerSource, canPlayType?: (type: string) => string): string | Blob | undefined;

/** Internal-but-exported: the player's woven signals from its inner `addVideo` handle (tests). */
export declare function playerWovenSignals(innerHandle: { firstWoven?: Promise<import('./index.js').FirstWovenResult>; rewoven?: () => Promise<import('./index.js').FirstWovenResult> } | null): {
  firstWoven: Promise<import('./index.js').FirstWovenResult>;
  rewoven: () => Promise<import('./index.js').FirstWovenResult>;
};

// ── VR projection and DeoVR (PREVIEW) ───────────────────────────────────────────────────────────

/** DeoVR file-name flags: projection (null = none named), lens FOV, packing (null = none named). */
export function parseVrFilename(name: string): {
  projection: 'equirect180' | 'equirect360' | 'fisheye' | null;
  fisheyeFovDeg: number;
  layout: 'sbs' | 'tb' | null;
  tokens: string[];
  camera: string | null;
};

/** The packing a VR frame's aspect implies (180: SBS 2:1, mono 1:1, TB 1:2; 360: SBS 4:1, mono 2:1, TB 1:1). */
export function packingFromAspect(projection: string, frameAspect: number): 'sbs' | 'tb' | 'mono';

/** The comfort budget, fractions of the whole panel's width (in front of / behind the glass). */
export const COMFORT_FRONT: number;
export const COMFORT_BEHIND: number;

/**
 * The comfort fit as a pure function (see {@link PlayerComfort}): disparities are fractions of the
 * window's width at shift 0 (+ = in front), measured at `hfovDeg`; `windowFrac` = window / panel width.
 */
export function fitComfort(p: {
  near: number;
  far: number;
  hfovDeg: number;
  requestedFovDeg?: number;
  windowFrac: number;
  mode?: PlayerComfort;
  front?: number;
  behind?: number;
  fovMaxDeg?: number;
  fovMinDeg?: number;
}): { shiftFrac: number; fovDeg: number; nearPct: number; farPct: number; fits: boolean; mode: string };

/** A parsed DeoVR library. */
export interface DeoVRLibrary {
  kind: 'library';
  scenes: Array<{ name: string; items: Array<{ title: string; duration: number | null; thumbnail: string | null; url: string }> }>;
}

/** A parsed DeoVR video. */
export interface DeoVRVideo {
  kind: 'video';
  id: unknown;
  title: string;
  duration: number | null;
  is3d: boolean;
  screenType: string;
  stereoMode: string | null;
  projection: 'flat' | 'equirect180' | 'equirect360' | 'fisheye';
  fisheyeFovDeg: number;
  format: 'sbs' | 'tb' | 'mono';
  poster: string | null;
  chapters: Array<{ t: number; name: string }>;
  sources: Array<{ encoding: string; resolution: number; url: string; type: string | null }>;
  /** An image or HLS path, when the document has one (neither is played; see `unsupported`). */
  path: string | null;
  /** What this player does not handle in the document, in words. */
  unsupported: string[];
}

/** Parse a DeoVR document (object or JSON text); relative URLs resolve against `baseUrl`. Throws on neither shape. */
export function parseDeoVR(json: unknown, opts?: { baseUrl?: string }): DeoVRLibrary | DeoVRVideo;

/** DeoVR screenType / stereoMode / is3d → projection, lens FOV and packing. */
export function deovrProjection(screenType: string | undefined, stereoMode: string | undefined, is3d: boolean | undefined): {
  projection: DeoVRVideo['projection'];
  fisheyeFovDeg: number;
  format: DeoVRVideo['format'];
  unsupported: string[];
};

/** The smallest source at or above `targetLines` (else the largest), among playable ones. */
export function pickDeoVRSource(video: DeoVRVideo, opts?: { targetLines?: number; maxLines?: number; canPlayType?: (type: string) => string }): DeoVRVideo['sources'][number] | null;

/** A parsed video → `addPlayer(wall, canvas, src, options)` arguments, the source picked for the display. */
export function deovrToPlayer(video: DeoVRVideo, opts?: { pixelHeight?: number; maxLines?: number; canPlayType?: (type: string) => string }): {
  src: string | null;
  options: PlayerOptions;
  chapters: DeoVRVideo['chapters'];
  unsupported: string[];
  source: DeoVRVideo['sources'][number] | null;
};

/** Fetch and parse a DeoVR document (`deovr://https://…` or a JSON URL). */
export function loadDeoVR(url: string, opts?: { fetch?: typeof fetch }): Promise<DeoVRLibrary | DeoVRVideo>;

/** `deovr://https://…` → `https://…`. */
export function resolveDeoVRUrl(s: string): string;

/** A `deovr://` link or a `.json` URL. */
export function looksLikeDeoVR(s: string): boolean;
