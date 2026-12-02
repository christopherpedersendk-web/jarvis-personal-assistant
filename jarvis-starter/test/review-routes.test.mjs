import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommerceRoutes } from '../routes/commerce.mjs';
import { createSelfDevelopmentRoutes } from '../routes/self-development.mjs';

const id = '12345678-1234-1234-1234-123456789012';

async function invoke(path, body, selfDevelopment = {}, commerce = {}, method = 'POST') {
  let captured = null;
  const json = (_res, status, payload) => {
    captured = { status, payload };
  };
  const bodyJson = async () => body;
  const handleSelfDev = createSelfDevelopmentRoutes({
    json,
    bodyJson,
    selfDevelopment,
    codexBridge: null,
    codeAgent: { list: () => [] },
    EDITABLE_FILES: [],
    projectAgent: { list: () => [], archived: () => [] },
    developmentService: {},
    updates: { snapshot: () => ({}) },
  });
  const handleCommerce = createCommerceRoutes({
    json,
    bodyJson,
    commerce,
    commerceBrowser: null,
    STORES: {},
    getMasterData: () => ({}),
    saveMasterData: async () => ({}),
    openJarvis: { status: () => ({}) },
    browserWorkspace: { snapshot: () => ({}) },
  });
  const req = { method };
  if (await handleSelfDev(req, null, path)) return captured;
  if (await handleCommerce(req, null, path)) return captured;
  return { status: 404, payload: { error: 'Not found' } };
}

test('actual route module binds commerce revision/cancel bodies and reports conflicts', async () => {
  const calls = [];
  const commerce = {
    revise: async (...args) => { calls.push(args); return { revision: 2 }; },
    cancel: async () => { throw new Error('changed'); },
  };
  const body = { expectedRevision: 1, order: { items: [] } };
  const result = await invoke(`/api/commerce/${id}/revise`, body, {}, commerce);
  assert.equal(result.status, 200);
  assert.deepEqual(calls, [[id, body]]);
  assert.equal(result.payload.order.revision, 2);

  const conflict = await invoke(`/api/commerce/${id}/cancel`, { expectedRevision: 1 }, {}, commerce);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.payload.error, 'changed');
});

test('actual route module separates local development drafts from candidate execution and keeps M18.4 auto-approve disabled', async () => {
  const calls = [];
  const work = {
    saveDraft: async (...args) => { calls.push(['draft', ...args]); return { id }; },
    prepare: async (...args) => { calls.push(['start', ...args]); return { id }; },
    cancelDraft: async (...args) => { calls.push(['cancel', ...args]); return { id }; },
  };
  const task = { file: 'allowed', request: 'test' };
  const saved = await invoke('/api/self-development/drafts', task, work);
  assert.equal(saved.status, 201);
  assert.deepEqual(calls.pop(), ['draft', task]);

  await invoke(`/api/self-development/${id}/draft`, { task, expectedRevision: 2 }, work);
  assert.deepEqual(calls.pop(), ['draft', task, { id, expectedRevision: 2 }]);

  await invoke(`/api/self-development/${id}/cancel`, { expectedRevision: 3 }, work);
  assert.deepEqual(calls.pop(), ['cancel', id, { expectedRevision: 3 }]);

  await invoke('/api/self-development', { draftId: id, expectedRevision: 4 }, work);
  assert.deepEqual(calls.pop(), ['start', { draftId: id, expectedRevision: 4 }]);

  work.saveDraft = async () => { throw new Error('revision'); };
  assert.equal((await invoke(`/api/self-development/${id}/draft`, { task, expectedRevision: 1 }, work)).status, 409);

  const autoApprove = await invoke(`/api/self-development/${id}/approve`, {}, work);
  assert.equal(autoApprove.status, 403);
  assert.match(autoApprove.payload.error, /permanent deaktiveret/);
});

test('commerce store routes bind reviewed orders and generalized store research without retrying', async () => {
  const calls = [];
  const work = {
    prepareProshop: async (...args) => { calls.push(['proshop', ...args]); return { order: { status: 'cart_verified' } }; },
    prepareStoreCart: async (...args) => { calls.push(['store', ...args]); return { order: { status: 'cart_verified' } }; },
    researchProshop: async input => ({ products: input.urls }),
    researchStore: async (store, input) => ({ store, query: input.query }),
  };
  const body = { expectedRevision: 2, reviewHash: 'exact' };
  const cart = await invoke(`/api/commerce/${id}/proshop-cart`, body, {}, work);
  assert.equal(cart.status, 200);
  assert.deepEqual(calls, [['proshop', id, body]]);

  const genericCart = await invoke(`/api/commerce/${id}/cart`, body, {}, work);
  assert.equal(genericCart.status, 200);
  assert.deepEqual(calls.at(-1), ['store', id, body]);

  const read = await invoke('/api/commerce/proshop/research', { urls: ['public-url'] }, {}, work);
  assert.deepEqual(read.payload.products, ['public-url']);

  const storeRead = await invoke('/api/commerce/stores/elgiganten/research', { query: 'headphones' }, {}, work);
  assert.deepEqual(storeRead.payload, { store: 'elgiganten', query: 'headphones' });

  work.prepareProshop = async () => { throw new Error('unknown outcome'); };
  assert.equal((await invoke(`/api/commerce/${id}/proshop-cart`, body, {}, work)).status, 409);
  assert.equal(calls.length, 2);
});
