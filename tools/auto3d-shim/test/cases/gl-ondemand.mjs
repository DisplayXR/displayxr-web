// A viewer that RENDERS ON DEMAND and goes idle right after load (Sketchfab on a cached reload), on the GL-level
// adapter (gl-adapter.js, v0.9.2: REPLAY). The page (pages/gl-object.html?ondemand=1) draws until the shim has
// made its layer, then 3 more frames, then never again; the harness sends it NO input event. So the page's last
// frame is drawn before the session has any eyes (the fake's viewsAfterMs), and everything the session needs
// after that has to come from the shim's own replay of that frame:
//   gl-od-rest     the pair at rest is a real stereo pair (right half = left half shifted by the fake's skew x the
//                  eye width), and it FOLLOWS the eyes while the page is idle (the skew changed mid-run: the shift
//                  changes with it), with not one page frame drawn meanwhile;
//   gl-od-object   one object drawn in 24 parts (?split=24), with a floor: its surface cannot be read in the few
//                  frames the page draws, so the read finishes from the replays and the strict object test is held
//                  until it has (core objectVerdict, ad.surfacePending): object, display rig, core glass, nothing
//                  left unread — the rig decided once, before any depth (the first style line is the only one).
import { rigCase } from './autorig.mjs';

export default function cases({ P, NEW }) {
  const FOV = (0.8 * 180) / Math.PI;
  const grab = () => new Promise((res) => requestAnimationFrame(() => setTimeout(() => {
    const src = document.querySelector('canvas:not([data-dxr-auto3d-cover])');
    const w = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width').get.call(src), h = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'height').get.call(src);
    const c2 = document.createElement('canvas'); c2.width = w; c2.height = h; const g = c2.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0);
    const d = g.getImageData(0, 0, w, h).data; let s = ''; for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode.apply(null, d.subarray(i, i + 32768));
    res({ w, h, b64: btoa(s) });
  }, 0)));
  const stateOf = () => {
    const r = window.__dxrAuto3D.state().renderers.find((x) => x.engine === 'WebGL');
    return r && { active: r.active, eye: r.eye, real: r.real, stats: r.stats, rampK: r.rampK, ramping: r.ramping, pageFrames: window.__pageFrames, frozen: window.__frozen, replay: r.gl && r.gl.replay };
  };
  const rest = {
    id: 'gl-od-rest', name: 'on-demand raw WebGL2 viewer, idle from before the eyes: a stereo pair at rest, following the eyes while the page draws nothing (replay)', shim: NEW,
    url: P + 'gl-object.html?scene=one&floor=1&ondemand=1', cfg: { rig: 'camera', eyeScale: 1 }, fake: { viewsAfterMs: 1500 },
    async run(pg, H) {
      await pg.waitForFunction(() => { const s = window.__dxrAuto3D && window.__dxrAuto3D.state(); const r = s && s.renderers.find((x) => x.active); return !!(r && r.stats.twoView > 90 && r.rampK === 1 && !r.ramping && window.__frozen); }, { timeout: 60000, polling: 200 });
      await H.sleep(500);
      const a = await pg.evaluate(stateOf), pa = await pg.evaluate(grab);
      // the eyes move (the runtime's shear halves) while the page stays idle
      await pg.evaluate(() => { window.__fakeXROpts.skew = 0.05; });
      await H.sleep(1500);
      const b = await pg.evaluate(stateOf), pb = await pg.evaluate(grab);
      const layerAt = await pg.evaluate(() => window.__fakeXR.layers[0] && window.__fakeXR.layers[0].at);
      const frozenAt = await pg.evaluate(() => window.__frozenAt);
      return { a, b, pa: { w: pa.w, h: pa.h, buf: Buffer.from(pa.b64, 'base64') }, pb: { w: pb.w, h: pb.h, buf: Buffer.from(pb.b64, 'base64') }, layerAt, frozenAt };
    },
    check(r, t, H) {
      t('converted, page idle', r.a && r.a.active && r.a.frozen, r.error || JSON.stringify(r.a && { active: r.a.active, frozen: r.a.frozen }));
      if (!r.a || !r.pa) return;
      t('the page\'s last frame was drawn before any eyes (views 1.5 s after the layer)', r.frozenAt > 0 && r.layerAt > 0 && r.frozenAt - r.layerAt < 1500, `layer at ${r.layerAt && r.layerAt.toFixed(0)}, page idle from ${r.frozenAt && r.frozenAt.toFixed(0)}`);
      const ew = r.a.eye[0];
      const s1 = H.bestShift(r.pa.buf, r.pa.w, r.pa.h, ew, Math.round(0.1 * ew));
      t(`at rest: right half = left half shifted ${Math.round(0.1 * ew)} px (0.1 x eye), drawn by a replay`, s1.zeroErr > 1 && Math.abs(s1.s - Math.round(0.1 * ew)) <= 1 && r.a.stats.replays > 0,
        `best shift ${s1.s} (residual ${s1.e.toFixed(2)}, MAE at 0 ${s1.zeroErr.toFixed(2)}), replays ${r.a.stats.replays}, ${JSON.stringify(r.a.replay)}`);
      const s2 = H.bestShift(r.pb.buf, r.pb.w, r.pb.h, ew, Math.round(0.05 * ew));
      t(`eyes moved, page idle: the pair follows (shift ${Math.round(0.05 * ew)} px)`, Math.abs(s2.s - Math.round(0.05 * ew)) <= 1, `best shift ${s2.s} (residual ${s2.e.toFixed(2)})`);
      t('not one page frame meanwhile; the replays drew it', r.b.pageFrames === r.a.pageFrames && r.b.stats.replays > r.a.stats.replays, `page frames ${r.a.pageFrames} -> ${r.b.pageFrames}, replays ${r.a.stats.replays} -> ${r.b.stats.replays}`);
    },
  };
  const obj = rigCase('gl-od-object', 'on-demand raw WebGL2 viewer, one object in 24 draws + floor, idle right after the layer: the surface read finishes from the replays -> object, display rig, core glass',
    P + 'gl-object.html?scene=one&floor=1&ondemand=1&split=24', 'display', 'a simple object',
    { fovDeg: FOV, ms: 30000, verdict: { object: true, like: true }, glass: 'display', front: true, lines: 1 });
  obj.shim = NEW;
  obj.fake = { viewsAfterMs: 1500 };
  const probe = obj.probe, chk = obj.check;
  obj.probe = new Function(`return (async () => {
    const p = await (${probe.toString()})();
    const R = window.__dxrAuto3D.state().renderers.find((x) => x.engine === 'WebGL');
    if (p) { p.surface = R && R.gl ? R.gl.surface : null; p.replay = R && R.gl ? R.gl.replay : null; p.frozen = window.__frozen; p.pageFrames = window.__pageFrames; p.replays = R && R.stats.replays; }
    return p;
  })();`);
  obj.check = (r, t, H, R) => {
    chk(r, t, H, R);
    const p = r.probe, S = p && p.surface;
    t('the page went idle right after the layer and drew nothing more', p && p.frozen === true, JSON.stringify(p && { frozen: p.frozen, pageFrames: p.pageFrames }));
    t('all 26 draws read back (24 parts + 2 floor quads), none unread', S && S.done >= 26 && S.bad === 0 && S.overflow === 0, JSON.stringify(S && { parts: S.parts, done: S.done, bad: S.bad, new: S.new, capt: S.capt, reads: S.reads, set: S.set }));
    t('the read was finished by replays (the page drew too few frames for it)', p && p.replays > 0, JSON.stringify(p && p.replay));
  };
  return [rest, obj];
}
