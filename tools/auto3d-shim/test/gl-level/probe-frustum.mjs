// The DISPLAY rig's per-eye frustum on the GL level (v0.9.2), swept over the viewer's head position, in stock headless
// Chrome with the dev build and the fake inline-3d session (fake-xr.js: the runtime model, display rig included).
// Never the DisplayXR Browser, never the runtime. NO input event is sent to the page.
//
// For each head position (display space, metres, relative to the canvas centre; the canvas fills a 345 x 194 mm panel)
// and each eye it records:
//   corners   the virtual display's four corners and its centre through the eye's final matrix (window.__dxrGlEyes):
//             the corners must land on the clip corners (+-1, +-1) and the centre on (0, 0), whatever the eye position
//   clipIn    the share of the read subject's surface points (the frozen set, state's gl surface) inside the eye's
//             depth clip (0 < w, |z| <= w): 1 = nothing cut by the near / far planes
//   imgIn     the share inside the image (|x|, |y| <= w)
//   (synthetic page) cov / green: subject pixels and inside-of-the-object pixels (back faces, drawn green by the page
//             with ?tight=1) in that eye's half of the store, and ref: the same eye on the same page with generous clip
//             planes (?tight=0), so cov / ref is the share of the silhouette actually drawn
//   lum       mean luminance of that eye's subject pixels (the post pass, ?post=1, must not black the frame out)
// and saves both halves at --save-at (default the owner's position, -0.08, 0.17, 0.715) as <out>/<prefix>L.png / R.png.
//
// Usage: node probe-frustum.mjs [--url <url>] [--page '<gl-object.html query>'] [--shim <dir>] [--out dir]
//          [--prefix name] [--quick] [--settle ms]
//   --page  a query for test/pages/gl-object.html served locally (default '?scene=one&tight=1&post=1&fov=12&dist=18')
//   --url   a live page instead (no reference run, no pixel classes: corners, clipIn, imgIn, PNGs)
//   --shim  build the dev bundle from another copy of tools/auto3d-shim
//   --before  the eye matrices before 2026-11-28 (T.glEyeFocal false, T.eyeDepth false): the A/B 'before'
// env: CHROME=<binary>
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { build } from '../../build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };
const out = opt('out', join(here, 'out')), prefix = opt('prefix', 'frustum-'), settle = +opt('settle', 900);
const shimDir = opt('shim', join(here, '..', '..'));
const BEFORE = !!opt('before', false), EXTRA = BEFORE ? ', glEyeFocal: false, eyeDepth: false' : '';
const LIVE = opt('url', null), PAGEQ = opt('page', '?scene=one&tight=1&post=1&fov=12&dist=18');
mkdirSync(out, { recursive: true });
const WIN = process.platform === 'win32';
const CHROME = process.env.CHROME || (WIN ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome');
const DEV = build(shimDir).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, '..', 'fake-xr.js'), 'utf8');
const PANEL = { displayWidthMeters: 0.345, displayHeightMeters: 0.194, displayPixelWidth: 1280, displayPixelHeight: 720 };
const XS = [-0.12, 0, 0.12], YS = [-0.1, 0, 0.1, 0.17, 0.25], ZS = [0.45, 0.6, 0.715, 0.9];
let POS = [];
if (opt('quick', false)) POS = [[0, 0.1, 0.6], [-0.08, 0.17, 0.715], [0.12, -0.1, 0.45], [-0.12, 0.25, 0.9]];
else for (const z of ZS) for (const y of YS) for (const x of XS) POS.push([x, y, z]);
const SAVE = String(opt('save-at', '-0.08,0.17,0.715')).split(',').map(Number);
if (!POS.some((p) => p.every((v, i) => Math.abs(v - SAVE[i]) < 1e-9))) POS.push(SAVE);

