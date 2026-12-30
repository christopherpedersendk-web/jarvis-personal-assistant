// View 3: Home & Network Traffic-Light Dashboard (Hjem & Netværk)
// Exports window.JarvisHome (pure connection helpers) and window.JarvisHomeView.
// Never auto-calls 409 CAPABILITY_DEFERRED Hue/Sonos HTTP control endpoints.
(() => {
  const ROOM_PATTERNS = Object.freeze([
    { room: 'Stue', re: /\b(stue|stuen|living|sofa|tv)\b/i },
    { room: 'Køkken', re: /\b(k[øo]kken|kokken|kitchen|spisebord)\b/i },
    { room: 'Alrum', re: /\b(alrum|spisestue|dining)\b/i },
    { room: 'Entré', re: /\b(entr[eé]|gang|hall|hallway|bryggers)\b/i },
    { room: 'Soveværelse', re: /\b(sovev[æa]relse|sovevaerelse|bedroom|seng)\b/i },
    { room: 'Børneværelse', re: /\b(b[øo]rnev[æa]relse|boernevaerelse|kids|v[æa]relse)\b/i },
    { room: 'Badeværelse', re: /\b(bad|badev[æa]relse|bathroom)\b/i },
    { room: 'Kontor', re: /\b(kontor|office|arbejdsv[æa]relse)\b/i },
    { room: 'Have & Terrasse', re: /\b(have|terrasse|altan|ude|garden|patio)\b/i },
  ]);

  function inferHueRoom(ent) {
    const explicit = String(ent?.areaName || ent?.room || '').trim();
    if (explicit) return explicit;
    const text = `${ent?.friendlyName || ''} ${String(ent?.entityId || '').replace(/[._-]+/g, ' ')}`;
    for (const entry of ROOM_PATTERNS) {
      if (entry.re.test(text)) return entry.room;
    }
    return 'Øvrige rum';
  }

  function groupHueRooms(entities, {
    configured = false,
    writeConfigured = false,
    allowHomeWrites = true,
    allowedEntityIds = [],
    unavailableConfig = false,
  } = {}) {
    const list = Array.isArray(entities) ? entities : [];
    const allowSet = new Set(
      (Array.isArray(allowedEntityIds) ? allowedEntityIds : [])
        .map(id => String(id || '').trim().toLowerCase())
        .filter(Boolean),
    );
    const hasAllowlist = allowSet.size > 0;
    const roomsMap = new Map();

    for (const raw of list) {
      if (!raw || typeof raw.entityId !== 'string') continue;
      const entityId = raw.entityId.trim().toLowerCase();
      const domain = String(raw.domain || entityId.split('.')[0] || '').toLowerCase();
      if (domain !== 'light' && domain !== 'scene' && domain !== 'switch') continue;
      const state = String(raw.state || 'unknown').toLowerCase();
      const isScene = domain === 'scene';
      const isUnavailable = state === 'unavailable' || (!isScene && state === 'unknown');
      const isOn = !isScene && state === 'on';
      const inAllowlist = !hasAllowlist || allowSet.has(entityId);

      let disabledReason = '';
      if (!configured) disabledReason = 'Home Assistant ikke forbundet';
      else if (unavailableConfig) disabledReason = 'Opsætning utilgængelig';
      else if (!writeConfigured) disabledReason = 'Kun læsning (LAN-agent)';
      else if (allowHomeWrites === false) disabledReason = 'Skriveadgang slået fra';
      else if (!inAllowlist) disabledReason = 'Ikke på allowlist';
      else if (isUnavailable) disabledReason = 'Utilgængelig';

      const canControl = disabledReason === '';
      const service = isScene ? 'turn_on' : (isOn ? 'turn_off' : 'turn_on');
      const actionLabel = isScene ? 'Aktivér' : (isOn ? 'Sluk' : 'Tænd');
      const stateLabel = isScene
        ? (isUnavailable ? 'Utilgængelig' : 'Scene')
        : isUnavailable
          ? 'Utilgængelig'
          : isOn
            ? 'Tændt'
            : 'Slukket';

      const roomName = inferHueRoom(raw);
      if (!roomsMap.has(roomName)) {
        roomsMap.set(roomName, { room: roomName, lights: [], scenes: [], activeCount: 0, controllableCount: 0 });
      }
      const bucket = roomsMap.get(roomName);
      const item = {
        entityId,
        domain,
        name: String(raw.friendlyName || entityId).trim(),
        state,
        stateLabel,
        isOn,
        isScene,
        service,
        actionLabel,
        canControl,
        disabledReason,
      };
      if (isScene) bucket.scenes.push(item);
      else bucket.lights.push(item);
      if (isOn) bucket.activeCount += 1;
      if (canControl) bucket.controllableCount += 1;
    }

    return [...roomsMap.values()].sort((a, b) => {
      if (a.room === 'Øvrige rum') return 1;
      if (b.room === 'Øvrige rum') return -1;
      return a.room.localeCompare(b.room, 'da');
    });
  }

  globalThis.JarvisHome = Object.freeze({
    connection(status = {}) {
      const labels = {
        not_configured: 'Ikke sat op',
        not_verified: 'Opsat · forbindelse endnu ikke kontrolleret',
        connected: 'Forbundet',
        stale: 'Forbindelsesstatus er forældet',
        expired_login: 'Login eller tilladelse kræver kontrol',
        unavailable: 'Midlertidigt utilgængelig',
      };
      return {
        label: labels[status.connectionState] || 'Forbindelse ukendt',
        checkedAt: status.lastCheckedAt || null,
        successfulAt: status.lastSuccessfulAt || null,
        error: status.lastError || '',
      };
    },
    confirmed(result) {
      return (result?.ok === true && (!result.outcome || result.outcome === 'completed') && (!result.status || result.status === 'completed'))
        || (result?.alreadyRecorded === true && result?.status === 'completed');
    },
    groupHueRooms,
  });

  if (typeof document === 'undefined') return;

  const STATUS_LABELS = {
    green: 'Grøn · OK',
    yellow: 'Gul · Advarsel',
    red: 'Rød · Kritisk',
    unknown: 'Ikke opsat',
  };

  function mount({ onAskChat }) {
    const { api, toast, el, pill, formatTime, getToken } = globalThis.JarvisApi;
    const byId = id => document.getElementById(id);

    function indicatorCard(item) {
      const level = ['green', 'yellow', 'red'].includes(item.status) ? item.status : 'neutral';
      return el('article', { className: 'card stack-sm' },
        el('div', { className: 'card-head' },
          el('strong', { text: item.label || item.id }),
          pill(level, STATUS_LABELS[item.status] || 'Ikke opsat'),
        ),
        item.value ? el('span', { className: 'metric-strong', text: String(item.value) }) : null,
        item.detail ? el('p', { className: 'muted small-text', text: String(item.detail) }) : null,
      );
    }

    function renderQuickControls(smartHome, haConnected = false) {
      const host = byId('home-quick-controls');
      if (!host) return;
      host.replaceChildren();

      host.append(
        el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: 'Home Assistant (Philips Hue · Sonos · Smart Home)' }),
            el('span', {
              className: 'muted small-text',
              text: haConnected
                ? 'Forbundet via Home Assistant — læs status direkte eller foreslå lys/lyd-styring til ejergodkendelse (låse og alarmer er blokeret).'
                : 'Home Assistant svarer ikke eller er ikke sat op. Direkte Hue/Sonos-styring er udskudt indtil Home Assistant eller LAN-agent er aktiv.',
            }),
          ),
          pill(haConnected ? 'green' : 'neutral', haConnected ? 'Home Assistant aktiv' : 'Ikke tilsluttet'),
        ),
      );

      const prompts = haConnected
        ? [
            { label: 'Foreslå: Tænd lyset i stuen', prompt: 'Tænd lyset i stuen' },
            { label: 'Foreslå: Sæt Sonos på pause', prompt: 'Sæt Sonos på pause' },
            { label: 'Tjek sensorer & batterier', prompt: 'Giv mig status på luftkvalitet, temperatur og batterier i hjemmet' },
            { label: 'Tjek Pi-hole & netværk', prompt: 'Tjek Pi-hole DNS og sikkerhedsadvarsler på netværket' },
          ]
        : [
            { label: 'Tjek kapabiliteter & status', prompt: 'Hvad kan du hjælpe med lige nu, og hvilke integrationer er aktive?' },
            { label: 'Tjek sensorer & batterier', prompt: 'Giv mig status på luftkvalitet, temperatur og batterier i hjemmet' },
            { label: 'Tjek Pi-hole & netværk', prompt: 'Tjek Pi-hole DNS og sikkerhedsadvarsler på netværket' },
          ];

      const btnRow = el('div', { className: 'row-actions' });
      for (const item of prompts) {
        btnRow.append(el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          text: item.label,
          onClick: () => onAskChat(item.prompt),
        }));
      }
      host.append(btnRow);
    }

    function renderEvents(events) {
      const host = byId('home-events-list');
      if (!host) return;
      host.replaceChildren();
      const recent = (events || []).slice(0, 5);
      if (!recent.length) {
        host.append(el('p', { className: 'muted small-text', text: 'Ingen registrerede hændelser endnu.' }));
        return;
      }
      for (const ev of recent) {
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: ev.label || 'Hændelse' }),
            ev.detail ? el('span', { className: 'muted small-text', text: ev.detail }) : null,
          ),
          el('span', {
            className: 'muted small-text',
            text: `${ev.source === 'test' ? 'Test · ' : ''}${formatTime(ev.at)}`,
          }),
        ));
      }
    }

    async function refresh() {
      if (!getToken()) return;
      const [healthRes, homeRes] = await Promise.allSettled([
        api('/api/home-network-health'),
        api('/api/smart-home'),
      ]);

      const report = healthRes.status === 'fulfilled' ? healthRes.value : null;
      const smartHome = homeRes.status === 'fulfilled' ? homeRes.value : null;

      // Overall traffic-light banner
      const banner = byId('home-overall-banner');
      if (banner) {
        const overall = report?.overall || 'unknown';
        const dotClass = ['green', 'yellow', 'red'].includes(overall) ? `dot-${overall}` : 'dot-neutral';
        banner.replaceChildren(
          el('div', { className: 'banner-lamp-row' },
            el('span', { className: `lamp-lg ${dotClass}`, 'aria-hidden': 'true' }),
            el('div', { className: 'stack-sm' },
              el('strong', { text: `Samlet status: ${STATUS_LABELS[overall] || 'Ikke opsat'}` }),
              el('span', {
                className: 'muted small-text',
                text: report
                  ? `Grøn: ${report.counts?.green || 0} · Gul: ${report.counts?.yellow || 0} · Rød: ${report.counts?.red || 0}${report.observedAt ? ` · Opdateret ${formatTime(report.observedAt)}` : ''}`
                  : 'Kunne ikke hente trafiklys-status.',
              }),
            ),
          ),
          pill(overall === 'unknown' ? 'neutral' : overall, !report ? 'Status ukendt' : !report.configured ? 'LAN-agent ikke opsat' : report.lanResponded ? 'LAN-agent forbundet' : 'LAN-agent svarer ikke'),
        );
      }

      // Hjem & Sensorer grid
      const sensorsGrid = byId('home-sensors-grid');
      if (sensorsGrid) {
        sensorsGrid.replaceChildren();
        const homeIndicators = report?.home?.indicators || [];
        if (homeIndicators.length) {
          for (const ind of homeIndicators) sensorsGrid.append(indicatorCard(ind));
        } else {
          const fallback = [
            { id: 'home-assistant', label: 'Home Assistant (Hue · Sonos)', status: 'unknown', detail: 'Konfigurér Home Assistant URL og token nedenfor for lys, lyd og scener.' },
            { id: 'sensors', label: 'Sensorer, Klima & Batteri', status: 'unknown', detail: 'Tilslut Home Assistant / lokal LAN-agent for live sensordata.' },
          ];
          for (const ind of fallback) sensorsGrid.append(indicatorCard(ind));
        }
      }

      // Netværk & Sikkerhed grid
      const netGrid = byId('network-security-grid');
      if (netGrid) {
        netGrid.replaceChildren();
        const netIndicators = report?.network?.indicators || [];
        if (netIndicators.length) {
          for (const ind of netIndicators) netGrid.append(indicatorCard(ind));
        } else {
          const fallback = [
            { id: 'pihole', label: 'Pi-hole DNS', status: 'unknown', detail: 'Ikke forbundet' },
            { id: 'security', label: 'ARP · Fail2Ban · SSH', status: 'unknown', detail: 'Ikke forbundet' },
            { id: 'pi-host', label: 'Lokal LAN-agent', status: 'unknown', detail: 'Kør bootstrap-local-server.sh eller sæt JARVIS_LAN_AGENT_URL' },
          ];
          for (const ind of fallback) netGrid.append(indicatorCard(ind));
        }
      }

      const haConnected = Boolean(report?.homeResponded);
      renderQuickControls(smartHome, haConnected);
      renderEvents(smartHome?.events || []);
      await Promise.all([refreshHomeSonos({ silent: true }), refreshLanBridge(), refreshDocuments(), refreshHouseholdAutomation()]);
    }

    const homeSonosState = {
      snapshot: null,
      refreshId: 0,
      pendingIds: new Set(),
    };

    function getSonosHelpers() {
      const kp = globalThis.JarvisKioskPreview;
      if (kp?.normalizeSonosMedia && kp?.clampVolumeLevel) {
        return { normalizeSonosMedia: kp.normalizeSonosMedia, clampVolumeLevel: kp.clampVolumeLevel, maxVol: kp.MAX_VOLUME_PCT || 85 };
      }
      const maxVol = 85;
      const clampVolumeLevel = raw => {
        const pct = Number.isFinite(Number(raw)) ? Math.max(0, Math.min(maxVol, Math.round(Number(raw)))) : 0;
        return { pct, volumeLevel: Number((pct / 100).toFixed(2)) };
      };
      const normalizeSonosMedia = (rawMedia, { stopped = false } = {}) => {
        if (!rawMedia || rawMedia.configured === false) {
          return { status: 'not_configured', configured: false, available: false, stale: false, canControl: false, observedText: '', zones: [] };
        }
        if (rawMedia.available === false) {
          return { status: 'unavailable', configured: true, available: false, stale: false, canControl: false, observedText: '', zones: [] };
        }
        const stale = rawMedia.stale === true;
        const globalCan = !stopped && !stale && rawMedia.canControl !== false;
        const zones = (Array.isArray(rawMedia.zones) ? rawMedia.zones : []).map(z => {
          const state = String(z.state || 'unknown').toLowerCase();
          const isPlaying = z.isPlaying === true || state === 'playing' || state === 'buffering';
          const desiredService = z.desiredService || (isPlaying ? 'media_pause' : (state === 'paused' ? 'media_play' : null));
          const zoneCan = globalCan && (typeof z.canControl === 'boolean' ? z.canControl : true);
          const volumePct = z.volumePct !== null && z.volumePct !== undefined && Number.isFinite(Number(z.volumePct))
            ? Math.max(0, Math.min(100, Math.round(Number(z.volumePct))))
            : null;
          const controlStatus = state === 'unavailable' ? 'unavailable' : stopped ? 'stopped' : stale ? 'stale' : !zoneCan ? 'read_only' : !desiredService ? 'empty_queue' : 'controllable';
          return {
            entityId: String(z.entityId || '').toLowerCase(),
            name: String(z.name || z.entityId || 'Sonos'),
            state,
            stateLabel: String(z.stateLabel || state),
            isPlaying,
            mediaTitle: String(z.mediaTitle || ''),
            mediaArtist: String(z.mediaArtist || ''),
            nowPlaying: String(z.nowPlaying || ''),
            groupCount: Number(z.groupCount) > 1 ? Number(z.groupCount) : 0,
            volumePct,
            canControl: zoneCan,
            desiredService,
            actionLabel: desiredService === 'media_pause' ? 'Pause' : desiredService === 'media_play' ? 'Afspil' : '',
            canToggle: Boolean(zoneCan && desiredService),
            canSetVolume: Boolean(zoneCan && volumePct !== null && ['playing', 'paused', 'buffering'].includes(state)),
            controlStatus,
            controlLabel: controlStatus === 'controllable' ? 'Kan styres' : controlStatus === 'read_only' ? 'Kun visning' : controlStatus === 'stale' ? 'Forældet' : controlStatus === 'stopped' ? 'Stoppet' : controlStatus === 'unavailable' ? 'Utilgængelig' : 'Ingen aktiv kø',
          };
        });
        return {
          status: stopped ? 'stopped' : stale ? 'stale' : zones.length ? 'ready' : 'empty',
          configured: true,
          available: true,
          stale,
          canControl: globalCan && (!zones.length || zones.some(z => z.canControl)),
          observedText: '',
          zones,
        };
      };
      return { normalizeSonosMedia, clampVolumeLevel, maxVol };
    }

    function renderHomeSonos() {
      const pillEl = byId('home-sonos-pill');
      const statusEl = byId('home-sonos-status');
      const listEl = byId('home-sonos-list');
      if (!listEl) return;

      const { normalizeSonosMedia, clampVolumeLevel, maxVol } = getSonosHelpers();
      const stopped = homeSonosState.snapshot?.status?.stopped === true;
      const media = normalizeSonosMedia(homeSonosState.snapshot?.media, { stopped });
      const playingCount = media.zones.filter(z => z.isPlaying).length;

      if (pillEl) {
        let level = 'neutral';
        let label = 'Ikke forbundet';
        if (media.status === 'unavailable') { level = 'red'; label = 'Utilgængelig'; }
        else if (media.status === 'stopped') { level = 'red'; label = 'Stoppet'; }
        else if (media.status === 'stale') { level = 'yellow'; label = 'Forældet'; }
        else if (media.status === 'empty') { level = 'neutral'; label = '0 højttalere'; }
        else if (media.status === 'ready') {
          level = playingCount > 0 ? 'green' : 'neutral';
          label = playingCount > 0 ? `${playingCount} spiller · ${media.zones.length} zoner` : `${media.zones.length} zoner`;
        }
        pillEl.className = `pill pill-${level}`;
        pillEl.textContent = label;
      }

      if (statusEl) {
        const timeSuffix = media.observedText ? ` (kl. ${media.observedText})` : '';
        if (media.status === 'not_configured') {
          statusEl.textContent = 'Home Assistant er ikke forbundet endnu. Opsæt Home Assistant nedenfor under Lokal LAN-agent for at styre Sonos.';
        } else if (media.status === 'unavailable') {
          statusEl.textContent = 'Sonos-status kunne ikke hentes fra Home Assistant lige nu.';
        } else if (media.status === 'stopped') {
          statusEl.textContent = `ASTINUS er stoppet — Sonos-styring er sat på pause${timeSuffix}.`;
        } else if (media.status === 'stale') {
          statusEl.textContent = `Sonos-data er forældede${timeSuffix}. Klik Opdatér zoner før styring.`;
        } else if (media.status === 'empty') {
          statusEl.textContent = `Ingen Sonos / media_player-højttalere fundet${timeSuffix}.`;
        } else {
          statusEl.textContent = media.canControl
            ? `Live Sonos-overblik${timeSuffix} — styr afspilning og lydstyrke (maks ${maxVol}%) pr. rum.`
            : `Live Sonos-overblik${timeSuffix} — kun visning (tjek Smart Home-tilladelse og allowlist).`;
        }
      }

      if (!media.zones.length) {
        listEl.replaceChildren();
        return;
      }

      listEl.replaceChildren(...media.zones.map(zone => {
        const pending = homeSonosState.pendingIds.has(zone.entityId);
        const cardClass = zone.state === 'unavailable' ? 'is-unavailable' : zone.isPlaying ? 'is-playing' : zone.state === 'paused' ? 'is-paused' : '';
        const stateLevel = zone.state === 'unavailable' ? 'red' : zone.isPlaying ? 'green' : (zone.state === 'paused' || zone.state === 'buffering') ? 'yellow' : 'neutral';
        const ctrlLevel = zone.controlStatus === 'controllable' ? 'green' : (zone.controlStatus === 'unavailable' || zone.controlStatus === 'stopped') ? 'red' : zone.controlStatus === 'stale' ? 'yellow' : 'neutral';
        const trackText = zone.mediaTitle || zone.nowPlaying || (zone.state === 'unavailable' ? 'Højttaler utilgængelig' : zone.desiredService ? 'Klar til afspilning' : 'Vælg musik på telefonen');
        const artistText = zone.mediaArtist || '';
        const btnLabel = pending ? 'Sender…' : (!zone.canControl && zone.desiredService) ? 'Kun visning' : (zone.actionLabel || 'Ingen kø');
        const btnDisabled = pending || !zone.canToggle;

        let volNode = null;
        if (zone.volumePct !== null) {
          const initial = Math.min(maxVol, zone.volumePct);
          const volVal = el('span', { className: 'muted small-text mono-data kiosk-sonos-vol-val', text: `${zone.volumePct}%` });
          const slider = el('input', {
            type: 'range',
            min: '0',
            max: String(maxVol),
            step: '5',
            value: String(initial),
            disabled: pending || !zone.canSetVolume,
            'aria-label': `Lydstyrke for ${zone.name} (maks ${maxVol}%)`,
            dataset: { homeSonosVolSlider: zone.entityId },
          });
          slider.addEventListener('input', () => {
            volVal.textContent = `${clampVolumeLevel(slider.value).pct}%`;
          });
          slider.addEventListener('change', () => {
            if (pending || !zone.canSetVolume) return;
            const next = clampVolumeLevel(slider.value);
            void triggerHomeSonosAction(zone.entityId, 'volume_set', zone.name, { volumeLevel: next.volumeLevel, pct: next.pct });
          });
          volNode = el('div', { className: 'kiosk-sonos-volume' },
            el('button', {
              type: 'button',
              className: 'ghost compact-btn kiosk-sonos-vol-btn',
              disabled: pending || !zone.canSetVolume || initial <= 0,
              'aria-label': `Sænk lydstyrke på ${zone.name}`,
              dataset: { homeSonosVolStep: 'down', homeSonosEntity: zone.entityId },
              text: '−',
              onClick: () => {
                if (pending || !zone.canSetVolume) return;
                const next = clampVolumeLevel(initial - 5);
                void triggerHomeSonosAction(zone.entityId, 'volume_set', zone.name, { volumeLevel: next.volumeLevel, pct: next.pct });
              },
            }),
            slider,
            volVal,
            el('button', {
              type: 'button',
              className: 'ghost compact-btn kiosk-sonos-vol-btn',
              disabled: pending || !zone.canSetVolume || initial >= maxVol,
              'aria-label': `Øg lydstyrke på ${zone.name}`,
              dataset: { homeSonosVolStep: 'up', homeSonosEntity: zone.entityId },
              text: '+',
              onClick: () => {
                if (pending || !zone.canSetVolume) return;
                const next = clampVolumeLevel(initial + 5);
                void triggerHomeSonosAction(zone.entityId, 'volume_set', zone.name, { volumeLevel: next.volumeLevel, pct: next.pct });
              },
            }),
          );
        }

        return el('article', {
          className: `kiosk-sonos-card ${cardClass}`.trim(),
          dataset: { homeSonosZone: zone.entityId, homeSonosControl: zone.controlStatus },
        },
        el('div', { className: 'card-head' },
          el('strong', { text: zone.name }),
          el('div', { className: 'row-actions' },
            zone.groupCount > 1 ? pill('neutral', `Gruppe: ${zone.groupCount}`) : null,
            pill(ctrlLevel, zone.controlLabel),
            pill(stateLevel, zone.stateLabel),
          ),
        ),
        el('div', { className: 'kiosk-sonos-now-playing', text: trackText }),
        artistText ? el('span', { className: 'muted small-text', text: artistText }) : null,
        el('span', { className: 'muted small-text mono-data', text: zone.entityId }),
        volNode,
        el('div', { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: `${zone.isPlaying ? 'secondary' : 'primary'} compact-btn kiosk-sonos-play-btn`,
            disabled: btnDisabled,
            'aria-busy': String(pending),
            dataset: { homeSonosToggle: zone.entityId, homeSonosService: zone.desiredService || '' },
            text: btnLabel,
            onClick: () => {
              if (!zone.desiredService || btnDisabled) return;
              void triggerHomeSonosAction(zone.entityId, zone.desiredService, zone.name);
            },
          }),
        ));
      }));
    }

    async function refreshHomeSonos({ silent = false } = {}) {
      const token = getToken();
      if (!token) return;
      const reqId = ++homeSonosState.refreshId;
      const btn = byId('home-sonos-refresh-btn');
      if (btn) btn.disabled = true;
      try {
        const snap = await api('/api/kiosk/snapshot');
        if (reqId !== homeSonosState.refreshId || token !== getToken()) return;
        homeSonosState.snapshot = snap;
        renderHomeSonos();
      } catch (error) {
        if (reqId !== homeSonosState.refreshId || token !== getToken()) return;
        homeSonosState.snapshot = { media: { configured: true, available: false } };
        renderHomeSonos();
        if (!silent) toast(error.message || 'Kunne ikke opdatere Sonos-zoner.');
      } finally {
        if (btn && reqId === homeSonosState.refreshId) btn.disabled = false;
      }
    }

    async function triggerHomeSonosAction(entityId, service, zoneName = '', options = {}) {
      const token = getToken();
      const valid = service === 'media_play' || service === 'media_pause' || service === 'volume_set';
      if (!token || !entityId || !valid || homeSonosState.pendingIds.has(entityId)) return;
      const payload = { type: 'ha_action', domain: 'media_player', service, entityId };
      if (service === 'volume_set') {
        const vol = Number(options.volumeLevel);
        if (!Number.isFinite(vol) || vol < 0 || vol > 0.85) return;
        payload.volumeLevel = Number(vol.toFixed(2));
      }
      homeSonosState.pendingIds.add(entityId);
      renderHomeSonos();
      try {
        const res = await api('/api/kiosk/action', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (token !== getToken()) return;
        const defaultMsg = res?.status === 'accepted'
          ? `Anmodning accepteret for ${zoneName || entityId} — opdaterer status…`
          : (service === 'volume_set'
            ? `Lydstyrke (${options.pct ?? Math.round((payload.volumeLevel || 0) * 100)}%) sendt til ${zoneName || entityId}.`
            : service === 'media_pause' ? `Pause sendt til ${zoneName || entityId}.` : `Afspilning sendt til ${zoneName || entityId}.`);
        toast(res?.message || defaultMsg);
        await refreshHomeSonos({ silent: true });
      } catch (error) {
        if (token !== getToken()) return;
        const code = error?.code || error?.data?.code || '';
        if (code === 'KIOSK_ACTION_UNKNOWN' || error?.status === 502) {
          toast('Handlingsresultat ukendt — opdatér status før nyt forsøg.');
        } else if (error?.status === 409) {
          toast(error.message || 'Sonos-status har ændret sig — henter seneste status.');
          await refreshHomeSonos({ silent: true });
        } else {
          toast(error.message || 'Kunne ikke styre Sonos-zonen.');
        }
      } finally {
        if (token === getToken()) {
          homeSonosState.pendingIds.delete(entityId);
          renderHomeSonos();
        }
      }
    }

    byId('home-sonos-refresh-btn')?.addEventListener('click', () => {
      void refreshHomeSonos();
    });

    function renderDocuments(documents) {
      const host = byId('doc-vault-list');
      if (!host) return;
      host.replaceChildren();
      const list = Array.isArray(documents) ? documents : [];
      if (!list.length) {
        host.append(el('p', { className: 'muted small-text', text: 'Ingen husstandsdokumenter gemt endnu.' }));
        return;
      }
      for (const doc of list) {
        const kb = Math.max(1, Math.round((Number(doc.sizeBytes) || 0) / 1024));
        const actions = el('div', { className: 'row-actions' },
          doc.hasFile
            ? el('a', {
                className: 'ghost compact-btn',
                href: `/api/documents/${encodeURIComponent(doc.id)}/file`,
                text: 'Hent',
              })
            : null,
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Slet',
            onClick: async () => {
              if (typeof window.confirm === 'function' && !window.confirm(`Slet husstandsdokumentet "${doc.title}" permanent? Dette kan ikke fortrydes.`)) return;
              try {
                const res = await api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
                renderDocuments(res.documents || []);
                toast('Dokument slettet.');
              } catch (error) {
                toast(error.message);
              }
            },
          }),
        );
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: doc.title }),
              pill('neutral', doc.category || 'andet'),
            ),
            el('span', {
              className: 'muted small-text',
              text: `${doc.filename} · ${kb} KB · ${doc.chunkCount} afsnit · ${formatTime(doc.uploadedAt)}`,
            }),
          ),
          actions,
        ));
      }
    }

    function renderDocumentSearchResults(result) {
      const host = byId('doc-search-results');
      if (!host) return;
      host.replaceChildren();
      if (!result) return;
      const matches = Array.isArray(result.matches) ? result.matches : [];
      if (!matches.length) {
        host.append(el('p', { className: 'muted small-text', text: `Ingen træffere i dokumentboksen for "${result.query}".` }));
        return;
      }
      for (const match of matches) {
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: match.title }),
              pill('neutral', `${match.category} · #${match.chunkIndex + 1}`),
            ),
            el('span', { className: 'small-text', text: match.snippet || match.text }),
          ),
        ));
      }
    }

    async function refreshDocuments() {
      if (!getToken()) return;
      try {
        const res = await api('/api/documents');
        renderDocuments(res.documents || []);
      } catch {
        // Keep view resilient if documents endpoint is unavailable
      }
    }

    byId('doc-upload-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const fileInput = byId('doc-upload-file');
      const titleInput = byId('doc-upload-title');
      const categoryInput = byId('doc-upload-category');
      const submitBtn = byId('doc-upload-submit');
      const file = fileInput?.files?.[0];
      if (!file) {
        toast('Vælg en PDF-, TXT- eller Markdown-fil først.');
        return;
      }
      if (submitBtn) submitBtn.disabled = true;
      try {
        const dataBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Kunne ikke læse filen.'));
          reader.readAsDataURL(file);
        });
        const res = await api('/api/documents/upload', {
          method: 'POST',
          body: JSON.stringify({
            title: titleInput?.value?.trim() || '',
            category: categoryInput?.value?.trim() || 'andet',
            filename: file.name,
            contentType: file.type || '',
            dataBase64,
          }),
        });
        if (titleInput) titleInput.value = '';
        if (categoryInput) categoryInput.value = '';
        if (fileInput) fileInput.value = '';
        renderDocuments(res.documents || []);
        toast(`Dokument gemt og indekseret (${res.document?.chunkCount || 0} afsnit).`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    byId('doc-search-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = byId('doc-search-input');
      const query = input?.value?.trim() || '';
      if (!query) {
        renderDocumentSearchResults(null);
        return;
      }
      try {
        const res = await api(`/api/documents/search?q=${encodeURIComponent(query)}&limit=6`);
        renderDocumentSearchResults(res);
      } catch (error) {
        toast(error.message);
      }
    });

    byId('doc-search-clear')?.addEventListener('click', () => {
      const input = byId('doc-search-input');
      if (input) input.value = '';
      renderDocumentSearchResults(null);
    });

    byId('home-refresh')?.addEventListener('click', () => {
      refresh().then(() => toast('Hjem & Netværk opdateret.')).catch(error => toast(error.message));
    });

    byId('home-test-event')?.addEventListener('click', async () => {
      const btn = byId('home-test-event');
      btn.disabled = true;
      try {
        await api('/api/smart-home/test-event', {
          method: 'POST',
          body: JSON.stringify({ kind: 'doorbell', label: 'Dørklokke (test)' }),
        });
        toast('Test-hændelse registreret.');
        await refresh();
      } catch (error) {
        toast(error.message);
      } finally {
        btn.disabled = false;
      }
    });

    function renderLanBridge(data) {
      const status = data?.status || { configured: false, writeConfigured: false };
      const cfg = data?.config || null;
      const pillEl = byId('home-lan-bridge-pill');
      const missing = new Set(status.unavailable || []);
      if (pillEl) {
        const labels = { unconfigured: 'Ikke opsat', offline: 'Ingen forbindelse', degraded: 'Delvis forbindelse',
          connected: status.writeConfigured ? 'Forbundet · Skub aktiv' : 'Forbundet · Kun læsning' };
        pillEl.textContent = labels[status.connection] || 'Status ukendt';
        const color = status.connection === 'connected' ? 'green' : status.connection === 'unconfigured' ? 'neutral' : 'yellow';
        pillEl.className = 'pill pill-' + color;
      }

      if (cfg) {
        const haUrlEl = byId('home-ha-url');
        const haEntEl = byId('home-ha-entities');
        const piUrlEl = byId('home-pihole-url');
        const haWritesEl = byId('home-ha-writes');
        const piWritesEl = byId('home-pihole-writes');
        if (haUrlEl && document.activeElement !== haUrlEl) haUrlEl.value = cfg.homeAssistantUrl || '';
        if (haEntEl && document.activeElement !== haEntEl) haEntEl.value = Array.isArray(cfg.allowedEntityIds) ? cfg.allowedEntityIds.join(', ') : '';
        if (piUrlEl && document.activeElement !== piUrlEl) piUrlEl.value = cfg.piholeApiUrl || '';
        if (haWritesEl) haWritesEl.checked = cfg.allowHomeWrites !== false;
        if (piWritesEl) piWritesEl.checked = cfg.allowPiholeWrites !== false;
      }

      const statusLine = byId('home-lan-config-status');
      if (statusLine) {
        const piSum = data?.pihole?.summary;
        const piTxt = missing.has('pihole') ? 'Pi-hole svarer ikke' : data?.pihole?.configured && piSum
          ? `Pi-hole: ${piSum.queries ?? 0} forespørgsler · ${piSum.blocked ?? 0} blokeret (${piSum.percentBlocked ?? 0}%)`
          : (cfg?.piholeConfigured ? 'Pi-hole URL gemt (afventer forbindelse)' : 'Pi-hole ikke opsat');
        const haEntCount = Array.isArray(data?.homeState?.entities) ? data.homeState.entities.length : 0;
        const haTxt = missing.has('home') ? 'Home Assistant svarer ikke' : data?.homeState?.configured
          ? `Home Assistant: forbundet (${haEntCount} enheder)`
          : (cfg?.hasHomeAssistantToken ? 'Home Assistant gemt' : 'Home Assistant mangler token');
        const checked = status.checkedAt ? ' · Kontrolleret ' + formatTime(status.checkedAt) : '';
        statusLine.textContent = [haTxt, piTxt, missing.has('config') ? 'Opsætning utilgængelig' : '',
          missing.has('pushed') ? 'Beskeder utilgængelige' : ''].filter(Boolean).join(' · ') + checked;
      }

      const haHost = byId('home-ha-entities-list');
      if (haHost) {
        haHost.replaceChildren();
        const entities = Array.isArray(data?.homeState?.entities) ? data.homeState.entities : [];
        const controllable = entities.filter(e => ['light', 'switch', 'scene', 'media_player'].includes(e.domain || String(e.entityId || '').split('.')[0]));
        for (const ent of controllable.slice(0, 12)) {
          const domain = ent.domain || String(ent.entityId || '').split('.')[0];
          const isOn = ent.state === 'on' || ent.state === 'playing';
          const actionBtn = domain === 'scene'
            ? { label: 'Aktivér', service: 'turn_on' }
            : domain === 'media_player'
              ? { label: isOn ? 'Pause' : 'Afspil', service: isOn ? 'media_pause' : 'media_play' }
              : { label: isOn ? 'Sluk' : 'Tænd', service: isOn ? 'turn_off' : 'turn_on' };
          haHost.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('div', { className: 'row-actions' },
                el('strong', { text: ent.friendlyName || ent.entityId }),
                pill(isOn ? 'green' : 'neutral', `${ent.state || '?'}${ent.unit ? ` ${ent.unit}` : ''}`),
              ),
              el('span', { className: 'muted small-text mono-data', text: ent.entityId }),
            ),
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              disabled: !status.writeConfigured || missing.has('config') || !data?.homeState?.configured || cfg?.allowHomeWrites === false || !ent.state || ['unknown','unavailable'].includes(ent.state),
              text: actionBtn.label,
              onClick: async event => {
                const button = event.currentTarget;
                if (button.disabled) return;
                button.disabled = true;
                try {
                  const result = await api('/api/home-network/action', {
                    method: 'POST',
                    body: JSON.stringify({ domain, service: actionBtn.service, entityId: ent.entityId }),
                  });
                  toast(result?.ok === false ? 'Home Assistant afviste handlingen.' :
                    (ent.friendlyName || ent.entityId) + ' · Anmodning sendt. Kontrollér enhedens status.');
                } catch (error) { toast(error.message); }
                finally { await refreshLanBridge(); }
              },
            }),
          ));
        }
      }

      // Room-based Philips Hue lights & scenes (via Home Assistant)
      const huePill = byId('home-hue-pill');
      const hueStatus = byId('home-hue-status');
      const hueList = byId('home-hue-rooms-list');
      if (hueList) {
        const haEntities = Array.isArray(data?.homeState?.entities) ? data.homeState.entities : [];
        const haConfigured = Boolean(data?.homeState?.configured) && !missing.has('home');
        const rooms = groupHueRooms(haEntities, {
          configured: haConfigured,
          writeConfigured: Boolean(status.writeConfigured),
          allowHomeWrites: cfg?.allowHomeWrites !== false,
          allowedEntityIds: Array.isArray(cfg?.allowedEntityIds) ? cfg.allowedEntityIds : [],
          unavailableConfig: missing.has('config'),
        });
        const totalLights = rooms.reduce((acc, r) => acc + r.lights.length, 0);
        const totalScenes = rooms.reduce((acc, r) => acc + r.scenes.length, 0);
        const totalOn = rooms.reduce((acc, r) => acc + r.activeCount, 0);
        const totalControllable = rooms.reduce((acc, r) => acc + r.controllableCount, 0);

        if (huePill) {
          let level = 'neutral';
          let text = 'Ikke forbundet';
          if (missing.has('home')) { level = 'red'; text = 'Utilgængelig'; }
          else if (!haConfigured) { level = 'neutral'; text = 'Ikke opsat'; }
          else if (!rooms.length) { level = 'neutral'; text = '0 lys/scener'; }
          else {
            level = totalOn > 0 ? 'green' : 'neutral';
            text = `${totalOn}/${totalLights} tændt · ${totalScenes} scener`;
          }
          huePill.className = `pill pill-${level}`;
          huePill.textContent = text;
        }
        if (hueStatus) {
          if (missing.has('home')) {
            hueStatus.textContent = 'Home Assistant svarer ikke lige nu — belysning og scener kan ikke hentes.';
          } else if (!haConfigured) {
            hueStatus.textContent = 'Tilslut Home Assistant nedenfor under Lokal LAN-agent for rum-opdelt styring af Philips Hue lys og scener.';
          } else if (!rooms.length) {
            hueStatus.textContent = 'Ingen lys (light.*), kontakter eller scener (scene.*) fundet i Home Assistant endnu.';
          } else if (totalControllable === 0) {
            hueStatus.textContent = `${rooms.length} rum fundet — kun visning (kontrollér Skriveadgang og Tilladte HA-enheder nedenfor).`;
          } else {
            hueStatus.textContent = `${rooms.length} rum via Home Assistant — eksplicit Tænd/Sluk og Scene-aktivering (ikke-tilladte kontroller er slået fra).`;
          }
        }

        if (!rooms.length) {
          hueList.replaceChildren();
        } else {
          const homeTargetMap = new Map(
            (Array.isArray(homeSonosState.snapshot?.home?.targets) ? homeSonosState.snapshot.home.targets : [])
              .filter(t => t && typeof t.entityId === 'string')
              .map(t => [t.entityId.toLowerCase(), t]),
          );
          const homeStale = homeSonosState.snapshot?.home?.stale === true || homeSonosState.snapshot?.status?.stopped === true;

          hueList.replaceChildren(...rooms.map(room => {
            const items = [...room.lights, ...room.scenes];
            return el('article', {
              className: 'home-hue-room-card',
              dataset: { hueRoom: room.room },
            },
            el('div', { className: 'card-head' },
              el('strong', { text: room.room }),
              pill(room.activeCount > 0 ? 'green' : 'neutral', `${room.activeCount}/${room.lights.length} tændt`),
            ),
            ...items.map(item => {
              const targetMeta = homeTargetMap.get(item.entityId) || null;
              const brightPct = Number.isInteger(targetMeta?.brightnessPct) ? targetMeta.brightnessPct : null;
              const dimDown = !homeStale && targetMeta?.controls?.brightnessDown ? targetMeta.controls.brightnessDown : null;
              const dimUp = !homeStale && targetMeta?.controls?.brightnessUp ? targetMeta.controls.brightnessUp : null;
              const hasDim = Boolean(dimDown || dimUp);
              const sendDim = async (btn, actionObj) => {
                if (btn.disabled || !actionObj) return;
                btn.disabled = true;
                try {
                  const res = await api('/api/kiosk/action', {
                    method: 'POST',
                    body: JSON.stringify({ ...actionObj }),
                  });
                  toast(res?.message || `${item.name} · Lysstyrke (${actionObj.brightnessPct}%) accepteret — opdaterer status.`);
                  await Promise.all([refreshHomeSonos({ silent: true }), refreshLanBridge()]);
                } catch (error) {
                  const code = error?.code || error?.data?.code || '';
                  if (code === 'KIOSK_ACTION_UNKNOWN' || error?.status === 502) {
                    toast('Handlingsresultat ukendt — opdatér status før nyt forsøg.');
                  } else if (error?.status === 409) {
                    toast(error.message || 'Lysstyrken har ændret sig — henter seneste status.');
                    await Promise.all([refreshHomeSonos({ silent: true }), refreshLanBridge()]);
                  } else {
                    toast(error.message || `Kunne ikke justere lysstyrken på ${item.name}.`);
                  }
                } finally {
                  btn.disabled = false;
                }
              };

              return el('div', {
                className: 'home-hue-entity-row',
                dataset: { hueEntity: item.entityId, hueControllable: String(item.canControl) },
              },
              el('div', { className: 'stack-xs' },
                el('div', { className: 'row-actions' },
                  el('strong', { className: 'small-text', text: item.name }),
                  brightPct !== null ? pill('neutral', `${brightPct}%`) : null,
                  pill(item.isOn ? 'green' : (item.state === 'unavailable' ? 'red' : 'neutral'), item.stateLabel),
                ),
                el('span', {
                  className: 'muted small-text mono-data',
                  text: item.disabledReason ? `${item.entityId} · ${item.disabledReason}` : item.entityId,
                }),
              ),
              el('div', { className: 'row-actions' },
                hasDim
                  ? el('button', {
                      type: 'button',
                      className: 'ghost compact-btn',
                      disabled: !dimDown,
                      'aria-label': `Dæmp ${item.name}`,
                      dataset: { hueDim: 'down', hueEntity: item.entityId },
                      text: 'Lys −',
                      onClick: ev => void sendDim(ev.currentTarget, dimDown),
                    })
                  : null,
                hasDim
                  ? el('button', {
                      type: 'button',
                      className: 'ghost compact-btn',
                      disabled: !dimUp,
                      'aria-label': `Øg lysstyrke på ${item.name}`,
                      dataset: { hueDim: 'up', hueEntity: item.entityId },
                      text: 'Lys +',
                      onClick: ev => void sendDim(ev.currentTarget, dimUp),
                    })
                  : null,
                el('button', {
                  type: 'button',
                  className: `${item.isOn ? 'secondary' : 'primary'} compact-btn`,
                  disabled: !item.canControl,
                  title: item.disabledReason || `${item.actionLabel} ${item.name}`,
                  dataset: {
                    hueActionEntity: item.entityId,
                    hueActionDomain: item.domain,
                    hueActionService: item.service,
                  },
                  text: item.canControl ? item.actionLabel : 'Kun visning',
                  onClick: async event => {
                    const button = event.currentTarget;
                    if (button.disabled || !item.canControl) return;
                    button.disabled = true;
                    try {
                      const result = await api('/api/home-network/action', {
                        method: 'POST',
                        body: JSON.stringify({ domain: item.domain, service: item.service, entityId: item.entityId }),
                      });
                      toast(result?.ok === false
                        ? `Home Assistant afviste ${item.actionLabel.toLowerCase()} for ${item.name}.`
                        : `${item.name} · Anmodning sendt — opdaterer status.`);
                    } catch (error) {
                      toast(error.message || `Kunne ikke styre ${item.name}.`);
                    } finally {
                      await Promise.all([refreshHomeSonos({ silent: true }), refreshLanBridge()]);
                    }
                  },
                }),
              ));
            }));
          }));
        }
      }

      const pushedHost = byId('home-lan-pushed-list');
      if (pushedHost) {
        pushedHost.replaceChildren();
        const items = Array.isArray(data?.pushed?.items) ? data.pushed.items : [];
        if (items.length) {
          for (const item of items.slice(0, 10)) {
            pushedHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: item.title || 'Element' }),
                  pill(item.acked ? 'green' : 'yellow', item.acked ? 'Kvitteret' : (item.kind || 'note')),
                ),
                item.body ? el('span', { className: 'muted small-text', text: item.body }) : null,
              ),
              el('div', { className: 'row-actions' },
                !item.acked ? el('button', {
                  type: 'button',
                  className: 'secondary compact-btn',
                  text: 'Kvittér',
                  onClick: async () => {
                    try {
                      await api(`/api/home-network/pushed/${encodeURIComponent(item.id)}/ack`, { method: 'POST', body: '{}' });
                      await refreshLanBridge();
                    } catch (error) { toast(error.message); }
                  },
                }) : null,
                el('button', {
                  type: 'button',
                  className: 'ghost compact-btn',
                  text: 'Fjern',
                  onClick: async () => {
                    try {
                      await api(`/api/home-network/pushed/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
                      await refreshLanBridge();
                    } catch (error) { toast(error.message); }
                  },
                }),
              ),
            ));
          }
        }
      }

      const devHost = byId('home-lan-devices-list');
      if (devHost) {
        devHost.replaceChildren();
        const devs = Array.isArray(data?.devices?.devices) ? data.devices.devices : [];
        if (!status.configured) {
          devHost.append(el('span', { className: 'muted small-text', text: 'Kør bootstrap-local-server.sh på din lokale server for at aktivere den lokale LAN-agent.' }));
        } else if (missing.has('devices')) {
          devHost.append(el('span', { className: 'muted small-text', text: 'Enhedslisten kunne ikke hentes.' }));
        } else if (!devs.length) {
          devHost.append(el('span', { className: 'muted small-text', text: 'Ingen LAN-enheder observeret i ARP-tabellen endnu.' }));
        } else {
          for (const d of devs.slice(0, 15)) {
            devHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: d.label || d.ip || d.mac }),
                  pill(d.known ? 'green' : 'yellow', d.known ? (d.trust || 'kendt') : 'Ukendt'),
                ),
                el('span', { className: 'muted small-text mono-data', text: `${d.ip} · ${d.mac} · ${d.state || ''}` }),
              ),
              !d.known ? el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Navngiv',
                onClick: () => {
                  const macInput = byId('home-lan-label-mac');
                  const nameInput = byId('home-lan-label-name');
                  if (macInput) macInput.value = d.mac;
                  if (nameInput) nameInput.focus();
                },
              }) : null,
            ));
          }
        }
      }
    }

    async function refreshLanBridge() {
      if (!getToken()) return;
      try {
        const res = await api('/api/home-network/lan');
        renderLanBridge(res);
      } catch {
        renderLanBridge({ status: { configured: true, connection: 'offline', unavailable: ['home','pihole','config','devices','pushed'] } });
      }
    }

    byId('home-lan-config-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('home-lan-cfg-save');
      if (btn) btn.disabled = true;
      try {
        const payload = {
          homeAssistantUrl: byId('home-ha-url')?.value?.trim() || '',
          homeAssistantToken: byId('home-ha-token')?.value?.trim() || '',
          allowedEntityIds: byId('home-ha-entities')?.value?.trim() || '',
          piholeApiUrl: byId('home-pihole-url')?.value?.trim() || '',
          piholeApiToken: byId('home-pihole-token')?.value?.trim() || '',
          allowHomeWrites: Boolean(byId('home-ha-writes')?.checked),
          allowPiholeWrites: Boolean(byId('home-pihole-writes')?.checked),
        };
        await api('/api/home-network/config', { method: 'POST', body: JSON.stringify(payload) });
        const haTok = byId('home-ha-token');
        const piTok = byId('home-pihole-token');
        if (haTok) haTok.value = '';
        if (piTok) piTok.value = '';
        await refresh();
        toast('Home Assistant & Pi-hole opsætning gemt live på lokal LAN-agent (uden genstart).');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('home-lan-cfg-test')?.addEventListener('click', async () => {
      const btn = byId('home-lan-cfg-test');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/home-network/config/test', { method: 'POST', body: '{}' });
        const ha = res?.result?.homeAssistant;
        const pi = res?.result?.pihole;
        toast(`HA: ${ha?.detail || '?'} · Pi-hole: ${pi?.detail || '?'}`);
        await refresh();
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('home-lan-push-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const titleInput = byId('home-lan-push-title');
      const bodyInput = byId('home-lan-push-body');
      const btn = byId('home-lan-push-submit');
      const title = titleInput?.value?.trim() || '';
      if (!title) return;
      if (btn) btn.disabled = true;
      try {
        await api('/api/home-network/push', {
          method: 'POST',
          body: JSON.stringify({ kind: 'note', title, body: bodyInput?.value?.trim() || '' }),
        });
        if (titleInput) titleInput.value = '';
        if (bodyInput) bodyInput.value = '';
        await refreshLanBridge();
        toast('Element skubbet til lokal LAN-agent.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('home-lan-block-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const domainInput = byId('home-lan-block-domain');
      const btn = byId('home-lan-block-submit');
      const domain = domainInput?.value?.trim() || '';
      if (!domain) return;
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/home-network/pihole/block', {
          method: 'POST',
          body: JSON.stringify({ domain }),
        });
        if (domainInput) domainInput.value = '';
        await refreshLanBridge();
        toast(res.note || `Domæne blokeret: ${domain}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('home-lan-label-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const macInput = byId('home-lan-label-mac');
      const nameInput = byId('home-lan-label-name');
      const btn = byId('home-lan-label-submit');
      const mac = macInput?.value?.trim() || '';
      const label = nameInput?.value?.trim() || '';
      if (!mac || !label) return;
      if (btn) btn.disabled = true;
      try {
        await api('/api/home-network/devices/label', {
          method: 'POST',
          body: JSON.stringify({ mac, label, trust: 'trusted' }),
        });
        if (macInput) macInput.value = '';
        if (nameInput) nameInput.value = '';
        await refreshLanBridge();
        toast(`Kendt enhed gemt på lokal LAN-agent: ${label}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // --- Track 1: Live Household Automation (DK2 Elspot + Danish Deadlines, v8.20.0) ---
    function renderHouseholdAutomation(data) {
      const pillEl = byId('household-auto-pill');
      const summaryEl = byId('household-auto-summary');
      const propsEl = byId('household-elspot-proposals');
      const rulesEl = byId('household-elspot-rules');
      if (!data) return;

      const pendingProps = (Array.isArray(data.proposals) ? data.proposals : []).filter(p => p.status === 'pending');
      if (pillEl) {
        pillEl.textContent = pendingProps.length
          ? `${pendingProps.length} afventer godkendelse`
          : data.spotAvailable
            ? `DK2 nu: ${data.currentDkkPerKwh} kr/kWh`
            : 'Venter på DK2 data';
        pillEl.className = `pill ${pendingProps.length ? 'pill-yellow' : data.spotAvailable ? 'pill-green' : 'pill-neutral'}`;
      }

      if (summaryEl) {
        summaryEl.replaceChildren();
        const c2 = data.cheapest2h;
        const c4 = data.cheapest4h;
        const dl = (Array.isArray(data.deadlines) ? data.deadlines : [])[0] || null;
        summaryEl.append(
          el('span', {
            className: 'small-text',
            text: c2
              ? `Billigste 2t vindue: ${c2.label} (${c2.avgDkkPerKwh} kr/kWh · spar ~${c2.savingsDkk} kr.)${c4 ? ` · 4t: ${c4.label} (${c4.avgDkkPerKwh} kr/kWh)` : ''}`
              : 'DK2 spotpriser er ikke hentet endnu.',
          }),
          el('span', {
            className: 'muted small-text',
            text: dl
              ? `Næste frist: ${dl.title} (${dl.dueDate} · om ${dl.daysRemaining} dage)`
              : 'Ingen åbne danske frister registreret.',
          }),
        );
      }

      if (propsEl) {
        propsEl.replaceChildren();
        if (pendingProps.length) {
          propsEl.append(el('strong', { className: 'small-text', text: `Home Assistant forslag afventer godkendelse (${pendingProps.length})` }));
          for (const p of pendingProps) {
            const approveBtn = el('button', {
              type: 'button',
              className: 'primary compact-btn',
              text: 'Godkend & start',
              onClick: async () => {
                approveBtn.disabled = true;
                declineBtn.disabled = true;
                try {
                  await api(`/api/automation/elspot/proposals/${encodeURIComponent(p.id)}/approve`, { method: 'POST', body: '{}' });
                  toast(`Startet: ${p.haEntityId} (${p.domain}.${p.service})`);
                  await refreshHouseholdAutomation();
                } catch (err) {
                  toast(err.message);
                  approveBtn.disabled = false;
                  declineBtn.disabled = false;
                }
              },
            });
            const declineBtn = el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Afvis',
              onClick: async () => {
                approveBtn.disabled = true;
                declineBtn.disabled = true;
                try {
                  await api(`/api/automation/elspot/proposals/${encodeURIComponent(p.id)}/decline`, { method: 'POST', body: '{}' });
                  toast('Elspot-forslag afvist.');
                  await refreshHouseholdAutomation();
                } catch (err) {
                  toast(err.message);
                  approveBtn.disabled = false;
                  declineBtn.disabled = false;
                }
              },
            });
            propsEl.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('strong', { text: `${p.ruleName} → ${p.haEntityId} (${p.domain}.${p.service})` }),
                el('span', { className: 'muted small-text', text: `${p.windowLabel} · ${p.avgDkkPerKwh} kr/kWh · spar ~${p.savingsDkk} kr.` }),
              ),
              el('div', { className: 'row-actions' }, approveBtn, declineBtn),
            ));
          }
        }
      }

      if (rulesEl) {
        rulesEl.replaceChildren();
        const rules = Array.isArray(data.rules) ? data.rules : [];
        for (const r of rules) {
          const w = r.window;
          const winText = w ? `${w.label} (${w.avgDkkPerKwh} kr/kWh · ca. ${w.estimatedCostDkk} kr.)` : 'Ingen spotdata';
          rulesEl.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: `${r.name} (${r.durationHours}t · maks ${r.maxPriceDkk} kr/kWh)` }),
              el('span', { className: 'muted small-text', text: `${winText}${r.haEntityId ? ` · HA: ${r.haEntityId}` : ' · Kun notifikation'}` }),
            ),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: r.enabled ? 'secondary compact-btn' : 'ghost compact-btn',
                text: r.enabled ? 'Aktiv' : 'Slået fra',
                onClick: async () => {
                  try {
                    const res = await api(`/api/automation/elspot/rules/${encodeURIComponent(r.ruleId)}/toggle`, {
                      method: 'POST',
                      body: JSON.stringify({ enabled: !r.enabled }),
                    });
                    renderHouseholdAutomation(res?.status);
                  } catch (err) { toast(err.message); }
                },
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Slet',
                onClick: async () => {
                  try {
                    const res = await api(`/api/automation/elspot/rules/${encodeURIComponent(r.ruleId)}`, { method: 'DELETE' });
                    renderHouseholdAutomation(res?.status);
                    toast(`Regel fjernet: ${r.name}`);
                  } catch (err) { toast(err.message); }
                },
              }),
            ),
          ));
        }
      }
    }

    async function refreshHouseholdAutomation() {
      if (!getToken()) return;
      try {
        const res = await api('/api/automation/household/status');
        renderHouseholdAutomation(res);
      } catch { /* resilient when unavailable */ }
    }

    byId('household-elspot-eval-btn')?.addEventListener('click', async () => {
      const btn = byId('household-elspot-eval-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/automation/elspot/evaluate', { method: 'POST', body: '{}' });
        await refreshHouseholdAutomation();
        toast(res?.triggered?.length ? `${res.triggered.length} Elspot-regel(er) udløst.` : 'Evalueret — ingen apparater i billigste vindue lige nu.');
      } catch (err) {
        toast(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('household-deadlines-check-btn')?.addEventListener('click', async () => {
      const btn = byId('household-deadlines-check-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/automation/deadlines/check-reminders', { method: 'POST', body: '{}' });
        await refreshHouseholdAutomation();
        toast(res?.triggered?.length ? `Sendte ${res.triggered.length} frist-påmindelse(r).` : 'Ingen nye frist-påmindelser at sende.');
      } catch (err) {
        toast(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('household-elspot-rule-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('elspot-rule-name');
      const hoursInput = byId('elspot-rule-hours');
      const maxInput = byId('elspot-rule-max');
      const haInput = byId('elspot-rule-ha');
      const autoInput = byId('elspot-rule-auto');
      const autoMaxInput = byId('elspot-rule-auto-max');
      const btn = byId('elspot-rule-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/automation/elspot/rules', {
          method: 'POST',
          body: JSON.stringify({
            name: nameInput?.value?.trim() || '',
            durationHours: Number(hoursInput?.value) || 2,
            maxPriceDkk: Number(maxInput?.value) || 1.0,
            haEntityId: haInput?.value?.trim() || '',
            autoExecute: Boolean(autoInput?.checked),
            autoExecuteMaxDkk: Number(autoMaxInput?.value) || 0.5,
          }),
        });
        if (nameInput) nameInput.value = '';
        if (haInput) haInput.value = '';
        if (autoInput) autoInput.checked = false;
        renderHouseholdAutomation(res?.status);
        toast('Elspot-regel gemt.');
      } catch (err) {
        toast(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    let insightsRequest = 0;
    let savingRecommendation = false;
    function recommendationButton(label, action, item) {
      return el('button', { type: 'button', className: 'secondary compact-btn', text: label,
        'aria-label': label + ' · ' + item.title,
        onClick: async event => {
          if (!getToken() || savingRecommendation) return;
          const button = event.currentTarget;
          const token = getToken();
          savingRecommendation = true;
          button.disabled = true;
          try {
            const { id, basis, decisionId } = item.recommendation || item;
            await api('/api/intelligence/recommendations', { method: 'POST',
              body: JSON.stringify({ id, basis, decisionId, action }) });
            if (getToken() === token) toast(action === 'undo' ? 'Forslaget vises igen.' : 'Forslaget er skjult.');
          } catch (error) {
            if (getToken() === token) toast(error.message || 'Valget kunne ikke gemmes.');
          } finally {
            savingRecommendation = false;
            button.disabled = false;
            if (token === getToken()) await refreshCrossModuleIntelligence();
          }
        },
      });
    }

    let dayExpiry;
    function renderOwnerDay(plan) {
      clearTimeout(dayExpiry);
      const host = byId('owner-day');
      if (!host) return;
      if (!plan) { host.replaceChildren(); return; }
      const token = getToken();
      function decision(row, action, text) {
        return el('button', { type: 'button', text, className: 'secondary compact-btn',
          'aria-label': text + ' · ' + row.title,
          onClick: async event => {
            if (!token || getToken() !== token || savingRecommendation) return;
            const button = event.currentTarget;
            savingRecommendation = true;
            button.disabled = true;
            try {
              await api('/api/intelligence/commitments', { method: 'POST',
                body: JSON.stringify({ action, id: row.id, basis: row.basis }) });
              if (token === getToken()) toast(action === 'follow' ? 'Opfølgning om 24 timer. Kun indbakke.' : 'Forslag afvist.');
            } catch (error) {
              if (token === getToken()) toast(error.message);
            } finally {
              button.disabled = false;
              savingRecommendation = false;
              if (token === getToken()) await refreshCrossModuleIntelligence();
            }
          } });
      }
      const card = row => el('div', { className: 'stack-sm' },
        el('strong', { text: row.title }),
        el('span', { text: row.reason }),
        el('span', { className: 'muted small-text',
          text: row.source + (row.priority === 'important' ? ' · Vigtigt' : '') + ' · Gælder til ' + formatTime(row.expiresAt) }));
      const items = plan.items || [];
      const expires = Math.min(...items.map(item => Date.parse(item.expiresAt)),
        ...plan.suggestions.map(item => Date.parse(item.expiresAt)));
      if (Number.isFinite(expires)) {
        dayExpiry = setTimeout(() => {
          if (getToken() === token) host.replaceChildren(el('span', { className: 'muted small-text',
            text: 'Dagsplanen er udløbet. Vælg Opdater for at hente en aktuel plan.' }));
        }, Math.max(0, expires - Date.now()));
      }
      host.replaceChildren(el('div', { className: 'card-head' },
        el('h3', { text: 'Din dagsplan' }),
        el('span', { className: 'muted small-text', text: 'Beregnet ' + formatTime(plan.generatedAt) })),
        ...items.slice(0, 3).map(card),
        ...(items.length > 3 ? [el('details', {}, el('summary', { text: 'Flere punkter (' + (items.length - 3) + ')' }),
          ...items.slice(3).map(card))] : []),
        ...plan.hints.map(text => el('span', { text, className: 'muted small-text' })),
        ...plan.suggestions.map(row => el('div', { className: 'stack-sm' },
          el('strong', { text: 'Mulig forpligtelse fra samtale · ' + row.title }),
          el('div', { className: 'row-actions' }, decision(row, 'follow', 'Påmind mig om 24 timer i indbakken'),
            decision(row, 'dismiss', 'Afvis')))));
    }

    async function refreshCrossModuleIntelligence() {
      if (!getToken()) return;
      const ramPill = byId('cross-module-ram-pill');
      const ramDetail = byId('cross-module-ram-detail');
      const listHost = byId('cross-module-insights-list');
      if (!listHost) return;
      const request = ++insightsRequest, token = getToken();
      try {
        const res = await api('/api/intelligence/cross-module');
        if (request !== insightsRequest || getToken() !== token) return;
        renderOwnerDay(res?.plan);
        const wd = res?.watchdog;
        if (ramPill && wd) {
          ramPill.textContent = `RAM ${wd.freePct}% fri (${wd.freeMb}/${wd.totalMb} MB)`;
          ramPill.className = `pill pill-${wd.level || 'neutral'} mono-data`;
        }
        if (ramDetail && wd) {
          ramDetail.textContent = `${wd.advice} · Node RSS ${wd.process?.rssMb ?? '?'} MB / Heap ${wd.process?.heapMb ?? '?'} MB`;
        }
        if (ramDetail && wd && res.presence) {
          const states = { home: 'hjemme', away: 'ude', unknown: 'ukendt', stale: 'forældede data', offline: 'offline' };
          ramDetail.textContent += ' · Husstand: ' + (states[res.presence.status] || 'ukendt') +
            (res.presence.observedAt ? ' (' + formatTime(res.presence.observedAt) + ')' : '');
        }
        const insights = Array.isArray(res?.insights) ? res.insights : [];
        const hidden = Array.isArray(res?.hiddenRecommendations) ? res.hiddenRecommendations : [];
        if (!insights.length && !hidden.length) {
          listHost.replaceChildren(el('span', { className: 'muted small-text', text: 'Ingen aktive tværmodul-advarsler lige nu.' }));
          return;
        }
        listHost.replaceChildren(...insights.map(item => el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: item.title || 'Indsigt' }),
            el('span', { className: 'muted small-text', text: item.detail || '' }),
            item.recommendation && el('div', { className: 'row-actions' },
              recommendationButton('Udsæt op til 1 time', 'snooze', item),
              recommendationButton('Skjul forslaget', 'dismiss', item)),
          ),
          pill(item.severity === 'high' ? 'red' : 'yellow', item.severity === 'high' ? 'Høj' : 'Bemærk'),
        )));
        if (hidden.length) listHost.append(el('details', {},
          el('summary', { text: 'Skjulte forslag (' + hidden.length + ')' }),
          ...hidden.map(item => el('div', { className: 'list-row' },
            el('span', { text: item.title + ' · skjult indtil ' + formatTime(item.until) }),
            recommendationButton('Fortryd', 'undo', item)))));
      } catch {
        if (request !== insightsRequest || getToken() !== token) return;
        renderOwnerDay(null);
        if (ramPill) {
          ramPill.textContent = 'Utilgængelig';
          ramPill.className = 'pill pill-neutral mono-data';
        }
      }
    }

    byId('cross-module-refresh-btn')?.addEventListener('click', () => {
      refreshCrossModuleIntelligence().catch(() => {});
    });

    function clearState() {
      homeSonosState.refreshId++;
      homeSonosState.pendingIds.clear();
      homeSonosState.snapshot = null;
      byId('home-sonos-list')?.replaceChildren();
      const sonosStatus = byId('home-sonos-status');
      if (sonosStatus) sonosStatus.textContent = '';
      const sonosPill = byId('home-sonos-pill');
      if (sonosPill) {
        sonosPill.className = 'pill pill-neutral';
        sonosPill.textContent = 'Ikke forbundet';
      }
      const sonosBtn = byId('home-sonos-refresh-btn');
      if (sonosBtn) sonosBtn.disabled = false;
      byId('home-hue-rooms-list')?.replaceChildren();
      const hueStatus = byId('home-hue-status');
      if (hueStatus) hueStatus.textContent = '';
      const huePill = byId('home-hue-pill');
      if (huePill) {
        huePill.className = 'pill pill-neutral';
        huePill.textContent = 'Ikke forbundet';
      }
      byId('home-ha-entities-list')?.replaceChildren();
      byId('home-lan-pushed-list')?.replaceChildren();
      byId('home-lan-devices-list')?.replaceChildren();
    }

    return Object.freeze({
      refresh: async () => {
        await Promise.allSettled([refresh(), refreshCrossModuleIntelligence()]);
      },
      clearState,
    });
  }

  globalThis.JarvisHomeView = Object.freeze({ mount });
})();
