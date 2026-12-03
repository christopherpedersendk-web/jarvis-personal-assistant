import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const foodSrc = await readFile(new URL('../public/view-food.js', import.meta.url), 'utf8');

function mountReceipts({ apiHandler } = {}) {
  const nodes = new Map();
  const filterBtns = ['all', 'expiring'].map(kind => {
    const b = new Element('button', { id: `filter-${kind}` });
    b.dataset.receiptFilter = kind;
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
    querySelectorAll: sel => (sel === '[data-receipt-filter]' ? filterBtns : []),
  };
  const calls = [];
  const ctx = vm.createContext({ document, URL, URLSearchParams, Date, Intl, console, setTimeout, clearTimeout });
  vm.runInContext(apiSrc, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'synthetic-owner',
    toast() {},
    api: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET' });
      return apiHandler ? apiHandler(path, options) : { receipts: [] };
    },
  });
  vm.runInContext(foodSrc, ctx);
  const view = ctx.JarvisFoodView.mount({ navigate() {}, onAskChat() {} });
  return { view, nodes, document, filterBtns, calls };
}

test('Receipts & Warranties tab renders 2-year reklamationsret countdowns (green, yellow, red)', async () => {
  const day = 86400000;
  const futureLong = new Date(Date.now() + 200 * day).toISOString().slice(0, 10);
  const futureSoon = new Date(Date.now() + 20 * day).toISOString().slice(0, 10);
  const expired = new Date(Date.now() - 10 * day).toISOString().slice(0, 10);
  const f = mountReceipts({
    apiHandler: async () => ({
      receipts: [
        { id: 'r1', itemTitle: 'Sonos Beam', merchant: 'HiFi', amountDkk: 3499, purchasedAt: '2025-06-01', warrantyExpiresAt: futureLong },
        { id: 'r2', itemTitle: 'Blender', merchant: 'Elgiganten', amountDkk: 799, purchasedAt: '2024-12-01', warrantyExpiresAt: futureSoon },
        { id: 'r3', itemTitle: 'Brødrister', merchant: 'Power', amountDkk: 399, purchasedAt: '2023-01-01', warrantyExpiresAt: expired },
      ],
    }),
  });
  f.view.setTab('receipts', { silent: true });
  await new Promise(r => setImmediate(r));
  const list = f.nodes.get('receipts-list');
  assert.equal(list.children.length, 3);
  assert.match(list.children[0].text(), /dage tilbage/);
  assert.match(list.children[2].text(), /Udløbet/);
});

test('Receipts search and 30-day expiring filter query /api/receipts with q and expiringDays params', async () => {
  const f = mountReceipts();
  f.view.setTab('receipts', { silent: true });
  await new Promise(r => setImmediate(r));
  f.document.getElementById('receipts-search-input').value = 'Sonos';
  await f.nodes.get('receipts-search-form').emit('submit');
  assert.ok(f.calls.some(c => c.path === '/api/receipts?q=Sonos'));
  await f.filterBtns[1].emit('click');
  assert.ok(f.calls.some(c => c.path === '/api/receipts?q=Sonos&expiringDays=30'));
});
