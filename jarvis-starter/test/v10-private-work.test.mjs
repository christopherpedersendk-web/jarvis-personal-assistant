import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TopicBriefingService } from '../topic-briefings.mjs';
import { AgentHubService } from '../agent-hub.mjs';
import { screenDocumentMatches } from '../local-privacy-router.mjs';
import { createOllamaClient } from '../ollama-client.mjs';

function resetModes(t) {
  for (const key of ['ASTINUS_EMAIL_PRIVACY_MODE', 'ASTINUS_PRIVACY_MODE']) {
    const prior = process.env[key];
    delete process.env[key];
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
}

test('C2 local document outage withholds the excerpt and provider diagnostics', async () => {
  const calls = [];
  const ollamaClient = createOllamaClient({ env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434' },
    fetcher: async url => { calls.push(url.origin); throw Error('synthetic-content'); } });
  await assert.rejects(screenDocumentMatches({ matches: [{ title: 'test', excerpt: 'synthetic-content' }] },
    { mode: 'local_only', ollamaClient }), error => {
    assert.equal(error.noActionTaken, true);
    assert.doesNotMatch(error.message, /synthetic-content/);
    return true;
  });
  assert.deepEqual(calls, ['http://127.0.0.1:11434']);
});

test('C2 scheduled topics skip remote research when local-only and stop between items', async t => {
  resetModes(t);
  let requests = 0, summaries = 0;
  const state = {};
  const service = new TopicBriefingService({ state, transact: (_, fn) => fn(),
    searchWeb: async () => {
      requests++;
      process.env.ASTINUS_PRIVACY_MODE = 'local_only';
      return { sources: [{ title: 'Synthetic', url: 'https://example.invalid' }] };
    },
    summarizer: createOllamaClient({ env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434' },
      fetcher: async () => { summaries++; throw Error('private-fixture-error'); } }),
  });
  await service.subscribe({ topic: 'A' });
  await service.subscribe({ topic: 'B' });
  process.env.ASTINUS_EMAIL_PRIVACY_MODE = 'local_only';
  assert.deepEqual(await service.runDue({ force: true }), []);
  assert.equal(requests, 0);
  delete process.env.ASTINUS_EMAIL_PRIVACY_MODE;
  const result = await service.runDue();
  assert.equal(requests, 1);
  assert.equal(summaries, 1);
  assert.match(result[0].summary, /Synthetic/);
  assert.doesNotMatch(JSON.stringify(state), /private-fixture-error/);
});

test('C2 cloud media and outbound agent tasks recheck privacy after waiting for approval', async t => {
  resetModes(t);
  const dataDir = await mkdtemp(join(tmpdir(), 'astinus-c2-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let requests = 0;
  const hub = new AgentHubService({ dataDir, getGeminiApiKey: () => 'synthetic-only',
    getPeers: () => [{ id: 'outside', name: 'External', kind: 'custom', direction: 'outbound_a2a', endpointUrl: 'https://example.org/api' }],
    fetchImpl: async () => { requests++; throw Error('unexpected dispatch'); } });
  await hub.load();
  const base = { title: 'test', instructions: 'fixture', requireApproval: true };
  const flow = await hub.createTask({ ...base, mediaRequest: { mode: 'image', prompt: 'fixture' } });
  const agent = await hub.createTask({ ...base, assignedPeerId: 'outside' });
  process.env.ASTINUS_PRIVACY_MODE = 'local_only';
  for (const item of [flow, agent]) {
    const outcome = await hub.approveTask(item.id);
    assert.equal(outcome.status, 'failed');
    assert.match(outcome.error, /local_only/);
  }
  await assert.rejects(hub.pollFlowMedia(flow.id), { code: 'LOCAL_ONLY_BLOCKED' });
  assert.equal(requests, 0);
});
