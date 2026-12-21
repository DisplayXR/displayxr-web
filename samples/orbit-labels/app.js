// orbit-labels — an ordinary three.js orbit viewer of a glTF, made 3D with the SDK's OPTIONAL
// depth helpers. Each helper returns numbers or a descriptor; this page decides what to do with them.
//
//   orbitDisplayRig  the display rig for an orbit camera: portal facing the camera at the model's
//                    glass distance, as tall as the camera's view there, and the eye scale that keeps
//                    a zoom in step with the camera (orbit.eyeMatrix(view)).
//   onEyesMoved      true once at go-live and whenever the located eyes moved: the scene is rendered
//                    only then (or when the camera / a label moved). Every session frame still copies
//                    the last render to the canvas, because a woven canvas must be redrawn every frame
//                    (docs/woven-canvas-rules.md); the copy is one full-screen quad.
//   placeSceneLabel  two in-scene labels moved along the camera's ray to just in front of the surface
//                    under them. Labels are in the scene, not HTML: HTML over the canvas has no depth.
//   rigTransition    the "2D" button: a morph from the display rig to the page camera's own flat
//                    picture (no flat phase), then the display's 2D mode; and back.
//   suggestSceneRig  the strict object test, read once the scene settled and shown as advice only.
//
// The eye cameras hang under the orbit camera (the attach pattern): the rig orbitDisplayRig returns
// is posed in the camera's own space, so three supplies this frame's camera pose.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createInline3D, inline3dDisplayModesSupported, sceneBufferSize } from '@displayxr/inline3d';
import {
  EyeCamera,
  orbitDisplayRig,
  onEyesMoved,
  sampleSurface,
  placeSceneLabel,
  rigTransition,
  pageCameraRig,
  suggestSceneRig,
  settleWatch,
} from '@displayxr/inline3d/three';
import { installCommandBar } from '@displayxr/inline3d/commands';
import { PAGES, HOME } from '../pages.js';

// The Khronos DamagedHelmet, the same pinned asset the model sample loads.
const GLB = new URLSearchParams(location.search).get('glb') ||
  'https://cdn.jsdelivr.net/gh/KhronosGroup/glTF-Sample-Assets@c6a6bd13ab2b3c685c7903d03561b8a9392f38b8/Models/DamagedHelmet/glTF-Binary/DamagedHelmet.glb';

const canvas = document.getElementById('stage');
const statusEl = document.getElementById('status');
const readoutEl = document.getElementById('readout');
const flatBtn = document.getElementById('flat');
const modeEl = document.getElementById('mode');

// ---- renderer, scene, camera ----------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(1); // getViewport() is in backing-store px; three would scale it otherwise
renderer.autoClear = false;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8a93a6); // mid-tone, never black behind a bright subject
scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30384a, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 2.0);
sun.position.set(2, 3, 2.5);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 100);
camera.position.set(1.2, 0.5, 2.6);
scene.add(camera); // in the scene: the eye cameras are parented under it

const controls = new OrbitControls(camera, canvas);
controls.target.set(0, 0, 0);
controls.minDistance = 1.2;
controls.maxDistance = 8;
controls.update();

// ---- voice / text commands (@displayxr/inline3d/commands) --------------------------------------
// The bar speaks the SDK viewers' pose surface; this page orbits a camera with OrbitControls, so it
// hands the bar a small adapter. Turning the SUBJECT left is the camera orbiting right: the object
// yaw / pitch the bar sends become −Δazimuth / −Δpolar here, eased a step per frame, and each step
// goes through controls.update() so the page's own 'change' path (render, labels) runs as for a drag.
const HOME_CAM = camera.position.clone();
const pend = { yaw: 0, pitch: 0, zoom: 0 };
const sph = new THREE.Spherical();
let orbitRaf = 0;
function stepOrbit() {
  const k = 0.18, dy = pend.yaw * k, dp = pend.pitch * k, dz = pend.zoom * k;
  pend.yaw -= dy; pend.pitch -= dp; pend.zoom -= dz;
  const off = camera.position.clone().sub(controls.target);
  sph.setFromVector3(off);
  sph.theta -= THREE.MathUtils.degToRad(dy);
  sph.phi = THREE.MathUtils.clamp(sph.phi - THREE.MathUtils.degToRad(dp), 0.05, Math.PI - 0.05);
  sph.radius = THREE.MathUtils.clamp(sph.radius / Math.exp(dz), controls.minDistance, controls.maxDistance);
  camera.position.copy(controls.target).add(off.setFromSpherical(sph));
  controls.update();
  orbitRaf = Math.abs(pend.yaw) + Math.abs(pend.pitch) + Math.abs(pend.zoom) > 1e-3 ? requestAnimationFrame(stepOrbit) : 0;
}
const orbitPose = {
  nudgePose({ yaw = 0, pitch = 0, zoom = 1 } = {}) {
    pend.yaw += yaw; pend.pitch += pitch; pend.zoom += Math.log(zoom || 1);
    if (!orbitRaf) orbitRaf = requestAnimationFrame(stepOrbit);
  },
  resetPose() { pend.yaw = pend.pitch = pend.zoom = 0; camera.position.copy(HOME_CAM); controls.target.set(0, 0, 0); controls.update(); },
  getPose() {
    sph.setFromVector3(camera.position.clone().sub(controls.target));
    return { yaw: -THREE.MathUtils.radToDeg(sph.theta) + pend.yaw, pitch: 90 - THREE.MathUtils.radToDeg(sph.phi) + pend.pitch, zoom: 1, roll: 0 };
  },
};
installCommandBar({ target: orbitPose, pages: PAGES, home: HOME });

