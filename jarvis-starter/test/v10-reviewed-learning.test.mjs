import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { AgentLearningBridge } from '../agent-learning.mjs';
import { PersonalClaims } from '../personal-claims.mjs';
import { PersonalKnowledge } from '../personal-knowledge.mjs';
import { createJobTransitions } from '../job-state-transition.mjs';
import { createAgentHubRoutes } from '../routes/agent-hub.mjs';

const proposal = { action: 'propose', choice: 'concise' };
function setup(state = {}, save, semanticScorer) {
  const claims = new PersonalClaims({ state, save });
  const knowledge = new PersonalKnowledge({ state, semanticScorer });
  const forbidden = () => assert.fail('Unexpected side effect');
  const bridge = new AgentLearningBridge({ claims, knowledge, transact: createJobTransitions(state),
    archive: { archiveTurn: forbidden }, onAudit: forbidden, onNotify: forbidden });
  return { state, bridge, claims, knowledge, change: input => bridge.changeReplyStyle(input) };
}

test('explicit choice needs a separate confirmation and edits invalidate stale approvals', async () => {
  const { bridge, claims, knowledge, change, state } = setup({ recommendationControls: [{ action: 'dismiss' }] });
  assert.deepEqual(bridge.listReviewQueue().proposed, []);
  const { id } = await change(proposal);
  const draft = bridge.listReviewQueue().proposed[0];
  assert.match(draft.reason, /Agent Hub/);
  assert.equal(draft.sourceId, 'agent-hub:reply-style');
  assert.equal(bridge.replyStyleInstruction('owner'), '');
  assert.equal(knowledge.search('konklusionen').length, 0);
  assert.doesNotMatch(bridge.buildProfileBriefing().briefing, /konklusionen/);
  await change({ id, expectedRevision: 1, action: 'edit', choice: 'detailed' });
  await assert.rejects(claims.decision(id, 1, 'confirm'), { status: 409 });
  await claims.decision(id, 2, 'confirm');
  const restarted = setup(structuredClone(state));
  assert.match(restarted.bridge.replyStyleInstruction('owner'), /udførlige/);
  assert.equal(restarted.bridge.replyStyleInstruction('guild:1'), '');
  assert.match(restarted.bridge.buildProfileBriefing().briefing, /udførlige/);
  assert.equal(restarted.knowledge.search('udførlige').length, 1);
  await assert.rejects(restarted.change({ id, expectedRevision: 2, action: 'delete' }), { status: 409 });
  await restarted.change({ id, expectedRevision: 3, action: 'delete' });
  assert.deepEqual(restarted.claims.list(), []);
  assert.equal(restarted.bridge.replyStyleInstruction('owner'), '');
  assert.equal(restarted.knowledge.search('udførlige').length, 0);
  assert.doesNotMatch(restarted.bridge.buildProfileBriefing().briefing, /udførlige/);
  assert.equal((await restarted.bridge.searchApprovedMemory({ query: 'udførlige' })).memories.length, 0);
});

test('reject, duplicate submission, ordinary claim isolation and rollback', async () => {
  const { claims, change, state } = setup();
  const results = await Promise.allSettled([change(proposal), change(proposal)]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  const { id } = claims.list()[0];
  await change({ action: 'delete', id, expectedRevision: 1 });
  await assert.rejects(claims.decision(id, 1, 'confirm'));
  assert.deepEqual(state.personalClaims, []);
  const ordinary = await claims.propose({ subject: 'other', value: 'sample', source: { kind: 'user', channel: 'manual' } });
  await assert.rejects(change({ action: 'delete', id: ordinary.id, expectedRevision: 1 }), { status: 409 });
  const failed = setup({}, async () => { throw new Error('disk'); });
  await assert.rejects(failed.change(proposal), /disk/);
  assert.deepEqual(failed.claims.list(), []);
});

test('no text, secrets, forged source or agent submissions through reply preferences', async () => {
  const { change, claims, state } = setup();
  for (const bad of [null, {}, { ...proposal, choice: '__proto__' }, { ...proposal, source: 'email' },
    { ...proposal, value: 'raw correspondence' }, { ...proposal, choice: 'password=fixture' }]) {
    await assert.rejects(change(bad), { status: 400 });
  }
  const record = await change(proposal);
  await assert.rejects(claims.propose({ ...record, source: { kind: 'assistant', channel: 'text' } }), { status: 409 });
  await assert.rejects(claims.update(record.id, { expectedRevision: 1, value: 'raw correspondence' }), { status: 409 });
  assert.doesNotMatch(JSON.stringify(state), /correspondence|fixture/);
});

test('revocation while semantic retrieval is pending drops the old hit', async () => {
  const { promise, resolve } = Promise.withResolvers();
  let started;
  const ready = new Promise(done => { started = done; });
  const { knowledge, claims, change, bridge } = setup({}, undefined, () => { started(); return promise; });
  const { id } = await change(proposal);
  await claims.decision(id, 1, 'confirm');
  const result = knowledge.retrieve('konklusionen');
  await ready;
  await claims.decision(id, 2, 'invalidate');
  resolve({ ['claim:' + id]: 1 });
  assert.deepEqual((await result).matches, []);
  assert.equal(bridge.replyStyleInstruction('owner'), '');
});

test('only the owner route can propose, with no public peer dispatch', async () => {
  const { bridge } = setup();
  const path = '/api/agent-hub/learning/reply-style';
  let response, reads = 0;
  const routes = createAgentHubRoutes({ configVault: {}, agentHub: {}, learningBridge: bridge,
    json: (_, status, body) => { response = { status, body }; },
    isOwnerAuthenticated: req => req.owner, bodyJson: async () => { reads++; return proposal; } });
  const req = { method: 'POST', headers: {} };
  assert.equal(await routes.handlePublicPeerRoutes(req, {}, path), false);
  await routes.handleOwnerRoutes(req, {}, path);
  assert.equal(response.status, 403);
  assert.equal(reads, 0);
  await routes.handleOwnerRoutes({ ...req, owner: true }, {}, path);
  assert.equal(response.status, 200);
  assert.equal(bridge.listReviewQueue().proposed.length, 1);
});

test('Danish Agent Hub controls propose, edit, confirm and delete the reviewed version', async () => {
  const { change, bridge, claims } = setup();
  const context = {};
  runInNewContext(readFileSync(new URL('../public/agents-hub.js', import.meta.url), 'utf8'), context);
  const buttons = new Map();
  const host = { replaceChildren() {}, append() {} };
  const snapshot = () => ({ learningQueue: bridge.listReviewQueue() });
  const view = context.JarvisAgentsHub.create({
    byId: id => ['agent-hub-learning-proposals', 'agent-hub-learning-confirmed'].includes(id) ? host : null,
    el(tag, attrs) { if (tag === 'button') buttons.set(attrs.text, attrs.onClick); return {}; },
    pill() {}, toast() {},
    async api(path, req) {
      if (!req) return { hub: snapshot() };
      const body = JSON.parse(req.body);
      if (path.endsWith('/confirm')) return claims.decision(path.split('/')[3], body.expectedRevision, 'confirm');
      assert.equal(path, '/api/agent-hub/learning/reply-style');
      return change(body);
    },
  });
  view.renderAgentHub(snapshot());
  for (const name of ['Foreslå korte svar', 'Skift til udførlige svar', 'Bekræft', 'Slet præference']) {
    const click = buttons.get(name);
    buttons.clear();
    await click({ currentTarget: {} });
    if (name === 'Bekræft') assert.match(bridge.replyStyleInstruction('owner'), /udførlige/);
  }
  assert.deepEqual(claims.list(), []);
});
