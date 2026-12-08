import test from 'node:test';
import assert from 'node:assert/strict';
import { createOllamaClient } from '../ollama-client.mjs';
import {
  evaluateChatPrivacy,
  runLocalPrivateChat,
  screenDocumentMatches,
  screenReceiptMatches,
} from '../local-privacy-router.mjs';

test('v8.6.0 evaluateChatPrivacy detects explicit !privat/toggle and automatic CPR/IBAN/card/OTP sensitivity', () => {
  const ollamaOn = createOllamaClient({ env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434' } });
  const ollamaOff = createOllamaClient({ env: {} });

  // Explicit !privat prefix
  const p1 = evaluateChatPrivacy('!privat Hvad koster vores forsikring?', { ollamaClient: ollamaOn });
  assert.equal(p1.forcedLocal, true);
  assert.equal(p1.shouldRouteLocal, true);
  assert.equal(p1.cleanPrompt, 'Hvad koster vores forsikring?');

  // Explicit UI toggle
  const p2 = evaluateChatPrivacy('Opsummér dagens møde', { explicitPrivate: true, ollamaClient: ollamaOff });
  assert.equal(p2.forcedLocal, true);
  assert.equal(p2.shouldRouteLocal, true);

  // Automatic PII detection -> routes local when Ollama is configured
  const p3 = evaluateChatPrivacy('Mit CPR er 010203-4567 og IBAN DK5000400440116243.', { ollamaClient: ollamaOn });
  assert.equal(p3.autoDetectedSensitive, true);
  assert.equal(p3.shouldRouteLocal, true);
  assert.equal(p3.redactedPrompt.includes('010203-4567'), false);
  assert.equal(p3.redactedPrompt.includes('DK5000400440116243'), false);

  // Automatic PII detection when Ollama is OFF -> does NOT route local, but scrubs PII before cloud fallback
  const p4 = evaluateChatPrivacy('Engangskode er 918273', { ollamaClient: ollamaOff });
  assert.equal(p4.autoDetectedSensitive, true);
  assert.equal(p4.shouldRouteLocal, false);
  assert.equal(p4.redactedPrompt.includes('918273'), false);
  assert.match(p4.redactedPrompt, /\[ENGANGSKODE skjult\]/);
});

test('v8.6.0 runLocalPrivateChat fails closed without Ollama and answers 100% locally with PersonalKnowledge & DocumentVault context', async () => {
  const ollamaOff = createOllamaClient({ env: {} });
  await assert.rejects(
    () => runLocalPrivateChat({ message: 'Fortroligt spørgsmål', ollamaClient: ollamaOff }),
    err => err.code === 'LOCAL_PRIVACY_UNAVAILABLE' && err.status === 503,
  );

  const promptsSent = [];
  const ollamaOn = createOllamaClient({
    env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'qwen2.5:7b' },
    fetcher: async (_url, init) => {
      promptsSent.push(JSON.parse(init.body).prompt);
      return {
        ok: true,
        status: 200,
        json: async () => ({ response: 'Din rejseforsikring dækker op til 60 dage i Europa.' }),
      };
    },
  });

  const out = await runLocalPrivateChat({
    message: '!privat Hvad dækker vores forsikring for CPR 010203-4567?',
    ollamaClient: ollamaOn,
    knowledge: { retrieve: async () => ({ matches: [{ label: 'Præference', text: 'Rejser ofte til Norge.' }] }) },
    documentVault: { search: () => ({ matches: [{ title: 'Rejseforsikring 2026', excerpt: 'Dækker op til 60 dage i Europa.' }] }) },
  });

  assert.match(out.answer, /\[Privat lokal · qwen2\.5:7b\]/);
  assert.match(out.answer, /60 dage i Europa/);
  assert.equal(out.redactedUserMessage.includes('010203-4567'), false, 'CPR must be scrubbed before saving to history');
  assert.match(promptsSent[0], /Rejseforsikring 2026/);
});

test('v8.6.0 screenDocumentMatches & screenReceiptMatches protect confidential documents and receipts before cloud chat', async () => {
  const ollamaOff = createOllamaClient({ env: {} });
  const docSearch = {
    matches: [
      {
        title: 'Lønseddel december',
        excerpt: 'RAW_PAYSLIP CPR 010203-4567 konto DK5000400440116243.',
      },
    ],
  };

  // local_only without Ollama fails closed (503)
  await assert.rejects(
    () => screenDocumentMatches(docSearch, { mode: 'local_only', ollamaClient: ollamaOff }),
    err => err.status === 503,
  );

  // local_screened without Ollama withholds confidential document excerpt
  const screenedNoOllama = await screenDocumentMatches(docSearch, { mode: 'local_screened', ollamaClient: ollamaOff });
  assert.equal(screenedNoOllama.matches[0].privacy.bodyWithheldFromCloud, true);
  assert.equal(screenedNoOllama.matches[0].excerpt.includes('RAW_PAYSLIP'), false);
  assert.equal(screenedNoOllama.matches[0].excerpt.includes('010203-4567'), false);

  // local_only WITH Ollama summarizes locally without leaking raw body or CPR
  const ollamaOn = createOllamaClient({
    env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'llama3.2:3b' },
    fetcher: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ response: 'Lønseddel for december registreret.' }),
    }),
  });
  const screenedOllama = await screenDocumentMatches(docSearch, { mode: 'local_only', ollamaClient: ollamaOn });
  assert.equal(screenedOllama.matches[0].privacy.ollamaUsed, true);
  assert.equal(screenedOllama.matches[0].excerpt.includes('RAW_PAYSLIP'), false);
  assert.match(screenedOllama.matches[0].excerpt, /Lønseddel for december/);

  // Receipt screening scrubs payment card & IBAN
  const rec = screenReceiptMatches({
    receipts: [{ itemTitle: 'TV', notes: 'Betalt med kort 4532 1234 5678 9012, konto DK5000400440116243' }],
  });
  assert.equal(rec.receipts[0].notes.includes('4532 1234 5678 9012'), false);
  assert.equal(rec.receipts[0].notes.includes('DK5000400440116243'), false);
  assert.match(rec.receipts[0].notes, /\[KORTNR skjult\]/);
});
