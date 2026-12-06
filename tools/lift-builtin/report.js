// report.js — tells the DisplayXR Browser how many lifts are live in this document, so its tab-level
// "Convert to 3D" state (the shortcut, the app menu and the context menu) agrees with the chip.
// Pure apart from the injected fetch (unit-tested in test/lift-builtin-report.test.mjs).
//
// WIRE CONTRACT (the browser's side is the `convert` host of its displayxr-lift:// scheme handler):
//
//   POST displayxr-lift://convert
//   body: JSON text {"lifts": <integer >= 0>}   — the number of lifts live in THIS document now
//   no custom headers: the body is a string, so the request is CORS-simple (text/plain, no preflight)
//   answer: 204 from a browser that serves the host; anything else means it does not
//
// It is sent from the lift isolated world only (the browser refuses the host to any other world) and
// the browser keys it by the requesting frame, so the payload carries no identity. Every message is
// the full current count, never a delta: the last one to arrive is the truth.
//
// Ordering: one request at a time. A report() while a request is in flight marks the count dirty and
// one more request follows, carrying the count AT SEND TIME — so a burst (cancelAll removing three
// lifts) ends with exactly one message that has the final count, and an older count can never land
// after a newer one.
//
// An older browser does not serve the host: the first failure (a rejected fetch, a synchronous
// throw, or a non-2xx answer) is logged ONCE and turns reporting off for the document. report()
// never throws and its promise never rejects.

export const CONVERT_URL = 'displayxr-lift://convert';

/**
 * @param {{count: () => number, lost?: () => boolean, fetch?: Function, url?: string, warn?: (msg:string) => void}} o
 * @returns {{report: () => Promise<void>, readonly enabled: boolean, readonly sent: number}}
 */
export function createConvertReporter(o) {
  const url = o.url || CONVERT_URL;
  const warn = o.warn || ((m) => console.warn('[DisplayXR lift]', m));
  let enabled = true;
  let dirty = false;
  let sent = 0;
  let pump = null; // the in-flight drain, or null

  function stop(why) {
    if (!enabled) return;
    enabled = false;
    dirty = false;
    try {
      warn(`the browser does not take Convert state reports (${why}); not sending them again in this document`);
    } catch {
      /* a broken console must not break a lift */
    }
  }

  async function drain() {
    while (dirty && enabled) {
      dirty = false;
      let n = 0;
      try {
        n = Math.max(0, Math.floor(Number(o.count()) || 0));
      } catch {
        n = 0;
      }
      const f = o.fetch || globalThis.fetch;
      try {
        if (typeof f !== 'function') throw new Error('no fetch');
        sent++;
        // `lost: true` goes with a count of 0 only, and says the lifts ended by themselves (the
        // player took its video away and no other was found), not by the user's Exit or toggle: the
        // browser may then convert the player another way instead of calling the tab's Convert off.
        let lost = false;
        try {
          lost = n === 0 && typeof o.lost === 'function' && !!o.lost();
        } catch {
          lost = false;
        }
        const r = await f(url, { method: 'POST', body: JSON.stringify(lost ? { lifts: n, lost: true } : { lifts: n }) });
        if (!r || !r.ok) stop(`answer ${r ? r.status : 'none'}`);
      } catch (e) {
        stop((e && e.message) || String(e));
      }
    }
  }

  // A report() that lands after drain()'s loop ended but before its promise settled finds `pump`
  // still set; the restart below picks its dirty flag up, so no count is ever left unsent.
  function kick() {
    if (!pump) {
      pump = drain()
        .catch(() => {})
        .then(() => {
          pump = null;
          if (dirty && enabled) return kick();
        });
    }
    return pump;
  }

  return {
    report() {
      if (!enabled) return Promise.resolve();
      dirty = true;
      return kick();
    },
    get enabled() {
      return enabled;
    },
    /** Requests issued so far (diagnostics and tests). */
    get sent() {
      return sent;
    },
  };
}
