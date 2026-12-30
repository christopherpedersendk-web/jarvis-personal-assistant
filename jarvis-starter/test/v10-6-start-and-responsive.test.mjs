import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');

const [apiSrc, navSrc, startSrc, swSrc] = await Promise.all([
  readFile(join(publicDir, 'api.js'), 'utf8'),
  readFile(join(publicDir, 'gui-navigation.js'), 'utf8'),
  readFile(join(publicDir, 'view-command.js'), 'utf8'),
  readFile(join(publicDir, 'sw.js'), 'utf8'),
]);

function makeElement(tag, id = '') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id,
    dataset: {},
    children: [],
    disabled: false,
    _text: '',
    get textContent() {
      if (this.children.length) return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(' ');
      return this._text;
    },
    set textContent(v) {
      this._text = String(v ?? '');
      this.children = [];
    },
    get className() {
      return [...classes].join(' ');
    },
    set className(v) {
      classes.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
    },
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: c => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    addEventListener: (k, fn) => {
      if (!listeners.has(k)) listeners.set(k, []);
      listeners.get(k).push(fn);
    },
    click() {
      for (const fn of listeners.get('click') || []) fn({ preventDefault() {}, currentTarget: node });
    },
    append(...items) {
      for (const item of items) {
        if (item != null && item !== false) this.children.push(item);
      }
    },
    replaceChildren(...items) {
      this.children = [];
      this._text = '';
      this.append(...items);
    },
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) {
        if (c && typeof c === 'object' && typeof c.findAll === 'function') c.findAll(pred, out);
      }
      return out;
    },
  };
  return node;
}

