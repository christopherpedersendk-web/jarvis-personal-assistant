import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDiscordAudio, resolveSttProvider, isSttConfigured } from '../discord-audio.mjs';
import { PlaybookDraftsService } from '../playbook-drafts.mjs';
import { AutomationRulesService } from '../automation-rules.mjs';
import { createDailyBriefingExtras } from '../proactive-monitors.mjs';

function fakeControl() {
  return {
    current: () => ({ requestId: 'req-1' }),
    isStopped: () => false,
    reserve: async () => 'res-1',
    settle: async () => {},
    controlled: async fn => fn(new AbortController().signal),
  };
}

test('resolveSttProvider & createDiscordAudio support Groq, Gemini, and local Whisper (and reject remote SSRF LOCAL_STT_URL)', async () => {
  // Reject non-LAN LOCAL_STT_URL (SSRF guard)
  assert.equal(resolveSttProvider({ env: { LOCAL_STT_URL: 'https://evil.example/v1/audio/transcriptions' } }), null);
  assert.equal(isSttConfigured({ env: { LOCAL_STT_URL: 'http://169.254.169.254/latest' } }), false);

  // Accept localhost whisper.cpp server
  const localCfg = resolveSttProvider({ env: { LOCAL_STT_URL: 'http://127.0.0.1:8080/v1/audio/transcriptions' } });
  assert.equal(localCfg.provider, 'local');

  // Test Groq Whisper transcription
  const groqCalls = [];
  const groqAudio = createDiscordAudio({
    apiKey: '',
    control: fakeControl(),
    env: { GROQ_API_KEY: 'gsk_test_123', ASTINUS_STT_PROVIDER: 'groq' },
    fetcher: async (url, opts) => {
      groqCalls.push({ url, auth: opts.headers.Authorization });
      return new Response(JSON.stringify({ text: 'Husk mælk til i morgen' }), { status: 200 });
    },
  });
  assert.equal(groqAudio.sttProvider(), 'groq');
  const groqText = await groqAudio.transcribeAudioBuffer(Buffer.from('OggS12345678901234'), { contentType: 'audio/ogg' });
  assert.equal(groqText, 'Husk mælk til i morgen');
  assert.equal(groqCalls[0].url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(groqCalls[0].auth, 'Bearer gsk_test_123');

  // Test Gemini inline audio transcription
  const gemCalls = [];
  const gemAudio = createDiscordAudio({
    apiKey: '',
    control: fakeControl(),
    env: { GEMINI_API_KEY: 'gem_test_456', ASTINUS_STT_PROVIDER: 'gemini' },
    fetcher: async (url, opts) => {
      gemCalls.push({ url, key: opts.headers['x-goog-api-key'], body: JSON.parse(opts.body) });
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Tjek elprisen i aften' }] } }],
      }), { status: 200 });
    },
  });
  assert.equal(gemAudio.sttProvider(), 'gemini');
  const gemText = await gemAudio.transcribeAudioBuffer(Buffer.from('OggS12345678901234'), { contentType: 'audio/ogg' });
  assert.equal(gemText, 'Tjek elprisen i aften');
  assert.match(gemCalls[0].url, /generativelanguage\.googleapis\.com/);
  assert.equal(gemCalls[0].key, 'gem_test_456');
  assert.equal(gemCalls[0].body.contents[0].parts[1].inlineData.mimeType, 'audio/ogg');
});

test('PlaybookDraftsService.prepareExecution and AutomationRulesService run_playbook block drafts and run approved playbooks', async () => {
  const state = {};
  const pbSvc = new PlaybookDraftsService({ state });
  const draft = await pbSvc.proposeDraft({
    name: 'Fredagsrutine',
    description: 'Opsummer weekendens plan og indkøbsliste',
    triggers: ['fredag', 'weekend'],
    steps: ['Tjek kalender for weekenden', 'Tjek indkøbslisten'],
  });

  // Must refuse unapproved draft
  await assert.rejects(() => pbSvc.prepareExecution(draft.id), /Kun godkendte playbooks/);

  // Approve and execute via AutomationRulesService run_playbook
  await pbSvc.approve(draft.id);
  const executedPrompts = [];
  const inboxNotes = [];
  const autoSvc = new AutomationRulesService({
    state,
    playbookDrafts: pbSvc,
    secretary: { addInbox: async item => { inboxNotes.push(item); } },
    runPlaybookPrompt: async prompt => {
      executedPrompts.push(prompt);
      return 'Weekendplan klar: 2 aftaler og 5 varer på indkøbslisten.';
    },
  });

  const rule = await autoSvc.createRule({
    name: 'Fredagsrutine kl. 16',
    trigger: { type: 'schedule', time: '16:00', days: ['fri'] },
    action: { type: 'run_playbook', playbookId: draft.id, channels: ['web'] },
  });

  const runOut = await autoSvc.runRuleNow(rule.id);
  assert.equal(runOut.ok, true);
  assert.equal(runOut.result.action, 'run_playbook');
  assert.equal(executedPrompts.length, 1);
  assert.match(executedPrompts[0], /Fredagsrutine/);
  assert.equal(inboxNotes.length, 1);
  assert.equal(pbSvc.get(draft.id).runCount, 1);
});

test('createDailyBriefingExtras unifies pending email approvals, calendar proposals, and Pulse open loops into Chief-of-Staff digest', async () => {
  const buildExtras = createDailyBriefingExtras({
    lanAgentClient: null,
    rejseplanenClient: null,
    priceWatchService: null,
    emailAssistant: {
      status: () => ({
        sortBatches: [{ id: 'b1', status: 'pending', expired: false, moves: [{ uid: '1' }, { uid: '2' }] }],
        drafts: [{ id: 'd1', status: 'pending', expired: false }],
      }),
    },
    googleCalendar: {
      listProposals: () => [{ id: 'c1', status: 'pending', expired: false, summary: 'Tandlæge', start: '2026-12-10T09:00:00+01:00' }],
    },
    pulseEngine: {
      snapshot: () => ({
        items: [{ id: 'p1', status: 'active', priority: 'high', title: 'Ring til forsikring' }],
      }),
    },
  });

  const sections = await buildExtras('daily');
  const kinds = sections.map(s => s.source?.kind);
  assert.ok(kinds.includes('email-assistant'));
  assert.ok(kinds.includes('calendar-proposals'));
  assert.ok(kinds.includes('pulse'));
  assert.match(sections.find(s => s.source.kind === 'email-assistant').detail, /2 mails/);
  assert.match(sections.find(s => s.source.kind === 'calendar-proposals').detail, /Tandlæge/);
  assert.match(sections.find(s => s.source.kind === 'pulse').detail, /Ring til forsikring/);
});

test('Web UI wires spoken-reply toggle, 6-source Global Search, and Kør nu playbook execution cleanly', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const cmdJs = await readFile(new URL('../public/view-command.js', import.meta.url), 'utf8');
  const agentsJs = await readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8');

  assert.ok(html.includes('id="voice-speak-toggle"'));
  assert.match(cmdJs, /speechSynthesis/);
  assert.match(cmdJs, /voice-speak-toggle/);
  assert.match(appJs, /\/api\/documents\/search/);
  assert.match(appJs, /\/api\/archive\/search/);
  assert.match(appJs, /\/api\/playbooks/);
  assert.match(agentsJs, /\/run/);
});
