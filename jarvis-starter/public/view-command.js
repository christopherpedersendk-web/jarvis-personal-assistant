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

  // --- A12: ASTINUS Pulse Proactive Suggestions (pure Danish helpers) ---
  const PULSE_TOPICS = Object.freeze({
    weather: Object.freeze({ label: 'Vejr', short: 'Vejrpåmindelse' }),
    kids_clothing: Object.freeze({ label: 'Børnetøj', short: 'Tøj til børnene' }),
    laundry: Object.freeze({ label: 'Vasketøj', short: 'Vaskerutine' }),
    dnd: Object.freeze({ label: 'D&D-forberedelse', short: 'D&D' }),
    appointment: Object.freeze({ label: 'Kommende aftale', short: 'Aftale' }),
    shopping: Object.freeze({ label: 'Indkøb', short: 'Indkøbspåmindelse' }),
    discount: Object.freeze({ label: 'Relevant rabat', short: 'Tilbud & rabat' }),
    general: Object.freeze({ label: 'Forslag', short: 'Pulse-forslag' }),
  });

  const PULSE_URGENCY = Object.freeze({
    urgent: Object.freeze({ label: 'Haster', level: 'red', rank: 4 }),
    high: Object.freeze({ label: 'Høj prioritet', level: 'yellow', rank: 3 }),
    medium: Object.freeze({ label: 'Snart', level: 'yellow', rank: 2 }),
    soon: Object.freeze({ label: 'Snart', level: 'yellow', rank: 2 }),
    low: Object.freeze({ label: 'Mulighed', level: 'neutral', rank: 1 }),
    opportunity: Object.freeze({ label: 'Mulighed', level: 'neutral', rank: 1 }),
  });

  const PULSE_PRIVACY = Object.freeze({
    private: 'Kun privat (ejer)',
    private_preview: 'Privat forhåndsvisning',
    household: 'Husstandsegnet',
    kiosk: 'Kiosk-egnet',
  });

  const PULSE_SECRET_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,})\b|\b(?:api[_ -]?key|password|adgangskode|token|secret)\s*[:=]\s*[^\s,;]+/iu;
  const PULSE_STALE_MS = 24 * 60 * 60 * 1000;

  function pulseSafeText(value, maxLen = 280) {
    if (typeof value !== 'string') return '';
    const cleaned = value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
    if (!cleaned || PULSE_SECRET_RE.test(cleaned)) return '';
    return cleaned.slice(0, maxLen);
  }

  function pulseFormatTime(iso) {
    if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return null;
    return new Date(iso).toLocaleString('da-DK', {
      timeZone: zone,
      dateStyle: 'short',
      timeStyle: 'short',
      hourCycle: 'h23',
    });
  }

  function normalizePulseTopic(raw) {
    const key = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (Object.hasOwn(PULSE_TOPICS, key)) return { key, ...PULSE_TOPICS[key] };
    if (key === 'rain' || key === 'snow' || key.includes('vejr')) return { key: 'weather', ...PULSE_TOPICS.weather };
    if (key.includes('child') || key.includes('kid') || key.includes('cloth') || key.includes('regn') || key.includes('vant')) {
      return { key: 'kids_clothing', ...PULSE_TOPICS.kids_clothing };
    }
    if (key.includes('laundry') || key.includes('vask')) return { key: 'laundry', ...PULSE_TOPICS.laundry };
    if (key === 'game' || key.includes('dnd') || key.includes('d_d') || key.includes('dungeon')) return { key: 'dnd', ...PULSE_TOPICS.dnd };
    if (key.includes('appoint') || key.includes('cal') || key.includes('aftale') || key.includes('depart')) {
      return { key: 'appointment', ...PULSE_TOPICS.appointment };
    }
    if (key === 'newyear' || key === 'new_year' || key.includes('shop') || key.includes('indk') || key.includes('champagne')) {
      return { key: 'shopping', ...PULSE_TOPICS.shopping };
    }
    if (key === 'price' || key.includes('discount') || key.includes('offer') || key.includes('rabat') || key.includes('tilbud') || key.includes('cinema')) {
      return { key: 'discount', ...PULSE_TOPICS.discount };
    }
    return { key: 'general', ...PULSE_TOPICS.general };
  }

  function normalizePulseUrgency(raw) {
    const key = String(raw || '').trim().toLowerCase();
    if (key === 'normal') return { key: 'low', label: 'Normal', level: 'neutral', rank: 1 };
    return Object.hasOwn(PULSE_URGENCY, key)
      ? { key, ...PULSE_URGENCY[key] }
      : { key: 'low', ...PULSE_URGENCY.low };
  }

  const PULSE_BASIS_LABELS = Object.freeze({
    reviewed_routine: 'Godkendt rutine',
    observation: 'Lokal observation',
  });

  const PULSE_SELECTION_STATUSES = Object.freeze([
    'suggestion',
    'handled',
    'quiet_hours',
    'stopped',
    'no_suggestion',
  ]);

  function normalizePulseSelection(rawSelection, { items = [], hidden = [], stopped = false } = {}) {
    if (stopped === true) {
      return Object.freeze({ legacy: false, valid: true, status: 'stopped', deferredCount: 0 });
    }
    if (rawSelection === undefined || rawSelection === null) {
      return Object.freeze({ legacy: true, valid: true, status: null, deferredCount: 0 });
    }
    if (typeof rawSelection !== 'object' || Array.isArray(rawSelection)) {
      return Object.freeze({ legacy: false, valid: false, status: 'unknown', deferredCount: 0 });
    }
    const status = typeof rawSelection.status === 'string' ? rawSelection.status.trim().toLowerCase() : '';
    if (!PULSE_SELECTION_STATUSES.includes(status)) {
      return Object.freeze({ legacy: false, valid: false, status: 'unknown', deferredCount: 0 });
    }
    let deferredCount = 0;
    if (rawSelection.deferredCount !== undefined && rawSelection.deferredCount !== null) {
      if (typeof rawSelection.deferredCount !== 'number' || !Number.isInteger(rawSelection.deferredCount) || rawSelection.deferredCount < 0) {
        return Object.freeze({ legacy: false, valid: false, status: 'unknown', deferredCount: 0 });
      }
      deferredCount = rawSelection.deferredCount;
    }
    if (status === 'suggestion' && (!Array.isArray(items) || items.length === 0)) {
      return Object.freeze({ legacy: false, valid: false, status: 'unknown', deferredCount: 0 });
    }
    if (status === 'handled' && (!Array.isArray(hidden) || hidden.length === 0)) {
      return Object.freeze({ legacy: false, valid: false, status: 'unknown', deferredCount: 0 });
    }
    return Object.freeze({
      legacy: false,
      valid: true,
      status,
      deferredCount: status === 'suggestion' ? deferredCount : 0,
    });
  }

  function sanitizePulseSuggestion(raw, nowMs = Date.now()) {
    if (!raw || typeof raw !== 'object') return null;
    const id = pulseSafeText(String(raw.occurrenceId || raw.id || ''), 120);
    const title = pulseSafeText(String(raw.title || raw.summary || ''), 180);
    if (!id || !title) return null;
    const rawKind = pulseSafeText(String(raw.kind || raw.topic || raw.category || ''), 40).toLowerCase();
    const topic = normalizePulseTopic(raw.topic || raw.category || raw.kind);
    const urgency = normalizePulseUrgency(raw.urgency || raw.priority);
    const basisKey = typeof raw.basis === 'string' ? raw.basis.trim().toLowerCase() : '';
    const basis = Object.hasOwn(PULSE_BASIS_LABELS, basisKey) ? basisKey : '';
    const basisLabel = basis ? PULSE_BASIS_LABELS[basis] : '';
    const observedAt = typeof raw.observedAt === 'string' && Number.isFinite(Date.parse(raw.observedAt)) ? raw.observedAt : null;
    const expiresAt = typeof raw.expiresAt === 'string' && Number.isFinite(Date.parse(raw.expiresAt)) ? raw.expiresAt : null;
    const expired = Boolean(raw.expired) || (expiresAt ? Date.parse(expiresAt) <= nowMs : false);
    const stale = Boolean(raw.stale) || (basis !== 'reviewed_routine' && observedAt ? (nowMs - Date.parse(observedAt)) > PULSE_STALE_MS : false);
    const evidenceList = Array.isArray(raw.evidence)
      ? raw.evidence.map(entry => {
        if (typeof entry === 'string') return { label: pulseSafeText(entry, 180), source: '', observedAt: null, missing: false };
        if (!entry || typeof entry !== 'object') return null;
        const label = pulseSafeText(entry.label || entry.summary || entry.text || '', 180);
        const source = pulseSafeText(entry.source || entry.provider || '', 80);
        const ts = typeof entry.observedAt === 'string' && Number.isFinite(Date.parse(entry.observedAt)) ? entry.observedAt : null;
        return label || source ? { label: label || source, source, observedAt: ts, missing: entry.missing === true } : null;
      }).filter(Boolean).slice(0, 5)
      : [];
    const source = pulseSafeText(raw.source || raw.provider || evidenceList[0]?.source || '', 100) || (basisLabel || 'Lokal observation');
    const whyNow = pulseSafeText(raw.whyNow || raw.reason || raw.explanation || '', 300)
      || 'Begrundelse ikke oplyst.';
    const missingEvidence = pulseSafeText(raw.missingEvidence || '', 180);
    const privacyKey = Object.hasOwn(PULSE_PRIVACY, String(raw.privacyClass || '').toLowerCase())
      ? String(raw.privacyClass).toLowerCase()
      : 'private';
    const nextAction = pulseSafeText(raw.suggestedAction || raw.nextAction || '', 160);
    const feedback = ['helpful', 'not_helpful'].includes(raw.feedback) ? raw.feedback : null;
    const isNewYear = rawKind === 'newyear' || rawKind === 'new_year';
    const annualPolicyNote = isNewYear
      ? 'Udført og Ikke relevant gælder 28.–30. dec. · Senere udsætter i op til 2 timer.'
      : '';
    return Object.freeze({
      id,
      rawKind,
      isNewYear,
      annualPolicyNote,
      basis,
      basisLabel,
      recommendationId: typeof raw.recommendationId === 'string' ? raw.recommendationId.slice(0, 120) : null,
      title,
      topic: topic.key,
      topicLabel: topic.label,
      urgency: urgency.key,
      urgencyLabel: urgency.label,
      urgencyLevel: expired ? 'neutral' : urgency.level,
      urgencyRank: urgency.rank,
      whyNow,
      source,
      evidence: Object.freeze(evidenceList),
      missingEvidence,
      observedAt,
      observedText: observedAt
        ? `${pulseFormatTime(observedAt)}${stale ? ' (forældet grundlag)' : ''}`
        : (stale ? 'Forældet grundlag' : 'Tidspunkt ikke oplyst'),
      expiresAt,
      expiresText: expiresAt
        ? (expired ? `Udløbet (${pulseFormatTime(expiresAt)})` : `Udløber ${pulseFormatTime(expiresAt)}`)
        : 'Ingen udløbstid angivet',
      expired,
      stale,
      privacyClass: privacyKey,
      privacyLabel: PULSE_PRIVACY[privacyKey],
      nextAction,
      feedback,
      confidence: typeof raw.confidence === 'string' ? pulseSafeText(raw.confidence, 40) : '',
      decisionWindow: pulseSafeText(raw.decisionWindow || '', 80),
      canSnooze: raw.canSnooze !== false,
      canDismiss: raw.canDismiss !== false,
      canComplete: raw.canComplete !== false,
    });
  }

  function sanitizeSuppressedPulse(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const title = pulseSafeText(String(raw.title || raw.topic || ''), 140);
    const reason = pulseSafeText(String(raw.reason || raw.suppressionReason || ''), 200);
    if (!title && !reason) return null;
    return Object.freeze({
      id: pulseSafeText(String(raw.occurrenceId || raw.id || title), 120),
      title: title || 'Undertrykt forslag',
      topicLabel: normalizePulseTopic(raw.topic || raw.category).label,
      reason: reason || 'Undertrykt af tids- eller evidensregler.',
    });
  }

  function presentPulseMode(pulse, { privateLocal = false, unavailable = false, error = '', selection = null } = {}) {
    if (unavailable) {
      return {
        level: 'yellow',
        badge: 'Utilgængelig',
        note: error || 'Pulse-status utilgængelig lige nu. Ingen forslag er opdigtet lokalt.',
      };
    }
    const mode = String(pulse?.mode || (pulse?.shadowMode ? 'shadow' : pulse?.enabled ? 'active' : 'paused')).toLowerCase();
    const activeCount = Array.isArray(pulse?.suggestions)
      ? pulse.suggestions.filter(s => s && !s.expired).length
      : Number(pulse?.openCount || 0);
    if (selection && !selection.legacy) {
      if (selection.status === 'stopped') {
        return {
          level: 'red',
          badge: 'Stoppet',
          note: 'Pulse-kontroller er sat på pause, mens ASTINUS er stoppet.',
        };
      }
      if (selection.status === 'quiet_hours') {
        return {
          level: 'neutral',
          badge: 'Stilletid (22–06)',
          note: 'Stilletid mellem kl. 22 og 06 dansk tid — Pulse venter med forslag til næste kontrolvindue.',
        };
      }
      if (!selection.valid || selection.status === 'unknown') {
        return {
          level: 'yellow',
          badge: 'Forhåndsvisning · Ukendt',
          note: 'Ukendt eller ufuldstændig udvælgelsesstatus fra serveren — ingen ekstra forslag eller handlinger vises.',
        };
      }
    }
    if (privateLocal) {
      return {
        level: 'yellow',
        badge: `Privat (Lokal) · ${activeCount}`,
        note: 'Privat lokal tilstand: eksterne vejr- og tilbudsopslag er sat på pause. Kun lokale observationer vises.',
      };
    }
    if (selection && !selection.legacy) {
      if (selection.status === 'handled') {
        return {
          level: 'neutral',
          badge: 'Forhåndsvisning · Håndteret',
          note: 'Relevante forslag er skjult af dine beslutninger. Brug Fortryd for at gendanne et forslag.',
        };
      }
      if (selection.status === 'suggestion') {
        return {
          level: 'neutral',
          badge: `Forhåndsvisning · ${activeCount || 1}`,
          note: 'Privat forhåndsvisning: ét relevant forslag ad gangen. Ingen automatiske notifikationer sendes.',
        };
      }
      return {
        level: 'neutral',
        badge: 'Forhåndsvisning · 0',
        note: 'Privat forhåndsvisning: ingen automatiske notifikationer sendes. Intet forslag lige nu (ikke alle kilder er nødvendigvis kontrolleret).',
      };
    }
    if (mode === 'shadow' || pulse?.shadowMode === true) {
      return {
        level: 'neutral',
        badge: `Forhåndsvisning · ${activeCount}`,
        note: 'Privat forhåndsvisning (shadow mode): ingen automatiske beskeder sendes. Brug Tjek nu for manuel opdatering.',
      };
    }
    if (pulse?.enabled) {
      return {
        level: 'green',
        badge: `Aktiv · ${activeCount}`,
        note: 'Aktiv i ejerens valgte vinduer. "Udført" lukker kun dette forslag og bekræfter ikke eksterne handlinger.',
      };
    }
    return {
      level: 'neutral',
      badge: `Pause · ${activeCount}`,
      note: 'Pulse er sat på pause. Brug Tjek nu for en privat forhåndsvisning uden at sende notifikationer.',
    };
  }

  globalThis.JarvisPulse = Object.freeze({
    TOPICS: PULSE_TOPICS,
    URGENCY: PULSE_URGENCY,
    PRIVACY: PULSE_PRIVACY,
    BASIS_LABELS: PULSE_BASIS_LABELS,
    SELECTION_STATUSES: PULSE_SELECTION_STATUSES,
    normalizeTopic: normalizePulseTopic,
    normalizeUrgency: normalizePulseUrgency,
    normalizeSelection: normalizePulseSelection,
    sanitizeSuggestion: sanitizePulseSuggestion,
    sanitizeSuppressed: sanitizeSuppressedPulse,
    presentMode: presentPulseMode,
    formatTime: pulseFormatTime,
  });

  // --- A13: Agent Execution & Provider Transparency (pure helpers) ---
  const EXEC_STATUS_META = Object.freeze({
    running: Object.freeze({ label: 'Kører …', level: 'yellow' }),
    verified: Object.freeze({ label: 'Bekræftet resultat', level: 'green' }),
    partial: Object.freeze({ label: 'Delvist resultat', level: 'yellow' }),
    empty: Object.freeze({ label: 'Intet fundet', level: 'neutral' }),
    fallback: Object.freeze({ label: 'Fallback brugt', level: 'yellow' }),
    unavailable: Object.freeze({ label: 'Utilgængelig integration', level: 'yellow' }),
    blocked: Object.freeze({ label: 'Blokeret af politik', level: 'red' }),
    failed: Object.freeze({ label: 'Fejlede', level: 'red' }),
    proposed: Object.freeze({ label: 'Forslag oprettet (afventer godkendelse)', level: 'yellow' }),
    unknown: Object.freeze({ label: 'Udfald ukendt', level: 'yellow' }),
  });

  const EXEC_PROVIDER_LABELS = Object.freeze({
    openclaw: 'OpenClaw',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    gemini: 'Gemini',
    ollama: 'Lokal Ollama',
    local: 'Lokal ASTINUS',
    handlemcp: 'HandleMCP',
    handle_mcp: 'HandleMCP',
    webworkspace: 'Webarbejde',
    mcp: 'MCP-server',
    calendar: 'Google Kalender',
    movia: 'Movia',
  });

  function execProviderLabel(provider) {
    if (!provider || typeof provider !== 'string') return '';
    const key = provider.trim().toLowerCase();
    return Object.hasOwn(EXEC_PROVIDER_LABELS, key) ? EXEC_PROVIDER_LABELS[key] : pulseSafeText(provider, 60);
  }

  function sanitizeExecutionStep(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const statusKey = Object.hasOwn(EXEC_STATUS_META, String(raw.status || '').toLowerCase())
      ? String(raw.status).toLowerCase()
      : (raw.ok === true ? 'verified' : raw.ok === false ? 'failed' : 'unknown');
    const meta = EXEC_STATUS_META[statusKey];
    const tool = pulseSafeText(String(raw.tool || raw.name || ''), 80);
    const label = pulseSafeText(String(raw.label || raw.summary || tool || 'Værktøjskald'), 160);
    const provider = execProviderLabel(raw.provider);
    const fallbackFrom = execProviderLabel(raw.fallbackFrom || raw.requestedProvider);
    const fallback = Boolean(raw.fallback) || Boolean(fallbackFrom && provider && fallbackFrom !== provider);
    const fallbackReason = pulseSafeText(String(raw.fallbackReason || ''), 160);
    const note = pulseSafeText(String(raw.note || raw.error || raw.reason || ''), 200);
    const receiptId = typeof raw.receiptId === 'string' && /^[a-z_]+:[a-z0-9_-]{1,120}$/i.test(raw.receiptId)
      ? raw.receiptId
      : null;
    const checkedAt = typeof raw.checkedAt === 'string' && Number.isFinite(Date.parse(raw.checkedAt))
      ? raw.checkedAt
      : (typeof raw.at === 'string' && Number.isFinite(Date.parse(raw.at)) ? raw.at : null);
    return Object.freeze({
      tool,
      label,
      provider,
      fallbackFrom,
      fallback,
      fallbackReason,
      status: statusKey,
      statusLabel: meta.label,
      level: meta.level,
      note,
      receiptId,
      checkedAt,
      checkedText: checkedAt ? pulseFormatTime(checkedAt) : '',
    });
  }

  function normalizeExecutionTrace(payload) {
    if (!payload || typeof payload !== 'object') return null;
    const exec = payload.execution && typeof payload.execution === 'object' ? payload.execution : payload;
    const rawSteps = Array.isArray(exec.steps)
      ? exec.steps
      : Array.isArray(exec.toolTrace)
        ? exec.toolTrace
        : Array.isArray(exec.toolsUsed)
          ? exec.toolsUsed
          : [];
    const steps = rawSteps.map(s => (typeof s === 'string' ? sanitizeExecutionStep({ tool: s, label: s, status: 'verified' }) : sanitizeExecutionStep(s))).filter(Boolean).slice(0, 12);
    const provider = execProviderLabel(exec.provider || exec.selectedProvider || steps.find(s => s.provider)?.provider || '');
    const fallbackFrom = execProviderLabel(exec.fallbackFrom || steps.find(s => s.fallback)?.fallbackFrom || '');
    const fallbackReason = pulseSafeText(String(exec.fallbackReason || steps.find(s => s.fallbackReason)?.fallbackReason || ''), 160);
    const unavailable = Array.isArray(exec.unavailableIntegrations)
      ? exec.unavailableIntegrations.map(item => (typeof item === 'string' ? pulseSafeText(item, 80) : pulseSafeText(item?.label || item?.name || '', 80))).filter(Boolean).slice(0, 8)
      : steps.filter(s => s.status === 'unavailable').map(s => s.provider || s.label).filter(Boolean);
    const verifiedCount = steps.filter(s => s.status === 'verified').length;
    const failedCount = steps.filter(s => s.status === 'failed' || s.status === 'blocked').length;
    const partialCount = steps.filter(s => s.status === 'partial' || s.status === 'unknown').length;
    const runningCount = steps.filter(s => s.status === 'running').length;
    const hasFallback = Boolean(fallbackFrom) || steps.some(s => s.fallback);
    if (!steps.length && !provider && !unavailable.length && !hasFallback) return null;
    return Object.freeze({
      provider,
      fallbackFrom,
      fallbackReason,
      hasFallback,
      unavailable: Object.freeze([...new Set(unavailable)]),
      steps: Object.freeze(steps),
      verifiedCount,
      failedCount,
      partialCount,
      runningCount,
      localOnly: exec.localOnly === true || exec.mode === 'private_local',
    });
  }

  globalThis.JarvisExecutionTrace = Object.freeze({
    STATUS_META: EXEC_STATUS_META,
    providerLabel: execProviderLabel,
    sanitizeStep: sanitizeExecutionStep,
    normalize: normalizeExecutionTrace,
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
      clearPulsePreviewState();
      void refreshPulse({ preview: false });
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

    let pulsePreviewRequestId = 0;
    let pulseStateRequestId = 0;
    let pulseUndoState = null;
    let pulseSuppressedOpen = false;
    let latestPulsePreview = null;
    const expandedPulseWhy = new Set();
    const pulseFeedbackState = new Map();

    function setPulseUndo(entry) {
      pulseUndoState = entry || null;
      const bar = byId('pulse-undo-bar');
      if (!bar) return;
      if (!pulseUndoState) {
        bar.replaceChildren();
        bar.classList.add('hidden');
        return;
      }
      bar.classList.remove('hidden');
      bar.replaceChildren(
        el('span', { text: pulseUndoState.message }),
        el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          text: 'Fortryd',
          onClick: async () => {
            const pending = pulseUndoState;
            if (!pending || !getToken()) return;
            await runPulsePreviewAction(pending.id, 'undo', pending.title);
          },
        }),
      );
    }

    function clearPulsePreviewState() {
      pulsePreviewRequestId++;
      pulseStateRequestId++;
      pulseSuppressedOpen = false;
      latestPulsePreview = null;
      expandedPulseWhy.clear();
      pulseFeedbackState.clear();
      setPulseUndo(null);
      byId('pulse-suggestions-list')?.replaceChildren();
      byId('pulse-suppressed-list')?.replaceChildren();
      byId('pulse-suppressed-list')?.classList.add('hidden');
      byId('pulse-suppressed-toggle')?.classList.add('hidden');
    }

    function renderPulseUnavailable(error) {
      latestPulsePreview = null;
      pulseSuppressedOpen = false;
      expandedPulseWhy.clear();
      pulseFeedbackState.clear();
      setPulseUndo(null);
      const statusPill = byId('pulse-status-pill');
      const modeNote = byId('pulse-mode-note');
      const suggestionsList = byId('pulse-suggestions-list');
      const suppressedToggle = byId('pulse-suppressed-toggle');
      const suppressedList = byId('pulse-suppressed-list');
      const list = byId('pulse-items-list');
      const status = Number(error?.status || 0);
      const isDenied = status === 401 || status === 403;
      const isMissing = status === 404;
      const msg = isDenied
        ? 'Adgang nægtet til Pulse-status. Log ind igen som ejer.'
        : isMissing
          ? 'Privat Pulse-forhåndsvisning (/api/assistant/pulse-preview) afventer understøttet server — ingen fiktive forslag vises.'
          : 'Pulse-status utilgængelig lige nu. Ingen forslag er opdigtet lokalt.';
      const mode = presentPulseMode(null, { unavailable: true, error: msg });
      if (statusPill) {
        statusPill.className = `pill pill-${mode.level} mono-data`;
        statusPill.textContent = mode.badge;
      }
      if (modeNote) modeNote.textContent = mode.note;
      if (suggestionsList) {
        suggestionsList.replaceChildren(el('span', { className: 'muted small-text', text: msg }));
      }
      if (suppressedToggle) suppressedToggle.classList.add('hidden');
      if (suppressedList) { suppressedList.replaceChildren(); suppressedList.classList.add('hidden'); }
      if (list && !isMissing) list.replaceChildren();
    }

    function mergePreviewIntoPulse(basePulse, preview) {
      const base = basePulse && typeof basePulse === 'object' ? basePulse : { enabled: false, openCount: 0, items: [] };
      if (!preview || typeof preview !== 'object') return base;
      const previewItems = Array.isArray(preview.items) ? preview.items : [];
      const hiddenItems = Array.isArray(preview.hidden) ? preview.hidden : [];
      const merged = {
        ...base,
        shadowMode: preview.shadow !== false,
        stopped: preview.stopped === true,
        checkedAt: preview.checkedAt || null,
        nextCheckAt: preview.nextCheckAt || null,
        suggestions: previewItems,
        hiddenPreview: hiddenItems,
      };
      if (Object.hasOwn(preview, 'selection')) {
        merged.selection = preview.selection;
      } else {
        delete merged.selection;
      }
      return merged;
    }

    async function refreshPulse({ preview = false } = {}) {
      const panel = byId('pulse-panel');
      if (!panel || !getToken()) return;
      const epoch = sessionEpoch;
      const pEpoch = privacyEpoch;
      const isPrivate = Boolean(privateLocalMode || lastServerLocalOnly);
      void refreshTelemetry();
      if (preview) {
        const reqId = ++pulsePreviewRequestId;
        try {
          const qs = isPrivate ? '?privateLocal=1' : '';
          const previewRes = await api(`/api/assistant/pulse-preview${qs}`);
          if (reqId !== pulsePreviewRequestId || epoch !== sessionEpoch || pEpoch !== privacyEpoch || !getToken()) return;
          latestPulsePreview = previewRes;
          if (previewRes?.selection?.status === 'handled') pulseSuppressedOpen = true;
          renderPulse(mergePreviewIntoPulse(latestPulseState, previewRes));
        } catch (error) {
          if (reqId !== pulsePreviewRequestId || epoch !== sessionEpoch || pEpoch !== privacyEpoch) return;
          renderPulseUnavailable(error);
        }
        return;
      }
      const reqId = ++pulseStateRequestId;
      try {
        const qs = isPrivate ? '?privateLocal=1' : '';
        const res = await api(`/api/pulse${qs}`);
        if (reqId !== pulseStateRequestId || epoch !== sessionEpoch || pEpoch !== privacyEpoch || !getToken()) return;
        const pulseData = res?.pulse || (res && typeof res === 'object' ? res : null);
        renderPulse(latestPulsePreview ? mergePreviewIntoPulse(pulseData, latestPulsePreview) : pulseData);
      } catch (error) {
        if (reqId !== pulseStateRequestId || epoch !== sessionEpoch || pEpoch !== privacyEpoch) return;
        renderPulseUnavailable(error);
      }
    }

    async function runPulsePreviewAction(id, actionName, title = '', rawKind = '') {
      if (!getToken()) return;
      const reqId = ++pulsePreviewRequestId;
      const epoch = sessionEpoch;
      const pEpoch = privacyEpoch;
      const isNewYear = String(rawKind || '').toLowerCase() === 'newyear' || String(rawKind || '').toLowerCase() === 'new_year';
      const actionLabels = {
        complete: isNewYear
          ? `Markeret udført (gælder 28.–30. dec., kun denne forhåndsvisning): ${title}`
          : `Markeret udført (kun denne forhåndsvisning): ${title}`,
        snooze: `Udsat i op til 2 timer: ${title}`,
        dismiss: isNewYear
          ? `Afvist som ikke relevant (gælder 28.–30. dec.): ${title}`
          : `Afvist som ikke relevant i dag: ${title}`,
      };
      try {
        const res = await api('/api/assistant/pulse-preview', {
          method: 'POST',
          body: JSON.stringify({ id, action: actionName }),
        });
        if (reqId !== pulsePreviewRequestId || epoch !== sessionEpoch || pEpoch !== privacyEpoch || !getToken()) return;
        latestPulsePreview = res;
        if (res?.selection?.status === 'handled') pulseSuppressedOpen = true;
        if (actionName === 'undo') {
          setPulseUndo(null);
          toast('Pulse-beslutning fortrudt.');
        } else if (actionLabels[actionName]) {
          setPulseUndo({ id, action: actionName, title, message: actionLabels[actionName] });
        }
        renderPulse(mergePreviewIntoPulse(latestPulseState, res));
        document.dispatchEvent(new CustomEvent('jarvis:pulse-preview-updated', { detail: { payload: res, source: 'home' } }));
      } catch (error) {
        if (reqId !== pulsePreviewRequestId || epoch !== sessionEpoch || pEpoch !== privacyEpoch) return;
        if (Number(error?.status) === 401 || Number(error?.status) === 403) {
          renderPulseUnavailable(error);
          return;
        }
        if (Number(error?.status) === 409) {
          toast('Forslaget har ændret sig — henter seneste status.');
          await refreshPulse({ preview: true });
          return;
        }
        toast(error.message || 'Kunne ikke gemme Pulse-beslutning.');
      }
    }

    function renderPulse(pulse) {
      latestPulseState = pulse;
      const statusPill = byId('pulse-status-pill');
      const toggleBtn = byId('pulse-toggle-btn');
      const modeNote = byId('pulse-mode-note');
      const suggestionsHost = byId('pulse-suggestions-list');
      const suppressedToggle = byId('pulse-suppressed-toggle');
      const suppressedHost = byId('pulse-suppressed-list');
      const ctxRow = byId('pulse-context-row');
      const list = byId('pulse-items-list');
      if (!pulse || !list) return;

      const isPrivate = Boolean(privateLocalMode || lastServerLocalOnly || pulse.privateLocal === true);
      const isStopped = pulse.stopped === true;
      const rawSuggestions = Array.isArray(pulse.suggestions) ? pulse.suggestions : [];
      const suggestions = rawSuggestions
        .map(s => sanitizePulseSuggestion(s))
        .filter(Boolean)
        .sort((a, b) => Number(a.expired) - Number(b.expired) || b.urgencyRank - a.urgencyRank);
      const visibleSuggestions = pulse.shadowMode ? suggestions.slice(0, 1) : suggestions.slice(0, 6);
      const hiddenPreview = (Array.isArray(pulse.hiddenPreview) ? pulse.hiddenPreview : [])
        .map(item => {
          const clean = sanitizePulseSuggestion(item);
          if (!clean) return null;
          const decisionLabels = { snooze: 'Udsat', dismiss: 'Afvist', complete: 'Udført' };
          return {
            ...clean,
            decision: String(item.decision || ''),
            decisionLabel: decisionLabels[item.decision] || 'Skjult',
            snoozedUntilText: item.snoozedUntil ? pulseFormatTime(item.snoozedUntil) : '',
          };
        })
        .filter(Boolean);

      const selection = normalizePulseSelection(pulse.selection, {
        items: visibleSuggestions,
        hidden: hiddenPreview,
        stopped: isStopped,
      });
      const renderableSuggestions = (!selection.legacy && (!selection.valid || selection.status !== 'suggestion'))
        ? []
        : visibleSuggestions;
      const activeSuggestions = renderableSuggestions.filter(s => !s.expired);

      const modeInfo = isStopped
        ? {
          level: 'red',
          badge: 'Stoppet',
          note: 'ASTINUS er sat på stop: proaktive forslag er sat på pause, indtil stop ophæves.',
        }
        : presentPulseMode(
          { ...pulse, suggestions: activeSuggestions },
          { privateLocal: isPrivate, unavailable: pulse.unavailable === true, error: pulse.unavailableReason || '', selection },
        );

      const timingBits = [];
      if (pulse.checkedAt && pulseFormatTime(pulse.checkedAt)) timingBits.push(`Kontrolleret ${pulseFormatTime(pulse.checkedAt)}`);
      if (pulse.nextCheckAt && pulseFormatTime(pulse.nextCheckAt)) timingBits.push(`Næste tjek ${pulseFormatTime(pulse.nextCheckAt)}`);

      const headerPulse = byId('telemetry-pulse');
      if (headerPulse) {
        headerPulse.className = `pill pill-${modeInfo.level} mono-data`;
        headerPulse.textContent = `Pulse · ${activeSuggestions.length || Number(pulse.openCount || 0)}`;
      }
      if (statusPill) {
        statusPill.className = `pill pill-${modeInfo.level} mono-data`;
        statusPill.textContent = modeInfo.badge;
      }
      if (modeNote) {
        modeNote.textContent = timingBits.length ? `${modeInfo.note} (${timingBits.join(' · ')})` : modeInfo.note;
      }
      if (toggleBtn) {
        toggleBtn.textContent = pulse.enabled ? 'Sæt på pause' : 'Aktivér';
      }

      if (suggestionsHost) {
        if (!renderableSuggestions.length) {
          let emptyText = 'Alt er roligt lige nu — ingen proaktive forslag i dette vindue (ikke alle kilder er nødvendigvis kontrolleret).';
          if (isStopped || selection.status === 'stopped') {
            emptyText = 'Pulse-forslag er sat på pause under stop-tilstand.';
          } else if (pulse.unavailable === true) {
            emptyText = pulse.unavailableReason || 'Pulse-forslag er utilgængelige lige nu.';
          } else if (!selection.legacy) {
            if (!selection.valid || selection.status === 'unknown') {
              emptyText = 'Ukendt eller ufuldstændig udvælgelsesstatus fra serveren — ingen ekstra forslag eller handlinger vises.';
            } else if (selection.status === 'quiet_hours') {
              emptyText = 'Stilletid (22:00–06:00 dansk tid) — ingen proaktive forslag vises før næste kontrolvindue.';
            } else if (selection.status === 'handled') {
              emptyText = 'Relevante forslag er skjult af dine beslutninger. Brug Fortryd nedenfor for at gendanne et forslag.';
            } else if (selection.status === 'no_suggestion') {
              emptyText = 'Alt er roligt lige nu — intet relevant forslag i dette vindue (ikke alle kilder er nødvendigvis kontrolleret).';
            }
          }
          suggestionsHost.replaceChildren(el('span', {
            className: 'muted small-text',
            dataset: { pulseSelectionStatus: selection.status || 'legacy' },
            text: emptyText,
          }));
        } else {
          const rendered = renderableSuggestions.map(item => {
            const whyId = `pulse-why-${item.id.replace(/[^a-z0-9_-]/gi, '-')}`;
            const whyOpen = expandedPulseWhy.has(item.id);
            const localFeedback = pulseFeedbackState.get(item.id) || item.feedback || null;
            const whyBox = el('div', {
              id: whyId,
              className: `pulse-why-box${whyOpen ? '' : ' hidden'}`,
            },
            el('div', {}, el('strong', { text: 'Hvorfor nu: ' }), item.whyNow),
            item.basisLabel ? el('div', {}, el('strong', { text: 'Grundlag: ' }), item.basisLabel) : null,
            el('div', {}, el('strong', { text: 'Kilde & observation: ' }), `${item.source} · ${item.observedText}`),
            item.annualPolicyNote ? el('div', {}, el('strong', { text: 'Beslutningsregler: ' }), item.annualPolicyNote) : null,
            item.decisionWindow ? el('div', {}, el('strong', { text: 'Beslutningsvindue: ' }), item.decisionWindow) : null,
            ...item.evidence.map(ev => el('div', {},
              el('strong', { text: ev.missing ? 'Manglende evidens: ' : 'Evidens: ' }),
              `${ev.label}${ev.source ? ` (${ev.source})` : ''}${ev.observedAt ? ` · ${pulseFormatTime(ev.observedAt)}` : ''}`,
            )),
            item.missingEvidence ? el('div', {}, el('strong', { text: 'Manglende grundlag: ' }), item.missingEvidence) : null,
            el('div', {}, el('strong', { text: 'Privatliv & synlighed: ' }), item.privacyLabel),
            item.nextAction ? el('div', {}, el('strong', { text: 'Foreslået næste skridt: ' }), item.nextAction) : null);

            const whyBtn = el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              'aria-expanded': String(whyOpen),
              'aria-controls': whyId,
              text: whyOpen ? 'Skjul hvorfor' : 'Hvorfor nu?',
              onClick: () => {
                const next = !expandedPulseWhy.has(item.id);
                if (next) expandedPulseWhy.add(item.id);
                else expandedPulseWhy.delete(item.id);
                whyBox.classList.toggle('hidden', !next);
                whyBtn.setAttribute('aria-expanded', String(next));
                whyBtn.textContent = next ? 'Skjul hvorfor' : 'Hvorfor nu?';
              },
            });

            const cardClass = `pulse-suggestion-card${item.expired ? ' is-expired' : (item.urgencyRank >= 3 ? ' is-urgent' : '')}`;
            return el('article', {
              className: cardClass,
              role: 'listitem',
              dataset: { pulseSuggestion: item.id, pulseTopic: item.topic, pulseKind: item.rawKind || item.topic, pulseExpired: String(item.expired) },
            },
            el('div', { className: 'card-head' },
              el('div', { className: 'row-actions' },
                pill('neutral', item.topicLabel),
                pill(item.urgencyLevel, item.expired ? 'Udløbet' : item.urgencyLabel),
                el('strong', { text: item.title }),
              ),
              el('span', { className: 'muted small-text mono-data', text: item.expiresText }),
            ),
            el('div', { className: 'small-text', text: item.whyNow }),
            el('div', { className: 'tool-cap-meta' },
              item.basisLabel ? el('span', {}, 'Grundlag: ', el('strong', { text: item.basisLabel })) : null,
              el('span', {}, 'Kilde: ', el('strong', { text: item.source })),
              el('span', {}, 'Observeret: ', el('strong', { text: item.observedText })),
              el('span', {}, 'Område: ', el('strong', { text: item.privacyLabel })),
            ),
            item.annualPolicyNote ? el('div', { className: 'muted small-text', text: item.annualPolicyNote }) : null,
            whyBox,
            el('div', { className: 'row-actions' },
              whyBtn,
              !item.expired && item.canComplete ? el('button', {
                type: 'button',
                className: 'primary compact-btn',
                text: 'Udført',
                onClick: () => runPulsePreviewAction(item.id, 'complete', item.title, item.rawKind),
              }) : null,
              !item.expired && item.canSnooze ? el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Senere (2t)',
                onClick: () => runPulsePreviewAction(item.id, 'snooze', item.title, item.rawKind),
              }) : null,
              !item.expired && item.canDismiss ? el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Ikke relevant',
                onClick: () => runPulsePreviewAction(item.id, 'dismiss', item.title, item.rawKind),
              }) : null,
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                'aria-pressed': String(localFeedback === 'helpful'),
                text: 'Nyttigt',
                onClick: () => {
                  pulseFeedbackState.set(item.id, localFeedback === 'helpful' ? null : 'helpful');
                  renderPulse(latestPulseState);
                  toast('Feedback registreret lokalt for denne forhåndsvisning.');
                },
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                'aria-pressed': String(localFeedback === 'not_helpful'),
                text: 'Ikke nyttigt',
                onClick: () => {
                  pulseFeedbackState.set(item.id, localFeedback === 'not_helpful' ? null : 'not_helpful');
                  renderPulse(latestPulseState);
                  toast('Feedback registreret lokalt for denne forhåndsvisning.');
                },
              }),
            ));
          });
          if (!selection.legacy && selection.status === 'suggestion' && selection.deferredCount > 0) {
            rendered.push(el('div', {
              className: 'muted small-text',
              dataset: { pulseDeferred: 'true' },
              text: 'Andre forslag vurderes igen senere.',
            }));
          }
          suggestionsHost.replaceChildren(...rendered);
        }
      }

      if (suppressedToggle && suppressedHost) {
        if (!hiddenPreview.length || isStopped || selection.status === 'quiet_hours' || !selection.valid) {
          suppressedToggle.classList.add('hidden');
          suppressedHost.replaceChildren();
          suppressedHost.classList.add('hidden');
        } else {
          suppressedToggle.classList.remove('hidden');
          suppressedToggle.setAttribute('aria-expanded', String(pulseSuppressedOpen));
          suppressedToggle.textContent = pulseSuppressedOpen
            ? `Skjul håndterede forslag (${hiddenPreview.length})`
            : `Vis håndterede forslag (${hiddenPreview.length})`;
          suppressedHost.classList.toggle('hidden', !pulseSuppressedOpen);
          suppressedHost.replaceChildren(...hiddenPreview.slice(0, 8).map(item => {
            const detailBits = [item.whyNow];
            if (item.snoozedUntilText) {
              detailBits.push(`Udsat til ${item.snoozedUntilText}`);
            } else if (item.isNewYear && (item.decision === 'complete' || item.decision === 'dismiss')) {
              detailBits.push('Gælder 28.–30. dec.');
            }
            return el('div', { className: 'list-row', dataset: { pulseHidden: item.id, pulseDecision: item.decision } },
              el('div', { className: 'stack-xs' },
                el('div', { className: 'row-actions' },
                  pill('neutral', item.topicLabel),
                  pill('neutral', item.decisionLabel),
                  el('strong', { text: item.title }),
                ),
                el('span', {
                  className: 'muted small-text',
                  text: detailBits.filter(Boolean).join(' · '),
                }),
              ),
              el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Fortryd',
                onClick: () => runPulsePreviewAction(item.id, 'undo', item.title, item.rawKind),
              }),
            );
          }));
        }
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
        if (suggestions.length) {
          list.replaceChildren();
        } else {
          list.replaceChildren(el('span', {
            className: 'muted small-text',
            text: 'Ingen åbne opfølgningspunkter lige nu. Skriv i chat eller Discord for at registrere et punkt.',
          }));
        }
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

    byId('pulse-check-now-btn')?.addEventListener('click', () => {
      refreshPulse({ preview: true }).catch(() => {});
    });

    byId('pulse-suppressed-toggle')?.addEventListener('click', () => {
      pulseSuppressedOpen = !pulseSuppressedOpen;
      if (latestPulseState) renderPulse(latestPulseState);
    });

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
      const providerLabel = execProviderLabel(action?.provider);
      const fallbackFromLabel = execProviderLabel(action?.fallbackFrom);
      const metaChildren = [
        el('span', {}, 'ID: ', el('span', { className: 'decision-meta-value mono-data', text: String(action?.id || '') })),
        el('span', {}, 'Oprindelse: ', el('span', { className: 'decision-meta-value', text: actionOriginLabel(action?.origin) })),
        el('span', {}, 'Beslutningskanal: ', el('span', { className: 'decision-meta-value', text: channelLabel(action?.channel) })),
        ...(providerLabel ? [el('span', {}, 'Udbyder: ', el('span', { className: 'decision-meta-value', text: providerLabel }))] : []),
        ...(fallbackFromLabel ? [el('span', {}, 'Fallback fra: ', el('span', { className: 'decision-meta-value', text: fallbackFromLabel }))] : []),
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
      clearPulsePreviewState();
      if (byId('pulse-mode-note')) byId('pulse-mode-note').textContent = '';
      clearExecutionTrace();
      byId('daily-briefing-body')?.replaceChildren();
      for (const id of ['telemetry-net', 'telemetry-dk2', 'telemetry-pulse']) {
        const node = byId(id);
        if (node) { node.textContent = ''; node.classList.add('hidden'); }
      }
      latestPulseState = null;
    }

    let executionStepsLive = [];
    let executionDetailOpen = false;

    function clearExecutionTrace() {
      executionStepsLive = [];
      executionDetailOpen = false;
      const host = byId('chat-execution-trace');
      if (!host) return;
      host.replaceChildren();
      host.className = 'execution-trace hidden';
    }

    function renderExecutionTrace(rawTrace, { live = false } = {}) {
      const host = byId('chat-execution-trace');
      if (!host) return;
      const trace = normalizeExecutionTrace(rawTrace);
      if (!trace) {
        if (!live) clearExecutionTrace();
        return;
      }
      const cls = ['execution-trace'];
      if (trace.failedCount > 0) cls.push('has-failure');
      else if (trace.hasFallback) cls.push('has-fallback');
      else if (trace.unavailable.length > 0) cls.push('has-unavailable');
      host.className = cls.join(' ');

      const summaryPills = [];
      if (live || trace.runningCount > 0) summaryPills.push(pill('yellow', 'Kører …'));
      if (trace.provider) summaryPills.push(pill(trace.localOnly ? 'yellow' : 'neutral', `Udbyder: ${trace.provider}`));
      if (trace.hasFallback && trace.fallbackFrom) {
        summaryPills.push(pill('yellow', `Fallback: ${trace.fallbackFrom} → ${trace.provider || 'anden udbyder'}`));
      }
      if (trace.verifiedCount > 0) summaryPills.push(pill('green', `${trace.verifiedCount} bekræftet`));
      if (trace.partialCount > 0) summaryPills.push(pill('yellow', `${trace.partialCount} delvis/ukendt`));
      if (trace.failedCount > 0) summaryPills.push(pill('red', `${trace.failedCount} fejlede`));
      if (trace.unavailable.length > 0) summaryPills.push(pill('yellow', `Utilgængelig: ${trace.unavailable.join(', ')}`));

      const stepList = el('div', {
        className: `stack-xs${executionDetailOpen || live || trace.failedCount > 0 || trace.hasFallback ? '' : ' hidden'}`,
        dataset: { execSteps: 'true' },
      },
      ...(trace.fallbackReason ? [el('div', { className: 'muted small-text', text: `Fallback-årsag: ${trace.fallbackReason}` })] : []),
      ...trace.steps.map(step => el('div', { className: 'execution-trace-step', dataset: { execStatus: step.status } },
        el('div', { className: 'row-actions' },
          pill(step.level, step.statusLabel),
          el('strong', { text: step.label }),
          step.provider ? el('span', { className: 'muted small-text', text: step.fallback && step.fallbackFrom ? `${step.fallbackFrom} → ${step.provider}` : step.provider }) : null,
          step.checkedText ? el('span', { className: 'muted small-text mono-data', text: step.checkedText }) : null,
        ),
        step.note ? el('span', { className: 'muted small-text', text: step.note }) : null,
        step.receiptId ? el('div', { className: 'row-actions' },
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: `Vis kvittering (${step.receiptId})`,
            onClick: () => {
              const log = byId('decision-log');
              if (log) log.open = true;
              const input = byId('action-history-id');
              if (input) input.value = step.receiptId;
              lookupActionById(step.receiptId);
            },
          }),
        ) : null)));

      const toggleBtn = trace.steps.length ? el('button', {
        type: 'button',
        className: 'ghost compact-btn',
        'aria-expanded': String(executionDetailOpen || live || trace.failedCount > 0 || trace.hasFallback),
        text: (executionDetailOpen || live || trace.failedCount > 0 || trace.hasFallback) ? 'Skjul trin' : `Vis trin (${trace.steps.length})`,
        onClick: () => {
          executionDetailOpen = !executionDetailOpen;
          stepList.classList.toggle('hidden', !executionDetailOpen);
          toggleBtn.setAttribute('aria-expanded', String(executionDetailOpen));
          toggleBtn.textContent = executionDetailOpen ? 'Skjul trin' : `Vis trin (${trace.steps.length})`;
        },
      }) : null;

      const toolsLinkBtn = trace.unavailable.length || trace.failedCount > 0 ? el('button', {
        type: 'button',
        className: 'ghost compact-btn',
        text: 'Se værktøjsstatus',
        onClick: () => navigate('agents', { tab: 'overview' }),
      }) : null;

      host.replaceChildren(
        el('div', { className: 'row-actions' },
          ...summaryPills,
          toggleBtn,
          toolsLinkBtn,
        ),
        trace.steps.length || trace.fallbackReason ? stepList : null,
      );
    }

    function updateExecutionProgress(stepPayload) {
      if (!stepPayload) return;
      const normalized = typeof stepPayload === 'string'
        ? { label: stepPayload, status: 'running' }
        : { status: 'running', ...stepPayload };
      const existingIdx = normalized.tool
        ? executionStepsLive.findIndex(item => item.tool && item.tool === normalized.tool && item.status === 'running')
        : -1;
      if (existingIdx >= 0) executionStepsLive[existingIdx] = { ...executionStepsLive[existingIdx], ...normalized };
      else executionStepsLive = [...executionStepsLive.slice(-9), normalized];
      renderExecutionTrace({
        provider: normalized.provider || executionStepsLive.find(s => s.provider)?.provider || (privateLocalMode || lastServerLocalOnly ? 'ollama' : ''),
        fallbackFrom: normalized.fallbackFrom || '',
        fallbackReason: normalized.fallbackReason || '',
        unavailableIntegrations: normalized.unavailableIntegrations || [],
        localOnly: Boolean(privateLocalMode || lastServerLocalOnly),
        steps: executionStepsLive,
      }, { live: true });
    }

    function prefillPrompt(text) {
      const field = byId('message');
      if (!field) return;
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.focus();
    }

    function showEphemeralTurn(promptText, answerText, execution = null) {
      const cleanAnswer = String(answerText || '').trim();
      if (execution) {
        executionStepsLive = [];
        renderExecutionTrace(execution, { live: false });
      }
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
      updateExecutionProgress,
      renderExecutionTrace,
      clearExecutionTrace,
      stopVoice,
      clearState,
      prefillPrompt,
      showEphemeralTurn,
      isPrivateLocal: () => privateLocalMode,
    });
  }

  globalThis.JarvisCommandView = Object.freeze({ mount });
})();

