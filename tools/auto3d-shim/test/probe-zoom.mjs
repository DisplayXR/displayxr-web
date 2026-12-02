// node probe-zoom.mjs <url> <cfgJSON> <outPrefix> [wheelSteps=0] [secs=22]: dev shim on a live page, headless; a shot at
// rest, then after wheel-zooming in at the centre; prints the glass each time.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from '../build.mjs';
const here = dirname(fileURLToPath(import.meta.url));
const [,, url, cfg, out, stepsA, secsA] = process.argv;
const steps = +stepsA || 0, secs = +secsA || 22;
const DEV = build(join(here, '..')).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, 'fake-xr.js'), 'utf8');
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--no-sandbox', '--window-size=1280,720', '--hide-scrollbars', '--force-device-scale-factor=1', '--disable-features=OpenXR,WebXR', '--mute-audio'] });
const page = await (await browser.createBrowserContext()).newPage(); page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 200))); page.on('console', (m) => { const t = m.text(); if (/dxr-auto3d] (not|object|style|stand)|rror/.test(t)) console.log(t.slice(0, 200)); });
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
await page.evaluateOnNewDocument(`window.__dxrAuto3DTestCfg = Object.assign({ rig: 'auto', coreGlass: true, guardFps: 0, hud: false }, ${cfg || '{}'}); window.__fakeXROpts = { nominal: [0, 0.1, 0.6], eyeX: 0.0315 };`);
await page.evaluateOnNewDocument(FAKE);
await page.evaluateOnNewDocument(DEV);
try { await page.goto(url, { waitUntil: 'load', timeout: 60000 }); } catch (e) { console.log('goto:', String(e.message).slice(0, 200)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = async (tag) => {
  for (const f of page.frames()) {
    try {
      const s = await f.evaluate(() => { const A = window.__dxrAuto3D; if (!A) return null; const S = A.state(); const r = S.renderers[0]; if (!r) return null;
        const g = r.glass || {}; return { rig: S.rigMode, conv: r.convergence, glass: g.d, lo: g.lo, hi: g.hi, rigNow: r.rigNow, verdict: r.verdict && r.verdict.why }; });
      if (s) console.log(tag, JSON.stringify(s));
    } catch (e) { /* frame gone */ }
  }
};
await sleep(secs * 1000);
await state('rest'); page.on('console', (m) => 0); console.log(await page.evaluate(() => document.title + ' | canvases ' + document.querySelectorAll('canvas').length));
await page.screenshot({ path: out + '_rest.png' });
if (steps) {
  await page.mouse.move(640, 380);
  for (let i = 0; i < Math.abs(steps); i++) { await page.mouse.wheel({ deltaY: steps > 0 ? -120 : 120 }); await sleep(120); }
  await sleep(2500);
  await state('zoom');
  await page.screenshot({ path: out + '_zoom.png' });
}
await browser.close();
