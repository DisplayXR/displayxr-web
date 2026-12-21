// earth — a 3D globe you fly around with your voice.
//
// Two pieces, both ordinary SDK surface:
//
//   SceneViewer   the globe is ONE framed subject. "Flying" is just the viewer's orbit pose: the
//                 point at (lat, lon) faces the viewer at yaw = -90 - lon, pitch = lat (derivation
//                 below), and nudgePose eases there the way a drag would. fitTo puts the globe's
//                 NEAR SURFACE on the glass (screenPlaneZ), so zooming in grows the planet behind
//                 the screen instead of pushing it out of it (making-3d-look-right).
//   commands      @displayxr/inline3d/commands: a labelled command box + buttons, so a voice agent
//                 that operates the screen (OpenAI Skydive, OS voice control) can type "fly to
//                 Tokyo" and press Enter. The page adds its own verbs (fly to, go north, where am
//                 I, clouds, night lights); rotate / zoom / views / spin / reset / navigation are
//                 the module's built-ins against the same viewer.

import * as THREE from 'three';
import { createInline3D } from '@displayxr/inline3d';
import { EyeCamera, EdgeFeather } from '@displayxr/inline3d/three';
import { SceneViewer } from '@displayxr/inline3d/viewer';
import { installCommandBar } from '@displayxr/inline3d/commands';
import { PAGES, HOME } from '../pages.js';

const TEX = 'https://cdn.jsdelivr.net/gh/mrdoob/three.js@r170/examples/textures/planets/';
// A desk globe: the tile spans 0.25 m of world. The same value goes to addScene.
const V_H = 0.25;
const BG = '#05070d';

const canvas = document.getElementById('globe');
const statusEl = document.getElementById('status');

