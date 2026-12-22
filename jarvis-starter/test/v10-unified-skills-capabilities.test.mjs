import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { assistantTools, liveTools, validateAssistantTool } from '../assistant-tools.mjs';
import { loadBundledSkills, skillContentHash } from '../skills-registry.mjs';
import { describeSkill } from '../skill-capabilities.mjs';
import { PlaybookDraftsService } from '../playbook-drafts.mjs';
import { OpenClawSkillPolicy } from '../openclaw-skill-manifest.mjs';
import { decisionFeed } from '../owner-review.mjs';
import { runLocalPrivateChat } from '../local-privacy-router.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const serverSource = await readFile(join(root, 'server.mjs'), 'utf8');

function extractHandleLiveTool(ctx) {
  const start = serverSource.indexOf('async function handleLiveTool(');
  const end = serverSource.indexOf('\nconst handleOrganizerTool =', start);
  assert.ok(start > 0 && end > start, 'Expected handleLiveTool block in server.mjs');
  const code = `${serverSource.slice(start, end)}\nhandleLiveTool;`;
  return vm.runInNewContext(code, ctx);
}

function extractSelectChatTools() {
  const start = serverSource.indexOf('const COMPLEX_PROMPT_PATTERN =');
  const end = serverSource.indexOf('\nconst TOOL_PROGRESS_LABELS =', start);
  assert.ok(start > 0 && end > start, 'Expected selectChatTools block in server.mjs');
  const code = `${serverSource.slice(start, end)}\nselectChatTools;`;
  return vm.runInNewContext(code, {});
}

async function createToolHarness({ localOnly = false, researchSearch = null, commerceBrowser = null } = {}) {
  const skills = await loadBundledSkills(root);
  const state = {
    settings: {
      discordAlertsEnabled: true,
      openclawSkills: { 'openclaw-gift-research': false },
    },
    playbookDrafts: [],
    approvals: [
      { id: 'appr-1', title: 'Test-godkendelse', status: 'pending', createdAt: '2026-12-22T10:00:00.000Z', expiresAt: '2099-12-22T10:00:00.000Z' },
    ],
    emailAssistant: {
      drafts: [
        { id: 'mail-1', status: 'pending', createdAt: '2026-12-22T09:00:00.000Z', expiresAt: '2099-12-22T12:00:00.000Z' },
        { id: 'mail-done', status: 'sent', decisionChannel: 'web', decidedAt: '2026-12-22T08:00:00.000Z', createdAt: '2026-12-22T07:55:00.000Z' },
      ],
      sortBatches: [],
    },
    calendarProposals: [],
    groceryProposals: [],
    mcpRegistry: { approvals: [] },
    elspotProposals: [],
    selfDevelopmentJobs: [],
  };
  const save = async () => {};
  const transact = async (_keys, fn) => fn();
  const playbookDrafts = new PlaybookDraftsService({ state, save, transact });

  // Seed approved, superseded, and draft playbooks
  const pbV1 = await playbookDrafts.proposeDraft({
    name: 'Ugentlig sikkerhedstjek',
    description: 'Første version af sikkerhedsrutinen.',
    triggers: ['ugentlig sikkerhed', 'sikkerhedsrutine'],
    steps: ['Kør get_security_posture', 'Opsummér fund på dansk'],
  });
  await playbookDrafts.approve(pbV1.id, 'web');

  const pbV2 = await playbookDrafts.proposeDraft({
    name: 'Ugentlig sikkerhedstjek',
    description: 'Opdateret version med Password Sentinel og LAN audit.',
    triggers: ['ugentlig sikkerhed', 'sikkerhedsrutine'],
    steps: ['Kør get_password_sentinel_status', 'Kør run_lan_port_audit', 'Kør get_security_posture'],
  });
  await playbookDrafts.approve(pbV2.id, 'web');

  const pbDraft = await playbookDrafts.proposeDraft({
    name: 'Fredagsmail opsamling',
    description: 'Kladde til fredagsoprydning i indbakken.',
    triggers: ['fredagsmail'],
    steps: ['Kør get_email_inventory', 'Foreslå arkivering af gamle nyhedsbreve'],
  });

  const openClawSkillPolicy = new OpenClawSkillPolicy({ state, save, transact });
  const searchCalls = [];
  const searchImpl = researchSearch || (async req => {
    searchCalls.push(req);
    return { query: req.query, results: [{ title: 'Offentlig kilde', url: 'https://example.org/advisory' }] };
  });

  const handleLiveTool = extractHandleLiveTool({
    state,
    process: { env: { JARVIS_OPENCLAW_CONTAINER: 'no', REJSEPLANEN_API_KEY: 'configured-key' } },
    skills,
    playbookDrafts,
    openClawSkillPolicy,
    decisionFeed,
    localProvidersOnly: () => localOnly,
    researchSearch: searchImpl,
    commerceBrowser,
    emailAssistant: {
      status: () => ({
        personal: { imapConfigured: true, smtpConfigured: true },
        assistant: { imapConfigured: false, smtpConfigured: true },
      }),
    },
    emailPrivacyFirewall: { mode: () => 'local_screened' },
    discord: { snapshot: () => ({ status: 'connected' }) },
    passwordSentinelAgent: {
      status: () => ({ vaultUnlocked: false, monitoredEmailsCount: 2, openFindingsCount: 3 }),
    },
    passwordRotation: { listJobs: () => [{ id: 'rot-1', status: 'proposed' }] },
    googleCalendar: { status: () => ({ configured: true, connected: true }) },
    mcpRegistry: {
      snapshot: () => ({
        servers: [
          { id: 'mcp-1', name: 'HandleMCP', preset: 'handle-mcp', enabled: true, readOnly: false },
          { id: 'mcp-2', name: 'Deaktiveret', preset: null, enabled: false, readOnly: true },
        ],
      }),
    },
    agentHub: { snapshot: () => ({ agents: [{ id: 'antigravity', name: 'Antigravity' }] }) },
  });

  return { handleLiveTool, state, skills, playbookDrafts, openClawSkillPolicy, searchCalls, pbV1, pbV2, pbDraft };
}

