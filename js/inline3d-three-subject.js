// inline3d-three-subject.js — three.js conveniences over the engine-neutral depth primitives
// (./inline3d-depth-prims.js), re-exported by ./three.
//
// Opt-in, like displayRig() and cameraRigFromCamera(): these build numbers and descriptors from a
// page's own camera and scene. Nothing here calls setViewRig, renders, or moves anything; the one
// exception to "numbers only" is orbitDisplayRig's eyeMatrix(), which hands back a scaled COPY of a
// view's transform for the page to render with.
//
// No three.js import: everything is read off the objects the page passes (matrixWorld.elements,
// geometry attributes), so this works with any three revision the rest of ./three supports.

import { sampleSurfaceByArea, glassDistance, suggestRig, depthUnder, placeLabel, viewProjectionOf, SURFACE_DEFAULTS } from './inline3d-depth-prims.js';

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const CHECK_MS = 500;

// A position attribute as a plain xyz Float32Array (its own array when it already is one).
function positionsOf(pos) {
  if (!pos || !(pos.count >= 3)) return null;
  const arr = pos.array;
  if (arr instanceof Float32Array && pos.itemSize === 3 && !pos.isInterleavedBufferAttribute && !pos.normalized) return arr.length >= 9 ? arr : null;
  const has = arr ? arr.length > 0 : !!(pos.data && pos.data.array && pos.data.array.length);
  if (!has || typeof pos.getX !== 'function') return null;
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    out[i * 3] = pos.getX(i);
    out[i * 3 + 1] = pos.getY(i);
    out[i * 3 + 2] = pos.getZ(i);
  }
  return out;
}

const visibleMat = (o) => {
  const mat = Array.isArray(o.material) ? o.material[0] : o.material;
  return !(mat && (mat.isShadowMaterial || mat.visible === false || (mat.transparent && mat.opacity < 0.05)));
};

// One part candidate (sampleSurfaceByArea's format) from a Mesh / Points, or null.
function candidateOf(o) {
  if (!(o.isMesh || o.isPoints) || !visibleMat(o)) return null;
  const g = o.geometry;
  if (!g) return null;
  if (!g.boundingBox && typeof g.computeBoundingBox === 'function') {
    try { g.computeBoundingBox(); } catch { /* ignore */ }
  }
  if (!g.boundingSphere && typeof g.computeBoundingSphere === 'function') {
    try { g.computeBoundingSphere(); } catch { /* ignore */ }
  }
  const bs = o.boundingSphere || g.boundingSphere, bb = o.boundingBox || g.boundingBox;
  if (!bb || !bb.min || !bb.max) return null;
  const m = o.matrixWorld.elements;
  const sphere = bs && bs.radius > 0 && Number.isFinite(bs.radius) ? { center: [bs.center.x, bs.center.y, bs.center.z], radius: bs.radius } : undefined;
  const min = [bb.min.x, bb.min.y, bb.min.z], max = [bb.max.x, bb.max.y, bb.max.z];
  const pos = g.attributes && g.attributes.position;
  // Skinned and instanced meshes: the vertex data is not where the part is drawn; use the box.
  const P = o.isSkinnedMesh || o.isInstancedMesh ? null : positionsOf(pos);
  const name = o.name || o.type;
  if (o.isPoints) return P ? { m, pts: P, k: Math.floor(P.length / 3), stride: 3, sphere, name } : { m, min, max, sphere, name };
  if (!P) return { m, min, max, sphere, name, boxed: true };
  return { m, P, I: g.index && g.index.count >= 3 ? g.index.array : null, sphere, name };
}

function keyOf(o) {
  const g = o.geometry, pos = g && g.attributes && g.attributes.position;
  return `${o.id}:${g ? g.id : 0}:${pos ? pos.count + '.' + (pos.version || 0) : 0};`;
}

const cache = new WeakMap(); // object -> sample

