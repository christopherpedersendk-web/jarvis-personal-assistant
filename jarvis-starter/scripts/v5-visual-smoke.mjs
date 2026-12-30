// Deep UI smoke test for the redesigned 4-view JARVIS GUI.
// Uses an isolated synthetic fixture, blocks outside origins, and tests desktop + mobile
// across Chromium and WebKit (when JARVIS_REQUIRE_WEBKIT=yes).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { renderedAccessibilityReport } from './ui-accessibility.mjs';
import { STATE_SCHEMA_VERSION } from '../state-schema.mjs';
import { syntheticServerEnv } from '../test/helpers/synthetic-env.mjs';
import { guiIdentity } from './gui-evidence.mjs';

const { chromium, webkit } = createRequire(import.meta.url)('playwright');
const token = 'v5-local-visual-smoke-synthetic-access';
const app = new URL('../', import.meta.url).pathname;
const dataDir = await mkdtemp(join(tmpdir(), 'jarvis-v5-ui-'));
const screenshotDir = process.env.JARVIS_V5_ARTIFACT_DIR || dataDir;
await mkdir(screenshotDir, { recursive: true });

// Seed 65 synthetic history messages so pagination (#history-older) is exercised
await writeFile(join(dataDir, 'state.json'), JSON.stringify({
  schemaVersion: STATE_SCHEMA_VERSION,
  tasks: [],
  mealHousehold: { configured: true, revision: 1, adults: 2, adultPortion: 1, children: [], days: {} },
  history: Array.from({ length: 65 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    channel: 'text',
    at: new Date(Date.UTC(2026, 10, 1, 10, index)).toISOString(),
    text: `Syntetisk historikbesked ${String(index + 1).padStart(2, '0')} – ingen persondata.`,
  })),
}), { mode: 0o600 });

async function publicAssetHashes() {
  const paths = (await readdir(join(app, 'public'))).filter(name => /\.(?:css|js|html)$/.test(name)).sort();
  return Object.fromEntries(await Promise.all(paths.map(async name => [
    name,
    createHash('sha256').update(await readFile(join(app, 'public', name))).digest('hex'),
  ])));
}

const initialAssetHashes = await publicAssetHashes();
const candidateIdentity = await guiIdentity();
const deviceReports = [];
const failedDevices = [];

