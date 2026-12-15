// Modular HTTP API Routes for Track 1: Live Household Automation (v8.20.0)
// - GET  /api/automation/household/status
// - POST /api/automation/deadlines/check-reminders
// - POST /api/automation/elspot/rules
// - POST /api/automation/elspot/rules/:id/toggle
// - DELETE /api/automation/elspot/rules/:id
// - POST /api/automation/elspot/evaluate
// - POST /api/automation/elspot/proposals/:id/approve
// - POST /api/automation/elspot/proposals/:id/decline

export function createV820HouseholdAutomationRoutes({
  json,
  bodyJson,
  householdAutomation,
}) {
  return async function handleV820HouseholdAutomationRoutes(req, res, path) {
    if (!path.startsWith('/api/automation/')) return false;
    if (!householdAutomation) {
      json(res, 503, { error: 'Husstands-automatisering er ikke aktiveret.' });
      return true;
    }

    if (req.method === 'GET' && path === '/api/automation/household/status') {
      try {
        json(res, 200, await householdAutomation.status());
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/automation/deadlines/check-reminders') {
      try {
        const input = await bodyJson(req, 4_000).catch(() => ({}));
        const out = await householdAutomation.checkDeadlineReminders({ dryRun: Boolean(input?.dryRun) });
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/automation/elspot/rules') {
      try {
        const input = await bodyJson(req, 8_000);
        const rule = await householdAutomation.upsertElspotRule(input || {});
        json(res, 200, { ok: true, rule, status: await householdAutomation.status() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const ruleToggleMatch = path.match(/^\/api\/automation\/elspot\/rules\/([^/]+)\/toggle$/);
    if (req.method === 'POST' && ruleToggleMatch) {
      try {
        const input = await bodyJson(req, 2_000).catch(() => ({}));
        const rule = await householdAutomation.toggleElspotRule(
          decodeURIComponent(ruleToggleMatch[1]),
          typeof input?.enabled === 'boolean' ? input.enabled : undefined,
        );
        json(res, 200, { ok: true, rule, status: await householdAutomation.status() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const ruleDeleteMatch = path.match(/^\/api\/automation\/elspot\/rules\/([^/]+)$/);
    if (req.method === 'DELETE' && ruleDeleteMatch) {
      try {
        const out = await householdAutomation.deleteElspotRule(decodeURIComponent(ruleDeleteMatch[1]));
        json(res, 200, { ...out, status: await householdAutomation.status() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/automation/elspot/evaluate') {
      try {
        const input = await bodyJson(req, 4_000).catch(() => ({}));
        const out = await householdAutomation.evaluateElspotRules({ dryRun: Boolean(input?.dryRun) });
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 500, { error: error.message });
      }
      return true;
    }

    const propApproveMatch = path.match(/^\/api\/automation\/elspot\/proposals\/([^/]+)\/approve$/);
    if (req.method === 'POST' && propApproveMatch) {
      try {
        const out = await householdAutomation.approveElspotProposal(decodeURIComponent(propApproveMatch[1]));
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const propDeclineMatch = path.match(/^\/api\/automation\/elspot\/proposals\/([^/]+)\/decline$/);
    if (req.method === 'POST' && propDeclineMatch) {
      try {
        const out = await householdAutomation.declineElspotProposal(decodeURIComponent(propDeclineMatch[1]));
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    return false;
  };
}
