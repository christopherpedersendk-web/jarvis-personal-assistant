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

  function formatTransitDeparture(dep) {
    if (!dep || typeof dep !== 'object') return '';
    const time = String(dep.effectiveTime || '').trim();
    if (dep.cancelled) return `${time ? `${time} ` : ''}AFLYST`;
    if (dep.label) return `${time ? `${time} ` : ''}${dep.label}${dep.stale ? ' · Live forældet' : ''}`;
    const delay = Number(dep.delayMinutes) > 0 ? ` (+${Number(dep.delayMinutes)}m)` : '';
    const stale = dep.stale ? ' · Live forældet' : '';
    return `${time}${delay}${stale}`;
  }

  globalThis.JarvisToday = Object.freeze({ dayRange, calendarSummary, dateOf, agendaSource, formatTransitDeparture });

  const DECISION_CHANNELS = Object.freeze({
    web: 'Web',
    text: 'Web',
    discord: 'Discord',
    voice: 'Stemme',
    worker: 'Baggrund',
    automatic: 'Automatisk',
  });

  const PENDING_STATUSES = new Set(['pending', 'draft', 'ready', 'draft_pr']);
  const SUCCESS_STATUSES = new Set(['completed', 'approved', 'executed', 'sent', 'created']);
  const WARNING_STATUSES = new Set(['executing', 'applying', 'partial', 'completed_partial', 'unknown', 'undoing']);
  const EXPIRED_OR_FAILED_STATUSES = new Set(['expired', 'failed']);

  function normalizeTraceText(value) {
    return String(value || '')
      .normalize('NFKC')
      .toLocaleLowerCase('da-DK')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function channelLabel(channel) {
    return Object.hasOwn(DECISION_CHANNELS, channel) ? DECISION_CHANNELS[channel] : 'Ikke registreret';
  }

  function outcomePresentation(row) {
    const status = String(row?.status || '').toLowerCase();
    const result = String(row?.result || '').trim() || (status === 'pending' ? 'Afventer' : 'Behandlet');
    if (PENDING_STATUSES.has(status)) {
      return {
        level: 'yellow',
        status,
        result,
        unavailable: false,
        unavailableLabel: '',
      };
    }
    if (status === 'expired') {
      return {
        level: 'red',
        status,
        result,
        unavailable: true,
        unavailableLabel: 'Udløbet – handling utilgængelig',
      };
    }
    const level = EXPIRED_OR_FAILED_STATUSES.has(status)
      ? 'red'
      : WARNING_STATUSES.has(status)
        ? 'yellow'
        : SUCCESS_STATUSES.has(status)
          ? 'green'
          : 'neutral';
    return {
      level,
      status,
      result,
      unavailable: true,
      unavailableLabel: `Allerede behandlet · ${result}`,
    };
  }

  function rawDecisionId(id) {
    const str = String(id || '');
    const colon = str.indexOf(':');
    return colon >= 0 ? str.slice(colon + 1) : str;
  }

  function decisionRowKind(row) {
    if (row?.kind) return String(row.kind);
    const str = String(row?.id || '');
    const colon = str.indexOf(':');
    return colon > 0 ? str.slice(0, colon) : '';
  }

  function matchesDecisionId(row, candidateId, expectedKind = '') {
    const cleanId = String(candidateId || '').trim();
    if (!row || !cleanId) return false;
    if (row.id === cleanId) return true;
    const rawId = rawDecisionId(row.id).trim();
    if (!rawId || rawId !== cleanId) return false;
    if (!expectedKind) return true;
    const rowKind = decisionRowKind(row);
    return !rowKind || rowKind === expectedKind;
  }

  function linkDecisionToFollowUp(decisionRow, followUpCases = []) {
    if (!decisionRow || !Array.isArray(followUpCases) || !followUpCases.length) return null;
    const fullId = String(decisionRow.id || '').trim();
    const rawId = rawDecisionId(fullId).trim();
    const rowKind = decisionRowKind(decisionRow);
    if (!fullId && !rawId) return null;
    const openFirst = [...followUpCases].sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1));
    return openFirst.find(c => {
      if (!c) return false;
      if (fullId && c.source?.id === fullId) return true;
      if (!rawId) return false;
      if (c.id === rawId) return true;
      if (c.source?.id === rawId) {
        const srcKind = String(c.source?.kind || '').trim();
        return !srcKind || !rowKind || srcKind === rowKind;
      }
      return false;
    }) || null;
  }

  function linkInboxItem(item, decisionRows = [], followUpCases = []) {
    const rows = Array.isArray(decisionRows) ? decisionRows : [];
    const cases = Array.isArray(followUpCases) ? followUpCases : [];
    const taskId = String(item?.taskId || '').trim();
    const decisionId = String(item?.decisionId || '').trim();
    const approvalId = String(item?.approvalId || '').trim();
    const proposalId = String(item?.proposalId || '').trim();
    const sourceId = String(item?.source?.id || '').trim();
    const sourceKind = String(item?.source?.kind || '').trim();

    // Link strictly by durable IDs; never infer links from matching titles or body text.
    const followUp = (taskId && cases.find(c => c && c.id === taskId))
      || cases.find(c => c && (
        (decisionId && c.source?.id === decisionId)
        || (approvalId && c.source?.id === approvalId && (!c.source?.kind || c.source.kind === 'approval'))
        || (taskId && item?.kind !== 'commitment' && c.source?.id === taskId && (!c.source?.kind || !item?.kind || c.source.kind === item.kind))
      ))
      || null;

    const decision = (decisionId && rows.find(row => matchesDecisionId(row, decisionId)))
      || (approvalId && rows.find(row => matchesDecisionId(row, approvalId, 'approval')))
      || (proposalId && rows.find(row => matchesDecisionId(row, proposalId)))
      || (sourceId && rows.find(row => matchesDecisionId(row, sourceId, sourceKind)))
      || (taskId && item?.kind !== 'commitment' && rows.find(row => matchesDecisionId(row, taskId, item?.kind === 'approval' ? 'approval' : '')))
      || (followUp?.source?.id && rows.find(row => matchesDecisionId(row, followUp.source.id, String(followUp.source?.kind || ''))))
      || null;

    const originalRequest = decision
      ? [decision.label, decision.title || decision.id].filter(Boolean).join(' · ')
      : followUp
        ? followUp.awaiting
        : (item?.title || 'Indbakkebesked');

    const outcomeText = decision
      ? outcomePresentation(decision).result
      : followUp
        ? (followUp.status === 'open' ? 'Åben opfølgning' : followUp.status === 'completed' ? 'Afsluttet opfølgning' : 'Afvist opfølgning')
        : (item?.read ? 'Læst i indbakken' : 'Ulæst i indbakken');

    const channelText = decision?.channel
      ? channelLabel(decision.channel)
      : followUp
        ? (followUp.discordReminder ? 'Indbakke + Discord' : 'Indbakke')
        : 'Indbakke';

    const nextFollowUpAt = followUp?.status === 'open' ? (followUp.nextCheckAt || null) : null;

    return {
      originalRequest,
      decision,
      followUp,
      outcomeText,
      channelText,
      nextFollowUpAt,
    };
  }

  function matchesTraceQuery(fields, query) {
    const q = normalizeTraceText(query);
    if (!q) return true;
    const haystack = normalizeTraceText((Array.isArray(fields) ? fields : [fields]).filter(Boolean).join(' '));
    return q.split(' ').filter(Boolean).every(term => haystack.includes(term));
  }

  globalThis.JarvisDecisions = Object.freeze({
    channelLabel,
    outcomePresentation,
    linkDecisionToFollowUp,
    linkInboxItem,
    matchesTraceQuery,
  });

  // C28 / A10 Owner Action History helpers (strictly separates approved, recorded, unknown, and executed).
  const ACTION_ID_PATTERN = /^[a-z_]+:[A-Za-z0-9_-]{1,120}$/;
  const ACTION_KIND_LABELS = Object.freeze({
    approval: 'Forslag',
    grocery: 'Indkøb',
    calendar: 'Kalender',
    email_send: 'Mailafsendelse',
    email_sort: 'Mailsortering',
    mcp: 'MCP',
    playbook: 'Playbook',
    energy: 'Elforslag',
    development: 'Udvikling',
    journal: 'Journal',
  });
  const ACTION_ORIGIN_LABELS = Object.freeze({
    web: 'Web',
    text: 'Web',
    discord: 'Discord',
    voice: 'Stemme',
    worker: 'Baggrund',
  });

  function validateActionId(raw) {
    const clean = String(raw || '').trim();
    return ACTION_ID_PATTERN.test(clean) ? clean : '';
  }

  function actionKindLabel(kind) {
    return Object.hasOwn(ACTION_KIND_LABELS, kind) ? ACTION_KIND_LABELS[kind] : (String(kind || '').trim() || 'Handling');
  }

  function actionOriginLabel(origin) {
    return Object.hasOwn(ACTION_ORIGIN_LABELS, origin) ? ACTION_ORIGIN_LABELS[origin] : 'Ikke registreret';
  }

  function formatCopenhagenTime(iso) {
    if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return '';
    return new Date(iso).toLocaleString('da-DK', {
      timeZone: zone,
      dateStyle: 'short',
      timeStyle: 'short',
    });
  }

  function actionStagePresentation(action) {
    const stage = String(action?.stage || '').toLowerCase();
    const kind = String(action?.kind || '').toLowerCase();
    const result = String(action?.result || '').trim();
    if (stage === 'pending') {
      return {
        stage,
        level: 'yellow',
        badge: 'Afventer',
        result: result || 'Afventer godkendelse',
        guidance: 'Forslaget afventer din gennemgang. Brug den eksisterende godkendelsesvisning.',
        canReview: true,
        needsReconciliation: false,
      };
    }
    if (stage === 'approved') {
      return {
        stage,
        level: 'neutral',
        badge: 'Godkendt (kun beslutning)',
        result: result || 'Godkendt uden udførelse',
        guidance: 'Kun godkendelse er registreret — ikke bekræftet udførelse.',
        canReview: false,
        needsReconciliation: false,
      };
    }
    if (stage === 'executing' || stage === 'accepted') {
      return {
        stage,
        level: 'yellow',
        badge: stage === 'accepted' ? 'Accepteret · afventer bevis' : 'Under udførelse',
        result: result || (stage === 'accepted' ? 'Accepteret · afventer bevis' : 'Under udførelse'),
        guidance: 'Afventer bekræftet udfald. Opret ikke et nyt forsøg, før status er afklaret.',
        canReview: false,
        needsReconciliation: false,
      };
    }
    if (stage === 'executed') {
      return {
        stage,
        level: 'green',
        badge: 'Udført',
        result: result || 'Udført',
        guidance: kind === 'grocery'
          ? 'Kurv opdateret. En kurvopdatering er aldrig en betaling.'
          : 'Bekræftet udfald er registreret for dette handlings-ID.',
        canReview: false,
        needsReconciliation: false,
      };
    }
    if (['rejected', 'expired', 'superseded', 'undone'].includes(stage)) {
      const badgeMap = {
        rejected: 'Afvist',
        expired: 'Udløbet',
        superseded: 'Erstatter/forældet',
        undone: 'Fortrudt',
      };
      return {
        stage,
        level: stage === 'expired' ? 'red' : 'neutral',
        badge: badgeMap[stage],
        result: result || badgeMap[stage],
        guidance: 'Ingen afventende handling.',
        canReview: false,
        needsReconciliation: false,
      };
    }
    if (stage === 'stopped' || stage === 'failed') {
      return {
        stage,
        level: 'red',
        badge: stage === 'stopped' ? 'Stoppet' : 'Fejlede',
        result: result || (stage === 'stopped' ? 'Stoppet før udførelse' : 'Fejlede'),
        guidance: 'Ingen automatisk gentagelse. Gennemgå resultatet, før du opretter en ny handling.',
        canReview: false,
        needsReconciliation: false,
      };
    }
    if (stage === 'unknown' || stage === 'partial') {
      return {
        stage,
        level: 'red',
        badge: stage === 'partial' ? 'Delvist udført' : 'Ukendt udfald',
        result: result || (stage === 'partial' ? 'Delvist udført' : 'Ukendt udfald'),
        guidance: 'Kræver manuel kontrol eksternt før ny handling. Gentag ikke automatisk.',
        canReview: false,
        needsReconciliation: true,
      };
    }
    if (stage === 'recorded') {
      return {
        stage,
        level: 'neutral',
        badge: 'Kun registreret',
        result: result || 'Kun registreret i journalen',
        guidance: 'Journalopslag uden bevis for levering eller ekstern udførelse.',
        canReview: false,
        needsReconciliation: false,
      };
    }
    return {
      stage: stage || 'unknown',
      level: 'red',
      badge: 'Ukendt stadium',
      result: result || 'Ukendt udfald',
      guidance: 'Kræver manuel kontrol eksternt før ny handling.',
      canReview: false,
      needsReconciliation: true,
    };
  }

  function actionTimestamps(action) {
    const out = [];
    const created = formatCopenhagenTime(action?.createdAt);
    const decided = formatCopenhagenTime(action?.decidedAt);
    const finished = formatCopenhagenTime(action?.finishedAt);
    const expires = action?.stage === 'pending' ? formatCopenhagenTime(action?.expiresAt) : '';
    if (created) out.push({ key: 'createdAt', label: 'Oprettet', value: created });
    if (decided) out.push({ key: 'decidedAt', label: 'Besluttet', value: decided });
    if (finished) out.push({ key: 'finishedAt', label: 'Afsluttet', value: finished });
    if (expires) out.push({ key: 'expiresAt', label: 'Udløber', value: expires });
    if (!out.length) {
      const at = formatCopenhagenTime(action?.at);
      if (at) out.push({ key: 'at', label: 'Registreret', value: at });
    }
    return out;
  }

  function actionErrorMessage(error, { lookupId = '' } = {}) {
    const status = Number(error?.status || 0);
    if (status === 401 || status === 403) {
      return 'Log ind igen for at se handlingshistorikken.';
    }
    if (status === 404) {
      return lookupId
        ? 'Handlingen blev ikke fundet.'
        : 'Handlingshistorik på tværs af kanaler er ikke aktiveret på denne serverversion.';
    }
    return 'Kunne ikke kontakte serveren. Kontrollér netværket og prøv igen uden at gentage handlingen.';
  }

  globalThis.JarvisActionHistory = Object.freeze({
    ACTION_ID_PATTERN,
    validateActionId,
    kindLabel: actionKindLabel,
    originLabel: actionOriginLabel,
    decisionChannelLabel: channelLabel,
    formatCopenhagenTime,
    stagePresentation: actionStagePresentation,
    timestamps: actionTimestamps,
    errorMessage: actionErrorMessage,
  });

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

  function classifyDeliveryRow(row, { allRows = [], scheduleOverlap = null } = {}) {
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
    const hasScheduleOverlap = Array.isArray(scheduleOverlap)
      ? scheduleOverlap.some(item => item?.mode === row?.mode) : null;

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

    const webPanel = byId('web-workspace');
    const webUrl = byId('web-url'), webJs = byId('web-js'), webRead = byId('web-read');
    const webApprove = byId('web-approve'), webResult = byId('web-result');
    let webEpoch = 0, webSites = null, webReview = null;

    function resetWeb(clear = false, invalidate = true) {
      if (invalidate) webEpoch++;
      webReview = null;
      if (!webPanel) return;
      webRead.hidden = true;
      webResult.textContent = '';
      webApprove.hidden = true;
      if (clear) {
        webSites = null;
        webUrl.value = '';
        webJs.checked = false;
        byId('web-sites').replaceChildren();
        byId('web-dynamic').hidden = true;
        return;
      }
      let url;
      try { url = new URL(webUrl.value); } catch { return; }
      if (!webSites || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
          || webSites.origins.includes(url.origin)) return;
      webApprove.textContent = 'Godkend ' + url.origin;
      webApprove.hidden = false;
    }

    async function webAction(action, input) {
      const owner = getToken();
      if (!owner || webPanel.hidden) return;
      resetWeb();
      const sitesRequest = !action || action === '/sites';
      webUrl.disabled = webJs.disabled = byId('web-preview').disabled = webApprove.disabled = sitesRequest;
      const epoch = webEpoch;
      const current = () => epoch === webEpoch && owner === getToken() && !webPanel.hidden;
      webResult.textContent = 'Arbejder …';
      try {
        const data = await api('/api/browser' + action, input ? { method:'POST', body:JSON.stringify(input) } : {});
        if (!current()) return;
        if (action === '/preview') {
          webReview = data.intentId;
          webResult.textContent = data.url + ' · ' + data.effect + ' Bekræft inden to minutter.';
          webRead.hidden = false;
        } else if (action === '/read') {
          const { title, url, text, notice } = data.page;
          webResult.replaceChildren(...[title, url, notice, text].map(value => el('p', { text:value })));
        } else {
          webSites = { revision:data.revision, origins:data.origins };
          byId('web-dynamic').hidden = !data.capabilities.javascript;
          byId('web-sites').replaceChildren(...data.origins.map(site => el('button', {
            type:'button', className:'ghost compact-btn', text:'Fjern godkendelse af ' + site,
            onClick: () => changeSites(data.origins.filter(item => item !== site)),
          })));
          resetWeb(false, false);
        }
      } catch (error) {
        if (current()) webResult.textContent = error.message || 'Webarbejde mislykkedes. Luk og åbn panelet igen.';
      } finally {
        if (sitesRequest && current()) webUrl.disabled = webJs.disabled = byId('web-preview').disabled = webApprove.disabled = false;
      }
    }
    function changeSites(origins) {
      return webAction('/sites', { origins, expectedRevision:webSites.revision });
    }
    byId('web-toggle')?.addEventListener('click', () => {
      webPanel.hidden = !webPanel.hidden;
      byId('web-toggle').setAttribute('aria-expanded', String(!webPanel.hidden));
      if (webPanel.hidden) resetWeb(true);
      else webAction('');
    });
    webUrl?.addEventListener('input', () => resetWeb());
    webJs?.addEventListener('change', () => resetWeb());
    webApprove?.addEventListener('click', () => changeSites([...webSites.origins, new URL(webUrl.value).origin]));
    byId('web-preview')?.addEventListener('click', () => webAction('/preview', {url:webUrl.value, javascript:webJs.checked}));
    webRead?.addEventListener('click', () => {
      if (webReview) webAction('/read', {intentId:webReview});
    });

    let planRequest = 0;
    const plans = byId('research-plans');
    const planList = byId('research-plan-list');
    async function refreshPlans(path, input) {
      const owner = getToken(), request = ++planRequest;
      if (!owner || !planList) return;
      const current = () => owner === getToken() && request === planRequest;
      planList.textContent = 'Henter …';
      try {
        if (input) {
          await api(path, { method: 'POST', body: JSON.stringify(input) });
          if (!current()) return;
          if (path === '/api/tasks') byId('plan-create').reset();
        }
        const { tasks } = await api('/api/tasks');
        if (!current()) return;
        const items = tasks.filter(task => task.plan);
        planList.textContent = items.length ? '' : 'Ingen planer endnu.';
        for (const task of items) {
          const { steps, index, pendingRunId, accepted } = task.plan;
          const card = document.createElement('article');
          card.className = 'card stack-sm';
          const line = (tag, text) => {
            const node = document.createElement(tag);
            node.textContent = text;
            card.append(node);
            return node;
          };
          line('h3', task.title + ' · ' + index + '/' + steps.length + ' godkendt');
          line('p', task.prompt);
          steps.forEach((s, i) => {
            line(i === index ? 'strong' : 'p', (i + 1) + '. ' + s);
            const id = accepted[i]?.runId || (index === i && pendingRunId);
            const result = task.runs.find(r => r.id === id);
            if (result) line('p', result.result).style.whiteSpace = 'pre-wrap';
          });
          const button = (label, action, endpoint = 'step') => {
            const btn = line('button', label);
            btn.type = 'button';
            btn.onclick = () => refreshPlans('/api/tasks/' + encodeURIComponent(task.id) + '/' + endpoint,
              { action, expectedRevision: task.revision, runId: pendingRunId });
          };
          if (pendingRunId) button('Godkend resultat uden at starte næste trin', 'accept');
          else if (['scheduled', 'queued'].includes(task.status)) button('Sæt i kø på pause', 'pause', 'action');
          else if (task.status === 'running') line('p', 'Arbejder … Hent resultater igen om lidt.');
          else if (task.status !== 'completed') {
            if (task.lastErrorKind === 'unknown' && !task.responseId) line('p', 'Uafklaret udfald. Undersøg hos udbyderen før en ny plan.');
            else {
              if (task.status === 'failed') line('p', 'Trinnet mislykkedes.');
              button(task.responseId ? 'Hent eksisterende svar' : 'Start kun trin ' + (index + 1), 'start');
            }
          }
          if (task.status !== 'running') button('Arkivér plan', 'archive', 'action');
          planList.append(card);
        }
      } catch {
        if (current()) planList.textContent = 'Kontrollér indhold og status. Hent planerne igen før et nyt forsøg.';
      }
    }
    byId('plan-toggle')?.addEventListener('click', () => {
      plans.hidden = !plans.hidden;
      byId('plan-toggle').setAttribute('aria-expanded', String(!plans.hidden));
      if (!plans.hidden) refreshPlans();
    });
    byId('plan-refresh')?.addEventListener('click', () => refreshPlans());
    byId('plan-create')?.addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget, data = new FormData(form);
      const submit = form.querySelector('button');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await refreshPlans('/api/tasks', { title: data.get('title'), prompt: data.get('prompt'),
          category: 'research', activation: 'paused', steps: data.get('steps').split(/\r?\n/).filter(s => s.trim()) });
      } finally { submit.disabled = false; }
    });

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
      if (lastServerLocalOnly || privateLocalMode || !speakRepliesEnabled || typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance !== 'function') return;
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
    let lastAiReady = false;
    let lastServerLocalOnly = false;
    let lastIsolatedWeb = false;
    let lastOllamaConfigured = null;
    let privacyEpoch = 0;
    try { privateLocalMode = localStorage.getItem('astinus_chat_private_local') === '1'; } catch { /* ignore */ }
    function syncPrivateToggleUi() {
      const btn = byId('chat-private-toggle');
      if (!btn) return;
      btn.disabled = lastServerLocalOnly;
      if (lastServerLocalOnly) {
        btn.textContent = 'Privat (Lokal): påkrævet af serveren';
        btn.setAttribute('aria-pressed', 'true');
        btn.className = 'primary compact-btn';
        return;
      }
      btn.setAttribute('aria-pressed', privateLocalMode ? 'true' : 'false');
      btn.textContent = privateLocalMode ? 'Privat (Lokal): til' : 'Privat (Lokal): fra';
      btn.className = `${privateLocalMode ? 'primary' : 'ghost'} compact-btn`;
    }
    syncPrivateToggleUi();
    byId('chat-private-toggle')?.addEventListener('click', () => {
      if (lastServerLocalOnly) return;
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
      renderAiReadiness(lastAiReady, { localOnly: lastServerLocalOnly, ollamaConfigured: lastOllamaConfigured });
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

    function renderAiReadiness(aiReady, { localOnly = false, isolatedWeb = lastIsolatedWeb, ollamaConfigured = null } = {}) {
      lastAiReady = Boolean(aiReady);
      lastServerLocalOnly = Boolean(localOnly);
      lastIsolatedWeb = Boolean(isolatedWeb);
      syncPrivateToggleUi();
      lastOllamaConfigured = ollamaConfigured;
      const banner = byId('chat-readiness');
      if (!banner) return;
      if (privateLocalMode || lastServerLocalOnly) {
        banner.classList.remove('hidden');
        const msg = lastServerLocalOnly && ollamaConfigured === false
          ? 'Lokal tilstand er aktiv, men Ollama er ikke sat op endnu (ingen sky-kald; brug !dagsplan eller opsæt lokal AI). '
          : 'Privat lokal tilstand er aktiv: beskeder sendes kun til lokal Ollama (ingen sky-kald, ingen eksterne værktøjer eller afsendelser). ';
        banner.replaceChildren(
          el('span', { text: msg }),
          el('a', {
            href: '?view=agents#ai-setup',
            text: 'Se lokal AI-status',
            onClick: event => {
              event.preventDefault();
              navigate('agents', { tab: 'settings' });
            },
          }),
        );
        return;
      }
      if (lastIsolatedWeb && lastAiReady) {
        banner.classList.remove('hidden');
        banner.textContent = 'Mail behandles kun lokalt. Chat kan sende din besked og tilladte værktøjsresultater til modellen. Mail og samtalehistorik holdes ude.';
        return;
      }
      banner.classList.toggle('hidden', lastAiReady);
      if (lastAiReady) {
        banner.replaceChildren();
        return;
      }
      banner.replaceChildren(
        el('span', { text: 'Samtalen er ikke klar. Serverens OpenAI API-nøgle mangler. Brug Privat (Lokal) med Ollama eller !dagsplan. ' }),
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
      if (privateLocalMode || lastServerLocalOnly) return toast('Cloudstemme er deaktiveret i privat tilstand.');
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
      if (privateLocalMode || lastServerLocalOnly) return toast('Talenoter kræver ekstern transskription og er slået fra i privat tilstand.');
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
          ul.append(el('li', { className: 'small-text' },
            `${dep.line} → ${dep.direction} · `,
            el('strong', { text: formatTransitDeparture(dep) }),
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

    // Inline one-click Approval Cards & Decision/Follow-up Trace (A3)
    let latestApprovalRefresh = 0;
    let inboxRows = [];
    let inboxAvailable = false;
    let inboxSignature;
    let activeFilter = 'all';
    let inboxSearchQuery = '';
    let decisionRowsCache = [];
    let followUpCasesCache = [];
    let decisionHistoryRejected = false;
    let pendingInboxFocus = null;
    let pendingCommitmentFocus = null;
    const expanded = new Set();
    const inboxFilter = byId('inbox-filter');
    const formatDate = at => Number.isFinite(Date.parse(at))
      ? new Date(at).toLocaleString('da-DK', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }) : '';

    function setInboxStatus(message) {
      const line = byId('inbox-status-line');
      if (line) line.textContent = String(message || '');
    }

    function jumpToDecision(decisionId) {
      if (!decisionId) return;
      const details = byId('decision-log');
      if (details) {
        details.classList.remove('hidden');
        details.open = true;
      }
      const target = byId('decision-items')?.querySelector?.(`[data-decision-id="${decisionId}"]`)
        || byId('inbox-decisions-panel')?.querySelector?.(`[data-decision-id="${decisionId}"]`);
      if (target) {
        target.setAttribute?.('tabindex', '-1');
        target.classList?.add('is-highlight');
        target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        target.focus?.();
        setTimeout(() => target.classList?.remove('is-highlight'), 3000);
      }
    }

    function jumpToFollowUp(followUpId) {
      if (!followUpId) return;
      const box = byId('commitments');
      const labelBtn = byId('commitment-label');
      if (box?.classList?.contains('hidden')) {
        box.classList.remove('hidden');
        labelBtn?.setAttribute?.('aria-expanded', 'true');
      }
      const target = byId('commitment-list')?.querySelector?.(`[data-commitment-card="${followUpId}"]`);
      if (target) {
        target.setAttribute?.('tabindex', '-1');
        target.classList?.add('is-highlight');
        target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        target.focus?.();
        setTimeout(() => target.classList?.remove('is-highlight'), 3000);
      }
    }

    function buildDecisionCard(row) {
      const outcome = outcomePresentation(row);
      const linkedCase = linkDecisionToFollowUp(row, followUpCasesCache);
      const when = row.status === 'pending'
        ? (row.expiresAt ? 'Udløber ' + formatDate(row.expiresAt) : 'Ingen tidsfrist')
        : formatDate(row.at);
      const chanText = channelLabel(row.channel);
      const nextFollowUpText = linkedCase
        ? (linkedCase.status === 'open'
          ? `Næste opfølgning: ${formatDate(linkedCase.nextCheckAt)} (${linkedCase.awaiting})`
          : `Opfølgning: ${linkedCase.status === 'completed' ? 'Afsluttet' : 'Afvist'}`)
        : 'Ingen åben opfølgning';

      const unavailableNode = outcome.unavailable
        ? el('button', {
          type: 'button',
          className: 'ghost compact-btn action-unavailable-btn',
          disabled: true,
          'aria-disabled': 'true',
          dataset: { unavailableAction: row.status },
          text: outcome.unavailableLabel,
        })
        : null;

      const followUpBtn = linkedCase && linkedCase.status === 'open'
        ? el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          text: 'Åbn opfølgning',
          onClick: () => jumpToFollowUp(linkedCase.id),
        })
        : null;

      return el('article', {
        className: `approval-item${outcome.unavailable ? ' is-unavailable' : ''}`,
        dataset: { decisionId: row.id || '', decisionStatus: row.status || '' },
      },
        el('div', { className: 'card-head' },
          el('strong', { text: [row.label, row.title, row.result].filter(Boolean).join(' · ') }),
          pill(outcome.level, outcome.result),
        ),
        el('div', { className: 'decision-meta-grid' },
          el('span', {}, 'Anmodning: ', el('span', { className: 'decision-meta-value', text: row.title || row.label || row.id || 'Ukendt' })),
          el('span', {}, 'Kanal: ', el('span', { className: 'decision-meta-value', text: chanText })),
          when ? el('span', {}, 'Tid: ', el('span', { className: 'decision-meta-value', text: when })) : null,
          el('span', {}, 'Opfølgning: ', el('span', { className: 'decision-meta-value', text: nextFollowUpText })),
          row.id ? el('span', { className: 'mono-data', text: row.id }) : null,
        ),
        (unavailableNode || followUpBtn)
          ? el('div', { className: 'row-actions' }, unavailableNode, followUpBtn)
          : null,
      );
    }

    function renderDecisionsPanel() {
      const panel = byId('inbox-decisions-panel');
      if (!panel) return;
      const showDecisions = activeFilter === 'decisions';
      panel.classList.toggle('hidden', !showDecisions);
      if (!showDecisions) return;
      const filtered = decisionRowsCache.filter(row => {
        const linkedCase = linkDecisionToFollowUp(row, followUpCasesCache);
        return matchesTraceQuery([
          row.label, row.title, row.result, row.id, channelLabel(row.channel), linkedCase?.awaiting,
        ], inboxSearchQuery);
      });
      if (!filtered.length) {
        panel.replaceChildren(el('p', {
          className: 'muted small-text',
          text: decisionRowsCache.length ? 'Ingen beslutninger matchede søgningen.' : 'Ingen beslutninger eller kvitteringer registreret endnu.',
        }));
      } else {
        panel.replaceChildren(...filtered.map(buildDecisionCard));
      }
      if (decisionHistoryRejected) {
        panel.append(el('p', { className: 'muted small-text', text: 'Historikken er ufuldstændig. Opdater indbakken.' }));
      }
    }

    function renderInbox() {
      const host = byId('inbox-items');
      const list = byId('approvals-list');
      const clearSearchBtn = byId('inbox-search-clear');
      if (!host || !list) return;
      const filter = activeFilter;
      if (clearSearchBtn) clearSearchBtn.classList.toggle('hidden', !inboxSearchQuery.trim());
      inboxFilter?.querySelectorAll?.('[data-inbox]')?.forEach?.(button =>
        button.setAttribute('aria-pressed', String(button.dataset.inbox === filter)));
      list.classList.toggle('hidden', !['all', 'actions'].includes(filter));
      renderDecisionsPanel();

      const signature = JSON.stringify([
        filter, inboxSearchQuery, inboxRows, inboxAvailable, list.childElementCount,
        decisionRowsCache.map(r => [r.id, r.status, r.result, r.channel]),
        followUpCasesCache.map(c => [c.id, c.status, c.nextCheckAt, c.revision]),
      ]);
      if (signature === inboxSignature && !pendingInboxFocus) return;
      inboxSignature = signature;

      if (filter === 'decisions') {
        host.replaceChildren();
        return;
      }
      if (filter === 'actions') {
        host.textContent = list.childElementCount ? '' : 'Intet kræver din handling lige nu.';
        return;
      }
      if (!inboxAvailable) {
        host.textContent = 'Beskeder kunne ikke hentes. Prøv at opdatere indbakken.';
        return;
      }

      const rows = inboxRows.filter(item => {
        const matchesTab = filter === 'all' || (filter === 'read' && item.read)
          || (filter === 'unread' && !item.read) || (filter === 'briefings' && item.kind === 'daily-briefing');
        if (!matchesTab) return false;
        if (!inboxSearchQuery.trim()) return true;
        const trace = linkInboxItem(item, decisionRowsCache, followUpCasesCache);
        return matchesTraceQuery([
          item.title, item.text, item.kind, trace.originalRequest, trace.outcomeText, trace.channelText,
          trace.decision?.id, trace.followUp?.awaiting,
        ], inboxSearchQuery);
      });

      host.replaceChildren(...rows.map((item, idx) => {
        const trace = linkInboxItem(item, decisionRowsCache, followUpCasesCache);
        const button = item.read ? null : el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          dataset: { inboxRead: item.id },
          text: 'Markér som læst',
          onClick: async () => {
            button.disabled = true;
            pendingInboxFocus = { id: item.id, index: idx };
            try {
              // Strictly marks the inbox notification read; never approves or executes any linked request.
              await api('/api/inbox/' + encodeURIComponent(item.id) + '/read', { method: 'POST', body: '{}' });
              setInboxStatus('Besked markeret som læst. Læsning godkender ingen handlinger.');
              await refreshApprovals();
            } catch (error) {
              pendingInboxFocus = null;
              toast(error.message);
            } finally {
              button.disabled = false;
            }
          },
        });

        const decisionOutcome = trace.decision ? outcomePresentation(trace.decision) : null;
        const traceRows = el('div', { className: 'decision-meta-grid' },
          el('span', {}, 'Anmodning: ', el('span', { className: 'decision-meta-value', text: trace.originalRequest })),
          el('span', {}, 'Udfald: ', el('span', { className: 'decision-meta-value', text: trace.outcomeText })),
          el('span', {}, 'Kanal: ', el('span', { className: 'decision-meta-value', text: trace.channelText })),
          el('span', {}, 'Næste opfølgning: ', el('span', {
            className: 'decision-meta-value',
            text: trace.nextFollowUpAt ? formatDate(trace.nextFollowUpAt) : 'Ingen åben opfølgning',
          })),
        );

        const traceActions = el('div', { className: 'row-actions' },
          button,
          trace.decision ? el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Vis i beslutninger',
            onClick: () => jumpToDecision(trace.decision.id),
          }) : null,
          trace.followUp && trace.followUp.status === 'open' ? el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Vis opfølgning',
            onClick: () => jumpToFollowUp(trace.followUp.id),
          }) : null,
          decisionOutcome?.unavailable ? el('button', {
            type: 'button',
            className: 'ghost compact-btn action-unavailable-btn',
            disabled: true,
            'aria-disabled': 'true',
            text: decisionOutcome.unavailableLabel,
          }) : null,
        );

        const body = el('div', { className: expanded.has(item.id) ? 'stack-xs' : 'stack-xs hidden' },
          el('p', { className: 'inbox-copy', text: item.text || '' }),
          traceRows,
          el('span', { className: 'muted small-text', text: 'Læsning af beskeder i indbakken godkender aldrig handlinger automatisk.' }),
          traceActions,
        );
        const title = el('button', {
          type: 'button',
          className: 'ghost inbox-title',
          dataset: { inboxTitle: item.id },
          'aria-expanded': String(expanded.has(item.id)),
          text: (item.read ? '' : 'Ulæst · ') + item.title + ' · ' + formatDate(item.at),
          onClick: () => {
            if (expanded.has(item.id)) expanded.delete(item.id);
            else expanded.add(item.id);
            body.classList.toggle('hidden', !expanded.has(item.id));
            title.setAttribute('aria-expanded', String(expanded.has(item.id)));
          },
        });
        return el('article', { className: 'approval-item', dataset: { inboxCard: item.id } }, title, body);
      }));

      if (!rows.length && !(filter === 'all' && list.childElementCount)) {
        host.textContent = inboxSearchQuery.trim()
          ? 'Ingen beskeder matchede søgningen.'
          : 'Ingen beskeder i denne visning.';
      }

      if (pendingInboxFocus) {
        const focusReq = pendingInboxFocus;
        pendingInboxFocus = null;
        const sameItem = host.querySelector?.(`[data-inbox-title="${focusReq.id}"]`);
        const allTitles = host.querySelectorAll ? [...host.querySelectorAll('[data-inbox-title]')] : [];
        const fallback = allTitles[Math.min(focusReq.index, Math.max(0, allTitles.length - 1))] || byId('inbox-refresh');
        (sameItem || fallback)?.focus?.();
      }
    }

    inboxFilter?.addEventListener('click', event => {
      if (!event.target.dataset.inbox) return;
      activeFilter = event.target.dataset.inbox;
      renderInbox();
    });
    byId('inbox-search-input')?.addEventListener('input', event => {
      inboxSearchQuery = String(event.target?.value || '');
      renderInbox();
    });
    byId('inbox-search-clear')?.addEventListener('click', () => {
      inboxSearchQuery = '';
      const input = byId('inbox-search-input');
      if (input) {
        input.value = '';
        input.focus?.();
      }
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

      // 1. Secretary pending approvals (with stale-view expiry & conflict auto-refresh)
      const secApprovals = secRes.status === 'fulfilled'
        ? (secRes.value.approvals || []).filter(item => item.status === 'pending' && !item.expired && (item.expiresAt == null || Date.parse(item.expiresAt) > Date.now()))
        : [];
      for (const item of secApprovals) {
        const approveBtn = el('button', { type: 'button', className: 'primary compact-btn', text: 'Godkend' });
        const rejectBtn = el('button', { type: 'button', className: 'secondary compact-btn', text: 'Afvis' });
        const handleDecision = async decision => {
          if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) {
            approveBtn.disabled = true;
            rejectBtn.disabled = true;
            approveBtn.textContent = 'Udløbet – handling utilgængelig';
            setInboxStatus('Anmodningen er udløbet. Indbakken opdateres automatisk.');
            await refreshApprovals();
            return;
          }
          approveBtn.disabled = true;
          rejectBtn.disabled = true;
          try {
            await api(`/api/approvals/${encodeURIComponent(item.id)}/decision`, {
              method: 'POST',
              body: JSON.stringify({ decision }),
            });
            toast(decision === 'approve' ? 'Godkendelse registreret.' : 'Forslag afvist.');
            setInboxStatus(decision === 'approve' ? 'Godkendelse registreret.' : 'Forslag afvist.');
            await refreshApprovals();
          } catch (error) {
            setInboxStatus(`Visningen var forældet eller handlingen kunne ikke udføres (${error.message}). Opdaterer indbakken …`);
            toast(error.message);
            await refreshApprovals();
          }
        };
        approveBtn.addEventListener('click', () => handleDecision('approve'));
        rejectBtn.addEventListener('click', () => handleDecision('reject'));

        cards.push(el('article', { className: 'approval-item', dataset: { approvalId: item.id } },
          el('div', { className: 'card-head' },
            pill('yellow', 'Forslag'),
            el('span', { className: 'muted small-text', text: item.expiresAt ? `Udløber ${formatDate(item.expiresAt)} · Aldrig automatisk betaling` : 'Aldrig automatisk betaling' }),
          ),
          el('strong', { text: item.title || item.summary || 'Afventende godkendelse' }),
          (item.description || item.detail) ? el('p', { className: 'muted small-text', text: item.description || item.detail }) : null,
          el('div', { className: 'row-actions' }, approveBtn, rejectBtn),
        ));
      }

      // 2. Pending HandleMCP grocery cart proposals (with stale-view auto-refresh)
      const grocProposals = grocRes.status === 'fulfilled'
        ? (grocRes.value.proposals || []).filter(p => p.status === 'pending')
        : [];
      for (const p of grocProposals) {
        const fillBtn = el('button', { type: 'button', className: 'primary compact-btn', text: 'Fyld kurv (uden betaling)' });
        const declineBtn = el('button', { type: 'button', className: 'secondary compact-btn', text: 'Afvis' });
        fillBtn.addEventListener('click', async () => {
          fillBtn.disabled = true;
          declineBtn.disabled = true;
          try {
            const result = await api(`/api/grocery/proposals/${encodeURIComponent(p.id)}/approve`, {
              method: 'POST',
              body: JSON.stringify({ approvedByOwner: true, expectedRevision: p.revision }),
            });
            toast(result?.proposal?.status === 'completed' ? 'Kurven er opdateret. Du betaler selv.' : 'Kontrollér kurven hos butikken. Opdateringen er ikke fuldt bekræftet.');
            await refreshApprovals();
          } catch (error) {
            setInboxStatus(`Kurvforslaget var forældet eller allerede behandlet (${error.message}). Opdaterer indbakken …`);
            toast(error.message);
            await refreshApprovals();
          }
        });
        declineBtn.addEventListener('click', async () => {
          fillBtn.disabled = true;
          declineBtn.disabled = true;
          try {
            await api(`/api/grocery/proposals/${encodeURIComponent(p.id)}/decline`, {
              method: 'POST',
              body: JSON.stringify({ expectedRevision: p.revision }),
            });
            toast('Kurvforslag afvist.');
            await refreshApprovals();
          } catch (error) {
            setInboxStatus(`Kurvforslaget var forældet eller allerede behandlet (${error.message}). Opdaterer indbakken …`);
            toast(error.message);
            await refreshApprovals();
          }
        });
        cards.push(el('article', { className: 'approval-item', dataset: { proposalId: p.id } },
          el('div', { className: 'card-head' },
            pill('yellow', 'Indkøb'),
            el('span', { className: 'muted small-text', text: 'Aldrig automatisk betaling' }),
          ),
          el('strong', { text: `${p.storeLabel || p.store}: ${(p.additions || []).length} varer` }),
          el('p', { className: 'muted small-text', text: (p.additions || []).map(a => a.add + ' × ' + a.name + (Number.isFinite(a.priceDkk) ? ' à ' + a.priceDkk.toLocaleString('da-DK') + ' kr.' : ' · pris ukendt')).join(' · ') + '. Du betaler selv hos butikken. Afvis for at lukke forslaget.' }),
          el('div', { className: 'row-actions' }, fillBtn, declineBtn),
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
      decisionRowsCache = rows;
      decisionHistoryRejected = history.status === 'rejected';
      followUpCasesCache = Array.isArray(cases.value?.cases) ? cases.value.cases : [];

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
      const decisionSummary = byId('decision-log-summary');
      if (decisionSummary && !actionHistoryLoaded) {
        decisionSummary.textContent = rows.length ? `Beslutninger og kvitteringer · ${rows.length}` : 'Beslutninger og kvitteringer';
      }
      log?.replaceChildren(...rows.map(buildDecisionCard));
      if (history.status === 'rejected') log?.append(el('p', { text: 'Historikken er ufuldstændig. Opdater indbakken.' }));
      if (byId('decision-log')?.open) {
        refreshActionHistory().catch(() => {});
      }
      renderCommitments(cases.value);
    }

    let actionHistoryLoaded = false;
    let actionHistoryRequestId = 0;
    let actionDetailRequestId = 0;

    function setActionHistoryStatus(message) {
      const node = byId('action-history-status');
      if (node) node.textContent = String(message || '');
    }

    function navigateToPendingReview(action) {
      const kind = String(action?.kind || '').toLowerCase();
      const targetMap = {
        calendar: { view: 'agents', tab: 'integrations', target: 'calendar-proposals-list' },
        email_send: { view: 'agents', tab: 'integrations', target: 'email-accounts-status' },
        email_sort: { view: 'agents', tab: 'integrations', target: 'email-accounts-status' },
        mcp: { view: 'agents', tab: 'integrations', target: 'mcp-approvals-list' },
        playbook: { view: 'agents', tab: 'overview', target: 'playbooks-list' },
        energy: { view: 'home-network', tab: '', target: 'household-elspot-proposals' },
      };
      const dest = targetMap[kind];
      if (dest) {
        navigate(dest.view, dest.tab ? { tab: dest.tab } : {});
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => byId(dest.target)?.scrollIntoView?.({ block: 'center' }));
        }
        return;
      }
      const panel = byId('approvals-panel');
      if (panel) {
        panel.open = true;
        activeFilter = 'actions';
        renderInbox();
        panel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }
    }

    function buildActionHistoryCard(action, { detail = false } = {}) {
      const stageInfo = actionStagePresentation(action);
      const times = actionTimestamps(action);
      const metaChildren = [
        el('span', {}, 'ID: ', el('span', { className: 'decision-meta-value mono-data', text: String(action?.id || '') })),
        el('span', {}, 'Oprindelse: ', el('span', { className: 'decision-meta-value', text: actionOriginLabel(action?.origin) })),
        el('span', {}, 'Beslutningskanal: ', el('span', { className: 'decision-meta-value', text: channelLabel(action?.channel) })),
        ...times.map(t => el('span', {}, `${t.label}: `, el('span', { className: 'decision-meta-value', text: t.value }))),
      ];

      const actionsRow = el('div', { className: 'row-actions' },
        !detail ? el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          dataset: { actionLookup: String(action?.id || '') },
          text: 'Vis kvittering',
          onClick: () => {
            const input = byId('action-history-id');
            if (input) input.value = String(action?.id || '');
            lookupActionById(action?.id);
          },
        }) : el('button', {
          type: 'button',
          className: 'ghost compact-btn',
          text: 'Luk kvittering',
          onClick: () => {
            const box = byId('action-history-detail');
            if (box) {
              box.replaceChildren();
              box.classList.add('hidden');
            }
            byId('action-history-id')?.focus?.();
          },
        }),
        stageInfo.canReview ? el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          dataset: { actionReview: String(action?.id || '') },
          text: 'Gå til gennemgang',
          onClick: () => navigateToPendingReview(action),
        }) : null,
      );

      return el('article', {
        className: `approval-item${detail ? ' action-detail-card' : ''}`,
        dataset: {
          actionId: String(action?.id || ''),
          actionKind: String(action?.kind || ''),
          actionStage: stageInfo.stage,
        },
        ...(detail ? { tabindex: '-1' } : {}),
      },
      el('div', { className: 'card-head' },
        el('strong', { text: `${actionKindLabel(action?.kind)} · ${stageInfo.result}` }),
        pill(stageInfo.level, stageInfo.badge),
      ),
      el('div', { className: 'decision-meta-grid' }, ...metaChildren),
      el('div', { className: 'action-guidance-note', text: stageInfo.guidance }),
      actionsRow);
    }

    async function refreshActionHistory() {
      const list = byId('action-history-list');
      if (!list) return { ok: false, status: 0 };
      if (!getToken()) {
        list.replaceChildren();
        byId('action-history-detail')?.replaceChildren();
        byId('action-history-detail')?.classList.add('hidden');
        setActionHistoryStatus('Log ind igen for at se handlingshistorikken.');
        return { ok: false, status: 401 };
      }
      const reqId = ++actionHistoryRequestId;
      const epoch = sessionEpoch;
      setActionHistoryStatus('Henter handlingshistorik …');
      try {
        const data = await api('/api/actions/history');
        if (reqId !== actionHistoryRequestId || epoch !== sessionEpoch || !getToken()) return { ok: false, status: 0 };
        const rawActions = Array.isArray(data?.actions) ? data.actions : [];
        const unique = new Map();
        for (const item of rawActions) {
          if (item && typeof item.id === 'string' && !unique.has(item.id)) unique.set(item.id, item);
        }
        const actions = [...unique.values()];
        const total = Number.isFinite(Number(data?.total)) ? Number(data.total) : actions.length;
        actionHistoryLoaded = true;
        const summaryNode = byId('decision-log-summary');
        if (summaryNode) {
          summaryNode.textContent = total > 0 ? `Beslutninger og kvitteringer · ${total}` : 'Beslutninger og kvitteringer';
        }
        if (!actions.length) {
          list.replaceChildren(el('div', { className: 'muted small-text', text: 'Ingen registrerede handlinger endnu.' }));
          setActionHistoryStatus('0 handlinger registreret.');
        } else {
          list.replaceChildren(...actions.map(item => buildActionHistoryCard(item, { detail: false })));
          setActionHistoryStatus(total > actions.length
            ? `Viser de seneste ${actions.length} af ${total} handlinger. Brug ID-opslag til ældre bevarede handlinger.`
            : `${actions.length} handlinger registreret.`);
        }
        return { ok: true, actions, total };
      } catch (error) {
        if (reqId !== actionHistoryRequestId || epoch !== sessionEpoch) return { ok: false, status: error?.status || 0 };
        const msg = actionErrorMessage(error);
        setActionHistoryStatus(msg);
        if (Number(error?.status) === 401 || Number(error?.status) === 403) {
          list.replaceChildren();
          byId('action-history-detail')?.replaceChildren();
          byId('action-history-detail')?.classList.add('hidden');
        }
        return { ok: false, status: error?.status || 0, error: msg };
      }
    }

    async function lookupActionById(rawId) {
      const detailBox = byId('action-history-detail');
      if (!getToken()) {
        detailBox?.replaceChildren();
        detailBox?.classList.add('hidden');
        setActionHistoryStatus('Log ind igen for at se handlingshistorikken.');
        return { ok: false, status: 401 };
      }
      const id = validateActionId(rawId);
      if (!id) {
        detailBox?.replaceChildren();
        detailBox?.classList.add('hidden');
        setActionHistoryStatus('Angiv et gyldigt handlings-ID i formatet <type>:<id> (fx calendar:one eller journal:…).');
        return { ok: false, status: 400 };
      }
      const reqId = ++actionDetailRequestId;
      const epoch = sessionEpoch;
      setActionHistoryStatus(`Slår ${id} op …`);
      try {
        const data = await api('/api/actions/history/' + encodeURIComponent(id));
        if (reqId !== actionDetailRequestId || epoch !== sessionEpoch || !getToken()) return { ok: false, status: 0 };
        if (!data?.action || typeof data.action.id !== 'string') {
          detailBox?.replaceChildren();
          detailBox?.classList.add('hidden');
          setActionHistoryStatus('Handlingen blev ikke fundet.');
          return { ok: false, status: 404 };
        }
        const card = buildActionHistoryCard(data.action, { detail: true });
        if (detailBox) {
          detailBox.replaceChildren(card);
          detailBox.classList.remove('hidden');
        }
        setActionHistoryStatus(`Kvittering hentet for ${data.action.id}.`);
        card.focus?.();
        return { ok: true, action: data.action };
      } catch (error) {
        if (reqId !== actionDetailRequestId || epoch !== sessionEpoch) return { ok: false, status: error?.status || 0 };
        detailBox?.replaceChildren();
        detailBox?.classList.add('hidden');
        const msg = actionErrorMessage(error, { lookupId: id });
        setActionHistoryStatus(msg);
        return { ok: false, status: error?.status || 0, error: msg };
      }
    }

    const decisionLogEl = byId('decision-log');
    decisionLogEl?.addEventListener('toggle', () => {
      if (decisionLogEl.open && getToken()) {
        refreshActionHistory().catch(() => {});
      }
    });
    byId('action-history-refresh')?.addEventListener('click', () => {
      refreshActionHistory().catch(() => {});
    });
    byId('action-history-form')?.addEventListener('submit', event => {
      event.preventDefault();
      lookupActionById(byId('action-history-id')?.value || '').catch(() => {});
    });

    const commitments = byId('commitment-list');
    const caseResult = byId('commitment-result');
    let caseBusy = false;
    let caseSignature;
    async function changeCase(path, method, data, message, focusPlan = null) {
      if (caseBusy || !getToken()) return;
      const epoch = sessionEpoch;
      caseBusy = true;
      if (focusPlan) pendingCommitmentFocus = focusPlan;
      byId('commitment-save').disabled = true;
      try {
        await api(path, { method, body: JSON.stringify(data) });
        if (epoch !== sessionEpoch) return;
        caseResult.textContent = message;
        if (method === 'POST') byId('commitment-form').reset();
      } catch (error) {
        if (epoch === sessionEpoch) {
          caseResult.textContent = `${error.message} Opdaterer listen …`;
        }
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
      if (caseSignature === signature && !pendingCommitmentFocus) return;
      caseSignature = signature;
      byId('commitment-label').textContent = 'Opfølgninger · ' + open.length + ' åbne' + (due.size ? ' · ' + due.size + ' nu' : '');
      commitments.replaceChildren(...open.map((row, idx) => {
        const button = (text, action, changes = () => ({}), buttonKey = action) => el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          dataset: { commitmentId: row.id, commitmentAction: buttonKey },
          text,
          onClick: () => changeCase(
            '/api/follow-ups/' + encodeURIComponent(row.id),
            'PATCH',
            { expectedRevision: row.revision, action, ...changes() },
            text + ' · gemt',
            { id: row.id, action: buttonKey, index: idx },
          ),
        });
        const status = !row.reminderEnabled ? 'Påmindelse slået fra' : row.remindedFor === row.nextCheckAt
          ? 'Gemt i indbakken' : !data.remindersEnabled ? 'Påmindelser på pause' : 'Påmindelse aktiv';
        const channelNote = row.discordReminder
          ? (data.discordEnabled ? 'Kanal: Indbakke + Discord' : 'Kanal: Indbakke (Discord er slået fra)')
          : 'Kanal: Indbakke';
        return el('article', { className: 'approval-item', dataset: { commitmentCard: row.id } },
          el('strong', { text: row.awaiting }),
          el('p', { className: 'small-text', text: row.id.slice(0, 8) + '-' + row.revision + ' · ' + row.stopCondition }),
          el('p', { text: [due.has(row.id) ? 'Forfalden' : '', 'Næste: ' + formatDate(row.nextCheckAt), status, channelNote].filter(Boolean).join(' · ') }),
          el('div', { className: 'row-actions' },
            button('Udsæt 24 t', 'snooze', () => ({ nextCheckAt: new Date(Math.max(Date.now(), Date.parse(row.nextCheckAt)) + 86400000).toISOString() }), 'snooze'),
            button('Afslut', 'complete', () => ({}), 'complete'),
            button('Afvis', 'cancel', () => ({}), 'cancel'),
            button(row.reminderEnabled ? 'Slå fra' : 'Påmind mig', 'reminders', () => ({ reminderEnabled: !row.reminderEnabled }), 'reminders'),
            row.reminderEnabled ? button(row.discordReminder ? 'Fjern Discord' : 'Tilføj Discord', 'reminders',
              () => ({ reminderEnabled: true, discordReminder: !row.discordReminder }), 'discord') : null));
      }));
      if (!open.length) commitments.textContent = 'Ingen åbne opfølgninger.';

      if (pendingCommitmentFocus) {
        const plan = pendingCommitmentFocus;
        pendingCommitmentFocus = null;
        const sameBtn = commitments.querySelector?.(`[data-commitment-id="${plan.id}"][data-commitment-action="${plan.action}"]`);
        if (sameBtn) {
          sameBtn.focus?.();
        } else {
          const remainingCards = commitments.querySelectorAll ? [...commitments.querySelectorAll('[data-commitment-card]')] : [];
          const nextCard = remainingCards[Math.min(plan.index, Math.max(0, remainingCards.length - 1))];
          const nextBtn = nextCard?.querySelector?.('button') || byId('commitment-title') || byId('commitment-label');
          nextBtn?.focus?.();
        }
      }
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
      const sourceLabel = ({ manual: 'Manuel', schedule: 'Planlagt', tick: 'Tidskontrol' })[row.source];
      const modeLabel = (row.mode === 'evening' ? 'Aften' : 'Morgen') + (sourceLabel ? ' · ' + sourceLabel : '');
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
        const overlap = byId('briefing-overlap');
        if (overlap) {
          const modes = Array.isArray(res.scheduleOverlap)
            ? res.scheduleOverlap.map(item => item.mode === 'evening' ? 'aften' : 'morgen') : null;
          overlap.classList.toggle('hidden', modes?.length === 0);
          const label = overlap.querySelector('span');
          if (label) label.textContent = modes
            ? 'Aktuelle tidsplaner overlapper (' + modes.join(', ') + ').'
            : 'Overlap mellem tidsplaner er ikke oplyst.';
        }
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
            scheduleOverlap: res.scheduleOverlap,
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
      planRequest++;
      resetWeb(true);
      if (webPanel) webPanel.hidden = true;
      byId('web-toggle')?.setAttribute('aria-expanded', 'false');
      if (plans) plans.hidden = true;
      byId('plan-toggle')?.setAttribute('aria-expanded', 'false');
      planList?.replaceChildren();
      byId('plan-create')?.reset();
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
      inboxSearchQuery = '';
      decisionRowsCache = [];
      followUpCasesCache = [];
      decisionHistoryRejected = false;
      pendingInboxFocus = null;
      pendingCommitmentFocus = null;
      expanded.clear();
      if (byId('inbox-search-input')) byId('inbox-search-input').value = '';
      byId('inbox-search-clear')?.classList.add('hidden');
      byId('inbox-decisions-panel')?.classList.add('hidden');
      setInboxStatus('');
      byId('briefing-controls')?.classList.add('hidden');
      byId('briefing-overlap')?.classList.add('hidden');
      byId('briefing-toggle')?.setAttribute('aria-expanded', 'false');
      if (byId('briefing-history-summary')) byId('briefing-history-summary').textContent = '';
      for (const id of ['inbox-items', 'inbox-decisions-panel', 'briefing-history', 'briefing-result', 'decision-items', 'action-history-list', 'action-history-detail']) byId(id)?.replaceChildren();
      actionHistoryLoaded = false;
      actionHistoryRequestId++;
      actionDetailRequestId++;
      setActionHistoryStatus('');
      if (byId('action-history-id')) byId('action-history-id').value = '';
      byId('action-history-detail')?.classList.add('hidden');
      if (byId('decision-log-summary')) byId('decision-log-summary').textContent = 'Beslutninger og kvitteringer';
      if (byId('decision-log')) byId('decision-log').open = false;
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

    function showEphemeralTurn(promptText, answerText) {
      const cleanAnswer = String(answerText || '').trim();
      if (!cleanAnswer) return;
      const last = historySnapshot.items[historySnapshot.items.length - 1];
      if (last && last.role === 'assistant' && String(last.text || '').trim() === cleanAnswer) return;
      const nowIso = new Date().toISOString();
      const nextItems = [
        ...historySnapshot.items,
        ...(promptText ? [{ role: 'user', text: String(promptText), channel: 'text', at: nowIso }] : []),
        { role: 'assistant', text: cleanAnswer, channel: 'text', at: nowIso },
      ];
      historySnapshot = {
        ...historySnapshot,
        items: nextItems,
        total: Math.max(Number(historySnapshot.total) || 0, nextItems.length),
      };
      renderHistory(historySnapshot.items);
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
      refreshActionHistory,
      lookupActionById,
      stopVoice,
      clearState,
      prefillPrompt,
      showEphemeralTurn,
      isPrivateLocal: () => privateLocalMode,
    });
  }

  globalThis.JarvisCommandView = Object.freeze({ mount });
})();