test('new unified discovery, skill, and approval tools have valid schemas, unique names, and safe browser naming', () => {
  const names = assistantTools.map(t => t.name);
  assert.equal(new Set(names).size, names.length, 'No duplicate assistant tool names');

  const newNames = ['discover_capabilities', 'list_skills', 'get_skill', 'run_openclaw_skill', 'list_pending_approvals'];
  for (const name of newNames) {
    assert.ok(liveTools.some(t => t.name === name), `Expected ${name} in liveTools`);
    assert.doesNotMatch(name, /browser|website|web_page/, `${name} must respect browser-workspace naming rule`);
  }

  validateAssistantTool('discover_capabilities', {});
  validateAssistantTool('discover_capabilities', { includeDisabled: false });
  validateAssistantTool('list_skills', { layer: 'bundled', includeHistorical: true, includeDrafts: false });
  validateAssistantTool('get_skill', { id: 'daily-briefing', source: 'bundled', version: '1.0.0' });
  validateAssistantTool('run_openclaw_skill', { skillId: 'openclaw-briefing', tool: 'web_search', query: 'AI sikkerhed', count: 3 });
  validateAssistantTool('list_pending_approvals', { kind: 'email_send', includeReceipts: false, limit: 5 });

  assert.throws(() => validateAssistantTool('get_skill', { id: 'daily-briefing', version: 'latest' }), /./);
  assert.throws(() => validateAssistantTool('run_openclaw_skill', { skillId: 'openclaw-briefing', tool: 'exec', query: 'ls' }), /./);
  assert.throws(() => validateAssistantTool('list_pending_approvals', { limit: 999 }), /./);
});

test('all 5 new tools enforce owner-only private channel scope and reject guild:* with noActionTaken', async () => {
  const { handleLiveTool } = await createToolHarness();
  const cases = [
    ['discover_capabilities', {}],
    ['list_skills', {}],
    ['get_skill', { id: 'daily-briefing' }],
    ['run_openclaw_skill', { skillId: 'openclaw-briefing', tool: 'web_search', query: 'test' }],
    ['list_pending_approvals', {}],
  ];
  for (const [toolName, args] of cases) {
    await assert.rejects(
      handleLiveTool(toolName, args, { scope: 'guild:999888777' }),
      err => err.noActionTaken === true && /ejerens private kanal/i.test(err.message),
      `${toolName} must reject guild scope with noActionTaken: true`,
    );
  }
});

