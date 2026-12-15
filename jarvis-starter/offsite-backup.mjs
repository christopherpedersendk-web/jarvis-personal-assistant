// Zero-dependency Offsite Encrypted Backup Sync Client (WebDAV / Synology / Nextcloud / HTTP PUT) for ASTINUS (v8.1.0).
// Uploads ONLY already AES-256-GCM encrypted .astbak archives (zero-trust remote storage!).
// Enforces SSRF protection (blocks cloud metadata / link-local; HTTPS required for public hosts; private LAN HTTP allowed for NAS).

import { createHash } from 'node:crypto';
import { basename } from 'node:path';

const BACKUP_FILE_RE = /^astinus-backup-\d{8}-\d{6}-[a-z0-9]{6,12}\.astbak$/;
const VALID_PROVIDERS = new Set(['webdav', 'http_put']);

function cleanStr(value, max = 260) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim().slice(0, max);
}

function isPrivateLanHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (h === '127.0.0.1' || h === 'localhost' || h === '::1') return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.ts.net')) return true;
  return false;
}

function isBlockedMetadataHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === '0.0.0.0' || h === '::') return true;
  if (/^169\.254\./.test(h)) return true; // AWS/GCP/Azure link-local metadata
  if (/^fe80:/i.test(h)) return true;
  if (h === 'metadata.google.internal' || h === 'metadata') return true;
  return false;
}

export function validateOffsiteBaseUrl(rawUrl) {
  const trimmed = cleanStr(rawUrl, 260);
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw Object.assign(new Error('Ugyldig offsite backup-URL (brug https://... eller lokal LAN WebDAV).'), { status: 400 });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('Angiv ikke brugernavn/kodeord direkte i URL — brug felterne nedenfor.'), { status: 400 });
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    throw Object.assign(new Error('Offsite backup-URL må ikke pege på link-local eller cloud-metadata adresser.'), { status: 400 });
  }
  if (parsed.protocol === 'http:' && !isPrivateLanHost(parsed.hostname)) {
    throw Object.assign(new Error('Eksterne offsite backup-servere skal bruge https:// (http:// er kun tilladt på lokalt LAN/NAS).'), { status: 400 });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw Object.assign(new Error('Offsite backup-URL skal bruge https:// eller lokal http://.'), { status: 400 });
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function normalizeOffsiteBackupConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const provider = VALID_PROVIDERS.has(String(src.provider || '').toLowerCase())
    ? String(src.provider).toLowerCase()
    : 'webdav';
  return {
    enabled: Boolean(src.enabled),
    provider,
    baseUrl: src.baseUrl ? validateOffsiteBaseUrl(src.baseUrl) : '',
    username: cleanStr(src.username, 120),
    password: cleanStr(src.password, 300),
    bearerToken: cleanStr(src.bearerToken, 500),
    autoSyncNightly: src.autoSyncNightly !== false,
    lastSyncAt: typeof src.lastSyncAt === 'string' ? src.lastSyncAt : null,
    lastSyncedFile: typeof src.lastSyncedFile === 'string' ? cleanStr(src.lastSyncedFile, 120) : null,
    lastError: typeof src.lastError === 'string' ? cleanStr(src.lastError, 200) : null,
  };
}

function buildAuthHeaders(config) {
  const hdrs = { 'User-Agent': 'ASTINUS-OffsiteBackup/8.1' };
  if (config.bearerToken) {
    hdrs.Authorization = `Bearer ${config.bearerToken}`;
  } else if (config.username || config.password) {
    const basic = Buffer.from(`${config.username || ''}:${config.password || ''}`, 'utf8').toString('base64');
    hdrs.Authorization = `Basic ${basic}`;
  }
  return hdrs;
}

export class OffsiteBackupSyncService {
  constructor({
    getConfig,
    recordSyncStatus = null,
    onAudit = null,
    fetchImpl = globalThis.fetch,
    now = () => new Date(),
  }) {
    this.getConfig = getConfig;
    this.recordSyncStatus = recordSyncStatus;
    this.onAudit = onAudit;
    this.fetch = fetchImpl;
    this.now = now;
  }

  async testConnection() {
    const cfg = this.getConfig?.();
    if (!cfg?.baseUrl) {
      throw Object.assign(new Error('Angiv og gem en WebDAV / offsite URL først.'), { status: 400 });
    }
    const safeBase = validateOffsiteBaseUrl(cfg.baseUrl);
    const method = cfg.provider === 'webdav' ? 'OPTIONS' : 'HEAD';
    const res = await this.fetch(`${safeBase}/`, {
      method,
      headers: buildAuthHeaders(cfg),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok && res.status !== 204 && res.status !== 405) {
      throw Object.assign(new Error(`Offsite server svarede HTTP ${res.status}.`), { status: 502 });
    }
    return { ok: true, status: res.status, provider: cfg.provider, baseUrl: safeBase };
  }

  async uploadBackup({ filename, content }) {
    const cfg = this.getConfig?.();
    if (!cfg?.enabled || !cfg?.baseUrl) {
      throw Object.assign(new Error('Offsite backup-synkronisering er ikke aktiveret eller mangler URL.'), { status: 400 });
    }
    const baseName = basename(String(filename || '').trim());
    if (!BACKUP_FILE_RE.test(baseName)) {
      throw Object.assign(new Error('Kun krypterede .astbak filer må synkroniseres offsite.'), { status: 400 });
    }
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const safeBase = validateOffsiteBaseUrl(cfg.baseUrl);
    const targetUrl = `${safeBase}/${encodeURIComponent(baseName)}`;

    try {
      const res = await this.fetch(targetUrl, {
        method: 'PUT',
        headers: {
          ...buildAuthHeaders(cfg),
          'Content-Type': 'application/octet-stream',
          'X-ASTINUS-Backup-SHA256': sha256,
        },
        body: buf,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok && res.status !== 201 && res.status !== 204) {
        throw Object.assign(new Error(`Offsite upload fejlede (HTTP ${res.status}).`), { status: 502 });
      }
      const syncedAt = this.now().toISOString();
      await this.recordSyncStatus?.({ lastSyncAt: syncedAt, lastSyncedFile: baseName, lastError: null });
      this.onAudit?.('backup_offsite_synced', { filename: baseName, bytes: buf.length, status: res.status });
      return { ok: true, filename: baseName, bytes: buf.length, sha256, status: res.status, syncedAt };
    } catch (error) {
      await this.recordSyncStatus?.({ lastError: String(error.message || 'Upload fejlede').slice(0, 180) }).catch(() => {});
      this.onAudit?.('backup_offsite_failed', { filename: baseName, error: error.message });
      throw error;
    }
  }
}
