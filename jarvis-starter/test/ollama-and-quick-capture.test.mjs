import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaClient, validateOllamaUrl } from '../ollama-client.mjs';
import { QuickCaptureService, isQuickCaptureRequest, parseQuickCapture } from '../quick-capture.mjs';
import { OrganizerCore } from '../organizer-core.mjs';
import { SubscriptionTrackerService } from '../subscription-tracker.mjs';
import { TopicBriefingService } from '../topic-briefings.mjs';
import { validateAssistantTool } from '../assistant-tools.mjs';

test('Ollama client restricts URLs to localhost/LAN/Tailscale, summarizes locally, and falls back seamlessly', async () => {
  assert.throws(() => validateOllamaUrl('https://evil.example.com'), /localhost, LAN/);
  assert.equal(validateOllamaUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
  assert.equal(validateOllamaUrl('http://100.88.12.5:11434'), 'http://100.88.12.5:11434');

  let online = true;
  const client = createOllamaClient({
    env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'llama3.2:3b' },
    fetcher: async url => {
      if (!online) throw new Error('ECONNREFUSED');
      if (String(url).endsWith('/api/tags')) {
        return Response.json({ models: [{ name: 'llama3.2:3b' }] });
      }
      if (String(url).endsWith('/api/generate')) {
        return Response.json({ response: 'Kort dansk opsummering (https://example.dk/1)' });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  const h = await client.health();
  assert.equal(h.reachable, true);
  assert.equal(h.modelInstalled, true);

  const ok = await client.summarizeWithFallback({ prompt: 'Opsummér dette', fallback: () => 'fallback-text' });
  assert.equal(ok.provider, 'ollama');
  assert.match(ok.text, /Kort dansk opsummering/);

  // Works inside TopicBriefingService
  const state = { topicSubscriptions: [] };
  const topics = new TopicBriefingService({
    state,
    save: async () => {},
    transact: async (_k, fn) => fn(),
    summarizer: client,
    searchWeb: async () => ({ sources: [{ title: 'CVE-2026', url: 'https://example.dk/1' }] }),
  });
  await topics.subscribe({ topic: 'Sikkerhed', cadence: 'daily' });
  const digest = await topics.runDue({ kind: 'daily' });
  assert.match(digest[0].summary, /Kort dansk opsummering/);

  // When Ollama goes offline, falls back cleanly with zero error
  online = false;
  const fb = await client.summarizeWithFallback({ prompt: 'Opsummér dette', fallback: () => 'fallback-text' });
  assert.equal(fb.provider, 'fallback');
  assert.equal(fb.text, 'fallback-text');
});

test('QuickCaptureService splits Danish brain-dump into task, gift, shopping item, and subscription', async () => {
  validateAssistantTool('quick_capture_notes', { text: 'Husk tandlæge næste uge; køb mælk' });

  assert.equal(isQuickCaptureRequest('!fang Husk tandlæge næste uge'), true);
  assert.equal(isQuickCaptureRequest('!husk købe gave til Mads under 400 kr'), true);
  assert.equal(isQuickCaptureRequest('Hej JARVIS'), false);

  const now = () => new Date('2026-12-02T10:00:00Z');
  const parsed = parseQuickCapture(
    '!fang Husk at bestille tandlæge til næste uge; fødselsdagsgave til Mads under 400 kr; køb havremælk og kaffe; abonnement Netflix 149 kr fornyes 2026-12-20',
    { now: now() }
  );
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].kind, 'task');
  assert.equal(parsed[0].dueDate, '2026-12-09');
  assert.equal(parsed[1].kind, 'gift');
  assert.equal(parsed[1].budgetDkk, 400);
  assert.equal(parsed[2].kind, 'shopping');
  assert.equal(parsed[3].kind, 'subscription');
  assert.equal(parsed[3].amountDkk, 149);

  const state = { collections: [], subscriptions: [] };
  const save = async () => {};
  const transact = async (_k, fn) => fn();
  const organizer = new OrganizerCore({ state, save, now });
  const subscriptionTracker = new SubscriptionTrackerService({ state, save, transact, now });
  const tasksCreated = [];
  const personalTasks = {
    create: async input => {
      const task = { id: `task-${tasksCreated.length + 1}`, ...input };
      tasksCreated.push(task);
      return task;
    },
  };

  const quick = new QuickCaptureService({ organizer, personalTasks, subscriptionTracker, now });
  const res = await quick.capture(
    '!fang Husk at bestille tandlæge til næste uge; fødselsdagsgave til Mads under 400 kr; køb havremælk; abonnement Netflix 149 kr fornyes 2026-12-20',
    { sourceChannel: 'discord' }
  );

  assert.equal(res.count, 4);
  assert.equal(tasksCreated.length, 1);
  assert.equal(subscriptionTracker.list().length, 1);
  assert.equal(organizer.list().some(c => c.type === 'gifts'), true);
  assert.equal(organizer.list().some(c => c.type === 'shopping'), true);
});
