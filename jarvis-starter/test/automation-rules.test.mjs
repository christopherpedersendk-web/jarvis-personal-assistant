import test from 'node:test';
import assert from 'node:assert/strict';
import { AutomationRulesService } from '../automation-rules.mjs';
import { PulseEngine } from '../pulse-engine.mjs';
import { OrganizerCore } from '../organizer-core.mjs';

test('AutomationRulesService evaluates Europe/Copenhagen schedules once per day and enforces DK2 price cooldown', async () => {
  const state = { automations: {}, pulse: {}, organizer: [] };
  const inbox = [];
  const discordMessages = [];
  let currentNow = new Date('2026-12-06T16:05:00.000Z'); // 17:05 CET (Sunday in Europe/Copenhagen)
  let stopped = false;

  const pulseEngine = new PulseEngine({ state, save: async () => {} });
  const service = new AutomationRulesService({
    state,
    save: async () => {},
    control: { isStopped: () => stopped },
    pulseEngine,
    secretary: { addInbox: async entry => inbox.push(entry) },
    notifyDiscord: async (title, text) => discordMessages.push({ title, text }),
    energyWeatherClient: {
      getSpotPrices: async () => ({
        available: true,
        level: 'low',
        current: { priceDkkPerKwh: 0.42, hourDK: '17:00' },
        cheapestWindow: { startHourDK: '02:00', endHourDK: '04:00', avgDkkPerKwh: 0.25 },
      }),
    },
    now: () => currentNow,
  });

  const sundayRule = await service.createRule({
    name: 'Søndags-overblik',
    trigger: { type: 'schedule', time: '17:00', days: ['sun'] },
    action: { type: 'notify', title: 'Søndag', message: 'Tid til ugens madplan', channels: ['web', 'discord'] },
  });
  const cheapPowerRule = await service.createRule({
    name: 'Billig DK2-strøm',
    trigger: { type: 'dk2_price_below', maxDkkPerKwh: 0.50 },
    action: { type: 'pulse_item', title: 'Start opvaskemaskine ved lav elpris', priority: 'high' },
    cooldownMinutes: 360,
  });
  assert.ok(sundayRule.id && cheapPowerRule.id);

  // First tick fires both rules
  const first = await service.tick(currentNow);
  assert.equal(first.fired.length, 2);
  assert.equal(inbox.length, 1);
  assert.equal(discordMessages.length, 1);
  assert.equal(pulseEngine.snapshot().openCount, 1);

  // Second tick 10 minutes later must NOT double-fire either rule
  currentNow = new Date('2026-12-06T16:15:00.000Z');
  const second = await service.tick(currentNow);
  assert.equal(second.fired.length, 0);

  // Emergency stop pauses all ticks
  stopped = true;
  currentNow = new Date('2026-12-07T08:00:00.000Z');
  const halted = await service.tick(currentNow);
  assert.equal(halted.stopped, true);
  assert.equal(halted.fired.length, 0);

  // Rejects unsafe/unknown actions
  await assert.rejects(() => service.createRule({
    name: 'Ulovlig handling',
    trigger: { type: 'interval', everyMinutes: 60 },
    action: { type: 'checkout_order' },
  }));
});

test('AutomationRulesService stores only SHA-256 webhook hash and verifies secret in constant time', async () => {
  const state = { automations: {}, pulse: {}, organizer: [] };
  const pulseEngine = new PulseEngine({ state, save: async () => {} });
  const organizer = new OrganizerCore({ state, save: async () => {} });

  const service = new AutomationRulesService({
    state,
    save: async () => {},
    control: { isStopped: () => false },
    pulseEngine,
    organizer,
  });

  const created = await service.createWebhook({ name: 'iPhone Indkøb', action: 'shopping_append' });
  assert.match(created.secret, /^whsec_[0-9a-f]{48}$/);
  assert.equal(created.shortcutTemplate.path, `/api/webhooks/${created.webhook.id}`);

  // Stored state must NEVER contain plaintext secret
  const serializedState = JSON.stringify(state.automations);
  assert.ok(!serializedState.includes(created.secret));
  assert.equal(service.listWebhooks()[0].secretHash, undefined);

  // Wrong secret is rejected with 401
  await assert.rejects(
    () => service.triggerWebhook({ hookId: created.webhook.id, providedSecret: 'whsec_wrong', payload: { name: 'Smør' } }),
    err => err.status === 401 && err.code === 'WEBHOOK_UNAUTHORIZED',
  );

  // Secret inside payload is rejected with 400
  await assert.rejects(
    () => service.triggerWebhook({
      hookId: created.webhook.id,
      providedSecret: created.secret,
      payload: { name: 'sk-1234567890abcdefghijklmnop' },
    }),
    err => err.status === 400,
  );

  // Valid trigger appends directly to Indkøbsliste with 0 tokens
  const triggered = await service.triggerWebhook({
    hookId: created.webhook.id,
    providedSecret: created.secret,
    payload: { name: 'Havremælk', quantity: 2, unit: 'L' },
  });
  assert.equal(triggered.ok, true);
  assert.equal(triggered.outcome.action, 'shopping_append');
  assert.equal(service.listWebhooks()[0].triggerCount, 1);
  const lists = organizer.summary();
  assert.equal(lists.length, 1);
  assert.match(organizer.findCollection(lists[0].id).items[0].text, /Havremælk \(2 L\)/);

  // Disabled webhook returns 409
  await service.toggleWebhook(created.webhook.id, false);
  await assert.rejects(
    () => service.triggerWebhook({ hookId: created.webhook.id, providedSecret: created.secret, payload: { name: 'Kaffe' } }),
    err => err.status === 409 && err.code === 'WEBHOOK_DISABLED',
  );
});
