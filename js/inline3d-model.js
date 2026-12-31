// inline3d-model.js — a glTF/GLB model as an inline-3D window, in one call.
//
// EXPERIMENTAL. Not covered by the SDK's 1.x semver promise — see docs/sdk-stability.md.
//
//   import { createInline3D } from '@displayxr/inline3d';
//   import { addModel } from '@displayxr/inline3d/model';
//
//   const wall = await createInline3D();
//   const lamp = addModel(wall, canvas, 'lamp.glb', { virtualDisplayHeight: 0.3 });
//   lamp.exclude(document.getElementById('buy'));
//
// Deliberately the same options, the same handle and the same framing behaviour as ./splat, so a
// catalogue can switch a product between a captured splat and a vendor mesh by changing one word.
// That symmetry is the point: retailers already hold glTF for a slice of their catalogue, and
// rendering those unchanged is a far stronger claim than "re-capture everything".
//
// Requires `three` as a peer, and resolves GLTFLoader from `three/addons/`. That mapping is
// already mandatory for anyone using ./splat (Spark reaches into three/addons internally), so
// this adds no new requirement — but on a bare importmap it must be declared:
//
//   "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/"
//
// You can also hand the class in directly (`opts.GLTFLoader`) and skip the specifier entirely.
//
// ── COMPRESSED ASSETS ───────────────────────────────────────────────────────────────────────
// "Render the catalogue unchanged" is only true if the catalogue's actual files load, and a real
// e-commerce GLB is nearly always Draco-compressed. A bare GLTFLoader cannot decode any of the
// three compression extensions — it throws, it does not degrade — so this module inspects the
// asset's `extensionsUsed` before parsing and attaches exactly the decoders it declares:
//
//   KHR_draco_mesh_compression  → DRACOLoader   (needs decoder files SERVED by your page)
//   KHR_texture_basisu          → KTX2Loader    (needs transcoder files SERVED by your page)
//   EXT_meshopt_compression     → MeshoptDecoder (pure JS, nothing to serve)
//
// Nothing is imported or instantiated for an asset that declares none of them — an uncompressed
// GLB costs exactly what it did before. The decoder BINARIES are deliberately not fetched from a
// CDN: pages that ship this SDK include offline kiosk builds, so the default looks for them on
// your own origin (`/draco/`, `/basis/`) and `opts.decoderPath` moves that. See
// docs/authoring-inline-3d.md#compressed-gltf.

import { guardedAttach, attachModelStereo, attachComfortDepth, resolveDepthOption, framedSubjectBounds } from './inline3d-splat-shared.js';
import * as THREE from 'three';
import { EyeCamera, EdgeFeather, DepthCursor, raycastHitTest, displayRig } from './inline3d-three.js';
import { resolveCursorOption } from './inline3d-cursor-depth.js';
import { CURSOR_MODEL_RAYS_PER_FRAME } from './inline3d-cursor-perf.js';
import { SceneViewer } from './inline3d-viewer.js';
import { robustFrame, meshesOfThreeObject, resolveFraming, fitOptionsOf, attachModelGlass } from './inline3d-model-frame.js';
// Procedural — built in memory, no asset to serve. Imported eagerly rather than lazily because it
// is the default lighting path, so deferring it would only add a frame of unlit content.
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

/**
 * `cursor: 'depth'`'s hit test over the model: three's plain raycast at once, then the
 * BVH-accelerated one (./inline3d-cursor-bvh.js, with its vendored three-mesh-bvh slice) as soon as
 * that module arrives. Called on opt-in ONLY — the one place the module is imported, dynamically,
 * so a page without the cursor never downloads it (ADR-046 §0). If it cannot load, the plain
 * raycast simply stays.
 */
function cursorHitTest(content) {
  const plain = raycastHitTest(THREE, [content]);
  let fast = null;
  let failed = false;
  import('./inline3d-cursor-bvh.js').then(
    (m) => {
      fast = m.bvhHitTest(THREE, [content]);
    },
    (err) => {
      failed = true;
      console.warn('[inline3d/model] cursor: depth: the BVH pick could not load; using the plain raycast.', err);
    },
  );
  const hitTest = (origin, direction) => (fast ? fast(origin, direction) : plain(origin, direction));
  /** Diagnostics (`cursor: { debug }`): which pick is answering. */
  hitTest.info = () => (fast ? fast.info() : { mode: failed ? 'plain (bvh failed to load)' : 'plain (bvh loading)' });
  return hitTest;
}

