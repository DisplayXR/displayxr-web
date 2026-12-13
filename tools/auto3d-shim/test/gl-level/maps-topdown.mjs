// Live check: Google Maps, Satellite + Globe view, tilted (the 3D button), then UNTILTED (the same button, top-down),
// the page idle. Grabs the side-by-side store in each state and reports the adapter's state; the disparity of the
// ground by screen band is measured by test/gl-level/band_disp.py on the written PNGs.
// Usage: node maps-topdown.mjs [url] [--out dir] [--prefix p] [--dsf 2] [--eyex 0.038] [--plain 1]
//   --plain 1: also report what the plain Satellite view (Globe view OFF) draws on the main thread.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../build.mjs';
import { launch, mapsGlobe3D, sleep, wheel, drag } from './live-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : argv[i + 1]; };
const url = argv.find((a) => /:\/\//.test(a)) || 'https://www.google.com/maps/@37.8009429,-122.4058,836a,35y,39.22t/data=!3m1!1e3?entry=ttu';
const out = opt('out', join(here, 'out')), prefix = opt('prefix', 'topdown-'); mkdirSync(out, { recursive: true });
const DEV = build(join(here, '..', '..')).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, '..', 'fake-xr.js'), 'utf8');
const pre = `window.__dxrAuto3DTestCfg = ${JSON.stringify({ rig: 'auto', guardFps: 0 })}; window.__fakeXROpts = ${JSON.stringify({ nominal: [0, 0.1, 0.6], eyeX: +opt('eyex', 0.038), pixelAspect: 2 })};`;
const { browser, page, log } = await launch({ inject: [pre, FAKE, DEV], dsf: +opt('dsf', 1) });
await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch((e) => console.log('goto', e.message));
const g3 = await mapsGlobe3D(page);
await page.waitForFunction(() => { const s = window.__dxrAuto3D && window.__dxrAuto3D.state(); const r = s && s.renderers.find((x) => x.active && x.engine === 'WebGL globe'); return !!(r && r.stats.twoView > 60 && r.rampK === 1); }, { timeout: 60000, polling: 500 }).catch(() => console.log('not live'));
await sleep(3000);
const state = () => page.evaluate(() => window.__dxrGlobe.states().filter((g) => g.recognised).map((g) => ({ C: g.C, stereo: g.stereo, surf: g.surf, fit: g.fit && { c: g.fit.c, near: g.fit.near, relief: g.fit.relief, n: g.fit.n }, lastF: g.lastF && { d: g.lastF.d, c: g.lastF.c, f: g.lastF.f, l: g.lastF.l, v: g.lastF.v, wq: g.lastF.wq } })));
const grab = async (name) => {
  const g = await page.evaluate(() => Promise.race([window.__dxrGlobe.grab(), new Promise((r) => setTimeout(() => r(null), 6000))]));
  if (!g) { console.log(name, 'no grab'); return; }
  writeFileSync(join(out, `${prefix}${name}.png`), Buffer.from(g.png.split(',')[1], 'base64'));
  console.log(name, JSON.stringify(await state()));
};
await grab('tilted');
// untilt: the same button
const b3 = g3.threeD;
if (b3) { await page.mouse.click(b3.x, b3.y); await sleep(7000); }
await grab('topdown');
await page.evaluate(() => window.__dxrGlobe.set({ labels: false })); await sleep(300); await grab('topdown-nolabels');
await page.evaluate(() => window.__dxrGlobe.set({ labels: true }));
// a large camera change while tilted, then idle
if (b3) { await page.mouse.click(b3.x, b3.y); await sleep(5000); }
await drag(page, -500, 200, { steps: 25 }); await sleep(1500);
await wheel(page, -240, { n: 3, gapMs: 600 }); await sleep(1500);
await drag(page, 300, 0, { steps: 20, ctrl: true }); await sleep(7000);
await grab('changed-idle');
if (opt('plain', '')) {
  // the plain Satellite view: Globe view off
  await page.evaluate(() => { const b = document.querySelector('button[jsaction*="spherical"]'); if (b) b.click(); });
  await sleep(1000);
  const lab = await page.evaluate(() => { const el = [...document.querySelectorAll('label')].find((e) => /^\s*Globe view\s*$/.test(e.textContent || '')); const btn = el && el.closest('button'); return btn ? btn.getAttribute('aria-checked') : 'n/a'; });
  console.log('globe view after toggle:', lab);
  await sleep(8000);
  const before = await page.evaluate(() => window.__dxrGlobe.states().map((g) => ({ canvas: g.canvas, recognised: g.recognised, frames: g.frames, pageCount: g.pageCount, lastDrawAgo: g.lastDrawAgo, lastF: g.lastF && { d: g.lastF.d, s: g.lastF.s, c: g.lastF.c, f: g.lastF.f, t: g.lastF.t } })));
  await drag(page, 200, 100, { steps: 15 }); await sleep(2000);
  const after = await page.evaluate(() => window.__dxrGlobe.states().map((g) => ({ canvas: g.canvas, recognised: g.recognised, frames: g.frames, pageCount: g.pageCount, lastDrawAgo: g.lastDrawAgo, lastF: g.lastF && { d: g.lastF.d, s: g.lastF.s, c: g.lastF.c, f: g.lastF.f, t: g.lastF.t } })));
  const canv = await page.evaluate(() => [...document.querySelectorAll('canvas')].map((c) => ({ cls: c.className, w: c.width, h: c.height, vis: c.getBoundingClientRect().width, ctx: !!(c.__dxrCtx) })));
  console.log('plain satellite, before a drag:', JSON.stringify(before));
  console.log('plain satellite, after a drag:', JSON.stringify(after));
  console.log('canvases:', JSON.stringify(canv));
  await page.screenshot({ path: join(out, `${prefix}plain.png`) });
}
console.log(log.filter((l) => /PAGEERROR/.test(l)).slice(0, 5).join('\n'));
await browser.close();
