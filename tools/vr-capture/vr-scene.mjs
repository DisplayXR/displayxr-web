// tools/vr-capture/vr-scene.mjs — synthetic VR test content at KNOWN depths. Pure (no DOM), so the
// node tests and the headless generator page (generate.html) render the same pixels.
//
// A scene is textured square markers facing the camera at set distances, in front of a textured
// backdrop sphere (or at infinity). Each eye is rendered as the camera would capture it:
//   VR180 (parallel cameras): the eyes sit ±baseline/2 along x; each eye's picture is a 180° × 180°
//     equirect of what that eye sees.
//   VR360 (omni-directional stereo, ODS): each COLUMN's eye sits ±baseline/2 along that column's
//     own right vector (perpendicular to its azimuth), which is how a 360 stereo pair is made.
// A point Z metres away in direction a therefore has an angular disparity of baseline / Z (small
// angles), which is what the projection + comfort fit must turn into a displayed disparity.
// Textures are value noise on cells of a fixed ANGLE (cells scale with distance), so every marker
// matches equally well whatever its depth.

export const BASELINE_M = 0.064;

/** The scenes the capture harness generates (and the node test re-renders at small size). */
export const SCENES = Object.freeze({
  // Markers at 2.5–6 m in front of a backdrop at 10 m: a range that fits the comfort budget at a
  // ~100–115° window in a 60 %-of-panel tile.
  vr180: Object.freeze({
    projection: 'equirect180',
    backdropM: 10,
    markers: Object.freeze([
      { azDeg: -14, elDeg: -6, zM: 2.5, sizeDeg: 15, hue: 0 },
      { azDeg: 12, elDeg: 8, zM: 3.5, sizeDeg: 14, hue: 1 },
      { azDeg: 0, elDeg: -16, zM: 6, sizeDeg: 13, hue: 2 },
      { azDeg: 26, elDeg: -10, zM: 3, sizeDeg: 12, hue: 3 },
      { azDeg: -30, elDeg: 10, zM: 4, sizeDeg: 13, hue: 4 },
    ]),
  }),
  // A ring of markers at 2.5, 4 and 7 m around the full circle, backdrop at 15 m.
  vr360: Object.freeze({
    projection: 'equirect360',
    backdropM: 15,
    markers: Object.freeze([
      { azDeg: -12, elDeg: -6, zM: 2.5, sizeDeg: 15, hue: 0 },
      { azDeg: 14, elDeg: 7, zM: 4, sizeDeg: 14, hue: 1 },
      { azDeg: 2, elDeg: -18, zM: 7, sizeDeg: 13, hue: 2 },
      { azDeg: 90, elDeg: 0, zM: 2.5, sizeDeg: 15, hue: 3 },
      { azDeg: 180, elDeg: 4, zM: 4, sizeDeg: 15, hue: 4 },
      { azDeg: -90, elDeg: -4, zM: 7, sizeDeg: 15, hue: 5 },
    ]),
  }),
});

const R = Math.PI / 180;
const HUES = [
  [1, 0.45, 0.35],
  [0.4, 0.8, 1],
  [0.55, 1, 0.45],
  [1, 0.85, 0.35],
  [0.85, 0.5, 1],
  [0.4, 1, 0.85],
];

