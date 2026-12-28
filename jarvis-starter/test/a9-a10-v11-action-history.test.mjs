import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cmdJs = await readFile(join(root, 'public', 'view-command.js'), 'utf8');
const appJs = await readFile(join(root, 'public', 'app.js'), 'utf8');
const personaMd = await readFile(join(root, 'persona.md'), 'utf8');

function createNode(tagName, id = '') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const node = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    id,
    value: '',
    checked: false,
    disabled: false,
    open: false,
    hidden: false,
    textContent: '',
    children: [],
    dataset: {},
    focused: false,
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains: c => classes.has(c),
    },
    set className(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach(x => classes.add(x));
    },
    get className() {
      return [...classes].join(' ');
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => attrs.get(k) ?? null,
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent: ev => {
      const list = listeners.get(ev.type) || [];
      for (const fn of list) fn({ ...ev, currentTarget: node, target: ev.target || node });
    },
    append: (...items) => {
      for (const item of items) {
        if (item == null || item === false) continue;
        if (typeof item === 'string') node.children.push({ tagName: '#TEXT', textContent: item, children: [], text: () => item });
        else node.children.push(item);
      }
    },
    replaceChildren: (...items) => {
      node.children = [];
      node.append(...items);
    },
    focus: () => { node.focused = true; },
    reset: () => {},
    scrollIntoView: () => {},
    text: () => {
      const own = node.textContent ? [node.textContent] : [];
      return [...own, ...node.children.map(c => (typeof c.text === 'function' ? c.text() : c.textContent || ''))].join(' ');
    },
    findAll: pred => {
      const out = [];
      const walk = cur => {
        if (!cur || typeof cur !== 'object') return;
        if (pred(cur)) out.push(cur);
        for (const ch of cur.children || []) walk(ch);
      };
      walk(node);
      return out;
    },
  };
  return node;
}

