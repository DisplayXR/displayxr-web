// SPIKE: does a page call WebGL methods through references it cached before a late own-property wrapper
// was installed? No shim. A prototype-level counter is installed at document start (sees every call, whatever
// path); 8 s after load an own-property counting wrapper is put on each WebGL2 context for every method; then
// the page is dragged for a few seconds. Per method: prototype calls vs own-property calls during the drag.
// Usage: node probe-cache.mjs <url> [--iframe]
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = dirname(fileURLToPath(import.meta.url));
void here;
const argv = process.argv.slice(2);
const url = argv.find((a) => /:\/\//.test(a));
const WIN = process.platform === 'win32';
const CHROME = process.env.CHROME || (WIN ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome');
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, defaultViewport: null,
  args: [`--use-angle=${WIN ? 'd3d11' : 'vulkan'}`, '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,800', '--hide-scrollbars', '--disable-features=OpenXR,WebXR', '--mute-audio', '--no-first-run', '--lang=en-US'],
});
const UA = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
const page = await (await browser.createBrowserContext()).newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
await page.setUserAgent(UA);
await page.evaluateOnNewDocument(() => {
  const P = WebGL2RenderingContext.prototype, proto = {}, ctxs = [];
  window.__pc = { proto, ctxs, own: {}, on: false };
  for (const k of Object.getOwnPropertyNames(P)) {
    let v; try { v = P[k]; } catch (e) { continue; }
    if (typeof v !== 'function' || k === 'constructor') continue;
    P[k] = function () { if (window.__pc.on) proto[k] = (proto[k] || 0) + 1; return v.apply(this, arguments); };
  }
  const gc = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (t) { const c = gc.apply(this, arguments); if (c && t === 'webgl2' && !ctxs.includes(c)) ctxs.push(c); return c; };
  window.__pcLate = () => {
    for (const c of ctxs) for (const k of Object.getOwnPropertyNames(P)) {
      let v; try { v = P[k]; } catch (e) { continue; }
      if (typeof v !== 'function' || k === 'constructor') continue;
      Object.defineProperty(c, k, { configurable: true, writable: true, value: function () { if (window.__pc.on) window.__pc.own[k] = (window.__pc.own[k] || 0) + 1; return v.apply(this, arguments); } });
    }
    return ctxs.length;
  };
});
let target = url;
if (argv.includes('--iframe')) target = 'data:text/html;base64,' + Buffer.from(`<!doctype html><body style="margin:0"><iframe src="${url}" style="border:0;width:1280px;height:720px"></iframe></body>`).toString('base64');
try { await page.goto(target, { waitUntil: 'load', timeout: 60000 }); } catch (e) { console.log('goto:', e.message); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(10000);
let fr = null;
for (const f of page.frames()) { try { if (await f.evaluate(() => window.__pc && window.__pc.ctxs.length > 0)) { fr = f; break; } } catch (e) { /* */ } }
if (!fr) { console.log('no webgl2 context'); await browser.close(); process.exit(1); }
console.log('contexts wrapped late:', await fr.evaluate(() => window.__pcLate()));
await fr.evaluate(() => { window.__pc.on = true; });
await page.mouse.move(640, 360); await page.mouse.down();
for (let i = 0; i < 60; i++) { await page.mouse.move(640 + 150 * Math.sin(i / 8), 360 + 20 * Math.cos(i / 8)); await sleep(30); }
await page.mouse.up();
await sleep(500);
const r = await fr.evaluate(() => { window.__pc.on = false; return { proto: window.__pc.proto, own: window.__pc.own }; });
const rows = Object.keys(r.proto).map((k) => [k, r.proto[k], r.own[k] || 0]).sort((a, b) => b[1] - a[1]);
let miss = 0;
for (const [k, p, o] of rows) { if (p !== o) miss++; console.log(`${p !== o ? '!!' : '  '} ${k.padEnd(28)} proto ${p}  own ${o}`); }
console.log(miss ? `${miss} method(s) called past the late wrapper` : 'every call went through the late own-property wrapper');
await browser.close();
