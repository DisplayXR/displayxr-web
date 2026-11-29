// Recon: the screen-space draws (labels, icons, pins) of ONE Google Maps Globe-view + 3D frame: the full
// shader sources of every program that draws to the screen WITHOUT a clip matrix, with its state at the
// draw (depth test / depth write / blend), its attributes, uniforms and bound textures, and whether it
// comes after the terrain. Stock headless Chrome, no shim. Never signs in.
// Usage: node recon-labels.mjs [url] [--out out/labels.json]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, mapsGlobe3D, sleep, drag } from './live-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const url = argv.find((a) => /:\/\//.test(a)) || 'https://www.google.com/maps/@37.8009429,-122.4058,836a,35y,39.22t/data=!3m1!1e3?entry=ttu';
const outI = argv.indexOf('--out'); const out = outI >= 0 ? argv[outI + 1] : join(here, 'out', 'labels.json');
mkdirSync(dirname(out), { recursive: true });

const HOOK = `(() => {
  const R = (self.__rl = { armed: 0, frame: null, progs: new Map() });
  const src = new WeakMap(), type = new WeakMap(), pid = new WeakMap(), vs = new WeakMap(), fs = new WeakMap(), locName = new WeakMap();
  const st = new WeakMap(); let n = 0; const bufs = new WeakMap(); let arr = null; R.mats = [];
  const S = (g) => { let s = st.get(g); if (!s) st.set(g, (s = { prog: null, fbo: null, clip: new WeakMap() })); return s; };
  const isClip = (m) => !(Math.abs(m[3]) < 1e-6 && Math.abs(m[7]) < 1e-6 && Math.abs(m[11]) < 1e-6 && Math.abs(m[15] - 1) < 1e-6);
  const raf = requestAnimationFrame.bind(self);
  const loop = () => { if (R.armed === 1) { R.frame = []; R.armed = 2; } else if (R.armed === 2 && R.frame.length) { R.armed = 3; } raf(loop); }; raf(loop);
  for (const P of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    const w = (k, f) => { const o = P[k]; if (!o) return; P[k] = function () { return f.call(this, o, arguments); }; };
    w('createShader', function (o, a) { const s = o.apply(this, a); type.set(s, a[0]); return s; });
    w('shaderSource', function (o, a) { src.set(a[0], String(a[1])); return o.apply(this, a); });
    w('createProgram', function (o, a) { const p = o.apply(this, a); pid.set(p, ++n); return p; });
    w('attachShader', function (o, a) { (type.get(a[1]) === 0x8B31 ? vs : fs).set(a[0], a[1]); return o.apply(this, a); });
    w('bindBuffer', function (o, a) { if (a[0] === 0x8892) arr = a[1]; return o.apply(this, a); });
    w('bufferData', function (o, a) { if (a[0] === 0x8892 && arr && typeof a[1] === 'number' && a[1] < 4e6) bufs.set(arr, new Uint8Array(a[1])); if (a[0] === 0x8892 && arr && a[1] && a[1].byteLength && a[1].byteLength < 4e6) { try { const d = a[1]; bufs.set(arr, (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d)).slice()); } catch (e) {} } return o.apply(this, a); });
    w('bufferSubData', function (o, a) { if (a[0] === 0x8892 && arr) { const h = bufs.get(arr); if (h && a[2] && a[2].byteLength) { try { const d = a[2]; const u = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d); h.set(u.subarray(0, Math.max(0, Math.min(u.length, h.length - a[1]))), a[1]); } catch (e) {} } } return o.apply(this, a); });
    w('useProgram', function (o, a) { S(this).prog = a[0]; return o.apply(this, a); });
    w('bindFramebuffer', function (o, a) { if (a[0] !== 0x8CA8) S(this).fbo = a[1]; return o.apply(this, a); });
    w('getUniformLocation', function (o, a) { const l = o.apply(this, a); if (l) locName.set(l, a[1]); return l; });
    w('uniformMatrix4fv', function (o, a) { const s = S(this); if (s.prog && a[2] && a[2].length >= 16) { let m = s.clip.get(s.prog); if (!m) s.clip.set(s.prog, (m = {})); m[locName.get(a[0]) || '?'] = isClip(a[2]); if (isClip(a[2]) && R.armed === 2 && R.mats.length < 300) R.mats.push(Array.from(a[2]).slice(0, 16)); } return o.apply(this, a); });
    for (const dn of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) w(dn, function (o, a) {
      if (R.armed === 2 && R.frame.length < 400) {
        const s = S(this), g = this, p = s.prog, m = p && s.clip.get(p);
        const clip = !!m && Object.values(m).some(Boolean);
        const id = p ? pid.get(p) : 0;
        const tex = [];
        for (let u = 0; u < 8; u++) { g.activeTexture(g.TEXTURE0 + u); const t = g.getParameter(g.TEXTURE_BINDING_2D); if (t) tex.push(u); }
        const d = { dn, n: a[1], inst: a[3] || a[4] || 0, prog: id, fbo: s.fbo ? 'fbo' : 'default', clip, depthTest: g.isEnabled(g.DEPTH_TEST), depthMask: g.getParameter(g.DEPTH_WRITEMASK), blend: g.isEnabled(g.BLEND), vp: Array.from(g.getParameter(g.VIEWPORT)).join(','), tex };
        R.frame.push(d);
        if (!clip && p) { try { const vsrc = src.get(vs.get(p)) || ''; const zn = (vsrc.match(/gl_Position[.]z[ ]*=[ ]*([A-Za-z_0-9]+)[ ]*;/) || [])[1]; if (zn) { const loc = g.getAttribLocation(p, zn); if (loc >= 0) { const b = g.getVertexAttrib(loc, g.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING), h = b && bufs.get(b); const stv = g.getVertexAttrib(loc, g.VERTEX_ATTRIB_ARRAY_STRIDE) || 4, off = g.getVertexAttribOffset(loc, g.VERTEX_ATTRIB_ARRAY_POINTER), ty = g.getVertexAttrib(loc, g.VERTEX_ATTRIB_ARRAY_TYPE); if (h && ty === 0x1406) { const dv = new DataView(h.buffer); const first = a[1] || 0, cnt = a[2] || 0; const zs = []; for (let i = first; i < first + cnt && zs.length < 2000; i++) { const o2 = off + i * stv; if (o2 + 4 <= h.length) zs.push(dv.getFloat32(o2, true)); } d.z = { attr: zn, n: zs.length, uniq: [...new Set(zs.map((x) => x.toFixed(5)))].length, min: Math.min(...zs), max: Math.max(...zs), sample: zs.filter((_, i) => i % 6 === 0).slice(0, 40) }; } else d.z = { attr: zn, nobuf: !h, ty }; } } } catch (e) { d.zerr = String(e); } }
        if (p && !R.progs.has(id)) {
          const attrs = []; const na = g.getProgramParameter(p, g.ACTIVE_ATTRIBUTES); for (let i = 0; i < na; i++) { const x = g.getActiveAttrib(p, i); attrs.push(x.name + ':' + x.type + 'x' + x.size); }
          const unis = []; const nu = g.getProgramParameter(p, g.ACTIVE_UNIFORMS); for (let i = 0; i < nu; i++) { const x = g.getActiveUniform(p, i); unis.push(x.name + ':' + x.type + 'x' + x.size); }
          R.progs.set(id, { vs: src.get(vs.get(p)) || '', fs: src.get(fs.get(p)) || '', attrs, unis, matrices: m || null });
        }
      }
      return o.apply(this, a);
    });
  }
})();`;

