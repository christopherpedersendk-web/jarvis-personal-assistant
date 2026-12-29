const DEFAULT_SPOT_BASE_URL = 'https://api.energidataservice.dk/dataset/DayAheadPrices';
const DEFAULT_WEATHER_BASE_URL = 'https://api.open-meteo.com/v1/forecast';
// Public coordinates for Emdrup St. / Hellerup area (no private street address)
const DEFAULT_LAT = 55.7201;
const DEFAULT_LON = 12.5413;

const WMO_LABELS_DA = {
  0: 'Klart vejr',
  1: 'Mest klart',
  2: 'Delvist skyet',
  3: 'Overskyet',
  45: 'Tåge',
  48: 'Rimtåge',
  51: 'Let støvregn',
  53: 'Støvregn',
  55: 'Tæt støvregn',
  61: 'Let regn',
  63: 'Regn',
  65: 'Kraftig regn',
  71: 'Let sne',
  73: 'Sne',
  75: 'Kraftig sne',
  80: 'Lette regnbyger',
  81: 'Regnbyger',
  82: 'Kraftige regnbyger',
  95: 'Tordenvejr',
};

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function classifySpotPriceLevel(dkkPerKwh) {
  if (!Number.isFinite(dkkPerKwh)) return 'unknown';
  if (dkkPerKwh < 0.8) return 'green';
  if (dkkPerKwh <= 1.5) return 'yellow';
  return 'red';
}

export function summarizeSpotPrices(records = [], { now = new Date() } = {}) {
  const byHour = new Map();
  for (const r of (Array.isArray(records) ? records : [])) {
    const rawDk = r?.TimeDK || r?.HourDK;
    const rawUtc = r?.TimeUTC || r?.HourUTC || rawDk;
    const rawPrice = r?.DayAheadPriceDKK ?? r?.SpotPriceDKK;
    if (!rawDk || !Number.isFinite(Number(rawPrice))) continue;
    const hourKey = `${String(rawDk).slice(0, 13)}:00:00`;
    const utcKey = `${String(rawUtc).slice(0, 13)}:00:00Z`;
    const entry = byHour.get(hourKey) || { hourDK: hourKey, hourUTC: utcKey, sum: 0, count: 0 };
    entry.sum += Number(rawPrice) / 1000;
    entry.count += 1;
    byHour.set(hourKey, entry);
  }
  const normalized = [...byHour.values()]
    .map(e => ({ hourDK: e.hourDK, hourUTC: e.hourUTC, priceDkkPerKwh: round2(e.sum / e.count) }))
    .sort((a, b) => a.hourDK.localeCompare(b.hourDK));

  if (!normalized.length) {
    return { area: 'DK2', available: false, level: 'unknown', current: null, cheapestWindow: null, peak: null, hours: [] };
  }

  const nowMs = now.getTime();
  const upcoming = normalized.filter(h => Date.parse(h.hourUTC) + 3_600_000 >= nowMs);
  const pool = upcoming.length ? upcoming : normalized;
  const next24 = pool.slice(0, 24);
  const current = next24[0];

  let peak = next24[0];
  for (const h of next24) {
    if (h.priceDkkPerKwh > peak.priceDkkPerKwh) peak = h;
  }

  // Cheapest contiguous 3-hour window (or shorter if < 3 hours available)
  const windowSize = Math.min(3, next24.length);
  let bestWindow = null;
  for (let i = 0; i <= next24.length - windowSize; i++) {
    const slice = next24.slice(i, i + windowSize);
    const avg = round2(slice.reduce((sum, item) => sum + item.priceDkkPerKwh, 0) / slice.length);
    if (!bestWindow || avg < bestWindow.avgDkkPerKwh) {
      bestWindow = {
        startHourDK: slice[0].hourDK,
        endHourDK: slice[slice.length - 1].hourDK,
        avgDkkPerKwh: avg,
        hours: windowSize,
      };
    }
  }

  return {
    area: 'DK2',
    available: true,
    level: classifySpotPriceLevel(current.priceDkkPerKwh),
    current,
    cheapestWindow: bestWindow,
    peak,
    hours: next24,
  };
}

export function summarizeWeather(payload = {}) {
  const current = payload.current || null;
  const hourly = payload.hourly || {};
  const times = Array.isArray(hourly.time) ? hourly.time : [];
  const temps = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
  const precips = Array.isArray(hourly.precipitation) ? hourly.precipitation : [];
  const winds = Array.isArray(hourly.wind_speed_10m) ? hourly.wind_speed_10m : [];

  if (!current && !times.length) {
    return { available: false, model: 'DMI HARMONIE', current: null, next24h: null, commuteAdvice: '' };
  }

  const sliceLen = Math.min(24, times.length);
  let minTemp = Infinity;
  let maxTemp = -Infinity;
  let totalPrecipMm = 0;
  let maxWindMs = 0;
  const rainHours = [];

  for (let i = 0; i < sliceLen; i++) {
    const t = Number(temps[i]);
    const p = Number(precips[i] || 0);
    const w = Number(winds[i] || 0);
    if (Number.isFinite(t)) {
      minTemp = Math.min(minTemp, t);
      maxTemp = Math.max(maxTemp, t);
    }
    if (Number.isFinite(p)) {
      totalPrecipMm += p;
      if (p >= 0.8) rainHours.push(String(times[i]).slice(11, 16));
    }
    if (Number.isFinite(w)) maxWindMs = Math.max(maxWindMs, w);
  }

  const currentCode = Number(current?.weather_code);
  const currentSummary = current
    ? {
        temperatureC: round2(current.temperature_2m),
        precipitationMm: round2(current.precipitation || 0),
        windSpeedMs: round2(current.wind_speed_10m || 0),
        condition: WMO_LABELS_DA[currentCode] || 'Ukendt vejr',
      }
    : null;

  let commuteAdvice = 'Tørt og roligt vejr i vente.';
  if (rainHours.length >= 2 || totalPrecipMm >= 3) {
    commuteAdvice = `Regn i vente (${rainHours.slice(0, 3).join(', ') || 'i dag'}, ca. ${round2(totalPrecipMm)} mm) — tag regntøj eller S-tog.`;
  } else if (maxWindMs >= 12) {
    commuteAdvice = `Kraftig blæst op til ${round2(maxWindMs)} m/s — ekstra modvind på cykel.`;
  } else if (Number.isFinite(minTemp) && minTemp <= 1) {
    commuteAdvice = `Koldt ned til ${round2(minTemp)} °C — risiko for glatte veje.`;
  }

  return {
    available: true,
    model: 'DMI HARMONIE',
    current: currentSummary,
    next24h: sliceLen
      ? {
          minTempC: Number.isFinite(minTemp) ? round2(minTemp) : null,
          maxTempC: Number.isFinite(maxTemp) ? round2(maxTemp) : null,
          totalPrecipMm: round2(totalPrecipMm),
          maxWindMs: round2(maxWindMs),
          rainHours: rainHours.slice(0, 6),
        }
      : null,
    commuteAdvice,
  };
}

