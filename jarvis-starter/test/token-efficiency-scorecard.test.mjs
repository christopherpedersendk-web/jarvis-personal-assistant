import { localProvidersOnly } from '../privacy.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderControl } from '../provider-control.mjs';
import { runScorecard } from '../scripts/token-efficiency-scorecard.mjs';

test('ProviderControl records cachedInputTokens when reported and keeps null when unavailable', async () => {
  const state = {};
  const control = new ProviderControl({ state, transact: async (_k, fn) => fn(), save: async () => {} });
  const id1 = await control.reserve({ model: 'gpt-4.1-mini', max_output_tokens: 100 });
  await control.settle(id1, { id: 'resp_1', usage: { input_tokens: 500, output_tokens: 40, input_tokens_details: { cached_tokens: 320 } } }, 'completed');
  const id2 = await control.reserve({ model: 'gpt-4.1-mini', max_output_tokens: 100 });
  await control.settle(id2, { id: 'resp_2', usage: { input_tokens: 200, output_tokens: 20 } }, 'completed');
  const recent = control.snapshot().recent;
  assert.equal(recent[0].cachedInputTokens, 320);
  assert.equal(recent[1].cachedInputTokens, null);
});

test('Token-efficiency scorecard passes all 6 Danish journeys and 3 acceptance checks', async () => {
  const report = await runScorecard();
  assert.equal(report.summary.journeysPassed, 6);
  assert.equal(report.summary.checksPassed, 3);
  assert.equal(report.summary.medianSimpleInputTokens, 'unknown');
  assert.equal(report.summary.medianSimpleCostUsd, 'unknown');

  // Phase 2: final text-only round sends 0 tool definitions (2 bytes "[]")
  const c3 = report.checks.find(c => c.id === 'C3_final_round_no_tools');
  assert.equal(c3.round3ToolCount, 0);
  assert.equal(c3.round3ToolBytes, 2);

  // Phase 2: "Vis min indkøbsliste" stays on fast model across read-only follow-up rounds
  const c1 = report.checks.find(c => c.id === 'C1_simple_list_read');
  assert.ok(c1.models.every(m => m === 'gpt-4.1-mini'), `expected all fast model rounds, got ${c1.models.join(', ')}`);

  // Phase 2: mutating follow-ups (J3 stop task, J6 grocery proposal) escalate after write
  const j3 = report.journeys.find(j => j.id === 'J3_stop_task');
  assert.equal(j3.models.at(-1), 'gpt-6.1-sol');
  const j5 = report.journeys.find(j => j.id === 'J5_compare_meal_plan_partial_failure');
  assert.ok(j5.models.every(m => m === 'gpt-6.1-sol'));
});

test('Failed read-only lookup escalates follow-up to primary model and returns honest failure', async () => {
  const { readFile } = await import('node:fs/promises');
  const vm = await import('node:vm');
  const { BoundedJobQueue } = await import('../bounded-queue.mjs');
  const { conversationHistory } = await import('../conversation-context.mjs');
  const { invokeControlledTool } = await import('../controlled-tool.mjs');
  const { assistantTools, homeTools, liveTools, voiceExtraTools, validateAssistantTool } = await import('../assistant-tools.mjs');
  const { secretaryTools, secretaryWrites } = await import('../secretary-tools.mjs');
  const { planningTools } = await import('../planning-tools.mjs');

  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const from = source.indexOf('const mutatingTools = new Set(');
  const to = source.indexOf('\nconst discordAudio=', from);
  const calls = [];
  const state = { history: [] };
  const control = new ProviderControl({ state, transact: async (_k, fn) => fn(), save: async () => {} });
  const env = { OPENAI_TEXT_MODEL: 'gpt-6.1-sol', OPENAI_FAST_MODEL: 'gpt-4.1-mini' };

  const ctx = vm.runInNewContext(source.slice(from, to) + '\n({ processTextMessage })', {
    localProvidersOnly: () => localProvidersOnly(env),
    JSON, Buffer, Array, Set, Map, Object, String, Number, Boolean, RegExp, Date, Error, Math,
    assistantTools, voiceExtraTools, validateAssistantTool, secretaryTools, secretaryWrites, homeTools, liveTools, planningTools,
    providerControl: control, invokeControlledTool, conversationHistory, save: async () => {}, mutateV5: async (_k, fn) => fn(),
    state, process: { env }, validApiKey: true, organizerTools: [], knowledgeTools: [],
    instructions: async () => 'Synthetic', outputText: v => v.text || '',
    openaiJson: async (_p, opts) => {
      calls.push(structuredClone(opts.body));
      if (calls.length === 1) return { output: [{ type: 'function_call', call_id: 'fail-1', name: 'list_collections', arguments: '{}' }] };
      const toolOut = JSON.parse(opts.body.input.findLast(x => x.type === 'function_call_output').output);
      assert.equal(toolOut.ok, false);
      return { output: [], text: `Kunne ikke hente listen: ${toolOut.error}` };
    },
    handleOrganizerTool: async () => { throw new Error('Lageret svarede ikke'); },
    handlePlanningTool: async () => ({}), handleHomeTool: async () => ({}), handleSecretaryTool: async () => ({}), handleLiveTool: async () => ({}),
    actionJournal: { invoke: async (c, a, d, ch) => d(c.name, a, { channel: ch }) },
    chatWorkQueue: new BoundedJobQueue(),
    DiscordGateway: class { constructor() {} }, discordDevelopmentReply: async () => null, discordChannelReply: async () => null, discordChannels: {}, isRecipeCaptureRequest: () => false,
  });

  const answer = await ctx.processTextMessage('Vis min indkøbsliste');
  assert.match(answer, /Lageret svarede ikke/);
  assert.equal(calls[0].model, 'gpt-4.1-mini');
  assert.equal(calls[0].tools.length, 5, 'initial simple list lookup uses narrow 5-tool pilot set');
  assert.equal(calls[1].model, 'gpt-6.1-sol', 'failed lookup must escalate follow-up to primary model');
  assert.equal(calls[1].tools.length, assistantTools.length, 'failed lookup must widen back to full authorized tool set');
});

