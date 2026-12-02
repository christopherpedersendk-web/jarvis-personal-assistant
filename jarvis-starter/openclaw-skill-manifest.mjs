import { rejectSecrets } from './privacy.mjs';

export const FORBIDDEN_OPENCLAW_TOOLS = Object.freeze([
  'exec',
  'shell',
  'bash',
  'cron',
  'sessions_spawn',
  'browser_act',
  'write_file',
  'delete_file',
]);

export const OPENCLAW_SKILL_MANIFEST = Object.freeze({
  'openclaw-restaurant': Object.freeze({
    skillId: 'openclaw-restaurant',
    version: '1.0.0',
    allowedTools: Object.freeze(['web_search']),
    dataBoundary: 'public-only',
    writePolicy: 'read-only',
    maxCallsPerHour: 20,
    description: 'Offentlig søgning efter restauranter og aktiviteter med kilder.',
  }),
  'openclaw-briefing': Object.freeze({
    skillId: 'openclaw-briefing',
    version: '1.0.0',
    allowedTools: Object.freeze(['web_search']),
    dataBoundary: 'public-only',
    writePolicy: 'read-only',
    maxCallsPerHour: 20,
    description: 'Daglig/ugentlig nyheds- og emnebriefing med primære kilder.',
  }),
  'openclaw-product': Object.freeze({
    skillId: 'openclaw-product',
    version: '1.0.0',
    allowedTools: Object.freeze(['web_search']),
    dataBoundary: 'public-only',
    writePolicy: 'read-only',
    maxCallsPerHour: 30,
    description: 'Offentlig produktsøgning uden login, kurv eller betaling.',
  }),
  'openclaw-recipe': Object.freeze({
    skillId: 'openclaw-recipe',
    version: '1.0.0',
    allowedTools: Object.freeze(['web_search']),
    dataBoundary: 'public-only',
    writePolicy: 'read-only',
    maxCallsPerHour: 20,
    description: 'Opskriftsresearch fra offentlige kilder til privat kladdeindbakke.',
  }),
  'openclaw-price-compare': Object.freeze({
    skillId: 'openclaw-price-compare',
    version: '1.0.0',
    allowedTools: Object.freeze(['web_search', 'contained_product_read']),
    dataBoundary: 'public-only',
    writePolicy: 'read-only',
    maxCallsPerHour: 30,
    description: 'Prissammenligning på tværs af understøttede webshops uden køb.',
  }),
  'openclaw-gift-research': Object.freeze({
    skillId: 'openclaw-gift-research',
    version: '1.0.0',
    allowedTools: Object.freeze(['web_search']),
    dataBoundary: 'public-only',
    writePolicy: 'read-only',
    maxCallsPerHour: 20,
    description: 'Gaveidé-research ud fra anonyme kriterier og budget.',
  }),
  'openclaw-security-briefing': Object.freeze({
    skillId: 'openclaw-security-briefing',
    version: '1.0.0',
    allowedTools: Object.freeze(['web_search']),
    dataBoundary: 'public-only',
    writePolicy: 'read-only',
    maxCallsPerHour: 15,
    description: 'Cybersikkerheds- og CVE-overblik fra offentlige advisories.',
  }),
});

function validatePublicHttpsUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) {
    throw new Error('Angiv en gyldig offentlig HTTPS-URL.');
  }
  rejectSecrets(value);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Ugyldig URL i OpenClaw-delegation.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ||
    host.includes(':')
  ) {
    throw new Error('OpenClaw må kun læse offentlige HTTPS-adresser.');
  }
  return parsed.href;
}

export function listOpenClawDelegationSkills() {
  return Object.values(OPENCLAW_SKILL_MANIFEST);
}

/**
 * Validate a per-skill OpenClaw tool delegation request against the static
 * reviewed manifest. Fails closed on unknown skills, forbidden tools,
 * extra fields, private URLs, or embedded secrets.
 */
