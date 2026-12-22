// Modular Multi-Agent Federation Hub HTTP Routes (v8.2.0 – v8.7.0):
// - Public scoped peer routes: POST /api/agent-hub/mcp (MCP JSON-RPC 2.0) & POST /api/agent-hub/callback/:taskId
// - Public OAuth 2.1 + PKCE (S256) routes for hosted ChatGPT Web / Mobile Custom MCP Connectors:
//   GET /.well-known/oauth-protected-resource, GET /.well-known/oauth-authorization-server,
//   POST /oauth/register, GET/POST /oauth/authorize, POST /oauth/token
// - Owner routes: /api/agent-hub, peers CRUD/rotation/setup, OAuth guide, tasks, multi-agent chains, approvals & Flow (Veo/Imagen) studio

import { buildMcpClientConfig } from '../agent-hub.mjs';
import {
  buildProtectedResourceMetadata,
  buildAuthServerMetadata,
  buildChatGptConnectorGuide,
  renderConsentHtml,
} from '../mcp-oauth.mjs';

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

async function parseFormOrJsonBody(req, bodyTextFn, limit = 16_000) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  const raw = await bodyTextFn(req, limit);
  if (ct.includes('application/json')) {
    try { return { fields: JSON.parse(raw || '{}'), multi: {} }; } catch { throw new Error('Ugyldig JSON.'); }
  }
  const params = new URLSearchParams(raw);
  const fields = {};
  const multi = {};
  for (const [k, v] of params.entries()) {
    if (!(k in fields)) fields[k] = v;
    if (!multi[k]) multi[k] = [];
    multi[k].push(v);
  }
  return { fields, multi };
}

function sendOAuthHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });
  res.end(html);
}

function sendOAuthRedirect(res, redirectUri, params = {}) {
  const target = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v) !== '') target.searchParams.set(k, String(v));
  }
  res.writeHead(302, {
    Location: target.toString(),
    'Cache-Control': 'no-store',
    Pragma: 'no-cache',
    'Referrer-Policy': 'no-referrer',
  });
  res.end();
}

