import test from 'node:test';
import assert from 'node:assert/strict';
import { HouseholdAutomationService, normalizeElspotRule } from '../household-automation.mjs';
import { buildDailyBriefing, resolveBriefingMode } from '../daily-briefing.mjs';

test('v9.1.0 Track 2: opt-in autoExecute triggers HA automatically below autoExecuteMaxDkk and stays HITL above threshold', async () => {
  const haCalls = [];
  const auditEvents = [];
  const state = { elspotRules: [], elspotProposals: [], danishDeadlines: [] };

  const svc = new HouseholdAutomationService({
    state,
    save: async () => {},
    getEnergyWeather: async () => ({
      spotPrices: {
        available: true,
        hours: [
          { hourDK: '2026-12-16T02:00:00', priceDkkPerKwh: 0.35 },
          { hourDK: '2026-12-16T03:00:00', priceDkkPerKwh: 0.45 },
          { hourDK: '2026-12-16T04:00:00', priceDkkPerKwh: 1.80 },
          { hourDK: '2026-12-16T05:00:00', priceDkkPerKwh: 2.10 },
        ],
      },
    }),
    lanAgentClient: {
      homeAction: async payload => {
        haCalls.push(payload);
        return { ok: true };
      },
    },
    securityAudit: { record: (ev, detail) => auditEvents.push({ ev, detail }) },
    now: () => new Date('2026-12-16T02:15:00+01:00'),
  });

  // Rule 1: autoExecute=true, avg 0.40 <= autoExecuteMaxDkk 0.50 -> auto-executed!
  await svc.upsertElspotRule({
    id: 'ev-night',
    name: 'Elbil-lader',
    durationHours: 2,
    kwhEstimate: 10,
    maxPriceDkk: 1.0,
    haEntityId: 'switch.ev_charger',
    haService: 'turn_on',
    autoExecute: true,
    autoExecuteMaxDkk: 0.50,
  });

  // Rule 2: autoExecute=false -> remains pending HITL proposal
  await svc.upsertElspotRule({
    id: 'dishwasher-hitl',
    name: 'Opvaskemaskine',
    durationHours: 2,
    kwhEstimate: 1.2,
    maxPriceDkk: 1.0,
    haEntityId: 'switch.opvaskemaskine',
    haService: 'turn_on',
    autoExecute: false,
  });

  const normalized = normalizeElspotRule({ name: 'Test', autoExecute: true, autoExecuteMaxDkk: 0.45 });
  assert.equal(normalized.autoExecute, true);
  assert.equal(normalized.autoExecuteMaxDkk, 0.45);

  const res = await svc.evaluateElspotRules();
  assert.equal(res.ok, true);
  assert.equal(res.autoExecuted.length, 1);
  assert.equal(res.autoExecuted[0].entityId, 'switch.ev_charger');
  assert.equal(haCalls.length, 1);
  assert.equal(haCalls[0].entityId, 'switch.ev_charger');
  assert.ok(auditEvents.some(e => e.ev === 'elspot_ha_auto_executed'));

  const evProp = state.elspotProposals.find(p => p.ruleId === 'ev-night');
  const dishProp = state.elspotProposals.find(p => p.ruleId === 'dishwasher-hitl');
  assert.equal(evProp.status, 'executed');
  assert.equal(evProp.autoExecuted, true);
  assert.equal(dishProp.status, 'pending');
});

test('v9.1.0 Unified Morning & Evening Briefing synthesizes deadlines, DK2 Elspot, dinner, tasks, and finance', async () => {
  assert.equal(resolveBriefingMode('morning'), 'morning');
  assert.equal(resolveBriefingMode('evening'), 'evening');

  const briefing = await buildDailyBriefing({
    mode: 'morning',
    now: new Date('2026-12-16T07:30:00+01:00'),
    getDeadlines: () => [{ id: 'd1', title: 'Bilsyn', daysLeft: 3 }],
    getElspotStatus: async () => ({ cheapest2h: { label: '02:00–04:00', avgDkkPerKwh: 0.42 } }),
    getDinnerToday: () => ({ dish: 'Boller i karry', dayLabel: 'I aften' }),
    getOpenTasks: () => [{ id: 't1' }, { id: 't2' }],
    getPendingApprovalsCount: () => 1,
    getFinanceAlerts: () => [{ title: 'Netflix steget 20 kr.' }],
  });

  assert.equal(briefing.ok, true);
  assert.equal(briefing.mode, 'morning');
  assert.match(briefing.title, /^Morgenbriefing/);
  assert.equal(briefing.counts.urgentDeadlines, 1);
  assert.equal(briefing.counts.openTasks, 2);
  assert.equal(briefing.counts.pendingApprovals, 1);
  assert.equal(briefing.counts.financeAlerts, 1);
  assert.match(briefing.text, /Bilsyn/);
  assert.match(briefing.text, /0\.42 kr\/kWh/);
  assert.match(briefing.text, /Boller i karry/);
  assert.match(briefing.text, /Netflix steget/);
});
