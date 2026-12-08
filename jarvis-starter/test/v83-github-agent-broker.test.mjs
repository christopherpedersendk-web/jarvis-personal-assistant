import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptedConfigVault } from '../secret-vault.mjs';
import { GitHubHubService, isForbiddenRepoPath, normalizeGithubHubConfig } from '../github-hub.mjs';
import { AgentHubService } from '../agent-hub.mjs';

function makeMockGithubFetch(log = []) {
  return async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    log.push({ method, url: String(url), body, auth: init.headers?.Authorization || '' });
    const u = new URL(url);
    const p = u.pathname;

    const okJson = (payload, status = 200, headers = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(headers),
      text: async () => JSON.stringify(payload),
    });

    if (method === 'GET' && p === '/user') {
      return okJson({ login: 'christopher', name: 'Christopher' }, 200, { 'x-oauth-scopes': 'repo, read:user' });
    }
    if (method === 'GET' && p === '/repos/acme/alpha') {
      return okJson({
        description: 'Alpha project',
        default_branch: 'main',
        private: true,
        open_issues_count: 2,
        pushed_at: '2026-12-08T10:00:00Z',
        html_url: 'https://github.com/acme/alpha',
      });
    }
    if (method === 'GET' && p === '/repos/acme/alpha/contents') {
      return okJson([
        { name: 'README.md', path: 'README.md', type: 'file', size: 120 },
        { name: '.env', path: '.env', type: 'file', size: 42 },
        { name: 'src', path: 'src', type: 'dir', size: 0 },
      ]);
    }
    if (method === 'GET' && p === '/repos/acme/alpha/contents/README.md') {
      const text = '# Alpha\nDocs ok.\nLeak test: ghp_SUPERSECRETTOKEN1234567890\n';
      return okJson({
        type: 'file',
        encoding: 'base64',
        size: Buffer.byteLength(text),
        sha: 'abc123def456',
        content: Buffer.from(text, 'utf8').toString('base64'),
      });
    }
    if (method === 'GET' && p === '/repos/acme/alpha/contents/huge.bin') {
      return okJson({
        type: 'file',
        encoding: 'base64',
        size: 200 * 1024,
        sha: 'huge123',
        content: '',
      });
    }
    if (method === 'GET' && p === '/repos/acme/alpha/issues') {
      return okJson([
        { number: 7, title: 'Fix sync bug', state: 'open', user: { login: 'alice' }, labels: [{ name: 'bug' }], updated_at: '2026-12-08T09:00:00Z', html_url: 'https://github.com/acme/alpha/issues/7' },
        { number: 8, title: 'PR listed as issue', state: 'open', pull_request: { url: '...' }, user: { login: 'bob' } },
      ]);
    }
    if (method === 'GET' && p === '/repos/acme/alpha/pulls') {
      return okJson([
        { number: 12, title: 'Add broker', state: 'open', draft: true, head: { ref: 'feat/broker' }, base: { ref: 'main' }, user: { login: 'christopher' }, updated_at: '2026-12-08T09:30:00Z', html_url: 'https://github.com/acme/alpha/pull/12' },
      ]);
    }
    if (method === 'GET' && p === '/repos/acme/alpha/commits') {
      return okJson([
        { sha: 'abcdef1234567890', commit: { message: 'feat: add agent hub\n\ndetails', author: { name: 'Christopher', date: '2026-12-08T08:00:00Z' } }, author: { login: 'christopher' }, html_url: 'https://github.com/acme/alpha/commit/abcdef1' },
      ]);
    }
    if (method === 'POST' && p === '/repos/acme/alpha/issues') {
      return okJson({ number: 42, title: body.title, html_url: 'https://github.com/acme/alpha/issues/42' }, 201);
    }
    if (method === 'POST' && p === '/repos/acme/alpha/issues/7/comments') {
      return okJson({ id: 9001, html_url: 'https://github.com/acme/alpha/issues/7#issuecomment-9001' }, 201);
    }
    if (method === 'POST' && p === '/repos/acme/alpha/pulls') {
      return okJson({ number: 55, title: body.title, draft: body.draft, html_url: 'https://github.com/acme/alpha/pull/55' }, 201);
    }
    return okJson({ message: `Not found: ${method} ${p}` }, 404);
  };
}

