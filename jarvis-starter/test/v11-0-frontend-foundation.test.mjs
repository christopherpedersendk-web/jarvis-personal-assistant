import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { SecurityAuditLog } from '../security-audit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

function makeNode(tag = 'div', id = '') {
  const attrs = new Map();
  const listeners = new Map();
  let _className = '';
  const classSet = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    id,
    value: '',
    children: [],
    dataset: {},
    disabled: false,
    _text: '',
    get className() { return _className; },
    set className(val) {
      _className = String(val || '');
      classSet.clear();
      for (const c of _className.split(/\s+/).filter(Boolean)) classSet.add(c);
    },
    classList: {
      add: (...cs) => { for (const c of cs) classSet.add(c); _className = [...classSet].join(' '); },
      remove: (...cs) => { for (const c of cs) classSet.delete(c); _className = [...classSet].join(' '); },
      toggle: (c, force) => {
        const on = force === undefined ? !classSet.has(c) : Boolean(force);
        if (on) classSet.add(c); else classSet.delete(c);
        _className = [...classSet].join(' ');
      },
      contains: c => classSet.has(c),
    },
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(' ');
    },
    set textContent(val) {
      this._text = String(val ?? '');
      this.children = [];
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      for (const fn of (listeners.get(evt.type) || [])) fn(evt);
    },
    click() {
      if (this.disabled || attrs.get('disabled')) return;
      for (const fn of (listeners.get('click') || [])) fn({ preventDefault() {}, currentTarget: node, target: node });
    },
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren(...items) { this.children = items.filter(Boolean); this._text = ''; },
    querySelectorAll() { return []; },
    findAll(pred) {
      const out = [];
      const walk = (n) => {
        if (!n || typeof n === 'string') return;
        if (pred(n)) out.push(n);
        for (const c of (n.children || [])) walk(c);
      };
      walk(this);
      return out;
    },
  };
  return node;
}

function mountV11Harness({ apiImpl, token = 'cookie-session:v11', startActive = true, agentsActive = false } = {}) {
  const ids = [
    'start-pulse-pill', 'start-pulse-note', 'start-pulse-eval-pill', 'start-pulse-eval-bar', 'start-pulse-eval-review', 'start-pulse-eval-topics', 'start-pulse-eval-actions', 'start-pulse-check-btn', 'start-pulse-undo', 'start-pulse-list',
    'start-activity-pill', 'start-activity-list',
    'start-intel-pill',
    'start-intel-company-pill', 'start-intel-company-body',
    'start-intel-security-pill', 'start-intel-security-body',
    'start-intel-nordic-pill', 'start-intel-nordic-body',
    'start-intel-news-pill', 'start-intel-news-body',
    'agents-activity-pill', 'agents-activity-summary', 'agents-activity-list',
    'agents-activity-refresh', 'agents-activity-search', 'agents-activity-filters',
    'start-refresh-btn',
  ];
  const nodes = new Map(ids.map(id => [id, makeNode('div', id)]));
  const toasts = [];
  const docEvents = [];
  const docListeners = new Map();
  let activeToken = token;

  const el = (tag, attrs = {}, ...children) => {
    const n = makeNode(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'onClick' && typeof v === 'function') n.addEventListener('click', v);
      else if (k === 'disabled' && v) { n.disabled = true; n.setAttribute('disabled', 'disabled'); }
      else if (v !== null && v !== undefined) n.setAttribute(k, v);
    }
    const flat = children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false);
    for (const c of flat) {
      if (typeof c === 'string' || typeof c === 'number') {
        const t = makeNode('span');
        t.textContent = String(c);
        n.appendChild(t);
      } else {
        n.appendChild(c);
      }
    }
    return n;
  };
  const pill = (level, text) => el('span', { class: `pill pill-${level || 'neutral'}` }, text);

  class CustomEventPolyfill {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const sandbox = {
    console,
    Date,
    Promise,
    Error,
    Number,
    String,
    Array,
    Object,
    Boolean,
    JSON,
    Math,
    Set,
    setTimeout,
    clearTimeout,
    CustomEvent: CustomEventPolyfill,
    document: {
      getElementById: id => nodes.get(id) || null,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
      dispatchEvent(evt) {
        docEvents.push(evt);
        for (const fn of (docListeners.get(evt.type) || [])) fn(evt);
      },
      visibilityState: 'visible',
      createTextNode: text => { const n = makeNode('#text'); n.textContent = text; return n; },
    },
    window: { location: { href: 'http://127.0.0.1/?view=start' } },
    JarvisApi: {
      api: apiImpl,
      el,
      pill,
      toast: msg => toasts.push(String(msg)),
      getToken: () => activeToken,
      formatTime: iso => String(iso || ''),
      isCookieSession: t => String(t || '').startsWith('cookie-session:'),
      notifyUnauthorized() {},
    },
    JarvisActionHistory: {
      stagePresentation(stage) {
        const s = String(stage || '').toLowerCase();
        if (s === 'approved') return { level: 'neutral', label: 'Godkendt (kun beslutning)', note: '' };
        if (s === 'executing') return { level: 'yellow', label: 'Under udførelse', note: '' };
        if (s === 'executed') return { level: 'green', label: 'Udført', note: '' };
        if (s === 'unknown') return { level: 'red', label: 'Uafklaret · tjek manuelt', note: '' };
        return { level: 'neutral', label: 'Kun registreret', note: '' };
      },
      formatCopenhagenTime: iso => `CPH:${String(iso || '').slice(11, 16)}`,
    },
  };
  sandbox.globalThis = sandbox;

  const src = fs.readFileSync(path.join(root, 'public', 'view-command.js'), 'utf8');
  const startMarker = 'globalThis.JarvisStartView = Object.freeze({ mount });';
  const idx = src.indexOf(startMarker);
  assert.ok(idx > 0, 'JarvisV11Hub must follow JarvisStartView in view-command.js');
  const v11Chunk = src.slice(idx + startMarker.length + 5);
  vm.runInNewContext(v11Chunk, sandbox, { filename: 'view-command-v11.js' });

  const hub = sandbox.JarvisV11Hub.mount({
    isStartActive: () => startActive,
    isAgentsActive: () => agentsActive,
  });

  return {
    hub,
    nodes,
    toasts,
    docEvents,
    setToken: t => { activeToken = t; },
  };
}

