import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EncryptedConfigVault } from '../secret-vault.mjs';
import { EncryptedBackupService } from '../encrypted-backup.mjs';
import { KIOSK_BOARD_PROFILES, defaultKioskLayout, renderEspHomeYaml } from '../kiosk-controller.mjs';
import { runDoctor } from '../scripts/doctor.mjs';
import { runRestoreCli } from '../scripts/restore-backup.mjs';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test('v8.0.0 Deployment Doctor verifies 0600 permissions, vault decryption, and backup restore dry-run, and flags loose permissions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v8-doctor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const envFile = join(dir, '.env');
  await writeFile(envFile, 'JARVIS_HOST=127.0.0.1\n', { mode: 0o600 });
  await writeFile(join(dir, 'state.json'), JSON.stringify({ schemaVersion: 1, ok: true }), { mode: 0o600 });

  const env = {
    JARVIS_HOST: '127.0.0.1',
    JARVIS_PORT: '8787',
    ASTINUS_KIOSK_LAN_PORT: '8788',
    JARVIS_ACCESS_TOKEN: 'master-token-v8-strong-32-chars-ok',
    ASTINUS_SECRETS_KEY: 'secrets-key-v8-strong-32-chars-ok',
    ASTINUS_BACKUP_KEY: 'backup-key-v8-strong-32-chars-ok',
  };

  const vault = new EncryptedConfigVault({
    filePath: join(dir, 'encrypted-config.json'),
    primaryKey: env.ASTINUS_SECRETS_KEY,
    keySource: 'ASTINUS_SECRETS_KEY',
  });
  await vault.load();
  await vault.update({ llm: { fastModel: 'gemini:gemini-2.5-flash' } });

  const backupSvc = new EncryptedBackupService({ dataDir: dir, getKeys: () => [env.ASTINUS_BACKUP_KEY] });
  await backupSvc.createBackup({ label: 'doctor-seed' });

  const healthy = await runDoctor({ env, dataDir: dir, envFilePath: envFile, probeLiveHealth: false });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.overall, 'green');
  assert.equal(healthy.checks.find(c => c.id === 'encrypted_backup')?.level, 'green');
  assert.equal(healthy.checks.find(c => c.id === 'key_separation')?.level, 'green');

  // Loose 0644 on state.json causes doctor to fail red
  await chmod(join(dir, 'state.json'), 0o644);
  const degraded = await runDoctor({ env, dataDir: dir, envFilePath: envFile, probeLiveHealth: false });
  assert.equal(degraded.ok, false);
  assert.equal(degraded.overall, 'red');
  assert.equal(degraded.checks.find(c => c.id === 'data_permissions')?.level, 'red');
});

test('v8.0.0 Verified Backup Restore CLI supports safe --dry-run and --apply with automatic pre-restore safety backup', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v8-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const env = { ASTINUS_BACKUP_KEY: 'restore-cli-test-key-32-chars-long' };
  const originalState = JSON.stringify({ schemaVersion: 1, generation: 'good-v1' });
  await writeFile(join(dir, 'state.json'), originalState, { mode: 0o600 });

  const svc = new EncryptedBackupService({ dataDir: dir, getKeys: () => [env.ASTINUS_BACKUP_KEY] });
  const bak = await svc.createBackup({ label: 'baseline' });

  // Mutate live state to simulate accidental corruption
  await writeFile(join(dir, 'state.json'), JSON.stringify({ schemaVersion: 1, generation: 'corrupted' }), { mode: 0o600 });

  // Dry-run does NOT overwrite live file
  const dry = await runRestoreCli({ filename: bak.filename, apply: false, dataDir: dir, env });
  assert.equal(dry.mode, 'dry-run');
  assert.equal(dry.ok, true);
  assert.match(await readFile(join(dir, 'state.json'), 'utf8'), /corrupted/);

  // --apply creates a pre-restore safety backup and restores exact original bytes with 0600 mode
  const applied = await runRestoreCli({ filename: bak.filename, apply: true, dataDir: dir, env });
  assert.equal(applied.mode, 'apply');
  assert.equal(applied.ok, true);
  assert.match(applied.preRestoreBackup, /^astinus-backup-.*\.astbak$/);
  assert.equal(await readFile(join(dir, 'state.json'), 'utf8'), originalState);
  assert.equal((await stat(join(dir, 'state.json'))).mode & 0o777, 0o600);
});

test('v8.0.0 ESP32-S3 hardware board profiles emit real pinouts and deployment pack enforces non-root hardening', async () => {
  assert.equal(KIOSK_BOARD_PROFILES.length, 4);

  const guition = renderEspHomeYaml({ board: 'guition-4848s040', layout: defaultKioskLayout('balanced') });
  assert.match(guition, /model: GUITION-4848S040/);
  assert.match(guition, /pin: GPIO38/);

  const waveshare = renderEspHomeYaml({ board: 'waveshare-4inch-s3', layout: defaultKioskLayout('smarthome') });
  assert.match(waveshare, /tca9554:/);
  assert.match(waveshare, /sda: GPIO15/);
  assert.match(waveshare, /id: tile_5/);

  const sunton = renderEspHomeYaml({ board: 'sunton-4848s040', layout: defaultKioskLayout('morning') });
  assert.match(sunton, /cs_pin: GPIO39/);

  // Verify deployment pack templates exist and enforce hardening
  const unit = await readFile(join(appRoot, 'deploy/systemd/astinus.service'), 'utf8');
  assert.match(unit, /NoNewPrivileges=true/);
  assert.match(unit, /ProtectSystem=strict/);
  assert.match(unit, /UMask=0077/);

  const dockerfile = await readFile(join(appRoot, 'deploy/Dockerfile'), 'utf8');
  assert.match(dockerfile, /USER node/);

  const compose = await readFile(join(appRoot, 'deploy/compose.yaml'), 'utf8');
  assert.match(compose, /127\.0\.0\.1:8787:8787/);
  assert.match(compose, /no-new-privileges:true/);

  const guide = await readFile(join(appRoot, 'V8_DEPLOYMENT.md'), 'utf8');
  assert.match(guide, /ASTINUS_KIOSK_LAN_PORT=8788/);
});