/**
 * The surface of a three.js object (a model, a group), sampled by AREA with a fixed seed:
 * `budget` points spread over its meshes in proportion to their world area, each mesh's points in
 * its LOCAL space with its LIVE `matrixWorld.elements`, so the sample follows a moving or turning
 * object with no resample. Cached per object: the same object returns the same sample, re-read at
 * most every 500 ms and only when its meshes or vertex counts changed (or on `refresh()`).
 *
 * Skinned and instanced meshes, and meshes whose vertex data was freed after upload, are sampled
 * through their bounding box (points fill the box; `depthUnder` and `placeLabel` skip such parts).
 * `Points` keep their own points, thinned to the budget. Invisible parts and shadow catchers are
 * left out. Matrices are the ones three last computed: call it after `updateMatrixWorld()` (any
 * render does that).
 *
 * @param {object} object  a THREE.Object3D.
 * @param {{budget?:number, maxTris?:number, cache?:boolean}} [opts]
 * @returns {{parts:object[], points:number, boxed:number, note:string, refresh():void}}
 */
export function sampleSurface(object, opts = {}) {
  const useCache = opts.cache !== false;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let S = useCache ? cache.get(object) : null;
  if (S && !S._dirty && now - S._at < CHECK_MS) return S;
  const found = [];
  let key = '';
  const visit = (o) => {
    if (o.visible === false) return;
    if (o.isMesh || o.isPoints) {
      found.push(o);
      key += keyOf(o);
    }
    for (const c of o.children || []) visit(c);
  };
  if (object) visit(object);
  if (S && !S._dirty && S._key === key) {
    S._at = now;
    return S;
  }
  const cands = [];
  let boxed = 0;
  for (const o of found) {
    const c = candidateOf(o);
    if (!c) continue;
    if (c.boxed || (!c.P && !c.pts)) boxed++;
    cands.push(c);
  }
  const parts = sampleSurfaceByArea(cands, { budget: num(opts.budget) ? opts.budget : SURFACE_DEFAULTS.budget, maxTris: num(opts.maxTris) ? opts.maxTris : SURFACE_DEFAULTS.maxTris });
  let points = 0;
  for (const p of parts) points += p.k;
  const sample = S || {};
  sample.parts = parts;
  sample.points = points;
  sample.boxed = boxed;
  sample.note = `${found.length} mesh(es) read${boxed ? `, ${boxed} by bounding box` : ''}`;
  sample._key = key;
  sample._at = now;
  sample._dirty = false;
  sample.refresh = () => {
    sample._dirty = true;
  };
  if (useCache) cache.set(object, sample);
  return sample;
}

const isSample = (s) => s && Array.isArray(s.parts);
const surfaceOf = (subject, opts) => (isSample(subject) ? subject : sampleSurface(subject, opts));

/** A camera's FULL vertical fov in radians, honouring `zoom` (getEffectiveFOV). */
function fovRad(camera) {
  let f = camera.fov;
  if (camera.zoom !== undefined && camera.zoom !== 1 && typeof camera.getEffectiveFOV === 'function') f = camera.getEffectiveFOV();
  return ((num(f) && f > 0 ? f : 50) * Math.PI) / 180;
}

const v3 = (p) => (Array.isArray(p) ? p : [p.x, p.y, p.z]);

// The view-projection of a three camera, from its own matrices (matrixWorld must be current).
function vpOf(camera) {
  return viewProjectionOf(camera.projectionMatrix.elements, camera.matrixWorld.elements);
}

/**
 * A DISPLAY rig for a page that already has an orbit camera, kept in step with it. One controller,
 * one `update()` per frame:
 *
 *   - the portal faces the camera (posed in the camera's own space: the attach pattern — parent your
 *     EyeCameras under the camera and use setLocalFromMatrices), at the subject's glass distance
 *     (glassDistance: a third into its distance range, re-read when the camera or subject moves),
 *     as tall as the camera's view there (`2 · d · tan(fov/2)`): the author's framing, on the glass;
 *   - true perspective: ipdFactor, parallaxFactor and perspectiveFactor 1 (overridable);
 *   - ZOOM IN STEP. A rig set now reaches the located views a few frames later, so a rig re-pushed
 *     on every zoom step draws each step as two jumps. With the angle fixed a display rig's eyes are
 *     LINEAR in the portal distance, so the rig is pushed once at a frozen distance d0 and the
 *     located eyes are scaled by `eyeScale = d / d0` when the frame is composed (`eyeMatrix(view)`):
 *     the same views, in the frame the camera moved. Projections are unchanged.
 *
 * `update()` returns the descriptor to pass to `handle.setViewRig()` (the same object every frame;
 * its values change only when d0 is re-frozen: on the first call, a change of the camera's fov, or
 * `reset()`). It never calls setViewRig itself.
 *
 * @param {object} camera  a THREE.PerspectiveCamera (the orbit camera).
 * @param {object|number[]} target  the orbit target (controls.target), world; the fallback distance.
 * @param {object} subject  the Object3D to keep on the glass, or a sampleSurface() result.
 * @param {object} [opts]
 * @param {number} [opts.front=1/3] [opts.trim=0.05]  the glass rule.
 * @param {number} [opts.ipdFactor=1] [opts.parallaxFactor=1] [opts.perspectiveFactor=1]
 * @param {number} [opts.locateLagFrames=3]  updates before a re-frozen d0 is assumed to be in the views.
 */
