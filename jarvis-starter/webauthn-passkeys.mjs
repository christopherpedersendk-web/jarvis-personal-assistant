// Zero-dependency WebAuthn / FIDO2 Passkey Engine (Face ID / Touch ID / Security Keys) for ASTINUS (v8.1.0).
// Pure Node 22 node:crypto verification supporting ES256 (P-256) and RS256, minimal bounded CBOR decoder,
// single-use challenges with 5-minute TTL, strict origin/rpIdHash/UP checks, and signCount anti-clone protection.

import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';

const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_CHALLENGES = 32;
const MAX_CBOR_DEPTH = 8;

function b64uToBuf(str) {
  const clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
  return Buffer.from(clean + pad, 'base64');
}

function bufToB64u(buf) {
  return Buffer.from(buf).toString('base64url');
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest();
}

function cleanStr(value, max = 64) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

/**
 * Bounded minimal CBOR decoder (RFC 8949) for WebAuthn attestationObject & COSE public keys.
 */
export function decodeCbor(buffer, startOffset = 0) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  let pos = startOffset;

  function readUint(addl) {
    if (addl < 24) return addl;
    if (addl === 24) {
      if (pos + 1 > buf.length) throw new Error('CBOR u8 truncated');
      return buf[pos++];
    }
    if (addl === 25) {
      if (pos + 2 > buf.length) throw new Error('CBOR u16 truncated');
      const v = buf.readUInt16BE(pos);
      pos += 2;
      return v;
    }
    if (addl === 26) {
      if (pos + 4 > buf.length) throw new Error('CBOR u32 truncated');
      const v = buf.readUInt32BE(pos);
      pos += 4;
      return v;
    }
    throw new Error(`Unsupported CBOR length encoding: ${addl}`);
  }

  function decodeItem(depth) {
    if (depth > MAX_CBOR_DEPTH) throw new Error('CBOR nesting limit exceeded');
    if (pos >= buf.length) throw new Error('CBOR unexpected EOF');
    const initial = buf[pos++];
    const major = initial >> 5;
    const addl = initial & 0x1f;

    switch (major) {
      case 0: // unsigned int
        return readUint(addl);
      case 1: // negative int
        return -1 - readUint(addl);
      case 2: { // byte string
        const len = readUint(addl);
        if (pos + len > buf.length) throw new Error('CBOR bstr truncated');
        const out = buf.subarray(pos, pos + len);
        pos += len;
        return Buffer.from(out);
      }
      case 3: { // text string
        const len = readUint(addl);
        if (pos + len > buf.length) throw new Error('CBOR tstr truncated');
        const out = buf.subarray(pos, pos + len).toString('utf8');
        pos += len;
        return out;
      }
      case 4: { // array
        const len = readUint(addl);
        if (len > 128) throw new Error('CBOR array too large');
        const arr = [];
        for (let i = 0; i < len; i++) arr.push(decodeItem(depth + 1));
        return arr;
      }
      case 5: { // map (Map preserves integer COSE keys cleanly)
        const len = readUint(addl);
        if (len > 64) throw new Error('CBOR map too large');
        const map = new Map();
        for (let i = 0; i < len; i++) {
          const k = decodeItem(depth + 1);
          const v = decodeItem(depth + 1);
          map.set(k, v);
        }
        return map;
      }
      case 7: { // simple / boolean / null
        if (addl === 20) return false;
        if (addl === 21) return true;
        if (addl === 22 || addl === 23) return null;
        throw new Error(`Unsupported CBOR simple value: ${addl}`);
      }
      default:
        throw new Error(`Unsupported CBOR major type: ${major}`);
    }
  }

  const value = decodeItem(0);
  return { value, bytesRead: pos - startOffset };
}

