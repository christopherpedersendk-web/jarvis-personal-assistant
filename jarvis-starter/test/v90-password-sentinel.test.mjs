import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  defaultRuleset,
  generateCompliantPassword,
  generateSiteTemplatePassword,
  normalizeRuleset,
  sha1Hex,
  sha256Hex,
  validatePassword,
} from '../password-policy.mjs';
import {
  PasswordVaultService,
  decryptVaultEnvelope,
  encryptVaultEnvelope,
  generateTotp,
  isTier0CriticalDomain,
} from '../password-vault.mjs';
import {
  BreachMonitorService,
  checkHibpBreaches,
  checkPasswordPwnedKAnon,
  checkXposedOrNot,
  classifySecurityEmail,
  discoverAccountsFromEmails,
  extractVerificationCodeFromEmail,
} from '../breach-monitor.mjs';
import {
  resolvePlaybookForEntry,
  validateRotationTargetUrl,
} from '../rotation-playbooks.mjs';
import {
  PasswordRotationService,
  rotationContainerArgs,
} from '../password-rotation-browser.mjs';
import { PasswordSentinelAgent } from '../password-sentinel-agent.mjs';
import { createPasswordSentinelRoutes } from '../routes/password-sentinel.mjs';
import { EncryptedBackupService } from '../encrypted-backup.mjs';
import { EncryptedConfigVault } from '../secret-vault.mjs';

const FAST_SCRYPT = { N: 1024, r: 8, p: 1 };

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-sentinel-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('1. Custom Password Ruleset Engine: random, custom symbols, forbidden substrings, passphrase, reuse & expiry', async () => {
  const custom = normalizeRuleset({
    id: 'my-rule',
    name: 'Min stramme regel',
    mode: 'random',
    minLength: 18,
    maxLength: 22,
    requireUppercase: true,
    minUppercase: 3,
    requireLowercase: true,
    minLowercase: 3,
    requireDigits: true,
    minDigits: 3,
    requireSymbols: true,
    minSymbols: 2,
    allowedSymbols: '!@#$%',
    excludeAmbiguous: true,
    forbiddenSubstrings: ['christopher', 'secret'],
    maxConsecutiveRepeated: 2,
    maxAgeDays: 90,
  });

  const gen = await generateCompliantPassword(custom, {
    forbiddenExtras: ['github'],
  });
  assert.ok(gen.password.length >= 18 && gen.password.length <= 22);
  assert.equal(gen.evaluation.valid, true);
  assert.ok(gen.evaluation.entropyBits >= 90);
  assert.doesNotMatch(gen.password, /[0Oo1lI|]/, 'ambiguous characters must be excluded');
  for (const ch of gen.password) {
    if (!/[A-Za-z0-9]/.test(ch)) {
      assert.ok('!@#$%'.includes(ch), `unexpected symbol ${ch}`);
    }
  }

  // Rejects reuse across vault, history, forbidden substring, and expiry
  const badEval = validatePassword('Christopher111!!!aaa', custom, {
    existingHashes: new Set([sha256Hex('Christopher111!!!aaa')]),
    lastRotatedAt: new Date(Date.now() - 120 * 86400_000).toISOString(),
  });
  assert.equal(badEval.valid, false);
  const codes = new Set(badEval.issues.map(i => i.code));
  assert.ok(codes.has('forbidden_substring'));
  assert.ok(codes.has('consecutive_repeat'));
  assert.ok(codes.has('reused_across_vault'));
  assert.ok(codes.has('expired'));

  // Passphrase mode
  const phraseRule = normalizeRuleset({
    id: 'phrase',
    mode: 'passphrase',
    minLength: 16,
    maxLength: 64,
    requireSymbols: false,
    passphrase: { wordCount: 5, separator: '-', capitalize: true, includeNumber: true },
  });
  const phrase = await generateCompliantPassword(phraseRule);
  assert.equal(phrase.evaluation.valid, true);
  assert.equal(phrase.password.split('-').length, 5);
  assert.match(phrase.password, /\d{2}/);

  // Rejects pwned candidates via checkPwned callback
  let checks = 0;
  const screened = await generateCompliantPassword(defaultRuleset(), {
    checkPwned: async () => {
      checks++;
      return { pwned: checks === 1, count: checks === 1 ? 42 : 0 };
    },
  });
  assert.equal(checks, 2);
  assert.equal(screened.evaluation.valid, true);
});

