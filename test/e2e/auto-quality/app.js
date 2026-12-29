import { createInline3D } from '@displayxr/inline3d';
import { addSplat } from '@displayxr/inline3d/splat/playcanvas';
const q = new URLSearchParams(location.search);
const $ = (i) => document.getElementById(i);
const num = (k, d) => (Number(q.get(k)) > 0 ? Number(q.get(k)) : d);
const mode = q.get('mode') || 'auto';
const method = q.get('method') || 'resize';
const scene = q.get('scene') || (mode === 'auto' || mode === 'lite' ? 'clean' : 'original');
const url = q.get('url') || (scene === 'clean' ? './hero/clean/lod-meta.json' : 'https://fbocp00kywsybakc.public.blob.vercel-storage.com/media/browser-hero/streamed-v2/lod-meta.json');
addEventListener('error', (e) => ($('line').textContent = 'ERROR ' + e.message));
addEventListener('unhandledrejection', (e) => ($('line').textContent = 'ERROR ' + (e.reason?.message || e.reason)));
if (q.has('fresh')) for (const k of Object.keys(localStorage)) if (k.startsWith('dxr-auto-quality:')) localStorage.removeItem(k);

for (const [name, m, w, sc] of [['Automatic', 'auto', method, 'clean'], ['Automatic, all splats', 'scale', method, 'original'], ['Full quality', 'full', 'resize', 'original'], ['Lighter scene', 'lite', 'resize', 'clean'], ['Step test A', 'step', 'resize', 'original'], ['Step test B', 'step', 'stretch', 'original']]) {
  const a = document.createElement('a');
  a.textContent = name;
  a.href = `?mode=${m}&method=${w}&scene=${sc}${m === mode ? '' : '&fresh'}`;
  if (m === mode && (m !== 'step' || w === method)) a.className = 'on';
  $('bar').append(a);
}

const log = (window.__log = []);
let why = '';
const wall = await createInline3D({ lazy: false });
const h = (window.h = addSplat(wall, $('c'), url, {
  rig: 'auto', orbit: true, idleSpin: 0, flipY: true, ipdFactor: 2,
  zoom: { min: 1.25, max: 2.4, relax: true },
  perf: { lodUnderfillLimit: 3, ...(mode === 'auto' ? {} : { splatBudget: num('max', mode === 'lite' ? 1 : 1250000) }) },
  ...(mode === 'auto' || mode === 'scale'
    ? { autoQuality: { count: mode === 'auto', method, floor: num('floor', 0.5), maxSplats: num('max', 1250000), onChange(c) {
        why = c.reason;
        log.push({ t: Math.round(performance.now()) / 1000, ...c });
        console.log('AUTO-QUALITY ' + JSON.stringify(log.at(-1)));
      } } }
    : {}),
}));
await h.ready;
h.setPose({ zoom: 1.25 });

if (mode === 'step') {
  const from = num('from', 1), to = num('to', 0.5);
  let small = false;
  setInterval(() => {
    small = !small;
    const s = small ? to : from;
    if (method === 'stretch') h.viewer.setDrawScale(s / from) || (why = 'stretch not possible here');
    else h.setRenderScale(s);
    log.push({ t: Math.round(performance.now()) / 1000, scale: s });
  }, 1000 * num('every', 5));
}

// Frames the viewer really drew, counted at the engine.
let n = 0, all = 0, began = 0, last = performance.now();
h.engine.app.on('frameend', () => n++);
document.addEventListener('visibilitychange', () => { n = 0; last = performance.now(); began = 0; all = 0; });
setInterval(() => {
  const t = performance.now(), s = h.stats();
  const fps = (1000 * n) / (t - last);
  if (h.resident !== 0 && s.resident > 0) { all += n; began ||= last; }
  n = 0; last = t;
  const a = s.autoQuality;
  window.__line = { fps: +fps.toFixed(1), avg: began ? +((1000 * all) / (t - began)).toFixed(1) : null, scale: h.renderScale, count: s.resident, budget: s.budget, why, state: a?.state ?? 'fixed', buffer: `${$('c').width}x${$('c').height}`, drawn: [$('c').width, $('c').height].map((v) => Math.round(v * h.viewer._drawScale)).join('x'), woven: wall.supported };
  const l = window.__line;
  $('line').textContent = `${l.fps} fps, average ${l.avg ?? '-'} | scale ${l.scale.toFixed(2)} | ${Math.round(l.count / 1000)}k splats | ${l.state}${why ? ', last change: ' + why : ''} | canvas ${l.buffer}${method === 'stretch' ? `, drawn at ${l.drawn}` : ''} | 3D ${wall.supported ? 'on' : 'off'}`;
}, 1000);
window.__ok = true;
