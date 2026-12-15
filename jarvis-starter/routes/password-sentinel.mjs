// Modular HTTP API Routes for ASTINUS Password Sentinel (Encrypted Vault, Custom Rulesets, Breach Surveillance & Browser Rotation).

import { readFile } from 'node:fs/promises';
import {
  extractForbiddenContextTokens,
  generateCompliantPassword,
  validatePassword,
} from '../password-policy.mjs';
import { BUILTIN_ROTATION_PLAYBOOKS } from '../rotation-playbooks.mjs';

export function createPasswordSentinelRoutes({
  json,
  bodyJson,
  vault,
  breachMonitor,
  rotationService,
  sentinelAgent,
  configVault = null,
  applyVaultEnv = null,
}) {
  return async function handlePasswordSentinelRoutes(req, res, path) {
    if (!path.startsWith('/api/sentinel')) return false;

    // 1. Overall Status (never exposes secrets)
    if (req.method === 'GET' && path === '/api/sentinel/status') {
      json(res, 200, {
        ok: true,
        status: sentinelAgent.status(),
        rulesets: vault.listRulesets(),
        entries: vault.listEntriesSafe(),
        findings: sentinelAgent.listFindings(),
        rotations: rotationService.listJobs(),
        discoveredAccounts: sentinelAgent.listDiscoveredAccounts(),
        postRotationWatches: sentinelAgent.listPostRotationWatches(),
      });
      return true;
    }

    // 2. Vault Lifecycle (Init, Unlock, Lock, Change Passphrase)
    if (req.method === 'POST' && path === '/api/sentinel/vault/init') {
      try {
        const input = await bodyJson(req, 4_000);
        const status = await vault.initialize(input?.passphrase, { autoLockMinutes: input?.autoLockMinutes });
        json(res, 201, { ok: true, vault: status });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/vault/unlock') {
      try {
        const input = await bodyJson(req, 4_000);
        const status = await vault.unlock(input?.passphrase, { autoLockMinutes: input?.autoLockMinutes });
        json(res, 200, { ok: true, vault: status, entries: vault.listEntriesSafe(), rulesets: vault.listRulesets() });
      } catch (error) {
        json(res, error.status || 401, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/vault/lock') {
      const status = vault.lock('manual_api');
      json(res, 200, { ok: true, vault: status });
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/vault/passphrase') {
      try {
        const input = await bodyJson(req, 4_000);
        const status = await vault.changeMasterPassphrase(input?.currentPassphrase, input?.newPassphrase);
        json(res, 200, { ok: true, vault: status });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    // 3. Vault Entries CRUD + Audited Secret Reveal + Import
    if (req.method === 'GET' && path === '/api/sentinel/vault/entries') {
      json(res, 200, { ok: true, unlocked: vault.isUnlocked(), entries: vault.listEntriesSafe() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/vault/entries') {
      try {
        const input = await bodyJson(req, 16_000);
        let password = input?.password;
        if (!password && input?.generatePassword) {
          const ruleset = vault.getRuleset(input?.policyOverrideId || 'default');
          const existingHashes = vault.getAllPasswordHashesInternal();
          const basePassword = ruleset.mode === 'site_template' ? vault.getSiteTemplateBasePasswordInternal() : '';
          const generated = await generateCompliantPassword(ruleset, {
            existingHashes,
            forbiddenExtras: extractForbiddenContextTokens(input || {}),
            domain: input?.domain || input?.siteName || '',
            basePassword,
          });
          password = generated.password;
        }
        const entry = await vault.addEntry({ ...input, password });
        json(res, 201, { ok: true, entry });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'PUT' && path === '/api/sentinel/vault/base-password') {
      try {
        const input = await bodyJson(req, 4_000);
        const status = await vault.setSiteTemplateBasePassword(input?.basePassword ?? '');
        json(res, 200, { ok: true, vault: status });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/sentinel/vault/export') {
      try {
        if (!vault.isInitialized()) {
          json(res, 409, { error: 'Adgangskodeboksen er ikke oprettet endnu.' });
          return true;
        }
        const raw = await readFile(vault.filePath, 'utf8');
        const envelope = JSON.parse(raw);
        json(res, 200, { ok: true, filename: 'astinus-password-vault.enc.json', envelope });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/vault/import') {
      try {
        const input = await bodyJson(req, 5 * 1024 * 1024);
        const result = await vault.importCredentials(input?.format || 'csv', input?.content || '');
        json(res, 200, { ok: true, ...result, entries: vault.listEntriesSafe() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const entryRevealMatch = path.match(/^\/api\/sentinel\/vault\/entries\/([^/]+)\/reveal$/);
    if (req.method === 'POST' && entryRevealMatch) {
      try {
        const revealed = vault.revealEntry(decodeURIComponent(entryRevealMatch[1]));
        json(res, 200, { ok: true, entry: revealed });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const entryIdMatch = path.match(/^\/api\/sentinel\/vault\/entries\/([^/]+)$/);
    if (req.method === 'PUT' && entryIdMatch) {
      try {
        const input = await bodyJson(req, 16_000);
        const entry = await vault.updateEntry(decodeURIComponent(entryIdMatch[1]), input || {});
        json(res, 200, { ok: true, entry });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'DELETE' && entryIdMatch) {
      try {
        const removed = await vault.deleteEntry(decodeURIComponent(entryIdMatch[1]));
        json(res, 200, { ok: true, ...removed });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    // 4. User-Defined Password Rulesets + Generator + Evaluator
    if (req.method === 'GET' && path === '/api/sentinel/rulesets') {
      json(res, 200, { ok: true, rulesets: vault.listRulesets() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/rulesets/generate') {
      try {
        const input = await bodyJson(req, 8_000, true);
        const ruleset = input?.ruleset || vault.getRuleset(input?.rulesetId || 'default');
        const existingHashes = vault.isUnlocked() ? vault.getAllPasswordHashesInternal() : new Set();
        let basePassword = typeof input?.basePassword === 'string' && input.basePassword ? input.basePassword : '';
        if (!basePassword && ruleset?.mode === 'site_template') {
          basePassword = vault.getSiteTemplateBasePasswordInternal();
        }
        const generated = await generateCompliantPassword(ruleset, {
          existingHashes,
          forbiddenExtras: extractForbiddenContextTokens(input || {}),
          domain: input?.domain || input?.siteName || '',
          basePassword,
          checkPwned: input?.checkPwned && breachMonitor
            ? pwd => breachMonitor.checkPasswordKAnon(pwd)
            : null,
        });
        json(res, 200, { ok: true, ...generated });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/rulesets/evaluate') {
      try {
        const input = await bodyJson(req, 8_000);
        const ruleset = input?.ruleset || vault.getRuleset(input?.rulesetId || 'default');
        const evaluation = validatePassword(input?.password || '', ruleset, {
          forbiddenExtras: extractForbiddenContextTokens(input || {}),
        });
        json(res, 200, { ok: true, evaluation });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const rulesetMatch = path.match(/^\/api\/sentinel\/rulesets\/([^/]+)$/);
    if (req.method === 'PUT' && rulesetMatch) {
      try {
        const input = await bodyJson(req, 8_000);
        const { basePassword, ...rulesetInput } = input || {};
        if (typeof basePassword === 'string' && basePassword.length > 0) {
          await vault.setSiteTemplateBasePassword(basePassword);
        }
        const saved = await vault.upsertRuleset({ ...rulesetInput, id: decodeURIComponent(rulesetMatch[1]) });
        json(res, 200, { ok: true, ruleset: saved, rulesets: vault.listRulesets(), vault: vault.status() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'DELETE' && rulesetMatch) {
      try {
        const removed = await vault.deleteRuleset(decodeURIComponent(rulesetMatch[1]));
        json(res, 200, { ok: true, ...removed, rulesets: vault.listRulesets() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    // 5. Monitored Emails, Sentinel Config (including encrypted HIBP API key), & Surveillance Scans
    if (req.method === 'GET' && path === '/api/sentinel/emails') {
      json(res, 200, { ok: true, monitoredEmails: sentinelAgent.listMonitoredEmails() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/emails') {
      try {
        const input = await bodyJson(req, 2_000);
        const resAdd = await sentinelAgent.addMonitoredEmail(input?.email);
        json(res, 201, { ok: true, ...resAdd });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const emailDelMatch = path.match(/^\/api\/sentinel\/emails\/([^/]+)$/);
    if (req.method === 'DELETE' && emailDelMatch) {
      try {
        const removed = await sentinelAgent.removeMonitoredEmail(decodeURIComponent(emailDelMatch[1]));
        json(res, 200, { ok: true, ...removed });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    if (req.method === 'PUT' && path === '/api/sentinel/config') {
      try {
        const input = await bodyJson(req, 8_000);
        if (configVault && (input?.hibpApiKey !== undefined || input?.xposedOrNotEnabled !== undefined)) {
          const clearFields = [];
          if (input.hibpApiKey === '') clearFields.push('sentinel.hibpApiKey');
          await configVault.update({
            sentinel: {
              ...(input.hibpApiKey !== undefined ? { hibpApiKey: input.hibpApiKey } : {}),
              ...(input.xposedOrNotEnabled !== undefined ? { xposedOrNotEnabled: Boolean(input.xposedOrNotEnabled) } : {}),
            },
            clear: clearFields,
          });
          applyVaultEnv?.();
        }
        const settings = await sentinelAgent.updateSettings(input || {});
        json(res, 200, { ok: true, settings, providers: breachMonitor.listProviders() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/scan') {
      try {
        const input = await bodyJson(req, 4_000, true);
        const report = await sentinelAgent.runSurveillanceSweep({
          force: true,
          includeBreachApis: input?.includeBreachApis !== false,
          includeKAnon: input?.includeKAnon !== false,
          includeImap: input?.includeImap !== false,
          includeHygiene: input?.includeHygiene !== false,
        });
        json(res, 200, { ok: true, report, status: sentinelAgent.status(), findings: sentinelAgent.listFindings(), rotations: rotationService.listJobs() });
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/sentinel/findings') {
      const statusFilter = new URL(req.url, 'http://localhost').searchParams.get('status') || null;
      json(res, 200, { ok: true, findings: sentinelAgent.listFindings({ status: statusFilter }) });
      return true;
    }

    const findingActionMatch = path.match(/^\/api\/sentinel\/findings\/([^/]+)\/(dismiss|resolve)$/);
    if (req.method === 'POST' && findingActionMatch) {
      try {
        const nextStatus = findingActionMatch[2] === 'dismiss' ? 'dismissed' : 'resolved';
        const finding = await sentinelAgent.updateFindingStatus(decodeURIComponent(findingActionMatch[1]), nextStatus);
        json(res, 200, { ok: true, finding });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    // 6. Rotation Playbooks & Rotation Workflow (Propose, Approve/Run, Manual Handoff, Abort)
    if (req.method === 'GET' && path === '/api/sentinel/playbooks') {
      json(res, 200, {
        ok: true,
        builtin: BUILTIN_ROTATION_PLAYBOOKS,
        custom: rotationService.listPlaybooks(),
      });
      return true;
    }

    const playbookMatch = path.match(/^\/api\/sentinel\/playbooks\/([^/]+)$/);
    if (req.method === 'PUT' && playbookMatch) {
      try {
        const input = await bodyJson(req, 12_000);
        const playbook = await rotationService.upsertCustomPlaybook({ ...input, id: decodeURIComponent(playbookMatch[1]) });
        json(res, 200, { ok: true, playbook });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/sentinel/rotations') {
      json(res, 200, { ok: true, rotations: rotationService.listJobs() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/rotations/propose') {
      try {
        const input = await bodyJson(req, 8_000);
        const job = input?.findingId ? await sentinelAgent.proposeReviewedFinding(input.findingId, input.entryId) : await rotationService.proposeRotation({
          entryId: input?.entryId,
          reason: input?.reason || 'manual_rotation',
          findingId: input?.findingId || null,
          mode: input?.mode === 'guided' ? 'guided' : 'browser',
          customPassword: input?.customPassword || null,
        });
        json(res, 201, { ok: true, job });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/sentinel/rotations/propose-batch') {
      try {
        const input = await bodyJson(req, 8_000, true);
        let entryIds = Array.isArray(input?.entryIds) ? input.entryIds : [];
        if (!entryIds.length) {
          const openReused = new Set(
            sentinelAgent.listFindings({ status: 'open' })
              .filter(f => f.kind === 'password_reused' || f.passwordExposed)
              .map(f => f.entryId)
              .filter(Boolean),
          );
          entryIds = vault.listEntriesSafe()
            .filter(e => e.breachStatus === 'breached' || e.breachStatus === 'pwned' || openReused.has(e.id))
            .map(e => e.id);
        }
        const result = await rotationService.proposeBatchRotation({
          entryIds,
          reason: input?.reason || 'batch_breach_rotation',
          mode: input?.mode === 'guided' ? 'guided' : 'browser',
        });
        json(res, 201, { ok: true, ...result, rotations: rotationService.listJobs() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const rotApproveMatch = path.match(/^\/api\/sentinel\/rotations\/([^/]+)\/approve$/);
    if (req.method === 'POST' && rotApproveMatch) {
      try {
        const input = await bodyJson(req, 4_000);
        const job = await rotationService.approveAndRun(decodeURIComponent(rotApproveMatch[1]), {
          approvalHash: input?.approvalHash,
          allowEmailOtp: Boolean(input?.allowEmailOtp),
          dryRun: Boolean(input?.dryRun),
        });
        json(res, 200, { ok: true, job });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const rotManualMatch = path.match(/^\/api\/sentinel\/rotations\/([^/]+)\/complete-manual$/);
    if (req.method === 'POST' && rotManualMatch) {
      try {
        const job = await rotationService.completeManualHandoff(decodeURIComponent(rotManualMatch[1]));
        json(res, 200, { ok: true, job });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const rotAbortMatch = path.match(/^\/api\/sentinel\/rotations\/([^/]+)\/abort$/);
    if (req.method === 'POST' && rotAbortMatch) {
      try {
        const job = await rotationService.abortRotation(decodeURIComponent(rotAbortMatch[1]));
        json(res, 200, { ok: true, job });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    return false;
  };
}
