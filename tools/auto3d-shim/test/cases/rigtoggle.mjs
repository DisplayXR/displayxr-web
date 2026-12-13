// THE 2D <-> 3D SWITCH ON THE DISPLAY RIG, frame by frame (panel 2026-11-28, Sketchfab's Porsche on the display rig:
// "ctrl+alt+3 to switch to 2d works well but coming back the scene shows a bad transient with the car blown up in 2d").
//
// Each case settles a display-rig page in 3D, then goes 2D (the switch the browser's Ctrl+Alt+3 drives:
// __dxrAuto3D.set('enabled', false) is ctl.setEnabled, the chip's and the hotkey's path) and back, and records EVERY
// presented frame (a ResizeObserver tick after the frame's rAF callbacks, the fake's commit point): what is on screen
// (the cover if one is up, else the canvas, mono or the 2:1 pair), the subject's extent in each eye, the L/R
// disparity of its centre, and the shim's state that frame (rampK, the rig pushed, the morph, the eye scale).
//
// Acceptance, both directions: in every presented frame the subject's on-screen size (sqrt of its area in the eye) stays
// between the flat page's and the steady 3D pair's, +-2 % (on this branch the display rig's flat state is the portal seen
// from the nominal viewer, a few % off the page's own picture, so the two ends differ slightly): no blown-up frame, not
// even one. On the return every pair frame is composed from views of the rig pushed in that activation, the disparity
// grows from 0 without a step back, and the end state equals the steady 3D one (size within 1 %, disparity within 0.002).
//
// Found with these (panel report 2026-11-28, Sketchfab, an on-demand viewer the user had zoomed in 3D): tog-gl-od-moved
// failed by 35.8 % (the GL level started the switch back from the frame of the FIRST go-live, g.mono, flat) and its end
// state was off (an empty camera frame dropped the surface's pose since capture: the glass at the first capture's
// distance, the subject far behind it, disparity 0.078 of the eye width against 0.003).
// The fake runs the runtime's display-rig model (fake-xr.js displayViews) on a 345 x 194 mm panel the canvas fills,
// with rigLagFrames 3: a pushed rig reaches the located views three frames later, as on the panel.

