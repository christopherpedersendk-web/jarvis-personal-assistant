import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { conversationHistory } from '../conversation-context.mjs';
import { createJobTransitions } from '../job-state-transition.mjs';
import { createBriefingAttempts } from '../briefing-attempts.mjs';
import { evaluateScheduledBriefing } from '../daily-briefing.mjs';
import { deliverBriefing } from '../briefing-delivery.mjs';
import { scheduleOverlap } from '../briefing-settings.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const source = read('server.mjs');
const forbidden = () => assert.fail('Unexpected owner context access');

test('C11 shared chat reads only same-channel history, omits tools and blocks unsolicited calls', async () => {
  const calls = [];
  const ctx = { process: { env: {} }, conversationHistory, state: { history: [
    { conversationScope: 'owner', text: 'owner-only' },
    { conversationScope: 'guild:other', text: 'other-channel' },
    { conversationScope: 'guild:test', role: 'user', text: 'same-channel' },
  ] }, instructions: forbidden, selectChatTools: forbidden, invokeToolWithJournal: forbidden,
  agentLearningBridge: { replyStyleInstruction: forbidden }, EXPLICIT_ESCALATION_PREFIX: /^!deep/,
  outputText: () => 'OK', openaiJson: async (_, { body }) => {
    calls.push(body);
    return { output: calls.length > 1 ? [{ type: 'function_call', name: 'search_personal_knowledge' }] : [] };
  } };
  vm.runInNewContext(source.slice(source.indexOf('async function textReply('), source.indexOf('function processTextMessage(')), ctx);
  const ask = () => ctx.textReply('Hej', 'discord', {}, 'guild:test');
  assert.equal(await ask(), 'OK');
  assert.equal(calls[0].input[0].content, 'same-channel');
  assert.equal(calls[0].tools.length, 0);
  assert.equal(calls[0].tool_choice, 'none');
  assert.doesNotMatch(JSON.stringify(calls), /owner-only|other-channel/);
  await assert.rejects(ask(), { code: 'CHAT_TOOL_BLOCKED' });
});

const setup = (state = {}, save = async () => {}) => createBriefingAttempts({
  state, save, transact: createJobTransitions(state), now: () => new Date('2026-10-25T00:31:00Z'),
});
const briefing = { mode: 'morning', title: 'Private title', sections: [], text: 'Private content' };
const scheduled = (state, attempts, onDeliver, now = new Date('2026-10-25T00:31:00Z')) =>
  evaluateScheduledBriefing({ state, morningTime: '02:30', now, buildBriefing: async () => briefing,
    claim: (reserve, window) => attempts.start({ ...window, source: 'schedule', reserve, discord: true }), onDeliver });

test('C12 failed atomic claim rolls back date and attempt before any external effect', async () => {
  const state = {};
  await assert.rejects(scheduled(state, setup(state, async () => { throw Error('disk'); }), forbidden), /disk/);
  assert.equal(state.dailyBriefingSchedule, undefined);
  assert.equal(state.briefingHistory, undefined);
});

test('C12 restart retains channel evidence, no replay during repeated Copenhagen hour', async () => {
  const state = {};
  const attempts = setup(state);
  let snapshot;
  const capture = async () => {
    const row = state.briefingHistory[0];
    assert.equal(row.windowKey, '2026-10-25:morning');
    await attempts.observe(row.id, 'webPush', 'accepted');
    snapshot = structuredClone(state);
  };
  const results = await Promise.all([scheduled(state, attempts, capture), scheduled(state, attempts, capture)]);
  assert.equal(results.filter(x => x.fired).length, 1);
  assert.equal(snapshot.briefingHistory.length, 1);
  const reboot = setup(snapshot);
  assert.equal(await reboot.recover(), true);
  assert.equal(await reboot.recover(), false);
  assert.deepEqual(snapshot.briefingHistory[0].delivery, { webPush: 'accepted', discord: 'unknown', inbox: 'unknown' });
  assert.equal(snapshot.briefingHistory[0].interruptedByRestart, true);
  assert.equal((await scheduled(snapshot, reboot, forbidden, new Date('2026-10-25T01:31:00Z'))).fired, false);
  assert.doesNotMatch(JSON.stringify(snapshot), /Private/);
});

test('C12 manual attempts have independent IDs and store mixed results on the right row', async () => {
  const state = {};
  const attempts = setup(state);
  const start = () => attempts.start({ mode: briefing.mode, source: 'manual', discord: true });
  const a = await start(), b = await start();
  assert.notEqual(a, b);
  const outcome = await deliverBriefing(briefing, { push: async () => ({ sent: 1, failed: 1 }),
    discord: async () => { throw Error('lost'); }, inbox: async () => {},
    observe: (key, result) => attempts.observe(a, key, result) });
  await attempts.finish(a, outcome);
  await attempts.recover();
  assert.equal(state.briefingHistory[0].status, 'interrupted');
  assert.equal(state.briefingHistory[1].id, a);
  assert.equal(state.briefingHistory[1].status, 'completed');
  assert.deepEqual(state.briefingHistory[1].delivery, { webPush: 'partial', discord: 'unknown', inbox: 'saved' });
});

test('C13 current overlap is mode-specific and separate from history', () => {
  const ctx = {};
  vm.runInNewContext(read('public/view-command.js'), ctx);
  const schedule = { enabled: true, morningTime: '07:00', eveningTime: '20:30' };
  const overlap = dailyTime => scheduleOverlap(schedule, { dailyEnabled: true, dailyTime });
  const check = (mode, list) => ctx.JarvisDeliveryHistory.classifyDeliveryRow({ mode }, { scheduleOverlap: list }).hasScheduleOverlap;
  assert.equal(check('morning', overlap('12:00')), false);
  assert.equal(check('morning', overlap('20:15')), false);
  assert.equal(check('evening', overlap('20:15')), true);
  assert.equal(check('evening'), null);
  schedule.enabled = false;
  assert.equal(check('evening', overlap('20:15')), false);
});

test('C13 model discovery cannot stand in for generation or clear a failure', () => {
  const ctx = {};
  vm.runInNewContext(read('public/view-agents.js'), ctx);
  const check = ctx.JarvisHealth.ollama;
  const model = { configured: true };
  assert.equal(check(model).badge, 'Ikke testet');
  model.reachable = false;
  assert.equal(check(model).badge, 'Utilgængelig');
  model.reachable = true;
  model.modelInstalled = false;
  assert.equal(check(model).badge, 'Model mangler');
  model.modelInstalled = true;
  assert.notEqual(check(model).level, 'green');
  model.lastSuccessAt = '2026-12-22T11:00:00Z';
  assert.equal(check(model).level, 'green');
  model.consecutiveFailures = 1;
  assert.notEqual(check(model).level, 'green');
  model.retryAt = '2026-12-22T11:00:10Z';
  assert.match(check(model).badge, /Pause/);
});
