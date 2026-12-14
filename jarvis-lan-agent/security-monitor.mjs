/**
 * Deterministic LAN & Raspberry Pi security analyzer with severity-based routing.
 * Zero external dependencies; designed to minimize alert fatigue while catching
 * high-signal home-network security events.
 */

const OUI_VENDORS = Object.freeze({
  '00:03:93': 'Apple', '00:1c:b3': 'Apple', '28:cf:e9': 'Apple', '3c:15:c2': 'Apple',
  'a4:83:e7': 'Apple', 'ac:bc:32': 'Apple', 'd0:03:4b': 'Apple', 'f0:18:98': 'Apple',
  '00:0e:58': 'Sonos', '34:7e:5c': 'Sonos', '5c:aa:fd': 'Sonos', '78:28:ca': 'Sonos', 'b8:e9:37': 'Sonos',
  'b8:27:eb': 'Raspberry Pi', 'dc:a6:32': 'Raspberry Pi', 'e4:5f:01': 'Raspberry Pi', '2c:cf:67': 'Raspberry Pi',
  '00:17:88': 'Philips Hue (Signify)', 'ec:b5:fa': 'Philips Hue (Signify)',
  '24:0a:c4': 'Espressif (IoT)', '30:ae:a4': 'Espressif (IoT)', '7c:df:a1': 'Espressif (IoT)',
  '84:cc:a8': 'Espressif (IoT)', 'a4:cf:12': 'Espressif (IoT)', 'cc:50:e3': 'Espressif (IoT)',
  'e8:db:84': 'Shelly / Espressif', '3c:61:05': 'Shelly / Espressif', 'c4:5b:be': 'Shelly / Espressif',
  '00:11:32': 'Synology NAS', '90:09:d0': 'Synology NAS',
  '24:5e:be': 'QNAP NAS', '00:08:9b': 'QNAP NAS',
  '18:e8:29': 'Ubiquiti', '24:5a:4c': 'Ubiquiti', '68:d7:9a': 'Ubiquiti', '74:83:c2': 'Ubiquiti', 'fc:ec:da': 'Ubiquiti',
  '50:c7:bf': 'TP-Link', '60:32:b1': 'TP-Link', '98:da:c4': 'TP-Link', 'b0:be:76': 'TP-Link',
  '00:1e:58': 'D-Link', '28:c6:8e': 'Netgear', 'a0:40:a0': 'Netgear',
  '3c:a6:2f': 'AVM Fritz!Box', 'c8:0e:14': 'AVM Fritz!Box',
  'd4:ca:6d': 'MikroTik', '48:8f:5a': 'MikroTik',
  '00:1a:11': 'Google / Nest', '54:60:09': 'Google / Nest', 'f4:f5:d8': 'Google / Nest',
  '00:12:fb': 'Samsung', '50:01:bb': 'Samsung', '8c:77:12': 'Samsung', 'c4:73:1e': 'Samsung',
  '00:1b:21': 'Intel', '3c:97:0e': 'Intel', 'a0:a8:cd': 'Intel', '8c:8d:28': 'Intel',
  '00:e0:4c': 'Realtek', '52:54:00': 'QEMU / KVM', '00:50:56': 'VMware', '00:15:5d': 'Hyper-V',
  'fc:65:de': 'Amazon', '44:65:0d': 'Amazon', '04:d3:b0': 'Intel',
  '04:d9:f5': 'Asus', '2c:fd:a1': 'Asus', '00:e0:91': 'LG', '78:5d:c8': 'LG',
  '00:04:1f': 'Sony', 'a8:e3:ee': 'Sony', '98:b6:e9': 'Nintendo',
  '54:48:e6': 'Roborock / Xiaomi', '64:ce:01': 'Roborock / Xiaomi', '7c:49:eb': 'Xiaomi',
  '14:b4:57': 'IKEA / Silicon Labs', '70:ee:50': 'Netatmo',
});

