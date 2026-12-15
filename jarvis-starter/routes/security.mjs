// Modular Security Audit, Session Revocation, Passkeys (WebAuthn), and Encrypted + Offsite Backup Routes (v8.1.0).

export function createSecurityRoutes({
  json,
  bodyJson,
  headers,
  configVault = null,
  securityAudit = null,
  encryptedBackup = null,
  offsiteBackup = null,
  webAuthnPasskeys = null,
  resolveWebAuthnRp = null,
  getSecurityPosture = null,
  listActiveSessions = null,
  revokeAllSessions = null,
  runDeploymentDoctor = null,
  runLanPortAudit = null,
  buildWeeklyDigest = null,
}) {
  return async function handleSecurityRoutes(req, res, path) {
    if (req.method === 'GET' && path === '/api/security/doctor') {
      if (typeof runDeploymentDoctor !== 'function') {
        json(res, 503, { error: 'Deployment Doctor er ikke tilgængelig.' });
        return true;
      }
      try {
        const report = await runDeploymentDoctor();
        json(res, 200, { ok: true, doctor: report });
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/security/lan/port-audit') {
      if (typeof runLanPortAudit !== 'function') {
        json(res, 503, { error: 'LAN port-audit er ikke tilgængelig.' });
        return true;
      }
      try {
        const result = await runLanPortAudit();
        securityAudit?.record?.('lan_port_audit_run', { hostsAudited: result?.hostsAudited || 0, alertCount: (result?.alerts || []).length });
        json(res, 200, { ok: true, ...result });
      } catch (error) {
        json(res, error.status || 502, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/security/weekly-digest') {
      if (typeof buildWeeklyDigest !== 'function') {
        json(res, 503, { error: 'Ugentlig sikkerheds-digest er ikke tilgængelig.' });
        return true;
      }
      try {
        const digest = await buildWeeklyDigest();
        json(res, 200, { ok: true, digest });
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/security/audit') {
      try {
        const limit = Number(new URL(req.url, 'http://localhost').searchParams.get('limit') || 30);
        const [posture, backups] = await Promise.all([
          typeof getSecurityPosture === 'function' ? getSecurityPosture() : null,
          encryptedBackup ? encryptedBackup.listBackups() : [],
        ]);
        const sessions = typeof listActiveSessions === 'function' ? listActiveSessions() : [];
        json(res, 200, {
          ok: true,
          posture,
          summary: securityAudit ? securityAudit.summary() : null,
          events: securityAudit ? securityAudit.recent(limit) : [],
          sessions,
          backups,
          passkeys: configVault ? configVault.listPasskeys() : [],
          offsiteBackup: configVault ? configVault.offsiteBackupPublic() : null,
        });
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/security/audit/export') {
      try {
        const u = new URL(req.url, 'http://localhost');
        const format = String(u.searchParams.get('format') || 'jsonl').toLowerCase();
        const limit = Math.max(1, Math.min(2000, Number(u.searchParams.get('limit') || 500) || 500));
        const events = securityAudit ? securityAudit.recent(limit) : [];
        if (format === 'csv') {
          const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
          const rows = ['timestamp,severity,event,detail'];
          for (const ev of events) {
            rows.push([
              esc(ev.at || ev.ts || ''),
              esc(ev.severity || 'info'),
              esc(ev.event || ev.action || ''),
              esc(JSON.stringify(ev.detail || ev.meta || {})),
            ].join(','));
          }
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="astinus-security-audit.csv"',
            'Cache-Control': 'no-store',
          });
          res.end(`${rows.join('\n')}\n`);
          return true;
        }
        res.writeHead(200, {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Content-Disposition': 'attachment; filename="astinus-security-audit.jsonl"',
          'Cache-Control': 'no-store',
        });
        res.end(`${events.map(ev => JSON.stringify(ev)).join('\n')}${events.length ? '\n' : ''}`);
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/security/sessions/revoke-all') {
      if (typeof revokeAllSessions !== 'function') {
        json(res, 503, { error: 'Sessionsstyring er ikke tilgængelig.' });
        return true;
      }
      const revokedCount = revokeAllSessions();
      securityAudit?.record?.('sessions_revoked_all', { revokedCount }, { severity: 'warn' });
      json(res, 200, { ok: true, revokedCount });
      return true;
    }

    // Passwordless Passkeys (WebAuthn / Face ID / Touch ID) — Owner management
    if (req.method === 'GET' && path === '/api/security/passkeys') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      json(res, 200, { ok: true, passkeys: configVault.listPasskeys() });
      return true;
    }

    if (req.method === 'POST' && path === '/api/security/passkeys/register/options') {
      if (!configVault || !webAuthnPasskeys || typeof resolveWebAuthnRp !== 'function') {
        json(res, 503, { error: 'Passkey-modulet er ikke tilgængeligt.' });
        return true;
      }
      try {
        const { rpId, origin } = resolveWebAuthnRp(req, process.env.JARVIS_TRUST_PROXY === 'yes');
        const options = webAuthnPasskeys.beginRegistration({
          rpId,
          origin,
          existingPasskeys: configVault.storedPasskeysInternal(),
        });
        json(res, 200, { ok: true, options });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/security/passkeys/register/verify') {
      if (!configVault || !webAuthnPasskeys) {
        json(res, 503, { error: 'Passkey-modulet er ikke tilgængeligt.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 32_000);
        const verified = webAuthnPasskeys.verifyRegistration({
          challenge: input?.challenge,
          response: input?.response,
          label: input?.label || 'Min enhed',
        });
        const saved = await configVault.addPasskey(verified);
        securityAudit?.record?.('passkey_registered', { label: saved?.label, alg: saved?.alg });
        json(res, 201, { ok: true, passkey: saved, passkeys: configVault.listPasskeys() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const passkeyDelete = path.match(/^\/api\/security\/passkeys\/([^/]+)$/);
    if (req.method === 'DELETE' && passkeyDelete) {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const removed = await configVault.deletePasskey(decodeURIComponent(passkeyDelete[1]));
        securityAudit?.record?.('passkey_deleted', { id: removed.id }, { severity: 'warn' });
        json(res, 200, { ok: true, ...removed, passkeys: configVault.listPasskeys() });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    // Offsite Encrypted Backup Sync (WebDAV / Synology / Nextcloud / HTTP PUT)
    if (req.method === 'POST' && path === '/api/security/backups/offsite/config') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 8_000);
        const offsiteBackupCfg = await configVault.updateOffsiteBackup(input || {});
        securityAudit?.record?.('backup_offsite_configured', { enabled: offsiteBackupCfg.enabled, provider: offsiteBackupCfg.provider });
        json(res, 200, { ok: true, offsiteBackup: offsiteBackupCfg });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/security/backups/offsite/test') {
      if (!offsiteBackup) {
        json(res, 503, { error: 'Offsite backup-klient er ikke tilgængelig.' });
        return true;
      }
      try {
        const result = await offsiteBackup.testConnection();
        json(res, 200, result);
      } catch (error) {
        json(res, error.status || 502, { error: error.message });
      }
      return true;
    }

    const backupSync = path.match(/^\/api\/security\/backups\/([^/]+)\/sync$/);
    if (req.method === 'POST' && backupSync) {
      if (!encryptedBackup || !offsiteBackup) {
        json(res, 503, { error: 'Backup- eller offsite-tjeneste er ikke tilgængelig.' });
        return true;
      }
      try {
        const { filename, content } = await encryptedBackup.readBackupRaw(decodeURIComponent(backupSync[1]));
        const synced = await offsiteBackup.uploadBackup({ filename, content });
        json(res, 200, {
          ...synced,
          offsiteBackup: configVault ? configVault.offsiteBackupPublic() : null,
        });
      } catch (error) {
        json(res, error.status || 502, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/security/backups') {
      if (!encryptedBackup) {
        json(res, 503, { error: 'Krypteret backup-tjeneste er ikke tilgængelig.' });
        return true;
      }
      try {
        json(res, 200, {
          ok: true,
          backups: await encryptedBackup.listBackups(),
          offsiteBackup: configVault ? configVault.offsiteBackupPublic() : null,
        });
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/security/backups') {
      if (!encryptedBackup) {
        json(res, 503, { error: 'Krypteret backup-tjeneste er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 4_000, true);
        const backup = await encryptedBackup.createBackup({ label: input?.label || 'manual' });
        const backups = await encryptedBackup.listBackups();
        const posture = typeof getSecurityPosture === 'function' ? await getSecurityPosture() : null;
        json(res, 201, { ok: true, backup, backups, posture });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const backupVerify = path.match(/^\/api\/security\/backups\/([^/]+)\/verify$/);
    if (req.method === 'POST' && backupVerify) {
      if (!encryptedBackup) {
        json(res, 503, { error: 'Krypteret backup-tjeneste er ikke tilgængelig.' });
        return true;
      }
      try {
        const verification = await encryptedBackup.verifyBackup(decodeURIComponent(backupVerify[1]));
        json(res, 200, verification);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const backupDownload = path.match(/^\/api\/security\/backups\/([^/]+)\/download$/);
    if (req.method === 'GET' && backupDownload) {
      if (!encryptedBackup) {
        json(res, 503, { error: 'Krypteret backup-tjeneste er ikke tilgængelig.' });
        return true;
      }
      try {
        const { filename, content } = await encryptedBackup.readBackupRaw(decodeURIComponent(backupDownload[1]));
        const baseHeaders = typeof headers === 'function' ? headers() : {};
        res.writeHead(200, {
          ...baseHeaders,
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
        res.end(content);
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    const backupDelete = path.match(/^\/api\/security\/backups\/([^/]+)$/);
    if (req.method === 'DELETE' && backupDelete) {
      if (!encryptedBackup) {
        json(res, 503, { error: 'Krypteret backup-tjeneste er ikke tilgængelig.' });
        return true;
      }
      try {
        const removed = await encryptedBackup.deleteBackup(decodeURIComponent(backupDelete[1]));
        const backups = await encryptedBackup.listBackups();
        json(res, 200, { ok: true, ...removed, backups });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    return false;
  };
}
