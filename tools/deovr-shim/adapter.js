// deovr-shim/adapter.js — deovr.com's own video, woven as a glasses-free 3D window in place of
// its player picture, in the DisplayXR Browser. No change to deovr.com.
//
// deovr.com draws a detached <video> into a WebGL2 canvas with HTML controls over it. We put a
// woven canvas between the two (their controls keep working: play, pause, seek, quality and
// fullscreen all drive the same <video>), and fill it from that video:
//   • stereo VR (VR180 / VR360 / fisheye, SBS or TB): each eye's own half, re-projected to a
//     window with the @displayxr/inline3d player's VR stage, convergence and window fitted to the
//     comfort budget (0.14 % front / 0.42 % behind of the panel width) from measured disparity;
//   • flat stereo SBS: the frame as is (TB is repacked to SBS);
//   • 2D (mono): their own canvas, captured, handed to the runtime's live 2D→3D conversion.
// Keys over the player: R re-centres the view, Shift+D toggles 3D off / on for this page.

import { sharedInline3D, displayMetricsFrom } from './sdk/inline3d.js';
import { createVrProjector } from './sdk/player/vr-projector.js';
import { planFromParams, planFromTitle, videoIdFromUrl, planLabel, harvestParams, paramsFromScriptText } from './params.js';

const REC = window[Symbol.for('dxr.deovr')] || { videos: [], json: [], lastPlayed: null };
const params = new Map(); // video id -> { pp, title }
const state = { status: 'starting', plan: null, videoId: null, error: null, woven: false, comfort: null };
window.__dxrDeovr = state; // read by the headless test and for support ("what did it decide?")
state.currentVideo = () => (mounted ? mounted.video : null);
const log = (...a) => console.info('[dxr-deovr]', ...a);

function harvestPage() {
  try { if (Array.isArray(self.$R)) harvestParams(self.$R, params); } catch { /* not there */ }
  try { if (window._$HY?.r) harvestParams(window._$HY.r, params); } catch { /* not there */ }
  for (const j of REC.json.splice(0)) harvestParams(j, params);
}
REC.onJson = (j) => harvestParams(j, params);

/** The video deovr.com is playing: decoded, the largest frame, preferring the last one played. */
function activeVideo() {
  const vids = REC.videos.map((r) => r.deref()).filter((v) => v && v.currentSrc && v.readyState >= 2 && v.videoWidth >= 640);
  const last = REC.lastPlayed?.deref();
  if (last && vids.includes(last) && !last.paused && last.videoWidth >= 1280) return last;
  // Playing first (a hover preview or a paused leftover loses to the movie), then the largest.
  vids.sort((a, b) => (a.paused - b.paused) || (b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight));
  return vids[0] || null;
}

/** Their renderer canvas: the one inside the player's renderer container. */
function playerCanvas() {
  const c = document.querySelector('[class*="_rendererContainer_"] > canvas');
  return c && c.isConnected && c.clientWidth > 100 ? c : null;
}

function decide(video) {
  harvestPage();
  const id = videoIdFromUrl(video.currentSrc);
  let hit = id ? params.get(id) : null;
  if (!hit && id) {
    const nodes = new Set([...(REC.scripts || []), ...document.querySelectorAll('script:not([src])')]);
    const texts = [...nodes].map((s) => s.textContent || '');
    for (const t of texts) {
      if (t.includes(`"${id}"`) && t.includes('projectionParams')) {
        hit = paramsFromScriptText(t, id);
        if (hit) {
          params.set(id, hit);
          break;
        }
      }
    }
  }
  const aspect = video.videoWidth / Math.max(1, video.videoHeight);
  const fromPage = hit ? planFromParams(hit.pp) : null;
  const title = hit?.title || document.title.replace(/\s*\|\s*DeoVR\s*$/i, '');
  return { id, plan: fromPage || planFromTitle(title, aspect) };
}

// ── one mounted window ─────────────────────────────────────────────────────────────────────────

let wall = null;
let mounted = null; // { video, canvas, plan, teardown() }
let userOff = false;

