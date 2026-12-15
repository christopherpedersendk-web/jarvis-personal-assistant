import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MetricsRegistry,
  createStructuredLogger,
  currentCorrelationId,
  normalizeRouteLabel,
  runWithRequestContext,
} from '../observability.mjs';
import { createV818ModuleRoutes } from '../routes/v818-modules.mjs';
import { createSecurityRoutes } from '../routes/security.mjs';
import { integrationCatalog } from '../integration-catalog.mjs';

const starterRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = dirname(starterRoot);

test('P0-4 Observability: AsyncLocalStorage correlationId, structured JSON logger with redaction, and MetricsRegistry', () => {
  assert.equal(currentCorrelationId(), null);
  const logs = [];
  const logger = createStructuredLogger({
    redact: s => s.replace(/SECRET123/g, '[REDACTED]'),
    jsonMode: () => true,
    sink: {
      log: line => logs.push({ stream: 'log', line }),
      warn: line => logs.push({ stream: 'warn', line }),
      error: line => logs.push({ stream: 'error', line }),
    },
  });

  runWithRequestContext('req-abc-123', () => {
    assert.equal(currentCorrelationId(), 'req-abc-123');
    logger.error('email', 'Failure with token SECRET123');
  });

  assert.equal(logs.length, 1);
  const parsed = JSON.parse(logs[0].line);
  assert.equal(parsed.correlationId, 'req-abc-123');
  assert.equal(parsed.level, 'error');
  assert.doesNotMatch(parsed.message, /SECRET123/);
  assert.match(parsed.message, /\[REDACTED\]/);

  assert.equal(normalizeRouteLabel('/api/deadlines/550e8400-e29b-41d4-a716-446655440000/complete'), '/api/deadlines/:uuid/complete');
  assert.equal(normalizeRouteLabel('/api/items/42?foo=bar'), '/api/items/:id');

  const metrics = new MetricsRegistry();
  metrics.recordHttp({ method: 'GET', path: '/api/health', status: 200, durationMs: 12 });
  metrics.recordHttp({ method: 'POST', path: '/api/deadlines/scan', status: 500, durationMs: 45 });
  metrics.recordBackgroundError('email-tick');
  metrics.recordCrash('unhandledRejection', 'test-rejection');

  const snap = metrics.snapshot();
  assert.equal(snap.http.totalRequests, 2);
  assert.equal(snap.http.total5xx, 1);
  assert.equal(snap.http.latencyMs.max, 45);
  assert.equal(snap.backgroundErrors['email-tick'], 1);
  assert.equal(snap.crashTelemetry.unhandledRejections, 1);

  const prom = metrics.toPrometheus();
  assert.match(prom, /astinus_http_requests_total 2/);
  assert.match(prom, /astinus_http_5xx_total 1/);
  assert.match(prom, /astinus_crash_events_total\{kind="unhandledRejection"\} 1/);
});

test('P0-4 & P2-3 HTTP routes: GET /api/metrics (JSON + Prometheus) and GET /api/security/audit/export (JSONL + CSV)', async () => {
  const metrics = new MetricsRegistry();
  metrics.recordHttp({ method: 'GET', path: '/api/metrics', status: 200, durationMs: 5 });

  const v818Handler = createV818ModuleRoutes({
    json: (res, status, data) => { res.status = status; res.data = data; },
    bodyJson: async () => ({}),
    state: {},
    metrics,
  });

  const jsonRes = {};
  assert.equal(await v818Handler({ method: 'GET', url: '/api/metrics' }, jsonRes, '/api/metrics'), true);
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.data.metrics.http.totalRequests, 1);

  const promRes = { headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b; } };
  assert.equal(await v818Handler({ method: 'GET', url: '/api/metrics?format=prometheus' }, promRes, '/api/metrics'), true);
  assert.equal(promRes.status, 200);
  assert.match(promRes.body, /astinus_http_requests_total 1/);

  const secHandler = createSecurityRoutes({
    json: (res, status, data) => { res.status = status; res.data = data; },
    bodyJson: async () => ({}),
    securityAudit: {
      recent: () => [
        { at: '2026-12-15T10:00:00Z', severity: 'info', event: 'login_ok', detail: { ip: '127.0.0.1' } },
      ],
    },
  });

  const jsonlRes = { headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b; } };
  assert.equal(await secHandler({ method: 'GET', url: '/api/security/audit/export?format=jsonl' }, jsonlRes, '/api/security/audit/export'), true);
  assert.equal(jsonlRes.status, 200);
  assert.equal(JSON.parse(jsonlRes.body.trim()).event, 'login_ok');

  const csvRes = { headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { this.body = b; } };
  assert.equal(await secHandler({ method: 'GET', url: '/api/security/audit/export?format=csv' }, csvRes, '/api/security/audit/export'), true);
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.body, /^timestamp,severity,event,detail\n/);
  assert.match(csvRes.body, /login_ok/);
});

