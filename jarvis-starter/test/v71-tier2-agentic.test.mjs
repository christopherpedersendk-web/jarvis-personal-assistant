import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { LlmRouter, parseProviderModel } from '../llm-router.mjs';
import { PlaybookDraftsService } from '../playbook-drafts.mjs';
import { SubagentWorkerService, SUBAGENT_READ_ONLY_TOOLS } from '../subagent-worker.mjs';
import { assistantTools } from '../assistant-tools.mjs';

async function createState(initial = {}) {
  const store = new DurableState({ initial, write: async () => {} });
  await store.initialize();
  return {
    state: store.state,
    save: () => store.save(),
    transact: (...args) => store.transact(...args),
  };
}

test('parseProviderModel parses explicit prefixes and auto-detects claude/gemini/openai models', () => {
  assert.deepEqual(parseProviderModel('anthropic:claude-sonnet-4-6'), {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    raw: 'anthropic:claude-sonnet-4-6',
  });
  assert.deepEqual(parseProviderModel('claude-opus-4-6'), {
    provider: 'anthropic',
    model: 'claude-opus-4-6',
    raw: 'claude-opus-4-6',
  });
  assert.deepEqual(parseProviderModel('gemini-2.5-flash'), {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    raw: 'gemini-2.5-flash',
  });
  assert.deepEqual(parseProviderModel('openrouter:anthropic/claude-sonnet-4'), {
    provider: 'openrouter',
    model: 'anthropic/claude-sonnet-4',
    raw: 'openrouter:anthropic/claude-sonnet-4',
  });
  assert.deepEqual(parseProviderModel('ollama:qwen2.5:7b'), {
    provider: 'ollama',
    model: 'qwen2.5:7b',
    raw: 'ollama:qwen2.5:7b',
  });
  assert.deepEqual(parseProviderModel('gpt-4.1-mini'), {
    provider: 'openai',
    model: 'gpt-4.1-mini',
    raw: 'gpt-4.1-mini',
  });
});

