import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { parseImapList, detectMailboxLayout, resolveMailboxPath, EmailAssistantService } from '../email-client.mjs';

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

async function svc({ sortAllowed, calls }) {
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  return new EmailAssistantService({
    state: store.state,
    save: () => store.save(),
    transact: (...a) => store.transact(...a),
    env: {
      JARVIS_IMAP_HOST: 'imap.example.dk', JARVIS_IMAP_USER: 'o@example.dk', JARVIS_IMAP_PASSWORD: 'pw',
      JARVIS_IMAP_ALLOW_SORT: sortAllowed ? 'yes' : 'no',
    },
    fetchMessages: async () => [{ uid: '7', from: 'PostNord <info@postnord.dk>', subject: 'Din pakke er klar til afhentning', body: 'Pakkenummer 00370712345678901234' }],
    applySort: async a => { calls.push(a); return { moved: a.moves.length, results: [] }; },
    previewFolders: async ({ folders }) => Object.fromEntries(folders.map(f => [f, { path: f, exists: false }])),
  });
}

test('Kun visning: approve sends no IMAP commands and stores categories locally', async () => {
  const calls = [];
  const s = await svc({ sortAllowed: false, calls });
  const prop = await s.proposeBatchSort({});
  assert.equal(prop.status, 'pending_approval');
  assert.equal(prop.batch.executionMode, 'local_only');
  const res = await s.approveSortBatch(prop.batch.id);
  assert.equal(calls.length, 0);
  assert.equal(res.outcome.localOnly, true);
  assert.equal(res.batch.status, 'completed');
});

test('IMAP-synk: preview marks new folders and approve applies the move', async () => {
  const calls = [];
  const s = await svc({ sortAllowed: true, calls });
  const prop = await s.proposeBatchSort({});
  assert.equal(prop.batch.executionMode, 'imap_move');
  assert.equal(prop.batch.moves[0].willCreate, true);
  await s.approveSortBatch(prop.batch.id);
  assert.equal(calls.length, 1);
});