export function coseKeyToPublicKey(coseMap) {
  if (!(coseMap instanceof Map)) throw new Error('Ugyldig COSE offentlig nøgle.');
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);

  // EC2 (P-256 / ES256: kty=2, alg=-7, crv=1)
  if (kty === 2 && alg === -7) {
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) {
      throw new Error('Kun P-256 (ES256) EC-nøgler understøttes.');
    }
    const pubKey = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: bufToB64u(x), y: bufToB64u(y) },
      format: 'jwk',
    });
    return { alg: -7, publicKeyPem: pubKey.export({ type: 'spki', format: 'pem' }).toString() };
  }

  // RSA (RS256: kty=3, alg=-257)
  if (kty === 3 && alg === -257) {
    const n = coseMap.get(-1);
    const e = coseMap.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 128) {
      throw new Error('Ugyldig RS256 offentlig nøgle.');
    }
    const pubKey = createPublicKey({
      key: { kty: 'RSA', n: bufToB64u(n), e: bufToB64u(e) },
      format: 'jwk',
    });
    return { alg: -257, publicKeyPem: pubKey.export({ type: 'spki', format: 'pem' }).toString() };
  }

  throw new Error(`Ikke-understøttet Passkey-algoritme (kty=${kty}, alg=${alg}). Brug ES256 eller RS256.`);
}

export function parseAuthenticatorData(authDataBuf) {
  const buf = Buffer.isBuffer(authDataBuf) ? authDataBuf : Buffer.from(authDataBuf);
  if (buf.length < 37) throw new Error('WebAuthn authenticatorData er for kort.');
  const rpIdHash = buf.subarray(0, 32);
  const flags = buf[32];
  const signCount = buf.readUInt32BE(33);
  const userPresent = Boolean(flags & 0x01);
  const userVerified = Boolean(flags & 0x04);
  const attestedCredentialData = Boolean(flags & 0x40);

  const result = { rpIdHash, flags, signCount, userPresent, userVerified, attestedCredentialData, credentialId: null, cosePublicKey: null };
  if (attestedCredentialData) {
    if (buf.length < 55) throw new Error('Attested credential data er ufuldstændig.');
    const credIdLen = buf.readUInt16BE(53);
    const credEnd = 55 + credIdLen;
    if (credEnd > buf.length) throw new Error('Credential ID overskrider authData længde.');
    result.credentialId = buf.subarray(55, credEnd);
    if (credEnd < buf.length) {
      const { value } = decodeCbor(buf, credEnd);
      result.cosePublicKey = value;
    }
  }
  return result;
}

