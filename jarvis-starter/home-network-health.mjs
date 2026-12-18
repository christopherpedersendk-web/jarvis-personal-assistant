/**
 * Traffic-light (green / yellow / red / unknown) health overview for
 * Home Automation (air quality, climate, safety sensors, batteries) and
 * Home Network Security (LAN devices, Pi-hole DNS, Raspberry Pi host).
 */

const RANK = { unknown: 0, green: 1, yellow: 2, red: 3 };

function worstStatus(statuses) {
  if (!statuses.length) return 'unknown';
  let worst = 'unknown';
  for (const status of statuses) {
    if ((RANK[status] ?? 0) > (RANK[worst] ?? 0)) worst = status;
  }
  return worst;
}

function numeric(value) {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function evaluateAirAndHomeIndicators(entities = []) {
  const indicators = [];
  for (const entity of Array.isArray(entities) ? entities : []) {
    const id = String(entity?.entityId || '');
    const label = entity?.friendlyName || id;
    const state = String(entity?.state ?? '');
    const deviceClass = String(entity?.deviceClass || '').toLowerCase();
    const unit = String(entity?.unit || '').toLowerCase();
    const value = numeric(state);

    // Unavailable / unknown sensor
    if (['unavailable', 'unknown', ''].includes(state.toLowerCase())) {
      indicators.push({
        id,
        category: 'home',
        label,
        status: 'yellow',
        value: 'Utilgængelig',
        detail: 'Sensoren rapporterer ikke data.',
      });
      continue;
    }

    // Safety binary sensors (water leak, smoke, gas)
    if (['moisture', 'smoke', 'gas', 'carbon_monoxide'].includes(deviceClass)) {
      const triggered = state.toLowerCase() === 'on';
      indicators.push({
        id,
        category: 'safety',
        label,
        status: triggered ? 'red' : 'green',
        value: triggered ? 'ALARM' : 'OK',
        detail: triggered ? `Sikkerhedssensor aktiveret (${deviceClass}).` : 'Ingen alarm.',
      });
      continue;
    }

    // Door / window sensors (e.g. IKEA Parasoll)
    if (['door', 'window', 'opening'].includes(deviceClass)) {
      const open = state.toLowerCase() === 'on';
      indicators.push({
        id,
        category: 'perimeter',
        label,
        status: open ? 'yellow' : 'green',
        value: open ? 'Åben' : 'Lukket',
        detail: open ? 'Dør eller vindue er åbent.' : 'Lukket.',
      });
      continue;
    }

    // Air quality: PM2.5 (e.g. IKEA Vindstyrka / Vindriktning)
    if (deviceClass === 'pm25' || unit === 'µg/m³' || unit === 'ug/m3' || id.includes('pm25')) {
      if (value !== null) {
        const status = value > 35 ? 'red' : value > 12 ? 'yellow' : 'green';
        indicators.push({
          id,
          category: 'air',
          label,
          status,
          value: `${value} µg/m³`,
          detail: status === 'green' ? 'God luftkvalitet (PM2.5).' : status === 'yellow' ? 'Moderat partikelniveau — luft gerne ud.' : 'Dårlig luftkvalitet (høj PM2.5).',
        });
        continue;
      }
    }

    // Air quality: CO2
    if (deviceClass === 'carbon_dioxide' || (unit === 'ppm' && id.includes('co2'))) {
      if (value !== null) {
        const status = value > 1500 ? 'red' : value > 1000 ? 'yellow' : 'green';
        indicators.push({
          id,
          category: 'air',
          label,
          status,
          value: `${value} ppm`,
          detail: status === 'green' ? 'Normalt CO2-niveau.' : status === 'yellow' ? 'Forhøjet CO2 — anbefaler udluftning.' : 'Højt CO2-niveau — luft ud nu.',
        });
        continue;
      }
    }

    // Air quality: Humidity
    if (deviceClass === 'humidity' || (unit === '%' && id.includes('humidity'))) {
      if (value !== null) {
        const status = value < 20 || value > 70 ? 'red' : value < 30 || value > 60 ? 'yellow' : 'green';
        indicators.push({
          id,
          category: 'air',
          label,
          status,
          value: `${value}%`,
          detail: status === 'green' ? 'Behagelig luftfugtighed (30–60%).' : status === 'yellow' ? 'Lidt uden for ideel fugtighed.' : 'Kritisk luftfugtighed (tørt eller fugtrisiko).',
        });
        continue;
      }
    }

    // Indoor temperature
    if (deviceClass === 'temperature' || unit === '°c') {
      if (value !== null) {
        const status = value < 15 || value > 27 ? 'red' : value < 18 || value > 24 ? 'yellow' : 'green';
        indicators.push({
          id,
          category: 'climate',
          label,
          status,
          value: `${value} °C`,
          detail: status === 'green' ? 'Normal indendørstemperatur.' : 'Uden for komfortområde (18–24 °C).',
        });
        continue;
      }
    }

    // Sensor battery
    if (deviceClass === 'battery' || id.includes('battery')) {
      if (value !== null) {
        const status = value < 15 ? 'red' : value <= 30 ? 'yellow' : 'green';
        indicators.push({
          id,
          category: 'battery',
          label,
          status,
          value: `${value}%`,
          detail: status === 'green' ? 'Batteri OK.' : status === 'yellow' ? 'Lavt batteri snart.' : 'Skift batteri hurtigst muligt.',
        });
      }
    }
  }
  return indicators;
}

export function evaluateNetworkSecurityIndicators({ lanHealth = null, pihole = null, securityAlerts = null } = {}) {
  const indicators = [];

  // 1. LAN Security & ARP/Spoofing Alerts
  if (securityAlerts) {
    const critCount = securityAlerts.immediate?.length || 0;
    const warnCount = (securityAlerts.reportChannel?.length || 0) +
      (securityAlerts.briefingOnly || []).filter(a => a.severity === 'warning').length;
    const status = critCount > 0 ? 'red' : warnCount > 0 ? 'yellow' : 'green';
    indicators.push({
      id: 'net:security',
      category: 'security',
      label: 'Netværkssikkerhed (LAN / ARP)',
      status,
      value: critCount > 0 ? `${critCount} kritisk(e)` : warnCount > 0 ? `${warnCount} advarsel(er)` : 'OK',
      detail: critCount > 0
        ? securityAlerts.immediate[0].title
        : warnCount > 0
          ? 'Der er nye netværksadvarsler til gennemgang.'
          : 'Ingen ukendte enheder eller ARP-afvigelser.',
    });
  } else {
    indicators.push({
      id: 'net:security',
      category: 'security',
      label: 'Netværkssikkerhed (LAN / ARP)',
      status: 'unknown',
      value: 'Ikke forbundet',
      detail: 'Forbind Raspberry Pi LAN-agenten over Tailscale for live overvågning.',
    });
  }

  // 2. Pi-hole DNS
  if (pihole?.configured && pihole.summary) {
    const pct = numeric(pihole.summary.percentBlocked);
    const status = pct !== null && pct >= 50 ? 'yellow' : 'green';
    indicators.push({
      id: 'net:pihole',
      category: 'dns',
      label: 'Pi-hole DNS-filter',
      status,
      value: pct !== null ? `${pct.toFixed(1)}% blokeret` : 'Aktiv',
      detail: `${pihole.summary.queries ?? '?'} opslag · ${pihole.summary.uniqueClients ?? '?'} aktive klienter.`,
    });
  } else {
    indicators.push({
      id: 'net:pihole',
      category: 'dns',
      label: 'Pi-hole DNS-filter',
      status: 'unknown',
      value: 'Ikke konfigureret',
      detail: 'Pi-hole API er endnu ikke forbundet på Raspberry Pi.',
    });
  }

  // 3. Raspberry Pi Host Health
  if (lanHealth?.ok) {
    const temp = numeric(lanHealth.cpuTempC);
    const status = temp !== null && temp >= 78 ? 'red' : temp !== null && temp >= 70 ? 'yellow' : 'green';
    indicators.push({
      id: 'net:pi-host',
      category: 'host',
      label: `Raspberry Pi (${lanHealth.hostname || 'LAN-agent'})`,
      status,
      value: temp !== null ? `${temp} °C` : 'Online',
      detail: `Ledig RAM: ${lanHealth.memoryFreeMb ?? '?'} MB / ${lanHealth.memoryTotalMb ?? '?'} MB.`,
    });
  } else {
    indicators.push({
      id: 'net:pi-host',
      category: 'host',
      label: 'Raspberry Pi LAN-agent',
      status: 'unknown',
      value: 'Offline / ikke opsat',
      detail: 'Ingen kontakt til jarvis-lan-agent over Tailscale.',
    });
  }

  return indicators;
}

export function buildHomeNetworkHealth({
  configured = false,
  lanHealth = null,
  pihole = null,
  securityAlerts = null,
  homeState = null,
  now = () => Date.now(),
} = {}) {
  const networkIndicators = evaluateNetworkSecurityIndicators({ lanHealth, pihole, securityAlerts });
  const homeIndicators = evaluateAirAndHomeIndicators(homeState?.entities || []);
  const all = [...networkIndicators, ...homeIndicators];

  const counts = { green: 0, yellow: 0, red: 0, unknown: 0 };
  for (const item of all) {
    counts[item.status] = (counts[item.status] || 0) + 1;
  }

  const networkOverall = worstStatus(networkIndicators.map(i => i.status));
  const homeOverall = worstStatus(homeIndicators.map(i => i.status));
  const overall = worstStatus([networkOverall, homeOverall]);

  return {
    configured,
    lanResponded: Boolean(lanHealth?.ok),
    homeResponded: Boolean(homeState?.configured && homeState.ok !== false && Array.isArray(homeState.entities)),
    observedAt: new Date(now()).toISOString(),
    overall,
    counts,
    network: {
      overall: networkOverall,
      indicators: networkIndicators,
    },
    home: {
      overall: homeOverall,
      indicators: homeIndicators,
    },
  };
}
