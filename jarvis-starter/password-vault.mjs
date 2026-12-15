// Zero-dependency Dedicated Encrypted Password Vault for ASTINUS Password Sentinel (Node 22 built-in node:crypto).
// - Separate from encrypted-config.json with its own Master Vault Passphrase & idle auto-lock TTL.
// - Pure AES-256-GCM authenticated ciphertext envelope in dataDir/password-vault.enc.json (mode 0600).
// - Hardened scrypt KDF with fresh 32-byte salt + 12-byte IV on every save and rolling encrypted backups.
// - Two-phase pendingPassword staging so browser password rotations can never lose credentials.
// - Zero-dependency RFC 6238 TOTP generator and Bitwarden JSON / CSV importer.

import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  builtinRulesetPresets,
  defaultRuleset,
  extractForbiddenContextTokens,
  normalizeRuleset,
  sha256Hex,
  validatePassword,
} from './password-policy.mjs';

const VAULT_AAD = Buffer.from('astinus-password-vault-v1', 'utf8');
const DEFAULT_SCRYPT_PARAMS = Object.freeze({ N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
const MAX_ENTRIES = 1000;
const MAX_HISTORY_PER_ENTRY = 20;
const MAX_RULESETS = 30;
const MAX_SNAPSHOTS = 5;
const VALID_RISK_TIERS = new Set(['critical', 'sensitive', 'standard']);

// Tier-0 Critical Root Domains: NEVER eligible for unattended auto-rotation (hard-enforced in code).
export const TIER0_CRITICAL_DOMAINS = Object.freeze([
  'mitid.dk',
  'nemid.nu',
  'borger.dk',
  'skat.dk',
  'sundhed.dk',
  'e-boks.dk',
  'eboks.dk',
  'accounts.google.com',
  'google.com',
  'appleid.apple.com',
  'icloud.com',
  'account.microsoft.com',
  'login.live.com',
  'login.microsoftonline.com',
  'danskebank.dk',
  'nordea.dk',
  'jyskebank.dk',
  'sydbank.dk',
  'nykredit.dk',
  'al-bank.dk',
  'lunar.app',
  'spar-nord.dk',
  'sparnord.dk',
  'saxobank.com',
  'nordnet.dk',
  'paypal.com',
  'mobilepay.dk',
  'proton.me',
  'protonmail.com',
  '1password.com',
  'bitwarden.com',
]);

function cleanStr(value, max = 240) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function cleanPassword(value, max = 512) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, '').slice(0, max);
}

export function normalizeDomain(raw) {
  const input = String(raw || '').trim().toLowerCase();
  if (!input) return '';
  try {
    const withProto = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    const u = new URL(withProto);
    return u.hostname.replace(/^www\./, '').slice(0, 190);
  } catch {
    return input.replace(/^www\./, '').replace(/[^a-z0-9.-]/g, '').slice(0, 190);
  }
}

export function isTier0CriticalDomain(domain) {
  const clean = normalizeDomain(domain);
  if (!clean) return false;
  return TIER0_CRITICAL_DOMAINS.some(root => clean === root || clean.endsWith(`.${root}`));
}

function normalizeOptionalHttpsUrl(raw) {
  const text = cleanStr(raw, 500);
  if (!text) return '';
  try {
    const u = new URL(text);
    if (u.protocol !== 'https:') return '';
    return u.href;
  } catch {
    return '';
  }
}

export function encryptVaultEnvelope(payloadObj, passphrase, scryptParams = DEFAULT_SCRYPT_PARAMS) {
  const pass = String(passphrase ?? '');
  if (pass.length < 12) {
    throw new Error('Master-adgangskoden til adgangskodeboksen skal være mindst 12 tegn.');
  }
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = scryptSync(Buffer.from(pass, 'utf8'), salt, 32, scryptParams);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(VAULT_AAD);
    const plaintext = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      format: 'astinus-password-vault',
      version: 1,
      encrypted: true,
      alg: 'aes-256-gcm',
      kdf: 'scrypt',
      kdfParams: { N: scryptParams.N, r: scryptParams.r, p: scryptParams.p },
      salt: salt.toString('base64url'),
      iv: iv.toString('base64url'),
      tag: tag.toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    };
  } finally {
    key.fill(0);
  }
}

