import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { EncryptedConfigVault } from '../secret-vault.mjs';
import { EncryptedBackupService } from '../encrypted-backup.mjs';
import { runDoctor } from '../scripts/doctor.mjs';
import {
  generateHardenedEnv,
  provisionLocalServer,
  renderBootstrapShellScript,
} from '../scripts/provision-local-server.mjs';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test('v8.8.0 provisionLocalServer generates hardened 0600 .env with 3 separated keys, 0700 data dir, and never overwrites existing .env without force', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v88-provision-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const envPath = join(dir, 'shared', '.env');
  const dataDir = join(dir, 'shared', 'data');

  // Dry-run does not create files
  const dry = await provisionLocalServer({ envPath, dataDir, dryRun: true, ollamaModel: 'qwen2.5:7b', privacyMode: 'local_only' });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.wouldCreateEnv, true);
  assert.equal(dry.settings.ollamaModel, 'qwen2.5:7b');
  assert.equal(dry.settings.privacyMode, 'local_only');

  // First real run creates 0600 .env and 0700 dataDir
  const first = await provisionLocalServer({ envPath, dataDir, ollamaModel: 'llama3.2:3b', privacyMode: 'local_screened' });
  assert.equal(first.created, true);
  assert.equal((await stat(envPath)).mode & 0o777, 0o600);
  assert.equal((await stat(dataDir)).mode & 0o777, 0o700);

  const envContent = await readFile(envPath, 'utf8');
  assert.match(envContent, /JARVIS_TRUST_PROXY=yes/);
  assert.match(envContent, /OLLAMA_BASE_URL=http:\/\/127\.0\.0\.1:11434/);
  assert.match(envContent, /OLLAMA_MODEL=llama3\.2:3b/);
  assert.match(envContent, /ASTINUS_EMAIL_PRIVACY_MODE=local_screened/);

  const accessToken = envContent.match(/^JARVIS_ACCESS_TOKEN=(.+)$/m)?.[1];
  const secretsKey = envContent.match(/^ASTINUS_SECRETS_KEY=(.+)$/m)?.[1];
  const backupKey = envContent.match(/^ASTINUS_BACKUP_KEY=(.+)$/m)?.[1];
  assert.ok(accessToken && accessToken.length >= 48);
  assert.ok(secretsKey && secretsKey.length >= 64);
  assert.ok(backupKey && backupKey.length >= 64);
  assert.notEqual(accessToken, secretsKey);
  assert.notEqual(secretsKey, backupKey);
  assert.notEqual(accessToken, backupKey);

  // Second run without force preserves existing .env verbatim
  const second = await provisionLocalServer({ envPath, dataDir, ollamaModel: 'mistral:7b' });
  assert.equal(second.created, false);
  assert.equal(second.skippedExistingEnv, true);
  assert.equal(await readFile(envPath, 'utf8'), envContent);

  // Invalid model or credentialed Ollama URL rejected
  assert.throws(() => generateHardenedEnv({ ollamaModel: 'bad model; rm -rf /' }), /Ugyldigt Ollama-modelnavn/);
  assert.throws(() => generateHardenedEnv({ ollamaUrl: 'http://user:pass@127.0.0.1:11434' }), /Ollama URL/);
});

