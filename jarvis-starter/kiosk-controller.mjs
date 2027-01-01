// Zero-dependency ESP32-S3 4" 480x480 Home Controller engine for ASTINUS (v7.8.0).
// Provides server-driven configurable display layouts, compact microcontroller-friendly JSON snapshots,
// least-privilege scoped kiosk actions, and ESPHome + LVGL companion YAML generation.

import { randomUUID } from 'node:crypto';

export const KIOSK_THEMES = Object.freeze(['dark', 'light', 'midnight']);

// Strict allowlist of known informational firmware identifiers. This is a
// device-reported claim, not attestation and NEVER an authorization input.
export const KIOSK_FIRMWARE_OBSERVATION_TTL_MS = 10 * 60 * 1000;
const KIOSK_FIRMWARE_IDENTIFIERS = Object.freeze({
  'ASTINUS-ESP32-Kiosk/7.8': { version: '7.8', generation: 'legacy' },
  'ASTINUS-ESP32-Kiosk/8.18': { version: '8.18', generation: 'legacy' },
  'ASTINUS-ESP32-Kiosk/10.5.1-dynamic': { version: '10.5.1-dynamic', generation: 'dynamic' },
  'ASTINUS-ESP32-Kiosk/2.0-layout-dev': { version: '2.0-layout-dev', generation: 'lvgl2' },
  'ASTINUS-ESP32-Kiosk/2.0-layout-dev (480x320)': { version: '2.0-layout-dev', generation: 'lvgl2', profile: '480x320' },
  'ASTINUS-ESP32-Kiosk/2.0-layout-dev (480x480)': { version: '2.0-layout-dev', generation: 'lvgl2', profile: '480x480' },
  'ASTINUS-ESP32-Kiosk/2.0-layout-dev.1 (480x320)': { version: '2.0-layout-dev.1', generation: 'lvgl2', profile: '480x320', detailLists: true },
  'ASTINUS-ESP32-Kiosk/2.0-layout-dev.1 (480x480)': { version: '2.0-layout-dev.1', generation: 'lvgl2', profile: '480x480', detailLists: true },
});

export function classifyKioskFirmware(userAgent) {
  const match = typeof userAgent === 'string' && userAgent.length <= 96
    && Object.hasOwn(KIOSK_FIRMWARE_IDENTIFIERS, userAgent) ? KIOSK_FIRMWARE_IDENTIFIERS[userAgent] : null;
  // Never preserve arbitrary request header content.
  return match ? { ...match, profile: match.profile ?? null } : null;
}

export function projectKioskFirmware(observation, nowMs = Date.now()) {
  const age = observation ? nowMs - observation.observedMs : null;
  const fresh = age !== null && Number.isFinite(age) && age >= 0 && age < KIOSK_FIRMWARE_OBSERVATION_TTL_MS;
  const claim = observation?.claim ?? null;
  return {
    state: !observation ? 'not_reported' : !fresh ? 'stale' : claim ? 'reported' : 'unrecognized',
    observedAt: observation ? new Date(observation.observedMs).toISOString() : null,
    version: claim?.version ?? null,
    profile: claim?.profile ?? null,
    generation: claim?.generation ?? null,
    dynamicLayout: Boolean(fresh && ['dynamic', 'lvgl2'].includes(claim?.generation)),
    adaptiveLayout: Boolean(fresh && claim?.generation === 'lvgl2'),
    ...(fresh && claim?.detailLists ? { detailLists: true } : {}),
  };
}


export const KIOSK_SCOPES = Object.freeze([
  { id: 'read:snapshot', label: 'Læs visning', description: 'Hent kompakt status og layout til skærmen', required: true },
  { id: 'read:media', label: 'Vis musik på denne skærm', description: 'Vis sangtitel og kunstner på valgte Sonos-felter. Synligt for alle ved skærmen.', required: false },
  { id: 'act:smarthome', label: 'Smart Home', description: 'Styr Philips Hue-scener/lys og Home Assistant-knapper', required: false },
  { id: 'act:tasks', label: 'Opgaver & fangst', description: 'Afslut opgaver og tilføj hurtige noter/indkøb', required: false },
  { id: 'act:playbooks', label: 'Playbooks', description: 'Start godkendte 1-tryk playbooks fra skærmen', required: false },
  { id: 'act:approvals', label: 'Godkendelser (HITL)', description: '1-tryk godkendelse af forslag og udsættelse af frister fra skærmen', required: false },
]);

export const VALID_KIOSK_SCOPES = new Set(KIOSK_SCOPES.map(s => s.id));

export const KIOSK_HEADER_WIDGETS = Object.freeze([
  { id: 'clock', label: 'Ur' },
  { id: 'weather', label: 'Vejr' },
  { id: 'dk2_price', label: 'DK2 Elpris' },
  { id: 'alerts', label: 'Godkendelser' },
  { id: 'date', label: 'Dato' },
]);

export const VALID_HEADER_WIDGETS = new Set(KIOSK_HEADER_WIDGETS.map(h => h.id));

export const KIOSK_WIDGET_CATALOG = Object.freeze([
  { type: 'clock_weather', label: 'Ur & Vejr', category: 'status', interactive: false, defaultTitle: 'Vejr & Tid', targetHint: '' },
  { type: 'dk2_energy', label: 'DK2 Elpris', category: 'status', interactive: false, defaultTitle: 'Elpris DK2', targetHint: '' },
  { type: 'next_event', label: 'Næste aftale', category: 'calendar', interactive: false, defaultTitle: 'Kalender', targetHint: '' },
  { type: 'dinner_today', label: 'Aftensmad', category: 'food', interactive: false, defaultTitle: 'Aftensmad', targetHint: '' },
  { type: 'tasks_top', label: 'Opgaver', category: 'tasks', interactive: true, defaultTitle: 'Opgaver', targetHint: '' },
  { type: 'shopping_count', label: 'Indkøbsliste', category: 'food', interactive: false, defaultTitle: 'Indkøb', targetHint: '' },
  { type: 'approvals_badge', label: 'Godkendelser', category: 'status', interactive: false, defaultTitle: 'Godkendelser', targetHint: '' },
  { type: 'transit_next', label: 'Rejseplanen', category: 'status', interactive: false, defaultTitle: 'Næste afgang', targetHint: 'Stoppested (valgfri)' },
  { type: 'deadlines', label: 'Kommende frister', category: 'status', interactive: false, defaultTitle: 'Frister', targetHint: '' },
  { type: 'elspot_window', label: 'Billigste strøm', category: 'status', interactive: false, defaultTitle: 'Billig strøm', targetHint: '' },
  { type: 'hue_scene', label: 'Hue-scene', category: 'control', interactive: true, defaultTitle: 'Hue Scene', targetHint: 'Hue scene-ID' },
  { type: 'ha_action', label: 'Hjem-knap (HA)', category: 'control', interactive: true, defaultTitle: 'Hjem-knap', targetHint: 'domain.service:entity_id (fx light.toggle:light.stue)' },
  { type: 'sonos_zone', label: 'Sonos / Musik (HA)', category: 'control', interactive: true, defaultTitle: 'Sonos', targetHint: 'HA media_player entity_id (tom = aktiv zone, fx media_player.kokken)' },
  { type: 'quick_playbook', label: 'Playbook-knap', category: 'control', interactive: true, defaultTitle: 'Playbook', targetHint: 'Playbook-ID' },
  { type: 'quick_capture_btn', label: 'Hurtig fangst', category: 'control', interactive: true, defaultTitle: 'Tilføj vare', targetHint: 'Tekst der fanges ved tryk (fx Tilføj mælk på indkøbslisten)' },
]);

export const VALID_WIDGET_TYPES = new Set(KIOSK_WIDGET_CATALOG.map(w => w.type));

const SAFE_HA_DOMAINS = new Set(['light', 'switch', 'scene', 'script', 'fan', 'climate', 'cover', 'media_player', 'input_boolean']);
const TRACK_SERVICES = new Set(['media_next_track', 'media_previous_track']);
const TRACK_REF_RE = /^[a-f0-9]{64}$/;
const SAFE_HA_SERVICES = new Set(['turn_on', 'turn_off', 'toggle', 'activate', 'media_play', 'media_pause', 'volume_set', ...TRACK_SERVICES, 'media_play_pause', 'open_cover', 'close_cover', 'stop_cover']);
const SAFE_ENTITY_RE = /^[a-z0-9_]+\.[a-z0-9_]{1,64}$/i;
const MEDIA_ENTITY_RE = /^media_player\.[a-z0-9_]{1,64}$/i;
const MEDIA_STALE_MS = 120_000;
const MEDIA_FUTURE_SKEW_MS = 30_000;
const MAX_MEDIA_ZONES = 12;
const MEDIA_STATE_LABELS = Object.freeze({
  playing: 'Spiller',
  paused: 'På pause',
  buffering: 'Indlæser',
  idle: 'Inaktiv',
  standby: 'Standby',
  off: 'Slukket',
  on: 'Tændt',
  unavailable: 'Utilgængelig',
});
const MAX_PAGES = 4;
const MAX_WIDGETS_PER_PAGE = 6;

function cleanStr(value, max = 120) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function makePresetTile(id, type, title, config = {}) {
  return { id, type, title, config };
}

