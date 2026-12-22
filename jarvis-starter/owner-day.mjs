import { createHash } from 'node:crypto';
import { containsSecret, redactSecrets } from './privacy.mjs';
import { ownerChoice } from './personal-claims.mjs';
import { decisionFeed } from './owner-review.mjs';

const zone = 'Europe/Copenhagen';
const date = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
const clock = new Intl.DateTimeFormat('da-DK', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
const minute = 60000;
const conflict = () => { throw Object.assign(new Error('Forslaget er ændret. Hent dagsplanen igen.'), { status: 409 }); };
const titleKey = title => String(title || '').trim().toLocaleLowerCase('da-DK').replace(/\s+/gu, ' ');

function commitments(state, now, secrets = []) {
  const cases = state.followUpCases || [];
  const seen = new Set(cases.filter(c => c.status === 'open').map(c => titleKey(c.awaiting)));
  const rows = [];
  for (const item of state.pulse?.items || []) {
    const key = titleKey(item.title);
    const created = Date.parse(item.createdAt);
    if (!Number.isFinite(created) || created > now.getTime() || created + 7 * 86400000 <= now.getTime() ||
        redactSecrets(item.title, secrets) !== item.title || !key || item.kind !== 'open-loop' || item.status !== 'open' || item.source !== 'session-wrapup' ||
        typeof item.id !== 'string' || typeof item.title !== 'string' || containsSecret(item.title) ||
        (item.snoozedUntil && !(Date.parse(item.snoozedUntil) <= now.getTime())) || seen.has(key) ||
        cases.some(c => c.source?.kind === 'pulse' && c.source.id === item.id)) continue;
    seen.add(key);
    const basis = createHash('sha256').update(JSON.stringify([item.id, item.title, item.updatedAt, item.snoozedUntil])).digest('hex');
    rows.push({ id: item.id, title: item.title, basis, source: 'session-wrapup', observedAt: item.createdAt,
      expiresAt: new Date(created + 7 * 86400000).toISOString() });
  }
  return rows;
}

// Explicit owner action. Re-evaluate the exact suggestion inside the same transaction as the handoff.
export function reviewCommitment({ state, followUps, transact, save, secrets = [], now = () => new Date() }, input) {
  if (!['follow', 'dismiss'].includes(input?.action) || typeof input.id !== 'string' || typeof input.basis !== 'string')
    throw Object.assign(new Error('Ugyldig handling.'), { status: 400 });
  return transact(['pulse', 'followUpCases'], async () => {
    const at = now();
    const row = commitments(state, at, secrets).find(c => c.id === input.id && c.basis === input.basis);
    if (!row) conflict();
    const item = state.pulse.items.find(c => c.id === row.id);
    let nextCheckAt = null;
    if (input.action === 'follow') {
      nextCheckAt = new Date(at.getTime() + 24 * 60 * minute).toISOString();
      await followUps.create({ awaiting: row.title, nextCheckAt, stopCondition: 'Afslut eller afvis i Opfølgninger.',
        source: { kind: 'pulse', id: row.id }, reminderEnabled: true, discordReminder: false });
    }
    for (const candidate of state.pulse.items) {
      if (candidate.source === 'session-wrapup' && candidate.status === 'open' &&
          candidate.kind === 'open-loop' && titleKey(candidate.title) === titleKey(item.title)) {
        candidate.status = 'dropped';
        candidate.updatedAt = at.toISOString();
      }
    }
    await save();
    return { ok: true, nextCheckAt };
  });
}

// No network, model calls, history writes or provider credentials in this projection.
export function ownerDay({ scope, state, overview, now = new Date(), weather, transit, secrets = [] }) {
  if (scope !== 'owner') throw Object.assign(new Error('Kræver ejeradgang.'), { status: 403 });
  const stamp = now.getTime();
  const day = date.format(now);
  if (overview.date !== day) conflict();
  const summer = Date.parse(day + 'T22:00:00Z');
  const end = date.format(summer) === day ? summer + 3600000 : summer;
  const focus = ownerChoice(state, 'focus', now);
  const items = [];
  function add(source, title, reason, score, expires = end, observed = stamp, confidence = 'recorded') {
    if (!(expires > stamp) || !Number.isFinite(observed) || observed > stamp || containsSecret(title) || containsSecret(reason)) return;
    items.push({ source, title, reason, score, priority: score >= 80 ? 'important' : score >= 40 ? 'relevant' : 'information',
      confidence, observedAt: new Date(observed).toISOString(), expiresAt: new Date(Math.min(end, expires)).toISOString() });
  }
  const calendar = overview.calendar;
  const next = calendar.status === 'ready' && calendar.events.find(ev =>
    ev.sortAt > stamp && ev.sortAt < end && !ev.detail.startsWith('Heldagsregistrering'));
  if (next) add('Kalender', 'Næste kalenderpunkt', next.detail, next.sortAt - stamp <= 60 * minute ? 88 : 55,
    Math.min(next.sortAt, Date.parse(calendar.expiresAt)), Date.parse(calendar.fetchedAt));
  for (const row of overview.priorities) {
    const source = ({ 'follow-up': 'Opfølgning', 'personal-task': 'Opgave', 'meal-inventory': 'Lager' })[row.source.kind] || 'Overvågning';
    const preferred = (focus === 'tasks' && source === 'Opgave') || (focus === 'household' && source === 'Lager');
    const due = Date.parse(row.dueAt);
    const imminent = next && source === 'Opgave' && due > stamp && due <= next.sortAt && due - stamp < 60 * minute;
    const task = row.source.kind === 'personal-task' && state.personalTasks?.find(t => t.id === row.source.id);
    const deadline = Date.parse(task?.deadline);
    const duration = task?.durationMinutes + (task?.durationUncertaintyMinutes || 0);
    const bounded = task?.status === 'pending' && Number.isInteger(duration) && duration > 0 &&
      duration <= 2880 && deadline > stamp && deadline < end;
    const latest = bounded ? deadline - duration * minute : null;
    const atRisk = bounded && latest <= stamp + 30 * minute;
    const estimate = !bounded ? '' : latest < stamp
      ? 'De anslåede ' + duration + ' min. kan ikke nås inden fristen. Gennemgå omfang eller frist. '
      : 'Beregn ' + duration + ' min. Start senest kl. ' + clock.format(latest) + ' uden pauser, hvis tiden er ledig. ';
    const reason = imminent ? 'Inden næste aftale kl. ' + clock.format(next.sortAt) + ' · ' + row.detail : row.detail;
    const expiry = Math.min(row.recommendation ? Date.parse(row.recommendation.expiresAt) : end,
      due > stamp ? due : end, latest > stamp ? latest : end);
    add(source, row.title, estimate + reason, atRisk ? 96 : row.priority === 'high' ? Math.max(80, row.rank) : imminent ? 84 : preferred ? 70 : row.rank,
      row.conflict || imminent ? Math.min(expiry, Date.parse(calendar.expiresAt)) : expiry);
  }
  const pending = decisionFeed(state, stamp).pending;
  if (pending.length) {
    const mail = pending.filter(x => ['email_send', 'email_sort'].includes(x.kind)).length;
    const deadline = Date.parse(pending[0].expiresAt);
    add('Godkendelser', pending.length + ' afventer din beslutning',
      (mail ? mail + ' vedrører mail. ' : '') + (deadline < end ? 'Første udløb kl. ' + clock.format(deadline) + '.' : 'Gennemgå forslag i indbakken.'),
      deadline <= stamp + 60 * minute ? 97 : 63, Number.isFinite(deadline) ? deadline : end);
  }
  const meal = overview.meals.find(row => row.status === 'planned');
  if (meal) add('Madplan', meal.title, (overview.household.known ? overview.household.detail + ' ' : '') +
    (overview.priorities.some(r => r.id === 'inventory:expiry') ? 'Tjek kort holdbarhed på lageret inden indkøb.' : meal.detail),
    focus === 'household' ? 70 : 36);
  else if (overview.household.known) add('Husstand', overview.household.title, overview.household.detail, focus === 'household' ? 70 : 32);
  const observed = Date.parse(weather?.observedAt);
  const current = weather?.weather?.current;
  const freshWeather = observed <= stamp && observed + 30 * minute > stamp && Number.isFinite(current?.temperatureC);
  if (freshWeather) add('Vejr', Math.round(current.temperatureC) + ' °C', current.precipitationMm > 0
    ? 'Nedbør registreret. Husk regntøj.' : 'Seneste vejrdata.', 30, observed + 30 * minute, observed, 'observed');
  const readAt = Date.parse(transit?.readAt);
  if (stamp >= readAt && stamp - readAt < minute) {
    for (const [source, dep] of [['Bus', transit.next], ['Tog', transit.train]]) {
      const t = dep?.epoch * 1000;
      if (!Number.isSafeInteger(dep?.epoch) || t <= stamp || t >= end || dep.cancelled || dep.skipped) continue;
      const prediction = !dep.stale && dep.label?.startsWith('Forventet');
      if (dep.stale && dep.label?.startsWith('Forventet')) continue;
      const wet = freshWeather && current.precipitationMm > 0;
      add(source, source + ' ' + (dep.line || '') + ' kl. ' + clock.format(t),
        (prediction ? dep.label : dep.stale ? 'Planlagt · live forældet' : 'Planlagt') +
        (wet ? ' · Regn. Beregn ekstra tid til stoppestedet.' : ''), t - stamp <= 20 * minute ? 61 : 34,
        Math.min(t, readAt + minute, wet ? observed + 30 * minute : end), readAt, prediction ? 'predicted' : 'planned');
    }
  }
  const suggestions = commitments(state, now, secrets).slice(0, 3);
  items.sort((a, b) => b.score - a.score);
  const sources = { calendar: calendar.status, weather: freshWeather ? 'ready' : 'unknown',
    transit: items.some(x => ['Bus', 'Tog'].includes(x.source)) ? 'ready' : 'unknown' };
  const hints = [];
  if (calendar.status !== 'ready') hints.push('Kalenderen er ikke verificeret. Ledig tid er ukendt.');
  if (sources.transit !== 'ready') hints.push('Ingen aktuelle afgange i den lokale kopi.');
  if (!freshWeather) hints.push('Vejret er ikke opdateret.');
  if (!ownerChoice(state, 'nudges', now) && (state.pulse?.items || []).filter(i => i.snoozedUntil && i.status === 'open').length >= 2)
    hints.push('Du har udsat flere Pulse-punkter. Overvej færre påmindelser i Agent Hub.');
  return redactSecrets({ day, generatedAt: now.toISOString(), sources, focus: focus || 'default', items: items.slice(0, 10),
    suggestions, hints }, secrets);
}

export function formatOwnerDay(plan) {
  return ['Dagsplan · ' + plan.day, ...plan.items.slice(0, 5).map(x => x.source + ' · ' + x.title + ' — ' + x.reason),
    ...plan.hints, ...(plan.suggestions.length ? ['Mulige aftaler med dig selv kan gennemgås under Hjem.'] : [])].join('\n').slice(0, 1800);
}
