// DisplayXR auto-3D — engine-agnostic core. PROTOTYPE, not a product.
//
// One PART of the build (build.mjs): `function dxrCore(cfg, cap, S)`, concatenated with guard.js,
// chip.js, dev.js, three-adapter.js, playcanvas-adapter.js and babylon-adapter.js into ONE function body
// (dist/auto3d-core.js), so every part shares one lexical scope and nothing is handed over on
// `window`. The sentinel (sentinel.js) runs first, at document start, and calls it with:
//   cfg  frozen data from the host for this frame: { decision: 'allow'|'offer'|'block',
//        depths: { camera, display } (each DEPTH_MIN..DEPTH_MAX = 0.02..1), rig: 'camera'|'display',
//        convScale (CONV_SCALE_MIN..CONV_SCALE_MAX = 0.05..20, 1 = automatic), dev,
//        engines: { three, playcanvas, babylon, globe }, test }
//        The host validates cap.save against the same ranges. A user 'block' outside dev never
//        reaches the core (the sentinel stays detect-only).
//   cap  the host's capabilities, closures only: { loadCore(), save(partial), report({status, engine?, reason?}) }
//   S    what the sentinel owns: { intrinsics, xrRequest, foreign(), onForeign(cb), optedOut(), disarm(),
//        settle(canvas), devtools }. The core calls S.settle(canvas) when a canvas goes live (the
//        PlayCanvas search is over unless another canvas has a WebGL context) and S.disarm() when it
//        stands down for good (the page owns XR, opted out, the frame-rate guard blocked).
// and gets back { ctl, hostEnabled(v), three: { observe, register }, playcanvas: { consider }, babylon: { consider }, globe: { consider } }.
//
// What lives here (everything that is not about one engine):
//   - document state: one inline-3D session per document (`owner`), standing down for good when
//     the page owns inline-3D / WebXR itself (`foreign`), the site decision (`site`, `on()`);
//   - the session + layer lifecycle: activate → armed → flip → per-frame → stand;
//   - the side-by-side (SBS) sizing rule and the canvas.width/height virtualisation helper;
//   - the camera rig (unchanged from the three.js prototype) and the convergence estimator, as an
//     interface fed by the engine (`estimateSubjectDistance(sampler)`);
//   - the cover (woven-canvas rules, rule 5: firstWoven-style hold) and the depth fades;
//   - `ctl`, the controller the chip and the dev hotkeys share, and `notify()`, which fans every
//     status change out to the chip, the dev HUD and the host (`cap.report`, transitions only).
// The HUD, the hotkeys and `window.__dxrAuto3D` are dev.js (only when cfg.dev).
//
// What an adapter supplies (an object `ad` on each tracked state `st`, see ADAPTER CONTRACT below):
// how to find the camera, draw a flat / stereo frame, resize the backing store, replay an idle
// frame, and walk the scene's bounds.
//
// Every number and behaviour is the three.js prototype's (content.js v0.1.0, PR #47); the split is
// verified frame-for-frame by tools/auto3d-shim/test (parity: MAE 0.000).
function dxrCore(cfg, cap, S) {
  const TAG = '[dxr-auto3d]';
  const VERSION = '__DXR_AUTO3D_VERSION__'; // stamped by build.mjs from manifest.json

  // The default depth PER RIG (David's call, 2026-09-27). One number per rig, one meaning: the
  // comfort number, i.e. the disparity of content at infinity in units of the viewer's IPD.
  //   camera rig: ipd × m2v × diopters × 0.5 — 0.5 (panel pass 2026-09-28; 0.3 read shallow. The runtime's qwerty rig sits at 0.25).
  //   display rig: ipdFactor (= parallaxFactor) — 1.0, the physically true portal (natural IPD,
  //     full head parallax). The runtime's display-rig contract is [0, 1] (XR_DXR_view_rig.h), so
  //     1.0 is also the ceiling: there is no headroom above it on either rig.
  const DEFAULT_DEPTH = { camera: 0.5, display: 1.0 };
  const DEPTH_MIN = 0.02, DEPTH_MAX = 1;
  // The convergence scale (a multiplier on the automatic convergence distance; 1 = automatic) is
  // clamped to this range everywhere it is set. The host mirrors it when it validates cap.save.
  const CONV_SCALE_MIN = 0.05, CONV_SCALE_MAX = 20;

  // ------------------------------------------------------------ tuning (constants)
  // Not per site. Overridable only by the harness, through cfg.test, and only in a dev build
  // (risk R8: fakeViews / noLayer / coverImg / outHoldMs are page-controllable otherwise).
  const TUNING = {
    eyeScale: 1,        // per-eye width / element DEVICE width: the SBS store is the element's full device size, each eye squeezed to half width (a 2-view lenticular resolves about half anyway; the weave un-squeezes)
    maxEyeDpr: 3,       // the device-pixel ratio the eye is sized at, at most
    maxSbsWidth: 3072,  // browser-pvt#24: wider SBS canvases drop off the zero-copy weave path
    maxSbsArea: 5760 * 5760, // Chromium's WebGL drawing-buffer area cap (kMaxArea): past it the buffer is silently scaled down while canvas.width keeps the value (@displayxr/inline3d MAX_DRAWING_BUFFER_AREA)
    minCssPx: 120,      // smaller canvases stay flat (icons, thumbnails)
    holdMs: 1200,       // keep the cover this long after the layer exists (woven-canvas rules, rule 5)
    // BACK TO 3D ON A CANVAS THAT WAS LIVE BEFORE (v0.9.4, panel 2026-12-02: "a little slow to go from 2d to 3d", the
    // browser's switch pressed on a live page). holdMs is a guess from before the browser could say whether it has
    // joined the canvas into the weave. On a canvas this document has already shown in 3D, and where the browser
    // reports XRDisplayLayer.wovenState, the cover goes as soon as it reads 'woven', reHoldMs after the layer at the
    // earliest. Without wovenState (an older browser), or on a first activation, the hold is holdMs as before.
    reHoldMs: 200,
    // ... and while the page comes back, for up to resumeMs and then for as long as that activation's cover is up, the
    // "3D" pill STAYS (amber) instead of hiding as it does on a first conversion: the user has just asked for 3D on a
    // page where they saw the pill a moment ago, and it blinking off read as the switch having failed. The
    // status reported to the browser is unchanged (a 'converting' report is always made with the canvas marked).
    // 0: as before.
    resumeMs: 3000,
    withheldMs: 300,    // a live canvas the browser reports 'withheld' (not woven) for this long goes back to 2D; 0: off
    coverOpacity: 0.996, // the go-live cover's opacity: just under 1, so it is never an opaque occluder of the canvas (takeCover); 1 = opaque (A/B)
    coverMaxMs: 5000,   // ... but never longer than this, stereo or not (R6: a display with nobody seated)
    releaseMaxMs: 500,  // turn-off: release the layer this long after the stand at the latest, mono frame or not
    bindMaxMs: 500,     // go-live: create the layer this long after the flip at the latest, pair drawn or not (#339)
    rampMs: 500,        // depth fades in after the cover drops, and back to flat before a turn-off swaps to 2D
    convTarget: true,   // prefer the page's explicit target (controls / lookAt) over the estimator
    scaleSamples: 3,    // the rig's scale (m2v) is set ONCE per activation (v0.7.11): from this many consecutive estimator samples ...
    scaleSpread: 0.1,   // ... within this fraction of their median, on a quiet page (no resource for guardLoadQuietMs) ...
    scaleMaxWaitMs: 8000, // ... or from what there is this long after the flip (a page that never stops loading). Flat until then.
    scaleLoadMaxMs: 45000, // ... but with NO estimate yet on a page still loading (a model streaming in), wait up to this long instead
    // OPEN scenes (no target, and every sampled bound holds the camera: a room-scale splat world, a
    // sky + floor). David's call, 2026-09-28: no dynamic convergence; a FIXED focus, as legacy WebXR.
    openSceneMode: 'fixed', // 'fixed' (the legacy-WebXR rule, below) | 'percentile' (the 0.5.3 room rule: convRoomPercentile)
    openSceneConvM: 2,      // 'fixed': converge this far in front of the page camera, scene units read as METRES (Marble worlds and most three.js scenes are metric)
    openSceneRealDepth: 0.5, // 'fixed': the camera-rig depth that means the viewer's REAL IPD (ipdFactor 1); less scales the eye separation down (0.25 halves it)
    // OPEN is not only splats (v0.7.12): a camera that WALKS (pointer lock, first-person / fly controls, or
    // free translation with turns about the camera itself) or one SURROUNDED by geometry latches it too.
    openWalk: true,       // the walk signal (walkTick); false: off (A/B)
    walkEveryFrames: 6,   // the motion classifier samples the page camera this often (session frames)
    walkTravel: 0.5,      // ... walks when its translation NOT explained by a pivot reaches this × the scene's scale (min(convergence, the bounded items' extent)) ...
    walkTurnDeg: 20,      // ... AND it has turned at least this much about a point near itself (|pivot| < walkPivotFrac × that scale): orbits, dollies, pans and turntables never do
    walkPivotFrac: 0.25,
    openSurround: true,   // the surround signal: inside the bounded items' union box with geometry on >= surroundSides of the 4 horizontal sides (a floor below does not count)
    surroundSides: 3,
    // ONE FOCUS AND ONE SCALE FOR A SCENE WITH NO TARGET (v0.9.3, a tester on a driving game, 2026-11-30: "the camera
    // ticks sideways every few seconds", and once "the depth went very thin and everything moved far behind the
    // screen"). The estimator is a measurement of what is in view: it ran every 30 frames for the whole activation and
    // each new value moved the focus a quarter of the way at once (the tick), and a scene "surrounded" long after the
    // scale was decided was latched open, which replaced the scale by the real-scale rig (m2v 1, focus 2 units: thin
    // and far in a scene whose unit is not a metre). The rule is the worlds' rule: decided once. convFreeze: the focus
    // of an estimated scene is the distance its scale was decided at, for the rest of the activation (a page target
    // still wins). lateOpen: after that decision only the walk classifier latches a scene open ('walk'); 'any' = 0.9.2.
    convFreeze: true, lateOpen: 'walk',
    // ... RE-TAKEN ONLY FOR A CHANGE OF SCENE. A page with phases (a loading screen, a menu, then the game) can have
    // its scale decided on the first one. When what is in view has been at a distance more than convRetake x away
    // (either way) for convRetakeMs without a break, that is a different scene, not a noisy measure: the focus and the
    // scale GLIDE there together over convGlideMs, every frame (the depth budget is the same before, during and after;
    // nothing steps). convRetake 0: never.
    convRetake: 0.35, convRetakeMs: 3000, convGlideMs: 1500,
    // A RE-TAKE NEVER LEAVES WHAT IS NEAR FAR IN FRONT (v0.9.5, tester 2026-12-02: a driving game, "the depth suddenly
    // became very exaggerated"). The estimate is the middle of everything in view, and the scale goes with the focus:
    // in a chase view the scenery behind the subject took the focus from 21 to 110 units while the car stayed 25
    // units away, five times its depth and 3 x the IPD in front of the glass. A re-take to a FARTHER focus stops at
    // (1 + convNearCap) x the nearest compact thing in frame (the estimator's own items: a bound wholly ahead of the
    // camera, its centre in frame, not a speck), where that thing stands convNearCap x the IPD in front, the near
    // guard's own limit. The first focus is held to the same limit, and a focus that already stands beyond it is
    // re-taken back in. A re-take to a nearer focus is as before. 0: no cap (0.9.4).
    convNearCap: 0.5,
    // A CAMERA THAT FOLLOWS A CHARACTER (v0.9.10, tester 2026-12-16, a third-person game in a city: "the buildings are
    // flat, the character is uncomfortable at some angles"). The page is an open scene (the camera stands inside a
    // world), so the focus was 2 units ahead at real scale, with the character 5 to 8 units away: far behind the glass,
    // and almost no depth anywhere. In an OPEN scene only: a compact thing that keeps its place near the middle of the
    // frame while the camera travels followTravel x its distance is what the camera follows (a thing standing in the
    // world leaves the frame or changes distance long before that). The focus is then on it, live, and the scale is the
    // one a page target at that distance gets, taken once; both glide there over followMs, and back to the open
    // scene's fixed focus once it has been gone for followLostMs (a first-person view, a cut scene). false: off.
    shareFrame: false, // three: both eyes under one info.render.frame on every page, not only with Spark (harness A/B)
    follow: true, followTravel: 1, followMs: 1200, followLostMs: 700,
    surroundRuns: 2,      // ... on this many consecutive estimates
    // EYES ANCHORED ON THE PAGE CAMERA (v0.7.12, David: "keep the page's original camera; add only IPD +
    // convergence"). The display's nominal viewer maps exactly onto the page camera; only the head's
    // deviation from it is scaled (m2v) (anchorEyes). Camera rig only.
    eyeAnchor: true,      // false: the runtime's views as they come (≤ 0.7.11), harness A/B
    eyeLeanMax: 0.5,
    nominalFallback: [0, 0.1, 0.6], // the nominal viewer (m, display space) when XRDisplayInfo has none: the runtime's on Leia SR + sim_display      // the scaled head deviation never exceeds this × the nearest surface in view (estimator / target scale only): leaning in cannot enter the model
    // THE CORE GLASS (v0.8.0, David, panel 2026-11-27, tried in the Model Viewer on a helmet, an
    // elongated fox and a long-tailed dinosaur): in the display rig the glass sits where ONE THIRD
    // of the subject's CORE SURFACE is in front of it, AT EVERY ANGLE. "Core": points spread over the
    // surface by area (adapter coreSet), so a thin tail / strap / antenna carries little weight, and
    // the stage (floors, domes, backdrops) is left out. "Every angle": the depth is re-read from the
    // page's live camera whenever the camera or the subject moves, so a long subject is never
    // recessed side-on nor pushed far out end-on, and a zoom (the page's camera moving in) is a
    // smaller virtual display. A fixed function of shape and view: it never hunts.
    coreGlass: true,     // false: the portal at the frozen scale distance, as 0.7.x (A/B)
    // THE STRICT OBJECT TEST (v0.8.0, David 2026-11-27: "display rig only when we are 100% sure we
    // are dealing with a simple object that is the point of the experience"). objectVerdict.
    strictObject: true,  // false: any page target not in an open scene is an object, as 0.7.13 (A/B)
    settleMs: 1000,      // the surface set must be unchanged for this long before the verdict ...
    settleMaxMs: 8000,   // ... or this long since the activation's first look (a page that never settles: not an object)
    settleMoveMs: 12000, // ... and while the camera target still moves (an intro, an easing convergence), up to this long (v0.9.2)
    glReplayHistory: true, // GL level: in a replay, a temporal pass's history is this frame's picture (historySub, v0.9.2; false: A/B)
    settleHoldMs: 90000, // ... unless the adapter's surface read is still under way (ad.surfacePending: progressing): held up to this long (v0.9.2)
    // THE TEST'S CLOCKS STOP WHILE THE PAGE DOES (v0.9.6, panel 2026-12-04: the three.js glTF loader sample opened in a
    // background tab and shown 90 s later went to the camera rig, 'the camera target moves'; in a foreground tab, the
    // display rig). A background tab runs no frames: its one start-up target change (the model loaded) was seen in the
    // first frame after it was shown, with every clock of the test 90 s old, so the wait for a moving target to rest
    // (T.settleMoveMs, from the last look at rest) had long expired and the verdict was due at once. Time between two
    // looks more than settleGapMs apart, or while the document is hidden, is not observed time: t0, the motion clock
    // and the rest clocks are moved on by it, and a target that jumps once then rests settles as it does in a
    // foreground tab. A target that keeps moving is still 'a target that moves'. 0: the clocks run through it (0.9.5).
    settleGapMs: 250,
    objFitMax: 1.3,      // the subject's radius about the target is at most this x the frame's half-size there ...
    objFitMin: 0.08,     // ... at least this x (a speck is not the point of the page) ...
    objStandoff: 1.2,    // ... and the camera stands at least this x that radius from the target
    targetDrift: 0.05,   // the target may move at most this x its distance while we watch
    cursorDepth: true,   // the 3D cursor (cursorTick): report the depth under the pointer where the browser draws its cursor at depth
    zoomLocal: true,     // display rig: the portal distance is applied to the located eyes in the frame the page camera moves (eyeScale); false: through the rig, three frames late
    flatMorph: true,     // display rig: the depth fade (rampK) is also the MORPH to the page's own camera, so flat IS the page's 2D picture (rigFlatten); false: flat = the portal seen from the nominal viewer (0.8.2)
    globeFocusFollow: true, // globe: the focus is moved with the page camera before the frame's first sheared draw (globe-adapter.js onCamera); false: the previous frame's focus, one frame late (the route's first cut; A/B)
    globeLabels: true,   // globe: screen-space labels / icons drawn after the world are raised to the nearest surface in their screen band (gl-tap.js labels); false: at the glass (the route's first cut; A/B)
    glassMetric: 'radial', morphMs: 700,        // a rig change after go-live is a MORPH of this length (rigMorph); 0: a cut
    // THE NEAR GUARD OF A WORLD (v0.9.3, a tester walking through scanned places, 2026-11-30: "things I pass close
    // to come out too far, it is hard to look at"). A world keeps one focus (T.openSceneConvM) and never hunts; what
    // comes nearer than it is in FRONT of the glass, by depth x 0.5 x (1/z - 1/focus) of the viewer's IPD. When the
    // nearest content in frame (the adapter's nearSet: real points, the low T.nearGuardPct of their depths) would
    // pass nearGuard of the IPD, the eye separation and the look-around are scaled down together so that it sits AT
    // that limit: fast (nearGuardDropMs), and back slowly once it is gone (nearGuardRiseMs). The focus, the scale
    // and the page's controls are untouched. 0: off. An engine with no points to read is left as it was.
    // It holds on EVERY camera rig (a world at real scale, and a scaled one following the page's target or the
    // estimate); where the adapter has no nearSet the points are the subject's surface (coreSet).
    nearGuard: 0.5, nearGuardPct: 0.02, nearGuardDropMs: 150, nearGuardRiseMs: 1500, nearGuardEveryFrames: 6,
    overlayEveryFrames: 30, // page elements over the canvas that move with the camera (hotspots, labels): looked for this often
    // THE FOCUS AT THE LABELS (v0.9.3, a tester on an annotated model, 2026-11-30: "the labels do not sit on their
    // points"). A page element is drawn by the browser ON the glass, whatever it is pinned to: it can only meet its
    // 3D point where that point is on the glass too. On a page whose overlays follow the scene the focus is therefore
    // the surface under the labels that show (each weighed by its opacity and by how near the middle of the picture
    // it is; the weighted median), kept inside the subject's own depth range, and reached over overlayGlassMs. Held
    // as a RATIO of the core glass, so a zoom still moves it in the frame the camera moved. false: the core glass.
    overlayGlass: true, overlayGlassMs: 600, overlayGlassRadius: 0.04,
    glassFront: 1 / 3,   // the share of the core's DEPTH RANGE in front of the glass ...
    glassTrim: 0.05,     // ... the range taken between this percentile of the surface (by area) and its complement: a thin tail falls
                         // outside it. (Panel 2026-11-27, a watch: a third of the surface AREA put the glass on the dial, the
                         // bracelet all behind, because most of its area is in the case, hidden movement included.)
    // COMFORT WHEN THE PAGE CAMERA MOVES IN (v0.9.3, testers 2026-11-30: "zooming in gets uncomfortable because the
    // convergence doesn't follow what you're looking at"). The third was taken over the WHOLE subject, wherever the
    // camera stood: zoomed in on one part, the part in view could sit most of a screen height in front of the glass.
    glassInFrame: true,  // the range is taken over the part of the core that is IN THE PAGE CAMERA'S FRAME (all of it when the subject fits: no change there)
    glassNearMax: 0.25,  // ... and the glass is never further than this x the nearest of it beyond it: that part's crossed disparity stays under this share of the viewer's IPD (0: no limit)
    // THE BACKDROP (v0.9.3, both testers on a helmet in a photographed hall: "the background has far too much depth").
    // A scene.background texture is at infinity: on the display rig that is the viewer's whole IPD of disparity
    // behind an object on the glass. It is drawn as a wall this many portal heights behind the glass instead
    // (each eye's background turned by the angle that wall would be seen at). 0: at infinity, as before.
    backdropDepth: 1,
    // THE DEPTH BUDGET (v0.9.3). True perspective has no limit: with the page camera close to a deep subject, the part
    // in frame spans more disparity than at the author's framing (a diorama at rest: 0.4 of the IPD; zoomed in: 0.7+).
    // The stereo (and look-around, one joint factor) is scaled down only by what the part in frame exceeds this share
    // of the IPD by, nearest to furthest; at or under it the portal is the true one. 0: no budget.
    depthBudget: 0.5,
    // THE GLASS MOVES WITH THE CAMERA, NOT WITH THE SUBJECT (v0.9.3, panel 2026-11-30, an animated diorama at full
    // zoom: "the focus is hunting a bit"). When the page camera moves the glass follows in that frame. When only the
    // subject moves (an animation, a part passing close to the camera) it is re-read at most every glassStillMs and
    // eased to with this time constant: a moving part never jolts the picture's scale.
    glassEaseMs: 900, glassStillMs: 100,
    glassRule: 'range',  // 'surface' = the share of the surface area in front (the first cut; A/B)
    displayPivot: true, // display rig: the page's rotations pivot about the virtual display's centre (pivotOffset); false = the portal rides the page camera (0.5.4), harness A/B only
    convRoomPercentile: 0.7, // 'percentile' mode: converge at this percentile of the apparent-size-weighted in-view depths (0.5 = the median; see estimateSubjectDistance). 'fixed' mode reads it only for the scale-sanity note
    noViewsMs: 4000,    // no 2-view frame this long after the layer -> back to 2D, retry later
    eyesOffMs: 1000,    // the chip's dot goes amber only after this long continuously without 2-view frames ...
    eyesOnMs: 300,      // ... and back to green after this long with them (eye tracking flips isTracking every few s)
    fakeViews: false,   // TEST ONLY: synthesise a parallel-axis pair when the session reports none
    guardStandDown: false, // false (v0.8.0): a slow page stays in 3D and the guard only logs the rate; true: the 0.7 stand-down and retry
    guardFps: 15,       // frame-rate guard (guard.js): with guardStandDown, back to 2D when 3D runs below this over guardMs ... (David 2026-09-28: heavy splat
                        // worlds run 25-44 fps on the reference box and read well; 24 still reverted them. 24 in 0.5.2, 40 before)
    guardMs: 2000,      // ... (and below 0.6 x the page's 2D rate, when it has one; was 0.8)
    guardWarmupMs: 4000, // ... no guard window starts within this long after the cover drop (a page still loading its assets)
    guardRetryMs: 6000,  // ... the first trip stands down, then retries once after at least this long, whatever the 2D rate ...
    guardSteadyMs: 2000, // ... once the page's own 2D rate has been steady this long (a page still streaming is not judged again yet) ...
    guardRetryMaxMs: 30000, // ... or after this long at the latest
    guardLoadQuietMs: 1000, // ... no window counts while the page is loading: the document not complete, or a resource
                            // (fetch / XHR / image / script) finished within this long (v0.7.7) ...
    guardLoadMaxMs: 20000,  // ... but only up to this long after the cover drop: a page that never stops loading is judged anyway
    glEyeFocal: true,   // TEST ONLY (A/B): false gives the GL level's display-rig eyes the page's focal + the runtime's shear only (before 2026-11-28: the display off the image when the eye is not at the page camera's distance)
    eyeDepth: true,     // TEST ONLY (A/B): false keeps the page's own depth rows in the GL level's eye matrices (before 2026-11-28: a tight near plane cuts the subject for an eye nearer than the page camera)
    glLimit: 0,         // TEST ONLY: > 0 stands in for the surface's size limit (WebGL or WebGPU) in realSizeFor
    gpuDepthRange: true, // TEST ONLY (A/B): false hands a WebGPU engine the runtime's GL-clip projection as is (no surface.toClip)
    gpuVerified: null,   // TEST ONLY: overrides three-adapter's GPU_VERIFIED (case three-webgpu-newer: a revision above it still converts, with the note)
    gpuUnannounced: true, // a WebGPURenderer whose build never announces its revision: converted on the driver's hooks alone (v0.8.3 off: the blank left eye; v0.9.1 on, fixed by gpuEyeFb); false = 2D with the reason
    gpuEyeFb: true,      // WebGPURenderer (r18x, _quadCache): a frame-buffer target per eye (three-adapter eyeFrameBuffer); false shares three's one (A/B)
    replayViewport: true, replayByFrame: true, // idle replays: each pass with the viewport it ran with; the page's last paint, in its own order
    gpuClearFix: true,   // TEST ONLY (A/B): false draws three's WebGPURenderer eye pair on its direct (no frame-buffer target) path without the eye-1 clear fix (three-adapter eyeBegin)
    pcFootprint: true,  // TEST ONLY (A/B): false leaves the PlayCanvas gsplat footprint shaders (GLSL and WGSL) unpatched
    pcPostEffects: true, // TEST ONLY (A/B): false keeps a PlayCanvas camera with legacy post effects (camera.postEffects) 2D; 'unsplit' converts it with ONE chain over the pair (v0.7.9 runs the chain per eye)
    bindAfterCommit: true, // TEST ONLY (A/B): false creates the layer in the flip task, as v0.7.9 did (one stretched frame at go-live on the panel, #339)
    pcCameraFrame: true, // TEST ONLY (A/B): false leaves a PlayCanvas CameraFrame UNSPLIT under xrViews (both views through one post chain over the pair)
    chainMirror: true,   // TEST ONLY (A/B): false skips the three.js post-chain mirror probe (a chain that flips the picture left-right is then drawn pseudoscopic); 'force' draws every chain's eyes mirrored, whatever the probe found (dev, live: __dxrAuto3D.set('chainMirror', 'force'))
    pcTaaJitter: true,  // TEST ONLY (A/B): false applies no TAA jitter to the eye projections of a split CameraFrame
    pcCanvasTrap: true, // TEST ONLY (A/B): false lets a PlayCanvas page's own canvas.width / height writes through while converted
    bjsPostFx: true,    // TEST ONLY (A/B): false keeps a Babylon.js camera with post-processes 2D (true: the engine cascades the chain to the eye cameras)
    bjsWebGPU: true,    // TEST ONLY (A/B): false keeps a Babylon.js WebGPU engine 2D
    bjsEyeTarget: true, // TEST ONLY (A/B): false lets Babylon eyes draw straight into their halves (no eye target + pass)
    bjsIblHistory: true, // TEST ONLY (A/B): false leaves Babylon IBL shadows' accumulation history copied once per frame (the right eye's then mismatches its velocity)
    bjsCustomRT: true,  // TEST ONLY (A/B): false leaves a Babylon.js scene's customRenderTargets drawn once per frame from the page camera (not again per eye)
    bjsCustomRTOwnView: true,  // TEST ONLY (A/B): false draws every such target again per eye, even one drawn from a view of its own the same for both eyes (v0.7.1)
    bjsGBuffer: true,   // EXPERIMENTAL (Babylon.js): true draws the geometry buffer again for the right eye; false keeps a scene with one 2D; 'shared' (TEST ONLY, A/B) converts it without the second draw
  };
  // Keys of the harness config that are the SITE's (the dev host applies them), not tuning.
  const SITE_KEYS = ['v', 'enabled', 'decision', 'depth', 'depths', 'rig', 'convScale', 'hud'];
  const T = { ...TUNING };
  if (cfg.dev && cfg.test && typeof cfg.test === 'object') {
    for (const k of Object.keys(cfg.test)) if (!SITE_KEYS.includes(k)) T[k] = cfg.test[k];
  }
  // prefers-reduced-motion: no depth fade, but 1 ms, never 0 — rampMs 0 skips the turn-off's
  // out-cover (turnOff), and the raw side-by-side flash comes back (risk R5).
  const RAMP_MS = T.rampMs;
  const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  const applyMotion = () => { T.rampMs = reducedMotion && reducedMotion.matches ? 1 : RAMP_MS; };
  applyMotion();
  if (reducedMotion && reducedMotion.addEventListener) reducedMotion.addEventListener('change', applyMotion);

  // ------------------------------------------------------------ the site (this document's copy)
  // What the host decided for this site, and what the user changes here. Written back through
  // cap.save (the host validates and keys it); never read back from the page.
  const cd = cfg.depths || {};
  const site = {
    decision: cfg.decision === 'allow' || cfg.decision === 'offer' ? cfg.decision : 'block',
    depths: { camera: cd.camera > 0 ? cd.camera : DEFAULT_DEPTH.camera, display: cd.display > 0 ? cd.display : DEFAULT_DEPTH.display },
    // The user's choice of style for the site, or 'auto' while there is none (the host passed no rig,
    // or one it does not know): then decideAutoRig picks the rig per activation (v0.7.13).
    rigChoice: cfg.rig === 'display' || cfg.rig === 'camera' ? cfg.rig : 'auto',
    rig: cfg.rig === 'display' ? 'display' : 'camera', // the ACTIVE rig (rigMode)
    convScale: typeof cfg.convScale === 'number' && cfg.convScale > 0 ? Math.min(CONV_SCALE_MAX, Math.max(CONV_SCALE_MIN, cfg.convScale)) : 1,
  };
  // "Just this time" (setEnabled(v, { remember: false })): true / false overrides the decision for
  // this document only; null follows it.
  let once = null;
  const on = () => (once !== null ? once : site.decision === 'allow');
  const save = (partial) => { try { cap.save(partial); } catch (e) { warnOnce('save', 'could not save the site setting', e); } };

  // ------------------------------------------------------------ small helpers
  const info = (...a) => console.info(TAG, ...a);
  const warned = new Set();
  const warnOnce = (key, ...a) => { if (!warned.has(key)) { warned.add(key); console.warn(TAG, ...a); } };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const now = () => performance.now();
  const desc = (el) => {
    if (!el || !el.tagName) return String(el);
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.');
    return s;
  };
  const HAS_RIG = 'setViewRig' in window.XRDisplayLayer.prototype;
  const surfaces = dxrSurface({ warnOnce }); // the per-graphics-API seam (surface.js)
  // Snapshotted by the sentinel before any page script could patch them (risk R4).
  const CANVAS_W = S.intrinsics.canvasWidth;
  const CANVAS_H = S.intrinsics.canvasHeight;
  const realW = (c) => CANVAS_W.get.call(c);
  const realH = (c) => CANVAS_H.get.call(c);

  // ------------------------------------------------------------ document-level state
  const tracked = [];           // WeakRef<state>, for state() and the HUD
  let gl = null;                // the GL-level fallback adapter (gl-adapter.js), once the parts are made
  let resumeUntil = 0, resumeTimer = 0; // the switch back on, on a page that was live (T.resumeMs)
  let owner = null;             // the one canvas converted (or converting) — one inline-3D session per document
  let lastTarget = null;        // the last canvas we converted: the chip keeps pointing at it after release
  let candidate = null;         // while OFF (offer / block in dev): a canvas that would convert — the chip's target
  // THE WINDOW IS IN 2D (v0.9.7). The browser's window 2D/3D command (Ctrl+Shift+2 / 3, "3D in this window") stops
  // weaving this window and says so on the session: 'renderingmodechange', with the 1-view mode active in
  // getRenderingModes(). A converted canvas is then a side-by-side store nobody weaves, so it goes back to the
  // page's own mono picture (the staged turn-off) and its session ends; nothing converts until the mode changes
  // again. That change is heard by a watch session of the core's own (enterFlat, openWatch).
  let winFlat = null;           // { session, canvas, layer, st, at, tries } while the window is in 2D (session: the watch session)
  let foreign = null;           // why we stood down for good in this document (the page owns inline-3D / XR)
  const engines = [];           // adapter names, for the HUD / console

  // ------------------------------------------------------------ coexistence with Convert to 3D (lift)
  // The browser's "Convert to 3D" (lift) runs in an isolated world that shares the DOM, so DOM
  // attributes are the contract between the two features, one in each direction:
  //
  // OUT: MARKER on the canvas element we convert, from the claim (activate(): before its store first
  // becomes side-by-side, so it covers 'converting' and the go-live cover) until its store is mono
  // again and the layer is released (stand() / release()). Set and removed ONLY by claim() /
  // unclaim(), which also own `owner`, so the two cannot drift. Output only: no code here reads it.
  // Lift tests it by PRESENCE. Its name has no '-' suffix, so no `[data-dxr-auto3d-…]` rule of ours
  // matches it (and nothing of ours uses a prefix selector).
  //
  // IN: a canvas that carries (or has an ancestor that carries) any of LIFT_MARKERS is never
  // converted; one that becomes lifted while live goes back to 2D the normal way (turnOff). Tested by
  // PRESENCE (any value: 'off' too). `dxr-lift` (browser patch 0328) is what the native live path
  // puts on a <video> ('auto' live, 'off' while explore owns the pixels; removed on the second
  // Convert to 3D and on Exit). A lifted <img> / <canvas> source carries no attribute today, and
  // Convert to 3D is not offered on canvases (browser v1.2.x), so this check is forward-looking: it
  // fires only when a page puts `dxr-lift` on a canvas or a container, where staying 2D is right.
  // Not `data-inline3d-lift`: a SIBLING host, not an ancestor, to be replaced by a marker on the
  // source when canvas lift returns.
  const MARKER = 'data-dxr-auto3d';
  const LIFT_MARKERS = ['dxr-lift'];
  const ATTR = S.intrinsics.attr;
  function claim(st) {
    owner = st; lastTarget = st;
    if (!st.marked) { st.marked = true; try { ATTR.set.call(st.canvas, MARKER, 'live'); } catch (e) { /* ignore */ } }
  }
  function unclaim(st) {
    if (owner === st) owner = null;
    if (st.marked) { st.marked = false; try { ATTR.remove.call(st.canvas, MARKER); } catch (e) { /* ignore */ } }
  }
  // The lift marker on the element or an ancestor (across shadow roots), or null.
  function liftedBy(el) {
    for (let e = el; e;) {
      if (e.nodeType !== 1) { e = e.host || null; continue; } // a ShadowRoot -> its host; the Document -> done
      for (const n of LIFT_MARKERS) if (ATTR.has.call(e, n)) return n;
      e = e.parentNode;
    }
    return null;
  }
  // This canvas is lifted: leave it alone (sticky for the document, until the user turns auto-3D on
  // again: setEnabled). One console line per canvas; the status is 'standdown' (reason 'lifted').
  function refuseLifted(st, n) {
    if (st.lifted) return;
    st.lifted = n;
    info(`not converting ${desc(st.canvas)}: element is lifted (Convert to 3D, [${n}])`);
    if (candidate === st) candidate = null;
    notify();
  }

  // ------------------------------------------------------------ navigator.xr: yield to the page
  // The requestSession wrapper lives in the sentinel (risk R3: a page may ask for inline-3d before
  // the core exists). Our own requests go straight to the captured original through S.xrRequest, so
  // the wrapper only ever sees the page's (or the immersive shim's). The sentinel calls yieldTo on
  // every such request (wired at the end of dxrCore, with a catch-up for one made before we loaded).
  const xrRequest = S.xrRequest;
  function yieldTo(reason) {
    if (!foreign) { foreign = reason; info('standing down for this document:', reason); standDownForGood(); }
    if (owner) stand(owner, reason);
    notify();
  }

  // ------------------------------------------------------------ ADAPTER CONTRACT
  // newState(engine, canvas, ad) returns the per-canvas state `st`. The adapter keeps its own
  // fields on `st` too. `ad` implements (all called with st):
  //   label()                  -> string for the console ("three.js r180")
  //   unqualified()            -> null, or why this canvas is not converted YET (re-asked ~2/s)
  //   hasCamera()              -> is there a camera to drive the rig from
  //   depthRange()             -> { near, far } of the page camera
  //   rigFov()                 -> vertical FOV (radians) of the page camera, zoom included
  //   sampler()                -> convergence sampler (see estimateSubjectDistance) or null
  //   fakeViewParams()         -> { near, far, t, aspect } (TEST ONLY fake views)
  //   beforeActive()           -> e.g. virtualise canvas.width (runs before st.active = true)
  //   afterActive()            -> resize the store to st.R, bind the per-eye path
  //   firstDraw()              -> repaint NOW (a resize just cleared the store)
  //   redraw()                 -> per session frame: redraw / replay so the tile is drawn every frame
  //   restore(wasLive)         -> undo afterActive/beforeActive (stand-down); returns true when the
  //                               mono frame is already drawn, else calls core.monoDrawn(st) once it is
  //   flipIdle()               -> the armed canvas has not drawn for 250 ms: draw + flip now
  //   wake()                   -> re-enabled: draw one mono frame now, so a render-on-demand page
  //                               reaches considerActivation without waiting for input
  //   target()                 -> the page's explicit convergence target in world space
  //                               ({ x, y, z, via }) or null (controls .target, an orbit script, lookAt)
  //   followItems(st, cb)? / followItem(st, key)? -> OPTIONAL (v0.9.10): the things a camera could follow: each
  //                               { key, x, y, z, r, skinned, name } (world centre, radius); followItem reads one again,
  //                               null once it is hidden or removed. See followTick.
  //   walkControls()?          -> OPTIONAL (v0.7.12): a string naming first-person / fly controls on the
  //                               page camera (the open-scene walk signal), or null
  //   world()?                 -> OPTIONAL (v0.8.4): a string when the adapter KNOWS the scene is a world
  //                               the camera moves through (the globe part: a tiled globe / map), or null.
  //                               The open scene then latches at once with that reason (fixed focus, real
  //                               scale, camera rig: one rig per page), with no estimator and no object test
  //   coreSet(s, ref)?         -> OPTIONAL: the subject's surface points (objectVerdict, coreGlass), or null
  //   sceneEmpty(st)?          -> OPTIONAL: the last coreSet read found nothing but, at most, a floor or a backdrop
  //   nearSet(st, s)?          -> OPTIONAL: real points of a WORLD (nearGuardK), { parts: [{ pts, k, stride, m }] } or null
  //   surfacePending()?        -> OPTIONAL (v0.9.2): true while that surface read is still under way; the
  //                               strict object test then holds its verdict past T.settleMaxMs (T.settleHoldMs)
  //   cameraStillMs()?         -> OPTIONAL (v0.9.2): how long the page camera has been still; the object test waits
  //                               for T.settleMs of it (as for a moving target)
  //   inferredTarget()?        -> OPTIONAL (v0.9.2): true when target() is inferred, not the page's own: the object
  //                               test then measures at the depth of the read surface (objectVerdict)
  //   describe()             -> { page, real } for state()
  //   surface()                -> the canvas's graphics-API SURFACE (surface.js): core.surfaces.gl(gl) or
  //                               core.surfaces.gpu({ device, context, flush, alphaMode }), or null while
  //                               there is none yet. It owns everything API-specific: the size limit, the
  //                               out-cover read-back, the flush before a read, and toClip() (the eye
  //                               projection the engine gets: WebGPU clip z is 0..1, the runtime's is GL's
  //                               -1..1). The core caches it on st.surf (surfaceOf).
  //   coverAfterDraw           -> true when the engine draws on its own tick: the adapter then calls
  //                               core.takeOutCover(st) right after that draw
  // and calls core.drew(st) after every draw / replay on the live SBS store (the first one starts
  // the no-views timer).
  function newState(engine, canvas, ad) {
    // An engine adapter claiming a canvas the GL-level adapter is watching: the GL-level one backs off.
    if (engine !== 'WebGL' && gl) { try { gl.yieldCanvas(canvas); } catch (e) { /* ignore */ } }
    const st = {
      engine, canvas, ad,
      active: false, pending: false, armed: null, binding: null, tries: 0, nextTry: 0, lastWhy: null, flatReason: null,
      session: null, ref: null, layer: null, layerAt: 0, rig: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
      V: [0, 1].map(() => ({ proj: new Float32Array(16), pose: new Float32Array(16) })),
      haveViews: false, near: NaN, far: NaN, R: null,
      conv: { d: 0, src: 'estimator', via: null }, cover: null, savedStyle: null, displayOk: null,
      releasing: null, wakeOnRelease: false, eyeBack: 0, rigs: null, piv: null,
      lastTwoAt: 0, noDisplay: false, nd: false, eyesOn: false, twoRun: 0, shortRun: 0,
      stats: { calls: 0, stereo: 0, flat: 0, flatAfterEyes: 0, replays: 0, resizes: 0, xrFrames: 0, twoView: 0, shortView: 0 },
    };
    tracked.push(new WeakRef(st));
    return st;
  }
  // Does an adapter other than `except` track this canvas? (the GL-level fallback never takes one)
  function claims(canvas, except) {
    for (const w of tracked) { const st = w.deref(); if (st && st.canvas === canvas && st.engine !== except && !st.dead) return true; }
    return false;
  }
  // A canvas an adapter can see but will never drive (a three.js WebGPURenderer of an unverified revision): a state that only
  // carries its flat reason, for statusOf() (the host's 'flat' report), the chip and the HUD. Nothing
  // on the page is wrapped, and nothing ever calls considerActivation on it. Its `ad` is a stub, so
  // the loops over `tracked` (setEnabled's wake, the dev state()) find nothing to draw or describe.
  function noteFlat(engine, canvas, reason) {
    const st = newState(engine, canvas, { label: () => engine, unqualified: () => reason, describe: () => ({ page: null }) });
    st.flatReason = reason;
    info(`${engine} canvas ${desc(canvas)} stays 2D:`, reason);
    notify();
    return st;
  }

  // ------------------------------------------------------------ sizing
  // st.L is what the PAGE believes: { w, h, pr } (three: CSS-ish size × pixel ratio; PlayCanvas:
  // pixels, pr 1). The eye is sized from the ELEMENT's device pixels, whatever store the page keeps
  // (P0.2: Spark's hello-world renders at pixel ratio 1 on a 2.5× panel, a 1038-px store, so a
  // store-sized eye was 519x703 — "a little low res"): eyeW = CSS width × min(devicePixelRatio,
  // maxEyeDpr) × eyeScale (0.5), eyeH = CSS height × the same ratio, i.e. the SBS store is the
  // element's full device size (hello-world: eye 1298x1758, as a three.js page at setPixelRatio(2.5)).
  // The page keeps seeing its own mono store (the adapters virtualise it; restore() puts it back).
  // With no layout box (not rendered), the page's store stands in.
  // Then ONE factor for both axes (v0.7.11; the eye keeps the SBS aspect, its store pixels keep their
  // shape): the smallest of the zero-copy width cap (maxSbsWidth / 2 per eye), the context's limits on
  // each axis (surface.limit(): WebGL's MAX_TEXTURE_SIZE / MAX_RENDERBUFFER_SIZE / MAX_VIEWPORT_DIMS,
  // WebGPU's device maxTextureDimension2D; a 2× wide store is over them on many Android GPUs) and
  // Chromium's drawing-buffer area cap (maxSbsArea). Before v0.7.11 each axis was capped on its own,
  // so a capped width kept the full height: on an 8K panel at 300 % a maximised window got eyes of
  // 1536x3915, store pixels 2.5× taller than wide and 2.5× the pixels the width allows (#319,
  // arrival.space). The Babylon adapter sizes by the same rule (one factor through its hardware
  // scaling level).
  function realSizeFor(st) {
    const L = st.L, c = st.canvas;
    const cw = c.clientWidth, ch = c.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, T.maxEyeDpr);
    let eyeW, eyeH;
    if (cw > 0 && ch > 0) { eyeW = Math.max(2, Math.round(cw * dpr * T.eyeScale)); eyeH = Math.max(2, Math.round(ch * dpr)); }
    else { eyeW = Math.max(2, Math.round(L.w * L.pr * T.eyeScale)); eyeH = Math.max(2, Math.round(L.h * L.pr)); }
    if (st.lim === undefined) {
      const sf = surfaceOf(st);
      if (sf) st.lim = sf.limit(); // cached per canvas: a context's limits do not change
    }
    const lim = T.glLimit > 0 ? T.glLimit : st.lim || Infinity;
    return fitEyes(eyeW, eyeH, lim);
  }
  // The eye pair wanted (eyeW x eyeH each, side by side) fitted by one factor into the width cap, the
  // limit on each axis and the area cap; floored, so it never rounds back over a cap.
  function fitEyes(eyeW, eyeH, lim) {
    const maxW = Math.min(T.maxSbsWidth, lim);
    const s = Math.min(1, maxW / (2 * eyeW), lim / eyeH, Math.sqrt(T.maxSbsArea / (2 * eyeW * eyeH)));
    if (s < 1) {
      eyeW = Math.max(2, Math.min(Math.floor(eyeW * s + 1e-9), Math.floor(maxW / 2)));
      eyeH = Math.max(2, Math.min(Math.floor(eyeH * s + 1e-9), Math.floor(lim)));
    }
    return { eyeW, eyeH, W: 2 * eyeW, H: eyeH };
  }
  // The page's view of canvas.width / height stays the mono store it would have made. Reads and
  // writes made while st.depth > 0 (the adapter's own calls into the engine) see the real store.
  function virtualizeCanvas(st, onWrite) {
    const c = st.canvas;
    const def = (prop, D, isW) => Object.defineProperty(c, prop, {
      configurable: true, enumerable: true,
      get() { return st.depth > 0 ? D.get.call(this) : Math.floor((isW ? st.L.w : st.L.h) * st.L.pr); },
      set(v) {
        if (st.depth > 0) { D.set.call(this, v); return; }
        warnOnce('rawsize', `the page wrote canvas.${prop} directly; mapped onto the side-by-side store`);
        if (isW) st.L.w = v / (st.L.pr || 1); else st.L.h = v / (st.L.pr || 1);
        onWrite();
      },
    });
    def('width', CANVAS_W, true);
    def('height', CANVAS_H, false);
  }
  function unvirtualizeCanvas(st) { try { delete st.canvas.width; delete st.canvas.height; } catch (e) { /* ignore */ } }
  // The canvas's surface (see the contract), cached once the adapter has one; its API for messages.
  const apiName = (sf) => (!sf ? 'the canvas' : sf.kind === 'webgpu' ? 'WebGPU' : 'WebGL');
  function surfaceOf(st) {
    if (!st.surf) { let s = null; try { s = st.ad.surface ? st.ad.surface(st) : null; } catch (e) { s = null; } st.surf = s || null; }
    return st.surf;
  }

  // The page's elements in front of the canvas (hit order) at its centre and quarter points; ours
  // (cover, chip, HUD) left out.
  function overCanvas(canvas) {
    const chain = new Set(), out = new Set();
    for (let n = canvas; n; n = n.parentNode || n.host) chain.add(n);
    let r = null;
    try { r = canvas.getBoundingClientRect(); } catch (e) { return []; }
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
      let L = [];
      try { L = document.elementsFromPoint(r.left + r.width * fx, r.top + r.height * fy); } catch (e) { L = []; }
      for (const e of L) {
        if (chain.has(e)) break;
        let ours = false;
        try { for (const at of e.attributes) if (at.name.startsWith('data-dxr-auto3d')) { ours = true; break; } } catch (e2) { ours = false; }
        if (!ours) out.add(e);
      }
    }
    return [...out];
  }
  // After a canvas the browser would not weave: watch the elements that lay over it, and try again when
  // one of them is no longer there (on a timer: the page may not be drawing). At most 4 times per
  // canvas, for 2 minutes each.
  function waitUncovered(st, els) {
    if (st.occl) clearInterval(st.occl.id);
    st.occlTries = (st.occlTries || 0) + 1;
    if (st.occlTries > 4) { st.occl = null; return; }
    const o = (st.occl = { els, id: 0, t0: now() });
    o.id = setInterval(() => {
      if (st.occl !== o) { clearInterval(o.id); return; }
      const cur = new Set(overCanvas(st.canvas));
      const gone = o.els.some((e) => !cur.has(e));
      if (!gone && now() - o.t0 < 120000) return;
      clearInterval(o.id); st.occl = null;
      if (gone && on() && !owner && !st.active && !st.pending) { info(`the canvas is uncovered: trying 3D again on ${desc(st.canvas)}`); st.nextTry = 0; st.tries = 0; wake(st); }
    }, 500);
  }

  // ------------------------------------------------------------ activation
  function considerActivation(st) {
    const t = now();
    guard.draw(st, t); // the page's 2D rate (the frame-rate guard's baseline)
    if (!on()) { if (!foreign && !owner) considerCandidate(st); return; }
    if (foreign || owner || winFlat || guard.tripped || guard.retrying || st.lifted) return;
    if (t < st.nextTry) return;
    st.nextTry = t + 500;
    if (S.optedOut()) { standDownForGood(); notify(); return; } // <meta name="displayxr-auto3d" content="off">
    const lf = liftedBy(st.canvas); // Convert to 3D took it (first conversion, a chip click, the guard's retry)
    if (lf) { refuseLifted(st, lf); return; }
    const why = st.ad.unqualified(st);
    if (why) {
      if (why !== st.lastWhy) { st.lastWhy = why; info('not converting', desc(st.canvas), 'yet:', why); }
      return;
    }
    activate(st);
  }
  // While OFF nothing converts, but the chip still needs a canvas to offer 3D on (offer mode, and
  // the 'off' pill in dev): the same qualification, throttled the same way, on its own clock.
  function considerCandidate(st) {
    const t = now();
    if (t < (st.candAt || 0)) return;
    st.candAt = t + 500;
    const lf = st.lifted || liftedBy(st.canvas);
    if (lf && !st.lifted) refuseLifted(st, lf); // never offered: a click would convert a lifted canvas
    const ok = !lf && !st.ad.unqualified(st);
    const next = ok ? st : candidate === st ? null : candidate;
    if (next !== candidate) { candidate = next; notify(); }
  }
  // Where the canvas is: in the document, big enough, on screen.
  function canvasPlacement(c) {
    if (!c.isConnected) return 'canvas is not in the document';
    const rect = c.getBoundingClientRect();
    if (rect.width < T.minCssPx || rect.height < T.minCssPx) return `canvas is small (${rect.width | 0}x${rect.height | 0} CSS px)`;
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return 'canvas is off screen';
    return null;
  }
  // woven-canvas rules, rule 7: a render surface on the canvas or on any ancestor breaks the join.
  function cssEffect(canvas) {
    for (let e = canvas; e && e.nodeType === 1; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (parseFloat(s.opacity) < 1) return `opacity ${s.opacity} on ${desc(e)}`;
      if (s.filter && s.filter !== 'none') return `filter on ${desc(e)}`;
      if (s.backdropFilter && s.backdropFilter !== 'none') return `backdrop-filter on ${desc(e)}`;
      const mask = s.maskImage || s.webkitMaskImage;
      if (mask && mask !== 'none') return `mask on ${desc(e)}`;
      if (s.clipPath && s.clipPath !== 'none') return `clip-path on ${desc(e)}`;
      if (s.mixBlendMode && s.mixBlendMode !== 'normal') return `mix-blend-mode on ${desc(e)}`;
      if (e === canvas && ((s.borderRadius && s.borderRadius !== '0px') || (s.boxShadow && s.boxShadow !== 'none'))) return 'border-radius / box-shadow on the canvas';
    }
    return null;
  }
  async function activate(st) {
    claim(st); st.pending = true; st.lastWhy = null; st.tries++;
    info('converting', desc(st.canvas), `(${st.ad.label(st)})`);
    notify();
    let session = null;
    try {
      session = await xrRequest('inline-3d');
      if (!st.pending || foreign || !on()) { try { session.end(); } catch (e) { /* ignore */ } return; }
      const lf = liftedBy(st.canvas); // lifted while the session was being granted: nothing resized yet
      if (lf) { try { session.end(); } catch (e) { /* ignore */ } refuseLifted(st, lf); stand(st, 'the element was lifted (Convert to 3D)'); return; }
      st.session = session;
      st.ref = await session.requestReferenceSpace('viewer');
      session.addEventListener('end', () => { if (st.session === session) stand(st, 'the inline-3d session ended'); });
      session.addEventListener('renderingmodechange', () => modeChanged(st, session));
      st.armed = { at: now() };
      // Flip on the page's next draw, in its own task (the mono frame it just drew is the cover). A
      // render-on-demand page may not draw again, so flip from here after a short wait if it does not.
      setTimeout(() => { if (st.armed) st.ad.flipIdle(st); }, 250);
    } catch (e) {
      warnOnce('session', 'inline-3d session refused — staying 2D:', e && e.message);
      if (session) { try { session.end(); } catch (e2) { /* ignore */ } }
      st.pending = false; unclaim(st);
      st.nextTry = now() + 10000;
      notify();
    }
  }
  // Called by the adapter in the task that just drew the page's mono frame.
  function flip(st) {
    const ad = st.ad;
    // An async surface (WebGPU) reads the go-live cover back first: this mono frame starts the read,
    // and the flip happens on the first mono frame drawn after it landed (the cover is then one frame
    // old: a still either way). The page keeps drawing mono meanwhile; a page that does not is asked
    // for one more frame (flipIdle) when the read lands.
    const sf = surfaceOf(st);
    if (sf && sf.async && st.armed) {
      const a = st.armed;
      if (!a.pre) {
        a.pre = makeCover(st, false, true) || { el: null, ready: Promise.resolve() };
        a.pre.ready.then(() => { a.pre.done = true; if (st.armed === a) { try { ad.flipIdle(st); } catch (e) { /* the 250 ms flipIdle still runs */ } } });
        return;
      }
      if (!a.pre.done) return;
    }
    const pre = st.armed && st.armed.pre;
    st.armed = null;
    st.reHold = !!st.wasLive; // (T.reHoldMs)
    dropCover(st);
    if (pre && pre.el) { insertCover(st.canvas, pre.el); st.cover = { el: pre.el, fixed: pre.fixed }; } // read back one frame ago (above)
    else makeCover(st);       // the mono frame just drawn, over the canvas, until the join (rule 5)
    ad.beforeActive(st);
    st.active = true; st.pending = false;
    promote(st);
    ad.afterActive(st);
    const dr = depthRangeFor(st);
    st.near = dr.near; st.far = dr.far;
    try { st.session.updateRenderState({ depthNear: dr.near, depthFar: dr.far }); } catch (e) { /* ignore */ }
    st.rigScale = null; st.follow = null; st.convGlide = null; st.convOffSince = 0; st.rigScaleWait = null; st.rigDecided = false; st.lateSubject = false; st.rigSwitch = null; st.glass = null; st.dp0 = 0; st.eyeK = 1; st.morph = null; st.anchorW = 1; // a new activation decides the rig's scale again (setScaleOnce)
    // ONE RIG DECISION PER PAGE (v0.9.0): the object test's verdict is the page's, not the activation's. A turn-off and
    // on (Ctrl+Alt+3) keeps it, so the switch back is decided exactly as before (the same rig, its glass read from the
    // set the verdict froze) instead of a fresh test on whatever the page shows then: before, the return re-ran it,
    // the glass waited for a new read and the rig could come back as the other one.
    if (!(st.verdict && st.verdict.done)) { st.verdict = null; st.objLike = false; }
    estimateConvergence(st, true);
    st.piv = null; // the display rig's pivot re-anchors on the page camera's axis (pivotOffset)
    buildRig(st, ad.rigFov(st));
    st.layer = null; st.layerAt = 0; st.coverDropAt = 0;
    st.stereo0 = st.stats.stereo; st.coverForced = false; // this activation's first stereo frame (status, forced cover)
    st.drawnAt = 0; // the no-views timer starts at the first draw / replay on the SBS store after the layer (drew())
    st.displayOk = null;
    st.lastTwoAt = 0; st.noDisplay = false; st.nd = false; st.eyesOn = false; st.twoRun = 0; st.shortRun = 0;
    st.rampK = T.rampMs > 0 ? 0 : 1; st.ramp = null; // flat under the cover; fades in once it drops
    if (!st.cover && st.rampK < 1) startRamp(st, 1);
    if (T.noLayer) {
      // TEST ONLY: everything but the weave binding, so a 2D instance shows the raw pair. No layer means
      // no session frames, so seed the fake eyes here and lift the cover on a timer — the canvas then
      // shows the raw side-by-side pair a 2D instance can screenshot.
      st.layerAt = now();
      guard.onFlip(st);
      if (T.fakeViews) { fakeViews(st); st.haveViews = true; }
      setTimeout(() => dropCover(st), T.holdMs);
    }
    else if (T.bindAfterCommit === false) { makeLayer(st); if (!st.active) return; } // TEST ONLY: v0.7.9's order
    else bindLayer(st); // once the side-by-side store and the cover are committed (#339)
    const session = st.session;
    const loop = (t, f) => {
      if (!st.active || st.session !== session) return;
      try { session.requestAnimationFrame(loop); } catch (e) { return; }
      onSessionFrame(st, f);
    };
    session.requestAnimationFrame(loop);
    ad.firstDraw(st);
    try { S.settle(st.canvas); } catch (e) { /* the sentinel's search is best-effort */ }
    info(`live on ${desc(st.canvas)}: SBS ${st.R.W}x${st.R.H} (eye ${st.R.eyeW}x${st.R.eyeH}), rig ${HAS_RIG ? rigMode() + (site.rigChoice === 'auto' ? ' (automatic: decided with the scale)' : '') : 'display (no setViewRig)'},`,
      `convergence ${st.conv.d.toPrecision(3)} units (${convText(st)}), depth ${depthOf()}`);
    st.convLogged = { d: st.conv.d, src: st.conv.src, via: st.conv.via }; st.convPrev = st.conv.d;
    notify();
  }
  // The layer is created only once the side-by-side store AND the go-live cover have been COMMITTED:
  // a frame drawn on the SBS store, then two animation frames (#339). new XRDisplayLayer() reaches the
  // browser on its own channel, ahead of the task's commit (as layer.close() does at the stand), and a
  // canvas the page has had for a while is joined at once. Created in the flip task, the browser could
  // weave the frame committed before it: the page's MONO picture, with no cover over it yet. Woven as a
  // pair, each eye got half of it at twice the width: one horizontally stretched frame on the panel at
  // go-live (three.js keyframes, the PlayCanvas car configurator). Until then the session runs and the
  // adapter draws the flat pair under the cover; the cover hold, the no-views timer and the guard all
  // count from the layer, as before. A page that draws nothing gets its layer after bindMaxMs anyway.
  function bindLayer(st) {
    const session = st.session, b = (st.binding = { drawn: false, frames: 0, at: now() });
    const step = () => {
      if (st.binding !== b) return;
      if (!st.active || st.session !== session) { st.binding = null; return; }
      if ((b.drawn && ++b.frames >= 2) || now() - b.at >= T.bindMaxMs) { st.binding = null; makeLayer(st); return; }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function makeLayer(st) {
    const rig = buildRig(st, st.ad.rigFov(st));
    try {
      st.layer = new XRDisplayLayer(st.session, st.canvas, HAS_RIG ? { viewRig: { ...rig } } : { virtualDisplayHeight: 0.24 });
    } catch (e) {
      warnOnce('layer', 'new XRDisplayLayer() failed — staying 2D', e);
      stand(st, 'XRDisplayLayer refused the canvas');
      st.nextTry = Infinity;
      return;
    }
    st.layerAt = now(); st.coverDropAt = 0;
    guard.onFlip(st);
    st.drawnAt = 0; // the no-views timer starts at the first draw / replay on the SBS store from here
    if (!T.fakeViews) probeDisplay(st, st.layer); // fakeViews (tests) run where there is no display on purpose
    modeChanged(st, st.session); // a window already in 2D when the page went live
    notify();
  }
  // Back to 2D. Two orders:
  //
  //  - immediate (the default): the layer and the session go at once. Used when the page needs the
  //    session back (it asked for inline-3D / WebXR itself), the canvas or the document is going
  //    away, or nothing was woven (no display, never live).
  //  - staged (opts.staged, a LIVE canvas that stays on screen: the site turned off, the camera
  //    switched, no eyes): MONO FIRST, RELEASE AFTER. The store goes back to its mono size and a
  //    mono frame is drawn while the layer is still bound; the layer is closed and the session ended
  //    only on the second animation frame after that frame was drawn, i.e. once it has been
  //    committed. Closing first would let the browser stop weaving (layer.close() reaches it on its
  //    own channel) while the last COMMITTED frame is still the side-by-side pair: that pair, unwoven,
  //    is the raw-SBS flash (woven-canvas rules §1). With this order the frames around the switch are
  //    either the woven pair or the page's own mono pixels. The one in-between frame, a mono store
  //    under a still-bound layer, is withheld by the browser (its resource changed, so it cannot
  //    join: the page's pixels, i.e. mono) rather than woven. The join-window cover, if still up,
  //    stays until the release.
  function stand(st, reason, opts) {
    if (st.releasing) { release(st); return; } // a second stand while one is staged: finish it now
    const was = st.active || st.pending || !!st.armed;
    const wasLive = st.active; // only a live canvas was resized to the SBS store
    st.active = false; st.pending = false; st.armed = null; st.binding = null;
    st.haveViews = false;
    const staged = !!(opts && opts.staged) && wasLive && !!st.layer && !!st.session && st.canvas.isConnected;
    if (staged) {
      const rel = (st.releasing = { at: now(), drawn: false, frames: 0 });
      let drew = false;
      try { drew = st.ad.restore(st, true) === true; } catch (e) { drew = true; }
      if (drew) rel.drawn = true;
      const step = () => {
        if (st.releasing !== rel) return;
        if (rel.drawn && ++rel.frames >= 2) { release(st); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
      setTimeout(() => { if (st.releasing === rel) release(st); }, T.releaseMaxMs); // a page that stopped drawing
    } else {
      closeLayer(st);
      st.ad.restore(st, wasLive);
      unpromote(st);
      dropCover(st);
      unclaim(st); // the store is mono and the layer gone: the marker goes last
    }
    if (was) info('back to 2D:', reason);
    notify();
  }
  function closeLayer(st) {
    if (st.layer) { try { st.layer.close(); } catch (e) { /* ignore */ } st.layer = null; }
    if (st.session) {
      const s = st.session; st.session = null;
      try { s.end().catch(() => {}); } catch (e) { /* ignore */ }
    }
  }
  // Which mode is this window showing? Asked of the layer when it is made and on every 'renderingmodechange'
  // (the event carries nothing). Flat only on a positive answer: the active mode has one view AND the display
  // has a mode with two or more. A display with no 3D mode, a build without isActive, a failed read: not flat.
  async function readFlat(layer) {
    if (!layer || typeof layer.getRenderingModes !== 'function') return null;
    let modes = null;
    try { modes = await layer.getRenderingModes(); } catch (e) { return null; }
    if (!Array.isArray(modes)) return null;
    const active = modes.find((m) => m && m.isActive === true);
    if (!active || !modes.some((m) => m && m.viewCount >= 2)) return null;
    return active.viewCount === 1;
  }
  async function modeChanged(st, session) {
    if (winFlat) return; // the watch session has its own listener
    const layer = st.layer;
    if (st.session !== session || !layer) return;
    const flat = await readFlat(layer);
    if (flat !== true || winFlat || st.session !== session || st.layer !== layer) return;
    enterFlat(st);
  }
  // The window is in 2D. The page's own session ENDS, as at any stand: while a session holds the canvas the
  // browser shows its left half at twice the width (it takes the canvas for a pair), whatever the page draws
  // (panel, 2026-12-07). The change back is heard by a WATCH session on a 2x1 canvas of the core's own. That
  // canvas must be in the document and its session must run a frame loop, or the browser reports nothing for
  // it (same panel run: a detached canvas, or one without a loop, never saw the mode change). No context is
  // made on it, so it draws nothing.
  function enterFlat(st) {
    winFlat = { session: null, canvas: null, st, at: now(), tries: 0 };
    info('the window is in 2D (the browser\'s window 2D/3D switch): back to the page\'s own picture until it is 3D again');
    st.wasLive = st.wasLive || st.active;
    if (st.active) turnOff(st, 'the window is in 2D');
    else stand(st, 'the window is in 2D');
    openWatch(winFlat);
    notify();
  }
  async function openWatch(w) {
    if (winFlat !== w || w.session) return;
    const again = () => {
      // The page's session may still be ending (the fade, then the staged stand): try again. Never heard after
      // watchTries: convert again and let the next mode read decide.
      if (winFlat !== w) return;
      if (++w.tries >= (T.watchTries || 40)) { leaveFlat('the mode could not be watched'); return; }
      setTimeout(() => openWatch(w), 500);
    };
    if (owner || [...tracked].some((tw) => { const s = tw.deref(); return s && (s.session || s.releasing); })) { again(); return; }
    let session = null;
    try { session = await xrRequest('inline-3d'); } catch (e) { again(); return; }
    if (winFlat !== w || w.session) { try { session.end().catch(() => {}); } catch (e) { /* ignore */ } return; }
    let layer = null;
    const c = document.createElement('canvas');
    try {
      c.width = 2; c.height = 1;
      c.setAttribute('aria-hidden', 'true');
      c.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:1px;pointer-events:none;margin:0;padding:0;border:0';
      document.documentElement.appendChild(c);
      layer = new XRDisplayLayer(session, c, { virtualDisplayHeight: 0.24 });
    } catch (e) {
      try { c.remove(); } catch (e2) { /* ignore */ }
      try { session.end().catch(() => {}); } catch (e2) { /* ignore */ }
      again(); return;
    }
    w.session = session; w.canvas = c; w.layer = layer;
    const loop = () => { if (winFlat !== w || w.session !== session) return; try { session.requestAnimationFrame(loop); } catch (e) { /* ended */ } };
    try { session.requestAnimationFrame(loop); } catch (e) { /* ignore */ }
    const check = async () => {
      const flat = await readFlat(layer);
      if (winFlat === w && w.session === session && flat === false) leaveFlat('the display mode changed');
    };
    session.addEventListener('renderingmodechange', check);
    session.addEventListener('end', () => { if (winFlat === w && w.session === session) leaveFlat('the watch session ended'); });
    check(); // already back in 3D while the page was standing down
  }
  function closeWatch(w) {
    const ws = w.session; w.session = null;
    if (ws) { try { ws.end().catch(() => {}); } catch (e) { /* ignore */ } }
    if (w.canvas) { try { w.canvas.remove(); } catch (e) { /* ignore */ } w.canvas = null; }
    w.layer = null;
  }
  function leaveFlat(why) {
    const w = winFlat;
    if (!w) return;
    winFlat = null;
    closeWatch(w);
    info(`the window left 2D (${why}): converting again`);
    if (on() && +T.resumeMs > 0) { resumeUntil = now() + +T.resumeMs; clearTimeout(resumeTimer); resumeTimer = setTimeout(notify, +T.resumeMs + 30); }
    for (const tw of tracked) {
      const st = tw.deref();
      if (!st) continue;
      st.nextTry = 0; st.tries = 0; st.lastWhy = null;
      if (st.offTok) st.offTok = null; // a turn-off still fading does not stand any more
      if (st.releasing) st.wakeOnRelease = true; else wake(st);
    }
    // Still live (the fade to flat had not ended): fade the depth back up, as the site switch does.
    const o = owner;
    if (o && o.active && !o.releasing) {
      if (o.cover && o.cover.out) dropCover(o);
      if (!o.cover && !o.coverForced && ((o.ramp && o.ramp.to === 0) || (!o.ramp && o.rigScale && rampK(o) < 1))) { o.outCoverDue = null; startRamp(o, 1); }
    }
    notify();
  }

  // The adapter drew (or replayed) a frame on the live SBS store: starts the no-views timer once.
  function drew(st) {
    if (!st.active) return;
    if (st.binding) st.binding.drawn = true; // the SBS store holds a pair: the layer may follow (bindLayer)
    else if (!st.drawnAt) st.drawnAt = now();
  }
  // The adapter's mono frame after a staged stand has been drawn (PlayCanvas draws it on its next tick).
  function monoDrawn(st) { if (st.releasing) st.releasing.drawn = true; }
  function release(st) {
    const rel = st.releasing;
    if (!rel) return;
    st.releasing = null;
    closeLayer(st);
    unpromote(st);
    if (st.cover && st.cover.out) {
      // Held until layer.close() has landed AND the canvas has re-rastered as a plain 2D layer at its
      // mono size (the resize clears it; a cover dropped before that shows a blank, white frame).
      const c = st.cover, t0 = now(); let n = 0;
      st.cover = null;
      const tick = () => { if (++n >= 6 && now() - t0 >= (T.outHoldMs || 150)) c.el.remove(); else requestAnimationFrame(tick); }; // outHoldMs: diagnostics only (a long hold shows what the cover holds)
      requestAnimationFrame(tick);
    }
    else dropCover(st);
    unclaim(st); // mono frame drawn (restore() at the stand), layer released: the marker goes last
    info(`layer released ${Math.round(now() - rel.at)} ms after the stand (${rel.drawn ? 'mono frame drawn first' : 'no mono frame: timed out'})`);
    if (st.wakeOnRelease) { st.wakeOnRelease = false; wake(st); }
    notify();
  }
  function wake(st) {
    if (!on() || foreign || owner) return;
    try { if (st.ad.wake) st.ad.wake(st); } catch (e) { warnOnce('wake', 'could not draw a frame on re-enable', e); }
  }
  // The site switch. remember: false is "Just this time": it overrides the site decision for this
  // document only and saves nothing.
  function setEnabled(v, opts) {
    const wasOn = on();
    if (opts && opts.remember === false) once = !!v;
    else if (opts && opts.host) { once = null; site.decision = v ? 'allow' : 'block'; } // the browser's own switch (hostEnabled): it has stored the choice already
    else { once = null; site.decision = v ? 'allow' : 'block'; save({ decision: site.decision }); }
    info('auto-3D', on() ? 'ON' : 'OFF', 'for', location.origin);
    if (!on() && owner) turnOff(owner, 'turned off for this site');
    if (on() && owner) owner.offTok = null; // a turn-off still fading / covering out does not stand any more
    // Turned back on mid-fade: fade back up. Also once the fade has ENDED and the swap has not been made
    // yet (a render-on-demand page waits up to a second for a draw to take the out-cover from): with
    // the turn-off cancelled above, nothing else would bring the depth back (it stayed flat, v0.8.2).
    // And once the out-cover is up with the swap still to come (two frames and an image decode; long
    // on a slow page): the cover goes, a cut between two identical flat pictures, and the depth returns
    // (it stayed flat under the still for good, panel 2026-11-28).
    if (on() && owner && owner.active && !owner.releasing) {
      if (owner.cover && owner.cover.out) dropCover(owner);
      if (!owner.cover && !owner.coverForced &&
          ((owner.ramp && owner.ramp.to === 0) || (!owner.ramp && owner.rigScale && rampK(owner) < 1))) { owner.outCoverDue = null; startRamp(owner, 1); }
    }
    resumeUntil = 0;
    if (on() && !wasOn && +T.resumeMs > 0) {
      for (const w of tracked) { const st = w.deref(); if (st && st.wasLive && st.canvas && st.canvas.isConnected) { resumeUntil = now() + +T.resumeMs; break; } }
      if (resumeUntil) { clearTimeout(resumeTimer); resumeTimer = setTimeout(notify, +T.resumeMs + 30); } // the pill hides again if nothing came of it
    }
    if (on()) {
      // A render-on-demand page draws nothing until input, so nothing would ever reach
      // considerActivation: ask each adapter for one frame (finding 1 of the first panel run).
      for (const w of tracked) {
        const st = w.deref();
        if (!st) continue;
        st.nextTry = 0; st.tries = 0; st.lastWhy = null;
        if (!st.offTok && !st.releasing) st.lifted = null; // the user asked: look again (a canvas still lifted is refused again)
        if (st.releasing) st.wakeOnRelease = true; else wake(st);
      }
    }
    notify();
  }
  // A LIVE canvas back to 2D without a visible jump, shared by the site switch and the frame-rate
  // guard: fade to flat first (both eyes on the page camera), THEN swap to the mono canvas under the
  // out-cover (the staged stand). The swap is then between two identical pictures.
  function turnOff(st, reason) {
    const tok = (st.offTok = {});
    const go = () => { if (st.offTok === tok && owner === st) { st.offTok = null; stand(st, reason, { staged: true }); } };
    if (st.active && !st.cover && !st.releasing && T.rampMs > 0) startRamp(st, 0, go);
    else { st.offTok = null; stand(st, reason, { staged: true }); }
  }
  // Is there a display behind this layer at all? Measured on an instance with no weave slot
  // (browser#162): getDisplayInfo() resolves null and getRenderingModes() resolves []. There a
  // bound canvas is withheld from the page and never woven — a blank tile — so go back to 2D at
  // once. With a display present, keep the layer even before any eyes are tracked: the woven tile
  // is simply flat until a viewer sits down.
  async function probeDisplay(st, layer) {
    const ask = async (name) => {
      if (typeof layer[name] !== 'function') return undefined;
      try { return await layer[name](); } catch (e) { return null; }
    };
    for (const wait of [0, 1500]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (st.layer !== layer) return;
      const di = await ask('getDisplayInfo');
      const modes = await ask('getRenderingModes');
      if (di === undefined && modes === undefined) return; // no display API on this build: fall back to the eye timeout
      if (di) st.di = di; // the nominal viewer and the panel's size (anchorEyes)
      if (di || (Array.isArray(modes) && modes.length)) { st.displayOk = true; return; }
    }
    if (st.layer !== layer) return;
    st.displayOk = false;
    st.noDisplay = true; // the chip's outline "no display" pill, report { flat, no-display }
    stand(st, 'no display behind the layer (getDisplayInfo() null, no rendering modes) — is another DisplayXR Browser holding it? (browser#162)');
    st.nextTry = now() + 30000;
  }
  function promote(st) {
    // The SDK's compositing hint (inline3d.js _register): a distinct quad the weave can track.
    const c = st.canvas, s = c.style, cs = getComputedStyle(c);
    st.savedStyle = { willChange: s.willChange, transform: s.transform, pin: null };
    s.willChange = 'transform';
    if (cs.transform === 'none') s.transform = 'translateZ(0)';
    // A canvas with no CSS size is laid out at its STORE size: the SBS store (2 × the device-pixel eye)
    // would grow it on the page, and the next realSizeFor would read that. Pin its current used size
    // (the same box: no layout change) while converted; unpromote() takes the pin back out.
    const isAuto = (p) => { try { const v = c.computedStyleMap().get(p); return !!v && String(v) === 'auto'; } catch (e) { return false; } };
    const pin = {};
    if (!s.width && isAuto('width')) pin.width = s.width = cs.width;
    if (!s.height && isAuto('height')) pin.height = s.height = cs.height;
    if (pin.width || pin.height) st.savedStyle.pin = pin;
  }
  function unpromote(st) {
    if (!st.savedStyle) return;
    const s = st.canvas.style, sv = st.savedStyle;
    s.willChange = sv.willChange;
    s.transform = sv.transform;
    if (sv.pin) for (const k of ['width', 'height']) if (sv.pin[k] && s[k] === sv.pin[k]) s[k] = ''; // unless the page set its own since
    st.savedStyle = null;
  }

  // ------------------------------------------------------------ the session frame
  function onSessionFrame(st, frame) {
    const ad = st.ad;
    st.stats.xrFrames++;
    if (st.stats.xrFrames % 30 === 0 && !st.offTok && S.optedOut()) { standDownForGood(); turnOff(st, 'the page opted out (<meta name="displayxr-auto3d" content="off">)'); }
    // Convert to 3D took this canvas while it is live: back to 2D the normal way (fade, out-cover,
    // staged stand). Polled here, ~2/s, rather than by an observer: no new timer, no page-visible hook.
    if (st.stats.xrFrames % 30 === 15 && !st.offTok) { const lf = liftedBy(st.canvas); if (lf) { refuseLifted(st, lf); turnOff(st, 'the element was lifted (Convert to 3D)'); } }
    if (!st.canvas.isConnected) { stand(st, 'the canvas left the document'); return; }
    let views = null;
    try { const pose = st.ref ? frame.getViewerPose(st.ref) : null; views = pose ? pose.views : null; } catch (e) { /* no pose */ }
    const t = now();
    let two = false;
    if (views && views.length >= 2) {
      two = true;
      // COPIES: an XRView is valid only inside this callback (porting pitfall 9).
      for (let i = 0; i < 2; i++) { st.V[i].proj.set(views[i].projectionMatrix); st.V[i].pose.set(views[i].transform.matrix); }
      st.haveViews = true; st.stats.twoView++;
      anchorEyes(st); // the nominal viewer on the page camera, the scaled lean clamped (camera rig; v0.7.12)
      // How far behind the page camera the runtime put the eyes (a display rig backs them off to the
      // nominal viewing distance): the far plane is pushed out by that much so nothing new clips.
      // The display rig's pivot (pivotOffset) moves the eyes by up to |t| more.
      st.eyeBack = Math.max(0, Math.min(st.V[0].pose[14], st.V[1].pose[14])) * (st.eyeK > 0 ? st.eyeK : 1) + (st.piv ? Math.hypot(st.piv.t[0], st.piv.t[1], st.piv.t[2]) : 0);
    } else {
      st.stats.shortView++;
      if (T.fakeViews && ad.hasCamera(st)) { fakeViews(st); st.haveViews = true; two = true; }
    }
    trackEyes(st, t, two);
    // Timed from the first draw on the SBS store, not from the layer: a render-on-demand page (or
    // one busy loading) may not draw for a while after activation, and a runtime has nothing to
    // locate eyes for until the tile has content. No draw yet = no timeout (the join-window cover,
    // which only drops after a stereo frame, keeps the page's own mono picture up meanwhile).
    if (!st.haveViews && st.displayOk !== true && st.drawnAt && t - st.drawnAt > T.noViewsMs) {
      st.noDisplay = !st.lastTwoAt; // never a 2-view frame in this activation: most likely no weave slot
      stand(st, `no 2-view frame within ${T.noViewsMs} ms (nobody tracked, or this browser instance has no weave slot — browser#162)`, { staged: true });
      st.nextTry = st.tries < 3 ? t + 15000 : Infinity;
      return;
    }
    if (ad.hasCamera(st)) {
      // The depth range follows the camera (porting guide §4 — a camera's far often moves once, after load).
      const dr = depthRangeFor(st);
      if (dr.near !== st.near || dr.far !== st.far) {
        st.near = dr.near; st.far = dr.far;
        try { st.session.updateRenderState({ depthNear: dr.near, depthFar: dr.far }); } catch (e) { /* ending */ }
      }
      // The page's explicit target is cheap and followed every frame; the estimator walks the scene,
      // so it runs every 30 frames, as before — every 10 while the scale is still undecided (its
      // samples, setScaleOnce: a slow page would otherwise wait seconds per sample).
      if (!estimateConvergence(st, false, true) && st.stats.xrFrames % (st.rigScale ? 30 : 10) === 0) estimateConvergence(st, false);
      convGlideTick(st);
      try { followTick(st); } catch (e) { st.follow = null; warnOnce('follow', 'followed subject: could not read the scene', e); }
      if (!st.openLatched && st.stats.xrFrames % Math.max(1, T.walkEveryFrames | 0) === 0) walkTick(st);
      if (T.strictObject !== false && st.conv.src !== 'fixed' && !(st.verdict && st.verdict.done)) objectVerdict(st);
      if (st.stats.xrFrames % (st.verdict && st.verdict.done ? Math.max(1, T.overlayEveryFrames | 0) : 10) === 0) overlayTick(st);
      if (T.strictObject !== false && st.stats.xrFrames % 6 === 0) verdictWatch(st);
      cursorTick(st);
      tickRamp(st, t);
      tickRigSwitch(st);
      // A LIVE canvas the browser stops weaving ('withheld': a CSS effect appeared over it, its layer was
      // re-parented, the window went to a screen with no 3D) shows its raw pair: back to 2D, and try
      // again in a moment. T.withheldMs of grace covers the one-frame reports around a resize or a scroll.
      if (T.withheldMs > 0 && !st.cover && !st.releasing && st.layer) {
        let wsNow = null;
        try { if ('wovenState' in st.layer) wsNow = st.layer.wovenState; } catch (e) { wsNow = null; }
        if (wsNow !== 'withheld') st.withheldAt = 0;
        else if (!st.withheldAt) st.withheldAt = t;
        else if (t - st.withheldAt >= T.withheldMs) {
          st.withheldAt = 0;
          info(`the browser stopped weaving the canvas (withheld for ${T.withheldMs} ms): back to 2D, trying again shortly`);
          st.nextTry = now() + 3000;
          stand(st, 'the browser stopped weaving the canvas (wovenState withheld)');
          return;
        }
      }
      // Pushed every frame and before any draw: a rig drives the NEXT locate.
      if (HAS_RIG && st.layer) { try { st.layer.setViewRig(buildRig(st, ad.rigFov(st))); } catch (e) { warnOnce('rig', 'setViewRig failed', e); } }
    }
    // Redraw every frame (woven-canvas rules): the adapter replays the page's last frame when the
    // page drew nothing since the last session frame.
    ad.redraw(st);
    // The out-cover must be read in the task that drew the flat pair (preserveDrawingBuffer false):
    // three.js draws inside redraw() above (or the page drew in this same animation frame); an
    // adapter whose engine draws later, on its own tick (PlayCanvas), sets coverAfterDraw and calls
    // takeOutCover from its post-draw hook instead.
    if (st.outCoverDue && !ad.coverAfterDraw) takeOutCover(st);
    tickCover(st, t);
    guard.tick(st, t);
    chip.frame(st);
    if (st.stats.xrFrames % 20 === 0) notify();
  }

  // The two-view state, per session frame. lastTwoAt: the last 2-view frame of this activation (0:
  // none yet). eyes: the DEBOUNCED "eyes tracked" the chip's dot shows — eye tracking flips
  // isTracking 0/1 every few seconds in normal use, and a dot that followed every flip would blink.
  // Amber only after eyesOffMs continuously without 2-view frames, green after eyesOnMs with them.
  // nd: live but no display for this window (P0.2) — the layer found none (displayOk false), or no
  // 2-view frame has arrived in the coverMaxMs since the layer (a second browser instance whose
  // session got XR_ERROR_LIMIT_REACHED stays mono). The chip shows the outline pill and the core
  // reports { status: 'flat', reason: 'no-display' }; the noViewsMs stand-down is unchanged.
  function trackEyes(st, t, two) {
    if (two) {
      st.lastTwoAt = t; st.shortRun = 0;
      if (!st.twoRun) st.twoRun = t;
      if (!st.eyesOn && t - st.twoRun >= T.eyesOnMs) st.eyesOn = true;
    } else {
      st.twoRun = 0;
      if (!st.shortRun) st.shortRun = t;
      if (st.eyesOn && t - st.shortRun >= T.eyesOffMs) st.eyesOn = false;
    }
    const nd = st.active && !T.noLayer && (st.displayOk === false || (!st.lastTwoAt && T.coverMaxMs > 0 && st.layerAt > 0 && t - st.layerAt > T.coverMaxMs));
    if (nd !== st.nd) {
      st.nd = nd;
      if (nd) info(`no 2-view frame in the ${T.coverMaxMs} ms since the layer: 3D display not available to this window (another browser instance holding it?) — flat until one arrives`);
      notify();
    }
  }

  function takeOutCover(st) {
    // Turn-off, depth already faded to flat: cover the canvas with one eye of the frame just drawn
    // (flat, so it IS the mono picture), then swap to the mono canvas and release the layer under it.
    // Without it, the one frame of mono canvas under a still-bound layer is woven as a pair.
    const done = st.outCoverDue;
    if (!done) return;
    st.outCoverDue = null;
    makeCover(st, true);
    const el = st.cover && st.cover.el;
    const go = () => requestAnimationFrame(() => requestAnimationFrame(done));
    if (!el || el.isConnected) go(); // no cover, or the canvas cover (already painted in this task)
    else {
      // The <img> goes in only once decoded: inserted earlier, its box paints its CSS background
      // for the frame(s) before the image lands (a blank/white flash at 3D->2D on the panel).
      const place = () => {
        if (!st.canvas.isConnected) { done(); return; }
        try { if (st.cover && st.cover.el === el) insertCover(st.canvas, el); } catch (e) {} // not if released meanwhile; done() always follows
        go();
      };
      const decode = () => { if (typeof el.decode === 'function') el.decode().then(place, place); else place(); };
      // A WebGPU read-back resolves after this task (mapAsync): its pixels land in the <img> first.
      const ready = st.cover && st.cover.el === el ? st.cover.ready : null;
      if (ready) ready.then(decode, decode); else decode();
    }
  }

  // ------------------------------------------------------------ the rig
  const rigMode = () => (site.rig === 'display' ? 'display' : 'camera');
  // The ACTIVE rig's depth: the one the HUD shows and Ctrl+Alt+= / - move.
  const depthOf = (mode) => clamp(site.depths[mode || rigMode()] || DEFAULT_DEPTH[mode || rigMode()], DEPTH_MIN, DEPTH_MAX);
  function setDepth(v) { site.depths = { ...site.depths, [rigMode()]: clamp(v, DEPTH_MIN, DEPTH_MAX) }; }
  const convSource = (st) => (site.convScale !== 1 ? 'manual' : st.conv.src);
  // 'fixed: open scene', 'target: camera.lookAt', 'estimator' — the go-live / settle lines, the HUD.
  const convText = (st) => convSource(st) + (st.conv.via ? ': ' + st.conv.via : '');
  function depthRangeFor(st) {
    const dr = st.ad.depthRange(st);
    return rigMode() === 'display' && st.eyeBack > 0 ? { near: dr.near, far: dr.far + st.eyeBack } : dr;
  }
  // The rig pushed every frame. Both are DECLARED, never computed: the runtime owns the off-axis
  // math and hands back render-ready views (attach pattern: the rig lives in the page camera's
  // space, so eye world = page camera world × view.transform on either rig).
  // ------------------------------------------------------------ the depth fade
  // rampK scales the rig's ipd and parallax factors: 0 = both eyes on the page camera (a flat,
  // mono-identical picture), 1 = the configured depth. Smoothstep over T.rampMs.
  const rampK = (st) => (st.rampK === undefined ? 1 : st.rampK);
  function startRamp(st, to, done) {
    const r = (st.ramp = { from: rampK(st), to, t0: now(), done: done || null, held: 0 });
    // A page whose session frames stop must still finish a turn-off.
    if (done) setTimeout(() => { if (st.ramp === r || st.outCoverDue === done) { st.ramp = null; st.outCoverDue = null; st.rampK = to; done(); } }, T.rampMs + 1000);
  }
  function tickRamp(st, t) {
    if (typeof T.testRampK === 'number' && st.active) { st.rampK = clamp(T.testRampK, 0, 1); return; } // TEST ONLY: the fade held at a blend (rigtoggle.mjs)
    const r = st.ramp;
    if (!r) return;
    const u = T.rampMs > 0 ? clamp((t - r.t0) / T.rampMs, 0, 1) : 1;
    st.rampK = r.from + (r.to - r.from) * u * u * (3 - 2 * u);
    if (u < 1) return;
    // At the target: a rig drives the NEXT locate, so let two frames with it reach the screen first.
    if (r.done && ++r.held < 3) return;
    st.ramp = null;
    if (r.done) st.outCoverDue = r.done; // the out-cover is made after this frame's draw, in the drawing task
  }
  // The rig pushed to the layer: the active mode's, or, while a rig change is in flight, the MORPH
  // from the rig that was showing to the active mode's (rigMorph).
  function buildRig(st, verticalFov) {
    const r = buildRigMode(st, verticalFov, rigMode());
    if (st.morph) return rigMorph(st, r);
    st.anchorW = 1;
    return r.type === 'display' ? rigFlatten(st, r, verticalFov) : r;
  }
  // ONE RIG PER PAGE (David 2026-11-27: "we don't want those rig transitions in the middle of the
  // experience"). A page decided a simple object keeps the display rig whatever its controls do (orbit,
  // fly, a zoom into the subject); a page decided anything else keeps the camera rig, orbit mode
  // included. The page's controls move the content; the rig does not change under them.
  // Object-like pages (camera rig, focus from the same glass) are kept as decided too.
  const lockedObject = (st) => !!(st.verdict && st.verdict.done && ((st.verdict.done.object && site.rig === 'display') || (st.verdict.done.like && !st.verdict.done.object)));
  function buildRigMode(st, verticalFov, mode) {
    if (!st.rigs) {
      st.rigs = {
        camera: st.rig,
        display: { type: 'display', position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
      };
    }
    const d = rigDistance(st), ds = scaleDistance(st);
    // Flat (both eyes on the page camera) until the scale is decided: no eye pose is ever built on a
    // provisional scale (setScaleOnce).
    const k = st.rigScale ? rampK(st) : 0;
    // The core glass: on the display rig always; on the camera rig for an object-like page (objectVerdict)
    // whose convergence is the page's target, so its focus is placed by the same rule.
    const dg = mode === 'display' || (st.objLike && st.conv.src !== 'fixed') ? coreGlass(st) * overlayRatio(st) * site.convScale : (st.glass = null, 0);
    if (mode === 'display') {
      // DISPLAY rig, for object-centric scenes (the P key of legacy WebXR apps): the canvas is a
      // portal onto a virtual display. Framing: the portal sits on the convergence plane, square to
      // the page camera, and is exactly as tall as the page camera's view there — what the author
      // framed at the subject is what the portal shows, and it sits on the glass. The runtime then
      // places the eyes at the viewer's real distance (m2v = height / physical canvas height), so
      // the FOV becomes the display's own and depth is scale-invariant (a figurine and an airliner
      // get the same stereo). Comfort: a display rig's comfort number is its ipdFactor (content at
      // infinity is ipdFactor × IPD of disparity), so `depth` keeps one meaning on both rigs.
      // ONE joint control, as on the camera rig (where metersToVirtual scales the eye separation AND
      // the head motion together): ipdFactor = parallaxFactor = depth. Depth 1 is the true portal;
      // less flattens the stereo and damps the look-around by the same factor.
      // The portal stays at (0, 0, -d) in the page camera's space; where that camera is in the world
      // while in this rig (so that the page's own rotations pivot about the portal) is pivotOffset's
      // business, applied by the adapters when they compose the eyes (eyePose).
      // Its scale IS the portal (the runtime's m2v = virtualDisplayHeight / the canvas's physical
      // height, and the eyes sit at the viewer's offset × m2v from it), so the whole portal is placed
      // at the frozen scale distance (v0.7.11): it no longer follows a moving estimate.
      const r = st.rigs.display;
      // The core glass (T.coreGlass): the portal at the live depth that leaves T.glassFront of the
      // core surface in front, times the user's Focus. Else the frozen scale distance (0.7.x).
      const dp = dg > 0 ? dg : ds;
      // IN STEP WITH THE PAGE CAMERA (T.zoomLocal). A rig pushed here reaches the located eyes three
      // frames after the page camera moved (this callback runs before the page's own frame, and a rig
      // drives a later locate): one wheel step of a zoom was drawn as two jumps, 50 ms apart ("the
      // window catches up with the zoom", panel 2026-11-27; measured per frame). With the angle fixed, a
      // display rig's eyes are LINEAR in the portal's distance (position -d, height 2 d tan, eyes at the
      // viewer's offset x height / H), so the rig is pushed at a frozen distance dp0 and the live
      // distance is applied to the located eyes when the adapter composes them (eyeScale): the same
      // views, in the frame the camera moved. The projections do not depend on d.
      let dq = dp;
      st.dpLive = dp;
      // dp0 is re-taken only where the views do not depend on it: at rampK 0 (the flat form is the page camera itself,
      // the same at any scale) and in a rig morph; NOT through the depth fade, whose camera-form rigs are pushed at the
      // same frozen scale (rigFlatten) so that a view located with ANY rig of the fade, three frames late, is scaled
      // right (eyeScale): before, the fade re-took dp0 every frame while the views still came from the display rig
      // pushed at the old one, and after a zoom in 3D the first frames of the switch to 2D were drawn 13-18 % too large.
      if (dg > 0 && T.zoomLocal !== false) { if (st.morph || k <= 0 || !(st.dp0 > 0)) st.dp0 = dp; dq = st.dp0; } else st.dp0 = 0;
      r.position.x = r.position.y = 0; r.position.z = -dq;
      r.orientation.x = r.orientation.y = r.orientation.z = 0; r.orientation.w = 1;
      r.virtualDisplayHeight = 2 * dq * Math.tan(verticalFov / 2);
      let dep = depthOf('display');
      { const G = st.glass, B = +T.depthBudget;
        const span = G && G.lo > 0 && G.hi > G.lo && dg > 0 ? dp * (1 / G.lo - 1 / G.hi) : 0; // the part in frame, nearest to furthest, as a share of the IPD
        st.depthSpan = span;
        if (B > 0 && span > B) dep *= B / span; }
      r.ipdFactor = dep * k;
      r.parallaxFactor = dep * k;
      r.perspectiveFactor = 1;
      st.rig = r;
      return r;
    }
    st.dp0 = 0;
    const rig = st.rigs.camera;
    rig.type = 'camera';
    // k: the fade (1 when settled): 0 puts both eyes on the page camera, i.e. the mono picture
    // attach: identity pose — the page camera's world transform supplies THIS frame's pose at draw time.
    rig.position.x = rig.position.y = rig.position.z = 0;
    rig.orientation.x = rig.orientation.y = rig.orientation.z = 0; rig.orientation.w = 1;
    rig.verticalFov = verticalFov;
    rig.convergenceDiopters = 1 / (dg > 0 ? dg : d);
    if (st.conv.src === 'fixed') {
      // OPEN scene, fixed focus (the legacy-WebXR rule): REAL scale. 1 unit = 1 m, so the viewer's
      // own IPD applies (metersToVirtual 1), converged T.openSceneConvM (2 m) ahead. The user's depth
      // scales the eye separation instead of m2v: depth T.openSceneRealDepth (0.5, the default) = the
      // real IPD, 0.25 = half of it, never above real. Comfort by the formula below, ipd × m2v ×
      // diopters × 0.5 = 1 × 1 × 0.5 × 0.5 = 0.25 at the defaults: the level legacy WebXR had
      // (content at infinity reads a quarter of the viewer's IPD of disparity, whatever the room).
      // A followed character (followTick) moves focus and scale together from there to a target's at its distance: w 0..1.
      const w = st.follow ? st.follow.w : 0, f0 = clamp(depthOf('camera') / (+T.openSceneRealDepth || 0.5), 0, 1);
      let m = 1, share = f0;
      if (w > 0) {
        rig.convergenceDiopters += (1 / (st.follow.d * site.convScale) - rig.convergenceDiopters) * w;
        m = Math.pow(Math.max(1e-6, (depthOf('camera') * st.follow.scale * site.convScale) / 0.5), w);
        share = f0 + (1 - f0) * w;
      }
      rig.metersToVirtual = m;
      const f = k * share * nearGuardK(st, m * share, rig.convergenceDiopters);
      rig.ipdFactor = f;
      rig.parallaxFactor = f;
      st.rig = rig;
      return rig;
    }
    // metersToVirtual grows with the distance the scale was decided at: the depth budget is then the
    // same for a 10 cm product and a 150 m airliner (what a display rig gives an authored page), and
    // comfort = ipd × m2v × diopters × 0.5 = the camera rig's depth while the convergence is still
    // where the scale was set. FROZEN for the activation (scaleDistance, v0.7.11): the convergence
    // (diopters, above) keeps following the estimate / target, m2v does not, so the eyes never move
    // relative to the page camera when the estimate does.
    rig.metersToVirtual = (depthOf('camera') * ds) / 0.5;
    // The near guard on a scaled camera rig (the sweep, 2026-12-01: a long subject in a narrow window fails the
    // object test, takes this rig, and a zoom brings its near side in front of the glass with nothing holding it):
    // the separation in scene units is m2v x the IPD, so the same rule with f0 = m2v.
    const g = nearGuardK(st, rig.metersToVirtual, rig.convergenceDiopters);
    rig.ipdFactor = k * g;
    rig.parallaxFactor = k * g;
    st.rig = rig;
    return rig;
  }
  // The near guard (T.nearGuard): the factor on a world's eye separation, eased every frame; its target is re-read
  // every T.nearGuardEveryFrames from the nearest content in frame. f0: the separation asked for (1 = the real IPD).
  function nearGuardK(st, f0, diopters) {
    const L = +T.nearGuard, N = st.ng || (st.ng = { k: 1, to: 1, z: 0, at: 0, n: 0 });
    if (!(L > 0) || (typeof st.ad.nearSet !== 'function' && typeof st.ad.coreSet !== 'function')) { N.k = N.to = 1; return 1; }
    if (N.n++ % Math.max(1, T.nearGuardEveryFrames | 0) === 0) {
      const z = nearInFrame(st);
      N.z = z;
      const dv = z > 0 ? f0 * 0.5 * (1 / z - (+diopters || 0)) : 0; // in front of the glass, as a share of the IPD
      N.to = dv > L ? L / dv : 1;
      if (N.to < 0.98 && !N.noted) { N.noted = true; info(`near guard: content in frame at ${z.toPrecision(3)} units would stand ${dv.toFixed(2)} x the IPD in front of the glass (limit ${L}); the eye separation is scaled by ${N.to.toFixed(2)} while it is there`); }
    }
    const t = now(), dt = N.at ? t - N.at : 0;
    N.at = t;
    const tau = Math.max(1, (N.to < N.k ? +T.nearGuardDropMs || 0 : +T.nearGuardRiseMs || 0) / 3);
    N.k += (N.to - N.k) * (dt > 0 ? 1 - Math.exp(-dt / tau) : 1);
    if (Math.abs(N.to - N.k) < 1e-3) N.k = N.to;
    return clamp(N.k, 0, 1);
  }
  // The nearest content in the page camera's frame: the low T.nearGuardPct of the view depths of the adapter's
  // points (nearSet: parts as coreSet's, thinned to ~60000 here). 0: nothing to read, or too little in frame.
  function nearInFrame(st) {
    let s = null, set = null;
    try {
      s = st.ad.sampler(st);
      set = s && typeof st.ad.nearSet === 'function' ? st.ad.nearSet(st, s) : null;
      // no points of a world: the subject's surface, as the glass reads it (coreSet; the stage is left out)
      if (s && (!set || !set.parts || !set.parts.length) && typeof st.ad.coreSet === 'function') set = st.ad.coreSet(st, s, { d: st.conv.d || 0, F: st.verdict && st.verdict.done ? st.verdict.F : null });
    } catch (e) { warnOnce('near-set', 'near guard: could not read the scene points', e); return 0; }
    if (!set || !set.parts || !set.parts.length) return 0;
    const vm = s.viewMatrix || invert4(s.cameraPose);
    const tanV = s.tanHalfFov !== undefined ? s.tanHalfFov : Math.tan((s.verticalFov || 0.8) / 2), tanH = tanV * (s.aspect || 1), near = s.near > 0 ? s.near : 0;
    let total = 0;
    for (const p of set.parts) total += p.k;
    const step = Math.max(1, Math.ceil(total / 60000));
    const N = st.ng;
    if (!N.buf || N.buf.length < Math.ceil(total / step) + set.parts.length) N.buf = new Float32Array(Math.ceil(total / step) + set.parts.length);
    const z = N.buf;
    let n = 0;
    for (const p of set.parts) {
      const m = p.m, q = p.pts, st4 = p.stride || 3;
      for (let i = 0, end = p.k * st4; i < end; i += st4 * step) {
        const x = q[i], y = q[i + 1], w = q[i + 2];
        const X = m[0] * x + m[4] * y + m[8] * w + m[12], Y = m[1] * x + m[5] * y + m[9] * w + m[13], Z = m[2] * x + m[6] * y + m[10] * w + m[14];
        const vz = -(vm[2] * X + vm[6] * Y + vm[10] * Z + vm[14]);
        if (!(vz > near) || !isFinite(vz)) continue;
        if (Math.abs(vm[0] * X + vm[4] * Y + vm[8] * Z + vm[12]) > vz * tanH || Math.abs(vm[1] * X + vm[5] * Y + vm[9] * Z + vm[13]) > vz * tanV) continue;
        z[n++] = vz;
      }
    }
    N.inFrame = n;
    if (n < 50) return 0;
    return selectKth(z, n, Math.min(n - 1, Math.floor(clamp(+T.nearGuardPct || 0.02, 0, 0.5) * (n - 1))));
  }
  // The camera rig's convergence plane (live: it follows the estimate / target).
  const rigDistance = (st) => Math.max(1e-6, (st.conv.d || 1) * site.convScale);
  // The SCALE distance (v0.7.11, David: "if we ever use m2v it cannot change, the scale is set once and
  // we'd better get it right"): the distance the rig's scale was decided at (setScaleOnce), times the
  // user's Focus. It sets the camera rig's metersToVirtual (∝ it) and the whole display rig (its portal
  // distance and height, hence the runtime's m2v). Frozen for the activation: only the user's Focus /
  // depth keys / reset, or a new activation, change the scale. The eyes then never sit farther from the
  // page camera than the viewer's head offset × that m2v. Before (≤ 0.7.9) m2v followed every estimate:
  // on arrival.space the estimator's m2v put the eyes ~5.6 units above the page camera (#319).
  const scaleDistance = (st) => Math.max(1e-6, ((st.rigScale && st.rigScale.d) || st.conv.d || 1) * site.convScale);
  // Decides the scale once per activation (st.rigScale = { d, basis, m2v? }), from estimateConvergence:
  //   - an open scene: real scale (m2v 1), at once; it also replaces an earlier estimator decision (once:
  //     open latches), logged;
  //   - the page's explicit target: its distance, at once (exact);
  //   - the estimator: T.scaleSamples consecutive real estimates within T.scaleSpread of their median,
  //     on a quiet page (the guard's loading test), else whatever there is T.scaleMaxWaitMs after the flip.
  // Until then the rig stays flat (buildRig: k 0), so no eye pose is ever built on a provisional scale.
  function setScaleOnce(st, src, raw) {
    if (!st.active) return;
    const S = st.rigScale;
    if (src === 'fixed') {
      if (S && S.open) return;
      st.rigScale = { d: 0, open: true, basis: 'open scene' };
      decideAutoRig(st, src);
      info(`scale set: m2v 1 (open scene${S ? `; replaces ${scaleText(st, S)} (${S.basis})` : ''})`);
      scaleReady(st);
      return;
    }
    if (S) return;
    if (src === 'target' && raw > 0) {
      // The strict object test decides the rig, and it needs a settled scene: flat until then.
      if (T.strictObject !== false && site.rigChoice === 'auto' && !st.openLatched && !objectVerdict(st)) return;
      st.rigScale = { d: raw, basis: `target${st.conv.via ? ': ' + st.conv.via : ''}` };
    } else {
      const W = st.rigScaleWait || (st.rigScaleWait = { t0: now(), xs: [] });
      if (src === 'estimator' && raw > 0) { W.xs.push(raw); if (W.xs.length > T.scaleSamples) W.xs.shift(); }
      const t = now(), xs = W.xs.slice().sort((a, b) => a - b), med = xs.length ? xs[xs.length >> 1] : 0;
      const consistent = xs.length >= T.scaleSamples && med > 0 && xs[xs.length - 1] - xs[0] <= T.scaleSpread * med;
      const quiet = !(guard.loading && guard.loading(t));
      // No real estimate yet, on a page still loading or with nothing in view yet (its model is
      // streaming in): wait for one, up to T.scaleLoadMaxMs, rather than freezing a guess for the
      // whole activation (lepoly.com: 20 s+ to its first mesh, through one long request the loading
      // test does not see). The rig stays flat meanwhile, as before any decision; with nothing in
      // view, flat costs nothing visible.
      const waitMs = med > 0 || (quiet && st.inView > 0) ? T.scaleMaxWaitMs : Math.max(T.scaleMaxWaitMs, +T.scaleLoadMaxMs || 0);
      const late = t - W.t0 >= waitMs; // from this activation's first estimate (the flip)
      if (!(consistent && quiet) && !late) return;
      if (T.strictObject !== false && site.rigChoice === 'auto' && src === 'estimator' && !st.openLatched && !objectVerdict(st)) return; // v0.9.2: also when late (the verdict caps itself): the rig is never decided ahead of it
      let d = med > 0 ? med : st.conv.d > 0 && isFinite(st.conv.d) ? st.conv.d : 1;
      // The first focus is held to the same limit as a re-take (T.convNearCap): a chase view decided while the
      // middle of the frame was far ground stood its vehicle 2 x the limit in front for a minute (panel 2026-12-03).
      const nc = +T.convNearCap, cap = nc > 0 && st.nearIn > 0 ? (1 + nc) * st.nearIn : 0;
      // Only where a re-take would move it anyway (more than T.convRetake beyond the limit): this takes that
      // re-take at once, and a focus a little beyond the limit stays where the estimator put it.
      if (med > 0 && cap > 0 && d > (1 + Math.max(0, +T.convRetake || 0)) * cap) {
        if (!st.nearCapNoted) { st.nearCapNoted = true; info(`focus kept near: what is in view is ${d.toPrecision(3)} units away in the middle, and the nearest thing in frame ${st.nearIn.toPrecision(3)}; the focus is taken at ${cap.toPrecision(3)} units`); }
        d = cap;
      }
      st.rigScale = { d, basis: consistent && quiet ? `estimator: ${xs.length} consistent samples` : `estimator after ${(waitMs / 1000).toFixed(0)} s${med > 0 ? (quiet ? ', samples not consistent' : ', page still loading') : ', no estimate'}` };
    }
    decideAutoRig(st, src);
    info(`scale set: ${scaleText(st, st.rigScale)} (${st.rigScale.basis}; distance ${st.rigScale.d.toPrecision(3)} units)`);
    scaleReady(st);
  }
  // A decided scale, for the log: the camera rig's m2v at the user's current depth / Focus, or the
  // display rig's portal (the runtime's m2v = its height / the canvas's physical height).
  function scaleText(st, S) {
    if (S.open && rigMode() !== 'display') return 'm2v 1';
    const d = Math.max(1e-6, (S.d || st.conv.d || 1) * site.convScale);
    return rigMode() === 'display' ? `display portal ${(2 * d * Math.tan(st.ad.rigFov(st) / 2)).toPrecision(3)} units tall at ${d.toPrecision(3)}` : `m2v ${((depthOf('camera') * d) / 0.5).toPrecision(3)}`;
  }
  // The depth fades in once the scale is set (it waited flat), when the cover is already down.
  // ------------------------------------------------------------ the automatic rig (v0.7.13)
  // While the user has not chosen a style for the site (site.rigChoice 'auto'), the rig is decided
  // once per activation, when its scale is (setScaleOnce: the rig is still flat then, k 0, so the
  // choice never shows as a jump), from the same signals the convergence tiers use:
  //   'display' (Object on the glass) for an OBJECT ON A TURNTABLE: the convergence comes from the
  //     page's own target (an orbit target, or the lookAt / setTarget the camera is looking at), the
  //     scene is not open (not latched, no world holds the camera, not surrounded) and nothing says the
  //     camera walks (pointer lock, first-person / fly controls);
  //   'camera' (Scene camera) for everything else: open scenes (their fixed 2 m focus at real scale),
  //     object viewers with no page target (the estimator: no orbit to pivot the portal about), and
  //     any doubt.
  // A scene that latches open later (latchOpen: a walk, a surround) moves an automatic 'display' back
  // to 'camera'. A choice in the chip (ctl.setRig) ends the automatic rig and is saved for the site.
  function walkHint(st) {
    try { const pl = document.pointerLockElement; if (pl && (pl === st.canvas || pl.contains(st.canvas))) return 'pointer lock on the canvas'; } catch (e) { /* ignore */ }
    try { return (st.ad.walkControls && st.ad.walkControls(st)) || null; } catch (e) { return null; }
  }
  function decideAutoRig(st, src) {
    if (site.rigChoice !== 'auto' || !HAS_RIG) return;
    if (lockedObject(st)) return;   // one rig per page: a page decided an object is not decided again
    let rig = 'camera', why;
    if (src === 'fixed' || st.openLatched) why = `open scene${st.openWhy ? ': ' + st.openWhy : ''}`;
    else if (src !== 'target' && T.strictObject === false) why = 'no page target (the estimator)';
    else {
      const w = walkHint(st);
      if (w) why = `the camera may walk: ${w}`;
      else {
        const o = {};
        let s = null;
        try { s = st.ad.sampler(st); } catch (e) { s = null; }
        if (s) estimateSubjectDistance(s, o);
        const v = T.strictObject !== false ? objectVerdict(st) : null;
        if (o.open) why = o.why;
        else if (o.surround) why = `surrounded: ${o.surround}`;
        else if (T.strictObject !== false && !(v && v.object)) why = v ? v.why : 'the scene has not settled';
        else { rig = 'display'; why = src === 'target' ? `object on a turntable (target: ${st.conv.via || 'the page'})` : 'an object seen from outside (no page target: the estimator)'; }
      }
    }
    // A subject that arrived after go-live (verdictWatch): the change is shown as a morph or a fade, never a cut.
    if (st.lateSubject && rig !== site.rig) fadeRig(st, rig, why);
    else setAutoRig(rig, why, !st.rigDecided);
    st.rigDecided = true;
  }
  // Logs a change, and the first decision of an activation (a re-decision on the same rig is silent).
  function setAutoRig(rig, why, first) {
    const was = site.rig;
    site.rig = rig;
    if (was !== rig || first) info(`style: ${rig === 'display' ? 'Object on the glass (display rig)' : 'Scene camera (camera rig)'}, automatic: ${why}`);
    if (was !== rig) notify();
  }
  function scaleReady(st) { if (!st.cover && !st.coverForced && rampK(st) < 1 && !st.ramp && !st.releasing) startRamp(st, 1); }

  // ------------------------------------------------------------ the strict object test (v0.8.0)
  // "A simple object that is the point of the experience": the display rig replaces the author's
  // perspective with the viewer's own, so it is used only when ALL of these hold (else the camera rig):
  //   settled    the surface set (coreSet) has not changed for T.settleMs and the page is not loading;
  //   fixed      the page's target has not moved (a follow camera, a map pan, a scripted path move it);
  //   compact    the subject fits the frame at the target, fills a real share of it, and the camera
  //              stands well outside it (rooms, landscapes and close-ups fail);
  //   alone      nothing was left out but a floor under it or a dome around it (set.other === 0);
  //   no overlay no page element over the canvas moves with the camera (hotspots, labels: they are
  //              placed with the page's own camera maths and would drift under another projection).
  // `like` (compact + fixed) is the weaker "object-like": the camera rig then takes its convergence
  // from the same core glass (buildRig), so a configurator keeps its camera and still focuses well.
  // Returns null while pending.
  function objectVerdict(st) {
    const V = st.verdict || (st.verdict = { t0: now(), set: null, since: 0, tgt: null, moved: false, done: null });
    if (V.done) return V.done;
    // OBSERVED TIME ONLY (v0.9.6, T.settleGapMs): a gap in the looks (a hidden tab, a page that stopped drawing) moves
    // every clock of the test on by its length, so nothing the test waits for runs out while it cannot look.
    const tl = now(), gap = V.lastAt ? tl - V.lastAt : 0;
    V.lastAt = tl;
    if (+T.settleGapMs > 0 && gap > 0 && (gap > +T.settleGapMs || document.hidden)) {
      V.t0 += gap; V.since += gap;
      if (V.tgtAt) V.tgtAt += gap;
      if (V.moveT0) V.moveT0 += gap;
      V.gapMs = (V.gapMs || 0) + gap;
    }
    const finish = (object, like, why) => {
      V.done = { object, like, why };
      st.objLike = like;
      info(`object test: ${object ? 'a simple object (display rig)' : like ? 'object-like, not certain (camera rig, core focus)' : 'not an object (camera rig)'} — ${why}`);
      return V.done;
    };
    if (typeof st.ad.coreSet !== 'function') return finish(false, false, 'this engine gives no surface to read');
    let s = null, set = null;
    try { s = st.ad.sampler(st); } catch (e) { s = null; }
    // HELD (v0.9.2): an adapter whose surface read is still under way (ad.surfacePending: draws not read back yet)
    // keeps the verdict open past the settle cap, up to T.settleHoldMs: a page that went idle before its draws
    // were read is not 'no subject' — the adapter reads them from its own replays. Decided once, when it can be.
    let held = false;
    try { held = typeof st.ad.surfacePending === 'function' && now() - V.t0 < T.settleHoldMs && !!st.ad.surfacePending(st); } catch (e) { held = false; }
    const t = now(), late = t - V.t0 >= T.settleMaxMs && !held, d = st.conv.d || 0;
    const capped = t - V.t0 >= T.settleHoldMs;
    if (!s || !(d > 0)) return late && !(held && !capped) ? finish(false, false, 'no camera target to measure from') : null;
    const F = stageFrame(s, d);
    // The target must have been STILL for the settle time. A page that sets its camera and its controls'
    // target while it loads moves it once or twice (three.js's glTF example): that restarts the wait, it
    // does not fail the page. A target that never rests (a follow camera, a scripted path) reaches the cap.
    // Frame-to-frame motion, not distance from a first reading: an intro that eases the camera in for a
    // second then rests settles; a sine-driven follow target never rests for the settle time (measured
    // against an anchor it would, near each turning point).
    if (!V.tgt || Math.hypot(F.tx - V.tgt[0], F.ty - V.tgt[1], F.tz - V.tgt[2]) > 0.001 * d) V.tgtAt = now();
    V.tgt = [F.tx, F.ty, F.tz];
    V.moved = now() - V.tgtAt < T.settleMs;
    // ... and the camera itself at rest, where the adapter can tell (an intro that dollies: the inferred target may lag it)
    try { if (!V.moved && typeof st.ad.cameraStillMs === 'function' && st.ad.cameraStillMs(st) < T.settleMs) V.moved = true; } catch (e) { /* ignore */ }
    // the motion clock: from the last time the target was at rest for the settle time (it starts at the first look)
    if (!V.moved || !V.moveT0) V.moveT0 = t;
    if (held && !capped) return null; // v0.9.2: never a verdict from a partial set while the read progresses
    // AT REST (v0.9.2): the test measures a settled scene with its target at rest. A viewer that plays an intro
    // (an orbit, a dolly in) or whose convergence is still easing has a target that moves for a while and then
    // rests: the verdict WAITS for it (the rig flat meanwhile), up to T.settleMoveMs; only a target still
    // moving then is 'a target that moves' (a follow camera, a scripted path).
    if (V.moved && t - V.moveT0 < T.settleMoveMs && !capped) return null;
    try { set = st.ad.coreSet(st, s, { d }); } catch (e) { set = null; warnOnce('verdict-set', 'object test: reading the scene surface threw', e); }
    if (set && set.none) return finish(false, false, set.none); // the adapter knows it cannot read this scene's surface
    if (set !== V.set) { V.set = set; V.since = t; }
    const quiet = !(guard.loading && guard.loading(t));
    if (!late && (!set || t - V.since < T.settleMs || !quiet || V.moved)) return null;
    // The overlay watch needs three looks to see page elements follow the camera: wait for them (at
    // most until the cap), so a page with hotspots never starts on the display rig.
    if (!late && !st.overlayTracked && !(st.ovl && st.ovl.looks >= 3) && t - V.t0 < 2500) return null;
    // NOTHING IN THE SCENE YET (v0.9.11): a verdict on an empty scene is provisional (verdictWatch takes it again).
    let empty = false;
    if (!set) { try { empty = typeof st.ad.sceneEmpty === 'function' && !!st.ad.sceneEmpty(st); } catch (e) { empty = false; } }
    if (empty) { finish(false, false, 'nothing in the scene yet (decided again when a model appears)'); V.done.empty = true; return V.done; }
    if (!set) return finish(false, false, `no subject found in the scene${held ? '' : capped ? ' (the surface read did not finish in time)' : ''}`);
    if (V.moved) return finish(false, false, 'the camera target moves (a follow camera, a pan or a scripted path)');
    // AT THE SUBJECT (v0.9.2): an adapter whose target is INFERRED, not given by the page (the GL level: an orbit
    // pivot read from the camera's motion, or the estimator over the draws' origins), may have read it short or long
    // (an intro that dollies while it turns; the estimator's weighted median). The read surface itself is stable:
    // the target is moved along the view axis to the depth of the subject's surface (its area-weighted mean), and
    // the set is classified again in that frame (stage, other parts), at most twice. A page's own target is used as is.
    let dv = d, Fv = F;
    if (typeof st.ad.inferredTarget === 'function' && st.ad.inferredTarget(st)) {
      for (let it = 0; it < 2; it++) {
        const dc = subjectDepth(s, set);
        if (!(dc > 0) || Math.abs(dc - dv) <= 0.002 * dv) break;
        const F2 = stageFrame(s, dc);
        let set2 = null;
        try { set2 = st.ad.coreSet(st, s, { d: dc, F: F2 }); } catch (e) { set2 = null; }
        if (!set2 || set2.none) break;
        set = set2; dv = dc; Fv = F2;
      }
      V.d0 = d;
    }
    // The subject's radius about the target: the 95th percentile of its points' distance.
    let n = 0;
    for (const p of set.parts) n += p.k;
    const r = new Float32Array(n);
    let j = 0;
    for (const p of set.parts) {
      const m = p.m, q = p.pts, st4 = p.stride || 3;
      for (let i = 0, end = p.k * st4; i < end; i += st4) {
        const x = m[0] * q[i] + m[4] * q[i + 1] + m[8] * q[i + 2] + m[12] - Fv.tx;
        const y = m[1] * q[i] + m[5] * q[i + 1] + m[9] * q[i + 2] + m[13] - Fv.ty;
        const z = m[2] * q[i] + m[6] * q[i + 1] + m[10] * q[i + 2] + m[14] - Fv.tz;
        r[j++] = Math.hypot(x, y, z);
      }
    }
    const R = selectKth(r, n, Math.min(n - 1, Math.floor(0.95 * (n - 1))));
    V.R = R; V.Rf = Fv.Rf;
    V.d = dv; V.src = st.conv.src;
    V.F = Fv; // the frame the subject was recognised in: the stage test keeps using it (a zoom must not change which parts count)
    const fit = R / Fv.Rf;
    if (!(fit <= T.objFitMax)) return finish(false, false, `the scene is larger than the frame (${fit.toFixed(2)} x)`);
    if (!(fit >= T.objFitMin)) return finish(false, false, `the subject is a speck in the frame (${fit.toFixed(3)} x)`);
    if (!(dv >= T.objStandoff * R)) return finish(false, false, `the camera is too close to, or inside, the subject (${(dv / R).toFixed(2)} radii)`);
    if (set.other > 0) return finish(false, true, `${set.other} other part(s) in the scene besides the subject`);
    if (st.overlayTracked) return finish(false, true, 'page elements over the canvas follow the 3D scene (hotspots, labels)');
    return finish(true, true, `one compact subject, ${fit.toFixed(2)} x the frame, camera ${(dv / R).toFixed(1)} radii away, nothing else in the scene`);
  }
  // ------------------------------------------------------------ the 3D cursor (v0.8.1)
  // Where the browser and the runtime draw the web cursor at depth (XRDisplayLayer.getCursorDepthSupport()
  // answers 'runtime'; runtime ADR-046 Amendment 4), the page only has to say how deep the content under
  // the pointer is: setCursorDepth({ u, v, disparityPx }), raw, in device px between the two eyes (< 0 in
  // front of the glass). The runtime applies the policy (never behind the glass, a small margin in front
  // of the content, its own filter) and draws the browser's own cursor. Nothing is drawn here.
  // The content under the pointer: the surface points the core glass already holds (coreSet), projected
  // through this frame's two eyes; the one nearest the viewer within the arrow's footprint. So: object and
  // object-like pages only (the pages that have a core set), never a part read as a bounding box (its
  // points are not on a surface). Elsewhere, and off the subject, the depth is withdrawn and the cursor is
  // the ordinary one on the glass. T.cursorDepth false turns it off.
  function cursorTick(st) {
    if (T.cursorDepth === false) return;
    const L = st.layer;
    if (!L || typeof L.setCursorDepth !== 'function' || typeof L.getCursorDepthSupport !== 'function') return;
    let C = st.cur;
    if (!C) {
      C = st.cur = { layer: null, support: 'none', sent: false, x: 0, y: 0, over: false, last: null };
      const mv = (e) => { C.x = e.clientX; C.y = e.clientY; C.over = true; };
      try {
        window.addEventListener('pointermove', mv, { capture: true, passive: true });
        document.addEventListener('pointerleave', () => { C.over = false; }, { capture: true, passive: true });
      } catch (e) { /* ignore */ }
    }
    if (C.layer !== L) {
      C.layer = L; C.support = 'pending'; C.sent = false;
      let p;
      try { p = Promise.resolve(L.getCursorDepthSupport()); } catch (e) { p = Promise.reject(e); }
      p.then((r) => { if (C.layer !== L) return; C.support = r === 'runtime' ? 'runtime' : 'none'; if (C.support === 'runtime' && !C.logged) { C.logged = true; info('3D cursor: the browser draws its cursor at the depth of the content under it'); } }, () => { if (C.layer === L) C.support = 'none'; });
    }
    if (C.support !== 'runtime') return;
    const withdraw = () => { C.last = null; if (!C.sent) return; C.sent = false; try { L.setCursorDepth(); } catch (e) { /* closed */ } };
    const set = st.glass && st.glass.set;
    if (!C.over || !set || !st.haveViews || rampK(st) < 1 || st.cover) { withdraw(); return; }
    let rect = null, s = null;
    try { rect = st.canvas.getBoundingClientRect(); } catch (e) { rect = null; }
    if (!rect || !(rect.width > 0 && rect.height > 0)) { withdraw(); return; }
    const u = (C.x - rect.left) / rect.width, v = (C.y - rect.top) / rect.height;
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) { withdraw(); return; }
    try { s = st.ad.sampler(st); } catch (e) { s = null; }
    if (!s) { withdraw(); return; }
    const vm = s.viewMatrix || invert4(s.cameraPose);
    // Per eye: projection x inverse(eye pose, page-camera space) x the page camera's view.
    const E = [0, 1].map((i) => mul4(st.V[i].proj, mul4(invert4(eyeDrawn(st, i)), vm)));
    const sgn = st.V[0].pose[12] <= st.V[1].pose[12] ? 1 : -1;   // eye 0 is the left one
    const nx = 2 * u - 1, ny = 1 - 2 * v, asp = rect.width / rect.height, r2 = 0.05 * 0.05;
    let best = Infinity, any = false;
    for (const p of set.parts) {
      if (p.box) continue;
      const A = mul4(E[0], p.m), B = mul4(E[1], p.m), q = p.pts, st4 = p.stride || 3;
      for (let i = 0, end = p.k * st4; i < end; i += st4) {
        const x = q[i], y = q[i + 1], z = q[i + 2];
        const w0 = A[3] * x + A[7] * y + A[11] * z + A[15];
        if (!(w0 > 1e-9)) continue;
        const x0 = (A[0] * x + A[4] * y + A[8] * z + A[12]) / w0, dx = (x0 - nx) * asp;
        if (dx * dx > r2) continue;
        const dy = (A[1] * x + A[5] * y + A[9] * z + A[13]) / w0 - ny;
        if (dx * dx + dy * dy > r2) continue;
        const w1 = B[3] * x + B[7] * y + B[11] * z + B[15];
        if (!(w1 > 1e-9)) continue;
        const d = sgn * ((B[0] * x + B[4] * y + B[8] * z + B[12]) / w1 - x0);
        any = true;
        if (d < best) best = d;
      }
    }
    const msg = { u, v };
    if (any && isFinite(best)) msg.disparityPx = 0.5 * best * rect.width * (window.devicePixelRatio || 1);
    try { L.setCursorDepth(msg); C.sent = true; C.last = msg; } catch (e) { C.sent = false; }
  }
  function mul4(a, b) {
    const o = new Float64Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  }
  function verdictWatch(st) {
    // ONE DECISION PER PAGE (David 2026-11-27): the page's own controls drive everything after it. An
    // object stays an object in orbit, fly and zoom; the glass is a function of where the page camera
    // stands (coreGlass, radial), so nothing here watches the camera any more.
    // The one exception is not a second decision but the first real one (v0.9.11): a scene with
    // nothing in it but a floor or a backdrop when the test ran out of time (a model that takes longer than T.settleMaxMs to arrive). The page
    // shows its background with the camera rig meanwhile; the first geometry starts the test afresh.
    const V = st.verdict;
    if (V && V.done && V.done.empty) {
      let s = null, still = true;
      try {
        s = st.ad.sampler(st);
        if (s && st.conv.d > 0) { st.ad.coreSet(st, s, { d: st.conv.d }); still = !!st.ad.sceneEmpty(st); }
      } catch (e) { still = true; }
      if (still) return;
      st.verdict = null; st.lateSubject = true;
      info('object test: a model appeared in the empty scene, testing it');
    } else if (st.lateSubject && V && V.done) {
      decideAutoRig(st, st.conv.src);
      st.lateSubject = false;
    }
  }
  function demote(st, why) {
    const V = st.verdict;
    if (!V || !V.done || !(V.done.object || V.done.like)) return;
    V.was = V.done; V.done = { object: false, like: false, why }; V.resumeSince = 0;
    st.objLike = false;
    info(`object test: no longer an object (camera rig) — ${why}`);
  }
  // Page elements over the canvas that MOVE WITH THE CAMERA (hotspots, labels, CSS2D annotations):
  // small positioned elements whose box moved between two looks while the camera moved and the canvas
  // did not. Two such looks -> st.overlayTracked (never unset: the page has them). An automatic display
  // rig then goes back to the camera rig, through a fade.
  function overlayTick(st) {
    if (!st.canvas || !st.canvas.isConnected) return;
    if (st.overlayTracked && T.overlayGlass === false) return;
    let s = null;
    try { s = st.ad.sampler(st); } catch (e) { s = null; }
    if (!s) return;
    const O = st.ovl || (st.ovl = { els: [], scanAt: -Infinity, pos: new WeakMap(), obs: new WeakMap(), self: new WeakSet(), cam: null, cr: null, looks: 0, pinned: new Set(), r: 1, rTo: 1, rAt: 0 });
    O.looks++;
    const cr = st.canvas.getBoundingClientRect(), t = now();
    if (!(cr.width > 0 && cr.height > 0)) return;
    if (t - O.scanAt > 2000) {
      O.scanAt = t; O.els = [];
      let root = st.canvas.parentElement;
      for (let i = 0; i < 2 && root && root.parentElement && root !== document.body; i++) root = root.parentElement;
      // A canvas inside a shadow root (<model-viewer>, other web components): the page's overlays are the
      // host's LIGHT-DOM children, slotted over it. They are scanned too; and the declared kind
      // (<model-viewer>'s slot="hotspot-...") is taken at its word, with no camera motion needed, so
      // such a page never starts on the display rig (modelviewer.dev/examples/annotations, panel 2026-11-27).
      let host = null;
      try { const rn = st.canvas.getRootNode(); host = rn && rn.host ? rn.host : null; } catch (e) { host = null; }
      if (host) {
        let hs = null;
        try { hs = host.querySelectorAll('[slot^="hotspot"]'); } catch (e) { hs = null; }
        if (hs && hs.length) {
          for (let i = 0; i < hs.length && i < 80; i++) O.pinned.add(hs[i]);
          if (!O.declared) {
            O.declared = true;
            st.overlayTracked = true;
            info(`page overlays: the component declares hotspots over its 3D scene (${desc(hs[0])})`);
            if (site.rigChoice === 'auto' && site.rig === 'display') fadeRig(st, 'camera', 'page elements over the canvas follow the 3D scene (hotspots, labels)');
          }
        }
      }
      for (const el of O.pinned) if (!el.isConnected) O.pinned.delete(el);
      const lists = [];
      if (root) lists.push(root.querySelectorAll('*'));
      if (host) { try { lists.push(host.querySelectorAll('*')); } catch (e) { /* ignore */ } }
      for (const all of lists) {
        for (let i = 0; i < all.length && i < 1500 && O.els.length < 80; i++) {
          const el = all[i];
          if (el === st.canvas || el.tagName === 'CANVAS' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.contains(st.canvas)) continue;
          if (el.hasAttribute('data-dxr-auto3d-hud') || el.hasAttribute('data-dxr-auto3d-chip')) continue;
          let cs = null;
          try { cs = getComputedStyle(el); } catch (e) { continue; }
          if (!cs || cs.visibility === 'hidden' || cs.display === 'none' || (cs.position !== 'absolute' && cs.position !== 'fixed' && cs.transform === 'none')) continue;
          const b = el.getBoundingClientRect();
          if (!(b.width > 0 && b.height > 0) || b.width > 0.4 * cr.width || b.height > 0.4 * cr.height) continue;
          if (b.right < cr.left || b.left > cr.right || b.bottom < cr.top || b.top > cr.bottom) continue;
          O.els.push(el);
        }
      }
    }
    const cp = s.cameraPose;
    let camMoved = false;
    if (O.cam) { let dsum = 0; for (let i = 0; i < 16; i++) dsum += Math.abs(cp[i] - O.cam[i]); camMoved = dsum > 1e-4; }
    const still = O.cr && Math.abs(cr.left - O.cr.left) < 0.5 && Math.abs(cr.top - O.cr.top) < 0.5 && Math.abs(cr.width - O.cr.width) < 0.5;
    const tanV = s.tanHalfFov !== undefined ? s.tanHalfFov : Math.tan(s.verticalFov / 2), tanH = tanV * (s.aspect || cr.width / cr.height);
    const sx = Math.hypot(cp[0], cp[1], cp[2]) || 1, sy = Math.hypot(cp[4], cp[5], cp[6]) || 1, sz = Math.hypot(cp[8], cp[9], cp[10]) || 1;
    let hit = null;
    for (const el of O.els) {
      if (!el.isConnected) continue;
      const b = el.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2, was = O.pos.get(el);
      const mv = was && Math.hypot(x - was[0], y - was[1]) > 2;
      O.pos.set(el, [x, y]);
      if (!was || !still || O.pinned.has(el)) continue;
      if (mv && !camMoved) { O.self.add(el); O.obs.delete(el); continue; }   // moves on its own: a spinner, a CSS animation
      if (!camMoved || O.self.has(el)) continue;
      if (!mv) { O.obs.delete(el); continue; }                               // the camera moved, it did not: fixed UI
      // The ray through its centre, in world space (the page camera's own projection).
      const cx = (((x - cr.left) / cr.width) * 2 - 1) * tanH, cy = (1 - ((y - cr.top) / cr.height) * 2) * tanV;
      let dx = (cp[0] / sx) * cx + (cp[4] / sy) * cy - cp[8] / sz, dy = (cp[1] / sx) * cx + (cp[5] / sy) * cy - cp[9] / sz, dz = (cp[2] / sx) * cx + (cp[6] / sy) * cy - cp[10] / sz;
      const dl = Math.hypot(dx, dy, dz) || 1;
      dx /= dl; dy /= dl; dz /= dl;
      let L = O.obs.get(el);
      if (!L) O.obs.set(el, (L = []));
      L.push([cp[12], cp[13], cp[14], dx, dy, dz]);
      if (L.length > 16) L.shift();
      if (L.length >= 5 && pinnedTo3D(L, st.conv.d || 1)) { O.pinned.add(el); O.obs.delete(el); if (!hit) hit = el; }
    }
    O.cam = Float64Array.from(cp); O.cr = { left: cr.left, top: cr.top, width: cr.width };
    if (hit && !st.overlayTracked) {
      st.overlayTracked = true;
      info(`page overlays: an element over the canvas is pinned to a point of the 3D scene (${desc(hit)})`);
      if (site.rigChoice === 'auto' && site.rig === 'display') fadeRig(st, 'camera', 'page elements over the canvas follow the 3D scene (hotspots, labels)');
    }
    if (st.overlayTracked) overlayFocus(st, s, cr, tanV, tanH);
  }
  // The focus at the labels (T.overlayGlass): where is the subject's surface under each label that shows? Read from
  // the core set the glass was read from (coreGlass), in the page camera's frame: the nearest surface point within
  // T.overlayGlassRadius (of the half height of the picture) of the label's centre. O.rTo: that depth as a ratio of
  // the core glass, 1 when no label shows or none is over the subject.
  function overlayFocus(st, s, cr, tanV, tanH) {
    const O = st.ovl, G = st.glass;
    if (!O) return;
    O.n = 0;
    if (T.overlayGlass === false || !O.pinned.size || !G || !G.set || !(G.d > 0) || !(G.lo > 0)) { O.rTo = 1; return; }
    const vm = s.viewMatrix || invert4(s.cameraPose);
    const H = [];
    for (const el of O.pinned) {
      if (!el.isConnected) continue;
      const b = el.getBoundingClientRect();
      if (!(b.width > 0 && b.height > 0)) continue;
      const u = ((b.left + b.width / 2 - cr.left) / cr.width) * 2 - 1, v = 1 - ((b.top + b.height / 2 - cr.top) / cr.height) * 2;
      if (Math.abs(u) > 1 || Math.abs(v) > 1) continue;
      let op = 1;
      try { const cs = getComputedStyle(el); op = cs.visibility === 'hidden' || cs.display === 'none' ? 0 : +cs.opacity; } catch (e) { op = 1; }
      if (!(op > 0.05)) continue;
      H.push({ u: u * tanH, v: v * tanV, w: op * Math.exp(-(u * u + v * v) / 0.72), d: Infinity });
    }
    if (!H.length) { O.rTo = 1; return; }
    const rad = (+T.overlayGlassRadius || 0.04) * tanV, radial = T.glassMetric !== 'axial';
    for (const p of G.set.parts) {
      const m = p.m, q = p.pts, st4 = p.stride || 3;
      for (let i = 0, end = p.k * st4; i < end; i += st4) {
        const x = q[i], y = q[i + 1], w = q[i + 2];
        const X = m[0] * x + m[4] * y + m[8] * w + m[12], Y = m[1] * x + m[5] * y + m[9] * w + m[13], Z = m[2] * x + m[6] * y + m[10] * w + m[14];
        const vz = -(vm[2] * X + vm[6] * Y + vm[10] * Z + vm[14]);
        if (!(vz > 0)) continue;
        const vx = vm[0] * X + vm[4] * Y + vm[8] * Z + vm[12], vy = vm[1] * X + vm[5] * Y + vm[9] * Z + vm[13];
        const tx = vx / vz, ty = vy / vz;
        for (let j = 0; j < H.length; j++) {
          const h = H[j];
          if (Math.abs(tx - h.u) < rad && Math.abs(ty - h.v) < rad) { const d = radial ? Math.hypot(vx, vy, vz) : vz; if (d < h.d) h.d = d; }
        }
      }
    }
    const L = H.filter((h) => isFinite(h.d)).sort((a, b) => a.d - b.d);
    if (!L.length) { O.rTo = 1; return; }
    let tot = 0, acc = 0, med = L[L.length - 1].d;
    for (const h of L) tot += h.w;
    for (const h of L) { acc += h.w; if (acc >= tot / 2) { med = h.d; break; } }
    O.n = L.length;
    O.rTo = clamp(med, G.lo, G.hi > G.lo ? G.hi : G.lo) / G.d;
    if (!O.noted) { O.noted = true; info(`focus at the labels: the surface under ${L.length} label(s) that show, ${med.toPrecision(3)} units (the core glass is at ${G.d.toPrecision(3)}, the subject from ${G.lo.toPrecision(3)} to ${(+G.hi).toPrecision(3)})`); }
  }
  // (every frame: the ratio eased to its target)
  function overlayRatio(st) {
    const O = st.ovl;
    if (!O || !st.overlayTracked || T.overlayGlass === false) return 1;
    const t = now(), dt = O.rAt ? t - O.rAt : 0;
    O.rAt = t;
    const tau = Math.max(1, (+T.overlayGlassMs || 0) / 3);
    O.r += (O.rTo - O.r) * (dt > 0 ? 1 - Math.exp(-dt / tau) : 0);
    if (Math.abs(O.rTo - O.r) < 1e-4) O.r = O.rTo;
    return O.r > 0 ? O.r : 1;
  }
  // Do these rays (origin + unit direction, from different camera positions) meet at ONE point in front
  // of the cameras? Least squares: p minimises the sum of squared distances to the rays. A hotspot
  // pinned to the scene passes; a timeline scrubber, a progress bar or a tooltip that merely moves
  // while the camera does, does not. Cameras that did not translate (a pure look-around) prove nothing.
  function pinnedTo3D(L, scale) {
    let spread = 0;
    for (const r of L) spread = Math.max(spread, Math.hypot(r[0] - L[0][0], r[1] - L[0][1], r[2] - L[0][2]));
    if (spread < 0.03 * scale) return false;
    // A = sum(I - d d^T), b = sum((I - d d^T) o).
    let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0, b0 = 0, b1 = 0, b2 = 0;
    for (const [ox, oy, oz, dx, dy, dz] of L) {
      const m00 = 1 - dx * dx, m01 = -dx * dy, m02 = -dx * dz, m11 = 1 - dy * dy, m12 = -dy * dz, m22 = 1 - dz * dz;
      a00 += m00; a01 += m01; a02 += m02; a11 += m11; a12 += m12; a22 += m22;
      b0 += m00 * ox + m01 * oy + m02 * oz; b1 += m01 * ox + m11 * oy + m12 * oz; b2 += m02 * ox + m12 * oy + m22 * oz;
    }
    const c00 = a11 * a22 - a12 * a12, c01 = a02 * a12 - a01 * a22, c02 = a01 * a12 - a02 * a11;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    if (!(Math.abs(det) > 1e-9)) return false;
    const c11 = a00 * a22 - a02 * a02, c12 = a01 * a02 - a00 * a12, c22 = a00 * a11 - a01 * a01;
    const px = (c00 * b0 + c01 * b1 + c02 * b2) / det, py = (c01 * b0 + c11 * b1 + c12 * b2) / det, pz = (c02 * b0 + c12 * b1 + c22 * b2) / det;
    // The cameras must have gone round the point by a real angle (>= 12 degrees between two of them, seen
    // from it): over a small arc the rays are near parallel and ANY drifting element fits some far point.
    let minCos = 1;
    const f = L[0], fx = f[0] - px, fy = f[1] - py, fz = f[2] - pz, fl = Math.hypot(fx, fy, fz) || 1;
    for (const r of L) { const x = r[0] - px, y = r[1] - py, z = r[2] - pz; minCos = Math.min(minCos, (x * fx + y * fy + z * fz) / ((Math.hypot(x, y, z) || 1) * fl)); }
    if (minCos > Math.cos((12 * Math.PI) / 180) || fl > 4 * scale) return false;
    let err = 0;
    for (const [ox, oy, oz, dx, dy, dz] of L) {
      const vx = px - ox, vy = py - oy, vz = pz - oz, along = vx * dx + vy * dy + vz * dz;
      if (!(along > 0)) return false; // behind a camera
      err = Math.max(err, Math.hypot(vx - along * dx, vy - along * dy, vz - along * dz) / along);
    }
    return err < 0.02; // within ~1 degree of every ray
  }
  // An automatic rig change AFTER go-live: fade to flat, switch, fade back in (never a live jump).
  function fadeRig(st, rig, why) {
    if (site.rig === rig && !st.rigSwitch) return;
    if (!st.active || !st.rigScale || rampK(st) <= 0) { st.rigSwitch = null; setAutoRig(rig, why, false); return; }
    if (startMorph(st)) { st.rigSwitch = null; setAutoRig(rig, why, false); return; }   // a morph, not a fade
    st.rigSwitch = { rig, why };
    startRamp(st, 0);
  }
  function tickRigSwitch(st) {
    const W = st.rigSwitch;
    if (!W || st.ramp || rampK(st) > 0) return;
    st.rigSwitch = null;
    if (W.reset) { W.reset(); return; }   // the scale decision fades it back in (scaleReady)
    setAutoRig(W.rig, W.why, false);
    startRamp(st, 1);
  }

  // ------------------------------------------------------------ the rig morph (v0.8.0)
  // THE TWO RIGS ARE ONE FAMILY (David 2026-11-27; the contract: runtime docs/specs/extensions/
  // XR_DXR_view_rig.md section 4, the code: displayxr-common dxr_view_rig_display_to_camera /
  // dxr_rig_transition). With H the canvas's physical height and N the nominal viewer distance, a
  // display rig {pose, vH, perspective p, ipd, parallax} is EXACTLY the camera rig
  //   tan(vfov/2) = (H / 2N) / p,  convergence distance D = es N (es = p vH / H),  pose = the plane + D
  //   along +Z,  metersToVirtual 1,  ipd and parallax x es
  // (every eye and frustum the same, for every viewer position). So an automatic rig change after
  // go-live is not a cut and needs no flat phase: the rig that was showing is written in camera form,
  // and every parameter is moved to the new rig's, each in the space where equal steps look equal
  // (the camera's position and the eye scales linearly, the convergence in diopters, the field of view
  // in angle), as dxr_rig_transition does. What sits on the convergence plane keeps its size throughout.
  // The eye anchor (anchorEyes: the camera rig's nominal viewer on the page camera) is not part of a
  // display rig, so its weight st.anchorW rides the morph too. At the end the new rig is declared in
  // its own form. Without H and N (a browser that does not report the panel) the change is a fade.
  function rigDisplayInfo(st) {
    const di = st.di, nom = nominalOf(st);
    const Hpx = di && di.displayPixelHeight, hm = di && di.displayHeightMeters;
    if (!nom || !(Hpx > 0 && hm > 0) || !(nom.z > 0)) return null;
    let h = 0;
    try { h = st.canvas.getBoundingClientRect().height * (window.devicePixelRatio || 1); } catch (e) { h = 0; }
    const H = (hm * h) / Hpx;
    return H > 0 && isFinite(H) ? { H, N: nom.z } : null;
  }
  // A rig in canonical camera form: { z (camera position along its own axis, page-camera space),
  // tanV, invd, e (ipd x m2v), q (parallax x m2v), w (the eye anchor's weight) }.
  function cameraForm(rig, w, I) {
    if (rig.type === 'display') {
      const p = rig.perspectiveFactor > 0 ? rig.perspectiveFactor : 1, es = (p * rig.virtualDisplayHeight) / I.H;
      return { z: rig.position.z + es * I.N, tanV: I.H / (2 * I.N) / p, invd: 1 / (es * I.N), e: (+rig.ipdFactor || 0) * es, q: (+rig.parallaxFactor || 0) * es, w: 0 };
    }
    const m = rig.metersToVirtual > 0 ? rig.metersToVirtual : 1;
    return { z: rig.position.z, tanV: Math.tan(rig.verticalFov / 2), invd: +rig.convergenceDiopters || 0, e: (+rig.ipdFactor || 0) * m, q: (+rig.parallaxFactor || 0) * m, w };
  }
  function startMorph(st) {
    const I = T.morphMs > 0 && st.active && st.rig && st.rigScale && rampK(st) >= 1 && !st.ramp ? rigDisplayInfo(st) : null;
    if (!I) return false;
    // The rig that is showing (mid-morph: where the morph has got to), frozen in the page camera's space.
    st.morph = { from: st.morph && st.morph.at ? { ...st.morph.at } : cameraForm(rigShown(st), st.rig.type === 'camera' ? 1 : 0, I), t0: now(), at: null };
    return true;
  }
  // The rig as it is drawn: a display rig pushed at the frozen distance, at the live one (eyeScale).
  function rigShown(st) {
    const r = st.rig, k = st.eyeK > 0 ? st.eyeK : 1;
    if (!r || r.type !== 'display' || k === 1) return r;
    return { ...r, position: { x: 0, y: 0, z: r.position.z * k }, virtualDisplayHeight: r.virtualDisplayHeight * k };
  }
  function rigMorph(st, target) {
    const M = st.morph, I = rigDisplayInfo(st);
    const u0 = T.morphMs > 0 ? clamp((now() - M.t0) / T.morphMs, 0, 1) : 1;
    if (!I || u0 >= 1) { st.morph = null; st.anchorW = 1; return target; }
    const u = u0 * u0 * (3 - 2 * u0), a = M.from, b = cameraForm(target, target.type === 'camera' ? 1 : 0, I);
    const c = (M.at = blendForm(a, b, u));
    return declareForm(st, c, Math.max(c.e, c.q, 1e-9));
  }
  // Two rigs in camera form, a fraction u of the way from a to b.
  function blendForm(a, b, u) {
    const lerp = (x, y) => x + (y - x) * u;
    const c = { z: lerp(a.z, b.z), tanV: Math.tan(lerp(Math.atan(a.tanV), Math.atan(b.tanV))), invd: lerp(a.invd, b.invd), e: lerp(a.e, b.e), q: lerp(a.q, b.q), w: lerp(a.w, b.w) };
    // A DOLLY ZOOM, not two independent moves (panel 2026-11-27: with z and the angle each on its own
    // curve the subject shrank by a fifth mid-morph and came back, "like a boomerang"). The two rigs
    // frame one plane identically: the depth x (ahead of the page camera) where (x + z) tanV agrees.
    // The camera position follows the field of view so that this plane keeps its size at every step.
    const dt = a.tanV - b.tanV, xs = Math.abs(dt) > 1e-9 ? (b.z * b.tanV - a.z * a.tanV) / dt : NaN;
    if (isFinite(xs) && xs > 0 && c.tanV > 1e-9) c.z = ((xs + a.z) * a.tanV) / c.tanV - xs;
    // The convergence plane moves in diopters as seen from the PAGE camera (not from the moving one).
    const pa = a.invd > 0 ? 1 / a.invd - a.z : 0, pb = b.invd > 0 ? 1 / b.invd - b.z : 0;
    if (pa > 0 && pb > 0) { const pc = 1 / lerp(1 / pa, 1 / pb); if (pc + c.z > 1e-9) c.invd = 1 / (pc + c.z); }
    return c;
  }
  // A camera form declared as the rig. The scale m goes in metersToVirtual so that both factors stay
  // within [0, 1].
  function declareForm(st, c, m) {
    const r = st.rigs.morph || (st.rigs.morph = { type: 'camera', position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } });
    r.position.z = c.z; r.verticalFov = 2 * Math.atan(c.tanV); r.convergenceDiopters = c.invd;
    r.metersToVirtual = m; r.ipdFactor = clamp(c.e / m, 0, 1); r.parallaxFactor = clamp(c.q / m, 0, 1);
    st.anchorW = c.w;
    st.rig = r;
    return r;
  }
  // FLAT IS THE PAGE (T.flatMorph, v0.8.3; David 2026-11-27: "3D loses depth, once flat switch to 2D,
  // and conversely", and 2D is the page's own picture). A display rig with its factors at 0 is not the
  // page's picture: it is the portal seen from the nominal viewer, with the display's field of view,
  // and only the glass plane agrees with the page (everything off the glass jumped when the lens
  // switched). So on the display rig the depth fade is ALSO the dolly zoom to the page's own camera:
  // at rampK 1 the display rig as declared, at 0 the page camera itself (both eyes on it, its field of
  // view), and between them the same family in camera form (blendForm), the glass plane keeping its
  // size. The 2D -> 3D fade in is the same move backwards. Without the panel size and the nominal
  // viewer (rigDisplayInfo) the display rig is faded by its factors alone, as before.
  function rigFlatten(st, r, verticalFov) {
    const k = st.rigScale ? rampK(st) : 0;
    // at the display rig's own frozen scale (dp0, T.zoomLocal), like the display rig it fades from: the dolly is
    // scale-covariant (every length of the form is linear in the portal's distance, the angles are not changed), so
    // eyeScale's live / dp0 turns any of these rigs into the one at the live glass
    const dp = st.dp0 > 0 ? st.dp0 : st.dpLive;
    if (k >= 1 || T.flatMorph === false || !(dp > 0)) return r;
    const I = rigDisplayInfo(st);
    if (!I) return r;
    const dep = depthOf('display'), tv = Math.tan(verticalFov / 2);
    const a = cameraForm({ type: 'display', position: { z: -dp }, virtualDisplayHeight: 2 * dp * tv, perspectiveFactor: 1, ipdFactor: dep, parallaxFactor: dep }, 0, I);
    const c = blendForm({ z: 0, tanV: tv, invd: 1 / dp, e: 0, q: 0, w: 1 }, a, clamp(k, 0, 1));
    return declareForm(st, c, Math.max(a.e, a.q, 1e-9));
  }

  // ------------------------------------------------------------ the core glass (v0.8.0)
  // The depth, along the page camera's view axis, that leaves T.glassFront of the subject's core
  // surface in front of it. The adapter's coreSet(st, s, ref) returns the surface points, per part in
  // the part's LOCAL space with its live world matrix, so a turning subject needs no resample:
  //   { parts: [{ pts: Float32Array, k (points), stride (3 | 4), m (column-major world matrix) }], note }
  // Re-read only when the view or a part moved (a checksum of the matrices). 0 = no core (no adapter
  // support, nothing sampled, T.coreGlass false): the caller falls back to the frozen scale distance.
  function coreGlass(st) {
    if (T.coreGlass === false || !st.active || typeof st.ad.coreSet !== 'function') { st.glass = null; return 0; }
    let s = null, set = null;
    try { s = st.ad.sampler(st); } catch (e) { s = null; }
    if (!s) return st.glass ? st.glass.d : 0;
    const vm = s.viewMatrix || invert4(s.cameraPose);
    try { set = st.ad.coreSet(st, s, { d: st.conv.d || 0, F: st.verdict && st.verdict.done ? st.verdict.F : null }); } catch (e) { warnOnce('core-set', 'could not read the scene surface: the glass stays at the scale distance', e); set = null; }
    if (!set || !set.parts || !set.parts.length) { st.glass = null; return 0; }
    // Unchanged since the last read? Compared value by value (a running hash of this many floats
    // overflows to Infinity and then always matches: the glass froze under a zoom, panel 2026-11-27).
    const G = st.glass || (st.glass = { key: null, d: 0, buf: null, n: 0, logged: false });
    const kn = 16 * (set.parts.length + 1);
    let same = G.set === set && G.key && G.key.length === kn && !G.dirty, camSame = !!G.key && G.key.length === kn;
    if (!G.key || G.key.length !== kn) G.key = new Float64Array(kn);
    const K = G.key;
    for (let i = 0; i < 16; i++) { if (K[i] !== vm[i]) { same = false; camSame = false; K[i] = vm[i]; } }
    const tanV = s.tanHalfFov !== undefined ? s.tanHalfFov : Math.tan((s.verticalFov || 0.8) / 2), tanH = tanV * (s.aspect || 1);
    if (G.tv !== tanV || G.th !== tanH) { same = false; camSame = false; G.tv = tanV; G.th = tanH; }
    for (let j = 0; j < set.parts.length; j++) { const m = set.parts[j].m, o = 16 * (j + 1); for (let i = 0; i < 16; i++) { if (K[o + i] !== m[i]) { same = false; K[o + i] = m[i]; } } }
    if (same) return G.d;
    if (G.set !== set || !(G.d > 0)) camSame = false;
    // only the subject moved: not more often than glassStillMs
    const tNow = now();
    if (camSame && tNow - (G.at || 0) < (+T.glassStillMs || 0)) { G.dirty = true; return G.d; }
    const dt = tNow - (G.at || tNow); G.at = tNow; G.dirty = false;
    G.set = set;
    let total = 0;
    for (const p of set.parts) total += p.k;
    if (!G.buf || G.buf.length < total) G.buf = new Float32Array(total);
    if (!G.bufF || G.bufF.length < total) G.bufF = new Float32Array(total);
    const z = G.buf, zf = G.bufF, near = s.near || 0;
    let nf = 0;
    const cp = s.cameraPose || invert4(vm), radial = T.glassMetric !== 'axial' && !!cp, cx = cp ? cp[12] : 0, cy = cp ? cp[13] : 0, cz = cp ? cp[14] : 0;
    let n = 0;
    for (const p of set.parts) {
      const m = p.m, q = p.pts, st4 = p.stride || 3;
      // Row 2 of (view x world): view depth = -(a x + b y + c z + e).
      const a = vm[2] * m[0] + vm[6] * m[1] + vm[10] * m[2], b = vm[2] * m[4] + vm[6] * m[5] + vm[10] * m[6];
      const c = vm[2] * m[8] + vm[6] * m[9] + vm[10] * m[10], e = vm[2] * m[12] + vm[6] * m[13] + vm[10] * m[14] + vm[14];
      let zlo = Infinity, zhi = -Infinity;
      if (radial) {
        // Distance from the page camera, not depth along its axis: turning the camera then never moves
        // the glass (a rotation must not rescale the scene), and the rule has an answer wherever the
        // camera stands or looks (inside the subject, past it, away from it).
        for (let i = 0, end = p.k * st4; i < end; i += st4) {
          const x = q[i], y = q[i + 1], w = q[i + 2];
          const X = m[0] * x + m[4] * y + m[8] * w + m[12], Y = m[1] * x + m[5] * y + m[9] * w + m[13], Z = m[2] * x + m[6] * y + m[10] * w + m[14];
          const d = Math.hypot(X - cx, Y - cy, Z - cz);
          if (isFinite(d)) {
            z[n++] = d; if (d < zlo) zlo = d; if (d > zhi) zhi = d;
            // in the page camera's frame?
            const vz = -(vm[2] * X + vm[6] * Y + vm[10] * Z + vm[14]);
            if (vz > 0 && Math.abs(vm[0] * X + vm[4] * Y + vm[8] * Z + vm[12]) <= vz * tanH && Math.abs(vm[1] * X + vm[5] * Y + vm[9] * Z + vm[13]) <= vz * tanV) zf[nf++] = d;
          }
        }
      } else
      for (let i = 0, end = p.k * st4; i < end; i += st4) {
        const d = -(a * q[i] + b * q[i + 1] + c * q[i + 2] + e);
        if (d > near && isFinite(d)) { z[n++] = d; if (d < zlo) zlo = d; if (d > zhi) zhi = d; }
      }
      p.zlo = zlo; p.zhi = zhi;
    }
    if (n < 16) { G.d = 0; return 0; }
    const gf = clamp(+T.glassFront || 1 / 3, 0.02, 0.98), tr = clamp(+T.glassTrim || 0, 0, 0.3);
    let dz;
    if (T.glassRule === 'surface') dz = selectKth(z, n, Math.min(n - 1, Math.floor(gf * (n - 1))));
    else {
      // The part in frame, when some of the subject is out of it (and enough of it is in to measure).
      const inF = T.glassInFrame !== false && radial && nf >= 24 && nf < n;
      const a = inF ? zf : z, an = inF ? nf : n;
      let lo, hi;
      if (inF) {
        // BY WHAT IS ON SCREEN: the points are spread by surface area, and a near part fills far more of the frame
        // than its area says (a wall the camera stands against is a handful of points and half the picture). Each
        // point weighs 1 / d^2 (its apparent size), the more so the less of the subject is in frame: with all of it
        // in frame the weights are equal, the rule as it was.
        const v = a.subarray(0, an); v.sort();
        const pw = 2 * (1 - nf / n);
        let tot = 0;
        for (let i = 0; i < an; i++) tot += Math.pow(Math.max(v[i], 1e-9), -pw);
        // (between two points: in proportion, so the range does not step from one sample to the next)
        let acc = 0; lo = v[0]; hi = v[an - 1];
        let gotLo = false;
        const tl = tr * tot, th = (1 - tr) * tot;
        for (let i = 0; i < an; i++) {
          const wi = Math.pow(Math.max(v[i], 1e-9), -pw), nx = acc + wi;
          if (!gotLo && nx >= tl) { lo = i > 0 ? v[i - 1] + (v[i] - v[i - 1]) * ((tl - acc) / wi) : v[0]; gotLo = true; }
          if (nx >= th) { hi = i > 0 ? v[i - 1] + (v[i] - v[i - 1]) * ((th - acc) / wi) : v[0]; break; }
          acc = nx;
        }
      } else { lo = selectKth(a, an, Math.floor(tr * (an - 1))); hi = selectKth(a, an, Math.floor((1 - tr) * (an - 1))); }
      G.lo = lo; G.hi = hi; G.inFrame = inF ? nf / n : 1;
      dz = lo + gf * (hi - lo);
      const nm = +T.glassNearMax;
      if (nm > 0 && radial && dz > lo * (1 + nm)) { dz = lo * (1 + nm); G.capped = true; } else G.capped = false;
    }
    // Not clamped by the page's clip planes: the glass is a place in the scene, and a page that moves
    // its far plane about (the supersplat viewer in fly mode sets far 0.01 for moments) dragged it to
    // 0.009 units: the whole scene shrank into the distance and came back (panel 2026-11-27).
    let d = Math.max(dz, 1e-6);
    const em = +T.glassEaseMs;
    if (camSame && em > 0 && G.d > 0) d = G.d + (d - G.d) * (1 - Math.exp(-Math.max(dt, 0) / em));
    G.d = d; G.n = n;
    if (!G.logged) {
      G.logged = true;
      info(`glass: core ${T.glassRule === 'surface' ? 'surface' : 'depth range'}, ${Math.round(gf * 100)}% in front at every angle (${n} points over ${set.parts.length} part(s)${set.note ? '; ' + set.note : ''}); now ${d.toPrecision(3)} units`);
    }
    return d;
  }
  // The surface points of a set of parts, shared out BY AREA (adapters' coreSet). Each part is one of
  //   { m, P, I?, stride? }   triangles: P = vertex positions (xyz at `stride` floats, default 3), in the
  //                           part's local space; I = indices or null (then every 3 vertices)
  //   { m, min, max }         a bounding box (local): vertex data unreadable, skinned, instanced
  //   { m, pts, k, stride }   ready points (a point cloud, splat centres): kept as they are, thinned
  // m = the part's live column-major world matrix (areas are measured in world space; the points stay
  // local, so a moving part needs no resample). At most `maxTris` triangles are read per part. A fixed
  // seed: a scene always gets the same points. Returns [{ pts, k, stride, m }].
  function sampleSurface(cands, budget, maxTris) {
    let total = 0;
    for (const e of cands) {
      const m = e.m;
      if (e.pts) continue;
      if (!e.P) {
        const sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
        const ex = (e.max[0] - e.min[0]) * sx, ey = (e.max[1] - e.min[1]) * sy, ez = (e.max[2] - e.min[2]) * sz;
        e.area = 2 * (ex * ey + ey * ez + ez * ex); total += e.area > 0 && isFinite(e.area) ? e.area : 0;
        continue;
      }
      const P = e.P, I = e.I && e.I.length >= 3 ? e.I : null, sp = e.stride || 3, nV = Math.floor(P.length / sp);
      const nTri = Math.floor((I ? I.length : nV) / 3), step = Math.max(1, Math.ceil(nTri / maxTris)), nt = Math.ceil(nTri / step);
      const tri = new Float32Array(nt * 9), cum = new Float64Array(nt);
      let k = 0, acc = 0;
      for (let t = 0; t < nTri; t += step) {
        const i0 = (I ? I[t * 3] : t * 3) * sp, i1 = (I ? I[t * 3 + 1] : t * 3 + 1) * sp, i2 = (I ? I[t * 3 + 2] : t * 3 + 2) * sp;
        if (i0 + 2 >= P.length || i1 + 2 >= P.length || i2 + 2 >= P.length) continue;
        const o9 = k * 9;
        tri[o9] = P[i0]; tri[o9 + 1] = P[i0 + 1]; tri[o9 + 2] = P[i0 + 2];
        tri[o9 + 3] = P[i1]; tri[o9 + 4] = P[i1 + 1]; tri[o9 + 5] = P[i1 + 2];
        tri[o9 + 6] = P[i2]; tri[o9 + 7] = P[i2 + 1]; tri[o9 + 8] = P[i2 + 2];
        const ax = tri[o9 + 3] - tri[o9], ay = tri[o9 + 4] - tri[o9 + 1], az = tri[o9 + 5] - tri[o9 + 2];
        const bx = tri[o9 + 6] - tri[o9], by = tri[o9 + 7] - tri[o9 + 1], bz = tri[o9 + 8] - tri[o9 + 2];
        const e1x = m[0] * ax + m[4] * ay + m[8] * az, e1y = m[1] * ax + m[5] * ay + m[9] * az, e1z = m[2] * ax + m[6] * ay + m[10] * az;
        const e2x = m[0] * bx + m[4] * by + m[8] * bz, e2y = m[1] * bx + m[5] * by + m[9] * bz, e2z = m[2] * bx + m[6] * by + m[10] * bz;
        const area = 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
        acc += area > 0 && isFinite(area) ? area : 0;
        cum[k++] = acc;
      }
      e.tri = tri; e.cum = cum; e.nt = k; e.area = acc * step; total += e.area;
    }
    let seed = 0x9e3779b9;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const parts = [];
    for (const e of cands) {
      const m = e.m;
      if (e.pts) {
        const st4 = e.stride || 3, stepS = Math.max(1, Math.ceil(e.k / budget));
        let pts = e.pts, k = e.k;
        if (stepS > 1) { k = Math.floor(e.k / stepS); pts = new Float32Array(k * st4); for (let i = 0; i < k; i++) for (let c = 0; c < st4; c++) pts[i * st4 + c] = e.pts[i * stepS * st4 + c]; }
        if (k > 0) parts.push({ pts, k, stride: st4, m, name: e.name });
        continue;
      }
      if (!(total > 0) || !(e.area > 0) || !isFinite(e.area)) continue;
      const k = Math.max(8, Math.round((budget * e.area) / total)), pts = new Float32Array(k * 3);
      if (!e.P) {
        for (let i = 0; i < k; i++) for (let c = 0; c < 3; c++) pts[i * 3 + c] = e.min[c] + rnd() * (e.max[c] - e.min[c]);
      } else {
        const tri = e.tri, cum = e.cum, nt = e.nt, top = nt ? cum[nt - 1] : 0;
        if (!(top > 0)) continue;
        for (let i = 0; i < k; i++) {
          const r = rnd() * top;
          let lo = 0, hi = nt - 1;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
          let u = rnd(), v = rnd();
          if (u + v > 1) { u = 1 - u; v = 1 - v; }
          const o9 = lo * 9;
          for (let c = 0; c < 3; c++) pts[i * 3 + c] = tri[o9 + c] + u * (tri[o9 + 3 + c] - tri[o9 + c]) + v * (tri[o9 + 6 + c] - tri[o9 + c]);
        }
        e.tri = e.cum = null;
      }
      parts.push({ pts, k, stride: 3, m, name: e.name, box: !e.P });
    }
    return parts;
  }
  // Is this part STAGE, not subject (adapters' coreSet)? (wx, wy, wz, wr): its world bounding sphere;
  // (ex, ey, ez): its box extents in any consistent units; F = { px, py, pz (camera), tx, ty, tz (the
  // frame's centre at the target), Rf (the frame's half-size there, Infinity when unknown) }.
  // Returns 0 (subject) or why it is stage: 1 holds the camera (a dome, a room, a big floor), 3 a flat
  // part larger than the frame (a floor, a backdrop) — the furniture of a model viewer — or 2 far larger
  // than the frame, 4 wholly off the frame: OTHER GEOMETRY, which makes the page more than one object
  // (adapters count 2 and 4 in set.other; objectVerdict).
  function isStage(wx, wy, wz, wr, ex, ey, ez, F) {
    if (Math.hypot(wx - F.px, wy - F.py, wz - F.pz) <= wr) return 1;
    const big = Math.max(ex, ey, ez), thin = Math.min(ex, ey, ez);
    if (thin < 0.03 * big && wr > 1.5 * F.Rf) return 3;
    if (wr > 4 * F.Rf) return 2;
    return Math.hypot(wx - F.tx, wy - F.ty, wz - F.tz) - wr > 1.5 * F.Rf ? 4 : 0;
  }
  // The depth along the camera's view axis of a surface set's points (area-weighted: the points are spread by area).
  function subjectDepth(s, set) {
    const cw = s.cameraPose, fl = Math.hypot(cw[8], cw[9], cw[10]) || 1, ax = -cw[8] / fl, ay = -cw[9] / fl, az = -cw[10] / fl;
    let sum = 0, n = 0;
    for (const p of set.parts) {
      const m = p.m, q = p.pts, st4 = p.stride || 3;
      for (let i = 0, end = p.k * st4; i < end; i += st4) {
        const x = m[0] * q[i] + m[4] * q[i + 1] + m[8] * q[i + 2] + m[12] - cw[12];
        const y = m[1] * q[i] + m[5] * q[i + 1] + m[9] * q[i + 2] + m[13] - cw[13];
        const z = m[2] * q[i] + m[6] * q[i + 1] + m[10] * q[i + 2] + m[14] - cw[14];
        sum += x * ax + y * ay + z * az; n++;
      }
    }
    return n ? sum / n : 0;
  }
  // The frame for isStage, from a sampler and the convergence distance.
  function stageFrame(s, d) {
    const cw = s.cameraPose, fl = Math.hypot(cw[8], cw[9], cw[10]) || 1;
    const tanV = s.tanHalfFov !== undefined ? s.tanHalfFov : Math.tan(s.verticalFov / 2);
    return { px: cw[12], py: cw[13], pz: cw[14], tx: cw[12] - (cw[8] / fl) * d, ty: cw[13] - (cw[9] / fl) * d, tz: cw[14] - (cw[10] / fl) * d,
      Rf: d > 0 ? d * tanV * Math.max(1, s.aspect || 1) : Infinity };
  }
  // The k-th smallest of a[0..n) (quickselect, in place).
  function selectKth(a, n, k) {
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const pv = a[(lo + hi) >> 1];
      let i = lo, j = hi;
      while (i <= j) {
        while (a[i] < pv) i++;
        while (a[j] > pv) j--;
        if (i <= j) { const t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; }
      }
      if (k <= j) hi = j; else if (k >= i) lo = i; else return a[k];
    }
    return a[k];
  }

  // ------------------------------------------------------------ the display rig's pivot
  // RULE (David, panel 2026-09-29): in the display rig the virtual display's centre IS the pivot of
  // the object view, and on entering the rig it is the centre of the screen on the convergence plane
  // (page camera + forward × the convergence distance) — the point the camera rig converged on, so
  // nothing at that plane moves on the toggle.
  //
  // The portal rides the page camera at (0, 0, -d) (buildRig), which puts it at the right place on
  // entry. But the page's own navigation pivots wherever the page's controls do: a first-person
  // page (Spark's SparkControls, any pointer-look / FPS camera) turns the camera about ITSELF, so the
  // portal — 2 m ahead in an open world — swung across the view on every drag instead of the object
  // turning in place; an orbit page whose orbit centre is not the convergence point (a focus the
  // estimator chose) did the same about the wrong point. So, in the display rig only, the eyes are
  // composed from a RENDER camera instead of the page camera: the page camera's orientation, placed
  // so that its portal sits at the anchor c. Each change of the page camera is split into a rotation
  // about the point of its forward axis that moved least (the page's own pivot: the orbit target for
  // an orbit page, the camera itself for a first-person one) plus what is left, a translation; the
  // rotation is re-applied about c (it keeps the portal where it is), the translation moves c with
  // the page. A change of the convergence distance moves c along the view axis (the render camera
  // stays put). An orbit page that orbits the convergence point is untouched by this (its axis point
  // does not move); a cut (> 30° or > d in one frame) re-anchors on the page camera's axis, as
  // entering the rig does. The camera rig never goes through here ("2D to 3D is perfect").
  //
  // Returns t, the render camera's offset in the page camera's own axes (null = none), for eyePose;
  // m is the page camera's column-major world matrix at draw time. Cached per camera pose + distance,
  // so both eyes (and every chain pass) of one frame see the same t.
  const PIVOT_CUT_COS = Math.cos(Math.PI / 6);
  const ZERO3 = Object.freeze([0, 0, 0]);
  function pivotOffset(st, m) {
    // Core glass: the portal rides the page camera and the subject turns about the PAGE's pivot,
    // which then sits behind the glass (the Model Viewer's turntable, panel 2026-11-27).
    if (rigMode() !== 'display' || T.displayPivot === false || !m || (st.glass && st.glass.d > 0)) { st.piv = null; return null; }
    const d = scaleDistance(st), P = st.piv; // the portal's distance (buildRig places it at the scale distance)
    if (P && P.d === d) {
      let same = true;
      for (let k = 0; k < 16; k++) if (P.m[k] !== m[k]) { same = false; break; }
      if (same) return P.t;
    }
    const p = [m[12], m[13], m[14]];
    const fl = Math.hypot(m[8], m[9], m[10]) || 1;
    const f = [-m[8] / fl, -m[9] / fl, -m[10] / fl];
    let c = null;
    if (P) {
      const dp = [p[0] - P.p[0], p[1] - P.p[1], p[2] - P.p[2]];
      const u = [f[0] - P.f[0], f[1] - P.f[1], f[2] - P.f[2]];
      const uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
      // The axis point at depth s moves by dp + s·u; the page's pivot is the s where that is least.
      const s = uu > 1e-12 ? -(dp[0] * u[0] + dp[1] * u[1] + dp[2] * u[2]) / uu : 0;
      const tr = [dp[0] + s * u[0], dp[1] + s * u[1], dp[2] + s * u[2]];
      const cut = f[0] * P.f[0] + f[1] * P.f[1] + f[2] * P.f[2] < PIVOT_CUT_COS || Math.hypot(tr[0], tr[1], tr[2]) > P.d;
      if (!cut) {
        const dd = d - P.d;
        c = [P.c[0] + tr[0] + f[0] * dd, P.c[1] + tr[1] + f[1] * dd, P.c[2] + tr[2] + f[2] * dd];
      }
    }
    let t = ZERO3;
    if (!c) c = [p[0] + f[0] * d, p[1] + f[1] * d, p[2] + f[2] * d]; // (re-)anchored on the page camera's axis: t = 0
    else {
      // The render camera's centre v = c - f·d, in the page camera's own axes (scale included).
      const w = [c[0] - f[0] * d - p[0], c[1] - f[1] * d - p[1], c[2] - f[2] * d - p[2]];
      const ax = (k) => { const x = m[k], y = m[k + 1], z = m[k + 2], n = x * x + y * y + z * z || 1; return (x * w[0] + y * w[1] + z * w[2]) / n; };
      t = [ax(0), ax(4), ax(8)];
    }
    st.piv = { m: Float64Array.from(m), p, f, c, d, t };
    return t;
  }
  // Eye i's pose for the adapters' attach pattern (eye world = camera world × this): the runtime's
  // view transform, moved by the display rig's pivot offset (pivotOffset) when there is one.
  function eyePose(st, i, m) {
    const src = st.V[i].pose, t = pivotOffset(st, m), k = eyeScale(st);
    const none = !t || t === ZERO3 || (t[0] === 0 && t[1] === 0 && t[2] === 0);
    if (none && k === 1) return src;
    const o = st.Vp || (st.Vp = [new Float32Array(16), new Float32Array(16)]);
    o[i].set(src);
    if (k !== 1) { o[i][12] *= k; o[i][13] *= k; o[i][14] *= k; }
    if (!none) { o[i][12] += t[0]; o[i][13] += t[1]; o[i][14] += t[2]; }
    return o[i];
  }
  // THE BACKDROP (T.backdropDepth): the angles [about the page camera's up, about its right] by which eye i's
  // background at infinity is turned so that it is seen as a wall T.backdropDepth portal heights behind the
  // glass. The eye's own place (stereo AND look-around), so the wall behaves as a real one; null: leave it.
  // Display rig only, and as the depth fade brings the eyes onto the page camera the angles go to that
  // camera's own (the nominal viewer's), the same for both eyes. THROUGH the fade too (v0.9.5, tester 2026-12-02:
  // "at the very end of the switch back, the background snaps into depth at once"): the fade's rigs are the display
  // rig in camera form (rigFlatten: st.rigs.morph), and with the wall only on the display rig itself the background
  // was at infinity for the whole fade and jumped to the wall in the frame the fade ended. The eyes are in the page
  // camera's space on either form and the glass keeps its distance through the fade, so the same angles hold.
  function backdropShift(st, i) {
    const bd = +T.backdropDepth;
    const fade = T.backdropFade !== false && !st.morph && st.rigs && st.rig === st.rigs.morph; // (as eyeScale)
    if (!(bd > 0) || !st.rig || !(st.rig.type === 'display' || fade) || !st.V || !st.V[i] || !(st.dp0 > 0)) return null;
    const k = st.eyeK > 0 ? st.eyeK : 1, g = st.dp0 * k, q = st.V[i].pose;
    const tv = st.glass && st.glass.tv > 0 ? st.glass.tv : 0;
    if (!(g > 0) || !(tv > 0)) return null;
    const D = g + q[14] * k + bd * 2 * g * tv; // the eye to the wall
    if (!(D > 0)) return null;
    const o = st.bdA || (st.bdA = [0, 0]);
    o[0] = Math.atan2(q[12] * k, D); o[1] = -Math.atan2(q[13] * k, D);
    return o;
  }
  // The live portal distance over the one the rig was pushed at (buildRigMode, T.zoomLocal): read from
  // the page camera AS IT IS NOW (the adapters call eyePose while they compose a frame, after the
  // page's controls moved the camera), so the picture's scale and the camera move in the same frame.
  function eyeScale(st) {
    // the display rig and the depth fade's camera-form rigs (rigFlatten: st.rigs.morph outside a rig morph) are pushed at dp0
    if (!(st.dp0 > 0) || st.morph || !st.rig || !(st.rig.type === 'display' || (st.rigs && st.rig === st.rigs.morph))) return (st.eyeK = 1);
    const g = coreGlass(st) * site.convScale;
    return (st.eyeK = g > 0 ? g / st.dp0 : 1);
  }
  // A located eye in the page camera's space as it is drawn (scaled as eyePose does), for readers
  // outside a compose: the cursor's depth.
  function eyeDrawn(st, i) {
    const k = st.eyeK > 0 ? st.eyeK : 1;
    if (k === 1) return st.V[i].pose;
    const o = st.Vd || (st.Vd = [new Float32Array(16), new Float32Array(16)]);
    o[i].set(st.V[i].pose); o[i][12] *= k; o[i][13] *= k; o[i][14] *= k;
    return o[i];
  }
  // ------------------------------------------------------------ open scenes beyond splats (v0.7.12)
  // An open scene latches (fixed focus at real scale for the rest of the page) on ANY of:
  //   (c) a splat volume holds the camera, or it stands inside a bound with nothing bounded in view
  //       (estimateSubjectDistance, as in v0.7.11);
  //   (b) SURROUNDED: inside the bounded items' union box with geometry spanning the camera's height
  //       on >= T.surroundSides of its 4 horizontal sides, on T.surroundRuns consecutive estimates
  //       (a mesh level, a room of separate walls). A model on a big floor is not: the floor encloses
  //       the camera (never a side) and the model is on one side only (harness case a);
  //   (a) the camera WALKS (walkSignal): pointer lock on the canvas, first-person / fly controls the
  //       adapter recognises, or the page camera's motion over time.
  // Logged once, naming the signal: `open scene: walk: pointer lock on the canvas — fixed focus for the rest of this page`.
  // The glide of a re-taken focus (T.convRetake): the scale distance, and with it the focus, moved every frame
  // from the old distance to the new one, in equal ratios per unit time and eased at both ends.
  function convGlideTick(st) {
    const G = st.convGlide;
    if (!G) return;
    const S = st.rigScale;
    if (!S || S.open || st.conv.src !== 'estimator') { st.convGlide = null; st.convOffSince = 0; return; }
    const u = clamp((now() - G.t0) / Math.max(1, +T.convGlideMs || 1), 0, 1), e = u * u * (3 - 2 * u);
    S.d = G.from * Math.pow(G.to / G.from, e);
    st.conv.d = S.d;
    if (u >= 1) { st.convGlide = null; st.convOffSince = 0; }
  }
  function latchOpen(st, why) {
    if (st.openLatched || lockedObject(st)) return;
    // decided as a bounded scene already: kept (T.lateOpen), unless the page is walked through
    if (T.lateOpen !== 'any' && st.rigScale && !st.rigScale.open && !/^walk/.test(why)) { if (!st.lateOpenNoted) { st.lateOpenNoted = true; info(`open scene (${why}) after the scale was decided: the scale and the focus are kept`); } return; }
    st.openLatched = true; st.openWhy = why; st.openByWalk = /^walk/.test(why);
    info(`open scene: ${why} — fixed focus for the rest of this page`);
    demote(st, `open scene: ${why}`);
    st.objLike = false;
    if (site.rigChoice === 'auto' && site.rig === 'display') fadeRig(st, 'camera', `open scene: ${why}`);
  }
  // The followed subject of an open scene (T.follow). Every 30 session frames the adapter's items (followItems: key,
  // centre, radius, skinned) that are compact and near the middle of the frame become tracks; every T.walkEveryFrames
  // each track is checked again, and dropped once it leaves that zone or its distance changes by more than FOLLOW_RATIO.
  // A track whose camera has travelled T.followTravel x its distance is followed; an animated figure wins over anything
  // else, then the largest in the picture. The one that is followed is read every frame and held to less: in frame.
  const FOLLOW_RATIO = 1.6;
  function followTick(st) {
    const ad = st.ad, t = now();
    if (T.follow === false || typeof ad.followItems !== 'function') return;
    let F = st.follow;
    if (!(st.openLatched && st.conv.src === 'fixed' && st.active)) { st.follow = null; return; }
    if (!F) F = st.follow = { w: 0, on: false, d: 0, scale: 0, to: 0, cur: null, name: '', tracks: new Map(), cam: null, travel: 0, seen: 0, at: t, slow: 0, offSince: 0, n: 0, noted: 0 };
    const dt = Math.max(0, t - F.at);
    F.at = t;
    const n = F.n++, scan = n % 30 === 0, check = scan || n % Math.max(1, T.walkEveryFrames | 0) === 0;
    if (check || F.cur) {
      let s = null;
      try { s = ad.sampler(st); } catch (e) { s = null; }
      if (s && s.cameraPose) {
        const c = s.cameraPose, vm = s.viewMatrix || invert4(c);
        const tanV = s.tanHalfFov !== undefined ? s.tanHalfFov : Math.tan(s.verticalFov / 2), tanH = tanV * (s.aspect || 1);
        // view depth of an item, or 0: outside `zone` x the frame, behind the camera, or not compact there
        const depthOfItem = (it, zone) => {
          if (!it || !(it.r > 0)) return 0;
          const z = -(vm[2] * it.x + vm[6] * it.y + vm[10] * it.z + vm[14]);
          if (!(z > (s.near > 0 ? s.near : 0)) || !isFinite(z) || it.r > 0.5 * z || it.r < 0.02 * z * tanV) return 0;
          const vx = vm[0] * it.x + vm[4] * it.y + vm[8] * it.z + vm[12], vy = vm[1] * it.x + vm[5] * it.y + vm[9] * it.z + vm[13];
          return Math.abs(vx) <= zone * z * tanH && Math.abs(vy) <= zone * z * tanV ? z : 0;
        };
        if (check) {
          // A jump of the camera (a respawn, another camera) starts every track again: it says nothing about following.
          const p = [c[12], c[13], c[14]], step = F.cam ? Math.hypot(p[0] - F.cam[0], p[1] - F.cam[1], p[2] - F.cam[2]) : 0;
          F.cam = p; F.travel += step;
          if (scan) ad.followItems(st, (it) => {
            if (F.tracks.size >= 256 || F.tracks.has(it.key)) return;
            const z = depthOfItem(it, 0.5);
            if (z > 0) F.tracks.set(it.key, { z0: z, from: F.travel, size: it.r / z, skinned: it.skinned });
          });
          let best = null, bk = null;
          for (const [key, K] of F.tracks) {
            const it = ad.followItem(st, key), z = depthOfItem(it, 0.5);
            if (!(z > 0) || z > K.z0 * FOLLOW_RATIO || z * FOLLOW_RATIO < K.z0) { F.tracks.delete(key); continue; }
            if (step > 4 * z) { K.from = F.travel; K.z0 = z; continue; }
            K.size = it.r / z;
            if (F.travel - K.from < (+T.followTravel || 1) * z) continue;
            if (!best || (K.skinned && !best.skinned) || (K.skinned === best.skinned && K.size > best.size)) { best = K; bk = key; K.z = z; K.name = it.name; }
          }
          if (best && !F.cur) {
            F.cur = bk; F.name = best.name; F.slow = t + 1000; F.seen = t;
            if (!(F.w > 0)) F.d = F.scale = F.to = best.z;
            else if (Math.abs(Math.log(best.z / F.to)) > Math.log(FOLLOW_RATIO)) F.to = best.z; // the scale it had is kept for about the same distance
            if (F.noted++ < 3) info(`the camera follows ${F.name ? `"${F.name}"` : 'a subject'}, ${best.z.toPrecision(3)} units away: the focus is on it (scale m2v ${((depthOf('camera') * F.to * site.convScale) / 0.5).toPrecision(3)})`);
          }
        }
        if (F.cur) {
          const z = depthOfItem(ad.followItem(st, F.cur), 1);
          if (z > 0) {
            F.seen = t;
            F.d *= Math.pow(z / F.d, 1 - Math.exp(-dt / (t < F.slow ? 400 : 120)));
            // the scale is taken once; only a distance that stays well away from it takes it again
            if (Math.abs(Math.log(z / F.to)) <= Math.log(FOLLOW_RATIO)) F.offSince = 0;
            else if (!F.offSince) F.offSince = t;
            else if (t - F.offSince > (+T.convRetakeMs || 3000)) { F.to = z; F.offSince = 0; }
          } else if (t - F.seen > (+T.followLostMs || 0)) { F.cur = null; F.tracks.clear(); if (F.noted <= 3) info('the followed subject is gone: back to the open scene\'s fixed focus'); }
        }
      }
    }
    F.scale *= F.scale > 0 ? Math.pow(F.to / F.scale, 1 - Math.exp(-dt / 500)) : 1;
    F.u = clamp((F.u || 0) + ((F.cur ? 1 : -1) * dt) / Math.max(1, +T.followMs || 1), 0, 1);
    F.w = F.u * F.u * (3 - 2 * F.u);
  }
  function walkTick(st) {
    if (T.openWalk === false || st.openLatched || !st.active) return;
    const why = walkSignal(st);
    if (why) { latchOpen(st, `walk: ${why}`); estimateConvergence(st, false); }
  }
  // The motion classifier, conservative. Every T.walkEveryFrames session frames the page camera's
  // change is split as pivotOffset does: a rotation about the point of its forward axis that moved
  // least (an orbit's target, or the camera itself) plus the translation that pivot does not explain.
  // A walk is BOTH: that unexplained translation summing to T.walkTravel x the scene's scale AND
  // T.walkTurnDeg of turning about a point near the camera (|pivot| < T.walkPivotFrac x scale). An
  // orbit (any radius, scripted turntables too) turns about a far pivot and leaves no translation; a
  // dolly / zoom to a target, a pan and a scripted slide translate without turning; a cut (> 30 deg or
  // > the scale in one sample: preset views, a camera switch) is skipped, not counted.
  function walkSignal(st) {
    const c = walkHint(st);
    if (c) return c;
    let s = null;
    try { s = st.ad.sampler(st); } catch (e) { s = null; }
    if (!s || !s.cameraPose) return null;
    const m = s.cameraPose, fl = Math.hypot(m[8], m[9], m[10]) || 1;
    const p = [m[12], m[13], m[14]], f = [-m[8] / fl, -m[9] / fl, -m[10] / fl];
    const scale = Math.min(st.conv.d > 0 ? st.conv.d : Infinity, st.sceneExtent > 0 ? st.sceneExtent : Infinity);
    const W = st.walk;
    const S = (st.walk = { p, f, travel: W ? W.travel : 0, turn: W ? W.turn : 0 });
    if (!W || !isFinite(scale)) return null;
    const dp = [p[0] - W.p[0], p[1] - W.p[1], p[2] - W.p[2]];
    const u = [f[0] - W.f[0], f[1] - W.f[1], f[2] - W.f[2]];
    const uu = u[0] * u[0] + u[1] * u[1] + u[2] * u[2];
    const ang = Math.acos(clamp(f[0] * W.f[0] + f[1] * W.f[1] + f[2] * W.f[2], -1, 1));
    const sP = uu > 1e-12 ? -(dp[0] * u[0] + dp[1] * u[1] + dp[2] * u[2]) / uu : 0;
    const tr = Math.hypot(dp[0] + sP * u[0], dp[1] + sP * u[1], dp[2] + sP * u[2]);
    if (ang > Math.PI / 6 || Math.hypot(dp[0], dp[1], dp[2]) > scale) return null; // a cut
    S.travel += tr;
    if (ang > 1e-4 && Math.abs(sP) < (+T.walkPivotFrac || 0.25) * scale) S.turn += ang;
    if (S.travel >= (+T.walkTravel || 0.5) * scale && S.turn >= ((+T.walkTurnDeg || 20) * Math.PI) / 180) {
      return `the camera moved ${S.travel.toPrecision(3)} units and turned ${Math.round((S.turn * 180) / Math.PI)} deg about itself (scene scale ${scale.toPrecision(3)})`;
    }
    return null;
  }

  // ------------------------------------------------------------ eyes anchored on the page camera (v0.7.12)
  // RULE (David): keep the page's original camera; add only IPD + convergence. The runtime's camera rig
  // (XR_DXR_view_rig section 3, dxr_camera3d_compute_view) places an eye at m2v x (the eye relative to
  // the CANVAS centre, z minus the nominal distance), its centre pulled toward the canvas axis by
  // parallaxFactor. So with a tracked or nominal viewer the eyes sit m2v x pf x (nominal - canvas
  // centre) off the page camera: the viewer's height above the window centre plus the canvas's offset
  // on the panel, times m2v (arrival.space <= 0.7.10: eyes ~5.6 units above the page camera). Here the
  // nominal viewer is mapped EXACTLY onto the page camera: that rest offset r is subtracted from both
  // eyes, and each frustum is re-sheared for its new position so the screen window stays centred on
  // the page camera's axis at the convergence distance (an eye at rest sees the author's frustum
  // exactly; off-axis per eye, the convergence plane keeps zero disparity). Only the head's DEVIATION
  // from nominal is left, scaled by m2v x pf as before; on an estimator / target scale it is clamped to
  // T.eyeLeanMax x the nearest surface in view, so leaning in cannot carry the eyes into the model.
  // Open (fixed) scenes keep the anchor (rest = page camera) without the clamp: at real scale the
  // deviation is the viewer's real head motion. The display rig (a portal) is untouched.
  // Needs XRDisplayInfo.nominalViewerPosition and the panel size (DisplayXR Browser patch 0221+);
  // without them the views are used as they come (logged once).
  const ZERO_POS = { x: 0, y: 0, z: 0 };
  function anchorEyes(st) {
    st.anchor = null;
    const rig = st.rig;
    if (T.eyeAnchor === false || !rig || rig.type !== 'camera') return;
    const nom = nominalOf(st);
    if (!nom) return;
    const m2v = rig.metersToVirtual > 0 ? rig.metersToVirtual : 1, pf = +rig.parallaxFactor || 0, invd = +rig.convergenceDiopters || 0;
    const aw = st.anchorW === undefined ? 1 : clamp(st.anchorW, 0, 1); // 1; < 1 only while a rig morph is in flight (rigMorph)
    if (!(aw > 0)) return;
    // the eyes' rest centre: the nominal viewer's offset (weighted by anchorW) from the rig's own pose. A camera rig in camera
    // form between the page camera and the display rig (rigMorph / rigFlatten) stands back along its axis (position.z); that
    // is where the eyes belong, not a head deviation (counted as one, the eye-lean clamp pulled them toward the subject: the
    // GL level's eyes at blend 0.5 missed the portal's corners by 0.10 of the half-frame).
    const rp = rig.position || ZERO_POS;
    const r = [aw * m2v * pf * (nom.x - nom.cx) + (+rp.x || 0), aw * m2v * pf * (nom.y - nom.cy) + (+rp.y || 0), +rp.z || 0];
    const A = st.V[0].pose, Bp = st.V[1].pose;
    const c = [(A[12] + Bp[12]) / 2, (A[13] + Bp[13]) / 2, (A[14] + Bp[14]) / 2];
    const dev = [c[0] - r[0], c[1] - r[1], c[2] - r[2]];
    // The views are float32: a deviation below their resolution at this offset is rounding, not a head
    // (an eye at rest must land exactly on the page camera, frame after frame).
    if (Math.hypot(dev[0], dev[1], dev[2]) < 1e-6 * (1 + Math.hypot(r[0], r[1], r[2]) + Math.hypot(c[0], c[1], c[2]))) dev[0] = dev[1] = dev[2] = 0;
    const dl = Math.hypot(dev[0], dev[1], dev[2]);
    let lim = Infinity;
    if (st.follow && st.follow.w > 0) lim = ((+T.eyeLeanMax || 0.5) * st.follow.d) / st.follow.w;
    if (st.conv.src !== 'fixed') {
      const nr = Math.min(st.conv.d > 0 ? st.conv.d : Infinity, st.nearSurf > 0 ? st.nearSurf : Infinity);
      if (isFinite(nr)) lim = (+T.eyeLeanMax || 0.5) * nr;
    }
    const k = 1 + ((dl > lim ? lim / dl : 1) - 1) * aw;
    for (const V of st.V) {
      const e = V.pose, P = V.proj;
      // the new eye: its offset in the pair, about the rig's pose plus the (clamped) head deviation
      const n = [dev[0] * k + e[12] - c[0] + (+rp.x || 0), dev[1] * k + e[13] - c[1] + (+rp.y || 0), dev[2] * k + e[14] - c[2] + (+rp.z || 0)];
      const a = 1 + (e[14] - (+rp.z || 0)) * invd, b = 1 + (n[2] - (+rp.z || 0)) * invd; // the frustum's shear is about the rig's pose
      if (invd > 0 && a > 0.05 && b > 0.05) {
        // dxr_offaxis_projection: tan = (ro -/+ shear.x) / (1 + shear.z), shear = eye x invd, so
        // P[8] = -shear.x / ro, P[0] = (1 + shear.z) / ro (P[9], P[5] likewise on y).
        const p0 = P[0], p5 = P[5];
        P[8] -= ((n[0] - e[12]) * invd * p0) / a; P[9] -= ((n[1] - e[13]) * invd * p5) / a;
        P[0] = (p0 * b) / a; P[5] = (p5 * b) / a;
      }
      e[12] = n[0]; e[13] = n[1]; e[14] = n[2];
    }
    st.anchor = { r, dev: dl, lim: isFinite(lim) ? lim : null, clamped: k < 1 };
  }
  // The nominal viewer and the canvas centre, in metres, display space (origin at the panel centre,
  // +y up). The canvas centre is the page's own estimate of the rect the browser hands the runtime:
  // window.screenX / Y + the browser chrome + the element's client rect (as the SDK's tileScreenRect;
  // exact at 100 % page zoom), refreshed every 30 session frames (scroll, window moves).
  // The nominal viewer: XRDisplayInfo.nominalViewerPosition when the browser reports it; else
  // T.nominalFallback, the one the runtime actually uses on the displays it ships for (the Leia SR plug-in
  // reports (0, 0.1, 0.6) m — `displayxr-cli info`: "SR nominal viewing position" — and sim_display
  // 0.1 m up too; the camera rig takes only y and z, x is 0). Only x / y matter here (the runtime
  // subtracts z itself). DisplayXR Browser 1.10.6 reports the panel size but no nominal viewer.
  // Logged once per canvas: which nominal the anchor uses.
  function nominalOf(st) {
    const di = st.di, rep = di && di.nominalViewerPosition;
    const W = di && di.displayPixelWidth, H = di && di.displayPixelHeight, wm = di && di.displayWidthMeters, hm = di && di.displayHeightMeters;
    if (!(W > 0 && H > 0 && wm > 0 && hm > 0)) {
      if (di && !st.anchorNoted) { st.anchorNoted = true; info('eye anchor: the display reports no panel size — eyes as the runtime places them'); }
      return null;
    }
    const fb = Array.isArray(T.nominalFallback) ? T.nominalFallback : [0, 0.1, 0.6];
    const reported = !!(rep && rep.z > 0);
    const nv = reported ? rep : { x: +fb[0] || 0, y: +fb[1] || 0, z: +fb[2] || 0.6 };
    if (!st.anchorNoted) {
      st.anchorNoted = true;
      info(`eye anchor: nominal viewer (${(+nv.x || 0).toFixed(3)}, ${(+nv.y || 0).toFixed(3)}, ${(+nv.z).toFixed(3)}) m ${reported ? 'as the display reports it' : 'by fallback (the display reports none; the runtime Leia SR / sim-display nominal)'} — the page camera is that viewer`);
    }
    if (!st.nomC || st.stats.xrFrames - st.nomC.at >= 30 || st.stats.xrFrames < st.nomC.at) {
      let cx = 0, cy = 0;
      try {
        const rc = st.canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, sc = window.screen || {};
        const k = sc.width > 0 ? W / sc.width : dpr; // screen DIP -> panel pixels
        const chromeX = Math.max(0, (window.outerWidth - window.innerWidth) / 2), chromeY = Math.max(0, window.outerHeight - window.innerHeight);
        const x = (window.screenX - (sc.availLeft || 0) + chromeX) * k + (rc.left + rc.width / 2) * dpr;
        const y = (window.screenY - (sc.availTop || 0) + chromeY) * k + (rc.top + rc.height / 2) * dpr;
        cx = (x - W / 2) * (wm / W); cy = -(y - H / 2) * (hm / H);
      } catch (e) { /* the panel centre */ }
      st.nomC = { at: st.stats.xrFrames, cx: isFinite(cx) ? cx : 0, cy: isFinite(cy) ? cy : 0 };
    }
    return { x: +nv.x || 0, y: +nv.y || 0, z: +nv.z, cx: st.nomC.cx, cy: st.nomC.cy };
  }
  // Convergence, three tiers: (1) the page's explicit target when it has one and the camera is
  // actually looking at it; else, in an OPEN scene (the camera stands inside a world: a sampled bound
  // holds it, or it stands among a volume's pieces), (3) a FIXED focus T.openSceneConvM (2) units ahead
  // at real scale (buildRig), as legacy WebXR did (David's call, 2026-09-28; T.openSceneMode
  // 'percentile' restores the 0.5.3 room rule instead); else (2) the scene estimator on what is in
  // view (an object viewer: the camera outside every bound).
  // OPEN LATCHES (v0.7.11, #319): once a state's scene has been open it stays 'fixed: open scene' for
  // the rest of that state (the canvas, this document), bounded props in view or not. arrival.space
  // has ~400 meshes (props, signs, portals) inside its splat world: before, any one in view made the
  // scene "bounded" and the source flipped between the estimator (m2v ∝ d) and the fixed rig every
  // 30 frames as the viewer walked: the depth kept changing on the panel. The page's explicit target
  // still wins over the latch, as over the open rule. (The 0.7.x rule 'a subject appearing in an open
  // scene takes over again' is gone with it.)
  // Where a convergence may sit: inside the page camera's depth range (2 x near .. 0.9 x far). A page
  // that fits near / far to its content's bounds has no usable range until the content exists:
  // lepoly.com's camera reports far = -Infinity while its model streams in, which made every clamp
  // -Infinity, and that became the convergence and then the frozen scale (m2v 1e-6: a flat rig for
  // the whole activation). An unusable side (not finite, not positive, far <= near) bounds nothing.
  function convRange(s) {
    const n = s.near > 0 && isFinite(s.near) ? s.near : 0, f = s.far > n && isFinite(s.far) ? s.far : Infinity;
    const lo = n * 2, hi = f * 0.9;
    return hi > lo ? [lo, hi] : [0, Infinity];
  }
  // Returns false when there was nothing to go on (targetOnly: no usable target).
  function estimateConvergence(st, snap, targetOnly) {
    const s = st.ad.sampler(st);
    if (!s) return false;
    if (!st.openLatched && typeof st.ad.world === 'function') { const w = st.ad.world(st); if (w) latchOpen(st, w); }
    let d = T.convTarget ? targetDepth(st, s) : 0, src = 'target', raw = d;
    if (!(d > 0)) {
      if (targetOnly) return false;
      src = 'estimator'; st.conv.via = null;
      const o = {};
      d = st.openLatched ? 0 : estimateSubjectDistance(s, o);
      raw = d > 0 && isFinite(d) ? d : 0; // a real estimate (not the fallback below)
      st.inView = st.openLatched ? -1 : o.inView | 0; // setScaleOnce: nothing in view yet = keep waiting
      if (!st.openLatched) {
        if (o.near > 0) st.nearSurf = o.near; // the nearest surface in view (anchorEyes' lean clamp)
        st.nearIn = o.nearIn > 0 ? o.nearIn : 0; // the nearest compact thing in frame (T.convNearCap)
        if (o.extent > 0) st.sceneExtent = o.extent; // the bounded items' size (walkTick's scale)
        // Surrounded (v0.7.12): on T.surroundRuns consecutive estimates, so one odd frame does not latch.
        st.surroundRuns = !o.open && o.surround && T.openSurround !== false ? (st.surroundRuns || 0) + 1 : 0;
        if (st.surroundRuns >= Math.max(1, T.surroundRuns | 0)) latchOpen(st, `surrounded: ${o.surround}`);
      }
      if ((st.openLatched || o.open) && !lockedObject(st)) {
        if (!st.openLatched) latchOpen(st, o.why || 'the camera stands inside a world');
        src = 'fixed'; st.conv.via = 'open scene'; d = +T.openSceneConvM || 2;
        // Scale sanity, a note only: a world whose typical depth in view is millimetres or
        // kilometres is probably not in metres, and the 2 m focus will read wrong there.
        if (o.p > 0 && !st.scaleWarned && (o.p < 0.2 || o.p > 200)) {
          st.scaleWarned = true;
          info(`open scene: the ${Math.round(clamp(+T.convRoomPercentile || 0.7, 0.05, 0.95) * 100)}th-percentile depth in view is ${o.p.toPrecision(3)} units: the scene may not be metric; use Focus nearer / farther`);
        }
      } else if (!(d > 0) || !isFinite(d)) d = st.conv.d > 0 && isFinite(st.conv.d) ? st.conv.d : Math.max((s.near > 0 && isFinite(s.near) ? s.near : 0) * 50, 1);
    }
    // ONE FOCUS (T.convFreeze): once the scale is decided on the estimator, that distance is the focus.
    if (src === 'estimator' && T.convFreeze !== false && st.rigScale && !st.rigScale.open && st.rigScale.d > 0 && /^estimator/.test(st.rigScale.basis || '')) {
      const F = st.rigScale, rt = +T.convRetake;
      if (rt > 0 && raw > 0 && !st.convGlide) {
        let est = clamp(raw, convRange(s)[0], convRange(s)[1]);
        const nc = +T.convNearCap;
        if (nc > 0 && st.nearIn > 0 && est > (1 + nc) * st.nearIn) {
          est = (1 + nc) * st.nearIn; // also when the focus already stands beyond it: it comes back in
          if (!st.nearCapNoted) { st.nearCapNoted = true; info(`focus kept near: what is in view is ${raw.toPrecision(3)} units away in the middle, and the nearest thing in frame ${st.nearIn.toPrecision(3)}; a re-take stops at ${((1 + nc) * st.nearIn).toPrecision(3)} units`); }
        }
        if (Math.abs(Math.log(est / F.d)) > Math.log(1 + rt)) {
          if (!st.convOffSince) st.convOffSince = now();
          else if (now() - st.convOffSince >= (+T.convRetakeMs || 0)) {
            st.convGlide = { from: F.d, to: est, t0: now() };
            info(`focus re-taken for a change of scene: ${F.d.toPrecision(3)} -> ${est.toPrecision(3)} units (in view there for ${((now() - st.convOffSince) / 1000).toFixed(1)} s), over ${(+T.convGlideMs / 1000).toFixed(1)} s`);
          }
        } else st.convOffSince = 0;
      }
      d = F.d; snap = true;
    }
    // Kept inside the page's clip range (convRange: only on the sides that are usable), except the FIXED
    // focus: it is a distance in front of the viewer, not a point of the scene, and a page that moves
    // its far plane about (the supersplat viewer in fly mode had far 0.01 for a moment: the focus read
    // 0.009 units, panel 2026-11-27) must not drag it.
    const [lo, hi] = convRange(s);
    d = src === 'fixed' ? Math.max(d, lo) : clamp(d, lo, hi);
    // Eased: a convergence that snaps pulls the whole scene through the glass in one frame. The
    // fixed focus is constant and snaps (entering it changes the rig's scale in the same frame anyway).
    // The page's own target is exact, and the page's controls are the only thing that moves it: followed
    // in the same frame (eased, a zoom read as the focus catching up with it; panel 2026-11-27). The ease is
    // for the estimator (a noisy measurement) and for a change of source.
    st.conv.d = snap || !st.conv.d || src === 'fixed' || (src === 'target' && st.conv.src === 'target') ? d : st.conv.d + (d - st.conv.d) * 0.25;
    const was = st.conv.src;
    st.conv.src = src;
    setScaleOnce(st, src, raw > 0 ? clamp(raw, lo, hi) : 0);
    if (was !== src && st.active) notify(); // the chip shows the source ('fixed')
    if (st.active && st.convLogged) settleLog(st);
    return true;
  }
  // The go-live line prints the convergence of the first frame, often the fallback (5.00, estimator)
  // before the page's splats / model / bounds have loaded; the real value arrives later, eased. One
  // follow-up line once the source or the value has MOVED from what was logged (> 5 %) and the eased
  // value is at rest (< 1 % per step): "convergence settled: 2.95 units (estimator)". Product log
  // (the browser's log is where a tester reads it): at most one line per 2 s, three per document.
  let settleLines = 0, settleAt = -Infinity;
  function settleLog(st) {
    const L = st.convLogged, d = st.conv.d, prev = st.convPrev;
    st.convPrev = d;
    const moved = st.conv.src !== L.src || st.conv.via !== L.via || Math.abs(d - L.d) > 0.05 * L.d;
    if (!moved || !(prev > 0) || Math.abs(d - prev) > 0.01 * d) return;
    if (settleLines >= 3 || now() - settleAt < 2000) return;
    settleLines++; settleAt = now();
    st.convLogged = { d, src: st.conv.src, via: st.conv.via };
    info(`convergence settled: ${d.toPrecision(3)} units (${convText(st)})`);
  }
  // The target's depth along the camera's view axis, or 0 when there is no target or the camera is
  // not looking at it (conservative: a lookAt the camera has since moved away from is stale). A
  // camera that looked at the point has it on its axis; allow a quarter of the half-FOV of drift.
  function targetDepth(st, s) {
    let t = null;
    try { t = st.ad.target ? st.ad.target(st) : null; } catch (e) { t = null; }
    if (!t || !isFinite(t.x) || !isFinite(t.y) || !isFinite(t.z)) return 0;
    // A walking camera's lookAt / setTarget is a look direction, not a subject (three's FirstPersonControls
    // looks at a point 100 ahead every frame): once a walk latched the scene open, only a controls'
    // orbit target (OrbitControls .target, CameraControls focusPoint, an ArcRotateCamera) still wins (v0.7.12).
    if (st.openByWalk && /lookAt|setTarget/.test(t.via || '')) return 0;
    const vm = s.viewMatrix || invert4(s.cameraPose);
    const vx = vm[0] * t.x + vm[4] * t.y + vm[8] * t.z + vm[12];
    const vy = vm[1] * t.x + vm[5] * t.y + vm[9] * t.z + vm[13];
    const z = -(vm[2] * t.x + vm[6] * t.y + vm[10] * t.z + vm[14]);
    const [lo, hi] = convRange(s);
    if (!(z > lo) || !(z < hi)) return 0;
    const tanV = s.tanHalfFov !== undefined ? s.tanHalfFov : Math.tan(s.verticalFov / 2);
    if (Math.hypot(vx, vy) / z > 0.25 * tanV) return 0;
    st.conv.via = t.via || null;
    return z;
  }
  // 4x4 column-major inverse (for samplers that only give the camera pose).
  function invert4(m) {
    const o = new Float64Array(16);
    const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3], a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
    const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11], a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return o;
    det = 1 / det;
    o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det; o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det; o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det; o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det; o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det; o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det; o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det; o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det; o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return o;
  }
  // Where the viewer is meant to look, from the scene's bounds alone. Objects whose bounding sphere
  // holds the camera (a sky, a floor, a room) are not a subject. If the camera sees the rest from
  // outside, converge on its centre (a viewer page); if it stands among it, take the
  // apparent-size-weighted median depth of what is in view (a world).
  //
  // sampler = {
  //   cameraPose,    column-major 4x4 camera-to-world (the eye rig is attached to it)
  //   viewMatrix?,   its inverse, if the engine already has one (else inverted here)
  //   verticalFov,   radians, zoom included          tanHalfFov?  tan(verticalFov/2), if the engine has it
  //   aspect, near, far,
  //   forEachBounds(cb)  calls cb(wx, wy, wz, worldRadius, among?) per drawable in view layers; stop when cb returns false.
  //                      among = true: the item is a piece of a volume that holds the camera (a room-scale splat
  //                      world fed as its splats in view): the camera stands among the items, so the median rule applies
  // }
  //
  // out (optional), T.openSceneMode 'fixed' only: out.open = true when the scene is OPEN: the camera
  // stands inside a WORLD, i.e. a splat volume holds it (cb's isSplat: a PlayCanvas gsplat's bound) or
  // it stands among a volume's pieces (three.js Spark: `among`); bounded props in view do not veto it
  // (v0.7.11, #319: arrival.space's ~400 meshes inside its splat world did). A bound that holds the
  // camera but is NOT a splat volume (a floor plane, a skybox / dome mesh, a room mesh) makes the scene
  // open only when nothing bounded is in view, as before: an object viewer on a 40-unit floor (harness
  // case a) is still an object viewer. The caller then uses the fixed focus (and latches it), and
  // out.p is the T.convRoomPercentile depth of what is in view (0 if nothing), for a scale-sanity note
  // only. A camera outside every bound is never open: the estimator below.
  // forEachBounds(cb): cb(wx, wy, wz, worldRadius, among?, isSplat?).
  function estimateSubjectDistance(s, out) {
    const cw = s.cameraPose;
    const vm = s.viewMatrix || invert4(cw);
    const px = cw[12], py = cw[13], pz = cw[14];
    const tanV = s.tanHalfFov !== undefined ? s.tanHalfFov : Math.tan(s.verticalFov / 2), aspect = s.aspect || 1;
    const near = s.near;
    const fixedMode = T.openSceneMode !== 'percentile';
    let items = [];
    let n = 0, among = false, enclosing = 0, world = 0, bounded = 0;
    // The surround test (v0.7.12): the bounded items' union box, and which of the 4 horizontal sides
    // (front / right / back / left of the camera's heading, world +Y up) hold an item that spans the
    // camera's height. A floor (below), a ceiling (above) and anything enclosing the camera do not count.
    const B = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    let fx = -cw[8], fz = -cw[10];
    const fl = Math.hypot(fx, fz);
    if (fl > 1e-6) { fx /= fl; fz /= fl; } else { fx = 0; fz = -1; } // looking straight up / down: any heading
    let sides = 0;
    s.forEachBounds((wx, wy, wz, wr, inVolume, isSplat) => {
      if (n >= 4000) return false;
      n++;
      if (Math.hypot(wx - px, wy - py, wz - pz) <= wr) { enclosing++; if (isSplat) world++; return true; }
      if (inVolume) { among = true; enclosing++; world++; }
      else {
        B[0] = Math.min(B[0], wx - wr); B[1] = Math.min(B[1], wy - wr); B[2] = Math.min(B[2], wz - wr);
        B[3] = Math.max(B[3], wx + wr); B[4] = Math.max(B[4], wy + wr); B[5] = Math.max(B[5], wz + wr);
        const dx = wx - px, dz = wz - pz;
        if (Math.abs(wy - py) <= wr && Math.hypot(dx, dz) > 1e-6) {
          const fwd = dx * fx + dz * fz, right = -dx * fz + dz * fx; // right = forward × up
          sides |= Math.abs(fwd) >= Math.abs(right) ? (fwd > 0 ? 1 : 4) : (right > 0 ? 2 : 8);
        }
      }
      const vx = vm[0] * wx + vm[4] * wy + vm[8] * wz + vm[12];
      const vy = vm[1] * wx + vm[5] * wy + vm[9] * wz + vm[13];
      const z = -(vm[2] * wx + vm[6] * wy + vm[10] * wz + vm[14]);
      if (z <= near) return true;
      if (Math.abs(vx) - wr > z * tanV * aspect * 1.2 || Math.abs(vy) - wr > z * tanV * 1.2) return true; // out of view
      items.push({ z, r: wr, x: wx, y: wy, w: wz, v: !!inVolume, vx, vy });
      if (!inVolume) bounded++;
      return true;
    });
    if (out) {
      out.inView = items.length; // what the estimate had to go on (0: nothing in view yet)
      // The nearest surface in view (bounding spheres: conservative), and the bounded items' size.
      let nr = Infinity;
      for (const it of items) if (!it.v) nr = Math.min(nr, Math.max(it.z - it.r, near));
      out.near = isFinite(nr) ? nr : 0;
      // The nearest COMPACT thing in frame (T.convNearCap): wholly ahead of the camera and small against its distance
      // (not a floor, a dome, a terrain tile), its centre inside the frame, at least 1 % of the frame's half height.
      // The low 2 % of them by depth, so one stray item does not decide.
      const cz = [];
      for (const it of items) if (!it.v && it.r < 0.5 * it.z && it.r >= 0.01 * it.z * tanV && Math.abs(it.vx) <= it.z * tanV * aspect && Math.abs(it.vy) <= it.z * tanV) cz.push(it.z);
      cz.sort((a, b) => a - b);
      out.nearIn = cz.length ? cz[Math.floor(0.02 * (cz.length - 1))] : 0;
      out.extent = B[3] >= B[0] ? Math.hypot(B[3] - B[0], B[4] - B[1], B[5] - B[2]) / 2 : 0;
      const inside = px >= B[0] && px <= B[3] && py >= B[1] && py <= B[4] && pz >= B[2] && pz <= B[5];
      const nSides = ((sides & 1) && 1) + ((sides & 2) && 1) + ((sides & 4) && 1) + ((sides & 8) && 1);
      out.surround = fixedMode && inside && nSides >= Math.max(1, T.surroundSides | 0) ? `geometry on ${nSides} of 4 sides at the camera's height, inside the scene's bounds` : '';
    }
    if (fixedMode && (world || (enclosing && !bounded))) {
      if (out) {
        out.open = true; out.p = items.length ? weightedPercentile(items, clamp(+T.convRoomPercentile || 0.7, 0.05, 0.95)) : 0;
        out.why = world ? 'the camera stands inside a world (a splat volume holds it)' : 'the camera stands inside a world (nothing bounded in view)';
      }
      return 0;
    }
    if (!items.length) return 0;
    let cx = 0, cy = 0, cz = 0, ws = 0;
    for (const it of items) { const k = it.r * it.r + 1e-12; cx += it.x * k; cy += it.y * k; cz += it.w * k; ws += k; }
    cx /= ws; cy /= ws; cz /= ws;
    let R = 0;
    for (const it of items) R = Math.max(R, Math.hypot(it.x - cx, it.y - cy, it.w - cz) + it.r);
    if (!among && Math.hypot(cx - px, cy - py, cz - pz) > R) return -(vm[2] * cx + vm[6] * cy + vm[10] * cz + vm[14]);
    // 'percentile' mode only (in 'fixed' mode an open scene returned above). Inside a volume (a room): converge on the space the camera looks INTO, not the nearest big
    // surface. Apparent-size weighting makes the floor / wall just ahead dominate the weight, so the
    // weighted median lands on it (Marble world, panel 2026-09-28: 1.62 with the room beyond). With
    // metersToVirtual ∝ d (buildRig), content at depth z sits at depth × (1 − d/z) IPD of disparity:
    // everything behind the glass is capped at `depth` whatever d is, so a near d packs the whole
    // room into the far band (z = 3d already reads 2/3 of the maximum) — "disparity is huge". A
    // farther d spreads the room across the band and costs only crossed disparity on the nearer
    // share, depth × (d/z − 1). So converge at a HIGH percentile p of the weighted depths
    // (T.convRoomPercentile): the glass sits inside the room, the nearer p of what is seen comes
    // forward of it (the floor at the frame's edge), the rest spreads behind it. Outside a volume
    // (a subject seen among other meshes) the median stands.
    return weightedPercentile(items, among ? clamp(+T.convRoomPercentile || 0.5, 0.05, 0.95) : 0.5);
  }
  // The q-percentile of the items' depths, each weighted by its apparent size (r/z)^2, capped at 1.
  function weightedPercentile(items, q) {
    items.sort((a, b) => a.z - b.z);
    let tot = 0;
    for (const it of items) { it.k = Math.min(1, (it.r / it.z) ** 2); tot += it.k; }
    let acc = 0;
    for (const it of items) { acc += it.k; if (acc >= tot * q) return it.z; }
    return items[items.length - 1].z;
  }
  // TEST ONLY (T.fakeViews): a parallel-axis pair with sheared frusta converging at the rig's
  // distance, so the SBS plumbing can be exercised on an instance whose session reports no eyes.
  // A real session never takes this path: the runtime owns the off-axis math.
  function fakeViews(st) {
    const p = st.ad.fakeViewParams(st);
    const d = Math.max(1e-6, (st.conv.d || 1) * site.convScale);
    const b = (0.063 * depthOf('camera') * d) / 0.5;
    const nr = p.near, fr = p.far, t = p.t, a = p.aspect;
    for (let i = 0; i < 2; i++) {
      const ex = (i === 0 ? -0.5 : 0.5) * b;
      const sh = (-ex * nr) / d;
      const o = st.V[i].proj, l = -t * a + sh, r = t * a + sh;
      o.fill(0);
      o[0] = (2 * nr) / (r - l); o[5] = nr / t; o[8] = (r + l) / (r - l);
      o[10] = -(fr + nr) / (fr - nr); o[11] = -1; o[14] = (-2 * fr * nr) / (fr - nr);
      const q = st.V[i].pose;
      q.fill(0); q[0] = q[5] = q[10] = q[15] = 1; q[12] = ex;
    }
  }

  // ------------------------------------------------------------ the cover (woven-canvas rules, rule 5)
  function coverBackground(el) {
    for (let e = el.parentElement; e; e = e.parentElement) {
      const bg = getComputedStyle(e).backgroundColor;
      if (bg && bg !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(bg)) return bg;
    }
    return '#fff';
  }
  // A STILL of the last mono frame, taken in the task that drew it (after surface.flush(): on WebGPU the
  // engine's frame may still be encoded but not submitted). It is not refreshed afterwards:
  // measured on a weave-less instance, drawImage() from a canvas that has an XRDisplayLayer bound
  // returns an empty image, so a live feed would blank the cover. It sits in the canvas's own
  // stacking context (next sibling, same z-index), so page chrome drawn over the canvas stays over it.
  // On an ASYNC surface (WebGPU) both covers come from the surface's GPU read-back, never from
  // drawImage / toDataURL of the canvas (after present that is EMPTY into a GPU-backed 2D canvas,
  // P-W0 probe): the go-live cover is PREPARED (pre = true: returned, not inserted, st.cover untouched)
  // one frame before the flip (flip() waits for it), the out-cover is inserted once its read lands.
  function makeCover(st, eyeOnly, pre) {
    try {
      const cv = st.canvas, cs = getComputedStyle(cv);
      const c = document.createElement('canvas');
      const dpr = window.devicePixelRatio || 1;
      c.setAttribute('data-dxr-auto3d-cover', '');
      const fixed = cs.position === 'fixed';
      const box = fixed ? cv.getBoundingClientRect() : { left: cv.offsetLeft, top: cv.offsetTop, width: cv.offsetWidth, height: cv.offsetHeight };
      c.width = Math.max(1, Math.round(box.width * dpr));
      c.height = Math.max(1, Math.round(box.height * dpr));
      Object.assign(c.style, {
        position: fixed ? 'fixed' : 'absolute', left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px',
        zIndex: cs.zIndex, pointerEvents: 'none', margin: '0', padding: '0', border: '0', background: coverBackground(cv),
      });
      const sf = surfaceOf(st);
      let ready = null;
      if (eyeOnly && st.R) {
        // Left eye of the flat pair. drawImage() of the layer-bound canvas is EMPTY on the panel
        // (above), so the surface reads it back from the page's context instead: WebGL readPixels
        // (synchronous), WebGPU a copy of the current texture (mapped after this task).
        let got = false;
        try { got = sf ? sf.readEye(st, c) : false; } catch (e) { got = false; }
        if (got && typeof got.then === 'function') {
          // Async: a drawImage still NOW (the current texture expires with this task), replaced by
          // the read-back once mapped; the out-cover goes in only after that (takeOutCover).
          c.getContext('2d').drawImage(cv, 0, 0, st.R.eyeW, st.R.eyeH, 0, 0, c.width, c.height);
          ready = got.then((ok) => {
            st.outCoverVia = ok ? 'readback' : 'drawImage';
            if (!ok) warnOnce('outcover', `could not read the flat frame back from ${apiName(sf)} — the 3D->2D cover may be blank`);
          }, () => { st.outCoverVia = 'drawImage'; });
        } else if (got) st.outCoverVia = 'readback';
        else {
          st.outCoverVia = 'drawImage';
          warnOnce('outcover', `could not read the flat frame back from ${apiName(sf)} — the 3D->2D cover may be blank`);
          if (sf) sf.flush();
          c.getContext('2d').drawImage(cv, 0, 0, st.R.eyeW, st.R.eyeH, 0, 0, c.width, c.height);
        }
      }
      else if (pre) {
        let got = false;
        try { got = sf ? sf.readFrame(st, c) : false; } catch (e) { got = false; }
        if (got && typeof got.then === 'function') ready = got.then((ok) => { if (!ok) warnOnce('incover', `could not read the mono frame back from ${apiName(sf)} — the 2D->3D cover may be blank`); });
        else { if (sf) sf.flush(); c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height); } // no read-back (no COPY_SRC, HDR): the drawing task's drawImage
      }
      else { if (sf) sf.flush(); c.getContext('2d').drawImage(cv, 0, 0, c.width, c.height); } // the mono frame drawn in this same task
      if (T.coverImg !== false) {
        // An <img>, not a <canvas> (panel run 2026-09-27): a canvas congruent with the tile is woven with
        // it (weave dumps showed the mono cover as the SBS input = David's 'big double image' at go-live).
        // An <img> stays plain 2D over the tile. T.coverImg = false restores the canvas cover.
        const img = document.createElement('img');
        img.setAttribute('data-dxr-auto3d-cover', ''); img.alt = '';
        // 'sync' keeps cc from checker-imaging it: a large image is otherwise skipped on its first
        // raster, and the box paints only its background for a frame (the page-colour flash at 3D->2D).
        if (eyeOnly) img.decoding = 'sync';
        if (ready) ready = ready.then(() => { img.src = c.toDataURL('image/png'); });
        else img.src = c.toDataURL('image/png');
        img.style.cssText = c.style.cssText; img.style.objectFit = 'fill';
        // NOT AN OPAQUE OCCLUDER (v0.8.0): under a fully opaque cover the compositor drops the canvas's quad
        // (occlusion), the browser cannot join it into the weave ('no-quad'), and the join only starts when
        // the cover goes: the frames in between show the raw pair. Just under 1, the canvas still draws
        // beneath it, the join happens while it is covered, and wovenState can be waited for (tickCover).
        if (!eyeOnly && T.coverOpacity > 0 && T.coverOpacity < 1) img.style.opacity = String(T.coverOpacity);
        if (pre) return { el: img, fixed, ready: (ready || Promise.resolve()).then(() => (typeof img.decode === 'function' ? img.decode() : null)).then(() => true, () => true) };
        if (!eyeOnly) insertCover(cv, img); // the out-cover is inserted by its caller, once decoded
        st.cover = ready ? { el: img, fixed, out: !!eyeOnly, ready } : { el: img, fixed, out: !!eyeOnly };
        return;
      }
      if (pre) return { el: c, fixed, ready: (ready || Promise.resolve()).then(() => true) };
      insertCover(cv, c);
      st.cover = { el: c, fixed };
    } catch (e) { if (pre) return null; st.cover = null; }
  }
  function insertCover(cv, el) {
    if (cv.parentNode) cv.parentNode.insertBefore(el, cv.nextSibling);
    else (document.body || document.documentElement).appendChild(el);
  }
  function tickCover(st, t) {
    const cv = st.cover;
    if (!cv) {
      // Dropped at coverMaxMs with no stereo frame: the depth fades in from the first one instead.
      if (st.coverForced && st.stats.stereo > (st.stereo0 || 0)) { st.coverForced = false; if (st.rampK < 1 && !st.ramp && st.rigScale) startRamp(st, 1); }
      return;
    }
    // THE BROWSER'S WORD (v0.8.0): where it reports XRDisplayLayer.wovenState, the cover stays until the
    // layer reads 'woven' (the canvas has been joined into the weave), up to T.coverMaxMs. A fixed hold
    // is a guess: on a heavy page (a product viewer in an iframe, panel 2026-11-27) the join took 1.3 s,
    // 0.1 s after the 1.2 s hold, and the raw side-by-side pair showed in between.
    let joined = true, ws = null;
    try { if (st.layer && 'wovenState' in st.layer) { ws = st.layer.wovenState; joined = ws === 'woven'; } } catch (e) { joined = true; }
    const hold = st.reHold && ws !== null && +T.reHoldMs >= 0 ? Math.min(T.holdMs, +T.reHoldMs) : T.holdMs;
    if (!cv.out && st.layerAt > 0 && t - st.layerAt >= hold && st.stats.stereo > 0 && joined) {
      dropCover(st); // a hard cut, never a fade: the picture under it is flat (rampK 0) and fades in from here
      st.coverDropAt = t; // the frame-rate guard's warm-up counts from here
      st.wasLive = true;
      info(`cover released ${Math.round(t - st.layerAt)} ms after the layer (hold ${hold} ms${hold !== T.holdMs ? ', a canvas that was live before' : ''}${ws ? `, the browser reports the canvas ${ws}` : ''})`);
      if (st.rampK < 1 && st.rigScale) startRamp(st, 1); // else it fades in once the scale is set (scaleReady)
      return;
    }
    // NEVER UNCOVER A RAW PAIR (v0.8.0, David 2026-11-27: "can never happen"). At the cover's maximum, with
    // stereo frames coming and a browser that says the canvas is NOT woven, the picture under the cover
    // is the raw side-by-side store: go back to 2D instead (the store is mono again before the cover
    // goes), and leave the page alone for a while.
    if (!cv.out && T.coverMaxMs > 0 && st.layerAt > 0 && t - st.layerAt >= T.coverMaxMs && ws !== null && !joined && st.stats.stereo > 0) {
      // Something of the page's over the canvas (a loading overlay: an opaque cover makes the compositor
      // drop the canvas's quad, and the browser has nothing to join): try again as soon as it is gone,
      // not in 30 s on a page that may have stopped drawing by then (an asset viewer that streams its
      // model under a full-size overlay stayed 2D for good, panel 2026-11-28).
      const over = T.waitUncovered === false ? [] : overCanvas(st.canvas);
      info(`the browser did not weave the canvas within ${T.coverMaxMs} ms (it reports ${ws}): staying 2D` + (over.length ? `; ${over.length} page element(s) lie over the canvas (${desc(over[0])}), trying again when that changes` : ''));
      st.nextTry = now() + 30000;
      if (over.length) waitUncovered(st, over);
      stand(st, `the browser did not weave the canvas (wovenState ${ws})`);
      return;
    }
    if (!cv.out && T.coverMaxMs > 0 && st.layerAt > 0 && t - st.layerAt >= T.coverMaxMs) {
      // R6: a display is there (displayOk) but nobody is tracked, so no stereo frame ever comes and the
      // cover would stay up forever. Drop it anyway: with no views the pair under it is flat (both eyes
      // on the page camera), i.e. the mono picture, and the chip shows amber. rampK stays 0 until the
      // first stereo frame (above), so depth never pops in un-faded.
      dropCover(st);
      st.coverDropAt = t;
      st.coverForced = true;
      info(`cover released at its ${T.coverMaxMs} ms maximum with no 2-view frame yet (nobody tracked?): flat until the eyes arrive`);
      return;
    }
    if (cv.fixed) {
      const rect = st.canvas.getBoundingClientRect();
      Object.assign(cv.el.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
    }
  }
  function dropCover(st) { if (st.cover) { st.cover.el.remove(); st.cover = null; } }

  // ------------------------------------------------------------ status, notify, ctl
  // A canvas the adapter can see but will not convert for a structural reason (post-effects,
  // several cameras, WebGPU) — the reason a tester (HUD) or the host (report) gets for a flat page.
  const flatNote = () => {
    for (const w of tracked) { const st = w.deref(); if (st && st.flatReason) return st; }
    return null;
  };
  const liftedNote = () => {
    for (const w of tracked) { const st = w.deref(); if (st && st.lifted) return st; }
    return null;
  };
  // One status for the chip, the dev HUD and the host. Report statuses:
  //   'live' | 'converting' | 'standdown' | 'optout' | 'guard' | 'offer' | 'off' | 'flat' | 'idle'
  function statusOf() {
    const st = owner;
    if (foreign) return { status: 'standdown', reason: foreign };
    if (S.optedOut()) return { status: 'optout' };
    if (guard.tripped) return { status: 'guard', reason: guard.tripped };
    if (guard.retrying) return { status: 'converting', engine: (st || lastTarget || {}).engine, reason: guard.retrying };
    if (st && st.active && st.nd) return { status: 'flat', engine: st.engine, reason: 'no-display' };
    // Live but no stereo frame drawn yet (nobody tracked): not 3D to anyone, so 'converting'. The chip
    // still shows (amber) once the cover is down: `waiting`.
    if (st && st.active && st.stats.stereo <= (st.stereo0 || 0)) return { status: 'converting', engine: st.engine, waiting: true };
    if (st && st.active) return { status: 'live', engine: st.engine };
    if (st && (st.pending || st.armed)) return { status: 'converting', engine: st.engine };
    // A canvas Convert to 3D took, and nothing else to convert or offer: a stand-down for that canvas.
    if (!st && !candidate) { const lf = liftedNote(); if (lf) return { status: 'standdown', engine: lf.engine, reason: 'lifted' }; }
    if (!on()) return { status: site.decision === 'offer' && once === null ? 'offer' : 'off' };
    if (!st && winFlat && lastTarget) return { status: 'flat', engine: lastTarget.engine, reason: 'window-2d' };
    if (!st && lastTarget && lastTarget.noDisplay) return { status: 'flat', engine: lastTarget.engine, reason: 'no-display' };
    const flat = flatNote();
    if (flat) return { status: 'flat', engine: flat.engine, reason: flat.flatReason };
    return { status: 'idle' };
  }
  function status() {
    const s = statusOf(), t = lastTarget || candidate;
    return {
      state: s.status, reason: s.reason || null, waiting: !!s.waiting, engine: s.engine || (t ? t.engine : null), canvas: t ? t.canvas : null,
      rig: rigMode(), rigAuto: site.rigChoice === 'auto', depth: depthOf(), depths: { camera: depthOf('camera'), display: depthOf('display') },
      convScale: site.convScale, convSource: owner && owner.active ? convSource(owner) : null,
      convText: owner && owner.active ? convText(owner) : null, convergence: owner && owner.active ? owner.conv.d * site.convScale : null, rigSupported: HAS_RIG, haveViews: !!(owner && owner.haveViews), tracking: !!(owner && owner.eyesOn),
      // For the chip (read-only facts; it never touches the state): the site switch, the cover over
      // the target (in- or out-cover) and when the layer came up (it keys its live moment off
      // layerAt + holdMs, risk R6: the cover may stay up with nobody seated), the depth fade.
      enabled: on(), cover: t && t.cover ? t.cover.el : null, coverUp: !!(t && t.cover && !t.cover.out),
      resuming: +T.resumeMs > 0 && on() && (resumeUntil > now() || !!(owner && owner.reHold && owner.cover && !owner.cover.out)),
      layerAt: t && t.layer ? t.layerAt : 0, holdMs: T.holdMs, ramping: !!(owner && owner.ramp), retrying: !!guard.retrying,
    };
  }
  let lastReport = '';
  const listeners = [];
  let chip = null, dev = null; // created below, before any adapter can call notify()
  function notify() {
    const s = statusOf();
    const key = `${s.status}|${s.engine || ''}|${s.reason || ''}`;
    if (key !== lastReport) {
      lastReport = key;
      try { cap.report(s.waiting ? { status: s.status, engine: s.engine } : s); } catch (e) { warnOnce('report', 'could not report the status', e); }
    }
    if (chip) chip.update(status());
    if (dev) dev.hud();
    for (const cb of listeners.slice()) { try { cb(); } catch (e) { warnOnce('onchange', 'a status listener threw', e); } }
  }
  const remember = (opts) => !(opts && opts.remember === false);
  // The controller the chip and the dev hotkeys share. Every call notifies; remember: false saves nothing.
  const ctl = Object.freeze({
    status,
    setEnabled(v, opts) { setEnabled(v, opts); },
    setRig(m, opts) {
      site.rig = m === 'display' ? 'display' : 'camera';
      site.rigChoice = site.rig; // the user chose: no automatic rig for this document (and the site, when remembered)
      info(`${site.rig} rig for`, location.origin);
      if (remember(opts)) save({ rig: site.rig });
      notify();
    },
    // The ACTIVE rig's depth (joint ipd + parallax on both rigs).
    setDepth(v, opts) {
      setDepth(+v);
      if (remember(opts)) save({ depths: { ...site.depths } });
      notify();
    },
    // Convergence: +1 farther (x 1.15), -1 nearer, 0 back to automatic (scale 1).
    nudgeFocus(dir, opts) {
      site.convScale = dir > 0 ? clamp(site.convScale * 1.15, CONV_SCALE_MIN, CONV_SCALE_MAX) : dir < 0 ? clamp(site.convScale / 1.15, CONV_SCALE_MIN, CONV_SCALE_MAX) : 1;
      if (remember(opts)) save({ convScale: site.convScale });
      notify();
    },
    // The active rig's default depth and the automatic convergence.
    reset(opts) {
      setDepth(DEFAULT_DEPTH[rigMode()]);
      site.convScale = 1;
      if (remember(opts)) save({ depths: { ...site.depths }, convScale: site.convScale });
      notify();
    },
    onChange(cb) { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },
  });

  // Standing down for the rest of the document (the page owns XR, opted out, the guard blocked): the
  // sentinel's detection traps and polls have nothing left to find.
  let retired = false;
  function standDownForGood() {
    if (retired) return;
    retired = true;
    try { S.disarm(); } catch (e) { /* ignore */ }
  }

  // Product behaviour, not a dev feature (risk R8): leaving the page releases the session at once.
  window.addEventListener('pagehide', () => { if (owner) stand(owner, 'pagehide'); if (winFlat) { const w = winFlat; winFlat = null; closeWatch(w); } });

  // ------------------------------------------------------------ the parts
  const meta = {}; // per-engine facts adapters publish (three.js revision, PlayCanvas detection path, …)
  const core = {
    VERSION, TAG, HAS_RIG, DEFAULT_DEPTH, DEPTH_MIN, DEPTH_MAX, CONV_SCALE_MIN, CONV_SCALE_MAX, T, site, cfg,
    intrinsics: S.intrinsics,
    get owner() { return owner; },
    get foreign() { return foreign; },
    get retired() { return retired; }, // stood down for good: the adapters' detection entry points are no-ops
    get lastTarget() { return lastTarget; },
    on, meta, tracked, engines,
    registerEngine(name) { if (!engines.includes(name)) engines.push(name); },
    info, warnOnce, clamp, now, desc, realW, realH, CANVAS_W, CANVAS_H,
    newState, noteFlat, claims, considerActivation, canvasPlacement, cssEffect, flip, stand, monoDrawn, drew, yieldTo, notify, turnOff, save, standDownForGood, wake,
    realSizeFor, fitEyes, virtualizeCanvas, unvirtualizeCanvas,
    buildRig, pivotOffset, eyePose, backdropShift, sampleSurface, isStage, stageFrame, estimateSubjectDistance, estimateConvergence, invert4, fakeViews,
    makeCover, dropCover, takeOutCover, surfaces, surfaceOf, readGlEye: surfaces.readGlEye,
    rigMode, depthOf, convSource, convText, rampK, flatNote, statusOf, setEnabled,
  };
  const guard = dxrGuard(core);
  chip = dxrChip(ctl, S);
  core.chip = chip; // dev.js: __dxrAuto3D.chip()
  dev = cfg.dev ? dxrDev(core, ctl) : null;
  const en = cfg.engines || {};
  const three = en.three === false ? null : dxrThree(core);
  const playcanvas = en.playcanvas === false ? null : dxrPlayCanvas(core);
  const babylon = en.babylon === false ? null : dxrBabylon(core);
  const globe = en.globe === false ? null : dxrGlobe(core, dxrGlTap(core));
  gl = en.gl === false ? null : dxrGl(core);
  // THE BARE-WEBGL ARBITER (v0.9.0): the sentinel's one hand-off for a WebGL context no engine adapter claimed
  // (sentinel.js, bare WebGL contexts). Both routes decide by behaviour, in this order, and a canvas belongs to
  // at most one of them: the globe part watches the draws first and keeps a TILED WORLD (many per-draw clip
  // matrices on one surface with relief); a context that draws with one camera for every draw (an engine's
  // layout: a few clip matrices shared by many draws) it gives away, at once, to the GL-level adapter, which
  // converts only a canvas drawn with a perspective camera. A WebGL1 context (no wrappers, rec null) is the
  // globe part's alone. Both attach to the one set of wrappers the sentinel installed at the context's creation.
  const webgl = globe || gl ? {
    consider(canvas, ctx, rec) {
      if (claims(canvas, 'WebGL')) { try { if (rec) rec.unwrap(); } catch (e) { /* ignore */ } return; }
      const toGl = (why) => {
        if (gl && rec) { if (why) info(`WebGL canvas ${desc(canvas)}: not a tiled world (${why}), the GL level looks at it`); gl.consider(canvas, ctx, rec); }
        else if (rec) { try { rec.unwrap(); } catch (e) { /* ignore */ } }
      };
      if (globe) globe.consider(canvas, ctx, rec, toGl); else toGl(null);
    },
  } : null;

  // The page may have asked for inline-3D / WebXR before the core was loaded.
  S.onForeign(yieldTo);
  if (S.foreign()) yieldTo(S.foreign());
  info(`core armed (v${VERSION})`, on() ? '' : '(OFF for this site)');
  notify();
  // THE BROWSER'S SWITCH, LIVE (v0.9.3; cap.listen, sentinel.js): 3D on / off for this site from the browser's
  // shortcut, bubble or menu, applied to the document as it stands (the depth fades to the page's own picture,
  // or back) instead of a reload. On while already on = look again (setEnabled wakes every canvas).
  const hostEnabled = (v) => { setEnabled(!!v, { host: true }); return true; };
  return { ctl, three, playcanvas, babylon, globe, gl, webgl, hostEnabled, claims: (c) => claims(c, 'WebGL') };
}
