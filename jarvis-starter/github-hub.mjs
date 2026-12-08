// Zero-dependency Shared GitHub Project Broker for ASTINUS Multi-Agent Hub (v8.3.0).
// Gives ASTINUS and authorized peers (Antigravity, ChatGPT MCP Connector, Gemini CLI)
// shared, allowlisted access to GitHub repositories without ever exposing the raw GitHub PAT.
// - Read tools (list repos, browse/read files <= 120 KB, list issues/PRs/commits) are allowlist-enforced & secret-redacted.
// - Write proposals (create issue, post comment, open draft PR) ALWAYS require explicit owner approval before execution.

import { redactSecrets } from './privacy.mjs';

export const MAX_ALLOWED_GITHUB_REPOS = 25;
export const MAX_GITHUB_FILE_BYTES = 120 * 1024;
export const GITHUB_ACTION_KINDS = Object.freeze([
  'create_issue',
  'post_comment',
  'create_draft_pr',
]);

const REPO_SLUG_RE = /^[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,100}$/;
const OWNER_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_REF_RE = /^[A-Za-z0-9._/-]{1,120}$/;

const FORBIDDEN_PATH_PATTERNS = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/i,
  /\.env$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore)$/i,
  /(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
  /(?:^|\/)(?:private-settings|encrypted-config|credentials|secrets|token|tokens)\.json$/i,
  /(?:^|\/)\.git(?:\/|$)/i,
  /(?:^|\/)\.npmrc$/i,
  /(?:^|\/)\.pypirc$/i,
  /(?:^|\/)\.netrc$/i,
];

function cleanStr(value, max = 200) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function cleanSecret(value, max = 260) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim().slice(0, max);
}

function cleanMultiline(value, max = 8000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '').trim().slice(0, max);
}

export function normalizeGithubRepoSlug(raw, defaultOwner = '') {
  const cleaned = cleanStr(raw, 180).replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  let candidate = cleaned;
  if (!candidate.includes('/') && defaultOwner && OWNER_RE.test(defaultOwner)) {
    candidate = `${defaultOwner}/${candidate}`;
  }
  if (!REPO_SLUG_RE.test(candidate) || candidate.includes('..')) return '';
  return candidate;
}

export function parseAllowedReposInput(raw, defaultOwner = '') {
  const list = Array.isArray(raw)
    ? raw
    : String(raw ?? '').split(/[\n,;]+/g);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const slug = normalizeGithubRepoSlug(item, defaultOwner);
    if (!slug) continue;
    const key = slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(slug);
    if (out.length >= MAX_ALLOWED_GITHUB_REPOS) break;
  }
  return out;
}

export function normalizeGithubHubConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const ownerRaw = cleanStr(src.defaultOwner, 64);
  const defaultOwner = OWNER_RE.test(ownerRaw) && !ownerRaw.includes('..') ? ownerRaw : '';
  return {
    enabled: Boolean(src.enabled),
    token: cleanSecret(src.token, 260),
    defaultOwner,
    allowedRepos: parseAllowedReposInput(src.allowedRepos, defaultOwner),
    allowWriteProposals: src.allowWriteProposals !== false,
  };
}

