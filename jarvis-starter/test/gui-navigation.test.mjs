import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const code = await readFile(new URL('../public/gui-navigation.js', import.meta.url), 'utf8');
const context = vm.createContext({ URL });
vm.runInContext(code, context);
const navigation = context.JarvisNavigation;
const plain = value => JSON.parse(JSON.stringify(value));

test('GUI-T02 canonical 5-view IA (?view=start default + 4 domain views) and legacy destinations map cleanly', () => {
  assert.deepEqual(plain(navigation.mainViews), ['start', 'home', 'food', 'home-network', 'agents']);
  assert.deepEqual(plain(navigation.foodTabs), ['meals', 'watches', 'receipts']);
  assert.equal(navigation.fromURL('https://synthetic.invalid/').view, 'start', 'clean launch defaults to ?view=start');
  assert.equal(navigation.fromURL('https://synthetic.invalid/?view=home').view, 'home', 'explicit ?view=home opens I dag');
  assert.equal(navigation.fromURL('https://synthetic.invalid/?attention=1').view, 'home', 'attention deep link without view opens I dag');
  assert.equal(navigation.fromURL('https://synthetic.invalid/?attention=1').attention, true);

  const expected = {
    start: ['start', null],
    home: ['home', null],
    decisions: ['home', null],
    plan: ['home', null],
    tasks: ['home', null],
    projects: ['home', null],
    calendar: ['home', null],
    organizer: ['home', null],
    secretary: ['home', null],
    meals: ['food', 'meals'],
    watches: ['food', 'watches'],
    receipts: ['food', 'receipts'],
    'smart-home': ['home-network', null],
    'home-network': ['home-network', null],
    settings: ['agents', null],
    system: ['agents', null],
    agents: ['agents', null],
  };
  for (const [legacy, destination] of Object.entries(expected)) {
    const route = navigation.resolve(legacy);
    assert.deepEqual([route.view, route.tab], destination, legacy);
  }
  const search = navigation.resolve('knowledge');
  assert.equal(search.view, 'home');
  assert.equal(search.panel, 'search');
  assert.deepEqual([navigation.resolve('plan', { section: 'meals' }).view, navigation.resolve('plan', { section: 'meals' }).tab], ['food', 'meals']);
});

test('GUI-T01/T02 precise old source links open their mapped domain rather than an overlaid search', () => {
  const expected = {
    'memory:one': ['agents', null],
    'claim:one': ['agents', null],
    'skill:daily-briefing:1.0.0': ['agents', null],
    'openclaw:weather': ['agents', null],
    'organizer:list:item': ['home', null],
    'project:one': ['home', null],
    'task:one': ['home', null],
    'personal-task:one': ['home', null],
    'follow-up:one': ['home', null],
    'google-calendar:primary:2026-11-05:event:2026-11-05T09%3A14%3A00.000Z': ['home', null],
    'recipe:one': ['food', 'meals'],
    'household:2026-11-05': ['food', 'meals'],
    'meal-plan:one': ['food', 'meals'],
    'shopping-draft:one': ['food', 'meals'],
    'nemlig-proposal:one': ['food', 'meals'],
    'grocery:compare': ['food', 'meals'],
    'price-watch:1': ['food', 'watches'],
    'subscription:1': ['food', 'watches'],
    'gift:1': ['food', 'watches'],
    'receipt:1': ['food', 'receipts'],
    'smart-home:hue': ['home-network', null],
    'home-network:pihole': ['home-network', null],
  };
  for (const [sourceId, destination] of Object.entries(expected)) {
    const route = navigation.fromURL(`https://synthetic.invalid/?view=knowledge&source=${encodeURIComponent(sourceId)}`);
    assert.deepEqual([route.view, route.tab], destination, sourceId);
    assert.equal(route.sourceId, sourceId, 'the exact object identity survives');
    assert.equal(route.panel, null, `${sourceId}: old knowledge alias cannot conceal the selected source`);
  }
});

