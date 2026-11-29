#!/usr/bin/env node
// tools/vr-capture/capture.mjs — headless check of the player's VR projection on synthetic content
// at known depths. No DisplayXR session, no panel: headless Chrome with the auto-3D harness's fake
// inline-3d session (tools/auto3d-shim/test/fake-xr.js), its display info replaced by the Leia SR
// panel's (34.4 × 21.5 cm, 3840 × 2400 px, viewer 0.6 m) and a 300 % device scale, so the page's own
// metrics put the tile at ~57 % of the panel width.
//
//   node tools/vr-capture/capture.mjs            # OUT=_scratch/vr-capture (gitignored)
//
// 1. generates the test videos (generate.html: vr-scene.mjs rendered, recorded as VP9 WebM):
//      synthetic_vr180_180_LR.webm (VR180 side by side), synthetic_vr360_360_TB.webm (VR360 top/bottom)
// 2. opens samples/vr-video/?src=<each> on the fake session, waits for the woven signal and for the
//    comfort fit to settle, then reads the woven canvas (the side-by-side store the browser weaves)
//    back and checks BOTH halves: a picture in each, not identical, rows aligned, and the measured
//    disparity (an independent block match at 480 px per eye, ±1 row) against the budget — and
//    against the disparity predicted from the scene geometry and the fitted window;
// 3. drags the view and presses R (CDP input, the real mouse is never moved);
// 4. the same page without a session: the flat fallback.
// Needs puppeteer-core (`npm i --no-save puppeteer-core`) and Chrome (CHROME=…). Not part of npm test.

import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync, createReadStream, rmSync } from 'node:fs';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { SCENES, BASELINE_M, markerMaxTanDisparity } from './vr-scene.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = resolve(process.env.OUT || join(root, '_scratch', 'vr-capture'));
const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PANEL = { displayWidthMeters: 0.344, displayHeightMeters: 0.215, displayPixelWidth: 3840, displayPixelHeight: 2400, nominalViewerPosition: { x: 0, y: 0.1, z: 0.6, w: 1 } };
const DPR = 3;
const FILES = { vr180: 'synthetic_vr180_180_LR.webm', vr360: 'synthetic_vr360_360_TB.webm' };
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── a static server with Range (video seeks) ────────────────────────────────────────────────────
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.webm': 'video/webm', '.mp4': 'video/mp4', '.png': 'image/png', '.css': 'text/css' };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = decodeURIComponent(url.pathname);
  const file = p.startsWith('/__out/') ? join(OUT, p.slice(7)) : join(root, p.endsWith('/') ? p + 'index.html' : p);
  if (!file.startsWith(root) && !file.startsWith(OUT)) return res.writeHead(403).end();
  if (!existsSync(file) || statSync(file).isDirectory()) return res.writeHead(404).end();
  const size = statSync(file).size;
  if (!size) return res.writeHead(204).end();
  const type = TYPES[extname(file)] || 'application/octet-stream';
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const a = m[1] ? +m[1] : 0;
    const b = m[2] ? +m[2] : size - 1;
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${b}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
    return createReadStream(file, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': size });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const profile = join(OUT, 'profile');
rmSync(profile, { recursive: true, force: true });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  userDataDir: profile,
  args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--window-size=1280,900', '--no-first-run', '--no-default-browser-check'],
});
const report = { panel: PANEL, budget: { frontPct: 0.14, behindPct: 0.42 }, scenes: {} };

