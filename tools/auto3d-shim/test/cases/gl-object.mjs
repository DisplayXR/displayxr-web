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
    one('gl-obj-inside', 'raw WebGL2, the camera inside a room with pillars around it: camera rig', '?scene=inside', 'camera', 'object test: not an object|open scene|surrounded',
      { until: 'R.rigScale && S.rigMode === "camera" && (R.verdict || R.openLatched)', surf: { reads: 1 } }),
  ];
}
