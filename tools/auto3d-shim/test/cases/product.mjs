// Product-mode cases: the page gets what the browser injects (fake-host.js evaluating the built
// sentinel + core), no dev surface. They assert through window.__dxrFakeHost (loadCore calls,
// cap.save / cap.report records) and window.__fakeXR, never through window.__dxrAuto3D.
const read = () => {
  const H = window.__dxrFakeHost || null;
  const syms = Object.getOwnPropertySymbols(window).map((s) => Symbol.keyFor(s)).filter(Boolean);
  return {
    host: H && { loadCore: H.loadCore, saves: H.saves, reports: H.reports.map(({ status, engine, reason }) => ({ status, engine, reason })) },
    devSurface: typeof window.__dxrAuto3D, devReports: typeof window.__dxrAuto3DReports,
    hud: !!document.querySelector('[data-dxr-auto3d-hud]'),
    marker: window[Symbol.for('dxr.auto3d')], markerEnumerable: Object.prototype.propertyIsEnumerable.call(window, Symbol.for('dxr.auto3d')),
    syms, fake: { sessions: window.__fakeXR.sessions.length, layers: window.__fakeXR.layers.length },
  };
};
const liveAnd = (extra) => `(() => { const H = window.__dxrFakeHost; return !!(window.__frozen && ${extra} && window.__fakeXR.frames > 90); })()`;

