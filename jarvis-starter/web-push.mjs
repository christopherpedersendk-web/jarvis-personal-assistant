// Zero-dependency Native Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256)
// Built strictly on Node 22 built-in node:crypto and global fetch.

import { setTimeout as delay } from 'node:timers/promises';
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  createSign,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';

const MAX_SUBSCRIPTIONS = 10;

function base64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(String(str || ''), 'base64url');
}

export function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  // Uncompressed P-256 point: 0x04 || x (32 bytes) || y (32 bytes) = 65 bytes
  const rawPublic = Buffer.concat([
    Buffer.from([0x04]),
    base64UrlDecode(pubJwk.x),
    base64UrlDecode(pubJwk.y),
  ]);
  return {
    publicKey: base64UrlEncode(rawPublic),
    privateKey: privJwk.d,
    privateJwk: privJwk,
  };
}

function privateKeyObjectFromVapid(vapid) {
  if (vapid.privateJwk) {
    return createPrivateKey({ key: vapid.privateJwk, format: 'jwk' });
  }
  const rawPub = base64UrlDecode(vapid.publicKey);
  if (rawPub.length !== 65 || rawPub[0] !== 0x04) {
    throw new Error('Ugyldig VAPID offentlig nøgle (forventer 65-byte P-256 punkt).');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: base64UrlEncode(rawPub.subarray(1, 33)),
    y: base64UrlEncode(rawPub.subarray(33, 65)),
    d: String(vapid.privateKey || ''),
  };
  return createPrivateKey({ key: jwk, format: 'jwk' });
}

export function signVapidJwt({ audience, subject = 'mailto:astinus@localhost', vapid, ttlSeconds = 12 * 3600, nowSec = Math.floor(Date.now() / 1000) }) {
  const header = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = base64UrlEncode(JSON.stringify({
    aud: audience,
    exp: nowSec + Math.max(60, Math.min(24 * 3600, Number(ttlSeconds) || 43200)),
    sub: subject,
  }));
  const unsigned = `${header}.${payload}`;
  const keyObj = privateKeyObjectFromVapid(vapid);
  const signer = createSign('SHA256');
  signer.update(unsigned);
  const sig = signer.sign({ key: keyObj, dsaEncoding: 'ieee-p1363' });
  return `${unsigned}.${base64UrlEncode(sig)}`;
}

/**
 * RFC 8291 (aes128gcm) payload encryption for Web Push.
 */
export function encryptWebPushPayload(plaintext, { p256dh, auth }) {
  const userPublic = base64UrlDecode(p256dh);
  const authSecret = base64UrlDecode(auth);
  if (userPublic.length !== 65 || userPublic[0] !== 0x04) {
    throw new Error('Ugyldig Web Push p256dh-nøgle.');
  }
  if (authSecret.length !== 16) {
    throw new Error('Ugyldig Web Push auth-hemmelighed.');
  }

  const serverEcdh = createECDH('prime256v1');
  serverEcdh.generateKeys();
  const serverPublic = serverEcdh.getPublicKey();
  const sharedSecret = serverEcdh.computeSecret(userPublic);
  const salt = randomBytes(16);

  // IKM = HKDF(salt=authSecret, ikm=sharedSecret, info="WebPush: info\0" || ua_public || as_public, L=32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\u0000', 'utf8'), userPublic, serverPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));

  // CEK = HKDF(salt, ikm, "Content-Encoding: aes128gcm\0", L=16)
  // NONCE = HKDF(salt, ikm, "Content-Encoding: nonce\0", L=12)
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\u0000', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\u0000', 'utf8'), 12));

  // Record plaintext with RFC 8188 final-record delimiter 0x02
  const plainBuf = Buffer.concat([Buffer.from(String(plaintext), 'utf8'), Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final(), cipher.getAuthTag()]);

  // RFC 8188 header: salt (16) || rs (4, uint32be=4096) || idlen (1=65) || keyid (65)
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([serverPublic.length]), serverPublic]);
  return Buffer.concat([header, ciphertext]);
}

