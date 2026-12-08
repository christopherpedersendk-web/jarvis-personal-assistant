import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WebAuthnPasskeyService,
  decodeCbor,
  resolveWebAuthnRp,
} from '../webauthn-passkeys.mjs';
import {
  OffsiteBackupSyncService,
  validateOffsiteBaseUrl,
} from '../offsite-backup.mjs';
import { EncryptedConfigVault } from '../secret-vault.mjs';

function cborHeader(major, value) {
  const m = major << 5;
  if (value < 24) return Buffer.from([m | value]);
  if (value < 256) return Buffer.from([m | 24, value]);
  if (value < 65536) {
    const b = Buffer.alloc(3);
    b[0] = m | 25;
    b.writeUInt16BE(value, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = m | 26;
  b.writeUInt32BE(value, 1);
  return b;
}

function encodeCbor(val) {
  if (typeof val === 'number') {
    if (val >= 0) return cborHeader(0, val);
    return cborHeader(1, -1 - val);
  }
  if (Buffer.isBuffer(val)) return Buffer.concat([cborHeader(2, val.length), val]);
  if (typeof val === 'string') {
    const buf = Buffer.from(val, 'utf8');
    return Buffer.concat([cborHeader(3, buf.length), buf]);
  }
  if (val instanceof Map) {
    const parts = [cborHeader(5, val.size)];
    for (const [k, v] of val.entries()) {
      parts.push(encodeCbor(k), encodeCbor(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`Unsupported CBOR test type: ${typeof val}`);
}

function buildEcAttestation({ rpId, origin, challenge, signCount = 1 }) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const coseKey = new Map([
    [1, 2], // kty: EC2
    [3, -7], // alg: ES256
    [-1, 1], // crv: P-256
    [-2, Buffer.from(jwk.x, 'base64url')],
    [-3, Buffer.from(jwk.y, 'base64url')],
  ]);
  const credId = randomBytes(24);
  const rpIdHash = createHash('sha256').update(rpId).digest();
  const flags = Buffer.from([0x45]); // UP (0x01) + UV (0x04) + AT (0x40)
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  const aaguid = Buffer.alloc(16);
  const credLen = Buffer.alloc(2);
  credLen.writeUInt16BE(credId.length, 0);
  const authData = Buffer.concat([rpIdHash, flags, counter, aaguid, credLen, credId, encodeCbor(coseKey)]);
  const attObj = encodeCbor(new Map([
    ['fmt', 'none'],
    ['attStmt', new Map()],
    ['authData', authData],
  ]));
  const clientDataJSON = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge,
    origin,
    crossOrigin: false,
  }));
  return {
    privateKey,
    credentialId: credId.toString('base64url'),
    response: {
      id: credId.toString('base64url'),
      clientDataJSON: clientDataJSON.toString('base64url'),
      attestationObject: attObj.toString('base64url'),
      transports: ['internal'],
    },
  };
}

function buildRsaAttestation({ rpId, origin, challenge, signCount = 0 }) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const coseKey = new Map([
    [1, 3], // kty: RSA
    [3, -257], // alg: RS256
    [-1, Buffer.from(jwk.n, 'base64url')],
    [-2, Buffer.from(jwk.e, 'base64url')],
  ]);
  const credId = randomBytes(20);
  const rpIdHash = createHash('sha256').update(rpId).digest();
  const flags = Buffer.from([0x41]); // UP + AT
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  const aaguid = Buffer.alloc(16);
  const credLen = Buffer.alloc(2);
  credLen.writeUInt16BE(credId.length, 0);
  const authData = Buffer.concat([rpIdHash, flags, counter, aaguid, credLen, credId, encodeCbor(coseKey)]);
  const attObj = encodeCbor(new Map([
    ['fmt', 'none'],
    ['attStmt', new Map()],
    ['authData', authData],
  ]));
  const clientDataJSON = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge,
    origin,
  }));
  return {
    privateKey,
    credentialId: credId.toString('base64url'),
    response: {
      id: credId.toString('base64url'),
      clientDataJSON: clientDataJSON.toString('base64url'),
      attestationObject: attObj.toString('base64url'),
      transports: ['usb'],
    },
  };
}

