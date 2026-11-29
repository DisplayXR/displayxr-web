// Live check: what Google Maps' plain Satellite view (Globe view OFF: a fresh profile's default) draws where a
// main-world shim can see it. Loads the Satellite URL, never turns Globe view on, drags and zooms, and reports the
// WebGL contexts the tap saw (draws, draws with a clip matrix, tile-origin relief) and the page's canvases.
// Usage: node maps-plain.mjs [url]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../build.mjs';
import { launch, sleep, drag, wheel } from './live-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const url = process.argv.slice(2).find((a) => /:\/\//.test(a)) || 'https://www.google.com/maps/@37.8009429,-122.4058,836m/data=!3m1!1e3?entry=ttu';
const DEV = build(join(here, '..', '..')).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, '..', 'fake-xr.js'), 'utf8');
const pre = `window.__dxrAuto3DTestCfg = ${JSON.stringify({ rig: 'auto', guardFps: 0 })}; window.__fakeXROpts = ${JSON.stringify({ nominal: [0, 0.1, 0.6], eyeX: 0.032, pixelAspect: 2 })};`;
// count every WebGL draw on the main thread, by context, under every other wrapper
const COUNT = `(() => { const n = (self.__drawsByCtx = new Map()); for (const P of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) for (const k of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) { const o = P[k]; if (!o) continue; P[k] = function () { n.set(this, (n.get(this) || 0) + 1); return o.apply(this, arguments); }; }
  const oc = OffscreenCanvas.prototype.getContext; self.__offscreen = 0; OffscreenCanvas.prototype.getContext = function (t) { if (/webgl/.test(t)) self.__offscreen++; return oc.apply(this, arguments); };
  const ot = HTMLCanvasElement.prototype.transferControlToOffscreen; self.__transferred = 0; if (ot) HTMLCanvasElement.prototype.transferControlToOffscreen = function () { self.__transferred++; return ot.apply(this, arguments); }; })();`;
const { browser, page, log } = await launch({ inject: [COUNT, pre, FAKE, DEV] });
await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch((e) => console.log('goto', e.message));
await sleep(12000);
const globeOn = await page.evaluate(() => { const el = [...document.querySelectorAll('label')].find((e) => /^\s*Globe view\s*$/.test(e.textContent || '')); const b = el && el.closest('button'); return b ? b.getAttribute('aria-checked') : 'toggle not found'; });
await drag(page, 200, 120, { steps: 15 }); await sleep(1500);
await wheel(page, -240, { n: 2, gapMs: 600 }); await sleep(3000);
const r = await page.evaluate(() => ({
  draws: [...self.__drawsByCtx.values()],
  offscreenWebGL: self.__offscreen, transferredToWorker: self.__transferred,
  canvases: [...document.querySelectorAll('canvas')].map((c) => ({ cls: String(c.className).slice(0, 30), w: c.width, h: c.height, shown: c.getBoundingClientRect().width > 0 })),
  globe: window.__dxrGlobe ? window.__dxrGlobe.states().map((g) => ({ canvas: g.canvas, recognised: g.recognised, q: g.qualifying, frames: g.frames, lastF: g.lastF, fit: g.fit && { relief: g.fit.relief, n: g.fit.n } })) : null,
  engines: window.__dxrAuto3D ? window.__dxrAuto3D.state().renderers.map((x) => x.engine) : null,
}));
console.log('globe view toggle (aria-checked):', globeOn);
console.log(JSON.stringify(r, null, 1).slice(0, 3000));
await page.screenshot({ path: join(here, 'out', 'maps-plain.png') });
await browser.close();
