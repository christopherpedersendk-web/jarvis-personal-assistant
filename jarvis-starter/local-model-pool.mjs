import { freemem } from 'node:os';
import { createOllamaClient, validateOllamaUrl } from './ollama-client.mjs';
import { containsSecret } from './privacy.mjs';

const roles = ['chat', 'mail', 'documents', 'briefing'];
const blocked = code => Object.assign(new Error('Den valgte lokale model er ikke tilgængelig.'), { code });
const safeModel = model => typeof model === 'string' && model.length <= 160 &&
  /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9][a-z0-9._-]*)?$/i.test(model) &&
  !/(?:^|[-:])cloud(?:$|[-:])/i.test(model) && !containsSecret(model);

// Only operator configuration selects a model. Never interpret the prompt as a route.
export function createLocalModelPool({ env = process.env, control = null, fetcher = fetch,
  now = () => new Date(), freeBytes = freemem } = {}) {
  let signature, active = 0;
  const samples = new Map();
  const clients = new Map();
  function config() {
    const url = String(env.OLLAMA_BASE_URL || '').trim();
    const model = String(env.OLLAMA_MODEL || '').trim() || 'llama3.2:3b';
    const overrides = Object.fromEntries(roles.map(role =>
      [role, String(env['ASTINUS_OLLAMA_' + role.toUpperCase() + '_MODEL'] || '').trim()]));
    const minFree = Number(env.ASTINUS_OLLAMA_MIN_FREE_MB || 0);
    const maxConcurrent = Number(env.ASTINUS_OLLAMA_MAX_CONCURRENT || 0);
    const key = JSON.stringify([url, model, overrides, minFree, maxConcurrent]);
    if (signature !== key) { clients.clear(); samples.clear(); signature = key; }
    return { key, url, model, overrides, minFree, maxConcurrent };
  }

  function select(role, explicit) {
    const cfg = config();
    const model = explicit ?? (cfg.overrides[role] || cfg.model);
    if (!safeModel(model)) throw blocked('OLLAMA_MODEL_INVALID');
    const url = cfg.url || (explicit ? 'http://127.0.0.1:11434' : '');
    const key = JSON.stringify([url, model]);
    if (!clients.has(key)) {
      if (clients.size >= 32) throw blocked('OLLAMA_MODEL_LIMIT');
      // Stop an in-flight reply from crossing a configuration boundary.
      const settings = { get OLLAMA_BASE_URL() { return config().key === cfg.key ? url : ''; }, OLLAMA_MODEL: model };
      clients.set(key, { client: createOllamaClient({ env: settings, now, fetcher, control }), checked: null });
    }
    return { cfg, entry: clients.get(key), model, url };
  }

  async function probe(entry) {
    const result = await entry.client.health();
    entry.checked = { at: now().getTime(), installed: result.modelInstalled === true };
    return result;
  }

  // Bounded per-role observations. Never retain prompts, completions, endpoints or error messages.
  function performanceFor(role) {
    const cfg = config();
    const list = samples.get(role) || [];
    const successfulMs = list.filter(x => x.outcome === 'ok').map(x => x.ms).sort((a, b) => a - b);
    const mid = Math.floor(successfulMs.length / 2);
    const blockedCount = list.filter(x => x.outcome === 'blocked').length;
    return { requests: list.length, successes: successfulMs.length, blocked: blockedCount,
      failures: list.length - successfulMs.length - blockedCount,
      medianMs: successfulMs.length ? (successfulMs[mid] + successfulMs[(successfulMs.length - 1) >> 1]) / 2 : null,
      lastMs: list.at(-1)?.ms ?? null, lastOutcome: list.at(-1)?.outcome ?? null,
      active, maxConcurrent: cfg.maxConcurrent, minFreeMB: cfg.minFree };
  }

  async function dispatch(role, explicit, operation) {
    const cfg = config();
    const started = performance.now();
    let acquired = false, outcome = 'failed';
    try {
      control?.assertAllowed?.(control?.current?.());
      if (!Number.isSafeInteger(cfg.maxConcurrent) || cfg.maxConcurrent < 0 ||
          (cfg.maxConcurrent && active >= cfg.maxConcurrent)) throw blocked('OLLAMA_BUSY');
      active++;
      acquired = true;
      const result = await invoke(role, explicit, operation);
      outcome = 'ok';
      return result;
    } catch (error) {
      if (['OLLAMA_BUSY', 'OLLAMA_COOLDOWN', 'OLLAMA_MEMORY_LIMIT', 'OLLAMA_MODEL_MISSING',
        'OLLAMA_MODEL_INVALID', 'ASSISTANT_STOPPED'].includes(error?.code)) outcome = 'blocked';
      throw error;
    } finally {
      if (acquired) active--;
      if (config().key === cfg.key) {
        const list = samples.get(role) || [];
        list.push({ outcome, ms: Math.round(performance.now() - started) });
        samples.set(role, list.slice(-32));
      }
    }
  }

  async function invoke(role, explicit, operation) {
    const { cfg, entry, url } = select(role, explicit);
    const scope = control?.current?.();
    control?.assertAllowed?.(scope);
    if (!url) throw blocked('OLLAMA_UNAVAILABLE');
    const host = new URL(validateOllamaUrl(url)).hostname;
    if (['localhost', '127.0.0.1', '[::1]'].includes(host) &&
        (!Number.isSafeInteger(cfg.minFree) || cfg.minFree < 0 || freeBytes() < cfg.minFree * 1024 ** 2))
      throw blocked('OLLAMA_MEMORY_LIMIT');
    // Preserve legacy single-model operation. Explicit task overrides require a recent local tag.
    if (!explicit && cfg.overrides[role]) {
      if (entry.client.status().retryAt) throw blocked('OLLAMA_COOLDOWN');
      if (!entry.checked || now().getTime() - entry.checked.at >= 60000) await probe(entry);
      if (config().key !== cfg.key) throw blocked('OLLAMA_CONFIG_CHANGED');
      control?.assertAllowed?.(scope);
      if (!entry.checked.installed) throw blocked('OLLAMA_MODEL_MISSING');
    }
    return operation(entry.client);
  }

  function forTask(role) {
    if (!roles.includes(role)) throw blocked('OLLAMA_ROLE_INVALID');
    return {
      status() {
        try { return select(role).entry.client.status(); }
        catch { return { configured: Boolean(config().url), model: null, reachable: false, error: 'Ugyldig lokal model.' }; }
      },
      async health() {
        let entry;
        try { entry = select(role).entry; } catch { return this.status(); }
        return probe(entry);
      },
      summarize: input => dispatch(role, null, client => client.summarize(input)),
      async summarizeWithFallback(input) {
        const scope = control?.current?.(), key = config().key;
        const check = () => {
          control?.assertAllowed?.(scope);
          if (config().key !== key) throw blocked('OLLAMA_CONFIG_CHANGED');
        };
        try { return await this.summarize(input); }
        catch (error) {
          if (['ASSISTANT_STOPPED', 'OLLAMA_CONFIG_CHANGED'].includes(error.code)) throw error;
          check();
          // The briefing service supplies only the already compiled local source list.
          const text = typeof input.fallback === 'function' ? await input.fallback() : input.fallback;
          check();
          return { provider: 'fallback', model: null, text: String(text || '') };
        }
      },
    };
  }
  return {
    forTask,
    chat: (model, operation) => dispatch('chat', model, client => client.runInference(operation)),
    status: () => Object.fromEntries(roles.map(role => [role, { ...forTask(role).status(), performance: performanceFor(role) }])),
  };
}
