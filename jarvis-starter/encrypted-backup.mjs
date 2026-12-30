// Zero-dependency AES-256-GCM encrypted backup, verification, rotation, and restore engine (Node 22 built-ins).
// Backs up regular private ASTINUS data files (state.json, encrypted-config.json, private-settings.json,
// SQLite vaults) with gzip compression, per-file SHA-256 checksums, and atomic 0600 writes.

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, rm, rmdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { constants } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';

const BACKUP_AAD = Buffer.from('astinus-encrypted-backup-v1', 'utf8');
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const BACKUP_FILE_RE = /^astinus-backup-\d{8}-\d{6}-[a-z0-9]{6,12}\.astbak$/;
const BACKUP_TARGETS = Object.freeze([
  'state.json',
  'encrypted-config.json',
  'private-settings.json',
  'agent-hub.json',
  'conversation-archive.sqlite',
  'document-vault.sqlite',
  'high-churn.sqlite',
  'password-vault.enc.json',
  'password-vault-index.json',
  'password-sentinel-state.json',
]);
const ALLOWED_RESTORE_NAMES = new Set(BACKUP_TARGETS);
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const DOCUMENT_ENTRY = /^document-vault\/[0-9a-f-]{36}\.(?:pdf|txt|md|csv|json)$/;

function allowedRestoreName(name) {
  return typeof name === 'string' && (ALLOWED_RESTORE_NAMES.has(name) || DOCUMENT_ENTRY.test(name));
}

async function readBoundedRegular(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_SINGLE_FILE_BYTES) throw new Error('Backupfil er ugyldig eller for stor.');
    const buf = await handle.readFile();
    if (buf.length > MAX_SINGLE_FILE_BYTES) throw new Error('Backupfil er for stor.');
    return buf;
  } finally { await handle.close(); }
}

function snapshotSqlite(source, copy) {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 1500');
    // SQLite itself reads a consistent snapshot including committed WAL pages.
    db.prepare('VACUUM INTO ?').run(copy);
  } finally { db.close(); }
  const check = new DatabaseSync(copy, { readOnly: true });
  try {
    if (check.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('SQLite backup-integritet fejlede.');
    return basename(source) === 'document-vault.sqlite'
      ? check.prepare('SELECT stored_file, size_bytes FROM documents WHERE stored_file IS NOT NULL').all()
      : [];
  } finally { check.close(); }
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function cleanSecret(value) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim().slice(0, 1024);
}

function deriveKey(secretMaterial, salt) {
  return scryptSync(Buffer.from(String(secretMaterial), 'utf8'), salt, 32, SCRYPT_PARAMS);
}

export function encryptBackupPayload(payloadObj, masterKey) {
  const keyStr = cleanSecret(masterKey);
  if (keyStr.length < 16) {
    throw new Error('Backup-krypteringsnøgle skal være mindst 16 tegn.');
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(keyStr, salt);
  const compressed = gzipSync(Buffer.from(JSON.stringify(payloadObj), 'utf8'), { level: 6 });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(BACKUP_AAD);
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'astinus-backup',
    version: 1,
    encrypted: true,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    compression: 'gzip',
    createdAt: payloadObj.createdAt,
    label: payloadObj.label || 'manual',
    fileCount: Array.isArray(payloadObj.files) ? payloadObj.files.length : 0,
    salt: salt.toString('base64url'),
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

export function decryptBackupEnvelope(envelope, keyCandidates = []) {
  if (!envelope || typeof envelope !== 'object' || envelope.format !== 'astinus-backup' || envelope.encrypted !== true || envelope.alg !== 'aes-256-gcm') {
    throw new Error('Ugyldig krypteret backup-fil.');
  }
  const salt = Buffer.from(String(envelope.salt || ''), 'base64url');
  const iv = Buffer.from(String(envelope.iv || ''), 'base64url');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64url');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64url');
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
    throw new Error('Backup-konvolutten er beskadiget.');
  }
  const keys = [...new Set((Array.isArray(keyCandidates) ? keyCandidates : [keyCandidates]).map(cleanSecret).filter(k => k.length >= 16))];
  if (!keys.length) throw new Error('Ingen gyldig backup-nøgle tilgængelig.');

  let lastError = null;
  for (const candidate of keys) {
    try {
      const key = deriveKey(candidate, salt);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(BACKUP_AAD);
      decipher.setAuthTag(tag);
      const gz = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const jsonText = gunzipSync(gz).toString('utf8');
      return JSON.parse(jsonText);
    } catch (error) {
      lastError = error;
    }
  }
  throw Object.assign(new Error('Kunne ikke dekryptere backup-filen (forkert nøgle eller ændret fil).'), { cause: lastError });
}

