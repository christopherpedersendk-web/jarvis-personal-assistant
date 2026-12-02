import http from 'node:http';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, timingSafeEqual } from 'node:crypto';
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

function digest(value) {
  return createHash('sha256').update(String(value || '')).digest();
}

function tokenMatches(presented, expected) {
  if (!expected || expected.length < 32 || typeof presented !== 'string' || !presented) return false;
  return timingSafeEqual(digest(presented), digest(expected));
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
  readNeighbors = defaultReadNeighbors,
  readHostSecurity = async () => ({ fail2banBans: 0, sshLogins: [], offlineServices: [] }),
  fetcher = fetch,
} = {}) {
  if (typeof readToken !== 'string' || readToken.length < 32) {
    throw new Error('JARVIS_LAN_READ_TOKEN skal være mindst 32 tegn.');
  }
  const entityAllowlist = new Set(allowedEntityIds);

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

  return http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, 'http://localhost');
    const path = parsedUrl.pathname;
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] || '';

    const isReadAuthorized = tokenMatches(bearer, readToken) || tokenMatches(bearer, writeToken);
    const isWriteAuthorized = Boolean(writeToken) && tokenMatches(bearer, writeToken);

    if (req.method === 'GET' && !isReadAuthorized) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    if (req.method === 'POST' && !isWriteAuthorized) {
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
          },
        });
      }

      if (req.method === 'GET' && path === '/lan/devices') {
        const observed = await readNeighbors();
        return sendJson(res, 200, {
          observedAt: new Date().toISOString(),
          ...classifyLanDevices(observed, knownDevices),
        });
      }

      if (req.method === 'GET' && path === '/security/pihole') {
        if (!piholeApiUrl) {
          return sendJson(res, 200, { configured: false, summary: null });
        }
        const summary = await fetchPiholeSummary();
        return sendJson(res, 200, {
          configured: true,
          observedAt: new Date().toISOString(),
          summary,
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
          ...analyzeLanSecurity({ observedDevices, knownDevices, gatewayIp, expectedGatewayMac }),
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
          return sendJson(res, 403, { error: 'Home Automation writes er deaktiveret på Raspberry Pi-agenten.' });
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
        if (!allowPiholeWrites || !piholeApiUrl) {
          return sendJson(res, 403, { error: 'Pi-hole writes er deaktiveret på Raspberry Pi-agenten.' });
        }
        const input = await readBodyJson(req);
        const domain = String(input.domain || '').trim().toLowerCase();
        if (!DOMAIN_PATTERN.test(domain) || domain.length > 253) {
          return sendJson(res, 400, { error: 'Angiv et gyldigt domænenavn.' });
        }
        return sendJson(res, 200, { ok: true, queuedDomain: domain, note: 'Domæne valideret til Pi-hole blokering.' });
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
    console.error('Refusing to bind 0.0.0.0. Set JARVIS_LAN_HOST to your Tailscale IP (100.x.y.z).');
    process.exit(1);
  }
  let knownDevices = {};
  if (process.env.JARVIS_LAN_KNOWN_DEVICES) {
    try {
      knownDevices = JSON.parse(await readFile(process.env.JARVIS_LAN_KNOWN_DEVICES, 'utf8'));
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
  });
  server.listen(port, host, () => {
    console.log(`jarvis-lan-agent listening on http://${host}:${port}`);
  });
}