// ---- places ----------------------------------------------------------------------------------
// [name, lat, lon, zoom] — zoom is the viewer's multiplier on the fitted globe (1 = whole globe).
const PLACES = [
  ['Paris', 48.857, 2.352, 3.2], ['London', 51.507, -0.128, 3.2], ['New York', 40.713, -74.006, 3.2],
  ['Tokyo', 35.676, 139.65, 3.2], ['Sydney', -33.869, 151.209, 3.2], ['Rio de Janeiro', -22.907, -43.173, 3.2],
  ['Cairo', 30.044, 31.236, 3.2], ['Cape Town', -33.925, 18.424, 3.2], ['Moscow', 55.756, 37.617, 3.2],
  ['Beijing', 39.904, 116.407, 3.2], ['Shanghai', 31.23, 121.474, 3.2], ['Hong Kong', 22.32, 114.17, 3.4],
  ['Singapore', 1.352, 103.82, 3.4], ['Mumbai', 19.076, 72.878, 3.2], ['Delhi', 28.614, 77.209, 3.2],
  ['Dubai', 25.205, 55.271, 3.2], ['Istanbul', 41.008, 28.978, 3.2], ['Rome', 41.903, 12.496, 3.2],
  ['Berlin', 52.52, 13.405, 3.2], ['Madrid', 40.417, -3.704, 3.2], ['Lisbon', 38.722, -9.139, 3.2],
  ['Amsterdam', 52.368, 4.904, 3.3], ['Athens', 37.984, 23.728, 3.2], ['Stockholm', 59.329, 18.069, 3.2],
  ['Reykjavik', 64.147, -21.942, 3.0], ['Los Angeles', 34.052, -118.244, 3.2], ['San Francisco', 37.775, -122.419, 3.3],
  ['Seattle', 47.606, -122.332, 3.2], ['Chicago', 41.878, -87.63, 3.2], ['Miami', 25.762, -80.192, 3.2],
  ['Toronto', 43.653, -79.383, 3.2], ['Vancouver', 49.283, -123.121, 3.2], ['Mexico City', 19.433, -99.133, 3.2],
  ['Buenos Aires', -34.604, -58.382, 3.2], ['Lima', -12.046, -77.043, 3.2], ['Santiago', -33.449, -70.669, 3.2],
  ['Nairobi', -1.292, 36.822, 3.2], ['Lagos', 6.524, 3.379, 3.2], ['Seoul', 37.567, 126.978, 3.2],
  ['Bangkok', 13.756, 100.502, 3.2], ['Jakarta', -6.208, 106.846, 3.2], ['Manila', 14.6, 120.984, 3.2],
  ['Auckland', -36.848, 174.763, 3.2], ['Honolulu', 21.307, -157.858, 3.4], ['Anchorage', 61.218, -149.9, 3.0],
  ['Mount Everest', 27.988, 86.925, 3.6], ['Grand Canyon', 36.107, -112.113, 3.6], ['Sahara', 23.4, 13.0, 2.0],
  ['Amazon', -3.47, -62.37, 2.2], ['Great Barrier Reef', -18.287, 147.7, 2.8], ['Himalayas', 28.6, 83.9, 2.6],
  ['Alps', 46.5, 10.0, 3.0], ['Andes', -20.0, -68.0, 2.2], ['Antarctica', -82.0, 0.0, 1.5], ['North Pole', 89.0, 0.0, 1.5],
  ['South Pole', -89.0, 0.0, 1.5], ['Greenland', 72.0, -40.0, 1.8], ['Iceland', 64.9, -19.0, 2.6], ['Hawaii', 20.8, -156.3, 3.0],
  ['Japan', 36.2, 138.25, 2.4], ['China', 35.86, 104.2, 1.8], ['India', 20.59, 78.96, 1.9], ['Australia', -25.27, 133.78, 1.7],
  ['Brazil', -14.24, -51.93, 1.7], ['United States', 39.8, -98.6, 1.7], ['USA', 39.8, -98.6, 1.7], ['America', 39.8, -98.6, 1.6],
  ['Canada', 56.13, -106.35, 1.6], ['Mexico', 23.63, -102.55, 2.2], ['Russia', 61.52, 105.32, 1.5], ['Europe', 50.0, 10.0, 1.8],
  ['Africa', 2.0, 20.0, 1.5], ['Asia', 34.0, 100.0, 1.4], ['South America', -15.0, -60.0, 1.5], ['North America', 45.0, -100.0, 1.4],
  ['France', 46.6, 2.2, 2.6], ['Italy', 42.5, 12.6, 2.6], ['Spain', 40.0, -3.7, 2.6], ['Germany', 51.2, 10.45, 2.6],
  ['United Kingdom', 54.0, -2.5, 2.6], ['UK', 54.0, -2.5, 2.6], ['Egypt', 26.8, 30.8, 2.4], ['Kenya', 0.0, 37.9, 2.4],
  ['New Zealand', -41.0, 174.0, 2.4], ['Argentina', -38.4, -63.6, 2.0], ['Indonesia', -2.5, 118.0, 2.0],
  ['Pacific Ocean', 0.0, -160.0, 1.0], ['Atlantic Ocean', 15.0, -40.0, 1.1], ['Indian Ocean', -20.0, 80.0, 1.1],
  ['Mediterranean', 35.0, 18.0, 2.2], ['Silicon Valley', 37.387, -122.057, 3.6], ['San Jose', 37.338, -121.886, 3.4],
];
const QUICK = ['Paris', 'Tokyo', 'New York', 'Sydney', 'Cairo', 'Rio de Janeiro', 'Everest', 'Antarctica'];

const key = (s) => s.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
function findPlace(q) {
  const k = key(q).replace(/^(the|a)\s+/, '');
  let best = PLACES.find((p) => key(p[0]) === k);
  if (!best) best = PLACES.find((p) => key(p[0]).startsWith(k) || k.startsWith(key(p[0])));
  if (!best) best = PLACES.find((p) => key(p[0]).includes(k) || k.includes(key(p[0])));
  return best || null;
}

// ---- the poses ---------------------------------------------------------------------------------
// three's SphereGeometry with an equirectangular map puts (lat, lon) at
//   P = (cos lat · cos lon, sin lat, −cos lat · sin lon).
// The viewer turns the subject by R = Rx(pitch) · Ry(yaw) (js/inline3d-viewer.js). Ry(yaw) brings P
// to x = 0, z > 0 when yaw = −90° − lon; Rx(pitch) then lifts it onto +z when pitch = lat. So the
// centre of the view is lon = −90° − yaw, lat = pitch.
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const poseFor = (lat, lon) => ({ yaw: wrap180(-90 - lon), pitch: lat });
const centreOf = (pose) => ({ lat: pose.pitch, lon: wrap180(-90 - pose.yaw) });