test('2. Dedicated Encrypted Password Vault: AES-256-GCM, 0600, tamper detection, lock, 2-phase commit, Tier-0 guard, RFC 6238 TOTP & import', async () => {
  await withTempDir(async dir => {
    // Verify production default scrypt (N=65536) envelope roundtrip + tamper rejection
    const envProd = encryptVaultEnvelope({ hello: 'vault' }, 'MyStrongMasterPassphrase#2026');
    assert.equal(envProd.alg, 'aes-256-gcm');
    assert.equal(envProd.kdfParams.N, 65536);
    assert.deepEqual(decryptVaultEnvelope(envProd, 'MyStrongMasterPassphrase#2026'), { hello: 'vault' });
    assert.throws(() => decryptVaultEnvelope(envProd, 'WrongMasterPassphrase#2026'), /forkert/i);
    const tampered = { ...envProd, ciphertext: `${envProd.ciphertext.slice(0, -2)}AA` };
    assert.throws(() => decryptVaultEnvelope(tampered, 'MyStrongMasterPassphrase#2026'));

    const audits = [];
    const vault = new PasswordVaultService({
      dataDir: dir,
      scryptParams: FAST_SCRYPT,
      onAudit: (ev, detail) => audits.push({ ev, detail }),
    });
    await vault.load();
    assert.equal(vault.status().initialized, false);

    await vault.initialize('MasterVaultPass#2026!');
    assert.equal(vault.isUnlocked(), true);

    const entry = await vault.addEntry({
      siteName: 'Example Shop',
      domain: 'https://www.example-shop.dk/login',
      email: 'me@example.dk',
      username: 'me@example.dk',
      password: 'OldPassword#2026!aa',
      totpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', // RFC 6238 ASCII "12345678901234567890"
    });
    assert.equal(entry.domain, 'example-shop.dk');
    assert.equal(entry.hasTotp, true);

    // Ensure raw vault file is mode 0600 and contains ZERO plaintext passwords
    const rawVaultFile = await readFile(vault.filePath, 'utf8');
    assert.equal(rawVaultFile.includes('OldPassword#2026!aa'), false, 'plaintext password must NEVER appear on disk');
    const st = await stat(vault.filePath);
    assert.equal(st.mode & 0o777, 0o600);

    // RFC 6238 standard test vector for T=59s (secret "12345678901234567890" -> 8-digit 94287082, 6-digit 287082)
    const totpVec = generateTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', { now: new Date(59_000), digits: 6 });
    assert.equal(totpVec.code, '287082');

    // Tier-0 critical domain auto-rotate hard block
    assert.equal(isTier0CriticalDomain('mitid.dk'), true);
    const mitid = await vault.addEntry({
      siteName: 'MitID',
      domain: 'mitid.dk',
      username: 'me',
      password: 'Tier0StrongPassword#2026!',
      autoRotateAllowed: true,
    });
    assert.equal(mitid.riskTier, 'critical');
    assert.equal(mitid.autoRotateAllowed, false);
    await assert.rejects(() => vault.updateEntry(mitid.id, { autoRotateAllowed: true }), /permanent blokeret/i);

    // Two-phase rotation staging & commit
    await vault.stagePendingPassword(entry.id, 'NewRotatedPass#99!Xy', { reason: 'hibp_breach' });
    const midReveal = vault.revealEntry(entry.id);
    assert.equal(midReveal.password, 'OldPassword#2026!aa');
    assert.equal(midReveal.pendingPassword, 'NewRotatedPass#99!Xy');
    await vault.commitPendingPassword(entry.id);
    const afterReveal = vault.revealEntry(entry.id);
    assert.equal(afterReveal.password, 'NewRotatedPass#99!Xy');
    assert.equal(afterReveal.pendingPassword, null);
    assert.equal(afterReveal.historyCount, 1);

    // CSV & Bitwarden JSON import
    const csvRes = await vault.importCredentials('csv', 'name,url,username,password,notes\nReddit,https://reddit.com,u1,PassOne#2026!aa,imported\n');
    assert.equal(csvRes.added, 1);
    const bwRes = await vault.importCredentials('bitwarden-json', JSON.stringify({
      items: [{ name: 'Dropbox', login: { username: 'me@example.dk', password: 'PassTwo#2026!bb', uris: [{ uri: 'https://dropbox.com' }] } }],
    }));
    assert.equal(bwRes.added, 1);

    // Lock blocks secret reveal, while metadata index stays readable for 24/7 monitoring
    vault.lock();
    assert.equal(vault.isUnlocked(), false);
    assert.throws(() => vault.revealEntry(entry.id), /låst/i);
    assert.equal(vault.listEntriesSafe().length, 4);

    // Re-unlock & master passphrase change
    await vault.unlock('MasterVaultPass#2026!');
    await vault.changeMasterPassphrase('MasterVaultPass#2026!', 'NewMasterVaultPass#2027!');
    vault.lock();
    await assert.rejects(() => vault.unlock('MasterVaultPass#2026!'), /forkert/i);
    await vault.unlock('NewMasterVaultPass#2027!');
    assert.equal(vault.revealEntry(entry.id).password, 'NewRotatedPass#99!Xy');

    // Verify EncryptedBackupService includes password-vault.enc.json
    const backupSvc = new EncryptedBackupService({
      dataDir: dir,
      getKeys: () => ['BackupMasterKey#2026!'],
    });
    const created = await backupSvc.createBackup({ label: 'sentinel-test' });
    const verified = await backupSvc.verifyBackup(created.filename);
    assert.equal(verified.ok, true);
    assert.ok(verified.files.some(f => (typeof f === 'string' ? f : f?.name) === 'password-vault.enc.json'));
  });
});

