// Structural rules that used to live only in prose (AGENTS.md, CLAUDE.md, architecture.md). Static checks; no build needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const sourceFiles = (dir, pattern = /\.(?:ts|tsx|mjs|sh)$/) => readdirSync(path.join(root, dir), { recursive: true })
  .map(file => path.join(dir, file)).filter(file => pattern.test(file) && statSync(path.join(root, file)).isFile());
const PRODUCT = ['lib', 'bridge', 'entrypoints', 'scripts'].flatMap(dir => sourceFiles(dir));
const offenders = (files, pattern, allowed = []) => files.filter(file => !allowed.includes(file) && pattern.test(read(file)));

// Import specifiers, including `import type` (harmless but simpler to keep in the graph) and dynamic imports with literals.
const specifiers = source => [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm)].map(match => match[1]);
function resolve(from, specifier) {
  const base = path.join(path.dirname(from), specifier.replace(/\?.*$/, ''));
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, path.join(base, 'index.ts')]) {
    if (existsSync(path.join(root, candidate)) && statSync(path.join(root, candidate)).isFile()) return candidate;
  }
}
/** Every module reachable from `entry` through relative imports, plus the bare packages they import. */
function graph(entry) {
  const files = new Set(), packages = new Set(), queue = [entry];
  while (queue.length) {
    const file = queue.pop();
    if (files.has(file)) continue;
    files.add(file);
    if (!/\.(?:ts|tsx|mjs)$/.test(file)) continue;
    for (const specifier of specifiers(read(file))) {
      if (!specifier.startsWith('.')) { packages.add(specifier.replace(/\?.*$/, '')); continue; }
      const next = resolve(file, specifier);
      if (next) queue.push(next);
    }
  }
  return { files: [...files], packages: [...packages] };
}

// The collection effect (lib/collection-liquid.tsx) renders with React; panels and heavy visual libraries stay out.
test('the content script never pulls in Three.js, img-fx or workspace panels', () => {
  const { files, packages } = graph('entrypoints/content.ts');
  assert.deepEqual(packages.filter(name => /^(?:three|img-fx)(?:\/|$)/.test(name)), []);
  assert.deepEqual(files.filter(file => /^entrypoints\/(?:workspace|popup)\/.*\.tsx$/.test(file)), []);
});

test('rule modules stay UI-free so the bridge, background and preview can share them', () => {
  for (const entry of ['surface-store', 'creation-surface', 'surface-sync', 'creation-context', 'reverse-action', 'creation-modes', 'generation-request', 'ids', 'operation-policy', 'service-upgrade']) {
    const { packages } = graph(`lib/${entry}.ts`);
    assert.deepEqual(packages.filter(name => /^(?:react|react-dom|three|img-fx)(?:\/|$)/.test(name)), [], entry);
  }
  for (const entry of ['creation-modes', 'ids', 'operation-policy']) assert.deepEqual(specifiers(read(`lib/${entry}.ts`)), [], `${entry} imports nothing`);
});

test('the Agent runner knows no concrete Agent; adapters come from the catalog', () => {
  const { files } = graph('bridge/agent.ts');
  assert.deepEqual(files.filter(file => /bridge\/(?:codex|pi|claude)-|bridge\/agent-catalog/.test(file)), []);
});

test('ports and the native host name are defined only in lib/channel.ts', () => {
  assert.deepEqual(offenders(PRODUCT, /\b(?:43187|43197)\b|com\.qc\.reframe/, ['lib/channel.ts']), []);
});

