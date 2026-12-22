import { localProvidersOnly, requireCloudProvider } from '../privacy.mjs';
import { evaluateChatPrivacy, runLocalPrivateChat } from '../local-privacy-router.mjs';
import { conversationHistory } from '../conversation-context.mjs';
import {discordDevelopmentReply} from '../codex-bridge.mjs';
import {discordChannelReply} from '../discord-channels.mjs';
import { invokeControlledTool } from '../controlled-tool.mjs';
import { assistantTools, voiceExtraTools, validateAssistantTool } from '../assistant-tools.mjs';
import { secretaryTools, secretaryWrites } from '../secretary-tools.mjs';
import { ProviderControl } from '../provider-control.mjs';
const providerControl = new ProviderControl({ state: {}, transact: async (_keys, fn) => fn(), save: async () => {} });
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { BoundedJobQueue } from '../bounded-queue.mjs';
import { planningTools } from '../planning-tools.mjs';

const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const from = source.indexOf('const mutatingTools = new Set(');
const to = source.indexOf('\nconst discordAudio=', from);
function fixture({ response, save = async () => {}, configured = true, env = {}, local = {} } = {}) {
  const calls = [], effects = [], history = [], queue = new BoundedJobQueue();
  const tool = { type: 'function', name: 'create_collection', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: [] } };
  const handler = async (name, args) => { effects.push({ name, args }); return name === 'search_web' ? { sources: [{ url: 'https://example.org/menu' }] } : name === 'get_maps_link' ? { url: 'https://www.google.com/maps/search/?api=1&query=Test' } : { saved: true }; };
  const result = vm.runInNewContext(source.slice(from, to) + '\n({ processTextMessage, discord, classifyChatFailure })', {
    evaluateChatPrivacy, runLocalPrivateChat, knownSecrets: () => [], securityAudit: { record() {} },
    knowledge: null, documentVault: null, receiptVault: null, ...local,
    localProvidersOnly: () => localProvidersOnly(env), JSON, assistantTools, voiceExtraTools, validateAssistantTool, secretaryTools, secretaryWrites, providerControl, invokeControlledTool,
    conversationHistory, save, mutateV5: async (_keys, change) => change(), state: { history }, process: { env: {} }, validApiKey: configured, planningTools,
    organizerTools: [tool], knowledgeTools: [], homeTools: [],
    instructions: async () => 'Synthetic instructions', outputText: value => value.text || '',
    openaiJson: async (path, options) => { calls.push(structuredClone(options.body)); return response(calls.length, options.body); },
    handleOrganizerTool: handler, handlePlanningTool: handler, handleHomeTool: handler, handleSecretaryTool: handler,
    actionJournal: { invoke: async (call, args, dispatch, channel) => dispatch(call.name, args, { channel }) },
    chatWorkQueue: queue,
    DiscordGateway: class { constructor(options) { this.onMessage = options.onMessage; } },
    discordDevelopmentReply, discordChannelReply, discordChannels:{}, isRecipeCaptureRequest: () => false,
  });
  return { ...result, calls, effects, history, queue };
}
const call = n => ({ type: 'function_call', call_id: 'synthetic-' + n, name: 'create_collection', arguments: '{"title":"synthetic","type":"notes"}' });

for (const channel of ['text', 'discord']) test(`${channel}: a third tool round gets a final answer without replaying completed actions`, async () => {
  const f = fixture({ response: async n => n <= 3 ? { output: [call(n)] } : { output: [], text: 'Tre lokale resultater.' } });
  const answer = channel === 'discord' ? await f.discord.onMessage('Test') : await f.processTextMessage('Test');
  assert.equal(answer, 'Tre lokale resultater.'); assert.equal(f.calls.length, 4); assert.equal(f.effects.length, 3);
  assert.equal(f.calls[3].tool_choice, 'none'); assert.equal(f.history.length, 2);
  assert.equal(f.calls[3].input.filter(item => item.type === 'function_call_output').length, 3);
  assert.ok(f.calls.every(body => body.store === false && body.tools.every(tool => tool.strict === false)));
  const patch = f.calls[0].tools.find(tool => tool.name === 'update_household_day');
  assert.ok(!patch.parameters.required.includes('adults'), 'omitted patch fields must stay optional, not be rewritten as required by an API default');
});

