import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const clock = new Intl.DateTimeFormat('da-DK', {
  timeZone: 'Europe/Copenhagen', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const hhmm = epoch => clock.format(epoch * 1000).replace('.', ':');

async function cache(dir, name) {
  try {
    return JSON.parse(await readFile(join(dir, name + '.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function departures(board, live, now, category = 'Bus') {
  if (!Array.isArray(board?.rows)) return [];
  const same = live && live.version === board.version;
  const healthy = same && live.connected && now >= live.heartbeat && now - live.heartbeat <= 35;
  const result = [];
  for (const [i, row] of board.rows.entries()) {
    const planned = row[3];
    if (!Number.isSafeInteger(planned) || planned > now + 86400) continue;
    const [stamp, status, expected] = (same && live.updates?.[i]) || [];
    if (status === 'skipped') continue;
    const cancelled = status === 'cancelled';
    const fresh = healthy && status === 'expected' && stamp <= now && now - stamp <= 180 && Number.isSafeInteger(expected);
    const effective = fresh ? expected : planned;
    if (effective < now) continue;
    const delayMinutes = fresh ? Math.round((expected - planned) / 60) : null;
    const stale = Boolean(live && (!healthy || (status === 'expected' && !fresh) || status === 'ambiguous'));
    const delta = delayMinutes ? ' (' + (delayMinutes > 0 ? '+' : '') + delayMinutes + ' min.)' : '';
    result.push({
      line: board.line, category, direction: board.destination || '', cancelled, stale, delayMinutes,
      scheduledTime: hhmm(planned), effectiveTime: hhmm(effective), epoch: effective,
      label: cancelled ? 'Aflyst' : fresh ? 'Forventet' + delta : 'Planlagt',
    });
  }
  return result.sort((a, b) => a.epoch - b.epoch);
}

export function withMovia(provider, dir = process.env.ASTINUS_MOVIA_DIR, liveEnabled = process.env.ASTINUS_MOVIA_LIVE === '1', railDir = dir) {
  if (!dir) return provider;
  return {
    ...provider,
    status: () => ({ ...provider.status(), configured: true, movia: true }),
    async nextNear(options = {}) {
      if (['query', 'stopId', 'lat', 'lon', 'radiusMeters'].some(k => options[k] != null)) {
        return provider.nextNear(options);
      }
      const [bus, rail, overlay, legacy] = await Promise.all([
        cache(dir, 'bus'), cache(railDir, 'train'), liveEnabled ? cache(dir, 'live') : null,
        provider.status().configured ? provider.nextNear({ maxDepartures: 12 }).catch(() => null) : null,
      ]);
      const now = Math.floor(Date.now() / 1000);
      const live = liveEnabled ? overlay || {} : null;
      if (!bus && !rail && legacy) return legacy;
      const buses = departures(bus, live, now);
      const next = buses.find(d => !d.cancelled);
      const cancelled = buses.find(d => d.cancelled && (!next || d.epoch <= next.epoch));
      const railPattern = /tog|train|rail|metro|^(ICL?|RE|S|LYN|REG|ØR|M)\b/i;
      const train = legacy?.departures?.find(d => !d.cancelled && (railPattern.test(d.category) || railPattern.test(d.line)))
        || departures(rail, null, now, 'Tog')[0];
      const list = [...new Set([next, train, cancelled, ...buses].filter(Boolean))];
      return {
        mode: 'movia', stops: [{ name: bus?.name || 'Afgange' }],
        departures: list.slice(0, Math.max(1, Math.min(50, Number(options.maxDepartures) || 8))),
        observedAt: overlay?.observed ? new Date(overlay.observed * 1000).toISOString() : null,
        feed: !liveEnabled ? 'disabled' : !overlay?.connected ? 'offline'
          : overlay.version !== bus?.version || now - overlay.heartbeat > 35 ? 'stale' : 'connected',
        next, train, cancelled,
      };
    },
  };
}
