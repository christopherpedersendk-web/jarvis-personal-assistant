import { previewLocalMail } from '../local-mail-preview.mjs';
import { buildLvgl2FirmwareBundle } from '../kiosk-firmware-export.mjs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

export function createSettingsAndIntegrationsRoutes({
  json,
  bodyJson,
  state,
  dataPath,
  packageVersion,
  stateStore,
  getHomeConfig,
  getHueConfig,
  getDiscordConfig,
  getPushConfig,
  persistPrivateSettings,
  smartHome,
  hue,
  validBridgeIp,
  sonosAuth,
  invokeToolWithJournal,
  handleHomeTool,
  skills,
  describeSkill,
  openJarvis,
  validApiKey,
  providerControl,
  discordVoiceEnabled,
  discordVoice,
  integrationCatalog,
  discord,
  discordChannels,
  googleCalendar,
  nemlig,
  proactive,
  settingsReview,
  mutateV5,
  systemHealth,
  recoveryCentre,
  lanAgentClient,
  buildHomeNetworkHealth,
  rejseplanenClient,
  priceWatchService,
  openClawSkillPolicy,
  energyWeatherClient,
  topicBriefings,
  subscriptionTracker,
  emailTriage,
  ollamaClient,
  quickCapture,
  taskEngine,
  settingsSnapshot,
  currentSettingsValues,
  checkedHttpsUrl,
  validateDiscordConfig,
  actionJournal,
  notificationsEnabled,
  sendPushover,
  getLastTestNotificationAt,
  setLastTestNotificationAt,
  configVault = null,
  applyVaultEnv = null,
  baseProcessEnv = process.env,
  buildLiveKioskSnapshot = null,
  renderEspHomeYaml = null,
  securityAudit = null,
}) {
  return async function handleSettingsAndIntegrationsRoutes(req, res, path) {
    if (req.method === 'POST' && path === '/api/discord/voice') {
      try {
        const input = await bodyJson(req);
        const discordConfig = getDiscordConfig();
        if (input.action === 'stop') {
          await discordVoice.stop('owner_web_stop');
        } else if (input.action === 'start') {
          if (!Number.isSafeInteger(input.expectedGeneration)) {
            throw new Error('Hent aktuel stemmestatus før tilslutning.');
          }
          await discordVoice.join({
            ownerId: discordConfig.userId,
            guildId: discordConfig.guildId,
            textChannelId: input.textChannelId,
            expectedGeneration: input.expectedGeneration,
          });
        } else {
          throw new Error('Vælg start eller stop.');
        }
        json(res, 200, discordVoice.snapshot());
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/smart-home') {
      json(res, 200, smartHome.snapshot(getHomeConfig()));
      return true;
    }
    if (req.method === 'GET' && path === '/api/smart-home/hue/settings') {
      const hueConfig = getHueConfig();
      json(res, 200, {
        bridgeIp: hueConfig.bridgeIp,
        paired: Boolean(hueConfig.applicationKey && hueConfig.certificateFingerprint),
        ...hue.status(hueConfig),
      });
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/hue/settings') {
      try {
        const input = await bodyJson(req);
        if (!validBridgeIp(input.bridgeIp)) throw new Error('Angiv en privat IPv4-adresse til Hue Bridge.');
        await persistPrivateSettings(next => {
          if (next.hue.bridgeIp !== input.bridgeIp) {
            next.hue = { bridgeIp: input.bridgeIp, applicationKey: '', certificateFingerprint: '' };
          }
        });
        json(res, 200, { ok: true, paired: Boolean(getHueConfig().applicationKey) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/hue/pair') {
      try {
        const hueConfig = getHueConfig();
        if (!validBridgeIp(hueConfig.bridgeIp)) throw new Error('Gem først Hue Bridges lokale IP-adresse.');
        const requested = { ...hueConfig };
        const paired = await hue.pair(requested.bridgeIp, requested.certificateFingerprint);
        await persistPrivateSettings(next => {
          if (
            next.hue.bridgeIp !== requested.bridgeIp ||
            next.hue.certificateFingerprint !== requested.certificateFingerprint
          ) {
            throw new Error('Hue Bridge-indstillingerne blev ændret under parringen. Prøv igen.');
          }
          next.hue = paired;
        });
        json(res, 200, { ok: true, paired: true });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/smart-home/hue/resources') {
      try {
        json(res, 200, await hue.resources(getHueConfig()));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/hue/control') {
      try {
        json(
          res,
          200,
          await invokeToolWithJournal(
            { name: 'set_hue_light', call_id: req.headers['x-jarvis-action-id'] || randomUUID() },
            await bodyJson(req),
            handleHomeTool,
            'web'
          )
        );
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/hue/scene') {
      try {
        json(
          res,
          200,
          await invokeToolWithJournal(
            { name: 'activate_hue_scene', call_id: req.headers['x-jarvis-action-id'] || randomUUID() },
            await bodyJson(req),
            handleHomeTool,
            'web'
          )
        );
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/sonos/connect') {
      try {
        const login = sonosAuth.begin();
        res.setHeader('Set-Cookie', login.cookie);
        json(res, 200, { url: login.url });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/smart-home/sonos/groups') {
      try {
        json(res, 200, await smartHome.sonosGroups(getHomeConfig()));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/sonos/action') {
      try {
        json(
          res,
          200,
          await invokeToolWithJournal(
            { name: 'sonos_control', call_id: req.headers['x-jarvis-action-id'] || randomUUID() },
            await bodyJson(req),
            (_name, args) => smartHome.sonos(getHomeConfig(), args),
            'web'
          )
        );
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/test-event') {
      try {
        json(res, 201, {
          event: await smartHome.event({ source: 'test', kind: 'doorbell', label: 'Test: nogen ringer på døren' }),
        });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/smart-home/settings') {
      const homeConfig = getHomeConfig();
      json(res, 200, {
        hasSonosToken: Boolean(homeConfig.sonosToken),
        sonosHouseholdId: homeConfig.sonosHouseholdId,
        ...sonosAuth.status(),
      });
      return true;
    }
    if (req.method === 'POST' && path === '/api/smart-home/settings') {
      try {
        const input = await bodyJson(req);
        if (input.sonosToken && (typeof input.sonosToken !== 'string' || input.sonosToken.length > 4096)) {
          throw new Error('Ugyldigt token.');
        }
        if (
          input.sonosHouseholdId !== undefined &&
          (typeof input.sonosHouseholdId !== 'string' || !/^[A-Za-z0-9_-]{0,120}$/.test(input.sonosHouseholdId))
        ) {
          throw new Error('Ugyldigt household-ID.');
        }
        await persistPrivateSettings(next => {
          next.smartHome = {
            ...next.smartHome,
            sonosToken: input.clearSonosToken ? '' : input.sonosToken?.trim() || next.smartHome.sonosToken,
            sonosHouseholdId: input.sonosHouseholdId ?? next.smartHome.sonosHouseholdId,
          };
          if (input.clearSonosToken || input.sonosToken?.trim()) {
            Object.assign(next.smartHome, {
              sonosRefreshToken: '',
              sonosExpiresAt: null,
              sonosAuthRevision: randomUUID(),
            });
          }
        });
        json(res, 200, { ok: true, hasSonosToken: Boolean(getHomeConfig().sonosToken) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/skills') {
      await openJarvis.inspect();
      const environment = {
        openJarvis: openJarvis.status(),
        modelConfigured: validApiKey,
        stopped: providerControl.snapshot().stopped,
        voiceEnabled: discordVoiceEnabled,
      };
      json(res, 200, {
        skills: skills.catalog().map(item => ({
          ...item,
          ...describeSkill({ ...skills.resolve(item.name, item.version), current: item.current }, environment),
        })),
      });
      return true;
    }
    const skillDetail = path.match(/^\/api\/skills\/([a-z0-9-]{1,80})\/(\d+\.\d+\.\d+)$/);
    if (req.method === 'GET' && skillDetail) {
      try {
        json(res, 200, { skill: skills.detail(skillDetail[1], skillDetail[2]) });
      } catch (error) {
        json(res, error.status || 404, { error: error.message, code: error.code });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/integrations') {
      const discordConfig = getDiscordConfig();
      const hueConfig = getHueConfig();
      const homeConfig = getHomeConfig();
      json(res, 200, {
        integrations: integrationCatalog({
          discordStatus: discord.snapshot().status,
          discordConfigured: Boolean(discordConfig.enabled && discordConfig.token),
          discordSnapshot: { ...discord.snapshot(), channelManagement: discordChannels.status() },
          googleCalendarStatus: googleCalendar.status(),
          huePaired: Boolean(hueConfig.applicationKey && hueConfig.certificateFingerprint),
          sonosConfigured: Boolean(homeConfig.sonosToken),
          hueStatus: hue.status(hueConfig),
          sonosStatus: smartHome.snapshot(homeConfig).sonos,
          googleCalendarConnected: googleCalendar.status().connected,
          googleCalendarConfigured: googleCalendar.configured(),
          nemligStatus: nemlig.status(),
        }),
      });
      return true;
    }

    if (req.method === 'GET' && path === '/api/proactive') {
      json(res, 200, {
        settings: { ...proactive.settings(), basis: settingsReview.basis('proactive', proactive.settings()) },
        agenda: proactive.preview(),
        history: proactive.history(),
      });
      return true;
    }
    if (req.method === 'POST' && path === '/api/proactive/settings') {
      try {
        const input = await bodyJson(req);
        const configured = await mutateV5(['settings'], () =>
          proactive.configure(
            Object.hasOwn(input, 'patch') ? settingsReview.patch('proactive', proactive.settings(), input) : input
          )
        );
        json(res, 200, {
          ok: true,
          settings: { ...configured, basis: settingsReview.basis('proactive', configured) },
        });
      } catch (error) {
        json(res, error.status || 400, { error: error.message, code: error.code });
      }
      return true;
    }

    if (path === '/api/recovery-centre' && ['GET', 'POST'].includes(req.method)) {
      try {
        const result = req.method === 'GET' ? await recoveryCentre.status()
          : await recoveryCentre.rehearse(await bodyJson(req, 1024));
        json(res, 200, result);
      } catch (error) {
        const code = [400, 409].includes(error.status) ? error.status : 503;
        json(res, code, { error: code === 409 ? 'Backup ændret eller kontrol i gang. Genindlæs status.'
          : 'Kontrollen kunne ikke bekræftes. Kontrollér backup, lager og adgang lokalt.' });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/system-health') {
      json(
        res,
        200,
        await systemHealth({
          discord,
          taskEngine,
          dataDirectory: dirname(dataPath),
          version: packageVersion,
          publicationUncertain: stateStore.uncertain,
        })
      );
      return true;
    }

    if (req.method === 'GET' && path === '/api/home-network-health') {
      const lanStatus = lanAgentClient?.status?.() || { configured: false };
      if (!lanStatus.configured) {
        json(res, 200, buildHomeNetworkHealth({ configured: false }));
        return true;
      }
      const [lanHealth, pihole, securityAlerts, homeState] = await Promise.all([
        lanAgentClient.health().catch(() => null),
        lanAgentClient.piholeSummary().catch(() => null),
        lanAgentClient.securityAlerts().catch(() => null),
        lanAgentClient.homeState().catch(() => null),
      ]);
      json(
        res,
        200,
        buildHomeNetworkHealth({
          configured: true,
          lanHealth,
          pihole,
          securityAlerts,
          homeState,
        })
      );
      return true;
    }

    if (req.method === 'GET' && path === '/api/home-network/lan') {
      const lanStatus = lanAgentClient?.status?.() || { configured: false, writeConfigured: false, endpoint: null };
      if (!lanStatus.configured) {
        json(res, 200, {
          ok: true,
          status: { ...lanStatus, connection: 'unconfigured', unavailable: [] },
          config: null,
          devices: { total: 0, unknownCount: 0, devices: [] },
          pushed: { items: [], blockedDomains: [] },
          homeState: { configured: false, entities: [] },
          pihole: { configured: false, summary: null, blockedDomains: [] },
        });
        return true;
      }
      const probes = [
        ['devices', () => lanAgentClient.lanDevices(), { total: 0, unknownCount: 0, devices: [] }],
        ['pushed', () => lanAgentClient.listPushedItems(), { items: [], blockedDomains: [] }],
        ['config', () => lanAgentClient.getConfig(), null],
        ['home', () => lanAgentClient.homeState(), { configured: false, entities: [] }],
        ['pihole', () => lanAgentClient.piholeSummary(), { configured: false, summary: null, blockedDomains: [] }],
      ];
      const results = await Promise.allSettled(probes.map(async ([, read]) => read()));
      const unavailable = [];
      const [devices, pushed, cfgRes, homeState, pihole] = results.map((result, index) => {
        if (result.status === 'fulfilled' && result.value && result.value.ok !== false) return result.value;
        unavailable.push(probes[index][0]);
        return probes[index][2];
      });
      const connection = unavailable.length === probes.length ? 'offline' : unavailable.length ? 'degraded' : 'connected';
      json(res, 200, {
        ok: true,
        status: { ...lanStatus, connection, unavailable, checkedAt: new Date().toISOString() },
        config: cfgRes?.config || null,
        devices,
        pushed,
        homeState,
        pihole,
      });
      return true;
    }

    if (req.method === 'GET' && path === '/api/home-network/config') {
      const lanStatus = lanAgentClient?.status?.() || { configured: false, writeConfigured: false, endpoint: null };
      if (!lanStatus.configured) {
        json(res, 200, { ok: true, status: lanStatus, config: null });
        return true;
      }
      try {
        const out = await lanAgentClient.getConfig();
        json(res, 200, { ok: true, status: lanStatus, config: out?.config || null });
      } catch (error) {
        json(res, error.status || 502, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/home-network/config') {
      try {
        const input = await bodyJson(req, 12_000);
        const out = await lanAgentClient.updateConfig({
          ...(Object.hasOwn(input || {}, 'homeAssistantUrl') ? { homeAssistantUrl: input.homeAssistantUrl } : {}),
          ...(Object.hasOwn(input || {}, 'homeAssistantToken') ? { homeAssistantToken: input.homeAssistantToken } : {}),
          ...(Object.hasOwn(input || {}, 'piholeApiUrl') ? { piholeApiUrl: input.piholeApiUrl } : {}),
          ...(Object.hasOwn(input || {}, 'piholeApiToken') ? { piholeApiToken: input.piholeApiToken } : {}),
          ...(typeof input?.allowHomeWrites === 'boolean' ? { allowHomeWrites: input.allowHomeWrites } : {}),
          ...(typeof input?.allowPiholeWrites === 'boolean' ? { allowPiholeWrites: input.allowPiholeWrites } : {}),
          ...(Object.hasOwn(input || {}, 'allowedEntityIds') ? { allowedEntityIds: input.allowedEntityIds } : {}),
        });
        securityAudit?.record?.('lan_agent_config_updated', {
          homeAssistantConfigured: Boolean(out?.config?.homeAssistantConfigured),
          piholeConfigured: Boolean(out?.config?.piholeConfigured),
          allowHomeWrites: Boolean(out?.config?.allowHomeWrites),
          allowPiholeWrites: Boolean(out?.config?.allowPiholeWrites),
        });
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/home-network/config/test') {
      try {
        const out = await lanAgentClient.testIntegrations();
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 502, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/home-network/action') {
      try {
        const input = await bodyJson(req, 4_000);
        const out = await lanAgentClient.homeAction({
          domain: input?.domain,
          service: input?.service,
          entityId: input?.entityId,
          ...(input?.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(input?.volumeLevel !== undefined ? { volumeLevel: input.volumeLevel } : {}),
          ...(input?.message !== undefined ? { message: input.message } : {}),
        });
        securityAudit?.record?.('lan_agent_home_action', { domain: out.domain, service: out.service, entityId: out.entityId });
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/home-network/devices/label') {
      try {
        const input = await bodyJson(req, 4_000);
        const out = await lanAgentClient.labelDevice({
          mac: input?.mac,
          label: input?.label,
          trust: input?.trust || 'trusted',
        });
        securityAudit?.record?.('lan_agent_device_labeled', { mac: out.mac, label: out.label, trust: out.trust });
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/home-network/pihole/block') {
      try {
        const input = await bodyJson(req, 4_000);
        const out = await lanAgentClient.blockPiholeDomain(input?.domain);
        securityAudit?.record?.('lan_agent_pihole_block', { domain: out.queuedDomain, pushedToPihole: Boolean(out.pushedToPihole) });
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/home-network/push') {
      try {
        const input = await bodyJson(req, 8_000);
        const out = await lanAgentClient.pushItem({
          kind: input?.kind || 'note',
          title: input?.title,
          body: input?.body || '',
          target: input?.target || '',
        });
        securityAudit?.record?.('lan_agent_item_pushed', { kind: out.item?.kind, id: out.item?.id });
        json(res, 201, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const lanAckMatch = path.match(/^\/api\/home-network\/pushed\/([^/]+)\/ack$/);
    if (req.method === 'POST' && lanAckMatch) {
      try {
        const out = await lanAgentClient.ackPushedItem(decodeURIComponent(lanAckMatch[1]));
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const lanDelMatch = path.match(/^\/api\/home-network\/pushed\/([^/]+)$/);
    if (req.method === 'DELETE' && lanDelMatch) {
      try {
        const out = await lanAgentClient.deletePushedItem(decodeURIComponent(lanDelMatch[1]));
        json(res, 200, out);
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/transit/status') {
      json(res, 200, rejseplanenClient?.status?.() || { configured: false, apiVersion: '2.0' });
      return true;
    }
    if (req.method === 'GET' && path === '/api/transit/nearby') {
      try {
        const params = new URL(req.url, 'http://localhost').searchParams;
        const result = await rejseplanenClient.nearbyStops({
          lat: params.has('lat') ? Number(params.get('lat')) : undefined,
          lon: params.has('lon') ? Number(params.get('lon')) : undefined,
          radiusMeters: params.has('radius') ? Number(params.get('radius')) : undefined,
          maxStops: params.has('limit') ? Number(params.get('limit')) : undefined,
        });
        json(res, 200, result);
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/transit/search') {
      try {
        const params = new URL(req.url, 'http://localhost').searchParams;
        json(res, 200, await rejseplanenClient.searchStops(params.get('q') || ''));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'GET' && path === '/api/transit/departures') {
      try {
        const params = new URL(req.url, 'http://localhost').searchParams;
        const result = await rejseplanenClient.nextNear({
          lat: params.has('lat') ? Number(params.get('lat')) : undefined,
          lon: params.has('lon') ? Number(params.get('lon')) : undefined,
          stopId: params.get('stopId') || undefined,
          query: params.get('q') || undefined,
          radiusMeters: params.has('radius') ? Number(params.get('radius')) : undefined,
          maxDepartures: params.has('limit') ? Number(params.get('limit')) : undefined,
        });
        json(res, 200, result);
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/price-watches') {
      json(res, 200, { watches: priceWatchService?.list?.() || [] });
      return true;
    }
    if (req.method === 'POST' && path === '/api/price-watches') {
      try {
        json(res, 200, { watch: await priceWatchService.add(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/price-watches/check') {
      try {
        json(res, 200, { alerts: await priceWatchService.tick({ force: true }), watches: priceWatchService.list() });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const deleteWatch = req.method === 'DELETE' && path.match(/^\/api\/price-watches\/([^/]+)$/);
    if (deleteWatch) {
      try {
        json(res, 200, await priceWatchService.remove(decodeURIComponent(deleteWatch[1])));
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/openclaw/skills') {
      json(res, 200, { skills: openClawSkillPolicy?.list?.() || [] });
      return true;
    }
    const toggleOpenClawSkill = req.method === 'POST' && path.match(/^\/api\/openclaw\/skills\/([^/]+)$/);
    if (toggleOpenClawSkill) {
      try {
        const input = await bodyJson(req);
        const skill = await openClawSkillPolicy.setEnabled(decodeURIComponent(toggleOpenClawSkill[1]), input.enabled);
        json(res, 200, { skill });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/energy-weather') {
      try {
        json(res, 200, await energyWeatherClient.getSnapshot());
      } catch (error) {
        json(res, 502, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/topics') {
      json(res, 200, { topics: topicBriefings?.list?.() || [] });
      return true;
    }
    if (req.method === 'POST' && path === '/api/topics') {
      try {
        json(res, 201, { topic: await topicBriefings.subscribe(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    if (req.method === 'POST' && path === '/api/topics/run') {
      try {
        json(res, 200, { results: await topicBriefings.runDue({ force: true }) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const deleteTopic = req.method === 'DELETE' && path.match(/^\/api\/topics\/([^/]+)$/);
    if (deleteTopic) {
      try {
        json(res, 200, await topicBriefings.remove(decodeURIComponent(deleteTopic[1])));
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/subscriptions') {
      json(res, 200, subscriptionTracker ? subscriptionTracker.summary() : { count: 0, totalMonthlyDkk: 0, totalYearlyDkk: 0, upcomingRenewals: [], subscriptions: [] });
      return true;
    }
    if (req.method === 'POST' && path === '/api/subscriptions') {
      try {
        json(res, 201, { subscription: await subscriptionTracker.add(await bodyJson(req)) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }
    const deleteSub = req.method === 'DELETE' && path.match(/^\/api\/subscriptions\/([^/]+)$/);
    if (deleteSub) {
      try {
        json(res, 200, await subscriptionTracker.remove(decodeURIComponent(deleteSub[1])));
      } catch (error) {
        json(res, 404, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/email-triage/preview') {
      res.setHeader?.('Cache-Control', 'no-store');
      let input;
      try { input = await bodyJson(req, 24_000); }
      catch { json(res, 400, { status: 'invalid' }); return true; }
      const result = await previewLocalMail(input, { ollamaClient: ollamaClient?.forTask?.('mail') ?? ollamaClient, providerControl });
      json(res, result.status === 'invalid' ? 400 : result.status === 'unavailable' ? 503 : 200, result);
      return true;
    }

    if (req.method === 'GET' && path === '/api/email-triage') {
      json(res, 200, emailTriage ? emailTriage.status() : { configured: false, parcels: [], bills: [] });
      return true;
    }
    if (req.method === 'POST' && path === '/api/email-triage/sync') {
      try {
        const input = await bodyJson(req).catch(() => ({}));
        json(res, 200, await emailTriage.sync({ limit: input.limit }));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/ollama/status') {
      json(res, 200, ollamaClient ? { ...ollamaClient.status(), routes: ollamaClient.routingStatus?.() } : { configured: false });
      return true;
    }
    if (req.method === 'POST' && path === '/api/ollama/test') {
      json(res, 200, ollamaClient ? await ollamaClient.health() : { configured: false, reachable: false });
      return true;
    }
    if (req.method === 'POST' && path === '/api/quick-capture') {
      try {
        const input = await bodyJson(req);
        json(res, 201, await quickCapture.capture(input.text, { sourceChannel: 'web' }));
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/settings') {
      json(res, 200, settingsSnapshot('settings'));
      return true;
    }
    if (req.method === 'POST' && path === '/api/settings') {
      try {
        const input = await bodyJson(req);
        if (Object.hasOwn(input, 'patch')) {
          await persistPrivateSettings(next => {
            const changes = settingsReview.patch('settings', currentSettingsValues('settings', next), input);
            for (const key of ['maxRunsPerDay', 'remindersEnabled', 'discordAlertsEnabled']) {
              if (Object.hasOwn(changes, key)) state.settings[key] = changes[key];
            }
            for (const [key, target] of [
              ['httpsUrl', 'url'],
              ['pushToken', 'token'],
              ['pushUser', 'user'],
            ]) {
              if (Object.hasOwn(changes, key)) next.push[target] = changes[key];
            }
          });
          taskEngine.maxRunsPerDay = state.settings.maxRunsPerDay ?? taskEngine.maxRunsPerDay;
          json(res, 200, { ok: true, settings: settingsSnapshot('settings') });
          return true;
        }
        const limit = Number(input.maxRunsPerDay);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new Error('Daglig grænse skal være mellem 1 og 100.');
        }
        const httpsUrl = checkedHttpsUrl(input.httpsUrl);
        if (
          (input.pushToken && (typeof input.pushToken !== 'string' || input.pushToken.length > 200)) ||
          (input.pushUser && (typeof input.pushUser !== 'string' || input.pushUser.length > 200))
        ) {
          throw new Error('Ugyldige push-nøgler.');
        }
        await persistPrivateSettings(
          next => {
            next.push = {
              ...next.push,
              url: httpsUrl,
              token: input.pushToken?.trim() || next.push.token,
              user: input.pushUser?.trim() || next.push.user,
            };
          },
          () => {
            state.settings.maxRunsPerDay = limit;
            if (typeof input.remindersEnabled === 'boolean') state.settings.remindersEnabled = input.remindersEnabled;
            if (typeof input.discordAlertsEnabled === 'boolean') {
              state.settings.discordAlertsEnabled = input.discordAlertsEnabled;
            }
          }
        );
        taskEngine.maxRunsPerDay = limit;
        json(res, 200, { ok: true });
      } catch (error) {
        json(res, error.status || 400, { error: error.message, code: error.code });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/discord/report-channel') {
      try {
        const scope = providerControl.current();
        providerControl.assertAllowed(scope);
        const input = await bodyJson(req);
        const config = { ...getDiscordConfig() };
        const values = currentSettingsValues('discord');
        settingsReview.patch('discord', values, {
          patch: {
            guildId: values.guildId,
            userId: values.userId,
            reportChannelId: values.reportChannelId,
            enabled: values.enabled,
          },
          expectedBasis: input.expectedBasis,
        });
        if (!config.enabled || !config.guildId || !config.userId || config.reportChannelId) {
          throw new Error('Gem en aktiv bot og Server ID først. En eksisterende rapportkanal overskrives ikke.');
        }
        await actionJournal.invoke(
          { name: 'create_discord_report_channel', call_id: `reports:${config.guildId}:${config.userId}` },
          { guildId: config.guildId, userId: config.userId },
          async () => {
            const channel = await providerControl.controlled(
              signal =>
                discord.createReportChannel(config, {
                  signal,
                  guard: () => {
                    providerControl.assertAllowed(scope);
                    const live = getDiscordConfig();
                    if (
                      live.enabled !== config.enabled ||
                      live.token !== config.token ||
                      live.guildId !== config.guildId ||
                      live.userId !== config.userId ||
                      live.reportChannelId !== config.reportChannelId
                    ) {
                      throw new Error('Discord-opsætningen er ændret; gennemgå handlingen igen.');
                    }
                  },
                }),
              scope
            );
            await persistPrivateSettings(
              next => {
                providerControl.assertAllowed(scope);
                if (
                  next.discord.enabled !== config.enabled ||
                  next.discord.token !== config.token ||
                  next.discord.guildId !== config.guildId ||
                  next.discord.userId !== config.userId ||
                  next.discord.reportChannelId
                ) {
                  throw new Error('Opsætningen blev ændret under oprettelsen. Kanalen kan være oprettet; gennemgå Discord.');
                }
                next.discord.reportChannelId = channel.id;
              },
              () => {
                state.settings.discordAlertsEnabled = true;
              }
            );
            discord.start(getDiscordConfig());
            return { channel: { id: channel.id } };
          },
          'owner-settings'
        );
        json(res, 200, { ok: true, settings: settingsSnapshot('discord') });
      } catch (error) {
        json(res, 409, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/discord/settings') {
      json(res, 200, settingsSnapshot('discord'));
      return true;
    }
    if (req.method === 'POST' && path === '/api/discord/settings') {
      try {
        const input = await bodyJson(req);
        if (Object.hasOwn(input, 'patch')) {
          await persistPrivateSettings(next => {
            const changes = settingsReview.patch('discord', currentSettingsValues('discord', next), input);
            const configured = { ...next.discord, ...changes };
            const ids = validateDiscordConfig(configured);
            if (configured.enabled && (!configured.token || !ids.userId)) {
              throw new Error('Bot Token og dit eget Discord User ID kræves før aktivering.');
            }
            next.discord = { ...configured, ...ids };
          });
          discord.start(getDiscordConfig());
          json(res, 200, { ok: true, settings: settingsSnapshot('discord') });
          return true;
        }
        if (typeof input.enabled !== 'boolean') throw new Error('Ugyldig tilstand for Discord.');
        if (input.token !== undefined && (typeof input.token !== 'string' || input.token.length > 300)) {
          throw new Error('Ugyldigt Discord Bot Token.');
        }
        const ids = validateDiscordConfig({ ...getDiscordConfig(), ...input });
        await persistPrivateSettings(next => {
          const configured = { enabled: input.enabled, token: input.token?.trim() || next.discord.token, ...ids };
          if (configured.enabled && (!configured.token || !configured.userId)) {
            throw new Error('Bot Token og dit eget Discord User ID kræves før aktivering.');
          }
          next.discord = configured;
        });
        discord.start(getDiscordConfig());
        json(res, 200, { ok: true, ...discord.snapshot() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message, code: error.code });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/notifications/test') {
      const pushConfig = getPushConfig();
      if (!notificationsEnabled(pushConfig)) {
        json(res, 409, { error: 'Tilføj PUSHOVER_APP_TOKEN og PUSHOVER_USER_KEY i .env og genstart.' });
        return true;
      }
      if (Date.now() - getLastTestNotificationAt() < 60_000) {
        json(res, 429, { error: 'Vent et minut mellem testbeskeder.' });
        return true;
      }
      setLastTestNotificationAt(Date.now());
      try {
        await sendPushover(pushConfig, {
          title: 'ASTINUS · Forbindelsen virker',
          message: 'Din iPhone kan nu modtage opdateringer om baggrundsopgaver.',
        });
        json(res, 200, { ok: true });
      } catch (error) {
        json(res, 502, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/config/center') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      json(res, 200, configVault.publicSnapshot(baseProcessEnv));
      return true;
    }

    if (req.method === 'POST' && path === '/api/config/center') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 32_000);
        await configVault.update(input || {});
        if (typeof applyVaultEnv === 'function') applyVaultEnv();
        securityAudit?.record?.('config_updated', { sections: Object.keys(input || {}).join(',') });
        json(res, 200, { ok: true, config: configVault.publicSnapshot(baseProcessEnv) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/config/center/siri-token') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const rotated = await configVault.rotateSiriToken();
        if (typeof applyVaultEnv === 'function') applyVaultEnv();
        securityAudit?.record?.('siri_token_rotated', {});
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: true,
          token: rotated.token,
          createdAt: rotated.createdAt,
          config: configVault.publicSnapshot(baseProcessEnv),
        }));
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/config/center/email-rules') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 4_000);
        const rule = await configVault.addCustomSortRule(input || {});
        json(res, 201, { ok: true, rule, config: configVault.publicSnapshot(baseProcessEnv) });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const emailRuleDelete = path.match(/^\/api\/config\/center\/email-rules\/([^/]+)$/);
    if (req.method === 'DELETE' && emailRuleDelete) {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const removed = await configVault.removeCustomSortRule(decodeURIComponent(emailRuleDelete[1]));
        json(res, 200, { ok: true, ...removed, config: configVault.publicSnapshot(baseProcessEnv) });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/config/center/kiosk') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const deviceId = new URL(req.url, 'http://localhost').searchParams.get('deviceId') || '';
        const device = deviceId ? configVault.getKioskDeviceInternal(deviceId) : null;
        const preview = typeof buildLiveKioskSnapshot === 'function'
          ? await buildLiveKioskSnapshot({ device, includeMedia: true })
          : null;
        json(res, 200, { kiosk: configVault.kioskPublicSnapshot(), preview });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/config/center/kiosk/layout') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 32_000);
        const deviceId = typeof input?.deviceId === 'string' ? input.deviceId.trim() : '';
        const layoutInput = input?.layout || input || {};
        const layout = await configVault.setKioskLayout(layoutInput, { deviceId });
        const device = deviceId ? configVault.getKioskDeviceInternal(deviceId) : null;
        const preview = typeof buildLiveKioskSnapshot === 'function'
          ? await buildLiveKioskSnapshot({ device, layout, includeMedia: true })
          : null;
        json(res, 200, { ok: true, layout, kiosk: configVault.kioskPublicSnapshot(), preview });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'POST' && path === '/api/config/center/kiosk/devices') {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 16_000);
        const created = await configVault.createKioskDevice(input || {});
        securityAudit?.record?.('kiosk_device_created', { name: created.device?.name, scopes: (created.device?.scopes || []).join(',') });
        // One-time plaintext token return (never persisted unencrypted, never returned again).
        res.writeHead(201, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: true,
          device: created.device,
          token: created.token,
          kiosk: configVault.kioskPublicSnapshot(),
        }));
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    const kioskDeviceRotate = path.match(/^\/api\/config\/center\/kiosk\/devices\/([^/]+)\/rotate$/);
    if (req.method === 'POST' && kioskDeviceRotate) {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const rotated = await configVault.rotateKioskDeviceToken(decodeURIComponent(kioskDeviceRotate[1]));
        securityAudit?.record?.('kiosk_device_rotated', { name: rotated.device?.name });
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(JSON.stringify({
          ok: true,
          device: rotated.device,
          token: rotated.token,
          kiosk: configVault.kioskPublicSnapshot(),
        }));
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    const kioskDeviceMatch = path.match(/^\/api\/config\/center\/kiosk\/devices\/([^/]+)$/);
    if (req.method === 'POST' && kioskDeviceMatch) {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const input = await bodyJson(req, 32_000);
        const device = await configVault.updateKioskDevice(decodeURIComponent(kioskDeviceMatch[1]), input || {});
        json(res, 200, { ok: true, device, kiosk: configVault.kioskPublicSnapshot() });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    if (req.method === 'DELETE' && kioskDeviceMatch) {
      if (!configVault) {
        json(res, 503, { error: 'Krypteret konfigurationsboks er ikke tilgængelig.' });
        return true;
      }
      try {
        const removed = await configVault.deleteKioskDevice(decodeURIComponent(kioskDeviceMatch[1]));
        securityAudit?.record?.('kiosk_device_revoked', { id: removed.id }, { severity: 'warn' });
        json(res, 200, { ok: true, ...removed, kiosk: configVault.kioskPublicSnapshot() });
      } catch (error) {
        json(res, error.status || 404, { error: error.message });
      }
      return true;
    }

    if (req.method === 'GET' && path === '/api/config/center/kiosk/esphome') {
      if (!configVault || typeof renderEspHomeYaml !== 'function') {
        json(res, 503, { error: 'ESPHome-generator er ikke tilgængelig.' });
        return true;
      }
      try {
        const params = new URL(req.url, 'http://localhost').searchParams;
        const deviceId = params.get('deviceId') || '';
        const board = params.get('board') || 'guition-4848s040';
        const device = deviceId ? configVault.getKioskDeviceInternal(deviceId) : null;
        // Device credentials must only go to the server's configured TLS endpoint.
        if (params.has('serverUrl')) throw new Error('Kioskadressen styres af ASTINUS_KIOSK_HTTPS_ORIGIN på serveren.');
        const serverUrl = process.env.ASTINUS_KIOSK_HTTPS_ORIGIN;
        const format = params.get('format') || 'legacy';
        if (format === 'lvgl2') {
          if (deviceId && !device) {
            json(res, 404, { error: 'Kiosk-enhed blev ikke fundet.' });
            return true;
          }
          if (params.has('board') || params.getAll('profile').length !== 1) throw new Error('Vælg præcis én LVGL 2-hardwareprofil.');
          const profile = params.get('profile');
          const fw = device?.firmwareCapabilities;
          if (fw?.state === 'reported' && fw.profile && fw.profile !== profile) {
            throw new Error('Valgt hardwareprofil matcher ikke skærmens rapporterede profil. Kontrollér boardet eller vælg en ny enhed.');
          }
          const deviceName = device ? 'astinus-' + device.id.slice(0, 8) : undefined;
          const bundle = await buildLvgl2FirmwareBundle({ profile, serverUrl,
            deviceName, friendlyName: device?.name });
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment; filename="' + bundle.filename + '"',
            'Content-Length': String(bundle.bytes.length),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'same-origin',
          });
          res.end(bundle.bytes);
          return true;
        }
        if (format !== 'legacy' || params.has('profile')) throw new Error('Ukendt firmwareeksport.');
        const friendlyName = device?.name || 'ASTINUS 4" Display';
        const slug = `astinus-${friendlyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'kiosk'}`.slice(0, 32);
        const yaml = renderEspHomeYaml({
          deviceName: slug,
          friendlyName,
          serverUrl,
          layout: device?.layoutOverride || configVault.kioskLayout(),
          board,
        });
        json(res, 200, { ok: true, filename: `${slug}.yaml`, deviceName: friendlyName, board, yaml });
      } catch (error) {
        json(res, error.status || 400, { error: error.message });
      }
      return true;
    }

    return false;
  };
}
