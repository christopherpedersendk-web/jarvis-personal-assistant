import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');
const html = await readFile(join(publicDir, 'index.html'), 'utf8');

test('Danish 4-view UI contract: zero duplicate IDs, zero legacy forms/dropdowns, safe DOM, prose reduction', async () => {
  assert.match(html, /<html lang="da">/);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]);
  assert.equal(ids.length, new Set(ids).size, 'duplicate DOM IDs create ambiguous state and focus');

  // 5 canonical top-level views (start + 4 domains) & 3 Food sub-tabs
  for (const view of ['start', 'home', 'food', 'home-network', 'agents']) {
    assert.ok(ids.includes(`view-${view}`), `missing view panel view-${view}`);
  }
  for (const tab of ['meals', 'watches', 'receipts']) {
    assert.ok(ids.includes(`food-tab-${tab}`), `missing food sub-tab panel food-tab-${tab}`);
  }
  for (const tab of ['overview', 'hub', 'integrations', 'kiosk', 'security', 'settings']) {
    assert.ok(ids.includes(`agents-tab-${tab}`), `missing agents sub-tab panel agents-tab-${tab}`);
  }

  // Ground-up cleanup invariants: zero <details>, zero <select>, zero inline scripts/styles, zero legacy creation forms
  assert.deepEqual([...html.matchAll(/<details id="([^"]+)"/g)].map(match => match[1]), ['approvals-panel', 'decision-log']);
  assert.equal((html.match(/<select\b/gi) || []).length, 0, '<select> dropdown walls must be removed');
  assert.equal((html.match(/<style\b/gi) || []).length, 0, 'inline <style> violates CSP');
  assert.equal((html.match(/\son[a-z]+\s*=/gi) || []).length, 0, 'inline event handlers violate CSP');
  assert.equal((html.match(/\sstyle\s*=/gi) || []).length, 0, 'inline style attributes violate CSP');
  for (const removed of ['task-form', 'project-form', 'code-form', 'personal-task-form', 'meal-family-form', 'meal-google-calendar-form', 'more-toggle']) {
    assert.equal(ids.includes(removed), false, `legacy element #${removed} must remain removed`);
  }

  // Prose reduction: >= 70% reduction from 1,159-word baseline (<= 345 words in <p> elements)
  const pWords = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(m => m[1].replace(/<[^>]+>/g, ' ').trim())
    .join(' ')
    .split(/\s+/)
    .filter(Boolean).length;
  assert.ok(pWords <= 345, `expected >= 70% prose reduction (<= 345 words), got ${pWords}`);

  // All linked CSS and deferred JS assets exist on disk
  const scripts = [...html.matchAll(/<script\s+defer\s+src="\/([^"]+)"><\/script>/g)].map(x => x[1]);
  const styles = [...html.matchAll(/<link\s+rel="stylesheet"\s+href="\/([^"]+)">/g)].map(x => x[1]);
  assert.equal(styles.length, 3, 'expected 3 modular CSS files');
  assert.equal(scripts.length, 11, 'expected 11 modular JS files');
  assert.ok(scripts.includes('movia.js'), 'Movia settings must load with the app');
  for (const asset of [...styles, ...scripts]) {
    assert.ok((await stat(join(publicDir, asset))).isFile(), `missing static asset ${asset}`);
  }

  // Every byId('...') in public/*.js references a real static ID in index.html, and zero unsafe DOM HTML sinks exist
  const publicFiles = await readdir(publicDir);
  assert.deepEqual(publicFiles.sort(), ['index.html', 'fonts', 'manifest.json', 'sw.js', 'icon.svg', ...styles, ...scripts].sort());
  const swSrc = await readFile(join(publicDir, 'sw.js'), 'utf8');
  assert.match(swSrc, /url\.pathname\.startsWith\('\/api\/'\)/, 'Service Worker must never cache /api/* endpoints');
  for (const file of scripts) {
    const src = await readFile(join(publicDir, file), 'utf8');
    assert.doesNotMatch(src, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/, `unsafe HTML sink in ${file}`);
    for (const id of new Set([...src.matchAll(/byId\('([^']+)'\)/g)].map(x => x[1]))) {
      assert.ok(ids.includes(id), `${file} refers to absent static ID #${id}`);
    }
  }

  // Zero runtime/dev npm dependencies and schema v1 preserved
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.jarvisSchemaVersion, 1);
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0, 'must have zero runtime npm dependencies');
  assert.equal(Object.keys(pkg.devDependencies || {}).length, 0, 'must have zero dev npm dependencies');
});

