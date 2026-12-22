import test from 'node:test';
import assert from 'node:assert/strict';
import { renderEspHomeYaml } from '../kiosk-controller.mjs';
import { createSettingsAndIntegrationsRoutes } from '../routes/settings-and-integrations.mjs';
import { createAssistantRoutes } from '../routes/assistant.mjs';
import { createDiscordAudio, resolveSttProvider } from '../discord-audio.mjs';
import { LlmRouter } from '../llm-router.mjs';
import { requireCloudProvider } from '../privacy.mjs';

function setEnv(t, key, value) {
  const prior = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (prior === undefined) delete process.env[key];
    else process.env[key] = prior;
  });
}

test('kiosk export verifies the CA and rejects unsafe origins', () => {
  const yaml = renderEspHomeYaml({ friendlyName: 'Hall $device_name' });
  assert.ok(yaml.includes('astinus_url: "https://astinus.local:8767"'));
  for (const setting of ['verify_ssl: true', 'follow_redirects: false', 'ca_certificate_path: ubuntu-ca.pem']) {
    assert.ok(yaml.includes(setting));
  }
  const landscape = renderEspHomeYaml({ board: 'generic-480x320' });
  assert.ok(landscape.includes('display_height: "320"'));
  for (const profile of [yaml, landscape]) {
    assert.equal(profile.match(/request_headers:/g).length, 2);
    assert.ok(profile.includes('platform: sntp'));
    assert.ok(profile.includes('verify_ssl: true'));
  }
  assert.equal(yaml.match(/Authorization: !secret astinus_kiosk_bearer/g).length, 2);
  assert.doesNotMatch(yaml, /http:\/\/|Hall \$/);
  for (const serverUrl of ['http://home', 'https://u:p@home', 'https://home/path', 'https://home?x', 'https://home#x', 'https://home:65536', 'https://home\nfoo', '']) {
    assert.throws(() => renderEspHomeYaml({ serverUrl }), /HTTPS/);
  }
});

test('export endpoint ignores host headers and refuses request overrides', async t => {
  setEnv(t, 'ASTINUS_KIOSK_HTTPS_ORIGIN', 'https://kiosk.local:9443/');
  setEnv(t, 'JARVIS_TRUST_PROXY', 'yes');
  const path = '/api/config/center/kiosk/esphome';
  const results = [];
  const route = createSettingsAndIntegrationsRoutes({
    json: (_, status, body) => results.push({ status, body }),
    renderEspHomeYaml, configVault: { kioskLayout: () => null },
  });
  for (const suffix of ['', '?serverUrl=https://other.invalid']) {
    await route({ method: 'GET', url: path + suffix, headers: { host: 'other.invalid', 'x-forwarded-host': 'other.invalid' } }, {}, path);
  }
  assert.deepEqual(results.map(r => r.status), [200, 400]);
  assert.ok(results[0].body.yaml.includes('https://kiosk.local:9443'));
  assert.doesNotMatch(results[0].body.yaml, /other\.invalid/);
});

test('both local-only settings deny new cloud audio and model requests before dispatch', async t => {
  let calls = 0;
  const dispatch = () => { calls++; };
  for (const key of ['ASTINUS_PRIVACY_MODE', 'ASTINUS_EMAIL_PRIVACY_MODE']) {
    const env = { [key]: ' LOCAL_ONLY ', ASTINUS_STT_PROVIDER: 'groq', GROQ_API_KEY: 'fixture' };
    const router = new LlmRouter({ env, openaiRequest: dispatch, fetchImpl: dispatch });
    for (const provider of ['openai', 'anthropic', 'gemini', 'openrouter']) {
      await assert.rejects(router.responses({ body: { model: provider + ':sample' } }), { code: 'LOCAL_ONLY_BLOCKED' });
    }
    assert.throws(() => requireCloudProvider(env), { code: 'LOCAL_ONLY_BLOCKED' });
    assert.equal(resolveSttProvider({ env }), null);
    env.LOCAL_STT_URL = 'http://127.0.0.1:8080/transcribe';
    assert.equal(resolveSttProvider({ env }).provider, 'local');
    await assert.rejects(createDiscordAudio({ env, speechRenderer: dispatch }).speak('hej'), { code: 'LOCAL_ONLY_BLOCKED' });
  }
  setEnv(t, 'ASTINUS_PRIVACY_MODE', 'local_only');
  const route = createAssistantRoutes({ json: (_, status, data) => {
    assert.equal(status, 503);
    assert.equal(data.code, 'LOCAL_ONLY_BLOCKED');
  } });
  assert.equal(await route({ method: 'POST' }, {}, '/api/realtime'), true);
  assert.equal(calls, 0);
});

test('queued transcription observes local mode before sending audio', async () => {
  let calls = 0;
  const env = { GROQ_API_KEY: 'fixture' };
  const control = {
    current() {}, async reserve() { env.ASTINUS_PRIVACY_MODE = 'local_only'; },
    controlled: run => run(new AbortController().signal), async settle() {},
  };
  const audio = createDiscordAudio({ env, control, fetcher: () => { calls++; } });
  await assert.rejects(audio.transcribeAudioBuffer(Buffer.alloc(50)), { code: 'LOCAL_ONLY_BLOCKED' });
  assert.equal(calls, 0);
});

test('provider fetches reject redirects and malformed Ollama settings stay private', async () => {
  const seen = [];
  const env = { OLLAMA_BASE_URL: 'http://user:fixture@localhost', ANTHROPIC_API_KEY: 'fixture', GEMINI_API_KEY: 'fixture', OPENROUTER_API_KEY: 'fixture' };
  const router = new LlmRouter({ env, fetchImpl: async (_, init) => {
    seen.push(init.redirect);
    throw new Error('test stop');
  } });
  assert.equal(router.status().providers.ollama.baseUrl, null);
  env.OLLAMA_BASE_URL = 'http://localhost:11434';
  for (const provider of ['anthropic', 'gemini', 'openrouter', 'ollama']) {
    await assert.rejects(router.responses({ body: { model: provider + ':sample', input: 'hej' } }),
      provider === 'ollama' ? e => e.code === 'OLLAMA_UNAVAILABLE' && !e.message.includes('test stop') : /test stop/);
  }
  assert.deepEqual(seen, Array(4).fill('error'));
});

test('local-only web chat skips master dispatch even without a private flag', async t => {
  setEnv(t, 'ASTINUS_PRIVACY_MODE', 'local_only');
  const seen = [];
  const route = createAssistantRoutes({
    bodyJson: async () => ({ message: '!web test' }), json() {}, headers: v => v,
    redactSecrets: v => v, knownSecrets: () => [], handleMasterMessage: () => assert.fail('master'),
    processTextMessage: (_, channel, scope, options) => { seen.push(options.privateLocal); return 'ok'; },
    logError: (_, error) => { throw error; },
  });
  for (const path of ['/api/message', '/api/message/stream']) {
    await route({ method: 'POST' }, { writeHead() {}, write() {}, end() {} }, path);
  }
  assert.deepEqual(seen, [true, true]);
});