/** Cached across calls so a grid of models resolves the loader module once. */
let _GLTFLoader = null;

async function resolveLoader(injected) {
  if (injected) return injected;
  if (!_GLTFLoader) {
    const mod = await import('three/addons/loaders/GLTFLoader.js');
    _GLTFLoader = mod.GLTFLoader;
  }
  return _GLTFLoader;
}

// ── the three compression extensions, and everything needed to talk about them ───────────────

/**
 * One entry per decoder: the glTF extension that demands it, where its class lives, where its
 * runtime files live, and which option overrides each. The error messages are generated from
 * this table, so a message can never name an option that does not exist.
 *
 * `load` is a thunk around a **literal** `import()` and `module` is the same specifier as a
 * string, and the duplication is deliberate. A bundler can only follow an import whose specifier
 * is written out at the call site: `import(spec.module)` — reading the string out of this table —
 * is an *expression*, which webpack/Turbopack/rollup cannot resolve, so they emit
 * "Critical dependency: the request of a dependency is an expression" at build time and a stub
 * that throws `Cannot find module …` at runtime. That made EVERY compressed asset unloadable for
 * every bundler consumer, while the bare-importmap path (which resolves at runtime and does not
 * care) kept working — so it survived the samples. The string stays because the error messages
 * quote it; the thunk is what actually loads.
 */
const DECODERS = {
  draco: {
    ext: 'KHR_draco_mesh_compression',
    label: 'Draco mesh compression',
    module: 'three/addons/loaders/DRACOLoader.js',
    load: () => import('three/addons/loaders/DRACOLoader.js'),
    exportName: 'DRACOLoader',
    option: 'DRACOLoader',
    pathKey: 'draco',
    files: 'three/examples/jsm/libs/draco/',
    attach: (loader, d) => loader.setDRACOLoader(d),
  },
  ktx2: {
    ext: 'KHR_texture_basisu',
    label: 'KTX2 / Basis Universal textures',
    module: 'three/addons/loaders/KTX2Loader.js',
    load: () => import('three/addons/loaders/KTX2Loader.js'),
    exportName: 'KTX2Loader',
    option: 'KTX2Loader',
    pathKey: 'basis',
    files: 'three/examples/jsm/libs/basis/',
    attach: (loader, d) => loader.setKTX2Loader(d),
  },
  meshopt: {
    ext: 'EXT_meshopt_compression',
    label: 'meshopt compression',
    module: 'three/addons/libs/meshopt_decoder.module.js',
    load: () => import('three/addons/libs/meshopt_decoder.module.js'),
    exportName: 'MeshoptDecoder',
    option: 'meshoptDecoder',
    pathKey: null, // pure JS + inlined wasm; nothing for the page to serve
    files: null,
    attach: (loader, d) => loader.setMeshoptDecoder(d),
  },
};

const DECODER_KINDS = /** @type {const} */ (['draco', 'ktx2', 'meshopt']);

/**
 * Where the decoder binaries are expected on YOUR origin. Not a CDN, on purpose — see the header.
 * `/draco/` and `/basis/` are the paths three's own examples use, and the ones every "copy these
 * two folders into public/" recipe on the web produces.
 */
const DEFAULT_DECODER_PATH = { draco: '/draco/', basis: '/basis/' };

/** `'/vendor/'` → `{draco:'/vendor/draco/', basis:'/vendor/basis/'}`; an object overrides per-key. */
function normalizeDecoderPath(v) {
  if (!v) return { ...DEFAULT_DECODER_PATH };
  if (typeof v === 'string') {
    const base = v.endsWith('/') ? v : `${v}/`;
    return { draco: `${base}draco/`, basis: `${base}basis/` };
  }
  return {
    draco: v.draco || DEFAULT_DECODER_PATH.draco,
    basis: v.basis || v.ktx2 || DEFAULT_DECODER_PATH.basis,
  };
}

/**
 * Decoders are SHARED across tiles, ref-counted by configuration key. A DRACOLoader owns a worker
 * pool; a catalogue grid of twelve products must not stand up twelve of them, and one tile's
 * `remove()` must not tear down the pool the other eleven are decoding on. Injected decoders never
 * enter this map — they belong to the caller, who disposes them.
 */
const _shared = new Map(); // key -> { refs, p: Promise<decoder> }