export default function cases({ P, NEW, productShim }) {
  return [
    {
      id: 'p-smoke', name: 'product mode (fake host): three.js keyframes goes live; no dev surface; the page\'s test config is ignored',
      url: P + 'three-keyframes.html', shim: productShim({ decision: 'allow' }), cfg: { enabled: false, noLayer: true, holdMs: 1 },
      async run(page, h) {
        await page.waitForFunction(liveAnd("H && H.reports.some((r) => r.status === 'live')"), { timeout: 30000, polling: 100 });
        await h.sleep(300);
        return { P: await page.evaluate(read) };
      },
      check(r, t) {
        const X = r.P, H = X && X.host;
        t('went live', r.ok && H && H.reports.some((x) => x.status === 'live' && x.engine === 'three.js'), r.error || JSON.stringify(H && H.reports));
        t('cap.loadCore() called exactly once', H && H.loadCore === 1, `loadCore ${H && H.loadCore}`);
        const seq = H ? H.reports.map((x) => `${x.status}|${x.engine || ''}|${x.reason || ''}`) : [];
        t('reports are transitions only, converting before live', seq.length && seq.every((k, i) => i === 0 || k !== seq[i - 1]) && seq.findIndex((k) => k.startsWith('converting')) < seq.findIndex((k) => k.startsWith('live')), seq.join(' -> '));
        t('nothing saved', H && H.saves.length === 0, JSON.stringify(H && H.saves));
        t('no dev surface (no window.__dxrAuto3D, no HUD, no report log)', X && X.devSurface === 'undefined' && !X.hud && X.devReports === 'undefined', `__dxrAuto3D ${X && X.devSurface}, hud ${X && X.hud}, reports ${X && X.devReports}`);
        t('window.__dxrAuto3DTestCfg ignored outside dev (enabled:false / noLayer did not apply)', X && X.fake.layers === 1 && X.fake.sessions === 1, `sessions ${X && X.fake.sessions}, layers ${X && X.fake.layers}`);
        t('the only symbol on window is the value-only marker', X && X.marker === true && !X.markerEnumerable && X.syms.length === 1 && X.syms[0] === 'dxr.auto3d', `marker ${X && X.marker}, symbols ${X && JSON.stringify(X.syms)}`);
      },
    },
    {
      // A USER block outside dev: the sentinel stays detect-only and never loads the core; once it
      // detects the engine it reports { status: 'off', engine } once (the browser's re-enable offer).
      id: 'p-block', name: 'product mode, the user blocked the site: the core is never loaded, no session',
      url: P + 'three-keyframes.html', shim: productShim({ decision: 'block' }),
      async run(page, h) {
        await page.waitForFunction('window.__frozen', { timeout: 30000, polling: 100 });
        await h.sleep(1500);
        return { P: await page.evaluate(read) };
      },
      check(r, t) {
        const X = r.P, H = X && X.host;
        t('cap.loadCore() never called', r.ok && H && H.loadCore === 0, r.error || `loadCore ${H && H.loadCore}`);
        t('no session, no layer', X && X.fake.sessions === 0 && X.fake.layers === 0, JSON.stringify(X && X.fake));
        t('exactly one report: { status: off, engine: three.js }', H && H.reports.length === 1 && H.reports[0].status === 'off' && H.reports[0].engine === 'three.js', JSON.stringify(H && H.reports));
      },
    },
    {
      // THE BROWSER'S SWITCH, LIVE (v0.9.3; cap.listen): off and on again in the document as it stands. The browser
      // has stored the choice itself, so nothing is saved back; each call answers true (taken live, no reload).
      id: 'p-live-switch', name: 'product mode, the browser 3D switch (cap.listen): off live, on again live, nothing saved, no reload asked for',
      url: P + 'three-keyframes.html', shim: productShim({ decision: 'allow' }),
      async run(page, h) {
        await page.waitForFunction(liveAnd("H && H.reports.some((r) => r.status === 'live')"), { timeout: 30000, polling: 100 });
        const off = await page.evaluate('window.__dxrFakeHost.setEnabled(false)');
        await page.waitForFunction("window.__dxrFakeHost.reports.some((r) => r.status === 'off')", { timeout: 15000, polling: 100 }).catch(() => {});
        const mid = await page.evaluate(read);
        const n = mid.host.reports.length;
        const on = await page.evaluate('window.__dxrFakeHost.setEnabled(true)');
        await page.waitForFunction(`window.__dxrFakeHost.reports.slice(${n}).some((r) => r.status === 'live')`, { timeout: 20000, polling: 100 }).catch(() => {});
        return { off, on, mid, n, P: await page.evaluate(read) };
      },
      check(r, t) {
        const H = r.P && r.P.host, M = r.mid && r.mid.host;
        t('off: taken live (true), and the page reports off', r.ok && r.off === true && M && M.reports.some((x) => x.status === 'off'), r.error || JSON.stringify({ off: r.off, reports: M && M.reports.map((x) => x.status) }));
        t('on: taken live (true), and the page is live again', r.on === true && H && H.reports.slice(r.n).some((x) => x.status === 'live'), JSON.stringify({ on: r.on, reports: H && H.reports.map((x) => x.status) }));
        t('nothing saved back (the browser stored the choice)', H && H.saves.length === 0, JSON.stringify(H && H.saves));
        t('the core was loaded once', H && H.loadCore === 1, `loadCore ${H && H.loadCore}`);
      },
    },
    // BACK TO 3D, QUICKLY AND WITH THE INDICATOR KEPT (v0.9.4): on a canvas that was live before, where the browser
    // reports wovenState, the cover goes reHoldMs after the layer, not holdMs. Without wovenState the hold is holdMs.
    ...[['p-live-switch-fast', true], ['p-live-switch-fast-old', false]].map(([id, woven]) => ({
      id, name: woven ? 'product mode, the switch back on with wovenState: the cover goes well under holdMs after the layer' : 'the same on a browser without wovenState: the hold is holdMs as before',
      url: P + 'three-keyframes.html', shim: productShim({ decision: 'allow' }), fake: woven ? { wovenByCover: true } : undefined,
      async run(page, h) {
        await page.waitForFunction(liveAnd("H && H.reports.some((r) => r.status === 'live')"), { timeout: 30000, polling: 100 });
        await h.sleep(1500); // the first activation's cover is down
        await page.evaluate('window.__dxrFakeHost.setEnabled(false)');
        await page.waitForFunction("window.__dxrFakeHost.reports.some((r) => r.status === 'off')", { timeout: 15000, polling: 100 }).catch(() => {});
        await h.sleep(300);
        const n = (await page.evaluate(read)).host.reports.length;
        const m = await page.evaluate(`(async () => {
          const X = window.__fakeXR, n0 = X.layers.length;
          const cov = () => { const c = document.querySelector('[data-dxr-auto3d-cover]'); return !!(c && c.offsetWidth > 0 && c.offsetHeight > 0); };
          const on = window.__dxrFakeHost.setEnabled(true), t0 = performance.now();
          let up = false;
          while (performance.now() - t0 < 15000) {
            await new Promise((q) => requestAnimationFrame(q));
            if (X.layers.length <= n0) continue;
            if (cov()) up = true;
            else if (up) return { on, up, ms: performance.now() - X.layers[n0].at };
          }
          return { on, up, ms: -1 };
        })()`);
        await page.waitForFunction(`window.__dxrFakeHost.reports.slice(${n}).some((r) => r.status === 'live')`, { timeout: 20000, polling: 100 }).catch(() => {});
        return { m, n, P: await page.evaluate(read) };
      },
      check(r, t) {
        const H = r.P && r.P.host, after = H ? H.reports.slice(r.n).map((x) => x.status) : [], m = r.m || {};
        t('on: taken live, a cover went up over the new layer and came down', r.ok && m.on === true && m.up === true && m.ms > 0, r.error || JSON.stringify(m));
        if (woven) t('the cover came down well under holdMs (1200 ms) after the layer', m.ms > 0 && m.ms < 800, `${Math.round(m.ms)} ms`);
        else t('no wovenState: the cover stayed for holdMs (1200 ms)', m.ms >= 1150, `${Math.round(m.ms)} ms`);
        t('reports after the switch end live', after.includes('live'), JSON.stringify(after));
      },
    })),
    {
      id: 'p-live-switch-blocked', name: 'product mode, loaded BLOCKED: the switch on asks for the reload (false); off is taken (true); the core is never loaded',
      url: P + 'three-keyframes.html', shim: productShim({ decision: 'block' }),
      async run(page, h) {
        await page.waitForFunction('window.__frozen', { timeout: 30000, polling: 100 });
        await h.sleep(1000);
        const on = await page.evaluate('window.__dxrFakeHost.setEnabled(true)');
        const off = await page.evaluate('window.__dxrFakeHost.setEnabled(false)');
        return { on, off, P: await page.evaluate(read) };
      },
      check(r, t) {
        const H = r.P && r.P.host;
        t('on -> false (reload), off -> true', r.ok && r.on === false && r.off === true, r.error || JSON.stringify({ on: r.on, off: r.off }));
        t('cap.loadCore() never called, no session', H && H.loadCore === 0 && r.P.fake.sessions === 0, JSON.stringify({ loadCore: H && H.loadCore, fake: r.P && r.P.fake }));
      },
    },
    // ONLY A DOCUMENT THAT REFUSED AN ENGINE ASKS FOR THE RELOAD (v0.9.5, tester 2026-12-02: the switch back on
    // reloaded the page on sites with a frame that has no 3D in it; the browser reloads when ANY frame answers false).
    {
      id: 'p-live-switch-no-engine', name: 'product mode, a document with no engine (a frame of the tab): off is taken, and on again is taken too (no reload); the core is never loaded',
      url: P + 'plain-2000.html', shim: productShim({ decision: 'allow' }),
      async run(page, h) {
        await h.sleep(1500);
        const off = await page.evaluate('window.__dxrFakeHost.setEnabled(false)');
        const on = await page.evaluate('window.__dxrFakeHost.setEnabled(true)');
        return { on, off, P: await page.evaluate(read) };
      },
      check(r, t) {
        const H = r.P && r.P.host;
        t('off -> true, on -> true', r.ok && r.on === true && r.off === true, r.error || JSON.stringify({ on: r.on, off: r.off }));
        t('cap.loadCore() never called, no session', H && H.loadCore === 0 && r.P.fake.sessions === 0, JSON.stringify({ loadCore: H && H.loadCore, fake: r.P && r.P.fake }));
      },
    },
    {
      id: 'p-live-switch-off-early', name: 'product mode, switched off before the engine was found: the core loads switched off (no session); on again is taken live and the page converts',
      url: P + 'three-keyframes.html', shim: [...productShim({ decision: 'allow' }), 'window.__dxrEarly = window.__dxrFakeHost.setEnabled(false);'],
      async run(page, h) {
        await page.waitForFunction('window.__frozen', { timeout: 30000, polling: 100 });
        await h.sleep(1500);
        const mid = await page.evaluate(read), early = await page.evaluate('window.__dxrEarly');
        const on = await page.evaluate('window.__dxrFakeHost.setEnabled(true)');
        await page.waitForFunction("window.__dxrFakeHost.reports.some((r) => r.status === 'live')", { timeout: 20000, polling: 100 }).catch(() => {});
        return { early, on, mid, P: await page.evaluate(read) };
      },
      check(r, t) {
        const M = r.mid, H = r.P && r.P.host;
        t('off before the engine -> true; nothing converted while off (no session, no live report)', r.ok && r.early === true && M && M.fake.sessions === 0 && !M.host.reports.some((x) => x.status === 'live' || x.status === 'converting'), r.error || JSON.stringify({ early: r.early, mid: M && { fake: M.fake, reports: M.host.reports } }));
        t('on -> true (no reload), and the page went live', r.on === true && H && H.reports.some((x) => x.status === 'live'), JSON.stringify({ on: r.on, reports: H && H.reports }));
      },
    },
    {
      id: 'p-live-switch-blocked-early', name: 'product mode, loaded BLOCKED and switched on before any engine was refused: taken live (no reload), the page converts',
      url: P + 'three-keyframes.html', shim: [...productShim({ decision: 'block' }), 'window.__dxrEarly = window.__dxrFakeHost.setEnabled(true);'],
      async run(page, h) {
        await page.waitForFunction("window.__dxrFakeHost.reports.some((r) => r.status === 'live')", { timeout: 30000, polling: 100 }).catch(() => {});
        return { early: await page.evaluate('window.__dxrEarly'), P: await page.evaluate(read) };
      },
      check(r, t) {
        const H = r.P && r.P.host;
        t('on before any engine -> true, and the page went live', r.ok && r.early === true && H && H.reports.some((x) => x.status === 'live'), r.error || JSON.stringify({ early: r.early, reports: H && H.reports }));
      },
    },
    {
      id: 'p-live-switch-old-host', name: 'product mode, a browser without cap.listen: the sentinel registers nothing and converts as before',
      url: P + 'three-keyframes.html', shim: productShim({ decision: 'allow', noListen: true }),
      async run(page, h) {
        await page.waitForFunction(liveAnd("H && H.reports.some((r) => r.status === 'live')"), { timeout: 30000, polling: 100 });
        return { sw: await page.evaluate('window.__dxrFakeHost.setEnabled(false)'), P: await page.evaluate(read) };
      },
      check(r, t) {
        t('went live; no listener registered', r.ok && r.sw === 'no listener', r.error || String(r.sw));
      },
    },
    {
      id: 'p-double', name: 'double injection: product injector first, then the dev extension — the first injector wins',
      url: P + 'three-keyframes.html', shim: [...productShim({ decision: 'allow' }), ...NEW],
      async run(page, h) {
        await page.waitForFunction(liveAnd("H && H.reports.some((r) => r.status === 'live')"), { timeout: 30000, polling: 100 });
        await h.sleep(300);
        return { P: await page.evaluate(read) };
      },
      check(r, t) {
        const X = r.P, H = X && X.host;
        t('product went live, core loaded once', r.ok && H && H.loadCore === 1, r.error || `loadCore ${H && H.loadCore}`);
        t('the dev bundle stayed inert (no __dxrAuto3D, no HUD)', X && X.devSurface === 'undefined' && !X.hud, `__dxrAuto3D ${X && X.devSurface}`);
        t('one session, one layer', X && X.fake.sessions === 1 && X.fake.layers === 1, JSON.stringify(X && X.fake));
      },
    },
    {
      id: 'p-double-dev', name: 'double injection: the dev extension first, then the product injector — the dev bundle wins',
      url: P + 'three-keyframes.html', shim: [...NEW, ...productShim({ decision: 'allow' })],
      async run(page, h) {
        await page.waitForFunction(liveAnd("window.__dxrAuto3D && window.__dxrAuto3D.state().renderers.some((x) => x.active)"), { timeout: 30000, polling: 100 });
        await h.sleep(300);
        return { P: await page.evaluate(read) };
      },
      check(r, t) {
        const X = r.P, H = X && X.host;
        t('dev bundle live', r.ok && X && X.devSurface === 'object', r.error || `__dxrAuto3D ${X && X.devSurface}`);
        t('the product injector never loaded its core', H && H.loadCore === 0 && H.reports.length === 0, `loadCore ${H && H.loadCore}, reports ${H && H.reports.length}`);
        t('one session, one layer', X && X.fake.sessions === 1 && X.fake.layers === 1, JSON.stringify(X && X.fake));
      },
    },
  ];
}