test('V11-CONTRACT-01 P0 privacy: delayed POST /api/assistant/pulse-preview after logout cannot repopulate private UI or fire toast', async () => {
  let resolvePost;
  const apiImpl = async (url, opts) => {
    if (url === '/api/assistant/pulse-preview' && opts?.method === 'POST') {
      return new Promise(resolve => { resolvePost = resolve; });
    }
    if (url === '/api/assistant/pulse-preview') {
      return {
        shadow: true,
        items: [{ id: 'one', title: 'Regn ved skoleaflevering', urgency: 'high', reason: 'Tag regnjakke med.' }],
      };
    }
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [{ id: 'w1', name: 'Novo', enabled: true }] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [], summary: { highEvents24h: 0 } };
    if (url === '/api/topics') return { topics: [{ id: 't1', topic: 'Energi' }] };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes, toasts, setToken } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  const snoozeBtn = nodes.get('start-pulse-list').findAll(n => n.tagName === 'BUTTON' && /Udsæt/.test(n.textContent))[0];
  assert.ok(snoozeBtn);
  snoozeBtn.click();
  assert.ok(typeof resolvePost === 'function', 'POST should be in flight');

  // Logout & clearState BEFORE delayed response resolves
  setToken('');
  hub.clearState();
  assert.equal(nodes.get('start-intel-company-pill').textContent, 'Henter …');
  assert.equal(nodes.get('start-intel-security-pill').textContent, 'Henter …');
  assert.equal(nodes.get('start-intel-news-pill').textContent, 'Henter …');

  // Resolve delayed private response
  resolvePost({ shadow: true, items: [{ id: 'two', title: 'Private delayed response' }] });
  await new Promise(r => setTimeout(r, 15));

  assert.equal(nodes.get('start-pulse-list').children.length, 0, 'Delayed POST after logout must not repopulate UI');
  assert.doesNotMatch(nodes.get('start-pulse-list').textContent, /Private delayed response/);
  assert.equal(toasts.length, 0, 'Delayed POST after logout must not fire toast');
});