function buildAssertion({ rpId, origin, challenge, privateKey, signCount = 2 }) {
  const rpIdHash = createHash('sha256').update(rpId).digest();
  const flags = Buffer.from([0x05]); // UP + UV
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(signCount, 0);
  const authData = Buffer.concat([rpIdHash, flags, counter]);
  const clientDataJSON = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge,
    origin,
    crossOrigin: false,
  }));
  const clientDataHash = createHash('sha256').update(clientDataJSON).digest();
  const signature = cryptoSign('sha256', Buffer.concat([authData, clientDataHash]), privateKey);
  return {
    clientDataJSON: clientDataJSON.toString('base64url'),
    authenticatorData: authData.toString('base64url'),
    signature: signature.toString('base64url'),
  };
}

test('v8.1.0 WebAuthnPasskeyService: ES256 & RS256 registration, verification, replay protection, origin checks, and signCount anti-clone detection', () => {
  let nowMs = Date.parse('2026-12-08T10:00:00Z');
  const svc = new WebAuthnPasskeyService({ now: () => nowMs });
  const rpId = 'astinus.tailnet.ts.net';
  const origin = 'https://astinus.tailnet.ts.net';

  // CBOR sanity check
  const decoded = decodeCbor(encodeCbor(new Map([[1, 2], [-7, 'ok']])));
  assert.equal(decoded.value.get(1), 2);
  assert.equal(decoded.value.get(-7), 'ok');

  // 1. Register real P-256 ES256 passkey
  const regOpts = svc.beginRegistration({ rpId, origin });
  assert.equal(regOpts.rp.id, rpId);
  const ecAtt = buildEcAttestation({ rpId, origin, challenge: regOpts.challenge, signCount: 1 });
  const storedEc = svc.verifyRegistration({
    challenge: regOpts.challenge,
    response: ecAtt.response,
    label: 'iPhone Face ID',
  });
  assert.equal(storedEc.alg, -7);
  assert.equal(storedEc.label, 'iPhone Face ID');
  assert.equal(storedEc.signCount, 1);

  // 2. Single-use registration challenge cannot be replayed
  assert.throws(() => svc.verifyRegistration({
    challenge: regOpts.challenge,
    response: ecAtt.response,
    label: 'Replay',
  }), /udløbet eller ugyldig/i);

  // 3. Register real RS256 passkey as well
  const rsaOpts = svc.beginRegistration({ rpId, origin, existingPasskeys: [storedEc] });
  assert.equal(rsaOpts.excludeCredentials.length, 1);
  const rsaAtt = buildRsaAttestation({ rpId, origin, challenge: rsaOpts.challenge, signCount: 0 });
  const storedRsa = svc.verifyRegistration({
    challenge: rsaOpts.challenge,
    response: rsaAtt.response,
    label: 'YubiKey RSA',
  });
  assert.equal(storedRsa.alg, -257);

  // 4. Authenticate with ES256 passkey (signCount increments 1 -> 2)
  const loginOpts = svc.beginAuthentication({ rpId, origin, storedPasskeys: [storedEc, storedRsa] });
  assert.equal(loginOpts.available, true);
  assert.equal(loginOpts.allowCredentials.length, 2);
  const okAssertion = buildAssertion({
    rpId,
    origin,
    challenge: loginOpts.challenge,
    privateKey: ecAtt.privateKey,
    signCount: 2,
  });
  const loginRes = svc.verifyAuthentication({
    challenge: loginOpts.challenge,
    credentialId: ecAtt.credentialId,
    response: okAssertion,
    storedPasskeys: [storedEc, storedRsa],
  });
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.newSignCount, 2);
  storedEc.signCount = loginRes.newSignCount;

  // 5. Authenticate with RS256 passkey (both signCounts 0 — allowed per WebAuthn spec for synced passkeys)
  const rsaLoginOpts = svc.beginAuthentication({ rpId, origin, storedPasskeys: [storedEc, storedRsa] });
  const rsaAssertion = buildAssertion({
    rpId,
    origin,
    challenge: rsaLoginOpts.challenge,
    privateKey: rsaAtt.privateKey,
    signCount: 0,
  });
  const rsaRes = svc.verifyAuthentication({
    challenge: rsaLoginOpts.challenge,
    credentialId: rsaAtt.credentialId,
    response: rsaAssertion,
    storedPasskeys: [storedEc, storedRsa],
  });
  assert.equal(rsaRes.ok, true);

  // 6. Wrong origin MUST fail (401)
  const wrongOrigOpts = svc.beginAuthentication({ rpId, origin, storedPasskeys: [storedEc] });
  const wrongOrigAssertion = buildAssertion({
    rpId,
    origin: 'https://evil-phish.example',
    challenge: wrongOrigOpts.challenge,
    privateKey: ecAtt.privateKey,
    signCount: 3,
  });
  assert.throws(() => svc.verifyAuthentication({
    challenge: wrongOrigOpts.challenge,
    credentialId: ecAtt.credentialId,
    response: wrongOrigAssertion,
    storedPasskeys: [storedEc],
  }), /origin matcher ikke/i);

  // 7. Tampered signature MUST fail (401)
  const badSigOpts = svc.beginAuthentication({ rpId, origin, storedPasskeys: [storedEc] });
  const badSigAssertion = buildAssertion({
    rpId,
    origin,
    challenge: badSigOpts.challenge,
    privateKey: ecAtt.privateKey,
    signCount: 3,
  });
  const sigBytes = Buffer.from(badSigAssertion.signature, 'base64url');
  sigBytes[sigBytes.length - 1] ^= 0xff;
  badSigAssertion.signature = sigBytes.toString('base64url');
  assert.throws(() => svc.verifyAuthentication({
    challenge: badSigOpts.challenge,
    credentialId: ecAtt.credentialId,
    response: badSigAssertion,
    storedPasskeys: [storedEc],
  }), /signatur kunne ikke verificeres/i);

  // 8. Stale/cloned signCount (2 <= 2) MUST raise 403 PASSKEY_CLONE_SUSPECTED
  const cloneOpts = svc.beginAuthentication({ rpId, origin, storedPasskeys: [storedEc] });
  const cloneAssertion = buildAssertion({
    rpId,
    origin,
    challenge: cloneOpts.challenge,
    privateKey: ecAtt.privateKey,
    signCount: 2,
  });
  assert.throws(() => svc.verifyAuthentication({
    challenge: cloneOpts.challenge,
    credentialId: ecAtt.credentialId,
    response: cloneAssertion,
    storedPasskeys: [storedEc],
  }), err => err.status === 403 && err.code === 'PASSKEY_CLONE_SUSPECTED');

  // 9. Expired challenge (>5 min) is rejected
  const expOpts = svc.beginAuthentication({ rpId, origin, storedPasskeys: [storedEc] });
  nowMs += 6 * 60_000;
  const expAssertion = buildAssertion({
    rpId,
    origin,
    challenge: expOpts.challenge,
    privateKey: ecAtt.privateKey,
    signCount: 5,
  });
  assert.throws(() => svc.verifyAuthentication({
    challenge: expOpts.challenge,
    credentialId: ecAtt.credentialId,
    response: expAssertion,
    storedPasskeys: [storedEc],
  }), /udløbet eller ugyldig/i);

  // 10. resolveWebAuthnRp handles direct and trusted reverse proxy headers
  const directRp = resolveWebAuthnRp({ headers: { host: '127.0.0.1:8787' }, socket: {} }, false);
  assert.equal(directRp.rpId, '127.0.0.1');
  assert.equal(directRp.origin, 'http://127.0.0.1:8787');
  const proxyRp = resolveWebAuthnRp({
    headers: { host: '127.0.0.1:8787', 'x-forwarded-host': 'astinus.tail123.ts.net', 'x-forwarded-proto': 'https' },
    socket: {},
  }, true);
  assert.equal(proxyRp.rpId, 'astinus.tail123.ts.net');
  assert.equal(proxyRp.origin, 'https://astinus.tail123.ts.net');
});