// AI-first Start overview (?view=start) for ASTINUS v10.6 (A11).
// Consumes authenticated owner-only GET /api/assistant/start without caching or
// persisting private data. Coalesces concurrent reads, enforces card expiry,
// aborts stale requests on route leave/logout, and uses strictly safe DOM APIs.
(() => {
  if (typeof document === 'undefined') return;

  const { el, pill, getToken, formatTime } = globalThis.JarvisApi;
  const byId = id => document.getElementById(id);

  const SAFE_HREF_RE = /^\?view=(?:start|home|food|home-network|agents)(?:&(?:tab|attention)=[a-z0-9-]+)*$/;
  const PRIORITY_META = {
    important: { level: 'red', label: 'Vigtigt' },
    relevant: { level: 'yellow', label: 'Relevant' },
    information: { level: 'neutral', label: 'Info' },
  };
  const CONFIDENCE_LABELS = {
    recorded: 'Registreret',
    observed: 'Observeret',
    predicted: 'Forventet',
    planned: 'Planlagt',
  };
  const SOURCE_STATE_META = {
    ready: { level: 'green', label: 'Lokal plan klar' },
    unknown: { level: 'neutral', label: 'Ikke tjekket' },
    stale: { level: 'yellow', label: 'Forældet' },
    unavailable: { level: 'red', label: 'Utilgængelig' },
    expired_login: { level: 'red', label: 'Login udløbet' },
    outside_coverage: { level: 'neutral', label: 'Uden for dækning' },
  };
  const SOURCE_NAMES = {
    calendar: 'Kalender',
    weather: 'Vejr',
    transit: 'Transport',
  };
  const SUGGESTION_PROMPTS = [
    'Hvad skal jeg være opmærksom på i dag?',
    'Lav en rolig plan for resten af dagen',
    'Vis ugens madplan og manglende indkøb',
    'Giv mig status på hjem, Sonos og energi',
  ];

  function safeInternalHref(raw, fallback = '?view=home') {
    return typeof raw === 'string' && SAFE_HREF_RE.test(raw) ? raw : fallback;
  }

  function destinationLabel(href) {
    if (href.includes('attention=1')) return 'Åbn beslutninger';
    if (href.includes('view=food')) return 'Åbn i Mad & indkøb';
    if (href.includes('view=home-network')) return 'Åbn i Hjem & netværk';
    if (href.includes('view=agents')) return 'Åbn i Agenter';
    return 'Åbn i Planlægning';
  }

  function formatDanishDay(dayStr) {
    const parsed = typeof dayStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dayStr)
      ? new Date(`${dayStr}T12:00:00Z`)
      : new Date();
    if (!Number.isFinite(parsed.getTime())) return 'I dag';
    try {
      const formatted = new Intl.DateTimeFormat('da-DK', {
        timeZone: 'Europe/Copenhagen',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(parsed);
      return formatted.charAt(0).toUpperCase() + formatted.slice(1);
    } catch {
      return dayStr || 'I dag';
    }
  }

  function formatShortClock(iso) {
    if (!iso || !Number.isFinite(Date.parse(iso))) return 'ukendt tid';
    try {
      return new Intl.DateTimeFormat('da-DK', {
        timeZone: 'Europe/Copenhagen',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(iso));
    } catch {
      return formatTime(iso);
    }
  }

  function mount({ navigate, onPrefillPrompt, isActive }) {
    let generation = 0;
    let inFlight = null;
    let abortController = null;
    let expiryTimer = null;
    let latestPayload = null;
    let showAllCards = false;
    let lastErrorState = null;

    function clearExpiryTimer() {
      if (expiryTimer !== null) {
        clearTimeout(expiryTimer);
        expiryTimer = null;
      }
    }

    function navigateHref(href) {
      const safe = safeInternalHref(href);
      const url = new URL(safe, window.location.origin);
      const route = globalThis.JarvisNavigation.fromURL(url.href);
      navigate(route.view, {
        tab: route.tab || undefined,
        attention: route.attention || undefined,
        panel: route.panel || undefined,
      });
    }

    function updateDecisionBadges(approvals) {
      const badges = [byId('nav-decisions-badge'), byId('mobile-decisions-badge')].filter(Boolean);
      const hasCount = approvals?.state === 'ready' && Number.isSafeInteger(approvals.pending) && approvals.pending > 0;
      for (const badge of badges) {
        badge.textContent = hasCount ? String(approvals.pending) : '';
        badge.classList.toggle('hidden', !hasCount);
      }
    }

    function renderSuggestions() {
      const host = byId('start-suggestion-chips');
      if (!host) return;
      host.replaceChildren();
      for (const text of SUGGESTION_PROMPTS) {
        host.append(el('button', {
          type: 'button',
          className: 'chip',
          text,
          onClick: () => onPrefillPrompt?.(text),
        }));
      }
    }

    function renderStopBanner(assistant) {
      const banner = byId('start-stop-banner');
      if (!banner) return;
      const state = assistant?.state;
      if (state !== 'stopped' && state !== 'unknown') {
        banner.classList.add('hidden');
        banner.replaceChildren();
        return;
      }
      banner.classList.remove('hidden');
      banner.classList.toggle('start-stop-critical', state === 'stopped');
      banner.replaceChildren(
        el('div', { className: 'stack-xs' },
          el('strong', {
            text: state === 'stopped'
              ? 'ASTINUS er sat på pause (global stop)'
              : 'Stopstatus kan ikke bekræftes lige nu',
          }),
          el('span', {
            className: 'small-text',
            text: state === 'stopped'
              ? 'Automatiske handlinger og udgående opgaver er blokeret, indtil du ophæver stop under Indstillinger.'
              : 'Tjek systemstatus under Indstillinger før du forventer handlinger.',
          }),
        ),
        el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          text: 'Åbn indstillinger',
          onClick: () => navigate('agents', { tab: 'settings' }),
        }),
      );
    }

    function renderApprovalsCard(approvals) {
      const body = byId('start-approvals-body');
      const countEl = byId('start-approvals-pill');
      if (!body || !countEl) return;
      updateDecisionBadges(approvals);

      const href = safeInternalHref(approvals?.href, '?view=home&attention=1');
      if (!approvals || approvals.state !== 'ready' || !Number.isSafeInteger(approvals.pending)) {
        countEl.className = 'pill pill-yellow';
        countEl.textContent = 'Ukendt antal';
        body.replaceChildren(
          el('span', {
            className: 'small-text muted',
            text: 'Afventende beslutninger kunne ikke aflæses lige nu. Ukendt betyder ikke nul.',
          }),
          el('div', { className: 'row-actions' },
            el('a', {
              href,
              className: 'secondary compact-btn start-link-btn',
              text: 'Tjek beslutninger',
              onClick: event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigateHref(href);
              },
            }),
          ),
        );
        return;
      }

      const pending = approvals.pending;
      countEl.className = pending > 0 ? 'pill pill-yellow mono-data' : 'pill pill-neutral mono-data';
      countEl.textContent = pending === 1 ? '1 afventer' : `${pending} afventer`;

      body.replaceChildren(
        el('span', {
          className: 'small-text muted',
          text: pending > 0
            ? 'Gennemgå og godkend eller afvis i indbakken. Start-siden udfører aldrig handlinger automatisk.'
            : 'Ingen afventende beslutninger i køen lige nu.',
        }),
        el('div', { className: 'row-actions' },
          el('a', {
            href,
            className: pending > 0 ? 'primary compact-btn start-link-btn' : 'secondary compact-btn start-link-btn',
            text: pending > 0 ? 'Gennemgå beslutninger' : 'Åbn indbakke & kvitteringer',
            onClick: event => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              navigateHref(href);
            },
          }),
        ),
      );
    }

    function renderSources(sources) {
      const host = byId('start-sources-strip');
      if (!host) return;
      host.replaceChildren();
      for (const [key, label] of Object.entries(SOURCE_NAMES)) {
        const state = sources && typeof sources[key] === 'string' && Object.hasOwn(SOURCE_STATE_META, sources[key])
          ? sources[key]
          : 'unknown';
        const meta = SOURCE_STATE_META[state];
        host.append(el('span', { className: `pill pill-${meta.level} start-source-pill` },
          el('span', { className: `status-dot dot-${meta.level}`, 'aria-hidden': 'true' }),
          `${label}: ${meta.label}`,
        ));
      }
    }

    function activeCards(payload) {
      const now = Date.now();
      const raw = Array.isArray(payload?.focus?.cards) ? payload.focus.cards : [];
      return raw.filter(card => {
        if (!card || typeof card.title !== 'string' || !card.title.trim()) return false;
        const exp = Date.parse(card.expiresAt);
        return Number.isFinite(exp) && exp > now;
      }).slice(0, 5);
    }

    function renderFocusSection(payload) {
      const list = byId('start-focus-list');
      const moreBtn = byId('start-focus-more-btn');
      const metaEl = byId('start-freshness-meta');
      const dayPlanLink = byId('start-dayplan-link');
      if (!list) return;

      const dayPlanHref = safeInternalHref(payload?.focus?.href, '?view=home-network');
      if (dayPlanLink) {
        dayPlanLink.setAttribute('href', dayPlanHref);
      }

      renderSources(payload?.focus?.sources);

      if (!payload || payload.focus?.state !== 'ready') {
        if (moreBtn) moreBtn.classList.add('hidden');
        if (metaEl) {
          metaEl.textContent = lastErrorState || 'Lokal oversigt utilgængelig lige nu.';
        }
        list.replaceChildren(el('div', { className: 'start-empty-box stack-xs' },
          el('strong', { text: 'Dagens prioriteter kunne ikke hentes' }),
          el('span', {
            className: 'small-text muted',
            text: lastErrorState || 'Den lokale plan er midlertidigt utilgængelig. Brug Planlægning eller Hjem & netværk direkte.',
          }),
        ));
        return;
      }

      const cards = activeCards(payload);
      const totalRaw = Array.isArray(payload.focus.cards) ? payload.focus.cards.length : 0;
      const expiredDropped = totalRaw > cards.length;

      if (metaEl) {
        const gen = formatShortClock(payload.generatedAt);
        metaEl.textContent = expiredDropped
          ? `Opdateret kl. ${gen} · Udløbne punkter er skjult`
          : `Lokal oversigt opdateret kl. ${gen}`;
      }

      if (!cards.length) {
        if (moreBtn) moreBtn.classList.add('hidden');
        list.replaceChildren(el('div', { className: 'start-empty-box stack-xs' },
          el('strong', {
            text: expiredDropped
              ? 'Tidligere punkter er udløbet'
              : 'Ingen aktive prioriteter registreret nu',
          }),
          el('span', {
            className: 'small-text muted',
            text: expiredDropped
              ? 'Tryk på Opdater for at hente en frisk lokal oversigt.'
              : 'Ingen aktuelle punkter i den lokale oversigt. Det bekræfter ikke, at eksterne kilder er opdateret.',
          }),
        ));
        return;
      }

      const visible = showAllCards ? cards : cards.slice(0, 3);
      list.replaceChildren();
      for (const card of visible) {
        const prio = PRIORITY_META[card.priority] || PRIORITY_META.information;
        const conf = CONFIDENCE_LABELS[card.confidence] || 'Registreret';
        const href = safeInternalHref(card.href, '?view=home');
        list.append(el('article', { className: `start-focus-card start-priority-${card.priority || 'information'}` },
          el('div', { className: 'start-focus-card-head' },
            el('div', { className: 'row-actions' },
              pill(prio.level, prio.label),
              el('span', { className: 'pill pill-neutral', text: card.source }),
            ),
            el('span', {
              className: 'muted small-text mono-data',
              text: `${conf} · gyldig til ${formatShortClock(card.expiresAt)}`,
            }),
          ),
          el('h3', { className: 'start-focus-title', text: card.title }),
          card.reason ? el('span', { className: 'small-text muted start-focus-reason', text: card.reason }) : null,
          el('div', { className: 'start-focus-card-foot' },
            el('span', {
              className: 'muted small-text mono-data',
              text: `Observeret ${formatShortClock(card.observedAt)}`,
            }),
            el('a', {
              href,
              className: 'ghost compact-btn start-link-btn',
              text: destinationLabel(href),
              onClick: event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigateHref(href);
              },
            }),
          ),
        ));
      }

      if (moreBtn) {
        if (cards.length > 3) {
          moreBtn.classList.remove('hidden');
          moreBtn.textContent = showAllCards ? 'Vis færre' : `Vis alle (${cards.length})`;
          moreBtn.setAttribute('aria-expanded', String(showAllCards));
        } else {
          moreBtn.classList.add('hidden');
        }
      }
    }

    function scheduleExpiryCheck(payload) {
      clearExpiryTimer();
      if (!payload || !getToken()) return;
      const cards = activeCards(payload);
      if (!cards.length) return;
      const now = Date.now();
      let minExp = Infinity;
      for (const card of cards) {
        const exp = Date.parse(card.expiresAt);
        if (Number.isFinite(exp) && exp < minExp) minExp = exp;
      }
      if (!Number.isFinite(minExp)) return;
      const delay = Math.max(25, Math.min(minExp - now, 30 * 60_000));
      expiryTimer = setTimeout(() => {
        expiryTimer = null;
        if (!getToken()) return;
        if (latestPayload) {
          // Synchronously hide expired cards before awaiting any network refresh.
          renderFocusSection(latestPayload);
          // Keep the remaining cards on their own expiry schedule even if refresh is slow.
          scheduleExpiryCheck(latestPayload);
        }
        if (document.visibilityState === 'visible' && isActive?.()) {
          refresh();
        }
      }, delay);
    }

    function updateSidebarStatusPill(payload) {
      const statusPill = byId('astinus-status-pill');
      if (!statusPill) return;
      if (payload?.assistant?.state === 'stopped') {
        statusPill.className = 'pill pill-red mono-data';
        statusPill.replaceChildren(
          el('span', { className: 'status-dot dot-red', 'aria-hidden': 'true' }),
          el('span', { text: 'Stoppet' }),
        );
        return;
      }
      if (payload?.approvals?.state === 'ready' && Number.isSafeInteger(payload.approvals.pending) && payload.approvals.pending > 0) {
        statusPill.className = 'pill pill-yellow mono-data';
        statusPill.replaceChildren(
          el('span', { className: 'status-dot dot-yellow', 'aria-hidden': 'true' }),
          el('span', { text: `${payload.approvals.pending} afventer` }),
        );
        return;
      }
      if (payload?.assistant?.state === 'not_stopped') {
        statusPill.className = 'pill pill-green mono-data';
        statusPill.replaceChildren(
          el('span', { className: 'status-dot dot-green', 'aria-hidden': 'true' }),
          el('span', { text: 'Klar' }),
        );
        return;
      }
      statusPill.className = 'pill pill-neutral mono-data';
      statusPill.replaceChildren(
        el('span', { className: 'status-dot dot-neutral', 'aria-hidden': 'true' }),
        el('span', { text: 'Status ukendt' }),
      );
    }

    function renderAll(payload) {
      const dateEl = byId('start-date-heading');
      if (dateEl) dateEl.textContent = formatDanishDay(payload?.day);
      updateSidebarStatusPill(payload);
      renderStopBanner(payload?.assistant || { state: 'unknown' });
      renderFocusSection(payload);
      renderApprovalsCard(payload?.approvals);
      scheduleExpiryCheck(payload);
    }

    function refresh() {
      const sessionToken = getToken();
      if (!sessionToken) return Promise.resolve(null);
      if (inFlight) return inFlight;

      const reqGen = ++generation;
      abortController?.abort();
      abortController = new AbortController();
      const controller = abortController;
      const refreshBtn = byId('start-refresh-btn');
      if (refreshBtn) refreshBtn.disabled = true;

      let myPromise = null;
      myPromise = (async () => {
        try {
          const authHeaders = {};
          if (sessionToken && !globalThis.JarvisApi.isCookieSession(sessionToken)) {
            authHeaders.Authorization = `Bearer ${sessionToken}`;
          }
          const resp = await fetch('/api/assistant/start', {
            method: 'GET',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: authHeaders,
            signal: controller.signal,
          });
          if (reqGen !== generation || sessionToken !== getToken()) return null;
          if (resp.status === 401) {
            clearState();
            globalThis.JarvisApi.notifyUnauthorized?.(sessionToken);
            return null;
          }
          if (!resp.ok) {
            lastErrorState = resp.status === 404
              ? 'Start-oversigten afventer v10.6 backend-ruten (/api/assistant/start). Alle andre visninger og samtalen virker som normalt.'
              : `Kunne ikke hente lokal startoversigt (HTTP ${resp.status}).`;
            latestPayload = null;
            renderAll(null);
            return null;
          }
          const data = await resp.json();
          if (reqGen !== generation || sessionToken !== getToken()) return null;
          lastErrorState = null;
          latestPayload = data;
          renderAll(data);
          return data;
        } catch (error) {
          if (error?.name === 'AbortError' || reqGen !== generation || sessionToken !== getToken()) return null;
          lastErrorState = 'Forbindelsesfejl ved hentning af lokal oversigt.';
          // Fail closed on network error; do not present cached focus or status as current.
          latestPayload = null;
          renderAll(null);
          return null;
        } finally {
          if (abortController === controller) abortController = null;
          if (inFlight === myPromise) inFlight = null;
          if (reqGen === generation && refreshBtn) refreshBtn.disabled = false;
        }
      })();

      inFlight = myPromise;
      return myPromise;
    }

    function leave() {
      generation += 1;
      abortController?.abort();
      abortController = null;
      inFlight = null;
      clearExpiryTimer();
      const refreshBtn = byId('start-refresh-btn');
      if (refreshBtn) refreshBtn.disabled = false;
    }

    function clearState() {
      leave();
      latestPayload = null;
      showAllCards = false;
      lastErrorState = null;
      const dateEl = byId('start-date-heading');
      if (dateEl) dateEl.textContent = '';
      const stopBanner = byId('start-stop-banner');
      if (stopBanner) {
        stopBanner.classList.add('hidden');
        stopBanner.replaceChildren();
      }
      byId('start-focus-list')?.replaceChildren();
      byId('start-sources-strip')?.replaceChildren();
      byId('start-approvals-body')?.replaceChildren();
      const countEl = byId('start-approvals-pill');
      if (countEl) countEl.textContent = 'Henter …';
      const metaEl = byId('start-freshness-meta');
      if (metaEl) metaEl.textContent = '';
      byId('start-focus-more-btn')?.classList.add('hidden');
      updateDecisionBadges(null);
    }

    byId('start-refresh-btn')?.addEventListener('click', () => {
      refresh();
    });

    byId('start-focus-more-btn')?.addEventListener('click', () => {
      showAllCards = !showAllCards;
      if (latestPayload) renderFocusSection(latestPayload);
    });

    byId('start-dayplan-link')?.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigateHref(event.currentTarget.getAttribute('href') || '?view=home-network');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !getToken() || !isActive?.()) return;
      if (!latestPayload) {
        refresh();
        return;
      }
      const rawCount = Array.isArray(latestPayload.focus?.cards) ? latestPayload.focus.cards.length : 0;
      if (activeCards(latestPayload).length < rawCount) {
        renderFocusSection(latestPayload);
        scheduleExpiryCheck(latestPayload);
        refresh();
      }
    });

    renderSuggestions();

    return Object.freeze({
      refresh,
      leave,
      clearState,
    });
  }

  globalThis.JarvisStartView = Object.freeze({ mount });
})();