const { browser, page, log } = await launch({ inject: [HOOK] });
await page.goto(url, { waitUntil: 'load', timeout: 60000 }).catch((e) => console.log('goto', e.message));
await mapsGlobe3D(page);
await drag(page, 40, 10);
await page.evaluate(() => { self.__rl.armed = 1; });
await drag(page, 10, 0, { steps: 4 });
await sleep(1500);
const res = await page.evaluate(() => ({ mats: self.__rl.mats, frame: self.__rl.frame, progs: Object.fromEntries([...self.__rl.progs].filter(([id]) => (self.__rl.frame || []).some((d) => d.prog === id))) }));
writeFileSync(out, JSON.stringify(res, null, 1));
const sum = {}; for (const d of res.frame || []) { const k = `p${d.prog} ${d.dn} clip=${d.clip} fbo=${d.fbo} dt=${d.depthTest} dm=${d.depthMask} bl=${d.blend} tex=${d.tex}`; sum[k] = (sum[k] || 0) + 1; }
console.log(JSON.stringify(sum, null, 1));
for (const d of res.frame || []) if (d.z || d.zerr) console.log('p' + d.prog, d.dn, d.n, JSON.stringify(d.z || d.zerr));
{ const M = res.mats || []; const zs = M.map((m) => m[14] / m[15]).sort((a, b) => a - b); const fit = M.slice(0, 5).map((m) => { const al = (m[2] * m[3] + m[6] * m[7] + m[10] * m[11]) / (m[3] * m[3] + m[7] * m[7] + m[11] * m[11]); return { alpha: al, beta: m[14] - al * m[15], w0: m[15] }; }); console.log('clip mats', M.length, 'tile-origin ndc z', zs[0], zs[zs.length >> 1], zs[zs.length - 1], 'alpha/beta', JSON.stringify(fit)); }
console.log('order:', (res.frame || []).map((d) => 'p' + d.prog + (d.clip ? 'c' : '')).join(' '));
await page.screenshot({ path: out.replace(/\.json$/, '.png') });
console.log(log.filter((l) => /PAGEERROR/.test(l)).slice(0, 5).join('\n'));
await browser.close();
