import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cmdJs = await readFile(join(root, 'public', 'view-command.js'), 'utf8');

function loadDeliveryHelpers() {
  const sandbox = { URL, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(cmdJs, sandbox);
  return sandbox.JarvisDeliveryHistory;
}

test('JarvisDeliveryHistory: distinguishes attempted, accepted, partial, unknown, and failed without claiming receipt', () => {
  const dh = loadDeliveryHelpers();

  const attempted = dh.classifyDeliveryRow({
    at: '2026-12-22T06:30:00Z',
    mode: 'morning',
    status: 'interrupted',
    interruptedByRestart: true,
    delivery: { webPush: 'attempted', discord: 'disabled', inbox: 'saved' },
  });
  assert.equal(attempted.outcome, 'attempted');
  assert.equal(attempted.restarted, true);
  assert.match(attempted.label, /Forsøgt.*genstart/i);
  assert.match(attempted.recoveryAction, /send ikke igen automatisk/i);

  const accepted = dh.classifyDeliveryRow({
    at: '2026-12-22T06:31:00Z',
    mode: 'morning',
    delivery: { webPush: 'accepted', discord: 'accepted', inbox: 'saved' },
  });
  assert.equal(accepted.outcome, 'accepted');
  assert.equal(accepted.label, 'Accepteret af udbyder');
  assert.match(accepted.explanation, /dokumenterer ikke.*modtaget/i);
  assert.match(accepted.channelSummary, /accepteret af udbyder \(ikke bekræftet modtaget\)/i);

  const partial = dh.classifyDeliveryRow({
    at: '2026-12-22T06:32:00Z',
    mode: 'morning',
    delivery: { webPush: 'expired', discord: 'disabled', inbox: 'saved' },
  });
  assert.equal(partial.outcome, 'partial');
  assert.match(partial.recoveryAction, /Aktivér mobil-notifikationer/i);

  const unknown = dh.classifyDeliveryRow({
    at: '2026-12-22T06:33:00Z',
    mode: 'evening',
    delivery: { webPush: 'unknown', discord: 'unavailable', inbox: 'saved' },
  });
  assert.equal(unknown.outcome, 'unknown');
  assert.match(unknown.recoveryAction, /Kontrollér dine beskeder/i);

  const failed = dh.classifyDeliveryRow({
    at: '2026-12-22T06:34:00Z',
    mode: 'evening',
    delivery: { webPush: 'failed', discord: 'failed', inbox: 'failed' },
  });
  assert.equal(failed.outcome, 'failed');
  assert.match(failed.recoveryAction, /lagerplads/i);
});

test('JarvisDeliveryHistory: detects same-window overlap and schedule overlap cleanly', () => {
  const dh = loadDeliveryHelpers();
  const rows = [
    { at: '2026-12-22T06:30:00Z', mode: 'morning', delivery: { webPush: 'accepted', discord: 'disabled', inbox: 'saved' } },
    { at: '2026-12-22T06:45:00Z', mode: 'morning', delivery: { webPush: 'accepted', discord: 'disabled', inbox: 'saved' } },
  ];
  const classified = dh.classifyDeliveryRow(rows[0], { allRows: rows, digestEnabled: true, scheduleEnabled: true });
  assert.equal(classified.hasWindowOverlap, true);
  assert.equal(classified.hasScheduleOverlap, true);
  assert.match(classified.recoveryAction, /tiderne under Agenter/i);
});
