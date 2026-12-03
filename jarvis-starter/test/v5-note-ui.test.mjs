import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const navSrc = await readFile(new URL('../public/gui-navigation.js', import.meta.url), 'utf8');
const chatSrc = await readFile(new URL('../public/chat-draft.js', import.meta.url), 'utf8');
const cmdSrc = await readFile(new URL('../public/view-command.js', import.meta.url), 'utf8');
const foodSrc = await readFile(new URL('../public/view-food.js', import.meta.url), 'utf8');
const homeSrc = await readFile(new URL('../public/view-home.js', import.meta.url), 'utf8');
const agentsSrc = await readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8');
const appSrc = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

function bootApp({ apiHandler } = {}) {
  const nodes = new Map();
  const docEvents = new Map();
  const getNode = id => {
    if (!nodes.has(id)) nodes.set(id, new Element('div', { id }));
    return nodes.get(id);
  };
  getNode('search-modal').classList.add('hidden');
  const document = {
    readyState: 'complete',
    visibilityState: 'visible',
    activeElement: null,
    title: '',
    getElementById: getNode,
    createElement: tag => new Element(tag),
    createTextNode: text => ({ textContent: String(text) }),
    querySelectorAll: () => [],
    addEventListener(name, fn) { if (!docEvents.has(name)) docEvents.set(name, []); docEvents.get(name).push(fn); },
    dispatchEvent() {},
    async emit(name, event = {}) { for (const fn of docEvents.get(name) || []) await fn({ preventDefault() {}, ...event }); },
  };
  const calls = [];
  const ctx = vm.createContext({
    document,
    window: { location: { href: 'https://synthetic.invalid/?view=home' }, addEventListener() {}, isSecureContext: true },
    history: { pushState() {}, replaceState() {} },
    CustomEvent: class { constructor(type) { this.type = type; } },
    Event: class { constructor(type) { this.type = type; } },
    fetch: async path => {
      if (path === '/api/auth/session') return { ok: true, json: async () => ({ authenticated: false }) };
      return { ok: true, headers: new Map([['Content-Type', 'application/json']]), json: async () => ({}) };
    },
    URL, URLSearchParams, Date, Intl, console, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
  });
  for (const src of [apiSrc, navSrc, chatSrc, cmdSrc, foodSrc, homeSrc, agentsSrc]) vm.runInContext(src, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'cookie-session:1',
    setToken() {},
    toast() {},
    api: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET' });
      return apiHandler ? apiHandler(path, options) : {};
    },
  });
  vm.runInContext(appSrc, ctx);
  getNode('workspace').classList.remove('hidden');
  return { document, nodes, calls };
}

test('Global Search modal opens via Cmd/Ctrl+K, closes via Escape, and aggregates safe search results', async () => {
  const f = bootApp({
    apiHandler: async path => {
      if (path === '/api/knowledge/search') return { results: [{ title: '<script>alert(1)</script> Note', snippet: 'Sikker tekst' }] };
      if (path === '/api/organizer/search') return { results: [{ title: 'Indkøbsliste', collectionTitle: 'Hjem' }] };
      if (path.startsWith('/api/receipts')) return { receipts: [{ itemTitle: 'Sonos', merchant: 'HiFi', warrantyExpiresAt: '2028-01-01' }] };
      return {};
    },
  });
  await f.document.emit('keydown', { ctrlKey: true, key: 'k' });
  assert.equal(f.nodes.get('search-modal').classList.contains('hidden'), false);
  f.nodes.get('search-input').value = 'Sonos';
  await f.nodes.get('search-form').emit('submit');
  const results = f.nodes.get('search-results');
  assert.equal(results.children.length, 3);
  assert.match(results.text(), /<script>alert\(1\)<\/script>/);
  assert.match(results.text(), /Sonos/);
  await f.document.emit('keydown', { key: 'Escape' });
  assert.equal(f.nodes.get('search-modal').classList.contains('hidden'), true);
});