function formatStamp(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
}

function copenhagenDayAndHour(date) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Copenhagen',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = t => parts.find(p => p.type === t)?.value || '';
    return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
  } catch {
    return { day: date.toISOString().slice(0, 10), hour: date.getUTCHours() };
  }
}

export class EncryptedBackupService {
  #lastScheduledDay = null;
  #busy = false;

  constructor({
    dataDir,
    backupDir = null,
    getKeys,
    keepLast = 7,
    scheduleHour = 3,
    now = () => new Date(),
    onAudit = null,
  }) {
    this.dataDir = dataDir;
    this.backupDir = backupDir || join(dataDir, 'backups');
    this.getKeys = typeof getKeys === 'function' ? getKeys : () => [];
    this.keepLast = Math.max(1, Math.min(30, Math.round(Number(keepLast) || 7)));
    this.scheduleHour = Number.isInteger(scheduleHour) && scheduleHour >= 0 && scheduleHour <= 23 ? scheduleHour : 3;
    this.now = now;
    this.onAudit = typeof onAudit === 'function' ? onAudit : null;
  }

  #resolveSafeFilename(filename) {
    const base = basename(String(filename || '').trim());
    if (!BACKUP_FILE_RE.test(base)) {
      throw Object.assign(new Error('Ugyldigt backup-filnavn.'), { status: 400 });
    }
    return base;
  }

  #keys() {
    return [...new Set((this.getKeys() || []).map(cleanSecret).filter(k => k.length >= 16))];
  }

  async createBackup({ label = 'manual', prune = true } = {}) {
    if (this.#busy) {
      throw Object.assign(new Error('En backup kører allerede. Vent et øjeblik.'), { status: 409 });
    }
    this.#busy = true;
    try {
      const keys = this.#keys();
      if (!keys.length) throw new Error('Ingen gyldig krypteringsnøgle til backup.');

      const files = [];
      let totalSourceBytes = 0;
      const addFile = (name, buf) => {
        if (totalSourceBytes + buf.length > MAX_TOTAL_BYTES) throw new Error('Samlet backup overstiger sikkerhedsgrænsen.');
        totalSourceBytes += buf.length;
        files.push({ name, bytes: buf.length, sha256: sha256Hex(buf), dataBase64: buf.toString('base64') });
      };
      // Private temporary directory; no SQLite plaintext is published or retained.
      const work = await mkdtemp(join(this.dataDir, '.backup-snapshot-'));
      try {
        for (const name of BACKUP_TARGETS) {
          const fullPath = join(this.dataDir, name);
          let st;
          try { st = await lstat(fullPath); }
          catch (err) { if (err?.code === 'ENOENT') continue; throw err; }
          // Preserve legacy symlink exclusion for optional JSON, fail closed for DBs.
          if (!st.isFile() || st.isSymbolicLink()) {
            if (name.endsWith('.sqlite')) throw new Error('Ugyldig SQLite-kilde til backup.');
            continue;
          }
          if (st.size > MAX_SINGLE_FILE_BYTES) throw new Error('Backupfil er for stor: ' + name);
          if (!name.endsWith('.sqlite')) {
            addFile(name, await readBoundedRegular(fullPath));
            continue;
          }
          const copy = join(work, name);
          const documents = snapshotSqlite(fullPath, copy);
          addFile(name, await readBoundedRegular(copy));
          for (const row of documents) {
            const entry = 'document-vault/' + row.stored_file;
            if (!DOCUMENT_ENTRY.test(entry)) throw new Error('Ugyldig dokumentreference i backup.');
            const dir = join(this.dataDir, 'document-vault');
            if (!(await lstat(dir)).isDirectory()) throw new Error('Ugyldig dokumentmappe i backup.');
            const buf = await readBoundedRegular(join(this.dataDir, entry));
            if (buf.length !== Number(row.size_bytes)) throw new Error('Dokumentfilens størrelse er ændret under backup.');
            addFile(entry, buf);
          }
        }
      } finally { await rm(work, { recursive: true, force: true }); }

      const nowDate = this.now();
      const createdAt = nowDate.toISOString();
      const safeLabel = String(label || 'manual').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 24) || 'manual';
      const payload = {
        format: 'astinus-backup-payload',
        version: 2,
        createdAt,
        label: safeLabel,
        files,
      };

      const envelope = encryptBackupPayload(payload, keys[0]);
      await mkdir(this.backupDir, { recursive: true, mode: 0o700 });
      const filename = `astinus-backup-${formatStamp(nowDate)}-${randomUUID().slice(0, 8)}.astbak`;
      const targetPath = join(this.backupDir, filename);
      const tmpPath = join(this.backupDir, `.${filename}.${randomUUID().slice(0, 6)}.tmp`);
      const serialized = JSON.stringify(envelope, null, 2);
      await writeFile(tmpPath, serialized, { mode: 0o600 });
      await chmod(tmpPath, 0o600);
      await rename(tmpPath, targetPath);

      const pruned = prune ? await this.#pruneOldBackups() : 0;
      const entry = {
        filename,
        createdAt,
        label: safeLabel,
        fileCount: files.length,
        sourceBytes: totalSourceBytes,
        archiveBytes: Buffer.byteLength(serialized, 'utf8'),
        encrypted: true,
        alg: 'aes-256-gcm',
        pruned,
      };
      this.onAudit?.('backup_created', { filename, label: safeLabel, fileCount: files.length });
      return entry;
    } catch (error) {
      this.onAudit?.('backup_failed', { error: error.message });
      throw error;
    } finally {
      this.#busy = false;
    }
  }

  async #pruneOldBackups() {
    const listed = await this.listBackups();
    if (listed.length <= this.keepLast) return 0;
    const toDelete = listed.slice(this.keepLast);
    let removed = 0;
    for (const item of toDelete) {
      try {
        await unlink(join(this.backupDir, item.filename));
        removed += 1;
      } catch { /* ignore concurrent delete */ }
    }
    return removed;
  }

  async listBackups() {
    let entries;
    try {
      entries = await readdir(this.backupDir);
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    const backups = [];
    for (const name of entries) {
      if (!BACKUP_FILE_RE.test(name)) continue;
      const fullPath = join(this.backupDir, name);
      try {
        const st = await lstat(fullPath);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const parsed = JSON.parse(await readFile(fullPath, 'utf8'));
        backups.push({
          filename: name,
          createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : st.mtime.toISOString(),
          label: String(parsed.label || 'manual'),
          fileCount: Number(parsed.fileCount) || 0,
          archiveBytes: st.size,
          mode: `0${(st.mode & 0o777).toString(8)}`,
          encrypted: parsed.encrypted === true && parsed.alg === 'aes-256-gcm',
        });
      } catch {
        // Ignore unreadable partial files
      }
    }
    backups.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return backups;
  }

  async #validatedArchive(filename, expectedDigest) {
    const { filename: base, content } = await this.readBackupRaw(filename);
    if (expectedDigest !== undefined && createHash('sha256').update(content).digest('hex') !== expectedDigest)
      throw Object.assign(new Error('Backup er ændret.'), { status: 409 });
    const payload = decryptBackupEnvelope(JSON.parse(content.toString('utf8')), this.#keys());
    if (!Array.isArray(payload?.files)) throw new Error('Backup-manifest mangler filliste.');
    const seen = new Set();
    const verifiedFiles = [];
    let totalBytes = 0;
    for (const file of payload.files) {
      if (!allowedRestoreName(file?.name) || seen.has(file.name)) {
        throw new Error('Uventet filnavn i backup: ugyldigt eller gentaget navn.');
      }
      seen.add(file.name);
      const buf = Buffer.from(String(file.dataBase64 || ''), 'base64');
      const actualHash = sha256Hex(buf);
      if (actualHash !== file.sha256 || buf.length !== file.bytes) {
        throw new Error(`SHA-256 kontrolsum fejlede for ${file.name}.`);
      }
      totalBytes += buf.length;
      if (buf.length > MAX_SINGLE_FILE_BYTES || totalBytes > MAX_TOTAL_BYTES) throw new Error('Backup overstiger sikkerhedsgrænsen.');
      verifiedFiles.push({ name: file.name, bytes: buf.length, sha256: actualHash });
    }
    return { base, payload, verifiedFiles, totalBytes };
  }

  async verifyBackup(filename) {
    const { base, payload, verifiedFiles, totalBytes } = await this.#validatedArchive(filename);
    this.onAudit?.('backup_verified', { filename: base, fileCount: verifiedFiles.length, totalBytes });
    return {
      ok: true,
      filename: base,
      createdAt: payload.createdAt,
      label: payload.label || 'manual',
      coverage: payload.version === 2 ? 'sqlite-snapshot' : 'legacy-unverified-wal',
      fileCount: verifiedFiles.length,
      totalBytes,
      files: verifiedFiles,
    };
  }

  async restoreBackup(filename, { targetDir, expectedDigest } = {}) {
    if (!targetDir) throw new Error('Angiv targetDir til gendannelse.');
    const { base, payload, verifiedFiles } = await this.#validatedArchive(filename, expectedDigest);
    await mkdir(targetDir, { recursive: true, mode: 0o700 });
    if (!(await lstat(targetDir)).isDirectory()) throw new Error('Ugyldig gendannelsesmappe.');
    // Offline only. Keep the original inodes until all replacements have succeeded.
    const work = await mkdtemp(join(targetDir, '.restore-'));
    const staged = [];
    const published = [];
    let madeDocumentDir = false;
    let retain = false;
    try {
      for (const file of payload.files) {
        if (file.name.endsWith('.sqlite')) {
          for (const suffix of ['-wal', '-shm', '-journal']) {
            const sidecar = await lstat(join(targetDir, file.name + suffix)).catch(error => {
              if (error.code !== 'ENOENT') throw error;
              return null;
            });
            if (sidecar) throw new Error('Stop ASTINUS og afklar SQLite-sidefiler før gendannelse.');
          }
        }
        if (DOCUMENT_ENTRY.test(file.name)) {
          const destDir = join(targetDir, 'document-vault');
          try { await mkdir(destDir, { mode: 0o700 }); madeDocumentDir = true; }
          catch (error) { if (error.code !== 'EEXIST') throw error; }
          if (!(await lstat(destDir)).isDirectory()) throw new Error('Ugyldig dokumentmappe ved gendannelse.');
          await mkdir(join(work, 'document-vault'), { recursive: true, mode: 0o700 });
        }
        const dest = join(targetDir, file.name);
        const temp = join(work, file.name);
        const prior = join(work, file.name + '.old');
        const existing = await lstat(dest).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (existing && !existing.isFile()) throw new Error('Ugyldig destinationsfil: ' + file.name);
        if (existing) await link(dest, prior);
        await writeFile(temp, Buffer.from(file.dataBase64, 'base64'), { flag: 'wx', mode: 0o600 });
        staged.push({ dest, temp, prior: existing ? prior : null });
      }
      for (const entry of staged) {
        await rename(entry.temp, entry.dest);
        published.push(entry);
      }
    } catch (error) {
      for (const { dest, prior } of published.reverse()) {
        try {
          if (prior) await rename(prior, dest);
          else await unlink(dest);
        } catch { retain = true; }
      }
      if (madeDocumentDir && !retain) await rmdir(join(targetDir, 'document-vault')).catch(() => {});
      if (retain) throw new Error('Ufuldstændig tilbagerulning. Bevar gendannelsesmappen ' + work, { cause: error });
      throw error;
    } finally {
      if (!retain) await rm(work, { recursive: true, force: true });
    }
    return { ok: true, filename: base, restored: verifiedFiles.map(({ name, bytes }) => ({ name, bytes })) };
  }

  async readBackupRaw(filename) {
    const base = this.#resolveSafeFilename(filename);
    const fullPath = join(this.backupDir, base);
    const st = await lstat(fullPath).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw Object.assign(new Error('Backup-fil blev ikke fundet.'), { status: 404 });
    }
    return { filename: base, content: await readFile(fullPath) };
  }

  async deleteBackup(filename) {
    const base = this.#resolveSafeFilename(filename);
    const fullPath = join(this.backupDir, base);
    const st = await lstat(fullPath).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw Object.assign(new Error('Backup-fil blev ikke fundet.'), { status: 404 });
    }
    await unlink(fullPath);
    this.onAudit?.('backup_deleted', { filename: base });
    return { deleted: true, filename: base };
  }

  async tick(nowDate = this.now()) {
    const { day, hour } = copenhagenDayAndHour(nowDate);
    if (hour !== this.scheduleHour || this.#lastScheduledDay === day) return null;
    this.#lastScheduledDay = day;
    return await this.createBackup({ label: 'nightly' });
  }
}
