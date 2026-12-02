import { rejectSecrets } from './privacy.mjs';

export const ALLOWED_CURRENCIES = Object.freeze(['DKK', 'EUR', 'USD', 'SEK', 'NOK']);
export const ALLOWED_PAYMENT_METHODS = Object.freeze(['manual']);

const STORE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,39}$/;

function assertPublicHttpsOrigin(value, label = 'Butiksadresse') {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new Error(`${label} skal være en offentlig HTTPS-adresse.`);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} er ikke en gyldig URL.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
    host.includes(':') ||
    !host.includes('.')
  ) {
    throw new Error(`${label} skal være en offentlig HTTPS-origin uden sti eller lokal adresse.`);
  }
  return parsed.origin;
}

function assertOptionalTermsUrl(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 500) {
    throw new Error('Handelsbetingelser skal være en gyldig HTTPS-URL.');
  }
  rejectSecrets(value);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Handelsbetingelser er ikke en gyldig URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Handelsbetingelser skal bruge offentlig HTTPS.');
  }
  return parsed.href;
}

export function validateStoreDefinition(id, definition) {
  if (typeof id !== 'string' || !STORE_ID_PATTERN.test(id)) {
    throw new Error('Ugyldigt butiks-ID. Brug 2–40 små bogstaver, tal, bindestreg eller understregning.');
  }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new Error('Butiksdefinition mangler.');
  }
  const origin = assertPublicHttpsOrigin(definition.origin);
  const label = typeof definition.label === 'string' && definition.label.trim()
    ? definition.label.trim().slice(0, 80)
    : id;
  rejectSecrets(label);

  const methods = Array.isArray(definition.methods) && definition.methods.length
    ? [...new Set(definition.methods)]
    : ['manual'];
  if (methods.some(method => !ALLOWED_PAYMENT_METHODS.includes(method))) {
    throw new Error('Kun dokumenteret manuel betalingsoverdragelse er tilladt for butikker.');
  }

  const currencies = Array.isArray(definition.currencies) && definition.currencies.length
    ? [...new Set(definition.currencies)]
    : ['DKK', 'EUR'];
  if (currencies.some(currency => !ALLOWED_CURRENCIES.includes(currency))) {
    throw new Error('Butikken angiver en ikke-understøttet valuta.');
  }

  const terms = assertOptionalTermsUrl(definition.terms);
  return Object.freeze({
    id,
    label,
    origin,
    methods: Object.freeze(methods),
    currencies: Object.freeze(currencies),
    ...(terms ? { terms } : {}),
  });
}

export const DEFAULT_STORES = Object.freeze({
  proshop: validateStoreDefinition('proshop', {
    label: 'Proshop',
    origin: 'https://www.proshop.dk',
    methods: ['manual'],
    currencies: ['DKK'],
    terms: 'https://www.proshop.dk/handelsbetingelser.htm',
  }),
  amazon: validateStoreDefinition('amazon', {
    label: 'Amazon DE',
    origin: 'https://www.amazon.de',
    methods: ['manual'],
    currencies: ['EUR', 'DKK'],
    terms: 'https://www.amazon.de/gp/help/customer/display.html',
  }),
  elgiganten: validateStoreDefinition('elgiganten', {
    label: 'Elgiganten',
    origin: 'https://www.elgiganten.dk',
    methods: ['manual'],
    currencies: ['DKK'],
    terms: 'https://www.elgiganten.dk/kundeservice/handelsbetingelser',
  }),
  power: validateStoreDefinition('power', {
    label: 'POWER',
    origin: 'https://www.power.dk',
    methods: ['manual'],
    currencies: ['DKK'],
    terms: 'https://www.power.dk/kundeservice/handelsbetingelser/',
  }),
  komplett: validateStoreDefinition('komplett', {
    label: 'Komplett',
    origin: 'https://www.komplett.dk',
    methods: ['manual'],
    currencies: ['DKK'],
    terms: 'https://www.komplett.dk/kundeservice/salgsbetingelser',
  }),
  matas: validateStoreDefinition('matas', {
    label: 'Matas',
    origin: 'https://www.matas.dk',
    methods: ['manual'],
    currencies: ['DKK'],
    terms: 'https://www.matas.dk/handelsbetingelser',
  }),
  ikea: validateStoreDefinition('ikea', {
    label: 'IKEA',
    origin: 'https://www.ikea.com',
    methods: ['manual'],
    currencies: ['DKK', 'EUR'],
    terms: 'https://www.ikea.com/dk/da/customer-service/terms-conditions/',
  }),
});

export function createStoreRegistry(extraStores = {}) {
  const registry = { ...DEFAULT_STORES };
  if (extraStores && typeof extraStores === 'object') {
    for (const [id, definition] of Object.entries(extraStores)) {
      registry[id] = validateStoreDefinition(id, definition);
    }
  }
  return registry;
}
