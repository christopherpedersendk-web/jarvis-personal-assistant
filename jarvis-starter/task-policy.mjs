const MIN_INTERVAL = 60;
const MAX_INTERVAL = 30 * 24 * 60;
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const READ_CATEGORIES = ['research', 'briefing', 'monitor'];
const READ_PERMISSIONS = Object.freeze(['web.search']);
const DEFAULT_RETRY = Object.freeze({ maxRetries: 1, delayMinutes: 5 });
const DEFAULT_MISSED = Object.freeze({ mode: 'coalesce', maxLatenessMinutes: 120 });
const DEFAULT_DELIVERY = Object.freeze({ channel: 'inbox', quietStart: '22:00', quietEnd: '07:00', deduplicate: true });
const DEFAULT_BUDGET = Object.freeze({ maxRunsPerDay: 10, maxOutputTokens: 3500 });

function fields(value, allowed, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) throw new Error(message);
}

function checkedRetry(value = {}) {
  fields(value, ['maxRetries', 'delayMinutes'], 'Ugyldig genforsøgspolitik.');
  const result = { ...DEFAULT_RETRY, ...value };
  if (!Number.isInteger(result.maxRetries) || result.maxRetries < 0 || result.maxRetries > 3 ||
      !Number.isInteger(result.delayMinutes) || result.delayMinutes < 1 || result.delayMinutes > 180) throw new Error('Ugyldig genforsøgspolitik.');
  return result;
}

function checkedMissed(value = {}) {
  fields(value, ['mode', 'maxLatenessMinutes'], 'Ugyldig politik for oversprungne kørsler.');
  const result = { ...DEFAULT_MISSED, ...value };
  if (!['coalesce', 'skip', 'pause'].includes(result.mode) || !Number.isInteger(result.maxLatenessMinutes) ||
      result.maxLatenessMinutes < 1 || result.maxLatenessMinutes > MAX_INTERVAL) throw new Error('Ugyldig politik for oversprungne kørsler.');
  return result;
}

function checkedDelivery(value = {}) {
  fields(value, Object.keys(DEFAULT_DELIVERY), 'Ugyldig leveringspolitik.');
  const result = { ...DEFAULT_DELIVERY, ...value };
  // Job parameters cannot add a recipient, channel, integration or permission.
  if (result.channel !== 'inbox' || !CLOCK.test(result.quietStart) || !CLOCK.test(result.quietEnd) ||
      result.quietStart === result.quietEnd || typeof result.deduplicate !== 'boolean') throw new Error('Ugyldig leveringspolitik.');
  return result;
}

function checkedBudget(value = {}) {
  fields(value, Object.keys(DEFAULT_BUDGET), 'Ugyldigt opgavebudget.');
  const result = { ...DEFAULT_BUDGET, ...value };
  if (!Number.isInteger(result.maxRunsPerDay) || result.maxRunsPerDay < 1 || result.maxRunsPerDay > 100 ||
      !Number.isInteger(result.maxOutputTokens) || result.maxOutputTokens < 256 || result.maxOutputTokens > 12000)
    throw new Error('Ugyldigt opgavebudget.');
  return result;
}

function checkedParameters(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 20)
    throw new Error('Opgaveparametre skal være et lille objekt med navngivne værdier.');
  const scalar = item => item === null || typeof item === 'boolean' ||
    typeof item === 'number' && Number.isFinite(item) || typeof item === 'string' && item.length <= 1000;
  const result = {};
  for (const key of Object.keys(value).sort()) {
    const item = value[key];
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key) ||
        !(scalar(item) || Array.isArray(item) && item.length <= 20 && item.every(scalar))) throw new Error('Ugyldige opgaveparametre.');
    result[key] = structuredClone(item);
  }
  if (JSON.stringify(result).length > 4000) throw new Error('Opgaveparametrene er for store.');
  return result;
}

function checkedZone(value = 'Europe/Copenhagen') {
  if (typeof value !== 'string' || value.length > 80) throw new Error('Ugyldig tidszone.');
  try { new Intl.DateTimeFormat('en', { timeZone: value }); }
  catch { throw new Error('Ugyldig tidszone.'); }
  return value;
}

export { MIN_INTERVAL, MAX_INTERVAL, CLOCK, READ_CATEGORIES, READ_PERMISSIONS, fields, checkedRetry, checkedMissed, checkedDelivery, checkedBudget, checkedParameters, checkedZone };
