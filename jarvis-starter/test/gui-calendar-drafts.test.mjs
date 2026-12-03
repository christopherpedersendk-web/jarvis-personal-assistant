import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const foodSrc = await readFile(new URL('../public/view-food.js', import.meta.url), 'utf8');

function mountFood({ apiHandler } = {}) {
  const nodes = new Map();
  const tabBtns = ['meals', 'watches', 'receipts'].map(tab => {
    const b = new Element('button', { id: `tab-btn-${tab}` });
    b.dataset.foodTab = tab;
    nodes.set(b.id, b);
    return b;
  });
  const document = {
    getElementById: id => {
      if (!nodes.has(id)) nodes.set(id, new Element('div', { id }));
      return nodes.get(id);
    },
    createElement: tag => new Element(tag),
    createTextNode: text => ({ textContent: String(text) }),
    querySelectorAll: sel => (sel === '[data-food-tab]' ? tabBtns : []),
  };
  const calls = [];
  const navigated = [];
  const ctx = vm.createContext({ document, URL, URLSearchParams, Date, Intl, console, setTimeout, clearTimeout });
  vm.runInContext(apiSrc, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'synthetic-owner',
    toast() {},
    api: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
      if (apiHandler) return apiHandler(path, options);
      return {};
    },
  });
  vm.runInContext(foodSrc, ctx);
  const view = ctx.JarvisFoodView.mount({
    navigate: (v, opts) => navigated.push({ v, opts }),
    onAskChat() {},
  });
  return { view, nodes, tabBtns, calls, navigated };
}

test('Food & Shopping 3-tab strip switches panels cleanly and updates aria-selected', async () => {
  const f = mountFood();
  f.view.setTab('watches');
  assert.equal(f.nodes.get('food-tab-meals').classList.contains('hidden'), true);
  assert.equal(f.nodes.get('food-tab-watches').classList.contains('hidden'), false);
  assert.equal(f.nodes.get('food-tab-receipts').classList.contains('hidden'), true);
  assert.equal(f.tabBtns[1].getAttribute('aria-selected'), 'true');
  assert.equal(f.tabBtns[0].getAttribute('aria-selected'), 'false');
  assert.deepEqual(JSON.parse(JSON.stringify(f.navigated[0])), { v: 'food', opts: { tab: 'watches' } });
});

test('HandleMCP 1-click meal plan comparison posts to /api/grocery/compare-meal-plan and renders 3 stores', async () => {
  const f = mountFood({
    apiHandler: async path => {
      if (path === '/api/grocery/compare-meal-plan') {
        return {
          cheapestStore: 'rema',
          stores: [
            { store: 'nemlig', label: 'Nemlig.com', totalDkk: 485, deliveryDkk: 49, cartUrl: 'https://www.nemlig.com/' },
            { store: 'bilka', label: 'BilkaToGo', totalDkk: 460, deliveryDkk: 39, cartUrl: 'https://www.bilkatogo.dk/' },
            { store: 'rema', label: 'REMA 1000', totalDkk: 430, deliveryDkk: 29, cartUrl: 'https://shop.rema1000.dk/' },
          ],
        };
      }
      return {};
    },
  });
  await f.nodes.get('grocery-compare-plan').emit('click');
  const results = f.nodes.get('grocery-compare-results');
  assert.equal(results.children.length, 3);
  assert.match(results.children[2].className, /cheapest/);
  assert.match(results.text(), /REMA 1000/);
  assert.match(results.text(), /Billigst/);
});

test('Pending grocery cart approval always sends approvedByOwner: true and expectedRevision', async () => {
  const f = mountFood({
    apiHandler: async path => {
      if (path === '/api/meals') return { plans: [] };
      if (path === '/api/grocery/status') {
        return { proposals: [{ id: 'prop-1', status: 'pending', store: 'nemlig', storeLabel: 'Nemlig.com', revision: 3, additions: [{ name: 'Mælk' }] }] };
      }
      return { ok: true };
    },
  });
  await f.view.refresh();
  const approveBtn = f.nodes.get('grocery-proposals-list').findAll(n => n.tagName === 'BUTTON' && n.textContent.includes('Fyld kurv'))[0];
  assert.ok(approveBtn, 'approve button must be rendered');
  await approveBtn.emit('click');
  const post = f.calls.find(c => c.path === '/api/grocery/proposals/prop-1/approve');
  assert.equal(post.method, 'POST');
  assert.deepEqual(post.body, { approvedByOwner: true, expectedRevision: 3 });
});
