// Live check against deovr.com in headless Chrome (no DisplayXR: a recording wall stands in for
// the weave). Usage: node test/live.e2e.mjs [https://deovr.com/<shortLink>] [--chrome <exe>]
// Checks: the adapter finds the detached video and its projectionParams, mounts a tile between
// their canvas and their controls, the VR stage renders both eyes, a comfort fit is reported,
// and their pause button still pauses. Writes live-*.png next to this file (gitignored).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) || 'https://deovr.com/4ex5mo';
const ci = args.indexOf('--chrome');
const exe = ci >= 0 ? args[ci + 1] : 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const outDir = process.env.DXR_DEOVR_OUT || here;
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript' };

const browser = await puppeteer.launch({
  executablePath: exe,
  headless: 'new',
  userDataDir: path.join(process.env.TEMP || '/tmp', 'dxr-deovr-e2e-profile'),
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const proc = browser.process();
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fail++; };
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  page.on('console', (m) => { if (m.text().startsWith('[dxr-deovr]')) console.log('   page:', m.text()); });
  page.on('pageerror', (e) => console.log('   pageerror:', e.message));
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.hostname === 'deovr.com' && u.pathname.startsWith('/__dxr/')) {
      const f = path.join(root, u.pathname.slice('/__dxr/'.length));
      if (!f.startsWith(root) || !fs.existsSync(f)) return req.respond({ status: 404, body: '' });
      return req.respond({ status: 200, contentType: MIME[path.extname(f)] || 'text/plain', body: fs.readFileSync(f) });
    }
    req.continue();
  });
  await page.evaluateOnNewDocument(fs.readFileSync(path.join(root, 'hook.js'), 'utf8'));
  await page.evaluateOnNewDocument(() => {
    const calls = [];
    window[Symbol.for('dxr.deovr.testWall')] = {
      displayInfo: null,
      calls,
      addVideo(tile, source) {
        calls.push({ tile, source, removed: false });
        const c = calls[calls.length - 1];
        return { remove() { c.removed = true; }, firstWoven: Promise.resolve({ woven: true, confirmed: false, reason: 'hold-elapsed' }) };
      },
    };
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.addScriptTag({ url: '/__dxr/adapter.js', type: 'module' });
  await new Promise((r) => setTimeout(r, 6000));
  // Start playback the way a person does: a click on the picture.
  const canvas = await page.$('[class*="_rendererContainer_"] > canvas');
  check(!!canvas, 'their player canvas is there');
  const box = await canvas.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => window.__dxrDeovr && /woven|converted|error/.test(window.__dxrDeovr.status) && (() => { const v = window.__dxrDeovr.currentVideo && window.__dxrDeovr.currentVideo(); return v && !v.paused && v.currentTime > 1; })(), { timeout: 45000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 4000));
  const st = await page.evaluate(() => {
    const s = window.__dxrDeovr;
    const wall = window[Symbol.for('dxr.deovr.testWall')];
    const call = wall.calls.find((c) => !c.removed);
    const tile = document.querySelector('[data-dxr-deovr]');
    const their = document.querySelector('[class*="_rendererContainer_"] > canvas');
    let eyes = null;
    if (call && call.source instanceof HTMLCanvasElement) {
      const src = call.source;
      const c = document.createElement('canvas');
      c.width = 256; c.height = 64;
      const g = c.getContext('2d');
      g.drawImage(src, 0, 0, 256, 64);
      const d = g.getImageData(0, 0, 256, 64).data;
      const stats = (x0) => { let sum = 0, sq = 0, n = 0; for (let y = 0; y < 64; y++) for (let x = x0; x < x0 + 128; x++) { const i = (y * 256 + x) * 4; const l = (d[i] + d[i + 1] + d[i + 2]) / 3; sum += l; sq += l * l; n++; } const m = sum / n; return { mean: +m.toFixed(1), sd: +Math.sqrt(sq / n - m * m).toFixed(1) }; };
      eyes = { w: src.width, h: src.height, left: stats(0), right: stats(128) };
    }
    const order = tile && their ? [...tile.parentElement.children].indexOf(tile) - [...their.parentElement.children].indexOf(their) : null;
    return { status: s.status, plan: s.plan, videoId: s.videoId, error: s.error, comfort: s.comfort, view: s.view && s.view(),
      calls: wall.calls.length, sourceKind: call && call.source.constructor.name, eyes, tileAfterTheirs: order, theirHidden: their && their.style.visibility };
  });
  console.log(JSON.stringify(st, null, 1));
  check(st.status === 'woven-stereo' || st.status === 'converted-2d', `mounted (${st.status})`);
  check(!!st.plan && st.plan.decidedBy === 'deovr.com projectionParams', `plan from the page data (${st.plan && st.plan.decidedBy})`);
  check(st.tileAfterTheirs === 1, 'tile sits right after their canvas (under their controls)');
  if (st.status === 'woven-stereo' && st.plan.projection !== 'flat') {
    check(st.eyes && st.eyes.left.sd > 5 && st.eyes.right.sd > 5, 'the VR stage renders a picture in both eyes');
    check(!!st.comfort, 'a comfort fit was reported');
  }
  await page.screenshot({ path: path.join(outDir, 'live-mounted.png') });
  // Their pause control still works with our tile in place.
  const paused0 = await page.evaluate(() => { const v = window.__dxrDeovr.currentVideo && window.__dxrDeovr.currentVideo(); return v ? v.paused : null; });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 40);
  await new Promise((r) => setTimeout(r, 400));
  await page.mouse.click(box.x + 36, box.y + box.height - 32);
  await new Promise((r) => setTimeout(r, 800));
  const paused1 = await page.evaluate(() => { const v = window.__dxrDeovr.currentVideo && window.__dxrDeovr.currentVideo(); return v ? v.paused : null; });
  check(typeof paused0 === 'boolean' && paused1 === !paused0, `their play/pause button still drives the video (${paused0} -> ${paused1})`);
  // Drag to look moves our view.
  const before = await page.evaluate(() => window.__dxrDeovr.view && window.__dxrDeovr.view());
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 1500));
  const after = await page.evaluate(() => window.__dxrDeovr.view && window.__dxrDeovr.view());
  if (st.status === 'woven-stereo' && st.plan.projection !== 'flat') check(!!before && !!after && after.yawDeg !== before.yawDeg, `drag turns the view (yaw ${before && before.yawDeg?.toFixed?.(1)} -> ${after && after.yawDeg?.toFixed?.(1)})`);
} finally {
  proc.kill();
}
console.log(fail ? `${fail} check(s) failed` : 'all checks passed');
process.exit(fail ? 1 : 0);
