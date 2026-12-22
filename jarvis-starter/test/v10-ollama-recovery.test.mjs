import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaClient } from '../ollama-client.mjs';
import { LlmRouter } from '../llm-router.mjs';
import { ProviderControl } from '../provider-control.mjs';

function fixture(fetcher, control = null) {
  let clock = Date.parse('2026-12-22T07:00:00Z');
  const env = { OLLAMA_BASE_URL: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'demo', ASTINUS_PRIVACY_MODE: 'local_only' };
  const client = createOllamaClient({ env, control, fetcher, now: () => new Date(clock) });
  return { client, env, run: () => client.summarize({ prompt: 'private-marker' }), advance: ms => { clock += ms; } };
}

test('C7 back off without replaying prompts and permit one recovery request', async () => {
  let calls = 0;
  const gate = Promise.withResolvers();
  const f = fixture(async url => {
    assert.equal(url.origin, 'http://127.0.0.1:11434');
    if (++calls === 1) return Response.json({ response: 'ok' });
    if (calls <= 3) throw Error('private-marker');
    return gate.promise;
  });
  await f.run();
  const okAt = f.client.status().lastSuccessAt;
  f.advance(1000);
  for (let i = 0; i < 2; i++) await assert.rejects(f.run(), e => e.code === 'OLLAMA_UNAVAILABLE' && !e.message.includes('private-marker'));
  const failed = f.client.status();
  assert.equal(failed.reachable, false);
  assert.equal(failed.lastSuccessAt, okAt);
  assert.equal(failed.retryAt, '2026-12-22T07:00:06.000Z');
  await assert.rejects(f.run(), { code: 'OLLAMA_COOLDOWN' });
  assert.equal(calls, 3);
  f.advance(5000);
  const probe = f.run();
  await assert.rejects(f.run(), { code: 'OLLAMA_COOLDOWN' });
  gate.resolve(Response.json({ response: 'klar' }));
  assert.equal((await probe).text, 'klar');
  assert.equal(calls, 4);
  assert.equal(f.client.status().retryAt, null);
  assert.equal(f.client.status().consecutiveFailures, 0);
});

test('C7 stale observations and endpoint changes cannot publish old results', async () => {
  const tags = Promise.withResolvers(), delayed = Promise.withResolvers();
  let i = 0;
  const f = fixture(async () => [tags.promise, Response.json({ response: 'ok' }), delayed.promise][i++]);
  const pending = f.client.health();
  await f.run();
  tags.resolve(Response.json({ models: [{ name: 'other' }] }));
  assert.equal((await pending).modelInstalled, true);
  const work = f.run();
  f.env.OLLAMA_MODEL = 'new';
  delayed.resolve(Response.json({ response: 'old' }));
  await assert.rejects(work, { code: 'OLLAMA_CONFIG_CHANGED' });
  assert.equal(f.client.status().lastSuccessAt, null);
  assert.equal(f.client.status().reachable, null);
});

test('C7 model list checks all tags, clears on outage and does not report generation success', async () => {
  let count = 0;
  const f = fixture(async () => {
    if (++count > 1) throw Error('private-marker');
    return Response.json({ models: [...Array(31).fill({ name: 'other' }), { name: 'demo:latest' }] });
  });
  const healthy = await f.client.health();
  assert.equal(healthy.installedModels.length, 30);
  assert.equal(healthy.modelInstalled, true);
  assert.equal(healthy.lastSuccessAt, null);
  const failed = await f.client.health();
  assert.doesNotMatch(JSON.stringify(failed), /private-marker/);
  assert.deepEqual(failed.installedModels, []);
  assert.equal(failed.modelInstalled, null);
});

test('C7 bounded backoff survives tag probes and incomplete model responses', async () => {
  const f = fixture(async url => url.pathname === '/api/tags' ? Response.json({ models: [] }) :
    Response.json({ response: 'incomplete', done: false }));
  await assert.rejects(f.run());
  for (const ms of [5000,10000,20000,40000,60000,60000]) {
    await assert.rejects(f.run(), { code: 'OLLAMA_UNAVAILABLE' });
    const check = await f.client.health();
    assert.equal(Date.parse(check.retryAt) - Date.parse(check.lastCheckedAt), ms);
    await assert.rejects(f.run(), { code: 'OLLAMA_COOLDOWN' });
    f.advance(ms);
  }
});

test('C7 stopped operations never publish or invoke fallback even if transport ignores stop', async () => {
  const control = new ProviderControl({ state: {}, transact: (_, fn) => fn(), save: async () => {} });
  const gate = Promise.withResolvers();
  let fallback = 0;
  const f = fixture(async () => gate.promise, control);
  const work = f.client.summarizeWithFallback({ prompt: 'private-marker', fallback: () => { fallback++; } });
  await control.stop(true);
  gate.resolve(Response.json({ response: 'old' }));
  await assert.rejects(work, { code: 'ASSISTANT_STOPPED' });
  assert.equal(fallback, 0);
  assert.equal(f.client.status().consecutiveFailures, 0);
});

test('C7 explicit local chat rejects partial tool responses and suppresses raw provider diagnostics', async () => {
  const env = { OLLAMA_BASE_URL: 'http://127.0.0.1:11434', ASTINUS_PRIVACY_MODE: 'local_only' };
  for (const response of [Response.json({ error: 'private-marker' }, { status: 500 }), Response.json({}),
    Response.json({ done: false, message: { tool_calls: [{ function: { name: 'test' } }] } })]) {
    const router = new LlmRouter({ env, fetchImpl: async () => response });
    await assert.rejects(router.responses({ body: { model: 'ollama:demo', input: 'private-marker' } }),
      e => e.code === 'OLLAMA_UNAVAILABLE' && !e.message.includes('private-marker'));
  }
});

test('C7 an aborted fetch after stop and resume cannot count as a provider outage', async () => {
  const control = new ProviderControl({ state: {}, transact: (_, fn) => fn(), save: async () => {} });
  const gate = Promise.withResolvers();
  const f = fixture(async () => gate.promise, control);
  const work = f.run();
  await control.stop(true);
  await control.stop(false);
  gate.reject(new Error('private-marker'));
  await assert.rejects(work, { code: 'ASSISTANT_STOPPED' });
  assert.equal(f.client.status().consecutiveFailures, 0);
});
