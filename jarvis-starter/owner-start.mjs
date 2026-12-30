import { redactSecrets } from './privacy.mjs';

// Fixed, existing browser destinations. The start page is a summary, never an
// approval surface or a new source of truth for provider state.
const destinations = new Map([
  ['Kalender', '?view=home'],
  ['Opgave', '?view=home'],
  ['Opfølgning', '?view=home'],
  ['Overvågning', '?view=home'],
  ['Lager', '?view=food&tab=meals'],
  ['Madplan', '?view=food&tab=meals'],
  ['Husstand', '?view=food&tab=meals'],
  ['Vejr', '?view=home'],
  ['Bus', '?view=home'],
  ['Tog', '?view=home'],
]);
const sourceStates = new Set(['ready', 'unknown', 'stale', 'unavailable', 'expired_login', 'outside_coverage']);
const priorities = new Set(['important', 'relevant', 'information']);
const confidence = new Set(['recorded', 'observed', 'predicted', 'planned']);
const dayFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen' });
const decisionHref = '?view=home&attention=1';

function sourceState(value) {
  return sourceStates.has(value) ? value : 'unknown';
}

function safeCard(item, now, secrets) {
  if (!item || !destinations.has(item.source) || !priorities.has(item.priority) ||
      !confidence.has(item.confidence) || typeof item.title !== 'string' || !item.title.trim() ||
      typeof item.reason !== 'string') return null;
  const observed = Date.parse(item.observedAt), expires = Date.parse(item.expiresAt);
  if (!Number.isFinite(observed) || observed > now || !(expires > now)) return null;
  return {
    source: item.source,
    title: redactSecrets(item.title, secrets).slice(0, 160),
    reason: redactSecrets(item.reason, secrets).slice(0, 600),
    priority: item.priority, confidence: item.confidence,
    observedAt: new Date(observed).toISOString(),
    expiresAt: new Date(expires).toISOString(),
    href: destinations.get(item.source),
  };
}

// Read exclusively from existing local projections. A failed section remains
// unavailable, never an invented zero count or an all-clear dashboard.
export function buildOwnerStart({ scope, now = new Date(), getDay, getApprovals, stopped, secrets = [] }) {
  if (scope !== 'owner') throw Object.assign(new Error('Kræver ejeradgang.'), { status: 403 });
  const stamp = now.getTime();
  const day = dayFormatter.format(now);
  let plan = null;
  try {
    const candidate = getDay(now);
    if (candidate?.day === day && Date.parse(candidate.generatedAt) === stamp && Array.isArray(candidate.items)) {
      plan = candidate;
    }
  } catch { /* Local projection currently unavailable. Do not expose raw error. */ }

  let pending = null;
  try {
    const count = getApprovals(stamp)?.total;
    if (Number.isSafeInteger(count) && count >= 0) pending = count;
  } catch { /* A missing approval count is not zero. */ }

  const cards = [];
  const seen = new Set();
  for (const item of plan?.items || []) {
    const card = safeCard(item, stamp, secrets);
    if (!card) continue;
    const key = JSON.stringify([card.source, card.title, card.reason]);
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push(card);
    if (cards.length === 5) break;
  }

  return {
    version: 1,
    day, generatedAt: now.toISOString(),
    assistant: { state: stopped === true ? 'stopped' : stopped === false ? 'not_stopped' : 'unknown' },
    focus: {
      state: plan ? 'ready' : 'unavailable', cards,
      sources: {
        calendar: sourceState(plan?.sources?.calendar),
        weather: sourceState(plan?.sources?.weather),
        transit: sourceState(plan?.sources?.transit),
      },
      href: '?view=home-network',
    },
    approvals: {
      state: pending === null ? 'unavailable' : 'ready', pending, href: decisionHref,
    },
  };
}
