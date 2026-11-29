// player/deovr.js — read DeoVR's JSON formats into player options. PREVIEW tier. Pure (no DOM);
// `loadDeoVR` takes a `fetch`.
//
// Two documents (DeoVR's "Developer: JSON API"):
//   library    { scenes: [{ name, list: [{ title, videoLength, thumbnailUrl, video_url }] }] }
//              — `video_url` points at a per-video document.
//   per video  { title, id, videoLength, is3d, screenType, stereoMode, thumbnailUrl,
//                encodings: [{ name, videoSources: [{ resolution, url }] }],
//                timeStamps: [{ ts, name }], path? }
//              screenType flat | dome (180) | sphere (360) | fisheye (180) | mkx200 | rf52 (and the
//              mkx220 / vrca220 / fisheye190 lens names the file-name flags use); stereoMode
//              sbs | tb | cuv | off. `path` is an image or an HLS stream.
// A `deovr://https://host/video.json` link is the same document behind DeoVR's URL scheme.
//
// Not handled (reported in `unsupported`, never guessed): stereoMode 'cuv' (a Canon RF5.2 layout
// this player does not unpack; played as SBS circles, which may be wrong), HLS `.m3u8` (no native
// HLS in Chromium; this module bundles no hls.js), and image `path`s (the player plays video).

const SCREEN_TYPES = Object.freeze({
  flat: { projection: 'flat' },
  dome: { projection: 'equirect180' },
  sphere: { projection: 'equirect360' },
  fisheye: { projection: 'fisheye', fisheyeFovDeg: 180 },
  fisheye180: { projection: 'fisheye', fisheyeFovDeg: 180 },
  fisheye190: { projection: 'fisheye', fisheyeFovDeg: 190 },
  rf52: { projection: 'fisheye', fisheyeFovDeg: 190 },
  mkx200: { projection: 'fisheye', fisheyeFovDeg: 200 },
  mkx220: { projection: 'fisheye', fisheyeFovDeg: 220 },
  vrca220: { projection: 'fisheye', fisheyeFovDeg: 220 },
});

/** `deovr://https://…` → `https://…`; anything else unchanged. */
export function resolveDeoVRUrl(s) {
  if (typeof s !== 'string') return s;
  const m = s.trim().match(/^deovr:\/\/(.+)$/i);
  if (!m) return s.trim();
  const rest = m[1];
  return /^https?:\/\//i.test(rest) ? rest : 'https://' + rest.replace(/^\/+/, '');
}

/** True for a `deovr://` link or a URL whose path ends in `.json`. */
export function looksLikeDeoVR(s) {
  if (typeof s !== 'string') return false;
  if (/^deovr:\/\//i.test(s.trim())) return true;
  return /\.json$/i.test(s.split('#')[0].split('?')[0]);
}

/** screenType + stereoMode + is3d → `{ projection, fisheyeFovDeg, format, unsupported }`. */
export function deovrProjection(screenType, stereoMode, is3d) {
  const unsupported = [];
  const st = typeof screenType === 'string' ? screenType.toLowerCase() : 'flat';
  let p = SCREEN_TYPES[st];
  if (!p) {
    unsupported.push(`screenType "${screenType}" (played flat)`);
    p = SCREEN_TYPES.flat;
  }
  const sm = typeof stereoMode === 'string' ? stereoMode.toLowerCase() : null;
  let format;
  if (is3d === false || sm === 'off' || sm === 'mono') format = 'mono';
  else if (sm === 'tb') format = 'tb';
  else if (sm === 'sbs') format = 'sbs';
  else if (sm === 'cuv') {
    format = 'sbs';
    unsupported.push('stereoMode "cuv" (Canon layout not unpacked; played as side-by-side, which may be wrong)');
  } else format = is3d ? 'sbs' : 'mono';
  return { projection: p.projection, fisheyeFovDeg: p.fisheyeFovDeg || 180, format, unsupported };
}

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : typeof x === 'string' && x.trim() && Number.isFinite(+x) ? +x : null);
const str = (x) => (typeof x === 'string' && x ? x : null);

/** Encoding name → a canPlayType string (a guess from the name DeoVR uses). */
export function encodingMime(name) {
  const n = String(name || '').toLowerCase();
  if (/h\.?265|hevc|hvc1/.test(n)) return 'video/mp4; codecs="hvc1.1.6.L150.B0"';
  if (/av1/.test(n)) return 'video/mp4; codecs="av01.0.12M.08"';
  if (/vp9/.test(n)) return 'video/webm; codecs="vp9"';
  if (/h\.?264|avc/.test(n)) return 'video/mp4; codecs="avc1.640033"';
  return null;
}

/**
 * Parse a DeoVR document. Returns `{ kind: 'library', scenes }`, `{ kind: 'video', … }`, or throws a
 * TypeError naming what is missing. URLs are resolved against `baseUrl` when given.
 */
