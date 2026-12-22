import test from 'node:test';
import assert from 'node:assert/strict';
import { MealPlanner } from '../meal-planner.mjs';
import { previewMealReview } from '../meal-review.mjs';
import { ProviderControl } from '../provider-control.mjs';
import { SecretaryCore } from '../secretary-core.mjs';
import { createAssistantRoutes } from '../routes/assistant.mjs';
import { createJobTransitions } from '../job-state-transition.mjs';

async function fixture({ state = {}, stock = false } = {}) {
  let clock = Date.parse('2026-12-22T10:00:00Z'), saves = 0;
  const now = () => new Date(clock), save = async () => { saves++; };
  const transact = createJobTransitions(state);
  const control = new ProviderControl({ state, now, save, transact });
  const meals = new MealPlanner({ state, now, save });
  if (stock) {
    const sample = new MealPlanner({ state: {}, now });
    const first = sample.shoppingRequirements(await sample.createPlan({ days: 1 }))[0];
    await meals.setInventory({ expectedRevision: 1, items: [{ name: first.name, unit: first.unit, quantity: first.requiredQuantity }] });
  }
  const planId = (state.mealPlans[0] || await meals.createPlan({ days: 1 })).id;
  const secretary = new SecretaryCore({ state, now, save, mealPreview: id => previewMealReview(meals, control, id) });
  for (const name of ['requestMealReview', 'decideAction']) {
    const method = secretary[name].bind(secretary);
    secretary[name] = (...args) => transact(['approvals'], () => method(...args));
  }
  const handler = createAssistantRoutes({ secretary, bodyJson: req => req.body,
    json: (res, code, payload) => Object.assign(res, { code, ...payload }) });
  async function post(path, body) {
    const res = {};
    assert.equal(await handler({ method: 'POST', body }, res, path), true);
    return res;
  }
  const preview = async () => (await post('/api/meals/review/preview', { planId })).preview;
  const request = data => post('/api/meals/review/request', data);
  const approve = id => post('/api/approvals/' + id + '/decision', { decision: 'approve' });
  return { state, meals, secretary, control, preview, request, approve, planId, saves: () => saves, advance: ms => { clock += ms; } };
}

test('C5 preview accounts for actual stock without writing or reserving any goods', async () => {
  const f = await fixture({ stock: true });
  const before = structuredClone(f.state), count = f.saves();
  const p = await f.preview();
  assert.equal(p.dishes.length, 1);
  assert.equal(p.inventory.source, 'inventory');
  assert.equal(p.inventory.revision, 2);
  assert.ok(p.inventory.requirements[0].pantryUsed > 0);
  assert.equal(p.inventory.requirements[0].quantity, 0);
  assert.ok(p.missing.length > 0);
  assert.equal(p.missing.length, p.inventory.requirements.length - 1);
  assert.deepEqual(p.shoppingList, p.missing);
  assert.deepEqual(f.state, before);
  assert.equal(f.saves(), count);
});

test('C5 repeated requests and concurrent decisions only record one non-executing approval', async () => {
  const f = await fixture();
  const before = structuredClone(f.state);
  const p = await f.preview();
  assert.equal(p.inventory.source, 'profile');
  assert.equal((await f.request({ ...p, basis: 'changed' })).code, 409);
  const requests = await Promise.all([f.request({ ...p, shoppingList: [] }), f.request(p)]);
  const id = requests[0].action.id;
  assert.equal(requests[1].action.id, id);
  assert.deepEqual(requests[0].action.mealReview.shoppingList, p.shoppingList);
  const outcomes = await Promise.all([f.approve(id), f.approve(id)]);
  assert.equal(outcomes.filter(x => x.code === 200).length, 1);
  assert.equal(f.state.approvals[0].status, 'approved_not_executed');
  assert.equal((await f.request(p)).action.id, id);
  assert.equal(f.state.approvals.length, 1);
  assert.deepEqual({ ...f.state, approvals: [] }, before);
});

test('C5 changed inventory blocks submission and an already pending decision across restart', async () => {
  const f = await fixture({ stock: true });
  const p = await f.preview();
  const { action } = await f.request(p);
  const g = await fixture({ state: JSON.parse(JSON.stringify(f.state)) });
  await g.meals.setInventory({ expectedRevision: p.inventory.revision, items: [] });
  assert.equal((await g.request(p)).code, 409);
  assert.equal((await g.approve(action.id)).code, 409);
  await assert.rejects(g.secretary.decideAction(action.id, 'approve', 'discord'), { status: 409 });
  assert.equal(g.state.approvals[0].status, 'pending');
  await g.secretary.decideAction(action.id, 'reject');
  assert.equal(g.state.approvals[0].status, 'rejected');
});

test('C5 stop, resume and expiration invalidate pending decisions', async () => {
  const f = await fixture();
  const first = await f.preview();
  const { action } = await f.request(first);
  await f.control.stop(true);
  assert.equal((await f.approve(action.id)).code, 409);
  await f.control.stop(false);
  assert.equal((await f.approve(action.id)).code, 409);
  const next = await f.request(await f.preview());
  assert.notEqual(next.action.id, action.id);
  f.advance(86400000);
  assert.equal((await f.approve(next.action.id)).code, 409);
  assert.ok(f.state.approvals.every(item => item.status === 'pending'));
});

test('C5 changed inventory revision alone invalidates review even with unchanged quantities', async () => {
  const f = await fixture({ stock: true });
  const p = await f.preview();
  const { action } = await f.request(p);
  f.state.mealInventory.revision++;
  assert.notEqual((await f.preview()).basis, p.basis);
  assert.equal((await f.approve(action.id)).code, 409);
});

test('C5 a valid pending review survives restart, and ordinary approvals cannot inject review data', async () => {
  const f = await fixture({ stock: true });
  const p = await f.preview();
  const { action } = await f.request(p);
  const g = await fixture({ state: JSON.parse(JSON.stringify(f.state)) });
  assert.equal((await g.approve(action.id)).action.status, 'approved_not_executed');
  const ordinary = await g.secretary.proposeAction({ kind: 'other', title: 'Test', description: 'Test', mealReview: p });
  assert.equal(Object.hasOwn(ordinary, 'mealReview'), false);
  assert.equal((await g.secretary.decideAction(ordinary.id, 'approve')).status, 'approved_not_executed');
});