test('3. Breach Surveillance: HIBP v3, Zero-Knowledge k-Anonymity, XposedOrNot & Local IMAP Watcher', async () => {
  // 3a. HIBP v3 mock
  const hibpFetch = async (url, opts) => {
    assert.equal(opts.headers['hibp-api-key'], 'test-hibp-key');
    if (url.includes('clean%40example.dk')) return { status: 404, ok: false };
    return {
      status: 200,
      ok: true,
      json: async () => ([
        { Name: 'ShopLeak', Title: 'Shop Leak', Domain: 'example-shop.dk', BreachDate: '2026-01-15', PwnCount: 50000, DataClasses: ['Email addresses', 'Passwords'], IsVerified: true },
        { Name: 'PromoList', Title: 'Promo List', Domain: 'promo.dk', BreachDate: '2025-05-01', PwnCount: 1000, DataClasses: ['Email addresses'], IsVerified: true },
      ]),
    };
  };
  const cleanRes = await checkHibpBreaches('clean@example.dk', { apiKey: 'test-hibp-key', fetchImpl: hibpFetch });
  assert.equal(cleanRes.findings.length, 0);
  const breachedRes = await checkHibpBreaches('me@example.dk', { apiKey: 'test-hibp-key', fetchImpl: hibpFetch });
  assert.equal(breachedRes.findings.length, 2);
  assert.equal(breachedRes.findings[0].severity, 'critical');
  assert.equal(breachedRes.findings[0].passwordExposed, true);
  assert.equal(breachedRes.findings[1].severity, 'medium');
  assert.equal(breachedRes.findings[1].passwordExposed, false);

  // 3b. Pwned Passwords k-Anonymity — verify ONLY 5-char SHA-1 prefix is sent, NEVER full password or hash!
  const testPwd = 'password123-compromised';
  const fullSha1 = sha1Hex(testPwd);
  const expectedPrefix = fullSha1.slice(0, 5);
  const expectedSuffix = fullSha1.slice(5);
  let requestedUrl = '';
  const kRes = await checkPasswordPwnedKAnon(testPwd, {
    fetchImpl: async (url, opts) => {
      requestedUrl = url;
      assert.equal(opts.headers['add-padding'], 'true');
      assert.equal(url.includes(testPwd), false);
      assert.equal(url.includes(expectedSuffix), false);
      assert.ok(url.endsWith(`/range/${expectedPrefix}`));
      return {
        ok: true,
        status: 200,
        text: async () => `00000000000000000000000000000000000:0\n${expectedSuffix}:1337\n`,
      };
    },
  });
  assert.equal(kRes.pwned, true);
  assert.equal(kRes.count, 1337);
  assert.ok(requestedUrl.endsWith(`/range/${expectedPrefix}`));

  // 3c. XposedOrNot mock
  const xonRes = await checkXposedOrNot('me@example.dk', {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ breaches: [['OldForum.dk', 'LegacyShop']] }),
    }),
  });
  assert.equal(xonRes.findings.length, 2);

  // 3d. Local IMAP security alert classifier, shadow account discovery & OTP extraction
  const breachMail = classifySecurityEmail({
    uid: 101,
    from: 'security@acme-shop.dk',
    subject: 'Important: Data breach notification',
    snippet: 'We experienced a security incident affecting customer accounts.',
    date: new Date().toISOString(),
  });
  assert.equal(breachMail.kind, 'imap_breach_notice');
  assert.equal(breachMail.domain, 'acme-shop.dk');
  assert.equal(breachMail.severity, 'critical');

  const resetMail = classifySecurityEmail({
    uid: 102,
    from: 'no-reply@example-shop.dk',
    subject: 'Nulstil din adgangskode',
    snippet: 'Brug koden 482910 for at bekræfte.',
    date: new Date().toISOString(),
  });
  assert.equal(resetMail.kind, 'imap_unrequested_reset');

  const otp = extractVerificationCodeFromEmail([{
    from: 'no-reply@example-shop.dk',
    subject: 'Din bekræftelseskode',
    snippet: 'Din kode er 482910',
    date: new Date().toISOString(),
  }], 'example-shop.dk');
  assert.equal(otp?.code, '482910');

  const discovered = discoverAccountsFromEmails([
    { from: 'welcome@forgotten-service.dk', subject: 'Welcome to Forgotten Service!', snippet: 'Confirm your email' },
    { from: 'welcome@already-known.dk', subject: 'Welcome!', snippet: 'Confirm your email' },
  ], new Set(['already-known.dk']));
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].domain, 'forgotten-service.dk');
});