test('Phase 3 narrow-tool pilot narrows saved-list & task-status intents and falls back to full set when uncertain or multi-domain', async () => {
  const report = await runScorecard();
  const j1FollowUp = report.journeys.find(j => j.id === 'J1_discord_dm_to_web_list').followUpTurn;
  const j2 = report.journeys.find(j => j.id === 'J2_task_status');
  const j3 = report.journeys.find(j => j.id === 'J3_stop_task');
  const j4 = report.journeys.find(j => j.id === 'J4_task_failure_explanation');
  const j5 = report.journeys.find(j => j.id === 'J5_compare_meal_plan_partial_failure');
  const c1 = report.checks.find(c => c.id === 'C1_simple_list_read');
  const c2 = report.checks.find(c => c.id === 'C2_multi_domain_meal_and_list');

  // Narrow pilot intents
  assert.deepEqual(j1FollowUp.toolCountsPerRound, [5, 5, 5]);
  assert.deepEqual(c1.toolCountsPerRound, [5, 5, 5]);
  assert.deepEqual(j2.toolCountsPerRound, [4, 4]);
  assert.deepEqual(j4.toolCountsPerRound, [4, 4]);

  const { readFile } = await import('node:fs/promises');
  const vm = await import('node:vm');
  const { assistantTools } = await import('../assistant-tools.mjs');
  const fullToolCount = assistantTools.length;

  // Multi-domain, write, and complex intents keep full authorized catalog
  assert.equal(c2.toolCountsPerRound[0], fullToolCount);
  assert.equal(j3.toolCountsPerRound[0], fullToolCount);
  assert.equal(j5.toolCountsPerRound[0], fullToolCount);

  // Ambiguous anaphoric follow-up WITHOUT list context in history falls back to full tool set
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const from = source.indexOf('const COMPLEX_PROMPT_PATTERN =');
  const to = source.indexOf('\nasync function textReply(', from);
  const { selectChatTools } = vm.runInNewContext(source.slice(from, to) + '\n({ selectChatTools })', { assistantTools });

  const ambiguous = selectChatTools({ message: 'Hvad står der på den?', history: [], allTools: assistantTools, round: 0 });
  assert.equal(ambiguous.intent, 'full_default');
  assert.equal(ambiguous.tools.length, fullToolCount);

  const spanning = selectChatTools({ message: 'Vis min indkøbsliste og mine opgaver', history: [], allTools: assistantTools, round: 0 });
  assert.equal(spanning.intent, 'full_default');
  assert.equal(spanning.tools.length, fullToolCount);
});

test('Explicit chat escalation (!stor / brug stor model) scales to larger model from round 0 and widens to full tool set', async () => {
  const { readFile } = await import('node:fs/promises');
  const vm = await import('node:vm');
  const { assistantTools } = await import('../assistant-tools.mjs');
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const from = source.indexOf('const COMPLEX_PROMPT_PATTERN =');
  const to = source.indexOf('\nasync function textReply(', from);
  const { selectChatModel, selectChatTools } = vm.runInNewContext(source.slice(from, to) + '\n({ selectChatModel, selectChatTools })', { assistantTools });

  const env = { OPENAI_FAST_MODEL: 'gpt-4.1-mini', OPENAI_TEXT_MODEL: 'gpt-6.1-sol', OPENAI_ESCALATION_MODEL: 'gpt-6.1-pro' };
  const byPrefix = selectChatModel({ message: '!stor Vis min indkøbsliste', round: 0, env });
  assert.equal(byPrefix.explicitEscalation, true);
  assert.equal(byPrefix.selectedModel, 'gpt-6.1-pro');

  const byPhrase = selectChatModel({ message: 'Brug den store model til at tjekke opgaven', round: 0, env: { OPENAI_FAST_MODEL: 'gpt-4.1-mini', OPENAI_TEXT_MODEL: 'gpt-6.1-sol' } });
  assert.equal(byPhrase.explicitEscalation, true);
  assert.equal(byPhrase.selectedModel, 'gpt-6.1-sol');

  const toolsEscalated = selectChatTools({ message: '!stor Vis min indkøbsliste', history: [], allTools: assistantTools, round: 0 });
  assert.equal(toolsEscalated.intent, 'full_default');
  assert.equal(toolsEscalated.tools.length, assistantTools.length);
});

test('ProviderControl.isStopped() reflects emergency stop state so background monitors halt cleanly', async () => {
  const state = {};
  const control = new ProviderControl({ state, transact: async (_k, fn) => fn(), save: async () => {} });
  assert.equal(control.isStopped(), false);
  await control.stop(true);
  assert.equal(control.isStopped(), true);
  await control.stop(false);
  assert.equal(control.isStopped(), false);
});



