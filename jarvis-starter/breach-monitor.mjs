// Zero-dependency Multi-Source Breach Surveillance & Local IMAP Security Watcher (Node 22 ESM).
// Providers:
//   1. Have I Been Pwned (HIBP) API v3 — breachedaccount + pasteaccount (API key required)
//   2. Pwned Passwords Range API — free zero-knowledge k-anonymity (5-char SHA-1 prefix only, Add-Padding: true)
//   3. XposedOrNot REST API — free secondary email breach check
//   4. Pluggable HTTPS breach provider registry (e.g. DeHashed / LeakCheck / custom)
//   5. 100% local IMAP email security classifier (breach notices, suspicious logins, unrequested resets, shadow account discovery)

import { sha1Hex } from './password-policy.mjs';
import { normalizeDomain } from './password-vault.mjs';

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const USER_AGENT = 'ASTINUS-PasswordSentinel/1.0';

function cleanStr(value, max = 240) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

export function normalizeEmail(raw) {
  const email = cleanStr(raw, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) throw Object.assign(new Error('Ugyldig e-mailadresse.'), { status: 400 });
  return email;
}

function classifyHibpSeverity(dataClasses = []) {
  const lower = (Array.isArray(dataClasses) ? dataClasses : []).map(c => String(c || '').toLowerCase());
  if (lower.some(c => c === 'passwords' || c.includes('password') && !c.includes('hint'))) {
    return { severity: 'critical', passwordExposed: true };
  }
  if (lower.some(c => c.includes('hint') || c.includes('security question') || c.includes('auth token') || c.includes('api key'))) {
    return { severity: 'high', passwordExposed: true };
  }
  return { severity: 'medium', passwordExposed: false };
}

export async function checkHibpBreaches(email, { apiKey, fetchImpl = fetch, timeoutMs = 12_000 } = {}) {
  const cleanEmail = normalizeEmail(email);
  const key = cleanStr(apiKey, 200);
  if (!key) {
    return { provider: 'hibp', skipped: true, reason: 'missing_api_key', email: cleanEmail, findings: [] };
  }
  const url = `https://haveibeenpwned.com/api/v3/breachedaccount/${encodeURIComponent(cleanEmail)}?truncateResponse=false`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      'hibp-api-key': key,
      'user-agent': USER_AGENT,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (res.status === 404) {
    return { provider: 'hibp', skipped: false, email: cleanEmail, findings: [] };
  }
  if (res.status === 429) {
    const retryAfterSec = Number(res.headers?.get?.('retry-after') || 10);
    return {
      provider: 'hibp',
      skipped: true,
      rateLimited: true,
      retryAfterSec: Number.isFinite(retryAfterSec) ? retryAfterSec : 10,
      email: cleanEmail,
      findings: [],
    };
  }
  if (res.status === 401 || res.status === 403) {
    throw Object.assign(new Error('HIBP API-nøgle blev afvist (HTTP 401/403). Kontrollér din nøgle i indstillingerne.'), { status: 401 });
  }
  if (!res.ok) {
    throw new Error(`HIBP svarede med HTTP ${res.status}.`);
  }

  const raw = await res.json();
  const list = Array.isArray(raw) ? raw : [];
  const findings = list.map(b => {
    const dataClasses = Array.isArray(b?.DataClasses) ? b.DataClasses.map(c => cleanStr(c, 80)) : [];
    const { severity, passwordExposed } = classifyHibpSeverity(dataClasses);
    const domain = normalizeDomain(b?.Domain || b?.Name || '');
    return {
      source: 'hibp',
      kind: 'email_breach',
      dedupKey: `hibp:${cleanEmail}:${cleanStr(b?.Name || domain, 80).toLowerCase()}`,
      email: cleanEmail,
      domain,
      siteName: cleanStr(b?.Title || b?.Name || domain, 120),
      breachName: cleanStr(b?.Name || '', 120),
      breachDate: cleanStr(b?.BreachDate || '', 32),
      addedDate: cleanStr(b?.AddedDate || '', 40),
      pwnCount: Number(b?.PwnCount) || 0,
      dataClasses,
      passwordExposed,
      isVerified: Boolean(b?.IsVerified),
      isSensitive: Boolean(b?.IsSensitive),
      severity,
      summary: `${cleanStr(b?.Title || b?.Name, 80)} (${cleanStr(b?.BreachDate || 'ukendt dato', 20)}): ${dataClasses.slice(0, 4).join(', ') || 'kontooplysninger'}`,
    };
  });

  return { provider: 'hibp', skipped: false, email: cleanEmail, findings };
}

