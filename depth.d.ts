// Type definitions for @displayxr/inline3d/depth — depth measurements (also re-exported by the
// root entry and, minus the warning helpers, by ./three).
//
// Measurements and pure helpers only: nothing here changes a pixel, clamps a rig or refuses a
// value (the opt-in `depth` option of ./model and ./splat is what applies comfortDepthFactor). The units are RELATIVE — disparity as % of the TILE's width, or depth in TILE HEIGHTS on
// a display rig — so they hold on any panel. Depth ranges measured on a panel are in
// docs/authoring-inline-3d.md, as reference points.

/** The eye separation every estimate assumes, metres (0.063). No browser surface reports a real one. */
import type { XRViewRigInit } from './index.js';

export const DEPTH_EYE_SEPARATION_M: number;
/** The viewer distance used when the display reports no nominal viewer, metres (0.6, a desktop panel). */
export const DEPTH_DEFAULT_VIEWER_M: number;

/** What a depth report measured against. */
export interface DepthReportBasis {
  rig: 'display';
  /** The tile's width / height. */
  aspect: number;
  /** Nominal viewer distance used, metres. */
  viewerM: number;
  /** The tile's physical height, metres, or null (then the small-depth formula, which ignores it). */
  heightM: number | null;
  /** The display rig's ipdFactor in force (disparity scales with it). */
  ipdFactor: number;
  eyeSeparationM: number;
}

/**
 * How deep a display-rig subject is. `frontH` / `backH` are MAGNITUDES in tile heights (0 when
 * nothing is on that side); `frontPct` / `backPct` the matching disparity magnitudes, % of the
 * tile width.
 */
export interface DepthReport {
  frontH: number;
  backH: number;
  frontPct: number;
  backPct: number;
  basis: DepthReportBasis;
}

/**
 * Disparity, % of the tile width, of a point `depthH` tile heights out of the glass on a DISPLAY
 * rig: physical depth `z = depthH · heightM`, disparity `e · z / (V − z)` (e = 0.063 m × ipdFactor,
 * V = `viewerM`) over the tile width `aspect · heightM`. Without `heightM` the small-depth limit
 * `100 · e · depthH / (aspect · V)`. SIGNED: `depthH > 0` (in front) gives a NEGATIVE disparity,
 * behind a positive one — as {@link cameraRigDisparityPct}. −Infinity at or past the viewer.
 */
export function disparityPct(o: {
  depthH: number;
  aspect: number;
  /** Default 0.6. */
  viewerM?: number;
  heightM?: number;
  /** Default 1. */
  ipdFactor?: number;
  /** Default 0.063. */
  eyeSeparationM?: number;
}): number;

/**
 * Disparity, % of the tile width, of a point `z` world units down a CAMERA rig's view axis:
 * `100 · b · (1/D − 1/z) / (2 · tan(verticalFov/2) · aspect)`, `b = 0.063 · ipdFactor ·
 * metersToVirtual`. `+` = behind the glass, `−` = in front. `convergence` 0 / unset (and no
 * `convergenceDiopters`) is infinity: everything is in front. NaN on bad input.
 */
export function cameraRigDisparityPct(o: {
  z: number;
  /** Zero-disparity distance, world units (0 = infinity). */
  convergence?: number;
  /** Or the descriptor's 1 / distance; wins over `convergence`. */
  convergenceDiopters?: number;
  ipdFactor?: number;
  metersToVirtual?: number;
  /** FULL vertical angle, RADIANS. */
  verticalFov: number;
  aspect: number;
}): number;

/**
 * A {@link DepthReport} from a display-rig subject box: `front` / `back` as
 * `SceneViewer.getSubjectBounds()` reports them (display space, +z toward the viewer, glass at 0),
 * in the units where one tile height is `virtualDisplayHeight`.
 */
export function depthBudgetFromBounds(o: {
  front: number;
  back: number;
  virtualDisplayHeight: number;
  aspect: number;
  viewerM?: number;
  heightM?: number;
  ipdFactor?: number;
}): DepthReport;