function hash3(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const dirOf = (azDeg, elDeg) => [Math.cos(elDeg * R) * Math.sin(azDeg * R), Math.sin(elDeg * R), Math.cos(elDeg * R) * Math.cos(azDeg * R)];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function prepare(scene) {
  return scene.markers.map((m, i) => {
    const d = dirOf(m.azDeg, m.elDeg);
    const right = [Math.cos(m.azDeg * R), 0, -Math.sin(m.azDeg * R)];
    const up = [d[1] * right[2] - d[2] * right[1], d[2] * right[0] - d[0] * right[2], d[0] * right[1] - d[1] * right[0]];
    const half = m.zM * Math.tan(0.5 * m.sizeDeg * R);
    return { ...m, i, d, right, up, c: [d[0] * m.zM, d[1] * m.zM, d[2] * m.zM], half, cell: m.zM * Math.tan(1.1 * R) };
  });
}

/** RGB in 0..255 of the ray from `o` along unit `d`. */
function shade(prep, scene, o, d) {
  let best = Infinity;
  let hit = null;
  for (const m of prep) {
    const den = dot(d, m.d);
    if (den <= 1e-6) continue;
    const t = (dot([m.c[0] - o[0], m.c[1] - o[1], m.c[2] - o[2]], m.d)) / den;
    if (t <= 0 || t >= best) continue;
    const p = [o[0] + t * d[0] - m.c[0], o[1] + t * d[1] - m.c[1], o[2] + t * d[2] - m.c[2]];
    const u = dot(p, m.right);
    const v = dot(p, m.up);
    if (Math.abs(u) > m.half || Math.abs(v) > m.half) continue;
    best = t;
    hit = { m, u, v };
  }
  if (hit) {
    const { m, u, v } = hit;
    const n = hash3(Math.floor(u / m.cell), Math.floor(v / m.cell), m.i + 11);
    const edge = Math.abs(u) > m.half * 0.94 || Math.abs(v) > m.half * 0.94;
    const k = edge ? 0.15 : 0.25 + 0.75 * n;
    const h = HUES[m.hue % HUES.length];
    return [255 * k * h[0], 255 * k * h[1], 255 * k * h[2]];
  }
  // The backdrop: a sphere of radius backdropM about the rig centre, or the sky at infinity.
  let q = d;
  if (Number.isFinite(scene.backdropM)) {
    const b = dot(o, d);
    const t = -b + Math.sqrt(b * b - dot(o, o) + scene.backdropM * scene.backdropM);
    q = [o[0] + t * d[0], o[1] + t * d[1], o[2] + t * d[2]];
  }
  const lon = Math.atan2(q[0], q[2]) / R;
  const lat = Math.atan2(q[1], Math.hypot(q[0], q[2])) / R;
  const n = hash3(Math.floor(lon / 2.2), Math.floor(lat / 2.2), 3);
  const g = 70 + 110 * n;
  return [g, g * 0.97, g * 0.92];
}

/**
 * Render one eye of a scene as an equirect into `out` (RGBA, `W`×`H`, row stride W·4) at
 * (`ox`, `oy`) inside a frame `frameW` wide. eye −1 = left, +1 = right.
 */
export function renderEye(scene, eye, W, H, out, frameW, ox = 0, oy = 0, baseline = BASELINE_M) {
  const prep = prepare(scene);
  const full = scene.projection === 'equirect360';
  for (let y = 0; y < H; y++) {
    const lat = (0.5 - (y + 0.5) / H) * Math.PI;
    for (let x = 0; x < W; x++) {
      const lon = full ? ((x + 0.5) / W - 0.5) * 2 * Math.PI : ((x + 0.5) / W - 0.5) * Math.PI;
      const d = [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)];
      const o = full
        ? [eye * 0.5 * baseline * Math.cos(lon), 0, -eye * 0.5 * baseline * Math.sin(lon)]
        : [eye * 0.5 * baseline, 0, 0];
      const c = shade(prep, scene, o, d);
      const i = ((oy + y) * frameW + ox + x) * 4;
      out[i] = c[0];
      out[i + 1] = c[1];
      out[i + 2] = c[2];
      out[i + 3] = 255;
    }
  }
}

/**
 * A whole packed frame: VR180 side by side (eye W×W, frame 2W×W) or VR360 top/bottom (eye 2W×W,
 * frame 2W×2W). Returns `{ data, width, height, layout }` (RGBA).
 */
export function renderFrame(scene, eyeW) {
  if (scene.projection === 'equirect360') {
    const width = 2 * eyeW;
    const height = 2 * eyeW;
    const data = new Uint8ClampedArray(width * height * 4);
    renderEye(scene, -1, width, eyeW, data, width, 0, 0);
    renderEye(scene, 1, width, eyeW, data, width, 0, eyeW);
    return { data, width, height, layout: 'tb' };
  }
  const width = 2 * eyeW;
  const height = eyeW;
  const data = new Uint8ClampedArray(width * height * 4);
  renderEye(scene, -1, eyeW, eyeW, data, width, 0, 0);
  renderEye(scene, 1, eyeW, eyeW, data, width, eyeW, 0);
  return { data, width, height, layout: 'sbs' };
}

/**
 * The exact displayed disparity, in TANGENT units (the window's x = tan of the angle; divide by
 * 2·tan(hfov/2) for a fraction of the window), of world point `P` in a window looking straight
 * ahead (yaw 0), as the player's projection shows it:
 *   VR180, plane window: each eye's x / z, so xL − xR = baseline / z;
 *   VR360, ODS + cylinder window: the eyes' rays are tangent to the baseline/2 circle, so the point
 *     at azimuth φ and horizontal distance ρ is seen at azimuths φ ± asin(baseline / 2ρ), and the
 *     window's x is tan(azimuth).
 */
export function displayedTanDisparity(P, projection, baseline = BASELINE_M) {
  if (projection !== 'equirect360') return baseline / P[2];
  const rho = Math.hypot(P[0], P[2]);
  const phi = Math.atan2(P[0], P[2]);
  const half = Math.asin(baseline / 2 / rho);
  return Math.tan(phi + half) - Math.tan(phi - half);
}

/**
 * The largest displayed disparity over a marker's whole face (tangent units, yaw 0) — what a
 * measurement of the marker's NEAREST part reports. Not its centre: a frontal square off-axis has a
 * nearer side (VR180: smaller z), and on the cylinder window its outer edge is stretched by
 * 1 + tan²(azimuth) and its lower corner is horizontally nearer, so the maximum sits 5–8 % above
 * the centre's value.
 */
export function markerMaxTanDisparity(scene, index = 0, n = 40) {
  const m = prepare(scene)[index];
  let max = 0;
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) {
      const u = (i / n) * m.half;
      const v = (j / n) * m.half;
      const P = [0, 1, 2].map((k) => m.c[k] + u * m.right[k] + v * m.up[k]);
      max = Math.max(max, displayedTanDisparity(P, scene.projection));
    }
  }
  return max;
}