// ASTINUS v11.0 Frontend Foundation: Proactive Pulse on Start (Step 2),
// Agent Activity & Tool Usage Visibility (Step 5 + A10 C28 receipts), and
// Monitoring & Insights (Company Watchlist, Security Events, Personal News).
// Read-only on load, strictly safe DOM APIs, fail-closed on 401/403/404/offline,
// exact session/generation guards on async mutations, zero local persistence,
// and full clearState() wipe on logout.
(() => {
  if (typeof document === 'undefined') return;

  const { api, el, pill, toast, getToken } = globalThis.JarvisApi;
  const byId = id => document.getElementById(id);

  function setPill(node, level, text) {
    if (!node) return;
    node.className = `pill pill-${level || 'neutral'}`;
    node.textContent = String(text || '');
  }

  function formatTimeSafe(iso) {
    if (!iso) return '';
    if (globalThis.JarvisActionHistory?.formatCopenhagenTime) {
      return globalThis.JarvisActionHistory.formatCopenhagenTime(iso);
    }
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('da-DK', { hour: '2-digit', minute: '2-digit' });
  }

  function stageInfo(stage) {
    if (globalThis.JarvisActionHistory?.stagePresentation) {
      return globalThis.JarvisActionHistory.stagePresentation(stage);
    }
    const s = String(stage || '').toLowerCase();
    if (s === 'executed') return { level: 'green', label: 'Udført', note: '' };
    if (s === 'approved') return { level: 'neutral', label: 'Godkendt (kun beslutning)', note: '' };
    if (s === 'executing' || s === 'accepted' || s === 'pending') return { level: 'yellow', label: 'Aktiv', note: '' };
    if (s === 'failed' || s === 'stopped' || s === 'unknown' || s === 'partial') return { level: 'red', label: 'Kræver tjek', note: '' };
    return { level: 'neutral', label: 'Registreret', note: '' };
  }

  const HUB_STATUS_META = {
    queued: { level: 'neutral', label: 'I kø', active: true },
    claimed: { level: 'yellow', label: 'Tildelt', active: true },
    running: { level: 'yellow', label: 'Kører', active: true },
    waiting_approval: { level: 'red', label: 'Afventer godkendelse', active: true },
    completed: { level: 'green', label: 'Færdig', active: false },
    failed: { level: 'red', label: 'Fejlet', active: false },
    cancelled: { level: 'neutral', label: 'Annulleret', active: false },
  };

  function hubStatusInfo(status) {
    const key = String(status || '').toLowerCase();
    return HUB_STATUS_META[key] || { level: 'neutral', label: 'Ukendt status', active: false };
  }

  function channelLabel(value) {
    const map = {
      web: 'Web',
      discord: 'Discord',
      voice: 'Stemme',
      background: 'Baggrund',
      auto: 'Automatisk',
    };
    const key = String(value || '').toLowerCase();
    return map[key] || 'Ikke registreret';
  }

  function isExpiredIso(iso) {
    if (!iso) return false;
    const ts = Date.parse(iso);
    return Number.isFinite(ts) && ts <= Date.now();
  }

  function mount({ isStartActive, isAgentsActive } = {}) {
    let sessionEpoch = 0;
    let readGen = 0;
    let pulseReqSeq = 0;
    let pulseCheckOwner = 0;
    let pulseWriteOwner = 0;
    let pulseUndoState = null;
    let latestPulsePayload = null;
    let pulseExpiryTimer = null;
    let evalReqSeq = 0;
    let evalWriteOwner = 0;
    let latestEvalPayload = null;
    const selectedEvalTopics = new Set();
    let latestActivityState = { actionsData: null, hubData: null, actionsError: null, hubError: null };
    let activityFilter = 'all';
    let activityQuery = '';

    const KNOWN_SELECTION_STATUSES = new Set([
      '',
      'suggestion',
      'no_suggestion',
      'none',
      'handled',
      'quiet_hours',
      'quiet',
      'paused',
      'stopped',
      'stale',
      'unavailable',
    ]);

    function clearPulseExpiryTimer() {
      if (pulseExpiryTimer) {
        clearTimeout(pulseExpiryTimer);
        pulseExpiryTimer = null;
      }
    }

    function schedulePulseExpiryCheck(data) {
      clearPulseExpiryTimer();
      if (!data || !getToken()) return;
      const rawItems = Array.isArray(data?.items) ? data.items
        : (Array.isArray(data?.suggestions) ? data.suggestions : []);
      const now = Date.now();
      let earliestMs = Infinity;
      for (const item of rawItems) {
        if (!item?.expiresAt) continue;
        const ts = Date.parse(item.expiresAt);
        if (Number.isFinite(ts) && ts > now && ts < earliestMs) {
          earliestMs = ts;
        }
      }
      if (!Number.isFinite(earliestMs)) return;
      const epoch = sessionEpoch;
      const sessionToken = getToken();
      const delay = Math.max(10, Math.min(earliestMs - now + 5, 2147483647));
      pulseExpiryTimer = setTimeout(() => {
        pulseExpiryTimer = null;
        if (epoch !== sessionEpoch || sessionToken !== getToken() || !getToken()) return;
        if (latestPulsePayload) {
          if (pulseUndoState) {
            const items = Array.isArray(latestPulsePayload?.items) ? latestPulsePayload.items
              : (Array.isArray(latestPulsePayload?.suggestions) ? latestPulsePayload.suggestions : []);
            const undoItem = items.find(i => String(i?.id || '') === String(pulseUndoState.id));
            if (undoItem && isExpiredIso(undoItem.expiresAt)) pulseUndoState = null;
          }
          renderStartPulse(latestPulsePayload, null);
        }
      }, delay);
      pulseExpiryTimer.unref?.();
    }

    function renderPulseUndo() {
      const undoEl = byId('start-pulse-undo');
      if (!undoEl) return;
      if (!pulseUndoState || !getToken()) {
        undoEl.classList.add('hidden');
        undoEl.replaceChildren();
        return;
      }
      undoEl.classList.remove('hidden');
      undoEl.replaceChildren(
        el('span', { class: 'muted small-text' }, pulseUndoState.message),
        el('button', {
          type: 'button',
          class: 'ghost compact-btn',
          disabled: pulseWriteOwner !== 0 ? 'disabled' : null,
          onClick: () => submitPulseFeedback(pulseUndoState.id, 'undo', pulseUndoState.title),
        }, 'Fortryd'),
      );
    }

    const EVAL_TOPIC_LABELS = {
      rain: 'Regn',
      snow: 'Sne',
      laundry: 'Vasketøj',
      game: 'Spil / D&D',
      newYear: 'Nytår',
      price: 'Tilbud',
    };

    const EVAL_STATUS_META = {
      off: { level: 'neutral', label: 'Ikke startet' },
      collecting: { level: 'yellow', label: 'Indsamler (7 dage)' },
      paused: { level: 'neutral', label: 'Sat på pause' },
      complete: { level: 'green', label: 'Afsluttet · klar til gennemgang' },
    };

    function renderPulseEvaluation(data, error) {
      const pillEl = byId('start-pulse-eval-pill');
      const barEl = byId('start-pulse-eval-bar');
      const reviewEl = byId('start-pulse-eval-review');
      const topicsEl = byId('start-pulse-eval-topics');
      const actionsEl = byId('start-pulse-eval-actions');
      if (!barEl) return;

      if (error || !data) {
        latestEvalPayload = null;
        const code = Number(error?.status);
        setPill(pillEl, code === 404 ? 'neutral' : 'red', code === 404 ? 'Afventer backend' : 'Utilgængelig');
        barEl.textContent = code === 401 || code === 403
          ? 'Log ind som ejer for at administrere 7-dages privat Pulse-evaluering.'
          : code === 404
            ? '7-dages evalueringsrute (/api/assistant/pulse-evaluation) er ikke aktiveret på backend endnu (0 udgående beskeder).'
            : 'Kunne ikke hente 7-dages evalueringsstatus lige nu. Ingen data indsamles under stop eller offline.';
        reviewEl?.replaceChildren();
        topicsEl?.replaceChildren();
        actionsEl?.replaceChildren();
        return;
      }

      const status = String(data.status || '').toLowerCase();
      const meta = EVAL_STATUS_META[status];
      if (!meta) {
        latestEvalPayload = null;
        setPill(pillEl, 'red', 'Ukendt status');
        barEl.textContent = 'Ukendt evalueringsstatus fra backend — fejler lukket uden skrivning.';
        reviewEl?.replaceChildren();
        topicsEl?.replaceChildren();
        actionsEl?.replaceChildren();
        return;
      }

      latestEvalPayload = data;
      setPill(pillEl, meta.level, meta.label);

      const available = Array.isArray(data.availableTopics) ? data.availableTopics : ['rain', 'snow', 'laundry', 'game', 'newYear', 'price'];
      const activeTopics = Array.isArray(data.topics) ? data.topics : [];
      const samples = Array.isArray(data.samples) ? data.samples : [];
      const feedback = Array.isArray(data.feedback) ? data.feedback : [];
      const feedbackTotal = feedback.reduce((sum, f) => sum + Number(f?.count || 0), 0);

      const bits = ['Shadow mode · 0 udgående beskeder (ingen notifikations-tilmelding)'];
      if (status !== 'off') {
        bits.push(`${samples.length} målinger · ${feedbackTotal} beslutninger`);
        if (data.startedAt && formatTimeSafe(data.startedAt)) bits.push(`Startet ${formatTimeSafe(data.startedAt)}`);
        if (data.endsAt && formatTimeSafe(data.endsAt)) bits.push(`Slutter ${formatTimeSafe(data.endsAt)}`);
        if (data.eraseAt && formatTimeSafe(data.eraseAt)) bits.push(`Slettes ${formatTimeSafe(data.eraseAt)}`);
      }
      if (status === 'off') {
        bits.push('Vælg emner nedenfor og bekræft start. Ingen data under stop/offline; tom måling bekræfter ikke alle kilder.');
      } else if (status === 'paused' || status === 'complete') {
        bits.push('Slet applikationshistorik før ny evaluering (sletter ikke historiske krypterede backups).');
      } else {
        bits.push('Ingen data under stop/offline; tom måling bekræfter ikke alle kilder.');
      }
      barEl.textContent = bits.join(' · ');

      if (reviewEl) {
        if (status === 'off') {
          reviewEl.replaceChildren();
        } else {
          const outsideCount = samples.filter(s => String(s?.status || '') === 'outside_selected_topics').length;
          const noSugCount = samples.filter(s => String(s?.status || '') === 'no_suggestion').length;
          const matchedCount = Math.max(0, samples.length - outsideCount - noSugCount);
          const latestSampleAt = samples.length ? formatTimeSafe(samples[samples.length - 1]?.checkedAt) : '';
          const byAction = { complete: 0, snooze: 0, dismiss: 0, undo: 0 };
          for (const f of feedback) {
            const k = String(f?.action || '').toLowerCase();
            if (Object.hasOwn(byAction, k)) byAction[k] += Number(f?.count || 0);
          }
          const reviewChips = [
            el('span', {}, `Målinger: ${matchedCount} forslag · ${noSugCount} uden forslag · ${outsideCount} uden for valgte emner`),
            el('span', {}, `Beslutninger: ${byAction.complete} udført · ${byAction.snooze} udsat · ${byAction.dismiss} afvist · ${byAction.undo} fortrudt`),
          ];
          if (latestSampleAt) reviewChips.push(el('span', {}, `Seneste måling: ${latestSampleAt}`));
          reviewEl.replaceChildren(...reviewChips);
        }
      }

      if (topicsEl) {
        if (status === 'off') {
          topicsEl.replaceChildren(...available.map(topic => {
            const selected = selectedEvalTopics.has(topic);
            return el('button', {
              type: 'button',
              class: `secondary compact-btn${selected ? ' active' : ''}`,
              'data-eval-topic': topic,
              'aria-pressed': selected ? 'true' : 'false',
              disabled: evalWriteOwner !== 0 ? 'disabled' : null,
              onClick: () => {
                if (evalWriteOwner !== 0) return;
                if (selectedEvalTopics.has(topic)) selectedEvalTopics.delete(topic);
                else selectedEvalTopics.add(topic);
                renderPulseEvaluation(latestEvalPayload, null);
              },
            }, EVAL_TOPIC_LABELS[topic] || topic);
          }));
        } else {
          topicsEl.replaceChildren(...activeTopics.map(t => pill('neutral', EVAL_TOPIC_LABELS[t] || t)));
        }
      }

      if (actionsEl) {
        if (status === 'off') {
          const canStart = selectedEvalTopics.size > 0 && evalWriteOwner === 0;
          actionsEl.replaceChildren(
            el('button', {
              type: 'button',
              id: 'start-pulse-eval-start-btn',
              class: 'primary compact-btn',
              disabled: canStart ? null : 'disabled',
              onClick: () => submitPulseEvaluation('start', [...selectedEvalTopics]),
            }, 'Start 7-dages evaluering'),
          );
        } else if (status === 'collecting') {
          actionsEl.replaceChildren(
            el('button', {
              type: 'button',
              id: 'start-pulse-eval-pause-btn',
              class: 'secondary compact-btn',
              disabled: evalWriteOwner !== 0 ? 'disabled' : null,
              onClick: () => submitPulseEvaluation('pause'),
            }, 'Afslut tidligt (pause)'),
            el('button', {
              type: 'button',
              id: 'start-pulse-eval-delete-btn',
              class: 'ghost compact-btn',
              disabled: evalWriteOwner !== 0 ? 'disabled' : null,
              onClick: () => submitPulseEvaluation('delete'),
            }, 'Slet historik'),
          );
        } else {
          actionsEl.replaceChildren(
            el('button', {
              type: 'button',
              id: 'start-pulse-eval-delete-btn',
              class: 'secondary compact-btn',
              disabled: evalWriteOwner !== 0 ? 'disabled' : null,
              onClick: () => submitPulseEvaluation('delete'),
            }, 'Slet historik'),
          );
        }
      }
    }

    async function submitPulseEvaluation(action, topics = null) {
      const sessionToken = getToken();
      if (!sessionToken || evalWriteOwner !== 0) return;
      const writeId = ++evalReqSeq;
      const epoch = sessionEpoch;
      evalWriteOwner = writeId;
      if (latestEvalPayload) renderPulseEvaluation(latestEvalPayload, null);
      try {
        const body = { action, confirm: true };
        if (action === 'start') body.topics = Array.isArray(topics) ? topics : [];
        const res = await api('/api/assistant/pulse-evaluation', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (epoch !== sessionEpoch || sessionToken !== getToken() || !getToken()) return;
        if (evalWriteOwner === writeId) evalWriteOwner = 0;
        if (action === 'delete') selectedEvalTopics.clear();
        const msg = action === 'start'
          ? '7-dages privat Pulse-evaluering startet (0 udgående beskeder).'
          : action === 'pause'
            ? '7-dages Pulse-evaluering sat på pause (bevarer historik til gennemgang).'
            : 'Applikationshistorik for Pulse-evaluering slettet (historiske krypterede backups påvirkes ikke).';
        toast(msg);
        renderPulseEvaluation(res, null);
      } catch (err) {
        if (epoch !== sessionEpoch || sessionToken !== getToken() || !getToken()) return;
        if (evalWriteOwner === writeId) evalWriteOwner = 0;
        if (Number(err?.status) === 401 || Number(err?.status) === 403) {
          renderPulseEvaluation(null, err);
          return;
        }
        if (latestEvalPayload) renderPulseEvaluation(latestEvalPayload, null);
        toast(err?.message || 'Kunne ikke opdatere 7-dages Pulse-evaluering.');
      }
    }

    function renderStartPulse(data, error) {
      const pillEl = byId('start-pulse-pill');
      const noteEl = byId('start-pulse-note');
      const listEl = byId('start-pulse-list');
      if (!listEl) return;

      clearPulseExpiryTimer();

      if (error || !data) {
        latestPulsePayload = null;
        pulseUndoState = null;
        const code = Number(error?.status);
        setPill(pillEl, code === 404 ? 'neutral' : 'red', code === 404 ? 'Ikke aktiveret' : 'Utilgængelig');
        if (noteEl) {
          noteEl.textContent = code === 401 || code === 403
            ? 'Log ind som ejer for at se privat Pulse-forhåndsvisning.'
            : 'Kunne ikke hente Pulse-forslag lige nu. Ingen kilder frikendes.';
        }
        listEl.replaceChildren();
        renderPulseUndo();
        return;
      }

      latestPulsePayload = data;
      const selStatus = String(data?.selection?.status || '').toLowerCase();
      const deferredCount = Number(data?.selection?.deferredCount || 0);
      const unknownStatus = selStatus !== '' && !KNOWN_SELECTION_STATUSES.has(selStatus);
      const stopped = data?.stopped === true || selStatus === 'stopped';
      const paused = data?.enabled === false || data?.paused === true || selStatus === 'paused';
      const quiet = data?.quietHours === true || selStatus === 'quiet_hours' || selStatus === 'quiet';
      const stale = data?.stale === true || selStatus === 'stale';
      const unavailable = data?.unavailable === true || selStatus === 'unavailable' || unknownStatus;
      const handled = selStatus === 'handled';

      const timingBits = [];
      if (data?.checkedAt && formatTimeSafe(data.checkedAt)) timingBits.push(`Kontrolleret ${formatTimeSafe(data.checkedAt)}`);
      if (data?.nextCheckAt && formatTimeSafe(data.nextCheckAt)) timingBits.push(`Næste tjek ${formatTimeSafe(data.nextCheckAt)}`);
      const timingSuffix = timingBits.length ? ` · ${timingBits.join(' · ')}` : '';

      if (stopped) {
        pulseUndoState = null;
        setPill(pillEl, 'red', 'Stoppet');
        if (noteEl) noteEl.textContent = `ASTINUS er sat på stop: proaktive forslag er sat på pause${timingSuffix}.`;
        listEl.replaceChildren();
        renderPulseUndo();
        return;
      }

      if (unavailable) {
        pulseUndoState = null;
        setPill(pillEl, 'red', 'Utilgængelig');
        if (noteEl) noteEl.textContent = `Pulse-status er utilgængelig eller ukendt${timingSuffix}. Ingen kilder frikendes.`;
        listEl.replaceChildren();
        renderPulseUndo();
        return;
      }

      if (quiet) {
        pulseUndoState = null;
        setPill(pillEl, 'neutral', 'Stilletid');
        if (noteEl) noteEl.textContent = `Stilletid aktiv: proaktive forslag holdes tilbage${timingSuffix}.`;
        listEl.replaceChildren();
        renderPulseUndo();
        return;
      }

      if (paused) {
        pulseUndoState = null;
        setPill(pillEl, 'neutral', 'Pause');
        if (noteEl) noteEl.textContent = `Pulse er på pause (privat forhåndsvisning)${timingSuffix}.`;
        listEl.replaceChildren();
        renderPulseUndo();
        return;
      }

      if (stale) {
        pulseUndoState = null;
        setPill(pillEl, 'yellow', 'Forældet');
        if (noteEl) noteEl.textContent = `Pulse-data er forældede${timingSuffix}. Opdater for at tjekke igen.`;
        listEl.replaceChildren();
        renderPulseUndo();
        return;
      }

      const rawItems = Array.isArray(data?.items) ? data.items
        : (Array.isArray(data?.suggestions) ? data.suggestions : []);
      const visible = rawItems
        .filter(item => item && item.title && !isExpiredIso(item.expiresAt))
        .slice(0, 3);

      if (visible.length === 0) {
        if (handled) {
          setPill(pillEl, 'green', 'Håndteret');
          if (noteEl) noteEl.textContent = `Aktuelle forslag er håndteret i denne forhåndsvisning${timingSuffix}.`;
        } else {
          setPill(pillEl, 'green', 'Ingen forslag');
          if (noteEl) noteEl.textContent = `Ingen aktive proaktive forslag lige nu${timingSuffix} — dette bekræfter ikke, at alle eksterne kilder er kontrolleret.`;
        }
        listEl.replaceChildren();
        renderPulseUndo();
        return;
      }

      const deferredText = deferredCount > 0 ? ` · ${deferredCount} udskudt` : '';
      setPill(pillEl, 'yellow', `${visible.length} forslag`);
      if (noteEl) {
        noteEl.textContent = `Privat forhåndsvisning${deferredText}${timingSuffix} · beslutninger her gælder kun forhåndsvisningen og udfører aldrig eksterne handlinger.`;
      }

      listEl.replaceChildren(...visible.map(item => {
        const urgency = String(item.urgency || item.priority || 'normal').toLowerCase();
        const badgeLevel = urgency === 'high' || urgency === 'important' ? 'red' : (urgency === 'medium' || urgency === 'relevant' ? 'yellow' : 'neutral');
        const badgeLabel = urgency === 'high' || urgency === 'important' ? 'Vigtigt' : (urgency === 'medium' || urgency === 'relevant' ? 'Relevant' : 'Forslag');
        const itemId = String(item.id || '');
        const whyText = String(item.whyNow || item.reason || item.summary || '').trim();
        const sourceText = Array.isArray(item.sources)
          ? item.sources.filter(Boolean).join(', ')
          : String(item.source || '').trim();
        const timingText = String(item.timing || '').trim() || (item.relevantAt ? formatTimeSafe(item.relevantAt) : '');
        const expiresText = item.expiresAt ? formatTimeSafe(item.expiresAt) : '';

        const metaBits = [];
        if (sourceText) metaBits.push(`Kilde: ${sourceText}`);
        if (timingText) metaBits.push(`Tid: ${timingText}`);
        if (expiresText) metaBits.push(`Udløber: ${expiresText}`);

        const actionsRow = itemId ? el('div', { class: 'row-actions' },
          el('button', {
            type: 'button',
            class: 'secondary compact-btn',
            disabled: pulseWriteOwner !== 0 ? 'disabled' : null,
            onClick: () => submitPulseFeedback(itemId, 'complete', String(item.title), item.expiresAt),
          }, 'Udført'),
          el('button', {
            type: 'button',
            class: 'secondary compact-btn',
            disabled: pulseWriteOwner !== 0 ? 'disabled' : null,
            onClick: () => submitPulseFeedback(itemId, 'snooze', String(item.title), item.expiresAt),
          }, 'Udsæt 2t'),
          el('button', {
            type: 'button',
            class: 'ghost compact-btn',
            disabled: pulseWriteOwner !== 0 ? 'disabled' : null,
            onClick: () => submitPulseFeedback(itemId, 'dismiss', String(item.title), item.expiresAt),
          }, 'Afvis'),
        ) : null;

        return el('article', { class: 'v11-pulse-item stack-xs' },
          el('div', { class: 'card-head' },
            el('strong', {}, String(item.title)),
            pill(badgeLevel, badgeLabel),
          ),
          whyText ? el('div', { class: 'muted small-text' }, `Hvorfor nu? ${whyText}`) : null,
          metaBits.length ? el('div', { class: 'v11-activity-meta muted small-text' }, ...metaBits.map(b => el('span', {}, b))) : null,
          actionsRow,
        );
      }));
      renderPulseUndo();
      schedulePulseExpiryCheck(data);
    }

    async function submitPulseFeedback(id, actionName, title, expiresAt = null) {
      const sessionToken = getToken();
      if (!sessionToken || !id || pulseWriteOwner !== 0) return;
      if (actionName !== 'undo' && isExpiredIso(expiresAt)) {
        if (latestPulsePayload) renderStartPulse(latestPulsePayload, null);
        return;
      }
      const writeId = ++pulseReqSeq;
      const epoch = sessionEpoch;
      pulseCheckOwner = 0;
      const checkBtn = byId('start-pulse-check-btn');
      if (checkBtn) checkBtn.disabled = false;
      pulseWriteOwner = writeId;
      if (latestPulsePayload) renderStartPulse(latestPulsePayload, null);
      try {
        const res = await api('/api/assistant/pulse-preview', {
          method: 'POST',
          body: JSON.stringify({ id, action: actionName }),
        });
        if (epoch !== sessionEpoch || sessionToken !== getToken() || !getToken()) return;
        if (pulseWriteOwner === writeId) pulseWriteOwner = 0;
        if (actionName === 'undo') {
          pulseUndoState = null;
          toast('Pulse-beslutning fortrudt.');
        } else {
          const msg = actionName === 'complete'
            ? `Markeret udført (kun forhåndsvisning): ${title}`
            : actionName === 'snooze'
              ? `Udsat i op til 2 timer: ${title}`
              : `Afvist som ikke relevant: ${title}`;
          pulseUndoState = { id, action: actionName, title, message: msg };
          toast(msg);
        }
        renderStartPulse(res, null);
        document.dispatchEvent(new CustomEvent('jarvis:pulse-preview-updated', { detail: { payload: res, source: 'start' } }));
      } catch (err) {
        if (epoch !== sessionEpoch || sessionToken !== getToken() || !getToken()) return;
        if (pulseWriteOwner === writeId) pulseWriteOwner = 0;
        if (Number(err?.status) === 401 || Number(err?.status) === 403) {
          renderStartPulse(null, err);
          return;
        }
        if (latestPulsePayload) renderStartPulse(latestPulsePayload, null);
        toast(err?.message || 'Kunne ikke gemme Pulse-feedback.');
      }
    }

    function extractHubTasks(hubData) {
      if (!hubData || hubData._error || hubData.ok === false) return null;
      if (Array.isArray(hubData?.hub?.tasks)) return hubData.hub.tasks;
      if (Array.isArray(hubData?.tasks)) return hubData.tasks;
      return null;
    }

    function extractActions(actionsData) {
      if (!actionsData || actionsData._error) return null;
      if (Array.isArray(actionsData?.actions)) return actionsData.actions;
      return null;
    }

    function renderActivityTargets(state) {
      latestActivityState = state;
      const { actionsData, hubData, actionsError, hubError } = state;
      const startPill = byId('start-activity-pill');
      const startList = byId('start-activity-list');
      const agentsPill = byId('agents-activity-pill');
      const agentsSummary = byId('agents-activity-summary');
      const agentsList = byId('agents-activity-list');

      const hubTasks = extractHubTasks(hubData);
      const actions = extractActions(actionsData);
      const hubUnavailable = hubTasks === null || Boolean(hubError);
      const actionsUnavailable = actions === null || Boolean(actionsError);

      if (hubUnavailable && actionsUnavailable) {
        setPill(startPill, 'red', 'Utilgængelig');
        setPill(agentsPill, 'red', 'Utilgængelig');
        if (startList) startList.replaceChildren(el('div', { class: 'muted small-text' }, 'Kunne ikke hente agentaktivitet eller handlingskvitteringer.'));
        if (agentsSummary) agentsSummary.textContent = 'Både Agent Hub og C28-kvitteringslog er utilgængelige lige nu.';
        if (agentsList) agentsList.replaceChildren();
        return;
      }

      const safeHubTasks = hubTasks || [];
      const safeActions = actions || [];

      const dedupHub = [];
      const seenHub = new Set();
      for (const t of safeHubTasks) {
        if (!t) continue;
        const key = String(t.id || `${t.title || ''}:${t.createdAt || ''}`);
        if (seenHub.has(key)) continue;
        seenHub.add(key);
        dedupHub.push(t);
      }

      const dedupActions = [];
      const seenActions = new Set();
      for (const a of safeActions) {
        if (!a) continue;
        const key = String(a.id || '');
        if (key && seenActions.has(key)) continue;
        if (key) seenActions.add(key);
        dedupActions.push(a);
      }

      const activeHubTasks = dedupHub.filter(t => hubStatusInfo(t.status).active);
      const waitingApprovalCount = dedupHub.filter(t => String(t.status || '').toLowerCase() === 'waiting_approval').length;
      const activeActions = dedupActions.filter(a => ['executing', 'accepted', 'pending'].includes(String(a?.stage || '').toLowerCase()));
      const activeTotal = activeHubTasks.length + activeActions.length;

      const partialWarn = hubUnavailable || actionsUnavailable;
      const pillLevel = waitingApprovalCount > 0 ? 'red' : (activeTotal > 0 ? 'yellow' : (partialWarn ? 'yellow' : (dedupActions.length > 0 || dedupHub.length > 0 ? 'green' : 'neutral')));
      const pillText = activeTotal > 0
        ? `${activeTotal} aktive`
        : (partialWarn ? 'Delvist tilgængelig' : `${dedupActions.length + dedupHub.length} seneste`);
      setPill(startPill, pillLevel, pillText);
      setPill(agentsPill, pillLevel, pillText);

      if (agentsSummary) {
        const parts = [];
        if (hubUnavailable) parts.push('Agent Hub utilgængelig');
        else parts.push(`${activeHubTasks.length} aktive agent-opgaver${waitingApprovalCount > 0 ? ` (${waitingApprovalCount} afventer godkendelse)` : ''}`);
        if (actionsUnavailable) parts.push('C28-kvitteringslog utilgængelig');
        else parts.push(`${dedupActions.length} af ${Number(actionsData?.total || dedupActions.length)} C28-kvitteringer`);
        parts.push('Skrivebeskyttet oversigt — godkendelser sker i Web UI eller privat Discord DM.');
        agentsSummary.textContent = parts.join(' · ');
      }

      const buildItem = (entry) => {
        if (entry.source === 'hub') {
          const info = hubStatusInfo(entry.status);
          const peerName = String(entry.assignedPeerName || entry.target || entry.peer || 'Ikke oplyst');
          const timeStr = formatTimeSafe(entry.completedAt || entry.updatedAt || entry.createdAt);
          const progressNote = entry.error
            ? `Fejl: ${String(entry.error)}`
            : (entry.progress ? String(entry.progress) : 'Fremdrift: ikke oplyst');
          return el('article', { class: 'v11-activity-item stack-xs' },
            el('div', { class: 'card-head' },
              el('strong', {}, String(entry.title || 'Agent-opgave')),
              pill(info.level, info.label),
            ),
            el('div', { class: 'v11-activity-meta muted small-text' },
              entry.id ? el('span', { class: 'mono-data' }, String(entry.id)) : null,
              el('span', {}, `Agent: ${peerName}`),
              el('span', {}, progressNote),
              timeStr ? el('span', {}, timeStr) : null,
            ),
          );
        }
        const info = stageInfo(entry.stage);
        const timeStr = formatTimeSafe(entry.finishedAt || entry.decidedAt || entry.at || entry.createdAt);
        return el('article', { class: 'v11-activity-item stack-xs' },
          el('div', { class: 'card-head' },
            el('strong', {}, String(entry.result || entry.kind || 'Handling')),
            pill(info.level, info.label),
          ),
          el('div', { class: 'v11-activity-meta muted small-text' },
            el('span', { class: 'mono-data' }, String(entry.id || '')),
            el('span', {}, `Oprindelse: ${channelLabel(entry.origin)}`),
            entry.channel ? el('span', {}, `Kanal: ${channelLabel(entry.channel)}`) : null,
            timeStr ? el('span', {}, timeStr) : null,
          ),
        );
      };

      const allCombined = [
        ...dedupHub.map(t => ({ ...t, source: 'hub', _active: hubStatusInfo(t.status).active })),
        ...dedupActions.map(a => ({ ...a, source: 'action', _active: ['executing', 'accepted', 'pending'].includes(String(a?.stage || '').toLowerCase()) })),
      ];

      if (startList) {
        const startItems = [
          ...allCombined.filter(e => e._active).slice(0, 3),
          ...allCombined.filter(e => !e._active).slice(0, 3),
        ].slice(0, 3);
        if (startItems.length === 0) {
          startList.replaceChildren(el('div', { class: 'muted small-text' },
            partialWarn
              ? 'Ingen tilgængelige opgaver fundet (én kilde er utilgængelig).'
              : 'Ingen aktive opgaver eller seneste værktøjskald registreret endnu.',
          ));
        } else {
          startList.replaceChildren(...startItems.map(buildItem));
        }
      }

      if (agentsList) {
        const q = activityQuery.trim().toLowerCase();
        const filtered = allCombined.filter(item => {
          if (activityFilter === 'active' && !item._active) return false;
          if (activityFilter === 'hub' && item.source !== 'hub') return false;
          if (activityFilter === 'receipts' && item.source !== 'action') return false;
          if (!q) return true;
          const hay = [
            item.id, item.title, item.assignedPeerName, item.target, item.status,
            item.result, item.kind, item.stage, item.origin, item.channel,
          ].filter(Boolean).join(' ').toLowerCase();
          return hay.includes(q);
        });
        if (filtered.length === 0) {
          agentsList.replaceChildren(el('div', { class: 'muted small-text' },
            q || activityFilter !== 'all'
              ? 'Ingen opgaver eller kvitteringer matcher det valgte filter.'
              : 'Ingen aktive agent-opgaver eller registrerede værktøjskvitteringer endnu.',
          ));
        } else {
          agentsList.replaceChildren(...filtered.slice(0, 12).map(buildItem));
        }
      }
    }

    function renderMonitoring({ watchlist, security, briefing, topics }) {
      const intelPill = byId('start-intel-pill');
      let readyPillars = 0;

      // 1. Virksomhedsovervågning
      const compPill = byId('start-intel-company-pill');
      const compBody = byId('start-intel-company-body');
      if (watchlist && !watchlist._error && (Array.isArray(watchlist.items) || Array.isArray(watchlist.entries))) {
        const items = Array.isArray(watchlist.items) ? watchlist.items : watchlist.entries;
        const activeCount = items.filter(i => i && i.enabled !== false).length;
        if (activeCount > 0) {
          readyPillars += 1;
          setPill(compPill, 'green', `${activeCount} overvåges`);
          if (compBody) compBody.textContent = `${activeCount} virksomheder eller faglige emner i din overvågningsliste. Åbn faglig briefing for verificerede kilder.`;
        } else {
          setPill(compPill, 'neutral', 'Ikke opsat');
          if (compBody) compBody.textContent = 'Ingen virksomheder tilføjet endnu. Tilføj kilder i overvågningslisten uden automatiske opfindelser.';
        }
      } else {
        setPill(compPill, 'neutral', 'Utilgængelig');
        if (compBody) compBody.textContent = 'Overvågningslisten kunne ikke hentes lige nu.';
      }

      // 2. Sikkerhedshændelser (real SecurityAuditLog uses severity: 'info'|'warn'|'high' and ts)
      const secPill = byId('start-intel-security-pill');
      const secBody = byId('start-intel-security-body');
      if (security && !security._error && security.ok !== false && Array.isArray(security.events)) {
        const events = security.events;
        const highOrWarn = events.filter(e => ['high', 'warn', 'warning', 'error', 'critical'].includes(String(e?.severity || '').toLowerCase()));
        const summaryHigh24h = Number(security.summary?.highEvents24h || 0);
        const alertCount = Math.max(highOrWarn.length, summaryHigh24h);
        readyPillars += 1;
        if (alertCount > 0) {
          setPill(secPill, 'red', `${alertCount} advarsler`);
          const latest = highOrWarn[0] || events[0];
          const when = formatTimeSafe(latest?.ts || latest?.at || latest?.timestamp);
          if (secBody) {
            secBody.textContent = `Seneste advarsel: ${String(latest?.event || latest?.type || 'Sikkerhedshændelse')}${when ? ` (${when})` : ''}.`;
          }
        } else {
          setPill(secPill, 'neutral', events.length > 0 ? `${events.length} logget` : 'Ingen i log');
          if (secBody) {
            secBody.textContent = events.length > 0
              ? `${events.length} seneste hændelser i lokal log uden advarsler (bekræfter ikke fravær af eksterne hændelser).`
              : 'Ingen advarsler registreret i lokal sikkerhedslog (bekræfter ikke eksterne hændelser).';
          }
        }
      } else {
        setPill(secPill, 'neutral', 'Utilgængelig');
        if (secBody) secBody.textContent = 'Sikkerhedsloggen kunne ikke hentes lige nu. Ingen sikkerhedsstatus kan bekræftes.';
      }

      // 3. Nordisk revision & assurance (real /api/assistant/professional-briefing; never claim country coverage without backend evidence)
      const nordicPill = byId('start-intel-nordic-pill');
      const nordicBody = byId('start-intel-nordic-body');
      if (briefing && !briefing._error && briefing.nordic && typeof briefing.nordic === 'object') {
        const cov = briefing.nordic.coverage || {};
        const nItems = Array.isArray(briefing.nordic.items) ? briefing.nordic.items : [];
        const checkedSources = Number(cov.checkedSources ?? cov.checked ?? 0);
        const totalSources = Number(cov.totalSources ?? cov.total ?? 0);
        const lastCheck = formatTimeSafe(cov.lastCheckedAt || cov.checkedAt || briefing.generatedAt);
        const covStatus = String(cov.status || '').toLowerCase();
        const partial = cov.canAllClear === false || covStatus === 'partial' || covStatus === 'stale' || (totalSources > 0 && checkedSources < totalSources);
        const countries = [...new Set(nItems.map(i => String(i?.jurisdictionLabel || i?.jurisdiction || '').trim()).filter(Boolean))];
        readyPillars += 1;
        if (nItems.length > 0) {
          setPill(nordicPill, partial ? 'yellow' : 'green', `${nItems.length} opdateringer`);
          const covNote = totalSources > 0 ? `Dækning: ${checkedSources}/${totalSources} kilder` : 'Delvis dækning';
          const countryNote = countries.length ? ` · Lande: ${countries.join(', ')}` : '';
          const timeNote = lastCheck ? ` · Kontrolleret ${lastCheck}` : '';
          if (nordicBody) nordicBody.textContent = `${covNote}${countryNote}${timeNote}.`;
        } else {
          setPill(nordicPill, partial ? 'yellow' : 'neutral', partial ? 'Delvis dækning' : 'Ingen nye');
          const covNote = totalSources > 0 ? `${checkedSources}/${totalSources} kilder kontrolleret` : 'Ingen bekræftede nordiske kilder';
          const timeNote = lastCheck ? ` (${lastCheck})` : '';
          if (nordicBody) {
            nordicBody.textContent = partial
              ? `${covNote}${timeNote} — ufuldstændig dækning, ingen frikendelse.`
              : `Ingen nye verificerede opdateringer (${covNote}${timeNote}).`;
          }
        }
      } else {
        const bCode = Number(briefing?._status);
        setPill(nordicPill, 'neutral', bCode === 404 ? 'Ikke aktiveret' : 'Utilgængelig');
        if (nordicBody) {
          nordicBody.textContent = bCode === 404
            ? 'Faglig morgenbriefing (/api/assistant/professional-briefing) er ikke aktiveret på backend endnu (404). Ingen dækning kan bekræftes.'
            : 'Kunne ikke hente nordisk revisionsbriefing lige nu. Ingen kilder frikendes.';
        }
      }

      // 4. Personlige nyheder & emner (real /api/topics items use topic field)
      const newsPill = byId('start-intel-news-pill');
      const newsBody = byId('start-intel-news-body');
      if (topics && !topics._error && (Array.isArray(topics.topics) || Array.isArray(topics.items))) {
        const list = Array.isArray(topics.topics) ? topics.topics : topics.items;
        if (list.length > 0) {
          readyPillars += 1;
          setPill(newsPill, 'green', `${list.length} emner`);
          const names = list.slice(0, 2)
            .map(t => String(t?.topic || t?.title || t?.name || t?.query || '').trim())
            .filter(Boolean)
            .join(', ');
          if (newsBody) {
            newsBody.textContent = names
              ? `Aktive emnebriefings: ${names}${list.length > 2 ? ` (+${list.length - 2})` : ''}.`
              : `${list.length} personlige nyhedsemner er konfigureret.`;
          }
        } else {
          setPill(newsPill, 'neutral', 'Ingen emner');
          if (newsBody) newsBody.textContent = 'Ingen personlige nyhedsemner oprettet endnu. Tilføj emner under Mail & Tjenester.';
        }
      } else {
        setPill(newsPill, 'neutral', 'Utilgængelig');
        if (newsBody) newsBody.textContent = 'Emnebriefings kunne ikke hentes lige nu.';
      }

      setPill(intelPill, readyPillars > 0 ? 'green' : 'neutral', `${readyPillars}/4 aktive`);
    }

    async function refreshStart() {
      const sessionToken = getToken();
      if (!sessionToken) return;
      const epoch = sessionEpoch;
      const reqRead = ++readGen;
      const pulseSeq = pulseWriteOwner === 0 ? ++pulseReqSeq : 0;
      const evalSeq = evalWriteOwner === 0 ? ++evalReqSeq : 0;
      pulseCheckOwner = 0;
      const checkBtn = byId('start-pulse-check-btn');
      if (checkBtn) checkBtn.disabled = false;
      const [pulseRes, evalRes, actionsRes, hubRes, watchlistRes, securityRes, briefingRes, topicsRes] = await Promise.allSettled([
        api('/api/assistant/pulse-preview'),
        api('/api/assistant/pulse-evaluation'),
        api('/api/actions/history'),
        api('/api/agent-hub'),
        api('/api/assistant/watchlist'),
        api('/api/security/audit?limit=5'),
        api('/api/assistant/professional-briefing'),
        api('/api/topics'),
      ]);
      if (epoch !== sessionEpoch || reqRead !== readGen || sessionToken !== getToken() || !getToken()) return;

      if (pulseWriteOwner === 0 && pulseSeq !== 0 && pulseSeq === pulseReqSeq) {
        if (pulseRes.status === 'fulfilled') renderStartPulse(pulseRes.value, null);
        else renderStartPulse(null, pulseRes.reason || new Error('Pulse utilgængelig'));
      }

      if (evalWriteOwner === 0 && evalSeq !== 0 && evalSeq === evalReqSeq) {
        if (evalRes.status === 'fulfilled') renderPulseEvaluation(evalRes.value, null);
        else renderPulseEvaluation(null, evalRes.reason || new Error('Evaluering utilgængelig'));
      }

      renderActivityTargets({
        actionsData: actionsRes.status === 'fulfilled' ? actionsRes.value : null,
        hubData: hubRes.status === 'fulfilled' ? hubRes.value : null,
        actionsError: actionsRes.status === 'rejected' ? actionsRes.reason : null,
        hubError: hubRes.status === 'rejected' ? hubRes.reason : null,
      });

      renderMonitoring({
        watchlist: watchlistRes.status === 'fulfilled' ? watchlistRes.value : { _error: true },
        security: securityRes.status === 'fulfilled' ? securityRes.value : { _error: true },
        briefing: briefingRes.status === 'fulfilled' ? briefingRes.value : { _error: true, _status: briefingRes.reason?.status },
        topics: topicsRes.status === 'fulfilled' ? topicsRes.value : { _error: true },
      });
    }

    async function refreshAgentsActivity() {
      const sessionToken = getToken();
      if (!sessionToken) return;
      const epoch = sessionEpoch;
      const reqRead = ++readGen;
      const [actionsRes, hubRes] = await Promise.allSettled([
        api('/api/actions/history'),
        api('/api/agent-hub'),
      ]);
      if (epoch !== sessionEpoch || reqRead !== readGen || sessionToken !== getToken() || !getToken()) return;
      renderActivityTargets({
        actionsData: actionsRes.status === 'fulfilled' ? actionsRes.value : null,
        hubData: hubRes.status === 'fulfilled' ? hubRes.value : null,
        actionsError: actionsRes.status === 'rejected' ? actionsRes.reason : null,
        hubError: hubRes.status === 'rejected' ? hubRes.reason : null,
      });
    }

    function clearState() {
      sessionEpoch += 1;
      readGen += 1;
      pulseReqSeq += 1;
      evalReqSeq += 1;
      pulseCheckOwner = 0;
      pulseWriteOwner = 0;
      evalWriteOwner = 0;
      pulseUndoState = null;
      latestPulsePayload = null;
      latestEvalPayload = null;
      selectedEvalTopics.clear();
      clearPulseExpiryTimer();
      latestActivityState = { actionsData: null, hubData: null, actionsError: null, hubError: null };
      activityFilter = 'all';
      activityQuery = '';

      const checkBtn = byId('start-pulse-check-btn');
      if (checkBtn) checkBtn.disabled = false;

      byId('start-pulse-list')?.replaceChildren();
      const pNote = byId('start-pulse-note');
      if (pNote) pNote.textContent = '';
      const pEval = byId('start-pulse-eval-bar');
      if (pEval) pEval.textContent = '';
      byId('start-pulse-eval-review')?.replaceChildren();
      setPill(byId('start-pulse-eval-pill'), 'neutral', 'Henter …');
      byId('start-pulse-eval-topics')?.replaceChildren();
      byId('start-pulse-eval-actions')?.replaceChildren();
      setPill(byId('start-pulse-pill'), 'neutral', 'Henter …');
      renderPulseUndo();

      byId('start-activity-list')?.replaceChildren();
      setPill(byId('start-activity-pill'), 'neutral', 'Henter …');
      byId('agents-activity-list')?.replaceChildren();
      const aSum = byId('agents-activity-summary');
      if (aSum) aSum.textContent = '';
      const searchEl = byId('agents-activity-search');
      if (searchEl) searchEl.value = '';
      setPill(byId('agents-activity-pill'), 'neutral', 'Henter …');

      for (const id of ['start-intel-company-body', 'start-intel-security-body', 'start-intel-nordic-body', 'start-intel-news-body']) {
        const node = byId(id);
        if (node) node.textContent = '';
      }
      for (const id of ['start-intel-company-pill', 'start-intel-security-pill', 'start-intel-nordic-pill', 'start-intel-news-pill']) {
        setPill(byId(id), 'neutral', 'Henter …');
      }
      setPill(byId('start-intel-pill'), 'neutral', 'v11.0');
    }

    byId('start-refresh-btn')?.addEventListener('click', () => {
      if (isStartActive?.()) refreshStart();
    });
    byId('start-pulse-check-btn')?.addEventListener('click', async () => {
      const sessionToken = getToken();
      if (!sessionToken || !isStartActive?.() || pulseCheckOwner !== 0 || pulseWriteOwner !== 0) return;
      const epoch = sessionEpoch;
      const reqSeq = ++pulseReqSeq;
      pulseCheckOwner = reqSeq;
      const btn = byId('start-pulse-check-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/assistant/pulse-preview');
        if (pulseWriteOwner !== 0 || reqSeq !== pulseReqSeq || epoch !== sessionEpoch || sessionToken !== getToken() || !getToken()) return;
        renderStartPulse(res, null);
      } catch (err) {
        if (pulseWriteOwner !== 0 || reqSeq !== pulseReqSeq || epoch !== sessionEpoch || sessionToken !== getToken() || !getToken()) return;
        renderStartPulse(null, err);
      } finally {
        if (pulseCheckOwner === reqSeq) {
          pulseCheckOwner = 0;
          if (btn) btn.disabled = false;
        }
      }
    });
    byId('agents-activity-refresh')?.addEventListener('click', () => {
      if (isAgentsActive?.()) refreshAgentsActivity();
    });
    byId('agents-activity-search')?.addEventListener('input', event => {
      activityQuery = String(event?.target?.value || '');
      renderActivityTargets(latestActivityState);
    });
    byId('agents-activity-filters')?.addEventListener('click', event => {
      const btn = event?.target?.closest?.('button[data-activity-filter]');
      if (!btn) return;
      activityFilter = btn.getAttribute('data-activity-filter') || 'all';
      for (const b of byId('agents-activity-filters').querySelectorAll('button[data-activity-filter]')) {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      renderActivityTargets(latestActivityState);
    });

    document.addEventListener('jarvis:pulse-preview-updated', event => {
      if (event?.detail?.source === 'start' || !getToken()) return;
      if (event?.detail?.payload) renderStartPulse(event.detail.payload, null);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !getToken() || !isStartActive?.()) return;
      if (latestPulsePayload) {
        renderStartPulse(latestPulsePayload, null);
      }
    });

    return Object.freeze({
      refreshStart,
      refreshAgentsActivity,
      clearState,
    });
  }

  globalThis.JarvisV11Hub = Object.freeze({ mount });
})();