/**
 * A comfort zone (vergence–accommodation): `'shibata'` (Shibata et al. 2011, "The zone of
 * comfort", J. Vision — the default), `'percival'` (±1/3 D), or a number: a symmetric |ΔD| bound,
 * diopters (> 0).
 */
export type ComfortZoneName = 'shibata' | 'percival' | number;

/**
 * A comfort zone at one viewing distance: the largest comfortable vergence change in front of the
 * glass (`frontD`) and behind it (`behindD`), diopters, and the matching on-screen disparities in
 * mm (`e · V · ΔD`). `behindD` is Infinity when the zone's far limit is past optical infinity.
 */
export interface ComfortZoneReport {
  zone: ComfortZoneName;
  viewerM: number;
  frontD: number;
  behindD: number;
  frontMm: number;
  behindMm: number;
}

/**
 * The comfort zone for a viewer at `viewerM` (default 0.6 m). Shibata: near vergence limit
 * `Dv/1.035 + 0.626`, far `Dv/1.129 − 0.442` (Dv = 1/V), so 0.57 D in front / 0.63 D behind at
 * 0.6 m; Percival: ±1/3 D. NaN fields on bad input (a distance ≤ 0, an unknown zone).
 */
export function comfortZone(o?: { viewerM?: number; zone?: ComfortZoneName }): ComfortZoneReport;

/**
 * How much a DISPLAY rig's depth would have to shrink for a subject to sit inside a comfort zone:
 * the largest `k ≤ 1` such that its disparities × k (ipdFactor, parallaxFactor moved with it)
 * stay within {@link comfortZone}. ONLY EVER LOWERS DEPTH: 1 = it already fits, never above 1.
 *
 * Exact geometry at real proportions: the nearest point at `V − frontH · tileHeightM` from the
 * viewer, the farthest at `V + backH · tileHeightM`, each side's `|1/V − 1/z|` against the zone.
 * Use the NOMINAL viewer distance (what the display is built for), not a live head distance. The
 * same depth in tile heights asks more of a small, close screen — a tablet at 0.4 m carries more
 * vergence per tile height than a laptop at 0.6 m — which is why the answer depends on the panel.
 *
 * Returns 1 (no change) for missing or invalid input, and when the front reaches the viewer.
 */
export function comfortDepthFactor(o: {
  /** MAGNITUDE, tile heights in front of the glass. */
  frontH: number;
  /** MAGNITUDE, tile heights behind it. */
  backH: number;
  /** The tile's (canvas's) physical height, metres. */
  tileHeightM: number;
  /** NOMINAL viewer distance, metres. Default 0.6. */
  viewerM?: number;
  /** Default 'shibata'. */
  zone?: ComfortZoneName;
}): number;

/** What {@link backdropPlacement} returns. Tile heights unless named otherwise. */
export interface BackdropPlacement {
  /** Behind the glass, tile heights (a magnitude: place the plane at z = −depthH). */
  depthH: number;
  /** The same, metres on the physical display. */
  depthM: number;
  /** Plane size that overfills the tile from any eye within the head travel. */
  heightH: number;
  widthH: number;
  /** The rear comfort budget, tile heights; Infinity when the zone has no rear bound. */
  budgetH: number;
  /** depthH / budgetH: 0.4 by default, above 1 when the subject itself reaches past the budget. */
  budgetUsed: number;
  /** The plane's disparity, % of the tile width (positive: behind the glass). */
  disparityPct: number;
}

/**
 * Where to put a BACKDROP (a photo or a scene behind the subject) on a DISPLAY rig: a plane fixed
 * to the display, not turning with the orbit, behind the subject's farthest point at any turn and
 * zoom, at a share of the rear comfort budget, and big enough that no eye within `headTravelM` sees
 * its edge. A backdrop drawn ON the glass (a CSS image behind a transparent canvas) has zero
 * disparity and conflicts with any part of the subject behind the glass; see
 * docs/making-3d-look-right.md rule 10. A measurement, never a limit: a subject past the budget
 * gets a plane past it too, and `budgetUsed > 1` says so.
 *
 * Depth = `max(fraction · budget, backH + margin · budget)`. NaN fields on bad input.
 */
