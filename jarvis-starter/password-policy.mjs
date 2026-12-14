// Zero-dependency user-defined Password Ruleset & CSPRNG Generator Engine (Node 22 built-in node:crypto).
// Guarantees unbiased cryptographic randomness via crypto.randomInt() (never Math.random()),
// supports global + per-site custom rulesets, passphrase mode, reuse/history checks, and k-anonymity screening.

import { createHash, randomInt } from 'node:crypto';

const UPPERCASE_ALL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWERCASE_ALL = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS_ALL = '0123456789';
const DEFAULT_SYMBOLS = '!@#$%^&*()-_=+[]{}';
const AMBIGUOUS_CHARS = new Set(['0', 'O', 'o', '1', 'l', 'I', '|']);

// Curated 256-word high-clarity wordlist for zero-dependency Diceware-style passphrases (~8 bits/word).
const PASSPHRASE_WORDS = Object.freeze([
  'abacus', 'acorn', 'admiral', 'agate', 'albatross', 'alder', 'amber', 'anchor',
  'anvil', 'apricot', 'arctic', 'arrow', 'aspen', 'atlas', 'aurora', 'autumn',
  'badger', 'bamboo', 'banjo', 'banyan', 'barley', 'basalt', 'beacon', 'beaver',
  'belfry', 'birch', 'bison', 'blizzard', 'blossom', 'bobcat', 'boulder', 'bramble',
  'breeze', 'bridge', 'bronze', 'brook', 'buffalo', 'cactus', 'cairn', 'caldera',
  'camel', 'canopy', 'canyon', 'caribou', 'cascade', 'castle', 'cedar', 'chalice',
  'cheetah', 'cherry', 'chisel', 'cinder', 'citadel', 'citrus', 'cliff', 'clover',
  'cobalt', 'comet', 'compass', 'condor', 'copper', 'coral', 'cougar', 'crater',
  'cricket', 'crimson', 'crocus', 'crown', 'crystal', 'cypress', 'dagger', 'dahlia',
  'dawn', 'delta', 'desert', 'diamond', 'dolphin', 'dragon', 'drift', 'drizzle',
  'dune', 'eagle', 'eclipse', 'elder', 'ember', 'emerald', 'ermine', 'estuary',
  'falcon', 'fathom', 'feather', 'fennel', 'fern', 'fjord', 'flint', 'flora',
  'forest', 'fossil', 'foxglove', 'frost', 'galaxy', 'garnet', 'gazelle', 'geyser',
  'ginger', 'glacier', 'granite', 'gravel', 'griffin', 'grove', 'harbor', 'harvest',
  'hawk', 'hazel', 'heather', 'hemlock', 'heron', 'horizon', 'hornet', 'husky',
  'ibex', 'icicle', 'iguana', 'indigo', 'inlet', 'iris', 'ironwood', 'island',
  'ivory', 'jackal', 'jade', 'jaguar', 'jasmine', 'jasper', 'juniper', 'kestrel',
  'kettle', 'kingdom', 'kiwi', 'lagoon', 'lantern', 'larch', 'larkspur', 'laurel',
  'lavender', 'leopard', 'lichen', 'lilac', 'linden', 'lotus', 'lunar', 'lynx',
  'magnet', 'magpie', 'mahogany', 'mallard', 'mango', 'mantis', 'maple', 'marble',
  'marigold', 'marmot', 'marsh', 'meadow', 'mercury', 'merlin', 'mesa', 'meteor',
  'mica', 'mimosa', 'mirage', 'monarch', 'monsoon', 'moose', 'moraine', 'moss',
  'mulberry', 'mustang', 'myrtle', 'narwhal', 'nebula', 'nectar', 'nettle', 'nickel',
  'nimbus', 'north', 'nutmeg', 'oakwood', 'oasis', 'obsidian', 'ocelot', 'ochre',
  'olive', 'onyx', 'opal', 'oracle', 'orchard', 'orchid', 'oriole', 'osprey',
  'otter', 'owl', 'oyster', 'paladin', 'panther', 'papaya', 'paragon', 'pebble',
  'pelican', 'pendulum', 'pepper', 'peregrine', 'petal', 'pewter', 'phoenix', 'pine',
  'pinnacle', 'pioneer', 'pistachio', 'planet', 'platinum', 'plover', 'poplar', 'prairie',
  'prism', 'puffin', 'puma', 'quartz', 'quasar', 'quince', 'quiver', 'raven',
  'redwood', 'reef', 'riddle', 'ridge', 'river', 'robin', 'rowan', 'ruby',
  'saffron', 'saguaro', 'salmon', 'sapphire', 'savanna', 'scarlet', 'sequoia', 'serpent',
]);