/** Offline MAC OUI vendor lookup (zero network calls; detects locally-administered random MACs). */
export function lookupMacVendor(mac) {
  const clean = String(mac || '').trim().toLowerCase().replace(/-/g, ':');
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(clean)) return 'Ukendt';
  const prefix = clean.slice(0, 8);
  if (OUI_VENDORS[prefix]) return OUI_VENDORS[prefix];
  const firstOctet = parseInt(clean.slice(0, 2), 16);
  if ((firstOctet & 0x02) !== 0) return 'Privat / Randomiseret MAC';
  return 'Ukendt producent';
}

export function analyzeLanSecurity({
  observedDevices = [],
  knownDevices = {},
  gatewayIp = '',
  expectedGatewayMac = '',
  nowMs = Date.now(),
  offlineThresholdMs = 10 * 60_000,
} = {}) {
  const alerts = [];
  const normalizedKnown = Object.fromEntries(
    Object.entries(knownDevices || {}).map(([mac, meta]) => [mac.toLowerCase(), meta])
  );
  const ipToMacs = new Map();
  const seenMacs = new Set();

  for (const device of observedDevices) {
    const mac = String(device.mac || '').toLowerCase();
    const ip = String(device.ip || '');
    if (!mac || !ip) continue;
    seenMacs.add(mac);

    if (!ipToMacs.has(ip)) ipToMacs.set(ip, new Set());
    ipToMacs.get(ip).add(mac);

    const vendor = lookupMacVendor(mac);
    const known = normalizedKnown[mac];
    if (!known) {
      alerts.push({
        code: 'UNKNOWN_LAN_DEVICE',
        severity: 'critical',
        title: `Ny ukendt enhed på LAN (${ip})`,
        detail: `MAC ${mac} (${vendor} · ${device.state || 'UNKNOWN'}) er ikke i godkendelseslisten.`,
        mac,
        ip,
        vendor,
      });
    } else if (known.expectedIp && known.expectedIp !== ip) {
      alerts.push({
        code: 'DEVICE_IP_CHANGED',
        severity: 'info',
        title: `${known.label || mac} skiftede IP`,
        detail: `Forventede ${known.expectedIp}, observerede ${ip}.`,
        mac,
        ip,
        vendor,
      });
    }

    if (gatewayIp && expectedGatewayMac && ip === gatewayIp && mac !== expectedGatewayMac.toLowerCase()) {
      alerts.push({
        code: 'GATEWAY_MAC_CHANGED',
        severity: 'critical',
        title: 'Mulig ARP-spoofing: Router/gateway MAC ændret',
        detail: `Gateway ${gatewayIp} havde forventet MAC ${expectedGatewayMac.toLowerCase()}, men svarede som ${mac}.`,
        mac,
        ip,
        vendor,
      });
    }
  }

  for (const [mac, known] of Object.entries(normalizedKnown)) {
    if (seenMacs.has(mac)) continue;
    const isWatched = Boolean(known?.watchOffline) || known?.group === 'infrastructure';
    if (!isWatched || !known?.lastSeenAt) continue;
    const lastMs = Date.parse(known.lastSeenAt);
    if (!Number.isFinite(lastMs)) continue;
    const downMs = nowMs - lastMs;
    if (downMs >= offlineThresholdMs) {
      const downMin = Math.floor(downMs / 60_000);
      alerts.push({
        code: 'CRITICAL_DEVICE_OFFLINE',
        severity: 'warning',
        title: `Overvåget enhed offline: ${known.label || mac}`,
        detail: `${known.label || mac} (${lookupMacVendor(mac)}) har ikke været set på LAN i ${downMin} min.`,
        mac,
        group: known.group || 'infrastructure',
        offlineMinutes: downMin,
      });
    }
  }

  for (const [ip, macs] of ipToMacs) {
    if (macs.size > 1) {
      alerts.push({
        code: 'ARP_DUPLICATE_IP',
        severity: 'critical',
        title: `Flere MAC-adresser på samme IP (${ip})`,
        detail: `Observerede MAC-adresser: ${[...macs].join(', ')}.`,
        ip,
        macs: [...macs],
      });
    }
  }

  return alerts;
}

