// Host-side Password Rotation Orchestrator & Guided Human Handoff Engine for ASTINUS Password Sentinel.
// - Hash-bound one-use RotationProposals (bound to entryId + domain + newPasswordHash + expiresAt).
// - Crash-safe two-phase vault staging (pendingPassword persisted to disk BEFORE browser submission).
// - Ephemeral hardened Docker Playwright container (--cap-drop=ALL, --read-only, seccomp, strict origin allowlist).
// - Hard-blocks Tier-0 critical accounts from unattended auto-rotation.
// - Seamless Guided Human Handoff whenever CAPTCHA, Passkey, SMS-2FA, MitID, or non-standard UI is encountered.

import { spawn } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  extractForbiddenContextTokens,
  generateCompliantPassword,
  sha256Hex,
} from './password-policy.mjs';
import {
  generateTotp,
  isTier0CriticalDomain,
} from './password-vault.mjs';
import {
  normalizeCustomPlaybook,
  resolvePlaybookForEntry,
} from './rotation-playbooks.mjs';
import { dockerProcessEnvironment, localDockerEndpoint, runBoundedProcess } from './subprocess-safety.mjs';

const PROPOSAL_TTL_MS = 60 * 60_000; // 1 hour approval window
const MAX_ROTATION_JOBS = 120;