export function backdropPlacement(o: {
  /** MAGNITUDE, tile heights the subject reaches behind the glass at ANY turn and the largest zoom allowed. */
  backH: number;
  /** The tile's (canvas's) physical height, metres (`displayMetrics()`). */
  tileHeightM: number;
  /** The tile's width / height. Default 16/9. */
  aspect?: number;
  /** NOMINAL viewer distance, metres. Default 0.6. */
  viewerM?: number;
  /** Default 'shibata'. */
  zone?: ComfortZoneName;
  /** Share of the rear budget to sit at, at least. Default 0.4. */
  fraction?: number;
  /** Share of the rear budget kept between the subject and the plane. Default 0.05. */
  margin?: number;
  /** Sideways head motion the plane overfills for, metres. Default 0.2. */
  headTravelM?: number;
}): BackdropPlacement;

/**
 * The CAMERA-rig counterpart: the multiplier on the eye separation (ipdFactor) that puts the
 * scene's nearest (`zNear`) and farthest (`zFar`, may be Infinity) points at the edge of the
 * comfort zone. Measurement only; the page decides whether to apply it. Unlike the display-rig
 * factor it can EXCEED 1, because a camera rig's 1 (63 mm × metersToVirtual in scene units) is
 * only physical in metre-scale worlds — in large scene units it renders nearly flat.
 * The camera-rig depth rule sets `ipdFactor` to 0.8–1× of this for a bounded scene (docs/authoring-inline-3d.md § Aim for real depth).
 *
 * Disparity `f = b · (1/D − 1/z) / (2 · tan(verticalFov/2) · aspect)` of the tile width
 * (b = 0.063 · ipdFactor · metersToVirtual), on the glass `p = f · aspect · tileHeightM`, in
 * diopters `p / (0.063 · viewerM)`; the result is the smallest zone side / |ΔD| over the sides
 * with content. Convergence 0 / unset = infinity (everything in front). Infinity when nothing is
 * off the plane, NaN on bad input.
 */
export function cameraRigComfortFactor(o: {
  zNear: number;
  zFar: number;
  /** Zero-disparity distance, world units (0 = infinity). */
  convergence?: number;
  /** Or 1 / distance; wins over `convergence`. */
  convergenceDiopters?: number;
  /** FULL vertical angle, RADIANS. */
  verticalFov: number;
  aspect: number;
  tileHeightM: number;
  /** Default 0.6. */
  viewerM?: number;
  /** Default 'shibata'. */
  zone?: ComfortZoneName;
  /** Default 1. */
  ipdFactor?: number;
  /** Default 1. */
  metersToVirtual?: number;
}): number;

/** What {@link groundPlaneRig} reports. Disparities are on-glass, mm, signed (< 0 = in front). */
export interface GroundPlaneRigReport {
  /** Inverse-depth ratio of the flat ground at the bottom edge to the view centre: `1 + tan(tilt)·tan(fov/2)`. */
  nearEdgeInvDepthRatio: number;
  /** The same at the top edge: `1 − tan(tilt)·tan(fov/2)`; ≤ 0 when the horizon is in view. */
  farEdgeInvDepthRatio: number;
  horizonInView: boolean;
  groundNearMm: number;
  groundFarMm: number;
  /** The top of an `objectHeight`-tall object at the near edge. */
  objectNearMm: number;
  /** Perceived distance in front of the glass of that object's top, mm. */
  popOutMmNearEdge: number;
  /** Perceived distance behind the glass of the ground at the top edge, mm (Infinity: divergent / horizon). */
  recessionMmFarEdge: number;
  /** The pop-out budget used, as on-glass crossed disparity, mm. */
  budgetMm: number;
  budgetSource: 'maxPopOutMm' | 'zone';
  /** {@link cameraRigComfortFactor} for this rig and scene (> 1 = room to spare). NaN without `tileHeightM`. */
  comfortFactor: number;
  /** The runtime's comfort product `ipdFactor × metersToVirtual × convergenceDiopters × viewerM` (keep ≤ 1). */
  comfortProduct: number;
}