test('v8.3.0 EncryptedConfigVault encrypts GitHub PAT at rest, redacts via secretValues, and preserves token on blank save', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-gh-vault-'));
  try {
    const filePath = join(dir, 'encrypted-config.json');
    const pat = 'ghp_SUPERSECRETTOKEN1234567890';
    const vault = new EncryptedConfigVault({ filePath, primaryKey: 'master-vault-key-0123456789abcdef' });
    await vault.load();

    const pub = await vault.updateGithubHub({
      enabled: true,
      token: pat,
      defaultOwner: 'acme',
      allowedRepos: 'alpha, acme/beta, invalid repo!!',
    });
    assert.equal(pub.enabled, true);
    assert.equal(pub.hasToken, true);
    assert.equal(pub.ready, true);
    assert.deepEqual(pub.allowedRepos, ['acme/alpha', 'acme/beta']);
    assert.equal('token' in pub, false, 'public GitHub Hub config must never include raw token');
    assert.equal(vault.secretValues().includes(pat), true);

    const diskRaw = await readFile(filePath, 'utf8');
    assert.equal(diskRaw.includes(pat), false, 'GitHub PAT must never appear in plaintext on disk');

    // Blank token update keeps stored PAT intact
    const updated = await vault.updateGithubHub({
      enabled: true,
      token: '',
      allowedRepos: ['acme/alpha'],
    });
    assert.equal(updated.hasToken, true);
    assert.deepEqual(updated.allowedRepos, ['acme/alpha']);
    assert.equal(vault.githubHubConfigInternal().token, pat);

    // Reload from disk verifies AES-256-GCM decryption
    const reloaded = new EncryptedConfigVault({ filePath, primaryKey: 'master-vault-key-0123456789abcdef' });
    await reloaded.load();
    assert.equal(reloaded.githubHubConfigInternal().token, pat);
    assert.deepEqual(reloaded.githubHubPublic().allowedRepos, ['acme/alpha']);

    // clearToken removes PAT
    const cleared = await reloaded.updateGithubHub({ clearToken: true });
    assert.equal(cleared.hasToken, false);
    assert.equal(cleared.ready, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('v8.3.0 GitHubHubService enforces allowlist, blocks secret file paths, redacts tokens, and forces draft PRs', async () => {
  const calls = [];
  const pat = 'ghp_SUPERSECRETTOKEN1234567890';
  const cfg = normalizeGithubHubConfig({
    enabled: true,
    token: pat,
    defaultOwner: 'acme',
    allowedRepos: ['acme/alpha'],
  });
  const gh = new GitHubHubService({
    getConfig: () => cfg,
    knownSecrets: () => [pat],
    fetchImpl: makeMockGithubFetch(calls),
  });

  // Forbidden paths blocked
  for (const badPath of ['.env', 'sub/.env.local', 'cert.pem', 'id_rsa', 'data/private-settings.json', 'encrypted-config.json', '../README.md', '.git/config']) {
    assert.equal(isForbiddenRepoPath(badPath), true, `expected ${badPath} to be forbidden`);
    await assert.rejects(() => gh.readFile({ repo: 'acme/alpha', path: badPath }), err => err.status === 403);
  }

  // Non-allowlisted repo rejected with 403
  await assert.rejects(() => gh.listIssues({ repo: 'other/secret-repo' }), err => err.status === 403);

  // Connection test
  const conn = await gh.testConnection();
  assert.equal(conn.ok, true);
  assert.equal(conn.login, 'christopher');
  assert.deepEqual(conn.scopes, ['repo', 'read:user']);

  // Directory listing filters out .env automatically
  const dir = await gh.listDirectory({ repo: 'alpha' });
  assert.equal(dir.repo, 'acme/alpha');
  assert.deepEqual(dir.entries.map(e => e.name), ['README.md', 'src']);

  // File read redacts secret PAT
  const file = await gh.readFile({ repo: 'acme/alpha', path: 'README.md' });
  assert.equal(file.content.includes(pat), false, 'raw PAT must be redacted from readFile output');
  assert.match(file.content, /# Alpha/);

  // Oversized file rejected with 413
  await assert.rejects(() => gh.readFile({ repo: 'acme/alpha', path: 'huge.bin' }), err => err.status === 413);

  // Issues list filters out PRs
  const issues = await gh.listIssues({ repo: 'acme/alpha' });
  assert.equal(issues.issues.length, 1);
  assert.equal(issues.issues[0].number, 7);

  // Pull requests & commits
  const prs = await gh.listPullRequests({ repo: 'acme/alpha' });
  assert.equal(prs.pullRequests.length, 1);
  assert.equal(prs.pullRequests[0].number, 12);

  const commits = await gh.listCommits({ repo: 'acme/alpha' });
  assert.equal(commits.commits.length, 1);
  assert.equal(commits.commits[0].message, 'feat: add agent hub');

  // Draft PR always forces draft: true
  const prOut = await gh.createDraftPr({ repo: 'acme/alpha', title: 'Draft change', head: 'feat/x', base: 'main', body: 'Preview' });
  assert.equal(prOut.draft, true);
  const prCall = calls.find(c => c.method === 'POST' && c.url.endsWith('/pulls'));
  assert.equal(prCall.body.draft, true);
});

test('v8.3.0 AgentHub MCP GitHub Broker: external peers read allowlisted repos, propose approval-gated writes, and runChain injects live repo context', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-gh-hub-'));
  try {
    const calls = [];
    const pat = 'ghp_SUPERSECRETTOKEN1234567890';
    const gh = new GitHubHubService({
      getConfig: () => ({
        enabled: true,
        token: pat,
        defaultOwner: 'acme',
        allowedRepos: ['acme/alpha'],
        allowWriteProposals: true,
      }),
      knownSecrets: () => [pat],
      fetchImpl: makeMockGithubFetch(calls),
    });

    const llmInputs = [];
    const mockLlmRouter = {
      status: () => ({ providers: { gemini: true, openai: true } }),
      responses: async ({ body }) => {
        llmInputs.push(body.input);
        return { provider: 'gemini', model: body.model, output_text: 'Analyse klar ud fra GitHub-kontekst.' };
      },
    };

    const peers = [
      { id: 'peer-ag', name: 'Antigravity', kind: 'antigravity', direction: 'inbound_mcp', scopes: ['read:context', 'tasks:claim', 'tasks:submit', 'github:read', 'github:propose'], enabled: true },
      { id: 'peer-ro', name: 'ReadOnlyAgent', kind: 'custom', direction: 'inbound_mcp', scopes: ['github:read'], enabled: true },
      { id: 'peer-gem', name: 'Gemini', kind: 'gemini', direction: 'outbound_llm', model: 'gemini:gemini-2.5-pro', scopes: ['github:read'], enabled: true },
    ];

    const hub = new AgentHubService({
      dataDir: dir,
      getPeers: () => peers,
      llmRouter: mockLlmRouter,
      githubHub: gh,
      knownSecrets: () => [pat],
    });
    await hub.load();

    // 1. Peer with github:read can list repos & read files without ever seeing PAT
    const reposRpc = await hub.handleMcpJsonRpc(peers[0], {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'astinus_github_list_repos', arguments: {} },
    });
    assert.equal(reposRpc.result.structuredContent.repos[0].repo, 'acme/alpha');
    assert.equal(JSON.stringify(reposRpc).includes(pat), false);

    const fileRpc = await hub.handleMcpJsonRpc(peers[0], {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'astinus_github_read_file', arguments: { repo: 'acme/alpha', path: 'README.md' } },
    });
    assert.match(fileRpc.result.structuredContent.content, /# Alpha/);
    assert.equal(fileRpc.result.structuredContent.content.includes(pat), false);

    // 2. Peer without github:propose is denied (-32003) on propose tools
    const denied = await hub.handleMcpJsonRpc(peers[1], {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'astinus_github_propose_issue', arguments: { repo: 'acme/alpha', title: 'Test' } },
    });
    assert.equal(denied.error.code, -32003);

    // 3. Antigravity proposes a GitHub issue -> lands as waiting_approval (ZERO POST calls to GitHub yet!)
    const writesBefore = calls.filter(c => c.method === 'POST').length;
    assert.equal(writesBefore, 0);

    const propRpc = await hub.handleMcpJsonRpc(peers[0], {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'astinus_github_propose_issue',
        arguments: { repo: 'acme/alpha', title: 'Tilføj caching', body: 'Foreslået af Antigravity efter kodegennemgang.' },
      },
    });
    assert.equal(propRpc.result.structuredContent.status, 'waiting_approval');
    assert.equal(calls.filter(c => c.method === 'POST').length, 0, 'proposal must NOT write to GitHub before owner approval');

    // 4. Owner approves -> GitHub Issue #42 is created and recorded on task
    const approvedTask = await hub.approveTask(propRpc.result.structuredContent.taskId);
    assert.equal(approvedTask.status, 'completed');
    assert.match(approvedTask.result, /Issue #42/);
    assert.equal(approvedTask.artifacts[0].uri, 'https://github.com/acme/alpha/issues/42');
    assert.equal(calls.filter(c => c.method === 'POST').length, 1);

    // 5. Multi-agent chain with repo attaches live GitHub context (commits + issues + PRs) to handoff!
    const chain = await hub.runChain({
      goal: 'Gennemgå åbne bugs og foreslå arkitektur',
      repo: 'acme/alpha',
      steps: [
        { agent: 'gemini', instructions: 'Opsummér åbne issues og commits' },
        { agent: 'antigravity', instructions: 'Implementér fix ud fra Geminis analyse' },
      ],
    });
    assert.equal(chain.ok, true);
    assert.equal(chain.repo, 'acme/alpha');
    assert.equal(llmInputs.length, 1);
    assert.match(llmInputs[0], /GitHub projekt-kontekst \(acme\/alpha\)/);
    assert.match(llmInputs[0], /Fix sync bug/);
    assert.match(llmInputs[0], /feat: add agent hub/);
    // Step 2 (Antigravity) received Gemini's result + shared repo context
    assert.equal(chain.tasks[1].status, 'queued');
    assert.match(chain.tasks[1].handoffContext, /acme\/alpha/);
    assert.match(chain.tasks[1].handoffContext, /Analyse klar ud fra GitHub-kontekst/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