export function rotationContainerArgs(image, name) {
  if (!/^sha256:[a-f0-9]{64}$/.test(String(image || ''))) {
    throw Object.assign(new Error('Browser-rotation kræver et lokalt browser-image med præcist SHA256-ID (JARVIS_BROWSER_IMAGE).'), { status: 503 });
  }
  return [
    'run', '--rm', '--init', '--pull=never',
    '--name', name,
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--security-opt=seccomp=${fileURLToPath(new URL('./browser-runtime/seccomp.json', import.meta.url))}`,
    '--user=1000:1000',
    '--pids-limit=128',
    '--memory=768m',
    '--cpus=1',
    '--shm-size=128m',
    '--ipc=private',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=128m',
    '--entrypoint', 'node',
    '-i',
    image,
    '/worker/rotation-worker.mjs',
  ];
}

export function createDockerRotationRunner({ env = process.env } = {}) {
  return async function runRotationInDocker(payload, { signal, fetchEmailOtp = null } = {}) {
    if (env.JARVIS_PASSWORD_ROTATION_BROWSER !== 'yes') {
      return {
        type: 'handoff',
        stage: 'browser_disabled',
        reason: 'browser_automation_disabled',
        detail: 'Automatisk browser-rotation er ikke aktiveret (sæt JARVIS_PASSWORD_ROTATION_BROWSER=yes og JARVIS_BROWSER_IMAGE=sha256:...). Brug guidet overdragelse nedenfor.',
        currentUrl: payload.changePasswordUrl,
      };
    }
    const image = env.JARVIS_BROWSER_IMAGE || '';
    const name = `astinus-rotator-${randomUUID()}`;
    const environment = dockerProcessEnvironment(env);
    const endpoint = await localDockerEndpoint(
      (binary, args, timeoutMs) => runBoundedProcess(binary, args, { environment, timeoutMs, maxOutputBytes: 1024 }),
      { environment: env },
    );
    if (!endpoint.ok) {
      return {
        type: 'handoff',
        stage: 'docker_unavailable',
        reason: 'docker_unavailable',
        detail: `${endpoint.reason} Brug guidet overdragelse nedenfor.`,
        currentUrl: payload.changePasswordUrl,
      };
    }

    const args = ['--host', endpoint.host, ...rotationContainerArgs(image, name)];
    let child;
    let buffer = '';
    let finished = false;
    const decoder = new StringDecoder('utf8');
    const lifetime = new AbortController();
    const deadline = AbortSignal.timeout(90_000);
    const abort = AbortSignal.any([lifetime.signal, deadline, ...(signal ? [signal] : [])]);
    const send = msg => {
      if (!finished && child && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      }
    };

    try {
      return await new Promise((resolve, reject) => {
        const finish = (err, val) => {
          if (finished) return;
          finished = true;
          abort.removeEventListener('abort', onAbort);
          err ? reject(err) : resolve(val);
        };
        const onAbort = () => finish(new Error('Browser-rotation blev afbrudt eller udløb.'));
        if (abort.aborted) return onAbort();
        abort.addEventListener('abort', onAbort, { once: true });

        child = spawn('docker', args, { env: environment, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
        child.stdin.on('error', () => finish(new Error('Browser-worker lukkede forbindelsen.')));
        child.on('error', () => finish(new Error('Kunne ikke starte Docker til browser-rotation.')));
        child.on('close', () => finish(new Error('Browser-rotation afsluttede uden resultat.')));
        child.stdout.on('data', chunk => {
          buffer += decoder.write(chunk);
          if (buffer.length > 200_000) return finish(new Error('Browser-worker outputgrænse overskredet.'));
          let idx;
          while ((idx = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            let msg;
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg.type === 'request_email_otp' && typeof fetchEmailOtp === 'function') {
              Promise.resolve(fetchEmailOtp(msg.domain))
                .then(otp => send({ type: 'otp_response', ok: Boolean(otp?.code), code: otp?.code || '' }))
                .catch(() => send({ type: 'otp_response', ok: false }));
              continue;
            }
            if (['completed', 'handoff', 'needs_manual_check', 'dry_run_ok', 'error'].includes(msg.type)) {
              return finish(null, msg);
            }
          }
        });
        send({ type: 'start', ...payload });
      });
    } finally {
      finished = true;
      lifetime.abort();
      child?.kill('SIGKILL');
      await runBoundedProcess('docker', ['--host', endpoint.host, 'rm', '--force', name], {
        environment,
        timeoutMs: 5000,
        maxOutputBytes: 1024,
      }).catch(() => {});
    }
  };
}

function computeApprovalHash({ id, entryId, domain, candidateHash, expiresAt }) {
  return createHash('sha256')
    .update(`${id}|${entryId}|${domain}|${candidateHash}|${expiresAt}`)
    .digest('hex');
}

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function sanitizeJobPublic(job) {
  return {
    id: job.id,
    entryId: job.entryId,
    siteName: job.siteName,
    domain: job.domain,
    riskTier: job.riskTier,
    playbookId: job.playbookId,
    playbookName: job.playbookName,
    loginUrl: job.loginUrl,
    changePasswordUrl: job.changePasswordUrl,
    reason: job.reason,
    findingId: job.findingId || null,
    status: job.status,
    approvalHash: job.approvalHash,
    expiresAt: job.expiresAt,
    rulesetId: job.rulesetId,
    passwordScore: job.passwordScore,
    handoff: job.handoff ? { ...job.handoff } : null,
    lastStage: job.lastStage || null,
    lastMessage: job.lastMessage || '',
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt || null,
  };
}

export class PasswordRotationService {
  constructor({
    vault,
    breachMonitor = null,
    browserRunner = createDockerRotationRunner(),
    fetchEmailOtp = null,
    onStateChange = async () => {},
    onRotationCompleted = async () => {},
    onAudit = () => {},
    now = () => new Date(),
  }) {
    this.vault = vault;
    this.breachMonitor = breachMonitor;
    this.browserRunner = browserRunner;
    this.fetchEmailOtp = fetchEmailOtp;
    this.onStateChange = onStateChange;
    this.onRotationCompleted = onRotationCompleted;
    this.onAudit = onAudit;
    this.now = now;
    this._jobs = [];
    this._customPlaybooks = [];
  }

  hydrate({ jobs = [], customPlaybooks = [] } = {}) {
    this._jobs = Array.isArray(jobs) ? jobs.slice(0, MAX_ROTATION_JOBS).map(j => ({ ...j })) : [];
    this._customPlaybooks = Array.isArray(customPlaybooks) ? customPlaybooks.map(p => ({ ...p })) : [];
  }

  exportState() {
    return {
      jobs: this._jobs.map(sanitizeJobPublic),
      customPlaybooks: this._customPlaybooks.map(p => ({ ...p })),
    };
  }

  listPlaybooks() {
    return this._customPlaybooks.map(p => ({ ...p }));
  }

  async upsertCustomPlaybook(raw) {
    const normalized = normalizeCustomPlaybook(raw);
    const idx = this._customPlaybooks.findIndex(p => p.id === normalized.id);
    if (idx >= 0) this._customPlaybooks[idx] = normalized;
    else this._customPlaybooks.push(normalized);
    await this.onStateChange();
    return normalized;
  }

  listJobs() {
    return this._jobs.map(sanitizeJobPublic);
  }

  getJob(id) {
    const found = this._jobs.find(j => j.id === String(id || '').trim());
    return found ? sanitizeJobPublic(found) : null;
  }

  hasActiveJobForDomain(domain) {
    const clean = String(domain || '').toLowerCase();
    return this._jobs.some(j => j.domain === clean && ['proposed', 'approved', 'pre_committed', 'running', 'awaiting_human'].includes(j.status));
  }

  // Create a hash-bound rotation proposal. Can be called while vault is locked (defers password generation to approval)
  // OR while unlocked (pre-generates & stages pendingPassword immediately).
  async proposeRotation({ entryId, reason = 'manual_rotation', findingId = null, mode = 'browser', customPassword = null } = {}) {
    const entrySafe = this.vault.getEntrySafe(entryId);
    if (!entrySafe) {
      throw Object.assign(new Error('Kontoen blev ikke fundet i adgangskodeboksen.'), { status: 404 });
    }
    const resolved = resolvePlaybookForEntry(entrySafe, this._customPlaybooks);
    const nowDate = this.now();
    const timestamp = nowDate.toISOString();
    const expiresAt = new Date(nowDate.getTime() + PROPOSAL_TTL_MS).toISOString();
    const ruleset = this.vault.getRuleset(entrySafe.policyOverrideId || 'default');

    let candidateHash = 'deferred-until-unlock';
    let passwordScore = null;
    if (this.vault.isUnlocked()) {
      const secretEntry = this.vault.getEntrySecretInternal(entrySafe.id);
      const existingHashes = this.vault.getAllPasswordHashesInternal({ excludeEntryId: entrySafe.id });
      const historyHashes = (secretEntry.history || []).map(h => sha256Hex(h.password));
      const forbiddenExtras = extractForbiddenContextTokens(secretEntry);

      let chosenPassword = customPassword;
      if (!chosenPassword) {
        const basePassword = ruleset.mode === 'site_template' ? this.vault.getSiteTemplateBasePasswordInternal() : '';
        const generated = await generateCompliantPassword(ruleset, {
          existingHashes,
          historyHashes,
          forbiddenExtras,
          domain: secretEntry.domain || secretEntry.siteName || '',
          basePassword,
          checkPwned: this.breachMonitor
            ? pwd => this.breachMonitor.checkPasswordKAnon(pwd)
            : null,
        });
        chosenPassword = generated.password;
        passwordScore = generated.evaluation.score;
      }
      await this.vault.stagePendingPassword(entrySafe.id, chosenPassword, { reason });
      candidateHash = sha256Hex(chosenPassword);
    }

    const id = randomUUID();
    const approvalHash = computeApprovalHash({
      id,
      entryId: entrySafe.id,
      domain: entrySafe.domain,
      candidateHash,
      expiresAt,
    });

    const job = {
      id,
      entryId: entrySafe.id,
      siteName: entrySafe.siteName,
      domain: entrySafe.domain,
      riskTier: isTier0CriticalDomain(entrySafe.domain) ? 'critical' : entrySafe.riskTier,
      playbookId: resolved.playbookId,
      playbookName: resolved.playbookName,
      loginUrl: resolved.loginUrl,
      changePasswordUrl: resolved.changePasswordUrl,
      reason: String(reason || 'manual_rotation').slice(0, 140),
      findingId: findingId || null,
      status: mode === 'guided' ? 'awaiting_human' : 'proposed',
      approvalHash,
      candidateHash,
      expiresAt,
      rulesetId: ruleset.id,
      passwordScore,
      handoff: mode === 'guided'
        ? {
            reason: 'guided_handoff_requested',
            detail: 'Åbn siden, kopiér nuværende og ny adgangskode fra boksen, og tryk "Bekræft skift" når du er færdig.',
            changePasswordUrl: resolved.changePasswordUrl,
          }
        : null,
      lastStage: mode === 'guided' ? 'guided_handoff' : 'proposed',
      lastMessage: mode === 'guided'
        ? 'Klar til guidet kodeordsskift. Ny adgangskode er klargjort i den krypterede boks.'
        : 'Afventer ejergodkendelse før browser-rotation startes.',
      createdAt: timestamp,
      updatedAt: timestamp,
      completedAt: null,
    };

    this._jobs.unshift(job);
    this._jobs = this._jobs.slice(0, MAX_ROTATION_JOBS);
    await this.onStateChange();
    this.onAudit('password_rotation_proposed', {
      jobId: job.id,
      entryId: job.entryId,
      domain: job.domain,
      reason: job.reason,
      riskTier: job.riskTier,
    });
    return sanitizeJobPublic(job);
  }

  /** Queue individual human-approved rotation proposals for multiple breached/reused entries. */
  async proposeBatchRotation({ entryIds = [], reason = 'batch_breach_rotation', mode = 'browser' } = {}) {
    const ids = [...new Set((Array.isArray(entryIds) ? entryIds : []).map(x => String(x || '').trim()).filter(Boolean))].slice(0, 20);
    if (!ids.length) {
      throw Object.assign(new Error('Ingen konti valgt til batch-rotation.'), { status: 400 });
    }
    const proposed = [];
    const skipped = [];
    for (const entryId of ids) {
      try {
        const job = await this.proposeRotation({ entryId, reason, mode });
        proposed.push(job);
      } catch (err) {
        skipped.push({ entryId, error: String(err?.message || 'Kunne ikke oprette forslag') });
      }
    }
    return { proposed, skipped };
  }

  async approveAndRun(jobId, { approvalHash, allowEmailOtp = false, dryRun = false, autoTriggered = false } = {}) {
    const job = this._jobs.find(j => j.id === String(jobId || '').trim());
    if (!job) throw Object.assign(new Error('Rotationsforslaget blev ikke fundet.'), { status: 404 });
    if (job.status !== 'proposed') {
      throw Object.assign(new Error(`Rotationsforslaget kan ikke godkendes i status "${job.status}".`), { status: 409 });
    }
    if (Date.parse(job.expiresAt) < this.now().getTime()) {
      job.status = 'expired';
      job.updatedAt = this.now().toISOString();
      await this.onStateChange();
      throw Object.assign(new Error('Rotationsforslaget er udløbet. Opret et nyt forslag.'), { status: 410 });
    }

    // Hard Tier-0 & Tier-1 guard against unattended auto-rotation
    const entrySafe = this.vault.getEntrySafe(job.entryId);
    if (!entrySafe) throw Object.assign(new Error('Tilhørende konto findes ikke længere i boksen.'), { status: 404 });
    if (autoTriggered) {
      if (isTier0CriticalDomain(entrySafe.domain) || entrySafe.riskTier !== 'standard' || !entrySafe.autoRotateAllowed) {
        throw Object.assign(new Error('Auto-rotation er blokeret: kun eksplicit tilladte Tier-2 (standard) konti må roteres automatisk.'), { status: 403 });
      }
    }

    // Verify one-use approval hash binding
    if (!autoTriggered) {
      if (!approvalHash || !constantTimeHexEqual(String(approvalHash), job.approvalHash)) {
        throw Object.assign(new Error('Ugyldig godkendelsessignatur (approvalHash matcher ikke forslaget).'), { status: 403 });
      }
    }

    // Vault MUST be unlocked to stage/read credentials
    const secretEntry = this.vault.getEntrySecretInternal(entrySafe.id);
    const ruleset = this.vault.getRuleset(secretEntry.policyOverrideId || 'default');

    // Stage pendingPassword if deferred when proposal was created while locked
    if (!secretEntry.pendingPassword) {
      const existingHashes = this.vault.getAllPasswordHashesInternal({ excludeEntryId: secretEntry.id });
      const historyHashes = (secretEntry.history || []).map(h => sha256Hex(h.password));
      const forbiddenExtras = extractForbiddenContextTokens(secretEntry);
      const basePassword = ruleset.mode === 'site_template' ? this.vault.getSiteTemplateBasePasswordInternal() : '';
      const generated = await generateCompliantPassword(ruleset, {
        existingHashes,
        historyHashes,
        forbiddenExtras,
        domain: secretEntry.domain || secretEntry.siteName || '',
        basePassword,
        checkPwned: this.breachMonitor
          ? pwd => this.breachMonitor.checkPasswordKAnon(pwd)
          : null,
      });
      await this.vault.stagePendingPassword(secretEntry.id, generated.password, { reason: job.reason });
      secretEntry.pendingPassword = generated.password;
      job.passwordScore = generated.evaluation.score;
    }

    const resolved = resolvePlaybookForEntry(secretEntry, this._customPlaybooks);
    job.status = 'running';
    job.lastStage = 'pre_committed';
    job.lastMessage = 'Ny adgangskode gemt sikkert som afventende i boksen. Starter isoleret browser-worker…';
    job.updatedAt = this.now().toISOString();
    await this.onStateChange();

    const totpCode = secretEntry.totpSecret
      ? generateTotp(secretEntry.totpSecret, { now: this.now() }).code
      : '';

    const workerPayload = {
      domain: secretEntry.domain,
      loginUrl: resolved.loginUrl,
      changePasswordUrl: resolved.changePasswordUrl,
      allowedOrigins: resolved.allowedOrigins,
      selectors: resolved.selectors,
      successTextPatterns: resolved.successTextPatterns,
      blockerSelectors: resolved.blockerSelectors,
      blockerTextPatterns: resolved.blockerTextPatterns,
      allowEmailOtp: Boolean(allowEmailOtp),
      dryRun: Boolean(dryRun),
      credentials: {
        username: secretEntry.username || secretEntry.email || '',
        currentPassword: secretEntry.password,
        newPassword: secretEntry.pendingPassword,
        totpCode,
      },
    };

    let outcome;
    try {
      outcome = await this.browserRunner(workerPayload, {
        fetchEmailOtp: allowEmailOtp && typeof this.fetchEmailOtp === 'function'
          ? domain => this.fetchEmailOtp(domain)
          : null,
      });
    } catch (error) {
      outcome = {
        type: 'needs_manual_check',
        stage: 'runner_exception',
        reason: 'runner_error',
        detail: error?.message || 'Browser-worker fejlede uventet. Begge adgangskoder er bevaret i boksen.',
        currentUrl: resolved.changePasswordUrl,
      };
    }

    const finishedAt = this.now().toISOString();
    if (outcome?.type === 'completed' && outcome?.verified) {
      await this.vault.commitPendingPassword(secretEntry.id, { reason: job.reason });
      job.status = 'completed';
      job.lastStage = 'verified';
      job.lastMessage = 'Adgangskoden blev skiftet, verificeret og opdateret i boksen. Gammel kode er arkiveret i historik.';
      job.handoff = null;
      job.completedAt = finishedAt;
      job.updatedAt = finishedAt;
      await this.onStateChange();
      await this.onRotationCompleted(sanitizeJobPublic(job));
      this.onAudit('password_rotation_completed', { jobId: job.id, domain: job.domain, automated: true });
      return sanitizeJobPublic(job);
    }

    if (outcome?.type === 'dry_run_ok') {
      job.status = 'proposed';
      job.lastStage = 'dry_run_ok';
      job.lastMessage = 'Tørkørsel OK: kodeordsskifte-formular fundet uden at indsende ændringer.';
      job.updatedAt = finishedAt;
      await this.onStateChange();
      return sanitizeJobPublic(job);
    }

    if (outcome?.type === 'handoff') {
      job.status = 'awaiting_human';
      job.lastStage = outcome.stage || 'handoff';
      job.lastMessage = outcome.detail || 'Siden kræver manuel fuldførelse (CAPTCHA/MFA/Passkey).';
      job.handoff = {
        reason: outcome.reason || 'manual_handoff',
        detail: job.lastMessage,
        changePasswordUrl: outcome.currentUrl || resolved.changePasswordUrl,
      };
      job.updatedAt = finishedAt;
      await this.onStateChange();
      this.onAudit('password_rotation_handoff', { jobId: job.id, domain: job.domain, reason: job.handoff.reason });
      return sanitizeJobPublic(job);
    }

    // Ambiguous result or error: NEVER discard pendingPassword automatically — keep BOTH passwords safe in vault!
    job.status = 'needs_manual_check';
    job.lastStage = outcome?.stage || 'needs_manual_check';
    job.lastMessage = outcome?.detail || 'Skiftet kunne ikke verificeres entydigt. Både gammel og ny (afventende) kode er gemt i boksen.';
    job.handoff = {
      reason: outcome?.reason || 'unconfirmed_change_response',
      detail: job.lastMessage,
      changePasswordUrl: outcome?.currentUrl || resolved.changePasswordUrl,
    };
    job.updatedAt = finishedAt;
    await this.onStateChange();
    this.onAudit('password_rotation_needs_manual_check', { jobId: job.id, domain: job.domain }, { severity: 'warn' });
    return sanitizeJobPublic(job);
  }

  async completeManualHandoff(jobId) {
    const job = this._jobs.find(j => j.id === String(jobId || '').trim());
    if (!job) throw Object.assign(new Error('Rotationsjobbet blev ikke fundet.'), { status: 404 });
    if (!['awaiting_human', 'needs_manual_check', 'proposed'].includes(job.status)) {
      throw Object.assign(new Error(`Jobbet kan ikke afsluttes manuelt fra status "${job.status}".`), { status: 409 });
    }
    await this.vault.commitPendingPassword(job.entryId, { reason: `${job.reason} (manuel fuldførelse)` });
    const timestamp = this.now().toISOString();
    job.status = 'completed';
    job.lastStage = 'manual_confirmed';
    job.lastMessage = 'Bekræftet af ejer: ny adgangskode er nu aktiv i boksen og gammel kode er arkiveret.';
    job.handoff = null;
    job.completedAt = timestamp;
    job.updatedAt = timestamp;
    await this.onStateChange();
    await this.onRotationCompleted(sanitizeJobPublic(job));
    this.onAudit('password_rotation_completed', { jobId: job.id, domain: job.domain, automated: false });
    return sanitizeJobPublic(job);
  }

  async abortRotation(jobId) {
    const job = this._jobs.find(j => j.id === String(jobId || '').trim());
    if (!job) throw Object.assign(new Error('Rotationsjobbet blev ikke fundet.'), { status: 404 });
    if (job.status === 'completed') {
      throw Object.assign(new Error('Et allerede gennemført kodeordsskift kan ikke annulleres.'), { status: 409 });
    }
    if (this.vault.isUnlocked()) {
      await this.vault.discardPendingPassword(job.entryId).catch(() => {});
    }
    job.status = 'aborted';
    job.lastStage = 'aborted';
    job.lastMessage = 'Annulleret af ejer. Afventende adgangskode er kasseret.';
    job.handoff = null;
    job.updatedAt = this.now().toISOString();
    await this.onStateChange();
    this.onAudit('password_rotation_aborted', { jobId: job.id, domain: job.domain });
    return sanitizeJobPublic(job);
  }
}
