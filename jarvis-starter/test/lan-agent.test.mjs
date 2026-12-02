import test from 'node:test';
import assert from 'node:assert/strict';
import { createLanAgentServer, parseIpNeigh } from '../../jarvis-lan-agent/server.mjs';
import { createLanAgentClient, validateLanAgentUrl } from '../lan-agent-client.mjs';
import { DurableState } from '../durable-state.mjs';
import { ProviderControl } from '../provider-control.mjs';

test('LAN agent client enforces Tailscale CGNAT or loopback endpoints only', () => {
  assert.equal(validateLanAgentUrl('http://100.88.12.5:8790'), 'http://100.88.12.5:8790');
  assert.equal(validateLanAgentUrl('http://127.0.0.1:8790'), 'http://127.0.0.1:8790');
  assert.throws(() => validateLanAgentUrl('https://public.example.com'), /Tailscale/);
  assert.throws(() => validateLanAgentUrl('http://192.168.1.50:8790'), /Tailscale/);
});

test('Raspberry Pi LAN agent and VPS client handle split auth, unknown LAN devices, Pi-hole, and allowlisted Home Assistant controls', async t => {
  const readToken = 'r'.repeat(40);
  const writeToken = 'w'.repeat(40);
  const haCalls = [];

  const server = createLanAgentServer({
    readToken,
    writeToken,
    allowHomeWrites: true,
    allowPiholeWrites: true,
    allowedEntityIds: ['light.stue', 'binary_sensor.ikea_hoveddor', 'climate.stue'],
    piholeApiUrl: 'http://127.0.0.1/api/stats/summary',
    homeAssistantUrl: 'http://127.0.0.1:8123',
    homeAssistantToken: 'synthetic-ha-token',
    knownDevices: {
      'aa:bb:cc:dd:ee:01': { label: 'Hue Bridge', trust: 'trusted' },
    },
    readNeighbors: async () =>
      parseIpNeigh('192.168.1.10 dev eth0 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n192.168.1.48 dev eth0 lladdr 11:22:33:44:55:66 STALE'),
    fetcher: async (url, options = {}) => {
      const target = String(url);
      if (target.includes('/api/stats/summary')) {
        return Response.json({ queries: { total: 12400, blocked: 3100, percent_blocked: 25.0 }, clients: { active: 14 } });
      }
      if (target.endsWith('/api/states')) {
        return Response.json([
          { entity_id: 'light.stue', state: 'on', attributes: { friendly_name: 'Stue Hue' } },
          { entity_id: 'binary_sensor.ikea_hoveddor', state: 'off', attributes: { friendly_name: 'IKEA Hoveddør', device_class: 'door' } },
          { entity_id: 'lock.hoveddor', state: 'locked', attributes: { friendly_name: 'Smart Lock' } },
        ]);
      }
      if (target.includes('/api/services/')) {
        haCalls.push({ url: target, body: JSON.parse(options.body) });
        return Response.json([]);
      }
      return new Response('Not found', { status: 404 });
    },
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  const control = new ProviderControl({ state: store.state, save: () => store.save(), transact: (...a) => store.transact(...a) });

  const readOnlyClient = createLanAgentClient({
    env: { JARVIS_LAN_AGENT_URL: origin, JARVIS_LAN_READ_TOKEN: readToken },
    control,
  });

  const health = await readOnlyClient.health();
  assert.equal(health.ok, true);
  assert.equal(health.capabilities.piholeConfigured, true);
  assert.equal(health.capabilities.homeAssistantConfigured, true);

  const devices = await readOnlyClient.lanDevices();
  assert.equal(devices.total, 2);
  assert.equal(devices.unknownCount, 1);
  assert.equal(devices.devices[0].label, 'Hue Bridge');
  assert.equal(devices.devices[1].known, false);

  const pihole = await readOnlyClient.piholeSummary();
  assert.equal(pihole.summary.queries, 12400);
  assert.equal(pihole.summary.blocked, 3100);

  const home = await readOnlyClient.homeState();
  assert.equal(home.entities.length, 2, 'lock domain must be excluded from read allowlist');
  assert.ok(home.entities.some(e => e.entityId === 'binary_sensor.ikea_hoveddor'));

  // Read-only client cannot execute writes
  await assert.rejects(readOnlyClient.homeAction({ domain: 'light', service: 'turn_off', entityId: 'light.stue' }), /write-token/);

  const writeClient = createLanAgentClient({
    env: { JARVIS_LAN_AGENT_URL: origin, JARVIS_LAN_READ_TOKEN: readToken, JARVIS_LAN_WRITE_TOKEN: writeToken },
    control,
  });

  const lightResult = await writeClient.homeAction({ domain: 'light', service: 'turn_off', entityId: 'light.stue' });
  assert.equal(lightResult.ok, true);
  assert.equal(haCalls.length, 1);

  // Forbidden lock service and out-of-bounds temperature are rejected
  await assert.rejects(writeClient.homeAction({ domain: 'lock', service: 'unlock', entityId: 'lock.hoveddor' }), /ikke tilladt/);
  await assert.rejects(writeClient.homeAction({ domain: 'climate', service: 'set_temperature', entityId: 'climate.stue', temperature: 32 }), /16 og 24/);

  // Global stop blocks all LAN agent calls
  await control.stop(true);
  await assert.rejects(writeClient.health());
});
