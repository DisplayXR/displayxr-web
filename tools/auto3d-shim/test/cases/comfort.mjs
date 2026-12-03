// COMFORT ON THE DISPLAY RIG (v0.9.3, testers 2026-11-30). An object page keeps its full, true depth at the author's
// framing; these are the rules for everything else it can show:
//   - the glass is taken over the part of the subject IN FRAME, weighted by what fills the screen, and is never further
//     than T.glassNearMax beyond the nearest of it (a zoom in on one part);
//   - when the part in frame spans more than T.depthBudget of the IPD, nearest to furthest, the stereo is scaled down
//     by the excess (the page camera close to, or inside, a deep subject);
//   - a background at infinity (three.js scene.background texture, PlayCanvas infinite skybox) is drawn as a wall
//     T.backdropDepth portal heights behind the glass;
//   - a Babylon.js page gets the object test (babylon-adapter coreSet).
// The eyes are the runtime model's (fake-xr `nominal`): the default test pattern has no eye offset to measure.
const FAKE = { nominal: [0, 0.1, 0.6], eyeX: 0.0315 };
const CFG = { rig: 'auto', coreGlass: true, eyeScale: 1 };
const snap = `(() => { const S = window.__dxrAuto3D.state(), R = S.renderers.find((x) => x.active) || {}; return { mode: S.rigMode, glass: R.glass, rigNow: R.rigNow, span: R.depthSpan, verdict: R.verdict }; })()`;
const waitRig = (mode) => `(() => { const A = window.__dxrAuto3D; if (!A) return false; const S = A.state(), R = S.renderers.find((x) => x.active); return !!(R && R.rigScale && R.verdict && S.rigMode === ${JSON.stringify(mode)} && R.rigNow && R.rigNow.ipd > 0.99); })()`;