export const rec = (ms, phases) => new Function(`return (async () => {
  const sleep = (t) => new Promise((r) => setTimeout(r, t));
  const S0 = () => window.__dxrAuto3D.state().renderers.find((x) => x.real) || null;
  for (let i = 0; i < 60; i++) { const R = S0(); if (R && R.active && R.rampK === 1 && !R.ramping) break; await sleep(200); }
  ${phases.pre || ''}
  const canvas = window.__fakeXRCanvas();
  const bgPx = ${phases.bg ? JSON.stringify(phases.bg) : 'null'};
  const frames = [];
  const g = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  // One presented frame: the cover if it is up, else the canvas. Per eye (the 2:1 store's halves, or the mono picture
  // as both), the subject = the pixels off the background colour; its bbox and the x of its centre of mass.
  const measure = () => {
    const cov = document.querySelector('[data-dxr-auto3d-cover]');
    const covered = !!(cov && cov.offsetWidth > 0 && cov.isConnected && getComputedStyle(cov).display !== 'none');
    const src = covered ? cov : canvas;
    const R0 = S0(), real = R0 && R0.real ? R0.real : [canvas.width, canvas.height];
    const sw = covered ? cov.naturalWidth || cov.width : real[0], sh = covered ? cov.naturalHeight || cov.height : real[1];
    if (!sw || !sh) return null;
    const pair = !covered && sw / sh > 1.5 * (canvas.clientWidth / canvas.clientHeight);
    const H = 360, W = Math.round((H * sw) / sh);
    g.canvas.width = W; g.canvas.height = H;
    try { g.drawImage(src, 0, 0, W, H); } catch (e) { return null; }
    const d = g.getImageData(0, 0, W, H).data;
    const bg = bgPx || [d[0], d[1], d[2]];
    const halves = pair ? [[0, W >> 1], [W >> 1, W]] : [[0, W]];
    const eyes = halves.map(([x0, x1]) => {
      let minX = 1e9, maxX = -1, minY = 1e9, maxY = -1, sx = 0, n = 0;
      for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++) {
        const k = (y * W + x) * 4;
         ${phases.mask === 'green' ? 'if (!(d[k + 1] - Math.max(d[k], d[k + 2]) > 60)) continue;' : phases.mask === 'red' ? 'if (!(d[k] - Math.max(d[k + 1], d[k + 2]) > 8)) continue;' : phases.mask === 'orange' ? 'if (!(d[k] > 140 && d[k] - d[k + 2] > 90 && d[k] - d[k + 1] > 40)) continue;' : 'if (Math.abs(d[k] - bg[0]) + Math.abs(d[k + 1] - bg[1]) + Math.abs(d[k + 2] - bg[2]) < ' + (phases.tol || 40) + ') continue;'}
        const xe = x - x0; if (xe < minX) minX = xe; if (xe > maxX) maxX = xe; if (y < minY) minY = y; if (y > maxY) maxY = y; sx += xe; n++;
      }
      const ew = x1 - x0;
      // h: the subject's SIZE, sqrt of its area as a fraction of the eye (a bbox reads one eye's perspective edge)
      return n ? { w: (maxX - minX + 1) / ew, bh: (maxY - minY + 1) / H, h: Math.sqrt(n / (ew * H)), cx: sx / n / ew, n } : { w: 0, h: 0, bh: 0, cx: 0, n: 0 };
    });
    const R = S0();
    const rig = window.__fakeXR.lastRig;
    return { t: Math.round(performance.now()), covered, pair, eyes, disp: pair ? eyes[1].cx - eyes[0].cx : 0,
      active: !!(R && R.active), k: R ? R.rampK : null, ramping: !!(R && R.ramping), releasing: !!(R && R.releasing), morph: !!(R && R.morphing),
      rigNow: R && R.rigNow ? { type: R.rigNow.type, k: R.rigNow.k, vdh: R.rigNow.vdh, vfov: R.rigNow.vfov, ipd: R.rigNow.ipd, z: R.rigNow.z, m2v: R.rigNow.m2v, diopters: R.rigNow.diopters } : null,
      pushed: rig ? { type: rig.type, ipd: rig.ipdFactor, vdh: rig.virtualDisplayHeight, vfov: rig.verticalFov, z: rig.position && rig.position.z, m2v: rig.metersToVirtual } : null,
      views: window.__fakeXR.viewRig || null, glass: R && R.glass ? +R.glass.d.toFixed(3) : null, conv: R ? +(+R.convergence).toFixed(3) : null, scale: R && R.rigScale ? JSON.stringify(R.rigScale).slice(0, 80) : null };
  };
  let on = true, phase = 'steady3d';
  const probe = document.createElement('div');
  Object.assign(probe.style, { position: 'fixed', left: '-10px', top: '0', width: '1px', height: '1px', pointerEvents: 'none' });
  const ro = new ResizeObserver(() => { window.__togPhase = phase; if (!on) return; const m = measure(); if (m) { m.phase = phase; frames.push(m); } });
  document.documentElement.appendChild(probe); ro.observe(probe);
  const tick = () => { if (!on) return; probe.style.width = probe.style.width === '1px' ? '2px' : '1px'; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  await sleep(600);
  phase = 'off'; ${phases.key ? "window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', ctrlKey: true, altKey: true, bubbles: true }));" : "window.__dxrAuto3D.set('enabled', false);"}
  for (let i = 0; i < 40; i++) { await sleep(150); const R = S0(); if (R && !R.active && !R.releasing && !document.querySelector('[data-dxr-auto3d-cover]')) break; }
  phase = 'flat'; ${phases.flatKick ? 'window.__kick(4);' : ''} await sleep(${phases.flatMs || 1200});
  phase = 'on'; window.__togOnAt = performance.now(); ${phases.key ? "window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', ctrlKey: true, altKey: true, bubbles: true }));" : "window.__dxrAuto3D.set('enabled', true);"}
  const t1 = performance.now();
  while (performance.now() - t1 < ${ms}) { await sleep(150); const R = S0(); if (R && R.active && R.rampK === 1 && !R.ramping && performance.now() - t1 > 2500) break; }
  phase = 'steady3d-end'; await sleep(600);
  on = false; ro.disconnect(); probe.remove();
  return { frames, onAt: window.__togOnAt };
})();`);

// The verdict on one direction's frames. ref: the steady size (eye height fraction) to hold within tol.
function judge(t, label, F, refH, tol) {
  const visible = F.filter((f) => f.eyes.every((e) => e.n > 50));
  const dev = visible.map((f) => Math.max(...f.eyes.map((e) => Math.abs(e.h / refH - 1))));
  const worst = dev.length ? Math.max(...dev) : NaN, at = dev.indexOf(worst);
  const w = visible[at];
  t(`${label}: the subject's on-screen height within ${(tol * 100).toFixed(0)} % of steady in every frame (${visible.length} frames)`, visible.length > 5 && worst <= tol,
    `max deviation ${(worst * 100).toFixed(1)} % at ${w ? JSON.stringify({ phase: w.phase, covered: w.covered, pair: w.pair, k: w.k, h: w.eyes.map((e) => +e.h.toFixed(3)), ref: +refH.toFixed(3), rigNow: w.rigNow, pushed: w.pushed }) : '-'}`);
  return worst;
}

