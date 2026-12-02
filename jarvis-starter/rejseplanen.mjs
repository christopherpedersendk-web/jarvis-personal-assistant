import { redactSecrets, rejectSecrets } from './privacy.mjs';

const DEFAULT_BASE_URL = 'https://www.rejseplanen.dk/api/';

function parseHafasTimeMinutes(dateStr, timeStr) {
  if (typeof dateStr !== 'string' || typeof timeStr !== 'string') return null;
  const iso = `${dateStr}T${timeStr}`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.round(ms / 60_000) : null;
}

function normalizeStop(raw) {
  const stop = raw?.StopLocation || raw;
  if (!stop || typeof stop !== 'object') return null;
  const extId = String(stop.extId || stop.id || '').trim();
  const name = String(stop.name || '').trim();
  if (!extId || !name) return null;
  return {
    stopId: extId,
    name,
    distanceMeters: Number.isFinite(Number(stop.dist)) ? Number(stop.dist) : null,
    lat: Number.isFinite(Number(stop.lat)) ? Number(stop.lat) : null,
    lon: Number.isFinite(Number(stop.lon)) ? Number(stop.lon) : null,
  };
}

function normalizeDeparture(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const scheduledTime = typeof raw.time === 'string' ? raw.time.slice(0, 5) : null;
  const scheduledDate = typeof raw.date === 'string' ? raw.date : null;
  const realtimeTime = typeof raw.rtTime === 'string' ? raw.rtTime.slice(0, 5) : null;
  const realtimeDate = typeof raw.rtDate === 'string' ? raw.rtDate : scheduledDate;

  let delayMinutes = null;
  if (scheduledDate && raw.time && realtimeDate && raw.rtTime) {
    const schedMin = parseHafasTimeMinutes(scheduledDate, raw.time);
    const rtMin = parseHafasTimeMinutes(realtimeDate, raw.rtTime);
    if (schedMin !== null && rtMin !== null) {
      delayMinutes = rtMin - schedMin;
    }
  }

  return {
    line: String(raw.name || raw.ProductAtStop?.name || '').trim(),
    category: String(raw.ProductAtStop?.catOutL || raw.type || '').trim() || null,
    direction: String(raw.direction || '').trim(),
    stop: String(raw.stop || '').trim(),
    stopId: String(raw.stopExtId || raw.stopid || '').trim() || null,
    scheduledTime,
    realtimeTime,
    effectiveTime: realtimeTime || scheduledTime,
    date: realtimeDate || scheduledDate,
    delayMinutes,
    track: raw.rtTrack || raw.track || null,
    cancelled: Boolean(raw.cancelled),
  };
}

function validateCoord(value, min, max, label) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`Ugyldig ${label}.`);
  }
  return num;
}

