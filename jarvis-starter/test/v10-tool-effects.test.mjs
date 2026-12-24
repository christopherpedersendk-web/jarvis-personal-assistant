import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { ActionJournal } from '../action-journal.mjs';
import { invokeControlledTool } from '../controlled-tool.mjs';
import { ProviderControl } from '../provider-control.mjs';
import { createJobTransitions } from '../job-state-transition.mjs';
import { assistantTools, homeTools, liveTools, voiceExtraTools, validateAssistantTool } from '../assistant-tools.mjs';
import { secretaryTools, secretaryWrites } from '../secretary-tools.mjs';
import { planningTools } from '../planning-tools.mjs';
import { createVoiceExtraToolHandler } from '../server-tool-dispatch.mjs';
import { createAssistantRoutes } from '../routes/assistant.mjs';

const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const mutatingTools = vm.runInNewContext(source.match(/const mutatingTools = (new Set\(\[[\s\S]*?\]\));/)[1], { secretaryWrites });
const effects = ['delegate_agent_task', 'run_agent_collaboration', 'propose_flow_media',
  'github_hub_propose_issue', 'github_hub_propose_comment', 'import_external_agent_notes', 'sync_email_triage'];

function fixture(save = async () => {}) {
  const state = {};
  const deps = { state, save, transact: createJobTransitions(state) };
  const journal = new ActionJournal(deps), control = new ProviderControl(deps);
  const scope = control.scope();
  const calls = [];
  const invoke = (name, id = name, channel = 'discord', activeScope = scope) => control.run(() => invokeControlledTool({
    control, journal, mutatingTools, channel, call: { name, call_id: id }, args: {},
    handler: async tool => { calls.push(tool); return { task: { id: 'synthetic' } }; },
  }), activeScope);
  return { state, calls, invoke, control };
}

test('C24 registered effects use durable admission and duplicate call IDs do not dispatch twice', async () => {
  for (const name of effects) {
    assert.ok(assistantTools.some(tool => tool.name === name), name);
    const f = fixture();
    await f.invoke(name);
    assert.equal((await f.invoke(name)).alreadyRecorded, true, name);
    assert.deepEqual(f.calls, [name]);
    assert.equal(f.state.actionJournal[0].status, 'completed');
  }
});

test('C24 both public research entry points fence effects for the current request while allowing reads', async () => {
  for (const entry of ['search_web', 'run_openclaw_skill']) {
    const f = fixture();
    await f.invoke(entry);
    for (const name of effects) await assert.rejects(f.invoke(name), { code: 'RESEARCH_READ_ONLY', noActionTaken: true });
    await f.invoke('list_pending_approvals');
    assert.deepEqual(f.calls, [entry, 'list_pending_approvals']);
    assert.equal(f.state.actionJournal.length, 0);
    await f.invoke('sync_email_triage', 'fresh', 'discord', f.control.scope());
    assert.equal(f.calls.at(-1), 'sync_email_triage');
  }
});

test('C24 stop during admission prevents dispatch and deferred controls remain unavailable', async () => {
  let f;
  f = fixture(async () => { f.state.providerControl = { stopped: false, generation: 2 }; });
  await assert.rejects(f.invoke('delegate_agent_task'), { code: 'ASSISTANT_STOPPED' });
  assert.equal(f.state.actionJournal[0].status, 'failed');
  assert.deepEqual(f.calls, []);
  for (const name of ['set_hue_light', 'sonos_control', 'develop_code_project'])
    assert.throws(() => validateAssistantTool(name, {}), { noActionTaken: true });
});

test('C24 existing realtime leases cannot dispatch tools after switching to local-only', async t => {
  const prior = process.env.ASTINUS_PRIVACY_MODE;
  t.after(() => {
    if (prior === undefined) delete process.env.ASTINUS_PRIVACY_MODE;
    else process.env.ASTINUS_PRIVACY_MODE = prior;
  });
  const f = fixture();
  let invoked = 0;
  const route = createAssistantRoutes({
    json: (res, status, value) => Object.assign(res, { status, value }),
    bodyJson: async () => ({ leaseId: 'old', callId: 'call', name: 'list_collections', args: {} }),
    tokenDigest: Buffer.alloc(32), voiceSessions: { authorize: () => f.control.scope() },
    providerControl: f.control,
    resolveToolHandler: () => assert.fail('Lease should be rejected before tool selection'),
    invokeToolWithJournal: async () => { invoked++; return {}; },
  });
  process.env.ASTINUS_PRIVACY_MODE = 'local_only';
  for (const path of ['/api/voice/tool', '/api/assistant/tool']) {
    const res = {};
    await route({ method: 'POST' }, res, path);
    assert.equal(res.status, 409);
    assert.match(res.value.error, /local_only/);
  }
  assert.equal(invoked, 0);
});

