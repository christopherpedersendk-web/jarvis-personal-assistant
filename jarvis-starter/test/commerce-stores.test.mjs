import test from 'node:test';
import assert from 'node:assert/strict';
import { Commerce, STORES, validateOrder, storeUrl } from '../commerce.mjs';
import { validateStoreDefinition } from '../commerce-stores.mjs';
import { emptyMasterData, replaceMasterData } from '../master-data.mjs';
import { DurableState } from '../durable-state.mjs';
import { ProviderControl } from '../provider-control.mjs';

const profile = {
  id: 'home',
  label: 'Hjem',
  name: 'Test Person',
  email: 'fixture@example.org',
  phone: '+4512345678',
  delivery: { street: 'Testvej 1', postalCode: '2900', city: 'Hellerup', country: 'DK' },
  billing: null,
};

async function createFixture(options = {}) {
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  const state = store.state;
  const save = () => store.save();
  const transact = (...args) => store.transact(...args);
  const control = new ProviderControl({ state, save, transact });
  const data = replaceMasterData(emptyMasterData(), {
    expectedRevision: 0,
    profiles: [profile],
    defaultProfileId: 'home',
  });
  const now = Date.parse('2026-12-02T12:00:00Z');
  const work = new Commerce({
    state,
    save,
    transact,
    control,
    masterData: () => data,
    enabled: true,
    now: () => now,
    ...options,
  });
  return { work, state, control, now };
}

test('default store registry supports multiple webshops with manual handoff and strict URL origin checks', async () => {
  for (const id of ['proshop', 'amazon', 'elgiganten', 'power', 'komplett', 'matas', 'ikea']) {
    assert.ok(STORES[id], `expected built-in store ${id}`);
  }
  const f = await createFixture();
  const order = await f.work.propose({
    store: 'elgiganten',
    profileId: 'home',
    profileRevision: 1,
    currency: 'DKK',
    shippingMinor: 3900,
    paymentMethod: 'manual',
    observedAt: new Date(f.now).toISOString(),
    items: [{
      url: 'https://www.elgiganten.dk/product/test-headphones/12345',
      title: 'Test Headphones',
      variant: 'Sort',
      seller: 'Elgiganten',
      quantity: 1,
      unitPriceMinor: 49900,
    }],
  });
  assert.equal(order.store, 'elgiganten');
  assert.equal(order.totalMinor, 53800);
  assert.throws(() => storeUrl('https://www.power.dk/item/1', 'elgiganten'));
  assert.throws(() => validateOrder({
    store: 'elgiganten',
    profileId: 'home',
    profileRevision: 1,
    currency: 'EUR',
    shippingMinor: 0,
    paymentMethod: 'manual',
    observedAt: new Date(f.now).toISOString(),
    items: [{
      url: 'https://www.elgiganten.dk/product/1',
      title: 'Item',
      variant: 'Sort',
      seller: 'Elgiganten',
      quantity: 1,
      unitPriceMinor: 1000,
    }],
  }));
});

test('custom stores and pluggable adapters enforce public HTTPS origins, manual-only payment, and durable consume', async () => {
  assert.throws(() => validateStoreDefinition('local', { origin: 'https://localhost' }));
  assert.throws(() => validateStoreDefinition('ip', { origin: 'https://127.0.0.1' }));
  assert.throws(() => validateStoreDefinition('http', { origin: 'http://shop.example.dk' }));
  assert.throws(() => validateStoreDefinition('autopay', { origin: 'https://shop.example.dk', methods: ['mobilepay'] }));

  let cartCalls = 0;
  const f = await createFixture({
    stores: {
      coolshop: {
        label: 'Coolshop',
        origin: 'https://www.coolshop.dk',
        currencies: ['DKK'],
        methods: ['manual'],
        terms: 'https://www.coolshop.dk/handelsbetingelser/',
      },
    },
  });
  f.work.registerAdapter('coolshop', {
    async research(input) {
      return { candidates: [{ url: `https://www.coolshop.dk/s/${encodeURIComponent(input.query)}` }] };
    },
    async prepareCart({ row, consume, check }) {
      await consume();
      check();
      cartCalls++;
      return {
        cart: {
          lines: [{ item_id: 'cs-999', quantity: row.items[0].quantity, unitPriceMinor: row.items[0].unitPriceMinor }],
          checkoutStage: 'customer_details',
          handoffReady: false,
          shippingMinor: null,
          paymentMethods: [],
        },
        notice: 'Testkurv verificeret hos Coolshop.',
      };
    },
  });

  const listed = f.work.listStores().find(store => store.id === 'coolshop');
  assert.equal(listed.researchSupported, true);
  assert.equal(listed.cartPreparationSupported, true);

  const search = await f.work.researchStore('coolshop', { query: 'usb-c' });
  assert.equal(search.candidates.length, 1);

  const draft = await f.work.propose({
    store: 'coolshop',
    profileId: 'home',
    profileRevision: 1,
    billingChoice: 'same-as-delivery',
    currency: 'DKK',
    shippingMinor: null,
    paymentMethod: 'manual',
    observedAt: new Date(f.now).toISOString(),
    items: [{
      url: 'https://www.coolshop.dk/produkt/usb-c-hub/999/',
      title: 'USB-C Hub',
      variant: 'Grå',
      seller: 'Coolshop',
      quantity: 1,
      unitPriceMinor: 19900,
    }],
  });

  const prepared = await f.work.prepareStoreCart(draft.id, {
    expectedRevision: draft.revision,
    reviewHash: draft.reviewHash,
  });
  assert.equal(prepared.order.status, 'cart_verified');
  assert.equal(cartCalls, 1);
  await assert.rejects(f.work.prepareStoreCart(draft.id, {
    expectedRevision: draft.revision,
    reviewHash: draft.reviewHash,
  }));
});

test('custom webshops can be added and removed transactionally while built-in stores remain protected', async () => {
  const f = await createFixture();
  const added = await f.work.addStore('av-cables', {
    label: 'Av-Cables',
    origin: 'https://www.av-cables.dk',
    currencies: ['DKK'],
    methods: ['manual'],
  });
  assert.equal(added.id, 'av-cables');
  assert.ok(f.state.customStores['av-cables']);
  assert.ok(f.work.listStores().some(store => store.id === 'av-cables' && store.builtin === false));

  await assert.rejects(f.work.addStore('proshop', { origin: 'https://www.proshop.dk' }), /Standardbutikken/);
  await assert.rejects(f.work.removeStore('proshop'), /Standardbutikken/);

  const removed = await f.work.removeStore('av-cables');
  assert.equal(removed.removed, 'av-cables');
  assert.equal(f.state.customStores['av-cables'], undefined);
  assert.equal(f.work.listStores().some(store => store.id === 'av-cables'), false);
});