export function analyzePiholeAnomalies({
  summary = null,
  baselineQueries = null,
  spikeMultiplier = 2.5,
  highBlockPercent = 50,
  clientStats = [],
  clientBlockedThreshold = 250,
} = {}) {
  const alerts = [];
  if (!summary || typeof summary !== 'object') return alerts;

  const queries = Number(summary.queries);
  const percentBlocked = Number(summary.percentBlocked);

  if (Number.isFinite(queries) && Number.isFinite(baselineQueries) && baselineQueries > 0) {
    if (queries > baselineQueries * spikeMultiplier) {
      alerts.push({
        code: 'DNS_QUERY_SPIKE',
        severity: 'warning',
        title: 'Usædvanlig stigning i DNS-opslag (Pi-hole)',
        detail: `${queries} opslag observeret mod normalniveau ${baselineQueries} (>${spikeMultiplier}x).`,
        queries,
        baselineQueries,
      });
    }
  }

  if (Number.isFinite(percentBlocked) && percentBlocked >= highBlockPercent && Number.isFinite(queries) && queries >= 500) {
    alerts.push({
      code: 'DNS_HIGH_BLOCK_RATE',
      severity: 'warning',
      title: `Høj Pi-hole blokeringsrate (${percentBlocked.toFixed(1)}%)`,
      detail: `${summary.blocked ?? '?'} af ${queries} opslag blokeret — tjek om en IoT-enhed looper eller sender beaconing.`,
      percentBlocked,
      queries,
    });
  }

  for (const c of Array.isArray(clientStats) ? clientStats : []) {
    const cQueries = Number(c?.queries);
    const cBlocked = Number(c?.blocked);
    const cBaseline = Number(c?.baselineQueries);
    const name = String(c?.label || c?.client || c?.ip || 'ukendt klient').trim();
    const isSpike = Number.isFinite(cQueries) && Number.isFinite(cBaseline) && cBaseline > 0 && cQueries > cBaseline * spikeMultiplier;
    const isHighBlocked = Number.isFinite(cBlocked) && cBlocked >= clientBlockedThreshold;
    if (isSpike || isHighBlocked) {
      alerts.push({
        code: 'DNS_CLIENT_SPIKE',
        severity: 'warning',
        title: `Usædvanlig DNS-aktivitet fra ${name}`,
        detail: isHighBlocked
          ? `${cBlocked} blokerede DNS-opslag fra ${name} (mulig tracker/IoT-loop).`
          : `${cQueries} DNS-opslag fra ${name} mod normalniveau ${cBaseline} (>${spikeMultiplier}x).`,
        client: name,
        ip: c?.ip || null,
        queries: Number.isFinite(cQueries) ? cQueries : null,
        blocked: Number.isFinite(cBlocked) ? cBlocked : null,
      });
    }
  }

  return alerts;
}

export function analyzeHostSecurity({
  fail2banBans = 0,
  sshLogins = [],
  cpuTempC = null,
  diskUsedPercent = null,
  offlineServices = [],
} = {}) {
  const alerts = [];

  for (const login of Array.isArray(sshLogins) ? sshLogins : []) {
    alerts.push({
      code: 'PI_SSH_LOGIN',
      severity: 'critical',
      title: `SSH-login på Raspberry Pi (${login.user || 'ukendt'})`,
      detail: `Fra ${login.from || 'ukendt kilde'} kl. ${login.at || 'ukendt tidspunkt'}.`,
    });
  }

  if (Number.isFinite(fail2banBans) && fail2banBans > 0) {
    alerts.push({
      code: 'FAIL2BAN_BANS',
      severity: 'warning',
      title: `Fail2Ban har blokeret ${fail2banBans} IP-adresse(r)`,
      detail: 'Tjek SSH/perimeter-log på Raspberry Pi.',
      count: fail2banBans,
    });
  }

  for (const service of Array.isArray(offlineServices) ? offlineServices : []) {
    alerts.push({
      code: 'LOCAL_SERVICE_OFFLINE',
      severity: 'warning',
      title: `Lokal enhed/tjeneste svarer ikke: ${service}`,
      detail: `${service} fejlede sundhedstjek fra Raspberry Pi.`,
      service,
    });
  }

  if (Number.isFinite(cpuTempC) && cpuTempC >= 78) {
    alerts.push({
      code: 'PI_HIGH_TEMPERATURE',
      severity: 'warning',
      title: `Høj temperatur på Raspberry Pi (${cpuTempC} °C)`,
      detail: 'Kontrollér køling og belastning.',
      cpuTempC,
    });
  }

  if (Number.isFinite(diskUsedPercent) && diskUsedPercent >= 85) {
    alerts.push({
      code: 'PI_DISK_HIGH',
      severity: 'warning',
      title: `Lav diskplads på Raspberry Pi (${diskUsedPercent}% brugt)`,
      detail: 'Ryd gamle logs eller udvid lagerplads.',
      diskUsedPercent,
    });
  }

  return alerts;
}

