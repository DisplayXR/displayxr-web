// The GL-level adapter's SURFACE (gl-adapter.js, v0.9.1): on a raw WebGL2 page the strict object test and the
// core glass read the drawn vertices back through the page's own vertex shader (transform feedback), so a
// single object on raw WebGL gets the display rig, and anything else keeps the camera rig.
//
// Page: pages/gl-object.html (raw WebGL2, P + model-view uniforms, indexed + interleaved geometry, a background
// pass with no camera, a 150-frame turntable then rest). Product defaults (rig 'auto', core glass, 2:1 store).
import { rigCase } from './autorig.mjs';

export default function cases({ P, NEW }) {
  const FOV = (0.8 * 180) / Math.PI;
  const glSurf = (r) => r.probe && r.probe.surface;
  // the surface diagnostics (state().renderers[].gl.surface): what was read back, what stayed unread
  const surfCheck = (want) => (r, t) => {
    const S = glSurf(r);
    t('the surface was read back from the page\'s vertex shader', S && S.reads >= want.reads && S.done >= want.reads, JSON.stringify(S && { parts: S.parts, done: S.done, bad: S.bad, unread: S.unread, reads: S.reads, set: S.set, why: S.why }));
    if (want.unread === 0) t('no draw left unread', S && S.bad === 0 && S.overflow === 0, JSON.stringify(S && S.unread));
  };
  const one = (id, name, q, want, why, x) => {
    const c = rigCase(id, name, P + 'gl-object.html' + q, want, why, { fovDeg: FOV, ms: 14000, ...x });
    const chk = c.check, probe = c.probe;
    c.shim = NEW;
    // the rig probe, then the surface diagnostics read at the same moment
    c.probe = new Function(`return (async () => {
      const p = await (${probe.toString()})();
      const R = window.__dxrAuto3D.state().renderers.find((x) => x.engine === 'WebGL');
      if (p) p.surface = R && R.gl ? R.gl.surface : null;
      return p;
    })();`);
    c.check = (r, t, H, R) => { chk(r, t, H, R); if (x && x.surf) surfCheck(x.surf)(r, t); };
    return c;
  };
  return [
    one('gl-obj-one', 'raw WebGL2, one object (indexed, interleaved): the surface is read back, a simple object -> display rig, core glass', '?scene=one', 'display', 'a simple object',
      { verdict: { object: true, like: true }, glass: 'display', front: true, store: true, surf: { reads: 1, unread: 0 } }),
    one('gl-obj-floor-sky', 'raw WebGL2, one object with a ground quad, a shadow quad, a skybox and a dome: the stage is left out -> display rig', '?scene=one&floor=1&sky=1&dome=1', 'display', 'a simple object',
      { verdict: { object: true, like: true }, glass: 'display', stage: '3 left out as stage \\(0 of them other', front: true, surf: { reads: 4, unread: 0 } }),
    one('gl-obj-quant', 'raw WebGL2, one object with quantised positions (normalized SHORTs, decoded in the shader): read through the shader -> display rig', '?scene=one&quant=1&floor=1', 'display', 'a simple object',
      { verdict: { object: true, like: true }, glass: 'display', front: true, surf: { reads: 1, unread: 0 } }),
    one('gl-obj-quant-mat', 'raw WebGL2, one object with quantised positions decoded by a matrix: read through the shader -> display rig', '?scene=one&quant=mat', 'display', 'a simple object',
      { verdict: { object: true, like: true }, glass: 'display', front: true, surf: { reads: 1, unread: 0 } }),
    one('gl-obj-many', 'raw WebGL2, five separate objects in the frame: not one object -> camera rig', '?scene=many', 'camera', 'separate objects|other part',
      { verdict: { object: false, like: true }, glass: 'camera', surf: { reads: 1 } }),
    // v0.9.2 AT THE SUBJECT: an intro that dollies in while it turns misreads the orbit pivot; the object test measures at
    // the depth of the read surface instead (the torus's centre, 4.5 from the camera), not at the misread pivot
    (() => {
      const c = one('gl-obj-intro', 'raw WebGL2, one object whose mesh origin is 2 units off its centre, an intro that dollies in while it turns: the inferred target is off the subject, the test measures at the depth of the surface -> display rig', '?scene=one&intro=dolly&origin=2', 'display', 'a simple object',
        { verdict: { object: true, like: true }, glass: 'display', surf: { reads: 1, unread: 0 } });
      const chk = c.check;
      c.check = (r, t, H, R) => {
        chk(r, t, H, R);
        const v = r.probe && r.probe.verdict;
        t('the verdict measured at the depth of the subject (4.5 +- 3 %), not at the inferred target', v && Math.abs(v.d - 4.5) < 0.135 && Math.abs(v.d0 - 4.5) > 0.5, JSON.stringify(v && { d: v.d, d0: v.d0, src: v.src, R: v.R, why: v.why }));
      };
      return c;
    })(),
    // v0.9.2 THE DISPLAY RIG'S EYE FRUSTUM: a viewer that fits its near / far tightly round the model (Sketchfab) and a long
    // lens far away, so the display rig puts the eyes NEARER than the page camera (the panel 2026-11-28: the car's interior
    // in one eye, no car in the other). The fake runs the runtime's display-rig model on a 345 x 194 mm panel the canvas
    // fills; the head is put at three positions, the owner's (-8, +17, 71.5 cm) among them. Per eye: the virtual display's
    // corners land on the clip corners, the read subject is wholly inside the depth clip, no inside of the object (green)
    // is drawn, and the object is drawn. test/gl-level/probe-frustum.mjs sweeps 60 positions the same way.
    (() => {
      const c = one('gl-obj-tight-display', 'raw WebGL2, a tight near / far round one object and a long lens (Sketchfab\'s shape): the display rig\'s eyes nearer than the page camera keep the whole object, the display fills each eye', '?scene=one&tight=1&post=1&fov=12&dist=18', 'display', 'a simple object',
        { verdict: { object: true, like: true }, glass: 'display', ms: 16000,
          fake: { nominal: [0, 0.1, 0.6], reportNominal: true, eyeX: 0.032, headM: [0, 0.1, 0.6], panel: { displayWidthMeters: 0.345, displayHeightMeters: 0.194, displayPixelWidth: 1280, displayPixelHeight: 720 }, canvasCentre: [0, 0] } });
      const probe = c.probe;
      c.probe = new Function(`return (async () => {
        const p = await (${probe.toString()})();
        if (!p) return p;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 40; i++) { const R = window.__dxrAuto3D.state().renderers.find((x) => x.engine === 'WebGL'); if (R && R.rampK === 1) break; await sleep(250); }
        const tf = (M, x, y, z) => [M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14], M[3] * x + M[7] * y + M[11] * z + M[15]];
        p.eyes = [];
        for (const h of [[0, 0.1, 0.6], [-0.08, 0.17, 0.715], [0.12, -0.1, 0.45]]) {
          window.__fakeXROpts.headM = h;
          await sleep(900);
          const G = window.__dxrGlEyes(), st = window.__dxrGlState(), S = st.sf, set = S.frozen && S.frozen !== true ? S.frozen : S.set;
          const g = window.__dxrGlGrab('copy'), im = new Image(); im.src = g.png; await im.decode();
          const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height; const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0);
          const d = x.getImageData(0, 0, im.width, im.height).data, ew = im.width >> 1;
          G.M.forEach((M, e) => {
            const hh = G.rig.vdh / 2, hw = hh * G.aspect; let cErr = 0;
            for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const q = tf(M, sx * hw, sy * hh, G.rig.z); cErr = Math.max(cErr, Math.abs(q[0] / q[3] - sx), Math.abs(q[1] / q[3] - sy)); }
            let n = 0, zin = 0;
            for (const pt of set ? set.parts : []) for (let i = 0; i < pt.k * 3; i += 3) { const w = tf(pt.m, pt.pts[i], pt.pts[i + 1], pt.pts[i + 2]), q = tf(M, w[0], w[1], w[2]); n++; if (q[3] > 0 && Math.abs(q[2]) <= q[3]) zin++; }
            let cov = 0, green = 0;
            for (let yy = 0; yy < im.height; yy += 2) for (let xx = 0; xx < ew; xx += 2) { const k = (yy * im.width + xx + e * ew) * 4, R = d[k], Gc = d[k + 1], B = d[k + 2]; if (Gc - Math.max(R, B) > 60) green++; else if (R - Math.max(Gc, B) > 8) cov++; }
            p.eyes.push({ head: h, eye: e, cornerErr: +cErr.toFixed(4), clipIn: n ? zin / n : null, cov, green });
          });
        }
        return p;
      })();`);
      const chk = c.check;
      c.check = (r, t, H, R) => {
        chk(r, t, H, R);
        const E = (r.probe && r.probe.eyes) || [];
        t('6 eyes measured (3 head positions)', E.length === 6, String(E.length));
        t('each eye: the virtual display\'s corners on the clip corners (within 0.01)', E.length && E.every((e) => e.cornerErr < 0.01), JSON.stringify(E.map((e) => e.cornerErr)));
        t('each eye: the read subject wholly inside the depth clip', E.length && E.every((e) => e.clipIn === 1), JSON.stringify(E.map((e) => e.clipIn)));
        t('each eye: no inside of the object drawn (no green), the object drawn', E.length && E.every((e) => e.green === 0 && e.cov > 5000), JSON.stringify(E.map((e) => [e.cov, e.green])));
      };
      return c;
    })(),
    // v0.9.0 THE FLAT MORPH ON THE GL LEVEL: between 3D and 2D the rig is the dolly from the page camera (rampK 0) to the display
    // rig (rampK 1), declared in camera form with a field of view of its own at every blend (core rigFlatten). The eye
    // matrix must take the runtime's focal at every blend, not only at the ends: the portal (the plane the two rigs frame
    // alike, at the live glass) lands on the clip corners of each eye at rampK 0, 0.5 and 1 (the fade held there by the
    // TEST-ONLY T.testRampK), on Sketchfab's shape and on a wide lens near the subject.
    ...[['gl-obj-blend', '?scene=one&tight=1&post=1&fov=12&dist=18', 12], ['gl-obj-blend-wide', '?scene=one', FOV]].map(([id, q, fov]) => {
      const c = one(id, `raw WebGL2, the flat morph held at rampK 0 / 0.5 / 1: each eye's clip corners on the portal at every blend (${q})`, q, 'display', 'a simple object',
        { verdict: { object: true, like: true }, glass: 'display', fovDeg: fov, ms: 16000,
          fake: { nominal: [0, 0.1, 0.6], reportNominal: true, eyeX: 0.032, headM: [0, 0.1, 0.6], rigLagFrames: 3, panel: { displayWidthMeters: 0.345, displayHeightMeters: 0.194, displayPixelWidth: 1280, displayPixelHeight: 720 }, canvasCentre: [0, 0] } });
      const probe = c.probe;
      c.probe = new Function(`return (async () => {
        const p = await (${probe.toString()})();
        if (!p) return p;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 40; i++) { const R = window.__dxrAuto3D.state().renderers.find((x) => x.engine === 'WebGL'); if (R && R.rampK === 1) break; await sleep(250); }
        const tf = (M, x, y, z) => [M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14], M[3] * x + M[7] * y + M[11] * z + M[15]];
        p.blends = [];
        for (const k of [1, 0.5, 0, 0.5, 1]) {
          window.__dxrAuto3D.set('testRampK', k);
          await sleep(900);
          const G = window.__dxrGlEyes();
          if (!G || !G.portal) { p.blends.push({ k, none: true }); continue; }
          const hh = G.portal.vdh / 2, hw = hh * G.aspect;
          const errs = G.M.map((M) => { let e = 0; for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const q = tf(M, sx * hw, sy * hh, G.portal.z); e = Math.max(e, Math.abs(q[0] / q[3] - sx), Math.abs(q[1] / q[3] - sy)); } return +e.toFixed(4); });
          p.blends.push({ k, rampK: G.rampK, rig: G.rig && G.rig.type, errs });
        }
        window.__dxrAuto3D.set('testRampK', null);
        return p;
      })();`);
      const chk = c.check;
      c.check = (r, t, H, R) => {
        chk(r, t, H, R);
        const B = (r.probe && r.probe.blends) || [];
        t('5 blends measured (rampK 1, 0.5, 0, 0.5, 1)', B.length === 5 && B.every((b) => !b.none), JSON.stringify(B));
        t('each eye\'s clip corners on the portal (within 0.01) at every blend', B.length === 5 && B.every((b) => b.errs && b.errs.every((e) => e < 0.01)), JSON.stringify(B.map((b) => [b.k, b.rig, b.errs])));
      };
      return c;
    }),
    one('gl-obj-inside', 'raw WebGL2, the camera inside a room with pillars around it: camera rig', '?scene=inside', 'camera', 'object test: not an object|open scene|surrounded',
      { until: 'R.rigScale && S.rigMode === "camera" && (R.verdict || R.openLatched)', surf: { reads: 1 } }),
  ];
}
