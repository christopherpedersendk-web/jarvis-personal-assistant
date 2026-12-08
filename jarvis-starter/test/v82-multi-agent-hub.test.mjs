import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentHubService,
  buildMcpClientConfig,
  validateAgentEndpointUrl,
  verifyAgentHmac,
} from '../agent-hub.mjs';
import { EncryptedConfigVault } from '../secret-vault.mjs';

test('v8.2.0 EncryptedConfigVault stores Agent Hub peers encrypted (0600), authenticates asta_ tokens, rotates & revokes cleanly', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v82-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vaultPath = join(dir, 'encrypted-config.json');
  const vault = new EncryptedConfigVault({
    filePath: vaultPath,
    primaryKey: 'synthetic-v82-master-key-32-chars-minimum',
  });
  await vault.load();

  // Add Antigravity preset peer
  const ag = await vault.addAgentPeer({ preset: 'antigravity' });
  assert.match(ag.token, /^asta_[0-9a-f]{48}$/);
  assert.equal(ag.peer.kind, 'antigravity');
  assert.equal(ag.peer.direction, 'inbound_mcp');
  assert.equal(Object.hasOwn(ag.peer, 'token'), false);
  assert.ok(vault.secretValues().includes(ag.token));

  // Verify token is encrypted on disk
  const rawDisk = await readFile(vaultPath, 'utf8');
  assert.equal(rawDisk.includes(ag.token), false, 'agent token must be AES-256-GCM encrypted on disk');

  // Constant-time auth works & rejects bogus tokens
  assert.equal(vault.authenticateAgentPeer(ag.token)?.id, ag.peer.id);
  assert.equal(vault.authenticateAgentPeer('asta_wrongtoken000000000000000000'), null);

  // Rotate token immediately invalidates old token
  const rot = await vault.rotateAgentPeerToken(ag.peer.id);
  assert.notEqual(rot.token, ag.token);
  assert.equal(vault.authenticateAgentPeer(ag.token), null);
  assert.equal(vault.authenticateAgentPeer(rot.token)?.id, ag.peer.id);

  // Setup snippet never leaks plaintext token
  const setup = buildMcpClientConfig({ peer: rot.peer, baseUrl: 'https://astinus.tailnet.ts.net' });
  assert.match(setup.mcpUrl, /\/api\/agent-hub\/mcp$/);
  assert.equal(setup.mcpJson.includes(rot.token), false);

  // Revoke peer
  await vault.deleteAgentPeer(ag.peer.id);
  assert.equal(vault.authenticateAgentPeer(rot.token), null);
});