/** A suggested ground-plane camera rig and its report. Nothing is applied. */
export interface GroundPlaneRig {
  /** Suggested convergence: the ground at the view centre, `height / cos(tilt)`, world units. */
  convergence: number;
  convergenceDiopters: number;
  /** The FULL vertical FOV used, radians. */
  verticalFov: number;
  /** Lowest camera height (same tilt) keeping the near-edge object within the budget; null without `tileHeightM`. */
  minHeight: number | null;
  /** The ipdFactor that puts the near-edge object exactly at the budget at THIS height; null when nothing pops out. */
  ipdFactorForBudget: number | null;
  report: GroundPlaneRigReport;
  basis: {
    tiltDeg: number;
    viewerM: number;
    tileHeightM: number | null;
    ipdFactor: number;
    metersToVirtual: number;
    objectHeight: number;
    eyeSeparationM: number;
    zone: ComfortZoneName;
  };
}

/**
 * A SUGGESTED camera rig for a tilted top-down view of a ground plane (a map, a strategy game, a
 * board), plus what it does on this panel. Guideline only: it never applies or clamps anything.
 *
 * Convergence on the ground at the view centre (`height / cos(tilt)`, tilt from straight down);
 * the flat ground's inverse depth at the bottom / top edges is `(1 ± tan(tilt)·tan(fov/2)) / d`.
 * On-glass disparity is `0.063 · ipdFactor · metersToVirtual · (1/D − 1/z) · tileHeightM /
 * (2·tan(fov/2))`, so it scales with the canvas's PHYSICAL height — pass `tileHeightM`
 * (`handle.displayMetrics().canvasSizeM[1]`). `minHeight` is the zoom-in limit for an
 * `objectHeight`-tall object at the near edge against `maxPopOutMm` (perceived) or the comfort
 * zone's front side. Returns null on invalid input.
 */
export function groundPlaneRig(o: {
  /** Camera height above the ground, world units. */
  height: number;
  /** View axis from straight down, degrees, [0, 90). */
  tiltDeg: number;
  /** FULL vertical FOV, DEGREES (three's camera.fov); or pass `verticalFov` in radians. */
  fovDeg?: number;
  verticalFov?: number;
  /** The canvas's physical height, metres. */
  tileHeightM?: number;
  /** Default 0.6. */
  viewerM?: number;
  /** Default 0. World units. */
  objectHeight?: number;
  /** Default 1 (absolute, camera rig). */
  ipdFactor?: number;
  /** Default 1. */
  metersToVirtual?: number;
  /** Pop-out budget, perceived mm in front of the glass; default: the comfort zone's front side. */
  maxPopOutMm?: number;
  /** Default 'shibata'. */
  zone?: ComfortZoneName;
}): GroundPlaneRig | null;

/** The hint `[inline3d]` logs for a `withheldReason` token (docs/woven-canvas-rules.md §3). */
export function withheldReasonHint(reason: string): string;


// ── the ground on the glass ─────────────────────────────────────────────────────────────────