// static server for the synthetic page (the repo root)
const repo = join(here, '..', '..', '..', '..');
const srv = createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname), f = normalize(join(repo, p));
  try { if (!f.startsWith(normalize(repo)) || !statSync(f).isFile()) throw 0; res.writeHead(200, { 'content-type': extname(f) === '.html' ? 'text/html' : 'text/javascript', 'cache-control': 'no-store' }); res.end(readFileSync(f)); } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/tools/auto3d-shim/test/pages/gl-object.html`;

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, defaultViewport: null,
  args: [`--use-angle=${WIN ? 'd3d11' : 'vulkan'}`, '--enable-gpu', '--ignore-gpu-blocklist', '--window-size=1280,800', '--hide-scrollbars',
    '--force-device-scale-factor=1', '--disable-features=OpenXR,WebXR', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--lang=en-US'],
});
const UA = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(url, shim) {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await page.setUserAgent(UA);
  const log = [];
  page.on('console', (m) => { const t = m.text(); if (/dxr-auto3d/.test(t)) log.push(t.slice(0, 300)); });
  page.on('pageerror', (e) => log.push('pageerror ' + e.message));
  await page.evaluateOnNewDocument(`window.__dxrAuto3DTestCfg = { rig: 'auto', coreGlass: true, guardFps: 0${EXTRA} }; window.__fakeXROpts = { nominal: [0, 0.1, 0.6], reportNominal: true, eyeX: 0.032, headM: [0, 0.1, 0.6], panel: ${JSON.stringify(PANEL)}, canvasCentre: [0, 0] };`);
  await page.evaluateOnNewDocument(FAKE);
  if (shim) await page.evaluateOnNewDocument(DEV);
  try { await page.goto(url, { waitUntil: 'load', timeout: 60000 }); } catch (e) { log.push('goto: ' + e.message); }
  return { page, log };
}
async function glFrame(page) {
  for (const f of page.frames()) {
    try { if (await f.evaluate(() => !!(window.__dxrAuto3D && window.__dxrAuto3D.state().renderers.some((r) => r.engine === 'WebGL')))) return f; } catch (e) { /* gone */ }
  }
  return null;
}
const stateOf = (f) => f.evaluate(() => {
  const S = window.__dxrAuto3D.state(), r = S.renderers.find((x) => x.engine === 'WebGL');
  return r && { active: r.active, rampK: r.rampK, verdict: r.verdict, rigMode: S.rigMode, rig: r.rigNow, glass: r.glass && { d: r.glass.d, lo: r.glass.lo, hi: r.glass.hi }, conv: r.convergence, via: r.convergenceVia, stats: r.stats && { twoView: r.stats.twoView, stereo: r.stats.stereo, replays: r.stats.replays } };
});
async function waitDisplay(f, secs) {
  const tEnd = Date.now() + secs * 1000;
  let st = null;
  while (Date.now() < tEnd) { st = await stateOf(f).catch(() => null); if (st && st.active && st.verdict && st.verdict.done && st.rampK === 1 && st.stats.twoView > 60) break; await sleep(500); }
  return st;
}
// geometry: corners, subject points through the eye matrices (in the page)
const measureGeo = (f) => f.evaluate(() => {
  const G = window.__dxrGlEyes && window.__dxrGlEyes();
  if (!G) return null;
  const st = window.__dxrGlState(), S = st.sf, set = S && (S.frozen && S.frozen !== true ? S.frozen : S.set);
  const tf = (M, x, y, z) => [M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14], M[3] * x + M[7] * y + M[11] * z + M[15]];
  const piv = st.piv && st.piv.t ? st.piv.t : [0, 0, 0];
  return G.M.map((M) => {
    const r = G.rig, hh = r.vdh / 2, hw = hh * G.aspect, c = [];
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0]]) { const q = tf(M, piv[0] + sx * hw, piv[1] + sy * hh, piv[2] + r.z); c.push([q[0] / q[3], q[1] / q[3], sx, sy]); }
    let cErr = 0;
    for (let k = 0; k < 4; k++) cErr = Math.max(cErr, Math.abs(c[k][0] - c[k][2]), Math.abs(c[k][1] - c[k][3]));
    let n = 0, zin = 0, xyin = 0;
    for (const p of set ? set.parts : []) {
      const A = p.m, P = p.pts, s4 = p.stride || 3;
      for (let i = 0; i < p.k * s4; i += s4) {
        const w = tf(A, P[i], P[i + 1], P[i + 2]), q = tf(M, w[0], w[1], w[2]);
        n++;
        if (q[3] > 0 && Math.abs(q[2]) <= q[3]) zin++;
        if (q[3] > 0 && Math.abs(q[0]) <= q[3] && Math.abs(q[1]) <= q[3]) xyin++;
      }
    }
    return { cornerErr: +cErr.toFixed(4), centre: [+c[4][0].toFixed(4), +c[4][1].toFixed(4)], clipIn: n ? +(zin / n).toFixed(4) : null, imgIn: n ? +(xyin / n).toFixed(4) : null, pts: n };
  }).map((e, i) => ({ ...e, eye: G.E[i].slice(12, 15).map((x) => +x.toFixed(3)), planes: G.planes[i] && { n: +(G.planes[i].n || 0).toFixed(3), f: +(G.planes[i].f || 0).toFixed(3) } }));
});
// both halves of the store; per half: subject / green pixel counts and the subject's mean luminance
const grabHalves = (f) => f.evaluate(async () => {
  const g = window.__dxrGlGrab && window.__dxrGlGrab('copy');
  if (!g) return null;
  const im = new Image(); im.src = g.png; await im.decode();
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0);
  const w = im.width, h = im.height, ew = w >> 1, d = x.getImageData(0, 0, w, h).data, halves = [];
  for (let e = 0; e < 2; e++) {
    let cov = 0, green = 0, lum = 0, all = 0;
    for (let y = 0; y < h; y++) for (let i = 0; i < ew; i++) {
      const k = (y * w + i + e * ew) * 4, R = d[k], G = d[k + 1], B = d[k + 2];
      all += 0.3 * R + 0.59 * G + 0.11 * B;
      if (G - Math.max(R, B) > 60) green++;
      else if (R - Math.max(G, B) > 8) { cov++; lum += 0.3 * R + 0.59 * G + 0.11 * B; }
    }
    const hc = document.createElement('canvas'); hc.width = ew; hc.height = h; hc.getContext('2d').drawImage(c, e * ew, 0, ew, h, 0, 0, ew, h);
    halves.push({ cov, green, lum: cov ? +(lum / cov).toFixed(1) : 0, mean: +(all / (ew * h)).toFixed(1), png: hc.toDataURL('image/png') });
  }
  return { w, h, halves };
});
async function runSweep(url, tag) {
  const { page, log } = await open(url, true);
  let f = null;
  for (let i = 0; i < 40 && !f; i++) { f = await glFrame(page); if (!f) await sleep(500); }
  const st = f ? await waitDisplay(f, LIVE ? 60 : 30) : null;
  const rows = [];
  if (st && st.active) {
    for (const p of POS) {
      await page.evaluate((h) => { for (const fr of [window]) fr.__fakeXROpts.headM = h; }, p);
      for (const fr of page.frames()) { try { await fr.evaluate((h) => { if (window.__fakeXROpts) window.__fakeXROpts.headM = h; }, p); } catch (e) { /* cross-origin gone */ } }
      await sleep(settle);
      const geo = await measureGeo(f).catch((e) => ({ err: String(e) }));
      const px = await grabHalves(f).catch(() => null);
      const save = p.every((v, i) => Math.abs(v - SAVE[i]) < 1e-9);
      if (save && px) for (const [e, hlf] of px.halves.entries()) writeFileSync(join(out, `${prefix}${tag}${e ? 'R' : 'L'}.png`), Buffer.from(hlf.png.split(',')[1], 'base64'));
      rows.push({ pos: p, geo, px: px && px.halves.map(({ png, ...r }) => r) });
    }
  }
  const fin = f ? await stateOf(f).catch(() => null) : null;
  await page.close();
  return { tag, url, state: st, final: fin, rows, log: log.filter((l) => /object test|style:|scale set|glass:|error|pageerror/.test(l)).slice(0, 20) };
}
// the page's own frame (no shim), for the post pass's reference luminance
async function pageOwn(url) {
  const { page } = await open(url, false);
  await sleep(4000);
  const r = await page.evaluate(async () => {
    const cv = document.querySelector('canvas'); const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(cv, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data;
    let cov = 0, lum = 0; for (let k = 0; k < d.length; k += 4) { const R = d[k], G = d[k + 1], B = d[k + 2]; if (R - Math.max(G, B) > 8) { cov++; lum += 0.3 * R + 0.59 * G + 0.11 * B; } }
    return { cov, lum: cov ? +(lum / cov).toFixed(1) : 0 };
  });
  await page.close();
  return r;
}
const report = { panel: PANEL, positions: POS.length };
if (LIVE) report.main = await runSweep(LIVE, 'live');
else {
  report.main = await runSweep(base + PAGEQ, 'tight');
  report.ref = await runSweep(base + PAGEQ.replace('tight=1', 'tight=0'), 'ref');
  report.own = await pageOwn(base + PAGEQ);
}
writeFileSync(join(out, `${prefix}report.json`), JSON.stringify(report, null, 1));
// the table
const f3 = (x) => (x === null || x === undefined ? '-' : typeof x === 'number' ? x.toFixed(3) : String(x));
console.log(`state: ${JSON.stringify(report.main.state && { verdict: report.main.state.verdict, rig: report.main.state.rig, glass: report.main.state.glass })}`);
if (report.own) console.log(`page's own frame: subject px ${report.own.cov}, lum ${report.own.lum}`);
console.log('pos (x,y,z m)        | eye | cornerErr | centre          | clipIn | imgIn | cov/ref | green | lum   | planes n..f');
let worst = { corner: 0, clip: 1, cov: 1, green: 0 };
for (const [j, r] of report.main.rows.entries()) {
  const ref = report.ref && report.ref.rows[j];
  for (let e = 0; e < 2; e++) {
    const g = r.geo && r.geo[e], p = r.px && r.px[e], q = ref && ref.px && ref.px[e];
    const cr = p && q && q.cov ? p.cov / q.cov : null;
    if (g) { worst.corner = Math.max(worst.corner, g.cornerErr); if (g.clipIn !== null) worst.clip = Math.min(worst.clip, g.clipIn); }
    if (cr !== null) worst.cov = Math.min(worst.cov, cr);
    if (p) worst.green = Math.max(worst.green, p.green);
    console.log(`${r.pos.map((v) => v.toFixed(3).padStart(6)).join(',')} | ${e ? 'R' : 'L'}   | ${f3(g && g.cornerErr).padStart(9)} | ${g ? g.centre.map((v) => v.toFixed(3).padStart(6)).join(',') : '-'.padEnd(13)} | ${f3(g && g.clipIn)}  | ${f3(g && g.imgIn)} | ${f3(cr).padStart(7)} | ${String(p ? p.green : '-').padStart(5)} | ${f3(p && p.lum).padStart(5)} | ${g && g.planes ? g.planes.n + '..' + g.planes.f : '-'}`);
  }
}
console.log('WORST: ' + JSON.stringify(worst));
console.log(report.main.log.join('\n'));
await browser.close();
srv.close();
