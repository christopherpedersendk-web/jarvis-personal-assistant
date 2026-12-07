import test from 'node:test';
import assert from 'node:assert/strict';
import {
  discordVoiceMemoMetadata,
  voiceMemoMagic,
  downloadDiscordVoiceMemo,
} from '../discord-media-boundary.mjs';
import { createDiscordAudio } from '../discord-audio.mjs';
import { ProviderControl } from '../provider-control.mjs';
import { AutomationRulesService } from '../automation-rules.mjs';
import { McpRegistryService } from '../mcp-registry.mjs';

test('Discord voice-memo boundary validates OggS/Opus CDN attachments and rejects non-CDN or invalid magic bytes', async () => {
  const channelId = '123456789012345678';
  const id = '987654321098765432';
  const validUrl = `https://cdn.discordapp.com/attachments/${channelId}/${id}/voice-message.ogg`;
  const parsed = discordVoiceMemoMetadata([{
    id,
    filename: 'voice-message.ogg',
    content_type: 'audio/ogg; codecs=opus',
    size: 4096,
    duration_secs: 12.4,
    url: validUrl,
  }], channelId);
  assert.equal(parsed.voiceMemos.length, 1);
  assert.equal(parsed.voiceMemos[0].contentType, 'audio/ogg');

  // Non-Discord CDN URL is ignored
  const badCdn = discordVoiceMemoMetadata([{
    id,
    filename: 'voice-message.ogg',
    content_type: 'audio/ogg',
    size: 4096,
    url: 'https://evil.example/voice-message.ogg',
  }], channelId);
  assert.equal(badCdn.voiceMemos.length, 0);

  // Magic byte verification
  const oggBuf = Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.alloc(32)]);
  assert.equal(voiceMemoMagic(oggBuf, 'audio/ogg'), true);
  assert.equal(voiceMemoMagic(Buffer.from('NOT_AUDIO_DATA_HERE'), 'audio/ogg'), false);

  const downloaded = await downloadDiscordVoiceMemo(parsed.voiceMemos[0], {
    fetchResource: async () => ({ contentType: 'audio/ogg', buffer: oggBuf }),
  });
  assert.equal(downloaded.contentType, 'audio/ogg');
  assert.equal(downloaded.buffer.length, oggBuf.length);

  await assert.rejects(() => downloadDiscordVoiceMemo(parsed.voiceMemos[0], {
    fetchResource: async () => ({ contentType: 'audio/ogg', buffer: Buffer.from('FAKE_PAYLOAD_123456') }),
  }));
});

test('createDiscordAudio.transcribeAudioBuffer transcribes Ogg voice memos in Danish through ProviderControl', async () => {
  const state = {};
  const control = new ProviderControl({ state, transact: async (_k, fn) => fn(), save: async () => {} });
  let capturedUrl = '';
  const audio = createDiscordAudio({
    apiKey: 'test-key',
    control,
    fetcher: async url => {
      capturedUrl = url;
      return {
        ok: true,
        body: [Buffer.from(JSON.stringify({ text: 'Husk at købe havremælk og rugbrød' }))],
      };
    },
  });
  const oggBuf = Buffer.concat([Buffer.from('OggS', 'ascii'), Buffer.alloc(64)]);
  const text = await audio.transcribeAudioBuffer(oggBuf, { contentType: 'audio/ogg', filename: 'voice-message.ogg' });
  assert.equal(capturedUrl, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(text, 'Husk at købe havremælk og rugbrød');
});

test('DK2 energy-aware Home Assistant automation proposes ha_call_service via McpRegistryService without executing unapproved writes and blocks locks/alarms', async () => {
  const state = { automations: {}, mcpRegistry: {} };
  const inbox = [];
  const mcpRegistry = new McpRegistryService({
    state,
    save: async () => {},
    control: { isStopped: () => false },
  });
  const haServer = await mcpRegistry.addServer({ preset: 'ha-mcp', url: 'http://127.0.0.1:8123/mcp' });

  const automations = new AutomationRulesService({
    state,
    save: async () => {},
    control: { isStopped: () => false },
    mcpRegistry,
    secretary: { addInbox: async entry => inbox.push(entry) },
    energyWeatherClient: {
      getSpotPrices: async () => ({
        available: true,
        level: 'low',
        current: { priceDkkPerKwh: 0.35, hourDK: '02:00' },
        cheapestWindow: { startHourDK: '02:00', endHourDK: '04:00', avgDkkPerKwh: 0.31 },
      }),
    },
  });

  // Locks and alarms must be hard-rejected
  await assert.rejects(() => automations.createRule({
    name: 'Ulovlig lås',
    trigger: { type: 'dk2_price_below', maxDkkPerKwh: 0.5 },
    action: { type: 'ha_mcp_propose_service', domain: 'lock', service: 'unlock', entityId: 'lock.hoveddoer' },
  }));

  // Safe dishwasher rule creates pending approval (0 unapproved remote writes)
  const rule = await automations.createRule({
    name: 'Start opvaskemaskine ved billig strøm',
    trigger: { type: 'dk2_price_below', maxDkkPerKwh: 0.45 },
    action: {
      type: 'ha_mcp_propose_service',
      serverId: haServer.id,
      domain: 'switch',
      service: 'turn_on',
      entityId: 'switch.opvaskemaskine',
      channels: ['web'],
    },
  });

  const tickRes = await automations.tick(new Date('2026-12-07T01:05:00.000Z'));
  assert.equal(tickRes.fired.length, 1);
  assert.equal(tickRes.fired[0].ruleId, rule.id);
  assert.equal(tickRes.fired[0].result.status, 'pending_approval');
  assert.equal(mcpRegistry.snapshot().approvals.length, 1);
  assert.equal(mcpRegistry.snapshot().approvals[0].status, 'pending');
  assert.equal(inbox.length, 1);
  assert.match(inbox[0].text, /switch\.opvaskemaskine/);
});