/** What {@link groundLockedRig} returns. Nothing is applied. */
export interface GroundLockedRig {
  mode: 'ground-locked';
  /** The ground at the view centre, `height / cos(tilt)` (the same as groundPlaneRig's). */
  convergence: number;
  /** The FULL vertical FOV used, radians. */
  verticalFov: number;
  /** The ground's up normal in VIEW space (x right, y up, looking down −z), no roll: `[0, sin(tilt), cos(tilt)]`. */
  normal: [number, number, number];
  /** The camera's height above the ground, world units. */
  height: number;
  /** Nominal lateral eye offsets, world units, `[left, right]` (± 0.0315 × ipdFactor × metersToVirtual). */
  eyeOffsets: [number, number];
  /** Lowest camera height (same tilt) keeping an `objectHeight` object at the near edge within the budget; null without one. */
  minHeight: number | null;
  report: {
    /** The ground's on-glass disparity: 0 everywhere, by construction. */
    groundMm: number;
    /** The top of an `objectHeight`-tall object at the near (bottom) edge, on-glass mm, < 0 = in front. */
    objectNearMm: number;
    popOutMmNearEdge: number;
    budgetMm: number;
    budgetSource: 'maxPopOutMm' | 'zone';
    horizonInView: boolean;
  };
  basis: GroundPlaneRig['basis'];
}

/**
 * The GROUND ON THE GLASS for a tilted map / board / strategy view: a sheared projection per eye
 * that makes the ground plane the zero-disparity surface across the whole view, at any tilt, so only
 * things with height rise out of the glass. Both eyes render from the PAGE camera's pose with its
 * projection plus `−κ · (n·p + h)` in clip x ({@link groundLockProjection}); an object `y` above the
 * ground at view depth `w` has on-glass disparity `−c · y / (h · w)` (c as in groundPlaneRig). No
 * look-around: the per-eye frusta come from the shear, not the runtime's tracked eyes. Guideline
 * only. Null on invalid input (same inputs as {@link groundPlaneRig}).
 */
export function groundLockedRig(o: Parameters<typeof groundPlaneRig>[0]): GroundLockedRig | null;

/**
 * One eye's projection for {@link groundLockedRig}: `projection` with `−κ · (n, h)` added to row 0,
 * `κ = projection[0] · eyeOffset / height`. Column-major in, column-major out.
 */
export function groundLockProjection(
  projection: ArrayLike<number>,
  lock: { normal: ArrayLike<number>; height: number },
  eyeOffset: number,
  out?: Float32Array | number[],
): Float32Array | number[];

// ── optional depth primitives (opt-in helpers: numbers, descriptors and verdicts; nothing is applied) ──

/** A column-major 4×4 matrix. */
export type Mat4Like = ArrayLike<number>;
/** A point, as an array or an object. */
export type Vec3Like = ArrayLike<number> | { x: number; y: number; z: number };

/** A sampled surface part: points in the part's LOCAL space and its (live) world matrix. */
export interface SurfacePart {
  pts: Float32Array;
  k: number;
  stride: number;
  m: Mat4Like;
  name?: string;
  /** Sampled through a bounding box (skinned / instanced / unreadable): skipped by depthUnder and placeLabel. */
  box?: boolean;
}
/** The parts array, or anything that holds one in `.parts` (three's sampleSurface()). */
export type SurfaceLike = SurfacePart[] | { parts: SurfacePart[] };

/** A part to sample: triangles, a local bounding box, or ready points. Optional local bounding sphere. */
export type SurfaceCandidate = (
  | { m?: Mat4Like; P: ArrayLike<number>; I?: ArrayLike<number> | null; stride?: number }
  | { m?: Mat4Like; min: ArrayLike<number>; max: ArrayLike<number> }
  | { m?: Mat4Like; pts: Float32Array; k?: number; stride?: number }
) & { name?: string; sphere?: { center: Vec3Like; radius: number } };

export const GLASS_DEFAULTS: Readonly<{ front: number; trim: number }>;
export const OBJECT_TEST_DEFAULTS: Readonly<{ fitMax: number; fitMin: number; standoff: number }>;
export const SURFACE_DEFAULTS: Readonly<{ budget: number; maxTris: number }>;
export const LABEL_DEFAULTS: Readonly<{ halfWidth: number; below: number; above: number; margin: number; softX: number; softY: number }>;

/**
 * Spread `budget` (12 000) points over the parts BY AREA, fixed seed: a thin tail gets few points.
 * Points stay in each part's local space with its world matrix `m` (pass the live array and the
 * sample follows the part). At most `maxTris` (24 000) triangles read per part.
 */
