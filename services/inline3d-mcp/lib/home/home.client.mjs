// The home page's script. Inlined into the page as a module, and imported by the unit tests, which
// play the host. It speaks MCP Apps (JSON-RPC over postMessage, spec 2026-01-26) directly: the page
// needs four messages, so it carries no SDK.

const PROTOCOL_VERSION = '2026-01-26';
const MESSAGE = 'openai/message';
const RECTS = 'openai/occludingRects';

// The host may put a question to the person before it does one of these ("You'll lose this unsent
// draft", "Open external link?"), and answers only after that.
const ASKS_PERSON = new Set(['ui/message', 'ui/open-link']);

// `post` sends one JSON-RPC message to the host; give its answers to `receive`.
export function createBridge({ post, onContext = () => {}, timeoutMs = 10000, personMs = 120000 }) {
  const pending = new Map();
  let nextId = 1;
  let context = {};
  const send = (m) => post({ jsonrpc: '2.0', ...m });

  // Rejects on an error answer, on `isError` in the result, and when no answer comes.
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method}: no answer`)); }, ASKS_PERSON.has(method) ? personMs : timeoutMs);
      pending.set(id, (m) => {
        clearTimeout(timer);
        if (m.error || m.result?.isError) reject(new Error(m.error?.message || `${method}: refused`));
        else resolve(m.result || {});
      });
      send({ id, method, params });
    });
  }

  function receive(m) {
    if (!m || m.jsonrpc !== '2.0') return;
    if (m.method === undefined) {
      const settle = pending.get(m.id);
      pending.delete(m.id);
      if (settle) settle(m);
    } else if (m.id !== undefined) { // a request from the host
      if (m.method === 'ping' || m.method === 'ui/resource-teardown') send({ id: m.id, result: {} });
      else send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
    } else if (m.method === 'ui/notifications/host-context-changed') {
      context = { ...context, ...m.params }; // partial updates
      onContext(context);
    }
  }

  // Resolves to the host's capabilities.
  async function connect() {
    const r = await request('ui/initialize', {
      protocolVersion: PROTOCOL_VERSION,
      appInfo: { name: 'displayxr-inline3d-home', version: '1.0.0' },
      appCapabilities: { availableDisplayModes: ['fullscreen'] },
    });
    context = { ...r.hostContext, ...context };
    onContext(context);
    send({ method: 'ui/notifications/initialized', params: {} });
    return r.hostCapabilities || {};
  }

  return { request, receive, connect };
}

// Start a chat with a prompt. 'draft': a new chat with the prompt in the composer, not sent.
// 'sent': a host without drafts sent it to its chat. 'copy': the person has to paste it.
// A refused draft is not tried again as a plain message: that one would be sent at once.
export async function startPrompt(bridge, connected, prompt) {
  try {
    const caps = await connected;
    const params = { role: 'user', content: [{ type: 'text', text: prompt }] };
    const drafts = Boolean(caps.experimental?.[MESSAGE]);
    if (drafts) params._meta = { [MESSAGE]: { target: 'new', send: false } };
    await bridge.request('ui/message', params);
    return drafts ? 'draft' : 'sent';
  } catch {
    return 'copy';
  }
}

// How many pixels at the bottom of the page the host's floating composer covers.
export function coveredBottom(rects, viewportHeight) {
  const tops = (Array.isArray(rects) ? rects : [])
    .filter((r) => r.height > 0 && r.y < viewportHeight && r.y + r.height / 2 > viewportHeight / 2)
    .map((r) => viewportHeight - r.y);
  return Math.max(0, ...tops);
}

export function applyContext(root, context, viewportHeight) {
  if (context.theme === 'light' || context.theme === 'dark') root.dataset.theme = context.theme;
  for (const [k, v] of Object.entries(context.styles?.variables || {})) {
    if (k.startsWith('--') && typeof v === 'string') root.style.setProperty(k, v);
  }
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const v = context.safeAreaInsets?.[side];
    if (Number.isFinite(v)) root.style.setProperty(`--safe-${side}`, `${Math.max(0, v)}px`);
    else root.style.removeProperty(`--safe-${side}`);
  }
  root.style.setProperty('--covered', `${coveredBottom(context[RECTS], viewportHeight)}px`);
}

function start() {
  const root = document.documentElement;
  const status = document.getElementById('status');
  const host = window.parent;
  const framed = host !== window;
  let context = {};
  const layout = () => applyContext(root, context, window.innerHeight);

  const bridge = createBridge({
    post: (m) => host.postMessage(m, '*'), // the host's origin is not known here; nothing sent is private
    onContext: (c) => { context = c; layout(); },
  });
  const connected = framed ? bridge.connect() : Promise.reject(new Error('no host'));
  connected.catch(() => {}); // handled where it is used
  window.addEventListener('message', (e) => { if (framed && e.source === host) bridge.receive(e.data); });
  window.addEventListener('resize', layout);

  // A line under the card (or link) that was used. With `text`, the last resort: that text,
  // selected, with a copy button.
  function say(place, line, text) {
    status.textContent = line;
    place.querySelector('.note')?.remove();
    const box = document.createElement('div');
    box.className = 'note';
    const note = document.createElement('p');
    note.textContent = line;
    box.append(note);
    place.append(box);
    if (!text) return;
    const area = document.createElement('textarea');
    area.readOnly = true;
    area.rows = 1;
    area.value = text;
    area.setAttribute('aria-label', line);
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Copy';
    button.addEventListener('click', () => {
      area.focus();
      area.select();
      // Not navigator.clipboard: that needs a permission in a sandboxed frame.
      const ok = document.execCommand('copy');
      if (ok) button.textContent = 'Copied';
      status.textContent = ok ? 'Copied.' : 'The text is selected. Copy it with the keyboard or the menu.';
    });
    box.append(area, button);
    area.style.height = `${area.scrollHeight + 2}px`; // all of the text, plus the border
    area.focus();
    area.select();
  }

  let busy = false;
  document.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-prompt]');
    if (button) {
      if (busy) return;
      busy = true;
      button.setAttribute('aria-disabled', 'true'); // not `disabled`, which would drop the focus
      const { prompt } = button.dataset;
      const how = await startPrompt(bridge, connected, prompt);
      busy = false;
      button.removeAttribute('aria-disabled');
      const card = button.closest('.card');
      if (how === 'draft') say(card, 'The prompt is in a new chat. Edit it if you like, then send it.');
      else if (how === 'sent') say(card, 'The prompt was sent to the chat.');
      else say(card, 'If the prompt is not in a new chat, paste it there:', prompt);
      return;
    }
    // In a frame, links open through the host: the sandbox may block them otherwise. On its own, the
    // page has plain links.
    const link = e.target.closest('a[href]');
    if (!link || !framed) return;
    e.preventDefault();
    try { await connected; await bridge.request('ui/open-link', { url: link.href }); } catch {
      say(link.closest('.card, .more, header'), 'If the page did not open, copy this link into your browser:', link.href);
    }
  });
}

if (typeof window !== 'undefined') start();
