// Continuous Proactive Password Surveillance Agent for ASTINUS Password Sentinel.
// - Monitors user emails across HIBP v3, HIBP Pastes, XposedOrNot, and pluggable breach providers.
// - Runs zero-knowledge k-anonymity Pwned Passwords & ruleset hygiene audits when vault is unlocked.
// - Watches local IMAP inbox for data breach notices, suspicious logins, unrequested password resets, and shadow accounts.
// - Maintains 7-day Post-Rotation Watch Windows after every password change to ensure unauthorized access doesn't recur.
// - Persists strictly non-secret state in dataDir/password-sentinel-state.json (mode 0600).

import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  classifySecurityEmail,
  discoverAccountsFromEmails,
  normalizeEmail,
} from './breach-monitor.mjs';
import { isTier0CriticalDomain, normalizeDomain } from './password-vault.mjs';
import { TWO_FA_SUPPORTED_DOMAINS } from './rotation-playbooks.mjs';

const MAX_FINDINGS = 400;
const MAX_DISCOVERED_ACCOUNTS = 200;
const MAX_MONITORED_EMAILS = 20;
const POST_ROTATION_WATCH_DAYS = 7;
const MAX_AUTO_ROTATIONS_PER_SWEEP = 3;

function defaultSentinelSettings() {
  return {
    enabled: true,
    scanIntervalHours: 24,
    imapWatchMinutes: 15,
    autoProposeOnBreach: true,
    autoRotateTier2Allowed: false,
    notifyWeb: true,
    notifyDiscord: true,
    notifyPush: true,
  };
}

function normalizeSettings(raw = {}, prev = defaultSentinelSettings()) {
  const num = (val, min, max, fallback) => {
    const n = Math.round(Number(val));
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };
  return {
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : prev.enabled,
    scanIntervalHours: raw.scanIntervalHours !== undefined ? num(raw.scanIntervalHours, 1, 168, prev.scanIntervalHours) : prev.scanIntervalHours,
    imapWatchMinutes: raw.imapWatchMinutes !== undefined ? num(raw.imapWatchMinutes, 5, 1440, prev.imapWatchMinutes) : prev.imapWatchMinutes,
    autoProposeOnBreach: raw.autoProposeOnBreach !== undefined ? Boolean(raw.autoProposeOnBreach) : prev.autoProposeOnBreach,
    autoRotateTier2Allowed: raw.autoRotateTier2Allowed !== undefined ? Boolean(raw.autoRotateTier2Allowed) : prev.autoRotateTier2Allowed,
    notifyWeb: raw.notifyWeb !== undefined ? Boolean(raw.notifyWeb) : prev.notifyWeb,
    notifyDiscord: raw.notifyDiscord !== undefined ? Boolean(raw.notifyDiscord) : prev.notifyDiscord,
    notifyPush: raw.notifyPush !== undefined ? Boolean(raw.notifyPush) : prev.notifyPush,
  };
}

export class PasswordSentinelAgent {
  constructor({
    dataDir,
    filePath = null,
    vault,
    breachMonitor,
    rotationService,
    fetchRecentEmails = null,
    getDefaultEmails = () => [],
    control = null,
    notify = async () => {},
    onAudit = () => {},
    now = () => new Date(),
  }) {
    this.dataDir = dataDir;
    this.filePath = filePath || join(dataDir, 'password-sentinel-state.json');
    this.vault = vault;
    this.breachMonitor = breachMonitor;
    this.rotationService = rotationService;
    this.fetchRecentEmails = fetchRecentEmails;
    this.getDefaultEmails = getDefaultEmails;
    this.control = control;
    this.notify = notify;
    this.onAudit = onAudit;
    this.now = now;

    this._busy = false;
    this._writeQueue = Promise.resolve();
    this._state = {
      version: 1,
      settings: defaultSentinelSettings(),
      monitoredEmails: [],
      findings: [],
      discoveredAccounts: [],
      postRotationWatches: [],
      lastBreachScanAt: null,
      lastImapWatchAt: null,
      lastHygieneAudit: null,
      lastScanSummary: null,
    };
  }

