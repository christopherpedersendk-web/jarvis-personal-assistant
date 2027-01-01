// Extracted Kiosk Controller & Visual Layout Designer module for ASTINUS v10.5.1.
// Zero inline HTML sinks; pure helpers exported on globalThis.JarvisKioskPreview.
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
  const LEGACY_MAX_TILES = 4;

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

  // Only backend-supported widget types, grouped intuitively for non-technical owners.
  const COMPONENT_GROUPS = Object.freeze([
    {
      id: 'daily',
      title: 'Hverdagen',
      items: [
        { type: 'clock_weather', label: 'Ur og vejr', desc: 'Aktuel tid, temperatur og vejrforhold' },
        { type: 'next_event', label: 'Kalender', desc: 'Næste aftale fra kalenderen' },
        { type: 'tasks_top', label: 'Opgaver', desc: 'Vigtigste åbne husstandsopgaver' },
        { type: 'deadlines', label: 'Påmindelser og frister', desc: 'Kommende frister og vigtige påmindelser' },
        { type: 'dinner_today', label: 'Aftensmad', desc: 'Dagens madplan' },
        { type: 'shopping_count', label: 'Indkøbsliste', desc: 'Antal varer på indkøbslisten' },
      ],
    },
    {
      id: 'transport',
      title: 'Transport',
      items: [
        { type: 'transit_next', label: 'Bus og tog (afgange)', desc: 'Næste bus- og togafgange med realtidsstatus' },
      ],
    },
    {
      id: 'music',
      title: 'Musik',
      items: [
        { type: 'sonos_zone', label: 'Sonos Now Playing & styring', desc: 'Viser aktiv højttaler eller valgt rum med styring' },
      ],
    },
    {
      id: 'smarthome',
      title: 'Smart Home',
      items: [
        { type: 'ha_action', label: 'Lys, kontakt eller scene (HA)', desc: 'Tænd/sluk, dæmpning og scener via Home Assistant' },
        { type: 'hue_scene', label: 'Philips Hue-scene', desc: '1-tryk aktivering af Hue-lysscene' },
      ],
    },
    {
      id: 'energy',
      title: 'Energi',
      items: [
        { type: 'dk2_energy', label: 'Aktuel elpris (DK2)', desc: 'Strømpris lige nu i kr./kWh' },
        { type: 'elspot_window', label: 'Billigste strømperiode', desc: 'Anbefalet billigste tidsrum i dag' },
      ],
    },
    {
      id: 'other',
      title: 'Øvrigt',
      items: [
        { type: 'approvals_badge', label: 'Godkendelser', desc: 'Antal ventende forslag fra ASTINUS' },
        { type: 'quick_playbook', label: 'Playbook', desc: 'Start en godkendt rutine med ét tryk' },
        { type: 'quick_capture_btn', label: 'Hurtig registrering', desc: 'Tilføj en fast vare eller note med ét tryk' },
      ],
    },
  ]);

  const HA_DOMAIN_LABELS = Object.freeze({
    light: 'Lys',
    switch: 'Kontakt',
    scene: 'Lysscene',
  });

  // Draft-only starter templates — NEVER auto-POST; opened as local draft until explicit Gem layout.
  const STARTER_TEMPLATES = Object.freeze([
    {
      id: 'entry_transport',
      label: 'Entré og transport',
      build: () => ({
        preset: 'custom',
        theme: 'dark',
        columns: 2,
        mediaFocus: true,
        refreshSeconds: 30,
        nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
        headerWidgets: ['clock', 'weather', 'alerts'],
        pages: [
          {
            id: 'overview',
            title: 'Overblik',
            widgets: [
              { id: 'tpl-clock', type: 'clock_weather', title: 'Ur & Vejr', config: {} },
              { id: 'tpl-transit', type: 'transit_next', title: 'Næste afgang', config: { stopQuery: '' } },
              { id: 'tpl-event', type: 'next_event', title: 'Kalender', config: {} },
              { id: 'tpl-sonos', type: 'sonos_zone', title: 'Sonos', config: { entityId: '' } },
            ],
          },
          {
            id: 'home',
            title: 'Hjem',
            widgets: [
              { id: 'tpl-energy', type: 'dk2_energy', title: 'Elpris DK2', config: {} },
              { id: 'tpl-cheap', type: 'elspot_window', title: 'Billigste strøm', config: {} },
              { id: 'tpl-deadlines', type: 'deadlines', title: 'Påmindelser', config: {} },
              { id: 'tpl-approvals', type: 'approvals_badge', title: 'Godkendelser', config: {} },
            ],
          },
        ],
      }),
    },
    {
      id: 'family_overview',
      label: 'Familieoverblik',
      build: () => ({
        preset: 'custom',
        theme: 'dark',
        columns: 2,
        mediaFocus: false,
        refreshSeconds: 30,
        nightMode: { enabled: true, startHour: 21, endHour: 7, brightness: 15 },
        headerWidgets: ['clock', 'date', 'weather'],
        pages: [
          {
            id: 'family',
            title: 'Familie',
            widgets: [
              { id: 'tpl-f-dinner', type: 'dinner_today', title: 'Aftensmad', config: {} },
              { id: 'tpl-f-cal', type: 'next_event', title: 'Kalender', config: {} },
              { id: 'tpl-f-shop', type: 'shopping_count', title: 'Indkøbsliste', config: {} },
              { id: 'tpl-f-tasks', type: 'tasks_top', title: 'Opgaver', config: {} },
            ],
          },
        ],
      }),
    },
    {
      id: 'music_smarthome',
      label: 'Musik og Smart Home',
      build: () => ({
        preset: 'custom',
        theme: 'midnight',
        columns: 2,
        mediaFocus: true,
        refreshSeconds: 20,
        nightMode: { enabled: true, startHour: 23, endHour: 7, brightness: 12 },
        headerWidgets: ['clock', 'weather', 'dk2_price'],
        pages: [
          {
            id: 'music-home',
            title: 'Overblik',
            widgets: [
              { id: 'tpl-m-sonos', type: 'sonos_zone', title: 'Aktiv musik', config: { entityId: '' } },
              { id: 'tpl-m-transit', type: 'transit_next', title: 'Næste afgang', config: { stopQuery: '' } },
              { id: 'tpl-m-ha', type: 'ha_action', title: 'Lys i stuen', config: { domain: 'light', service: 'toggle', entityId: '' } },
              { id: 'tpl-m-energy', type: 'dk2_energy', title: 'Elpris DK2', config: {} },
            ],
          },
        ],
      }),
    },
    {
      id: 'minimal',
      label: 'Minimalistisk',
      build: () => ({
        preset: 'custom',
        theme: 'dark',
        columns: 2,
        mediaFocus: true,
        refreshSeconds: 30,
        nightMode: { enabled: true, startHour: 22, endHour: 7, brightness: 15 },
        headerWidgets: ['clock', 'weather'],
        pages: [
          {
            id: 'minimal',
            title: 'Overblik',
            widgets: [
              { id: 'tpl-min-clock', type: 'clock_weather', title: 'Ur & Vejr', config: {} },
              { id: 'tpl-min-transit', type: 'transit_next', title: 'Næste afgang', config: { stopQuery: '' } },
              { id: 'tpl-min-sonos', type: 'sonos_zone', title: 'Musik', config: { entityId: '' } },
            ],
          },
        ],
      }),
    },
  ]);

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

  function buildSonosDropdownOptions(zones = [], currentEntityId = '') {
    const cleanId = String(currentEntityId || '').trim().toLowerCase();
    const list = Array.isArray(zones) ? zones : [];
    const options = [
      { value: '', label: 'Automatisk – vis aktiv højttaler', status: 'auto', stale: false },
    ];
    let matched = cleanId === '';
    for (const z of list) {
      if (!z || typeof z.entityId !== 'string') continue;
      const eid = z.entityId.toLowerCase();
      if (eid === cleanId) matched = true;
      const stateTxt = z.stateLabel || SONOS_STATE_LABELS[String(z.state || '').toLowerCase()] || 'Ukendt';
      options.push({
        value: eid,
        label: `${z.name || eid} (${stateTxt})`,
        status: String(z.state || 'unknown').toLowerCase(),
        stale: false,
      });
    }
    if (cleanId && !matched) {
      options.push({
        value: cleanId,
        label: `Utilgængelig / fjernet: ${cleanId}`,
        status: 'missing',
        stale: true,
      });
    }
    return { options, selectedValue: cleanId, isStaleSelection: Boolean(cleanId && !matched) };
  }

  function buildHomeTargetDropdown(rawHome, currentConfig = {}) {
    const targets = Array.isArray(rawHome?.targets) ? rawHome.targets : [];
    const savedEntity = String(currentConfig?.entityId || '').trim().toLowerCase();
    const savedDomain = String(currentConfig?.domain || (savedEntity.includes('.') ? savedEntity.split('.')[0] : 'light')).trim().toLowerCase();
    const domain = ['light', 'switch', 'scene'].includes(savedDomain) ? savedDomain : (savedDomain || 'light');
    const savedService = String(currentConfig?.service || (domain === 'scene' ? 'turn_on' : 'toggle')).trim().toLowerCase();

    const domains = [
      { value: 'light', label: 'Lys (Philips Hue / HA)' },
      { value: 'switch', label: 'Kontakt (Switch)' },
      { value: 'scene', label: 'Lysscene (Scene)' },
    ];
    if (!domains.some(d => d.value === domain)) {
      domains.push({ value: domain, label: `Andet domæne (${domain})` });
    }

    const matchingTargets = targets.filter(t => String(t?.domain || '').toLowerCase() === domain);
    const entityOptions = [
      { value: '', label: `Vælg ${(HA_DOMAIN_LABELS[domain] || 'enhed').toLowerCase()}…`, stale: false },
    ];
    let foundEntity = savedEntity === '';
    for (const t of matchingTargets) {
      const eid = String(t.entityId || '').toLowerCase();
      if (eid === savedEntity) foundEntity = true;
      const brightTxt = t.domain === 'light' && Number.isInteger(t.brightnessPct) ? ` · ${t.brightnessPct}%` : '';
      const statusTxt = `${t.label || t.state || 'Ukendt'}${brightTxt}`;
      entityOptions.push({
        value: eid,
        label: `${t.name || eid} (${statusTxt})`,
        stale: false,
        canControl: t.canControl === true,
      });
    }
    const isStaleEntity = Boolean(savedEntity && !foundEntity);
    if (isStaleEntity) {
      entityOptions.push({
        value: savedEntity,
        label: `Utilgængelig / fjernet: ${savedEntity}`,
        stale: true,
        canControl: false,
      });
    }

    const actionOptions = domain === 'scene'
      ? [{ value: 'turn_on', label: 'Aktivér scene' }]
      : [
          { value: 'toggle', label: 'Skift automatisk (Tænd/Sluk + dæmpning)' },
          { value: 'turn_on', label: 'Tænd' },
          { value: 'turn_off', label: 'Sluk' },
        ];
    if (savedService && !actionOptions.some(a => a.value === savedService)) {
      actionOptions.push({ value: savedService, label: `Gemt handling (${savedService})` });
    }

    return {
      domain,
      entityId: savedEntity,
      service: actionOptions.some(a => a.value === savedService) ? savedService : actionOptions[0].value,
      domains,
      entityOptions,
      actionOptions,
      isStaleEntity,
    };
  }

  function firmwareLabel(fw) {
    if (fw?.state === 'stale') return 'Firmwaremelding forældet';
    if (fw?.state !== 'reported') return 'Firmware ikke identificeret';
    const name = fw.adaptiveLayout ? 'LVGL 2' : fw.dynamicLayout ? 'Dynamisk firmware' : 'Legacy-firmware';
    return name + (fw.profile ? ' · ' + fw.profile : '') + (fw.version ? ' · ' + fw.version : '');
  }

  function assessFirmwareCompatibility(layout, preview) {
    const pages = Array.isArray(layout?.pages) ? layout.pages : [];
    const maxTiles = pages.reduce((m, p) => Math.max(m, Array.isArray(p?.widgets) ? p.widgets.length : 0), 0);
    const reported = preview?.device?.firmwareCapabilities;
    // Expire old claims locally too, in case the editor stays open offline.
    const age = Date.now() - Date.parse(reported?.observedAt || '');
    const fresh = reported?.state === 'reported' && Number.isFinite(age) && age >= 0 && age < 600_000;
    const firmware = fresh ? reported : reported?.state === 'reported' ? { ...reported, state: 'stale' } : reported;
    const dynamicInstalled = fresh && reported.dynamicLayout === true;
    const adaptiveInstalled = fresh && reported.adaptiveLayout === true;
    const needsAdaptive = layout?.columns === 3 || pages.some(p => ['equal','focus'].includes(p.arrangement));
    const needsDynamic = maxTiles > LEGACY_MAX_TILES || layout?.mediaFocus === true ||
      pages.some(p => (p.widgets || []).some(w => w.type === 'sonos_zone' ||
        (w.type === 'ha_action' && (w.config?.domain || 'light') === 'light')));

    if (dynamicInstalled) {
      return {
        mode: 'dynamic',
        maxLegacyTiles: LEGACY_MAX_TILES,
        hasOverflowTiles: false,
        needsUpgrade: needsAdaptive && !adaptiveInstalled,
        badge: firmwareLabel(firmware),
        message: needsAdaptive && !adaptiveInstalled
          ? 'Valgt feltstørrelse eller tre kolonner kræver LVGL 2. Den rapporterede firmware kan fortsat vise sit faste layout.'
          : 'Skærmen har rapporteret denne firmware. Det er ikke en fysisk accepttest eller en tilladelse til handlinger.',
      };
    }
    const hasOverflowTiles = maxTiles > LEGACY_MAX_TILES;
    const knownLegacy = fresh && reported.generation === 'legacy';
    return {
      // Keep the conservative preview overflow behavior even for unknown firmware.
      mode: 'legacy-2x2',
      maxLegacyTiles: LEGACY_MAX_TILES,
      hasOverflowTiles,
      needsUpgrade: needsDynamic || needsAdaptive,
      badge: firmwareLabel(firmware),
      message: (knownLegacy ? 'Ældre firmware er rapporteret.' : 'Installeret firmware er ikke aktuelt identificeret.') +
        ' Forhåndsvisningen antager højst fire felter. ' +
        (hasOverflowTiles ? 'Felt 5–6 og udvidede kontroller kræver verificeret, kompatibel firmware.' :
          'Udvidede kontroller og fleksible feltstørrelser kræver verificeret, kompatibel firmware.'),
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

  // Mirrors the firmware's fixed detail geometry and bounded list contract.
  function overviewDetailRows(tile, { count, cols, focus, index, landscape, supported }) {
    if (!supported || tile.simulated || !['transit_next','dk2_energy'].includes(tile.type)
        || tile.detail?.kind !== 'list' || !Array.isArray(tile.detail.rows)) return [];
    const rows = (focus ? 1 : 0) + Math.ceil((count - (focus ? 1 : 0)) / cols);
    const rest = index - (focus ? 1 : 0);
    const rowCount = focus && index === 0 ? 1 : Math.min(cols, count - (focus ? 1 : 0) - Math.floor(rest / cols) * cols);
    const margin = landscape ? 4 : 8, gap = landscape ? 6 : 8;
    const h = Math.floor(((landscape ? 208 : 356) - 2*margin - (rows-1)*gap) / rows);
    const w = Math.floor((480 - 2*margin - (rowCount-1)*gap) / rowCount);
    if (w < 300 || h < 136) return [];
    const result = tile.detail.rows.slice(0,3).filter(row => typeof row === 'string'
      && row.length > 0 && row.length <= 32 && !/[\x00-\x1f\x7f]/.test(row));
    return result.length >= 2 ? result : [];
  }

  function resolvePreviewTiles(pageWidgets, liveTiles, scenarioId = 'live', widgetMetaFn = () => ({ defaultTitle: '', label: '', interactive: false })) {
    const scenario = getScenario(scenarioId);
    const widgets = Array.isArray(pageWidgets) ? pageWidgets : [];
    const live = Array.isArray(liveTiles) ? liveTiles : [];
    const simTargetType = scenario.id === 'sonos_playing' ? 'sonos_zone' : 'transit_next';
    let simMatched = false;

    const tiles = widgets.map(w => {
      const liveTile = live.find(t => t.id === w.id && t.type === w.type) || null;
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
          light: null,
        };
      }
      const title = ((isTransit || isSonos) && liveTile?.title) || w.title || meta.defaultTitle || w.type;
      const value = liveTile?.value || '—';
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
        detail: scenario.simulated ? null : (liveTile?.detail || null),
        action: scenario.simulated ? null : (liveTile?.action || null),
        media: scenario.simulated ? null : (liveTile?.media || null),
        light: scenario.simulated ? null : (liveTile?.light || null),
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
        light: null,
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
    dismissedFocusKey = '',
    widgetMetaFn = () => ({ defaultTitle: '', label: '', interactive: false }),
  } = {}) {
    const pages = Array.isArray(layout?.pages) && layout.pages.length
      ? layout.pages
      : [{ id: 'home', title: 'Overblik', widgets: [] }];
    const pIdx = Math.max(0, Math.min(activePageIdx, pages.length - 1));
    const activePage = pages[pIdx];
    const livePages = Array.isArray(preview?.layout?.pages) ? preview.layout.pages : [];
    // Never use another page’s projection merely because its position matches.
    const livePage = livePages.find(p => p && p.id === activePage.id) || null;
    const { scenario, tiles } = resolvePreviewTiles(activePage.widgets || [], livePage?.tiles || [], scenarioId, widgetMetaFn);

    const stopped = preview?.status?.stopped === true;
    const media = normalizeSonosMedia(preview?.media, { stopped });
    const deviceInfo = preview?.device && typeof preview.device === 'object' ? preview.device : null;
    const isDeviceProjection = Boolean(deviceInfo?.id && deviceInfo.id !== 'owner-preview' && deviceInfo.id !== 'preview');
    const deviceScopes = Array.isArray(deviceInfo?.scopes) ? deviceInfo.scopes : null;
    const hasMediaScope = !isDeviceProjection || Boolean(deviceScopes?.includes('read:media'));
    const hasSmartHomeScope = !isDeviceProjection || Boolean(deviceScopes?.includes('act:smarthome'));

    // Validate focus hint strictly against projected pages & tiles (KUX-04)
    const focusHint = preview?.layout?.focus && typeof preview.layout.focus === 'object' ? preview.layout.focus : null;
    const configuredTile = (pageId, tile) => pages.some(p => p.id === pageId && (p.widgets || []).some(w => w.id === tile.id && w.type === tile.type));
    const focusMatchedPage = focusHint?.mode === 'media' && focusHint.pageId
      ? (livePages.find(p => p && p.id === focusHint.pageId) || null)
      : null;
    const focusMatchedTile = focusMatchedPage && focusHint.tileId
      ? ((Array.isArray(focusMatchedPage.tiles) ? focusMatchedPage.tiles : []).find(t => t && t.id === focusHint.tileId && t.type === 'sonos_zone' && configuredTile(focusMatchedPage.id, t)) || null)
      : null;

    // Projected Sonos tiles ONLY (never substitute owner inventory for a registered device's preview!)
    const projectedSonosTiles = livePages
      .flatMap(p => (Array.isArray(p?.tiles) ? p.tiles : []).filter(t => t && configuredTile(p.id, t)))
      .filter(t => t.type === 'sonos_zone');
    const projectedPlayingTile = projectedSonosTiles.find(t =>
      t.media?.state === 'playing' || (t.action?.service === 'media_pause' && !t.media)
    ) || null;

    const focusSessionKey = focusMatchedTile
      ? `${focusHint.pageId}:${focusHint.tileId}:${focusMatchedTile.media?.state || focusMatchedTile.value || ''}:${focusMatchedTile.sub || ''}`
      : '';
    const isDismissed = Boolean(dismissedFocusKey && focusSessionKey && dismissedFocusKey === focusSessionKey);

    const tileReportsPlaying = focusMatchedTile
      ? (typeof focusMatchedTile.media?.state === 'string' && focusMatchedTile.media.state
        ? focusMatchedTile.media.state === 'playing'
        : (!isDeviceProjection
          ? (focusMatchedTile.action?.service === 'media_pause' || /spiller/i.test(String(focusMatchedTile.value || '')))
          : /spiller/i.test(String(focusMatchedTile.value || ''))))
      : false;

    const mediaFocusEnabled = layout?.mediaFocus === true || (layout?.mediaFocus !== false && Boolean(focusMatchedTile));
    const canAutoFocusLive = !scenario.simulated
      && !stopped
      && !media.stale
      && hasMediaScope
      && mediaFocusEnabled
      && Boolean(focusMatchedTile)
      && tileReportsPlaying
      && !isDismissed;

    const modeKey = ['auto', 'overview', 'music', 'home'].includes(requestedMode) ? requestedMode : 'auto';
    let effectiveMode = 'overview';
    let autoFocused = false;
    let focusReason = 'Overblik';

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
      focusReason = isDismissed ? 'Overblik (musikfokus afvist manuelt)' : 'Overblik';
    }

    // Build focusMusic strictly from projected tile data (never leaking unconfigured owner zones!)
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
        metadataHiddenByScope: false,
        controlStatus: 'read_only',
        controlLabel: 'Simuleret',
      };
    } else {
      const tile = focusMatchedTile || projectedPlayingTile || projectedSonosTiles[0] || null;
      if (tile) {
        const tm = tile.media && typeof tile.media === 'object' ? tile.media : null;
        const tileControls = tm?.controls && typeof tm.controls === 'object' ? tm.controls : null;
        const tileState = String(tm?.state || (tile.action?.service === 'media_pause' ? 'playing' : tile.action?.service === 'media_play' ? 'paused' : 'unknown')).toLowerCase();
        const tileIsPlaying = tileState === 'playing' || tileState === 'buffering';
        const entityId = String(tile.action?.entityId || tm?.entityId || '').toLowerCase();
        const desiredService = tile.action?.service === 'media_pause' || tile.action?.service === 'media_play'
          ? tile.action.service
          : null;
        const canTileCtrl = Boolean(!stopped && !media.stale && hasSmartHomeScope && tile.action && entityId);
        const volPct = tm?.volumePct != null && Number.isFinite(Number(tm.volumePct)) ? Math.max(0, Math.min(100, Math.round(Number(tm.volumePct)))) : null;
        const projectedSub = hasMediaScope ? String(tile.sub || '') : '';
        focusMusic = {
          simulated: false,
          entityId,
          name: String(tile.title || 'Sonos'),
          state: tileState,
          stateLabel: SONOS_STATE_LABELS[tileState] || String(tile.value || 'Ukendt'),
          isPlaying: tileIsPlaying,
          mediaArtist: '',
          mediaTitle: '',
          nowPlaying: projectedSub,
          volumePct: volPct,
          canControl: canTileCtrl,
          canToggle: Boolean(canTileCtrl && desiredService),
          canSetVolume: Boolean(canTileCtrl && (tileControls?.volumeUp || tileControls?.volumeDown || (!isDeviceProjection && volPct !== null && ['playing', 'paused', 'buffering'].includes(tileState)))),
          desiredService,
          actionLabel: desiredService === 'media_pause' ? 'Pause' : desiredService === 'media_play' ? 'Afspil' : 'Kun visning',
          controls: canTileCtrl ? tileControls : null,
          metadataHiddenByScope: isDeviceProjection && !hasMediaScope,
          controlStatus: canTileCtrl ? 'controllable' : (tileState === 'unavailable' ? 'unavailable' : 'read_only'),
          controlLabel: canTileCtrl ? 'Kan styres' : (tileState === 'unavailable' ? 'Utilgængelig' : 'Kun visning'),
        };
      }
    }

    const allLiveTiles = livePages.flatMap(p => (Array.isArray(p?.tiles) ? p.tiles : []).filter(t => t && configuredTile(p.id, t)));
    const transitTile = tiles.find(t => t.type === 'transit_next')
      || allLiveTiles.find(t => t.type === 'transit_next')
      || null;
    const alertTile = tiles.find(t => t.type === 'approvals_badge' || t.type === 'deadlines' || t.type === 'next_event')
      || allLiveTiles.find(t => t.type === 'approvals_badge' || t.type === 'deadlines' || t.type === 'next_event')
      || null;
    const headerAlerts = (Array.isArray(preview?.layout?.header) ? preview.layout.header : []).find(h => h.type === 'alerts') || null;
    const quickStrip = [
      transitTile
        ? { kind: 'transport', title: transitTile.title || 'Transport', value: transitTile.value || '—', sub: transitTile.sub || '', level: transitTile.level || 'neutral' }
        : { kind: 'transport', title: 'Transport', value: '—', sub: 'Tilføj Bus og tog på siden', level: 'neutral' },
      alertTile
        ? { kind: 'notice', title: alertTile.title || 'Påmindelser', value: alertTile.value || '—', sub: alertTile.sub || '', level: alertTile.level || 'neutral' }
        : { kind: 'notice', title: 'Godkendelser', value: headerAlerts?.text || '—', sub: 'Ingen aktive beskeder', level: 'neutral' },
    ];

    const homeTypes = new Set(['ha_action', 'hue_scene', 'dk2_energy', 'elspot_window']);
    const homeTiles = [];
    for (const page of pages) {
      const lp = livePages.find(p => p && p.id === page.id) || null;
      const lpTiles = Array.isArray(lp?.tiles) ? lp.tiles : [];
      for (const w of (page.widgets || [])) {
        if (!homeTypes.has(w.type)) continue;
        const lt = lpTiles.find(t => t && t.id === w.id && t.type === w.type) || null;
        const meta = widgetMetaFn(w.type);
        const isHueOrHa = w.type === 'ha_action' || w.type === 'hue_scene';
        const controllable = Boolean(lt?.action && !stopped && !scenario.simulated && hasSmartHomeScope);
        const lightInfo = lt?.light && typeof lt.light === 'object' ? lt.light : null;
        homeTiles.push({
          id: w.id,
          pageId: page.id,
          type: w.type,
          title: lt?.title || w.title || meta.defaultTitle || w.type,
          value: lt?.value || '—',
          sub: lt?.sub || (isHueOrHa ? 'Vælg enhed i designeren' : (meta.label || '')),
          level: lt?.level || 'neutral',
          action: controllable ? lt.action : null,
          light: lightInfo,
          brightnessPct: Number.isInteger(lightInfo?.brightnessPct) ? lightInfo.brightnessPct : null,
          brightnessControls: controllable && lightInfo?.controls ? lightInfo.controls : null,
          controllable,
          disabledReason: scenario.simulated
            ? 'Simuleret forhåndsvisning'
            : (stopped ? 'ASTINUS er stoppet' : (!hasSmartHomeScope ? 'Skærm mangler Smart Home-tilladelse' : (!controllable && isHueOrHa ? 'Kun visning / kræver HA-allowlist' : ''))),
        });
      }
    }

    return {
      requestedMode: modeKey,
      effectiveMode,
      autoFocused,
      isDismissed,
      focusSessionKey,
      focusReason,
      isDeviceProjection,
      deviceScopes,
      hasMediaScope,
      hasSmartHomeScope,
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
    LEGACY_MAX_TILES,
    COMPONENT_GROUPS,
    STARTER_TEMPLATES,
    clampVolumeLevel,
    getScenario,
    levelLabel,
    buildTileAccessibleText,
    buildSonosDropdownOptions,
    buildHomeTargetDropdown,
    assessFirmwareCompatibility,
    resolvePreviewTiles,
    overviewDetailRows,
    resolveDynamicPreview,
    normalizeSonosMedia,
  });

  if (typeof document === 'undefined') return;

  function create({ api, toast, el, pill, byId, getToken = () => 'fixture' }) {
    const kioskState = {
      layout: null,
      savedLayout: null,
      meta: null,
      preview: null,
      devices: [],
      selectedDeviceId: '',
      selectedBoard: 'guition-4848s040',
      activeSection: 'design',
      mobilePane: 'preview',
      activePageIdx: 0,
      selectedWidgetId: '',
      previewMode: 'auto',
      previewScenario: 'live',
      dismissedFocusKey: '',
      editingDeviceScopesId: '',
      showManualTargetIds: new Set(),
      dirty: false,
      sonosRefreshId: 0,
      deviceLoadId: 0,
      pendingMediaIds: new Set(),
      pendingHomeIds: new Set(),
      dragWidgetId: '',
    };

    const isDesignerMounted = () => Boolean(byId('kiosk-tile-inspector'));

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

    function confirmDiscardIfDirty(actionLabel = 'fortsætte') {
      if (!kioskState.dirty) return true;
      if (typeof globalThis.confirm === 'function') {
        return globalThis.confirm(`Du har ikke-gemte ændringer i layout-kladden. Kassér ændringerne for at ${actionLabel}?`);
      }
      return true;
    }

    function setSection(sectionId) {
      const valid = ['design', 'components', 'screens', 'advanced'].includes(sectionId) ? sectionId : 'design';
      kioskState.activeSection = valid;
      const tabs = byId('kiosk-section-tabs');
      if (tabs) {
        for (const btn of tabs.querySelectorAll?.('[data-kiosk-section]') || []) {
          const active = btn.dataset.kioskSection === valid;
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-selected', String(active));
        }
      }
      for (const sec of ['design', 'components', 'screens', 'advanced']) {
        const panel = byId(`kiosk-section-${sec}`);
        if (panel) panel.classList.toggle('hidden', sec !== valid);
      }
    }

    function setMobilePane(pane) {
      const valid = pane === 'edit' ? 'edit' : 'preview';
      kioskState.mobilePane = valid;
      const sw = byId('kiosk-mobile-pane-switch');
      if (sw) {
        for (const btn of sw.querySelectorAll?.('[data-kiosk-mobile-pane]') || []) {
          const active = btn.dataset.kioskMobilePane === valid;
          btn.className = `${active ? 'primary' : 'secondary'} compact-btn`;
          btn.setAttribute('aria-pressed', String(active));
        }
      }
      byId('kiosk-design-preview-col')?.classList.toggle('is-mobile-hidden', valid !== 'preview');
      byId('kiosk-design-editor-col')?.classList.toggle('is-mobile-hidden', valid !== 'edit');
    }

    function ensureSelectedWidget() {
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      const widgets = Array.isArray(page?.widgets) ? page.widgets : [];
      if (!widgets.length) {
        kioskState.selectedWidgetId = '';
        return null;
      }
      const found = widgets.find(w => w.id === kioskState.selectedWidgetId);
      if (found) return found;
      kioskState.selectedWidgetId = widgets[0].id;
      return widgets[0];
    }

    function markDirty() {
      if (kioskState.layout) kioskState.layout.preset = 'custom';
      kioskState.dirty = true;
      renderDraftBar();
    }

    function renderDraftBar() {
      const bar = byId('kiosk-draft-bar');
      const status = byId('kiosk-draft-status');
      const cancelBtn = byId('kiosk-layout-cancel-btn');
      if (bar) bar.classList.toggle('is-dirty', kioskState.dirty);
      if (status) {
        status.className = `pill ${kioskState.dirty ? 'pill-yellow' : 'pill-green'}`;
        status.textContent = kioskState.dirty ? 'Ikke-gemte ændringer (kladde)' : 'Layout gemt';
      }
      if (cancelBtn) cancelBtn.disabled = !kioskState.dirty;
    }

    function renderFirmwareBanner() {
      const banner = byId('kiosk-firmware-banner');
      if (!banner || !kioskState.layout) return;
      const compat = assessFirmwareCompatibility(kioskState.layout, kioskState.preview);
      banner.className = `kiosk-firmware-banner small-text${compat.hasOverflowTiles || compat.needsUpgrade ? ' is-warn' : ''}`;
      banner.dataset.firmwareMode = compat.mode;
      banner.replaceChildren(
        el('strong', { text: `${compat.badge}: ` }),
        el('span', { text: compat.message }),
      );
    }

    function renderRuntimeDiagnostics() {
      const box = byId('kiosk-runtime-status');
      if (!box) return;
      const media = kioskState.preview?.media;
      const home = kioskState.preview?.home;
      const agentVersion = home?.agentVersion || media?.agentVersion || null;
      const rev = home?.homeControlRevision ?? media?.homeControlRevision ?? null;
      const trackReady = media?.mediaTrackControl === true;
      const dimReady = home?.lightBrightnessControl === true;
      const controlStatus = home?.controlStatus || media?.controlStatus || 'ikke verificeret';
      box.replaceChildren(
        el('div', { className: 'card-head' },
          el('strong', { text: 'Forbindelse & LAN-agent kapacitet' }),
          pill(controlStatus === 'ready' ? 'green' : 'neutral', controlStatus === 'ready' ? 'Klar til styring' : controlStatus),
        ),
        el('span', {
          className: 'muted small-text',
          text: `LAN-agent: ${agentVersion || 'ukendt version'}${rev !== null ? ` (rev. ${rev})` : ''} · Nummerskift: ${trackReady ? 'tilgængelig' : 'ikke aktiv'} · Lysdæmpning: ${dimReady ? 'tilgængelig' : 'ikke aktiv'}`,
        }),
      );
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
              if (mode.id === 'auto') kioskState.dismissedFocusKey = '';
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

    function reorderWidgets(fromId, toId) {
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      if (!page || !Array.isArray(page.widgets) || fromId === toId) return;
      const fromIdx = page.widgets.findIndex(w => w.id === fromId);
      const toIdx = page.widgets.findIndex(w => w.id === toId);
      if (fromIdx < 0 || toIdx < 0) return;
      const [moved] = page.widgets.splice(fromIdx, 1);
      page.widgets.splice(toIdx, 0, moved);
      kioskState.selectedWidgetId = moved.id;
      markDirty();
      renderKioskLayoutEditor();
    }

    function renderKioskPreview() {
      const frame = byId('kiosk-preview-frame');
      const layout = kioskState.layout;
      if (!frame || !layout) return;
      renderKioskPreviewControls();
      renderFirmwareBanner();

      const designerMode = isDesignerMounted();
      const theme = layout.theme || 'dark';
      const is480x320 = kioskState.selectedBoard === 'generic-480x320';
      const resLabel = is480x320 ? '480×320' : '480×480';
      // A projection describes the persisted layout, not a newly edited target.
      // Keep live data only for fields whose type/config still match the saved field.
      const savedPages = kioskState.savedLayout?.pages || [];
      const sourcePreview = kioskState.preview;
      const preview = sourcePreview?.layout?.pages && kioskState.savedLayout
        ? { ...sourcePreview, layout: { ...sourcePreview.layout, pages: sourcePreview.layout.pages.map(p => ({
            ...p,
            tiles: (p.tiles || []).filter(t => {
              const saved = savedPages.find(sp => sp.id === p.id)?.widgets?.find(w => w.id === t.id);
              const draft = layout.pages?.find(dp => dp.id === p.id)?.widgets?.find(w => w.id === t.id);
              return saved && draft && saved.type === draft.type
                && JSON.stringify(saved.config || {}) === JSON.stringify(draft.config || {});
            }),
          })) } }
        : sourcePreview;
      const dyn = resolveDynamicPreview({
        layout,
        preview,
        activePageIdx: kioskState.activePageIdx,
        requestedMode: kioskState.previewMode,
        scenarioId: kioskState.previewScenario,
        dismissedFocusKey: kioskState.dismissedFocusKey,
        widgetMetaFn: wType => kioskWidgetMeta(wType),
      });
      kioskState.activePageIdx = dyn.pIdx;

      const { scenario, tiles, activePage, pages, pIdx, effectiveMode, autoFocused } = dyn;
      const liveHdr = kioskState.preview?.layout?.header || [];
      const compat = assessFirmwareCompatibility(layout, kioskState.preview);

      const scopeBar = byId('kiosk-preview-scope-bar');
      if (scopeBar) {
        const activeDev = kioskState.selectedDeviceId
          ? kioskState.devices.find(d => d.id === kioskState.selectedDeviceId)
          : null;
        const devLabel = activeDev
          ? `${activeDev.name} (${activeDev.hasLayoutOverride ? 'individuelt layout' : 'arver standardlayout'})`
          : 'Standardlayout (alle skærme uden eget layout)';
        const scopeLabel = activeDev
          ? `Rettigheder: ${(activeDev.scopes || ['read:snapshot']).join(', ')}`
          : 'Ejer-forhåndsvisning · Design-tilstand (ingen fysiske handlinger)';
        scopeBar.replaceChildren(
          el('strong', { text: devLabel }),
          el('span', { text: scopeLabel }),
        );
      }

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
          simBanner.textContent = `SIMULERET DATA (${scenario.label}): ${scenario.description} Kun lokal forhåndsvisning — ingen fysisk enhed påvirkes.`;
        } else {
          simBanner.classList.add('hidden');
          simBanner.textContent = '';
        }
      }

      const headerBar = el('div', { className: 'kiosk-preview-header' });
      const headerItems = Array.isArray(layout.headerWidgets) && layout.headerWidgets.length ? layout.headerWidgets : ['clock'];
      for (const hType of headerItems.slice(0, 3)) {
        const liveMatch = liveHdr.find(h => h.type === hType);
        headerBar.append(el('span', { text: liveMatch?.text || '—' }));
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
          // Design preview NEVER triggers physical writes; legacy non-designer test harness retains live click.
          const canLiveExec = !designerMode && !music.simulated;
          const canLiveToggle = canLiveExec && Boolean(music.canToggle && music.entityId && music.desiredService);
          const canLiveVol = canLiveExec && Boolean(music.canSetVolume && music.entityId);
          const trackLine = music.metadataHiddenByScope
            ? 'Musik skjult (skærm mangler read:media)'
            : (music.mediaTitle || music.nowPlaying || (music.state === 'unavailable' ? 'Højttaler utilgængelig' : 'Vælg musik på telefonen'));
          const artistLine = music.metadataHiddenByScope ? '' : (music.mediaArtist || (music.source && music.source !== trackLine ? music.source : ''));
          const playLabel = isPending ? 'Sender…' : (music.actionLabel || 'Kun visning');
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
                      disabled: isPending || designerMode,
                      'aria-label': `Forrige nummer på ${music.name}`,
                      dataset: { musicHeroTrack: 'previous', ...(canLiveExec ? { sonosTrackEntity: music.entityId } : {}) },
                      text: '⏮',
                      onClick: () => {
                        if (!canLiveExec || isPending || !music.controls?.previousTrack) return;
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
                      disabled: isPending || designerMode,
                      'aria-label': `Næste nummer på ${music.name}`,
                      dataset: { musicHeroTrack: 'next', ...(canLiveExec ? { sonosTrackEntity: music.entityId } : {}) },
                      text: '⏭',
                      onClick: () => {
                        if (!canLiveExec || isPending || !music.controls?.nextTrack) return;
                        void triggerKioskMediaAction(music.entityId, 'media_next_track', music.name, { suppliedAction: music.controls.nextTrack });
                      },
                    })
                  : null,
                music.volumePct !== null || music.controls?.volumeDown || music.controls?.volumeUp
                  ? el('button', {
                      type: 'button',
                      className: 'kiosk-preview-action-btn',
                      disabled: isPending || !canLiveExec || (!music.controls?.volumeDown && (!canLiveVol || volCur === null || volCur <= 0)),
                      dataset: { musicHeroVol: 'down' },
                      'aria-label': `Sænk lydstyrke på ${music.name}`,
                      text: 'Vol −',
                      onClick: () => {
                        if (!canLiveExec || isPending) return;
                        if (music.controls?.volumeDown) {
                          void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { suppliedAction: music.controls.volumeDown });
                          return;
                        }
                        if (!canLiveVol || volCur === null) return;
                        const next = clampVolumeLevel(volCur - VOLUME_STEP_PCT);
                        void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { volumeLevel: next.volumeLevel, pct: next.pct });
                      },
                    })
                  : null,
                music.volumePct !== null
                  ? el('span', { className: 'kiosk-preview-music-vol-label', text: `${music.volumePct}%` })
                  : null,
                music.volumePct !== null || music.controls?.volumeDown || music.controls?.volumeUp
                  ? el('button', {
                      type: 'button',
                      className: 'kiosk-preview-action-btn',
                      disabled: isPending || !canLiveExec || (!music.controls?.volumeUp && (!canLiveVol || volCur === null || volCur >= MAX_VOLUME_PCT)),
                      dataset: { musicHeroVol: 'up' },
                      'aria-label': `Øg lydstyrke på ${music.name}`,
                      text: 'Vol +',
                      onClick: () => {
                        if (!canLiveExec || isPending) return;
                        if (music.controls?.volumeUp) {
                          void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { suppliedAction: music.controls.volumeUp });
                          return;
                        }
                        if (!canLiveVol || volCur === null) return;
                        const next = clampVolumeLevel(volCur + VOLUME_STEP_PCT);
                        void triggerKioskMediaAction(music.entityId, 'volume_set', music.name, { volumeLevel: next.volumeLevel, pct: next.pct });
                      },
                    })
                  : null,
                el('button', {
                  type: 'button',
                  className: 'kiosk-preview-action-btn kiosk-preview-back-btn',
                  dataset: { previewBackOverview: 'true' },
                  text: '← Overblik',
                  onClick: () => {
                    if (dyn.focusSessionKey) kioskState.dismissedFocusKey = dyn.focusSessionKey;
                    if (kioskState.previewMode === 'music') kioskState.previewMode = 'auto';
                    renderKioskPreview();
                  },
                }),
              ),
            ),
          );
        } else {
          accessibleParts.push('Musik: Intet Sonos-felt konfigureret på denne skærm');
          musicBody.append(
            el('div', { className: 'kiosk-preview-music-hero kiosk-tile-neutral' },
              el('strong', { text: 'Intet Sonos-felt på denne skærm' }),
              el('span', { className: 'kiosk-preview-tile-sub', text: 'Tilføj Sonos Now Playing fra Felter-biblioteket for at aktivere musikvisning.' }),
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
            const dimLabel = hTile.brightnessPct !== null
              ? `Lysstyrke ${hTile.brightnessPct}%${hTile.brightnessControls ? ' · Lys − / +' : ''}`
              : '';
            const subText = [dimLabel, hTile.disabledReason || hTile.sub].filter(Boolean).join(' · ');
            accessibleParts.push(buildTileAccessibleText({
              title: hTile.title,
              value: hTile.value,
              sub: subText,
              level: hTile.level,
              simulated: scenario.simulated,
            }));
            const selected = designerMode && kioskState.selectedWidgetId === hTile.id;
            homeGrid.append(el('button', {
              type: 'button',
              className: `kiosk-preview-tile kiosk-preview-tile-btn kiosk-tile-${['green', 'amber', 'yellow', 'red'].includes(hTile.level) ? hTile.level : 'neutral'}${selected ? ' is-selected' : ''}`,
              'aria-pressed': String(selected),
              dataset: {
                homeTileType: hTile.type,
                homeTileId: hTile.id,
                controllable: String(hTile.controllable),
                hasDimming: String(Boolean(hTile.brightnessControls)),
              },
              onClick: () => {
                if (designerMode) {
                  kioskState.selectedWidgetId = hTile.id;
                  const targetPageIdx = pages.findIndex(p => p.id === hTile.pageId);
                  if (targetPageIdx >= 0) kioskState.activePageIdx = targetPageIdx;
                  renderKioskLayoutEditor();
                }
              },
            },
              el('span', { className: 'kiosk-preview-tile-title', text: hTile.title }),
              el('span', { className: 'kiosk-preview-tile-val', text: hTile.value }),
              dimLabel ? el('span', { className: 'kiosk-preview-dim-badge', text: dimLabel }) : null,
              el('span', { className: 'kiosk-preview-tile-sub', text: hTile.disabledReason || hTile.sub }),
            ));
          }
        } else {
          accessibleParts.push('Hjem: Ingen lys eller scener tilføjet på denne skærm endnu');
          homeGrid.append(el('div', { className: 'kiosk-preview-tile kiosk-tile-neutral' },
            el('span', { className: 'kiosk-preview-tile-title', text: 'Philips Hue & Hjem' }),
            el('span', { className: 'kiosk-preview-tile-val', text: 'Ingen lys/scener valgt' }),
            el('span', { className: 'kiosk-preview-tile-sub', text: 'Tilføj Lys eller Lysscene under Felter.' }),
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
        const cols = layout.columns === 3 ? 3 : 2;
        const grid = el('div', { className: `kiosk-preview-grid kiosk-cols-${cols} kiosk-adaptive-grid` });
        const arrangement = activePage.arrangement || 'auto';
        const focus = (arrangement === 'focus' || (arrangement === 'auto' && cols === 2 && tiles.length === 3))
          && tiles.length > 1 && tiles.length <= 1 + 2 * cols;
        tiles.forEach((tile, idx) => {
          const level = ['green', 'amber', 'yellow', 'red', 'neutral'].includes(tile.level) ? tile.level : 'neutral';
          const dimText = Number.isInteger(tile.light?.brightnessPct) ? `${tile.light.brightnessPct}%` : '';
          const fullSub = [dimText, tile.sub || ''].filter(Boolean).join(' · ');
          const isLiveMediaAction = !designerMode
            && !tile.simulated
            && tile.type === 'sonos_zone'
            && tile.action?.type === 'ha_action'
            && tile.action?.domain === 'media_player'
            && (tile.action?.service === 'media_play' || tile.action?.service === 'media_pause')
            && typeof tile.action?.entityId === 'string';
          const isBusy = isLiveMediaAction && kioskState.pendingMediaIds.has(tile.action.entityId);
          const reported = preview?.device?.firmwareCapabilities;
          const reportAge = Date.now() - Date.parse(reported?.observedAt || '');
          const detailRows = overviewDetailRows(tile, { count:tiles.length, cols, focus, index:idx,
            landscape:is480x320, supported: compat.mode === 'dynamic' && reported?.detailLists === true
              && reportAge >= 0 && reportAge < 600_000 });
          const valText = isBusy ? 'Sender…' : detailRows.length ? detailRows.join('\n') : tile.value;
          const valClass = 'kiosk-preview-tile-val' + (detailRows.length ? ' kiosk-preview-tile-list' : '');
          const isLegacyOverflow = compat.mode === 'legacy-2x2' && idx >= LEGACY_MAX_TILES;
          const isPriorityWide = focus && idx === 0;
          const restCount = tiles.length - (focus ? 1 : 0);
          const restIndex = idx - (focus ? 1 : 0);
          const rowCount = isPriorityWide ? 1 : Math.min(cols, restCount - Math.floor(restIndex / cols) * cols);
          const spanClass = ' kiosk-span-' + (6 / rowCount);
          const isSelected = designerMode && !tile.simulated && kioskState.selectedWidgetId === tile.id;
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
              className: `kiosk-preview-tile kiosk-preview-tile-btn kiosk-tile-${level}${spanClass}`,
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
              el('span', { className: valClass, text: valText, title: valText }),
              el('span', { className: 'kiosk-preview-tile-sub', text: fullSub, title: fullSub }),
            ));
          } else if (designerMode && !tile.simulated) {
            const tileBtn = el('button', {
              type: 'button',
              className: `kiosk-preview-tile kiosk-preview-tile-btn kiosk-tile-${level}${isSelected ? ' is-selected' : ''}${isLegacyOverflow ? ' is-legacy-overflow' : ''}${isPriorityWide ? ' is-priority-wide' : ''}${spanClass}`,
              'aria-label': `${a11yText} — tryk for at redigere felt`,
              'aria-pressed': String(isSelected),
              draggable: 'true',
              dataset: {
                previewTileId: tile.id,
                tileType: tile.type,
                tileLevel: level,
                tileSimulated: 'false',
                legacyOverflow: String(isLegacyOverflow),
              },
              onClick: () => {
                kioskState.selectedWidgetId = tile.id;
                setMobilePane('edit');
                renderKioskLayoutEditor();
              },
            },
              el('span', { className: 'kiosk-preview-tile-title', text: isLegacyOverflow ? `${tile.title} (ny FW)` : tile.title, title: tile.title }),
              el('span', { className: valClass, text: valText, title: valText }),
              el('span', { className: 'kiosk-preview-tile-sub', text: fullSub, title: fullSub }),
            );
            tileBtn.addEventListener('dragstart', ev => {
              kioskState.dragWidgetId = tile.id;
              ev.dataTransfer?.setData?.('text/plain', tile.id);
            });
            tileBtn.addEventListener('dragover', ev => {
              ev.preventDefault();
              tileBtn.classList.add('is-drag-over');
            });
            tileBtn.addEventListener('dragleave', () => {
              tileBtn.classList.remove('is-drag-over');
            });
            tileBtn.addEventListener('drop', ev => {
              ev.preventDefault();
              tileBtn.classList.remove('is-drag-over');
              const srcId = kioskState.dragWidgetId || ev.dataTransfer?.getData?.('text/plain') || '';
              kioskState.dragWidgetId = '';
              if (srcId && srcId !== tile.id) reorderWidgets(srcId, tile.id);
            });
            grid.append(tileBtn);
          } else {
            grid.append(el('div', {
              className: `kiosk-preview-tile kiosk-tile-${level}${isPriorityWide ? ' is-priority-wide' : ''}${spanClass}`,
              role: 'group',
              'aria-label': a11yText,
              dataset: { tileType: tile.type, tileLevel: level, tileSimulated: String(tile.simulated) },
            },
              el('span', { className: 'kiosk-preview-tile-title', text: tile.title, title: tile.title }),
              el('span', { className: valClass, text: valText, title: valText }),
              el('span', { className: 'kiosk-preview-tile-sub', text: fullSub, title: fullSub }),
            ));
          }
        });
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

    async function refreshKioskSnapshot({ silent = false, deviceId = kioskState.selectedDeviceId } = {}) {
      const sessionToken = getToken();
      if (!sessionToken) return;
      const reqId = ++kioskState.sonosRefreshId;
      const targetDeviceId = deviceId || '';
      const btn = byId('kiosk-sonos-refresh-btn');
      if (btn) btn.disabled = true;
      try {
        const qs = targetDeviceId ? `?deviceId=${encodeURIComponent(targetDeviceId)}` : '';
        const snap = await api(`/api/kiosk/snapshot${qs}`);
        // Guard against out-of-order responses after switching screens or logging out (KUX-03)
        if (reqId !== kioskState.sonosRefreshId || sessionToken !== getToken() || targetDeviceId !== kioskState.selectedDeviceId) return;
        if (snap && typeof snap === 'object') {
          kioskState.preview = snap;
          renderKioskSonosZones();
          renderOwnerHomeControls();
          renderTileInspector();
          renderRuntimeDiagnostics();
          renderKioskPreview();
        }
      } catch (error) {
        if (reqId !== kioskState.sonosRefreshId || sessionToken !== getToken() || targetDeviceId !== kioskState.selectedDeviceId) return;
        if (error.status === 401 || error.status === 403) clearKioskState();
        if (!silent) toast(error.message || 'Kunne ikke opdatere status.');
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

    async function triggerOwnerHomeAction(actionObj, label = '') {
      const sessionToken = getToken();
      if (!sessionToken || !actionObj || typeof actionObj !== 'object' || !actionObj.entityId) return;
      const entityId = String(actionObj.entityId);
      if (kioskState.pendingHomeIds.has(entityId)) return;
      kioskState.pendingHomeIds.add(entityId);
      renderOwnerHomeControls();
      try {
        const res = await api('/api/kiosk/action', {
          method: 'POST',
          body: JSON.stringify({ ...actionObj }),
        });
        if (sessionToken !== getToken()) return;
        toast(res?.message || `Anmodning accepteret for ${label || entityId} — opdaterer status…`);
        await refreshKioskSnapshot({ silent: true });
      } catch (error) {
        if (sessionToken !== getToken()) return;
        const code = error?.code || error?.data?.code || '';
        if (code === 'KIOSK_ACTION_UNKNOWN' || error?.status === 502) {
          toast('Handlingsresultat ukendt — opdatér status før nyt forsøg.');
        } else if (error?.status === 409) {
          toast(error.message || 'Enhedens status har ændret sig — henter seneste status.');
          await refreshKioskSnapshot({ silent: true });
        } else {
          toast(error.message || 'Kunne ikke styre enheden via Home Assistant.');
        }
      } finally {
        if (sessionToken === getToken()) {
          kioskState.pendingHomeIds.delete(entityId);
          renderOwnerHomeControls();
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
      const newWidget = {
        id: `w-sonos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        type: 'sonos_zone',
        title: String(zone.name || 'Sonos').slice(0, 28),
        config: { entityId: zone.entityId },
      };
      widgets.push(newWidget);
      page.widgets = widgets;
      kioskState.selectedWidgetId = newWidget.id;
      markDirty();
      renderKioskLayoutEditor();
      toast(`Tilføjede ${zone.name} til "${page.title}" (kladde) — klik Gem layout for at gemme.`);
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
        if (media.status === 'unavailable') { pillLevel = 'red'; pillText = 'Utilgængelig'; }
        else if (media.status === 'stopped') { pillLevel = 'red'; pillText = 'Stoppet'; }
        else if (media.status === 'stale') { pillLevel = 'yellow'; pillText = 'Forældet'; }
        else if (media.status === 'empty') { pillLevel = 'neutral'; pillText = '0 zoner'; }
        else if (media.status === 'ready') {
          pillLevel = playingCount > 0 ? 'green' : 'neutral';
          pillText = playingCount > 0 ? `${playingCount} spiller · ${media.zones.length} zoner` : `${media.zones.length} zoner`;
        }
        pillEl.className = `pill pill-${pillLevel}`;
        pillEl.textContent = pillText;
      }

      if (statusEl) {
        const timeSuffix = media.observedText ? ` (kl. ${media.observedText})` : '';
        if (media.status === 'not_configured') {
          statusEl.textContent = 'Home Assistant / LAN-agent er ikke forbundet endnu. Opsæt forbindelsen under Hjem → Lokal LAN-agent.';
        } else if (media.status === 'unavailable') {
          statusEl.textContent = 'Kunne ikke hente Sonos-zoner fra Home Assistant.';
        } else if (media.status === 'stopped') {
          statusEl.textContent = `ASTINUS er stoppet — afspilningsknapper er sat på pause${timeSuffix}.`;
        } else if (media.status === 'stale') {
          statusEl.textContent = `Målingen fra Home Assistant er forældet${timeSuffix}. Tryk Opdatér zoner før styring.`;
        } else if (media.status === 'empty') {
          statusEl.textContent = `Ingen Sonos-zoner fundet i Home Assistant${timeSuffix}.`;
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
        const cardStateClass = zone.state === 'unavailable' ? 'is-unavailable' : zone.isPlaying ? 'is-playing' : zone.state === 'paused' ? 'is-paused' : '';
        const statePillLevel = zone.state === 'unavailable' ? 'red' : zone.isPlaying ? 'green' : (zone.state === 'paused' || zone.state === 'buffering') ? 'yellow' : 'neutral';
        const controlPillLevel = zone.controlStatus === 'controllable' ? 'green' : (zone.controlStatus === 'unavailable' || zone.controlStatus === 'stopped') ? 'red' : (zone.controlStatus === 'stale' || zone.controlStatus === 'group_blocked') ? 'yellow' : 'neutral';
        const nowPlayingText = zone.nowPlaying
          || (zone.state === 'unavailable' ? 'Højttaler utilgængelig' : zone.desiredService ? 'Klar til afspilning' : 'Vælg musik på telefonen');
        const alreadyOnPage = activePageWidgets.some(w => w.type === 'sonos_zone' && (w.config?.entityId || '') === zone.entityId);
        const btnLabel = pending ? 'Sender…' : (!zone.canControl && zone.desiredService) ? (zone.groupControlBlocked ? 'Gruppe blokeret' : 'Kun visning') : (zone.actionLabel || 'Ingen kø');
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
          dataset: { sonosZone: zone.entityId, sonosState: zone.state, sonosControl: zone.controlStatus },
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
            dataset: { sonosToggle: zone.entityId, sonosService: zone.desiredService || '' },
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

    function renderOwnerHomeControls() {
      const pillEl = byId('kiosk-owner-home-pill');
      const statusEl = byId('kiosk-owner-home-status');
      const listEl = byId('kiosk-owner-home-list');
      if (!listEl) return;

      const home = kioskState.preview?.home;
      const stopped = kioskState.preview?.status?.stopped === true;
      if (!home || home.configured === false) {
        if (pillEl) { pillEl.className = 'pill pill-neutral'; pillEl.textContent = 'Ikke forbundet'; }
        if (statusEl) statusEl.textContent = 'Home Assistant lys og scener vises her når LAN-agenten er forbundet.';
        listEl.replaceChildren();
        return;
      }
      if (home.available === false) {
        if (pillEl) { pillEl.className = 'pill pill-red'; pillEl.textContent = 'Utilgængelig'; }
        if (statusEl) statusEl.textContent = 'Kunne ikke hente lys og scener fra Home Assistant.';
        listEl.replaceChildren();
        return;
      }
      const targets = Array.isArray(home.targets) ? home.targets : [];
      const onCount = targets.filter(t => t.state === 'on').length;
      if (pillEl) {
        pillEl.className = `pill pill-${home.stale ? 'yellow' : (onCount > 0 ? 'green' : 'neutral')}`;
        pillEl.textContent = home.stale ? 'Forældet' : `${targets.length} enheder`;
      }
      if (statusEl) {
        const hint = Object.hasOwn(BACKEND_CONTROL_STATUS_HINTS, home.controlStatus) ? BACKEND_CONTROL_STATUS_HINTS[home.controlStatus] : '';
        statusEl.textContent = stopped
          ? 'ASTINUS er stoppet — lysstyring er sat på pause.'
          : home.stale
            ? 'Home Assistant-målingen er forældet. Tryk Opdatér zoner før styring.'
            : hint || 'Direkte ejer-betjening af godkendte Home Assistant lys, dæmpning og scener.';
      }
      if (!targets.length) {
        listEl.replaceChildren();
        return;
      }

      listEl.replaceChildren(...targets.map(t => {
        const pending = kioskState.pendingHomeIds.has(t.entityId);
        const canCtrl = Boolean(!stopped && !home.stale && t.canControl && t.desiredService);
        const actionLabel = pending
          ? 'Sender…'
          : t.domain === 'scene'
            ? 'Aktivér'
            : t.desiredService === 'turn_off'
              ? 'Sluk'
              : t.desiredService === 'turn_on'
                ? 'Tænd'
                : 'Kun visning';
        const dimDown = !stopped && !home.stale && t.controls?.brightnessDown ? t.controls.brightnessDown : null;
        const dimUp = !stopped && !home.stale && t.controls?.brightnessUp ? t.controls.brightnessUp : null;
        const hasDim = Boolean(dimDown || dimUp);

        return el('article', {
          className: `kiosk-sonos-card ${t.state === 'on' ? 'is-playing' : (t.state === 'unavailable' ? 'is-unavailable' : '')}`.trim(),
          dataset: { ownerHomeEntity: t.entityId, ownerHomeDomain: t.domain },
        },
        el('div', { className: 'card-head' },
          el('strong', { text: t.name || t.entityId }),
          el('div', { className: 'row-actions' },
            Number.isInteger(t.brightnessPct) ? pill('neutral', `${t.brightnessPct}%`) : null,
            pill(t.state === 'on' ? 'green' : (t.state === 'unavailable' ? 'red' : 'neutral'), t.label || t.state || 'Ukendt'),
          ),
        ),
        el('div', { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: `${t.state === 'on' ? 'secondary' : 'primary'} compact-btn kiosk-sonos-play-btn`,
            disabled: pending || !canCtrl,
            dataset: { ownerHomeToggle: t.entityId, ownerHomeService: t.desiredService || '' },
            text: canCtrl ? actionLabel : 'Kun visning',
            onClick: () => {
              if (pending || !canCtrl) return;
              void triggerOwnerHomeAction({ type: 'ha_action', domain: t.domain, service: t.desiredService, entityId: t.entityId }, t.name);
            },
          }),
          hasDim
            ? el('button', {
                type: 'button',
                className: 'ghost compact-btn kiosk-sonos-vol-btn',
                disabled: pending || !dimDown,
                'aria-label': `Dæmp lysstyrke på ${t.name}`,
                dataset: { ownerHomeDim: 'down', ownerHomeEntity: t.entityId },
                text: 'Lys −',
                onClick: () => {
                  if (pending || !dimDown) return;
                  void triggerOwnerHomeAction(dimDown, t.name);
                },
              })
            : null,
          hasDim
            ? el('button', {
                type: 'button',
                className: 'ghost compact-btn kiosk-sonos-vol-btn',
                disabled: pending || !dimUp,
                'aria-label': `Øg lysstyrke på ${t.name}`,
                dataset: { ownerHomeDim: 'up', ownerHomeEntity: t.entityId },
                text: 'Lys +',
                onClick: () => {
                  if (pending || !dimUp) return;
                  void triggerOwnerHomeAction(dimUp, t.name);
                },
              })
            : null,
        ));
      }));
    }

    function renderTileInspector() {
      const host = byId('kiosk-tile-inspector');
      const layout = kioskState.layout;
      if (!host || !layout) return;
      const page = layout.pages?.[kioskState.activePageIdx];
      const widgets = Array.isArray(page?.widgets) ? page.widgets : [];
      const w = ensureSelectedWidget();
      if (!w) {
        host.replaceChildren(
          el('strong', { text: 'Intet felt valgt' }),
          el('span', { className: 'muted small-text', text: 'Klik på + Tilføj felt for at indsætte dit første felt på siden.' }),
        );
        return;
      }

      const idx = widgets.findIndex(item => item.id === w.id);
      const meta = kioskWidgetMeta(w.type);
      const showManual = kioskState.showManualTargetIds.has(w.id);

      const titleInput = el('input', {
        type: 'text',
        maxlength: '28',
        value: w.title || meta.defaultTitle || '',
        placeholder: 'Visningsnavn på skærmen',
        dataset: { inspectorTitle: w.id },
      });
      titleInput.addEventListener('input', () => {
        w.title = titleInput.value;
        markDirty();
        renderKioskPreview();
        renderCompactTilesList();
      });

      function createKioskDropdown({ ariaLabel, dataset = {}, options = [], value = '', onChange }) {
        let currentValue = String(value ?? '');
        const currentOpt = options.find(o => String(o.value ?? '') === currentValue) || options[0] || { value: '', label: 'Vælg…' };
        const labelSpan = el('span', { className: 'kiosk-dropdown-label', text: currentOpt.label });
        const menu = el('div', {
          className: 'kiosk-dropdown-menu hidden',
          role: 'listbox',
          'aria-label': ariaLabel,
        });
        const trigger = el('button', {
          type: 'button',
          className: 'kiosk-dropdown-trigger',
          'aria-haspopup': 'listbox',
          'aria-expanded': 'false',
          'aria-label': ariaLabel,
          onClick: () => {
            const willOpen = menu.classList.contains('hidden');
            for (const other of document.querySelectorAll?.('.kiosk-dropdown-menu:not(.hidden)') || []) {
              if (other !== menu) {
                other.classList.add('hidden');
                other.previousElementSibling?.setAttribute?.('aria-expanded', 'false');
              }
            }
            menu.classList.toggle('hidden', !willOpen);
            trigger.setAttribute('aria-expanded', String(willOpen));
          },
        },
          labelSpan,
          el('span', { className: 'kiosk-dropdown-chevron', 'aria-hidden': 'true', text: '▾' }),
        );
        const wrap = el('div', {
          className: 'kiosk-dropdown',
          dataset: { kioskDropdown: 'true', value: currentValue, ...dataset },
        }, trigger, menu);

        for (const opt of options) {
          const optVal = String(opt.value ?? '');
          const selected = optVal === currentValue;
          menu.append(el('button', {
            type: 'button',
            className: `kiosk-dropdown-option${selected ? ' is-selected' : ''}`,
            role: 'option',
            'aria-selected': String(selected),
            dataset: { optionValue: optVal },
            text: opt.label,
            onClick: () => {
              currentValue = optVal;
              wrap.dataset.value = optVal;
              labelSpan.textContent = opt.label;
              menu.classList.add('hidden');
              trigger.setAttribute('aria-expanded', 'false');
              if (typeof onChange === 'function') onChange(optVal);
            },
          }));
        }

        wrap.addEventListener('keydown', event => {
          if (event.key === 'Escape' && !menu.classList.contains('hidden')) {
            menu.classList.add('hidden');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.focus?.();
          }
        });
        return wrap;
      }

      const specificNodes = [];

      if (w.type === 'sonos_zone') {
        const zones = kioskState.preview?.media?.zones || [];
        const { options, selectedValue, isStaleSelection } = buildSonosDropdownOptions(zones, w.config?.entityId || '');
        const sel = createKioskDropdown({
          ariaLabel: 'Vælg Sonos-højttaler',
          dataset: { inspectorSonosSelect: w.id },
          options,
          value: selectedValue,
          onChange: chosen => {
            w.config = { entityId: chosen };
            const matchedZone = zones.find(z => String(z.entityId || '').toLowerCase() === chosen);
            if (matchedZone && (!w.title || w.title === 'Sonos' || w.title === 'Aktiv musik')) {
              w.title = String(matchedZone.name || 'Sonos').slice(0, 28);
            } else if (!chosen && (!w.title || zones.some(z => z.name === w.title))) {
              w.title = 'Sonos';
            }
            markDirty();
            renderKioskLayoutEditor();
          },
        });
        specificNodes.push(
          el('div', { className: 'field' },
            el('span', { className: 'kiosk-field-label', text: 'Sonos-højttaler / rum' }),
            sel,
          ),
        );
        if (isStaleSelection) {
          specificNodes.push(el('span', {
            className: 'muted small-text',
            text: `Gemt højttaler (${selectedValue}) er utilgængelig eller fjernet i Home Assistant og bevares indtil du vælger en anden.`,
          }));
        } else if (!zones.length) {
          specificNodes.push(el('span', {
            className: 'muted small-text',
            text: kioskState.preview?.media?.available === false
              ? 'Kunne ikke hente Sonos-zoner fra Home Assistant. Brug Opdatér zoner.'
              : 'Ingen Sonos-zoner fundet endnu. "Automatisk" viser den aktive højttaler så snart Home Assistant svarer.',
          }));
        }
        specificNodes.push(
          el('div', { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Opdatér højttalere',
              onClick: () => void refreshKioskSnapshot(),
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              dataset: { inspectorManualToggle: w.id },
              text: showManual ? 'Skjul avanceret ID' : 'Avanceret: manuelt ID',
              onClick: () => {
                if (showManual) kioskState.showManualTargetIds.delete(w.id);
                else kioskState.showManualTargetIds.add(w.id);
                renderTileInspector();
              },
            }),
          ),
        );
        if (showManual) {
          const manualIn = el('input', {
            type: 'text',
            maxlength: '80',
            value: w.config?.entityId || '',
            placeholder: 'media_player.kokken (tom = automatisk)',
            dataset: { inspectorManualInput: w.id },
          });
          manualIn.addEventListener('input', () => {
            w.config = { entityId: manualIn.value.trim().toLowerCase() };
            markDirty();
            renderKioskPreview();
          });
          specificNodes.push(el('label', { className: 'field' }, el('span', { text: 'Avanceret: Sonos entity-ID' }), manualIn));
        }
      } else if (w.type === 'ha_action') {
        const dd = buildHomeTargetDropdown(kioskState.preview?.home, w.config || {});
        const domainSel = createKioskDropdown({
          ariaLabel: 'Vælg enhedstype',
          dataset: { inspectorHaDomain: w.id },
          options: dd.domains,
          value: dd.domain,
          onChange: nextDomain => {
            w.config = {
              domain: nextDomain,
              service: nextDomain === 'scene' ? 'turn_on' : 'toggle',
              entityId: '',
            };
            markDirty();
            renderKioskLayoutEditor();
          },
        });

        const entitySel = createKioskDropdown({
          ariaLabel: 'Vælg enhed eller scene',
          dataset: { inspectorHaEntity: w.id },
          options: dd.entityOptions,
          value: dd.entityId,
          onChange: nextEntity => {
            w.config = { domain: dd.domain, service: dd.service, entityId: nextEntity };
            const targetObj = (kioskState.preview?.home?.targets || []).find(t => String(t.entityId || '').toLowerCase() === nextEntity);
            if (targetObj?.name) w.title = String(targetObj.name).slice(0, 28);
            markDirty();
            renderKioskLayoutEditor();
          },
        });

        const actionSel = createKioskDropdown({
          ariaLabel: 'Vælg understøttet handling',
          dataset: { inspectorHaService: w.id },
          options: dd.actionOptions,
          value: dd.service,
          onChange: nextService => {
            w.config = { domain: dd.domain, service: nextService, entityId: dd.entityId };
            markDirty();
            renderKioskLayoutEditor();
          },
        });

        specificNodes.push(
          el('div', { className: 'field' }, el('span', { className: 'kiosk-field-label', text: '1. Enhedstype' }), domainSel),
          el('div', { className: 'field' }, el('span', { className: 'kiosk-field-label', text: '2. Enhed eller scene' }), entitySel),
          el('div', { className: 'field' }, el('span', { className: 'kiosk-field-label', text: '3. Handling ved tryk' }), actionSel),
        );
        if (dd.isStaleEntity) {
          specificNodes.push(el('span', {
            className: 'muted small-text',
            text: `Gemt enhed (${dd.entityId}) blev ikke fundet i Home Assistant og ændres ikke automatisk.`,
          }));
        }
        specificNodes.push(
          el('div', { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Opdatér enheder',
              onClick: () => void refreshKioskSnapshot(),
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              dataset: { inspectorManualToggle: w.id },
              text: showManual ? 'Skjul avanceret ID' : 'Avanceret: manuelt ID',
              onClick: () => {
                if (showManual) kioskState.showManualTargetIds.delete(w.id);
                else kioskState.showManualTargetIds.add(w.id);
                renderTileInspector();
              },
            }),
          ),
        );
        if (showManual) {
          const rawIn = el('input', {
            type: 'text',
            maxlength: '160',
            value: kioskTargetValue(w),
            placeholder: 'light.toggle:light.stue',
            dataset: { inspectorManualInput: w.id },
          });
          rawIn.addEventListener('input', () => {
            applyKioskTargetValue(w, rawIn.value);
            markDirty();
            renderKioskPreview();
          });
          specificNodes.push(el('label', { className: 'field' }, el('span', { text: 'Avanceret: domain.service:entity_id' }), rawIn));
        }
      } else if (w.type === 'hue_scene') {
        const scenes = (kioskState.preview?.home?.targets || []).filter(t => t.domain === 'scene');
        const savedScene = String(w.config?.sceneId || '').trim();
        const sceneOptions = [{ value: '', label: 'Vælg lysscene…' }];
        let matched = savedScene === '';
        for (const sc of scenes) {
          const val = sc.entityId;
          if (val === savedScene) matched = true;
          sceneOptions.push({ value: val, label: `${sc.name || val} (${sc.label || 'Klar'})` });
        }
        if (savedScene && !matched) {
          sceneOptions.push({ value: savedScene, label: `Gemt scene-ID: ${savedScene}` });
        }
        const sel = createKioskDropdown({
          ariaLabel: 'Vælg lysscene',
          dataset: { inspectorHueSceneSelect: w.id },
          options: sceneOptions,
          value: savedScene,
          onChange: nextScene => {
            w.config = { sceneId: nextScene };
            const sc = scenes.find(s => s.entityId === nextScene);
            if (sc?.name) w.title = String(sc.name).slice(0, 28);
            markDirty();
            renderKioskLayoutEditor();
          },
        });
        specificNodes.push(
          el('div', { className: 'field' }, el('span', { className: 'kiosk-field-label', text: 'Philips Hue / HA-scene' }), sel),
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            dataset: { inspectorManualToggle: w.id },
            text: showManual ? 'Skjul manuelt scene-ID' : 'Avanceret: manuelt scene-ID',
            onClick: () => {
              if (showManual) kioskState.showManualTargetIds.delete(w.id);
              else kioskState.showManualTargetIds.add(w.id);
              renderTileInspector();
            },
          }),
        );
        if (showManual) {
          const manualIn = el('input', {
            type: 'text',
            maxlength: '80',
            value: savedScene,
            placeholder: 'Hue scene-ID',
          });
          manualIn.addEventListener('input', () => {
            w.config = { sceneId: manualIn.value.trim() };
            markDirty();
            renderKioskPreview();
          });
          specificNodes.push(el('label', { className: 'field' }, el('span', { text: 'Avanceret: Hue scene-ID' }), manualIn));
        }
      } else if (w.type === 'transit_next') {
        const stopIn = el('input', {
          type: 'text',
          maxlength: '80',
          value: w.config?.stopQuery || '',
          placeholder: 'Tom bruger dit standard-stoppested fra Movia',
        });
        stopIn.addEventListener('input', () => {
          w.config = { stopQuery: stopIn.value.trim() };
          markDirty();
          renderKioskPreview();
        });
        specificNodes.push(el('label', { className: 'field' }, el('span', { text: 'Stoppested (valgfri)' }), stopIn));
      } else if (w.type === 'quick_capture_btn') {
        const capIn = el('input', {
          type: 'text',
          maxlength: '160',
          value: w.config?.text || '',
          placeholder: 'Fx Tilføj mælk på indkøbslisten',
        });
        capIn.addEventListener('input', () => {
          w.config = { text: capIn.value };
          markDirty();
          renderKioskPreview();
        });
        specificNodes.push(el('label', { className: 'field' }, el('span', { text: 'Tekst der gemmes ved tryk' }), capIn));
      } else if (w.type === 'quick_playbook') {
        const pbIn = el('input', {
          type: 'text',
          maxlength: '64',
          value: w.config?.playbookId || '',
          placeholder: 'Playbook-ID fra Agenter-fanen',
        });
        pbIn.addEventListener('input', () => {
          w.config = { playbookId: pbIn.value.trim() };
          markDirty();
          renderKioskPreview();
        });
        specificNodes.push(el('label', { className: 'field' }, el('span', { text: 'Playbook-ID' }), pbIn));
      }

      host.replaceChildren(
        el('div', { className: 'card-head' },
          el('strong', { text: `Redigér felt ${idx + 1}: ${meta.label}` }),
          pill('neutral', page?.title || 'Side'),
        ),
        el('label', { className: 'field' },
          el('span', { text: 'Titel på skærmen' }),
          titleInput,
        ),
        ...specificNodes,
        el('div', { className: 'kiosk-inspector-actions' },
          el('button', {
            type: 'button',
            className: 'secondary compact-btn',
            text: '▲ Flyt op',
            disabled: idx <= 0,
            dataset: { inspectorMove: 'up', widgetId: w.id },
            onClick: () => {
              if (idx <= 0) return;
              [widgets[idx - 1], widgets[idx]] = [widgets[idx], widgets[idx - 1]];
              markDirty();
              renderKioskLayoutEditor();
            },
          }),
          el('button', {
            type: 'button',
            className: 'secondary compact-btn',
            text: '▼ Flyt ned',
            disabled: idx >= widgets.length - 1,
            dataset: { inspectorMove: 'down', widgetId: w.id },
            onClick: () => {
              if (idx >= widgets.length - 1) return;
              [widgets[idx], widgets[idx + 1]] = [widgets[idx + 1], widgets[idx]];
              markDirty();
              renderKioskLayoutEditor();
            },
          }),
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Fjern felt',
            disabled: widgets.length <= 1,
            dataset: { inspectorRemove: w.id },
            onClick: () => {
              if (widgets.length <= 1) return;
              widgets.splice(idx, 1);
              kioskState.selectedWidgetId = widgets[Math.min(idx, widgets.length - 1)]?.id || '';
              markDirty();
              renderKioskLayoutEditor();
            },
          }),
        ),
      );
    }

    function renderCompactTilesList() {
      const tilesEditor = byId('kiosk-tiles-editor');
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      if (!tilesEditor || !page) return;
      const widgets = Array.isArray(page.widgets) ? page.widgets : [];
      tilesEditor.replaceChildren(...widgets.map((w, idx) => {
        const meta = kioskWidgetMeta(w.type);
        const selected = w.id === kioskState.selectedWidgetId;
        const subtitle = w.type === 'sonos_zone'
          ? (w.config?.entityId ? w.config.entityId : 'Automatisk aktiv højttaler')
          : w.type === 'ha_action'
            ? (w.config?.entityId || 'Vælg enhed')
            : meta.label;
        return el('div', {
          className: `kiosk-tile-row${selected ? ' is-selected' : ''}`,
          dataset: { tileListId: w.id },
        },
          el('button', {
            type: 'button',
            className: 'kiosk-tile-select-btn',
            'aria-pressed': String(selected),
            dataset: { selectTile: w.id },
            onClick: () => {
              kioskState.selectedWidgetId = w.id;
              renderKioskLayoutEditor();
            },
          },
            el('strong', { text: `${idx + 1}. ${w.title || meta.defaultTitle}` }),
            el('span', { className: 'muted small-text', text: idx >= LEGACY_MAX_TILES ? `${subtitle} · Kun ny dynamisk firmware` : subtitle }),
          ),
          el('div', { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: '▲',
              'aria-label': `Flyt ${w.title || meta.defaultTitle} op`,
              disabled: idx === 0,
              onClick: () => {
                if (idx <= 0) return;
                [widgets[idx - 1], widgets[idx]] = [widgets[idx], widgets[idx - 1]];
                markDirty();
                renderKioskLayoutEditor();
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: '▼',
              'aria-label': `Flyt ${w.title || meta.defaultTitle} ned`,
              disabled: idx >= widgets.length - 1,
              onClick: () => {
                if (idx >= widgets.length - 1) return;
                [widgets[idx], widgets[idx + 1]] = [widgets[idx + 1], widgets[idx]];
                markDirty();
                renderKioskLayoutEditor();
              },
            }),
          ),
        );
      }));
    }

    function renderComponentLibrary() {
      const palette = byId('kiosk-widget-palette');
      const activePage = kioskState.layout?.pages?.[kioskState.activePageIdx];
      if (!palette || !activePage) return;
      const catalog = Array.isArray(kioskState.meta?.widgetCatalog) ? kioskState.meta.widgetCatalog : [];
      const supportedTypes = catalog.length ? new Set(catalog.map(c => c.type)) : null;
      const currentCount = (activePage.widgets || []).length;
      const full = currentCount >= 6;

      const groupNodes = [];
      for (const group of COMPONENT_GROUPS) {
        const visibleItems = supportedTypes
          ? group.items.filter(item => supportedTypes.has(item.type))
          : group.items;
        if (!visibleItems.length) continue;

        groupNodes.push(el('div', { className: 'kiosk-component-group', dataset: { componentGroup: group.id } },
          el('strong', { text: group.title }),
          el('div', { className: 'kiosk-component-cards' }, ...visibleItems.map(item => {
            const catMeta = catalog.find(c => c.type === item.type);
            return el('button', {
              type: 'button',
              className: 'kiosk-component-card',
              disabled: full,
              dataset: { addComponent: item.type },
              onClick: () => {
                if ((activePage.widgets || []).length >= 6) return;
                const defaultCfg = item.type === 'ha_action'
                  ? { domain: 'light', service: 'toggle', entityId: '' }
                  : item.type === 'sonos_zone'
                    ? { entityId: '' }
                    : {};
                const added = {
                  id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                  type: item.type,
                  title: catMeta?.defaultTitle || item.label.slice(0, 28),
                  config: defaultCfg,
                };
                activePage.widgets.push(added);
                kioskState.selectedWidgetId = added.id;
                markDirty();
                setSection('design');
                setMobilePane('edit');
                renderKioskLayoutEditor();
                if (activePage.widgets.length > LEGACY_MAX_TILES) {
                  toast(`Tilføjede ${item.label} (felt ${activePage.widgets.length}). Bemærk: legacy 2×2-firmware viser kun de første 4 felter.`);
                } else {
                  toast(`Tilføjede ${item.label} til "${activePage.title}" (kladde).`);
                }
              },
            },
              el('strong', { text: `+ ${item.label}` }),
              el('span', { className: 'muted small-text', text: item.desc }),
            );
          })),
        ));
      }
      palette.replaceChildren(...groupNodes);
    }

    async function selectTargetDevice(nextDeviceId) {
      if (nextDeviceId === kioskState.selectedDeviceId) return;
      if (!confirmDiscardIfDirty('skifte skærm')) return;
      kioskState.selectedDeviceId = nextDeviceId;
      const dev = nextDeviceId ? kioskState.devices.find(d => d.id === nextDeviceId) : null;
      kioskState.layout = structuredClone(dev?.layoutOverride || kioskState.meta?.layout);
      kioskState.savedLayout = structuredClone(kioskState.layout);
      kioskState.activePageIdx = 0;
      kioskState.selectedWidgetId = '';
      kioskState.dismissedFocusKey = '';
      kioskState.dirty = false;
      renderKioskLayoutEditor();
      await refreshKioskSnapshot({ silent: true, deviceId: nextDeviceId });
    }

    function renderKioskLayoutEditor() {
      const layout = kioskState.layout;
      if (!layout) return;
      ensureSelectedWidget();
      renderDraftBar();
      renderFirmwareBanner();
      renderRuntimeDiagnostics();

      const targetRow = byId('kiosk-target-row');
      if (targetRow) {
        targetRow.replaceChildren();
        const devices = kioskState.devices || [];
        targetRow.append(el('button', {
          type: 'button',
          className: `${!kioskState.selectedDeviceId ? 'primary' : 'secondary'} compact-btn`,
          'aria-pressed': String(!kioskState.selectedDeviceId),
          dataset: { kioskTarget: '' },
          text: 'Standardlayout (alle)',
          onClick: () => void selectTargetDevice(''),
        }));
        for (const dev of devices) {
          const active = kioskState.selectedDeviceId === dev.id;
          targetRow.append(el('button', {
            type: 'button',
            className: `${active ? 'primary' : 'secondary'} compact-btn`,
            'aria-pressed': String(active),
            dataset: { kioskTarget: dev.id },
            text: `${dev.name}${dev.hasLayoutOverride ? ' · Eget layout' : ' · Standard'}`,
            onClick: () => void selectTargetDevice(dev.id),
          }));
        }
      }

      const boardsRow = byId('kiosk-boards-row');
      if (boardsRow) {
        boardsRow.replaceChildren();
        const boards = kioskState.meta?.boards || [
          { id: 'guition-4848s040', label: 'Guition 4848S040 (480×480)' },
          { id: 'waveshare-4inch-s3', label: 'Waveshare 4" S3 (480×480)' },
          { id: 'sunton-4848s040', label: 'Sunton 4" RGB (480×480)' },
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
            },
          }));
        }
      }

      // Starter templates ALWAYS open as local draft — ZERO automatic POST (KUX-03)
      const presetsRow = byId('kiosk-presets-row');
      if (presetsRow) {
        presetsRow.replaceChildren(...STARTER_TEMPLATES.map(tpl => el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          dataset: { starterTemplate: tpl.id },
          text: tpl.label,
          onClick: () => {
            if (!confirmDiscardIfDirty(`indlæse skabelonen "${tpl.label}"`)) return;
            kioskState.layout = structuredClone(tpl.build());
            kioskState.activePageIdx = 0;
            kioskState.selectedWidgetId = kioskState.layout.pages?.[0]?.widgets?.[0]?.id || '';
            markDirty();
            renderKioskLayoutEditor();
            toast(`Skabelon "${tpl.label}" åbnet som kladde — klik Gem layout for at gemme.`);
          },
        })));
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
              markDirty();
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
              markDirty();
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
              markDirty();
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
              kioskState.selectedWidgetId = p.widgets?.[0]?.id || '';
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
              const w = { id: `w-${Date.now().toString(36)}`, type: 'clock_weather', title: 'Ur & Vejr', config: {} };
              pages.push({ id: `page-${Date.now().toString(36)}`, title: `Side ${pages.length + 1}`, widgets: [w] });
              kioskState.activePageIdx = pages.length - 1;
              kioskState.selectedWidgetId = w.id;
              markDirty();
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
              kioskState.selectedWidgetId = pages[kioskState.activePageIdx]?.widgets?.[0]?.id || '';
              markDirty();
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const pageTitleInput = byId('kiosk-page-title-input');
      if (pageTitleInput && activePage && document.activeElement !== pageTitleInput) {
        pageTitleInput.value = activePage.title || '';
      }

      renderArrangementButtons(activePage);

      renderTileInspector();
      renderCompactTilesList();
      renderComponentLibrary();
      renderKioskSonosZones();
      renderOwnerHomeControls();
      renderKioskPreview();
    }

    const DEVICE_SCOPE_OPTIONS = Object.freeze([
      { id: 'act:smarthome', label: 'Smart Home (lys & Sonos-styring)' },
      { id: 'act:tasks', label: 'Opgaver & fangst' },
      { id: 'act:playbooks', label: 'Playbooks' },
      { id: 'act:approvals', label: 'Godkendelser (HITL)' },
      { id: 'read:media', label: 'Vis musikmetadata (read:media)' },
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
        const layoutBadgeText = dev.hasLayoutOverride ? 'Individuelt layout' : 'Arver standardlayout';
        const fw = dev.firmwareCapabilities;
        const fwAge = Date.now() - Date.parse(fw?.observedAt || '');
        const fwText = firmwareLabel(fw?.state === 'reported' && !(fwAge >= 0 && fwAge < 600_000) ? { ...fw, state: 'stale' } : fw);

        const rowChildren = [
          el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('div', { className: 'row-actions' },
                el('strong', { text: `${dev.name} (${dev.tokenHint || 'krypteret'})` }),
                pill(hasMediaScope ? 'green' : 'neutral', hasMediaScope ? 'Musik: aktiv (read:media)' : 'Musik: skjult'),
                pill('neutral', layoutBadgeText),
                pill('neutral', fwText),
              ),
              el('span', { className: 'muted small-text', text: `Tilladelser: ${scopesText}${seenText}` }),
            ),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Redigér layout',
                onClick: async () => {
                  await selectTargetDevice(dev.id);
                  setSection('design');
                },
              }),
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
                onClick: () => {
                  setSection('advanced');
                  void showKioskEspHomeYaml(dev.id);
                },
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
                if (kioskState.selectedDeviceId === dev.id) {
                  await refreshKioskSnapshot({ silent: true, deviceId: dev.id });
                }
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

    async function downloadLvgl2Bundle(profile, btn) {
      const sessionToken = getToken();
      const deviceId = kioskState.selectedDeviceId;
      const loadId = kioskState.deviceLoadId;
      if (!sessionToken || !['480x320', '480x480'].includes(profile)) return;
      if (btn) btn.disabled = true;
      try {
        const params = new URLSearchParams({ format: 'lvgl2', profile });
        if (deviceId) params.set('deviceId', deviceId);
        const blob = await api('/api/config/center/kiosk/esphome?' + params.toString(), { responseType: 'blob' });
        if (sessionToken !== getToken() || deviceId !== kioskState.selectedDeviceId || loadId !== kioskState.deviceLoadId) return;
        if (blob?.type !== 'application/zip' || !blob.size || blob.size > 600 * 1024) throw new Error('Ugyldig firmwarekildepakke.');
        const url = URL.createObjectURL(blob);
        try {
          const anchor = el('a', { href: url, download: 'astinus-lvgl2-' + profile + '.zip' });
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        }
      } catch (error) {
        if (sessionToken === getToken() && deviceId === kioskState.selectedDeviceId && loadId === kioskState.deviceLoadId) toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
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
        kioskState.savedLayout = structuredClone(kioskState.layout);
      }
      setSection(kioskState.activeSection);
      setMobilePane(kioskState.mobilePane);
      renderKioskLayoutEditor();
      renderKioskDevices(kioskState.devices);
    }

    // Wire 4-area section tabs & mobile pane switcher
    byId('kiosk-section-tabs')?.addEventListener('click', event => {
      const btn = event.target?.closest?.('[data-kiosk-section]');
      if (!btn) return;
      setSection(btn.dataset.kioskSection);
    });
    byId('kiosk-mobile-pane-switch')?.addEventListener('click', event => {
      const btn = event.target?.closest?.('[data-kiosk-mobile-pane]');
      if (!btn) return;
      setMobilePane(btn.dataset.kioskMobilePane);
    });
    byId('kiosk-open-components-btn')?.addEventListener('click', () => setSection('components'));
    byId('kiosk-components-back-btn')?.addEventListener('click', () => setSection('design'));

    function renderArrangementButtons(page) {
      const group = byId('kiosk-page-arrangement');
      if (!group || !page) return;
      for (const btn of group.querySelectorAll('[data-kiosk-arrangement]')) {
        const selected = btn.dataset.kioskArrangement === (page.arrangement || 'auto');
        btn.className = selected ? 'primary compact-btn' : 'secondary compact-btn';
        btn.setAttribute('aria-pressed', String(selected));
      }
    }

    byId('kiosk-page-arrangement')?.addEventListener('click', event => {
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      const value = event.target?.closest?.('[data-kiosk-arrangement]')?.dataset.kioskArrangement;
      if (!page || !['auto', 'equal', 'focus'].includes(value)) return;
      if (value === 'auto') delete page.arrangement;
      else page.arrangement = value;
      markDirty();
      renderArrangementButtons(page);
      renderKioskPreview();
    });

    byId('kiosk-page-title-input')?.addEventListener('input', event => {
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      if (!page) return;
      page.title = event.target.value;
      markDirty();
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
        markDirty();
      });
    }

    byId('kiosk-night-enabled')?.addEventListener('change', event => {
      if (kioskState.layout?.nightMode) {
        kioskState.layout.nightMode.enabled = Boolean(event.target.checked);
        markDirty();
      }
    });

    byId('kiosk-media-focus')?.addEventListener('change', event => {
      if (kioskState.layout) {
        kioskState.layout.mediaFocus = Boolean(event.target.checked);
        markDirty();
        renderKioskPreview();
      }
    });

    byId('kiosk-layout-cancel-btn')?.addEventListener('click', () => {
      if (!kioskState.savedLayout) return;
      kioskState.layout = structuredClone(kioskState.savedLayout);
      kioskState.activePageIdx = 0;
      kioskState.selectedWidgetId = '';
      kioskState.dirty = false;
      renderKioskLayoutEditor();
      toast('Ugemte ændringer annulleret.');
    });

    byId('kiosk-layout-save-btn')?.addEventListener('click', async () => {
      const btn = byId('kiosk-layout-save-btn');
      if (!kioskState.layout) return;
      const targetDeviceId = kioskState.selectedDeviceId;
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/kiosk/layout', {
          method: 'POST',
          body: JSON.stringify({
            layout: kioskState.layout,
            ...(targetDeviceId ? { deviceId: targetDeviceId } : {}),
          }),
        });
        kioskState.dirty = false;
        kioskState.savedLayout = structuredClone(kioskState.layout);
        renderKioskController(res.kiosk, res.preview);
        toast('Skærmlayout gemt krypteret.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('kiosk-esphome-btn')?.addEventListener('click', () => showKioskEspHomeYaml());
    for (const [id, profile] of [['kiosk-lvgl2-320-btn', '480x320'], ['kiosk-lvgl2-480-btn', '480x480']]) {
      byId(id)?.addEventListener('click', () => void downloadLvgl2Bundle(profile, byId(id)));
    }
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
      const smarthomeCheck = byId('kiosk-scope-smarthome');
      const tasksCheck = byId('kiosk-scope-tasks');
      const playbooksCheck = byId('kiosk-scope-playbooks');
      const approvalsCheck = byId('kiosk-scope-approvals');
      const btn = byId('kiosk-device-submit');
      const name = nameInput?.value?.trim() || '';
      if (!name) return;
      const scopes = ['read:snapshot'];
      if (smarthomeCheck?.checked) scopes.push('act:smarthome');
      if (tasksCheck?.checked) scopes.push('act:tasks');
      if (playbooksCheck?.checked) scopes.push('act:playbooks');
      if (approvalsCheck?.checked) scopes.push('act:approvals');
      if (mediaCheck?.checked) scopes.push('read:media');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/kiosk/devices', {
          method: 'POST',
          body: JSON.stringify({ name, scopes }),
        });
        if (nameInput) nameInput.value = '';
        for (const box of [mediaCheck, smarthomeCheck, tasksCheck, playbooksCheck, approvalsCheck]) {
          if (box) box.checked = false;
        }
        showKioskTokenNotice(res.device?.name || name, res.token);
        kioskState.devices = res.kiosk?.devices || [];
        renderKioskDevices(kioskState.devices);
        renderKioskLayoutEditor();
        toast(`4" skærm oprettet: ${res.device?.name || name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    function clearKioskState() {
      kioskState.sonosRefreshId++;
      kioskState.deviceLoadId++;
      kioskState.pendingMediaIds.clear();
      kioskState.pendingHomeIds.clear();
      kioskState.editingDeviceScopesId = '';
      kioskState.showManualTargetIds.clear();
      kioskState.selectedDeviceId = '';
      kioskState.selectedWidgetId = '';
      kioskState.activeSection = 'design';
      kioskState.mobilePane = 'preview';
      kioskState.previewMode = 'auto';
      kioskState.previewScenario = 'live';
      kioskState.dismissedFocusKey = '';
      kioskState.dirty = false;
      kioskState.savedLayout = null;
      kioskState.devices = [];
      kioskState.preview = null;
      const refreshBtn = byId('kiosk-sonos-refresh-btn');
      if (refreshBtn) refreshBtn.disabled = false;
      byId('kiosk-preview-frame')?.replaceChildren();
      byId('kiosk-tile-inspector')?.replaceChildren();
      byId('kiosk-owner-home-list')?.replaceChildren();
      const a11y = byId('kiosk-preview-a11y-status');
      if (a11y) a11y.textContent = '';
      byId('kiosk-sonos-zones-list')?.replaceChildren();
      byId('kiosk-devices-list')?.replaceChildren();
      byId('kiosk-token-notice')?.replaceChildren();
      const statusEl = byId('kiosk-sonos-status');
      if (statusEl) statusEl.textContent = '';
      const pillEl = byId('kiosk-sonos-pill');
      if (pillEl) { pillEl.className = 'pill pill-neutral'; pillEl.textContent = 'Ikke forbundet'; }
      const homePill = byId('kiosk-owner-home-pill');
      if (homePill) { homePill.className = 'pill pill-neutral'; homePill.textContent = 'Ikke forbundet'; }
      const devPill = byId('kiosk-devices-pill');
      if (devPill) { devPill.className = 'pill pill-neutral'; devPill.textContent = '0 skærme'; }
    }

    byId('kiosk-sonos-refresh-btn')?.addEventListener('click', () => {
      void refreshKioskSnapshot();
    });

    return Object.freeze({ renderKioskController, refreshKioskSnapshot, clearKioskState });
  }
  globalThis.JarvisAgentsKiosk = Object.freeze({ create });
})();
