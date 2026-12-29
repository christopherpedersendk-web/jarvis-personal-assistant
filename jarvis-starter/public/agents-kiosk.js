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
        observedText: '',
        zones: [],
      };
    }
    const stale = rawMedia.stale === true;
    const canControl = !stopped && !stale && rawMedia.canControl !== false;
    const zones = (Array.isArray(rawMedia.zones) ? rawMedia.zones : [])
      .filter(z => z && typeof z.entityId === 'string' && /^media_player\.[a-z0-9_]{1,64}$/i.test(z.entityId))
      .map(z => {
        const state = String(z.state || 'unknown').toLowerCase();
        const isPlaying = z.isPlaying === true || state === 'playing' || state === 'buffering';
        const desiredService = z.desiredService === 'media_pause' || z.desiredService === 'media_play'
          ? z.desiredService
          : (isPlaying ? 'media_pause' : (state === 'paused' ? 'media_play' : null));
        const nowPlaying = String(z.nowPlaying || '').trim();
        return {
          entityId: z.entityId.toLowerCase(),
          name: String(z.name || z.entityId).trim(),
          state,
          stateLabel: String(z.stateLabel || (Object.hasOwn(SONOS_STATE_LABELS, state) ? SONOS_STATE_LABELS[state] : 'Ukendt')),
          isPlaying,
          nowPlaying,
          groupCount: Number(z.groupCount) > 1 ? Number(z.groupCount) : 0,
          volumePct: z.volumePct !== null && z.volumePct !== undefined && Number.isFinite(Number(z.volumePct))
            ? Math.max(0, Math.min(100, Math.round(Number(z.volumePct))))
            : null,
          desiredService,
          actionLabel: desiredService === 'media_pause' ? 'Pause' : desiredService === 'media_play' ? 'Afspil' : '',
          canToggle: Boolean(canControl && desiredService),
        };
      });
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

  globalThis.JarvisKioskPreview = Object.freeze({
    SCENARIOS: HALLWAY_SCENARIOS,
    LEVEL_LABELS,
    getScenario,
    levelLabel,
    buildTileAccessibleText,
    resolvePreviewTiles,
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
      previewScenario: 'live',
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
      frame.className = `kiosk-preview-frame kiosk-theme-${theme}${is480x320 ? ' kiosk-preview-480x320' : ''}`;
      frame.dataset.resolution = resLabel;

      const pages = Array.isArray(layout.pages) && layout.pages.length ? layout.pages : [{ id: 'home', title: 'Overblik', widgets: [] }];
      const pIdx = Math.max(0, Math.min(kioskState.activePageIdx, pages.length - 1));
      kioskState.activePageIdx = pIdx;
      const activePage = pages[pIdx];
      const livePage = kioskState.preview?.layout?.pages?.[pIdx] || null;
      const liveHdr = kioskState.preview?.layout?.header || [];

      const { scenario, tiles } = resolvePreviewTiles(
        activePage.widgets || [],
        livePage?.tiles || [],
        kioskState.previewScenario,
        wType => {
          const meta = kioskWidgetMeta(wType);
          return meta;
        },
      );
      frame.dataset.scenario = scenario.id;
      frame.dataset.simulated = String(scenario.simulated);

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
      }

      const grid = el('div', { className: `kiosk-preview-grid kiosk-cols-${layout.columns === 3 ? 3 : 2}` });
      const accessibleParts = [];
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

      const footer = el('div', { className: 'kiosk-preview-footer' },
        el('span', { text: pages.length > 1 ? '< Side' : `4" ${resLabel}` }),
        el('span', { text: `${activePage.title} (${pIdx + 1}/${pages.length})` }),
        el('span', { text: scenario.simulated ? 'SIMULERET' : (pages.length > 1 ? 'Side >' : `${layout.refreshSeconds || 30}s`) }),
      );

      frame.replaceChildren(headerBar, grid, footer);

      const a11yStatus = byId('kiosk-preview-a11y-status');
      if (a11yStatus) {
        const modePrefix = scenario.simulated ? 'SIMULERET testvisning' : 'Aktuelt snapshot';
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

    async function triggerKioskMediaAction(entityId, service, zoneName = '') {
      const sessionToken = getToken();
      if (!sessionToken || !entityId || (service !== 'media_play' && service !== 'media_pause')) return;
      if (kioskState.pendingMediaIds.has(entityId)) return;
      kioskState.pendingMediaIds.add(entityId);
      renderKioskSonosZones();
      renderKioskPreview();
      try {
        const res = await api('/api/kiosk/action', {
          method: 'POST',
          body: JSON.stringify({
            type: 'ha_action',
            domain: 'media_player',
            service,
            entityId,
          }),
        });
        if (sessionToken !== getToken()) return;
        toast(res?.message || (service === 'media_pause' ? `Pause sendt til ${zoneName || entityId}.` : `Afspilning sendt til ${zoneName || entityId}.`));
        await refreshKioskSnapshot({ silent: true });
      } catch (error) {
        if (sessionToken === getToken()) toast(error.message || 'Kunne ikke styre Sonos-zonen via Home Assistant.');
      } finally {
        if (sessionToken === getToken()) {
          kioskState.pendingMediaIds.delete(entityId);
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
        } else {
          statusEl.textContent = media.canControl
            ? `Home Assistant mediezoner${timeSuffix} — tryk Pause eller Afspil for direkte styring.`
            : `Home Assistant mediezoner${timeSuffix} — kun visning (kræver Smart Home-tilladelse).`;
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
        const nowPlayingText = zone.nowPlaying
          || (zone.state === 'unavailable'
            ? 'Højttaler utilgængelig'
            : zone.desiredService
              ? 'Klar til afspilning'
              : 'Vælg musik på telefonen');
        const alreadyOnPage = activePageWidgets.some(w => w.type === 'sonos_zone' && (w.config?.entityId || '') === zone.entityId);
        const btnLabel = pending
          ? 'Sender…'
          : (zone.actionLabel || 'Ingen kø');
        const btnDisabled = pending || !zone.canToggle;

        return el('article', {
          className: `kiosk-sonos-card ${cardStateClass}`.trim(),
          dataset: {
            sonosZone: zone.entityId,
            sonosState: zone.state,
          },
        },
        el('div', { className: 'card-head' },
          el('strong', { text: zone.name }),
          el('div', { className: 'row-actions' },
            zone.groupCount > 1 ? pill('neutral', `Gruppe: ${zone.groupCount}`) : null,
            zone.volumePct !== null ? pill('neutral', `Vol ${zone.volumePct}%`) : null,
            pill(statePillLevel, zone.stateLabel),
          ),
        ),
        el('div', { className: 'kiosk-sonos-now-playing', text: nowPlayingText }),
        el('span', { className: 'muted small-text mono-data', text: zone.entityId }),
        el('div', { className: 'row-actions' },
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

    function renderKioskDevices(devices = []) {
      const pill = byId('kiosk-devices-pill');
      const list = byId('kiosk-devices-list');
      if (pill) {
        pill.textContent = `${devices.length} skærm${devices.length === 1 ? '' : 'e'}`;
        pill.className = `pill ${devices.length ? 'pill-green' : 'pill-neutral'}`;
      }
      if (!list) return;
      list.replaceChildren();
      if (!devices.length) {
        list.append(el('span', { className: 'muted small-text', text: 'Ingen 4" ESP32-skærme registreret endnu. Opret en enhed ovenfor for at få et krypteret device-token.' }));
        return;
      }
      for (const dev of devices) {
        const scopesText = (dev.scopes || []).join(', ');
        const seenText = dev.lastSeenAt ? ` · Sidst set ${new Date(dev.lastSeenAt).toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' })}` : '';
        list.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: `${dev.name} (${dev.tokenHint || 'krypteret'})` }),
            el('span', { className: 'muted small-text', text: `Tilladelser: ${scopesText}${seenText}` }),
          ),
          el('div', { className: 'row-actions' },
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
                  renderKioskDevices(res.kiosk?.devices || []);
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
                  renderKioskDevices(res.kiosk?.devices || []);
                  toast(`Skærm tilbagekaldt: ${dev.name}`);
                } catch (error) { toast(error.message); }
              },
            }),
          ),
        ));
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
      const btn = byId('kiosk-device-submit');
      const name = nameInput?.value?.trim() || '';
      if (!name) return;
      const scopes = ['read:snapshot'];
      if (byId('kiosk-scope-smarthome')?.checked) scopes.push('act:smarthome');
      if (byId('kiosk-scope-tasks')?.checked) scopes.push('act:tasks');
      if (byId('kiosk-scope-playbooks')?.checked) scopes.push('act:playbooks');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/kiosk/devices', {
          method: 'POST',
          body: JSON.stringify({ name, scopes }),
        });
        if (nameInput) nameInput.value = '';
        showKioskTokenNotice(res.device?.name || name, res.token);
        renderKioskDevices(res.kiosk?.devices || []);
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
      const refreshBtn = byId('kiosk-sonos-refresh-btn');
      if (refreshBtn) refreshBtn.disabled = false;
      kioskState.preview = null;
      byId('kiosk-preview-frame')?.replaceChildren();
      const a11y = byId('kiosk-preview-a11y-status');
      if (a11y) a11y.textContent = '';
      byId('kiosk-sonos-zones-list')?.replaceChildren();
      const statusEl = byId('kiosk-sonos-status');
      if (statusEl) statusEl.textContent = '';
      const pillEl = byId('kiosk-sonos-pill');
      if (pillEl) {
        pillEl.className = 'pill pill-neutral';
        pillEl.textContent = 'Ikke forbundet';
      }
    }

    byId('kiosk-sonos-refresh-btn')?.addEventListener('click', () => {
      void refreshKioskSnapshot();
    });

    return Object.freeze({ renderKioskController, refreshKioskSnapshot, clearKioskState });
  }
  globalThis.JarvisAgentsKiosk = Object.freeze({ create });
})();