export function resolveWebAuthnRp(req, trustProxy = false) {
  const rawHost = String((trustProxy ? req.headers['x-forwarded-host'] : '') || req.headers.host || 'localhost').split(',')[0].trim();
  const hostNoPort = rawHost.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase() || 'localhost';
  const originHeader = String(req.headers.origin || '').trim();
  let expectedOrigin = '';
  if (originHeader) {
    try {
      const parsed = new URL(originHeader);
      if (parsed.hostname.toLowerCase() === hostNoPort) expectedOrigin = parsed.origin;
    } catch { /* ignore invalid origin */ }
  }
  if (!expectedOrigin) {
    const proto = String((trustProxy ? req.headers['x-forwarded-proto'] : '') || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
    expectedOrigin = `${proto}://${rawHost}`;
  }
  return { rpId: hostNoPort, origin: expectedOrigin };
}

export class WebAuthnPasskeyService {
  #registerChallenges = new Map();
  #loginChallenges = new Map();

  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
  }

  #prune(store) {
    const t = this.now();
    for (const [k, v] of store) {
      if (v.expiresAt <= t) store.delete(k);
    }
    if (store.size > MAX_CHALLENGES) store.clear();
  }

  #consume(store, challenge) {
    this.#prune(store);
    const entry = store.get(challenge);
    if (!entry) return null;
    store.delete(challenge); // strictly single-use
    return entry;
  }

  beginRegistration({ rpId, origin, rpName = 'ASTINUS', existingPasskeys = [] } = {}) {
    this.#prune(this.#registerChallenges);
    const challenge = bufToB64u(randomBytes(32));
    this.#registerChallenges.set(challenge, {
      rpId,
      origin,
      expiresAt: this.now() + CHALLENGE_TTL_MS,
    });
    return {
      challenge,
      rp: { name: rpName, id: rpId },
      user: {
        id: bufToB64u(Buffer.from('astinus-owner-v1', 'utf8')),
        name: 'owner@astinus.local',
        displayName: 'ASTINUS Ejer',
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },   // ES256 (Face ID, Touch ID, Windows Hello, YubiKey)
        { type: 'public-key', alg: -257 }, // RS256 fallback
      ],
      timeout: 120_000,
      attestation: 'none',
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
      excludeCredentials: (existingPasskeys || []).map(p => ({
        type: 'public-key',
        id: p.credentialId,
      })),
    };
  }

  verifyRegistration({ challenge, response, label = 'Min enhed' } = {}) {
    const pending = this.#consume(this.#registerChallenges, String(challenge || ''));
    if (!pending) {
      throw Object.assign(new Error('Passkey-udfordring er udløbet eller ugyldig. Prøv igen.'), { status: 400 });
    }

    const clientDataBuf = b64uToBuf(response?.clientDataJSON);
    let clientData;
    try { clientData = JSON.parse(clientDataBuf.toString('utf8')); } catch {
      throw Object.assign(new Error('Ugyldig clientDataJSON.'), { status: 400 });
    }
    if (clientData.type !== 'webauthn.create') {
      throw Object.assign(new Error('Forkert WebAuthn type (forventede webauthn.create).'), { status: 400 });
    }
    const expectedChal = Buffer.from(String(challenge), 'utf8');
    const actualChal = Buffer.from(String(clientData.challenge || ''), 'utf8');
    if (expectedChal.length !== actualChal.length || !timingSafeEqual(expectedChal, actualChal)) {
      throw Object.assign(new Error('Passkey challenge matcher ikke.'), { status: 400 });
    }
    if (String(clientData.origin || '') !== pending.origin) {
      throw Object.assign(new Error(`Passkey origin matcher ikke (${clientData.origin}).`), { status: 400 });
    }

    let authDataBuf = null;
    if (response?.attestationObject) {
      const { value: attObj } = decodeCbor(b64uToBuf(response.attestationObject));
      if (!(attObj instanceof Map) || !Buffer.isBuffer(attObj.get('authData'))) {
        throw Object.assign(new Error('Ugyldigt attestationObject.'), { status: 400 });
      }
      authDataBuf = attObj.get('authData');
    } else if (response?.authenticatorData) {
      authDataBuf = b64uToBuf(response.authenticatorData);
    } else {
      throw Object.assign(new Error('Mangler attestationObject eller authenticatorData.'), { status: 400 });
    }

    const parsed = parseAuthenticatorData(authDataBuf);
    const expectedRpHash = sha256(Buffer.from(pending.rpId, 'utf8'));
    if (!timingSafeEqual(parsed.rpIdHash, expectedRpHash)) {
      throw Object.assign(new Error('Passkey rpIdHash matcher ikke domænet.'), { status: 400 });
    }
    if (!parsed.userPresent) {
      throw Object.assign(new Error('Brugerbekræftelse (UP) manglede i Passkey-svar.'), { status: 400 });
    }

    let credentialId = parsed.credentialId ? bufToB64u(parsed.credentialId) : cleanStr(response?.id || response?.rawId, 256);
    if (!credentialId) throw Object.assign(new Error('Mangler Passkey credentialId.'), { status: 400 });

    let keyInfo = null;
    if (parsed.cosePublicKey instanceof Map) {
      keyInfo = coseKeyToPublicKey(parsed.cosePublicKey);
    } else if (response?.publicKey) {
      const der = b64uToBuf(response.publicKey);
      const pubKey = createPublicKey({ key: der, format: 'der', type: 'spki' });
      const alg = Number(response?.publicKeyAlgorithm) === -257 ? -257 : -7;
      keyInfo = { alg, publicKeyPem: pubKey.export({ type: 'spki', format: 'pem' }).toString() };
    } else {
      throw Object.assign(new Error('Kunne ikke udtrække offentlig nøgle fra Passkey.'), { status: 400 });
    }

    const transports = Array.isArray(response?.transports)
      ? response.transports.map(t => cleanStr(t, 24)).filter(Boolean).slice(0, 6)
      : [];
    const nowIso = new Date(this.now()).toISOString();
    return {
      id: randomUUID(),
      credentialId,
      label: cleanStr(label, 48) || 'Min enhed',
      publicKeyPem: keyInfo.publicKeyPem,
      alg: keyInfo.alg,
      signCount: parsed.signCount,
      transports,
      createdAt: nowIso,
      lastUsedAt: null,
    };
  }

  beginAuthentication({ rpId, origin, storedPasskeys = [] } = {}) {
    if (!Array.isArray(storedPasskeys) || storedPasskeys.length === 0) {
      return { available: false };
    }
    this.#prune(this.#loginChallenges);
    const challenge = bufToB64u(randomBytes(32));
    this.#loginChallenges.set(challenge, {
      rpId,
      origin,
      expiresAt: this.now() + CHALLENGE_TTL_MS,
    });
    return {
      available: true,
      challenge,
      rpId,
      timeout: 120_000,
      userVerification: 'preferred',
      allowCredentials: storedPasskeys.map(p => ({
        type: 'public-key',
        id: p.credentialId,
        ...(Array.isArray(p.transports) && p.transports.length ? { transports: p.transports } : {}),
      })),
    };
  }

  verifyAuthentication({ challenge, credentialId, response, storedPasskeys = [] } = {}) {
    const pending = this.#consume(this.#loginChallenges, String(challenge || ''));
    if (!pending) {
      throw Object.assign(new Error('Login-udfordring er udløbet eller ugyldig. Prøv igen.'), { status: 401 });
    }

    const credId = String(credentialId || '').trim();
    const matched = (storedPasskeys || []).find(p => p.credentialId === credId);
    if (!matched) {
      throw Object.assign(new Error('Ukendt Passkey.'), { status: 401 });
    }

    const clientDataBuf = b64uToBuf(response?.clientDataJSON);
    let clientData;
    try { clientData = JSON.parse(clientDataBuf.toString('utf8')); } catch {
      throw Object.assign(new Error('Ugyldig clientDataJSON.'), { status: 401 });
    }
    if (clientData.type !== 'webauthn.get') {
      throw Object.assign(new Error('Forkert WebAuthn type (forventede webauthn.get).'), { status: 401 });
    }
    const expectedChal = Buffer.from(String(challenge), 'utf8');
    const actualChal = Buffer.from(String(clientData.challenge || ''), 'utf8');
    if (expectedChal.length !== actualChal.length || !timingSafeEqual(expectedChal, actualChal)) {
      throw Object.assign(new Error('Passkey challenge matcher ikke.'), { status: 401 });
    }
    if (String(clientData.origin || '') !== pending.origin) {
      throw Object.assign(new Error('Passkey origin matcher ikke.'), { status: 401 });
    }

    const authDataBuf = b64uToBuf(response?.authenticatorData);
    const parsed = parseAuthenticatorData(authDataBuf);
    const expectedRpHash = sha256(Buffer.from(pending.rpId, 'utf8'));
    if (!timingSafeEqual(parsed.rpIdHash, expectedRpHash)) {
      throw Object.assign(new Error('Passkey rpIdHash matcher ikke.'), { status: 401 });
    }
    if (!parsed.userPresent) {
      throw Object.assign(new Error('Brugerbekræftelse (UP) manglede.'), { status: 401 });
    }

    const signatureBuf = b64uToBuf(response?.signature);
    const signedData = Buffer.concat([authDataBuf, sha256(clientDataBuf)]);
    const publicKeyObj = createPublicKey(matched.publicKeyPem);
    const sigOk = cryptoVerify('sha256', signedData, publicKeyObj, signatureBuf);
    if (!sigOk) {
      throw Object.assign(new Error('Passkey-signatur kunne ikke verificeres.'), { status: 401 });
    }

    // Anti-clone monotonicity check when authenticator maintains a non-zero counter.
    if ((parsed.signCount > 0 || matched.signCount > 0) && parsed.signCount <= matched.signCount) {
      throw Object.assign(new Error('Passkey signCount-fejl (mulig klonet nøgle blokeret).'), {
        status: 403,
        code: 'PASSKEY_CLONE_SUSPECTED',
      });
    }

    return {
      ok: true,
      passkeyId: matched.id,
      label: matched.label,
      newSignCount: parsed.signCount,
      usedAt: new Date(this.now()).toISOString(),
    };
  }
}
