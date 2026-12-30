// Exact-candidate GUI browser verification across Chromium and WebKit.
// Verifies the redesigned 4-view hub (I dag, Mad & Indkøb, Hjem & Netværk, Agenter & Indstillinger),
// Global Search modal, [hidden] & inline-form polish, touch targets, contrast, and zero console/HTTP errors.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { syntheticServerEnv } from '../test/helpers/synthetic-env.mjs';
import { guiIdentity, publicAssetHashes } from './gui-evidence.mjs';
import { renderedAccessibilityReport } from './ui-accessibility.mjs';

const require = createRequire(import.meta.url);
const { chromium, webkit } = require('playwright');
const playwrightVersion = require('playwright/package.json').version;
assert.equal(playwrightVersion, '1.64.1', 'Browser evidence requires the pinned test package.');

const app = fileURLToPath(new URL('../', import.meta.url));
const artifacts = resolve(process.env.JARVIS_GUI_ARTIFACT_DIR || join(app, 'artifacts/gui/browser'));
await mkdir(artifacts, { recursive: true });
const identity = await guiIdentity();
const initialAssets = identity.publicAssetHashes;
const widths = [320, 390, 1024, 1280];

const report = {
  ...identity,
  playwrightVersion,
  widths,
  browsers: [],
  cases: [],
  failures: [],
  status: 'running',
  limitations: [
    'Synthetic local server verifies GUI rendering, navigation, and safety boundaries without live integrations.',
  ],
};
const saveReport = () => writeFile(join(artifacts, 'gui-report.json'), `${JSON.stringify(report, null, 2)}\n`);
await saveReport();

const dataDir = await mkdtemp(join(tmpdir(), 'jarvis-gui-browser-'));
const token = 'gui-fixture-only-synthetic-owner-access';
const socket = createServer();
await new Promise((yes, no) => { socket.once('error', no); socket.listen(0, '127.0.0.1', yes); });
const port = socket.address().port;
await new Promise(resolveClose => socket.close(resolveClose));
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: app,
  env: syntheticServerEnv({ dataDir, accessToken: token, port }),
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
for (const stream of [server.stdout, server.stderr]) {
  stream.on('data', value => { serverLog = (serverLog + value).slice(-10000); });
}

async function checkLayout(page, label) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  const metrics = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const scrollWidth = document.documentElement.scrollWidth;
    const isVisible = el => Boolean(el && el.getClientRects().length);
    const navSelector = width >= 768 ? '.sidebar-nav a[data-view]' : '.mobile-nav .mobile-nav-link';
    const primary = [...document.querySelectorAll(navSelector)].filter(isVisible).map(el => {
      const r = el.getBoundingClientRect();
      return { view: el.dataset.view || (el.id === 'mobile-more-toggle' ? 'more' : ''), width: r.width, height: r.height, left: r.left, right: r.right };
    });
    const hiddenButtonsVisible = [...document.querySelectorAll('button[hidden]')].filter(isVisible).map(el => el.id || el.textContent.trim());
    const selectCount = document.querySelectorAll('select').length;
    const detailsCount = document.querySelectorAll('details').length;
    return { width, scrollWidth, primary, hiddenButtonsVisible, selectCount, detailsCount };
  });

  assert.ok(metrics.scrollWidth <= metrics.width + 2, `${label}: horizontal overflow ${metrics.scrollWidth} > ${metrics.width}`);
  const expectedNavViews = metrics.width >= 768
    ? ['start', 'home', 'home', 'food', 'home-network', 'agents']
    : ['start', 'home', 'food', 'home-network', 'more'];
  assert.deepEqual(metrics.primary.map(x => x.view), expectedNavViews, `${label}: primary navigation`);
  for (const link of metrics.primary) {
    assert.ok(link.height >= 40, `${label}: nav target height < 40px (${link.height})`);
    assert.ok(link.left >= -1 && link.right <= metrics.width + 1, `${label}: nav target clipped`);
  }
  assert.equal(metrics.hiddenButtonsVisible.length, 0, `${label}: [hidden] buttons must not render visibly: ${metrics.hiddenButtonsVisible.join(', ')}`);
  assert.equal(metrics.selectCount, 0, `${label}: zero <select> dropdown walls`);
  assert.equal(metrics.detailsCount, 2, `${label}: pending and past decisions`);
  return metrics;
}

async function openNavView(targetPage, view) {
  const direct = targetPage.locator(`.sidebar-nav a[data-view="${view}"]:not([data-attention]):visible, .mobile-nav a[data-view="${view}"]:visible`).first();
  if (await direct.count()) {
    await direct.click();
    return;
  }
  await targetPage.locator('#mobile-more-toggle').click();
  await targetPage.locator(`#mobile-more-sheet a[data-view="${view}"]:not([data-tab]):not([data-attention])`).first().click();
}

