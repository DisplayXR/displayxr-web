// The home page a user opens from ChatGPT's sidebar: one tool and one UI resource (MCP Apps).
//
// The tool declares a "global" entrypoint (openai/mcp-extensions, docs/spec.md) and is app-only
// (visibility ["app"]), so hosts that know MCP Apps keep it out of the model's tool list. Clients
// that show no UI get the same templates and links as text.
//
// The page is one self-contained document: styles, script and pictures are inlined, it loads
// nothing from the network, so its CSP declares no domain at all.
import { readFileSync } from 'node:fs';

// Hosts cache the page by this URI. Change the version only for a change that breaks with an older
// tool definition, and then keep serving the old URI: a directory can hold the previous tool
// definition until its review of the new one is done.
export const HOME_URI = 'ui://displayxr-inline3d/home-v1';
export const HOME_MIME = 'text/html;profile=mcp-app';
export const HOME_TOOL = 'open_home';
const TITLE = 'DisplayXR inline 3D';
const ORIGIN = 'https://mcp.displayxr.org';

export const SAMPLES_URL = 'https://displayxr.github.io/displayxr-web/';
export const BROWSER_URL = 'https://displayxr.org/browser';

const prompt = (what) => `Use DisplayXR inline 3D to build a web page. ${what} The page must also work in 2D in any other browser. Check the page and fix any problems before you give it to me.`;

// `api`: the SDK call the authoring guide gives for this kind of page (a test checks that it does).
// A prompt never holds a blank to fill in: a host without drafts sends it as it is.
export const TEMPLATES = [
  {
    id: 'model', title: '3D model', api: 'addModel',
    text: 'A model that visitors can turn, with a short description beside it.',
    prompt: prompt('It shows one 3D model that visitors can turn by dragging, with a title and a short description beside it. First ask me for a public link to my .glb file. If I do not have one, use a free sample model and credit its author.'),
  },
  {
    id: 'scene', title: 'Animated scene', api: 'addScene',
    text: 'A small world built in code: here, the solar system.',
    prompt: prompt('It shows the solar system in 3D, built in code. The planets move around the sun, and visitors can drag to turn the view.'),
  },
  {
    id: 'lesson', title: 'Interactive lesson', api: 'addScene',
    text: 'One idea explained with a live picture and a slider: here, the phases of the Moon.',
    prompt: prompt('It explains the phases of the Moon with a live 3D scene of the Sun, the Earth and the Moon. A slider moves the Moon around the Earth, and a short text beside the scene says which phase we see.'),
  },
  {
    id: 'photos', title: '3D photos', api: 'addImage',
    text: 'A simple gallery of your own stereo photos.',
    prompt: prompt('It is a simple gallery of my 3D photos. Each photo is one picture with the left and right views side by side. First ask me for public links to the photos.'),
  },
  {
    id: 'video', title: '3D video', api: 'addPlayer',
    text: 'Your own stereo video, with play controls.',
    prompt: prompt('It plays my 3D video, with a title and play controls. The left and right views are side by side in the video. First ask me for a public link to the video.'),
  },
  {
    id: 'place', title: 'Captured place', api: 'addSplat',
    text: 'A real place or object, captured as a Gaussian splat.',
    prompt: prompt('It shows a Gaussian splat of a real place or object, with a title and a short text. Visitors can look around it. First ask me for a public link to my .sog or .ply file.'),
  },
];

// Only pages that the public samples page (index.html at the repo root) links to: a test checks it.
export const EXAMPLES = [
  { id: 'pelagia', title: 'Pelagia', url: 'https://displayxr.org/create/pelagia', text: 'Glowing jellyfish in a deep ocean. Made by asking ChatGPT.', alt: 'A glowing orange jellyfish among pale jellyfish in deep blue water' },
  { id: 'gallery', title: 'DisplayXR Gallery', url: 'https://gallery.displayxr.org', text: 'Browse and share 3D photos.', alt: 'A close-up 3D photo of a passion flower' },
  { id: 'moongate', title: 'Moongate', url: 'https://prism3d-moongate.vercel.app/moongate/', text: 'A glass dragon on a misty lake. Turn day into night.', alt: 'A glass dragon in front of a round stone gate, with blossom and paper lanterns' },
  { id: 'historic-sites', title: 'Historic Sites Navigator', url: 'https://dfattal.github.io/F1000/', text: 'Pick a place on the globe and walk through it.', alt: 'A globe with photo pins on historic sites' },
  { id: 'physics-in-3d', title: 'Physics in 3D', url: 'https://3dlaern.vercel.app/', text: 'Lessons with live simulations and their equations.', alt: 'A lesson on projectile motion with a simulation, controls and equations' },
  { id: 'conquer', title: 'DisplayXR Conquer', url: 'https://displayxr-conquer.vercel.app/play', text: 'A strategy game. Early preview.', alt: 'An army of archers attacking a walled base, seen from above' },
];