test('v8.2.0 Multi-Agent Collaboration Chain (Gemini -> ChatGPT -> Antigravity MCP Task Bus) + Scope Enforcement + Scheduled Tasks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v82-hub-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const vault = new EncryptedConfigVault({
    filePath: join(dir, 'encrypted-config.json'),
    primaryKey: 'synthetic-v82-master-key-32-chars-minimum',
  });
  await vault.load();
  const ag = await vault.addAgentPeer({ preset: 'antigravity' });
  await vault.addAgentPeer({ preset: 'gemini' });
  await vault.addAgentPeer({ preset: 'chatgpt' });
  const readOnlyPeer = await vault.addAgentPeer({
    name: 'Read-Only Observer',
    kind: 'custom',
    direction: 'inbound_mcp',
    scopes: ['read:context'],
  });

  const llmCalls = [];
  let stopped = false;
  let nowMs = Date.parse('2026-12-08T10:00:00Z');
  const mockLlmRouter = {
    status: () => ({ providers: { openai: { configured: true }, gemini: { configured: true } } }),
    responses: async ({ body }) => {
      llmCalls.push(body);
      if (String(body.model).startsWith('gemini:')) {
        return { provider: 'gemini', model: 'gemini-2.5-pro', output_text: 'Gemini research: 3 nøglefakta om solceller i DK.' };
      }
      return { provider: 'openai', model: 'gpt-4.1', output_text: 'ChatGPT handlingsplan baseret på Gemini research: Trin A, B, C.' };
    },
  };

  const hub = new AgentHubService({
    dataDir: dir,
    getPeers: () => vault.storedAgentPeersInternal(),
    llmRouter: mockLlmRouter,
    providerControl: {
      isStopped: () => stopped,
      assertAllowed: () => { if (stopped) throw new Error('Stopped'); },
    },
    getContextSummary: () => ({ openTasksCount: 2, openTasksTop: ['Tjek elaftale'] }),
    now: () => nowMs,
  });
  await hub.load();

  // 1. Run 3-step chain: Gemini (outbound) -> ChatGPT (outbound) -> Antigravity (inbound MCP Task Bus)
  const chain = await hub.runChain({
    goal: 'Byg solcelle-beregner til ASTINUS',
    steps: [
      { agent: 'gemini', instructions: 'Undersøg danske tariffer' },
      { agent: 'chatgpt', instructions: 'Lav teknisk specifikation' },
      { agent: 'antigravity', instructions: 'Implementér modul og tests' },
    ],
  });
  assert.equal(chain.ok, true);
  assert.equal(chain.tasks.length, 3);
  assert.equal(chain.tasks[0].status, 'completed');
  assert.match(chain.tasks[0].result, /Gemini research/);
  assert.equal(chain.tasks[1].status, 'completed');
  assert.match(chain.tasks[1].handoffContext, /Gemini research/);
  assert.equal(chain.tasks[2].status, 'queued');
  assert.match(chain.tasks[2].handoffContext, /ChatGPT handlingsplan/);
  assert.equal(llmCalls.length, 2);

  // 2. Antigravity connects via Inbound MCP JSON-RPC 2.0
  const agPeer = vault.authenticateAgentPeer(ag.token);
  const initRes = await hub.handleMcpJsonRpc(agPeer, { jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(initRes.result.serverInfo.name, 'astinus-agent-hub');

  const toolsRes = await hub.handleMcpJsonRpc(agPeer, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const toolNames = toolsRes.result.tools.map(x => x.name);
  assert.ok(toolNames.includes('astinus_claim_task'));
  assert.ok(toolNames.includes('astinus_submit_result'));
  assert.ok(toolNames.includes('astinus_delegate_task'));

  // Scope enforcement: read-only peer cannot call astinus_claim_task
  const roPeer = vault.authenticateAgentPeer(readOnlyPeer.token);
  const denied = await hub.handleMcpJsonRpc(roPeer, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'astinus_claim_task', arguments: { taskId: chain.tasks[2].id } },
  });
  assert.equal(denied.error.code, -32003);

  // Antigravity claims, posts progress, and submits result
  const claimRes = await hub.handleMcpJsonRpc(agPeer, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'astinus_claim_task', arguments: { taskId: chain.tasks[2].id } },
  });
  assert.equal(claimRes.result.structuredContent.task.status, 'claimed');

  const submitRes = await hub.handleMcpJsonRpc(agPeer, {
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'astinus_submit_result', arguments: { taskId: chain.tasks[2].id, result: 'PR klar med 10/10 grønne tests.' } },
  });
  assert.equal(submitRes.result.structuredContent.task.status, 'completed');

  // External agent delegating Google Flow video MUST require owner approval (waiting_approval)
  const flowDel = await hub.handleMcpJsonRpc(agPeer, {
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: {
      name: 'astinus_delegate_task',
      arguments: { targetAgent: 'flow', title: 'Intro video', instructions: 'Sunrise over Copenhagen', mediaMode: 'video' },
    },
  });
  assert.equal(flowDel.result.structuredContent.task.status, 'waiting_approval');

  // 3. Scheduled ChatGPT recurring task triggers on tick() and respects kill-switch
  await hub.createTask({
    title: 'Daglig AI-overvågning',
    instructions: 'Opsummér dagens nyheder',
    assignedKind: 'chatgpt',
    schedule: { cadence: 'daily', time: '10:05', nextRunAt: new Date(nowMs + 5 * 60_000).toISOString() },
    autoRun: false,
  });
  nowMs += 6 * 60_000;
  stopped = true;
  assert.equal((await hub.tick()).ran, 0, 'kill switch must block scheduled agent runs');
  stopped = false;
  assert.equal((await hub.tick()).ran, 1);
});

