import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cmdJs = await readFile(join(root, 'public', 'view-command.js'), 'utf8');

function loadDecisionsHelpers() {
  const sandbox = { URL, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(cmdJs, sandbox);
  return sandbox.JarvisDecisions;
}

test('JarvisDecisions: marks expired and already-handled outcomes as visibly unavailable while keeping pending actionable', () => {
  const d = loadDecisionsHelpers();

  const pending = d.outcomePresentation({ status: 'pending', result: 'Afventer' });
  assert.equal(pending.unavailable, false);
  assert.equal(pending.level, 'yellow');

  const expired = d.outcomePresentation({ status: 'expired', result: 'Udløbet' });
  assert.equal(expired.unavailable, true);
  assert.equal(expired.level, 'red');
  assert.match(expired.unavailableLabel, /Udløbet/);

  const approved = d.outcomePresentation({ status: 'approved', result: 'Godkendt' });
  assert.equal(approved.unavailable, true);
  assert.equal(approved.level, 'green');
  assert.match(approved.unavailableLabel, /Allerede behandlet/);

  assert.equal(d.channelLabel('discord'), 'Discord');
  assert.equal(d.channelLabel('web'), 'Web');
  assert.equal(d.channelLabel('automatic'), 'Automatisk');
  assert.equal(d.channelLabel(null), 'Ikke registreret');
});

test('JarvisDecisions: links inbox messages to original request, outcome, channel, and open follow-up', () => {
  const d = loadDecisionsHelpers();

  const decisions = [
    { id: 'approval:app-1', label: 'Forslag', title: 'Godkend håndværker', status: 'approved', result: 'Godkendt', channel: 'discord' },
  ];
  const followUps = [
    { id: 'fu-1', awaiting: 'Svar fra håndværker', status: 'open', nextCheckAt: '2026-12-24T09:00:00Z', source: { kind: 'approval', id: 'app-1' }, discordReminder: false },
  ];

  const linked = d.linkInboxItem(
    { id: 'msg-1', kind: 'commitment', title: 'Opfølgning · Svar fra håndværker', text: 'Venter på bekræftelse', taskId: 'fu-1', read: false },
    decisions,
    followUps,
  );
  assert.match(linked.originalRequest, /Godkend håndværker/);
  assert.equal(linked.outcomeText, 'Godkendt');
  assert.equal(linked.channelText, 'Discord');
  assert.equal(linked.nextFollowUpAt, '2026-12-24T09:00:00Z');
  assert.equal(linked.followUp?.id, 'fu-1');
  assert.equal(linked.decision?.id, 'approval:app-1');
});

test('JarvisDecisions: identical titles never cross-link or show another approval outcome without matching IDs', () => {
  const d = loadDecisionsHelpers();

  const decisions = [
    { id: 'approval:app-approved', kind: 'approval', label: 'Forslag', title: 'Godkend håndværker', status: 'approved', result: 'Godkendt', channel: 'discord' },
    { id: 'approval:app-rejected', kind: 'approval', label: 'Forslag', title: 'Godkend håndværker', status: 'rejected', result: 'Afvist', channel: 'web' },
    { id: 'approval:app-pending', kind: 'approval', label: 'Forslag', title: 'Godkend håndværker', status: 'pending', result: 'Afventer', channel: null },
  ];
  const followUps = [
    { id: 'fu-same-title', awaiting: 'Godkend håndværker', status: 'open', nextCheckAt: '2026-12-25T09:00:00Z', source: { kind: 'owner', id: 'web' } },
    { id: 'fu-other-kind', awaiting: 'Anden opgave', status: 'open', nextCheckAt: '2026-12-26T09:00:00Z', source: { kind: 'personal-task', id: 'app-approved' } },
  ];

  // Exact ID links to the rejected approval, NOT the earlier approved approval with the identical title
  const rejectedInbox = d.linkInboxItem(
    { id: 'msg-rej', kind: 'approval', title: 'Godkend håndværker', text: 'Godkend håndværker', taskId: 'app-rejected', read: false },
    decisions,
    followUps,
  );
  assert.equal(rejectedInbox.decision?.id, 'approval:app-rejected');
  assert.equal(rejectedInbox.outcomeText, 'Afvist');
  assert.equal(rejectedInbox.channelText, 'Web');

  // Exact ID links to the pending approval, NOT the earlier approved approval with the identical title
  const pendingInbox = d.linkInboxItem(
    { id: 'msg-pend', kind: 'approval', title: 'Godkend håndværker', text: 'Godkend håndværker', taskId: 'app-pending', read: false },
    decisions,
    followUps,
  );
  assert.equal(pendingInbox.decision?.id, 'approval:app-pending');
  assert.equal(pendingInbox.outcomeText, 'Afventer');

  // Unlinked inbox message with identical title & body MUST NOT borrow any approval outcome
  const unlinkedInbox = d.linkInboxItem(
    { id: 'msg-unlinked', kind: 'approval', title: 'Godkend håndværker', text: 'Godkend håndværker', read: false },
    decisions,
    followUps,
  );
  assert.equal(unlinkedInbox.decision, null);
  assert.equal(unlinkedInbox.followUp, null);
  assert.equal(unlinkedInbox.outcomeText, 'Ulæst i indbakken');

  // Inbox message referencing an unknown ID MUST NOT fall back to a same-title approval
  const unknownIdInbox = d.linkInboxItem(
    { id: 'msg-unknown', kind: 'approval', title: 'Godkend håndværker', text: 'Godkend håndværker', taskId: 'app-deleted', read: true },
    decisions,
    followUps,
  );
  assert.equal(unknownIdInbox.decision, null);
  assert.equal(unknownIdInbox.outcomeText, 'Læst i indbakken');

  // linkDecisionToFollowUp MUST NOT match by title or cross-kind source ID
  assert.equal(d.linkDecisionToFollowUp(decisions[0], followUps), null);
});

