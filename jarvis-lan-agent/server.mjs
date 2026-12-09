import http from 'node:http';
import os from 'node:os';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  analyzeLanSecurity,
  analyzePiholeAnomalies,
  analyzeHostSecurity,
  routeSecurityAlerts,
} from './security-monitor.mjs';

const execFileAsync = promisify(execFile);

const ALLOWED_HA_READ_DOMAINS = new Set(['sensor', 'binary_sensor', 'light', 'climate', 'media_player', 'switch', 'scene']);
const ALLOWED_HA_WRITE_SERVICES = Object.freeze({
  light: new Set(['turn_on', 'turn_off']),
  scene: new Set(['turn_on']),
  climate: new Set(['set_temperature']),
  media_player: new Set(['media_play', 'media_pause', 'volume_set']),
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

async function writeAtomicJson(filePath, data) {
  if (!filePath) return;
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => {});
  await rename(tmp, filePath);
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

export function classifyLanDevices(observed, knownMap = {}) {
  const normalizedKnown = Object.fromEntries(
    Object.entries(knownMap || {}).map(([mac, meta]) => [mac.toLowerCase(), meta])
  );
  const devices = observed.map(device => {
    const known = normalizedKnown[device.mac];
    return {
      ...device,
      known: Boolean(known),
      label: known?.label || null,
      trust: known?.trust || 'unknown',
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
  initialPushed = null,
  readNeighbors = defaultReadNeighbors,
  readHostSecurity = async () => ({ fail2banBans: 0, sshLogins: [], offlineServices: [] }),
  fetcher = fetch,
} = {}) {
  if (typeof readToken !== 'string' || readToken.length < 32) {
    throw new Error('JARVIS_LAN_READ_TOKEN skal være mindst 32 tegn.');
  }
  const entityAllowlist = new Set(allowedEntityIds);
  const resolvedKnownFile = knownDevicesFile || (dataDir ? join(dataDir, 'known-devices.json') : '');
  const resolvedPushedFile = pushedItemsFile || (dataDir ? join(dataDir, 'lan-pushed.json') : '');

  const liveKnownDevices = Object.fromEntries(
    Object.entries(knownDevices || {}).map(([mac, meta]) => [mac.toLowerCase(), { ...meta }]),
  );
  const pushedState = {
    items: Array.isArray(initialPushed?.items) ? initialPushed.items.slice(0, MAX_PUSHED_ITEMS) : [],
    blockedDomains: Array.isArray(initialPushed?.blockedDomains) ? initialPushed.blockedDomains.slice(0, MAX_BLOCKED_DOMAINS) : [],
  };

  async function persistKnownDevices() {
    if (resolvedKnownFile) await writeAtomicJson(resolvedKnownFile, liveKnownDevices);
  }

  async function persistPushedState() {
    if (resolvedPushedFile) await writeAtomicJson(resolvedPushedFile, pushedState);
  }

  async function fetchPiholeSummary() {
    if (!piholeApiUrl) return null;
    const headers = piholeApiToken ? { 'X-FTL-SID': piholeApiToken } : {};
    const response = await fetcher(piholeApiUrl, { headers, signal: AbortSignal.timeout(5000) });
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
    if (!piholeApiUrl || !piholeApiToken) return { pushedToPihole: false };
    try {
      const origin = new URL(piholeApiUrl).origin;
      const resp = await fetcher(new URL('/api/domains/deny/exact', origin), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-FTL-SID': piholeApiToken,
        },
        body: JSON.stringify({ domain, comment: 'Blokeret fra ASTINUS' }),
        signal: AbortSignal.timeout(5000),
      });
      return { pushedToPihole: resp.ok, piholeStatus: resp.status };
    } catch {
      return { pushedToPihole: false };
    }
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
          hostname: os.hostname(),
          uptimeSeconds: Math.floor(os.uptime()),
          loadAvg: os.loadavg().map(v => Math.round(v * 100) / 100),
          memoryFreeMb: Math.round(os.freemem() / (1024 * 1024)),
          memoryTotalMb: Math.round(os.totalmem() / (1024 * 1024)),
          cpuTempC,
          capabilities: {
            piholeConfigured: Boolean(piholeApiUrl),
            homeAssistantConfigured: Boolean(homeAssistantUrl && homeAssistantToken),
            homeWritesEnabled: Boolean(allowHomeWrites && writeToken),
            piholeWritesEnabled: Boolean(allowPiholeWrites && writeToken),
            pushQueueEnabled: Boolean(writeToken),
          },
          pushedCount: pushedState.items.filter(i => !i.acked).length,
          knownDevicesCount: Object.keys(liveKnownDevices).length,
        });
      }

      if (req.method === 'GET' && path === '/lan/devices') {
        const observed = await readNeighbors();
        return sendJson(res, 200, {
          observedAt: new Date().toISOString(),
          ...classifyLanDevices(observed, liveKnownDevices),
        });
      }

      if (req.method === 'POST' && path === '/lan/devices/known') {
        const input = await readBodyJson(req);
        const mac = String(input?.mac || '').trim().toLowerCase();
        const label = cleanText(input?.label || '', 60);
        const trustRaw = String(input?.trust || 'trusted').trim().toLowerCase();
        const trust = ALLOWED_TRUST_LEVELS.has(trustRaw) ? trustRaw : 'trusted';
        if (!MAC_PATTERN.test(mac)) {
          return sendJson(res, 400, { error: 'Angiv en gyldig MAC-adresse (fx aa:bb:cc:dd:ee:ff).' });
        }
        if (!label) {
          return sendJson(res, 400, { error: 'Angiv et navn til enheden.' });
        }
        liveKnownDevices[mac] = { label, trust, updatedAt: new Date().toISOString() };
        await persistKnownDevices();
        return sendJson(res, 200, { ok: true, mac, label, trust });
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
        if (!piholeApiUrl) {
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

      if (req.method === 'GET' && path === '/home/state') {
        if (!homeAssistantUrl || !homeAssistantToken) {
          return sendJson(res, 200, { configured: false, entities: [] });
        }
        const response = await fetcher(new URL('/api/states', homeAssistantUrl), {
          headers: { Authorization: `Bearer ${homeAssistantToken}` },
          signal: AbortSignal.timeout(6000),
        });
        if (!response.ok) {
          return sendJson(res, 502, { error: `Home Assistant svarede med HTTP ${response.status}.` });
        }
        const allStates = await response.json();
        const entities = (Array.isArray(allStates) ? allStates : [])
          .filter(item => {
            const id = String(item?.entity_id || '');
            const domain = id.split('.')[0];
            if (!ALLOWED_HA_READ_DOMAINS.has(domain)) return false;
            if (entityAllowlist.size > 0 && !entityAllowlist.has(id)) return false;
            return true;
          })
          .slice(0, 200)
          .map(item => ({
            entityId: item.entity_id,
            state: item.state,
            friendlyName: item.attributes?.friendly_name || item.entity_id,
            unit: item.attributes?.unit_of_measurement || null,
            deviceClass: item.attributes?.device_class || null,
            lastChanged: item.last_changed || null,
          }));
        return sendJson(res, 200, {
          configured: true,
          observedAt: new Date().toISOString(),
          entities,
        });
      }

      if (req.method === 'POST' && path === '/home/action') {
        if (!allowHomeWrites || !homeAssistantUrl || !homeAssistantToken) {
          return sendJson(res, 403, { error: 'Home Automation writes er deaktiveret på den lokale LAN-agent.' });
        }
        const input = await readBodyJson(req);
        const domain = String(input.domain || '');
        const service = String(input.service || '');
        const entityId = String(input.entityId || '');
        if (!Object.hasOwn(ALLOWED_HA_WRITE_SERVICES, domain) || !ALLOWED_HA_WRITE_SERVICES[domain].has(service)) {
          return sendJson(res, 403, { error: 'Home Assistant-tjenesten er ikke tilladt.' });
        }
        if (!entityId || (entityAllowlist.size > 0 && !entityAllowlist.has(entityId))) {
          return sendJson(res, 403, { error: 'Enheden ligger uden for den godkendte allowlist.' });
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
          const level = Number(input.volumeLevel);
          if (!Number.isFinite(level) || level < 0 || level > 0.85) {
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
        const response = await fetcher(new URL(`/api/services/${domain}/${service}`, homeAssistantUrl), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${homeAssistantToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) {
          return sendJson(res, 502, { error: `Home Assistant afviste handlingen (${response.status}).` });
        }
        return sendJson(res, 200, { ok: true, domain, service, entityId });
      }

      if (req.method === 'POST' && path === '/security/pihole/block') {
        if (!allowPiholeWrites) {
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
      return sendJson(res, 500, { error: error.message || 'Intern LAN-agent fejl.' });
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
  let knownDevices = {};
  if (knownDevicesFile) {
    try {
      knownDevices = JSON.parse(await readFile(knownDevicesFile, 'utf8'));
    } catch { /* optional file */ }
  }
  let initialPushed = null;
  if (pushedItemsFile) {
    try {
      initialPushed = JSON.parse(await readFile(pushedItemsFile, 'utf8'));
    } catch { /* optional file */ }
  }
  const server = createLanAgentServer({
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
    initialPushed,
  });
  server.listen(port, host, () => {
    console.log(`jarvis-lan-agent listening on http://${host}:${port}`);
  });
}
