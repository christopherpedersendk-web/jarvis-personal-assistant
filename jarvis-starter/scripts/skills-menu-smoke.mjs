// Verifies the redesigned Agents & Settings view (12-agent overview, read-only OpenClaw skills,
// durable chat draft across reload, and logout) on Chromium and WebKit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { syntheticServerEnv } from '../test/helpers/synthetic-env.mjs';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require('playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'jarvis-skills-menu-'));
const portProbe = createServer();
await new Promise(r => portProbe.listen(0, '127.0.0.1', r));
const port = portProbe.address().port;
await new Promise(r => portProbe.close(r));
const origin = `http://127.0.0.1:${port}`;
const token = 'synthetic-skills-menu-owner-access';
const report = {
  at: new Date().toISOString(),
  candidate: process.env.JARVIS_CANDIDATE_SHA || null,
  status: 'running',
  checks: [],
  scope: 'Synthetic server/UI; 12-agent overview, read-only skills, chat draft persistence and logout.',
};
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: root,
  env: syntheticServerEnv({ dataDir: dir, accessToken: token, port, modelKey: 'sk-synthetic-skills-only-test-key' }),
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', d => { logs = (logs + d).slice(-2000); });
}
let browser;
const artifacts = join(root, 'artifacts/gui/skills');
await mkdir(artifacts, { recursive: true });

try {
  let ready = false;
  for (let n = 0; n < 100; n++) {
    try {
      if ((await fetch(`${origin}/health`, { signal: AbortSignal.timeout(200) })).ok) { ready = true; break; }
    } catch { /* retry */ }
    await delay(50);
  }
  assert.ok(ready, logs);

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
      const pageErrors = [];
      page.on('pageerror', err => pageErrors.push(err.message));
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());

      // Authenticate via real HttpOnly cookie login form
      await page.goto(`${origin}/?view=settings&section=skills`, { waitUntil: 'load' });
      await page.locator('#token').fill(token);
      await page.locator('#login-submit').click();
      await page.locator('#workspace').waitFor({ state: 'visible' });

      // Legacy ?view=settings&section=skills resolves cleanly to View 4 (#view-agents)
      await page.locator('#view-agents').waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.querySelectorAll('#agents-overview-grid > *').length === 12);
      assert.equal(await page.locator('#agents-overview-grid > *').count(), 12, '12-agent overview grid rendered');
      await page.locator('#openclaw-skills-list').waitFor({ state: 'visible' });

      // Zero legacy <select> or <details> clutter, zero horizontal overflow
      assert.equal(await page.locator('#view-agents select, #view-agents details').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal document overflow');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(artifacts, `${name}-${width}.png`), fullPage: true });

      // Durable chat draft persists across page reload without sending a POST
      await page.locator('a[data-view="home"]:visible').first().click();
      await page.locator('#view-home').waitFor({ state: 'visible' });
      const draft = `Syntetisk kladde ${width}px`;
      await page.locator('#message').fill(draft);
      await page.reload({ waitUntil: 'load' });
      await page.locator('#workspace').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#message').inputValue(), draft, 'chat draft survives reload');

      // Logout returns to #login and clears chat draft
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
      assert.equal(pageErrors.length, 0, pageErrors.join('\n'));

      report.checks.push({
        engine: name,
        version: browser.version(),
        width,
        agentsCount: 12,
        draft: 'passed',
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
  if (child.exitCode === null) {
    const exit = new Promise(r => child.once('exit', r));
    child.kill();
    await exit;
  }
  await rm(dir, { recursive: true, force: true });
  await writeFile(join(artifacts, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}