function acquireShared(key, make) {
  let e = _shared.get(key);
  if (!e) {
    e = { refs: 0, p: make() };
    // A failed build must not poison every later attempt with a rejected promise.
    e.p.catch(() => _shared.delete(key));
    _shared.set(key, e);
  }
  e.refs++;
  return e.p;
}

function releaseShared(key) {
  const e = _shared.get(key);
  if (!e || --e.refs > 0) return;
  _shared.delete(key);
  e.p.then((d) => d?.dispose?.()).catch(() => {});
}

/**
 * Import (or accept) a decoder and configure it. `injected` may be a class OR a ready instance —
 * MeshoptDecoder is a namespace object rather than a class, and a caller who already holds a
 * configured DRACOLoader should be able to hand THAT in rather than a constructor.
 *
 * `decoderPath` is applied only to instances WE construct. An instance you hand in is used exactly
 * as you configured it: silently rewriting its decoder path would make injection useless for the
 * one thing people inject for, which is pointing it somewhere unusual.
 */
async function buildDecoder(kind, paths, injected) {
  const spec = DECODERS[kind];
  let thing = injected;
  if (!thing) {
    // spec.load(), never `import(spec.module)` — see the note on DECODERS. One literal specifier
    // per kind is what makes this analysable, and a bundler then code-splits each decoder into
    // its own chunk, still fetched only for an asset that declares the extension.
    const mod = await spec.load();
    thing = mod[spec.exportName];
    if (!thing) throw new Error(`${spec.module} has no export "${spec.exportName}"`);
  }
  if (typeof thing !== 'function') return thing; // already an instance (or the meshopt namespace)
  const d = new thing();
  if (kind === 'draco') d.setDecoderPath?.(paths.draco);
  if (kind === 'ktx2') d.setTranscoderPath?.(paths.basis);
  return d;
}

/** @returns {Promise<{decoder:object, key:string|null}>} `key` is set when the tile took a share. */
async function getDecoder(kind, paths, injected, renderer) {
  let decoder;
  let key = null;
  if (injected) {
    decoder = await buildDecoder(kind, paths, injected);
  } else {
    const p = DECODERS[kind].pathKey;
    key = `${kind}|${p ? paths[p] : ''}`;
    decoder = await acquireShared(key, () => buildDecoder(kind, paths, null));
  }
  if (kind === 'ktx2') {
    // MUST run with the renderer that will sample the texture: detectSupport reads the context's
    // compressed-texture extensions to pick a transcode target. Re-run per tile because the shared
    // instance may have been built against a sibling's context; it is a cheap flag assignment.
    decoder.detectSupport?.(renderer);
    // And then force the transcoder to load NOW, because KTX2 is the one decoder that fails
    // SILENTLY: GLTFLoader swallows a texture-load rejection, so a mis-served transcoder resolves
    // a model with ZERO textures and no error at all (measured on three r180 — 7 textures became
    // 0, `ready` resolved). init() turns that into a rejection naming the URL it could not fetch.
    await decoder.init?.();
  }
  return { decoder, key };
}

// ── asset inspection ─────────────────────────────────────────────────────────────────────────

const GLB_MAGIC = 0x46546c67; // 'glTF', little-endian
const GLB_CHUNK_JSON = 0x4e4f534a; // 'JSON'

/**
 * Fetch the asset ONCE and read its glTF JSON header. The bytes are handed to `loader.parse()`
 * afterwards, so inspecting costs no extra request — this replaces the loader's own fetch rather
 * than adding to it.
 */
