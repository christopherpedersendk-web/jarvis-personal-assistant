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

test('PulseEngine aligns with real ReceiptVault, FollowUpCases, PersonalTasks, failed jobs, price watches, and Europe/Copenhagen quiet hours', async () => {
  // 2026-12-07T21:15:00Z is 22:15 in Europe/Copenhagen (CET = UTC+1) -> inside 22:00-07:30 quiet hours
  const cetNightUtc = new Date('2026-12-07T21:15:00Z');
  const cetDayUtc = new Date('2026-12-07T11:00:00Z');
  const { engine } = makeEngine({
    personalTasks: [
      { id: 't-open', title: 'Betal regning', status: 'pending', deadline: '2026-12-08T12:00:00Z', purpose: 'Undgå rykker' },
      { id: 't-done', title: 'Allerede klaret', status: 'completed' },
    ],
    followUpCases: [
      { id: 'c-open', awaiting: 'Svar fra VVS', status: 'open', nextCheckAt: '2026-12-08T09:00:00Z', stopCondition: 'Tid bekræftet' },
      { id: 'c-done', awaiting: 'Lukket sag', status: 'completed' },
    ],
    receipts: [
      { id: 'r-real', itemTitle: 'Espressomaskine', merchant: 'Elgiganten', warrantyExpiresAt: '2026-12-18' },
    ],
    tasks: [
      { id: 'job-1', title: 'Morgenrapport', status: 'failed', lastError: 'HTTP 429' },
    ],
    priceWatches: [
      { id: 'pw-1', title: 'Sonos Era 100', store: 'HiFi', targetPriceDkk: 1800, lastPriceDkk: 1699,
        lastObservationStatus: 'ok', checkIntervalMinutes: 720,
        lastCheckedAt: cetDayUtc.toISOString(), lastObservedAt: cetDayUtc.toISOString() },
    ],
  });

  await engine.configure({ enabled: true });
  const nightSnap = engine.snapshot(cetNightUtc);
  assert.equal(nightSnap.inQuietHours, true, '21:15Z must be quiet hours in Europe/Copenhagen (22:15 CET)');
  assert.equal(nightSnap.openCount, 5);
  assert.deepEqual(await engine.dueCheckIn(cetNightUtc), []);

  const daySnap = engine.snapshot(cetDayUtc);
  assert.equal(daySnap.inQuietHours, false);
  const kinds = new Set(daySnap.items.map(i => i.kind));
  assert.deepEqual(kinds, new Set(['task', 'follow-up', 'warranty', 'monitor', 'price-watch']));
  assert.ok(daySnap.items.some(i => i.title.includes('Espressomaskine')));
  assert.ok(daySnap.items.some(i => i.title.includes('Svar fra VVS')));
  assert.ok(daySnap.items.some(i => i.title.includes('Fejlet opgave: Morgenrapport')));
  assert.ok(daySnap.items.some(i => i.title.includes('Pris nået: Sonos Era 100')));
});

test('Discord Pulse interactive buttons build Færdig/Udsæt/Drop and enforce owner-only interaction parsing', async () => {
  const { buildPulseComponents, parsePulseInteraction } = await import('../discord-gateway.mjs');
  const rows = buildPulseComponents({ id: 'task:1234-abc' });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].components.map(c => c.custom_id), [
    'jarvis:pulse:resolve:task:1234-abc',
    'jarvis:pulse:snooze:task:1234-abc',
    'jarvis:pulse:drop:task:1234-abc',
  ]);

  const config = { userId: '111111111111111111', guildId: '222222222222222222' };
  const validEvent = {
    type: 3,
    id: '333333333333333333',
    token: 'tok-xyz',
    user: { id: '111111111111111111' },
    data: { custom_id: 'jarvis:pulse:snooze:task:1234-abc' },
    message: { content: 'Pulse check-in' },
  };
  const parsed = parsePulseInteraction(validEvent, config);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.decision, 'snooze');
  assert.equal(parsed.itemId, 'task:1234-abc');

  const wrongUser = parsePulseInteraction({ ...validEvent, user: { id: '999999999999999999' } }, config);
  assert.equal(wrongUser.ok, false);
  assert.equal(wrongUser.reason, 'user');
});