const model = new THREE.Group();
scene.add(model);

// ---- the two in-scene labels -----------------------------------------------------------------
function labelSprite(text) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(20,24,32,0.82)';
  g.beginPath();
  g.roundRect(4, 4, 504, 120, 28);
  g.fill();
  g.fillStyle = '#f2f4f8';
  g.font = '600 56px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, 66);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false }));
  s.center.set(0.5, 0); // the sprite's bottom edge sits at its position: it stands over its anchor
  s.visible = false;
  scene.add(s);
  return s;
}
const labels = [
  { sprite: labelSprite('Visor'), anchor: new THREE.Vector3(), base: 0.42 },
  { sprite: labelSprite('Hose'), anchor: new THREE.Vector3(), base: 0.42 },
];

// ---- state -----------------------------------------------------------------------------------
let wall = null;
let handle = null;
let surface = null; // sampleSurface(model) once loaded
let orbit = null; // orbitDisplayRig(camera, controls.target, model)
let dirty = true; // the scene must be rendered again (the camera, a label or the content moved)
let frames = 0;
let renders = 0;
let advice = null;
const eyesWatch = onEyesMoved(null);
const settle = settleWatch();
const eyes = [new EyeCamera(THREE), new EyeCamera(THREE)];
for (const e of eyes) camera.add(e.camera);
let last = null; // the last good views, COPIED (an XRView is only valid in its own frame)
let panel = null; // { H, N } for rigTransition
let mode = '3d'; // '3d' | 'to2d' | '2d' | 'to3d'
let trans = null;

controls.addEventListener('change', () => {
  dirty = true;
  if (!handle) requestMono();
});

// ---- the offscreen render and the per-frame copy ----------------------------------------------
let rt = null;
const blitScene = new THREE.Scene();
const blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const blitQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ toneMapped: false, depthTest: false, depthWrite: false }));
blitScene.add(blitQuad);
function ensureTarget() {
  const w = canvas.width, h = canvas.height;
  if (rt && rt.width === w && rt.height === h) return;
  if (rt) rt.dispose();
  rt = new THREE.WebGLRenderTarget(w, h, { samples: 4 });
  blitQuad.material.map = rt.texture;
  blitQuad.material.needsUpdate = true;
  dirty = true;
}

function placeLabels() {
  if (!surface) return;
  for (const L of labels) {
    const r = placeSceneLabel(surface, camera, L.anchor, { halfWidth: 0.09 });
    if (!r) continue;
    L.sprite.position.fromArray(r.position);
    L.sprite.scale.set(L.base * r.scale, (L.base * r.scale) / 4, 1);
    L.sprite.visible = true;
  }
}

// Render both eyes into the offscreen target from the last good views.
function renderPair() {
  if (!last) return;
  ensureTarget();
  placeLabels();
  renderer.setRenderTarget(rt);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, rt.width, rt.height);
  renderer.clear();
  renderer.setScissorTest(true);
  const scaled = mode === '3d' && orbit; // the display rig at a frozen distance: scale the located eyes
  for (let i = 0; i < 2; i++) {
    const { vp, proj, pose } = last[i];
    renderer.setViewport(vp.x, vp.y, vp.width, vp.height);
    renderer.setScissor(vp.x, vp.y, vp.width, vp.height);
    eyes[i].setLocalFromMatrices(proj, scaled ? orbit.eyeMatrix(pose) : pose);
    renderer.render(scene, eyes[i].camera);
  }
  renderer.setScissorTest(false);
  renderer.setRenderTarget(null);
  renders++;
}
function blit() {
  if (!rt) return;
  renderer.setViewport(0, 0, canvas.width, canvas.height);
  renderer.clear();
  renderer.render(blitScene, blitCam);
}