export function validatePushEndpoint(endpoint) {
  let parsed;
  try { parsed = new URL(String(endpoint || '').trim()); }
  catch { throw new Error('Ugyldig Web Push endpoint-URL.'); }
  if (parsed.protocol !== 'https:') throw new Error('Web Push endpoint skal bruge HTTPS.');
  if (parsed.username || parsed.password) throw new Error('Web Push endpoint må ikke indeholde credentials.');
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (
    !host
    || (!host.includes('.') && !host.includes(':'))
    || host === 'localhost'
    || host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.ts.net')
    || host.endsWith('.lan')
    || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.|\[?::1?\]?$|\[?(?:0+:){1,7}0*\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe[89ab][0-9a-f]:|\[?::ffff:)/i.test(host)
  ) {
    throw new Error('Web Push endpoint må ikke pege på lokale eller private netværksadresser.');
  }
  return parsed.toString();
}

export class WebPushService {
  constructor({
    state,
    save = async () => {},
    transact = null,
    getVapidKeys = () => null,
    saveVapidKeys = async () => {},
    env = process.env,
    fetchImpl = globalThis.fetch,
    now = () => new Date(),
  } = {}) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.getVapidKeys = getVapidKeys;
    this.saveVapidKeys = saveVapidKeys;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.now = now;
  }

  #readSubs() {
    return Array.isArray(this.state.webPushSubscriptions) ? this.state.webPushSubscriptions.slice(0, MAX_SUBSCRIPTIONS) : [];
  }

  async #commitSubs(fn) {
    if (typeof this.transact === 'function') {
      return this.transact(['webPushSubscriptions'], async () => {
        const next = this.#readSubs();
        const result = fn(next);
        this.state.webPushSubscriptions = next;
        await this.save();
        return result;
      });
    }
    const next = this.#readSubs();
    const result = fn(next);
    this.state.webPushSubscriptions = next;
    await this.save();
    return result;
  }

  #resolvedVapid() {
    if (this.env.VAPID_PUBLIC_KEY && this.env.VAPID_PRIVATE_KEY) {
      return {
        publicKey: String(this.env.VAPID_PUBLIC_KEY).trim(),
        privateKey: String(this.env.VAPID_PRIVATE_KEY).trim(),
        subject: String(this.env.VAPID_SUBJECT || 'mailto:astinus@localhost').trim(),
      };
    }
    const stored = this.getVapidKeys?.();
    if (stored?.publicKey && (stored?.privateKey || stored?.privateJwk)) {
      return {
        ...stored,
        subject: String(this.env.VAPID_SUBJECT || stored.subject || 'mailto:astinus@localhost').trim(),
      };
    }
    return null;
  }

  async ensureVapidKeys() {
    const existing = this.#resolvedVapid();
    if (existing) return existing;
    const created = { ...generateVapidKeys(), subject: String(this.env.VAPID_SUBJECT || 'mailto:astinus@localhost').trim() };
    await this.saveVapidKeys(created);
    return created;
  }

  status() {
    const vapid = this.#resolvedVapid();
    const subs = this.#readSubs();
    return {
      configured: Boolean(vapid?.publicKey),
      publicKey: vapid?.publicKey || null,
      subscriptionCount: subs.length,
      subscriptions: subs.map(s => ({
        id: s.id,
        label: s.label || 'PWA-enhed',
        endpointOrigin: (() => { try { return new URL(s.endpoint).origin; } catch { return ''; } })(),
        createdAt: s.createdAt,
      })),
    };
  }

  async subscribe({ endpoint, keys, label = 'Mobil PWA' } = {}) {
    const cleanEndpoint = validatePushEndpoint(endpoint);
    const p256dh = String(keys?.p256dh || '').trim();
    const auth = String(keys?.auth || '').trim();
    if (base64UrlDecode(p256dh).length !== 65 || base64UrlDecode(auth).length !== 16) {
      throw new Error('Ugyldige Web Push krypteringsnøgler.');
    }
    await this.ensureVapidKeys();
    const ts = this.now().toISOString();
    return this.#commitSubs(subs => {
      const existing = subs.find(s => s.endpoint === cleanEndpoint);
      if (existing) {
        existing.keys = { p256dh, auth };
        existing.label = String(label || existing.label || 'PWA-enhed').slice(0, 80);
        existing.updatedAt = ts;
        return { id: existing.id, subscribed: true };
      }
      const record = {
        id: randomUUID(),
        endpoint: cleanEndpoint,
        keys: { p256dh, auth },
        label: String(label || 'PWA-enhed').slice(0, 80),
        createdAt: ts,
        updatedAt: ts,
      };
      subs.push(record);
      if (subs.length > MAX_SUBSCRIPTIONS) subs.splice(0, subs.length - MAX_SUBSCRIPTIONS);
      return { id: record.id, subscribed: true };
    });
  }

  async unsubscribe({ id = null, endpoint = null } = {}) {
    return this.#commitSubs(subs => {
      const idx = subs.findIndex(s => (id && s.id === id) || (endpoint && s.endpoint === endpoint));
      if (idx === -1) return { removed: false };
      subs.splice(idx, 1);
      return { removed: true };
    });
  }

  async sendBriefing(payload, { allowRetry = false, canSend, wait = delay } = {}) {
    // Capture only the current subscriptions in memory. Never replay a delivery on restart.
    const audience = () => JSON.stringify(this.#readSubs().map(s => [s.id, s.endpoint, s.keys]));
    const original = audience();
    const permitted = () => canSend() && original === audience();
    const first = await this.sendAll(payload, { permitted });
    if (!allowRetry || !first.retryAfterMs) return first;
    await wait(first.retryAfterMs);
    if (!permitted()) return { ...first, cancelled: true };
    return { ...await this.sendAll(payload, { permitted }), retried: true };
  }

  async sendAll({ title = 'ASTINUS', body = '', url = '/?view=home' } = {}, { permitted } = {}) {
    const vapid = this.#resolvedVapid();
    const subs = this.#readSubs();
    if (!vapid || !subs.length) return { sent: 0, failed: 0, pruned: 0 };

    const payloadJson = JSON.stringify({
      title: String(title || 'ASTINUS').slice(0, 120),
      body: String(body || '').slice(0, 500),
      url: typeof url === 'string' && url.startsWith('/') ? url : '/?view=home',
    });

    let sent = 0;
    let failed = 0;
    const expiredIds = new Map();
    let limited = 0;
    const retryDelays = [];
    let uncertain = false;
    let cancelled = false;

    for (const sub of subs) {
      if (permitted && !permitted()) {
        cancelled = true;
        failed = subs.length - sent;
        break;
      }
      try {
        const endpointUrl = new URL(sub.endpoint);
        const jwt = signVapidJwt({ audience: endpointUrl.origin, subject: vapid.subject, vapid });
        const encrypted = encryptWebPushPayload(payloadJson, sub.keys);
        const res = await this.fetchImpl(sub.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: '3600',
          },
          body: encrypted,
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        if (permitted && res.status === 429) {
          limited++;
          const seconds = res.headers?.get?.('retry-after');
          if (/^[0-5]$/.test(seconds)) retryDelays.push(Math.max(1, Number(seconds)) * 1000);
        }
        if (res.status === 404 || res.status === 410) {
          expiredIds.set(sub.id, JSON.stringify([sub.endpoint, sub.keys]));
          failed += 1;
        } else if (res.ok || res.status === 201 || res.status === 202) {
          sent += 1;
        } else {
          if (res.status >= 500 || res.status === 408) uncertain = true;
          failed += 1;
        }
        if (typeof res.body?.cancel === 'function') void Promise.resolve(res.body.cancel()).catch(() => {});
      } catch {
        uncertain = true;
        failed += 1;
      }
    }

    if (expiredIds.size) {
      await this.#commitSubs(list => {
        for (let i = list.length - 1; i >= 0; i--) {
          const current = list[i];
          if (expiredIds.get(current.id) === JSON.stringify([current.endpoint, current.keys])) list.splice(i, 1);
          else expiredIds.delete(current.id);
        }
      });
    }
    const result = { sent, failed, pruned: expiredIds.size };
    if (!permitted) return result;
    return {
      ...result, uncertain, cancelled, limited: limited === subs.length,
      retryAfterMs: retryDelays.length === subs.length && !sent && !uncertain && !cancelled
        ? Math.max(...retryDelays) : null,
    };
  }
}

export { createPublicKey };
