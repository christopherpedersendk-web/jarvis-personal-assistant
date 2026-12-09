import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../scripts/doctor.mjs';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

test('v8.10.0 runDoctor supports liveSelfInfo in-process checks and emits Danish human-readable labels', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v810-doctor-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const envFile = join(dir, '.env');
  await writeFile(envFile, 'JARVIS_HOST=127.0.0.1\n', { mode: 0o600 });

  const report = await runDoctor({
    env: {
      JARVIS_HOST: '127.0.0.1',
      JARVIS_PORT: '8787',
      JARVIS_TRUST_PROXY: 'yes',
      JARVIS_ACCESS_TOKEN: 'v810-master-token-strong-32-chars-ok',
      ASTINUS_SECRETS_KEY: 'v810-secrets-key-strong-32-chars-ok',
      ASTINUS_BACKUP_KEY: 'v810-backup-key-strong-32-chars-ok',
    },
    dataDir: dir,
    envFilePath: envFile,
    probeLiveHealth: false,
    probeV8Stack: true,
    liveSelfInfo: {
      version: '8.10.0',
      oauthEnabled: true,
      registeredClientsCount: 2,
    },
  });

  const liveHealth = report.checks.find(c => c.id === 'live_health');
  assert.ok(liveHealth);
  assert.equal(liveHealth.level, 'green');
  assert.match(liveHealth.detail, /v8\.10\.0/);
  assert.equal(liveHealth.label, 'ASTINUS Core live-status');

  const oauthCheck = report.checks.find(c => c.id === 'agent_hub_oauth');
  assert.ok(oauthCheck);
  assert.equal(oauthCheck.level, 'green');
  assert.match(oauthCheck.detail, /2 OAuth-klienter/);
  assert.equal(oauthCheck.label, 'Agent Hub & OAuth 2.1 (ChatGPT Connector)');

  // Every check has a non-empty Danish label
  for (const check of report.checks) {
    assert.ok(typeof check.label === 'string' && check.label.length >= 4, `missing label on ${check.id}`);
  }
});

test('v8.10.0 Live Server Doctor UI panel exists in Sikkerhed & Backup tab and is wired safely in view-agents.js', async () => {
  const html = await readFile(join(appRoot, 'public/index.html'), 'utf8');
  const js = await readFile(join(appRoot, 'public/view-agents.js'), 'utf8');

  for (const id of ['security-doctor-card', 'security-doctor-pill', 'security-doctor-checks', 'security-doctor-refresh-btn']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  assert.ok(js.includes("api('/api/security/doctor')"), 'view-agents.js must query /api/security/doctor');
  assert.ok(js.includes("byId('security-doctor-refresh-btn')"), 'view-agents.js must wire refresh button');
});
