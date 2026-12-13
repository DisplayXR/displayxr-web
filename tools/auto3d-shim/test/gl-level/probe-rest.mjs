// Live probe of the two "at rest" behaviours of the GL-level adapter on a viewer that renders on demand
// (a Sketchfab embed), in stock headless Chrome with the dev build and the fake inline-3d session (the runtime
// model, fake-xr.js). Never the DisplayXR Browser, never the runtime. NO input event is sent to the page.
//
//   1. the rig decision: the object verdict, the rig, the glass, and the surface read's diagnostics, on the
//      first load AND on a reload in the same browser context (the page cached: it loads fast and goes idle);
//   2. the pair at rest: the side-by-side store (the adapter's copy of the last frame) with the eyes off-centre,
//      then after the viewer's head moves (window.__fakeXROpts.headM) while the page is idle: the two halves
//      must differ (stereo) and the pair must change when the head moves.
//
// Usage: node probe-rest.mjs <url> [--secs 25] [--reloads 1] [--throttle N] [--out dir]
// env: CHROME=<binary>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from '../../build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const url = argv.find((a) => /:\/\//.test(a));
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
if (!url) { console.error('usage: node probe-rest.mjs <url>'); process.exit(2); }
const secs = +opt('secs', 25), reloads = +opt('reloads', 1), out = opt('out', join(here, 'out')), throttle = +opt('throttle', 1);
mkdirSync(out, { recursive: true });
const WIN = process.platform === 'win32';
const CHROME = process.env.CHROME || (WIN ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome');
const DEV = build(join(here, '..', '..')).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, '..', 'fake-xr.js'), 'utf8');
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, defaultViewport: null,
  args: [`--use-angle=${WIN ? 'd3d11' : 'vulkan'}`, '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,800', '--hide-scrollbars',
    '--force-device-scale-factor=1', '--disable-features=OpenXR,WebXR', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--lang=en-US'],
});
const UA = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
const page = await (await browser.createBrowserContext()).newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
await page.setUserAgent(UA);
// --throttle N: the CPU slowed N x (CDP), which stretches the viewer's intro and load
if (throttle > 1) { const cdp = await page.target().createCDPSession(); await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle }); }
const log = [];
page.on('console', (m) => { const t = m.text(); if (/dxr-auto3d/.test(t)) log.push(t.slice(0, 300)); });
// the eyes off-centre from the start: the head 4 cm right of the nominal viewer
await page.evaluateOnNewDocument(`window.__dxrAuto3DTestCfg = { rig: 'auto', coreGlass: true, guardFps: 0 }; window.__fakeXROpts = { nominal: [0, 0.1, 0.6], eyeX: 0.032, headM: [0.04, 0.1, 0.6] };`);
await page.evaluateOnNewDocument(FAKE);
await page.evaluateOnNewDocument(DEV);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const stateOf = () => page.evaluate(() => {
  const A = window.__dxrAuto3D; if (!A) return null;
  const S = A.state(), r = S.renderers.find((x) => x.engine === 'WebGL');
  return r && { active: r.active, why: r.why, flat: r.flatReason, verdict: r.verdict, rig: S.rigMode, glass: r.glass && { d: r.glass.d, lo: r.glass.lo, hi: r.glass.hi, note: r.glass.note }, rampK: r.rampK, src: r.convergenceSource, via: r.convergenceVia, conv: r.convergence, tgt: r.gl && r.gl.target, ow: r.gl && r.gl.ow, stats: r.stats, surface: r.gl && r.gl.surface && { ...r.gl.surface, list: undefined }, frames: r.gl && r.gl.frames, rigScale: r.rigScale };
});
// the copy (side by side), and how the two halves differ: mean |L - R| over the eye, and its signature
const grab = (tag) => page.evaluate(() => {
  const g = window.__dxrGlGrab && window.__dxrGlGrab('copy');
  return g;
}).then((g) => {
  if (!g) return null;
  const file = join(out, `rest-${tag}.png`);
  writeFileSync(file, Buffer.from(g.png.split(',')[1], 'base64'));
  return { file, w: g.w, h: g.h, png: g.png };
});
const halves = (png) => page.evaluate((src) => new Promise((res) => {
  const im = new Image();
  im.onload = () => {
    const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, im.width, im.height).data, w = im.width, h = im.height, ew = w >> 1;
    let s = 0, n = 0;
    for (let y = 0; y < h; y += 2) for (let i = 0; i < ew; i += 2) { const a = (y * w + i) * 4, b = (y * w + i + ew) * 4; s += Math.abs(d[a] - d[b]) + Math.abs(d[a + 1] - d[b + 1]) + Math.abs(d[a + 2] - d[b + 2]); n += 3; }
    const sig = []; for (let y = 0; y < h; y += Math.floor(h / 12)) for (let i = 0; i < w; i += Math.floor(w / 24)) sig.push(d[(y * w + i) * 4]);
    res({ lrDiff: +(s / n).toFixed(3), sig });
  };
  im.src = src;
}), png);
const sigDiff = (a, b) => { let s = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) s += Math.abs(a[i] - b[i]); return +(s / a.length).toFixed(3); };

