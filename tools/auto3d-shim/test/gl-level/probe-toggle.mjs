// Live probe of the 2D <-> 3D switch (Ctrl+Alt+3, the dev hotkey: ctl.setEnabled, the path the browser's switch takes)
// on a live page in stock headless Chrome, dev build + fake inline-3d session with the runtime's display-rig model (a
// 345 x 194 mm panel the canvas fills, the views three frames behind the pushes). Never the DisplayXR Browser, never the
// runtime. Goes live on the display rig, zooms in with the wheel while in 3D, waits for the viewer to go idle, then
// records every presented frame of 3D -> 2D -> 3D (cases/rigtoggle.mjs's recorder) and prints the subject's size per
// phase (sqrt of its area in the eye, the subject = pixels off the corner's background colour).
//
// Usage: node probe-toggle.mjs <url> [--src <shim dir>] [--zoom N] [--idle ms]
//   --src  build the shim from another checkout of tools/auto3d-shim (a before / after comparison)
// env: CHROME=<binary>
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from '../../build.mjs';
import { rec } from '../cases/rigtoggle.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const url = argv.find((a) => /:\/\//.test(a));
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : argv[i + 1]; };
if (!url) { console.error('usage: node probe-toggle.mjs <url> [--src dir]'); process.exit(2); }
const WIN = process.platform === 'win32';
const CHROME = process.env.CHROME || (WIN ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome');
const DEV = build(resolve(opt('src', join(here, '..', '..')))).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, '..', 'fake-xr.js'), 'utf8');
const FAKEOPTS = { nominal: [0, 0.1, 0.6], reportNominal: true, eyeX: 0.032, headM: [0, 0.1, 0.6], rigLagFrames: 3,
  panel: { displayWidthMeters: 0.345, displayHeightMeters: 0.194, displayPixelWidth: 1280, displayPixelHeight: 720 }, canvasCentre: [0, 0] };

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, defaultViewport: null,
  args: [`--use-angle=${WIN ? 'd3d11' : 'vulkan'}`, '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,800', '--hide-scrollbars',
    '--force-device-scale-factor=1', '--disable-features=OpenXR,WebXR', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--lang=en-US'],
});
const UA = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
const page = await (await browser.createBrowserContext()).newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
await page.setUserAgent(UA);
const log = [];
page.on('console', (m) => { const t = m.text(); if (/dxr-auto3d/.test(t)) log.push(t.slice(0, 260)); });
await page.evaluateOnNewDocument(`window.__dxrAuto3DTestCfg = { rig: 'display', coreGlass: true, eyeScale: 1, guardFps: 0 }; window.__fakeXROpts = ${JSON.stringify(FAKEOPTS)};`);
await page.evaluateOnNewDocument(FAKE);
await page.evaluateOnNewDocument(DEV);
try { await page.goto(url, { waitUntil: 'load', timeout: 60000 }); } catch (e) { console.log('goto:', String(e.message).slice(0, 200)); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = () => page.evaluate(() => { const r = window.__dxrAuto3D && window.__dxrAuto3D.state().renderers.find((x) => x.engine === 'WebGL'); return r ? { active: r.active, k: r.rampK, two: r.stats.twoView, rig: r.rigNow && r.rigNow.type } : null; }).catch(() => null);
let s = null;
for (let i = 0; i < 90; i++) { s = await live(); if (s && s.active && s.k === 1 && s.two > 90) break; await sleep(500); }
if (!(s && s.active)) { console.log('not live', JSON.stringify(s)); console.log(log.join('\n')); await browser.close(); process.exit(1); }
// a zoom while in 3D, then rest until the viewer stops drawing
await page.mouse.move(640, 360);
for (let i = 0; i < +opt('zoom', 6); i++) { await page.mouse.wheel({ deltaY: -240 }); await sleep(60); }
await sleep(+opt('idle', 5000));
// what is on screen: the 3D pair's left eye before the switch, the flat page, then 0.4 s into the switch back (the wake
// paint / go-live cover) and after it (SHOTS=<dir>: PNGs, compared by eye; the size numbers below need a plain background)
const shots = process.env.SHOTS;
const snap = async (name) => { if (shots) { try { await page.screenshot({ path: join(shots, `toggle-${opt('tag', 'x')}-${name}.png`) }); } catch (e) { /* page gone */ } } };
await snap('3d');
const pr = page.evaluate(rec(7000, { tol: 40, flatMs: 1500, key: true }));
const phaseNow = () => page.evaluate(() => window.__togPhase).catch(() => null);
for (let i = 0; i < 200 && (await phaseNow()) !== 'flat'; i++) await sleep(50);
await sleep(700); await snap('flat');
for (let i = 0; i < 200 && (await phaseNow()) !== 'on'; i++) await sleep(25);
await sleep(400); await snap('back-0.4s');
await sleep(800); await snap('back-1.2s');
await sleep(2500); await snap('back-3.7s');
const res = await pr;
const F = res.frames;
const med = (a) => { const q = a.slice().sort((x, y) => x - y); return q.length ? q[q.length >> 1] : NaN; };
const size = (f) => f.eyes.reduce((a, e) => a + e.h, 0) / f.eyes.length;
const ok = (f) => f.eyes.every((e) => e.n > 50);
const ph = (p, pair) => F.filter((f) => f.phase === p && ok(f) && (pair === undefined || f.pair === pair));
const h3 = med(ph('steady3d', true).map(size)), hF = med(ph('flat', false).map(size)), hE = med(ph('steady3d-end', true).map(size));
const lo = Math.min(h3, hF), hi = Math.max(h3, hF);
const exc = (fr) => Math.max(0, ...fr.filter(ok).map((f) => Math.max(...f.eyes.map((e) => (e.h > hi ? e.h / hi - 1 : e.h < lo ? 1 - e.h / lo : 0)))));
const back = F.filter((f) => f.phase === 'on');
console.log(JSON.stringify({ url, src: opt('src', 'this checkout'), frames: F.length, h3, hF, hE, endVs3D: +(hE / h3 - 1).toFixed(4), offMaxExcursion: +exc(F.filter((f) => f.phase === 'off')).toFixed(4), onMaxExcursion: +exc(back).toFixed(4),
  d3: med(ph('steady3d', true).map((f) => f.disp)), dE: med(ph('steady3d-end', true).map((f) => f.disp)) }));
console.log('return, per frame [t, covered, pair, rampK, size per eye, disparity]:');
console.log(back.map((f) => `${f.t} ${f.covered ? 'C' : '-'} ${f.pair ? 'P' : 'M'} ${f.k == null ? '-' : f.k.toFixed(2)} ${f.eyes.map((e) => e.h.toFixed(3)).join('/')} ${f.disp.toFixed(4)}`).join('\n'));
console.log(log.filter((l) => /scale set|glass:|object test|live on|back to 2D|released|OFF|ON/.test(l)).join('\n'));
await browser.close();
