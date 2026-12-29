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
    findByDataset(key, value) {
      const out = [];
      const walk = node => {
        if (node instanceof FakeEl) {
          if (Object.hasOwn(node.dataset, key) && (value === undefined || node.dataset[key] === value)) out.push(node);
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

test('A12 v10.5 pure helpers: normalizeSelection, basis labels, newYear annual policy, and fail-closed unknown selection', async () => {
  const commandJs = await readFile(join(publicDir, 'view-command.js'), 'utf8');
  const sandbox = { URL, Intl, Date, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(commandJs, sandbox);

  const P = sandbox.JarvisPulse;
  assert.ok(P, 'JarvisPulse must be exported');
  assert.deepEqual({ ...P.BASIS_LABELS }, {
    reviewed_routine: 'Godkendt rutine',
    observation: 'Lokal observation',
  });

  // Legacy v10.4.0 (missing selection)
  assert.deepEqual({ ...P.normalizeSelection(undefined, { items: [] }) }, {
    legacy: true, valid: true, status: null, deferredCount: 0,
  });
  assert.deepEqual({ ...P.normalizeSelection(null, { items: [] }) }, {
    legacy: true, valid: true, status: null, deferredCount: 0,
  });

  // All 5 valid v10.5 statuses
  assert.deepEqual({ ...P.normalizeSelection({ status: 'suggestion', deferredCount: 0 }, { items: [{ id: 'a' }] }) }, {
    legacy: false, valid: true, status: 'suggestion', deferredCount: 0,
  });
  assert.deepEqual({ ...P.normalizeSelection({ status: 'suggestion', deferredCount: 2 }, { items: [{ id: 'a' }] }) }, {
    legacy: false, valid: true, status: 'suggestion', deferredCount: 2,
  });
  assert.deepEqual({ ...P.normalizeSelection({ status: 'handled', deferredCount: 0 }, { hidden: [{ id: 'h' }] }) }, {
    legacy: false, valid: true, status: 'handled', deferredCount: 0,
  });
  assert.deepEqual({ ...P.normalizeSelection({ status: 'quiet_hours', deferredCount: 0 }) }, {
    legacy: false, valid: true, status: 'quiet_hours', deferredCount: 0,
  });
  assert.deepEqual({ ...P.normalizeSelection({ status: 'stopped', deferredCount: 0 }, { stopped: true }) }, {
    legacy: false, valid: true, status: 'stopped', deferredCount: 0,
  });
  assert.deepEqual({ ...P.normalizeSelection({ status: 'no_suggestion', deferredCount: 0 }) }, {
    legacy: false, valid: true, status: 'no_suggestion', deferredCount: 0,
  });

  // Stopped always overrides selection
  assert.deepEqual({ ...P.normalizeSelection({ status: 'suggestion', deferredCount: 1 }, { items: [{ id: 'a' }], stopped: true }) }, {
    legacy: false, valid: true, status: 'stopped', deferredCount: 0,
  });

  // Fail-closed unknown/inconsistent selection values
  for (const [badSelection, ctx] of [
    ['suggestion', { items: [{ id: 'a' }] }],
    [{ status: 'mystery_mode', deferredCount: 0 }, {}],
    [{ status: 'suggestion', deferredCount: -1 }, { items: [{ id: 'a' }] }],
    [{ status: 'suggestion', deferredCount: 1.5 }, { items: [{ id: 'a' }] }],
    [{ status: 'suggestion', deferredCount: 0 }, { items: [] }],
    [{ status: 'handled', deferredCount: 0 }, { hidden: [] }],
  ]) {
    const normalized = P.normalizeSelection(badSelection, ctx);
    assert.equal(normalized.valid, false, `must reject invalid selection ${JSON.stringify(badSelection)}`);
    assert.equal(normalized.status, 'unknown');
    assert.equal(normalized.deferredCount, 0);
  }

  // Basis & reviewed routine freshness + neutral fallback reason (never fabricated)
  const nowMs = Date.parse('2026-12-29T07:00:00Z');
  const routine = P.sanitizeSuggestion({
    id: 'pulse:newyear:2026',
    kind: 'newYear',
    basis: 'reviewed_routine',
    title: 'Nytårsindkøb (champagne og tilbehør)',
    priority: 'normal',
    reason: '',
    source: 'Godkendt nytårsrutine',
    observedAt: '2026-12-20T07:00:00Z',
    expiresAt: '2026-12-30T21:00:00Z',
  }, nowMs);
  assert.equal(routine.basis, 'reviewed_routine');
  assert.equal(routine.basisLabel, 'Godkendt rutine');
  assert.equal(routine.isNewYear, true);
  assert.equal(routine.stale, false, 'reviewed routines must not be flagged stale solely from age');
  assert.equal(routine.whyNow, 'Begrundelse ikke oplyst.');
  assert.match(routine.annualPolicyNote, /28\.–30\. dec\./);
  assert.match(routine.annualPolicyNote, /op til 2 timer/);

  const obs = P.sanitizeSuggestion({
    id: 'pulse:rain:2026-12-29',
    kind: 'rain',
    basis: 'observation',
    title: 'Husk regntøj til børnene',
    priority: 'high',
    reason: 'Regn mellem kl. 07:30 og 08:30 før skoletid.',
    source: 'DMI via Open-Meteo',
    observedAt: '2026-12-29T06:45:00Z',
    expiresAt: '2026-12-29T08:30:00Z',
  }, nowMs);
  assert.equal(obs.basis, 'observation');
  assert.equal(obs.basisLabel, 'Lokal observation');
  assert.equal(obs.isNewYear, false);
  assert.equal(obs.annualPolicyNote, '');

  // presentMode precedence (stopped / quiet_hours / unknown override privateLocal)
  assert.equal(P.presentMode({}, { privateLocal: true, selection: { legacy: false, valid: true, status: 'quiet_hours', deferredCount: 0 } }).badge, 'Stilletid (22–06)');
  assert.equal(P.presentMode({}, { privateLocal: true, selection: { legacy: false, valid: true, status: 'stopped', deferredCount: 0 } }).badge, 'Stoppet');
  assert.equal(P.presentMode({}, { privateLocal: true, selection: { legacy: false, valid: false, status: 'unknown', deferredCount: 0 } }).badge, 'Forhåndsvisning · Ukendt');
  assert.equal(P.presentMode({ suggestions: [obs] }, { selection: { legacy: false, valid: true, status: 'suggestion', deferredCount: 1 } }).badge, 'Forhåndsvisning · 1');
  assert.equal(P.presentMode({}, { selection: { legacy: false, valid: true, status: 'handled', deferredCount: 0 } }).badge, 'Forhåndsvisning · Håndteret');
  assert.match(P.presentMode({}, { selection: { legacy: false, valid: true, status: 'no_suggestion', deferredCount: 0 } }).note, /ikke alle kilder er nødvendigvis kontrolleret/);
});

test('A12 v10.5 DOM flows: all 5 selection statuses, deferred copy, newYear annual policy, snooze/undo, mode/failure/logout wipe, out-of-order discard, zero localStorage or outbound notices', async () => {
  const apiJs = await readFile(join(publicDir, 'api.js'), 'utf8');
  const commandJs = await readFile(join(publicDir, 'view-command.js'), 'utf8');
  const { document, register } = createMiniDom();

  for (const id of [
    'pulse-panel', 'pulse-status-pill', 'pulse-check-now-btn', 'pulse-toggle-btn',
    'pulse-mode-note', 'pulse-undo-bar', 'pulse-suggestions-list',
    'pulse-suppressed-toggle', 'pulse-suppressed-list', 'pulse-context-row', 'pulse-items-list',
    'chat-private-toggle', 'chat-readiness', 'chat-execution-trace', 'messages',
    'history-count', 'history-status', 'daily-briefing-body', 'daily-briefing-pill',
    'telemetry-pulse', 'decision-log', 'action-history-id', 'action-history-detail',
    'action-history-list', 'action-history-status',
  ]) {
    register(id, id.endsWith('-btn') || id.endsWith('-toggle') ? 'button' : 'div');
  }

  let token = 'owner-token';
  const requests = [];
  const storageWrites = [];
  let previewHandler = null;
  const nowMs = Date.now();
  const isoOffset = mins => new Date(nowMs + mins * 60_000).toISOString();

  const rainItem = {
    id: 'pulse:rain:2026-12-29',
    kind: 'rain',
    basis: 'observation',
    title: 'Husk regntøj før skoletid',
    reason: 'Regn ventes omkring kl. 07:45 før afgang til skole.',
    source: 'DMI via Open-Meteo',
    observedAt: isoOffset(-10),
    expiresAt: isoOffset(90),
    priority: 'high',
    decision: null,
    snoozedUntil: null,
  };
  const dndItem = {
    id: 'pulse:game:2026-12-30',
    kind: 'game',
    basis: 'reviewed_routine',
    title: 'Forbered D&D til i morgen',
    reason: 'Spilaften i kalenderen i morgen kl. 18:30.',
    source: 'Godkendt D&D-rutine',
    observedAt: isoOffset(-5),
    expiresAt: isoOffset(24 * 60),
    priority: 'normal',
    decision: null,
    snoozedUntil: null,
  };
  const newYearItem = {
    id: 'pulse:newyear:2026',
    kind: 'newYear',
    basis: 'reviewed_routine',
    title: 'Husk champagne og nytårsindkøb',
    reason: 'Det er mellem 28. og 30. december.',
    source: 'Godkendt nytårsrutine',
    observedAt: isoOffset(-5),
    expiresAt: isoOffset(36 * 60),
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
    localStorage: {
      getItem: () => '',
      setItem: (k, v) => storageWrites.push({ k, v }),
      removeItem: () => {},
    },
    sessionStorage: { getItem: () => '', setItem: () => {}, removeItem: () => {} },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);

  const realApi = sandbox.JarvisApi;
  const toasts = [];
  sandbox.JarvisApi = Object.freeze({
    ...realApi,
    getToken: () => token,
    toast: msg => toasts.push(msg),
    api: async (url, opts = {}) => {
      requests.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
      if (url.startsWith('/api/assistant/pulse-preview')) {
        return previewHandler(url, opts);
      }
      if (url.startsWith('/api/pulse')) return { pulse: { enabled: false, openCount: 0, items: [] } };
      return {};
    },
  });

  vm.runInNewContext(commandJs, sandbox);
  const cmd = sandbox.JarvisCommandView.mount({});
  const flush = () => new Promise(r => setTimeout(r, 15));

  const checkBtn = document.getElementById('pulse-check-now-btn');
  const statusPill = document.getElementById('pulse-status-pill');
  const modeNote = document.getElementById('pulse-mode-note');
  const suggestionsList = document.getElementById('pulse-suggestions-list');
  const undoBar = document.getElementById('pulse-undo-bar');
  const suppressedToggle = document.getElementById('pulse-suppressed-toggle');
  const suppressedList = document.getElementById('pulse-suppressed-list');

  // 1) Rain before school (observation, high priority, Hvorfor nu, deferredCount = 0)
  previewHandler = async () => ({
    shadow: true,
    stopped: false,
    checkedAt: '2026-12-29T06:45:00Z',
    nextCheckAt: '2026-12-29T07:15:00Z',
    selection: { status: 'suggestion', deferredCount: 0 },
    items: [rainItem],
    hidden: [],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();

  assert.equal(statusPill.textContent, 'Forhåndsvisning · 1');
  assert.match(suggestionsList.allText(), /Husk regntøj før skoletid/);
  assert.match(suggestionsList.allText(), /Regn ventes omkring kl\. 07:45/);
  assert.match(suggestionsList.allText(), /Lokal observation/);
  assert.equal(suggestionsList.findByDataset('pulseDeferred').length, 0, 'no deferred copy when deferredCount is 0');
  const whyBtn = suggestionsList.findButtons('Hvorfor nu?')[0];
  assert.ok(whyBtn);
  whyBtn.dispatchEvent(new sandbox.Event('click'));
  assert.equal(whyBtn.getAttribute('aria-expanded'), 'true');

  // 2) D&D vs laundry prioritization (deferredCount: 1) — shows exact Danish deferred copy without naming laundry or inventing a queue
  previewHandler = async () => ({
    shadow: true,
    stopped: false,
    checkedAt: '2026-12-29T07:00:00Z',
    nextCheckAt: '2026-12-29T07:30:00Z',
    selection: { status: 'suggestion', deferredCount: 1 },
    items: [dndItem],
    hidden: [],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();

  const dndText = suggestionsList.allText();
  assert.match(dndText, /Forbered D&D til i morgen/);
  assert.match(dndText, /Godkendt rutine/);
  assert.match(dndText, /Andre forslag vurderes igen senere\./);
  assert.doesNotMatch(dndText, /vasketøj|laundry|notifikationskø|sendes snart/i);
  assert.equal(suggestionsList.findByDataset('pulseDeferred', 'true').length, 1);

  // 3) New Year reminder: Dec 28–30 policy, Complete -> handled status with auto-open handled list, collapsible toggle, and Fortryd undo
  previewHandler = async (_url, opts) => {
    if (opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      if (body.action === 'complete') {
        return {
          shadow: true,
          stopped: false,
          checkedAt: '2026-12-29T07:05:00Z',
          nextCheckAt: '2026-12-29T07:35:00Z',
          selection: { status: 'handled', deferredCount: 0 },
          items: [],
          hidden: [{ ...newYearItem, decision: 'complete' }],
        };
      }
      if (body.action === 'snooze') {
        return {
          shadow: true,
          stopped: false,
          checkedAt: '2026-12-29T07:06:00Z',
          nextCheckAt: '2026-12-29T07:36:00Z',
          selection: { status: 'handled', deferredCount: 0 },
          items: [],
          hidden: [{ ...newYearItem, decision: 'snooze', snoozedUntil: '2026-12-29T09:06:00Z' }],
        };
      }
      if (body.action === 'undo') {
        return {
          shadow: true,
          stopped: false,
          checkedAt: '2026-12-29T07:07:00Z',
          nextCheckAt: '2026-12-29T07:37:00Z',
          selection: { status: 'suggestion', deferredCount: 0 },
          items: [newYearItem],
          hidden: [],
        };
      }
    }
    return {
      shadow: true,
      stopped: false,
      checkedAt: '2026-12-29T07:04:00Z',
      nextCheckAt: '2026-12-29T07:34:00Z',
      selection: { status: 'suggestion', deferredCount: 0 },
      items: [newYearItem],
      hidden: [],
    };
  };
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.match(suggestionsList.allText(), /28\.–30\. dec\./);

  suggestionsList.findButtons('Udført')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Forhåndsvisning · Håndteret');
  assert.equal(undoBar.classList.contains('hidden'), false);
  assert.match(undoBar.allText(), /gælder 28\.–30\. dec\./);
  assert.equal(suppressedList.classList.contains('hidden'), false, 'handled list should open automatically when status is handled');
  assert.match(suppressedList.allText(), /Gælder 28\.–30\. dec\./);

  // Toggle button must still collapse and re-expand handled list
  suppressedToggle.dispatchEvent(new sandbox.Event('click'));
  assert.equal(suppressedList.classList.contains('hidden'), true);
  suppressedToggle.dispatchEvent(new sandbox.Event('click'));
  assert.equal(suppressedList.classList.contains('hidden'), false);

  // Undo restores active card
  suppressedList.findButtons('Fortryd')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Forhåndsvisning · 1');
  assert.equal(undoBar.classList.contains('hidden'), true);
  assert.match(suggestionsList.allText(), /Husk champagne og nytårsindkøb/);

  // 4) Snooze (up to 2 hours) -> handled with Udsat til ..., then Undo
  suggestionsList.findButtons('Senere (2t)')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.match(undoBar.allText(), /Udsat i op til 2 timer/);
  assert.match(suppressedList.allText(), /Udsat til/);
  undoBar.findButtons('Fortryd')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Forhåndsvisning · 1');

  // 5) 409 conflict refreshes cleanly
  let conflictOnce = true;
  previewHandler = async (_url, opts) => {
    if (opts.method === 'POST' && conflictOnce) {
      conflictOnce = false;
      throw Object.assign(new Error('Ændret'), { status: 409 });
    }
    return {
      shadow: true,
      stopped: false,
      checkedAt: '2026-12-29T07:10:00Z',
      nextCheckAt: '2026-12-29T07:40:00Z',
      selection: { status: 'no_suggestion', deferredCount: 0 },
      items: [],
      hidden: [],
    };
  };
  suggestionsList.findButtons('Udført')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Forhåndsvisning · 0');
  assert.match(suggestionsList.allText(), /ikke alle kilder er nødvendigvis kontrolleret/);

  // 6) quiet_hours (22–06 Danish time)
  previewHandler = async () => ({
    shadow: true,
    stopped: false,
    checkedAt: '2026-12-29T22:15:00Z',
    nextCheckAt: '2026-12-30T05:00:00Z',
    selection: { status: 'quiet_hours', deferredCount: 0 },
    items: [rainItem],
    hidden: [{ ...newYearItem, decision: 'complete' }],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Stilletid (22–06)');
  assert.match(suggestionsList.allText(), /22:00–06:00 dansk tid/);
  assert.doesNotMatch(suggestionsList.allText(), /Husk regntøj/);
  assert.equal(suppressedToggle.classList.contains('hidden'), true);

  // 7) stopped
  previewHandler = async () => ({
    shadow: true,
    stopped: true,
    checkedAt: '2026-12-29T08:00:00Z',
    nextCheckAt: null,
    selection: { status: 'stopped', deferredCount: 0 },
    items: [rainItem],
    hidden: [],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Stoppet');
  assert.match(suggestionsList.allText(), /sat på pause under stop-tilstand/);
  assert.doesNotMatch(suggestionsList.allText(), /Husk regntøj/);

  // 8) Unknown/inconsistent selection renders neutral state with zero cards and zero extra actions
  previewHandler = async () => ({
    shadow: true,
    stopped: false,
    checkedAt: '2026-12-29T08:05:00Z',
    nextCheckAt: '2026-12-29T08:35:00Z',
    selection: { status: 'future_unrecognized', deferredCount: 3 },
    items: [rainItem],
    hidden: [{ ...newYearItem, decision: 'complete' }],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Forhåndsvisning · Ukendt');
  assert.match(suggestionsList.allText(), /Ukendt eller ufuldstændig udvælgelsesstatus/);
  assert.equal(suggestionsList.findButtons('Udført').length, 0);
  assert.equal(suppressedToggle.classList.contains('hidden'), true);

  // 9) Legacy v10.4.0 response (missing selection) keeps preview working
  previewHandler = async () => ({
    shadow: true,
    stopped: false,
    checkedAt: '2026-12-29T08:10:00Z',
    nextCheckAt: '2026-12-29T08:40:00Z',
    items: [rainItem],
    hidden: [],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Forhåndsvisning · 1');
  assert.match(suggestionsList.allText(), /Husk regntøj før skoletid/);

  // 10) Mode change (chat-private-toggle) immediately wipes stale preview cards and discards late responses
  let releaseSlow = null;
  previewHandler = () => new Promise(resolve => {
    releaseSlow = () => resolve({
      shadow: true,
      stopped: false,
      checkedAt: '2026-12-29T08:12:00Z',
      nextCheckAt: '2026-12-29T08:42:00Z',
      selection: { status: 'suggestion', deferredCount: 0 },
      items: [dndItem],
      hidden: [],
    });
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  document.getElementById('chat-private-toggle').dispatchEvent(new sandbox.Event('click'));
  assert.equal(suggestionsList.findByDataset('pulseSuggestion').length, 0, 'mode change must clear stale Pulse preview immediately');
  releaseSlow();
  await flush();
  assert.equal(suggestionsList.findByDataset('pulseSuggestion').length, 0, 'late pre-mode-change response must be discarded');
  assert.doesNotMatch(suggestionsList.allText(), /Forbered D&D/);
  // Toggle back to standard mode
  document.getElementById('chat-private-toggle').dispatchEvent(new sandbox.Event('click'));

  // 11) Server failure (503) & 403 wipe stale cards honestly
  previewHandler = async () => ({
    shadow: true, stopped: false, checkedAt: '2026-12-29T08:15:00Z', nextCheckAt: '2026-12-29T08:45:00Z',
    selection: { status: 'suggestion', deferredCount: 0 }, items: [rainItem], hidden: [],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.match(suggestionsList.allText(), /Husk regntøj/);

  previewHandler = async () => { throw Object.assign(new Error('Service unavailable'), { status: 503 }); };
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(statusPill.textContent, 'Utilgængelig');
  assert.doesNotMatch(suggestionsList.allText(), /Husk regntøj/);
  assert.match(modeNote.textContent, /Ingen forslag er opdigtet lokalt/);

  // 11b) Overlapping background /api/pulse refresh must NOT cancel an in-flight user Tjek nu preview request
  let releasePreview = null;
  previewHandler = () => new Promise(resolve => {
    releasePreview = () => resolve({
      shadow: true, stopped: false, checkedAt: '2026-12-29T08:18:00Z', nextCheckAt: '2026-12-29T08:48:00Z',
      selection: { status: 'suggestion', deferredCount: 0 }, items: [rainItem], hidden: [],
    });
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await cmd.refreshPulse();
  releasePreview();
  await flush();
  assert.match(suggestionsList.allText(), /Husk regntøj før skoletid/, 'background /api/pulse must not cancel in-flight preview request');

  // 12) Logout clears all Pulse state
  previewHandler = async () => ({
    shadow: true, stopped: false, checkedAt: '2026-12-29T08:20:00Z', nextCheckAt: '2026-12-29T08:50:00Z',
    selection: { status: 'suggestion', deferredCount: 0 }, items: [rainItem], hidden: [],
  });
  checkBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  token = '';
  cmd.clearState();
  assert.equal(suggestionsList.children.length, 0);
  assert.equal(suppressedList.children.length, 0);
  assert.equal(undoBar.classList.contains('hidden'), true);

  // 13) Guardrails: zero localStorage writes for Pulse suggestions & zero outbound notification endpoints
  assert.equal(storageWrites.some(w => /pulse|regntøj|champagne|D&D/i.test(`${w.k}:${w.v}`)), false, 'must never persist Pulse suggestions in localStorage');
  const outboundCalls = requests.filter(r => /^\/api\/(notifications|briefing\/daily\/send|discord)/.test(r.url));
  assert.deepEqual(outboundCalls, [], 'Pulse preview must never trigger outbound notification endpoints');
});
