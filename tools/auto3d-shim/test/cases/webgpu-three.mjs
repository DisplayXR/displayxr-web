// three.js WebGPURenderer (v0.6.1, P-W1b): the common-Renderer driver in three-adapter.js, on the real
// renderer (three@0.180.0 build/three.webgpu.js), page pages/three-webgpu-orbit.html. Cases with
// `webgpu: true` are SKIPPED (loudly) when the browser has no WebGPU adapter; the forceWebGL fallback
// case needs none. Every page frame is read in its drawing task (window.__grabFrame): a WebGPU canvas
// reads back empty once presented.
//
// What is shown:
//   three-webgpu            default output path (ACES tone mapping, sRGB: frame-buffer target + output
//                           pass): converts like a-target, eye projection = the runtime's in WebGPU clip
//                           z with coordinateSystem WebGPU, the go-live cover read back; a render()
//                           before init() is neither counted nor converted.
//   three-webgpu-raw(-ctl)  the direct path (NoToneMapping, output = working colour space): with the
//                           eye-1 clear fix both eyes survive; without it (control) eye 1's clear wipes
//                           eye 0.
//   three-webgpu-fallback   forceWebGL: the same driver on the WebGL2 backend, a WebGL surface, GL clip.
//   three-webgpu-near(-ctl) a box at 1.5 x near visible in both eyes; clipped without the conversion.
//   three-webgpu-kill       Ctrl+Alt+3 off: the out-cover is the GPU read-back of the left eye.
//   three-webgpu-postfx     PostProcessing (TSL pass()), product mode: live (v0.8.2; before, flat with a reason).
//   three-webgpu-chain(-live)  pages/three-webgpu-postfx.html, a pass -> rtt -> blur node chain: converts, the
//                           chain run once per eye with eye-sized targets; idle frames replayed / every frame drawn.
//   three-webgpu-chain-ctl  control: no page-camera swap -> both halves the same picture.
//   three-webgpu-chain-size-ctl  control: no eye-sized answer -> store-sized chain targets.
//   three-webgpu-chain-temporal  a temporal node (AfterImageNode) in the chain: flat with the reason.
//   three-webgpu-topchain(-live|-compiled)  the page's own top-level chain (?top=1, target -> TSL quad): converts (v0.9.8),
//                           also with its materials built by compileAsync() before its first render().
//   three-webgpu-topchain-raw(-ctl)  the same on the direct path; control: no eye-1 clear fix -> eye 0 wiped.
//   three-webgpu-topchain-nohook  no node bindings to read (gpuNodeTex off): flat with the reason.
//   p-three-webgpu          product mode: the real WebGPURenderer page reports live.
import { toClip, near, magenta, RECORD_IN_COVER } from './webgpu.mjs';

const WEBGL_CS = 2000, WEBGPU_CS = 2001; // THREE.WebGLCoordinateSystem / WebGPUCoordinateSystem