// ---- the rig ---------------------------------------------------------------------------------
const fovRad = () => THREE.MathUtils.degToRad(camera.getEffectiveFOV());
function currentRig() {
  const rig = orbit ? orbit.update() : null;
  if (trans) {
    const s = trans.step();
    dirty = true;
    if (!s.done) return s.rig;
    trans = null;
    if (mode === 'to2d') {
      mode = '2d';
      if (wall && inline3dDisplayModesSupported()) wall.setStereoEnabled(false).catch(() => {});
    } else if (mode === 'to3d') mode = '3d';
    showMode();
  }
  if (mode === '2d' || mode === 'to2d') return pageCameraRig({ verticalFov: fovRad(), distance: orbit ? orbit.distance : controls.getDistance() });
  return rig;
}

function toggleFlat() {
  if (!handle || !orbit || trans) return;
  if (mode === '3d') {
    trans = rigTransition(orbit.shownRig(), pageCameraRig({ verticalFov: fovRad(), distance: orbit.distance }), 700, { info: panel });
    mode = 'to2d';
  } else if (mode === '2d') {
    const back = () => {
      orbit.reset(); // re-freeze the display rig at the live distance
      const to = orbit.update();
      trans = rigTransition(pageCameraRig({ verticalFov: fovRad(), distance: orbit.distance }), { ...to, position: { ...to.position }, orientation: { ...to.orientation } }, 700, { info: panel });
      mode = 'to3d';
      showMode();
    };
    // Ask for the 3D mode first: the depth comes back once the panel is 3D.
    if (wall && inline3dDisplayModesSupported()) wall.setStereoEnabled(true).then(back, back);
    else back();
    return;
  }
  showMode();
}
function showMode() {
  flatBtn.textContent = mode === '2d' || mode === 'to2d' ? '3D' : '2D';
  modeEl.textContent = trans ? (trans.mode === 'morph' ? 'morphing…' : `switch (${trans.why})`) : mode === '2d' ? 'flat: the page camera’s own picture' : '';
}
flatBtn.addEventListener('click', toggleFlat);

// ---- the session frame -------------------------------------------------------------------------
function onXRFrame(views, layer) {
  frames++;
  const vps = views && views.length >= 2 && layer ? views.map((v) => layer.getViewport(v)) : null;
  const ok = vps && vps.every((vp) => vp && vp.width > 0 && vp.height > 0);
  if (ok) {
    last = views.slice(0, 2).map((v, i) => ({
      proj: Float32Array.from(v.projectionMatrix),
      pose: Float32Array.from(v.transform.matrix),
      vp: { x: vps[i].x, y: vps[i].y, width: vps[i].width, height: vps[i].height },
    }));
  }
  const rig = currentRig();
  if (rig) handle.setViewRig(rig); // drives a later frame's views; the eye scale covers the zoom now
  // Render only when the eyes moved, or something in the scene did; copy every frame regardless.
  if ((ok && eyesWatch.check(views)) || dirty) {
    renderPair();
    dirty = false;
  }
  blit();
  if (frames % 10 === 0) readout();
  if (!advice && surface) {
    const s = settle.update({ target: controls.target, distance: orbit ? orbit.distance : 1, key: surface.points });
    if (s.settled) advice = suggestSceneRig(scene, camera, controls.target, { targetAtRest: s.targetAtRest });
  }
}

function readout() {
  const g = orbit && orbit.glass;
  readoutEl.innerHTML =
    (g ? `glass <b>${g.d.toFixed(3)}</b> (5–95 %: ${g.lo.toFixed(3)}–${g.hi.toFixed(3)}, ${g.n} pts)` : 'glass: (loading)') +
    (orbit ? ` · eye scale <b>${orbit.eyeScale.toFixed(3)}</b>` : '') +
    ` · scene rendered <b>${renders}</b> of ${frames} frames` +
    (advice ? `<br>advice (suggestSceneRig): <b>${advice.rig}</b> — ${advice.why}` : '');
}

// ---- sizing ----------------------------------------------------------------------------------
let sbsMode = false;
let viewInfo = null;
function sizeToCanvas(cssW = canvas.clientWidth || 640, cssH = canvas.clientHeight || 360) {
  const s = sceneBufferSize(canvas, { sbs: sbsMode, viewScale: sbsMode ? viewInfo : null, cssWidth: cssW, cssHeight: cssH });
  if (canvas.width !== s.width || canvas.height !== s.height) renderer.setSize(s.width, s.height, false);
  camera.aspect = s.eyeWidth / s.eyeHeight;
  camera.updateProjectionMatrix();
  dirty = true;
}
function readPanel() {
  if (!handle) return;
  handle.displayMetrics().then((m) => {
    panel = m && m.canvasSizeM && m.canvasSizeM[1] > 0 && m.nominalViewerM > 0 ? { H: m.canvasSizeM[1], N: m.nominalViewerM } : null;
  }).catch(() => {});
}
function onResize({ width, height }) {
  sizeToCanvas(width, height);
  readPanel();
  if (!last) return;
  const w = canvas.width / 2;
  last.forEach((e, i) => { e.vp = { x: i * w, y: 0, width: w, height: canvas.height }; });
  renderPair();
  dirty = false;
  blit();
}