test('v8.2.0 Bidirectional Signed A2A Webhook (SSRF + HMAC-SHA256) and Google Flow Studio (Veo video polling + Imagen 0600 PNG)', async t => {
  // SSRF validation
  assert.throws(() => validateAgentEndpointUrl('http://169.254.169.254/latest'), /link-local|metadata/i);
  assert.throws(() => validateAgentEndpointUrl('http://public-agent.example.com/a2a'), /https:\/\//i);
  assert.throws(() => validateAgentEndpointUrl('https://user:pass@agent.example.com/a2a'), /brugernavn\/kodeord/i);

  // Local A2A receiver server verifying HMAC-SHA256 signature and returning 202 Accepted
  const receivedA2a = [];
  const a2aServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      receivedA2a.push({
        raw,
        sig: req.headers['x-astinus-signature'] || '',
        auth: req.headers.authorization || '',
      });
      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'accepted' }));
    });
  });
  await new Promise(resolve => a2aServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => a2aServer.close(resolve)));
  const a2aPort = a2aServer.address().port;

  const dir = await mkdtemp(join(tmpdir(), 'astinus-v82-flow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = new EncryptedConfigVault({
    filePath: join(dir, 'encrypted-config.json'),
    primaryKey: 'synthetic-v82-master-key-32-chars-minimum',
  });
  await vault.load();

  const a2aPeerCreated = await vault.addAgentPeer({
    name: 'My A2A Worker',
    kind: 'a2a',
    direction: 'outbound_a2a',
    endpointUrl: `http://127.0.0.1:${a2aPort}/a2a`,
    outboundSecret: 'hmac-shared-secret-820',
  });

  // Mock fetch that delegates localhost to real fetch and mocks Google Gemini Veo/Imagen endpoints
  const mockFetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1:')) return globalThis.fetch(url, opts);
    if (u.includes('imagen-3.0-generate-002:predict')) {
      const tinyPng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
      return new Response(JSON.stringify({ predictions: [{ bytesBase64Encoded: tinyPng }] }), { status: 200 });
    }
    if (u.includes('veo-2.0-generate-001:predictLongRunning')) {
      return new Response(JSON.stringify({ name: 'models/veo-2.0-generate-001/operations/op-12345' }), { status: 200 });
    }
    if (u.includes('operations/op-12345')) {
      return new Response(JSON.stringify({
        done: true,
        response: { generateVideoResponse: { generatedSamples: [{ video: { uri: 'https://generativelanguage.googleapis.com/v1beta/files/vid1' } }] } },
      }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };

  const hub = new AgentHubService({
    dataDir: dir,
    getPeers: () => vault.storedAgentPeersInternal(),
    getGeminiApiKey: () => 'AIzaSyntheticGeminiKeyForFlowTests820',
    fetchImpl: mockFetch,
  });
  await hub.load();

  // 1. Outbound A2A dispatch + HMAC verification + async callback completion
  const a2aTask = await hub.createTask({
    title: 'Ekstern A2A job',
    instructions: 'Kør ekstern analyse',
    assignedPeerId: a2aPeerCreated.peer.id,
  });
  assert.equal(a2aTask.status, 'claimed');
  assert.equal(receivedA2a.length, 1);
  assert.equal(verifyAgentHmac(receivedA2a[0].raw, receivedA2a[0].sig, 'hmac-shared-secret-820'), true);

  const peerAuth = vault.authenticateAgentPeer(a2aPeerCreated.token);
  const cbRes = await hub.handleCallback(peerAuth, a2aTask.id, { status: 'completed', result: 'A2A analyse færdig!' });
  assert.equal(cbRes.task.status, 'completed');
  assert.equal(cbRes.task.result, 'A2A analyse færdig!');

  // 2. Google Flow Imagen image generation saves 0600 PNG artifact
  const imgTask = await hub.createTask({
    title: 'Flow Billede',
    instructions: 'Nordisk køkken i morgensol',
    assignedKind: 'flow',
    mediaRequest: { mode: 'image', prompt: 'Nordisk køkken i morgensol', aspectRatio: '16:9' },
  });
  assert.equal(imgTask.status, 'completed');
  assert.equal(imgTask.artifacts.length, 1);
  const imgStat = await stat(join(dir, 'agent-media', imgTask.artifacts[0].filename));
  assert.equal(imgStat.mode & 0o777, 0o600);

  // 3. Google Flow Veo video starts long-running operation and completes on pollFlowMedia()
  const vidTask = await hub.createTask({
    title: 'Flow Video',
    instructions: 'Drone-skud over Københavns havn',
    assignedKind: 'flow',
    requireApproval: true,
    mediaRequest: { mode: 'video', prompt: 'Drone-skud over Københavns havn', aspectRatio: '16:9' },
  });
  assert.equal(vidTask.status, 'waiting_approval');
  const approvedVid = await hub.approveTask(vidTask.id);
  assert.equal(approvedVid.status, 'running');
  assert.equal(approvedVid.mediaRequest.operationName, 'models/veo-2.0-generate-001/operations/op-12345');

  const polled = await hub.pollFlowMedia(vidTask.id);
  assert.equal(polled.done, true);
  assert.equal(polled.task.status, 'completed');
  assert.match(polled.task.result, /files\/vid1/);
});