export function orbitDisplayRig(camera, target, subject, opts = {}) {
  const rig = { type: 'display', position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 }, virtualDisplayHeight: 0.24, ipdFactor: 1, parallaxFactor: 1, perspectiveFactor: 1 };
  const lag = num(opts.locateLagFrames) ? Math.max(0, opts.locateLagFrames | 0) : 3;
  let d0 = 0, fov0 = 0, dLive = 0, glass = null, located = [];
  let key = null;
  const ctl = {
    rig,
    /** The live portal distance over the distance the views were located against. */
    eyeScale: 1,
    /** The live glass distance (world units). */
    distance: 0,
    /** glassDistance()'s last result, or null (then the target distance is used). */
    glass: null,
    update() {
      if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
      const cm = camera.matrixWorld.elements;
      const S = surfaceOf(subject, opts);
      // Re-read the glass only when the camera or a part moved (value by value).
      const kn = 16 * (S.parts.length + 1);
      let same = !!key && key.length === kn && ctl._S === S;
      if (!key || key.length !== kn) key = new Float64Array(kn);
      for (let i = 0; i < 16; i++) if (key[i] !== cm[i]) { same = false; key[i] = cm[i]; }
      for (let j = 0; j < S.parts.length; j++) {
        const m = S.parts[j].m, o = 16 * (j + 1);
        for (let i = 0; i < 16; i++) if (key[o + i] !== m[i]) { same = false; key[o + i] = m[i]; }
      }
      ctl._S = S;
      const cp = [cm[12], cm[13], cm[14]];
      if (!same) {
        glass = glassDistance(S, cp, opts);
        const t = v3(target);
        dLive = glass ? glass.d : Math.hypot(t[0] - cp[0], t[1] - cp[1], t[2] - cp[2]);
      }
      const fov = fovRad(camera);
      if (!(d0 > 0) || fov !== fov0) {
        d0 = dLive > 0 ? dLive : 1;
        fov0 = fov;
        rig.position.z = -d0;
        rig.virtualDisplayHeight = 2 * d0 * Math.tan(fov / 2);
        located.push({ d0, after: lag });
      }
      rig.ipdFactor = num(opts.ipdFactor) ? opts.ipdFactor : 1;
      rig.parallaxFactor = num(opts.parallaxFactor) ? opts.parallaxFactor : 1;
      rig.perspectiveFactor = num(opts.perspectiveFactor) ? opts.perspectiveFactor : 1;
      // The d0 the delivered views were located against: a re-frozen d0 takes `lag` updates to arrive.
      for (const L of located) L.after--;
      while (located.length > 1 && located[1].after <= 0) located.shift();
      const dl = located.length ? located[0].d0 : d0;
      ctl.eyeScale = dLive > 0 && dl > 0 ? dLive / dl : 1;
      ctl.distance = dLive;
      ctl.glass = glass;
      return rig;
    },
    /**
     * A view's transform for THIS frame: a copy of `view.transform.matrix` (or a 16-float matrix)
     * with its translation × eyeScale. Render the eye with
     * `eye.setLocalFromMatrices(view.projectionMatrix, orbit.eyeMatrix(view))`.
     */
    eyeMatrix(view, out = new Float32Array(16)) {
      const m = view && view.transform && view.transform.matrix ? view.transform.matrix : view;
      for (let i = 0; i < 16; i++) out[i] = m[i];
      const k = ctl.eyeScale;
      out[12] *= k;
      out[13] *= k;
      out[14] *= k;
      return out;
    },
    /** The rig as it is drawn (at the live distance): the `from` of a rigTransition. */
    shownRig() {
      const k = ctl.eyeScale;
      return { ...rig, position: { x: 0, y: 0, z: rig.position.z * k }, orientation: { ...rig.orientation }, virtualDisplayHeight: rig.virtualDisplayHeight * k };
    },
    /** Re-freeze d0 at the live distance on the next update() (after a transition, say). */
    reset() {
      key = null; // and re-read the glass
      d0 = 0; // the views keep the old d0 until the re-frozen one arrives (locateLagFrames)
    },
  };
  return ctl;
}