export const KIOSK_LAYOUT_PRESETS = Object.freeze({
  balanced: {
    preset: 'balanced',
    label: 'Balanceret',
    theme: 'dark',
    columns: 2,
    refreshSeconds: 30,
    nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
    headerWidgets: ['clock', 'weather', 'dk2_price'],
    pages: [
      {
        id: 'home',
        title: 'Overblik',
        widgets: [
          makePresetTile('t-weather', 'clock_weather', 'Vejr & Tid'),
          makePresetTile('t-energy', 'dk2_energy', 'Elpris DK2'),
          makePresetTile('t-event', 'next_event', 'Kalender'),
          makePresetTile('t-dinner', 'dinner_today', 'Aftensmad'),
        ],
      },
      {
        id: 'daily',
        title: 'Hverdag',
        widgets: [
          makePresetTile('t-tasks', 'tasks_top', 'Opgaver'),
          makePresetTile('t-shop', 'shopping_count', 'Indkøb'),
          makePresetTile('t-approvals', 'approvals_badge', 'Godkendelser'),
          makePresetTile('t-capture', 'quick_capture_btn', 'Tilføj mælk', { text: 'Tilføj mælk på indkøbslisten' }),
        ],
      },
    ],
  },
  morning: {
    preset: 'morning',
    label: 'Morgen',
    theme: 'dark',
    columns: 2,
    refreshSeconds: 30,
    nightMode: { enabled: true, startHour: 22, endHour: 6, brightness: 10 },
    headerWidgets: ['clock', 'date', 'weather'],
    pages: [
      {
        id: 'morning',
        title: 'Morgen',
        widgets: [
          makePresetTile('m-weather', 'clock_weather', 'Vejr nu'),
          makePresetTile('m-event', 'next_event', 'Næste aftale'),
          makePresetTile('m-transit', 'transit_next', 'Næste afgang'),
          makePresetTile('m-energy', 'dk2_energy', 'Elpris DK2'),
        ],
      },
      {
        id: 'tasks',
        title: 'Dagen i dag',
        widgets: [
          makePresetTile('m-tasks', 'tasks_top', 'Opgaver'),
          makePresetTile('m-dinner', 'dinner_today', 'Aftensmad'),
          makePresetTile('m-shop', 'shopping_count', 'Indkøb'),
          makePresetTile('m-approvals', 'approvals_badge', 'Godkendelser'),
        ],
      },
    ],
  },
  smarthome: {
    preset: 'smarthome',
    label: 'Smart Home',
    theme: 'midnight',
    columns: 3,
    refreshSeconds: 20,
    nightMode: { enabled: true, startHour: 23, endHour: 7, brightness: 12 },
    headerWidgets: ['clock', 'dk2_price', 'alerts'],
    pages: [
      {
        id: 'controls',
        title: 'Styring',
        widgets: [
          makePresetTile('s-energy', 'dk2_energy', 'Elpris DK2'),
          makePresetTile('s-weather', 'clock_weather', 'Vejr'),
          makePresetTile('s-approvals', 'approvals_badge', 'Godkendelser'),
          makePresetTile('s-hue-1', 'hue_scene', 'Hygge', { sceneId: '' }),
          makePresetTile('s-ha-1', 'ha_action', 'Stue lys', { domain: 'light', service: 'toggle', entityId: 'light.stue' }),
          makePresetTile('s-cap-1', 'quick_capture_btn', 'Husk opvask', { text: 'Opgave: Tøm opvaskemaskine' }),
        ],
      },
    ],
  },
  family: {
    preset: 'family',
    label: 'Familie',
    theme: 'light',
    columns: 2,
    refreshSeconds: 45,
    nightMode: { enabled: true, startHour: 21, endHour: 7, brightness: 15 },
    headerWidgets: ['clock', 'date', 'weather'],
    pages: [
      {
        id: 'family',
        title: 'Familie',
        widgets: [
          makePresetTile('f-dinner', 'dinner_today', 'Aftensmad'),
          makePresetTile('f-event', 'next_event', 'Kalender'),
          makePresetTile('f-shop', 'shopping_count', 'Indkøb'),
          makePresetTile('f-tasks', 'tasks_top', 'Opgaver'),
        ],
      },
    ],
  },
});

export function defaultKioskLayout(presetName = 'balanced') {
  const preset = KIOSK_LAYOUT_PRESETS[presetName] || KIOSK_LAYOUT_PRESETS.balanced;
  return structuredClone({
    preset: preset.preset,
    theme: preset.theme,
    columns: preset.columns,
    mediaFocus: false,
    refreshSeconds: preset.refreshSeconds,
    nightMode: preset.nightMode,
    headerWidgets: preset.headerWidgets,
    pages: preset.pages,
  });
}

function normalizeWidgetConfig(type, rawConfig, { strict = false } = {}) {
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  switch (type) {
    case 'hue_scene':
      return {
        sceneId: cleanStr(cfg.sceneId || cfg.target, 80),
      };
    case 'ha_action': {
      let domain = cleanStr(cfg.domain, 32).toLowerCase();
      let service = cleanStr(cfg.service, 40).toLowerCase();
      let entityId = cleanStr(cfg.entityId, 80).toLowerCase();
      if ((!domain || !service || !entityId) && typeof cfg.target === 'string' && cfg.target.includes(':')) {
        const [left, right] = cfg.target.split(':');
        const [d, s] = String(left || '').split('.');
        domain = cleanStr(d, 32).toLowerCase();
        service = cleanStr(s, 40).toLowerCase();
        entityId = cleanStr(right, 80).toLowerCase();
      }
      return {
        domain: SAFE_HA_DOMAINS.has(domain) ? domain : '',
        service: SAFE_HA_SERVICES.has(service) ? service : '',
        entityId: SAFE_ENTITY_RE.test(entityId) && entityId.startsWith(domain + '.') ? entityId : '',
      };
    }
    case 'sonos_zone': {
      const entityId = cleanStr(cfg.entityId || cfg.target, 80).toLowerCase();
      if (entityId && !MEDIA_ENTITY_RE.test(entityId)) {
        if (strict) throw new Error('Ugyldig Sonos entityId. Lad feltet stå tomt for automatisk zone.');
        return { entityId: 'invalid' }; // Never silently retarget to an active zone.
      }
      return { entityId };
    }
    case 'quick_playbook':
      return {
        playbookId: cleanStr(cfg.playbookId || cfg.target, 64),
      };
    case 'quick_capture_btn':
      return {
        text: cleanStr(cfg.text || cfg.target, 160),
      };
    case 'transit_next':
      return {
        stopQuery: cleanStr(cfg.stopQuery || cfg.target, 80),
      };
    default:
      return {};
  }
}

export function normalizeKioskLayout(raw, { strict = false } = {}) {
  if (!raw || typeof raw !== 'object') {
    if (strict) throw new Error('Ugyldigt display-layout.');
    return defaultKioskLayout('balanced');
  }

  // Allow 1-step preset selection when pages aren't explicitly provided.
  if (typeof raw.preset === 'string' && KIOSK_LAYOUT_PRESETS[raw.preset] && !Array.isArray(raw.pages)) {
    const base = defaultKioskLayout(raw.preset);
    return normalizeKioskLayout({
      ...base,
      ...(raw.theme ? { theme: raw.theme } : {}),
      ...(raw.columns !== undefined ? { columns: raw.columns } : {}),
      mediaFocus: raw.mediaFocus === true,
      ...(raw.refreshSeconds !== undefined ? { refreshSeconds: raw.refreshSeconds } : {}),
      ...(raw.nightMode ? { nightMode: raw.nightMode } : {}),
      ...(Array.isArray(raw.headerWidgets) ? { headerWidgets: raw.headerWidgets } : {}),
    }, { strict });
  }

  const theme = KIOSK_THEMES.includes(String(raw.theme || '').toLowerCase())
    ? String(raw.theme).toLowerCase()
    : 'dark';
  const presetKey = typeof raw.preset === 'string' && (KIOSK_LAYOUT_PRESETS[raw.preset] || raw.preset === 'custom')
    ? raw.preset
    : 'custom';
  const columns = Number(raw.columns) === 3 ? 3 : 2;
  const refreshSeconds = clampInt(raw.refreshSeconds, 15, 300, 30);

  const nm = raw.nightMode && typeof raw.nightMode === 'object' ? raw.nightMode : {};
  const nightMode = {
    enabled: nm.enabled !== false,
    startHour: clampInt(nm.startHour, 0, 23, 22),
    endHour: clampInt(nm.endHour, 0, 23, 7),
    brightness: clampInt(nm.brightness, 5, 60, 15),
  };

  const rawHeaders = Array.isArray(raw.headerWidgets) ? raw.headerWidgets : ['clock', 'weather', 'dk2_price'];
  const headerWidgets = [...new Set(rawHeaders.map(h => String(h || '').trim()).filter(h => VALID_HEADER_WIDGETS.has(h)))].slice(0, 3);
  if (!headerWidgets.length) headerWidgets.push('clock');

  const rawPages = Array.isArray(raw.pages) ? raw.pages : [];
  if (strict && rawPages.length === 0) {
    throw new Error('Display-layout skal indeholde mindst én side.');
  }
  if (strict && rawPages.length > MAX_PAGES) {
    throw new Error(`Display-layout kan højst have ${MAX_PAGES} sider.`);
  }

  const pages = [];
  for (let pIdx = 0; pIdx < Math.min(rawPages.length, MAX_PAGES); pIdx++) {
    const p = rawPages[pIdx];
    if (!p || typeof p !== 'object') continue;
    const rawWidgets = Array.isArray(p.widgets) ? p.widgets : [];
    if (strict && rawWidgets.length === 0) {
      throw new Error(`Side ${pIdx + 1} skal indeholde mindst ét felt.`);
    }
    const widgets = [];
    for (let wIdx = 0; wIdx < Math.min(rawWidgets.length, MAX_WIDGETS_PER_PAGE); wIdx++) {
      const w = rawWidgets[wIdx];
      if (!w || typeof w !== 'object') continue;
      const type = String(w.type || '').trim();
      if (!VALID_WIDGET_TYPES.has(type)) {
        if (strict) throw new Error(`Ukendt display-widget: ${type}`);
        continue;
      }
      const meta = KIOSK_WIDGET_CATALOG.find(item => item.type === type);
      widgets.push({
        id: cleanStr(w.id, 48) || `w-${pIdx + 1}-${wIdx + 1}-${randomUUID().slice(0, 6)}`,
        type,
        title: cleanStr(w.title || meta?.defaultTitle || type, 28) || (meta?.defaultTitle || type),
        config: normalizeWidgetConfig(type, w.config, { strict }),
      });
    }
    if (!widgets.length) continue;
    if (strict && p.arrangement !== undefined && !['auto', 'equal', 'focus'].includes(p.arrangement)) {
      throw new Error('Ukendt layoutvisning.');
    }
    const arrangement = ['equal', 'focus'].includes(p.arrangement) ? p.arrangement : 'auto';
    pages.push({
      ...(arrangement !== 'auto' ? { arrangement } : {}),
      id: cleanStr(p.id, 32) || `page-${pIdx + 1}`,
      title: cleanStr(p.title, 20) || `Side ${pIdx + 1}`,
      widgets,
    });
  }

  if (!pages.length) {
    if (strict) throw new Error('Display-layout skal have mindst ét gyldigt felt.');
    return defaultKioskLayout('balanced');
  }

  return {
    preset: presetKey,
    theme,
    columns,
    mediaFocus: raw.mediaFocus === true,
    refreshSeconds,
    nightMode,
    headerWidgets,
    pages,
  };
}

export function normalizeKioskScopes(rawScopes) {
  const list = Array.isArray(rawScopes) ? rawScopes : ['read:snapshot'];
  const set = new Set(['read:snapshot']);
  for (const s of list) {
    const val = String(s || '').trim();
    if (VALID_KIOSK_SCOPES.has(val)) set.add(val);
  }
  return [...set];
}

// The kiosk uses Danish local civil time even when the server/container runs in UTC.
// Keep ISO snapshot timestamps absolute, but format display dates and night hours in
// the same IANA timezone as the ESPHome clock (including CET/CEST transitions).
const kioskDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Copenhagen',
  weekday: 'short',
  day: 'numeric',
  month: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function kioskLocalParts(now) {
  return Object.fromEntries(kioskDateTime.formatToParts(now).map(({ type, value }) => [type, value]));
}

export function isNightModeActive(nightMode, now = new Date()) {
  if (!nightMode?.enabled) return false;
  const hour = Number(kioskLocalParts(now).hour);
  const start = clampInt(nightMode.startHour, 0, 23, 22);
  const end = clampInt(nightMode.endHour, 0, 23, 7);
  if (start === end) return false;
  if (start > end) return hour >= start || hour < end;
  return hour >= start && hour < end;
}