function loadActionHistoryHelpers() {
  const sandbox = { URL, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(cmdJs, sandbox);
  return sandbox.JarvisActionHistory;
}

function mountCommandForActionHistory({ token = 'tok-synthetic', apiHandler = async () => ({}) } = {}) {
  let currentToken = token;
  const nodes = new Map();
  const navCalls = [];
  const toasts = [];
  const getNode = id => {
    if (!nodes.has(id)) nodes.set(id, createNode('div', id));
    return nodes.get(id);
  };
  const el = (tag, props = {}, ...children) => {
    const node = createNode(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') node.textContent = String(v);
      else if (k === 'className') node.className = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, v);
    }
    node.append(...children);
    return node;
  };
  const document = {
    getElementById: id => getNode(id),
    addEventListener: () => {},
    dispatchEvent: () => {},
  };
  const sandbox = {
    URL, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON,
    encodeURIComponent, decodeURIComponent, setTimeout, clearTimeout, setInterval, clearInterval,
    Event: class Event { constructor(type) { this.type = type; } },
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    document,
    window: { speechSynthesis: null, addEventListener: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
    JarvisApi: {
      api: async (path, opts) => apiHandler(path, opts),
      toast: msg => toasts.push(msg),
      el,
      pill: (level, text) => el('span', { className: `pill pill-${level}`, text }),
      getToken: () => currentToken,
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(cmdJs, sandbox);
  const view = sandbox.JarvisCommandView.mount({
    navigate: (v, opts) => navCalls.push({ view: v, opts }),
    onRefreshAll: () => {},
    getAiReady: () => false,
  });
  return {
    view,
    nodes,
    navCalls,
    toasts,
    setToken: next => { currentToken = next; },
    helpers: sandbox.JarvisActionHistory,
  };
}

test('A9 persona.md aligns with C28 cross-channel receipts, DM-only Discord approval buttons, and stage separation', () => {
  assert.match(personaMd, /!beslutninger <type>:<id>/);
  assert.match(personaMd, /godkendelsesknapper\s+på Discord virker kun i ejerens DM/i);
  assert.match(personaMd, /lokal-kun tilstand/i);
  for (const stage of ['"pending"', '"approved"', '"executing"/"accepted"', '"executed"', '"stopped"/"failed"', '"unknown"/"partial"', '"recorded"']) {
    assert.ok(personaMd.includes(stage), `persona.md must document C28 stage ${stage}`);
  }
  // app.js deterministic send guard accepts !beslutninger <kind>:<id> without OpenAI key
  const sendPatternMatch = appJs.match(/\/\^\(\?:!web status\|!dagsplan\|!beslutninger[\s\S]*?\)\$\/iu/);
  assert.ok(sendPatternMatch, 'app.js must keep deterministic local command pattern');
  const sendRegex = vm.runInNewContext(sendPatternMatch[0]);
  assert.equal(sendRegex.test('!web status'), true);
  assert.equal(sendRegex.test('!dagsplan'), true);
  assert.equal(sendRegex.test('!beslutninger calendar:one extra'), false);
  assert.equal(sendRegex.test('!beslutninger calendar:one'), true);
  assert.equal(sendRegex.test('!beslutninger journal:abc-123'), true);
});

test('A10 JarvisActionHistory stagePresentation enforces C28 stage boundaries without conflating approved/recorded/unknown with executed', () => {
  const h = loadActionHistoryHelpers();

  const pending = h.stagePresentation({ id: 'calendar:1', kind: 'calendar', stage: 'pending', result: 'Afventer' });
  assert.equal(pending.level, 'yellow');
  assert.equal(pending.canReview, true);

  const approved = h.stagePresentation({ id: 'approval:1', kind: 'approval', stage: 'approved', result: 'Godkendt uden udførelse' });
  assert.notEqual(approved.level, 'green');
  assert.equal(approved.canReview, false);
  assert.match(approved.guidance, /ikke bekræftet udførelse/i);

  const executing = h.stagePresentation({ id: 'calendar:2', kind: 'calendar', stage: 'executing', result: 'Under udførelse' });
  assert.equal(executing.level, 'yellow');
  assert.match(executing.guidance, /Afventer bekræftet udfald/i);

  const accepted = h.stagePresentation({ id: 'email_send:1', kind: 'email_send', stage: 'accepted', result: 'Accepteret' });
  assert.equal(accepted.level, 'yellow');

  const executedCal = h.stagePresentation({ id: 'calendar:3', kind: 'calendar', stage: 'executed', result: 'Oprettet' });
  assert.equal(executedCal.level, 'green');
  assert.equal(executedCal.result, 'Oprettet');

  const executedGroc = h.stagePresentation({ id: 'grocery:1', kind: 'grocery', stage: 'executed', result: 'Kurv opdateret uden betaling' });
  assert.equal(executedGroc.level, 'green');
  assert.match(executedGroc.guidance, /aldrig en betaling/i);

  for (const settled of ['rejected', 'expired', 'superseded', 'undone']) {
    const p = h.stagePresentation({ id: `approval:${settled}`, kind: 'approval', stage: settled });
    assert.match(p.guidance, /Ingen afventende handling/i);
    assert.equal(p.canReview, false);
  }

  for (const halted of ['stopped', 'failed']) {
    const p = h.stagePresentation({ id: `journal:${halted}`, kind: 'journal', stage: halted });
    assert.equal(p.level, 'red');
    assert.match(p.guidance, /Ingen automatisk gentagelse/i);
  }

  for (const uncertain of ['unknown', 'partial']) {
    const p = h.stagePresentation({ id: `calendar:${uncertain}`, kind: 'calendar', stage: uncertain });
    assert.equal(p.level, 'red');
    assert.equal(p.needsReconciliation, true);
    assert.match(p.guidance, /manuel kontrol/i);
  }

  const recorded = h.stagePresentation({ id: 'journal:abc', kind: 'journal', stage: 'recorded' });
  assert.notEqual(recorded.level, 'green');
  assert.match(recorded.guidance, /uden bevis for levering/i);
});

test('A10 JarvisActionHistory formats Copenhagen timestamps strictly without substituting decidedAt as finishedAt', () => {
  const h = loadActionHistoryHelpers();

  const approvedOnly = Array.from(h.timestamps({
    stage: 'approved',
    createdAt: '2026-12-24T08:00:00.000Z',
    decidedAt: '2026-12-24T08:01:00.000Z',
    finishedAt: null,
    expiresAt: '2026-12-24T08:30:00.000Z',
  }));
  assert.deepEqual(approvedOnly.map(t => t.key), ['createdAt', 'decidedAt']);
  assert.equal(approvedOnly.some(t => t.label === 'Afsluttet'), false);
  assert.equal(approvedOnly.some(t => t.label === 'Udløber'), false, 'expiry applies to pending items only');

  const pendingItem = Array.from(h.timestamps({
    stage: 'pending',
    createdAt: '2026-12-24T08:00:00.000Z',
    decidedAt: null,
    finishedAt: null,
    expiresAt: '2026-12-24T08:30:00.000Z',
  }));
  assert.deepEqual(pendingItem.map(t => t.key), ['createdAt', 'expiresAt']);

  // Verify Europe/Copenhagen time (CET +01:00 in December: 08:00Z -> 09.00 or 09:00)
  assert.match(pendingItem[0].value, /09[.:]00/);

  assert.equal(h.originLabel('web'), 'Web');
  assert.equal(h.originLabel('voice'), 'Stemme');
  assert.equal(h.originLabel('worker'), 'Baggrund');
  assert.equal(h.originLabel(null), 'Ikke registreret');
  assert.equal(h.decisionChannelLabel('discord'), 'Discord');
  assert.equal(h.decisionChannelLabel(null), 'Ikke registreret');

  assert.equal(h.validateActionId('calendar:one'), 'calendar:one');
  assert.equal(h.validateActionId('journal:abc_123-def'), 'journal:abc_123-def');
  assert.equal(h.validateActionId('not valid id'), '');
  assert.equal(h.validateActionId('../etc/passwd'), '');
});

test('A10 mounted commandView handles signed-out, empty, missing ID, offline, pending vs approved vs uncertain vs executed, and logout cleanup', async () => {
  const calls = [];
  let mode = 'empty';
  const sampleActions = [
    {
      id: 'calendar:one', kind: 'calendar', stage: 'executed', result: 'Oprettet',
      origin: 'web', channel: 'discord',
      createdAt: '2026-12-24T08:00:00.000Z', decidedAt: '2026-12-24T08:01:00.000Z',
      finishedAt: '2026-12-24T08:01:01.000Z', at: '2026-12-24T08:01:01.000Z', expiresAt: '2026-12-24T08:30:00.000Z',
    },
    {
      id: 'grocery:one', kind: 'grocery', stage: 'pending', result: 'Afventer',
      origin: 'voice', channel: null,
      createdAt: '2026-12-24T08:02:00.000Z', decidedAt: null, finishedAt: null,
      at: '2026-12-24T08:02:00.000Z', expiresAt: '2026-12-24T09:00:00.000Z',
    },
    {
      id: 'approval:rev-1', kind: 'approval', stage: 'approved', result: 'Godkendt uden udførelse',
      origin: 'web', channel: 'web',
      createdAt: '2026-12-24T08:03:00.000Z', decidedAt: '2026-12-24T08:04:00.000Z',
      finishedAt: null, at: '2026-12-24T08:04:00.000Z', expiresAt: null,
    },
    {
      id: 'calendar:unc-1', kind: 'calendar', stage: 'unknown', result: 'Ukendt udfald',
      origin: 'web', channel: 'discord',
      createdAt: '2026-12-24T08:05:00.000Z', decidedAt: '2026-12-24T08:06:00.000Z',
      finishedAt: null, at: '2026-12-24T08:06:00.000Z', expiresAt: null,
    },
  ];

  const f = mountCommandForActionHistory({
    apiHandler: async path => {
      calls.push(path);
      if (mode === 'offline') throw new Error('Network offline');
      if (mode === '401') throw Object.assign(new Error('Unauthorized'), { status: 401 });
      if (path === '/api/actions/history') {
        if (mode === 'empty') return { actions: [], total: 0 };
        if (mode === 'truncated') return { actions: sampleActions, total: 142 };
        return { actions: sampleActions, total: sampleActions.length };
      }
      if (path === '/api/actions/history/calendar%3Aone') return { action: sampleActions[0] };
      if (path === '/api/actions/history/calendar%3Amissing') throw Object.assign(new Error('Not found'), { status: 404 });
      throw Object.assign(new Error('Not found'), { status: 404 });
    },
  });

  // 1. Empty state
  const emptyRes = await f.view.refreshActionHistory();
  assert.equal(emptyRes.ok, true);
  assert.match(f.nodes.get('action-history-list').text(), /Ingen registrerede handlinger endnu/);

  // 2. Populated cross-channel list (identical raw ID "one" across calendar & grocery stays separate!)
  mode = 'truncated';
  const listRes = await f.view.refreshActionHistory();
  assert.equal(listRes.ok, true);
  const cards = f.nodes.get('action-history-list').children;
  assert.equal(cards.length, 4);
  assert.deepEqual(cards.map(c => c.dataset.actionId), ['calendar:one', 'grocery:one', 'approval:rev-1', 'calendar:unc-1']);
  assert.match(f.nodes.get('action-history-status').text(), /Viser de seneste 4 af 142 handlinger/);

  // Pending card has link to existing review, zero approve/reject/retry buttons
  const pendingButtons = cards[1].findAll(n => n.tagName === 'BUTTON').map(b => b.textContent);
  assert.deepEqual(pendingButtons, ['Vis kvittering', 'Gå til gennemgang']);

  // Approved-only card must NOT say Afsluttet or have review/approve button
  const approvedText = cards[2].text();
  assert.match(approvedText, /Godkendt \(kun beslutning\)/);
  assert.match(approvedText, /ikke bekræftet udførelse/i);
  assert.doesNotMatch(approvedText, /Afsluttet:/);

  // Uncertain card requires manual reconciliation, zero retry button
  const unknownButtons = cards[3].findAll(n => n.tagName === 'BUTTON').map(b => b.textContent);
  assert.deepEqual(unknownButtons, ['Vis kvittering']);
  assert.match(cards[3].text(), /manuel kontrol/i);

  // 3. Exact ID lookup (valid)
  const detailRes = await f.view.lookupActionById('calendar:one');
  assert.equal(detailRes.ok, true);
  const detailBox = f.nodes.get('action-history-detail');
  assert.equal(detailBox.classList.contains('hidden'), false);
  const detailText = detailBox.text();
  assert.match(detailText, /calendar:one/);
  assert.match(detailText, /Oprindelse:\s*Web/);
  assert.match(detailText, /Beslutningskanal:\s*Discord/);
  assert.match(detailText, /Oprettet:/);
  assert.match(detailText, /Besluttet:/);
  assert.match(detailText, /Afsluttet:/);

  // 4. Missing ID (404) hides stale detail and displays truthful Danish not-found message
  const missingRes = await f.view.lookupActionById('calendar:missing');
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.status, 404);
  assert.equal(detailBox.classList.contains('hidden'), true);
  assert.match(f.nodes.get('action-history-status').text(), /Handlingen blev ikke fundet/);

  // 5. Invalid ID format rejected locally without network request
  const callsBeforeInvalid = calls.length;
  const invalidRes = await f.view.lookupActionById('invalid id with spaces');
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidRes.status, 400);
  assert.equal(calls.length, callsBeforeInvalid);

  // 6. Network offline error
  mode = 'offline';
  const offlineRes = await f.view.refreshActionHistory();
  assert.equal(offlineRes.ok, false);
  assert.match(f.nodes.get('action-history-status').text(), /uden at gentage handlingen/);

  // 7. Signed-out (401 from API & empty token)
  mode = '401';
  const unauthRes = await f.view.refreshActionHistory();
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.status, 401);
  assert.equal(f.nodes.get('action-history-list').children.length, 0);
  assert.match(f.nodes.get('action-history-status').text(), /Log ind igen/);

  f.setToken('');
  const signedOutRes = await f.view.lookupActionById('calendar:one');
  assert.equal(signedOutRes.ok, false);
  assert.equal(signedOutRes.status, 401);

  // 8. Logout clearState wipes everything cleanly
  f.setToken('tok-synthetic');
  mode = 'populated';
  await f.view.refreshActionHistory();
  await f.view.lookupActionById('calendar:one');
  f.nodes.get('decision-log').open = true;
  f.view.clearState();
  assert.equal(f.nodes.get('action-history-list').children.length, 0);
  assert.equal(f.nodes.get('action-history-detail').children.length, 0);
  assert.equal(f.nodes.get('action-history-detail').classList.contains('hidden'), true);
  assert.equal(f.nodes.get('decision-log').open, false);
});
