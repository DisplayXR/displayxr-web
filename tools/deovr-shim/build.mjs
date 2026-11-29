// Copies the SDK modules the adapter imports (and everything they import, relative paths only)
// from ../../js into ./sdk, keeping their layout. Run after any SDK change: `node build.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const jsRoot = path.resolve(here, '../../js');
const out = path.join(here, 'sdk');
const entries = ['inline3d.js', 'player/vr-projector.js'];
const seen = new Set();
const RE = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^import\s*['"]([^'"]+)['"]/gm;

function walk(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(RE)) {
    const spec = m[1] || m[2] || m[3];
    if (!spec.startsWith('.')) throw new Error(`${path.relative(jsRoot, file)} imports a bare specifier: ${spec}`);
    walk(path.resolve(path.dirname(file), spec));
  }
}
for (const e of entries) walk(path.join(jsRoot, e));
fs.rmSync(out, { recursive: true, force: true });
for (const f of seen) {
  const dst = path.join(out, path.relative(jsRoot, f));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(f, dst);
}
console.log(`sdk/: ${seen.size} files from js/`);
