import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { EncryptedBackupService, decryptBackupEnvelope, encryptBackupPayload } from '../encrypted-backup.mjs';
import { EncryptedConfigVault } from '../secret-vault.mjs';
import { FollowUpCases } from '../follow-up-cases.mjs';
import { schemaVersion } from '../state-schema.mjs';
import { runRestoreCli } from '../scripts/restore-backup.mjs';

async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'astinus-c1-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = join(root, 'source'), targetDir = join(root, 'target');
  await fs.mkdir(dataDir);
  const primaryKey = randomUUID(), key = randomUUID(), secret = randomUUID();
  const vaultAt = async dir => {
    const vault = new EncryptedConfigVault({ filePath: join(dir, 'encrypted-config.json'), primaryKey });
    await vault.load();
    return vault;
  };
  await (await vaultAt(dataDir)).setMovia({ secret });
  const state = { schemaVersion: 1 };
  const entry = await new FollowUpCases({ state }).create({
    awaiting: 'Synthetic follow-up', source: { kind: 'owner', id: 'fixture' },
    nextCheckAt: '2027-01-05T07:00:00Z', stopCondition: 'Reply', reminderEnabled: true,
  });
  await fs.writeFile(join(dataDir, 'state.json'), JSON.stringify(state));
  await fs.writeFile(join(dataDir, 'update-state.json'), '{"approved":{"version":"v0.0.1"}}');
  const svc = new EncryptedBackupService({ dataDir, getKeys: () => [key] });
  const { filename } = await svc.createBackup();
  const file = join(dataDir, 'backups', filename);
  return { dataDir, targetDir, svc, filename, file, key, entry, vaultAt, secret };
}

test('C1 reopens an encrypted vault and follow-up without restoring deployment consent', async t => {
  const f = await fixture(t);
  const dry = await runRestoreCli({ filename: f.filename, dataDir: f.dataDir, env: { ASTINUS_BACKUP_KEY: f.key } });
  assert.equal(dry.mode, 'dry-run');
  assert.equal(JSON.stringify(dry).includes(f.secret), false);
  await f.svc.restoreBackup(f.filename, f);
  assert.deepEqual((await fs.readdir(f.targetDir)).sort(), ['encrypted-config.json', 'state.json']);
  const state = JSON.parse(await fs.readFile(join(f.targetDir, 'state.json')));
  assert.equal(schemaVersion(state), 1);
  assert.deepEqual(new FollowUpCases({ state }).list(), [f.entry]);
  assert.ok((await f.vaultAt(f.targetDir)).moviaInternal().secret === f.secret);
  for (const name of await fs.readdir(f.targetDir)) {
    assert.equal((await fs.stat(join(f.targetDir, name))).mode & 0o777, 0o600);
  }
});

test('C1 wrong key, malformed archive and invalid final entry leave destination unchanged', async t => {
  const f = await fixture(t);
  await fs.mkdir(f.targetDir);
  const dest = join(f.targetDir, 'state.json');
  await fs.writeFile(dest, 'original');
  const wrong = new EncryptedBackupService({ dataDir: f.dataDir, getKeys: () => [randomUUID()] });
  await assert.rejects(wrong.restoreBackup(f.filename, f));
  const payload = decryptBackupEnvelope(JSON.parse(await fs.readFile(f.file)), [f.key]);
  payload.files.at(-1).bytes++;
  await fs.writeFile(f.file, JSON.stringify(encryptBackupPayload(payload, f.key)));
  await assert.rejects(f.svc.restoreBackup(f.filename, f), /SHA-256/);
  await fs.writeFile(f.file, '{');
  await assert.rejects(f.svc.restoreBackup(f.filename, f));
  assert.equal(await fs.readFile(dest, 'utf8'), 'original');
});

test('C1 second publication failure restores original files and removes temporary material', async t => {
  const f = await fixture(t);
  await fs.mkdir(f.targetDir);
  const dest = join(f.targetDir, 'state.json');
  await fs.writeFile(dest, 'original');
  const original = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (src, dst) => {
    if (dst === join(f.targetDir, 'encrypted-config.json')) throw new Error('simulated write failure');
    return original(src, dst);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(f.svc.restoreBackup(f.filename, f), /simulated write failure/);
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(await fs.readFile(dest, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(f.targetDir), ['state.json']);
  assert.ok((await f.svc.verifyBackup(f.filename)).ok);
  assert.ok((await f.vaultAt(f.dataDir)).moviaInternal().secret === f.secret);
});

test('C1 pre-restore safety copy cannot prune the selected archive', async t => {
  const f = await fixture(t);
  const original = await fs.readFile(f.file);
  const names = Array.from({ length: 7 }, (_, i) => 'astinus-backup-20990101-00000' + i + '-abcdef.astbak');
  for (const name of names) await fs.writeFile(join(f.dataDir, 'backups', name), original);
  const result = await runRestoreCli({ filename: f.filename, apply: true, dataDir: f.dataDir, env: { ASTINUS_BACKUP_KEY: f.key } });
  assert.equal(result.mode, 'apply');
  assert.ok((await f.svc.verifyBackup(f.filename)).ok);
  assert.ok((await f.svc.verifyBackup(result.preRestoreBackup)).ok);
});