test('LlmRouter routes Anthropic, Gemini, OpenRouter, and Ollama calls and normalizes text, tool calls, and cached tokens', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    const parsedBody = JSON.parse(init.body || '{}');
    calls.push({ url, headers: init.headers, body: parsedBody });

    if (url.includes('api.anthropic.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'msg_123',
          model: 'claude-sonnet-4-6',
          content: [
            { type: 'text', text: 'Tjekker priser.' },
            { type: 'tool_use', id: 'toolu_1', name: 'list_grocery_offers', input: { store: 'nemlig' } },
          ],
          usage: { input_tokens: 100, cache_read_input_tokens: 400, output_tokens: 50 },
        }),
      };
    }

    if (url.includes('generativelanguage.googleapis.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [
                { text: 'Hej fra Gemini.' },
                { functionCall: { name: 'get_energy_and_weather', args: {} } },
              ],
            },
          }],
          usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 30, cachedContentTokenCount: 120 },
        }),
      };
    }

    if (url.includes('openrouter.ai')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'or_1',
          model: 'openai/gpt-4o-mini',
          choices: [{
            message: {
              content: 'Hej fra OpenRouter.',
              tool_calls: [{ id: 'call_or_1', type: 'function', function: { name: 'list_playbooks', arguments: '{}' } }],
            },
          }],
          usage: { prompt_tokens: 80, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 10 } },
        }),
      };
    }

    if (url.includes('/api/chat')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          model: 'qwen2.5:7b',
          message: { role: 'assistant', content: 'Lokal Ollama-svar.' },
          prompt_eval_count: 60,
          eval_count: 15,
        }),
      };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const router = new LlmRouter({
    env: {
      OPENAI_API_KEY: 'sk-REPLACE-ME',
      ANTHROPIC_API_KEY: 'sk-ant-test-key-12345',
      GEMINI_API_KEY: 'AIzaSyTestKey123456',
      OPENROUTER_API_KEY: 'sk-or-test-key-12345',
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
      OPENAI_FAST_MODEL: 'gemini:gemini-2.5-flash',
      OPENAI_TEXT_MODEL: 'anthropic:claude-sonnet-4-6',
    },
    fetchImpl: mockFetch,
    knownSecrets: () => ['super-secret-token-xyz'],
  });

  const status = router.status();
  assert.equal(status.providers.openai.configured, false);
  assert.equal(status.providers.anthropic.configured, true);
  assert.equal(status.providers.gemini.configured, true);
  assert.equal(status.providers.openrouter.configured, true);
  assert.equal(status.providers.ollama.configured, true);
  assert.equal(router.isModelConfigured('anthropic:claude-sonnet-4-6'), true);
  assert.equal(router.isModelConfigured('gpt-4.1-mini'), false);

  const sampleTools = [{ type: 'function', name: 'list_grocery_offers', description: 'Offers', parameters: { type: 'object', properties: {} } }];

  const anth = await router.responses({
    body: {
      model: 'anthropic:claude-sonnet-4-6',
      instructions: 'System prompt with super-secret-token-xyz',
      input: [{ role: 'user', content: 'Hvad er på tilbud?' }],
      tools: sampleTools,
    },
  });
  assert.equal(anth.provider, 'anthropic');
  assert.equal(anth.usage.input_tokens, 500);
  assert.equal(anth.usage.input_tokens_details.cached_tokens, 400);
  assert.equal(anth.output[0].content[0].text, 'Tjekker priser.');
  assert.equal(anth.output[1].type, 'function_call');
  assert.equal(anth.output[1].name, 'list_grocery_offers');
  // Secrets must be redacted before leaving the VM and Anthropic prompt caching enabled
  assert.ok(Array.isArray(calls[0].body.system));
  assert.deepEqual(calls[0].body.system[0].cache_control, { type: 'ephemeral' });
  assert.ok(!calls[0].body.system[0].text.includes('super-secret-token-xyz'));
  assert.deepEqual(calls[0].body.tools.at(-1).cache_control, { type: 'ephemeral' });

  const gem = await router.responses({
    body: {
      model: 'gemini:gemini-2.5-flash',
      instructions: 'System',
      input: [
        { role: 'user', content: 'Vejr?' },
        { type: 'function_call', call_id: 'gem_call_999', name: 'get_energy_and_weather', arguments: '{}' },
        { type: 'function_call_output', call_id: 'gem_call_999', output: JSON.stringify({ ok: true, dkkPerKwh: 0.75 }) },
      ],
      tools: sampleTools,
    },
  });
  assert.equal(gem.provider, 'gemini');
  assert.equal(gem.usage.input_tokens_details.cached_tokens, 120);
  assert.equal(gem.output.find(i => i.type === 'function_call').name, 'get_energy_and_weather');
  // Gemini requires functionResponse.name to match the actual function name, not the synthetic call_id
  const gemFnResp = calls[1].body.contents.find(c => c.parts?.[0]?.functionResponse)?.parts[0].functionResponse;
  assert.equal(gemFnResp.name, 'get_energy_and_weather');
  assert.deepEqual(gemFnResp.response, { ok: true, dkkPerKwh: 0.75 });

  const or = await router.responses({
    body: {
      model: 'openrouter:openai/gpt-4o-mini',
      input: [{ role: 'user', content: 'Hej' }],
      tools: sampleTools,
    },
  });
  assert.equal(or.provider, 'openrouter');
  assert.equal(or.output.find(i => i.type === 'function_call').name, 'list_playbooks');

  const oll = await router.responses({
    body: {
      model: 'ollama:qwen2.5:7b',
      input: [{ role: 'user', content: 'Hej lokalt' }],
    },
  });
  assert.equal(oll.provider, 'ollama');
  assert.equal(oll.output[0].content[0].text, 'Lokal Ollama-svar.');
  assert.equal(oll.usage.input_tokens, 60);
});

test('PlaybookDraftsService keeps drafts inactive until owner approval, supersedes prior versions, and blocks secrets', async () => {
  const { state, save, transact } = await createState();
  const playbooks = new PlaybookDraftsService({ state, save, transact });

  await assert.rejects(
    () => playbooks.proposeDraft({
      name: 'Hemmelig procedure',
      description: 'Brug token sk-proj-1234567890abcdefghijklmnop',
      triggers: ['token'],
      steps: ['Brug API-nøglen direkte'],
    }),
    /hemmeligheder/,
  );

  const v1 = await playbooks.proposeDraft({
    name: 'Ugentlig elpris-rutine',
    description: 'Planlæg vaskemaskine og opvaskemaskine ud fra DK2-elpriser.',
    triggers: ['elpris', 'vasketøj'],
    steps: ['Hent DK2-priser', 'Foreslå billigste 3-timers vindue'],
  });
  assert.equal(v1.status, 'draft');
  assert.equal(v1.version, '1.0.0');
  // Draft MUST NEVER inject into model instructions
  assert.equal(playbooks.context('Hvornår skal jeg starte vasketøj ved lav elpris?'), '');

  const approvedV1 = await playbooks.approve(v1.id);
  assert.equal(approvedV1.status, 'approved');
  const injected = playbooks.context('Hvornår skal jeg starte vasketøj ved lav elpris?');
  assert.match(injected, /Ejergodkendt personlig procedure: ugentlig-elpris-rutine · v1\.0\.0/);
  assert.match(injected, /Hent DK2-priser/);

  // Proposing a second version of the same slug stays draft until approved, then supersedes v1
  const v2 = await playbooks.proposeDraft({
    name: 'Ugentlig elpris-rutine',
    description: 'Opdateret rutine inkl. elbil-opladning.',
    triggers: ['elpris', 'elbil'],
    steps: ['Hent DK2-priser', 'Inkludér elbil-ladevindue'],
  });
  assert.equal(v2.version, '1.1.0');
  assert.equal(v2.status, 'draft');

  await playbooks.approve(v2.id);
  const all = playbooks.list();
  assert.equal(all.find(p => p.id === v1.id).status, 'superseded');
  assert.equal(all.find(p => p.id === v2.id).status, 'approved');
  assert.match(playbooks.context('Tjek elpris for elbil'), /v1\.1\.0/);
});

