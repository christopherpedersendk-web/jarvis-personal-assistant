import test from 'node:test';
import assert from 'node:assert/strict';
import { ProactivePlanner } from '../proactive-planner.mjs';
import { evaluateScheduledBriefing } from '../daily-briefing.mjs';
import { deliverBriefing } from '../briefing-delivery.mjs';
import { scheduleOverlap } from '../briefing-settings.mjs';

const date = new Date('2026-12-22T06:35:00Z');
function fixture() {
  const state = { settings: { discordAlertsEnabled: true, proactive: {
    dailyEnabled: true, weeklyEnabled: false, discordEnabled: true, dailyTime: '07:30',
  } }, approvals: [{ status: 'pending' }] };
  return { state, organizer: { upcoming: () => [] }, now: () => date, save: async () => {} };
}

test('C3 simultaneous digest ticks and interrupted delivery never resend after restart', async () => {
  let calls = 0, interrupted;
  const f = fixture();
  f.notify = async () => { calls++; interrupted = structuredClone(f.state); throw Error('uncertain'); };
  const planner = new ProactivePlanner(f);
  await Promise.all([planner.tick(), planner.tick()]);
  assert.equal(planner.history()[0].discordDelivery.status, 'unknown');
  assert.equal(interrupted.proactiveDigests[0].discordDelivery.status, 'sending');
  for (const state of [interrupted, structuredClone(f.state)]) {
    const restarted = new ProactivePlanner({ ...f, state });
    await restarted.tick();
    assert.equal(restarted.history()[0].discordDelivery.status, 'unknown');
    assert.equal(state.inbox.length, 1);
  }
  assert.equal(calls, 1);
});

test('C3 opt-out, provider stop and changing the schedule during a claim prevent dispatch', async () => {
  for (const change of ['opt-out', 'stop', 'reschedule']) {
    const f = fixture();
    let stopped = false, calls = 0;
    f.isStopped = () => stopped;
    f.notify = async () => { calls++; return true; };
    f.save = async () => {
      if (f.state.proactiveDigests[0]?.discordDelivery.status !== 'sending') return;
      if (change === 'stop') stopped = true;
      if (change === 'opt-out') f.state.settings.proactive.dailyEnabled = false;
      if (change === 'reschedule') f.state.settings.proactive.dailyTime = '09:00';
    };
    const planner = new ProactivePlanner(f);
    await planner.tick();
    assert.equal(planner.history()[0].discordDelivery.status, 'skipped');
    assert.equal(calls, 0);
  }
});

test('C3 a pending opt-out after restart and stopped scheduler do not call the transport', async () => {
  const f = fixture();
  let calls = 0;
  f.notify = async () => { calls++; };
  f.state.proactiveDigests = [{ kind: 'daily', key: 'daily:2026-12-22', at: date.toISOString(),
    inboxId: 'item', discordDelivery: { status: 'pending' } }];
  f.state.inbox = [{ id: 'item' }];
  f.state.settings.proactive.dailyEnabled = false;
  await new ProactivePlanner(f).tick();
  assert.equal(f.state.proactiveDigests[0].discordDelivery.status, 'skipped');
  const stopped = fixture();
  await new ProactivePlanner({ ...stopped, notify: f.notify, isStopped: () => true }).tick();
  assert.equal(stopped.state.inbox, undefined);
  assert.equal(calls, 0);
});

test('C3 Copenhagen fallback, simultaneous ticks, restart, partial push and unknown Discord', async () => {
  let pushes = 0, messages = 0;
  const send = async briefing => deliverBriefing(briefing, {
    push: async () => { pushes++; return { sent: 1, failed: 1 }; },
    discord: async () => { messages++; throw Error('timeout'); },
  });
  const briefing = { title: 'Test', text: 'Test', sections: [] };
  const params = { state: {}, morningTime: '02:30', now: new Date('2026-10-25T00:31:00Z'),
    buildBriefing: async () => briefing, onDeliver: send };
  const results = await Promise.all([evaluateScheduledBriefing(params), evaluateScheduledBriefing(params)]);
  assert.deepEqual(results.find(r => r.fired).delivery, { webPush: 'partial', discord: 'unknown', inbox: 'disabled' });
  assert.equal((await evaluateScheduledBriefing({ ...params, state: structuredClone(params.state),
    now: new Date('2026-10-25T01:31:00Z') })).fired, false);
  assert.deepEqual([pushes, messages], [1, 1]);
  await send(briefing);
  assert.deepEqual([pushes, messages], [2, 2]);
  const spring = { ...params, state: {}, now: new Date('2026-03-29T01:01:00Z') };
  assert.equal((await evaluateScheduledBriefing(spring)).fired, true);
  assert.equal((await evaluateScheduledBriefing(spring)).fired, false);
});

test('C3 disclose intersecting windows without changing either schedule', () => {
  const schedule = Object.freeze({ enabled: true, morningTime: '07:15', eveningTime: '20:30' });
  const digest = Object.freeze({ dailyEnabled: true, dailyTime: '07:30' });
  assert.equal(scheduleOverlap(schedule, digest)[0].mode, 'morning');
  assert.deepEqual(scheduleOverlap(schedule, { ...digest, dailyEnabled: false }), []);
  assert.deepEqual(scheduleOverlap(schedule, { ...digest, dailyTime: '08:01' }), []);
});
