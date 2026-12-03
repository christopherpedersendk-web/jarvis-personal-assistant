import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const foodSrc = await readFile(new URL('../public/view-food.js', import.meta.url), 'utf8');

function mountWatches({ apiHandler } = {}) {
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
  const ctx = vm.createContext({ document, URL, URLSearchParams, Date, Intl, console, setTimeout, clearTimeout });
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
  vm.runInContext(foodSrc, ctx);
  const view = ctx.JarvisFoodView.mount({ navigate() {}, onAskChat() {} });
  return { view, nodes, calls };
}

test('Watches, Gifts & Subscriptions tab renders price watches, 60-day birthdays, and subscription KPIs', async () => {
  const f = mountWatches({
    apiHandler: async path => {
      if (path === '/api/price-watches') {
        return { watches: [{ id: 'w1', title: 'Sonos Era 100', store: 'HiFi Klubben', lastPriceDkk: 1499, targetPriceDkk: 1600 }] };
      }
      if (path.startsWith('/api/gifts/plan')) {
        return { upcomingOccasions: [{ person: 'Maja', date: '2026-12-15', daysUntil: 12, ideas: ['LEGO'] }] };
      }
      if (path === '/api/subscriptions') {
        return {
          totalMonthlyDkk: 429,
          totalYearlyDkk: 5148,
          upcomingRenewals: [{ id: 's1' }],
          subscriptions: [{ id: 's1', name: 'Spotify', amountDkk: 109, cadence: 'månedlig', nextRenewalDate: '2026-12-10' }],
        };
      }
      return {};
    },
  });
  f.view.setTab('watches', { silent: true });
  await new Promise(r => setImmediate(r));
  assert.match(f.nodes.get('price-watches-list').text(), /Sonos Era 100/);
  assert.match(f.nodes.get('price-watches-list').text(), /Under mål/);
  assert.match(f.nodes.get('gifts-list').text(), /Maja/);
  assert.match(f.nodes.get('gifts-list').text(), /Om 12 dage/);
  assert.match(f.nodes.get('subscriptions-kpis').text(), /429 kr\.\/md/);
  assert.match(f.nodes.get('subscriptions-list').text(), /Spotify/);
});

test('Price watch check button triggers POST /api/price-watches/check and remove triggers DELETE', async () => {
  const f = mountWatches({
    apiHandler: async path => {
      if (path === '/api/price-watches') return { watches: [{ id: 'w-del', title: 'Kaffemaskine', store: 'Elgiganten', lastPriceDkk: 2500, targetPriceDkk: 2000 }] };
      return {};
    },
  });
  f.view.setTab('watches', { silent: true });
  await new Promise(r => setImmediate(r));
  await f.nodes.get('price-watches-check').emit('click');
  assert.ok(f.calls.some(c => c.path === '/api/price-watches/check' && c.method === 'POST'));
  const removeBtn = f.nodes.get('price-watches-list').findAll(n => n.tagName === 'BUTTON' && n.textContent === 'Fjern')[0];
  await removeBtn.emit('click');
  assert.ok(f.calls.some(c => c.path === '/api/price-watches/w-del' && c.method === 'DELETE'));
});
