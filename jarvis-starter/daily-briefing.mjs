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
