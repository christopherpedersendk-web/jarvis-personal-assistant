import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ownerDay, reviewCommitment, formatOwnerDay } from '../owner-day.mjs';
import { buildTodayOverview } from '../planning-advisor.mjs';
import { PulseEngine, allowNudgeDM } from '../pulse-engine.mjs';
import { PersonalClaims, ownerChoice } from '../personal-claims.mjs';
import { FollowUpCases } from '../follow-up-cases.mjs';
import { createOwnerReview } from '../owner-review.mjs';
import { DurableState } from '../durable-state.mjs';
import { extractCommitmentsFromText } from '../session-wrapup.mjs';
import { AgentLearningBridge } from '../agent-learning.mjs';

const now = new Date('2026-12-22T09:00:00Z');
const iso = minutes => new Date(+now + minutes * 60000).toISOString();
const calendarSnapshot = {
  calendarId: 'private', ready: true, fetchedAt: iso(-5), expiresAt: iso(15),
  coverage: { start: iso(-600), end: iso(840), complete: true },
  events: [{ id: 'm', title: 'Private meeting', start: iso(45), end: iso(75) }],
};
function daily(state, other = {}) {
  const overview = buildTodayOverview({ state, now, calendarSnapshot });
  return ownerDay({ state, overview, scope: 'owner', now, ...other });
}

test('C15–16 combine timestamped evidence without leaking mail or calendar details', () => {
  const state = {
    personalTasks: [{ id: 'task', status: 'pending', deadline: iso(20), title: 'Betal regning' }],
    emailAssistant: { drafts: [{ id: 'x', status: 'pending', expiresAt: iso(10), body: 'Private email' }] },
  };
  const initial = structuredClone(state);
  const plan = daily(state, { weather: { observedAt: iso(-2), weather: { current: { temperatureC: 5, precipitationMm: 1 } } },
    transit: { readAt: iso(0), next: { line: '1A', epoch: +now / 1000 + 300, label: 'Forventet (+4 min.)' },
      train: { cancelled: true, epoch: +now / 1000 + 600 } } });
  assert.equal(plan.items[0].source, 'Godkendelser');
  assert.match(plan.items.find(x => x.source === 'Opgave').reason, /Inden næste aftale/);
  const bus = plan.items.find(x => x.source === 'Bus');
  assert.match(bus.reason, /Forventet.*Regn/);
  assert.equal(bus.expiresAt, iso(1));
  assert.ok(plan.items.every(x => x.observedAt && x.confidence && Date.parse(x.expiresAt) > now.getTime()));
  assert.doesNotMatch(JSON.stringify(plan), /Private|Tog/);
  assert.match(formatOwnerDay(plan), /Betal regning/);
  assert.deepEqual(initial, state);
  assert.throws(() => daily(state, { scope: 'guild:1' }), { status: 403 });
});

test('C15 expired evidence and skipped stops produce no travel or calendar inference', () => {
  const state = {};
  const plan = daily(state, {
    overview: buildTodayOverview({ state, now, calendarSnapshot: { ...calendarSnapshot, expiresAt: iso(-1) } }),
    weather: { observedAt: iso(-35), weather: { current: { temperatureC: 6 } } },
    transit: { readAt: iso(0), next: { skipped: true, epoch: +now / 1000 + 120 },
      train: { stale: true, label: 'Forventet', epoch: +now / 1000 + 180 } },
  });
  assert.deepEqual(plan.sources, { calendar: 'stale', weather: 'unknown', transit: 'unknown' });
  assert.equal(plan.items.length, 0);
  assert.match(formatOwnerDay(plan), /Ledig tid er ukendt/);
});

function commitment(id = 'one') {
  return { id, status: 'open', kind: 'open-loop', source: 'session-wrapup',
    title: extractCommitmentsFromText('Husk at ringe til tandlægen.')[0], createdAt: iso(-5), updatedAt: iso(-5) };
}