export default function cases({ P, NEW }) {
  const FAKE = { nominal: [0, 0.1, 0.6], reportNominal: true, eyeX: 0.032, headM: [0, 0.1, 0.6], rigLagFrames: 3,
    panel: { displayWidthMeters: 0.345, displayHeightMeters: 0.194, displayPixelWidth: 1280, displayPixelHeight: 720 }, canvasCentre: [0, 0] };
  const mk = (id, name, url, x) => ({
    id, name, url: P + url, shim: NEW, expect: 'convert', fovDeg: x.fovDeg || 40, ready: x.ready || 'window.__ready || window.__frozen || true', minFrames: 60,
    cfg: { rig: 'display', coreGlass: true, eyeScale: 1, ...(x.cfg || {}) }, fake: { ...FAKE, ...(x.fake || {}) },
    probe: rec(6000, { bg: x.bg, tol: x.tol, mask: x.mask, flatMs: 1200, pre: x.pre, flatKick: x.flatKick }),
    check(r, t) {
      t('converted within 60 s', r.ok, `${r.ms} ms`);
      const F = (r.probe && r.probe.frames) || [];
      t('frames recorded', F.length > 60, String(F.length));
      if (F.length < 10) return;
      const steady3 = F.filter((f) => f.phase === 'steady3d' && f.pair), end3 = F.filter((f) => f.phase === 'steady3d-end' && f.pair), flat = F.filter((f) => f.phase === 'flat' && !f.pair);
      const med = (a) => { const s = a.slice().sort((p, q) => p - q); return s.length ? s[s.length >> 1] : NaN; };
      const h3 = med(steady3.map((f) => (f.eyes[0].h + f.eyes[1].h) / 2)), hE = med(end3.map((f) => (f.eyes[0].h + f.eyes[1].h) / 2)), hF = med(flat.map((f) => f.eyes[0].h));
      const d3 = med(steady3.map((f) => f.disp)), dE = med(end3.map((f) => f.disp));
      r.extra = { h3, hE, hF, d3, dE };
      t('the end state equals the steady 3D state (height within 1 %, disparity within 0.002)', Math.abs(hE / h3 - 1) < 0.01 && Math.abs(dE - d3) < 0.002, JSON.stringify({ h3, hE, d3, dE, hF }));
      const tol = x.tol2 || 0.02;
      // going 2D: steady 3D -> flat page; every frame within tol of the nearer of the two ends' sizes' span
      const off = F.filter((f) => f.phase === 'off');
      const lo = Math.min(h3, hF), hi = Math.max(h3, hF);
      const span = (fr, label) => {
        const vis = fr.filter((f) => f.eyes.every((e) => e.n > 50));
        const dv = vis.map((f) => Math.max(...f.eyes.map((e) => (e.h > hi ? e.h / hi - 1 : e.h < lo ? 1 - e.h / lo : 0))));
        const worst = dv.length ? Math.max(...dv) : NaN, w = vis[dv.indexOf(worst)];
        t(`${label}: the subject's height stays between the flat page's and the steady 3D's (+-${(tol * 100).toFixed(0)} %) in every frame (${vis.length})`, vis.length > 5 && worst <= tol,
          `flat ${hF.toFixed(3)}, 3D ${h3.toFixed(3)}; max excursion ${(worst * 100).toFixed(1)} % at ${w ? JSON.stringify({ t: w.t, phase: w.phase, covered: w.covered, pair: w.pair, k: w.k, morph: w.morph, h: w.eyes.map((e) => +e.h.toFixed(3)), rigNow: w.rigNow, pushed: w.pushed, views: w.views }) : '-'}`);
        return worst;
      };
      r.extra.offWorst = span(off, 'going 2D');
      const back = F.filter((f) => f.phase === 'on');
      r.extra.onWorst = span(back, 'coming back to 3D');
      // the disparity on the way back: from 0 (flat), grows to the steady one, never jumping back by more than noise
      const dp = back.filter((f) => f.pair && f.eyes.every((e) => e.n > 50)).map((f) => f.disp * Math.sign(d3 || 1));
      let drop = 0, mx = -1e9; for (const v of dp) { mx = Math.max(mx, v); drop = Math.max(drop, mx - v); }
      // no frame of the return is composed from views located with a rig pushed BEFORE the switch back (the fake's views lag
      // the pushes by rigLagFrames, per layer, as on the panel)
      const onAt = r.probe.onAt || 0;
      const stale = back.filter((f) => f.pair && f.views && !(f.views.at >= onAt)); // a frame with no located views is drawn flat from the page camera
      t('coming back: no pair frame composed from views of a rig pushed before the switch back', !stale.length, stale.length ? JSON.stringify(stale[0]) : `${back.filter((f) => f.pair).length} pair frames, all from this activation`);
      if (x.strict) {
        // STRICT (the subject is a card facing the camera, on the glass: the plane the page camera and the display rig frame
        // alike): through BOTH directions its size stays within 2 % of the steady 3D size on every frame shown
        for (const [label, fr] of [['going 2D', off], ['coming back to 3D', back]]) {
          const vis = fr.filter((f) => f.eyes.every((e) => e.n > 50));
          const dv = vis.map((f) => Math.max(...f.eyes.map((e) => Math.abs(e.h / h3 - 1))));
          const worst = dv.length ? Math.max(...dv) : NaN, w = vis[dv.indexOf(worst)];
          r.extra[label === 'going 2D' ? 'offStrict' : 'onStrict'] = worst;
          t(`STRICT ${label}: the card's size within 2 % of its steady 3D size on every frame (${vis.length})`, vis.length > 5 && worst <= 0.02,
            `max ${(worst * 100).toFixed(2)} % at ${w ? JSON.stringify({ t: w.t, phase: w.phase, covered: w.covered, pair: w.pair, k: w.k, h: w.eyes.map((e) => +e.h.toFixed(4)), h3: +h3.toFixed(4), pushed: w.pushed, views: w.views }) : '-'}`);
        }
      }
      if (x.spins) return; // a turntable: the subject's centre moves with the turn, its disparity is not monotonic
      t('coming back: the disparity rises from ~0 with no step back (< 0.002 of the eye width)', dp.length > 3 && Math.abs(dp[0]) < Math.abs(d3) * 0.35 + 0.002 && drop < 0.002, `${dp.length} pair frames, first ${dp[0] && dp[0].toFixed(4)}, steady ${d3.toFixed(4)}, largest step back ${drop.toFixed(4)}`);
      console.log(`    [${id}] flat h ${hF.toFixed(3)}  3D h ${h3.toFixed(3)}  end h ${hE.toFixed(3)}  off max ${(r.extra.offWorst * 100).toFixed(1)} %  on max ${(r.extra.onWorst * 100).toFixed(1)} %` + (x.strict ? `  STRICT off ${(r.extra.offStrict * 100).toFixed(2)} %  on ${(r.extra.onStrict * 100).toFixed(2)} %` : ''));
      if (process.env.TOGGLE_DUMP) console.log(JSON.stringify(F.filter((f) => f.phase !== 'steady3d' && f.phase !== 'steady3d-end').map((f) => [f.t, f.phase, f.covered ? 'C' : '', f.pair ? 'P' : 'M', f.k == null ? null : +f.k.toFixed(3), f.morph ? 'm' : '', f.eyes.map((e) => +e.h.toFixed(3)).join('/'), +f.disp.toFixed(4), f.pushed && f.pushed.type, f.pushed && +(f.pushed.vdh || 0).toFixed(3), f.views, f.glass, f.conv, f.rigNow && +f.rigNow.k.toFixed(3), f.scale])));
    },
  });
  return [
    mk('tog-gl', 'GL level, one object on the display rig: 3D -> 2D -> 3D, every frame of both directions', 'gl-object.html?scene=one', { fovDeg: (0.8 * 180) / Math.PI, mask: 'red' }),
    mk('tog-gl-long', 'GL level, Sketchfab\'s shape (a long lens far away, tight near / far, a post pass) on the display rig: 3D -> 2D -> 3D', 'gl-object.html?scene=one&tight=1&post=1&fov=12&dist=18', { fovDeg: 12, mask: 'red' }),
    mk('tog-gl-od', 'GL level, Sketchfab shape and ON DEMAND (the page stops drawing after go-live: the pair is the shim replay) on the display rig: 3D -> 2D -> 3D', 'gl-object.html?scene=one&tight=1&post=1&fov=12&dist=18&ondemand=1', { fovDeg: 12, mask: 'red' }),
    mk('tog-gl-od-nonom', 'the same, the display reports no nominal viewer (DisplayXR Browser 1.10.6)', 'gl-object.html?scene=one&tight=1&post=1&fov=12&dist=18&ondemand=1', { fovDeg: 12, mask: 'red', fake: { reportNominal: false } }),
    mk('tog-gl-noeyes', 'GL level, Sketchfab shape, on demand: after the switch back the views come 1.6 s after the layer (the tracker waking)', 'gl-object.html?scene=one&tight=1&post=1&fov=12&dist=18&ondemand=1', { fovDeg: 12, mask: 'red', fake: { viewsAfterMs: 1600 } }),
    // The viewer moved while in 3D (a dolly out on a wheel, drawn by the page), then stopped drawing: the switch back must
    // start from the page's CURRENT picture, not from the frame it showed at the first go-live.
    mk('tog-gl-od-moved', 'GL level, Sketchfab shape, on demand: the camera dollies out (18 -> 26) while in 3D, then 3D -> 2D -> 3D', 'gl-object.html?scene=one&tight=1&post=1&fov=12&dist=18&ondemand=1', { fovDeg: 12, mask: 'red',
      pre: "window.__kick(20, (c) => { c.dist = 26; }); await sleep(1500);" }),
    mk('tog-gl-od-moved-k', 'the same, and the page draws its own 2D frame while flat (a viewer that redraws on the resize)', 'gl-object.html?scene=one&tight=1&post=1&fov=12&dist=18&ondemand=1', { fovDeg: 12, mask: 'red',
      pre: "window.__kick(20, (c) => { c.dist = 26; }); await sleep(1500);", flatKick: true }),
    mk('tog-gl-moved', 'GL level, Sketchfab shape, drawing every frame: the camera dollies out (18 -> 26) in 3D, then 3D -> 2D -> 3D', 'gl-object.html?scene=one&tight=1&post=1&fov=12&dist=18', { fovDeg: 12, mask: 'red',
      pre: "window.__cam.dist = 26; await sleep(1500);" }),
    // STRICT: a card facing the camera at the target (on the glass), every adapter, still and on demand with the camera moved in 3D
    mk('tog-gl-card', 'GL level, a card facing the camera (Sketchfab shape: a long lens far away, tight near / far; its front drawn green by the tight page) on the display rig: STRICT 3D -> 2D -> 3D', 'gl-object.html?scene=card&tight=1&fov=12&dist=18', { fovDeg: 12, mask: 'green', strict: true }),
    mk('tog-gl-card-wide', 'GL level, a card facing the camera (wide lens near: the display rig eyes behind the page camera): STRICT', 'gl-object.html?scene=card', { fovDeg: (0.8 * 180) / Math.PI, mask: 'red', strict: true }),
    mk('tog-gl-card-od-moved', 'GL level, the card, ON DEMAND, the camera dollied out (18 -> 26) while in 3D: STRICT', 'gl-object.html?scene=card&tight=1&fov=12&dist=18&ondemand=1', { fovDeg: 12, mask: 'green', strict: true,
      pre: "window.__kick(20, (c) => { c.dist = 26; }); await sleep(1500);" }),
    mk('tog-three-card', 'three.js, a card facing the camera on the display rig: STRICT 3D -> 2D -> 3D', 'three-turntable.html?still=1&card=1', { fovDeg: 30, mask: 'orange', strict: true }),
    mk('tog-three-card-od-moved', 'three.js, the card, ON DEMAND (draws only when kicked), the camera dollied out x1.4 while in 3D: STRICT', 'three-turntable.html?still=1&card=1&ondemand=1', { fovDeg: 30, mask: 'orange', strict: true,
      pre: "window.__kick(20, (cam, ctl) => { cam.position.sub(ctl.target).multiplyScalar(1.4).add(ctl.target); }); await sleep(1500);" }),
    mk('tog-pc-card', 'PlayCanvas, a card facing the camera on the display rig: STRICT 3D -> 2D -> 3D', 'pc-mesh.html?card=1', { fovDeg: 40, mask: 'orange', strict: true }),
    mk('tog-pc-card-od-moved', 'PlayCanvas, the card, ON DEMAND (autoRender off after 60 frames), the camera dollied out (8 -> 11) while in 3D: STRICT', 'pc-mesh.html?card=1', { fovDeg: 40, mask: 'orange', strict: true,
      pre: "await sleep(1500); window.__kick(20, (cam) => { cam.setPosition(0, 1, 11); }); await sleep(1500);" }),
    mk('tog-three', 'three.js turntable (still) on the display rig: 3D -> 2D -> 3D', 'three-turntable.html?still=1', { fovDeg: 30, mask: 'orange' }),
    mk('tog-pc', 'PlayCanvas mesh on the display rig: 3D -> 2D -> 3D', 'pc-mesh.html', { fovDeg: 40, mask: 'orange', spins: true, tol2: 0.05 /* a spinning torus ~130 px in area: 3 % is pixel noise; tog-pc-card* hold the 2 % */ }),
  ];
}