export function sampleSurfaceByArea(cands: SurfaceCandidate[], opts?: { budget?: number; maxTris?: number }): SurfacePart[];

/** {@link glassDistance}'s answer. */
export interface GlassDistance {
  /** The glass distance from the camera, world units. */
  d: number;
  /** The 5th / 95th percentile distance (by area). */
  lo: number;
  hi: number;
  /** Points read. */
  n: number;
}

/**
 * Where the glass goes for ONE subject: a third of the way into its range of DISTANCES from the
 * camera (radial: turning the camera never moves it), the range taken between the 5th and 95th
 * percentile of the surface by area (a thin tail falls outside). Never clamped (not by clip planes
 * either). Re-read it when the camera or the subject moves. Null with fewer than 16 points.
 */
export function glassDistance(surface: SurfaceLike, camera: Vec3Like, opts?: { front?: number; trim?: number }): GlassDistance | null;

/** {@link suggestRig}'s advice. */
export interface RigSuggestion {
  rig: 'display' | 'camera';
  /** Compact and at rest, but not alone or with pinned overlays: keep the camera rig, converge on the glass distance. */
  objectLike: boolean;
  /** False when called with `settled: false` (nothing was measured). */
  settled: boolean;
  /** One plain sentence, e.g. "one compact subject, 0.88 x the frame, camera 7.3 radii away, nothing else in the scene". */
  why: string;
  measures: {
    distance: number;
    /** The subject's radius about the frame centre (95th percentile of its surface). */
    radius: number;
    /** The frame's half-size at the target distance. */
    frameRadius: number;
    fit: number;
    standoff: number;
    subjectParts: number;
    stageParts: number;
    /** Parts left out that are not stage (far larger than, or off, the frame). */
    other: number;
    points: number;
  };
}

/**
 * The strict object test, as ADVICE for a page's first rig decision, once the scene has settled:
 * `'display'` only for one compact subject (0.08..1.3 × the frame, camera ≥ 1.2 radii away), at
 * rest, with nothing else in the scene but stage (a part holding the camera, a flat part larger than
 * the frame) and no page element pinned to a 3D point over the canvas. The page may ignore it.
 */
export function suggestRig(o: {
  parts: SurfaceCandidate[];
  /** The camera's column-major WORLD matrix (looks down −z)… */
  cameraMatrix?: Mat4Like;
  /** …or its position and forward direction. */
  camera?: { position: Vec3Like; forward: Vec3Like };
  target: Vec3Like;
  /** FULL vertical angle, radians. */
  verticalFov: number;
  /** Default 1. */
  aspect?: number;
  /** Default true (call it once the scene has settled; see settleWatch). */
  settled?: boolean;
  /** Default true. */
  targetAtRest?: boolean;
  /** A page element is pinned to a 3D point over the canvas (hotspots, labels). */
  overlay?: boolean | (() => boolean);
  budget?: number;
}): RigSuggestion;

/** Measures suggestRig's `settled` / `targetAtRest` over time (1000 ms still; `late` after 8000 ms). */
export function settleWatch(opts?: { settleMs?: number; maxMs?: number }): {
  update(s: { target: Vec3Like; distance: number; key?: unknown; now?: number }): { settled: boolean; targetAtRest: boolean; late: boolean };
  reset(): void;
};

/** A view as the session reports it (an XRView), or the same two matrices as a plain object. */
export interface ViewLike {
  projectionMatrix: ArrayLike<number>;
  transform: { matrix: ArrayLike<number> } | ArrayLike<number>;
}

/**
 * For a render-on-demand page: `check(views)` is true (and calls `cb`) once at go-live and whenever
 * the located eye pair moved past `threshold` (2e-4, summed |Δ| of projection entries 0/5/8/9 over
 * both eyes) or an eye moved by more than `positionThreshold` (0.01) × the eye separation, since the
 * last frame the page drew. Never renders, never skips a frame, never touches the layer.
 */
