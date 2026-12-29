import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');

// Exact canonical fixture from docs/v10.3/example.json at 22d014b8 (frozen clock 2026-12-29T06:00:00Z).
const EXAMPLE_BRIEFING = Object.freeze({
  version: 1,
  mode: 'private_preview',
  dataMode: 'offline_replay',
  generatedAt: '2026-12-29T06:00:00Z',
  watchlistRevision: 4,
  incidents: {
    coverage: {
      fresh: 1,
      delayed: 0,
      unavailable: 1,
      unconfigured: 0,
      issues: [
        {
          name: 'Eksempelstatus',
          state: 'unavailable',
          lastAttemptAt: '2026-12-29T05:55:00Z',
          lastSuccessAt: '2026-12-28T15:00:00Z',
        },
      ],
    },
    items: [
      {
        id: 'fixture-incident',
        type: 'degradation',
        state: 'investigating',
        change: 'updated',
        title: 'Forsinket behandling af betalinger i EU',
        occurredAt: '2026-12-29T04:40:00Z',
        verifiedAt: '2026-12-29T05:50:00Z',
        matches: [
          {
            id: 'fixture-client',
            name: 'Fiktiv Nord A/S',
            match: 'possible',
            reason: 'Betalingstjenesten er registreret. Kundens region er ukendt.',
          },
        ],
        followUp: 'Afklar regionen, og bed om køstatus og afstemning for den berørte periode.',
        sources: [
          {
            label: 'Fiktiv Betaling · driftsstatus',
            url: 'https://example.org/status/42',
            publishedAt: '2026-12-29T04:50:00Z',
          },
        ],
      },
    ],
  },
  nordic: {
    coverage: {
      fresh: 1,
      delayed: 0,
      unavailable: 0,
      unconfigured: 0,
      issues: [],
    },
    items: [
      {
        id: 'fixture-consultation',
        jurisdiction: 'SE',
        stage: 'consultation',
        title: 'Høring om dokumentation ved brug af serviceleverandører',
        relevance: 'Overvej, om udkastet berører planlægningen af næste års revision.',
        deadline: '2027-02-01',
        effectiveDate: null,
        sources: [
          {
            label: 'Fiktivt tilsyn',
            url: 'https://example.org/consultation/7',
            publishedAt: '2026-12-28T10:00:00Z',
          },
        ],
      },
    ],
  },
});

function cloneFixture(overrides = {}) {
  return { ...structuredClone(EXAMPLE_BRIEFING), ...overrides };
}

function createMiniDom() {
  const byIdMap = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const observers = [];

  class FakeEl {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.dataset = {};
      this.attrs = new Map();
      this.children = [];
      this.listeners = new Map();
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.add(c));
          this.className = [...set].join(' ');
          notifyObservers(this);
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.delete(c));
          this.className = [...set].join(' ');
          notifyObservers(this);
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
      const list = this.listeners.get(event.type) || [];
      for (const fn of list) fn(event);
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
    get childElementCount() { return this.children.filter(c => c instanceof FakeEl).length; }
    focus() {}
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

  function notifyObservers(target) {
    for (const obs of observers) {
      if (obs.target === target) obs.cb([{ target }]);
    }
  }

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; }
    observe(target) { this.target = target; observers.push(this); }
    disconnect() { this.target = null; }
  }

  const document = {
    createElement: tag => new FakeEl(tag),
    createTextNode: text => ({ textContent: String(text) }),
    getElementById: id => byIdMap.get(id) || null,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent: event => {
      for (const fn of docListeners.get(event.type) || []) fn(event);
    },
  };

  const windowObj = {
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent: event => {
      for (const fn of winListeners.get(event.type) || []) fn(event);
    },
  };

  function register(id, tag = 'div', attrs = {}) {
    const node = new FakeEl(tag);
    node.id = id;
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    byIdMap.set(id, node);
    return node;
  }

  return { document, windowObj, register, FakeEl, FakeMutationObserver };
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