function surface(lat, lon, r = 1) {
  const a = THREE.MathUtils.degToRad(lat), o = THREE.MathUtils.degToRad(lon);
  return new THREE.Vector3(Math.cos(a) * Math.cos(o) * r, Math.sin(a) * r, -Math.cos(a) * Math.sin(o) * r);
}

function haversineKm(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

// ---- viewer + scene ------------------------------------------------------------------------------
const wall = await createInline3D({ lazy: false }).catch((err) => {
  console.warn('inline 3D unavailable, showing 2D', err);
  return { supported: false };
});

const viewer = new SceneViewer(THREE, canvas, {
  virtualDisplayHeight: V_H,
  fit: 'contain',
  margin: 0.86,
  pitchLimit: [-88, 88], // a globe must reach the poles
  clearColor: BG,
  feather: 18,
  renderScale: 0.75,
}).useEyeCamera(EyeCamera, EdgeFeather);

const loader = new THREE.TextureLoader();
const tex = (name, srgb = true) => {
  const t = loader.load(TEX + name);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
};

const globe = new THREE.Group();
const earthMat = new THREE.MeshPhongMaterial({
  map: tex('earth_atmos_2048.jpg'),
  specularMap: tex('earth_specular_2048.jpg', false),
  normalMap: tex('earth_normal_2048.jpg', false),
  normalScale: new THREE.Vector2(0.85, -0.85),
  specular: new THREE.Color(0x333333),
  shininess: 14,
  emissive: new THREE.Color(0xffd9a0),
  emissiveIntensity: 0,
});
const nightLights = tex('earth_lights_2048.png');
const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), earthMat);
globe.add(earth);

const clouds = new THREE.Mesh(
  new THREE.SphereGeometry(1.008, 96, 48),
  new THREE.MeshLambertMaterial({ map: tex('earth_clouds_1024.png'), transparent: true, opacity: 0.8, depthWrite: false }),
);
globe.add(clouds);

// A thin rim glow (back faces of a slightly larger sphere, additive).
const glow = new THREE.Mesh(
  new THREE.SphereGeometry(1.035, 64, 32),
  new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: 'varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'varying vec3 vN; void main(){ float k = pow(0.72 - dot(vN, vec3(0.0,0.0,1.0)), 3.0); gl_FragColor = vec4(0.35,0.6,1.0,1.0) * k; }',
  }),
);
globe.add(glow);

// The destination pin: a small marker + a label, children of the globe so they turn with it.
const pin = new THREE.Group();
pin.visible = false;
const pinDot = new THREE.Mesh(new THREE.SphereGeometry(0.012, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff4d4d }));
const pinRing = new THREE.Mesh(new THREE.RingGeometry(0.018, 0.026, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }));
pin.add(pinDot, pinRing);
const labelCanvas = document.createElement('canvas');
labelCanvas.width = 512;
labelCanvas.height = 128;
const labelTex = new THREE.CanvasTexture(labelCanvas);
labelTex.colorSpace = THREE.SRGBColorSpace;
const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTex, depthWrite: false }));
label.center.set(0.5, 0);
label.scale.set(0.24, 0.06, 1);
pin.add(label);
globe.add(pin);

function drawLabel(text) {
  const g = labelCanvas.getContext('2d');
  g.clearRect(0, 0, 512, 128);
  g.font = '600 54px system-ui, sans-serif';
  const w = Math.min(500, g.measureText(text).width + 56);
  g.fillStyle = 'rgba(16,20,34,0.85)';
  g.beginPath();
  g.roundRect((512 - w) / 2, 8, w, 104, 26);
  g.fill();
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, 62);
  labelTex.needsUpdate = true;
}
function placePin(name, lat, lon) {
  const p = surface(lat, lon, 1.002);
  pin.position.copy(p);
  pinRing.lookAt(p.clone().multiplyScalar(2)); // the ring lies on the surface
  pinDot.position.set(0, 0, 0);
  label.position.copy(p.clone().normalize().multiplyScalar(0.03));
  drawLabel(name);
  pin.visible = true;
}