async function fetchAndInspect(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${src}`);
  const buffer = await res.arrayBuffer();
  return { buffer, json: gltfJsonOf(buffer) };
}

function gltfJsonOf(buffer) {
  const view = new DataView(buffer);
  const text = new TextDecoder();
  if (buffer.byteLength >= 20 && view.getUint32(0, true) === GLB_MAGIC) {
    const len = view.getUint32(12, true);
    if (view.getUint32(16, true) !== GLB_CHUNK_JSON) return null;
    return JSON.parse(text.decode(new Uint8Array(buffer, 20, len)));
  }
  return JSON.parse(text.decode(new Uint8Array(buffer))); // a .gltf is plain JSON
}

/** `extensionsUsed` ∪ `extensionsRequired`. Draco appears in both; meshopt sometimes only in one. */
function declaredExtensions(json) {
  const out = new Set();
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const list = json?.[key];
    if (Array.isArray(list)) for (const name of list) out.add(name);
  }
  return out;
}

function urlBaseOf(src) {
  const extract = THREE.LoaderUtils?.extractUrlBase;
  if (extract) return extract(src);
  const i = src.lastIndexOf('/');
  return i < 0 ? './' : src.slice(0, i + 1);
}

// ── errors that tell a page author what to do ────────────────────────────────────────────────

/**
 * three's own messages for these failures ("No DRACOLoader instance provided.") name a class the
 * page never mentions and say nothing about the two things that actually fix it: which option to
 * pass, and which files to serve. This builds the message that does.
 *
 * @param {string} kind  a key of DECODERS
 * @param {string} src
 * @param {{draco:string,basis:string}} paths
 * @param {unknown} cause
 * @param {boolean} inspected  whether we managed to read the asset's extension list
 */
function decoderError(kind, src, paths, cause, inspected) {
  const spec = DECODERS[kind];
  const lines = [
    `[inline3d/model] ${src} needs the "${spec.ext}" decoder (${spec.label}) and it could not be used.`,
  ];
  if (spec.files) {
    const dir = spec.pathKey;
    const where = paths[dir];
    lines.push(
      `Serve three's decoder files from your own origin and point addModel at them:`,
      `    cp -r node_modules/${spec.files} <web-root>${where.startsWith('/') ? where : `/${dir}/`}`,
      `    addModel(wall, canvas, src, { decoderPath: { ${dir}: '${where}' } })`,
      `Currently looking in "${where}" — check that it is actually served (a 404 there fails exactly like this).`,
    );
  } else {
    lines.push(
      `Nothing to serve for this one — the meshopt decoder is pure JS, so this is a module-resolution failure.`,
    );
  }
  lines.push(
    `Or hand the decoder in: addModel(…, { ${spec.option}: X }) where X is ${spec.exportName} from '${spec.module}' (a class or a ready instance).`,
    `On a bare importmap, '${spec.module}' additionally needs a "three/addons/" prefix mapping.`,
  );
  if (!inspected) {
    lines.push(
      `(The asset's extension list could not be read up front, so the decoder was not attached automatically.)`,
    );
  }
  lines.push(`Underlying error: ${cause?.message || cause}`);
  const err = new Error(lines.join('\n'));
  err.cause = cause;
  err.decoder = kind;
  err.gltfExtension = spec.ext;
  return err;
}

/** Which decoder is a raw three.js failure about? Used when inspection failed and three threw. */
function kindFromMessage(msg) {
  if (/DRACOLoader|draco/i.test(msg)) return 'draco';
  if (/KTX2Loader|basisu|basis/i.test(msg)) return 'ktx2';
  if (/MeshoptDecoder|meshopt/i.test(msg)) return 'meshopt';
  return null;
}

/**
 * Load a glTF/GLB into an inline-3D window.
 *
 * @param {object} wall  the manager from createInline3D(), supported or not.
 * @param {HTMLCanvasElement} canvas
 * @param {string} src  URL of a .glb / .gltf.
 * @param {object} [opts]  every option ./splat takes, plus:
 * @param {'room'|'studio'|'none'} [opts.environment='room']  how the mesh is lit. Meshes arrive
 *        unlit otherwise — unlike splats, which carry their own baked appearance.
 *        - `room` (default) bakes an image-based environment from three's procedural
 *          RoomEnvironment. Metal and glass NEED this: a punctual light contributes a specular
 *          dot but does not fill a metallic BRDF, so under `studio` a `metalness: 1` surface
 *          samples an empty environment and resolves to black. Procedural, so it costs no HDRI
 *          fetch and an offline build stays offline.
 *        - `studio` is the older three-point punctual rig. Cheaper, and fine for wholly dielectric
 *          matte content, but it is what makes chrome render as a dark hole.
 * @param {object} [opts.envMap]  a PMREM-processed environment texture of your own. Overrides
 *        `environment` entirely — pass this when you want the product lit by a specific room.
 * @param {unknown} [opts.GLTFLoader]  hand in the class instead of resolving `three/addons/`.
 * @param {string|{draco?:string,basis?:string}} [opts.decoderPath]  where YOUR PAGE serves three's
 *        Draco decoder and Basis transcoder (default `{draco:'/draco/', basis:'/basis/'}`). A
 *        string is treated as a parent directory holding `draco/` and `basis/`. Never a CDN by
 *        default: an offline build must not depend on one.
 * @param {unknown} [opts.DRACOLoader]  DRACOLoader class or instance, instead of `three/addons/`.
 * @param {unknown} [opts.KTX2Loader]  KTX2Loader class or instance. `detectSupport()` is called
 *        for you with this tile's renderer.
 * @param {unknown} [opts.meshoptDecoder]  MeshoptDecoder namespace, instead of `three/addons/`.
 * @returns {object} the same handle shape as addSplat: a TileHandle plus `viewer`, `model`,
 *          `setPose`, `resetPose`, `frame`, and `ready`.
 */
