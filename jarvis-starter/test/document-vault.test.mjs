import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { DocumentVaultService, extractPdfTextFallback, chunkDocumentText } from '../document-vault.mjs';

function buildMinimalFlatePdf(text) {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamBody = deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET\n`, 'latin1'));
  const head = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${streamBody.length} /Filter /FlateDecode >>\nstream\n`, 'latin1');
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  return Buffer.concat([head, streamBody, tail]);
}

test('extractPdfTextFallback reads FlateDecode compressed PDF streams without external tools', () => {
  const pdf = buildMinimalFlatePdf('Rejseforsikring daekker afbestilling ved akut sygdom op til 50000 DKK');
  const extracted = extractPdfTextFallback(pdf);
  assert.match(extracted, /Rejseforsikring/);
  assert.match(extracted, /50000 DKK/);
});

test('chunkDocumentText splits long text into overlapping bounded chunks', () => {
  const para = 'Afsnit med husholdningsinformation om vedligeholdelse af varmepumpe og filtre. '.repeat(20);
  const chunks = chunkDocumentText(`${para}\n\n${para}`, { chunkSize: 500, overlap: 80 });
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every(c => c.length <= 500));
});

test('DocumentVaultService indexes PDF and Markdown documents, searches with citations, rejects secrets, and cleans up files on delete', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-docvault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vault = new DocumentVaultService({ dataDirectory: dir });
  t.after(() => vault.close());

  const pdfBuf = buildMinimalFlatePdf('Siemens ovn manual: brug G9 halogen paere 25W 300C til ovnlys.');
  const pdfDoc = await vault.addDocument({
    title: 'Siemens Ovn Manual',
    category: 'manual',
    filename: 'siemens-ovn.pdf',
    contentType: 'application/pdf',
    dataBase64: pdfBuf.toString('base64'),
    notes: 'Køkkenovn model HB578',
  });
  assert.equal(pdfDoc.category, 'manual');
  assert.equal(pdfDoc.hasFile, true);
  assert.ok(pdfDoc.chunkCount >= 1);

  const mdDoc = await vault.addDocument({
    title: 'Tryg Rejseforsikring 2026',
    category: 'forsikring',
    filename: 'rejseforsikring.md',
    contentType: 'text/markdown',
    dataBase64: Buffer.from('# Årsrejseforsikring\nDækker afbestilling ved akut sygdom i hele Europa med lægeerklæring.', 'utf8').toString('base64'),
  });
  assert.equal(mdDoc.category, 'forsikring');

  // Danish FTS5 search returns grounded snippet with document title & data-only disclaimer
  const insRes = vault.search('afbestilling sygdom Europa', { category: 'forsikring' });
  assert.equal(insRes.strategy, 'sqlite-fts5');
  assert.match(insRes.disclaimer, /DATA/i);
  assert.equal(insRes.matches.length, 1);
  assert.equal(insRes.matches[0].documentId, mdDoc.id);
  assert.equal(insRes.matches[0].title, 'Tryg Rejseforsikring 2026');

  const ovenRes = vault.search('G9 halogen 25W');
  assert.equal(ovenRes.matches.length, 1);
  assert.equal(ovenRes.matches[0].documentId, pdfDoc.id);

  // Rejects unsupported MIME and secrets
  await assert.rejects(() => vault.addDocument({
    title: 'Executable',
    filename: 'payload.exe',
    contentType: 'application/octet-stream',
    dataBase64: Buffer.from('MZ').toString('base64'),
  }));
  await assert.rejects(() => vault.addDocument({
    title: 'Hemmelig fil',
    filename: 'keys.txt',
    contentType: 'text/plain',
    text: 'OPENAI_API_KEY=sk-1234567890abcdefghijklmnop',
  }));

  // File read & delete cleanup
  const file = await vault.readFile(pdfDoc.id);
  assert.equal(file.contentType, 'application/pdf');
  assert.equal(file.buffer.subarray(0, 5).toString('latin1'), '%PDF-');

  await vault.deleteDocument(pdfDoc.id);
  assert.equal(vault.getDocument(pdfDoc.id), null);
  assert.equal(vault.search('G9 halogen').matches.length, 0);
  await assert.rejects(() => stat(join(dir, 'document-vault', `${pdfDoc.id}.pdf`)));
});