function overlayCanvas(their) {
  const host = their.parentElement;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const tile = document.createElement('canvas');
  tile.dataset.dxrDeovr = '';
  Object.assign(tile.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', display: 'block' });
  their.after(tile);
  return tile;
}

function badge(host, text) {
  const b = document.createElement('div');
  b.dataset.dxrDeovrBadge = '';
  Object.assign(b.style, {
    position: 'absolute', left: '12px', top: '12px', zIndex: 5, pointerEvents: 'none', font: '600 12px/1.2 system-ui, sans-serif',
    color: '#fff', background: 'rgba(20,20,28,.72)', padding: '6px 9px', borderRadius: '8px', transition: 'opacity .6s', opacity: '1',
  });
  b.textContent = text;
  host.appendChild(b);
  setTimeout(() => (b.style.opacity = '0'), 4000);
  return b;
}

/** Drag to look and wheel to zoom, from the player's area (their HTML controls sit on top of
 *  our tile, so the tile itself never sees the pointer). Controls keep their own clicks. */
function attachLook(area, projector) {
  let drag = null;
  const isControl = (t) => t instanceof Element && !!t.closest('button, a, input, [role="slider"], [class*="_controlsContainer_"], [class*="_bottomContainer_"]');
  const down = (e) => {
    if (e.button !== 0 || isControl(e.target)) return;
    drag = { x: e.clientX, y: e.clientY };
  };
  const move = (e) => {
    if (!drag) return;
    const v = projector.getView();
    const k = (v.effectiveFovDeg || v.requestedFovDeg || 90) / Math.max(1, area.clientWidth);
    projector.setView({ yawDeg: v.yawDeg - (e.clientX - drag.x) * k, pitchDeg: v.pitchDeg + (e.clientY - drag.y) * k });
    drag.x = e.clientX;
    drag.y = e.clientY;
  };
  const up = () => (drag = null);
  const wheel = (e) => {
    if (isControl(e.target)) return;
    const v = projector.getView();
    const cur = v.fovDeg || v.requestedFovDeg || 90;
    projector.setView({ fovDeg: Math.min(150, Math.max(30, cur * Math.exp(e.deltaY * 0.001))) });
  };
  area.addEventListener('pointerdown', down, true);
  addEventListener('pointermove', move, true);
  addEventListener('pointerup', up, true);
  area.addEventListener('wheel', wheel, { capture: true, passive: true });
  return () => {
    area.removeEventListener('pointerdown', down, true);
    removeEventListener('pointermove', move, true);
    removeEventListener('pointerup', up, true);
    area.removeEventListener('wheel', wheel, true);
  };
}

/** A per-frame loop that keeps running while the tile exists (the projector eases on frames
 *  the video does not produce: drags, the comfort fit). */
function frameLoop(fn) {
  let id = 0;
  let stop = false;
  const tick = (now) => {
    if (stop) return;
    try { fn(now); } catch (e) { log('frame error', e); }
    id = requestAnimationFrame(tick);
  };
  id = requestAnimationFrame(tick);
  return () => { stop = true; cancelAnimationFrame(id); };
}

function mountStereo(video, their, plan) {
  const tile = overlayCanvas(their);
  const area = their.closest('[class*="_player_"]') || their.parentElement.parentElement;
  const parts = [() => tile.remove()];
  let source = video;
  let paint = null;
  let projector = null;
  if (plan.projection !== 'flat') {
    const metrics = () => {
      const rect = tile.getBoundingClientRect();
      const m = displayMetricsFrom(wall.displayInfo, rect, devicePixelRatio || 1);
      return { windowWidthM: m.canvasSizeM[0], viewerM: m.nominalViewerM, windowFrac: m.displaySizeM[0] > 0 ? m.canvasSizeM[0] / m.displaySizeM[0] : 1 };
    };
    projector = createVrProjector({
      upstream: () => video,
      tile,
      projection: plan.projection,
      fisheyeFovDeg: plan.fisheyeFovDeg || 180,
      layout: plan.layout,
      comfort: 'fit',
      metrics,
      onComfort: (c) => (state.comfort = c),
    });
    source = projector.el;
    paint = (now) => projector.paint(now);
    state.view = () => projector.getView();
    parts.push(() => (state.view = null));
    parts.push(attachLook(area, projector));
    const key = (e) => {
      if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) projector.recenter();
    };
    addEventListener('keydown', key, true);
    parts.push(() => removeEventListener('keydown', key, true));
  } else if (plan.layout === 'tb') {
    // Flat top/bottom: repack to the side-by-side pair addVideo weaves.
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    c.readyState = 0;
    source = c;
    paint = () => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return;
      if (c.width !== w * 2 || c.height !== h / 2) (c.width = w * 2), (c.height = h / 2);
      g.drawImage(video, 0, 0, w, h / 2, 0, 0, w, h / 2);
      g.drawImage(video, 0, h / 2, w, h / 2, w, 0, w, h / 2);
      c.readyState = 4;
      c.videoWidth = c.width;
      c.videoHeight = c.height;
    };
  }
  if (paint) parts.push(frameLoop(paint));
  const handle = wall.addVideo(tile, source, {});
  parts.push(() => handle.remove());
  handle.firstWoven?.then?.((r) => (state.woven = !!(r && r.woven !== false)), () => {});
  // Their canvas keeps drawing underneath; hide it so a partial weave never shows it through.
  their.style.visibility = 'hidden';
  parts.push(() => (their.style.visibility = ''));
  parts.push(() => b.remove());
  const b = badge(their.parentElement, `DisplayXR 3D · ${planLabel(plan)}${projector ? ' · drag to look, R to re-centre' : ''}`);
  return () => parts.reverse().forEach((f) => { try { f(); } catch { /* already gone */ } });
}

