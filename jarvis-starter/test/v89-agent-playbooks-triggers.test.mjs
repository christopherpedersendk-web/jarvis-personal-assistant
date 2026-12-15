import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  AGENT_CHAIN_TEMPLATES,
  AgentHubService,
  handleAgentCommand,
} from '../agent-hub.mjs';

function makeHub({ dir, nowRef, notifications, llmCalls, githubRepos = ['owner/app'] }) {
  const peers = [
    { id: 'peer-gemini', name: 'Gemini Research', kind: 'gemini', direction: 'outbound_llm', model: 'gemini:gemini-2.5-pro', enabled: true },
    { id: 'peer-chatgpt', name: 'ChatGPT Draft', kind: 'chatgpt', direction: 'outbound_llm', model: 'openai:gpt-4.1', enabled: true },
    { id: 'peer-ag', name: 'Antigravity', kind: 'antigravity', direction: 'inbound_mcp', enabled: true, scopes: ['tasks:claim', 'tasks:submit'] },
    { id: 'peer-flow', name: 'Google Flow', kind: 'flow', direction: 'outbound_veo', enabled: true },
  ];
  const llmRouter = {
    async responses({ body }) {
      llmCalls.push({ model: body.model, input: body.input });
      const tag = body.model.includes('gemini') ? 'Gemini-analyse' : 'ChatGPT-handlingsplan';
      return {
        provider: body.model.split(':')[0],
        model: body.model,
        output_text: `${tag}: Færdig vurdering af opgaven.`,
      };
    },
  };
  const githubHub = {
    publicStatus: () => ({ enabled: true, hasToken: true, ready: true, allowedRepos: githubRepos }),
    assertRepoAllowed: slug => {
      if (!githubRepos.includes(slug)) throw Object.assign(new Error(`Repo ikke på allowlist: ${slug}`), { status: 403 });
      return { slug };
    },
    buildRepoContextSummary: async slug => `Live GitHub status for ${slug}: 2 åbne PRs, 3 åbne issues.`,
  };
  return new AgentHubService({
    dataDir: dir,
    getPeers: () => peers,
    llmRouter,
    githubHub,
    onNotify: note => notifications.push(note),
    now: () => nowRef.value,
  });
}

test('v8.9.0 Multi-agent chain templates run end-to-end, inject GitHub context, gate Flow approvals, and notify owner', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v89-tpl-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const nowRef = { value: Date.parse('2026-12-08T07:55:00.000Z') };
  const notifications = [];
  const llmCalls = [];
  const hub = makeHub({ dir, nowRef, notifications, llmCalls });
  await hub.load();

  assert.equal(Object.keys(AGENT_CHAIN_TEMPLATES).length, 4);

  // 1. repo_digest auto-resolves single allowlisted repo and cascades Gemini -> ChatGPT
  const digest = await hub.runChainTemplate({ templateId: 'repo_digest' });
  assert.equal(digest.repo, 'owner/app');
  assert.equal(digest.tasks.length, 2);
  assert.equal(digest.tasks[0].status, 'completed');
  assert.equal(digest.tasks[1].status, 'completed');
  assert.match(llmCalls[0].input, /Live GitHub status for owner\/app/);
  assert.ok(notifications.some(n => /Agent-kæde færdig: GitHub Repo PR\/Issue-Briefing/.test(n.title)));

  // 2. code_review_handoff runs Gemini then leaves step 2 queued on Antigravity MCP Task Bus
  const handoff = await hub.runChainTemplate({
    templateId: 'code_review_handoff',
    goal: 'Design OAuth 2.1 token rotation',
  });
  assert.equal(handoff.tasks[0].status, 'completed');
  assert.equal(handoff.tasks[1].status, 'queued');
  assert.equal(handoff.tasks[1].assignedKind, 'antigravity');

  // 3. media_brief_flow runs ChatGPT then pauses step 2 on waiting_approval for Google Flow
  const media = await hub.runChainTemplate({
    templateId: 'media_brief_flow',
    goal: 'Minimalist Nordic smart-home dashboard hero visual',
    mediaKind: 'image',
  });
  assert.equal(media.tasks[0].status, 'completed');
  assert.equal(media.tasks[1].status, 'waiting_approval');
  assert.ok(notifications.some(n => /afventer godkendelse/i.test(n.title)));
});

