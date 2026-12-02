import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHomeNetworkHealth } from '../home-network-health.mjs';

test('returns unknown overall when Raspberry Pi LAN agent is not configured', () => {
  const report = buildHomeNetworkHealth({ configured: false });
  assert.equal(report.overall, 'unknown');
  assert.equal(report.network.overall, 'unknown');
  assert.equal(report.home.overall, 'unknown');
  assert.equal(report.counts.unknown, 3);
});

test('computes green/yellow/red indicators for air sensors, safety sensors, batteries, Pi-hole, and LAN security', () => {
  const report = buildHomeNetworkHealth({
    configured: true,
    lanHealth: { ok: true, hostname: 'jarvis-pi', cpuTempC: 52.4, memoryFreeMb: 2100, memoryTotalMb: 4096 },
    pihole: { configured: true, summary: { queries: 9200, blocked: 1840, percentBlocked: 20.0, uniqueClients: 15 } },
    securityAlerts: { immediate: [], reportChannel: [], briefingOnly: [] },
    homeState: {
      configured: true,
      entities: [
        { entityId: 'sensor.ikea_stue_pm25', friendlyName: 'Stue PM2.5 (IKEA)', state: '8', deviceClass: 'pm25', unit: 'µg/m³' },
        { entityId: 'sensor.stue_co2', friendlyName: 'Stue CO2', state: '1250', deviceClass: 'carbon_dioxide', unit: 'ppm' },
        { entityId: 'sensor.bad_humidity', friendlyName: 'Badeværelse fugt', state: '74', deviceClass: 'humidity', unit: '%' },
        { entityId: 'binary_sensor.ikea_hoveddor', friendlyName: 'Hoveddør', state: 'off', deviceClass: 'door' },
        { entityId: 'binary_sensor.ikea_vandlaek', friendlyName: 'Vandlækage køkken', state: 'on', deviceClass: 'moisture' },
        { entityId: 'sensor.ikea_sensor_battery', friendlyName: 'Dørsensor batteri', state: '12', deviceClass: 'battery', unit: '%' },
      ],
    },
  });

  assert.equal(report.network.overall, 'green');
  assert.equal(report.home.overall, 'red');
  assert.equal(report.overall, 'red');

  const byId = Object.fromEntries(report.home.indicators.map(i => [i.id, i]));
  assert.equal(byId['sensor.ikea_stue_pm25'].status, 'green');
  assert.equal(byId['sensor.stue_co2'].status, 'yellow');
  assert.equal(byId['sensor.bad_humidity'].status, 'red');
  assert.equal(byId['binary_sensor.ikea_hoveddor'].status, 'green');
  assert.equal(byId['binary_sensor.ikea_vandlaek'].status, 'red');
  assert.equal(byId['sensor.ikea_sensor_battery'].status, 'red');
});

test('elevates network overall to red on critical LAN security alerts', () => {
  const report = buildHomeNetworkHealth({
    configured: true,
    lanHealth: { ok: true, hostname: 'jarvis-pi', cpuTempC: 48, memoryFreeMb: 2000, memoryTotalMb: 4096 },
    pihole: { configured: true, summary: { queries: 5000, blocked: 1000, percentBlocked: 20, uniqueClients: 10 } },
    securityAlerts: {
      immediate: [{ code: 'UNKNOWN_LAN_DEVICE', severity: 'critical', title: 'Ny ukendt enhed på LAN' }],
      reportChannel: [],
      briefingOnly: [],
    },
    homeState: { configured: true, entities: [] },
  });
  assert.equal(report.network.overall, 'red');
  assert.equal(report.overall, 'red');
});