test('a provider rejection before any tool gives a safe actionable cause and no_actions, not an unknown side effect', async () => {
  for (const [status, providerCode, expected] of [[401, '', 'CHAT_API_ACCESS'], [404, 'model_not_found', 'CHAT_MODEL'],
    [429, 'insufficient_quota', 'CHAT_QUOTA'], [429, '', 'CHAT_RATE_LIMIT'], [400, '', 'CHAT_API_REQUEST']]) {
    const f = fixture({ response: async () => { throw Object.assign(new Error('private upstream fragment'), { providerStatus: status, providerCode }); } });
    await assert.rejects(f.processTextMessage('hej'), error => {
      assert.equal(error.chatFailure.code, expected); assert.equal(error.chatFailure.outcome, 'no_actions');
      assert.doesNotMatch(error.chatFailure.message, /private upstream/); return true;
    });
    assert.equal(f.calls.length, 1); assert.equal(f.effects.length, 0); assert.equal(f.history.length, 0);
  }
});

test('failure after an executed tool stays unknown with the provider cause; no automatic retry', async () => {
  const f = fixture({ response: async n => {
    if (n === 1) return { output: [call(n)] };
    throw Object.assign(new Error('private upstream'), { providerStatus: 429 });
  } });
  await assert.rejects(f.processTextMessage('Syntetisk handling'), error => {
    assert.equal(error.chatFailure.outcome, 'unknown'); assert.equal(error.chatFailure.code, 'CHAT_RATE_LIMIT');
    assert.equal(error.unknownOutcome, true); return true;
  });
  assert.equal(f.effects.length, 1); assert.equal(f.calls.length, 2); assert.equal(f.queue.snapshot()[0].state, 'unknown');
});

test('an unexpected tool call in the final text-only response is never dispatched', async () => {
  const f = fixture({ response: async n => ({ output: [call(n)] }) });
  await assert.rejects(f.processTextMessage('Syntetisk lang handling'), error => error.chatFailure.code === 'CHAT_STEP_LIMIT' && error.unknownOutcome);
  assert.equal(f.effects.length, 3); assert.equal(f.calls.length, 4); assert.equal(f.history.length, 0);
});

test('history publication failure cannot be advertised as no_actions', async () => {
  const f = fixture({ response: async () => ({ output: [], text: 'Svar' }), save: async () => { throw new Error('disk'); } });
  await assert.rejects(f.processTextMessage('hej'), error => error.chatFailure.outcome === 'unknown');
  assert.equal(f.calls.length, 1); assert.equal(f.queue.snapshot()[0].state, 'unknown');
});

test('OpenAI transport preserves error status/code for classification without exposing the API body publicly', async () => {
  const begin = source.indexOf('async function openaiJson('), end = source.indexOf('\nasync function backgroundResearch(', begin);
  const openaiJson = vm.runInNewContext(source.slice(begin, end) + '\nopenaiJson', {
    requireCloudProvider: () => requireCloudProvider({}),
    fetch: async () => ({ ok: false, status: 429, json: async () => ({ error: { code: 'insufficient_quota', message: 'synthetic private API fragment' } }) }),
    providerControl, AbortSignal, apiKey: 'synthetic', knownSecrets: () => [], redactSecrets: value => value,
  });
  const f = fixture();
  await assert.rejects(openaiJson('/responses'), error => {
    assert.equal(error.providerStatus, 429); assert.equal(error.providerCode, 'insufficient_quota');
    const safe = f.classifyChatFailure(error).chatFailure;
    assert.equal(safe.code, 'CHAT_QUOTA'); assert.doesNotMatch(JSON.stringify(safe), /synthetic private/); return true;
  });
});

for (const channel of ['text', 'discord']) test(`${channel}: restaurant research and Maps tools dispatch through the shared conversation`, async () => {
  const names = ['search_web', 'get_maps_link'];
  const args = [{ query: 'Restaurant test København menu' }, { name: 'Test', address: 'Testvej 1, København' }];
  const f = fixture({ response: async n => n <= 2 ? { output: [{ type: 'function_call', call_id: 'research-' + n, name: names[n-1], arguments: JSON.stringify(args[n-1]) }] } : { output: [], text: 'Kort resumé uden links fra modellen.' } });
  const answer = channel === 'discord' ? await f.discord.onMessage('Undersøg restauranten') : await f.processTextMessage('Undersøg restauranten');
  assert.match(answer, /https:\/\/example.org/);
  assert.match(answer, /https:\/\/www.google.com\/maps/);
  assert.deepEqual(f.effects.map(e => e.name), names);
  assert.equal(f.calls[2].input.filter(item => item.type === 'function_call_output').length, 2);
});