async function mountAgentsForBriefing(apiHandler, { initialToken = 'owner-token-A' } = {}) {
  const agentsJs = await readFile(join(publicDir, 'view-agents.js'), 'utf8');
  const { document, windowObj, register, FakeMutationObserver } = createMiniDom();
  const el = makeEl(document);
  const pill = (level, label) => {
    const normalized = ['green', 'yellow', 'red', 'neutral'].includes(level) ? level : 'neutral';
    return el('span', { className: `pill pill-${normalized}`, text: label || normalized });
  };

  const ids = [
    'view-agents',
    'watchlist-card', 'watchlist-panel', 'watchlist-toggle-panel', 'watchlist-status-note',
    'watchlist-count-pill', 'watchlist-list', 'watchlist-preview-box', 'watchlist-form',
    'watchlist-form-toggle', 'watchlist-edit-id', 'watchlist-name', 'watchlist-aliases',
    'watchlist-active', 'watchlist-submit', 'watchlist-clients-wrap', 'watchlist-clients-group',
    'watchlist-search', 'watchlist-search-clear', 'logout-settings',
    'prof-briefing-toggle', 'prof-briefing-panel', 'heading-prof-briefing', 'prof-briefing-datamode',
    'prof-briefing-meta', 'prof-briefing-refresh', 'prof-briefing-close', 'prof-briefing-status',
    'prof-briefing-incidents', 'prof-incidents-pill', 'prof-incidents-coverage', 'prof-incidents-list',
    'prof-briefing-nordic', 'prof-nordic-pill', 'prof-nordic-coverage', 'prof-nordic-list',
  ];
  for (const id of ids) {
    register(id, id.endsWith('toggle') || id.endsWith('refresh') || id.endsWith('close') ? 'button' : 'div');
  }
  document.getElementById('prof-briefing-panel').classList.add('hidden');
  document.getElementById('watchlist-panel').classList.add('hidden');

  let currentToken = initialToken;
  const toasts = [];
  const storageWrites = [];
  const fakeStorage = {
    setItem: (...args) => storageWrites.push(args),
    getItem: () => null,
    removeItem: () => {},
  };
  const sandbox = {
    URL, Intl, Date, console, Promise, Set, Map,
    document,
    window: windowObj,
    MutationObserver: FakeMutationObserver,
    localStorage: fakeStorage,
    sessionStorage: fakeStorage,
    JarvisApi: {
      api: apiHandler,
      toast: msg => toasts.push(msg),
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
    windowObj,
    toasts,
    storageWrites,
    Briefing: sandbox.JarvisProfessionalBriefing,
    setToken: next => { currentToken = next; },
  };
}

test('A12-W pure contract parser: validates v1 payload, Europe/Copenhagen instants, unchanged YYYY-MM-DD dates, HTTPS URLs, and anti-false-all-clear coverage', async () => {
  const agentsJs = await readFile(join(publicDir, 'view-agents.js'), 'utf8');
  const sandbox = { URL, Intl, Date, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(agentsJs, sandbox);

  const B = sandbox.JarvisProfessionalBriefing;
  assert.ok(B, 'JarvisProfessionalBriefing must be exported');

  // Exact canonical example.json payload
  const parsed = B.parsePayload(EXAMPLE_BRIEFING);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.dataMode, 'offline_replay');
  assert.equal(parsed.dataModeLabel, 'Testdata · ingen liveovervågning');
  assert.equal(parsed.watchlistRevision, 4);
  // Missing or unknown dataMode never implies live monitoring
  assert.equal(B.parsePayload(cloneFixture({ dataMode: 'unconfigured' })).dataModeLabel, 'Ikke konfigureret · ingen liveovervågning');
  assert.equal(B.parsePayload(cloneFixture({ dataMode: undefined })).dataModeLabel, 'Ingen liveovervågning dokumenteret');
  assert.equal(B.parsePayload(cloneFixture({ dataMode: 'future_mode' })).dataModeLabel, 'Ingen liveovervågning dokumenteret');
  // Europe/Copenhagen winter (+01:00): 06:00Z -> 07:00
  assert.match(parsed.generatedText, /07[.:]00/);
  assert.equal(parsed.incidents.coverage.status, 'partial');
  assert.equal(parsed.incidents.coverage.canAllClear, false);
  assert.equal(parsed.incidents.coverage.issues[0].name, 'Eksempelstatus');
  assert.match(parsed.incidents.coverage.issues[0].lastSuccessText, /16[.:]00/);
  assert.equal(parsed.incidents.items[0].matches[0].matchLabel, 'Mulig relevans');
  assert.equal(parsed.incidents.items[0].hasPossibleMatch, true);
  assert.equal(parsed.nordic.coverage.canAllClear, true);
  assert.equal(parsed.nordic.items[0].jurisdictionLabel, 'Sverige (SE)');
  assert.equal(parsed.nordic.items[0].stageLabel, 'Høring (ikke bindende krav)');
  assert.equal(parsed.nordic.items[0].deadline, '2027-02-01');
  assert.equal(parsed.nordic.items[0].effectiveDate, null);
  assert.equal(parsed.nordic.items[0].effectiveDateText, 'Ikke fastsat');

  // Fresh empty -> only case allowed to say "Ingen nye verificerede hændelser i kontrollerede kilder."
  const freshEmpty = B.sanitizeCoverage({ fresh: 2, delayed: 0, unavailable: 0, unconfigured: 0, issues: [] });
  assert.equal(freshEmpty.canAllClear, true);
  assert.equal(B.emptyMessage(freshEmpty, 'incidents'), 'Ingen nye verificerede hændelser i kontrollerede kilder.');

  // Zero coverage / unconfigured -> never false all-clear
  const zeroCov = B.sanitizeCoverage({ fresh: 0, delayed: 0, unavailable: 0, unconfigured: 0, issues: [] });
  assert.equal(zeroCov.canAllClear, false);
  assert.equal(zeroCov.status, 'unconfigured');
  assert.match(B.emptyMessage(zeroCov, 'incidents'), /Ingen frikendelse/);

  const unconfOnly = B.sanitizeCoverage({ fresh: 0, delayed: 0, unavailable: 0, unconfigured: 3, issues: [] });
  assert.equal(unconfOnly.canAllClear, false);
  assert.equal(unconfOnly.status, 'unconfigured');

  // Partial coverage with 0 items -> never false all-clear
  const partialZeroItems = B.sanitizeCoverage({ fresh: 1, delayed: 1, unavailable: 0, unconfigured: 0, issues: [] });
  assert.equal(partialZeroItems.canAllClear, false);
  assert.match(B.emptyMessage(partialZeroItems, 'incidents'), /ufuldstændig.*ingen fuld frikendelse/i);

  // Strict URL validation: allow only public HTTPS without credentials or private hosts
  assert.equal(B.validateHttpsUrl('https://example.org/status/42'), 'https://example.org/status/42');
  for (const bad of [
    'http://example.org/status',
    'javascript:alert(1)',
    'data:text/html,<b>x</b>',
    'https://127.0.0.1/internal',
    'https://localhost/admin',
    'https://192.168.1.10/status',
    'https://10.0.0.1/status',
    'https://user:pass@example.org/status',
  ]) {
    assert.equal(B.validateHttpsUrl(bad), null, `Must reject unsafe URL: ${bad}`);
  }

  // Date-only validation rejects impossible calendar dates and timestamps
  assert.equal(B.validateDateOnly('2027-02-01'), '2027-02-01');
  assert.equal(B.validateDateOnly(null), null);
  assert.equal(B.validateDateOnly('2027-02-30'), undefined);
  assert.equal(B.validateDateOnly('2027-02-01T00:00:00Z'), undefined);

  // Version mismatch, stale revision, invalid timestamps rejected fail-closed
  assert.equal(B.parsePayload(cloneFixture({ version: 2 })).ok, false);
  assert.equal(B.parsePayload(cloneFixture({ generatedAt: 'not-a-date' })).ok, false);
  const stale = B.parsePayload(cloneFixture({ watchlistRevision: 3 }), { minWatchlistRevision: 4 });
  assert.equal(stale.ok, false);
  assert.equal(stale.staleRevision, true);

  // Unknown enum values degrade safely to neutral Danish labels without throwing
  const unknownEnums = cloneFixture();
  unknownEnums.incidents.items[0].type = 'future_type';
  unknownEnums.incidents.items[0].state = 'future_state';
  unknownEnums.incidents.items[0].change = 'future_change';
  unknownEnums.nordic.items[0].jurisdiction = 'ZZ';
  unknownEnums.nordic.items[0].stage = 'future_stage';
  const parsedUnknown = B.parsePayload(unknownEnums);
  assert.equal(parsedUnknown.ok, true);
  assert.equal(parsedUnknown.incidents.items[0].typeLabel, 'Ukendt hændelsestype');
  assert.equal(parsedUnknown.nordic.items[0].jurisdictionLabel, 'Ukendt jurisdiktion');
});

test('A12-W intentional load, independent sections, disclosures, unsafe URL blocking, advisory vs breach, and zero browser storage', async () => {
  const requests = [];
  let responsePayload = cloneFixture();
  const ctx = await mountAgentsForBriefing(async url => {
    requests.push(url);
    if (url === '/api/assistant/professional-briefing') return responsePayload;
    return {};
  });

  // Never loads automatically on mount or refresh()!
  assert.equal(requests.filter(u => u.includes('professional-briefing')).length, 0);
  await ctx.view.refresh();
  assert.equal(requests.filter(u => u.includes('professional-briefing')).length, 0, 'refresh() must never preload private briefing');

  // Intentional open via #prof-briefing-toggle
  ctx.document.getElementById('prof-briefing-toggle').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));

  assert.deepEqual(
    requests.filter(u => u.includes('professional-briefing')),
    ['/api/assistant/professional-briefing'],
    'Must request exact endpoint with zero query parameters or client IDs',
  );
  assert.equal(ctx.storageWrites.length, 0, 'Must never write private briefing data to browser storage');

  const panel = ctx.document.getElementById('prof-briefing-panel');
  assert.equal(panel.classList.contains('hidden'), false);
  assert.equal(ctx.document.getElementById('prof-briefing-toggle').getAttribute('aria-expanded'), 'true');

  // Both sections render independently with coverage & lastSuccessAt
  const incCovText = ctx.document.getElementById('prof-incidents-coverage').allText();
  assert.match(incCovText, /Eksempelstatus/);
  assert.match(incCovText, /Sidste succes:/);
  const incText = ctx.document.getElementById('prof-incidents-list').allText();
  assert.match(incText, /Forsinket behandling af betalinger i EU/);
  assert.match(incText, /Fiktiv Nord A\/S/);
  assert.match(incText, /Mulig relevans/);
  assert.match(incText, /Kundepåvirkning ikke bekræftet/);

  // Nordic section contains NO client names and preserves unchanged deadline + null effectiveDate
  const norText = ctx.document.getElementById('prof-nordic-list').allText();
  assert.match(norText, /Høring om dokumentation ved brug af serviceleverandører/);
  assert.match(norText, /2027-02-01/);
  assert.match(norText, /Ikke fastsat/);
  assert.doesNotMatch(norText, /Fiktiv Nord A\/S/, 'Nordic section must never contain client names');

  // Disclosure buttons: Hvorfor relevant?, Vis kilder, Forslag til opfølgning (read-only, zero write buttons)
  const incList = ctx.document.getElementById('prof-incidents-list');
  const whyBtn = incList.findAll(n => n.tagName === 'BUTTON' && n.textContent === 'Hvorfor relevant?')[0];
  assert.ok(whyBtn);
  assert.equal(whyBtn.getAttribute('aria-expanded'), 'false');
  whyBtn.dispatchEvent({ type: 'click' });
  assert.match(incList.allText(), /Betalingstjenesten er registreret\. Kundens region er ukendt\./);

  const srcBtn = incList.findAll(n => n.tagName === 'BUTTON' && n.textContent.startsWith('Vis kilder'))[0];
  srcBtn.dispatchEvent({ type: 'click' });
  const links = incList.findAll(n => n.tagName === 'A');
  assert.equal(links.length, 1);
  assert.equal(links[0].getAttribute('href'), 'https://example.org/status/42');
  assert.equal(links[0].getAttribute('target'), '_blank');
  assert.equal(links[0].getAttribute('rel'), 'noopener noreferrer');

  const fuBtn = incList.findAll(n => n.tagName === 'BUTTON' && n.textContent === 'Forslag til opfølgning')[0];
  fuBtn.dispatchEvent({ type: 'click' });
  assert.match(incList.allText(), /Afklar regionen, og bed om køstatus/);
  assert.match(incList.allText(), /Kun forslag — ingen automatisk besked/);

  // Replay variant: malicious title, unsafe URL, vulnerability advisory (not breach), withdrawn/resolved states
  responsePayload = cloneFixture({
    watchlistRevision: 5,
    incidents: {
      coverage: { fresh: 2, delayed: 0, unavailable: 0, unconfigured: 0, issues: [] },
      items: [
        {
          id: 'adv-1',
          type: 'advisory',
          state: 'corrected',
          change: 'corrected',
          title: '<img src=x onerror=alert(1)> Sikkerhedsadvarsel for leverandør',
          occurredAt: null,
          verifiedAt: '2026-12-29T05:55:00Z',
          matches: [{ id: 'c2', name: 'Klient Beta', match: 'matched', reason: 'Registreret software.' }],
          sources: [
            { label: 'Usikkert link', url: 'javascript:alert(1)', publishedAt: '2026-12-29T05:00:00Z' },
            { label: 'Privat link', url: 'https://127.0.0.1/secret', publishedAt: '2026-12-29T05:00:00Z' },
          ],
        },
        {
          id: 'wd-1',
          type: 'outage',
          state: 'withdrawn',
          change: 'withdrawn',
          title: 'Tilbagekaldt driftsmelding',
          occurredAt: '2026-12-29T03:00:00Z',
          verifiedAt: '2026-12-29T05:40:00Z',
          matches: [],
          sources: [{ label: 'Statusside', url: 'https://example.org/wd', publishedAt: '2026-12-29T05:35:00Z' }],
        },
      ],
    },
  });
  ctx.document.getElementById('prof-briefing-refresh').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));

  const updatedText = incList.allText();
  assert.match(updatedText, /<img src=x onerror=alert\(1\)>/);
  assert.match(updatedText, /Sikkerhedsadvarsel — ikke et bekræftet databrud/);
  assert.match(updatedText, /Tilbagekaldt/);
  const advSrcBtn = incList.findAll(n => n.tagName === 'BUTTON' && n.textContent.startsWith('Vis kilder'))[0];
  advSrcBtn.dispatchEvent({ type: 'click' });
  assert.equal(incList.findAll(n => n.tagName === 'A').length, 0, 'Unsafe javascript:/private URLs must never become anchor links');
  assert.match(incList.allText(), /kildelink blokeret/);
});

