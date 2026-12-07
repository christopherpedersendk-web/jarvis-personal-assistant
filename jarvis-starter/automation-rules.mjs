import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { containsSecret } from './privacy.mjs';

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const VALID_DAYS = new Set(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'daily']);
const VALID_TRIGGER_TYPES = new Set(['schedule', 'interval', 'dk2_price_below']);
const VALID_ACTION_TYPES = new Set([
  'notify',
  'pulse_item',
  'grocery_offers_digest',
  'energy_weather_digest',
  'session_wrap_up',
  'ha_mcp_propose_service',
  'run_playbook',
]);
const BLOCKED_HA_DOMAINS = new Set(['lock', 'alarm_control_panel']);
const SAFE_HA_IDENT = /^[a-z0-9_]{2,60}$/;
const SAFE_HA_ENTITY = /^[a-z0-9_]{2,40}\.[a-z0-9_]{1,80}$/;
const VALID_WEBHOOK_ACTIONS = new Set([
  'inbox_note',
  'pulse_item',
  'quick_capture',
  'shopping_append',
]);
const VALID_CHANNELS = new Set(['web', 'discord']);
const VALID_PRIORITIES = new Set(['low', 'normal', 'high']);

const WEEKDAY_MAP = Object.freeze({
  Mon: 'mon',
  Tue: 'tue',
  Wed: 'wed',
  Thu: 'thu',
  Fri: 'fri',
  Sat: 'sat',
  Sun: 'sun',
});

function cleanText(value, max = 280) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value || '')).digest('hex');
}

