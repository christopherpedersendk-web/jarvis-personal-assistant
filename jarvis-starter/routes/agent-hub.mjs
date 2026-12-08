// Modular Multi-Agent Federation Hub HTTP Routes (v8.2.0):
// - Public scoped peer routes: POST /api/agent-hub/mcp (MCP JSON-RPC 2.0) & POST /api/agent-hub/callback/:taskId
// - Owner routes: /api/agent-hub, peers CRUD/rotation/setup, tasks, multi-agent chains, approvals & Flow (Veo/Imagen) studio

import { buildMcpClientConfig } from '../agent-hub.mjs';

function extractBearer(req) {
  const auth = String(req.headers.authorization || '').trim();
  if (!auth.toLowerCase().startsWith('bearer ')) return '';
  return auth.slice(7).trim();
}

function resolveRequestBaseUrl(req) {
  const proto = String(process.env.JARVIS_TRUST_PROXY === 'yes' && req.headers['x-forwarded-proto']
    ? req.headers['x-forwarded-proto']
    : (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
  const host = String(process.env.JARVIS_TRUST_PROXY === 'yes' && req.headers['x-forwarded-host']
    ? req.headers['x-forwarded-host']
    : (req.headers.host || '127.0.0.1:8787')).split(',')[0].trim();
  return `${proto}://${host}`;
}

export function createAgentHubRoutes({
  json,
  bodyJson,
  configVault = null,
  agentHub = null,
  githubHub = null,
  learningBridge = null,
  securityAudit = null,
  checkRateLimit = null,
  clientIpKey = () => 'unknown',
}) {
  async function handlePublicPeerRoutes(req, res, path) {
    if (req.method === 'POST' && path === '/api/agent-hub/mcp') {
      if (!configVault || !agentHub) {
        json(res, 503, { error: 'Agent Hub er ikke tilgængelig.' });
        return true;
      }
      const ip = clientIpKey(req);
      if (typeof checkRateLimit === 'function') {
        const lim = checkRateLimit('agent-hub-mcp', ip, 120, 60_000);
        if (!lim.allowed) {
          json(res, 429, { error: 'For mange MCP-kald.' }, { 'Retry-After': String(lim.retryAfterSec) });
          return true;
        }
        lim.record();
      }
      const token = extractBearer(req);
      const peer = configVault.authenticateAgentPeer(token);
      if (!peer) {
        securityAudit?.record?.('agent_hub_auth_failed', { path }, { severity: 'warn', ip });
        json(res, 401, { error: 'Ugyldig eller tilbagekaldt agent-token (kræver Bearer asta_...).' });
        return true;
      }
      configVault.touchAgentPeer(peer.id).catch(() => {});
      try {
        const rpc = await bodyJson(req, 64_000);
        const result = await agentHub.handleMcpJsonRpc(peer, rpc);
        json(res, 200, result);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const cbMatch = path.match(/^\/api\/agent-hub\/callback\/([^/]+)$/);
    if (req.method === 'POST' && cbMatch) {
      if (!configVault || !agentHub) {
        json(res, 503, { error: 'Agent Hub er ikke tilgængelig.' });
        return true;
      }
      const ip = clientIpKey(req);
      const token = extractBearer(req);
      const peer = configVault.authenticateAgentPeer(token);
      if (!peer) {
        securityAudit?.record?.('agent_hub_auth_failed', { path: '/api/agent-hub/callback' }, { severity: 'warn', ip });
        json(res, 401, { error: 'Ugyldig agent-token.' });
        return true;
      }
      configVault.touchAgentPeer(peer.id).catch(() => {});
      try {
        const input = await bodyJson(req, 64_000);
        const out = await agentHub.handleCallback(peer, decodeURIComponent(cbMatch[1]), input || {});
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    return false;
  }

  async function handleOwnerRoutes(req, res, path) {
    if (!path.startsWith('/api/agent-hub')) return false;
    if (!configVault || !agentHub) {
      json(res, 503, { error: 'Agent Hub er ikke tilgængelig.' });
      return true;
    }

    const baseUrl = resolveRequestBaseUrl(req);

    if (req.method === 'GET' && path === '/api/agent-hub') {
      json(res, 200, { ok: true, hub: agentHub.snapshot({ baseUrl }) });
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/peers') {
      try {
        const input = await bodyJson(req, 12_000);
        const created = await configVault.addAgentPeer(input || {});
        securityAudit?.record?.('agent_hub_peer_added', { name: created.peer.name, kind: created.peer.kind, direction: created.peer.direction });
        // One-time plaintext token return (encrypted at rest, never returned again).
        res.writeHead(201, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: true,
          peer: created.peer,
          token: created.token,
          setup: buildMcpClientConfig({ peer: created.peer, baseUrl }),
          hub: agentHub.snapshot({ baseUrl }),
        }));
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const rotateMatch = path.match(/^\/api\/agent-hub\/peers\/([^/]+)\/rotate$/);
    if (req.method === 'POST' && rotateMatch) {
      try {
        const rotated = await configVault.rotateAgentPeerToken(decodeURIComponent(rotateMatch[1]));
        securityAudit?.record?.('agent_hub_peer_rotated', { id: rotated.peer.id, name: rotated.peer.name }, { severity: 'warn' });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: true,
          peer: rotated.peer,
          token: rotated.token,
          setup: buildMcpClientConfig({ peer: rotated.peer, baseUrl }),
          hub: agentHub.snapshot({ baseUrl }),
        }));
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    const setupMatch = path.match(/^\/api\/agent-hub\/peers\/([^/]+)\/setup$/);
    if (req.method === 'GET' && setupMatch) {
      const peer = configVault.listAgentPeers().find(p => p.id === decodeURIComponent(setupMatch[1]));
      if (!peer) {
        json(res, 404, { error: 'Agent blev ikke fundet.' });
        return true;
      }
      json(res, 200, { ok: true, setup: buildMcpClientConfig({ peer, baseUrl }) });
      return true;
    }

    const deletePeerMatch = path.match(/^\/api\/agent-hub\/peers\/([^/]+)$/);
    if (req.method === 'DELETE' && deletePeerMatch) {
      try {
        const removed = await configVault.deleteAgentPeer(decodeURIComponent(deletePeerMatch[1]));
        securityAudit?.record?.('agent_hub_peer_deleted', { id: removed.id }, { severity: 'warn' });
        json(res, 200, { ok: true, ...removed, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/tasks') {
      try {
        const input = await bodyJson(req, 16_000);
        const task = await agentHub.createTask({
          title: input?.title,
          instructions: input?.instructions,
          assignedPeerId: input?.assignedPeerId || input?.peerId || '',
          assignedKind: input?.assignedKind || input?.kind || '',
          createdBy: 'owner',
          handoffContext: input?.handoffContext || '',
          schedule: input?.schedule || null,
          requireApproval: Boolean(input?.requireApproval),
          mediaRequest: input?.mediaRequest || null,
          autoRun: input?.autoRun !== false,
        });
        json(res, 201, { ok: true, task, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/chains') {
      try {
        const input = await bodyJson(req, 24_000);
        const out = await agentHub.runChain({
          title: input?.title || input?.goal,
          goal: input?.goal,
          steps: input?.steps,
          repo: input?.repo || '',
          createdBy: 'owner',
        });
        json(res, 201, { ...out, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/github/config') {
      try {
        const input = await bodyJson(req, 12_000);
        const githubHubPublic = await configVault.updateGithubHub(input || {});
        securityAudit?.record?.('github_hub_config_updated', {
          enabled: githubHubPublic.enabled,
          hasToken: githubHubPublic.hasToken,
          allowedRepos: githubHubPublic.allowedRepos.length,
        });
        json(res, 200, { ok: true, githubHub: githubHubPublic, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/github/test') {
      if (!githubHub) {
        json(res, 503, { error: 'GitHub Projekt-Broker er ikke tilgængelig.' });
        return true;
      }
      try {
        const result = await githubHub.testConnection();
        json(res, 200, { ...result, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 502, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/agent-hub/github/repos') {
      if (!githubHub) {
        json(res, 503, { error: 'GitHub Projekt-Broker er ikke tilgængelig.' });
        return true;
      }
      try {
        const out = await githubHub.listRepos();
        json(res, 200, { ok: true, ...out });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/github/inspect') {
      if (!githubHub) {
        json(res, 503, { error: 'GitHub Projekt-Broker er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 8_000);
        const action = String(input?.action || 'issues').toLowerCase();
        let data;
        if (action === 'issues') {
          data = await githubHub.listIssues({ repo: input?.repo, state: input?.state || 'open', limit: input?.limit || 15 });
        } else if (action === 'prs') {
          data = await githubHub.listPullRequests({ repo: input?.repo, state: input?.state || 'open', limit: input?.limit || 15 });
        } else if (action === 'commits') {
          data = await githubHub.listCommits({ repo: input?.repo, ref: input?.ref || '', limit: input?.limit || 10 });
        } else if (action === 'file') {
          data = await githubHub.readFile({ repo: input?.repo, path: input?.path || '', ref: input?.ref || '' });
        } else if (action === 'dir') {
          data = await githubHub.listDirectory({ repo: input?.repo, path: input?.path || '', ref: input?.ref || '' });
        } else {
          throw Object.assign(new Error('Ukendt inspect-handling (brug issues, prs, commits, file eller dir).'), { status: 400 });
        }
        json(res, 200, { ok: true, action, data });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/github/propose') {
      try {
        const input = await bodyJson(req, 16_000);
        const task = await agentHub.proposeGithubAction({
          kind: input?.kind,
          repo: input?.repo,
          title: input?.title || '',
          body: input?.body || '',
          labels: input?.labels || [],
          issueNumber: input?.issueNumber || null,
          head: input?.head || '',
          base: input?.base || 'main',
          createdBy: 'owner',
        });
        json(res, 201, { ok: true, task, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/flow/generate') {
      try {
        const input = await bodyJson(req, 12_000);
        const mode = input?.mode === 'video' ? 'video' : 'image';
        const prompt = String(input?.prompt || '').trim();
        if (!prompt) throw Object.assign(new Error('Angiv en prompt til Google Flow (Veo / Imagen).'), { status: 400 });
        const task = await agentHub.createTask({
          title: `Google Flow (${mode === 'video' ? 'Veo Video' : 'Imagen Billede'})`,
          instructions: prompt,
          assignedKind: 'flow',
          createdBy: 'owner',
          requireApproval: false, // Direct owner click in Flow Studio UI
          mediaRequest: {
            mode,
            prompt,
            aspectRatio: input?.aspectRatio || '16:9',
          },
          autoRun: true,
        });
        json(res, 201, { ok: true, task, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const pollMatch = path.match(/^\/api\/agent-hub\/flow\/([^/]+)\/poll$/);
    if (req.method === 'POST' && pollMatch) {
      try {
        const out = await agentHub.pollFlowMedia(decodeURIComponent(pollMatch[1]));
        json(res, 200, { ...out, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const approveMatch = path.match(/^\/api\/agent-hub\/tasks\/([^/]+)\/approve$/);
    if (req.method === 'POST' && approveMatch) {
      try {
        const task = await agentHub.approveTask(decodeURIComponent(approveMatch[1]));
        json(res, 200, { ok: true, task, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const cancelMatch = path.match(/^\/api\/agent-hub\/tasks\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && cancelMatch) {
      try {
        const task = await agentHub.cancelTask(decodeURIComponent(cancelMatch[1]));
        json(res, 200, { ok: true, task, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/agent-hub/learning/profile') {
      if (!learningBridge) {
        json(res, 503, { error: 'Læringsbroen er ikke tilgængelig.' });
        return true;
      }
      json(res, 200, { ...learningBridge.buildProfileBriefing(), stats: learningBridge.stats() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/learning/import') {
      if (!learningBridge) {
        json(res, 503, { error: 'Læringsbroen er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 5_000_000);
        const out = await learningBridge.importExternalSession({
          source: input?.source || 'auto',
          title: input?.title || '',
          content: input?.content ?? '',
          extractLearnings: input?.extractLearnings !== false,
          useLlm: Boolean(input?.useLlm),
        });
        json(res, 201, { ...out, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const distillMatch = path.match(/^\/api\/agent-hub\/learning\/distill\/([^/]+)$/);
    if (req.method === 'POST' && distillMatch) {
      try {
        const input = await bodyJson(req, 4_000).catch(() => ({}));
        const out = await agentHub.distillTask(decodeURIComponent(distillMatch[1]), {
          useLlm: Boolean(input?.useLlm),
        });
        json(res, 200, { ...out, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    return false;
  }

  return { handlePublicPeerRoutes, handleOwnerRoutes };
}
