import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalSummary } from '../approval-summary.mjs';
import { createAssistantRoutes } from '../routes/assistant.mjs';
import { conversationHistory } from '../conversation-context.mjs';
import { runLocalPrivateChat } from '../local-privacy-router.mjs';

test('summary counts actionable items and omits expired decisions', () => {
  const item = { status: 'pending' };
  const expired = { ...item, expiresAt: '2021-01-01' };
  assert.deepEqual(approvalSummary({
    secretary: [item, expired], groceries: [item], development: [{ status: 'ready' }],
    email: { drafts: [item], sortBatches: [item, expired] },
    calendar: [{ ...item, expired: true }], energy: [expired, item],
  }), { secretary: 1, groceries: 1, development: 1, email: 2, calendar: 0, energy: 1, total: 6 });
});

test('both message paths bypass master dispatch for local requests', async () => {
  for (const path of ['/api/message', '/api/message/stream']) {
    for (const input of [{ privateLocal: true, message: '!web læs test' }, { message: '!lokal hej' }]) {
      const seen = [];
      const route = createAssistantRoutes({
        bodyJson: async () => input, json() {}, headers: v => v, redactSecrets: v => v, knownSecrets: () => [],
        handleMasterMessage: () => { seen.push('master'); },
        processTextMessage: (message, channel, scope, options) => { seen.push(options.privateLocal); return 'ok'; },
        logError: (msg, error) => { throw error; },
      });
      await route({ method: 'POST' }, { writeHead() {}, write() {}, end() {} }, path);
      assert.deepEqual(seen, [true]);
    }
  }
});

test('unavailable Ollama fails locally and prior local history stays isolated', async () => {
  await assert.rejects(runLocalPrivateChat({ message: 'test', ollamaClient: null }), { code: 'LOCAL_PRIVACY_UNAVAILABLE' });
  assert.deepEqual(conversationHistory([{ role: 'user', text: 'secret', privateLocal: true }], 'owner'), []);
});
