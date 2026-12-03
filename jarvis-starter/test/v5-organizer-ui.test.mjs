import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const homeSrc = await readFile(new URL('../public/view-home.js', import.meta.url), 'utf8');

function mountHome({ apiHandler } = {}) {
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
  const asked = [];
  const ctx = vm.createContext({ document, URL, Date, Intl, console, setTimeout, clearTimeout });
  vm.runInContext(apiSrc, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'synthetic-owner',
    toast() {},
    api: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
      return apiHandler ? apiHandler(path, options) : {};
    },
  });
  vm.runInContext(homeSrc, ctx);
  const view = ctx.JarvisHomeView.mount({ onAskChat: prompt => asked.push(prompt) });
  return { view, nodes, calls, asked };
}

test('Home & Network view renders Red/Yellow/Green Traffic-Light Dashboard and never auto-calls 409 deferred Hue/Sonos routes', async () => {
  const f = mountHome({
    apiHandler: async path => {
      if (path === '/api/home-network-health') {
        return {
          configured: true,
          overall: 'yellow',
          counts: { green: 4, yellow: 1, red: 0 },
          observedAt: '2026-12-03T08:00:00.000Z',
          home: { indicators: [{ id: 'hue', label: 'Philips Hue', status: 'green', value: 'OK' }] },
          network: { indicators: [{ id: 'pihole', label: 'Pi-hole DNS', status: 'yellow', value: '18% blokeret' }] },
        };
      }
      if (path === '/api/smart-home') {
        return { hue: { connectionState: 'connected' }, sonos: { connectionState: 'not_verified' }, events: [{ label: 'Dørklokke', at: '2026-12-03T07:55:00.000Z' }] };
      }
      return {};
    },
  });
  await f.view.refresh();
  assert.match(f.nodes.get('home-overall-banner').text(), /Gul · Advarsel/);
  assert.match(f.nodes.get('home-sensors-grid').text(), /Philips Hue/);
  assert.match(f.nodes.get('network-security-grid').text(), /Pi-hole DNS/);
  assert.match(f.nodes.get('home-events-list').text(), /Dørklokke/);
  assert.equal(f.calls.some(c => /\/api\/smart-home\/(?:hue|sonos)\//.test(c.path)), false, 'must never call deferred 409 Hue/Sonos endpoints');
});

test('Home & Network test doorbell button posts /api/smart-home/test-event and quick prompts delegate to Chat', async () => {
  const f = mountHome();
  await f.view.refresh();
  await f.nodes.get('home-test-event').emit('click');
  assert.ok(f.calls.some(c => c.path === '/api/smart-home/test-event' && c.method === 'POST'));
  const firstPromptBtn = f.nodes.get('home-quick-controls').findAll(n => n.tagName === 'BUTTON')[0];
  await firstPromptBtn.emit('click');
  assert.equal(f.asked.length, 1);
});
