import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { HouseholdAutomationService, resolveDeadlineReminderStage } from '../household-automation.mjs';

const now = () => new Date('2026-12-16T01:15:00Z');
async function fixture({ action = async () => ({ ok: true }), hour = '02', service = 'turn_on', automatic = false } = {}) {
  let disk;
  let calls = 0;
  let reminders = 0;
  const store = new DurableState({
    initial: { danishDeadlines: [{ id: 'one', title: 'Test', dueDate: '2026-12-17' }] },
    write: async raw => { disk = JSON.parse(raw); },
  });
  await store.initialize();
  const svc = new HouseholdAutomationService({
    state: store.state, save: () => store.save(), mutateV5: store.transact.bind(store), now,
    secretary: { addInbox: async item => { if (item.kind === 'deadline-reminder') reminders++; } },
    getEnergyWeather: async () => ({ spotPrices: { available: true, hours: [
      { hourDK: '2026-12-16T' + hour + ':00:00', priceDkkPerKwh: 0.3 },
    ] } }),
    lanAgentClient: { homeAction: async () => {
      assert.equal(disk.elspotProposals[0].status, 'executing');
      calls++;
      return action();
    } },
  });
  await svc.upsertElspotRule({ id: 'desk', name: 'Desk', haEntityId: 'switch.desk', haService: service,
    durationHours: 1, autoExecute: automatic, maxPriceDkk: 1, autoExecuteMaxDkk: 0.5 });
  await Promise.all([svc.evaluateElspotRules(), svc.evaluateElspotRules()]);
  assert.equal(disk.elspotProposals.length, 1);
  return { svc, id: disk.elspotProposals[0].id, current: () => disk.elspotProposals[0], calls: () => calls, reminders: () => reminders };
}

test('simultaneous approvals dispatch once and persist the outcome on a fresh draft', async () => {
  const f = await fixture();
  const results = await Promise.allSettled([f.svc.approveElspotProposal(f.id), f.svc.approveElspotProposal(f.id)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  assert.equal(f.calls(), 1);
  assert.equal(f.current().status, 'executed');
});

test('refused Home Assistant request cannot become a successful or replayable action', async () => {
  const f = await fixture({ action: async () => ({ ok: false }) });
  await assert.rejects(f.svc.approveElspotProposal(f.id));
  assert.equal(f.current().status, 'failed');
  await assert.rejects(f.svc.approveElspotProposal(f.id), { status: 409 });
  assert.equal(f.calls(), 1);
});

test('only opted-in current deterministic actions can run unattended', async () => {
  for (const options of [{ hour: '01' }, { hour: '03' }, { service: 'toggle' }]) {
    const f = await fixture({ automatic: true, ...options });
    assert.equal(f.calls(), 0);
    assert.equal(f.current().status, 'pending');
  }
  const f = await fixture({ automatic: true });
  assert.equal(f.calls(), 1);
  assert.equal(f.current().autoExecuted, true);
});

test('concurrent reminder ticks claim each Danish deadline stage once', async () => {
  const f = await fixture();
  await Promise.all([f.svc.checkDeadlineReminders(), f.svc.checkDeadlineReminders()]);
  assert.equal(f.reminders(), 1);
  assert.equal(resolveDeadlineReminderStage('2026-12-17', { now: new Date('2026-12-16T23:15:00Z') }).daysRemaining, 0);
});
