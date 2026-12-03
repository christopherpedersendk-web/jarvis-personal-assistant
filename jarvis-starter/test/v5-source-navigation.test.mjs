import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const navSrc = await readFile(new URL('../public/gui-navigation.js', import.meta.url), 'utf8');
const ctx = vm.createContext({ URL });
vm.runInContext(navSrc, ctx);
const nav = ctx.JarvisNavigation;

test('sourceRoute maps every domain source prefix to its canonical 4-view destination', () => {
  const cases = [
    ['household:2026-12-03', 'food', 'meals'],
    ['recipe:pasta', 'food', 'meals'],
    ['meal-plan:week-49', 'food', 'meals'],
    ['nemlig-proposal:1', 'food', 'meals'],
    ['grocery:compare', 'food', 'meals'],
    ['price-watch:sonos', 'food', 'watches'],
    ['subscription:spotify', 'food', 'watches'],
    ['gift:maja', 'food', 'watches'],
    ['receipt:elgiganten-1', 'food', 'receipts'],
    ['smart-home:hue', 'home-network', null],
    ['home-network:pihole', 'home-network', null],
    ['memory:pref-1', 'agents', null],
    ['claim:allergen-1', 'agents', null],
    ['skill:daily-briefing:2.0.0', 'agents', null],
    ['openclaw:weather', 'agents', null],
    ['organizer:list:item', 'home', null],
    ['project:jarvis', 'home', null],
    ['task:1', 'home', null],
    ['google-calendar:primary:ev1', 'home', null],
  ];
  for (const [source, expectedView, expectedTab] of cases) {
    const dest = nav.sourceRoute(source);
    assert.deepEqual(JSON.parse(JSON.stringify(dest)), { view: expectedView, tab: expectedTab }, source);
    const route = nav.fromURL(`https://synthetic.invalid/?view=home&source=${encodeURIComponent(source)}`);
    assert.equal(route.view, expectedView, source);
    assert.equal(route.tab, expectedTab, source);
    assert.equal(route.sourceId, source, source);
  }
});

test('sourceRoute rejects malformed or overly long source IDs safely', () => {
  assert.equal(nav.sourceRoute(''), null);
  assert.equal(nav.sourceRoute('no-colon'), null);
  assert.equal(nav.sourceRoute('unknown-prefix:123'), null);
  const longRoute = nav.resolve('home', { sourceId: `recipe:${'a'.repeat(400)}` });
  assert.equal(longRoute.sourceId, null);
});