export async function checkHibpPastes(email, { apiKey, fetchImpl = fetch, timeoutMs = 12_000 } = {}) {
  const cleanEmail = normalizeEmail(email);
  const key = cleanStr(apiKey, 200);
  if (!key) {
    return { provider: 'hibp-pastes', skipped: true, reason: 'missing_api_key', email: cleanEmail, findings: [] };
  }
  const url = `https://haveibeenpwned.com/api/v3/pasteaccount/${encodeURIComponent(cleanEmail)}`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      'hibp-api-key': key,
      'user-agent': USER_AGENT,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) {
    return { provider: 'hibp-pastes', skipped: false, email: cleanEmail, findings: [] };
  }
  if (res.status === 429) {
    return { provider: 'hibp-pastes', skipped: true, rateLimited: true, email: cleanEmail, findings: [] };
  }
  if (!res.ok) {
    throw new Error(`HIBP Paste API svarede med HTTP ${res.status}.`);
  }
  const raw = await res.json();
  const list = Array.isArray(raw) ? raw : [];
  const findings = list.map(p => ({
    source: 'hibp-pastes',
    kind: 'paste_leak',
    dedupKey: `hibp-paste:${cleanEmail}:${cleanStr(p?.Source || 'paste', 40)}:${cleanStr(p?.Id || '', 80)}`,
    email: cleanEmail,
    domain: '',
    siteName: cleanStr(p?.Title || p?.Source || 'Paste-læk', 120),
    breachName: cleanStr(`${p?.Source || 'Paste'}:${p?.Id || ''}`, 120),
    breachDate: cleanStr(p?.Date || '', 40),
    dataClasses: ['Email addresses', 'Potential credentials'],
    passwordExposed: true,
    severity: 'high',
    summary: `E-mail fundet i paste-læk (${cleanStr(p?.Source || 'Ukendt kilde', 40)}${p?.Title ? `: ${cleanStr(p.Title, 60)}` : ''}).`,
  }));
  return { provider: 'hibp-pastes', skipped: false, email: cleanEmail, findings };
}

// Zero-Knowledge k-Anonymity check against Pwned Passwords Range API (free, no key needed).
// Sends ONLY the first 5 uppercase hex chars of SHA-1(password) with Add-Padding: true.
export async function checkPasswordPwnedKAnon(password, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const raw = String(password ?? '');
  if (!raw) return { pwned: false, count: 0, prefix: '' };
  const fullHash = sha1Hex(raw);
  const prefix = fullHash.slice(0, 5);
  const suffix = fullHash.slice(5);
  const url = `https://api.pwnedpasswords.com/range/${prefix}`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      'user-agent': USER_AGENT,
      'add-padding': 'true',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Pwned Passwords Range API svarede med HTTP ${res.status}.`);
  }
  const body = await res.text();
  let count = 0;
  for (const line of body.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const candidateSuffix = line.slice(0, idx).trim().toUpperCase();
    if (candidateSuffix === suffix) {
      const parsed = parseInt(line.slice(idx + 1).trim(), 10);
      count = Number.isFinite(parsed) ? parsed : 0;
      break;
    }
  }
  return {
    pwned: count > 0,
    count,
    prefix,
  };
}

// Secondary free breach intelligence provider: XposedOrNot.
export async function checkXposedOrNot(email, { fetchImpl = fetch, timeoutMs = 12_000 } = {}) {
  const cleanEmail = normalizeEmail(email);
  const url = `https://api.xposedornot.com/v1/check-email/${encodeURIComponent(cleanEmail)}`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      'user-agent': USER_AGENT,
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) {
    return { provider: 'xposedornot', skipped: false, email: cleanEmail, findings: [] };
  }
  if (res.status === 429) {
    return { provider: 'xposedornot', skipped: true, rateLimited: true, email: cleanEmail, findings: [] };
  }
  if (!res.ok) {
    throw new Error(`XposedOrNot svarede med HTTP ${res.status}.`);
  }
  const data = await res.json();
  if (data?.Error === 'Not found' || !data?.breaches) {
    return { provider: 'xposedornot', skipped: false, email: cleanEmail, findings: [] };
  }
  const flat = Array.isArray(data.breaches)
    ? data.breaches.flat(2).filter(item => typeof item === 'string' && item.trim())
    : [];
  const findings = [...new Set(flat)].map(name => {
    const cleanName = cleanStr(name, 100);
    const domain = normalizeDomain(cleanName.includes('.') ? cleanName : '');
    return {
      source: 'xposedornot',
      kind: 'email_breach',
      dedupKey: `xposedornot:${cleanEmail}:${cleanName.toLowerCase()}`,
      email: cleanEmail,
      domain,
      siteName: cleanName,
      breachName: cleanName,
      breachDate: '',
      dataClasses: ['Account breach (XposedOrNot)'],
      passwordExposed: true,
      severity: 'high',
      summary: `XposedOrNot rapporterer læk hos ${cleanName} for ${cleanEmail}.`,
    };
  });
  return { provider: 'xposedornot', skipped: false, email: cleanEmail, findings };
}