test('v8.1.0 OffsiteBackupSyncService & EncryptedConfigVault: SSRF guards, zero-plaintext vault storage, WebDAV OPTIONS + PUT encrypted upload', async t => {
  // 1. SSRF URL validation rules
  assert.throws(() => validateOffsiteBaseUrl('http://169.254.169.254/latest/meta-data'), /link-local|metadata/i);
  assert.throws(() => validateOffsiteBaseUrl('http://metadata.google.internal/computeMetadata'), /link-local|metadata/i);
  assert.throws(() => validateOffsiteBaseUrl('http://public-backup.example.com/dav'), /https:\/\//i);
  assert.throws(() => validateOffsiteBaseUrl('https://user:secret@nas.example.com/dav'), /brugernavn\/kodeord direkte i URL/i);
  assert.equal(validateOffsiteBaseUrl('https://cloud.example.com/dav/backups/'), 'https://cloud.example.com/dav/backups');
  assert.equal(validateOffsiteBaseUrl('http://192.168.1.50:5005/astinus/'), 'http://192.168.1.50:5005/astinus');

  // 2. Local mock WebDAV server on 127.0.0.1
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization || '',
        sha256: req.headers['x-astinus-backup-sha256'] || '',
        body: Buffer.concat(chunks),
      });
      if (req.method === 'OPTIONS') {
        res.writeHead(200, { DAV: '1, 2', Allow: 'OPTIONS, HEAD, PUT' });
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        res.writeHead(201);
        res.end('Created');
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;

  // 3. Persist offsite config + passkeys in EncryptedConfigVault and verify zero plaintext leakage
  const dir = await mkdtemp(join(tmpdir(), 'astinus-v81-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const vaultPath = join(dir, 'encrypted-config.json');
  const vault = new EncryptedConfigVault({
    filePath: vaultPath,
    primaryKey: 'synthetic-v81-master-key-32-chars-minimum',
  });
  await vault.load();

  const savedOffsite = await vault.updateOffsiteBackup({
    enabled: true,
    provider: 'webdav',
    baseUrl: `http://127.0.0.1:${port}/dav/astinus`,
    username: 'nas-backup-user',
    password: 'super-secret-nas-app-password-999',
    autoSyncNightly: true,
  });
  assert.equal(savedOffsite.enabled, true);
  assert.equal(savedOffsite.hasPassword, true);
  assert.equal(Object.hasOwn(savedOffsite, 'password'), false);
  assert.ok(vault.secretValues().includes('super-secret-nas-app-password-999'));

  const diskRaw = await readFile(vaultPath, 'utf8');
  assert.equal(diskRaw.includes('super-secret-nas-app-password-999'), false, 'offsite password must be AES-256-GCM encrypted on disk');

  const audits = [];
  const syncSvc = new OffsiteBackupSyncService({
    getConfig: () => vault.offsiteBackupConfigInternal(),
    recordSyncStatus: status => vault.recordOffsiteSyncStatus(status),
    onAudit: (ev, detail) => audits.push({ ev, detail }),
  });

  // 4. Connection test (WebDAV OPTIONS + Basic auth)
  const testRes = await syncSvc.testConnection();
  assert.equal(testRes.ok, true);
  assert.equal(testRes.status, 200);
  assert.equal(received[0].method, 'OPTIONS');
  assert.equal(received[0].auth, `Basic ${Buffer.from('nas-backup-user:super-secret-nas-app-password-999').toString('base64')}`);

  // 5. Reject non-.astbak filenames (zero plaintext file exfiltration)
  await assert.rejects(() => syncSvc.uploadBackup({
    filename: '../state.json',
    content: Buffer.from('{"secret":true}'),
  }), /\.astbak/i);

  // 6. Upload encrypted .astbak archive and verify SHA-256 header + recorded sync status
  const encryptedPayload = Buffer.from(JSON.stringify({
    v: 1,
    encrypted: true,
    alg: 'aes-256-gcm',
    ciphertext: 'opaque-encrypted-bytes',
  }));
  const expectedSha = createHash('sha256').update(encryptedPayload).digest('hex');
  const fname = 'astinus-backup-20261208-030000-abcdef12.astbak';
  const uploadRes = await syncSvc.uploadBackup({ filename: fname, content: encryptedPayload });
  assert.equal(uploadRes.ok, true);
  assert.equal(uploadRes.sha256, expectedSha);
  assert.equal(received[1].method, 'PUT');
  assert.equal(received[1].url, `/dav/astinus/${fname}`);
  assert.equal(received[1].sha256, expectedSha);
  assert.deepEqual(received[1].body, encryptedPayload);
  assert.equal(vault.offsiteBackupPublic().lastSyncedFile, fname);
  assert.ok(audits.some(a => a.ev === 'backup_offsite_synced'));
});