/**
 * Route alerts by severity and quiet hours:
 * - critical -> immediate (Discord DM + Pushover, ignores quiet hours)
 * - warning  -> reportChannel outside quiet hours, briefingOnly during quiet hours
 * - info     -> briefingOnly (07:30 daily briefing)
 */
export function routeSecurityAlerts(alerts, { quietHours = false } = {}) {
  const immediate = [];
  const reportChannel = [];
  const briefingOnly = [];

  for (const alert of Array.isArray(alerts) ? alerts : []) {
    if (alert.severity === 'critical') {
      immediate.push(alert);
    } else if (alert.severity === 'warning') {
      if (quietHours) briefingOnly.push(alert);
      else reportChannel.push(alert);
    } else {
      briefingOnly.push(alert);
    }
  }

  return {
    total: immediate.length + reportChannel.length + briefingOnly.length,
    quietHours,
    immediate,
    reportChannel,
    briefingOnly,
  };
}

export const RISKY_LAN_PORTS = Object.freeze({
  21: 'FTP (ukrypteret)',
  23: 'Telnet (ukrypteret)',
  445: 'SMB / Windows fildeling',
  2375: 'Docker Daemon (ukrypteret TCP!)',
  3389: 'RDP (Remote Desktop)',
  5900: 'VNC (skærmdeling)',
  6379: 'Redis (ofte uden adgangskode)',
  27017: 'MongoDB (ofte uden adgangskode)',
});

/** Strict RFC 1918 / loopback check so local port audits NEVER probe public Internet IPs. */
export function isPrivateLanIp(ip) {
  const s = String(ip || '').trim();
  return /^(?:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})$/.test(s);
}

/** Pure-Node bounded TCP port probe restricted strictly to private LAN IPs. */
export async function auditLocalPorts({
  ip,
  ports = Object.keys(RISKY_LAN_PORTS).map(Number),
  timeoutMs = 600,
  probeFn = null,
} = {}) {
  if (!isPrivateLanIp(ip)) {
    throw new Error(`Port-audit er kun tilladt på lokale RFC 1918/loopback-IP'er (afviste "${ip}").`);
  }
  const cleanPorts = [...new Set((Array.isArray(ports) ? ports : []).map(Number).filter(p => Number.isInteger(p) && p >= 1 && p <= 65535))].slice(0, 20);
  const openPorts = [];
  const net = probeFn ? null : await import('node:net');

  for (const port of cleanPorts) {
    const isOpen = probeFn
      ? Boolean(await probeFn(ip, port))
      : await new Promise(resolve => {
        const sock = net.createConnection({ host: ip, port });
        let done = false;
        const finish = val => { if (!done) { done = true; try { sock.destroy(); } catch {} resolve(val); } };
        sock.setTimeout(timeoutMs);
        sock.once('connect', () => finish(true));
        sock.once('timeout', () => finish(false));
        sock.once('error', () => finish(false));
      });
    if (isOpen) openPorts.push(port);
  }
  return { ip, checked: cleanPorts.length, openPorts };
}