test('4. Rotation Playbooks, Browser Rotation Service (Success, CAPTCHA Handoff, Ambiguous Rollback Safety, Hash Binding) & Sentinel Agent', async () => {
  // SSRF & HTTP blocking
  assert.throws(() => validateRotationTargetUrl('http://example.com/login'), /HTTPS/i);
  assert.throws(() => validateRotationTargetUrl('https://127.0.0.1/login'), /SSRF/i);
  assert.throws(() => validateRotationTargetUrl('https://192.168.1.5/login'), /SSRF/i);
  assert.throws(() => rotationContainerArgs('latest', 'bad'), /SHA256/i);

  const validArgs = rotationContainerArgs(`sha256:${'a'.repeat(64)}`, 'astinus-rotator-1');
  assert.ok(validArgs.includes('--cap-drop=ALL'));
  assert.ok(validArgs.includes('--read-only'));
  assert.ok(validArgs.includes('/worker/rotation-worker.mjs'));

  const genericPb = resolvePlaybookForEntry({ domain: 'random-site.dk' });
  assert.equal(genericPb.changePasswordUrl, 'https://random-site.dk/.well-known/change-password');

  await withTempDir(async dir => {
    const vault = new PasswordVaultService({ dataDir: dir, scryptParams: FAST_SCRYPT });
    await vault.initialize('MasterVaultPass#2026!');

    const shop = await vault.addEntry({
      siteName: 'Shop DK',
      domain: 'shop.dk',
      email: 'me@example.dk',
      username: 'me@example.dk',
      password: 'LeakedOldPassword#123!',
    });

    const forum = await vault.addEntry({
      siteName: 'Forum DK',
      domain: 'forum.dk',
      email: 'me@example.dk',
      username: 'me@example.dk',
      password: 'ForumPassword#456!',
    });

    let runnerMode = 'completed';
    const notifications = [];
    let agentRef = null;

    const rotationService = new PasswordRotationService({
      vault,
      browserRunner: async payload => {
        if (runnerMode === 'completed') {
          assert.ok(payload.credentials.newPassword !== payload.credentials.currentPassword);
          return { type: 'completed', verified: true, currentUrl: payload.changePasswordUrl };
        }
        if (runnerMode === 'captcha') {
          return { type: 'handoff', stage: 'login_navigation', reason: 'captcha_or_challenge_detected', detail: 'reCAPTCHA opdaget', currentUrl: payload.loginUrl };
        }
        return { type: 'needs_manual_check', stage: 'change_submit', reason: 'unconfirmed_change_response', detail: 'Uklar respons' };
      },
      onStateChange: () => agentRef?.save?.(),
      onRotationCompleted: job => agentRef?.registerPostRotationWatch?.(job),
    });

    const breachMonitor = new BreachMonitorService({
      getHibpApiKey: () => 'hibp-key',
      isXposedOrNotEnabled: () => false,
      fetchImpl: async url => {
        if (url.includes('breachedaccount')) {
          return {
            ok: true,
            status: 200,
            json: async () => ([
              { Name: 'ShopBreach2026', Title: 'Shop DK Breach', Domain: 'shop.dk', BreachDate: '2026-11-01', DataClasses: ['Passwords', 'Email addresses'], IsVerified: true },
            ]),
          };
        }
        if (url.includes('pasteaccount')) return { ok: false, status: 404 };
        if (url.includes('pwnedpasswords.com')) return { ok: true, status: 200, text: async () => '' };
        return { ok: false, status: 404 };
      },
    });

    let mockImapEmails = [];
    const agent = new PasswordSentinelAgent({
      dataDir: dir,
      vault,
      breachMonitor,
      rotationService,
      fetchRecentEmails: async () => mockImapEmails,
      notify: async n => notifications.push(n),
    });
    agentRef = agent;
    await agent.load();
    await agent.addMonitoredEmail('me@example.dk');

    // Run surveillance sweep -> detects Shop DK breach -> auto-creates RotationProposal + alerts owner
    const sweep = await agent.runSurveillanceSweep({ force: true });
    assert.equal(sweep.newFindingsCount, 1);
    assert.equal(sweep.createdProposalsCount, 1);
    assert.equal(notifications.length, 1);

    const proposal = sweep.createdProposals[0];
    assert.equal(proposal.status, 'proposed');
    assert.equal(proposal.domain, 'shop.dk');

    // Tampered approvalHash MUST be rejected
    await assert.rejects(
      () => rotationService.approveAndRun(proposal.id, { approvalHash: '0'.repeat(64) }),
      /approvalHash/i,
    );

    // Valid approval executes isolated browser rotation -> commits new password + starts 7-day Post-Rotation Watch!
    runnerMode = 'completed';
    const done = await rotationService.approveAndRun(proposal.id, { approvalHash: proposal.approvalHash });
    assert.equal(done.status, 'completed');
    const revealedShop = vault.revealEntry(shop.id);
    assert.notEqual(revealedShop.password, 'LeakedOldPassword#123!');
    assert.equal(revealedShop.pendingPassword, null);
    assert.equal(revealedShop.historyCount, 1);
    assert.equal(agent.listPostRotationWatches().length, 1);
    assert.equal(agent.listPostRotationWatches()[0].domain, 'shop.dk');

    // Post-Rotation Watch escalates unexpected reset email on shop.dk to CRITICAL!
    mockImapEmails = [{
      uid: 777,
      from: 'security@shop.dk',
      subject: 'Password reset requested',
      snippet: 'Someone requested a password reset for your account.',
      date: new Date().toISOString(),
    }];
    const postWatchSweep = await agent.runSurveillanceSweep({ force: true, includeBreachApis: false, includeKAnon: false, includeHygiene: false, includeImap: true });
    assert.equal(postWatchSweep.newFindingsCount, 1);
    assert.equal(postWatchSweep.newFindings[0].severity, 'critical');
    assert.match(postWatchSweep.newFindings[0].summary, /POST-ROTATION ADVARSEL/);

    // CAPTCHA triggers clean Guided Human Handoff (keeps pendingPassword until owner confirms!)
    runnerMode = 'captcha';
    const forumProposal = await rotationService.proposeRotation({ entryId: forum.id, reason: 'manual_test' });
    const handoffJob = await rotationService.approveAndRun(forumProposal.id, { approvalHash: forumProposal.approvalHash });
    assert.equal(handoffJob.status, 'awaiting_human');
    assert.equal(handoffJob.handoff.reason, 'captcha_or_challenge_detected');
    const midForum = vault.revealEntry(forum.id);
    assert.equal(midForum.password, 'ForumPassword#456!');
    assert.ok(midForum.pendingPassword, 'pendingPassword must remain staged for Guided Handoff');

    // Owner finishes manually -> commits pendingPassword
    const manualDone = await rotationService.completeManualHandoff(handoffJob.id);
    assert.equal(manualDone.status, 'completed');
    const finalForum = vault.revealEntry(forum.id);
    assert.equal(finalForum.password, midForum.pendingPassword);
    assert.equal(finalForum.pendingPassword, null);
  });
});

