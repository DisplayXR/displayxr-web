// v0.9.10: the camera of an open scene follows a character (core followTick, T.follow). Page: pages/three-follow.html.
const probe = (hide) => new Function(`return (async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const read = () => { const R = window.__dxrAuto3D.state().renderers.find((x) => x.active), g = window.__fakeXR.lastRig;
    return R && { latched: R.openLatched, src: R.convergenceSource, follow: R.follow, focus: 1 / g.convergenceDiopters, m2v: g.metersToVirtual, ipd: g.ipdFactor }; };
  const t0 = performance.now();
  while (performance.now() - t0 < 12000 && !(read() || {}).latched) await sleep(100);
  window.__show();
  while (performance.now() - t0 < 20000) { const r = read(); if (r && r.follow && r.follow.w === 1) break; await sleep(100); }
  await sleep(1500);
  const on = read(), steps = [];
  let p = on;
  for (let i = 0; i < 60; i++) { await new Promise((r) => requestAnimationFrame(r)); const q = read(); steps.push(Math.abs(1 / q.focus - 1 / p.focus)); p = q; }
  if (!${hide}) return { on, step: Math.max(...steps) };
  window.__hide(); await sleep(4000);
  return { on, step: Math.max(...steps), off: read() };
})();`);
export default function cases({ P, NEW }) {
  const BASE = P + 'three-follow.html';
  const base = { shim: NEW, expect: 'convert', fovDeg: 40, ready: 'window.__ready' };
  const followed = (name) => (r, t) => {
    const p = r.probe, o = p && p.on;
    t('converted', r.ok, `${r.ms} ms`);
    t(`the focus is on the ${name} (5.5 to 6.6 units) in an open scene`, o && o.latched && o.focus > 5.2 && o.focus < 6.9, JSON.stringify(o));
    t('the scale is the one of a target at that distance', o && o.m2v > 5.2 && o.m2v < 6.9, o && `m2v ${o.m2v}`);
    t('the focus moves smoothly', p && p.step < 0.01, p && `largest step ${p.step} 1/unit`);
    t('one log line names it', r.log.filter((l) => l.includes(`the camera follows "${name}"`)).length === 1);
  };
  const fixed = (r, t) => {
    const o = r.probe && r.probe.on;
    t('converted', r.ok, `${r.ms} ms`);
    t('the open scene\'s fixed focus: 2 units, m2v 1', o && o.latched && o.focus === 2 && o.m2v === 1, JSON.stringify(o));
  };
  return [
    { ...base, id: 'follow-skinned', name: 'open scene, the camera follows an animated figure: focus and scale go to it, and back once it is gone', url: BASE + '?fig=skinned', probe: probe(true),
      check(r, t) { followed('runner')(r, t); const f = r.probe && r.probe.off; t('hidden: back to 2 units at m2v 1', f && Math.abs(f.focus - 2) < 1e-6 && f.m2v === 1, JSON.stringify(f)); } },
    { ...base, id: 'follow-mesh', name: 'open scene, the camera follows a plain mesh (a vehicle)', url: BASE + '?fig=mesh', probe: probe(false), check: followed('car') },
    { ...base, id: 'follow-off', name: 'A/B follow false: the fixed focus', url: BASE + '?fig=skinned', cfg: { follow: false }, probe: probe(false), check: fixed },
    { ...base, id: 'follow-none', name: 'open scene with nothing to follow: the fixed focus', url: BASE + '?fig=none', probe: probe(false), check: fixed },
    { ...base, id: 'follow-weapon', name: 'a thing the camera carries (first person) is not followed', url: BASE + '?fig=weapon', probe: probe(false), check: fixed },
    { ...base, id: 'follow-skyline', name: 'a far tower dead ahead is not followed', url: BASE + '?fig=skyline', probe: probe(false), check: fixed },
    // Each eye's render has its own frame number, so a page that uploads its camera once per number gets both eyes.
    ...[['own-camera', {}, true], ['own-camera-shared', { shareFrame: true }, false]].map(([id, cfg, both]) => ({
      ...base, id, name: both ? 'a page that uploads its camera once per renderer frame number: each eye gets its own' : 'A/B shareFrame true (0.9.9): both eyes get the left eye\'s camera',
      url: P + 'three-own-camera.html', cfg, fake: { nominal: [0, 0.1, 0.6], eyeX: 0.032 },
      probe: new Function('return new Promise((r) => setTimeout(() => r(window.__used.slice(-4)), 3000));'),
      check(r, t) {
        const p = r.probe || [], n = new Set(p.map((v) => v.toFixed(4))).size;
        t('converted', r.ok, `${r.ms} ms`);
        t(both ? 'two camera positions, one per eye' : 'one camera position for both eyes', n === (both ? 2 : 1), JSON.stringify(p));
      } })),
  ];
}
