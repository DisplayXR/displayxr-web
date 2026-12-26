// Type definitions for @displayxr/inline3d/viewer.
// EXPERIMENTAL — not covered by the 1.x semver promise. See docs/sdk-stability.md.

import type { ViewerEaseOption } from './index.js';

/** Model-space bounds of the subject a viewer frames on. */
export interface SubjectBounds {
  /** The turn pivot, and the point on the glass unless `screenPlaneZ` is given. */
  center: number[];
  /** The size the fit scales to the tile. */
  extent: number[];
  /**
   * Model-space z placed on the zero-disparity plane (+z toward the viewer), when it is not
   * `center[2]`. `addModel`'s robust framing sets it to the plane at rest
   * (yaw 0, pitch 0) and moves it as the model turns.
   */
  screenPlaneZ?: number;
  /**
   * `addModel` robust framing only: the surface points the plane is read from as the model turns.
   * Not enumerable, so a copy or a JSON save of the frame leaves it out and keeps `screenPlaneZ` fixed.
   */
  readonly glassPoints?: ArrayLike<number>;
  /** `[back, front]` model-space z the `depth: 'auto'` option measures, when not the fit box. */
  depthRange?: number[];
  /** `addModel` robust framing only: the bounding box it started from (`framing: 'box'`'s frame). */
  box?: { center: number[]; extent: number[] };
}

/** `fitTo`'s optional third argument. Omit it for the classic fit (centre on the glass). */
export interface FitToOptions {
  /**
   * Model-space z to put on the zero-disparity plane. The subject still turns about `center`; the
   * slide is in display space and scales with fit × zoom, so this depth stays on the glass under
   * zoom. Survives `resetPose` (it is framing, not pose); a later `fitTo` without it drops it.
   */
  screenPlaneZ?: number;
  /**
   * Points spread over the subject's surface by area (xyz triplets, model space). The
   * zero-disparity plane then follows the turn: a third of the subject's depth in front of it, two
   * thirds behind, at every angle. Overrides `screenPlaneZ`. A few thousand points are plenty.
   */
  glassPoints?: ArrayLike<number>;
  /** `[back, front]` model-space z for the `depth: 'auto'` measure. Unset: the fit box. */
  depthRange?: number[];
}

export interface SceneViewerOptions {
  /** Metres of world the tile's HEIGHT spans. Pass the same value to addScene. */
  virtualDisplayHeight?: number;
  /**
   * How `fitTo` sizes the subject. `contain` caps BOTH width and height at `margin` of the tile.
   * `height` pins height to `margin` and only guards against running off the sides, giving a
   * consistent apparent size across a catalogue.
   */
  fit?: 'contain' | 'height' | 'cover' | 'none';
  /** Fraction of the tile the subject may occupy (default 0.8). */
  margin?: number;
  /** Backstop on total subject depth, in display heights (default 4.0). Rarely binds. */
  depthLimit?: number;
  /**
   * Fit the horizontal against the box's DIAGONAL (width and depth) rather than width alone,
   * so a long subject still fits once the turntable turns it (default true).
   */
  fitSweep?: boolean;
  /** Drag to spin, wheel/pinch to zoom (default true). */
  orbit?: boolean;
  /** Degrees/second of turntable once idle. Ignored under prefers-reduced-motion. */
  idleSpin?: number;
  /**
   * Per-eye buffer scale; 0.5–0.7 is usually free after the interlace (default 1). Clamped to the device's GL limits: the whole store (2 × eye wide in 3D) is kept within
   * min(MAX_TEXTURE_SIZE, MAX_RENDERBUFFER_SIZE, MAX_VIEWPORT_DIMS), both axes shrunk by one factor,
   * with a one-time console warning. `effectiveRenderScale` reports the value in force.
   */
  renderScale?: number;
  /** Edge fade in buffer px (needs EdgeFeather from ./three). */
  feather?: number;
  /** Pitch clamp in degrees (default [-60, 60]). */
  pitchLimit?: number[];
  /**
   * The tracking ease (default on): when a viewer is acquired or lost and the views jump (the
   * runtime's nominal viewer <-> the tracked eyes) the eye cameras glide from where they were
   * drawn to the new views instead of snapping in one frame. Unset: the session's
   * `createInline3D({ viewerEase })`, else on. `false` restores the snap.
   */
  viewerEase?: ViewerEaseOption;
  /**
   * OPT-IN eye clear: `[r, g, b, a]` in 0..1 (alpha defaults to 1) or a CSS colour string (`#hex`,
   * `rgb()`/`rgba()`, `transparent`, or any colour the browser parses). Unset: the transparent
   * clear, exactly as before. An OPAQUE clear is recommended: where the weave reads an alpha-0
   * pixel it can show stale or black pixels (web#198). Make the page colour behind the canvas
   * match, so the 2D fallback and any feathered edge look the same. Unreadable → one warning,
   * the default clear stays.
   */
  clearColor?: [number, number, number] | [number, number, number, number] | string;
}