test('A12-W privacy & stale protection: 403/404/503 clear stale rows, watchlist edit invalidates old revision, late response dropped, close/tab/view-leave/logout wipe DOM', async () => {
  let mode = 'ok';
  let deferredResolve = null;
  const ctx = await mountAgentsForBriefing(async (url, opts) => {
    if (url === '/api/assistant/watchlist' && opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      if (!body.confirm) return { preview: true, revision: 4, items: [] };
      return { revision: 5, items: [] };
    }
    if (url === '/api/assistant/professional-briefing') {
      if (mode === 'ok') return cloneFixture({ watchlistRevision: 4 });
      if (mode === 'stale') return cloneFixture({ watchlistRevision: 4 });
      if (mode === '403') { const e = new Error('Forbidden'); e.status = 403; throw e; }
      if (mode === '404') { const e = new Error('Not found'); e.status = 404; throw e; }
      if (mode === '503') { const e = new Error('Unavailable'); e.status = 503; throw e; }
      if (mode === 'slow') return new Promise(resolve => { deferredResolve = resolve; });
    }
    return {};
  });

  // Load rev 4
  ctx.document.getElementById('prof-briefing-toggle').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.match(ctx.document.getElementById('prof-incidents-list').allText(), /Fiktiv Nord A\/S/);

  // 403 clears stale private DOM immediately
  mode = '403';
  ctx.document.getElementById('prof-briefing-refresh').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.doesNotMatch(ctx.document.getElementById('prof-incidents-list').allText(), /Fiktiv Nord A\/S/);
  assert.match(ctx.document.getElementById('prof-briefing-status').allText(), /Adgang nægtet/);

  // 404 and 503 never show false all-clear
  mode = '404';
  ctx.document.getElementById('prof-briefing-refresh').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.match(ctx.document.getElementById('prof-briefing-status').allText(), /404.*Ingen frikendelse/);

  mode = '503';
  ctx.document.getElementById('prof-briefing-refresh').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.match(ctx.document.getElementById('prof-briefing-status').allText(), /503.*Ingen frikendelse/);

  // Reload rev 4, then simulate slow request + close before response arrives -> late response must be ignored!
  mode = 'ok';
  ctx.document.getElementById('prof-briefing-refresh').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.match(ctx.document.getElementById('prof-incidents-list').allText(), /Fiktiv Nord A\/S/);

  mode = 'slow';
  ctx.document.getElementById('prof-briefing-refresh').dispatchEvent({ type: 'click' });
  ctx.document.getElementById('prof-briefing-close').dispatchEvent({ type: 'click' });
  assert.equal(ctx.document.getElementById('prof-briefing-panel').classList.contains('hidden'), true);
  deferredResolve(cloneFixture({ watchlistRevision: 6 }));
  await new Promise(r => setImmediate(r));
  assert.equal(ctx.document.getElementById('prof-incidents-list').allText(), '', 'Late response after close must not re-populate DOM');

  // Reopen, then switching Agents sub-tab away from overview wipes DOM
  mode = 'ok';
  ctx.document.getElementById('prof-briefing-toggle').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.match(ctx.document.getElementById('prof-incidents-list').allText(), /Fiktiv Nord A\/S/);
  ctx.view.setTab('kiosk');
  assert.equal(ctx.document.getElementById('prof-incidents-list').allText(), '', 'Switching to kiosk tab must clear private briefing DOM');

  // Reopen on overview, then hiding #view-agents wipes DOM via MutationObserver
  ctx.view.setTab('overview');
  ctx.document.getElementById('prof-briefing-toggle').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.match(ctx.document.getElementById('prof-incidents-list').allText(), /Fiktiv Nord A\/S/);
  ctx.document.getElementById('view-agents').classList.add('hidden');
  assert.equal(ctx.document.getElementById('prof-incidents-list').allText(), '', 'Navigating away from #view-agents must clear briefing DOM');
  ctx.document.getElementById('view-agents').classList.remove('hidden');

  // Reopen on rev 4, then confirm a watchlist edit (rev 4 -> rev 5) while briefing returns stale rev 4 -> must reject stale revision!
  mode = 'stale';
  ctx.document.getElementById('prof-briefing-toggle').dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  assert.match(ctx.document.getElementById('prof-incidents-list').allText(), /Fiktiv Nord A\/S/);

  ctx.document.getElementById('watchlist-name').value = 'Ny Leverandør';
  ctx.document.getElementById('watchlist-form').dispatchEvent({ type: 'submit', preventDefault() {} });
  await new Promise(r => setImmediate(r));
  const confirmBtn = ctx.document.getElementById('watchlist-preview-box').findAll(
    n => n.tagName === 'BUTTON' && n.textContent === 'Bekræft og gem',
  )[0];
  assert.ok(confirmBtn, 'Watchlist preview confirm button must render');
  confirmBtn.dispatchEvent({ type: 'click' });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert.doesNotMatch(ctx.document.getElementById('prof-incidents-list').allText(), /Fiktiv Nord A\/S/, 'Stale rev 4 briefing must be rejected after rev 5 watchlist edit');
  assert.match(ctx.document.getElementById('prof-briefing-status').allText(), /forældet briefing-revision/i);

  // Logout wipes everything cleanly
  ctx.setToken('');
  ctx.view.clearPrivateState();
  assert.equal(ctx.document.getElementById('prof-briefing-panel').classList.contains('hidden'), true);
  assert.equal(ctx.document.getElementById('prof-incidents-list').allText(), '');
  assert.equal(ctx.document.getElementById('prof-nordic-list').allText(), '');
});

test('A12-W static isolation: kiosk, shared home, and food modules never reference /api/assistant/professional-briefing or fixture names', async () => {
  for (const file of ['view-command.js', 'view-food.js', 'view-home.js', 'app.js', 'kiosk.js']) {
    let src = '';
    try {
      src = await readFile(join(publicDir, file), 'utf8');
    } catch {
      continue;
    }
    assert.doesNotMatch(src, /professional-briefing/, `${file} must never call or reference professional-briefing`);
    assert.doesNotMatch(src, /Fiktiv Nord/, `${file} must never embed fixture data`);
  }
  const agentsSrc = await readFile(join(publicDir, 'view-agents.js'), 'utf8');
  assert.doesNotMatch(agentsSrc, /Fiktiv Nord|Eksempelstatus/, 'Production view-agents.js must never embed fixture data');
});
