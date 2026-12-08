import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  McpOAuthService,
  buildProtectedResourceMetadata,
  buildAuthServerMetadata,
  buildChatGptConnectorGuide,
  computePkceS256,
  verifyPkceS256,
  validateRedirectUri,
  renderConsentHtml,
} from '../mcp-oauth.mjs';

test('v8.7.0 OAuth 2.1 metadata, redirect_uri validation, and PKCE S256 verification', () => {
  const base = 'https://astinus.tailnet.ts.net';
  const prm = buildProtectedResourceMetadata(base);
  assert.equal(prm.resource, 'https://astinus.tailnet.ts.net/api/agent-hub/mcp');
  assert.deepEqual(prm.authorization_servers, [base]);
  assert.ok(prm.scopes_supported.includes('github:read'));
  assert.ok(prm.scopes_supported.includes('memory:read'));

  const asm = buildAuthServerMetadata(base);
  assert.equal(asm.issuer, base);
  assert.equal(asm.authorization_endpoint, `${base}/oauth/authorize`);
  assert.equal(asm.token_endpoint, `${base}/oauth/token`);
  assert.equal(asm.registration_endpoint, `${base}/oauth/register`);
  assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);

  // Valid redirect URIs
  assert.equal(
    validateRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect'),
    'https://chatgpt.com/connector_platform_oauth_redirect',
  );
  assert.equal(validateRedirectUri('http://127.0.0.1:4321/callback'), 'http://127.0.0.1:4321/callback');

  // Unsafe redirect URIs rejected
  for (const bad of [
    'http://evil.example.com/cb',
    'javascript:alert(1)',
    'https://user:pass@chatgpt.com/cb',
    'https://chatgpt.com/cb#fragment',
    'https://169.254.169.254/latest/meta-data',
    'file:///etc/passwd',
  ]) {
    assert.throws(() => validateRedirectUri(bad), /redirect_uri/);
  }

  // PKCE S256 verification
  const verifier = 'a'.repeat(64);
  const challenge = computePkceS256(verifier);
  assert.equal(verifyPkceS256(verifier, challenge), true);
  assert.equal(verifyPkceS256('b'.repeat(64), challenge), false);
  assert.equal(verifyPkceS256('too-short', challenge), false);

  const guide = buildChatGptConnectorGuide(base);
  assert.match(guide, /tailscale funnel 8787/i);
  assert.match(guide, /https:\/\/astinus\.tailnet\.ts\.net\/api\/agent-hub\/mcp/);
});

test('v8.7.0 McpOAuthService persists clients (0600), enforces PKCE + single-use codes, and renders XSS-safe consent HTML', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'astinus-v87-oauth-'));
  let nowMs = 1_700_000_000_000;
  try {
    const filePath = join(dir, 'oauth-clients.json');
    const oauth = new McpOAuthService({ filePath, now: () => nowMs });
    await oauth.load();

    const registered = await oauth.registerClient({
      client_name: 'ChatGPT <script>alert(1)</script>',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    });
    assert.ok(registered.client_id.startsWith('astc_'));
    assert.equal(statSync(filePath).mode & 0o777, 0o600);

    // Reload from disk and verify client persists
    const reloaded = new McpOAuthService({ filePath, now: () => nowMs });
    await reloaded.load();
    assert.ok(reloaded.getClient(registered.client_id));

    const verifier = 'v'.repeat(56);
    const challenge = computePkceS256(verifier);

    // Reject missing or plain PKCE
    assert.throws(() => reloaded.validateAuthorizeRequest({
      client_id: registered.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      response_type: 'code',
      code_challenge_method: 'plain',
      code_challenge: challenge,
    }), /PKCE/);

    // Reject mismatched redirect_uri
    assert.throws(() => reloaded.validateAuthorizeRequest({
      client_id: registered.client_id,
      redirect_uri: 'https://attacker.example/cb',
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: challenge,
    }), /redirect_uri/);

    // Valid authorize request
    const validated = reloaded.validateAuthorizeRequest({
      client_id: registered.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state: 'xyz-state-1',
      scope: 'read:context memory:read unknown:scope',
    }, { baseUrl: 'https://astinus.tailnet.ts.net' });
    assert.deepEqual(validated.scopes, ['read:context', 'memory:read']);

    const csrf = reloaded.createConsentChallenge(validated);
    const html = renderConsentHtml({
      client: validated.client,
      redirectUri: validated.redirectUri,
      scopes: validated.scopes,
      csrfToken: csrf,
      authenticated: false,
    });
    assert.equal(html.includes('<script>'), false, 'client_name must be HTML-escaped and page must have zero scripts');
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.equal(/\bon[a-z]+\s*=/i.test(html), false, 'zero inline event handlers');
    assert.equal(/\sstyle\s*=/i.test(html), false, 'zero inline style attributes');

    // Issue code and verify single-use + PKCE enforcement
    const code1 = reloaded.issueAuthorizationCode({
      clientId: validated.clientId,
      clientName: validated.client.client_name,
      redirectUri: validated.redirectUri,
      codeChallenge: validated.codeChallenge,
      scopes: validated.scopes,
    });
    // Wrong verifier burns the code
    await assert.rejects(() => reloaded.exchangeCodeForToken({
      grantType: 'authorization_code',
      code: code1,
      clientId: validated.clientId,
      redirectUri: validated.redirectUri,
      codeVerifier: 'w'.repeat(56),
      createPeer: async () => { throw new Error('must not be called'); },
    }), /PKCE/);
    // Replay with right verifier now fails because code1 was burned
    await assert.rejects(() => reloaded.exchangeCodeForToken({
      grantType: 'authorization_code',
      code: code1,
      clientId: validated.clientId,
      redirectUri: validated.redirectUri,
      codeVerifier: verifier,
      createPeer: async () => { throw new Error('must not be called'); },
    }), /ugyldig|brugt|udløbet/i);

    // Valid exchange mints revocable peer token
    const code2 = reloaded.issueAuthorizationCode({
      clientId: validated.clientId,
      clientName: 'ChatGPT',
      redirectUri: validated.redirectUri,
      codeChallenge: validated.codeChallenge,
      scopes: validated.scopes,
    });
    const issued = await reloaded.exchangeCodeForToken({
      grantType: 'authorization_code',
      code: code2,
      clientId: validated.clientId,
      redirectUri: validated.redirectUri,
      codeVerifier: verifier,
      createPeer: async input => ({
        token: 'asta_test_minted_token_123',
        peer: { id: 'p-1', name: input.name, kind: input.kind, scopes: input.scopes },
      }),
    });
    assert.equal(issued.access_token, 'asta_test_minted_token_123');
    assert.equal(issued.token_type, 'Bearer');
    assert.equal(issued.scope, 'read:context memory:read');
    assert.equal(issued.peer.kind, 'chatgpt');

    // Expired code fails
    const code3 = reloaded.issueAuthorizationCode({
      clientId: validated.clientId,
      clientName: 'ChatGPT',
      redirectUri: validated.redirectUri,
      codeChallenge: validated.codeChallenge,
      scopes: validated.scopes,
    });
    nowMs += 6 * 60 * 1000;
    await assert.rejects(() => reloaded.exchangeCodeForToken({
      grantType: 'authorization_code',
      code: code3,
      clientId: validated.clientId,
      redirectUri: validated.redirectUri,
      codeVerifier: verifier,
      createPeer: async () => ({ token: 'asta_x', peer: { id: 'p-2' } }),
    }), /udløbet|ugyldig/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
