// Zero-dependency AES-256-GCM authenticated secret & configuration vault (Node 22 built-in node:crypto).
// Stores Unified Web Config Center secrets & settings encrypted at rest in dataDir/encrypted-config.json (mode 0600).
// Never writes plaintext secrets to disk and never returns raw secret values in public snapshots.

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  KIOSK_BOARD_PROFILES,
  KIOSK_HEADER_WIDGETS,
  KIOSK_LAYOUT_PRESETS,
  KIOSK_SCOPES,
  KIOSK_THEMES,
  KIOSK_WIDGET_CATALOG,
  defaultKioskLayout,
  normalizeKioskLayout,
  normalizeKioskScopes,
  classifyKioskFirmware,
  projectKioskFirmware,
} from './kiosk-controller.mjs';
import { normalizeOffsiteBackupConfig } from './offsite-backup.mjs';
import {
  AGENT_DIRECTIONS,
  AGENT_PEER_KINDS,
  AGENT_PEER_PRESETS,
  normalizeAgentScopes,
  validateAgentEndpointUrl,
} from './agent-hub.mjs';
import { normalizeGithubHubConfig } from './github-hub.mjs';
import { EMAIL_PRIVACY_MODES, normalizeEmailPrivacyMode } from './email-privacy-firewall.mjs';

const ENVELOPE_AAD = Buffer.from('astinus-encrypted-config-v1', 'utf8');
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const FORBIDDEN_SORT_FOLDERS = /^(?:trash|papirkurv|deleted(?:\s+items)?|slettet|slettede(?:\s+elementer)?|bin|spam|junk|uønsket)$/i;
const SAFE_SORT_FOLDER_RE = /^[A-Za-z0-9ÆØÅæøå /_-]{2,40}$/;
const VALID_STT_PROVIDERS = new Set(['auto', 'openai', 'groq', 'gemini', 'local']);
const MAX_AGENT_PEERS = 16;
const MAX_CUSTOM_SORT_RULES = 25;
const MAX_KIOSK_DEVICES = 12;
const MAX_PASSKEYS = 10;

function cleanStr(value, max = 240) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function cleanSecret(value, max = 500) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim().slice(0, max);
}

function cleanPort(value, fallback) {
  if (value === '' || value === null || value === undefined) return fallback;
  const n = Math.round(Number(value));
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}

function cleanOptionalInt(value, min, max) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function cleanOptionalFloat(value, min, max) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n * 100) / 100;
}

function deriveAesKey(secretMaterial, salt) {
  return scryptSync(Buffer.from(String(secretMaterial), 'utf8'), salt, 32, SCRYPT_PARAMS);
}

export function encryptEnvelope(payload, masterSecret) {
  const secret = cleanSecret(masterSecret, 1024);
  if (secret.length < 16) {
    throw new Error('Krypteringsnøgle skal være mindst 16 tegn.');
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveAesKey(secret, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(ENVELOPE_AAD);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encrypted: true,
    version: 1,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64url'),
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

export function decryptEnvelope(envelope, secretCandidates = []) {
  if (!envelope || typeof envelope !== 'object' || envelope.encrypted !== true || envelope.alg !== 'aes-256-gcm') {
    throw new Error('Ugyldig krypteret konvolut (forventede aes-256-gcm).');
  }
  const salt = Buffer.from(String(envelope.salt || ''), 'base64url');
  const iv = Buffer.from(String(envelope.iv || ''), 'base64url');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64url');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64url');
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
    throw new Error('Krypteret konvolut er beskadiget.');
  }

  const keys = [...new Set((Array.isArray(secretCandidates) ? secretCandidates : [secretCandidates]).map(s => cleanSecret(s, 1024)).filter(s => s.length >= 16))];
  if (!keys.length) {
    throw new Error('Ingen gyldig krypteringsnøgle tilgængelig til dekryptering.');
  }

  let lastError = null;
  for (let i = 0; i < keys.length; i++) {
    try {
      const key = deriveAesKey(keys[i], salt);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(ENVELOPE_AAD);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      return { data: JSON.parse(plain), matchedKeyIndex: i };
    } catch (error) {
      lastError = error;
    }
  }
  throw Object.assign(new Error('Kunne ikke dekryptere encrypted-config.json (forkert nøgle eller ændret fil).'), { cause: lastError });
}

export function validateCustomSortRule(raw) {
  const match = cleanStr(raw?.match, 120);
  const action = raw?.action === 'ignore' ? 'ignore' : 'folder';
  const field = ['any', 'from', 'subject', 'domain'].includes(raw?.field) ? raw.field : 'any';
  const folder = action === 'ignore' ? '' : cleanStr(raw?.folder, 40);
  const label = cleanStr(raw?.label || (action === 'ignore' ? `Ignorér: ${match}` : folder), 80);
  if (match.length < 2) throw new Error('Sorteringsregel kræver et søgemønster på mindst 2 tegn (fx @skole.dk).');
  if (action === 'folder') {
    if (!SAFE_SORT_FOLDER_RE.test(folder) || folder.includes('..')) {
      throw new Error('Mappenavn skal være 2–40 bogstaver/tal uden ugyldige tegn.');
    }
    const leaf = folder.split('/').pop().trim();
    if (FORBIDDEN_SORT_FOLDERS.test(folder) || FORBIDDEN_SORT_FOLDERS.test(leaf)) {
      throw new Error('Sorteringsregler må aldrig flytte e-mails til Trash, Papirkurv eller Spam.');
    }
  }
  return {
    id: typeof raw?.id === 'string' && raw.id.length <= 64 ? raw.id : randomUUID(),
    match,
    field,
    action,
    folder,
    label: label || folder || match,
  };
}

export function emptyVaultConfig() {
  return {
    llm: {
      openaiApiKey: '',
      anthropicApiKey: '',
      geminiApiKey: '',
      openrouterApiKey: '',
      ollamaBaseUrl: '',
      ollamaModel: '',
      fastModel: '',
      textModel: '',
      escalationModel: '',
      visionModel: '',
      voiceModel: '',
      usdToDkk: null,
    },
    email: {
      personal: {
        imapHost: '',
        imapPort: 993,
        imapUser: '',
        imapPassword: '',
        smtpHost: '',
        smtpPort: 465,
        smtpUser: '',
        smtpPassword: '',
        from: '',
        allowSort: null,
        dailySortHour: null,
      },
      assistant: {
        imapHost: '',
        imapPort: 993,
        imapUser: '',
        imapPassword: '',
        smtpHost: '',
        smtpPort: 465,
        smtpUser: '',
        smtpPassword: '',
        from: '',
        trustedSenders: '',
        autoRecipients: '',
        pollMinutes: null,
        morningDigestTo: '',
      },
      customSortRules: [],
      privacy: {
        mode: '',
        localSort: null,
      },
    },
    voice: {
      sttProvider: '',
      groqApiKey: '',
      groqSttModel: '',
      geminiSttModel: '',
      localSttUrl: '',
      localSttModel: '',
      localSttApiKey: '',
      siriToken: '',
    },
    calendar: {
      clientId: '',
      clientSecret: '',
      redirectUri: '',
      allowWrite: null,
    },
    limits: {
      apiCallsPerDay: null,
      outputTokensPerDay: null,
      outputTokensPerCall: null,
      inputBytes: null,
      vapidSubject: '',
      rejseplanenApiKey: '',
      lanAgentUrl: '',
      lanReadToken: '',
      lanWriteToken: '',
    },
    kiosk: {
      layout: defaultKioskLayout('balanced'),
      devices: [],
    },
    passkeys: [],
    backupOffsite: normalizeOffsiteBackupConfig({}),
    agentPeers: [],
    githubHub: normalizeGithubHubConfig({}),
    sentinel: {
      hibpApiKey: '',
      xposedOrNotEnabled: true,
    },
    updatedAt: null,
  };
}

function normalizeAgentPeer(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanStr(raw.id, 64);
  const name = cleanStr(raw.name, 60);
  const kind = AGENT_PEER_KINDS.includes(String(raw.kind || '').toLowerCase()) ? String(raw.kind).toLowerCase() : 'custom';
  const direction = AGENT_DIRECTIONS.includes(String(raw.direction || '').toLowerCase()) ? String(raw.direction).toLowerCase() : 'inbound_mcp';
  const token = cleanSecret(raw.token, 128);
  if (!id || !name || token.length < 20) return null;
  let endpointUrl = '';
  if (raw.endpointUrl) {
    try { endpointUrl = validateAgentEndpointUrl(raw.endpointUrl); } catch { endpointUrl = ''; }
  }
  return {
    id,
    name,
    kind,
    direction,
    token,
    scopes: normalizeAgentScopes(raw.scopes),
    model: cleanStr(raw.model, 120),
    endpointUrl,
    outboundSecret: cleanSecret(raw.outboundSecret, 256),
    systemPrompt: cleanStr(raw.systemPrompt, 600),
    enabled: raw.enabled !== false,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    rotatedAt: typeof raw.rotatedAt === 'string' ? raw.rotatedAt : null,
    lastSeenAt: typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : null,
  };
}

function normalizePasskey(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanStr(raw.id, 64);
  const credentialId = cleanStr(raw.credentialId, 256);
  const label = cleanStr(raw.label, 48);
  const publicKeyPem = typeof raw.publicKeyPem === 'string' && raw.publicKeyPem.includes('BEGIN PUBLIC KEY') ? raw.publicKeyPem : '';
  if (!id || !credentialId || !publicKeyPem) return null;
  return {
    id,
    credentialId,
    label: label || 'Min enhed',
    publicKeyPem,
    alg: Number(raw.alg) === -257 ? -257 : -7,
    signCount: Math.max(0, Math.round(Number(raw.signCount) || 0)),
    transports: Array.isArray(raw.transports) ? raw.transports.map(t => cleanStr(t, 24)).filter(Boolean).slice(0, 6) : [],
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    lastUsedAt: typeof raw.lastUsedAt === 'string' ? raw.lastUsedAt : null,
  };
}

function normalizeKioskDevice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanStr(raw.id, 64);
  const name = cleanStr(raw.name, 48);
  const token = cleanSecret(raw.token, 128);
  if (!id || !name || token.length < 20) return null;
  return {
    id,
    name,
    token,
    scopes: normalizeKioskScopes(raw.scopes),
    layoutOverride: raw.layoutOverride ? normalizeKioskLayout(raw.layoutOverride) : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    rotatedAt: typeof raw.rotatedAt === 'string' ? raw.rotatedAt : null,
    lastSeenAt: typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : null,
  };
}

