// deovr-shim/hook.js — runs in deovr.com's MAIN world at document_start, before the page's own
// scripts. It only OBSERVES: it notes every <video> the page creates (deovr.com plays from a
// detached element it never puts in the DOM) and every JSON body the page parses with
// Response.json() (client navigation loads the next video's projectionParams that way). The
// adapter (adapter.js, a module injected later) reads both from one symbol-keyed record.
(() => {
  const KEY = Symbol.for('dxr.deovr');
  if (window[KEY]) return;
  const rec = { videos: [], json: [], lastPlayed: null };
  Object.defineProperty(window, KEY, { value: rec, enumerable: false });

  const createElement = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, opts) {
    const el = createElement.call(this, tag, opts);
    if (typeof tag === 'string' && tag.toLowerCase() === 'video') {
      rec.videos.push(new WeakRef(el));
      if (rec.videos.length > 64) rec.videos.splice(0, rec.videos.length - 64);
    }
    return el;
  };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (this instanceof HTMLVideoElement) {
      rec.lastPlayed = new WeakRef(this);
      if (!rec.videos.some((r) => r.deref() === this)) rec.videos.push(new WeakRef(this));
    }
    return play.apply(this, arguments);
  };
  // The server streams page state in inline <script>s that remove themselves once run; keep the
  // text of the ones that carry projectionParams (the open video's record is in one of them).
  rec.scripts = [];
  // Keep the node, not its text: a mutation record can arrive while the parser is still filling a
  // long script in, and a removed node keeps its text.
  const keep = (n) => {
    if (n.nodeName === 'SCRIPT' && !n.src) {
      rec.scripts.push(n);
      if (rec.scripts.length > 300) rec.scripts.shift();
    }
  };
  const mo = new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) keep(n);
  });
  mo.observe(document, { childList: true, subtree: true });
  addEventListener('load', () => setTimeout(() => mo.disconnect(), 15000), { once: true });
  const json = Response.prototype.json;
  Response.prototype.json = function () {
    const p = json.apply(this, arguments);
    p.then((v) => {
      rec.json.push(v);
      if (rec.json.length > 32) rec.json.shift();
      rec.onJson?.(v);
    }, () => {});
    return p;
  };
})();