test('discover_capabilities returns structured live boundary matrix without secrets and honors local-only mode', async () => {
  const normal = await createToolHarness({ localOnly: false });
  const res = await normal.handleLiveTool('discover_capabilities', {}, { scope: 'owner' });

  assert.equal(res.scope, 'owner');
  assert.equal(res.localOnly, false);
  assert.equal(res.capabilities.email.personal.imapConfigured, true);
  assert.equal(res.capabilities.email.assistant.imapConfigured, false);
  assert.equal(res.capabilities.email.privacyFirewallMode, 'local_screened');
  assert.equal(res.capabilities.email.readBoundary, 'read_only');
  assert.equal(res.capabilities.email.writeBoundary, 'owner_approval_required');
  assert.equal(res.capabilities.discord.botStatus, 'connected');
  assert.equal(res.capabilities.discord.discordAlertsEnabled, true);
  assert.equal(res.capabilities.passwordSentinel.vaultUnlocked, false);
  assert.equal(res.capabilities.passwordSentinel.openFindingsCount, 3);
  assert.equal(res.capabilities.passwordSentinel.remediationBoundary, 'blocked');
  assert.equal(res.capabilities.networkAndSecurity.boundary, 'read_only');
  assert.equal(res.capabilities.mcp.activeCount, 1);
  assert.equal(res.capabilities.openclaw.enabledCount, 6);
  assert.equal(res.capabilities.openclaw.totalCount, 7);
  assert.equal(res.capabilities.skillsAndPlaybooks.bundledTotal, 15);
  assert.equal(res.capabilities.skillsAndPlaybooks.playbooksApproved, 1);
  assert.equal(res.capabilities.skillsAndPlaybooks.playbooksDraft, 1);
  assert.equal(res.capabilities.skillsAndPlaybooks.playbooksSuperseded, 1);
  assert.equal(res.capabilities.approvals.pendingCount, 3);
  assert.equal(res.capabilities.approvals.selfApprovalAllowed, false);
  assert.ok(res.forbiddenActions.includes('self_approval_of_proposals'));
  assert.doesNotMatch(JSON.stringify(res), /configured-key|sk-proj-|refreshToken|accessToken|apiKey/i);

  const local = await createToolHarness({ localOnly: true });
  const localRes = await local.handleLiveTool('discover_capabilities', {}, { scope: 'owner' });
  assert.equal(localRes.localOnly, true);
  assert.equal(localRes.capabilities.privacyMode.boundary, 'blocked');
  assert.equal(localRes.capabilities.email.writeBoundary, 'blocked');
  assert.equal(localRes.capabilities.discord.boundary, 'blocked');
  assert.equal(localRes.capabilities.openclaw.boundary, 'blocked');
  assert.equal(localRes.capabilities.mcp.boundary, 'blocked');
});

