// Zero-dependency structured observability: request correlation IDs (AsyncLocalStorage),
// JSON/human structured logging with secret redaction, crash telemetry, and /api/metrics.

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const requestContext = new AsyncLocalStorage();

export function currentCorrelationId() {
  return requestContext.getStore()?.correlationId || null;
}

export function runWithRequestContext(correlationId, fn) {
  const id = String(correlationId || '').trim().slice(0, 64) || randomUUID();
  return requestContext.run({ correlationId: id, startedAt: Date.now() }, fn);
}

/** Normalize dynamic path segments (UUIDs, numeric IDs, hex hashes) into low-cardinality route labels. */
export function normalizeRouteLabel(rawPath = '/') {
  const clean = String(rawPath || '/').split('?')[0];
  return clean
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:uuid')
    .replace(/\/[0-9a-f]{24,64}/gi, '/:hash')
    .replace(/\/\d+(?=\/|$)/g, '/:id')
    .slice(0, 96);
}

export class MetricsRegistry {
  constructor({ startedAt = Date.now() } = {}) {
    this.startedAt = startedAt;
    this.httpRequests = new Map();
    this.latencies = [];
    this.maxLatencySamples = 200;
    this.totalRequests = 0;
    this.total5xx = 0;
    this.backgroundErrors = new Map();
    this.uncaughtExceptions = 0;
    this.unhandledRejections = 0;
    this.lastCrash = null;
  }

  recordHttp({ method = 'GET', path = '/', status = 200, durationMs = 0 } = {}) {
    this.totalRequests += 1;
    const statusNum = Number(status) || 0;
    if (statusNum >= 500) this.total5xx += 1;
    const statusClass = statusNum >= 500 ? '5xx' : statusNum >= 400 ? '4xx' : statusNum >= 300 ? '3xx' : '2xx';
    const route = normalizeRouteLabel(path);
    const key = `${String(method).toUpperCase()} ${route} ${statusClass}`;
    this.httpRequests.set(key, (this.httpRequests.get(key) || 0) + 1);
    const dur = Math.max(0, Math.round(Number(durationMs) || 0));
    this.latencies.push(dur);
    if (this.latencies.length > this.maxLatencySamples) this.latencies.shift();
  }

  recordBackgroundError(component = 'unknown') {
    const key = String(component || 'unknown').slice(0, 48);
    this.backgroundErrors.set(key, (this.backgroundErrors.get(key) || 0) + 1);
  }

  recordCrash(kind, message = '') {
    if (kind === 'uncaughtException') this.uncaughtExceptions += 1;
    else if (kind === 'unhandledRejection') this.unhandledRejections += 1;
    this.lastCrash = {
      kind: String(kind),
      message: String(message || '').slice(0, 200),
      at: new Date().toISOString(),
    };
  }

  snapshot() {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const p50 = sorted.length ? sorted[Math.floor(sorted.length * 0.5)] : 0;
    const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0;
    const max = sorted.length ? sorted[sorted.length - 1] : 0;
    const mem = process.memoryUsage();
    return {
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      memoryMb: {
        rss: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heapUsed: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
        heapTotal: Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10,
      },
      http: {
        totalRequests: this.totalRequests,
        total5xx: this.total5xx,
        latencyMs: { p50, p95, max, samples: sorted.length },
        byRoute: Object.fromEntries([...this.httpRequests.entries()].slice(-80)),
      },
      backgroundErrors: Object.fromEntries(this.backgroundErrors.entries()),
      crashTelemetry: {
        uncaughtExceptions: this.uncaughtExceptions,
        unhandledRejections: this.unhandledRejections,
        lastCrash: this.lastCrash,
      },
    };
  }

  toPrometheus() {
    const snap = this.snapshot();
    const lines = [
      '# HELP astinus_uptime_seconds Process uptime in seconds',
      '# TYPE astinus_uptime_seconds gauge',
      `astinus_uptime_seconds ${snap.uptimeSeconds}`,
      '# HELP astinus_memory_rss_megabytes Resident set size in MB',
      '# TYPE astinus_memory_rss_megabytes gauge',
      `astinus_memory_rss_megabytes ${snap.memoryMb.rss}`,
      '# HELP astinus_http_requests_total Total HTTP requests handled',
      '# TYPE astinus_http_requests_total counter',
      `astinus_http_requests_total ${snap.http.totalRequests}`,
      '# HELP astinus_http_5xx_total Total HTTP 5xx responses',
      '# TYPE astinus_http_5xx_total counter',
      `astinus_http_5xx_total ${snap.http.total5xx}`,
      '# HELP astinus_http_latency_p95_ms Approximate p95 HTTP latency in ms',
      '# TYPE astinus_http_latency_p95_ms gauge',
      `astinus_http_latency_p95_ms ${snap.http.latencyMs.p95}`,
      '# HELP astinus_crash_events_total Uncaught exception and unhandled rejection telemetry count',
      '# TYPE astinus_crash_events_total counter',
      `astinus_crash_events_total{kind="uncaughtException"} ${snap.crashTelemetry.uncaughtExceptions}`,
      `astinus_crash_events_total{kind="unhandledRejection"} ${snap.crashTelemetry.unhandledRejections}`,
    ];
    return `${lines.join('\n')}\n`;
  }
}

export function createStructuredLogger({
  redact = text => text,
  jsonMode = () => String(process.env.ASTINUS_LOG_FORMAT || '').toLowerCase() === 'json',
  sink = console,
} = {}) {
  function emit(level, component, message, meta = null) {
    const safeMessage = redact(String(message || ''));
    const entry = {
      ts: new Date().toISOString(),
      level,
      correlationId: currentCorrelationId(),
      component: String(component || 'astinus'),
      message: safeMessage,
      ...(meta && typeof meta === 'object' ? { meta } : {}),
    };
    const isJson = typeof jsonMode === 'function' ? jsonMode() : Boolean(jsonMode);
    if (isJson) {
      const line = redact(JSON.stringify(entry));
      if (level === 'error') sink.error(line);
      else if (level === 'warn') sink.warn(line);
      else sink.log(line);
      return entry;
    }
    const prefix = entry.correlationId ? `[${entry.component} ${entry.correlationId.slice(0, 8)}]` : `[${entry.component}]`;
    if (level === 'error') sink.error(prefix, safeMessage);
    else if (level === 'warn') sink.warn(prefix, safeMessage);
    else sink.log(prefix, safeMessage);
    return entry;
  }

  return Object.freeze({
    info: (component, message, meta) => emit('info', component, message, meta),
    warn: (component, message, meta) => emit('warn', component, message, meta),
    error: (component, message, meta) => emit('error', component, message, meta),
  });
}