export function createEnergyWeatherClient({
  env = process.env,
  control,
  fetcher = fetch,
  now = () => new Date(),
  spotBaseUrl = DEFAULT_SPOT_BASE_URL,
  weatherBaseUrl = DEFAULT_WEATHER_BASE_URL,
} = {}) {
  const lat = Number.isFinite(Number(env.JARVIS_WEATHER_LAT || env.REJSEPLANEN_DEFAULT_LAT))
    ? Number(env.JARVIS_WEATHER_LAT || env.REJSEPLANEN_DEFAULT_LAT)
    : DEFAULT_LAT;
  const lon = Number.isFinite(Number(env.JARVIS_WEATHER_LON || env.REJSEPLANEN_DEFAULT_LON))
    ? Number(env.JARVIS_WEATHER_LON || env.REJSEPLANEN_DEFAULT_LON)
    : DEFAULT_LON;
  const area = (env.JARVIS_ENERGY_AREA || 'DK2').trim().toUpperCase() === 'DK1' ? 'DK1' : 'DK2';

  async function fetchJson(url) {
    const run = async signal => {
      const response = await fetcher(url, {
        headers: { Accept: 'application/json' },
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`Ekstern datakilde returnerede HTTP ${response.status}.`);
      return response.json();
    };
    return control?.controlled ? control.controlled(run) : run(null);
  }

  async function getSpotPrices() {
    const start = new Date(now().getTime() - 3_600_000).toISOString().slice(0, 16);
    const params = new URLSearchParams({
      start,
      filter: JSON.stringify({ PriceArea: [area] }),
      sort: 'TimeDK ASC',
      limit: '192',
    });
    const data = await fetchJson(`${spotBaseUrl}?${params.toString()}`);
    const summary = summarizeSpotPrices(data.records || [], { now: now() });
    return { ...summary, area };
  }

  async function getWeather({ latitude = lat, longitude = lon } = {}) {
    const params = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      models: 'dmi_seamless',
      current: 'temperature_2m,precipitation,wind_speed_10m,weather_code',
      hourly: 'temperature_2m,precipitation,wind_speed_10m,weather_code',
      wind_speed_unit: 'ms',
      timezone: 'Europe/Copenhagen',
      forecast_days: '2',
    });
    const data = await fetchJson(`${weatherBaseUrl}?${params.toString()}`);
    if (latitude === lat && longitude === lon) {
      // Keep local forecast hours separate from the shared model and kiosk payloads.
      const hours = data.hourly;
      lastForecast = { observedAt:now().toISOString(), hours: Array.isArray(hours?.time)
        ? hours.time.slice(0, 50).map((time, i) => ({ time, code:hours.weather_code?.[i],
          mm:hours.precipitation?.[i] })) : [] };
    }
    return summarizeWeather(data);
  }

  let lastForecast = null;
  let cachedSnapshot = null;
  let cachedAtMs = 0;
  const CACHE_TTL_MS = 5 * 60_000;

  async function getSnapshot() {
    const nowMs = now().getTime();
    if (cachedSnapshot && (nowMs - cachedAtMs) < CACHE_TTL_MS) {
      return cachedSnapshot;
    }
    const [spotRes, weatherRes] = await Promise.allSettled([getSpotPrices(), getWeather()]);
    const snapshot = {
      observedAt: now().toISOString(),
      area,
      spotPrices: spotRes.status === 'fulfilled'
        ? spotRes.value
        : { area, available: false, level: 'unknown', error: spotRes.reason?.message || 'Kunne ikke hente elpriser.' },
      weather: weatherRes.status === 'fulfilled'
        ? weatherRes.value
        : { available: false, model: 'DMI HARMONIE', error: weatherRes.reason?.message || 'Kunne ikke hente vejrdata.' },
    };
    if (snapshot.spotPrices.available && snapshot.weather.available) {
      cachedSnapshot = snapshot;
      cachedAtMs = nowMs;
    }
    return snapshot;
  }

  return {
    status: () => ({ configured: true, area, model: 'DMI HARMONIE' }),
    peekForecast: () => structuredClone(lastForecast),
    getSpotPrices,
    getWeather,
    getSnapshot,
  };
}