const serverSocket = createServer();
await new Promise((resolve, reject) => serverSocket.listen(0, '127.0.0.1', error => error ? reject(error) : resolve()));
const port = serverSocket.address().port;
await new Promise(resolve => serverSocket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: app,
  env: syntheticServerEnv({ dataDir, accessToken: token, port }),
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
for (const stream of [server.stdout, server.stderr]) {
  stream.on('data', chunk => { logs = (logs + String(chunk)).slice(-4000); });
}

async function runDevice(engine, engineName, label, viewport) {
  const browser = await engine.launch({
    headless: true,
    ...(engineName === 'chromium' && process.env.JARVIS_TEST_CHROMIUM ? { executablePath: process.env.JARVIS_TEST_CHROMIUM } : {}),
  });
  const consoleErrors = [];
  const pageErrors = [];
  try {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', err => pageErrors.push(err.message));
    await context.route('**/*', async route => {
      if (new URL(route.request().url()).origin !== origin) return route.abort();
      if (engineName !== 'webkit' || route.request().resourceType() !== 'document') return route.continue();
      // WebKit Playwright synchronizes screenshots with an injected empty body rule.
      // Allow precisely that rule in the synthetic page while retaining the other CSP checks.
      const response = await route.fetch();
      const headers = response.headers();
      headers['content-security-policy'] = headers['content-security-policy'].replace("style-src 'self'", "style-src 'self' 'sha256-YjaKGiklmzC6wjXA513HAMmzus8VE61XCOT+SmwNZWA='");
      await route.fulfill({ response, headers });
    });

    const openView = async view => {
      const direct = page.locator(`.sidebar-nav a[data-view="${view}"]:not([data-attention]):visible, .mobile-nav a[data-view="${view}"]:visible`).first();
      if (await direct.count()) {
        await direct.click();
        return;
      }
      await page.locator('#mobile-more-toggle').click();
      await page.locator(`#mobile-more-sheet a[data-view="${view}"]:not([data-tab]):not([data-attention])`).first().click();
    };

    // 1. Login via real cookie session (clean launch lands on ?view=start)
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.locator('#token').fill(token);
    await page.locator('#login-submit').click();
    await page.locator('#workspace').waitFor({ state: 'visible' });
    await page.locator('#view-start').waitFor({ state: 'visible' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label}: start overflow`);
    await page.screenshot({ caret: 'initial', path: join(screenshotDir, `${label}-start.png`), fullPage: true });

    await openView('home');
    await page.locator('#view-home').waitFor({ state: 'visible' });

    // 2. Verify history pagination (#history-older loads older messages)
    await page.waitForFunction(() => document.querySelectorAll('#messages > *').length > 0);
    const initialCount = await page.locator('#messages > *').count();
    if (await page.locator('#history-older').isVisible()) {
      await page.locator('#history-older').click();
      await page.waitForFunction(prev => document.querySelectorAll('#messages > *').length > prev, initialCount);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label}: home overflow`);
    await page.screenshot({ caret: 'initial', path: join(screenshotDir, `${label}-home.png`), fullPage: true });

    // 3. Navigate across all domain views + 3 food sub-tabs
    await openView('food');
    await page.locator('#view-food').waitFor({ state: 'visible' });
    for (const tab of ['meals', 'watches', 'receipts']) {
      await page.locator(`button[data-food-tab="${tab}"]`).click();
      await page.locator(`#food-tab-${tab}`).waitFor({ state: 'visible' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label}: food/${tab} overflow`);
    }
    await page.screenshot({ caret: 'initial', path: join(screenshotDir, `${label}-food.png`), fullPage: true });

    await openView('home-network');
    await page.locator('#view-home-network').waitFor({ state: 'visible' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label}: home-network overflow`);
    await page.screenshot({ caret: 'initial', path: join(screenshotDir, `${label}-home-network.png`), fullPage: true });

    await openView('agents');
    await page.locator('#view-agents').waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.querySelectorAll('#agents-overview-grid > *').length === 12);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label}: agents overflow`);
    await page.screenshot({ caret: 'initial', path: join(screenshotDir, `${label}-agents.png`), fullPage: true });

    // 4. Legacy URL aliases (?view=plan&section=meals -> food/meals, ?view=knowledge -> search modal)
    await page.waitForLoadState("networkidle");
    await page.goto(`${origin}/?view=plan&section=meals`, { waitUntil: 'domcontentloaded' });
    await page.locator('#view-food').waitFor({ state: 'visible' });
    await page.locator('#food-tab-meals').waitFor({ state: 'visible' });

    await page.waitForLoadState("networkidle");
    await page.goto(`${origin}/?view=knowledge`, { waitUntil: 'domcontentloaded' });
    await page.locator('#search-modal').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#search-modal').waitFor({ state: 'hidden' });

    // 5. Contrast check on primary surface
    const contrast = await page.evaluate(renderedAccessibilityReport, [
      { name: 'Home heading', selector: '#heading-home', kind: 'text' },
      { name: 'Send button', selector: '#send', kind: 'text' },
    ]);
    for (const check of contrast.checks) {
      assert.equal(check.visible, true);
      assert.ok(check.textRatio >= 4.5, `${label}: contrast failed ${JSON.stringify(check)}`);
    }

    assert.deepEqual(consoleErrors, [], `${label}: console errors`);
    assert.deepEqual(pageErrors, [], `${label}: page errors`);

    deviceReports.push({ label, engine: engineName, viewport, status: 'passed', contrastChecks: contrast.checks.length });
    await context.close();
  } catch (error) {
    failedDevices.push({ label, error: String(error?.message || error) });
    console.error(`${label}: FAILED — ${error?.message || error}`);
  } finally {
    await browser.close();
  }
}

try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${origin}/health`, { signal: AbortSignal.timeout(300) })).ok) { ready = true; break; }
    } catch { /* retry */ }
    await delay(50);
  }
  assert.ok(ready, `Synthetic server did not start:\n${logs}`);

  await runDevice(chromium, 'chromium', 'desktop', { width: 1280, height: 900 });
  await runDevice(chromium, 'chromium', 'mobile', { width: 390, height: 844 });
  if (process.env.JARVIS_REQUIRE_WEBKIT === 'yes') {
    await runDevice(webkit, 'webkit', 'webkit-desktop', { width: 1280, height: 900 });
    await runDevice(webkit, 'webkit', 'webkit-mobile', { width: 390, height: 844 });
  }

  assert.deepEqual(await publicAssetHashes(), initialAssetHashes, 'public assets unchanged');
  const summary = {
    recordedAt: new Date().toISOString(),
    candidateCommit: candidateIdentity.candidateCommit,
    devices: deviceReports,
    failures: failedDevices,
    status: failedDevices.length === 0 ? 'passed' : 'failed',
  };
  await writeFile(join(screenshotDir, 'v5-ui-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`Synthetic screenshots: ${screenshotDir}`);
  assert.equal(failedDevices.length, 0, `Deep UI device failures: ${JSON.stringify(failedDevices)}`);
} finally {
  if (server.exitCode === null) {
    const done = new Promise(r => server.once('exit', r));
    server.kill();
    await done;
  }
  await rm(dataDir, { recursive: true, force: true });
}
