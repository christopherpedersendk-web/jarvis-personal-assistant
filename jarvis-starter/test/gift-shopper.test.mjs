import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { OrganizerCore } from '../organizer-core.mjs';
import { SecretaryCore } from '../secretary-core.mjs';
import { OpenClawSkillPolicy } from '../openclaw-skill-manifest.mjs';
import { PriceWatchService } from '../proactive-monitors.mjs';
import { GiftShopperService } from '../gift-shopper.mjs';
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

test('OpenClawSkillPolicy enforces owner disable toggles and hourly rate limits', async () => {
  const { state, save, transact } = await createState({ settings: {} });
  let nowMs = 1_700_000_000_000;
  const policy = new OpenClawSkillPolicy({ state, save, transact, now: () => nowMs });

  assert.ok(policy.list().length >= 7);
  const allowed = policy.authorize({
    skillId: 'openclaw-price-compare',
    tool: 'contained_product_read',
    args: { url: 'https://www.proshop.dk/p/123', store: 'proshop' },
  });
  assert.equal(allowed.skillId, 'openclaw-price-compare');

  // Disabling the skill blocks further calls
  const disabled = await policy.setEnabled('openclaw-price-compare', false);
  assert.equal(disabled.enabled, false);
  assert.throws(
    () => policy.authorize({
      skillId: 'openclaw-price-compare',
      tool: 'contained_product_read',
      args: { url: 'https://www.proshop.dk/p/123', store: 'proshop' },
    }),
    error => error.code === 'OPENCLAW_SKILL_DISABLED'
  );

  // Re-enabling works and respects hourly rate limit (openclaw-security-briefing = 15/hr)
  await policy.setEnabled('openclaw-security-briefing', true);
  for (let i = 0; i < 15; i++) {
    policy.authorize({ skillId: 'openclaw-security-briefing', tool: 'web_search', args: { query: `cve check ${i}` } });
  }
  assert.throws(
    () => policy.authorize({ skillId: 'openclaw-security-briefing', tool: 'web_search', args: { query: 'one too many' } }),
    error => error.code === 'OPENCLAW_RATE_LIMIT'
  );

  // After 1 hour passes, sliding window resets
  nowMs += 3_600_001;
  assert.equal(
    policy.authorize({ skillId: 'openclaw-security-briefing', tool: 'web_search', args: { query: 'next hour' } }).skillId,
    'openclaw-security-briefing'
  );
});

test('GiftShopperService connects upcoming occasions, gift lists, price watches, and pre-payment approvals', async () => {
  const state = { collections: [], approvals: [], inbox: [], priceWatches: [] };
  const save = async () => {};
  const transact = async (_keys, fn) => fn();
  const now = () => new Date('2026-12-02T10:00:00.000Z');
  const organizer = new OrganizerCore({ state, save, now });
  const secretary = new SecretaryCore({ state, save });
  const priceWatchService = new PriceWatchService({ state, save, transact, now });
  const giftShopper = new GiftShopperService({ organizer, priceWatchService, secretary });

  validateAssistantTool('get_gift_plan', { days: 45 });
  validateAssistantTool('prepare_gift_purchase', {
    recipient: 'Anna',
    occasion: 'Fødselsdag',
    title: 'LEGO Botanicals',
    url: 'https://www.proshop.dk/p/lego-botanicals',
    budgetDkk: 450,
    watchPrice: true,
  });

  const dates = await organizer.create({ title: 'Fødselsdage', type: 'dates' });
  await organizer.addItem(dates.id, { text: 'Annas fødselsdag', date: '2026-12-15', annual: true });

  await assert.rejects(
    giftShopper.preparePurchase({ recipient: 'Anna', title: 'Bad', url: 'http://localhost/item' }),
    /HTTPS/
  );

  const prepared = await giftShopper.preparePurchase({
    recipient: 'Anna',
    occasion: 'Fødselsdag',
    title: 'LEGO Botanicals',
    url: 'https://www.proshop.dk/p/lego-botanicals',
    budgetDkk: 450,
    store: 'proshop',
    watchPrice: true,
  });

  assert.equal(prepared.paymentBoundary, 'stops-before-payment');
  assert.equal(prepared.watch.targetPriceDkk, 450);
  assert.equal(prepared.approval.kind, 'purchase');
  assert.equal(prepared.approval.status, 'pending');

  const plan = giftShopper.plan({ days: 30 });
  assert.equal(plan.upcomingOccasions.length, 1);
  assert.equal(plan.giftIdeas.length, 1);
  assert.equal(plan.activeWatches.length, 1);
  assert.equal(plan.paymentBoundary, 'stops-before-payment');
});
