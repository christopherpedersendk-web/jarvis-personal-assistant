import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { ProactivePlanner } from '../proactive-planner.mjs';
import { validateAssistantTool, liveTools } from '../assistant-tools.mjs';
import {
  PriceWatchService,
  HomeHealthMonitor,
  createDailyBriefingExtras,
} from '../proactive-monitors.mjs';

async function createState(initial = {}) {
  const store = new DurableState({ initial, write: async () => {} });
  await store.initialize();
  return {
    state: store.state,
    save: () => store.save(),
    transact: (...args) => store.transact(...args),
  };
}

test('validates all live Discord/voice assistant tools and rejects unsafe domains', () => {
  assert.equal(liveTools.length, 76);
  validateAssistantTool('discover_capabilities', { includeDisabled: true });
  validateAssistantTool('list_skills', { layer: 'all', includeHistorical: true, includeDrafts: true });
  validateAssistantTool('get_skill', { id: 'password-breach-triage', source: 'bundled', version: '1.1.0' });
  validateAssistantTool('run_openclaw_skill', { skillId: 'openclaw-security-briefing', tool: 'web_search', query: 'CVE 2026', count: 3 });
  validateAssistantTool('list_pending_approvals', { kind: 'all', includeReceipts: true, limit: 10 });
  validateAssistantTool('list_connected_agents', {});
  validateAssistantTool('delegate_agent_task', { targetAgent: 'antigravity', title: 'Test', instructions: 'Kør test' });
  validateAssistantTool('run_agent_collaboration', { goal: 'Samlet plan', repo: 'owner/demo', steps: [{ agent: 'gemini', instructions: 'Research' }] });
  validateAssistantTool('propose_flow_media', { mode: 'video', prompt: 'Solopgang over havnen', aspectRatio: '16:9' });
  validateAssistantTool('get_agent_task_status', { limit: 5 });
  validateAssistantTool('github_hub_inspect', { action: 'issues', repo: 'owner/demo', state: 'open', limit: 10 });
  validateAssistantTool('github_hub_propose_issue', { repo: 'owner/demo', title: 'Ny opgave', body: 'Detaljer' });
  validateAssistantTool('github_hub_propose_comment', { repo: 'owner/demo', issueNumber: 42, body: 'Opdatering fra ASTINUS' });
  validateAssistantTool('import_external_agent_notes', { source: 'chatgpt', title: 'Noter', content: 'User: We decided to use zero runtime dependencies.' });
  validateAssistantTool('get_next_departures', { stopQuery: 'Emdrup St.', maxDepartures: 5 });
  validateAssistantTool('get_home_network_health', {});
  validateAssistantTool('control_home_device', { domain: 'media_player', service: 'media_pause', entityId: 'media_player.stue_sonos' });
  validateAssistantTool('watch_product_price', { url: 'https://www.proshop.dk/p/123', title: 'LEGO Set', targetPriceDkk: 599 });
  validateAssistantTool('list_price_watches', {});
  validateAssistantTool('remove_price_watch', { id: 'watch-1' });
  validateAssistantTool('get_morning_briefing_status', {});
  validateAssistantTool('configure_morning_briefing', { dailyEnabled: false, dailyTime: '07:15' });
  validateAssistantTool('get_pulse_status', {});
  validateAssistantTool('register_pulse_item', { title: 'Følg op på tilbud', priority: 'normal' });
  validateAssistantTool('update_pulse_context', { focus: 'Arbejde', energy: 'normal' });
  validateAssistantTool('configure_pulse', { enabled: true, web: true, discord: true });
  validateAssistantTool('list_grocery_offers', { store: 'bilkatogo', limit: 10 });
  validateAssistantTool('query_handle_mcp', { tool: 'list_delivery_slots', store: 'nemlig' });
  validateAssistantTool('search_conversation_archive', { query: 'sommerferie', limit: 6 });
  validateAssistantTool('run_session_wrap_up', { limit: 25 });
  validateAssistantTool('list_automation_rules', {});
  validateAssistantTool('create_automation_rule', { name: 'Billig strøm', triggerType: 'dk2_price_below', maxDkkPerKwh: 0.5, actionType: 'notify', message: 'Strømmen er billig nu' });
  validateAssistantTool('toggle_automation_rule', { id: 'rule-1', enabled: false });
  validateAssistantTool('delete_automation_rule', { id: 'rule-1' });
  validateAssistantTool('search_household_documents', { query: 'rejseforsikring', category: 'forsikring', limit: 5 });
  validateAssistantTool('list_household_documents', { category: 'manual' });
  validateAssistantTool('list_mcp_servers', {});
  validateAssistantTool('call_mcp_tool', { serverId: 'srv-1', toolName: 'get_states', argumentsJson: '{"domain":"light"}' });
  validateAssistantTool('propose_playbook_draft', { name: 'Fredagstjek', description: 'Ugentlig fredagsrutine', triggers: ['fredag', 'weekend'], steps: ['Tjek indkøbsliste', 'Tjek kalender'] });
  validateAssistantTool('list_playbooks', { status: 'draft' });
  validateAssistantTool('delegate_subagent_research', { title: 'Sammenlign elaftaler', prompt: 'Sammenlign aktuelle variable elaftaler i DK2 med kilder.', notify: true });
  validateAssistantTool('list_subagent_jobs', {});
  validateAssistantTool('search_emails', { account: 'personal', query: 'faktura', limit: 10 });
  validateAssistantTool('read_email', { account: 'personal', uid: '42' });
  validateAssistantTool('propose_email_sort', { account: 'personal', limit: 15 });
  validateAssistantTool('propose_email_send', { account: 'personal', to: 'test@example.dk', subject: 'Hej', body: 'Vi kommer kl. 18.' });
  validateAssistantTool('propose_calendar_event', { summary: 'Tandlæge', start: '2026-12-10T10:00:00+01:00', end: '2026-12-10T11:00:00+01:00' });

  // Must never allow unlocking doors or disarming alarms
  assert.throws(() => validateAssistantTool('control_home_device', {
    domain: 'lock',
    service: 'unlock',
    entityId: 'lock.front_door',
  }));
});