function formatClock(now) {
  const { hour, minute } = kioskLocalParts(now);
  return `${hour}:${minute}`;
}

function formatDanishDate(now) {
  const days = ['søn', 'man', 'tir', 'ons', 'tor', 'fre', 'lør'];
  const months = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const { weekday, day, month } = kioskLocalParts(now);
  const weekdayIndex = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
  return `${days[weekdayIndex]} ${Number(day)}. ${months[Number(month) - 1]}`;
}

function formatDkkPrice(price) {
  const n = Number(price);
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(2).replace('.', ',')} kr`;
}

function formatEventTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return formatClock(d);
}

function formatMediaZoneName(entity) {
  const friendly = cleanStr(entity?.friendlyName || '', 36);
  if (friendly && !MEDIA_ENTITY_RE.test(friendly)) return friendly;
  const suffix = String(entity?.entityId || '').replace(/^media_player\./i, '').replace(/_/g, ' ').trim();
  return suffix ? suffix.charAt(0).toUpperCase() + suffix.slice(1) : 'Sonos';
}

function formatNowPlaying({ mediaArtist = '', mediaTitle = '', source = '' }) {
  if (mediaArtist && mediaTitle) return cleanStr(`${mediaArtist} – ${mediaTitle}`, 84);
  if (mediaTitle) return cleanStr(mediaTitle, 84);
  if (source) return cleanStr(source, 84);
  return '';
}

export function extractKioskMediaZones(homeState, now = new Date()) {
  if (!homeState || typeof homeState !== 'object') {
    return { configured: false, available: false, observedAt: null, stale: false, zones: [] };
  }
  if (homeState.configured === false) {
    return { configured: false, available: false, observedAt: null, stale: false, zones: [] };
  }
  if (!Array.isArray(homeState.entities)) {
    return { configured: true, available: false, observedAt: null, stale: false, zones: [] };
  }
  const nowMs = now instanceof Date ? now.getTime() : Number(now) || Date.now();
  const observedMs = Date.parse(homeState.observedAt || '');
  const ageMs = Number.isFinite(observedMs) ? (nowMs - observedMs) : null;
  const stale = ageMs === null || ageMs > MEDIA_STALE_MS || ageMs < -MEDIA_FUTURE_SKEW_MS;
  const rank = state => (state === 'playing' ? 0 : state === 'buffering' ? 1 : state === 'paused' ? 2 : state === 'unavailable' ? 4 : 3);

  const zones = homeState.entities
    .filter(e => typeof e?.entityId === 'string' && MEDIA_ENTITY_RE.test(e.entityId))
    .map(e => {
      const entityId = cleanStr(e.entityId, 80).toLowerCase();
      const rawState = cleanStr(e.state || 'unknown', 24).toLowerCase();
      const mediaTitle = cleanStr(e.mediaTitle || e.attributes?.media_title || '', 84);
      const mediaArtist = cleanStr(e.mediaArtist || e.attributes?.media_artist || '', 64);
      const mediaAlbum = cleanStr(e.mediaAlbum || e.attributes?.media_album_name || '', 64);
      const source = cleanStr(e.source || e.attributes?.source || '', 48);
      const rawGroup = Array.isArray(e.groupMembers)
        ? e.groupMembers
        : (Array.isArray(e.attributes?.group_members) ? e.attributes.group_members : []);
      const groupMembers = rawGroup
        .map(m => cleanStr(m, 80).toLowerCase())
        .filter(m => MEDIA_ENTITY_RE.test(m))
        .slice(0, 12);
      const volRaw = e.volumeLevel ?? e.attributes?.volume_level;
      const volNum = Number(volRaw);
      const volumePct = volRaw !== null && volRaw !== undefined && Number.isFinite(volNum) && volNum >= 0 && volNum <= 1
        ? Math.round(volNum * 100)
        : null;
      const nowPlaying = formatNowPlaying({ mediaArtist, mediaTitle, source });
      const isPlaying = rawState === 'playing' || rawState === 'buffering';
      const hasQueue = Boolean(mediaTitle || mediaArtist || source);
      let desiredService = null;
      if (isPlaying) desiredService = 'media_pause';
      else if (rawState === 'paused' || ((rawState === 'idle' || rawState === 'on' || rawState === 'standby') && hasQueue)) {
        desiredService = 'media_play';
      }
      return {
        entityId,
        name: formatMediaZoneName(e),
        state: rawState,
        stateLabel: Object.hasOwn(MEDIA_STATE_LABELS, rawState) ? MEDIA_STATE_LABELS[rawState] : 'Ukendt',
        isPlaying,
        mediaTitle,
        mediaArtist,
        mediaAlbum,
        source,
        nowPlaying,
        groupCount: groupMembers.length > 1 ? groupMembers.length : 0,
        groupMembers,
        groupMembersComplete: e.groupMembersComplete !== false && rawGroup.length <= 12 && groupMembers.length === rawGroup.length,
        volumePct,
        supportsNextTrack: e.supportsNextTrack === true,
        supportsPreviousTrack: e.supportsPreviousTrack === true,
        trackRef: typeof e.trackRef === 'string' && TRACK_REF_RE.test(e.trackRef) ? e.trackRef : null,
        desiredService,
      };
    })
    .sort((a, b) => rank(a.state) - rank(b.state) || a.name.localeCompare(b.name, 'da'))
    .slice(0, MAX_MEDIA_ZONES);

  return {
    configured: true,
    available: true,
    observedAt: Number.isFinite(observedMs) ? new Date(observedMs).toISOString() : null,
    stale,
    zones,
  };
}

export function extractKioskHomeTargets(homeState, now = new Date()) {
  const configured = Boolean(homeState && homeState.configured !== false);
  const available = configured && Array.isArray(homeState.entities);
  const observed = Date.parse(homeState?.observedAt || '');
  const age = Number(now) - observed;
  const stale = !Number.isFinite(age) || age > MEDIA_STALE_MS || age < -MEDIA_FUTURE_SKEW_MS;
  const targets = available ? homeState.entities.filter(e => typeof e?.entityId === 'string'
    && SAFE_ENTITY_RE.test(e.entityId) && /^(light|switch|scene)\./.test(e.entityId))
    .slice(0, 100).map(e => {
      const domain = e.entityId.split('.')[0];
      const raw = cleanStr(e.state, 32).toLowerCase();
      const state = domain === 'scene' ? (raw && !['unknown','unavailable'].includes(raw) ? 'ready' : raw)
        : raw;
      const label = {on:'Tændt',off:'Slukket',ready:'Klar',unavailable:'Utilgængelig'}[state] || 'Ukendt';
      return {entityId:e.entityId, domain, name:cleanStr(e.friendlyName || e.entityId,48),
        state,label,
        ...(domain === 'light' ? {brightnessPct: Number.isInteger(e.brightnessPct) && e.brightnessPct >= 1 && e.brightnessPct <= 100 && state === 'on' ? e.brightnessPct : null,
          supportsBrightness: e.supportsBrightness === true, lightGroup: e.lightGroup !== false} : {}),
        desiredService:domain==='scene' && state==='ready' ? 'turn_on'
          : state==='on' ? 'turn_off' : state==='off' ? 'turn_on' : null};
    }) : [];
  return {configured,available,stale,observedAt:Number.isFinite(observed)?new Date(observed).toISOString():null,targets};
}

export function selectKioskHomeService(home, entityId, configuredService) {
  if (!home?.available || home.stale) return null;
  const target=home.targets.find(t=>t.entityId===entityId);
  if (!target?.desiredService) return null;
  if (configuredService==='toggle' && ['light','switch'].includes(target.domain)) return target.desiredService;
  if (configuredService===target.desiredService) return configuredService;
  return null;
}

export function selectKioskMediaZone(media, entityId = '') {
  const zones = Array.isArray(media?.zones) ? media.zones : [];
  return entityId ? zones.find(z => z.entityId === entityId) || null
    : zones.find(z => z.isPlaying) || zones.find(z => z.state === 'paused') || zones[0] || null;
}

// Scope is necessary but not sufficient: only an explicitly configured LAN target
// and a fresh observed state may offer a physical action.
export function kioskHomeControlAllowed(config, entityId) {
  return config?.explicitHomeWriteAllowlist === true && config?.allowHomeWrites === true
    && config?.writeConfigured === true && Array.isArray(config?.allowedEntityIds)
    && config.allowedEntityIds.includes(entityId);
}

export function kioskMediaControlAllowed(config, zone) {
  return Boolean(zone && kioskHomeControlAllowed(config, zone.entityId)
    && zone.groupMembersComplete !== false
    && (zone.groupMembers || []).every(id => kioskHomeControlAllowed(config,id)));
}

export function kioskTrackControlAvailable(config, zone, service) {
  return config?.mediaTrackControl === true && Number.isInteger(config.homeControlRevision)
    && config.homeControlRevision >= 3 && kioskMediaControlAllowed(config, zone)
    && ['playing', 'paused'].includes(zone.state) && Boolean(zone.trackRef)
    && (service === 'media_next_track' ? zone.supportsNextTrack === true
      : service === 'media_previous_track' && zone.supportsPreviousTrack === true);
}

function kioskTrackControls(config, zone) {
  const action = service => ({ type: 'ha_action', domain: 'media_player', entityId: zone.entityId,
    service, expectedTrackRef: zone.trackRef });
  return {
    ...(kioskTrackControlAvailable(config, zone, 'media_previous_track') ? { previousTrack: action('media_previous_track') } : {}),
    ...(kioskTrackControlAvailable(config, zone, 'media_next_track') ? { nextTrack: action('media_next_track') } : {}),
  };
}

function kioskAgentInfo(config) {
  return {
    agentVersion: typeof config?.agentVersion === 'string' && /^\d+\.\d+\.\d+$/.test(config.agentVersion) ? config.agentVersion : null,
    homeControlRevision: Number.isSafeInteger(config?.homeControlRevision) ? config.homeControlRevision : null,
    mediaTrackControl: config?.mediaTrackControl === true && config?.homeControlRevision >= 3,
    lightBrightnessControl: config?.lightBrightnessControl === true && config?.homeControlRevision >= 4,
  };
}

export function kioskBrightnessControlAvailable(config, target) {
  return config?.lightBrightnessControl === true && Number.isInteger(config.homeControlRevision)
    && config.homeControlRevision >= 4 && target?.domain === 'light'
    && target.state === 'on' && target.supportsBrightness === true && target.lightGroup === false
    && Number.isInteger(target.brightnessPct) && kioskHomeControlAllowed(config,target.entityId);
}

function kioskBrightnessControls(config, target) {
  if (!kioskBrightnessControlAvailable(config,target)) return {};
  const pct = target.brightnessPct;
  const action = brightnessPct => ({type:'ha_action',domain:'light',service:'turn_on',entityId:target.entityId,
    brightnessPct,expectedBrightnessPct:pct});
  return {
    ...(pct > 1 ? {brightnessDown:action(Math.max(1,pct-10))} : {}),
    ...(pct < 100 ? {brightnessUp:action(Math.min(100,pct+10))} : {}),
  };
}

function kioskControlStatus(config, scopes, stopped) {
  if (stopped) return 'stopped';
  if (!scopes.includes('act:smarthome')) return 'scope-denied';
  if (config?.configured === false) return 'not-configured';
  if (!config) return 'unreachable';
  if (config.writeConfigured !== true) return 'write-token-missing';
  if (config.explicitHomeWriteAllowlist !== true) return 'outdated-agent';
  if (config.allowHomeWrites !== true) return 'writes-disabled';
  if (!Array.isArray(config.allowedEntityIds) || !config.allowedEntityIds.length) return 'allowlist-empty';
  return 'ready';
}

export function kioskLayoutAllowsHomeAction(layout, action, media = null, home = null) {
  return normalizeKioskLayout(layout).pages.some(page => page.widgets.some(w => {
    if (w.type === 'sonos_zone' && action.domain === 'media_player') {
      const zone = selectKioskMediaZone(media, w.config.entityId);
      return zone?.entityId === action.entityId && ['media_play', 'media_pause', 'volume_set', ...TRACK_SERVICES].includes(action.service);
    }
    if (action.brightnessPct !== undefined) return w.type === 'ha_action' && w.config.domain === 'light'
      && w.config.entityId === action.entityId && w.config.service === 'toggle' && action.service === 'turn_on';
    return !TRACK_SERVICES.has(action.service) && w.type === 'ha_action' && w.config.domain === action.domain
      && w.config.entityId === action.entityId
      && (action.domain === 'media_player' ? w.config.service === action.service
        : selectKioskHomeService(home, action.entityId, w.config.service) === action.service);
  }));
}

// Only fixed public transport/spot-price rows; no new private task or approval
// projection. Existing v1 clients ignore the optional detail object.
function listDetail(rows) {
  const clean = rows.map(row => cleanStr(row, 32)).filter(Boolean).slice(0, 3);
  return clean.length >= 2 ? { detail: { kind: 'list', rows: clean } } : {};
}

function departureDetail(transit) {
  if (!Array.isArray(transit?.departures)) return {};
  return listDetail(transit.departures.slice(0, 8).map(dep => {
    if (!dep || typeof dep !== 'object') return '';
    const line = cleanStr(dep.line || dep.name, 9);
    const time = cleanStr(dep.cancelled ? dep.scheduledTime : (dep.effectiveTime || dep.time), 5);
    if (!line || !/^\d{2}:\d{2}$/.test(time)) return '';
    const status = dep.cancelled ? 'Aflyst' : dep.stale || ['offline','stale'].includes(transit.feed) ? 'Planlagt/ældre' : '';
    return [line, time, status || cleanStr(dep.direction || dep.stop, 16)].filter(Boolean).join(' ');
  }));
}

function energyDetail(sp, now) {
  if (!sp?.available || !Array.isArray(sp.hours)) return {};
  const time = now.getTime();
  return listDetail(sp.hours.slice(0,24).filter(h => h && typeof h.priceDkkPerKwh === 'number'
    && Number.isFinite(h.priceDkkPerKwh) && Number.isFinite(Date.parse(h.hourUTC))
    && Date.parse(h.hourUTC) + 3600000 > time && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(h.hourDK))
    .map(h => `${h.hourDK.slice(11,16)} · ${formatDkkPrice(h.priceDkkPerKwh)}/kWh`));
}

function resolveTile(widget, ctx, scopes) {
  const hasScope = s => scopes.includes(s);
  const { now, energyWeather, calendarEvents, dinner, openTasks, shoppingItems, pendingApprovals, transit } = ctx;

  switch (widget.type) {
    case 'clock_weather': {
      const w = energyWeather?.weather?.current;
      const temp = w && Number.isFinite(Number(w.temperatureC)) ? `${Math.round(Number(w.temperatureC))}°C` : '—';
      const cond = cleanStr(w?.condition || 'Vejrdata afventer', 26);
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: `${formatClock(now)} · ${temp}`,
        sub: `${cond} · ${formatDanishDate(now)}`.slice(0, 44),
        level: 'neutral',
        action: null,
      };
    }
    case 'dk2_energy': {
      const sp = energyWeather?.spotPrices;
      const cur = sp?.available ? sp.current?.priceDkkPerKwh : null;
      const cheapest = sp?.cheapestWindow || sp?.cheapestHour || null;
      const cheapText = cheapest
        ? `Billigst ${cleanStr(cheapest.label || cheapest.hour || '', 12)}: ${formatDkkPrice(cheapest.priceDkkPerKwh ?? cheapest.avgDkkPerKwh)}`
        : 'DK2 spotpris';
      const valid = cur != null && Number.isFinite(Number(cur));
      const level = !valid
        ? 'neutral'
        : Number(cur) <= 1.2 ? 'green' : Number(cur) >= 2.8 ? 'red' : 'yellow';
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: valid ? `${formatDkkPrice(cur)}/kWh` : 'Utilgængelig',
        ...(!ctx.stopped && valid ? energyDetail(sp, now) : {}),
        sub: cheapText.slice(0, 44),
        level,
        action: null,
      };
    }
    case 'next_event': {
      const next = calendarEvents[0] || null;
      if (!next) {
        return {
          id: widget.id,
          type: widget.type,
          title: widget.title,
          value: 'Ingen aftaler',
          sub: 'Kalenderen er fri i dag',
          level: 'green',
          action: null,
        };
      }
      const time = formatEventTime(next.start);
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: cleanStr(next.summary || next.title || 'Aftale', 28),
        sub: cleanStr(`${time ? `kl. ${time}` : 'I dag'}${next.location ? ` · ${next.location}` : ''}`, 44),
        level: 'neutral',
        action: null,
      };
    }
    case 'dinner_today': {
      const title = cleanStr(dinner?.dish || dinner?.title || '', 30);
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: title || 'Ikke planlagt',
        sub: title ? cleanStr(dinner?.dayLabel || 'Dagens madplan', 40) : 'Åbn Mad i ASTINUS',
        level: title ? 'green' : 'neutral',
        action: null,
      };
    }
    case 'tasks_top': {
      const top = openTasks[0] || null;
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: `${openTasks.length} aktive`,
        sub: top ? cleanStr(top.title, 44) : 'Alt klaret i dag',
        level: openTasks.length === 0 ? 'green' : openTasks.length > 5 ? 'yellow' : 'neutral',
        action: top && hasScope('act:tasks')
          ? { type: 'complete_task', taskId: top.id, label: 'Markér færdig' }
          : null,
      };
    }
    case 'shopping_count': {
      const count = shoppingItems.length;
      const preview = shoppingItems.slice(0, 3).map(i => cleanStr(i.name || i.title || i, 14)).filter(Boolean).join(', ');
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: `${count} varer`,
        sub: preview ? preview.slice(0, 44) : 'Indkøbslisten er tom',
        level: count > 0 ? 'neutral' : 'green',
        action: null,
      };
    }
    case 'approvals_badge': {
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: `${pendingApprovals} afventer`,
        sub: pendingApprovals > 0 ? 'Godkend i ASTINUS web/mobil' : 'Ingen ventende godkendelser',
        level: pendingApprovals > 0 ? 'yellow' : 'green',
        action: null,
      };
    }
    case 'transit_next': {
      if (transit?.mode === 'movia') {
        const { next, train, cancelled, feed } = transit;
        const busText = next && [next.line, next.effectiveTime].join(' ');
        const trainText = train && [train.line || 'Tog', train.effectiveTime].join(' ');
        const stale = next?.stale || ['offline', 'stale'].includes(feed);
        const warning = feed === 'offline' ? 'Live afbrudt' : 'Live forældet';
        return {
          id: widget.id, type: widget.type, action: null,
          ...(!ctx.stopped ? departureDetail(transit) : {}),
          title: cancelled ? cleanStr('Aflyst ' + cancelled.line + ' ' + cancelled.scheduledTime, 32) : widget.title,
          value: cleanStr([busText, trainText].filter(Boolean).join(' · ') || 'Ingen afgange', 32),
          sub: cleanStr([next?.label || 'Ingen bus', stale && warning].filter(Boolean).join(' · '), 44),
          level: cancelled || stale ? 'amber' : 'neutral',
        };
      }
      const dep = transit?.departures?.[0] || null;
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        ...(!ctx.stopped ? departureDetail(transit) : {}),
        value: dep ? cleanStr(`${dep.line || dep.name || ''} ${dep.effectiveTime || dep.time || ''}`.trim(), 28) : 'Ingen data',
        sub: dep ? cleanStr(dep.direction || dep.stop || '', 44) : 'Rejseplanen ikke aktiv',
        level: 'neutral',
        action: null,
      };
    }
    case 'deadlines': {
      const first = (Array.isArray(ctx.openDeadlines) ? ctx.openDeadlines : [])[0] || null;
      if (!first) {
        return {
          id: widget.id,
          type: widget.type,
          title: widget.title,
          value: 'Ingen frister',
          sub: 'Alt er opdateret',
          level: 'green',
          action: null,
        };
      }
      const days = Number(first.daysRemaining);
      const valText = !Number.isFinite(days)
        ? cleanStr(first.dueDate || 'Snart', 20)
        : days < 0 ? 'Overskredet!' : days === 0 ? 'I dag!' : `Om ${days} dage`;
      const level = Number.isFinite(days) && days <= 7 ? 'red' : Number.isFinite(days) && days <= 30 ? 'yellow' : 'green';
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: valText,
        sub: cleanStr(`${first.title} · ${first.dueDate || ''}`, 44),
        level,
        action: null,
      };
    }
    case 'elspot_window': {
      const win = ctx.elspotWindow || null;
      if (!win) {
        return {
          id: widget.id,
          type: widget.type,
          title: widget.title,
          value: 'Ingen data',
          sub: 'DK2 spotpris utilgængelig',
          level: 'neutral',
          action: null,
        };
      }
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: cleanStr(`${win.label || ''} · ${formatDkkPrice(win.avgDkkPerKwh)}`, 28),
        sub: cleanStr(win.isNow ? `Billigst NU · spar ${win.savingsDkk ?? 0} kr.` : `Spar ~${win.savingsDkk ?? 0} kr. ift. nu`, 44),
        level: win.isNow ? 'green' : 'yellow',
        action: null,
      };
    }
    case 'hue_scene': {
      const sceneId = cleanStr(widget.config?.sceneId, 80);
      const allowed = Boolean(sceneId && !ctx.stopped && hasScope('act:smarthome'));
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: sceneId ? 'Tryk for scene' : 'Mangler scene-ID',
        sub: allowed ? 'Philips Hue · 1-tryk' : (sceneId ? 'Kræver Smart Home-tilladelse' : 'Angiv scene-ID i layout'),
        level: allowed ? 'green' : 'neutral',
        action: allowed ? { type: 'hue_scene', sceneId } : null,
      };
    }
    case 'ha_action': {
      const { domain, service, entityId } = widget.config || {};
      const target = ctx.home?.targets.find(t => t.entityId === entityId);
      const desired = selectKioskHomeService(ctx.home, entityId, service);
      const allowed = Boolean(desired && target?.domain === domain && !ctx.stopped && hasScope('act:smarthome')
        && kioskHomeControlAllowed(ctx.homeControl, entityId));
      let value = !entityId ? 'Mangler enhed' : !ctx.home?.configured ? 'Ikke forbundet'
        : !ctx.home.available ? 'Utilgængelig' : !target ? 'Enhed ikke fundet'
          : ctx.home.stale ? 'Forældet' : target.label;
      if (ctx.stopped) value = 'Stoppet';
      const sub = allowed ? (domain === 'scene' ? 'Aktivér scene' : desired === 'turn_on' ? 'Tryk for at tænde' : 'Tryk for at slukke')
        : target && !ctx.home.stale ? (desired ? 'Kun visning' : 'Ingen handling') : 'Kontrollér Home Assistant';
      return {
        id: widget.id, type: widget.type, title: widget.title,
        value, sub, level: allowed || target?.state === 'on' ? 'green' : 'neutral',
        action: allowed ? { type: 'ha_action', domain, service: desired, entityId } : null,
        ...(domain === 'light' && !ctx.home?.stale && target ? { light: {
          brightnessPct: target.brightnessPct,
          ...(allowed && service === 'toggle' && kioskBrightnessControlAvailable(ctx.homeControl,target)
            ? { controls:kioskBrightnessControls(ctx.homeControl,target) } : {}),
        } } : {}),
      };
    }
    case 'sonos_zone': {
      const configuredId = cleanStr(widget.config?.entityId, 80).toLowerCase();
      const media = ctx.media || { configured: false, available: false, stale: false, zones: [] };
      const zone = selectKioskMediaZone(media, configuredId);

      const customTitle = widget.title && widget.title !== 'Sonos' ? widget.title : '';
      const groupSuffix = zone?.groupCount > 1 ? ` (+${zone.groupCount - 1})` : '';
      const tileTitle = cleanStr(customTitle || (zone ? `${zone.name}${groupSuffix}` : widget.title || 'Sonos'), 28);

      if (!media.configured) {
        return {
          id: widget.id,
          type: widget.type,
          title: tileTitle,
          value: 'Ikke forbundet',
          sub: 'Home Assistant / LAN-agent mangler',
          level: 'neutral',
          action: null,
        };
      }
      if (!media.available) {
        return {
          id: widget.id,
          type: widget.type,
          title: tileTitle,
          value: 'Utilgængelig',
          sub: 'Kunne ikke læse Home Assistant',
          level: 'red',
          action: null,
        };
      }
      if (!zone) {
        return {
          id: widget.id,
          type: widget.type,
          title: tileTitle,
          value: configuredId ? 'Zone ikke fundet' : 'Ingen zoner',
          sub: configuredId ? configuredId.slice(0, 44) : 'Tjek tilladte HA-enheder',
          level: 'neutral',
          action: null,
        };
      }

      const canControl = Boolean(
        !ctx.stopped
        && !media.stale
        && hasScope('act:smarthome')
        && kioskMediaControlAllowed(ctx.homeControl, zone)
        && (zone.desiredService === 'media_play' || zone.desiredService === 'media_pause'),
      );
      const action = canControl
        ? { type: 'ha_action', domain: 'media_player', service: zone.desiredService, entityId: zone.entityId }
        : null;

      let value = zone.stateLabel;
      if (ctx.stopped) value = 'Stoppet';
      else if (media.stale) value = `${zone.stateLabel} · Forældet`;
      else if (zone.isPlaying) value = canControl ? 'Spiller · Pause' : 'Spiller';
      else if (zone.desiredService === 'media_play') value = canControl ? 'På pause · Afspil' : zone.stateLabel;

      let sub = zone.nowPlaying;
      if (!sub) {
        if (zone.state === 'unavailable') sub = 'Højttaler utilgængelig';
        else if (!zone.desiredService) sub = 'Vælg musik på telefonen';
        else sub = zone.name;
      }
      if (!canControl && zone.desiredService && !media.stale && !ctx.stopped) {
        sub = sub ? `${sub} · Kun visning` : 'Kræver Smart Home-tilladelse';
      }

      const level = zone.state === 'unavailable'
        ? 'red'
        : media.stale || zone.state === 'paused' || zone.state === 'buffering'
          ? 'amber'
          : zone.isPlaying
            ? 'green'
            : 'neutral';

      return {
        id: widget.id,
        type: widget.type,
        title: tileTitle,
        value: cleanStr(value, 28),
        sub: cleanStr(sub, 44),
        level,
        action,
        media: {
          entityId: zone.entityId,
          name: zone.name,
          state: zone.state,
          stateLabel: zone.stateLabel,
          nowPlaying: zone.nowPlaying,
          desiredService: zone.desiredService,
          groupCount: zone.groupCount,
          volumePct: zone.volumePct,
          ...(canControl ? {
            controls: {
              ...kioskTrackControls(ctx.homeControl, zone),
              ...(zone.volumePct !== null && ['playing','paused','buffering'].includes(zone.state) ? {
              ...(zone.volumePct > 0 ? { volumeDown: { type:'ha_action',domain:'media_player',service:'volume_set',entityId:zone.entityId,
                volumeLevel:Math.min(85, Math.max(0,zone.volumePct-5))/100,expectedVolumePct:zone.volumePct }} : {}),
              ...(zone.volumePct < 85 ? { volumeUp: { type:'ha_action',domain:'media_player',service:'volume_set',entityId:zone.entityId,
                volumeLevel:Math.min(85,zone.volumePct+5)/100,expectedVolumePct:zone.volumePct }} : {}),
              } : {}),
            },
          } : {}),
        },
      };
    }
    case 'quick_playbook': {
      const playbookId = cleanStr(widget.config?.playbookId, 64);
      const allowed = Boolean(playbookId && hasScope('act:playbooks'));
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: playbookId ? 'Start playbook' : 'Mangler ID',
        sub: allowed ? '1-tryk automatisering' : 'Kræver Playbook-tilladelse',
        level: allowed ? 'green' : 'neutral',
        action: allowed ? { type: 'run_playbook', playbookId } : null,
      };
    }
    case 'quick_capture_btn': {
      const text = cleanStr(widget.config?.text, 160);
      const allowed = Boolean(text && hasScope('act:tasks'));
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: 'Hurtig fangst',
        sub: text ? text.slice(0, 44) : 'Angiv fangst-tekst i layout',
        level: allowed ? 'green' : 'neutral',
        action: allowed ? { type: 'quick_capture', text } : null,
      };
    }
    default:
      return {
        id: widget.id,
        type: widget.type,
        title: widget.title,
        value: '—',
        sub: '',
        level: 'neutral',
        action: null,
      };
  }
}

function resolveHeaderItem(kind, ctx) {
  const { now, energyWeather, pendingApprovals } = ctx;
  switch (kind) {
    case 'clock':
      return { type: 'clock', text: formatClock(now) };
    case 'date':
      return { type: 'date', text: formatDanishDate(now) };
    case 'weather': {
      const w = energyWeather?.weather?.current;
      const temp = w && Number.isFinite(Number(w.temperatureC)) ? `${Math.round(Number(w.temperatureC))}°C` : '—';
      return { type: 'weather', text: `${temp} ${cleanStr(w?.condition || '', 14)}`.trim() };
    }
    case 'dk2_price': {
      const cur = energyWeather?.spotPrices?.available ? energyWeather.spotPrices.current?.priceDkkPerKwh : null;
      return { type: 'dk2_price', text: cur != null && Number.isFinite(Number(cur)) ? formatDkkPrice(cur) : '—' };
    }
    case 'alerts':
      return { type: 'alerts', text: `${pendingApprovals} godk.` };
    default:
      return { type: kind, text: '' };
  }
}

export async function buildKioskSnapshot({
  layout,
  device = null,
  stopped = false,
  getEnergyWeather = null,
  getCalendarEvents = null,
  getDinnerToday = null,
  getOpenTasks = null,
  getShoppingItems = null,
  getPendingApprovalsCount = null,
  getTransit = null,
  getOpenDeadlines = null,
  getElspotWindow = null,
  getHomeState = null,
  getHomeControl = null,
  includeMedia = false,
  now = new Date(),
} = {}) {
  const effectiveLayout = normalizeKioskLayout(device?.layoutOverride || layout);
  const scopes = normalizeKioskScopes(device ? device.scopes : ['read:snapshot', 'act:smarthome', 'act:tasks', 'act:playbooks']);

  const neededTypes = new Set(effectiveLayout.headerWidgets);
  for (const page of effectiveLayout.pages) {
    for (const w of page.widgets) neededTypes.add(w.type);
  }

  const wantEnergyWeather = neededTypes.has('weather') || neededTypes.has('dk2_price') || neededTypes.has('clock_weather') || neededTypes.has('dk2_energy');
  const wantCalendar = neededTypes.has('next_event');
  const wantDinner = neededTypes.has('dinner_today');
  const wantTasks = neededTypes.has('tasks_top');
  const wantShopping = neededTypes.has('shopping_count');
  const wantApprovals = neededTypes.has('alerts') || neededTypes.has('approvals_badge');
  const wantTransit = neededTypes.has('transit_next');
  const wantDeadlines = neededTypes.has('deadlines');
  const wantElspotWindow = neededTypes.has('elspot_window');
  const wantMedia = neededTypes.has('sonos_zone') || Boolean(includeMedia);
  const wantHomeTargets = neededTypes.has('ha_action') || Boolean(includeMedia);
  const wantHomeControl = (wantMedia || wantHomeTargets) && scopes.includes('act:smarthome');

  const safeCall = async (fn, fallback) => {
    if (typeof fn !== 'function') return fallback;
    try { return await fn(); } catch { return fallback; }
  };

  const [energyWeather, calendarEvents, dinner, openTasks, shoppingItems, pendingApprovals, transit, openDeadlines, elspotWindow, rawHomeState, homeControl] = await Promise.all([
    wantEnergyWeather ? safeCall(getEnergyWeather, null) : null,
    wantCalendar ? safeCall(getCalendarEvents, []) : [],
    wantDinner ? safeCall(getDinnerToday, null) : null,
    wantTasks ? safeCall(getOpenTasks, []) : [],
    wantShopping ? safeCall(getShoppingItems, []) : [],
    wantApprovals ? safeCall(getPendingApprovalsCount, 0) : 0,
    wantTransit ? safeCall(getTransit, null) : null,
    wantDeadlines ? safeCall(getOpenDeadlines, []) : [],
    wantElspotWindow ? safeCall(getElspotWindow, null) : null,
    (wantMedia || wantHomeTargets) ? (typeof getHomeState === 'function' ? safeCall(getHomeState, { configured: true, entities: null }) : { configured: false, entities: [] }) : null,
    wantHomeControl ? safeCall(getHomeControl, null) : null,
  ]);
  const home = wantHomeTargets ? extractKioskHomeTargets(rawHomeState, now) : null;
  const media = wantMedia ? extractKioskMediaZones(rawHomeState, now) : null;
  // Owner inventory is separate from the projected tiles of a selected registered
  // device. An authenticated designer can pick zones, but the preview must show
  // exactly what the shared screen may see, not the owner's private metadata.
  const ownerMedia = includeMedia ? media : null;
  const deviceProjection = !includeMedia || Boolean(device?.id && device.id !== 'owner-preview');
  const tileMedia = media && deviceProjection ? {...media, zones:media.zones.map(zone=>({
    ...zone, mediaTitle:'',mediaArtist:'',mediaAlbum:'',source:'',
    nowPlaying: scopes.includes('read:media') && !media.stale && !stopped
      && ['playing','paused','buffering'].includes(zone.state)
      ? formatNowPlaying({mediaTitle:zone.mediaTitle,mediaArtist:zone.mediaArtist,source:''}) : ''
  }))} : media;

  const ctx = {
    now,
    stopped: Boolean(stopped),
    energyWeather,
    calendarEvents: Array.isArray(calendarEvents) ? calendarEvents : [],
    dinner,
    openTasks: Array.isArray(openTasks) ? openTasks : [],
    shoppingItems: Array.isArray(shoppingItems) ? shoppingItems : [],
    pendingApprovals: Number(pendingApprovals) || 0,
    transit,
    openDeadlines: Array.isArray(openDeadlines) ? openDeadlines : [],
    elspotWindow,
    media: tileMedia,
    homeControl,
    home,
  };

  const night = isNightModeActive(effectiveLayout.nightMode, now);

  const snapshot = {
    v: 1,
    ts: now.toISOString(),
    device: device
      ? { id: device.id, name: device.name, scopes,
          ...(includeMedia && device.firmwareCapabilities ? { firmwareCapabilities: device.firmwareCapabilities } : {}) }
      : { id: 'preview', name: 'Forhåndsvisning', scopes },
    status: {
      stopped: Boolean(stopped),
      banner: stopped ? 'ASTINUS er stoppet' : '',
      nightMode: night,
      brightness: night ? effectiveLayout.nightMode.brightness : 100,
      refreshSec: effectiveLayout.refreshSeconds,
    },
    alerts: {
      pendingApprovals: ctx.pendingApprovals,
      deadlinesCount: ctx.openDeadlines.length,
      nextDeadline: ctx.openDeadlines[0]
        ? {
          id: cleanStr(ctx.openDeadlines[0].id, 64),
          title: cleanStr(ctx.openDeadlines[0].title, 48),
          dueDate: cleanStr(ctx.openDeadlines[0].dueDate, 16),
          daysLeft: Number.isFinite(Number(ctx.openDeadlines[0].daysLeft)) ? Number(ctx.openDeadlines[0].daysLeft) : null,
        }
        : null,
      elspotWindow: ctx.elspotWindow
        ? {
          startHour: cleanStr(ctx.elspotWindow.startHour || ctx.elspotWindow.start, 24),
          endHour: cleanStr(ctx.elspotWindow.endHour || ctx.elspotWindow.end, 24),
          avgPriceDkk: Number.isFinite(Number(ctx.elspotWindow.avgPriceDkk)) ? Number(ctx.elspotWindow.avgPriceDkk) : null,
        }
        : null,
    },
    layout: {
      preset: effectiveLayout.preset,
      theme: effectiveLayout.theme,
      columns: effectiveLayout.columns,
      mediaFocus: effectiveLayout.mediaFocus,
      header: effectiveLayout.headerWidgets.map(h => resolveHeaderItem(h, ctx)),
      pages: effectiveLayout.pages.map(page => ({
        id: page.id,
        title: page.title,
        ...(page.arrangement ? { arrangement: page.arrangement } : {}),
        tiles: page.widgets.map(w => resolveTile(w, ctx, scopes)),
      })),
    },
  };
  if (effectiveLayout.mediaFocus && !stopped && tileMedia && !tileMedia.stale
      && (!deviceProjection || scopes.includes('read:media'))) {
    for (const page of snapshot.layout.pages) {
      const tile = page.tiles.find(t => t.type === 'sonos_zone' && t.media?.state === 'playing');
      if (tile) {
        snapshot.layout.focus = { mode: 'media', pageId: page.id, tileId: tile.id };
        break;
      }
    }
  }
  if (home && includeMedia) {
    snapshot.home = { ...home, ...kioskAgentInfo(homeControl), controlStatus: kioskControlStatus(homeControl,scopes,stopped), targets: home.targets.map(t => ({...t,
      canControl: Boolean(!stopped && !home.stale && t.desiredService && scopes.includes('act:smarthome') && kioskHomeControlAllowed(homeControl, t.entityId)),
      ...(!stopped && !home.stale && scopes.includes('act:smarthome') && kioskBrightnessControlAvailable(homeControl,t) ? { controls:kioskBrightnessControls(homeControl,t) } : {}) })) };
  }
  if (ownerMedia) {
    snapshot.media = {
      ...kioskAgentInfo(homeControl),
      configured: ownerMedia.configured,
      available: ownerMedia.available,
      observedAt: ownerMedia.observedAt,
      stale: ownerMedia.stale,
      controlStatus: kioskControlStatus(homeControl,scopes,stopped),
      canControl: !stopped && !ownerMedia.stale && scopes.includes('act:smarthome') && ownerMedia.zones.some(z => kioskMediaControlAllowed(homeControl, z)),
      zones: ownerMedia.zones.map(({ groupMembers, groupMembersComplete, trackRef, ...z }) => ({
        ...z, ...(!stopped && !ownerMedia.stale && scopes.includes('act:smarthome') ? { controls: kioskTrackControls(homeControl,{...z,groupMembers,groupMembersComplete,trackRef}) } : {}), groupControlBlocked: (groupMembers.length > 1 || !groupMembersComplete) && !kioskMediaControlAllowed(homeControl,{...z,groupMembers,groupMembersComplete}),
        canControl: !stopped && !ownerMedia.stale && scopes.includes('act:smarthome') && kioskMediaControlAllowed(homeControl,{...z,groupMembers,groupMembersComplete}) })),
    };
  }
  return snapshot;
}

export async function executeKioskAction({
  device,
  action,
  stopped = false,
  handlers = {},
} = {}) {
  const scopes = normalizeKioskScopes(device?.scopes || ['read:snapshot']);
  const type = cleanStr(action?.type, 40);
  if (!type) {
    throw Object.assign(new Error('Angiv handlingstype i action.type.'), { status: 400 });
  }

  if (type === 'ping') {
    return { ok: true, type: 'ping', message: 'Forbindelse OK', ts: new Date().toISOString() };
  }

  if (stopped) {
    throw Object.assign(new Error('ASTINUS er stoppet. Kiosk-handlinger er sat på pause.'), { status: 409, code: 'ASSISTANT_STOPPED' });
  }

  const requireScope = scope => {
    if (!scopes.includes(scope)) {
      throw Object.assign(new Error(`Denne skærm har ikke tilladelse til '${scope}'.`), { status: 403, code: 'KIOSK_SCOPE_DENIED' });
    }
  };

  switch (type) {
    case 'hue_scene': {
      requireScope('act:smarthome');
      const sceneId = cleanStr(action.sceneId, 80);
      if (!sceneId) throw Object.assign(new Error('Angiv sceneId.'), { status: 400 });
      if (typeof handlers.activateHueScene !== 'function') {
        throw Object.assign(new Error('Philips Hue er ikke tilgængelig.'), { status: 503 });
      }
      const result = await handlers.activateHueScene(sceneId);
      return { ok: true, type, message: 'Hue-scene aktiveret.', result };
    }
    case 'hue_light': {
      requireScope('act:smarthome');
      const lightId = cleanStr(action.lightId || action.id, 80);
      if (!lightId) throw Object.assign(new Error('Angiv lightId.'), { status: 400 });
      if (typeof handlers.setHueLight !== 'function') {
        throw Object.assign(new Error('Philips Hue er ikke tilgængelig.'), { status: 503 });
      }
      const payload = { id: lightId, on: action.on !== false };
      if (action.brightness !== undefined) payload.brightness = clampInt(action.brightness, 1, 100, 80);
      const result = await handlers.setHueLight(payload);
      return { ok: true, type, message: payload.on ? 'Lys tændt.' : 'Lys slukket.', result };
    }
    case 'ha_action': {
      requireScope('act:smarthome');
      const domain = cleanStr(action.domain, 32).toLowerCase();
      const service = cleanStr(action.service, 40).toLowerCase();
      const entityId = cleanStr(action.entityId, 80).toLowerCase();
      if (!SAFE_HA_DOMAINS.has(domain)) {
        throw Object.assign(new Error(`Home Assistant-domænet '${domain}' er ikke tilladt fra kiosk.`), { status: 403 });
      }
      if (!SAFE_HA_SERVICES.has(service)) {
        throw Object.assign(new Error(`Home Assistant-tjenesten '${service}' er ikke tilladt fra kiosk.`), { status: 403 });
      }
      if (!SAFE_ENTITY_RE.test(entityId)) {
        throw Object.assign(new Error('Ugyldigt entityId (fx light.stue).'), { status: 400 });
      }
      if (!entityId.startsWith(`${domain}.`)) {
        throw Object.assign(new Error(`Enheden '${entityId}' matcher ikke domænet '${domain}'.`), { status: 403 });
      }
      if (typeof handlers.homeAssistantAction !== 'function') {
        throw Object.assign(new Error('LAN Home Assistant agent er ikke tilgængelig.'), { status: 503 });
      }
      let volumeLevel;
      if (service === 'volume_set') {
        if (domain !== 'media_player' || typeof action.volumeLevel !== 'number' || !Number.isFinite(action.volumeLevel) || action.volumeLevel < 0 || action.volumeLevel > 0.85)
          throw Object.assign(new Error('Lydstyrke skal være et tal mellem 0 og 0,85.'), { status: 400 });
        volumeLevel = action.volumeLevel;
      }
      const expectedVolumePct = action.expectedVolumePct;
      if (expectedVolumePct !== undefined && (service !== 'volume_set' || !Number.isInteger(expectedVolumePct) || expectedVolumePct < 0 || expectedVolumePct > 100))
        throw Object.assign(new Error('Ugyldig forventet lydstyrke.'), { status: 400 });
      const expectedTrackRef = action.expectedTrackRef;
      if (TRACK_SERVICES.has(service) ? domain !== 'media_player' || typeof expectedTrackRef !== 'string' || !TRACK_REF_RE.test(expectedTrackRef) : expectedTrackRef !== undefined)
        throw Object.assign(new Error('Ugyldig afspilningsreference.'), { status: 400 });
      const { brightnessPct, expectedBrightnessPct } = action;
      const isBrightness = brightnessPct !== undefined || expectedBrightnessPct !== undefined;
      if (isBrightness && (domain !== 'light' || service !== 'turn_on'
        || ![brightnessPct, expectedBrightnessPct].every(v => Number.isInteger(v) && v >= 1 && v <= 100)
        || brightnessPct === expectedBrightnessPct))
        throw Object.assign(new Error('Ugyldig lysstyrke.'), { status: 400 });
      const result = await handlers.homeAssistantAction({ domain, service, entity_id: entityId,
        ...(isBrightness ? {brightnessPct,expectedBrightnessPct} : {}),
        ...(expectedTrackRef !== undefined ? { expectedTrackRef } : {}), ...(volumeLevel !== undefined ? { volumeLevel } : {}),
        ...(expectedVolumePct !== undefined ? { expectedVolumePct } : {}) });
      const msg = domain === 'media_player' && service === 'media_pause'
        ? `Pause sendt til ${entityId}.`
        : domain === 'media_player' && service === 'media_play'
          ? `Afspilning sendt til ${entityId}.`
          : service === 'volume_set' ? `Lydstyrke sendt til ${entityId}.` : `Handling sendt til ${entityId}.`;
      return { ok: true, type, status: 'accepted', message: msg, result };
    }
    case 'complete_task': {
      requireScope('act:tasks');
      const taskId = cleanStr(action.taskId, 64);
      if (!taskId) throw Object.assign(new Error('Angiv taskId.'), { status: 400 });
      if (typeof handlers.completeTask !== 'function') {
        throw Object.assign(new Error('Opgavemodulet er ikke tilgængeligt.'), { status: 503 });
      }
      const task = await handlers.completeTask(taskId);
      return { ok: true, type, message: `Opgave afsluttet: ${cleanStr(task?.title || taskId, 60)}` };
    }
    case 'quick_capture': {
      requireScope('act:tasks');
      const text = cleanStr(action.text, 160);
      if (text.length < 2) throw Object.assign(new Error('Angiv tekst til hurtig fangst.'), { status: 400 });
      if (typeof handlers.quickCapture !== 'function') {
        throw Object.assign(new Error('Hurtig fangst er ikke tilgængelig.'), { status: 503 });
      }
      const captured = await handlers.quickCapture(text);
      return { ok: true, type, message: cleanStr(captured?.summary || 'Fanget i ASTINUS.', 120), count: captured?.count || 1 };
    }
    case 'run_playbook': {
      requireScope('act:playbooks');
      const playbookId = cleanStr(action.playbookId, 64);
      if (!playbookId) throw Object.assign(new Error('Angiv playbookId.'), { status: 400 });
      if (typeof handlers.runPlaybook !== 'function') {
        throw Object.assign(new Error('Playbook-motoren er ikke tilgængelig.'), { status: 503 });
      }
      const out = await handlers.runPlaybook(playbookId);
      return { ok: true, type, message: `Playbook kørt: ${cleanStr(out?.playbook?.title || playbookId, 60)}` };
    }
    case 'approve_proposal': {
      requireScope('act:approvals');
      const proposalId = cleanStr(action.proposalId || action.id, 64);
      if (!proposalId) throw Object.assign(new Error('Angiv proposalId.'), { status: 400 });
      if (typeof handlers.approveProposal !== 'function') {
        throw Object.assign(new Error('Godkendelsesmotoren er ikke tilgængelig.'), { status: 503 });
      }
      const out = await handlers.approveProposal(proposalId);
      return { ok: true, type, message: cleanStr(out?.message || `Forslag godkendt: ${proposalId}`, 120), result: out };
    }
    case 'snooze_deadline': {
      requireScope('act:approvals');
      const deadlineId = cleanStr(action.deadlineId || action.id, 64);
      if (!deadlineId) throw Object.assign(new Error('Angiv deadlineId.'), { status: 400 });
      const hours = clampInt(action.hours, 1, 168, 24);
      if (typeof handlers.snoozeDeadline !== 'function') {
        throw Object.assign(new Error('Frist-modulet er ikke tilgængeligt.'), { status: 503 });
      }
      const out = await handlers.snoozeDeadline(deadlineId, hours);
      return { ok: true, type, message: cleanStr(out?.message || `Frist udsat ${hours} timer.`, 120), result: out };
    }
    default:
      throw Object.assign(new Error(`Kiosk-handling '${type}' er ikke tilladt.`), { status: 403, code: 'KIOSK_ACTION_FORBIDDEN' });
  }
}

export const KIOSK_BOARD_PROFILES = Object.freeze([
  { id: 'guition-4848s040', label: 'Guition 4848S040', width: 480, height: 480, summary: 'ESP32-S3 4" 480×480 RGB (ST7701S + GT911 + EU-86 vægboks)' },
  { id: 'waveshare-4inch-s3', label: 'Waveshare 4" S3', width: 480, height: 480, summary: 'Waveshare ESP32-S3-Touch-LCD-4 (ST7701S + TCA9554 + GT911)' },
  { id: 'sunton-4848s040', label: 'Sunton 4" RGB', width: 480, height: 480, summary: 'Sunton / JC4848W540 4" 480×480 RGB (ST7701S + GT911)' },
  { id: 'generic-480x320', label: '4" 480×320 Landskab', width: 480, height: 320, summary: 'ESP32-S3 N16R8 + 4.0" TFT SPI 480×320 V1.1 (ST7796S + XPT2046 dual-SPI)' },
  { id: 'generic-480x480', label: 'Generisk 480×480', width: 480, height: 480, summary: 'Skabelon til egne GPIO-pins' },
]);

/** Compute exact pixel-safe LVGL header/grid/footer geometry for any display resolution (e.g. 480x320 or 480x480). */
export function computeKioskDisplayGeometry(width = 480, height = 480) {
  const w = Math.max(240, Math.min(1280, Math.round(Number(width) || 480)));
  const h = Math.max(200, Math.min(1280, Math.round(Number(height) || 480)));
  const compact = h <= 340 || w <= 420;
  const headerHeight = compact ? 36 : 54;
  const topGap = compact ? 4 : 8;
  const footerHeight = compact ? 36 : 50;
  const bottomGap = compact ? 2 : 4;
  const gridY = headerHeight + topGap;
  const gridHeight = Math.max(120, h - headerHeight - topGap - footerHeight - bottomGap);
  const footerY = h - footerHeight;
  const gridPad = compact ? 6 : 10;
  return { width: w, height: h, compact, headerHeight, gridY, gridHeight, gridPad, footerY, footerHeight };
}

function boardHardwareYaml(boardId) {
  switch (boardId) {
    case 'waveshare-4inch-s3':
      return `output:
  - platform: ledc
    pin: GPIO4
    id: backlight_pwm

