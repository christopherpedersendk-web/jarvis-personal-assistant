import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createLanAgentServer, validateLocalServiceUrl } from '../../jarvis-lan-agent/server.mjs';
import { createLanAgentClient } from '../lan-agent-client.mjs';
import { runDoctor } from '../scripts/doctor.mjs';

const execFileAsync = promisify(execFile);
const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const fakeControl = {
  controlled: fn => fn(new AbortController().signal),
};

test('v8.12.0 validateLocalServiceUrl allows loopback/LAN/Tailscale and blocks public or credentialed URLs', () => {
  assert.equal(validateLocalServiceUrl(''), '');
  assert.equal(validateLocalServiceUrl('http://127.0.0.1:8123/'), 'http://127.0.0.1:8123');
  assert.equal(validateLocalServiceUrl('http://192.168.1.50:8088/api/stats/summary'), 'http://192.168.1.50:8088/api/stats/summary');
  assert.equal(validateLocalServiceUrl('http://100.80.12.34:8123'), 'http://100.80.12.34:8123');
  assert.equal(validateLocalServiceUrl('https://astinus-local.tail8bb164.ts.net'), 'https://astinus-local.tail8bb164.ts.net');

  assert.throws(() => validateLocalServiceUrl('https://evil.example.com/api'), /lokalhost, privat LAN eller Tailscale/);
  assert.throws(() => validateLocalServiceUrl('http://user:pass@127.0.0.1:8123'), /uden brugernavn eller kodeord/);
  assert.throws(() => validateLocalServiceUrl('file:///etc/passwd'), /http\/https/);
});