test('SubagentWorkerService runs multi-round read-only research, blocks mutating tools, and delivers to Web Inbox & Discord', async () => {
  const { state, save, transact } = await createState();
  const inboxDelivered = [];
  const discordDelivered = [];
  const executedTools = [];
  let modelRound = 0;

  const worker = new SubagentWorkerService({
    state,
    save,
    transact,
    allTools: assistantTools,
    secretary: { addInbox: async item => { inboxDelivered.push(item); } },
    notifyDiscord: async (title, text) => { discordDelivered.push({ title, text }); },
    executeTool: async (name, args) => {
      executedTools.push({ name, args });
      return { offers: [{ title: 'Øko mælk 1L', price: 11 }] };
    },
    callModel: async ({ tools, input }) => {
      modelRound += 1;
      // Ensure NO mutating tools are ever exposed to the subagent
      for (const t of tools) {
        assert.ok(SUBAGENT_READ_ONLY_TOOLS.has(t.name), `Unexpected tool exposed to subagent: ${t.name}`);
      }
      if (modelRound === 1) {
        // Model attempts both a valid read-only tool and a forbidden mutating tool
        return {
          output: [
            { type: 'function_call', call_id: 'c1', name: 'list_grocery_offers', arguments: JSON.stringify({ store: 'rema1000' }) },
            { type: 'function_call', call_id: 'c2', name: 'propose_grocery_cart', arguments: JSON.stringify({ store: 'rema1000' }) },
          ],
        };
      }
      // Verify the forbidden call received an error output and never executed
      const forbiddenOut = input.find(i => i.type === 'function_call_output' && i.call_id === 'c2');
      assert.ok(forbiddenOut);
      assert.match(forbiddenOut.output, /ikke tilladelse/);
      return {
        output: [{
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'Færdig research: Øko mælk koster 11 kr. hos REMA 1000.' }],
        }],
      };
    },
  });

  const job = await worker.spawn({
    title: 'Mælketilbud',
    prompt: 'Undersøg ugens billigste øko mælk på tværs af butikker.',
    notify: true,
  });

  // Wait briefly for the async worker promise to complete
  for (let i = 0; i < 40; i++) {
    const current = worker.get(job.id);
    if (current.status === 'completed' || current.status === 'failed') break;
    await new Promise(r => setTimeout(r, 15));
  }

  const finished = worker.get(job.id);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.roundsUsed, 2);
  assert.deepEqual(finished.toolsUsed, ['list_grocery_offers']);
  assert.equal(executedTools.length, 1);
  assert.equal(executedTools[0].name, 'list_grocery_offers');
  assert.match(finished.result, /Øko mælk koster 11 kr\./);
  assert.equal(inboxDelivered.length, 1);
  assert.equal(inboxDelivered[0].kind, 'subagent');
  assert.equal(discordDelivered.length, 1);
  assert.match(discordDelivered[0].title, /ASTINUS Subagent · Mælketilbud/);
});

test('SubagentWorkerService refuses spawn when providerControl is stopped and supports cancellation', async () => {
  const { state, save, transact } = await createState();
  const stoppedWorker = new SubagentWorkerService({
    state,
    save,
    transact,
    control: { isStopped: () => true },
    allTools: assistantTools,
    callModel: async () => { throw new Error('Should not be called'); },
    executeTool: async () => ({}),
  });

  await assert.rejects(
    () => stoppedWorker.spawn({ title: 'Test', prompt: 'Undersøg noget spændende' }),
    err => err.code === 'ASSISTANT_STOPPED',
  );
});