// --- 100% Local IMAP Security Email Classifier & Shadow Account Discovery ---
const BREACH_EMAIL_RE = /\b(?:data\s+breach|security\s+incident|unauthorized\s+access|compromised\s+account|databrud|datalæk|sikkerhedshændelse|uautoriseret\s+adgang|læk\s+af\s+oplysninger)\b/i;
const RESET_EMAIL_RE = /\b(?:reset\s+your\s+password|password\s+reset|change\s+your\s+password|nulstil\s+(?:din\s+)?adgangskode|gendan\s+(?:din\s+)?adgangskode|kodeordsnulstilling)\b/i;
const SUSPICIOUS_LOGIN_RE = /\b(?:unusual\s+sign-?in|new\s+device\s+sign-?in|new\s+login\s+from|suspicious\s+activity|someone\s+logged\s+in|ny\s+enhed\s+logget\s+ind|usædvanligt\s+login|ukendt\s+login|mistænkelig\s+aktivitet)\b/i;
const ACCOUNT_WELCOME_RE = /\b(?:welcome\s+to|confirm\s+your\s+email|verify\s+your\s+account|velkommen\s+til|bekræft\s+din\s+e-?mail|din\s+konto\s+er\s+oprettet|order\s+confirmation|ordrebekræftelse)\b/i;

function extractSenderDomain(fromHeader) {
  const match = String(fromHeader || '').match(/@([a-z0-9.-]+\.[a-z]{2,24})/i);
  if (!match) return '';
  const host = match[1].toLowerCase().replace(/^(?:mail|email|notify|notifications|noreply|no-reply|info|support|account|accounts|security|auth|news|newsletter|em|e)\./i, '');
  return normalizeDomain(host);
}

export function classifySecurityEmail(message = {}) {
  const subject = cleanStr(message.subject || '', 260);
  const snippet = cleanStr(message.snippet || message.text || '', 800);
  const from = cleanStr(message.from || '', 200);
  const to = cleanStr(message.to || '', 200);
  const combined = `${subject}\n${snippet}`;
  const domain = extractSenderDomain(from);
  const date = cleanStr(message.date || message.receivedAt || '', 64);
  const uid = cleanStr(String(message.uid || message.id || ''), 80);

  if (BREACH_EMAIL_RE.test(combined)) {
    return {
      source: 'imap-watch',
      kind: 'imap_breach_notice',
      dedupKey: `imap:breach:${domain || 'unknown'}:${uid || subject.toLowerCase().slice(0, 48)}`,
      domain,
      siteName: domain || from,
      email: to.toLowerCase(),
      severity: 'critical',
      passwordExposed: true,
      detectedAt: date,
      summary: `Sikkerheds-/databrudsmail fra ${domain || from}: "${subject}"`,
    };
  }
  if (SUSPICIOUS_LOGIN_RE.test(combined)) {
    return {
      source: 'imap-watch',
      kind: 'imap_suspicious_login',
      dedupKey: `imap:login:${domain || 'unknown'}:${uid || subject.toLowerCase().slice(0, 48)}`,
      domain,
      siteName: domain || from,
      email: to.toLowerCase(),
      severity: 'critical',
      passwordExposed: true,
      detectedAt: date,
      summary: `Advarsel om ukendt/ny login fra ${domain || from}: "${subject}"`,
    };
  }
  if (RESET_EMAIL_RE.test(combined)) {
    return {
      source: 'imap-watch',
      kind: 'imap_unrequested_reset',
      dedupKey: `imap:reset:${domain || 'unknown'}:${uid || subject.toLowerCase().slice(0, 48)}`,
      domain,
      siteName: domain || from,
      email: to.toLowerCase(),
      severity: 'high',
      passwordExposed: true,
      detectedAt: date,
      summary: `Kodeordsnulstilling registreret fra ${domain || from}: "${subject}"`,
    };
  }
  return null;
}

export function discoverAccountsFromEmails(messages = [], knownDomains = new Set()) {
  const discovered = new Map();
  for (const msg of Array.isArray(messages) ? messages : []) {
    const subject = cleanStr(msg?.subject || '', 240);
    const snippet = cleanStr(msg?.snippet || msg?.text || '', 400);
    if (!ACCOUNT_WELCOME_RE.test(`${subject}\n${snippet}`)) continue;
    const domain = extractSenderDomain(msg?.from || '');
    if (!domain || knownDomains.has(domain)) continue;
    if (!discovered.has(domain)) {
      discovered.set(domain, {
        domain,
        siteName: domain,
        from: cleanStr(msg?.from || '', 160),
        sampleSubject: subject,
        lastSeenAt: cleanStr(msg?.date || '', 64),
      });
    }
  }
  return [...discovered.values()];
}

