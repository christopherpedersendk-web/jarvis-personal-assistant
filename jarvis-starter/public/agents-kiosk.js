// Extracted Kiosk Controller UI module for ASTINUS v9.3.0 (from view-agents.js).
(() => {
  const LEVEL_LABELS = Object.freeze({
    green: 'Normal',
    amber: 'Advarsel',
    yellow: 'Advarsel',
    red: 'Driftsafbrydelse',
    neutral: 'Neutral',
  });

  // Explicitly labeled browser-only replay scenarios using ONLY existing ESP32 snapshot tile fields
  // (title, value, sub, level). Never persisted to server or ESP32 payload.
  const HALLWAY_SCENARIOS = Object.freeze([
    {
      id: 'live',
      label: 'Aktuelt snapshot',
      simulated: false,
      description: 'Viser seneste rigtige snapshot fra serveren uden simulering.',
      tile: null,
    },
    {
      id: 'bus_train',
      label: 'Simulér: Bus + tog',
      simulated: true,
      description: 'SIMULERET: Bus og S-tog kører planmæssigt i entrévisningen.',
      tile: {
        title: 'Næste afgang · Emdrup St.',
        value: '5C 08:14 · B 08:17',
        sub: 'Planlagt +1 min · Bus og S-tog',
        level: 'green',
      },
    },
    {
      id: 'cancellation',
      label: 'Simulér: Aflysning',
      simulated: true,
      description: 'SIMULERET: Næste busafgang er aflyst; efterfølgende bus og S-tog vises.',
      tile: {
        title: 'Aflyst 5C 08:14',
        value: '5C 08:26 · B 08:17',
        sub: 'Næste bus 08:26 · Aflysning registreret',
        level: 'amber',
      },
    },
    {
      id: 'stale',
      label: 'Simulér: Forældet',
      simulated: true,
      description: 'SIMULERET: Live-prognoser er forældede; køreplan vises med advarsel.',
      tile: {
        title: 'Næste afgang · Emdrup St.',
        value: '5C 08:14 · B 08:17',
        sub: 'Planlagt · Live forældet',
        level: 'amber',
      },
    },
    {
      id: 'outage',
      label: 'Simulér: Afbrydelse',
      simulated: true,
      description: 'SIMULERET: Live-tjenesten er afbrudt; køreplan vises som reserve.',
      tile: {
        title: 'Næste afgang · Emdrup St.',
        value: '5C 08:14 · B 08:17',
        sub: 'Køreplan · Live afbrudt',
        level: 'red',
      },
    },
    {
      id: 'no_data',
      label: 'Simulér: Ingen data',
      simulated: true,
      description: 'SIMULERET: Hverken bus- eller togdata er tilgængelige.',
      tile: {
        title: 'Næste afgang',
        value: 'Ingen data',
        sub: 'Ingen bus- eller togdata tilgængelig',
        level: 'neutral',
      },
    },
    {
      id: 'long_labels',
      label: 'Simulér: Lange etiketter',
      simulated: true,
      description: 'SIMULERET: Ekstra lange danske stations- og retningstekster til layoutkontrol.',
      tile: {
        title: 'Københavns Hovedbanegård · Perron 4',
        value: '5C 08:14 (+4m) · Linje B 08:19',
        sub: 'Midlertidig omlægning ved Nørrebro Station · Live forældet',
        level: 'amber',
      },
    },
    {
      id: 'sonos_playing',
      label: 'Simulér: Sonos spiller',
      simulated: true,
      description: 'SIMULERET: Sonos i køkkenet afspiller musik i forhåndsvisningen (ingen rigtig afspilning ændres).',
      tile: {
        title: 'Køkken (+1)',
        value: 'Spiller · Pause',
        sub: 'DR P3 · Eftermiddag',
        level: 'green',
      },
    },
  ]);

  const SONOS_STATE_LABELS = Object.freeze({
    playing: 'Spiller',
    paused: 'På pause',
    buffering: 'Indlæser',
    idle: 'Inaktiv',
    standby: 'Standby',
    off: 'Slukket',
    on: 'Tændt',
    unavailable: 'Utilgængelig',
  });

  const PREVIEW_MODES = Object.freeze([
    { id: 'auto', label: 'Automatisk' },
    { id: 'overview', label: 'Overblik' },
    { id: 'music', label: 'Musik' },
    { id: 'home', label: 'Hjem' },
  ]);

  const MAX_VOLUME_PCT = 85;
  const VOLUME_STEP_PCT = 5;

  const SONOS_CONTROL_LABELS = Object.freeze({
    controllable: 'Kan styres',
    read_only: 'Kun visning',
    group_blocked: 'Gruppe blokeret',
    empty_queue: 'Ingen aktiv kø',
    stale: 'Forældet',
    stopped: 'Stoppet',
    unavailable: 'Utilgængelig',
  });

  const BACKEND_CONTROL_STATUS_HINTS = Object.freeze({
    'outdated-agent': 'LAN-agenten på værten skal opdateres/genstartes før udvidet styring er aktiv.',
    'write-token-missing': 'Skrivetoken mangler på LAN-agenten — kun visning.',
    'writes-disabled': 'Skriveadgang til Home Assistant er slået fra — kun visning.',
    'allowlist-empty': 'Ingen tilladte HA-enheder på allowlist — kun visning.',
    'scope-denied': 'Kræver Smart Home-tilladelse — kun visning.',
  });

  function clampVolumeLevel(rawPct) {
    const numeric = Number(rawPct);
    const pct = Number.isFinite(numeric)
      ? Math.max(0, Math.min(MAX_VOLUME_PCT, Math.round(numeric)))
      : 0;
    return { pct, volumeLevel: Number((pct / 100).toFixed(2)) };
  }

  function formatCopenhagenClock(iso) {
    if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return '';
    try {
      return new Date(iso).toLocaleTimeString('da-DK', {
        timeZone: 'Europe/Copenhagen',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      return '';
    }
  }

  function normalizeSonosMedia(rawMedia, { stopped = false } = {}) {
    if (!rawMedia || typeof rawMedia !== 'object' || rawMedia.configured === false) {
      return {
        status: 'not_configured',
        configured: false,
        available: false,
        stale: false,
        canControl: false,
        anyControllable: false,
        backendControlStatus: '',
        controlHint: '',
        observedText: '',
        zones: [],
      };
    }
    if (rawMedia.available === false) {
      return {
        status: 'unavailable',
        configured: true,
        available: false,
        stale: false,
        canControl: false,
        anyControllable: false,
        backendControlStatus: String(rawMedia.controlStatus || ''),
        controlHint: '',
        observedText: '',
        zones: [],
      };
    }
    const stale = rawMedia.stale === true;
    const backendControlStatus = String(rawMedia.controlStatus || '').trim();
    const controlHint = Object.hasOwn(BACKEND_CONTROL_STATUS_HINTS, backendControlStatus)
      ? BACKEND_CONTROL_STATUS_HINTS[backendControlStatus]
      : '';
    const globalCanControl = !stopped && !stale && rawMedia.canControl !== false;
    const zones = (Array.isArray(rawMedia.zones) ? rawMedia.zones : [])
      .filter(z => z && typeof z.entityId === 'string' && /^media_player\.[a-z0-9_]{1,64}$/i.test(z.entityId))
      .map(z => {
        const state = String(z.state || 'unknown').toLowerCase();
        const isPlaying = z.isPlaying === true || state === 'playing' || state === 'buffering';
        const desiredService = z.desiredService === 'media_pause' || z.desiredService === 'media_play'
          ? z.desiredService
          : (isPlaying ? 'media_pause' : (state === 'paused' ? 'media_play' : null));
        const mediaTitle = String(z.mediaTitle || '').trim();
        const mediaArtist = String(z.mediaArtist || '').trim();
        const source = String(z.source || '').trim();
        const combinedTrack = [mediaArtist, mediaTitle].filter(Boolean).join(' – ');
        const nowPlaying = String(z.nowPlaying || '').trim() || combinedTrack || source;
        const volumePct = z.volumePct !== null && z.volumePct !== undefined && Number.isFinite(Number(z.volumePct))
          ? Math.max(0, Math.min(100, Math.round(Number(z.volumePct))))
          : null;
        const groupControlBlocked = z.groupControlBlocked === true;
        const zoneCanControl = globalCanControl && !groupControlBlocked && (typeof z.canControl === 'boolean' ? z.canControl : true);
        const canToggle = Boolean(zoneCanControl && desiredService);
        const canSetVolume = Boolean(
          zoneCanControl
          && volumePct !== null
          && (state === 'playing' || state === 'paused' || state === 'buffering'),
        );
        const rawControls = z.controls && typeof z.controls === 'object' ? z.controls : null;
        const controls = zoneCanControl && rawControls
          ? {
              previousTrack: rawControls.previousTrack && typeof rawControls.previousTrack === 'object' ? rawControls.previousTrack : null,
              nextTrack: rawControls.nextTrack && typeof rawControls.nextTrack === 'object' ? rawControls.nextTrack : null,
              volumeUp: rawControls.volumeUp && typeof rawControls.volumeUp === 'object' ? rawControls.volumeUp : null,
              volumeDown: rawControls.volumeDown && typeof rawControls.volumeDown === 'object' ? rawControls.volumeDown : null,
            }
          : null;
        const controlStatus = state === 'unavailable'
          ? 'unavailable'
          : stopped
            ? 'stopped'
            : stale
              ? 'stale'
              : groupControlBlocked
                ? 'group_blocked'
                : !zoneCanControl
                  ? 'read_only'
                  : !desiredService
                    ? 'empty_queue'
                    : 'controllable';
        return {
          entityId: z.entityId.toLowerCase(),
          name: String(z.name || z.entityId).trim(),
          state,
          stateLabel: String(z.stateLabel || (Object.hasOwn(SONOS_STATE_LABELS, state) ? SONOS_STATE_LABELS[state] : 'Ukendt')),
          isPlaying,
          mediaTitle,
          mediaArtist,
          source,
          nowPlaying,
          groupCount: Number(z.groupCount) > 1 ? Number(z.groupCount) : 0,
          groupControlBlocked,
          volumePct,
          canControl: zoneCanControl,
          desiredService,
          actionLabel: desiredService === 'media_pause' ? 'Pause' : desiredService === 'media_play' ? 'Afspil' : '',
          canToggle,
          canSetVolume,
          controls,
          controlStatus,
          controlLabel: SONOS_CONTROL_LABELS[controlStatus] || 'Kun visning',
        };
      });
    const anyControllable = zones.some(z => z.canControl);
    const canControl = globalCanControl && (zones.length === 0 || anyControllable);
    const status = stopped
      ? 'stopped'
      : stale
        ? 'stale'
        : zones.length === 0
          ? 'empty'
          : 'ready';
    return {
      status,
      configured: true,
      available: true,
      stale,
      canControl,
      anyControllable,
      backendControlStatus,
      controlHint,
      observedText: formatCopenhagenClock(rawMedia.observedAt),
      zones,
    };
  }

  function getScenario(id = 'live') {
    return HALLWAY_SCENARIOS.find(s => s.id === id) || HALLWAY_SCENARIOS[0];
  }

  function levelLabel(level) {
    return Object.hasOwn(LEVEL_LABELS, level) ? LEVEL_LABELS[level] : 'Neutral';
  }

  function buildTileAccessibleText({ title, value, sub, level = 'neutral', simulated = false }) {
    const prefix = simulated ? '[SIMULERET] ' : '';
    const status = levelLabel(level);
    return `${prefix}${title}: ${value}${sub ? ` — ${sub}` : ''} (Status: ${status})`;
  }

  function resolvePreviewTiles(pageWidgets, liveTiles, scenarioId = 'live', widgetMetaFn = () => ({ defaultTitle: '', label: '', interactive: false })) {
    const scenario = getScenario(scenarioId);
    const widgets = Array.isArray(pageWidgets) ? pageWidgets : [];
    const live = Array.isArray(liveTiles) ? liveTiles : [];
    const simTargetType = scenario.id === 'sonos_playing' ? 'sonos_zone' : 'transit_next';
    let simMatched = false;

    const tiles = widgets.map(w => {
      const liveTile = live.find(t => t.id === w.id) || null;
      const meta = widgetMetaFn(w.type);
      const isTransit = w.type === 'transit_next';
      const isSonos = w.type === 'sonos_zone';
      if (w.type === simTargetType && scenario.simulated && scenario.tile) {
        simMatched = true;
        return {
          id: w.id,
          type: w.type,
          title: scenario.tile.title,
          value: scenario.tile.value,
          sub: scenario.tile.sub,
          level: scenario.tile.level || 'neutral',
          simulated: true,
          action: null,
          media: null,
        };
      }
      const title = ((isTransit || isSonos) && liveTile?.title) || w.title || meta.defaultTitle || w.type;
      const value = liveTile?.value || (meta.interactive ? 'Tryk' : 'Live data');
      const sub = liveTile?.sub || meta.label || '';
      const level = liveTile?.level || 'neutral';
      return {
        id: w.id,
        type: w.type,
        title,
        value,
        sub,
        level,
        simulated: false,
        action: scenario.simulated ? null : (liveTile?.action || null),
        media: scenario.simulated ? null : (liveTile?.media || null),
      };
    });

    if (scenario.simulated && scenario.tile && !simMatched) {
      tiles.unshift({
        id: `preview-sim-${simTargetType}`,
        type: simTargetType,
        title: scenario.tile.title,
        value: scenario.tile.value,
        sub: scenario.tile.sub,
        level: scenario.tile.level || 'neutral',
        simulated: true,
        action: null,
        media: null,
      });
    }
    return { scenario, tiles };
  }

  function resolveDynamicPreview({
    layout,
    preview,
    activePageIdx = 0,
    requestedMode = 'auto',
    scenarioId = 'live',
    widgetMetaFn = () => ({ defaultTitle: '', label: '', interactive: false }),
  } = {}) {
    const pages = Array.isArray(layout?.pages) && layout.pages.length
      ? layout.pages
      : [{ id: 'home', title: 'Overblik', widgets: [] }];
    const pIdx = Math.max(0, Math.min(activePageIdx, pages.length - 1));
    const activePage = pages[pIdx];
    const livePages = Array.isArray(preview?.layout?.pages) ? preview.layout.pages : [];
    const livePage = livePages[pIdx] || livePages.find(p => p.id === activePage.id) || null;
    const { scenario, tiles } = resolvePreviewTiles(activePage.widgets || [], livePage?.tiles || [], scenarioId, widgetMetaFn);

    const stopped = preview?.status?.stopped === true;
    const media = normalizeSonosMedia(preview?.media, { stopped });
    const allLiveTiles = livePages.flatMap(p => (Array.isArray(p?.tiles) ? p.tiles : []));
    const allWidgets = pages.flatMap(p => (Array.isArray(p?.widgets) ? p.widgets : []));

    const focusHint = preview?.layout?.focus && typeof preview.layout.focus === 'object' ? preview.layout.focus : null;
    const focusTileFromHint = focusHint?.mode === 'media'
      ? (allLiveTiles.find(t => t.id === focusHint.tileId) || tiles.find(t => t.id === focusHint.tileId) || null)
      : null;
    const focusZoneFromHint = focusTileFromHint?.action?.entityId
      ? media.zones.find(z => z.entityId === String(focusTileFromHint.action.entityId).toLowerCase())
      : (focusTileFromHint?.media?.entityId
        ? media.zones.find(z => z.entityId === String(focusTileFromHint.media.entityId).toLowerCase())
        : null);
    const livePlayingZone = media.zones.find(z => z.state === 'playing') || null;
    const mediaFocusEnabled = layout?.mediaFocus === true || (layout?.mediaFocus !== false && focusHint?.mode === 'media');
    const canAutoFocusLive = !scenario.simulated
      && !stopped
      && !media.stale
      && mediaFocusEnabled
      && focusHint?.mode === 'media'
      && (focusZoneFromHint ? focusZoneFromHint.state === 'playing' : (livePlayingZone !== null || Boolean(focusTileFromHint)));

    const modeKey = ['auto', 'overview', 'music', 'home'].includes(requestedMode) ? requestedMode : 'auto';
    let effectiveMode = 'overview';
    let autoFocused = false;
    let focusReason = '';

    if (modeKey === 'music') {
      effectiveMode = 'music';
      focusReason = 'Manuel musikvisning';
    } else if (modeKey === 'home') {
      effectiveMode = 'home';
      focusReason = 'Hjem & belysning';
    } else if (modeKey === 'overview') {
      effectiveMode = 'overview';
      focusReason = 'Overblik';
    } else if (scenario.id === 'sonos_playing') {
      effectiveMode = 'music';
      autoFocused = true;
      focusReason = 'Simuleret automatisk musikfokus (Sonos spiller)';
    } else if (canAutoFocusLive) {
      effectiveMode = 'music';
      autoFocused = true;
      focusReason = 'Automatisk musikfokus (Sonos spiller)';
    } else {
      effectiveMode = 'overview';
      focusReason = 'Overblik';
    }

    let focusMusic = null;
    if (scenario.id === 'sonos_playing') {
      focusMusic = {
        simulated: true,
        entityId: '',
        name: 'Køkken (+1)',
        state: 'playing',
        stateLabel: 'Spiller',
        isPlaying: true,
        mediaArtist: 'DR P3',
        mediaTitle: 'Eftermiddag',
        nowPlaying: 'DR P3 – Eftermiddag',
        volumePct: 35,
        canControl: false,
        canToggle: false,
        canSetVolume: false,
        desiredService: null,
        actionLabel: 'Pause (simuleret)',
        controls: null,
        controlStatus: 'read_only',
        controlLabel: 'Simuleret',
      };
    } else {
      const zone = focusZoneFromHint || livePlayingZone || media.zones[0] || null;
      const tileControls = focusTileFromHint?.media?.controls && typeof focusTileFromHint.media.controls === 'object'
        ? focusTileFromHint.media.controls
        : null;
      if (zone) {
        focusMusic = { ...zone, controls: zone.controls || (zone.canControl ? tileControls : null), simulated: false };
      } else if (focusTileFromHint) {
        const canTileCtrl = Boolean(focusTileFromHint.action?.entityId && !stopped && !media.stale);
        focusMusic = {
          simulated: false,
          entityId: focusTileFromHint.action?.entityId || '',
          name: focusTileFromHint.title || 'Sonos',
          state: 'playing',
          stateLabel: focusTileFromHint.value || 'Spiller',
          isPlaying: true,
          mediaArtist: '',
          mediaTitle: '',
          nowPlaying: focusTileFromHint.sub || '',
          volumePct: null,
          canControl: canTileCtrl,
          canToggle: canTileCtrl,
          canSetVolume: Boolean(canTileCtrl && (tileControls?.volumeUp || tileControls?.volumeDown)),
          desiredService: focusTileFromHint.action?.service || null,
          actionLabel: focusTileFromHint.action?.service === 'media_pause' ? 'Pause' : focusTileFromHint.action?.service === 'media_play' ? 'Afspil' : '',
          controls: canTileCtrl ? tileControls : null,
          controlStatus: canTileCtrl ? 'controllable' : 'read_only',
          controlLabel: canTileCtrl ? 'Kan styres' : 'Kun visning',
        };
      }
    }

    const transitTile = tiles.find(t => t.type === 'transit_next')
      || allLiveTiles.find(t => t.type === 'transit_next')
      || null;
    const alertTile = tiles.find(t => t.type === 'approvals' || t.type === 'reminders' || t.type === 'calendar')
      || allLiveTiles.find(t => t.type === 'approvals' || t.type === 'reminders' || t.type === 'calendar')
      || null;
    const headerAlerts = (Array.isArray(preview?.layout?.header) ? preview.layout.header : []).find(h => h.type === 'alerts') || null;
    const quickStrip = [
      transitTile
        ? { kind: 'transport', title: transitTile.title || 'Transport', value: transitTile.value || 'Ingen data', sub: transitTile.sub || '', level: transitTile.level || 'neutral' }
        : { kind: 'transport', title: 'Transport', value: 'Ikke tilføjet', sub: 'Tilføj Næste afgang på siden', level: 'neutral' },
      alertTile
        ? { kind: 'notice', title: alertTile.title || 'Påmindelser', value: alertTile.value || 'Ingen', sub: alertTile.sub || '', level: alertTile.level || 'neutral' }
        : { kind: 'notice', title: 'Godkendelser', value: headerAlerts?.text || '0 godk.', sub: 'Ingen ventende advarsler', level: 'neutral' },
    ];

    const homeTypes = new Set(['ha_action', 'hue_scene', 'home_status', 'elspot']);
    const homeWidgets = allWidgets.filter(w => homeTypes.has(w.type));
    const homeTiles = homeWidgets.map(w => {
      const lt = allLiveTiles.find(t => t.id === w.id) || null;
      const meta = widgetMetaFn(w.type);
      const isHueOrHa = w.type === 'ha_action' || w.type === 'hue_scene';
      const controllable = Boolean(lt?.action && !stopped && !scenario.simulated);
      return {
        id: w.id,
        type: w.type,
        title: lt?.title || w.title || meta.defaultTitle || w.type,
        value: lt?.value || (isHueOrHa ? 'Klar i Home Assistant' : 'Live data'),
        sub: lt?.sub || (isHueOrHa ? 'Hue / Home Assistant' : (meta.label || '')),
        level: lt?.level || 'neutral',
        controllable,
        disabledReason: scenario.simulated
          ? 'Simuleret forhåndsvisning'
          : (stopped ? 'ASTINUS er stoppet' : (!controllable && isHueOrHa ? 'Kun visning / kræver HA-tilladelse' : '')),
      };
    });

    return {
      requestedMode: modeKey,
      effectiveMode,
      autoFocused,
      focusReason,
      scenario,
      activePage,
      pIdx,
      pages,
      tiles,
      media,
      focusMusic,
      quickStrip,
      homeTiles,
    };
  }

  globalThis.JarvisKioskPreview = Object.freeze({
    SCENARIOS: HALLWAY_SCENARIOS,
    PREVIEW_MODES,
    LEVEL_LABELS,
    MAX_VOLUME_PCT,
    clampVolumeLevel,
    getScenario,
    levelLabel,
    buildTileAccessibleText,
    resolvePreviewTiles,
    resolveDynamicPreview,
    normalizeSonosMedia,
  });

  if (typeof document === 'undefined') return;

  function create({ api, toast, el, pill, byId, getToken = () => 'fixture' }) {
    const kioskState = {
      layout: null,
      meta: null,
      preview: null,
      devices: [],
      selectedDeviceId: '',
      selectedBoard: 'guition-4848s040',
      activePageIdx: 0,
      previewMode: 'auto',
      previewScenario: 'live',
      editingDeviceScopesId: '',
      dirty: false,
      sonosRefreshId: 0,
      pendingMediaIds: new Set(),
    };

    function kioskWidgetMeta(type) {
      return (kioskState.meta?.widgetCatalog || []).find(w => w.type === type) || { type, label: type, defaultTitle: type, targetHint: '' };
    }

    function kioskTargetValue(widget) {
      const cfg = widget?.config || {};
      switch (widget?.type) {
        case 'hue_scene': return cfg.sceneId || '';
        case 'ha_action': return cfg.entityId ? `${cfg.domain || 'light'}.${cfg.service || 'toggle'}:${cfg.entityId}` : '';
        case 'sonos_zone': return cfg.entityId || '';
        case 'quick_playbook': return cfg.playbookId || '';
        case 'quick_capture_btn': return cfg.text || '';
        case 'transit_next': return cfg.stopQuery || '';
        default: return '';
      }
    }

    function applyKioskTargetValue(widget, rawVal) {
      const val = String(rawVal || '').trim();
      if (!widget.config || typeof widget.config !== 'object') widget.config = {};
      switch (widget.type) {
        case 'hue_scene':
          widget.config = { sceneId: val };
          break;
        case 'ha_action': {
          const parts = val.split(':');
          const left = (parts[0] || '').split('.');
          widget.config = {
            domain: (left[0] || 'light').trim(),
            service: (left[1] || 'toggle').trim(),
            entityId: (parts[1] || '').trim(),
          };
          break;
        }
        case 'sonos_zone':
          widget.config = { entityId: val.toLowerCase() };
          break;
        case 'quick_playbook':
          widget.config = { playbookId: val };
          break;
        case 'quick_capture_btn':
          widget.config = { text: val };
          break;
        case 'transit_next':
          widget.config = { stopQuery: val };
          break;
        default:
          widget.config = {};
      }
    }

    function renderKioskPreviewControls() {
      const modeRow = byId('kiosk-preview-mode-row');
      if (modeRow) {
        modeRow.replaceChildren(...PREVIEW_MODES.map(mode => {
          const active = kioskState.previewMode === mode.id;
          return el('button', {
            type: 'button',
            className: `${active ? 'primary' : 'secondary'} compact-btn`,
            'aria-pressed': String(active),
            dataset: { previewMode: mode.id },
            text: mode.label,
            onClick: () => {
              kioskState.previewMode = mode.id;
              renderKioskPreview();
            },
          });
        }));
      }

      const resRow = byId('kiosk-preview-res-row');
      const is480x320 = kioskState.selectedBoard === 'generic-480x320';
      if (resRow) {
        resRow.replaceChildren(
          el('button', {
            type: 'button',
            className: `${!is480x320 ? 'primary' : 'secondary'} compact-btn`,
            'aria-pressed': String(!is480x320),
            dataset: { previewRes: '480x480' },
            text: '480×480 (Kvadratisk)',
            onClick: () => {
              if (kioskState.selectedBoard === 'generic-480x320') kioskState.selectedBoard = 'guition-4848s040';
              renderKioskLayoutEditor();
            },
          }),
          el('button', {
            type: 'button',
            className: `${is480x320 ? 'primary' : 'secondary'} compact-btn`,
            'aria-pressed': String(is480x320),
            dataset: { previewRes: '480x320' },
            text: '480×320 (Landskab)',
            onClick: () => {
              kioskState.selectedBoard = 'generic-480x320';
              renderKioskLayoutEditor();
            },
          }),
        );
      }

      const scenRow = byId('kiosk-preview-scenarios-row');
      if (scenRow) {
        scenRow.replaceChildren(...HALLWAY_SCENARIOS.map(scen => {
          const active = kioskState.previewScenario === scen.id;
          return el('button', {
            type: 'button',
            className: `${active ? 'primary' : 'secondary'} compact-btn`,
            'aria-pressed': String(active),
            dataset: { previewScenario: scen.id },
            text: scen.label,
            onClick: () => {
              kioskState.previewScenario = scen.id;
              renderKioskPreview();
            },
          });
        }));
      }
    }

    function renderKioskPreview() {
      const frame = byId('kiosk-preview-frame');
      const layout = kioskState.layout;
      if (!frame || !layout) return;
      renderKioskPreviewControls();

      const theme = layout.theme || 'dark';
      const is480x320 = kioskState.selectedBoard === 'generic-480x320';
      const resLabel = is480x320 ? '480×320' : '480×480';
      const dyn = resolveDynamicPreview({
        layout,
        preview: kioskState.preview,
        activePageIdx: kioskState.activePageIdx,
        requestedMode: kioskState.previewMode,
        scenarioId: kioskState.previewScenario,
        widgetMetaFn: wType => kioskWidgetMeta(wType),
      });
      kioskState.activePageIdx = dyn.pIdx;

      const { scenario, tiles, activePage, pages, pIdx, effectiveMode, autoFocused } = dyn;
      const liveHdr = kioskState.preview?.layout?.header || [];

      frame.className = `kiosk-preview-frame kiosk-theme-${theme}${is480x320 ? ' kiosk-preview-480x320' : ''} kiosk-mode-${effectiveMode}`;
      frame.dataset.resolution = resLabel;
      frame.dataset.scenario = scenario.id;
      frame.dataset.simulated = String(scenario.simulated);
      frame.dataset.mode = effectiveMode;
      frame.dataset.autoFocus = String(autoFocused);

      const simBanner = byId('kiosk-preview-sim-banner');
      if (simBanner) {
        if (scenario.simulated) {
          simBanner.classList.remove('hidden');
          simBanner.textContent = `SIMULERET DATA (${scenario.label}): ${scenario.description} Kun lokal forhåndsvisning — ESP32-payload ændres ikke, og fysisk accepttest er stadig åben.`;
        } else {
          simBanner.classList.add('hidden');
          simBanner.textContent = '';
        }
      }

      const headerBar = el('div', { className: 'kiosk-preview-header' });
      const headerItems = Array.isArray(layout.headerWidgets) && layout.headerWidgets.length ? layout.headerWidgets : ['clock'];
      for (const hType of headerItems.slice(0, 3)) {
        const liveMatch = liveHdr.find(h => h.type === hType);
        const fallback = hType === 'clock' ? '08:15' : hType === 'weather' ? '8°C' : hType === 'dk2_price' ? '1,25 kr' : hType === 'alerts' ? '0 godk.' : 'I dag';
        headerBar.append(el('span', { text: liveMatch?.text || fallback }));
      }
      if (scenario.simulated) {
        headerBar.append(el('span', { text: 'SIMULERET', title: 'Simuleret testdata i browserens forhåndsvisning' }));
      } else if (autoFocused) {
        headerBar.append(el('span', { text: 'AUTO MUSIK', title: 'Automatisk musikfokus via snapshot.layout.focus' }));
      }

      const accessibleParts = [];
      let bodyNode;

      if (effectiveMode === 'music') {
        const music = dyn.focusMusic;
        const musicBody = el('div', { className: 'kiosk-preview-music-layout' });
        if (music) {
          const isPending = !music.simulated && Boolean(music.entityId) && kioskState.pendingMediaIds.has(music.entityId);
          const canLiveToggle = !music.simulated && Boolean(music.canToggle && music.entityId && music.desiredService);
          const canLiveVol = !music.simulated && Boolean(music.canSetVolume && music.entityId);
          const trackLine = music.mediaTitle || music.nowPlaying || (music.state === 'unavailable' ? 'Højttaler utilgængelig' : 'Vælg musik på telefonen');
          const artistLine = music.mediaArtist || (music.source && music.source !== trackLine ? music.source : '');
          const playLabel = isPending ? 'Sender…' : (music.actionLabel || 'Ingen kø');
          const volCur = music.volumePct !== null ? Math.min(MAX_VOLUME_PCT, music.volumePct) : null;
          accessibleParts.push(buildTileAccessibleText({
            title: `Musik · ${music.name}`,
            value: `${music.stateLabel}${music.volumePct !== null ? ` · Vol ${music.volumePct}%` : ''}`,
            sub: [artistLine, trackLine].filter(Boolean).join(' – '),
            level: music.isPlaying ? 'green' : (music.state === 'unavailable' ? 'red' : 'amber'),
            simulated: music.simulated,
          }));

          musicBody.append(
            el('div', {
              className: `kiosk-preview-music-hero kiosk-tile-${music.isPlaying ? 'green' : (music.state === 'unavailable' ? 'red' : 'amber')}`,
              dataset: { musicSimulated: String(Boolean(music.simulated)), musicEntity: music.entityId || '' },
            },
              el('div', { className: 'kiosk-preview-music-top' },
                el('strong', { className: 'kiosk-preview-music-zone', text: music.groupCount > 1 ? `${music.name} (+${music.groupCount - 1})` : music.name }),
                el('span', { className: 'kiosk-preview-music-badge', text: `${music.stateLabel} · ${music.controlLabel}` }),
              ),
              el('div', { className: 'kiosk-preview-music-track', text: trackLine, title: trackLine }),
              artistLine ? el('div', { className: 'kiosk-preview-music-artist', text: artistLine, title: artistLine }) : null,
              el('div', { className: 'kiosk-preview-music-actions' },
                !music.simulated && music.controls?.previousTrack
                  ? el('button', {
                      type: 'button',
                      className: 'kiosk-preview-action-btn',
                      disabled: isPending,
                      'aria-label': `Forrige nummer på ${music.name}`,
                      dataset: { musicHeroTrack: 'previous', sonosTrackEntity: music.entityId },
                      text: '⏮',
                      onClick: () => {
                        if (isPending || !music.controls?.previousTrack) return;
                        void triggerKioskMediaAction(music.entityId, 'media_previous_track', music.name, { suppliedAction: music.controls.previousTrack });
                      },
                    })
                  : null,
                el('button', {
                  type: 'button',
                  className: 'kiosk-preview-action-btn',
                  disabled: isPending || !canLiveToggle,
                  dataset: canLiveToggle
                    ? {
                        sonosEntity: music.entityId,
                        sonosService: music.desiredService,
                        musicHeroToggle: 'true',
                      }
                    : { musicHeroToggle: 'true' },
                  text: playLabel,
                  onClick: () => {
                    if (!canLiveToggle || isPending) return;
                    void triggerKioskMediaAction(music.entityId, music.desiredService, music.name);
                  },
                }),
                !music.simulated && music.controls?.nextTrack
                  ? el('button', {
                      type: 'button',
                      className: 'kiosk-preview-action-btn',
                      disabled: isPending,
                      'aria-label': `Næste nummer på ${music.name}`,
                      dataset: { musicHeroTrack: 'next', sonosTrackEntity: music.entityId },
                      text: '⏭',
                      onClick: () => {
                        if (isPending || !music.controls?.nextTrack) return;
                        void triggerKioskMediaAction(music.entityId, 'media_next_track', music.name, { suppliedAction: music.controls.nextTrack });
                      },
                    })
                  : null,
                el('button', {
                  type: 'button',
                  className: 'kiosk-preview-action-btn',
                  disabled: isPending || (!music.controls?.volumeDown && (!canLiveVol || volCur === null || volCur <= 0)),
                  dataset: { musicHeroVol: 'down' },
                  'aria-label': `Sænk lydstyrke på ${music.name}`,
                  text: 'Vol −',
                  onClick: () => {
                    if (isPending || music.simulated) return;
                    if (music.controls?.volumeDown) {
                      void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { suppliedAction: music.controls.volumeDown });
                      return;
                    }
                    if (!canLiveVol || volCur === null) return;
                    const next = clampVolumeLevel(volCur - VOLUME_STEP_PCT);
                    void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { volumeLevel: next.volumeLevel, pct: next.pct });
                  },
                }),
                el('span', {
                  className: 'kiosk-preview-music-vol-label',
                  text: music.volumePct !== null ? `${music.volumePct}%` : '—',
                }),
                el('button', {
                  type: 'button',
                  className: 'kiosk-preview-action-btn',
                  disabled: isPending || (!music.controls?.volumeUp && (!canLiveVol || volCur === null || volCur >= MAX_VOLUME_PCT)),
                  dataset: { musicHeroVol: 'up' },
                  'aria-label': `Øg lydstyrke på ${music.name}`,
                  text: 'Vol +',
                  onClick: () => {
                    if (isPending || music.simulated) return;
                    if (music.controls?.volumeUp) {
                      void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { suppliedAction: music.controls.volumeUp });
                      return;
                    }
                    if (!canLiveVol || volCur === null) return;
                    const next = clampVolumeLevel(volCur + VOLUME_STEP_PCT);
                    void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { volumeLevel: next.volumeLevel, pct: next.pct });
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'kiosk-preview-action-btn kiosk-preview-back-btn',
                  dataset: { previewBackOverview: 'true' },
                  text: '← Overblik',
                  onClick: () => {
                    kioskState.previewMode = 'overview';
                    renderKioskPreview();
                  },
                }),
              ),
            ),
          );
        } else {
          accessibleParts.push('Musik: Ingen aktiv Sonos-zone fundet');
          musicBody.append(
            el('div', { className: 'kiosk-preview-music-hero kiosk-tile-neutral' },
              el('strong', { text: 'Ingen aktiv Sonos-afspilning' }),
              el('span', { className: 'kiosk-preview-tile-sub', text: 'Tilslut Home Assistant eller tilføj en Sonos-zone for at bruge musikfokus.' }),
              el('div', { className: 'kiosk-preview-music-actions' },
                el('button', {
                  type: 'button',
                  className: 'kiosk-preview-action-btn kiosk-preview-back-btn',
                  dataset: { previewBackOverview: 'true' },
                  text: '← Overblik',
                  onClick: () => {
                    kioskState.previewMode = 'overview';
                    renderKioskPreview();
                  },
                }),
              ),
            ),
          );
        }

        const quickStrip = el('div', { className: 'kiosk-preview-quick-strip' });
        for (const item of dyn.quickStrip) {
          accessibleParts.push(`${item.title}: ${item.value}`);
          quickStrip.append(el('div', {
            className: `kiosk-preview-quick-item kiosk-tile-${['green', 'amber', 'yellow', 'red'].includes(item.level) ? item.level : 'neutral'}`,
            dataset: { quickKind: item.kind },
          },
            el('span', { className: 'kiosk-preview-tile-title', text: item.title }),
            el('span', { className: 'kiosk-preview-quick-val', text: item.value }),
          ));
        }
        musicBody.append(quickStrip);
        bodyNode = musicBody;
      } else if (effectiveMode === 'home') {
        const homeBody = el('div', { className: 'kiosk-preview-music-layout' });
        const homeGrid = el('div', { className: 'kiosk-preview-grid kiosk-cols-2' });
        if (dyn.homeTiles.length) {
          for (const hTile of dyn.homeTiles) {
            const subText = hTile.disabledReason || hTile.sub;
            accessibleParts.push(buildTileAccessibleText({
              title: hTile.title,
              value: hTile.value,
              sub: subText,
              level: hTile.level,
              simulated: scenario.simulated,
            }));
            homeGrid.append(el('div', {
              className: `kiosk-preview-tile kiosk-tile-${['green', 'amber', 'yellow', 'red'].includes(hTile.level) ? hTile.level : 'neutral'}`,
              role: 'group',
              dataset: { homeTileType: hTile.type, controllable: String(hTile.controllable) },
            },
              el('span', { className: 'kiosk-preview-tile-title', text: hTile.title }),
              el('span', { className: 'kiosk-preview-tile-val', text: hTile.value }),
              el('span', { className: 'kiosk-preview-tile-sub', text: subText }),
            ));
          }
        } else {
          accessibleParts.push('Hjem: Ingen Home Assistant- eller Hue-felter på skærmsiderne endnu');
          homeGrid.append(el('div', { className: 'kiosk-preview-tile kiosk-tile-neutral' },
            el('span', { className: 'kiosk-preview-tile-title', text: 'Philips Hue & Hjem' }),
            el('span', { className: 'kiosk-preview-tile-val', text: 'Ingen lys/scener valgt' }),
            el('span', { className: 'kiosk-preview-tile-sub', text: 'Tilføj Hue-scene eller HA-knap i layoutet, eller styr rum under Hjem & Netværk.' }),
          ));
        }
        homeBody.append(
          homeGrid,
          el('div', { className: 'kiosk-preview-music-actions' },
            el('button', {
              type: 'button',
              className: 'kiosk-preview-action-btn kiosk-preview-back-btn',
              dataset: { previewBackOverview: 'true' },
              text: '← Overblik',
              onClick: () => {
                kioskState.previewMode = 'overview';
                renderKioskPreview();
              },
            }),
          ),
        );
        bodyNode = homeBody;
      } else {
        const grid = el('div', { className: `kiosk-preview-grid kiosk-cols-${layout.columns === 3 ? 3 : 2}` });
        for (const tile of tiles) {
          const level = ['green', 'amber', 'yellow', 'red', 'neutral'].includes(tile.level) ? tile.level : 'neutral';
          const fullSub = tile.sub || kioskTargetValue((activePage.widgets || []).find(w => w.id === tile.id)) || '';
          const isLiveMediaAction = !tile.simulated
            && tile.type === 'sonos_zone'
            && tile.action?.type === 'ha_action'
            && tile.action?.domain === 'media_player'
            && (tile.action?.service === 'media_play' || tile.action?.service === 'media_pause')
            && typeof tile.action?.entityId === 'string';
          const isBusy = isLiveMediaAction && kioskState.pendingMediaIds.has(tile.action.entityId);
          const valText = isBusy ? 'Sender…' : tile.value;
          const a11yText = buildTileAccessibleText({
            title: tile.title,
            value: valText,
            sub: fullSub,
            level,
            simulated: tile.simulated,
          });
          accessibleParts.push(a11yText);
          if (isLiveMediaAction) {
            grid.append(el('button', {
              type: 'button',
              className: `kiosk-preview-tile kiosk-preview-tile-btn kiosk-tile-${level}`,
              'aria-label': a11yText,
              disabled: isBusy,
              dataset: {
                tileType: tile.type,
                tileLevel: level,
                tileSimulated: 'false',
                sonosEntity: tile.action.entityId,
                sonosService: tile.action.service,
              },
              onClick: () => {
                void triggerKioskMediaAction(tile.action.entityId, tile.action.service, tile.title);
              },
            },
              el('span', { className: 'kiosk-preview-tile-title', text: tile.title, title: tile.title }),
              el('span', { className: 'kiosk-preview-tile-val', text: valText, title: valText }),
              el('span', { className: 'kiosk-preview-tile-sub', text: fullSub, title: fullSub }),
            ));
          } else {
            grid.append(el('div', {
              className: `kiosk-preview-tile kiosk-tile-${level}`,
              role: 'group',
              'aria-label': a11yText,
              dataset: { tileType: tile.type, tileLevel: level, tileSimulated: String(tile.simulated) },
            },
              el('span', { className: 'kiosk-preview-tile-title', text: tile.title, title: tile.title }),
              el('span', { className: 'kiosk-preview-tile-val', text: valText, title: valText }),
              el('span', { className: 'kiosk-preview-tile-sub', text: fullSub, title: fullSub }),
            ));
          }
        }
        bodyNode = grid;
      }

      const modeFooterText = effectiveMode === 'music'
        ? (autoFocused ? 'Musikfokus (auto)' : 'Musik')
        : effectiveMode === 'home'
          ? 'Hjem & Lys'
          : `${activePage.title} (${pIdx + 1}/${pages.length})`;

      const footer = el('div', { className: 'kiosk-preview-footer' },
        el('span', { text: pages.length > 1 ? '< Side' : `4" ${resLabel}` }),
        el('span', { text: modeFooterText }),
        el('span', { text: scenario.simulated ? 'SIMULERET' : (pages.length > 1 ? 'Side >' : `${layout.refreshSeconds || 30}s`) }),
      );

      frame.replaceChildren(headerBar, bodyNode, footer);

      const a11yStatus = byId('kiosk-preview-a11y-status');
      if (a11yStatus) {
        const modePrefix = scenario.simulated ? 'SIMULERET testvisning' : `${dyn.focusReason} · Aktuelt snapshot`;
        a11yStatus.textContent = `Forhåndsvisning (${resLabel} · ${modePrefix}): ${accessibleParts.join(' | ')}`;
      }
    }

    async function refreshKioskSnapshot({ silent = false } = {}) {
      const sessionToken = getToken();
      if (!sessionToken) return;
      const reqId = ++kioskState.sonosRefreshId;
      const btn = byId('kiosk-sonos-refresh-btn');
      if (btn) btn.disabled = true;
      try {
        const qs = kioskState.selectedDeviceId
          ? `?deviceId=${encodeURIComponent(kioskState.selectedDeviceId)}`
          : '';
        const snap = await api(`/api/kiosk/snapshot${qs}`);
        if (reqId !== kioskState.sonosRefreshId || sessionToken !== getToken()) return;
        if (snap && typeof snap === 'object') {
          kioskState.preview = snap;
          renderKioskSonosZones();
          renderKioskPreview();
        }
      } catch (error) {
        if (reqId !== kioskState.sonosRefreshId || sessionToken !== getToken()) return;
        if (error.status === 401 || error.status === 403) clearKioskState();
        if (!silent) toast(error.message || 'Kunne ikke opdatere Sonos-zoner.');
      } finally {
        if (btn && reqId === kioskState.sonosRefreshId) btn.disabled = false;
      }
    }

    async function triggerKioskMediaAction(entityId, service, zoneName = '', options = {}) {
      const sessionToken = getToken();
      const supplied = options.suppliedAction && typeof options.suppliedAction === 'object' ? options.suppliedAction : null;
      const effectiveService = supplied?.service || service;
      const effectiveEntity = supplied?.entityId || entityId;
      const validService = effectiveService === 'media_play'
        || effectiveService === 'media_pause'
        || effectiveService === 'volume_set'
        || effectiveService === 'media_previous_track'
        || effectiveService === 'media_next_track';
      if (!sessionToken || !effectiveEntity || !validService) return;
      if (kioskState.pendingMediaIds.has(effectiveEntity)) return;

      let payload;
      if (supplied) {
        payload = { ...supplied };
      } else {
        if (effectiveService === 'media_previous_track' || effectiveService === 'media_next_track') return;
        payload = {
          type: 'ha_action',
          domain: 'media_player',
          service: effectiveService,
          entityId: effectiveEntity,
        };
        if (effectiveService === 'volume_set') {
          const rawVol = Number(options.volumeLevel);
          if (!Number.isFinite(rawVol) || rawVol < 0 || rawVol > MAX_VOLUME_PCT / 100) return;
          payload.volumeLevel = Number(rawVol.toFixed(2));
        }
      }

      kioskState.pendingMediaIds.add(effectiveEntity);
      renderKioskSonosZones();
      renderKioskPreview();
      try {
        const res = await api('/api/kiosk/action', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (sessionToken !== getToken()) return;
        const pctLabel = options.pct !== undefined ? `${options.pct}%` : `${Math.round((payload.volumeLevel || 0) * 100)}%`;
        const defaultMsg = res?.status === 'accepted'
          ? (effectiveService === 'volume_set'
            ? `Lydstyrke (${pctLabel}) accepteret til ${zoneName || effectiveEntity} — opdaterer status…`
            : `Anmodning accepteret for ${zoneName || effectiveEntity} — opdaterer status…`)
          : (effectiveService === 'volume_set'
            ? `Lydstyrke (${pctLabel}) sendt til ${zoneName || effectiveEntity}.`
            : effectiveService === 'media_pause'
              ? `Pause sendt til ${zoneName || effectiveEntity}.`
              : effectiveService === 'media_previous_track'
                ? `Forrige nummer sendt til ${zoneName || effectiveEntity}.`
                : effectiveService === 'media_next_track'
                  ? `Næste nummer sendt til ${zoneName || effectiveEntity}.`
                  : `Afspilning sendt til ${zoneName || effectiveEntity}.`);
        toast(res?.message || defaultMsg);
        await refreshKioskSnapshot({ silent: true });
      } catch (error) {
        if (sessionToken !== getToken()) return;
        const code = error?.code || error?.data?.code || '';
        if (code === 'KIOSK_ACTION_UNKNOWN' || error?.status === 502) {
          toast('Handlingsresultat ukendt — opdatér status før nyt forsøg.');
        } else if (error?.status === 409) {
          toast(error.message || 'Sonos-status har ændret sig — henter seneste status.');
          await refreshKioskSnapshot({ silent: true });
        } else {
          toast(error.message || 'Kunne ikke styre Sonos-zonen via Home Assistant.');
        }
      } finally {
        if (sessionToken === getToken()) {
          kioskState.pendingMediaIds.delete(effectiveEntity);
          renderKioskSonosZones();
          renderKioskPreview();
        }
      }
    }

    function addSonosZoneToActivePage(zone) {
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      if (!page) return;
      const widgets = Array.isArray(page.widgets) ? page.widgets : [];
      if (widgets.some(w => w.type === 'sonos_zone' && (w.config?.entityId || '') === zone.entityId)) {
        toast(`${zone.name} er allerede på denne skærmside.`);
        return;
      }
      if (widgets.length >= 6) {
        toast('Denne skærmside har allerede 6 felter (maksimum).');
        return;
      }
      widgets.push({
        id: `w-sonos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        type: 'sonos_zone',
        title: String(zone.name || 'Sonos').slice(0, 28),
        config: { entityId: zone.entityId },
      });
      page.widgets = widgets;
      kioskState.layout.preset = 'custom';
      kioskState.dirty = true;
      renderKioskLayoutEditor();
      toast(`Tilføjede ${zone.name} til "${page.title}" — klik Gem display-layout for at sende til ESP32.`);
    }

    function renderKioskSonosZones() {
      const pillEl = byId('kiosk-sonos-pill');
      const statusEl = byId('kiosk-sonos-status');
      const listEl = byId('kiosk-sonos-zones-list');
      if (!listEl) return;

      const stopped = kioskState.preview?.status?.stopped === true;
      const media = normalizeSonosMedia(kioskState.preview?.media, { stopped });
      const playingCount = media.zones.filter(z => z.isPlaying).length;

      if (pillEl) {
        let pillLevel = 'neutral';
        let pillText = 'Ikke forbundet';
        if (media.status === 'unavailable') {
          pillLevel = 'red';
          pillText = 'Utilgængelig';
        } else if (media.status === 'stopped') {
          pillLevel = 'red';
          pillText = 'Stoppet';
        } else if (media.status === 'stale') {
          pillLevel = 'yellow';
          pillText = 'Forældet';
        } else if (media.status === 'empty') {
          pillLevel = 'neutral';
          pillText = '0 zoner';
        } else if (media.status === 'ready') {
          pillLevel = playingCount > 0 ? 'green' : 'neutral';
          pillText = playingCount > 0
            ? `${playingCount} spiller · ${media.zones.length} zoner`
            : `${media.zones.length} zoner`;
        }
        pillEl.className = `pill pill-${pillLevel}`;
        pillEl.textContent = pillText;
      }

      if (statusEl) {
        const timeSuffix = media.observedText ? ` (kl. ${media.observedText})` : '';
        if (media.status === 'not_configured') {
          statusEl.textContent = 'Home Assistant / LAN-agent er ikke forbundet endnu. Opsæt forbindelsen under Hjem → Lokal LAN-agent for at se Sonos-zoner.';
        } else if (media.status === 'unavailable') {
          statusEl.textContent = 'Kunne ikke hente Sonos-zoner fra Home Assistant. Tjek forbindelsen under Hjem → Lokal LAN-agent.';
        } else if (media.status === 'stopped') {
          statusEl.textContent = `ASTINUS er stoppet — afspilningsknapper er sat på pause${timeSuffix}.`;
        } else if (media.status === 'stale') {
          statusEl.textContent = `Målingen fra Home Assistant er forældet${timeSuffix}. Tryk Opdatér zoner før styring.`;
        } else if (media.status === 'empty') {
          statusEl.textContent = `Ingen media_player-zoner fundet i Home Assistant${timeSuffix}. Kontrollér Tilladte HA-enheder under Hjem → Lokal LAN-agent.`;
        } else if (media.controlHint) {
          statusEl.textContent = `Home Assistant mediezoner${timeSuffix} — ${media.controlHint}`;
        } else {
          statusEl.textContent = media.canControl
            ? `Home Assistant mediezoner${timeSuffix} — tryk Pause/Afspil eller justér lydstyrke (maks ${MAX_VOLUME_PCT}%).`
            : `Home Assistant mediezoner${timeSuffix} — kun visning (kræver Smart Home-tilladelse og allowlist).`;
        }
      }

      if (!media.zones.length) {
        listEl.replaceChildren();
        return;
      }

      const activePageWidgets = kioskState.layout?.pages?.[kioskState.activePageIdx]?.widgets || [];
      listEl.replaceChildren(...media.zones.map(zone => {
        const pending = kioskState.pendingMediaIds.has(zone.entityId);
        const cardStateClass = zone.state === 'unavailable'
          ? 'is-unavailable'
          : zone.isPlaying
            ? 'is-playing'
            : zone.state === 'paused'
              ? 'is-paused'
              : '';
        const statePillLevel = zone.state === 'unavailable'
          ? 'red'
          : zone.isPlaying
            ? 'green'
            : zone.state === 'paused' || zone.state === 'buffering'
              ? 'yellow'
              : 'neutral';
        const controlPillLevel = zone.controlStatus === 'controllable'
          ? 'green'
          : zone.controlStatus === 'unavailable' || zone.controlStatus === 'stopped'
            ? 'red'
            : zone.controlStatus === 'stale' || zone.controlStatus === 'group_blocked'
              ? 'yellow'
              : 'neutral';
        const nowPlayingText = zone.nowPlaying
          || (zone.state === 'unavailable'
            ? 'Højttaler utilgængelig'
            : zone.desiredService
              ? 'Klar til afspilning'
              : 'Vælg musik på telefonen');
        const alreadyOnPage = activePageWidgets.some(w => w.type === 'sonos_zone' && (w.config?.entityId || '') === zone.entityId);
        const btnLabel = pending
          ? 'Sender…'
          : (!zone.canControl && zone.desiredService)
            ? (zone.groupControlBlocked ? 'Gruppe blokeret' : 'Kun visning')
            : (zone.actionLabel || 'Ingen kø');
        const btnDisabled = pending || !zone.canToggle;

        let volControlNode = null;
        if (zone.volumePct !== null) {
          const clampedInitial = Math.min(MAX_VOLUME_PCT, zone.volumePct);
          const volReadout = el('span', { className: 'muted small-text mono-data kiosk-sonos-vol-val', text: `${zone.volumePct}%` });
          const slider = el('input', {
            type: 'range',
            min: '0',
            max: String(MAX_VOLUME_PCT),
            step: String(VOLUME_STEP_PCT),
            value: String(clampedInitial),
            disabled: pending || !zone.canSetVolume,
            'aria-label': `Lydstyrke for ${zone.name} (maks ${MAX_VOLUME_PCT}%)`,
            dataset: { sonosVolSlider: zone.entityId },
          });
          slider.addEventListener('input', () => {
            volReadout.textContent = `${clampVolumeLevel(slider.value).pct}%`;
          });
          slider.addEventListener('change', () => {
            if (pending || !zone.canSetVolume) return;
            const next = clampVolumeLevel(slider.value);
            void triggerKioskMediaAction(zone.entityId, 'volume_set', zone.name, { volumeLevel: next.volumeLevel, pct: next.pct });
          });

          volControlNode = el('div', { className: 'kiosk-sonos-volume' },
            el('button', {
              type: 'button',
              className: 'ghost compact-btn kiosk-sonos-vol-btn',
              disabled: pending || (!zone.controls?.volumeDown && (!zone.canSetVolume || clampedInitial <= 0)),
              'aria-label': `Sænk lydstyrke på ${zone.name}`,
              dataset: { sonosVolStep: 'down', sonosEntity: zone.entityId },
              text: '−',
              onClick: () => {
                if (pending) return;
                if (zone.controls?.volumeDown) {
                  void triggerKioskMediaAction(zone.entityId, 'volume_set', zone.name, { suppliedAction: zone.controls.volumeDown });
                  return;
                }
                if (!zone.canSetVolume) return;
                const next = clampVolumeLevel(clampedInitial - VOLUME_STEP_PCT);
                void triggerKioskMediaAction(zone.entityId, 'volume_set', zone.name, { volumeLevel: next.volumeLevel, pct: next.pct });
              },
            }),
            slider,
            volReadout,
            el('button', {
              type: 'button',
              className: 'ghost compact-btn kiosk-sonos-vol-btn',
              disabled: pending || (!zone.controls?.volumeUp && (!zone.canSetVolume || clampedInitial >= MAX_VOLUME_PCT)),
              'aria-label': `Øg lydstyrke på ${zone.name}`,
              dataset: { sonosVolStep: 'up', sonosEntity: zone.entityId },
              text: '+',
              onClick: () => {
                if (pending) return;
                if (zone.controls?.volumeUp) {
                  void triggerKioskMediaAction(zone.entityId, 'volume_set', zone.name, { suppliedAction: zone.controls.volumeUp });
                  return;
                }
                if (!zone.canSetVolume) return;
                const next = clampVolumeLevel(clampedInitial + VOLUME_STEP_PCT);
                void triggerKioskMediaAction(zone.entityId, 'volume_set', zone.name, { volumeLevel: next.volumeLevel, pct: next.pct });
              },
            }),
          );
        }

        return el('article', {
          className: `kiosk-sonos-card ${cardStateClass}`.trim(),
          dataset: {
            sonosZone: zone.entityId,
            sonosState: zone.state,
            sonosControl: zone.controlStatus,
          },
        },
        el('div', { className: 'card-head' },
          el('strong', { text: zone.name }),
          el('div', { className: 'row-actions' },
            zone.groupCount > 1 ? pill('neutral', `Gruppe: ${zone.groupCount}`) : null,
            zone.volumePct !== null ? pill('neutral', `Vol ${zone.volumePct}%`) : null,
            pill(controlPillLevel, zone.controlLabel),
            pill(statePillLevel, zone.stateLabel),
          ),
        ),
        el('div', { className: 'kiosk-sonos-now-playing', text: nowPlayingText }),
        zone.mediaArtist && zone.mediaTitle && zone.nowPlaying !== `${zone.mediaArtist} – ${zone.mediaTitle}`
          ? el('span', { className: 'muted small-text', text: `${zone.mediaArtist} · ${zone.mediaTitle}` })
          : null,
        el('span', { className: 'muted small-text mono-data', text: zone.entityId }),
        volControlNode,
        el('div', { className: 'row-actions' },
          zone.controls?.previousTrack
            ? el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                disabled: pending,
                'aria-label': `Forrige nummer på ${zone.name}`,
                dataset: { sonosTrack: 'previous', sonosEntity: zone.entityId },
                text: '⏮',
                onClick: () => {
                  if (pending || !zone.controls?.previousTrack) return;
                  void triggerKioskMediaAction(zone.entityId, 'media_previous_track', zone.name, { suppliedAction: zone.controls.previousTrack });
                },
              })
            : null,
          el('button', {
            type: 'button',
            className: `${zone.isPlaying ? 'secondary' : 'primary'} compact-btn kiosk-sonos-play-btn`,
            disabled: btnDisabled,
            'aria-busy': String(pending),
            dataset: {
              sonosToggle: zone.entityId,
              sonosService: zone.desiredService || '',
            },
            text: btnLabel,
            onClick: () => {
              if (!zone.desiredService || btnDisabled) return;
              void triggerKioskMediaAction(zone.entityId, zone.desiredService, zone.name);
            },
          }),
          zone.controls?.nextTrack
            ? el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                disabled: pending,
                'aria-label': `Næste nummer på ${zone.name}`,
                dataset: { sonosTrack: 'next', sonosEntity: zone.entityId },
                text: '⏭',
                onClick: () => {
                  if (pending || !zone.controls?.nextTrack) return;
                  void triggerKioskMediaAction(zone.entityId, 'media_next_track', zone.name, { suppliedAction: zone.controls.nextTrack });
                },
              })
            : null,
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            disabled: alreadyOnPage || activePageWidgets.length >= 6,
            dataset: { sonosPin: zone.entityId },
            text: alreadyOnPage ? 'På skærm' : '+ På skærm',
            onClick: () => addSonosZoneToActivePage(zone),
          }),
        ));
      }));
    }

    function renderKioskLayoutEditor() {
      const layout = kioskState.layout;
      if (!layout) return;

      const targetRow = byId('kiosk-target-row');
      if (targetRow) {
        targetRow.replaceChildren();
        const devices = kioskState.devices || [];
        targetRow.append(el('button', {
          type: 'button',
          className: `${!kioskState.selectedDeviceId ? 'primary' : 'ghost'} compact-btn`,
          text: 'Layout: Standard (alle)',
          onClick: () => {
            kioskState.selectedDeviceId = '';
            kioskState.layout = structuredClone(kioskState.meta?.layout);
            kioskState.activePageIdx = 0;
            kioskState.dirty = false;
            renderKioskLayoutEditor();
          },
        }));
        for (const dev of devices) {
          targetRow.append(el('button', {
            type: 'button',
            className: `${kioskState.selectedDeviceId === dev.id ? 'primary' : 'ghost'} compact-btn`,
            text: `${dev.name}${dev.hasLayoutOverride ? ' ★' : ''}`,
            onClick: () => {
              kioskState.selectedDeviceId = dev.id;
              kioskState.layout = structuredClone(dev.layoutOverride || kioskState.meta?.layout);
              kioskState.activePageIdx = 0;
              kioskState.dirty = false;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const boardsRow = byId('kiosk-boards-row');
      if (boardsRow) {
        boardsRow.replaceChildren();
        const boards = kioskState.meta?.boards || [
          { id: 'guition-4848s040', label: 'Guition 4848S040' },
          { id: 'waveshare-4inch-s3', label: 'Waveshare 4" S3' },
          { id: 'sunton-4848s040', label: 'Sunton 4" RGB' },
          { id: 'generic-480x320', label: '4" 480×320 Landskab' },
          { id: 'generic-480x480', label: 'Generisk 480×480' },
        ];
        for (const b of boards) {
          boardsRow.append(el('button', {
            type: 'button',
            className: `${kioskState.selectedBoard === b.id ? 'secondary' : 'ghost'} compact-btn`,
            text: `Board: ${b.label}`,
            onClick: () => {
              kioskState.selectedBoard = b.id;
              renderKioskLayoutEditor();
              renderKioskPreview();
            },
          }));
        }
      }

      const presetsRow = byId('kiosk-presets-row');
      if (presetsRow) {
        presetsRow.replaceChildren();
        const presets = kioskState.meta?.presets || [
          { preset: 'balanced', label: 'Balanceret' },
          { preset: 'morning', label: 'Morgen' },
          { preset: 'smarthome', label: 'Smart Home' },
          { preset: 'family', label: 'Familie' },
        ];
        for (const p of presets) {
          presetsRow.append(el('button', {
            type: 'button',
            className: `${layout.preset === p.preset ? 'primary' : 'secondary'} compact-btn`,
            text: p.label,
            onClick: async () => {
              try {
                const res = await api('/api/config/center/kiosk/layout', {
                  method: 'POST',
                  body: JSON.stringify({
                    preset: p.preset,
                    ...(kioskState.selectedDeviceId ? { deviceId: kioskState.selectedDeviceId } : {}),
                  }),
                });
                kioskState.dirty = false;
                kioskState.activePageIdx = 0;
                renderKioskController(res.kiosk, res.preview);
                toast(`Skærmlayout skiftet til ${p.label}.`);
              } catch (error) { toast(error.message); }
            },
          }));
        }
      }

      const styleRow = byId('kiosk-style-row');
      if (styleRow) {
        styleRow.replaceChildren();
        const themeLabels = { dark: 'Tema: Mørk', light: 'Tema: Lys', midnight: 'Tema: Midnat' };
        for (const t of ['dark', 'light', 'midnight']) {
          styleRow.append(el('button', {
            type: 'button',
            className: `${layout.theme === t ? 'primary' : 'ghost'} compact-btn`,
            text: themeLabels[t],
            onClick: () => {
              layout.theme = t;
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
        for (const cols of [2, 3]) {
          styleRow.append(el('button', {
            type: 'button',
            className: `${layout.columns === cols ? 'primary' : 'ghost'} compact-btn`,
            text: `${cols} kolonner`,
            onClick: () => {
              layout.columns = cols;
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const headerRow = byId('kiosk-header-row');
      if (headerRow) {
        headerRow.replaceChildren();
        const headers = kioskState.meta?.headerWidgets || [
          { id: 'clock', label: 'Ur' },
          { id: 'weather', label: 'Vejr' },
          { id: 'dk2_price', label: 'DK2 Elpris' },
          { id: 'alerts', label: 'Godkendelser' },
          { id: 'date', label: 'Dato' },
        ];
        const activeSet = new Set(layout.headerWidgets || ['clock']);
        for (const h of headers) {
          const active = activeSet.has(h.id);
          headerRow.append(el('button', {
            type: 'button',
            className: `${active ? 'secondary' : 'ghost'} compact-btn`,
            text: `${active ? '✓ ' : '+ '}Top: ${h.label}`,
            onClick: () => {
              const cur = Array.isArray(layout.headerWidgets) ? [...layout.headerWidgets] : ['clock'];
              if (cur.includes(h.id)) {
                if (cur.length <= 1) return;
                layout.headerWidgets = cur.filter(x => x !== h.id);
              } else {
                if (cur.length >= 3) cur.shift();
                cur.push(h.id);
                layout.headerWidgets = cur;
              }
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const setNum = (id, val) => {
        const node = byId(id);
        if (node && document.activeElement !== node) node.value = val ?? '';
      };
      setNum('kiosk-refresh-sec', layout.refreshSeconds ?? 30);
      setNum('kiosk-night-start', layout.nightMode?.startHour ?? 22);
      setNum('kiosk-night-end', layout.nightMode?.endHour ?? 7);
      setNum('kiosk-night-bright', layout.nightMode?.brightness ?? 15);
      const nightCheck = byId('kiosk-night-enabled');
      if (nightCheck && document.activeElement !== nightCheck) nightCheck.checked = layout.nightMode?.enabled !== false;
      const mediaFocusCheck = byId('kiosk-media-focus');
      if (mediaFocusCheck && document.activeElement !== mediaFocusCheck) mediaFocusCheck.checked = layout.mediaFocus === true;

      const pages = Array.isArray(layout.pages) && layout.pages.length ? layout.pages : [];
      if (kioskState.activePageIdx >= pages.length) kioskState.activePageIdx = Math.max(0, pages.length - 1);
      const activePage = pages[kioskState.activePageIdx];

      const pagesBar = byId('kiosk-pages-bar');
      if (pagesBar) {
        pagesBar.replaceChildren();
        pages.forEach((p, idx) => {
          pagesBar.append(el('button', {
            type: 'button',
            className: `${idx === kioskState.activePageIdx ? 'primary' : 'secondary'} compact-btn`,
            text: `${idx + 1}. ${p.title}`,
            onClick: () => {
              kioskState.activePageIdx = idx;
              renderKioskLayoutEditor();
            },
          }));
        });
        if (pages.length < 4) {
          pagesBar.append(el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: '+ Ny side',
            onClick: () => {
              pages.push({
                id: `page-${Date.now().toString(36)}`,
                title: `Side ${pages.length + 1}`,
                widgets: [{ id: `w-${Date.now().toString(36)}`, type: 'clock_weather', title: 'Vejr & Tid', config: {} }],
              });
              kioskState.activePageIdx = pages.length - 1;
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
        if (pages.length > 1) {
          pagesBar.append(el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Fjern side',
            onClick: () => {
              pages.splice(kioskState.activePageIdx, 1);
              kioskState.activePageIdx = Math.max(0, kioskState.activePageIdx - 1);
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const pageTitleInput = byId('kiosk-page-title-input');
      if (pageTitleInput && activePage && document.activeElement !== pageTitleInput) {
        pageTitleInput.value = activePage.title || '';
      }

      const tilesEditor = byId('kiosk-tiles-editor');
      if (tilesEditor && activePage) {
        tilesEditor.replaceChildren();
        const widgets = activePage.widgets || [];
        widgets.forEach((w, idx) => {
          const meta = kioskWidgetMeta(w.type);
          const titleInput = el('input', {
            type: 'text',
            maxlength: '28',
            value: w.title || meta.defaultTitle,
            placeholder: 'Felt-titel',
            'aria-label': `Titel for felt ${idx + 1}`,
          });
          titleInput.addEventListener('input', () => {
            w.title = titleInput.value;
            layout.preset = 'custom';
            kioskState.dirty = true;
            renderKioskPreview();
          });

          const fields = [titleInput];
          if (meta.targetHint) {
            const targetInput = el('input', {
              type: 'text',
              maxlength: '160',
              value: kioskTargetValue(w),
              placeholder: meta.targetHint,
              'aria-label': `${meta.label} mål`,
            });
            targetInput.addEventListener('input', () => {
              applyKioskTargetValue(w, targetInput.value);
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskPreview();
            });
            fields.push(targetInput);
          }

          const controls = el('div', { className: 'row-actions' },
            el('span', { className: 'pill pill-neutral', text: meta.label }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: '▲',
              'aria-label': 'Flyt op',
              disabled: idx === 0,
              onClick: () => {
                if (idx <= 0) return;
                [widgets[idx - 1], widgets[idx]] = [widgets[idx], widgets[idx - 1]];
                layout.preset = 'custom';
                kioskState.dirty = true;
                renderKioskLayoutEditor();
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: '▼',
              'aria-label': 'Flyt ned',
              disabled: idx >= widgets.length - 1,
              onClick: () => {
                if (idx >= widgets.length - 1) return;
                [widgets[idx], widgets[idx + 1]] = [widgets[idx + 1], widgets[idx]];
                layout.preset = 'custom';
                kioskState.dirty = true;
                renderKioskLayoutEditor();
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: 'Fjern',
              disabled: widgets.length <= 1,
              onClick: () => {
                if (widgets.length <= 1) return;
                widgets.splice(idx, 1);
                layout.preset = 'custom';
                kioskState.dirty = true;
                renderKioskLayoutEditor();
              },
            }),
          );

          tilesEditor.append(el('div', { className: 'stack-sm' },
            controls,
            el('div', { className: 'fields-grid' }, ...fields),
          ));
        });
      }

      const palette = byId('kiosk-widget-palette');
      if (palette && activePage) {
        palette.replaceChildren();
        const catalog = kioskState.meta?.widgetCatalog || [];
        const full = (activePage.widgets || []).length >= 6;
        for (const item of catalog) {
          palette.append(el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: `+ ${item.label}`,
            disabled: full,
            onClick: () => {
              if ((activePage.widgets || []).length >= 6) return;
              activePage.widgets.push({
                id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                type: item.type,
                title: item.defaultTitle,
                config: {},
              });
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      renderKioskSonosZones();
      renderKioskPreview();
    }

    const DEVICE_SCOPE_OPTIONS = Object.freeze([
      { id: 'act:smarthome', label: 'Smart Home (lys & Sonos-styring)' },
      { id: 'act:tasks', label: 'Opgaver' },
      { id: 'act:playbooks', label: 'Playbooks' },
      { id: 'read:media', label: 'Vis aktiv musik (read:media)' },
    ]);

    function renderKioskDevices(devices = []) {
      const pillEl = byId('kiosk-devices-pill');
      const list = byId('kiosk-devices-list');
      if (pillEl) {
        pillEl.textContent = `${devices.length} skærm${devices.length === 1 ? '' : 'e'}`;
        pillEl.className = `pill ${devices.length ? 'pill-green' : 'pill-neutral'}`;
      }
      if (!list) return;
      list.replaceChildren();
      if (!devices.length) {
        list.append(el('span', { className: 'muted small-text', text: 'Ingen 4" ESP32-skærme registreret endnu. Opret en enhed ovenfor for at få et krypteret device-token.' }));
        return;
      }
      for (const dev of devices) {
        const devScopes = new Set(Array.isArray(dev.scopes) ? dev.scopes : ['read:snapshot']);
        const hasMediaScope = devScopes.has('read:media');
        const scopesText = [...devScopes].join(', ');
        const seenText = dev.lastSeenAt ? ` · Sidst set ${new Date(dev.lastSeenAt).toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' })}` : '';
        const isEditing = kioskState.editingDeviceScopesId === dev.id;

        const rowChildren = [
          el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('div', { className: 'row-actions' },
                el('strong', { text: `${dev.name} (${dev.tokenHint || 'krypteret'})` }),
                pill(hasMediaScope ? 'green' : 'neutral', hasMediaScope ? 'Musik: aktiv (read:media)' : 'Musik: skjult'),
              ),
              el('span', { className: 'muted small-text', text: `Tilladelser: ${scopesText}${seenText}` }),
            ),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: `${isEditing ? 'primary' : 'secondary'} compact-btn`,
                'aria-expanded': String(isEditing),
                dataset: { kioskEditScopes: dev.id },
                text: isEditing ? 'Skjul tilladelser' : 'Tilladelser',
                onClick: () => {
                  kioskState.editingDeviceScopesId = isEditing ? '' : dev.id;
                  renderKioskDevices(kioskState.devices);
                },
              }),
              el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'YAML',
                onClick: () => showKioskEspHomeYaml(dev.id),
              }),
              el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Rotér',
                onClick: async () => {
                  try {
                    const res = await api(`/api/config/center/kiosk/devices/${encodeURIComponent(dev.id)}/rotate`, { method: 'POST', body: '{}' });
                    showKioskTokenNotice(res.device?.name || dev.name, res.token);
                    kioskState.devices = res.kiosk?.devices || [];
                    renderKioskDevices(kioskState.devices);
                    toast(`Nyt token genereret for ${dev.name}.`);
                  } catch (error) { toast(error.message); }
                },
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Tilbagekald',
                onClick: async () => {
                  try {
                    const res = await api(`/api/config/center/kiosk/devices/${encodeURIComponent(dev.id)}`, { method: 'DELETE' });
                    if (kioskState.editingDeviceScopesId === dev.id) kioskState.editingDeviceScopesId = '';
                    kioskState.devices = res.kiosk?.devices || [];
                    renderKioskDevices(kioskState.devices);
                    toast(`Skærm tilbagekaldt: ${dev.name}`);
                  } catch (error) { toast(error.message); }
                },
              }),
            ),
          ),
        ];

        if (isEditing) {
          const checkMap = new Map();
          const scopeChecks = DEVICE_SCOPE_OPTIONS.map(opt => {
            const input = el('input', {
              type: 'checkbox',
              dataset: { kioskDeviceScope: opt.id, kioskDeviceId: dev.id },
            });
            input.checked = devScopes.has(opt.id);
            checkMap.set(opt.id, input);
            return el('label', { className: 'checkbox-row' }, input, ` ${opt.label}`);
          });
          const saveScopesBtn = el('button', {
            type: 'button',
            className: 'primary compact-btn',
            dataset: { kioskSaveScopes: dev.id },
            text: 'Gem tilladelser',
            onClick: async () => {
              const sessionToken = getToken();
              if (!sessionToken) return;
              const nextScopes = ['read:snapshot'];
              for (const opt of DEVICE_SCOPE_OPTIONS) {
                if (checkMap.get(opt.id)?.checked) nextScopes.push(opt.id);
              }
              saveScopesBtn.disabled = true;
              try {
                const res = await api(`/api/config/center/kiosk/devices/${encodeURIComponent(dev.id)}`, {
                  method: 'POST',
                  body: JSON.stringify({ scopes: nextScopes }),
                });
                if (sessionToken !== getToken()) return;
                kioskState.devices = res.kiosk?.devices || kioskState.devices.map(d => (d.id === dev.id ? { ...d, scopes: nextScopes } : d));
                kioskState.editingDeviceScopesId = '';
                renderKioskDevices(kioskState.devices);
                toast(`Tilladelser opdateret for ${dev.name}.`);
              } catch (error) {
                if (sessionToken === getToken()) toast(error.message || 'Kunne ikke opdatere skærmens tilladelser.');
              } finally {
                if (sessionToken === getToken()) saveScopesBtn.disabled = false;
              }
            },
          });
          rowChildren.push(el('div', {
            className: 'kiosk-device-scopes-editor stack-sm',
            dataset: { kioskScopeEditor: dev.id },
          },
            el('div', { className: 'row-actions' }, ...scopeChecks),
            el('span', {
              className: 'muted small-text',
              text: 'Delt skærm-advarsel: read:media giver kun kunstner og titel på konfigurerede Sonos-felter. Ændringer gemmes først når du klikker Gem tilladelser.',
            }),
            el('div', { className: 'row-actions' },
              saveScopesBtn,
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Annullér',
                onClick: () => {
                  kioskState.editingDeviceScopesId = '';
                  renderKioskDevices(kioskState.devices);
                },
              }),
            ),
          ));
        }

        list.append(el('div', { className: 'stack-xs', dataset: { kioskDeviceRow: dev.id } }, ...rowChildren));
      }
    }

    function showKioskTokenNotice(name, token) {
      const notice = byId('kiosk-token-notice');
      if (!notice || !token) return;
      notice.replaceChildren(el('div', { className: 'list-row' },
        el('div', { className: 'stack-sm' },
          el('strong', { text: `Engangstoken til ${name} (vises kun nu · indsæt i ESPHome secrets.yaml)` }),
          el('span', { className: 'muted small-text mono-data', text: `astinus_kiosk_bearer: "Bearer ${token}"` }),
        ),
      ));
    }

    async function showKioskEspHomeYaml(deviceId = '') {
      const box = byId('kiosk-esphome-box');
      const pre = byId('kiosk-esphome-pre');
      const fname = byId('kiosk-esphome-filename');
      if (!box || !pre) return;
      try {
        const params = new URLSearchParams();
        const targetDevice = deviceId || kioskState.selectedDeviceId || '';
        if (targetDevice) params.set('deviceId', targetDevice);
        if (kioskState.selectedBoard) params.set('board', kioskState.selectedBoard);
        const qs = params.toString() ? `?${params.toString()}` : '';
        const res = await api(`/api/config/center/kiosk/esphome${qs}`);
        if (fname) fname.textContent = res.filename || 'astinus-kiosk.yaml';
        pre.textContent = res.yaml || '';
        box.hidden = false;
      } catch (error) { toast(error.message); }
    }

    function renderKioskController(kioskMeta, preview) {
      if (!kioskMeta || !getToken()) return;
      kioskState.meta = kioskMeta;
      kioskState.devices = kioskMeta.devices || [];
      if (preview) kioskState.preview = preview;
      if (kioskState.selectedDeviceId && !kioskState.devices.some(d => d.id === kioskState.selectedDeviceId)) {
        kioskState.selectedDeviceId = '';
      }
      if (!kioskState.dirty || !kioskState.layout) {
        const activeDev = kioskState.selectedDeviceId
          ? kioskState.devices.find(d => d.id === kioskState.selectedDeviceId)
          : null;
        kioskState.layout = structuredClone(activeDev?.layoutOverride || kioskMeta.layout);
      }
      renderKioskLayoutEditor();
      renderKioskDevices(kioskState.devices);
    }

    byId('kiosk-page-title-input')?.addEventListener('input', event => {
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      if (!page) return;
      page.title = event.target.value;
      kioskState.layout.preset = 'custom';
      kioskState.dirty = true;
      renderKioskPreview();
    });

    for (const [id, fn] of [
      ['kiosk-refresh-sec', v => { if (kioskState.layout) kioskState.layout.refreshSeconds = Number(v) || 30; }],
      ['kiosk-night-start', v => { if (kioskState.layout?.nightMode) kioskState.layout.nightMode.startHour = Number(v); }],
      ['kiosk-night-end', v => { if (kioskState.layout?.nightMode) kioskState.layout.nightMode.endHour = Number(v); }],
      ['kiosk-night-bright', v => { if (kioskState.layout?.nightMode) kioskState.layout.nightMode.brightness = Number(v) || 15; }],
    ]) {
      byId(id)?.addEventListener('input', event => {
        fn(event.target.value);
        kioskState.dirty = true;
      });
    }

    byId('kiosk-night-enabled')?.addEventListener('change', event => {
      if (kioskState.layout?.nightMode) {
        kioskState.layout.nightMode.enabled = Boolean(event.target.checked);
        kioskState.dirty = true;
      }
    });

    byId('kiosk-media-focus')?.addEventListener('change', event => {
      if (kioskState.layout) {
        kioskState.layout.mediaFocus = Boolean(event.target.checked);
        kioskState.dirty = true;
        renderKioskPreview();
      }
    });

    byId('kiosk-layout-save-btn')?.addEventListener('click', async () => {
      const btn = byId('kiosk-layout-save-btn');
      if (!kioskState.layout) return;
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/kiosk/layout', {
          method: 'POST',
          body: JSON.stringify({
            layout: kioskState.layout,
            ...(kioskState.selectedDeviceId ? { deviceId: kioskState.selectedDeviceId } : {}),
          }),
        });
        kioskState.dirty = false;
        renderKioskController(res.kiosk, res.preview);
        toast('4" display-layout gemt krypteret — ESP32 opdaterer automatisk.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('kiosk-esphome-btn')?.addEventListener('click', () => showKioskEspHomeYaml());
    byId('kiosk-esphome-close-btn')?.addEventListener('click', () => {
      const box = byId('kiosk-esphome-box');
      if (box) box.hidden = true;
    });
    byId('kiosk-esphome-copy-btn')?.addEventListener('click', async () => {
      const text = byId('kiosk-esphome-pre')?.textContent || '';
      if (!text) return;
      try {
        await navigator.clipboard?.writeText(text);
        toast('ESPHome YAML kopieret til udklipsholder.');
      } catch {
        toast('Markér og kopiér teksten manuelt.');
      }
    });

    byId('kiosk-device-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('kiosk-device-name');
      const mediaCheck = byId('kiosk-scope-media');
      const btn = byId('kiosk-device-submit');
      const name = nameInput?.value?.trim() || '';
      if (!name) return;
      const scopes = ['read:snapshot'];
      if (byId('kiosk-scope-smarthome')?.checked) scopes.push('act:smarthome');
      if (byId('kiosk-scope-tasks')?.checked) scopes.push('act:tasks');
      if (byId('kiosk-scope-playbooks')?.checked) scopes.push('act:playbooks');
      if (mediaCheck?.checked) scopes.push('read:media');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/kiosk/devices', {
          method: 'POST',
          body: JSON.stringify({ name, scopes }),
        });
        if (nameInput) nameInput.value = '';
        if (mediaCheck) mediaCheck.checked = false;
        showKioskTokenNotice(res.device?.name || name, res.token);
        kioskState.devices = res.kiosk?.devices || [];
        renderKioskDevices(kioskState.devices);
        toast(`4" skærm oprettet: ${res.device?.name || name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    function clearKioskState() {
      kioskState.sonosRefreshId++;
      kioskState.pendingMediaIds.clear();
      kioskState.editingDeviceScopesId = '';
      kioskState.previewMode = 'auto';
      kioskState.previewScenario = 'live';
      kioskState.devices = [];
      kioskState.preview = null;
      const refreshBtn = byId('kiosk-sonos-refresh-btn');
      if (refreshBtn) refreshBtn.disabled = false;
      byId('kiosk-preview-frame')?.replaceChildren();
      const a11y = byId('kiosk-preview-a11y-status');
      if (a11y) a11y.textContent = '';
      byId('kiosk-sonos-zones-list')?.replaceChildren();
      byId('kiosk-devices-list')?.replaceChildren();
      byId('kiosk-token-notice')?.replaceChildren();
      const statusEl = byId('kiosk-sonos-status');
      if (statusEl) statusEl.textContent = '';
      const pillEl = byId('kiosk-sonos-pill');
      if (pillEl) {
        pillEl.className = 'pill pill-neutral';
        pillEl.textContent = 'Ikke forbundet';
      }
      const devPill = byId('kiosk-devices-pill');
      if (devPill) {
        devPill.className = 'pill pill-neutral';
        devPill.textContent = '0 skærme';
      }
    }

    byId('kiosk-sonos-refresh-btn')?.addEventListener('click', () => {
      void refreshKioskSnapshot();
    });

    return Object.freeze({ renderKioskController, refreshKioskSnapshot, clearKioskState });
  }
  globalThis.JarvisAgentsKiosk = Object.freeze({ create });
})();