export const HOME_TEXT = [
  'DisplayXR inline 3D builds ordinary web pages that show in 3D on a spatial display with DisplayXR Browser, and in 2D everywhere else.',
  '', 'Start from a template (prompts):',
  ...TEMPLATES.map((t) => `- ${t.title}: ${t.prompt}`),
  '', 'Examples:',
  ...EXAMPLES.map((e) => `- ${e.title}: ${e.url}`),
  `- More examples: ${SAMPLES_URL}`,
].join('\n');

// No domains: nothing is fetched, framed or loaded from another origin. Pictures are data: URIs,
// which the MCP Apps default policy allows.
export const HOME_META = {
  ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false },
  'openai/ui': { availableDisplayModes: ['fullscreen'] },
  // OpenAI asks for the app's domain. Its own key and not ui.domain, because the format of
  // ui.domain differs per host and another host could refuse this value.
  'openai/widgetDomain': ORIGIN,
};

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const read = (name, enc) => readFileSync(new URL(`./home/${name}`, import.meta.url), enc);

const ICONS = {
  model: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>',
  scene: '<circle cx="12" cy="12" r="3.5"/><ellipse cx="12" cy="12" rx="10" ry="4.5" transform="rotate(-25 12 12)"/>',
  lesson: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/>',
  photos: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 16l5-5 5 5 3-3 5 4"/><circle cx="15.5" cy="9.5" r="1.3"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.2v5.6l4.8-2.8z"/>',
  place: '<path d="M12 21s-7-6.2-7-11.3A7 7 0 0 1 19 9.7C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.7" r="2.5"/>',
};

const templateCard = (t) => `<li class="card template">
  <svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[t.id]}</svg>
  <h3>${esc(t.title)}</h3>
  <p>${esc(t.text)}</p>
  <button type="button" data-prompt="${esc(t.prompt)}" aria-label="Use template: ${esc(t.title)}">Use template</button>
</li>`;

const exampleCard = (e) => `<li class="card example">
  <a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">
    <img src="data:image/webp;base64,${read(`img/${e.id}.webp`, 'base64')}" alt="${esc(e.alt)}" width="640" height="400">
    <span class="body"><strong>${esc(e.title)}</strong><span>${esc(e.text)}</span></span>
  </a>
</li>`;

let html;
export function homeHtml() {
  if (html) return html;
  const parts = {
    TITLE, BROWSER_URL, SAMPLES_URL,
    STYLE: read('home.css', 'utf8'),
    SCRIPT: read('home.client.mjs', 'utf8'),
    TEMPLATES: TEMPLATES.map(templateCard).join('\n'),
    EXAMPLES: EXAMPLES.map(exampleCard).join('\n'),
  };
  html = read('home.html', 'utf8').replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => parts[k]);
  return html;
}

export function registerHome(server) {
  server.registerResource('home', HOME_URI, {
    title: `${TITLE} home`,
    description: 'The home page of the connector: templates to start from and links to example pages.',
    mimeType: HOME_MIME,
    _meta: HOME_META,
  }, () => ({ contents: [{ uri: HOME_URI, mimeType: HOME_MIME, text: homeHtml(), _meta: HOME_META }] }));

  // The title is the label in the sidebar, so it is the connector's name.
  server.registerTool(HOME_TOOL, {
    title: TITLE,
    description: 'Opens the home page of DisplayXR inline 3D: templates to start a 3D web page from, and links to live example pages. Takes no arguments and changes nothing. Where no page can be shown, it returns the same templates and links as text.',
    inputSchema: {},
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: HOME_URI, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'global' }] },
    },
  }, () => ({ content: [{ type: 'text', text: HOME_TEXT }] }));
}
