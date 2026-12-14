import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { parseImapList, detectMailboxLayout, resolveMailboxPath, classifyFolderSuggestion, EmailAssistantService } from '../email-client.mjs';

test('Dovecot-layout: "." delimiter + INBOX. prefix detected', () => {
  const listed = parseImapList('* LIST (\\HasNoChildren) "." "INBOX.Sent"\r\n* LIST (\\HasChildren) "." INBOX\r\n');
  const layout = detectMailboxLayout(listed, '* NAMESPACE (("INBOX." ".")) NIL NIL\r\n');
  assert.equal(layout.delimiter, '.');
  assert.equal(layout.prefix, 'INBOX.');
  assert.deepEqual(resolveMailboxPath('ASTINUS/Behandlet', layout), { path: 'INBOX.ASTINUS.Behandlet', exists: false });
  assert.equal(resolveMailboxPath('Sent', layout).exists, true);
});

test('Gmail-layout: "/" delimiter, top-level folders', () => {
  const listed = parseImapList('* LIST (\\HasNoChildren) "/" "Pakker"\r\n* LIST (\\HasNoChildren) "/" "[Gmail]/Sent Mail"\r\n');
  const layout = detectMailboxLayout(listed, '* NAMESPACE (("" "/")) NIL NIL\r\n');
  assert.equal(layout.prefix, '');
  assert.deepEqual(resolveMailboxPath('Pakker', layout), { path: 'Pakker', exists: true });
  assert.equal(resolveMailboxPath('ASTINUS/Behandlet', layout).path, 'ASTINUS/Behandlet');
});

test('Classification heuristics: List-Unsubscribe -> Nyhedsbreve; URL query & noreply ignored for Afventer svar', () => {
  assert.equal(
    classifyFolderSuggestion({ from: 'news@brand.dk', subject: 'Hej', body: 'Se mere', listUnsubscribe: '<mailto:unsub@brand.dk>' })?.folder,
    'Nyhedsbreve',
  );
  assert.equal(
    classifyFolderSuggestion({ from: 'no-reply@service.dk', subject: 'Opdatering?', body: 'Se https://service.dk/view?id=123' }),
    null,
  );
  assert.equal(
    classifyFolderSuggestion({ from: 'colleague@firma.dk', subject: 'Møde', body: 'Link: https://firma.dk/doc?ref=1' }),
    null,
  );
  assert.equal(
    classifyFolderSuggestion({ from: 'colleague@firma.dk', subject: 'Møde i morgen', body: 'Kan du kl. 10?' })?.folder,
    'Afventer svar',
  );
});

async function svc({ sortAllowed, calls, messages = null, applySort = null }) {
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  const defaultMsgs = [{ uid: '7', from: 'PostNord <info@postnord.dk>', subject: 'Din pakke er klar til afhentning', body: 'Pakkenummer 00370712345678901234' }];
  return new EmailAssistantService({
    state: store.state,
    save: () => store.save(),
    transact: (...a) => store.transact(...a),
    env: {
      JARVIS_IMAP_HOST: 'imap.example.dk', JARVIS_IMAP_USER: 'o@example.dk', JARVIS_IMAP_PASSWORD: 'pw',
      JARVIS_IMAP_ALLOW_SORT: sortAllowed ? 'yes' : 'no',
    },
    fetchMessages: async () => messages || defaultMsgs,
    applySort: applySort || (async a => { calls.push(a); return { moved: a.moves.length, failed: 0, results: a.moves.map(m => ({ uid: m.uid, folder: m.folder, ok: true })) }; }),
    previewFolders: async ({ folders }) => Object.fromEntries(folders.map(f => [f, { path: f, exists: false }])),
  });
}

test('Kun visning: approve stores localCategories, exposes in status, deduplicates next scan, and clears cleanly', async () => {
  const calls = [];
  const s = await svc({ sortAllowed: false, calls });
  const prop = await s.proposeBatchSort({});
  assert.equal(prop.status, 'pending_approval');
  assert.equal(prop.batch.executionMode, 'local_only');
  const res = await s.approveSortBatch(prop.batch.id);
  assert.equal(calls.length, 0);
  assert.equal(res.outcome.localOnly, true);
  assert.equal(res.batch.status, 'completed');

  const st = s.status();
  assert.equal(st.localCategories.length, 1);
  assert.equal(st.localCategories[0].category, 'Pakker');
  assert.equal(st.localCategoriesByFolder.Pakker, 1);

  // Re-scanning skips already-categorized UIDs unless includeCategorized: true
  const second = await s.proposeBatchSort({});
  assert.equal(second.status, 'empty');
  const forced = await s.proposeBatchSort({ includeCategorized: true });
  assert.equal(forced.status, 'pending_approval');

  const cleared = await s.clearLocalCategories({ account: 'personal' });
  assert.equal(cleared.removed, 1);
  assert.equal(s.status().localCategories.length, 0);
});

