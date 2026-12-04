import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { TopicBriefingService } from '../topic-briefings.mjs';
import { SubscriptionTrackerService } from '../subscription-tracker.mjs';
import { GroceryMcpService } from '../grocery-mcp-connector.mjs';
import { createDailyBriefingExtras } from '../proactive-monitors.mjs';
import { validateAssistantTool } from '../assistant-tools.mjs';

async function createState(initial = {}) {
  const store = new DurableState({ initial, write: async () => {} });
  await store.initialize();
  return {
    state: store.state,
    save: () => store.save(),
    transact: (...args) => store.transact(...args),
  };
}

test('TopicBriefingService subscribes, deduplicates seen URLs across runs, and integrates with daily briefings', async () => {
  validateAssistantTool('subscribe_briefing_topic', { topic: 'AI & Sikkerhed', cadence: 'daily', maxSources: 3 });
  validateAssistantTool('list_briefing_topics', {});
  validateAssistantTool('remove_briefing_topic', { id: 't-1' });

  const { state, save, transact } = await createState();
  let run = 0;
  const service = new TopicBriefingService({
    state,
    save,
    transact,
    searchWeb: async () => {
      run++;
      return {
        sources: run === 1
          ? [{ title: 'Nyhed 1', url: 'https://example.dk/1' }]
          : [{ title: 'Nyhed 1', url: 'https://example.dk/1' }, { title: 'Nyhed 2', url: 'https://example.dk/2' }],
      };
    },
  });

  const sub = await service.subscribe({ topic: 'AI & Sikkerhed', query: 'AI security CVE', cadence: 'daily' });
  assert.equal(service.list().length, 1);

  const first = await service.runDue({ kind: 'daily' });
  assert.equal(first.length, 1);
  assert.equal(first[0].freshCount, 1);
  assert.match(first[0].summary, /Nyhed 1/);

  // Second run deduplicates Nyhed 1 and picks fresh Nyhed 2
  const second = await service.runDue({ kind: 'daily' });
  assert.equal(second[0].freshCount, 1);
  assert.match(second[0].summary, /Nyhed 2/);

  await service.remove(sub.id);
  assert.equal(service.list().length, 0);
});

test('SubscriptionTrackerService calculates monthly/yearly burn rate and flags 14-day renewals in daily briefings', async () => {
  validateAssistantTool('add_subscription', { name: 'Spotify', amountDkk: 109, billingCycle: 'monthly', nextRenewalDate: '2026-12-10' });
  validateAssistantTool('list_subscriptions', {});
  validateAssistantTool('remove_subscription', { id: 's-1' });

  const { state, save, transact } = await createState();
  const now = () => new Date('2026-12-02T10:00:00Z');
  const tracker = new SubscriptionTrackerService({ state, save, transact, now });

  const s1 = await tracker.add({ name: 'Spotify', amountDkk: 109, billingCycle: 'monthly', nextRenewalDate: '2026-12-10' });
  await tracker.add({ name: 'Bilforsikring', amountDkk: 6000, billingCycle: 'yearly', nextRenewalDate: '2027-06-01' });

  const summary = tracker.summary();
  assert.equal(summary.count, 2);
  assert.equal(summary.totalMonthlyDkk, 609); // 109 + 6000/12
  assert.equal(summary.upcomingRenewals.length, 1);
  assert.equal(summary.upcomingRenewals[0].name, 'Spotify');
  assert.equal(summary.upcomingRenewals[0].daysUntilRenewal, 8);

  const extras = await createDailyBriefingExtras({ subscriptionTracker: tracker })('daily');
  assert.equal(extras.length, 1);
  assert.match(extras[0].title, /609 kr\/md/);
  assert.match(extras[0].detail, /Spotify: 109 kr\. om 8d/);

  await tracker.remove(s1.id);
  assert.equal(tracker.list().length, 1);
});

test('GroceryMcpService.compareMealPlan connects a shopping_ready meal plan directly to 3-store HandleMCP comparison', async () => {
  validateAssistantTool('compare_meal_plan_groceries', { stores: ['nemlig', 'bilkatogo', 'rema1000'] });

  const { state, save, transact } = await createState({
    mealPlans: [
      {
        id: 'plan-49',
        title: 'Uge 49',
        status: 'shopping_ready',
        shoppingList: [
          { name: 'Hakket oksekød', packs: 2 },
          { name: 'Sødmælk', quantity: 1 },
        ],
      },
    ],
  });

  let seenItems = null;
  const grocery = new GroceryMcpService({
    state,
    save,
    transact,
    callTool: async (name, args) => {
      assert.equal(name, 'compare_basket');
      seenItems = args.items;
      return {
        cheapest: 'bilkatogo',
        stores: {
          nemlig: { products_total: 510, fees: { levering: 49 }, total: 559, lines: [] },
          bilkatogo: { products_total: 490, fees: { levering: 49 }, total: 539, lines: [] },
          rema1000: { products_total: 520, fees: { levering: 29 }, total: 549, lines: [] },
        },
      };
    },
  });

  const result = await grocery.compareMealPlan();
  assert.equal(result.planId, 'plan-49');
  assert.equal(result.cheapestStore, 'bilkatogo');
  assert.equal(result.stores[0].totalDkk, 539);
  assert.deepEqual(seenItems, [
    '2 x Hakket oksekød',
    'Sødmælk',
  ]);
});
