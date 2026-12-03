import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const foodSrc = await readFile(new URL('../public/view-food.js', import.meta.url), 'utf8');

function mountMeals({ apiHandler } = {}) {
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
  const asked = [];
  const ctx = vm.createContext({ document, URL, URLSearchParams, Date, Intl, console, setTimeout, clearTimeout });
  vm.runInContext(apiSrc, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'synthetic-owner',
    toast() {},
    api: async (path, options = {}) => (apiHandler ? apiHandler(path, options) : {}),
  });
  vm.runInContext(foodSrc, ctx);
  const view = ctx.JarvisFoodView.mount({ navigate() {}, onAskChat: p => asked.push(p) });
  return { view, nodes, document, asked };
}

test('Meals & Groceries tab renders week meal cards with leftover badges and servings', async () => {
  const f = mountMeals({
    apiHandler: async path => {
      if (path === '/api/meals') {
        return {
          plans: [{
            id: 'p1',
            archived: false,
            days: [
              { date: 'Mandag', title: 'Kylling i karry', servings: 4, leftovers: false },
              { date: 'Tirsdag', title: 'Kylling i karry (rester)', servings: 4, leftovers: true },
            ],
          }],
        };
      }
      return { proposals: [] };
    },
  });
  await f.view.refresh();
  const grid = f.nodes.get('meals-week-grid');
  assert.equal(grid.children.length, 2);
  assert.match(grid.children[0].text(), /Kylling i karry/);
  assert.match(grid.children[1].text(), /Rester/);
});

test('HandleMCP store comparison rejects unsafe/credentialed cart URLs and renders safe HTTPS links', async () => {
  const f = mountMeals({
    apiHandler: async path => {
      if (path === '/api/grocery/compare') {
        return {
          cheapestStore: 'nemlig',
          stores: [
            { store: 'nemlig', label: 'Nemlig.com', totalDkk: 99, deliveryDkk: 0, cartUrl: 'https://www.nemlig.com/kurv' },
            { store: 'bad', label: 'BadStore', totalDkk: 120, deliveryDkk: 0, cartUrl: 'javascript:alert(1)' },
            { store: 'cred', label: 'CredStore', totalDkk: 130, deliveryDkk: 0, cartUrl: 'https://user:pass@example.com/' },
          ],
        };
      }
      return {};
    },
  });
  f.document.getElementById('grocery-compare-input').value = 'sødmælk, rugbrød';
  await f.nodes.get('grocery-compare-form').emit('submit');
  const results = f.nodes.get('grocery-compare-results');
  const links = results.findAll(n => n.tagName === 'A');
  assert.equal(links.length, 1);
  assert.equal(links[0].getAttribute('href'), 'https://www.nemlig.com/kurv');
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');
});

test('Update meal plan button delegates creation to Chat instead of a legacy form', async () => {
  const f = mountMeals();
  await f.nodes.get('food-ask-mealplan').emit('click');
  assert.equal(f.asked.length, 1);
  assert.match(f.asked[0], /madplan/i);
});
