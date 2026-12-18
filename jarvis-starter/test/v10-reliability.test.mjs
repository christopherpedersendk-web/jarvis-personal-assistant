import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { evaluateScheduledBriefing } from '../daily-briefing.mjs';
import { deliverBriefing } from '../briefing-delivery.mjs';
import { evaluateHomePresenceFromEntities as presence, freshAway } from '../cross-module-intelligence.mjs';

const now = new Date('2026-07-14T05:20:00Z');
const person = state => ({ entity_id: 'person.test', state });

test('presence refuses missing, unavailable and expired observations', () => {
  for (const value of ['unknown', 'unavailable', '', 'other']) {
    assert.equal(presence([person(value)], { now }).away, false);
  }
  assert.equal(presence(null).status, 'offline');
  assert.equal(presence([person('not_home')], { expected: ['person.second'] }).away, false);
  assert.equal(presence([{ ...person('work'), last_updated: '2025-01-01' }], { now }).status, 'stale');
  const snapshot = presence([person('not_home')], { now });
  assert.equal(freshAway(snapshot, now), true);
  assert.equal(freshAway(snapshot, new Date(+now + 900000)), false);
  assert.equal(freshAway({ away: true }, now), false);
});

test('overlapping ticks reserve once before delivery and survive reload', async () => {
  let disk = {};
  let sends = 0;
  let fail = false;
  const open = async () => {
    const store = new DurableState({ initial: disk, write: async raw => {
      if (fail) throw new Error('disk');
      disk = JSON.parse(raw);
    } });
    await store.initialize();
    return () => evaluateScheduledBriefing({
      state: store.state, now,
      claim: reserve => store.transact(['dailyBriefingSchedule'], async () => {
        if (!reserve()) return false;
        await store.save();
        return true;
      }),
      onDeliver: () => {
        assert.equal(disk.dailyBriefingSchedule.lastMorningDate, '2026-07-14');
        sends++;
      },
    });
  };
  const tick = await open();
  fail = true;
  await assert.rejects(tick(), /disk/);
  assert.equal(sends, 0);
  fail = false;
  await Promise.all([tick(), tick(), tick()]);
  await (await open())();
  assert.equal(sends, 1);
});

test('delivery reports separate outcomes and never retries a partial push', async () => {
  let calls = 0;
  const report = { title: 'Hej', text: 'Hej', sections: [] };
  const result = await deliverBriefing(report, {
    push: () => { calls++; return { sent: 1, failed: 1 }; },
    discord: () => false,
    inbox: () => { throw new Error('write'); },
  });
  assert.deepEqual(result, { webPush: 'partial', discord: 'unavailable', inbox: 'failed' });
  assert.equal(calls, 1);
  assert.deepEqual(await deliverBriefing(report, { push: () => ({ sent: 0, failed: 0 }), inbox: () => true }),
    { webPush: 'unavailable', discord: 'disabled', inbox: 'saved' });
});
