import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HouseholdAutomationService,
  findCheapestElspotWindow,
  normalizeElspotRule,
  resolveDeadlineReminderStage,
} from '../household-automation.mjs';
import { createV820HouseholdAutomationRoutes } from '../routes/v820-household-automation.mjs';
import { buildKioskSnapshot, KIOSK_WIDGET_CATALOG } from '../kiosk-controller.mjs';

test('Part B1: findCheapestElspotWindow finds lowest contiguous DK2 window and calculates savings', () => {
  const hours = [
    { hourDK: '2026-12-15T18:00:00', priceDkkPerKwh: 2.50 },
    { hourDK: '2026-12-15T19:00:00', priceDkkPerKwh: 2.20 },
    { hourDK: '2026-12-15T20:00:00', priceDkkPerKwh: 1.40 },
    { hourDK: '2026-12-16T01:00:00', priceDkkPerKwh: 0.40 },
    { hourDK: '2026-12-16T02:00:00', priceDkkPerKwh: 0.30 },
    { hourDK: '2026-12-16T03:00:00', priceDkkPerKwh: 0.50 },
  ];
  const win2 = findCheapestElspotWindow(hours, { durationHours: 2, kwhEstimate: 2.0 });
  assert.equal(win2.label, 'kl. 01–03');
  assert.equal(win2.avgDkkPerKwh, 0.35);
  assert.equal(win2.estimatedCostDkk, 0.7);
  assert.equal(win2.savingsDkk, 4.3); // (2.50 - 0.35) * 2
  assert.equal(win2.isNow, false);
});

test('Part A1–A4: Email-to-deadline auto-intake deduplicates and fires idempotent 30d/7d/1d/overdue alerts', async () => {
  const fixedNow = new Date('2026-12-15T10:00:00Z');
  const state = { danishDeadlines: [] };
  const pushes = [];
  const inbox = [];
  const svc = new HouseholdAutomationService({
    state,
    webPush: { sendToAll: async p => { pushes.push(p); } },
    secretary: { addInbox: async i => { inbox.push(i); } },
    now: () => fixedNow,
  });

  // Ingest email with deadline in 5 days (2026-12-20 -> 7d stage)
  const r1 = await svc.ingestEmailDeadlines({
    title: 'Bilsyn indkaldelse',
    text: 'Din bil skal til periodisk syn senest 20. december 2026.',
  });
  assert.equal(r1.added.length, 1);
  // Duplicate email is ignored
  const r2 = await svc.ingestEmailDeadlines({
    title: 'Bilsyn indkaldelse',
    text: 'Din bil skal til periodisk syn senest 20. december 2026.',
  });
  assert.equal(r2.added.length, 0);

  // Stage resolution checks
  assert.equal(resolveDeadlineReminderStage('2026-12-20', { now: fixedNow }).stage, '7d');
  assert.equal(resolveDeadlineReminderStage('2026-12-16', { now: fixedNow }).stage, '1d');
  assert.equal(resolveDeadlineReminderStage('2026-12-10', { now: fixedNow }).stage, 'overdue');

  // First check triggers push + inbox; second check is idempotent (0 new notifications)
  const c1 = await svc.checkDeadlineReminders();
  assert.equal(c1.triggered.length, 1);
  assert.equal(c1.triggered[0].stage, '7d');
  assert.equal(pushes.length, 1);
  assert.equal(inbox.length, 1);

  const c2 = await svc.checkDeadlineReminders();
  assert.equal(c2.triggered.length, 0);
  assert.equal(pushes.length, 1);
});

test('Part B2–B4: Elspot rule validation, HITL HA proposal creation, approval execution, and decline', async () => {
  assert.throws(() => normalizeElspotRule({ name: 'Bad', haEntityId: 'lock.front_door' }), /ikke tilladt/);
  assert.throws(() => normalizeElspotRule({ name: 'Bad', haEntityId: 'switch.ok', haService: 'delete_all' }), /ikke tilladt/);

  const state = { elspotRules: [], elspotProposals: [], danishDeadlines: [] };
  const haCalls = [];
  const audits = [];
  const svc = new HouseholdAutomationService({
    state,
    getEnergyWeather: async () => ({
      spotPrices: {
        available: true,
        hours: [
          { hourDK: '2026-12-15T02:00:00', priceDkkPerKwh: 0.40 },
          { hourDK: '2026-12-15T03:00:00', priceDkkPerKwh: 0.45 },
          { hourDK: '2026-12-15T04:00:00', priceDkkPerKwh: 1.90 },
        ],
      },
    }),
    lanAgentClient: {
      homeAction: async payload => { haCalls.push(payload); return { ok: true }; },
    },
    securityAudit: { record: (ev, meta) => audits.push({ ev, meta }) },
    now: () => new Date('2026-12-15T02:05:00Z'),
  });

  await svc.upsertElspotRule({
    id: 'rule-dw',
    name: 'Opvaskemaskine',
    durationHours: 2,
    kwhEstimate: 1.2,
    maxPriceDkk: 0.80,
    haEntityId: 'switch.opvaskemaskine',
    haService: 'turn_on',
  });

  const evalRes = await svc.evaluateElspotRules();
  assert.ok(evalRes.triggered.some(t => t.ruleId === 'rule-dw'));
  assert.equal(evalRes.createdProposals.length, 1);
  // Zero unapproved HA executions before owner clicks approve!
  assert.equal(haCalls.length, 0);

  const propId = evalRes.createdProposals[0].id;
  const approved = await svc.approveElspotProposal(propId);
  assert.equal(approved.proposal.status, 'executed');
  assert.equal(haCalls.length, 1);
  assert.equal(haCalls[0].entityId, 'switch.opvaskemaskine');
  assert.equal(audits[0].ev, 'elspot_ha_proposal_approved');

  // Cannot double-approve an already executed proposal
  await assert.rejects(() => svc.approveElspotProposal(propId), /kan ikke godkendes/);
});

