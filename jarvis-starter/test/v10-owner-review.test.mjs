import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { SecretaryCore } from '../secretary-core.mjs';
import { FollowUpCases } from '../follow-up-cases.mjs';
import { GoogleCalendarReadOnly } from '../google-calendar.mjs';
import { createOwnerReview, decisionFeed } from '../owner-review.mjs';

const start = Date.parse('2026-12-18T12:00Z');
async function fixture(initial = {}) {
  const f = { time: start, messages: [], active: true };
  const store = new DurableState({
    initial: { settings: { discordAlertsEnabled: true }, ...initial },
    write: async raw => {
      if (f.fail) throw new Error('disk');
      f.disk = JSON.parse(raw);
    },
  });
  const deps = { state: store.state, save: () => store.save(), transact: store.transact.bind(store), now: () => new Date(f.time) };
  const secretary = new SecretaryCore(deps);
  const followUps = new FollowUpCases(deps);
  await store.initialize();
  const review = createOwnerReview({ ...deps, secretary, followUps, canRun: () => f.active,
    notify: async text => { f.messages.push(text); throw new Error('uncertain'); } });
  return Object.assign(f, deps, { secretary, followUps, ...review });
}

test('simultaneous web and Discord calendar reviews claim one write and one receipt', async () => {
  const f = await fixture({ calendarProposals: [{ id: 'one', status: 'pending', calendarId: 'primary',
    summary: 'private subject', expiresAt: new Date(start + 60000).toISOString() }] });
  let calls = 0;
  const calendar = new GoogleCalendarReadOnly({ ...f, now: () => start, allowWrite: true,
    fetcher: async () => {
      assert.equal(f.disk.calendarProposals[0].status, 'executing');
      calls++;
      return Response.json({ id: 'private event' });
    } });
  calendar.token = async () => 'synthetic';
  const results = await Promise.allSettled(['discord', 'web'].map(channel => calendar.approveProposal('one', channel)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(calls, 1);
  const feed = decisionFeed(f.state, f.time);
  assert.equal(feed.receipts.length, 1);
  assert.equal(feed.receipts[0].id, 'calendar:one');
  assert.equal(feed.receipts[0].channel, 'discord');
  assert.equal(feed.receipts[0].status, 'created');
  assert.doesNotMatch(JSON.stringify(feed), /private/);
  assert.match(await f.command('!beslutninger', {}), /calendar:one/);
  assert.doesNotMatch(await f.command('!beslutninger', { guildId: 'guild' }), /calendar:one/);
});

test('one receipt for competing decisions, independent read status and enforced expiry', async () => {
  const f = await fixture();
  const create = () => f.transact(['approvals'], () => f.secretary.proposeAction({ kind: 'other', title: 'Review', description: 'private' }));
  const first = await create();
  const decide = (id, action, channel) => f.transact(['approvals'], () => f.secretary.decideAction(id, action, channel));
  const results = await Promise.allSettled([decide(first.id, 'approve', 'web'), decide(first.id, 'reject', 'discord')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const second = await create();
  const inbox = await f.transact(['inbox'], () => f.secretary.addInbox({ title: 'Info', text: 'Info' }));
  await f.transact(['inbox'], () => f.secretary.readInbox(inbox.id));
  assert.equal(decisionFeed(f.state, f.time).pending.length, 1);
  f.time += 86400000;
  await assert.rejects(decide(second.id, 'approve', 'discord'), /udløbet/);
  const { receipts, pending } = decisionFeed(f.disk, f.time);
  assert.equal(pending.length, 0);
  assert.deepEqual(receipts.map(r => r.status), ['expired', 'approved_not_executed']);
  assert.doesNotMatch(JSON.stringify(receipts), /private/);
});

test('one durable reminder per deadline survives concurrent ticks, write failure, uncertain DM and restart', async () => {
  const f = await fixture();
  await f.command('!opfølg ny 1 Vent på svar', {});
  assert.equal(await f.tick(), 0);
  f.time += 3600000;
  f.fail = true;
  await assert.rejects(f.tick(), /disk/);
  assert.equal(f.messages.length, 0);
  assert.equal(f.state.inbox.length, 0);
  f.fail = false;
  await Promise.all([f.tick(), f.tick(), f.tick()]);
  assert.equal(f.disk.inbox.length, 1);
  assert.equal(f.messages.length, 1);
  assert.doesNotMatch(f.messages[0], /Vent på svar/);
  const restarted = await fixture(f.disk);
  restarted.time = f.time;
  assert.equal(await restarted.tick(), 0);
  assert.equal(restarted.messages.length, 0);
  const row = restarted.followUps.list()[0];
  const id = row.id.slice(0, 8) + '-1';
  await restarted.command('!opfølg udsæt ' + id + ' 2', {});
  assert.match(await restarted.command('!opfølg afvis ' + id, {}), /ændret/);
  restarted.time += 7200000;
  assert.equal(await restarted.tick(), 1);
  assert.equal(restarted.disk.inbox.length, 2);
  await restarted.command('!opfølg afvis ' + row.id.slice(0, 8) + '-2', {});
  assert.equal(restarted.followUps.list().length, 0);
  assert.equal(await restarted.tick(), 0);
});

test('old cases stay silent, owner opt-in and stop apply, guild commands never mutate', async () => {
  const f = await fixture();
  await f.command('!opfølg ny 2 privat', { guildId: 'guild' });
  assert.equal(f.followUps.list().length, 0);
  const row = await f.transact(['followUpCases'], () => f.followUps.create({ awaiting: 'Svar',
    nextCheckAt: new Date(start).toISOString(), stopCondition: 'Stop', source: { kind: 'owner', id: 'web' } }));
  assert.equal(await f.tick(), 0);
  await f.transact(['followUpCases'], () => f.followUps.update(row.id, 1, 'reminders', { reminderEnabled: true }));
  f.active = false;
  assert.equal(await f.tick(), 0);
  f.active = true;
  assert.equal(await f.tick(), 1);
  assert.equal(f.messages.length, 0);
  await f.command('!opfølg færdig ' + row.id.slice(0, 8) + '-2', {});
  assert.equal(f.state.followUpCases[0].status, 'completed');
});

test('receipt identities stay distinct across domains and never include mail, tool or device payloads', () => {
  const prior = { id: 'same', status: 'pending', expiresAt: new Date(start - 1).toISOString(), body: 'private' };
  const reviewed = { id: 'same', status: 'rejected', decisionChannel: 'web', decidedAt: new Date(start).toISOString() };
  const feed = decisionFeed({
    emailAssistant: { drafts: [prior], sortBatches: [{ ...reviewed, moves: ['private'] }] },
    calendarProposals: [{ ...prior, summary: 'private' }],
    mcpRegistry: { approvals: [{ ...reviewed, arguments: { secret: 'private' } }] },
    playbookDrafts: [{ ...reviewed, body: 'private' }],
    elspotProposals: [{ ...reviewed, haEntityId: 'private' }],
    groceryProposals: [{ ...reviewed, status: 'unknown', additions: ['private'] }],
  }, start);
  assert.equal(feed.pending.length, 0);
  assert.equal(new Set(feed.receipts.map(row => row.id)).size, 7);
  assert.equal(feed.receipts.filter(row => row.status === 'expired').length, 2);
  assert.doesNotMatch(JSON.stringify(feed), /private/);
});

test('completed tasks and disabled Discord suppress external delivery', async () => {
  const f = await fixture({ settings: { discordAlertsEnabled: false }, personalTasks: [{ id: 'task', status: 'completed' }] });
  for (const kind of ['personal-task', 'owner']) {
    await f.transact(['followUpCases'], () => f.followUps.create({
      awaiting: 'Svar', nextCheckAt: new Date(start).toISOString(), stopCondition: 'Stop',
      source: { kind, id: 'task' }, reminderEnabled: true, discordReminder: true,
    }));
  }
  assert.equal(await f.tick(), 1);
  assert.equal(f.messages.length, 0);
  assert.equal(f.state.inbox.length, 1);
});