light:
  - platform: monochromatic
    output: backlight_pwm
    name: "Skærm lysstyrke"
    id: screen_backlight
    restore_mode: ALWAYS_ON

i2c:
  sda: GPIO15
  scl: GPIO7
  scan: false

tca9554:
  - id: io_expander
    address: 0x20

spi:
  id: lcd_spi
  clk_pin: GPIO2
  mosi_pin: GPIO1

touchscreen:
  platform: gt911
  id: touch_panel
  interrupt_pin: GPIO16
  reset_pin:
    tca9554: io_expander
    number: 1

display:
  - platform: mipi_rgb
    id: main_display
    model: CUSTOM
    dimensions: { width: 480, height: 480 }
    color_order: RGB
    pclk_frequency: 12MHz
    cs_pin: { tca9554: io_expander, number: 2 }
    reset_pin: { tca9554: io_expander, number: 0 }
    de_pin: GPIO40
    hsync_pin: GPIO38
    vsync_pin: GPIO39
    pclk_pin: GPIO41
    data_pins:
      red:   [GPIO46, GPIO3, GPIO8, GPIO18, GPIO17]
      green: [GPIO14, GPIO13, GPIO12, GPIO11, GPIO10, GPIO9]
      blue:  [GPIO5, GPIO45, GPIO48, GPIO47, GPIO21]`;
    case 'sunton-4848s040':
      return `output:
  - platform: ledc
    pin: GPIO38
    id: backlight_pwm

