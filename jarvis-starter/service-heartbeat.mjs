// Module 6b: Local Service Heartbeat Monitor (Uptime Kuma-style lightweight monitor, zero runtime deps).
// Strictly restricted to loopback / RFC 1918 / Tailscale (100.64.0.0/10) local services.

const SAFE_LOCAL_HOST_RE = /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|[a-z0-9-]+\.local|[a-z0-9-]+(?:\.[a-z0-9-]+)?\.ts\.net)$/i;

export function isSafeLocalServiceUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    if (u.username || u.password) return false;
    return SAFE_LOCAL_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

export class LocalServiceHeartbeat {
  constructor({ targets = [], fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
    this.targets = Array.isArray(targets) ? targets : [];
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.history = new Map();
  }

  async checkAll(extraTargets = []) {
    const list = [...this.targets, ...(Array.isArray(extraTargets) ? extraTargets : [])]
      .filter(t => t && t.name && isSafeLocalServiceUrl(t.url));
    const results = [];
    const checkedAt = this.now().toISOString();

    for (const target of list.slice(0, 16)) {
      const prev = this.history.get(target.id || target.name) || { consecutiveFailures: 0 };
      const started = Date.now();
      let ok = false;
      let status = null;
      let error = null;
      try {
        const res = await this.fetchImpl(target.url, {
          method: 'GET',
          headers: target.headers || {},
          signal: AbortSignal.timeout(target.timeoutMs || 3500),
        });
        status = res.status;
        ok = res.status >= 200 && res.status < 500;
      } catch (err) {
        error = String(err?.message || 'Ingen forbindelse').slice(0, 140);
      }
      const latencyMs = Date.now() - started;
      const consecutiveFailures = ok ? 0 : (prev.consecutiveFailures || 0) + 1;
      const entry = {
        id: target.id || target.name,
        name: target.name,
        url: target.url,
        ok,
        status,
        latencyMs,
        consecutiveFailures,
        error,
        checkedAt,
      };
      this.history.set(entry.id, entry);
      results.push(entry);
    }

    const downCount = results.filter(r => !r.ok).length;
    return {
      checkedAt,
      total: results.length,
      upCount: results.length - downCount,
      downCount,
      services: results,
    };
  }

  snapshot() {
    const services = [...this.history.values()];
    const downCount = services.filter(s => !s.ok).length;
    return {
      total: services.length,
      upCount: services.length - downCount,
      downCount,
      services,
    };
  }
}
