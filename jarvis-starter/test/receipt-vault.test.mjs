import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import {
  ReceiptVaultService,
  isReceiptCaptureRequest,
  parseReceiptText,
} from '../receipt-vault.mjs';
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

test('detects Discord receipt capture requests and parses Danish amounts, dates, warranty, and return windows', () => {
  assert.equal(isReceiptCaptureRequest('!kvittering Elgiganten - Sonos Era 100 1.899,00 kr.'), true);
  assert.equal(isReceiptCaptureRequest('Gem kvittering: IKEA bordlampe 349 kr'), true);
  assert.equal(isReceiptCaptureRequest('Hvad skal vi have til aftensmad?'), false);

  const parsed = parseReceiptText(
    '!kvittering Butik: Elgiganten, Vare: Sonos Era 100, Total: 1.899,50 kr., 02.12.2026, 3 års garanti, 30 dages returret',
    { now: new Date('2026-12-02T10:00:00Z') }
  );
  assert.equal(parsed.merchant, 'Elgiganten');
  assert.equal(parsed.itemTitle, 'Sonos Era 100');
  assert.equal(parsed.amountDkk, 1899.5);
  assert.equal(parsed.purchaseDate, '2026-12-02');
  assert.equal(parsed.warrantyMonths, 36);
  assert.equal(parsed.returnDays, 30);
});

test('ReceiptVaultService stores receipts, defaults to 2-year Danish reklamationsret, searches, and alerts on expiry', async () => {
  validateAssistantTool('save_receipt', {
    merchant: 'Proshop',
    itemTitle: 'Philips Hue Bridge',
    amountDkk: 449,
    purchaseDate: '2026-12-02',
    returnDays: 14,
  });
  validateAssistantTool('search_receipts', { query: 'Proshop', expiringWithinDays: 30 });
  validateAssistantTool('remove_receipt', { id: 'r-1' });

  const { state, save, transact } = await createState();
  const now = () => new Date('2026-12-02T10:00:00Z');
  const vault = new ReceiptVaultService({ state, save, transact, now });

  // Capture via Discord caption + photo OCR output
  const captured = await vault.captureFromDiscord({
    message: '!kvittering',
    metadata: { attachments: [{ filename: 'bon-elgiganten.jpg' }] },
    ocrText: 'Butik: Elgiganten\nVare: Dyson V15\nTotal: 4.999 kr.\nDato: 2024-12-15',
  });
  assert.equal(captured.merchant, 'Elgiganten');
  assert.equal(captured.itemTitle, 'Dyson V15');
  assert.equal(captured.amountDkk, 4999);
  assert.equal(captured.warrantyMonths, 24);
  assert.equal(captured.warrantyExpiresAt, '2026-12-15'); // 13 days from 2026-12-02!
  assert.deepEqual(captured.imageRefs, ['bon-elgiganten.jpg']);

  // Also add a receipt with a 5-day return window
  const recent = await vault.add({
    merchant: 'IKEA',
    itemTitle: 'Vindstyrka luftsensor',
    amountDkk: 299,
    purchaseDate: '2026-12-01',
    returnDays: 5,
  });
  assert.equal(recent.returnExpiresAt, '2026-12-06');

  assert.equal(vault.list({ query: 'dyson' }).length, 1);
  assert.equal(vault.expiringSoon({ warrantyDays: 30, returnDays: 7 }).length, 2);

  // Daily briefing includes expiring receipts/warranties
  const extras = await createDailyBriefingExtras({ receiptVault: vault })('daily');
  assert.equal(extras.length, 1);
  assert.match(extras[0].title, /Kvitteringer & garanti \(2 udløber snart\)/);
  assert.match(extras[0].detail, /Dyson V15/);
  assert.match(extras[0].detail, /Vindstyrka luftsensor/);

  // Remove works
  await vault.remove(recent.id);
  assert.equal(vault.list().length, 1);
});

