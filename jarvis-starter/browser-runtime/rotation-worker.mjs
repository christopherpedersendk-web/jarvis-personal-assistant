// Runs inside an ephemeral, non-root, read-only Docker Playwright container for owner-approved password rotation.
// Strict invariants:
//   - Credentials arrive ONLY on stdin and are NEVER printed to stdout/stderr or included in error messages.
//   - All network requests are validated against the job's explicit HTTPS origin allowlist (private/LAN IPs blocked).
//   - WebSockets, downloads, popups, and dialogs are blocked.
//   - NEVER bypasses CAPTCHAs, Turnstile, Passkeys, MitID, or SMS-2FA: detects blockers and exits with a clean 'handoff'.

import { chromium } from 'playwright';
import { createInterface } from 'node:readline';

const PRIVATE_OR_LOCAL_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|\[?fe80:|\[?fc|\[?fd|172\.(?:1[6-9]|2\d|3[01])\.)/i;

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);

const lines = createInterface({ input: process.stdin });
let resolveStart;
let resolveOtp = null;
const started = new Promise(resolve => { resolveStart = resolve; });

lines.on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'start' && resolveStart) {
    const fn = resolveStart;
    resolveStart = null;
    fn(msg);
  } else if (msg.type === 'otp_response' && resolveOtp) {
    const fn = resolveOtp;
    resolveOtp = null;
    fn(msg);
  }
});

