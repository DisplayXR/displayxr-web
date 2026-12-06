// The built-in's Convert state report (tools/lift-builtin/report.js, wired in entry.js): the
// DisplayXR Browser keeps one "Convert to 3D" state per tab and learns this document's live-lift
// count from `POST displayxr-lift://convert {"lifts": n}`. An older browser does not serve the host,
// so a failure must cost nothing: no throw, no rejection, one console line at most.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConvertReporter, CONVERT_URL } from '../tools/lift-builtin/report.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

function recorder(answer = () => ({ ok: true, status: 204 })) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    return answer(calls.length);
  };
  return { calls, fetch };
}

test('report: POSTs the full count to displayxr-lift://convert as a CORS-simple request', async () => {
  let n = 2;
  const { calls, fetch } = recorder();
  const r = createConvertReporter({ count: () => n, fetch });
  await r.report();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, CONVERT_URL);
  assert.equal(CONVERT_URL, 'displayxr-lift://convert');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers, undefined, 'no custom headers: no preflight');
  assert.deepEqual(calls[0].body, { lifts: 2 });
  n = 0;
  await r.report();
  assert.deepEqual(calls[1].body, { lifts: 0 });
});

test('report: a burst while a request is in flight ends with ONE more request carrying the final count', async () => {
  let n = 3;
  let release;
  const calls = [];
  const fetch = (url, init) => {
    calls.push(JSON.parse(init.body).lifts);
    return calls.length === 1 ? new Promise((res) => (release = () => res({ ok: true, status: 204 }))) : Promise.resolve({ ok: true, status: 204 });
  };
  const r = createConvertReporter({ count: () => n, fetch });
  const p = r.report();
  await tick();
  for (const k of [2, 1, 0]) {
    n = k;
    r.report();
  }
  release();
  await p;
  await tick();
  assert.deepEqual(calls, [3, 0], 'never an older count after a newer one');
});

test('report: a rejected fetch does not throw or reject; logged once; reporting stops', async () => {
  const warns = [];
  let fetches = 0;
  const r = createConvertReporter({
    count: () => 1,
    fetch: () => {
      fetches++;
      return Promise.reject(new TypeError('Failed to fetch'));
    },
    warn: (m) => warns.push(m),
  });
  await assert.doesNotReject(r.report());
  await assert.doesNotReject(r.report());
  assert.equal(fetches, 1);
  assert.equal(warns.length, 1);
  assert.equal(r.enabled, false);
});

test('report: a synchronous throw, a non-2xx answer and a missing fetch are all swallowed', async () => {
  for (const fetch of [
    () => {
      throw new Error('boom');
    },
    async () => ({ ok: false, status: 404 }),
    null,
  ]) {
    const warns = [];
    const prev = globalThis.fetch;
    if (fetch === null) globalThis.fetch = undefined;
    try {
      const r = createConvertReporter({ count: () => 1, fetch: fetch || undefined, warn: (m) => warns.push(m) });
      assert.doesNotThrow(() => r.report());
      await r.report();
      await r.report();
      assert.equal(warns.length, 1);
      assert.equal(r.enabled, false);
    } finally {
      globalThis.fetch = prev;
    }
  }
});

test('report: a throwing count() reports 0 instead of breaking', async () => {
  const { calls, fetch } = recorder();
  const r = createConvertReporter({
    count: () => {
      throw new Error('x');
    },
    fetch,
  });
  await r.report();
  assert.deepEqual(calls[0].body, { lifts: 0 });
});

// ── wired into the real built-in (entry.js), with lift() replaced by a fake handle factory ──────

function fakeVideo() {
  const attrs = {};
  return {
    tagName: 'VIDEO',
    paused: false,
    ended: false,
    readyState: 4,
    duration: 600,
    mediaKeys: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }),
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => (attrs[k] = String(v)),
    removeAttribute: (k) => delete attrs[k],
    hasAttribute: (k) => k in attrs,
  };
}

function fakeHandle() {
  const ls = new Map();
  const h = {
    liftState: 'ready',
    state: 'live',
    on(type, cb) {
      if (!ls.has(type)) ls.set(type, new Set());
      ls.get(type).add(cb);
      return () => ls.get(type).delete(cb);
    },
    emit(ev) {
      for (const cb of ls.get('statechange') || []) cb(ev);
    },
    dispose() {
      h.state = 'disposed';
      h.emit({ state: 'disposed' });
    },
    remove() {
      h.dispose();
    },
  };
  return h;
}