test('Receipt photos survive failed metadata deletion and startup removes interrupted deletions', async t => {
  const { mkdtemp, readdir, readFile, rm, copyFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'astinus-receipt-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let fail = false;
  const store = new DurableState({ initial: {}, write: async () => { if (fail) throw new Error('disk'); } });
  await store.initialize();
  const bytes = Buffer.from('89504e470d0a1a0a00000000', 'hex');
  const vault = new ReceiptVaultService({ state: store.state, save: () => store.save(),
    transact: (...args) => store.transact(...args), dataDirectory: directory,
    fetchResource: async () => ({ bytes, contentType: 'image/png' }) });
  const channelId = '12345678901234567', id = '98765432109876543';
  const record = await vault.captureFromDiscord({ message: '!kvittering Test - Lampe', metadata: { channelId,
    attachments: [{ id, filename: 'bon.png', size: bytes.length, url: 'https://cdn.discordapp.com/attachments/' + channelId + '/' + id + '/bon.png' }] } });
  const image = record.media[0];
  const dir = join(directory, 'receipt-media');
  const file = join(dir, image.fileName);
  assert.deepEqual((await vault.media(record.id, image.id)).bytes, bytes);
  fail = true;
  await assert.rejects(vault.remove(record.id), /disk/);
  assert.deepEqual(await readFile(file), bytes);
  fail = false;
  await copyFile(file, join(dir, '12345678-1234-1234-1234-123456789abc.png'));
  await vault.recoverMedia();
  assert.deepEqual(await readdir(dir), [image.fileName]);
  await vault.remove(record.id);
  assert.deepEqual(await readdir(dir), []);
});

test('Receipt dates reject impossible days and clamp warranty end to the target month', async () => {
  const vault = new ReceiptVaultService(await createState());
  const item = {merchant: 'Test', itemTitle: 'Lampe'};
  await assert.rejects(vault.add({...item, purchaseDate: '2026-02-31'}), /Købsdato/);
  const leap = await vault.add({...item, purchaseDate: '2024-02-29', warrantyMonths: 12});
  assert.equal(leap.warrantyExpiresAt, '2025-02-28');
});

test('Receipt web upload persists validated JPEG privately and rejects SVG or forged magic bytes', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dataDirectory = await mkdtemp(join(tmpdir(), 'jarvis-receipt-upload-'));
  t.after(() => rm(dataDirectory, { recursive: true, force: true }));
  const vault = new ReceiptVaultService({ ...(await createState()), dataDirectory });

  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64');
  await assert.rejects(vault.addFromUpload({ itemTitle: 'XSS', contentType: 'image/svg+xml', dataBase64: svg }), /Kun JPEG, PNG og WebP/);
  await assert.rejects(vault.addFromUpload({ itemTitle: 'Forged', contentType: 'image/jpeg', dataBase64: svg }), /matcher ikke/);

  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const saved = await vault.addFromUpload({
    itemTitle: 'Espressomaskine',
    merchant: 'Elgiganten',
    fileName: 'kvittering.jpg',
    contentType: 'image/jpeg',
    dataBase64: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
  });
  assert.equal(saved.media.length, 1);
  const loaded = await vault.media(saved.id, saved.media[0].id);
  assert.deepEqual(loaded.bytes, jpeg);
  assert.equal(loaded.contentType, 'image/jpeg');

  // Optional AI OCR auto-fills merchant, title, amount, date, and warranty when inputs are blank
  const ocrSaved = await vault.addFromUpload({
    contentType: 'image/jpeg',
    dataBase64: jpeg.toString('base64'),
    ocrExtractor: async () => ({
      merchant: 'HiFi Klubben',
      itemTitle: 'Sonos Sub Mini',
      amountDkk: 3299,
      purchaseDate: '2026-11-20',
      warrantyMonths: 36,
    }),
  });
  assert.equal(ocrSaved.merchant, 'HiFi Klubben');
  assert.equal(ocrSaved.itemTitle, 'Sonos Sub Mini');
  assert.equal(ocrSaved.amountDkk, 3299);
  assert.equal(ocrSaved.warrantyMonths, 36);
});