viewer.content.add(globe);
viewer.scene.add(new THREE.AmbientLight(0xffffff, 0.35));
const sunLight = new THREE.DirectionalLight(0xffffff, 2.6);
sunLight.position.set(-0.7, 0.5, 2.0); // mostly from the viewer's side: the place you fly to is lit
viewer.scene.add(sunLight);

// Near surface on the glass: the globe turns about its centre, and its front stays at zero
// disparity at every pose and zoom, so the planet sits just behind the screen.
viewer.fitTo([0, 0, 0], [2, 2, 2], { screenPlaneZ: 1 });

let spinClouds = 0.004; // rad / s, relative to the ground
viewer.onTick = () => {
  clouds.rotation.y += spinClouds / 60;
  const z = viewer.getPose().zoom;
  // the pin reads at the same size on screen whatever the zoom
  pin.scale.setScalar(THREE.MathUtils.clamp(1.6 / z, 0.35, 1.6));
};

if (wall.supported) {
  wall.addScene(canvas, viewer.onFrame, {
    virtualDisplayHeight: V_H,
    onLayerLost: viewer.onLayerLost,
    bufferClamped: true,
  });
  statusEl.textContent = 'Woven in 3D. Say “fly to Paris”, or type it in the command box.';
} else {
  viewer.startMono();
  statusEl.textContent = 'Flat 2D (no inline-3D session in this browser). The commands work the same.';
}

// Start over the Atlantic, Europe and Africa in view.
const START = { lat: 25, lon: -10 };
viewer.setPose({ ...poseFor(START.lat, START.lon), zoom: 1 });

// ---- flying -------------------------------------------------------------------------------------
function flyTo(lat, lon, zoom) {
  const cur = viewer.getPose({ target: true });
  const want = poseFor(lat, lon);
  viewer.nudgePose({
    yaw: wrap180(want.yaw - cur.yaw), // the short way round
    pitch: want.pitch - cur.pitch,
    roll: -(cur.roll || 0),
    zoom: zoom ? zoom / (cur.zoom || 1) : 1,
  });
}

function where() {
  const c = centreOf(viewer.getPose({ target: true }));
  let near = null, best = Infinity;
  for (const p of PLACES) {
    const d = haversineKm(c, { lat: p[1], lon: p[2] });
    if (d < best) { best = d; near = p[0]; }
  }
  const ns = `${Math.abs(c.lat).toFixed(1)}° ${c.lat >= 0 ? 'N' : 'S'}`, ew = `${Math.abs(c.lon).toFixed(1)}° ${c.lon >= 0 ? 'E' : 'W'}`;
  return `over ${ns}, ${ew}${near ? `, ${best < 300 ? 'at' : `${Math.round(best)} km from`} ${near}` : ''}`;
}