// ---- 2D fallback (render on demand: a frame only when the camera moved) -------------------------
let monoPending = false;
let monoObserver = null;
function requestMono() {
  if (monoPending || handle) return;
  monoPending = true;
  requestAnimationFrame(() => {
    monoPending = false;
    if (handle) return;
    placeLabels();
    renderer.setRenderTarget(null);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, canvas.width, canvas.height);
    renderer.clear();
    renderer.render(scene, camera);
  });
}
function goFlat() {
  handle = null;
  sbsMode = false;
  flatBtn.hidden = true;
  sizeToCanvas();
  if (!monoObserver) {
    monoObserver = new ResizeObserver(() => { sizeToCanvas(); requestMono(); });
    monoObserver.observe(canvas);
  }
  requestMono();
}

// ---- content ---------------------------------------------------------------------------------
function loadModel() {
  return new Promise((resolve, reject) => {
    new GLTFLoader().load(GLB, (gltf) => {
      const root = gltf.scene;
      // Fit to about a metre, centred on the target (the page's own framing, nothing SDK-specific).
      const box = new THREE.Box3().setFromObject(root);
      const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
      const k = 1 / Math.max(size.x, size.y, size.z);
      root.scale.setScalar(k);
      root.position.copy(centre).multiplyScalar(-k);
      model.add(root);
      model.updateMatrixWorld(true);
      const b = new THREE.Box3().setFromObject(model);
      // The anchors: points the labels name (the front of the visor, the hose on the left side).
      labels[0].anchor.set((b.min.x + b.max.x) / 2, b.min.y + 0.62 * (b.max.y - b.min.y), b.max.z);
      labels[1].anchor.set(b.min.x, b.min.y + 0.35 * (b.max.y - b.min.y), (b.min.z + b.max.z) / 2);
      sampleSurface(model).refresh(); // the cache may hold the empty group from before the load
      surface = sampleSurface(model);
      resolve();
    }, undefined, reject);
  });
}

// ---- boot ------------------------------------------------------------------------------------
function dropCover() {
  const cover = document.getElementById('cover');
  if (cover) cover.remove();
}

(async () => {
  showMode();
  const loading = loadModel().then(() => { dirty = true; requestMono(); }, (err) => {
    console.warn('orbit-labels: the model did not load', err);
    statusEl.textContent = 'The model did not load (offline?): the page still runs, with nothing to show.';
  });
  wall = await createInline3D({ lazy: false }).catch((err) => {
    console.warn('inline 3D unavailable, showing 2D', err);
    return null;
  });
  if (!wall || !wall.supported) {
    statusEl.className = 'status flat';
    statusEl.innerHTML = '<b>2D fallback</b> — open in the <a href="https://github.com/DisplayXR/displayxr-browser">DisplayXR Browser</a> on a Spatial Display for 3D. Drag still orbits.';
    dropCover();
    goFlat();
    return;
  }
  sbsMode = true;
  viewInfo = wall.displayInfo;
  sizeToCanvas(); // size before registering, in this task
  orbit = orbitDisplayRig(camera, controls.target, model);
  handle = wall.addScene(canvas, onXRFrame, {
    viewRig: orbit.update(),
    onResize,
    onLayerLost: () => {
      statusEl.className = 'status flat';
      statusEl.innerHTML = '<b>2D</b> — the 3D layer went away; showing one flat view';
      goFlat();
    },
  });
  wall.session.updateRenderState({ depthNear: camera.near, depthFar: camera.far });
  readPanel();
  handle.getDisplayInfo().then((info) => {
    viewInfo = info;
    onResize({ width: canvas.clientWidth, height: canvas.clientHeight });
  }).catch(() => {});
  Promise.race([handle.firstWoven, new Promise((r) => setTimeout(r, 4000))]).then(dropCover, dropCover);
  statusEl.className = 'status woven';
  statusEl.innerHTML = '<b style="color:#4ade80">inline-3D active</b> — display rig from orbitDisplayRig · drag to orbit, wheel to zoom';
  await loading;
  // The glass now follows the model (the subject was empty until it loaded).
  orbit.reset();
  dirty = true;
})().catch((err) => {
  console.warn('orbit-labels: startup failed, showing 2D', err);
  dropCover();
  goFlat();
});
