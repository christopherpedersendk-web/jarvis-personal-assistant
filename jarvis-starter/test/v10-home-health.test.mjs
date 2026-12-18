import test from 'node:test';
import assert from 'node:assert/strict';
import { householdSnapshot } from '../cross-module-intelligence.mjs';
import { createSettingsAndIntegrationsRoutes } from '../routes/settings-and-integrations.mjs';
import { buildHomeNetworkHealth } from '../home-network-health.mjs';

test('LAN summary distinguishes empty observations, partial failures and loss of connection', async () => {
  const agent = {
    status: () => ({ configured: true }),
    lanDevices: async () => ({ devices: [] }), listPushedItems: async () => ({ items: [] }),
    getConfig: async () => ({ config: {} }), homeState: async () => ({ configured: false }),
    piholeSummary: async () => ({ configured: false }),
  };
  let result;
  const route = createSettingsAndIntegrationsRoutes({
    lanAgentClient: agent, json: (_, status, body) => { assert.equal(status, 200); result = body; },
  });
  const read = () => route({ method: 'GET' }, {}, '/api/home-network/lan');
  await read();
  assert.equal(result.status.connection, 'connected');
  agent.lanDevices = async () => { throw new Error('secret unavailable'); };
  await read();
  assert.equal(result.status.connection, 'degraded');
  assert.deepEqual(result.status.unavailable, ['devices']);
  assert.ok(!JSON.stringify(result).includes('secret'));
  for (const key of ['listPushedItems','getConfig','homeState','piholeSummary']) agent[key] = agent.lanDevices;
  await read();
  assert.equal(result.status.connection, 'offline');
  agent.status = () => ({ configured: false });
  await read();
  assert.equal(result.status.connection, 'unconfigured');
  assert.equal(buildHomeNetworkHealth({ configured: true }).lanResponded, false);
});

test('opt-in household presence requires all selected people with fresh evidence and stores no identifiers', () => {
  const now = new Date('2026-12-17T17:00:00Z');
  const a = { entityId: 'person.first', state: 'not_home', lastUpdated: now.toISOString() };
  const b = { entity_id: 'person.second', state: 'work', last_updated: now.toISOString() };
  const snapshot = entities => householdSnapshot({ entities }, 'person.first,person.second', now);
  assert.equal(householdSnapshot({ entities: [a] }, '', now), null);
  assert.equal(snapshot([a]).away, false);
  assert.equal(snapshot([a,b,a]).away, false);
  assert.equal(snapshot([a,{ ...b, last_updated: undefined }]).away, false);
  assert.equal(snapshot([a,{ ...b, state: 'unavailable' }]).away, false);
  assert.equal(snapshot([a,{ ...b, state: 'home' }]).status, 'home');
  assert.equal(snapshot([a,b]).away, true);
  assert.ok(!JSON.stringify(snapshot([a,b])).includes('person.'));
  assert.equal(householdSnapshot(null, 'person.first', now).status, 'offline');
});
