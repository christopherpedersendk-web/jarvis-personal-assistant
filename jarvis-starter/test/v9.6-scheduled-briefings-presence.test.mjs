import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateScheduledBriefing } from '../daily-briefing.mjs';
import { evaluateHomePresenceFromEntities } from '../cross-module-intelligence.mjs';

test('v9.6.0 Scheduled Briefings fire once per Copenhagen morning/evening window and are idempotent', async () => {
  const state = {};
  const delivered = [];

  // 07:20 CET (Europe/Copenhagen) -> within 07:15..08:00 morning window
  const morningNow = new Date('2026-12-17T06:20:00Z');
  const first = await evaluateScheduledBriefing({
    state,
    now: morningNow,
    onDeliver: b => delivered.push(b.mode),
  });
  assert.equal(first.fired, true);
  assert.equal(first.mode, 'morning');
  assert.deepEqual(delivered, ['morning']);

  // Second tick in the same morning window does NOT double-fire
  const dup = await evaluateScheduledBriefing({
    state,
    now: new Date('2026-12-17T06:35:00Z'),
    onDeliver: b => delivered.push(b.mode),
  });
  assert.equal(dup.fired, false);
  assert.deepEqual(delivered, ['morning']);

  // 20:40 CET -> within 20:30..21:15 evening window
  const evening = await evaluateScheduledBriefing({
    state,
    now: new Date('2026-12-17T19:40:00Z'),
    onDeliver: b => delivered.push(b.mode),
  });
  assert.equal(evening.fired, true);
  assert.equal(evening.mode, 'evening');
  assert.deepEqual(delivered, ['morning', 'evening']);
});

test('v9.6.0 HA Presence Sync is fail-closed when no person.* entities exist and detects all-away accurately', () => {
  const empty = evaluateHomePresenceFromEntities([]);
  assert.equal(empty.away, false);
  assert.equal(empty.totalPersons, 0);

  const oneHome = evaluateHomePresenceFromEntities([
    { entity_id: 'person.chris', state: 'home' },
    { entity_id: 'person.partner', state: 'not_home' },
    { entity_id: 'light.stue', state: 'on' },
  ]);
  assert.equal(oneHome.away, false);
  assert.equal(oneHome.homeCount, 1);
  assert.equal(oneHome.totalPersons, 2);

  const allAway = evaluateHomePresenceFromEntities([
    { entity_id: 'person.chris', state: 'not_home' },
    { entity_id: 'person.partner', state: 'work' },
  ]);
  assert.equal(allAway.away, true);
  assert.equal(allAway.homeCount, 0);
  assert.equal(allAway.totalPersons, 2);
});