export function decryptVaultEnvelope(envelope, passphrase) {
  if (!envelope || typeof envelope !== 'object' || envelope.format !== 'astinus-password-vault' || envelope.encrypted !== true || envelope.alg !== 'aes-256-gcm') {
    throw new Error('Ugyldig krypteret adgangskodeboks.');
  }
  const pass = String(passphrase ?? '');
  if (pass.length < 12) {
    throw new Error('Forkert master-adgangskode til adgangskodeboksen.');
  }
  const salt = Buffer.from(String(envelope.salt || ''), 'base64url');
  const iv = Buffer.from(String(envelope.iv || ''), 'base64url');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64url');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64url');
  if (salt.length < 16 || iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
    throw new Error('Adgangskodeboksen er beskadiget.');
  }
  const kdfN = Number(envelope.kdfParams?.N) || DEFAULT_SCRYPT_PARAMS.N;
  const kdfR = Number(envelope.kdfParams?.r) || DEFAULT_SCRYPT_PARAMS.r;
  const kdfP = Number(envelope.kdfParams?.p) || DEFAULT_SCRYPT_PARAMS.p;
  if (kdfN < 1024 || kdfN > 1048576 || kdfR < 1 || kdfR > 32 || kdfP < 1 || kdfP > 16) {
    throw new Error('Ugyldige KDF-parametre i adgangskodeboksen.');
  }
  const key = scryptSync(Buffer.from(pass, 'utf8'), salt, 32, {
    N: kdfN,
    r: kdfR,
    p: kdfP,
    maxmem: Math.max(128 * 1024 * 1024, 256 * kdfN * kdfR),
  });
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(VAULT_AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch (error) {
    throw Object.assign(new Error('Kunne ikke åbne adgangskodeboksen (forkert master-adgangskode eller ændret fil).'), { status: 401, cause: error });
  } finally {
    key.fill(0);
  }
}

// RFC 4648 Base32 decoder & RFC 6238 TOTP generator (zero npm dependencies).
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function decodeBase32(secret) {
  const cleaned = String(secret || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  if (!cleaned) throw new Error('Ugyldig Base32 TOTP-hemmelighed.');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function extractTotpSecret(raw) {
  const input = cleanStr(raw, 400);
  if (!input) return null;
  if (input.toLowerCase().startsWith('otpauth://')) {
    try {
      const u = new URL(input);
      const secret = u.searchParams.get('secret') || '';
      const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
      return clean.length >= 16 ? clean : null;
    } catch {
      return null;
    }
  }
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  return clean.length >= 16 ? clean : null;
}

export function generateTotp(secretOrUri, { now = new Date(), step = 30, digits = 6, algorithm = 'sha1' } = {}) {
  const secret = extractTotpSecret(secretOrUri) || String(secretOrUri || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  const keyBuf = decodeBase32(secret);
  const epochSec = Math.floor((now instanceof Date ? now.getTime() : Number(now)) / 1000);
  const counter = Math.floor(epochSec / step);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac(algorithm, keyBuf).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  const mod = 10 ** digits;
  const code = String(binary % mod).padStart(digits, '0');
  const remainingSeconds = step - (epochSec % step);
  return { code, remainingSeconds, step };
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.some(c => c.trim().length > 0));
}

export function parseImportedCredentials(format, rawText) {
  const fmt = String(format || '').toLowerCase().trim();
  const text = String(rawText || '');
  if (!text.trim()) throw new Error('Import-indholdet er tomt.');
  if (text.length > 5 * 1024 * 1024) throw new Error('Import-filen er for stor (maks. 5 MB).');

  if (fmt === 'bitwarden-json' || fmt === 'json') {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Ugyldigt JSON-format ved import.');
    }
    const items = Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed) ? parsed : [];
    const results = [];
    for (const item of items) {
      const login = item?.login || item;
      const password = cleanPassword(login?.password || '');
      const username = cleanStr(login?.username || login?.email || '', 190);
      const uri = Array.isArray(login?.uris) ? (login.uris[0]?.uri || '') : (login?.url || login?.loginUrl || '');
      const domain = normalizeDomain(uri || item?.domain || item?.name || '');
      if (!domain || !password) continue;
      results.push({
        siteName: cleanStr(item?.name || domain, 120),
        domain,
        loginUrl: normalizeOptionalHttpsUrl(uri),
        email: username.includes('@') ? username.toLowerCase() : cleanStr(item?.email || '', 190).toLowerCase(),
        username: username || cleanStr(item?.email || '', 190),
        password,
        totpSecret: extractTotpSecret(login?.totp || item?.totpSecret || ''),
        notes: cleanStr(item?.notes || '', 500),
      });
    }
    return results;
  }

  // Standard CSV (Chrome / Firefox / Bitwarden / 1Password)
  const rows = parseCsvRows(text);
  if (rows.length < 2) throw new Error('CSV-filen indeholder ingen rækker.');
  const headers = rows[0].map(h => h.trim().toLowerCase());
  const col = (...names) => {
    for (const n of names) {
      const idx = headers.indexOf(n);
      if (idx !== -1) return idx;
    }
    return -1;
  };
  const iName = col('name', 'title', 'site', 'sitename');
  const iUrl = col('url', 'login_uri', 'website', 'origin', 'domain');
  const iUser = col('username', 'login_username', 'email', 'user');
  const iPass = col('password', 'login_password', 'pass');
  const iTotp = col('totp', 'login_totp', 'otp');
  const iNotes = col('note', 'notes', 'extra');
  if (iPass === -1) throw new Error('CSV-filen mangler en password-kolonne.');

  const results = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const password = cleanPassword(cells[iPass] || '');
    const rawUrl = iUrl !== -1 ? (cells[iUrl] || '') : '';
    const rawName = iName !== -1 ? (cells[iName] || '') : '';
    const username = iUser !== -1 ? cleanStr(cells[iUser] || '', 190) : '';
    const domain = normalizeDomain(rawUrl || rawName);
    if (!domain || !password) continue;
    results.push({
      siteName: cleanStr(rawName || domain, 120),
      domain,
      loginUrl: normalizeOptionalHttpsUrl(rawUrl),
      email: username.includes('@') ? username.toLowerCase() : '',
      username,
      password,
      totpSecret: iTotp !== -1 ? extractTotpSecret(cells[iTotp] || '') : null,
      notes: iNotes !== -1 ? cleanStr(cells[iNotes] || '', 500) : '',
    });
  }
  return results;
}

