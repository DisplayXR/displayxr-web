// The sidebar home page: the tool, the UI resource, its metadata, its links and prompts, and the
// page's own script against a fake host. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/server.mjs';
import { HOME_URI, HOME_MIME, HOME_TOOL, TEMPLATES, EXAMPLES, SAMPLES_URL, BROWSER_URL, homeHtml } from '../lib/home.mjs';
import { createBridge, startPrompt, coveredBottom, applyContext } from '../lib/home/home.client.mjs';

const local = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

async function connect(opts) {
  const server = createServer({ log: () => {}, ...opts });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  return client;
}

test('open_home is a global entrypoint, app-only, read-only, and takes {}', async () => {
  const c = await connect();
  const tool = (await c.listTools()).tools.find((t) => t.name === HOME_TOOL);
  assert.deepEqual(tool._meta.ui, { resourceUri: HOME_URI, visibility: ['app'] });
  assert.deepEqual(tool._meta['openai/ui'], { entrypoints: [{ type: 'global' }] });
  assert.equal(tool.inputSchema.type, 'object');
  assert.ok(!tool.inputSchema.required?.length);
  assert.deepEqual(tool.annotations, { title: 'DisplayXR inline 3D', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
});

test('no other tool carries UI metadata', async () => {
  const { tools } = await (await connect()).listTools();
  for (const t of tools) if (t.name !== HOME_TOOL) assert.equal(t._meta, undefined, t.name);
});

test('open_home answers with every prompt and link as text, and starts no GPU worker', async () => {
  const fail = () => { throw new Error('open_home must not touch the GPU endpoint'); };
  const c = await connect({ runpod: { submit: fail, status: fail, health: fail }, limits: { canRun: fail } });
  const r = await c.callTool({ name: HOME_TOOL, arguments: {} });
  assert.ok(!r.isError);
  const { text } = r.content[0];
  for (const t of TEMPLATES) assert.ok(text.includes(t.prompt), t.id);
  for (const e of EXAMPLES) assert.ok(text.includes(e.url), e.id);
  assert.ok(text.length < 4000, `${text.length} characters`);
});

test('the resource is listed and read as an MCP App page that declares no domain', async () => {
  const c = await connect();
  const { resources } = await c.listResources();
  assert.deepEqual(resources.map((r) => [r.uri, r.mimeType]), [[HOME_URI, HOME_MIME]]);
  const { contents } = await c.readResource({ uri: HOME_URI });
  assert.equal(contents.length, 1);
  assert.equal(contents[0].uri, HOME_URI);
  assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(contents[0]._meta, resources[0]._meta);
  assert.deepEqual(contents[0]._meta.ui, { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false });
  assert.deepEqual(contents[0]._meta['openai/ui'], { availableDisplayModes: ['fullscreen'] });
  assert.equal(contents[0]._meta['openai/widgetDomain'], 'https://mcp.displayxr.org');
  assert.match(contents[0].text, /^<!doctype html>/);
});

test('the page is self-contained: nothing in it loads from a network or opens a frame', () => {
  const html = homeHtml();
  // Not doesNotMatch: a failure would print the whole page.
  const has = (re, text = html) => re.exec(text)?.[0];
  assert.equal(has(/\{\{[A-Z_]+\}\}/), undefined);
  assert.equal(has(/undefined/, html.split('<script')[0]), undefined, 'a missing field');
  for (const [, src] of html.matchAll(/\ssrc="([^"]*)"/g)) assert.match(src, /^data:image\/webp;base64,/);
  assert.equal(has(/<(iframe|object|embed|link|form|base)\b|<script[^>]+src|@import|url\(|srcset|\bfetch\(|XMLHttpRequest|WebSocket|\bimport[ (]/i), undefined);
  assert.equal(html.split('</script>').length, 2, 'the script does not end early');
  assert.ok(html.length < 400000, `${html.length} characters`);
});

test('every link on the page is a known one, and every example is on the public samples page', () => {
  const samples = local('../../../index.html');
  for (const e of EXAMPLES) assert.ok(samples.includes(`href="${e.url}"`), e.url);
  const links = [...homeHtml().matchAll(/<a href="([^"]*)" target="_blank" rel="noopener noreferrer">/g)].map((m) => m[1]);
  assert.deepEqual(links, [BROWSER_URL, ...EXAMPLES.map((e) => e.url), SAMPLES_URL]);
  assert.equal(homeHtml().split('<a ').length - 1, links.length);
  for (const l of links) assert.equal(new URL(l).protocol, 'https:');
});

test('each example has a picture, and no picture is left over', () => {
  const files = readdirSync(new URL('../lib/home/img/', import.meta.url)).sort();
  assert.deepEqual(files, EXAMPLES.map((e) => `${e.id}.webp`).sort());
  for (const e of EXAMPLES) assert.ok(e.alt, e.id);
});

test('each template is on the page with a prompt that can be sent as it is, for a page the guide covers', () => {
  const guide = local('../node_modules/@displayxr/inline3d-tools/AGENTS.md');
  const html = homeHtml();
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length);
  for (const t of TEMPLATES) {
    assert.ok(guide.includes(`${t.api}(wall`) || guide.includes(`wall.${t.api}(`), `${t.id}: ${t.api}`);
    assert.ok(html.includes(`data-prompt="${t.prompt}"`), t.id);
    assert.match(t.prompt, /^Use DisplayXR inline 3D to build a web page\. .* Check the page /);
    assert.doesNotMatch(t.prompt, /[<>[\]{}"&]/, `${t.id}: a blank to fill in, or markup`);
  }
});

// A host that answers the page's requests. `reply(message)` returns {result} or {error}, or
// nothing for a host that stays silent.
function fakeHost(hostCapabilities, reply = () => ({ result: {} }), hostContext = {}) {
  const sent = [];
  const contexts = [];
  const bridge = createBridge({
    timeoutMs: 20,
    personMs: 60,
    onContext: (c) => contexts.push(c),
    post: (m) => {
      sent.push(m);
      if (m.id === undefined || !m.method) return;
      const r = m.method === 'ui/initialize' ? { result: { protocolVersion: '2026-01-26', hostInfo: { name: 'h', version: '0' }, hostCapabilities, hostContext } } : reply(m);
      if (r) queueMicrotask(() => bridge.receive({ jsonrpc: '2.0', id: m.id, ...r }));
    },
  });
  return { bridge, sent, contexts, messages: () => sent.filter((m) => m.method === 'ui/message') };
}

test('handshake: ui/initialize, then initialized', async () => {
  const h = fakeHost({});
  await h.bridge.connect();
  assert.deepEqual(h.sent.map((m) => m.method), ['ui/initialize', 'ui/notifications/initialized']);
  const { params } = h.sent[0];
  assert.equal(params.protocolVersion, '2026-01-26');
  assert.ok(params.appInfo.name && params.appInfo.version && params.appCapabilities);
});

test('a prompt opens an editable draft in a new chat where the host offers openai/message', async () => {
  const h = fakeHost({ experimental: { 'openai/message': {} }, message: { text: {} } });
  assert.equal(await startPrompt(h.bridge, h.bridge.connect(), 'Hi'), 'draft');
  assert.deepEqual(h.messages().map((m) => m.params), [{ role: 'user', content: [{ type: 'text', text: 'Hi' }], _meta: { 'openai/message': { target: 'new', send: false } } }]);
});

test('without openai/message it is a standard ui/message', async () => {
  const h = fakeHost({ message: { text: {} } });
  assert.equal(await startPrompt(h.bridge, h.bridge.connect(), 'Hi'), 'sent');
  assert.deepEqual(h.messages().map((m) => m.params), [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }]);
});

test('a refused, failed or unanswered message leaves the prompt to copy, and is not sent a second time', async () => {
  const answers = { error: () => ({ error: { code: -32000, message: 'denied' } }), isError: () => ({ result: { isError: true } }), silence: () => undefined };
  for (const caps of [{}, { experimental: { 'openai/message': {} } }]) {
    for (const [name, reply] of Object.entries(answers)) {
      const h = fakeHost(caps, reply);
      assert.equal(await startPrompt(h.bridge, h.bridge.connect(), 'Hi'), 'copy', name);
      assert.equal(h.messages().length, 1, name);
    }
  }
});

test('the host may ask the person first: an answer after the normal limit still counts', async () => {
  let bridge;
  const late = { 'ui/initialize': 0, 'ui/message': 50, 'ui/open-link': 50, 'tools/list': 50 };
  bridge = createBridge({
    timeoutMs: 20,
    personMs: 1000,
    post: (m) => { if (m.id) setTimeout(() => bridge.receive({ jsonrpc: '2.0', id: m.id, result: { hostCapabilities: { experimental: { 'openai/message': {} } } } }), late[m.method]); },
  });
  assert.equal(await startPrompt(bridge, bridge.connect(), 'Hi'), 'draft');
  await bridge.request('ui/open-link', { url: 'https://displayxr.org/browser' });
  await assert.rejects(bridge.request('tools/list', {}), /no answer/);
});

test('no host at all: the prompt is there to copy', async () => {
  const bridge = createBridge({ post: () => {}, timeoutMs: 20 });
  assert.equal(await startPrompt(bridge, bridge.connect(), 'Hi'), 'copy');
});

test('the page answers the host: ping and teardown, and an error for anything else', () => {
  const h = fakeHost({});
  h.bridge.receive({ jsonrpc: '2.0', id: 7, method: 'ping' });
  h.bridge.receive({ jsonrpc: '2.0', id: 8, method: 'ui/resource-teardown', params: {} });
  h.bridge.receive({ jsonrpc: '2.0', id: 9, method: 'tools/list' });
  h.bridge.receive({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: {} });
  h.bridge.receive(null);
  assert.deepEqual(h.sent, [{ jsonrpc: '2.0', id: 7, result: {} }, { jsonrpc: '2.0', id: 8, result: {} }, { jsonrpc: '2.0', id: 9, error: { code: -32601, message: 'Method not found' } }]);
});

test('host context: partial updates are merged', async () => {
  const h = fakeHost({}, undefined, { theme: 'light', safeAreaInsets: { top: 10, right: 0, bottom: 20, left: 0 } });
  await h.bridge.connect();
  h.bridge.receive({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark' } });
  assert.deepEqual(h.contexts.at(-1), { theme: 'dark', safeAreaInsets: { top: 10, right: 0, bottom: 20, left: 0 } });
});

test('theme, host variables, safe areas and the composer reach the page', () => {
  const vars = new Map();
  const root = { dataset: {}, style: { setProperty: (k, v) => vars.set(k, v), removeProperty: (k) => vars.delete(k) } };
  applyContext(root, {
    theme: 'dark', styles: { variables: { '--color-text-primary': '#eee', color: 'red', '--x': undefined } },
    safeAreaInsets: { top: 44, right: 0, bottom: 34, left: 0 }, 'openai/occludingRects': [{ x: 120, y: 520, width: 640, height: 96 }],
  }, 640);
  assert.equal(root.dataset.theme, 'dark');
  assert.deepEqual(Object.fromEntries(vars), { '--color-text-primary': '#eee', '--safe-top': '44px', '--safe-right': '0px', '--safe-bottom': '34px', '--safe-left': '0px', '--covered': '120px' });
  applyContext(root, {}, 640); // an older host that sends none of it
  assert.equal(vars.get('--covered'), '0px');
  assert.ok(!vars.has('--safe-top'));
});

test('coveredBottom counts what covers the lower half only', () => {
  assert.equal(coveredBottom(undefined, 800), 0);
  assert.equal(coveredBottom([], 800), 0);
  assert.equal(coveredBottom([{ x: 0, y: 700, width: 300, height: 80 }, { x: 0, y: 650, width: 50, height: 20 }], 800), 150);
  assert.equal(coveredBottom([{ x: 0, y: 0, width: 300, height: 60 }], 800), 0, 'a bar at the top');
  assert.equal(coveredBottom([{ x: 0, y: 900, width: 300, height: 60 }], 800), 0, 'below the page');
});
