// Modular Security Audit, Session Revocation & Encrypted Backup Routes (v8.0.0).

export function createSecurityRoutes({
  json,
  bodyJson,
  headers,
  securityAudit = null,
  encryptedBackup = null,
  getSecurityPosture = null,
  listActiveSessions = null,
  revokeAllSessions = null,
}) {
  return async function handleSecurityRoutes(req, res, path) {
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
        });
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

    if (req.method === 'GET' && path === '/api/security/backups') {
      if (!encryptedBackup) {
        json(res, 503, { error: 'Krypteret backup-tjeneste er ikke tilgængelig.' });
        return true;
      }
      try {
        json(res, 200, { ok: true, backups: await encryptedBackup.listBackups() });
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