test('C24 approval lookup is owner-only and identifies the separate Agent Hub status tool', async () => {
  const state = { approvals: [{ id: 'one', title: 'Review', status: 'pending' }] };
  const { decisionFeed } = await import('../owner-review.mjs');
  const ctx = { state, decisionFeed };
  vm.runInNewContext(source.slice(source.indexOf('async function handleLiveTool('), source.indexOf('const handleOrganizerTool =')), ctx);
  const call = scope => ctx.handleLiveTool('list_pending_approvals', {}, { scope });
  await assert.rejects(call('guild:test'), { noActionTaken: true });
  const result = await call('owner');
  assert.equal(result.pendingCount, 1);
  assert.equal(result.selfApprovalAllowed, false);
  assert.equal(state.approvals[0].status, 'pending');
  assert.match(result.note, /get_agent_task_status/);
  assert.match(validateAssistantTool('list_pending_approvals', {}).description, /get_agent_task_status/);
});

test('C24 privacy changes during durable admission leave no handler effects', async t => {
  const prior = process.env.ASTINUS_PRIVACY_MODE;
  t.after(() => {
    if (prior === undefined) delete process.env.ASTINUS_PRIVACY_MODE;
    else process.env.ASTINUS_PRIVACY_MODE = prior;
  });
  const f = fixture(async () => { process.env.ASTINUS_PRIVACY_MODE = 'local_only'; });
  await assert.rejects(f.invoke('github_hub_propose_issue'), { code: 'LOCAL_ONLY_BLOCKED', noActionTaken: true });
  assert.deepEqual(f.calls, []);
  assert.equal(f.state.actionJournal[0].status, 'failed');
});

test('C24 discovery uses configured transit and enabled peers without disclosing connection details or full task data', async () => {
  const snapshot = {
    peers: [{ id: 'one', name: 'Test', enabled: true, tokenPrefix: 'private-marker', endpointUrl: 'private-marker' },
      { id: 'two', enabled: false }],
    tasks: [{ id: 'job', status: 'waiting_approval', instructions: 'private-marker', handoffContext: 'private-marker' }],
    pendingApprovals: [{ id: 'job', mediaRequest: { prompt: 'private-marker' } }],
  };
  const ctx = { state: {}, process: { env: {} }, agentHub: { snapshot: () => snapshot },
    rejseplanenClient: { status: () => ({ configured: true, movia: true, defaultStopQuery: 'private-marker' }) } };
  vm.runInNewContext(source.slice(source.indexOf('async function handleLiveTool('), source.indexOf('const handleOrganizerTool =')), ctx);
  const discover = async () => (await ctx.handleLiveTool('discover_capabilities', {}, { scope: 'owner' })).capabilities;
  const caps = await discover();
  assert.equal(caps.agentHub.connectedAgentsCount, 1);
  assert.equal(caps.agentHub.pendingApprovalsCount, 1);
  assert.equal(caps.moviaAndCalendar.moviaConfigured, true);
  assert.equal(caps.moviaAndCalendar.transitConfigured, true);
  assert.equal(caps.moviaAndCalendar.boundary, 'read_only');
  assert.doesNotMatch(JSON.stringify(caps), /private-marker/);
  const list = await ctx.handleLiveTool('list_connected_agents', {}, { scope: 'owner' });
  assert.equal(list.peers[0].id, 'one');
  assert.equal(list.tasks[0].id, 'job');
  assert.doesNotMatch(JSON.stringify(list), /private-marker|tokenPrefix|endpointUrl/);
  await assert.rejects(ctx.handleLiveTool('list_connected_agents', {}, { scope: 'guild:x' }), { noActionTaken: true });
  ctx.process.env.REJSEPLANEN_API_KEY = 'synthetic';
  ctx.rejseplanenClient.status = () => ({ configured: true });
  assert.equal((await discover()).moviaAndCalendar.moviaConfigured, false);
  assert.equal((await discover()).moviaAndCalendar.transitConfigured, true);
});