light:
  - platform: monochromatic
    output: backlight_pwm
    name: "Skærm lysstyrke"
    id: screen_backlight
    restore_mode: ALWAYS_ON

i2c:
  sda: GPIO19
  scl: GPIO45
  scan: false

spi:
  id: lcd_spi
  clk_pin: GPIO48
  mosi_pin: GPIO47

touchscreen:
  platform: gt911
  id: touch_panel

display:
  - platform: mipi_rgb
    id: main_display
    model: CUSTOM
    dimensions: { width: 480, height: 480 }
    color_order: RGB
    pclk_frequency: 12MHz
    cs_pin: GPIO39
    de_pin: GPIO18
    hsync_pin: GPIO16
    vsync_pin: GPIO17
    pclk_pin: GPIO21
    data_pins:
      red:   [GPIO11, GPIO12, GPIO13, GPIO14, GPIO0]
      green: [GPIO8, GPIO20, GPIO3, GPIO46, GPIO9, GPIO10]
      blue:  [GPIO4, GPIO5, GPIO6, GPIO7, GPIO15]`;
    case 'generic-480x320':
      return `# ESP32-S3 N16R8 + Red PCB 4.0" TFT SPI 480x320 V1.1 (ST7796S + XPT2046)
# Backlight LED is wired directly to the second 3V3 pin (always on; no PWM GPIO).
# LCD MISO (SDO) is intentionally unconnected (write-only SPI).
spi:
  - id: lcd_spi
    clk_pin: GPIO12
    mosi_pin: GPIO11
  - id: touch_spi
    clk_pin: GPIO18
    mosi_pin: GPIO16
    miso_pin: GPIO15

