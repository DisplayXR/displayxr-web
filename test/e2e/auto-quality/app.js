import { createInline3D } from '@displayxr/inline3d';
import { addSplat } from '@displayxr/inline3d/splat/playcanvas';
const q = new URLSearchParams(location.search);
const $ = (i) => document.getElementById(i);
const num = (k, d) => (Number(q.get(k)) > 0 ? Number(q.get(k)) : d);
const mode = q.get('mode') || 'auto';
const method = q.get('method') || 'resize';
const scene = q.get('scene') || (mode === 'auto' || mode === 'lite' ? 'clean2' : 'original');
const level = q.has('level') ? Number(q.get('level')) : null;
const scroll = q.get('scroll');
if (scroll) {
  document.documentElement.classList.add('long');
  for (const p of document.querySelectorAll('.pad')) p.hidden = false;
}
const url = q.get('url') || (/^clean2?$/.test(scene) ? `./hero/${scene}/lod-meta.json` : 'https://fbocp00kywsybakc.public.blob.vercel-storage.com/media/browser-hero/streamed-v2/lod-meta.json');
addEventListener('error', (e) => ($('line').textContent = 'ERROR ' + e.message));
addEventListener('unhandledrejection', (e) => ($('line').textContent = 'ERROR ' + (e.reason?.message || e.reason)));
if (q.has('fresh')) for (const k of Object.keys(localStorage)) if (k.startsWith('dxr-auto-quality:')) localStorage.removeItem(k);

for (const [name, m, w, sc, tg = '60'] of [['Automatic', 'auto', method, 'clean2'], ['Automatic, balanced', 'auto', method, 'clean2', 'auto'], ['Automatic, all splats', 'scale', method, 'original'], ['Full quality', 'full', 'resize', 'original'], ['Lighter scene', 'lite', 'resize', 'clean2'], ['Step test A', 'step', 'resize', 'original'], ['Step test B', 'step', 'stretch', 'original']]) {
  const a = document.createElement('a');
  a.textContent = name;
  a.href = `?mode=${m}&method=${w}&scene=${sc}${scroll ? `&scroll=${scroll}` : ''}${m === 'auto' ? `&target=${tg}` : ''}${q.has('pace') ? `&pace=${q.get('pace')}` : ''}&fresh`;
  if (m === mode && (m !== 'auto' || tg === (q.get('target') || '60')) && (m !== 'step' || w === method)) a.className = 'on';
  $('bar').append(a);
}

const log = (window.__log = []);
let why = '';
const wall = await createInline3D({ lazy: false });
// displayxr.org/browser's own framing. The photo's ragged edges are hidden by #shade, as there: a zoom
// cannot push them out, because it scales the scene about the dock and they are far behind it.
const rest = () => Math.min(1.7, Math.max(1.25, 1.25 * ($('c').clientWidth / $('c').clientHeight / 1.82)));
const h = (window.h = addSplat(wall, $('c'), url, {
  rig: 'auto', orbit: true, idleSpin: 0, flipY: true, ipdFactor: 2,
  zoom: { min: rest(), max: 2.4, relax: true },
  perf: { lodUnderfillLimit: 3, ...(mode === 'auto' ? {} : { splatBudget: num('max', mode === 'lite' ? 1 : 1250000) }) },
  ...(mode === 'auto' || mode === 'scale'
    ? { autoQuality: { count: mode === 'auto', method, target: { 30: 30, 25: 25, auto: 'auto' }[q.get('target')] ?? 60, first: q.get('first') === 'splats' ? 'splats' : 'scale', pace: q.get('pace') !== '0', floor: num('floor', 0.5), maxSplats: num('max', 1250000), onChange(c) {
        why = c.reason;
        log.push({ t: Math.round(performance.now()) / 1000, ...c });
        console.log('AUTO-QUALITY ' + JSON.stringify(log.at(-1)));
      } } }
    : {}),
}));
await h.ready;
h.setPose({ zoom: rest() });
// A finger on the scene still scrolls the page, as on displayxr.org/browser.
$('c').style.touchAction = 'pan-y';
setTimeout(() => ($('c').style.touchAction = 'pan-y'), 1000);
addEventListener('resize', () => h.setPose({ zoom: rest() }));
if (level !== null && mode !== 'auto') {
  for (const g of h.engine.app.root.findComponents('gsplat')) g.lodRangeMin = g.lodRangeMax = level;
  h.viewer.setTileBudget(4000000);
}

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
let sn = 0, sms = 0, sFrom = 0, scrolledAt = -1e9; // frames while the page scrolls
addEventListener('scroll', () => (scrolledAt = performance.now()), { passive: true });
let n = 0, all = 0, began = 0, last = performance.now();
h.engine.app.on('frameend', () => {
  n++;
  const t = performance.now();
  if (t - scrolledAt < 150) {
    if (sFrom && t - sFrom < 1000) { sn++; sms += t - sFrom; }
    sFrom = t;
  } else sFrom = 0;
});
if (scroll === '1') {
  const down = $('c').getBoundingClientRect().bottom + scrollY; // the scene has just left the screen
  let to = down, from = 0, t0 = performance.now() + 5000;
  const move = (t) => {
    const u = (t - t0) / 2000;
    if (u >= 0) scrollTo(0, from + (to - from) * Math.min(1, u) ** 2 * (3 - 2 * Math.min(1, u)));
    if (u >= 1) { [from, to] = [to, from]; t0 = t + 3000; }
    requestAnimationFrame(move);
  };
  requestAnimationFrame(move);
}
document.addEventListener('visibilitychange', () => { n = 0; last = performance.now(); began = 0; all = 0; });
let lastScroll = null;
const l0 = (a) => a?.state ?? 'fixed';
setInterval(() => {
  const t = performance.now(), s = h.stats();
  const fps = (1000 * n) / (t - last);
  if (h.resident !== 0 && s.resident > 0) { all += n; began ||= last; }
  n = 0; last = t;
  const a = s.autoQuality;
  window.__line = { fps: +fps.toFixed(1), avg: began ? +((1000 * all) / (t - began)).toFixed(1) : null, scale: h.renderScale, count: s.resident, budget: s.budget, why, state: a?.state ?? 'fixed', buffer: `${$('c').width}x${$('c').height}`, drawn: [$('c').width, $('c').height].map((v) => Math.round(v * h.viewer._drawScale)).join('x'), woven: wall.supported, scrollFps: sn ? +((1000 * sn) / sms).toFixed(1) : null };
  sn = sms = 0;
  const said = { limit: 'AT THE LIMIT (lowest, still not smooth)' }[l0(a)] ?? l0(a);
  const l = window.__line;
  $('line').textContent = `${l.fps} fps, average ${l.avg ?? '-'}${scroll ? `, scrolling ${(lastScroll = l.scrollFps ?? lastScroll) ?? '-'}` : ''} | scale ${l.scale.toFixed(2)} | ${Math.round(l.count / 1000)}k splats | ${a?.target <= 30 ? `aiming for ${a.target}${h.viewer.paceMs > 0 ? ', paced' : ', not paced'}, ` : ''}${said}${why ? ', last change: ' + why : ''} | canvas ${l.buffer}${method === 'stretch' ? `, drawn at ${l.drawn}` : ''} | 3D ${wall.supported ? 'on' : 'off'}`;
}, 1000);
window.__ok = true;
