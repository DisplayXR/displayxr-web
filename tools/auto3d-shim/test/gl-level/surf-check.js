// Evaluated in the viewer's frame by probe-skf.mjs --eval "$(cat surf-check.js)" (dev build): do the surface
// points the GL-level adapter read back land where the page draws? Each subject point, moved by its part's live
// matrix and projected with the page's own current P, must fall inside the frame; and on the page's last mono
// frame (the adapter's copy, left eye) it must land on a pixel that differs from the background at the corners.
(() => {
  const st = window.__dxrGlState && window.__dxrGlState();
  if (!st || !st.sf) return { error: 'no GL state' };
  const set = st.sf.frozen && st.sf.frozen !== true ? st.sf.frozen : st.sf.set;
  if (!set) return { error: 'no set', surface: st.sf.why };
  const P = st.g.P;
  let n = 0, inFrame = 0, behind = 0;
  const uv = [];
  for (const p of set.parts) {
    const m = p.m, q = p.pts;
    for (let i = 0; i < p.k * 3; i += 3) {
      const x = m[0] * q[i] + m[4] * q[i + 1] + m[8] * q[i + 2] + m[12], y = m[1] * q[i] + m[5] * q[i + 1] + m[9] * q[i + 2] + m[13], z = m[2] * q[i] + m[6] * q[i + 1] + m[10] * q[i + 2] + m[14];
      const cx = P[0] * x + P[8] * z, cy = P[5] * y + P[9] * z, w = P[3] * x + P[7] * y + P[11] * z + P[15];
      n++;
      if (!(w > 0)) { behind++; continue; }
      const u = cx / w, v = cy / w;
      if (Math.abs(u) <= 1 && Math.abs(v) <= 1) { inFrame++; if (uv.length < 6000) uv.push(u, v); }
    }
  }
  // the copy (left eye = left half of the store), read back
  const g = window.__dxrGlGrab && window.__dxrGlGrab('copy');
  if (!g) return { n, inFrame: inFrame / n, behind };
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = g.w; c.height = g.h;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const ew = g.w / 2, d = x.getImageData(0, 0, ew, g.h).data;
      const px = (X, Y) => { const i = (Math.min(g.h - 1, Math.max(0, Y)) * ew + Math.min(ew - 1, Math.max(0, X))) * 4; return [d[i], d[i + 1], d[i + 2]]; };
      const bg = [px(2, 2), px(ew - 3, 2), px(2, g.h - 3), px(ew - 3, g.h - 3)];
      const far = (a) => bg.every((b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > 24);
      let on = 0, k = 0;
      for (let i = 0; i < uv.length; i += 2) { k++; if (far(px(Math.round((uv[i] * 0.5 + 0.5) * ew), Math.round((0.5 - uv[i + 1] * 0.5) * g.h)))) on++; }
      // the same test on random pixels: what fraction of the frame the model covers
      let r = 0, rn = 0, seed = 7;
      for (let i = 0; i < 4000; i++) { seed = (seed * 1103515245 + 12345) >>> 0; const X = seed % ew; seed = (seed * 1103515245 + 12345) >>> 0; const Y = seed % g.h; rn++; if (far(px(X, Y))) r++; }
      res({ points: n, inFrame: +(inFrame / n).toFixed(3), behind, onModelPixels: +(on / k).toFixed(3), framePixelsOffBackground: +(r / rn).toFixed(3), note: 'left eye of the stereo copy; the eye shift moves pixels a little against the mono projection' });
    };
    img.src = g.png;
  });
})()
