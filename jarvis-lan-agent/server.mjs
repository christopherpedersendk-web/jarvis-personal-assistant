import http from 'node:http';
import os from 'node:os';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  analyzeLanSecurity,
  analyzePiholeAnomalies,
  analyzeHostSecurity,
  auditLocalPorts,
  analyzeOpenPorts,
  lookupMacVendor,
  routeSecurityAlerts,
} from './security-monitor.mjs';

const execFileAsync = promisify(execFile);

const LAN_AGENT_VERSION = '1.2.0';
const HOME_CONTROL_REVISION = 4;
const TRACK_SERVICES = new Set(['media_next_track', 'media_previous_track']);
const TRACK_REF_RE = /^[a-f0-9]{64}$/;
const DIMMABLE_COLOR_MODES = new Set(['brightness','color_temp','hs','xy','rgb','rgbw','rgbww','white']);
const brightnessPercent = value => Number.isInteger(value) && value >= 1 && value <= 255 ? Math.max(1, Math.round(value * 100 / 255)) : null;
const validBrightness = value => Number.isInteger(value) && value >= 1 && value <= 100;
const ALLOWED_HA_READ_DOMAINS = new Set(['sensor', 'binary_sensor', 'light', 'climate', 'media_player', 'switch', 'scene']);
const ALLOWED_HA_WRITE_SERVICES = Object.freeze({
  light: new Set(['turn_on', 'turn_off']),
  switch: new Set(['turn_on', 'turn_off']),
  scene: new Set(['turn_on']),
  climate: new Set(['set_temperature']),
  media_player: new Set(['media_play', 'media_pause', 'volume_set', ...TRACK_SERVICES]),
  tts: new Set(['speak', 'google_translate_say']),
});
const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const MAC_PATTERN = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const ALLOWED_TRUST_LEVELS = new Set(['trusted', 'guest', 'iot', 'blocked']);
const ALLOWED_PUSH_KINDS = new Set(['note', 'alert', 'task', 'pihole_block', 'device_label', 'home_action']);
const MAX_PUSHED_ITEMS = 50;
const MAX_BLOCKED_DOMAINS = 200;

function digest(value) {
  return createHash('sha256').update(String(value || '')).digest();
}

function tokenMatches(presented, expected) {
  if (!expected || expected.length < 32 || typeof presented !== 'string' || !presented) return false;
  return timingSafeEqual(digest(presented), digest(expected));
}

function cleanText(raw, max = 160) {
  return String(raw ?? '').replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim().slice(0, max);
}

function isPrivateOrLocalHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === '127.0.0.1' || h === 'localhost' || h === '::1') return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.ts.net')) return true;
  return false;
}

export function validateLocalServiceUrl(rawUrl, label = 'Tjeneste-URL') {
  const text = String(rawUrl ?? '').trim();
  if (!text) return '';
  if (text.length > 300 || /[\r\n\x00-\x1f]/.test(text)) {
    throw Object.assign(new Error(`${label} er ugyldig.`), { status: 400 });
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw Object.assign(new Error(`${label} skal være en gyldig http/https URL.`), { status: 400 });
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw Object.assign(new Error(`${label} må kun bruge http/https uden brugernavn eller kodeord.`), { status: 400 });
  }
  if (!isPrivateOrLocalHostname(parsed.hostname)) {
    throw Object.assign(new Error(`${label} må kun pege på lokalhost, privat LAN eller Tailscale.`), { status: 400 });
  }
  return parsed.toString().replace(/\/+$/, '');
}

const atomicWriteQueues = new Map();

async function writeAtomicJson(filePath, data) {
  if (!filePath) return;
  const payload = JSON.stringify(data, null, 2);
  const prev = atomicWriteQueues.get(filePath) || Promise.resolve();
  const run = async () => {
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, payload, { mode: 0o600 });
    await chmod(tmp, 0o600).catch(() => {});
    await rename(tmp, filePath);
  };
  const next = prev.then(run, run);
  atomicWriteQueues.set(filePath, next.catch(() => {}));
  return next;
}

