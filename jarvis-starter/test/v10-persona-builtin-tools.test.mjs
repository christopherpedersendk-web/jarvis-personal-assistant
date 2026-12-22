import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { assistantTools, validateAssistantTool } from '../assistant-tools.mjs';
import { createSecretaryToolHandler } from '../secretary-tools.mjs';

const NEW_TOOLS = [
  'get_email_inventory',
  'propose_email_cleanup',
  'run_lan_port_audit',
  'get_security_posture',
  'get_password_sentinel_status',
  'run_password_breach_scan',
  'propose_password_remediation',
  'list_openclaw_skills',
];

test('persona.md reflects ASTINUS v9.9+ built-in tools and removes outdated v4 external-action disclaimer', async () => {
  const persona = await readFile(new URL('../persona.md', import.meta.url), 'utf8');
  assert.doesNotMatch(persona, /ingen ekstern handling er endnu automatisk koblet på/i);
  assert.doesNotMatch(persona, /Dette er version 4/i);
  for (const token of [
    'get_email_inventory',
    'propose_email_sort',
    'propose_email_cleanup',
    'propose_email_send',
    'send_owner_notification',
    'run_password_breach_scan',
    'propose_password_remediation',
    'run_lan_port_audit',
    'get_security_posture',
    'list_openclaw_skills',
    'list_mcp_servers',
    'Godkend',
  ]) {
    assert.ok(persona.includes(token), `persona.md missing built-in capability reference: ${token}`);
  }
});

test('all new built-in security, email, network, and OpenClaw tools are registered, unique, and validate cleanly', () => {
  const names = assistantTools.map(t => t.name);
  assert.equal(new Set(names).size, names.length, 'duplicate tool names found in assistantTools');

  for (const name of NEW_TOOLS) {
    assert.ok(names.includes(name), `missing tool in assistantTools: ${name}`);
  }

  validateAssistantTool('get_email_inventory', { account: 'personal', includeSample: true, limit: 10 });
  validateAssistantTool('propose_email_sort', { account: 'personal', limit: 20, includeCategorized: true });
  validateAssistantTool('propose_email_cleanup', { account: 'personal', folder: 'Nyhedsbreve', olderThanDays: 30, limit: 50 });
  validateAssistantTool('run_lan_port_audit', {});
  validateAssistantTool('get_security_posture', {});
  validateAssistantTool('get_password_sentinel_status', { findingStatus: 'open' });
  validateAssistantTool('run_password_breach_scan', { includeBreachApis: true, includeKAnon: true });
  validateAssistantTool('propose_password_remediation', { batch: true, mode: 'guided' });
  validateAssistantTool('propose_password_remediation', { findingId: 'finding-1' });
  validateAssistantTool('list_openclaw_skills', {});

  assert.throws(() => validateAssistantTool('propose_email_cleanup', { olderThanDays: 0 }), /./);
  assert.throws(() => validateAssistantTool('propose_password_remediation', { mode: 'invalid' }), /./);
});

test('selectChatTools widens capability, Discord, email cleanup, breach scan, LAN audit, and OpenClaw prompts to full catalog', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const from = source.indexOf('const COMPLEX_PROMPT_PATTERN =');
  const to = source.indexOf('\nasync function textReply(', from);
  const { selectChatTools, TOOL_PROGRESS_LABELS } = vm.runInNewContext(
    `${source.slice(from, to)}\n({ selectChatTools, TOOL_PROGRESS_LABELS })`,
    { assistantTools },
  );

  for (const name of NEW_TOOLS) {
    assert.ok(TOOL_PROGRESS_LABELS[name], `missing SSE progress label for ${name}`);
  }

  const widenedPrompts = [
    'Kan du sende beskeder på Discord eller mail?',
    'Har du adgang til min personlige mail?',
    'Lav et inventar og ryd op i min mailboks',
    'Start en skanning for lækkede adgangskoder og igangsæt afhjælpning',
    'Kør en port-audit på netværket',
    'Hvilke OpenClaw-skills har du?',
  ];
  for (const prompt of widenedPrompts) {
    const picked = selectChatTools({ message: prompt, history: [], allTools: assistantTools, round: 0 });
    assert.equal(picked.intent, 'full_default', `expected full_default for "${prompt}", got ${picked.intent}`);
    assert.equal(picked.tools.length, assistantTools.length);
  }

  // Pure read-only email check still narrows to the 3 read-only email tools
  const pureEmailRead = selectChatTools({
    message: 'Har jeg fået mail fra PostNord?',
    history: [],
    allTools: assistantTools,
    round: 0,
  });
  assert.equal(pureEmailRead.intent, 'pilot_email_read');
  assert.equal(pureEmailRead.tools.length, 3);
});

test('send_owner_notification reports discord: false truthfully when notifyDiscord returns false', async () => {
  const handler = createSecretaryToolHandler({
    webPush: { sendToAll: async () => ({ sent: 1 }) },
    notifyDiscord: async () => false,
    secretary: { addInbox: async () => ({ id: 'inb-1' }) },
  });
  const res = await handler('send_owner_notification', {
    title: 'Test',
    message: 'Hej ejer',
  }, { channel: 'text' });
  assert.equal(res.ok, true);
  assert.equal(res.channels.discord, false);
  assert.equal(res.channels.inbox, true);
});

