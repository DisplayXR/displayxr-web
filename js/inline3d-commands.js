// inline3d-commands.js — @displayxr/inline3d/commands: a plain-English command bar for a page.
//
// Voice agents that operate a computer by looking at the screen (OpenAI's Skydive, screen readers'
// voice control, Claude's computer use) cannot reach a WebGL canvas: a drag or a wheel has no name,
// and a woven tile shows them a side-by-side pair. What they CAN do is find a labelled text box,
// type into it and press Enter, and click buttons that say what they do. This module gives a page
// exactly that, and nothing else:
//
//   installCommandBar({ target, commands, pages })
//
// puts one compact, opaque bar in a corner of the page: a "Command" box, a Run button, a status
// line that says what happened (aria-live), and a few labelled buttons. What it understands:
//
//   - target (optional): anything with the orbit-pose surface every SDK viewer shares —
//     nudgePose / setPose / resetPose / getPose (SceneViewer, the PlayCanvas viewer, and so
//     handle.viewer of addModel / addSplat). Then "rotate left 45", "tilt up", "turn around",
//     "zoom in", "zoom out 50%", "front / back / left / right / top / bottom view", "spin",
//     "stop", "reset" move it. Pass a function to follow a handle that is replaced at runtime.
//   - commands (optional): the page's own verbs, tried FIRST: { match, run, label?, example? }.
//     A globe page adds "fly to <place>", a player adds "pause". run() returning false passes the
//     command on (to the next page command, then the built-ins).
//   - pages (optional): a site's page list. Then "open <page>", "next demo", "previous demo",
//     "home" navigate, alongside the always-on "back", "forward", "reload", "scroll down / up /
//     to the top / to the bottom" and "fullscreen".
//
// It is 2D page chrome, so the woven-canvas rules apply to where a page puts it, not to the module:
// it is opaque (no backdrop-filter, rule 10), smaller than any tile (rule 8), and it carries
// `data-inline3d-overlay` so an older, exclusion-era browser treats it as an overlay too (free on a
// draw-order browser). It imports nothing; the parser is a pure function (parseCommand) so pages
// and tests can use it without a DOM.

const POSITIONS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];
const DEFAULT_Z = 900; // the same layer as installHint: above page chrome, below modal sheets

// ------------------------------------------------------------------------------------ parsing

const NUMBER_WORDS = [
  ['one hundred eighty', 180], ['one eighty', 180], ['two seventy', 270], ['forty five', 45], ['forty-five', 45],
  ['ninety', 90], ['sixty', 60], ['forty', 40], ['thirty', 30], ['twenty', 20], ['fifteen', 15], ['ten', 10],
  ['five', 5], ['four', 4], ['three', 3], ['two', 2], ['one', 1],
];

/** The first number in `t` (digits or a few spoken words), or null. */
function numberIn(t) {
  const m = t.match(/-?\d+(?:\.\d+)?/);
  if (m) return parseFloat(m[0]);
  for (const [w, n] of NUMBER_WORDS) if (new RegExp(`\\b${w}\\b`).test(t)) return n;
  return null;
}

/** "a lot" doubles a default step, "a little" halves it. */
function magnitude(t) {
  if (/\b(a lot|way|much|lots|far|really)\b/.test(t)) return 2;
  if (/\b(a (little|bit)|slightly|tiny|small|bit)\b/.test(t)) return 0.5;
  return 1;
}

const DIRECTION = /\b(counter ?clockwise|anti ?clockwise|clockwise|left|right|up|down)\b/;

const VIEW_WORDS = {
  front: 'front', back: 'back', rear: 'back', behind: 'back', left: 'left', right: 'right',
  top: 'top', above: 'top', overhead: 'top', bottom: 'bottom', below: 'bottom', underneath: 'bottom',
  underside: 'bottom', side: 'right', profile: 'right',
};

/**
 * The yaw / pitch that faces each named side toward the viewer, in the SDK viewers' convention:
 * Ry(+yaw) swings the near face toward +x (right) and Rx(+pitch) toward −y (down), so showing the
 * subject's LEFT side is yaw +90 and showing its TOP is pitch +90 (a viewer clamps that to its
 * pitchLimit).
 */
