import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EncryptedBackupService } from '../encrypted-backup.mjs';
import { DocumentVaultService } from '../document-vault.mjs';

test('P0 backup restores committed uncheckpointed WAL, high churn and referenced document bytes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astinus-wal-backup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source'), target = join(root, 'target');
  await mkdir(source);
  const names = ['conversation-archive.sqlite', 'high-churn.sqlite'];
  const dbs = names.map(name => new DatabaseSync(join(source, name)));
  const vault = new DocumentVaultService({ dataDirectory: source });
  try {
    for (const db of dbs) db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE fixture (value TEXT); INSERT INTO fixture VALUES ('committed');");
    const doc = await vault.addDocument({ filename: 'fixture.txt', title: 'Syntetisk dokument', text: 'Syntetisk indhold' });
    for (const name of names) assert.ok((await stat(join(source, name + '-wal'))).size > 0);
    const svc = new EncryptedBackupService({ dataDir: source, getKeys: () => ['fixture-backup-key-1234567'] });
    const archive = await svc.createBackup();
    const verified = await svc.verifyBackup(archive.filename);
    assert.ok(verified.files.some(f => f.name.startsWith('document-vault/')));
    await svc.restoreBackup(archive.filename, { targetDir: target });
    for (const name of names) {
      const copy = new DatabaseSync(join(target, name), { readOnly: true });
      try { assert.equal(copy.prepare('SELECT value FROM fixture').get().value, 'committed'); }
      finally { copy.close(); }
    }
    const restored = new DocumentVaultService({ dataDirectory: target });
    try { assert.equal((await restored.readFile(doc.id)).buffer.toString(), 'Syntetisk indhold'); }
    finally { restored.db.close(); }
    // A missing referenced file must fail rather than advertise a partial backup.
    const ref = vault.db.prepare('SELECT stored_file FROM documents WHERE id=?').get(doc.id).stored_file;
    await unlink(join(source, 'document-vault', ref));
    await assert.rejects(svc.createBackup());
    // Restore must not replace a database while stale WAL sidecars could reapply writes.
    const existing = join(target, names[0]);
    const original = await readFile(existing);
    await writeFile(existing + '-wal', 'stale');
    await assert.rejects(svc.restoreBackup(archive.filename, { targetDir: target }), /SQLite-sidefiler/);
    assert.deepEqual(await readFile(existing), original);
  } finally { for (const db of dbs) db.close(); vault.db.close(); }
});