display:
  - platform: mipi_spi
    id: main_display
    spi_id: lcd_spi
    model: ST7796
    dimensions:
      width: 480
      height: 320
    transform:
      swap_xy: true
      mirror_x: true
      mirror_y: false
    cs_pin: GPIO10
    dc_pin: GPIO9
    reset_pin: GPIO4
    data_rate: 10MHz
    color_order: bgr
    invert_colors: false
    update_interval: never

touchscreen:
  - platform: xpt2046
    id: touch_panel
    spi_id: touch_spi
    display: main_display
    cs_pin: GPIO17
    interrupt_pin: GPIO8
    update_interval: 50ms
    threshold: 400
    calibration:
      x_min: 200
      x_max: 3900
      y_min: 200
      y_max: 3900`;
    case 'generic-480x480':
      return `output:
  - platform: ledc
    pin: GPIO38
    id: backlight_pwm

light:
  - platform: monochromatic
    output: backlight_pwm
    name: "Skærm lysstyrke"
    id: screen_backlight
    restore_mode: ALWAYS_ON

i2c:
  sda: GPIO19
  scl: GPIO45
  scan: false

touchscreen:
  platform: gt911
  id: touch_panel

# Indsæt dit boards mipi_rgb / st7701s display-sektion her`;
    case 'guition-4848s040':
    default:
      return `output:
  - platform: ledc
    pin: GPIO38
    id: backlight_pwm

light:
  - platform: monochromatic
    output: backlight_pwm
    name: "Skærm lysstyrke"
    id: screen_backlight
    restore_mode: ALWAYS_ON

i2c:
  sda: GPIO19
  scl: GPIO45
  scan: false

spi:
  id: lcd_spi
  clk_pin: GPIO48
  mosi_pin: GPIO47

touchscreen:
  platform: gt911
  id: touch_panel
  transform:
    mirror_x: false
    mirror_y: false

display:
  - platform: mipi_rgb
    id: main_display
    model: GUITION-4848S040
    dimensions: { width: 480, height: 480 }
    cs_pin: GPIO39
    de_pin: GPIO18
    hsync_pin: GPIO16
    vsync_pin: GPIO17
    pclk_pin: GPIO21
    data_pins:
      red:   [GPIO11, GPIO12, GPIO13, GPIO14, GPIO0]
      green: [GPIO8, GPIO20, GPIO3, GPIO46, GPIO9, GPIO10]
      blue:  [GPIO4, GPIO5, GPIO6, GPIO7, GPIO15]`;
  }
}

