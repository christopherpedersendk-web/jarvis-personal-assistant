import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EncryptedBackupService, decryptBackupEnvelope } from '../encrypted-backup.mjs';
import { SecurityAuditLog, runSecurityPostureAudit } from '../security-audit.mjs';
import { McpRegistryService } from '../mcp-registry.mjs';

test('v7.9.0 EncryptedBackupService encrypts with AES-256-GCM (0600), verifies SHA-256, rotates keepLast, skips symlinks, and restores cleanly', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-backup-test-'));
  const restoreDir = await mkdtemp(join(tmpdir(), 'astinus-restore-test-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(restoreDir, { recursive: true, force: true });
  });

  const secretPayload = JSON.stringify({ schemaVersion: 1, note: 'SUPER_SECRET_HOUSEHOLD_DATA_999' });
  await writeFile(join(dir, 'state.json'), secretPayload, { mode: 0o600 });
  await writeFile(join(dir, 'encrypted-config.json'), JSON.stringify({ encrypted: true, ciphertext: 'abc' }), { mode: 0o600 });
  // Symlink for private-settings.json must be skipped safely!
  await symlink('/etc/hostname', join(dir, 'private-settings.json'));

  let tickTime = new Date('2026-12-08T02:00:00.000Z'); // 03:00 Europe/Copenhagen
  const svc = new EncryptedBackupService({
    dataDir: dir,
    getKeys: () => ['my-strong-backup-key-2026-astinus'],
    keepLast: 2,
    scheduleHour: 3,
    now: () => tickTime,
  });

  const b1 = await svc.createBackup({ label: 'manual' });
  assert.equal(b1.encrypted, true);
  assert.equal(b1.alg, 'aes-256-gcm');
  assert.equal(b1.fileCount, 2); // state.json + encrypted-config.json; symlink skipped!

  const rawFile = join(dir, 'backups', b1.filename);
  assert.equal((await stat(rawFile)).mode & 0o777, 0o600);
  const rawContent = await readFile(rawFile, 'utf8');
  assert.equal(rawContent.includes('SUPER_SECRET_HOUSEHOLD_DATA_999'), false);

  // Wrong key fails authentication
  assert.throws(() => decryptBackupEnvelope(JSON.parse(rawContent), ['wrong-backup-key-0000000000']), /Kunne ikke dekryptere/);

  // Tampering ciphertext fails GCM auth tag
  const tampered = JSON.parse(rawContent);
  tampered.ciphertext = `${tampered.ciphertext.slice(0, -4)}AAAA`;
  assert.throws(() => decryptBackupEnvelope(tampered, ['my-strong-backup-key-2026-astinus']), /Kunne ikke dekryptere/);

  // Verify + Restore into clean directory
  const verified = await svc.verifyBackup(b1.filename);
  assert.equal(verified.ok, true);
  assert.equal(verified.fileCount, 2);

  const restored = await svc.restoreBackup(b1.filename, { targetDir: restoreDir });
  assert.equal(restored.ok, true);
  assert.equal(await readFile(join(restoreDir, 'state.json'), 'utf8'), secretPayload);
  assert.equal((await stat(join(restoreDir, 'state.json'))).mode & 0o777, 0o600);

  // Path traversal rejected
  await assert.rejects(() => svc.verifyBackup('../../etc/passwd'), /Ugyldigt backup-filnavn/);

  // Scheduled tick creates nightly backup once per Copenhagen day, and retention prunes to keepLast=2
  tickTime = new Date('2026-12-08T02:05:00.000Z');
  const nightly1 = await svc.tick();
  assert.equal(nightly1?.label, 'nightly');
  assert.equal(await svc.tick(), null); // already ran today

  tickTime = new Date('2026-12-09T02:05:00.000Z');
  await svc.tick();
  const list = await svc.listBackups();
  assert.equal(list.length, 2);
});

