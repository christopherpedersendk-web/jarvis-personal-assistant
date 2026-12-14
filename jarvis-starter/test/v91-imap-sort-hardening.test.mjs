import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import {
  parseImapList,
  detectMailboxLayout,
  resolveMailboxPath,
  classifyFolderSuggestion,
  parseListUnsubscribe,
  isSafeUnsubscribeUrl,
  EmailAssistantService,
} from '../email-client.mjs';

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

test('Newsletter Unsubscribe: SSRF-safe RFC 8058 parsing, one-click POST, historical cleanup to ASTINUS/Afmeldt, and watchdog', async () => {
  assert.equal(isSafeUnsubscribeUrl('https://news.shop.dk/unsub?id=1'), true);
  assert.equal(isSafeUnsubscribeUrl('http://news.shop.dk/unsub'), false);
  assert.equal(isSafeUnsubscribeUrl('https://127.0.0.1/unsub'), false);
  assert.equal(isSafeUnsubscribeUrl('https://192.168.1.50/unsub'), false);
  assert.equal(isSafeUnsubscribeUrl('https://router.local/unsub'), false);

  const parsed = parseListUnsubscribe(
    '<mailto:unsub@shop.dk>, <https://news.shop.dk/unsub/abc>',
    'List-Unsubscribe=One-Click',
  );
  assert.equal(parsed.oneClick, true);
  assert.equal(parsed.httpUrl, 'https://news.shop.dk/unsub/abc');
  assert.equal(parsed.mailto, 'mailto:unsub@shop.dk');

  const fetchCalls = [];
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  let nowIso = '2026-12-10T10:00:00.000Z';
  const s = new EmailAssistantService({
    state: store.state,
    save: () => store.save(),
    transact: (...a) => store.transact(...a),
    now: () => new Date(nowIso),
    env: { JARVIS_IMAP_HOST: 'h', JARVIS_IMAP_USER: 'u', JARVIS_IMAP_PASSWORD: 'p', JARVIS_IMAP_ALLOW_SORT: 'yes' },
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, method: init?.method, body: init?.body });
      return { ok: true, status: 200 };
    },
    fetchMessages: async () => [
      {
        uid: '51',
        from: 'Shop <promo@shop.dk>',
        subject: 'Ugens tilbud',
        date: '2026-12-12T10:00:00.000Z',
        listUnsubscribe: '<https://news.shop.dk/unsub/abc>',
        listUnsubscribePost: 'List-Unsubscribe=One-Click',
        body: 'Tilbud',
      },
    ],
    searchBySender: async ({ sender }) => {
      assert.equal(sender, 'promo@shop.dk');
      return [{ mailbox: 'INBOX', path: 'INBOX', uids: ['51', '42', '19'] }];
    },
    previewFolders: async () => ({ 'ASTINUS/Afmeldt': { path: 'INBOX.ASTINUS.Afmeldt', exists: false } }),
  });

  const scan1 = await s.scanNewsletters({});
  assert.equal(scan1.senders.length, 1);
  assert.equal(scan1.senders[0].unsubscribe.oneClick, true);
  assert.equal(scan1.senders[0].unsubscribed, false);

  const unsub = await s.unsubscribeSender({
    sender: 'promo@shop.dk',
    httpUrl: 'https://news.shop.dk/unsub/abc',
    oneClick: true,
  });
  assert.equal(unsub.record.method, 'rfc8058_one_click');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].method, 'POST');
  assert.equal(fetchCalls[0].body, 'List-Unsubscribe=One-Click');

  // Re-scan: message dated 2026-12-12 arrived AFTER unsubscribedAt (2026-12-10) -> watchdogAlert!
  const scan2 = await s.scanNewsletters({});
  assert.equal(scan2.senders[0].unsubscribed, true);
  assert.equal(scan2.senders[0].watchdogAlert, true);

  // Historical cleanup proposes a pending approval batch targeting ASTINUS/Afmeldt
  const cleanup = await s.proposeUnsubscribedCleanup({ sender: 'promo@shop.dk' });
  assert.equal(cleanup.status, 'pending_approval');
  assert.equal(cleanup.batch.moves.length, 3);
  assert.equal(cleanup.batch.moves[0].folder, 'ASTINUS/Afmeldt');
  assert.equal(cleanup.batch.moves[0].willCreate, true);
});
