import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  KIOSK_LAYOUT_PRESETS,
  KIOSK_WIDGET_CATALOG,
  buildKioskSnapshot,
  defaultKioskLayout,
  executeKioskAction,
  isNightModeActive,
  normalizeKioskLayout,
  renderEspHomeYaml,
} from '../kiosk-controller.mjs';
import { EncryptedConfigVault } from '../secret-vault.mjs';

test('v7.8.0 configurable display layout: presets, custom pages/widgets, strict validation, and night mode', () => {
  const balanced = defaultKioskLayout('balanced');
  assert.equal(balanced.columns, 2);
  assert.equal(balanced.pages.length, 2);

  // Switching preset without explicit pages expands full preset
  const smartHome = normalizeKioskLayout({ preset: 'smarthome' }, { strict: true });
  assert.equal(smartHome.preset, 'smarthome');
  assert.equal(smartHome.columns, 3);
  assert.equal(smartHome.theme, 'midnight');
  assert.equal(smartHome.pages[0].widgets.length, 6);

  // Custom layout with up to 4 pages & 6 widgets per page
  const custom = normalizeKioskLayout({
    preset: 'custom',
    theme: 'light',
    columns: 3,
    refreshSeconds: 20,
    nightMode: { enabled: true, startHour: 22, endHour: 6, brightness: 12 },
    headerWidgets: ['clock', 'date', 'alerts'],
    pages: [
      {
        id: 'kitchen',
        title: 'Køkken',
        widgets: [
          { type: 'dinner_today', title: 'I aften' },
          { type: 'shopping_count', title: 'Indkøb' },
          { type: 'ha_action', title: 'Emhætte', config: { target: 'switch.toggle:switch.emhaette' } },
        ],
      },
    ],
  }, { strict: true });
  assert.equal(custom.theme, 'light');
  assert.equal(custom.columns, 3);
  assert.equal(custom.pages[0].widgets[2].config.domain, 'switch');
  assert.equal(custom.pages[0].widgets[2].config.service, 'toggle');
  assert.equal(custom.pages[0].widgets[2].config.entityId, 'switch.emhaette');

  // Strict validation rejects empty pages, >4 pages, and unknown widgets
  assert.throws(() => normalizeKioskLayout({ pages: [] }, { strict: true }), /mindst én side/);
  assert.throws(() => normalizeKioskLayout({ pages: [{ title: 'A', widgets: [{ type: 'unknown_widget' }] }] }, { strict: true }), /Ukendt display-widget/);
  assert.throws(() => normalizeKioskLayout({
    pages: Array.from({ length: 5 }, (_, i) => ({ title: `S${i}`, widgets: [{ type: 'clock_weather' }] })),
  }, { strict: true }), /højst have 4 sider/);

  // Night mode wrap-around across midnight (22:00 -> 07:00)
  assert.equal(isNightModeActive({ enabled: true, startHour: 22, endHour: 7 }, new Date('2026-12-08T23:30:00+01:00')), true);
  assert.equal(isNightModeActive({ enabled: true, startHour: 22, endHour: 7 }, new Date('2026-12-08T05:15:00+01:00')), true);
  assert.equal(isNightModeActive({ enabled: true, startHour: 22, endHour: 7 }, new Date('2026-12-08T14:00:00+01:00')), false);
  assert.equal(isNightModeActive({ enabled: false, startHour: 22, endHour: 7 }, new Date('2026-12-08T23:30:00+01:00')), false);
  assert.equal(Object.keys(KIOSK_LAYOUT_PRESETS).length, 4);
  assert.equal(KIOSK_WIDGET_CATALOG.length, 15);
});

