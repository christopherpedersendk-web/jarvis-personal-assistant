import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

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
    click() {
      for (const fn of (listeners.get('click') || [])) fn({ preventDefault() {}, currentTarget: node });
    },
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren(...items) { this.children = items.filter(Boolean); this._text = ''; },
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
    'start-pulse-pill', 'start-pulse-note', 'start-pulse-list',
    'start-activity-pill', 'start-activity-list',
    'start-intel-pill',
    'start-intel-company-pill', 'start-intel-company-body',
    'start-intel-security-pill', 'start-intel-security-body',
    'start-intel-news-pill', 'start-intel-news-body',
    'agents-activity-pill', 'agents-activity-summary', 'agents-activity-list', 'agents-activity-refresh',
    'start-refresh-btn',
  ];
  const nodes = new Map(ids.map(id => [id, makeNode('div', id)]));
  const toasts = [];
  let activeToken = token;

  const el = (tag, attrs = {}, ...children) => {
    const n = makeNode(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'onClick' && typeof v === 'function') n.addEventListener('click', v);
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
    setTimeout,
    clearTimeout,
    document: {
      getElementById: id => nodes.get(id) || null,
      addEventListener() {},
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
    setToken: t => { activeToken = t; },
  };
}

test('v11.0 Start & Pulse + Agent Activity (A10 C28) + 3-pillar Monitoring render grounded data and wipe cleanly on logout', async () => {
  const calls = [];
  const apiImpl = async (url, opts) => {
    calls.push({ url, method: opts?.method || 'GET', body: opts?.body || null });
    if (url === '/api/assistant/pulse-preview' && opts?.method === 'POST') {
      return { enabled: true, suggestions: [] };
    }
    if (url === '/api/assistant/pulse-preview') {
      return {
        enabled: true,
        suggestions: [
          { id: 'pulse-1', title: 'Tjek afgang fra Emdrup St.', urgency: 'high', reason: 'Møde om 45 min.' },
          { id: 'pulse-2', title: 'Gennemgå ugens madplan', urgency: 'medium', reason: 'Ingen plan for torsdag.' },
        ],
      };
    }
    if (url === '/api/actions/history') {
      return {
        total: 3,
        actions: [
          { id: 'calendar:one', kind: 'calendar', stage: 'executing', result: 'Opretter kalenderbegivenhed', origin: 'web', channel: 'discord', createdAt: '2026-12-30T10:00:00.000Z' },
          { id: 'mail:two', kind: 'mail', stage: 'approved', result: 'Godkendt kladde', origin: 'web', channel: 'web', decidedAt: '2026-12-30T10:05:00.000Z' },
          { id: 'grocery:three', kind: 'grocery', stage: 'unknown', result: 'Kurvstatus uafklaret', origin: 'discord', channel: 'discord', at: '2026-12-30T10:10:00.000Z' },
        ],
      };
    }
    if (url === '/api/agent-hub') {
      return {
        tasks: [
          { id: 't1', title: 'Analyser ugens tilbud', target: 'gemini', status: 'running', updatedAt: '2026-12-30T10:12:00.000Z' },
        ],
      };
    }
    if (url === '/api/assistant/watchlist') {
      return { items: [{ id: 'w1', name: 'Novo Nordisk', enabled: true }, { id: 'w2', name: 'Ørsted', enabled: true }] };
    }
    if (url === '/api/security/audit?limit=5') {
      return { events: [{ event: 'kiosk_auth_failed', severity: 'warn', at: '2026-12-30T09:30:00.000Z' }] };
    }
    if (url === '/api/topics') {
      return { topics: [{ id: 'top1', title: 'Dansk energipolitik' }, { id: 'top2', title: 'AI-regulering EU' }] };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const { hub, nodes, toasts } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  // 1. Proactive Pulse on Start
  assert.equal(nodes.get('start-pulse-pill').textContent, '2 forslag');
  assert.match(nodes.get('start-pulse-list').textContent, /Tjek afgang fra Emdrup St\./);
  assert.match(nodes.get('start-pulse-list').textContent, /Vigtigt/);

  // Safe snooze feedback calls POST /api/assistant/pulse-preview
  const snoozeBtn = nodes.get('start-pulse-list').findAll(n => n.tagName === 'BUTTON' && /Udsæt/.test(n.textContent))[0];
  assert.ok(snoozeBtn, 'Proactive Pulse item must offer safe snooze button');
  snoozeBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(calls.some(c => c.url === '/api/assistant/pulse-preview' && c.method === 'POST'));
  assert.ok(toasts.some(t => t.includes('Udsat')));

  // 2. Agent Activity & A10 C28 Receipts (strictly read-only, exact stage distinction)
  assert.equal(nodes.get('start-activity-pill').textContent, '2 aktive');
  assert.equal(nodes.get('agents-activity-pill').textContent, '2 aktive');
  const activityText = nodes.get('agents-activity-list').textContent;
  assert.match(activityText, /Analyser ugens tilbud/);
  assert.match(activityText, /Under udførelse/);
  assert.match(activityText, /Godkendt \(kun beslutning\)/);
  assert.match(activityText, /Uafklaret · tjek manuelt/);
  assert.equal(nodes.get('agents-activity-list').findAll(n => n.tagName === 'BUTTON').length, 0, 'Activity/receipt feed must never expose approve/retry buttons');

  // 3. 3-Pillar Monitoring & Insights
  assert.equal(nodes.get('start-intel-pill').textContent, '3/3 aktive');
  assert.equal(nodes.get('start-intel-company-pill').textContent, '2 overvåges');
  assert.equal(nodes.get('start-intel-security-pill').textContent, '1 advarsler');
  assert.match(nodes.get('start-intel-security-body').textContent, /kiosk_auth_failed/);
  assert.equal(nodes.get('start-intel-news-pill').textContent, '2 emner');
  assert.match(nodes.get('start-intel-news-body').textContent, /Dansk energipolitik/);

  // 4. Logout clears all private state
  hub.clearState();
  assert.equal(nodes.get('start-pulse-list').children.length, 0);
  assert.equal(nodes.get('start-activity-list').children.length, 0);
  assert.equal(nodes.get('agents-activity-list').children.length, 0);
  assert.equal(nodes.get('start-intel-company-body').textContent, '');
  assert.equal(nodes.get('start-intel-security-body').textContent, '');
  assert.equal(nodes.get('start-intel-news-body').textContent, '');
});

test('v11.0 fails closed when backend routes are unavailable or stopped and preserves ESP32 approval coordination boundary', async () => {
  const apiImpl = async (url) => {
    if (url === '/api/assistant/pulse-preview') return { stopped: true, suggestions: [{ id: 'x', title: 'Should hide' }] };
    const err = new Error('Offline');
    err.status = 503;
    throw err;
  };
  const { hub, nodes } = mountV11Harness({ apiImpl });
  await hub.refreshStart();

  assert.equal(nodes.get('start-pulse-pill').textContent, 'Stoppet');
  assert.equal(nodes.get('start-pulse-list').children.length, 0, 'Global stop must hide proactive Pulse proposals');
  assert.equal(nodes.get('start-activity-pill').textContent, 'Utilgængelig');
  assert.equal(nodes.get('start-intel-pill').textContent, '0/3 aktive');
  assert.equal(nodes.get('start-intel-company-pill').textContent, 'Utilgængelig');
  assert.equal(nodes.get('start-intel-security-pill').textContent, 'Utilgængelig');
  assert.equal(nodes.get('start-intel-news-pill').textContent, 'Utilgængelig');

  // Verify ESP32 approval boundary in index.html & persona.md
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const persona = fs.readFileSync(path.join(root, 'persona.md'), 'utf8');
  assert.match(html, /id="kiosk-esp32-approval-card"/);
  assert.match(html, /approvals_badge/);
  assert.match(html, /deaktiveret, indtil Codex/i);
  assert.match(persona, /v11\.0 Proaktiv Start, Pulse & Agentaktivitet/);
  assert.match(persona, /ESP32 godkendelsesgrænse/);
});