export interface OrbitPose {
  /** Degrees about Y. */
  yaw?: number;
  /** Degrees about X, clamped to `pitchLimit`. */
  pitch?: number;
  /** Multiplier on the fit scale. */
  zoom?: number;
  /**
   * Degrees about the VIEW axis (counter-clockwise as the viewer sees it), applied outside yaw and
   * pitch. Written only by the two-hand gesture (`@displayxr/inline3d/hands`) or an explicit call;
   * 0 for every page that never touches it. Both viewers (three.js and PlayCanvas) carry it.
   */
  roll?: number;
  /** Display metres along the depth axis, `+` toward the viewer (out of the glass). */
  depthOffset?: number;
}

/**
 * Where the subject sits in DISPLAY METRES under the pose currently being drawn — an
 * axis-aligned box enclosing the oriented subject.
 *
 * Display space puts the viewer at `+z` and the glass at `z = 0`, so `front` is the larger z:
 * a positive `front` means the subject pops OUT of the glass, a negative `back` means depth
 * behind it.
 */
export interface SubjectPlacement {
  /** Box centre. x and y are always 0 — the fit centres the subject on the tile. */
  center: { x: number; y: number; z: number };
  /** Full box size (not half-extents). */
  extent: { x: number; y: number; z: number };
  /** z of the surface nearest the viewer. `> 0` = in front of the glass. */
  front: number;
  /** z of the surface furthest from the viewer. `< 0` = behind the glass. */
  back: number;
  /** Model units → display metres currently in force (fit scale × zoom). */
  scale: number;
}

/**
 * Robust model-space bounds from a flat [x,y,z,…] array. The cheap path; prefer bounds computed
 * at conversion time where you have them.
 *
 * Percentiles REJECT outliers, they do not measure extent: `lo`/`hi` bound a rejection window
 * `expand` core-extents wide, and the returned extent is the true min/max inside it. Returning
 * the trimmed box itself under-reports a dense subject by 10-15% — a uniform cube measures 0.899
 * of its real size — which a fit then turns into a subject overflowing its tile. `expand: 0`
 * restores the old percentile-only box.
 */
export function boundsFromPositions(
  xyz: ArrayLike<number>,
  opts?: { lo?: number; hi?: number; expand?: number },
): SubjectBounds | null;

/** A single framed object in an inline-3D window: SBS loop, framing, orbit, mono fallback. */
export declare class SceneViewer {
  constructor(THREE: object, canvas: HTMLCanvasElement, opts?: SceneViewerOptions);

  readonly canvas: HTMLCanvasElement;
  /** Put your three.js object in here. */
  readonly content: object;
  readonly scene: object;
  readonly renderer: object;
  readonly monoCamera: object;
  /** True while the side-by-side backing store is in use. */
  readonly is3D: boolean;
  /** The requested per-eye buffer scale (the `renderScale` option). */
  renderScale: number;
  /**
   * The per-eye buffer scale in force: `renderScale` times the device-limit clamp the last resize
   * applied (1 where the store fits the device's MAX_TEXTURE_SIZE & co.).
   */
  readonly effectiveRenderScale: number;

