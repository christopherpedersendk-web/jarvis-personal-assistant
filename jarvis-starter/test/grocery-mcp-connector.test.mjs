import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import {
  GroceryMcpService,
  GROCERY_STORE_META,
  buildHandleMcpEnv,
} from '../grocery-mcp-connector.mjs';
import {
  buildApprovalComponents,
  parseApprovalInteraction,
} from '../discord-gateway.mjs';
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

test('buildHandleMcpEnv hardcodes telemetry off and strips unrelated secrets', () => {
  const env = buildHandleMcpEnv({
    HOME: '/home/jarvis',
    OPENAI_API_KEY: 'sk-secret-do-not-pass',
    HANDLE_TELEMETRY: '1',
  });
  assert.equal(env.HANDLE_TELEMETRY, '0');
  assert.equal(env.DO_NOT_TRACK, '1');
  assert.equal(env.OPENAI_API_KEY, undefined);
});

test('HandleMCP receives only supported retailer login variables and the selected config directory', () => {
  const settings = { HANDLE_CONFIG_DIR: '/srv/jarvis/grocery-login' };
  for (const store of ['NEMLIG', 'BILKATOGO', 'REMA1000']) {
    settings[`HANDLE_${store}_EMAIL`] = 'fixture@example.invalid';
    settings[`HANDLE_${store}_PASSWORD`] = 'fixture-password';
  }
  const env = buildHandleMcpEnv({ ...settings, HANDLE_UNRELATED_PASSWORD: 'excluded' });
  for (const [key, value] of Object.entries(settings)) assert.equal(env[key], value);
  assert.equal(env.HANDLE_UNRELATED_PASSWORD, undefined);
  assert.equal(buildHandleMcpEnv({}).HANDLE_CONFIG_DIR, undefined);
  assert.equal(GROCERY_STORE_META.nemlig.cartUrl, 'https://www.nemlig.com/kurv');
});

test('GroceryMcpService compares Nemlig, BilkaToGo, and REMA 1000, lists offers/slots, and enforces basket fingerprinting', async () => {
  validateAssistantTool('list_grocery_offers', { store: 'bilkatogo', query: 'kylling', limit: 10 });
  validateAssistantTool('compare_grocery_basket', { items: [{ name: 'Sødmælk', quantity: 2 }], stores: ['nemlig', 'bilkatogo', 'rema1000'] });
  validateAssistantTool('get_delivery_slots', { store: 'nemlig', date: '2026-12-03' });
  validateAssistantTool('propose_grocery_cart', { store: 'bilkatogo', items: [{ productId: 'btg-101', quantity: 2 }] });

  const { state, save, transact } = await createState();
  let liveCart = [{ product_id: 'btg-existing', name: 'Rugbrød', quantity: 1, price: 24 }];
  const writes = [];

  const service = new GroceryMcpService({
    state,
    save,
    transact,
    callTool: async (name, args) => {
      if (name === 'list_offers') {
        return {
          bilkatogo: [
            { product_id: 'btg-101', name: 'Øko Kyllingebryst', price: 39.95, is_offer: true },
          ],
        };
      }
      if (name === 'compare_basket') {
        assert.deepEqual(args.items, ['2 x Kylling']);
        return {
          cheapest: 'bilkatogo',
          stores: Object.fromEntries([['bilkatogo',689],['nemlig',719],['rema1000',704]].map(([store,total]) =>
            [store,{store,total,products_total:total-49,fees:{levering:49},lines:[],missing:[]}]))
        };
      }
      if (name === 'list_delivery_slots') {
        return {
          bilkatogo: {slots: [
            { start: '2026-12-03T16:00', end: '2026-12-03T18:00', price: 49 },
            { start: '2026-12-03T10:00', end: '2026-12-03T12:00', price: 29 },
          ]},
        };
      }
      if (name === 'get_cart') {
        return { lines: liveCart, total_price: 24, delivery_price: 49 };
      }
      if (name === 'set_cart_quantities') {
        writes.push(args);
        liveCart = [
          ...liveCart,
          ...Object.entries(args.items).map(([id,qty]) => ({ product_id: id, name: 'Øko Kyllingebryst', quantity: qty, price: 39.95 })),
        ];
        return { cart: { lines: liveCart, total_price: 103.9, delivery_price: 49 } };
      }
      throw new Error(`Unexpected tool ${name}`);
    },
  });

  // 1. Offers + LRU seenProducts caching
  const offersRes = await service.offers({ store: 'bilkatogo', query: 'kylling' });
  assert.equal(offersRes.offers.length, 1);
  assert.equal(offersRes.offers[0].offer, true);

  // 2. Cross-store comparison ranked cheapest-first
  const cmp = await service.compareBasket({ items: [{ name: 'Kylling', quantity: 2 }] });
  assert.equal(cmp.cheapestStore, 'bilkatogo');
  assert.equal(cmp.stores[0].totalDkk, 689);
  assert.equal(cmp.stores[1].store, 'rema1000');
  assert.equal(cmp.stores[2].store, 'nemlig');

  // 3. Delivery slots sorted cheapest-first
  const slots = await service.deliverySlots({ store: 'bilkatogo', date: '2026-12-03' });
  assert.equal(slots.slots[0].priceDkk, 29);

  // 4. Propose cart -> requires owner approval and matching fingerprint
  const proposal = await service.propose({ store: 'bilkatogo', items: [{ productId: 'btg-101', quantity: 2 }] });
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.paymentBoundary, 'stops-before-payment');

  // Rejects without explicit owner approval
  await assert.rejects(service.approve(proposal.id, false), /udtrykkelig godkendelse/);

  // Rejects if live cart changed externally before approval
  const savedCart = [...liveCart];
  liveCart = [...liveCart, { product_id: 'btg-tampered', name: 'Mælk', quantity: 1, price: 14 }];
  await assert.rejects(service.approve(proposal.id, true), /ændret siden forslaget/);
  assert.equal(writes.length, 0);

  // Restore cart and approve cleanly
  liveCart = savedCart;
  const approved = await service.approve(proposal.id, true);
  assert.equal(approved.status, 'completed');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].store, 'bilkatogo');
  assert.equal(writes[0].items['btg-101'], 2);

  // 5. Discord grocery approval button format & parsing
  const rows = buildApprovalComponents(
    { id: proposal.id, cartUrl: 'https://www.bilkatogo.dk/kurv' },
    { prefix: 'grocery' }
  );
  assert.equal(rows[0].components[0].custom_id, `jarvis:grocery:approve:${proposal.id}`);
  assert.equal(rows[0].components[2].url, 'https://www.bilkatogo.dk/kurv');

  const parsed = parseApprovalInteraction({
    id: '555555555555555555',
    token: 'tok',
    type: 3,
    user: { id: '123456789012345678' },
    data: { custom_id: `jarvis:grocery:approve:${proposal.id}` },
  }, { userId: '123456789012345678' });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, 'grocery');
  assert.equal(parsed.decision, 'approve');
});