export function addModel(wall, canvas, src, opts = {}) {
  // A second call on a canvas still registered on this wall warns once, then proceeds as before
  // (see guardedAttach).
  return guardedAttach(wall, canvas, 'addModel', opts, (o) => addModelUnguarded(wall, canvas, src, o));
}

function addModelUnguarded(wall, canvas, src, opts = {}) {
  const {
    virtualDisplayHeight = 0.24,
    frame = null,
    idleSpin = 8,
    orbit = true,
    fit = 'contain',
    margin = 0.8,
    depthLimit = 4.0,
    fitSweep = true,
    renderScale = 1,
    feather = 0,
    environment = 'room',
    envMap = null,
    GLTFLoader: injectedLoader = null,
    decoderPath = null,
    DRACOLoader: injectedDraco = null,
    KTX2Loader: injectedKtx2 = null,
    meshoptDecoder: injectedMeshopt = null,
    observe,
    firstWovenHoldMs,
  } = opts;

  const framing = resolveFraming(opts.framing);
  const paths = normalizeDecoderPath(decoderPath);
  const injected = { draco: injectedDraco, ktx2: injectedKtx2, meshopt: injectedMeshopt };
  // Opt-in comfort depth; a bad value throws here, at the call.
  const depthOption = resolveDepthOption(opts.depth, '@displayxr/inline3d/model');

  const viewer = new SceneViewer(THREE, canvas, {
    virtualDisplayHeight,
    fit,
    margin,
    depthLimit,
    fitSweep,
    orbit,
    idleSpin,
    renderScale,
    feather,
    logTag: '[inline3d/model]',
    viewerEase: opts.viewerEase,
    // Opt-in; undefined = the viewer's own default (a transparent clear).
    clearColor: opts.clearColor,
  }).useEyeCamera(EyeCamera, EdgeFeather);
  const cursorOpts = resolveCursorOption(opts.cursor, '@displayxr/inline3d/model');
  // Amortised pick (a few rays a frame): the sprite follows the newest pointer position every
  // frame and the pick only refreshes its depth, so a heavy mesh never stretches the frame.
  if (cursorOpts) viewer.useDepthCursor(DepthCursor, cursorHitTest, { raysPerFrame: CURSOR_MODEL_RAYS_PER_FRAME, ...cursorOpts });

  if (envMap) viewer.scene.environment = envMap;
  else if (environment === 'room') addRoomEnvironment(viewer);
  else if (environment === 'studio') addStudioLights(viewer.scene);

  /** Shared-decoder keys this tile holds a reference to, released in remove(). */
  const held = [];

  const out = {
    viewer,
    model: null,
    frame: null,
    setPose: (p) => viewer.setPose(p),
    resetPose: () => viewer.resetPose(),
    remove() {
      depth.dispose();
      handle?.remove();
      viewer.dispose();
      if (out.model) disposeTree(out.model);
      while (held.length) releaseShared(held.pop());
    },
    exclude: (el) => handle?.exclude(el),
    unexclude: (el) => handle?.unexclude(el),
  };

  // The per-eye buffer scale in force (the request times the device-limit clamp,
  // ./inline3d-buffer-limit.js) and the request as given. Accessors, so they stay live.
  Object.defineProperty(out, 'renderScale', { get: () => viewer.effectiveRenderScale, enumerable: true, configurable: true });
  Object.defineProperty(out, 'renderScaleRequested', { get: () => viewer.renderScale, enumerable: true, configurable: true });

  // handle.setStereo / handle.rig (a depth slider; nothing is declared until it is called).
  const stereo = attachModelStereo(out, { getTile: () => handle, vH: virtualDisplayHeight, makeDisplayRig: displayRig });
  // `depth: 'auto'` (opt-in): the comfort factor under setStereo's, on the same display rig.
  // Without it, inert: `depthFactor` reads 1 and nothing is measured or declared.
  const depth = attachComfortDepth(out, {
    option: depthOption,
    canvas,
    getTile: () => handle,
    getBounds: () => (out.frame ? framedSubjectBounds(viewer) : null),
    getVH: () => virtualDisplayHeight,
    apply: (k) => stereo.setBase(k),
    tag: '[inline3d/model]',
  });
  // `glass` / handle.setGlass: the share in front of the glass, and whether it follows the turn.
  const glass = attachModelGlass(out, { viewer, option: opts.glass, refresh: () => depth.refresh(), tag: '[inline3d/model]' });

  // Window first, content when it lands — same reasoning as ./splat: a grid should not appear
  // one tile at a time in download order.
  let handle = null;
  if (wall && wall.supported) {
    handle = wall.addScene(canvas, viewer.onFrame, {
      virtualDisplayHeight,
      // The layer can go away for good (the session ends, the constructor refuses): take the
      // canvas flat rather than leave its last side-by-side frame on the page (web#28).
      onLayerLost: viewer.onLayerLost,
      bufferClamped: true, // this viewer clamps its own buffer; the core must never touch its context
      ...(observe ? { observe } : {}),
      ...(firstWovenHoldMs !== undefined ? { firstWovenHoldMs } : {}),
      // The SDK covers this canvas across a move/resize (core rectCover): on by default here, the
      // preview tier; 'off' for a page that runs its own cover.
      rectCover: opts.rectCover === undefined ? 'auto' : opts.rectCover,
      // The entry's double-attach claim (guardedAttach): lets THIS registration through.
      _dxrClaim: opts._dxrClaim,
    });
  } else {
    viewer.startMono();
  }
  // The core handle's `firstWoven`, forwarded; a page with no session is told so at once.
  out.firstWoven = handle ? handle.firstWoven : Promise.resolve(Object.freeze({ woven: false, confirmed: false, reason: 'unsupported', ms: 0 }));

  out.ready = (async () => {
    const Loader = await resolveLoader(injectedLoader);
    const loader = new Loader();

    // Read the header before parsing, so decoders are attached from what the asset DECLARES
    // rather than from a guess or from a failure. If this can't be done (an exotic URL scheme,
    // a CORS setup fetch dislikes) we fall back to the loader's own fetch and rely on the
    // message-sniffing catch below — the guidance survives, the laziness does not.
    let inspected = null;
    try {
      inspected = await fetchAndInspect(src);
    } catch (err) {
      console.debug('[inline3d/model] could not inspect', src, '— falling back to loadAsync', err);
    }

    const declared = inspected?.json ? declaredExtensions(inspected.json) : null;
    const wanted = DECODER_KINDS.filter(
      (k) => injected[k] || (declared ? declared.has(DECODERS[k].ext) : false),
    );

    for (const kind of wanted) {
      let got;
      try {
        got = await getDecoder(kind, paths, injected[kind], viewer.renderer);
      } catch (err) {
        throw decoderError(kind, src, paths, err, !!declared);
      }
      if (got.key) held.push(got.key);
      DECODERS[kind].attach(loader, got.decoder);
    }

    let gltf;
    try {
      gltf = inspected
        ? await new Promise((res, rej) => loader.parse(inspected.buffer, urlBaseOf(src), res, rej))
        : await loader.loadAsync(src);
    } catch (err) {
      // A decoder that was attached can still fail at decode time — almost always because its
      // files 404 at `decoderPath`, and three's message then carries the URL it could not fetch,
      // which is why the message is asked first. Attributing by elimination is only safe with a
      // single candidate; with none or several, the original error is the honest answer.
      const kind = kindFromMessage(String(err?.message || err)) || (wanted.length === 1 ? wanted[0] : null);
      throw kind ? decoderError(kind, src, paths, err, !!declared) : err;
    }

    out.model = gltf.scene;
    viewer.content.add(gltf.scene);

    // Meshes have exact bounds, but exact is not the same as representative: one thin tail or
    // antenna moves the box's centre and size (web#327). `frame` overrides everything; else the
    // robust frame (the default, ./inline3d-model-frame.js) or the box (framing:'box').
    const bounds = frame || frameOf(gltf.scene, { framing, margin });
    if (bounds) {
      out.frame = bounds;
      const fo = fitOptionsOf(bounds);
      if (fo) viewer.fitTo(bounds.center, bounds.extent, fo);
      else viewer.fitTo(bounds.center, bounds.extent);
      glass.framed();
      depth.refresh();
    }
    return out;
  })().catch((err) => {
    console.warn('[inline3d/model] failed to load', src, err);
    throw err;
  });

  return out;
}