test('V11-CONTRACT-01 P0 security + P1 Agent Hub + Topics real backend contracts', async () => {
  const auditLog = new SecurityAuditLog({ now: () => new Date('2026-12-31T08:00:00.000Z') });
  auditLog.record('csrf_origin_blocked', {}, { severity: 'high' });

  const apiImpl = async (url) => {
    if (url === '/api/assistant/pulse-preview') {
      return {
        shadow: true,
        selection: { status: 'suggestion', deferredCount: 2 },
        checkedAt: '2026-12-31T08:00:00.000Z',
        nextCheckAt: '2026-12-31T08:30:00.000Z',
        items: [
          {
            id: 'rain-1',
            title: 'Regn ved skoleaflevering',
            urgency: 'high',
            whyNow: 'DMI melder regn kl. 08:00 — husk regnjakke.',
            source: 'DMI vejr',
            timing: '08:00',
            expiresAt: '2099-01-01T00:00:00.000Z',
          },
          {
            id: 'champagne-expired',
            title: 'Køb champagne til nytår',
            urgency: 'medium',
            expiresAt: '2020-12-30T23:59:00.000Z',
          },
        ],
      };
    }
    if (url === '/api/actions/history') {
      return {
        total: 2,
        actions: [
          { id: 'calendar:one', kind: 'calendar', stage: 'approved', result: 'D&D i morgen', origin: 'web', channel: 'discord', decidedAt: '2026-12-31T07:55:00.000Z' },
          { id: 'grocery:two', kind: 'grocery', stage: 'unknown', result: 'Kurvstatus uafklaret', origin: 'discord', channel: 'discord', at: '2026-12-31T07:58:00.000Z' },
        ],
      };
    }
    if (url === '/api/agent-hub') {
      return {
        ok: true,
        hub: {
          tasks: [
            { id: 'one', title: 'Real wrapped task', status: 'running', assignedPeerName: 'Local agent', updatedAt: '2026-12-31T07:59:00.000Z' },
            { id: 'two', title: 'Approval gated task', status: 'waiting_approval', assignedPeerName: 'Codex', createdAt: '2026-12-31T07:50:00.000Z' },
            { id: 'three', title: 'Claimed task', status: 'claimed', assignedPeerName: 'Gemini', updatedAt: '2026-12-31T07:51:00.000Z' },
          ],
        },
      };
    }
    if (url === '/api/assistant/watchlist') return { items: [{ id: 'w1', name: 'Novo Nordisk', enabled: true }] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: auditLog.recent(5), summary: auditLog.summary() };
    if (url === '/api/topics') return { topics: [{ id: 'top1', topic: 'Dansk energipolitik' }] };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  // P0 Security: real SecurityAuditLog severity:'high' + ts must show red alert, NEVER green
  assert.equal(nodes.get('start-intel-security-pill').textContent, '1 advarsler');
  assert.match(nodes.get('start-intel-security-pill').className, /pill-red/);
  assert.match(nodes.get('start-intel-security-body').textContent, /csrf_origin_blocked/);
  assert.match(nodes.get('start-intel-security-body').textContent, /CPH:08:00/);

  // P1 Agent Hub: wrapped hub.tasks + assignedPeerName + waiting_approval/claimed + unknown progress
  assert.equal(nodes.get('start-activity-pill').textContent, '3 aktive');
  assert.match(nodes.get('start-activity-pill').className, /pill-red/, 'waiting_approval highlights attention');
  const agentsText = nodes.get('agents-activity-list').textContent;
  assert.match(agentsText, /Real wrapped task/);
  assert.match(agentsText, /Local agent/);
  assert.match(agentsText, /Afventer godkendelse/);
  assert.match(agentsText, /Tildelt/);
  assert.match(agentsText, /Fremdrift: ikke oplyst/);
  assert.match(agentsText, /Godkendt \(kun beslutning\)/);
  assert.match(agentsText, /Uafklaret · tjek manuelt/);
  assert.equal(nodes.get('agents-activity-list').findAll(n => n.tagName === 'BUTTON').length, 0);

  // Topics real field `topic`
  assert.equal(nodes.get('start-intel-news-pill').textContent, '1 emner');
  assert.match(nodes.get('start-intel-news-body').textContent, /Dansk energipolitik/);

  // Step 2 Pulse: expired seasonal champagne hidden, rain/raincoat shown with Hvorfor nu? + deferredCount
  assert.equal(nodes.get('start-pulse-pill').textContent, '1 forslag');
  assert.match(nodes.get('start-pulse-note').textContent, /2 udskudt/);
  assert.match(nodes.get('start-pulse-list').textContent, /Hvorfor nu\? DMI melder regn/);
  assert.doesNotMatch(nodes.get('start-pulse-list').textContent, /champagne/);
  hub.clearState();
});

test('V11-CONTRACT-01 partial-source failure distinguishes unavailable source from confirmed empty and preserves ESP32 boundary', async () => {
  const apiImpl = async (url) => {
    if (url === '/api/assistant/pulse-preview') return { selection: { status: 'quiet' }, items: [] };
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') { const e = new Error('Hub down'); e.status = 503; throw e; }
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: false };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };
  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  assert.equal(nodes.get('start-pulse-pill').textContent, 'Stilletid');
  assert.equal(nodes.get('start-activity-pill').textContent, 'Delvist tilgængelig');
  assert.match(nodes.get('agents-activity-summary').textContent, /Agent Hub utilgængelig/);
  assert.equal(nodes.get('start-intel-security-pill').textContent, 'Utilgængelig');
  assert.match(nodes.get('start-intel-security-body').textContent, /Ingen sikkerhedsstatus kan bekræftes/);

  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const persona = fs.readFileSync(path.join(root, 'persona.md'), 'utf8');
  assert.match(html, /id="kiosk-esp32-approval-card"/);
  assert.match(html, /deaktiveret, indtil Codex/i);
  assert.match(persona, /ESP32 godkendelsesgrænse/);
});