  async load() {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        this._state = {
          version: 1,
          settings: normalizeSettings(parsed.settings, defaultSentinelSettings()),
          monitoredEmails: Array.isArray(parsed.monitoredEmails) ? parsed.monitoredEmails.slice(0, MAX_MONITORED_EMAILS) : [],
          findings: Array.isArray(parsed.findings) ? parsed.findings.slice(0, MAX_FINDINGS) : [],
          discoveredAccounts: Array.isArray(parsed.discoveredAccounts) ? parsed.discoveredAccounts.slice(0, MAX_DISCOVERED_ACCOUNTS) : [],
          postRotationWatches: Array.isArray(parsed.postRotationWatches) ? parsed.postRotationWatches : [],
          lastBreachScanAt: parsed.lastBreachScanAt || null,
          lastImapWatchAt: parsed.lastImapWatchAt || null,
          lastHygieneAudit: parsed.lastHygieneAudit || null,
          lastScanSummary: parsed.lastScanSummary || null,
        };
        this.rotationService?.hydrate?.({
          jobs: parsed.rotationJobs || [],
          customPlaybooks: parsed.customPlaybooks || [],
        });
      }
    } catch {
      // Fresh state
    }

    for (const finding of this._state.findings) {
      if (finding.source === 'xposedornot') {
        finding.passwordExposed = false;
        finding.dataClasses = [];
        finding.severity = 'medium';
      }
    }

    // Seed default personal email if none monitored yet
    if (!this._state.monitoredEmails.length) {
      const defaults = (this.getDefaultEmails?.() || []).filter(Boolean);
      for (const rawEmail of defaults) {
        try {
          const email = normalizeEmail(rawEmail);
          if (!this._state.monitoredEmails.includes(email)) {
            this._state.monitoredEmails.push(email);
          }
        } catch {
          // Ignore invalid default
        }
      }
    }
    return this.status();
  }

  async save() {
    const run = async () => {
      const rotState = this.rotationService?.exportState?.() || { jobs: [], customPlaybooks: [] };
      const payload = {
        ...this._state,
        rotationJobs: rotState.jobs,
        customPlaybooks: rotState.customPlaybooks,
      };
      await mkdir(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
      await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
      await chmod(tmp, 0o600).catch(() => {});
      await rename(tmp, this.filePath);
    };
    const next = this._writeQueue.then(run, run);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  status() {
    const nowMs = this.now().getTime();
    const activeWatches = (this._state.postRotationWatches || []).filter(w => Date.parse(w.expiresAt) > nowMs);
    const openFindings = this._state.findings.filter(f => f.status === 'open' || f.status === 'proposal_created');
    const criticalOpen = openFindings.filter(f => f.severity === 'critical').length;
    const jobs = this.rotationService?.listJobs?.() || [];
    const activeRotations = jobs.filter(j => ['proposed', 'running', 'awaiting_human', 'needs_manual_check'].includes(j.status));

    return {
      vault: this.vault.status(),
      settings: { ...this._state.settings },
      monitoredEmails: [...this._state.monitoredEmails],
      providers: this.breachMonitor?.listProviders?.() || [],
      openFindingsCount: openFindings.length,
      criticalFindingsCount: criticalOpen,
      activeRotationsCount: activeRotations.length,
      discoveredAccountsCount: this._state.discoveredAccounts.length,
      activePostRotationWatches: activeWatches.length,
      lastBreachScanAt: this._state.lastBreachScanAt,
      lastImapWatchAt: this._state.lastImapWatchAt,
      lastHygieneAudit: this._state.lastHygieneAudit,
      lastScanSummary: this._state.lastScanSummary,
    };
  }

  listMonitoredEmails() {
    return [...this._state.monitoredEmails];
  }

  async addMonitoredEmail(rawEmail) {
    const email = normalizeEmail(rawEmail);
    if (this._state.monitoredEmails.includes(email)) {
      return { email, added: false, monitoredEmails: this.listMonitoredEmails() };
    }
    if (this._state.monitoredEmails.length >= MAX_MONITORED_EMAILS) {
      throw Object.assign(new Error(`Maks. ${MAX_MONITORED_EMAILS} overvågede e-mails tilladt.`), { status: 400 });
    }
    this._state.monitoredEmails.push(email);
    await this.save();
    this.onAudit('sentinel_email_added', { email });
    return { email, added: true, monitoredEmails: this.listMonitoredEmails() };
  }

  async removeMonitoredEmail(rawEmail) {
    const email = normalizeEmail(rawEmail);
    const idx = this._state.monitoredEmails.indexOf(email);
    if (idx === -1) throw Object.assign(new Error('E-mailadressen overvåges ikke.'), { status: 404 });
    this._state.monitoredEmails.splice(idx, 1);
    await this.save();
    this.onAudit('sentinel_email_removed', { email });
    return { removed: email, monitoredEmails: this.listMonitoredEmails() };
  }

  async updateSettings(patch = {}) {
    this._state.settings = normalizeSettings(patch, this._state.settings);
    await this.save();
    this.onAudit('sentinel_settings_updated', {
      enabled: this._state.settings.enabled,
      autoProposeOnBreach: this._state.settings.autoProposeOnBreach,
      autoRotateTier2Allowed: this._state.settings.autoRotateTier2Allowed,
    });
    return { ...this._state.settings };
  }

  listFindings({ status = null } = {}) {
    const all = this._state.findings.map(f => ({ ...f }));
    return status ? all.filter(f => f.status === status) : all;
  }

  listDiscoveredAccounts() {
    return this._state.discoveredAccounts.map(a => ({ ...a }));
  }

  listPostRotationWatches() {
    const nowMs = this.now().getTime();
    return this._state.postRotationWatches.filter(w => Date.parse(w.expiresAt) > nowMs).map(w => ({ ...w }));
  }

  async registerPostRotationWatch(job) {
    const nowDate = this.now();
    const expiresAt = new Date(nowDate.getTime() + POST_ROTATION_WATCH_DAYS * 24 * 60 * 60_000).toISOString();
    const domain = normalizeDomain(job?.domain);
    if (!domain) return;
    this._state.postRotationWatches = this._state.postRotationWatches.filter(
      w => Date.parse(w.expiresAt) > nowDate.getTime() && w.domain !== domain
    );
    this._state.postRotationWatches.unshift({
      id: randomUUID(),
      domain,
      entryId: job.entryId,
      jobId: job.id,
      startedAt: nowDate.toISOString(),
      expiresAt,
    });
    // Mark any open breach findings for this domain/entry as resolved
    for (const f of this._state.findings) {
      if ((f.entryId === job.entryId || f.id === job.findingId) && (f.status === 'open' || f.status === 'proposal_created')) {
        f.status = 'resolved';
        f.resolvedAt = nowDate.toISOString();
        f.resolutionNote = `Løst ved kodeordsskift (${job.id})`;
      }
    }
    await this.save();
  }

  async proposeReviewedFinding(id, entryId) {
    const finding = this._state.findings.find(item => item.id === id);
    const entry = this.vault.getEntrySafe(entryId);
    if (!finding || finding.status !== 'open' || !entry || !this.vault.isUnlocked())
      throw new Error('Åbn fundet og lås boksen op.');
    const matchesEmail = finding.email && [entry.email, entry.username].some(
      value => value?.toLowerCase() === finding.email.toLowerCase());
    if (finding.email ? !matchesEmail : finding.entryId !== entry.id)
      throw new Error('Login matcher ikke fundet.');
    if (finding.domain && finding.domain !== entry.domain)
      throw new Error('Domænet matcher ikke fundet.');
    if (this.rotationService.hasActiveJobForDomain(entry.domain))
      throw new Error('Der findes allerede et aktivt forslag.');
    const job = await this.rotationService.proposeRotation({
      entryId, findingId: id, reason: 'owner_reviewed_finding',
      mode: finding.domain && !isTier0CriticalDomain(entry.domain) && entry.riskTier !== 'critical' ? 'browser' : 'guided',
    });
    finding.entryId = entryId;
    finding.proposalId = job.id;
    finding.status = 'proposal_created';
    await this.save();
    return job;
  }

  async updateFindingStatus(id, nextStatus) {
    if (!['open', 'resolved', 'dismissed'].includes(nextStatus)) {
      throw Object.assign(new Error('Ugyldig fund-status.'), { status: 400 });
    }
    const finding = this._state.findings.find(f => f.id === String(id || '').trim());
    if (!finding) throw Object.assign(new Error('Fundet blev ikke fundet.'), { status: 404 });
    finding.status = nextStatus;
    finding.updatedAt = this.now().toISOString();
    if (nextStatus === 'resolved') finding.resolvedAt = finding.updatedAt;
    await this.save();
    return { ...finding };
  }

  _recordFinding(raw) {
    const existing = this._state.findings.find(f => f.dedupKey === raw.dedupKey);
    const timestamp = this.now().toISOString();
    if (existing) {
      existing.lastSeenAt = timestamp;
      return { finding: existing, isNew: false };
    }
    const finding = {
      id: randomUUID(),
      dedupKey: raw.dedupKey,
      source: raw.source,
      kind: raw.kind,
      severity: raw.severity || 'medium',
      email: raw.email || '',
      domain: raw.domain || '',
      siteName: raw.siteName || raw.domain || 'Ukendt tjeneste',
      entryId: raw.entryId || null,
      breachName: raw.breachName || '',
      breachDate: raw.breachDate || '',
      dataClasses: Array.isArray(raw.dataClasses) ? raw.dataClasses : [],
      passwordExposed: Boolean(raw.passwordExposed),
      summary: raw.summary || '',
      status: 'open',
      proposalId: null,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
      updatedAt: timestamp,
    };
    this._state.findings.unshift(finding);
    this._state.findings = this._state.findings.slice(0, MAX_FINDINGS);
    return { finding, isNew: true };
  }

  async runSurveillanceSweep({
    force = false,
    includeBreachApis = true,
    includeKAnon = true,
    includeImap = true,
    includeHygiene = true,
  } = {}) {
    if (this._busy) {
      return { busy: true, skipped: true };
    }
    if (!force && this.control?.isStopped?.()) {
      return { stopped: true, skipped: true };
    }
    this._busy = true;
    const startedAt = this.now().toISOString();
    const newFindings = [];
    const createdProposals = [];
    const autoRotated = [];
    const providerReports = [];

    try {
      // 1. Breach API Sweep across all monitored emails
      if (includeBreachApis && this.breachMonitor) {
        const emails = this.listMonitoredEmails();
        for (const email of emails) {
          const result = await this.breachMonitor.checkEmail(email);
          providerReports.push({ email, providers: result.providerReports });
          for (const rawFinding of result.findings) {
            const matchedEntries = rawFinding.domain ? this.vault.findEntriesByDomain(rawFinding.domain).filter(entry => rawFinding.email && [entry.email, entry.username].some(value => value?.toLowerCase() === rawFinding.email.toLowerCase())) : [];
            if (matchedEntries.length) {
              for (const entry of matchedEntries) {
                const { finding, isNew } = this._recordFinding({
                  ...rawFinding,
                  dedupKey: `${rawFinding.dedupKey}:${entry.id}`,
                  entryId: entry.id,
                  siteName: entry.siteName,
                });
                if (rawFinding.passwordExposed) {
                  await this.vault.markEntryBreachStatus(entry.id, 'breached');
                }
                if (isNew) newFindings.push(finding);
              }
            } else {
              const { finding, isNew } = this._recordFinding(rawFinding);
              if (isNew) newFindings.push(finding);
            }
          }
        }
        this._state.lastBreachScanAt = this.now().toISOString();
      }

      // 2. Unlocked-Vault Checks: Zero-Knowledge k-Anonymity Pwned Passwords + Custom Ruleset Hygiene Audit
      if (this.vault.isUnlocked()) {
        if (includeHygiene) {
          const hygiene = this.vault.auditHygiene();
          this._state.lastHygieneAudit = {
            auditedAt: hygiene.auditedAt,
            totalEntries: hygiene.totalEntries,
            averageScore: hygiene.averageScore,
            reusedCount: hygiene.reusedCount,
            nonCompliantCount: hygiene.nonCompliantCount,
            expiredCount: hygiene.expiredCount,
          };
          for (const item of hygiene.results) {
            if (item.reused) {
              const { finding, isNew } = this._recordFinding({
                source: 'hygiene-audit',
                kind: 'password_reused',
                dedupKey: `hygiene:reused:${item.entryId}`,
                domain: item.domain,
                siteName: item.siteName,
                entryId: item.entryId,
                severity: 'high',
                passwordExposed: true,
                summary: `Genbrugt adgangskode hos ${item.siteName} (${item.domain}). Skift til en unik kode.`,
              });
              if (isNew) newFindings.push(finding);
            } else if (item.expired) {
              const { finding, isNew } = this._recordFinding({
                source: 'hygiene-audit',
                kind: 'password_expired',
                dedupKey: `hygiene:expired:${item.entryId}`,
                domain: item.domain,
                siteName: item.siteName,
                entryId: item.entryId,
                severity: 'medium',
                passwordExposed: false,
                summary: `Adgangskoden til ${item.siteName} overskrider din maksimale rotationsalder.`,
              });
              if (isNew) newFindings.push(finding);
            }
          }
        }
        // 2FA availability nudge (offline curated 2fa.directory-style check — works even while locked)
        for (const entry of this.vault.listEntriesSafe()) {
          const dom = normalizeDomain(entry.domain);
          if (!dom || entry.hasTotp) continue;
          if (TWO_FA_SUPPORTED_DOMAINS.has(dom)) {
            const { finding, isNew } = this._recordFinding({
              source: '2fa-nudge',
              kind: 'missing_2fa',
              dedupKey: `hygiene:missing2fa:${entry.id}`,
              domain: entry.domain,
              siteName: entry.siteName,
              entryId: entry.id,
              severity: entry.riskTier === 'critical' ? 'medium' : 'low',
              passwordExposed: false,
              summary: `${entry.siteName} (${entry.domain}) understøtter 2FA/TOTP, men har ingen 2FA-hemmelighed gemt i boksen endnu.`,
            });
            if (isNew) newFindings.push(finding);
          }
        }

        if (includeKAnon && this.breachMonitor) {
          const entries = this.vault.listEntriesSafe();
          for (const safeEntry of entries) {
            let secretEntry;
            try {
              secretEntry = this.vault.getEntrySecretInternal(safeEntry.id);
            } catch {
              break; // Vault locked mid-sweep
            }
            const kResult = await this.breachMonitor.checkPasswordKAnon(secretEntry.password).catch(() => null);
            if (kResult?.pwned) {
              await this.vault.markEntryBreachStatus(secretEntry.id, 'pwned');
              const { finding, isNew } = this._recordFinding({
                source: 'pwned-passwords-kanon',
                kind: 'pwned_password',
                dedupKey: `kanon:${secretEntry.id}:${kResult.prefix}`,
                domain: secretEntry.domain,
                siteName: secretEntry.siteName,
                email: secretEntry.email,
                entryId: secretEntry.id,
                severity: 'critical',
                passwordExposed: true,
                summary: `Adgangskoden til ${secretEntry.siteName} er fundet ${kResult.count.toLocaleString('da-DK')} gange i kendte læk (k-anonymitetstjek).`,
              });
              if (isNew) newFindings.push(finding);
            } else if (kResult && safeEntry.breachStatus === 'unknown') {
              await this.vault.markEntryBreachStatus(secretEntry.id, 'clean');
            }
          }
        }
      }

      // 3. Local IMAP Security Alert Watch + Post-Rotation Watch Correlation + Shadow Account Discovery
      if (includeImap && typeof this.fetchRecentEmails === 'function') {
        const messages = await this.fetchRecentEmails().catch(() => []);
        if (Array.isArray(messages) && messages.length) {
          const activeWatches = this.listPostRotationWatches();
          for (const msg of messages) {
            const alert = classifySecurityEmail(msg);
            if (!alert) continue;

            // If this is a password reset email for a domain we are actively rotating right now, skip false alarm
            if (alert.kind === 'imap_unrequested_reset' && alert.domain && this.rotationService?.hasActiveJobForDomain?.(alert.domain)) {
              continue;
            }
            // Escalate if domain is in a 7-day post-rotation watch window!
            const underPostWatch = alert.domain && activeWatches.some(w => w.domain === alert.domain);
            const matched = alert.domain ? this.vault.findEntriesByDomain(alert.domain) : [];
            const entryId = matched[0]?.id || null;
            const { finding, isNew } = this._recordFinding({
              ...alert,
              entryId,
              severity: underPostWatch ? 'critical' : alert.severity,
              summary: underPostWatch
                ? `[POST-ROTATION ADVARSEL] ${alert.summary}`
                : alert.summary,
            });
            if (isNew) newFindings.push(finding);
          }

          // Discover accounts not yet in vault
          const knownDomains = new Set(this.vault.listEntriesSafe().map(e => e.domain));
          const discovered = discoverAccountsFromEmails(messages, knownDomains);
          for (const acc of discovered) {
            if (!this._state.discoveredAccounts.some(existing => existing.domain === acc.domain)) {
              this._state.discoveredAccounts.unshift(acc);
            }
          }
          this._state.discoveredAccounts = this._state.discoveredAccounts.slice(0, MAX_DISCOVERED_ACCOUNTS);
        }
        this._state.lastImapWatchAt = this.now().toISOString();
      }

      // 4. Risk-Tiered Automated Proposal & Opt-In Tier-2 Auto-Rotation
      if (this._state.settings.autoProposeOnBreach && this.rotationService) {
        let autoCount = 0;
        for (const finding of newFindings) {
          if (!finding.entryId || !finding.passwordExposed) continue;
          if (!['critical', 'high'].includes(finding.severity)) continue;
          const entrySafe = this.vault.getEntrySafe(finding.entryId);
          if (!entrySafe) continue;
          if (this.rotationService.hasActiveJobForDomain(entrySafe.domain)) continue;

          const tier0 = isTier0CriticalDomain(entrySafe.domain) || entrySafe.riskTier === 'critical';
          const proposal = await this.rotationService.proposeRotation({
            entryId: entrySafe.id,
            reason: `${finding.source}:${finding.breachName || finding.kind}`,
            findingId: finding.id,
            mode: tier0 ? 'guided' : 'browser',
          });
          finding.status = 'proposal_created';
          finding.proposalId = proposal.id;
          createdProposals.push(proposal);

          // Bounded opt-in auto-rotation ONLY for explicitly allowlisted Tier-2 standard accounts
          if (
            !tier0
            && entrySafe.riskTier === 'standard'
            && entrySafe.autoRotateAllowed
            && this._state.settings.autoRotateTier2Allowed
            && this.vault.isUnlocked()
            && autoCount < MAX_AUTO_ROTATIONS_PER_SWEEP
          ) {
            autoCount++;
            const result = await this.rotationService.approveAndRun(proposal.id, { autoTriggered: true }).catch(() => null);
            if (result) autoRotated.push(result);
          }
        }
      }

      const summary = {
        startedAt,
        finishedAt: this.now().toISOString(),
        newFindingsCount: newFindings.length,
        createdProposalsCount: createdProposals.length,
        autoRotatedCount: autoRotated.length,
        providerReports,
      };
      this._state.lastScanSummary = summary;
      await this.save();

      if (newFindings.length > 0) {
        const headline = `Password Sentinel: ${newFindings.length} ny(e) sikkerhedsfund`;
        const lines = newFindings.slice(0, 5).map(f => `• [${f.severity.toUpperCase()}] ${f.summary}`).join('\n');
        await this.notify({
          title: headline,
          body: lines,
          severity: newFindings.some(f => f.severity === 'critical') ? 'critical' : 'high',
          channels: {
            web: this._state.settings.notifyWeb,
            discord: this._state.settings.notifyDiscord,
            push: this._state.settings.notifyPush,
          },
          url: '/?view=agents&tab=security#sentinel-vault-card',
        }).catch(() => {});
        this.onAudit('sentinel_findings_detected', {
          newFindingsCount: newFindings.length,
          createdProposalsCount: createdProposals.length,
        }, { severity: 'warn' });
      }

      return {
        ...summary,
        newFindings,
        createdProposals,
        autoRotated,
      };
    } finally {
      this._busy = false;
    }
  }

  async tick() {
    if (!this._state.settings.enabled) return { skipped: true, reason: 'disabled' };
    if (this.control?.isStopped?.()) return { skipped: true, reason: 'stopped' };

    const nowMs = this.now().getTime();
    const breachIntervalMs = (this._state.settings.scanIntervalHours || 24) * 60 * 60_000;
    const imapIntervalMs = (this._state.settings.imapWatchMinutes || 15) * 60_000;

    const breachDue = !this._state.lastBreachScanAt || (nowMs - Date.parse(this._state.lastBreachScanAt)) >= breachIntervalMs;
    const imapDue = !this._state.lastImapWatchAt || (nowMs - Date.parse(this._state.lastImapWatchAt)) >= imapIntervalMs;

    if (!breachDue && !imapDue) {
      return { skipped: true, reason: 'not_due' };
    }
    return this.runSurveillanceSweep({
      includeBreachApis: breachDue,
      includeKAnon: breachDue,
      includeHygiene: breachDue,
      includeImap: imapDue,
    });
  }
}