test('PriceWatchService validates URLs, detects target drops without duplicate alerts, and removes watches', async () => {
  const { state, save, transact } = await createState();
  const sent = [];
  let currentPrice = 799;

  const service = new PriceWatchService({
    state,
    save,
    transact,
    notify: async (title, text) => sent.push({ title, text }),
    checker: async ({ previousPriceDkk }) => ({
      priceDkk: currentPrice,
      dropped: previousPriceDkk !== null && currentPrice < previousPriceDkk,
    }),
  });

  await assert.rejects(service.add({ url: 'http://127.0.0.1:8080/item', title: 'Local' }), /HTTPS/);
  await assert.rejects(service.add({ url: 'https://192.168.1.10/item', title: 'Private' }), /lokale eller private/);

  const added = await service.add({
    url: 'https://www.proshop.dk/product/test-item',
    title: 'Sony WH-1000XM5',
    targetPriceDkk: 1999,
  });
  assert.equal(service.list().length, 1);

  // First check: 799 <= target 1999 -> should alert once
  const firstAlerts = await service.tick({ force: true });
  assert.equal(firstAlerts.length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /Prisfald/);
  assert.match(sent[0].text, /799 kr\./);

  // Second check at same price -> should NOT spam duplicate alert
  const secondAlerts = await service.tick({ force: true });
  assert.equal(secondAlerts.length, 0);
  assert.equal(sent.length, 1);

  // Further drop to 699 -> should alert again
  currentPrice = 699;
  const thirdAlerts = await service.tick({ force: true });
  assert.equal(thirdAlerts.length, 1);
  assert.equal(sent.length, 2);

  await service.remove(added.id);
  assert.equal(service.list().length, 0);
});

