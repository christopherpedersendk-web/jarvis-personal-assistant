// ASTINUS v9.1.0 — Unified Morning & Evening Briefing Synthesizer.
// Combines Danish deadlines, DK2 Elspot cheapest-hour windows, tonight's dinner,
// open tasks, pending HITL approvals, and Finance Radar anomalies into one
// concise Danish briefing for Web UI, Discord, iPhone Push, and Hallway Kiosk.
// Zero runtime npm dependencies.

function cleanStr(v, max = 140) {
  return String(v ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function copenhagenDateLabel(now = new Date()) {
  try {
    return new Intl.DateTimeFormat('da-DK', {
      timeZone: 'Europe/Copenhagen',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function resolveBriefingMode(mode = 'auto', now = new Date()) {
  const m = String(mode || 'auto').trim().toLowerCase();
  if (m === 'morning' || m === 'evening') return m;
  let hour = now.getHours();
  try {
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Copenhagen', hour: '2-digit', hour12: false }).format(now));
    if (Number.isFinite(h)) hour = h;
  } catch {
    // fallback to local hour
  }
  return hour >= 16 ? 'evening' : 'morning';
}

export async function buildDailyBriefing({
  mode = 'auto',
  now = new Date(),
  getDeadlines = () => [],
  getElspotStatus = async () => null,
  getDinnerToday = () => null,
  getOpenTasks = () => [],
  getPendingApprovalsCount = () => 0,
  getFinanceAlerts = () => [],
} = {}) {
  const resolvedMode = resolveBriefingMode(mode, now);
  const safeCall = async (fn, fallback) => {
    if (typeof fn !== 'function') return fallback;
    try { return await fn(); } catch { return fallback; }
  };

  const [deadlines, elspot, dinner, openTasks, pendingApprovals, financeAlerts] = await Promise.all([
    safeCall(getDeadlines, []),
    safeCall(getElspotStatus, null),
    safeCall(getDinnerToday, null),
    safeCall(getOpenTasks, []),
    safeCall(getPendingApprovalsCount, 0),
    safeCall(getFinanceAlerts, []),
  ]);

  const deadlineList = Array.isArray(deadlines) ? deadlines : [];
  const urgentDeadlines = deadlineList.filter(d => Number.isFinite(Number(d?.daysLeft)) && Number(d.daysLeft) <= 7);
  const taskList = Array.isArray(openTasks) ? openTasks : [];
  const approvalsCount = Math.max(0, Number(pendingApprovals) || 0);
  const financeList = Array.isArray(financeAlerts) ? financeAlerts : [];
  const cheapest2h = elspot?.cheapest2h || null;

  const title = resolvedMode === 'evening'
    ? `Aftenbriefing · ${copenhagenDateLabel(now)}`
    : `Morgenbriefing · ${copenhagenDateLabel(now)}`;

  const sections = [];

  // 1. Elspot DK2
  if (cheapest2h) {
    sections.push({
      id: 'elspot',
      title: 'DK2 Elpris',
      summary: `Billigste 2t-vindue: ${cleanStr(cheapest2h.label || `${cheapest2h.startHour || ''}–${cheapest2h.endHour || ''}`, 48)} (${cheapest2h.avgDkkPerKwh ?? cheapest2h.avgPriceDkk ?? '?'} kr/kWh)`,
    });
  } else {
    sections.push({
      id: 'elspot',
      title: 'DK2 Elpris',
      summary: 'Ingen live DK2 spotpriser tilgængelige endnu.',
    });
  }

  // 2. Danish deadlines
  if (urgentDeadlines.length) {
    const top = urgentDeadlines.slice(0, 3).map(d => {
      const days = Number(d.daysLeft);
      const when = days < 0 ? `overskredet ${Math.abs(days)}d` : days === 0 ? 'i dag' : `om ${days}d`;
      return `${cleanStr(d.title, 48)} (${when})`;
    });
    sections.push({
      id: 'deadlines',
      title: 'Frister (<= 7 dage)',
      summary: `${urgentDeadlines.length} kommende: ${top.join(' · ')}`,
    });
  } else {
    sections.push({
      id: 'deadlines',
      title: 'Frister',
      summary: deadlineList.length ? `${deadlineList.length} åbne frister (ingen inden for 7 dage).` : 'Ingen åbne frister.',
    });
  }

  // 3. Dinner / Meal Plan
  if (dinner?.dish) {
    sections.push({
      id: 'dinner',
      title: 'Aftensmad',
      summary: `${cleanStr(dinner.dayLabel || 'I dag', 24)}: ${cleanStr(dinner.dish, 80)}`,
    });
  }

  // 4. Tasks & Approvals
  sections.push({
    id: 'tasks_approvals',
    title: 'Opgaver & Godkendelser',
    summary: `${taskList.length} åbne opgaver · ${approvalsCount} afventende godkendelser`,
  });

  // 5. Finance anomalies (if any)
  if (financeList.length) {
    sections.push({
      id: 'finance',
      title: 'Økonomi-radar',
      summary: `${financeList.length} bemærkning(er): ${cleanStr(financeList[0]?.title || financeList[0]?.merchant || 'Se Økonomi-radar', 80)}`,
    });
  }

  const lines = [
    `**${title}**`,
    ...sections.map(s => `• **${s.title}:** ${s.summary}`),
  ];

  return {
    ok: true,
    mode: resolvedMode,
    title,
    generatedAt: now.toISOString(),
    sections,
    counts: {
      urgentDeadlines: urgentDeadlines.length,
      openTasks: taskList.length,
      pendingApprovals: approvalsCount,
      financeAlerts: financeList.length,
    },
    text: lines.join('\n'),
  };
}

function copenhagenClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Copenhagen',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const byType = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hour = Number(byType.hour) % 24;
  const minute = Number(byType.minute);
  return {
    dateKey: `${byType.year}-${byType.month}-${byType.day}`,
    minutesOfDay: hour * 60 + minute,
  };
}

function parseClockMinutes(hhmm, fallbackMinutes) {
  const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallbackMinutes;
  return h * 60 + min;
}

/**
 * Idempotent Copenhagen-timezone morning & evening briefing scheduler (v9.6.0).
 * Fires at most once per day per mode when current Copenhagen time is within [target, target + windowMinutes].
 */
export async function evaluateScheduledBriefing({
  state = {},
  now = new Date(),
  morningTime = '07:15',
  eveningTime = '20:30',
  windowMinutes = 45,
  buildBriefing = null,
  onDeliver = null,
  claim = null,
} = {}) {
  const { dateKey, minutesOfDay } = copenhagenClock(now);
  const morningStart = parseClockMinutes(morningTime, 7 * 60 + 15);
  const eveningStart = parseClockMinutes(eveningTime, 20 * 60 + 30);
  const span = Math.max(5, Math.min(180, Number(windowMinutes) || 45));

  const sched = state.dailyBriefingSchedule || {};

  let dueMode = null;
  if (minutesOfDay >= morningStart && minutesOfDay <= morningStart + span && sched.lastMorningDate !== dateKey) {
    dueMode = 'morning';
  } else if (minutesOfDay >= eveningStart && minutesOfDay <= eveningStart + span && sched.lastEveningDate !== dateKey) {
    dueMode = 'evening';
  }

  if (!dueMode) {
    return { ok: true, fired: false, dateKey, mode: null };
  }

  const briefing = typeof buildBriefing === 'function'
    ? await buildBriefing(dueMode)
    : await buildDailyBriefing({ mode: dueMode, now });

  const key = dueMode === 'morning' ? 'lastMorningDate' : 'lastEveningDate';
  const reserve = () => {
    if (state.dailyBriefingSchedule?.[key] === dateKey) return false;
    state.dailyBriefingSchedule = { ...state.dailyBriefingSchedule, [key]: dateKey };
    return true;
  };
  // Persist the claim before external effects. Never replay an ambiguous send.
  const reserved = claim ? await claim(reserve, { dateKey, mode: dueMode }) : reserve();
  if (!reserved) return { ok: true, fired: false, dateKey, mode: null };
  const delivery = typeof onDeliver === 'function' ? await onDeliver(briefing) : null;
  return { ok: true, fired: true, dateKey, mode: dueMode, briefing, delivery };
}