test('v7.9.0 SecurityAuditLog redacts secret-named detail keys, writes 0600 JSONL, and runSecurityPostureAudit detects loose permissions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-audit-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const auditPath = join(dir, 'security-audit.jsonl');
  const log = new SecurityAuditLog({ filePath: auditPath });
  await log.load();

  log.record('login_failed', { token: 'should-never-be-logged', password: 'nope', reason: 'bad_pw' }, { severity: 'warn', ip: '127.0.0.1' });
  log.record('csrf_origin_blocked', { path: '/api/config/center' }, { severity: 'high', ip: '127.0.0.1' });
  await log.flush();

  assert.equal((await stat(auditPath)).mode & 0o777, 0o600);
  const diskText = await readFile(auditPath, 'utf8');
  assert.equal(diskText.includes('should-never-be-logged'), false);
  assert.equal(diskText.includes('nope'), false);
  assert.match(diskText, /bad_pw/);

  const summary = log.summary();
  assert.equal(summary.failedAuth24h, 1);
  assert.equal(summary.blockedCsrf24h, 1);
  assert.equal(summary.highEvents24h, 1);

  // Posture audit: safe 0600 vs loose 0644 state.json
  const stateFile = join(dir, 'state.json');
  await writeFile(stateFile, '{}', { mode: 0o600 });
  const good = await runSecurityPostureAudit({
    host: '127.0.0.1',
    accessToken: 'very-long-strong-master-token-32-chars',
    dataDir: dir,
    configVault: {
      publicSnapshot: () => ({ encryption: { keySource: 'ASTINUS_SECRETS_KEY' } }),
      listKioskDevices: () => [],
    },
    backupService: { listBackups: async () => [{ createdAt: new Date().toISOString() }] },
    env: {},
  });
  assert.equal(good.score, 100);
  assert.equal(good.overall, 'green');

  await chmod(stateFile, 0o644);
  const bad = await runSecurityPostureAudit({
    host: '127.0.0.1',
    accessToken: 'very-long-strong-master-token-32-chars',
    dataDir: dir,
    env: {},
  });
  assert.equal(bad.overall, 'red');
  assert.equal(bad.checks.find(c => c.id === 'file_permissions')?.level, 'red');
});

test('v7.9.0 MCP Registry hardening blocks direct shell spawning and internal ASTINUS secret env forwarding', async () => {
  const state = { mcpRegistry: { servers: [], approvals: [] } };
  const mcp = new McpRegistryService({ state, save: async () => {}, transact: async (_k, fn) => fn() });

  // Direct shells rejected
  for (const shellCmd of ['bash', '/bin/sh', 'zsh', 'powershell']) {
    await assert.rejects(
      () => mcp.addServer({ name: 'Bad', transport: 'stdio', command: shellCmd, args: ['-c', 'id'] }),
      /Direkte shell-kommando.*blokeret/,
    );
  }

  // Internal ASTINUS secrets rejected in authEnvVar and allowedEnvVars
  for (const secretVar of ['JARVIS_ACCESS_TOKEN', 'ASTINUS_SECRETS_KEY', 'ASTINUS_BACKUP_KEY', 'OPENAI_API_KEY', 'JARVIS_IMAP_PASSWORD']) {
    await assert.rejects(
      () => mcp.addServer({ name: 'Leaky', transport: 'http', url: 'https://mcp.example.com/rpc', authEnvVar: secretVar }),
      /Intern ASTINUS-hemmelighed/,
    );
    await assert.rejects(
      () => mcp.addServer({ name: 'LeakyStdio', transport: 'stdio', command: 'node', args: ['srv.js'], allowedEnvVars: [secretVar] }),
      /Intern ASTINUS-hemmelighed/,
    );
  }

  // Legitimate dedicated MCP env var still allowed
  const ok = await mcp.addServer({
    name: 'ValidHA',
    transport: 'http',
    url: 'http://192.168.1.50:8123/mcp',
    authEnvVar: 'HA_MCP_TOKEN',
  });
  assert.equal(ok.authEnvVar, 'HA_MCP_TOKEN');
});