test('v8.12.0 LAN agent live /config, 0600 persistence, Pi-hole v6 password->SID exchange, /config/test, and HA switch/light controls', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v812-home-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const readToken = 'r'.repeat(48);
  const writeToken = 'w'.repeat(48);

  // Mock Home Assistant server
  const haCalls = [];
  const mockHa = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    haCalls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });

    if (req.headers.authorization !== 'Bearer ha-secret-token-123') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    if (req.method === 'GET' && req.url === '/api/states') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([
        { entity_id: 'light.stue', state: 'on', attributes: { friendly_name: 'Stue loft' } },
        { entity_id: 'switch.kaffemaskine', state: 'off', attributes: { friendly_name: 'Kaffemaskine' } },
        { entity_id: 'sensor.temperatur', state: '21.4', attributes: { friendly_name: 'Stue temp', unit_of_measurement: '°C' } },
      ]));
    }
    if (req.method === 'POST' && req.url?.startsWith('/api/services/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ ok: true }]));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => mockHa.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockHa.close(resolve)));
  const haPort = mockHa.address().port;

  // Mock Pi-hole v6 server requiring password -> SID exchange via POST /api/auth
  const piholeCalls = [];
  const mockPihole = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    piholeCalls.push({ method: req.method, url: req.url, sid: req.headers['x-ftl-sid'], body });

    if (req.method === 'POST' && req.url === '/api/auth') {
      if (body?.password === 'pihole-v6-admin-pass') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ session: { valid: true, sid: 'sid-v6-exchanged-ok' } }));
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ session: { valid: false } }));
    }
    if (req.headers['x-ftl-sid'] !== 'sid-v6-exchanged-ok') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'missing sid' }));
    }
    if (req.method === 'GET' && req.url === '/api/stats/summary') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        queries: { total: 4200, blocked: 840, percent_blocked: 20.0 },
        clients: { active: 14 },
      }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => mockPihole.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockPihole.close(resolve)));
  const piholePort = mockPihole.address().port;

  // Start LAN agent completely unconfigured (simulating fresh install before Web UI / installer push)
  const lanServer = createLanAgentServer({
    readToken,
    writeToken,
    dataDir: dir,
    readNeighbors: async () => [],
  });
  await new Promise(resolve => lanServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => lanServer.close(resolve)));
  const lanPort = lanServer.address().port;

  const client = createLanAgentClient({
    env: {
      JARVIS_LAN_AGENT_URL: `http://127.0.0.1:${lanPort}`,
      JARVIS_LAN_READ_TOKEN: readToken,
      JARVIS_LAN_WRITE_TOKEN: writeToken,
    },
    control: fakeControl,
  });

  // 1. Initially unconfigured
  const cfgBefore = await client.getConfig();
  assert.equal(cfgBefore.config.homeAssistantConfigured, false);
  assert.equal(cfgBefore.config.piholeConfigured, false);

  // 2. Rejects public URL
  await assert.rejects(
    () => client.updateConfig({ homeAssistantUrl: 'https://public.example.com' }),
    /lokalhost, privat LAN eller Tailscale/,
  );

  // 3. Configure Home Assistant + Pi-hole v6 live via Web UI API
  const saved = await client.updateConfig({
    homeAssistantUrl: `http://127.0.0.1:${haPort}`,
    homeAssistantToken: 'ha-secret-token-123',
    piholeApiUrl: `http://127.0.0.1:${piholePort}/api/stats/summary`,
    piholeApiToken: 'pihole-v6-admin-pass',
    allowHomeWrites: true,
    allowPiholeWrites: true,
    allowedEntityIds: ['light.stue', 'switch.kaffemaskine', 'sensor.temperatur'],
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.config.homeAssistantConfigured, true);
  assert.equal(saved.config.hasHomeAssistantToken, true);
  assert.equal(saved.config.piholeConfigured, true);
  assert.equal(saved.config.hasPiholeToken, true);
  assert.equal('homeAssistantToken' in saved.config, false);
  assert.equal('piholeApiToken' in saved.config, false);

  // Verify 0600 persistence
  const cfgPath = join(dir, 'lan-agent-config.json');
  assert.equal((await stat(cfgPath)).mode & 0o777, 0o600);

  // 4. Updating config with blank tokens preserves existing secrets
  const updated = await client.updateConfig({
    homeAssistantUrl: `http://127.0.0.1:${haPort}`,
    homeAssistantToken: '',
    piholeApiUrl: `http://127.0.0.1:${piholePort}/api/stats/summary`,
    piholeApiToken: '',
    allowHomeWrites: true,
  });
  assert.equal(updated.config.hasHomeAssistantToken, true);
  assert.equal(updated.config.hasPiholeToken, true);

  // 5. Active test probes both HA and Pi-hole v6 (including automatic 401 -> /api/auth SID exchange)
  const tested = await client.testIntegrations();
  assert.equal(tested.ok, true);
  assert.equal(tested.result.homeAssistant.ok, true);
  assert.equal(tested.result.homeAssistant.entityCount, 3);
  assert.equal(tested.result.pihole.ok, true);
  assert.equal(tested.result.pihole.summary.queries, 4200);
  assert.equal(tested.result.pihole.summary.blocked, 840);
  assert.ok(piholeCalls.some(c => c.method === 'POST' && c.url === '/api/auth'));

  // 6. Live Home Assistant state includes domain + 1-click switch/light controls work
  const homeState = await client.homeState();
  assert.equal(homeState.configured, true);
  assert.equal(homeState.entities.length, 3);
  assert.equal(homeState.entities[1].domain, 'switch');

  const swAction = await client.homeAction({ domain: 'switch', service: 'turn_on', entityId: 'switch.kaffemaskine' });
  assert.equal(swAction.ok, true);
  assert.ok(haCalls.some(c => c.method === 'POST' && c.url === '/api/services/switch/turn_on' && c.body?.entity_id === 'switch.kaffemaskine'));

  const lightAction = await client.homeAction({ domain: 'light', service: 'turn_off', entityId: 'light.stue' });
  assert.equal(lightAction.ok, true);

  // Disallowed entity outside allowlist is rejected
  await assert.rejects(
    () => client.homeAction({ domain: 'switch', service: 'turn_on', entityId: 'switch.ukendt' }),
    /allowlist/,
  );

  // 7. Deployment Doctor reflects live HA + Pi-hole status
  const envFile = join(dir, '.env');
  await writeFile(envFile, 'JARVIS_HOST=127.0.0.1\n', { mode: 0o600 });
  const report = await runDoctor({
    env: {
      JARVIS_HOST: '127.0.0.1',
      JARVIS_PORT: '8787',
      JARVIS_ACCESS_TOKEN: 'v812-master-token-strong-32-chars-ok',
      ASTINUS_SECRETS_KEY: 'v812-secrets-key-strong-32-chars-ok',
      ASTINUS_BACKUP_KEY: 'v812-backup-key-strong-32-chars-ok',
      JARVIS_LAN_AGENT_URL: `http://127.0.0.1:${lanPort}`,
      JARVIS_LAN_READ_TOKEN: readToken,
      JARVIS_LAN_WRITE_TOKEN: writeToken,
    },
    dataDir: dir,
    envFilePath: envFile,
    probeLiveHealth: false,
    probeV8Stack: true,
  });
  const lanCheck = report.checks.find(c => c.id === 'lan_agent');
  assert.equal(lanCheck.level, 'green');
  assert.match(lanCheck.detail, /HA aktiv/);
  assert.match(lanCheck.detail, /Pi-hole aktiv/);

  // 8. Persisted config reloads cleanly in a new server instance
  const savedJson = JSON.parse(await readFile(cfgPath, 'utf8'));
  const reloadedServer = createLanAgentServer({
    readToken,
    writeToken,
    initialConfig: savedJson,
    readNeighbors: async () => [],
  });
  await new Promise(resolve => reloadedServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => reloadedServer.close(resolve)));
  const reloadedClient = createLanAgentClient({
    env: {
      JARVIS_LAN_AGENT_URL: `http://127.0.0.1:${reloadedServer.address().port}`,
      JARVIS_LAN_READ_TOKEN: readToken,
      JARVIS_LAN_WRITE_TOKEN: writeToken,
    },
    control: fakeControl,
  });
  const reloadedCfg = await reloadedClient.getConfig();
  assert.equal(reloadedCfg.config.homeAssistantConfigured, true);
  assert.equal(reloadedCfg.config.piholeConfigured, true);
});