function normalizeVaultConfig(raw) {
  const base = emptyVaultConfig();
  if (!raw || typeof raw !== 'object') return base;
  const llm = raw.llm && typeof raw.llm === 'object' ? raw.llm : {};
  const email = raw.email && typeof raw.email === 'object' ? raw.email : {};
  const personal = email.personal && typeof email.personal === 'object' ? email.personal : {};
  const assistant = email.assistant && typeof email.assistant === 'object' ? email.assistant : {};
  const voice = raw.voice && typeof raw.voice === 'object' ? raw.voice : {};
  const calendar = raw.calendar && typeof raw.calendar === 'object' ? raw.calendar : {};
  const limits = raw.limits && typeof raw.limits === 'object' ? raw.limits : {};
  const kiosk = raw.kiosk && typeof raw.kiosk === 'object' ? raw.kiosk : {};

  const rules = [];
  if (Array.isArray(email.customSortRules)) {
    for (const r of email.customSortRules.slice(0, MAX_CUSTOM_SORT_RULES)) {
      try { rules.push(validateCustomSortRule(r)); } catch { /* skip invalid stored rule */ }
    }
  }

  const devices = [];
  if (Array.isArray(kiosk.devices)) {
    for (const d of kiosk.devices.slice(0, MAX_KIOSK_DEVICES)) {
      const clean = normalizeKioskDevice(d);
      if (clean) devices.push(clean);
    }
  }

  const passkeys = [];
  if (Array.isArray(raw.passkeys)) {
    for (const p of raw.passkeys.slice(0, MAX_PASSKEYS)) {
      const clean = normalizePasskey(p);
      if (clean) passkeys.push(clean);
    }
  }

  let backupOffsite = normalizeOffsiteBackupConfig({});
  try {
    backupOffsite = normalizeOffsiteBackupConfig(raw.backupOffsite);
  } catch { /* fallback to empty offsite config if corrupted */ }

  const agentPeers = [];
  if (Array.isArray(raw.agentPeers)) {
    for (const ap of raw.agentPeers.slice(0, MAX_AGENT_PEERS)) {
      const clean = normalizeAgentPeer(ap);
      if (clean) agentPeers.push(clean);
    }
  }

  return {
    llm: {
      openaiApiKey: cleanSecret(llm.openaiApiKey),
      anthropicApiKey: cleanSecret(llm.anthropicApiKey),
      geminiApiKey: cleanSecret(llm.geminiApiKey),
      openrouterApiKey: cleanSecret(llm.openrouterApiKey),
      ollamaBaseUrl: cleanStr(llm.ollamaBaseUrl, 200),
      ollamaModel: cleanStr(llm.ollamaModel, 100),
      fastModel: cleanStr(llm.fastModel, 120),
      textModel: cleanStr(llm.textModel, 120),
      escalationModel: cleanStr(llm.escalationModel, 120),
      visionModel: cleanStr(llm.visionModel, 120),
      voiceModel: cleanStr(llm.voiceModel, 120),
      usdToDkk: cleanOptionalFloat(llm.usdToDkk, 1, 50),
    },
    email: {
      personal: {
        imapHost: cleanStr(personal.imapHost, 160),
        imapPort: cleanPort(personal.imapPort, 993),
        imapUser: cleanStr(personal.imapUser, 160),
        imapPassword: cleanSecret(personal.imapPassword),
        smtpHost: cleanStr(personal.smtpHost, 160),
        smtpPort: cleanPort(personal.smtpPort, 465),
        smtpUser: cleanStr(personal.smtpUser, 160),
        smtpPassword: cleanSecret(personal.smtpPassword),
        from: cleanStr(personal.from, 180),
        allowSort: typeof personal.allowSort === 'boolean' ? personal.allowSort : null,
        dailySortHour: cleanOptionalInt(personal.dailySortHour, 0, 23),
      },
      assistant: {
        imapHost: cleanStr(assistant.imapHost, 160),
        imapPort: cleanPort(assistant.imapPort, 993),
        imapUser: cleanStr(assistant.imapUser, 160),
        imapPassword: cleanSecret(assistant.imapPassword),
        smtpHost: cleanStr(assistant.smtpHost, 160),
        smtpPort: cleanPort(assistant.smtpPort, 465),
        smtpUser: cleanStr(assistant.smtpUser, 160),
        smtpPassword: cleanSecret(assistant.smtpPassword),
        from: cleanStr(assistant.from, 180),
        trustedSenders: cleanStr(assistant.trustedSenders, 500),
        autoRecipients: cleanStr(assistant.autoRecipients, 500),
        pollMinutes: cleanOptionalInt(assistant.pollMinutes, 0, 1440),
        morningDigestTo: cleanStr(assistant.morningDigestTo, 180),
      },
      customSortRules: rules,
      privacy: {
        mode: EMAIL_PRIVACY_MODES.includes(String(email.privacy?.mode || '').toLowerCase())
          ? String(email.privacy.mode).toLowerCase()
          : '',
        localSort: typeof email.privacy?.localSort === 'boolean' ? email.privacy.localSort : null,
      },
    },
    voice: {
      sttProvider: VALID_STT_PROVIDERS.has(String(voice.sttProvider || '').toLowerCase()) ? String(voice.sttProvider).toLowerCase() : '',
      groqApiKey: cleanSecret(voice.groqApiKey),
      groqSttModel: cleanStr(voice.groqSttModel, 100),
      geminiSttModel: cleanStr(voice.geminiSttModel, 100),
      localSttUrl: cleanStr(voice.localSttUrl, 200),
      localSttModel: cleanStr(voice.localSttModel, 100),
      localSttApiKey: cleanSecret(voice.localSttApiKey),
      siriToken: cleanSecret(voice.siriToken),
    },
    calendar: {
      clientId: cleanStr(calendar.clientId, 240),
      clientSecret: cleanSecret(calendar.clientSecret),
      redirectUri: cleanStr(calendar.redirectUri, 240),
      allowWrite: typeof calendar.allowWrite === 'boolean' ? calendar.allowWrite : null,
    },
    limits: {
      apiCallsPerDay: cleanOptionalInt(limits.apiCallsPerDay, 1, 5000),
      outputTokensPerDay: cleanOptionalInt(limits.outputTokensPerDay, 1000, 10_000_000),
      outputTokensPerCall: cleanOptionalInt(limits.outputTokensPerCall, 256, 200_000),
      inputBytes: cleanOptionalInt(limits.inputBytes, 8192, 10_000_000),
      vapidSubject: cleanStr(limits.vapidSubject, 180),
      rejseplanenApiKey: cleanSecret(limits.rejseplanenApiKey),
      lanAgentUrl: cleanStr(limits.lanAgentUrl, 200),
      lanReadToken: cleanSecret(limits.lanReadToken),
      lanWriteToken: cleanSecret(limits.lanWriteToken),
    },
    kiosk: {
      layout: normalizeKioskLayout(kiosk.layout),
      devices,
    },
    passkeys,
    backupOffsite,
    agentPeers,
    githubHub: normalizeGithubHubConfig(raw.githubHub),
    openClaw: raw.openClaw || {},
    movia: raw.movia || {},
    sentinel: {
      hibpApiKey: cleanSecret(raw.sentinel?.hibpApiKey),
      xposedOrNotEnabled: raw.sentinel?.xposedOrNotEnabled !== undefined ? Boolean(raw.sentinel.xposedOrNotEnabled) : true,
    },
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

export class EncryptedConfigVault {
  #writeQueue = Promise.resolve();
  #kioskFirmwareObservations = new Map();

  constructor({
    filePath,
    primaryKey,
    fallbackKeys = [],
    keySource = 'JARVIS_ACCESS_TOKEN',
    now = () => new Date(),
  }) {
    this.filePath = filePath;
    this.primaryKey = cleanSecret(primaryKey, 1024);
    this.fallbackKeys = (Array.isArray(fallbackKeys) ? fallbackKeys : []).map(k => cleanSecret(k, 1024)).filter(Boolean);
    this.keySource = keySource;
    this.now = now;
    this.config = emptyVaultConfig();
    this.existsOnDisk = false;
  }

  async load() {
    this.#kioskFirmwareObservations.clear();
    let raw;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.config = emptyVaultConfig();
        this.existsOnDisk = false;
        return this.config;
      }
      throw error;
    }
    const parsed = JSON.parse(raw);
    const { data, matchedKeyIndex } = decryptEnvelope(parsed, [this.primaryKey, ...this.fallbackKeys]);
    this.config = normalizeVaultConfig(data);
    this.existsOnDisk = true;
    // Re-encrypt under primaryKey if decrypted via fallback/previous key (seamless key rotation).
    if (matchedKeyIndex > 0) {
      await this.#persist(this.config);
    }
    return this.config;
  }

  async #persist(nextConfig) {
    const run = async () => {
      const envelope = encryptEnvelope(nextConfig, this.primaryKey);
      const dir = dirname(this.filePath);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `.encrypted-config-${randomUUID()}.tmp`);
      await writeFile(tmp, JSON.stringify(envelope, null, 2), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.filePath);
      this.config = nextConfig;
      this.existsOnDisk = true;
    };
    const next = this.#writeQueue.then(run, run);
    this.#writeQueue = next.catch(() => {});
    return next;
  }

  async #mutate(mutatorFn) {
    const run = async () => {
      const draft = structuredClone(this.config);
      let skipped = false;
      const result = await mutatorFn(draft, { skipPersist: () => { skipped = true; } });
      if (skipped) return result;
      const normalized = normalizeVaultConfig(draft);
      const envelope = encryptEnvelope(normalized, this.primaryKey);
      const dir = dirname(this.filePath);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `.encrypted-config-${randomUUID()}.tmp`);
      await writeFile(tmp, JSON.stringify(envelope, null, 2), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.filePath);
      this.config = normalized;
      this.existsOnDisk = true;
      return result;
    };
    const next = this.#writeQueue.then(run, run);
    this.#writeQueue = next.catch(() => {});
    return next;
  }

  async flush() {
    await this.#writeQueue;
  }

  /**
   * Merge partial user updates into encrypted vault. Blank secret strings preserve existing secrets;
   * pass clearSecrets: ['fieldName'] to explicitly remove a stored secret.
   */
  async update(patch = {}) {
    const clear = new Set(Array.isArray(patch.clearSecrets) ? patch.clearSecrets.map(String) : []);
    return this.#mutate(next => {
      const mergeSecret = (targetObj, field, clearKey, rawVal) => {
        if (clear.has(clearKey) || clear.has(field)) {
          targetObj[field] = '';
          return;
        }
        if (typeof rawVal === 'string' && rawVal.trim()) {
          targetObj[field] = cleanSecret(rawVal);
        }
      };

      if (patch.llm && typeof patch.llm === 'object') {
        const src = patch.llm;
        mergeSecret(next.llm, 'openaiApiKey', 'llm.openaiApiKey', src.openaiApiKey);
        mergeSecret(next.llm, 'anthropicApiKey', 'llm.anthropicApiKey', src.anthropicApiKey);
        mergeSecret(next.llm, 'geminiApiKey', 'llm.geminiApiKey', src.geminiApiKey);
        mergeSecret(next.llm, 'openrouterApiKey', 'llm.openrouterApiKey', src.openrouterApiKey);
        for (const f of ['ollamaBaseUrl', 'ollamaModel', 'fastModel', 'textModel', 'escalationModel', 'visionModel', 'voiceModel']) {
          if (Object.hasOwn(src, f)) next.llm[f] = cleanStr(src[f], 160);
        }
        if (Object.hasOwn(src, 'usdToDkk')) next.llm.usdToDkk = cleanOptionalFloat(src.usdToDkk, 1, 50);
      }

      if (patch.email && typeof patch.email === 'object') {
        if (patch.email.personal && typeof patch.email.personal === 'object') {
          const src = patch.email.personal;
          for (const f of ['imapHost', 'imapUser', 'smtpHost', 'smtpUser', 'from']) {
            if (Object.hasOwn(src, f)) next.email.personal[f] = cleanStr(src[f], 180);
          }
          if (Object.hasOwn(src, 'imapPort')) next.email.personal.imapPort = cleanPort(src.imapPort, 993);
          if (Object.hasOwn(src, 'smtpPort')) next.email.personal.smtpPort = cleanPort(src.smtpPort, 465);
          if (Object.hasOwn(src, 'allowSort')) next.email.personal.allowSort = typeof src.allowSort === 'boolean' ? src.allowSort : null;
          if (Object.hasOwn(src, 'dailySortHour')) next.email.personal.dailySortHour = cleanOptionalInt(src.dailySortHour, 0, 23);
          mergeSecret(next.email.personal, 'imapPassword', 'email.personal.imapPassword', src.imapPassword);
          mergeSecret(next.email.personal, 'smtpPassword', 'email.personal.smtpPassword', src.smtpPassword);
        }
        if (patch.email.assistant && typeof patch.email.assistant === 'object') {
          const src = patch.email.assistant;
          for (const f of ['imapHost', 'imapUser', 'smtpHost', 'smtpUser', 'from', 'trustedSenders', 'autoRecipients', 'morningDigestTo']) {
            if (Object.hasOwn(src, f)) next.email.assistant[f] = cleanStr(src[f], 500);
          }
          if (Object.hasOwn(src, 'imapPort')) next.email.assistant.imapPort = cleanPort(src.imapPort, 993);
          if (Object.hasOwn(src, 'smtpPort')) next.email.assistant.smtpPort = cleanPort(src.smtpPort, 465);
          if (Object.hasOwn(src, 'pollMinutes')) next.email.assistant.pollMinutes = cleanOptionalInt(src.pollMinutes, 0, 1440);
          mergeSecret(next.email.assistant, 'imapPassword', 'email.assistant.imapPassword', src.imapPassword);
          mergeSecret(next.email.assistant, 'smtpPassword', 'email.assistant.smtpPassword', src.smtpPassword);
        }
        if (Array.isArray(patch.email.customSortRules)) {
          if (patch.email.customSortRules.length > MAX_CUSTOM_SORT_RULES) {
            throw new Error(`Maksimalt ${MAX_CUSTOM_SORT_RULES} brugerdefinerede sorteringsregler.`);
          }
          next.email.customSortRules = patch.email.customSortRules.map(validateCustomSortRule);
        }
      }

      if (patch.voice && typeof patch.voice === 'object') {
        const src = patch.voice;
        if (Object.hasOwn(src, 'sttProvider')) {
          const p = String(src.sttProvider || '').trim().toLowerCase();
          if (p && !VALID_STT_PROVIDERS.has(p)) throw new Error('Ugyldig STT-udbyder (brug auto, openai, groq, gemini eller local).');
          next.voice.sttProvider = p;
        }
        for (const f of ['groqSttModel', 'geminiSttModel', 'localSttUrl', 'localSttModel']) {
          if (Object.hasOwn(src, f)) next.voice[f] = cleanStr(src[f], 200);
        }
        mergeSecret(next.voice, 'groqApiKey', 'voice.groqApiKey', src.groqApiKey);
        mergeSecret(next.voice, 'localSttApiKey', 'voice.localSttApiKey', src.localSttApiKey);
        if (clear.has('voice.siriToken') || clear.has('siriToken')) {
          next.voice.siriToken = '';
        } else if (typeof src.siriToken === 'string' && src.siriToken.trim()) {
          const tok = cleanSecret(src.siriToken);
          if (tok.length < 16) throw new Error('Siri-token skal være mindst 16 tegn.');
          next.voice.siriToken = tok;
        }
      }

      if (patch.calendar && typeof patch.calendar === 'object') {
        const src = patch.calendar;
        if (Object.hasOwn(src, 'clientId')) next.calendar.clientId = cleanStr(src.clientId, 240);
        if (Object.hasOwn(src, 'redirectUri')) next.calendar.redirectUri = cleanStr(src.redirectUri, 240);
        if (Object.hasOwn(src, 'allowWrite')) next.calendar.allowWrite = typeof src.allowWrite === 'boolean' ? src.allowWrite : null;
        mergeSecret(next.calendar, 'clientSecret', 'calendar.clientSecret', src.clientSecret);
      }

      if (patch.limits && typeof patch.limits === 'object') {
        const src = patch.limits;
        if (Object.hasOwn(src, 'apiCallsPerDay')) next.limits.apiCallsPerDay = cleanOptionalInt(src.apiCallsPerDay, 1, 5000);
        if (Object.hasOwn(src, 'outputTokensPerDay')) next.limits.outputTokensPerDay = cleanOptionalInt(src.outputTokensPerDay, 1000, 10_000_000);
        if (Object.hasOwn(src, 'outputTokensPerCall')) next.limits.outputTokensPerCall = cleanOptionalInt(src.outputTokensPerCall, 256, 200_000);
        if (Object.hasOwn(src, 'inputBytes')) next.limits.inputBytes = cleanOptionalInt(src.inputBytes, 8192, 10_000_000);
        if (Object.hasOwn(src, 'vapidSubject')) next.limits.vapidSubject = cleanStr(src.vapidSubject, 180);
        if (Object.hasOwn(src, 'lanAgentUrl')) next.limits.lanAgentUrl = cleanStr(src.lanAgentUrl, 200);
        mergeSecret(next.limits, 'rejseplanenApiKey', 'limits.rejseplanenApiKey', src.rejseplanenApiKey);
        mergeSecret(next.limits, 'lanReadToken', 'limits.lanReadToken', src.lanReadToken);
        mergeSecret(next.limits, 'lanWriteToken', 'limits.lanWriteToken', src.lanWriteToken);
      }

      if (patch.sentinel && typeof patch.sentinel === 'object') {
        const src = patch.sentinel;
        next.sentinel ||= emptyVaultConfig().sentinel;
        mergeSecret(next.sentinel, 'hibpApiKey', 'sentinel.hibpApiKey', src.hibpApiKey);
        if (Object.hasOwn(src, 'xposedOrNotEnabled')) {
          next.sentinel.xposedOrNotEnabled = Boolean(src.xposedOrNotEnabled);
        }
      }

      next.updatedAt = this.now().toISOString();
      return normalizeVaultConfig(next);
    });
  }

  async addCustomSortRule(ruleInput) {
    const rule = validateCustomSortRule(ruleInput);
    return this.#mutate(next => {
      if (next.email.customSortRules.length >= MAX_CUSTOM_SORT_RULES) {
        throw new Error(`Maksimalt ${MAX_CUSTOM_SORT_RULES} brugerdefinerede sorteringsregler.`);
      }
      next.email.customSortRules.push(rule);
      next.updatedAt = this.now().toISOString();
      return rule;
    });
  }

  async removeCustomSortRule(ruleId) {
    return this.#mutate(next => {
      const before = next.email.customSortRules.length;
      next.email.customSortRules = next.email.customSortRules.filter(r => r.id !== ruleId);
      if (next.email.customSortRules.length === before) {
        throw Object.assign(new Error('Sorteringsreglen blev ikke fundet.'), { status: 404 });
      }
      next.updatedAt = this.now().toISOString();
      return { deleted: true, id: ruleId };
    });
  }

  async rotateSiriToken() {
    const generated = `ast_siri_${randomBytes(24).toString('base64url')}`;
    const updated = await this.update({ voice: { siriToken: generated } });
    return { token: generated, createdAt: updated.updatedAt };
  }

  customSortRules() {
    return structuredClone(this.config.email.customSortRules || []);
  }

  kioskLayout() {
    return structuredClone(this.config.kiosk?.layout || defaultKioskLayout('balanced'));
  }

  #firmwareFor(d) {
    const observation = this.#kioskFirmwareObservations.get(d.id);
    // Bound the runtime observation to the *current* token, including rotation
    // racing an authenticated request. Never expose the internal fingerprint.
    const expected = createHash('sha256').update(d.token).digest('hex');
    return projectKioskFirmware(observation?.fingerprint === expected ? observation : null, this.now().getTime());
  }

  #publicKioskDevice(d) {
    return {
      id: d.id,
      name: d.name,
      scopes: [...d.scopes],
      hasToken: Boolean(d.token),
      tokenHint: d.token ? `${d.token.slice(0, 8)}…${d.token.slice(-4)}` : '',
      hasLayoutOverride: Boolean(d.layoutOverride),
      layoutOverride: d.layoutOverride ? structuredClone(d.layoutOverride) : null,
      createdAt: d.createdAt,
      rotatedAt: d.rotatedAt,
      lastSeenAt: d.lastSeenAt,
      firmwareCapabilities: this.#firmwareFor(d),
    };
  }

  listKioskDevices() {
    return (this.config.kiosk?.devices || []).map(d => this.#publicKioskDevice(d));
  }

  getKioskDeviceInternal(deviceId) {
    const found = (this.config.kiosk?.devices || []).find(d => d.id === deviceId);
    return found ? { ...structuredClone(found), firmwareCapabilities: this.#firmwareFor(found) } : null;
  }

  async setKioskLayout(layoutInput, { deviceId = '' } = {}) {
    const normalized = normalizeKioskLayout(layoutInput, { strict: true });
    return this.#mutate(next => {
      if (deviceId) {
        const target = (next.kiosk.devices || []).find(d => d.id === deviceId);
        if (!target) throw Object.assign(new Error('Kiosk-enhed blev ikke fundet.'), { status: 404 });
        target.layoutOverride = normalized;
      } else {
        next.kiosk.layout = normalized;
      }
      next.updatedAt = this.now().toISOString();
      return normalized;
    });
  }

  async createKioskDevice({ name, scopes, layoutOverride = null } = {}) {
    const cleanName = cleanStr(name, 48);
    if (cleanName.length < 2) {
      throw Object.assign(new Error('Navn på 4" skærm skal være mindst 2 tegn (fx Køkken-skærm).'), { status: 400 });
    }
    const normalizedScopes = normalizeKioskScopes(scopes);
    const normalizedOverride = layoutOverride ? normalizeKioskLayout(layoutOverride, { strict: true }) : null;
    return this.#mutate(next => {
      if ((next.kiosk.devices || []).length >= MAX_KIOSK_DEVICES) {
        throw Object.assign(new Error(`Maksimalt ${MAX_KIOSK_DEVICES} kiosk-skærme kan registreres.`), { status: 400 });
      }
      const token = `astk_${randomBytes(30).toString('base64url')}`;
      const nowIso = this.now().toISOString();
      const record = {
        id: randomUUID(),
        name: cleanName,
        token,
        scopes: normalizedScopes,
        layoutOverride: normalizedOverride,
        createdAt: nowIso,
        rotatedAt: null,
        lastSeenAt: null,
      };
      next.kiosk.devices.push(record);
      next.updatedAt = nowIso;
      return { device: this.#publicKioskDevice(record), token };
    });
  }

  async updateKioskDevice(deviceId, patch = {}) {
    return this.#mutate(next => {
      const target = (next.kiosk.devices || []).find(d => d.id === deviceId);
      if (!target) throw Object.assign(new Error('Kiosk-enhed blev ikke fundet.'), { status: 404 });
      if (Object.hasOwn(patch, 'name')) {
        const cleanName = cleanStr(patch.name, 48);
        if (cleanName.length < 2) throw Object.assign(new Error('Navn skal være mindst 2 tegn.'), { status: 400 });
        target.name = cleanName;
      }
      if (Object.hasOwn(patch, 'scopes')) {
        target.scopes = normalizeKioskScopes(patch.scopes);
      }
      if (Object.hasOwn(patch, 'layoutOverride')) {
        target.layoutOverride = patch.layoutOverride === null
          ? null
          : normalizeKioskLayout(patch.layoutOverride, { strict: true });
      }
      next.updatedAt = this.now().toISOString();
      return this.#publicKioskDevice(target);
    });
  }

  async rotateKioskDeviceToken(deviceId) {
    return this.#mutate(next => {
      const target = (next.kiosk.devices || []).find(d => d.id === deviceId);
      if (!target) throw Object.assign(new Error('Kiosk-enhed blev ikke fundet.'), { status: 404 });
      const token = `astk_${randomBytes(30).toString('base64url')}`;
      const nowIso = this.now().toISOString();
      target.token = token;
      target.rotatedAt = nowIso;
      next.updatedAt = nowIso;
      return { device: this.#publicKioskDevice(target), token };
    });
  }

  async deleteKioskDevice(deviceId) {
    return this.#mutate(next => {
      const before = (next.kiosk.devices || []).length;
      next.kiosk.devices = (next.kiosk.devices || []).filter(d => d.id !== deviceId);
      if (next.kiosk.devices.length === before) {
        throw Object.assign(new Error('Kiosk-enhed blev ikke fundet.'), { status: 404 });
      }
      next.updatedAt = this.now().toISOString();
      return { deleted: true, id: deviceId };
    });
  }

  authenticateKioskToken(presentedToken, { firmwareUserAgent } = {}) {
    const candidate = cleanSecret(presentedToken, 128);
    if (candidate.length < 20) return null;
    const candidateDigest = createHash('sha256').update(candidate).digest();
    const devices = this.config.kiosk?.devices || [];
    for (const device of devices) {
      if (!device.token || device.token.length < 20) continue;
      const expectedDigest = createHash('sha256').update(device.token).digest();
      if (timingSafeEqual(candidateDigest, expectedDigest)) {
        device.lastSeenAt = this.now().toISOString();
        // Only snapshot requests opt into observation; action headers, failed
        // authentication and owner previews never establish a firmware claim.
        if (firmwareUserAgent !== undefined) {
          const ids = new Set(devices.map(d => d.id));
          for (const id of this.#kioskFirmwareObservations.keys()) {
            if (!ids.has(id)) this.#kioskFirmwareObservations.delete(id);
          }
          this.#kioskFirmwareObservations.set(device.id, {
            claim: classifyKioskFirmware(firmwareUserAgent),
            observedMs: this.now().getTime(),
            fingerprint: expectedDigest.toString('hex'),
          });
        }
        return {
          id: device.id,
          name: device.name,
          scopes: [...device.scopes],
          layoutOverride: device.layoutOverride ? structuredClone(device.layoutOverride) : null,
          lastSeenAt: device.lastSeenAt,
        };
      }
    }
    return null;
  }

  kioskPublicSnapshot() {
    return {
      layout: this.kioskLayout(),
      devices: this.listKioskDevices(),
      presets: Object.values(KIOSK_LAYOUT_PRESETS).map(p => ({
        preset: p.preset,
        label: p.label,
        theme: p.theme,
        columns: p.columns,
        pagesCount: p.pages.length,
      })),
      themes: [...KIOSK_THEMES],
      widgetCatalog: [...KIOSK_WIDGET_CATALOG],
      headerWidgets: [...KIOSK_HEADER_WIDGETS],
      scopes: [...KIOSK_SCOPES],
      boards: [...KIOSK_BOARD_PROFILES],
    };
  }

  listPasskeys() {
    return (this.config.passkeys || []).map(p => ({
      id: p.id,
      label: p.label,
      alg: p.alg === -257 ? 'RS256' : 'ES256',
      signCount: p.signCount,
      transports: [...(p.transports || [])],
      createdAt: p.createdAt,
      lastUsedAt: p.lastUsedAt,
    }));
  }

  storedPasskeysInternal() {
    return structuredClone(this.config.passkeys || []);
  }

  async addPasskey(record) {
    const clean = normalizePasskey(record);
    if (!clean) throw Object.assign(new Error('Ugyldig Passkey-registrering.'), { status: 400 });
    await this.#mutate(next => {
      if ((next.passkeys || []).length >= MAX_PASSKEYS) {
        throw Object.assign(new Error(`Maksimalt ${MAX_PASSKEYS} Passkeys kan registreres.`), { status: 400 });
      }
      if ((next.passkeys || []).some(p => p.credentialId === clean.credentialId)) {
        throw Object.assign(new Error('Denne Passkey er allerede registreret.'), { status: 409 });
      }
      next.passkeys.push(clean);
      next.updatedAt = this.now().toISOString();
    });
    return this.listPasskeys().find(p => p.id === clean.id);
  }

  async recordPasskeyUse(passkeyId, { signCount, usedAt } = {}) {
    return this.#mutate((next, { skipPersist }) => {
      const target = (next.passkeys || []).find(p => p.id === passkeyId);
      if (!target) {
        skipPersist();
        return null;
      }
      if (Number.isFinite(Number(signCount))) target.signCount = Math.max(target.signCount || 0, Math.round(Number(signCount)));
      target.lastUsedAt = typeof usedAt === 'string' ? usedAt : this.now().toISOString();
      next.updatedAt = this.now().toISOString();
      return structuredClone(target);
    });
  }

  async deletePasskey(passkeyId) {
    return this.#mutate(next => {
      const before = (next.passkeys || []).length;
      next.passkeys = (next.passkeys || []).filter(p => p.id !== passkeyId);
      if (next.passkeys.length === before) {
        throw Object.assign(new Error('Passkey blev ikke fundet.'), { status: 404 });
      }
      next.updatedAt = this.now().toISOString();
      return { deleted: true, id: passkeyId };
    });
  }

  offsiteBackupConfigInternal() {
    return structuredClone(this.config.backupOffsite || normalizeOffsiteBackupConfig({}));
  }

  offsiteBackupPublic() {
    const o = this.config.backupOffsite || normalizeOffsiteBackupConfig({});
    return {
      enabled: Boolean(o.enabled),
      provider: o.provider || 'webdav',
      baseUrl: o.baseUrl || '',
      username: o.username || '',
      hasPassword: Boolean(o.password),
      hasBearerToken: Boolean(o.bearerToken),
      autoSyncNightly: o.autoSyncNightly !== false,
      lastSyncAt: o.lastSyncAt || null,
      lastSyncedFile: o.lastSyncedFile || null,
      lastError: o.lastError || null,
    };
  }

  async updateOffsiteBackup(patch = {}) {
    await this.#mutate(next => {
      const cur = next.backupOffsite || normalizeOffsiteBackupConfig({});
      const merged = {
        ...cur,
        ...(Object.hasOwn(patch, 'enabled') ? { enabled: Boolean(patch.enabled) } : {}),
        ...(Object.hasOwn(patch, 'provider') ? { provider: patch.provider } : {}),
        ...(Object.hasOwn(patch, 'baseUrl') ? { baseUrl: patch.baseUrl } : {}),
        ...(Object.hasOwn(patch, 'username') ? { username: patch.username } : {}),
        ...(Object.hasOwn(patch, 'autoSyncNightly') ? { autoSyncNightly: Boolean(patch.autoSyncNightly) } : {}),
        ...(typeof patch.password === 'string' && patch.password.trim() ? { password: patch.password } : {}),
        ...(typeof patch.bearerToken === 'string' && patch.bearerToken.trim() ? { bearerToken: patch.bearerToken } : {}),
      };
      if (patch.clearPassword) merged.password = '';
      if (patch.clearBearerToken) merged.bearerToken = '';
      next.backupOffsite = normalizeOffsiteBackupConfig(merged);
      next.updatedAt = this.now().toISOString();
    });
    return this.offsiteBackupPublic();
  }

  async recordOffsiteSyncStatus(status = {}) {
    await this.#mutate(next => {
      const cur = next.backupOffsite || normalizeOffsiteBackupConfig({});
      next.backupOffsite = normalizeOffsiteBackupConfig({
        ...cur,
        ...(Object.hasOwn(status, 'lastSyncAt') ? { lastSyncAt: status.lastSyncAt } : {}),
        ...(Object.hasOwn(status, 'lastSyncedFile') ? { lastSyncedFile: status.lastSyncedFile } : {}),
        ...(Object.hasOwn(status, 'lastError') ? { lastError: status.lastError } : {}),
      });
      next.updatedAt = this.now().toISOString();
    });
    return this.offsiteBackupPublic();
  }

  // =========================================================================
  // Multi-Agent Federation Hub Peers (Antigravity, ChatGPT, Gemini, Flow, A2A)
  // =========================================================================
  listAgentPeers() {
    return (this.config.agentPeers || []).map(p => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      direction: p.direction,
      scopes: [...p.scopes],
      model: p.model || '',
      endpointUrl: p.endpointUrl || '',
      hasOutboundSecret: Boolean(p.outboundSecret),
      systemPrompt: p.systemPrompt || '',
      tokenPrefix: `${p.token.slice(0, 10)}…`,
      enabled: p.enabled !== false,
      createdAt: p.createdAt,
      rotatedAt: p.rotatedAt || null,
      lastSeenAt: p.lastSeenAt || null,
    }));
  }

  storedAgentPeersInternal() {
    return structuredClone(this.config.agentPeers || []);
  }

  async addAgentPeer(input = {}) {
    const presetKey = String(input.preset || '').toLowerCase();
    const preset = Object.hasOwn(AGENT_PEER_PRESETS, presetKey) ? AGENT_PEER_PRESETS[presetKey] : null;
    const name = cleanStr(input.name || preset?.name || '', 60);
    if (!name) throw Object.assign(new Error('Angiv et navn til agenten.'), { status: 400 });
    const kind = AGENT_PEER_KINDS.includes(String(input.kind || preset?.kind || '').toLowerCase())
      ? String(input.kind || preset?.kind).toLowerCase()
      : 'custom';
    const direction = AGENT_DIRECTIONS.includes(String(input.direction || preset?.direction || '').toLowerCase())
      ? String(input.direction || preset?.direction).toLowerCase()
      : 'inbound_mcp';
    const endpointUrl = input.endpointUrl ? validateAgentEndpointUrl(input.endpointUrl) : '';
    if (direction === 'outbound_a2a' && !endpointUrl) {
      throw Object.assign(new Error('Ekstern A2A / Webhook-agent kræver en gyldig HTTPS (eller lokal LAN) URL.'), { status: 400 });
    }
    const { recordId, token } = await this.#mutate(next => {
      if ((next.agentPeers || []).length >= MAX_AGENT_PEERS) {
        throw Object.assign(new Error(`Maksimalt ${MAX_AGENT_PEERS} tilsluttede agenter understøttes.`), { status: 400 });
      }
      const nextToken = `asta_${randomBytes(24).toString('hex')}`;
      const nowIso = this.now().toISOString();
      const record = normalizeAgentPeer({
        id: randomUUID(),
        name,
        kind,
        direction,
        token: nextToken,
        scopes: Array.isArray(input.scopes) && input.scopes.length ? input.scopes : (preset?.scopes || ['read:context', 'tasks:claim', 'tasks:submit']),
        model: cleanStr(input.model || preset?.model || '', 120),
        endpointUrl,
        outboundSecret: cleanSecret(input.outboundSecret || '', 256),
        systemPrompt: cleanStr(input.systemPrompt || preset?.systemPrompt || '', 600),
        enabled: true,
        createdAt: nowIso,
        rotatedAt: null,
        lastSeenAt: null,
      });
      next.agentPeers = [...(next.agentPeers || []), record];
      next.updatedAt = nowIso;
      return { recordId: record.id, token: nextToken };
    });
    return { peer: this.listAgentPeers().find(p => p.id === recordId), token };
  }

  async rotateAgentPeerToken(peerId) {
    const { token } = await this.#mutate(next => {
      const target = (next.agentPeers || []).find(p => p.id === peerId);
      if (!target) throw Object.assign(new Error('Agent blev ikke fundet.'), { status: 404 });
      const nextToken = `asta_${randomBytes(24).toString('hex')}`;
      const nowIso = this.now().toISOString();
      target.token = nextToken;
      target.rotatedAt = nowIso;
      next.updatedAt = nowIso;
      return { token: nextToken };
    });
    return { peer: this.listAgentPeers().find(p => p.id === peerId), token };
  }

  async deleteAgentPeer(peerId) {
    return this.#mutate(next => {
      const before = (next.agentPeers || []).length;
      next.agentPeers = (next.agentPeers || []).filter(p => p.id !== peerId);
      if (next.agentPeers.length === before) {
        throw Object.assign(new Error('Agent blev ikke fundet.'), { status: 404 });
      }
      next.updatedAt = this.now().toISOString();
      return { deleted: true, id: peerId };
    });
  }

  authenticateAgentPeer(presentedToken) {
    const raw = String(presentedToken || '').trim();
    if (!raw || !raw.startsWith('asta_') || raw.length < 24) return null;
    const providedHash = createHash('sha256').update(raw, 'utf8').digest();
    for (const p of this.config.agentPeers || []) {
      if (!p.token || p.enabled === false) continue;
      const expectedHash = createHash('sha256').update(p.token, 'utf8').digest();
      if (timingSafeEqual(providedHash, expectedHash)) {
        return structuredClone(p);
      }
    }
    return null;
  }

  async touchAgentPeer(peerId) {
    await this.#mutate((next, { skipPersist }) => {
      const copy = (next.agentPeers || []).find(p => p.id === peerId);
      if (!copy) {
        skipPersist();
        return;
      }
      const nowMs = this.now().getTime();
      if (copy.lastSeenAt && (nowMs - Date.parse(copy.lastSeenAt)) < 60_000) {
        skipPersist();
        return;
      }
      copy.lastSeenAt = new Date(nowMs).toISOString();
    });
  }

  openClawInternal() { return structuredClone(this.config.openClaw || {}); }

  async setOpenClaw(settings) {
    await this.#mutate(next => { next.openClaw = structuredClone(settings); });
  }

  moviaInternal() {
    return structuredClone(this.config.movia || {});
  }

  async setMovia(settings) {
    await this.#mutate(next => { next.movia = structuredClone(settings); });
  }

  githubHubConfigInternal() {
    return structuredClone(normalizeGithubHubConfig(this.config.githubHub));
  }

  githubHubPublic() {
    const cfg = normalizeGithubHubConfig(this.config.githubHub);
    const hasToken = cfg.token.length >= 12;
    return {
      enabled: cfg.enabled,
      hasToken,
      ready: Boolean(cfg.enabled && hasToken && cfg.allowedRepos.length > 0),
      defaultOwner: cfg.defaultOwner,
      allowedRepos: [...cfg.allowedRepos],
      allowWriteProposals: cfg.allowWriteProposals,
    };
  }

  async updateGithubHub(patch = {}) {
    if (!patch || typeof patch !== 'object') {
      throw Object.assign(new Error('Ugyldig GitHub Broker konfiguration.'), { status: 400 });
    }
    await this.#mutate(next => {
      const prev = normalizeGithubHubConfig(next.githubHub);
      const rawToken = patch.clearToken === true
        ? ''
        : (typeof patch.token === 'string' && patch.token.trim() ? patch.token.trim() : prev.token);
      const defaultOwner = patch.defaultOwner !== undefined ? patch.defaultOwner : prev.defaultOwner;
      const allowedRepos = patch.allowedRepos !== undefined ? patch.allowedRepos : prev.allowedRepos;
      const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled;
      const allowWriteProposals = patch.allowWriteProposals !== undefined
        ? Boolean(patch.allowWriteProposals)
        : prev.allowWriteProposals;

      next.githubHub = normalizeGithubHubConfig({
        enabled,
        token: rawToken,
        defaultOwner,
        allowedRepos,
        allowWriteProposals,
      });
      next.updatedAt = this.now().toISOString();
    });
    return this.githubHubPublic();
  }

  async updateEmailPrivacy({ mode, localSort } = {}) {
    await this.#mutate(next => {
      next.email ||= emptyVaultConfig().email;
      next.email.privacy ||= { mode: '', localSort: null };
      if (mode !== undefined) {
        const m = String(mode || '').trim().toLowerCase();
        if (!EMAIL_PRIVACY_MODES.includes(m)) {
          throw Object.assign(new Error('Ugyldig e-mail privatlivstilstand (brug local_only, local_screened eller redact_only).'), { status: 400 });
        }
        next.email.privacy.mode = m;
      }
      if (localSort !== undefined) {
        next.email.privacy.localSort = Boolean(localSort);
      }
      next.updatedAt = this.now().toISOString();
    });
    return {
      mode: normalizeEmailPrivacyMode(this.config.email?.privacy?.mode, 'local_screened'),
      localSort: this.config.email?.privacy?.localSort !== false,
    };
  }

  secretValues() {
    const c = this.config;
    const kioskTokens = (c.kiosk?.devices || []).map(d => d.token).filter(Boolean);
    const agentTokens = (c.agentPeers || []).flatMap(p => [p.token, p.outboundSecret]).filter(Boolean);
    return [
      c.llm.openaiApiKey,
      c.llm.anthropicApiKey,
      c.llm.geminiApiKey,
      c.llm.openrouterApiKey,
      c.email.personal.imapPassword,
      c.email.personal.smtpPassword,
      c.email.assistant.imapPassword,
      c.email.assistant.smtpPassword,
      c.voice.groqApiKey,
      c.voice.localSttApiKey,
      c.voice.siriToken,
      c.calendar.clientSecret,
      c.limits.rejseplanenApiKey,
      c.openClaw?.token,
      c.movia?.secret,
      c.limits.lanReadToken,
      c.limits.lanWriteToken,
      c.backupOffsite?.password,
      c.backupOffsite?.bearerToken,
      c.githubHub?.token,
      c.sentinel?.hibpApiKey,
      ...kioskTokens,
      ...agentTokens,
    ].filter(Boolean);
  }

  /**
   * Produces process.env-compatible overrides for live runtime hot-reload without restarting Node.
   */
  toEnvOverrides() {
    const c = this.config;
    const out = {};
    const setIf = (key, val) => {
      if (val !== '' && val !== null && val !== undefined) out[key] = String(val);
    };

    setIf('OPENAI_API_KEY', c.llm.openaiApiKey);
    setIf('ANTHROPIC_API_KEY', c.llm.anthropicApiKey);
    setIf('GEMINI_API_KEY', c.llm.geminiApiKey);
    setIf('OPENROUTER_API_KEY', c.llm.openrouterApiKey);
    setIf('OLLAMA_BASE_URL', c.llm.ollamaBaseUrl);
    setIf('OLLAMA_MODEL', c.llm.ollamaModel);
    setIf('OPENAI_FAST_MODEL', c.llm.fastModel);
    setIf('OPENAI_TEXT_MODEL', c.llm.textModel);
    setIf('OPENAI_ESCALATION_MODEL', c.llm.escalationModel);
    setIf('ASTINUS_VISION_MODEL', c.llm.visionModel);
    setIf('OPENAI_VOICE_MODEL', c.llm.voiceModel);
    setIf('ASTINUS_USD_TO_DKK', c.llm.usdToDkk);

    setIf('JARVIS_IMAP_HOST', c.email.personal.imapHost);
    if (c.email.personal.imapHost) setIf('JARVIS_IMAP_PORT', c.email.personal.imapPort);
    setIf('JARVIS_IMAP_USER', c.email.personal.imapUser);
    setIf('JARVIS_IMAP_PASSWORD', c.email.personal.imapPassword);
    setIf('JARVIS_SMTP_HOST', c.email.personal.smtpHost);
    if (c.email.personal.smtpHost) setIf('JARVIS_SMTP_PORT', c.email.personal.smtpPort);
    setIf('JARVIS_SMTP_USER', c.email.personal.smtpUser);
    setIf('JARVIS_SMTP_PASSWORD', c.email.personal.smtpPassword);
    setIf('JARVIS_SMTP_FROM', c.email.personal.from);
    if (typeof c.email.personal.allowSort === 'boolean') {
      out.JARVIS_IMAP_ALLOW_SORT = c.email.personal.allowSort ? 'yes' : 'no';
    }
    setIf('JARVIS_EMAIL_DAILY_SORT_HOUR', c.email.personal.dailySortHour);

    setIf('ASTINUS_MAIL_IMAP_HOST', c.email.assistant.imapHost);
    if (c.email.assistant.imapHost) setIf('ASTINUS_MAIL_IMAP_PORT', c.email.assistant.imapPort);
    setIf('ASTINUS_MAIL_IMAP_USER', c.email.assistant.imapUser);
    setIf('ASTINUS_MAIL_IMAP_PASSWORD', c.email.assistant.imapPassword);
    setIf('ASTINUS_MAIL_SMTP_HOST', c.email.assistant.smtpHost);
    if (c.email.assistant.smtpHost) setIf('ASTINUS_MAIL_SMTP_PORT', c.email.assistant.smtpPort);
    setIf('ASTINUS_MAIL_SMTP_USER', c.email.assistant.smtpUser);
    setIf('ASTINUS_MAIL_SMTP_PASSWORD', c.email.assistant.smtpPassword);
    setIf('ASTINUS_MAIL_FROM', c.email.assistant.from);
    setIf('ASTINUS_MAIL_TRUSTED_SENDERS', c.email.assistant.trustedSenders);
    setIf('ASTINUS_MAIL_AUTO_RECIPIENTS', c.email.assistant.autoRecipients);
    setIf('ASTINUS_MAIL_POLL_MINUTES', c.email.assistant.pollMinutes);
    setIf('ASTINUS_MAIL_MORNING_DIGEST_TO', c.email.assistant.morningDigestTo);
    setIf('ASTINUS_EMAIL_PRIVACY_MODE', c.email.privacy?.mode);
    if (typeof c.email.privacy?.localSort === 'boolean') {
      out.ASTINUS_EMAIL_LOCAL_SORT = c.email.privacy.localSort ? 'yes' : 'no';
    }

    setIf('ASTINUS_STT_PROVIDER', c.voice.sttProvider);
    setIf('GROQ_API_KEY', c.voice.groqApiKey);
    setIf('GROQ_STT_MODEL', c.voice.groqSttModel);
    setIf('GEMINI_STT_MODEL', c.voice.geminiSttModel);
    setIf('LOCAL_STT_URL', c.voice.localSttUrl);
    setIf('LOCAL_STT_MODEL', c.voice.localSttModel);
    setIf('LOCAL_STT_API_KEY', c.voice.localSttApiKey);
    setIf('ASTINUS_SIRI_TOKEN', c.voice.siriToken);

    setIf('GOOGLE_OAUTH_CLIENT_ID', c.calendar.clientId);
    setIf('GOOGLE_OAUTH_CLIENT_SECRET', c.calendar.clientSecret);
    setIf('GOOGLE_OAUTH_REDIRECT_URI', c.calendar.redirectUri);
    if (typeof c.calendar.allowWrite === 'boolean') {
      out.GOOGLE_CALENDAR_WRITE = c.calendar.allowWrite ? 'yes' : 'no';
    }

    setIf('JARVIS_API_CALLS_PER_DAY', c.limits.apiCallsPerDay);
    setIf('JARVIS_API_OUTPUT_TOKENS_PER_DAY', c.limits.outputTokensPerDay);
    setIf('JARVIS_API_OUTPUT_TOKENS_PER_CALL', c.limits.outputTokensPerCall);
    setIf('JARVIS_API_INPUT_BYTES', c.limits.inputBytes);
    setIf('VAPID_SUBJECT', c.limits.vapidSubject);
    setIf('REJSEPLANEN_API_KEY', c.limits.rejseplanenApiKey);
    setIf('JARVIS_LAN_AGENT_URL', c.limits.lanAgentUrl);
    setIf('JARVIS_LAN_READ_TOKEN', c.limits.lanReadToken);
    setIf('JARVIS_LAN_WRITE_TOKEN', c.limits.lanWriteToken);
    setIf('HIBP_API_KEY', c.sentinel?.hibpApiKey);
    if (typeof c.sentinel?.xposedOrNotEnabled === 'boolean') {
      out.ASTINUS_SENTINEL_XPOSEDORNOT = c.sentinel.xposedOrNotEnabled ? 'yes' : 'no';
    }

    return out;
  }

  /**
   * Public browser-safe snapshot: NEVER includes any secret string!
   */
  publicSnapshot(baseEnv = {}) {
    const c = this.config;
    const eff = { ...baseEnv, ...this.toEnvOverrides() };
    const hasValidKey = (val, requireSk = false) => {
      const s = String(val || '').trim();
      if (!s || /REPLACE/i.test(s)) return false;
      return requireSk ? s.startsWith('sk-') : true;
    };

    return {
      encryption: {
        enabled: true,
        algorithm: 'aes-256-gcm',
        kdf: 'scrypt',
        keySource: this.keySource,
        persistedEncrypted: this.existsOnDisk,
        updatedAt: c.updatedAt,
      },
      llm: {
        hasOpenaiKey: hasValidKey(eff.OPENAI_API_KEY, true),
        hasAnthropicKey: hasValidKey(eff.ANTHROPIC_API_KEY),
        hasGeminiKey: hasValidKey(eff.GEMINI_API_KEY),
        hasOpenrouterKey: hasValidKey(eff.OPENROUTER_API_KEY),
        ollamaBaseUrl: String(eff.OLLAMA_BASE_URL || ''),
        ollamaModel: String(eff.OLLAMA_MODEL || ''),
        fastModel: String(eff.OPENAI_FAST_MODEL || 'gpt-4.1-mini'),
        textModel: String(eff.OPENAI_TEXT_MODEL || 'gpt-6.1-sol'),
        escalationModel: String(eff.OPENAI_ESCALATION_MODEL || ''),
        visionModel: String(eff.ASTINUS_VISION_MODEL || ''),
        voiceModel: String(eff.OPENAI_VOICE_MODEL || 'gpt-realtime-2.1'),
        usdToDkk: Number(eff.ASTINUS_USD_TO_DKK || 7.0),
      },
      email: {
        personal: {
          imapHost: String(eff.JARVIS_IMAP_HOST || ''),
          imapPort: Number(eff.JARVIS_IMAP_PORT || 993),
          imapUser: String(eff.JARVIS_IMAP_USER || ''),
          hasImapPassword: Boolean(eff.JARVIS_IMAP_PASSWORD),
          smtpHost: String(eff.JARVIS_SMTP_HOST || ''),
          smtpPort: Number(eff.JARVIS_SMTP_PORT || 465),
          smtpUser: String(eff.JARVIS_SMTP_USER || ''),
          hasSmtpPassword: Boolean(eff.JARVIS_SMTP_PASSWORD),
          from: String(eff.JARVIS_SMTP_FROM || ''),
          allowSort: eff.JARVIS_IMAP_ALLOW_SORT === 'yes',
          dailySortHour: eff.JARVIS_EMAIL_DAILY_SORT_HOUR !== undefined && eff.JARVIS_EMAIL_DAILY_SORT_HOUR !== ''
            ? Number(eff.JARVIS_EMAIL_DAILY_SORT_HOUR)
            : null,
        },
        assistant: {
          imapHost: String(eff.ASTINUS_MAIL_IMAP_HOST || ''),
          imapPort: Number(eff.ASTINUS_MAIL_IMAP_PORT || 993),
          imapUser: String(eff.ASTINUS_MAIL_IMAP_USER || ''),
          hasImapPassword: Boolean(eff.ASTINUS_MAIL_IMAP_PASSWORD),
          smtpHost: String(eff.ASTINUS_MAIL_SMTP_HOST || ''),
          smtpPort: Number(eff.ASTINUS_MAIL_SMTP_PORT || 465),
          smtpUser: String(eff.ASTINUS_MAIL_SMTP_USER || ''),
          hasSmtpPassword: Boolean(eff.ASTINUS_MAIL_SMTP_PASSWORD),
          from: String(eff.ASTINUS_MAIL_FROM || ''),
          trustedSenders: String(eff.ASTINUS_MAIL_TRUSTED_SENDERS || ''),
          autoRecipients: String(eff.ASTINUS_MAIL_AUTO_RECIPIENTS || ''),
          pollMinutes: eff.ASTINUS_MAIL_POLL_MINUTES !== undefined && eff.ASTINUS_MAIL_POLL_MINUTES !== ''
            ? Number(eff.ASTINUS_MAIL_POLL_MINUTES)
            : 10,
          morningDigestTo: String(eff.ASTINUS_MAIL_MORNING_DIGEST_TO || ''),
        },
        customSortRules: this.customSortRules(),
        privacy: {
          mode: normalizeEmailPrivacyMode(eff.ASTINUS_EMAIL_PRIVACY_MODE, 'local_screened'),
          localSort: eff.ASTINUS_EMAIL_LOCAL_SORT !== 'no',
        },
      },
      voice: {
        sttProvider: String(eff.ASTINUS_STT_PROVIDER || 'auto'),
        hasGroqKey: hasValidKey(eff.GROQ_API_KEY),
        groqSttModel: String(eff.GROQ_STT_MODEL || 'whisper-large-v3-turbo'),
        geminiSttModel: String(eff.GEMINI_STT_MODEL || 'gemini-2.5-flash'),
        localSttUrl: String(eff.LOCAL_STT_URL || ''),
        localSttModel: String(eff.LOCAL_STT_MODEL || 'whisper-1'),
        hasLocalSttApiKey: Boolean(eff.LOCAL_STT_API_KEY),
        hasSiriToken: String(eff.ASTINUS_SIRI_TOKEN || '').trim().length >= 16,
      },
      calendar: {
        clientId: String(eff.GOOGLE_OAUTH_CLIENT_ID || ''),
        hasClientSecret: Boolean(eff.GOOGLE_OAUTH_CLIENT_SECRET),
        redirectUri: String(eff.GOOGLE_OAUTH_REDIRECT_URI || ''),
        allowWrite: eff.GOOGLE_CALENDAR_WRITE === 'yes',
      },
      limits: {
        apiCallsPerDay: Number(eff.JARVIS_API_CALLS_PER_DAY || 200),
        outputTokensPerDay: Number(eff.JARVIS_API_OUTPUT_TOKENS_PER_DAY || 300000),
        outputTokensPerCall: Number(eff.JARVIS_API_OUTPUT_TOKENS_PER_CALL || 22000),
        inputBytes: Number(eff.JARVIS_API_INPUT_BYTES || 512000),
        vapidSubject: String(eff.VAPID_SUBJECT || 'mailto:astinus@localhost'),
        hasRejseplanenKey: Boolean(eff.REJSEPLANEN_API_KEY),
        lanAgentUrl: String(eff.JARVIS_LAN_AGENT_URL || ''),
        hasLanReadToken: Boolean(eff.JARVIS_LAN_READ_TOKEN),
        hasLanWriteToken: Boolean(eff.JARVIS_LAN_WRITE_TOKEN),
      },
      sentinel: {
        hasHibpApiKey: hasValidKey(eff.HIBP_API_KEY),
        xposedOrNotEnabled: eff.ASTINUS_SENTINEL_XPOSEDORNOT !== 'no',
      },
      kiosk: this.kioskPublicSnapshot(),
    };
  }
}
