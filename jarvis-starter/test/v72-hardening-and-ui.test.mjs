import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { DurableState } from '../durable-state.mjs';
import { buildApprovalComponents, parseApprovalInteraction } from '../discord-gateway.mjs';
import { AutomationRulesService } from '../automation-rules.mjs';
import { McpRegistryService } from '../mcp-registry.mjs';
import { SubagentWorkerService } from '../subagent-worker.mjs';
import { assistantTools } from '../assistant-tools.mjs';

async function createState(initial = {}) {
  const store = new DurableState({ initial, write: async () => {} });
  await store.initialize();
  return {
    state: store.state,
    save: () => store.save(),
    transact: (...args) => store.transact(...args),
  };
}

test('Discord interactive approval components support mcp and playbook prefixes and reject unauthorized users', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const mcpRows = buildApprovalComponents({ id }, { prefix: 'mcp' });
  assert.equal(mcpRows[0].components[0].label, 'Godkend MCP-kald');
  assert.equal(mcpRows[0].components[0].custom_id, `jarvis:mcp:approve:${id}`);
  assert.equal(mcpRows[0].components[1].custom_id, `jarvis:mcp:reject:${id}`);

  const pbRows = buildApprovalComponents({ id }, { prefix: 'playbook' });
  assert.equal(pbRows[0].components[0].label, 'Godkend playbook');
  assert.equal(pbRows[0].components[0].custom_id, `jarvis:playbook:approve:${id}`);

  const config = { userId: '123456789012345678', guildId: '987654321098765432' };
  const okMcp = parseApprovalInteraction({
    type: 3,
    id: '222222222222222222',
    token: 'tok-abc',
    user: { id: config.userId },
    data: { custom_id: `jarvis:mcp:approve:${id}` },
    message: { content: 'HA forslag' },
  }, config);
  assert.equal(okMcp.ok, true);
  assert.equal(okMcp.kind, 'mcp');
  assert.equal(okMcp.decision, 'approve');
  assert.equal(okMcp.approvalId, id);

  const okPb = parseApprovalInteraction({
    type: 3,
    id: '222222222222222223',
    token: 'tok-def',
    user: { id: config.userId },
    data: { custom_id: `jarvis:playbook:reject:${id}` },
    message: { content: 'Playbook kladde' },
  }, config);
  assert.equal(okPb.ok, true);
  assert.equal(okPb.kind, 'playbook');
  assert.equal(okPb.decision, 'reject');

  const denied = parseApprovalInteraction({
    type: 3,
    id: '222222222222222224',
    token: 'tok-ghi',
    user: { id: '999999999999999999' },
    data: { custom_id: `jarvis:mcp:approve:${id}` },
  }, config);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'user');
});

test('AutomationRulesService dispatches interactive Discord MCP approval card for ha_mcp_propose_service', async () => {
  const { state, save, transact } = await createState();
  const mcpRegistry = new McpRegistryService({
    state,
    save,
    transact,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }),
    }),
  });
  await mcpRegistry.addServer({ preset: 'ha-mcp', url: 'http://127.0.0.1:8123/mcp' });

  const sentApprovals = [];
  const rules = new AutomationRulesService({
    state,
    save,
    transact,
    mcpRegistry,
    notifyDiscordApproval: async (approval, opts) => {
      sentApprovals.push({ approval, opts });
      return true;
    },
  });

  const rule = await rules.createRule({
    name: 'Opvask ved billig strøm',
    trigger: { type: 'dk2_price_below', maxDkkPerKwh: 0.75 },
    action: {
      type: 'ha_mcp_propose_service',
      domain: 'switch',
      service: 'turn_on',
      entityId: 'switch.opvaskemaskine',
      channels: ['discord'],
    },
  });

  const res = await rules.runRuleNow(rule.id);
  const outcome = res.result;
  assert.equal(outcome.status, 'pending_approval');
  assert.equal(sentApprovals.length, 1);
  assert.equal(sentApprovals[0].opts.prefix, 'mcp');
  assert.equal(sentApprovals[0].approval.id, outcome.approvalId);
  assert.match(sentApprovals[0].approval.title, /switch\.turn_on/);
});

test('SubagentWorkerService.recover() marks orphaned queued and running jobs as failed without touching completed jobs', async () => {
  const { state, save, transact } = await createState({
    subagentJobs: [
      { id: '1', title: 'Queued', status: 'queued', createdAt: '2026-12-07T08:00:00.000Z', updatedAt: '2026-12-07T08:00:00.000Z' },
      { id: '2', title: 'Running', status: 'running', createdAt: '2026-12-07T08:01:00.000Z', updatedAt: '2026-12-07T08:01:00.000Z' },
      { id: '3', title: 'Done', status: 'completed', result: 'Færdig', createdAt: '2026-12-07T08:02:00.000Z', updatedAt: '2026-12-07T08:02:00.000Z' },
    ],
  });
  const worker = new SubagentWorkerService({ state, save, transact, callModel: async () => ({}), executeTool: async () => ({}) });
  const res = await worker.recover();
  assert.equal(res.recovered, 2);
  assert.equal(worker.get('1').status, 'failed');
  assert.match(worker.get('1').error, /servergenstart/);
  assert.equal(worker.get('2').status, 'failed');
  assert.equal(worker.get('3').status, 'completed');
});

test('Domain-grouped selectChatTools narrows single-domain read-only turns and falls back on multi-domain or write prompts', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const from = source.indexOf('const COMPLEX_PROMPT_PATTERN =');
  const to = source.indexOf('\nasync function textReply(', from);
  const { selectChatTools } = vm.runInNewContext(source.slice(from, to) + '\n({ selectChatTools })', { assistantTools });

  const cases = [
    ['Hvad er elprisen i dag?', 'pilot_energy_weather_read', 3],
    ['Hvad dækker min rejseforsikring?', 'pilot_documents_receipts_read', 4],
    ['Hvad er ugens tilbud i REMA?', 'pilot_grocery_offers_read', 3],
    ['Vis mine automatiseringer', 'pilot_automations_mcp_read', 4],
    ['Hvad er der i min kalender i dag?', 'pilot_calendar_briefing_read', 5],
  ];
  for (const [message, expectedIntent, expectedCount] of cases) {
    const picked = selectChatTools({ message, history: [], allTools: assistantTools, round: 0 });
    assert.equal(picked.intent, expectedIntent, `unexpected intent for "${message}"`);
    assert.equal(picked.tools.length, expectedCount, `unexpected tool count for "${message}"`);
  }

  // Multi-domain and mutating prompts must widen to full catalog
  const multi = selectChatTools({ message: 'Hvad er elprisen og hvad dækker min rejseforsikring?', history: [], allTools: assistantTools, round: 0 });
  assert.equal(multi.intent, 'full_default');
  assert.equal(multi.tools.length, assistantTools.length);

  const mutating = selectChatTools({ message: 'Opret en automatisering for billig elpris', history: [], allTools: assistantTools, round: 0 });
  assert.equal(mutating.intent, 'full_default');
  assert.equal(mutating.tools.length, assistantTools.length);
});

test('Web UI parity cards for LLM providers, playbooks, subagents, automations, and archive exist in index.html', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of [
    'llm-providers-list',
    'llm-cache-pill',
    'playbooks-list',
    'subagent-form',
    'subagents-list',
    'automation-rule-form',
    'webhook-form',
    'automations-rules-list',
    'automations-webhooks-list',
    'archive-search-form',
    'archive-wrapup-btn',
    'archive-results-list',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing UI parity element #${id}`);
  }
});