export function validateOpenClawDelegation({ skillId, tool, args }) {
  if (typeof skillId !== 'string' || !Object.hasOwn(OPENCLAW_SKILL_MANIFEST, skillId)) {
    throw new Error('Ukendt eller ikke-gennemgået OpenClaw-skill.');
  }
  if (typeof tool !== 'string' || FORBIDDEN_OPENCLAW_TOOLS.includes(tool)) {
    throw new Error('Værktøjet er forbudt i JARVIS OpenClaw-delegation.');
  }
  const manifest = OPENCLAW_SKILL_MANIFEST[skillId];
  if (!manifest.allowedTools.includes(tool)) {
    throw new Error(`Skill "${skillId}" har ikke tilladelse til værktøjet "${tool}".`);
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('Værktøjsargumenter mangler.');
  }

  let normalizedArgs;
  if (tool === 'web_search') {
    const keys = Object.keys(args);
    if (keys.some(key => !['query', 'count'].includes(key))) {
      throw new Error('Uventede felter i web_search-delegation.');
    }
    if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 240) {
      throw new Error('Søgningen skal være 1–240 tegn.');
    }
    rejectSecrets(args.query);
    const count = args.count === undefined ? 5 : args.count;
    if (!Number.isInteger(count) || count < 1 || count > 5) {
      throw new Error('Antal resultater skal være 1–5.');
    }
    normalizedArgs = Object.freeze({ query: args.query.trim(), count });
  } else if (tool === 'contained_product_read') {
    const keys = Object.keys(args);
    if (keys.some(key => !['url', 'store'].includes(key))) {
      throw new Error('Uventede felter i contained_product_read-delegation.');
    }
    if (typeof args.store !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,39}$/.test(args.store)) {
      throw new Error('Angiv et gyldigt butiks-ID.');
    }
    normalizedArgs = Object.freeze({
      url: validatePublicHttpsUrl(args.url),
      store: args.store,
    });
  } else {
    throw new Error(`Værktøjet "${tool}" mangler en gennemgået kontrakt.`);
  }

  return Object.freeze({
    skillId: manifest.skillId,
    version: manifest.version,
    tool,
    args: normalizedArgs,
    dataBoundary: manifest.dataBoundary,
    writePolicy: manifest.writePolicy,
    maxCallsPerHour: manifest.maxCallsPerHour,
  });
}

export class OpenClawSkillPolicy {
  constructor({ state, save, transact, now = () => Date.now() }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.now = now;
    this.callHistory = new Map();
  }

  #overrides() {
    return this.state?.settings?.openclawSkills || {};
  }

  #recentCalls(skillId) {
    const cutoff = this.now() - 3_600_000;
    const list = (this.callHistory.get(skillId) || []).filter(ts => ts > cutoff);
    this.callHistory.set(skillId, list);
    return list;
  }

  isEnabled(skillId) {
    if (!Object.hasOwn(OPENCLAW_SKILL_MANIFEST, skillId)) return false;
    const overrides = this.#overrides();
    return Object.hasOwn(overrides, skillId) ? Boolean(overrides[skillId]) : true;
  }

  list() {
    return Object.values(OPENCLAW_SKILL_MANIFEST).map(manifest => ({
      ...manifest,
      enabled: this.isEnabled(manifest.skillId),
      callsLastHour: this.#recentCalls(manifest.skillId).length,
    }));
  }

  async setEnabled(skillId, enabled) {
    if (!Object.hasOwn(OPENCLAW_SKILL_MANIFEST, skillId)) {
      throw new Error('Ukendt OpenClaw-skill.');
    }
    if (typeof enabled !== 'boolean') {
      throw new Error('Angiv enabled som sand eller falsk.');
    }
    await this.transact(['settings'], async () => {
      this.state.settings ||= {};
      this.state.settings.openclawSkills = {
        ...(this.state.settings.openclawSkills || {}),
        [skillId]: enabled,
      };
      await this.save();
    });
    return this.list().find(item => item.skillId === skillId);
  }

  authorize({ skillId, tool, args }) {
    const validated = validateOpenClawDelegation({ skillId, tool, args });
    if (!this.isEnabled(validated.skillId)) {
      throw Object.assign(
        new Error(`OpenClaw-skill "${validated.skillId}" er deaktiveret af ejeren.`),
        { code: 'OPENCLAW_SKILL_DISABLED', noActionTaken: true }
      );
    }
    const recent = this.#recentCalls(validated.skillId);
    if (recent.length >= validated.maxCallsPerHour) {
      throw Object.assign(
        new Error(`OpenClaw-skill "${validated.skillId}" har nået timegrænsen (${validated.maxCallsPerHour}/time).`),
        { code: 'OPENCLAW_RATE_LIMIT', noActionTaken: true }
      );
    }
    recent.push(this.now());
    this.callHistory.set(validated.skillId, recent);
    return validated;
  }
}