test('list_skills and get_skill discover current and historical bundled skills, approved/draft/superseded playbooks, and OpenClaw manifest', async () => {
  const { handleLiveTool, pbV1, pbV2, pbDraft } = await createToolHarness();

  const all = await handleLiveTool('list_skills', { layer: 'all', includeHistorical: true, includeDrafts: true }, { scope: 'owner' });
  assert.equal(all.permissions, 'existing-authorized-tools-only');
  assert.equal(all.bundled.length, 15);
  assert.ok(all.bundled.some(s => s.name === 'daily-briefing' && s.version === '1.0.0' && s.current === false && s.contentHash));
  assert.ok(all.bundled.some(s => s.name === 'password-breach-triage' && s.version === '1.1.0' && s.current === true && s.contentHash));
  assert.deepEqual(
    all.playbooks.map(p => p.status).sort(),
    ['approved', 'draft', 'superseded'],
  );
  assert.equal(all.openclaw.length, 7);
  assert.equal(all.openclaw.find(s => s.skillId === 'openclaw-gift-research').enabled, false);
  assert.equal(all.openclaw.find(s => s.skillId === 'openclaw-security-briefing').enabled, true);

  const filtered = await handleLiveTool('list_skills', { layer: 'all', includeHistorical: false, includeDrafts: false }, { scope: 'owner' });
  assert.ok(filtered.bundled.every(s => s.current === true));
  assert.equal(filtered.playbooks.length, 1);
  assert.equal(filtered.playbooks[0].status, 'approved');

  // get_skill: current bundled skill
  const cur = await handleLiveTool('get_skill', { id: 'password-breach-triage' }, { scope: 'owner' });
  assert.equal(cur.source, 'bundled');
  assert.equal(cur.version, '1.1.0');
  assert.equal(cur.current, true);
  assert.equal(cur.permissions, 'existing-authorized-tools-only');
  assert.equal(cur.contract.schemaVersion, 1);
  assert.match(cur.body, /Password Sentinel/);

  // get_skill: explicit historical 1.0.0 bundled skill
  const hist = await handleLiveTool('get_skill', { id: 'daily-briefing', source: 'bundled', version: '1.0.0' }, { scope: 'owner' });
  assert.equal(hist.source, 'bundled');
  assert.equal(hist.version, '1.0.0');
  assert.equal(hist.current, false);
  assert.equal(hist.status, 'historical');
  assert.equal(hist.permissions, 'existing-authorized-tools-only');

  // get_skill: unknown version never falls back
  await assert.rejects(
    handleLiveTool('get_skill', { id: 'daily-briefing', source: 'bundled', version: '9.9.9' }, { scope: 'owner' }),
    err => err.code === 'SKILL_NOT_FOUND' && err.noActionTaken === true,
  );

  // get_skill: playbooks by slug (prefers approved), by exact ID (superseded & draft)
  const pbApproved = await handleLiveTool('get_skill', { id: 'ugentlig-sikkerhedstjek', source: 'playbook' }, { scope: 'owner' });
  assert.equal(pbApproved.id, pbV2.id);
  assert.equal(pbApproved.status, 'approved');
  assert.equal(pbApproved.executable, true);
  assert.equal(pbApproved.permissions, 'existing-authorized-tools-only');

  const pbSuperseded = await handleLiveTool('get_skill', { id: pbV1.id, source: 'playbook' }, { scope: 'owner' });
  assert.equal(pbSuperseded.status, 'superseded');
  assert.equal(pbSuperseded.executable, false);

  const pbDraftDetail = await handleLiveTool('get_skill', { id: pbDraft.id, source: 'playbook' }, { scope: 'owner' });
  assert.equal(pbDraftDetail.status, 'draft');
  assert.equal(pbDraftDetail.executable, false);

  // get_skill: OpenClaw entry
  const oc = await handleLiveTool('get_skill', { id: 'openclaw-security-briefing', source: 'openclaw' }, { scope: 'owner' });
  assert.equal(oc.source, 'openclaw');
  assert.equal(oc.enabled, true);
  assert.equal(oc.dataBoundary, 'public-only');
  assert.equal(oc.permissions, 'existing-authorized-tools-only');
});

