// deovr-shim/params.js — what deovr.com says about a video, turned into how DisplayXR shows it.
// Pure (no DOM): the adapter and test/params.test.mjs both import it.
//
// deovr.com's player reads `projectionParams: { projection, format, viewAngle }` (its renderer's
// enums, read from the shipped bundle, 2026-11-28):
//   projection  0 EQUIRECT · 1 FISHEYE · 2 FLAT
//   format      0 MONO     · 1 TOP_BOTTOM · 2 SIDE_BY_SIDE
//   viewAngle   180 / 360 for equirect, the lens's field for fisheye (190, 200, 220)
// When a video carries none, the page falls back to `autodetectedProjectionParams`, and then
// to its own default. We fall back to the title's words (VR180, 360, 3D, SBS ...) and the
// frame's aspect, and say so (`decidedBy`).

/** @typedef {{ projection: 'flat'|'equirect180'|'equirect360'|'fisheye', layout: 'sbs'|'tb'|'mono', fisheyeFovDeg: number, decidedBy: string }} Plan */

/**
 * @param {{projection?:number, format?:number, viewAngle?:number}|null|undefined} pp
 * @returns {Plan|null} null when `pp` states neither a projection nor a format
 */
export function planFromParams(pp) {
  if (!pp || typeof pp !== 'object') return null;
  const hasProj = Number.isFinite(pp.projection);
  const hasFmt = Number.isFinite(pp.format);
  if (!hasProj && !hasFmt) return null;
  const angle = Number.isFinite(pp.viewAngle) && pp.viewAngle > 0 ? pp.viewAngle : 180;
  let projection = 'equirect180';
  let fisheyeFovDeg = 0;
  if (pp.projection === 2) projection = 'flat';
  else if (pp.projection === 1) {
    projection = 'fisheye';
    fisheyeFovDeg = Math.min(250, Math.max(120, angle));
  } else projection = angle >= 270 ? 'equirect360' : 'equirect180';
  const layout = pp.format === 2 ? 'sbs' : pp.format === 1 ? 'tb' : pp.format === 0 ? 'mono' : 'sbs';
  return { projection, layout, fisheyeFovDeg, decidedBy: 'deovr.com projectionParams' };
}

/**
 * The fallback: a title such as "… (VR180 3D)" or "TITANIC VR 360", then the frame's aspect.
 * @param {string} title
 * @param {number} aspect  videoWidth / videoHeight (0 = unknown)
 * @returns {Plan}
 */
export function planFromTitle(title, aspect) {
  const t = ` ${String(title || '').toLowerCase()} `;
  const has = (re) => re.test(t);
  let projection = null;
  let fisheyeFovDeg = 0;
  if (has(/\bfisheye\s*190\b|\brf52\b/)) (projection = 'fisheye'), (fisheyeFovDeg = 190);
  else if (has(/\bmkx\s*200\b/)) (projection = 'fisheye'), (fisheyeFovDeg = 200);
  else if (has(/\b(mkx|vrca)\s*220\b/)) (projection = 'fisheye'), (fisheyeFovDeg = 220);
  else if (has(/\bfisheye\b/)) (projection = 'fisheye'), (fisheyeFovDeg = 180);
  else if (has(/\b360\b|\bvr\s*360\b|360°/)) projection = 'equirect360';
  else if (has(/\b180\b|\bvr\s*180\b|180°/)) projection = 'equirect180';
  let layout = null;
  if (has(/\b(sbs|lr|3dh|side[\s-]?by[\s-]?side)\b/)) layout = 'sbs';
  else if (has(/\b(tb|ou|3dv|over[\s-]?under|top[\s-]?bottom)\b/)) layout = 'tb';
  else if (has(/\b3d\b/) && aspect > 0) layout = aspect >= 1.6 ? 'sbs' : 'tb';
  if (!projection && !layout) {
    // No words at all: a 2:1 frame on a VR site is almost always VR180 side by side; a 16:9
    // frame is a flat 2D video.
    if (aspect >= 1.9 && aspect <= 2.1) return { projection: 'equirect180', layout: 'sbs', fisheyeFovDeg: 0, decidedBy: 'guessed from the 2:1 frame' };
    return { projection: 'flat', layout: 'mono', fisheyeFovDeg: 0, decidedBy: 'guessed: no 3D words, not 2:1' };
  }
  if (!projection) projection = 'flat';
  if (!layout) {
    // VR180 is stereo SBS by convention; 360 is mono unless the frame is square-ish (TB).
    if (projection === 'equirect360') layout = aspect > 0 && aspect < 1.3 ? 'tb' : 'mono';
    else if (projection === 'flat') layout = 'mono';
    else layout = aspect > 0 && aspect < 1.3 ? 'tb' : 'sbs';
  }
  return { projection, layout, fisheyeFovDeg, decidedBy: 'the title' };
}