// Extracts a short verification code from a recent email matching a specific domain during an active approved rotation.
export function extractVerificationCodeFromEmail(messages = [], targetDomain, { maxAgeMs = 180_000, now = new Date() } = {}) {
  const cleanTarget = normalizeDomain(targetDomain);
  if (!cleanTarget) return null;
  const nowMs = now.getTime();
  for (const msg of Array.isArray(messages) ? messages : []) {
    const domain = extractSenderDomain(msg?.from || '');
    if (!domain || (domain !== cleanTarget && !domain.endsWith(`.${cleanTarget}`) && !cleanTarget.endsWith(`.${domain}`))) {
      continue;
    }
    const msgTime = Date.parse(msg?.date || msg?.receivedAt || '');
    if (Number.isFinite(msgTime) && nowMs - msgTime > maxAgeMs) continue;
    const text = `${msg?.subject || ''}\n${msg?.snippet || ''}\n${msg?.text || ''}`;
    const labeled = text.match(/(?:code|kode|otp|verification|bekræftelse|pin)\s*(?:is|er|:|#)?\s*([0-9]{6,8})\b/i);
    if (labeled) return { code: labeled[1], from: cleanStr(msg?.from || '', 160), domain };
    const standalone = text.match(/\b([0-9]{6})\b/);
    if (standalone) return { code: standalone[1], from: cleanStr(msg?.from || '', 160), domain };
  }
  return null;
}

export class BreachMonitorService {
  constructor({
    getHibpApiKey = () => process.env.HIBP_API_KEY || '',
    isXposedOrNotEnabled = () => true,
    fetchImpl = fetch,
    customProviders = [],
  } = {}) {
    this.getHibpApiKey = getHibpApiKey;
    this.isXposedOrNotEnabled = isXposedOrNotEnabled;
    this.fetchImpl = fetchImpl;
    this.providers = new Map();

    this.registerProvider('hibp', async email => checkHibpBreaches(email, {
      apiKey: this.getHibpApiKey(),
      fetchImpl: this.fetchImpl,
    }));
    this.registerProvider('hibp-pastes', async email => checkHibpPastes(email, {
      apiKey: this.getHibpApiKey(),
      fetchImpl: this.fetchImpl,
    }));
    this.registerProvider('xposedornot', async email => {
      if (!this.isXposedOrNotEnabled()) {
        return { provider: 'xposedornot', skipped: true, reason: 'disabled', email, findings: [] };
      }
      return checkXposedOrNot(email, { fetchImpl: this.fetchImpl });
    });

    for (const custom of Array.isArray(customProviders) ? customProviders : []) {
      if (custom?.name && typeof custom?.checkEmail === 'function') {
        this.registerProvider(custom.name, custom.checkEmail);
      }
    }
  }

  registerProvider(name, checkEmailFn) {
    const cleanName = cleanStr(name, 48).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!cleanName || typeof checkEmailFn !== 'function') {
      throw new Error('Ugyldig breach-udbyder.');
    }
    this.providers.set(cleanName, checkEmailFn);
  }

  listProviders() {
    const hasHibpKey = Boolean(cleanStr(this.getHibpApiKey(), 200));
    return [...this.providers.keys()].map(name => ({
      name,
      configured: name.startsWith('hibp') ? hasHibpKey : (name === 'xposedornot' ? Boolean(this.isXposedOrNotEnabled()) : true),
      requiresApiKey: name.startsWith('hibp'),
    }));
  }

  async checkEmail(email) {
    const cleanEmail = normalizeEmail(email);
    const allFindings = [];
    const providerReports = [];

    for (const [name, fn] of this.providers.entries()) {
      try {
        const result = await fn(cleanEmail);
        providerReports.push({
          provider: name,
          ok: true,
          skipped: Boolean(result?.skipped),
          rateLimited: Boolean(result?.rateLimited),
          reason: result?.reason || null,
          count: Array.isArray(result?.findings) ? result.findings.length : 0,
        });
        if (Array.isArray(result?.findings)) {
          allFindings.push(...result.findings);
        }
      } catch (error) {
        providerReports.push({
          provider: name,
          ok: false,
          skipped: false,
          error: cleanStr(error?.message || 'Ukendt fejl', 200),
          count: 0,
        });
      }
    }

    return {
      email: cleanEmail,
      findings: allFindings,
      providerReports,
    };
  }

  async checkPasswordKAnon(password) {
    return checkPasswordPwnedKAnon(password, { fetchImpl: this.fetchImpl });
  }
}
