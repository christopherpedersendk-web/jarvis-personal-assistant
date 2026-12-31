// Modular HTTP Security & Session Manager for ASTINUS (v8.0.0).
// Centralizes HttpOnly; SameSite=Strict sessions, SHA-256 constant-time master auth,
// X-Forwarded-For anti-spoofing, CSRF Origin verification, rate limiting, and isolation headers.

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const SESSION_COOKIE_NAME = 'jarvis_session';
const DEFAULT_TTL_DAYS = Math.max(1, Math.min(90, Math.round(Number(process.env.JARVIS_SESSION_TTL_DAYS) || 30)));
export const SESSION_TTL_MS = DEFAULT_TTL_DAYS * 24 * 60 * 60_000;

function hashSessionId(sid) {
  return createHash('sha256').update(String(sid || ''), 'utf8').digest('hex');
}

export function createHttpSecurity({
  tokenDigest,
  redactSecrets,
  knownSecrets,
  sessionsFile = null,
  sessionTtlMs = SESSION_TTL_MS,
  trustProxy = () => process.env.JARVIS_TRUST_PROXY === 'yes',
}) {
  const browserSessions = new Map();
  const rateLimitBuckets = new Map();

  function loadPersistedSessions() {
    if (!sessionsFile) return;
    try {
      const raw = JSON.parse(readFileSync(sessionsFile, 'utf8'));
      const now = Date.now();
      for (const [sidHash, session] of Object.entries(raw?.sessions || {})) {
        if (/^[a-f0-9]{64}$/.test(sidHash) && session && typeof session === 'object' && Number(session.expiresAt) > now) {
          browserSessions.set(sidHash, {
            sessionEpoch: String(session.sessionEpoch || randomUUID()),
            idHint: String(session.idHint || `${sidHash.slice(0, 6)}…${sidHash.slice(-4)}`),
            createdAt: session.createdAt || null,
            lastSeenAt: Number(session.lastSeenAt) || now,
            expiresAt: Number(session.expiresAt),
            ip: String(session.ip || 'local').slice(0, 80),
            ua: String(session.ua || '').slice(0, 80),
          });
        }
      }
    } catch {
      // No persisted sessions yet or unreadable file
    }
  }

  function persistSessions() {
    if (!sessionsFile) return;
    try {
      const now = Date.now();
      const out = {};
      for (const [sidHash, session] of browserSessions) {
        if (session.expiresAt > now) out[sidHash] = session;
      }
      mkdirSync(dirname(sessionsFile), { recursive: true });
      const tmp = `${sessionsFile}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmp, `${JSON.stringify({ version: 1, sessions: out }, null, 2)}\n`, { mode: 0o600 });
      try { chmodSync(tmp, 0o600); } catch { /* ignore */ }
      renameSync(tmp, sessionsFile);
    } catch {
      // Never crash auth flow if disk write fails
    }
  }

  loadPersistedSessions();

  function readCookie(req, name) {
    const prefix = `${name}=`;
    const pair = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(prefix));
    return pair ? pair.slice(prefix.length) : '';
  }

  function activeBrowserSession(req) {
    const sid = readCookie(req, SESSION_COOKIE_NAME);
    if (!sid) return null;
    const sidHash = hashSessionId(sid);
    const session = browserSessions.get(sidHash);
    if (!session || session.expiresAt <= Date.now()) {
      if (browserSessions.delete(sidHash)) persistSessions();
      return null;
    }
    session.lastSeenAt = Date.now();
    return { sid, ...session };
  }

  function createBrowserSession({ ip = 'local', ua = '' } = {}) {
    const sid = randomUUID() + randomUUID().replaceAll('-', '');
    const sidHash = hashSessionId(sid);
    const sessionEpoch = randomUUID();
    if (browserSessions.size > 64) {
      const now = Date.now();
      for (const [key, value] of browserSessions) if (value.expiresAt <= now) browserSessions.delete(key);
      if (browserSessions.size > 64) browserSessions.clear();
    }
    const nowMs = Date.now();
    browserSessions.set(sidHash, {
      sessionEpoch,
      idHint: `${sid.slice(0, 6)}…${sid.slice(-4)}`,
      createdAt: new Date(nowMs).toISOString(),
      lastSeenAt: nowMs,
      expiresAt: nowMs + sessionTtlMs,
      ip,
      ua: String(ua || '').slice(0, 80),
    });
    persistSessions();
    return { sid, sessionEpoch, activeCount: browserSessions.size };
  }

  function deleteBrowserSession(req) {
    const sid = readCookie(req, SESSION_COOKIE_NAME);
    if (sid && browserSessions.delete(hashSessionId(sid))) {
      persistSessions();
    }
  }

  function listActiveSessions() {
    const now = Date.now();
    const out = [];
    for (const [sidHash, session] of browserSessions) {
      if (session.expiresAt <= now) {
        browserSessions.delete(sidHash);
        continue;
      }
      out.push({
        idHint: session.idHint || `${sidHash.slice(0, 6)}…${sidHash.slice(-4)}`,
        createdAt: session.createdAt || null,
        lastSeenAt: session.lastSeenAt ? new Date(session.lastSeenAt).toISOString() : null,
        expiresAt: new Date(session.expiresAt).toISOString(),
        ip: session.ip || 'local',
        ua: session.ua || '',
      });
    }
    return out;
  }

  function isSessionEpochActive(epoch) {
    return typeof epoch === 'string' && [...browserSessions.values()].some(s => s.sessionEpoch === epoch && s.expiresAt > Date.now());
  }

  function revokeAllSessions() {
    const count = browserSessions.size;
    browserSessions.clear();
    persistSessions();
    return count;
  }

  function isLoopbackPeer(req) {
    const addr = String(req.socket?.remoteAddress || '');
    return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  }

  function isSecureRequest(req) {
    if (req.socket?.encrypted) return true;
    if (trustProxy() || isLoopbackPeer(req)) {
      return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
    }
    return false;
  }

  function sessionCookieHeader(req, sid, maxAgeSeconds = Math.floor(sessionTtlMs / 1000)) {
    const secure = isSecureRequest(req) ? '; Secure' : '';
    return `${SESSION_COOKIE_NAME}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
  }

  function validMasterToken(presented) {
    if (typeof presented !== 'string' || !presented) return false;
    const digest = createHash('sha256').update(presented).digest();
    return timingSafeEqual(tokenDigest, digest);
  }

  function authenticated(req) {
    if (activeBrowserSession(req)) return true;
    const presented = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    return validMasterToken(presented);
  }

  // Defense-in-depth CSRF Origin verification on cookie-authenticated mutations.
  function sameOriginMutationAllowed(req) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || '')) return true;
    const origin = String(req.headers.origin || '').trim();
    if (!origin) return true;
    if (req.headers.authorization?.startsWith('Bearer ')) return true;
    if (!activeBrowserSession(req)) return true;
    const reqHost = String(req.headers['x-forwarded-host'] && trustProxy()
      ? req.headers['x-forwarded-host']
      : req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (!reqHost) return false;
    try {
      const parsedOrigin = new URL(origin);
      return parsedOrigin.host.toLowerCase() === reqHost;
    } catch {
      return false;
    }
  }

  function clientIpKey(req) {
    // Never trust spoofable X-Forwarded-For unless explicitly opted in behind a trusted reverse proxy.
    if (trustProxy()) {
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (fwd) return fwd;
    }
    return req.socket?.remoteAddress || 'local';
  }

  function checkRateLimit(bucketName, key, limit, windowMs) {
    const now = Date.now();
    const composite = `${bucketName}:${key}`;
    if (rateLimitBuckets.size > 512) {
      for (const [k, entries] of rateLimitBuckets) {
        const fresh = entries.filter(ts => now - ts < windowMs);
        if (fresh.length) rateLimitBuckets.set(k, fresh);
        else rateLimitBuckets.delete(k);
      }
    }
    const entries = (rateLimitBuckets.get(composite) || []).filter(ts => now - ts < windowMs);
    if (entries.length >= limit) {
      rateLimitBuckets.set(composite, entries);
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - entries[0])) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return {
      allowed: true,
      record: () => { entries.push(now); rateLimitBuckets.set(composite, entries); },
      clear: () => rateLimitBuckets.delete(composite),
    };
  }

  function headers(extra = {}, req = null) {
    const hsts = req && isSecureRequest(req) ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {};
    return {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Permitted-Cross-Domain-Policies': 'none',
      'Permissions-Policy': 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self' https://api.openai.com; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      ...hsts,
      ...extra,
    };
  }

  function json(res, status, payload, extraHeaders = {}) {
    res.writeHead(status, headers({ 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders }));
    res.end(JSON.stringify(redactSecrets(payload, knownSecrets())));
  }

  return {
    readCookie,
    activeBrowserSession,
    createBrowserSession,
    deleteBrowserSession,
    listActiveSessions,
    isSessionEpochActive,
    revokeAllSessions,
    isLoopbackPeer,
    isSecureRequest,
    sessionCookieHeader,
    validMasterToken,
    authenticated,
    sameOriginMutationAllowed,
    clientIpKey,
    checkRateLimit,
    headers,
    json,
  };
}