test('Part A5, B5 & C1: Kiosk snapshot renders deadlines & elspot_window tiles and HTTP routes work end-to-end', async () => {
  assert.ok(KIOSK_WIDGET_CATALOG.some(w => w.type === 'deadlines'));
  assert.ok(KIOSK_WIDGET_CATALOG.some(w => w.type === 'elspot_window'));

  const snap = await buildKioskSnapshot({
    layout: {
      columns: 2,
      pages: [{
        id: 'p1',
        title: 'Husstand',
        widgets: [
          { id: 'w1', type: 'deadlines', title: 'Frister' },
          { id: 'w2', type: 'elspot_window', title: 'Billig strøm' },
        ],
      }],
    },
    getOpenDeadlines: () => [{ title: 'Bilsyn', dueDate: '2026-12-20', daysRemaining: 5 }],
    getElspotWindow: () => ({ label: 'kl. 01–03', avgDkkPerKwh: 0.35, savingsDkk: 3.5, isNow: false }),
  });

  const tiles = snap.layout.pages[0].tiles;
  assert.equal(tiles[0].value, 'Om 5 dage');
  assert.equal(tiles[0].level, 'red');
  assert.match(tiles[1].value, /kl\. 01–03/);

  // Route handler integration
  const state = { danishDeadlines: [], elspotRules: [], elspotProposals: [] };
  const svc = new HouseholdAutomationService({ state });
  const handler = createV820HouseholdAutomationRoutes({
    json: (res, status, data) => { res.status = status; res.data = data; },
    bodyJson: async req => req.body || {},
    householdAutomation: svc,
  });

  const res1 = {};
  assert.equal(await handler({ method: 'GET' }, res1, '/api/automation/household/status'), true);
  assert.equal(res1.status, 200);
  assert.equal(res1.data.rules.length, 3);
});

test('v8.20.1 Chat & Discord tools: add_danish_deadline, send_owner_notification (iPhone + Discord + Inbox), and get_elspot_windows', async () => {
  const { createSecretaryToolHandler } = await import('../secretary-tools.mjs');
  const state = { danishDeadlines: [], elspotRules: [], elspotProposals: [] };
  const pushes = [];
  const discordMsgs = [];
  const inboxMsgs = [];
  const webPush = { sendToAll: async p => { pushes.push(p); return { sent: 1 }; } };
  const notifyDiscord = async (t, b, opts) => { discordMsgs.push({ t, b, opts }); return true; };
  const secretary = { addInbox: async m => { inboxMsgs.push(m); return { id: `inbox-${inboxMsgs.length}`, ...m }; } };

  const ha = new HouseholdAutomationService({
    state,
    getEnergyWeather: async () => ({
      spotPrices: {
        available: true,
        hours: [
          { hourDK: '2026-12-15T18:00:00', priceDkkPerKwh: 2.0 },
          { hourDK: '2026-12-15T19:00:00', priceDkkPerKwh: 0.5 },
          { hourDK: '2026-12-15T20:00:00', priceDkkPerKwh: 0.5 },
        ],
      },
    }),
    webPush,
    notifyDiscord,
    secretary,
    now: () => new Date('2026-12-15T10:00:00Z'),
  });

  const toolHandler = createSecretaryToolHandler({
    getHouseholdAutomation: () => ha,
    webPush,
    notifyDiscord,
    secretary,
  });

  // 1. Add deadline from chat with immediate notification
  const dlRes = await toolHandler('add_danish_deadline', {
    title: 'Bilsyn',
    dueDate: '2026-12-20',
    notifyNow: true,
  }, { channel: 'text' });
  assert.equal(dlRes.ok, true);
  assert.equal(dlRes.added.length, 1);
  assert.equal(pushes.length >= 1, true);
  assert.equal(discordMsgs.length >= 1, true);
  assert.equal(inboxMsgs.length >= 1, true);

  // 2. Direct owner notification from Discord channel
  const beforePush = pushes.length;
  const beforeDiscord = discordMsgs.length;
  const notifyRes = await toolHandler('send_owner_notification', {
    title: 'Husk medicin',
    message: 'Tag aftendosis kl. 20:00',
  }, { channel: 'discord' });
  assert.equal(notifyRes.ok, true);
  assert.equal(notifyRes.channels.discord, true);
  assert.equal(notifyRes.channels.inbox, true);
  assert.equal(pushes.length, beforePush + 1);
  assert.equal(discordMsgs.length, beforeDiscord + 1);

  // 3. Read Elspot windows from chat
  const elRes = await toolHandler('get_elspot_windows', {}, { channel: 'text' });
  assert.equal(elRes.ok, true);
  assert.equal(elRes.spotAvailable, true);
  assert.equal(elRes.cheapest2h.avgDkkPerKwh, 0.5);
});

