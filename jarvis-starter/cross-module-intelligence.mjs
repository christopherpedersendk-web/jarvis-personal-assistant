// ASTINUS v9.2.0 — Cross-Module Intelligence & Resource Budget Watchdog.
// Connects Finance Radar, Danish Deadlines, DK2 Elspot, Home Assistant presence,
// and astinus-local 8 GB RAM headroom into unified, owner-gated insights.
// Zero runtime npm dependencies.

import { freemem, totalmem } from 'node:os';

function cleanStr(v, max = 140) {
  return String(v ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

/**
 * Evaluate RAM headroom against the astinus-local 8 GB RAM budget.
 */
export function evaluateResourceWatchdog({
  totalBytes = totalmem(),
  freeBytes = freemem(),
  rssBytes = process.memoryUsage().rss,
  heapUsedBytes = process.memoryUsage().heapUsed,
} = {}) {
  const totalMb = Math.max(1, Math.round(Number(totalBytes) / (1024 * 1024)));
  const freeMb = Math.max(0, Math.round(Number(freeBytes) / (1024 * 1024)));
  const usedMb = Math.max(0, totalMb - freeMb);
  const freePct = Math.round((freeMb / totalMb) * 100);
  const rssMb = Math.round(Number(rssBytes) / (1024 * 1024));
  const heapMb = Math.round(Number(heapUsedBytes) / (1024 * 1024));

  const level = freePct >= 15 ? 'green' : freePct >= 5 ? 'yellow' : 'red';
  const advice = level === 'green'
    ? 'RAM-budget OK (Ollama 3 GB VRAM + HA 1536m + Pi-hole 512m inden for rammen).'
    : level === 'yellow'
      ? 'Lav ledig RAM (<15%). Overvej at tjekke Docker container-forbrug eller genstarte tunge jobs.'
      : 'Kritisk lav ledig RAM (<5%). Undgå nye tunge lokale modeller før hukommelse er frigivet.';

  return {
    level,
    totalMb,
    usedMb,
    freeMb,
    freePct,
    process: { rssMb, heapMb },
    advice,
  };
}

/**
 * Evaluate cross-module triggers across Finance Radar, Danish Deadlines,
 * DK2 Elspot prices, and Home Assistant away/presence state.
 */
export function evaluateCrossModuleTriggers({
  financeHikes = [],
  deadlines = [],
  elspotCurrentDkk = null,
  homeAway = false,
  minHikeDkk = 15,
  highElspotDkk = 1.5,
  now = new Date(),
} = {}) {
  const insights = [];
  const monthKey = now.toISOString().slice(0, 7);

  // 1. Finance Radar recurring bill spike -> Deadline/Contract review suggestion
  const hikes = Array.isArray(financeHikes) ? financeHikes : [];
  for (const hike of hikes) {
    const delta = Number(hike?.deltaDkk ?? hike?.increaseDkk ?? 0);
    if (!Number.isFinite(delta) || delta < minHikeDkk) continue;
    const merchant = cleanStr(hike?.merchant || hike?.title || 'Abonnement', 60);
    insights.push({
      id: `finance-hike:${merchant.toLowerCase()}:${monthKey}`,
      kind: 'finance_to_deadline',
      severity: delta >= 50 ? 'high' : 'medium',
      title: `Prisstigning hos ${merchant} (+${Math.round(delta)} kr./md)`,
      detail: 'Overvej opsigelsesvarsel eller genforhandling — opret en frist i Danske Frister.',
      suggestedAction: { type: 'add_deadline_review', merchant, deltaDkk: Math.round(delta) },
    });
  }

  // 2. HA Away + High DK2 Elspot -> Owner-gated Eco-Mode proposal
  const currentPrice = Number(elspotCurrentDkk);
  if (homeAway === true && Number.isFinite(currentPrice) && currentPrice >= highElspotDkk) {
    insights.push({
      id: `eco-away:${now.toISOString().slice(0, 13)}`,
      kind: 'away_high_elspot_eco',
      severity: 'medium',
      title: `Høj elpris (${currentPrice.toFixed(2)} kr/kWh) mens hjemmet er ude`,
      detail: 'Foreslår øko-tilstand via Home Assistant (sænk varme / sluk standby-enheder).',
      suggestedAction: { type: 'propose_ha_eco_mode', currentDkkPerKwh: currentPrice },
    });
  }

  // 3. Overdue or <= 2-day Danish Deadlines -> High-priority escalation
  const deadlineList = Array.isArray(deadlines) ? deadlines : [];
  for (const d of deadlineList) {
    const days = Number(d?.daysLeft);
    if (!Number.isFinite(days) || days > 2) continue;
    const title = cleanStr(d?.title || 'Frist', 60);
    insights.push({
      id: `deadline-urgent:${cleanStr(d?.id || title, 48)}`,
      kind: 'urgent_deadline_escalation',
      severity: days <= 0 ? 'high' : 'medium',
      title: days < 0 ? `Overskredet frist: ${title}` : days === 0 ? `Frist i dag: ${title}` : `Frist om ${days} dag(e): ${title}`,
      detail: 'Fremhæves i Morgen/Aftenbriefing og på Entré-kiosk.',
      suggestedAction: { type: 'review_deadline', deadlineId: cleanStr(d?.id || '', 64) },
    });
  }

  return {
    ok: true,
    evaluatedAt: now.toISOString(),
    count: insights.length,
    insights,
  };
}

/**
 * Sync Home Assistant `person.*` entities into a fail-closed household away state (v9.6.0).
 * Returns `away: true` ONLY when at least one `person.*` entity exists and ZERO are `home`.
 */
export function evaluateHomePresenceFromEntities(entities = [], { now = new Date() } = {}) {
  const list = Array.isArray(entities) ? entities : [];
  const persons = list.filter(e => String(e?.entity_id || e?.entityId || '').toLowerCase().startsWith('person.'));
  const homeCount = persons.filter(p => String(p?.state || '').trim().toLowerCase() === 'home').length;
  const away = persons.length > 0 && homeCount === 0;
  return {
    away,
    homeCount,
    totalPersons: persons.length,
    observedAt: now.toISOString(),
  };
}