test('GUI polish & defense-in-depth regressions: [hidden], inline-form buttons, control chars, el() on* guard, prototype lookup', async () => {
  const vm = await import('node:vm');
  const stylesCss = await readFile(join(publicDir, 'styles.css'), 'utf8');
  const layoutCss = await readFile(join(publicDir, 'layout.css'), 'utf8');
  const appJs = await readFile(join(publicDir, 'app.js'), 'utf8');
  const apiJs = await readFile(join(publicDir, 'api.js'), 'utf8');
  const foodJs = await readFile(join(publicDir, 'view-food.js'), 'utf8');
  const navJs = await readFile(join(publicDir, 'gui-navigation.js'), 'utf8');

  assert.match(stylesCss, /\[hidden\]\s*\{[^}]*display:\s*none\s*!important;/);
  assert.match(layoutCss, /\.inline-form\s+button\s*\{[^}]*white-space:\s*nowrap;/);
  assert.match(layoutCss, /\.inline-form\s+button\s*\{[^}]*flex-shrink:\s*0;/);
  assert.match(appJs, /if\s*\(wasHidden\)\s*\{[\s\S]*currentRoute\.panel\s*===\s*'search'[\s\S]*openSearchModal\(\)/);

  const attrs = new Map();
  const listeners = new Map();
  const fakeDoc = {
    createElement: tag => ({
      tagName: tag.toUpperCase(),
      dataset: {},
      setAttribute: (k, v) => attrs.set(k, v),
      addEventListener: (k, fn) => listeners.set(k, fn),
      append: () => {},
    }),
    createTextNode: s => s,
    getElementById: () => null,
  };
  const sandbox = {
    URL,
    document: fakeDoc,
    window: {},
    localStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);
  vm.runInNewContext(foodJs, sandbox);
  vm.runInNewContext(navJs, sandbox);

  // safeUrl & sourceUrl reject ASCII control characters
  assert.equal(sandbox.JarvisApi.safeUrl('https://example.com/\r\nX-Injected: 1'), null);
  assert.equal(sandbox.JarvisApi.safeUrl('https://example.com/\u0000evil'), null);
  assert.equal(sandbox.JarvisApi.safeUrl('https://example.com/ok'), 'https://example.com/ok');
  assert.equal(sandbox.JarvisWatches.sourceUrl('https://example.com/\r\nfoo'), null);
  assert.equal(sandbox.JarvisWatches.sourceUrl('https://example.com/\u0000foo'), null);

  // el() ignores non-function on* attributes (case-insensitive)
  let clicked = false;
  sandbox.JarvisApi.el('button', { onclick: 'alert(1)', ONMOUSEOVER: 'alert(2)', onClick: () => { clicked = true; }, 'data-ok': '1' });
  assert.equal(attrs.has('onclick'), false);
  assert.equal(attrs.has('ONMOUSEOVER'), false);
  assert.equal(attrs.get('data-ok'), '1');
  listeners.get('click')?.();
  assert.equal(clicked, true);

  // gui-navigation resolve() ignores Object.prototype keys
  assert.equal(sandbox.JarvisNavigation.resolve('toString').view, 'start');
  assert.equal(sandbox.JarvisNavigation.resolve('constructor').view, 'start');
});

