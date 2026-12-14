// Zero-dependency OAuth 2.1 + PKCE (S256) + Dynamic Client Registration (RFC 7591 / 8414 / 9728)
// for ASTINUS Inbound MCP Server (/api/agent-hub/mcp), enabling hosted ChatGPT Web / Mobile
// Custom Connectors over HTTPS / Tailscale Funnel.
// Every issued Bearer token is a real, encrypted, revocable `asta_...` Agent Hub peer token.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { AGENT_SCOPES } from './agent-hub.mjs';

const VALID_SCOPES = new Set(AGENT_SCOPES);
const DEFAULT_OAUTH_SCOPES = Object.freeze([
  'read:context',
  'tasks:claim',
  'tasks:submit',
  'actions:propose',
  'github:read',
  'github:propose',
  'memory:read',
  'memory:propose',
]);

const SCOPE_LABELS_DA = Object.freeze({
  'read:context': 'Læs sammenfattet status & opgaver (read:context)',
  'tasks:claim': 'Hent og påtag tildelte agent-opgaver (tasks:claim)',
  'tasks:submit': 'Aflevér svar og resultater på opgaver (tasks:submit)',
  'actions:propose': 'Foreslå handlinger til din godkendelse (actions:propose)',
  'github:read': 'Læs allowlistede GitHub-repos via Broker (github:read)',
  'github:propose': 'Foreslå GitHub issues/kommentarer/draft PRs (github:propose)',
  'memory:read': 'Søg i bekræftet hukommelse (memory:read)',
  'memory:propose': 'Foreslå ny læring & playbooks til godkendelse (memory:propose)',
});

const CODE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const CODE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

function cleanBaseUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  return s || 'http://127.0.0.1:8787';
}

function cleanText(raw, max = 80) {
  return String(raw || '').replace(/[\r\n\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function isBlockedMetadataOrZeroHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '0.0.0.0' || h === '169.254.169.254' || h === '[::]' || h === '::' || h.endsWith('.internal');
}

export function validateRedirectUri(rawUri) {
  const text = String(rawUri || '').trim();
  if (!text || text.length > 500 || /[\r\n\x00-\x1f\x7f]/.test(text)) {
    throw Object.assign(new Error('Ugyldig redirect_uri.'), { status: 400, oauthError: 'invalid_redirect_uri' });
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw Object.assign(new Error('Ugyldig redirect_uri URL.'), { status: 400, oauthError: 'invalid_redirect_uri' });
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw Object.assign(new Error('redirect_uri må ikke indeholde brugeroplysninger eller fragment (#).'), {
      status: 400,
      oauthError: 'invalid_redirect_uri',
    });
  }
  if (isBlockedMetadataOrZeroHost(parsed.hostname)) {
    throw Object.assign(new Error('redirect_uri peger på en blokeret vært.'), {
      status: 400,
      oauthError: 'invalid_redirect_uri',
    });
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto === 'https:') return parsed.toString();
  if (proto === 'http:' && isLoopbackHost(parsed.hostname)) return parsed.toString();
  throw Object.assign(new Error('redirect_uri skal bruge HTTPS (eller http://localhost / 127.0.0.1 til lokal test).'), {
    status: 400,
    oauthError: 'invalid_redirect_uri',
  });
}

export function normalizeRequestedScopes(scopeInput) {
  const rawList = Array.isArray(scopeInput)
    ? scopeInput
    : String(scopeInput || '').split(/[\s,]+/);
  const filtered = [];
  for (const item of rawList) {
    const s = String(item || '').trim();
    if (VALID_SCOPES.has(s) && !filtered.includes(s)) filtered.push(s);
  }
  return filtered.length ? filtered : [...DEFAULT_OAUTH_SCOPES];
}

export function computePkceS256(codeVerifier) {
  return createHash('sha256').update(String(codeVerifier || ''), 'ascii').digest('base64url');
}

export function verifyPkceS256(codeVerifier, expectedChallenge) {
  const verifier = String(codeVerifier || '');
  const challenge = String(expectedChallenge || '');
  if (!CODE_VERIFIER_RE.test(verifier) || !CODE_CHALLENGE_RE.test(challenge)) return false;
  const computed = Buffer.from(computePkceS256(verifier), 'utf8');
  const expected = Buffer.from(challenge, 'utf8');
  if (computed.length !== expected.length) return false;
  return timingSafeEqual(computed, expected);
}

export function inferOAuthPeerKind(clientName) {
  const lower = String(clientName || '').toLowerCase();
  if (lower.includes('chatgpt') || lower.includes('openai')) return 'chatgpt';
  if (lower.includes('gemini') || lower.includes('google')) return 'gemini';
  if (lower.includes('antigravity')) return 'antigravity';
  return 'custom';
}

export function buildProtectedResourceMetadata(baseUrl) {
  const base = cleanBaseUrl(baseUrl);
  return {
    resource: `${base}/api/agent-hub/mcp`,
    resource_name: 'ASTINUS Agent Hub MCP',
    authorization_servers: [base],
    scopes_supported: [...AGENT_SCOPES],
    bearer_methods_supported: ['header'],
  };
}

export function buildAuthServerMetadata(baseUrl) {
  const base = cleanBaseUrl(baseUrl);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...AGENT_SCOPES],
  };
}