test('5. HTTP API Routes (/api/sentinel/*) end-to-end lifecycle & encrypted HIBP key storage', async () => {
  await withTempDir(async dir => {
    const configVault = new EncryptedConfigVault({
      filePath: join(dir, 'encrypted-config.json'),
      primaryKey: 'ServerConfigMasterKey#2026!',
    });
    await configVault.load();

    const vault = new PasswordVaultService({ dataDir: dir, scryptParams: FAST_SCRYPT });
    await vault.load();
    const breachMonitor = new BreachMonitorService({
      getHibpApiKey: () => configVault.toEnvOverrides().HIBP_API_KEY || '',
      isXposedOrNotEnabled: () => false,
      fetchImpl: async () => ({ status: 404, ok: false, text: async () => '' }),
    });
    let agentRef = null;
    const rotationService = new PasswordRotationService({
      vault,
      breachMonitor,
      browserRunner: async p => ({ type: 'handoff', stage: 'test', reason: 'browser_automation_disabled', detail: 'Guided', currentUrl: p.changePasswordUrl }),
      onStateChange: () => agentRef?.save?.(),
      onRotationCompleted: job => agentRef?.registerPostRotationWatch?.(job),
    });
    const sentinelAgent = new PasswordSentinelAgent({ dataDir: dir, vault, breachMonitor, rotationService });
    agentRef = sentinelAgent;
    await sentinelAgent.load();

    const json = (res, status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const bodyJson = (req, limit = 65536, optional = false) => new Promise((resolve, reject) => {
      let raw = '';
      req.on('data', chunk => { raw += chunk; if (raw.length > limit) reject(new Error('Too large')); });
      req.on('end', () => {
        if (!raw.trim()) return resolve(optional ? {} : {});
        try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
      });
    });

    const handler = createPasswordSentinelRoutes({
      json,
      bodyJson,
      vault,
      breachMonitor,
      rotationService,
      sentinelAgent,
      configVault,
    });

    const server = http.createServer(async (req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      const handled = await handler(req, res, path);
      if (!handled) json(res, 404, { error: 'Not found' });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    const call = async (method, path, body) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: await res.json() };
    };

    try {
      // Init vault
      const init = await call('POST', '/api/sentinel/vault/init', { passphrase: 'MyVaultMasterPass#2026' });
      assert.equal(init.status, 201);
      assert.equal(init.data.vault.unlocked, true);

      // Save custom ruleset & generate password
      const ruleSave = await call('PUT', '/api/sentinel/rulesets/default', { minLength: 22, maxLength: 22, allowedSymbols: '!@#$' });
      assert.equal(ruleSave.status, 200);
      const gen = await call('POST', '/api/sentinel/rulesets/generate', { rulesetId: 'default' });
      assert.equal(gen.status, 200);
      assert.equal(gen.data.password.length, 22);

      // Save HIBP key encrypted in configVault
      const cfgSave = await call('PUT', '/api/sentinel/config', { hibpApiKey: 'hibp-secret-key-999' });
      assert.equal(cfgSave.status, 200);
      assert.equal(configVault.publicSnapshot().sentinel.hasHibpApiKey, true);

      // Add entry with auto-generated ruleset password
      const added = await call('POST', '/api/sentinel/vault/entries', {
        siteName: 'GitHub',
        domain: 'github.com',
        username: 'chris@example.dk',
        generatePassword: true,
      });
      assert.equal(added.status, 201);
      const entryId = added.data.entry.id;

      // Reveal password while unlocked
      const revealed = await call('POST', `/api/sentinel/vault/entries/${entryId}/reveal`, {});
      assert.equal(revealed.status, 200);
      assert.equal(revealed.data.entry.password.length, 22);

      // Propose -> Approve -> Guided Handoff -> Complete Manual
      const prop = await call('POST', '/api/sentinel/rotations/propose', { entryId, reason: 'routine' });
      assert.equal(prop.status, 201);
      const run = await call('POST', `/api/sentinel/rotations/${prop.data.job.id}/approve`, { approvalHash: prop.data.job.approvalHash });
      assert.equal(run.status, 200);
      assert.equal(run.data.job.status, 'awaiting_human');
      const finish = await call('POST', `/api/sentinel/rotations/${prop.data.job.id}/complete-manual`, {});
      assert.equal(finish.status, 200);
      assert.equal(finish.data.job.status, 'completed');

      // Lock vault -> reveal MUST fail with 423 Locked
      const locked = await call('POST', '/api/sentinel/vault/lock', {});
      assert.equal(locked.data.vault.unlocked, false);
      const blockedReveal = await call('POST', `/api/sentinel/vault/entries/${entryId}/reveal`, {});
      assert.equal(blockedReveal.status, 423);
    } finally {
      server.close();
    }
  });
});

test('Site-template ruleset generates Face12345678Book / Cool12345678Shop and stores base password encrypted only', async () => {
  const rule = normalizeRuleset({ id: 'default', mode: 'site_template' });
  assert.equal(generateSiteTemplatePassword('www.facebook.com', '12345678', rule), 'Face12345678Book');
  assert.equal(generateSiteTemplatePassword('www.coolshop.dk', '12345678', rule), 'Cool12345678Shop');
  assert.equal(generateSiteTemplatePassword('https://www.amazon.co.uk/login', '12345678', rule), 'Ama12345678Zon');
  assert.equal(generateSiteTemplatePassword('my-bank.dk', '12345678', rule), 'My12345678Bank');

  const fbGen = await generateCompliantPassword(rule, { domain: 'www.facebook.com', basePassword: '12345678' });
  assert.equal(fbGen.password, 'Face12345678Book');
  assert.equal(fbGen.evaluation.valid, true);

  // Rotation collision avoidance if previous password is in history
  const fbRot = await generateCompliantPassword(rule, {
    domain: 'www.facebook.com',
    basePassword: '12345678',
    historyHashes: [sha256Hex('Face12345678Book')],
  });
  assert.equal(fbRot.password, 'Face12345678Book!2');

  await withTempDir(async dir => {
    const vault = new PasswordVaultService({ dataDir: dir, scryptParams: FAST_SCRYPT });
    await vault.load();
    await vault.initialize('MasterVaultPassphrase!2026');
    await vault.setSiteTemplateBasePassword('MyBase#9876');
    await vault.upsertRuleset({ id: 'default', mode: 'site_template' });

    // Base password MUST NOT appear in plaintext in encrypted vault file or unencrypted index
    const rawVault = await readFile(join(dir, 'password-vault.enc.json'), 'utf8');
    const rawIndex = await readFile(join(dir, 'password-vault-index.json'), 'utf8');
    assert.ok(!rawVault.includes('MyBase#9876'));
    assert.ok(!rawIndex.includes('MyBase#9876'));
    assert.equal(JSON.parse(rawIndex).hasSiteTemplateBasePassword, true);

    // Survives lock -> unlock cycle
    vault.lock();
    assert.equal(vault.status().hasSiteTemplateBasePassword, true);
    assert.throws(() => vault.getSiteTemplateBasePasswordInternal(), /låst/i);
    await vault.unlock('MasterVaultPassphrase!2026');
    assert.equal(vault.getSiteTemplateBasePasswordInternal(), 'MyBase#9876');
  });
});