test('v8.12.0 home stack Docker Compose, installer script, and Web UI controls meet hardening and wiring contracts', async () => {
  const compose = await readFile(join(appRoot, 'deploy/compose.home-stack.yaml'), 'utf8');
  assert.match(compose, /ghcr\.io\/home-assistant\/home-assistant:stable/);
  assert.match(compose, /mem_limit:\s*1536m/);
  assert.match(compose, /pihole\/pihole:latest/);
  assert.match(compose, /mem_limit:\s*512m/);
  assert.match(compose, /FTLCONF_webserver_port:\s*"8088"/);
  assert.match(compose, /\/opt\/astinus\/shared\/home-stack\.env/);

  const installerPath = join(appRoot, 'deploy/install-home-stack.sh');
  const installer = await readFile(installerPath, 'utf8');
  assert.match(installer, /chmod 600 "\$\{HOME_ENV\}"/);
  assert.match(installer, /DNSStubListener=no/);
  assert.match(installer, /127\.0\.0\.1:8790\/config/);
  assert.match(installer, /ufw allow from/);
  await execFileAsync('bash', ['-n', installerPath]);

  const html = await readFile(join(appRoot, 'public/index.html'), 'utf8');
  assert.match(html, /id="home-lan-config-form"/);
  assert.match(html, /id="home-ha-entities-list"/);
  assert.match(html, /id="home-lan-cfg-save"/);
  assert.match(html, /id="home-lan-cfg-test"/);

  const viewHome = await readFile(join(appRoot, 'public/view-home.js'), 'utf8');
  assert.match(viewHome, /\/api\/home-network\/config/);
  assert.match(viewHome, /\/api\/home-network\/config\/test/);
  assert.match(viewHome, /\/api\/home-network\/action/);
});
