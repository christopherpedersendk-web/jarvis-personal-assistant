// Module 5: Familie- & Nødgenoprettelses-kit (Disaster Recovery Drill & Printable Family Recovery Sheet).
// Verifies latest .astbak encrypted backup integrity without touching live state,
// and generates a printable Danish recovery guide with ZERO secret/password leakage.

/** Run a non-destructive restore-verification drill on the latest encrypted backup. */
export async function runDisasterRecoveryDrill({ encryptedBackup, now = () => new Date() } = {}) {
  const ranAt = now().toISOString();
  if (!encryptedBackup || typeof encryptedBackup.listBackups !== 'function') {
    return { ok: false, ranAt, error: 'Krypteret backup-tjeneste er ikke konfigureret.' };
  }
  const backups = await encryptedBackup.listBackups();
  if (!backups.length) {
    return { ok: false, ranAt, error: 'Ingen krypterede .astbak-filer fundet endnu. Opret en backup først.' };
  }
  const latest = backups[0];
  const verified = await encryptedBackup.verifyBackup(latest.filename || latest.name || latest);
  const files = Array.isArray(verified?.files)
    ? verified.files.map(f => (typeof f === 'string' ? f : f?.name)).filter(Boolean)
    : [];
  return {
    ok: Boolean(verified?.ok),
    ranAt,
    filename: latest.filename || latest.name || String(latest),
    fileCount: files.length,
    includesPasswordVault: files.includes('password-vault.enc.json'),
    includesState: files.includes('state.json'),
    includesConfigVault: files.includes('encrypted-config.json'),
    files,
  };
}

/** Generate a printable Danish Family Emergency Recovery Kit (never includes actual secrets!). */
export function buildEmergencyRecoveryKit({
  serverHost = 'astinus-local',
  tailscaleUrl = '',
  dataDir = '/opt/astinus/shared/data',
  backupDir = '/opt/astinus/shared/data/backups',
  lastDrill = null,
  vaultEntryCount = 0,
  now = () => new Date(),
} = {}) {
  const generatedAt = now().toISOString();
  const lines = [
    '# ASTINUS — Familie- & Nødgenoprettelses-kit',
    `Genereret: ${generatedAt}`,
    '',
    '> VIGTIGT: Dette ark indeholder INGEN adgangskoder eller nøgler. Skriv master-nøglerne i hånden i felterne nederst og opbevar arket i pengeskab/sikker boks.',
    '',
    '## 1. Hvor kører ASTINUS?',
    `- Server / vært: ${serverHost}`,
    `- Tailscale / Web-adresse: ${tailscaleUrl || '(indsæt din Tailscale HTTPS-adresse)'}`,
    `- Data & krypteret boks: ${dataDir}`,
    `- Krypterede backups (.astbak): ${backupDir}`,
    `- Konti i Password Sentinel: ${vaultEntryCount}`,
    '',
    '## 2. Seneste genoprettelses-øvelse (Restore Drill)',
    lastDrill?.ok
      ? `- Status: BESTÅET (${lastDrill.ranAt}) · Fil: ${lastDrill.filename} (${lastDrill.fileCount} filer · Password Vault: ${lastDrill.includesPasswordVault ? 'JA' : 'NEJ'})`
      : '- Status: Endnu ikke verificeret — kør "Kør genoprettelses-test" i ASTINUS.',
    '',
    '## 3. Sådan gendanner du hele serveren fra bunden',
    '1. Installér Ubuntu Server 24.04 på ny maskine og klon `jarvis-personal-assistant`.',
    '2. Kør `sudo bash jarvis-starter/deploy/install-ubuntu-server.sh`.',
    '3. Kopiér nyeste `.astbak`-fil fra NAS / USB / offsite-backup til den nye server.',
    '4. Sæt `ASTINUS_BACKUP_KEY` og `ASTINUS_SECRETS_KEY` i `/opt/astinus/shared/.env`.',
    '5. Gendan med `node jarvis-starter/scripts/restore-backup.mjs <fil.astbak>` og genstart `astinus`.',
    '6. Lås Password Sentinel op med din master-adgangskode.',
    '',
    '## 4. Offline nøglefelter (udfyldes i hånden — ALDRIG digitalt)',
    '- ASTINUS Web-adgangskode (`JARVIS_ACCESS_TOKEN`): ____________________________________',
    '- Backup-nøgle (`ASTINUS_BACKUP_KEY`):             ____________________________________',
    '- Vault-nøgle (`ASTINUS_SECRETS_KEY`):             ____________________________________',
    '- Password Sentinel Master-kode:                   ____________________________________',
  ];
  return {
    title: 'ASTINUS Familie- & Nødgenoprettelses-kit',
    generatedAt,
    markdown: lines.join('\n'),
  };
}
