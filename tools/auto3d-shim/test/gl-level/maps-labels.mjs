// Live check of the globe part's zoom focus and raised labels on Google Maps (Globe view + 3D), stock
// headless Chrome, the DEV build and the fake inline-3d session (runtime model, half-IPD eyes). No sign-in.
//   1. a wheel zoom: per page frame, the focus the frame was sheared with vs the focus of its own camera
//      (window.__dxrGlobe.zlog), and the frames' cost;
//   2. the side-by-side store with the labels raised and, same camera, at the glass (__dxrGlobe.set({labels})):
//      written as <out>/<prefix>labels-on.png / labels-off.png (+ the two halves of each) for disparity.py-style
//      analysis (the pixels that differ between the two are the labels).
// Usage: node maps-labels.mjs [url] [--out dir] [--prefix p] [--dsf 2] [--eyex 0.038] [--pan dx,dy[;dx,dy...]] [--nozoom 1]
//   --dsf: device scale factor (a bigger drawing buffer, as on the panel); --eyex: half-IPD of the fake eyes (k ~ ±0.034 at
//   0.038); --pan: map drags after the zoom step (screen px; a drag up moves the view south), labels grabbed after each
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../../build.mjs';
import { launch, mapsGlobe3D, sleep, wheel, drag } from './live-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : argv[i + 1]; };
const url = argv.find((a) => /:\/\//.test(a)) || 'https://www.google.com/maps/@37.8009429,-122.4058,836a,35y,39.22t/data=!3m1!1e3?entry=ttu';
const out = opt('out', join(here, 'out')), prefix = opt('prefix', 'maps-'); mkdirSync(out, { recursive: true });
const DEV = build(join(here, '..', '..')).files['dist/auto3d-dev.js'];
const FAKE = readFileSync(join(here, '..', 'fake-xr.js'), 'utf8');
const pre = `window.__dxrAuto3DTestCfg = ${JSON.stringify({ rig: 'auto', guardFps: 0 })}; window.__fakeXROpts = ${JSON.stringify({ nominal: [0, 0.1, 0.6], eyeX: +opt('eyex', 0.032), pixelAspect: 2 })};`;
const { browser, page, log } = await launch({ inject: [pre, FAKE, DEV], dsf: +opt('dsf', 1) });
await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch((e) => console.log('goto', e.message));
await mapsGlobe3D(page);
await page.waitForFunction(() => { const s = window.__dxrAuto3D && window.__dxrAuto3D.state(); const r = s && s.renderers.find((x) => x.active && x.engine === 'WebGL globe'); return !!(r && r.stats.twoView > 60 && r.rampK === 1); }, { timeout: 60000, polling: 500 }).catch(() => console.log('not live'));
await sleep(3000);
const st = await page.evaluate(() => window.__dxrGlobe.states().filter((g) => g.recognised).map((g) => ({ C: g.C, stereo: g.stereo, lastF: g.lastF })));
console.log('state', JSON.stringify(st).slice(0, 600));

// 1. zoom
if (!opt('nozoom', '')) {
await page.evaluate(() => window.__dxrGlobe.zlog(true));
await wheel(page, -240, { n: 2, gapMs: 700 });
await sleep(1500);
await wheel(page, 240, { n: 2, gapMs: 700 });
await sleep(1500);
const z = await page.evaluate(() => window.__dxrGlobe.zlog(false));
const pf = (z || []).filter((x) => !x.replay);
const rows = pf.map((x) => ({ t: x.t, focusOfThisFrame: +x.C.toPrecision(5), focusUsed: x.used ? +x.used.toPrecision(5) : null, offPct: x.used ? +((x.used / x.C - 1) * 100).toFixed(2) : null, redrawn: !!x.fixed }));
console.table(rows.slice(0, 60));
console.log('raw', JSON.stringify((z || []).slice(0, 40).map((x) => [x.ps, x.replay ? 'R' : 'P', x.clip, x.screen, x.labels, x.cam ? 'cam' : '-', x.used ? +x.used.toFixed(0) : null, +x.C.toFixed(0)])));
const k = st[0] && st[0].stereo ? st[0].stereo.k[1] - st[0].stereo.k[0] : 0;
const bad = rows.filter((r) => r.offPct != null && Math.abs(r.offPct) > 1 && !r.redrawn);
console.log(`zoom: ${rows.length} page frames, ${rows.filter((r) => r.redrawn).length} re-drawn with their own focus, ${bad.length} off by > 1 % and not re-drawn; replays ${(z || []).filter((x) => x.replay && !x.fix).length}; k pair diff ${k.toFixed(4)} (1 % focus error = ${(k * 0.01 * 320).toFixed(2)} eye px at the centre)`);
writeFileSync(join(out, `${prefix}zoom.json`), JSON.stringify({ rows, z }, null, 1));

}
// 2. labels on / off, same camera, the map idle (the grabs replay the last frame)
await sleep(2500);
const grab = async (name) => {
  const g = await page.evaluate(() => Promise.race([window.__dxrGlobe.grab(), new Promise((r) => setTimeout(() => r(null), 5000))]));
  if (!g) { console.log(name, 'no grab'); return; }
  writeFileSync(join(out, `${prefix}${name}.png`), Buffer.from(g.png.split(',')[1], 'base64'));
  console.log(name, JSON.stringify({ w: g.w, h: g.h, stereo: g.stereo }));
};
const pans = [[0, 0], ...String(opt('pan', '')).split(';').filter(Boolean).map((p) => p.split(',').map(Number))];
for (let i = 0; i < pans.length; i++) {
  if (i) { await drag(page, pans[i][0], pans[i][1], { steps: 20 }); await sleep(6000); }
  const tag = i ? `v${i}-` : '';
  await page.evaluate(() => window.__dxrGlobe.set({ labels: true })); await grab(tag + 'labels-on');
  await page.evaluate(() => window.__dxrGlobe.set({ labels: false })); await grab(tag + 'labels-off');
  await page.evaluate(() => window.__dxrGlobe.set({ labels: true }));
}
const f = await page.evaluate(() => { const g = window.__dxrGlobe.states().find((x) => x.recognised); return g && g.lastF; });
console.log('last frame', JSON.stringify(f));
console.log(log.filter((l) => /dxr-auto3d.*(label|globe)|PAGEERROR/.test(l)).slice(0, 12).join('\n'));
await browser.close();