export function parseDeoVR(json, { baseUrl } = {}) {
  const doc = typeof json === 'string' ? JSON.parse(json) : json;
  if (!doc || typeof doc !== 'object') throw new TypeError('DeoVR: not a JSON object.');
  const abs = (u) => {
    if (!str(u)) return null;
    try {
      return baseUrl ? new URL(u, baseUrl).href : u;
    } catch {
      return u;
    }
  };
  if (Array.isArray(doc.scenes)) {
    return {
      kind: 'library',
      scenes: doc.scenes.map((s) => ({
        name: str(s?.name) || '',
        items: (Array.isArray(s?.list) ? s.list : []).map((e) => ({
          title: str(e?.title) || '',
          duration: num(e?.videoLength),
          thumbnail: abs(e?.thumbnailUrl),
          url: abs(e?.video_url ?? e?.videoUrl),
        })).filter((e) => e.url),
      })),
    };
  }
  const encodings = Array.isArray(doc.encodings) ? doc.encodings : [];
  const sources = [];
  for (const enc of encodings) {
    for (const vs of Array.isArray(enc?.videoSources) ? enc.videoSources : []) {
      const url = abs(vs?.url);
      if (url) sources.push({ encoding: str(enc?.name) || '', resolution: num(vs?.resolution) || 0, url, type: encodingMime(enc?.name) });
    }
  }
  const path = abs(doc.path);
  if (!sources.length && !path) throw new TypeError('DeoVR: neither a library (scenes) nor a video (encodings / path).');
  const is3d = doc.is3d === undefined ? undefined : !!doc.is3d;
  const pr = deovrProjection(doc.screenType, doc.stereoMode, is3d);
  const unsupported = [...pr.unsupported];
  if (path && /\.m3u8(\?|#|$)/i.test(path)) unsupported.push('HLS path (no native HLS; use an encodings source)');
  else if (path && /\.(jpe?g|png|webp|avif|gif)(\?|#|$)/i.test(path)) unsupported.push('image path (the player plays video)');
  return {
    kind: 'video',
    id: doc.id ?? null,
    title: str(doc.title) || '',
    duration: num(doc.videoLength),
    is3d: is3d ?? pr.format !== 'mono',
    screenType: str(doc.screenType) || 'flat',
    stereoMode: str(doc.stereoMode) || null,
    projection: pr.projection,
    fisheyeFovDeg: pr.fisheyeFovDeg,
    format: pr.format,
    poster: abs(doc.thumbnailUrl),
    chapters: (Array.isArray(doc.timeStamps) ? doc.timeStamps : [])
      .map((t) => ({ t: num(t?.ts), name: str(t?.name) || '' }))
      .filter((c) => c.t !== null)
      .sort((a, b) => a.t - b.t),
    sources,
    path,
    unsupported,
  };
}

/**
 * Pick one source from a parsed video by the display's size: the smallest `resolution` (the frame's
 * height in lines, as DeoVR lists it) at or above `targetLines`, else the largest; among playable
 * ones when `canPlayType` is given (a source whose codec the browser refuses is skipped; an unknown
 * codec counts as playable). `maxLines` caps what a decoder is asked for (default 4096).
 */
export function pickDeoVRSource(video, { targetLines = 2160, maxLines = 4096, canPlayType } = {}) {
  let list = (video?.sources || []).filter((s) => !s.resolution || s.resolution <= maxLines);
  if (!list.length) list = [...(video?.sources || [])];
  if (typeof canPlayType === 'function') {
    const ok = list.filter((s) => !s.type || canPlayType(s.type) !== '');
    if (ok.length) list = ok;
  }
  if (!list.length) return null;
  const up = list.filter((s) => s.resolution >= targetLines).sort((a, b) => a.resolution - b.resolution);
  if (up.length) return up[0];
  return [...list].sort((a, b) => b.resolution - a.resolution)[0];
}

/**
 * A parsed DeoVR video → `{ src, options, chapters, unsupported, source }` for `addPlayer(wall,
 * canvas, src, options)`. `display.pixelHeight` (physical px; default 2160) sets the target. For a
 * spherical source, the window shows only part of each eye, so the target is the panel's height
 * scaled by how much of the eye's height a life-size-or-wider window spans (≈ 1/0.6 → ×1.67).
 */
export function deovrToPlayer(video, { pixelHeight = 2160, maxLines = 4096, canPlayType } = {}) {
  if (!video || video.kind !== 'video') throw new TypeError('deovrToPlayer: pass a parsed DeoVR video (parseDeoVR(...).kind === "video").');
  const spherical = video.projection !== 'flat';
  const targetLines = Math.round(pixelHeight * (spherical ? 1.67 : 1));
  const source = pickDeoVRSource(video, { targetLines, maxLines, canPlayType });
  const options = {
    projection: video.projection,
    format: video.format,
    title: video.title || undefined,
    poster: video.poster || undefined,
  };
  if (video.projection === 'fisheye') options.fisheyeFovDeg = video.fisheyeFovDeg;
  return { src: source ? source.url : null, options, chapters: video.chapters, unsupported: video.unsupported, source };
}

/** Fetch and parse a DeoVR document (a `deovr://` link or a JSON URL). */
export async function loadDeoVR(url, { fetch: f = globalThis.fetch } = {}) {
  const href = resolveDeoVRUrl(url);
  const res = await f(href);
  if (!res.ok) throw new Error(`DeoVR: ${href} answered ${res.status}.`);
  return parseDeoVR(await res.json(), { baseUrl: href });
}