/**
 * suggestRig() for a three.js scene: gathers the visible meshes and points of `scene` (the layers
 * the camera sees, no shadow catchers), each with its bounding sphere and box, and asks the strict
 * object test. Advice for the page's first rig decision, once the scene has settled (settleWatch);
 * the page may ignore it.
 *
 * @param {object} scene  a THREE.Scene (or any Object3D).
 * @param {object} camera  a THREE.PerspectiveCamera.
 * @param {object|number[]} target  the camera target, world.
 * @param {{aspect?:number, settled?:boolean, targetAtRest?:boolean, overlay?:boolean|(() => boolean), budget?:number}} [opts]
 */
export function suggestSceneRig(scene, camera, target, opts = {}) {
  if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
  const parts = [];
  const visit = (o) => {
    if (o.visible === false) return;
    if ((o.isMesh || o.isPoints) && !(camera.layers && o.layers && typeof camera.layers.test === 'function' && !camera.layers.test(o.layers))) {
      const c = candidateOf(o);
      if (c) parts.push(c);
    }
    for (const ch of o.children || []) visit(ch);
  };
  visit(scene);
  return suggestRig({
    parts,
    cameraMatrix: camera.matrixWorld.elements,
    target: v3(target),
    verticalFov: fovRad(camera),
    aspect: num(opts.aspect) ? opts.aspect : camera.aspect || 1,
    settled: opts.settled,
    targetAtRest: opts.targetAtRest,
    overlay: opts.overlay,
    budget: opts.budget,
  });
}

/**
 * depthUnder() with a three.js camera: the nearest sampled surface under (u, v) of the canvas
 * (v down). Pass the two eye cameras (EyeCamera's `.camera`, matrices current) as `opts.eyes` to
 * also get its disparity. Cost: one transform per sampled point; no GPU work.
 *
 * @param {object} surface  sampleSurface()'s result.
 * @param {object} camera  the page camera.
 * @param {number} u  @param {number} v
 * @param {{eyes?:object[], radius?:number, aspect?:number}} [opts]
 */
export function depthUnderPoint(surface, camera, u, v, opts = {}) {
  if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
  const eyes = opts.eyes && opts.eyes.length >= 2 ? opts.eyes.slice(0, 2).map(vpOf) : undefined;
  const cm = camera.matrixWorld.elements;
  return depthUnder(surface, { u, v, viewProjection: vpOf(camera), eyes, cameraPosition: [cm[12], cm[13], cm[14]], radius: opts.radius, aspect: num(opts.aspect) ? opts.aspect : camera.aspect || 1 });
}

/**
 * placeLabel() with a three.js camera: where to put an in-scene label (a Sprite, a text mesh) that
 * names `anchor`, so it sits just in front of the surface under it. Returns `{ position: [x,y,z],
 * scale, … }`: `label.position.fromArray(r.position)` and multiply its size by `r.scale` to keep its
 * size on screen. Call it when the camera or the scene moved (with onEyesMoved on a render-on-demand
 * page): a still scene gives the same answer.
 *
 * @param {object} surface  sampleSurface()'s result (the content labels may stand over).
 * @param {object} camera  the page camera.
 * @param {object|number[]} anchor  the point the label names, world.
 * @param {object} [opts]  placeLabel's footprint options.
 */
export function placeSceneLabel(surface, camera, anchor, opts = {}) {
  if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld();
  const cm = camera.matrixWorld.elements;
  return placeLabel(surface, { ...opts, anchor: v3(anchor), viewProjection: vpOf(camera), cameraPosition: [cm[12], cm[13], cm[14]] });
}
