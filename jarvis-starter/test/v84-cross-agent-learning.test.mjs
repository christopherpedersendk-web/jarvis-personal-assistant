import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationArchive } from '../conversation-archive.mjs';
import { PersonalClaims } from '../personal-claims.mjs';
import { PersonalKnowledge } from '../personal-knowledge.mjs';
import { PlaybookDraftsService } from '../playbook-drafts.mjs';
import { PulseEngine } from '../pulse-engine.mjs';
import { AgentHubService } from '../agent-hub.mjs';
import {
  AgentLearningBridge,
  extractCrossAgentLearnings,
  parseExternalSessionImport,
} from '../agent-learning.mjs';

test('v8.4.0 parseExternalSessionImport parses ChatGPT conversations.json, Gemini JSON, and pasted transcripts safely', () => {
  const chatgptJson = JSON.stringify([
    {
      title: 'Home Lab Architecture',
      create_time: 1765200000,
      mapping: {
        n1: {
          message: {
            author: { role: 'user' },
            create_time: 1765200010,
            content: { parts: ['We decided to run ASTINUS on a Raspberry Pi 5 with NVMe.'] },
          },
        },
        n2: {
          message: {
            author: { role: 'assistant' },
            create_time: 1765200020,
            content: { parts: ['Great choice for low power and fast SQLite FTS5.'] },
          },
        },
      },
    },
  ]);

  const parsedChatGpt = parseExternalSessionImport({ content: chatgptJson });
  assert.equal(parsedChatGpt.source, 'chatgpt');
  assert.equal(parsedChatGpt.format, 'chatgpt_json');
  assert.equal(parsedChatGpt.turns.length, 2);
  assert.equal(parsedChatGpt.turns[0].role, 'user');
  assert.match(parsedChatGpt.turns[0].text, /Home Lab Architecture/);

  const geminiJson = JSON.stringify([
    {
      prompt: 'I prefer dark mode and compact cards in all dashboards. Remember to configure WebDAV NAS backups.',
      response: 'Noted — compact cards and nightly WebDAV sync.',
      time: '2026-12-08T09:00:00Z',
    },
  ]);
  const parsedGemini = parseExternalSessionImport({ content: geminiJson });
  assert.equal(parsedGemini.source, 'gemini');
  assert.equal(parsedGemini.turns.length, 2);

  const transcript = 'User: Vi besluttede at bruge AES-256-GCM til alle nøgler.\nAntigravity: Implementeret i secret-vault.mjs.';
  const parsedTranscript = parseExternalSessionImport({ content: transcript });
  assert.equal(parsedTranscript.source, 'antigravity');
  assert.equal(parsedTranscript.turns.length, 2);

  const extracted = extractCrossAgentLearnings(
    'I prefer zero runtime dependencies. We decided to use Tailscale for remote access. Remember to test passkey login.',
  );
  assert.ok(extracted.claims.some(c => /zero runtime dependencies/i.test(c.value)));
  assert.ok(extracted.claims.some(c => /Tailscale/i.test(c.value)));
  assert.ok(extracted.commitments.some(c => /test passkey login/i.test(c)));
});

