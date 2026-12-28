import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { GoogleCalendarReadOnly } from '../google-calendar.mjs';
import { DiscordGateway, buildApprovalComponents } from '../discord-gateway.mjs';
import { ActionJournal } from '../action-journal.mjs';
import { actionHistory, createOwnerReview, recoverInterruptedDecisions } from '../owner-review.mjs';

const event = { summary: 'PRIVATE SUBJECT', start: '2030-01-15T10:00:00Z', end: '2030-01-15T11:00:00Z' };
async function setup(initial = {}, fetcher) {
  const f = {};
  const store = new DurableState({ initial: { actionJournal: [], ...initial }, write: async raw => { f.disk = JSON.parse(raw); } });
  const deps = { state: store.state, save: () => store.save(), transact: store.transact.bind(store) };
  await store.initialize();
  const calendar = new GoogleCalendarReadOnly({ ...deps, allowWrite: true, fetcher });
  calendar.token = async () => 'synthetic';
  return Object.assign(f, deps, { calendar, journal: new ActionJournal(deps), ...createOwnerReview(deps) });
}

test('C28 web proposal, DM approval, receipt, restart and duplicate use a single decision ID', async () => {
  let writes = 0;
  const send = async () => {
    writes++;
    assert.equal(actionHistory(f.disk)[0].stage, 'executing');
    return Response.json({ id: 'PRIVATE EVENT ID' });
  };
  const f = await setup({}, send);
  const call = { name: 'propose_calendar_event', call_id: 'PRIVATE CALL' };
  const { proposal } = await f.journal.invoke(call, event, () => f.calendar.proposeEvent(event), 'text');
  const id = 'calendar:' + proposal.id;
  assert.equal(actionHistory(f.disk).length, 1);
  assert.equal(actionHistory(f.disk)[0].stage, 'pending');
  const responses = [];
  const gateway = new DiscordGateway({
    onInteraction: ({ approvalId }) => f.calendar.approveProposal(approvalId, 'discord'),
    getReceipt: key => actionHistory(f.state).find(row => row.id === key),
    fetcher: async (_, options) => { responses.push(JSON.parse(options.body)); return { ok: true }; },
  });
  gateway.config = { userId: '111111111111111111', guildId: '222222222222222222' };
  const button = buildApprovalComponents(proposal, { prefix: 'calendar' })[0].components[0];
  const click = { id: '333333333333333333', type: 3, token: 'fake', user: { id: gateway.config.userId },
    data: { custom_id: button.custom_id } };
  for (const extra of [{ guild_id: gateway.config.guildId }, { user: { id: '444444444444444444' } }]) {
    assert.equal(await gateway.handleInteraction({ ...click, ...extra }, gateway.generation), false);
    assert.ok(!JSON.stringify(responses.at(-1)).includes(id));
  }
  assert.equal(writes, 0);
  assert.equal(await gateway.handleInteraction(click, gateway.generation), true);
  assert.ok(responses.at(-1).data.content.includes(id));
  assert.match(responses.at(-1).data.content, /Oprettet/);
  assert.equal(responses.at(-1).data.components[0].components[0].custom_id, button.custom_id);
  assert.equal(await gateway.handleInteraction(click, gateway.generation), false);
  assert.ok(responses.at(-1).data.content.includes(id));
  const restarted = await setup(f.disk, send);
  await assert.rejects(restarted.calendar.approveProposal(proposal.id, 'web'), { status: 409 });
  assert.equal((await restarted.journal.invoke(call, event, assert.fail, 'text')).alreadyRecorded, true);
  assert.equal(writes, 1);
  const rows = actionHistory(restarted.state);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.deepEqual([row.id, row.origin, row.channel, row.stage], [id, 'web', 'discord', 'executed']);
  assert.ok(row.createdAt && row.decidedAt && row.finishedAt);
  const query = '!beslutninger ' + id;
  assert.ok((await restarted.command(query, {})).includes(id));
  assert.doesNotMatch(await restarted.command(query, { guildId: 'shared' }), /calendar:|Oprettet/);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|basisHash|callId|eventId|resultRefs/);
});