test('V11-CONTRACT-02 (1): exact selection.status quiet_hours renders Stilletid and unknown enum fails closed', async () => {
  let pulseResp = { selection: { status: 'quiet_hours' }, items: [{ id: 'q1', title: 'Should hide in quiet_hours' }] };
  const apiImpl = async (url) => {
    if (url === '/api/assistant/pulse-preview') return pulseResp;
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };
  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  assert.equal(nodes.get('start-pulse-pill').textContent, 'Stilletid');
  assert.equal(nodes.get('start-pulse-list').children.length, 0, 'quiet_hours must hide items');

  // Unknown backend selection.status must fail closed (Utilgængelig, zero items)
  pulseResp = { selection: { status: 'future_unknown_mode' }, items: [{ id: 'u1', title: 'Must not show' }] };
  await hub.refreshStart();
  assert.equal(nodes.get('start-pulse-pill').textContent, 'Utilgængelig');
  assert.match(nodes.get('start-pulse-pill').className, /pill-red/);
  assert.equal(nodes.get('start-pulse-list').children.length, 0, 'Unknown selection.status must fail closed');
});

test('V11-CONTRACT-02 (2): Pulse suggestion with short expiresAt hides synchronously on timer without manual refresh and clears on logout', async () => {
  const expiresAt = new Date(Date.now() + 60).toISOString();
  const apiImpl = async (url) => {
    if (url === '/api/assistant/pulse-preview') {
      return {
        shadow: true,
        selection: { status: 'suggestion' },
        items: [{ id: 'exp-1', title: 'Kortlivet nytårsforslag', urgency: 'medium', expiresAt }],
      };
    }
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };
  const { hub, nodes, setToken } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  assert.equal(nodes.get('start-pulse-pill').textContent, '1 forslag');
  assert.ok(nodes.get('start-pulse-list').findAll(n => n.tagName === 'BUTTON').length >= 3);

  // Wait 150ms without manual refresh: timer must hide expired suggestion & buttons synchronously
  await new Promise(r => setTimeout(r, 150));
  assert.equal(nodes.get('start-pulse-list').children.length, 0, 'Expired Pulse item must disappear automatically');
  assert.equal(nodes.get('start-pulse-list').findAll(n => n.tagName === 'BUTTON').length, 0, 'No expired decision buttons may remain');
  assert.equal(nodes.get('start-pulse-pill').textContent, 'Ingen forslag');

  // Cleanup on logout
  setToken('');
  hub.clearState();
  assert.equal(nodes.get('start-pulse-pill').textContent, 'Henter …');
});

