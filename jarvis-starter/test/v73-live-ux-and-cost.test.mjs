import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { summarizeProviderCosts, estimateEntryCostUsd } from '../cost-analytics.mjs';
import { LlmRouter } from '../llm-router.mjs';

test('summarizeProviderCosts computes USD & DKK spend, cache savings, local Ollama 0-cost, and 30-day windows', () => {
  const now = new Date('2026-12-07T12:00:00.000Z');
  const entries = [
    {
      day: '2026-12-07',
      model: 'gpt-4.1-mini',
      inputTokens: 1_000_000,
      cachedInputTokens: 500_000,
      outputTokens: 100_000,
    },
    {
      day: '2026-12-07',
      model: 'ollama:qwen2.5:7b',
      inputTokens: 50_000,
      cachedInputTokens: 0,
      outputTokens: 10_000,
    },
    {
      day: '2026-12-01',
      model: 'claude-sonnet-4-6',
      inputTokens: 200_000,
      cachedInputTokens: 100_000,
      outputTokens: 20_000,
    },
    {
      day: '2026-10-01', // older than 30 days -> excluded
      model: 'gpt-6.1-sol',
      inputTokens: 1_000_000,
      cachedInputTokens: 0,
      outputTokens: 500_000,
    },
    {
      day: '2026-12-07',
      model: 'custom-unpriced-model',
      inputTokens: 10_000,
      cachedInputTokens: 0,
      outputTokens: 1_000,
    },
  ];

  // gpt-4.1-mini: uncached 0.5M * 0.40 + cached 0.5M * 0.10 + output 0.1M * 1.60 = 0.20 + 0.05 + 0.16 = $0.41
  // saved: 0.5M * (0.40 - 0.10) = $0.15
  const mini = estimateEntryCostUsd(entries[0]);
  assert.equal(mini.priced, true);
  assert.equal(mini.costUsd, 0.41);
  assert.equal(mini.savedUsd, 0.15);

  const oll = estimateEntryCostUsd(entries[1]);
  assert.equal(oll.priced, true);
  assert.equal(oll.local, true);
  assert.equal(oll.costUsd, 0);

  const summary = summarizeProviderCosts(entries, { now, usdToDkk: 7.0 });
  assert.equal(summary.day, '2026-12-07');
  assert.equal(summary.today.calls, 3);
  assert.equal(summary.today.pricedCalls, 2);
  assert.equal(summary.today.unpricedCalls, 1);
  assert.equal(summary.today.costUsd, 0.41);
  assert.equal(summary.today.costDkk, 2.87);
  assert.equal(summary.today.savedUsd, 0.15);
  assert.equal(summary.today.savedDkk, 1.05);

  // 30-day window includes Dec 1 claude-sonnet-4-6 (0.1M*3 + 0.1M*0.3 + 0.02M*15 = 0.30 + 0.03 + 0.30 = $0.63)
  assert.equal(summary.last30Days.calls, 4);
  assert.equal(summary.last30Days.costUsd, 1.04);
  assert.equal(summary.last30Days.costDkk, 7.28);
  assert.equal(summary.byModel[0].model, 'claude-sonnet-4-6');
});

test('LlmRouter preserves input_image vision payloads for both OpenRouter (image_url) and Ollama (images base64)', async () => {
  const sent = [];
  const router = new LlmRouter({
    env: {
      OPENROUTER_API_KEY: 'sk-or-test-key-123456',
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
    },
    fetchImpl: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body || '{}') });
      return {
        ok: true,
        status: 200,
        json: async () => (url.includes('/api/chat')
          ? { model: 'llava', message: { role: 'assistant', content: '{"merchant":"Bilka"}' } }
          : { id: 'or_v1', model: 'google/gemini-2.5-flash', choices: [{ message: { content: '{"merchant":"REMA 1000"}' } }] }),
      };
    },
  });

  const visionInput = [{
    role: 'user',
    content: [
      { type: 'input_text', text: 'Udtræk butik fra kvittering.' },
      { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJDREVGRw==' },
    ],
  }];

  await router.responses({
    body: { model: 'openrouter:google/gemini-2.5-flash', input: visionInput },
  });
  const orMsg = sent[0].body.messages[0];
  assert.ok(Array.isArray(orMsg.content));
  assert.deepEqual(orMsg.content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJDREVGRw==' } });

  await router.responses({
    body: { model: 'ollama:llava', input: visionInput },
  });
  const ollMsg = sent[1].body.messages[0];
  assert.equal(ollMsg.content, 'Udtræk butik fra kvittering.');
  assert.deepEqual(ollMsg.images, ['QUJDREVGRw==']);
});

test('PWA voice-memo button and SSE chat streaming hook are wired cleanly in Web UI', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const cmdJs = await readFile(new URL('../public/view-command.js', import.meta.url), 'utf8');
  assert.ok(html.includes('id="voice-memo-btn"'));
  assert.match(appJs, /\/api\/message\/stream/);
  assert.match(cmdJs, /\/api\/voice-memo/);
});
