// eyeprobe - a measurement page: every frame draws a code strip that says WHICH frame it is, and
// logs the eye positions that frame was rendered with. A camera that reads the strip off the
// panel then knows which locate the lit frame used.
//
// Code block (default): 6 x 2 square cells in the BOTTOM-LEFT corner of each view, same place in
// both views (zero disparity, so it weaves to plain cells), ?bw=0.06 block width as a fraction of
// the view width, inset by one cell from the corner (?bpos=tl: the top-left corner instead). Top row left to right = bits 11..6 of gray(n),
// bottom row = bits 5..0; n = frame counter mod 4096, gray(n) = n ^ (n >> 1). White = 1, black = 0.
// Gray code: a camera exposure that straddles two frames is wrong in one cell at most. The rest of
// the view is mid grey, so the top-left quarter stays free for the weaver's own marker block.
// ?code=strip draws the older layout instead: 12 cells along the TOP edge, cell i (0 = leftmost) =
// bit (11 - i), ?h=0.15 strip height as a fraction of the view height. ?hud=0 hides the readout.
//
// Log: window.__eyeprobe.rows, a ring of [n_total, performance.now() ms, Lx,Ly,Lz, Rx,Ry,Rz,
// Lp8,Lp9, Rp8,Rp9] (p8/p9 = the projection matrix's off-axis terms, column-major 8 and 9)
// (view transform positions, metres, in the session's reference space). window.__eyeprobe.csv(from)
// returns rows with n_total >= from as CSV; .origin is performance.timeOrigin (Unix ms) so
// wall time = origin + t.
import { startInline3D } from '@displayxr/inline3d';

const q = new URLSearchParams(location.search);
const STRIP_H = Math.min(0.5, Math.max(0.01, parseFloat(q.get('h') || '0.15')));
const CODE = q.get('code') === 'strip' ? 'strip' : 'block';
const BLOCK_W = Math.min(0.5, Math.max(0.01, parseFloat(q.get('bw') || '0.06')));
const BLOCK_POS = q.get('bpos') === 'tl' ? 'tl' : 'bl';
const SHOW_HUD = q.get('hud') !== '0';
const CELLS = 12, RING = 40000;

const canvas = document.getElementById('tile');
const hud = document.getElementById('hud');
if (!SHOW_HUD) hud.style.display = 'none';
const gl = canvas.getContext('webgl', { alpha: false, antialias: false });

const probe = window.__eyeprobe = {
  origin: performance.timeOrigin, rows: [], frames: 0, supported: null, cells: CELLS, stripH: STRIP_H, code: CODE, blockW: BLOCK_W, blockPos: BLOCK_POS,
  // draw only every Nth frame (?every=N), or not at all (paused): both can be set live, to see what the
  // display does with a page that draws slower than it refreshes
  every: Math.max(1, parseInt(q.get('every') || '1', 10)), paused: false, calls: 0,
  csv(from = 0) {
    return this.rows.filter((r) => r[0] >= from).map((r) => r.join(',')).join('\n');
  },
};

function fit() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
}
fit(); addEventListener('resize', fit);

function rect(x, y, w, h, c) {
  gl.scissor(Math.round(x), Math.round(y), Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  gl.clearColor(c, c, c, 1); gl.clear(gl.COLOR_BUFFER_BIT);
}

function drawView(vp, n, eyeIdx, eye) {
  gl.enable(gl.SCISSOR_TEST);
  rect(vp.x, vp.y, vp.width, vp.height, 0.5);                       // mid grey
  // by-eye content: a bar a little in front, one a little behind, and one that follows the head
  const d = vp.width * 0.004 * (eyeIdx === 0 ? 1 : -1);
  rect(vp.x + vp.width * 0.30 + d, vp.y + vp.height * 0.25, vp.width * 0.02, vp.height * 0.45, 0.85);
  rect(vp.x + vp.width * 0.68 - d, vp.y + vp.height * 0.25, vp.width * 0.02, vp.height * 0.45, 0.2);
  const px = Math.max(-0.2, Math.min(0.2, eye ? eye.x : 0)) * vp.width * 0.8;
  rect(vp.x + vp.width * 0.5 - px, vp.y + vp.height * 0.40, vp.width * 0.015, vp.height * 0.15, 0.7);
  const g = (n ^ (n >> 1)) & 0xfff;
  if (CODE === 'block') {
    // code block, bottom-left (or ?bpos=tl top-left) corner, inset one cell
    // (GL y grows upward: row 0 is the upper one)
    const c = (vp.width * BLOCK_W) / 6, x0 = vp.x + c;
    const y0 = BLOCK_POS === 'tl' ? vp.y + vp.height - 3 * c : vp.y + c;
    for (let i = 0; i < CELLS; i++) {
      const col = i % 6, row = (i / 6) | 0;
      rect(x0 + col * c, y0 + (1 - row) * c, c, c, (g >> (CELLS - 1 - i)) & 1);
    }
  } else {
    // code strip, top edge
    const cw = vp.width / CELLS, sh = vp.height * STRIP_H;
    for (let i = 0; i < CELLS; i++) {
      rect(vp.x + i * cw, vp.y + vp.height - sh, cw, sh, (g >> (CELLS - 1 - i)) & 1);
    }
  }
  gl.disable(gl.SCISSOR_TEST);
}

function frame(views, layer) {
  const call = probe.calls++;
  if (probe.paused || (call % probe.every) !== 0) return;
  const total = probe.frames++, n = total & 0xfff;
  const pos = views.map((v) => (v.transform && v.transform.position) || null);
  views.forEach((v, i) => drawView(layer.getViewport(v), n, i, pos[i]));
  probe.last = views.map((v) => ({ t: Array.from(v.transform.matrix), p: Array.from(v.projectionMatrix), eye: v.eye }));
  const L = pos[0] || { x: NaN, y: NaN, z: NaN }, R = pos[1] || L;
  const pm = (i, k) => (views[i] && views[i].projectionMatrix ? views[i].projectionMatrix[k] : NaN);
  const r1 = views.length > 1 ? 1 : 0;
  probe.rows.push([total, +performance.now().toFixed(3), L.x, L.y, L.z, R.x, R.y, R.z, pm(0, 8), pm(0, 9), pm(r1, 8), pm(r1, 9)]);
  if (probe.rows.length > RING) probe.rows.splice(0, RING / 4);
  if (SHOW_HUD && (total % 15) === 0) {
    hud.textContent = `eyeprobe n=${total} views=${views.length}\nL ${L.x.toFixed(4)} ${L.y.toFixed(4)} ${L.z.toFixed(4)}`;
  }
}

const status = await startInline3D(canvas, { onFrame: frame }).catch((err) => ({ supported: false, error: err }));
probe.supported = !!(status && status.supported);
if (!probe.supported) {
  hud.textContent = 'eyeprobe: inline 3D not available (2D, strip only)';
  const loop = () => {
    const total = probe.frames++;
    drawView({ x: 0, y: 0, width: canvas.width, height: canvas.height }, total & 0xfff, 0, null);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
