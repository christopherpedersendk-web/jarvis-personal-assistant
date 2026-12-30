import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { syntheticServerEnv } from '../test/helpers/synthetic-env.mjs';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'astinus-c32-local-'));
const token = 'c32-synthetic-only-owner-access-token';
const pre = createServer();
await new Promise((ok, no) => pre.listen(0, '127.0.0.1', ok).once('error', no));
const port = pre.address().port;
await new Promise(ok => pre.close(ok));
const origin = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, ['server.mjs'], { cwd: root,
  env: syntheticServerEnv({ dataDir: dir, accessToken: token, port }), stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', value => { serverLog = (serverLog + value).slice(-2000); });
let browser;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin + '/health')).ok) { ready = true; break; } } catch {}
    await delay(50);
  }
  assert.ok(ready, 'Synthetic server did not start: ' + serverLog);
  const api = async (path, method = 'GET', body) => {
    const resp = await fetch(origin + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : {body: JSON.stringify(body)}) });
    assert.ok(resp.ok, path + ' ' + resp.status);
    return await resp.json();
  };
  await api('/api/personal-tasks', 'POST', { title: 'C32 syntetisk opgave', purpose: 'Kontrollér Start uden live data', durationMinutes: 30,
    deadline: new Date(Date.now() + 30 * 60_000).toISOString() });
  const expected = await api('/api/assistant/start');
  assert.equal(expected.focus.state, 'ready');
  assert.ok(expected.focus.cards.some(c => c.title === 'C32 syntetisk opgave'), JSON.stringify(expected));
  const engines = [[chromium,'chromium'], ...(process.env.JARVIS_REQUIRE_WEBKIT === 'yes' ? [[webkit,'webkit']] : [])];
  for (const [engine,name] of engines) {
    browser = await engine.launch({ headless: true, ...(name === 'chromium' && process.env.JARVIS_TEST_CHROMIUM ? {executablePath:process.env.JARVIS_TEST_CHROMIUM} : {}) });
    for (const width of [320,390,1024,1280]) {
      const ctx = await browser.newContext({ viewport:{width,height:850}, serviceWorkers:'block' });
      const page = await ctx.newPage();
      const writes = [], errors = [], startReads = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('request', r => {
        if (new URL(r.url()).pathname === '/api/assistant/start') startReads.push(r.method());
        if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/')) writes.push(new URL(r.url()).pathname);
      });
      // Real local server only; do not mock the Start response or permit external traffic.
      await ctx.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
      await api('/api/assistant/control','POST',{stopped:false});
      await page.goto(origin);
      await page.locator('#token').fill(token);
      const responsePromise = page.waitForResponse(r => new URL(r.url()).pathname === '/api/assistant/start' && r.status() === 200);
      await page.locator('#login-submit').click();
      const resp = await responsePromise;
      assert.match(resp.headers()['cache-control'], /private, no-store/);
      const payload = await resp.json();
      await page.locator('#view-start').waitFor({state:'visible'});
      await page.getByText('C32 syntetisk opgave', {exact:true}).waitFor({state:'visible'});
      assert.equal(startReads.length, 1, 'one Start GET per opening');
      assert.equal((await page.locator('#start-approvals-pill').textContent()).trim(), payload.approvals.pending + ' afventer');
      const nav = view => page.locator('.sidebar-nav a[data-view="'+view+'"]:not([data-attention]):visible, .mobile-nav a[data-view="'+view+'"]:visible').first();
      await page.locator('#message').fill('C32 syntetisk kladde');
      await (await nav('home')).click();
      await page.locator('#view-home').waitFor({state:'visible'});
      assert.equal(await page.locator('#message').inputValue(), 'C32 syntetisk kladde');
      await api('/api/assistant/control','POST',{stopped:true});
      await (await nav('start')).click();
      await page.locator('#start-stop-banner').waitFor({state:'visible'});
      assert.equal(await page.locator('#message').inputValue(), 'C32 syntetisk kladde');
      assert.equal(startReads.length, 2, 'one new Start GET on reentry');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth+2));
      assert.equal(await page.locator('#message-form').count(),1);
      assert.deepEqual(errors,[]);
      assert.deepEqual(writes.filter(p => !['/api/auth/login','/api/auth/passkey/login/options'].includes(p)), [], 'no automatic API writes');
      console.log(name, width, 'PASS: actual C31 route, task, count, draft, stop, no auto writes');
      await ctx.close();
    }
    await browser.close();
    browser = null;
  }
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await new Promise(resolve => { if (server.exitCode !== null) resolve(); else {server.once('close', resolve); setTimeout(resolve,3000).unref();} });
  await rm(dir,{recursive:true,force:true});
}