test('P1-3 & P2-1/P2-2 hygiene: doctor checks v8.13+ files, catalog/README/env updated, fonts cached, WCAG AA subtle text', async () => {
  const doctorSrc = await readFile(join(starterRoot, 'scripts/doctor.mjs'), 'utf8');
  assert.match(doctorSrc, /password-vault\.enc\.json/);
  assert.match(doctorSrc, /browser-sessions\.json/);

  const catalog = integrationCatalog({});
  const ha = (catalog.providers || catalog).find(p => p.id === 'home-assistant');
  assert.equal(ha?.implementation, 'available');

  const envExample = await readFile(join(starterRoot, '.env.example'), 'utf8');
  for (const key of ['ASTINUS_LOG_FORMAT', 'OLLAMA_BASE_URL', 'ASTINUS_PUBLIC_URL', 'HIBP_API_KEY', 'ASTINUS_OFFSITE_BACKUP_URL']) {
    assert.match(envExample, new RegExp(`^${key}=`, 'm'));
  }

  const readme = await readFile(join(repoRoot, 'README.md'), 'utf8');
  assert.match(readme, /v8\.(19|2\d)\./);

  const styles = await readFile(join(starterRoot, 'public/styles.css'), 'utf8');
  assert.match(styles, /--text-subtle:\s*#8e897f;/);

  const manifest = JSON.parse(await readFile(join(starterRoot, 'public/manifest.json'), 'utf8'));
  assert.equal(manifest.background_color, '#0f1115');
  assert.equal(manifest.theme_color, '#0f1115');

  const sw = await readFile(join(starterRoot, 'public/sw.js'), 'utf8');
  assert.match(sw, /\/fonts\/cinzel\.woff2/);
  assert.match(sw, /\/fonts\/inter\.woff2/);
  assert.match(sw, /\/fonts\/jetbrains-mono\.woff2/);

  const html = await readFile(join(starterRoot, 'public/index.html'), 'utf8');
  assert.match(html, /id="astinus-status-pill" class="pill pill-neutral/);
  assert.match(html, /content="#0f1115"/);
});

test('P2-3 HighChurnStore: persists actionJournal, agentTasks, and pulse in SQLite WAL', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { HighChurnStore } = await import('../high-churn-store.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'ast-wal-'));
  const store = new HighChurnStore({ dbPath: join(dir, 'high-churn.sqlite') });
  store.upsertAction({ id: 'act-1', tool: 'test_tool', channel: 'text', status: 'running', at: '2026-12-15T10:00:00Z' });
  store.upsertAction({ id: 'act-1', tool: 'test_tool', channel: 'text', status: 'completed', at: '2026-12-15T10:00:00Z', finishedAt: '2026-12-15T10:00:01Z' });
  store.upsertAgentTask({ id: 'task-1', chainId: 'chain-1', stepIndex: 0, status: 'completed', assignedPeerName: 'ChatGPT' });
  store.syncPulse({ items: [{ id: 'p-1', kind: 'deadline', status: 'open', priority: 'high' }] });

  const stats = store.stats();
  assert.equal(stats.journalMode.toLowerCase(), 'wal');
  assert.equal(stats.counts.actionJournal, 1);
  assert.equal(stats.counts.agentTasks, 1);
  assert.equal(stats.counts.pulseItems, 1);
  assert.equal(store.listActions()[0].status, 'completed');
  assert.equal(store.listAgentTasks({ chainId: 'chain-1' })[0].id, 'task-1');
  assert.equal(store.listPulse({ status: 'open' })[0].id, 'p-1');
  store.close();
});

test('P2-3 AgentHub branching DAG playbooks: fan-out, fan-in join, whenRegex branching/skip, and cycle rejection', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { AgentHubService } = await import('../agent-hub.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'ast-dag-'));
  const hub = new AgentHubService({
    dataDir: dir,
    getPeers: () => [{ id: 'p-gpt', name: 'ChatGPT', kind: 'chatgpt', direction: 'outbound_llm', enabled: true }],
    llmRouter: {
      responses: async ({ body }) => {
        const text = JSON.stringify(body?.input || '');
        if (text.includes('ROOT_CHECK')) return { output_text: 'STATUS: ALERT_FOUND' };
        if (text.includes('BRANCH_ALERT')) return { output_text: 'Alert handled' };
        if (text.includes('BRANCH_OK')) return { output_text: 'All clear' };
        return { output_text: 'Merged summary' };
      },
    },
  });
  await hub.load();

  // Reject circular DAG
  await assert.rejects(
    () => hub.runChain({
      title: 'Cycle',
      goal: 'Test cycle',
      steps: [
        { nodeId: 'a', kind: 'chatgpt', instructions: 'A', dependsOn: ['b'] },
        { nodeId: 'b', kind: 'chatgpt', instructions: 'B', dependsOn: ['a'] },
      ],
    }),
    /Cirkulær afhængighed/,
  );

  // Run diamond DAG with conditional branching: root -> (alert_branch [matches], ok_branch [skipped]) -> join [always]
  const res = await hub.runChain({
    title: 'Diamond DAG',
    goal: 'Check alerts and summarize',
    steps: [
      { nodeId: 'root', kind: 'chatgpt', instructions: 'ROOT_CHECK' },
      { nodeId: 'alert_branch', kind: 'chatgpt', instructions: 'BRANCH_ALERT', dependsOn: ['root'], whenRegex: 'ALERT_FOUND' },
      { nodeId: 'ok_branch', kind: 'chatgpt', instructions: 'BRANCH_OK', dependsOn: ['root'], whenRegex: 'NO_ALERTS' },
      { nodeId: 'join', kind: 'chatgpt', instructions: 'MERGE', dependsOn: ['alert_branch', 'ok_branch'], runIf: 'always' },
    ],
  });
  const byNode = Object.fromEntries(res.tasks.map(t => [t.nodeId, t]));
  assert.equal(byNode.root.status, 'completed');
  assert.equal(byNode.alert_branch.status, 'completed');
  assert.equal(byNode.ok_branch.status, 'skipped');
  assert.equal(byNode.join.status, 'completed');
  assert.match(byNode.join.handoffContext, /Alert handled/);
});