/** addModel's frame on three: robust by default, the box for framing:'box' or no readable mesh. */
function frameOf(object3d, { framing = 'robust', margin = 0.8 } = {}) {
  const box = boundsOf(object3d);
  if (!box || framing === 'box') return box;
  const meshes = meshesOfThreeObject(THREE, object3d);
  const f = meshes ? robustFrame(meshes, box, { margin, framing }) : null;
  if (!f) console.info("[inline3d/model] framing:'robust' fell back to the bounding box (no readable triangles).");
  return f || box;
}

/** Exact model-space bounds of an object tree. */
function boundsOf(object3d) {
  const box = new THREE.Box3().setFromObject(object3d);
  if (!isFinite(box.min.x) || box.isEmpty()) return null;
  const c = box.getCenter(new THREE.Vector3());
  const e = box.getSize(new THREE.Vector3());
  return { center: [c.x, c.y, c.z], extent: [Math.max(e.x, 1e-6), Math.max(e.y, 1e-6), Math.max(e.z, 1e-6)] };
}

/**
 * Bake an image-based environment from three's procedural RoomEnvironment.
 *
 * This is the default because the alternative is silently wrong. `addStudioLights` is punctual
 * only, and a punctual light contributes a specular highlight without filling a metallic BRDF —
 * so a `metalness: 1` surface has nothing to reflect and resolves to BLACK. Chrome bells render as
 * a dark disc, clear-glass optics as opaque holes, and the result reads as a corrupt asset rather than a
 * lighting choice. It has cost real debugging time more than once.
 *
 * RoomEnvironment is generated in memory — a small box of emissive panels — so this buys IBL with
 * no HDRI to fetch and no CDN in the critical path, which an offline or kiosk build depends on.
 *
 * Deliberately deferred behind the viewer: a PMREM is baked against one renderer's GL context and
 * cannot be shared across renderers, so this cannot be hoisted into a module-level constant even
 * though every tile bakes an identical one. The generator is disposed immediately; the resulting
 * texture is owned by the scene and released with it.
 *
 * Splats never come through here — they carry baked radiance and no PBR material, and an
 * environment would only wash them out.
 */