test('v7.8.0 compact ESP32 snapshot builder stays under 6 KB and honors scopes + night brightness', async () => {
  const layout = normalizeKioskLayout({
    theme: 'dark',
    columns: 2,
    refreshSeconds: 30,
    nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
    headerWidgets: ['clock', 'weather', 'dk2_price'],
    pages: [
      {
        id: 'p1',
        title: 'Overblik',
        widgets: [
          { id: 'w1', type: 'clock_weather', title: 'Vejr' },
          { id: 'w2', type: 'dk2_energy', title: 'Elpris' },
          { id: 'w3', type: 'next_event', title: 'Kalender' },
          { id: 'w4', type: 'dinner_today', title: 'Aftensmad' },
        ],
      },
      {
        id: 'p2',
        title: 'Styring',
        widgets: [
          { id: 'w5', type: 'tasks_top', title: 'Opgaver' },
          { id: 'w6', type: 'hue_scene', title: 'Hygge', config: { sceneId: 'scene-hygge-1' } },
          { id: 'w7', type: 'quick_capture_btn', title: 'Mælk', config: { text: 'Tilføj mælk' } },
          { id: 'w8', type: 'approvals_badge', title: 'Godkendelser' },
        ],
      },
    ],
  }, { strict: true });

  const snap = await buildKioskSnapshot({
    layout,
    device: { id: 'dev-1', name: 'Køkken 4"', scopes: ['read:snapshot', 'act:tasks'] },
    stopped: false,
    now: new Date('2026-12-08T23:10:00.000Z'),
    getEnergyWeather: async () => ({
      weather: { available: true, current: { temperatureC: 6.4, condition: 'Let regn' } },
      spotPrices: { available: true, current: { priceDkkPerKwh: 0.95 }, cheapestHour: { label: '03:00', priceDkkPerKwh: 0.42 } },
    }),
    getCalendarEvents: async () => [{ summary: 'Forældremøde', start: '2026-12-08T17:00:00.000Z', location: 'Skolen' }],
    getDinnerToday: async () => ({ dish: 'Boller i karry', dayLabel: 'I aften' }),
    getOpenTasks: async () => [{ id: 'task-1', title: 'Køb vinterstøvler' }],
    getShoppingItems: async () => [{ name: 'Mælk' }, { name: 'Rugbrød' }],
    getPendingApprovalsCount: async () => 2,
  });

  const serialized = JSON.stringify(snap);
  assert.ok(Buffer.byteLength(serialized, 'utf8') < 6144, `ESP32 snapshot too large: ${serialized.length} bytes`);
  assert.equal(snap.v, 1);
  assert.equal(snap.layout.pages.length, 2);
  assert.equal(snap.layout.pages[0].tiles[3].value, 'Boller i karry');
  // act:tasks granted -> task & quick_capture tiles expose action; act:smarthome NOT granted -> hue_scene action is null
  assert.equal(snap.layout.pages[1].tiles[0].action?.type, 'complete_task');
  assert.equal(snap.layout.pages[1].tiles[1].action, null);
  assert.equal(snap.layout.pages[1].tiles[2].action?.type, 'quick_capture');
});

test('v7.8.0 scoped kiosk actions enforce scopes, HA domain/service allowlists, and kill switch', async () => {
  const deviceReadOnly = { id: 'd1', name: 'Entré', scopes: ['read:snapshot'] };
  const deviceFull = { id: 'd2', name: 'Stue', scopes: ['read:snapshot', 'act:smarthome', 'act:tasks', 'act:playbooks'] };

  // Ping allowed even on read-only screen
  const ping = await executeKioskAction({ device: deviceReadOnly, action: { type: 'ping' } });
  assert.equal(ping.ok, true);

  // Scope denied on read-only screen
  await assert.rejects(
    () => executeKioskAction({ device: deviceReadOnly, action: { type: 'quick_capture', text: 'Mælk' } }),
    err => err.status === 403 && err.code === 'KIOSK_SCOPE_DENIED',
  );

  // Kill switch blocks all write actions with 409 ASSISTANT_STOPPED
  await assert.rejects(
    () => executeKioskAction({ device: deviceFull, stopped: true, action: { type: 'quick_capture', text: 'Mælk' } }),
    err => err.status === 409 && err.code === 'ASSISTANT_STOPPED',
  );

  // Dangerous HA domain (lock / shell_command) rejected with 403
  await assert.rejects(
    () => executeKioskAction({
      device: deviceFull,
      action: { type: 'ha_action', domain: 'lock', service: 'unlock', entityId: 'lock.front_door' },
      handlers: { homeAssistantAction: async () => ({ ok: true }) },
    }),
    err => err.status === 403,
  );

  // Forbidden arbitrary action type rejected with 403
  await assert.rejects(
    () => executeKioskAction({ device: deviceFull, action: { type: 'approve_payment' } }),
    err => err.status === 403 && err.code === 'KIOSK_ACTION_FORBIDDEN',
  );

  // Safe HA light toggle succeeds when scope granted
  let calledHa = null;
  const okHa = await executeKioskAction({
    device: deviceFull,
    action: { type: 'ha_action', domain: 'light', service: 'toggle', entityId: 'light.stue' },
    handlers: { homeAssistantAction: async args => { calledHa = args; return { state: 'on' }; } },
  });
  assert.equal(okHa.ok, true);
  assert.deepEqual(calledHa, { domain: 'light', service: 'toggle', entity_id: 'light.stue' });
});