export function onEyesMoved(
  cb?: ((views: ArrayLike<ViewLike>) => void) | null,
  opts?: { threshold?: number; positionThreshold?: number },
): {
  check(views: ArrayLike<ViewLike> | null | undefined): boolean;
  /** You drew this pair for your own reasons: compare the next check with it. */
  drawn(views?: ArrayLike<ViewLike>): void;
  reset(): void;
  readonly live: boolean;
};

/** {@link depthUnder}'s answer. */
export interface SurfaceDepth {
  point: [number, number, number];
  /** View depth (clip w) from the camera. */
  depth: number;
  /** Radial distance from `cameraPosition`, or null. */
  distance: number | null;
  /** `(x_right − x_left) / 2` in NDC (a share of one eye's width), < 0 in front of the glass; null without `eyes`. */
  disparity: number | null;
  /** Samples inside the footprint. */
  count: number;
}

/**
 * The nearest sampled surface under (u, v) (v down), within `radius` (0.05 NDC). Cost: one 4×4
 * transform per sampled point per call, no GPU work. For in-scene use: HTML over the canvas has no depth.
 */
export function depthUnder(
  surface: SurfaceLike,
  o: { u: number; v: number; viewProjection?: Mat4Like; eyes?: [Mat4Like, Mat4Like]; cameraPosition?: Vec3Like; radius?: number; aspect?: number },
): SurfaceDepth | null;

/** {@link placeLabel}'s answer. */
export interface LabelPlacement {
  /** On the camera→anchor ray (same place on screen), just in front of the surface under the label. */
  position: [number, number, number];
  /** depth / anchorDepth: multiply the label's size by it to keep its size on screen. */
  scale: number;
  depth: number;
  anchorDepth: number;
  lifted: boolean;
}

/**
 * Where to put an IN-SCENE label naming `anchor`: brought nearer only, to the nearest surface in its
 * footprint (`halfWidth` each side, `below` under, `above` over, NDC) minus a 3 % lift; one offset for
 * the whole label; a still scene gives the same answer. Not for HTML over the canvas.
 */
export function placeLabel(
  surface: SurfaceLike,
  o: { anchor: Vec3Like; viewProjection: Mat4Like; cameraPosition: Vec3Like; halfWidth?: number; below?: number; above?: number; margin?: number; softX?: number; softY?: number },
): LabelPlacement | null;

/** `projection × inverse(cameraWorld)`; null when the world matrix is singular. */
export function viewProjectionOf(projectionMatrix: Mat4Like, cameraWorldMatrix: Mat4Like): Float64Array | null;

/** A rig in camera form (see {@link rigTransition}). */
export interface RigCameraForm {
  z: number;
  tanV: number;
  invd: number;
  e: number;
  q: number;
}

/** The panel numbers a display rig needs to be written in camera form. */
export interface RigPanelInfo {
  /** The canvas's physical height, metres. */
  H: number;
  /** The nominal viewer distance, metres. */
  N: number;
}

/** A rig in canonical camera form; null for a display rig without `info`. */
export function rigCameraForm(rig: XRViewRigInit, info?: RigPanelInfo | null): RigCameraForm | null;

/** The flat page camera as a rig (both eyes on it, its own fov, converged at `distance`): the end of a 2D switch. */
export function pageCameraRig(o: { verticalFov: number; distance: number }): XRViewRigInit;

/**
 * A morph between two rigs posed in one space (z differs), as a dolly zoom: the plane both frame alike
 * keeps its size. `step()` per frame → push `rig` yourself. Without `info` (or `ms <= 0`) a plain
 * switch, `mode: 'switch'` with the reason in `why`.
 */
export function rigTransition(
  from: XRViewRigInit,
  to: XRViewRigInit,
  ms?: number,
  opts?: { info?: RigPanelInfo | null; now?: number },
): {
  mode: 'morph' | 'switch';
  why: string | null;
  step(now?: number): { rig: XRViewRigInit; u: number; done: boolean; plane: number | null };
};