let browser;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${origin}/health`, { signal: AbortSignal.timeout(300) })).ok) { ready = true; break; }
    } catch { /* retry */ }
    await delay(50);
  }
  assert.ok(ready, `Synthetic server did not start:\n${serverLog}`);

  const engines = [
    [chromium, 'chromium'],
    ...(process.env.JARVIS_REQUIRE_WEBKIT === 'yes' ? [[webkit, 'webkit']] : []),
  ];

  for (const [engine, name] of engines) {
    browser = await engine.launch({
      headless: true,
      ...(name === 'chromium' && process.env.JARVIS_TEST_CHROMIUM ? { executablePath: process.env.JARVIS_TEST_CHROMIUM } : {}),
    });
    report.browsers.push({ name, version: browser.version() });

    for (const width of widths) {
      const context = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      const httpFailures = [];
      let capabilitiesOverride = null;
      let pulseOverride = null;
      let watchlistOverride = null;
      let professionalBriefingOverride = null;
      let allowExpectedCapError = false;
      let allowExpectedV102Error = false;
      let allowExpectedV103Error = false;
      page.on('console', msg => {
        if (msg.type() !== 'error') return;
        if ((allowExpectedCapError || allowExpectedV102Error || allowExpectedV103Error) && /403|404|503|Failed to load resource/i.test(msg.text())) return;
        consoleErrors.push(msg.text());
      });
      page.on('pageerror', err => pageErrors.push(err.message));
      let actionHistoryOverride = null;
      page.on('response', res => {
        if (res.status() < 400 || res.url().includes('/api/auth/session')) return;
        if (allowExpectedCapError && res.url().includes('/api/assistant/capabilities')) return;
        if (allowExpectedV102Error && (res.url().includes('/api/assistant/pulse-preview') || res.url().includes('/api/assistant/watchlist'))) return;
        if (allowExpectedV103Error && res.url().includes('/api/assistant/professional-briefing')) return;
        httpFailures.push(`${res.status()} ${res.url()}`);
      });
      await context.route('**/*', async route => {
        const parsed = new URL(route.request().url());
        if (parsed.origin !== origin) return route.abort();
        if (actionHistoryOverride && /^\/api\/actions\/history(?:\/|$)/.test(parsed.pathname)) {
          return actionHistoryOverride(route, parsed);
        }
        if (capabilitiesOverride && parsed.pathname === '/api/assistant/capabilities') {
          return capabilitiesOverride(route, parsed);
        }
        if (pulseOverride && parsed.pathname === '/api/assistant/pulse-preview') {
          return pulseOverride(route, parsed);
        }
        if (watchlistOverride && parsed.pathname === '/api/assistant/watchlist') {
          return watchlistOverride(route, parsed);
        }
        if (professionalBriefingOverride && parsed.pathname === '/api/assistant/professional-briefing') {
          return professionalBriefingOverride(route, parsed);
        }
        if (name !== 'webkit' || route.request().resourceType() !== 'document') return route.continue();
        // WebKit Playwright synchronizes screenshots with an injected empty body rule.
        // Allow precisely that rule in the synthetic page while retaining the other CSP checks.
        const response = await route.fetch();
        const headers = response.headers();
        headers['content-security-policy'] = headers['content-security-policy'].replace("style-src 'self'", "style-src 'self' 'sha256-YjaKGiklmzC6wjXA513HAMmzus8VE61XCOT+SmwNZWA='");
        await route.fulfill({ response, headers });
      });

      // Real cookie login flow
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      const loadedFonts = await page.evaluate(async () => Promise.all(
        ['Cinzel', 'Inter', 'JetBrains Mono'].map(async family => {
          const faces = await document.fonts.load('16px "' + family + '"');
          return faces.length > 0 && faces.every(face => face.status === 'loaded');
        })));
      assert.ok(loadedFonts.every(Boolean), 'All three local typefaces load');
      await page.locator('#token').fill(token);
      await page.locator('#login-submit').click();
      await page.locator('#workspace').waitFor({ state: 'visible' });

      // View 0: AI-first Start overview (?view=start on clean launch)
      await page.locator('#view-start').waitFor({ state: 'visible' });
      await checkLayout(page, `${name}-${width}-start`);
      await page.screenshot({ caret: 'initial', path: join(artifacts, `${name}-${width}-start.png`), fullPage: true });

      // View 1: Command Center (I dag / Planlægning)
      await openNavView(page, 'home');
      await page.locator('#view-home').waitFor({ state: 'visible' });
      await checkLayout(page, `${name}-${width}-home`);
      await page.screenshot({ caret: 'initial', path: join(artifacts, `${name}-${width}-home.png`), fullPage: true });

      // v10.2 A12: Pulse proactive preview (/api/assistant/pulse-preview) across 320px, 390px, tablet (1024px), and desktop (1280px).
      {
        let pulseMode = 'active';
        const rainRow = {
          id: 'occ-rain-kids',
          kind: 'rain',
          title: 'Husk regntøj til børnene',
          reason: 'Regn omkring kl. 15:00 på en skoledag.',
          source: 'DMI via Open-Meteo · skolevalg',
          observedAt: '2026-12-29T06:45:00Z',
          expiresAt: '2027-12-29T14:00:00Z',
          priority: 'high',
          decision: null,
          snoozedUntil: null,
        };
        let activeItems = [rainRow];
        let hiddenItems = [];
        pulseOverride = async (route, url) => {
          if (route.request().method() === 'POST') {
            const body = JSON.parse(route.request().postData() || '{}');
            if (body.action === 'complete') {
              activeItems = [];
              hiddenItems = [{ ...rainRow, decision: 'complete' }];
            } else if (body.action === 'undo') {
              activeItems = [rainRow];
              hiddenItems = [];
            }
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: false,
                checkedAt: '2026-12-29T07:05:00Z',
                nextCheckAt: '2026-12-29T07:35:00Z',
                items: activeItems,
                hidden: hiddenItems,
              }),
            });
          }
          if (pulseMode === 'denied') {
            return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Adgang nægtet' }) });
          }
          if (pulseMode === 'empty') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ shadow: true, stopped: false, checkedAt: '2026-12-29T07:00:00Z', nextCheckAt: '2026-12-29T07:30:00Z', items: [], hidden: [] }),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              shadow: true,
              stopped: false,
              checkedAt: '2026-12-29T07:00:00Z',
              nextCheckAt: '2026-12-29T07:30:00Z',
              items: activeItems,
              hidden: hiddenItems,
            }),
          });
        };
        try {
          await page.locator('#pulse-check-now-btn').click();
          await page.locator('#pulse-suggestions-list [data-pulse-suggestion="occ-rain-kids"]').waitFor({ timeout: 5000 });
          await page.locator('#pulse-suggestions-list [data-pulse-suggestion="occ-rain-kids"] button', { hasText: 'Hvorfor nu?' }).click();
          await page.locator('#pulse-suggestions-list [data-pulse-suggestion="occ-rain-kids"]').filter({ hasText: 'Regn omkring kl. 15:00' }).waitFor({ timeout: 5000 });
          await checkLayout(page, `${name}-${width}-pulse-a12`);
          // Complete + Undo via /api/assistant/pulse-preview
          await page.locator('#pulse-suggestions-list [data-pulse-suggestion="occ-rain-kids"] button', { hasText: 'Udført' }).click();
          await page.locator('#pulse-undo-bar').waitFor({ state: 'visible', timeout: 5000 });
          await page.locator('#pulse-undo-bar button', { hasText: 'Fortryd' }).click();
          await page.locator('#pulse-suggestions-list [data-pulse-suggestion="occ-rain-kids"]').waitFor({ timeout: 5000 });
          // Empty state
          pulseMode = 'empty';
          await page.locator('#pulse-check-now-btn').click();
          await page.locator('#pulse-suggestions-list').filter({ hasText: 'Alt er roligt lige nu' }).waitFor({ timeout: 5000 });
          // 403 access denied
          pulseMode = 'denied';
          allowExpectedV102Error = true;
          await page.locator('#pulse-check-now-btn').click();
          await page.locator('#pulse-mode-note').filter({ hasText: 'Adgang nægtet' }).waitFor({ timeout: 5000 });
          allowExpectedV102Error = false;
          // Reset cleanly to empty shadow view before removing override
          pulseMode = 'empty';
          await page.locator('#pulse-check-now-btn').click();
          await page.locator('#pulse-suggestions-list').filter({ hasText: 'Alt er roligt lige nu' }).waitFor({ timeout: 5000 });
        } finally {
          allowExpectedV102Error = false;
          pulseOverride = null;
        }
      }

      // A6/A8: V10-D2 bootstrap flags, keyboard toggle, V10-D4 private !beslutninger, and !dagsplan without OpenAI key.
      if (width === widths[0]) {
        // Exercise the real workspace without contacting a public site.
        await page.locator('#web-toggle').click();
        await page.locator('#web-url').fill('https://example.org/');
        await page.locator('#web-approve').click();
        await page.locator('#web-sites button').waitFor();
        await page.locator('#web-preview').click();
        await page.locator('#web-read').waitFor();
        await page.locator('#web-url').fill('https://example.org/changed');
        assert.equal(await page.locator('#web-read').isVisible(), false);
        await page.locator('#web-sites button').click();
        await page.locator('#web-sites button').waitFor({ state: 'detached' });
        await page.locator('#web-toggle').click();
        const boot = await page.evaluate(async () => (await fetch('/api/state?scope=bootstrap', { credentials: 'same-origin' })).json());
        assert.equal(typeof boot.localOnly, 'boolean', `${name}: bootstrap must expose boolean localOnly (V10-D2)`);
        assert.equal(typeof boot.ollamaConfigured, 'boolean', `${name}: bootstrap must expose boolean ollamaConfigured (V10-D2)`);
        await page.locator('#chat-readiness').filter({ hasText: 'OpenAI API-nøgle mangler' }).waitFor({ timeout: 5000 });
        await page.locator('#chat-private-toggle').focus();
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#chat-private-toggle').getAttribute('aria-pressed'), 'true');
        await page.locator('#chat-readiness').filter({ hasText: 'Privat lokal tilstand er aktiv' }).waitFor({ timeout: 5000 });
        await page.locator('#message').fill('!beslutninger');
        await page.waitForSelector('#send:enabled', { timeout: 5000 });
        await page.locator('#message').press('Enter');
        await page.locator('#messages').filter({ hasText: 'Mine beslutninger ·' }).waitFor({ timeout: 5000 });
        await page.locator('#chat-private-toggle').click();
        assert.equal(await page.locator('#chat-private-toggle').getAttribute('aria-pressed'), 'false');
        await page.locator('#chat-readiness').filter({ hasText: 'OpenAI API-nøgle mangler' }).waitFor({ timeout: 5000 });
        for (const prompt of ['Vis tilbud fra Nemlig', 'Hvornår kan de levere i morgen?', 'Vis afhentningstider hos REMA 1000']) {
          await page.locator('#message').fill(prompt);
          await page.waitForSelector('#send:enabled', { timeout: 5000 });
        }
        await page.locator('#message').fill('Vis tilbud og leveringstider');
        await page.waitForSelector('#send:enabled', { timeout: 5000 });
        await page.locator('#message').fill('!dagsplan');
        await page.waitForSelector('#send:enabled', { timeout: 5000 });
        await page.locator('#send').click();
        await page.locator('#messages').filter({ hasText: 'Dagsplan ·' }).waitFor({ timeout: 5000 });

        // A10: Owner Action History & cross-channel receipts (narrow 320px viewport + keyboard + stage boundaries).
        const c28Probe = await fetch(`${origin}/api/actions/history`, { headers: { Authorization: `Bearer ${token}` } });
        if (c28Probe.status === 200) {
          const unauth = await fetch(`${origin}/api/actions/history`);
          assert.equal(unauth.status, 401, `${name}: /api/actions/history must reject signed-out requests`);
          const missing = await fetch(`${origin}/api/actions/history/calendar%3Amissing`, { headers: { Authorization: `Bearer ${token}` } });
          assert.equal(missing.status, 404, `${name}: unknown action ID must return 404`);
          await page.locator('#decision-log-summary').press('Space');
          await page.locator('#action-history-status').filter({ hasText: /handlinger registreret/i }).waitFor({ timeout: 5000 });
          await page.locator('#decision-log-summary').click();
        }
        const syntheticActions = [
          {
            id: 'calendar:one', kind: 'calendar', stage: 'executed', result: 'Oprettet',
            origin: 'web', channel: 'discord',
            createdAt: '2026-12-24T08:00:00.000Z', decidedAt: '2026-12-24T08:01:00.000Z',
            finishedAt: '2026-12-24T08:01:01.000Z', at: '2026-12-24T08:01:01.000Z', expiresAt: '2026-12-24T08:30:00.000Z',
          },
          {
            id: 'approval:rev-1', kind: 'approval', stage: 'approved', result: 'Godkendt uden udførelse',
            origin: 'web', channel: 'web',
            createdAt: '2026-12-24T08:02:00.000Z', decidedAt: '2026-12-24T08:03:00.000Z',
            finishedAt: null, at: '2026-12-24T08:03:00.000Z', expiresAt: null,
          },
          {
            id: 'calendar:unc-1', kind: 'calendar', stage: 'unknown', result: 'Ukendt udfald',
            origin: 'web', channel: 'discord',
            createdAt: '2026-12-24T08:04:00.000Z', decidedAt: '2026-12-24T08:05:00.000Z',
            finishedAt: null, at: '2026-12-24T08:05:00.000Z', expiresAt: null,
          },
          {
            id: 'grocery:one', kind: 'grocery', stage: 'pending', result: 'Afventer',
            origin: 'voice', channel: null,
            createdAt: '2026-12-24T08:06:00.000Z', decidedAt: null,
            finishedAt: null, at: '2026-12-24T08:06:00.000Z', expiresAt: '2026-12-24T09:00:00.000Z',
          },
        ];
        actionHistoryOverride = async (route, url) => {
          if (url.pathname === '/api/actions/history') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ actions: syntheticActions, total: syntheticActions.length }),
            });
          }
          const m = url.pathname.match(/^\/api\/actions\/history\/(.+)$/);
          if (m) {
            const found = syntheticActions.find(a => a.id === decodeURIComponent(m[1]));
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: found || null }),
            });
          }
          return route.continue();
        };
        try {
          await page.locator('#decision-log-summary').press('Space');
          await page.locator('#decision-log[open]').waitFor({ timeout: 5000 });
          await page.locator('#action-history-list [data-action-id="calendar:one"]').waitFor({ timeout: 5000 });
          await page.locator('#action-history-list [data-action-id="approval:rev-1"]').filter({ hasText: 'Godkendt (kun beslutning)' }).waitFor({ timeout: 5000 });
          await page.locator('#action-history-list [data-action-id="calendar:unc-1"]').filter({ hasText: 'manuel kontrol' }).waitFor({ timeout: 5000 });
          await page.locator('#action-history-list [data-action-id="grocery:one"]').filter({ hasText: 'Gå til gennemgang' }).waitFor({ timeout: 5000 });
          await page.locator('#action-history-id').fill('calendar:one');
          await page.locator('#action-history-id').press('Enter');
          await page.locator('#action-history-detail [data-action-id="calendar:one"]').waitFor({ timeout: 5000 });
          const detailText = await page.locator('#action-history-detail').innerText();
          assert.match(detailText, /Oprindelse:\s*Web/);
          assert.match(detailText, /Beslutningskanal:\s*Discord/);
          assert.match(detailText, /Afsluttet:/);
          await checkLayout(page, `${name}-${width}-action-history`);
          await page.locator('#action-history-detail').getByRole('button', { name: 'Luk kvittering' }).click();
          await page.locator('#action-history-detail').waitFor({ state: 'hidden', timeout: 5000 });
          await page.locator('#action-history-id').fill('ugyldigt id');
          await page.locator('#action-history-id').press('Enter');
          await page.locator('#action-history-status').filter({ hasText: /gyldigt handlings-ID/i }).waitFor({ timeout: 5000 });
          await page.locator('#action-history-id').fill('');
          await page.locator('#decision-log-summary').click();
        } finally {
          actionHistoryOverride = null;
        }
      }

      // Verify a real paused draft without authorizing any research requests.
      if (width === widths[0]) {
        const panel = page.locator('#research-plans');
        await page.locator('#plan-toggle').click();
        await panel.locator('[name=title]').fill('CI plan ' + name);
        await panel.locator('[name=prompt]').fill('Syntetisk mål');
        await panel.locator('[name=steps]').fill('Find kilder\nLæs kilder');
        const created = page.waitForResponse(r => r.url() === origin + '/api/tasks' && r.request().method() === 'POST');
        await panel.locator('button[type=submit]').click();
        const response = await created;
        assert.equal(response.status(), 201);
        const { task } = await response.json();
        assert.equal(task.status, 'paused');
        assert.equal(task.runs.length, 0);
        const card = panel.locator('article').filter({ hasText: task.title });
        await card.getByText('Start kun trin 1').waitFor({ timeout: 5000 });
        await card.getByText('Arkivér plan').click();
        await panel.getByText('Ingen planer endnu.').waitFor({ timeout: 5000 });
        await page.locator('#plan-toggle').click();
      }

      // Only synthetic accounts are available. Keep automatic delivery disabled.
      await page.locator('#briefing-toggle').click();
      await page.waitForSelector('#briefing-save:enabled');
      const morning = page.locator('#briefing-morning');
      await morning.fill('08:45');
      const refreshed = page.waitForResponse(r => r.url() === origin + '/api/briefing/daily');
      await page.locator('#daily-briefing-refresh-btn').click();
      await refreshed;
      assert.equal(await morning.inputValue(), '08:45', 'Polling preserves unsaved time edits');
      assert.equal(await page.locator('#briefing-enabled').isChecked(), false);
      await page.locator('#briefing-save').click();
      await page.waitForFunction(() => document.getElementById('briefing-result').textContent.includes('slået fra'), null, { timeout: 5000 });
      await page.locator('#briefing-reset').click();
      await page.waitForSelector('#briefing-save:enabled');
      assert.equal(await morning.inputValue(), '08:45');
      // Viewports reuse the synthetic inbox. Previous history can already say "gemt".
      const sent = page.waitForResponse(r => r.url() === origin + '/api/briefing/daily/send' && r.request().method() === 'POST');
      await page.locator('#daily-briefing-send-btn').click();
      assert.equal((await sent).status(), 200);
      await page.waitForSelector('#daily-briefing-send-btn:enabled', { timeout: 5000 });
      await page.locator('#briefing-history').getByText(/Indbakke: gemt/).first().waitFor({ timeout: 5000 });
      await page.locator('#attention-label').click();
      await page.locator('[data-inbox="briefings"]').click();
      const entry = page.locator('#inbox-items .inbox-title').first();
      await page.waitForFunction(() => document.querySelector('#inbox-items .inbox-title')?.textContent.includes('Ulæst'), null, { timeout: 5000 });
      assert.match(await entry.innerText(), /Ulæst/);
      await entry.click();
      await checkLayout(page, name + '-' + width + '-inbox');
      const marked = page.waitForResponse(r => r.url().endsWith('/read') && r.request().method() === 'POST');
      await page.getByRole('button', { name: 'Markér som læst' }).first().click();
      assert.equal((await marked).status(), 200);
      await page.waitForFunction(() => {
        const first = document.querySelector('#inbox-items .inbox-title');
        return first && !first.textContent.includes('Ulæst');
      }, null, { timeout: 5000 });
      await page.locator('[data-inbox="actions"]').click();
      assert.equal(await page.locator('#inbox-items .inbox-title').count(), 0);
      await page.locator('#commitment-label').click();
      const awaiting = 'Svar fra værkstedet ' + name + ' ' + width;
      await page.locator('#commitment-title').fill(awaiting);
      await page.locator('#commitment-time').fill('2099-12-01T12:00');
      assert.equal(await page.locator('#commitment-dm').isChecked(), false);
      await page.locator('#commitment-save').click();
      const caseCard = page.locator('#commitment-list article').filter({ hasText: awaiting });
      await caseCard.waitFor({ timeout: 5000 });
      await checkLayout(page, name + '-' + width + '-commitments');
      const before = await caseCard.innerText();
      await caseCard.getByRole('button', { name: 'Udsæt 24 t' }).click();
      await page.waitForFunction(() => document.getElementById('commitment-result').textContent.includes('Udsæt'), null, { timeout: 5000 });
      await page.waitForFunction(text => !document.querySelector('#commitment-list article')?.innerText.includes(text),
        before, { timeout: 5000 });
      await caseCard.getByRole('button', { name: 'Afvis', exact: true }).click();
      await caseCard.waitFor({ state: 'detached', timeout: 5000 });
      await page.locator('#attention-label').click();
      await page.locator('#briefing-toggle').click();

      // View 2: Food & Shopping + all 3 sub-tabs + inline-form button single-line check
      await openNavView(page, 'agents');
      await page.locator('a[data-view="food"]:visible').first().click();
      await page.locator('#view-food').waitFor({ state: 'visible' });
      await checkLayout(page, `${name}-${width}-food-meals`);
      if (width >= 768) {
        const wrapped = await page.evaluate(() => {
          const btn = document.querySelector('#grocery-compare-form button');
          return btn ? btn.getBoundingClientRect().height > 56 : false;
        });
        assert.equal(wrapped, false, `${name}-${width}: inline-form button must not wrap mid-word`);
      }
      await page.screenshot({ caret: 'initial', path: join(artifacts, `${name}-${width}-food.png`), fullPage: true });

      for (const tab of ['watches', 'receipts', 'meals']) {
        await page.locator(`button[data-food-tab="${tab}"]`).click();
        await page.locator(`#food-tab-${tab}`).waitFor({ state: 'visible' });
        await checkLayout(page, `${name}-${width}-food-${tab}`);
      }

      // View 3: Home & Network
      await openNavView(page, 'agents');
      await page.locator('a[data-view="home-network"]:visible').first().click();
      await page.locator('#view-home-network').waitFor({ state: 'visible' });
      await checkLayout(page, `${name}-${width}-home-network`);
      await page.screenshot({ caret: 'initial', path: join(artifacts, `${name}-${width}-home-network.png`), fullPage: true });

      // View 4: Agents & Settings (12-agent grid + all 5 sub-screens)
      await openNavView(page, 'agents');
      await page.locator('#view-agents').waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.querySelectorAll('#agents-overview-grid > *').length === 12);
      await page.locator('#oc-status').filter({hasText:'OpenAI valgt'}).waitFor({timeout:5000});
      assert.equal(await page.locator('#oc-token').getAttribute('type'),'password');
      assert.equal(await page.locator('#oc-test').isVisible(),false);
      await checkLayout(page, `${name}-${width}-agents-overview`);
      await page.screenshot({ caret: 'initial', path: join(artifacts, `${name}-${width}-agents.png`), fullPage: true });

      // A11/A13: Compact Værktøjer view on 320px, 390px and 1280px (keyboard, lanes, states, stale check, privateLocal, stop, 403).
      if (width === 320 || width === 390 || width === 1280) {
        const capLive = await fetch(`${origin}/api/assistant/capabilities`, { headers: { Authorization: `Bearer ${token}` } });
        if (capLive.status === 200) {
          const capUnauth = await fetch(`${origin}/api/assistant/capabilities`);
          assert.equal(capUnauth.status, 401, `${name}: /api/assistant/capabilities must require auth`);
          const capJson = await capLive.json();
          assert.equal(capJson.version, 1);
          assert.ok(Array.isArray(capJson.tools));
        }
        let capScenario = 'isolated';
        const capRequestedUrls = [];
        capabilitiesOverride = async (route, url) => {
          capRequestedUrls.push(url.pathname + url.search);
          if (capScenario === 'denied') {
            return route.fulfill({
              status: 403,
              contentType: 'application/json',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ error: 'Adgang nægtet.' }),
            });
          }
          const isPriv = url.searchParams.get('privateLocal') === '1' || capScenario === 'private';
          const isStopped = capScenario === 'stopped';
          const payload = {
            version: 1,
            mode: isPriv ? 'private_local' : 'isolated_mail',
            stopped: isStopped,
            tools: [
              { name: 'search_web', allowed: !isPriv && !isStopped, provider: 'openclaw', state: isPriv || isStopped ? 'blocked' : 'verified', reason: isStopped ? 'stopped' : isPriv ? 'private_local' : 'gateway_verified', checkedAt: '2026-12-28T15:56:08.780Z' },
              { name: 'read_product_page', allowed: !isPriv && !isStopped, provider: 'openclaw_browser', state: isPriv || isStopped ? 'blocked' : 'unverified', reason: 'browser_unverified', checkedAt: '2026-12-20T09:00:00.000Z' },
              { name: 'propose_browser_read', allowed: !isPriv && !isStopped, provider: 'webworkspace', state: isPriv || isStopped ? 'blocked' : 'configured', reason: 'review_required', checkedAt: null },
              { name: 'propose_grocery_cart', allowed: !isPriv && !isStopped, provider: 'handlemcp', state: isPriv || isStopped ? 'blocked' : 'configured', reason: 'adapter_configured', checkedAt: null },
              { name: 'run_openclaw_skill', allowed: !isPriv && !isStopped, provider: 'openclaw', state: isPriv || isStopped ? 'blocked' : 'unverified', reason: 'check_individual_skill', checkedAt: null },
              { name: 'read_email', allowed: false, provider: null, state: 'blocked', reason: 'mail_isolation', checkedAt: null },
              { name: 'control_home_device_forlaenget_dansk_testnavn', allowed: false, provider: null, state: 'disabled', reason: 'unknown_future_reason_code', checkedAt: null },
            ],
          };
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
        };
        try {
          // Keyboard open detail panel
          await page.locator('#tools-cap-toggle-detail').press('Space');
          await page.locator('#tools-cap-detail-panel').waitFor({ state: 'visible', timeout: 5000 });
          assert.equal(await page.locator('#tools-cap-toggle-detail').getAttribute('aria-expanded'), 'true');
          await page.locator('#tools-cap-list [data-tool-name="search_web"]').waitFor({ timeout: 5000 });
          await page.locator('#tools-cap-mode-pill').filter({ hasText: 'Isoleret lokal mail' }).waitFor({ timeout: 5000 });
          await page.locator('#tools-cap-list [data-tool-name="read_product_page"]').filter({ hasText: 'forældet kontrol' }).waitFor({ timeout: 5000 });
          await page.locator('#tools-cap-list [data-tool-name="control_home_device_forlaenget_dansk_testnavn"]').filter({ hasText: 'Statusårsag ikke nærmere angivet.' }).waitFor({ timeout: 5000 });
          await checkLayout(page, `${name}-${width}-tools-capabilities`);

          // Filter by state & search
          await page.locator('#tools-cap-filters [data-tool-filter="blocked"]').click();
          await page.locator('#tools-cap-list [data-tool-name="read_email"]').waitFor({ timeout: 5000 });
          assert.equal(await page.locator('#tools-cap-list [data-tool-name="search_web"]').count(), 0);
          await page.locator('#tools-cap-filters [data-tool-filter="all"]').click();
          await page.locator('#tools-cap-search').fill('handlemcp');
          await page.locator('#tools-cap-list [data-tool-name="propose_grocery_cart"]').waitFor({ timeout: 5000 });
          await page.locator('#tools-cap-search-clear').click();

          // Private local mode toggle requests ?privateLocal=1 and explains no local tool execution
          await page.evaluate(() => {
            const btn = document.getElementById('chat-private-toggle');
            if (btn) btn.setAttribute('aria-pressed', 'true');
          });
          await page.locator('#tools-cap-refresh').click();
          await page.locator('#tools-cap-mode-pill').filter({ hasText: 'Privat lokal tilstand' }).waitFor({ timeout: 5000 });
          assert.ok(capRequestedUrls.some(u => u === '/api/assistant/capabilities?privateLocal=1'), `${name}-${width}: must pass privateLocal=1 when private toggle is on`);
          await page.evaluate(() => {
            const btn = document.getElementById('chat-private-toggle');
            if (btn) btn.setAttribute('aria-pressed', 'false');
          });

          // Stopped state
          capScenario = 'stopped';
          await page.locator('#tools-cap-refresh').click();
          await page.locator('#tools-cap-stop-pill').waitFor({ state: 'visible', timeout: 5000 });

          // Access denied (403) shows "Status utilgængelig"
          capScenario = 'denied';
          allowExpectedCapError = true;
          await page.locator('#tools-cap-refresh').click();
          await page.locator('#tools-cap-mode-note').filter({ hasText: 'Status utilgængelig' }).waitFor({ timeout: 5000 });
          allowExpectedCapError = false;

          // Restore clean isolated state and collapse details before continuing
          capScenario = 'isolated';
          await page.locator('#tools-cap-refresh').click();
          await page.locator('#tools-cap-list [data-tool-name="search_web"]').waitFor({ timeout: 5000 });
          await page.locator('#tools-cap-toggle-detail').click();
          await page.locator('#tools-cap-detail-panel').waitFor({ state: 'hidden', timeout: 5000 });
        } finally {
          allowExpectedCapError = false;
          capabilitiesOverride = null;
        }
      }

      // v10.2 A11 Personal Memory (real /api/personal-claims) & A11-W Private Watchlist (isolated fixture) across all viewports.
      {
        const routineLabel = `Vasketøj-${name}-${width}`;
        await page.locator('#memory-add-toggle').click();
        await page.locator('#memory-add-categories [data-memory-cat="routine"]').click();
        await page.locator('#memory-add-subject').fill(routineLabel);
        await page.locator('#memory-add-value').fill('Vask torsdag aften kl. 19');
        await page.locator('#memory-add-expiry').fill('2027-06-30');
        await page.locator('#memory-add-submit').click();
        await page.locator('#memory-suggested-list').filter({ hasText: routineLabel }).waitFor({ timeout: 5000 });
        await page.locator('#memory-suggested-list [data-memory-status="proposed"] button', { hasText: 'Godkend' }).first().click();
        await page.locator('#memory-approved-list').filter({ hasText: routineLabel }).waitFor({ timeout: 5000 });
        await checkLayout(page, `${name}-${width}-personal-memory`);
        await page.locator('#memory-approved-list button', { hasText: 'Arkivér' }).first().click();
        await page.locator('#memory-approved-list').filter({ hasNotText: routineLabel }).waitFor({ timeout: 5000 });

        // Combined build only. Exercise UI writes against the actual isolated owner server.
        if (width === 390) {
          const getOwner = async suffix => {
            const response = await fetch(origin+'/api/assistant/'+suffix,{headers:{Authorization:'Bearer '+token}});
            assert.equal(response.status,200);
            return response.json();
          };
          const pref = page.locator('#memory-prefs-list [data-pref-group="groceryStore"]');
          await page.locator('#memory-prefs-toggle').click();
          await pref.locator('button',{hasText:'Foreslå: Brug Nemlig'}).click({timeout:5000});
          await pref.locator('button',{hasText:'Bekræft valg'}).click({timeout:5000});
          await pref.getByText('Aktiv',{exact:true}).waitFor({timeout:5000});
          assert.ok((await getOwner('preferences')).records.some(r=>r.group==='groceryStore' && r.active));
          await pref.locator('button',{hasText:'Glem / slet'}).click();
          await pref.getByText('Ikke valgt',{exact:true}).waitFor({timeout:5000});
          await page.locator('#memory-prefs-toggle').click();
          const label = 'Integration '+name;
          const before = await getOwner('watchlist');
          const toggle = page.locator('#watchlist-toggle-panel');
          const open = async () => {
            const loaded = page.waitForResponse(r=>r.url()===origin+'/api/assistant/watchlist' && r.request().method()==='GET',{timeout:5000});
            await toggle.click();
            assert.equal((await loaded).status(),200);
          };
          await open();
          await page.locator('#watchlist-form-toggle').click();
          await page.locator('#watchlist-name').fill(label);
          await page.locator('#watchlist-submit').click();
          const confirm = page.locator('#watchlist-preview-box button',{hasText:'Bekræft og gem'});
          await confirm.waitFor({timeout:5000});
          assert.deepEqual(await getOwner('watchlist'),before);
          await confirm.click();
          const row = page.locator('#watchlist-list [data-watchlist-id]').filter({hasText:label});
          await row.waitFor({timeout:5000});
          await toggle.click();
          assert.equal(await row.count(),0);
          await open();
          await row.locator('button',{hasText:'Fjern'}).click({timeout:5000});
          await confirm.click({timeout:5000});
          await row.waitFor({state:'detached',timeout:5000});
          assert.deepEqual((await getOwner('watchlist')).items,before.items);
          assert.equal((await getOwner('pulse-preview')).shadow,true);
          await toggle.click();
        }

        // A11-W: Private Professional Watchlist (/api/assistant/watchlist preview+confirm; never shown in kiosk or household views)
        let wlMode = 'ok';
        let wlRev = 1;
        let wlItems = [
          {
            id: 'wl-nordlys',
            name: 'Nordlys A/S',
            kind: 'client',
            aliases: ['Nordlys', 'NL-Pay'],
            clientIds: [],
            priority: 'high',
            active: true,
          },
        ];
        watchlistOverride = async route => {
          if (wlMode === 'denied') {
            return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Adgang nægtet' }) });
          }
          if (route.request().method() === 'POST') {
            const body = JSON.parse(route.request().postData() || '{}');
            if (body.expectedRevision !== wlRev) {
              return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Gennemgå ændringer, dubletter og forbindelser igen.' }) });
            }
            if (body.confirm !== true) {
              return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ preview: true, revision: wlRev, items: wlItems }) });
            }
            if (body.action === 'save') {
              const row = { ...body.item, id: body.item.id || 'wl-cloud-1' };
              const idx = wlItems.findIndex(i => i.id === row.id);
              if (idx >= 0) wlItems[idx] = row;
              else wlItems = [...wlItems, row];
              wlRev += 1;
            }
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ revision: wlRev, items: wlItems }) });
          }
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ revision: wlRev, items: wlItems }) });
        };
        try {
          await page.locator('#watchlist-toggle-panel').click();
          await page.locator('#watchlist-list [data-watchlist-id="wl-nordlys"]').waitFor({ timeout: 5000 });
          await page.locator('#watchlist-form-toggle').click();
          await page.locator('#watchlist-name').fill('Azure EU Cloud');
          await page.locator('#watchlist-aliases').fill('MS-Azure');
          await page.locator('#watchlist-form-categories [data-wl-cat="cloud"]').click();
          await page.locator('#watchlist-form-priorities [data-wl-prio="high"]').click();
          await page.locator('#watchlist-clients-group button', { hasText: 'Nordlys A/S' }).click();
          await page.locator('#watchlist-submit').click();
          await page.locator('#watchlist-preview-box').waitFor({ state: 'visible', timeout: 5000 });
          await page.locator('#watchlist-preview-box button', { hasText: 'Bekræft og gem' }).click();
          await page.locator('#watchlist-list').filter({ hasText: 'Azure EU Cloud' }).waitFor({ timeout: 5000 });
          await page.locator('#watchlist-list [data-watchlist-id="wl-cloud-1"]').filter({ hasText: 'Tilknyttede kunder: Nordlys A/S' }).waitFor({ timeout: 5000 });
          await checkLayout(page, `${name}-${width}-watchlist-private`);
          // Alias search
          await page.locator('#watchlist-search').fill('NL-Pay');
          await page.locator('#watchlist-list [data-watchlist-id="wl-nordlys"]').waitFor({ timeout: 5000 });
          assert.equal(await page.locator('#watchlist-list [data-watchlist-id="wl-cloud-1"]').count(), 0);
          await page.locator('#watchlist-search-clear').click();
          // Access denied (403)
          wlMode = 'denied';
          allowExpectedV102Error = true;
          await page.locator('#watchlist-refresh-btn').click();
          await page.locator('#watchlist-status-note').filter({ hasText: 'Adgang nægtet' }).waitFor({ timeout: 5000 });
          allowExpectedV102Error = false;
          // Collapse watchlist panel before continuing so later navigation does not hit /api/assistant/watchlist on v10.1.0
          wlMode = 'ok';
          await page.locator('#watchlist-refresh-btn').click();
          await page.locator('#watchlist-list [data-watchlist-id="wl-nordlys"]').waitFor({ timeout: 5000 });
          await page.locator('#watchlist-toggle-panel').click();
          await page.locator('#watchlist-panel').waitFor({ state: 'hidden', timeout: 5000 });
        } finally {
          allowExpectedV102Error = false;
          watchlistOverride = null;
        }

        // Combined build check: verify real /api/assistant/professional-briefing auth, query rejection, no-store header, and unconfigured default.
        if (width === 390) {
          const pbUnauth = await fetch(`${origin}/api/assistant/professional-briefing`);
          assert.equal(pbUnauth.status, 401, `${name}: /api/assistant/professional-briefing must reject signed-out requests`);
          const pbQuery = await fetch(`${origin}/api/assistant/professional-briefing?client=test`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          assert.equal(pbQuery.status, 400, `${name}: /api/assistant/professional-briefing must reject query params`);
          const pbLive = await fetch(`${origin}/api/assistant/professional-briefing`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          assert.equal(pbLive.status, 200, `${name}: owner GET /api/assistant/professional-briefing must return 200`);
          assert.match(pbLive.headers.get('cache-control') || '', /no-store/i);
          const pbLiveJson = await pbLive.json();
          assert.equal(pbLiveJson.version, 1);
          assert.equal(pbLiveJson.mode, 'private_preview');
          assert.equal(pbLiveJson.dataMode, 'unconfigured');
          assert.deepEqual(pbLiveJson.incidents.items, []);
          assert.deepEqual(pbLiveJson.nordic.items, []);
        }

        // A12-W: Private Professional Morning Briefing (isolated canonical v10.3 fixture + variants; zero leakage to kiosk/home)
        let pbScenario = 'example';
        const pbRequestedUrls = [];
        professionalBriefingOverride = async (route, parsed) => {
          pbRequestedUrls.push(parsed.pathname + parsed.search);
          if (pbScenario === 'denied') {
            return route.fulfill({
              status: 403,
              contentType: 'application/json',
              headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
              body: JSON.stringify({ error: 'Adgang nægtet' }),
            });
          }
          if (pbScenario === 'advisory') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
              body: JSON.stringify({
                version: 1,
                mode: 'private_preview',
                dataMode: 'offline_replay',
                generatedAt: '2026-12-29T06:00:00Z',
                watchlistRevision: 5,
                incidents: {
                  coverage: { fresh: 2, delayed: 0, unavailable: 0, unconfigured: 0, issues: [] },
                  items: [
                    {
                      id: 'fixture-advisory',
                      type: 'advisory',
                      state: 'corrected',
                      change: 'corrected',
                      title: '<img src=x onerror=alert(1)> Sårbarhedsadvarsel for forlænget nordisk betalingstjenesteleverandør',
                      occurredAt: null,
                      verifiedAt: '2026-12-29T05:55:00Z',
                      matches: [
                        {
                          id: 'fixture-client-2',
                          name: 'Fiktiv Revisionsklient Nordvest A/S',
                          match: 'matched',
                          reason: 'Registreret som afhængig cloud-tjeneste.',
                        },
                      ],
                      sources: [
                        { label: 'Blokeret javascript-kilde', url: 'javascript:alert(1)', publishedAt: '2026-12-29T05:45:00Z' },
                      ],
                    },
                  ],
                },
                nordic: {
                  coverage: { fresh: 1, delayed: 0, unavailable: 0, unconfigured: 0, issues: [] },
                  items: [],
                },
              }),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
            body: JSON.stringify({
              version: 1,
              mode: 'private_preview',
              dataMode: 'offline_replay',
              generatedAt: '2026-12-29T06:00:00Z',
              watchlistRevision: 4,
              incidents: {
                coverage: {
                  fresh: 1,
                  delayed: 0,
                  unavailable: 1,
                  unconfigured: 0,
                  issues: [
                    {
                      name: 'Eksempelstatus',
                      state: 'unavailable',
                      lastAttemptAt: '2026-12-29T05:55:00Z',
                      lastSuccessAt: '2026-12-28T15:00:00Z',
                    },
                  ],
                },
                items: [
                  {
                    id: 'fixture-incident',
                    type: 'degradation',
                    state: 'investigating',
                    change: 'updated',
                    title: 'Forsinket behandling af betalinger i EU',
                    occurredAt: '2026-12-29T04:40:00Z',
                    verifiedAt: '2026-12-29T05:50:00Z',
                    matches: [
                      {
                        id: 'fixture-client',
                        name: 'Fiktiv Nord A/S',
                        match: 'possible',
                        reason: 'Betalingstjenesten er registreret. Kundens region er ukendt.',
                      },
                    ],
                    followUp: 'Afklar regionen, og bed om køstatus og afstemning for den berørte periode.',
                    sources: [
                      {
                        label: 'Fiktiv Betaling · driftsstatus',
                        url: 'https://example.org/status/42',
                        publishedAt: '2026-12-29T04:50:00Z',
                      },
                    ],
                  },
                ],
              },
              nordic: {
                coverage: { fresh: 1, delayed: 0, unavailable: 0, unconfigured: 0, issues: [] },
                items: [
                  {
                    id: 'fixture-consultation',
                    jurisdiction: 'SE',
                    stage: 'consultation',
                    title: 'Høring om dokumentation ved brug af serviceleverandører',
                    relevance: 'Overvej, om udkastet berører planlægningen af næste års revision.',
                    deadline: '2027-02-01',
                    effectiveDate: null,
                    sources: [
                      {
                        label: 'Fiktivt tilsyn',
                        url: 'https://example.org/consultation/7',
                        publishedAt: '2026-12-28T10:00:00Z',
                      },
                    ],
                  },
                ],
              },
            }),
          });
        };
        try {
          assert.equal(pbRequestedUrls.length, 0, `${name}-${width}: briefing must not load before intentional open`);
          await page.locator('#prof-briefing-toggle').press('Space');
          await page.locator('#prof-briefing-panel').waitFor({ state: 'visible', timeout: 5000 });
          assert.equal(await page.locator('#prof-briefing-toggle').getAttribute('aria-expanded'), 'true');
          assert.deepEqual(pbRequestedUrls, ['/api/assistant/professional-briefing'], `${name}-${width}: briefing URL must have zero query params`);
          await page.locator('#prof-briefing-datamode').filter({ hasText: 'Testdata · ingen liveovervågning' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-incidents-coverage').filter({ hasText: 'Eksempelstatus' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-incidents-coverage').filter({ hasText: 'Sidste succes:' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-incidents-list').filter({ hasText: 'Fiktiv Nord A/S' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-incidents-list').filter({ hasText: 'Kundepåvirkning ikke bekræftet' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-nordic-list').filter({ hasText: '2027-02-01' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-nordic-list').filter({ hasText: 'Ikke fastsat' }).waitFor({ timeout: 5000 });
          const nordicText = await page.locator('#prof-nordic-list').textContent();
          assert.doesNotMatch(nordicText || '', /Fiktiv Nord A\/S/, `${name}-${width}: Nordic section must not leak client names`);

          // Keyboard-operable disclosures: Hvorfor relevant?, Vis kilder, Forslag til opfølgning
          await page.locator('#prof-incidents-list button', { hasText: 'Hvorfor relevant?' }).press('Enter');
          await page.locator('#prof-incidents-list').filter({ hasText: 'Betalingstjenesten er registreret' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-incidents-list button', { hasText: 'Vis kilder' }).press('Space');
          const srcLink = page.locator('#prof-incidents-list a').first();
          await srcLink.waitFor({ state: 'visible', timeout: 5000 });
          assert.equal(await srcLink.getAttribute('rel'), 'noopener noreferrer');
          assert.equal(await srcLink.getAttribute('target'), '_blank');
          await page.locator('#prof-incidents-list button', { hasText: 'Forslag til opfølgning' }).click();
          await page.locator('#prof-incidents-list').filter({ hasText: 'Kun forslag — ingen automatisk besked' }).waitFor({ timeout: 5000 });
          await checkLayout(page, `${name}-${width}-professional-briefing`);
          if (width === 390 || width === 1280) {
            await page.screenshot({ caret: 'initial', path: join(artifacts, `${name}-${width}-professional-briefing.png`), fullPage: true });
          }

          // Replay variant: malicious title as plain text, long Danish strings, advisory != breach, unsafe URL blocked
          pbScenario = 'advisory';
          await page.locator('#prof-briefing-refresh').click();
          await page.locator('#prof-incidents-list').filter({ hasText: 'Sikkerhedsadvarsel — ikke et bekræftet databrud' }).waitFor({ timeout: 5000 });
          await page.locator('#prof-incidents-list button', { hasText: 'Vis kilder' }).click();
          assert.equal(await page.locator('#prof-incidents-list a').count(), 0, `${name}-${width}: javascript: URL must never render as anchor`);
          await checkLayout(page, `${name}-${width}-professional-briefing-advisory`);

          // Access denied (403) clears stale private rows immediately
          pbScenario = 'denied';
          allowExpectedV103Error = true;
          await page.locator('#prof-briefing-refresh').click();
          await page.locator('#prof-briefing-status').filter({ hasText: 'Adgang nægtet' }).waitFor({ timeout: 5000 });
          const afterDeniedText = await page.locator('#prof-incidents-list').textContent();
          assert.doesNotMatch(afterDeniedText || '', /Fiktiv Nord|Fiktiv Revisionsklient/, `${name}-${width}: 403 must wipe stale client names`);
          allowExpectedV103Error = false;

          // Close wipes DOM cleanly
          await page.locator('#prof-briefing-close').click();
          await page.locator('#prof-briefing-panel').waitFor({ state: 'hidden', timeout: 5000 });
          assert.equal((await page.locator('#prof-incidents-list').textContent() || '').trim(), '');
          assert.equal((await page.locator('#prof-nordic-list').textContent() || '').trim(), '');
        } finally {
          allowExpectedV103Error = false;
          professionalBriefingOverride = null;
        }
      }

      for (const tab of ['hub', 'integrations', 'kiosk', 'security', 'settings']) {
        await page.locator(`button[data-agents-tab="${tab}"]`).click();
        await page.locator(`#agents-tab-${tab}`).waitFor({ state: 'visible' });
        await checkLayout(page, `${name}-${width}-agents-${tab}`);
        if (tab === 'kiosk') {
          const kioskText = await page.locator('#agents-tab-kiosk').textContent();
          assert.doesNotMatch(kioskText || '', /Nordlys A\/S|NL-Pay|Fiktiv Nord|Eksempelstatus/, `${name}-${width}: professional watchlist and briefing must never leak into kiosk tab`);
        }
        if (tab === 'kiosk' && (width === 390 || width === 1280)) {
          await page.locator('button[data-preview-scenario="bus_train"]').click();
          await page.locator('#kiosk-preview-sim-banner').filter({ hasText: 'SIMULERET' }).waitFor({ timeout: 5000 });
          await page.locator('#kiosk-preview-frame').filter({ hasText: '5C' }).waitFor({ timeout: 5000 });
          await page.locator('button[data-preview-scenario="cancellation"]').click();
          await page.locator('#kiosk-preview-frame').filter({ hasText: 'Aflyst' }).waitFor({ timeout: 5000 });
          await page.locator('button[data-preview-scenario="stale"]').click();
          await page.locator('#kiosk-preview-frame').filter({ hasText: 'Live forældet' }).waitFor({ timeout: 5000 });
          await page.locator('button[data-preview-res="480x320"]').click();
          await checkLayout(page, `${name}-${width}-kiosk-480x320`);
          await page.locator('button[data-preview-res="480x480"]').click();
          await page.locator('button[data-preview-scenario="live"]').click();
        }
      }

      // A7: C22 Recovery Centre status check in Settings tab.
      if (width === 390 || width === 1280) {
        await page.locator('#operations-toggle').click();
        await page.locator('#recovery-load').click();
        await page.locator('#recovery-status').filter({ hasText: 'Aktiv version' }).waitFor({ timeout: 5000 });
        assert.ok(await page.locator('#recovery-test').isDisabled(), `${name}-${width}: recovery-test stays disabled without backup`);
        await page.locator('#operations-toggle').click();
      }

      // Isolated server vault. No connection to an external subscription.
      await page.locator('#movia-toggle').click();
      await page.locator('#movia-state').filter({ hasText: 'Ingen gemt adgang' }).waitFor();
      await checkLayout(page, name + '-' + width + '-movia');
      assert.ok(await page.locator('[data-movia="enable"]').isDisabled());
      for (const [field, value] of Object.entries({
        tenant: '11111111-1111-1111-1111-111111111111', client: '22222222-2222-2222-2222-222222222222',
        namespace: 'fixture.servicebus.windows.net', topic: 'events', subscription: 'fixture', secret: 'synthetic-only',
      })) await page.locator('#movia-' + field).fill(value);
      await page.locator('[data-movia="save"]').click();
      await page.locator('#movia-state').filter({ hasText: 'Adgang gemt krypteret' }).waitFor();
      assert.equal(await page.locator('#movia-secret').inputValue(), '');
      await page.locator('[data-movia="preview"]').click();
      await page.locator('#movia-preview').filter({ hasText: 'Næste afgang' }).waitFor();
      // Supply only the broker fixture before service-worker interception.
      // All vault, preview, authentication and removal requests use the real local server.
      await page.evaluate(() => {
        const original = window.fetch;
        window.fetch = async (url, opts) => {
          if (url !== '/api/movia/choices') return original.call(window, url, opts);
          window.fetch = original;
          return new Response(JSON.stringify({
            planned: [{ ids: ['trip', '2026-12-19', 'point'], time: 1797664320 }],
            calls: [{ ids: ['dated', 'physical', '4'], service: '2026-12-19', line: '5C', time: 1797664560 }],
          }), { headers: { 'Content-Type': 'application/json' } });
        };
      });
      await page.locator('#movia-panel:not([aria-busy])').waitFor();
      await page.locator('[data-movia="choices"]').click();
      await page.locator('#movia-panel:not([aria-busy])').waitFor();
      assert.match(await page.locator('#movia-options').textContent(), /trip/,
        name + '-' + width + ' ' + await page.locator('#movia-result').textContent());
      await page.locator('#movia-options button').filter({ hasText: 'trip' }).click();
      await page.locator('#movia-options input').fill('physical');
      await page.locator('#movia-options button').filter({ hasText: 'dated' }).click();
      assert.equal(await page.locator('#movia-mapping').inputValue(), 'trip | 2026-12-19 | point | dated | physical | 4');
      assert.ok(await page.locator('[data-movia="enable"]').isDisabled());
      page.once('dialog', dialog => dialog.accept());
      await page.locator('[data-movia="clear"]').click();
      await page.locator('#movia-state').filter({ hasText: 'Ingen gemt adgang' }).waitFor();
      await page.locator('#movia-toggle').click();

      // Contrast spot-check on primary heading & settings submit button
      const contrast = await page.evaluate(renderedAccessibilityReport, [
        { name: 'Agents heading', selector: '#heading-agents', kind: 'text' },
        { name: 'Primary submit button', selector: '#proactive-submit', kind: 'text' },
      ]);
      for (const check of contrast.checks) {
        assert.equal(check.visible, true);
        assert.ok(check.textRatio >= 4.5, `${name}-${width}: low contrast ${JSON.stringify(check)}`);
      }

      await page.locator('button[data-agents-tab="overview"]').click();
      await page.locator('#agents-tab-overview').waitFor({ state: 'visible' });

      // Global Search modal via keyboard shortcut + Escape close
      await page.keyboard.press('Control+k');
      await page.locator('#search-modal').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');
      await page.locator('#search-modal').waitFor({ state: 'hidden' });

      // Direct legacy URL ?view=knowledge opens #search-modal once authenticated
      await page.waitForLoadState('networkidle');
      await page.goto(`${origin}/?view=knowledge`, { waitUntil: 'domcontentloaded' });
      await page.locator('#search-modal').waitFor({ state: 'visible' });
      await page.keyboard.press('Escape');

      // A7: Deterministic logout on phone (390px) and desktop (1280px) survives reload.
      if (width === 390 || width === 1280) {
        await openNavView(page, 'agents');
        await page.locator('button[data-agents-tab="security"]').click();
        await page.locator('#agents-tab-security').waitFor({ state: 'visible' });
        const logoutDone = page.waitForResponse(r => r.url() === origin + '/api/auth/logout' && r.request().method() === 'POST');
        await page.locator('#logout-settings').click();
        assert.equal((await logoutDone).status(), 200);
        await page.locator('#login').waitFor({ state: 'visible', timeout: 5000 });
        await page.locator('#workspace').waitFor({ state: 'hidden', timeout: 5000 });
        const clearedState = await page.evaluate(() => ({
          lanes: document.getElementById('tools-cap-lanes')?.childElementCount || 0,
          list: document.getElementById('tools-cap-list')?.childElementCount || 0,
          detailHidden: document.getElementById('tools-cap-detail-panel')?.classList.contains('hidden'),
          groceryOffersHidden: document.getElementById('tools-cap-grocery-offers')?.classList.contains('hidden'),
          pulseSuggestions: document.getElementById('pulse-suggestions-list')?.childElementCount || 0,
          memoryApproved: document.getElementById('memory-approved-list')?.childElementCount || 0,
          watchlistItems: document.getElementById('watchlist-list')?.childElementCount || 0,
          watchlistHidden: document.getElementById('watchlist-panel')?.classList.contains('hidden'),
          traceHidden: document.getElementById('chat-execution-trace')?.classList.contains('hidden'),
        }));
        assert.deepEqual(clearedState, {
          lanes: 0,
          list: 0,
          detailHidden: true,
          groceryOffersHidden: true,
          pulseSuggestions: 0,
          memoryApproved: 0,
          watchlistItems: 0,
          watchlistHidden: true,
          traceHidden: true,
        }, `${name}-${width}: logout must clear Værktøjer, Pulse, Memory, Watchlist, and Execution Trace state`);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('#login').waitFor({ state: 'visible', timeout: 5000 });
        await page.locator('#workspace').waitFor({ state: 'hidden', timeout: 5000 });
      }

      assert.deepEqual(consoleErrors, [], `${name}-${width} console errors`);
      assert.deepEqual(pageErrors, [], `${name}-${width} page errors`);
      assert.deepEqual(httpFailures, [], `${name}-${width} HTTP failures`);

      report.cases.push({ browser: name, width, views: 4, foodTabs: 3, agentsTabs: 6, agents: 12, searchModal: true, contrast: 'passed', errors: 0 });
      await context.close();
    }

    // A13 v10.4: Isolated mobile (390px) & desktop (1280px) owner tool status, HandleMCP per-store offers,
    // 5-minute clock expiry, legacy v10.3.1 fallback, denied/late replies, logout wipe, and exact Danish chat questions.
    for (const width of [390, 1280]) {
      const a13Ctx = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
      const a13Page = await a13Ctx.newPage();
      const a13ConsoleErrors = [];
      const a13PageErrors = [];
      let allowDenied = false;
      a13Page.on('console', msg => {
        if (msg.type() !== 'error') return;
        if (allowDenied && /403|Failed to load resource/i.test(msg.text())) return;
        a13ConsoleErrors.push(msg.text());
      });
      a13Page.on('pageerror', err => a13PageErrors.push(err.message));

      let capMode = 'legacy_10_3_1';
      let releaseSlowCap = null;
      const seenCapUrls = [];
      const seenShopWrites = [];
      const seenMessages = [];
      const baseTools = [
        { name: 'search_web', allowed: true, provider: 'openclaw', state: 'verified', reason: 'gateway_verified', checkedAt: '2026-12-29T16:15:00.000Z' },
        { name: 'read_product_page', allowed: true, provider: 'openclaw_browser', state: 'unverified', reason: 'browser_unverified', checkedAt: '2026-12-27T10:00:00.000Z' },
        { name: 'run_openclaw_skill', allowed: true, provider: 'openclaw', state: 'unverified', reason: 'check_individual_skill', checkedAt: null },
        { name: 'propose_browser_read', allowed: true, provider: 'webworkspace', state: 'configured', reason: 'review_required', checkedAt: null },
        { name: 'list_grocery_offers', allowed: true, provider: 'handlemcp', state: 'configured', reason: 'adapter_configured', checkedAt: null },
        { name: 'propose_grocery_cart', allowed: true, provider: 'handlemcp', state: 'configured', reason: 'adapter_configured', checkedAt: null },
      ];
      const canonicalOffers = [
        { store: 'nemlig', state: 'connected', checkedAt: '2026-12-29T16:17:47.000Z' },
        { store: 'bilkatogo', state: 'not_verified', checkedAt: null },
        { store: 'rema1000', state: 'cache_read_only', checkedAt: '2026-12-29T16:18:00.000Z' },
      ];

      await a13Ctx.route('**/*', async route => {
        const parsed = new URL(route.request().url());
        if (parsed.origin !== origin) return route.abort();
        if (/^\/api\/grocery\/(offers|cart|slots|compare|search)/i.test(parsed.pathname)) {
          seenShopWrites.push(parsed.pathname);
        }
        if (parsed.pathname === '/api/assistant/capabilities') {
          seenCapUrls.push(parsed.pathname + parsed.search);
          if (capMode === 'denied') {
            return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Adgang nægtet.' }) });
          }
          if (capMode === 'slow') {
            await new Promise(resolve => { releaseSlowCap = resolve; });
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ version: 1, mode: 'standard', stopped: false, tools: baseTools, groceryOffers: canonicalOffers }),
            });
          }
          if (capMode === 'legacy_10_3_1') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({ version: 1, mode: 'standard', stopped: false, tools: baseTools }),
            });
          }
          if (capMode === 'mixed_failures') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                version: 1,
                mode: 'standard',
                stopped: false,
                tools: baseTools,
                groceryOffers: [
                  { store: 'nemlig', state: 'access_denied', checkedAt: '2026-12-29T16:22:30.000Z' },
                  { store: 'bilkatogo', state: 'timeout', checkedAt: '2026-12-29T16:22:30.000Z' },
                  { store: 'rema1000', state: 'unavailable', checkedAt: '2026-12-29T16:22:30.000Z' },
                ],
              }),
            });
          }
          if (parsed.searchParams.get('privateLocal') === '1') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                version: 1,
                mode: 'private_local',
                stopped: false,
                tools: baseTools.map(t => ({ ...t, allowed: false, state: 'blocked', reason: 'private_local' })),
              }),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ version: 1, mode: 'standard', stopped: false, tools: baseTools, groceryOffers: canonicalOffers }),
          });
        }
        if ((parsed.pathname === '/api/message' || parsed.pathname === '/api/message/stream') && route.request().method() === 'POST') {
          const body = JSON.parse(route.request().postData() || '{}');
          const prompt = String(body.message || '');
          seenMessages.push(prompt);
          if (/Hvilke værktøjer har du adgang til/i.test(prompt)) {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                answer: 'Værktøjsstatus · aktivering alene bekræfter ikke forbindelse.\nNemlig.com · tilbud · opslag lykkedes · 29.12.2026, 17.17\nBilkaToGo · tilbud · ikke testet\nREMA 1000 · tilbud · UV-cachen er skrivebeskyttet · 29.12.2026, 17.18',
              }),
            });
          }
          if (/Nemlig og REMA 1000/i.test(prompt)) {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                answer: 'HandleMCP · op til 5 tilbud pr. butik. Viser højst fem fund pr. butik.\nNemlig.com · Testæbler · 19 kr.\nREMA 1000 · UV-cachen er skrivebeskyttet. Kontrollér tjenestens skriveadgang.',
              }),
            });
          }
        }
        return route.continue();
      });

      // Freeze clock at 2026-12-29T16:19:00Z while letting real timers flow until fastForward.
      await a13Page.clock.install({ time: new Date('2026-12-29T16:19:00Z') });
      await a13Page.goto(origin, { waitUntil: 'domcontentloaded' });
      await a13Page.locator('#token').fill(token);
      await a13Page.locator('#login-submit').click();
      await a13Page.locator('#workspace').waitFor({ state: 'visible', timeout: 8000 });

      // 1) Viewing Agenter page must NOT initiate shopping requests or extra capabilities probes
      await openNavView(a13Page, 'agents');
      await a13Page.locator('#view-agents').waitFor({ state: 'visible' });
      await a13Page.locator('#tools-capabilities-card').waitFor({ state: 'visible' });
      assert.equal(seenCapUrls.length, 0, `${name}-${width}: viewing Agenter must not auto-probe /api/assistant/capabilities`);
      assert.deepEqual(seenShopWrites, [], `${name}-${width}: viewing Agenter must never initiate shopping requests`);

      // 2) Legacy v10.3.1 response without groceryOffers
      await a13Page.locator('#tools-cap-refresh').click();
      await a13Page.locator('#tools-cap-grocery-offers').filter({ hasText: 'Ikke tilgængelig i v10.3.1' }).waitFor({ timeout: 5000 });
      await a13Page.locator('#tools-cap-grocery-offers').filter({ hasText: 'Ingen butikker er bekræftet' }).waitFor({ timeout: 5000 });

      // 3) Canonical v10.4 mixed results at frozen clock 16:19:00Z + zero store retry buttons + layout check
      capMode = 'v10_4';
      await a13Page.locator('#tools-cap-refresh').click();
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="nemlig"][data-grocery-state="connected"]').filter({ hasText: 'Seneste tilbudsopslag lykkedes' }).waitFor({ timeout: 5000 });
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="bilkatogo"][data-grocery-state="not_verified"]').filter({ hasText: 'Ikke testet' }).waitFor({ timeout: 5000 });
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="rema1000"][data-grocery-state="cache_read_only"]').filter({ hasText: 'UV-cachen er skrivebeskyttet' }).waitFor({ timeout: 5000 });
      assert.equal(await a13Page.locator('#tools-cap-grocery-offers button').count(), 0, `${name}-${width}: UI must not offer store retry buttons`);
      await checkLayout(a13Page, `${name}-${width}-a13-v104-offers`);

      // 4) Advance frozen clock past both expirations (16:19:00Z -> 16:23:10Z, crossing 5-min boundary for 16:17:47Z) WITHOUT refreshing!
      const callsBeforeExpiry = seenCapUrls.length;
      await a13Page.clock.fastForward('04:10');
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="nemlig"][data-grocery-state="stale"]').filter({ hasText: 'Forældet kontrol' }).waitFor({ timeout: 5000 });
      assert.equal(seenCapUrls.length, callsBeforeExpiry, `${name}-${width}: 5-min expiry must happen client-side without extra probes`);

      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="rema1000"][data-grocery-state="stale"]').waitFor({ timeout: 5000 });

      // 5) Timeout, access_denied (without password guessing), and unavailable states
      capMode = 'mixed_failures';
      await a13Page.locator('#tools-cap-refresh').click();
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="nemlig"][data-grocery-state="access_denied"]').filter({ hasText: 'Adgang afvist' }).waitFor({ timeout: 5000 });
      const deniedCardText = await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="nemlig"]').textContent();
      assert.doesNotMatch(deniedCardText || '', /adgangskode|password|kodeord/i, `${name}-${width}: access_denied must not guess password issues`);
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="bilkatogo"][data-grocery-state="timeout"]').filter({ hasText: 'Tidsgrænse overskredet' }).waitFor({ timeout: 5000 });
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="rema1000"][data-grocery-state="unavailable"]').filter({ hasText: 'Opslag mislykkedes' }).waitFor({ timeout: 5000 });

      // 6) Late out-of-order reply discarded after 403 denied
      capMode = 'slow';
      await a13Page.locator('#tools-cap-refresh').click();
      await a13Page.waitForFunction(() => document.getElementById('tools-cap-mode-note')?.textContent?.includes('Henter'), null, { timeout: 5000 });
      capMode = 'denied';
      allowDenied = true;
      await a13Page.locator('#tools-cap-refresh').click();
      await a13Page.locator('#tools-cap-mode-note').filter({ hasText: 'adgang nægtet' }).waitFor({ timeout: 5000 });
      await a13Page.locator('#tools-cap-grocery-offers').waitFor({ state: 'hidden', timeout: 5000 });
      if (releaseSlowCap) releaseSlowCap();
      await a13Page.waitForTimeout(100);
      await a13Page.locator('#tools-cap-grocery-offers').waitFor({ state: 'hidden', timeout: 5000 });
      allowDenied = false;

      // 7) Exact Danish chat questions with fixtures only + post-chat refresh + zero localStorage persistence
      capMode = 'v10_4';
      await a13Page.locator('#tools-cap-refresh').click();
      await a13Page.locator('#tools-cap-grocery-offers [data-grocery-store="nemlig"]').waitFor({ timeout: 5000 });
      await openNavView(a13Page, 'home');
      await a13Page.locator('#view-home').waitFor({ state: 'visible' });
      const q1 = 'Hvilke værktøjer har du adgang til, hvilke virker, og hvilke kræver yderligere opsætning?';
      await a13Page.locator('#message').fill(q1);
      await a13Page.waitForSelector('#send:enabled', { timeout: 5000 });
      await a13Page.locator('#send').click();
      await a13Page.locator('#messages').filter({ hasText: 'UV-cachen er skrivebeskyttet' }).waitFor({ timeout: 5000 });

      const capCallsBeforeQ2 = seenCapUrls.length;
      const q2 = 'Brug HandleMCP til at hente fem aktuelle tilbud med priser fra henholdsvis Nemlig og REMA 1000.';
      await a13Page.locator('#message').fill(q2);
      await a13Page.waitForSelector('#send:enabled', { timeout: 5000 });
      await a13Page.locator('#send').click();
      await a13Page.locator('#messages').filter({ hasText: 'Testæbler · 19 kr.' }).waitFor({ timeout: 5000 });
      await a13Page.waitForTimeout(150);
      assert.ok(seenCapUrls.length > capCallsBeforeQ2, `${name}-${width}: relevant HandleMCP chat reply should refresh loaded capability view`);
      assert.ok(seenMessages.includes(q1) && seenMessages.includes(q2), `${name}-${width}: both exact Danish prompts must be submitted`);
      assert.deepEqual(seenShopWrites, [], `${name}-${width}: no direct UI shopping requests initiated`);

      const storedDump = await a13Page.evaluate(() => JSON.stringify({ ...localStorage }));
      assert.doesNotMatch(storedDump, /groceryOffers|cache_read_only|Seneste tilbudsopslag/i, `${name}-${width}: never persist capability snapshots in localStorage`);

      // 8) Logout clears store offers cleanly
      await openNavView(a13Page, 'agents');
      await a13Page.locator('button[data-agents-tab="security"]').click();
      await a13Page.locator('#logout-settings').click();
      await a13Page.locator('#login').waitFor({ state: 'visible', timeout: 5000 });
      const offersAfterLogout = await a13Page.evaluate(() => ({
        hidden: document.getElementById('tools-cap-grocery-offers')?.classList.contains('hidden'),
        text: document.getElementById('tools-cap-grocery-offers')?.textContent || '',
      }));
      assert.deepEqual(offersAfterLogout, { hidden: true, text: '' }, `${name}-${width}: logout must wipe HandleMCP store offers`);
      assert.deepEqual(a13ConsoleErrors, [], `${name}-${width} A13 v10.4 console errors`);
      assert.deepEqual(a13PageErrors, [], `${name}-${width} A13 v10.4 page errors`);
      await a13Ctx.close();
    }

    // A12 v10.5: Private Pulse selection status, Danish copy, New Year annual policy, snooze/undo,
    // quiet hours, stopped, failure, out-of-order/mode-change discard, legacy v10.4.0, logout wipe,
    // zero localStorage persistence, and zero outbound notification requests on mobile (390px) & desktop (1280px).
    for (const width of [390, 1280]) {
      const a12Ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
      const a12Page = await a12Ctx.newPage();
      const a12ConsoleErrors = [];
      const a12PageErrors = [];
      let allowPulseError = false;
      a12Page.on('console', msg => {
        if (msg.type() === 'error') {
          const text = msg.text();
          if (allowPulseError && /(?:403|503|Failed to load resource)/i.test(text)) return;
          a12ConsoleErrors.push(text);
        }
      });
      a12Page.on('pageerror', err => a12PageErrors.push(String(err)));

      const outboundNoticeCalls = [];
      let pulseScenario = 'rain';
      let releaseSlowPulse = null;
      let markSlowPulseStarted = null;
      const slowPulseStarted = new Promise(resolve => { markSlowPulseStarted = resolve; });

      const a12NowMs = Date.now();
      const a12Iso = mins => new Date(a12NowMs + mins * 60_000).toISOString();

      const rainItem = {
        id: 'pulse:rain:2026-12-29',
        kind: 'rain',
        basis: 'observation',
        title: 'Husk regntøj før skoletid',
        reason: 'Regn ventes omkring kl. 07:45 før afgang til skole.',
        source: 'DMI via Open-Meteo',
        observedAt: a12Iso(-10),
        expiresAt: a12Iso(90),
        priority: 'high',
        decision: null,
        snoozedUntil: null,
      };
      const dndItem = {
        id: 'pulse:game:2026-12-30',
        kind: 'game',
        basis: 'reviewed_routine',
        title: 'Forbered D&D til i morgen',
        reason: 'Spilaften er planlagt i morgen kl. 18:30.',
        source: 'Godkendt D&D-rutine',
        observedAt: a12Iso(-5),
        expiresAt: a12Iso(24 * 60),
        priority: 'normal',
        decision: null,
        snoozedUntil: null,
      };
      const newYearItem = {
        id: 'pulse:newyear:2026',
        kind: 'newYear',
        basis: 'reviewed_routine',
        title: 'Husk champagne og nytårsindkøb',
        reason: 'Det er mellem 28. og 30. december.',
        source: 'Godkendt nytårsrutine',
        observedAt: a12Iso(-5),
        expiresAt: a12Iso(36 * 60),
        priority: 'normal',
        decision: null,
        snoozedUntil: null,
      };

      await a12Ctx.route('**/*', async route => {
        const parsed = new URL(route.request().url());
        if (parsed.origin !== origin) return route.abort();
        if (route.request().method() !== 'GET' && /^\/api\/(notifications|briefing\/daily\/send|discord|email\/send|push)/.test(parsed.pathname)) {
          outboundNoticeCalls.push(`${route.request().method()} ${parsed.pathname}`);
        }
        if (parsed.pathname === '/api/assistant/pulse-preview') {
          if (route.request().method() === 'POST') {
            const body = JSON.parse(route.request().postData() || '{}');
            if (body.action === 'complete') {
              return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                  shadow: true,
                  stopped: false,
                  checkedAt: '2026-12-29T07:05:00Z',
                  nextCheckAt: '2026-12-29T07:35:00Z',
                  selection: { status: 'handled', deferredCount: 0 },
                  items: [],
                  hidden: [{ ...newYearItem, decision: 'complete' }],
                }),
              });
            }
            if (body.action === 'snooze') {
              return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                  shadow: true,
                  stopped: false,
                  checkedAt: '2026-12-29T07:06:00Z',
                  nextCheckAt: '2026-12-29T07:36:00Z',
                  selection: { status: 'handled', deferredCount: 0 },
                  items: [],
                  hidden: [{ ...newYearItem, decision: 'snooze', snoozedUntil: '2026-12-29T09:06:00Z' }],
                }),
              });
            }
            if (body.action === 'undo') {
              return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                  shadow: true,
                  stopped: false,
                  checkedAt: '2026-12-29T07:07:00Z',
                  nextCheckAt: '2026-12-29T07:37:00Z',
                  selection: { status: 'suggestion', deferredCount: 0 },
                  items: [newYearItem],
                  hidden: [],
                }),
              });
            }
          }
          if (pulseScenario === 'slow') {
            if (markSlowPulseStarted) markSlowPulseStarted();
            await new Promise(resolve => { releaseSlowPulse = resolve; });
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: false,
                checkedAt: '2026-12-29T08:00:00Z',
                nextCheckAt: '2026-12-29T08:30:00Z',
                selection: { status: 'suggestion', deferredCount: 0 },
                items: [dndItem],
                hidden: [],
              }),
            });
          }
          if (pulseScenario === 'failed') {
            return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Midlertidig fejl.' }) });
          }
          if (pulseScenario === 'denied') {
            return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Adgang nægtet.' }) });
          }
          if (pulseScenario === 'dnd') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: false,
                checkedAt: '2026-12-29T07:00:00Z',
                nextCheckAt: '2026-12-29T07:30:00Z',
                selection: { status: 'suggestion', deferredCount: 1 },
                items: [dndItem],
                hidden: [],
              }),
            });
          }
          if (pulseScenario === 'newYear') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: false,
                checkedAt: '2026-12-29T07:04:00Z',
                nextCheckAt: '2026-12-29T07:34:00Z',
                selection: { status: 'suggestion', deferredCount: 0 },
                items: [newYearItem],
                hidden: [],
              }),
            });
          }
          if (pulseScenario === 'quiet_hours') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: false,
                checkedAt: '2026-12-29T22:15:00Z',
                nextCheckAt: '2026-12-30T05:00:00Z',
                selection: { status: 'quiet_hours', deferredCount: 0 },
                items: [],
                hidden: [],
              }),
            });
          }
          if (pulseScenario === 'stopped') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: true,
                checkedAt: '2026-12-29T08:00:00Z',
                nextCheckAt: null,
                selection: { status: 'stopped', deferredCount: 0 },
                items: [],
                hidden: [],
              }),
            });
          }
          if (pulseScenario === 'unknown_selection') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: false,
                checkedAt: '2026-12-29T08:05:00Z',
                nextCheckAt: '2026-12-29T08:35:00Z',
                selection: { status: 'future_unrecognized', deferredCount: 2 },
                items: [rainItem],
                hidden: [{ ...newYearItem, decision: 'complete' }],
              }),
            });
          }
          if (pulseScenario === 'legacy_v10_4') {
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                shadow: true,
                stopped: false,
                checkedAt: '2026-12-29T08:10:00Z',
                nextCheckAt: '2026-12-29T08:40:00Z',
                items: [rainItem],
                hidden: [],
              }),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              shadow: true,
              stopped: false,
              checkedAt: '2026-12-29T06:45:00Z',
              nextCheckAt: '2026-12-29T07:15:00Z',
              selection: { status: 'suggestion', deferredCount: 0 },
              items: [rainItem],
              hidden: [],
            }),
          });
        }
        return route.continue();
      });

      await a12Page.goto(origin, { waitUntil: 'domcontentloaded' });
      await a12Page.locator('#token').fill(token);
      await a12Page.locator('#login-submit').click();
      await a12Page.locator('#workspace').waitFor({ state: 'visible', timeout: 8000 });
      await openNavView(a12Page, 'home');
      await a12Page.locator('#view-home').waitFor({ state: 'visible', timeout: 5000 });
      await a12Page.locator('#pulse-panel').waitFor({ state: 'visible', timeout: 5000 });

      // 1) Rain before school (observation + Hvorfor nu? + layout check)
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion="pulse:rain:2026-12-29"]').waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-suggestions-list').filter({ hasText: 'Lokal observation' }).waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-suggestions-list button', { hasText: 'Hvorfor nu?' }).click();
      await a12Page.locator('#pulse-suggestions-list').filter({ hasText: 'Regn ventes omkring kl. 07:45' }).waitFor({ timeout: 5000 });
      await checkLayout(a12Page, `${name}-${width}-a12-v105-rain`);

      // 2) D&D vs laundry prioritization (deferredCount: 1 -> exact Danish copy, zero invented titles)
      pulseScenario = 'dnd';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion="pulse:game:2026-12-30"]').waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-suggestions-list [data-pulse-deferred="true"]').filter({ hasText: 'Andre forslag vurderes igen senere.' }).waitFor({ timeout: 5000 });
      const dndCardText = await a12Page.locator('#pulse-suggestions-list').innerText();
      assert.doesNotMatch(dndCardText, /vasketøj|laundry|notifikationskø/i, `${name}-${width}: must not invent deferred titles or queue`);
      await checkLayout(a12Page, `${name}-${width}-a12-v105-dnd-deferred`);

      // 3) New Year reminder -> Complete -> handled with Dec 28-30 rule -> toggle collapse/expand -> Undo
      pulseScenario = 'newYear';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion="pulse:newyear:2026"]').filter({ hasText: '28.–30. dec.' }).waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-suggestions-list button', { hasText: 'Udført' }).click();
      await a12Page.locator('#pulse-status-pill').filter({ hasText: 'Forhåndsvisning · Håndteret' }).waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-undo-bar').filter({ hasText: '28.–30. dec.' }).waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-suppressed-list [data-pulse-hidden="pulse:newyear:2026"]').filter({ hasText: 'Gælder 28.–30. dec.' }).waitFor({ timeout: 5000 });
      await checkLayout(a12Page, `${name}-${width}-a12-v105-handled`);
      await a12Page.locator('#pulse-suppressed-toggle').click();
      await a12Page.locator('#pulse-suppressed-list').waitFor({ state: 'hidden', timeout: 5000 });
      await a12Page.locator('#pulse-suppressed-toggle').click();
      await a12Page.locator('#pulse-suppressed-list').waitFor({ state: 'visible', timeout: 5000 });
      await a12Page.locator('#pulse-suppressed-list button', { hasText: 'Fortryd' }).click();
      await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion="pulse:newyear:2026"]').waitFor({ timeout: 5000 });

      // 4) Snooze (up to 2 hours) + Undo
      await a12Page.locator('#pulse-suggestions-list button', { hasText: 'Senere (2t)' }).click();
      await a12Page.locator('#pulse-suppressed-list').filter({ hasText: 'Udsat til' }).waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-undo-bar button', { hasText: 'Fortryd' }).click();
      await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion="pulse:newyear:2026"]').waitFor({ timeout: 5000 });

      // 5) Quiet hours & stopped & unknown selection
      pulseScenario = 'quiet_hours';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-status-pill').filter({ hasText: 'Stilletid (22–06)' }).waitFor({ timeout: 5000 });
      await a12Page.locator('#pulse-suggestions-list').filter({ hasText: '22:00–06:00 dansk tid' }).waitFor({ timeout: 5000 });

      pulseScenario = 'stopped';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-status-pill').filter({ hasText: 'Stoppet' }).waitFor({ timeout: 5000 });

      pulseScenario = 'unknown_selection';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-status-pill').filter({ hasText: 'Forhåndsvisning · Ukendt' }).waitFor({ timeout: 5000 });
      assert.equal(await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion]').count(), 0);
      assert.equal(await a12Page.locator('#pulse-suppressed-toggle').isVisible(), false);

      // 6) Legacy v10.4.0 (missing selection) keeps working
      pulseScenario = 'legacy_v10_4';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion="pulse:rain:2026-12-29"]').waitFor({ timeout: 5000 });

      // 7) Failure (503) & Access denied (403) wipe stale cards
      allowPulseError = true;
      pulseScenario = 'failed';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-status-pill').filter({ hasText: 'Utilgængelig' }).waitFor({ timeout: 5000 });
      assert.equal(await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion]').count(), 0);

      pulseScenario = 'denied';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-mode-note').filter({ hasText: 'Adgang nægtet' }).waitFor({ timeout: 5000 });
      allowPulseError = false;

      // 8) Out-of-order late response discarded after mode change (#chat-private-toggle)
      pulseScenario = 'slow';
      await a12Page.locator('#pulse-check-now-btn').click();
      await slowPulseStarted;
      await a12Page.locator('#chat-private-toggle').click();
      if (releaseSlowPulse) releaseSlowPulse();
      await a12Page.waitForTimeout(120);
      assert.equal(await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion]').count(), 0, `${name}-${width}: late pre-mode-change Pulse response must be discarded`);
      await a12Page.locator('#chat-private-toggle').click();

      // 9) Zero localStorage Pulse persistence & zero outbound notifications & logout wipe
      const a12Storage = await a12Page.evaluate(() => JSON.stringify({ ...localStorage }));
      assert.doesNotMatch(a12Storage, /pulse:rain|pulse:newyear|champagne|Forbered D&D/i, `${name}-${width}: never store Pulse suggestions in localStorage`);
      assert.deepEqual(outboundNoticeCalls, [], `${name}-${width}: Pulse preview must never send live notifications`);

      pulseScenario = 'rain';
      await a12Page.locator('#pulse-check-now-btn').click();
      await a12Page.locator('#pulse-suggestions-list [data-pulse-suggestion="pulse:rain:2026-12-29"]').waitFor({ timeout: 5000 });
      await openNavView(a12Page, 'agents');
      await a12Page.locator('button[data-agents-tab="security"]').click();
      await a12Page.locator('#logout-settings').click();
      await a12Page.locator('#login').waitFor({ state: 'visible', timeout: 5000 });
      const pulseAfterLogout = await a12Page.evaluate(() => ({
        suggestions: document.getElementById('pulse-suggestions-list')?.childElementCount || 0,
        suppressed: document.getElementById('pulse-suppressed-list')?.childElementCount || 0,
        undoHidden: document.getElementById('pulse-undo-bar')?.classList.contains('hidden'),
      }));
      assert.deepEqual(pulseAfterLogout, { suggestions: 0, suppressed: 0, undoHidden: true }, `${name}-${width}: logout must wipe Pulse preview state`);
      assert.deepEqual(a12ConsoleErrors, [], `${name}-${width} A12 v10.5 console errors`);
      assert.deepEqual(a12PageErrors, [], `${name}-${width} A12 v10.5 page errors`);
      await a12Ctx.close();
    }

    // Kiosk Sonos Zones (Home Assistant): Now Playing, explicit Play/Pause + readback, empty-queue safety,
    // interactive 480x320/480x480 preview tile, pin to screen, simulation guard, and logout wipe on 390px & 1280px.
    for (const width of [390, 1280]) {
      const sonosCtx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
      const sonosPage = await sonosCtx.newPage();
      const sonosConsoleErrors = [];
      const sonosPageErrors = [];
      sonosPage.on('console', msg => { if (msg.type() === 'error') sonosConsoleErrors.push(msg.text()); });
      sonosPage.on('pageerror', err => sonosPageErrors.push(String(err)));

      const sonosState = {
        kokkenPlaying: true,
        stuePlaying: false,
      };
      const seenKioskActions = [];

      const buildSonosSnapshot = () => ({
        v: 1,
        ts: new Date().toISOString(),
        status: { stopped: false, banner: '', nightMode: false, brightness: 100, refreshSec: 30 },
        media: {
          configured: true,
          available: true,
          observedAt: new Date().toISOString(),
          stale: false,
          canControl: true,
          zones: [
            {
              entityId: 'media_player.kokken',
              name: 'Køkken',
              state: sonosState.kokkenPlaying ? 'playing' : 'paused',
              stateLabel: sonosState.kokkenPlaying ? 'Spiller' : 'På pause',
              isPlaying: sonosState.kokkenPlaying,
              nowPlaying: 'DR P3 – Eftermiddag',
              groupCount: 2,
              volumePct: 35,
              desiredService: sonosState.kokkenPlaying ? 'media_pause' : 'media_play',
            },
            {
              entityId: 'media_player.stue',
              name: 'Stue',
              state: sonosState.stuePlaying ? 'playing' : 'paused',
              stateLabel: sonosState.stuePlaying ? 'Spiller' : 'På pause',
              isPlaying: sonosState.stuePlaying,
              nowPlaying: 'Coldplay – Clocks',
              groupCount: 0,
              volumePct: 24,
              desiredService: sonosState.stuePlaying ? 'media_pause' : 'media_play',
            },
            {
              entityId: 'media_player.sovevaerelse',
              name: 'Soveværelse',
              state: 'idle',
              stateLabel: 'Inaktiv',
              isPlaying: false,
              nowPlaying: '',
              groupCount: 0,
              volumePct: 15,
              desiredService: null,
            },
          ],
        },
        layout: {
          preset: 'custom',
          theme: 'dark',
          columns: 2,
          header: [{ type: 'clock', text: '20:15' }],
          pages: [
            {
              id: 'home',
              title: 'Overblik',
              tiles: [
                {
                  id: 'w-sonos-kokken',
                  type: 'sonos_zone',
                  title: 'Køkken (+1)',
                  value: sonosState.kokkenPlaying ? 'Spiller · Pause' : 'På pause · Afspil',
                  sub: 'DR P3 – Eftermiddag',
                  level: sonosState.kokkenPlaying ? 'green' : 'amber',
                  action: {
                    type: 'ha_action',
                    domain: 'media_player',
                    service: sonosState.kokkenPlaying ? 'media_pause' : 'media_play',
                    entityId: 'media_player.kokken',
                  },
                },
                {
                  id: 'w-clock',
                  type: 'clock_weather',
                  title: 'Vejr & Tid',
                  value: '20:15 · 7°C',
                  sub: 'Let skyet',
                  level: 'neutral',
                  action: null,
                },
              ],
            },
          ],
        },
      });

      await sonosCtx.route('**/*', async route => {
        const parsed = new URL(route.request().url());
        if (parsed.origin !== origin) return route.abort();
        if (parsed.pathname === '/api/config/center/kiosk' && route.request().method() === 'GET') {
          const origRes = await route.fetch();
          const data = await origRes.json();
          const snap = buildSonosSnapshot();
          data.preview = snap;
          if (data.kiosk?.layout?.pages?.[0]) {
            data.kiosk.layout.pages[0].widgets = [
              { id: 'w-sonos-kokken', type: 'sonos_zone', title: 'Sonos', config: { entityId: 'media_player.kokken' } },
              { id: 'w-clock', type: 'clock_weather', title: 'Vejr & Tid', config: {} },
            ];
          }
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
        }
        if (parsed.pathname === '/api/kiosk/snapshot' && route.request().method() === 'GET') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(buildSonosSnapshot()) });
        }
        if (parsed.pathname === '/api/kiosk/action' && route.request().method() === 'POST') {
          const body = JSON.parse(route.request().postData() || '{}');
          seenKioskActions.push(body);
          if (body.entityId === 'media_player.kokken') {
            sonosState.kokkenPlaying = body.service === 'media_play';
          } else if (body.entityId === 'media_player.stue') {
            sonosState.stuePlaying = body.service === 'media_play';
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              type: 'ha_action',
              message: body.service === 'media_pause' ? `Pause sendt til ${body.entityId}.` : `Afspilning sendt til ${body.entityId}.`,
            }),
          });
        }
        return route.continue();
      });

      await sonosPage.goto(origin, { waitUntil: 'domcontentloaded' });
      await sonosPage.locator('#token').fill(token);
      await sonosPage.locator('#login-submit').click();
      await sonosPage.locator('#workspace').waitFor({ state: 'visible', timeout: 8000 });
      await openNavView(sonosPage, 'agents');
      await sonosPage.locator('#view-agents').waitFor({ state: 'visible' });
      await sonosPage.locator('button[data-agents-tab="kiosk"]').click();
      await sonosPage.locator('#kiosk-sonos-panel').waitFor({ state: 'visible', timeout: 5000 });

      // 1) All 3 zones render with Now Playing & empty-queue guard
      await sonosPage.locator('#kiosk-sonos-zones-list [data-sonos-zone="media_player.kokken"]').filter({ hasText: 'DR P3 – Eftermiddag' }).waitFor({ timeout: 5000 });
      await sonosPage.locator('#kiosk-sonos-zones-list [data-sonos-zone="media_player.stue"]').filter({ hasText: 'Coldplay – Clocks' }).waitFor({ timeout: 5000 });
      await sonosPage.locator('#kiosk-sonos-zones-list [data-sonos-zone="media_player.sovevaerelse"]').filter({ hasText: 'Vælg musik på telefonen' }).waitFor({ timeout: 5000 });
      assert.equal(await sonosPage.locator('[data-sonos-toggle="media_player.sovevaerelse"]').isDisabled(), true, `${name}-${width}: idle zone with empty queue must be disabled`);
      await checkLayout(sonosPage, `${name}-${width}-kiosk-sonos`);

      // 2) Press Pause on Køkken -> sends media_pause + reads back På pause & Afspil
      await sonosPage.locator('[data-sonos-toggle="media_player.kokken"]').click();
      await sonosPage.locator('[data-sonos-toggle="media_player.kokken"]').filter({ hasText: 'Afspil' }).waitFor({ timeout: 5000 });
      assert.deepEqual(seenKioskActions[0], { type: 'ha_action', domain: 'media_player', service: 'media_pause', entityId: 'media_player.kokken' });

      // 3) Clicking Sonos tile in Design preview selects tile for editing with ZERO physical writes (KUX-04)
      await sonosPage.locator('#kiosk-preview-frame [data-preview-tile-id="w-sonos-kokken"]').click();
      await sonosPage.locator('#kiosk-tile-inspector').filter({ hasText: 'Redigér felt' }).waitFor({ timeout: 5000 });
      assert.equal(seenKioskActions.length, 1, `${name}-${width}: clicking preview tile in Design mode must never execute physical action`);

      // 4) Explicit owner live Play button on Køkken -> sends media_play + reads back Pause
      await sonosPage.locator('[data-sonos-toggle="media_player.kokken"]').click();
      await sonosPage.locator('[data-sonos-toggle="media_player.kokken"]').filter({ hasText: 'Pause' }).waitFor({ timeout: 5000 });
      assert.deepEqual(seenKioskActions[1], { type: 'ha_action', domain: 'media_player', service: 'media_play', entityId: 'media_player.kokken' });

      // 5) Press Afspil on Stue -> sends media_play + reads back Pause
      await sonosPage.locator('[data-sonos-toggle="media_player.stue"]').click();
      await sonosPage.locator('[data-sonos-toggle="media_player.stue"]').filter({ hasText: 'Pause' }).waitFor({ timeout: 5000 });

      // 6) Pin Stue to screen via + På skærm
      await sonosPage.locator('[data-sonos-pin="media_player.stue"]').click();
      await sonosPage.locator('[data-sonos-pin="media_player.stue"]').filter({ hasText: 'På skærm' }).waitFor({ timeout: 5000 });

      // 7) Simulated Sonos scenario shows banner & never exposes live actions
      if (width <= 390) {
        await sonosPage.locator('#kiosk-mobile-pane-switch [data-kiosk-mobile-pane="preview"]').click();
      }
      await sonosPage.locator('#kiosk-preview-scenarios-row [data-preview-scenario="sonos_playing"]').click();
      await sonosPage.locator('#kiosk-preview-sim-banner').filter({ hasText: 'SIMULERET' }).waitFor({ timeout: 5000 });
      assert.equal(await sonosPage.locator('#kiosk-preview-frame button[data-sonos-entity]').count(), 0, `${name}-${width}: simulated Sonos scenario must never expose live actions`);

      // 8) Logout clears Sonos zones cleanly
      await sonosPage.locator('button[data-agents-tab="security"]').click();
      await sonosPage.locator('#logout-settings').click();
      await sonosPage.locator('#login').waitFor({ state: 'visible', timeout: 5000 });
      const sonosAfterLogout = await sonosPage.evaluate(() => document.getElementById('kiosk-sonos-zones-list')?.childElementCount || 0);
      assert.equal(sonosAfterLogout, 0, `${name}-${width}: logout must clear Kiosk Sonos zones`);
      assert.deepEqual(sonosConsoleErrors, [], `${name}-${width} Kiosk Sonos console errors`);
      assert.deepEqual(sonosPageErrors, [], `${name}-${width} Kiosk Sonos page errors`);
      await sonosCtx.close();
    }

    // Isolated v10.5.1 KUX-01–06 acceptance regression across 320px, 390px, and 1280px (Chromium + WebKit):
    // Safari mobile nav, visual 4-area designer, Sonos/HA dropdowns, draft-only templates,
    // manual music-focus dismissal, Hue brightness dimming, device scopes & legacy 2x2 disclosure.
    for (const width of [320, 390, 1280]) {
      const v1051Height = width <= 390 ? 844 : 900;
      const v1051Ctx = await browser.newContext({
        viewport: { width, height: v1051Height },
        locale: 'da-DK',
        serviceWorkers: 'block',
      });
      const v1051Page = await v1051Ctx.newPage();
      const v1051ConsoleErrors = [];
      const v1051PageErrors = [];
      v1051Page.on('console', msg => { if (msg.type() === 'error') v1051ConsoleErrors.push(msg.text()); });
      v1051Page.on('pageerror', err => v1051PageErrors.push(String(err)));

      const vState = {
        kokkenPlaying: true,
        kokkenVol: 40,
        stueLightOn: true,
        stueBrightness: 70,
        savedLayouts: [],
        devices: [
          { id: 'dev-hallway', name: 'Entré 4"', tokenHint: '…a1b2', scopes: ['read:snapshot', 'act:smarthome'], hasLayoutOverride: false },
        ],
        kioskActions: [],
        haActions: [],
        scopeUpdates: [],
      };
      const sha40 = 'b'.repeat(40);
      const buildV1051Snap = (reqDeviceId = '') => {
        const dev = reqDeviceId ? vState.devices.find(d => d.id === reqDeviceId) : null;
        const devScopes = dev ? dev.scopes : ['read:snapshot', 'read:media', 'act:smarthome', 'act:tasks', 'act:playbooks'];
        const allowMediaMeta = !dev || devScopes.includes('read:media');
        return {
          v: 1,
          ts: '2026-12-30T09:00:00Z',
          device: dev ? { id: dev.id, name: dev.name, scopes: devScopes } : { id: 'owner-preview', name: 'Standard', scopes: devScopes },
          status: { stopped: false, refreshSec: 30 },
          media: {
            configured: true,
            available: true,
            observedAt: '2026-12-30T09:00:00Z',
            stale: false,
            canControl: true,
            agentVersion: '1.2.0',
            homeControlRevision: 4,
            mediaTrackControl: true,
            controlStatus: 'ready',
            zones: [
              {
                entityId: 'media_player.kokken',
                name: 'Køkken',
                state: vState.kokkenPlaying ? 'playing' : 'paused',
                stateLabel: vState.kokkenPlaying ? 'Spiller' : 'På pause',
                isPlaying: vState.kokkenPlaying,
                mediaArtist: 'DR P3',
                mediaTitle: 'Eftermiddag',
                nowPlaying: 'DR P3 – Eftermiddag',
                groupCount: 2,
                volumePct: vState.kokkenVol,
                canControl: true,
                desiredService: vState.kokkenPlaying ? 'media_pause' : 'media_play',
              },
              {
                entityId: 'media_player.kontor',
                name: 'Kontor',
                state: 'paused',
                stateLabel: 'På pause',
                isPlaying: false,
                mediaArtist: 'Coldplay',
                mediaTitle: 'Clocks',
                nowPlaying: 'Coldplay – Clocks',
                groupCount: 0,
                volumePct: 25,
                canControl: false,
                desiredService: 'media_play',
              },
            ],
          },
          home: {
            configured: true,
            available: true,
            stale: false,
            observedAt: '2026-12-30T09:00:00Z',
            agentVersion: '1.2.0',
            homeControlRevision: 4,
            lightBrightnessControl: true,
            controlStatus: 'ready',
            targets: [
              {
                entityId: 'light.stue_sofa',
                domain: 'light',
                name: 'Sofalampe',
                state: vState.stueLightOn ? 'on' : 'off',
                label: vState.stueLightOn ? 'Tændt' : 'Slukket',
                brightnessPct: vState.stueLightOn ? vState.stueBrightness : null,
                supportsBrightness: true,
                desiredService: vState.stueLightOn ? 'turn_off' : 'turn_on',
                canControl: true,
                ...(vState.stueLightOn
                  ? {
                      controls: {
                        brightnessDown: { type: 'ha_action', domain: 'light', service: 'turn_on', entityId: 'light.stue_sofa', brightnessPct: Math.max(1, vState.stueBrightness - 10), expectedBrightnessPct: vState.stueBrightness },
                        brightnessUp: { type: 'ha_action', domain: 'light', service: 'turn_on', entityId: 'light.stue_sofa', brightnessPct: Math.min(100, vState.stueBrightness + 10), expectedBrightnessPct: vState.stueBrightness },
                      },
                    }
                  : {}),
              },
              {
                entityId: 'scene.stue_hygge',
                domain: 'scene',
                name: 'Stue Hygge',
                state: 'ready',
                label: 'Klar',
                desiredService: 'turn_on',
                canControl: true,
              },
            ],
          },
          layout: {
            preset: 'custom',
            theme: 'dark',
            columns: 2,
            mediaFocus: true,
            ...(vState.kokkenPlaying && allowMediaMeta ? { focus: { mode: 'media', pageId: 'home', tileId: 'w-sonos-1' } } : {}),
            header: [{ type: 'clock', text: '09:15' }, { type: 'alerts', text: '1 godk.' }],
            pages: [{
              id: 'home',
              title: 'Overblik',
              tiles: [
                { id: 'w-transit', type: 'transit_next', title: 'Emdrup St.', value: '5C 09:20', sub: 'Planlagt', level: 'green' },
                {
                  id: 'w-sonos-1',
                  type: 'sonos_zone',
                  title: 'Køkken (+1)',
                  value: vState.kokkenPlaying ? 'Spiller · Pause' : 'På pause · Afspil',
                  sub: allowMediaMeta ? 'DR P3 – Eftermiddag' : '',
                  level: vState.kokkenPlaying ? 'green' : 'amber',
                  media: { state: vState.kokkenPlaying ? 'playing' : 'paused', volumePct: vState.kokkenVol },
                  action: { type: 'ha_action', domain: 'media_player', service: vState.kokkenPlaying ? 'media_pause' : 'media_play', entityId: 'media_player.kokken' },
                },
                {
                  id: 'w-ha-1',
                  type: 'ha_action',
                  title: 'Sofalampe',
                  value: vState.stueLightOn ? 'Tændt' : 'Slukket',
                  sub: 'Tryk for at slukke',
                  level: vState.stueLightOn ? 'green' : 'neutral',
                  light: vState.stueLightOn ? { brightnessPct: vState.stueBrightness, controls: { brightnessUp: { type: 'ha_action' } } } : null,
                  action: { type: 'ha_action', domain: 'light', service: vState.stueLightOn ? 'turn_off' : 'turn_on', entityId: 'light.stue_sofa' },
                },
              ],
            }],
          },
        };
      };

      await v1051Ctx.route('**/*', async route => {
        const parsed = new URL(route.request().url());
        if (parsed.origin !== origin) return route.abort();
        const method = route.request().method();
        if (parsed.pathname === '/api/config/center/kiosk' && method === 'GET') {
          const origRes = await route.fetch();
          const data = await origRes.json();
          data.preview = buildV1051Snap();
          data.kiosk.devices = vState.devices;
          data.kiosk.layout.mediaFocus = true;
          if (data.kiosk?.layout?.pages?.[0]) {
            data.kiosk.layout.pages[0].widgets = [
              { id: 'w-transit', type: 'transit_next', title: 'Emdrup St.', config: { stopQuery: 'Emdrup St.' } },
              { id: 'w-sonos-1', type: 'sonos_zone', title: 'Køkken', config: { entityId: 'media_player.kokken' } },
              { id: 'w-ha-1', type: 'ha_action', title: 'Sofalampe', config: { domain: 'light', service: 'toggle', entityId: 'light.stue_sofa' } },
            ];
          }
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
        }
        if (parsed.pathname === '/api/config/center/kiosk/layout' && method === 'POST') {
          const body = JSON.parse(route.request().postData() || '{}');
          vState.savedLayouts.push(body);
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              kiosk: { layout: body.layout, devices: vState.devices, widgetCatalog: [] },
              preview: buildV1051Snap(body.deviceId || ''),
            }),
          });
        }
        if (parsed.pathname === '/api/kiosk/snapshot' && method === 'GET') {
          const devId = parsed.searchParams.get('deviceId') || '';
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(buildV1051Snap(devId)) });
        }
        if (parsed.pathname === '/api/kiosk/action' && method === 'POST') {
          const body = JSON.parse(route.request().postData() || '{}');
          vState.kioskActions.push(body);
          if (body.service === 'media_pause') vState.kokkenPlaying = false;
          if (body.service === 'media_play') vState.kokkenPlaying = true;
          if (body.service === 'volume_set') vState.kokkenVol = Math.round(Number(body.volumeLevel || 0) * 100);
          if (body.domain === 'light' && Number.isInteger(body.brightnessPct)) vState.stueBrightness = body.brightnessPct;
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, type: 'ha_action', status: 'accepted' }),
          });
        }
        if (parsed.pathname === '/api/config/center/kiosk/devices/dev-hallway' && method === 'POST') {
          const body = JSON.parse(route.request().postData() || '{}');
          vState.scopeUpdates.push(body.scopes);
          vState.devices = vState.devices.map(d => (d.id === 'dev-hallway' ? { ...d, scopes: body.scopes } : d));
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, kiosk: { devices: vState.devices } }),
          });
        }
        if (parsed.pathname === '/api/home-network/lan' && method === 'GET') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              status: { configured: true, writeConfigured: true, connection: 'connected', checkedAt: '2026-12-30T09:00:00Z', unavailable: [] },
              config: { homeAssistantUrl: 'http://127.0.0.1:8123', hasHomeAssistantToken: true, allowHomeWrites: true, allowedEntityIds: ['light.stue_sofa', 'scene.stue_hygge'] },
              homeState: {
                configured: true,
                entities: [
                  { entityId: 'light.stue_sofa', domain: 'light', friendlyName: 'Sofalampe', state: vState.stueLightOn ? 'on' : 'off' },
                  { entityId: 'scene.stue_hygge', domain: 'scene', friendlyName: 'Stue Hygge', state: '2026-12-30T08:00:00Z' },
                  { entityId: 'light.kokken_bord', domain: 'light', friendlyName: 'Køkkenbord', state: 'off' },
                ],
              },
              pihole: { configured: false },
              pushed: { items: [] },
              devices: { devices: [] },
            }),
          });
        }
        if (parsed.pathname === '/api/home-network/action' && method === 'POST') {
          const body = JSON.parse(route.request().postData() || '{}');
          vState.haActions.push(body);
          if (body.entityId === 'light.stue_sofa') vState.stueLightOn = body.service === 'turn_on';
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
        }
        if (parsed.pathname === '/api/updates' && method === 'GET') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              configured: true,
              currentVersion: '10.5.0',
              storage: { ready: true },
              available: { version: 'v10.5.1', sha: sha40 },
              staged: { version: 'v10.5.1', sha: sha40, testedSha: sha40, packageVersion: '10.5.1', schemaVersion: 1, readableFrom: 0, testedAt: '2026-12-30T08:00:00Z' },
              approved: { version: 'v10.5.1', sha: sha40, testedSha: sha40, packageVersion: '10.5.1', testedAt: '2026-12-30T08:00:00Z', approvedAt: '2026-12-30T08:15:00Z' },
              deployment: { version: 'v10.5.1', sha: sha40, status: 'awaiting-receipt', receipt: 'missing', at: '2026-12-30T08:15:00Z' },
            }),
          });
        }
        return route.continue();
      });

      await v1051Page.goto(origin, { waitUntil: 'domcontentloaded' });
      await v1051Page.locator('#token').fill(token);
      await v1051Page.locator('#login-submit').click();
      await v1051Page.locator('#workspace').waitFor({ state: 'visible', timeout: 8000 });

      // 1) P0 Mobile navigation regression (320px & 390px): long scroll, viewport height resize, view switches & history
      if (width <= 390) {
        await openNavView(v1051Page, 'agents');
        await v1051Page.locator('#view-agents').waitFor({ state: 'visible' });
        await v1051Page.evaluate(() => {
          const main = document.getElementById('main-content');
          if (main) main.scrollTop = 1400;
          window.scrollTo(0, 1400);
        });
        await v1051Page.setViewportSize({ width, height: 660 });
        const headerBoxResized = await v1051Page.locator('.mobile-header').boundingBox();
        assert.ok(headerBoxResized && headerBoxResized.height >= 44 && headerBoxResized.y >= -1 && headerBoxResized.y <= 2, `${name}-${width}: mobile-header must stay pinned at top after scroll + Safari height resize`);
        const navBoxResized = await v1051Page.locator('.mobile-nav').boundingBox();
        assert.ok(navBoxResized && navBoxResized.height >= 48 && navBoxResized.y >= 0 && navBoxResized.y + navBoxResized.height <= 664, `${name}-${width}: mobile-nav must stay visible after scroll + Safari height resize`);
        await v1051Page.setViewportSize({ width, height: v1051Height });
        await v1051Page.locator('.mobile-nav [data-view="home-network"]').click();
        await v1051Page.locator('#view-home-network').waitFor({ state: 'visible' });
        const scrollAfterSwitch = await v1051Page.evaluate(() => Math.max(window.scrollY || 0, document.getElementById('main-content')?.scrollTop || 0));
        assert.equal(scrollAfterSwitch, 0, `${name}-${width}: switching views must reset scroll position`);
        await v1051Page.locator('.mobile-nav [data-view="food"]').click();
        await v1051Page.locator('#view-food').waitFor({ state: 'visible' });
        await v1051Page.goBack();
        await v1051Page.locator('#view-home-network').waitFor({ state: 'visible' });
      } else {
        await openNavView(v1051Page, 'home-network');
        await v1051Page.locator('#view-home-network').waitFor({ state: 'visible' });
      }

      // 2) P0 Home Sonos overview & P1 Philips Hue rooms + dimming
      await v1051Page.locator('#home-sonos-list [data-home-sonos-zone="media_player.kokken"]').filter({ hasText: 'Eftermiddag' }).waitFor({ timeout: 5000 });
      assert.equal(await v1051Page.locator('[data-home-sonos-toggle="media_player.kontor"]').isDisabled(), true, `${name}-${width}: read-only Kontor Sonos zone must be disabled`);
      await v1051Page.locator('#home-hue-rooms-list [data-hue-room="Stue"]').waitFor({ timeout: 5000 });
      assert.equal(await v1051Page.locator('[data-hue-action-entity="light.kokken_bord"]').isDisabled(), true, `${name}-${width}: non-allowlisted Hue light must be disabled`);
      await v1051Page.locator('[data-hue-action-entity="light.stue_sofa"]').click();
      await v1051Page.locator('[data-hue-action-entity="light.stue_sofa"]').filter({ hasText: 'Tænd' }).waitFor({ timeout: 5000 });
      assert.deepEqual(vState.haActions[0], { domain: 'light', service: 'turn_off', entityId: 'light.stue_sofa' });
      // Turn back on so dimming controls are exercised in Kiosk owner live panel
      await v1051Page.locator('[data-hue-action-entity="light.stue_sofa"]').click();
      await v1051Page.locator('[data-hue-action-entity="light.stue_sofa"]').filter({ hasText: 'Sluk' }).waitFor({ timeout: 5000 });
      await checkLayout(v1051Page, `${name}-${width}-v1051-home`);

      // 3) P0 Redesigned Kiosk Designer (KUX-01–06): legacy 2x2 banner, auto music focus + manual dismissal, 480x320, dropdowns, draft-only templates, dimming & device scopes
      if (width <= 390) {
        await openNavView(v1051Page, 'agents');
      } else {
        await openNavView(v1051Page, 'agents');
      }
      await v1051Page.locator('#view-agents').waitFor({ state: 'visible' });
      await v1051Page.locator('button[data-agents-tab="kiosk"]').click();
      await v1051Page.locator('#kiosk-firmware-banner[data-firmware-mode="legacy-2x2"]').waitFor({ timeout: 5000 });
      await v1051Page.locator('#kiosk-preview-frame[data-mode="music"][data-auto-focus="true"]').waitFor({ timeout: 5000 });
      await v1051Page.locator('#kiosk-preview-frame [data-quick-kind="transport"]').filter({ hasText: '5C 09:20' }).waitFor({ timeout: 5000 });
      await v1051Page.locator('#kiosk-preview-res-row [data-preview-res="480x320"]').click();
      await v1051Page.locator('#kiosk-preview-frame[data-resolution="480×320"]').waitFor({ timeout: 5000 });
      await checkLayout(v1051Page, `${name}-${width}-v1051-kiosk-music-480x320`);

      // Manual dismissal returns to overview and stays in overview
      await v1051Page.locator('#kiosk-preview-frame [data-preview-back-overview="true"]').click();
      await v1051Page.locator('#kiosk-preview-frame[data-mode="overview"]').waitFor({ timeout: 5000 });

      // On mobile, switch to Redigér felt; select Sonos tile -> verify real dropdown with Auto + Køkken
      await v1051Page.locator('#kiosk-preview-frame [data-preview-tile-id="w-sonos-1"]').click();
      if (width <= 390) {
        await v1051Page.locator('#kiosk-mobile-pane-switch [data-kiosk-mobile-pane="edit"]').click();
      }
      const sonosDropdown = v1051Page.locator('[data-inspector-sonos-select="w-sonos-1"]');
      await sonosDropdown.waitFor({ state: 'visible', timeout: 5000 });
      await sonosDropdown.locator('.kiosk-dropdown-trigger').click();
      await sonosDropdown.locator('[data-option-value=""]').click();
      await v1051Page.locator('#kiosk-draft-status').filter({ hasText: 'Ikke-gemte ændringer' }).waitFor({ timeout: 5000 });
      assert.equal(vState.savedLayouts.length, 0, `${name}-${width}: changing dropdown must keep draft without auto-POST`);
      await v1051Page.locator('#kiosk-layout-save-btn').click();
      await v1051Page.locator('#kiosk-draft-status').filter({ hasText: 'Layout gemt' }).waitFor({ timeout: 5000 });
      assert.equal(vState.savedLayouts[0]?.layout?.pages?.[0]?.widgets?.find(w => w.id === 'w-sonos-1')?.config?.entityId, '');

      // Owner live controls: Volume + (0.45) and Hue brightness + (80%)
      await v1051Page.locator('[data-sonos-vol-step="up"][data-sonos-entity="media_player.kokken"]').click();
      await v1051Page.locator('#kiosk-sonos-zones-list [data-sonos-zone="media_player.kokken"]').filter({ hasText: '45%' }).waitFor({ timeout: 5000 });
      await v1051Page.locator('[data-owner-home-dim="up"][data-owner-home-entity="light.stue_sofa"]').click();
      await v1051Page.locator('#kiosk-owner-home-list [data-owner-home-entity="light.stue_sofa"]').filter({ hasText: '80%' }).waitFor({ timeout: 5000 });

      // Area B: Categorized Component Library
      await v1051Page.locator('#kiosk-section-tabs [data-kiosk-section="components"]').click();
      await v1051Page.locator('[data-component-group="music"]').waitFor({ state: 'visible', timeout: 5000 });
      await v1051Page.locator('[data-component-group="smarthome"]').waitFor({ state: 'visible', timeout: 5000 });

      // Area C: Screens & Permissions — grant read:media on existing registered screen
      await v1051Page.locator('#kiosk-section-tabs [data-kiosk-section="screens"]').click();
      await v1051Page.locator('[data-kiosk-edit-scopes="dev-hallway"]').click();
      const mediaChk = v1051Page.locator('input[data-kiosk-device-scope="read:media"][data-kiosk-device-id="dev-hallway"]');
      assert.equal(await mediaChk.isChecked(), false);
      await mediaChk.check();
      await v1051Page.locator('[data-kiosk-save-scopes="dev-hallway"]').click();
      await v1051Page.locator('[data-kiosk-device-row="dev-hallway"]').filter({ hasText: 'Musik: aktiv (read:media)' }).waitFor({ timeout: 5000 });
      assert.equal(vState.scopeUpdates[0].includes('read:media'), true);

      // 4) P0 Deployment visibility (read-only, zero retry buttons)
      await v1051Page.locator('button[data-agents-tab="settings"]').click();
      await v1051Page.locator('#update-deployment-panel[data-deployment-status="awaiting-receipt"]').filter({ hasText: 'Godkendelse er ikke installation' }).waitFor({ timeout: 5000 });
      assert.equal(await v1051Page.locator('#update-deployment-panel button').count(), 0, `${name}-${width}: deployment panel must not render privileged retry buttons`);

      // 5) Logout clears Home Sonos, Hue rooms, Kiosk devices, and deployment panel
      await v1051Page.locator('button[data-agents-tab="security"]').click();
      await v1051Page.locator('#logout-settings').click();
      await v1051Page.locator('#login').waitFor({ state: 'visible', timeout: 5000 });
      const wipedCounts = await v1051Page.evaluate(() => ({
        homeSonos: document.getElementById('home-sonos-list')?.childElementCount || 0,
        homeHue: document.getElementById('home-hue-rooms-list')?.childElementCount || 0,
        kioskDevices: document.getElementById('kiosk-devices-list')?.childElementCount || 0,
        deployment: document.getElementById('update-deployment-panel')?.childElementCount || 0,
      }));
      assert.deepEqual(wipedCounts, { homeSonos: 0, homeHue: 0, kioskDevices: 0, deployment: 0 });
      assert.deepEqual(v1051ConsoleErrors, [], `${name}-${width} v10.5.1 console errors`);
      assert.deepEqual(v1051PageErrors, [], `${name}-${width} v10.5.1 page errors`);
      await v1051Ctx.close();

      // v10.6 A11–A14: AI-first Start overview, shared composer docking, desktop compact left sidebar,
      // mobile bottom nav + More sheet, request coalescing, stop banner, unknown count, and logout scrub.
      const v106Ctx = await browser.newContext({ viewport: { width, height: width <= 390 ? 780 : 900 }, serviceWorkers: 'block' });
      const v106Page = await v106Ctx.newPage();
      const v106PageErrors = [];
      v106Page.on('pageerror', err => v106PageErrors.push(String(err)));
      let startCalls = 0;
      let startMode = 'normal';
      await v106Page.route('**/*', async route => {
        if (new URL(route.request().url()).pathname !== '/api/assistant/start') return route.continue();
        startCalls += 1;
        const nowIso = new Date().toISOString();
        const futureIso = new Date(Date.now() + 20 * 60_000).toISOString();
        if (startMode === 'stopped') {
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'cache-control': 'private, no-store' },
            body: JSON.stringify({
              version: 1,
              day: '2026-12-30',
              generatedAt: nowIso,
              assistant: { state: 'stopped' },
              focus: { state: 'unavailable', cards: [], sources: { calendar: 'unavailable', weather: 'unknown', transit: 'unknown' }, href: '?view=home-network' },
              approvals: { state: 'unavailable', pending: null, href: '?view=home&attention=1' },
            }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'cache-control': 'private, no-store' },
          body: JSON.stringify({
            version: 1,
            day: '2026-12-30',
            generatedAt: nowIso,
            assistant: { state: 'not_stopped' },
            focus: {
              state: 'ready',
              cards: [
                { source: 'Opgave', title: 'Gennemgå indkøbsliste', reason: 'Fristen nærmer sig i eftermiddag.', priority: 'important', confidence: 'recorded', observedAt: nowIso, expiresAt: futureIso, href: '?view=home' },
                { source: 'Madplan', title: 'Aftensmad kl. 18', reason: 'Lasagne planlagt til husstanden.', priority: 'relevant', confidence: 'planned', observedAt: nowIso, expiresAt: futureIso, href: '?view=food&tab=meals' },
                { source: 'Vejr', title: 'Regn sidst på dagen', reason: 'Lokal observation viser byger kl. 16.', priority: 'information', confidence: 'observed', observedAt: nowIso, expiresAt: futureIso, href: '?view=home' },
                { source: 'Kalender', title: 'Skole-hjem i morgen', reason: 'Forbered spørgsmål i aften.', priority: 'information', confidence: 'recorded', observedAt: nowIso, expiresAt: futureIso, href: '?view=home' },
              ],
              sources: { calendar: 'ready', weather: 'observed' === 'observed' ? 'ready' : 'unknown', transit: 'unknown' },
              href: '?view=home-network',
            },
            approvals: { state: 'ready', pending: 2, href: '?view=home&attention=1' },
          }),
        });
      });

      await v106Page.goto(origin, { waitUntil: 'domcontentloaded' });
      await v106Page.locator('#token').fill(token);
      await v106Page.locator('#login-submit').click();
      await v106Page.locator('#view-start').waitFor({ state: 'visible', timeout: 8000 });
      await v106Page.locator('#start-focus-list article').first().waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(startCalls, 1, `${name}-${width} v10.6: opening Start must issue exactly 1 GET /api/assistant/start`);
      assert.equal(await v106Page.locator('#start-focus-list article').count(), 3, `${name}-${width} v10.6: first 3 priorities shown by default`);
      await v106Page.locator('#start-focus-more-btn').click();
      assert.equal(await v106Page.locator('#start-focus-list article').count(), 4, `${name}-${width} v10.6: expand reveals remaining priorities`);
      assert.equal((await v106Page.locator('#start-approvals-pill').textContent()).trim(), '2 afventer');
      await checkLayout(v106Page, `${name}-${width}-v106-start`);
      await v106Page.screenshot({ caret: 'initial', path: join(artifacts, `${name}-${width}-v106-start.png`), fullPage: true });

      // Suggestion chip prefills shared composer without auto-sending; draft survives Start -> Planlægning -> Start
      await v106Page.locator('#start-suggestion-chips button').first().click();
      const prefilledText = await v106Page.locator('#message').inputValue();
      assert.ok(prefilledText.length > 5, `${name}-${width} v10.6: chip prefills shared composer`);
      await openNavView(v106Page, 'home');
      await v106Page.locator('#view-home').waitFor({ state: 'visible' });
      assert.equal(await v106Page.locator('#message').inputValue(), prefilledText, `${name}-${width} v10.6: single shared composer preserves draft across navigation`);
      await checkLayout(v106Page, `${name}-${width}-v106-home`);

      // Mobile More sheet opens Beslutninger and closes cleanly on Escape
      if (width <= 390) {
        await v106Page.locator('#mobile-more-toggle').click();
        await v106Page.locator('#mobile-more-sheet').waitFor({ state: 'visible' });
        await v106Page.keyboard.press('Escape');
        await v106Page.locator('#mobile-more-sheet').waitFor({ state: 'hidden' });
        await v106Page.locator('#mobile-more-toggle').click();
        await v106Page.locator('#mobile-more-sheet a[data-view="home"][data-attention="1"]').click();
        await v106Page.locator('#view-home').waitFor({ state: 'visible' });
        assert.equal(await v106Page.locator('#approvals-panel').evaluate(el => el.open), true);
      }

      // Global stop + unknown approval count
      startMode = 'stopped';
      await openNavView(v106Page, 'start');
      await v106Page.locator('#start-stop-banner').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal((await v106Page.locator('#start-approvals-pill').textContent()).trim(), 'Ukendt antal');

      // Logout clears Start DOM completely
      if (width <= 390) {
        await v106Page.locator('#mobile-more-toggle').click();
        await v106Page.locator('#mobile-more-logout').click();
      } else {
        await v106Page.locator('#logout-sidebar').click();
      }
      await v106Page.locator('#login').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await v106Page.locator('#start-focus-list').evaluate(el => el.childElementCount), 0, `${name}-${width} v10.6: logout clears Start cards`);
      assert.deepEqual(v106PageErrors, [], `${name}-${width} v10.6 page errors`);
      await v106Ctx.close();
    }

    await browser.close();
    browser = null;
  }

  assert.deepEqual(await publicAssetHashes(), initialAssets, 'public assets unchanged during test');
  report.status = 'passed';
  await saveReport();
  console.log(JSON.stringify({ status: report.status, browsers: report.browsers, cases: report.cases.length }, null, 2));
} catch (error) {
  report.status = 'failed';
  report.failures.push(String(error?.stack || error));
  await saveReport();
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null) {
    const done = new Promise(r => server.once('exit', r));
    server.kill();
    await done;
  }
  await rm(dataDir, { recursive: true, force: true });
}
