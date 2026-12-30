import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildKioskSnapshot,
  executeKioskAction,
  extractKioskMediaZones,
  normalizeKioskLayout,
} from '../kiosk-controller.mjs';
import { createLanAgentServer } from '../../jarvis-lan-agent/server.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const publicDir = join(root, 'public');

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
      for (const fn of this.listeners.get(event.type) || []) fn(event);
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
    findButtons(predicate) {
      const out = [];
      const walk = node => {
        if (node instanceof FakeEl) {
          if (node.tagName === 'BUTTON' && predicate(node)) out.push(node);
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

test('LAN agent GET /home/state forwards safe media_player playback attributes and POST /home/action supports explicit Play/Pause with domain check', async t => {
  const readToken = 'r'.repeat(40);
  const writeToken = 'w'.repeat(40);
  const haCalls = [];
  const server = createLanAgentServer({
    readToken,
    writeToken,
    homeAssistantUrl: 'http://192.168.1.50:8123',
    homeAssistantToken: 'ha-secret-token',
    allowHomeWrites: true,
    allowedEntityIds: ['media_player.kokken', 'media_player.stue', 'lock.front_door'],
    fetcher: async (url, init = {}) => {
      const href = String(url);
      if (href.endsWith('/api/states')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              entity_id: 'media_player.kokken',
              state: 'playing',
              last_changed: '2026-12-29T19:00:00Z',
              attributes: {
                friendly_name: 'Køkken',
                media_title: 'Eftermiddag',
                media_artist: 'DR P3',
                media_album_name: 'Live Radio',
                source: 'DR P3',
                volume_level: 0.35,
                group_members: ['media_player.kokken', 'media_player.stue', 'lock.invalid_injected'],
              },
            },
            {
              entity_id: 'media_player.stue',
              state: 'paused',
              last_changed: '2026-12-29T18:55:00Z',
              attributes: {
                friendly_name: 'Stue',
                media_title: 'Clocks',
                media_artist: 'Coldplay',
                volume_level: 0.2,
              },
            },
          ],
        };
      }
      haCalls.push({ href, body: JSON.parse(init.body || '{}') });
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  const stateRes = await fetch(`http://127.0.0.1:${port}/home/state`, {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  assert.equal(stateRes.status, 200);
  const stateJson = await stateRes.json();
  assert.equal(stateJson.configured, true);
  const kokken = stateJson.entities.find(e => e.entityId === 'media_player.kokken');
  assert.equal(kokken.mediaTitle, 'Eftermiddag');
  assert.equal(kokken.mediaArtist, 'DR P3');
  assert.equal(kokken.mediaAlbum, 'Live Radio');
  assert.equal(kokken.source, 'DR P3');
  assert.equal(kokken.volumeLevel, 0.35);
  assert.deepEqual(kokken.groupMembers, ['media_player.kokken', 'media_player.stue']);

  // Accept camelCase entityId for media_pause
  const pauseRes = await fetch(`http://127.0.0.1:${port}/home/action`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${writeToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' }),
  });
  assert.equal(pauseRes.status, 200);

  // Accept snake_case entity_id for media_play
  const playRes = await fetch(`http://127.0.0.1:${port}/home/action`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${writeToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: 'media_player', service: 'media_play', entity_id: 'media_player.stue' }),
  });
  assert.equal(playRes.status, 200);
  assert.equal(haCalls.length, 2);
  assert.match(haCalls[0].href, /\/api\/services\/media_player\/media_pause$/);
  assert.deepEqual(haCalls[0].body, { entity_id: 'media_player.kokken' });
  assert.match(haCalls[1].href, /\/api\/services\/media_player\/media_play$/);
  assert.deepEqual(haCalls[1].body, { entity_id: 'media_player.stue' });

  // Reject domain/entity mismatch (media_player targeting lock.front_door)
  const forgedRes = await fetch(`http://127.0.0.1:${port}/home/action`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${writeToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: 'media_player', service: 'media_pause', entityId: 'lock.front_door' }),
  });
  assert.equal(forgedRes.status, 403);
});

test('kiosk-controller sonos_zone snapshot projection, compact byte budget, empty-queue safety, scopes, and explicit media_play/media_pause actions', async () => {
  const now = new Date('2026-12-29T19:00:00Z');
  const homeState = {
    configured: true,
    observedAt: '2026-12-29T18:59:45Z',
    entities: [
      {
        entityId: 'media_player.sovevaerelse',
        domain: 'media_player',
        state: 'idle',
        friendlyName: 'Soveværelse',
        mediaTitle: null,
        mediaArtist: null,
        source: null,
        volumeLevel: 0.15,
        groupMembers: [],
      },
      {
        entityId: 'media_player.stue',
        domain: 'media_player',
        state: 'paused',
        friendlyName: 'Stue',
        mediaTitle: 'Clocks',
        mediaArtist: 'Coldplay',
        source: 'Spotify',
        volumeLevel: 0.28,
        groupMembers: [],
      },
      {
        entityId: 'media_player.kokken',
        domain: 'media_player',
        state: 'playing',
        friendlyName: 'Køkken',
        mediaTitle: 'Eftermiddag',
        mediaArtist: 'DR P3',
        source: 'DR P3',
        volumeLevel: 0.4,
        groupMembers: ['media_player.kokken', 'media_player.alrum'],
      },
    ],
  };

  const media = extractKioskMediaZones(homeState, now);
  assert.equal(media.stale, false);
  assert.deepEqual(media.zones.map(z => z.entityId), [
    'media_player.kokken',
    'media_player.stue',
    'media_player.sovevaerelse',
  ]);
  assert.equal(media.zones[0].desiredService, 'media_pause');
  assert.equal(media.zones[0].nowPlaying, 'DR P3 – Eftermiddag');
  assert.equal(media.zones[0].groupCount, 2);
  assert.equal(media.zones[1].desiredService, 'media_play');
  assert.equal(media.zones[2].desiredService, null, 'idle player with empty queue must never offer autoplay');

  // Stale detection (> 120s)
  const staleMedia = extractKioskMediaZones({ ...homeState, observedAt: '2026-12-29T18:50:00Z' }, now);
  assert.equal(staleMedia.stale, true);

  const layout = normalizeKioskLayout({
    preset: 'custom',
    theme: 'dark',
    columns: 2,
    pages: [
      {
        id: 'music',
        title: 'Musik',
        widgets: [
          { id: 'w-auto', type: 'sonos_zone', title: 'Sonos', config: {} },
          { id: 'w-stue', type: 'sonos_zone', title: 'Stue', config: { entityId: 'media_player.stue' } },
          { id: 'w-idle', type: 'sonos_zone', title: 'Soveværelse', config: { entityId: 'media_player.sovevaerelse' } },
        ],
      },
    ],
  }, { strict: true });

  const getHomeControl = async () => ({ explicitHomeWriteAllowlist: true, allowHomeWrites: true, writeConfigured: true,
    allowedEntityIds: ['media_player.kokken', 'media_player.stue','media_player.alrum'] });
  const snap = await buildKioskSnapshot({
    getHomeControl,
    layout,
    device: { id: 'dev-1', name: 'Køkken 4"', scopes: ['read:snapshot', 'read:media', 'act:smarthome'] },
    getHomeState: async () => homeState,
    includeMedia: true,
    now,
  });

  assert.ok(Buffer.byteLength(JSON.stringify(snap), 'utf8') < 6144, 'kiosk snapshot with Sonos zones must stay compact (< 6 KB)');
  const [autoTile, stueTile, idleTile] = snap.layout.pages[0].tiles;
  assert.equal(autoTile.title, 'Køkken (+1)');
  assert.equal(autoTile.value, 'Spiller · Pause');
  assert.equal(autoTile.sub, 'DR P3 – Eftermiddag');
  assert.equal(autoTile.level, 'green');
  assert.deepEqual(autoTile.action, { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' });

  assert.equal(stueTile.value, 'På pause · Afspil');
  assert.equal(stueTile.sub, 'Coldplay – Clocks');
  assert.deepEqual(stueTile.action, { type: 'ha_action', domain: 'media_player', service: 'media_play', entityId: 'media_player.stue' });

  assert.equal(idleTile.sub, 'Vælg musik på telefonen');
  assert.equal(idleTile.action, null);

  // Selected read-only device preview has no private title, but owner inventory stays available.
  const roSnap = await buildKioskSnapshot({
    layout,
    device: { id: 'dev-ro', name: 'Entré', scopes: ['read:snapshot'] },
    getHomeState: async () => homeState,
    includeMedia: true,
    now,
  });
  assert.equal(roSnap.layout.pages[0].tiles[0].action, null);
  assert.equal(roSnap.media.canControl, false);
  assert.doesNotMatch(JSON.stringify(roSnap.layout),/Coldplay|Eftermiddag|Clocks/);
  assert.match(JSON.stringify(roSnap.media),/Eftermiddag/);
  const noOptInFocus = await buildKioskSnapshot({layout:{...layout,mediaFocus:true},
    device:{id:'shared',scopes:['read:snapshot']}, getHomeState:async()=>homeState,includeMedia:true,now});
  assert.equal(noOptInFocus.layout.focus,undefined);
  assert.doesNotMatch(JSON.stringify(noOptInFocus.layout),/Eftermiddag/);

  const sharedSnap=await buildKioskSnapshot({layout,device:{id:'shared',name:'Entré',scopes:['read:snapshot']},
    getHomeState:async()=>homeState,includeMedia:false,now});
  assert.equal(sharedSnap.media,undefined);
  assert.doesNotMatch(JSON.stringify(sharedSnap),/Coldplay|Eftermiddag|Clocks/);
  const opted = await buildKioskSnapshot({layout:{...layout,mediaFocus:true},
    device:{id:'shared',name:'Entré',scopes:['read:snapshot','read:media','act:smarthome']},
    getHomeControl,getHomeState:async()=>homeState,now});
  assert.equal(opted.media,undefined,'never return full inventory to a device');
  assert.equal(opted.layout.pages[0].tiles[0].sub,'DR P3 – Eftermiddag');
  assert.doesNotMatch(JSON.stringify(opted),/Spotify|Live Radio/);
  assert.deepEqual(opted.layout.focus,{mode:'media',pageId:'music',tileId:'w-auto'});
  const oldAgent = await buildKioskSnapshot({layout,device:{scopes:['read:snapshot','act:smarthome','read:media']},
    getHomeState:async()=>homeState,now});
  assert.equal(oldAgent.layout.pages[0].tiles[0].action,null);
  const staleOpted = await buildKioskSnapshot({layout:{...layout,mediaFocus:true},
    device:{scopes:['read:snapshot','read:media','act:smarthome']},
    getHomeControl,getHomeState:async()=>({...homeState,observedAt:null}),now});
  assert.equal(staleOpted.layout.focus,undefined);
  assert.doesNotMatch(JSON.stringify(staleOpted),/Coldplay|Eftermiddag|Clocks/);
  assert.equal(staleOpted.layout.pages[0].tiles[0].action,null);
  // Stopped state suppresses action
  const stoppedSnap = await buildKioskSnapshot({
    layout,
    device: { id: 'dev-1', name: 'Køkken 4"', scopes: ['read:snapshot', 'act:smarthome'] },
    stopped: true,
    getHomeState: async () => homeState,
    includeMedia: true,
    now,
  });
  assert.equal(stoppedSnap.layout.pages[0].tiles[0].value, 'Stoppet');
  assert.equal(stoppedSnap.layout.pages[0].tiles[0].action, null);

  // executeKioskAction: explicit media_pause works, domain mismatch rejected
  let seenCall = null;
  const res = await executeKioskAction({
    device: { id: 'dev-1', name: 'Køkken 4"', scopes: ['read:snapshot', 'act:smarthome'] },
    action: { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' },
    handlers: { homeAssistantAction: async args => { seenCall = args; return { ok: true }; } },
  });
  assert.equal(res.ok, true);
  assert.match(res.message, /Pause sendt til media_player\.kokken/);
  assert.deepEqual(seenCall, { domain: 'media_player', service: 'media_pause', entity_id: 'media_player.kokken' });

  await assert.rejects(
    () => executeKioskAction({
      device: { id: 'dev-1', name: 'Køkken 4"', scopes: ['read:snapshot', 'act:smarthome'] },
      action: { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'light.stue' },
      handlers: { homeAssistantAction: async () => ({ ok: true }) },
    }),
    err => err.status === 403,
  );
});

test('agents-kiosk.js Sonos zones DOM flow: renders Now Playing, Play/Pause POST + readback, interactive preview tile, pin to screen, simulation guard, and logout clear', async () => {
  const apiJs = await readFile(join(publicDir, 'api.js'), 'utf8');
  const kioskJs = await readFile(join(publicDir, 'agents-kiosk.js'), 'utf8');
  const { document, register } = createMiniDom();

  for (const id of [
    'kiosk-target-row', 'kiosk-presets-row', 'kiosk-style-row', 'kiosk-header-row',
    'kiosk-refresh-sec', 'kiosk-night-start', 'kiosk-night-end', 'kiosk-night-bright', 'kiosk-night-enabled',
    'kiosk-pages-bar', 'kiosk-page-title-input', 'kiosk-tiles-editor', 'kiosk-widget-palette', 'kiosk-boards-row',
    'kiosk-layout-save-btn', 'kiosk-esphome-btn', 'kiosk-esphome-box', 'kiosk-esphome-pre',
    'kiosk-esphome-filename', 'kiosk-esphome-close-btn', 'kiosk-esphome-copy-btn',
    'kiosk-sonos-panel', 'kiosk-sonos-pill', 'kiosk-sonos-refresh-btn', 'kiosk-sonos-status', 'kiosk-sonos-zones-list',
    'kiosk-preview-res-row', 'kiosk-preview-scenarios-row', 'kiosk-preview-sim-banner',
    'kiosk-preview-frame', 'kiosk-preview-a11y-status',
    'kiosk-device-form', 'kiosk-device-name', 'kiosk-device-submit', 'kiosk-scope-smarthome',
    'kiosk-scope-tasks', 'kiosk-scope-playbooks', 'kiosk-token-notice', 'kiosk-devices-pill', 'kiosk-devices-list',
  ]) {
    register(id, id.endsWith('-btn') || id.endsWith('-submit') ? 'button' : 'div');
  }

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
  assert.equal(kp.normalizeSonosMedia(null).status, 'not_configured');
  assert.equal(kp.normalizeSonosMedia({ configured: true, available: false }).status, 'unavailable');
  assert.equal(kp.normalizeSonosMedia({ configured: true, available: true, stale: true, zones: [] }).status, 'stale');
  assert.equal(kp.normalizeSonosMedia({ configured: true, available: true, zones: [] }).status, 'empty');

  let kokkenPlaying = true;
  const apiCalls = [];
  const toasts = [];
  const buildSnapshot = () => ({
    v: 1,
    ts: '2026-12-29T19:00:00Z',
    status: { stopped: false, refreshSec: 30 },
    media: {
      configured: true,
      available: true,
      observedAt: '2026-12-29T19:00:00Z',
      stale: false,
      canControl: true,
      zones: [
        {
          entityId: 'media_player.kokken',
          name: 'Køkken',
          state: kokkenPlaying ? 'playing' : 'paused',
          stateLabel: kokkenPlaying ? 'Spiller' : 'På pause',
          isPlaying: kokkenPlaying,
          nowPlaying: 'DR P3 – Eftermiddag',
          groupCount: 2,
          volumePct: 35,
          desiredService: kokkenPlaying ? 'media_pause' : 'media_play',
        },
        {
          entityId: 'media_player.sovevaerelse',
          name: 'Soveværelse',
          state: 'idle',
          stateLabel: 'Inaktiv',
          isPlaying: false,
          nowPlaying: '',
          groupCount: 0,
          volumePct: 15,
          desiredService: null,
        },
      ],
    },
    layout: {
      preset: 'custom',
      theme: 'dark',
      columns: 2,
      header: [{ type: 'clock', text: '20:00' }],
      pages: [
        {
          id: 'home',
          title: 'Overblik',
          tiles: [
            {
              id: 'w-sonos-1',
              type: 'sonos_zone',
              title: 'Køkken (+1)',
              value: kokkenPlaying ? 'Spiller · Pause' : 'På pause · Afspil',
              sub: 'DR P3 – Eftermiddag',
              level: kokkenPlaying ? 'green' : 'amber',
              action: {
                type: 'ha_action',
                domain: 'media_player',
                service: kokkenPlaying ? 'media_pause' : 'media_play',
                entityId: 'media_player.kokken',
              },
            },
          ],
        },
      ],
    },
  });

  let sessionToken = 'owner-1';
  let pendingRead = null;
  const controller = sandbox.JarvisAgentsKiosk.create({
    getToken:()=>sessionToken,
    api: async (url, opts = {}) => {
      apiCalls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
      if (url === '/api/kiosk/action' && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        if (body.service === 'media_pause') kokkenPlaying = false;
        if (body.service === 'media_play') kokkenPlaying = true;
        return { ok: true, message: body.service === 'media_pause' ? 'Pause sendt til media_player.kokken.' : 'Afspilning sendt til media_player.kokken.' };
      }
      if (url.startsWith('/api/kiosk/snapshot')) return pendingRead || buildSnapshot();
      return {};
    },
    toast: msg => toasts.push(msg),
    el: sandbox.JarvisApi.el,
    pill: sandbox.JarvisApi.pill,
    byId: id => document.getElementById(id),
  });

  controller.renderKioskController({
    widgetCatalog: [
      { type: 'sonos_zone', label: 'Sonos / Musik (HA)', defaultTitle: 'Sonos', interactive: true, targetHint: 'HA media_player entity_id' },
    ],
    layout: {
      preset: 'custom',
      theme: 'dark',
      columns: 2,
      refreshSeconds: 30,
      nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
      headerWidgets: ['clock'],
      pages: [{ id: 'home', title: 'Overblik', widgets: [{ id: 'w-sonos-1', type: 'sonos_zone', title: 'Sonos', config: { entityId: 'media_player.kokken' } }] }],
    },
    devices: [],
  }, buildSnapshot());

  const zonesList = document.getElementById('kiosk-sonos-zones-list');
  const previewFrame = document.getElementById('kiosk-preview-frame');
  const pillEl = document.getElementById('kiosk-sonos-pill');
  const flush = () => new Promise(r => setTimeout(r, 15));

  assert.equal(pillEl.textContent, '1 spiller · 2 zoner');
  assert.match(zonesList.allText(), /DR P3 – Eftermiddag/);
  assert.match(zonesList.allText(), /Vælg musik på telefonen/);

  // Idle zone button is disabled (never autoplays empty queue)
  const idleBtn = zonesList.findButtons(b => b.dataset.sonosToggle === 'media_player.sovevaerelse')[0];
  assert.equal(idleBtn.disabled, true);

  // Click Pause in Sonos panel -> POST media_pause + GET snapshot readback -> switches to Afspil
  const pauseBtn = zonesList.findButtons(b => b.dataset.sonosToggle === 'media_player.kokken')[0];
  assert.equal(pauseBtn.textContent, 'Pause');
  pauseBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(apiCalls.some(c => c.url === '/api/kiosk/action' && c.body?.service === 'media_pause' && c.body?.entityId === 'media_player.kokken'), true);
  assert.equal(apiCalls.some(c => c.url.startsWith('/api/kiosk/snapshot')), true);
  assert.equal(zonesList.findButtons(b => b.dataset.sonosToggle === 'media_player.kokken')[0].textContent, 'Afspil');

  // Click interactive live Sonos preview tile -> sends media_play + readback -> switches back to Pause
  const tileBtn = previewFrame.findButtons(b => b.dataset.sonosEntity === 'media_player.kokken')[0];
  assert.ok(tileBtn, 'live sonos_zone preview tile must be an interactive button');
  assert.equal(tileBtn.dataset.sonosService, 'media_play');
  tileBtn.dispatchEvent(new sandbox.Event('click'));
  await flush();
  assert.equal(apiCalls.some(c => c.url === '/api/kiosk/action' && c.body?.service === 'media_play' && c.body?.entityId === 'media_player.kokken'), true);
  assert.equal(zonesList.findButtons(b => b.dataset.sonosToggle === 'media_player.kokken')[0].textContent, 'Pause');

  // Pin Soveværelse zone to active kiosk page via "+ På skærm"
  const pinBtn = zonesList.findButtons(b => b.dataset.sonosPin === 'media_player.sovevaerelse')[0];
  pinBtn.dispatchEvent(new sandbox.Event('click'));
  assert.equal(zonesList.findButtons(b => b.dataset.sonosPin === 'media_player.sovevaerelse')[0].textContent, 'På skærm');

  // Logout invalidates an in-flight owner snapshot and wipes both panels.
  let finishRead;
  pendingRead = new Promise(resolve=>{finishRead=resolve;});
  const late=controller.refreshKioskSnapshot();
  sessionToken='';
  controller.clearKioskState();
  finishRead(buildSnapshot());
  await late;
  assert.equal(previewFrame.childElementCount,0);
  assert.equal(zonesList.childElementCount, 0);
  assert.equal(pillEl.textContent, 'Ikke forbundet');
});

test('LAN agent track actions require fresh opaque observations, explicit permission, supported features and reject replay', async t => {
  const readToken = 'r'.repeat(40), writeToken = 'w'.repeat(40);
  const calls = [];
  let members = ['media_player.kokken'], features = 48, title = 'Track A';
  const server = createLanAgentServer({readToken, writeToken,
    homeAssistantUrl: 'http://192.168.1.50:8123', homeAssistantToken: 'ha-secret-token',
    allowHomeWrites: true, allowedEntityIds: ['media_player.kokken'],
    fetcher: async (url, init={}) => {
      if (String(url).endsWith('/api/states')) return {ok:true,json:async()=>[
        {entity_id:'media_player.kokken',state:'playing',attributes:{media_title:title,media_content_id:'private://secret',supported_features:features,group_members:members}}]};
      calls.push({url:String(url),body:JSON.parse(init.body)}); return {ok:true};
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const get=async path=>(await fetch(base+path,{headers:{Authorization:'Bearer '+readToken}})).json();
  const post=async (ref,service='media_next_track',token=writeToken)=>fetch(base+'/home/action',{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({domain:'media_player',entityId:'media_player.kokken',service,expectedTrackRef:ref})});
  const config=(await get('/config')).config;
  assert.equal(config.agentVersion,'1.2.0');assert.equal(config.homeControlRevision,4);
  assert.equal((await get('/health')).homeControlRevision,4);
  const state=await get('/home/state'), zone=state.entities[0];
  assert.equal(zone.supportsNextTrack,true);assert.equal(zone.supportsPreviousTrack,true);
  assert.match(zone.trackRef,/^[a-f0-9]{64}$/);assert.doesNotMatch(JSON.stringify(state),/private:\/\/secret|previousTrackRef/);
  assert.equal((await post(undefined)).status,400);
  assert.equal((await post(zone.trackRef,'media_next_track',readToken)).status,401);
  assert.equal((await post('a'.repeat(64))).status,409);
  features=16;
  assert.equal((await post(zone.trackRef)).status,409);
  features=48;members=['media_player.kokken','media_player.secret'];
  assert.equal((await post(zone.trackRef)).status,403);
  members=['media_player.kokken']; title='Track B';
  assert.equal((await post(zone.trackRef)).status,409);
  const fresh=(await get('/home/state')).entities[0].trackRef;
  const simultaneous=await Promise.all([post(fresh),post(fresh,'media_previous_track')]);
  assert.deepEqual(simultaneous.map(r=>r.status).sort(),[200,409]);
  assert.equal((await post(fresh)).status,409);
  assert.equal(calls.length,1);assert.deepEqual(calls[0].body,{entity_id:'media_player.kokken'});
});

test('track controls are additive, capability-gated and never disclose references to read-only kiosks',async()=>{
  const now=new Date(), trackRef='a'.repeat(64);
  const layout={pages:[{id:'p',widgets:[{id:'music',type:'sonos_zone',config:{entityId:'media_player.kokken'}}]}]};
  const config={writeConfigured:true,explicitHomeWriteAllowlist:true,allowHomeWrites:true,allowedEntityIds:['media_player.kokken'],agentVersion:'1.1.0',homeControlRevision:3,mediaTrackControl:true};
  const getHomeState=async()=>({configured:true,observedAt:now.toISOString(),entities:[{entityId:'media_player.kokken',state:'playing',mediaTitle:'Track',trackRef,supportsNextTrack:true,supportsPreviousTrack:false}]});
  const opts={layout,now,getHomeState,getHomeControl:async()=>config,device:{scopes:['read:snapshot','act:smarthome']}};
  const snap=await buildKioskSnapshot(opts);
  assert.equal(snap.layout.pages[0].tiles[0].media.controls.nextTrack.expectedTrackRef,trackRef);
  assert.equal(snap.layout.pages[0].tiles[0].media.controls.previousTrack,undefined);
  const legacy=await buildKioskSnapshot({...opts,getHomeControl:async()=>({...config,homeControlRevision:2})});
  assert.equal(legacy.layout.pages[0].tiles[0].media.controls?.nextTrack,undefined);
  const readonly=await buildKioskSnapshot({...opts,device:{scopes:['read:snapshot','read:media']}});
  assert.doesNotMatch(JSON.stringify(readonly),new RegExp(trackRef));
  const owner=await buildKioskSnapshot({...opts,includeMedia:true});
  assert.equal(owner.media.agentVersion,'1.1.0');assert.equal(owner.media.zones[0].trackRef,undefined);
  assert.equal(owner.media.zones[0].controls.nextTrack.expectedTrackRef,trackRef);
});

test('LAN brightness control checks fresh on-state, explicit allowlist, dimmability, groups and concurrent writes', async t => {
  const readToken='r'.repeat(40), writeToken='w'.repeat(40);
  let state='on', brightness=128, modes=['color_temp'], members, release;
  const calls=[];
  const server=createLanAgentServer({readToken,writeToken,homeAssistantUrl:'http://192.168.1.50:8123',
    homeAssistantToken:'ha-secret',allowHomeWrites:true,allowedEntityIds:['light.stue'],
    fetcher:async(url,init={})=>{
      if(String(url).endsWith('/api/states'))return {ok:true,json:async()=>[
        {entity_id:'light.stue',state,attributes:{brightness,supported_color_modes:modes,entity_id:members}},
        {entity_id:'light.ikke_tilladt',state:'on',attributes:{brightness:128,supported_color_modes:['brightness']}}]};
      calls.push(JSON.parse(init.body));
      await new Promise(resolve=>{release=resolve;});
      brightness=Math.round(calls.at(-1).brightness_pct*255/100);
      return {ok:true};
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const get=async path=>(await fetch(base+path,{headers:{Authorization:'Bearer '+readToken}})).json();
  const post=async(extra={},token=writeToken)=>fetch(base+'/home/action',{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({domain:'light',service:'turn_on',entityId:'light.stue',brightnessPct:60,expectedBrightnessPct:50,...extra})});
  assert.equal((await get('/config')).config.lightBrightnessControl,true);
  const target=(await get('/home/state')).entities[0];
  assert.equal(target.brightnessPct,50);assert.equal(target.supportsBrightness,true);assert.equal(target.lightGroup,false);
  assert.equal((await post({},readToken)).status,401);
  assert.equal((await post({entityId:'light.ikke_tilladt'})).status,403);
  for(const bad of [{brightnessPct:0},{brightnessPct:101},{brightnessPct:'60'},{expectedBrightnessPct:undefined},{service:'turn_off'},{brightnessPct:50}])
    assert.equal((await post(bad)).status,400);
  state='off';assert.equal((await post()).status,409);state='on';
  modes=['onoff'];assert.equal((await post()).status,409);modes=['brightness'];
  members=['light.ikke_tilladt'];assert.equal((await post()).status,403);members=undefined;
  assert.equal((await post({expectedBrightnessPct:40})).status,409);
  const first=post();
  while(!release) await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal((await post()).status,409);
  release();assert.equal((await first).status,200);
  assert.equal((await post()).status,409);
  assert.deepEqual(calls,[{entity_id:'light.stue',brightness_pct:60}]);
});

test('kiosk light brightness controls require opt-in toggle widget, modern agent and exact observed state',async()=>{
  const now=new Date();
  const config={writeConfigured:true,explicitHomeWriteAllowlist:true,allowHomeWrites:true,
    allowedEntityIds:['light.stue'],homeControlRevision:4,lightBrightnessControl:true};
  const layout={pages:[{id:'p',widgets:[{id:'light',type:'ha_action',config:{entityId:'light.stue',domain:'light',service:'toggle'}}]}]};
  const target={entityId:'light.stue',state:'on',brightnessPct:50,supportsBrightness:true,lightGroup:false};
  const opts={layout,now,getHomeControl:async()=>config,getHomeState:async()=>({configured:true,observedAt:now.toISOString(),entities:[target]}),
    device:{scopes:['read:snapshot','act:smarthome']}};
  const snap=await buildKioskSnapshot(opts);
  const tile=snap.layout.pages[0].tiles[0];
  assert.equal(tile.action.service,'turn_off');
  assert.equal(tile.light.brightnessPct,50);
  assert.deepEqual(tile.light.controls.brightnessUp,{type:'ha_action',domain:'light',service:'turn_on',entityId:'light.stue',brightnessPct:60,expectedBrightnessPct:50});
  const old=await buildKioskSnapshot({...opts,getHomeControl:async()=>({...config,homeControlRevision:3})});
  assert.equal(old.layout.pages[0].tiles[0].light.controls,undefined);
  const readonly=await buildKioskSnapshot({...opts,device:{scopes:['read:snapshot']}});
  assert.equal(readonly.layout.pages[0].tiles[0].light.controls,undefined);
  const grouped=await buildKioskSnapshot({...opts,getHomeState:async()=>({configured:true,observedAt:now.toISOString(),entities:[{...target,lightGroup:true}]})});
  assert.equal(grouped.layout.pages[0].tiles[0].light.controls,undefined);
  const owner=await buildKioskSnapshot({...opts,includeMedia:true});
  assert.equal(owner.home.targets[0].controls.brightnessDown.brightnessPct,40);
});