test('V11-CONTRACT-03 (1): Tjek nu button unlocks cleanly after logout/relogin/refreshStart even when old GET resolves late', async () => {
  let resolveOldGet;
  let getCount = 0;
  const apiImpl = async (url) => {
    if (url === '/api/assistant/pulse-preview') {
      getCount += 1;
      if (getCount === 1) {
        return new Promise(resolve => { resolveOldGet = resolve; });
      }
      return { shadow: true, selection: { status: 'no_suggestion' }, items: [] };
    }
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };
  const { hub, nodes, setToken } = mountV11Harness({ apiImpl, token: 'cookie-session:s1' });
  const checkBtn = nodes.get('start-pulse-check-btn');

  // Click Tjek nu -> pending GET disables button
  checkBtn.click();
  assert.equal(checkBtn.disabled, true);
  assert.ok(typeof resolveOldGet === 'function');

  // Logout (clearState), relogin with new session, refreshStart
  setToken('');
  hub.clearState();
  assert.equal(checkBtn.disabled, false, 'clearState must re-enable Tjek nu button');

  setToken('cookie-session:s2');
  await hub.refreshStart();
  assert.equal(checkBtn.disabled, false, 'New session Tjek nu button must remain enabled');

  // Resolve stale GET from session 1 -> must not touch UI or disable button
  resolveOldGet({ shadow: true, selection: { status: 'suggestion' }, items: [{ id: 'stale-1', title: 'Stale session item' }] });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(checkBtn.disabled, false);
  assert.equal(nodes.get('start-pulse-list').children.length, 0);
});

