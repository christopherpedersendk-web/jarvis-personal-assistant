import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { ReceiptVaultService } from '../receipt-vault.mjs';
import { EmailTriageService, classifyEmailMessage } from '../email-triage.mjs';
import { createDailyBriefingExtras } from '../proactive-monitors.mjs';
import { validateAssistantTool } from '../assistant-tools.mjs';

async function createState(initial = {}) {
  const store = new DurableState({ initial, write: async () => {} });
  await store.initialize();
  return {
    state: store.state,
    save: () => store.save(),
    transact: (...args) => store.transact(...args),
  };
}

test('classifyEmailMessage detects PostNord/GLS parcels, Danish bills, and order receipts', () => {
  const now = new Date('2026-12-02T10:00:00Z');
  const parcel = classifyEmailMessage({
    id: 'imap:101',
    from: 'PostNord <no-reply@postnord.dk>',
    subject: 'Din pakke er klar til afhentning i pakkeshop',
    body: 'Sporingsnummer: 00370730210000123456. Klar til afhentning.',
  }, { now });
  assert.equal(parcel.kind, 'parcel');
  assert.equal(parcel.carrier, 'PostNord');
  assert.equal(parcel.status, 'ready-for-pickup');
  assert.equal(parcel.trackingNumber, '00370730210000123456');

  const bill = classifyEmailMessage({
    id: 'imap:102',
    from: 'Andel Energi <faktura@andelenergi.dk>',
    subject: 'Faktura for november',
    body: 'Beløb: 1.245,50 kr. Forfaldsdato: 10.12.2026',
  }, { now });
  assert.equal(bill.kind, 'bill');
  assert.equal(bill.amountDkk, 1245.5);
  assert.equal(bill.dueDate, '2026-12-10');

  const receipt = classifyEmailMessage({
    id: 'imap:103',
    from: '"Proshop" <ordre@proshop.dk>',
    subject: 'Ordrebekræftelse #99123 - Sony WH-1000XM5',
    body: 'Tak for din ordre. Total: 2.199,00 kr. Dato: 02.12.2026',
  }, { now });
  assert.equal(receipt.kind, 'receipt');
  assert.equal(receipt.merchant, 'Proshop');
  assert.equal(receipt.amountDkk, 2199);
});

test('EmailTriageService syncs read-only messages, auto-imports receipts without duplicates, and feeds daily briefings', async () => {
  validateAssistantTool('get_email_triage', {});
  validateAssistantTool('sync_email_triage', { limit: 15 });

  const { state, save, transact } = await createState();
  const now = () => new Date('2026-12-02T10:00:00Z');
  const receiptVault = new ReceiptVaultService({ state, save, transact, now });

  const mockMessages = [
    {
      id: 'imap:201',
      from: 'GLS <noreply@gls-group.eu>',
      subject: 'Din GLS pakke er på vej',
      body: 'Pakkenummer 123456789012 er under levering.',
    },
    {
      id: 'imap:202',
      from: 'YouSee <regning@yousee.dk>',
      subject: 'Regning klar',
      body: 'Total: 349 kr. Forfaldsdato: 2026-12-08',
    },
    {
      id: 'imap:203',
      from: 'Elgiganten <kvittering@elgiganten.dk>',
      subject: 'Ordrebekræftelse - Sonos Era 100',
      body: 'Total: 1.899,00 kr. 02.12.2026',
    },
  ];

  const service = new EmailTriageService({
    state,
    save,
    transact,
    receiptVault,
    now,
    env: { JARVIS_IMAP_HOST: 'imap.example.dk', JARVIS_IMAP_USER: 'me@example.dk', JARVIS_IMAP_PASSWORD: 'app-password-secret' },
    fetcher: async () => mockMessages,
  });

  const first = await service.sync();
  assert.equal(first.parcelsFound, 1);
  assert.equal(first.billsFound, 1);
  assert.equal(first.receiptsImported, 1);
  assert.equal(receiptVault.list().length, 1);
  assert.equal(receiptVault.list()[0].merchant, 'Elgiganten');

  // Second sync deduplicates already-imported receipt
  const second = await service.sync();
  assert.equal(second.receiptsImported, 0);
  assert.equal(receiptVault.list().length, 1);

  // Daily briefing includes parcels and bills
  const extras = await createDailyBriefingExtras({ emailTriage: service })('daily');
  assert.equal(extras.length, 2);
  assert.match(extras[0].title, /Pakker \(1\)/);
  assert.match(extras[1].title, /Regninger fra indbakke \(1\)/);
});
