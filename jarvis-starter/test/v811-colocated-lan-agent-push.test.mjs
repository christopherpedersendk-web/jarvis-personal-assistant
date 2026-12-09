import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createLanAgentServer } from '../../jarvis-lan-agent/server.mjs';
import { createLanAgentClient } from '../lan-agent-client.mjs';
import { provisionLocalServer } from '../scripts/provision-local-server.mjs';
import { runDoctor } from '../scripts/doctor.mjs';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const fakeControl = {
  controlled: fn => fn(new AbortController().signal),
};

test('v8.11.0 Co-located LAN Agent supports persisted device labeling, ASTINUS push queue, Pi-hole blocklist, and hot-reloadable client', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v811-lan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const readToken = 'r'.repeat(48);
  const writeToken = 'w'.repeat(48);

  const piholeHits = [];
  const mockPihole = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    piholeHits.push({ method: req.method, url: req.url, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise(resolve => mockPihole.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockPihole.close(resolve)));
  const piholePort = mockPihole.address().port;

  const lanServer = createLanAgentServer({
    readToken,
    writeToken,
    allowPiholeWrites: true,
    piholeApiUrl: `http://127.0.0.1:${piholePort}/api/stats/summary`,
    piholeApiToken: 'pihole-sid-test',
    dataDir: dir,
    readNeighbors: async () => [
      { ip: '192.168.1.42', mac: 'aa:bb:cc:dd:ee:01', state: 'REACHABLE' },
    ],
  });
  await new Promise(resolve => lanServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => lanServer.close(resolve)));
  const lanPort = lanServer.address().port;

  // Hot-reloadable client: starts unconfigured, then picks up env live
  const dynamicEnv = {};
  const client = createLanAgentClient({ env: dynamicEnv, control: fakeControl });
  assert.equal(client.status().configured, false);

  dynamicEnv.JARVIS_LAN_AGENT_URL = `http://127.0.0.1:${lanPort}`;
  dynamicEnv.JARVIS_LAN_READ_TOKEN = readToken;
  assert.equal(client.status().configured, true);
  assert.equal(client.status().writeConfigured, false);

  // Without writeToken, pushing fails closed
  await assert.rejects(() => client.pushItem({ title: 'Test' }), /write-token/);

  // Enable writeToken dynamically
  dynamicEnv.JARVIS_LAN_WRITE_TOKEN = writeToken;
  assert.equal(client.status().writeConfigured, true);

  // 1. Unknown device becomes known after ASTINUS pushes label + persists 0600
  const devBefore = await client.lanDevices();
  assert.equal(devBefore.unknownCount, 1);

  const labeled = await client.labelDevice({ mac: 'aa:bb:cc:dd:ee:01', label: 'Stue Apple TV', trust: 'trusted' });
  assert.equal(labeled.ok, true);
  const devAfter = await client.lanDevices();
  assert.equal(devAfter.unknownCount, 0);
  assert.equal(devAfter.devices[0].label, 'Stue Apple TV');
  assert.equal((await stat(join(dir, 'known-devices.json'))).mode & 0o777, 0o600);

  // 2. Push item from ASTINUS -> list -> ack -> delete + persists 0600
  const pushed = await client.pushItem({ kind: 'note', title: 'Tjek vandmåler', body: 'Kælder', target: 'kiosk' });
  assert.equal(pushed.ok, true);
  assert.equal((await stat(join(dir, 'lan-pushed.json'))).mode & 0o777, 0o600);

  const list1 = await client.listPushedItems();
  assert.equal(list1.items.length, 1);
  assert.equal(list1.items[0].acked, false);

  const acked = await client.ackPushedItem(pushed.item.id);
  assert.equal(acked.item.acked, true);

  // 3. Push Pi-hole domain block -> forwards to Pi-hole v6 API & records locally
  const blocked = await client.blockPiholeDomain('tracker.example.com');
  assert.equal(blocked.ok, true);
  assert.equal(blocked.pushedToPihole, true);
  assert.ok(piholeHits.some(h => h.url === '/api/domains/deny/exact' && h.body?.domain === 'tracker.example.com'));

  const del = await client.deletePushedItem(pushed.item.id);
  assert.equal(del.deleted, true);

  // 4. Deployment Doctor reports lan_agent as green
  const envFile = join(dir, '.env');
  await writeFile(envFile, 'JARVIS_HOST=127.0.0.1\n', { mode: 0o600 });
  const report = await runDoctor({
    env: {
      JARVIS_HOST: '127.0.0.1',
      JARVIS_PORT: '8787',
      JARVIS_ACCESS_TOKEN: 'v811-master-token-strong-32-chars-ok',
      ASTINUS_SECRETS_KEY: 'v811-secrets-key-strong-32-chars-ok',
      ASTINUS_BACKUP_KEY: 'v811-backup-key-strong-32-chars-ok',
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
  assert.ok(lanCheck);
  assert.equal(lanCheck.level, 'green');
  assert.match(lanCheck.detail, /skub\/skriv aktiv/);
  assert.match(lanCheck.detail, /1 kendte enheder/);
});

test('v8.11.0 provisionLocalServer creates 0600 lan-agent.env and non-destructively links it into existing core .env', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v811-prov-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const coreEnv = join(dir, '.env');
  const lanEnv = join(dir, 'lan-agent.env');
  const dataDir = join(dir, 'data');

  // Seed existing core .env (simulating an already-installed astinus-local server)
  await writeFile(coreEnv, 'JARVIS_HOST=127.0.0.1\nJARVIS_ACCESS_TOKEN=existing-master-token-preserved-123456\n', { mode: 0o600 });

  const out = await provisionLocalServer({ envPath: coreEnv, lanEnvPath: lanEnv, dataDir });
  assert.equal(out.skippedExistingEnv, true);
  assert.equal(out.lanAgent.created, true);
  assert.equal(out.lanAgent.linkedToCoreEnv, true);
  assert.equal((await stat(lanEnv)).mode & 0o777, 0o600);
  assert.equal((await stat(coreEnv)).mode & 0o777, 0o600);

  const coreAfter = await readFile(coreEnv, 'utf8');
  assert.match(coreAfter, /JARVIS_ACCESS_TOKEN=existing-master-token-preserved-123456/);
  assert.match(coreAfter, /JARVIS_LAN_AGENT_URL=http:\/\/127\.0\.0\.1:8790/);
  assert.match(coreAfter, /JARVIS_LAN_READ_TOKEN=[a-f0-9]{64}/);
  assert.match(coreAfter, /JARVIS_LAN_WRITE_TOKEN=[a-f0-9]{64}/);

  // Verify systemd unit hardening & bootstrap wiring
  const unit = await readFile(join(appRoot, 'deploy/systemd/astinus-lan-agent.service'), 'utf8');
  assert.match(unit, /NoNewPrivileges=true/);
  assert.match(unit, /User=astinus/);
  assert.match(unit, /UMask=0077/);
  assert.match(unit, /jarvis-lan-agent/);

  const bootstrap = await readFile(join(appRoot, 'deploy/bootstrap-local-server.sh'), 'utf8');
  assert.match(bootstrap, /astinus-lan-agent\.service/);
  assert.match(bootstrap, /--lan-env-out/);
});
