import test from 'node:test';
import assert from 'node:assert/strict';
import { changeRecommendation } from '../recommendation-controls.mjs';
import { buildTodayOverview, planningInsights } from '../planning-advisor.mjs';
import { createJobTransitions } from '../job-state-transition.mjs';

function fixture(state = {}) {
  let clock = Date.parse('2026-03-29T00:30:00Z');
  const inventory = { configured: true, revision: 1, items: [
    { name: 'Løg', unit: 'g', availableQuantity: 100, expiresAt: '2026-03-30' },
  ] };
  const ctx = { state, transact: createJobTransitions(state), save: async () => {},
    now: () => new Date(clock), project: now => buildTodayOverview({ state, inventory, now }) };
  const view = () => ctx.project(ctx.now());
  const apply = (action, item) => changeRecommendation(ctx, { ...item, action });
  return { ctx, state, view, apply, inventory, tick: ms => { clock += ms; } };
}

test('C8 snooze survives restart, expires in elapsed time across DST, stores no ingredients', async () => {
  const f = fixture();
  const control = f.view().priorities[0].recommendation;
  assert.equal(control.expiresAt, '2026-03-29T22:00:00.000Z');
  await f.apply('snooze', control);
  assert.doesNotMatch(JSON.stringify(f.state), /Løg/);
  const g = fixture(JSON.parse(JSON.stringify(f.state)));
  g.tick(3599999);
  assert.equal(g.view().priorities.length, 0);
  g.tick(1);
  assert.equal(g.view().priorities.length, 1);
});

test('C8 double clicks and stale undo cannot overwrite a newer decision', async () => {
  const f = fixture();
  const control = f.view().priorities[0].recommendation;
  const results = await Promise.allSettled([f.apply('dismiss', control), f.apply('snooze', control)]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  const old = f.view().hiddenRecommendations[0];
  await f.apply('undo', old);
  await f.apply('dismiss', control);
  await assert.rejects(f.apply('undo', old), { status: 409 });
  assert.equal(f.view().priorities.length, 0);
  f.inventory.revision++;
  assert.equal(f.view().priorities.length, 0);
  f.inventory.items[0].availableQuantity = 200;
  assert.equal(f.view().priorities.length, 1);
  await assert.rejects(f.apply('dismiss', control), { status: 409 });
});

test('C8 disallows unrelated alerts and rolls back a failed save', async () => {
  const f = fixture();
  const control = f.view().priorities[0].recommendation;
  await assert.rejects(f.apply('dismiss', { ...control, id: 'incident' }), { status: 409 });
  f.ctx.save = async () => { throw Error('disk full'); };
  await assert.rejects(f.apply('dismiss', control), /disk full/);
  assert.equal(f.view().priorities.length, 1);
});

test('C8 hiding an overlap preserves its task and ignores cache timestamp changes', async () => {
  const task = { id: 'a', title: 'Ring', status: 'pending', plannedStart: '2026-03-29T00:20:00Z', durationMinutes: 45 };
  const f = fixture({ personalTasks: [task] });
  const calendarSnapshot = { ready: true, calendarId: 'owner', fetchedAt: '2026-03-29T00:28:00Z',
    expiresAt: '2026-03-29T01:00:00Z', coverage: { start: '2026-03-28T23:00:00Z', end: '2026-03-29T22:00:00Z', complete: true },
    events: [{ id: 'e', start: '2026-03-29T00:25:00Z', end: '2026-03-29T01:00:00Z' }] };
  f.ctx.project = now => buildTodayOverview({ state: f.state, now, calendarSnapshot });
  const control = f.view().priorities[0].recommendation;
  await f.apply('dismiss', control);
  f.tick(60000);
  calendarSnapshot.fetchedAt = f.ctx.now().toISOString();
  assert.equal(f.view().priorities[0].title, 'Ring');
  assert.deepEqual(planningInsights(null, f.view()), []);
  calendarSnapshot.events[0].end = '2026-03-29T00:55:00Z';
  assert.equal(planningInsights(null, f.view()).length, 1);
  await assert.rejects(f.apply('dismiss', control), { status: 409 });
});