test('v8.8.0 Extended Deployment Doctor probes Ollama models, Privacy Firewall fail-closed alert, GitHub Broker, and OAuth 2.1 discovery', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v88-doctor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // Mock local Ollama (/api/tags) + mock ASTINUS live OAuth 2.1 + /health server
  let pulledModels = ['llama3.2:3b'];
  const mockOllama = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: pulledModels.map(name => ({ name })) }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => mockOllama.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockOllama.close(resolve)));
  const ollamaPort = mockOllama.address().port;

  const mockAstinus = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/health') return res.end(JSON.stringify({ ok: true, version: '8.8.0' }));
    if (req.url === '/.well-known/oauth-protected-resource') return res.end(JSON.stringify({ resource: 'http://127.0.0.1/api/agent-hub/mcp' }));
    if (req.url === '/.well-known/oauth-authorization-server') return res.end(JSON.stringify({ code_challenge_methods_supported: ['S256'] }));
    res.end('{}');
  });
  await new Promise(resolve => mockAstinus.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockAstinus.close(resolve)));
  const astinusPort = mockAstinus.address().port;

  const envFile = join(dir, '.env');
  await writeFile(envFile, 'JARVIS_HOST=127.0.0.1\n', { mode: 0o600 });
  await writeFile(join(dir, 'oauth-clients.json'), '{"version":1,"clients":[]}', { mode: 0o600 });

  const env = {
    JARVIS_HOST: '127.0.0.1',
    JARVIS_PORT: String(astinusPort),
    JARVIS_TRUST_PROXY: 'yes',
    JARVIS_ACCESS_TOKEN: 'v88-master-token-strong-32-chars-ok',
    ASTINUS_SECRETS_KEY: 'v88-secrets-key-strong-32-chars-ok',
    ASTINUS_BACKUP_KEY: 'v88-backup-key-strong-32-chars-ok',
    OLLAMA_BASE_URL: `http://127.0.0.1:${ollamaPort}`,
    OLLAMA_MODEL: 'llama3.2:3b',
    ASTINUS_EMAIL_PRIVACY_MODE: 'local_only',
  };

  const vault = new EncryptedConfigVault({
    filePath: join(dir, 'encrypted-config.json'),
    primaryKey: env.ASTINUS_SECRETS_KEY,
  });
  await vault.load();
  await vault.updateGithubHub({
    enabled: true,
    token: 'github_pat_v88_doctor_test_token_123456',
    allowedRepos: ['owner/repo'],
  });

  const backupSvc = new EncryptedBackupService({ dataDir: dir, getKeys: () => [env.ASTINUS_BACKUP_KEY] });
  await backupSvc.createBackup({ label: 'v88-seed' });

  const report = await runDoctor({
    env,
    dataDir: dir,
    envFilePath: envFile,
    probeLiveHealth: true,
    probeV8Stack: true,
    liveBaseUrl: `http://127.0.0.1:${astinusPort}`,
  });
  assert.equal(report.ok, true);
  assert.equal(report.checks.find(c => c.id === 'ollama_local')?.level, 'green');
  assert.equal(report.checks.find(c => c.id === 'privacy_firewall')?.level, 'green');
  assert.equal(report.checks.find(c => c.id === 'github_broker')?.level, 'green');
  assert.equal(report.checks.find(c => c.id === 'agent_hub_oauth')?.level, 'green');

  // When model is missing and privacy mode is local_only, privacy_firewall flags red!
  pulledModels = [];
  const missingModel = await runDoctor({
    env,
    dataDir: dir,
    envFilePath: envFile,
    probeLiveHealth: false,
    probeV8Stack: true,
  });
  assert.equal(missingModel.checks.find(c => c.id === 'ollama_local')?.level, 'yellow');
  assert.equal(missingModel.checks.find(c => c.id === 'privacy_firewall')?.level, 'red');
  assert.equal(missingModel.ok, false);

  // Loose permissions on oauth-clients.json caught by data_permissions
  await chmod(join(dir, 'oauth-clients.json'), 0o644);
  const badPerms = await runDoctor({ env, dataDir: dir, envFilePath: envFile, probeLiveHealth: false, probeV8Stack: false });
  assert.equal(badPerms.checks.find(c => c.id === 'data_permissions')?.level, 'red');
});

test('v8.8.0 Turnkey bootstrap script and systemd doctor timer enforce non-root hardening', async () => {
  const script = renderBootstrapShellScript({ ollamaModel: 'qwen2.5:7b', tailscaleMode: 'funnel' });
  assert.match(script, /set -euo pipefail/);
  assert.match(script, /useradd --system/);
  assert.match(script, /tailscale funnel --bg 8787/);
  assert.match(script, /ollama pull/);
  assert.match(script, /astinus-doctor\.timer/);

  const diskScript = await readFile(join(appRoot, 'deploy/bootstrap-local-server.sh'), 'utf8');
  assert.match(diskScript, /provision-local-server\.mjs/);

  const doctorService = await readFile(join(appRoot, 'deploy/systemd/astinus-doctor.service'), 'utf8');
  assert.match(doctorService, /NoNewPrivileges=true/);
  assert.match(doctorService, /User=astinus/);
  assert.match(doctorService, /UMask=0077/);

  const doctorTimer = await readFile(join(appRoot, 'deploy/systemd/astinus-doctor.timer'), 'utf8');
  assert.match(doctorTimer, /OnCalendar=/);

  const compose = await readFile(join(appRoot, 'deploy/compose.yaml'), 'utf8');
  assert.match(compose, /JARVIS_TRUST_PROXY:\s*"yes"/);
  assert.match(compose, /healthcheck:/);
});
