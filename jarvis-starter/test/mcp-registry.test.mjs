import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { McpRegistryService, classifyMcpToolRisk } from '../mcp-registry.mjs';

async function startMockMcpHttpServer(t) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const msg = JSON.parse(raw || '{}');
      calls.push({ method: msg.method, params: msg.params, auth: req.headers.authorization || '' });
      let result = {};
      if (msg.method === 'initialize') {
        result = { protocolVersion: '2024-11-05', serverInfo: { name: 'mock-ha-mcp', version: '1.0.0' } };
      } else if (msg.method === 'tools/list') {
        result = {
          tools: [
            { name: 'get_states', description: 'Read Home Assistant entity states' },
            { name: 'ha_call_service', description: 'Call a Home Assistant service' },
            { name: 'ha_unlock_door', description: 'Unlock front door lock' },
          ],
        };
      } else if (msg.method === 'tools/call') {
        result = { content: [{ type: 'text', text: JSON.stringify({ ok: true, tool: msg.params.name, args: msg.params.arguments }) }] };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/mcp`, calls };
}

test('classifyMcpToolRisk enforces read, write_confirm, and hard-blocked safety tiers', () => {
  assert.equal(classifyMcpToolRisk('get_states', 'Read states'), 'read');
  assert.equal(classifyMcpToolRisk('list_playlists', 'List Spotify playlists'), 'read');
  assert.equal(classifyMcpToolRisk('ha_call_service', 'Turn on living room lights'), 'write_confirm');
  assert.equal(classifyMcpToolRisk('ha_unlock_door', 'Unlock front door'), 'blocked');
  assert.equal(classifyMcpToolRisk('checkout_order', 'Complete order'), 'blocked');
  assert.equal(classifyMcpToolRisk('ha_unlock_door', '', { ha_unlock_door: 'read' }), 'blocked');
});

test('McpRegistryService discovers HTTP MCP tools, auto-runs reads, gates writes with at-most-once approval, and blocks unsafe tools', async t => {
  const mock = await startMockMcpHttpServer(t);
  const state = { mcpRegistry: {} };
  const registry = new McpRegistryService({
    state,
    save: async () => {},
    control: { isStopped: () => false },
    env: { HA_MCP_TOKEN: 'ha-test-token' },
  });
  t.after(() => registry.close());

  // Blocks SSRF metadata endpoints and external non-HTTPS URLs
  await assert.rejects(() => registry.addServer({ name: 'Bad Meta', transport: 'http', url: 'http://169.254.169.254/latest' }));
  await assert.rejects(() => registry.addServer({ name: 'Plain External', transport: 'http', url: 'http://example.com/mcp' }));

  const srv = await registry.addServer({ preset: 'ha-mcp', url: mock.url });
  assert.equal(srv.preset, 'ha-mcp');
  assert.equal(srv.authEnvVar, 'HA_MCP_TOKEN');
  assert.equal(registry.snapshot().servers[0].authConfigured, true);

  const discovered = await registry.discoverServer(srv.id);
  assert.equal(discovered.discoveredTools.length, 3);
  assert.equal(discovered.discoveredTools.find(x => x.name === 'get_states').risk, 'read');
  assert.equal(discovered.discoveredTools.find(x => x.name === 'ha_call_service').risk, 'write_confirm');
  assert.equal(discovered.discoveredTools.find(x => x.name === 'ha_unlock_door').risk, 'blocked');

  // Read tool runs directly and passes env Bearer token
  const readRes = await registry.callTool({ serverId: srv.id, toolName: 'get_states', arguments: { domain: 'light' } });
  assert.equal(readRes.executed, true);
  assert.equal(readRes.risk, 'read');
  assert.match(readRes.dataWarning, /DATA/);
  assert.ok(mock.calls.some(c => c.method === 'tools/call' && c.auth === 'Bearer ha-test-token'));

  // Blocked tool is refused without contacting server
  const callsBeforeBlocked = mock.calls.length;
  await assert.rejects(
    () => registry.callTool({ serverId: srv.id, toolName: 'ha_unlock_door', arguments: {} }),
    err => err.code === 'MCP_TOOL_BLOCKED' && err.noActionTaken === true,
  );
  assert.equal(mock.calls.length, callsBeforeBlocked);

  // Write tool creates pending approval and does NOT execute remotely yet
  const callsBeforeWrite = mock.calls.length;
  const proposed = await registry.callTool({
    serverId: srv.id,
    toolName: 'ha_call_service',
    arguments: { domain: 'light', service: 'turn_on', entity_id: 'light.stue' },
  });
  assert.equal(proposed.status, 'pending_approval');
  assert.equal(proposed.executed, false);
  assert.equal(mock.calls.length, callsBeforeWrite);

  // Explicit owner approval executes remotely AT MOST ONCE
  const approved = await registry.approveToolCall(proposed.approval.id);
  assert.equal(approved.ok, true);
  assert.equal(approved.approval.status, 'approved');
  assert.equal(mock.calls.length, callsBeforeWrite + 1);

  // Second approve attempt must fail with 409 without replaying the remote call
  await assert.rejects(
    () => registry.approveToolCall(proposed.approval.id),
    err => err.status === 409,
  );
  assert.equal(mock.calls.length, callsBeforeWrite + 1);

  // Declining a second write proposal causes zero remote calls
  const second = await registry.callTool({
    serverId: srv.id,
    toolName: 'ha_call_service',
    arguments: { domain: 'light', service: 'turn_off' },
  });
  const rejected = await registry.rejectToolCall(second.approval.id);
  assert.equal(rejected.approval.status, 'rejected');
  assert.equal(mock.calls.length, callsBeforeWrite + 1);
});

test('McpRegistryService supports bounded stdio MCP JSON-RPC servers and closes cleanly', async t => {
  const { writeFile, unlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const mockFile = join(tmpdir(), `astinus-mock-mcp-${process.pid}-${Date.now()}.cjs`);
  const mockScript = [
    'const rl = require("node:readline").createInterface({ input: process.stdin });',
    'rl.on("line", line => {',
    '  const m = JSON.parse(line);',
    '  if (m.id === undefined) return;',
    '  let result = {};',
    '  if (m.method === "initialize") result = { protocolVersion: "2024-11-05" };',
    '  else if (m.method === "tools/list") result = { tools: [{ name: "get_ping", description: "Ping" }] };',
    '  else if (m.method === "tools/call") result = { pong: true, args: m.params.arguments };',
    '  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");',
    '});',
  ].join('\n');
  await writeFile(mockFile, mockScript, 'utf8');
  t.after(() => unlink(mockFile).catch(() => {}));

  const state = { mcpRegistry: {} };
  const registry = new McpRegistryService({
    state,
    save: async () => {},
    control: { isStopped: () => false },
  });
  t.after(() => registry.close());

  const srv = await registry.addServer({
    name: 'Local Stdio Echo',
    transport: 'stdio',
    command: process.execPath,
    args: [mockFile],
  });
  const discovered = await registry.discoverServer(srv.id);
  assert.equal(discovered.discoveredTools[0].name, 'get_ping');
  assert.equal(discovered.discoveredTools[0].risk, 'read');

  const res = await registry.callTool({ serverId: srv.id, toolName: 'get_ping', arguments: { hi: 'da' } });
  assert.equal(res.executed, true);
  assert.equal(res.result.pong, true);
});
