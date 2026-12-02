/**
 * Deterministic LAN & Raspberry Pi security analyzer with severity-based routing.
 * Zero external dependencies; designed to minimize alert fatigue while catching
 * high-signal home-network security events.
 */

export function analyzeLanSecurity({
  observedDevices = [],
  knownDevices = {},
  gatewayIp = '',
  expectedGatewayMac = '',
} = {}) {
  const alerts = [];
  const normalizedKnown = Object.fromEntries(
    Object.entries(knownDevices || {}).map(([mac, meta]) => [mac.toLowerCase(), meta])
  );
  const ipToMacs = new Map();

  for (const device of observedDevices) {
    const mac = String(device.mac || '').toLowerCase();
    const ip = String(device.ip || '');
    if (!mac || !ip) continue;

    if (!ipToMacs.has(ip)) ipToMacs.set(ip, new Set());
    ipToMacs.get(ip).add(mac);

    const known = normalizedKnown[mac];
    if (!known) {
      alerts.push({
        code: 'UNKNOWN_LAN_DEVICE',
        severity: 'critical',
        title: `Ny ukendt enhed på LAN (${ip})`,
        detail: `MAC ${mac} (${device.state || 'UNKNOWN'}) er ikke i godkendelseslisten.`,
        mac,
        ip,
      });
    } else if (known.expectedIp && known.expectedIp !== ip) {
      alerts.push({
        code: 'DEVICE_IP_CHANGED',
        severity: 'info',
        title: `${known.label || mac} skiftede IP`,
        detail: `Forventede ${known.expectedIp}, observerede ${ip}.`,
        mac,
        ip,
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
