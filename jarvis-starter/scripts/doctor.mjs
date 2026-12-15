#!/usr/bin/env node
// ASTINUS v8.8.0 — Production Deployment Doctor (`npm run doctor` / `npm run doctor -- --json`).
// Checks Node version, key separation, 0600 file permissions, AES-256-GCM vault decryption,
// latest encrypted backup SHA-256 verification + isolated restore dry-run, live /health,
// and the full v8 stack: local Ollama model availability, Privacy Firewall mode,
// GitHub Project Broker, Agent Hub OAuth 2.1 + PKCE discovery, and Offsite Backup readiness.

import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { freemem, tmpdir, totalmem } from 'node:os';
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

function modelMatchesTag(configuredModel, tagName) {
  const want = String(configuredModel || '').trim().toLowerCase();
  const have = String(tagName || '').trim().toLowerCase();
  if (!want || !have) return false;
  return have === want || have === `${want}:latest` || want === `${have}:latest` || have.startsWith(`${want}:`);
}

const CHECK_LABELS = Object.freeze({
  node_version: 'Node.js-runtime',
  env_permissions: '.env filrettigheder',
  master_token: 'Ejer-adgangskode',
  key_separation: 'Nøgleadskillelse (vault & backup)',
  data_permissions: 'Datafiler (0600-rettigheder)',
  encrypted_vault: 'Krypteret konfigurationsboks (AES-256-GCM)',
  encrypted_backup: 'Krypteret backup & restore-test',
  network_topology: 'Netværkstopologi & LAN Kiosk',
  live_health: 'ASTINUS Core live-status',
  ollama_local: 'Lokal Ollama & hentet model',
  privacy_firewall: 'Privatlivs-firewall (e-mail, dokumenter & chat)',
  github_broker: 'GitHub Projekt-Broker',
  agent_hub_oauth: 'Agent Hub & OAuth 2.1 (ChatGPT Connector)',
  lan_agent: 'Lokal LAN-agent (netværk, Pi-hole & Smart Home)',
  offsite_backup: 'Offsite backup-synk (WebDAV/NAS)',
});