function summarizeEntrySafe(entry) {
  return {
    id: entry.id,
    siteName: entry.siteName,
    domain: entry.domain,
    loginUrl: entry.loginUrl || '',
    changePasswordUrl: entry.changePasswordUrl || '',
    email: entry.email || '',
    username: entry.username || '',
    policyOverrideId: entry.policyOverrideId || null,
    riskTier: entry.riskTier,
    autoRotateAllowed: entry.riskTier === 'standard' && Boolean(entry.autoRotateAllowed),
    playbookId: entry.playbookId || 'generic-well-known',
    hasPendingPassword: Boolean(entry.pendingPassword),
    pendingSince: entry.pendingSince || null,
    hasTotp: Boolean(entry.totpSecret),
    historyCount: Array.isArray(entry.history) ? entry.history.length : 0,
    lastRotatedAt: entry.lastRotatedAt || null,
    lastBreachCheckAt: entry.lastBreachCheckAt || null,
    breachStatus: entry.breachStatus || 'unknown',
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

export class PasswordVaultService {
  constructor({
    dataDir,
    filePath = null,
    indexPath = null,
    autoLockMinutes = 15,
    scryptParams = DEFAULT_SCRYPT_PARAMS,
    now = () => new Date(),
    onAudit = () => {},
  }) {
    this.dataDir = dataDir;
    this.filePath = filePath || join(dataDir, 'password-vault.enc.json');
    this.indexPath = indexPath || join(dataDir, 'password-vault-index.json');
    this.snapshotsDir = join(dirname(this.filePath), 'vault-snapshots');
    this.autoLockMinutes = Math.max(1, Math.min(120, Math.round(Number(autoLockMinutes) || 15)));
    this.scryptParams = scryptParams;
    this.now = now;
    this.onAudit = onAudit;

    this._initialized = false;
    this._unlocked = false;
    this._passphraseBuf = null;
    this._unlockExpiresAt = 0;
    this._lockTimer = null;
    this._payload = null;
    this._index = {
      version: 1,
      initialized: false,
      updatedAt: null,
      rulesets: builtinRulesetPresets(),
      entries: [],
    };
    this._writeQueue = Promise.resolve();
  }

  async load() {
    let vaultExists = false;
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const env = JSON.parse(raw);
      vaultExists = Boolean(env?.format === 'astinus-password-vault' && env?.encrypted === true);
    } catch {
      vaultExists = false;
    }
    this._initialized = vaultExists;

    try {
      const idxRaw = await readFile(this.indexPath, 'utf8');
      const idx = JSON.parse(idxRaw);
      if (idx && typeof idx === 'object') {
        this._index = {
          version: 1,
          initialized: vaultExists,
          updatedAt: idx.updatedAt || null,
          rulesets: Array.isArray(idx.rulesets) && idx.rulesets.length
            ? idx.rulesets.map(r => normalizeRuleset(r, r?.id))
            : builtinRulesetPresets(),
          entries: Array.isArray(idx.entries) ? idx.entries : [],
          hasSiteTemplateBasePassword: Boolean(idx.hasSiteTemplateBasePassword),
        };
      }
    } catch {
      this._index.initialized = vaultExists;
    }
    return this.status();
  }

  isInitialized() {
    return this._initialized;
  }

  isUnlocked() {
    if (!this._unlocked) return false;
    if (this._unlockExpiresAt && this.now().getTime() >= this._unlockExpiresAt) {
      this.lock('auto_lock_timeout');
      return false;
    }
    return true;
  }

  _touchLockTimer() {
    if (!this._unlocked) return;
    const ttlMs = this.autoLockMinutes * 60_000;
    this._unlockExpiresAt = this.now().getTime() + ttlMs;
    if (this._lockTimer) clearTimeout(this._lockTimer);
    this._lockTimer = setTimeout(() => {
      this.lock('auto_lock_timeout');
    }, ttlMs);
    this._lockTimer.unref?.();
  }

  _requireUnlocked() {
    if (!this._initialized) {
      throw Object.assign(new Error('Adgangskodeboksen er ikke oprettet endnu. Opret en master-adgangskode først.'), { status: 409, code: 'VAULT_NOT_INITIALIZED' });
    }
    if (!this.isUnlocked() || !this._payload || !this._passphraseBuf) {
      throw Object.assign(new Error('Adgangskodeboksen er låst. Lås den op med din master-adgangskode.'), { status: 423, code: 'VAULT_LOCKED' });
    }
    this._touchLockTimer();
  }

  status() {
    const unlocked = this.isUnlocked();
    return {
      initialized: this._initialized,
      unlocked,
      autoLockMinutes: this.autoLockMinutes,
      unlockExpiresAt: unlocked && this._unlockExpiresAt ? new Date(this._unlockExpiresAt).toISOString() : null,
      entryCount: unlocked ? this._payload.entries.length : this._index.entries.length,
      rulesetCount: unlocked ? this._payload.rulesets.length : this._index.rulesets.length,
      hasSiteTemplateBasePassword: unlocked
        ? Boolean(this._payload.siteTemplateBasePassword)
        : Boolean(this._index.hasSiteTemplateBasePassword),
      updatedAt: unlocked ? this._payload.updatedAt : this._index.updatedAt,
      filePath: this.filePath,
    };
  }

  async initialize(masterPassphrase, { autoLockMinutes } = {}) {
    if (this._initialized) {
      throw Object.assign(new Error('Adgangskodeboksen er allerede oprettet.'), { status: 409 });
    }
    const pass = String(masterPassphrase ?? '');
    if (pass.length < 12) {
      throw Object.assign(new Error('Master-adgangskoden skal være mindst 12 tegn.'), { status: 400 });
    }
    if (autoLockMinutes !== undefined) {
      this.autoLockMinutes = Math.max(1, Math.min(120, Math.round(Number(autoLockMinutes) || 15)));
    }
    const timestamp = this.now().toISOString();
    this._payload = {
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      rulesets: builtinRulesetPresets(),
      entries: [],
      siteTemplateBasePassword: '',
    };
    this._passphraseBuf = Buffer.from(pass, 'utf8');
    this._initialized = true;
    this._unlocked = true;
    this._touchLockTimer();
    await this._persist();
    this.onAudit('password_vault_initialized', { autoLockMinutes: this.autoLockMinutes });
    return this.status();
  }

  async unlock(masterPassphrase, { autoLockMinutes } = {}) {
    if (!this._initialized) {
      throw Object.assign(new Error('Adgangskodeboksen er ikke oprettet endnu.'), { status: 409 });
    }
    const raw = await readFile(this.filePath, 'utf8');
    const envelope = JSON.parse(raw);
    const decrypted = decryptVaultEnvelope(envelope, masterPassphrase);
    if (autoLockMinutes !== undefined) {
      this.autoLockMinutes = Math.max(1, Math.min(120, Math.round(Number(autoLockMinutes) || 15)));
    }
    if (this._passphraseBuf) this._passphraseBuf.fill(0);
    this._passphraseBuf = Buffer.from(String(masterPassphrase), 'utf8');
    this._payload = {
      version: 1,
      createdAt: decrypted.createdAt || this.now().toISOString(),
      updatedAt: decrypted.updatedAt || this.now().toISOString(),
      rulesets: Array.isArray(decrypted.rulesets) && decrypted.rulesets.length
        ? decrypted.rulesets.map(r => normalizeRuleset(r, r?.id))
        : builtinRulesetPresets(),
      entries: Array.isArray(decrypted.entries) ? decrypted.entries : [],
      siteTemplateBasePassword: typeof decrypted.siteTemplateBasePassword === 'string' ? decrypted.siteTemplateBasePassword : '',
    };
    this._unlocked = true;
    this._touchLockTimer();
    await this._syncIndex();
    this.onAudit('password_vault_unlocked', { entryCount: this._payload.entries.length });
    return this.status();
  }

  lock(reason = 'manual') {
    if (this._lockTimer) {
      clearTimeout(this._lockTimer);
      this._lockTimer = null;
    }
    if (this._passphraseBuf) {
      this._passphraseBuf.fill(0);
      this._passphraseBuf = null;
    }
    this._payload = null;
    const wasUnlocked = this._unlocked;
    this._unlocked = false;
    this._unlockExpiresAt = 0;
    if (wasUnlocked) {
      this.onAudit('password_vault_locked', { reason });
    }
    return this.status();
  }

  async changeMasterPassphrase(currentPassphrase, newPassphrase) {
    this._requireUnlocked();
    const raw = await readFile(this.filePath, 'utf8');
    decryptVaultEnvelope(JSON.parse(raw), currentPassphrase);
    const next = String(newPassphrase ?? '');
    if (next.length < 12) {
      throw Object.assign(new Error('Ny master-adgangskode skal være mindst 12 tegn.'), { status: 400 });
    }
    this._passphraseBuf.fill(0);
    this._passphraseBuf = Buffer.from(next, 'utf8');
    await this._persist();
    this.onAudit('password_vault_passphrase_changed', {});
    return this.status();
  }

  async flush() {
    await this._writeQueue;
  }

  async _syncIndex(payloadArg = null) {
    const src = payloadArg || this._payload;
    if (!src) return;
    this._index = {
      version: 1,
      initialized: this._initialized,
      updatedAt: src.updatedAt,
      rulesets: src.rulesets.map(r => ({ ...r })),
      entries: src.entries.map(summarizeEntrySafe),
      hasSiteTemplateBasePassword: Boolean(src.siteTemplateBasePassword),
    };
    await mkdir(dirname(this.indexPath), { recursive: true });
    const tmp = `${this.indexPath}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(tmp, `${JSON.stringify(this._index, null, 2)}\n`, { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => {});
    await rename(tmp, this.indexPath);
  }

  async _persist() {
    this._requireUnlocked();
    this._payload.updatedAt = this.now().toISOString();
    const payloadSnapshot = structuredClone(this._payload);
    const passphraseCopy = Buffer.from(this._passphraseBuf);
    const run = async () => {
      try {
        const envelope = encryptVaultEnvelope(payloadSnapshot, passphraseCopy.toString('utf8'), this.scryptParams);
        const serialized = `${JSON.stringify(envelope, null, 2)}\n`;

        await mkdir(dirname(this.filePath), { recursive: true });
        // Save rolling pre-write encrypted snapshot if an existing vault file is present
        try {
          const existing = await readFile(this.filePath, 'utf8');
          if (existing.trim()) {
            await mkdir(this.snapshotsDir, { recursive: true });
            const snapName = `vault-${Date.now()}-${randomBytes(3).toString('hex')}.enc.json`;
            const snapPath = join(this.snapshotsDir, snapName);
            await writeFile(snapPath, existing, { mode: 0o600 });
            await chmod(snapPath, 0o600).catch(() => {});
            const files = (await readdir(this.snapshotsDir)).filter(f => f.endsWith('.enc.json')).sort();
            while (files.length > MAX_SNAPSHOTS) {
              const oldest = files.shift();
              await unlink(join(this.snapshotsDir, oldest)).catch(() => {});
            }
          }
        } catch {
          // No previous vault file yet
        }

        const tmp = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`;
        await writeFile(tmp, serialized, { mode: 0o600 });
        await chmod(tmp, 0o600).catch(() => {});
        await rename(tmp, this.filePath);
        await this._syncIndex(payloadSnapshot);
      } finally {
        passphraseCopy.fill(0);
      }
    };
    const next = this._writeQueue.then(run, run);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  // --- Rulesets ---
  listRulesets() {
    const src = this.isUnlocked() && this._payload ? this._payload.rulesets : this._index.rulesets;
    return (src || builtinRulesetPresets()).map(r => ({
      ...r,
      passphrase: { ...r.passphrase },
      siteTemplate: { ...r.siteTemplate },
    }));
  }

  getRuleset(id = 'default') {
    const list = this.listRulesets();
    return list.find(r => r.id === id) || list.find(r => r.id === 'default') || defaultRuleset();
  }

  async setSiteTemplateBasePassword(secret) {
    this._requireUnlocked();
    const val = String(secret ?? '');
    if (val.length > 0 && (val.length < 4 || val.length > 128)) {
      throw Object.assign(new Error('Standard-kodeord til site-skabelon skal være mellem 4 og 128 tegn (eller tomt for at rydde).'), { status: 400 });
    }
    this._payload.siteTemplateBasePassword = val;
    await this._persist();
    this.onAudit('password_site_template_base_updated', { configured: Boolean(val) });
    return this.status();
  }

  getSiteTemplateBasePasswordInternal() {
    this._requireUnlocked();
    return this._payload.siteTemplateBasePassword || '';
  }

  async upsertRuleset(rawRuleset) {
    this._requireUnlocked();
    const normalized = normalizeRuleset(rawRuleset, rawRuleset?.id || 'custom');
    const idx = this._payload.rulesets.findIndex(r => r.id === normalized.id);
    if (idx >= 0) {
      this._payload.rulesets[idx] = normalized;
    } else {
      if (this._payload.rulesets.length >= MAX_RULESETS) {
        throw Object.assign(new Error(`Maks. ${MAX_RULESETS} regelsæt tilladt.`), { status: 400 });
      }
      this._payload.rulesets.push(normalized);
    }
    await this._persist();
    this.onAudit('password_ruleset_updated', { id: normalized.id, mode: normalized.mode, minLength: normalized.minLength });
    return normalized;
  }

  async deleteRuleset(id) {
    this._requireUnlocked();
    if (id === 'default') {
      throw Object.assign(new Error('Standard-regelsættet kan ikke slettes, men kan redigeres.'), { status: 400 });
    }
    const idx = this._payload.rulesets.findIndex(r => r.id === id);
    if (idx === -1) throw Object.assign(new Error('Regelsættet blev ikke fundet.'), { status: 404 });
    this._payload.rulesets.splice(idx, 1);
    for (const entry of this._payload.entries) {
      if (entry.policyOverrideId === id) entry.policyOverrideId = null;
    }
    await this._persist();
    return { deleted: id };
  }

  // --- Entries (Safe Metadata Views Work Even While Locked) ---
  listEntriesSafe() {
    const src = this.isUnlocked() && this._payload ? this._payload.entries.map(summarizeEntrySafe) : this._index.entries;
    return (src || []).map(item => ({ ...item }));
  }

  getEntrySafe(id) {
    const cleanId = String(id || '').trim();
    const list = this.listEntriesSafe();
    return list.find(e => e.id === cleanId) || null;
  }

  findEntriesByDomain(domain) {
    const target = normalizeDomain(domain);
    if (!target) return [];
    return this.listEntriesSafe().filter(e => e.domain === target || e.domain.endsWith(`.${target}`) || target.endsWith(`.${e.domain}`));
  }

  getEntrySecretInternal(id) {
    this._requireUnlocked();
    const entry = this._payload.entries.find(e => e.id === String(id || '').trim());
    if (!entry) throw Object.assign(new Error('Kontoen blev ikke fundet i adgangskodeboksen.'), { status: 404 });
    return {
      ...entry,
      history: (entry.history || []).map(h => ({ ...h })),
    };
  }

  revealEntry(id) {
    const entry = this.getEntrySecretInternal(id);
    const totp = entry.totpSecret ? generateTotp(entry.totpSecret, { now: this.now() }) : null;
    this.onAudit('password_vault_entry_revealed', { entryId: entry.id, domain: entry.domain });
    return {
      ...summarizeEntrySafe(entry),
      password: entry.password,
      pendingPassword: entry.pendingPassword || null,
      totp,
      notes: entry.notes || '',
    };
  }

  getAllPasswordHashesInternal({ excludeEntryId = null } = {}) {
    this._requireUnlocked();
    const hashes = new Set();
    for (const entry of this._payload.entries) {
      if (excludeEntryId && entry.id === excludeEntryId) continue;
      if (entry.password) hashes.add(sha256Hex(entry.password));
    }
    return hashes;
  }

  async addEntry(input = {}) {
    this._requireUnlocked();
    if (this._payload.entries.length >= MAX_ENTRIES) {
      throw Object.assign(new Error(`Adgangskodeboksen har nået grænsen på ${MAX_ENTRIES} konti.`), { status: 400 });
    }
    const domain = normalizeDomain(input.domain || input.loginUrl || input.siteName);
    if (!domain) throw Object.assign(new Error('Angiv et gyldigt domæne eller login-URL.'), { status: 400 });
    const password = cleanPassword(input.password);
    if (!password) throw Object.assign(new Error('Adgangskode er påkrævet.'), { status: 400 });

    const tier0 = isTier0CriticalDomain(domain);
    const requestedTier = VALID_RISK_TIERS.has(input.riskTier) ? input.riskTier : (tier0 ? 'critical' : 'standard');
    const riskTier = tier0 ? 'critical' : requestedTier;
    const autoRotateAllowed = riskTier === 'standard' && !tier0 && Boolean(input.autoRotateAllowed);

    const timestamp = this.now().toISOString();
    const email = cleanStr(input.email || (String(input.username || '').includes('@') ? input.username : ''), 190).toLowerCase();
    const username = cleanStr(input.username || email, 190);
    const entry = {
      id: randomUUID(),
      siteName: cleanStr(input.siteName || domain, 120) || domain,
      domain,
      loginUrl: normalizeOptionalHttpsUrl(input.loginUrl || `https://${domain}`),
      changePasswordUrl: normalizeOptionalHttpsUrl(input.changePasswordUrl || ''),
      email,
      username,
      password,
      pendingPassword: null,
      pendingSince: null,
      pendingReason: null,
      totpSecret: extractTotpSecret(input.totpSecret || ''),
      policyOverrideId: input.policyOverrideId ? cleanStr(input.policyOverrideId, 48) : null,
      riskTier,
      autoRotateAllowed,
      playbookId: cleanStr(input.playbookId || 'generic-well-known', 60) || 'generic-well-known',
      lastRotatedAt: timestamp,
      lastBreachCheckAt: null,
      breachStatus: 'unknown',
      history: [],
      notes: cleanStr(input.notes || '', 500),
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this._payload.entries.unshift(entry);
    await this._persist();
    this.onAudit('password_vault_entry_added', { entryId: entry.id, domain: entry.domain, riskTier: entry.riskTier });
    return summarizeEntrySafe(entry);
  }

  async updateEntry(id, patch = {}) {
    this._requireUnlocked();
    const entry = this._payload.entries.find(e => e.id === String(id || '').trim());
    if (!entry) throw Object.assign(new Error('Kontoen blev ikke fundet i adgangskodeboksen.'), { status: 404 });

    const nextDomain = patch.domain !== undefined ? normalizeDomain(patch.domain) : entry.domain;
    if (!nextDomain) throw Object.assign(new Error('Ugyldigt domæne.'), { status: 400 });
    const tier0 = isTier0CriticalDomain(nextDomain);

    if (patch.siteName !== undefined) entry.siteName = cleanStr(patch.siteName, 120) || nextDomain;
    entry.domain = nextDomain;
    if (patch.loginUrl !== undefined) entry.loginUrl = normalizeOptionalHttpsUrl(patch.loginUrl);
    if (patch.changePasswordUrl !== undefined) entry.changePasswordUrl = normalizeOptionalHttpsUrl(patch.changePasswordUrl);
    if (patch.email !== undefined) entry.email = cleanStr(patch.email, 190).toLowerCase();
    if (patch.username !== undefined) entry.username = cleanStr(patch.username, 190);
    if (patch.policyOverrideId !== undefined) entry.policyOverrideId = patch.policyOverrideId ? cleanStr(patch.policyOverrideId, 48) : null;
    if (patch.playbookId !== undefined) entry.playbookId = cleanStr(patch.playbookId, 60) || 'generic-well-known';
    if (patch.notes !== undefined) entry.notes = cleanStr(patch.notes, 500);
    if (patch.totpSecret !== undefined) entry.totpSecret = patch.totpSecret ? extractTotpSecret(patch.totpSecret) : null;

    if (patch.riskTier !== undefined && VALID_RISK_TIERS.has(patch.riskTier)) {
      entry.riskTier = tier0 ? 'critical' : patch.riskTier;
    } else if (tier0) {
      entry.riskTier = 'critical';
    }
    if (patch.autoRotateAllowed !== undefined) {
      if (Boolean(patch.autoRotateAllowed) && (tier0 || entry.riskTier !== 'standard')) {
        throw Object.assign(new Error('Auto-rotation er permanent blokeret for Tier-0 (kritiske) og Tier-1 (følsomme) konti.'), { status: 403 });
      }
      entry.autoRotateAllowed = Boolean(patch.autoRotateAllowed) && entry.riskTier === 'standard' && !tier0;
    } else if (tier0 || entry.riskTier !== 'standard') {
      entry.autoRotateAllowed = false;
    }

    if (patch.password !== undefined && cleanPassword(patch.password)) {
      const nextPass = cleanPassword(patch.password);
      if (nextPass !== entry.password) {
        entry.history ||= [];
        entry.history.unshift({
          password: entry.password,
          retiredAt: this.now().toISOString(),
          reason: cleanStr(patch.reason || 'manual_update', 120),
        });
        entry.history = entry.history.slice(0, MAX_HISTORY_PER_ENTRY);
        entry.password = nextPass;
        entry.lastRotatedAt = this.now().toISOString();
      }
    }
    entry.updatedAt = this.now().toISOString();
    await this._persist();
    this.onAudit('password_vault_entry_updated', { entryId: entry.id, domain: entry.domain });
    return summarizeEntrySafe(entry);
  }

  async deleteEntry(id) {
    this._requireUnlocked();
    const idx = this._payload.entries.findIndex(e => e.id === String(id || '').trim());
    if (idx === -1) throw Object.assign(new Error('Kontoen blev ikke fundet.'), { status: 404 });
    const [removed] = this._payload.entries.splice(idx, 1);
    await this._persist();
    this.onAudit('password_vault_entry_deleted', { entryId: removed.id, domain: removed.domain }, { severity: 'warn' });
    return { deleted: removed.id, domain: removed.domain };
  }

  // --- Two-Phase Rotation Commit (Crash-Safe) ---
  async stagePendingPassword(entryId, newPassword, { reason = 'rotation' } = {}) {
    this._requireUnlocked();
    const entry = this._payload.entries.find(e => e.id === String(entryId || '').trim());
    if (!entry) throw Object.assign(new Error('Kontoen blev ikke fundet i adgangskodeboksen.'), { status: 404 });
    const cleanNew = cleanPassword(newPassword);
    if (!cleanNew) throw Object.assign(new Error('Ny adgangskode må ikke være tom.'), { status: 400 });
    entry.pendingPassword = cleanNew;
    entry.pendingSince = this.now().toISOString();
    entry.pendingReason = cleanStr(reason, 120);
    entry.updatedAt = entry.pendingSince;
    await this._persist();
    this.onAudit('password_rotation_staged', { entryId: entry.id, domain: entry.domain, reason: entry.pendingReason });
    return summarizeEntrySafe(entry);
  }

  async commitPendingPassword(entryId, { reason = null } = {}) {
    this._requireUnlocked();
    const entry = this._payload.entries.find(e => e.id === String(entryId || '').trim());
    if (!entry) throw Object.assign(new Error('Kontoen blev ikke fundet i adgangskodeboksen.'), { status: 404 });
    if (!entry.pendingPassword) {
      throw Object.assign(new Error('Ingen ventende adgangskode at bekræfte for denne konto.'), { status: 409 });
    }
    const timestamp = this.now().toISOString();
    entry.history ||= [];
    entry.history.unshift({
      password: entry.password,
      retiredAt: timestamp,
      reason: cleanStr(reason || entry.pendingReason || 'rotated', 120),
    });
    entry.history = entry.history.slice(0, MAX_HISTORY_PER_ENTRY);
    entry.password = entry.pendingPassword;
    entry.pendingPassword = null;
    entry.pendingSince = null;
    entry.pendingReason = null;
    entry.lastRotatedAt = timestamp;
    entry.breachStatus = 'rotated';
    entry.updatedAt = timestamp;
    await this._persist();
    this.onAudit('password_rotation_committed', { entryId: entry.id, domain: entry.domain });
    return summarizeEntrySafe(entry);
  }

  async discardPendingPassword(entryId) {
    this._requireUnlocked();
    const entry = this._payload.entries.find(e => e.id === String(entryId || '').trim());
    if (!entry) throw Object.assign(new Error('Kontoen blev ikke fundet i adgangskodeboksen.'), { status: 404 });
    entry.pendingPassword = null;
    entry.pendingSince = null;
    entry.pendingReason = null;
    entry.updatedAt = this.now().toISOString();
    await this._persist();
    this.onAudit('password_rotation_discarded', { entryId: entry.id, domain: entry.domain });
    return summarizeEntrySafe(entry);
  }

  async markEntryBreachStatus(entryId, status) {
    const cleanStatus = ['clean', 'breached', 'pwned', 'rotated', 'unknown'].includes(status) ? status : 'unknown';
    const timestamp = this.now().toISOString();
    if (this.isUnlocked() && this._payload) {
      const entry = this._payload.entries.find(e => e.id === entryId);
      if (entry) {
        entry.breachStatus = cleanStatus;
        entry.lastBreachCheckAt = timestamp;
        await this._persist();
      }
      return;
    }
    const idxEntry = this._index.entries.find(e => e.id === entryId);
    if (idxEntry) {
      idxEntry.breachStatus = cleanStatus;
      idxEntry.lastBreachCheckAt = timestamp;
      const serializedIndex = `${JSON.stringify(this._index, null, 2)}\n`;
      const run = async () => {
        await mkdir(dirname(this.indexPath), { recursive: true });
        const tmp = `${this.indexPath}.tmp-${process.pid}-${randomUUID()}`;
        await writeFile(tmp, serializedIndex, { mode: 0o600 });
        await chmod(tmp, 0o600).catch(() => {});
        await rename(tmp, this.indexPath);
      };
      const next = this._writeQueue.then(run, run);
      this._writeQueue = next.catch(() => {});
      await next;
    }
  }

  async importCredentials(format, rawText) {
    this._requireUnlocked();
    const parsed = parseImportedCredentials(format, rawText);
    let added = 0;
    let skipped = 0;
    const existingKeys = new Set(this._payload.entries.map(e => `${e.domain}|${(e.username || e.email || '').toLowerCase()}`));
    const timestamp = this.now().toISOString();

    for (const item of parsed) {
      if (this._payload.entries.length >= MAX_ENTRIES) break;
      const dedupKey = `${item.domain}|${(item.username || item.email || '').toLowerCase()}`;
      if (existingKeys.has(dedupKey)) {
        skipped++;
        continue;
      }
      existingKeys.add(dedupKey);
      const tier0 = isTier0CriticalDomain(item.domain);
      this._payload.entries.push({
        id: randomUUID(),
        siteName: item.siteName || item.domain,
        domain: item.domain,
        loginUrl: item.loginUrl || `https://${item.domain}`,
        changePasswordUrl: '',
        email: item.email || '',
        username: item.username || item.email || '',
        password: item.password,
        pendingPassword: null,
        pendingSince: null,
        pendingReason: null,
        totpSecret: item.totpSecret || null,
        policyOverrideId: null,
        riskTier: tier0 ? 'critical' : 'standard',
        autoRotateAllowed: false,
        playbookId: 'generic-well-known',
        lastRotatedAt: timestamp,
        lastBreachCheckAt: null,
        breachStatus: 'unknown',
        history: [],
        notes: item.notes || '',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      added++;
    }
    const totalEntries = this._payload.entries.length;
    if (added > 0) {
      await this._persist();
      this.onAudit('password_vault_imported', { format, added, skipped });
    }
    return { added, skipped, totalEntries };
  }

  // --- Full Hygiene & Compliance Audit (Requires Unlocked Vault) ---
  auditHygiene() {
    this._requireUnlocked();
    const hashCounts = new Map();
    for (const entry of this._payload.entries) {
      const h = sha256Hex(entry.password);
      hashCounts.set(h, (hashCounts.get(h) || 0) + 1);
    }

    const results = [];
    let reusedCount = 0;
    let nonCompliantCount = 0;
    let expiredCount = 0;
    let totalScore = 0;

    for (const entry of this._payload.entries) {
      const ruleset = this.getRuleset(entry.policyOverrideId || 'default');
      const ownHash = sha256Hex(entry.password);
      const isReused = (hashCounts.get(ownHash) || 0) > 1;
      const otherHashes = isReused ? new Set([ownHash]) : new Set();
      const historyHashes = (entry.history || []).map(h => sha256Hex(h.password));
      const forbiddenExtras = extractForbiddenContextTokens(entry);
      const evaluation = validatePassword(entry.password, ruleset, {
        forbiddenExtras,
        existingHashes: otherHashes,
        historyHashes,
        lastRotatedAt: entry.lastRotatedAt,
        now: this.now(),
      });
      if (isReused) reusedCount++;
      if (!evaluation.valid) nonCompliantCount++;
      if (evaluation.expired) expiredCount++;
      totalScore += evaluation.score;
      results.push({
        entryId: entry.id,
        siteName: entry.siteName,
        domain: entry.domain,
        rulesetId: ruleset.id,
        reused: isReused,
        ...evaluation,
      });
    }

    const count = this._payload.entries.length;
    return {
      auditedAt: this.now().toISOString(),
      totalEntries: count,
      averageScore: count ? Math.round(totalScore / count) : 100,
      reusedCount,
      nonCompliantCount,
      expiredCount,
      results,
    };
  }
}