export function buildChatGptConnectorGuide(baseUrl) {
  const base = cleanBaseUrl(baseUrl);
  const isHttps = base.startsWith('https://');
  const mcpUrl = `${base}/api/agent-hub/mcp`;
  return [
    'ChatGPT Web / Mobil · Custom MCP Connector (OAuth 2.1 + PKCE)',
    '=============================================================',
    '',
    `1. Eksponér ASTINUS over HTTPS${isHttps ? ' (allerede HTTPS!)' : ' (krævet af ChatGPT Web)'}:`,
    '   Anbefalet med Tailscale Funnel på din lokale server:',
    '     tailscale funnel 8787',
    '   Sæt JARVIS_TRUST_PROXY=yes i .env (så X-Forwarded-Proto=https genkendes).',
    '',
    '2. Tilføj Custom Connector i ChatGPT:',
    '   Åbn ChatGPT → Indstillinger → Connectors → Opret Custom Connector:',
    `   • Navn: ASTINUS`,
    `   • MCP Server URL: ${mcpUrl}`,
    '   • Godkendelse: OAuth (ChatGPT finder selv /.well-known/oauth-protected-resource',
    '     og registrerer klienten automatisk via OAuth 2.1 + PKCE S256).',
    '',
    '3. Godkend i ASTINUS:',
    '   Når ChatGPT åbner ASTINUS-godkendelsessiden, tjek rettighederne og klik',
    '   "Godkend forbindelse". ASTINUS udsteder en krypteret, tilbagekaldelig',
    '   asta_...-agentnøgle som du når som helst kan rotere eller slette herunder.',
    '',
    `OAuth Discovery: ${base}/.well-known/oauth-authorization-server`,
  ].join('\n');
}