// The fake's GL projection for eye 0 (as fake-xr.js builds it for this canvas).
const glProbe = `(() => {
  const L = window.__fakeXR.sessionObjs.at(-1);
  const f = L._frame(); const v = f.getViewerPose().views[0];
  return { glProj0: v._baseProj || Array.from(v.projectionMatrix), backend: window.__backend || null };
})()`;
// One pixel of an SBS frame: [r, g, b, a].
const px4 = (px, w, x, y) => { const i = (y * w + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };

export default function cases({ P, NEW, productShim }) {
  const settled = (minFrames = 90) => `(() => { const s = window.__dxrAuto3D && window.__dxrAuto3D.state(); const r = s && s.renderers.find((x) => x.active);
    return !!(r && r.stats.twoView > ${minFrames} && r.rampK === 1 && !r.ramping); })()`;
  // What every WebGPURenderer conversion asserts on top of the generic 'convert' checks.
  const gpuChecks = (backend, clearPath) => (r, t, h, R) => {
    const gpu = backend === 'webgpu';
    t(`WebGPURenderer driven on its ${backend} backend (surface ${gpu ? 'webgpu' : 'webgl'}), page backend agrees`,
      R.renderer === 'WebGPURenderer' && R.backend === backend && R.surface === (gpu ? 'webgpu' : 'webgl') && (!r.probe || r.probe.backend === backend),
      `renderer ${R.renderer}, backend ${R.backend}, surface ${R.surface}, page backend ${r.probe && r.probe.backend}`);
    t(`clear path '${clearPath}'`, R.clearPath === clearPath, `clearPath ${R.clearPath}`);
    t(`eye cameras carry the renderer's coordinateSystem (${gpu ? 'WebGPU' : 'WebGL'})`, R.coordinateSystem === (gpu ? WEBGPU_CS : WEBGL_CS) && R.eyeCoord0 === R.coordinateSystem,
      `renderer ${R.coordinateSystem}, eye 0 ${R.eyeCoord0}`);
    const P0 = R.eyeProj0, G = r.probe && r.probe.glProj0;
    const want = G ? (gpu ? toClip(G) : G) : null;
    t(gpu ? 'eye projection three draws with = the runtime\'s GL projection in WebGPU clip z (z row = (z + w) / 2), off-axis x / y kept (not re-derived)'
      : 'eye projection three draws with = the runtime\'s GL projection as is (WebGL2 backend)',
    P0 && want && P0.every((v, i) => near(v, want[i])),
    P0 ? `P[8] ${P0[8].toFixed(5)} (want ${want && want[8].toFixed(5)}), P[2,6,10,14] = ${[2, 6, 10, 14].map((i) => P0[i].toFixed(5)).join(', ')} (want ${want && [2, 6, 10, 14].map((i) => want[i].toFixed(5)).join(', ')})` : 'no eye projection');
    // The page's render() before init(): three warned and forwarded it; the shim did not act on it.
    t('a render() before init() passed through untouched (three\'s own warning, no shim error)', r.log.some((l) => /before the backend is initialized/.test(l)) && !r.log.some((l) => /pageerror/.test(l)),
      r.log.filter((l) => /initialized|pageerror/.test(l)).slice(0, 2).join(' | ') || 'no warning');
  };
  return [
    {
      id: 'three-webgpu', name: 'three.js WebGPURenderer (WebGPU backend, ACES + sRGB: frame-buffer target path): converts like a-target; go-live cover read back', webgpu: true,
      url: P + 'three-webgpu-orbit.html', shim: NEW, expect: 'convert', fovDeg: 40, ready: 'window.__frozen',
      probe: `(async () => ({ ...${glProbe}, inCover: await window.__inCoverStats() }))()`,
      before: (page) => page.evaluateOnNewDocument(RECORD_IN_COVER),
      alsoCheck(r, t, h, R) {
        gpuChecks('webgpu', 'fb')(r, t, h, R);
        const C = r.probe && r.probe.inCover;
        t('go-live cover: an <img> holding the mono frame (GPU read-back), one layer', !!C && C.decoded && C.std > 4 && r.fake.layers === 1,
          C ? `cover ${C.w}x${C.h}, luma mean ${C.mean.toFixed(1)} std ${C.std.toFixed(1)}; layers ${r.fake.layers}` : 'no go-live cover was inserted');
      },
    },
    {
      // v0.7.3: no revision ceiling. With the verified revision forced BELOW the one under test, the
      // real renderer still converts (every hook it uses is present) and says so once on the console.
      id: 'three-webgpu-newer', name: 'three.js WebGPURenderer newer than GPU_VERIFIED (forced): converts, with one "newer than the last verified" note', webgpu: true,
      url: P + 'three-webgpu-orbit.html', shim: NEW, cfg: { gpuVerified: 177 }, expect: 'convert', fovDeg: 40, ready: 'window.__frozen',
      alsoCheck(r, t) {
        const n = r.log.filter((l) => /newer than the last verified r177; converting/.test(l)).length;
        t('one "newer than the last verified r177" console note', n === 1, `${n} note(s)`);
        t('one layer', r.fake.layers === 1, `layers ${r.fake.layers}`);
      },
    },
    {
      // A build that drops three's module-level `register` event (tree-shaken side effects: lepoly.com,
      // r187 through Vite/Rolldown). No revision is ever known; the renderer's constructor announcement
      // still arrives (r178+ only), so it converts on the hooks alone, with one "not announced" note.
      id: 'three-webgpu-norev', name: 'three.js WebGPURenderer whose build never announces REVISION: converts on the hooks, with one "revision not announced" note', webgpu: true,
      url: P + 'three-webgpu-orbit.html?norev=1', shim: NEW, cfg: { gpuUnannounced: true }, expect: 'convert', fovDeg: 40, ready: 'window.__frozen', probe: glProbe,
      alsoCheck(r, t, h, R) {
        gpuChecks('webgpu', 'fb')(r, t, h, R);
        const n = r.log.filter((l) => /r\? \(revision not announced\).*converting/.test(l)).length;
        t('one "revision not announced; converting" console note', n === 1, `${n} note(s)`);
        t('one layer', r.fake.layers === 1, `layers ${r.fake.layers}`);
      },
    },
    {
      // The direct path: no frame-buffer target, the scene draws straight to the canvas, whose clear
      // (loadOp 'clear') ignores the scissor. The generic checks (halves differ, right = left shifted
      // 0.1 x eye) only pass when BOTH eyes survive; the corners check the clear colour in each half.
      id: 'three-webgpu-raw', name: 'three.js WebGPURenderer, NoToneMapping + linear output (direct path): both eyes survive the clears', webgpu: true,
      url: P + 'three-webgpu-orbit.html?raw=1', shim: NEW, expect: 'convert', fovDeg: 40, ready: 'window.__frozen', probe: glProbe,
      alsoCheck(r, t, h, R) {
        gpuChecks('webgpu', 'direct')(r, t, h, R);
        const { px, w } = r.pixels, ew = w / 2;
        const a = px4(px, w, 4, 4), b = px4(px, w, ew + 4, 4);
        // (0x2a3040 is an sRGB hex: three stores it linear, and this path outputs linear, unconverted.)
        t('the same opaque, non-black clear colour in the corner of BOTH halves', a[3] === 255 && b[3] === 255 && a.every((v, i) => Math.abs(v - b[i]) <= 1) && a[0] + a[1] + a[2] > 0,
          `left (${a.join(',')}), right (${b.join(',')})`);
      },
    },
    {
      id: 'three-webgpu-raw-ctl', name: 'control: the direct path WITHOUT the eye-1 clear fix: eye 1\'s clear wipes eye 0', webgpu: true,
      url: P + 'three-webgpu-orbit.html?raw=1&live=1', shim: NEW, cfg: { gpuClearFix: false },
      async run(page) {
        await page.waitForFunction(settled(60), { timeout: 60000, polling: 200 });
        const g = await page.evaluate(() => window.__grabFrame());
        const px = Buffer.from(g.b64, 'base64'), ew = g.w / 2;
        // Scene pixels per half: samples that differ from the clear colour (the top-left corner). Eye 1's
        // clear covers the whole store with it, so a wiped left eye is that colour only.
        const bg = [0, 1, 2, 3].map((k) => px[k]);
        let lc = 0, rc = 0;
        for (let y = 0; y < g.h; y += 4) for (let x = 0; x < g.w; x += 4) { const i = (y * g.w + x) * 4; if (bg.some((v, k) => Math.abs(px[i + k] - v) > 2)) { if (x < ew) lc++; else rc++; } }
        const st = await page.evaluate(() => window.__dxrAuto3D.state().renderers.find((x) => x.active));
        return { lc, rc, clearPath: st && st.clearPath };
      },
      check(r, t) {
        t('converted on the direct path', r.ok && r.clearPath === 'direct', r.error || `clearPath ${r.clearPath}`);
        t('left eye wiped (clear colour only), right eye drawn', r.ok && r.lc === 0 && r.rc > 1000, `scene samples (not the clear colour): left ${r.lc}, right ${r.rc}`);
      },
    },
    {
      // The page renders at pixel ratio 2 (a 2560x1440 mono store); the SBS store is 1280x720. three's
      // own reads of getDrawingBufferSize / getViewport / getPixelRatio (its frame-buffer target, the
      // output pass's screenUV) must see the real store while the page still sees its own.
      id: 'three-webgpu-pr2', name: 'three.js WebGPURenderer at setPixelRatio(2): three sizes its frame-buffer target and output pass from the REAL store', webgpu: true,
      url: P + 'three-webgpu-orbit.html?pr=2', shim: NEW, expect: 'convert', fovDeg: 40, ready: 'window.__frozen', probe: glProbe,
      alsoCheck(r, t, h, R) {
        gpuChecks('webgpu', 'fb')(r, t, h, R);
        t('the page sees its pixel-ratio-2 store (canvas.width 2560), the SBS store is 1280 wide', R.page.pr === 2 && R.page.canvasWidthSeenByPage === 2560 && R.real[0] === 1280, `page ${JSON.stringify(R.page)}, real ${R.real}`);
        t('no WebGPU validation error', !r.log.some((l) => /validation|GPUValidationError|Invalid/i.test(l)), r.log.filter((l) => /validation|Invalid/i.test(l)).slice(0, 2).join(' | ') || 'none');
      },
    },
    {
      id: 'three-webgpu-fallback', name: 'three.js WebGPURenderer with forceWebGL (WebGL2 backend): the same driver, GL surface, GL clip',
      url: P + 'three-webgpu-orbit.html?webgl=1', shim: NEW, expect: 'convert', fovDeg: 40, ready: 'window.__frozen', probe: glProbe,
      alsoCheck: gpuChecks('webgl2', 'fb'),
    },
    {
      // b-kill / pc-webgpu-kill for the WebGPURenderer: the out-cover is the read-back of the flat pair's
      // left eye (copyTextureToBuffer + mapAsync), right way up; the staged turn-off order holds.
      id: 'three-webgpu-kill', name: 'three.js WebGPURenderer, frozen: Ctrl+Alt+3 off (out-cover read back from the GPU), then on again', webgpu: true,
      url: P + 'three-webgpu-orbit.html', shim: NEW, expect: 'convert', fovDeg: 40, ready: 'window.__frozen', killAfter: true, commits: true,
      alsoCheck(r, t) {
        const S = r.after && r.after.state.renderers[0];
        t('out-cover pixels came from the GPU read-back (outCoverVia readback), no "could not read" warning', !!S && S.outCoverVia === 'readback' && !r.log.some((l) => /could not read the flat frame back/.test(l)),
          `outCoverVia ${S && S.outCoverVia}`);
      },
    },
    ...['', '-ctl'].map((k) => ({
      // A box at 1.5 x near (0.3 in front of a camera with near 0.2): GL clip z -0.33, outside WebGPU's
      // 0..1. Visible in both eyes only with the conversion (control: gpuDepthRange false).
      id: 'three-webgpu-near' + k,
      name: k ? 'control: three WebGPURenderer, the near box WITHOUT the depth-range conversion is clipped in both eyes' : 'three WebGPURenderer near plane: a box at 1.5 x near is visible in BOTH eyes',
      webgpu: true, url: P + 'three-webgpu-orbit.html?near=1&live=1', shim: NEW, cfg: k ? { gpuDepthRange: false } : {},
      async run(page) {
        await page.waitForFunction(settled(60), { timeout: 60000, polling: 200 });
        const g = await page.evaluate(() => window.__grabFrame());
        const st = await page.evaluate(() => window.__dxrAuto3D.state().renderers.find((x) => x.active));
        return { g: { w: g.w, h: g.h }, n: magenta(Buffer.from(g.b64, 'base64'), g.w, g.h), backend: st && st.backend, nearBox: !!(await page.evaluate(() => window.__nearBox)) };
      },
      check(r, t) {
        t('converted on the WebGPU backend, near box in the scene', r.ok && r.backend === 'webgpu' && r.nearBox, r.error || `backend ${r.backend}, nearBox ${r.nearBox}, frame ${r.g.w}x${r.g.h}`);
        const [L, Rr] = r.n || [0, 0];
        if (k) t('without the conversion the box is clipped: no magenta pixel in either eye', r.ok && L === 0 && Rr === 0, `magenta px: left ${L}, right ${Rr}`);
        else t('the box is visible in both eyes (> 200 magenta px each)', r.ok && L > 200 && Rr > 200, `magenta px: left ${L}, right ${Rr}`);
      },
    })),
    {
      // v0.8.2: three's PostProcessing / RenderPipeline is split per eye (renderGpuChain). Before, this
      // page reported flat ('WebGPU PostProcessing — not split yet') and converted nothing.
      id: 'three-webgpu-postfx', name: 'product mode: three.js WebGPURenderer + PostProcessing (TSL pass()) goes live, split per eye', webgpu: true,
      url: P + 'three-webgpu-orbit.html?postfx=1', shim: productShim({ decision: 'allow' }),
      async run(page) {
        await page.waitForFunction("(() => { const H = window.__dxrFakeHost; return !!(window.__frozen && H && H.reports.some((r) => r.status === 'live') && window.__fakeXR.frames > 60); })()", { timeout: 30000, polling: 100 });
        return { P: await page.evaluate(() => ({ reports: window.__dxrFakeHost.reports.map(({ status, engine, reason }) => ({ status, engine: engine || null, reason: reason || null })), layers: window.__fakeXR.layers.length })) };
      },
      check(r, t) {
        const R = (r.P && r.P.reports) || [];
        t('went live (engine three.js), one layer', r.ok && R.some((x) => x.status === 'live' && x.engine === 'three.js') && r.P.layers === 1, r.error || JSON.stringify(R));
        t('never flat', !R.some((x) => x.status === 'flat'), JSON.stringify(R));
      },
    },
    ...[['', 'render on demand after 60 frames: idle frames replay the chain per eye', ''], ['-live', 'the page draws every frame', '&live=1'], ['-fallback', 'forceWebGL (the WebGL2 backend)', '&webgl=1'], ['-pr2', 'setPixelRatio(2) (a mono store 2 x the CSS size)', '&pr=2']].map(([k, what, qs]) => ({
      // pages/three-webgpu-postfx.html: pass(scene, camera) -> rtt() -> a 4-tap blur -> the screen, a spot
      // light's perspective shadow camera nested inside the scene pass. The generic checks (halves differ,
      // right = left shifted 0.1 x eye, convergence from the target) pass only when each eye's chain drew
      // the scene with that eye's camera.
      id: 'three-webgpu-chain' + k, name: 'three.js WebGPURenderer + a PostProcessing node chain (pass -> rtt -> blur), ' + what + ': converts, the chain run once per eye', webgpu: k !== '-fallback',
      url: P + 'three-webgpu-postfx.html?x=1' + qs, shim: NEW, expect: 'convert', fovDeg: 40, ready: k ? 'true' : 'window.__frozen',
      probe: '(() => ({ ...' + glProbe + ', sizes: window.__chainSizes() }))()',
      alsoCheck(r, t, h, R) {
        const [ew, eh] = R.eye;
        t('the chain is split: gpuChain, the node frame found, the page camera swapped for the eye camera once per eye', R.gpuChain === true && R.nodeFrame === true && R.ppSubs && R.ppSubs[0] === 1 && R.ppSubs[1] === 1,
          'gpuChain ' + R.gpuChain + ', nodeFrame ' + R.nodeFrame + ', ppSubs ' + JSON.stringify(R.ppSubs) + ' (the spot light shadow camera, nested in the scene pass, is not swapped)');
        const S = r.probe && r.probe.sizes;
        t('the chain targets are EYE-sized (the PassNode and the RTT size themselves from the renderer, answered with the eye)', !!S && S.pass[0] === ew && S.pass[1] === eh && S.rtt[0] === ew && S.rtt[1] === eh && !!R.ppTarget && R.ppTarget[0] === ew,
          'eye ' + ew + 'x' + eh + '; pass ' + (S && S.pass.join('x')) + ', rtt ' + (S && S.rtt.join('x')) + ', swapped draw into ' + (R.ppTarget && R.ppTarget.join('x')));
        const gpu = k !== '-fallback', P0 = R.eyeProj0, G = r.probe && r.probe.glProj0, want = G ? (gpu ? toClip(G) : G) : null;
        t(gpu ? 'eye 0 drawn with the runtime projection in WebGPU clip z (off-axis kept)' : 'eye 0 drawn with the runtime GL projection as is (WebGL2 backend)', !!(P0 && want && P0.every((v, i) => near(v, want[i]))),
          P0 ? 'P[8] ' + P0[8].toFixed(5) + ' (want ' + (want && want[8].toFixed(5)) + ')' : 'no eye projection');
        t('no WebGPU validation error, no page error', !r.log.some((l) => /validation|GPUValidationError|Invalid|pageerror/i.test(l)), r.log.filter((l) => /validation|Invalid|pageerror/i.test(l)).slice(0, 2).join(' | ') || 'none');
        t('one layer', r.fake.layers === 1, 'layers ' + r.fake.layers);
      },
    })),
    {
      // Control: the chain still runs once per eye into each half, but the page camera is NOT swapped
      // (gpuChainSwap: false): both halves are the same mono picture. The swap is what makes the pair.
      id: 'three-webgpu-chain-ctl', name: 'control: the node chain run per eye WITHOUT swapping the page camera: both halves the same picture', webgpu: true,
      url: P + 'three-webgpu-postfx.html?live=1', shim: NEW, cfg: { gpuChainSwap: false },
      async run(page, h) {
        await page.waitForFunction(settled(60), { timeout: 60000, polling: 200 });
        const g = await page.evaluate(() => window.__grabFrame());
        const st = await page.evaluate(() => window.__dxrAuto3D.state().renderers.find((x) => x.active));
        const px = Buffer.from(g.b64, 'base64'), ew = g.w / 2;
        return { sh: h.bestShift(px, g.w, g.h, ew, Math.round(0.1 * ew)), subs: st && st.ppSubs, chain: st && st.gpuChain };
      },
      check(r, t) {
        t('converted on the chain path, no swap', r.ok && r.chain === true && !!r.subs && r.subs[0] === 0 && r.subs[1] === 0, r.error || 'gpuChain ' + r.chain + ', ppSubs ' + JSON.stringify(r.subs));
        t('the halves are the same picture (best shift 0, residual < 1)', r.ok && r.sh.s === 0 && r.sh.e < 1, r.sh ? 'best shift ' + r.sh.s + ' px (residual ' + r.sh.e.toFixed(2) + '), MAE at 0 ' + r.sh.zeroErr.toFixed(2) : '');
      },
    },
    {
      // Control: without the eye-sized answer (gpuChainEyeSize: false) the chain nodes size their targets
      // from the whole side-by-side store: still a correct pair (sampled 0..1 into the eye half), at
      // twice the pixels.
      id: 'three-webgpu-chain-size-ctl', name: 'control: the node chain WITHOUT the eye-sized answer: its targets take the whole side-by-side store', webgpu: true,
      url: P + 'three-webgpu-postfx.html?live=1', shim: NEW, cfg: { gpuChainEyeSize: false },
      async run(page) {
        await page.waitForFunction(settled(60), { timeout: 60000, polling: 200 });
        return page.evaluate(() => { const st = window.__dxrAuto3D.state().renderers.find((x) => x.active); return { sizes: window.__chainSizes(), real: st && st.real, eye: st && st.eye }; });
      },
      check(r, t) {
        const S = r.sizes;
        t('pass and rtt are store-sized (2 x the eye wide)', r.ok && !!S && S.pass[0] === r.real[0] && S.pass[1] === r.real[1] && S.rtt[0] === r.real[0], r.error || 'store ' + (r.real && r.real.join('x')) + ', eye ' + (r.eye && r.eye.join('x')) + '; pass ' + (S && S.pass.join('x')) + ', rtt ' + (S && S.rtt.join('x')));
      },
    },
    {
      // A node that carries a history from frame to frame (three's AfterImageNode / TRAANode & co.,
      // here a stand-in with that type): each eye would read the other eye's history. Flat with the reason.
      id: 'three-webgpu-chain-temporal', name: 'product mode: a node chain with a temporal node (AfterImageNode) reports flat with the reason, converts nothing', webgpu: true,
      url: P + 'three-webgpu-postfx.html?temporal=1', shim: productShim({ decision: 'allow' }),
      async run(page, h) {
        await page.waitForFunction('window.__frozen', { timeout: 30000, polling: 100 });
        await page.waitForFunction("(() => { const H = window.__dxrFakeHost; return !!(H && H.reports.some((r) => r.status === 'flat')); })()", { timeout: 10000, polling: 100 }).catch(() => {});
        await h.sleep(1500);
        return {
          P: await page.evaluate(() => {
            const H = window.__dxrFakeHost || null, c = document.querySelector('canvas');
            const W = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width').get.call(c);
            return { reports: H ? H.reports.map(({ status, engine, reason }) => ({ status, engine: engine || null, reason: reason || null })) : [], layers: window.__fakeXR.layers.length, canvasW: W, innerW: innerWidth };
          }),
        };
      },
      check(r, t) {
        const X = r.P || {}, R = X.reports || [], last = R[R.length - 1];
        t('last report is flat, engine three.js, reason names the AfterImageNode', r.ok && !!last && last.status === 'flat' && last.engine === 'three.js' && /AfterImageNode/.test(last.reason || ''), r.error || JSON.stringify(R));
        t('never live, no layer, the canvas keeps its mono store', !R.some((x) => x.status === 'live') && X.layers === 0 && X.canvasW === X.innerW, 'layers ' + X.layers + ', canvas.width ' + X.canvasW + ', innerWidth ' + X.innerW);
      },
    },
    ...[['', 'render on demand after 60 frames: idle frames replay the chain per eye', ''], ['-live', 'the page draws every frame', '&live=1'], ['-compiled', 'its materials built by compileAsync() before its first render()', '&compile=1'], ['-raw', 'NoToneMapping + linear output (the direct path: both eyes survive the screen quad\'s clears)', '&raw=1']].map(([k, what, qs]) => ({
      // v0.9.8: the page's OWN chain of top-level render() calls on a WebGPURenderer (tokyo-platform's
      // shape): the scene into a target, then a TSL quad to the screen whose texture node is made inside
      // an Fn body. It takes the WebGL chain path: the scene drawn per eye into the target and its twin,
      // the quad per eye with its texture node swapped to the twin for the right eye (hookNodeTextures).
      // The generic checks (right = left shifted 0.1 x eye) pass only when the right eye's quad samples
      // the right eye's scene. Through v0.9.7: flat with WHY_GPU_TOPCHAIN (still so in -topchain-nohook).
      id: 'three-webgpu-topchain' + k, name: 'three.js WebGPURenderer + the page\'s own top-level chain (target -> TSL quad, texture node made in an Fn), ' + what + ': converts, the quad per eye', webgpu: true,
      url: P + 'three-webgpu-postfx.html?top=1' + qs, shim: NEW, expect: 'convert', fovDeg: 40, ready: k === '-live' ? 'true' : 'window.__frozen',
      alsoCheck(r, t, h, R) {
        t('the page\'s own chain (not a RenderPipeline): topChain, the node texture hook in, one twin target', R.topChain === true && R.gpuChain !== true && R.nodeTexHook === true && R.twins === 1,
          'topChain ' + R.topChain + ', gpuChain ' + R.gpuChain + ', nodeTexHook ' + R.nodeTexHook + ', twins ' + R.twins);
        const cp = k === '-raw' ? 'direct' : 'fb';
        t('clear path \'' + cp + '\'', R.clearPath === cp, 'clearPath ' + R.clearPath);
        t('never flat with the top-level chain reason', !/top-level render\(\) calls/.test(R.flatReason || '') && !/top-level render\(\) calls/.test(r.hud || ''), 'flatReason "' + (R.flatReason || '') + '"');
        t('no WebGPU validation error, no page error', !r.log.some((l) => /validation|GPUValidationError|Invalid|pageerror/i.test(l)), r.log.filter((l) => /validation|Invalid|pageerror/i.test(l)).slice(0, 2).join(' | ') || 'none');
        t('one layer', r.fake.layers === 1, 'layers ' + r.fake.layers);
      },
    })),
    {
      // Control: the direct path WITHOUT the eye-1 clear fix (gpuClearFix: false). The screen quad of the
      // right eye clears the whole canvas first, so the left eye is wiped. renderPostScreen's eyeBegin is
      // what keeps it (v0.9.8; through v0.9.7 this chain never reached renderPostScreen on WebGPU).
      id: 'three-webgpu-topchain-raw-ctl', name: 'control: the page\'s own top-level chain on the direct path WITHOUT the eye-1 clear fix: eye 1\'s clear wipes eye 0', webgpu: true,
      url: P + 'three-webgpu-postfx.html?top=1&raw=1&live=1', shim: NEW, cfg: { gpuClearFix: false },
      async run(page) {
        await page.waitForFunction(settled(60), { timeout: 60000, polling: 200 });
        const g = await page.evaluate(() => window.__grabFrame());
        const px = Buffer.from(g.b64, 'base64'), ew = g.w / 2;
        const bg = [0, 1, 2, 3].map((k) => px[k]);
        let lc = 0, rc = 0;
        for (let y = 0; y < g.h; y += 4) for (let x = 0; x < g.w; x += 4) { const i = (y * g.w + x) * 4; if (bg.some((v, k) => Math.abs(px[i + k] - v) > 2)) { if (x < ew) lc++; else rc++; } }
        const st = await page.evaluate(() => window.__dxrAuto3D.state().renderers.find((x) => x.active));
        return { lc, rc, clearPath: st && st.clearPath, top: st && st.topChain };
      },
      check(r, t) {
        t('converted on the top-level chain, direct path', r.ok && r.top === true && r.clearPath === 'direct', r.error || 'topChain ' + r.top + ', clearPath ' + r.clearPath);
        t('left eye wiped (clear colour only), right eye drawn', r.ok && r.lc === 0 && r.rc > 1000, 'scene samples (not the clear colour): left ' + r.lc + ', right ' + r.rc);
      },
    },
    {
      // Without the node bindings (gpuNodeTex: false, as if three had no Nodes.getForRender to wrap) the
      // screen quad could never be found, and a live canvas would draw every frame flat. The chain stays
      // 2D instead, with the v0.9.7 reason, and converts nothing.
      id: 'three-webgpu-topchain-nohook', name: 'the page\'s own top-level chain on a renderer whose node bindings cannot be read: flat with the reason, converts nothing', webgpu: true,
      url: P + 'three-webgpu-postfx.html?top=1', shim: NEW, cfg: { gpuNodeTex: false }, expect: 'flat', ready: 'window.__frozen',
      check(r, t) {
        const S = r.state && r.state.renderers[0];
        t('no layer, nothing converted, no node texture hook', r.fake.layers === 0 && S && !S.active && S.nodeTexHook === false, 'layers ' + r.fake.layers + ', active ' + (S && S.active) + ', nodeTexHook ' + (S && S.nodeTexHook));
        t('flat with the top-level chain reason (state, HUD)', !!S && /top-level render\(\) calls/.test(S.flatReason || '') && /top-level render\(\) calls/.test(r.hud || ''), 'flatReason "' + (S && S.flatReason) + '", hud "' + r.hud + '"');
      },
    },
    {
      id: 'p-three-webgpu', name: 'product mode (fake host): a real three.js WebGPURenderer page goes live', webgpu: true,
      url: P + 'three-webgpu-orbit.html', shim: productShim({ decision: 'allow' }),
      async run(page) {
        await page.waitForFunction("(() => { const H = window.__dxrFakeHost; return !!(window.__frozen && H && H.reports.some((r) => r.status === 'live') && window.__fakeXR.frames > 60); })()", { timeout: 30000, polling: 100 });
        return { P: await page.evaluate(() => ({ reports: window.__dxrFakeHost.reports.map(({ status, engine, reason }) => ({ status, engine: engine || null, reason: reason || null })), layers: window.__fakeXR.layers.length })) };
      },
      check(r, t) {
        const R = (r.P && r.P.reports) || [];
        t('went live (engine three.js), one layer', r.ok && R.some((x) => x.status === 'live' && x.engine === 'three.js') && r.P.layers === 1, r.error || JSON.stringify(R));
        t('never flat', !R.some((x) => x.status === 'flat'), JSON.stringify(R));
      },
    },
  ];
}