export function isForbiddenRepoPath(rawPath) {
  const p = String(rawPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (p.includes('\u0000') || p.includes('..')) return true;
  return FORBIDDEN_PATH_PATTERNS.some(re => re.test(p));
}

function encodeRepoPath(rawPath) {
  const cleaned = String(rawPath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
  if (!cleaned) return '';
  return cleaned.split('/').filter(Boolean).map(seg => encodeURIComponent(seg)).join('/');
}

function sanitizeRef(ref) {
  const cleaned = cleanStr(ref, 120);
  if (!cleaned) return '';
  if (!SAFE_REF_RE.test(cleaned) || cleaned.includes('..')) {
    throw Object.assign(new Error('Ugyldig GitHub branch/ref angivet.'), { status: 400 });
  }
  return cleaned;
}

export class GitHubHubService {
  constructor({
    getConfig = () => normalizeGithubHubConfig({}),
    knownSecrets = () => [],
    onAudit = null,
    fetchImpl = globalThis.fetch,
    apiBase = 'https://api.github.com',
  } = {}) {
    this.getConfig = getConfig;
    this.knownSecrets = knownSecrets;
    this.onAudit = onAudit;
    this.fetch = fetchImpl;
    this.apiBase = String(apiBase || 'https://api.github.com').replace(/\/+$/, '');
  }

  #cfg() {
    return normalizeGithubHubConfig(this.getConfig?.() || {});
  }

  #redact(text) {
    const cfg = this.#cfg();
    const secrets = [...(this.knownSecrets?.() || []), cfg.token].filter(Boolean);
    return redactSecrets(String(text || ''), secrets);
  }

  publicStatus() {
    const cfg = this.#cfg();
    const hasToken = cfg.token.length >= 12;
    return {
      enabled: cfg.enabled,
      hasToken,
      ready: Boolean(cfg.enabled && hasToken && cfg.allowedRepos.length > 0),
      defaultOwner: cfg.defaultOwner,
      allowedRepos: [...cfg.allowedRepos],
      allowWriteProposals: cfg.allowWriteProposals,
    };
  }

  assertTokenPresent() {
    const cfg = this.#cfg();
    if (cfg.token.length < 12) {
      throw Object.assign(new Error('GitHub PAT er ikke konfigureret i krypteret vault endnu.'), { status: 503 });
    }
    return cfg;
  }

  assertRepoAllowed(repoInput) {
    const cfg = this.assertTokenPresent();
    if (!cfg.enabled) {
      throw Object.assign(new Error('GitHub Projekt-Broker er deaktiveret i Agent Hub.'), { status: 503 });
    }
    const slug = normalizeGithubRepoSlug(repoInput, cfg.defaultOwner);
    if (!slug) {
      throw Object.assign(new Error('Ugyldigt repository-navn (brug formatet owner/repo).'), { status: 400 });
    }
    const matched = cfg.allowedRepos.find(r => r.toLowerCase() === slug.toLowerCase());
    if (!matched) {
      throw Object.assign(
        new Error(`Repository "${slug}" er ikke på ASTINUS GitHub allowlisten. Tilføj det i Agent Hub først.`),
        { status: 403 },
      );
    }
    const [owner, repo] = matched.split('/');
    return { cfg, slug: matched, owner, repo };
  }

  async #request(method, endpointPath, { body = null, tokenOverride = '' } = {}) {
    const cfg = this.#cfg();
    const token = tokenOverride || cfg.token;
    if (token.length < 12) {
      throw Object.assign(new Error('GitHub PAT mangler.'), { status: 503 });
    }
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ASTINUS-GitHubHub/8.3',
    };
    const init = {
      method,
      headers,
      signal: AbortSignal.timeout(15_000),
    };
    if (body !== null && body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const url = `${this.apiBase}${endpointPath}`;
    const res = await this.fetch(url, init);
    const raw = await res.text().catch(() => '');
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
    if (!res.ok) {
      const msg = this.#redact(data?.message || raw.slice(0, 200) || `HTTP ${res.status}`);
      const status = res.status === 404 ? 404 : res.status === 401 || res.status === 403 ? res.status : 502;
      throw Object.assign(new Error(`GitHub API fejl (${res.status}): ${msg}`), { status });
    }
    return { data, headers: res.headers };
  }

  async testConnection() {
    const cfg = this.assertTokenPresent();
    const { data, headers } = await this.#request('GET', '/user', { tokenOverride: cfg.token });
    const scopesHeader = headers?.get?.('x-oauth-scopes') || '';
    const scopes = scopesHeader
      ? scopesHeader.split(',').map(s => s.trim()).filter(Boolean)
      : [];
    this.onAudit?.('github_hub_connection_tested', { login: data?.login || '', allowedRepos: cfg.allowedRepos.length });
    return {
      ok: true,
      login: cleanStr(data?.login || '', 80),
      name: cleanStr(data?.name || '', 120),
      scopes,
      enabled: cfg.enabled,
      allowedReposCount: cfg.allowedRepos.length,
    };
  }

  async listRepos({ includeRemote = true } = {}) {
    const cfg = this.assertTokenPresent();
    if (!cfg.enabled) {
      throw Object.assign(new Error('GitHub Projekt-Broker er deaktiveret i Agent Hub.'), { status: 503 });
    }
    if (!includeRemote) {
      return {
        repos: cfg.allowedRepos.map(slug => ({ repo: slug })),
      };
    }
    const items = await Promise.all(cfg.allowedRepos.slice(0, 12).map(async (slug) => {
      try {
        const [owner, repo] = slug.split('/');
        const { data } = await this.#request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
        return {
          repo: slug,
          description: cleanStr(data?.description || '', 200),
          defaultBranch: cleanStr(data?.default_branch || 'main', 60),
          private: Boolean(data?.private),
          openIssuesCount: Number(data?.open_issues_count || 0),
          pushedAt: typeof data?.pushed_at === 'string' ? data.pushed_at : null,
          url: cleanStr(data?.html_url || `https://github.com/${slug}`, 240),
        };
      } catch (error) {
        return {
          repo: slug,
          error: this.#redact(error?.message || 'Kunne ikke læse metadata'),
        };
      }
    }));
    return { repos: items };
  }

  async listDirectory({ repo, path = '', ref = '' } = {}) {
    const { slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    if (path && isForbiddenRepoPath(path)) {
      throw Object.assign(new Error('Adgang til hemmelige stier (.env, nøgler, credentials) er blokeret.'), { status: 403 });
    }
    const encoded = encodeRepoPath(path);
    const safeRef = sanitizeRef(ref);
    const query = safeRef ? `?ref=${encodeURIComponent(safeRef)}` : '';
    const suffix = encoded ? `/${encoded}` : '';
    const { data } = await this.#request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents${suffix}${query}`);
    const list = Array.isArray(data) ? data : (data ? [data] : []);
    const entries = list
      .filter(entry => entry && typeof entry.path === 'string' && !isForbiddenRepoPath(entry.path))
      .slice(0, 100)
      .map(entry => ({
        name: cleanStr(entry.name, 120),
        path: cleanStr(entry.path, 300),
        type: entry.type === 'dir' ? 'dir' : 'file',
        size: Number(entry.size || 0),
      }));
    return { repo: slug, path: String(path || '').replace(/^\/+|\/+$/g, ''), ref: safeRef || null, entries };
  }

  async readFile({ repo, path, ref = '' } = {}) {
    const { slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    const cleanPath = String(path ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
    if (!cleanPath) {
      throw Object.assign(new Error('Angiv en filsti (fx README.md eller src/index.mjs).'), { status: 400 });
    }
    if (isForbiddenRepoPath(cleanPath)) {
      throw Object.assign(new Error('Læsning af hemmelige filer (.env, *.pem, *.key, credentials, vault) er blokeret af sikkerhedspolitikken.'), { status: 403 });
    }
    const safeRef = sanitizeRef(ref);
    const query = safeRef ? `?ref=${encodeURIComponent(safeRef)}` : '';
    const encoded = encodeRepoPath(cleanPath);
    const { data } = await this.#request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/contents/${encoded}${query}`);
    if (Array.isArray(data) || data?.type !== 'file') {
      throw Object.assign(new Error('Den angivne sti er en mappe — brug listDirectory i stedet.'), { status: 400 });
    }
    const size = Number(data?.size || 0);
    if (size > MAX_GITHUB_FILE_BYTES) {
      throw Object.assign(new Error(`Filen er for stor (${Math.round(size / 1024)} KB > maks ${Math.round(MAX_GITHUB_FILE_BYTES / 1024)} KB).`), { status: 413 });
    }
    const rawContent = data.encoding === 'base64' && typeof data.content === 'string'
      ? Buffer.from(data.content.replace(/\s+/g, ''), 'base64').toString('utf8')
      : String(data.content || '');
    const redacted = this.#redact(rawContent);
    const maxChars = 48_000;
    const truncated = redacted.length > maxChars;
    return {
      repo: slug,
      path: cleanPath,
      ref: safeRef || null,
      size,
      sha: cleanStr(data?.sha || '', 64),
      content: truncated ? `${redacted.slice(0, maxChars)}\n…[afkortet]` : redacted,
      truncated,
    };
  }

  async listIssues({ repo, state = 'open', limit = 15 } = {}) {
    const { slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    const cleanState = ['open', 'closed', 'all'].includes(String(state || '').toLowerCase())
      ? String(state).toLowerCase()
      : 'open';
    const perPage = Math.max(1, Math.min(30, Number(limit) || 15));
    const { data } = await this.#request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues?state=${cleanState}&per_page=${perPage}`,
    );
    const issues = (Array.isArray(data) ? data : [])
      .filter(item => item && !item.pull_request)
      .map(item => ({
        number: Number(item.number),
        title: cleanStr(item.title, 180),
        state: cleanStr(item.state, 20),
        author: cleanStr(item.user?.login || '', 60),
        labels: Array.isArray(item.labels) ? item.labels.map(l => cleanStr(typeof l === 'string' ? l : l?.name, 40)).filter(Boolean).slice(0, 6) : [],
        updatedAt: typeof item.updated_at === 'string' ? item.updated_at : null,
        url: cleanStr(item.html_url || '', 260),
      }));
    return { repo: slug, state: cleanState, issues };
  }

  async listPullRequests({ repo, state = 'open', limit = 15 } = {}) {
    const { slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    const cleanState = ['open', 'closed', 'all'].includes(String(state || '').toLowerCase())
      ? String(state).toLowerCase()
      : 'open';
    const perPage = Math.max(1, Math.min(30, Number(limit) || 15));
    const { data } = await this.#request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/pulls?state=${cleanState}&per_page=${perPage}`,
    );
    const pullRequests = (Array.isArray(data) ? data : []).map(pr => ({
      number: Number(pr.number),
      title: cleanStr(pr.title, 180),
      state: cleanStr(pr.state, 20),
      draft: Boolean(pr.draft),
      head: cleanStr(pr.head?.ref || '', 100),
      base: cleanStr(pr.base?.ref || '', 100),
      author: cleanStr(pr.user?.login || '', 60),
      updatedAt: typeof pr.updated_at === 'string' ? pr.updated_at : null,
      url: cleanStr(pr.html_url || '', 260),
    }));
    return { repo: slug, state: cleanState, pullRequests };
  }

  async listCommits({ repo, ref = '', limit = 10 } = {}) {
    const { slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    const safeRef = sanitizeRef(ref);
    const perPage = Math.max(1, Math.min(25, Number(limit) || 10));
    const shaParam = safeRef ? `&sha=${encodeURIComponent(safeRef)}` : '';
    const { data } = await this.#request(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/commits?per_page=${perPage}${shaParam}`,
    );
    const commits = (Array.isArray(data) ? data : []).map(c => ({
      sha: cleanStr(c.sha || '', 12),
      message: cleanStr((c.commit?.message || '').split('\n')[0], 160),
      author: cleanStr(c.author?.login || c.commit?.author?.name || '', 60),
      date: typeof c.commit?.author?.date === 'string' ? c.commit.author.date : null,
      url: cleanStr(c.html_url || '', 260),
    }));
    return { repo: slug, ref: safeRef || null, commits };
  }

  async buildRepoContextSummary(repo) {
    const { slug } = this.assertRepoAllowed(repo);
    const [commitsRes, issuesRes, prsRes] = await Promise.allSettled([
      this.listCommits({ repo: slug, limit: 5 }),
      this.listIssues({ repo: slug, state: 'open', limit: 5 }),
      this.listPullRequests({ repo: slug, state: 'open', limit: 5 }),
    ]);

    const lines = [`GitHub projekt-kontekst (${slug}):`];
    if (commitsRes.status === 'fulfilled' && commitsRes.value.commits.length) {
      lines.push('Seneste commits:');
      for (const c of commitsRes.value.commits) {
        lines.push(`- ${c.sha.slice(0, 7)} ${c.message}${c.author ? ` (${c.author})` : ''}`);
      }
    }
    if (issuesRes.status === 'fulfilled' && issuesRes.value.issues.length) {
      lines.push('Åbne issues:');
      for (const i of issuesRes.value.issues) {
        lines.push(`- #${i.number}: ${i.title}`);
      }
    }
    if (prsRes.status === 'fulfilled' && prsRes.value.pullRequests.length) {
      lines.push('Åbne Pull Requests:');
      for (const p of prsRes.value.pullRequests) {
        lines.push(`- #${p.number}${p.draft ? ' [Draft]' : ''}: ${p.title} (${p.head} -> ${p.base})`);
      }
    }
    return this.#redact(lines.join('\n')).slice(0, 2400);
  }

  // =========================================================================
  // Owner-Approved Write Execution (NEVER invoked directly by external peers)
  // =========================================================================
  #assertWriteProposalsAllowed(cfg) {
    if (cfg.allowWriteProposals === false) {
      throw Object.assign(new Error('GitHub skriveforslag er slået fra i ASTINUS GitHub Broker.'), { status: 403 });
    }
  }

  async createIssue({ repo, title, body = '', labels = [] } = {}) {
    const { cfg, slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    this.#assertWriteProposalsAllowed(cfg);
    const cleanTitle = cleanStr(title, 180);
    if (!cleanTitle) throw Object.assign(new Error('Issue-titel er påkrævet.'), { status: 400 });
    const cleanBody = cleanMultiline(body, 6000);
    const cleanLabels = Array.isArray(labels) ? labels.map(l => cleanStr(l, 40)).filter(Boolean).slice(0, 8) : [];
    const payload = { title: cleanTitle, body: cleanBody };
    if (cleanLabels.length) payload.labels = cleanLabels;
    const { data } = await this.#request(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues`,
      { body: payload },
    );
    this.onAudit?.('github_hub_issue_created', { repo: slug, number: data?.number, title: cleanTitle });
    return {
      ok: true,
      kind: 'create_issue',
      repo: slug,
      number: Number(data?.number || 0),
      title: cleanStr(data?.title || cleanTitle, 180),
      url: cleanStr(data?.html_url || '', 260),
    };
  }

  async postComment({ repo, issueNumber, body } = {}) {
    const { cfg, slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    this.#assertWriteProposalsAllowed(cfg);
    const num = Math.round(Number(issueNumber));
    if (!Number.isInteger(num) || num <= 0) {
      throw Object.assign(new Error('Gyldigt issue/PR-nummer er påkrævet.'), { status: 400 });
    }
    const cleanBody = cleanMultiline(body, 6000);
    if (!cleanBody) throw Object.assign(new Error('Kommentartekst er påkrævet.'), { status: 400 });
    const { data } = await this.#request(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/issues/${num}/comments`,
      { body: { body: cleanBody } },
    );
    this.onAudit?.('github_hub_comment_posted', { repo: slug, issueNumber: num, commentId: data?.id });
    return {
      ok: true,
      kind: 'post_comment',
      repo: slug,
      issueNumber: num,
      id: Number(data?.id || 0),
      url: cleanStr(data?.html_url || '', 260),
    };
  }

  async createDraftPr({ repo, title, head, base = 'main', body = '' } = {}) {
    const { cfg, slug, owner, repo: repoName } = this.assertRepoAllowed(repo);
    this.#assertWriteProposalsAllowed(cfg);
    const cleanTitle = cleanStr(title, 180);
    const safeHead = sanitizeRef(head);
    const safeBase = sanitizeRef(base || 'main');
    if (!cleanTitle || !safeHead) {
      throw Object.assign(new Error('Draft PR kræver titel og head-branch.'), { status: 400 });
    }
    const { data } = await this.#request(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/pulls`,
      {
        body: {
          title: cleanTitle,
          head: safeHead,
          base: safeBase,
          body: cleanMultiline(body, 6000),
          draft: true, // Always Draft PR — never auto-merges or marks ready without owner review.
        },
      },
    );
    this.onAudit?.('github_hub_draft_pr_created', { repo: slug, number: data?.number, head: safeHead, base: safeBase });
    return {
      ok: true,
      kind: 'create_draft_pr',
      repo: slug,
      number: Number(data?.number || 0),
      title: cleanStr(data?.title || cleanTitle, 180),
      draft: true,
      url: cleanStr(data?.html_url || '', 260),
    };
  }

  async executeApprovedAction(action) {
    if (!action || typeof action !== 'object') {
      throw Object.assign(new Error('Mangler GitHub-handling at udføre.'), { status: 400 });
    }
    switch (action.kind) {
      case 'create_issue':
        return await this.createIssue(action);
      case 'post_comment':
        return await this.postComment(action);
      case 'create_draft_pr':
        return await this.createDraftPr(action);
      default:
        throw Object.assign(new Error(`Ikke-understøttet GitHub-handling: ${action.kind}`), { status: 400 });
    }
  }
}