async function setup(initial) {
  const f = { time: +now, sent: [] };
  const store = new DurableState({ initial: { pulse: { enabled: true, items: [commitment()] }, inbox: [],
    settings: { discordAlertsEnabled: true }, ...initial }, write: async raw => {
    if (f.fail) throw new Error('disk');
    f.disk = JSON.parse(raw);
  } });
  const deps = { state: store.state, save: () => store.save(), transact: store.transact.bind(store), now: () => new Date(f.time) };
  const followUps = new FollowUpCases(deps);
  const pulse = new PulseEngine(deps);
  const claims = new PersonalClaims(deps);
  const bridge = new AgentLearningBridge({ ...deps, claims });
  const review = createOwnerReview({ ...deps, followUps, canRun: () => true,
    secretary: { addInbox: async item => deps.state.inbox.push(item) }, notify: async item => f.sent.push(item) });
  await store.initialize();
  return Object.assign(f, deps, { pulse, claims, bridge, review, followUps,
    apply: input => reviewCommitment({ ...deps, followUps }, input) });
}

test('C17 one reviewed commitment becomes one inbox-only follow-up across restart', async () => {
  const f = await setup({ pulse: { enabled: true, items: [commitment(), commitment('two')] } });
  const rows = daily(f.state).suggestions;
  assert.equal(rows.length, 1);
  assert.deepEqual(await f.pulse.dueCheckIn(now), []);
  const input = { ...rows[0], action: 'follow', discordReminder: true, title: 'changed client title' };
  const outcomes = await Promise.allSettled([f.apply(input), f.apply(input)]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(daily(f.state).suggestions.length, 0);
  const [record] = f.followUps.list();
  assert.equal(record.awaiting, commitment().title);
  assert.equal(record.discordReminder, false);
  assert.equal(record.nextCheckAt, iso(1440));
  const next = await setup(f.disk);
  next.time += 86400000;
  assert.equal(await next.review.tick(), 1);
  assert.deepEqual(await next.pulse.dueCheckIn(new Date(next.time)), []);
  assert.equal(await (await setup(next.disk)).review.tick(), 0);
  assert.equal(next.state.inbox.length, 1);
  assert.equal(next.sent.length, 0);
});

test('C17 stale, sensitive, expired and dismissed suggestions never create tasks', async () => {
  const f = await setup();
  const [item] = daily(f.state).suggestions;
  await assert.rejects(f.apply({ ...item, basis: 'wrong', action: 'follow' }), { status: 409 });
  f.fail = true;
  await assert.rejects(f.apply({ ...item, action: 'follow' }), /disk/);
  f.fail = false;
  await f.apply({ ...item, action: 'dismiss' });
  assert.equal(f.followUps.list().length, 0);
  assert.deepEqual(daily(f.state).suggestions, []);
  assert.deepEqual(f.claims.list(), []);
  const state = { pulse: { items: [{ ...commitment(), title: 'password=secret123' },
    { ...commitment('two'), createdAt: iso(-12000) }] } };
  assert.deepEqual(daily(state).suggestions, []);
});

test('C18 preference stays pending until confirmed, supports editing and revocation', async () => {
  const f = await setup();
  const change = data => f.bridge.changeReplyStyle({ group: 'focus', ...data });
  const { id } = await change({ action: 'propose', choice: 'tasks' });
  assert.equal(daily(f.state).focus, 'default');
  await change({ id, expectedRevision: 1, action: 'edit', choice: 'household' });
  await f.transact(['personalClaims'], () => f.claims.decision(id, 2, 'confirm'));
  assert.equal(daily(f.state).focus, 'household');
  await assert.rejects(change({ action: 'propose', choice: 'inbox' }), { status: 400 });
  await change({ id, expectedRevision: 3, action: 'delete' });
  assert.equal(daily(f.state).focus, 'default');
});

test('C19 quiet hours, high priority, concurrent claims and daily budget survive restart', async () => {
  const f = await setup({ pulse: { enabled: true, maxDailyNudges: 3, items: ['normal', 'high', 'high'].map((priority, i) =>
    ({ id: 'x'+i, title: 'Test ' + i, status: 'open', priority, createdAt: iso(-10) })) } });
  const { id } = await f.bridge.changeReplyStyle({ group: 'nudges', action: 'propose', choice: 'important' });
  await f.transact(['personalClaims'], () => f.claims.decision(id, 1, 'confirm'));
  assert.equal(ownerChoice(f.state, 'nudges', now), 'important');
  assert.deepEqual(await f.pulse.dueCheckIn(new Date(iso(-240))), []);
  const due = (await Promise.all([f.pulse.dueCheckIn(now), f.pulse.dueCheckIn(now)])).flat();
  assert.deepEqual(due.map(row => row.priority), ['high', 'high']);
  const restarted = await setup(f.disk);
  assert.equal(restarted.pulse.snapshot(now).remainingNudgesToday, 1);
  assert.deepEqual(await restarted.pulse.dueCheckIn(now), []);
});

test('C19 inbox-only keeps the local receipt and suppresses optional Discord', async () => {
  const f = await setup();
  assert.equal(allowNudgeDM(f.state, new Date(iso(-240))), false);
  const { id } = await f.bridge.changeReplyStyle({ group: 'nudges', action: 'propose', choice: 'inbox' });
  await f.transact(['personalClaims'], () => f.claims.decision(id, 1, 'confirm'));
  await f.transact(['followUpCases'], () => f.followUps.create({ awaiting: 'Svar', nextCheckAt: iso(-1),
    source: { kind: 'manual', id: 'fix' }, stopCondition: 'Svar modtaget', reminderEnabled: true, discordReminder: true }));
  assert.equal(await f.review.tick(), 1);
  assert.equal(f.state.inbox.length, 1);
  assert.equal(f.sent.length, 0);
});

test('C15 owner chat is local and returns no personal plan to a guild', async () => {
  const src = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  let reads = 0;
  const ctx = { currentOwnerDay() { reads++; return daily({}); }, formatOwnerDay, providerControl: { assertAllowed() {} } };
  vm.runInNewContext(src.slice(src.indexOf('function processTextMessage('), src.indexOf('async function handleMasterMessage(')), ctx);
  assert.match(await ctx.processTextMessage('!dagsplan', 'discord', 'guild:x'), /privat/);
  assert.equal(reads, 0);
  assert.match(await ctx.processTextMessage('!dagsplan'), /Dagsplan/);
  assert.equal(reads, 1);
});

test('C16 estimates include uncertainty and cannot promise a free time slot', () => {
  const task = { id: 'a', title: 'Send oversigt', status: 'pending', deadline: iso(30),
    durationMinutes: 20, durationUncertaintyMinutes: 15 };
  const state = { personalTasks: [task] };
  assert.match(daily(state).items[0].reason, /35 min.*kan ikke nås/);
  task.durationUncertaintyMinutes = 5;
  assert.match(daily(state).items[0].reason, /25 min.*hvis tiden er ledig/);
  assert.equal(daily(state).items[0].expiresAt, iso(5));
  assert.equal(task.plannedStart, undefined);
});

test('C17 Danish control sends only the selected evidence and action', async () => {
  const src = readFileSync(new URL('../public/view-home.js', import.meta.url), 'utf8');
  const buttons = [];
  let sent;
  const ctx = { byId: () => ({ replaceChildren() {} }), getToken: () => 'ok', toast() {},
    setTimeout() {}, clearTimeout() {}, formatTime: String, savingRecommendation: false,
    refreshCrossModuleIntelligence: async () => {},
    api: async (route, req) => { sent = [route, JSON.parse(req.body)]; },
    el: (tag, props) => { if (tag === 'button') buttons.push(props); return {}; } };
  vm.runInNewContext(src.slice(src.indexOf('let dayExpiry;'), src.indexOf('async function refreshCrossModuleIntelligence()')), ctx);
  const plan = daily({ pulse: { items: [commitment()] } });
  ctx.renderOwnerDay(plan);
  assert.equal(buttons.length, 2);
  await buttons[0].onClick({ currentTarget: {} });
  assert.deepEqual(sent, ['/api/intelligence/commitments', { action: 'follow', id: 'one', basis: plan.suggestions[0].basis }]);
});