function addRoomEnvironment(viewer) {
  const renderer = viewer?.renderer;
  // No renderer means no context to bake against (a headless or not-yet-realised viewer). Fall
  // back rather than throw: unlit-but-visible beats a tile that fails to appear at all.
  if (!renderer) return addStudioLights(viewer.scene);

  const pmrem = new THREE.PMREMGenerator(renderer);
  try {
    // Low blur on purpose. These are product shots, so a tighter environment keeps the highlight a
    // travelling band rather than a broad wash — and a highlight that travels as the viewer moves
    // is most of what separates an object from a picture of one on a head-tracked display.
    viewer.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  } finally {
    pmrem.dispose();
  }
}

/**
 * A neutral three-point rig. Not a substitute for a real environment map on metal or glass, but
 * it has no external dependency and no download, which matters for a tile that may be one of
 * several on a page.
 */
function addStudioLights(scene) {
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(1, 1.4, 1.6);
  const fill = new THREE.DirectionalLight(0xffffff, 0.7);
  fill.position.set(-1.4, 0.4, 0.8);
  const rim = new THREE.DirectionalLight(0xffffff, 1.0);
  rim.position.set(-0.4, 0.8, -1.6);
  scene.add(key, fill, rim, new THREE.HemisphereLight(0xffffff, 0x444444, 0.6));
}

function disposeTree(root) {
  const seen = new Set();
  const dropTextures = (mat) => {
    if (!mat || seen.has(mat)) return;
    seen.add(mat);
    // Compressed (KTX2/Basis) textures are real GPU memory and a catalogue churns through them,
    // so a tile's remove() has to give them back — the material's own dispose() does not.
    for (const v of Object.values(mat)) if (v && v.isTexture) v.dispose?.();
    mat.dispose?.();
  };
  root.traverse((o) => {
    o.geometry?.dispose?.();
    const m = o.material;
    if (Array.isArray(m)) m.forEach(dropTextures);
    else dropTextures(m);
  });
}
