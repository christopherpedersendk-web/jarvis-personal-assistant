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

const presenceTtl = 15 * 60_000;

// Explicitly selected household members are required for background presence checks.
// Persist only counts and status, never entity names, location histories or coordinates.
export function householdSnapshot(snapshot, members, now = new Date()) {
  const expected = [...new Set(String(members || '').split(',').map(id => id.trim().toLowerCase()).filter(Boolean))];
  if (!expected.length) return null;
  if (snapshot?.configured === false || snapshot?.ok === false || !Array.isArray(snapshot?.entities)) {
    return evaluateHomePresenceFromEntities(null, { now });
  }
  const people = snapshot.entities.filter(row => expected.includes(String(row?.entity_id || row?.entityId || '').toLowerCase()));
  const result = evaluateHomePresenceFromEntities(people, { expected, now });
  if (result.away && (people.length !== expected.length || people.some(row =>
    !(row.last_reported || row.last_updated || row.lastUpdated)))) {
    return { ...result, away: false, status: 'unknown' };
  }
  return result;
}

export function freshAway(snapshot, now = new Date()) {
  const age = now.getTime() - Date.parse(snapshot?.observedAt);
  return snapshot?.status === 'away' && snapshot.away === true && age >= 0 && age < presenceTtl;
}

export function evaluateHomePresenceFromEntities(entities = [], { now = new Date(), zones = ['work'], expected = [] } = {}) {
  const persons = (Array.isArray(entities) ? entities : []).filter(e =>
    /^person\.[a-z0-9_]+$/i.test(e?.entity_id || e?.entityId || ''));
  const ids = new Set(persons.map(p => p.entity_id || p.entityId));
  const awayStates = new Set(['not_home', ...zones]);
  const states = persons.map(p => {
    const stamp = p.last_reported ?? p.last_updated ?? p.lastUpdated;
    if (stamp != null) {
      const age = now.getTime() - Date.parse(stamp);
      if (!(age >= 0 && age < presenceTtl)) return 'stale';
    }
    const value = String(p.state || '').trim().toLowerCase();
    if (value === 'home') return 'home';
    if (!value || ['unknown', 'unavailable'].includes(value)) return 'unknown';
    return awayStates.has(value) ? 'away' : 'unknown';
  });
  const homeCount = states.filter(s => s === 'home').length;
  let status = 'unknown';
  if (!Array.isArray(entities)) status = 'offline';
  else if (homeCount) status = 'home';
  else if (states.includes('stale')) status = 'stale';
  else if (states.length && expected.every(id => ids.has(id)) && states.every(s => s === 'away')) status = 'away';
  return { status, away: status === 'away', homeCount, totalPersons: persons.length, observedAt: now.toISOString() };
}
