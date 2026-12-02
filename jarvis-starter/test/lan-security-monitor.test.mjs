import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeLanSecurity,
  analyzePiholeAnomalies,
  analyzeHostSecurity,
  routeSecurityAlerts,
} from '../../jarvis-lan-agent/security-monitor.mjs';
import { createLanAgentServer, parseIpNeigh } from '../../jarvis-lan-agent/server.mjs';
import { createLanAgentClient } from '../lan-agent-client.mjs';
import { DurableState } from '../durable-state.mjs';
import { ProviderControl } from '../provider-control.mjs';

test('detects unknown LAN devices, gateway MAC spoofing, and duplicate ARP entries', () => {
  const alerts = analyzeLanSecurity({
    observedDevices: [
      { ip: '192.168.1.1', mac: 'de:ad:be:ef:00:01', state: 'REACHABLE' },
      { ip: '192.168.1.10', mac: 'aa:bb:cc:dd:ee:01', state: 'REACHABLE' },
      { ip: '192.168.1.10', mac: 'aa:bb:cc:dd:ee:02', state: 'STALE' },
    ],
    knownDevices: {
      'aa:bb:cc:dd:ee:01': { label: 'Hue Bridge', trust: 'trusted' },
      'aa:bb:cc:dd:ee:02': { label: 'IKEA Bridge', trust: 'trusted' },
    },
    gatewayIp: '192.168.1.1',
    expectedGatewayMac: '00:11:22:33:44:55',
  });
  const codes = alerts.map(a => a.code);
  assert.ok(codes.includes('UNKNOWN_LAN_DEVICE'));
  assert.ok(codes.includes('GATEWAY_MAC_CHANGED'));
  assert.ok(codes.includes('ARP_DUPLICATE_IP'));
  assert.ok(alerts.every(a => a.severity === 'critical'));
});

test('detects Pi-hole DNS spikes, high block rates, host SSH logins, and routes by severity & quiet hours', () => {
  const dnsAlerts = analyzePiholeAnomalies({
    summary: { queries: 30000, blocked: 16500, percentBlocked: 55.0 },
    baselineQueries: 10000,
  });
  assert.deepEqual(dnsAlerts.map(a => a.code), ['DNS_QUERY_SPIKE', 'DNS_HIGH_BLOCK_RATE']);

  const hostAlerts = analyzeHostSecurity({
    fail2banBans: 3,
    sshLogins: [{ user: 'pi', from: '192.168.1.99', at: '2026-12-02T03:00:00Z' }],
    cpuTempC: 81.2,
    offlineServices: ['IKEA Bridge'],
  });
  assert.ok(hostAlerts.some(a => a.code === 'PI_SSH_LOGIN' && a.severity === 'critical'));
  assert.ok(hostAlerts.some(a => a.code === 'FAIL2BAN_BANS' && a.severity === 'warning'));
  assert.ok(hostAlerts.some(a => a.code === 'LOCAL_SERVICE_OFFLINE' && a.severity === 'warning'));

  const combined = [...dnsAlerts, ...hostAlerts];
  const daytime = routeSecurityAlerts(combined, { quietHours: false });
  assert.equal(daytime.immediate.length, 1);
  assert.equal(daytime.reportChannel.length, 5);
  assert.equal(daytime.briefingOnly.length, 0);

  const nighttime = routeSecurityAlerts(combined, { quietHours: true });
  assert.equal(nighttime.immediate.length, 1, 'critical alerts bypass quiet hours');
  assert.equal(nighttime.reportChannel.length, 0, 'warnings defer during quiet hours');
  assert.equal(nighttime.briefingOnly.length, 5);
});

test('GET /security/alerts integrates ARP/gateway, Pi-hole, and host checks end-to-end via LAN agent client', async t => {
  const readToken = 's'.repeat(40);
  const server = createLanAgentServer({
    readToken,
    gatewayIp: '192.168.1.1',
    expectedGatewayMac: '00:11:22:33:44:55',
    piholeApiUrl: 'http://127.0.0.1/api/stats/summary',
    piholeBaselineQueries: 5000,
    knownDevices: { '00:11:22:33:44:55': { label: 'Router', trust: 'trusted' } },
    readNeighbors: async () =>
      parseIpNeigh('192.168.1.1 dev eth0 lladdr 00:11:22:33:44:55 REACHABLE\n192.168.1.77 dev eth0 lladdr 99:88:77:66:55:44 REACHABLE'),
    readHostSecurity: async () => ({ fail2banBans: 2, sshLogins: [], offlineServices: [] }),
    fetcher: async () => Response.json({ queries: { total: 18000, blocked: 2000, percent_blocked: 11.1 }, clients: { active: 12 } }),
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  const control = new ProviderControl({ state: store.state, save: () => store.save(), transact: (...a) => store.transact(...a) });
  const client = createLanAgentClient({
    env: { JARVIS_LAN_AGENT_URL: `http://127.0.0.1:${server.address().port}`, JARVIS_LAN_READ_TOKEN: readToken },
    control,
  });

  const routed = await client.securityAlerts({ quietHours: false });
  assert.equal(routed.immediate.length, 1);
  assert.equal(routed.immediate[0].code, 'UNKNOWN_LAN_DEVICE');
  assert.equal(routed.reportChannel.length, 2);
  assert.ok(routed.reportChannel.some(a => a.code === 'DNS_QUERY_SPIKE'));
  assert.ok(routed.reportChannel.some(a => a.code === 'FAIL2BAN_BANS'));
});
