// inline3d-sog.js — read the `meta.json` out of a `.sog`, and the optional `camera` block in it.
//
// EXPERIMENTAL. Internal to `./splat`, which re-exports `readSogCamera`. Not covered by the SDK's
// 1.x semver promise — see docs/sdk-stability.md.
//
// WHY A ZIP READER IS IN THIS SDK AT ALL. A `.sog` from `splat-transform` is a PKZip of webp
// planes plus a `meta.json`, and Spark reads exactly the fields it needs to build splats out of
// it — it neither surfaces the rest of the file nor hands back the parsed metadata. But whether a
// splat is an OBJECT (a product hero, a scan, a turntable subject) or a PHOTOGRAPH LIFTED INTO 3D
// is not a rendering detail: it decides which VIEW RIG the window should be on, and getting that
// wrong is the difference between a picture you can lean into and an arbitrary cloud framed by a
// bounding box. The `camera` block records the recording camera so the viewer can conserve it.
//
// So the choice is between asking every page to parse its own assets and reading ~40 bytes of
// central directory here. The reader below does the second: it is deliberately the smallest thing
// that can find ONE named entry in a zip, and it never touches the webp planes (which are
// megabytes, and Spark's business).
//
// It is BYTES-ONLY on purpose. The gallery hands the SDK bytes rather than a URL (Spark infers a
// splat's format from the URL path, so an extension-less `blob:` URL fails inside a worker), and
// those same bytes are the ones this reads — one download, no second fetch, no range request, and
// no chance of reading metadata from a different build of the asset than the one on screen.

/** `PK\x05\x06` — end of central directory. */
const EOCD_SIG = 0x06054b50;
/** `PK\x01\x02` — a central-directory file header. */
const CEN_SIG = 0x02014b50;
/** `PK\x03\x04` — a local file header. */
const LOC_SIG = 0x04034b50;

/** EOCD is 22 bytes plus a comment of at most 64 KiB. */
const EOCD_MAX_BACK = 22 + 0xffff;

/**
 * A `meta.json` this large is not a `meta.json`. The guard is against a malformed/hostile
 * central directory, not against real assets: the largest one seen is ~4 KB.
 */
const META_MAX_BYTES = 4 << 20;

/** Locate the end-of-central-directory record, scanning backwards. */
function findEocd(dv) {
  const len = dv.byteLength;
  if (len < 22) return -1;
  const stop = Math.max(0, len - EOCD_MAX_BACK);
  for (let i = len - 22; i >= stop; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) return i;
  }
  return -1;
}

/** Inflate a raw deflate stream. Returns null where the platform has no DecompressionStream. */
async function inflateRaw(slice) {
  if (typeof DecompressionStream !== 'function') return null;
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([slice]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Read one named entry out of a PKZip, as bytes.
 *
 * Handles the two compression methods a `.sog` actually uses — 0 (stored) and 8 (deflate) — and
 * returns null for anything else rather than guessing. Zip64 is refused the same way: a `.sog`
 * big enough to need it would have to be over 4 GB.
 *
 * @param {Uint8Array} bytes  the whole archive.
 * @param {string} name  exact entry name, e.g. `meta.json`.
 * @returns {Promise<Uint8Array|null>}
 */
export async function readZipEntry(bytes, name) {
  if (!bytes || bytes.byteLength < 22) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(dv);
  if (eocd < 0) return null;

  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  // 0xffffffff in either field is the zip64 escape; we do not follow it (see above).
  if (p === 0xffffffff || p >= dv.byteLength) return null;

  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > dv.byteLength || dv.getUint32(p, true) !== CEN_SIG) return null;
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const rawSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const entry = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (entry !== name) continue;

    if (compSize === 0xffffffff || rawSize === 0xffffffff || localOff === 0xffffffff) return null;
    if (rawSize > META_MAX_BYTES) return null;
    // The central directory's sizes are authoritative; the LOCAL header's may be zeroed (a
    // streaming writer defers them to a data descriptor). Only its two length fields are read.
    if (localOff + 30 > dv.byteLength || dv.getUint32(localOff, true) !== LOC_SIG) return null;
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    if (start + compSize > dv.byteLength) return null;
    const slice = bytes.subarray(start, start + compSize);
    if (method === 0) return slice;
    if (method === 8) return inflateRaw(slice);
    return null;
  }
  return null;
}