test('C24 Discord owner DM and guild text reach distinct scopes and guild captures do not mutate', async () => {
  const start = source.indexOf('onMessage: async (message, metadata = {}) => {');
  const end = source.indexOf('\n} });', start);
  assert.ok(start > 0 && end > start);
  const none = () => null;
  const ctx = { discordDevelopmentReply: none, codexBridge: {}, handleMasterMessage: none,
    discordChannelReply: none, discordChannels: {}, isRecipeCaptureRequest: () => false,
    isQuickCaptureRequest: message => message === 'capture',
    processTextMessage: (_, channel, scope) => [channel, scope].join('/') };
  const receive = vm.runInNewContext('({' + source.slice(start, end) + '}}).onMessage', ctx);
  assert.equal(await receive('Hej', { channelId: 'dm' }), 'discord/owner');
  const shared = { channelId: 'room', guildId: 'shared' };
  assert.equal(await receive('Hej', shared), 'discord/guild:room');
  assert.match(await receive('capture', shared), /privat besked/);
  assert.match(await receive('!beslutninger', shared), /privat besked/);
});

test('C24 direct and deadline notifications report actual channel outcomes with one web push each', async () => {
  const { createSecretaryToolHandler } = await import('../secretary-tools.mjs');
  const sent = [], state = { settings: { discordAlertsEnabled: true } };
  const ctx = { state, webPush: { sendAll: async value => { sent.push(value); return { sent: 1, failed: 0 }; } },
    discord: { notifyOwner: async () => true } };
  vm.runInNewContext(source.slice(source.indexOf('function notifyApprovalPush('), source.indexOf('const reminders = new ProactiveReminders')), ctx);
  const handler = createSecretaryToolHandler({ webPush: ctx.webPush, notifyDiscord: ctx.notifyDiscord,
    getHouseholdAutomation: () => ({ ingestEmailDeadlines: async () => ({ added: ['test'] }),
      checkDeadlineReminders: async () => ({ triggered: 0 }) }) });
  const reply = await handler('send_owner_notification', { title: 'Test', message: 'Test', url: '//invalid.example' });
  assert.equal(reply.channels.webPush.sent, 1);
  assert.equal(reply.channels.inbox, false);
  assert.equal(reply.channels.discord, true);
  assert.equal(sent[0].url, '/?view=home');
  state.settings.discordAlertsEnabled = false;
  const deadline = await handler('add_danish_deadline', { title: 'Frist', dueDate: '2027-01-19', notifyNow: true });
  assert.equal(deadline.immediatePush.webPush.sent, 1);
  assert.equal(deadline.immediatePush.discord, false);
  assert.equal(sent.length, 2);
});

test('C24 absent or uncertain delivery never claims a successful owner notification', async () => {
  const { createSecretaryToolHandler } = await import('../secretary-tools.mjs');
  const input = { title: 'Test', message: 'Test' };
  const absent = await createSecretaryToolHandler({})('send_owner_notification', input);
  assert.equal(absent.ok, false);
  assert.equal(absent.channels.discord, false);
  const unsure = await createSecretaryToolHandler({
    webPush: { sendAll: async () => ({ sent: 0, failed: 1, uncertain: true }) },
    notifyDiscord: async () => { throw Error('private-error'); },
  })('send_owner_notification', input);
  assert.equal(unsure.outcome, 'unknown');
  assert.equal(unsure.ok, false);
  assert.doesNotMatch(JSON.stringify(unsure), /private-error/);
});

test('C24 registered tools have unique names and each live definition has a dispatcher case', () => {
  const cases = source.slice(source.indexOf('async function handleLiveTool('), source.indexOf('const handleOrganizerTool ='));
  const names = new Set(assistantTools.map(t => t.name));
  assert.equal(names.size, assistantTools.length);
  for (const { name } of liveTools) {
    assert.ok(names.has(name), name);
    assert.ok(cases.includes("case '" + name + "'"), name);
  }
});

test('C24 revoked notification permission prevents every delivery adapter', async () => {
  const { createSecretaryToolHandler } = await import('../secretary-tools.mjs');
  let calls = 0;
  const send = async () => { calls++; };
  const handler = createSecretaryToolHandler({ canNotify: () => false,
    webPush: { sendAll: send }, notifyDiscord: send, secretary: { addInbox: send } });
  const result = await handler('send_owner_notification', { title: 'Test', message: 'Test' });
  assert.equal(calls, 0);
  assert.equal(result.ok, false);
});