test('v8.4.0 AgentLearningBridge & AgentHub MCP: staged memory proposals, approved-only search, playbook drafts, and task auto-archiving', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-learn-'));
  try {
    const state = { personalClaims: [], memories: [], playbookDrafts: [], pulse: { items: [] } };
    const archive = new ConversationArchive({ dbPath: ':memory:' });
    const claims = new PersonalClaims({ state });
    const knowledge = new PersonalKnowledge({ state });
    const playbookDrafts = new PlaybookDraftsService({ state });
    const pulseEngine = new PulseEngine({ state, save: async () => {} });

    const secretToken = 'sk-super-secret-value-never-leak-123456';
    const learningBridge = new AgentLearningBridge({
      archive,
      claims,
      knowledge,
      playbookDrafts,
      pulseEngine,
      knownSecrets: () => [secretToken],
    });

    const peers = [
      {
        id: 'peer-ag',
        name: 'Antigravity',
        kind: 'antigravity',
        direction: 'inbound_mcp',
        scopes: ['read:context', 'tasks:claim', 'tasks:submit', 'memory:read', 'memory:propose'],
        enabled: true,
      },
      {
        id: 'peer-ro',
        name: 'ReadOnlyPeer',
        kind: 'custom',
        direction: 'inbound_mcp',
        scopes: ['memory:read'],
        enabled: true,
      },
    ];

    const hub = new AgentHubService({
      dataDir: dir,
      getPeers: () => peers,
      learningBridge,
      knownSecrets: () => [secretToken],
    });
    await hub.load();

    // 1. Peer without memory:propose is denied (-32003)
    const denied = await hub.handleMcpJsonRpc(peers[1], {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'astinus_propose_memory', arguments: { value: 'Always use TypeScript' } },
    });
    assert.equal(denied.error.code, -32003);

    // 2. Antigravity proposes a memory via MCP -> lands as status='proposed' (NEVER auto-confirmed!)
    const proposedRpc = await hub.handleMcpJsonRpc(peers[0], {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'astinus_propose_memory',
        arguments: {
          subject: 'architecture:astinus_deploy',
          value: 'ASTINUS kører på Raspberry Pi 5 med NVMe og Tailscale.',
          category: 'fact',
        },
      },
    });
    const proposedClaim = proposedRpc.result.structuredContent.claim;
    assert.equal(proposedClaim.status, 'proposed');
    assert.equal(proposedRpc.result.structuredContent.requiresOwnerConfirmation, true);

    // 3. Before owner confirmation, astinus_search_memory (archive off) MUST NOT return unconfirmed proposals!
    const beforeConfirm = await hub.handleMcpJsonRpc(peers[0], {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'astinus_search_memory', arguments: { query: 'Raspberry Pi NVMe', includeArchive: false } },
    });
    assert.equal(beforeConfirm.result.structuredContent.memories.length, 0);

    // 4. Owner confirms the claim -> now Antigravity, ChatGPT & Gemini immediately retrieve it via astinus_search_memory!
    await claims.decision(proposedClaim.id, proposedClaim.revision, 'confirm');
    const afterConfirm = await hub.handleMcpJsonRpc(peers[0], {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'astinus_search_memory', arguments: { query: 'Raspberry Pi NVMe', includeArchive: false } },
    });
    assert.equal(afterConfirm.result.structuredContent.memories.length, 1);
    assert.match(afterConfirm.result.structuredContent.memories[0].text, /Raspberry Pi 5/);

    // 5. External agent proposes playbook draft -> stays draft until owner approval
    const pbRpc = await hub.handleMcpJsonRpc(peers[0], {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'astinus_propose_playbook',
        arguments: {
          name: 'Release Checklist',
          description: 'Standard trin før ASTINUS release',
          triggers: ['release', 'deploy'],
          steps: ['Kør npm test', 'Tjek 10/10 CI checks', 'Opret GitHub Release'],
        },
      },
    });
    assert.equal(pbRpc.result.structuredContent.playbook.status, 'draft');

    // 6. Import external ChatGPT export with secret redaction + deduplication
    const chatGptPayload = JSON.stringify([
      {
        title: 'Stack Choices',
        create_time: 1765201000,
        mapping: {
          m1: {
            message: {
              author: { role: 'user' },
              create_time: 1765201001,
              content: { parts: [`We decided to use SQLite FTS5 for search. Never leak ${secretToken}.`] },
            },
          },
          m2: {
            message: {
              author: { role: 'assistant' },
              create_time: 1765201002,
              content: { parts: ['SQLite FTS5 is built into Node 22 with zero dependencies.'] },
            },
          },
        },
      },
    ]);
    const imp1 = await learningBridge.importExternalSession({ content: chatGptPayload });
    assert.equal(imp1.ok, true);
    assert.equal(imp1.source, 'chatgpt');
    assert.equal(imp1.archivedTurns, 2);
    assert.ok(imp1.proposedClaimsCount >= 1);
    assert.equal(imp1.claims.every(c => c.status === 'proposed'), true);

    // Re-importing the exact same export deduplicates cleanly
    const imp2 = await learningBridge.importExternalSession({ content: chatGptPayload });
    assert.equal(imp2.archivedTurns, 0);
    assert.equal(imp2.skippedTurns, 2);

    // Archive search finds imported ChatGPT turns without leaking secretToken
    const searchHits = archive.search('SQLite FTS5', { scope: 'owner' });
    assert.ok(searchHits.matches.length >= 1);
    assert.equal(JSON.stringify(searchHits).includes(secretToken), false);

    // 7. Completing an Agent Hub task auto-archives it, and distillTask extracts candidate memories on demand
    const t = await hub.createTask({
      title: 'Evaluer backup strategi',
      instructions: 'Jeg foretrækker krypterede daglige backups til lokal NAS.',
      assignedPeerId: 'peer-ag',
      autoRun: false,
    });
    await hub.handleCallback(peers[0], t.id, { status: 'completed', result: 'WebDAV NAS backup verificeret.' });
    const archivedTaskHits = archive.search('WebDAV NAS backup', { scope: 'owner' });
    assert.ok(archivedTaskHits.matches.length >= 1);

    const distilled = await hub.distillTask(t.id);
    assert.equal(distilled.ok, true);
    assert.ok(distilled.proposedClaimsCount >= 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('v8.4.1 Complete Learning Loop: review queue, Profile Briefing export, opt-in LLM distillation (with secret guard), and auto-injection into outbound Gemini/ChatGPT calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-learn-v841-'));
  try {
    const state = { personalClaims: [], memories: [], playbookDrafts: [], pulse: { items: [] } };
    const archive = new ConversationArchive({ dbPath: ':memory:' });
    const claims = new PersonalClaims({ state });
    const knowledge = new PersonalKnowledge({ state });
    const playbookDrafts = new PlaybookDraftsService({ state });
    const pulseEngine = new PulseEngine({ state, save: async () => {} });
    const secretVal = 'sk-never-leak-into-profile-1234567890';

    const outboundPrompts = [];
    const mockLlmRouter = {
      status: () => ({ providers: { openai: true, gemini: true } }),
      responses: async ({ body }) => {
        outboundPrompts.push(body.input);
        if (String(body.instructions || '').includes('Returnér KUN gyldigt JSON')) {
          return {
            provider: 'openai',
            model: body.model,
            output_text: JSON.stringify({
              claims: [
                { subject: 'family:soccer', value: 'Børnene spiller fodbold hver tirsdag kl. 17.', category: 'fact' },
                { subject: 'bad:secret', value: `API key is ${secretVal}`, category: 'fact' },
              ],
              commitments: ['Køb nye fodboldstøvler inden tirsdag'],
            }),
          };
        }
        return { provider: 'gemini', model: body.model, output_text: 'Plan lavet ud fra godkendt hukommelse.' };
      },
    };

    const mockGithubHub = {
      publicStatus: () => ({ enabled: true, hasToken: true, ready: true, allowedRepos: ['acme/astinus-home'] }),
    };

    const learningBridge = new AgentLearningBridge({
      archive,
      claims,
      knowledge,
      playbookDrafts,
      pulseEngine,
      llmRouter: mockLlmRouter,
      githubHub: mockGithubHub,
      knownSecrets: () => [secretVal],
    });

    // 1. Opt-in AI distillation extracts implicit facts that regex alone wouldn't match, drops secrets, and stages as proposed
    const imp = await learningBridge.importExternalSession({
      source: 'gemini',
      content: 'User: Min datter har fodboldtræning hver tirsdag eftermiddag kl. 17 og vi mangler nye støvler.',
      useLlm: true,
    });
    assert.equal(imp.llmUsed, true);
    assert.ok(imp.claims.some(c => c.subject === 'family:soccer' && c.status === 'proposed'));
    assert.equal(imp.claims.some(c => c.subject === 'bad:secret'), false, 'secret-bearing LLM claims must be dropped');
    assert.ok(imp.items.some(i => /fodboldstøvler/i.test(i.title)));

    // 2. Review queue shows proposed claim; Profile Briefing MUST NOT include unconfirmed proposals
    const qBefore = learningBridge.listReviewQueue();
    assert.equal(qBefore.proposed.length, 1);
    assert.equal(qBefore.confirmed.length, 0);
    const profBefore = learningBridge.buildProfileBriefing();
    assert.equal(profBefore.briefing.includes('fodbold'), false);
    assert.match(profBefore.briefing, /acme\/astinus-home/);

    // 3. Confirm claim -> appears in confirmed queue + Profile Briefing + auto-injected into outbound Gemini/ChatGPT runs!
    const targetClaim = qBefore.proposed[0];
    await claims.decision(targetClaim.id, targetClaim.revision, 'confirm');

    const qAfter = learningBridge.listReviewQueue();
    assert.equal(qAfter.proposed.length, 0);
    assert.equal(qAfter.confirmed.length, 1);

    const profAfter = learningBridge.buildProfileBriefing();
    assert.match(profAfter.briefing, /fodbold hver tirsdag/);
    assert.equal(profAfter.briefing.includes(secretVal), false);

    // 4. Outbound Gemini task automatically injects relevant confirmed ASTINUS memory into prompt context
    const hub = new AgentHubService({
      dataDir: dir,
      getPeers: () => [{ id: 'p-gem', name: 'Gemini', kind: 'gemini', direction: 'outbound_llm', model: 'gemini:gemini-2.5-pro', enabled: true }],
      llmRouter: mockLlmRouter,
      learningBridge,
      knownSecrets: () => [secretVal],
    });
    await hub.load();
    await hub.createTask({
      title: 'Tirsdagsplan for fodbold',
      instructions: 'Lav en hurtig plan for tirsdag eftermiddag med fodbold.',
      assignedPeerId: 'p-gem',
      autoRun: true,
    });
    const outboundCall = outboundPrompts[outboundPrompts.length - 1];
    assert.match(outboundCall, /Godkendt ASTINUS-hukommelse/);
    assert.match(outboundCall, /fodbold hver tirsdag/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
