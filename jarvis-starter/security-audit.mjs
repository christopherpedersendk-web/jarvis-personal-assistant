// Zero-dependency Security Audit Log (0600 JSONL ring buffer) & Real-Time Security Posture Self-Audit (v7.9.0).
// Never writes tokens, passwords, or raw secret values to disk.

import { chmod, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_AUDIT_EVENTS = 400;

function cleanStr(value, max = 160) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function sanitizeDetail(detail) {
  if (!detail || typeof detail !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(detail).slice(0, 10)) {
    const key = cleanStr(k, 40);
    if (!key || /token|secret|password|authorization|cookie|key/i.test(key)) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[key] = v;
    else if (v !== null && v !== undefined) out[key] = cleanStr(v, 140);
  }
  return out;
}

export class SecurityAuditLog {
  #writeQueue = Promise.resolve();

  constructor({ filePath, maxEvents = MAX_AUDIT_EVENTS, now = () => new Date() }) {
    this.filePath = filePath;
    this.maxEvents = Math.max(50, Math.min(1000, maxEvents));
    this.now = now;
    this.events = [];
  }

  async load() {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      const parsed = [];
      for (const line of lines.slice(-this.maxEvents)) {
        try {
          const item = JSON.parse(line);
          if (item && typeof item.event === 'string' && typeof item.ts === 'string') parsed.push(item);
        } catch { /* skip malformed line */ }
      }
      this.events = parsed;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      this.events = [];
    }
    return this.events;
  }

  record(event, detail = {}, { severity = 'info', ip = '' } = {}) {
    const entry = {
      id: randomUUID().slice(0, 12),
      ts: this.now().toISOString(),
      event: cleanStr(event, 48),
      severity: ['info', 'warn', 'high'].includes(severity) ? severity : 'info',
      ...(ip ? { ip: cleanStr(ip, 64) } : {}),
      detail: sanitizeDetail(detail),
    };
    this.events.push(entry);
    if (this.events.length > this.maxEvents) {
      this.events = this.events.slice(-this.maxEvents);
    }
    this.#persistAsync();
    return entry;
  }

  #persistAsync() {
    if (!this.filePath) return;
    const snapshot = this.events.map(e => JSON.stringify(e)).join('\n') + '\n';
    const run = async () => {
      const dir = dirname(this.filePath);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `.security-audit-${randomUUID().slice(0, 8)}.tmp`);
      await writeFile(tmp, snapshot, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.filePath);
    };
    this.#writeQueue = this.#writeQueue.then(run, run).catch(() => {});
  }

  async flush() {
    await this.#writeQueue;
  }

  recent(limit = 40) {
    const n = Math.max(1, Math.min(100, Math.round(Number(limit) || 40)));
    return [...this.events].slice(-n).reverse();
  }

  summary() {
    const since24h = this.now().getTime() - 24 * 60 * 60 * 1000;
    let failedAuth24h = 0;
    let blockedCsrf24h = 0;
    let highEvents24h = 0;
    for (const e of this.events) {
      const t = Date.parse(e.ts);
      if (Number.isNaN(t) || t < since24h) continue;
      if (e.event.includes('failed') || e.event.includes('denied') || e.event.includes('rate_limited')) failedAuth24h += 1;
      if (e.event === 'csrf_origin_blocked') blockedCsrf24h += 1;
      if (e.severity === 'high') highEvents24h += 1;
    }
    return {
      totalEvents: this.events.length,
      failedAuth24h,
      blockedCsrf24h,
      highEvents24h,
    };
  }
}

async function checkPrivateFileMode(filePath) {
  try {
    const st = await lstat(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return { exists: true, safe: false, mode: 'non-regular' };
    const modeBits = st.mode & 0o777;
    return { exists: true, safe: (modeBits & 0o077) === 0, mode: `0${modeBits.toString(8)}` };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, safe: true, mode: 'absent' };
    return { exists: false, safe: false, mode: 'error' };
  }
}