test('v7.8.0 encrypted vault stores kiosk tokens & layout with AES-256-GCM (0600), supports rotation & revocation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-kiosk-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const filePath = join(dir, 'encrypted-config.json');
  const vault = new EncryptedConfigVault({
    filePath,
    primaryKey: 'super-strong-kiosk-vault-key-2026',
    keySource: 'ASTINUS_SECRETS_KEY',
  });
  await vault.load();

  const created = await vault.createKioskDevice({ name: 'Køkken 4"', scopes: ['read:snapshot', 'act:tasks'] });
  assert.match(created.token, /^astk_/);
  assert.equal(created.device.hasToken, true);
  assert.equal(JSON.stringify(vault.publicSnapshot({})).includes(created.token), false);
  assert.ok(vault.secretValues().includes(created.token));

  // Verify on-disk encryption & zero plaintext token
  const rawDisk = await readFile(filePath, 'utf8');
  assert.equal((await stat(filePath)).mode & 0o777, 0o600);
  assert.equal(rawDisk.includes(created.token), false);
  assert.equal(rawDisk.includes('Køkken'), false);

  // Constant-time authentication works
  const authed = vault.authenticateKioskToken(created.token);
  assert.equal(authed?.id, created.device.id);
  assert.equal(vault.authenticateKioskToken('astk_invalid_token_value_123456'), null);

  // Rotate invalidates old token immediately
  const rotated = await vault.rotateKioskDeviceToken(created.device.id);
  assert.notEqual(rotated.token, created.token);
  assert.equal(vault.authenticateKioskToken(created.token), null);
  assert.equal(vault.authenticateKioskToken(rotated.token)?.id, created.device.id);

  // Save custom display layout & reload fresh vault instance
  await vault.setKioskLayout({ preset: 'smarthome' });
  const reloaded = new EncryptedConfigVault({ filePath, primaryKey: 'super-strong-kiosk-vault-key-2026' });
  await reloaded.load();
  assert.equal(reloaded.kioskLayout().preset, 'smarthome');
  assert.equal(reloaded.kioskLayout().columns, 3);
  assert.equal(reloaded.authenticateKioskToken(rotated.token)?.name, 'Køkken 4"');

  // Revoke removes device completely
  await reloaded.deleteKioskDevice(created.device.id);
  assert.equal(reloaded.authenticateKioskToken(rotated.token), null);
  assert.equal(reloaded.listKioskDevices().length, 0);
});

test('v7.8.0 ESPHome companion YAML generator emits 2x2 and 3x2 LVGL blueprints without embedded secrets', () => {
  const yaml2 = renderEspHomeYaml({
    deviceName: 'astinus-koekken',
    friendlyName: 'Køkken 4"',
    serverUrl: 'https://192.168.1.25:3000',
    layout: defaultKioskLayout('balanced'),
  });
  assert.match(yaml2, /friendly_name: 'Køkken 4"'/);
  assert.match(yaml2, /astinus_url: "https:\/\/192\.168\.1\.25:3000"/);
  assert.match(yaml2, /Authorization: !secret astinus_kiosk_bearer/);
  assert.match(yaml2, /id: tile_3/);
  assert.doesNotMatch(yaml2, /id: tile_5/);

  const yaml3 = renderEspHomeYaml({
    deviceName: 'astinus-stue',
    friendlyName: 'Stue 4"',
    serverUrl: 'https://192.168.1.25:3000',
    layout: defaultKioskLayout('smarthome'),
  });
  assert.match(yaml3, /grid_columns: "3"/);
  assert.match(yaml3, /id: tile_5/);
});