export function verifiedKioskOrigin(value) {
  const invalid = () => new Error('Angiv en HTTPS-adresse med værtsnavn og eventuel port i ASTINUS_KIOSK_HTTPS_ORIGIN.');
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/?$/i.test(value)) throw invalid();
  let url;
  try { url = new URL(value); } catch { throw invalid(); }
  if (url.port === '0' || !url.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) throw invalid();
  return url.origin;
}

export function renderEspHomeYaml({
  deviceName = 'astinus-kiosk-4inch',
  friendlyName = 'ASTINUS 4" Display',
  serverUrl = 'https://astinus.local:8767',
  layout = null,
  board = 'guition-4848s040',
} = {}) {
  const safeSlug = cleanStr(deviceName, 32)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'astinus-kiosk-4inch';
  const safeFriendly = cleanStr(friendlyName, 40).replace(/[$\u0085\u2028\u2029]/g, ' ') || 'ASTINUS 4" Display';
  const safeOrigin = verifiedKioskOrigin(serverUrl);
  const boardProfile = KIOSK_BOARD_PROFILES.find(b => b.id === board) || KIOSK_BOARD_PROFILES[0];
  const effective = normalizeKioskLayout(layout);
  const bgHex = effective.theme === 'light' ? '0xF4F6F8' : effective.theme === 'midnight' ? '0x05070E' : '0x0F172A';
  const cardHex = effective.theme === 'light' ? '0xFFFFFF' : effective.theme === 'midnight' ? '0x0E1424' : '0x1E293B';
  const textHex = effective.theme === 'light' ? '0x0F172A' : '0xF8FAFC';
  const accentHex = effective.theme === 'light' ? '0x2563EB' : '0x38BDF8';

  const tileSlots = effective.columns === 3 ? 6 : 4;
  const tileWidgetBlocks = Array.from({ length: tileSlots }, (_, i) => `              - button:
                  id: tile_${i}
                  bg_color: ${cardHex}
                  radius: 14
                  widgets:
                    - label: { id: tile_${i}_title, text: "Henter...", align: TOP_LEFT }
                    - label: { id: tile_${i}_val, text: "--", align: CENTER, text_color: ${accentHex} }
                    - label: { id: tile_${i}_sub, text: "", align: BOTTOM_LEFT }
                  on_click:
                    - script.execute: { id: trigger_tile_action, tile_index: ${i} }`).join('\n');
  const titleIds = Array.from({ length: tileSlots }, (_, i) => `id(tile_${i}_title)`).join(', ');
  const valIds = Array.from({ length: tileSlots }, (_, i) => `id(tile_${i}_val)`).join(', ');
  const subIds = Array.from({ length: tileSlots }, (_, i) => `id(tile_${i}_sub)`).join(', ');

  const geo = computeKioskDisplayGeometry(boardProfile.width || 480, boardProfile.height || 480);

  return `# ASTINUS v8.18.0 — ESP32-S3 4" ${geo.width}x${geo.height} Touchscreen Controller (ESPHome + LVGL)
# Board profile: ${boardProfile.label} (${boardProfile.summary})
# Put wifi_ssid, wifi_password, and astinus_kiosk_bearer ("Bearer astk_...") in secrets.yaml!
# Copy the trusted public CA certificate to ubuntu-ca.pem next to this YAML before building.
# Check the HTTPS hostname against the certificate. Never include a private key.
# Display layout is server-driven via GET ${safeOrigin}/api/kiosk/snapshot — edit layout in ASTINUS Web UI without reflashing!

substitutions:
  device_name: "${safeSlug}"
  friendly_name: '${safeFriendly.replace(/'/g, "''")}'
  astinus_url: "${safeOrigin}"
  poll_interval: "${effective.refreshSeconds}s"
  grid_columns: "${effective.columns}"
  display_width: "${geo.width}"
  display_height: "${geo.height}"

esphome:
  name: \${device_name}
  friendly_name: \${friendly_name}
  platformio_options:
    board_build.flash_mode: dio

esp32:
  board: esp32-s3-devkitc-1
  framework:
    type: esp-idf

psram:
  mode: octal
  speed: 80MHz

logger:
  level: INFO

wifi:
  ssid: !secret wifi_ssid
  password: !secret wifi_password
  ap:
    ssid: "\${device_name}-setup"

http_request:
  useragent: "ASTINUS-ESP32-Kiosk/8.18"
  timeout: 8s
  follow_redirects: false
  verify_ssl: true
  ca_certificate_path: ubuntu-ca.pem

time:
  - platform: sntp
    id: kiosk_clock
    timezone: Europe/Copenhagen
    on_time_sync:
      then:
        - script.execute: poll_astinus_snapshot

${boardHardwareYaml(boardProfile.id)}

lvgl:
  buffer_size: 25%
  theme:
    obj:
      bg_color: ${bgHex}
      text_color: ${textHex}
  pages:
    - id: main_page
      bg_color: ${bgHex}
      widgets:
        - obj:
            id: header_bar
            width: ${geo.width}
            height: ${geo.headerHeight}
            bg_color: ${cardHex}
            border_width: 0
            layout:
              type: FLEX
              flex_flow: ROW
              flex_align_main: SPACE_BETWEEN
              flex_align_cross: CENTER
            widgets:
              - label:
                  id: hdr_left
                  text: "ASTINUS"
                  text_color: ${accentHex}
              - label:
                  id: hdr_mid
                  text: "--:--"
              - label:
                  id: hdr_right
                  text: "-- kr"
        - obj:
            id: tile_grid
            y: ${geo.gridY}
            width: ${geo.width}
            height: ${geo.gridHeight}
            bg_opa: TRANSP
            border_width: 0
            pad_all: ${geo.gridPad}
            layout:
              type: GRID
              grid_columns: [${Array.from({ length: effective.columns }, () => 'FR(1)').join(', ')}]
              grid_rows: [FR(1), FR(1)]
            widgets:
${tileWidgetBlocks}
        - obj:
            id: footer_nav
            y: ${geo.footerY}
            width: ${geo.width}
            height: ${geo.footerHeight}
            bg_color: ${cardHex}
            layout:
              type: FLEX
              flex_flow: ROW
              flex_align_main: SPACE_EVENLY
              flex_align_cross: CENTER
            widgets:
              - button:
                  id: prev_page_btn
                  widgets: [{ label: { text: "< Side" } }]
                  on_click:
                    - lambda: |-
                        if (id(active_page) > 0) id(active_page) -= 1;
                    - script.execute: poll_astinus_snapshot
              - label:
                  id: page_title_lbl
                  text: "${cleanStr(effective.pages[0]?.title || 'Overblik', 20)}"
              - button:
                  id: next_page_btn
                  widgets: [{ label: { text: "Side >" } }]
                  on_click:
                    - lambda: |-
                        id(active_page) = (id(active_page) + 1) % max(1, id(total_pages));
                    - script.execute: poll_astinus_snapshot

globals:
  - id: active_page
    type: int
    initial_value: "0"
  - id: total_pages
    type: int
    initial_value: "${effective.pages.length}"
  - id: tile_actions
    type: std::vector<std::string>
    initial_value: '{"", "", "", "", "", ""}'

interval:
  - interval: \${poll_interval}
    then:
      - script.execute: poll_astinus_snapshot

script:
  - id: poll_astinus_snapshot
    then:
      - http_request.get:
          url: "\${astinus_url}/api/kiosk/snapshot"
          request_headers:
            Authorization: !secret astinus_kiosk_bearer
            Accept: "application/json"
          capture_response: true
          max_response_buffer_size: 32kB
          on_response:
            then:
              - lambda: |-
                  if (response->status_code != 200) return;
                  json::parse_json(body, [](JsonObject root) -> bool {
${boardProfile.id === 'generic-480x320' ? '                    // Backlight LED is hardwired to 3V3 on this board (always on).' : `                    int bright = root["status"]["brightness"] | 100;
                    auto call = id(screen_backlight).turn_on();
                    call.set_brightness(bright / 100.0f);
                    call.perform();`}

                    JsonArray hdr = root["layout"]["header"].as<JsonArray>();
                    if (hdr.size() > 0) lv_label_set_text(id(hdr_left), hdr[0]["text"] | "ASTINUS");
                    if (hdr.size() > 1) lv_label_set_text(id(hdr_mid), hdr[1]["text"] | "");
                    if (hdr.size() > 2) lv_label_set_text(id(hdr_right), hdr[2]["text"] | "");

                    JsonArray pages = root["layout"]["pages"].as<JsonArray>();
                    id(total_pages) = max(1, (int)pages.size());
                    int p = id(active_page) % id(total_pages);
                    JsonObject page = pages[p];
                    lv_label_set_text(id(page_title_lbl), page["title"] | "ASTINUS");

                    JsonArray tiles = page["tiles"].as<JsonArray>();
                    lv_obj_t* titles[${tileSlots}] = {${titleIds}};
                    lv_obj_t* vals[${tileSlots}]   = {${valIds}};
                    lv_obj_t* subs[${tileSlots}]   = {${subIds}};
                    for (int i = 0; i < ${tileSlots}; i++) {
                      if (i < (int)tiles.size()) {
                        lv_label_set_text(titles[i], tiles[i]["title"] | "");
                        lv_label_set_text(vals[i], tiles[i]["value"] | "");
                        lv_label_set_text(subs[i], tiles[i]["sub"] | "");
                        std::string act;
                        if (!tiles[i]["action"].isNull()) serializeJson(tiles[i]["action"], act);
                        id(tile_actions)[i] = act;
                      } else {
                        lv_label_set_text(titles[i], "");
                        lv_label_set_text(vals[i], "");
                        lv_label_set_text(subs[i], "");
                        id(tile_actions)[i] = "";
                      }
                    }
                    return true;
                  });

  - id: trigger_tile_action
    parameters:
      tile_index: int
    then:
      - if:
          condition:
            lambda: 'return tile_index < 0 || tile_index >= (int)id(tile_actions).size() || id(tile_actions)[tile_index].empty();'
          then:
            - script.stop: trigger_tile_action
      - http_request.post:
          url: "\${astinus_url}/api/kiosk/action"
          request_headers:
            Authorization: !secret astinus_kiosk_bearer
            Content-Type: "application/json"
          body: !lambda 'return id(tile_actions)[tile_index];'
          on_response:
            then:
              - script.execute: poll_astinus_snapshot
`;
}