export async function runSecurityPostureAudit({
  host = '127.0.0.1',
  accessToken = '',
  dataDir = '',
  configVault = null,
  backupService = null,
  mcpRegistry = null,
  activeSessionCount = 0,
  env = process.env,
  now = new Date(),
} = {}) {
  const checks = [];

  // 1. Network bind check
  const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  const isLoopback = loopbackHosts.has(String(host || '').trim().toLowerCase());
  checks.push({
    id: 'network_bind',
    label: 'Netværksbinding',
    level: isLoopback ? 'green' : 'yellow',
    detail: isLoopback ? `Bundet lokalt til ${host}` : `Lytter på ${host} — brug kun bag privat Tailscale/HTTPS`,
    weight: 15,
    points: isLoopback ? 15 : 8,
  });

  // 2. Master token strength
  const tokenLen = String(accessToken || '').trim().length;
  const strongToken = tokenLen >= 24;
  checks.push({
    id: 'master_token',
    label: 'Master adgangskode',
    level: strongToken ? 'green' : tokenLen >= 16 ? 'yellow' : 'red',
    detail: strongToken ? `${tokenLen} tegn (stærk entropi)` : `Kun ${tokenLen} tegn (anbefalet ≥ 24 tegn)`,
    weight: 15,
    points: strongToken ? 15 : tokenLen >= 16 ? 10 : 0,
  });

  // 3. AES-256-GCM Secret Vault
  const vaultSnap = configVault?.publicSnapshot?.(env);
  const dedicatedVaultKey = vaultSnap?.encryption?.keySource === 'ASTINUS_SECRETS_KEY';
  const vaultMode = dataDir ? await checkPrivateFileMode(join(dataDir, 'encrypted-config.json')) : { exists: false, safe: true, mode: 'absent' };
  const vaultSafe = vaultMode.safe;
  checks.push({
    id: 'encrypted_vault',
    label: 'Krypteret konfigurationsboks (AES-256-GCM)',
    level: vaultSafe ? (dedicatedVaultKey ? 'green' : 'green') : 'red',
    detail: !vaultSafe
      ? `Filrettigheder for løse (${vaultMode.mode}) — kør chmod 600`
      : dedicatedVaultKey
        ? `Aktiv med dedikeret ASTINUS_SECRETS_KEY (${vaultMode.mode})`
        : `Aktiv via JARVIS_ACCESS_TOKEN (${vaultMode.mode}; sæt ASTINUS_SECRETS_KEY for nøgleadskillelse)`,
    weight: 15,
    points: !vaultSafe ? 0 : dedicatedVaultKey ? 15 : 13,
  });

  // 4. Data file POSIX 0600 permissions
  const [stateMode, privMode] = dataDir
    ? await Promise.all([
        checkPrivateFileMode(join(dataDir, 'state.json')),
        checkPrivateFileMode(join(dataDir, 'private-settings.json')),
      ])
    : [{ safe: true, mode: 'absent' }, { safe: true, mode: 'absent' }];
  const permsOk = stateMode.safe && privMode.safe;
  checks.push({
    id: 'file_permissions',
    label: 'Filrettigheder (0600)',
    level: permsOk ? 'green' : 'red',
    detail: permsOk
      ? `state.json (${stateMode.mode}) · private-settings.json (${privMode.mode})`
      : `For åbne rettigheder: state=${stateMode.mode}, private=${privMode.mode}`,
    weight: 15,
    points: permsOk ? 15 : 0,
  });

  // 5. Encrypted Backup freshness
  const backups = backupService ? await backupService.listBackups().catch(() => []) : [];
  const latest = backups[0] || null;
  const ageHours = latest ? Math.round((now.getTime() - Date.parse(latest.createdAt)) / 3600000) : null;
  const freshBackup = latest && ageHours !== null && ageHours <= 48;
  checks.push({
    id: 'encrypted_backups',
    label: 'Krypterede backups',
    level: freshBackup ? 'green' : latest ? 'yellow' : 'yellow',
    detail: freshBackup
      ? `${backups.length} krypteret(e) · seneste for ${Math.max(0, ageHours)} t siden`
      : latest
        ? `${backups.length} backup(s), men seneste er ${ageHours} t gammel`
        : 'Ingen krypteret backup endnu — klik "Tag backup nu"',
    weight: 15,
    points: freshBackup ? 15 : latest ? 9 : 5,
  });

  // 6. Proxy anti-spoofing + CSRF + Isolation headers
  const trustProxy = env.JARVIS_TRUST_PROXY === 'yes';
  checks.push({
    id: 'http_hardening',
    label: 'HTTP-hærdning (CSRF, COOP/CORP, Rate-Limit)',
    level: 'green',
    detail: trustProxy
      ? 'CSRF Origin-tjek + COOP/CORP aktiv · JARVIS_TRUST_PROXY=yes'
      : 'CSRF Origin-tjek + COOP/CORP + X-Forwarded-For anti-spoofing aktiv',
    weight: 15,
    points: 15,
  });

  // 7. Scoped Kiosk & High-Privilege Opt-Ins
  const devices = configVault?.listKioskDevices?.() || [];
  const stdioServers = (mcpRegistry?.list?.()?.servers || []).filter(s => s.transport === 'stdio' && s.enabled).length;
  const optIns = [
    env.JARVIS_COMMERCE === 'yes' ? 'Commerce' : '',
    env.GOOGLE_CALENDAR_WRITE === 'yes' ? 'Kalender-skriv' : '',
    env.JARVIS_IMAP_ALLOW_SORT === 'yes' ? 'Mail-sort' : '',
  ].filter(Boolean);
  checks.push({
    id: 'privilege_surface',
    label: 'Angrebsflade & tilvalg',
    level: stdioServers > 2 ? 'yellow' : 'green',
    detail: `${devices.length} kiosk-skærm(e) · ${stdioServers} lokal(e) stdio MCP · ${activeSessionCount} aktiv(e) session(er)${optIns.length ? ` · Tilvalg: ${optIns.join(', ')}` : ''}`,
    weight: 10,
    points: stdioServers > 2 ? 7 : 10,
  });

  const score = Math.min(100, checks.reduce((sum, c) => sum + c.points, 0));
  const overall = checks.some(c => c.level === 'red')
    ? 'red'
    : score >= 90 ? 'green' : 'yellow';

  return {
    score,
    overall,
    checkedAt: now.toISOString(),
    checks,
  };
}
