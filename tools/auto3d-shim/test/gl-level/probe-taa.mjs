// Live probe (dev build, fake session, NO input): the pair at rest on a viewer that accumulates (TAA / progressive
// refinement) — does a replayed frame mix one eye's history into the other? Saves the left- and right-eye crops of
// a region (default: the Sketchfab Porsche's antenna) after go-live, and a trace of one replay (which passes
// sample which textures, and whether those are twinned per eye). Usage: node probe-taa.mjs <url> [secs] [x,y,w,h]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from '../../build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const [url, secsArg, rectArg, tag] = process.argv.slice(2);
const secs = +secsArg || 120, rect = (rectArg || '440,140,140,260').split(',').map(Number), out = join(here, 'out');
mkdirSync(out, { recursive: true });
const WIN = process.platform === 'win32';
const CHROME = process.env.CHROME || (WIN ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome');
const DEV = build(join(here, '..', '..')).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, '..', 'fake-xr.js'), 'utf8');
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, defaultViewport: null,
  args: [`--use-angle=${WIN ? 'd3d11' : 'vulkan'}`, '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,800', '--hide-scrollbars', '--force-device-scale-factor=1', '--disable-features=OpenXR,WebXR', '--mute-audio', '--no-first-run', '--lang=en-US'] });
const UA = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
const page = await (await browser.createBrowserContext()).newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
await page.setUserAgent(UA);
await page.evaluateOnNewDocument(`window.__dxrAuto3DTestCfg = { rig: 'auto', coreGlass: true, guardFps: 0 }; window.__fakeXROpts = { nominal: [0, 0.1, 0.6], eyeX: 0.032, headM: [0.04, 0.1, 0.6] };`);
const T0 = Date.now();
page.on('console', (m) => { const t = m.text(); if (/dxr-auto3d/.test(t) && /object test|style:|scale set|open scene|page overlays|live on|surface read/.test(t)) console.log(((Date.now() - T0) / 1000).toFixed(1), t.slice(0, 220)); });
await page.evaluateOnNewDocument(FAKE);
await page.evaluateOnNewDocument(DEV);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try { await page.goto(url, { waitUntil: 'load', timeout: 60000 }); } catch (e) { console.log('goto:', e.message); }
const tEnd = Date.now() + secs * 1000;
let st = null;
while (Date.now() < tEnd) {
  st = await page.evaluate(() => { const r = window.__dxrAuto3D && window.__dxrAuto3D.state().renderers.find((x) => x.engine === 'WebGL'); return r && { active: r.active, k: r.rampK, v: r.verdict, tv: r.stats.twoView, rig: window.__dxrAuto3D.state().rigMode, open: r.openLatched, openWhy: r.openWhy, overlay: r.overlayTracked, glass: r.glass && [r.glass.d, r.glass.lo, r.glass.hi], surf: r.gl.surface && { ...r.gl.surface, list: undefined, unread: undefined }, rp: r.gl.replay }; }).catch(() => null);
  if (st && st.active && st.v && st.k === 1 && st.tv > 120) break;
  await sleep(1000);
}
await sleep(Number(process.env.SETTLE_MS || 2000));
const crops = await page.evaluate((R) => {
  const g = window.__dxrGlGrab('copy');
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => {
      const ew = im.width >> 1, outs = {};
      for (const [k, x0] of [['left', R[0]], ['right', R[0] + ew]]) {
        const c = document.createElement('canvas'); c.width = R[2] * 2; c.height = R[3] * 2;
        const x = c.getContext('2d'); x.imageSmoothingEnabled = false; x.drawImage(im, x0, R[1], R[2], R[3], 0, 0, R[2] * 2, R[3] * 2);
        outs[k] = c.toDataURL('image/png');
      }
      res(outs);
    };
    im.src = g.png;
  });
}, rect);
for (const k of ['left', 'right']) writeFileSync(join(out, `taa-${tag || 'x'}-${k}.png`), Buffer.from(crops[k].split(',')[1], 'base64'));
const trace = await page.evaluate(() => window.__dxrGlReplayTrace && window.__dxrGlReplayTrace());
writeFileSync(join(out, `taa-${tag || 'x'}-trace.json`), JSON.stringify(trace, null, 1));
console.log(JSON.stringify(st));
// the passes that sample a texture NOT twinned per eye while drawing into a twinned (chain) target or the screen
const sus = (trace || []).filter((d) => /\[object WebGLTexture\] fb=\d+\]/.test(d.s || '') && (d.chain || d.t === 'screen'));
console.log('draws', (trace || []).length, 'suspicious (chain/screen draw sampling an untwinned texture written by a framebuffer):', sus.length);
for (const d of sus.slice(0, 12)) console.log(JSON.stringify(d).slice(0, 400));
await browser.close();
