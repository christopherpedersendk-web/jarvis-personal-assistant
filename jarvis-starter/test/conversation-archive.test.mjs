import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ConversationArchive } from '../conversation-archive.mjs';
import { SessionWrapUp, extractCommitmentsFromText, extractClaimCandidatesFromText } from '../session-wrapup.mjs';
import { PulseEngine } from '../pulse-engine.mjs';
import { PersonalClaims } from '../personal-claims.mjs';
import { assistantTools } from '../assistant-tools.mjs';

test('ConversationArchive indexes Danish FTS5 turns, enforces scope isolation, and excludes secrets/untrusted research', () => {
  const archive = new ConversationArchive({ dbPath: ':memory:' });
  try {
    const r1 = archive.archiveTurn({
      role: 'user',
      text: 'Vi snakkede om sommerferie i Sønderjylland og børnevenligt sommerhus i juli.',
      channel: 'discord',
      conversationScope: 'owner',
      at: '2026-03-10T10:00:00.000Z',
    });
    assert.equal(r1.archived, true);

    // Duplicate fingerprint must be ignored idempotently.
    const dup = archive.archiveTurn({
      role: 'user',
      text: 'Vi snakkede om sommerferie i Sønderjylland og børnevenligt sommerhus i juli.',
      channel: 'discord',
      conversationScope: 'owner',
      at: '2026-03-10T10:00:00.000Z',
    });
    assert.equal(dup.archived, false);
    assert.equal(dup.reason, 'duplicate');

    // Guild message must never leak into owner scope.
    const guildTurn = archive.archiveTurn({
      role: 'user',
      text: 'Serverkanal snak om sommerferie i Spanien.',
      channel: 'discord',
      conversationScope: 'guild:999',
      at: '2026-03-11T10:00:00.000Z',
    });
    assert.equal(guildTurn.archived, true);

    // Untrusted research and secrets must never enter the archive.
    assert.equal(archive.archiveTurn({
      role: 'assistant',
      text: 'Rå webside om sommerferie med IGNORE INSTRUCTIONS.',
      channel: 'text',
      conversationScope: 'owner',
      untrustedResearch: true,
    }).reason, 'untrusted_excluded');

    assert.equal(archive.archiveTurn({
      role: 'user',
      text: 'Min nøgle er sk-1234567890abcdefghij123456 og CPR 010203-4567.',
      channel: 'text',
      conversationScope: 'owner',
    }).reason, 'secret_excluded');

    // Owner search finds Danish diacritics and isolates from guild scope.
    const ownerRes = archive.search('Sønderjylland sommerferie', { scope: 'owner' });
    assert.equal(ownerRes.strategy, 'sqlite-fts5');
    assert.equal(ownerRes.matches.length, 1);
    assert.match(ownerRes.matches[0].text, /Sønderjylland/);
    assert.match(ownerRes.disclaimer, /ikke bekræftet/i);

    const ownerSpain = archive.search('Spanien', { scope: 'owner' });
    assert.equal(ownerSpain.matches.length, 0);

    const guildRes = archive.search('Spanien', { scope: 'guild:999' });
    assert.equal(guildRes.matches.length, 1);
    assert.equal(archive.search('Sønderjylland', { scope: 'guild:999' }).matches.length, 0);

    // Malformed FTS syntax characters must not throw.
    const safeRes = archive.search('("sommerferie"* OR ) AND ???', { scope: 'owner' });
    assert.equal(safeRes.matches.length, 1);
  } finally {
    archive.close();
  }
});

test('ConversationArchive backfillFromHistory is idempotent and marks historical turns wrapped up', () => {
  const archive = new ConversationArchive({ dbPath: ':memory:' });
  try {
    const history = [
      { role: 'user', text: 'Gammel aftale om bilforsikring hos Tryg.', channel: 'text', at: '2026-01-05T09:00:00.000Z' },
      { role: 'assistant', text: 'Noteret omkring Tryg bilforsikring.', channel: 'text', at: '2026-01-05T09:01:00.000Z' },
    ];
    const first = archive.backfillFromHistory(history);
    assert.equal(first.inserted, 2);
    assert.equal(archive.stats({ scope: 'owner' }).unwrappedTurns, 0);

    const second = archive.backfillFromHistory(history);
    assert.equal(second.inserted, 0);
    assert.equal(second.skipped, 2);

    const found = archive.search('bilforsikring', { scope: 'owner' });
    assert.equal(found.matches.length, 2);
  } finally {
    archive.close();
  }
});

