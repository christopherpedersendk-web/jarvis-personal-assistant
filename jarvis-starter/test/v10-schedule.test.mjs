import test from 'node:test';
import assert from 'node:assert/strict';
import { readSchedule, updateSchedule } from '../briefing-settings.mjs';
import { DurableState } from '../durable-state.mjs';

test('daily report defaults to opt-in and accepts deployment settings', () => {
  assert.deepEqual(readSchedule({}, {}), { enabled: false, morningTime: '07:15', eveningTime: '20:30', revision: 0 });
  assert.equal(readSchedule({}, { ASTINUS_DAILY_BRIEFINGS: 'yes' }).enabled, true);
});

test('schedule rejects invalid input and stale updates, survives restart and ignores extra keys', async () => {
  let disk;
  const store = new DurableState({ initial: {}, write: async raw => { disk = JSON.parse(raw); } });
  await store.initialize();
  const context = { state: store.state, transact: store.transact.bind(store), save: store.save.bind(store) };
  const draft = { enabled: true, morningTime: '08:30', eveningTime: '21:00', revision: 0 };
  for (const bad of [{ enabled: 'true' }, { morningTime: '24:00' }, { eveningTime: '11:59' }, { morningTime: '12:00' }, { eveningTime: '22:65' }]) {
    await assert.rejects(updateSchedule(context, { ...draft, ...bad }), { status: 400 });
  }
  const both = await Promise.allSettled([updateSchedule(context, { ...draft, unexpected: 'discard' }), updateSchedule(context, draft)]);
  assert.equal(both.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(both.find(item => item.status === 'rejected').reason.status, 409);
  assert.deepEqual(disk.dailyBriefingPreferences, { ...draft, revision: 1 });
  await updateSchedule(context, { ...draft, revision: 1, enabled: false });
  assert.equal(readSchedule(disk, { ASTINUS_DAILY_BRIEFINGS: 'yes' }).enabled, false);
});