test('kiosk uses Copenhagen civil time independently of host TZ, including CET/CEST and midnight', async () => {
  const layout = normalizeKioskLayout({
    headerWidgets: ['clock', 'date'],
    nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
    pages: [{ id: 'p', title: 'Overblik', widgets: [
      { id: 'clock', type: 'clock_weather', title: 'Vejr' },
      { id: 'event', type: 'next_event', title: 'Kalender' },
    ] }],
  }, { strict: true });

  for (const [iso, clock, date, night] of [
    ['2026-12-30T16:45:00Z', '17:45', 'ons 30. dec', false],
    ['2026-12-30T23:15:00Z', '00:15', 'tor 31. dec', true],
    ['2026-07-01T14:45:00Z', '16:45', 'ons 1. jul', false],
    ['2026-03-29T00:59:00Z', '01:59', 'søn 29. mar', true],
    ['2026-03-29T01:00:00Z', '03:00', 'søn 29. mar', true],
    ['2026-10-25T00:59:00Z', '02:59', 'søn 25. okt', true],
    ['2026-10-25T01:00:00Z', '02:00', 'søn 25. okt', true],
    ['2026-07-01T20:00:00Z', '22:00', 'ons 1. jul', true],
    ['2026-07-02T05:00:00Z', '07:00', 'tor 2. jul', false],
  ]) {
    const now = new Date(iso);
    const snapshot = await buildKioskSnapshot({
      layout, now,
      getCalendarEvents: async () => [{ summary: 'Aftale', start: iso }],
      getEnergyWeather: async () => ({ weather: { current: { temperatureC: 7, condition: 'Klart' } } }),
    });
    assert.equal(snapshot.ts, now.toISOString(), 'machine timestamp stays UTC');
    assert.equal(snapshot.layout.header[0].text, clock, iso);
    assert.equal(snapshot.layout.header[1].text, date, iso);
    const [weather, event] = snapshot.layout.pages[0].tiles;
    assert.equal(weather.value, clock + ' · 7°C', iso);
    assert.equal(weather.sub, 'Klart · ' + date, iso);
    assert.equal(event.sub, 'kl. ' + clock, iso);
    assert.equal(snapshot.status.nightMode, night, iso);
    assert.equal(snapshot.status.brightness, night ? 15 : 100, iso);
  }
});

test('LVGL 2 firmware observation is bounded, non-persistent, scoped to current token and expires', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-kiosk-fw-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = Date.parse('2027-01-01T10:00:00Z');
  const opts = { filePath: join(dir, 'config.json'), primaryKey: 'synthetic-only-kiosk-key', now: () => new Date(clock) };
  const vault = new EncryptedConfigVault(opts);
  await vault.load();
  const a = await vault.createKioskDevice({ name: 'Test A', scopes: ['read:snapshot'] });
  const b = await vault.createKioskDevice({ name: 'Test B', scopes: ['read:snapshot'] });
  const fw = id => vault.listKioskDevices().find(d => d.id === id).firmwareCapabilities;
  const ua = 'ASTINUS-ESP32-Kiosk/2.0-layout-dev (480x320)';
  assert.equal(fw(a.device.id).state, 'not_reported');
  assert.equal(vault.authenticateKioskToken('astk_invalid_token_1234567890', { firmwareUserAgent: ua }), null);
  assert.equal(fw(a.device.id).state, 'not_reported');
  vault.authenticateKioskToken(a.token, { firmwareUserAgent: ua });
  assert.equal(fw(a.device.id).state, 'reported');
  assert.equal(fw(a.device.id).adaptiveLayout, true);
  assert.equal(fw(a.device.id).profile, '480x320');
  assert.equal(fw(b.device.id).state, 'not_reported');
  assert.equal(vault.getKioskDeviceInternal(a.device.id).firmwareCapabilities.version, '2.0-layout-dev');
  assert.deepEqual(vault.authenticateKioskToken(a.token).scopes, ['read:snapshot']);
  clock += 600_000;
  vault.authenticateKioskToken(a.token); // actions must not refresh firmware evidence
  assert.equal(fw(a.device.id).state, 'stale');
  assert.equal(fw(a.device.id).adaptiveLayout, false);
  vault.authenticateKioskToken(a.token, { firmwareUserAgent: ua + ' private-canary' });
  assert.equal(fw(a.device.id).state, 'unrecognized');
  assert.doesNotMatch(JSON.stringify(vault.listKioskDevices()), /private-canary/);
  vault.authenticateKioskToken(a.token, { firmwareUserAgent: 'ASTINUS-ESP32-Kiosk/10.5.1-dynamic' });
  assert.equal(fw(a.device.id).dynamicLayout, true);
  assert.equal(fw(a.device.id).adaptiveLayout, false);
  await vault.setKioskLayout({ preset: 'family' }); // no evidence persisted even on unrelated save
  const restarted = new EncryptedConfigVault(opts);
  await restarted.load();
  assert.equal(restarted.listKioskDevices().find(d => d.id === a.device.id).firmwareCapabilities.state, 'not_reported');
  const rotated = await vault.rotateKioskDeviceToken(a.device.id);
  assert.equal(rotated.device.firmwareCapabilities.state, 'not_reported');
  assert.equal(fw(a.device.id).state, 'not_reported');
  assert.equal(vault.authenticateKioskToken(a.token, { firmwareUserAgent: ua }), null);
  vault.authenticateKioskToken(rotated.token, { firmwareUserAgent: ua });
  await vault.deleteKioskDevice(a.device.id);
  assert.equal(vault.authenticateKioskToken(rotated.token, { firmwareUserAgent: ua }), null);
  assert.equal(vault.listKioskDevices().length, 1);
});