export function createAgentHubRoutes({
  json,
  bodyJson,
  bodyText = null,
  configVault = null,
  agentHub = null,
  githubHub = null,
  learningBridge = null,
  mcpOAuth = null,
  isOwnerAuthenticated = () => false,
  verifyOwnerToken = () => false,
  securityAudit = null,
  checkRateLimit = null,
  clientIpKey = () => 'unknown',
}) {
  async function handlePublicPeerRoutes(req, res, path) {
    const baseUrl = resolveRequestBaseUrl(req);

    // OAuth 2.1 Protected Resource Metadata (RFC 9728) & Authorization Server Metadata (RFC 8414)
    if (req.method === 'GET' && (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/api/agent-hub/mcp')) {
      json(res, 200, buildProtectedResourceMetadata(baseUrl), { 'Cache-Control': 'public, max-age=300' });
      return true;
    }
    if (req.method === 'GET' && path === '/.well-known/oauth-authorization-server') {
      json(res, 200, buildAuthServerMetadata(baseUrl), { 'Cache-Control': 'public, max-age=300' });
      return true;
    }

    // Dynamic Client Registration (RFC 7591) for hosted ChatGPT / MCP clients
    if (req.method === 'POST' && path === '/oauth/register') {
      if (!mcpOAuth) {
        json(res, 503, { error: 'server_error', error_description: 'OAuth 2.1 er ikke aktiveret.' });
        return true;
      }
      const ip = clientIpKey(req);
      if (typeof checkRateLimit === 'function') {
        const lim = checkRateLimit('oauth-register', ip, 15, 60 * 60 * 1000);
        if (!lim.allowed) {
          json(res, 429, { error: 'temporarily_unavailable', error_description: 'For mange klientregistreringer.' }, { 'Retry-After': String(lim.retryAfterSec) });
          return true;
        }
        lim.record();
      }
      try {
        const input = await bodyJson(req, 8_000);
        const client = await mcpOAuth.registerClient(input || {});
        securityAudit?.record?.('agent_hub_oauth_client_registered', { clientId: client.client_id, clientName: client.client_name }, { ip });
        json(res, 201, client, { 'Cache-Control': 'no-store' });
      } catch (error) {
        json(res, error.status || 400, {
          error: error.oauthError || 'invalid_client_metadata',
          error_description: error.message,
        }, { 'Cache-Control': 'no-store' });
      }
      return true;
    }

    // Owner-Approved Authorization Endpoint (OAuth 2.1 + mandatory PKCE S256)
    if (req.method === 'GET' && path === '/oauth/authorize') {
      if (!mcpOAuth) {
        json(res, 503, { error: 'server_error', error_description: 'OAuth 2.1 er ikke aktiveret.' });
        return true;
      }
      try {
        const params = new URL(req.url, 'http://localhost').searchParams;
        const validated = mcpOAuth.validateAuthorizeRequest(params, { baseUrl });
        const csrfToken = mcpOAuth.createConsentChallenge(validated);
        const ownerAuthed = Boolean(isOwnerAuthenticated(req));
        const html = renderConsentHtml({
          client: validated.client,
          redirectUri: validated.redirectUri,
          scopes: validated.scopes,
          csrfToken,
          authenticated: ownerAuthed,
        });
        sendOAuthHtml(res, 200, html);
      } catch (error) {
        json(res, error.status || 400, {
          error: error.oauthError || 'invalid_request',
          error_description: error.message,
        }, { 'Cache-Control': 'no-store' });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/oauth/authorize') {
      if (!mcpOAuth || typeof bodyText !== 'function') {
        json(res, 503, { error: 'server_error', error_description: 'OAuth 2.1 er ikke aktiveret.' });
        return true;
      }
      const ip = clientIpKey(req);
      let parsed;
      try {
        parsed = await parseFormOrJsonBody(req, bodyText, 12_000);
      } catch (error) {
        json(res, 400, { error: 'invalid_request', error_description: error.message });
        return true;
      }
      const { fields, multi } = parsed;
      const csrfToken = String(fields.csrf_token || '').trim();
      const challenge = mcpOAuth.consumeConsentChallenge(csrfToken);
      if (!challenge) {
        json(res, 400, { error: 'invalid_request', error_description: 'Godkendelsessessionen er udløbet eller ugyldig. Start forbindelsen igen fra klienten.' });
        return true;
      }
      const decision = String(fields.decision || '').trim().toLowerCase();
      if (decision === 'deny') {
        securityAudit?.record?.('agent_hub_oauth_denied', { clientId: challenge.clientId, clientName: challenge.clientName }, { ip });
        sendOAuthRedirect(res, challenge.redirectUri, { error: 'access_denied', state: challenge.state });
        return true;
      }

      let ownerOk = Boolean(isOwnerAuthenticated(req));
      if (!ownerOk) {
        if (typeof checkRateLimit === 'function') {
          const lim = checkRateLimit('oauth-authorize-login', ip, 10, 15 * 60 * 1000);
          if (!lim.allowed) {
            securityAudit?.record?.('agent_hub_oauth_rate_limited', { clientId: challenge.clientId }, { severity: 'high', ip });
            json(res, 429, { error: 'temporarily_unavailable', error_description: 'For mange forkerte loginforsøg. Prøv igen senere.' }, { 'Retry-After': String(lim.retryAfterSec) });
            return true;
          }
          ownerOk = Boolean(verifyOwnerToken(fields.owner_token));
          if (!ownerOk) {
            lim.record();
          } else {
            lim.clear?.();
          }
        } else {
          ownerOk = Boolean(verifyOwnerToken(fields.owner_token));
        }
      }

      if (!ownerOk) {
        securityAudit?.record?.('agent_hub_oauth_auth_failed', { clientId: challenge.clientId }, { severity: 'warn', ip });
        const client = mcpOAuth.getClient(challenge.clientId) || { client_id: challenge.clientId, client_name: challenge.clientName };
        const nextCsrf = mcpOAuth.createConsentChallenge({
          client,
          clientId: challenge.clientId,
          redirectUri: challenge.redirectUri,
          codeChallenge: challenge.codeChallenge,
          state: challenge.state,
          scopes: challenge.scopes,
        });
        const html = renderConsentHtml({
          client,
          redirectUri: challenge.redirectUri,
          scopes: challenge.scopes,
          csrfToken: nextCsrf,
          authenticated: false,
          errorMessage: 'Forkert ASTINUS ejeradgangskode. Prøv igen.',
        });
        sendOAuthHtml(res, 401, html);
        return true;
      }

      // Owner can only narrow scopes on the consent screen, never widen beyond the request.
      const submittedScopes = Array.isArray(multi.scope)
        ? multi.scope
        : (Array.isArray(fields.scope) ? fields.scope : (fields.scope ? String(fields.scope).split(/[\s,]+/) : []));
      const allowedSet = new Set(challenge.scopes);
      const grantedScopes = submittedScopes.filter(s => allowedSet.has(s));
      const finalScopes = grantedScopes.length ? grantedScopes : challenge.scopes;

      const code = mcpOAuth.issueAuthorizationCode({
        clientId: challenge.clientId,
        clientName: challenge.clientName,
        redirectUri: challenge.redirectUri,
        codeChallenge: challenge.codeChallenge,
        scopes: finalScopes,
      });
      securityAudit?.record?.('agent_hub_oauth_approved', {
        clientId: challenge.clientId,
        clientName: challenge.clientName,
        scopes: finalScopes,
      }, { ip });
      sendOAuthRedirect(res, challenge.redirectUri, { code, state: challenge.state });
      return true;
    }

    // OAuth 2.1 Token Exchange Endpoint (verifies PKCE S256 & mints encrypted revocable asta_... peer)
    if (req.method === 'POST' && path === '/oauth/token') {
      if (!mcpOAuth || !configVault || typeof bodyText !== 'function') {
        json(res, 503, { error: 'server_error', error_description: 'OAuth 2.1 token-endpoint er ikke tilgængeligt.' });
        return true;
      }
      const ip = clientIpKey(req);
      if (typeof checkRateLimit === 'function') {
        const lim = checkRateLimit('oauth-token', ip, 30, 15 * 60 * 1000);
        if (!lim.allowed) {
          json(res, 429, { error: 'temporarily_unavailable', error_description: 'For mange token-anmodninger.' }, { 'Retry-After': String(lim.retryAfterSec) });
          return true;
        }
        lim.record();
      }
      try {
        const { fields } = await parseFormOrJsonBody(req, bodyText, 12_000);
        const exchanged = await mcpOAuth.exchangeCodeForToken({
          grantType: fields.grant_type,
          code: fields.code,
          clientId: fields.client_id,
          redirectUri: fields.redirect_uri,
          codeVerifier: fields.code_verifier,
          createPeer: input => configVault.addAgentPeer(input),
        });
        securityAudit?.record?.('agent_hub_oauth_token_issued', {
          peerId: exchanged.peer.id,
          peerName: exchanged.peer.name,
          kind: exchanged.peer.kind,
        }, { ip });
        // One-time plaintext OAuth access_token return (encrypted at rest in configVault; never logged or redacted).
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          Pragma: 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          access_token: exchanged.access_token,
          token_type: exchanged.token_type,
          scope: exchanged.scope,
        }));
      } catch (error) {
        securityAudit?.record?.('agent_hub_oauth_token_failed', { reason: error.oauthError || 'invalid_grant' }, { severity: 'warn', ip });
        json(res, error.status || 400, {
          error: error.oauthError || 'invalid_grant',
          error_description: error.message,
        }, { 'Cache-Control': 'no-store', Pragma: 'no-cache' });
      }
      return true;
    }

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
        json(res, 401, { error: 'Ugyldig eller tilbagekaldt agent-token (kræver Bearer asta_... eller OAuth 2.1).' }, {
          'WWW-Authenticate': `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
        });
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
      const hub = agentHub.snapshot({ baseUrl });
      hub.oauth = {
        enabled: Boolean(mcpOAuth),
        protectedResourceUrl: `${baseUrl}/.well-known/oauth-protected-resource`,
        authServerUrl: `${baseUrl}/.well-known/oauth-authorization-server`,
        registeredClientsCount: mcpOAuth ? mcpOAuth.listClients().length : 0,
      };
      json(res, 200, { ok: true, hub });
      return true;
    }

    if (req.method === 'GET' && path === '/api/agent-hub/oauth/guide') {
      json(res, 200, {
        ok: true,
        mcpEndpoint: `${baseUrl}/api/agent-hub/mcp`,
        protectedResourceUrl: `${baseUrl}/.well-known/oauth-protected-resource`,
        authServerUrl: `${baseUrl}/.well-known/oauth-authorization-server`,
        registeredClients: mcpOAuth ? mcpOAuth.listClients() : [],
        guide: buildChatGptConnectorGuide(baseUrl),
      });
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

    if (req.method === 'POST' && path === '/api/agent-hub/templates/run') {
      try {
        const input = await bodyJson(req, 16_000);
        const out = await agentHub.runChainTemplate({
          templateId: input?.templateId,
          goal: input?.goal || '',
          repo: input?.repo || '',
          mediaKind: input?.mediaKind || 'image',
          createdBy: 'owner',
        });
        json(res, 201, { ...out, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/agent-hub/playbooks') {
      try {
        const input = await bodyJson(req, 16_000);
        const playbook = await agentHub.createScheduledPlaybook({
          name: input?.name || '',
          templateId: input?.templateId,
          goal: input?.goal || '',
          repo: input?.repo || '',
          cadence: input?.cadence || 'daily',
          time: input?.time || '08:00',
          mediaKind: input?.mediaKind || 'image',
          enabled: input?.enabled !== false,
        });
        json(res, 201, { ok: true, playbook, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const pbRunMatch = path.match(/^\/api\/agent-hub\/playbooks\/([^/]+)\/run$/);
    if (req.method === 'POST' && pbRunMatch) {
      try {
        const out = await agentHub.runScheduledPlaybookNow(decodeURIComponent(pbRunMatch[1]));
        json(res, 200, { ...out, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    const pbToggleMatch = path.match(/^\/api\/agent-hub\/playbooks\/([^/]+)\/toggle$/);
    if (req.method === 'POST' && pbToggleMatch) {
      try {
        const input = await bodyJson(req, 4_000, true);
        const playbook = await agentHub.toggleScheduledPlaybook(
          decodeURIComponent(pbToggleMatch[1]),
          typeof input?.enabled === 'boolean' ? input.enabled : undefined,
        );
        json(res, 200, { ok: true, playbook, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    const pbDeleteMatch = path.match(/^\/api\/agent-hub\/playbooks\/([^/]+)$/);
    if (req.method === 'DELETE' && pbDeleteMatch) {
      try {
        const removed = await agentHub.deleteScheduledPlaybook(decodeURIComponent(pbDeleteMatch[1]));
        json(res, 200, { ok: true, ...removed, hub: agentHub.snapshot({ baseUrl }) });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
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

    if (req.method === 'POST' && path === '/api/agent-hub/learning/reply-style') {
      if (!isOwnerAuthenticated(req)) {
        json(res, 403, { error: 'Kræver ejeradgang.' });
        return true;
      }
      try {
        if (!learningBridge) throw Object.assign(new Error(), { status: 503 });
        const input = await bodyJson(req, 1024);
        await learningBridge.changeReplyStyle(input);
        json(res, 200, { ok: true });
      } catch (error) {
        const status = [400, 409, 503].includes(error.status) ? error.status : 500;
        json(res, status, { error: status === 409 ? 'Forslaget er ændret. Gennemgå listen igen.' : 'Valget kunne ikke gemmes.' });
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
