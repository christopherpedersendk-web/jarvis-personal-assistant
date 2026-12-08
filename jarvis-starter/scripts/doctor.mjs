#!/usr/bin/env node
// ASTINUS v8.0.0 — Production Deployment Doctor (`npm run doctor`).
// Checks Node version, key separation, 0600 file permissions, AES-256-GCM vault decryption,
// latest encrypted backup SHA-256 verification + isolated restore dry-run, and live /health.

import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EncryptedConfigVault } from '../secret-vault.mjs';
import { EncryptedBackupService } from '../encrypted-backup.mjs';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

async function checkFileMode(filePath) {
  try {
    const st = await lstat(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return { exists: true, safe: false, mode: 'non-regular' };
    const bits = st.mode & 0o777;
    return { exists: true, safe: (bits & 0o077) === 0, mode: `0${bits.toString(8)}` };
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, safe: true, mode: 'absent' };
    return { exists: false, safe: false, mode: 'error' };
  }
}

export async function runDoctor({
  env = process.env,
  dataDir = null,
  envFilePath = null,
  probeLiveHealth = true,
} = {}) {
  const resolvedDataDir = dataDir || resolve(appRoot, env.JARVIS_DATA_DIR || 'data');
  const resolvedEnvPath = envFilePath || join(appRoot, '.env');
  const checks = [];
  const push = (id, level, detail) => checks.push({ id, level, detail });

  // 1. Node runtime
  const [maj, min] = process.versions.node.split('.').map(Number);
  const nodeOk = maj > 22 || (maj === 22 && min >= 6);
  push('node_version', nodeOk ? 'green' : 'red', `Node ${process.versions.node} (kræver >= 22.6.0)`);

  // 2. .env permissions & key separation
  const envMode = await checkFileMode(resolvedEnvPath);
  push('env_permissions', envMode.safe ? 'green' : 'red', envMode.exists ? `.env rettigheder: ${envMode.mode}` : '.env ikke fundet på disk');

  const accessToken = String(env.JARVIS_ACCESS_TOKEN || '').trim();
  const secretsKey = String(env.ASTINUS_SECRETS_KEY || '').trim();
  const backupKey = String(env.ASTINUS_BACKUP_KEY || '').trim();
  push(
    'master_token',
    accessToken.length >= 24 ? 'green' : accessToken.length ? 'red' : 'yellow',
    accessToken.length >= 24 ? `JARVIS_ACCESS_TOKEN (${accessToken.length} tegn)` : 'JARVIS_ACCESS_TOKEN mangler eller er under 24 tegn',
  );
  push(
    'key_separation',
    secretsKey.length >= 16 && backupKey.length >= 16 ? 'green' : 'yellow',
    secretsKey.length >= 16 && backupKey.length >= 16
      ? 'Dedikerede ASTINUS_SECRETS_KEY og ASTINUS_BACKUP_KEY konfigureret'
      : 'Tip: Sæt særskilte ASTINUS_SECRETS_KEY og ASTINUS_BACKUP_KEY i .env for fuld nøgleadskillelse',
  );

  // 3. Data file permissions
  const dataFiles = ['state.json', 'private-settings.json', 'encrypted-config.json', 'security-audit.jsonl'];
  const badPerms = [];
  for (const name of dataFiles) {
    const m = await checkFileMode(join(resolvedDataDir, name));
    if (!m.safe) badPerms.push(`${name}=${m.mode}`);
  }
  push('data_permissions', badPerms.length === 0 ? 'green' : 'red', badPerms.length === 0 ? 'Alle eksisterende datafiler har sikre 0600-rettigheder' : `For åbne filrettigheder: ${badPerms.join(', ')}`);

  // 4. Encrypted vault readability
  const primaryVaultKey = secretsKey || accessToken;
  if (primaryVaultKey.length >= 16) {
    try {
      const vault = new EncryptedConfigVault({
        filePath: join(resolvedDataDir, 'encrypted-config.json'),
        primaryKey: primaryVaultKey,
        fallbackKeys: [env.ASTINUS_SECRETS_PREVIOUS_KEY, accessToken].filter(Boolean),
      });
      await vault.load();
      push('encrypted_vault', 'green', vault.existsOnDisk ? 'encrypted-config.json dekrypteret og verificeret (AES-256-GCM)' : 'Vault klar (oprettes ved første gem i Web UI)');
    } catch (error) {
      push('encrypted_vault', 'red', `Vault dekrypteringsfejl: ${error.message}`);
    }
  } else {
    push('encrypted_vault', 'yellow', 'Vault ikke testet (ingen nøgle i env)');
  }

  // 5. Encrypted backup verification + isolated restore dry-run
  const backupKeys = [backupKey, secretsKey, env.ASTINUS_SECRETS_PREVIOUS_KEY, accessToken].filter(k => String(k || '').length >= 16);
  const backupSvc = new EncryptedBackupService({
    dataDir: resolvedDataDir,
    getKeys: () => backupKeys,
  });
  const backups = await backupSvc.listBackups().catch(() => []);
  if (!backups.length) {
    push('encrypted_backup', 'yellow', 'Ingen krypterede .astbak backups endnu (opret i Web UI eller vent på kl. 03:00)');
  } else if (!backupKeys.length) {
    push('encrypted_backup', 'yellow', `${backups.length} backup(s) fundet, men ingen nøgle til verifikation`);
  } else {
    const latest = backups[0];
    const tmpRestore = await mkdtemp(join(tmpdir(), 'astinus-doctor-restore-'));
    try {
      const verified = await backupSvc.verifyBackup(latest.filename);
      await backupSvc.restoreBackup(latest.filename, { targetDir: tmpRestore });
      push('encrypted_backup', 'green', `Seneste backup (${latest.filename}) verificeret & restore dry-run OK (${verified.fileCount} filer)`);
    } catch (error) {
      push('encrypted_backup', 'red', `Backup-verifikation fejlede (${latest.filename}): ${error.message}`);
    } finally {
      await rm(tmpRestore, { recursive: true, force: true });
    }
  }

  // 6. Topology & LAN Kiosk port status
  const host = String(env.JARVIS_HOST || '127.0.0.1');
  const port = Number(env.JARVIS_PORT || 8787);
  const kioskLanPort = Number(env.ASTINUS_KIOSK_LAN_PORT || 0);
  push(
    'network_topology',
    host === '127.0.0.1' || host === '::1' ? 'green' : 'yellow',
    `Core: ${host}:${port}${kioskLanPort ? ` · Dedikeret LAN Kiosk-port: ${kioskLanPort} (kun /api/kiosk/*)` : ' · LAN Kiosk-port: deaktiveret'}`,
  );

  // 7. Optional live /health probe
  if (probeLiveHealth) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
      const data = await res.json().catch(() => ({}));
      push('live_health', res.ok ? 'green' : 'yellow', res.ok ? `Kører live (v${data.version || '?'})` : `HTTP ${res.status}`);
    } catch {
      push('live_health', 'yellow', `Ingen kørende instans på 127.0.0.1:${port} lige nu`);
    }
  }

  const hasRed = checks.some(c => c.level === 'red');
  const hasYellow = checks.some(c => c.level === 'yellow');
  return {
    ok: !hasRed,
    overall: hasRed ? 'red' : hasYellow ? 'yellow' : 'green',
    checks,
  };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const result = await runDoctor();
  const icon = level => level === 'green' ? 'PASS' : level === 'yellow' ? 'WARN' : 'FAIL';
  console.log(`ASTINUS Deployment Doctor — status: ${result.overall.toUpperCase()}`);
  for (const c of result.checks) {
    console.log(`  [${icon(c.level)}] ${c.id}: ${c.detail}`);
  }
  process.exit(result.ok ? 0 : 1);
}
