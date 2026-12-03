import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const cmdSrc = await readFile(new URL('../public/view-command.js', import.meta.url), 'utf8');

function mountCommand({ apiHandler, aiReady = true } = {}) {
  const nodes = new Map();
  const document = {
    getElementById: id => {
      if (!nodes.has(id)) nodes.set(id, new Element('div', { id }));
      return nodes.get(id);
    },
    createElement: tag => new Element(tag),
    createTextNode: text => ({ textContent: String(text) }),
    querySelectorAll: () => [],
  };
  const calls = [];
  const ctx = vm.createContext({
    document,
    window: { addEventListener() {}, isSecureContext: true },
    Event: class { constructor(type) { this.type = type; } },
    URL, Date, Intl, console, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
  });
  vm.runInContext(apiSrc, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'synthetic-owner',
    toast() {},
    api: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET' });
      return apiHandler ? apiHandler(path, options) : {};
    },
  });
  vm.runInContext(cmdSrc, ctx);
  const view = ctx.JarvisCommandView.mount({ navigate() {}, onRefreshAll: async () => {}, getAiReady: () => aiReady });
  return { view, nodes, calls };
}

test('Command Center renders quick-prompt chips when empty and hides them once history exists', () => {
  const f = mountCommand();
  f.view.acceptHistoryPage({ items: [], revision: 'rev-1', total: 0, nextCursor: null });
  assert.equal(f.nodes.get('chat-chips').classList.contains('hidden'), false);
  assert.equal(f.nodes.get('chat-chips').children.length, 4);
  f.view.acceptHistoryPage({ items: [{ role: 'user', text: 'Hej JARVIS', channel: 'text' }], revision: 'rev-2', total: 1, nextCursor: null });
  assert.equal(f.nodes.get('chat-chips').classList.contains('hidden'), true);
  assert.match(f.nodes.get('messages').text(), /Hej JARVIS/);
});

test('Command Center AI readiness banner is hidden when ready and links to Agents when unconfigured', () => {
  const f = mountCommand({ aiReady: false });
  f.view.renderAiReadiness(false);
  assert.equal(f.nodes.get('chat-readiness').classList.contains('hidden'), false);
  assert.match(f.nodes.get('chat-readiness').text(), /OpenAI API-nøgle mangler/);
  f.view.renderAiReadiness(true);
  assert.equal(f.nodes.get('chat-readiness').classList.contains('hidden'), true);
});
