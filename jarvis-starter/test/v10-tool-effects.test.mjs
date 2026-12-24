import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { ActionJournal } from '../action-journal.mjs';
import { invokeControlledTool } from '../controlled-tool.mjs';
import { ProviderControl } from '../provider-control.mjs';
import { createJobTransitions } from '../job-state-transition.mjs';
import { assistantTools, validateAssistantTool } from '../assistant-tools.mjs';
import { secretaryWrites } from '../secretary-tools.mjs';
import { createAssistantRoutes } from '../routes/assistant.mjs';

const source = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const mutatingTools = vm.runInNewContext(source.match(/const mutatingTools = (new Set\(\[[\s\S]*?\]\));/)[1], { secretaryWrites });
const effects = ['delegate_agent_task', 'run_agent_collaboration', 'propose_flow_media',
  'github_hub_propose_issue', 'github_hub_propose_comment', 'import_external_agent_notes', 'sync_email_triage'];

function fixture(save = async () => {}) {
  const state = {};
  const deps = { state, save, transact: createJobTransitions(state) };
  const journal = new ActionJournal(deps), control = new ProviderControl(deps);
  const scope = control.scope();
  const calls = [];
  const invoke = (name, id = name, channel = 'discord') => control.run(() => invokeControlledTool({
    control, journal, mutatingTools, channel, call: { name, call_id: id }, args: {},
    handler: async tool => { calls.push(tool); return { task: { id: 'synthetic' } }; },
  }), scope);
  return { state, calls, invoke, control };
}

test('C24 registered effects use durable admission and duplicate call IDs do not dispatch twice', async () => {
  for (const name of effects) {
    assert.ok(assistantTools.some(tool => tool.name === name), name);
    const f = fixture();
    await f.invoke(name);
    assert.equal((await f.invoke(name)).alreadyRecorded, true, name);
    assert.deepEqual(f.calls, [name]);
    assert.equal(f.state.actionJournal[0].status, 'completed');
  }
});

test('C24 both public research entry points fence effects for the current request while allowing reads', async () => {
  for (const entry of ['search_web', 'run_openclaw_skill']) {
    const f = fixture();
    await f.invoke(entry);
    for (const name of effects) await assert.rejects(f.invoke(name), { code: 'RESEARCH_READ_ONLY', noActionTaken: true });
    await f.invoke('list_pending_approvals');
    assert.deepEqual(f.calls, [entry, 'list_pending_approvals']);
    assert.equal(f.state.actionJournal.length, 0);
    await f.control.run(async () => assert.doesNotThrow(() => f.control.assertAllowed()));
  }
});

test('C24 stop during admission prevents dispatch and deferred controls remain unavailable', async () => {
  let f;
  f = fixture(async () => { f.state.providerControl = { stopped: false, generation: 2 }; });
  await assert.rejects(f.invoke('delegate_agent_task'), { code: 'ASSISTANT_STOPPED' });
  assert.equal(f.state.actionJournal[0].status, 'failed');
  assert.deepEqual(f.calls, []);
  for (const name of ['set_hue_light', 'sonos_control', 'develop_code_project'])
    assert.throws(() => validateAssistantTool(name, {}), { noActionTaken: true });
});

test('C24 existing realtime leases cannot dispatch tools after switching to local-only', async t => {
  const prior = process.env.ASTINUS_PRIVACY_MODE;
  t.after(() => {
    if (prior === undefined) delete process.env.ASTINUS_PRIVACY_MODE;
    else process.env.ASTINUS_PRIVACY_MODE = prior;
  });
  const f = fixture();
  let invoked = 0;
  const route = createAssistantRoutes({
    json: (res, status, value) => Object.assign(res, { status, value }),
    bodyJson: async () => ({ leaseId: 'old', callId: 'call', name: 'list_collections', args: {} }),
    tokenDigest: Buffer.alloc(32), voiceSessions: { authorize: () => f.control.scope() },
    providerControl: f.control, validateAssistantTool, voiceExtraTools: [], secretaryTools: [], homeTools: [],
    liveTools: [], planningTools: [], invokeToolWithJournal: async () => { invoked++; return {}; },
  });
  process.env.ASTINUS_PRIVACY_MODE = 'local_only';
  for (const path of ['/api/voice/tool', '/api/assistant/tool']) {
    const res = {};
    await route({ method: 'POST' }, res, path);
    assert.equal(res.status, 409);
    assert.match(res.value.error, /local_only/);
  }
  assert.equal(invoked, 0);
});

test('C24 approval lookup is owner-only and identifies the separate Agent Hub status tool', async () => {
  const state = { approvals: [{ id: 'one', title: 'Review', status: 'pending' }] };
  const { decisionFeed } = await import('../owner-review.mjs');
  const ctx = { state, decisionFeed };
  vm.runInNewContext(source.slice(source.indexOf('async function handleLiveTool('), source.indexOf('const handleOrganizerTool =')), ctx);
  const call = scope => ctx.handleLiveTool('list_pending_approvals', {}, { scope });
  await assert.rejects(call('guild:test'), { noActionTaken: true });
  const result = await call('owner');
  assert.equal(result.pendingCount, 1);
  assert.equal(result.selfApprovalAllowed, false);
  assert.equal(state.approvals[0].status, 'pending');
  assert.match(result.note, /get_agent_task_status/);
  assert.match(validateAssistantTool('list_pending_approvals', {}).description, /get_agent_task_status/);
});

test('C24 privacy changes during durable admission leave no handler effects', async t => {
  const prior = process.env.ASTINUS_PRIVACY_MODE;
  t.after(() => {
    if (prior === undefined) delete process.env.ASTINUS_PRIVACY_MODE;
    else process.env.ASTINUS_PRIVACY_MODE = prior;
  });
  const f = fixture(async () => { process.env.ASTINUS_PRIVACY_MODE = 'local_only'; });
  await assert.rejects(f.invoke('github_hub_propose_issue'), { code: 'LOCAL_ONLY_BLOCKED', noActionTaken: true });
  assert.deepEqual(f.calls, []);
  assert.equal(f.state.actionJournal[0].status, 'failed');
});
