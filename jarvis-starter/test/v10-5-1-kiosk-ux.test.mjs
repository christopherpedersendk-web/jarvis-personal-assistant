import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');

const [apiJs, kioskJs, homeJs, agentsJs, stylesCss, layoutCss, appJs] = await Promise.all([
  readFile(join(publicDir, 'api.js'), 'utf8'),
  readFile(join(publicDir, 'agents-kiosk.js'), 'utf8'),
  readFile(join(publicDir, 'view-home.js'), 'utf8'),
  readFile(join(publicDir, 'view-agents.js'), 'utf8'),
  readFile(join(publicDir, 'styles.css'), 'utf8'),
  readFile(join(publicDir, 'layout.css'), 'utf8'),
  readFile(join(publicDir, 'app.js'), 'utf8'),
]);

function createMiniDom() {
  const byIdMap = new Map();
  class FakeEl {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.dataset = {};
      this.attrs = new Map();
      this.children = [];
      this.listeners = new Map();
      this.classList = {
        add: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.add(c));
          this.className = [...set].join(' ');
        },
        remove: (...cls) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          cls.forEach(c => set.delete(c));
          this.className = [...set].join(' ');
        },
        toggle: (c, force) => {
          const has = this.className.split(/\s+/).includes(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(c);
          else this.classList.remove(c);
        },
        contains: c => this.className.split(/\s+/).includes(c),
      };
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'id') { this.id = String(v); byIdMap.set(this.id, this); }
      if (k === 'disabled') this.disabled = true;
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const ev = event || { type: 'click' };
      ev.target = ev.target || this;
      ev.currentTarget = this;
      ev.preventDefault = ev.preventDefault || (() => {});
      for (const fn of this.listeners.get(ev.type) || []) fn(ev);
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null || n === false) continue;
        this.children.push(typeof n === 'string' ? { textContent: n } : n);
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    get childElementCount() { return this.children.filter(c => c instanceof FakeEl).length; }
    allText() {
      const parts = [];
      if (this.textContent) parts.push(this.textContent);
      for (const c of this.children) {
        if (c instanceof FakeEl) parts.push(c.allText());
        else if (c?.textContent) parts.push(c.textContent);
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    }
    findAll(predicate) {
      const out = [];
      const walk = node => {
        if (node instanceof FakeEl) {
          if (predicate(node)) out.push(node);
          for (const c of node.children) walk(c);
        }
      };
      walk(this);
      return out;
    }
  }
  const document = {
    createElement: tag => new FakeEl(tag),
    createTextNode: text => ({ textContent: String(text) }),
    getElementById: id => byIdMap.get(id) || null,
    activeElement: null,
  };
  const register = (id, tag = 'div') => {
    const node = new FakeEl(tag);
    node.id = id;
    byIdMap.set(id, node);
    return node;
  };
  return { document, register, FakeEl };
}

