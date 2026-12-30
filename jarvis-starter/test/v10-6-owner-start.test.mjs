import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOwnerStart } from '../owner-start.mjs';
import { ownerDay } from '../owner-day.mjs';
import { buildTodayOverview } from '../planning-advisor.mjs';
import { approvalSummary } from '../approval-summary.mjs';

const now = new Date('2026-12-30T09:00:00Z');
const iso = minutes => new Date(+now + minutes * 60_000).toISOString();
const card = (source, extra = {}) => ({
  source, title: 'Eksempel', reason: 'Gennemgå lokalt registreret grundlag',
  priority: 'important', confidence: 'recorded', observedAt: iso(-5), expiresAt: iso(30), ...extra,
});
const model = items => ({ day: '2026-12-30', generatedAt: iso(0), items,
  sources: { calendar: 'ready', weather: 'stale', transit: 'unknown' } });
const build = (overrides = {}) => buildOwnerStart({
  now, scope: 'owner', stopped: false, getDay: () => model([]),
  getApprovals: () => ({total: 0}), ...overrides,
});

test('V10.6 start uses real owner day and approval contracts, no mutation or duplicated approval card', () => {
  const state = {
    personalTasks: [{ id: 'tax', status: 'pending', deadline: iso(20), title: 'Gennemgå opgaven' }],
    emailAssistant: { drafts: [{ id: 'mail', status: 'pending', expiresAt: iso(10), body: 'PrivateMailCanary' }] },
  };
  const initial = structuredClone(state);
  const calendarSnapshot = {
    calendarId: 'private', ready: true, fetchedAt: iso(-5), expiresAt: iso(15),
    coverage: { start: iso(-600), end: iso(900), complete: true },
    events: [{ id: 'event', title: 'PrivateCalendarCanary', start: iso(45), end: iso(75) }],
  };
  const result = build({
    getDay: at => ownerDay({ state, now: at, scope: 'owner',
      overview: buildTodayOverview({ state, now: at, calendarSnapshot }) }),
    getApprovals: stamp => approvalSummary({ email: state.emailAssistant }, stamp),
  });
  assert.equal(result.version, 1);
  assert.equal(result.approvals.pending, 1);
  assert.equal(result.approvals.href, '?view=home&attention=1');
  assert.equal(result.focus.state, 'ready');
  assert.equal(result.focus.sources.calendar, 'ready');
  assert.ok(result.focus.cards.some(c => c.title === 'Gennemgå opgaven'));
  assert.ok(!result.focus.cards.some(c => c.source === 'Godkendelser'));
  assert.doesNotMatch(JSON.stringify(result), /PrivateMailCanary|PrivateCalendarCanary/);
  assert.deepEqual(state, initial);
});

test('V10.6 start rejects missing, stale, future, unknown and duplicate cards; links are fixed', () => {
  const items = [
    card('Opgave', { expiresAt: iso(0) }),
    card('Bus', { observedAt: iso(1) }),
    card('External', { href: 'https://example.invalid' }),
    card('Kalender', { confidence: 'invented' }),
    card('Madplan', { title: 'Gem SecretSample123', href: 'javascript:unsafe', action: { raw: 'LeakCanary' } }),
    card('Madplan', { title: 'Gem SecretSample123', href: 'https://example.invalid' }),
    ...['Opfølgning', 'Lager', 'Bus', 'Tog', 'Husstand'].map(source => card(source)),
  ];
  const result = build({ getDay: () => model(items), secrets: ['SecretSample123'] });
  assert.equal(result.focus.cards.length, 5);
  assert.equal(result.focus.cards[0].href, '?view=food&tab=meals');
  assert.match(result.focus.cards[0].title, /hemmelighed skjult/);
  assert.deepEqual(result.focus.cards.map(x => x.source), ['Madplan', 'Opfølgning', 'Lager', 'Bus', 'Tog']);
  assert.doesNotMatch(JSON.stringify(result), /SecretSample123|javascript:|LeakCanary|https:/);
});

test('V10.6 start section failures remain separate and missing data is not zero', () => {
  const fail = () => { throw new Error('PrivateFailureCanary'); };
  const first = build({ getDay: fail, getApprovals: () => ({total: 2}), stopped: true });
  assert.equal(first.assistant.state, 'stopped');
  assert.equal(first.focus.state, 'unavailable');
  assert.deepEqual(first.focus.cards, []);
  assert.equal(first.approvals.pending, 2);
  const second = build({ getDay: () => model([]), getApprovals: fail });
  assert.equal(second.focus.state, 'ready');
  assert.equal(second.approvals.state, 'unavailable');
  assert.equal(second.approvals.pending, null);
  assert.doesNotMatch(JSON.stringify([first, second]), /PrivateFailureCanary/);
  assert.equal(build({ getDay: () => ({ ...model([]), generatedAt: iso(-1) }) }).focus.state, 'unavailable');
  assert.equal(build({ getApprovals: () => ({total: -1}) }).approvals.pending, null);
});

test('V10.6 start fails closed before touching projections for a non-owner', () => {
  let reads = 0;
  assert.throws(() => build({ scope: 'kiosk', getDay: () => ++reads, getApprovals: () => ++reads }), { status: 403 });
  assert.equal(reads, 0);
});
