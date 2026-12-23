// The update feed Worker (services/update-feed) and the start page's side of the daily count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { countable, verifyOidc } from '../services/update-feed/worker.mjs';
import { readFeed } from '../js/version-check.js';

const ORIGIN = 'https://displayxr.github.io';
const ENV = { FEED_URL: 'https://up.invalid/feed.json', START_PAGE_ORIGIN: ORIGIN };
const req = (path, headers = {}, cf, method = 'GET') => {
  const r = new Request(`https://feed.invalid${path}`, { method });
  // Node's Request drops forbidden header names such as Origin, so carry them beside it.
  const all = new Headers(headers);
  return { url: r.url, method, cf, headers: { get: (k) => headers[k] ?? all.get(k) } };
};
const page = { Origin: ORIGIN, 'Sec-CH-UA-Platform': '"Windows"' };

function db({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    prepare: (sql) => ({ bind: (...a) => ({
      run: async () => { if (fail) throw new Error('down'); calls.push([sql, a]); },
      all: async () => { calls.push([sql, a]); return { results: [{ day: '2026-12-23', country: 'US', platform: 'mac', n: 3 }] }; },
    }) }),
  };
}
async function withFetch(fn, body) {
  const real = globalThis.fetch;
  globalThis.fetch = fn;
  try { return await body(); } finally { globalThis.fetch = real; }
}
async function hit(r, DB, upstream = async () => new Response('{"a":1}')) {
  const waits = [];
  const res = await withFetch(upstream, () => worker.fetch(r, { ...ENV, DB }, { waitUntil: (p) => waits.push(p) }));
  await Promise.all(waits);
  return res;
}

test('only the start page\'s first check of the day is countable', () => {
  assert.equal(countable(req('/feed.json?first=1', page), ENV), 'windows');
  assert.equal(countable(req('/feed.json?first=1', { ...page, 'Sec-CH-UA-Platform': '"macOS"' }), ENV), 'mac');
  assert.equal(countable(req('/feed.json', page), ENV), null);
  assert.equal(countable(req('/feed.json?first=1', { ...page, Origin: 'https://evil.invalid' }), ENV), null);
  assert.equal(countable(req('/feed.json?first=1', { Origin: ORIGIN }), ENV), null);
  assert.equal(countable(req('/feed.json?first=1', page, undefined, 'HEAD'), ENV), null);
});

test('a counted check stores day, country and platform, and nothing else', async () => {
  const d = db();
  const res = await hit(req('/feed.json?first=1', { ...page, 'CF-Connecting-IP': '203.0.113.9' }, { country: 'DE' }), d);
  assert.deepEqual(await res.json(), { a: 1 });
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(d.calls.length, 1);
  assert.deepEqual(d.calls[0][1], [new Date().toISOString().slice(0, 10), 'DE', 'windows']);
});

test('an unknown country is XX', async () => {
  const d = db();
  await hit(req('/feed.json?first=1', page, { country: 'T1' }), d);
  assert.equal(d.calls[0][1][1], 'XX');
});

test('a database failure still serves the feed; a feed failure is not counted', async () => {
  assert.equal((await hit(req('/feed.json?first=1', page), db({ fail: true }))).status, 200);
  const d = db();
  assert.equal((await hit(req('/feed.json?first=1', page), d, async () => { throw new Error('x'); })).status, 502);
  assert.equal(d.calls.length, 0);
});

test('the numbers are refused without a valid token, also when no issuer is set', async () => {
  const d = db();
  assert.equal((await hit(req('/stats'), d)).status, 401);
  assert.equal((await hit(req('/stats', { Authorization: 'Bearer a.b.c' }), d)).status, 401);
  assert.equal(d.calls.length, 0);
});

test('OIDC: accepts the website\'s token and refuses every altered one', async () => {
  const alg = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
  const good = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const other = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', good.publicKey)), kid: 'k1' };
  const env = { OIDC_ISS: 'https://i.invalid/t', OIDC_AUD: 'https://a.invalid/t', OIDC_SUB: 'owner:t:project:p:environment:production' };
  const now = 1_800_000_000_000;
  const claims = { iss: env.OIDC_ISS, aud: env.OIDC_AUD, sub: env.OIDC_SUB, exp: now / 1000 + 60, nbf: now / 1000 - 60 };
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const make = async (c = {}, h = {}, key = good) => {
    const body = `${enc({ alg: 'RS256', kid: 'k1', ...h })}.${enc({ ...claims, ...c })}`;
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(body));
    return `${body}.${Buffer.from(sig).toString('base64url')}`;
  };
  const ok = (t, e = env) => verifyOidc(t, e, { now, fetchKeys: async () => ({ keys: [jwk] }) });
  assert.equal(await ok(await make()), true);
  assert.equal(await ok(await make({ exp: now / 1000 - 1 })), false);
  assert.equal(await ok(await make({ aud: 'https://a.invalid/other' })), false);
  assert.equal(await ok(await make({ iss: 'https://i.invalid/other' })), false);
  assert.equal(await ok(await make({ sub: env.OIDC_SUB.replace('production', 'preview') })), false);
  assert.equal(await ok(await make({}, { alg: 'none' })), false);
  assert.equal(await ok(await make({}, { kid: 'k2' })), false);
  assert.equal(await ok(await make({}, {}, other)), false);
  assert.equal(await ok(await make(), { ...env, OIDC_SUB: '' }), false);
});

test('request logging stays off: logs would hold IP addresses', () => {
  const toml = readFileSync(new URL('../services/update-feed/wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[observability\]\nenabled = false/);
});

// ── The start page's side ────────────────────────────────────────────────────────────────

function stubStorage(t, { blocked = false } = {}) {
  const m = new Map();
  const had = globalThis.window;
  const no = () => { throw new Error('blocked'); };
  globalThis.window = { localStorage: blocked ? { getItem: no, setItem: no }
    : { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) } };
  t.after(() => { if (had === undefined) delete globalThis.window; else globalThis.window = had; });
}
const D1 = Date.UTC(2026, 11, 23, 12);
async function reads(times, down = () => false) {
  const urls = [];
  const out = await withFetch(async (u) => { urls.push(u); if (down(u)) throw new Error('down'); return new Response('{"v":1}'); },
    async () => { const o = []; for (const n of times) o.push(await readFeed(undefined, n)); return o; });
  return { urls, out };
}
const F = 'https://feed.displayxr.org/feed.json';
const U = 'https://updates.displayxr.org/feed.json';

test('one count per UTC day', async (t) => {
  stubStorage(t);
  assert.deepEqual((await reads([D1, D1 + 1000, D1 + 86400000])).urls, [`${F}?first=1`, F, `${F}?first=1`]);
});

test('blocked storage is never counted', async (t) => {
  stubStorage(t, { blocked: true });
  assert.deepEqual((await reads([D1, D1])).urls, [F, F]);
});

test('falls back to updates.displayxr.org, and that day can still be counted later', async (t) => {
  stubStorage(t);
  const bad = await reads([D1], (u) => u.startsWith(F));
  assert.deepEqual(bad.urls, [`${F}?first=1`, U]);
  assert.deepEqual(bad.out, [{ v: 1 }]);
  assert.deepEqual((await reads([D1])).urls, [`${F}?first=1`]);
});

test('no address answers: null, no exception', async (t) => {
  stubStorage(t);
  assert.deepEqual((await reads([D1], () => true)).out, [null]);
});
