import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCrossModuleTriggers, evaluateResourceWatchdog } from '../cross-module-intelligence.mjs';

test('v9.2.0 Cross-Module Intelligence: detects finance price hikes, away+high-elspot eco proposals, and urgent deadlines', () => {
  const res = evaluateCrossModuleTriggers({
    financeHikes: [
      { merchant: 'Netflix', deltaDkk: 30 },
      { merchant: 'SmallFee', deltaDkk: 5 },
    ],
    deadlines: [
      { id: 'd1', title: 'Bilsyn', daysLeft: 1 },
      { id: 'd2', title: 'Forsikring', daysLeft: 20 },
    ],
    elspotCurrentDkk: 2.35,
    homeAway: true,
    now: new Date('2026-12-16T14:00:00Z'),
  });

  assert.equal(res.ok, true);
  assert.equal(res.count, 3);
  assert.ok(res.insights.some(i => i.kind === 'finance_to_deadline' && i.title.includes('Netflix')));
  assert.ok(res.insights.some(i => i.kind === 'away_high_elspot_eco'));
  assert.ok(res.insights.some(i => i.kind === 'urgent_deadline_escalation' && i.title.includes('Bilsyn')));
});

test('v9.2.0 Resource Watchdog classifies 8 GB RAM budget into green, yellow, and red thresholds', () => {
  const green = evaluateResourceWatchdog({ totalBytes: 8192 * 1024 * 1024, freeBytes: 2048 * 1024 * 1024 });
  assert.equal(green.level, 'green');
  assert.equal(green.freePct, 25);

  const yellow = evaluateResourceWatchdog({ totalBytes: 8192 * 1024 * 1024, freeBytes: 800 * 1024 * 1024 });
  assert.equal(yellow.level, 'yellow');

  const red = evaluateResourceWatchdog({ totalBytes: 8192 * 1024 * 1024, freeBytes: 200 * 1024 * 1024 });
  assert.equal(red.level, 'red');
});