function loadPureScript(code) {
  const sandbox = { URL, URLSearchParams, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox;
}

test('v10.5.1 JarvisKioskPreview: clampVolumeLevel (0-85%), per-zone canControl, and controlStatus classification', () => {
  const kp = loadPureScript(kioskJs).JarvisKioskPreview;

  assert.deepEqual({ ...kp.clampVolumeLevel(120) }, { pct: 85, volumeLevel: 0.85 });
  assert.deepEqual({ ...kp.clampVolumeLevel(-10) }, { pct: 0, volumeLevel: 0 });
  assert.deepEqual({ ...kp.clampVolumeLevel(42) }, { pct: 42, volumeLevel: 0.42 });

  const media = kp.normalizeSonosMedia({
    configured: true,
    available: true,
    observedAt: '2026-12-30T09:00:00Z',
    stale: false,
    canControl: true,
    zones: [
      {
        entityId: 'media_player.kokken',
        name: 'Køkken',
        state: 'playing',
        mediaArtist: 'DR P3',
        mediaTitle: 'Morgen',
        volumePct: 40,
        canControl: true,
      },
      {
        entityId: 'media_player.kontor',
        name: 'Kontor',
        state: 'paused',
        mediaArtist: 'Coldplay',
        mediaTitle: 'Clocks',
        volumePct: 25,
        canControl: false,
      },
      {
        entityId: 'media_player.sovevaerelse',
        name: 'Soveværelse',
        state: 'idle',
        volumePct: 15,
        canControl: true,
      },
      {
        entityId: 'media_player.terrasse',
        name: 'Terrasse',
        state: 'unavailable',
        volumePct: null,
        canControl: false,
      },
    ],
  });

  assert.equal(media.status, 'ready');
  assert.equal(media.canControl, true);
  assert.equal(media.zones[0].controlStatus, 'controllable');
  assert.equal(media.zones[0].canToggle, true);
  assert.equal(media.zones[0].canSetVolume, true);
  assert.equal(media.zones[0].nowPlaying, 'DR P3 – Morgen');

  // Read-only zone respects per-zone canControl === false even when global canControl is true
  assert.equal(media.zones[1].controlStatus, 'read_only');
  assert.equal(media.zones[1].controlLabel, 'Kun visning');
  assert.equal(media.zones[1].canToggle, false);
  assert.equal(media.zones[1].canSetVolume, false);

  // Idle zone has empty queue and no volume_set allowed
  assert.equal(media.zones[2].controlStatus, 'empty_queue');
  assert.equal(media.zones[2].canToggle, false);
  assert.equal(media.zones[2].canSetVolume, false);

  // Unavailable zone
  assert.equal(media.zones[3].controlStatus, 'unavailable');
  assert.equal(media.zones[3].canToggle, false);

  // Stale media disables all controls
  const stale = kp.normalizeSonosMedia({
    configured: true,
    available: true,
    stale: true,
    canControl: true,
    zones: [{ entityId: 'media_player.kokken', name: 'Køkken', state: 'playing', volumePct: 30, canControl: true }],
  });
  assert.equal(stale.status, 'stale');
  assert.equal(stale.zones[0].canToggle, false);
  assert.equal(stale.zones[0].canSetVolume, false);
  assert.equal(stale.zones[0].controlStatus, 'stale');
});

test('v10.5.1 JarvisKioskPreview.resolveDynamicPreview: automatic music focus, return to overview, non-mutation, and simulation guard', () => {
  const kp = loadPureScript(kioskJs).JarvisKioskPreview;
  const layout = {
    mediaFocus: true,
    columns: 2,
    pages: [
      {
        id: 'home',
        title: 'Overblik',
        widgets: [
          { id: 'w-transit', type: 'transit_next', title: 'Næste afgang', config: {} },
          { id: 'w-sonos-1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } },
          { id: 'w-hue-1', type: 'hue_scene', title: 'Aftenlys', config: { sceneId: 'scene.aften' } },
        ],
      },
    ],
  };
  const before = JSON.stringify(layout);

  const playingSnap = {
    status: { stopped: false },
    media: {
      configured: true,
      available: true,
      stale: false,
      canControl: true,
      zones: [{
        entityId: 'media_player.kokken',
        name: 'Køkken',
        state: 'playing',
        mediaArtist: 'DR P3',
        mediaTitle: 'Eftermiddag',
        volumePct: 35,
        canControl: true,
      }],
    },
    layout: {
      header: [{ type: 'alerts', text: '2 godk.' }],
      focus: { mode: 'media', pageId: 'home', tileId: 'w-sonos-1' },
      pages: [{
        id: 'home',
        title: 'Overblik',
        tiles: [
          { id: 'w-transit', type: 'transit_next', title: 'Emdrup St.', value: '5C 08:14', sub: 'Planlagt', level: 'green' },
          {
            id: 'w-sonos-1',
            type: 'sonos_zone',
            title: 'Køkken',
            value: 'Spiller · Pause',
            sub: 'DR P3 – Eftermiddag',
            level: 'green',
            action: { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' },
          },
        ],
      }],
    },
  };

  // Auto mode activates Music Focus when focus.mode === 'media' and zone is freshly playing
  const autoMusic = kp.resolveDynamicPreview({ layout, preview: playingSnap, requestedMode: 'auto' });
  assert.equal(autoMusic.effectiveMode, 'music');
  assert.equal(autoMusic.autoFocused, true);
  assert.equal(autoMusic.focusMusic.name, 'Køkken');
  assert.equal(autoMusic.quickStrip.some(q => q.kind === 'transport' && q.value === '5C 08:14'), true);
  assert.equal(autoMusic.quickStrip.some(q => q.kind === 'notice' && q.value === '2 godk.'), true);
  assert.equal(JSON.stringify(layout), before, 'saved layout must never be mutated');

  // Returns cleanly to Overview when paused / focus absent
  const pausedSnap = structuredClone(playingSnap);
  pausedSnap.media.zones[0].state = 'paused';
  delete pausedSnap.layout.focus;
  const backOverview = kp.resolveDynamicPreview({ layout, preview: pausedSnap, requestedMode: 'auto' });
  assert.equal(backOverview.effectiveMode, 'overview');
  assert.equal(backOverview.autoFocused, false);

  // Disabled when layout.mediaFocus === false
  const disabledFocus = kp.resolveDynamicPreview({
    layout: { ...layout, mediaFocus: false },
    preview: playingSnap,
    requestedMode: 'auto',
  });
  assert.equal(disabledFocus.effectiveMode, 'overview');

  // Simulated sonos_playing activates simulated music focus with zero live actions
  const simMusic = kp.resolveDynamicPreview({
    layout,
    preview: pausedSnap,
    requestedMode: 'auto',
    scenarioId: 'sonos_playing',
  });
  assert.equal(simMusic.effectiveMode, 'music');
  assert.equal(simMusic.focusMusic.simulated, true);
  assert.equal(simMusic.focusMusic.canToggle, false);
  assert.equal(simMusic.focusMusic.canSetVolume, false);

  // Home mode exposes Hue/HA tiles with explicit read-only disabledReason
  const homeMode = kp.resolveDynamicPreview({ layout, preview: playingSnap, requestedMode: 'home' });
  assert.equal(homeMode.effectiveMode, 'home');
  assert.equal(homeMode.homeTiles.length, 1);
  assert.equal(homeMode.homeTiles[0].controllable, false);
  assert.match(homeMode.homeTiles[0].disabledReason, /Kun visning/);
});

test('v10.5.1 agents-kiosk.js mounted DOM: volume commit-on-change, accepted vs KIOSK_ACTION_UNKNOWN vs 409, mediaFocus save, and existing device read:media grant/revoke', async () => {
  const { document, register } = createMiniDom();
  for (const id of [
    'kiosk-target-row', 'kiosk-boards-row', 'kiosk-presets-row', 'kiosk-style-row',
    'kiosk-header-row', 'kiosk-pages-bar', 'kiosk-tiles-editor', 'kiosk-widget-palette',
    'kiosk-preview-mode-row', 'kiosk-preview-res-row', 'kiosk-preview-scenarios-row',
    'kiosk-preview-sim-banner', 'kiosk-preview-frame', 'kiosk-preview-a11y-status',
    'kiosk-sonos-pill', 'kiosk-sonos-status', 'kiosk-sonos-zones-list',
    'kiosk-devices-pill', 'kiosk-devices-list', 'kiosk-token-notice',
  ]) register(id, 'div');
  register('kiosk-sonos-refresh-btn', 'button');
  register('kiosk-layout-save-btn', 'button');
  register('kiosk-media-focus', 'input');
  register('kiosk-night-enabled', 'input');
  register('kiosk-device-form', 'form');
  register('kiosk-device-name', 'input');
  register('kiosk-device-submit', 'button');
  register('kiosk-scope-smarthome', 'input').checked = true;
  register('kiosk-scope-tasks', 'input').checked = true;
  register('kiosk-scope-playbooks', 'input').checked = false;
  register('kiosk-scope-media', 'input').checked = false;

  const sandbox = {
    URL, URLSearchParams, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON, console,
    structuredClone,
    Event: class { constructor(type) { this.type = type; } },
    document,
    navigator: {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);
  vm.runInNewContext(kioskJs, sandbox);

  let actionBehavior = 'accepted';
  const apiCalls = [];
  const toasts = [];
  let devices = [
    { id: 'dev-1', name: 'Entré-skærm', tokenHint: '…1234', scopes: ['read:snapshot', 'act:smarthome'] },
  ];
  let mediaFocusSaved = false;

  const snapshot = () => ({
    v: 1,
    status: { stopped: false, refreshSec: 30 },
    media: {
      configured: true,
      available: true,
      observedAt: '2026-12-30T09:00:00Z',
      stale: false,
      canControl: true,
      zones: [{
        entityId: 'media_player.kokken',
        name: 'Køkken',
        state: 'playing',
        stateLabel: 'Spiller',
        isPlaying: true,
        mediaArtist: 'DR P3',
        mediaTitle: 'Eftermiddag',
        nowPlaying: 'DR P3 – Eftermiddag',
        volumePct: 40,
        canControl: true,
        desiredService: 'media_pause',
      }],
    },
    layout: {
      preset: 'custom',
      theme: 'dark',
      columns: 2,
      mediaFocus: mediaFocusSaved,
      ...(mediaFocusSaved ? { focus: { mode: 'media', pageId: 'home', tileId: 'w-sonos-1' } } : {}),
      header: [{ type: 'clock', text: '09:00' }],
      pages: [{
        id: 'home',
        title: 'Overblik',
        tiles: [{
          id: 'w-sonos-1',
          type: 'sonos_zone',
          title: 'Køkken',
          value: 'Spiller · Pause',
          sub: 'DR P3 – Eftermiddag',
          level: 'green',
          action: { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' },
        }],
      }],
    },
  });

  const controller = sandbox.JarvisAgentsKiosk.create({
    getToken: () => 'owner-token',
    api: async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      apiCalls.push({ url, method: opts.method || 'GET', body });
      if (url === '/api/kiosk/action' && opts.method === 'POST') {
        if (actionBehavior === 'unknown') {
          const err = new Error('Handlingsresultat ukendt.');
          err.status = 502;
          err.code = 'KIOSK_ACTION_UNKNOWN';
          throw err;
        }
        if (actionBehavior === 'conflict') {
          const err = new Error('Status har ændret sig.');
          err.status = 409;
          throw err;
        }
        return { ok: true, type: 'ha_action', status: 'accepted' };
      }
      if (url === '/api/config/center/kiosk/layout' && opts.method === 'POST') {
        mediaFocusSaved = Boolean(body?.layout?.mediaFocus);
        return {
          kiosk: { layout: body.layout, devices, widgetCatalog: [] },
          preview: snapshot(),
        };
      }
      if (url === '/api/config/center/kiosk/devices/dev-1' && opts.method === 'POST') {
        devices = devices.map(d => (d.id === 'dev-1' ? { ...d, scopes: body.scopes } : d));
        return { ok: true, kiosk: { devices } };
      }
      if (url === '/api/config/center/kiosk/devices' && opts.method === 'POST') {
        const created = { id: 'dev-2', name: body.name, tokenHint: '…5678', scopes: body.scopes };
        devices = [...devices, created];
        return { ok: true, device: created, token: 'tok-once', kiosk: { devices } };
      }
      if (url.startsWith('/api/kiosk/snapshot')) return snapshot();
      return {};
    },
    toast: msg => toasts.push(msg),
    el: sandbox.JarvisApi.el,
    pill: sandbox.JarvisApi.pill,
    byId: id => document.getElementById(id),
  });

  controller.renderKioskController({
    widgetCatalog: [{ type: 'sonos_zone', label: 'Sonos', defaultTitle: 'Sonos', interactive: true }],
    layout: {
      preset: 'custom',
      theme: 'dark',
      columns: 2,
      mediaFocus: false,
      refreshSeconds: 30,
      nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
      headerWidgets: ['clock'],
      pages: [{ id: 'home', title: 'Overblik', widgets: [{ id: 'w-sonos-1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } }] }],
    },
    devices,
  }, snapshot());

  const flush = () => new Promise(r => setTimeout(r, 15));

  // 1) Slider input does NOT fire POST; change fires volume_set capped at 0.85
  const zonesList = document.getElementById('kiosk-sonos-zones-list');
  const slider = zonesList.findAll(n => n.tagName === 'INPUT' && n.dataset.sonosVolSlider === 'media_player.kokken')[0];
  assert.ok(slider);
  slider.value = '95';
  slider.dispatchEvent(new sandbox.Event('input'));
  await flush();
  assert.equal(apiCalls.filter(c => c.url === '/api/kiosk/action').length, 0, 'input drag must never fire volume_set');

  slider.dispatchEvent(new sandbox.Event('change'));
  await flush();
  const volCall = apiCalls.find(c => c.url === '/api/kiosk/action');
  assert.deepEqual(volCall.body, {
    type: 'ha_action',
    domain: 'media_player',
    service: 'volume_set',
    entityId: 'media_player.kokken',
    volumeLevel: 0.85,
  });
  assert.match(toasts.at(-1), /accepteret/i);

  // 2) KIOSK_ACTION_UNKNOWN (502) does not auto-retry and shows explicit unknown toast
  actionBehavior = 'unknown';
  const beforeCount = apiCalls.length;
  const pauseBtn = zonesList.findAll(n => n.tagName === 'BUTTON' && n.dataset.sonosToggle === 'media_player.kokken')[0];
  pauseBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(apiCalls.filter(c => c.url === '/api/kiosk/action').length, 2, 'must not auto-retry on KIOSK_ACTION_UNKNOWN');
  assert.equal(apiCalls.slice(beforeCount).some(c => c.url.startsWith('/api/kiosk/snapshot')), false);
  assert.match(toasts.at(-1), /Handlingsresultat ukendt/);

  // 3) 409 triggers snapshot refresh
  actionBehavior = 'conflict';
  const countBefore409 = apiCalls.length;
  zonesList.findAll(n => n.tagName === 'BUTTON' && n.dataset.sonosToggle === 'media_player.kokken')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(apiCalls.slice(countBefore409).some(c => c.url.startsWith('/api/kiosk/snapshot')), true);

  // 4) Toggle mediaFocus checkbox + Save -> layout.mediaFocus === true and preview auto-focuses Music
  actionBehavior = 'accepted';
  const mfCheck = document.getElementById('kiosk-media-focus');
  mfCheck.checked = true;
  mfCheck.dispatchEvent(new sandbox.Event('change'));
  document.getElementById('kiosk-layout-save-btn').dispatchEvent(new sandbox.Event('click'));
  await flush();
  const layoutSave = apiCalls.find(c => c.url === '/api/config/center/kiosk/layout');
  assert.equal(layoutSave.body.layout.mediaFocus, true);
  assert.equal(document.getElementById('kiosk-preview-frame').dataset.mode, 'music');
  assert.equal(document.getElementById('kiosk-preview-frame').dataset.autoFocus, 'true');

  // 5) Existing device scope editor grants then revokes read:media via POST /devices/:id (never auto-grants)
  const devList = document.getElementById('kiosk-devices-list');
  const editBtn = devList.findAll(n => n.tagName === 'BUTTON' && n.dataset.kioskEditScopes === 'dev-1')[0];
  editBtn.dispatchEvent(new sandbox.Event('click'));
  const mediaScopeBox = devList.findAll(n => n.tagName === 'INPUT' && n.dataset.kioskDeviceScope === 'read:media')[0];
  assert.equal(mediaScopeBox.checked, false, 'read:media must not be auto-checked');
  mediaScopeBox.checked = true;
  assert.equal(apiCalls.some(c => c.url === '/api/config/center/kiosk/devices/dev-1'), false, 'checking box must not auto-save');
  devList.findAll(n => n.tagName === 'BUTTON' && n.dataset.kioskSaveScopes === 'dev-1')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  const grantCall = apiCalls.find(c => c.url === '/api/config/center/kiosk/devices/dev-1');
  assert.equal(grantCall.body.scopes.includes('read:media'), true);
  assert.match(devList.allText(), /Musik: aktiv \(read:media\)/);

  // Revoke read:media
  devList.findAll(n => n.tagName === 'BUTTON' && n.dataset.kioskEditScopes === 'dev-1')[0].dispatchEvent(new sandbox.Event('click'));
  devList.findAll(n => n.tagName === 'INPUT' && n.dataset.kioskDeviceScope === 'read:media')[0].checked = false;
  devList.findAll(n => n.tagName === 'BUTTON' && n.dataset.kioskSaveScopes === 'dev-1')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  const revokeCall = apiCalls.filter(c => c.url === '/api/config/center/kiosk/devices/dev-1').at(-1);
  assert.equal(revokeCall.body.scopes.includes('read:media'), false);
  assert.match(devList.allText(), /Musik: skjult/);

  // 6) New device creation with read:media resets checkbox unchecked afterwards
  document.getElementById('kiosk-device-name').value = 'Køkken-skærm';
  document.getElementById('kiosk-scope-media').checked = true;
  document.getElementById('kiosk-device-form').dispatchEvent(new sandbox.Event('submit'));
  await flush();
  assert.equal(document.getElementById('kiosk-scope-media').checked, false, 'read:media must reset unchecked');

  // 7) Logout wipes devices, token notice, Sonos zones, and preview
  controller.clearKioskState();
  assert.equal(devList.childElementCount, 0);
  assert.equal(document.getElementById('kiosk-token-notice').childElementCount, 0);
  assert.equal(zonesList.childElementCount, 0);
  assert.equal(document.getElementById('kiosk-preview-frame').childElementCount, 0);
});

test('v10.5.1 JarvisHome.groupHueRooms: Danish room grouping, explicit turn_on/turn_off/scene.turn_on, and allowlist/permission guards', () => {
  const jh = loadPureScript(homeJs).JarvisHome;
  const entities = [
    { entityId: 'light.stue_sofa', domain: 'light', friendlyName: 'Sofalampe', state: 'on' },
    { entityId: 'scene.stue_hygge', domain: 'scene', friendlyName: 'Stue Hygge', state: '2026-12-30T08:00:00Z' },
    { entityId: 'light.kokken_bord', domain: 'light', friendlyName: 'Køkkenbord', state: 'off' },
    { entityId: 'light.entre_loft', domain: 'light', friendlyName: 'Entré Loft', state: 'unavailable' },
    { entityId: 'sensor.temp_stue', domain: 'sensor', friendlyName: 'Stue Temp', state: '21.5' },
  ];

  const rooms = jh.groupHueRooms(entities, {
    configured: true,
    writeConfigured: true,
    allowHomeWrites: true,
    allowedEntityIds: ['light.stue_sofa', 'scene.stue_hygge'],
  });

  const stue = rooms.find(r => r.room === 'Stue');
  assert.ok(stue);
  assert.equal(stue.lights[0].service, 'turn_off');
  assert.equal(stue.lights[0].canControl, true);
  assert.equal(stue.scenes[0].service, 'turn_on');
  assert.equal(stue.scenes[0].canControl, true);

  const kokken = rooms.find(r => r.room === 'Køkken');
  assert.equal(kokken.lights[0].canControl, false);
  assert.equal(kokken.lights[0].disabledReason, 'Ikke på allowlist');

  const entre = rooms.find(r => r.room === 'Entré');
  assert.equal(entre.lights[0].canControl, false);

  // Disabled when allowHomeWrites === false
  const readOnlyRooms = jh.groupHueRooms(entities, {
    configured: true,
    writeConfigured: true,
    allowHomeWrites: false,
    allowedEntityIds: [],
  });
  assert.equal(readOnlyRooms.every(r => r.controllableCount === 0), true);
  assert.equal(readOnlyRooms[0].lights[0].disabledReason, 'Skriveadgang slået fra');
});

test('v10.5.1 JarvisHealth.deploymentPresentation: distinguishes all deployment statuses, receipts, reasonCodes, and never emits retry actions', () => {
  const jh = loadPureScript(agentsJs).JarvisHealth;
  const sha = 'a'.repeat(40);
  const testedAt = '2026-12-30T08:00:00Z';
  const baseUpdates = {
    configured: true,
    currentVersion: '10.5.0',
    storage: { ready: true },
    available: { version: 'v10.5.1', sha },
    staged: { version: 'v10.5.1', sha, testedSha: sha, packageVersion: '10.5.1', schemaVersion: 1, readableFrom: 0, testedAt },
    approved: { version: 'v10.5.1', sha, testedSha: sha, packageVersion: '10.5.1', testedAt, approvedAt: '2026-12-30T08:15:00Z' },
  };

  // Awaiting receipt ("Godkendelse er ikke installation")
  const awaiting = jh.deploymentPresentation({
    ...baseUpdates,
    deployment: { version: 'v10.5.1', sha, status: 'awaiting-receipt', receipt: 'missing' },
  });
  assert.equal(awaiting.status, 'awaiting-receipt');
  assert.equal(awaiting.level, 'yellow');
  assert.match(awaiting.badge, /Afventer installation/);
  assert.match(awaiting.detail, /Godkendelse er ikke installation/);
  assert.equal(awaiting.receiptText, 'Ingen installationskvittering endnu');

  // Tested but unapproved
  const testedOnly = jh.deploymentPresentation({
    ...baseUpdates,
    approved: null,
    deployment: { status: 'unapproved' },
  });
  assert.match(testedOnly.badge, /Testet/);

  // Running version
  const running = jh.deploymentPresentation({
    ...baseUpdates,
    currentVersion: '10.5.1',
    deployment: { version: 'v10.5.1', sha, status: 'running-version', receipt: 'matched', at: '2026-12-30T08:30:00Z' },
  });
  assert.equal(running.level, 'green');
  assert.match(running.badge, /Kørende version/);
  assert.equal(running.receiptText, 'Kvittering verificeret');
  assert.match(running.atText, /dansk tid/);

  // Installed
  const installed = jh.deploymentPresentation({
    ...baseUpdates,
    deployment: { version: 'v10.5.1', sha, status: 'installed', receipt: 'matched' },
  });
  assert.equal(installed.level, 'green');
  assert.match(installed.badge, /Installeret/);

  // Version mismatch
  const mismatch = jh.deploymentPresentation({
    ...baseUpdates,
    deployment: { version: 'v10.5.1', sha, status: 'version-mismatch', receipt: 'different-release' },
  });
  assert.equal(mismatch.level, 'yellow');
  assert.match(mismatch.badge, /Versionsafvigelse/);

  // Failed with reasonCodes
  for (const [code, pattern] of [
    ['BACKUP_FAILED', /Backup/],
    ['ACTIVATION_FAILED', /Aktivering/],
    ['HEALTH_FAILED', /Sundhedstjek/],
    ['ROLLBACK_FAILED', /tilbagerulning/],
    ['INTERRUPTED', /afbrudt/],
    ['UNKNOWN', /Ukendt/],
  ]) {
    const failed = jh.deploymentPresentation({
      ...baseUpdates,
      deployment: { version: 'v10.5.1', sha, status: 'failed', receipt: 'matched', reasonCode: code },
    });
    assert.equal(failed.level, 'red');
    assert.match(failed.badge, /Fejlet installation/);
    assert.match(failed.reasonText, pattern);
    assert.match(failed.detail, /frontend starter ikke privilegerede genforsøg/i);
  }

  // Rolled back & rollback-blocked
  const rolledBack = jh.deploymentPresentation({
    ...baseUpdates,
    deployment: { version: 'v10.5.1', sha, status: 'rolled-back', receipt: 'matched', reasonCode: 'HEALTH_FAILED' },
  });
  assert.equal(rolledBack.level, 'yellow');
  assert.match(rolledBack.badge, /Rollback/);

  const rbBlocked = jh.deploymentPresentation({
    ...baseUpdates,
    deployment: { version: 'v10.5.1', sha, status: 'rollback-blocked', receipt: 'matched', reasonCode: 'ROLLBACK_FAILED' },
  });
  assert.equal(rbBlocked.level, 'red');
  assert.match(rbBlocked.badge, /Tilbagerulning blokeret/);

  // Legacy v10.5.0 payload without deployment field
  const legacy = jh.deploymentPresentation({ ...baseUpdates, deployment: undefined });
  assert.equal(legacy.available, false);
  assert.match(legacy.detail, /Godkendelse er ikke installation/);
});

test('v10.5.1 PR #191 99e419e contract: guarded previousTrack/nextTrack with expectedTrackRef, volumeUp/Down with expectedVolumePct, groupControlBlocked, and outdated-agent', async () => {
  const { document, register } = createMiniDom();
  for (const id of [
    'kiosk-target-row', 'kiosk-boards-row', 'kiosk-presets-row', 'kiosk-style-row',
    'kiosk-header-row', 'kiosk-pages-bar', 'kiosk-tiles-editor', 'kiosk-widget-palette',
    'kiosk-preview-mode-row', 'kiosk-preview-res-row', 'kiosk-preview-scenarios-row',
    'kiosk-preview-sim-banner', 'kiosk-preview-frame', 'kiosk-preview-a11y-status',
    'kiosk-sonos-pill', 'kiosk-sonos-status', 'kiosk-sonos-zones-list',
    'kiosk-devices-pill', 'kiosk-devices-list', 'kiosk-token-notice',
  ]) register(id, 'div');
  register('kiosk-sonos-refresh-btn', 'button');

  const sandbox = {
    URL, URLSearchParams, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON, console,
    structuredClone,
    Event: class { constructor(type) { this.type = type; } },
    document,
    navigator: {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);
  vm.runInNewContext(kioskJs, sandbox);

  const kp = sandbox.JarvisKioskPreview;
  const outdated = kp.normalizeSonosMedia({
    configured: true,
    available: true,
    controlStatus: 'outdated-agent',
    canControl: false,
    zones: [{ entityId: 'media_player.stue', name: 'Stue', state: 'playing', groupCount: 2, groupControlBlocked: true }],
  });
  assert.match(outdated.controlHint, /LAN-agenten/i);
  assert.equal(outdated.zones[0].controlStatus, 'group_blocked');
  assert.equal(outdated.zones[0].controlLabel, 'Gruppe blokeret');
  assert.equal(outdated.zones[0].canToggle, false);

  const posted = [];
  const nextAction = {
    type: 'ha_action',
    domain: 'media_player',
    service: 'media_next_track',
    entityId: 'media_player.kokken',
    expectedTrackRef: 'opaque-ref-30s',
  };
  const volUpAction = {
    type: 'ha_action',
    domain: 'media_player',
    service: 'volume_set',
    entityId: 'media_player.kokken',
    volumeLevel: 0.45,
    expectedVolumePct: 40,
  };
  const snap = {
    v: 1,
    status: { stopped: false, refreshSec: 30 },
    media: {
      configured: true,
      available: true,
      stale: false,
      canControl: true,
      zones: [{
        entityId: 'media_player.kokken',
        name: 'Køkken',
        state: 'playing',
        isPlaying: true,
        mediaArtist: 'DR P3',
        mediaTitle: 'Morgen',
        volumePct: 40,
        canControl: true,
        desiredService: 'media_pause',
        controls: {
          previousTrack: null,
          nextTrack: nextAction,
          volumeUp: volUpAction,
          volumeDown: null,
        },
      }],
    },
    layout: {
      preset: 'custom',
      theme: 'dark',
      columns: 2,
      mediaFocus: true,
      focus: { mode: 'media', pageId: 'home', tileId: 'w-sonos-1' },
      header: [{ type: 'clock', text: '09:00' }],
      pages: [{
        id: 'home',
        title: 'Overblik',
        tiles: [{
          id: 'w-sonos-1',
          type: 'sonos_zone',
          title: 'Køkken',
          value: 'Spiller · Pause',
          sub: 'DR P3 – Morgen',
          level: 'green',
          action: { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' },
          media: { controls: { previousTrack: null, nextTrack: nextAction, volumeUp: volUpAction } },
        }],
      }],
    },
  };

  const controller = sandbox.JarvisAgentsKiosk.create({
    getToken: () => 'owner-tok',
    api: async (url, opts = {}) => {
      if (url === '/api/kiosk/action' && opts.method === 'POST') {
        posted.push(JSON.parse(opts.body));
        return { ok: true, status: 'accepted' };
      }
      if (url.startsWith('/api/kiosk/snapshot')) return snap;
      return {};
    },
    toast: () => {},
    el: sandbox.JarvisApi.el,
    pill: sandbox.JarvisApi.pill,
    byId: id => document.getElementById(id),
  });

  controller.renderKioskController({
    widgetCatalog: [{ type: 'sonos_zone', label: 'Sonos', defaultTitle: 'Sonos', interactive: true }],
    layout: {
      preset: 'custom',
      theme: 'dark',
      columns: 2,
      mediaFocus: true,
      headerWidgets: ['clock'],
      pages: [{ id: 'home', title: 'Overblik', widgets: [{ id: 'w-sonos-1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } }] }],
    },
    devices: [],
  }, snap);

  const frame = document.getElementById('kiosk-preview-frame');
  const flush = () => new Promise(r => setTimeout(r, 15));
  // previousTrack is absent because backend did not supply it; nextTrack is present
  assert.equal(frame.findAll(n => n.tagName === 'BUTTON' && n.dataset.musicHeroTrack === 'previous').length, 0);
  const nextBtn = frame.findAll(n => n.tagName === 'BUTTON' && n.dataset.musicHeroTrack === 'next')[0];
  assert.ok(nextBtn);
  nextBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.deepEqual(posted[0], nextAction, 'must submit supplied nextTrack action verbatim with expectedTrackRef');

  const volUpBtn = frame.findAll(n => n.tagName === 'BUTTON' && n.dataset.musicHeroVol === 'up')[0];
  volUpBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.deepEqual(posted[1], volUpAction, 'must submit supplied volumeUp action verbatim with expectedVolumePct');
});

test('v10.5.1 KUX-01–06: Sonos/HA dropdowns, stale ID preservation, draft-only templates, device switch guard, projected scope isolation, manual focus dismissal, owner dimming, and legacy 2x2 disclosure', async () => {
  const { document, register } = createMiniDom();
  for (const id of [
    'kiosk-target-row', 'kiosk-firmware-banner', 'kiosk-draft-bar', 'kiosk-draft-status',
    'kiosk-section-tabs', 'kiosk-mobile-pane-switch', 'kiosk-design-preview-col', 'kiosk-design-editor-col',
    'kiosk-preview-scope-bar', 'kiosk-preview-mode-row', 'kiosk-preview-res-row', 'kiosk-preview-scenarios-row',
    'kiosk-preview-sim-banner', 'kiosk-preview-frame', 'kiosk-preview-a11y-status',
    'kiosk-pages-bar', 'kiosk-tile-inspector', 'kiosk-tiles-editor', 'kiosk-presets-row',
    'kiosk-style-row', 'kiosk-header-row', 'kiosk-widget-palette', 'kiosk-runtime-status',
    'kiosk-sonos-pill', 'kiosk-sonos-status', 'kiosk-sonos-zones-list',
    'kiosk-owner-home-pill', 'kiosk-owner-home-status', 'kiosk-owner-home-list',
    'kiosk-devices-pill', 'kiosk-devices-list', 'kiosk-token-notice',
    'kiosk-section-design', 'kiosk-section-components', 'kiosk-section-screens', 'kiosk-section-advanced',
  ]) register(id, 'div');
  register('kiosk-layout-save-btn', 'button');
  register('kiosk-layout-cancel-btn', 'button');
  register('kiosk-sonos-refresh-btn', 'button');
  register('kiosk-page-title-input', 'input');
  const arrangementGroup = register('kiosk-page-arrangement', 'div');
  const arrangementButtons = ['auto', 'equal', 'focus'].map(value => {
    const button = document.createElement('button');
    button.dataset.kioskArrangement = value;
    button.closest = selector => selector === '[data-kiosk-arrangement]' ? button : null;
    return button;
  });
  arrangementGroup.append(...arrangementButtons);
  arrangementGroup.querySelectorAll = () => arrangementButtons;

  register('kiosk-media-focus', 'input');

  const confirmCalls = [];
  let confirmResult = true;
  const sandbox = {
    URL, URLSearchParams, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON, console,
    structuredClone,
    confirm: msg => { confirmCalls.push(msg); return confirmResult; },
    Event: class { constructor(type) { this.type = type; } },
    document,
    navigator: {},
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);
  vm.runInNewContext(kioskJs, sandbox);

  const kp = sandbox.JarvisKioskPreview;

  // KUX-01 pure dropdown helpers: Sonos auto + live zones + stale removed ID preserved (never silently retargeted)
  const sonosDD = kp.buildSonosDropdownOptions([
    { entityId: 'media_player.kokken', name: 'Køkken', state: 'playing', stateLabel: 'Spiller' },
    { entityId: 'media_player.stue', name: 'Stue', state: 'unavailable', stateLabel: 'Utilgængelig' },
  ], 'media_player.fjernet_zone');
  assert.equal(sonosDD.options[0].value, '');
  assert.match(sonosDD.options[0].label, /Automatisk/);
  assert.equal(sonosDD.isStaleSelection, true);
  assert.equal(sonosDD.options.at(-1).value, 'media_player.fjernet_zone');
  assert.match(sonosDD.options.at(-1).label, /Utilgængelig \/ fjernet/);

  // KUX-01 HA dropdown: category -> entity -> supported action + stale ID preserved
  const haDD = kp.buildHomeTargetDropdown({
    targets: [
      { entityId: 'light.stue', domain: 'light', name: 'Stue Loft', state: 'on', label: 'Tændt', brightnessPct: 70, canControl: true },
      { entityId: 'scene.hygge', domain: 'scene', name: 'Hygge', state: 'ready', label: 'Klar', canControl: true },
    ],
  }, { domain: 'light', service: 'toggle', entityId: 'light.fjernet' });
  assert.equal(haDD.isStaleEntity, true);
  assert.equal(haDD.actionOptions[0].value, 'toggle');
  assert.equal(haDD.entityOptions.some(o => o.value === 'light.stue' && /70%/.test(o.label)), true);

  // KUX-04 strict projected device preview: device WITHOUT read:media must NOT leak owner media metadata or auto-focus
  const devNoMediaSnap = {
    device: { id: 'dev-no-media', name: 'Gang', scopes: ['read:snapshot', 'act:smarthome'] },
    status: { stopped: false },
    media: {
      configured: true,
      available: true,
      stale: false,
      canControl: true,
      zones: [{ entityId: 'media_player.kokken', name: 'Køkken', state: 'playing', mediaArtist: 'Secret Artist', mediaTitle: 'Secret Track', volumePct: 40, canControl: true }],
    },
    layout: {
      pages: [{
        id: 'home',
        title: 'Overblik',
        tiles: [{ id: 'w-s1', type: 'sonos_zone', title: 'Køkken', value: 'Spiller', sub: '', level: 'green', media: { state: 'playing' }, action: null }],
      }],
    },
  };
  const projNoMedia = kp.resolveDynamicPreview({
    layout: { mediaFocus: true, pages: [{ id: 'home', title: 'Overblik', widgets: [{ id: 'w-s1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } }] }] },
    preview: devNoMediaSnap,
    requestedMode: 'auto',
  });
  assert.equal(projNoMedia.effectiveMode, 'overview', 'device lacking read:media must not auto-focus music');
  assert.equal(projNoMedia.focusMusic.metadataHiddenByScope, true);
  assert.equal(projNoMedia.focusMusic.nowPlaying, '', 'owner artist/title must never leak into device preview without read:media');

  // KUX-04 manual dismissal prevents repeated auto-focus until playback changes
  const playingDevSnap = {
    device: { id: 'dev-media', name: 'Køkken 4"', scopes: ['read:snapshot', 'read:media', 'act:smarthome'] },
    status: { stopped: false },
    media: { configured: true, available: true, stale: false, zones: [] },
    layout: {
      focus: { mode: 'media', pageId: 'home', tileId: 'w-s1' },
      pages: [{
        id: 'home',
        title: 'Overblik',
        tiles: [{ id: 'w-s1', type: 'sonos_zone', title: 'Køkken', value: 'Spiller · Pause', sub: 'DR P3 – Morgen', level: 'green', media: { state: 'playing', volumePct: 35 } }],
      }],
    },
  };
  const focused = kp.resolveDynamicPreview({
    layout: { mediaFocus: true, pages: [{ id: 'home', title: 'Overblik', widgets: [{ id: 'w-s1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } }] }] },
    preview: playingDevSnap,
    requestedMode: 'auto',
  });
  assert.equal(focused.effectiveMode, 'music');
  const afterDismiss = kp.resolveDynamicPreview({
    layout: { mediaFocus: true, pages: [{ id: 'home', title: 'Overblik', widgets: [{ id: 'w-s1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } }] }] },
    preview: playingDevSnap,
    requestedMode: 'auto',
    dismissedFocusKey: focused.focusSessionKey,
  });
  assert.equal(afterDismiss.effectiveMode, 'overview', 'dismissed focus session must stay in overview until playback changes');

  // KUX-06 legacy 2x2 firmware compatibility warning
  const compat5 = kp.assessFirmwareCompatibility({
    mediaFocus: true,
    pages: [{ id: 'p1', title: 'Overblik', widgets: Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, type: 'clock_weather', title: `F${i}`, config: {} })) }],
  }, devNoMediaSnap);
  assert.equal(compat5.mode, 'legacy-2x2');
  assert.equal(compat5.hasOverflowTiles, true);
  assert.match(compat5.message, /Felt 5–6/);
  const desiredLayout = { columns: 3, pages: [{ arrangement: 'focus', widgets: [] }] };
  const report = { state: 'reported', observedAt: new Date().toISOString(), generation: 'dynamic', version: '10.5.1-dynamic', dynamicLayout: true, adaptiveLayout: false };
  const reported = fw => ({ device: { firmwareCapabilities: fw } });
  assert.equal(compat5.badge, 'Firmware ikke identificeret');
  assert.equal(kp.assessFirmwareCompatibility(desiredLayout, reported(report)).needsUpgrade, true);
  const adaptive = { ...report, generation: 'lvgl2', version: '2.0-layout-dev', profile: '480x320', adaptiveLayout: true };
  assert.equal(kp.assessFirmwareCompatibility(desiredLayout, reported(adaptive)).needsUpgrade, false);
  const stale = kp.assessFirmwareCompatibility(desiredLayout, reported({ ...adaptive, observedAt: '2020-01-01T00:00:00Z' }));
  assert.equal(stale.mode, 'legacy-2x2');
  assert.equal(stale.badge, 'Firmwaremelding forældet');


  // Mounted Designer DOM: draft-only starter template, cancel, design click = 0 physical writes, out-of-order device switch, owner dimming action
  const apiCalls = [];
  let resolveSlowDeviceA;
  const dimUpAction = { type: 'ha_action', domain: 'light', service: 'turn_on', entityId: 'light.stue', brightnessPct: 80, expectedBrightnessPct: 70 };
  const makeSnap = (devId, title) => ({
    device: { id: devId, name: title, scopes: ['read:snapshot', 'read:media', 'act:smarthome'] },
    status: { stopped: false },
    media: {
      configured: true,
      available: true,
      stale: false,
      canControl: true,
      zones: [{ entityId: 'media_player.kokken', name: 'Køkken', state: 'playing', stateLabel: 'Spiller', isPlaying: true, canControl: true }],
    },
    home: {
      configured: true,
      available: true,
      stale: false,
      agentVersion: '1.2.0',
      homeControlRevision: 4,
      lightBrightnessControl: true,
      controlStatus: 'ready',
      targets: [{
        entityId: 'light.stue',
        domain: 'light',
        name: 'Stue Loft',
        state: 'on',
        label: 'Tændt',
        brightnessPct: 70,
        desiredService: 'turn_off',
        canControl: true,
        controls: { brightnessUp: dimUpAction, brightnessDown: { ...dimUpAction, brightnessPct: 60 } },
      }],
    },
    layout: {
      header: [{ type: 'clock', text: '10:00' }],
      pages: [{
        id: 'home',
        title,
        tiles: [{ id: 'w-s1', type: 'sonos_zone', title: 'Køkken', value: 'Spiller · Pause', sub: 'DR P3', level: 'green', media: { state: 'playing' }, action: { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' } }],
      }],
    },
  });

  const controller = sandbox.JarvisAgentsKiosk.create({
    getToken: () => 'owner-tok',
    api: async (url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      apiCalls.push({ url, method: opts.method || 'GET', body });
      if (url === '/api/kiosk/snapshot?deviceId=dev-a') {
        return await new Promise(r => { resolveSlowDeviceA = () => r(makeSnap('dev-a', 'Sen A')); });
      }
      if (url === '/api/kiosk/snapshot?deviceId=dev-b') return makeSnap('dev-b', 'Hurtig B');
      if (url.startsWith('/api/kiosk/snapshot')) return makeSnap('owner-preview', 'Standard');
      if (url === '/api/kiosk/action' && opts.method === 'POST') return { ok: true, status: 'accepted' };
      return {};
    },
    toast: () => {},
    el: sandbox.JarvisApi.el,
    pill: sandbox.JarvisApi.pill,
    byId: id => document.getElementById(id),
  });

  const baseLayout = {
    preset: 'custom',
    theme: 'dark',
    columns: 2,
    mediaFocus: false,
    refreshSeconds: 30,
    nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
    headerWidgets: ['clock'],
    pages: [{ id: 'home', title: 'Overblik', widgets: [{ id: 'w-s1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } }] }],
  };
  controller.renderKioskController({
    widgetCatalog: [
      { type: 'sonos_zone', label: 'Sonos', defaultTitle: 'Sonos' },
      { type: 'ha_action', label: 'Hjem-knap', defaultTitle: 'Lys' },
      { type: 'clock_weather', label: 'Ur & Vejr', defaultTitle: 'Ur & Vejr' },
    ],
    layout: baseLayout,
    devices: [
      { id: 'dev-a', name: 'Entré', scopes: ['read:snapshot', 'read:media'], hasLayoutOverride: false },
      { id: 'dev-b', name: 'Køkken', scopes: ['read:snapshot', 'act:smarthome'], hasLayoutOverride: false },
    ],
  }, makeSnap('owner-preview', 'Standard'));

  const flush = () => new Promise(r => setTimeout(r, 15));

  // Design preview tile click selects tile and fires ZERO physical POSTs (KUX-04)
  const previewTile = document.getElementById('kiosk-preview-frame').findAll(n => n.dataset.previewTileId === 'w-s1')[0];
  assert.ok(previewTile);
  previewTile.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(apiCalls.filter(c => c.url === '/api/kiosk/action').length, 0, 'clicking preview tile in Designer must never execute physical action');

  // LVGL arrangement changes are draft-only and the selected control follows Cancel.
  arrangementGroup.dispatchEvent({ type: 'click', target: arrangementButtons[2] });
  assert.equal(arrangementButtons[2].getAttribute('aria-pressed'), 'true');
  assert.equal(apiCalls.filter(c => c.method === 'POST').length, 0);
  assert.match(document.getElementById('kiosk-draft-status').textContent, /Ikke-gemte ændringer/);
  document.getElementById('kiosk-layout-cancel-btn').dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(arrangementButtons[0].getAttribute('aria-pressed'), 'true');
  assert.equal(arrangementButtons[2].getAttribute('aria-pressed'), 'false');

  // Starter template opens as draft ONLY (zero POST) and Cancel restores prior layout (KUX-03)
  const tplBtn = document.getElementById('kiosk-presets-row').findAll(n => n.dataset.starterTemplate === 'minimal')[0];
  tplBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(apiCalls.filter(c => c.url === '/api/config/center/kiosk/layout').length, 0, 'starter template must never auto-POST');
  assert.match(document.getElementById('kiosk-draft-status').textContent, /Ikke-gemte ændringer/);

  // Switching device while dirty prompts confirm; canceling preserves draft
  confirmResult = false;
  const devABtn = document.getElementById('kiosk-target-row').findAll(n => n.dataset.kioskTarget === 'dev-a')[0];
  devABtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(confirmCalls.length, 1);
  assert.match(document.getElementById('kiosk-draft-status').textContent, /Ikke-gemte ændringer/);

  // Cancel button restores saved layout cleanly
  document.getElementById('kiosk-layout-cancel-btn').dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(document.getElementById('kiosk-draft-status').textContent, 'Layout gemt');

  // Out-of-order response guard when rapidly switching dev-a -> dev-b (KUX-03)
  confirmResult = true;
  document.getElementById('kiosk-target-row').findAll(n => n.dataset.kioskTarget === 'dev-a')[0].dispatchEvent(new sandbox.Event('click'));
  document.getElementById('kiosk-target-row').findAll(n => n.dataset.kioskTarget === 'dev-b')[0].dispatchEvent(new sandbox.Event('click'));
  await flush();
  resolveSlowDeviceA?.();
  await flush();
  assert.match(document.getElementById('kiosk-preview-scope-bar').allText(), /Køkken/, 'late response from dev-a must not overwrite dev-b');

  // Owner live dimming button sends full supplied brightnessUp action verbatim with expectedBrightnessPct (KUX-05)
  const dimUpBtn = document.getElementById('kiosk-owner-home-list').findAll(n => n.dataset.ownerHomeDim === 'up')[0];
  assert.ok(dimUpBtn);
  dimUpBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.deepEqual(apiCalls.find(c => c.url === '/api/kiosk/action').body, dimUpAction);
});

test('v10.5.1 iPhone Safari mobile navigation CSS & app.js scroll/history invariants', () => {
  const bodyRule = stylesCss.match(/body\s*\{[^}]*\}/)?.[0] || '';
  assert.doesNotMatch(bodyRule, /overflow-x\s*:\s*clip/, 'body must not clip mobile shell on iOS Safari');
  assert.match(layoutCss, /@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?html,\s*body\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/s);
  assert.match(layoutCss, /@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?\.app-shell\s*\{[^}]*position:\s*fixed[^}]*top:\s*0[^}]*height:\s*100dvh[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
  assert.doesNotMatch(layoutCss, /@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?\.app-shell\s*\{[^}]*inset:\s*0/s, 'inset: 0 stretches .app-shell behind iOS Safari bottom toolbar');
  assert.match(layoutCss, /@media\s*\(max-width:\s*767px\)\s*\{[\s\S]*?\.main-content\s*\{[^}]*overflow-y:\s*auto[^}]*-webkit-overflow-scrolling:\s*touch/s);
  assert.match(layoutCss, /\.mobile-nav\s*\{[^}]*flex:\s*0 0 auto[^}]*env\(safe-area-inset-bottom/s);
  assert.doesNotMatch(layoutCss, /\.mobile-nav\s*\{[^}]*will-change:\s*transform/s, 'will-change: transform on mobile-nav causes iOS Safari disappearances');
  assert.match(appJs, /viewScrollPositions/);
  assert.match(appJs, /mainEl\.scrollTop/);
});

test('KUX-04: projection is matched by page, field and type; missing scope fails closed', () => {
  const kp = loadPureScript(kioskJs).JarvisKioskPreview;
  const layout = { mediaFocus: true, pages: [{ id: 'new-page', widgets: [
    { id: 'same', type: 'sonos_zone' }, { id: 'light', type: 'ha_action' },
  ] }] };
  const old = { id: 'old-page', tiles: [
    { id: 'same', type: 'sonos_zone', sub: 'Wrong page', media: { state: 'playing' } },
    { id: 'light', type: 'ha_action', value: 'Tændt', action: { type: 'ha_action' } },
  ] };
  const snap = { device: { id: 'dev' }, layout: {
    pages: [old], focus: { mode: 'media', pageId: 'old-page', tileId: 'same' },
  } };
  const result = kp.resolveDynamicPreview({ layout, preview: snap });
  assert.equal(result.effectiveMode, 'overview');
  assert.equal(result.hasMediaScope, false);
  assert.equal(result.hasSmartHomeScope, false);
  assert.equal(result.focusMusic, null);
  assert.equal(result.tiles[0].value, '—');
  assert.equal(result.homeTiles[0].action, null);
  const mismatch = kp.resolvePreviewTiles([{ id: 'same', type: 'sonos_zone' }],
    [{ id: 'same', type: 'ha_action', value: 'Wrong type', action: {} }]);
  assert.equal(mismatch.tiles[0].value, '—');
  assert.equal(mismatch.tiles[0].action, null);
});

test('LVGL 2 source download uses real API blob mode, explicit profile, and discards late response after logout', async () => {
  const { document, register } = createMiniDom();
  const btn320 = register('kiosk-lvgl2-320-btn', 'button');
  const btn480 = register('kiosk-lvgl2-480-btn', 'button');
  document.body = document.createElement('body');
  const requests = [], downloads = [], revocations = [], timers = [], toasts = [];
  let delayed;
  class FixtureURL extends URL {
    static createObjectURL(blob) { assert.equal(blob.type, 'application/zip'); return 'blob:fixture'; }
    static revokeObjectURL(url) { revocations.push(url); }
  }
  const sandbox = { document, URL: FixtureURL, URLSearchParams, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON,
    structuredClone, setTimeout: fn => timers.push(fn),
    fetch: async (url, opts) => {
      requests.push({ url, opts });
      if (url.includes('480x480')) return new Promise(resolve => { delayed = resolve; });
      return new Response('PKfixture', { headers: { 'Content-Type': 'application/zip' } });
    },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(apiJs, sandbox);
  vm.runInNewContext(kioskJs, sandbox);
  sandbox.JarvisApi.setToken('fixture-owner-token');
  const controller = sandbox.JarvisAgentsKiosk.create({
    getToken: sandbox.JarvisApi.getToken, api: sandbox.JarvisApi.api, toast: text => toasts.push(text),
    el: (tag, props) => {
      const node = sandbox.JarvisApi.el(tag, props);
      if (tag === 'a') {
        node.click = () => downloads.push({ href: props.href, filename: props.download });
        node.remove = () => {};
      }
      return node;
    },
    pill: sandbox.JarvisApi.pill, byId: id => document.getElementById(id),
  });
  const flush = () => new Promise(resolve => setTimeout(resolve, 20));
  btn320.dispatchEvent({ type:'click' });
  await flush();
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /format=lvgl2&profile=480x320/);
  assert.equal(requests[0].opts.headers.Authorization, 'Bearer fixture-owner-token');
  assert.equal(requests[0].opts.credentials, 'same-origin');
  assert.equal(requests[0].opts.responseType, undefined, 'blob flag handled internally, not passed to fetch');
  assert.deepEqual(downloads, [{ href:'blob:fixture', filename:'astinus-lvgl2-480x320.zip' }]);
  assert.equal(btn320.disabled, false);
  timers.forEach(fn => fn());
  assert.deepEqual(revocations, ['blob:fixture']);
  btn480.dispatchEvent({ type:'click' });
  assert.equal(btn480.disabled, true);
  sandbox.JarvisApi.setToken('');
  controller.clearKioskState();
  delayed(new Response('PKlate', { headers:{'Content-Type':'application/zip'} }));
  await flush();
  assert.equal(downloads.length, 1, 'late response after logout must not download');
  assert.equal(btn480.disabled, false);
  assert.deepEqual(toasts, []);
});

test('LVGL detail preview follows roomy card geometry and falls back on legacy, simulated or invalid rows', () => {
  const kp = loadPureScript(kioskJs).JarvisKioskPreview;
  const tile = {type:'transit_next',detail:{kind:'list',rows:['5C 12:00','S 12:04','1A 12:05','extra']}};
  const geometry = {count:1,cols:2,focus:false,index:0,landscape:true,supported:true};
  assert.deepEqual(Array.from(kp.overviewDetailRows(tile,geometry)),tile.detail.rows.slice(0,3));
  assert.equal(kp.overviewDetailRows(tile,{...geometry,count:4}).length,0);
  assert.equal(kp.overviewDetailRows(tile,{...geometry,supported:false}).length,0);
  assert.equal(kp.overviewDetailRows({...tile,simulated:true},geometry).length,0);
  assert.equal(kp.overviewDetailRows({...tile,detail:{kind:'list',rows:['bad\nline','single']}},geometry).length,0);
});
