#!/usr/bin/env node
// ASTINUS v8.8.0 — Turnkey Local-Server Provisioning CLI (`npm run provision`).
// Generates a hardened 0600 .env with separated keys (master token, vault key, backup key),
// creates 0700 data directories, and renders an idempotent Linux bootstrap script for
// ASTINUS + Ollama + Tailscale Funnel/Serve + hardened systemd units + encrypted backups.

import { randomBytes } from 'node:crypto';
import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)));

const ALLOWED_PRIVACY_MODES = new Set(['local_only', 'local_screened', 'redact_only']);
const ALLOWED_TAILSCALE_MODES = new Set(['funnel', 'serve', 'none']);

function cleanValue(raw, fallback = '') {
  const text = String(raw ?? '').replace(/[\r\n\x00-\x1f]/g, '').trim();
  return text || fallback;
}

function assertSafeModelName(model) {
  const clean = cleanValue(model, 'llama3.2:3b');
  if (!/^[a-zA-Z0-9._:/-]{2,80}$/.test(clean)) {
    throw new Error(`Ugyldigt Ollama-modelnavn: ${clean}`);
  }
  return clean;
}

function assertSafeLocalUrl(url, fallback = 'http://127.0.0.1:11434') {
  const clean = cleanValue(url, fallback);
  let parsed;
  try { parsed = new URL(clean); } catch { throw new Error(`Ugyldig Ollama URL: ${clean}`); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error(`Ollama URL skal bruge http/https uden brugeroplysninger: ${clean}`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function generateHardenedEnv({
  dataDir = '/opt/astinus/shared/data',
  host = '127.0.0.1',
  port = 8787,
  trustProxy = true,
  ollamaUrl = 'http://127.0.0.1:11434',
  ollamaModel = 'llama3.2:3b',
  privacyMode = 'local_screened',
  kioskLanPort = 8788,
  backupKeep = 14,
  backupHour = 3,
} = {}) {
  const safeMode = ALLOWED_PRIVACY_MODES.has(privacyMode) ? privacyMode : 'local_screened';
  const safeModel = assertSafeModelName(ollamaModel);
  const safeOllama = assertSafeLocalUrl(ollamaUrl);
  const safePort = Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535 ? Number(port) : 8787;
  const safeKioskPort = Number(kioskLanPort) === 0
    ? 0
    : (Number.isInteger(Number(kioskLanPort)) && Number(kioskLanPort) >= 1024 && Number(kioskLanPort) <= 65535 ? Number(kioskLanPort) : 8788);

  const accessToken = randomBytes(24).toString('hex');
  const secretsKey = randomBytes(32).toString('hex');
  const backupKey = randomBytes(32).toString('hex');

  const lines = [
    '# ASTINUS v8.8.0 — Hardened Local Server Configuration (0600 — never commit!)',
    `JARVIS_HOST=${cleanValue(host, '127.0.0.1')}`,
    `JARVIS_PORT=${safePort}`,
    `JARVIS_DATA_DIR=${cleanValue(dataDir, '/opt/astinus/shared/data')}`,
    `JARVIS_UPDATE_STAGING=${join(cleanValue(dataDir, '/opt/astinus/shared/data'), 'update-staging')}`,
    '',
    '# Separated high-entropy keys (master login, AES-256-GCM config vault, encrypted .astbak backups)',
    `JARVIS_ACCESS_TOKEN=${accessToken}`,
    `ASTINUS_SECRETS_KEY=${secretsKey}`,
    `ASTINUS_BACKUP_KEY=${backupKey}`,
    '',
    '# Enable behind Tailscale Serve / Funnel or loopback reverse proxy (required for OAuth 2.1 HTTPS discovery)',
    `JARVIS_TRUST_PROXY=${trustProxy ? 'yes' : 'no'}`,
    '',
    '# Local Ollama Privacy Firewall & Private Local Chat (v8.5.0 / v8.6.0)',
    `OLLAMA_BASE_URL=${safeOllama}`,
    `OLLAMA_MODEL=${safeModel}`,
    `ASTINUS_EMAIL_PRIVACY_MODE=${safeMode}`,
    'ASTINUS_EMAIL_LOCAL_SORT=yes',
    '',
    '# Dedicated LAN-only Kiosk listener for ESP32-S3 4" displays (exposes ONLY /api/kiosk/* + /health)',
    ...(safeKioskPort
      ? ['ASTINUS_KIOSK_LAN_HOST=0.0.0.0', `ASTINUS_KIOSK_LAN_PORT=${safeKioskPort}`]
      : ['# ASTINUS_KIOSK_LAN_PORT=8788']),
    '',
    '# Nightly AES-256-GCM encrypted backups (Copenhagen time)',
    `ASTINUS_BACKUP_KEEP=${Math.max(3, Math.min(90, Number(backupKeep) || 14))}`,
    `ASTINUS_BACKUP_HOUR=${Math.max(0, Math.min(23, Number(backupHour) || 3))}`,
    '',
    '# Optional cloud LLM keys (can also be added live in the encrypted Web Config Center)',
    '# OPENAI_API_KEY=',
    '# GEMINI_API_KEY=',
    '# ANTHROPIC_API_KEY=',
    '',
  ];

  return {
    content: lines.join('\n'),
    keys: {
      accessTokenLength: accessToken.length,
      secretsKeyLength: secretsKey.length,
      backupKeyLength: backupKey.length,
    },
    settings: {
      host: cleanValue(host, '127.0.0.1'),
      port: safePort,
      dataDir: cleanValue(dataDir, '/opt/astinus/shared/data'),
      trustProxy: Boolean(trustProxy),
      ollamaUrl: safeOllama,
      ollamaModel: safeModel,
      privacyMode: safeMode,
      kioskLanPort: safeKioskPort,
    },
  };
}

export function renderBootstrapShellScript({
  installDir = '/opt/astinus/current',
  sharedDir = '/opt/astinus/shared',
  ollamaModel = 'llama3.2:3b',
  tailscaleMode = 'funnel',
  kioskSubnet = '192.168.1.0/24',
  port = 8787,
  kioskPort = 8788,
} = {}) {
  const safeModel = assertSafeModelName(ollamaModel);
  const safeTsMode = ALLOWED_TAILSCALE_MODES.has(tailscaleMode) ? tailscaleMode : 'funnel';
  const safeInstall = cleanValue(installDir, '/opt/astinus/current');
  const safeShared = cleanValue(sharedDir, '/opt/astinus/shared');
  const safeSubnet = cleanValue(kioskSubnet, '192.168.1.0/24');
  const safePort = Number(port) || 8787;
  const safeKioskPort = Number(kioskPort) || 8788;

  const tailscaleStep = safeTsMode === 'funnel'
    ? `tailscale funnel --bg ${safePort} || echo "WARN: Kør 'sudo tailscale funnel --bg ${safePort}' efter 'tailscale up' for ChatGPT OAuth 2.1 MCP Connector."`
    : safeTsMode === 'serve'
      ? `tailscale serve --bg http://127.0.0.1:${safePort} || echo "WARN: Kør 'sudo tailscale serve --bg http://127.0.0.1:${safePort}' efter 'tailscale up'."`
      : 'echo "Tailscale-eksponering sprunget over (tailscaleMode=none)."';

  return `#!/usr/bin/env bash
# ASTINUS v8.8.0 — Idempotent Local Home-Server Bootstrap (Ubuntu 24.04 / Debian 12+)
# Hardens non-root user, 0700/0600 data & .env permissions, Ollama model pull,
# systemd core + weekly doctor timer, UFW LAN-only kiosk rule, and Tailscale HTTPS.
set -euo pipefail

if [[ "\${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "Kør scriptet med sudo: sudo bash $0" >&2
  exit 1
fi

INSTALL_DIR="\${ASTINUS_INSTALL_DIR:-${safeInstall}}"
SHARED_DIR="\${ASTINUS_SHARED_DIR:-${safeShared}}"
DATA_DIR="\${SHARED_DIR}/data"
ENV_FILE="\${SHARED_DIR}/.env"
OLLAMA_MODEL="\${OLLAMA_MODEL:-${safeModel}}"
KIOSK_SUBNET="\${ASTINUS_KIOSK_SUBNET:-${safeSubnet}}"

echo "[1/7] Verificerer Node.js >= 22.6 ..."
if ! command -v node >/dev/null 2>&1; then
  echo "FEJL: Node.js >= 22.6.0 skal være installeret først." >&2
  exit 1
fi
node -e 'const [maj,min]=process.versions.node.split(".").map(Number); if (maj<22 || (maj===22 && min<6)) process.exit(1);'

echo "[2/7] Opretter dedikeret non-root bruger (astinus) og private mapper (0700) ..."
if ! id -u astinus >/dev/null 2>&1; then
  useradd --system --home-dir /opt/astinus --shell /usr/sbin/nologin astinus
fi
mkdir -p "\${SHARED_DIR}" "\${DATA_DIR}"
chown -R astinus:astinus /opt/astinus
chmod 700 "\${SHARED_DIR}" "\${DATA_DIR}"

echo "[3/7] Klargør hærdet 0600 .env + lokal LAN-agent nøgler (overskriver ikke eksisterende) ..."
sudo -u astinus node "\${INSTALL_DIR}/jarvis-starter/scripts/provision-local-server.mjs" \\
  --env-out "\${ENV_FILE}" \\
  --lan-env-out "\${SHARED_DIR}/lan-agent.env" \\
  --data-dir "\${DATA_DIR}" \\
  --ollama-model "\${OLLAMA_MODEL}"
chmod 600 "\${ENV_FILE}" "\${SHARED_DIR}/lan-agent.env"
chown astinus:astinus "\${ENV_FILE}" "\${SHARED_DIR}/lan-agent.env"

if [[ "\${ASTINUS_INSTALL_MOVIA:-0}" == "1" ]]; then
  sudo -u astinus bash "\${INSTALL_DIR}/jarvis-starter/deploy/movia/install.sh" "\${SHARED_DIR}/movia-runtime"
fi

echo "[4/7] Installerer hærdede systemd-tjenester (astinus + lokal LAN-agent + ugentlig doctor-timer) ..."
cp "\${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus.service" /etc/systemd/system/astinus.service
cp "\${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus-lan-agent.service" /etc/systemd/system/astinus-lan-agent.service
cp "\${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus-doctor.service" /etc/systemd/system/astinus-doctor.service
cp "\${INSTALL_DIR}/jarvis-starter/deploy/systemd/astinus-doctor.timer" /etc/systemd/system/astinus-doctor.timer
systemctl daemon-reload
systemctl enable --now astinus-lan-agent.service
systemctl enable --now astinus.service
systemctl restart astinus.service || true
systemctl enable --now astinus-doctor.timer

echo "[5/7] Tjekker lokal Ollama Privacy Firewall (\${OLLAMA_MODEL}) ..."
if command -v ollama >/dev/null 2>&1; then
  systemctl enable --now ollama >/dev/null 2>&1 || true
  ollama pull "\${OLLAMA_MODEL}" || echo "WARN: Kunne ikke hente \${OLLAMA_MODEL} endnu — kør 'ollama pull \${OLLAMA_MODEL}' manuelt."
else
  echo "INFO: Ollama ikke fundet endnu. Installér fra https://ollama.com og kør: ollama pull \${OLLAMA_MODEL}"
fi

echo "[6/7] Konfigurerer Tailscale HTTPS og UFW LAN-kiosk regel ..."
if command -v tailscale >/dev/null 2>&1; then
  ${tailscaleStep}
else
  echo "INFO: Tailscale ikke fundet endnu. Installér Tailscale for nul-port-åbning HTTPS + ChatGPT OAuth 2.1 Connector."
fi
if command -v ufw >/dev/null 2>&1; then
  ufw allow from "\${KIOSK_SUBNET}" to any port ${safeKioskPort} proto tcp comment "ASTINUS ESP32 Kiosk LAN" || true
fi

echo "[7/7] Kører ASTINUS Deployment Doctor ..."
sleep 2
sudo -u astinus node --env-file-if-exists="\${ENV_FILE}" "\${INSTALL_DIR}/jarvis-starter/scripts/doctor.mjs" || true
echo "Færdig! Find din engangs-loginadgangskode i \${ENV_FILE} (JARVIS_ACCESS_TOKEN)."
`;
}

export async function provisionLanAgentEnv({
  lanEnvPath,
  coreEnvPath = '',
  dataDir = '/opt/astinus/shared/data',
  host = '127.0.0.1',
  port = 8790,
  force = false,
  dryRun = false,
} = {}) {
  const resolvedLanEnv = resolve(lanEnvPath);
  const resolvedLanDataDir = resolve(join(dataDir, 'lan-agent'));
  const safeHost = cleanValue(host, '127.0.0.1');
  const safePort = Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535 ? Number(port) : 8790;
  const lanUrl = `http://${safeHost}:${safePort}`;

  let lanEnvExists = false;
  let existingLanContent = '';
  try {
    existingLanContent = await readFile(resolvedLanEnv, 'utf8');
    lanEnvExists = true;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  let readToken = existingLanContent.match(/^JARVIS_LAN_READ_TOKEN=(.+)$/m)?.[1]?.trim() || '';
  let writeToken = existingLanContent.match(/^JARVIS_LAN_WRITE_TOKEN=(.+)$/m)?.[1]?.trim() || '';
  const needCreate = !lanEnvExists || force || readToken.length < 32 || writeToken.length < 32;
  if (needCreate) {
    readToken = randomBytes(32).toString('hex');
    writeToken = randomBytes(32).toString('hex');
  }

  const lanContent = [
    '# ASTINUS v8.11.0 — Co-Located Local LAN Agent Configuration (0600 — loopback only!)',
    `JARVIS_LAN_HOST=${safeHost}`,
    `JARVIS_LAN_PORT=${safePort}`,
    `JARVIS_LAN_DATA_DIR=${resolvedLanDataDir}`,
    `JARVIS_LAN_READ_TOKEN=${readToken}`,
    `JARVIS_LAN_WRITE_TOKEN=${writeToken}`,
    'JARVIS_LAN_ALLOW_HOME_WRITES=yes',
    'JARVIS_LAN_ALLOW_PIHOLE_WRITES=yes',
    '# Optional: add Home Assistant & Pi-hole credentials below when ready',
    '# HOME_ASSISTANT_URL=http://127.0.0.1:8123',
    '# HOME_ASSISTANT_TOKEN=',
    '# PIHOLE_API_URL=http://127.0.0.1/api/stats/summary',
    '# PIHOLE_API_TOKEN=',
    '',
  ].join('\n');

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      wouldCreateLanEnv: needCreate,
      lanEnvPath: resolvedLanEnv,
      lanDataDir: resolvedLanDataDir,
      lanUrl,
    };
  }

  await mkdir(dirname(resolvedLanEnv), { recursive: true });
  await mkdir(resolvedLanDataDir, { recursive: true, mode: 0o700 });
  await chmod(resolvedLanDataDir, 0o700).catch(() => {});

  let created = false;
  if (needCreate) {
    await writeFile(resolvedLanEnv, lanContent, { flag: 'w', mode: 0o600 });
    await chmod(resolvedLanEnv, 0o600).catch(() => {});
    created = true;
  }

  // Non-destructively link JARVIS_LAN_AGENT_URL + tokens into core .env if absent
  let linkedToCoreEnv = false;
  if (coreEnvPath) {
    const resolvedCore = resolve(coreEnvPath);
    try {
      const coreRaw = await readFile(resolvedCore, 'utf8');
      const additions = [];
      if (!/^JARVIS_LAN_AGENT_URL=/m.test(coreRaw)) additions.push(`JARVIS_LAN_AGENT_URL=${lanUrl}`);
      if (!/^JARVIS_LAN_READ_TOKEN=/m.test(coreRaw)) additions.push(`JARVIS_LAN_READ_TOKEN=${readToken}`);
      if (!/^JARVIS_LAN_WRITE_TOKEN=/m.test(coreRaw)) additions.push(`JARVIS_LAN_WRITE_TOKEN=${writeToken}`);
      if (additions.length) {
        const prefix = coreRaw.endsWith('\n') ? '' : '\n';
        const nextCore = `${coreRaw}${prefix}\n# Co-located Local LAN Agent (v8.11.0)\n${additions.join('\n')}\n`;
        await writeFile(resolvedCore, nextCore, { mode: 0o600 });
        await chmod(resolvedCore, 0o600).catch(() => {});
        linkedToCoreEnv = true;
      }
    } catch { /* core .env absent */ }
  }

  return {
    ok: true,
    dryRun: false,
    created,
    linkedToCoreEnv,
    lanEnvPath: resolvedLanEnv,
    lanDataDir: resolvedLanDataDir,
    lanUrl,
  };
}

export async function provisionLocalServer({
  envPath = join(appRoot, '.env'),
  lanEnvPath = '',
  dataDir = join(appRoot, 'data'),
  host = '127.0.0.1',
  port = 8787,
  trustProxy = true,
  ollamaUrl = 'http://127.0.0.1:11434',
  ollamaModel = 'llama3.2:3b',
  privacyMode = 'local_screened',
  kioskLanPort = 8788,
  force = false,
  dryRun = false,
} = {}) {
  const resolvedEnv = resolve(envPath);
  const resolvedData = resolve(dataDir);

  let envExists = false;
  try {
    await access(resolvedEnv);
    envExists = true;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const generated = generateHardenedEnv({
    dataDir: resolvedData,
    host,
    port,
    trustProxy,
    ollamaUrl,
    ollamaModel,
    privacyMode,
    kioskLanPort,
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      wouldCreateEnv: !envExists || force,
      envPath: resolvedEnv,
      dataDir: resolvedData,
      settings: generated.settings,
      keys: generated.keys,
    };
  }

  await mkdir(dirname(resolvedEnv), { recursive: true });
  await mkdir(resolvedData, { recursive: true, mode: 0o700 });
  await chmod(resolvedData, 0o700).catch(() => {});

  let created = false;
  if (!envExists || force) {
    await writeFile(resolvedEnv, generated.content, { flag: force ? 'w' : 'wx', mode: 0o600 });
    await chmod(resolvedEnv, 0o600).catch(() => {});
    created = true;
  }

  let lanAgent = null;
  if (lanEnvPath) {
    lanAgent = await provisionLanAgentEnv({
      lanEnvPath,
      coreEnvPath: resolvedEnv,
      dataDir: resolvedData,
      force,
      dryRun,
    });
  }

  return {
    ok: true,
    dryRun: false,
    created,
    skippedExistingEnv: envExists && !force,
    envPath: resolvedEnv,
    dataDir: resolvedData,
    settings: generated.settings,
    keys: created ? generated.keys : null,
    lanAgent,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') opts.force = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-trust-proxy') opts.trustProxy = false;
    else if (arg === '--env-out' && argv[i + 1]) opts.envPath = argv[++i];
    else if (arg === '--lan-env-out' && argv[i + 1]) opts.lanEnvPath = argv[++i];
    else if (arg === '--data-dir' && argv[i + 1]) opts.dataDir = argv[++i];
    else if (arg === '--ollama-url' && argv[i + 1]) opts.ollamaUrl = argv[++i];
    else if (arg === '--ollama-model' && argv[i + 1]) opts.ollamaModel = argv[++i];
    else if (arg === '--privacy-mode' && argv[i + 1]) opts.privacyMode = argv[++i];
    else if (arg === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (arg === '--kiosk-port' && argv[i + 1]) opts.kioskLanPort = Number(argv[++i]);
  }
  return opts;
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = await provisionLocalServer(opts);
  if (result.dryRun) {
    console.log(`[DRY-RUN] Ville oprette .env: ${result.wouldCreateEnv ? 'ja' : 'nej (findes allerede)'}`);
    console.log(`  envPath:  ${result.envPath}`);
    console.log(`  dataDir:  ${result.dataDir}`);
    console.log(`  ollama:   ${result.settings.ollamaUrl} (${result.settings.ollamaModel}, mode=${result.settings.privacyMode})`);
  } else if (result.created) {
    console.log(`Oprettet hærdet 0600 .env på ${result.envPath} med 3 adskilte nøgler.`);
    console.log(`Datamappe (0700): ${result.dataDir}`);
    console.log(`Ollama Privacy Firewall: ${result.settings.ollamaUrl} · model ${result.settings.ollamaModel} (${result.settings.privacyMode})`);
    if (result.lanAgent) console.log(`Lokal LAN-agent konfigureret: ${result.lanAgent.lanUrl} (${result.lanAgent.lanEnvPath})`);
    console.log('Næste trin: start ASTINUS og kør "npm run doctor" for fuld sundhedskontrol.');
  } else {
    console.log(`Eksisterende .env på ${result.envPath} blev bevaret uændret (brug --force for at genskabe).`);
    if (result.lanAgent?.linkedToCoreEnv) console.log(`Lokal LAN-agent linket ind i ${result.envPath} (${result.lanAgent.lanUrl}).`);
    console.log(`Datamappe (0700) verificeret: ${result.dataDir}`);
  }
}