test('web resumes an owner DM using the previous turn and guild chat stays separate', async () => {
  const f = fixture({ response: async () => ({ output: [], text: 'Weekendlisten er gemt.' }) });
  await f.discord.onMessage('Gem weekendlisten', { ownerId:'owner', channelId:'dm', guildId:'' });
  await f.processTextMessage('Hvad står der på listen?');
  assert.equal(f.calls[1].input[1].content, 'Weekendlisten er gemt.');
  await f.discord.onMessage('Hej', { ownerId:'owner', channelId:'kanal', guildId:'server' });
  assert.equal(f.calls[2].input.length, 1);
});

test('direct OpenAI transport rechecks local-only mode before fetch', async () => {
  const begin = source.indexOf('async function rawOpenaiFetch(');
  const end = source.indexOf('\nasync function rawOpenaiJson(', begin);
  let calls = 0;
  const env = { ASTINUS_PRIVACY_MODE: 'local_only' };
  const send = vm.runInNewContext(source.slice(begin, end) + '\nrawOpenaiFetch', {
    requireCloudProvider: () => requireCloudProvider(env),
    fetch: async (_, init) => {
      calls++;
      assert.equal(init.redirect, 'error');
      return { ok: true, json: async () => ({}) };
    },
    AbortSignal, apiKey: 'fixture',
  });
  await assert.rejects(send('/responses'), { code: 'LOCAL_ONLY_BLOCKED' });
  assert.equal(calls, 0);
  delete env.ASTINUS_PRIVACY_MODE;
  await send('/responses');
  assert.equal(calls, 1);
});

test('C2 Discord local guild chat cannot retrieve the owner’s private context', async () => {
  const prompts = [];
  const f = fixture({ env: { ASTINUS_PRIVACY_MODE: 'local_only' }, local: {
    knowledge: { retrieve: async () => ({ matches: [{ label: 'private', text: 'owner-memory' }] }) },
    documentVault: { search: () => ({ matches: [{ title: 'private', excerpt: 'owner-document' }] }) },
    receiptVault: { search: () => ({ receipts: [{ itemTitle: 'owner-receipt' }] }) },
    ollamaClient: { status: () => ({ configured: true }), summarize: async ({ prompt }) => {
      prompts.push(prompt);
      return { model: 'offline', text: 'Svar' };
    } },
  } });
  await f.discord.onMessage('dokument og kvittering', { guildId: 'guild', channelId: 'public' });
  await f.discord.onMessage('!lokal dokument og kvittering', { channelId: 'dm' });
  assert.equal(prompts.length, 2);
  for (const item of ['owner-memory', 'owner-document', 'owner-receipt']) {
    assert.ok(!prompts[0].includes(item));
    assert.ok(prompts[1].includes(item));
  }
  assert.equal(f.calls.length, 0);
});

test('C2 Discord provider failure keeps content out of history, queue errors and audit', async () => {
  const audit = [];
  let attempts = 0;
  const f = fixture({ local: {
    securityAudit: { record: (...args) => audit.push(args) },
    ollamaClient: { status: () => ({ configured: true }), summarize: async () => {
      attempts++;
      throw Error('private-fixture-body');
    } },
  } });
  await assert.rejects(f.discord.onMessage('  !privat private-fixture-body'), error => {
    assert.equal(error.code, 'LOCAL_PRIVACY_UNAVAILABLE');
    assert.doesNotMatch(error.message + error.chatFailure.message, /private-fixture-body/);
    return true;
  });
  assert.equal(attempts, 1);
  assert.equal(f.calls.length + f.history.length, 0);
  assert.ok(audit.length);
  assert.doesNotMatch(JSON.stringify([audit, f.queue.snapshot()]), /private-fixture-body/);
});

test('C2 a queued cloud chat stops if privacy tightens before dispatch', async () => {
  const env = {};
  const f = fixture({ env, response: async () => ({ output: [], text: 'unexpected' }) });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const blocker = f.queue.enqueue('synthetic', () => gate);
  const pending = f.processTextMessage('ventende besked');
  env.ASTINUS_EMAIL_PRIVACY_MODE = 'local_only';
  release();
  await blocker.promise;
  await assert.rejects(pending);
  assert.equal(f.calls.length + f.history.length + f.effects.length, 0);
});