function isAllowedRequestUrl(rawUrl, allowedHosts) {
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return false; }
  if (parsed.protocol !== 'https:') return false;
  if (PRIVATE_OR_LOCAL_RE.test(parsed.hostname) || parsed.hostname.endsWith('.local') || parsed.hostname.endsWith('.internal')) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return allowedHosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`));
}

async function detectBlocker(page, blockerSelectors = [], blockerTextPatterns = []) {
  for (const selector of blockerSelectors) {
    const count = await page.locator(selector).count().catch(() => 0);
    if (count > 0) {
      return { blocked: true, reason: 'captcha_or_challenge_detected', detail: `Blocker element matched (${selector})` };
    }
  }
  const bodyText = (await page.evaluate(() => (document.body?.innerText || '').slice(0, 6000)).catch(() => '')).toLowerCase();
  for (const pattern of blockerTextPatterns) {
    if (pattern && bodyText.includes(String(pattern).toLowerCase())) {
      return { blocked: true, reason: 'captcha_or_mfa_detected', detail: `Blocker prompt detected (${pattern})` };
    }
  }
  return { blocked: false };
}

async function findVisibleLocator(page, selectorList) {
  if (!selectorList) return null;
  const parts = String(selectorList).split(',').map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    const loc = page.locator(part).first();
    const visible = await loc.isVisible({ timeout: 1500 }).catch(() => false);
    if (visible) return loc;
  }
  return null;
}

const job = await started;
const allowedOrigins = Array.isArray(job.allowedOrigins) ? job.allowedOrigins : [];
const allowedHosts = [...new Set(allowedOrigins.map(o => {
  try { return new URL(o).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}).filter(Boolean))];

let browser;
let stage = 'launch';
let blockedRequests = 0;

try {
  if (!allowedHosts.length || !job.loginUrl || !job.changePasswordUrl) {
    throw new Error('Missing approved job origins or URLs');
  }
  browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  stage = 'context';
  const context = await browser.newContext({
    serviceWorkers: 'block',
    acceptDownloads: false,
    permissions: [],
    javaScriptEnabled: true,
    viewport: { width: 1280, height: 800 },
  });
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const req = route.request();
    const resourceType = req.resourceType();
    if (!['document', 'script', 'stylesheet', 'xhr', 'fetch', 'font', 'image'].includes(resourceType)) {
      blockedRequests++;
      return route.abort();
    }
    if (!isAllowedRequestUrl(req.url(), allowedHosts)) {
      blockedRequests++;
      return route.abort();
    }
    return route.continue();
  });

  const page = await context.newPage();
  context.on('page', popup => { if (popup !== page) popup.close().catch(() => {}); });
  page.on('dialog', dialog => dialog.dismiss().catch(() => {}));

  // Step 1: Navigate to login page
  stage = 'login_navigation';
  await page.goto(job.loginUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});

  const loginBlocker = await detectBlocker(page, job.blockerSelectors, job.blockerTextPatterns);
  if (loginBlocker.blocked) {
    send({ type: 'handoff', stage, reason: loginBlocker.reason, detail: loginBlocker.detail, currentUrl: page.url(), blockedRequests });
    process.exitCode = 0;
  } else {
    // Step 2: Fill login form if present
    stage = 'login_submit';
    const userInput = await findVisibleLocator(page, job.selectors?.username);
    const passInput = await findVisibleLocator(page, job.selectors?.currentPassword);
    const submitBtn = await findVisibleLocator(page, job.selectors?.loginSubmit);

    if (userInput && job.credentials?.username) {
      await userInput.fill(job.credentials.username);
    }
    if (passInput && job.credentials?.currentPassword) {
      await passInput.fill(job.credentials.currentPassword);
    }
    if (submitBtn && (userInput || passInput)) {
      await submitBtn.click();
      await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
    }

    // Step 2b: Handle TOTP or owner-approved Email OTP if prompted
    const totpInput = await findVisibleLocator(page, job.selectors?.totpInput);
    if (totpInput) {
      let otpCode = job.credentials?.totpCode || '';
      if (!otpCode && job.allowEmailOtp) {
        send({ type: 'request_email_otp', domain: job.domain });
        const otpReply = await Promise.race([
          new Promise(resolve => { resolveOtp = resolve; }),
          new Promise(resolve => setTimeout(() => resolve({ ok: false }), 65_000)),
        ]);
        if (otpReply?.ok && otpReply.code) otpCode = String(otpReply.code);
      }
      if (!otpCode) {
        send({ type: 'handoff', stage: 'mfa_required', reason: 'mfa_code_required', detail: '2FA/OTP-kode kræves for at logge ind.', currentUrl: page.url(), blockedRequests });
        process.exitCode = 0;
      } else {
        await totpInput.fill(otpCode);
        const otpSubmit = await findVisibleLocator(page, job.selectors?.loginSubmit);
        if (otpSubmit) {
          await otpSubmit.click();
          await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        }
      }
    }

    if (process.exitCode === undefined) {
      const postLoginBlocker = await detectBlocker(page, job.blockerSelectors, job.blockerTextPatterns);
      if (postLoginBlocker.blocked) {
        send({ type: 'handoff', stage: 'post_login', reason: postLoginBlocker.reason, detail: postLoginBlocker.detail, currentUrl: page.url(), blockedRequests });
      } else {
        // Step 3: Navigate to change-password URL (supports /.well-known/change-password redirect)
        stage = 'change_navigation';
        await page.goto(job.changePasswordUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});

        const changeBlocker = await detectBlocker(page, job.blockerSelectors, job.blockerTextPatterns);
        if (changeBlocker.blocked) {
          send({ type: 'handoff', stage, reason: changeBlocker.reason, detail: changeBlocker.detail, currentUrl: page.url(), blockedRequests });
        } else {
          stage = 'change_form';
          const currentPwdField = await findVisibleLocator(page, job.selectors?.currentPassword);
          const newPwdField = await findVisibleLocator(page, job.selectors?.newPassword);
          const confirmPwdField = await findVisibleLocator(page, job.selectors?.confirmPassword);
          const changeBtn = await findVisibleLocator(page, job.selectors?.changeSubmit);

          if (!newPwdField || !changeBtn) {
            send({
              type: 'handoff',
              stage,
              reason: 'change_form_not_found',
              detail: 'Kunne ikke finde et standard kodeordsskifte-felt på siden. Fuldfør via guidet overdragelse.',
              currentUrl: page.url(),
              blockedRequests,
            });
          } else if (job.dryRun) {
            send({
              type: 'dry_run_ok',
              stage,
              currentUrl: page.url(),
              foundCurrentField: Boolean(currentPwdField),
              foundNewField: Boolean(newPwdField),
              foundConfirmField: Boolean(confirmPwdField),
              blockedRequests,
            });
          } else {
            if (currentPwdField && job.credentials?.currentPassword) {
              await currentPwdField.fill(job.credentials.currentPassword);
            }
            await newPwdField.fill(job.credentials.newPassword);
            if (confirmPwdField) {
              await confirmPwdField.fill(job.credentials.newPassword);
            }
            stage = 'change_submit';
            await changeBtn.click();
            await page.waitForLoadState('networkidle', { timeout: 7000 }).catch(() => {});

            const bodyText = (await page.evaluate(() => (document.body?.innerText || '').slice(0, 6000)).catch(() => '')).toLowerCase();
            const patterns = Array.isArray(job.successTextPatterns) ? job.successTextPatterns : [];
            const verified = patterns.some(p => p && bodyText.includes(String(p).toLowerCase()));

            if (verified) {
              send({ type: 'completed', verified: true, currentUrl: page.url(), blockedRequests });
            } else {
              send({
                type: 'needs_manual_check',
                stage,
                reason: 'unconfirmed_change_response',
                detail: 'Formularen blev indsendt, men sidens bekræftelse kunne ikke verificeres entydigt. Begge adgangskoder er gemt sikkert i boksen.',
                currentUrl: page.url(),
                blockedRequests,
              });
            }
          }
        }
      }
    }
  }
} catch {
  // Never leak raw Playwright error text that might echo form values
  send({ type: 'error', stage, reason: 'rotation_worker_failed', blockedRequests });
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  lines.close();
  process.stdin.destroy();
}
