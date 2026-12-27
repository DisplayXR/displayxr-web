// call/open-wait.js — how long a call waits for a camera or microphone that is slow to open.
//
// getUserMedia has no time limit: with an overloaded driver or browser it can stay pending for
// minutes, or for good. addCall() must not wait that long, or nobody can join. The time the user
// spends on the permission prompt never counts: the clock runs only while the permission reads
// 'granted'. Where the state cannot be read there is no limit, because a prompt may be open.

/** How long an open may take, with the permission granted, before the call goes on without it. */
export const OPEN_WAIT_MS = 10000;

/**
 * Wait for `work`, at most `ms` of granted time.
 * @param {Promise<any>} work
 * @param {{ name: 'camera'|'microphone', ms?: number, permissions?: any }} o
 * @returns {Promise<boolean>} true = `work` settled (await it for the result), false = still pending
 */
export function settlesInTime(work, { name, ms = OPEN_WAIT_MS, permissions = globalThis.navigator?.permissions }) {
  return new Promise((resolve) => {
    let timer = null;
    let status = null;
    let over = false;
    const check = () => {
      if (over) return;
      if (status.state === 'granted') timer ??= setTimeout(() => finish(false), ms);
      else {
        clearTimeout(timer);
        timer = null;
      }
    };
    const finish = (settled) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      status?.removeEventListener?.('change', check);
      resolve(settled);
    };
    work.then(
      () => finish(true),
      () => finish(true)
    );
    Promise.resolve()
      .then(() => permissions.query({ name }))
      .then((s) => {
        if (over) return;
        status = s;
        s.addEventListener?.('change', check);
        check();
      })
      .catch(() => {
        /* the state cannot be read: no limit */
      });
  });
}