/** Generate security alerts for unexpected open risky ports on local LAN hosts. */
export function analyzeOpenPorts(hostAudits = [], { allowedByIp = {} } = {}) {
  const alerts = [];
  for (const audit of Array.isArray(hostAudits) ? hostAudits : []) {
    const ip = String(audit?.ip || '');
    const label = audit?.label || ip;
    const allowed = new Set((allowedByIp[ip] || []).map(Number));
    for (const port of Array.isArray(audit?.openPorts) ? audit.openPorts : []) {
      if (allowed.has(Number(port))) continue;
      const desc = RISKY_LAN_PORTS[port] || `Port ${port}`;
      alerts.push({
        code: 'RISKY_LAN_PORT_OPEN',
        severity: port === 23 || port === 2375 ? 'critical' : 'warning',
        title: `Åben risikoport på ${label}: ${port} (${desc})`,
        detail: `${label} (${ip}) eksponerer port ${port} (${desc}) på lokalnetværket.`,
        ip,
        port,
      });
    }
  }
  return alerts;
}

/** Detect SSH / ASTINUS HTTP failed-login brute-force bursts per source IP within a rolling window. */
export function analyzeAuthFailures(events = [], {
  nowMs = Date.now(),
  windowMs = 15 * 60_000,
  threshold = 5,
} = {}) {
  const byIp = new Map();
  for (const ev of Array.isArray(events) ? events : []) {
    const ip = String(ev?.ip || '').trim();
    if (!ip) continue;
    const atMs = ev?.at ? Date.parse(ev.at) : nowMs;
    if (Number.isFinite(atMs) && (nowMs - atMs) > windowMs) continue;
    if (!byIp.has(ip)) byIp.set(ip, { count: 0, sources: new Set() });
    const entry = byIp.get(ip);
    entry.count += 1;
    if (ev?.source) entry.sources.add(String(ev.source));
  }
  const alerts = [];
  for (const [ip, info] of byIp.entries()) {
    if (info.count >= threshold) {
      const src = [...info.sources].join(', ') || 'auth';
      alerts.push({
        code: 'AUTH_BRUTE_FORCE_SUSPECTED',
        severity: 'critical',
        title: `Gentagne fejl-logins fra ${ip} (${info.count} forsøg)`,
        detail: `${info.count} mislykkede login-forsøg (${src}) inden for ${Math.round(windowMs / 60_000)} min. Overvej UFW-blokering.`,
        ip,
        count: info.count,
        sources: [...info.sources],
      });
    }
  }
  return alerts;
}

/** Build a unified Danish weekly digest covering Network, Pi-hole, Password Sentinel, and Email Sorter. */
export function buildWeeklySecurityInboxDigest({
  lan = {},
  pihole = {},
  sentinel = {},
  email = {},
  alerts = [],
} = {}) {
  const criticalCount = alerts.filter(a => a.severity === 'critical').length;
  const warningCount = alerts.filter(a => a.severity === 'warning').length;
  const lines = [
    'ASTINUS Ugentlig Sikkerheds- & Indbakke-status',
    `• Netværk: ${lan.total ?? 0} enheder (${lan.unknownCount ?? 0} ukendte) · Alarmer: ${criticalCount} kritiske, ${warningCount} advarsler`,
    `• Pi-hole DNS: ${pihole.queries ?? 0} opslag (${pihole.blocked ?? 0} blokeret / ${Number(pihole.percentBlocked || 0).toFixed(1)}%)`,
    `• Password Sentinel: ${sentinel.entryCount ?? 0} konti i boks · ${sentinel.openFindingsCount ?? 0} åbne fund (${sentinel.criticalFindingsCount ?? 0} kritiske)`,
    `• E-mail & Nyhedsbreve: ${email.pendingBatches ?? 0} afventende sortering(er) · ${email.unsubscribedCount ?? 0} afmeldte nyhedsbreve`,
  ];
  return {
    title: 'ASTINUS Ugentlig Sikkerheds- & Indbakke-status',
    criticalCount,
    warningCount,
    text: lines.join('\n'),
  };
}