function mountLift(video, their, plan) {
  // 2D: convert their own rendered picture live. The runtime converts a <video dxr-lift> in
  // place; their canvas, captured, is that video's stream (their view, their zoom, as drawn).
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.autoplay = true;
  v.srcObject = their.captureStream(30);
  v.setAttribute('dxr-lift', 'auto');
  v.dataset.dxrDeovr = '';
  Object.assign(v.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: 'fill', pointerEvents: 'none', display: 'block' });
  const host = their.parentElement;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  their.after(v);
  v.play().catch(() => {});
  const b = badge(host, `DisplayXR 3D · converted from 2D (${planLabel(plan)})`);
  return () => {
    v.srcObject?.getTracks().forEach((t) => t.stop());
    v.remove();
    b.remove();
  };
}

function unmount() {
  if (!mounted) return;
  mounted.teardown();
  mounted = null;
  state.status = 'idle';
}

function tick() {
  if (userOff) return;
  const video = activeVideo();
  const their = playerCanvas();
  if (!video || !their) {
    if (mounted && (!mounted.canvas.isConnected || !REC.videos.some((r) => r.deref() === mounted.video))) unmount();
    if (!mounted) state.status = their ? 'waiting-for-video' : 'no-player';
    return;
  }
  if (mounted && mounted.video === video && mounted.canvas === their && mounted.src === video.currentSrc) return;
  const { id, plan } = decide(video);
  // A quality switch keeps the same video id and plan: keep the window, nothing to redo.
  if (mounted && mounted.canvas === their && mounted.id === id && mounted.video === video) {
    mounted.src = video.currentSrc;
    return;
  }
  unmount();
  state.videoId = id;
  state.plan = plan;
  if (!wall) {
    state.status = 'no-inline3d';
    return;
  }
  const stereo = plan.layout !== 'mono';
  try {
    const teardown = stereo ? mountStereo(video, their, plan) : mountLift(video, their, plan);
    mounted = { video, canvas: their, id, src: video.currentSrc, plan, teardown };
    state.status = stereo ? 'woven-stereo' : 'converted-2d';
    log(state.status, planLabel(plan), `(${plan.decidedBy})`, id ? `video ${id}` : '');
  } catch (e) {
    state.status = 'error';
    state.error = String(e && e.message || e);
    log('could not mount', e);
  }
}

addEventListener('keydown', (e) => {
  if (e.shiftKey && (e.key === 'D' || e.key === 'd') && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) {
    userOff = !userOff;
    if (userOff) unmount(), (state.status = 'off');
    log(userOff ? '3D off for this page' : '3D on');
  }
}, true);

(async () => {
  try {
    // A headless test stands in a recording wall here (there is no inline-3D session there).
    const w = window[Symbol.for('dxr.deovr.testWall')] || (await sharedInline3D());
    wall = w && w.supported !== false ? w : null;
  } catch (e) {
    wall = null;
    state.error = String(e && e.message || e);
  }
  if (!wall) log('no inline-3D session here (not the DisplayXR Browser?): planning only');
  tick();
  setInterval(tick, 500);
})();