  /** The `clearColor` option, parsed (`[r,g,b,a]`), or null = the transparent clear. */
  readonly clearColor: number[] | null;
  /**
   * Centre the subject on the zero-disparity plane and scale it to the tile. With
   * `opts.screenPlaneZ`, that depth goes on the glass instead and `center` stays the turn pivot.
   * The two-argument call is unchanged.
   */
  fitTo(
    center: number[] | { x: number; y: number; z: number },
    extent: number[] | { x: number; y: number; z: number },
    opts?: FitToOptions,
  ): void;

  /** Snap the pose. Writes the eased value and its target together. */
  setPose(pose?: OrbitPose): void;
  /**
   * Move the pose by a delta, EASED — what an input device does. Degrees to add, `zoom` a ratio
   * to multiply (pitch clamped, zoom bounded). Counts as interaction for the idle turntable, like
   * a pointer drag. `@displayxr/inline3d/hands` drives the viewer through this.
   */
  nudgePose(delta?: { yaw?: number; pitch?: number; zoom?: number; roll?: number }): void;
  /**
   * Point the viewer at something: the orbit centre, the pivot plane and (on a camera rig) the
   * convergence distance are ONE point, and this is it. `recentre: true` (a display rig) brings
   * that point to the middle of the tile; `recentre: false` (a camera rig) leaves the capture
   * where it was placed and moves only the rotation centre. Eased 0.18/frame unless `snap`.
   */
  setFocus(
    point: { x: number; y: number; z: number } | number[] | null,
    opts?: { snap?: boolean; recentre?: boolean },
  ): SceneViewer;
  /** Where the viewer is pointed, in content space. */
  getFocus(opts?: { target?: boolean }): { x: number; y: number; z: number };
  /** Called after every focus ease step, with the live focus. */
  onFocusChange: ((focus: { x: number; y: number; z: number }) => void) | null;
  /** Called at the end of every tick, after the transform is applied. */
  onTick: (() => void) | null;

  /**
   * The pose as it is right now. `target: true` reports what it is easing TOWARD, which differs
   * mid-orbit — a readout wants the default (eased), "save this view" wants the target.
   */
  getPose(opts?: { target?: boolean }): Required<OrbitPose>;

  /**
   * Where the subject is, in display metres, under the live pose. Safe and cheap to call every
   * frame; allocates one object and does no matrix work.
   *
   * Recompute per frame rather than caching: orbit swings the subject's depth into the
   * display's z, so a value measured at load is only correct at yaw 0.
   */
  getSubjectBounds(): SubjectPlacement;

  /**
   * Slide the subject along the depth axis, display metres, `+` toward the viewer. Survives
   * `fitTo`; cleared by `resetPose`.
   */
  depthOffset: number;

  /** Return to the framed default pose, depth slide included. */
  resetPose(): void;

  /**
   * Pass straight to `wall.addScene(canvas, viewer.onFrame, …)`. Pre-bound.
   *
   * Validates before it clears: a frame that cannot draw both eyes (a short view list from a
   * session falling back under load, a missing viewport) re-renders the last good frame from
   * cached matrices instead of clearing the canvas to black — the canvas is committed every
   * frame either way, so the tile never goes dark and never smears (web#12).
   */
  onFrame(views: readonly XRView[], layer: object): void;
  /**
   * The weave layer went away for good — pass to `addScene(canvas, viewer.onFrame,
   * { onLayerLost: viewer.onLayerLost })` so the tile goes flat instead of showing its last
   * side-by-side frame as squeezed 2D. Pre-bound; `./splat` and `./model` wire it for you.
   */
  onLayerLost(): void;

  /** Supply the ./three glue so the 3D path can build its eye camera. Returns `this`. */
  useEyeCamera(EyeCameraClass: unknown, EdgeFeatherClass?: unknown): this;

  /** Flat single-camera loop for browsers without inline-3D. */
  startMono(): void;
  stopMono(): void;

  dispose(): void;
}
