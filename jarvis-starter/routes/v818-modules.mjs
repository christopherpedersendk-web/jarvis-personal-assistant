// Modular HTTP API Routes for v8.18.0:
// - Module 2: Økonomi- & Abonnements-radar (/api/finance/*)
// - Module 3: Dansk Frist- & Dokumentskanner (/api/deadlines/*)
// - Module 5: Familie- & Nødgenoprettelses-kit (/api/security/recovery/*)
// - Module 6b: Local Service Heartbeat Monitor (/api/ops/heartbeat)

import { parseBankCsv, analyzeFinanceRadar, buildCancellationDraft } from '../finance-radar.mjs';
import { scanDanishDocumentDeadlines } from '../danish-deadlines.mjs';
import { runDisasterRecoveryDrill, buildEmergencyRecoveryKit } from '../emergency-recovery.mjs';
import { LocalServiceHeartbeat } from '../service-heartbeat.mjs';

export function createV818ModuleRoutes({
  json,
  bodyJson,
  state,
  save = async () => {},
  mutateV5 = null,
  metrics = null,
  highChurnStore = null,
  subscriptions = null,
  emailAssistant = null,
  encryptedBackup = null,
  passwordVault = null,
  securityAudit = null,
  env = process.env,
  dataDir = '/opt/astinus/shared/data',
  fetchImpl = globalThis.fetch,
}) {
  const heartbeat = new LocalServiceHeartbeat({ fetchImpl });
  let lastDrill = null;

  function readDeadlines() {
    return Array.isArray(state?.danishDeadlines) ? state.danishDeadlines : [];
  }

  async function mutateDeadlines(fn) {
    if (typeof mutateV5 === 'function') {
      return await mutateV5(['danishDeadlines'], async () => {
        if (!Array.isArray(state.danishDeadlines)) state.danishDeadlines = [];
        const out = fn(state.danishDeadlines);
        await save();
        return out;
      });
    }
    if (!Array.isArray(state.danishDeadlines)) state.danishDeadlines = [];
    const out = fn(state.danishDeadlines);
    await save();
    return out;
  }

  function buildHeartbeatTargets() {
    const targets = [];
    const ollamaUrl = String(env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
    if (ollamaUrl) targets.push({ id: 'ollama', name: 'Lokal Ollama (Privatlivs-firewall)', url: `${ollamaUrl}/api/tags` });
    const lanUrl = String(env.JARVIS_LAN_AGENT_URL || '').trim().replace(/\/+$/, '');
    if (lanUrl) targets.push({ id: 'lan-agent', name: 'Lokal LAN-agent', url: `${lanUrl}/health` });
    const haUrl = String(env.HOME_ASSISTANT_URL || '').trim().replace(/\/+$/, '');
    if (haUrl) targets.push({ id: 'home-assistant', name: 'Home Assistant', url: `${haUrl}/api/` });
    const piUrl = String(env.PIHOLE_API_URL || '').trim().replace(/\/+$/, '');
    if (piUrl) targets.push({ id: 'pihole', name: 'Pi-hole DNS', url: piUrl });
    return targets;
  }

  return async function handleV818ModuleRoutes(req, res, path) {
    // --- Module 2: Økonomi- & Abonnements-radar ---
    if (req.method === 'POST' && path === '/api/finance/csv-analyze') {
      try {
        const input = await bodyJson(req, 2 * 1024 * 1024);
        const transactions = parseBankCsv(input?.csv || '');
        const subList = typeof subscriptions?.list === 'function' ? subscriptions.list() : (state.subscriptions || []);
        const report = analyzeFinanceRadar({
          transactions,
          subscriptions: subList,
          monthlyGroceryBudgetDkk: Number(input?.monthlyGroceryBudgetDkk) || 5500,
        });
        json(res, 200, { ok: true, report });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/finance/cancel-draft') {
      try {
        const input = await bodyJson(req, 8_000);
        const draft = buildCancellationDraft(input || {});
        if (input?.createEmailDraft && draft.to && emailAssistant?.proposeSend) {
          const queued = await emailAssistant.proposeSend({
            account: 'personal',
            to: draft.to,
            subject: draft.subject,
            body: draft.body,
          });
          json(res, 201, { ok: true, draft, queued });
          return true;
        }
        json(res, 200, { ok: true, draft });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    // --- Module 3: Dansk Frist- & Dokumentskanner ---
    if (req.method === 'GET' && path === '/api/deadlines') {
      const list = readDeadlines()
        .slice()
        .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
      json(res, 200, { ok: true, deadlines: list });
      return true;
    }

    if (req.method === 'POST' && path === '/api/deadlines/scan') {
      try {
        const input = await bodyJson(req, 64_000);
        const result = scanDanishDocumentDeadlines({
          title: input?.title || '',
          text: input?.text || '',
          source: input?.source || 'manual',
        });
        if (result.deadlines.length) {
          await mutateDeadlines(store => {
            for (const d of result.deadlines) {
              const exists = store.some(x => x.title === d.title && x.dueDate === d.dueDate && x.status === 'open');
              if (!exists) store.push(d);
            }
            if (store.length > 150) store.splice(0, store.length - 150);
          });
        }
        json(res, 200, { ok: true, ...result, allDeadlines: readDeadlines() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const dlCompleteMatch = path.match(/^\/api\/deadlines\/([^/]+)\/complete$/);
    if (req.method === 'POST' && dlCompleteMatch) {
      const id = decodeURIComponent(dlCompleteMatch[1]);
      const updated = await mutateDeadlines(store => {
        const item = store.find(d => d.id === id);
        if (!item) return null;
        item.status = 'completed';
        item.completedAt = new Date().toISOString();
        return { ...item };
      });
      if (!updated) { json(res, 404, { error: 'Fristen blev ikke fundet.' }); return true; }
      json(res, 200, { ok: true, deadline: updated, deadlines: readDeadlines() });
      return true;
    }

    // --- Module 5: Familie- & Nødgenoprettelses-kit ---
    if (req.method === 'POST' && path === '/api/security/recovery/drill') {
      try {
        lastDrill = await runDisasterRecoveryDrill({ encryptedBackup });
        securityAudit?.record?.('disaster_recovery_drill', { ok: lastDrill.ok, filename: lastDrill.filename || null });
        json(res, 200, { ok: true, drill: lastDrill });
      } catch (error) {
        json(res, 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/security/recovery/kit') {
      const kit = buildEmergencyRecoveryKit({
        serverHost: env.HOSTNAME || 'astinus-local',
        tailscaleUrl: env.ASTINUS_PUBLIC_URL || '',
        dataDir,
        backupDir: `${dataDir}/backups`,
        lastDrill,
        vaultEntryCount: passwordVault?.status?.()?.entryCount || 0,
      });
      json(res, 200, { ok: true, kit });
      return true;
    }

    // --- Module 6b: Local Service Heartbeat Monitor ---
    if (req.method === 'GET' && path === '/api/ops/heartbeat') {
      try {
        const result = await heartbeat.checkAll(buildHeartbeatTargets());
        json(res, 200, { ok: true, heartbeat: result });
      } catch (error) {
        json(res, 500, { error: error.message });
      }
      return true;
    }

    // --- P0-4: Structured Observability Metrics (/api/metrics) ---
    if (req.method === 'GET' && path === '/api/metrics') {
      if (!metrics) {
        json(res, 503, { error: 'Metrics ikke aktiveret.' });
        return true;
      }
      const u = new URL(req.url || '/api/metrics', 'http://localhost');
      if (u.searchParams.get('format') === 'prometheus') {
        res.writeHead(200, {
          'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(metrics.toPrometheus());
        return true;
      }
      json(res, 200, {
        ok: true,
        metrics: metrics.snapshot(),
        ...(highChurnStore ? { storage: highChurnStore.stats() } : {}),
      });
      return true;
    }

    return false;
  };
}