test('HomeHealthMonitor alerts once on green->red transition and notifies on red->green recovery', async () => {
  const { state, save, transact } = await createState();
  const sent = [];
  let co2Ppm = 650;

  const lanAgentClient = {
    status: () => ({ configured: true }),
    health: async () => ({ ok: true, hostname: 'jarvis-pi', cpuTempC: 48, memoryFreeMb: 2000, memoryTotalMb: 4096 }),
    piholeSummary: async () => ({ configured: true, summary: { queries: 1200, blocked: 216, percentBlocked: 18, uniqueClients: 12 } }),
    securityAlerts: async () => ({ immediate: [], reportChannel: [], briefingOnly: [] }),
    homeState: async () => ({
      configured: true,
      entities: [
        { entityId: 'sensor.stue_co2', friendlyName: 'Stue CO2', state: String(co2Ppm), deviceClass: 'carbon_dioxide', unit: 'ppm' },
      ],
    }),
  };

  const monitor = new HomeHealthMonitor({
    state,
    save,
    transact,
    lanAgentClient,
    notify: async (title, text) => sent.push({ title, text }),
  });

  // All green initially -> no alerts
  assert.deepEqual(await monitor.tick(), []);
  assert.equal(sent.length, 0);

  // CO2 spikes into red (>1500 ppm) -> 1 red alert
  co2Ppm = 1850;
  const redResult = await monitor.tick();
  assert.equal(redResult.length, 1);
  assert.equal(redResult[0].kind, 'red');
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /\[RØD\]/);

  // Stays red -> deduplicated, no second alert
  assert.deepEqual(await monitor.tick(), []);
  assert.equal(sent.length, 1);

  // Recovers to green -> 1 recovery notification
  co2Ppm = 620;
  const recResult = await monitor.tick();
  assert.equal(recResult.length, 1);
  assert.equal(recResult[0].kind, 'recovered');
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /\[GRØN\]/);
});

test('ProactivePlanner enriches daily briefing with transit, home health, and price-watch extras', async () => {
  const { state, save, transact } = await createState({
    settings: {
      discordAlertsEnabled: true,
      proactive: { dailyEnabled: true, weeklyEnabled: false, discordEnabled: true, dailyTime: '07:30', quietStart: '22:00', quietEnd: '07:00' },
    },
    inbox: [],
    proactiveDigests: [],
    priceWatches: [
      { id: 'w1', title: 'Philips Hue Bridge', targetPriceDkk: 400, lastPriceDkk: 349,
        lastObservationStatus: 'ok', lastCheckedAt: '2026-12-02T06:40:00Z', lastObservedAt: '2026-12-02T06:40:00Z' },
    ],
  });

  const organizer = { upcoming: () => [] };
  const delivered = [];
  const extras = createDailyBriefingExtras({
    now: () => new Date('2026-12-02T06:45:00.000Z'),
    rejseplanenClient: {
      status: () => ({ configured: true, defaultStopQuery: 'Emdrup St.' }),
      nextNear: async () => ({
        stops: [{ name: 'Emdrup St.' }],
        departures: [{ line: 'S-tog B', direction: 'Farum St.', effectiveTime: '07:42', delayMinutes: 2, cancelled: false }],
      }),
    },
    lanAgentClient: {
      status: () => ({ configured: true }),
      health: async () => ({ ok: true, pi: { tempC: 45, memUsedPct: 30, diskUsedPct: 20 } }),
      piholeSummary: async () => ({ status: 'enabled', queriesToday: 900, blockedPct: 15 }),
      securityAlerts: async () => ({ alerts: [] }),
      homeState: async () => ({ entities: [] }),
    },
    priceWatchService: { list: () => state.priceWatches },
  });

  const planner = new ProactivePlanner({
    state,
    organizer,
    save,
    transact,
    now: () => new Date('2026-12-02T06:45:00.000Z'), // 07:45 Europe/Copenhagen
    notify: async (title, text) => { delivered.push({ title, text }); return true; },
    extraSections: extras,
  });

  const sent = await planner.tick();
  assert.equal(sent.length, 1);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].text, /Emdrup St\./);
  assert.match(delivered[0].text, /S-tog B/);
  assert.match(delivered[0].text, /Hjem & Netværk/);
  assert.match(delivered[0].text, /Philips Hue Bridge: 349 kr\./);
});
