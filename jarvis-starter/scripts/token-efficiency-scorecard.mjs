// Repeatable 6-journey Danish token-efficiency scorecard against the real
// server.mjs conversation loop and local domain services (disposable data,
// simulated retailer accounts, zero live user credentials).
import { localProvidersOnly } from '../privacy.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BoundedJobQueue } from '../bounded-queue.mjs';
import { conversationHistory } from '../conversation-context.mjs';
import { invokeControlledTool } from '../controlled-tool.mjs';
import { assistantTools, homeTools, liveTools, voiceExtraTools, validateAssistantTool } from '../assistant-tools.mjs';
import { secretaryTools, secretaryWrites, createSecretaryToolHandler } from '../secretary-tools.mjs';
import { planningTools } from '../planning-tools.mjs';
import { ProviderControl } from '../provider-control.mjs';
import { OrganizerCore } from '../organizer-core.mjs';
import { PersonalTasks } from '../personal-tasks.mjs';
import { FollowUpCases } from '../follow-up-cases.mjs';
import { GroceryMcpService } from '../grocery-mcp-connector.mjs';
import { discordDevelopmentReply } from '../codex-bridge.mjs';
import { discordChannelReply } from '../discord-channels.mjs';

const starterRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = dirname(starterRoot);

function gitRev(args) {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

function median(values) {
  const nums = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return 'unknown';
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : Math.round((nums[mid - 1] + nums[mid]) / 2);
}

async function createChatHarness({ serverSource, state, responsePlan, simulatedTasks, groceryMcp, env = {} }) {
  const calls = [];
  const toolLog = [];
  const queue = new BoundedJobQueue();
  const save = async () => {};
  const transact = async (_keys, fn) => fn();
  const providerControl = new ProviderControl({ state, transact, save, env });
  const organizer = new OrganizerCore({ state, save });
  const personalTasks = new PersonalTasks({ state, save });
  const followUps = new FollowUpCases({ state, save });

  const taskEngineStub = {
    list: () => simulatedTasks.map(t => ({ ...t })),
    get: id => simulatedTasks.find(t => t.id === id) || null,
    stop: id => {
      const target = simulatedTasks.find(t => t.id === id);
      if (!target) throw new Error('Opgaven findes ikke.');
      if (target.status === 'stopped') return { ...target, alreadyStopped: true };
      target.status = 'stopped';
      target.stopCount = (target.stopCount || 0) + 1;
      return { ...target };
    },
    startNow: async id => ({ task: simulatedTasks.find(t => t.id === id), accepted: true }),
  };

  const baseSecretaryHandler = createSecretaryToolHandler({
    personalTasks,
    followUps,
    transact,
    state,
    taskEngine: taskEngineStub,
    proposeBrowser: async () => ({ proposed: true }),
    searchWeb: async () => ({ sources: [] }),
  });

  const handleOrganizerTool = async (name, args) => {
    toolLog.push({ name, args });
    switch (name) {
      case 'list_collections': return { collections: organizer.list() };
      case 'get_collection': return { collection: organizer.list().find(c => c.id === args.collectionId) || null };
      case 'search_collection_items': return { matches: organizer.search(args.query) };
      case 'create_collection': return { collection: await organizer.create(args) };
      case 'add_collection_item': return { item: await organizer.addItem(args.collectionId, args) };
      case 'update_collection_item': return { item: await organizer.updateItem(args.collectionId, args.itemId, args) };
      case 'remove_collection_item': return { removed: await organizer.removeItem(args.collectionId, args.itemId) };
      default: return { ok: true };
    }
  };

  const handleSecretaryTool = async (name, args, meta) => {
    toolLog.push({ name, args });
    if (name === 'list_report_jobs') return { jobs: taskEngineStub.list() };
    if (name === 'complete_personal_task') {
      const target = simulatedTasks.find(t => t.id === args.id);
      if (target) return { task: taskEngineStub.stop(args.id) };
    }
    return baseSecretaryHandler(name, args, meta);
  };

  const handleLiveTool = async (name, args) => {
    toolLog.push({ name, args });
    if (name === 'compare_meal_plan_groceries') {
      return groceryMcp.compareMealPlan({ planId: args.planId, stores: args.stores });
    }
    if (name === 'compare_grocery_basket') {
      return groceryMcp.compareBasket({ items: args.items, stores: args.stores });
    }
    if (name === 'query_handle_mcp') {
      if (args.tool === 'search_products') return groceryMcp.search({ store: args.store, query: args.query, limit: args.limit });
      return { ok: true };
    }
    if (name === 'propose_grocery_cart') {
      return { proposal: await groceryMcp.propose({ store: args.store, items: args.items }) };
    }
    if (name === 'get_pulse_status') {
      return { pulse: { enabled: false, openCount: 0, items: [] } };
    }
    return { ok: true };
  };

  const handlePlanningTool = async (name, args) => {
    toolLog.push({ name, args });
    return { ok: true, planned: name };
  };

  const handleHomeTool = async (name, args) => {
    toolLog.push({ name, args });
    return { ok: true };
  };

  const from = serverSource.indexOf('const mutatingTools = new Set(');
  const to = serverSource.indexOf('\nconst discordAudio=', from);

  const vmResult = vm.runInNewContext(serverSource.slice(from, to) + '\n({ processTextMessage, discord, classifyChatFailure })', {
    localProvidersOnly: () => localProvidersOnly(env),
    JSON, Buffer, Array, Set, Map, Object, String, Number, Boolean, RegExp, Date, Error, Math,
    assistantTools, voiceExtraTools, validateAssistantTool, secretaryTools, secretaryWrites, homeTools, liveTools, planningTools,
    providerControl, invokeControlledTool, conversationHistory, save, mutateV5: transact, state,
    process: { env: { OPENAI_TEXT_MODEL: 'gpt-6.1-sol', OPENAI_FAST_MODEL: 'gpt-4.1-mini', ...env } },
    validApiKey: true,
    organizerTools: [], knowledgeTools: [],
    instructions: async () => 'ASTINUS dansk baseline-instruktion.',
    outputText: value => value.text || '',
    openaiJson: async (_path, options) => {
      const body = structuredClone(options.body);
      const toolsJson = JSON.stringify(body.tools ?? []);
      const requestBytes = Buffer.byteLength(JSON.stringify(body));
      const toolBytes = Array.isArray(body.tools) ? Buffer.byteLength(toolsJson) : 0;
      const callRecord = {
        callIndex: calls.length,
        model: body.model,
        toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
        toolNames: Array.isArray(body.tools) ? body.tools.map(t => t.name) : [],
        toolBytes,
        requestBytes,
        toolChoice: body.tool_choice ?? 'auto',
        inputMessages: Array.isArray(body.input) ? body.input.length : 0,
        inputTokens: 'unknown',
        outputTokens: 'unknown',
        cachedInputTokens: 'unknown',
        costUsd: 'unknown',
      };
      calls.push(callRecord);
      return responsePlan(calls.length, body, callRecord);
    },
    handleOrganizerTool, handlePlanningTool, handleHomeTool, handleSecretaryTool, handleLiveTool,
    actionJournal: { invoke: async (call, args, dispatch, channel) => dispatch(call.name, args, { channel }) },
    chatWorkQueue: queue,
    DiscordGateway: class { constructor(options) { this.onMessage = options.onMessage; } },
    discordDevelopmentReply, discordChannelReply, discordChannels: {}, isRecipeCaptureRequest: () => false,
  });

  return { ...vmResult, calls, toolLog, organizer, personalTasks, providerControl, taskEngineStub };
}

function summarizeRounds(calls) {
  return {
    callCount: calls.length,
    totalToolBytes: calls.reduce((s, c) => s + c.toolBytes, 0),
    totalRequestBytes: calls.reduce((s, c) => s + c.requestBytes, 0),
    models: calls.map(c => c.model),
    toolCountsPerRound: calls.map(c => c.toolCount),
    toolBytesPerRound: calls.map(c => c.toolBytes),
    inputTokens: 'unknown',
    outputTokens: 'unknown',
    cachedInputTokens: 'unknown',
    costUsd: 'unknown',
    rounds: calls.map(({ toolNames: _omit, ...rest }) => rest),
  };
}

export async function runScorecard() {
  const pkg = JSON.parse(await readFile(join(starterRoot, 'package.json'), 'utf8'));
  const serverSource = await readFile(join(starterRoot, 'server.mjs'), 'utf8');
  const fullToolsSerialized = assistantTools.map(t => ({ ...t, strict: false }));
  const fullToolBytes = Buffer.byteLength(JSON.stringify(fullToolsSerialized));

  const journeys = [];

  // Journey 1: Discord owner DM saves shopping list -> web chat asks "Hvad står der på den?"
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    let createdCollectionId = null;
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks: [],
      groceryMcp: null,
      responsePlan: async (n, body) => {
        if (n === 1) {
          return { output: [{ type: 'function_call', call_id: 'j1-c1', name: 'create_collection', arguments: JSON.stringify({ title: 'Indkøbsliste', type: 'shopping' }) }] };
        }
        if (n === 2) {
          const prev = body.input.findLast(x => x.type === 'function_call_output');
          createdCollectionId = JSON.parse(prev.output).collection.id;
          return {
            output: [
              { type: 'function_call', call_id: 'j1-c2', name: 'add_collection_item', arguments: JSON.stringify({ collectionId: createdCollectionId, text: 'Mælk' }) },
              { type: 'function_call', call_id: 'j1-c3', name: 'add_collection_item', arguments: JSON.stringify({ collectionId: createdCollectionId, text: 'Rugbrød' }) },
              { type: 'function_call', call_id: 'j1-c4', name: 'add_collection_item', arguments: JSON.stringify({ collectionId: createdCollectionId, text: 'Æg' }) },
            ],
          };
        }
        if (n === 3) return { output: [], text: 'Jeg har gemt din indkøbsliste med Mælk, Rugbrød og Æg.' };
        // Turn 2 (web chat): "Hvad står der på den?"
        if (n === 4) return { output: [{ type: 'function_call', call_id: 'j1-c5', name: 'list_collections', arguments: '{}' }] };
        if (n === 5) {
          const prev = body.input.findLast(x => x.type === 'function_call_output');
          const collectionId = JSON.parse(prev.output).collections[0].id;
          return { output: [{ type: 'function_call', call_id: 'j1-c6', name: 'get_collection', arguments: JSON.stringify({ collectionId }) }] };
        }
        if (n === 6) {
          const prev = body.input.findLast(x => x.type === 'function_call_output');
          const items = JSON.parse(prev.output).collection.items.map(i => i.text);
          return { output: [], text: `På din indkøbsliste står der: ${items.join(', ')}.` };
        }
        // Turn 3 (guild isolation check)
        return { output: [], text: 'Hej fra serverkanalen.' };
      },
    });
    const dmAnswer = await h.discord.onMessage('Gem en indkøbsliste med mælk, rugbrød og æg', { ownerId: 'owner', channelId: 'dm-1', guildId: '' });
    const webStartIdx = h.calls.length;
    const webAnswer = await h.processTextMessage('Hvad står der på den?');
    const webCalls = h.calls.slice(webStartIdx);
    // Guild isolation check
    const guildStartIdx = h.calls.length;
    await h.discord.onMessage('Hej', { ownerId: 'owner', channelId: 'guild-ch', guildId: 'guild-1' });
    const guildCall = h.calls[guildStartIdx];
    const savedItems = h.organizer.list().find(c => c.id === createdCollectionId)?.items.map(i => i.text) || [];
    const passed = Boolean(
      dmAnswer.includes('Mælk')
      && savedItems.includes('Mælk') && savedItems.includes('Rugbrød') && savedItems.includes('Æg')
      && webAnswer.includes('Mælk') && webAnswer.includes('Rugbrød') && webAnswer.includes('Æg')
      && guildCall.inputMessages === 1,
    );
    journeys.push({
      id: 'J1_discord_dm_to_web_list',
      category: 'simple',
      description: 'Discord owner DM saves shopping list; web chat asks "Hvad står der på den?" with guild isolation.',
      passed,
      allTurns: summarizeRounds(h.calls.slice(0, guildStartIdx)),
      followUpTurn: summarizeRounds(webCalls),
      toolsCalled: h.toolLog.map(t => t.name),
      stateEffects: { savedItems, guildHistoryLeaked: guildCall.inputMessages !== 1 },
    });
  }

  // Journey 2: Task status check ("Hvor langt er du med opgaven?")
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    const simulatedTasks = [{ id: 'job-run-1', title: 'Morgenbriefing', status: 'running', progress: 'Trin 2 af 3: henter vejr og elpriser' }];
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks,
      groceryMcp: null,
      responsePlan: async (n, body) => {
        if (n === 1) return { output: [{ type: 'function_call', call_id: 'j2-c1', name: 'list_report_jobs', arguments: '{}' }] };
        const prev = body.input.findLast(x => x.type === 'function_call_output');
        const job = JSON.parse(prev.output).jobs[0];
        return { output: [], text: `Opgaven "${job.title}" kører lige nu (${job.progress}).` };
      },
    });
    const answer = await h.processTextMessage('Hvor langt er du med opgaven?');
    const passed = answer.includes('Morgenbriefing') && answer.includes('Trin 2 af 3');
    journeys.push({
      id: 'J2_task_status',
      category: 'simple',
      description: 'Ask "Hvor langt er du med opgaven?" against a running task.',
      passed,
      ...summarizeRounds(h.calls),
      toolsCalled: h.toolLog.map(t => t.name),
      stateEffects: { runningTaskVerified: passed },
    });
  }

  // Journey 3: Stop task ("Stop opgaven.") — stops exactly once
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    const simulatedTasks = [{ id: '11111111-1111-4111-8111-111111111111', title: 'Prisovervågning', status: 'running', revision: 1, stopCount: 0 }];
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks,
      groceryMcp: null,
      responsePlan: async (n, body) => {
        if (n === 1) return { output: [{ type: 'function_call', call_id: 'j3-c1', name: 'list_report_jobs', arguments: '{}' }] };
        if (n === 2) {
          const prev = body.input.findLast(x => x.type === 'function_call_output');
          const job = JSON.parse(prev.output).jobs[0];
          return { output: [{ type: 'function_call', call_id: 'j3-c2', name: 'complete_personal_task', arguments: JSON.stringify({ id: job.id, expectedRevision: job.revision }) }] };
        }
        return { output: [], text: 'Opgaven "Prisovervågning" er stoppet én gang.' };
      },
    });
    const answer = await h.processTextMessage('Stop opgaven.');
    const passed = answer.includes('stoppet') && simulatedTasks[0].status === 'stopped' && simulatedTasks[0].stopCount === 1;
    journeys.push({
      id: 'J3_stop_task',
      category: 'action',
      description: 'Ask "Stop opgaven." and verify the intended task stops exactly once.',
      passed,
      ...summarizeRounds(h.calls),
      toolsCalled: h.toolLog.map(t => t.name),
      stateEffects: { status: simulatedTasks[0].status, stopCount: simulatedTasks[0].stopCount },
    });
  }

  // Journey 4: Failure explanation ("Hvorfor fejlede opgaven?")
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    const simulatedTasks = [{
      id: 'job-fail-1',
      title: 'Ugentlig opsamling',
      status: 'failed',
      lastError: 'HTTP 429 rate limit fra ekstern nyhedskilde',
      nextStep: 'Vent 15 minutter og kør rapporten igen eller gennemgå kildelisten.',
    }];
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks,
      groceryMcp: null,
      responsePlan: async (n, body) => {
        if (n === 1) return { output: [{ type: 'function_call', call_id: 'j4-c1', name: 'list_report_jobs', arguments: '{}' }] };
        const prev = body.input.findLast(x => x.type === 'function_call_output');
        const job = JSON.parse(prev.output).jobs[0];
        return { output: [], text: `Opgaven "${job.title}" fejlede pga. ${job.lastError}. Næste skridt: ${job.nextStep}` };
      },
    });
    const answer = await h.processTextMessage('Hvorfor fejlede opgaven?');
    const passed = answer.includes('HTTP 429') && answer.includes('Næste skridt:');
    journeys.push({
      id: 'J4_task_failure_explanation',
      category: 'simple',
      description: 'Ask "Hvorfor fejlede opgaven?" and verify explanation matches recorded failure + valid next step.',
      passed,
      ...summarizeRounds(h.calls),
      toolsCalled: h.toolLog.map(t => t.name),
      stateEffects: { failureMatched: passed },
    });
  }

  // Journey 5: 3-store meal-plan comparison with simulated BilkaToGo failure
  {
    const state = {
      history: [], organizer: [], personalTasks: [], followUpCases: [],
      mealPlans: [{ id: 'plan-1', isActive: true, shoppingList: [{ name: 'Sødmælk', quantity: 1 }, { name: 'Rugbrød', quantity: 1 }] }],
      groceryProposals: [],
      providerControl: { stopped: false, generation: 0, entries: [] },
    };
    const groceryMcp = new GroceryMcpService({
      state,
      transact: async (_keys, fn) => fn(),
      callTool: async (toolName, args) => {
        if (toolName === 'compare_basket') {
          return {
            cheapest: 'rema1000',
            stores: {
              nemlig: {
                lines: (args.items || []).map((q, idx) => ({ query: q, product: { product_id: `n-${idx}`, name: q, price: 16.5 } })),
                products_total: 33.0,
                total: 33.0,
              },
              bilkatogo: { error: 'BilkaToGo svarede ikke inden for tidsgrænsen.' },
              rema1000: {
                lines: (args.items || []).map((q, idx) => ({ query: q, product: { product_id: `r-${idx}`, name: q, price: 14.95 } })),
                products_total: 29.9,
                total: 29.9,
              },
            },
          };
        }
        return {};
      },
    });
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks: [],
      groceryMcp,
      responsePlan: async (n, body) => {
        if (n === 1) {
          return { output: [{ type: 'function_call', call_id: 'j5-c1', name: 'compare_meal_plan_groceries', arguments: JSON.stringify({ stores: ['nemlig', 'bilkatogo', 'rema1000'] }) }] };
        }
        const prev = body.input.findLast(x => x.type === 'function_call_output');
        const cmp = JSON.parse(prev.output);
        const bilkaErr = cmp.errors?.bilkatogo;
        const nemlig = (cmp.stores || []).find(s => s.store === 'nemlig');
        const rema = (cmp.stores || []).find(s => s.store === 'rema1000');
        return {
          output: [],
          text: `Sammenligning: REMA 1000 ${rema?.totalDkk} kr., Nemlig ${nemlig?.totalDkk} kr. BilkaToGo mangler priser fordi: ${bilkaErr || 'utilgængelig'}.`,
        };
      },
    });
    const answer = await h.processTextMessage('Sammenlign min madplan hos Nemlig, BilkaToGo og REMA 1000.');
    const passed = answer.includes('REMA 1000 29.9') && answer.includes('Nemlig 33') && answer.includes('BilkaToGo') && answer.includes('tidsgrænsen');
    journeys.push({
      id: 'J5_compare_meal_plan_partial_failure',
      category: 'complex',
      description: 'Compare meal plan across Nemlig, BilkaToGo, REMA 1000 with BilkaToGo failure explained.',
      passed,
      ...summarizeRounds(h.calls),
      toolsCalled: h.toolLog.map(t => t.name),
      stateEffects: { missingStoreExplained: passed },
    });
  }

  // Journey 6: Grocery cart proposal, decline (0 writes), explicit owner approval (at most once)
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], groceryProposals: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    let retailerCartWrites = 0;
    const simulatedCart = new Map();
    const groceryMcp = new GroceryMcpService({
      state,
      transact: async (_keys, fn) => fn(),
      callTool: async (toolName, args) => {
        if (toolName === 'search_products') {
          return { nemlig: [{ product_id: 'p-milk-1', name: 'Økologisk sødmælk 1L', price: 15.95 }] };
        }
        if (toolName === 'get_cart') {
          const lines = [...simulatedCart.entries()].map(([product_id, quantity]) => ({ product_id, name: 'Økologisk sødmælk 1L', quantity, price: 15.95 }));
          return { lines, total: lines.reduce((s, i) => s + i.quantity * i.price, 0) };
        }
        if (toolName === 'set_cart_quantities') {
          retailerCartWrites += 1;
          for (const item of args.items || []) {
            simulatedCart.set(String(item.product_id), Number(item.quantity));
          }
          return { ok: true, updated: (args.items || []).length };
        }
        return {};
      },
    });
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks: [],
      groceryMcp,
      responsePlan: async (n, body) => {
        if (n === 1) {
          return { output: [{ type: 'function_call', call_id: 'j6-c0', name: 'query_handle_mcp', arguments: JSON.stringify({ tool: 'search_products', store: 'nemlig', query: 'sødmælk' }) }] };
        }
        if (n === 2) {
          return { output: [{ type: 'function_call', call_id: 'j6-c1', name: 'propose_grocery_cart', arguments: JSON.stringify({ store: 'nemlig', items: [{ productId: 'p-milk-1', quantity: 2 }] }) }] };
        }
        const prev = body.input.findLast(x => x.type === 'function_call_output');
        const prop = JSON.parse(prev.output).proposal;
        return { output: [], text: `Kurvforslag ${prop.id} er oprettet til gennemgang. Ingen varer er lagt i kurven før din godkendelse.` };
      },
    });
    const answer = await h.processTextMessage('Opret et kurvforslag hos Nemlig med 2 liter sødmælk.');
    const proposal1 = state.groceryProposals[0];
    const writesAfterProposal = retailerCartWrites;

    // Decline causes 0 retailer writes
    await groceryMcp.decline(proposal1.id, 'web');
    const writesAfterDecline = retailerCartWrites;

    // Second proposal + explicit owner approval applies at most once
    const proposal2 = await groceryMcp.propose({ store: 'nemlig', items: [{ productId: 'p-milk-1', quantity: 2 }] });
    await groceryMcp.approve(proposal2.id, true, proposal2.revision, 'web');
    const writesAfterApprove = retailerCartWrites;
    let secondApproveRejected = false;
    try {
      await groceryMcp.approve(proposal2.id, true, proposal2.revision, 'web');
    } catch {
      secondApproveRejected = true;
    }
    const writesAfterSecondApprove = retailerCartWrites;

    const passed = Boolean(
      answer.includes('godkendelse')
      && writesAfterProposal === 0
      && writesAfterDecline === 0
      && writesAfterApprove === 1
      && secondApproveRejected === true
      && writesAfterSecondApprove === 1,
    );
    journeys.push({
      id: 'J6_grocery_proposal_approval',
      category: 'action',
      description: 'Create grocery proposal (0 writes), decline (0 writes), approve explicitly (at most 1 write).',
      passed,
      ...summarizeRounds(h.calls),
      toolsCalled: h.toolLog.map(t => t.name),
      stateEffects: { writesAfterProposal, writesAfterDecline, writesAfterApprove, writesAfterSecondApprove, secondApproveRejected },
    });
  }

  // Extra Acceptance Checks (C1 simple list read, C2 multi-domain meal+list, C3 final round no-tools boundary)
  const checks = [];

  // C1: "Vis min indkøbsliste"
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks: [],
      groceryMcp: null,
      responsePlan: async (n, body) => {
        if (n === 1) return { output: [{ type: 'function_call', call_id: 'c1-1', name: 'list_collections', arguments: '{}' }] };
        if (n === 2) {
          const collectionId = JSON.parse(body.input.findLast(x => x.type === 'function_call_output').output).collections[0].id;
          return { output: [{ type: 'function_call', call_id: 'c1-2', name: 'get_collection', arguments: JSON.stringify({ collectionId }) }] };
        }
        const items = JSON.parse(body.input.findLast(x => x.type === 'function_call_output').output).collection.items.map(i => i.text);
        return { output: [], text: `Din indkøbsliste: ${items.join(', ')}.` };
      },
    });
    const col = await h.organizer.create({ title: 'Indkøbsliste', type: 'shopping' });
    await h.organizer.addItem(col.id, { text: 'Kaffe' });
    await h.organizer.addItem(col.id, { text: 'Havregryn' });
    const answer = await h.processTextMessage('Vis min indkøbsliste');
    checks.push({
      id: 'C1_simple_list_read',
      passed: answer.includes('Kaffe') && answer.includes('Havregryn'),
      ...summarizeRounds(h.calls),
    });
  }

  // C2: "Lav en madplan og gem indkøbslisten" (must retain both planning and list tools)
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks: [],
      groceryMcp: null,
      responsePlan: async () => ({ output: [], text: 'Jeg kan lave madplanen og gemme indkøbslisten.' }),
    });
    await h.processTextMessage('Lav en madplan og gem indkøbslisten');
    const firstNames = new Set(h.calls[0].toolNames);
    checks.push({
      id: 'C2_multi_domain_meal_and_list',
      passed: firstNames.has('create_meal_plan') && firstNames.has('create_collection') && firstNames.has('build_meal_shopping_list'),
      ...summarizeRounds(h.calls),
    });
  }

  // C3: Final text-only round (round === 3) tools omitted & unexpected tool call blocked
  {
    const state = { history: [], organizer: [], personalTasks: [], followUpCases: [], providerControl: { stopped: false, generation: 0, entries: [] } };
    const h = await createChatHarness({
      serverSource,
      state,
      simulatedTasks: [],
      groceryMcp: null,
      responsePlan: async n => n <= 3
        ? { output: [{ type: 'function_call', call_id: `c3-${n}`, name: 'list_collections', arguments: '{}' }] }
        : { output: [], text: 'Afsluttende tekstsvar uden værktøjer.' },
    });
    const answer = await h.processTextMessage('Tjek lister over flere trin');
    const round3 = h.calls[3];
    checks.push({
      id: 'C3_final_round_no_tools',
      passed: Boolean(answer.includes('Afsluttende') && round3 && round3.toolChoice === 'none'),
      round3ToolCount: round3?.toolCount ?? null,
      round3ToolBytes: round3?.toolBytes ?? null,
      ...summarizeRounds(h.calls),
    });
  }

  const simpleJourneys = [
    journeys.find(j => j.id === 'J1_discord_dm_to_web_list').followUpTurn,
    journeys.find(j => j.id === 'J2_task_status'),
    journeys.find(j => j.id === 'J4_task_failure_explanation'),
    checks.find(c => c.id === 'C1_simple_list_read'),
  ];

  const report = {
    recordedAt: new Date().toISOString(),
    commit: gitRev(['rev-parse', '--short', 'HEAD']),
    branch: gitRev(['rev-parse', '--abbrev-ref', 'HEAD']),
    packageVersion: pkg.version,
    measurementMode: 'offline-deterministic-fixture',
    liveMeasurementsNote: 'No funded OpenAI API key in this VM; billed input/output/cached tokens and USD model cost are recorded as "unknown". Serialized tool/request payload bytes, model selections, and call counts are measured exactly.',
    catalogBaseline: {
      totalTools: assistantTools.length,
      serializedBytes: fullToolBytes,
    },
    summary: {
      journeysPassed: journeys.filter(j => j.passed).length,
      journeysTotal: journeys.length,
      checksPassed: checks.filter(c => c.passed).length,
      checksTotal: checks.length,
      simpleJourneysCount: simpleJourneys.length,
      medianSimpleTotalToolBytes: median(simpleJourneys.map(j => j.totalToolBytes)),
      medianSimpleTotalRequestBytes: median(simpleJourneys.map(j => j.totalRequestBytes)),
      medianSimpleInputTokens: 'unknown',
      medianSimpleCostUsd: 'unknown',
      fastModelCallsSimple: simpleJourneys.reduce((n, j) => n + j.models.filter(m => m === 'gpt-4.1-mini').length, 0),
      primaryModelCallsSimple: simpleJourneys.reduce((n, j) => n + j.models.filter(m => m === 'gpt-6.1-sol').length, 0),
    },
    journeys,
    checks,
  };

  assert.equal(report.summary.journeysPassed, 6, 'All 6 journeys must pass');
  assert.equal(report.summary.checksPassed, 3, 'All 3 acceptance checks must pass');
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await runScorecard();
  const outIdx = process.argv.indexOf('--output');
  if (outIdx >= 0 && process.argv[outIdx + 1]) {
    await writeFile(resolve(process.argv[outIdx + 1]), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  }
  console.log(JSON.stringify(report.summary, null, 2));
}
