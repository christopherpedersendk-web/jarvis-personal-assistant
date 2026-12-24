import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { assistantTools } from '../assistant-tools.mjs';
import { assertToolPolicy } from '../tool-policy.mjs';

const readPublic = name => readFile(new URL(`../public/${name}`, import.meta.url), 'utf8');

function createMockElement(tagName, id = '') {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  const node = {
    tagName: tagName.toUpperCase(),
    id,
    value: '',
    textContent: '',
    disabled: false,
    hidden: false,
    dataset: {},
    children: [],
    className: '',
    classList: {
      add: (...c) => c.forEach(x => classes.add(x)),
      remove: (...c) => c.forEach(x => classes.delete(x)),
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
    getAttribute: k => attrs.get(k) ?? null,
    addEventListener: (ev, fn) => {
      const list = listeners.get(ev) || [];
      list.push(fn);
      listeners.set(ev, list);
    },
    emit: async (ev, eventObj = {}) => {
      for (const fn of listeners.get(ev) || []) {
        await fn({ preventDefault() {}, currentTarget: node, target: node, ...eventObj });
      }
    },
    append: (...kids) => { for (const k of kids) if (k) node.children.push(k); },
    replaceChildren: (...kids) => { node.children = kids.filter(Boolean); },
    after: () => {},
    focus: () => { node._focused = true; },
    text: () => {
      const walk = n => typeof n === 'string' ? n : [n.textContent || '', ...(n.children || []).map(walk)].join(' ');
      return walk(node).replace(/\s+/g, ' ').trim();
    },
    findAll: pred => {
      const out = [];
      const walk = n => {
        if (!n || typeof n === 'string') return;
        if (pred(n)) out.push(n);
        for (const c of n.children || []) walk(c);
      };
      walk(node);
      return out;
    },
  };
  return node;
}

test('A6: persona.md matches registered assistantTools, omits deferred direct Smart Home/code tools, and states v10 channel & approval boundaries', async () => {
  const persona = await readFile(new URL('../persona.md', import.meta.url), 'utf8');
  const registered = new Set(assistantTools.map(t => t.name));
  const mentionedTools = [...new Set([...persona.matchAll(/`([a-z][a-z0-9_]+)`/g)].map(m => m[1]))]
    .filter(n => !['existing-authorized-tools-only', 'inputs', 'tools', 'unknownPolicy', 'local_only'].includes(n));

  for (const name of mentionedTools) {
    assert.ok(registered.has(name), `persona.md references unregistered or deferred tool: ${name}`);
    assert.doesNotThrow(() => assertToolPolicy(name), `persona.md must not advertise policy-deferred tool: ${name}`);
  }

  for (const requiredPhrase of [
    'ASTINUS (v10)',
    '!dagsplan',
    'discover_capabilities',
    'list_skills',
    'get_skill',
    'list_pending_approvals',
    'get_agent_task_status',
    'get_next_departures',
    'Serverpolitik går altid forud',
    'Delte kanaler (Discord guild)',
    '100% lokal privat tilstand',
    'Godkendelse er ikke lig med udførelse',
    'Godkendt uden udførelse',
    'ny eksplicit',
    'beviser aldrig live-status',
    'manglende adaptere er',
  ]) {
    assert.ok(persona.includes(requiredPhrase), `persona.md missing v10 requirement: ${requiredPhrase}`);
  }
});

test('A6: chat-draft.js distinguishes completed, local-only/unavailable/denied no_actions, and unknown outcomes cleanly in Danish', async () => {
  const code = await readPublic('chat-draft.js');
  const nodes = new Map([
    ['message', createMockElement('textarea', 'message')],
    ['message-form', createMockElement('form', 'message-form')],
    ['send', createMockElement('button', 'send')],
    ['logout-settings', createMockElement('button', 'logout-settings')],
  ]);
  const created = [];
  const doc = {
    getElementById: id => nodes.get(id) || null,
    createElement: tag => {
      const el = createMockElement(tag);
      created.push(el);
      return el;
    },
    addEventListener: () => {},
  };
  const store = new Map();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };

  const sandbox = { globalThis: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  let mode = 'ok';
  let aiReady = false;
  const controller = sandbox.JarvisChat.attach({
    document: doc,
    api: async () => ({}),
    refresh: async () => {},
    getToken: () => 'tok-owner',
    getStorage: () => storage,
    canSend: () => aiReady || /^!dagsplan$/i.test(nodes.get('message').value.trim()),
    streamMessage: async () => {
      if (mode === 'local_unavailable') {
        throw Object.assign(new Error('Lokal Ollama er ikke tilgængelig. Intet blev sendt til skyen.'), {
          code: 'LOCAL_PRIVACY_UNAVAILABLE', outcome: 'no_actions',
        });
      }
      if (mode === 'local_only_blocked') {
        throw Object.assign(new Error('Privatlivstilstand ændret. Send beskeden igen lokalt.'), {
          code: 'LOCAL_ONLY_BLOCKED', outcome: 'no_actions',
        });
      }
      if (mode === 'browser_blocked') {
        throw Object.assign(new Error('Browser-research er deaktiveret.'), {
          code: 'BROWSER_RESEARCH_FAILED', outcome: 'no_actions',
        });
      }
      if (mode === 'denied') {
        throw Object.assign(new Error('Kræver ejerkanal'), { status: 403, outcome: 'no_actions' });
      }
      if (mode === 'unknown') {
        throw Object.assign(new Error('Forbindelse tabt'), { status: 500, outcome: 'unknown' });
      }
      return { reply: 'OK' };
    },
  });

  const status = created.find(e => e.id === 'chat-draft-status');
  const reviewBtn = created.find(e => e.tagName === 'BUTTON');
  const field = nodes.get('message');
  const send = nodes.get('send');

  // Initially disabled when aiReady=false
  assert.equal(send.disabled, true);

  // Typing !dagsplan dynamically enables Send without cloud AI
  field.value = '!dagsplan';
  await field.emit('input');
  assert.equal(send.disabled, false);

  // Completed outcome clears draft
  mode = 'ok';
  await controller.submit();
  assert.equal(field.value, '');
  assert.match(status.textContent, /Beskeden er gennemført/);
  assert.equal(reviewBtn.hidden, true);

  aiReady = true;

  // LOCAL_PRIVACY_UNAVAILABLE -> preserves draft, does NOT lock as unknown
  field.value = 'Privat spørgsmål';
  mode = 'local_unavailable';
  await controller.submit();
  assert.equal(field.value, 'Privat spørgsmål');
  assert.match(status.textContent, /Intet blev sendt til skyen.*Din kladde er bevaret/);
  assert.equal(reviewBtn.hidden, true);
  assert.equal(send.disabled, false);

  // LOCAL_ONLY_BLOCKED -> preserves draft, does NOT falsely claim unknown side effects
  mode = 'local_only_blocked';
  await controller.submit();
  assert.match(status.textContent, /Send beskeden igen lokalt.*Din kladde er bevaret/);
  assert.equal(reviewBtn.hidden, true);
  assert.equal(send.disabled, false);

  // BROWSER_RESEARCH_FAILED -> preserves draft cleanly
  mode = 'browser_blocked';
  await controller.submit();
  assert.match(status.textContent, /Din kladde er bevaret/);
  assert.equal(reviewBtn.hidden, true);

  // 403 Denied -> rejected before processing, preserves draft
  mode = 'denied';
  await controller.submit();
  assert.match(status.textContent, /afvist før behandling/i);
  assert.equal(reviewBtn.hidden, true);

  // Genuine unknown outcome -> blocks composer until explicit review button click
  mode = 'unknown';
  await controller.submit();
  assert.match(status.textContent, /udfald er ikke bekræftet/i);
  assert.equal(reviewBtn.hidden, false);
  assert.equal(send.disabled, true);

  await reviewBtn.emit('click');
  assert.equal(reviewBtn.hidden, true);
  assert.equal(send.disabled, false);
});

test('A6/A7: view-command.js differentiates decision outcomes and formats cancelled, stale, and bus+train departures accurately', async () => {
  const code = await readPublic('view-command.js');
  const sandbox = { globalThis: {}, Intl, Date, Number, Object, Set, Map, Array, String, RegExp, Math };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  const { formatTransitDeparture } = sandbox.JarvisToday;
  const { outcomePresentation } = sandbox.JarvisDecisions;

  // Cancelled departure MUST NOT be masked by dep.label
  assert.equal(formatTransitDeparture({ effectiveTime: '08:14', label: 'Forventet', cancelled: true }), '08:14 AFLYST');
  assert.equal(formatTransitDeparture({ effectiveTime: '08:14', cancelled: true }), '08:14 AFLYST');
  // Stale live forecast
  assert.equal(formatTransitDeparture({ effectiveTime: '08:14', label: 'Planlagt', stale: true }), '08:14 Planlagt · Live forældet');
  // Delayed live bus / S-tog
  assert.equal(formatTransitDeparture({ effectiveTime: '08:19', delayMinutes: 4 }), '08:19 (+4m)');
  // On-time S-tog alongside bus
  assert.equal(formatTransitDeparture({ effectiveTime: '08:17', label: 'Planlagt' }), '08:17 Planlagt');

  // Decision outcomes preserve approval vs execution distinction
  assert.equal(outcomePresentation({ status: 'pending', result: 'Afventer' }).level, 'yellow');
  assert.equal(outcomePresentation({ status: 'approved_not_executed', result: 'Godkendt uden udførelse' }).result, 'Godkendt uden udførelse');
  assert.equal(outcomePresentation({ status: 'expired', result: 'Udløbet' }).unavailable, true);
  assert.equal(outcomePresentation({ status: 'rejected', result: 'Afvist' }).unavailable, true);
  assert.equal(outcomePresentation({ status: 'completed', result: 'Udført' }).level, 'green');
  assert.equal(outcomePresentation({ status: 'unknown', result: 'Ukendt udfald – kontrollér først' }).level, 'yellow');
});

test('A7: view-home.js shows truthful Smart Home availability and avoids misleading direct Hue/Sonos buttons when disconnected', async () => {
  const code = await readPublic('view-home.js');
  const nodes = new Map([
    ['home-overall-banner', createMockElement('div', 'home-overall-banner')],
    ['home-sensors-grid', createMockElement('div', 'home-sensors-grid')],
    ['network-security-grid', createMockElement('div', 'network-security-grid')],
    ['home-quick-controls', createMockElement('div', 'home-quick-controls')],
    ['home-events-list', createMockElement('div', 'home-events-list')],
  ]);
  const asked = [];
  let haConnected = false;
  const el = (tag, props = {}, ...children) => {
    const n = createMockElement(tag);
    if (props?.text) n.textContent = props.text;
    if (props?.className) n.className = props.className;
    if (props?.onClick) n.addEventListener('click', props.onClick);
    n.append(...children);
    return n;
  };
  const sandbox = {
    globalThis: {},
    document: { getElementById: id => nodes.get(id) || null },
    window: {},
    Promise, Array, Object, Number, String, Date, Math, Boolean,
  };
  sandbox.globalThis = sandbox;
  sandbox.JarvisApi = {
    api: async path => {
      if (path === '/api/home-network-health') return { overall: 'unknown', configured: false, homeResponded: haConnected, counts: {} };
      return {};
    },
    toast: () => {},
    el,
    pill: (lvl, text) => el('span', { className: `pill pill-${lvl}`, text }),
    formatTime: t => String(t || ''),
    getToken: () => 'tok-owner',
  };
  vm.runInNewContext(code, sandbox);
  const view = sandbox.JarvisHomeView.mount({ onAskChat: p => asked.push(p) });

  // Disconnected: no direct Hue/Sonos action promises
  haConnected = false;
  await view.refresh();
  const disconnectedText = nodes.get('home-quick-controls').text();
  assert.match(disconnectedText, /Ikke tilsluttet/);
  assert.match(disconnectedText, /udskudt/i);
  assert.doesNotMatch(disconnectedText, /Tænd lyset i stuen/);
  assert.doesNotMatch(disconnectedText, /Sæt Sonos på pause/);

  // Connected: explicitly labeled as proposal-gated ("Foreslå:")
  haConnected = true;
  await view.refresh();
  const connectedText = nodes.get('home-quick-controls').text();
  assert.match(connectedText, /Home Assistant aktiv/);
  assert.match(connectedText, /ejergodkendelse/i);
  assert.match(connectedText, /Foreslå: Tænd lyset i stuen/);
});

test('A7: agents-kiosk.js bus+train coexistence, cancellation, stale, and long-label fixtures preserve 4-field ESP32 payload', async () => {
  const code = await readPublic('agents-kiosk.js');
  const sandbox = { globalThis: {}, Object, Array, String };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  const { resolvePreviewTiles } = sandbox.JarvisKioskPreview;
  const baseWidgets = [{ id: 'w-transit', type: 'transit_next', title: 'Afgange' }];

  for (const scenarioId of ['bus_train', 'cancellation', 'stale', 'outage', 'no_data', 'long_labels']) {
    const { scenario, tiles } = resolvePreviewTiles(baseWidgets, [], scenarioId);
    assert.equal(scenario.simulated, true);
    assert.equal(tiles.length, 1);
    const tile = tiles[0];
    assert.ok(typeof tile.title === 'string' && tile.title.length > 0);
    assert.ok(typeof tile.value === 'string' && tile.value.length > 0);
    assert.ok(typeof tile.sub === 'string' && tile.sub.length > 0);
    assert.ok(['green', 'amber', 'red', 'neutral'].includes(tile.level));
    if (scenarioId === 'bus_train') assert.match(tile.value, /5C.*B/);
    if (scenarioId === 'cancellation') assert.match(tile.title, /Aflyst/i);
    if (scenarioId === 'stale') assert.match(tile.sub, /forældet/i);
  }
});

test('A7: JarvisHealth.ollama and operations report all local AI failure, cooldown, and recovery states honestly in Danish', async () => {
  const code = await readPublic('view-agents.js');
  const sandbox = { globalThis: {}, Intl, Date, Number, Object, Set, Map, Array, String, RegExp, Math };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);

  const { ollama, operations } = sandbox.JarvisHealth;
  assert.equal(ollama(null).badge, 'Status ukendt');
  assert.equal(ollama({ configured: false }).badge, 'Ikke opsat');
  assert.equal(ollama({ configured: true }).badge, 'Ikke testet');
  assert.equal(ollama({ configured: true, reachable: false }).badge, 'Utilgængelig');
  assert.equal(ollama({ configured: true, reachable: true, modelInstalled: false }).badge, 'Model mangler');
  assert.equal(ollama({ configured: true, reachable: true, modelInstalled: true }).badge, 'Svar ikke verificeret');
  assert.equal(ollama({ configured: true, reachable: true, modelInstalled: true, consecutiveFailures: 2 }).badge, 'Seneste svarforsøg fejlede');
  assert.match(ollama({ configured: true, reachable: true, modelInstalled: true, retryAt: '2026-12-24T12:00:00Z' }).badge, /Pause indtil/);
  assert.equal(ollama({ configured: true, reachable: true, modelInstalled: true, lastSuccessAt: '2026-12-24T11:00:00Z' }).level, 'green');

  const opsText = operations(
    { storage: { ready: true }, host: { availableDiskBytes: 2048 * 1048576, freeMemoryBytes: 1024 * 1048576 }, backup: { result: 'success', lastFinished: '2026-12-24T04:00:00Z' } },
    { chat: { performance: { active: 0, maxConcurrent: 1, minFreeMB: 512, successes: 5, requests: 6, blocked: 1, failures: 0, medianMs: 420 } } },
  );
  assert.match(opsText, /Lager klart/);
  assert.match(opsText, /grænse 1/);
  assert.match(opsText, /5\/6 lykkedes · 1 afvist · 0 fejl · median 420 ms/);
});