function mountStartHarness({ fetchImpl, token = 'cookie-session:1', active = true } = {}) {
  const ids = [
    'start-date-heading', 'start-freshness-meta', 'start-refresh-btn', 'start-stop-banner',
    'start-focus-more-btn', 'start-sources-strip', 'start-focus-list', 'start-suggestion-chips',
    'start-approvals-pill', 'start-approvals-body', 'start-dayplan-link',
    'nav-decisions-badge', 'mobile-decisions-badge',
  ];
  const nodes = new Map(ids.map(id => [id, makeElement('div', id)]));
  const docListeners = new Map();
  const storageWrites = [];

  const fakeStorage = {
    getItem: () => '',
    setItem: (k, v) => storageWrites.push([k, v]),
    removeItem: () => {},
  };

  const sandbox = {
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    Date,
    Intl,
    fetch: fetchImpl,
    localStorage: fakeStorage,
    sessionStorage: fakeStorage,
    window: { location: { origin: 'https://synthetic.invalid', href: 'https://synthetic.invalid/?view=start' } },
    document: {
      visibilityState: 'visible',
      getElementById: id => nodes.get(id) || null,
      createElement: tag => makeElement(tag),
      createTextNode: text => String(text),
      addEventListener: (k, fn) => {
        if (!docListeners.has(k)) docListeners.set(k, []);
        docListeners.get(k).push(fn);
      },
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiSrc, sandbox);
  vm.runInNewContext(navSrc, sandbox);
  vm.runInNewContext(startSrc, sandbox);
  sandbox.JarvisApi.setToken(token);

  const navigated = [];
  const prefilled = [];
  const view = sandbox.JarvisStartView.mount({
    navigate: (v, opts) => navigated.push([v, opts]),
    onPrefillPrompt: text => prefilled.push(text),
    isActive: () => active,
  });

  return { view, nodes, navigated, prefilled, storageWrites, sandbox };
}

test('v10.6 A11: Start view coalesces concurrent GET /api/assistant/start, renders up to 5 grounded cards (3 default), validates hrefs, and never persists private data', async () => {
  const futureIso = new Date(Date.now() + 20 * 60_000).toISOString();
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  const nowIso = new Date().toISOString();
  const fetches = [];

  const payload = {
    version: 1,
    day: '2026-12-30',
    generatedAt: nowIso,
    assistant: { state: 'not_stopped' },
    focus: {
      state: 'ready',
      cards: [
        { source: 'Opgave', title: 'Prioritet 1', reason: 'Frist i dag.', priority: 'important', confidence: 'recorded', observedAt: nowIso, expiresAt: futureIso, href: '?view=home' },
        { source: 'Madplan', title: 'Prioritet 2', reason: 'Aftensmad kl. 18.', priority: 'relevant', confidence: 'planned', observedAt: nowIso, expiresAt: futureIso, href: '?view=food&tab=meals' },
        { source: 'Vejr', title: 'Prioritet 3', reason: 'Regn kl. 15.', priority: 'information', confidence: 'observed', observedAt: nowIso, expiresAt: futureIso, href: 'https://evil.example/phish' },
        { source: 'Kalender', title: 'Prioritet 4', reason: 'Møde i morgen.', priority: 'information', confidence: 'recorded', observedAt: nowIso, expiresAt: futureIso, href: '?view=home' },
        { source: 'Bus', title: 'Udløbet kort', reason: 'Skal filtreres fra.', priority: 'relevant', confidence: 'predicted', observedAt: pastIso, expiresAt: pastIso, href: '?view=home' },
      ],
      sources: { calendar: 'ready', weather: 'unknown', transit: 'stale' },
      href: '?view=home-network',
    },
    approvals: { state: 'ready', pending: 2, href: '?view=home&attention=1' },
  };

  let resolveFetch;
  const fetchImpl = (url, opts) => {
    fetches.push({ url, opts });
    return new Promise(resolve => {
      resolveFetch = () => resolve({
        ok: true,
        status: 200,
        json: async () => payload,
      });
    });
  };

  const { view, nodes, prefilled, storageWrites } = mountStartHarness({ fetchImpl });

  // Fire 3 concurrent refreshes — must coalesce to 1 single GET with no-store
  const p1 = view.refresh();
  const p2 = view.refresh();
  const p3 = view.refresh();
  assert.equal(fetches.length, 1, 'concurrent Start refreshes must coalesce to a single GET');
  assert.equal(fetches[0].url, '/api/assistant/start');
  assert.equal(fetches[0].opts.cache, 'no-store');
  assert.equal(fetches[0].opts.credentials, 'same-origin');

  resolveFetch();
  await Promise.all([p1, p2, p3]);

  // Stop banner hidden when not_stopped
  assert.equal(nodes.get('start-stop-banner').classList.contains('hidden'), true);

  // Expired card dropped (4 active), first 3 shown initially, toggle expands to 4
  const initialArticles = nodes.get('start-focus-list').findAll(n => n.tagName === 'ARTICLE');
  assert.equal(initialArticles.length, 3, 'default renders first 3 priorities');
  assert.equal(nodes.get('start-focus-more-btn').classList.contains('hidden'), false);
  nodes.get('start-focus-more-btn').click();
  const expandedArticles = nodes.get('start-focus-list').findAll(n => n.tagName === 'ARTICLE');
  assert.equal(expandedArticles.length, 4, 'expanding reveals all active non-expired cards (max 5)');
  assert.doesNotMatch(nodes.get('start-focus-list').textContent, /Udløbet kort/);

  // Malicious external href sanitized to internal ?view=home; zero provider action buttons on cards
  const links = nodes.get('start-focus-list').findAll(n => n.tagName === 'A');
  assert.equal(links.length, 4);
  for (const a of links) {
    assert.match(a.getAttribute('href'), /^\?view=/, 'only safe internal ?view= links allowed');
  }
  assert.equal(nodes.get('start-focus-list').findAll(n => n.tagName === 'BUTTON').length, 0, 'no provider action buttons on summary cards');

  // Approvals badge updated to 2
  assert.equal(nodes.get('start-approvals-pill').textContent, '2 afventer');
  assert.equal(nodes.get('nav-decisions-badge').textContent, '2');
  assert.equal(nodes.get('mobile-decisions-badge').textContent, '2');

  // Suggestion chips prefill without auto-sending
  const chips = nodes.get('start-suggestion-chips').findAll(n => n.tagName === 'BUTTON');
  assert.ok(chips.length >= 3);
  chips[0].click();
  assert.equal(prefilled.length, 1);
  assert.equal(fetches.length, 1, 'clicking suggestion chip must never auto-send');

  // Private Start response is never persisted to browser storage or SW cache
  const startWrites = storageWrites.filter(([k]) => k !== 'jarvisAccessToken');
  assert.equal(startWrites.length, 0, 'Start payload must never be written to localStorage/sessionStorage');
  assert.match(swSrc, /url\.pathname\.startsWith\('\/api\/'\)/, 'Service worker must never cache /api/assistant/start');

  view.clearState();
});

test('v10.6 A11: Start view distinguishes unknown approval count from zero, shows global stop banner, and aborts/clears stale fetches on logout', async () => {
  let aborted = false;
  let resolveSlow;
  let callNum = 0;

  const fetchImpl = (_url, opts) => {
    callNum += 1;
    opts.signal?.addEventListener('abort', () => { aborted = true; });
    if (callNum === 1) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          version: 1,
          day: '2026-12-30',
          generatedAt: new Date().toISOString(),
          assistant: { state: 'stopped' },
          focus: { state: 'unavailable', cards: [], sources: { calendar: 'unavailable', weather: 'unknown', transit: 'unknown' }, href: '?view=home-network' },
          approvals: { state: 'unavailable', pending: null, href: '?view=home&attention=1' },
        }),
      });
    }
    return new Promise(resolve => {
      resolveSlow = () => resolve({
        ok: true,
        status: 200,
        json: async () => ({
          version: 1,
          day: '2026-12-30',
          generatedAt: new Date().toISOString(),
          assistant: { state: 'not_stopped' },
          focus: {
            state: 'ready',
            cards: [{ source: 'Opgave', title: 'SENSITIVE LATE DATA', reason: 'Must not appear after logout', priority: 'important', confidence: 'recorded', observedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), href: '?view=home' }],
            sources: { calendar: 'ready', weather: 'unknown', transit: 'unknown' },
            href: '?view=home-network',
          },
          approvals: { state: 'ready', pending: 5, href: '?view=home&attention=1' },
        }),
      });
    });
  };

  const { view, nodes } = mountStartHarness({ fetchImpl });
  await view.refresh();

  // Global stop banner visible and marked critical
  assert.equal(nodes.get('start-stop-banner').classList.contains('hidden'), false);
  assert.equal(nodes.get('start-stop-banner').classList.contains('start-stop-critical'), true);

  // Unknown approval count is NEVER shown as 0
  assert.equal(nodes.get('start-approvals-pill').textContent, 'Ukendt antal');
  assert.match(nodes.get('start-approvals-body').textContent, /Ukendt betyder ikke nul/);
  assert.equal(nodes.get('nav-decisions-badge').classList.contains('hidden'), true);

  // Slow second refresh aborted and cleared on logout; late resolution cannot repopulate DOM
  const slowPromise = view.refresh();
  view.clearState();
  assert.equal(aborted, true, 'clearState/logout must abort in-flight Start fetch');
  resolveSlow();
  await slowPromise;
  assert.doesNotMatch(nodes.get('start-focus-list').textContent, /SENSITIVE LATE DATA/);
  assert.equal(nodes.get('start-stop-banner').classList.contains('hidden'), true);
});