const runs = [];
for (let pass = 0; pass <= reloads; pass++) {
  const t0 = Date.now();
  if (pass === 0) { try { await page.goto(url, { waitUntil: 'load', timeout: 60000 }); } catch (e) { console.log('goto:', e.message); } }
  else { await page.evaluate(() => { window.__fakeXROpts.headM = [0.04, 0.1, 0.6]; }).catch(() => {}); try { await page.reload({ waitUntil: 'load', timeout: 60000 }); } catch (e) { console.log('reload:', e.message); } }
  let st = null;
  const tEnd = Date.now() + secs * 1000;
  while (Date.now() < tEnd) { st = await stateOf().catch(() => null); if (st && st.active && st.verdict && st.rampK === 1 && st.stats.twoView > 120) break; await sleep(500); }
  const run = { pass, loadSecs: (Date.now() - t0) / 1000, state: st };
  if (st && st.active) {
    await sleep(1500);
    const a = await grab(`p${pass}-a`);
    const fa = (await stateOf()).frames;
    // the head moves 6 cm left, the page idle: the pair must follow
    await page.evaluate(() => { window.__fakeXROpts.headM = [-0.02, 0.1, 0.6]; });
    await sleep(1500);
    const b = await grab(`p${pass}-b`);
    const sb = await stateOf();
    const ha = a && await halves(a.png), hb = b && await halves(b.png);
    run.rest = { a: a && { file: a.file, w: a.w, h: a.h, lrDiff: ha.lrDiff }, b: b && { file: b.file, lrDiff: hb.lrDiff }, pairChanged: ha && hb ? sigDiff(ha.sig, hb.sig) : null, pageFramesDuringMove: sb.frames - fa, replays: sb.stats.replays, stats: sb.stats };
  }
  runs.push(run);
  console.log(JSON.stringify(run, (k, v) => (k === 'sig' || k === 'png' ? undefined : v), 1));
}
for (const r of runs) { const v = r.state && r.state.verdict; console.log(`load ${r.pass}${throttle > 1 ? ` (CPU /${throttle})` : ''}: ${v ? `object ${v.object}, R ${v.R && v.R.toFixed(3)}, d ${v.d && v.d.toFixed(2)} (from ${v.d0 && v.d0.toFixed(2)}), src ${v.src}, why: ${v.why}` : 'no verdict'}; rig ${r.state && r.state.rig}; glass ${r.state && r.state.glass ? r.state.glass.d.toFixed(3) : null}`); }
writeFileSync(join(out, 'rest-report.json'), JSON.stringify({ url, runs, log }, (k, v) => (k === 'sig' || k === 'png' ? undefined : v), 1));
console.log(log.filter((l) => /object test|style:|scale set|GL-level|replay/.test(l)).join('\n'));
await browser.close();