test('built-in: the count goes out after a lift, after the handle is disposed (Exit), and from cancelAll; a convertMain lift follows the player', async (t) => {
  const posts = [];
  const lost = [];
  const prev = { fetch: globalThis.fetch, document: globalThis.document, cfg: globalThis.__dxrLiftConfig };
  t.after(() => {
    globalThis.fetch = prev.fetch;
    globalThis.document = prev.document;
    globalThis.__dxrLiftConfig = prev.cfg;
  });
  globalThis.fetch = async (url, init) => {
    if (url === CONVERT_URL) {
      posts.push(JSON.parse(init.body).lifts);
      lost.push(JSON.parse(init.body).lost === true);
      return { ok: true, status: 204 };
    }
    throw new TypeError('no caps in this test'); // caps: the browser's hint decides
  };
  let video = fakeVideo();
  globalThis.document = {
    defaultView: { innerWidth: 1280, innerHeight: 720 },
    querySelectorAll: (sel) => (sel === 'video' ? [video] : []),
    elementsFromPoint: () => [],
  };
  const handles = [];
  globalThis.__dxrLiftConfig = {
    workers: 'main-thread',
    lift: async () => {
      const h = fakeHandle();
      handles.push(h);
      return h;
    },
  };
  await import('../tools/lift-builtin/entry.js');
  const L = globalThis.__dxrLift;
  assert.equal(L.convertState, true, 'advertised like liveStills');
  assert.equal(L.liveStills, true);
  const hint = { native: true, liftState: 'ready' };
  const settle = async () => {
    for (let i = 0; i < 5; i++) await tick();
  };

  let r = await L.convertMain('video', hint);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'lifted');
  await settle();
  assert.deepEqual(posts, [1], 'after the lift: 1');

  handles[0].dispose(); // the chip's Exit
  await settle();
  assert.equal(posts.at(-1), 0, 'after the handle is disposed: 0');

  video = fakeVideo();
  r = await L.convertMain('video', hint);
  assert.equal(r.action, 'lifted');
  await settle();
  assert.equal(posts.at(-1), 1);

  L.cancelAll();
  await settle();
  assert.equal(posts.at(-1), 0, 'after cancelAll: 0');
  assert.equal(L.status().lifts.length, 0);

  const before = posts.length;
  L.cancelAll(); // nothing live: still answers, with 0
  await settle();
  assert.equal(posts.length, before + 1);
  assert.equal(posts.at(-1), 0);

  // MAIN FOLLOW: a player that replaces its <video> element between clips (a pre-roll, the next
  // item) must not end the conversion the command started; the count stays up over the gap.
  const wait = (ms) => new Promise((res) => setTimeout(res, ms));
  const disconnect = (h) => {
    h.state = 'disposed';
    h.emit({ state: 'disposed', reason: 'disconnected' });
  };
  video = fakeVideo();
  r = await L.convertMain('video', hint);
  assert.equal(r.action, 'lifted');
  await settle();
  assert.equal(posts.at(-1), 1);
  const mark = posts.length;
  let made = handles.length;
  video = null; // the player takes the element out; the next one appears a moment later
  disconnect(handles.at(-1));
  await settle();
  assert.equal(posts.at(-1), 1, 'still 1 while the next video is looked for');
  assert.equal(L.status().lifts.length, 0);
  video = fakeVideo();
  await wait(700);
  assert.equal(L.status().lifts.length, 1, 'the next main video is converted');
  assert.equal(handles.length, made + 1);
  assert.ok(!posts.slice(mark).includes(0), 'no 0 was reported over the gap');

  // Exit on the followed lift ends the following: nothing is converted after it.
  made = handles.length;
  handles.at(-1).dispose();
  video = fakeVideo();
  await wait(700);
  assert.equal(posts.at(-1), 0);
  assert.equal(handles.length, made, 'no new lift after Exit');

  // A swap after a toggle-off is not followed either.
  r = await L.convertMain('video', hint);
  assert.equal(r.action, 'lifted');
  r = await L.convertMain('video', hint);
  assert.equal(r.action, 'removed');
  made = handles.length;
  video = fakeVideo();
  await wait(700);
  assert.equal(handles.length, made);
  assert.equal(L.status().lifts.length, 0);
  assert.equal(posts.at(-1), 0);

  // No next video within the window: the following ends and the count goes to 0.
  r = await L.convertMain('video', hint);
  assert.equal(r.action, 'lifted');
  await settle();
  video = null;
  disconnect(handles.at(-1));
  await wait(8600);
  assert.equal(posts.at(-1), 0, 'gave up after the window');
  assert.equal(lost.at(-1), true, 'and says the lift was lost, not ended by the user');
  assert.ok(lost.slice(0, -1).every((l) => l === false), 'no other report says lost');
});