function constantTimeHashEqual(providedSecret, storedHashHex) {
  if (typeof providedSecret !== 'string' || !providedSecret || typeof storedHashHex !== 'string' || storedHashHex.length !== 64) {
    return false;
  }
  const actual = Buffer.from(sha256Hex(providedSecret), 'hex');
  const expected = Buffer.from(storedHashHex, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function copenhagenNowParts(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Copenhagen',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now).map(part => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: WEEKDAY_MAP[parts.weekday] || 'mon',
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function parseMinutes(hhmm) {
  const match = HHMM.exec(String(hhmm || '').trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function normalizeChannels(raw) {
  const list = Array.isArray(raw) ? raw.filter(c => VALID_CHANNELS.has(c)) : [];
  return list.length ? [...new Set(list)] : ['web'];
}

function validateTrigger(trigger) {
  if (!trigger || typeof trigger !== 'object' || !VALID_TRIGGER_TYPES.has(trigger.type)) {
    throw new Error('Ugyldig trigger-type. Brug schedule, interval eller dk2_price_below.');
  }
  if (trigger.type === 'schedule') {
    const time = String(trigger.time || '').trim();
    if (!HHMM.test(time)) throw new Error('Tidsplan kræver tidspunkt i HH:MM-format.');
    const rawDays = Array.isArray(trigger.days) && trigger.days.length ? trigger.days : ['daily'];
    const days = [...new Set(rawDays.map(d => String(d || '').toLowerCase().trim()).filter(d => VALID_DAYS.has(d)))];
    if (!days.length) throw new Error('Tidsplan kræver gyldige ugedage (mon–sun eller daily).');
    return { type: 'schedule', time, days };
  }
  if (trigger.type === 'interval') {
    const everyMinutes = Math.round(Number(trigger.everyMinutes));
    if (!Number.isFinite(everyMinutes) || everyMinutes < 15 || everyMinutes > 10080) {
      throw new Error('Interval skal være mellem 15 og 10080 minutter.');
    }
    return { type: 'interval', everyMinutes };
  }
  const maxDkkPerKwh = Number(trigger.maxDkkPerKwh);
  if (!Number.isFinite(maxDkkPerKwh) || maxDkkPerKwh <= 0 || maxDkkPerKwh > 10) {
    throw new Error('Elprisgrænse (maxDkkPerKwh) skal være mellem 0,01 og 10 kr/kWh.');
  }
  return { type: 'dk2_price_below', maxDkkPerKwh: Math.round(maxDkkPerKwh * 100) / 100 };
}

function validateAction(action) {
  if (!action || typeof action !== 'object' || !VALID_ACTION_TYPES.has(action.type)) {
    throw new Error('Ugyldig handlingstype. Tilladte: notify, pulse_item, grocery_offers_digest, energy_weather_digest, session_wrap_up.');
  }
  if (action.type === 'notify') {
    const message = cleanText(action.message, 600);
    if (!message) throw new Error('Notify-handling kræver en besked.');
    if (containsSecret(message)) throw new Error('Gem ikke hemmeligheder i automatiseringsregler.');
    return {
      type: 'notify',
      title: cleanText(action.title || 'ASTINUS · Automatisering', 120) || 'ASTINUS · Automatisering',
      message,
      channels: normalizeChannels(action.channels),
    };
  }
  if (action.type === 'pulse_item') {
    const title = cleanText(action.title, 160);
    if (!title) throw new Error('Pulse-handling kræver en titel.');
    if (containsSecret(title) || containsSecret(action.notes || '')) {
      throw new Error('Gem ikke hemmeligheder i automatiseringsregler.');
    }
    return {
      type: 'pulse_item',
      title,
      notes: cleanText(action.notes || '', 280),
      priority: VALID_PRIORITIES.has(action.priority) ? action.priority : 'normal',
    };
  }
  if (action.type === 'grocery_offers_digest') {
    return {
      type: 'grocery_offers_digest',
      store: cleanText(action.store || '', 40),
      query: cleanText(action.query || '', 80),
      limit: Math.max(1, Math.min(15, Number(action.limit) || 8)),
      channels: normalizeChannels(action.channels),
    };
  }
  if (action.type === 'energy_weather_digest') {
    return {
      type: 'energy_weather_digest',
      channels: normalizeChannels(action.channels),
    };
  }
  if (action.type === 'ha_mcp_propose_service') {
    const domain = cleanText(action.domain || '', 40).toLowerCase();
    const service = cleanText(action.service || '', 60).toLowerCase();
    const entityId = cleanText(action.entityId || '', 120).toLowerCase();
    if (!SAFE_HA_IDENT.test(domain) || !SAFE_HA_IDENT.test(service) || !SAFE_HA_ENTITY.test(entityId)) {
      throw new Error('Home Assistant-handling kræver gyldigt domain, service og entityId (fx switch.opvaskemaskine).');
    }
    if (BLOCKED_HA_DOMAINS.has(domain) || /unlock|disarm/i.test(service)) {
      throw new Error('Låse og alarmer kan ikke styres via automatiseringsregler.');
    }
    return {
      type: 'ha_mcp_propose_service',
      serverId: cleanText(action.serverId || '', 100),
      domain,
      service,
      entityId,
      channels: normalizeChannels(action.channels),
    };
  }
  if (action.type === 'run_playbook') {
    const playbookId = cleanText(action.playbookId || '', 80);
    if (!/^[0-9a-f-]{36}$/i.test(playbookId)) {
      throw new Error('run_playbook kræver et gyldigt playbookId (UUID).');
    }
    return {
      type: 'run_playbook',
      playbookId,
      channels: normalizeChannels(action.channels),
    };
  }
  return { type: 'session_wrap_up' };
}

export function normalizeAutomationsState(raw) {
  const base = raw && typeof raw === 'object' ? raw : {};
  return {
    rules: Array.isArray(base.rules) ? base.rules.slice(0, 40) : [],
    webhooks: Array.isArray(base.webhooks) ? base.webhooks.slice(0, 20) : [],
  };
}

function redactWebhook(hook) {
  return {
    id: hook.id,
    name: hook.name,
    action: hook.action,
    enabled: hook.enabled !== false,
    secretPrefix: hook.secretPrefix || '',
    triggerCount: Number(hook.triggerCount) || 0,
    lastTriggeredAt: hook.lastTriggeredAt || null,
    createdAt: hook.createdAt,
    updatedAt: hook.updatedAt || hook.createdAt,
  };
}

export class AutomationRulesService {
  constructor({
    state,
    save = async () => {},
    transact = null,
    control = null,
    energyWeatherClient = null,
    groceryMcp = null,
    pulseEngine = null,
    secretary = null,
    quickCapture = null,
    organizer = null,
    sessionWrapUp = null,
    mcpRegistry = null,
    playbookDrafts = null,
    runPlaybookPrompt = null,
    notifyDiscord = null,
    notifyDiscordApproval = null,
    now = () => new Date(),
  } = {}) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.control = control;
    this.energyWeatherClient = energyWeatherClient;
    this.groceryMcp = groceryMcp;
    this.pulseEngine = pulseEngine;
    this.secretary = secretary;
    this.quickCapture = quickCapture;
    this.organizer = organizer;
    this.sessionWrapUp = sessionWrapUp;
    this.mcpRegistry = mcpRegistry;
    this.playbookDrafts = playbookDrafts;
    this.runPlaybookPrompt = runPlaybookPrompt;
    this.notifyDiscord = notifyDiscord;
    this.notifyDiscordApproval = notifyDiscordApproval;
    this.now = now;
  }

  #read() {
    return normalizeAutomationsState(this.state.automations);
  }

  async #commit(fn) {
    if (typeof this.transact === 'function') {
      return this.transact(['automations'], async () => {
        const next = normalizeAutomationsState(this.state.automations);
        const result = fn(next);
        this.state.automations = next;
        await this.save();
        return result;
      });
    }
    const next = normalizeAutomationsState(this.state.automations);
    const result = fn(next);
    this.state.automations = next;
    await this.save();
    return result;
  }

  snapshot() {
    const data = this.#read();
    return {
      rules: structuredClone(data.rules),
      webhooks: data.webhooks.map(redactWebhook),
    };
  }

  listRules() {
    return structuredClone(this.#read().rules);
  }

  listWebhooks() {
    return this.#read().webhooks.map(redactWebhook);
  }

  async createRule(input = {}) {
    const name = cleanText(input.name, 120);
    if (name.length < 2) throw new Error('Regelnavn skal være mindst 2 tegn.');
    if (containsSecret(name)) throw new Error('Gem ikke hemmeligheder i regelnavne.');
    const trigger = validateTrigger(input.trigger);
    const action = validateAction(input.action);
    const defaultCooldown = trigger.type === 'dk2_price_below' ? 360 : 60;
    const cooldownMinutes = Math.max(5, Math.min(10080, Math.round(Number(input.cooldownMinutes) || defaultCooldown)));
    const enabled = input.enabled !== false;
    const ts = this.now().toISOString();

    return this.#commit(data => {
      if (data.rules.length >= 40) throw new Error('Maksimalt 40 automatiseringsregler.');
      const rule = {
        id: randomUUID(),
        name,
        enabled,
        trigger,
        action,
        cooldownMinutes,
        lastFiredAt: null,
        lastLocalDate: null,
        fireCount: 0,
        lastError: null,
        createdAt: ts,
        updatedAt: ts,
      };
      data.rules.push(rule);
      return structuredClone(rule);
    });
  }

  async toggleRule(id, enabled) {
    const ts = this.now().toISOString();
    return this.#commit(data => {
      const rule = data.rules.find(r => r.id === id);
      if (!rule) throw new Error('Automatiseringsreglen blev ikke fundet.');
      rule.enabled = Boolean(enabled);
      rule.updatedAt = ts;
      return structuredClone(rule);
    });
  }

  async deleteRule(id) {
    return this.#commit(data => {
      const idx = data.rules.findIndex(r => r.id === id);
      if (idx === -1) throw new Error('Automatiseringsreglen blev ikke fundet.');
      const [removed] = data.rules.splice(idx, 1);
      return { deleted: true, id: removed.id };
    });
  }

  async #deliver(channels, title, body) {
    const delivered = [];
    if (channels.includes('web') && this.secretary?.addInbox) {
      await this.secretary.addInbox({ title, kind: 'automation', text: body });
      delivered.push('web');
    }
    if (channels.includes('discord') && typeof this.notifyDiscord === 'function') {
      await this.notifyDiscord(title, body);
      delivered.push('discord');
    }
    return delivered;
  }

  async #executeAction(rule, contextNote = '') {
    const action = rule.action;
    if (action.type === 'notify') {
      const body = contextNote ? `${action.message}\n${contextNote}` : action.message;
      const delivered = await this.#deliver(action.channels, action.title, body);
      return { action: 'notify', delivered };
    }
    if (action.type === 'pulse_item') {
      if (!this.pulseEngine) throw new Error('Astinus Pulse er ikke tilgængelig.');
      const notes = [action.notes, contextNote].filter(Boolean).join(' · ').slice(0, 280);
      const item = await this.pulseEngine.registerItem({
        title: action.title,
        notes,
        priority: action.priority,
        kind: 'automation',
        source: `rule:${rule.id}`,
      });
      return { action: 'pulse_item', itemId: item.id };
    }
    if (action.type === 'grocery_offers_digest') {
      if (!this.groceryMcp?.listOffers) throw new Error('HandleMCP tilbud er ikke tilgængelig.');
      const res = await this.groceryMcp.listOffers({
        store: action.store || undefined,
        query: action.query || undefined,
        limit: action.limit || 8,
      });
      const offers = Array.isArray(res?.offers) ? res.offers : [];
      const lines = offers.length
        ? offers.slice(0, action.limit || 8).map(o => `• ${o.name || o.title} (${o.store || 'butik'}${o.priceDkk != null ? ` · ${o.priceDkk} kr.` : ''})`).join('\n')
        : 'Ingen aktuelle tilbud matchede kriteriet.';
      const delivered = await this.#deliver(action.channels, `ASTINUS · ${rule.name}`, lines);
      return { action: 'grocery_offers_digest', offerCount: offers.length, delivered };
    }
    if (action.type === 'energy_weather_digest') {
      if (!this.energyWeatherClient?.getSnapshot) throw new Error('El- og vejrdata er ikke tilgængelig.');
      const snap = await this.energyWeatherClient.getSnapshot();
      const parts = [];
      if (snap?.spotPrices?.available) {
        const cur = snap.spotPrices.current;
        const win = snap.spotPrices.cheapestWindow;
        parts.push(`DK2 elpris nu: ${cur.priceDkkPerKwh} kr/kWh (${snap.spotPrices.level}).`);
        if (win) parts.push(`Billigste vindue: ${win.startHourDK}–${win.endHourDK} (gns. ${win.avgDkkPerKwh} kr/kWh).`);
      }
      if (snap?.weather?.available && snap.weather.commuteAdvice) {
        parts.push(`Vejr: ${snap.weather.commuteAdvice}`);
      }
      const body = parts.join('\n') || 'Kunne ikke hente opdaterede el- eller vejrdata.';
      const delivered = await this.#deliver(action.channels, `ASTINUS · ${rule.name}`, body);
      return { action: 'energy_weather_digest', delivered };
    }
    if (action.type === 'session_wrap_up') {
      if (!this.sessionWrapUp?.run) throw new Error('Opsamlingsmotoren er ikke tilgængelig.');
      const summary = await this.sessionWrapUp.run({ scope: 'owner', limit: 40 });
      return { action: 'session_wrap_up', ...summary };
    }
    if (action.type === 'ha_mcp_propose_service') {
      if (!this.mcpRegistry) throw new Error('MCP-registret er ikke tilgængeligt.');
      const servers = this.mcpRegistry.snapshot().servers || [];
      const target = (action.serverId ? servers.find(s => s.id === action.serverId && s.enabled) : null)
        || servers.find(s => s.preset === 'ha-mcp' && s.enabled);
      if (!target) throw new Error('Ingen aktiv Home Assistant (ha-mcp) server er registreret.');
      const proposal = await this.mcpRegistry.callTool({
        serverId: target.id,
        toolName: 'ha_call_service',
        arguments: {
          domain: action.domain,
          service: action.service,
          entity_id: action.entityId,
        },
      });
      const body = [
        `Home Assistant-forslag klar til godkendelse: ${action.domain}.${action.service} på ${action.entityId}.`,
        contextNote,
        proposal.approval?.id ? `Godkend i Discord nedenfor eller i ASTINUS → Agenter & Indstillinger (ID ${proposal.approval.id}).` : '',
      ].filter(Boolean).join('\n');
      let interactiveSent = false;
      if (proposal.approval?.id && action.channels.includes('discord') && typeof this.notifyDiscordApproval === 'function') {
        interactiveSent = Boolean(await this.notifyDiscordApproval({
          id: proposal.approval.id,
          title: `${rule.name} · ${action.domain}.${action.service}`,
          description: body,
        }, { prefix: 'mcp' }).catch(() => false));
      }
      const deliveryChannels = interactiveSent ? action.channels.filter(c => c !== 'discord') : action.channels;
      const delivered = await this.#deliver(deliveryChannels, `ASTINUS · ${rule.name}`, body);
      if (interactiveSent) delivered.push('discord');
      return { action: 'ha_mcp_propose_service', status: proposal.status, approvalId: proposal.approval?.id || null, delivered };
    }
    if (action.type === 'run_playbook') {
      if (!this.playbookDrafts?.prepareExecution || typeof this.runPlaybookPrompt !== 'function') {
        throw new Error('Playbook-kørsel er ikke tilgængelig.');
      }
      const { playbook, prompt } = await this.playbookDrafts.prepareExecution(action.playbookId);
      const reply = await this.runPlaybookPrompt(prompt, { playbook, rule });
      const body = String(reply || 'Playbook udført.').slice(0, 1800);
      const delivered = await this.#deliver(action.channels, `Playbook · ${playbook.title}`, body);
      return { action: 'run_playbook', playbookId: playbook.id, title: playbook.title, delivered, reply: body };
    }
    throw new Error('Ukendt automatiseringshandling.');
  }

  async #recordRun(ruleId, { fired, localDate, error = null }) {
    const ts = this.now().toISOString();
    await this.#commit(data => {
      const rule = data.rules.find(r => r.id === ruleId);
      if (!rule) return;
      if (fired) {
        rule.lastFiredAt = ts;
        rule.lastLocalDate = localDate;
        rule.fireCount = (Number(rule.fireCount) || 0) + 1;
        rule.lastError = null;
      } else if (error) {
        rule.lastError = cleanText(error, 200);
      }
      rule.updatedAt = ts;
    });
  }

  async runRuleNow(id) {
    if (this.control?.isStopped?.()) {
      throw Object.assign(new Error('ASTINUS er stoppet. Automatiseringsregler er pauset.'), { code: 'ASSISTANT_STOPPED' });
    }
    const rule = this.#read().rules.find(r => r.id === id);
    if (!rule) throw new Error('Automatiseringsreglen blev ikke fundet.');
    const clock = copenhagenNowParts(this.now());
    try {
      const result = await this.#executeAction(rule);
      await this.#recordRun(rule.id, { fired: true, localDate: clock.date });
      return { ok: true, ruleId: rule.id, result };
    } catch (error) {
      await this.#recordRun(rule.id, { fired: false, localDate: clock.date, error: error.message });
      throw error;
    }
  }

  async tick(now = this.now()) {
    if (this.control?.isStopped?.()) return { evaluated: 0, fired: [], stopped: true };
    const rules = this.#read().rules.filter(r => r.enabled);
    if (!rules.length) return { evaluated: 0, fired: [], stopped: false };

    const nowMs = now.getTime();
    const clock = copenhagenNowParts(now);
    const fired = [];
    let cachedSpot = undefined;

    for (const rule of rules) {
      let shouldFire = false;
      let contextNote = '';

      if (rule.trigger.type === 'schedule') {
        const targetMin = parseMinutes(rule.trigger.time);
        const dayMatch = rule.trigger.days.includes('daily') || rule.trigger.days.includes(clock.weekday);
        const alreadyToday = rule.lastLocalDate === clock.date;
        if (dayMatch && !alreadyToday && targetMin !== null && clock.minutes >= targetMin && clock.minutes <= targetMin + 30) {
          shouldFire = true;
        }
      } else if (rule.trigger.type === 'interval') {
        const lastMs = rule.lastFiredAt ? Date.parse(rule.lastFiredAt) : 0;
        if (!lastMs || (nowMs - lastMs) >= rule.trigger.everyMinutes * 60_000) {
          shouldFire = true;
        }
      } else if (rule.trigger.type === 'dk2_price_below') {
        const lastMs = rule.lastFiredAt ? Date.parse(rule.lastFiredAt) : 0;
        const cooldownMs = (Number(rule.cooldownMinutes) || 360) * 60_000;
        if (!lastMs || (nowMs - lastMs) >= cooldownMs) {
          if (cachedSpot === undefined) {
            try {
              cachedSpot = this.energyWeatherClient?.getSpotPrices ? await this.energyWeatherClient.getSpotPrices() : null;
            } catch {
              cachedSpot = null;
            }
          }
          if (cachedSpot?.available) {
            const currentPrice = Number(cachedSpot.current?.priceDkkPerKwh);
            const winAvg = Number(cachedSpot.cheapestWindow?.avgDkkPerKwh);
            const lowest = Number.isFinite(winAvg) && Number.isFinite(currentPrice)
              ? Math.min(currentPrice, winAvg)
              : (Number.isFinite(currentPrice) ? currentPrice : winAvg);
            if (Number.isFinite(lowest) && lowest <= rule.trigger.maxDkkPerKwh) {
              shouldFire = true;
              contextNote = `DK2 spotpris nu: ${currentPrice} kr/kWh${cachedSpot.cheapestWindow ? ` · Billigste vindue ${cachedSpot.cheapestWindow.startHourDK}–${cachedSpot.cheapestWindow.endHourDK} (${winAvg} kr/kWh)` : ''}.`;
            }
          }
        }
      }

      if (!shouldFire) continue;
      try {
        const result = await this.#executeAction(rule, contextNote);
        await this.#recordRun(rule.id, { fired: true, localDate: clock.date });
        fired.push({ ruleId: rule.id, name: rule.name, result });
      } catch (error) {
        await this.#recordRun(rule.id, { fired: false, localDate: clock.date, error: error.message });
      }
    }

    return { evaluated: rules.length, fired, stopped: false };
  }

  async createWebhook(input = {}) {
    const name = cleanText(input.name, 100);
    if (name.length < 2) throw new Error('Webhook-navn skal være mindst 2 tegn.');
    if (containsSecret(name)) throw new Error('Gem ikke hemmeligheder i webhook-navne.');
    const action = String(input.action || '').trim();
    if (!VALID_WEBHOOK_ACTIONS.has(action)) {
      throw new Error('Ugyldig webhook-handling. Tilladte: inbox_note, pulse_item, quick_capture, shopping_append.');
    }
    const secret = `whsec_${randomBytes(24).toString('hex')}`;
    const secretHash = sha256Hex(secret);
    const secretPrefix = secret.slice(0, 12);
    const ts = this.now().toISOString();

    const hook = await this.#commit(data => {
      if (data.webhooks.length >= 20) throw new Error('Maksimalt 20 webhooks.');
      const record = {
        id: randomUUID(),
        name,
        action,
        enabled: input.enabled !== false,
        secretHash,
        secretPrefix,
        triggerCount: 0,
        lastTriggeredAt: null,
        createdAt: ts,
        updatedAt: ts,
      };
      data.webhooks.push(record);
      return redactWebhook(record);
    });

    return {
      webhook: hook,
      secret,
      shortcutTemplate: {
        method: 'POST',
        path: `/api/webhooks/${hook.id}`,
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
        },
        sampleBody: action === 'shopping_append'
          ? { name: 'Sødmælk', quantity: 1, unit: 'stk', note: 'iOS Genvej' }
          : action === 'pulse_item'
            ? { title: 'Ring til mekaniker', priority: 'normal', notes: 'Sendt fra iOS Genvej' }
            : { title: name, text: 'Notat sendt fra iPhone' },
      },
    };
  }

  async toggleWebhook(id, enabled) {
    const ts = this.now().toISOString();
    return this.#commit(data => {
      const hook = data.webhooks.find(h => h.id === id);
      if (!hook) throw new Error('Webhook blev ikke fundet.');
      hook.enabled = Boolean(enabled);
      hook.updatedAt = ts;
      return redactWebhook(hook);
    });
  }

  async deleteWebhook(id) {
    return this.#commit(data => {
      const idx = data.webhooks.findIndex(h => h.id === id);
      if (idx === -1) throw new Error('Webhook blev ikke fundet.');
      const [removed] = data.webhooks.splice(idx, 1);
      return { deleted: true, id: removed.id };
    });
  }

  async triggerWebhook({ hookId, providedSecret, payload = {} }) {
    if (this.control?.isStopped?.()) {
      throw Object.assign(new Error('ASTINUS er stoppet. Indgående webhooks er pauset.'), { status: 409, code: 'ASSISTANT_STOPPED' });
    }
    const hook = this.#read().webhooks.find(h => h.id === hookId);
    if (!hook) {
      throw Object.assign(new Error('Ukendt webhook.'), { status: 404, code: 'WEBHOOK_NOT_FOUND' });
    }
    if (!constantTimeHashEqual(providedSecret, hook.secretHash)) {
      throw Object.assign(new Error('Ugyldig webhook-hemmelighed.'), { status: 401, code: 'WEBHOOK_UNAUTHORIZED' });
    }
    if (hook.enabled === false) {
      throw Object.assign(new Error('Webhook er deaktiveret.'), { status: 409, code: 'WEBHOOK_DISABLED' });
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw Object.assign(new Error('Webhook-payload skal være et JSON-objekt.'), { status: 400 });
    }
    const serialized = JSON.stringify(payload);
    if (containsSecret(serialized)) {
      throw Object.assign(new Error('Webhook-payload må ikke indeholde hemmeligheder eller tokens.'), { status: 400 });
    }

    let outcome;
    if (hook.action === 'inbox_note') {
      const text = cleanText(payload.text || payload.message || payload.body || '', 1500);
      if (!text) throw Object.assign(new Error('inbox_note kræver text eller message.'), { status: 400 });
      const title = cleanText(payload.title || `Webhook · ${hook.name}`, 120);
      if (this.secretary?.addInbox) {
        await this.secretary.addInbox({ title, kind: 'webhook', text });
      }
      if (payload.notifyDiscord === true && typeof this.notifyDiscord === 'function') {
        await this.notifyDiscord(title, text);
      }
      outcome = { action: 'inbox_note', title };
    } else if (hook.action === 'pulse_item') {
      if (!this.pulseEngine) throw Object.assign(new Error('Astinus Pulse er ikke tilgængelig.'), { status: 503 });
      const title = cleanText(payload.title || payload.text || '', 160);
      if (!title) throw Object.assign(new Error('pulse_item kræver title eller text.'), { status: 400 });
      const item = await this.pulseEngine.registerItem({
        title,
        notes: cleanText(payload.notes || '', 280),
        priority: VALID_PRIORITIES.has(payload.priority) ? payload.priority : 'normal',
        kind: 'webhook',
        source: `webhook:${hook.id}`,
      });
      outcome = { action: 'pulse_item', itemId: item.id, title: item.title };
    } else if (hook.action === 'quick_capture') {
      if (!this.quickCapture?.capture) throw Object.assign(new Error('Quick Capture er ikke tilgængelig.'), { status: 503 });
      const text = cleanText(payload.text || payload.message || '', 1500);
      if (text.length < 3) throw Object.assign(new Error('quick_capture kræver text på mindst 3 tegn.'), { status: 400 });
      const captured = await this.quickCapture.capture(text, { sourceChannel: 'webhook' });
      outcome = { action: 'quick_capture', captured };
    } else if (hook.action === 'shopping_append') {
      if (!this.organizer) throw Object.assign(new Error('Indkøbsliste er ikke tilgængelig.'), { status: 503 });
      const name = cleanText(payload.name || payload.item || payload.text || '', 120);
      if (!name) throw Object.assign(new Error('shopping_append kræver name eller item.'), { status: 400 });
      const qty = Number(payload.quantity) > 0 ? Number(payload.quantity) : 1;
      const unit = cleanText(payload.unit || 'stk', 20) || 'stk';
      const note = cleanText(payload.note || `Webhook · ${hook.name}`, 180);
      const collections = this.organizer.summary();
      let shopping = collections.find(c => c.type === 'shopping' && /indkøb/i.test(c.title))
        || collections.find(c => c.type === 'shopping');
      if (!shopping) {
        shopping = await this.organizer.create({ title: 'Indkøbsliste', type: 'shopping' });
      }
      const itemText = qty !== 1 || unit !== 'stk' ? `${name} (${qty} ${unit})` : name;
      const item = await this.organizer.addItem(shopping.id, { text: itemText, notes: note });
      outcome = { action: 'shopping_append', collectionId: shopping.id, item };
    } else {
      throw Object.assign(new Error('Ukendt webhook-handling.'), { status: 400 });
    }

    const ts = this.now().toISOString();
    await this.#commit(data => {
      const target = data.webhooks.find(h => h.id === hook.id);
      if (!target) return;
      target.triggerCount = (Number(target.triggerCount) || 0) + 1;
      target.lastTriggeredAt = ts;
      target.updatedAt = ts;
    });

    return { ok: true, webhookId: hook.id, outcome };
  }
}
