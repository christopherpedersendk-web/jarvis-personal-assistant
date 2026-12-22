// View 1: Command Center (I dag)
// Exports window.JarvisToday (DST-safe pure helpers) and window.JarvisCommandView.
(() => {
  const zone = 'Europe/Copenhagen';
  const localDate = value => new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(value));
  const dateOf = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')
    ? value
    : value && Number.isFinite(Date.parse(value)) ? localDate(value) : null;

  function midnight(day) {
    const wanted = Date.parse(`${day}T00:00:00Z`);
    let instant = wanted;
    for (let i = 0; i < 3; i++) {
      const p = Object.fromEntries(new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date(instant)).map(part => [part.type, part.value]));
      const projected = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
      if (projected === wanted) break;
      instant += wanted - projected;
    }
    return new Date(instant).toISOString();
  }

  function dayRange(value = new Date()) {
    const date = localDate(value);
    const next = new Date(Date.parse(`${date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
    return { date, start: midnight(date), end: midnight(next) };
  }

  function calendarSummary(cache, value = new Date()) {
    const range = dayRange(value);
    if (!cache) return { state: 'error', label: 'Kalenderen kunne ikke hentes', events: [] };
    if (['not_configured', 'not_connected'].includes(cache.connectionState)) {
      return { state: 'disconnected', label: 'Kalenderen er ikke tilsluttet', events: [] };
    }
    const covered = cache.coverage
      && Date.parse(cache.coverage.start) <= Date.parse(range.start)
      && Date.parse(cache.coverage.end) >= Date.parse(range.end);
    const events = (cache.events || []).filter(event => event.allDay
      ? event.start <= range.date && event.end > range.date
      : (() => {
        const start = Date.parse(event.start);
        const end = Date.parse(event.end || event.start);
        return start < Date.parse(range.end)
          && (end > Date.parse(range.start) || (end === start && start >= Date.parse(range.start)));
      })())
      .sort((a, b) => String(a.start).localeCompare(String(b.start)));
    const fresh = cache.ready === true && covered
      && (!cache.expiresAt || Date.parse(cache.expiresAt) > new Date(value).getTime());
    return {
      state: fresh ? (events.length ? 'ready' : 'empty') : 'unknown',
      events,
      label: fresh
        ? (events.length ? 'Aftaler i dag' : 'Ingen aftaler i dag')
        : cache.cacheState === 'stale'
          ? 'Kalenderens data er forældede'
          : cache.connectionState === 'expired_login'
            ? 'Kalenderlogin er udløbet'
            : 'Kalenderens dækning er ukendt',
      fetchedAt: cache.fetchedAt || null,
    };
  }

  function agendaSource(item) {
    const source = item?.source;
    if (source?.kind === 'organizer' && source.collectionId && source.itemId) {
      return `organizer:${source.collectionId}:${source.itemId}`;
    }
    if (source?.kind && source.id) return `${source.kind}:${source.id}`;
    return null;
  }

  globalThis.JarvisToday = Object.freeze({ dayRange, calendarSummary, dateOf, agendaSource });

  const DELIVERY_CHANNEL_LABELS = Object.freeze({
    saved: 'gemt lokalt',
    accepted: 'accepteret af udbyder (ikke bekræftet modtaget)',
    attempted: 'forsøgt · afventer svar',
    in_progress: 'forsøgt · under afsendelse',
    pending: 'forsøgt · afventer svar',
    interrupted: 'afbrudt ved genstart',
    partial: 'delvist accepteret af udbyder',
    unknown: 'ukendt udfald',
    failed: 'fejlede',
    cancelled: 'afbrudt',
    limited: 'midlertidigt begrænset',
    expired: 'abonnement udløbet',
    unavailable: 'utilgængelig',
    disabled: 'slået fra',
  });

  function channelStatusLabel(status) {
    return Object.hasOwn(DELIVERY_CHANNEL_LABELS, status) ? DELIVERY_CHANNEL_LABELS[status] : 'ukendt udfald';
  }

  function describeDeliveryChannels(delivery = {}) {
    const pushLabel = channelStatusLabel(delivery?.webPush) + (delivery?.pushRetried ? ' (ekstra forsøg)' : '');
    const discordLabel = channelStatusLabel(delivery?.discord);
    const inboxLabel = channelStatusLabel(delivery?.inbox);
    return `Push: ${pushLabel} · Discord: ${discordLabel} · Indbakke: ${inboxLabel}`;
  }

  function deliveryWindowKey(row) {
    if (typeof row?.windowKey === 'string' && row.windowKey.trim()) return row.windowKey.trim();
    const day = dateOf(row?.at);
    const mode = row?.mode === 'evening' ? 'evening' : 'morning';
    return day ? `${day}:${mode}` : null;
  }

  function classifyDeliveryRow(row, { allRows = [], digestEnabled = false, scheduleEnabled = false } = {}) {
    const delivery = row?.delivery && typeof row.delivery === 'object' ? row.delivery : {};
    const webPush = delivery.webPush || null;
    const discord = delivery.discord || null;
    const inbox = delivery.inbox || null;

    const explicitRaw = String(row?.outcome || row?.status || '').toLowerCase();
    const restarted = Boolean(
      row?.interruptedByRestart === true
      || explicitRaw === 'interrupted'
      || [webPush, discord, inbox].includes('interrupted'),
    );

    const activeStatuses = [webPush, discord, inbox].filter(s => s && s !== 'disabled');
    const isAttemptedChannel = s => ['attempted', 'in_progress', 'pending', 'interrupted'].includes(s);
    const isSuccessChannel = s => ['accepted', 'saved'].includes(s);
    const isFailedChannel = s => ['failed', 'expired', 'cancelled', 'limited', 'unavailable'].includes(s);

    let outcome = 'unknown';
    if (restarted || ['attempted', 'in_progress', 'pending'].includes(explicitRaw) || activeStatuses.some(isAttemptedChannel)) {
      outcome = 'attempted';
    } else if (explicitRaw === 'unknown' || activeStatuses.includes('unknown')) {
      outcome = 'unknown';
    } else if (explicitRaw === 'partial' || activeStatuses.includes('partial')) {
      outcome = 'partial';
    } else if (explicitRaw === 'failed' && !activeStatuses.some(isSuccessChannel)) {
      outcome = 'failed';
    } else {
      const okCount = activeStatuses.filter(isSuccessChannel).length;
      const failCount = activeStatuses.filter(isFailedChannel).length;
      if (okCount > 0 && failCount > 0) outcome = 'partial';
      else if (failCount > 0 && okCount === 0) outcome = 'failed';
      else if (okCount > 0 && failCount === 0) outcome = 'accepted';
      else outcome = 'unknown';
    }

    const winKey = deliveryWindowKey(row);
    const sameWindowCount = winKey
      ? (Array.isArray(allRows) ? allRows : []).filter(other => deliveryWindowKey(other) === winKey).length
      : 0;
    const hasWindowOverlap = Boolean(row?.overlapWith) || sameWindowCount > 1;
    const hasScheduleOverlap = Boolean(digestEnabled && scheduleEnabled && row?.mode !== 'evening');

    const externalAccepted = webPush === 'accepted' || discord === 'accepted';

    let pillLevel = 'neutral';
    let label = 'Ukendt udfald';
    let explanation = '';
    let recoveryAction = '';
    let recoveryTarget = null;

    if (outcome === 'attempted') {
      pillLevel = 'yellow';
      label = restarted ? 'Forsøgt · afbrudt ved genstart' : 'Forsøgt · uafsluttet';
      explanation = restarted
        ? 'Leveringen blev startet før en servergenstart og blev ikke afsluttet. Forsøget gentages ikke automatisk.'
        : 'Leveringsforsøget blev registreret, men udbyderens endelige svar mangler stadig.';
      recoveryAction = 'Tjek indbakken, iPhone og Discord først – send ikke igen automatisk, før du har bekræftet om beskeden nåede frem.';
      recoveryTarget = 'inbox';
    } else if (outcome === 'unknown') {
      pillLevel = 'yellow';
      label = 'Ukendt udfald';
      explanation = 'ASTINUS fik ikke et entydigt svar fra udbyderen. Beskeden kan allerede være på vej eller nået frem.';
      recoveryAction = 'Kontrollér dine beskeder på iPhone og Discord før du eventuelt sender manuelt igen.';
      recoveryTarget = 'inbox';
    } else if (outcome === 'partial') {
      pillLevel = 'yellow';
      label = 'Delvist accepteret';
      explanation = 'Mindst én kanal lykkedes eller blev accepteret af udbyderen, mens en anden kanal fejlede eller var utilgængelig.';
      if (webPush === 'expired') {
        recoveryAction = 'Aktivér mobil-notifikationer (Web Push) igen under Agenter → Mail & Tjenester.';
        recoveryTarget = 'agents-integrations';
      } else if (webPush === 'limited') {
        recoveryAction = 'Vent før du sender igen – push-tjenesten har midlertidigt begrænset afsendelsen.';
        recoveryTarget = null;
      } else if (webPush === 'cancelled') {
        recoveryAction = 'Kontrollér Global Stop-knap og tilmeldte enheder under Agenter → Indstillinger.';
        recoveryTarget = 'agents-settings';
      } else {
        recoveryAction = 'Læs beskeden i indbakken og kontrollér manglende enheder, før du eventuelt sender manuelt igen.';
        recoveryTarget = 'inbox';
      }
    } else if (outcome === 'failed') {
      pillLevel = 'red';
      label = 'Fejlede';
      explanation = 'Ingen aktive kanaler kunne gennemføre eller acceptere leveringen.';
      if (inbox === 'failed') {
        recoveryAction = 'Kontrollér serverens lagerplads under Agenter → Sikkerhed & Backup, før du prøver igen.';
        recoveryTarget = 'agents-security';
      } else if (webPush === 'expired') {
        recoveryAction = 'Aktivér mobil-notifikationer (Web Push) igen under Agenter → Mail & Tjenester.';
        recoveryTarget = 'agents-integrations';
      } else if (webPush === 'limited') {
        recoveryAction = 'Vent før næste forsøg – push-tjenesten har bedt om en pause.';
        recoveryTarget = null;
      } else if (webPush === 'cancelled') {
        recoveryAction = 'Kontrollér Global Stop-knap under Agenter → Indstillinger, før du sender manuelt.';
        recoveryTarget = 'agents-settings';
      } else {
        recoveryAction = 'Kontrollér tilsluttede kanaler under Agenter → Indstillinger, og brug derefter manuel afsendelse.';
        recoveryTarget = 'agents-settings';
      }
    } else {
      // accepted
      pillLevel = 'green';
      label = externalAccepted ? 'Accepteret af udbyder' : 'Gemt i indbakken';
      explanation = externalAccepted
        ? 'Udbyderen accepterede forsendelsen. Accept dokumenterer ikke, at din enhed har modtaget eller vist beskeden.'
        : 'Briefingen blev gemt lokalt i indbakken (ingen eksterne kanaler var aktive).';
      recoveryAction = hasWindowOverlap || hasScheduleOverlap
        ? 'Tjek briefing- og morgenrapport-tiderne under Agenter → Indstillinger for at undgå overlappende udsendelser.'
        : 'Ingen handling nødvendig – åbn kun indbakken eller tjek enheden, hvis du savner notifikationen.';
      recoveryTarget = hasWindowOverlap || hasScheduleOverlap ? 'agents-settings' : null;
    }

    return {
      outcome,
      pillLevel,
      label,
      explanation,
      recoveryAction,
      recoveryTarget,
      channelSummary: describeDeliveryChannels(delivery),
      hasWindowOverlap,
      hasScheduleOverlap,
      restarted,
    };
  }

  globalThis.JarvisDeliveryHistory = Object.freeze({
    CHANNEL_LABELS: DELIVERY_CHANNEL_LABELS,
    channelStatusLabel,
    describeDeliveryChannels,
    deliveryWindowKey,
    classifyDeliveryRow,
  });

  if (typeof document === 'undefined') return;

  const STATUS_LABELS = { green: 'Grøn · OK', yellow: 'Gul · Advarsel', red: 'Rød · Kritisk', unknown: 'Ikke opsat' };
  const QUICK_PROMPTS = ['Hvad kan du hjælpe med?'];

  function mount({ navigate, onRefreshAll, getAiReady }) {
    const { api, toast, el, pill, appendSafeLinks, getToken } = globalThis.JarvisApi;
    const byId = id => document.getElementById(id);

    let historySnapshot = { items: [], revision: null, total: 0, nextCursor: null };
    let peer = null;
    let voiceLease = null;
    let voiceGeneration = 0;
    let voicePoll = null;
    let microphone = null;
    let remoteAudio = null;
    let startingVoice = false;
    const handledCalls = new Set();

    function renderChips(show) {
      const container = byId('chat-chips');
      if (!container) return;
      container.replaceChildren();
      container.classList.toggle('hidden', !show);
      if (!show) return;
      for (const prompt of QUICK_PROMPTS) {
        container.append(el('button', {
          type: 'button',
          className: 'chip',
          text: prompt,
          onClick: () => {
            const field = byId('message');
            if (!field) return;
            field.value = prompt;
            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.focus();
          },
        }));
      }
    }

    function renderHistory(history) {
      const list = byId('messages');
      if (!list) return;
      list.replaceChildren();
      const countEl = byId('history-count');
      if (countEl) {
        countEl.textContent = historySnapshot.total > history.length
          ? `${history.length} af ${historySnapshot.total} beskeder`
          : `${history.length} beskeder`;
      }
      byId('history-older')?.classList.toggle('hidden', !historySnapshot.nextCursor);
      renderChips(!history.length);

      if (!history.length) {
        list.append(el('p', {
          className: 'muted small-text',
          text: 'Skriv en besked eller start en stemmesamtale nedenfor.',
        }));
        return;
      }

      for (const item of history) {
        const content = el('span');
        appendSafeLinks(content, item.text);
        const channelLabel = item.channel === 'voice' ? 'TALE'
          : item.channel === 'discord' ? 'DISCORD'
            : item.channel === 'siri' ? 'SIRI'
              : 'WEB';
        const bubble = el('div', { className: `bubble ${item.role === 'user' ? 'user' : 'assistant'}` },
          el('span', {
            className: 'meta',
            text: `${item.role === 'user' ? 'DIG' : 'ASTINUS'} · ${channelLabel}`,
          }),
          content);
        list.append(bubble);
      }
      list.scrollTop = list.scrollHeight;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
      }
    }

    let speakRepliesEnabled = false;
    try { speakRepliesEnabled = localStorage.getItem('astinus_speak_replies') === '1'; } catch { /* ignore */ }
    let initialHistorySeen = false;
    let lastSpokenKey = '';

    function syncSpeakToggleUi() {
      const btn = byId('voice-speak-toggle');
      if (!btn) return;
      btn.setAttribute('aria-pressed', speakRepliesEnabled ? 'true' : 'false');
      btn.textContent = speakRepliesEnabled ? 'Læs op: til' : 'Læs op: fra';
    }

    function speakAssistantText(rawText) {
      if (privateLocalMode || !speakRepliesEnabled || typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance !== 'function') return;
      const clean = String(rawText || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`#>~]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 500);
      if (!clean) return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(clean);
        utter.lang = 'da-DK';
        window.speechSynthesis.speak(utter);
      } catch { /* browser speech synthesis unavailable */ }
    }

    syncSpeakToggleUi();
    byId('voice-speak-toggle')?.addEventListener('click', () => {
      speakRepliesEnabled = !speakRepliesEnabled;
      try { localStorage.setItem('astinus_speak_replies', speakRepliesEnabled ? '1' : '0'); } catch { /* ignore */ }
      if (!speakRepliesEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
      }
      syncSpeakToggleUi();
      toast(speakRepliesEnabled ? 'Oplæsning af svar slået til (dansk).' : 'Oplæsning af svar slået fra.');
    });

    let privateLocalMode = false;
    let privacyEpoch = 0;
    try { privateLocalMode = localStorage.getItem('astinus_chat_private_local') === '1'; } catch { /* ignore */ }
    function syncPrivateToggleUi() {
      const btn = byId('chat-private-toggle');
      if (!btn) return;
      btn.setAttribute('aria-pressed', privateLocalMode ? 'true' : 'false');
      btn.textContent = privateLocalMode ? 'Privat (Lokal): til' : 'Privat (Lokal): fra';
      btn.className = `${privateLocalMode ? 'primary' : 'ghost'} compact-btn`;
    }
    syncPrivateToggleUi();
    byId('chat-private-toggle')?.addEventListener('click', () => {
      privateLocalMode = !privateLocalMode;
      privacyEpoch++;
      if (privateLocalMode) {
        stopVoice();
        if (memoRecorder) memoRecorder.onstop = memoRecorder.ondataavailable = null;
        stopMemoStream();
        window.speechSynthesis?.cancel();
      }
      try { localStorage.setItem('astinus_chat_private_local', privateLocalMode ? '1' : '0'); } catch { /* ignore */ }
      syncPrivateToggleUi();
      document.dispatchEvent(new CustomEvent('jarvis:refreshed'));
      toast(privateLocalMode
        ? 'Privat lokal tilstand slået til — beskeder kører KUN på lokal Ollama (intet sendes til skyen).'
        : 'Privat lokal tilstand slået fra.');
    });

    function acceptHistoryPage(page, { older = false } = {}) {
      if (!older && page.revision && page.revision === historySnapshot.revision) return;
      historySnapshot = {
        ...page,
        items: older ? [...(page.items || []), ...historySnapshot.items] : [...(page.items || [])],
      };
      renderHistory(historySnapshot.items);
      if (!older) {
        const last = historySnapshot.items[historySnapshot.items.length - 1];
        const key = last ? `${last.at || ''}:${String(last.text || '').slice(0, 60)}` : '';
        if (initialHistorySeen && last && last.role === 'assistant' && key && key !== lastSpokenKey) {
          lastSpokenKey = key;
          speakAssistantText(last.text);
        } else if (key) {
          lastSpokenKey = key;
        }
        initialHistorySeen = true;
      }
    }

    function renderAiReadiness(aiReady) {
      const banner = byId('chat-readiness');
      if (!banner) return;
      banner.classList.toggle('hidden', aiReady);
      if (aiReady) {
        banner.replaceChildren();
        return;
      }
      banner.replaceChildren(
        el('span', { text: 'Samtalen er ikke klar. Serverens OpenAI API-nøgle mangler. ' }),
        el('a', {
          href: '?view=agents#ai-setup',
          text: 'Se opsætning',
          onClick: event => {
            event.preventDefault();
            navigate('agents', { tab: 'settings' });
          },
        }),
      );
    }

    // Older history pagination
    byId('history-older')?.addEventListener('click', async () => {
      const btn = byId('history-older');
      const status = byId('history-status');
      if (!historySnapshot.nextCursor || btn.disabled) return;
      const original = historySnapshot;
      const list = byId('messages');
      const oldHeight = list.scrollHeight;
      const oldTop = list.scrollTop;
      btn.disabled = true;
      if (status) status.textContent = 'Henter ældre beskeder …';
      try {
        const page = await api(`/api/history?cursor=${encodeURIComponent(original.nextCursor)}`);
        if (historySnapshot !== original) {
          if (status) status.textContent = 'Historikken blev opdateret imens.';
          return;
        }
        acceptHistoryPage(page, { older: true });
        list.scrollTop = oldTop + list.scrollHeight - oldHeight;
        if (status) status.textContent = page.nextCursor ? 'Ældre beskeder indlæst.' : 'Alle gemte beskeder er vist.';
      } catch (error) {
        if (status) status.textContent = error.message;
      } finally {
        btn.disabled = false;
      }
    });

    // WebRTC Voice Lifecycle (preserving lease cleanup & polling invariants)
    async function recordTranscript(role, text, eventId) {
      if (!text?.trim()) return;
      try {
        await api('/api/transcript', {
          method: 'POST',
          body: JSON.stringify({ role, text, eventId }),
        });
        await onRefreshAll();
      } catch (error) {
        toast(`Transskript kunne ikke gemmes: ${error.message}`);
      }
    }

    async function handleVoiceTool(channel, call) {
      if (!call.call_id || handledCalls.has(call.call_id)) return;
      handledCalls.add(call.call_id);
      let output;
      try {
        const args = JSON.parse(call.arguments || '{}');
        output = await api('/api/voice/tool', {
          method: 'POST',
          body: JSON.stringify({ name: call.name, args, callId: call.call_id, leaseId: voiceLease }),
        });
      } catch (error) {
        output = { error: error.message };
      }
      if (channel.readyState !== 'open') return;
      channel.send(JSON.stringify({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(output) },
      }));
      channel.send(JSON.stringify({ type: 'response.create' }));
    }

    function stopVoice() {
      voiceGeneration++;
      startingVoice = false;
      const toggleBtn = byId('voice-toggle');
      const labelEl = byId('voice-toggle-label');
      const statusEl = byId('voice-status');
      const orb = byId('voice-orb');
      if (toggleBtn) toggleBtn.disabled = false;
      clearInterval(voicePoll);
      voicePoll = null;
      const leaseId = voiceLease;
      voiceLease = null;
      if (leaseId && getToken()) {
        api('/api/voice/close', {
          method: 'POST',
          keepalive: true,
          body: JSON.stringify({ leaseId }),
        }).catch(error => toast(error.message));
      }
      peer?.close();
      peer = null;
      microphone?.getTracks().forEach(track => track.stop());
      microphone = null;
      if (remoteAudio) {
        remoteAudio.pause();
        remoteAudio.srcObject = null;
        remoteAudio = null;
      }
      orb?.classList.remove('listening');
      if (labelEl) labelEl.textContent = 'Start stemme';
      if (statusEl) statusEl.textContent = getAiReady() ? 'Klar til stemme' : 'AI mangler opsætning';
    }

    async function startVoice() {
      if (privateLocalMode) return toast('Cloudstemme er deaktiveret i privat tilstand.');
      if (startingVoice) return;
      if (!getAiReady()) {
        toast('AI mangler opsætning på serveren.');
        navigate('agents');
        return;
      }
      startingVoice = true;
      const generation = ++voiceGeneration;
      const credential = getToken();
      const responseMeta = {};
      const current = () => generation === voiceGeneration && getToken() === credential;
      const labelEl = byId('voice-toggle-label');
      const statusEl = byId('voice-status');
      const orb = byId('voice-orb');
      if (labelEl) labelEl.textContent = 'Annuller';
      if (statusEl) statusEl.textContent = 'Opretter stemmeforbindelse …';

      try {
        if (!window.isSecureContext) throw new Error('Mikrofonen kræver HTTPS eller localhost.');
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!current()) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        microphone = stream;
        const sessionPeer = new RTCPeerConnection();
        peer = sessionPeer;
        remoteAudio = document.createElement('audio');
        remoteAudio.autoplay = true;
        remoteAudio.playsInline = true;
        peer.ontrack = event => {
          if (!current() || peer !== sessionPeer) return;
          remoteAudio.srcObject = event.streams[0];
          remoteAudio.play().catch(() => {});
        };
        microphone.getTracks().forEach(track => peer.addTrack(track, microphone));
        const channel = peer.createDataChannel('oai-events');
        channel.onmessage = event => {
          if (!current() || peer !== sessionPeer) return;
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          if (message.type === 'conversation.item.input_audio_transcription.completed') {
            recordTranscript('user', message.transcript, message.event_id);
          } else if (message.type === 'response.output_audio_transcript.done') {
            recordTranscript('assistant', message.transcript, message.event_id);
          } else if (message.type === 'response.output_item.done' && message.item?.type === 'function_call') {
            handleVoiceTool(channel, message.item).catch(error => toast(error.message));
          } else if (message.type === 'error') {
            toast(`Stemmefejl: ${message.error?.message || 'Ukendt fejl'}`);
          }
        };
        const offer = await sessionPeer.createOffer();
        if (!current()) return;
        await sessionPeer.setLocalDescription(offer);
        if (!current()) return;
        const sdp = await api('/api/realtime', {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: offer.sdp,
          responseMeta,
        });
        if (!current()) {
          if (responseMeta.leaseId) {
            fetch('/api/voice/close', {
              method: 'POST',
              credentials: 'same-origin',
              keepalive: true,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ leaseId: responseMeta.leaseId }),
            }).catch(() => {});
          }
          return;
        }
        voiceLease = responseMeta.leaseId;
        if (!voiceLease || !peer) throw new Error('Stemmesessionen kunne ikke bekræftes.');
        await sessionPeer.setRemoteDescription({ type: 'answer', sdp });
        if (!current()) return;
        const pollingLease = voiceLease;
        voicePoll = setInterval(async () => {
          if (voiceLease !== pollingLease) return;
          try {
            const control = await api('/api/assistant/control');
            if (voiceLease === pollingLease && (control.stopped || !control.voice?.active)) stopVoice();
          } catch {
            if (voiceLease === pollingLease) stopVoice();
          }
        }, 3000);
        orb?.classList.add('listening');
        if (labelEl) labelEl.textContent = 'Afslut stemme';
        if (statusEl) statusEl.textContent = 'Lytter …';
        peer.onconnectionstatechange = () => {
          if (current() && peer === sessionPeer && ['failed', 'closed', 'disconnected'].includes(sessionPeer.connectionState)) {
            stopVoice();
          }
        };
      } catch (error) {
        if (responseMeta.leaseId && voiceLease !== responseMeta.leaseId) {
          fetch('/api/voice/close', {
            method: 'POST',
            credentials: 'same-origin',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ leaseId: responseMeta.leaseId }),
          }).catch(() => {});
        }
        if (current()) {
          stopVoice();
          toast(error.message);
        }
      } finally {
        if (current()) {
          startingVoice = false;
          const btn = byId('voice-toggle');
          if (btn) btn.disabled = false;
        }
      }
    }

    byId('voice-toggle')?.addEventListener('click', () => (peer || startingVoice ? stopVoice() : startVoice()));

    let memoRecorder = null;
    let memoStream = null;
    let memoChunks = [];

    function stopMemoStream() {
      memoStream?.getTracks().forEach(track => track.stop());
      memoStream = null;
      memoRecorder = null;
      memoChunks = [];
      const btn = byId('voice-memo-btn');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Talenote';
      }
    }

    byId('voice-memo-btn')?.addEventListener('click', async () => {
      const btn = byId('voice-memo-btn');
      const statusEl = byId('voice-status');
      if (privateLocalMode) return toast('Talenoter kræver ekstern transskription og er slået fra i privat tilstand.');
      const epoch = privacyEpoch;
      if (!globalThis.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
        toast('Din browser understøtter ikke lydoptagelse til talenoter.');
        return;
      }
      if (memoRecorder && memoRecorder.state === 'recording') {
        if (btn) {
          btn.disabled = true;
          btn.textContent = 'Transskriberer …';
        }
        memoRecorder.stop();
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (epoch !== privacyEpoch) return stream.getTracks().forEach(track => track.stop());
        memoStream = stream;
        const mimeType = globalThis.MediaRecorder.isTypeSupported?.('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : (globalThis.MediaRecorder.isTypeSupported?.('audio/ogg;codecs=opus') ? 'audio/ogg;codecs=opus' : '');
        memoChunks = [];
        memoRecorder = mimeType ? new globalThis.MediaRecorder(memoStream, { mimeType }) : new globalThis.MediaRecorder(memoStream);
        memoRecorder.ondataavailable = event => {
          if (event.data && event.data.size > 0) memoChunks.push(event.data);
        };
        memoRecorder.onstop = async () => {
          const chunks = memoChunks;
          const recordedType = (memoRecorder?.mimeType || 'audio/webm').split(';')[0];
          memoStream?.getTracks().forEach(track => track.stop());
          memoStream = null;
          memoRecorder = null;
          memoChunks = [];
          try {
            const blob = new Blob(chunks, { type: recordedType });
            const audioBase64 = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result || ''));
              reader.onerror = () => reject(new Error('Kunne ikke læse lydoptagelsen.'));
              reader.readAsDataURL(blob);
            });
            if (statusEl) statusEl.textContent = 'Transskriberer talenote …';
            if (epoch !== privacyEpoch) return;
            const res = await api('/api/voice-memo', {
              method: 'POST',
              body: JSON.stringify({ audioBase64, contentType: recordedType }),
            });
            toast(res.quickCaptured ? `Talenote fanget: “${res.transcript}”` : `Talenote sendt: “${res.transcript}”`);
            await onRefreshAll();
          } catch (error) {
            toast(error.message);
          } finally {
            if (statusEl) statusEl.textContent = '';
            if (btn) {
              btn.disabled = false;
              btn.textContent = 'Talenote';
            }
          }
        };
        memoRecorder.start();
        if (btn) btn.textContent = 'Stop talenote';
        if (statusEl) statusEl.textContent = 'Optager talenote …';
      } catch (error) {
        stopMemoStream();
        toast(error.message || 'Kunne ikke starte mikrofonen.');
      }
    });

    window.addEventListener('pagehide', () => {
      stopVoice();
      stopMemoStream();
    });

    async function loadTransitGlance() {
      const status = await api('/api/transit/status');
      if (!status?.configured) return { configured: false, stops: [], departures: [] };
      return api('/api/transit/departures?limit=3');
    }

    // 4-Card Live Glance Strip
    let latestPulseState = null;

    async function refreshTelemetry() {
      if (!byId('header-telemetry') || !getToken()) return;
      const [netRes, energyRes] = await Promise.allSettled([
        api('/api/home-network-health'),
        api('/api/energy-weather'),
      ]);
      const netPill = byId('telemetry-net');
      if (netPill && netRes.status === 'fulfilled') {
        const status = netRes.value?.overall || 'unknown';
        if (status !== 'unknown') {
          netPill.className = `pill ${status === 'green' ? 'pill-green' : status === 'red' ? 'pill-red' : 'pill-yellow'} mono-data`;
          netPill.textContent = status === 'green' ? 'Net · OK' : status === 'red' ? 'Net · Fejl' : 'Net · Advarsel';
        }
      }
      const dk2Pill = byId('telemetry-dk2');
      if (dk2Pill && energyRes.status === 'fulfilled') {
        const spot = energyRes.value?.spotPrices?.current?.priceDkkPerKwh
          ?? energyRes.value?.energy?.currentPriceDkk
          ?? energyRes.value?.spotPriceDkk;
        if (Number.isFinite(Number(spot))) {
          dk2Pill.className = 'pill pill-neutral mono-data';
          dk2Pill.textContent = `DK2 ${Number(spot).toFixed(2).replace('.', ',')} kr`;
        }
      }
    }

    async function refreshPulse() {
      const panel = byId('pulse-panel');
      if (!panel || !getToken()) return;
      void refreshTelemetry();
      try {
        const res = await api('/api/pulse');
        renderPulse(res?.pulse || null);
      } catch {
        const list = byId('pulse-items-list');
        if (list) list.replaceChildren(el('span', { className: 'muted small-text', text: 'Pulse kunne ikke hentes.' }));
      }
    }

    function renderPulse(pulse) {
      latestPulseState = pulse;
      const statusPill = byId('pulse-status-pill');
      const toggleBtn = byId('pulse-toggle-btn');
      const ctxRow = byId('pulse-context-row');
      const list = byId('pulse-items-list');
      if (!pulse || !list) return;

      const headerPulse = byId('telemetry-pulse');
      if (headerPulse) {
        headerPulse.className = `pill ${pulse.enabled ? 'pill-green' : 'pill-neutral'} mono-data`;
        headerPulse.textContent = `Pulse · ${pulse.openCount}`;
      }

      if (statusPill) {
        statusPill.className = `pill ${pulse.enabled ? 'pill-green' : 'pill-neutral'} mono-data`;
        statusPill.textContent = pulse.enabled ? `Aktiv · ${pulse.openCount} åbne` : `Pause · ${pulse.openCount} åbne`;
      }
      if (toggleBtn) {
        toggleBtn.textContent = pulse.enabled ? 'Sæt på pause' : 'Aktivér';
      }
      if (ctxRow) {
        const energyLabels = { low: 'Lav energi', normal: 'Normal energi', high: 'Høj energi' };
        const ctxBits = [];
        if (pulse.context?.focus) ctxBits.push(el('span', { className: 'pill pill-yellow', text: `Fokus: ${pulse.context.focus}` }));
        ctxBits.push(el('span', { className: 'pill pill-neutral', text: energyLabels[pulse.context?.energy] || 'Normal energi' }));
        if (pulse.context?.note) ctxBits.push(el('span', { className: 'muted small-text', text: pulse.context.note }));
        ctxBits.push(el('button', {
          type: 'button',
          className: 'ghost compact-btn',
          text: 'Opdatér kontekst',
          onClick: () => prefillPrompt('Opdatér min Pulse-kontekst: jeg fokuserer på '),
        }));
        ctxRow.replaceChildren(...ctxBits);
      }

      if (!pulse.items?.length) {
        list.replaceChildren(el('span', {
          className: 'muted small-text',
          text: 'Ingen åbne opfølgningspunkter lige nu. Skriv i chat eller Discord for at registrere et punkt.',
        }));
        return;
      }

      const cards = pulse.items.slice(0, 6).map(item => {
        const action = async (verb, body) => {
          try {
            const res = await api(`/api/pulse/items/${encodeURIComponent(item.id)}/${verb}`, {
              method: 'POST',
              body: body ? JSON.stringify(body) : undefined,
            });
            renderPulse(res?.pulse || null);
          } catch (error) {
            toast(error.message || 'Kunne ikke opdatere Pulse-punkt.');
          }
        };
        return el('article', { className: 'approval-item' },
          el('div', { className: 'row-actions' },
            pill(item.priority === 'high' ? 'yellow' : 'neutral', item.kind || 'pulse'),
            el('strong', { text: item.title }),
          ),
          item.notes ? el('span', { className: 'muted small-text', text: item.notes }) : null,
          el('div', { className: 'row-actions' },
            el('button', { type: 'button', className: 'primary compact-btn', text: 'Færdig', onClick: () => action('resolve') }),
            el('button', { type: 'button', className: 'secondary compact-btn', text: 'Udsæt 24t', onClick: () => action('snooze', { hours: 24 }) }),
            el('button', { type: 'button', className: 'ghost compact-btn', text: 'Følg op', onClick: () => prefillPrompt(`Lad os følge op på: ${item.title}`) }),
            el('button', { type: 'button', className: 'ghost compact-btn', text: 'Drop', onClick: () => action('drop') }),
          ),
        );
      });
      list.replaceChildren(...cards);
    }

    byId('pulse-toggle-btn')?.addEventListener('click', async () => {
      if (!getToken()) return;
      try {
        const nextEnabled = !(latestPulseState?.enabled === true);
        const res = await api('/api/pulse/configure', {
          method: 'POST',
          body: JSON.stringify({ enabled: nextEnabled, channels: { web: true, discord: true } }),
        });
        renderPulse(res?.pulse || null);
        toast(nextEnabled ? 'Astinus Pulse er aktiveret for Web og Discord.' : 'Astinus Pulse er sat på pause.');
      } catch (error) {
        toast(error.message || 'Kunne ikke ændre Pulse-status.');
      }
    });

    async function refreshGlance() {
      void refreshPulse();
      const grid = byId('glance-grid');
      if (!grid || !getToken()) return;

      const [transitRes, energyRes, healthRes, emailRes, receiptsRes] = await Promise.allSettled([
        loadTransitGlance(),
        api('/api/energy-weather'),
        api('/api/home-network-health'),
        api('/api/email-triage'),
        api('/api/receipts?expiringDays=30'),
      ]);

      grid.replaceChildren();

      // Card 1: Rejseplanen Emdrup St.
      const transit = transitRes.status === 'fulfilled' ? transitRes.value : null;
      const deps = transit?.departures || [];
      const transitCard = el('article', { className: 'glance-card' },
        el('div', { className: 'card-head' },
          el('span', { className: 'glance-title', text: transit?.stops?.[0]?.name || 'Emdrup St.' }),
          pill(deps.length ? 'green' : 'neutral', transit?.mode === 'movia' ? 'Afgange' : deps.length ? 'Live' : 'Ikke opsat'),
        ));
      if (deps.length) {
        const ul = el('ul', { className: 'clean-list' });
        for (const dep of deps.slice(0, 3)) {
          const delay = dep.label ? ' ' + dep.label + (dep.stale ? ' · Live forældet' : '') : dep.cancelled ? ' AFLYST' : dep.delayMinutes > 0 ? ` (+${dep.delayMinutes}m)` : '';
          ul.append(el('li', { className: 'small-text' },
            `${dep.line} → ${dep.direction} · `,
            el('strong', { text: `${dep.effectiveTime}${delay}` }),
          ));
        }
        transitCard.append(ul);
      } else {
        transitCard.append(el('p', { className: 'muted small-text', text: transit?.mode === 'movia' ? 'Ingen afgange i køreplanen.' : 'Rejseplanen mangler API-nøgle i .env.' }));
      }
      grid.append(transitCard);

      // Card 2: DMI Weather + DK2 Spot Prices
      const ew = energyRes.status === 'fulfilled' ? energyRes.value : null;
      const spot = ew?.spotPrices;
      const weather = ew?.weather;
      const ewCard = el('article', { className: 'glance-card' },
        el('div', { className: 'card-head' },
          el('span', { className: 'glance-title', text: 'Vejr & Elpris DK2' }),
          pill(spot?.level || 'neutral', spot?.available ? `${spot.current.priceDkkPerKwh} kr/kWh` : 'Ukendt'),
        ),
        el('p', {
          className: 'small-text',
          text: weather?.available
            ? `${weather.current.temperatureC} °C · ${weather.current.condition}`
            : (weather?.error || 'Vejrdata ikke tilgængelig'),
        }),
        el('p', {
          className: 'muted small-text',
          text: spot?.cheapestWindow
            ? `Billigste 3t: kl. ${spot.cheapestWindow.startHourDK.slice(11, 16)} (${spot.cheapestWindow.avgDkkPerKwh} kr)`
            : (weather?.commuteAdvice || spot?.error || 'Ingen elprisdata lige nu.'),
        }),
      );
      grid.append(ewCard);

      // Card 3: Home & Network overall lamp
      const health = healthRes.status === 'fulfilled' ? healthRes.value : null;
      const overall = health?.overall || 'unknown';
      const homeCard = el('article', {
        className: 'glance-card interactive',
        tabindex: '0',
        role: 'button',
        'aria-label': 'Åbn Hjem og Netværk',
        onClick: () => navigate('home-network'),
        onKeydown: event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            navigate('home-network');
          }
        },
      },
        el('div', { className: 'card-head' },
          el('span', { className: 'glance-title', text: 'Hjem & Netværk' }),
          pill(overall === 'unknown' ? 'neutral' : overall, STATUS_LABELS[overall] || 'Ukendt'),
        ),
        el('p', {
          className: 'small-text',
          text: health?.configured
            ? `Grøn: ${health.counts?.green || 0} · Gul: ${health.counts?.yellow || 0} · Rød: ${health.counts?.red || 0}`
            : 'LAN-agent ikke forbundet',
        }),
        el('p', { className: 'muted small-text', text: 'Klik for trafiklys-overblik →' }),
      );
      grid.append(homeCard);

      // Card 4: Active Parcels / Bills + Expiring Warranties
      const email = emailRes.status === 'fulfilled' ? emailRes.value : null;
      const parcels = email?.parcels || [];
      const bills = email?.bills || [];
      const expiring = receiptsRes.status === 'fulfilled' ? (receiptsRes.value.receipts || []) : [];
      const totalItems = parcels.length + bills.length;
      const parcelLevel = bills.length > 0 || expiring.length > 0 ? 'yellow' : (email?.configured || totalItems > 0 ? 'green' : 'neutral');
      const parcelBadge = totalItems > 0
        ? `${parcels.length} pakker · ${bills.length} regn.`
        : expiring.length > 0
          ? `${expiring.length} garanti udløber`
          : (email?.configured ? 'Alt OK' : 'Ikke opsat');
      const parcelSummary = totalItems > 0
        ? [...parcels.slice(0, 1).map(p => `Pakke: ${p.carrier || p.subject || 'På vej'}`),
          ...bills.slice(0, 1).map(b => `Regning: ${b.vendor || b.subject || 'Afventer'}`)].join(' · ')
        : expiring.length > 0
          ? `Udløber snart: ${expiring[0].itemTitle} (${expiring[0].merchant})`
          : 'Ingen aktive pakker, regninger eller udløbende garantier.';

      const parcelCard = el('article', {
        className: 'glance-card interactive',
        tabindex: '0',
        role: 'button',
        'aria-label': 'Åbn Kvitteringer og Garanti',
        onClick: () => navigate('food', { tab: 'receipts' }),
        onKeydown: event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            navigate('food', { tab: 'receipts' });
          }
        },
      },
        el('div', { className: 'card-head' },
          el('span', { className: 'glance-title', text: 'Pakker & Regninger' }),
          pill(parcelLevel, parcelBadge),
        ),
        el('p', { className: 'muted small-text', text: parcelSummary }),
      );
      grid.append(parcelCard);
    }

    // Inline one-click Approval Cards
    let latestApprovalRefresh = 0;
    let inboxRows = [];
    let inboxAvailable = false;
    let inboxSignature;
    let activeFilter = 'all';
    const expanded = new Set();
    const inboxFilter = byId('inbox-filter');
    const formatDate = at => Number.isFinite(Date.parse(at))
      ? new Date(at).toLocaleString('da-DK', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }) : '';

    function renderInbox() {
      const host = byId('inbox-items');
      const list = byId('approvals-list');
      if (!host || !list) return;
      const filter = activeFilter;
      inboxFilter?.querySelectorAll('[data-inbox]').forEach(button =>
        button.setAttribute('aria-pressed', String(button.dataset.inbox === filter)));
      list.classList.toggle('hidden', !['all', 'actions'].includes(filter));
      const signature = JSON.stringify([filter, inboxRows, inboxAvailable, list.childElementCount]);
      if (signature === inboxSignature) return;
      inboxSignature = signature;
      if (filter === 'actions') {
        host.textContent = list.childElementCount ? '' : 'Intet kræver din handling lige nu.';
        return;
      }
      if (!inboxAvailable) {
        host.textContent = 'Beskeder kunne ikke hentes. Prøv at opdatere indbakken.';
        return;
      }
      const rows = inboxRows.filter(item => filter === 'all' || (filter === 'read' && item.read)
        || (filter === 'unread' && !item.read) || (filter === 'briefings' && item.kind === 'daily-briefing'));
      host.replaceChildren(...rows.map(item => {
        const button = item.read ? null : el('button', { type: 'button', className: 'secondary compact-btn',
          text: 'Markér som læst', onClick: async () => {
            button.disabled = true;
            try {
              await api('/api/inbox/' + encodeURIComponent(item.id) + '/read', { method: 'POST', body: '{}' });
              await refreshApprovals();
            } catch (error) { toast(error.message); }
            finally { button.disabled = false; }
          } });
        const body = el('div', { className: expanded.has(item.id) ? '' : 'hidden' },
          el('p', { className: 'inbox-copy', text: item.text || '' }), button);
        const title = el('button', { type: 'button', className: 'ghost inbox-title',
          'aria-expanded': String(expanded.has(item.id)),
          text: (item.read ? '' : 'Ulæst · ') + item.title + ' · ' + formatDate(item.at),
          onClick: () => {
            if (expanded.has(item.id)) expanded.delete(item.id);
            else expanded.add(item.id);
            body.classList.toggle('hidden', !expanded.has(item.id));
            title.setAttribute('aria-expanded', String(expanded.has(item.id)));
          } });
        return el('article', { className: 'approval-item' }, title, body);
      }));
      if (!rows.length && !(filter === 'all' && list.childElementCount)) host.textContent = 'Ingen beskeder i denne visning.';
    }
    inboxFilter?.addEventListener('click', event => {
      if (!event.target.dataset.inbox) return;
      activeFilter = event.target.dataset.inbox;
      renderInbox();
    });
    byId('briefing-toggle')?.addEventListener('click', event => {
      const hidden = byId('briefing-controls').classList.toggle('hidden');
      event.currentTarget.setAttribute('aria-expanded', String(!hidden));
    });
    byId('approvals-panel')?.addEventListener('toggle', event => {
      if (!event.currentTarget.open && inboxFilter) {
        activeFilter = 'all';
        renderInbox();
      }
    });
    byId('inbox-refresh')?.addEventListener('click', () => refreshApprovals().catch(error => toast(error.message)));

    async function refreshApprovals() {
      const refreshId = ++latestApprovalRefresh;
      const list = byId('approvals-list');
      if (!list || !getToken()) return;

      const [secRes, grocRes, devRes, discordRes, overview, history, cases] = await Promise.allSettled([
        api('/api/secretary'),
        api('/api/grocery/status'),
        api('/api/self-development'),
        api('/api/discord/settings'),
        api('/api/approvals/summary'),
        api('/api/approvals/history'),
        api('/api/follow-ups'),
      ]);

      const cards = [];

      // 1. Secretary pending approvals
      const secApprovals = secRes.status === 'fulfilled'
        ? (secRes.value.approvals || []).filter(item => item.status === 'pending' && !item.expired && (item.expiresAt == null || Date.parse(item.expiresAt) > Date.now()))
        : [];
      for (const item of secApprovals) {
        cards.push(el('article', { className: 'approval-item' },
          el('div', { className: 'card-head' },
            pill('yellow', 'Forslag'),
            el('span', { className: 'muted small-text', text: 'Aldrig automatisk betaling' }),
          ),
          el('strong', { text: item.title || item.summary || 'Afventende godkendelse' }),
          (item.description || item.detail) ? el('p', { className: 'muted small-text', text: item.description || item.detail }) : null,
          el('div', { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'primary compact-btn',
              text: 'Godkend',
              onClick: async () => {
                try {
                  await api(`/api/approvals/${encodeURIComponent(item.id)}/decision`, {
                    method: 'POST',
                    body: JSON.stringify({ decision: 'approve' }),
                  });
                  toast('Godkendelse registreret.');
                  refreshApprovals();
                } catch (error) { toast(error.message); }
              },
            }),
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Afvis',
              onClick: async () => {
                try {
                  await api(`/api/approvals/${encodeURIComponent(item.id)}/decision`, {
                    method: 'POST',
                    body: JSON.stringify({ decision: 'reject' }),
                  });
                  toast('Forslag afvist.');
                  refreshApprovals();
                } catch (error) { toast(error.message); }
              },
            }),
          ),
        ));
      }

      // 2. Pending HandleMCP grocery cart proposals
      const grocProposals = grocRes.status === 'fulfilled'
        ? (grocRes.value.proposals || []).filter(p => p.status === 'pending')
        : [];
      for (const p of grocProposals) {
        cards.push(el('article', { className: 'approval-item' },
          el('div', { className: 'card-head' },
            pill('yellow', 'Indkøb'),
            el('span', { className: 'muted small-text', text: 'Aldrig automatisk betaling' }),
          ),
          el('strong', { text: `${p.storeLabel || p.store}: ${(p.additions || []).length} varer` }),
          el('p', { className: 'muted small-text', text: (p.additions || []).map(a => a.add + ' × ' + a.name + (Number.isFinite(a.priceDkk) ? ' à ' + a.priceDkk.toLocaleString('da-DK') + ' kr.' : ' · pris ukendt')).join(' · ') + '. Du betaler selv hos butikken. Afvis for at lukke forslaget.' }),
          el('div', { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'primary compact-btn',
              text: 'Fyld kurv (uden betaling)',
              onClick: async () => {
                try {
                  const result = await api(`/api/grocery/proposals/${encodeURIComponent(p.id)}/approve`, {
                    method: 'POST',
                    body: JSON.stringify({ approvedByOwner: true, expectedRevision: p.revision }),
                  });
                  toast(result?.proposal?.status === 'completed' ? 'Kurven er opdateret. Du betaler selv.' : 'Kontrollér kurven hos butikken. Opdateringen er ikke fuldt bekræftet.');
                  refreshApprovals();
                } catch (error) { toast(error.message); }
              },
            }),
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Afvis',
              onClick: async () => {
                try {
                  await api(`/api/grocery/proposals/${encodeURIComponent(p.id)}/decline`, {
                    method: 'POST',
                    body: JSON.stringify({ expectedRevision: p.revision }),
                  });
                  toast('Kurvforslag afvist.');
                  refreshApprovals();
                } catch (error) { toast(error.message); }
              },
            }),
          ),
        ));
      }

      // 3. Self-development / PR status (read-only status; M18.4 auto-approve is hard-off)
      const devItems = devRes.status === 'fulfilled'
        ? (devRes.value.proposals || devRes.value.jobs || []).filter(j => ['pending', 'ready', 'draft_pr'].includes(j.status))
        : [];
      for (const job of devItems.slice(0, 3)) {
        cards.push(el('article', { className: 'approval-item' },
          el('div', { className: 'card-head' },
            pill('neutral', 'PR / Dev'),
            el('span', { className: 'muted small-text', text: 'Manuel gennemgang kræves' }),
          ),
          el('strong', { text: job.title || job.summary || job.id }),
          job.status === 'draft_pr' && /^https:\/\/github\.com\/christopherpedersendk-web\/jarvis-personal-assistant\/pull\/\d+$/.test(job.prUrl)
            ? el('a', { href: job.prUrl, text: 'Gennemgå ændringer på GitHub', target: '_blank', rel: 'noopener noreferrer' })
            : el('p', { className: 'muted small-text', text: `Status: ${job.status}` }),
        ));
      }

      if (!getToken() || refreshId !== latestApprovalRefresh) return;
      const discord = discordRes.value;
      const summary = overview.status === 'fulfilled' ? overview.value : null;
      const decisions = summary?.total ?? (secApprovals.length + grocProposals.length + devItems.length);
      for (const [key, title, view, target] of [
        ['mcp', 'MCP', 'agents', 'mcp-approvals-list'],
        ['playbook', 'Playbooks', 'agents', 'playbooks-list'],
        ['email', 'Mail', 'agents', 'email-accounts-status'],
        ['calendar', 'Kalender', 'agents', 'calendar-proposals-list'],
        ['energy', 'Elforslag', 'home-network', 'household-elspot-proposals'],
      ]) {
        if (!summary?.[key]) continue;
        cards.push(el('article', { className: 'approval-item' },
          el('strong', { text: title + ' · ' + summary[key] + ' afventer' }),
          el('button', { type: 'button', className: 'secondary compact-btn', text: 'Gennemgå ' + title.toLowerCase(),
            onClick: () => {
              navigate(view, view === 'agents' ? { tab: key === 'playbook' ? 'overview' : 'integrations' } : {});
              requestAnimationFrame(() => byId(target)?.scrollIntoView?.({ block: 'center' }));
            } })));
      }
      const outcomes = grocRes.value?.proposals || [];
      const uncertain = outcomes.filter(p => ['unknown', 'partial'].includes(p.status));
      for (const p of uncertain) {
        cards.push(el('article', {className: 'approval-item'},
          el('strong', {text: p.storeLabel || p.store}),
          el('p', {text: 'Kurvopdateringen er ikke bekræftet. Kontrollér kurven hos butikken, før du opretter et nyt forslag.'})));
      }
      const discordLabels = {error: 'Discord er afbrudt', disconnected: 'Discord er afbrudt',
        reconnecting: 'Discord genopretter forbindelsen', paused: 'Discord er sat på pause'};
      const discordLabel = discord?.enabled && discordLabels[discord.status];
      if (discordLabel) {
        cards.push(el('article', {className:'approval-item'},
          el('p', {text: discordLabel + '. Du kan fortsætte her.'}),
          el('button', {type:'button', className:'secondary compact-btn', text:'Se forbindelse', onClick:() => navigate('agents')})));
      }
      const incomplete = [secRes, grocRes, devRes, discordRes, overview].some(result => result.status === 'rejected');
      if (incomplete) cards.push(el('p', {text: 'Status kunne ikke hentes. Prøv igen om lidt.'}));
      const label = incomplete ? 'Status kunne ikke hentes' : decisions ? decisions + ' afventer dit svar'
        : uncertain.length ? 'Kontrollér kurven' : discordLabel || 'Klar';
      list.replaceChildren(...cards);
      inboxAvailable = secRes.status === 'fulfilled' && Array.isArray(secRes.value.inbox);
      inboxRows = inboxAvailable ? secRes.value.inbox : [];
      const unread = inboxRows.filter(item => !item.read).length;
      byId('attention-label').textContent = ['Indbakke', unread ? unread + ' ulæste' : '', cards.length ? label : ''].filter(Boolean).join(' · ');
      renderInbox();
      const statusPill = byId('astinus-status-pill');
      if (statusPill) {
        const pending = cards.length > 0;
        statusPill.className = `pill ${pending ? 'pill-yellow' : 'pill-green'} mono-data`;
        statusPill.replaceChildren(
          el('span', { className: `status-dot ${pending ? 'dot-yellow' : 'dot-green'}`, 'aria-hidden': 'true' }),
          el('span', { text: label }),
        );
      }

      const log = byId('decision-items');
      const decisionsData = history.value;
      const rows = [...(decisionsData?.pending || []), ...(decisionsData?.receipts || [])];
      // The cart endpoint may be newer than the history snapshot, or history may be offline.
      for (const cart of uncertain) {
        const id = cart.id ? 'grocery:' + cart.id : '';
        const index = id ? rows.findIndex(row => row.id === id) : -1;
        if (index >= 0 && rows[index].status !== 'pending' && rows[index].status !== 'applying') continue;
        const fallback = { id, label: cart.storeLabel || cart.store || 'Indkøb', channel: cart.decisionChannel,
          at: cart.approvedAt, status: cart.status,
          result: cart.status === 'unknown' ? 'Ukendt udfald – kontrollér kurven' : 'Delvist opdateret – kontrollér kurven' };
        if (index === -1) rows.push(fallback);
        else rows[index] = fallback;
      }
      byId('decision-log').classList.toggle('hidden', !rows.length && history.status === 'fulfilled');
      const channel = { web: 'web', discord: 'Discord', automatic: 'automatisk' };
      log.replaceChildren(...rows.map(row => {
        const when = row.status === 'pending'
          ? row.expiresAt ? 'Udløber ' + formatDate(row.expiresAt) : 'Ingen tidsfrist'
          : formatDate(row.at);
        return el('article', { className: 'approval-item' },
          el('strong', { text: [row.label, row.title, row.result].filter(Boolean).join(' · ') }),
          el('p', { className: 'small-text', text: [when, channel[row.channel], row.id].filter(Boolean).join(' · ') }));
      }));
      if (history.status === 'rejected') log.append(el('p', { text: 'Historikken er ufuldstændig. Opdater indbakken.' }));
      renderCommitments(cases.value);
    }

    const commitments = byId('commitment-list');
    const caseResult = byId('commitment-result');
    let caseBusy = false;
    let caseSignature;
    async function changeCase(path, method, data, message) {
      if (caseBusy || !getToken()) return;
      const epoch = sessionEpoch;
      caseBusy = true;
      byId('commitment-save').disabled = true;
      try {
        await api(path, { method, body: JSON.stringify(data) });
        if (epoch !== sessionEpoch) return;
        caseResult.textContent = message;
        if (method === 'POST') byId('commitment-form').reset();
      } catch (error) {
        if (epoch === sessionEpoch) caseResult.textContent = error.message;
      } finally {
        if (epoch === sessionEpoch) {
          caseBusy = false;
          byId('commitment-save').disabled = false;
          await refreshApprovals();
        }
      }
    }
    byId('commitment-label')?.addEventListener('click', event => {
      const closed = byId('commitments').classList.toggle('hidden');
      event.currentTarget.setAttribute('aria-expanded', String(!closed));
      if (!closed) refreshApprovals();
    });
    byId('commitment-refresh')?.addEventListener('click', refreshApprovals);
    byId('commitment-form')?.addEventListener('submit', event => {
      event.preventDefault();
      const awaiting = byId('commitment-title').value.trim();
      const time = new Date(byId('commitment-time').value);
      if (!awaiting || !(time.getTime() > Date.now())) {
        caseResult.textContent = 'Angiv en beskrivelse og et tidspunkt i fremtiden.';
        return;
      }
      changeCase('/api/follow-ups', 'POST', {
        awaiting, nextCheckAt: time.toISOString(), stopCondition: 'Afslut eller afvis',
        source: { kind: 'owner', id: 'web' }, reminderEnabled: true, discordReminder: byId('commitment-dm').checked,
      }, 'Opfølgningen er oprettet.');
    });
    function renderCommitments(data) {
      if (!commitments) return;
      if (!Array.isArray(data?.cases)) {
        caseSignature = null;
        commitments.textContent = 'Kunne ikke hente opfølgninger. Prøv igen.';
        return;
      }
      const open = data.cases.filter(row => row.status === 'open');
      const due = new Set((data.due || []).map(row => row.id));
      const signature = JSON.stringify([open, [...due], data.remindersEnabled, data.discordEnabled]);
      if (caseSignature === signature) return;
      caseSignature = signature;
      byId('commitment-label').textContent = 'Opfølgninger · ' + open.length + ' åbne' + (due.size ? ' · ' + due.size + ' nu' : '');
      commitments.replaceChildren(...open.map(row => {
        const button = (text, action, changes = () => ({})) => el('button', {
          type: 'button', className: 'secondary compact-btn', text,
          onClick: () => changeCase('/api/follow-ups/' + encodeURIComponent(row.id), 'PATCH',
            { expectedRevision: row.revision, action, ...changes() }, text + ' · gemt'),
        });
        const status = !row.reminderEnabled ? 'Påmindelse slået fra' : row.remindedFor === row.nextCheckAt
          ? 'Gemt i indbakken' : !data.remindersEnabled ? 'Påmindelser på pause' : 'Påmindelse aktiv';
        return el('article', { className: 'approval-item' },
          el('strong', { text: row.awaiting }),
          el('p', { className: 'small-text', text: row.id.slice(0, 8) + '-' + row.revision + ' · ' + row.stopCondition }),
          el('p', { text: [due.has(row.id) ? 'Forfalden' : '', formatDate(row.nextCheckAt), status,
            row.discordReminder && !data.discordEnabled ? 'Discord er slået fra' : ''].filter(Boolean).join(' · ') }),
          el('div', { className: 'row-actions' },
            button('Udsæt 24 t', 'snooze', () => ({ nextCheckAt: new Date(Math.max(Date.now(), Date.parse(row.nextCheckAt)) + 86400000).toISOString() })),
            button('Afslut', 'complete'), button('Afvis', 'cancel'),
            button(row.reminderEnabled ? 'Slå fra' : 'Påmind mig', 'reminders', () => ({ reminderEnabled: !row.reminderEnabled })),
            row.reminderEnabled ? button(row.discordReminder ? 'Fjern Discord' : 'Tilføj Discord', 'reminders',
              () => ({ reminderEnabled: true, discordReminder: !row.discordReminder })) : null));
      }));
      if (!open.length) commitments.textContent = 'Ingen åbne opfølgninger.';
    }

    let planDirty = false;
    let savingPlan = false;
    let planRevision = null;
    let briefingRequest = 0;
    let sessionEpoch = 0;
    const plan = byId('briefing-plan');
    const fields = ['briefing-enabled', 'briefing-morning', 'briefing-evening', 'briefing-save'].map(byId);
    const planResult = byId('briefing-result');
    const lockPlan = locked => fields.forEach(field => { if (field) field.disabled = locked; });
    function describeDelivery(delivery) {
      return describeDeliveryChannels(delivery);
    }

    function openRecoveryTarget(target) {
      if (target === 'inbox') {
        const panel = byId('approvals-panel');
        if (panel) {
          panel.open = true;
          panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        }
      } else if (target === 'agents-integrations') {
        navigate('agents', { tab: 'integrations' });
      } else if (target === 'agents-security') {
        navigate('agents', { tab: 'security' });
      } else if (target === 'agents-settings') {
        navigate('agents', { tab: 'settings' });
      }
    }

    const RECOVERY_BUTTON_LABELS = Object.freeze({
      inbox: 'Åbn indbakken',
      'agents-integrations': 'Åbn Mail & Tjenester',
      'agents-security': 'Åbn Sikkerhed & Backup',
      'agents-settings': 'Åbn Indstillinger',
    });

    byId('briefing-overlap-btn')?.addEventListener('click', () => {
      navigate('agents', { tab: 'settings' });
    });

    function buildDeliveryHistoryCard(row, context) {
      const info = classifyDeliveryRow(row, context);
      const modeLabel = row.mode === 'evening' ? 'Aften' : 'Morgen';
      const actionBtn = info.recoveryTarget
        ? el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          text: RECOVERY_BUTTON_LABELS[info.recoveryTarget] || 'Åbn indstillinger',
          onClick: () => openRecoveryTarget(info.recoveryTarget),
        })
        : null;

      return el('article', {
        className: `delivery-history-item outcome-${info.outcome}`,
        dataset: {
          deliveryOutcome: info.outcome,
          deliveryOverlap: String(info.hasWindowOverlap),
          deliveryRestarted: String(info.restarted),
        },
      },
        el('div', { className: 'card-head' },
          el('strong', { text: `${formatDate(row.at) || 'Tidspunkt ukendt'} · ${modeLabel}` }),
          el('div', { className: 'row-actions' },
            pill(info.pillLevel, info.label),
            info.restarted ? pill('yellow', 'Genstart') : null,
            info.hasWindowOverlap ? pill('yellow', 'Overlap i vindue') : null,
          ),
        ),
        el('span', { className: 'muted small-text', text: info.channelSummary }),
        el('span', { className: 'small-text', text: info.explanation }),
        el('div', { className: 'delivery-recovery-box' },
          el('span', { className: 'small-text' },
            el('strong', { text: 'Næste sikre skridt: ' }),
            info.recoveryAction,
          ),
          actionBtn ? el('div', { className: 'row-actions' }, actionBtn) : null,
        ),
      );
    }

    function showSchedule(schedule) {
      if (!schedule || !plan || planDirty || savingPlan) return;
      planRevision = schedule.revision;
      fields[0].checked = schedule.enabled;
      fields[1].value = schedule.morningTime;
      fields[2].value = schedule.eveningTime;
      lockPlan(false);
    }
    plan?.addEventListener('input', () => { planDirty = true; planResult.textContent = 'Ikke gemt'; });
    byId('briefing-reset')?.addEventListener('click', () => {
      if (savingPlan) return;
      planDirty = false;
      planRevision = null;
      lockPlan(true);
      planResult.textContent = '';
      refreshDailyBriefing();
    });
    plan?.addEventListener('submit', async event => {
      event.preventDefault();
      if (savingPlan || planRevision === null) return;
      const epoch = sessionEpoch;
      savingPlan = true;
      lockPlan(true);
      briefingRequest++;
      try {
        const { schedule } = await api('/api/briefing/daily/schedule', { method: 'POST', body: JSON.stringify({
          enabled: fields[0].checked, morningTime: fields[1].value, eveningTime: fields[2].value, revision: planRevision,
        }) });
        if (epoch !== sessionEpoch) return;
        planDirty = false;
        planRevision = schedule.revision;
        planResult.textContent = schedule.enabled ? 'Plan gemt. Automatisk levering er aktiv.' : 'Automatisk levering er slået fra.';
      } catch (error) {
        if (epoch === sessionEpoch) planResult.textContent = error.message;
      } finally {
        if (epoch === sessionEpoch) { savingPlan = false; lockPlan(false); briefingRequest++; }
      }
    });

    async function refreshDailyBriefing() {
      if (!getToken()) return;
      const request = ++briefingRequest;
      const bodyHost = byId('daily-briefing-body');
      const statusPill = byId('daily-briefing-pill');
      if (!bodyHost) return;
      try {
        const res = await api('/api/briefing/daily');
        if (request !== briefingRequest || !getToken()) return;
        showSchedule(res.schedule);
        byId('briefing-overlap')?.classList.toggle('hidden', !res.digestEnabled);
        const history = byId('briefing-history');
        const summaryEl = byId('briefing-history-summary');
        const deliveries = Array.isArray(res.deliveries) ? res.deliveries : [];
        if (summaryEl) {
          summaryEl.textContent = deliveries.length
            ? `${deliveries.length} seneste ${deliveries.length === 1 ? 'forsøg' : 'forsøg'}`
            : 'Ingen forsøg endnu';
        }
        if (history) {
          const ctx = {
            allRows: deliveries,
            digestEnabled: Boolean(res.digestEnabled),
            scheduleEnabled: Boolean(res.schedule?.enabled),
          };
          if (!deliveries.length) {
            history.replaceChildren(el('p', { className: 'muted small-text', text: 'Ingen leveringsforsøg endnu.' }));
          } else {
            history.replaceChildren(...deliveries.map(row => buildDeliveryHistoryCard(row, ctx)));
          }
        }
        if (statusPill) {
          statusPill.textContent = res?.mode === 'evening' ? 'Aften' : 'Morgen';
          statusPill.className = 'pill pill-green mono-data';
        }
        const sections = Array.isArray(res?.sections) ? res.sections : [];
        if (!sections.length) {
          bodyHost.replaceChildren(el('span', { className: 'muted small-text', text: 'Ingen briefing-data tilgængelig endnu.' }));
          return;
        }
        bodyHost.replaceChildren(...sections.map(sec => el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: sec.title || 'Overblik' }),
            el('span', { className: 'muted small-text', text: sec.summary || '' }),
          ),
        )));
      } catch {
        if (request !== briefingRequest) return;
        if (planResult && planRevision === null) planResult.textContent = 'Planen kunne ikke hentes. Prøv igen.';
        if (statusPill) {
          statusPill.textContent = 'Fejl';
          statusPill.className = 'pill pill-neutral mono-data';
        }
      }
    }

    byId('daily-briefing-refresh-btn')?.addEventListener('click', () => {
      refreshDailyBriefing().catch(() => {});
    });

    byId('daily-briefing-send-btn')?.addEventListener('click', async () => {
      const btn = byId('daily-briefing-send-btn');
      if (btn) btn.disabled = true;
      try {
        const { delivery } = await api('/api/briefing/daily/send', { method: 'POST', body: '{}' });
        toast(describeDelivery(delivery));
        await Promise.allSettled([refreshDailyBriefing(), refreshApprovals()]);
      } catch (err) {
        toast(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    function clearState() {
      sessionEpoch++;
      caseBusy = false;
      caseSignature = null;
      byId('commitment-form')?.reset();
      byId('commitments')?.classList.add('hidden');
      byId('commitment-label')?.setAttribute('aria-expanded', 'false');
      if (byId('commitment-save')) byId('commitment-save').disabled = false;
      if (caseResult) caseResult.textContent = '';
      if (commitments) commitments.replaceChildren();
      if (byId('commitment-label')) byId('commitment-label').textContent = 'Opfølgninger';
      briefingRequest++;
      latestApprovalRefresh++;
      planRevision = null;
      savingPlan = planDirty = false;
      plan?.reset();
      lockPlan(true);
      inboxSignature = null;
      inboxRows = [];
      inboxAvailable = false;
      activeFilter = 'all';
      expanded.clear();
      byId('briefing-controls')?.classList.add('hidden');
      byId('briefing-overlap')?.classList.add('hidden');
      byId('briefing-toggle')?.setAttribute('aria-expanded', 'false');
      if (byId('briefing-history-summary')) byId('briefing-history-summary').textContent = '';
      for (const id of ['inbox-items', 'briefing-history', 'briefing-result', 'decision-items']) byId(id)?.replaceChildren();
      if (byId('attention-label')) byId('attention-label').textContent = 'Indbakke';
      stopVoice();
      historySnapshot = { items: [], revision: null, total: 0, nextCursor: null };
      renderHistory([]);
      const status = byId('history-status');
      if (status) status.textContent = '';
      byId('glance-grid')?.replaceChildren();
      byId('approvals-list')?.replaceChildren();
      byId('pulse-items-list')?.replaceChildren();
      byId('pulse-context-row')?.replaceChildren();
      byId('daily-briefing-body')?.replaceChildren();
      for (const id of ['telemetry-net', 'telemetry-dk2', 'telemetry-pulse']) {
        const node = byId(id);
        if (node) { node.textContent = ''; node.classList.add('hidden'); }
      }
      latestPulseState = null;
    }

    function prefillPrompt(text) {
      const field = byId('message');
      if (!field) return;
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
    }

    return Object.freeze({
      acceptHistoryPage,
      renderAiReadiness,
      refreshGlance,
      refreshPulse: async () => {
        await Promise.allSettled([refreshPulse(), refreshDailyBriefing()]);
      },
      refreshDailyBriefing,
      refreshApprovals,
      stopVoice,
      clearState,
      prefillPrompt,
      isPrivateLocal: () => privateLocalMode,
    });
  }

  globalThis.JarvisCommandView = Object.freeze({ mount });
})();
