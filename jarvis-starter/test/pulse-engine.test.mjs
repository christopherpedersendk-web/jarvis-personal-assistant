import test from 'node:test';
import assert from 'node:assert/strict';
import { PulseEngine } from '../pulse-engine.mjs';

function makeEngine(initialState = {}) {
  const state = { personalTasks: [], followUpCases: [], receipts: [], ...initialState };
  let saves = 0;
  const save = async () => { saves += 1; };
  const engine = new PulseEngine({ state, save });
  return { state, engine, getSaves: () => saves };
}

test('PulseEngine defaults to disabled (H2/I4) with both Web and Discord channels ready', () => {
  const { engine } = makeEngine();
  const snap = engine.snapshot(new Date('2026-12-07T10:00:00'));
  assert.equal(snap.enabled, false);
  assert.deepEqual(snap.channels, { web: true, discord: true });
  assert.equal(snap.openCount, 0);
});

test('PulseEngine unifies custom items, open tasks, follow-up cases, and expiring warranties', async () => {
  const now = new Date('2026-12-07T10:00:00Z');
  const { engine } = makeEngine({
    personalTasks: [{ id: 't1', title: 'Ring til værksted', status: 'open', dueAt: '2026-12-08T10:00:00Z' }],
    followUpCases: [{ id: 'c1', title: 'Afventer svar fra bank', status: 'open' }],
    receipts: [{ id: 'r1', merchant: 'Elgiganten', warrantyUntil: '2026-12-20' }],
  });
  await engine.registerItem({ title: 'Tjek forsikring', priority: 'low', source: 'discord' });

  const snap = engine.snapshot(now);
  assert.equal(snap.openCount, 4);
  const kinds = new Set(snap.items.map(i => i.kind));
  assert.deepEqual(kinds, new Set(['open-loop', 'task', 'follow-up', 'warranty']));
});

test('PulseEngine respects context energy, snooze, resolve, quiet hours, and daily nudge budget', async () => {
  const { engine } = makeEngine();
  await engine.configure({ enabled: true, maxDailyNudges: 2, quietHours: { start: '22:00', end: '07:30' } });
  const lowItem = await engine.registerItem({ title: 'Ryd op i skur', priority: 'low' });
  const highItem = await engine.registerItem({ title: 'Svar lægen', priority: 'high' });

  await engine.updateContext({ focus: 'Travlt på arbejde', energy: 'low', note: 'Træt i dag' });
  const dayTime = new Date(2026, 11, 7, 14, 0, 0);
  const snap = engine.snapshot(dayTime);
  assert.equal(snap.items[0].id, highItem.id);
  assert.ok(snap.items[0].score > snap.items[1].score);

  // Quiet hours suppress check-ins
  const nightTime = new Date(2026, 11, 7, 23, 15, 0);
  assert.deepEqual(await engine.dueCheckIn(nightTime), []);

  // Daytime check-in returns due items and respects cooldown
  const firstNudge = await engine.dueCheckIn(dayTime);
  assert.equal(firstNudge.length, 2);
  assert.deepEqual(await engine.dueCheckIn(new Date(2026, 11, 7, 15, 0, 0)), []);

  // Snooze and resolve remove items from active snapshot
  await engine.snoozeItem(lowItem.id, 48);
  await engine.resolveItem(highItem.id);
  assert.equal(engine.snapshot(dayTime).openCount, 0);
});