export async function runDoctor({
  env = process.env,
  dataDir = null,
  envFilePath = null,
  probeLiveHealth = true,
  probeV8Stack = probeLiveHealth,
  liveBaseUrl = null,
  liveSelfInfo = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const resolvedDataDir = dataDir || resolve(appRoot, env.JARVIS_DATA_DIR || 'data');
  const resolvedEnvPath = envFilePath || join(appRoot, '.env');
  const checks = [];
  const push = (id, level, detail) => checks.push({ id, label: CHECK_LABELS[id] || id, level, detail });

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

  // 3. Data file permissions (including v8 Agent Hub, OAuth 2.1, Password Vault & browser sessions)
  const dataFiles = [
    'state.json',
    'private-settings.json',
    'encrypted-config.json',
    'security-audit.jsonl',
    'agent-hub.json',
    'oauth-clients.json',
    'password-vault.enc.json',
    'browser-sessions.json',
    'conversation-archive.sqlite',
    'document-vault.sqlite',
    'high-churn.sqlite',
  ];
  const badPerms = [];
  for (const name of dataFiles) {
    const m = await checkFileMode(join(resolvedDataDir, name));
    if (!m.safe) badPerms.push(`${name}=${m.mode}`);
  }
  push('data_permissions', badPerms.length === 0 ? 'green' : 'red', badPerms.length === 0 ? 'Alle eksisterende datafiler har sikre 0600-rettigheder' : `For åbne filrettigheder: ${badPerms.join(', ')}`);

  // 4. Encrypted vault readability
  const primaryVaultKey = secretsKey || accessToken;
  let loadedVault = null;
  if (primaryVaultKey.length >= 16) {
    try {
      const vault = new EncryptedConfigVault({
        filePath: join(resolvedDataDir, 'encrypted-config.json'),
        primaryKey: primaryVaultKey,
        fallbackKeys: [env.ASTINUS_SECRETS_PREVIOUS_KEY, accessToken].filter(Boolean),
      });
      await vault.load();
      loadedVault = vault;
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

  const targetBaseUrl = liveBaseUrl || `http://127.0.0.1:${port}`;
  let liveRunning = false;

  // 7. Optional live /health probe (or in-process liveSelfInfo)
  if (liveSelfInfo && typeof liveSelfInfo === 'object') {
    liveRunning = true;
    push('live_health', 'green', `Kører live (v${liveSelfInfo.version || '?'})`);
  } else if (probeLiveHealth) {
    try {
      const res = await fetchImpl(`${targetBaseUrl}/health`, { signal: AbortSignal.timeout(1500) });
      const data = await res.json().catch(() => ({}));
      liveRunning = res.ok;
      push('live_health', res.ok ? 'green' : 'yellow', res.ok ? `Kører live (v${data.version || '?'})` : `HTTP ${res.status}`);
    } catch {
      push('live_health', 'yellow', `Ingen kørende instans på ${targetBaseUrl} lige nu`);
    }
  }

  // 8. Extended v8 stack checks (Ollama Privacy Firewall, GitHub Broker, OAuth 2.1 MCP Connector, Offsite Backup)
  if (probeV8Stack) {
    const vaultEnv = loadedVault?.toEnvOverrides?.() || {};
    const effectiveEnv = { ...env, ...vaultEnv };
    const ollamaUrl = String(effectiveEnv.OLLAMA_BASE_URL || '').trim().replace(/\/+$/, '');
    const ollamaModel = String(effectiveEnv.OLLAMA_MODEL || 'llama3.2:3b').trim();
    const privacyMode = String(effectiveEnv.ASTINUS_EMAIL_PRIVACY_MODE || 'local_screened').trim();

    let ollamaReachable = false;
    let ollamaModelPresent = false;
    if (!ollamaUrl) {
      push(
        'ollama_local',
        privacyMode === 'local_only' ? 'red' : 'yellow',
        privacyMode === 'local_only'
          ? 'OLLAMA_BASE_URL mangler mens ASTINUS_EMAIL_PRIVACY_MODE=local_only (fail-closed vil blokere e-mail/dokumenter)'
          : 'Lokal Ollama ikke konfigureret endnu (sæt OLLAMA_BASE_URL i .env eller Integrationer)',
      );
    } else {
      try {
        const res = await fetchImpl(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          const models = Array.isArray(data?.models) ? data.models.map(m => String(m?.name || '')) : [];
          ollamaReachable = true;
          ollamaModelPresent = models.some(name => modelMatchesTag(ollamaModel, name));
          push(
            'ollama_local',
            ollamaModelPresent ? 'green' : 'yellow',
            ollamaModelPresent
              ? `Ollama aktiv (${ollamaUrl}) · model ${ollamaModel} klar (${models.length} installeret)`
              : `Ollama aktiv (${ollamaUrl}), men modellen "${ollamaModel}" er ikke hentet endnu — kør: ollama pull ${ollamaModel}`,
          );
        } else {
          push('ollama_local', privacyMode === 'local_only' ? 'red' : 'yellow', `Ollama svarede HTTP ${res.status} på ${ollamaUrl}`);
        }
      } catch {
        push(
          'ollama_local',
          privacyMode === 'local_only' ? 'red' : 'yellow',
          `Kan ikke nå Ollama på ${ollamaUrl} (start Ollama for lokal privat chat & e-mail-firewall)`,
        );
      }
    }

    const privacyLevel = privacyMode === 'local_only'
      ? (ollamaReachable && ollamaModelPresent ? 'green' : 'red')
      : privacyMode === 'local_screened'
        ? (ollamaReachable ? 'green' : 'yellow')
        : 'yellow';
    push(
      'privacy_firewall',
      privacyLevel,
      `Privatlivstilstand: ${privacyMode}${ollamaReachable ? ' · lokal Ollama-screening aktiv' : ' · kører kun mønster-redaktion indtil Ollama starter'}`,
    );

    const gh = loadedVault?.githubHubPublic?.() || null;
    if (gh?.ready) {
      push('github_broker', 'green', `GitHub Projekt-Broker aktiv (${gh.allowedRepos.length} allowlistede repos)`);
    } else if (gh?.hasToken) {
      push('github_broker', 'yellow', `GitHub PAT gemt krypteret, men ${gh.enabled ? 'mangler allowlistede repos' : 'Broker er deaktiveret'}`);
    } else {
      push('github_broker', 'yellow', 'GitHub Projekt-Broker ikke konfigureret endnu (kan tilføjes under Agenter → Agent Hub)');
    }

    const trustProxy = String(effectiveEnv.JARVIS_TRUST_PROXY || '').toLowerCase() === 'yes';
    const peersCount = loadedVault?.listAgentPeers?.()?.length || 0;
    if (liveSelfInfo && typeof liveSelfInfo === 'object') {
      const oauthOk = Boolean(liveSelfInfo.oauthEnabled);
      const clientsCount = Number(liveSelfInfo.registeredClientsCount || 0);
      push(
        'agent_hub_oauth',
        oauthOk && trustProxy ? 'green' : 'yellow',
        oauthOk
          ? `OAuth 2.1 + PKCE S256 live (${peersCount} peers · ${clientsCount} OAuth-klienter) · JARVIS_TRUST_PROXY=${trustProxy ? 'yes (Tailscale Funnel klar)' : 'no (sæt yes bag HTTPS-tunnel)'}`
          : `Agent Hub (${peersCount} peers) · OAuth 2.1 deaktiveret`,
      );
    } else if (liveRunning || liveBaseUrl) {
      try {
        const [prmRes, asmRes] = await Promise.all([
          fetchImpl(`${targetBaseUrl}/.well-known/oauth-protected-resource`, { signal: AbortSignal.timeout(1500) }),
          fetchImpl(`${targetBaseUrl}/.well-known/oauth-authorization-server`, { signal: AbortSignal.timeout(1500) }),
        ]);
        const asm = asmRes.ok ? await asmRes.json().catch(() => ({})) : {};
        const pkceOk = Array.isArray(asm?.code_challenge_methods_supported) && asm.code_challenge_methods_supported.includes('S256');
        const oauthOk = prmRes.ok && asmRes.ok && pkceOk;
        push(
          'agent_hub_oauth',
          oauthOk && trustProxy ? 'green' : 'yellow',
          oauthOk
            ? `OAuth 2.1 + PKCE S256 live (${peersCount} peers) · JARVIS_TRUST_PROXY=${trustProxy ? 'yes (Tailscale Funnel klar)' : 'no (sæt yes bag HTTPS-tunnel)'}`
            : `OAuth 2.1 discovery svarede uventet (PRM=${prmRes.status}, ASM=${asmRes.status})`,
        );
      } catch {
        push('agent_hub_oauth', 'yellow', `Agent Hub (${peersCount} peers) · OAuth 2.1 discovery ikke verificeret live`);
      }
    } else {
      push(
        'agent_hub_oauth',
        trustProxy ? 'green' : 'yellow',
        `Agent Hub (${peersCount} peers) · JARVIS_TRUST_PROXY=${trustProxy ? 'yes (klar til Tailscale Funnel + ChatGPT OAuth 2.1)' : 'no (sæt yes før Tailscale Funnel)'}`,
      );
    }

    const lanUrl = String(effectiveEnv.JARVIS_LAN_AGENT_URL || '').trim().replace(/\/+$/, '');
    const lanReadToken = String(effectiveEnv.JARVIS_LAN_READ_TOKEN || '').trim();
    const lanWriteToken = String(effectiveEnv.JARVIS_LAN_WRITE_TOKEN || '').trim();
    if (!lanUrl || lanReadToken.length < 32) {
      push('lan_agent', 'yellow', 'Lokal LAN-agent ikke konfigureret endnu (kør bootstrap-local-server.sh for co-located LAN-agent på 127.0.0.1:8790)');
    } else {
      try {
        const res = await fetchImpl(`${lanUrl}/health`, {
          headers: { Authorization: `Bearer ${lanReadToken}` },
          signal: AbortSignal.timeout(1500),
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          const writeStatus = lanWriteToken.length >= 32 ? 'skub/skriv aktiv' : 'kun læsning';
          const haStatus = data.capabilities?.homeAssistantConfigured ? 'HA aktiv' : 'HA ikke opsat';
          const piStatus = data.capabilities?.piholeConfigured ? 'Pi-hole aktiv' : 'Pi-hole ikke opsat';
          push('lan_agent', 'green', `Aktiv på ${lanUrl} (${data.hostname || 'lokal'}) · ${writeStatus} · ${haStatus} · ${piStatus} · ${data.knownDevicesCount ?? 0} kendte enheder`);
        } else {
          push('lan_agent', 'yellow', `LAN-agent svarede HTTP ${res.status} på ${lanUrl}`);
        }
      } catch {
        push('lan_agent', 'yellow', `Kan ikke nå LAN-agent på ${lanUrl} (tjek: sudo systemctl status astinus-lan-agent)`);
      }
    }

    const offsite = loadedVault?.offsiteBackupPublic?.() || null;
    if (offsite?.enabled && offsite?.configured) {
      const okSync = !offsite.lastError;
      push(
        'offsite_backup',
        okSync ? 'green' : 'yellow',
        okSync
          ? `Offsite WebDAV backup aktiv${offsite.lastSyncedAt ? ` (senest: ${offsite.lastSyncedAt})` : ''}`
          : `Offsite WebDAV backup har advarsel: ${offsite.lastError}`,
      );
    } else {
      push('offsite_backup', 'yellow', 'Offsite backup ikke aktiveret endnu (lokale krypterede .astbak kører stadig)');
    }
  }

  // 9. System RAM headroom (8 GB astinus-local budget telemetry)
  const totalMb = Math.round(totalmem() / (1024 * 1024));
  const freeMb = Math.round(freemem() / (1024 * 1024));
  const freePct = totalMb > 0 ? Math.round((freeMb / totalMb) * 100) : 0;
  const memLevel = freePct >= 15 ? 'green' : freePct >= 5 ? 'yellow' : 'red';
  push('system_memory', memLevel, `RAM: ${freeMb} MB fri af ${totalMb} MB (${freePct}% fri)`);

  const hasRed = checks.some(c => c.level === 'red');
  const hasYellow = checks.some(c => c.level === 'yellow');
  return {
    ok: !hasRed,
    overall: hasRed ? 'red' : hasYellow ? 'yellow' : 'green',
    checks,
  };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const asJson = process.argv.includes('--json');
  const result = await runDoctor();
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const icon = level => level === 'green' ? 'PASS' : level === 'yellow' ? 'WARN' : 'FAIL';
    console.log(`ASTINUS Deployment Doctor — status: ${result.overall.toUpperCase()}`);
    for (const c of result.checks) {
      console.log(`  [${icon(c.level)}] ${c.id}: ${c.detail}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}
