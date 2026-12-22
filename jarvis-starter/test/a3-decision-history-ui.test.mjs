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