export function createRejseplanenClient({
  env = process.env,
  control,
  fetcher = fetch,
} = {}) {
  const apiKey = (env.REJSEPLANEN_API_KEY || '').trim();
  const baseUrl = DEFAULT_BASE_URL;
  const defaultLat = env.REJSEPLANEN_DEFAULT_LAT !== undefined && env.REJSEPLANEN_DEFAULT_LAT !== ''
    ? Number(env.REJSEPLANEN_DEFAULT_LAT)
    : null;
  const defaultLon = env.REJSEPLANEN_DEFAULT_LON !== undefined && env.REJSEPLANEN_DEFAULT_LON !== ''
    ? Number(env.REJSEPLANEN_DEFAULT_LON)
    : null;
  const defaultStopId = (env.REJSEPLANEN_DEFAULT_STOP_ID || '').trim() || null;
  const defaultStopQuery = (env.REJSEPLANEN_DEFAULT_STOP_QUERY || 'Emdrup St.').trim() || null;
  const configured = Boolean(apiKey);

  async function callApi(endpoint, params = {}) {
    if (!configured) {
      throw new Error('Rejseplanen API 2.0 er ikke konfigureret. Tilføj REJSEPLANEN_API_KEY i .env.');
    }
    const url = new URL(endpoint, baseUrl);
    url.searchParams.set('accessId', apiKey);
    url.searchParams.set('format', 'json');
    url.searchParams.set('lang', 'da');
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }

    const execute = async signal => {
      const response = await fetcher(url, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      const text = await response.text();
      if (Buffer.byteLength(text) > 512_000) {
        throw new Error('Rejseplanens svar overstiger størrelsesgrænsen.');
      }
      if (!response.ok) {
        throw new Error(redactSecrets(`Rejseplanen API svarede med HTTP ${response.status}.`, [apiKey]));
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('Ugyldigt JSON-svar fra Rejseplanen.');
      }
      if (data?.errorCode || data?.errorText) {
        throw new Error(redactSecrets(`Rejseplanen fejl: ${data.errorText || data.errorCode}`, [apiKey]));
      }
      return data;
    };

    return control ? control.controlled(execute) : execute(AbortSignal.timeout(10_000));
  }

  async function nearbyStops({ lat, lon, radiusMeters = 1000, maxStops = 5 } = {}) {
    const resolvedLat = validateCoord(lat ?? defaultLat, -90, 90, 'breddegrad');
    const resolvedLon = validateCoord(lon ?? defaultLon, -180, 180, 'længdegrad');
    const radius = Math.max(100, Math.min(5000, Math.round(Number(radiusMeters) || 1000)));
    const maxNo = Math.max(1, Math.min(15, Math.round(Number(maxStops) || 5)));

    const data = await callApi('location.nearbystops', {
      originCoordLat: resolvedLat,
      originCoordLong: resolvedLon,
      r: radius,
      maxNo,
    });
    const list = Array.isArray(data?.stopLocationOrCoordLocation) ? data.stopLocationOrCoordLocation : [];
    return {
      stops: list.map(normalizeStop).filter(Boolean),
      observedAt: new Date().toISOString(),
    };
  }

  async function searchStops(query, { maxStops = 6 } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > 120) {
      throw new Error('Angiv et stoppested eller stationsnavn på 1–120 tegn.');
    }
    rejectSecrets(query);
    const maxNo = Math.max(1, Math.min(15, Math.round(Number(maxStops) || 6)));
    const data = await callApi('location.name', {
      input: query.trim(),
      type: 'S',
      maxNo,
    });
    const list = Array.isArray(data?.stopLocationOrCoordLocation) ? data.stopLocationOrCoordLocation : [];
    return {
      stops: list.map(normalizeStop).filter(Boolean),
      observedAt: new Date().toISOString(),
    };
  }

  async function departures(stopId, { durationMinutes = 60, maxJourneys = 10 } = {}) {
    const cleanId = String(stopId || defaultStopId || '').trim();
    if (!/^[A-Za-z0-9@=_-]{1,120}$/.test(cleanId)) {
      throw new Error('Angiv et gyldigt stoppesteds-ID.');
    }
    const duration = Math.max(5, Math.min(360, Math.round(Number(durationMinutes) || 60)));
    const max = Math.max(1, Math.min(25, Math.round(Number(maxJourneys) || 10)));
    const data = await callApi('departureBoard', {
      id: cleanId,
      duration,
      maxJourneys: max,
    });
    const rawList = Array.isArray(data?.Departure) ? data.Departure : [];
    return {
      stopId: cleanId,
      departures: rawList.map(normalizeDeparture).filter(Boolean),
      observedAt: new Date().toISOString(),
    };
  }

  async function nextNear({
    lat,
    lon,
    stopId,
    query,
    radiusMeters = 1000,
    maxStops = 2,
    maxDepartures = 8,
  } = {}) {
    if (stopId) {
      const board = await departures(stopId, { maxJourneys: maxDepartures });
      return { mode: 'stop', stops: [{ stopId: board.stopId }], departures: board.departures, observedAt: board.observedAt };
    }
    if (query) {
      const found = await searchStops(query, { maxStops: 1 });
      if (!found.stops.length) {
        return { mode: 'search', stops: [], departures: [], observedAt: found.observedAt };
      }
      const board = await departures(found.stops[0].stopId, { maxJourneys: maxDepartures });
      return { mode: 'search', stops: found.stops, departures: board.departures, observedAt: board.observedAt };
    }
    if ((lat === undefined || lon === undefined) && defaultStopId && (defaultLat === null || defaultLon === null)) {
      const board = await departures(defaultStopId, { maxJourneys: maxDepartures });
      return { mode: 'default-stop', stops: [{ stopId: board.stopId }], departures: board.departures, observedAt: board.observedAt };
    }
    if ((lat === undefined || lon === undefined) && (defaultLat === null || defaultLon === null) && defaultStopQuery) {
      const found = await searchStops(defaultStopQuery, { maxStops: 1 });
      if (!found.stops.length) {
        return { mode: 'default-search', stops: [], departures: [], observedAt: found.observedAt };
      }
      const board = await departures(found.stops[0].stopId, { maxJourneys: maxDepartures });
      return { mode: 'default-search', stops: found.stops, departures: board.departures, observedAt: board.observedAt };
    }

    const nearby = await nearbyStops({ lat, lon, radiusMeters, maxStops });
    const perStop = Math.max(2, Math.ceil(maxDepartures / Math.max(1, nearby.stops.length)));
    const boards = await Promise.all(
      nearby.stops.map(stop => departures(stop.stopId, { maxJourneys: perStop }).catch(() => ({ departures: [] })))
    );
    const combined = boards
      .flatMap(board => board.departures)
      .sort((a, b) => String(a.effectiveTime || '').localeCompare(String(b.effectiveTime || '')))
      .slice(0, maxDepartures);

    return {
      mode: 'nearby',
      stops: nearby.stops,
      departures: combined,
      observedAt: new Date().toISOString(),
    };
  }

  return {
    status: () => ({
      configured,
      apiVersion: '2.0',
      hasDefaultLocation: Number.isFinite(defaultLat) && Number.isFinite(defaultLon),
      hasDefaultStop: Boolean(defaultStopId),
      defaultStopQuery,
    }),
    nearbyStops,
    searchStops,
    departures,
    nextNear,
  };
}