test('child processes start without a shell', () => {
  const imports = PRODUCT.flatMap(file => [...read(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*["']node:child_process["']/g)]
    .flatMap(match => match[1].split(',').map(name => name.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]).filter(Boolean).map(name => `${file}: ${name}`)));
  assert.deepEqual(imports.filter(entry => !/: (?:spawn|spawnSync|execFile|ChildProcess\w*|SpawnOptions\w*)$/.test(entry)), []);
  assert.deepEqual(offenders(PRODUCT, /\bshell\s*:\s*true\b/), []);
});

test('dropdowns use SelectField and modal dialogs use motion-dialog', () => {
  const ui = [...sourceFiles('entrypoints', /\.tsx$/), ...sourceFiles('lib', /\.tsx?$/)];
  assert.deepEqual(offenders(ui, /<select[\s>]/, ['entrypoints/popup/SelectField.tsx']), []);
  assert.deepEqual(offenders([...ui, ...sourceFiles('entrypoints', /\.ts$/)], /\.showModal\(/, ['lib/motion-dialog.ts']), []);
});

test('visual libraries stay pinned to the reviewed versions', () => {
  const { dependencies } = JSON.parse(read('package.json'));
  for (const name of ['img-fx', 'liquid-gooey']) assert.match(dependencies[name], /^\d+\.\d+\.\d+$/, name);
});

// A test whose body has a Given/When/Then comment is a behaviour scenario; its title starts with `user`.
// Titles written before this check are grandfathered by prefix; do not add to the list.
const GRANDFATHERED = ['release runtime package carries', 'release checksums are signed'];
test('behaviour scenarios are titled `user …`', () => {
  const scenarios = sourceFiles('tests', /\.test\.mjs$/).flatMap(file => read(file).split(/(?=^\s*(?:for \([^\n]*\)\s*)?test\()/m)
    .map(chunk => [chunk.match(/test\(\s*(['"`])((?:(?!\1).)*)\1/)?.[2], chunk]).filter(([title, chunk]) => title !== undefined && /\/\/\s*Given\b/.test(chunk))
    .map(([title]) => `${file}: ${title}`));
  assert.ok(scenarios.length > 100, `found ${scenarios.length} scenarios`);
  assert.deepEqual(scenarios.filter(entry => !/: user\b/.test(entry) && !GRANDFATHERED.some(prefix => entry.includes(`: ${prefix}`))), []);
});

test('the shipped install guide names the package version and keeps the anchor the extension links to', () => {
  const guide = read('docs/INSTALL_WITH_CODEX.md');
  const { version } = JSON.parse(read('package.json'));
  assert.deepEqual([...new Set([...guide.matchAll(/(?:QC-Reframe |版本为 `|标签为 `v|\/v)(\d+\.\d+\.\d+)/g)].map(match => match[1]))], [version]);
  const anchor = decodeURIComponent(read('lib/service-upgrade.ts').match(/INSTALL_WITH_CODEX\.md#([^"]+)"/)[1]);
  const slugs = [...guide.matchAll(/^#{1,6}\s+(.+)$/gm)].map(match => match[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-'));
  assert.ok(slugs.includes(anchor), `missing heading for #${anchor}`);
});

test('release pages from v0.5.0 end with the fixed sections the upgrade notice skips', () => {
  const fixed = [...read('bridge/upgrade.ts').match(/FIXED_SECTIONS = new Set\(\[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(fixed, ['升级方式与数据', '验证与已知限制']);
  const newer = (name) => { const [major, minor] = name.slice(1).split('.').map(Number); return major > 0 || minor >= 5; };
  const pages = readdirSync(path.join(root, "docs/releases")).filter(name => /^v\d+\.\d+\.\d+\.md$/.test(name) && newer(name));
  assert.ok(pages.length >= 12, `found ${pages.length} pages`);
  assert.deepEqual(pages.filter(name => JSON.stringify([...read(`docs/releases/${name}`).matchAll(/^## (.+)$/gm)].slice(-2).map(match => match[1].trim())) !== JSON.stringify(fixed)), []);
});

test('extension permissions change only on purpose', () => {
  // Any new permission is a reviewed product decision: change this list on purpose, never to make the build pass.
  const config = read('wxt.config.ts');
  const list = key => JSON.parse(config.match(new RegExp(`\\b${key}:\\s*(\\[[^\\]]*\\])`))[1]);
  assert.deepEqual(list('permissions').toSorted(), ['activeTab', 'alarms', 'contextMenus', 'nativeMessaging', 'notifications', 'offscreen', 'storage']);
  assert.deepEqual(list('host_permissions'), ['<all_urls>']);
  assert.doesNotMatch(config, /optional_(?:host_)?permissions/);
});