test('GUI-T02 canonical URL roundtrip preserves source, unrelated parameters and fragment', () => {
  const original = 'https://synthetic.invalid/?view=meals&source=household%3A2026-11-05&filter=mine#day';
  const route = navigation.fromURL(original);
  const url = navigation.toURL(original, route);
  assert.equal(url.searchParams.get('view'), 'food');
  assert.equal(url.searchParams.get('tab'), 'meals');
  assert.equal(url.searchParams.get('source'), 'household:2026-11-05');
  assert.equal(url.searchParams.get('filter'), 'mine');
  assert.equal(url.hash, '#day');
  assert.deepEqual(plain(navigation.fromURL(url.href)), plain(route));
});

test('GUI-T02 explicit search history keeps its underlying destination and valid food tab', () => {
  const route = navigation.fromURL('https://synthetic.invalid/?view=food&tab=receipts&panel=search');
  assert.equal(route.view, 'food');
  assert.equal(route.tab, 'receipts');
  assert.equal(route.panel, 'search');
  const url = navigation.toURL('https://synthetic.invalid/?filter=mine', route);
  assert.deepEqual(plain(navigation.fromURL(url.href)), plain(route));
});

test('GUI-T02 unsupported routes and incompatible tabs cannot expose a phantom destination', () => {
  assert.equal(navigation.resolve('does-not-exist').view, 'start');
  const food = navigation.resolve('food', { tab: 'alien', panel: 'popup' });
  assert.deepEqual([food.view, food.tab, food.panel], ['food', 'meals', null]);
  const agents = navigation.resolve('agents', { tab: 'meals' });
  assert.deepEqual([agents.view, agents.tab], ['agents', null]);
});

test('GUI-T02 an explicitly opened search overlay survives an exact-source reload and roundtrip', () => {
  const route = navigation.fromURL('https://synthetic.invalid/?view=food&tab=meals&source=recipe%3Aone&panel=search');
  assert.equal(route.sourceId, 'recipe:one');
  assert.equal(route.tab, 'meals');
  assert.equal(route.panel, 'search');
  assert.deepEqual(plain(navigation.fromURL(navigation.toURL('https://synthetic.invalid/', route).href)), plain(route));
});

test('GUI-T02 the legacy secretary destination retains its attention flag on canonical reload', () => {
  const route = navigation.fromURL('https://synthetic.invalid/?view=secretary');
  assert.equal(route.view, 'home');
  assert.equal(route.attention, true);
  const url = navigation.toURL('https://synthetic.invalid/', route);
  assert.equal(url.searchParams.get('attention'), '1');
  assert.deepEqual(plain(navigation.fromURL(url.href)), plain(route));
});

test('GUI-T07 a resolved watches destination stays on food/watches after reloading its canonical URL', () => {
  const route = navigation.fromURL('https://synthetic.invalid/?view=watches&source=price-watch%3Amonitor-id');
  assert.equal(route.view, 'food');
  assert.equal(route.tab, 'watches');
  assert.equal(route.sourceId, 'price-watch:monitor-id');
  const reloaded = navigation.fromURL(navigation.toURL('https://synthetic.invalid/', route).href);
  assert.equal(reloaded.view, 'food');
  assert.equal(reloaded.tab, 'watches');
});

test('v8.1.1 Agents & Settings sub-screens roundtrip cleanly via ?view=agents&tab=<name> without altering default null tab', () => {
  assert.deepEqual(plain(navigation.agentsTabs), ['overview', 'hub', 'integrations', 'kiosk', 'security', 'settings']);
  for (const tab of ['overview', 'hub', 'integrations', 'kiosk', 'security', 'settings']) {
    const route = navigation.fromURL(`https://synthetic.invalid/?view=agents&tab=${tab}`);
    assert.equal(route.view, 'agents');
    assert.equal(route.tab, tab);
    const url = navigation.toURL('https://synthetic.invalid/', route);
    assert.equal(url.searchParams.get('view'), 'agents');
    assert.equal(url.searchParams.get('tab'), tab);
    assert.deepEqual(plain(navigation.fromURL(url.href)), plain(route));
  }
});

test('GUI-T10 route context uses the exact source identity and never manufactures a conversation ID', () => {
  const value = navigation.context(navigation.resolve('food', { tab: 'receipts', sourceId: 'receipt:sonos-1' }));
  assert.equal(value.sourceId, 'receipt:sonos-1');
  assert.match(value.label, /Kvitteringer & Garanti/);
  assert.equal('conversationId' in value, false);
});