export function renderConsentHtml({
  client,
  redirectUri,
  scopes = DEFAULT_OAUTH_SCOPES,
  csrfToken,
  authenticated = false,
  errorMessage = '',
}) {
  let redirectHost = redirectUri;
  try { redirectHost = new URL(redirectUri).origin; } catch { /* keep raw */ }

  const scopeItems = scopes.map(scope => {
    const label = SCOPE_LABELS_DA[scope] || scope;
    return `<label class="scope-row"><input type="checkbox" name="scope" value="${escapeHtml(scope)}" checked><span>${escapeHtml(label)}</span></label>`;
  }).join('\n');

  const errorBanner = errorMessage
    ? `<p class="error-box" role="alert">${escapeHtml(errorMessage)}</p>`
    : '';

  const authSection = authenticated
    ? '<p class="ok-note">Du er logget ind som ejer af ASTINUS i denne browser.</p>'
    : `<label class="field"><span>ASTINUS ejeradgangskode (påkrævet for at godkende)</span><input type="password" name="owner_token" autocomplete="off" required placeholder="Indtast din ASTINUS adgangskode"></label>`;

  return `<!doctype html>
<html lang="da">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ASTINUS · Godkend OAuth 2.1 MCP-forbindelse</title>
  <style>
    :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 24px 16px; background: #0f1419; color: #eef2f6; display: flex; justify-content: center; }
    main { width: 100%; max-width: 520px; background: #182028; border: 1px solid #2a3744; border-radius: 14px; padding: 24px; box-sizing: border-box; }
    h1 { margin: 0 0 8px; font-size: 1.25rem; }
    p { margin: 0 0 14px; line-height: 1.45; color: #c4d0dc; font-size: 0.94rem; }
    .meta { background: #11171d; border: 1px solid #26323e; border-radius: 10px; padding: 12px 14px; margin-bottom: 16px; font-size: 0.9rem; }
    .meta strong { color: #ffffff; }
    .scopes { display: flex; flex-direction: column; gap: 8px; margin: 12px 0 18px; }
    .scope-row { display: flex; align-items: flex-start; gap: 10px; font-size: 0.9rem; color: #e2e8f0; cursor: pointer; }
    .scope-row input { margin-top: 3px; }
    .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; font-size: 0.9rem; }
    .field input { padding: 10px 12px; border-radius: 8px; border: 1px solid #354556; background: #0f1419; color: #fff; font-size: 0.95rem; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 16px; }
    button { border: 0; border-radius: 9px; padding: 10px 16px; font-weight: 600; font-size: 0.94rem; cursor: pointer; }
    .approve { background: #22c55e; color: #06210f; }
    .deny { background: #334155; color: #f8fafc; }
    .error-box { background: #451a1a; border: 1px solid #dc2626; color: #fecaca; padding: 10px 12px; border-radius: 8px; }
    .ok-note { background: #0f2e1f; border: 1px solid #16a34a; color: #bbf7d0; padding: 10px 12px; border-radius: 8px; }
    .foot { margin-top: 16px; font-size: 0.8rem; color: #94a3b8; }
  </style>
</head>
<body>
  <main>
    <h1>Godkend MCP-forbindelse til ASTINUS</h1>
    <p>En ekstern AI-klient beder om adgang til din ASTINUS Agent Hub via OAuth 2.1 + PKCE.</p>
    ${errorBanner}
    <div class="meta">
      <div><strong>Klient:</strong> ${escapeHtml(client.client_name)}</div>
      <div><strong>Tilbagekald:</strong> ${escapeHtml(redirectHost)}</div>
      <div><strong>Klient-ID:</strong> <code>${escapeHtml(client.client_id)}</code></div>
    </div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}">
      <div class="scopes">
        ${scopeItems}
      </div>
      ${authSection}
      <div class="actions">
        <button type="submit" name="decision" value="approve" class="approve">Godkend forbindelse</button>
        <button type="submit" name="decision" value="deny" class="deny">Afvis</button>
      </div>
    </form>
    <p class="foot">Alle skrivehandlinger og hukommelsesforslag kræver stadig din eksplicitte godkendelse i ASTINUS. Du kan tilbagekalde forbindelsen når som helst under Agenter → Agent Hub.</p>
  </main>
</body>
</html>`;
}

export class McpOAuthService {
  #writeQueue = Promise.resolve();

  constructor({
    filePath = '',
    now = () => Date.now(),
    maxClients = 30,
    consentTtlMs = 10 * 60 * 1000,
    codeTtlMs = 5 * 60 * 1000,
  } = {}) {
    this.filePath = filePath;
    this.now = now;
    this.maxClients = maxClients;
    this.consentTtlMs = consentTtlMs;
    this.codeTtlMs = codeTtlMs;
    this.clients = new Map();
    this.consents = new Map();
    this.codes = new Map();
  }

  async flush() {
    await this.#writeQueue;
  }