test('V11-CONTRACT-03 (2): delayed manual Tjek nu GET cannot resurrect a suggestion handled by POST Udført or superseded by refreshStart', async () => {
  let resolveDelayedManualGet;
  let manualGetTriggered = false;
  const apiImpl = async (url, opts) => {
    if (url === '/api/assistant/pulse-preview' && opts?.method === 'POST') {
      return { shadow: true, selection: { status: 'handled' }, items: [] };
    }
    if (url === '/api/assistant/pulse-preview') {
      if (manualGetTriggered) {
        manualGetTriggered = false;
        return new Promise(resolve => { resolveDelayedManualGet = resolve; });
      }
      return {
        shadow: true,
        selection: { status: 'suggestion' },
        items: [{ id: 's1', title: 'Husk regntøj', urgency: 'high' }],
      };
    }
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();
  assert.equal(nodes.get('start-pulse-list').children.length, 1);

  // Trigger manual Tjek nu with delayed GET returning old suggestion
  manualGetTriggered = true;
  nodes.get('start-pulse-check-btn').click();
  assert.ok(typeof resolveDelayedManualGet === 'function');

  // Click Udført -> POST resolves as handled with 0 items
  const completeBtn = nodes.get('start-pulse-list').findAll(n => n.tagName === 'BUTTON' && /Udført/.test(n.textContent))[0];
  assert.ok(completeBtn);
  completeBtn.click();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(nodes.get('start-pulse-list').children.length, 0);
  assert.equal(nodes.get('start-pulse-pill').textContent, 'Håndteret');

  // Now resolve the older delayed manual GET -> MUST NOT resurrect the handled suggestion
  resolveDelayedManualGet({
    shadow: true,
    selection: { status: 'suggestion' },
    items: [{ id: 's1', title: 'Husk regntøj', urgency: 'high' }],
  });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(nodes.get('start-pulse-list').children.length, 0, 'Delayed manual GET must not resurrect handled item');
  assert.equal(nodes.get('start-pulse-pill').textContent, 'Håndteret');
  assert.equal(nodes.get('start-pulse-check-btn').disabled, false);
});

test('C30-BACKEND-01: GET/POST /api/assistant/pulse-evaluation explicit opt-in start -> pause -> delete, fail-closed & logout race', async () => {
  const posts = [];
  let evalState = {
    shadow: true,
    outboundEnabled: false,
    availableTopics: ['rain', 'snow', 'laundry', 'game', 'newYear', 'price'],
    status: 'off',
    startedAt: null,
    endsAt: null,
    eraseAt: null,
    topics: [],
    samples: [],
    feedback: [],
  };
  let delayNextPost = false;
  let resolveDelayedPost;

  const apiImpl = async (url, opts) => {
    if (url === '/api/assistant/pulse-evaluation' && opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      posts.push(body);
      if (delayNextPost) {
        delayNextPost = false;
        return new Promise(resolve => { resolveDelayedPost = resolve; });
      }
      if (body.action === 'start') {
        evalState = {
          ...evalState,
          status: 'collecting',
          topics: body.topics,
          startedAt: '2026-12-31T10:00:00.000Z',
          endsAt: '2027-01-07T10:00:00.000Z',
          eraseAt: '2027-01-14T10:00:00.000Z',
          samples: [{ checkedAt: '2026-12-31T10:00:00.000Z', status: 'no_suggestion', hidden: 0 }],
          feedback: [{ day: '2026-12-31', topic: 'rain', action: 'complete', count: 2 }],
        };
      } else if (body.action === 'pause') {
        evalState = { ...evalState, status: 'paused' };
      } else if (body.action === 'delete') {
        evalState = { ...evalState, status: 'off', topics: [], samples: [], feedback: [], startedAt: null, endsAt: null, eraseAt: null };
      }
      return evalState;
    }
    if (url === '/api/assistant/pulse-evaluation') return evalState;
    if (url === '/api/assistant/pulse-preview') return { shadow: true, selection: { status: 'no_suggestion' }, items: [] };
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes, toasts, setToken } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  // 1. Initial off state: zero automatic writes, start button disabled until topics chosen
  assert.equal(posts.length, 0);
  assert.equal(nodes.get('start-pulse-eval-pill').textContent, 'Ikke startet');
  const startBtn0 = nodes.get('start-pulse-eval-actions').findAll(n => n.tagName === 'BUTTON')[0];
  assert.equal(startBtn0.disabled, true, 'Start button must be disabled until topics are explicitly selected');

  // 2. Select rain & laundry explicitly -> click Start -> sends confirm:true
  const rainBtn = nodes.get('start-pulse-eval-topics').findAll(n => n.getAttribute('data-eval-topic') === 'rain')[0];
  const laundryBtn = nodes.get('start-pulse-eval-topics').findAll(n => n.getAttribute('data-eval-topic') === 'laundry')[0];
  rainBtn.click();
  laundryBtn.click();
  const startBtn1 = nodes.get('start-pulse-eval-actions').findAll(n => n.tagName === 'BUTTON')[0];
  assert.equal(startBtn1.disabled, false);
  startBtn1.click();
  await new Promise(r => setTimeout(r, 15));

  assert.deepEqual(posts[0], { action: 'start', confirm: true, topics: ['rain', 'laundry'] });
  assert.equal(nodes.get('start-pulse-eval-pill').textContent, 'Indsamler (7 dage)');
  assert.match(nodes.get('start-pulse-eval-bar').textContent, /1 målinger · 2 beslutninger/);

  // 3. Pause -> confirm:true, retains review, only Delete available
  const pauseBtn = nodes.get('start-pulse-eval-actions').findAll(n => n.tagName === 'BUTTON' && /pause/i.test(n.textContent))[0];
  pauseBtn.click();
  await new Promise(r => setTimeout(r, 15));
  assert.deepEqual(posts[1], { action: 'pause', confirm: true });
  assert.equal(nodes.get('start-pulse-eval-pill').textContent, 'Sat på pause');
  assert.match(nodes.get('start-pulse-eval-bar').textContent, /ikke historiske krypterede backups/i);

  // 4. Delete -> confirm:true, returns to off
  const delBtn = nodes.get('start-pulse-eval-actions').findAll(n => n.tagName === 'BUTTON' && /Slet historik/i.test(n.textContent))[0];
  delBtn.click();
  await new Promise(r => setTimeout(r, 15));
  assert.deepEqual(posts[2], { action: 'delete', confirm: true });
  assert.equal(nodes.get('start-pulse-eval-pill').textContent, 'Ikke startet');

  // 5. Logout race on delayed POST must not repopulate or fire toast
  toasts.length = 0;
  nodes.get('start-pulse-eval-topics').findAll(n => n.getAttribute('data-eval-topic') === 'rain')[0].click();
  delayNextPost = true;
  nodes.get('start-pulse-eval-actions').findAll(n => n.tagName === 'BUTTON')[0].click();
  assert.ok(typeof resolveDelayedPost === 'function');
  setToken('');
  hub.clearState();
  resolveDelayedPost({ ...evalState, status: 'collecting', topics: ['rain'] });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(nodes.get('start-pulse-eval-pill').textContent, 'Henter …');
  assert.equal(toasts.length, 0, 'Delayed evaluation POST after logout must not fire toast');
});

test('V11-CONTRACT-04 (a): same-session refreshStart while evaluation start POST is pending never strands evalBusy or disables Pause/Delete', async () => {
  let resolveStartPost;
  let evalState = {
    shadow: true,
    outboundEnabled: false,
    availableTopics: ['rain', 'snow', 'laundry', 'game', 'newYear', 'price'],
    status: 'off',
    topics: [],
    samples: [],
    feedback: [],
  };
  const apiImpl = async (url, opts) => {
    if (url === '/api/assistant/pulse-evaluation' && opts?.method === 'POST') {
      return new Promise(resolve => { resolveStartPost = resolve; });
    }
    if (url === '/api/assistant/pulse-evaluation') return evalState;
    if (url === '/api/assistant/pulse-preview') return { shadow: true, selection: { status: 'no_suggestion' }, items: [] };
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  // Select rain & submit start POST (delayed)
  nodes.get('start-pulse-eval-topics').findAll(n => n.getAttribute('data-eval-topic') === 'rain')[0].click();
  nodes.get('start-pulse-eval-actions').findAll(n => n.tagName === 'BUTTON')[0].click();
  assert.ok(typeof resolveStartPost === 'function');

  // Same-session refreshStart while GET still returns off
  await hub.refreshStart();

  // Resolve POST as collecting
  evalState = { ...evalState, status: 'collecting', topics: ['rain'], startedAt: '2026-12-31T12:00:00.000Z' };
  resolveStartPost(evalState);
  await new Promise(r => setTimeout(r, 15));

  // Refresh again and verify Pause & Delete are enabled (not stranded disabled)
  await hub.refreshStart();
  assert.equal(nodes.get('start-pulse-eval-pill').textContent, 'Indsamler (7 dage)');
  const actionBtns = nodes.get('start-pulse-eval-actions').findAll(n => n.tagName === 'BUTTON');
  assert.equal(actionBtns.length, 2);
  for (const btn of actionBtns) {
    assert.equal(btn.disabled, false, `Expected ${btn.textContent} to be enabled after POST settled`);
  }
});

test('V11-CONTRACT-04 (b): same-session refreshStart while Pulse Udført POST is pending never strands pulseActionBusy or disables future decision buttons', async () => {
  let resolveFeedbackPost;
  let pulseState = {
    shadow: true,
    selection: { status: 'suggestion' },
    items: [{ id: 's1', title: 'Første forslag', urgency: 'high' }],
  };
  const apiImpl = async (url, opts) => {
    if (url === '/api/assistant/pulse-preview' && opts?.method === 'POST') {
      return new Promise(resolve => { resolveFeedbackPost = resolve; });
    }
    if (url === '/api/assistant/pulse-preview') return pulseState;
    if (url === '/api/assistant/pulse-evaluation') return { shadow: true, outboundEnabled: false, availableTopics: ['rain'], status: 'off', topics: [], samples: [], feedback: [] };
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  // Submit Udført (delayed POST)
  const completeBtn = nodes.get('start-pulse-list').findAll(n => n.tagName === 'BUTTON' && /Udført/.test(n.textContent))[0];
  completeBtn.click();
  assert.ok(typeof resolveFeedbackPost === 'function');

  // Same-session refreshStart while old suggestion is still returned by GET
  await hub.refreshStart();

  // Resolve POST as handled
  resolveFeedbackPost({ shadow: true, selection: { status: 'handled' }, items: [] });
  await new Promise(r => setTimeout(r, 15));

  // Refresh showing a different suggestion -> all decision buttons must be enabled!
  pulseState = {
    shadow: true,
    selection: { status: 'suggestion' },
    items: [{ id: 's2', title: 'Nyt forslag', urgency: 'medium' }],
  };
  await hub.refreshStart();
  const decisionBtns = nodes.get('start-pulse-list').findAll(n => n.tagName === 'BUTTON');
  assert.ok(decisionBtns.length >= 3);
  for (const btn of decisionBtns) {
    assert.equal(btn.disabled, false, `Expected ${btn.textContent} to be enabled after POST settled`);
  }
});

test('V11-MILESTONES-04: Nordic professional-briefing real coverage vs 404, Pulse eval review breakdown, and ESP32 6-state preview', async () => {
  let briefingResp = {
    generatedAt: '2026-12-31T07:00:00.000Z',
    nordic: {
      coverage: { status: 'partial', checkedSources: 3, totalSources: 4, canAllClear: false, lastCheckedAt: '2026-12-31T06:55:00.000Z' },
      items: [{ jurisdiction: 'SE', jurisdictionLabel: 'Sverige', title: 'Høring om serviceleverandører' }],
    },
  };
  const apiImpl = async (url) => {
    if (url === '/api/assistant/professional-briefing') {
      if (briefingResp instanceof Error) throw briefingResp;
      return briefingResp;
    }
    if (url === '/api/assistant/pulse-evaluation') {
      return {
        shadow: true,
        outboundEnabled: false,
        availableTopics: ['rain', 'laundry'],
        status: 'collecting',
        topics: ['rain'],
        startedAt: '2026-12-31T08:00:00.000Z',
        samples: [
          { checkedAt: '2026-12-31T08:00:00.000Z', status: 'no_suggestion' },
          { checkedAt: '2026-12-31T08:30:00.000Z', status: 'outside_selected_topics' },
          { checkedAt: '2026-12-31T09:00:00.000Z', status: 'suggestion', topic: 'rain' },
        ],
        feedback: [
          { day: '2026-12-31', topic: 'rain', action: 'complete', count: 1 },
          { day: '2026-12-31', topic: 'rain', action: 'snooze', count: 2 },
        ],
      };
    }
    if (url === '/api/assistant/pulse-preview') return { shadow: true, selection: { status: 'no_suggestion' }, items: [] };
    if (url === '/api/actions/history') return { total: 0, actions: [] };
    if (url === '/api/agent-hub') return { ok: true, hub: { tasks: [] } };
    if (url === '/api/assistant/watchlist') return { items: [] };
    if (url === '/api/security/audit?limit=5') return { ok: true, events: [] };
    if (url === '/api/topics') return { topics: [] };
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  // 1. Nordic briefing shows actual coverage, checked time, and ONLY countries present in items (Sverige, not unverified DK/NO/FI/IS)
  assert.equal(nodes.get('start-intel-nordic-pill').textContent, '1 opdateringer');
  assert.match(nodes.get('start-intel-nordic-pill').className, /pill-yellow/);
  assert.match(nodes.get('start-intel-nordic-body').textContent, /3\/4 kilder/);
  assert.match(nodes.get('start-intel-nordic-body').textContent, /Sverige/);
  assert.doesNotMatch(nodes.get('start-intel-nordic-body').textContent, /Finland|Island/);

  // 2. Pulse eval review breakdown shows samples & feedback aggregates
  const reviewText = nodes.get('start-pulse-eval-review').textContent;
  assert.match(reviewText, /1 forslag · 1 uden forslag · 1 uden for valgte emner/);
  assert.match(reviewText, /1 udført · 2 udsat · 0 afvist · 0 fortrudt/);

  // 3. 404 on professional-briefing fails closed without claiming Nordic coverage
  const err404 = new Error('Not found');
  err404.status = 404;
  briefingResp = err404;
  await hub.refreshStart();
  assert.equal(nodes.get('start-intel-nordic-pill').textContent, 'Ikke aktiveret');
  assert.match(nodes.get('start-intel-nordic-body').textContent, /Ingen dækning kan bekræftes/);

  // 4. ESP32 6-state preview matrix present in index.html
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  assert.match(html, /id="kiosk-esp32-approval-states"/);
  for (const label of ['Låst', 'Afventer ejerbekræftelse', 'Godkendt', 'Afvist', 'Udløbet', 'Ukendt resultat']) {
    assert.ok(html.includes(label), `Expected ESP32 state label: ${label}`);
  }
});