/** deovr.com's CDN names files `<id>_<lines>p.mp4`; the id is what the page data is keyed on. */
export function videoIdFromUrl(url) {
  const m = /\/(\d{2,})_\d{3,4}p[._]/.exec(String(url || ''));
  return m ? m[1] : null;
}

/** A short line for the badge: "VR180 · side by side". */
export function planLabel(p) {
  const proj = { flat: 'Flat', equirect180: 'VR180', equirect360: 'VR360', fisheye: `Fisheye ${p.fisheyeFovDeg || 180}°` }[p.projection];
  const lay = { sbs: 'side by side', tb: 'top / bottom', mono: '2D' }[p.layout];
  return `${proj} · ${lay}`;
}

/**
 * The page's serialized state as TEXT (seroval: `media:$R[29]={id:"143797",…,projectionParams:
 * $R[42]={format:2,viewAngle:180,projection:0},…}`). The open video's record sits inside a
 * resolved loader promise, which no walk of live objects can reach, so read it from the inline
 * script: from `id:"<id>"` to the next record (`mediaType:` appears once per media record).
 * @returns {{pp: object, title: string}|null}
 */
export function paramsFromScriptText(text, id) {
  if (!text || !id) return null;
  const re = new RegExp(`\\bid:"${String(id).replace(/\D/g, '')}"`, 'g');
  let m;
  while ((m = re.exec(text))) {
    const from = m.index;
    const firstType = text.indexOf('mediaType:', from);
    const nextType = firstType < 0 ? -1 : text.indexOf('mediaType:', firstType + 10);
    const end = nextType < 0 ? Math.min(text.length, from + 60000) : Math.min(nextType, from + 60000);
    const seg = text.slice(from, end);
    const at = seg.indexOf('projectionParams:');
    if (at < 0) continue;
    // Only the three scalars: a fisheye record nests `lensCorrections:[{…}]` in the same object.
    const body = seg.slice(at, at + 600);
    const pp = {};
    for (const k of ['format', 'viewAngle', 'projection']) {
      const km = new RegExp(`[{,]${k}:(-?\\d+(?:\\.\\d+)?)`).exec(body);
      if (km) pp[k] = Number(km[1]);
    }
    if (!Object.keys(pp).length) continue;
    const tm = /\btitle:"((?:[^"\\]|\\.)*)"/.exec(seg);
    let title = '';
    if (tm) {
      try { title = JSON.parse(`"${tm[1]}"`); } catch { title = tm[1]; }
    }
    return { pp, title };
  }
  return null;
}

/**
 * Walk any JSON-ish value for objects that carry `projectionParams` with an `id`, and record
 * them. deovr.com keeps its page data in seroval's `self.$R` array and Solid's `_$HY.r`, and
 * client navigation fetches more as JSON; the same walk reads all three.
 * @param {unknown} root
 * @param {Map<string, {pp: object, title: string}>} into
 * @param {number} [budget=60000]  nodes visited at most
 */
export function harvestParams(root, into, budget = 60000) {
  const seen = new WeakSet();
  const stack = [root];
  let n = 0;
  while (stack.length && n++ < budget) {
    const v = stack.pop();
    if (!v || typeof v !== 'object' || seen.has(v)) continue;
    seen.add(v);
    try {
      if (!Array.isArray(v) && v.projectionParams && typeof v.projectionParams === 'object' && v.id != null) {
        into.set(String(v.id), { pp: { ...v.projectionParams }, title: typeof v.title === 'string' ? v.title : '' });
      }
      if (Array.isArray(v)) for (let i = v.length - 1; i >= 0; i--) stack.push(v[i]);
      else for (const k of Object.keys(v)) {
        const c = v[k];
        if (c && typeof c === 'object') stack.push(c);
      }
    } catch {
      /* a getter that throws: skip it */
    }
  }
  return into;
}