export const COMMAND_VIEWS = Object.freeze({
  front: Object.freeze({ yaw: 0, pitch: 0 }),
  back: Object.freeze({ yaw: 180, pitch: 0 }),
  left: Object.freeze({ yaw: 90, pitch: 0 }),
  right: Object.freeze({ yaw: -90, pitch: 0 }),
  top: Object.freeze({ yaw: 0, pitch: 90 }),
  bottom: Object.freeze({ yaw: 0, pitch: -90 }),
});

/** Lower-case, strip politeness and trailing punctuation: "Please, rotate it left!" → "rotate it left". */
export function normalizeCommand(text) {
  let t = String(text ?? '').toLowerCase().trim().replace(/[.!?,]+$/g, '').replace(/,/g, ' ').replace(/\s+/g, ' ');
  t = t.replace(/^((please|ok|okay|now|and|hey|so|can you|could you|would you|i want to|i'd like to|let'?s|let me)\s+)+/, '');
  return t.replace(/\s+please$/, '').trim();
}

/**
 * Parse one plain-English command into an action, or null when it is not one of the built-ins.
 * Pure: no DOM, no state. Kinds:
 *   { kind: 'rotate', yaw, pitch, roll }  degrees to ADD (SDK viewer convention, see COMMAND_VIEWS)
 *   { kind: 'zoom', factor }              > 1 closer / bigger
 *   { kind: 'view', name }                a COMMAND_VIEWS key
 *   { kind: 'spin', on, speed? }          speed in degrees / second
 *   { kind: 'reset' }
 *   { kind: 'nav', action, page? }        'back' | 'forward' | 'reload' | 'home' | 'next' | 'previous' | 'open'
 *   { kind: 'scroll', to }                'up' | 'down' | 'top' | 'bottom'
 *   { kind: 'fullscreen' } | { kind: 'help' } | { kind: 'hide' }
 */
