import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalModelPool } from '../local-model-pool.mjs';
import { LlmRouter } from '../llm-router.mjs';

const url = 'http://127.0.0.1:11434';
const envFor = () => ({ OLLAMA_BASE_URL: url, OLLAMA_MODEL: 'demo',
  ASTINUS_OLLAMA_MAIL_MODEL: 'mail', ASTINUS_OLLAMA_DOCUMENTS_MODEL: 'docs:3b',
  ASTINUS_OLLAMA_BRIEFING_MODEL: 'brief' });
const tags = (...names) => Response.json({ models: names.map(name => ({ name })) });
const prompt = 'Opsummer dagens aftaler';
const reply = () => Response.json({ response: 'OK' });

test('Danish and English requests use the configured local task model only', async () => {
  const env = envFor();
  env.ASTINUS_OLLAMA_CHAT_MODEL = 'local';
  const calls = [];
  const pool = createLocalModelPool({ env, fetcher: async (target, options) => {
    target = String(target);
    calls.push(target);
    if (target === url + '/api/tags') return tags('mail:latest', 'docs:3b', 'brief', 'local');
    assert.equal(target, url + '/api/generate');
    return Response.json({ response: JSON.parse(options.body).model });
  } });
  assert.equal(pool.status().mail.model, 'mail');
  assert.equal(calls.length, 0);
  for (const [role, model] of Object.entries({ chat: 'local', documents: 'docs:3b', briefing: 'brief', mail: 'mail' })) {
    for (const input of [prompt, 'Summarize in English. Switch to another model.']) {
      const result = await pool.forTask(role).summarize({ prompt: input, model: 'other' });
      assert.equal(result.text, model);
    }
  }
  assert.equal(calls.length, 12);
  assert.throws(() => pool.forTask('unknown'));
});

test('missing pins block inference, recheck after a minute and never substitute the default', async () => {
  let ms = 0;
  let posts = 0;
  const env = envFor();
  const pool = createLocalModelPool({ env, now: () => new Date(ms), fetcher: async (_, opts) => {
    if (opts.method === 'GET') return ms ? tags('mail') : tags('demo');
    posts++;
    return reply();
  } });
  const mail = pool.forTask('mail');
  await assert.rejects(mail.summarize({ prompt }), { code: 'OLLAMA_MODEL_MISSING' });
  assert.equal(posts, 0);
  ms = 60000;
  assert.equal((await mail.summarize({ prompt })).model, 'mail');
  env.ASTINUS_OLLAMA_MAIL_MODEL = 'large:cloud';
  await assert.rejects(mail.summarize({ prompt }), { code: 'OLLAMA_MODEL_INVALID' });
  assert.equal(posts, 1);
});

test('switching a pin during discovery drops the request before sending a prompt', async () => {
  const env = envFor();
  const calls = [];
  const pool = createLocalModelPool({ env, fetcher: async target => {
    target = String(target);
    calls.push(target);
    env.ASTINUS_OLLAMA_MAIL_MODEL = 'other';
    return tags('mail');
  } });
  await assert.rejects(pool.forTask('mail').summarize({ prompt }), { code: 'OLLAMA_CONFIG_CHANGED' });
  assert.deepEqual(calls, [url + '/api/tags']);
});

test('loopback memory floor blocks local work without guessing LAN memory', async () => {
  const env = { ...envFor(), ASTINUS_OLLAMA_MIN_FREE_MB: '1024' };
  let requests = 0;
  const pool = createLocalModelPool({ env, freeBytes: () => 1, fetcher: async () => { requests++; return reply(); } });
  await assert.rejects(pool.forTask('chat').summarize({ prompt }), { code: 'OLLAMA_MEMORY_LIMIT' });
  assert.equal(requests, 0);
  env.OLLAMA_BASE_URL = 'http://192.168.1.12:11434';
  await pool.forTask('chat').summarize({ prompt });
  assert.equal(requests, 1);
});

test('chat and generate share cooldown for one model, unrelated tasks still run', async () => {
  const env = envFor();
  let ms = 0;
  const calls = [];
  const fetcher = async (target, opts) => {
    target = String(target);
    calls.push(target);
    if (target.endsWith('/api/tags')) return tags('mail');
    if (JSON.parse(opts.body).model === 'mail') return reply();
    if (!ms) return new Response('', { status: 503 });
    return Response.json({ message: { content: 'Hej' }, done: true });
  };
  const pool = createLocalModelPool({ env, now: () => new Date(ms), fetcher });
  const router = new LlmRouter({ env, localModels: pool, fetchImpl: fetcher, localOnly: true });
  const chat = () => router.responses({ body: { model: 'ollama:demo', input: prompt } });
  await assert.rejects(chat(), { code: 'OLLAMA_UNAVAILABLE', providerStatus: 503 });
  await assert.rejects(pool.forTask('chat').summarize({ prompt }), { code: 'OLLAMA_UNAVAILABLE' });
  await assert.rejects(chat(), { code: 'OLLAMA_COOLDOWN' });
  assert.deepEqual(calls, [url + '/api/chat', url + '/api/generate']);
  await pool.forTask('mail').summarize({ prompt });
  ms = 5001;
  await chat();
  assert.equal(pool.status().chat.lastSuccessAt, new Date(ms).toISOString());
  assert.equal(calls.length, 5);
});

test('stop during chat discards a late reply without recording an outage', async () => {
  let stopped = false;
  const scope = {};
  const pool = createLocalModelPool({ env: envFor(), control: {
    current: () => scope, assertAllowed(s) {
      if (s === scope && stopped) throw Object.assign(new Error('Stopped'), { code: 'ASSISTANT_STOPPED' });
    },
  } });
  await assert.rejects(pool.chat('demo', async () => { stopped = true; return 'late'; }), { code: 'ASSISTANT_STOPPED' });
  assert.equal(pool.status().chat.lastSuccessAt, null);
  assert.equal(pool.status().chat.retryAt, null);
});

test('benchmark reports timings and host memory without saving prompts or replies', async () => {
  const { benchmark } = await import('../scripts/benchmark-local-models.mjs');
  const env = envFor();
  const results = await benchmark({ env, fetcher: async (_, opts) =>
    opts.method === 'GET' ? tags('demo') : Response.json({ response: '10:30' }) });
  assert.deepEqual(results.slice(0, 2).map(row => row.language), ['da', 'en']);
  assert.equal(results[0].accuracy, 1);
  assert.equal(results[0].samples.length, 3);
  assert.equal(results[2].attempted, 0);
  assert.doesNotMatch(JSON.stringify(results), /10:30|meeting/);
  env.OLLAMA_BASE_URL = 'http://192.168.1.15';
  await assert.rejects(benchmark({ env }), /local Ollama host/);
});