const bar = installCommandBar({
  target: viewer,
  pages: PAGES,
  home: HOME,
  title: 'Command (say or type, then Enter)',
  placeholder: 'e.g. fly to Tokyo, zoom in, go east',
  hint: 'Try “fly to Paris” · “zoom in” · “go north” · “where am I” · “help”',
  commands: [
    {
      // "fly to 48.86, 2.35" / "go to -33.9 151.2"
      match: /^(?:fly|go|take me|travel|zoom|head|jump) (?:over )?(?:to )?(-?\d+(?:\.\d+)?)[ ,]+(-?\d+(?:\.\d+)?)$/,
      run(t, m) {
        const lat = THREE.MathUtils.clamp(parseFloat(m[1]), -89, 89), lon = wrap180(parseFloat(m[2]));
        flyTo(lat, lon, 3);
        placePin(`${lat.toFixed(2)}, ${lon.toFixed(2)}`, lat, lon);
        return `flying to ${lat.toFixed(2)}, ${lon.toFixed(2)}`;
      },
      example: 'fly to 48.86, 2.35',
    },
    {
      // "fly to Tokyo", "fly over the Alps", "take me to Cairo", "where is Lima", "show me Japan"
      match: [
        /^(fly|travel|head|jump)(?: over| across)?(?: to)? (?!north\b|south\b|east\b|west\b)(.+)$/,
        /^(go|zoom|take me|navigate) to (.+)$/,
        /^(where is|find|locate|show me|show|zoom in on|look at) (.+)$/,
      ],
      run(t, m) {
        const q = m[2].replace(/\b(please|now|the city of|the country of)\b/g, '').trim();
        const p = findPlace(q);
        if (!p) {
          // "go to the next demo", "show me the back": not a place, so let the built-ins have it
          if (!/^(fly|travel|head|jump|where is|find|locate)$/.test(m[1])) return false;
          throw new Error(`I don't know “${q}” yet. Try a big city, a country, or “fly to 48.86, 2.35”.`);
        }
        flyTo(p[1], p[2], p[3]);
        placePin(p[0], p[1], p[2]);
        return `flying to ${p[0]}`;
      },
      example: 'fly to <city, country or landmark>',
    },
    {
      match: /^(?:fly|go|move|head|travel|pan)\s+(north|south|east|west)(?:\s+(\d+))?/,
      run(t, m) {
        const deg = m[2] ? parseFloat(m[2]) : 20 / Math.max(1, viewer.getPose({ target: true }).zoom / 1.5);
        // east = the centre moves to higher longitude = yaw goes DOWN (lon = -90 - yaw); north = pitch up
        const d = { north: [0, deg], south: [0, -deg], east: [-deg, 0], west: [deg, 0] }[m[1]];
        viewer.nudgePose({ yaw: d[0], pitch: d[1] });
        return `heading ${m[1]} ${Math.round(deg)}°`;
      },
      example: 'go north / south / east / west',
    },
    { match: /^(where am i|what is (this|here)|what am i (looking at|over)|location)/, run: () => where(), example: 'where am I' },
    {
      match: /\bclouds?\b/,
      run(t) {
        clouds.visible = /\b(off|hide|remove|no)\b/.test(t) ? false : /\b(on|show)\b/.test(t) ? true : !clouds.visible;
        return `clouds ${clouds.visible ? 'on' : 'off'}`;
      },
      label: '☁ Clouds',
      button: 'toggle clouds',
    },
    {
      match: /\b(night|city lights|lights)\b/,
      run(t) {
        const on = /\b(off|hide|day)\b/.test(t) ? false : /\b(on|show)\b/.test(t) ? true : !earthMat.emissiveMap;
        earthMat.emissiveMap = on ? nightLights : null;
        earthMat.emissiveIntensity = on ? 1.4 : 0;
        sunLight.intensity = on ? 0.9 : 2.6;
        earthMat.needsUpdate = true;
        return on ? 'night lights on' : 'night lights off';
      },
      label: '🌃 Night',
      button: 'toggle night lights',
    },
    {
      // the built-in reset would go to yaw 0 / pitch 0 (the middle of the Pacific's edge): back to the opening view
      match: /^(reset|start over|recenter|recentre)\b/,
      run() { pin.visible = false; flyTo(START.lat, START.lon, 1); return 'back to the start'; },
    },
    {
      match: /^(?:whole|full|entire) (?:globe|earth|world|planet)|^(?:zoom out to|show) the (?:whole )?(?:globe|world|earth|planet)$/,
      run() { const c = centreOf(viewer.getPose({ target: true })); flyTo(c.lat, c.lon, 1); return 'the whole globe'; },
      label: '🌍 Globe',
      button: 'whole globe',
    },
  ],
});

// Quick-place buttons under the globe: each runs the same command a voice agent would type.
const placesEl = document.getElementById('places');
for (const name of QUICK) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = name;
  b.setAttribute('aria-label', `Fly to ${name}`);
  b.addEventListener('click', () => bar.run(`fly to ${name}`));
  placesEl.append(b);
}

// F11: fullscreen the page (the bar also takes "fullscreen").
addEventListener('keydown', (e) => {
  if (e.key !== 'F11') return;
  e.preventDefault();
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
});

Object.assign(window, { __earth: { viewer, bar, flyTo, where, PLACES } }); // debug / test hook, as in other samples