test('run_openclaw_skill executes enabled public read-only skills and fails closed on every unsafe condition', async () => {
  const { handleLiveTool, searchCalls } = await createToolHarness({ localOnly: false });

  // Enabled public web_search succeeds
  const ok = await handleLiveTool('run_openclaw_skill', {
    skillId: 'openclaw-security-briefing',
    tool: 'web_search',
    query: 'Node.js 22 security advisory',
    count: 2,
  }, { scope: 'owner' });
  assert.equal(ok.skillId, 'openclaw-security-briefing');
  assert.equal(ok.dataBoundary, 'public-only');
  assert.equal(ok.writePolicy, 'read-only');
  assert.equal(ok.untrustedData, true);
  assert.equal(searchCalls.length, 1);
  assert.equal(searchCalls[0].query, 'Node.js 22 security advisory');
  assert.equal(searchCalls[0].count, 2);

  // Disabled skill fails closed
  await assert.rejects(
    handleLiveTool('run_openclaw_skill', {
      skillId: 'openclaw-gift-research',
      tool: 'web_search',
      query: 'brætspil gaveidé',
    }, { scope: 'owner' }),
    err => err.code === 'OPENCLAW_SKILL_DISABLED' && err.noActionTaken === true,
  );

  // Forbidden tool fails closed
  await assert.rejects(
    handleLiveTool('run_openclaw_skill', {
      skillId: 'openclaw-security-briefing',
      tool: 'exec',
      query: 'whoami',
    }, { scope: 'owner' }),
    err => err.noActionTaken === true && /forbudt/i.test(err.message),
  );

  // Private IP / localhost URL in contained_product_read fails closed
  for (const badUrl of ['https://127.0.0.1/admin', 'https://localhost/secret', 'http://www.proshop.dk/item', 'https://192.168.1.1/']) {
    await assert.rejects(
      handleLiveTool('run_openclaw_skill', {
        skillId: 'openclaw-price-compare',
        tool: 'contained_product_read',
        url: badUrl,
        store: 'proshop',
      }, { scope: 'owner' }),
      err => err.noActionTaken === true && /offentlige HTTPS/i.test(err.message),
      `Must reject unsafe URL ${badUrl}`,
    );
  }

  // Secret in query fails closed
  await assert.rejects(
    handleLiveTool('run_openclaw_skill', {
      skillId: 'openclaw-security-briefing',
      tool: 'web_search',
      query: 'sk-proj-1234567890abcdefghijklmnop',
    }, { scope: 'owner' }),
    err => err.noActionTaken === true,
  );

  // contained_product_read when browser runtime is not enabled fails closed cleanly
  await assert.rejects(
    handleLiveTool('run_openclaw_skill', {
      skillId: 'openclaw-price-compare',
      tool: 'contained_product_read',
      url: 'https://www.proshop.dk/product/123',
      store: 'proshop',
    }, { scope: 'owner' }),
    err => err.code === 'OPENCLAW_BROWSER_UNAVAILABLE' && err.noActionTaken === true,
  );

  // Local-only mode fails closed before any external call
  const local = await createToolHarness({ localOnly: true });
  await assert.rejects(
    local.handleLiveTool('run_openclaw_skill', {
      skillId: 'openclaw-security-briefing',
      tool: 'web_search',
      query: 'CVE 2026',
    }, { scope: 'owner' }),
    err => err.code === 'LOCAL_ONLY_BLOCKED' && err.noActionTaken === true,
  );
  assert.equal(local.searchCalls.length, 0);
});

test('list_pending_approvals is strictly read-only, filters by kind, and never mutates state or allows self-approval', async () => {
  const { handleLiveTool, state } = await createToolHarness();
  const snapshotBefore = JSON.stringify(state);

  const all = await handleLiveTool('list_pending_approvals', {}, { scope: 'owner' });
  assert.equal(all.selfApprovalAllowed, false);
  assert.equal(all.pendingCount, 3);
  assert.equal(all.totalPendingCount, 3);
  assert.ok(all.pending.some(p => p.id === 'approval:appr-1' && p.status === 'pending'));
  assert.ok(all.pending.some(p => p.id === 'email_send:mail-1' && p.status === 'pending'));
  assert.ok(all.pending.some(p => p.kind === 'playbook' && p.status === 'pending'));
  assert.ok(all.receipts.some(r => r.id === 'email_send:mail-done' && r.status === 'sent'));

  const mailOnly = await handleLiveTool('list_pending_approvals', { kind: 'email_send', includeReceipts: false }, { scope: 'owner' });
  assert.equal(mailOnly.pendingCount, 1);
  assert.equal(mailOnly.pending[0].kind, 'email_send');
  assert.equal(mailOnly.receipts.length, 0);

  assert.equal(JSON.stringify(state), snapshotBefore, 'list_pending_approvals must never mutate state');
});

