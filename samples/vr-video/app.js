// VR video — VR180 / VR360 / fisheye video in an inline-3D window, from a file, a URL with DeoVR's
// file-name flags, or a DeoVR JSON document (library or single video). See index.html.

import { createInline3D } from '@displayxr/inline3d';
import { addPlayer, parseVrFilename, loadDeoVR, deovrToPlayer, looksLikeDeoVR, projectionLabel } from '@displayxr/inline3d/player';

const $ = (id) => document.getElementById(id);
const canvas = $('tile');
const cover = $('cover');
const facts = $('facts');

const wall = await createInline3D();
let player = null;
let label = null; // what was loaded, and how its projection was decided
let woven = null; // the player's firstWoven result
let tick = 0;

const LAYOUT_WORDS = { sbs: 'side by side', tb: 'top / bottom', mono: 'mono (one picture)' };

function fact(text, cls) {
  const s = document.createElement('span');
  s.textContent = text;
  if (cls) s.className = cls;
  return s;
}

/** The labels under the tile: honest about what is shown (3D or flat) and where the depth sits. */
function renderFacts() {
  const out = [];
  if (!player || !label) {
    out.push(fact('Nothing loaded'));
  } else {
    const vr = player.vr?.state();
    out.push(fact(label.name));
    if (vr) {
      out.push(fact(`${vr.label} · ${LAYOUT_WORDS[vr.layout]}`));
      out.push(fact(label.decidedBy));
    } else {
      out.push(fact(`flat · ${label.format === 'mono' ? '2D' : LAYOUT_WORDS[label.format] || label.format}`));
      out.push(fact(label.decidedBy));
    }
    if (woven === null) out.push(fact('starting…'));
    else if (woven.woven && (!vr || vr.stereo)) out.push(fact('3D: woven', 'ok'));
    else if (vr && !vr.stereo) out.push(fact('2D: a mono VR source has no depth'));
    else out.push(fact(wall.supported ? `2D: not woven (${woven.reason})` : '2D: no DisplayXR Browser — left eye shown flat', 'warn'));
    // Depth only means something when the pair is woven.
    const c = woven?.woven ? vr?.comfort : null;
    if (!woven?.woven) {
      /* flat: no depth to report */
    } else if (vr && vr.stereo && c && c.measured) {
      const txt = `depth: ${c.nearPct.toFixed(2)} % in front / ${(-c.farPct).toFixed(2)} % behind (panel width), view ${vr.effectiveFovDeg.toFixed(0)}°`;
      out.push(fact(c.fits ? txt : `over the comfort range — ${txt}`, c.fits ? 'ok' : 'warn'));
    } else if (vr && vr.stereo && c && c.mode === 'off') {
      out.push(fact('depth: as recorded (comfort fit off)', 'warn'));
    } else if (vr && vr.stereo) {
      out.push(fact('depth: measuring…'));
    }
    for (const u of label.unsupported || []) out.push(fact(`not supported: ${u}`, 'warn'));
  }
  facts.replaceChildren(...out);
}

function chapters(list) {
  const box = $('chapters');
  box.replaceChildren(
    ...(list || []).map((c) => {
      const b = document.createElement('button');
      const m = Math.floor(c.t / 60);
      b.textContent = `${m}:${String(Math.floor(c.t % 60)).padStart(2, '0')} ${c.name}`;
      b.onclick = () => player?.seek(c.t);
      return b;
    })
  );
}

/** Build a player for one title. The player's kind (VR or flat) is fixed when it is built. */
async function play(src, options, info) {
  player?.remove();
  cover.hidden = false; // woven-canvas rule 5: covered until the first woven frame
  woven = null;
  label = info;
  chapters(info.chapters);
  player = addPlayer(wall, canvas, src, { autoplay: true, loop: true, muted: true, skin: 'dock', ...options });
  window.__player = player;
  renderFacts();
  const mine = player;
  woven = await player.firstWoven;
  if (mine !== player) return;
  cover.hidden = true;
  renderFacts();
}

function nameOf(src) {
  if (typeof src !== 'string') return src?.name || 'local file';
  try {
    return decodeURIComponent(new URL(src, location.href).pathname.split('/').pop()) || src;
  } catch {
    return src;
  }
}

/** A plain video: the projection comes from DeoVR's file-name flags. */
function playVideo(src) {
  const name = nameOf(src);
  const t = parseVrFilename(name);
  const decidedBy = t.projection
    ? `from the file name (${t.tokens.map((x) => '_' + x).join(' ')})${t.layout ? '' : ', packing from the frame shape'}`
    : t.layout
      ? `no VR flag in the file name (${t.tokens.map((x) => '_' + x).join(' ')}): a flat stereo picture`
      : 'no VR flag in the file name: played as a flat side-by-side picture';
  return play(src, { projection: 'auto' }, { name, decidedBy, format: t.layout || 'sbs' });
}

async function playDeoVR(url) {
  facts.replaceChildren(fact(`reading ${url}…`));
  let doc;
  try {
    doc = await loadDeoVR(url);
  } catch (err) {
    facts.replaceChildren(fact(`could not read the DeoVR document: ${err.message}`, 'warn'));
    return;
  }
  if (doc.kind === 'library') {
    const lib = $('library');
    lib.replaceChildren(
      ...doc.scenes.map((s) => {
        const sec = document.createElement('section');
        const h = document.createElement('h2');
        h.textContent = s.name || 'Videos';
        const ul = document.createElement('ul');
        for (const it of s.items) {
          const li = document.createElement('li');
          const b = document.createElement('button');
          b.textContent = it.title || it.url;
          b.onclick = () => playDeoVR(it.url);
          li.append(b);
          ul.append(li);
        }
        sec.append(h, ul);
        return sec;
      })
    );
    facts.replaceChildren(fact(`DeoVR library: ${doc.scenes.reduce((n, s) => n + s.items.length, 0)} videos — pick one below`));
    return;
  }
  const dpr = window.devicePixelRatio || 1;
  const pixelHeight = wall.displayInfo?.displayPixelHeight || Math.round(screen.height * dpr);
  const v = deovrToPlayer(doc, { pixelHeight, canPlayType: (t) => document.createElement('video').canPlayType(t) });
  if (!v.src) {
    facts.replaceChildren(fact(doc.title || 'DeoVR video'), ...doc.unsupported.map((u) => fact(`not supported: ${u}`, 'warn')), fact('no playable source', 'warn'));
    return;
  }
  const how = `from DeoVR JSON (screenType ${doc.screenType}${doc.stereoMode ? ', stereoMode ' + doc.stereoMode : ''}) · ${v.source.resolution || '?'} lines ${v.source.encoding}`;
  await play(v.src, v.options, { name: doc.title || nameOf(v.src), decidedBy: how, format: doc.format, chapters: v.chapters, unsupported: v.unsupported });
}

function load(src) {
  $('library').replaceChildren();
  if (looksLikeDeoVR(src)) return playDeoVR(src);
  return playVideo(src);
}

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('url').value.trim();
  if (v) load(v);
});
$('file').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) {
    $('library').replaceChildren();
    playVideo(f);
  }
});

// The depth label follows the live fit.
setInterval(() => {
  if (player?.vr && ++tick) renderFacts();
}, 500);

const q = new URLSearchParams(location.search).get('src');
if (q) {
  $('url').value = q;
  load(q);
}
window.__wall = wall;
window.__projectionLabel = projectionLabel;
