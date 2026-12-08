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

  let lastCheckedAt = null;
  let reachable = null;
  let installedModels = [];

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
    return control?.controlled ? control.controlled(exec) : exec(null);
  }

  async function health() {
    const cfg = resolveConfig();
    if (!cfg.configured) return { configured: false, reachable: false, model: cfg.model, installedModels: [], ...(cfg.configError ? { error: cfg.configError } : {}) };
    try {
      const data = await runFetch('/api/tags', { method: 'GET' }, 4_000);
      installedModels = (Array.isArray(data?.models) ? data.models : [])
        .map(m => String(m?.name || '').trim())
        .filter(Boolean)
        .slice(0, 30);
      reachable = true;
      lastCheckedAt = now().toISOString();
      return {
        configured: true,
        reachable: true,
        endpoint: cfg.origin,
        model: cfg.model,
        modelInstalled: installedModels.some(m => m === cfg.model || m.startsWith(`${cfg.model}:`)),
        installedModels,
        lastCheckedAt,
      };
    } catch (error) {
      reachable = false;
      lastCheckedAt = now().toISOString();
      return {
        configured: true,
        reachable: false,
        endpoint: cfg.origin,
        model: cfg.model,
        error: error.message,
        lastCheckedAt,
      };
    }
  }

  async function summarize({ system = 'Du er en kortfattet dansk assistent.', prompt, maxTokens = 300 }) {
    const cfg = resolveConfig({ throwOnInvalid: true });
    if (!cfg.configured) throw new Error('Ollama er ikke konfigureret.');
    const cleanPrompt = String(prompt || '').trim().slice(0, 6000);
    if (!cleanPrompt) throw new Error('Tom prompt til lokal opsummering.');
    rejectSecrets(cleanPrompt);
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
    const text = String(data?.response || '').trim();
    if (!text) throw new Error('Ollama returnerede et tomt svar.');
    reachable = true;
    lastCheckedAt = now().toISOString();
    return { provider: 'ollama', model: cfg.model, text };
  }

  async function summarizeWithFallback({ system, prompt, maxTokens = 300, fallback }) {
    const cfg = resolveConfig();
    if (cfg.configured) {
      try {
        return await summarize({ system, prompt, maxTokens });
      } catch {
        // Fall through seamlessly to primary/deterministic fallback.
      }
    }
    const text = typeof fallback === 'function' ? await fallback() : String(fallback || '');
    return { provider: 'fallback', model: null, text: String(text || '') };
  }

  return {
    status: () => {
      const cfg = resolveConfig();
      return {
        configured: cfg.configured,
        endpoint: cfg.origin,
        model: cfg.model,
        reachable,
        installedModels,
        lastCheckedAt,
      };
    },
    health,
    summarize,
    summarizeWithFallback,
  };
}