test('selectChatTools widens for skill, capability, boundary, and approval prompts while preserving single-domain read narrowing', () => {
  const selectChatTools = extractSelectChatTools();

  const widePrompts = [
    'Hvad kan du hjælpe mig med?',
    'Hvilke skills og playbooks har du?',
    'Vis mine afventende godkendelser',
    'Hvad er dine sikkerhedsgrænser og tilladelser?',
    'Hvilke kapabiliteter er aktive lige nu?',
  ];
  for (const message of widePrompts) {
    const picked = selectChatTools({ message, history: [], allTools: assistantTools, round: 0 });
    assert.equal(picked.intent, 'full_default', `Expected full_default for "${message}"`);
    assert.equal(picked.tools.length, assistantTools.length);
  }

  const narrowCases = [
    ['Har jeg fået mail fra PostNord?', 'pilot_email_read'],
    ['Hvad er elprisen i dag?', 'pilot_energy_weather_read'],
    ['Hvad dækker min rejseforsikring?', 'pilot_documents_receipts_read'],
    ['Hvad er ugens tilbud i REMA?', 'pilot_grocery_offers_read'],
    ['Vis mine automatiseringer', 'pilot_automations_mcp_read'],
    ['Hvad er der i min kalender i dag?', 'pilot_calendar_briefing_read'],
  ];
  for (const [message, expectedIntent] of narrowCases) {
    const picked = selectChatTools({ message, history: [], allTools: assistantTools, round: 0 });
    assert.equal(picked.intent, expectedIntent, `Expected narrowed ${expectedIntent} for "${message}"`);
    assert.ok(picked.tools.length < assistantTools.length);
  }
});

test('new v1.1.0 bundled SKILL.md procedures parse cleanly, freeze contracts, match Danish triggers, and keep stable hashes', async () => {
  const registryA = await loadBundledSkills(root);
  const registryB = await loadBundledSkills(root);

  const newSkills = [
    { name: 'password-breach-triage', query: 'Tjek mine lækkede adgangskoder i password sentinel', category: 'sikkerhed' },
    { name: 'mailbox-inventory-cleanup', query: 'Lav mailinventar og ryd op i mail', category: 'mail' },
    { name: 'network-security-audit', query: 'Kør en netværksaudit og sikkerhedsaudit', category: 'sikkerhed' },
  ];

  for (const spec of newSkills) {
    const skillA = registryA.resolve(spec.name, '1.1.0');
    const skillB = registryB.resolve(spec.name, '1.1.0');
    const detail = registryA.detail(spec.name, '1.1.0');

    assert.equal(detail.current, true);
    assert.equal(detail.permissions, 'existing-authorized-tools-only');
    assert.equal(detail.contentHash, skillContentHash(skillA));
    assert.equal(skillContentHash(skillA), skillContentHash(skillB), `${spec.name}: deterministic hash`);
    assert.equal(detail.contract.schemaVersion, 1);
    assert.equal(detail.contract.budget.authority, 'reviewed-job-policy');
    assert.ok(detail.contract.purpose.length > 30);
    assert.ok(detail.contract.unknownPolicy.length > 30);
    assert.ok(detail.contract.inputs.length >= 2);
    assert.ok(detail.contract.outputs.length >= 2);
    assert.ok(detail.contract.sources.length >= 2);
    assert.ok(detail.contract.tools.length >= 2);
    assert.ok(detail.contract.examples.length >= 2);
    assert.throws(() => { skillA.contract.budget.defaults.maxRunsPerDay = 99; }, TypeError);

    const matched = registryA.relevant(spec.query);
    assert.equal(matched[0]?.name, spec.name, `Trigger match for "${spec.query}"`);

    const described = describeSkill(detail, { modelConfigured: true });
    assert.equal(described.source, 'jarvis');
    assert.equal(described.category, spec.category);
    assert.ok(described.examples.length >= 2);
  }
});

test('runLocalPrivateChat includes honest local-only boundary summary in Ollama system prompt', async () => {
  let capturedSystem = '';
  const res = await runLocalPrivateChat({
    message: 'Hvad kan du gøre i lokal tilstand?',
    forceLocal: true,
    ollamaClient: {
      status: () => ({ configured: true, model: 'llama3.2:latest' }),
      summarize: async ({ system }) => {
        capturedSystem = system;
        return { text: 'Jeg kører 100% lokalt uden sky-kald.', model: 'llama3.2:latest' };
      },
    },
  });

  assert.match(res.answer, /^\[Privat lokal · llama3\.2:latest\]/);
  assert.match(capturedSystem, /Ingen sky-egress/i);
  assert.match(capturedSystem, /Ingen eksterne handlinger/i);
  assert.match(capturedSystem, /ASTINUS Web UI/i);
});