test('Selective batch approval: excludes unchecked UIDs, applies folder overrides, rejects unsafe folders', async () => {
  const calls = [];
  const messages = [
    { uid: '10', from: 'PostNord <info@postnord.dk>', subject: 'Din pakke er klar', body: 'Pakkenummer 12345' },
    { uid: '11', from: 'Shop <news@shop.dk>', subject: 'Ugens nyhedsbrev', body: 'Klik afmeld' },
  ];
  const s = await svc({ sortAllowed: true, calls, messages });
  const prop = await s.proposeBatchSort({});
  assert.equal(prop.batch.moves.length, 2);

  await assert.rejects(
    () => s.approveSortBatch(prop.batch.id, { overrides: { 10: 'Trash' } }),
    /Ugyldig målmappe/i,
  );

  const done = await s.approveSortBatch(prop.batch.id, {
    excludedUids: ['11'],
    overrides: { 10: 'Kvitteringer' },
  });
  assert.equal(done.batch.status, 'completed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].moves.length, 1);
  assert.equal(calls[0].moves[0].uid, '10');
  assert.equal(calls[0].moves[0].folder, 'Kvitteringer');
});

test('Partial IMAP failure marks batch completed_partial instead of losing successful moves', async () => {
  const calls = [];
  const messages = [
    { uid: '20', from: 'PostNord <info@postnord.dk>', subject: 'Din pakke er klar', body: 'Pakkenummer 12345' },
    { uid: '21', from: 'Shop <news@shop.dk>', subject: 'Ugens nyhedsbrev', body: 'Klik afmeld' },
  ];
  const s = await svc({
    sortAllowed: true,
    calls,
    messages,
    applySort: async a => {
      calls.push(a);
      return {
        moved: 1,
        failed: 1,
        results: [
          { uid: '20', folder: 'Pakker', ok: true },
          { uid: '21', folder: 'Nyhedsbreve', ok: false, error: 'IMAP kommando afvist (NO): UID COPY UID 21' },
        ],
      };
    },
  });
  const prop = await s.proposeBatchSort({});
  const res = await s.approveSortBatch(prop.batch.id);
  assert.equal(res.batch.status, 'completed_partial');
  assert.equal(res.batch.movedCount, 1);
  assert.equal(res.batch.failedCount, 1);
  assert.match(res.batch.error, /1 mail\(s\) fejlede/);
});

test('Phase 2: domain & ignore custom rules work in proposeBatchSort', async () => {
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  const rules = [
    { id: 'r1', match: 'vip-client.dk', field: 'domain', action: 'ignore', label: 'VIP' },
    { id: 'r2', match: 'skole.dk', field: 'domain', action: 'folder', folder: 'Skole', label: 'Skole' },
  ];
  const s = new EmailAssistantService({
    state: store.state,
    save: () => store.save(),
    transact: (...a) => store.transact(...a),
    env: { JARVIS_IMAP_HOST: 'h', JARVIS_IMAP_USER: 'u', JARVIS_IMAP_PASSWORD: 'p', JARVIS_IMAP_ALLOW_SORT: 'no' },
    getCustomSortRules: () => rules,
    fetchMessages: async () => [
      { uid: '30', from: 'CEO <ceo@vip-client.dk>', subject: 'Ugens nyhedsbrev', body: 'Klik afmeld' },
      { uid: '31', from: 'Lærer <info@skole.dk>', subject: 'Forældremøde', body: 'Velkommen' },
    ],
  });
  const prop = await s.proposeBatchSort({});
  assert.equal(prop.status, 'pending_approval');
  assert.equal(prop.batch.moves.length, 1);
  assert.equal(prop.batch.moves[0].uid, '31');
  assert.equal(prop.batch.moves[0].folder, 'Skole');
});

test('Phase 2: undoSortBatch reverses both local_only and imap_move batches', async () => {
  // 1. local_only undo
  const localSvc = await svc({ sortAllowed: false, calls: [] });
  const p1 = await localSvc.proposeBatchSort({});
  await localSvc.approveSortBatch(p1.batch.id);
  assert.equal(localSvc.status().localCategories.length, 1);
  const u1 = await localSvc.undoSortBatch(p1.batch.id);
  assert.equal(u1.batch.status, 'undone');
  assert.equal(u1.outcome.restored, 1);
  assert.equal(localSvc.status().localCategories.length, 0);
  await assert.rejects(() => localSvc.undoSortBatch(p1.batch.id), /Kun gennemførte/);

  // 2. imap_move undo
  const undoCalls = [];
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  const imapSvc = new EmailAssistantService({
    state: store.state,
    save: () => store.save(),
    transact: (...a) => store.transact(...a),
    env: { JARVIS_IMAP_HOST: 'h', JARVIS_IMAP_USER: 'u', JARVIS_IMAP_PASSWORD: 'p', JARVIS_IMAP_ALLOW_SORT: 'yes' },
    fetchMessages: async () => [{ uid: '40', from: 'PostNord <info@postnord.dk>', subject: 'Din pakke er klar', body: 'Pakkenummer 12345' }],
    applySort: async () => ({ moved: 1, failed: 0, results: [{ uid: '40', newUid: '999', folder: 'Pakker', path: 'INBOX.Pakker', ok: true, method: 'move' }] }),
    undoSort: async a => { undoCalls.push(a); return { restored: a.moves.length, failed: 0, results: [] }; },
    previewFolders: async () => ({ Pakker: { path: 'INBOX.Pakker', exists: true } }),
  });
  const p2 = await imapSvc.proposeBatchSort({});
  await imapSvc.approveSortBatch(p2.batch.id);
  const u2 = await imapSvc.undoSortBatch(p2.batch.id);
  assert.equal(u2.batch.status, 'undone');
  assert.equal(u2.outcome.restored, 1);
  assert.equal(undoCalls.length, 1);
  assert.equal(undoCalls[0].targetMailbox, 'INBOX');
  assert.equal(undoCalls[0].moves[0].path, 'INBOX.Pakker');
  assert.equal(undoCalls[0].moves[0].newUid, '999');
});
