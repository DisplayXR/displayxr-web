// feed.displayxr.org: passes on the DisplayXR Browser's update feed and keeps one number per
// day, country and operating system: how many browsers opened their start page that day.
//
// WHAT IS STORED: (day, country, platform, count). Nothing else, ever: no IP address, no
// identifier, no User-Agent, no version, no time of day. The browser itself decides whether a
// check is its first of the UTC day (js/version-check.js) and says so with `?first=1`, so no
// identifier is needed to avoid counting it twice. Request logging is off (wrangler.toml).
//
// Counting must never get in the way of the feed: a failed write is dropped, and when this
// Worker is down the page reads updates.displayxr.org instead.

const PLATFORMS = { windows: 'windows', macos: 'mac', linux: 'linux', android: 'android' };

/** The platform to count a request under, or null when it must not be counted. */
export function countable(request, env) {
  if (request.method !== 'GET') return null;
  if (new URL(request.url).searchParams.get('first') !== '1') return null;
  if (request.headers.get('Origin') !== env.START_PAGE_ORIGIN) return null;
  // Low-entropy client hint, sent by default: "Windows", quotes included.
  const hint = (request.headers.get('Sec-CH-UA-Platform') || '').replace(/"/g, '').trim().toLowerCase();
  return PLATFORMS[hint] || null;
}

/** Two-letter country from Cloudflare's edge, "XX" when it does not know. */
export function countryOf(request) {
  const c = request.cf && request.cf.country;
  return typeof c === 'string' && /^[A-Z]{2}$/.test(c) ? c : 'XX';
}

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

async function addOne(env, day, country, platform) {
  try {
    await env.DB.prepare(
      'INSERT INTO active_browsers (day, country, platform, n) VALUES (?1, ?2, ?3, 1) ' +
      'ON CONFLICT (day, country, platform) DO UPDATE SET n = n + 1',
    ).bind(day, country, platform).run();
  } catch {
    /* a lost count is fine, a lost feed is not */
  }
}

async function feed(request, env, ctx) {
  const platform = countable(request, env);
  let up;
  try {
    up = await fetch(env.FEED_URL, { cf: { cacheTtl: 60, cacheEverything: true } });
  } catch {
    up = null;
  }
  const cors = { 'Access-Control-Allow-Origin': '*' };
  // The page then falls back to updates.displayxr.org, and does not mark the day as counted.
  if (!up || !up.ok) return new Response('feed unavailable', { status: 502, headers: cors });
  if (platform) ctx.waitUntil(addOne(env, utcDay(Date.now()), countryOf(request), platform));
  return new Response(up.body, {
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=60' },
  });
}

const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/**
 * Is `token` a valid Vercel OIDC token of the website's production deployment? A signed,
 * short-lived token instead of a shared secret: nothing to store or rotate on either side.
 * Closed when OIDC_ISS / OIDC_AUD / OIDC_SUB are not all set.
 */
export async function verifyOidc(token, env, { now = Date.now(), fetchKeys } = {}) {
  if (!env.OIDC_ISS || !env.OIDC_AUD || !env.OIDC_SUB) return false;
  try {
    const [h, p, s, extra] = String(token).split('.');
    if (!h || !p || !s || extra !== undefined) return false;
    const dec = (x) => JSON.parse(new TextDecoder().decode(b64url(x)));
    const header = dec(h);
    const claims = dec(p);
    if (header.alg !== 'RS256') return false;
    if (claims.iss !== env.OIDC_ISS || claims.sub !== env.OIDC_SUB) return false;
    if (![].concat(claims.aud).includes(env.OIDC_AUD)) return false;
    const t = now / 1000;
    if (!(claims.exp > t) || (claims.nbf !== undefined && claims.nbf > t + 60)) return false;
    // The key address comes from our own setting, never from the token.
    const load = fetchKeys || (async () => {
      const r = await fetch(`${env.OIDC_ISS}/.well-known/jwks`, { cf: { cacheTtl: 3600, cacheEverything: true } });
      return r.json();
    });
    const jwk = ((await load()).keys || []).find((k) => k.kid === header.kid && k.kty === 'RSA');
    if (!jwk) return false;
    const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, alg, false, ['verify']);
    return await crypto.subtle.verify(alg.name, key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
  } catch {
    return false;
  }
}

async function stats(request, env) {
  const headers = { 'Cache-Control': 'no-store' };
  const m = /^Bearer (.+)$/.exec(request.headers.get('Authorization') || '');
  if (!m || !(await verifyOidc(m[1], env))) return new Response('unauthorized', { status: 401, headers });
  const asked = Number(new URL(request.url).searchParams.get('days'));
  const days = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 400) : 90;
  const from = utcDay(Date.now() - (days - 1) * 86400000);
  // First full day of counting: readers average over days since then.
  const since = env.COUNT_START > from ? env.COUNT_START : from;
  const { results } = await env.DB.prepare(
    'SELECT day, country, platform, n FROM active_browsers WHERE day >= ?1 ORDER BY day, country, platform',
  ).bind(since).all();
  const rows = results.map((r) => ({ day: r.day, country: r.country, platform: r.platform, component: 'browser', count: r.n }));
  return Response.json({ generated: new Date().toISOString(), since, rows }, { headers });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('method not allowed', { status: 405 });
    if (pathname === '/feed.json') return feed(request, env, ctx);
    if (pathname === '/stats') return stats(request, env);
    return new Response('not found', { status: 404 });
  },
};