export function sha1Hex(value) {
  return createHash('sha1').update(String(value ?? ''), 'utf8').digest('hex').toUpperCase();
}

export function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function cleanStr(value, max = 120) {
  return String(value ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function cleanInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function filterAmbiguous(chars, excludeAmbiguous) {
  if (!excludeAmbiguous) return chars;
  return [...chars].filter(ch => !AMBIGUOUS_CHARS.has(ch)).join('');
}

function sanitizeAllowedSymbols(raw) {
  const src = typeof raw === 'string' ? raw : DEFAULT_SYMBOLS;
  const cleaned = [...new Set([...src].filter(ch => {
    const code = ch.charCodeAt(0);
    return code >= 33 && code <= 126 && !/[A-Za-z0-9]/.test(ch);
  }))].join('');
  return cleaned.slice(0, 40);
}

export function defaultRuleset() {
  return {
    id: 'default',
    name: 'Standard stærk regel',
    mode: 'random',
    minLength: 20,
    maxLength: 24,
    requireUppercase: true,
    minUppercase: 2,
    requireLowercase: true,
    minLowercase: 2,
    requireDigits: true,
    minDigits: 2,
    requireSymbols: true,
    minSymbols: 2,
    allowedSymbols: DEFAULT_SYMBOLS,
    excludeAmbiguous: true,
    forbiddenSubstrings: [],
    maxConsecutiveRepeated: 2,
    preventReuseAcrossVault: true,
    preventHistoryReuseCount: 5,
    maxAgeDays: 180,
    passphrase: {
      wordCount: 5,
      separator: '-',
      capitalize: true,
      includeNumber: true,
    },
    siteTemplate: {
      casing: 'title',
      splitBias: 'floor',
      pattern: '{first}{base}{second}',
    },
  };
}

export function builtinRulesetPresets() {
  return [
    defaultRuleset(),
    {
      ...defaultRuleset(),
      id: 'legacy-16',
      name: 'Kompatibel (16 tegn, basale symboler)',
      minLength: 16,
      maxLength: 16,
      minUppercase: 2,
      minLowercase: 2,
      minDigits: 2,
      minSymbols: 1,
      allowedSymbols: '!@#$%*-_+',
    },
    {
      ...defaultRuleset(),
      id: 'passphrase-5',
      name: 'Adgangsfrase (5 ord + tal)',
      mode: 'passphrase',
      minLength: 20,
      maxLength: 64,
      requireSymbols: false,
      minSymbols: 0,
      passphrase: {
        wordCount: 5,
        separator: '-',
        capitalize: true,
        includeNumber: true,
      },
    },
    {
      ...defaultRuleset(),
      id: 'site-template',
      name: 'Site-skabelon (fx Face<standard>Book)',
      mode: 'site_template',
      minLength: 8,
      maxLength: 128,
      requireSymbols: false,
      minSymbols: 0,
      siteTemplate: {
        casing: 'title',
        splitBias: 'floor',
        pattern: '{first}{base}{second}',
      },
    },
  ];
}

export function normalizeRuleset(raw = {}, fallbackId = 'default') {
  const base = defaultRuleset();
  const idRaw = cleanStr(raw?.id || fallbackId, 48).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  const id = idRaw || 'default';
  const mode = raw?.mode === 'passphrase'
    ? 'passphrase'
    : raw?.mode === 'site_template'
      ? 'site_template'
      : 'random';
  const minLength = cleanInt(raw?.minLength, 8, 128, mode === 'site_template' ? 8 : base.minLength);
  const maxLength = Math.max(minLength, cleanInt(raw?.maxLength, minLength, 128, Math.max(minLength, mode === 'site_template' ? 128 : base.maxLength)));
  const requireUppercase = raw?.requireUppercase !== undefined ? Boolean(raw.requireUppercase) : base.requireUppercase;
  const requireLowercase = raw?.requireLowercase !== undefined ? Boolean(raw.requireLowercase) : base.requireLowercase;
  const requireDigits = raw?.requireDigits !== undefined ? Boolean(raw.requireDigits) : base.requireDigits;
  const requireSymbols = raw?.requireSymbols !== undefined ? Boolean(raw.requireSymbols) : (mode === 'random' ? base.requireSymbols : false);

  const allowedSymbols = sanitizeAllowedSymbols(raw?.allowedSymbols ?? base.allowedSymbols);
  const effectiveRequireSymbols = requireSymbols && allowedSymbols.length > 0;

  let minUppercase = requireUppercase ? cleanInt(raw?.minUppercase, 1, 32, base.minUppercase) : 0;
  let minLowercase = requireLowercase ? cleanInt(raw?.minLowercase, 1, 32, base.minLowercase) : 0;
  let minDigits = requireDigits ? cleanInt(raw?.minDigits, 1, 32, base.minDigits) : 0;
  let minSymbols = effectiveRequireSymbols ? cleanInt(raw?.minSymbols, 1, 32, base.minSymbols) : 0;

  if (mode === 'random' && !requireUppercase && !requireLowercase && !requireDigits && !effectiveRequireSymbols) {
    throw new Error('Regelsættet skal tillade mindst én tegnklasse (store, små, tal eller symboler).');
  }
  const requiredTotal = minUppercase + minLowercase + minDigits + minSymbols;
  if (mode === 'random' && requiredTotal > maxLength) {
    throw new Error(`Summen af minimumskrav (${requiredTotal}) overstiger maks. længde (${maxLength}).`);
  }
  const effectiveMinLength = mode === 'random' ? Math.max(minLength, requiredTotal) : minLength;

  const rawForbidden = Array.isArray(raw?.forbiddenSubstrings)
    ? raw.forbiddenSubstrings
    : typeof raw?.forbiddenSubstrings === 'string'
      ? raw.forbiddenSubstrings.split(/[\n,;]+/)
      : [];
  const forbiddenSubstrings = [...new Set(
    rawForbidden.map(s => cleanStr(s, 48).toLowerCase()).filter(s => s.length >= 2)
  )].slice(0, 40);

  const rawSep = typeof raw?.passphrase?.separator === 'string' ? raw.passphrase.separator.slice(0, 3) : base.passphrase.separator;
  const separator = /^[-_.!@#+= ]{0,3}$/.test(rawSep) ? rawSep : '-';

  const stRaw = raw?.siteTemplate && typeof raw.siteTemplate === 'object' ? raw.siteTemplate : {};
  const stCasing = ['title', 'upper', 'lower'].includes(stRaw.casing) ? stRaw.casing : base.siteTemplate.casing;
  const stSplitBias = ['floor', 'ceil'].includes(stRaw.splitBias) ? stRaw.splitBias : base.siteTemplate.splitBias;
  const stPatternRaw = typeof stRaw.pattern === 'string' ? stRaw.pattern.trim().slice(0, 64) : base.siteTemplate.pattern;
  const stPattern = stPatternRaw.includes('{base}') && /^[A-Za-z0-9{}_!@#$%^&*()-+=.:-]{6,64}$/.test(stPatternRaw)
    ? stPatternRaw
    : base.siteTemplate.pattern;

  return {
    id,
    name: cleanStr(raw?.name || (id === 'default' ? base.name : id), 80) || base.name,
    mode,
    minLength: effectiveMinLength,
    maxLength: Math.max(effectiveMinLength, maxLength),
    requireUppercase,
    minUppercase,
    requireLowercase,
    minLowercase,
    requireDigits,
    minDigits,
    requireSymbols: effectiveRequireSymbols,
    minSymbols,
    allowedSymbols: allowedSymbols || DEFAULT_SYMBOLS,
    excludeAmbiguous: raw?.excludeAmbiguous !== undefined ? Boolean(raw.excludeAmbiguous) : base.excludeAmbiguous,
    forbiddenSubstrings,
    maxConsecutiveRepeated: cleanInt(raw?.maxConsecutiveRepeated, 1, 10, base.maxConsecutiveRepeated),
    preventReuseAcrossVault: raw?.preventReuseAcrossVault !== undefined ? Boolean(raw.preventReuseAcrossVault) : true,
    preventHistoryReuseCount: cleanInt(raw?.preventHistoryReuseCount, 0, 20, base.preventHistoryReuseCount),
    maxAgeDays: cleanInt(raw?.maxAgeDays, 0, 3650, base.maxAgeDays),
    passphrase: {
      wordCount: cleanInt(raw?.passphrase?.wordCount, 3, 10, base.passphrase.wordCount),
      separator,
      capitalize: raw?.passphrase?.capitalize !== undefined ? Boolean(raw.passphrase.capitalize) : base.passphrase.capitalize,
      includeNumber: raw?.passphrase?.includeNumber !== undefined ? Boolean(raw.passphrase.includeNumber) : base.passphrase.includeNumber,
    },
    siteTemplate: {
      casing: stCasing,
      splitBias: stSplitBias,
      pattern: stPattern,
    },
  };
}

function pickChar(alphabet) {
  return alphabet[randomInt(0, alphabet.length)];
}

function secureShuffle(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function maxConsecutiveRun(str) {
  let maxRun = 0;
  let current = 0;
  let prev = '';
  for (const ch of str) {
    if (ch === prev) {
      current += 1;
    } else {
      prev = ch;
      current = 1;
    }
    if (current > maxRun) maxRun = current;
  }
  return maxRun;
}

function buildCharPools(ruleset) {
  const upper = filterAmbiguous(UPPERCASE_ALL, ruleset.excludeAmbiguous);
  const lower = filterAmbiguous(LOWERCASE_ALL, ruleset.excludeAmbiguous);
  const digits = filterAmbiguous(DIGITS_ALL, ruleset.excludeAmbiguous);
  const symbols = filterAmbiguous(ruleset.allowedSymbols || DEFAULT_SYMBOLS, ruleset.excludeAmbiguous);
  return { upper, lower, digits, symbols };
}

function generateRandomCandidate(ruleset) {
  const { upper, lower, digits, symbols } = buildCharPools(ruleset);
  const targetLen = ruleset.minLength === ruleset.maxLength
    ? ruleset.minLength
    : randomInt(ruleset.minLength, ruleset.maxLength + 1);

  const chars = [];
  let combined = '';

  if (ruleset.requireUppercase) {
    for (let i = 0; i < ruleset.minUppercase; i++) chars.push(pickChar(upper));
    combined += upper;
  }
  if (ruleset.requireLowercase) {
    for (let i = 0; i < ruleset.minLowercase; i++) chars.push(pickChar(lower));
    combined += lower;
  }
  if (ruleset.requireDigits) {
    for (let i = 0; i < ruleset.minDigits; i++) chars.push(pickChar(digits));
    combined += digits;
  }
  if (ruleset.requireSymbols && symbols.length) {
    for (let i = 0; i < ruleset.minSymbols; i++) chars.push(pickChar(symbols));
    combined += symbols;
  }

  if (!combined) {
    combined = lower + upper + digits;
  }

  while (chars.length < targetLen) {
    chars.push(pickChar(combined));
  }
  return secureShuffle(chars).join('');
}

function generatePassphraseCandidate(ruleset) {
  const cfg = ruleset.passphrase || defaultRuleset().passphrase;
  const words = [];
  for (let i = 0; i < cfg.wordCount; i++) {
    let w = PASSPHRASE_WORDS[randomInt(0, PASSPHRASE_WORDS.length)];
    if (cfg.capitalize) {
      w = w[0].toUpperCase() + w.slice(1);
    }
    words.push(w);
  }
  if (cfg.includeNumber) {
    const idx = randomInt(0, words.length);
    words[idx] = `${words[idx]}${randomInt(10, 99)}`;
  }
  let result = words.join(cfg.separator ?? '-');
  if (ruleset.requireSymbols && ruleset.allowedSymbols) {
    const allowedSet = new Set([...ruleset.allowedSymbols]);
    const symbolCount = [...result].filter(c => allowedSet.has(c)).length;
    if (symbolCount < ruleset.minSymbols) {
      const syms = filterAmbiguous(ruleset.allowedSymbols, ruleset.excludeAmbiguous) || ruleset.allowedSymbols;
      for (let i = symbolCount; i < ruleset.minSymbols; i++) {
        result += pickChar(syms);
      }
    }
  }
  if (result.length > ruleset.maxLength) {
    result = result.slice(0, ruleset.maxLength);
  }
  return result;
}

export function estimateEntropyBits(password, ruleset = null) {
  const str = String(password || '');
  if (!str) return 0;
  if (ruleset?.mode === 'passphrase') {
    const wc = ruleset.passphrase?.wordCount || 5;
    const base = wc * Math.log2(PASSPHRASE_WORDS.length);
    const numBonus = ruleset.passphrase?.includeNumber ? Math.log2(90) : 0;
    return Math.round((base + numBonus) * 10) / 10;
  }
  let pool = 0;
  if (/[a-z]/.test(str)) pool += 26;
  if (/[A-Z]/.test(str)) pool += 26;
  if (/[0-9]/.test(str)) pool += 10;
  if (/[^A-Za-z0-9]/.test(str)) pool += 28;
  if (!pool) return 0;
  return Math.round(str.length * Math.log2(pool) * 10) / 10;
}

export function extractForbiddenContextTokens({ email = '', username = '', domain = '', siteName = '' } = {}) {
  const tokens = new Set();
  const addParts = raw => {
    const clean = String(raw || '').toLowerCase();
    for (const part of clean.split(/[^a-z0-9æøå]+/)) {
      if (part.length >= 4 && !['gmail', 'outlook', 'hotmail', 'icloud', 'yahoo', 'proton', 'mail', 'https', 'http', 'login', 'account', 'www'].includes(part)) {
        tokens.add(part);
      }
    }
  };
  addParts(email);
  addParts(username);
  addParts(domain);
  addParts(siteName);
  return [...tokens];
}

const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'co.jp', 'co.nz', 'com.au', 'net.au',
  'org.au', 'com.br', 'com.mx', 'co.in', 'co.za', 'com.sg', 'com.hk', 'co.kr',
]);

/** Extract the registrable root label from a URL/domain (e.g. "www.facebook.com" -> "facebook", "www.coolshop.dk" -> "coolshop"). */
export function extractSiteRootLabel(domainOrUrl) {
  let raw = String(domainOrUrl ?? '').trim().toLowerCase();
  if (!raw) return '';
  raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  raw = raw.split(/[/?#]/)[0];
  raw = raw.replace(/:\d+$/, '');
  raw = raw.replace(/\.+$/, '');
  const parts = raw.split('.').filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return parts[0];
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (parts.length >= 3 && MULTI_PART_TLDS.has(lastTwo)) {
    return parts[parts.length - 3];
  }
  return parts[parts.length - 2];
}

function applySiteCasing(part, casing = 'title') {
  if (!part) return '';
  if (casing === 'upper') return part.toUpperCase();
  if (casing === 'lower') return part.toLowerCase();
  return part[0].toUpperCase() + part.slice(1).toLowerCase();
}

/** Split a site label into two styled halves (e.g. "facebook" -> { first: "Face", second: "Book" }). */
export function splitSiteLabel(label, { splitBias = 'floor', casing = 'title' } = {}) {
  const cleaned = String(label ?? '').trim().replace(/[^a-zA-Z0-9-]/g, '');
  if (!cleaned) return { first: '', second: '' };
  if (cleaned.includes('-')) {
    const hyphenParts = cleaned.split('-').filter(Boolean);
    if (hyphenParts.length >= 2) {
      return {
        first: applySiteCasing(hyphenParts[0], casing),
        second: applySiteCasing(hyphenParts.slice(1).join(''), casing),
      };
    }
  }
  const plain = cleaned.replace(/-/g, '');
  if (plain.length <= 1) return { first: applySiteCasing(plain, casing), second: '' };
  const mid = splitBias === 'ceil' ? Math.ceil(plain.length / 2) : Math.floor(plain.length / 2);
  return {
    first: applySiteCasing(plain.slice(0, mid), casing),
    second: applySiteCasing(plain.slice(mid), casing),
  };
}

/** Generate a deterministic site-specific password from a domain + encrypted base password. */
export function generateSiteTemplatePassword(domainOrUrl, basePassword, rawRuleset = null) {
  const ruleset = normalizeRuleset(rawRuleset || defaultRuleset());
  const base = String(basePassword ?? '');
  if (!base) {
    throw Object.assign(new Error('Standard-kodeord til site-skabelon mangler i den krypterede boks.'), { status: 400 });
  }
  const rootLabel = extractSiteRootLabel(domainOrUrl);
  if (!rootLabel) {
    throw Object.assign(new Error('Angiv et gyldigt domæne (fx www.facebook.com eller www.coolshop.dk).'), { status: 400 });
  }
  const { first, second } = splitSiteLabel(rootLabel, ruleset.siteTemplate);
  const pattern = ruleset.siteTemplate?.pattern || '{first}{base}{second}';
  return pattern
    .replaceAll('{first}', first)
    .replaceAll('{base}', base)
    .replaceAll('{second}', second)
    .replaceAll('{site}', applySiteCasing(rootLabel.replace(/[^a-zA-Z0-9]/g, ''), ruleset.siteTemplate?.casing));
}

export function validatePassword(password, rawRuleset = null, options = {}) {
  const ruleset = normalizeRuleset(rawRuleset || defaultRuleset());
  const str = String(password ?? '');
  const issues = [];
  const isSiteTemplate = ruleset.mode === 'site_template';

  if (str.length < (isSiteTemplate ? Math.min(ruleset.minLength, 8) : ruleset.minLength)) {
    issues.push({ code: 'too_short', message: `For kort (${str.length} < ${ruleset.minLength} tegn).` });
  }
  if (str.length > ruleset.maxLength) {
    issues.push({ code: 'too_long', message: `For lang (${str.length} > ${ruleset.maxLength} tegn).` });
  }

  const upperCount = (str.match(/[A-Z]/g) || []).length;
  const lowerCount = (str.match(/[a-z]/g) || []).length;
  const digitCount = (str.match(/[0-9]/g) || []).length;
  const allowedSymSet = new Set([...(ruleset.allowedSymbols || DEFAULT_SYMBOLS)]);
  const symbolChars = [...str].filter(ch => !/[A-Za-z0-9]/.test(ch));
  const allowedSymbolCount = symbolChars.filter(ch => allowedSymSet.has(ch)).length;
  const disallowedSymbols = symbolChars.filter(ch => !allowedSymSet.has(ch) && !(ruleset.mode === 'passphrase' && ruleset.passphrase?.separator?.includes(ch)));

  if (!isSiteTemplate && ruleset.requireUppercase && upperCount < ruleset.minUppercase) {
    issues.push({ code: 'min_uppercase', message: `Kræver mindst ${ruleset.minUppercase} store bogstaver.` });
  }
  if (!isSiteTemplate && ruleset.requireLowercase && lowerCount < ruleset.minLowercase) {
    issues.push({ code: 'min_lowercase', message: `Kræver mindst ${ruleset.minLowercase} små bogstaver.` });
  }
  if (!isSiteTemplate && ruleset.requireDigits && digitCount < ruleset.minDigits) {
    issues.push({ code: 'min_digits', message: `Kræver mindst ${ruleset.minDigits} tal.` });
  }
  if (!isSiteTemplate && ruleset.requireSymbols && allowedSymbolCount < ruleset.minSymbols) {
    issues.push({ code: 'min_symbols', message: `Kræver mindst ${ruleset.minSymbols} tilladte symboler.` });
  }
  if (ruleset.mode === 'random' && disallowedSymbols.length > 0) {
    issues.push({ code: 'disallowed_symbol', message: `Indeholder symboler uden for reglerne (${[...new Set(disallowedSymbols)].join('')}).` });
  }
  if (ruleset.excludeAmbiguous && ruleset.mode === 'random') {
    const foundAmbiguous = [...str].filter(ch => AMBIGUOUS_CHARS.has(ch));
    if (foundAmbiguous.length > 0) {
      issues.push({ code: 'ambiguous_chars', message: 'Indeholder tvetydige tegn (0/O/1/l/I).' });
    }
  }
  if (!isSiteTemplate && maxConsecutiveRun(str) > ruleset.maxConsecutiveRepeated) {
    issues.push({ code: 'consecutive_repeat', message: `Flere end ${ruleset.maxConsecutiveRepeated} ens tegn i træk.` });
  }

  const lowerStr = str.toLowerCase();
  const forbidden = [
    ...(ruleset.forbiddenSubstrings || []),
    ...(!isSiteTemplate && Array.isArray(options.forbiddenExtras) ? options.forbiddenExtras : []),
  ].map(s => String(s || '').toLowerCase()).filter(s => s.length >= 2);
  for (const token of new Set(forbidden)) {
    if (lowerStr.includes(token)) {
      issues.push({ code: 'forbidden_substring', message: 'Indeholder et forbudt ord eller kontonavn.' });
      break;
    }
  }

  const hash = sha256Hex(str);
  if (ruleset.preventReuseAcrossVault && options.existingHashes && options.existingHashes.has(hash)) {
    issues.push({ code: 'reused_across_vault', message: 'Adgangskoden er genbrugt på en anden konto i boksen.' });
  }
  if (ruleset.preventHistoryReuseCount > 0 && Array.isArray(options.historyHashes)) {
    const recent = options.historyHashes.slice(0, ruleset.preventHistoryReuseCount);
    if (recent.includes(hash)) {
      issues.push({ code: 'reused_in_history', message: 'Adgangskoden er brugt tidligere på denne konto.' });
    }
  }

  let expired = false;
  if (ruleset.maxAgeDays > 0 && options.lastRotatedAt) {
    const rotatedMs = Date.parse(options.lastRotatedAt);
    const nowMs = (options.now instanceof Date ? options.now : new Date()).getTime();
    if (Number.isFinite(rotatedMs)) {
      const ageDays = (nowMs - rotatedMs) / (24 * 60 * 60 * 1000);
      if (ageDays > ruleset.maxAgeDays) {
        expired = true;
        issues.push({ code: 'expired', message: `Ældre end ${ruleset.maxAgeDays} dage (${Math.floor(ageDays)} dage).` });
      }
    }
  }

  const entropyBits = estimateEntropyBits(str, ruleset);
  let score = Math.min(100, Math.round((entropyBits / 90) * 100));
  for (const issue of issues) {
    if (issue.code === 'reused_across_vault' || issue.code === 'reused_in_history') score -= 35;
    else if (issue.code === 'too_short' || issue.code === 'forbidden_substring') score -= 25;
    else if (issue.code === 'expired') score -= 15;
    else score -= 10;
  }
  score = Math.max(0, Math.min(100, score));

  return {
    valid: issues.length === 0,
    score,
    entropyBits,
    expired,
    issues,
  };
}

export async function generateCompliantPassword(rawRuleset = null, options = {}) {
  const ruleset = normalizeRuleset(rawRuleset || defaultRuleset());
  const maxAttempts = cleanInt(options.maxAttempts, 5, 100, 40);
  const disallowedHashes = options.existingHashes instanceof Set ? options.existingHashes : new Set(options.existingHashes || []);
  const historyHashes = Array.isArray(options.historyHashes) ? options.historyHashes : [];
  const forbiddenExtras = Array.isArray(options.forbiddenExtras) ? options.forbiddenExtras : [];
  const checkPwned = typeof options.checkPwned === 'function' ? options.checkPwned : null;

  if (ruleset.mode === 'site_template') {
    const domain = options.domain || options.siteName || '';
    const basePassword = options.basePassword || '';
    const baseCandidate = generateSiteTemplatePassword(domain, basePassword, ruleset);
    let lastIssues = [];
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const candidate = attempt === 0 ? baseCandidate : `${baseCandidate}!${attempt + 1}`;
      const evaluation = validatePassword(candidate, ruleset, {
        forbiddenExtras,
        existingHashes: disallowedHashes,
        historyHashes,
      });
      if (!evaluation.valid) {
        lastIssues = evaluation.issues;
        continue;
      }
      if (checkPwned) {
        const pwnedResult = await checkPwned(candidate).catch(() => ({ pwned: false, skipped: true }));
        if (pwnedResult?.pwned) {
          lastIssues = [{ code: 'pwned_candidate', message: 'Genereret kandidat fandtes i læk-database, tilføjer variant.' }];
          continue;
        }
      }
      return {
        password: candidate,
        rulesetId: ruleset.id,
        evaluation,
      };
    }
    throw new Error(`Kunne ikke generere en site-skabelon adgangskode (${lastIssues.map(i => i.code).join(', ') || 'ukendt fejl'}).`);
  }

  let lastIssues = [];
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = ruleset.mode === 'passphrase'
      ? generatePassphraseCandidate(ruleset)
      : generateRandomCandidate(ruleset);

    const evaluation = validatePassword(candidate, ruleset, {
      forbiddenExtras,
      existingHashes: disallowedHashes,
      historyHashes,
    });
    if (!evaluation.valid) {
      lastIssues = evaluation.issues;
      continue;
    }

    if (checkPwned) {
      const pwnedResult = await checkPwned(candidate).catch(() => ({ pwned: false, skipped: true }));
      if (pwnedResult?.pwned) {
        lastIssues = [{ code: 'pwned_candidate', message: 'Genereret kandidat fandtes i læk-database, genererer ny.' }];
        continue;
      }
    }

    return {
      password: candidate,
      rulesetId: ruleset.id,
      evaluation,
    };
  }

  throw new Error(`Kunne ikke generere en adgangskode der opfylder regelsættet (${lastIssues.map(i => i.code).join(', ') || 'ukendt fejl'}).`);
}