try {
  // ── 1. content ──────────────────────────────────────────────────────────────────────────────
  for (const [name, file] of Object.entries(FILES)) {
    if (existsSync(join(OUT, file)) && !process.env.REGEN) continue;
    const page = await browser.newPage();
    await page.goto(`${BASE}/tools/vr-capture/generate.html`);
    await page.waitForFunction(() => window.__ready);
    let r = null;
    // MediaRecorder sometimes delivers nothing on its first start in headless Chrome: retry.
    for (let i = 0; i < 3 && !(r && r.webm.length > 1000); i++) r = await page.evaluate((n) => window.__generate(n, 1024, 4), name);
    if (!(r.webm.length > 1000)) throw new Error(`no video recorded for ${name}`);
    writeFileSync(join(OUT, file), Buffer.from(r.webm, 'base64'));
    writeFileSync(join(OUT, file.replace('.webm', '.png')), Buffer.from(r.png.split(',')[1], 'base64'));
    console.log(`generated ${file}: ${r.width}x${r.height} ${r.layout} ${r.mime}`);
    await page.close();
  }

  const FAKE = readFileSync(join(root, 'tools', 'auto3d-shim', 'test', 'fake-xr.js'), 'utf8');
  async function openSample(file, { session = true } = {}) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: DPR });
    const logs = [];
    page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
    if (session) {
      // Identity eye poses, no skew: the picture's depth is the projected source's own.
      await page.evaluateOnNewDocument('window.__fakeXROpts = { skew: 0 };');
      await page.evaluateOnNewDocument(FAKE);
      // The fake has no requestRenderingMode, so the SDK would treat it as a browser without the
      // display-mode API and never read the panel (wall.displayInfo stays null). Stub it.
      await page.evaluateOnNewDocument(`window.XRDisplayLayer.prototype.getDisplayInfo = function () { return Promise.resolve(${JSON.stringify({ fake: true, ...PANEL })}); };
        window.XRDisplayLayer.prototype.requestRenderingMode = function () { return Promise.resolve(); };`);
    }
    // A tile at ~57 % of the panel's width (768 CSS px wide page column, 728 px stage, ×3).
    await page.evaluateOnNewDocument(`document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '.wrap{max-width:none!important;width:768px}'; document.head.append(s); });`);
    await page.goto(`${BASE}/samples/vr-video/?src=${encodeURIComponent('/__out/' + file)}`);
    await page.waitForFunction(() => window.__player && window.__player.video.readyState >= 2, { timeout: 60000 });
    return { page, logs };
  }

  // Read the woven canvas back and measure it, in the page (same origin).
  const MEASURE = async (panelPx) => {
    const { blockDisparities, lumaFromRgba } = await import('/js/camera/disparity.js');
    const { disparityRange } = await import('/js/player/vr.js');
    const c = document.getElementById('tile');
    const W = c.width;
    const H = c.height;
    const full = c.getContext('2d').getImageData(0, 0, W, H).data;
    const half = W / 2;
    const stats = (x0) => {
      let s = 0, s2 = 0, n = 0;
      for (let y = 0; y < H; y += 4) for (let x = x0; x < x0 + half; x += 4) { const i = (y * W + x) * 4; const l = (full[i] + full[i + 1] + full[i + 2]) / 3; s += l; s2 += l * l; n++; }
      const mean = s / n;
      return { mean: +mean.toFixed(1), std: +Math.sqrt(s2 / n - mean * mean).toFixed(1) };
    };
    let diff = 0, nd = 0;
    for (let y = 0; y < H; y += 4) for (let x = 0; x < half; x += 4) { const i = (y * W + x) * 4; const j = (y * W + x + half) * 4; diff += Math.abs(full[i] - full[j]); nd++; }
    // Independent measurement: 480 px per eye, ±1 row (a row offset would show as dy ≠ 0).
    const E = 480;
    const h = Math.round((E * H) / half);
    const off = document.createElement('canvas');
    off.width = 2 * E;
    off.height = h;
    const o = off.getContext('2d');
    o.imageSmoothingQuality = 'high';
    o.drawImage(c, 0, 0, half, H, 0, 0, E, h);
    o.drawImage(c, half, 0, half, H, E, 0, E, h);
    const luma = lumaFromRgba(o.getImageData(0, 0, 2 * E, h).data, 2 * E * h);
    const blocks = blockDisparities(luma, 2 * E, h, { block: 16, step: 10, dyMax: 1, dMin: -Math.round(E * 0.1), dMax: Math.round(E * 0.2), roiX0: 0.05, roiX1: 0.95, roiY0: 0.05, roiY1: 0.95 });
    const range = disparityRange(blocks, E);
    const dpr = window.devicePixelRatio;
    const windowFrac = (c.getBoundingClientRect().width * dpr) / panelPx; // the harness's panel, not the page's reading
    const pct = (d) => +(d * windowFrac * 100).toFixed(3);
    const ds = blocks.map((b) => b.d).sort((a, b) => a - b);
    return {
      buffer: [W, H],
      left: stats(0),
      right: stats(half),
      meanAbsDiffLR: +(diff / nd).toFixed(1),
      blocks: blocks.length,
      rowsOff: blocks.filter((b) => b.dy !== 0).length,
      windowFrac: +windowFrac.toFixed(3),
      nearPct: range ? pct(range.near) : null,
      farPct: range ? pct(range.far) : null,
      maxPct: pct(ds[ds.length - 1] / E),
      minPct: pct(ds[0] / E),
      png: c.toDataURL('image/png'),
    };
  };

  async function settle(page, maxMs = 30000) {
    let last = null;
    let stableFor = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      await sleep(500);
      const s = await page.evaluate(() => window.__player.vr.state());
      if (s.comfort && s.comfort.measured && last && Math.abs(s.effectiveFovDeg - last.effectiveFovDeg) < 0.3 && Math.abs(s.shiftFrac - last.shiftFrac) < 2e-5) stableFor += 500;
      else stableFor = 0;
      last = s;
      if (stableFor >= 2500) break;
    }
    return { state: last, ms: Date.now() - t0 };
  }

  // Predicted displayed disparity (% of the panel width) of the nearest marker (the exact maximum
  // over its face) and of the backdrop straight ahead, from the scene and the fitted window (yaw 0).
  function predict(name, state, windowFrac) {
    const hw = Math.tan(((state.effectiveFovDeg / 2) * Math.PI) / 180);
    const s2 = 2 * state.shiftFrac;
    const sc = SCENES[name];
    const pct = (d) => +((d + s2) * windowFrac * 100).toFixed(3);
    return { nearestMarkerPct: pct(markerMaxTanDisparity(sc, 0) / (2 * hw)), backdropCentrePct: pct(BASELINE_M / sc.backdropM / (2 * hw)) };
  }

  for (const [name, file] of Object.entries(FILES)) {
    const { page, logs } = await openSample(file);
    const woven = await page.evaluate(() => window.__player.firstWoven);
    const { state, ms } = await settle(page);
    const m = await page.evaluate(MEASURE, PANEL.displayPixelWidth);
    writeFileSync(join(OUT, `${name}-sbs.png`), Buffer.from(m.png.split(',')[1], 'base64'));
    delete m.png;
    const facts = await page.evaluate(() => [...document.querySelectorAll('#facts span')].map((s) => s.textContent));
    const pageMetrics = await page.evaluate(() => ({ displayInfo: window.__wall.displayInfo, comfortWindowFrac: window.__player.vr.state().comfort?.windowFrac }));
    // Input: drag 200 CSS px to the left (look right), wheel out, then R.
    const box = await (await page.$('#tile')).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2 + 30, { steps: 8 });
    await page.mouse.up();
    await sleep(300);
    const dragged = await page.evaluate(() => window.__player.vr.getView());
    const after = await settle(page, 15000);
    const mDrag = await page.evaluate(MEASURE, PANEL.displayPixelWidth);
    const factsDrag = await page.evaluate(() => [...document.querySelectorAll('#facts span')].map((s) => s.textContent));
    const stateDrag = after.state.comfort && { nearPct: +after.state.comfort.nearPct.toFixed(3), farPct: +after.state.comfort.farPct.toFixed(3), fits: after.state.comfort.fits };
    writeFileSync(join(OUT, `${name}-sbs-dragged.png`), Buffer.from(mDrag.png.split(',')[1], 'base64'));
    delete mDrag.png;
    await page.focus('#tile');
    await page.keyboard.press('r');
    await sleep(300);
    const recentred = await page.evaluate(() => window.__player.vr.getView());
    report.scenes[name] = {
      file,
      woven,
      settleMs: ms,
      state: { projection: state.projection, layout: state.layout, model: state.model, effectiveFovDeg: +state.effectiveFovDeg.toFixed(1), shiftFrac: +state.shiftFrac.toFixed(5), comfort: state.comfort && { nearPct: +state.comfort.nearPct.toFixed(3), farPct: +state.comfort.farPct.toFixed(3), fits: state.comfort.fits, blocks: state.comfort.blocks } },
      readback: m,
      predictedFromGeometry: predict(name, state, m.windowFrac),
      facts,
      pageMetrics,
      drag: { view: { yawDeg: +dragged.yawDeg.toFixed(1), pitchDeg: +dragged.pitchDeg.toFixed(1) }, effectiveFovDeg: +after.state.effectiveFovDeg.toFixed(1), comfort: stateDrag, facts: factsDrag, readback: mDrag },
      recentred: { yawDeg: recentred.yawDeg, pitchDeg: recentred.pitchDeg },
      errors: logs.filter((l) => /^(error|pageerror)/.test(l)),
    };
    await page.close();
  }

  // ── 4. no session: the flat fallback ─────────────────────────────────────────────────────────
  {
    const { page, logs } = await openSample(FILES.vr180, { session: false });
    await sleep(2500);
    const r = await page.evaluate(() => {
      const c = document.getElementById('tile');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let s = 0, s2 = 0, n = 0;
      for (let i = 0; i < d.length; i += 64) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; s += l; s2 += l * l; n++; }
      const mean = s / n;
      return { buffer: [c.width, c.height], std: +Math.sqrt(s2 / n - mean * mean).toFixed(1), facts: [...document.querySelectorAll('#facts span')].map((x) => x.textContent), woven: null };
    });
    r.woven = await page.evaluate(() => window.__player.firstWoven);
    report.flatFallback = { ...r, errors: logs.filter((l) => /^(error|pageerror)/.test(l)) };
    await page.screenshot({ path: join(OUT, 'flat-fallback.png') });
    await page.close();
  }
} finally {
  writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  browser.process()?.kill();
  server.close();
}