test('v8.9.0 Scheduled multi-agent playbooks persist across reload and trigger automatically in tick()', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v89-sched-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const nowRef = { value: Date.parse('2026-12-08T06:55:00.000Z') };
  const notifications = [];
  const llmCalls = [];
  const hub = makeHub({ dir, nowRef, notifications, llmCalls });
  await hub.load();

  const pb = await hub.createScheduledPlaybook({
    name: 'Morgen Repo-Tjek',
    templateId: 'repo_digest',
    repo: 'owner/app',
    cadence: 'daily',
    time: '08:00',
  });
  assert.equal(pb.schedule.enabled, true);
  assert.equal(pb.schedule.nextRunAt, '2026-12-08T07:00:00.000Z');

  // Reload from disk and verify persistence
  const reloaded = makeHub({ dir, nowRef, notifications, llmCalls });
  await reloaded.load();
  assert.equal(reloaded.listScheduledPlaybooks().length, 1);

  // Not due yet at 07:55 CET (06:55 UTC)
  const early = await reloaded.tick();
  assert.equal(early.playbooksRan, 0);

  // Advance clock past 08:00 CET (07:00 UTC) -> tick runs playbook and schedules next day
  nowRef.value = Date.parse('2026-12-08T07:01:00.000Z');
  const due = await reloaded.tick();
  assert.equal(due.playbooksRan, 1);
  const updated = reloaded.listScheduledPlaybooks()[0];
  assert.equal(updated.runCount, 1);
  assert.equal(updated.schedule.nextRunAt, '2026-12-09T07:00:00.000Z');

  // Toggle pause & delete cleanly
  const paused = await reloaded.toggleScheduledPlaybook(pb.id, false);
  assert.equal(paused.schedule.enabled, false);
  await reloaded.deleteScheduledPlaybook(pb.id);
  assert.equal(reloaded.listScheduledPlaybooks().length, 0);
});

test('v8.9.0 handleAgentCommand supports mobile/Discord !agent triggers, blocks guild channels, and approves/cancels by ID prefix', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v89-cmd-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const nowRef = { value: Date.parse('2026-12-08T09:00:00.000Z') };
  const notifications = [];
  const llmCalls = [];
  const hub = makeHub({ dir, nowRef, notifications, llmCalls });
  await hub.load();

  // Non-matching message returns null
  assert.equal(await handleAgentCommand('Hej ASTINUS', { agentHub: hub }), null);

  // Guild channels are blocked for security
  const guildReply = await handleAgentCommand('!agent liste', { agentHub: hub, isGuild: true });
  assert.match(guildReply, /kun køres privat i DM/i);

  // !agent liste lists all 4 templates
  const listReply = await handleAgentCommand('!agent liste', { agentHub: hub });
  assert.match(listReply, /repo_digest/);
  assert.match(listReply, /deep_research_draft/);
  assert.match(listReply, /media_brief_flow/);

  // !agent repo_digest repo:owner/app triggers template with live repo context
  const runReply = await handleAgentCommand('!agent repo_digest repo:owner/app Tjek åbne PRs', { agentHub: hub });
  assert.match(runReply, /GitHub Repo PR\/Issue-Briefing/);
  assert.match(runReply, /owner\/app/);
  assert.match(runReply, /ChatGPT-handlingsplan/);

  // Create approval-gated Flow chain via !agent media_brief_flow and cancel by 8-char prefix
  const flowReply = await handleAgentCommand('!agent media_brief_flow Sommerbanner til husdisplay', { agentHub: hub });
  assert.match(flowReply, /!agent godkend ([a-f0-9]{8})/);
  const shortId = flowReply.match(/!agent godkend ([a-f0-9]{8})/)?.[1];
  assert.ok(shortId);

  const statusReply = await handleAgentCommand('!agent status', { agentHub: hub });
  assert.match(statusReply, new RegExp(shortId));

  // Short prefix < 4 chars rejected
  const shortErr = await handleAgentCommand('!agent afvis ab', { agentHub: hub });
  assert.match(shortErr, /mindst de første 4 tegn/i);

  // Cancel by 8-char prefix succeeds
  const cancelReply = await handleAgentCommand(`!agent afvis ${shortId}`, { agentHub: hub });
  assert.match(cancelReply, /Opgave annulleret/i);
});