export function parseCommand(text) {
  const t = normalizeCommand(text);
  if (!t) return null;
  let m;

  if (/^(help|commands|\?|what can (i|you) (say|do))\b/.test(t)) return { kind: 'help' };
  if (/\bfull ?screen\b/.test(t)) return { kind: 'fullscreen' };
  if (/^(hide|close|minimi[sz]e) (the )?(command|commands|command bar|bar)\b/.test(t)) return { kind: 'hide' };

  // ---- browser navigation
  if (/^(go )?back\b(?! view| side)|^previous page\b/.test(t) && !/\bview\b/.test(t)) return { kind: 'nav', action: 'back' };
  if (/^(go )?forward\b|^next page\b/.test(t)) return { kind: 'nav', action: 'forward' };
  if (/^(reload|refresh)\b/.test(t)) return { kind: 'nav', action: 'reload' };
  if (/^(go )?home\b|^(open |go to )?(the )?(home|start|landing) ?page\b/.test(t)) return { kind: 'nav', action: 'home' };
  if (/^(next|following) (demo|sample|page|example)\b/.test(t)) return { kind: 'nav', action: 'next' };
  if (/^(previous|prev|last) (demo|sample|example)\b/.test(t)) return { kind: 'nav', action: 'previous' };
  if ((m = t.match(/^(open|go to|navigate to|show me|take me to|switch to|load)\s+(the\s+)?(.+?)(\s+(demo|sample|page|example))?$/))) {
    const page = m[3].trim();
    if (/^(next|following)$/.test(page)) return { kind: 'nav', action: 'next' };
    if (/^(previous|prev|last)$/.test(page)) return { kind: 'nav', action: 'previous' };
    if (/^(home|start|landing)( page)?$/.test(page)) return { kind: 'nav', action: 'home' };
    if (!VIEW_WORDS[page.replace(/\s*(view|side)$/, '')]) return { kind: 'nav', action: 'open', page };
  }
  if ((m = t.match(/^scroll( the page)?( to the| to)? (up|down|top|bottom)\b/)) || (m = t.match(/^(page) (up|down)\b/))) {
    return { kind: 'scroll', to: m[3] || m[2] };
  }

  // ---- spin / stop / reset
  if (/^(stop|freeze|halt|hold still|stay still|don'?t move)\b|\bstop (spinning|rotating|turning)\b|\bspin off\b|\bno spin\b/.test(t)) {
    return { kind: 'spin', on: false };
  }
  if (/\b(spin|spinning|turntable|auto ?-?rotate|keep (rotating|turning|spinning))\b/.test(t) && numberIn(t) == null && !/\baround\b/.test(t)) {
    const dir = /\b(left|counter ?clockwise|anti ?clockwise)\b/.test(t) ? -1 : 1;
    const speed = /\b(fast|quick)\b/.test(t) ? 60 : /\bslow(ly)?\b/.test(t) ? 8 : 20;
    return { kind: 'spin', on: true, speed: dir * speed };
  }
  if (/^(reset|start over|recenter|recentre|default view)\b/.test(t)) return { kind: 'reset' };

  // ---- named views ("back view", "show me the top", "look from the left", "top")
  {
    const v = t.match(/\b(front|back|rear|behind|left|right|top|above|overhead|bottom|below|underneath|underside|side|profile)\b/);
    if (v && !/^(rotate|turn|spin|tilt|orbit|pan|move|roll|zoom|scroll|steer|fly)\b/.test(t) &&
      (/\b(view|side|from|angle)\b/.test(t) || /^(show( me)?|see|look at)( the)? /.test(t) ||
        /^(front|back|rear|top|bottom|left|right)$/.test(t))) {
      return { kind: 'view', name: VIEW_WORDS[v[1]] };
    }
  }

  // ---- zoom
  if (/\bzoom\b|\bcloser\b|\bfarther\b|\bfurther\b|\bmagnify\b|\benlarge\b|^(bigger|smaller|make it (bigger|smaller))$/.test(t)) {
    const out = /\b(out|farther|further|back|away|smaller)\b/.test(t);
    const n = numberIn(t);
    let f;
    if (n == null) f = 1.4 ** magnitude(t);
    else if (/%|percent/.test(t) || n > 10) f = 1 + n / 100; // "zoom in 50%" / "zoom in 50"
    else f = Math.max(1.05, n); // "zoom in 2x"
    return { kind: 'zoom', factor: out ? 1 / f : f };
  }

  // ---- rotate / tilt / roll
  if (/\b(rotate|turn|spin|twist|swivel|tilt|roll|flip|pitch|yaw|orbit|upside down|around)\b/.test(t) || /^(left|right|up|down)\b/.test(t)) {
    const n = numberIn(t);
    if (/\bupside down\b/.test(t) || (/^flip\b/.test(t) && !DIRECTION.test(t))) return { kind: 'rotate', yaw: 0, pitch: 180, roll: 0 };
    if (/\baround\b/.test(t) && !DIRECTION.test(t)) return { kind: 'rotate', yaw: 180, pitch: 0, roll: 0 };
    let d = (t.match(DIRECTION) || [])[1] || (/\b(tilt|pitch)\b/.test(t) ? 'up' : 'right');
    const step = d === 'up' || d === 'down' ? 20 : 30;
    let deg = n != null ? Math.abs(n) : /\bquarter\b/.test(t) ? 90 : /\bhalf\b/.test(t) ? 180 : step * magnitude(t);
    if (/\broll\b/.test(t) || /clockwise/.test(d)) {
      // roll is counter-clockwise as the viewer sees it (OrbitPose.roll)
      const ccw = /counter|anti|left/.test(d);
      return { kind: 'rotate', yaw: 0, pitch: 0, roll: ccw ? deg : -deg };
    }
    d = d.replace(/\s/g, '');
    return {
      kind: 'rotate',
      yaw: d === 'left' ? -deg : d === 'right' ? deg : 0,
      pitch: d === 'up' ? -deg : d === 'down' ? deg : 0,
      roll: 0,
    };
  }
  return null;
}

/** Split "rotate left then zoom in; top view" into its commands. */
export function splitCommands(text) {
  return String(text ?? '')
    .split(/\s*(?:;|\band then\b|\bthen\b|\n)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

// ------------------------------------------------------------------------------------ pages

/** Score how well `query` names `page` ({ name, href, words? }); 0 = not at all. */
export function matchPage(query, page) {
  const q = normalizeCommand(query).replace(/\b(the|a|an|demo|sample|page|example)\b/g, ' ').replace(/[-_]/g, ' ').trim();
  if (!q) return 0;
  const hay = `${page.name || ''} ${page.words || ''} ${String(page.href || '').replace(/[/._-]+/g, ' ')}`.toLowerCase();
  if (normalizeCommand(page.name || '') === q) return 1000;
  let s = 0;
  for (const w of q.split(/\s+/)) if (w.length > 1 && new RegExp(`\\b${w.replace(/[^a-z0-9]/g, '')}`).test(hay)) s += w.length;
  return s;
}

function samePage(a, b) {
  try {
    const x = new URL(a, location.href), y = new URL(b, location.href);
    const strip = (p) => p.replace(/index\.html?$/, '').replace(/\/+$/, '');
    return x.origin === y.origin && strip(x.pathname) === strip(y.pathname);
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------ the bar

function len(v, fallback) {
  if (typeof v === 'number' && Number.isFinite(v)) return `${v}px`;
  if (typeof v === 'string' && v.trim() && !/[;{}]/.test(v)) return v.trim();
  return fallback;
}

const ROOT_CSS = (position, offset, z) => {
  const [v, h] = position.split('-');
  return [
    'position:fixed',
    `${v}:var(--dxr-commands-y,${len(offset.y, '12px')})`,
    `${h}:var(--dxr-commands-x,${len(offset.x, '12px')})`,
    `z-index:var(--dxr-commands-z,${Number.isFinite(z) ? Math.round(z) : DEFAULT_Z})`,
    'box-sizing:border-box',
    'width:min(360px,calc(100vw - 24px))',
    'font:14px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif',
    'color:#f4f6fb',
    // Opaque: a translucent or frosted bar over a woven tile is the rule-10 case.
    'background:#15192a',
    'border:1px solid #3a4468',
    'border-radius:12px',
    'box-shadow:0 2px 10px rgba(0,0,0,.35)',
    'padding:10px',
  ].join(';');
};
const BTN_CSS =
  'font:inherit;font-size:13px;color:#f4f6fb;background:#243052;border:1px solid #3d4d80;border-radius:8px;padding:6px 8px;cursor:pointer;min-height:32px';
const PRIMARY_CSS = BTN_CSS + ';background:#3461e0;border-color:#6b8cff;font-weight:600';
const INPUT_CSS =
  'flex:1;min-width:0;font:inherit;font-size:16px;color:#fff;background:#0d1224;border:2px solid #4d7cff;border-radius:8px;padding:7px 9px';

const TARGET_BUTTONS = [
  ['⟲ Left', 'rotate left 30', 'Rotate left'],
  ['⟳ Right', 'rotate right 30', 'Rotate right'],
  ['↑ Up', 'tilt up 20', 'Tilt up'],
  ['↓ Down', 'tilt down 20', 'Tilt down'],
  ['＋ Zoom', 'zoom in', 'Zoom in'],
  ['－ Zoom', 'zoom out', 'Zoom out'],
  ['↻ Spin', 'spin', 'Spin'],
  ['⌂ Reset', 'reset', 'Reset view'],
];

const HELP_TARGET = 'rotate left 45 · tilt up · turn around · zoom in · zoom out 50% · back view · top view · spin · stop · reset';
const HELP_NAV = 'back · forward · reload · scroll down · scroll to the top · fullscreen';
const HELP_PAGES = 'open <page> · next demo · previous demo · home';

/**
 * Put the command bar on the page. Always returns a handle; outside a document (SSR, a worker)
 * it is inert. See commands.d.ts for the options.
 */
export function installCommandBar(opts = {}) {
  const commands = Array.isArray(opts.commands) ? opts.commands.filter((c) => c && typeof c.run === 'function') : [];
  const pages = Array.isArray(opts.pages) ? opts.pages.filter((p) => p && p.href) : [];
  const getTarget = () => {
    try {
      const t = typeof opts.target === 'function' ? opts.target() : opts.target;
      return t && typeof t.nudgePose === 'function' ? t : null;
    } catch {
      return null;
    }
  };
  const hasTarget = opts.target != null;
  const nav = opts.navigation !== false;

  // ---- actions (DOM-free, so a test can drive them through run())
  let spinRaf = 0, spinSpeed = 0, spinLast = 0;
  const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f) => setTimeout(() => f(Date.now()), 16);
  const caf = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout;
  function spinTick(now) {
    const tg = getTarget();
    const dt = spinLast ? Math.min(0.1, (now - spinLast) / 1000) : 0;
    spinLast = now;
    if (tg && dt) tg.nudgePose({ yaw: spinSpeed * dt });
    spinRaf = raf(spinTick);
  }
  function setSpin(on, speed) {
    if (spinRaf) caf(spinRaf);
    spinRaf = 0;
    spinLast = 0;
    if (on) {
      spinSpeed = speed || 20;
      spinRaf = raf(spinTick);
    }
  }

  function needTarget() {
    const tg = getTarget();
    if (!tg) throw new Error(hasTarget ? 'The 3D view is not ready yet.' : 'This page has no 3D object to move.');
    return tg;
  }

  function doAction(a) {
    switch (a.kind) {
      case 'help': {
        const lines = [
          ...commands.filter((c) => c.example).map((c) => c.example),
          ...(hasTarget ? [HELP_TARGET] : []),
          ...(nav ? [HELP_NAV] : []),
          ...(pages.length ? [HELP_PAGES + ': ' + pages.map((p) => p.name).join(', ')] : []),
        ];
        return 'Say or type: ' + lines.join(' · ');
      }
      case 'fullscreen': {
        if (typeof document === 'undefined') return 'no document';
        if (document.fullscreenElement) document.exitFullscreen?.();
        else document.documentElement?.requestFullscreen?.()?.catch?.(() => {});
        return 'toggled fullscreen';
      }
      case 'hide':
        setCollapsed(true);
        return 'command bar hidden (click “Commands” to bring it back)';
      case 'rotate': {
        const tg = needTarget();
        tg.nudgePose({ yaw: a.yaw || 0, pitch: a.pitch || 0, roll: a.roll || 0 });
        const parts = [];
        if (a.yaw) parts.push(`${a.yaw < 0 ? 'left' : 'right'} ${Math.abs(a.yaw)}°`);
        if (a.pitch) parts.push(`${a.pitch < 0 ? 'up' : 'down'} ${Math.abs(a.pitch)}°`);
        if (a.roll) parts.push(`rolled ${a.roll > 0 ? 'counter-clockwise' : 'clockwise'} ${Math.abs(a.roll)}°`);
        return 'rotated ' + parts.join(', ');
      }
      case 'zoom': {
        needTarget().nudgePose({ zoom: a.factor });
        return `zoomed ${a.factor >= 1 ? 'in' : 'out'} ×${(a.factor >= 1 ? a.factor : 1 / a.factor).toFixed(2)}`;
      }
      case 'view': {
        const tg = needTarget();
        const want = COMMAND_VIEWS[a.name];
        setSpin(false);
        const cur = typeof tg.getPose === 'function' ? tg.getPose({ target: true }) : null;
        if (cur) {
          // eased, the short way round
          const dyaw = ((((want.yaw - (cur.yaw || 0)) % 360) + 540) % 360) - 180;
          tg.nudgePose({ yaw: dyaw, pitch: want.pitch - (cur.pitch || 0), roll: -(cur.roll || 0) });
        } else tg.setPose?.({ yaw: want.yaw, pitch: want.pitch, roll: 0 });
        return `${a.name} view`;
      }
      case 'spin':
        if (a.on) needTarget();
        setSpin(a.on, a.speed);
        return a.on ? 'spinning' : 'stopped';
      case 'reset':
        setSpin(false);
        needTarget().resetPose?.();
        return 'view reset';
      case 'scroll': {
        if (typeof window === 'undefined') return 'no window';
        const h = window.innerHeight || 800;
        if (a.to === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
        else if (a.to === 'bottom') window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
        else window.scrollBy({ top: (a.to === 'up' ? -0.8 : 0.8) * h, behavior: 'smooth' });
        return `scrolled ${a.to === 'top' || a.to === 'bottom' ? 'to the ' + a.to : a.to}`;
      }
      case 'nav':
        return navigate(a);
      default:
        return null;
    }
  }

  function go(href, name) {
    const assign = opts.navigate || ((u) => location.assign(u));
    assign(new URL(href, location.href).href);
    return `opening ${name || href}`;
  }

  function navigate(a) {
    if (a.action === 'back') { history.back(); return 'going back'; }
    if (a.action === 'forward') { history.forward(); return 'going forward'; }
    if (a.action === 'reload') { location.reload(); return 'reloading'; }
    if (!pages.length) throw new Error('This page has no page list: try “back”.');
    if (a.action === 'home') return go(opts.home || pages[0].href, opts.home ? 'home' : pages[0].name);
    const here = pages.findIndex((p) => samePage(p.href, location.href));
    if (a.action === 'next' || a.action === 'previous') {
      const step = a.action === 'next' ? 1 : -1;
      const p = pages[(((here < 0 ? (step > 0 ? -1 : 0) : here) + step) % pages.length + pages.length) % pages.length];
      return go(p.href, p.name);
    }
    // open <page>
    const scored = pages.map((p) => [p, matchPage(a.page, p)]).filter(([, s]) => s > 0).sort((x, y) => y[1] - x[1]);
    if (!scored.length) throw new Error(`No page called “${a.page}”. Pages: ${pages.map((p) => p.name).join(', ')}`);
    return go(scored[0][0].href, scored[0][0].name);
  }

  async function runOne(text) {
    const t = normalizeCommand(text);
    for (const c of commands) {
      const list = Array.isArray(c.match) ? c.match : [c.match];
      for (const pat of list) {
        let m = null;
        if (pat instanceof RegExp) m = t.match(pat);
        else if (typeof pat === 'string' && pat) m = t === pat.toLowerCase() || t.startsWith(pat.toLowerCase() + ' ') ? [t] : null;
        if (m) {
          const r = await c.run(t, m);
          if (r === false) continue; // "not mine after all": try the next command, then the built-ins
          return typeof r === 'string' && r ? r : 'done';
        }
      }
    }
    const a = parseCommand(t);
    if (!a || (a.kind === 'nav' && !nav) || (a.kind === 'scroll' && !nav)) {
      throw new Error(`Didn't understand “${text}”. Type “help” for the list.`);
    }
    return doAction(a);
  }

  /** Run one or more commands ("rotate left then zoom in"). Resolves with the last result. */
  async function run(text) {
    let last = { ok: true, message: '' };
    for (const part of splitCommands(text)) {
      try {
        last = { ok: true, message: await runOne(part) };
      } catch (err) {
        last = { ok: false, message: err?.message || String(err) };
      }
      show(part, last);
      try {
        opts.onCommand?.(part, last);
      } catch (err) {
        console.warn('[inline3d/commands] onCommand threw', err);
      }
      if (!last.ok) break;
    }
    return last;
  }

  // ---- the DOM
  let root = null, statusEl = null, inputEl = null, bodyEl = null, toggleEl = null, collapsed = false;
  function show(cmd, res) {
    if (!statusEl) return;
    statusEl.textContent = res.ok ? `✓ ${cmd} → ${res.message}` : `✗ ${res.message}`;
    statusEl.style.color = res.ok ? '#bfe9c8' : '#ffb4a8';
  }
  function setCollapsed(c) {
    collapsed = !!c;
    if (bodyEl) bodyEl.style.display = collapsed ? 'none' : '';
    if (toggleEl) {
      toggleEl.textContent = collapsed ? 'Commands' : 'Hide';
      toggleEl.setAttribute('aria-expanded', String(!collapsed));
      toggleEl.setAttribute('aria-label', collapsed ? 'Show the command bar' : 'Hide the command bar');
    }
  }

  const handle = {
    get element() { return root; },
    run,
    focus() { inputEl?.focus(); },
    remove() {
      setSpin(false);
      root?.remove();
      root = null;
      if (typeof removeEventListener === 'function') removeEventListener('keydown', onKey);
    },
  };
  if (typeof document === 'undefined' || !document.body) return handle;

  const el = (tag, css, text) => {
    const n = document.createElement(tag);
    if (css) n.style.cssText = css;
    if (text != null) n.textContent = text;
    return n;
  };
  const position = POSITIONS.includes(opts.position) ? opts.position : 'bottom-left';
  root = el('div', ROOT_CSS(position, opts.offset && typeof opts.offset === 'object' ? opts.offset : {}, opts.zIndex));
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', opts.label || 'Voice and text commands');
  root.setAttribute('data-dxr-commands', '');
  root.setAttribute('data-inline3d-overlay', '');

  const head = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:8px');
  const title = el('label', 'font-weight:600;font-size:13px;opacity:.9', opts.title || 'Command (type, then press Enter)');
  const inputId = `dxr-commands-input-${Math.random().toString(36).slice(2, 8)}`;
  title.setAttribute('for', inputId);
  toggleEl = el('button', BTN_CSS + ';min-height:26px;padding:3px 8px', 'Hide');
  toggleEl.type = 'button';
  toggleEl.addEventListener('click', () => setCollapsed(!collapsed));
  head.append(title, toggleEl);

  bodyEl = el('div', 'margin-top:6px');
  const row = el('div', 'display:flex;gap:6px');
  inputEl = el('input', INPUT_CSS);
  inputEl.id = inputId;
  inputEl.type = 'text';
  inputEl.autocomplete = 'off';
  inputEl.spellcheck = false;
  inputEl.placeholder = opts.placeholder || (hasTarget ? 'e.g. rotate left 45, zoom in, back view' : 'e.g. open the next demo, scroll down');
  inputEl.setAttribute('aria-label', 'Command box');
  const runBtn = el('button', PRIMARY_CSS, 'Run');
  runBtn.type = 'button';
  runBtn.setAttribute('aria-label', 'Run the command');
  const typed = []; // this bar's command history (ArrowUp / ArrowDown)
  let hIdx = 0;
  const submit = () => {
    const v = inputEl.value.trim();
    if (!v) return;
    typed.push(v);
    hIdx = typed.length;
    inputEl.value = '';
    run(v);
  };
  runBtn.addEventListener('click', submit);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submit(); }
    else if (e.key === 'ArrowUp' && typed.length) { e.preventDefault(); hIdx = Math.max(0, hIdx - 1); inputEl.value = typed[hIdx]; }
    else if (e.key === 'ArrowDown' && typed.length) { e.preventDefault(); hIdx = Math.min(typed.length, hIdx + 1); inputEl.value = typed[hIdx] ?? ''; }
    else if (e.key === 'Escape') inputEl.blur();
  });
  row.append(inputEl, runBtn);

  statusEl = el('div', 'margin-top:6px;font-size:13px;min-height:18px;color:#c9d3ee', opts.hint || 'Type “help” to list every command.');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const buttons = [];
  if (hasTarget && opts.buttons !== false) for (const [label, cmd, aria] of TARGET_BUTTONS) buttons.push({ label, cmd, aria });
  for (const c of commands) if (c.label) buttons.push({ label: c.label, cmd: c.button || c.example || c.label, aria: c.label, fn: c });
  if (pages.length && opts.buttons !== false) {
    buttons.push({ label: '◀ Prev demo', cmd: 'previous demo', aria: 'Previous demo' });
    buttons.push({ label: 'Next demo ▶', cmd: 'next demo', aria: 'Next demo' });
  }
  bodyEl.append(row, statusEl);
  if (buttons.length) {
    const grid = el('div', 'display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin-top:8px');
    for (const b of buttons) {
      const n = el('button', BTN_CSS, b.label);
      n.type = 'button';
      n.setAttribute('aria-label', b.aria);
      n.addEventListener('click', () => { run(b.cmd); n.blur?.(); });
      grid.append(n);
    }
    bodyEl.append(grid);
  }
  root.append(head, bodyEl);
  document.body.appendChild(root);
  if (opts.collapsed) setCollapsed(true);

  // "/" focuses the box (not while typing elsewhere).
  function onKey(e) {
    if (opts.shortcut === false || e.key !== (opts.shortcut || '/')) return;
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
    e.preventDefault();
    setCollapsed(false);
    inputEl.focus();
  }
  if (typeof addEventListener === 'function') addEventListener('keydown', onKey);
  return handle;
}
