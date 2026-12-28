import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEnergyWeatherClient,
  summarizeSpotPrices,
  summarizeWeather,
} from '../energy-weather.mjs';
import {
  DiscordGateway,
  buildApprovalComponents,
  parseApprovalInteraction,
} from '../discord-gateway.mjs';
import { createDailyBriefingExtras } from '../proactive-monitors.mjs';
import { validateAssistantTool } from '../assistant-tools.mjs';

test('computes DK2 electricity cheapest 3h window, traffic-light level, and DMI rain/commute advice', async () => {
  validateAssistantTool('get_energy_and_weather', {});

  const now = new Date('2026-12-02T07:00:00.000Z');
  const client = createEnergyWeatherClient({
    now: () => now,
    fetcher: async url => {
      if (String(url).includes('energidataservice.dk')) {
        return Response.json({
          records: [
            { HourDK: '2026-12-02T08:00:00', HourUTC: '2026-12-02T07:00:00', SpotPriceDKK: 1650 },
            { HourDK: '2026-12-02T09:00:00', HourUTC: '2026-12-02T08:00:00', SpotPriceDKK: 1200 },
            { HourDK: '2026-12-02T10:00:00', HourUTC: '2026-12-02T09:00:00', SpotPriceDKK: 450 },
            { HourDK: '2026-12-02T11:00:00', HourUTC: '2026-12-02T10:00:00', SpotPriceDKK: 350 },
            { HourDK: '2026-12-02T12:00:00', HourUTC: '2026-12-02T11:00:00', SpotPriceDKK: 400 },
          ],
        });
      }
      if (String(url).includes('open-meteo.com')) {
        return Response.json({
          current: { temperature_2m: 6.4, precipitation: 0.2, wind_speed_10m: 5.5, weather_code: 61 },
          hourly: {
            time: ['2026-12-02T08:00', '2026-12-02T09:00', '2026-12-02T10:00'],
            temperature_2m: [6.0, 7.2, 8.1],
            precipitation: [1.5, 2.1, 0.4],
            wind_speed_10m: [5.5, 6.0, 4.8],
          },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  const snapshot = await client.getSnapshot();
  assert.equal(snapshot.area, 'DK2');
  assert.equal(snapshot.spotPrices.available, true);
  assert.equal(snapshot.spotPrices.level, 'red');
  assert.equal(snapshot.spotPrices.current.priceDkkPerKwh, 1.65);
  assert.equal(snapshot.spotPrices.cheapestWindow.startHourDK, '2026-12-02T10:00:00');
  assert.equal(snapshot.spotPrices.cheapestWindow.avgDkkPerKwh, 0.4);

  assert.equal(snapshot.weather.available, true);
  assert.equal(snapshot.weather.model, 'DMI HARMONIE');
  assert.equal(snapshot.weather.current.condition, 'Let regn');
  assert.equal(snapshot.weather.next24h.totalPrecipMm, 4);
  assert.match(snapshot.weather.commuteAdvice, /Regn i vente/);

  // Daily briefing extras include both weather and DK2 spot price
  const extras = await createDailyBriefingExtras({ energyWeatherClient: client })('daily');
  assert.equal(extras.length, 2);
  assert.match(extras[0].title, /Vejr \(DMI HARMONIE\)/);
  assert.match(extras[1].title, /Elpris DK2/);
  assert.match(extras[1].detail, /Billigste 3t: kl\. 10:00/);
});

test('handles empty payloads safely in summarizeSpotPrices and summarizeWeather', () => {
  assert.equal(summarizeSpotPrices([]).available, false);
  assert.equal(summarizeWeather({}).available, false);
});

test('Discord approval buttons enforce owner-only authorization and update message with disabled buttons', async () => {
  const approvalId = '11111111-2222-4333-8444-555555555555';
  const config = { userId: '123456789012345678', guildId: '987654321098765432', token: 'bot-secret-token' };

  const rows = buildApprovalComponents({ id: approvalId, url: 'https://www.proshop.dk/p/123' });
  assert.equal(rows[0].components.length, 3);
  assert.equal(rows[0].components[0].custom_id, `jarvis:approval:approve:${approvalId}`);
  assert.equal(rows[0].components[1].custom_id, `jarvis:approval:reject:${approvalId}`);
  assert.equal(rows[0].components[2].url, 'https://www.proshop.dk/p/123');

  // Stranger click is rejected
  const strangerParsed = parseApprovalInteraction({
    id: '222222222222222222',
    token: 'int-tok-1',
    type: 3,
    user: { id: '999999999999999999' },
    data: { custom_id: `jarvis:approval:approve:${approvalId}` },
  }, config);
  assert.equal(strangerParsed.ok, false);
  assert.equal(strangerParsed.reason, 'user');

  const callbacks = [];
  const decisions = [];
  const gateway = new DiscordGateway({
    onMessage: async () => '',
    getReceipt: id => decisions.some(d => id === `approval:${d.approvalId}`) ? { id, stage: "approved", result: "Godkendt uden udførelse" } : null,
    onInteraction: async payload => {
      decisions.push(payload);
      return { id: payload.approvalId, title: 'Gave til Anna', url: 'https://www.proshop.dk/p/123' };
    },
    fetcher: async (url, init) => {
      callbacks.push({ url: String(url), body: JSON.parse(init.body) });
      if (String(url).endsWith('/users/@me/channels')) {
        return Response.json({ id: '333333333333333333' });
      }
      return Response.json({ ok: true });
    },
  });
  gateway.status = 'connected';
  gateway.config = config;
  gateway.generation = 1;

  // Send approval card via DM
  const sent = await gateway.notifyOwnerApproval({
    id: approvalId,
    title: 'Gave til Anna',
    description: 'LEGO Botanicals (450 kr.)',
    url: 'https://www.proshop.dk/p/123',
  });
  assert.equal(sent, true);
  assert.equal(callbacks[1].body.components[0].components.length, 3);

  // Stranger clicks button -> ephemeral unauthorized, no decision recorded
  await gateway.handleInteraction({
    id: '444444444444444444',
    token: 'stranger-tok',
    type: 3,
    user: { id: '999999999999999999' },
    data: { custom_id: `jarvis:approval:approve:${approvalId}` },
  }, 1);
  assert.equal(decisions.length, 0);
  assert.equal(callbacks[2].body.type, 4);
  assert.equal(callbacks[2].body.data.flags, 64);

  // Owner clicks Approve -> decision recorded + message updated (type 7) with disabled buttons
  const handled = await gateway.handleInteraction({
    id: '555555555555555555',
    token: 'owner-tok',
    type: 3,
    user: { id: config.userId },
    message: { content: '**JARVIS · Afventer din godkendelse**' },
    data: { custom_id: `jarvis:approval:approve:${approvalId}` },
  }, 1);
  assert.equal(handled, true);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].decision, 'approve');
  assert.equal(decisions[0].approvalId, approvalId);
  assert.equal(callbacks[3].body.type, 7);
  assert.match(callbacks[3].body.data.content, /Godkendt uden udførelse/);
  assert.ok(callbacks[3].body.data.content.includes('approval:' + approvalId));
  assert.equal(callbacks[3].body.data.components[0].components[0].disabled, true);
  assert.equal(callbacks[3].body.data.components[0].components[1].disabled, true);
});

test('Discord never confirms execution or approval when a receipt is missing', async () => {
  const replies = [];
  const gateway = new DiscordGateway({
    onMessage: async () => '',
    onInteraction: async () => ({}),
    getReceipt: () => undefined,
    fetcher: async (_, init) => { replies.push(JSON.parse(init.body)); return Response.json({ok:true}); },
  });
  gateway.config = {userId:'123456789012345678'};
  const id = '11111111-2222-4333-8444-555555555555';
  await gateway.handleInteraction({
    id:'555555555555555555', token:'fake', type:3, user:{id:gateway.config.userId},
    data:{custom_id:'jarvis:approval:approve:' + id},
  }, gateway.generation);
  const text = replies[0].data.content;
  assert.ok(text.includes('approval:' + id));
  assert.match(text, /Kontrollér udfaldet under Mine beslutninger/);
  assert.doesNotMatch(text, /Godkendt|Udført/);
});