test('C28 transport loss and invalid receipts are unknown and never automatically retried', async () => {
  for (const send of [() => { throw Error('timeout'); }, () => Response.json({})]) {
    const f = await setup({}, send);
    const { proposal } = await f.calendar.proposeEvent(event);
    await assert.rejects(f.calendar.approveProposal(proposal.id));
    assert.equal(actionHistory(f.disk)[0].stage, 'unknown');
    await assert.rejects(f.calendar.approveProposal(proposal.id), { status: 409 });
  }
});

test('C28 explicit stop, definite failure and uncertain writes stay distinct', async () => {
  const f = await setup();
  for (const [code, noActionTaken, stage] of [['ASSISTANT_STOPPED', true, 'stopped'], ['BAD', true, 'failed'], ['ASSISTANT_STOPPED', false, 'unknown']]) {
    await assert.rejects(f.journal.invoke({ name: 'write' }, {}, () => {
      throw Object.assign(new Error('private'), { code, noActionTaken });
    }, 'voice'));
    const id = 'journal:' + f.disk.actionJournal.at(-1).id;
    assert.equal(actionHistory(f.disk).find(row => row.id === id).stage, stage);
  }
});

test('C28 identical IDs in different providers and ambiguous results never imply delivery', () => {
  const item = { id: 'one', status: 'pending', expiresAt: event.end };
  const ref = { kind: 'proposal', id: 'one' };
  const state = { calendarProposals: [item], groceryProposals: [item], actionJournal: [
    { id: 'first', tool: 'propose_calendar_event', status: 'completed', channel: 'voice', resultRefs: [ref] },
    { id: 'second', tool: 'propose_grocery_cart', status: 'completed', channel: 'discord', resultRefs: [ref, ref] },
  ] };
  const rows = actionHistory(state, Date.parse(event.start));
  assert.equal(rows.find(row => row.id === 'calendar:one').origin, 'voice');
  assert.equal(rows.find(row => row.id === 'grocery:one').origin, null);
  assert.equal(rows.find(row => row.id === 'journal:second').stage, 'recorded');
  assert.ok(rows.every(row => row.stage !== 'executed'));
});

test('C28 bounded calendar history protects pending and uncertain writes, evicts settled first', async () => {
  const prior = Array.from({ length: 30 }, (_, i) => ({ id: String(i), status: i ? 'unknown' : 'executing' }));
  const full = await setup({ calendarProposals: prior });
  await assert.rejects(full.calendar.proposeEvent(event), { status: 409 });
  assert.deepEqual(full.state.calendarProposals, prior);
  prior[12].status = 'rejected';
  const space = await setup({ calendarProposals: prior });
  await space.calendar.proposeEvent(event);
  assert.equal(space.disk.calendarProposals.length, 30);
  assert.equal(space.disk.calendarProposals[0].id, '0');
  assert.ok(!space.disk.calendarProposals.some(item => item.id === '12'));
});

test('C28 an aged-out receipt retains its reference without claiming execution', () => {
  const state = { actionJournal: [{ id: 'attempt', tool: 'propose_calendar_event', status: 'completed',
    resultRefs: [{ kind: 'proposal', id: 'one' }] }] };
  assert.deepEqual(actionHistory(state).map(row => [row.id, row.stage]), [['calendar:one', 'recorded']]);
  state.calendarProposals = [{ id: 'one', status: 'created', eventId: null }];
  assert.equal(actionHistory(state)[0].stage, 'unknown');
});

test('C28 startup quarantines interrupted sends, undo and MCP calls while preserving known results', () => {
  const state = {
    emailAssistant: { drafts: [{ id: 'a', status: 'executing' }, { id: 'b', status: 'sent' }],
      sortBatches: [{ id: 'c', status: 'undoing' }] },
    mcpRegistry: { approvals: [{ id: 'd', status: 'executing' }] },
    approvals: [{ id: 'e', status: 'rejected' }],
  };
  recoverInterruptedDecisions(state);
  recoverInterruptedDecisions(state);
  assert.deepEqual(Object.fromEntries(actionHistory(state).map(row => [row.id, row.stage])), {
    'email_send:a': 'unknown', 'email_send:b': 'executed', 'email_sort:c': 'unknown',
    'mcp:d': 'unknown', 'approval:e': 'rejected',
  });
});
