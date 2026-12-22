#!/usr/bin/env node
// ASTINUS v8.0.0 — Verified Encrypted Backup Restore CLI (`npm run restore-backup -- <file.astbak> [--apply]`).
// Defaults to --dry-run (verifies AES-256-GCM + SHA-256 into a temp directory without touching live data).
// With --apply, creates a pre-restore safety backup first and then atomically restores 0600 files.

import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EncryptedBackupService } from '../encrypted-backup.mjs';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export async function runRestoreCli({
  filename,
  apply = false,
  dataDir = null,
  env = process.env,
} = {}) {
  const resolvedDataDir = dataDir || resolve(appRoot, env.JARVIS_DATA_DIR || 'data');
  const keys = [
    env.ASTINUS_BACKUP_KEY,
    env.ASTINUS_SECRETS_KEY,
    env.ASTINUS_SECRETS_PREVIOUS_KEY,
    env.JARVIS_ACCESS_TOKEN,
  ].filter(k => String(k || '').trim().length >= 16);

  if (!keys.length) {
    throw new Error('Ingen krypteringsnøgle fundet i miljøet (ASTINUS_BACKUP_KEY / ASTINUS_SECRETS_KEY / JARVIS_ACCESS_TOKEN).');
  }

  const svc = new EncryptedBackupService({ dataDir: resolvedDataDir, getKeys: () => keys });
  const targetName = basename(String(filename || '').trim());
  if (!targetName) {
    const listed = await svc.listBackups();
    const names = listed.map(b => b.filename).join(', ') || '(ingen)';
    throw new Error(`Angiv en .astbak fil at gendanne. Tilgængelige backups: ${names}`);
  }

  const verified = await svc.verifyBackup(targetName);
  if (!apply) {
    const dryDir = await mkdtemp(join(tmpdir(), 'astinus-restore-dryrun-'));
    try {
      const res = await svc.restoreBackup(targetName, { targetDir: dryDir });
      return { mode: 'dry-run', ok: true, filename: targetName, verified, restored: res.restored };
    } finally {
      await rm(dryDir, { recursive: true, force: true });
    }
  }

  const preRestoreSafety = await svc.createBackup({ label: 'pre-restore', prune: false });
  const res = await svc.restoreBackup(targetName, { targetDir: resolvedDataDir });
  return {
    mode: 'apply',
    ok: true,
    filename: targetName,
    preRestoreBackup: preRestoreSafety.filename,
    verified,
    restored: res.restored,
  };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const fileArg = args.find(a => !a.startsWith('--')) || '';
  try {
    const out = await runRestoreCli({ filename: fileArg, apply });
    console.log(`ASTINUS Restore (${out.mode}) OK: ${out.filename}`);
    if (out.preRestoreBackup) console.log(`  Sikkerhedskopi før gendannelse: ${out.preRestoreBackup}`);
    for (const f of out.restored) {
      console.log(`  - ${f.name} (${f.bytes} bytes)`);
    }
    if (!apply) console.log('  Kør med --apply (mens ASTINUS-servicen er stoppet) for at skrive filerne til data/.');
  } catch (error) {
    console.error(`Restore fejlede: ${error.message}`);
    process.exit(1);
  }
}