test('A6/A7 disposable server: !dagsplan streams without OpenAI key, C20 stale revision rejects 409, recovery-centre reports empty, and logout invalidates cookie', async t => {
  const { spawn } = await import('node:child_process');
  const { createServer } = await import('node:net');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { setTimeout: delay } = await import('node:timers/promises');
  const { syntheticServerEnv } = await import('./helpers/synthetic-env.mjs');

  const appDir = fileURLToPath(new URL('../', import.meta.url));
  const dataDir = await mkdtemp(join(tmpdir(), 'astinus-a7-disposable-'));
  const token = 'a7-synthetic-owner-session-token';
  const sock = createServer();
  await new Promise((yes, no) => { sock.once('error', no); sock.listen(0, '127.0.0.1', yes); });
  const port = sock.address().port;
  await new Promise(done => sock.close(done));
  const origin = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: appDir,
    env: syntheticServerEnv({ dataDir, accessToken: token, port }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  for (const s of [proc.stdout, proc.stderr]) s.on('data', chunk => { log = (log + chunk).slice(-4000); });
  t.after(async () => {
    if (proc.exitCode === null) {
      const closed = new Promise(r => proc.once('exit', r));
      proc.kill();
      await closed;
    }
    await rm(dataDir, { recursive: true, force: true });
  });

  let ready = false;
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${origin}/health`, { signal: AbortSignal.timeout(300) })).ok) { ready = true; break; }
    } catch { /* retry */ }
    await delay(50);
  }
  assert.ok(ready, `Disposable server did not start:\n${log}`);

  // 1. Real cookie login
  const loginRes = await fetch(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(loginRes.status, 200);
  const rawCookie = loginRes.headers.get('set-cookie') || '';
  const cookie = rawCookie.split(';')[0];
  assert.ok(cookie.includes('='), 'Expected HttpOnly session cookie');
  const authHeaders = { Cookie: cookie, 'Content-Type': 'application/json' };

  // 2. A6: !dagsplan over /api/message/stream succeeds with zero OpenAI key
  const streamRes = await fetch(`${origin}/api/message/stream`, {
    method: 'POST',
    headers: { ...authHeaders, Accept: 'text/event-stream' },
    body: JSON.stringify({ message: '!dagsplan' }),
  });
  assert.equal(streamRes.status, 200);
  const sseBody = await streamRes.text();
  assert.match(sseBody, /event: done/);
  assert.match(sseBody, /Dagsplan ·/);

  // 3. A7: C20 paused multi-step plan creation + stale revision 409 conflict
  const createTask = await fetch(`${origin}/api/tasks`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      title: 'A7 syntetisk plan',
      prompt: 'Undersøg syntetisk emne',
      category: 'research',
      activation: 'paused',
      steps: ['Find kilder', 'Opsummér kilder'],
    }),
  });
  assert.equal(createTask.status, 201);
  const { task } = await createTask.json();
  assert.equal(task.status, 'paused');

  const staleStep = await fetch(`${origin}/api/tasks/${encodeURIComponent(task.id)}/step`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ action: 'start', expectedRevision: task.revision + 99 }),
  });
  assert.equal(staleStep.status, 409);

  // 4. A7: C22 Recovery Centre returns honest empty archive state
  const recRes = await fetch(`${origin}/api/recovery-centre`, { headers: { Cookie: cookie } });
  assert.equal(recRes.status, 200);
  const rec = await recRes.json();
  assert.equal(rec.archive, null);
  assert.equal(rec.busy, false);

  // 5. A7: Deterministic logout revokes cookie immediately
  const logoutRes = await fetch(`${origin}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(logoutRes.status, 200);
  const sessAfter = await (await fetch(`${origin}/api/auth/session`, { headers: { Cookie: cookie } })).json();
  assert.equal(sessAfter.authenticated, false);
  const stateAfter = await fetch(`${origin}/api/state?scope=bootstrap`, { headers: { Cookie: cookie } });
  assert.equal(stateAfter.status, 401);
});