export function parseIpNeigh(output) {
  const devices = [];
  for (const rawLine of String(output || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const ipMatch = line.match(/^([0-9a-f:.]+)\s+/i);
    const macMatch = line.match(/\blladdr\s+([0-9a-f]{2}(?::[0-9a-f]{2}){5})\b/i);
    const stateMatch = line.match(/\b(REACHABLE|STALE|DELAY|PROBE|PERMANENT|FAILED|INCOMPLETE)\b/);
    if (ipMatch && macMatch) {
      devices.push({
        ip: ipMatch[1],
        mac: macMatch[1].toLowerCase(),
        state: stateMatch ? stateMatch[1] : 'UNKNOWN',
      });
    }
  }
  return devices;
}

const ALLOWED_DEVICE_GROUPS = new Set(['infrastructure', 'iot', 'personal', 'guest']);

export function classifyLanDevices(observed, knownMap = {}) {
  const normalizedKnown = Object.fromEntries(
    Object.entries(knownMap || {}).map(([mac, meta]) => [mac.toLowerCase(), meta])
  );
  const devices = observed.map(device => {
    const known = normalizedKnown[String(device.mac || '').toLowerCase()];
    return {
      ...device,
      vendor: lookupMacVendor(device.mac),
      known: Boolean(known),
      label: known?.label || null,
      trust: known?.trust || 'unknown',
      group: known?.group || null,
      watchOffline: Boolean(known?.watchOffline || known?.group === 'infrastructure'),
      lastSeenAt: known?.lastSeenAt || null,
    };
  });
  return {
    total: devices.length,
    unknownCount: devices.filter(d => !d.known).length,
    devices,
  };
}

async function readCpuTempC() {
  try {
    const raw = await readFile('/sys/class/thermal/thermal_zone0/temp', 'utf8');
    const milli = Number(raw.trim());
    return Number.isFinite(milli) ? Math.round((milli / 1000) * 10) / 10 : null;
  } catch {
    return null;
  }
}

async function defaultReadNeighbors() {
  try {
    const { stdout } = await execFileAsync('ip', ['neigh', 'show'], { timeout: 5000 });
    return parseIpNeigh(stdout);
  } catch {
    return [];
  }
}

async function readBodyJson(req, limit = 16_384) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Forespørgslen er for stor.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Ugyldig JSON.');
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

export function createLanAgentServer({
  runtimeSha256 = null,
  readToken,
  writeToken = '',
  allowHomeWrites = false,
  allowPiholeWrites = false,
  allowedEntityIds = [],
  piholeApiUrl = '',
  piholeApiToken = '',
  piholeBaselineQueries = null,
  gatewayIp = '',
  expectedGatewayMac = '',
  homeAssistantUrl = '',
  homeAssistantToken = '',
  knownDevices = {},
  dataDir = '',
  knownDevicesFile = '',
  pushedItemsFile = '',
  configFile = '',
  initialPushed = null,
  initialConfig = null,
  readNeighbors = defaultReadNeighbors,
  readHostSecurity = async () => ({ fail2banBans: 0, sshLogins: [], offlineServices: [] }),
  fetcher = fetch,
} = {}) {
  if (typeof readToken !== 'string' || readToken.length < 32) {
    throw new Error('JARVIS_LAN_READ_TOKEN skal være mindst 32 tegn.');
  }

  const resolvedKnownFile = knownDevicesFile || (dataDir ? join(dataDir, 'known-devices.json') : '');
  const resolvedPushedFile = pushedItemsFile || (dataDir ? join(dataDir, 'lan-pushed.json') : '');
  const resolvedConfigFile = configFile || (dataDir ? join(dataDir, 'lan-agent-config.json') : '');

  // Live mutable integration config (seeded from env args, overridden by persisted Web UI config)
  const liveCfg = {
    homeAssistantUrl: String(initialConfig?.homeAssistantUrl ?? homeAssistantUrl ?? '').trim().replace(/\/+$/, ''),
    homeAssistantToken: String(initialConfig?.homeAssistantToken ?? homeAssistantToken ?? '').trim(),
    piholeApiUrl: String(initialConfig?.piholeApiUrl ?? piholeApiUrl ?? '').trim().replace(/\/+$/, ''),
    piholeApiToken: String(initialConfig?.piholeApiToken ?? piholeApiToken ?? '').trim(),
    allowHomeWrites: typeof initialConfig?.allowHomeWrites === 'boolean' ? initialConfig.allowHomeWrites : Boolean(allowHomeWrites),
    allowPiholeWrites: typeof initialConfig?.allowPiholeWrites === 'boolean' ? initialConfig.allowPiholeWrites : Boolean(allowPiholeWrites),
    allowedEntityIds: Array.isArray(initialConfig?.allowedEntityIds)
      ? initialConfig.allowedEntityIds.map(x => String(x || '').trim()).filter(Boolean).slice(0, 100)
      : (Array.isArray(allowedEntityIds) ? allowedEntityIds.map(x => String(x || '').trim()).filter(Boolean).slice(0, 100) : []),
  };

  let cachedPiholeSid = '';
  let cachedPiholeSidUntil = 0;

  const liveKnownDevices = Object.fromEntries(
    Object.entries(knownDevices || {}).map(([mac, meta]) => [mac.toLowerCase(), { ...meta }]),
  );
  const pushedState = {
    items: Array.isArray(initialPushed?.items) ? initialPushed.items.slice(0, MAX_PUSHED_ITEMS) : [],
    blockedDomains: Array.isArray(initialPushed?.blockedDomains) ? initialPushed.blockedDomains.slice(0, MAX_BLOCKED_DOMAINS) : [],
  };

  const trackSecret = randomBytes(32);
  const claimedTrackRefs = new Map();
  const recentTrackGroups = new Map();
  const pendingBrightness = new Set();

  function publicConfig() {
    return {
      homeAssistantUrl: liveCfg.homeAssistantUrl,
      hasHomeAssistantToken: Boolean(liveCfg.homeAssistantToken),
      homeAssistantConfigured: Boolean(liveCfg.homeAssistantUrl && liveCfg.homeAssistantToken),
      piholeApiUrl: liveCfg.piholeApiUrl,
      hasPiholeToken: Boolean(liveCfg.piholeApiToken),
      piholeConfigured: Boolean(liveCfg.piholeApiUrl),
      allowHomeWrites: liveCfg.allowHomeWrites,
      explicitHomeWriteAllowlist: true,
      agentVersion: LAN_AGENT_VERSION,
      homeControlRevision: HOME_CONTROL_REVISION,
      mediaTrackControl: true,
      lightBrightnessControl: true,
      allowPiholeWrites: liveCfg.allowPiholeWrites,
      allowedEntityIds: [...liveCfg.allowedEntityIds],
    };
  }

  async function persistConfig() {
    if (resolvedConfigFile) await writeAtomicJson(resolvedConfigFile, liveCfg);
  }

  async function persistKnownDevices() {
    if (resolvedKnownFile) await writeAtomicJson(resolvedKnownFile, liveKnownDevices);
  }

  async function persistPushedState() {
    if (resolvedPushedFile) await writeAtomicJson(resolvedPushedFile, pushedState);
  }

  async function obtainPiholeV6Sid(origin) {
    if (!liveCfg.piholeApiToken) return '';
    if (cachedPiholeSid && Date.now() < cachedPiholeSidUntil) return cachedPiholeSid;
    try {
      const authRes = await fetcher(new URL('/api/auth', origin), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: liveCfg.piholeApiToken }),
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      if (authRes.ok) {
        const authData = await authRes.json().catch(() => ({}));
        const sid = authData?.session?.sid || authData?.sid || '';
        if (sid) {
          cachedPiholeSid = sid;
          cachedPiholeSidUntil = Date.now() + 4 * 60 * 1000;
          return sid;
        }
      }
    } catch { /* fallback to direct token */ }
    return liveCfg.piholeApiToken;
  }

  async function fetchPiholeWithAuth(targetUrl, { method = 'GET', body = null } = {}) {
    const parsed = new URL(targetUrl);
    const makeReq = sid => fetcher(targetUrl, {
      method,
      headers: {
        ...(sid ? { 'X-FTL-SID': sid } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const firstSid = cachedPiholeSid && Date.now() < cachedPiholeSidUntil ? cachedPiholeSid : liveCfg.piholeApiToken;
    let res = await makeReq(firstSid);
    if (res.status === 401 && liveCfg.piholeApiToken) {
      cachedPiholeSid = '';
      cachedPiholeSidUntil = 0;
      const freshSid = await obtainPiholeV6Sid(parsed.origin);
      if (freshSid && freshSid !== firstSid) {
        res = await makeReq(freshSid);
      }
    }
    return res;
  }

  async function fetchPiholeSummary() {
    if (!liveCfg.piholeApiUrl) return null;
    const response = await fetchPiholeWithAuth(liveCfg.piholeApiUrl);
    if (!response.ok) throw Object.assign(new Error(`Pi-hole svarede med HTTP ${response.status}.`), { status: 502 });
    const data = await response.json();
    return {
      queries: data.queries?.total ?? data.dns_queries_today ?? null,
      blocked: data.queries?.blocked ?? data.ads_blocked_today ?? null,
      percentBlocked: data.queries?.percent_blocked ?? data.ads_percentage_today ?? null,
      uniqueClients: data.clients?.active ?? data.unique_clients ?? null,
    };
  }

  async function pushDomainToPihole(domain) {
    if (!liveCfg.piholeApiUrl || !liveCfg.piholeApiToken) return { pushedToPihole: false };
    try {
      const origin = new URL(liveCfg.piholeApiUrl).origin;
      const resp = await fetchPiholeWithAuth(new URL('/api/domains/deny/exact', origin).toString(), {
        method: 'POST',
        body: { domain, comment: 'Blokeret fra ASTINUS' },
      });
      return { pushedToPihole: resp.ok, piholeStatus: resp.status };
    } catch {
      return { pushedToPihole: false };
    }
  }

  async function fetchHomeAssistantStates({ includePreviousTrackRef = false } = {}) {
    if (!liveCfg.homeAssistantUrl || !liveCfg.homeAssistantToken) {
      return { configured: false, entities: [] };
    }
    const response = await fetcher(new URL('/api/states', liveCfg.homeAssistantUrl), {
      headers: { Authorization: `Bearer ${liveCfg.homeAssistantToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      throw Object.assign(new Error(`Home Assistant svarede med HTTP ${response.status}.`), { status: 502 });
    }
    const allStates = await response.json();
    const trackBucket = Math.floor(Date.now() / 30000);
    const allowlist = new Set(liveCfg.allowedEntityIds);
    const entities = (Array.isArray(allStates) ? allStates : [])
      .filter(item => {
        const id = String(item?.entity_id || '');
        const domain = id.split('.')[0];
        if (!ALLOWED_HA_READ_DOMAINS.has(domain)) return false;
        if (allowlist.size > 0 && !allowlist.has(id)) return false;
        return true;
      })
      .slice(0, 200)
      .map(item => {
        const domain = String(item.entity_id || '').split('.')[0];
        const attrs = item.attributes && typeof item.attributes === 'object' ? item.attributes : {};
        const base = {
          entityId: item.entity_id,
          domain,
          state: item.state,
          friendlyName: attrs.friendly_name || item.entity_id,
          unit: attrs.unit_of_measurement || null,
          deviceClass: attrs.device_class || null,
          lastChanged: item.last_changed || null,
        };
        if (domain === 'light') {
          base.brightnessPct = item.state === 'on' ? brightnessPercent(attrs.brightness) : null;
          base.supportsBrightness = Array.isArray(attrs.supported_color_modes)
            && attrs.supported_color_modes.some(mode => DIMMABLE_COLOR_MODES.has(mode));
          // HA groups can change multiple lights. This increment supports only targets
          // without a reported member list; never expose member IDs to kiosks.
          base.lightGroup = attrs.entity_id != null && (!Array.isArray(attrs.entity_id) || attrs.entity_id.length > 0);
        }
        if (domain === 'media_player') {
          const vol = Number(attrs.volume_level);
          const groupMembers = Array.isArray(attrs.group_members)
            ? attrs.group_members
              .map(m => cleanText(m, 80))
              .filter(m => /^media_player\.[a-z0-9_]{1,64}$/i.test(m))
              .slice(0, 12)
            : [];
          base.mediaTitle = cleanText(attrs.media_title, 120) || null;
          base.mediaArtist = cleanText(attrs.media_artist, 100) || null;
          base.mediaAlbum = cleanText(attrs.media_album_name, 100) || null;
          base.source = cleanText(attrs.source, 80) || null;
          base.volumeLevel = attrs.volume_level != null && Number.isFinite(vol) && vol >= 0 && vol <= 1 ? Math.round(vol * 100) / 100 : null;
          base.groupMembers = groupMembers;
          base.groupMembersComplete = !Array.isArray(attrs.group_members) || attrs.group_members.length === groupMembers.length;
          const features = Number.isSafeInteger(attrs.supported_features) && attrs.supported_features >= 0 ? attrs.supported_features : 0;
          base.supportsNextTrack = Boolean(features & 32);
          base.supportsPreviousTrack = Boolean(features & 16);
          if ((base.supportsNextTrack || base.supportsPreviousTrack) && ['playing', 'paused'].includes(item.state)
              && (attrs.media_content_id || base.mediaTitle)) {
            const observation = [base.entityId, item.state, String(attrs.media_content_id || '').slice(0, 2048),
              base.mediaTitle, base.mediaArtist, base.source, item.last_changed || '', item.attributes?.media_position_updated_at || '',
              [...groupMembers].sort()];
            const ref = bucket => createHmac('sha256', trackSecret).update(JSON.stringify([bucket, observation])).digest('hex');
            base.trackRef = ref(trackBucket);
            if (includePreviousTrackRef) base.previousTrackRef = ref(trackBucket - 1);
          }
        }
        return base;
      });
    return {
      configured: true,
      observedAt: new Date().toISOString(),
      entities,
    };
  }

  return http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, 'http://localhost');
    const path = parsedUrl.pathname;
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] || '';

    const isReadAuthorized = tokenMatches(bearer, readToken) || tokenMatches(bearer, writeToken);
    const isWriteAuthorized = Boolean(writeToken) && tokenMatches(bearer, writeToken);

    if (req.method === 'GET' && !isReadAuthorized) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    if ((req.method === 'POST' || req.method === 'DELETE') && !isWriteAuthorized) {
      return sendJson(res, 401, { error: 'Write token required' });
    }

    try {
      if (req.method === 'GET' && path === '/health') {
        const cpuTempC = await readCpuTempC();
        return sendJson(res, 200, {
          ok: true,
          agent: 'jarvis-lan-agent',
          agentVersion: LAN_AGENT_VERSION,
          runtimeSha256,
          homeControlRevision: HOME_CONTROL_REVISION,
          hostname: os.hostname(),
          uptimeSeconds: Math.floor(os.uptime()),
          loadAvg: os.loadavg().map(v => Math.round(v * 100) / 100),
          memoryFreeMb: Math.round(os.freemem() / (1024 * 1024)),
          memoryTotalMb: Math.round(os.totalmem() / (1024 * 1024)),
          cpuTempC,
          capabilities: {
            piholeConfigured: Boolean(liveCfg.piholeApiUrl),
            homeAssistantConfigured: Boolean(liveCfg.homeAssistantUrl && liveCfg.homeAssistantToken),
            homeWritesEnabled: Boolean(liveCfg.allowHomeWrites && writeToken),
            mediaTrackControl: true,
            lightBrightnessControl: true,
            piholeWritesEnabled: Boolean(liveCfg.allowPiholeWrites && writeToken),
            pushQueueEnabled: Boolean(writeToken),
          },
          pushedCount: pushedState.items.filter(i => !i.acked).length,
          knownDevicesCount: Object.keys(liveKnownDevices).length,
        });
      }

      if (req.method === 'GET' && path === '/config') {
        return sendJson(res, 200, { ok: true, config: publicConfig() });
      }

      if (req.method === 'POST' && path === '/config') {
        const input = await readBodyJson(req);
        if (Object.hasOwn(input, 'homeAssistantUrl')) {
          liveCfg.homeAssistantUrl = validateLocalServiceUrl(input.homeAssistantUrl, 'Home Assistant URL');
        }
        if (Object.hasOwn(input, 'homeAssistantToken') && typeof input.homeAssistantToken === 'string') {
          const tok = input.homeAssistantToken.trim();
          if (tok) liveCfg.homeAssistantToken = tok.slice(0, 600);
          else if (input.clearHomeAssistantToken === true) liveCfg.homeAssistantToken = '';
        }
        if (Object.hasOwn(input, 'piholeApiUrl')) {
          liveCfg.piholeApiUrl = validateLocalServiceUrl(input.piholeApiUrl, 'Pi-hole API URL');
          cachedPiholeSid = '';
          cachedPiholeSidUntil = 0;
        }
        if (Object.hasOwn(input, 'piholeApiToken') && typeof input.piholeApiToken === 'string') {
          const tok = input.piholeApiToken.trim();
          if (tok) {
            liveCfg.piholeApiToken = tok.slice(0, 400);
            cachedPiholeSid = '';
            cachedPiholeSidUntil = 0;
          } else if (input.clearPiholeToken === true) {
            liveCfg.piholeApiToken = '';
            cachedPiholeSid = '';
            cachedPiholeSidUntil = 0;
          }
        }
        if (typeof input.allowHomeWrites === 'boolean') liveCfg.allowHomeWrites = input.allowHomeWrites;
        if (typeof input.allowPiholeWrites === 'boolean') liveCfg.allowPiholeWrites = input.allowPiholeWrites;
        if (Object.hasOwn(input, 'allowedEntityIds')) {
          const rawList = Array.isArray(input.allowedEntityIds)
            ? input.allowedEntityIds
            : String(input.allowedEntityIds || '').split(/[,\n]+/);
          liveCfg.allowedEntityIds = rawList
            .map(s => String(s || '').trim())
            .filter(s => /^[a-z0-9_]+\.[a-z0-9_]+$/i.test(s))
            .slice(0, 100);
        }
        await persistConfig();
        return sendJson(res, 200, { ok: true, config: publicConfig() });
      }

      if (req.method === 'POST' && path === '/config/test') {
        const result = {
          homeAssistant: { configured: Boolean(liveCfg.homeAssistantUrl && liveCfg.homeAssistantToken), ok: false, detail: 'Ikke konfigureret' },
          pihole: { configured: Boolean(liveCfg.piholeApiUrl), ok: false, detail: 'Ikke konfigureret' },
        };
        if (result.homeAssistant.configured) {
          try {
            const st = await fetchHomeAssistantStates();
            result.homeAssistant = { configured: true, ok: true, entityCount: st.entities.length, detail: `Forbundet (${st.entities.length} enheder)` };
          } catch (error) {
            result.homeAssistant = { configured: true, ok: false, detail: error.message };
          }
        }
        if (result.pihole.configured) {
          try {
            const summary = await fetchPiholeSummary();
            result.pihole = {
              configured: true,
              ok: true,
              summary,
              detail: `Forbundet (${summary?.queries ?? 0} forespørgsler · ${summary?.blocked ?? 0} blokeret)`,
            };
          } catch (error) {
            result.pihole = { configured: true, ok: false, detail: error.message };
          }
        }
        return sendJson(res, 200, { ok: true, result });
      }

      if (req.method === 'GET' && path === '/lan/devices') {
        const observed = await readNeighbors();
        const nowIso = new Date().toISOString();
        let touched = false;
        for (const d of observed) {
          const mac = String(d.mac || '').toLowerCase();
          if (mac && Object.hasOwn(liveKnownDevices, mac)) {
            liveKnownDevices[mac].lastSeenAt = nowIso;
            touched = true;
          }
        }
        if (touched) await persistKnownDevices().catch(() => {});
        return sendJson(res, 200, {
          observedAt: nowIso,
          ...classifyLanDevices(observed, liveKnownDevices),
        });
      }

      if (req.method === 'POST' && path === '/lan/devices/known') {
        const input = await readBodyJson(req);
        const mac = String(input?.mac || '').trim().toLowerCase();
        const label = cleanText(input?.label || '', 60);
        const trustRaw = String(input?.trust || 'trusted').trim().toLowerCase();
        const trust = ALLOWED_TRUST_LEVELS.has(trustRaw) ? trustRaw : 'trusted';
        const groupRaw = String(input?.group || '').trim().toLowerCase();
        const group = ALLOWED_DEVICE_GROUPS.has(groupRaw) ? groupRaw : (liveKnownDevices[mac]?.group || 'personal');
        const watchOffline = input?.watchOffline !== undefined
          ? Boolean(input.watchOffline)
          : (group === 'infrastructure' || Boolean(liveKnownDevices[mac]?.watchOffline));
        const expectedIp = cleanText(input?.expectedIp || liveKnownDevices[mac]?.expectedIp || '', 45);
        if (!MAC_PATTERN.test(mac)) {
          return sendJson(res, 400, { error: 'Angiv en gyldig MAC-adresse (fx aa:bb:cc:dd:ee:ff).' });
        }
        if (!label) {
          return sendJson(res, 400, { error: 'Angiv et navn til enheden.' });
        }
        const nowIso = new Date().toISOString();
        liveKnownDevices[mac] = {
          ...(liveKnownDevices[mac] || {}),
          label,
          trust,
          group,
          watchOffline,
          ...(expectedIp ? { expectedIp } : {}),
          lastSeenAt: liveKnownDevices[mac]?.lastSeenAt || nowIso,
          updatedAt: nowIso,
        };
        await persistKnownDevices();
        return sendJson(res, 200, { ok: true, mac, label, trust, group, watchOffline, vendor: lookupMacVendor(mac) });
      }

      const deleteMacMatch = path.match(/^\/lan\/devices\/known\/([^/]+)$/);
      if (req.method === 'DELETE' && deleteMacMatch) {
        const mac = decodeURIComponent(deleteMacMatch[1]).trim().toLowerCase();
        if (!MAC_PATTERN.test(mac)) {
          return sendJson(res, 400, { error: 'Ugyldig MAC-adresse.' });
        }
        const existed = Object.hasOwn(liveKnownDevices, mac);
        delete liveKnownDevices[mac];
        await persistKnownDevices();
        return sendJson(res, 200, { ok: true, deleted: existed, mac });
      }

      if (req.method === 'GET' && path === '/lan/pushed') {
        return sendJson(res, 200, {
          ok: true,
          items: pushedState.items.slice(0, 30),
          blockedDomains: pushedState.blockedDomains.slice(0, 50),
        });
      }

      if (req.method === 'POST' && path === '/lan/push') {
        const input = await readBodyJson(req);
        const kindRaw = String(input?.kind || 'note').trim().toLowerCase();
        const kind = ALLOWED_PUSH_KINDS.has(kindRaw) ? kindRaw : 'note';
        const title = cleanText(input?.title || '', 120);
        const body = cleanText(input?.body || '', 600);
        const target = cleanText(input?.target || '', 120);
        if (!title) {
          return sendJson(res, 400, { error: 'Angiv en titel til elementet der skubbes til LAN-agenten.' });
        }
        const item = {
          id: randomUUID(),
          kind,
          title,
          body,
          target,
          acked: false,
          pushedAt: new Date().toISOString(),
          ackedAt: null,
        };
        pushedState.items = [item, ...pushedState.items].slice(0, MAX_PUSHED_ITEMS);
        await persistPushedState();
        return sendJson(res, 201, { ok: true, item });
      }

      const ackMatch = path.match(/^\/lan\/pushed\/([^/]+)\/ack$/);
      if (req.method === 'POST' && ackMatch) {
        const id = decodeURIComponent(ackMatch[1]);
        const item = pushedState.items.find(i => i.id === id);
        if (!item) return sendJson(res, 404, { error: 'Element blev ikke fundet.' });
        item.acked = true;
        item.ackedAt = new Date().toISOString();
        await persistPushedState();
        return sendJson(res, 200, { ok: true, item });
      }

      const delPushMatch = path.match(/^\/lan\/pushed\/([^/]+)$/);
      if (req.method === 'DELETE' && delPushMatch) {
        const id = decodeURIComponent(delPushMatch[1]);
        const before = pushedState.items.length;
        pushedState.items = pushedState.items.filter(i => i.id !== id);
        if (pushedState.items.length === before) return sendJson(res, 404, { error: 'Element blev ikke fundet.' });
        await persistPushedState();
        return sendJson(res, 200, { ok: true, deleted: true, id });
      }

      if (req.method === 'GET' && path === '/security/pihole') {
        if (!liveCfg.piholeApiUrl) {
          return sendJson(res, 200, { configured: false, summary: null, blockedDomains: pushedState.blockedDomains.slice(0, 50) });
        }
        const summary = await fetchPiholeSummary();
        return sendJson(res, 200, {
          configured: true,
          observedAt: new Date().toISOString(),
          summary,
          blockedDomains: pushedState.blockedDomains.slice(0, 50),
        });
      }

      if (req.method === 'GET' && path === '/security/alerts') {
        const quietHours = parsedUrl.searchParams.get('quiet') === '1';
        const [observedDevices, cpuTempC, hostInfo, piholeSummary] = await Promise.all([
          readNeighbors(),
          readCpuTempC(),
          readHostSecurity().catch(() => ({ fail2banBans: 0, sshLogins: [], offlineServices: [] })),
          fetchPiholeSummary().catch(() => null),
        ]);
        const alerts = [
          ...analyzeLanSecurity({ observedDevices, knownDevices: liveKnownDevices, gatewayIp, expectedGatewayMac }),
          ...analyzePiholeAnomalies({ summary: piholeSummary, baselineQueries: piholeBaselineQueries }),
          ...analyzeHostSecurity({ ...hostInfo, cpuTempC }),
        ];
        return sendJson(res, 200, {
          observedAt: new Date().toISOString(),
          ...routeSecurityAlerts(alerts, { quietHours }),
        });
      }

      if (req.method === 'POST' && path === '/security/ports/audit') {
        const observed = await readNeighbors();
        const hosts = observed.slice(0, 12);
        const audited = [];
        for (const h of hosts) {
          try {
            const resAudit = await auditLocalPorts({ ip: h.ip, timeoutMs: 450 });
            const known = liveKnownDevices[String(h.mac || '').toLowerCase()];
            audited.push({
              ...resAudit,
              mac: h.mac,
              label: known?.label || lookupMacVendor(h.mac),
            });
          } catch { /* skip non-RFC1918 */ }
        }
        const alerts = analyzeOpenPorts(audited);
        return sendJson(res, 200, {
          ok: true,
          observedAt: new Date().toISOString(),
          hostsAudited: audited.length,
          audited,
          alerts,
        });
      }

      if (req.method === 'GET' && path === '/home/state') {
        const st = await fetchHomeAssistantStates();
        return sendJson(res, 200, st);
      }

      if (req.method === 'POST' && path === '/home/action') {
        if (!liveCfg.allowHomeWrites || !liveCfg.homeAssistantUrl || !liveCfg.homeAssistantToken) {
          return sendJson(res, 403, { error: 'Home Automation writes er deaktiveret på den lokale LAN-agent.' });
        }
        const input = await readBodyJson(req);
        const domain = String(input.domain || '').trim().toLowerCase();
        const service = String(input.service || '').trim().toLowerCase();
        const entityId = String(input.entityId || input.entity_id || '').trim().toLowerCase();
        if (!Object.hasOwn(ALLOWED_HA_WRITE_SERVICES, domain) || !ALLOWED_HA_WRITE_SERVICES[domain].has(service)) {
          return sendJson(res, 403, { error: 'Home Assistant-tjenesten er ikke tilladt.' });
        }
        if (!/^[a-z_]+\.[a-z0-9_]{1,120}$/u.test(entityId) || (domain !== 'tts' && !entityId.startsWith(domain + '.'))) {
          return sendJson(res, 403, { error: 'Enheds-ID matcher ikke det valgte Home Assistant-domæne.' });
        }
        const allowlist = new Set(liveCfg.allowedEntityIds);
        if ((input.requireExplicitAllowlist === true || allowlist.size > 0) && !allowlist.has(entityId)) {
          return sendJson(res, 403, { error: 'Enheden ligger uden for den godkendte allowlist.' });
        }
        if (input.requiredMediaGroup !== undefined) {
          const members = input.requiredMediaGroup;
          if (domain !== 'media_player' || !Array.isArray(members) || members.length > 12
              || members.some(id => typeof id !== 'string' || !/^media_player\.[a-z0-9_]{1,64}$/.test(id) || !allowlist.has(id)))
            return sendJson(res, 403, { error: 'En eller flere grupperede Sonos-zoner er ikke godkendt.' });
        }
        const payload = { entity_id: entityId };
        if (domain === 'climate' && service === 'set_temperature') {
          const temp = Number(input.temperature);
          if (!Number.isFinite(temp) || temp < 16 || temp > 24) {
            return sendJson(res, 400, { error: 'Temperatur skal være mellem 16 og 24 °C.' });
          }
          payload.temperature = temp;
        }
        if (domain === 'media_player' && service === 'volume_set') {
          const level = input.volumeLevel;
          if (typeof level !== 'number' || !Number.isFinite(level) || level < 0 || level > 0.85) {
            return sendJson(res, 400, { error: 'Lydstyrke skal være mellem 0 og 0,85.' });
          }
          payload.volume_level = level;
        }
        if (domain === 'tts' && typeof input.message === 'string') {
          const msg = input.message.trim();
          if (!msg || msg.length > 240) {
            return sendJson(res, 400, { error: 'TTS-besked skal være 1–240 tegn.' });
          }
          payload.message = msg;
        }
        const isBrightness = input.brightnessPct !== undefined || input.expectedBrightnessPct !== undefined;
        if (isBrightness) {
          if (domain !== 'light' || service !== 'turn_on' || !validBrightness(input.brightnessPct)
              || !validBrightness(input.expectedBrightnessPct) || input.brightnessPct === input.expectedBrightnessPct)
            return sendJson(res, 400, { error: 'Ugyldig lysstyrke. Angiv to forskellige hele procenter mellem 1 og 100.' });
          if (!allowlist.has(entityId))
            return sendJson(res, 403, { error: 'Lyskilden er ikke eksplicit godkendt.' });
          if (pendingBrightness.has(entityId))
            return sendJson(res, 409, { error: 'Lysstyrken er allerede under ændring.' });
          const origin = liveCfg.homeAssistantUrl;
          const token = liveCfg.homeAssistantToken;
          // Hold a per-target claim across preflight and dispatch.
          pendingBrightness.add(entityId);
          try {
            const observed = await fetchHomeAssistantStates();
            const target = observed.entities.find(e => e.entityId === entityId);
            if (!liveCfg.allowHomeWrites || liveCfg.homeAssistantUrl !== origin || liveCfg.homeAssistantToken !== token
                || !liveCfg.allowedEntityIds.includes(entityId) || !target || target.lightGroup)
              return sendJson(res, 403, { error: 'Lyskilden eller gruppen er ikke godkendt.' });
            if (target.state !== 'on' || target.supportsBrightness !== true || target.brightnessPct !== input.expectedBrightnessPct)
              return sendJson(res, 409, { error: 'Lysstatus er ændret eller lysstyrke understøttes ikke.' });
            const response = await fetcher(new URL('/api/services/light/turn_on', origin), {
              method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({entity_id:entityId, brightness_pct:input.brightnessPct}), redirect:'error', signal:AbortSignal.timeout(8000)
            });
            if (!response.ok) return sendJson(res, 502, {error:'Home Assistant afviste lysstyrken.'});
            return sendJson(res, 200, {ok:true,domain,service,entityId,brightnessPct:input.brightnessPct});
          } finally { pendingBrightness.delete(entityId); }
        }
        if (TRACK_SERVICES.has(service)) {
          if (!TRACK_REF_RE.test(typeof input.expectedTrackRef === 'string' ? input.expectedTrackRef : ''))
            return sendJson(res, 400, { error: 'Nummerskift kræver en frisk afspilningsreference.' });
          if (!allowlist.has(entityId))
            return sendJson(res, 403, { error: 'Enheden er ikke eksplicit godkendt.' });
          const origin = liveCfg.homeAssistantUrl;
          const token = liveCfg.homeAssistantToken;
          const observed = await fetchHomeAssistantStates({ includePreviousTrackRef: true });
          const zone = observed.entities.find(e => e.entityId === entityId);
          const freshAllowlist = new Set(liveCfg.allowedEntityIds);
          if (!liveCfg.allowHomeWrites || liveCfg.homeAssistantUrl !== origin || liveCfg.homeAssistantToken !== token
              || !freshAllowlist.has(entityId) || !zone || !zone.groupMembersComplete
              || !zone.groupMembers.every(id => freshAllowlist.has(id)))
            return sendJson(res, 403, { error: 'Sonos-zonen eller gruppen er ikke godkendt.' });
          const supported = service === 'media_next_track' ? zone.supportsNextTrack : zone.supportsPreviousTrack;
          if (!supported || !zone.trackRef || ![zone.trackRef, zone.previousTrackRef].includes(input.expectedTrackRef))
            return sendJson(res, 409, { error: 'Afspilningen er ændret eller understøtter ikke nummerskift.' });
          const now = Date.now();
          for (const [ref, until] of claimedTrackRefs) if (until <= now) claimedTrackRefs.delete(ref);
          for (const [group, until] of recentTrackGroups) if (until <= now) recentTrackGroups.delete(group);
          const group = [...new Set([entityId, ...zone.groupMembers])].sort().join(',');
          if (claimedTrackRefs.has(zone.trackRef) || claimedTrackRefs.has(zone.previousTrackRef)
              || recentTrackGroups.has(group) || claimedTrackRefs.size >= 254)
            return sendJson(res, 409, { error: 'Nummerskift er allerede sendt. Opdatér afspilningsstatus.' });
          // Claim both time buckets before network I/O; never retry an uncertain skip.
          claimedTrackRefs.set(zone.trackRef, now + 70000);
          claimedTrackRefs.set(zone.previousTrackRef, now + 70000);
          recentTrackGroups.set(group, now + 10000);
        } else if (input.expectedTrackRef !== undefined) {
          return sendJson(res, 400, { error: 'Afspilningsreference er kun gyldig ved nummerskift.' });
        }
        const response = await fetcher(new URL(`/api/services/${domain}/${service}`, liveCfg.homeAssistantUrl), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${liveCfg.homeAssistantToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) {
          return sendJson(res, 502, { error: `Home Assistant afviste handlingen (${response.status}).` });
        }
        return sendJson(res, 200, { ok: true, domain, service, entityId });
      }

      if (req.method === 'POST' && path === '/security/pihole/block') {
        if (!liveCfg.allowPiholeWrites) {
          return sendJson(res, 403, { error: 'Pi-hole writes er deaktiveret på den lokale LAN-agent.' });
        }
        const input = await readBodyJson(req);
        const domain = String(input.domain || '').trim().toLowerCase();
        if (!DOMAIN_PATTERN.test(domain) || domain.length > 253) {
          return sendJson(res, 400, { error: 'Angiv et gyldigt domænenavn.' });
        }
        const piholePush = await pushDomainToPihole(domain);
        if (!pushedState.blockedDomains.includes(domain)) {
          pushedState.blockedDomains = [domain, ...pushedState.blockedDomains].slice(0, MAX_BLOCKED_DOMAINS);
        }
        const item = {
          id: randomUUID(),
          kind: 'pihole_block',
          title: `Blokér domæne: ${domain}`,
          body: piholePush.pushedToPihole ? 'Skubbet direkte til Pi-hole deny-list.' : 'Gemt i lokal LAN-agent blokeringsliste.',
          target: domain,
          acked: Boolean(piholePush.pushedToPihole),
          pushedAt: new Date().toISOString(),
          ackedAt: piholePush.pushedToPihole ? new Date().toISOString() : null,
        };
        pushedState.items = [item, ...pushedState.items].slice(0, MAX_PUSHED_ITEMS);
        await persistPushedState();
        return sendJson(res, 200, {
          ok: true,
          queuedDomain: domain,
          pushedToPihole: Boolean(piholePush.pushedToPihole),
          note: piholePush.pushedToPihole
            ? 'Domæne blokeret i Pi-hole.'
            : 'Domæne valideret og gemt i lokal LAN-agent blokeringsliste.',
        });
      }

      return sendJson(res, 404, { error: 'Ukendt LAN-agent rute.' });
    } catch (error) {
      return sendJson(res, error.status || 500, { error: error.message || 'Intern LAN-agent fejl.' });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const host = process.env.JARVIS_LAN_HOST || '127.0.0.1';
  const port = Number(process.env.JARVIS_LAN_PORT || 8790);
  if (host === '0.0.0.0' && process.env.JARVIS_LAN_ALLOW_WILDCARD !== 'yes') {
    console.error('Refusing to bind 0.0.0.0. Set JARVIS_LAN_HOST to 127.0.0.1 or your Tailscale IP (100.x.y.z).');
    process.exit(1);
  }
  const dataDir = process.env.JARVIS_LAN_DATA_DIR || '';
  const knownDevicesFile = process.env.JARVIS_LAN_KNOWN_DEVICES || (dataDir ? join(dataDir, 'known-devices.json') : '');
  const pushedItemsFile = dataDir ? join(dataDir, 'lan-pushed.json') : '';
  const configFile = dataDir ? join(dataDir, 'lan-agent-config.json') : '';
  let knownDevices = {};
  if (knownDevicesFile) {
    try { knownDevices = JSON.parse(await readFile(knownDevicesFile, 'utf8')); } catch { /* optional */ }
  }
  let initialPushed = null;
  if (pushedItemsFile) {
    try { initialPushed = JSON.parse(await readFile(pushedItemsFile, 'utf8')); } catch { /* optional */ }
  }
  let initialConfig = null;
  if (configFile) {
    try { initialConfig = JSON.parse(await readFile(configFile, 'utf8')); } catch { /* optional */ }
  }
  // Capture once at startup. A later Git checkout must not change this process's identity.
  const runtime = createHash('sha256');
  for (const name of ['server.mjs', 'security-monitor.mjs', 'package.json']) {
    if (name !== 'server.mjs') runtime.update('\0');
    runtime.update(await readFile(new URL(name, import.meta.url)));
  }
  const server = createLanAgentServer({
    runtimeSha256: runtime.digest('hex'),
    readToken: process.env.JARVIS_LAN_READ_TOKEN || '',
    writeToken: process.env.JARVIS_LAN_WRITE_TOKEN || '',
    allowHomeWrites: process.env.JARVIS_LAN_ALLOW_HOME_WRITES === 'yes',
    allowPiholeWrites: process.env.JARVIS_LAN_ALLOW_PIHOLE_WRITES === 'yes',
    allowedEntityIds: (process.env.JARVIS_LAN_ALLOWED_ENTITIES || '').split(',').map(x => x.trim()).filter(Boolean),
    piholeApiUrl: process.env.PIHOLE_API_URL || '',
    piholeApiToken: process.env.PIHOLE_API_TOKEN || '',
    homeAssistantUrl: process.env.HOME_ASSISTANT_URL || '',
    homeAssistantToken: process.env.HOME_ASSISTANT_TOKEN || '',
    knownDevices,
    dataDir,
    knownDevicesFile,
    pushedItemsFile,
    configFile,
    initialPushed,
    initialConfig,
  });
  server.listen(port, host, () => {
    console.log(`jarvis-lan-agent listening on http://${host}:${port}`);
  });
}
