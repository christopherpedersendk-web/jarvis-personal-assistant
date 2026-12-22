import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTodayOverview, planningInsights } from '../planning-advisor.mjs';
import { buildCommandCenter } from '../organizer-core.mjs';

function example() {
  const now = new Date('2026-10-25T00:10:00Z');
  const task = { id: 'one', title: 'Ring til værksted', status: 'pending', revision: 1,
    plannedStart: '2026-10-25T02:30:00+02:00', durationMinutes: 45 };
  const event = { id: 'busy', title: 'Private meeting', start: '2026-10-25T02:00:00+01:00', end: '2026-10-25T02:30:00+01:00' };
  const calendarSnapshot = { ready: true, calendarId: 'private', cacheState: 'ready',
    fetchedAt: '2026-10-25T00:00:00Z', expiresAt: '2026-10-25T00:15:00Z',
    coverage: { start: '2026-10-24T22:00:00Z', end: '2026-10-25T23:00:00Z', complete: true },
    events: [event] };
  return { now, state: { personalTasks: [task] }, calendarSnapshot };
}

test('C6 Copenhagen repeated hour yields one sourced warning without modifying a task', () => {
  const input = example(), before = structuredClone(input);
  const rows = buildCommandCenter({ ...input, organizer: { upcoming: () => [] } }).todayOverview.priorities;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].priority, 'high');
  assert.equal(rows[0].conflict.source.eventId, 'busy');
  assert.equal(rows[0].conflict.start, '2026-10-25T01:00:00.000Z');
  const cards = planningInsights(input);
  assert.equal(cards[0].kind, 'calendar_task_overlap');
  assert.doesNotMatch(JSON.stringify(cards), /Private meeting|calendarId/);
  assert.deepEqual(input, before);
});

test('C6 ignore stale, incomplete, duplicate, cancelled, free and adjacent calendar events', () => {
  for (const change of [
    c => c.expiresAt = c.fetchedAt, c => c.coverage.complete = false, c => c.coverage.calendarId = 'other',
    c => c.events.push({ ...c.events[0] }), c => c.events[0].status = 'cancelled',
    c => c.events[0].transparency = 'transparent', c => c.events[0].start = '2026-10-25T01:15:00Z',
    c => c.events[0].allDay = true, c => c.ready = false,
  ]) {
    const input = example();
    change(input.calendarSnapshot);
    assert.deepEqual(planningInsights(input), []);
  }
});

test('C6 earliest verified conflict wins across multiple events, including locked tasks', () => {
  const input = example(), task = input.state.personalTasks[0];
  task.lockedStart = task.plannedStart;
  delete task.plannedStart;
  input.calendarSnapshot.events.push({ id: 'first', start: '2026-10-25T00:35:00Z', end: '2026-10-25T00:55:00Z' });
  assert.equal(buildTodayOverview(input).priorities[0].conflict.source.eventId, 'first');
  task.status = 'completed';
  assert.deepEqual(planningInsights(input), []);
});

test('C6 suggest unreserved stock expiring within two Copenhagen calendar days', () => {
  const input = { state: {}, now: new Date('2026-12-21T23:15:00Z'),
    inventory: { configured: true, revision: 4, items: [
      ['Ris',22,1], ['Pasta',24,2], ['Bønner',25,2], ['Udløbet',21,1], ['Reserveret',22,0], ['password=synthetic',22,1],
    ].map(([name,day,availableQuantity]) => ({ name, availableQuantity, expiresAt: '2026-12-' + day })) } };
  const [row] = planningInsights(input);
  assert.equal(row.severity, 'high');
  assert.match(row.detail, /Ris.*Pasta/);
  assert.doesNotMatch(row.detail, /Bønner|Udløbet|Reserveret|synthetic/);
  input.inventory.configured = false;
  assert.deepEqual(planningInsights(input), []);
});