test('one tool resolver validates arguments and preserves each handler and live scope', async () => {
  const handlers = {
    handleSecretaryTool: () => 'secretary',
    handlePlanningTool: () => 'planning',
    handleOrganizerTool: () => 'organizer',
    handleLiveTool: (_, args, { scope }) => scope,
    handleVoiceExtraTool: createVoiceExtraToolHandler({ taskEngine: { create: async input => input } }),
  };
  const ctx = { ...handlers, validateAssistantTool, voiceExtraTools, homeTools, liveTools, secretaryTools, planningTools };
  vm.runInNewContext(source.slice(source.indexOf('function resolveToolHandler('), source.indexOf('async function invokeToolWithJournal(')), ctx);
  const resolve = ctx.resolveToolHandler;
  for (const [name, family] of [['list_personal_tasks', 'secretary'], ['list_meal_plans', 'planning'], ['list_collections', 'organizer']]) {
    for (const voice of [true, false]) assert.equal(resolve(name, {}, { voice })(name, {}), family);
  }
  const live = 'list_pending_approvals';
  assert.equal(resolve(live, {}, { scope: 'guild:fixture' })(live, {}), 'guild:fixture');
  assert.equal(resolve(live, {}, { voice: true })(live, {}), 'owner');
  const job = 'create_research_task', args = { title: 'Eksempel', prompt: 'Læs' };
  assert.throws(() => resolve(job, args), { noActionTaken: true });
  assert.throws(() => resolve(job, { ...args, activation: 'scheduled' }, { voice: true }), { noActionTaken: true });
  const result = await resolve(job, args, { voice: true })(job, args);
  assert.equal(result.task.activation, 'paused');
  for (const name of ['constructor', 'unknown', 'set_hue_light', 'develop_code_project']) {
    assert.throws(() => resolve(name, {}, { voice: true }), { noActionTaken: true });
  }
});

test('V10-D1 every live definition rejects shared or missing scope before inspecting input', async () => {
  const ctx = {};
  vm.runInNewContext(source.slice(source.indexOf('async function handleLiveTool('), source.indexOf('const handleOrganizerTool =')), ctx);
  const args = new Proxy({}, { get: () => assert.fail('Arguments accessed before owner check') });
  for (const { name } of liveTools) {
    for (const context of [{ scope: 'guild:fixture' }, {}]) {
      await assert.rejects(ctx.handleLiveTool(name, args, context), { noActionTaken: true, status: 403 }, name);
    }
  }
});

test('V10-D4 per-message privacy admits only local owner review reads in JSON and SSE', async () => {
  for (const path of ['/api/message', '/api/message/stream']) {
    const direct = [], privateMessages = [];
    const route = createAssistantRoutes({
      json() {}, bodyJson: req => req.body, headers: value => value,
      knownSecrets: () => [], redactSecrets: value => value,
      handleMasterMessage: (message, metadata) => {
        assert.equal(metadata.ownerId, 'web-owner');
        assert.equal(metadata.guildId, '');
        direct.push(message);
        return 'local';
      },
      processTextMessage: (message, channel, scope, options) => {
        assert.equal(options.privateLocal, true);
        privateMessages.push(message);
        return 'private';
      },
      logError: (_, error) => { throw error; },
    });
    const reads = ['!beslutninger', '!opfølg', '!opfølg 2'];
    const other = ['!opfølg ny 2 Test', '!agent status', '!web læs test', '!stamdata gem test'];
    for (const message of [...reads, ...other]) {
      await route({ method: 'POST', body: { message, privateLocal: true } }, { writeHead() {}, write() {}, end() {} }, path);
    }
    assert.deepEqual(direct, reads);
    assert.deepEqual(privateMessages, other);
  }
});

test('10.0.2 mail-isolated web dispatch checks scope and policy again after journal admission', async t => {
  for (const key of ['ASTINUS_EMAIL_PRIVACY_MODE', 'ASTINUS_PRIVACY_MODE']) {
    const prior = process.env[key];
    delete process.env[key];
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  process.env.ASTINUS_EMAIL_PRIVACY_MODE = 'local_only';
  let calls = 0;
  const { control } = fixture();
  const invoke = (name, channel = 'text', isolatedWeb = true) => control.run(() => invokeControlledTool({
    control, mutatingTools, channel, isolatedWeb, call: { name }, args: {},
    handler: () => { calls++; return {}; },
    journal: { invoke(call, args, handler) {
      process.env.ASTINUS_PRIVACY_MODE = 'local_only';
      return handler(call.name, args);
    } },
  }), control.scope());
  await invoke('list_grocery_offers');
  for (const name of ['read_email', 'search_emails', 'search_conversation_archive', 'call_mcp_tool', 'new_unknown_tool'])
    await assert.rejects(invoke(name), { noActionTaken: true });
  await assert.rejects(invoke('list_grocery_offers', 'discord'), { noActionTaken: true });
  await assert.rejects(invoke('list_grocery_offers', 'text', false), { code: 'LOCAL_ONLY_BLOCKED' });
  await assert.rejects(invoke('propose_grocery_cart'), { code: 'LOCAL_ONLY_BLOCKED' });
  await assert.rejects(invoke('list_grocery_offers'), { code: 'LOCAL_ONLY_BLOCKED' });
  assert.equal(calls, 1);
});