test('new built-in live tool handlers enforce owner-only scope and invoke underlying services cleanly', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function handleLiveTool(');
  const end = source.indexOf('\nconst handleOrganizerTool =', start);
  assert.ok(start >= 0 && end > start, 'expected handleLiveTool boundaries');
  const fnSource = source.slice(start, end);

  const calls = [];
  const ctx = {
    process: { env: { JARVIS_OPENCLAW_CONTAINER: 'yes' } },
    emailAssistant: {
      status: () => ({ personal: { imapConfigured: true, smtpConfigured: true }, assistant: { imapConfigured: false, smtpConfigured: false } }),
      searchEmails: async opts => { calls.push(['searchEmails', opts]); return { messages: [{ uid: '1', subject: 'Hej' }] }; },
      proposeAgedCleanup: async opts => { calls.push(['proposeAgedCleanup', opts]); return { status: 'pending_approval', batch: { id: 'b-1', account: opts.account, sourceMailbox: opts.folder, moves: [{ uid: '1' }], expiresAt: '2026-12-23T00:00:00Z' } }; },
    },
    passwordSentinelAgent: {
      status: () => ({ vaultUnlocked: true, monitoredEmailsCount: 1, openFindingsCount: 1 }),
      listMonitoredEmails: () => ['owner@example.com'],
      listFindings: () => [{ id: 'f-1', kind: 'password_breached', entryId: 'e-1', passwordExposed: true }],
      listDiscoveredAccounts: () => [],
      runSurveillanceSweep: async opts => { calls.push(['runSurveillanceSweep', opts]); return { checked: 1, newFindings: 1 }; },
      proposeReviewedFinding: async (fid, eid) => { calls.push(['proposeReviewedFinding', fid, eid]); return { id: 'rot-1', service: 'example.com' }; },
    },
    passwordRotation: {
      listJobs: () => [{ id: 'rot-1', status: 'pending' }],
      proposeRotation: async opts => { calls.push(['proposeRotation', opts]); return { id: 'rot-2', service: 'example.com' }; },
      proposeBatchRotation: async opts => { calls.push(['proposeBatchRotation', opts]); return { proposed: [{ id: 'rot-3' }] }; },
    },
    passwordVault: {
      isUnlocked: () => true,
      listEntriesSafe: () => [{ id: 'e-1', service: 'example.com', breachStatus: 'breached' }],
    },
    breachMonitor: { listProviders: () => [{ id: 'hibp', configured: true }] },
    openClawSkillPolicy: { list: () => [{ id: 'public-web-read', enabled: true }] },
    executeLanPortAudit: async () => { calls.push(['executeLanPortAudit']); return { hostsAudited: 1, alerts: [] }; },
    executeSecurityPostureAudit: () => { calls.push(['executeSecurityPostureAudit']); return { ok: true, checks: [] }; },
    discord: { notifyOwnerApproval: async () => true },
    notifyApprovalPush: () => {},
  };
  const handleLiveTool = vm.runInNewContext(`${fnSource}\nhandleLiveTool;`, ctx);

  for (const name of NEW_TOOLS) {
    await assert.rejects(
      () => handleLiveTool(name, {}, { scope: 'guild:123' }),
      err => err.noActionTaken === true,
      `expected ${name} to reject non-owner scope`,
    );
  }

  const inv = await handleLiveTool('get_email_inventory', { account: 'personal', includeSample: true }, { scope: 'owner' });
  assert.equal(inv.status.personal.smtpConfigured, true);
  assert.equal(inv.sample.messages.length, 1);

  const clean = await handleLiveTool('propose_email_cleanup', { account: 'personal', folder: 'Nyhedsbreve', olderThanDays: 14 }, { scope: 'owner' });
  assert.equal(clean.batch.id, 'b-1');

  const scan = await handleLiveTool('run_password_breach_scan', {}, { scope: 'owner' });
  assert.equal(scan.report.newFindings, 1);

  const remBatch = await handleLiveTool('propose_password_remediation', { batch: true, mode: 'guided' }, { scope: 'owner' });
  assert.equal(remBatch.proposed.length, 1);

  const remFinding = await handleLiveTool('propose_password_remediation', { findingId: 'f-1' }, { scope: 'owner' });
  assert.equal(remFinding.job.id, 'rot-1');

  const lan = await handleLiveTool('run_lan_port_audit', {}, { scope: 'owner' });
  assert.equal(lan.hostsAudited, 1);

  const posture = await handleLiveTool('get_security_posture', {}, { scope: 'owner' });
  assert.equal(posture.ok, true);

  const oc = await handleLiveTool('list_openclaw_skills', {}, { scope: 'owner' });
  assert.equal(oc.mode, 'contained_container');
  assert.equal(oc.skills.length, 1);
});
