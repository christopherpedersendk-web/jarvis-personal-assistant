// Modular Siri Shortcut & ESP32 Kiosk Edge Routes + Dedicated LAN-Only Kiosk Listener (v8.0.0).
// Allows Home Server deployments (Mini-PC / Raspberry Pi 5) to keep main ASTINUS bound strictly to
// 127.0.0.1 behind Tailscale Serve while exposing ONLY /api/kiosk/snapshot, /api/kiosk/action, and /health
// on a dedicated LAN port for local ESP32-S3 4" touchscreens (zero owner routes exposed on LAN!).

import http from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { executeKioskAction, extractKioskMediaZones, kioskHomeControlAllowed, kioskMediaControlAllowed, kioskTrackControlAvailable, kioskBrightnessControlAvailable, kioskLayoutAllowsHomeAction, extractKioskHomeTargets, selectKioskHomeService, normalizeKioskLayout } from '../kiosk-controller.mjs';

export function createKioskAndSiriHandler({
  json,
  headers,
  bodyJson,
  redactSecrets,
  knownSecrets,
  authenticated,
  clientIpKey,
  checkRateLimit,
  configVault,
  securityAudit,
  providerControl,
  buildLiveKioskSnapshot,
  invokeToolWithJournal,
  handleHomeTool,
  lanAgentClient,
  mutateV5,
  personalTasks,
  quickCapture,
  isQuickCaptureRequest,
  isLlmConfigured,
  playbookDrafts,
  processTextMessage,
  secretary,
  addMessage,
  logError,
  packageVersion,
}) {
  function authenticateKioskRequest(req, { allowOwnerAuth = true, observeFirmware = false } = {}) {
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const presented = bearer || String(req.headers['x-astinus-kiosk-token'] || '').trim();
    if (presented) {
      const device = configVault.authenticateKioskToken(presented, observeFirmware ? { firmwareUserAgent: req.headers['user-agent'] ?? '' } : {});
      if (device) return { ok: true, mode: 'device', device };
    }
    if (allowOwnerAuth && authenticated(req)) {
      const reqUrl = new URL(req.url, 'http://localhost');
      const deviceId = reqUrl.searchParams.get('deviceId') || '';
      const device = deviceId ? configVault.getKioskDeviceInternal(deviceId) : null;
      return {
        ok: true,
        mode: 'owner',
        device: device || {
          id: 'owner-preview',
          name: 'Ejer-forhåndsvisning',
          scopes: ['read:snapshot', 'act:smarthome', 'act:tasks', 'act:playbooks'],
          layoutOverride: null,
        },
      };
    }
    return { ok: false, mode: null, device: null };
  }

  async function handleKioskSnapshot(req, res, { allowOwnerAuth = true } = {}) {
    const kioskReadLimit = checkRateLimit('kiosk-read', clientIpKey(req), 60, 60 * 1000);
    if (!kioskReadLimit.allowed) {
      json(res, 429, { error: 'For mange skærmopdateringer. Prøv igen om lidt.' }, { 'Retry-After': String(kioskReadLimit.retryAfterSec) });
      return true;
    }
    kioskReadLimit.record();
    const auth = authenticateKioskRequest(req, { allowOwnerAuth, observeFirmware: true });
    if (!auth.ok) {
      securityAudit?.record?.('kiosk_auth_failed', { path: '/api/kiosk/snapshot' }, { severity: 'warn', ip: clientIpKey(req) });
      json(res, 401, { error: 'Uautoriseret kiosk-anmodning.' });
      return true;
    }
    try {
      const snapshot = await buildLiveKioskSnapshot({ device: auth.device, includeMedia: auth.mode === 'owner' });
      json(res, 200, snapshot);
    } catch (error) {
      logError('Kiosk snapshot:', error);
      json(res, error.status || 500, { error: error.message });
    }
    return true;
  }

  async function handleKioskAction(req, res, { allowOwnerAuth = true } = {}) {
    const kioskActLimit = checkRateLimit('kiosk-action', clientIpKey(req), 30, 60 * 1000);
    if (!kioskActLimit.allowed) {
      json(res, 429, { error: 'For mange skærmhandlinger. Vent et øjeblik.' }, { 'Retry-After': String(kioskActLimit.retryAfterSec) });
      return true;
    }
    kioskActLimit.record();
    const auth = authenticateKioskRequest(req, { allowOwnerAuth });
    if (!auth.ok) {
      securityAudit?.record?.('kiosk_auth_failed', { path: '/api/kiosk/action' }, { severity: 'warn', ip: clientIpKey(req) });
      json(res, 401, { error: 'Uautoriseret kiosk-anmodning.' });
      return true;
    }
    try {
      const payload = await bodyJson(req, 4_000, true);
      const outcome = await executeKioskAction({
        device: auth.device,
        action: payload || {},
        stopped: providerControl.isStopped(),
        handlers: {
          activateHueScene: sceneId => {
            if (auth.mode === 'device' && !normalizeKioskLayout(auth.device.layoutOverride || configVault.kioskLayout()).pages.some(p =>
              p.widgets.some(w => w.type === 'hue_scene' && w.config.sceneId === sceneId)))
              throw Object.assign(new Error('Scenen findes ikke på denne skærm.'), { status: 403, code: 'KIOSK_ACTION_FORBIDDEN' });
            return invokeToolWithJournal(
              { name: 'activate_hue_scene', call_id: req.headers['x-jarvis-action-id'] || randomUUID() },
              { id: sceneId }, handleHomeTool, 'kiosk');
          },
          setHueLight: args => {
            // No direct Hue light widget authorizes an arbitrary light ID. The
            // household device uses its configured HA tile instead.
            if (auth.mode === 'device')
              throw Object.assign(new Error('Brug en godkendt Home Assistant-knap på denne skærm.'), { status: 403, code: 'KIOSK_ACTION_FORBIDDEN' });
            return invokeToolWithJournal(
              { name: 'set_hue_light', call_id: req.headers['x-jarvis-action-id'] || randomUUID() },
              args, handleHomeTool, 'kiosk');
          },
          homeAssistantAction: async args => {
            const entityId = args.entityId || args.entity_id;
            const action = { domain: args.domain, service: args.service, entityId, requireExplicitAllowlist: true };
            const scope = providerControl.current();
            providerControl.assertAllowed(scope);
            const { config } = await lanAgentClient.getConfig();
            const controlConfig = { ...config, writeConfigured: lanAgentClient.status().writeConfigured };
            if (!kioskHomeControlAllowed(controlConfig, entityId))
              throw Object.assign(new Error('Enheden er ikke eksplicit godkendt til styring.'), { status: 403 });
            let media = null;
            let home = null;
            if (args.domain === 'media_player') {
              media = extractKioskMediaZones(await lanAgentClient.homeState());
              const zone = media.zones.find(row => row.entityId === entityId);
              const isTrack = ['media_next_track', 'media_previous_track'].includes(args.service);
              if (!media.available || media.stale || !zone || zone.state === 'unavailable'
                  || (args.service === 'volume_set' ? zone.volumePct === null
                    || !['playing','paused','buffering'].includes(zone.state) : isTrack ? !kioskTrackControlAvailable(controlConfig, zone, args.service) : zone.desiredService !== args.service))
                throw Object.assign(new Error('Sonos-status har ændret sig. Opdatér visningen.'), { status: 409 });
              if (!kioskMediaControlAllowed(controlConfig, zone))
                throw Object.assign(new Error('En eller flere grupperede Sonos-zoner er ikke godkendt til styring.'), { status: 403 });
              action.requiredMediaGroup = zone.groupMembers;
              if (args.service === 'volume_set') {
                if (args.expectedVolumePct !== undefined && zone.volumePct !== args.expectedVolumePct)
                  throw Object.assign(new Error('Lydstyrken er ændret. Opdatér visningen.'), { status: 409 });
                action.volumeLevel = args.volumeLevel;
              }
              else if (isTrack) action.expectedTrackRef = args.expectedTrackRef;
              else if (!['media_play','media_pause'].includes(args.service))
                throw Object.assign(new Error('Musikhandlingen er ikke tilladt.'), { status: 403 });
            } else if (!((['light','switch'].includes(args.domain) && ['turn_on','turn_off'].includes(args.service))
                || (args.domain === 'scene' && args.service === 'turn_on'))) {
              throw Object.assign(new Error('Handlingen er ikke tilladt fra kiosk.'), { status: 403 });
            } else {
              home = extractKioskHomeTargets(await lanAgentClient.homeState());
              if (args.brightnessPct !== undefined) {
                const target = home.targets.find(t=>t.entityId===entityId);
                if (!home.available || home.stale || !kioskBrightnessControlAvailable(controlConfig,target)
                    || target.brightnessPct !== args.expectedBrightnessPct)
                  throw Object.assign(new Error('Lysstyrken er ændret eller kan ikke styres. Opdatér visningen.'), { status: 409 });
                action.brightnessPct = args.brightnessPct;
                action.expectedBrightnessPct = args.expectedBrightnessPct;
              } else if (selectKioskHomeService(home, entityId, args.service) !== args.service)
                throw Object.assign(new Error('Enhedens status er ændret eller ukendt. Opdatér visningen.'), { status: 409 });
            }
            // Reauthenticate after async reads. Revoked device tokens/scopes and
            // removed or retargeted tiles must not authorize a late write.
            const fresh = authenticateKioskRequest(req, { allowOwnerAuth });
            if (!fresh.ok || fresh.mode !== auth.mode || fresh.device.id !== auth.device.id
                || !fresh.device.scopes.includes('act:smarthome'))
              throw Object.assign(new Error('Skærmens adgang er ændret.'), { status: 403 });
            if (fresh.mode === 'device' && !kioskLayoutAllowsHomeAction(fresh.device.layoutOverride || configVault.kioskLayout(), action, media, home))
              throw Object.assign(new Error('Handlingen findes ikke på denne skærm.'), { status: 403, code: 'KIOSK_ACTION_FORBIDDEN' });
            providerControl.assertAllowed(scope);
            // Never report an ambiguous provider outcome as confirmed.
            let result;
            try { result = await lanAgentClient.homeAction(action); }
            catch { throw Object.assign(new Error('Handlingsresultat ukendt. Opdatér status før nyt forsøg.'), { status: 502, code: 'KIOSK_ACTION_UNKNOWN' }); }
            if (result?.ok !== true || result.entityId !== entityId || result.service !== args.service || result.domain !== args.domain || (args.brightnessPct !== undefined && result.brightnessPct !== args.brightnessPct))
              throw Object.assign(new Error('Handlingsresultat ukendt. Opdatér status før nyt forsøg.'), { status: 502, code: 'KIOSK_ACTION_UNKNOWN' });
            return result;
          },
          completeTask: taskId => mutateV5(['personalTasks'], () => personalTasks.complete(taskId)),
          quickCapture: text => quickCapture.capture(text, { sourceChannel: 'kiosk' }),
          runPlaybook: async playbookId => {
            if (!isLlmConfigured()) {
              throw Object.assign(new Error('Ingen AI-udbyder er konfigureret til playbooks.'), { status: 503 });
            }
            const { playbook, prompt } = await playbookDrafts.prepareExecution(playbookId);
            const reply = await processTextMessage(prompt, 'kiosk', 'owner');
            if (secretary?.addInbox) {
              await secretary.addInbox({ title: `Kiosk Playbook · ${playbook.title}`, kind: 'playbook', text: String(reply || '').slice(0, 1800) }).catch(() => {});
            }
            return { playbook, reply };
          },
        },
      });
      json(res, 200, outcome);
    } catch (error) {
      if (error.code === 'KIOSK_SCOPE_DENIED' || error.code === 'KIOSK_ACTION_FORBIDDEN') {
        securityAudit?.record?.('kiosk_scope_denied', { device: auth.device?.name || 'unknown', code: error.code }, { severity: 'warn', ip: clientIpKey(req) });
      }
      logError('Kiosk handling:', error);
      json(res, error.code === 'ASSISTANT_STOPPED' ? 409 : (error.status || 400), { error: error.message, ...(error.code ? { code: error.code } : {}) });
    }
    return true;
  }

  async function handleSiri(req, res) {
    const siriLimit = checkRateLimit('siri', clientIpKey(req), 30, 60 * 1000);
    if (!siriLimit.allowed) {
      json(res, 429, { error: 'For mange Siri-kald. Prøv igen om et øjeblik.' }, { 'Retry-After': String(siriLimit.retryAfterSec) });
      return true;
    }
    siriLimit.record();
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const presented = bearer || String(req.headers['x-astinus-siri-token'] || '').trim();
    const configuredSiri = String(process.env.ASTINUS_SIRI_TOKEN || '').trim();
    const validDedicated = configuredSiri.length >= 16 && presented.length > 0 && timingSafeEqual(
      createHash('sha256').update(configuredSiri).digest(),
      createHash('sha256').update(presented).digest(),
    );
    if (!validDedicated && !authenticated(req)) {
      securityAudit?.record?.('siri_auth_failed', {}, { severity: 'warn', ip: clientIpKey(req) });
      json(res, 401, { error: 'Uautoriseret Siri-anmodning.' });
      return true;
    }
    try {
      const payload = await bodyJson(req, 4_000, true);
      const rawPrompt = String(payload?.prompt ?? payload?.text ?? payload?.query ?? '').trim().slice(0, 1000);
      if (!rawPrompt) {
        json(res, 400, { error: 'Angiv en besked i prompt/text.' });
        return true;
      }
      const toSpoken = text => String(text || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[*_`#>~]+/g, ' ')
        .replace(/^\s*[-•]\s+/gm, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 480);

      let reply = '';
      let quickCaptured = false;
      if (typeof isQuickCaptureRequest === 'function' && isQuickCaptureRequest(rawPrompt) && quickCapture) {
        const captured = await quickCapture.capture(rawPrompt, { sourceChannel: 'siri' });
        reply = `Fanget ${captured.count} punkt(er): ${captured.summary}`;
        quickCaptured = true;
        await addMessage('user', `🎙️ ${rawPrompt}`, 'siri');
        await addMessage('assistant', reply, 'siri');
      } else {
        if (!isLlmConfigured()) {
          json(res, 503, { error: 'Ingen AI-udbyder er konfigureret til Siri-svar.' });
          return true;
        }
        reply = await processTextMessage(rawPrompt, 'siri', 'owner');
      }
      const spokenText = toSpoken(reply) || 'Det er noteret.';
      if (String(req.headers.accept || '').toLowerCase().includes('text/plain')) {
        res.writeHead(200, headers({ 'Content-Type': 'text/plain; charset=utf-8' }));
        res.end(redactSecrets(spokenText, knownSecrets()));
        return true;
      }
      json(res, 200, { ok: true, spokenText, reply, quickCaptured, channel: 'siri' });
    } catch (error) {
      logError('Siri-kald:', error);
      json(res, error.code === 'ASSISTANT_STOPPED' ? 409 : (error.status || 400), { error: error.message, code: error.code });
    }
    return true;
  }

  async function handleMainEdgeRoutes(req, res, path) {
    if (req.method === 'POST' && path === '/api/siri') return await handleSiri(req, res);
    if (req.method === 'GET' && path === '/api/kiosk/snapshot') return await handleKioskSnapshot(req, res, { allowOwnerAuth: true });
    if (req.method === 'POST' && path === '/api/kiosk/action') return await handleKioskAction(req, res, { allowOwnerAuth: true });
    return false;
  }

  /**
   * Dedicated LAN-Only Kiosk HTTP server for Home Server deployments (Mini-PC / Raspberry Pi 5).
   * Exposes ONLY /health, GET /api/kiosk/snapshot, and POST /api/kiosk/action — accepts ONLY scoped
   * kiosk device tokens (never owner cookies/master token!) and returns 404 on every other path.
   */
  function createLanKioskServer() {
    return http.createServer(async (req, res) => {
      try {
        const path = new URL(req.url, 'http://localhost').pathname;
        if (req.method === 'GET' && path === '/health') {
          return json(res, 200, { ok: true, mode: 'lan-kiosk-only', version: packageVersion });
        }
        if (req.method === 'GET' && path === '/api/kiosk/snapshot') {
          return await handleKioskSnapshot(req, res, { allowOwnerAuth: false });
        }
        if (req.method === 'POST' && path === '/api/kiosk/action') {
          return await handleKioskAction(req, res, { allowOwnerAuth: false });
        }
        return json(res, 404, { error: 'Ikke fundet på LAN kiosk-porten.' });
      } catch (error) {
        logError('LAN Kiosk fejl:', error);
        if (!res.headersSent) json(res, 500, { error: 'Intern kiosk-fejl.' });
      }
    });
  }

  return {
    handleMainEdgeRoutes,
    createLanKioskServer,
  };
}