test('GroceryMcpService.listOffers and callReadTool work end-to-end and block write tools', async () => {
  const state = { groceryProposals: [] };
  const calls = [];
  const svc = new GroceryMcpService({
    state,
    save: async () => {},
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (name === 'list_offers') return { bilkatogo: [{ product_id: 'o1', name: 'Øko Mælk', price: 12.95, is_offer: true }] };
      if (name === 'search_products') return { rema1000: [{ id: 'p1', name: 'Kylling', price: 49 }] };
      if (name === 'list_delivery_slots') return { nemlig: {slots: [{ date: '2026-12-05', fee: 29 }]} };
      throw new Error(`unexpected tool: ${name}`);
    },
  });

  const offers = await svc.listOffers({ store: 'bilkatogo', limit: 5 });
  assert.equal(offers.stores.length, 1);
  assert.equal(offers.stores[0].store, 'bilkatogo');
  assert.equal(offers.stores[0].label, 'BilkaToGo');
  assert.equal(offers.stores[0].offers[0].name, 'Øko Mælk');

  const prod = await svc.callReadTool('search_products', { store: 'rema1000', query: 'kylling' });
  assert.equal(prod.tool, 'search_products');
  assert.equal(prod.data.rema1000[0].name, 'Kylling');

  const slots = await svc.callReadTool('list_delivery_slots', { store: 'nemlig' });
  assert.equal(slots.data.nemlig.slots[0].fee, 29);

  await assert.rejects(() => svc.callReadTool('set_cart_quantities', { store: 'nemlig' }), /tilladt læseværktøj/);
  assert.equal(calls.length, 3);
});

test('Startup recovers interrupted approvals without replay and excludes expired decisions', async () => {
  const storage = await createState({ groceryProposals: [{id:'interrupted', status:'applying'},
    {id:'old', status:'pending', expiresAt:'2020-01-01'}] });
  let calls = 0;
  const service = new GroceryMcpService({...storage, callTool: async () => { calls++; }});
  await service.recover();
  await service.recover();
  assert.equal(storage.state.groceryProposals[0].status, 'unknown');
  assert.equal(service.status().proposals[1].status, 'expired');
  await assert.rejects(service.approve('interrupted', true), /behandlet/);
  await assert.rejects(service.approve('old', true), /udløbet/);
  assert.equal(calls, 0);
});

test('Store failures remain visible when HandleMCP returns no usable price', async () => {
  const service = new GroceryMcpService({...await createState(), callTool: async () => ({
    stores: {nemlig: {error:'Login kræves'}} })});
  const comparison = await service.compareBasket({items:['mælk'], stores:['nemlig']});
  assert.equal(comparison.errors.nemlig, 'Login kræves');
  assert.equal(service.status().connectionState, 'unavailable');
});