  async load() {
    if (!this.filePath) return;
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.clients) ? parsed.clients : [];
      this.clients.clear();
      for (const item of list.slice(-this.maxClients)) {
        if (!item?.client_id || !Array.isArray(item.redirect_uris) || !item.redirect_uris.length) continue;
        this.clients.set(String(item.client_id), {
          client_id: String(item.client_id),
          client_name: cleanText(item.client_name || 'Ekstern MCP-klient', 80),
          redirect_uris: item.redirect_uris.map(u => String(u)),
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code'],
          response_types: ['code'],
          client_id_issued_at: Number(item.client_id_issued_at) || Math.floor(this.now() / 1000),
        });
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async #persistClients() {
    if (!this.filePath) return;
    const payload = JSON.stringify({ version: 1, clients: [...this.clients.values()] }, null, 2);
    const run = async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(tmp, payload, { mode: 0o600 });
      await chmod(tmp, 0o600).catch(() => {});
      await rename(tmp, this.filePath);
    };
    const next = this.#writeQueue.then(run, run);
    this.#writeQueue = next.catch(() => {});
    return next;
  }

  #pruneExpired() {
    const nowMs = this.now();
    for (const [k, v] of this.consents.entries()) {
      if (v.expiresAt <= nowMs) this.consents.delete(k);
    }
    for (const [k, v] of this.codes.entries()) {
      if (v.expiresAt <= nowMs) this.codes.delete(k);
    }
  }

  getClient(clientId) {
    return this.clients.get(String(clientId || '').trim()) || null;
  }

  listClients() {
    return [...this.clients.values()].map(c => ({ ...c, redirect_uris: [...c.redirect_uris] }));
  }

  async registerClient(input = {}) {
    const rawUris = Array.isArray(input?.redirect_uris) ? input.redirect_uris : [];
    if (!rawUris.length || rawUris.length > 10) {
      throw Object.assign(new Error('redirect_uris skal indeholde mellem 1 og 10 gyldige URLer.'), {
        status: 400,
        oauthError: 'invalid_redirect_uri',
      });
    }
    const redirectUris = [];
    for (const uri of rawUris) {
      const normalized = validateRedirectUri(uri);
      if (!redirectUris.includes(normalized)) redirectUris.push(normalized);
    }
    const clientName = cleanText(input?.client_name || 'Ekstern MCP-klient', 80) || 'Ekstern MCP-klient';
    const clientId = `astc_${randomBytes(16).toString('hex')}`;
    const issuedAt = Math.floor(this.now() / 1000);
    const record = {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      client_id_issued_at: issuedAt,
    };
    while (this.clients.size >= this.maxClients) {
      const oldestKey = this.clients.keys().next().value;
      if (!oldestKey) break;
      this.clients.delete(oldestKey);
    }
    this.clients.set(clientId, record);
    await this.#persistClients();
    return { ...record, redirect_uris: [...record.redirect_uris] };
  }

  validateAuthorizeRequest(params, { baseUrl = '' } = {}) {
    const get = key => (typeof params?.get === 'function' ? params.get(key) : params?.[key]) || '';
    const clientId = String(get('client_id')).trim();
    const client = this.getClient(clientId);
    if (!client) {
      throw Object.assign(new Error('Ukendt OAuth client_id.'), { status: 400, oauthError: 'invalid_client' });
    }
    const redirectUri = String(get('redirect_uri')).trim();
    if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
      throw Object.assign(new Error('redirect_uri matcher ikke den registrerede klient.'), {
        status: 400,
        oauthError: 'invalid_redirect_uri',
      });
    }
    const responseType = String(get('response_type')).trim();
    if (responseType !== 'code') {
      throw Object.assign(new Error('Kun response_type=code er understøttet.'), {
        status: 400,
        oauthError: 'unsupported_response_type',
        redirectUri,
      });
    }
    const challengeMethod = String(get('code_challenge_method')).trim();
    const codeChallenge = String(get('code_challenge')).trim();
    if (challengeMethod !== 'S256' || !CODE_CHALLENGE_RE.test(codeChallenge)) {
      throw Object.assign(new Error('PKCE med code_challenge_method=S256 er påkrævet.'), {
        status: 400,
        oauthError: 'invalid_request',
        redirectUri,
      });
    }
    const state = String(get('state') || '');
    if (state.length > 512 || /[\r\n\x00-\x1f]/.test(state)) {
      throw Object.assign(new Error('Ugyldig state-parameter.'), {
        status: 400,
        oauthError: 'invalid_request',
        redirectUri,
      });
    }
    const resource = String(get('resource') || '').trim();
    if (resource && baseUrl) {
      const cleanBase = cleanBaseUrl(baseUrl);
      const expectedMcp = `${cleanBase}/api/agent-hub/mcp`;
      if (resource !== cleanBase && resource !== expectedMcp && !resource.startsWith(`${expectedMcp}?`)) {
        throw Object.assign(new Error('Ugyldig resource-indikator for denne MCP-server.'), {
          status: 400,
          oauthError: 'invalid_target',
          redirectUri,
        });
      }
    }
    const scopes = normalizeRequestedScopes(get('scope'));
    return {
      client,
      clientId: client.client_id,
      redirectUri,
      codeChallenge,
      state,
      scopes,
    };
  }

  createConsentChallenge(validated) {
    this.#pruneExpired();
    while (this.consents.size >= 50) {
      const oldest = this.consents.keys().next().value;
      if (!oldest) break;
      this.consents.delete(oldest);
    }
    const csrfToken = randomBytes(24).toString('hex');
    this.consents.set(csrfToken, {
      clientId: validated.clientId,
      clientName: validated.client.client_name,
      redirectUri: validated.redirectUri,
      codeChallenge: validated.codeChallenge,
      state: validated.state,
      scopes: [...validated.scopes],
      expiresAt: this.now() + this.consentTtlMs,
    });
    return csrfToken;
  }

  peekConsentChallenge(csrfToken) {
    this.#pruneExpired();
    const entry = this.consents.get(String(csrfToken || '').trim());
    if (!entry || entry.expiresAt <= this.now()) return null;
    return { ...entry, scopes: [...entry.scopes] };
  }

  consumeConsentChallenge(csrfToken) {
    this.#pruneExpired();
    const key = String(csrfToken || '').trim();
    const entry = this.consents.get(key);
    this.consents.delete(key);
    if (!entry || entry.expiresAt <= this.now()) return null;
    return entry;
  }

  issueAuthorizationCode({ clientId, clientName, redirectUri, codeChallenge, scopes }) {
    this.#pruneExpired();
    while (this.codes.size >= 100) {
      const oldest = this.codes.keys().next().value;
      if (!oldest) break;
      this.codes.delete(oldest);
    }
    const code = `astcode_${randomBytes(24).toString('hex')}`;
    this.codes.set(code, {
      clientId,
      clientName: cleanText(clientName || 'Ekstern MCP-klient', 60) || 'Ekstern MCP-klient',
      redirectUri,
      codeChallenge,
      scopes: normalizeRequestedScopes(scopes),
      expiresAt: this.now() + this.codeTtlMs,
    });
    return code;
  }

  async exchangeCodeForToken({ grantType, code, clientId, redirectUri, codeVerifier, createPeer }) {
    this.#pruneExpired();
    if (String(grantType || '').trim() !== 'authorization_code') {
      throw Object.assign(new Error('Kun grant_type=authorization_code understøttes.'), {
        status: 400,
        oauthError: 'unsupported_grant_type',
      });
    }
    const codeKey = String(code || '').trim();
    const entry = this.codes.get(codeKey);
    // Single-use: always delete immediately to prevent replay or brute-force attempts.
    this.codes.delete(codeKey);
    if (!entry || entry.expiresAt <= this.now()) {
      throw Object.assign(new Error('Autorisationskoden er ugyldig, brugt eller udløbet.'), {
        status: 400,
        oauthError: 'invalid_grant',
      });
    }
    if (String(clientId || '').trim() !== entry.clientId) {
      throw Object.assign(new Error('client_id matcher ikke autorisationskoden.'), {
        status: 400,
        oauthError: 'invalid_grant',
      });
    }
    if (String(redirectUri || '').trim() !== entry.redirectUri) {
      throw Object.assign(new Error('redirect_uri matcher ikke autorisationskoden.'), {
        status: 400,
        oauthError: 'invalid_grant',
      });
    }
    if (!verifyPkceS256(codeVerifier, entry.codeChallenge)) {
      throw Object.assign(new Error('PKCE code_verifier fejlede S256-verifikation.'), {
        status: 400,
        oauthError: 'invalid_grant',
      });
    }
    if (typeof createPeer !== 'function') {
      throw Object.assign(new Error('Tokenudstedelse er ikke konfigureret.'), { status: 503, oauthError: 'server_error' });
    }
    const peerName = cleanText(`${entry.clientName} (OAuth)`, 60);
    const created = await createPeer({
      name: peerName,
      kind: inferOAuthPeerKind(entry.clientName),
      direction: 'inbound_mcp',
      scopes: entry.scopes,
    });
    return {
      access_token: created.token,
      token_type: 'Bearer',
      scope: entry.scopes.join(' '),
      peer: created.peer,
    };
  }
}
