// Verifies private master-data profiles, manual-only commerce API contracts, and Food & Shopping UI
// safety indicators across Chromium and WebKit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { syntheticServerEnv } from '../test/helpers/synthetic-env.mjs';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'jarvis-commerce-ui-'));
const token = 'synthetic-commerce-browser-owner-token';
const probe = createServer();
await new Promise(r => probe.listen(0, '127.0.0.1', r));
const port = probe.address().port;
await new Promise(r => probe.close(r));
const origin = `http://127.0.0.1:${port}`;
const env = { ...syntheticServerEnv({ dataDir: dir, accessToken: token, port }), JARVIS_COMMERCE: 'yes' };
const server = spawn(process.execPath, ['server.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
for (const stream of [server.stdout, server.stderr]) {
  stream.on('data', b => { logs = (logs + b).slice(-2000); });
}
const report = {
  candidate: process.env.JARVIS_CANDIDATE_SHA || null,
  status: 'running',
  scope: 'Synthetic owner, no model, merchant, payment or Discord connection.',
  checks: [],
};
let browser;
const output = join(root, 'artifacts/gui/commerce');
await mkdir(output, { recursive: true });

async function apiJson(path, body = undefined, method = undefined) {
  const res = await fetch(`${origin}${path}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, data: await res.json() };
}

try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${origin}/api/settings`, { headers: { Authorization: `Bearer ${token}` } })).ok) { ready = true; break; }
    } catch { /* retry */ }
    await delay(50);
  }
  assert.ok(ready, logs);

  // 1. Verify private master-data CRUD & optimistic-locking conflict detection
  const initialMaster = await apiJson('/api/master-data');
  assert.equal(initialMaster.status, 200);
  const saveProfile = await apiJson('/api/master-data', {
    expectedRevision: initialMaster.data.masterData.revision,
    profiles: [{
      id: 'synthetic-home',
      label: 'Hjem',
      name: 'Syntetisk Person',
      phone: '+4512345678',
      email: 'fixture@example.org',
      delivery: { street: 'Privat testvej 1', postalCode: '1234', city: 'Testby', country: 'DK' },
      billing: null,
    }],
    defaultProfileId: 'synthetic-home',
  });
  assert.equal(saveProfile.status, 200, JSON.stringify(saveProfile.data));
  const staleConflict = await apiJson('/api/master-data', {
    expectedRevision: initialMaster.data.masterData.revision,
    profiles: [],
  });
  assert.equal(staleConflict.status, 409, 'stale revision rejected');

  // 2. Verify manual-only commerce draft + unknown freight preserved as null
  const draft = await apiJson('/api/commerce', {
    store: 'proshop',
    profileId: 'synthetic-home',
    profileRevision: saveProfile.data.masterData.revision,
    billingChoice: 'same-as-delivery',
    paymentMethod: 'manual',
    currency: 'DKK',
    shippingMinor: null,
    observedAt: new Date().toISOString(),
    items: [{
      url: 'https://www.proshop.dk/test-produkt',
      title: 'Syntetisk produkt',
      variant: 'Sort 128 GB',
      seller: 'Syntetisk sælger',
      quantity: 1,
      unitPriceMinor: 10000,
    }],
  });
  assert.ok(draft.status === 200 || draft.status === 201, `draft status ${draft.status}: ${JSON.stringify(draft.data)}`);
  assert.equal(draft.data.order.shippingMinor, null, 'unknown freight preserved as null');

  // 3. Verify Food & Shopping UI across Chromium + WebKit without leaking private profile data
  const engines = [
    [chromium, 'chromium'],
    ...(process.env.JARVIS_REQUIRE_WEBKIT === 'yes' ? [[webkit, 'webkit']] : []),
  ];
  for (const [engine, name] of engines) {
    browser = await engine.launch({
      headless: true,
      ...(name === 'chromium' && process.env.JARVIS_TEST_CHROMIUM ? { executablePath: process.env.JARVIS_TEST_CHROMIUM } : {}),
    });
    for (const width of [320, 390, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 850 } });
      const page = await context.newPage();
      await context.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());

      await page.goto(`${origin}/?view=food`, { waitUntil: 'domcontentloaded' });
      await page.locator('#token').fill(token);
      await page.locator('#login-submit').click();
      await page.locator('#view-food').waitFor({ state: 'visible' });

      const foodText = await page.locator('#view-food').innerText();
      assert.match(foodText, /Aldrig automatisk betaling/);
      assert.match(foodText, /Stopper før betaling/);
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('Privat testvej')), false, 'no PII in localStorage');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow');
      await page.screenshot({ path: join(output, `${name}-${width}.png`), fullPage: true });

      if (await page.locator('#mobile-more-toggle').isVisible()) {
        await page.locator('#mobile-more-toggle').click();
        await page.locator('#mobile-more-sheet a[data-view="agents"]:not([data-tab])').first().click();
      } else {
        await page.locator('a[data-view="agents"]:visible').first().click();
      }
      await page.locator('button[data-agents-tab="security"]').click();
      await Promise.all([
        page.waitForResponse(r => r.url().includes('/api/auth/logout')),
        page.locator('#logout-settings').click(),
      ]);
      await page.locator('#login').waitFor({ state: 'visible' });

      report.checks.push({
        browser: name,
        version: browser.version(),
        width,
        privateProfile: 'passed',
        conflictDetected: 409,
        handoff: 'manual-only',
        unknownFreight: 'null-preserved',
        logout: 'passed',
        overflow: false,
      });
      await context.close();
    }
    await browser.close();
    browser = null;
  }
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error.message;
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    const done = new Promise(r => server.once('exit', r));
    server.kill();
    await done;
  }
  await rm(dir, { recursive: true, force: true });
  await writeFile(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}
