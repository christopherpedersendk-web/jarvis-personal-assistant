export function createSelfDevelopmentRoutes({
  json,
  bodyJson,
  selfDevelopment,
  codexBridge,
  codeAgent,
  EDITABLE_FILES,
  projectAgent,
  developmentService,
  updates,
}) {
  return async function handleSelfDevelopmentRoutes(req, res, path) {
    if (path === '/api/self-development/codex' && req.method === 'GET') {
      json(res, 200, { enabled: Boolean(codexBridge), jobs: codexBridge?.list() || [] });
      return true;
    }
    if (path === '/api/self-development' && req.method === 'GET') {
      json(res, 200, { status: selfDevelopment.status(), jobs: selfDevelopment.rows() });
      return true;
    }
    if (path === '/api/self-development' && req.method === 'POST') {
      try {
        json(res, 201, { job: await selfDevelopment.prepare(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (path === '/api/self-development/drafts' && req.method === 'POST') {
      try {
        json(res, 201, { job: await selfDevelopment.saveDraft(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const selfDraft = path.match(/^\/api\/self-development\/([0-9a-f-]{36})\/(draft|cancel)$/);
    if (selfDraft && req.method === 'POST') {
      try {
        const input = await bodyJson(req);
        const job = selfDraft[2] === 'cancel'
          ? await selfDevelopment.cancelDraft(selfDraft[1], input)
          : await selfDevelopment.saveDraft(input.task, { id: selfDraft[1], expectedRevision: input.expectedRevision });
        json(res, 200, { job });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }
    const selfApproval = path.match(/^\/api\/self-development\/([0-9a-f-]{36})\/approve$/);
    if (selfApproval && req.method === 'GET') {
      json(res, 200, await selfDevelopment.verifyApproval(selfApproval[1]));
      return true;
    }
    if (selfApproval && req.method === 'POST') {
      // M18.4 agent auto-approval is permanently disabled per owner decision:
      // all PR merges and releases require manual owner review.
      json(res, 403, {
        error: 'Agentens egen releasegodkendelse er permanent deaktiveret. Gennemgå og merge PR manuelt.',
      });
      return true;
    }

    if (req.method === 'GET' && path === '/api/updates') {
      json(res, 200, { ...updates.snapshot(), ...(typeof updates.deploymentStatus === 'function' ? { deployment: await updates.deploymentStatus() } : {}) });
      return true;
    }
    if (req.method === 'POST' && path === '/api/updates/action') {
      try {
        const input = await bodyJson(req);
        if (
          ['stage', 'approve'].includes(input.action) &&
          (typeof input.version !== 'string' ||
            !/^v\d+\.\d+\.\d+$/.test(input.version) ||
            typeof input.expectedSha !== 'string' ||
            !/^[0-9a-f]{40}$/.test(input.expectedSha))
        ) {
          json(res, 409, {
            error: 'Genindlæs og gennemgå den præcise version og commit før handlingen.',
            code: 'UPDATE_REVIEW_REQUIRED',
          });
          return true;
        }
        if (input.action === 'stage' && input.sync !== true && typeof updates.startStageAsync === 'function') {
          const accepted = updates.startStageAsync(input.version, input.expectedSha);
          json(res, 202, accepted);
          return true;
        }
        const result = input.action === 'check'
          ? await updates.check()
          : input.action === 'stage'
            ? await updates.stage(input.version, input.expectedSha)
            : input.action === 'approve'
              ? await updates.approve(input.version, input.expectedSha, input.expectedTestedAt)
              : null;
        if (!result) {
          json(res, 400, { error: 'Ukendt opdateringshandling.' });
          return true;
        }
        json(res, 200, result);
      } catch (error) {
        json(res, error.status || 409, { error: error.message, code: error.code });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/projects') {
      json(res, 200, {
        projects: projectAgent.list(),
        archived: projectAgent.archived(),
        npmInstallEnabled: process.env.JARVIS_ALLOW_NPM_INSTALL === 'yes',
      });
      return true;
    }
    if (req.method === 'POST' && path === '/api/projects') {
      try {
        json(res, 201, { project: await projectAgent.create(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const projectItem = path.match(/^\/api\/projects\/([0-9a-f-]{36})$/);
    if (req.method === 'DELETE' && projectItem) {
      try {
        json(res, 200, await projectAgent.archive(projectItem[1], await bodyJson(req, 12_000, true)));
      } catch (error) {
        json(res, error.status || 400, { error: error.message, code: error.code });
      }
      return true;
    }
    const projectRestore = path.match(/^\/api\/projects\/([0-9a-f-]{36})\/restore$/);
    if (req.method === 'POST' && projectRestore) {
      try {
        json(res, 200, { project: await projectAgent.restore(projectRestore[1]) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && projectItem) {
      try {
        json(res, 200, { project: await projectAgent.inspect(projectItem[1]) });
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }
    const projectDevelop = path.match(/^\/api\/projects\/([0-9a-f-]{36})\/develop$/);
    if (req.method === 'POST' && projectDevelop) {
      try {
        const input = await bodyJson(req);
        const result = await developmentService.developAndRepair(projectDevelop[1], input.request, input);
        json(res, 200, {
          ...result,
          changedFiles: [...new Set(result.changes.flatMap(x => x.files))],
          packagesAwaitingApproval: result.project.pendingPackages,
        });
      } catch (error) {
        json(res, error.status || 400, { error: error.message, code: error.code });
      }
      return true;
    }
    const projectTest = path.match(/^\/api\/projects\/([0-9a-f-]{36})\/test$/);
    if (req.method === 'POST' && projectTest) {
      try {
        json(res, 200, { test: await developmentService.test(projectTest[1], await bodyJson(req, 12_000, true)) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message, code: error.code });
      }
      return true;
    }
    const projectInstall = path.match(/^\/api\/projects\/([0-9a-f-]{36})\/install$/);
    if (req.method === 'POST' && projectInstall) {
      try {
        const input = await bodyJson(req);
        json(res, 200, {
          project: await projectAgent.install(
            projectInstall[1],
            input.packages,
            input.expectedRevision,
            input.expectedContentHash
          ),
        });
      } catch (error) {
        json(res, error.status || 400, {
          error: error.message,
          code: error.code,
          dependencyReview: error.dependencyReview,
        });
      }
      return true;
    }
    const projectRollback = path.match(/^\/api\/projects\/([0-9a-f-]{36})\/rollback$/);
    if (req.method === 'POST' && projectRollback) {
      try {
        json(res, 200, { project: await projectAgent.rollback(projectRollback[1], await bodyJson(req, 12_000, true)) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message, code: error.code });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/code') {
      json(res, 200, { files: EDITABLE_FILES, proposals: codeAgent.list() });
      return true;
    }
    if (req.method === 'POST' && path === '/api/code') {
      try {
        json(res, 201, { proposal: await codeAgent.create(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const codeItem = path.match(/^\/api\/code\/([0-9a-f-]{36})$/);
    if (req.method === 'GET' && codeItem) {
      try {
        json(res, 200, { proposal: codeAgent.inspect(codeItem[1]) });
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }
    const codeAction = path.match(/^\/api\/code\/([0-9a-f-]{36})\/action$/);
    if (req.method === 'POST' && codeAction) {
      try {
        json(res, 200, { proposal: await codeAgent.action(codeAction[1], (await bodyJson(req)).action) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    return false;
  };
}
