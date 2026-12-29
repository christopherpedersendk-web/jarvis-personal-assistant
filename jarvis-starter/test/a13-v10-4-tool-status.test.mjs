import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');

const FROZEN_NOW = Date.parse('2026-12-29T16:19:00Z');
const CANONICAL_OFFERS = Object.freeze([
  { store: 'nemlig', state: 'connected', checkedAt: '2026-12-29T16:17:47.000Z' },
  { store: 'bilkatogo', state: 'not_verified', checkedAt: null },
  { store: 'rema1000', state: 'cache_read_only', checkedAt: '2026-12-29T16:18:00.000Z' },
]);

const BASE_TOOLS = Object.freeze([
  { name: 'search_web', allowed: true, provider: 'openclaw', state: 'verified', reason: 'gateway_verified', checkedAt: '2026-12-29T16:15:00.000Z' },
  { name: 'read_product_page', allowed: true, provider: 'openclaw_browser', state: 'unverified', reason: 'browser_unverified', checkedAt: '2026-12-27T10:00:00.000Z' },
  { name: 'run_openclaw_skill', allowed: true, provider: 'openclaw', state: 'unverified', reason: 'check_individual_skill', checkedAt: null },
  { name: 'propose_browser_read', allowed: true, provider: 'webworkspace', state: 'configured', reason: 'review_required', checkedAt: null },
  { name: 'list_grocery_offers', allowed: true, provider: 'handlemcp', state: 'configured', reason: 'adapter_configured', checkedAt: null },
  { name: 'propose_grocery_cart', allowed: true, provider: 'handlemcp', state: 'configured', reason: 'adapter_configured', checkedAt: null },
]);