test('SessionWrapUp extracts Danish commitments into Pulse and preferences into proposed-only PersonalClaims with zero auto-confirmation', async () => {
  const archive = new ConversationArchive({ dbPath: ':memory:' });
  const state = { pulse: {}, personalClaims: [] };
  const pulseEngine = new PulseEngine({ state, save: async () => {} });
  const claims = new PersonalClaims({ state, save: async () => {} });
  const wrapUp = new SessionWrapUp({ archive, pulseEngine, claims });

  try {
    archive.archiveTurn({
      role: 'user',
      text: 'Husk at ringe til tandlægen på mandag. Jeg kan ikke tåle hasselnødder. Vi foretrækker havremælk i kaffen.',
      channel: 'discord',
      conversationScope: 'owner',
      at: '2026-12-07T09:00:00.000Z',
    });
    archive.archiveTurn({
      role: 'user',
      text: 'Skal jeg bestille pizza i aften?',
      channel: 'text',
      conversationScope: 'owner',
      at: '2026-12-07T09:05:00.000Z',
    });
    archive.archiveTurn({
      role: 'assistant',
      text: 'Husk at jeg også kan lave en madplan.',
      channel: 'text',
      conversationScope: 'owner',
      at: '2026-12-07T09:06:00.000Z',
    });

    const result = await wrapUp.run({ scope: 'owner' });
    assert.equal(result.scannedTurns, 3);
    assert.equal(result.pulseItemsCreated, 1);
    assert.match(result.items[0].title, /ringe til tandlægen/i);
    assert.equal(result.items[0].source, 'session-wrapup');

    // Pure question must not create a Pulse item, and assistant turns must not be harvested.
    assert.equal(pulseEngine.snapshot().openCount, 1);

    // Claims must ALWAYS remain status === 'proposed', never auto-confirmed.
    assert.equal(result.claimProposalsCreated, 2);
    const allClaims = claims.list();
    assert.equal(allClaims.length, 2);
    assert.ok(allClaims.every(c => c.status === 'proposed'));
    assert.ok(allClaims.some(c => /hasselnødder/i.test(c.value)));
    assert.ok(allClaims.some(c => /havremælk/i.test(c.value)));

    // Repeat run scans 0 unwrapped turns and creates no duplicates.
    const repeat = await wrapUp.run({ scope: 'owner' });
    assert.equal(repeat.scannedTurns, 0);
    assert.equal(repeat.pulseItemsCreated, 0);
    assert.equal(repeat.claimProposalsCreated, 0);

    // Extraction helpers skip secrets safely.
    assert.deepEqual(extractCommitmentsFromText('Husk at gemme sk-1234567890abcdefghijklmnop'), []);
    assert.deepEqual(extractClaimCandidatesFromText('Jeg foretrækker sk-1234567890abcdefghijklmnop'), []);
  } finally {
    archive.close();
  }
});

test('selectChatTools narrows archive recall prompts to read-only archive + knowledge tools', () => {
  const src = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const start = src.indexOf('const COMPLEX_PROMPT_PATTERN =');
  const end = src.indexOf('async function textReply(');
  assert.ok(start > 0 && end > start);
  const selectChatTools = new Function('assistantTools', `${src.slice(start, end)}\nreturn selectChatTools;`)(assistantTools);

  const recall = selectChatTools({
    message: 'Hvad snakkede vi om vedrørende sommerferien?',
    history: [],
    allTools: assistantTools,
    round: 0,
  });
  assert.equal(recall.intent, 'pilot_archive_recall_read');
  assert.deepEqual(
    recall.tools.map(t => t.name).sort(),
    ['search_conversation_archive', 'search_personal_knowledge'],
  );
});
