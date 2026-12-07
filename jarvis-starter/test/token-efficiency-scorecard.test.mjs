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
});