export default function cases({ P, NEW, hasSog, SOG_DIR }) {
  const TT = P + 'three-turntable.html?still=1';
  const base = { shim: NEW, expect: 'convert', fovDeg: 30, cfg: CFG, fake: FAKE };
  return [
    {
      ...base, id: 'comfort-zoom', name: 'product viewer, the camera dollies in to a fifth of its distance: the glass is the part in frame, the nearest part within the limit, the stereo within the budget; at rest nothing changes',
      url: TT + '&zoomAt=6000&zoomK=0.2', ready: 'window.__ready',
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        const rest = await page.evaluate(snap);
        await page.waitForFunction('window.__zoomed', { timeout: 30000, polling: 100 });
        await h.sleep(1500);
        return { rest, zoom: await page.evaluate(snap) };
      },
      check(r, t) {
        const a = r.rest, b = r.zoom;
        t('converted, display rig', r.ok && a && a.mode === 'display', r.error || JSON.stringify(a && a.mode));
        if (!a || !b || !a.glass || !b.glass) { t('glass read at rest and zoomed', false, JSON.stringify({ a, b })); return; }
        t('at rest: the whole subject is in frame, the rule as it was (a third into the range), the true portal', a.glass.inFrame === 1 && !a.glass.capped && Math.abs(a.glass.d - (a.glass.lo + (a.glass.hi - a.glass.lo) / 3)) < 1e-3 * a.glass.d && a.rigNow.ipd > 0.99, JSON.stringify({ glass: a.glass.d, lo: a.glass.lo, hi: a.glass.hi, inFrame: a.glass.inFrame, ipd: a.rigNow.ipd, span: a.span }));
        t('zoomed: part of the subject is out of frame, and the range is the part in frame', b.glass.inFrame < 1, JSON.stringify({ inFrame: b.glass.inFrame, lo: b.glass.lo, hi: b.glass.hi }));
        t('zoomed: the glass is within a quarter of the nearest part beyond it', b.glass.d <= b.glass.lo * 1.25 * 1.002, JSON.stringify({ glass: b.glass.d, lo: b.glass.lo, capped: b.glass.capped }));
        const want = b.span > 0.5 ? 0.5 / b.span : 1;
        t('zoomed: the stereo is scaled by what the part in frame exceeds the budget by, and only by that', Math.abs(b.rigNow.ipd - want) < 0.08 && Math.abs(b.rigNow.par - b.rigNow.ipd) < 1e-6, JSON.stringify({ span: b.span, ipd: b.rigNow.ipd, par: b.rigNow.par, want }));
      },
    },
    {
      ...base, id: 'comfort-budget-off', name: 'A/B: the same zoom with the rules off (glassInFrame false, glassNearMax 0, depthBudget 0): the whole subject, the true portal',
      url: TT + '&zoomAt=6000&zoomK=0.2', ready: 'window.__ready', cfg: { ...CFG, glassInFrame: false, glassNearMax: 0, depthBudget: 0 },
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        await page.waitForFunction('window.__zoomed', { timeout: 30000, polling: 100 });
        await h.sleep(1500);
        return { zoom: await page.evaluate(snap) };
      },
      check(r, t) {
        const b = r.zoom;
        t('zoomed with the rules off: full stereo, the range over the whole subject', r.ok && b && b.glass && b.glass.inFrame === 1 && !b.glass.capped && b.rigNow.ipd > 0.99, r.error || JSON.stringify(b && { glass: b.glass && b.glass.d, inFrame: b.glass && b.glass.inFrame, ipd: b.rigNow && b.rigNow.ipd }));
      },
    },
    {
      ...base, id: 'comfort-backdrop-three', name: 'three.js object in front of a texture background: each eye draw turns the background (a wall behind the glass), and it is put back',
      url: TT + '&bg=1', ready: 'window.__ready',
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        await h.sleep(600);
        return { draws: await page.evaluate('window.__bgDraws'), now: await page.evaluate('window.__bgNow()'), s: await page.evaluate(snap) };
      },
      check(r, t) {
        const d = (r.draws || []).filter((x) => x[0] === 'eye').slice(-2);
        t('converted, display rig', r.ok && r.s && r.s.mode === 'display', r.error || JSON.stringify(r.s && r.s.mode));
        // (the common part is the viewer's own place off the canvas axis: the wall is seen from there)
        t('two eye draws, the background turned about the vertical by angles a few degrees apart (the two eyes on one wall)', d.length === 2 && Math.abs(d[0][2] - d[1][2]) > 1e-3 && Math.abs(d[0][2] - d[1][2]) < 0.2, JSON.stringify(d));
        t('between frames the rotation of the page is back (0, 0, 0)', r.now && r.now.every((v) => v === 0), JSON.stringify(r.now));
      },
    },
    // THE WALL THROUGH THE DEPTH FADE (v0.9.5, tester 2026-12-02: "the background snaps into depth at once" at the end
    // of the switch back). Through the fade (T.testRampK) the background is turned for each eye as the same wall seen
    // from where the fade's eyes are: near the end (0.9) within a third of the angle at full depth, so nothing is left
    // to snap. (Half way the angle is a little LARGER than at full depth: the fade is a dolly, the eyes are nearer the
    // wall.) With backdropFade false (0.9.4) the background is at infinity for the whole fade.
    {
      ...base, id: 'comfort-backdrop-fade', name: 'three.js texture background, through the depth fade: each eye draw turns the background as the same wall, and near the end of the fade the angle is the one at full depth (no snap); A/B backdropFade false: untouched until the fade ends',
      url: TT + '&bg=1', ready: 'window.__ready',
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        await h.sleep(600);
        const eyes = () => page.evaluate("window.__bgDraws.filter((x) => x[0] === 'eye').slice(-2)");
        const full = await eyes();
        await page.evaluate("window.__dxrAuto3D.set('testRampK', 0.5)");
        await h.sleep(500);
        const half = await eyes();
        await page.evaluate("window.__dxrAuto3D.set('testRampK', 0.9)");
        await h.sleep(500);
        const late = await eyes();
        await page.evaluate("window.__dxrAuto3D.set('backdropFade', false)");
        await h.sleep(500);
        const old = await eyes();
        return { full, half, late, old, now: await page.evaluate('window.__bgNow()') };
      },
      check(r, t) {
        const dy = (d) => (d && d.length === 2 ? Math.abs(d[0][2] - d[1][2]) : NaN);
        const f = dy(r.full), m = dy(r.half), l = dy(r.late);
        t('at full depth the two eyes see the background a few degrees apart', r.ok && f > 1e-3 && f < 0.2, r.error || JSON.stringify(r.full));
        t('half way through the fade: turned per eye, the same wall (0.5 to 1.7 x the angle at full depth)', m > 0.5 * f && m < 1.7 * f, `full ${f}, half ${m}; ${JSON.stringify(r.half)}`);
        t('at 0.9 of the fade: within a third of the angle at full depth (nothing left to snap)', Math.abs(l - f) < f / 3, `full ${f}, at 0.9 ${l}; ${JSON.stringify(r.late)}`);
        t('A/B backdropFade false: no rotation during the fade (0.9.4)', r.old && r.old.length === 2 && r.old.every((x) => x[1] === 0 && x[2] === 0 && x[3] === 0), JSON.stringify(r.old));
        t('between frames the rotation of the page is back (0, 0, 0)', r.now && r.now.every((v) => v === 0), JSON.stringify(r.now));
      },
    },
    // A RE-TAKE NEVER LEAVES WHAT IS NEAR FAR IN FRONT (v0.9.5, T.convNearCap): a chase view, the subject 8 units
    // ahead; scenery appears 50 units behind it. The focus moves out to 1.5 x the subject at most. A/B convNearCap 0:
    // it goes to the middle of the scenery, the subject several times the IPD in front (0.9.4).
    ...[['comfort-retake-near', true], ['comfort-retake-near-off', false]].map(([id, on]) => ({
      shim: NEW, expect: 'convert', fovDeg: 40, fake: FAKE, id,
      name: on ? 'chase view, far scenery appears behind a near subject: the re-taken focus stops at 1.5 x the subject (it stands half the IPD in front at most)' : 'A/B convNearCap 0: the focus goes to the scenery, the subject far in front (0.9.4)',
      url: P + 'three-chase.html', ready: 'window.__ready', cfg: { rig: 'auto', coreGlass: true, eyeScale: 1, ...(on ? {} : { convNearCap: 0 }) },
      async run(page, h) {
        const read = "(() => { const R = window.__dxrAuto3D.state().renderers.find((x) => x.active); return R && R.rigScale ? { src: R.convergenceSource, d: R.convergence, scale: R.rigScale.d } : null; })()";
        await page.waitForFunction(`(() => { const x = ${read}; return !!(x && x.src === 'estimator' && x.d > 0); })()`, { timeout: 30000, polling: 100 });
        await h.sleep(1000);
        const before = await page.evaluate(read);
        await page.evaluate('window.__addScenery()');
        await h.sleep(7000); // convRetakeMs 3000 + convGlideMs 1500, and the estimator's cadence
        return { before, after: await page.evaluate(read) };
      },
      check(r, t) {
        const b = r.before, a = r.after;
        t('converted on the estimator, the focus near the subject (7 to 10 units)', r.ok && b && b.src === 'estimator' && b.d > 7 && b.d < 10, r.error || JSON.stringify(b));
        if (!b || !a) return;
        const cap = /focus kept near/.test(r.log.join('\n'));
        if (on) {
          t('after the scenery: the focus is at most 1.5 x the subject (12.6 units), and the scale with it', a.d <= 12.6 && a.d >= b.d - 1e-6 && Math.abs(a.scale - a.d) < 0.02 * a.d, JSON.stringify(a));
          t('logged once', cap && r.log.filter((l) => /focus kept near/.test(l)).length === 1, r.log.filter((l) => /focus (kept|re-taken)/.test(l)).join(' | '));
        } else t('no cap: the focus went out to the scenery (beyond 25 units)', a.d > 25 && !cap, JSON.stringify(a));
      },
    })),
    // THE FIRST FOCUS IS HELD TO THE SAME LIMIT (panel 2026-12-03: a chase view whose focus was decided with far ground
    // in the middle of the frame stood its vehicle 2 x the limit in front for a minute, until a re-take).
    ...[['comfort-first-near', true], ['comfort-first-near-off', false]].map(([id, on]) => ({
      shim: NEW, expect: 'convert', fovDeg: 40, fake: FAKE, id,
      name: on ? 'chase view with far scenery from the first frame: the first focus is at most 1.5 x the subject' : 'A/B convNearCap 0: the first focus is out at the scenery',
      url: P + 'three-chase.html?scenery=1', ready: 'window.__ready', cfg: { rig: 'auto', coreGlass: true, eyeScale: 1, ...(on ? {} : { convNearCap: 0 }) },
      async run(page, h) {
        const read = "(() => { const R = window.__dxrAuto3D.state().renderers.find((x) => x.active); return R && R.rigScale ? { src: R.convergenceSource, d: R.convergence, scale: R.rigScale.d } : null; })()";
        await page.waitForFunction(`(() => { const x = ${read}; return !!(x && x.src === 'estimator' && x.scale > 0); })()`, { timeout: 30000, polling: 100 });
        await h.sleep(2500);
        return { a: await page.evaluate(read) };
      },
      check(r, t) {
        const a = r.a, cap = /focus kept near/.test(r.log.join(' | '));
        if (on) t('the first focus is at most 1.5 x the subject (12.6 units), the scale with it; logged', r.ok && a && a.d <= 12.6 && a.d > 7 && Math.abs(a.scale - a.d) < 0.02 * a.d && cap, r.error || JSON.stringify(a));
        else t('no cap: the first focus is out at the scenery (beyond 25 units)', r.ok && a && a.d > 25 && !cap, r.error || JSON.stringify(a));
      },
    })),
    {
      ...base, id: 'comfort-backdrop-three-off', name: 'A/B: backdropDepth 0: the background is drawn at infinity, untouched',
      url: TT + '&bg=1', ready: 'window.__ready', cfg: { ...CFG, backdropDepth: 0 },
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        await h.sleep(600);
        return { draws: await page.evaluate('window.__bgDraws') };
      },
      check(r, t) {
        const d = (r.draws || []).filter((x) => x[0] === 'eye').slice(-2);
        t('two eye draws, no rotation', r.ok && d.length === 2 && d.every((x) => x[1] === 0 && x[2] === 0 && x[3] === 0), r.error || JSON.stringify(d));
      },
    },
    {
      ...base, id: 'comfort-backdrop-pc', name: 'PlayCanvas object under an infinite skybox: the sky is drawn through a turned projection (a wall behind the glass), the scene through its own',
      url: P + 'pc-sky.html', fovDeg: 40, ready: 'window.__ready',
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        await h.sleep(600);
        return { sky: await page.evaluate('window.__sky'), s: await page.evaluate(snap) };
      },
      check(r, t) {
        const k = r.sky;
        t('converted, display rig', r.ok && r.s && r.s.mode === 'display', r.error || JSON.stringify(r.s && r.s.mode));
        if (!k) { t('the engine exposes the sky projection', false, 'no window.__sky'); return; }
        const dx = Math.abs(k.sky[8] - k.proj[8]), same = k.sky.every((v, i) => Math.abs(v - k.proj[i]) < 1e-7);
        t('the sky projection is the scene projection turned by a small angle (its x shear differs)', !same && dx > 1e-4, JSON.stringify({ sky8: k.sky[8], proj8: k.proj[8], dx }));
      },
    },
    {
      ...base, id: 'comfort-backdrop-pc-off', name: 'A/B: backdropDepth 0: the sky is drawn with the scene projection',
      url: P + 'pc-sky.html', fovDeg: 40, ready: 'window.__ready', cfg: { ...CFG, backdropDepth: 0 },
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        await h.sleep(600);
        return { sky: await page.evaluate('window.__sky') };
      },
      check(r, t) {
        const k = r.sky;
        t('sky projection = scene projection', r.ok && k && k.sky.every((v, i) => Math.abs(v - k.proj[i]) < 1e-7), r.error || JSON.stringify(k && { sky8: k.sky[8], proj8: k.proj[8] }));
      },
    },
    {
      ...base, id: 'comfort-bjs-object', name: 'Babylon.js ArcRotateCamera orbiting the centre of the scene: the surface is read, a simple object -> display rig, core glass',
      url: P + 'bjs-scene.html?cam=arc&tz=0', fovDeg: 40, ready: 'window.__ready || window.__frozen',
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        return { s: await page.evaluate(snap) };
      },
      check(r, t) {
        const s = r.s;
        t('display rig, the verdict an object, the glass read from the meshes', r.ok && s && s.mode === 'display' && s.verdict && s.verdict.object === true && s.glass && s.glass.d > 0 && /mesh\(es\) read/.test(s.glass.note || ''), r.error || JSON.stringify(s && { mode: s.mode, verdict: s.verdict, glass: s.glass && { d: s.glass.d, note: s.glass.note } }));
        t('the glass is a third into the subject, nearer than the target', s && s.glass && s.glass.d < 8 && s.glass.d > 5.5, JSON.stringify(s && s.glass && { d: s.glass.d, lo: s.glass.lo, hi: s.glass.hi }));
      },
    },
    // THE NEAR GUARD OF A WORLD: the camera inside a compressed splat (the engine frees its centres; they are asked
    // again, nearSet). The focus is set far and the limit low, so that the test does not depend on the scene's size.
    ...[[0.005, 'comfort-near-guard', 'a world (camera inside a splat), content in frame nearer than the limit: the eye separation is scaled to hold it at the limit'], [0, 'comfort-near-guard-off', 'the same, nearGuard 0: the full separation']].map(([L, id, name]) => ({
      shim: NEW, expect: 'convert', fovDeg: 50, id, name, url: P + 'pc-gsplat.html?inside=1', ready: 'window.__splatReady', cfg: { rig: 'auto', nearGuard: L, openSceneConvM: 1000 }, fake: FAKE,
      skip: hasSog ? null : `no ports_25.sog in ${SOG_DIR}`,
      async run(page, h) {
        const q = `(() => { const A = window.__dxrAuto3D; if (!A) return null; const R = A.state().renderers.find((x) => x.active); return R ? { src: R.convergenceSource, ng: R.nearGuard, rig: R.rigNow } : null; })()`;
        let r = null;
        for (let i = 0; i < 80; i++) { r = await page.evaluate(q); if (r && r.src === 'fixed' && r.rig && r.rig.ipd > 0 && (L === 0 ? i > 30 : r.ng && r.ng.z > 0 && Math.abs(r.ng.k - r.ng.to) < 1e-3 && Math.abs(r.rig.ipd - r.ng.k) < 1e-3)) break; await h.sleep(250); }
        return r;
      },
      check(r, t) {
        t('converted', r.ok, `${r.ms} ms`);
        const p = { src: r.src, ng: r.ng, rig: r.rig };
        t('a world: fixed focus', p && p.src === 'fixed', JSON.stringify(p));
        if (!p || !p.rig || (L > 0 && !p.ng)) { t("state read", false, JSON.stringify(p)); return; }
        if (L === 0) { t('guard off: the full eye separation', Math.abs(p.rig.ipd - 1) < 1e-3, JSON.stringify(p)); return; }
        const dv = 0.5 * (1 / p.ng.z - p.rig.diopters), want = dv > L ? L / dv : 1;
        t('the splat centres were read (thousands of points in frame)', p.ng.inFrame > 1000 && p.ng.z > 0, JSON.stringify(p.ng));
        t('content nearer than the limit: the separation is scaled so that it stands at the limit', want < 0.95 && Math.abs(p.rig.ipd - want) < 0.02 && Math.abs(p.rig.ipd * dv - L) < 0.01, JSON.stringify({ ...p, dv, want }));
      },
    })),
    // THE BACKDROP, Babylon.js: a sky mesh declared at infinity is turned for each eye's draw, and put back.
    ...[[1, 'comfort-backdrop-bjs', 'Babylon.js object in front of a sky box at infinity: each eye draw turns the sky (a wall behind the glass), and it is put back'], [0, 'comfort-backdrop-bjs-off', 'the same, backdropDepth 0: the sky is left at infinity']].map(([bd, id, name]) => ({
      ...base, id, name, url: P + 'bjs-scene.html?cam=arc&tz=0&sky=1', fovDeg: 40, ready: 'window.__ready || window.__frozen', cfg: { ...CFG, backdropDepth: bd },
      async run(page, h) {
        await page.waitForFunction(waitRig('display'), { timeout: 30000, polling: 100 });
        await h.sleep(1500);
        return { s: await page.evaluate(snap), sky: await page.evaluate('({ at: window.__skyAt, rest: window.__skyRest, cam: window.__skyCam })') };
      },
      check(r, t) {
        const k = r.sky, L = k && k.at && k.at['dxr-auto3d-eye-0'], R = k && k.at && k.at['dxr-auto3d-eye-1'], Z = k && k.rest;
        t('display rig, the sky drawn for both eyes', r.ok && r.s && r.s.mode === 'display' && !!L && !!R && !!Z, r.error || JSON.stringify({ mode: r.s && r.s.mode, at: k && k.at && Object.keys(k.at) }));
        if (!L || !R || !Z) return;
        // the turn about the vertical of the sky's x axis, from the sky as the page left it
        const ang = (m) => Math.atan2(m[0] * Z[2] - m[2] * Z[0], m[0] * Z[0] + m[2] * Z[2]);
        const a0 = ang(L), a1 = ang(R);
        t('after the frame the sky is the page\'s own (no turn left in it)', Math.abs(Z[1]) < 1e-9 && Math.abs(Z[2]) < 1e-9 && Z[0] > 0, JSON.stringify(Z.slice(0, 12)));
        if (bd === 0) { t('cap off: the sky is drawn as the page set it, in both eyes', Math.abs(a0) < 1e-7 && Math.abs(a1) < 1e-7, JSON.stringify({ a0, a1 })); return; }
        // the wall: T.backdropDepth portal heights behind the glass, on the page camera's axis (at x 0, looking down -z from z 8)
        const g = r.s.glass.d, want = (e) => Math.atan2(e[0], e[2] - (8 - g) + bd * r.s.rigNow.vdh), E0 = k.cam['dxr-auto3d-eye-0'], E1 = k.cam['dxr-auto3d-eye-1'];
        t('each eye draws the sky turned by the angle the wall behind the glass is seen at from that eye', Math.abs(a0) > 1e-4 && Math.abs(a0 - want(E0)) < 2e-3 && Math.abs(a1 - want(E1)) < 2e-3 && Math.abs(a0 - a1) > 1e-4, JSON.stringify({ a0, a1, want: [want(E0), want(E1)], E0, E1, g, vdh: r.s.rigNow.vdh }));
        t('the turn is about the eye: the sky stays centred on it, at its size', [0, 1, 2].every((i) => Math.abs(L[12 + i] - E0[i]) < 1e-4 && Math.abs(R[12 + i] - E1[i]) < 1e-4) && Math.abs(Math.hypot(L[0], L[1], L[2]) - Math.hypot(Z[0], Z[1], Z[2])) < 1e-5, JSON.stringify({ L: L.slice(12, 15), E0 }));
      },
    })),
    // THE NEAR GUARD ON A SCALED CAMERA RIG: a product viewer kept on the camera rig, the camera dollies in to a
    // tenth of its distance. The scale stays (decided once), the focus follows the page's target, and the near side
    // of the subject comes in front of the glass: held at the limit. The points are the subject's surface (coreSet).
    ...[[0.5, 'comfort-near-guard-camera', 'camera rig with a page target, a deep zoom: the near side of the subject is held at the limit in front of the glass'], [0, 'comfort-near-guard-camera-off', 'the same, nearGuard 0: the full separation']].map(([L, id, name]) => ({
      ...base, id, name, url: TT + '&zoomAt=6000&zoomK=0.1', ready: 'window.__ready', cfg: { ...CFG, rig: 'camera', nearGuard: L },
      async run(page, h) {
        const q = `(() => { const A = window.__dxrAuto3D; if (!A) return null; const S = A.state(), R = S.renderers.find((x) => x.active); return R ? { mode: S.rigMode, src: R.convergenceSource, ng: R.nearGuard, rig: R.rigNow, scale: R.rigScale } : null; })()`;
        await page.waitForFunction(`(() => { const A = window.__dxrAuto3D; if (!A) return false; const S = A.state(), R = S.renderers.find((x) => x.active); return !!(R && R.rigScale && S.rigMode === 'camera' && R.rigNow && R.rigNow.ipd > 0.99); })()`, { timeout: 30000, polling: 100 });
        let rest = null; // settled: the full separation on two reads (a fade may start again right after the scale is decided)
        for (let i = 0, ok = 0; i < 20 && ok < 2; i++) { await h.sleep(200); rest = await page.evaluate(q); ok = rest && rest.rig && rest.rig.ipd > 0.99 ? ok + 1 : 0; }
        await page.waitForFunction('window.__zoomed', { timeout: 30000, polling: 100 });
        let r = null;
        for (let i = 0; i < 40; i++) { await h.sleep(250); r = await page.evaluate(q); if (i > 8 && r && r.rig && (L === 0 || (r.ng && Math.abs(r.ng.k - r.ng.to) < 1e-3 && Math.abs(r.rig.ipd - r.ng.k) < 1e-3))) break; }
        return { rest, zoom: r };
      },
      check(r, t) {
        const a = r.rest, b = r.zoom;
        t('converted, camera rig', r.ok && a && b && a.mode === 'camera' && b.mode === 'camera', r.error || JSON.stringify({ a, b }));
        if (!a || !b || !a.rig || !b.rig) { t('state read', false, JSON.stringify({ a, b })); return; }
        t('at rest: the full separation', Math.abs(a.rig.ipd - 1) < 1e-3 && (!a.ng || a.ng.k === 1), JSON.stringify({ rig: a.rig, ng: a.ng }));
        t('the scale did not move with the zoom', Math.abs(b.rig.m2v - a.rig.m2v) < 1e-6 * a.rig.m2v && b.rig.diopters > a.rig.diopters * 5, JSON.stringify({ rest: a.rig, zoom: b.rig }));
        if (L === 0) { t('guard off: the full eye separation', Math.abs(b.rig.ipd - 1) < 1e-3, JSON.stringify(b)); return; }
        if (!b.ng) { t('near guard state', false, JSON.stringify(b)); return; }
        const dv = b.rig.m2v * 0.5 * (1 / b.ng.z - b.rig.diopters), want = dv > L ? L / dv : 1;
        t('the surface of the subject was read (points in frame)', b.ng.inFrame >= 50 && b.ng.z > 0 && b.ng.z < 1 / b.rig.diopters, JSON.stringify(b.ng));
        t('the near side would stand past the limit: the separation and the look-around are scaled so that it stands at it', want < 0.95 && Math.abs(b.rig.ipd - want) < 0.02 && Math.abs(b.rig.par - b.rig.ipd) < 1e-6 && Math.abs(b.rig.ipd * dv - L) < 0.02, JSON.stringify({ ...b, dv, want }));
      },
    })),
  ];
}
