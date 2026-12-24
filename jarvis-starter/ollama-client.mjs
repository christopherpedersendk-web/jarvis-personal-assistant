import { rejectSecrets } from './privacy.mjs';

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const tailscale = host.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (tailscale) {
    const b = Number(tailscale[1]);
    return b >= 64 && b <= 127;
  }
  const rfc172 = host.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (rfc172) {
    const b = Number(rfc172[1]);
    return b >= 16 && b <= 31;
  }
  return false;
}

export function validateOllamaUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('OLLAMA_BASE_URL er ikke en gyldig URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('OLLAMA_BASE_URL skal være en ren HTTP/HTTPS-adresse uden credentials.');
  }
  if (!isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('OLLAMA_BASE_URL må kun pege på localhost, LAN (RFC1918) eller Tailscale.');
  }
  return parsed.origin;
}

export function createOllamaClient({
  env = process.env,
  control = null,
  fetcher = fetch,
  now = () => new Date(),
} = {}) {
  const resolveConfig = ({ throwOnInvalid = false } = {}) => {
    const rawUrl = String(env?.OLLAMA_BASE_URL || '').trim();
    const model = String(env?.OLLAMA_MODEL || 'llama3.2:3b').trim() || 'llama3.2:3b';
    if (!rawUrl) return { configured: false, origin: null, model };
    try {
      return { configured: true, origin: validateOllamaUrl(rawUrl), model };
    } catch (error) {
      if (throwOnInvalid) throw error;
      return { configured: false, origin: null, model, configError: error.message };
    }
  };
  // Validate immediately on startup if OLLAMA_BASE_URL is already set in env.
  resolveConfig({ throwOnInvalid: true });

  // Observations are ephemeral and specific to the current endpoint and model.
  let current;
  function observation(cfg) {
    if (current?.origin !== cfg.origin || current?.model !== cfg.model) {
      current = { origin: cfg.origin, model: cfg.model, reachable: null, installedModels: [],
        modelInstalled: null, lastCheckedAt: null, lastSuccessAt: null, failures: 0,
        blockedUntil: 0, probing: false, started: 0, reported: 0, generationReported: 0 };
    }
    return current;
  }

  function status() {
    const cfg = resolveConfig();
    const s = observation(cfg);
    return {
      configured: cfg.configured, endpoint: cfg.origin, model: cfg.model,
      reachable: s.reachable, installedModels: [...s.installedModels], modelInstalled: s.modelInstalled,
      lastCheckedAt: s.lastCheckedAt, lastSuccessAt: s.lastSuccessAt,
      consecutiveFailures: s.failures,
      retryAt: s.blockedUntil > now().getTime() ? new Date(s.blockedUntil).toISOString() : null,
    };
  }

  function report(s, order, reachable) {
    if (order < s.reported) return false;
    s.reported = order;
    s.reachable = reachable;
    s.lastCheckedAt = now().toISOString();
    return true;
  }

  const unavailable = code => Object.assign(new Error('Lokal Ollama er midlertidigt utilgængelig.'), { code });
  function assertCurrent(s) {
    if (observation(resolveConfig()) !== s) throw unavailable('OLLAMA_CONFIG_CHANGED');
  }

  async function runFetch(path, init = {}, timeoutMs = 15_000) {
    const cfg = resolveConfig({ throwOnInvalid: true });
    if (!cfg.configured) throw new Error('Ollama er ikke konfigureret (sæt OLLAMA_BASE_URL i Indstillinger eller .env).');
    const exec = async signal => {
      const response = await fetcher(new URL(path, cfg.origin), {
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        ...init,
      });
      if (!response.ok) throw new Error(`Ollama svarede HTTP ${response.status}.`);
      return response.json();
    };
    if (!control?.controlled) return exec(null);
    const scope = control.current?.();
    try { return await control.controlled(exec, scope); }
    catch (error) {
      // A transport may reject with AbortError before controlled() can recheck.
      control.assertAllowed?.(scope);
      throw error;
    }
  }

  async function health() {
    const cfg = resolveConfig();
    const s = observation(cfg);
    if (!cfg.configured) return { ...status(), reachable: false, ...(cfg.configError ? { error: cfg.configError } : {}) };
    const order = ++s.started;
    try {
      const data = await runFetch('/api/tags', { method: 'GET' }, 4_000);
      assertCurrent(s);
      if (!Array.isArray(data?.models)) throw unavailable('OLLAMA_INVALID_RESPONSE');
      if (report(s, order, true)) {
        const models = data.models.map(m => typeof m?.name === 'string' ? m.name.trim() : '').filter(Boolean);
        s.installedModels = models.slice(0, 30);
        s.modelInstalled = models.some(name => name === cfg.model || name === cfg.model + ':latest');
      }
      return status();
    } catch (error) {
      if (error?.code === 'ASSISTANT_STOPPED' || error?.code === 'OLLAMA_CONFIG_CHANGED') throw error;
      assertCurrent(s);
      if (report(s, order, false)) {
        s.installedModels = [];
        s.modelInstalled = null;
      }
      return { ...status(), error: 'Ollama kunne ikke kontrolleres.' };
    }
  }

  async function summarize({ system = 'Du er en kortfattet dansk assistent.', prompt, maxTokens = 300 }) {
    const cfg = resolveConfig({ throwOnInvalid: true });
    if (!cfg.configured) throw new Error('Ollama er ikke konfigureret.');
    const cleanPrompt = String(prompt || '').trim().slice(0, 6000);
    if (!cleanPrompt) throw new Error('Tom prompt til lokal opsummering.');
    rejectSecrets(cleanPrompt);
    return runInference(async () => {
      const data = await runFetch(
        '/api/generate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: cfg.model,
            system: String(system || '').slice(0, 800),
            prompt: cleanPrompt,
            stream: false,
            options: { num_predict: Math.max(32, Math.min(800, Number(maxTokens) || 300)), temperature: 0.2 },
          }),
        },
        25_000
      );
      const text = typeof data?.response === 'string' ? data.response.trim() : '';
      if (!text || data.error || data.done === false) throw unavailable('OLLAMA_INVALID_RESPONSE');
      return { provider: 'ollama', model: cfg.model, text };
    });
  }

  // Local chat and generation share the same per-model recovery state.
  async function runInference(operation) {
    const scope = control?.current?.();
    const cfg = resolveConfig({ throwOnInvalid: true });
    if (!cfg.configured) throw unavailable('OLLAMA_UNAVAILABLE');
    const s = observation(cfg);
    control?.assertAllowed?.(scope);
    if (s.blockedUntil > now().getTime() || s.probing) throw unavailable('OLLAMA_COOLDOWN');
    const probe = s.blockedUntil > 0;
    if (probe) s.probing = true;
    const order = ++s.started;
    try {
      const result = await operation();
      assertCurrent(s);
      control?.assertAllowed?.(scope);
      if (order >= s.generationReported) {
        s.generationReported = order;
        s.failures = 0;
        s.blockedUntil = 0;
        s.lastSuccessAt = now().toISOString();
      }
      if (report(s, order, true)) s.modelInstalled = true;
      return result;
    } catch (error) {
      control?.assertAllowed?.(scope);
      if (error?.name === "AbortError") throw error;
      if (error?.code === 'ASSISTANT_STOPPED' || error?.code === 'OLLAMA_CONFIG_CHANGED') throw error;
      assertCurrent(s);
      if (order >= s.generationReported) {
        s.generationReported = order;
        s.failures++;
        if (s.failures >= 2) s.blockedUntil = now().getTime() + Math.min(60_000, 5000 * 2 ** (s.failures - 2));
      }
      if (report(s, order, false)) {
        s.installedModels = [];
        s.modelInstalled = null;
      }
      throw Object.assign(unavailable('OLLAMA_UNAVAILABLE'), Number.isInteger(error?.providerStatus) ? { providerStatus: error.providerStatus } : {});
    } finally {
      if (probe) s.probing = false;
    }
  }

  async function summarizeWithFallback({ system, prompt, maxTokens = 300, fallback }) {
    const scope = control?.current?.();
    const cfg = resolveConfig();
    const initial = observation(cfg);
    if (cfg.configured) {
      try {
        return await summarize({ system, prompt, maxTokens });
      } catch (error) {
        if (error?.code === 'ASSISTANT_STOPPED' || error?.code === 'OLLAMA_CONFIG_CHANGED') throw error;
      }
    }
    control?.assertAllowed?.(scope);
    assertCurrent(initial);
    const text = typeof fallback === 'function' ? await fallback() : String(fallback || '');
    control?.assertAllowed?.(scope);
    assertCurrent(initial);
    return { provider: 'fallback', model: null, text: String(text || '') };
  }

  return {
    status,
    health,
    runInference,
    summarize,
    summarizeWithFallback,
  };
}
