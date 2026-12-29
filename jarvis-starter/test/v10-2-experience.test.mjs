import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');

function createMiniDom() {
  const byIdMap = new Map();
  const docListeners = new Map();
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
      this.open = false;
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
    findButtons(label) {
      const out = [];
      const walk = node => {
        if (node instanceof FakeEl) {
          if (node.tagName === 'BUTTON' && node.textContent === label) out.push(node);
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
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent: event => {
      for (const fn of docListeners.get(event.type) || []) fn(event);
    },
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

test('A12 Pulse pure helpers: maps PR #176 kinds (rain/snow/laundry/game/newYear/price) + 7 domains, expiry, stale observation, secret stripping', async () => {
  const commandJs = await readFile(join(publicDir, 'view-command.js'), 'utf8');
  const sandbox = { URL, Intl, Date, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(commandJs, sandbox);

  const P = sandbox.JarvisPulse;
  assert.ok(P, 'JarvisPulse must be exported');

  for (const [input, expectedKey] of [
    ['rain', 'weather'],
    ['snow', 'weather'],
    ['kids_clothing', 'kids_clothing'],
    ['laundry', 'laundry'],
    ['game', 'dnd'],
    ['appointment', 'appointment'],
    ['newYear', 'shopping'],
    ['price', 'discount'],
  ]) {
    assert.equal(P.normalizeTopic(input).key, expectedKey);
  }

  const nowMs = Date.parse('2026-12-29T07:00:00Z');
  const fresh = P.sanitizeSuggestion({
    id: 'pulse:rain-2026-12-29',
    kind: 'rain',
    title: 'Husk regntøj til børnene',
    priority: 'high',
    reason: 'Regn omkring kl. 15:00 på en skoledag.',
    source: 'DMI via Open-Meteo · skolevalg',
    observedAt: '2026-12-29T06:45:00Z',
    expiresAt: '2026-12-29T07:45:00Z',
  }, nowMs);
  assert.equal(fresh.topic, 'weather');
  assert.equal(fresh.expired, false);
  assert.equal(fresh.stale, false);

  const staleAndExpired = P.sanitizeSuggestion({
    id: 'pulse:old-price',
    kind: 'price',
    title: 'En overvåget vare har nået målprisen',
    priority: 'normal',
    reason: 'api_key=sk-supersecret1234567890',
    source: 'Proshop · enhedspris uden fragt',
    observedAt: '2026-12-25T08:00:00Z',
    expiresAt: '2026-12-28T20:00:00Z',
  }, nowMs);
  assert.equal(staleAndExpired.expired, true);
  assert.equal(staleAndExpired.stale, true);
  assert.match(staleAndExpired.observedText, /forældet grundlag/);
  assert.doesNotMatch(staleAndExpired.whyNow, /sk-supersecret/);

  assert.match(P.presentMode(null, { unavailable: true }).badge, /Utilgængelig/);
  assert.match(P.presentMode({ enabled: true, suggestions: [] }, { privateLocal: true }).note, /Privat lokal tilstand/);
  assert.match(P.presentMode({ shadowMode: true, suggestions: [fresh] }).badge, /Forhåndsvisning · 1/);
});

test('A12 Pulse & A13 Execution Trace DOM flow: /api/assistant/pulse-preview, Hvorfor nu, complete/undo, 409 refresh, 403, and logout wipe', async () => {
  const apiJs = await readFile(join(publicDir, 'api.js'), 'utf8');
  const commandJs = await readFile(join(publicDir, 'view-command.js'), 'utf8');
  const { document, register } = createMiniDom();

  for (const id of [
    'pulse-panel', 'pulse-status-pill', 'pulse-check-now-btn', 'pulse-toggle-btn',
    'pulse-mode-note', 'pulse-undo-bar', 'pulse-suggestions-list',
    'pulse-suppressed-toggle', 'pulse-suppressed-list', 'pulse-context-row', 'pulse-items-list',
    'chat-private-toggle', 'chat-execution-trace', 'messages', 'history-count', 'history-status',
    'daily-briefing-body', 'daily-briefing-pill', 'telemetry-pulse', 'decision-log',
    'action-history-id', 'action-history-detail', 'action-history-list', 'action-history-status',
  ]) {
    register(id, id.endsWith('-btn') || id.endsWith('-toggle') ? 'button' : 'div');
  }

  let token = 'owner-token';
  const requests = [];
  let previewMode = 'active';
  const dndRow = {
    id: 'occ-dnd-1',
    kind: 'game',
    title: 'Skal du læse op på D&D-reglerne?',
    reason: 'Du har D&D på listen i morgen.',
    source: 'Planlægning · godkendt valg',
    observedAt: '2026-12-29T07:00:00Z',
    expiresAt: '2027-01-01T21:00:00Z',
    priority: 'normal',
    decision: null,
    snoozedUntil: null,
  };

  const sandbox = {
    URL, URLSearchParams, Intl, Date, console, setTimeout, clearTimeout, setInterval, clearInterval,
    Event: class { constructor(type) { this.type = type; } },
    CustomEvent: class { constructor(type) { this.type = type; } },
    document,
    window: { location: { href: 'http://localhost/' }, addEventListener: () => {} },
    localStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);

  const realApi = sandbox.JarvisApi;
  sandbox.JarvisApi = Object.freeze({
    ...realApi,
    getToken: () => token,
    toast: () => {},
    api: async (url, opts = {}) => {
      requests.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
      if (url.startsWith('/api/briefing/daily')) return { mode: 'morning', sections: [] };
      if (url.startsWith('/api/assistant/pulse-preview')) {
        if (opts.method === 'POST') {
          const body = JSON.parse(opts.body);
          if (previewMode === 'conflict') {
            previewMode = 'active';
            throw Object.assign(new Error('Forslaget har ændret sig.'), { status: 409 });
          }
          if (body.action === 'complete') {
            return {
              shadow: true, stopped: false, checkedAt: '2026-12-29T07:05:00Z', nextCheckAt: '2026-12-29T07:35:00Z',
              items: [], hidden: [{ ...dndRow, decision: 'complete' }],
            };
          }
          if (body.action === 'undo') {
            return {
              shadow: true, stopped: false, checkedAt: '2026-12-29T07:06:00Z', nextCheckAt: '2026-12-29T07:36:00Z',
              items: [dndRow], hidden: [],
            };
          }
        }
        if (previewMode === 'denied') throw Object.assign(new Error('Adgang nægtet'), { status: 403 });
        if (previewMode === 'stopped') {
          return { shadow: true, stopped: true, checkedAt: '2026-12-29T07:00:00Z', nextCheckAt: null, items: [], hidden: [] };
        }
        if (previewMode === 'empty') {
          return { shadow: true, stopped: false, checkedAt: '2026-12-29T07:00:00Z', nextCheckAt: '2026-12-29T07:30:00Z', items: [], hidden: [] };
        }
        return {
          shadow: true, stopped: false, checkedAt: '2026-12-29T07:00:00Z', nextCheckAt: '2026-12-29T07:30:00Z',
          items: [dndRow], hidden: [],
        };
      }
      if (url.startsWith('/api/pulse')) {
        return { pulse: { enabled: false, openCount: 0, items: [] } };
      }
      return {};
    },
  });

  vm.runInNewContext(commandJs, sandbox);
  const view = sandbox.JarvisCommandView.mount({ navigate: () => {}, onRefreshAll: () => {}, getAiReady: () => true });

  // Trigger manual preview via "Tjek nu" -> GET /api/assistant/pulse-preview
  document.getElementById('pulse-check-now-btn').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  const listNode = document.getElementById('pulse-suggestions-list');
  assert.match(listNode.allText(), /D&D-forberedelse/);
  assert.match(listNode.allText(), /Skal du læse op på D&D-reglerne\?/);

  // Toggle "Hvorfor nu?"
  const whyBtn = listNode.findButtons('Hvorfor nu?')[0];
  assert.equal(whyBtn.getAttribute('aria-expanded'), 'false');
  whyBtn.dispatchEvent({ type: 'click' });
  assert.equal(whyBtn.getAttribute('aria-expanded'), 'true');

  // Complete -> POST /api/assistant/pulse-preview { id, action: 'complete' } -> Undo restores it
  listNode.findButtons('Udført')[0].dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  const undoBar = document.getElementById('pulse-undo-bar');
  assert.equal(undoBar.classList.contains('hidden'), false);
  undoBar.findButtons('Fortryd')[0].dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(undoBar.classList.contains('hidden'), true);
  assert.ok(requests.some(r => r.url === '/api/assistant/pulse-preview' && r.body?.action === 'undo'));
  assert.match(listNode.allText(), /Skal du læse op på D&D-reglerne\?/);

  // 409 conflict on action triggers automatic refresh
  previewMode = 'conflict';
  const beforeCount = requests.filter(r => r.method === 'GET' && r.url.startsWith('/api/assistant/pulse-preview')).length;
  listNode.findButtons('Senere (2t)')[0].dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 15));
  const afterCount = requests.filter(r => r.method === 'GET' && r.url.startsWith('/api/assistant/pulse-preview')).length;
  assert.ok(afterCount > beforeCount, '409 must trigger fresh GET /api/assistant/pulse-preview');

  // Empty & Stopped & 403 states
  previewMode = 'empty';
  document.getElementById('pulse-check-now-btn').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  assert.match(listNode.allText(), /Alt er roligt lige nu/);

  previewMode = 'stopped';
  document.getElementById('pulse-check-now-btn').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(document.getElementById('pulse-status-pill').textContent, 'Stoppet');

  previewMode = 'denied';
  document.getElementById('pulse-check-now-btn').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  assert.match(document.getElementById('pulse-mode-note').textContent, /Adgang nægtet/);
  assert.equal(document.getElementById('pulse-status-pill').textContent, 'Utilgængelig');

  // A13 Execution Trace + logout wipe
  view.renderExecutionTrace({
    provider: 'openai',
    fallbackFrom: 'openclaw',
    fallbackReason: 'OpenClaw utilgængelig — skiftede efter tilladelse',
    unavailableIntegrations: ['OpenClaw'],
    steps: [
      { tool: 'search_web', label: 'Websøgning', provider: 'openai', fallbackFrom: 'openclaw', status: 'verified', receiptId: 'journal:abc1' },
      { tool: 'get_delivery_slots', label: 'Leveringstider', provider: 'handlemcp', status: 'failed', note: 'Timeout' },
    ],
  });
  const traceEl = document.getElementById('chat-execution-trace');
  assert.equal(traceEl.classList.contains('hidden'), false);
  assert.match(traceEl.allText(), /Fallback: OpenClaw → OpenAI/);
  assert.match(traceEl.allText(), /1 bekræftet/);
  assert.match(traceEl.allText(), /1 fejlede/);

  token = '';
  view.clearState();
  assert.equal(listNode.childElementCount, 0);
  assert.equal(traceEl.classList.contains('hidden'), true);
  assert.equal(traceEl.childElementCount, 0);
});

test('A11 Reviewed Preferences & A11-W Private Watchlist (/api/assistant/watchlist preview+confirm, 409, kiosk isolation, logout wipe)', async () => {
  const apiJs = await readFile(join(publicDir, 'api.js'), 'utf8');
  const agentsJs = await readFile(join(publicDir, 'view-agents.js'), 'utf8');
  const kioskJs = await readFile(join(publicDir, 'agents-kiosk.js'), 'utf8');
  const homeJs = await readFile(join(publicDir, 'view-home.js'), 'utf8');
  const foodJs = await readFile(join(publicDir, 'view-food.js'), 'utf8');

  // Static isolation guarantee: professional watchlist must NEVER appear in kiosk, household or food views
  for (const [name, src] of [['agents-kiosk.js', kioskJs], ['view-home.js', homeJs], ['view-food.js', foodJs]]) {
    assert.doesNotMatch(src, /\/api\/assistant\/watchlist|watchlist-list|JarvisWatchlistUi/, `${name} must never access professional watchlist`);
  }

  const { document, register } = createMiniDom();
  for (const id of [
    'personal-memory-card', 'memory-count-pill', 'memory-prefs-toggle', 'memory-prefs-panel',
    'memory-prefs-refresh', 'memory-prefs-status', 'memory-prefs-list',
    'memory-refresh-btn', 'memory-add-toggle', 'memory-status-note', 'memory-add-form',
    'memory-edit-id', 'memory-edit-rev', 'memory-add-categories', 'memory-add-subject',
    'memory-add-value', 'memory-add-expiry', 'memory-add-submit', 'memory-add-cancel',
    'memory-search', 'memory-search-clear', 'memory-filters', 'memory-suggested-list', 'memory-approved-list',
    'watchlist-card', 'watchlist-privacy-pill', 'watchlist-toggle-panel', 'watchlist-status-note',
    'watchlist-panel', 'watchlist-count-pill', 'watchlist-refresh-btn', 'watchlist-form-toggle',
    'watchlist-preview-box', 'watchlist-form', 'watchlist-edit-id', 'watchlist-name', 'watchlist-aliases',
    'watchlist-form-categories', 'watchlist-form-priorities', 'watchlist-clients-wrap', 'watchlist-clients-group',
    'watchlist-active', 'watchlist-submit', 'watchlist-cancel', 'watchlist-search', 'watchlist-search-clear',
    'watchlist-filters', 'watchlist-active-filters', 'watchlist-list',
    'tools-capabilities-card', 'tools-cap-health-summary', 'chat-private-toggle', 'logout-settings',
  ]) {
    register(id, id.endsWith('-form') ? 'form' : (id.endsWith('-btn') || id.endsWith('-toggle') ? 'button' : 'div'));
  }

  let token = 'owner-token';
  let watchlistStatus = 200;
  let wlRev = 1;
  let wlItems = [
    { id: 'c1', name: 'Nordlys A/S', kind: 'client', aliases: ['Nordlys', 'NL-Pay'], clientIds: [], priority: 'high', active: true },
    { id: 't1', name: 'ISAE 3402', kind: 'topic', aliases: ['SOC 1'], clientIds: ['c1'], priority: 'normal', active: true },
  ];
  let prefRecords = [];
  const calls = [];

  const sandbox = {
    URL, URLSearchParams, Intl, Date, console, setTimeout, clearTimeout,
    document,
    window: { location: { href: 'http://localhost/', hash: '' }, addEventListener: () => {} },
    localStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);

  const realApi = sandbox.JarvisApi;
  sandbox.JarvisApi = Object.freeze({
    ...realApi,
    getToken: () => token,
    toast: () => {},
    api: async (url, opts = {}) => {
      calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
      if (url === '/api/personal-claims') return { claims: [] };
      if (url === '/api/assistant/preferences') {
        return {
          groups: {
            groceryStore: { label: 'Foretrukken dagligvarebutik', reason: 'Bruges i ejerchatten.', choices: { nemlig: 'Brug Nemlig' } },
          },
          records: prefRecords,
        };
      }
      if (url === '/api/agent-hub/learning/reply-style') {
        prefRecords = [{ id: 'pref-1', group: 'groceryStore', choice: 'nemlig', status: 'proposed', revision: 1, active: false }];
        return { ok: true };
      }
      if (url === '/api/personal-claims/pref-1/confirm') {
        prefRecords = [{ id: 'pref-1', group: 'groceryStore', choice: 'nemlig', status: 'confirmed', revision: 2, active: true }];
        return { ok: true };
      }
      if (url === '/api/assistant/watchlist' && (!opts.method || opts.method === 'GET')) {
        if (watchlistStatus !== 200) throw Object.assign(new Error('Error'), { status: watchlistStatus });
        return { revision: wlRev, items: wlItems };
      }
      if (url === '/api/assistant/watchlist' && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        if (body.expectedRevision !== wlRev) throw Object.assign(new Error('Stale revision'), { status: 409 });
        if (body.confirm !== true) return { preview: true, revision: wlRev, items: wlItems };
        if (body.action === 'save' && body.item?.id === 'c1') {
          wlItems = wlItems.map(i => (i.id === 'c1' ? { ...body.item } : i));
          wlRev += 1;
        }
        return { revision: wlRev, items: wlItems };
      }
      return {};
    },
  });

  vm.runInNewContext(agentsJs, sandbox);

  // Pure helper surface isolation + forbidden pattern checks
  assert.equal(sandbox.JarvisWatchlistUi.isAllowedInSurface('owner_private'), true);
  assert.equal(sandbox.JarvisWatchlistUi.isAllowedInSurface('kiosk'), false);
  assert.equal(sandbox.JarvisWatchlistUi.isAllowedInSurface('household'), false);
  assert.equal(sandbox.JarvisWatchlistUi.sanitizeItem({ id: 'x', name: 'token=sk-1234567890abcdef1234' }), null);
  assert.equal(sandbox.JarvisWatchlistUi.sanitizeItem({ id: 'x', name: 'https://evil.example/' }), null);
  assert.equal(sandbox.JarvisWatchlistUi.sanitizeItem({ id: 'x', name: '010203-4567' }), null);

  const view = sandbox.JarvisAgentsView.mount({ navigate: () => {}, onStopVoice: () => {} });

  // A11 Reviewed preferences: open -> propose -> confirm
  document.getElementById('memory-prefs-toggle').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  const prefsHost = document.getElementById('memory-prefs-list');
  assert.match(prefsHost.allText(), /Foretrukken dagligvarebutik/);
  prefsHost.findButtons('Foreslå: Brug Nemlig')[0].dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 15));
  assert.match(prefsHost.allText(), /Afventer bekræftelse/);
  prefsHost.findButtons('Bekræft valg')[0].dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 15));
  assert.match(prefsHost.allText(), /Aktiv/);

  // A11-W Watchlist: lazy load -> pause preview -> confirm -> revision increments
  assert.equal(calls.some(c => c.url === '/api/assistant/watchlist'), false, 'watchlist must not fetch before opened');
  document.getElementById('watchlist-toggle-panel').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  const wlList = document.getElementById('watchlist-list');
  assert.match(wlList.allText(), /Nordlys A\/S/);
  assert.match(wlList.allText(), /Tilknyttede kunder: Nordlys A\/S/);

  wlList.findButtons('Sæt på pause')[0].dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  const previewBox = document.getElementById('watchlist-preview-box');
  assert.equal(previewBox.classList.contains('hidden'), false, 'must preview before persisting');
  assert.equal(wlRev, 1, 'preview must not mutate server revision');
  previewBox.findButtons('Bekræft og gem')[0].dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(wlRev, 2, 'confirm:true must persist and bump revision');
  assert.equal(previewBox.classList.contains('hidden'), true);

  // 403 access denied & 404 pending backend
  watchlistStatus = 403;
  await view.refreshWatchlist();
  assert.match(document.getElementById('watchlist-status-note').textContent, /Adgang nægtet/);
  watchlistStatus = 404;
  await view.refreshWatchlist();
  assert.match(document.getElementById('watchlist-status-note').textContent, /ingen fiktive data/i);

  // Logout wipes all private DOM immediately
  token = '';
  view.clearPrivateState();
  assert.equal(prefsHost.childElementCount, 0);
  assert.equal(wlList.childElementCount, 0);
  assert.equal(document.getElementById('watchlist-panel').classList.contains('hidden'), true);
});

test('persona.md covers v10.2 proactive Pulse, approved memory, private watchlist isolation, initiative, and honest execution reporting', async () => {
  const persona = await readFile(join(root, 'persona.md'), 'utf8');
  assert.match(persona, /ASTINUS Pulse/i);
  assert.match(persona, /Hvorfor nu\?/);
  assert.match(persona, /Personlig hukommelse/i);
  assert.match(persona, /aldrig giver nye\s+værktøjsrettigheder/i);
  assert.match(persona, /Watchlist/i);
  assert.match(persona, /kiosk-skærme/i);
  assert.match(persona, /antag aldrig tilladelser/i);
  assert.match(persona, /Rapportér udførelse ærligt/i);
});
