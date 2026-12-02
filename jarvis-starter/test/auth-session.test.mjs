import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { syntheticServerEnv } from './helpers/synthetic-env.mjs';

test('HttpOnly session cookie auth, logout revocation, M18.4 hard-off, and static ETag caching work end-to-end', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'jarvis-auth-test-'));
  const token = 'a-long-private-test-token-for-jarvis-auth';
  const port = 27000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: syntheticServerEnv({ dataDir, accessToken: token, port, extra: { JARVIS_SELF_RELEASE_APPROVAL: 'yes' } }),
    stdio: 'ignore',
  });
  t.after(() => server.kill());

  let ready = false;
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) {
        ready = true;
        break;
      }
    } catch { /* wait for startup */ }
    await delay(100);
  }
  assert.equal(ready, true, 'server should start');

  // Wrong token is rejected
  const badLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'wrong-token' }),
  });
  assert.equal(badLogin.status, 401);

  // Valid token issues HttpOnly; SameSite=Strict session cookie
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie') || '';
  assert.match(setCookie, /^jarvis_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookieHeader = setCookie.split(';')[0];
  const loginBody = await login.json();
  assert.equal(loginBody.ok, true);
  assert.ok(loginBody.sessionEpoch);

  // Cookie alone authenticates API calls without Authorization header
  const stateResp = await fetch(`${base}/api/state?scope=bootstrap`, {
    headers: { Cookie: cookieHeader },
  });
  assert.equal(stateResp.status, 200);

  // Multi-store catalog endpoint works
  const storesResp = await fetch(`${base}/api/commerce/stores`, {
    headers: { Cookie: cookieHeader },
  });
  assert.equal(storesResp.status, 200);
  const storesPayload = await storesResp.json();
  assert.ok(storesPayload.stores.length >= 7);

  // M18.4 autoApprove is permanently disabled even if env var is set
  const selfDev = await (await fetch(`${base}/api/self-development`, {
    headers: { Cookie: cookieHeader },
  })).json();
  assert.equal(selfDev.status.autoApprove, false);
  const approveResp = await fetch(`${base}/api/self-development/12345678-1234-1234-1234-123456789012/approve`, {
    method: 'POST',
    headers: { Cookie: cookieHeader },
  });
  assert.equal(approveResp.status, 403);

  // Static JS asset supports ETag / 304
  const assetResp = await fetch(`${base}/app.js`);
  assert.equal(assetResp.status, 200);
  const etag = assetResp.headers.get('etag');
  assert.ok(etag, 'static asset should include ETag');
  const cachedResp = await fetch(`${base}/app.js`, { headers: { 'If-None-Match': etag } });
  assert.equal(cachedResp.status, 304);

  // Logout revokes the cookie server-side
  const logout = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookieHeader },
  });
  assert.equal(logout.status, 200);
  const afterLogout = await fetch(`${base}/api/state?scope=bootstrap`, {
    headers: { Cookie: cookieHeader },
  });
  assert.equal(afterLogout.status, 401);
});
