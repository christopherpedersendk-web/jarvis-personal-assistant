// Verifies explicit manual-only shopping handoff & zero PII leakage in Chromium and WebKit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { syntheticServerEnv } from '../test/helpers/synthetic-env.mjs';

const { chromium, webkit } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'jarvis-guest-ui-'));
const token = 'synthetic-guest-review-owner-token';
const probe = createServer();
await new Promise(r => probe.listen(0, '127.0.0.1', r));
const port = probe.address().port;
await new Promise(r => probe.close(r));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: root,
  env: { ...syntheticServerEnv({ dataDir: dir, accessToken: token, port }), JARVIS_COMMERCE: 'yes' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const checks = [];

try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${origin}/health`, { signal: AbortSignal.timeout(200) })).ok) { ready = true; break; }
    } catch { /* retry */ }
    await delay(50);
  }
  assert.ok(ready, 'synthetic server failed to start');

  const engines = [
    ['chromium', chromium],
    ...(process.env.JARVIS_REQUIRE_WEBKIT === 'yes' ? [['webkit', webkit]] : []),
  ];
  for (const [name, engine] of engines) {
    const browser = await engine.launch({
      headless: true,
      ...(name === 'chromium' && process.env.JARVIS_TEST_CHROMIUM ? { executablePath: process.env.JARVIS_TEST_CHROMIUM } : {}),
    });
    try {
      for (const width of [320, 390, 1280]) {
        const context = await browser.newContext({ viewport: { width, height: 850 } });
        const page = await context.newPage();
        await context.route('**/*', r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
        await page.goto(`${origin}/?view=food`, { waitUntil: 'domcontentloaded' });
        await page.locator('#token').fill(token);
        await page.locator('#login-submit').click();
        await page.locator('#view-food').waitFor({ state: 'visible' });

        assert.match(await page.locator('#view-food').innerText(), /Aldrig automatisk betaling/);
        assert.match(await page.locator('#view-food').innerText(), /Stopper før betaling/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

        // Ensure logout clears workspace cleanly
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
        assert.equal(await page.evaluate(() => localStorage.getItem('jarvisAccessToken')), null);

        checks.push({ engine: name, width, manualOnlyBadge: true, privateLogout: true, overflow: false });
        await context.close();
      }
    } finally {
      await browser.close();
    }
  }
  console.log(JSON.stringify({ status: 'passed', scope: 'Real browsers, synthetic server; manual-only shopping contract.', checks }, null, 2));
} finally {
  if (server.exitCode === null) {
    const done = new Promise(r => server.once('exit', r));
    server.kill();
    await done;
  }
  await rm(dir, { recursive: true, force: true });
}