function createMiniDom() {
  const byIdMap = new Map();
  class FakeEl {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.disabled = false;
      this.dataset = {};
      this.attrs = new Map();
      this.children = [];
      this.listeners = new Map();
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.add(c));
          this.className = [...set].join(' ');
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.delete(c));
          this.className = [...set].join(' ');
        },
        toggle: (c, force) => {
          const has = this.className.split(/\s+/).includes(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(c);
          else this.classList.remove(c);
        },
        contains: c => this.className.split(/\s+/).includes(c),
      };
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'id') { this.id = String(v); byIdMap.set(this.id, this); }
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      for (const fn of this.listeners.get(event.type) || []) fn(event);
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null || n === false) continue;
        this.children.push(typeof n === 'string' ? { textContent: n } : n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    allText() {
      const parts = [];
      if (this.textContent) parts.push(this.textContent);
      for (const c of this.children) {
        if (c instanceof FakeEl) parts.push(c.allText());
        else if (c?.textContent) parts.push(c.textContent);
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    }
    findAll(predicate) {
      const out = [];
      const walk = node => {
        if (node instanceof FakeEl) {
          if (predicate(node)) out.push(node);
          for (const c of node.children) walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const document = {
    createElement: tag => new FakeEl(tag),
    createTextNode: text => ({ textContent: String(text) }),
    getElementById: id => byIdMap.get(id) || null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  function register(id, tag = 'div', attrs = {}) {
    const node = new FakeEl(tag);
    node.id = id;
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    byIdMap.set(id, node);
    return node;
  }
  return { document, register, FakeEl };
}

function makeEl(document) {
  return (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'onClick') node.addEventListener('click', v);
      else if (k === 'dataset' && typeof v === 'object') Object.assign(node.dataset, v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    node.append(...children);
    return node;
  };
}

async function mountToolsView(apiHandler, { nowMs = FROZEN_NOW, token = 'owner-token-v104' } = {}) {
  const agentsJs = await readFile(join(publicDir, 'view-agents.js'), 'utf8');
  const { document, register } = createMiniDom();
  const el = makeEl(document);
  const pill = (level, label) => {
    const normalized = ['green', 'yellow', 'red', 'neutral'].includes(level) ? level : 'neutral';
    return el('span', { className: `pill pill-${normalized}`, text: label || normalized });
  };

  for (const id of [
    'tools-capabilities-card', 'tools-cap-mode-pill', 'tools-cap-stop-pill',
    'tools-cap-refresh', 'tools-cap-mode-note', 'tools-cap-health-summary',
    'tools-cap-grocery-offers', 'tools-cap-lanes', 'tools-cap-counts',
    'tools-cap-toggle-detail', 'tools-cap-detail-panel', 'tools-cap-search',
    'tools-cap-search-clear', 'tools-cap-filters', 'tools-cap-list',
    'chat-private-toggle', 'logout-settings',
  ]) {
    register(id, id.endsWith('toggle') || id.endsWith('refresh') || id.endsWith('clear') ? 'button' : 'div');
  }
  document.getElementById('chat-private-toggle').setAttribute('aria-pressed', 'false');
  document.getElementById('tools-cap-grocery-offers').classList.add('hidden');
  document.getElementById('tools-cap-detail-panel').classList.add('hidden');

  let currentNow = nowMs;
  let currentToken = token;
  let nextTimerId = 1;
  const timers = new Map();
  const storageWrites = [];
  const fakeStorage = {
    setItem: (...args) => storageWrites.push(args),
    getItem: () => null,
    removeItem: () => {},
  };

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(currentNow);
      else super(...args);
    }
    static now() { return currentNow; }
  }

  const sandbox = {
    URL, Intl, console, Promise, Set, Map,
    Date: FakeDate,
    setTimeout: (fn, delay) => {
      const id = nextTimerId++;
      timers.set(id, { fn, runAt: currentNow + Number(delay || 0) });
      return id;
    },
    clearTimeout: id => { timers.delete(id); },
    document,
    localStorage: fakeStorage,
    sessionStorage: fakeStorage,
    JarvisApi: {
      api: apiHandler,
      toast: () => {},
      el,
      pill,
      getToken: () => currentToken,
    },
    JarvisSettings: { attach: () => ({ refresh: async () => {} }) },
    JarvisHealth: { operations: () => '', presentation: () => ({}), ollama: () => ({ level: 'neutral', badge: '', metric: '' }) },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(agentsJs, sandbox);

  const view = sandbox.JarvisAgentsView.mount({ navigate: () => {}, onStopVoice: () => {} });
  return {
    view,
    document,
    storageWrites,
    Caps: sandbox.JarvisToolCapabilities,
    setToken: next => { currentToken = next; },
    advanceMs: delta => {
      currentNow += delta;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.runAt <= currentNow) {
          timers.delete(id);
          entry.fn();
        }
      }
    },
  };
}

test('A13 v10.4 pure helpers: maps all 8 groceryOffers states, Copenhagen times, 5-min expiry, unknown/invalid safety, and OpenClaw non-inference', async () => {
  const agentsJs = await readFile(join(publicDir, 'view-agents.js'), 'utf8');
  const sandbox = { URL, Intl, Date, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(agentsJs, sandbox);
  const C = sandbox.JarvisToolCapabilities;

  // Canonical fixture at frozen clock 2026-12-29T16:19:00Z
  const parsed = C.sanitizeGroceryOffers(CANONICAL_OFFERS, FROZEN_NOW);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].storeLabel, 'Nemlig.com');
  assert.equal(parsed[0].state, 'connected');
  assert.equal(parsed[0].label, 'Seneste tilbudsopslag lykkedes');
  assert.equal(parsed[0].icon, '✓');
  assert.match(parsed[0].checkedText, /17[.:]17/);
  assert.equal(parsed[1].storeLabel, 'BilkaToGo');
  assert.equal(parsed[1].state, 'not_verified');
  assert.equal(parsed[1].label, 'Ikke testet');
  assert.equal(parsed[2].storeLabel, 'REMA 1000');
  assert.equal(parsed[2].state, 'cache_read_only');
  assert.equal(parsed[2].label, 'UV-cachen er skrivebeskyttet');
  assert.match(parsed[2].checkedText, /17[.:]18/);

  // Advance clock across the 5-minute boundary (16:17:47Z + 5m = 16:22:47Z -> at 16:23:00Z must expire to stale!)
  const afterFiveMin = C.sanitizeGroceryOffers(CANONICAL_OFFERS, Date.parse('2026-12-29T16:23:00Z'));
  assert.equal(afterFiveMin[0].state, 'stale');
  assert.equal(afterFiveMin[0].label, 'Forældet kontrol');

  // All remaining states have exact required Danish labels & no password guessing on access_denied
  const extras = C.sanitizeGroceryOffers([
    { store: 'nemlig', state: 'not_configured', checkedAt: null },
    { store: 'bilkatogo', state: 'timeout', checkedAt: '2026-12-29T16:18:00.000Z' },
    { store: 'rema1000', state: 'unavailable', checkedAt: '2026-12-29T16:18:00.000Z' },
    { store: 'nemlig', state: 'access_denied', checkedAt: '2026-12-29T16:18:00.000Z' },
    { store: 'bilkatogo', state: 'stale', checkedAt: '2026-12-29T16:00:00.000Z' },
    { store: 'rema1000', state: 'brand_new_state', checkedAt: '2026-12-29T16:18:00.000Z' },
    { store: 'nemlig', state: 'connected', checkedAt: 'invalid-date' },
    { store: 'bilkatogo', state: 'connected', checkedAt: null },
  ], FROZEN_NOW);
  assert.equal(extras[0].label, 'Mangler opsætning');
  assert.equal(extras[1].label, 'Tidsgrænse overskredet');
  assert.equal(extras[2].label, 'Opslag mislykkedes');
  assert.equal(extras[3].label, 'Adgang afvist');
  assert.doesNotMatch(extras[3].guidance, /adgangskode|password|kodeord/i, 'access_denied must not guess password issues');
  assert.equal(extras[4].label, 'Forældet kontrol');
  // Unknown state, invalid date, or missing timestamp on connected must NEVER look verified
  assert.equal(extras[5].state, 'unknown');
  assert.equal(extras[5].level, 'yellow');
  assert.equal(extras[6].state, 'unknown');
  assert.equal(extras[6].checkedText, 'Ugyldigt tidspunkt');
  assert.equal(extras[7].state, 'unknown');

  // Legacy missing groceryOffers returns null
  assert.equal(C.sanitizeGroceryOffers(undefined, FROZEN_NOW), null);

  // OpenClaw gateway verified must NEVER mark openclaw_skill verified
  const lanes = C.buildCoreLanes({
    capabilities: null,
    openClawConn: { enabled: true, verified: true, search: 'OpenClaw aktiv', test: 'OK', product: 'Fra' },
    openclawSkills: [{ skillId: 'demo', enabled: true }],
    mode: 'standard',
    stopped: false,
  });
  const skillLane = lanes.find(l => l.id === 'openclaw_skill');
  assert.equal(skillLane.state, 'unverified');
  assert.match(skillLane.extraDetail, /ikke individuelt testet/i);

  // Approval distinction & stale tool filter
  assert.equal(C.approvalRequirement('propose_grocery_cart').required, true);
  assert.equal(C.approvalRequirement('propose_browser_read', 'review_required').label, 'Kræver URL-godkendelse');
  assert.equal(C.approvalRequirement('list_grocery_offers').required, false);
  const staleFiltered = C.filterTools(BASE_TOOLS, { filter: 'stale', nowMs: FROZEN_NOW });
  assert.deepEqual(staleFiltered.map(t => t.name), ['read_product_page']);
});

test('A13 v10.4 mounted DOM: legacy v10.3.1, live 5-min auto-expiry while open, no page-load probes, post-chat refresh, mode/403/late-reply/logout clear', async () => {
  const requests = [];
  let scenario = 'legacy_10_3_1';
  let deferredResolve = null;

  const ctx = await mountToolsView(async path => {
    requests.push(path);
    if (scenario === 'legacy_10_3_1') {
      return { version: 1, mode: 'standard', stopped: false, tools: BASE_TOOLS };
    }
    if (scenario === 'v10_4_mixed') {
      return { version: 1, mode: 'standard', stopped: false, tools: BASE_TOOLS, groceryOffers: CANONICAL_OFFERS };
    }
    if (scenario === 'private_local') {
      return {
        version: 1,
        mode: 'private_local',
        stopped: false,
        tools: BASE_TOOLS.map(t => ({ ...t, allowed: false, state: 'blocked', reason: 'private_local' })),
      };
    }
    if (scenario === 'denied') {
      const err = new Error('Forbidden');
      err.status = 403;
      throw err;
    }
    if (scenario === 'slow') {
      return new Promise(resolve => { deferredResolve = resolve; });
    }
    return { version: 1, mode: 'standard', stopped: false, tools: [] };
  });

  // Zero probes on mount or notifyToolActivity before owner loads tool status
  assert.equal(requests.length, 0);
  ctx.view.notifyToolActivity();
  assert.equal(requests.length, 0, 'notifyToolActivity must not probe if owner has not opened tool status');

  // 1) Legacy v10.3.1 without groceryOffers never shows any store as verified
  await ctx.view.refreshToolCapabilities();
  const offersBox = ctx.document.getElementById('tools-cap-grocery-offers');
  assert.equal(offersBox.classList.contains('hidden'), false);
  assert.match(offersBox.allText(), /v10\.3\.1/);
  assert.match(offersBox.allText(), /Ingen butikker er bekræftet/);

  // 2) v10.4 mixed offers at frozen clock 16:19:00Z + zero retry buttons + zero localStorage writes
  scenario = 'v10_4_mixed';
  ctx.view.notifyToolActivity();
  await new Promise(r => setImmediate(r));
  assert.equal(offersBox.findAll(n => n.tagName === 'BUTTON').length, 0, 'Store panel must never include store retry buttons');
  assert.equal(ctx.storageWrites.length, 0, 'Must never persist capability snapshots to browser storage');
  assert.match(offersBox.allText(), /Nemlig\.com/);
  assert.match(offersBox.allText(), /Seneste tilbudsopslag lykkedes/);
  assert.match(offersBox.allText(), /BilkaToGo/);
  assert.match(offersBox.allText(), /Ikke testet/);
  assert.match(offersBox.allText(), /REMA 1000/);
  assert.match(offersBox.allText(), /UV-cachen er skrivebeskyttet/);

  // 3) Advance clock by 4 minutes (16:19:00Z -> 16:23:00Z, >5 min past 16:17:47Z) WITHOUT refreshing: auto-expires!
  const beforeCalls = requests.length;
  ctx.advanceMs(4 * 60 * 1000);
  assert.equal(requests.length, beforeCalls, 'Auto-expiry must happen locally without extra server probes');
  const nemligCard = offersBox.findAll(n => n.dataset?.groceryStore === 'nemlig')[0];
  assert.equal(nemligCard.dataset.groceryState, 'stale');
  assert.match(nemligCard.allText(), /Forældet kontrol/);

  // 4) Out-of-order late response discarded when mode changes to private_local
  scenario = 'slow';
  const slowPromise = ctx.view.refreshToolCapabilities();
  ctx.document.getElementById('chat-private-toggle').setAttribute('aria-pressed', 'true');
  ctx.document.getElementById('chat-private-toggle').dispatchEvent({ type: 'click' });
  assert.equal(offersBox.classList.contains('hidden'), true, 'Mode change must immediately hide/clear store statuses');
  deferredResolve({ version: 1, mode: 'standard', stopped: false, tools: BASE_TOOLS, groceryOffers: CANONICAL_OFFERS });
  await slowPromise;
  assert.equal(offersBox.classList.contains('hidden'), true, 'Late response from previous mode must be discarded');
  assert.equal(offersBox.allText(), '');

  // 5) Restore standard mode, load offers, then 403 clears immediately
  ctx.document.getElementById('chat-private-toggle').setAttribute('aria-pressed', 'false');
  scenario = 'v10_4_mixed';
  await ctx.view.refreshToolCapabilities();
  assert.equal(offersBox.classList.contains('hidden'), false);
  scenario = 'denied';
  await ctx.view.refreshToolCapabilities();
  assert.equal(offersBox.classList.contains('hidden'), true, '403 must immediately clear groceryOffers');
  assert.match(ctx.document.getElementById('tools-cap-mode-note').allText(), /adgang nægtet/i);

  // 6) Logout clears everything cleanly
  scenario = 'v10_4_mixed';
  await ctx.view.refreshToolCapabilities();
  assert.equal(offersBox.classList.contains('hidden'), false);
  ctx.setToken('');
  ctx.view.clearPrivateState();
  assert.equal(offersBox.classList.contains('hidden'), true);
  assert.equal(offersBox.allText(), '');
});

test('A13 v10.4 persona.md reinforces per-store HandleMCP honesty and non-fabrication', async () => {
  const persona = await readFile(join(root, 'persona.md'), 'utf8');
  assert.match(persona, /list_grocery_offers/);
  assert.match(persona, /skrivebeskyttet UV-cache/i);
  assert.match(persona, /bekræfter aldrig andre butikker/i);
});

test('A13 combined · actual C31 store evidence renders and expires without another probe', async () => {
  const { GroceryMcpService } = await import('../grocery-mcp-connector.mjs');
  const { ownerToolAccess, withOfferStatus } = await import('../owner-tool-access.mjs');
  const service = new GroceryMcpService({ state: {}, now: () => new Date(FROZEN_NOW),
    callTool: async (_, { stores }) => {
      if (stores[0] === 'rema1000') throw Object.assign(Error('SECRET'), {code:'UV_CACHE_READ_ONLY'});
      return { [stores[0]]: [] };
    } });
  await service.offers({store:'nemlig'});
  await assert.rejects(service.offers({store:'rema1000'}));
  const inventory = ownerToolAccess([{name:'list_grocery_offers'}], {mode:'isolated_mail',stopped:false,handleMcp:true});
  const payload = withOfferStatus(inventory, service);
  let calls=0;
  const ctx=await mountToolsView(async () => { calls++; return payload; });
  await ctx.view.refreshToolCapabilities();
  const panel=ctx.document.getElementById('tools-cap-grocery-offers');
  const states=()=>panel.findAll(n=>n.dataset?.groceryStore).map(n=>n.dataset.groceryState);
  assert.deepEqual(states(),['connected','not_verified','cache_read_only']);
  assert.doesNotMatch(panel.allText(),/SECRET/);
  ctx.advanceMs(301000);
  assert.deepEqual(states(),['stale','not_verified','stale']);
  assert.equal(calls,1);
});