/**
 * Parse a `.sog`'s `meta.json`.
 *
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {Promise<object|null>} the parsed object, or null if this is not a `.sog`, has no
 *          `meta.json`, or the entry cannot be read on this platform.
 */
// ── SOG versions and the engine that draws them ─────────────────────────────────────────

/** The newest SOG `meta.json` version this SDK knows how to read. */
export const SOG_VERSION_KNOWN = 3;
/** The first PlayCanvas engine that decodes SOG version 3 correctly (the exp-map `quats.webp`). */
export const PLAYCANVAS_SOG_V3_MIN = '2.24.1';

function cmpVersion(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

/**
 * Whether the PlayCanvas engine on the page draws a SOG of this version correctly (since 1.64.0).
 *
 * Version 3 changed how rotations and opacity are stored. An engine older than 2.24.1 loads a
 * version 3 file with NO error and draws it smeared, which on screen reads as a bad capture. A
 * version newer than this SDK knows may be wrong in the same silent way. Versions 1 and 2, and a
 * source with no version (a `.ply`), are fine on every supported engine.
 *
 * @param {unknown} sogVersion     `meta.json`'s `version`
 * @param {unknown} engineVersion  `pc.version`
 * @returns {string|null} one sentence for a console warning, or null when there is nothing to say
 */
export function sogEngineNote(sogVersion, engineVersion) {
  if (typeof sogVersion !== 'number' || !Number.isFinite(sogVersion) || sogVersion <= 2) return null;
  if (sogVersion > SOG_VERSION_KNOWN) {
    return (
      `this .sog is SOG version ${sogVersion}; this SDK knows versions up to ${SOG_VERSION_KNOWN}. ` +
      'It may draw wrong with no error. Update @displayxr/inline3d and playcanvas.'
    );
  }
  if (typeof engineVersion !== 'string' || !/^\d+\.\d+/.test(engineVersion)) return null;
  if (cmpVersion(engineVersion, PLAYCANVAS_SOG_V3_MIN) >= 0) return null;
  return (
    `this .sog is SOG version 3, and playcanvas ${engineVersion} draws version 3 smeared with no ` +
    `error. Use playcanvas >= ${PLAYCANVAS_SOG_V3_MIN}, or re-encode the asset as SOG version 2.`
  );
}

export async function readSogMeta(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : bytes ? new Uint8Array(bytes) : null;
  if (!u8 || u8.length < 4) return null;
  // PK\x03\x04 — cheap reject before the backwards scan, so a `.ply`/`.spz`/`.splat` costs
  // four byte comparisons.
  if (!(u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04)) return null;
  let raw;
  try {
    raw = await readZipEntry(u8, 'meta.json');
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return null;
  }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Where the `camera` block lives in a `meta.json`. Two places, read in this order:
 *
 *   1. `extras.displayxr.camera` — SOG v3's application-defined `extras` (splat-transform
 *      `--sog-extras`, kept on re-encode). Namespaced under `displayxr` so another producer's
 *      extras can never be read as ours. This is where our writers go once every reader we ship
 *      decodes v3 (playcanvas/splat-transform#319 was closed in favour of it).
 *   2. top-level `camera` — the v2 location every `.sog` written so far uses. KEPT FOR GOOD: it
 *      is a few lines, and dropping it would demote every existing photo splat to the display rig.
 *
 * The block's shape is identical in both places. An `extras.displayxr` that is present but holds
 * no `camera` object falls through to the top-level key rather than hiding it.
 *
 * @param {object|null} meta  a parsed `meta.json` (or `lod-meta.json`).
 * @returns {object|null} the raw block, or null.
 */
function cameraBlockOf(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const ns = meta.extras && typeof meta.extras === 'object' ? meta.extras.displayxr : null;
  const fromExtras = ns && typeof ns === 'object' ? ns.camera : null;
  if (fromExtras && typeof fromExtras === 'object') return fromExtras;
  return meta.camera ?? null;
}

/**
 * Validate the `camera` block of a `.sog` `meta.json`.
 *
 * THE BLOCK IS THE RIG SWITCH — present means "this splat was lifted from a photograph, and here
 * is the camera that took it"; absent means "this is an object", which is the display rig and the
 * behaviour every existing page already has. That is the whole contract, and it is why this is
 * strict: a half-parsed block that silently keeps some defaults would put a photo scene on a
 * plausible-looking rig that is not the capture, which is indistinguishable from a framing bug.
 *
 * Location: `extras.displayxr.camera` (SOG v3) or the top-level `camera` (v2 files) — see
 * {@link cameraBlockOf}; the shape is the same in both.
 *
 * Shape (`meta.json`, top level, right after `count`; `version` stays 2). v2 is a SUPERSET of
 * v1 — every key below except `convention` is optional, and a v1 block still reads:
 *
 *     "camera": {
 *       "convention": "opencv",
 *       "rig":        "camera",                        // v2: which rig this asset wants
 *       "rest":       { "position": [0,0,0], "rotation": [0,0,0,1] },
 *       "intrinsics": { "fx":…, "fy":…, "cx":…, "cy":…, "width":…, "height":… },
 *       "stereo":     { "baseline_m": 0.063 },
 *       "focus":      { "point": [0,0,1.68], "subject_m":…, "near_m":…, "far_m":…,
 *                       "source": "convergence|manual|auto" },   // v2
 *       "dxr":        { "ipd_factor": 1.0, "parallax_factor": 1.0 },  // v2
 *       "metric":     { "unit_scale": 54.75 }          // optional: the scene is a metre-scale lift × this
 *     }
 *
 * `intrinsics` BECAME OPTIONAL IN v2, which is the change with teeth: a block can now say "this
 * is a camera rig, open it at this viewpoint" without claiming a lens, and the consumer is
 * expected to estimate one. So this returns a descriptor with null intrinsics rather than
 * refusing the block — refusing it would silently demote a camera-rig asset to the display rig,
 * which is the failure this whole mechanism exists to prevent.
 *
 * `focus.point` is THE point: the orbit centre, the pivot plane and the convergence distance,
 * which are one thing and are stored once.
 *
 * `convention` is REQUIRED to be `opencv` (+x right, +y DOWN, +z forward, pixel (0,0) at the top
 * left) rather than defaulted: it is the frame the intrinsics are expressed in, and a reader that
 * assumed it would mis-sign the principal-point offset on any other convention — a wrong answer
 * with no error, which is the one failure mode a metadata block must not have.
 *
 * @param {object|null} meta  a parsed `meta.json`.
 * @returns {object|null} a normalised camera descriptor, or null.
 */
export function sogCameraFromMeta(meta) {
  return validateCameraBlock(cameraBlockOf(meta), CAMERA_WORDS);
}

/** The warnings sogCameraFromMeta prints for the default `camera` block. */
const CAMERA_WORDS = Object.freeze({
  what: '.sog camera block',
  refused: 'so the block is IGNORED and this asset stays on the display rig.',
  lens: 'they are DROPPED and the lens is estimated from the cloud instead; the rest of the block still applies.',
  quiet: false,
});

/**
 * THE validator, shared by the `camera` block and every full entry of `views` (one rule set, so a
 * viewpoint can never be read more loosely than the camera it sits beside). `words` only changes
 * what the warnings say (and `quiet` silences them, for a second read of a block already warned
 * about); the accept / refuse decisions are identical.
 */
function validateCameraBlock(c, words) {
  if (!c || typeof c !== 'object') return null;
  const warn = words.quiet ? () => {} : (...a) => console.warn(...a);
  if (c.convention !== 'opencv') {
    warn(`[inline3d/splat] ${words.what} has convention "${c.convention}" — only "opencv" is understood, ${words.refused}`);
    return null;
  }
  const i = c.intrinsics;
  let intrinsics = null;
  if (i && typeof i === 'object') {
    const fx = num(i.fx);
    const fy = num(i.fy);
    const cx = num(i.cx);
    const cy = num(i.cy);
    const width = num(i.width);
    const height = num(i.height);
    if (!(fx > 0) || !(fy > 0) || !(width > 0) || !(height > 0) || cx === null || cy === null) {
      // Half-believing a lens is worse than having none: with intrinsics optional in v2 there is
      // a well-defined thing to do instead, which is estimate one from the cloud.
      warn(`[inline3d/splat] ${words.what} has unusable intrinsics — ${words.lens}`, i);
    } else {
      intrinsics = { fx, fy, cx, cy, width, height };
    }
  }
  const pos = Array.isArray(c.rest?.position) ? c.rest.position.map((v) => num(v) ?? 0) : [0, 0, 0];
  const rot = Array.isArray(c.rest?.rotation) ? c.rest.rotation.map((v) => num(v) ?? 0) : [0, 0, 0, 1];
  const baseline = num(c.stereo?.baseline_m);

  // v2 `rig`. Anything unrecognised is dropped rather than guessed at — the waterfall's next
  // step (a block means a camera) is a better answer than a typo taken literally.
  let rig = null;
  if (c.rig === 'camera' || c.rig === 'display') rig = c.rig;
  else if (c.rig !== undefined) {
    warn(`[inline3d/splat] ${words.what} has rig "${c.rig}" — ignored`, c.rig);
  }

  // v2 `focus`. The point is the only required part; the three distances are advisory and are
  // carried through untouched for a host page that wants them (a depth budget, a HUD).
  let focus = null;
  const fp = c.focus?.point;
  if (Array.isArray(fp) && fp.length >= 3 && fp.every((v) => num(v) !== null)) {
    focus = {
      point: [fp[0], fp[1], fp[2]],
      subject_m: num(c.focus.subject_m),
      near_m: num(c.focus.near_m),
      far_m: num(c.focus.far_m),
      source: typeof c.focus.source === 'string' ? c.focus.source : null,
    };
  } else if (c.focus !== undefined) {
    warn(`[inline3d/splat] ${words.what} has an unusable focus — ignored`, c.focus);
  }

  // v2 `dxr`. These are the camera rig's ABSOLUTE scalars, and they stay absolute: normalising
  // them against the convergence distance would make the scene's depth breathe every time the
  // viewer re-focused.
  const ipdFactor = num(c.dxr?.ipd_factor);
  const parallaxFactor = num(c.dxr?.parallax_factor);

  // `metric.unit_scale`: the whole scene is the metre-scale lift times this (a pair taken at a
  // stereo baseline larger than the lifter works at). Only the scale is read; the rest of
  // `metric` is the lifter's own record. Absent, or not a finite number above 0: null.
  const unitScale = num(c.metric?.unit_scale);

  return {
    convention: 'opencv',
    rig,
    focus,
    dxr: {
      ipdFactor: ipdFactor !== null && ipdFactor >= 0 ? ipdFactor : null,
      parallaxFactor: parallaxFactor !== null && parallaxFactor >= 0 ? parallaxFactor : null,
    },
    rest: {
      position: [pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? 0],
      rotation: [rot[0] ?? 0, rot[1] ?? 0, rot[2] ?? 0, rot[3] ?? 1],
    },
    intrinsics,
    stereo: baseline > 0 ? { baseline_m: baseline } : null,
    /** `metric.unit_scale`: the scene is a metre-scale lift times this. Null when the block has none. */
    unitScale: unitScale !== null && Number.isFinite(unitScale) && unitScale > 0 ? unitScale : null,
    /**
     * Derived, because every consumer needs them and each is one line to get subtly wrong.
     *
     * Null when the block carried no usable intrinsics (legal in v2) — the caller estimates a
     * lens from the cloud instead.
     *
     * `verticalFov` is the FULL vertical angle the capture subtends, in RADIANS — the unit an
     * XRViewRigInit wants (three's `camera.fov` is the same angle in degrees).
     *
     * `principalOffset` is the principal point's offset from the frame centre as a fraction of
     * the frame, x rightwards and **y upwards** — i.e. already out of OpenCV's y-down frame and
     * into the GL/three one, so a consumer never has to remember which way `cy` grows. A
     * rectified stereo pair carries its deconvergence here: shifting the principal point is what
     * "deconverging" DOES to a pair, so a non-zero x is the capture's zero-disparity plane
     * expressed as a lens shift rather than as a distance.
     */
    verticalFov: intrinsics ? 2 * Math.atan(intrinsics.height / (2 * intrinsics.fy)) : null,
    principalOffset: intrinsics
      ? {
          x: (intrinsics.cx - intrinsics.width / 2) / intrinsics.width,
          y: -(intrinsics.cy - intrinsics.height / 2) / intrinsics.height,
        }
      : null,
  };
}

// ── `views`: named viewpoints beside the default `camera` ────────────────────────────────


/**
 * Where the `views` list lives, mirroring {@link cameraBlockOf}: `extras.displayxr.views` first,
 * else the top-level `views` (a v2 file, next to its top-level `camera`).
 */
function viewsListOf(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  const ns = meta.extras && typeof meta.extras === 'object' ? meta.extras.displayxr : null;
  if (ns && typeof ns === 'object' && ns.views !== undefined) return ns.views;
  return meta.views;
}

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Parse the optional `views` list of a `.sog` `meta.json` (or `lod-meta.json`): an ORDERED list of
 * named viewpoints. Purely additive — `camera` stays ONE object, the view a file opens on, and a
 * file with no `views` key reads exactly as before (this returns `[]` and says nothing).
 *
 *     "views": [
 *       { "id": "home", "name": "Courtyard", "ref": "camera" },          // the default view, by reference
 *       { "id": "fountain", "name": "Fountain", "convention": "opencv", "rig": "camera",
 *         "rest": {…}, "focus": { "point": […] }, "thumbnail": "views/f.webp" }
 *     ]
 *
 * An entry is either `ref: "camera"` (it takes the validated `camera` block — never a copy, so a
 * writer that rewrites `camera` cannot leave the list stale) or a FULL block, read by the same
 * validator as `camera` (`convention: "opencv"` required in every entry, never defaulted).
 * `id` and `name` are required strings. Optional:
 * `thumbnail` (a zip entry name, or a path relative to `lod-meta.json`; carried, not loaded here).
 *
 * Guidelines, not guardrails: a bad entry is DROPPED on its own with a warning and the rest load.
 * Duplicate ids, or a second `ref` entry: the first wins, the rest are dropped with a warning. A
 * `ref` entry whose `camera` block is absent or refused resolves to nothing and is dropped (one
 * warning) — the default view is not invented from it.
 *
 * Each result: `{ id, name, ref, block, thumbnail }` — `ref` true for the reference
 * entry (its `block` is the camera descriptor), `block` the validated descriptor otherwise (its
 * `intrinsics` / `focus` may be null: the viewer inherits the default view's lens and convergence
 * distance for those). The caller decides what is the default view and what each one's rig is.
 *
 * @param {object|null} meta  a parsed `meta.json` / `lod-meta.json`.
 * @returns {Array<object>}
 */
export function sogViewsFromMeta(meta) {
  const list = viewsListOf(meta);
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) {
    console.warn('[inline3d/splat] .sog `views` is not an array — ignored (the file opens on its camera block as before).', list);
    return [];
  }
  // The camera block the `ref` entry points at. Read QUIETLY: sogCameraFromMeta has already said
  // what is wrong with it (or was deliberately not consulted, under rig:'display').
  const camera = validateCameraBlock(cameraBlockOf(meta), { ...CAMERA_WORDS, quiet: true });
  const out = [];
  const seen = new Set();
  let refSeen = false;
  const drop = (i, why, e) => console.warn(`[inline3d/splat] .sog views[${i}] ${why} — that view is dropped; the rest still load.`, e);
  list.forEach((e, i) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return drop(i, 'is not an object', e);
    if (!nonEmpty(e.id)) return drop(i, 'has no `id` (a non-empty string is required)', e);
    if (!nonEmpty(e.name)) return drop(i, `("${e.id}") has no \`name\` (a non-empty string is required)`, e);
    if (seen.has(e.id)) return drop(i, `repeats the id "${e.id}" (the first one wins)`, e);
    let thumbnail = null;
    if (e.thumbnail !== undefined) {
      if (nonEmpty(e.thumbnail)) thumbnail = e.thumbnail;
      else console.warn(`[inline3d/splat] .sog views[${i}] ("${e.id}") has an unusable thumbnail — ignored.`, e.thumbnail);
    }
    let block;
    let ref = false;
    if (e.ref !== undefined) {
      if (e.ref !== 'camera') return drop(i, `("${e.id}") has ref "${e.ref}" (only "camera" is understood)`, e);
      if (refSeen) return drop(i, `("${e.id}") is a second ref:"camera" entry (the first one wins)`, e);
      refSeen = true;
      if (!camera) return drop(i, `("${e.id}") is ref:"camera" but the file has no usable camera block`, e);
      block = camera;
      ref = true;
    } else {
      block = validateCameraBlock(e, {
        what: `.sog views[${i}] ("${e.id}")`,
        refused: 'so that view is DROPPED; the rest still load.',
        lens: "they are DROPPED and the view inherits the default view's lens; the rest of the entry still applies.",
        quiet: false,
      });
      if (!block) return;
    }
    seen.add(e.id);
    out.push({ id: e.id, name: e.name, ref, block, thumbnail });
  });
  return out;
}

/**
 * Read the `camera` block straight out of `.sog` bytes. Convenience over
 * {@link readSogMeta} + {@link sogCameraFromMeta}.
 *
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {Promise<object|null>}
 */
export async function readSogCamera(bytes) {
  return sogCameraFromMeta(await readSogMeta(bytes));
}
