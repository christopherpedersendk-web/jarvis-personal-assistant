// Track 1: Live Household Automation Engine (ASTINUS v8.20.0)
// - Part A: Local Email -> Danish Deadlines Auto-Intake + Idempotent 30d/7d/1d/overdue Multi-Channel Reminders
// - Part B: DK2 Elspot Cheapest-Window Planner + Configurable Appliance Rules + Owner-Gated HITL HA Proposals
// Zero runtime npm dependencies.

import { randomUUID } from 'node:crypto';
import { scanDanishDocumentDeadlines } from './danish-deadlines.mjs';

const SAFE_HA_DOMAINS = new Set(['light', 'switch', 'scene', 'script', 'fan', 'climate', 'cover', 'media_player', 'input_boolean']);
const SAFE_HA_SERVICES = new Set(['turn_on', 'turn_off', 'toggle', 'activate', 'open_cover', 'close_cover', 'stop_cover']);
const SAFE_ENTITY_RE = /^[a-z0-9_]+\.[a-z0-9_]{1,64}$/i;

export const DEFAULT_ELSPOT_RULES = Object.freeze([
  {
    id: 'elspot-dishwasher',
    name: 'Opvaskemaskine',
    appliance: 'dishwasher',
    durationHours: 2,
    kwhEstimate: 1.2,
    maxPriceDkk: 1.0,
    haEntityId: '',
    haService: 'turn_on',
    notifyPush: true,
    enabled: true,
  },
  {
    id: 'elspot-laundry',
    name: 'Vaskemaskine',
    appliance: 'laundry',
    durationHours: 2,
    kwhEstimate: 1.0,
    maxPriceDkk: 1.0,
    haEntityId: '',
    haService: 'turn_on',
    notifyPush: true,
    enabled: true,
  },
  {
    id: 'elspot-ev',
    name: 'Elbil-lader',
    appliance: 'ev_charger',
    durationHours: 4,
    kwhEstimate: 28,
    maxPriceDkk: 0.85,
    haEntityId: '',
    haService: 'turn_on',
    notifyPush: true,
    enabled: true,
  },
]);

function round2(v) {
  return Math.round(Number(v) * 100) / 100;
}

function cleanStr(v, max = 120) {
  return String(v ?? '').replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function copenhagenDateKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Copenhagen',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const byType = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

// Require the entire configured span to be priced and current for unattended execution.
function currentWindow(hours, span, now) {
  if (!Number.isInteger(span) || span < 1 || hours.length < span) return false;
  const zone = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const start = Math.floor(now.getTime() / 3600000) * 3600000;
  return hours.slice(0, span).every((row, i) => {
    const ms = start + i * 3600000;
    const local = zone.format(new Date(ms)).replace(' ', 'T');
    return String(row?.hourDK).slice(0, 13) === local &&
      (row.hourUTC == null || Date.parse(row.hourUTC) === ms) &&
      typeof row.priceDkkPerKwh === 'number' && Number.isFinite(row.priceDkkPerKwh);
  });
}

/** Find the cheapest contiguous window of `durationHours` across hourly DK2 spot prices. */
export function findCheapestElspotWindow(hours = [], { durationHours = 2, kwhEstimate = 1.0 } = {}) {
  const list = (Array.isArray(hours) ? hours : [])
    .filter(h => h && h.hourDK && Number.isFinite(Number(h.priceDkkPerKwh)));
  if (!list.length) return null;

  const span = Math.max(1, Math.min(8, Math.round(Number(durationHours) || 2), list.length));
  const kwh = Math.max(0.1, Math.min(200, Number(kwhEstimate) || 1.0));
  const currentPrice = Number(list[0].priceDkkPerKwh);

  let best = null;
  for (let i = 0; i <= list.length - span; i += 1) {
    const slice = list.slice(i, i + span);
    const avg = round2(slice.reduce((s, item) => s + Number(item.priceDkkPerKwh), 0) / slice.length);
    if (!best || avg < best.avgDkkPerKwh) {
      const startHour = String(slice[0].hourDK).slice(11, 13);
      const endHourNum = (Number(String(slice[slice.length - 1].hourDK).slice(11, 13)) + 1) % 24;
      const endHour = String(endHourNum).padStart(2, '0');
      best = {
        startIndex: i,
        startHourDK: slice[0].hourDK,
        endHourDK: slice[slice.length - 1].hourDK,
        label: `kl. ${startHour}–${endHour}`,
        durationHours: span,
        avgDkkPerKwh: avg,
        estimatedCostDkk: round2(avg * kwh),
        currentDkkPerKwh: round2(currentPrice),
        savingsDkk: round2(Math.max(0, (currentPrice - avg) * kwh)),
        isNow: i === 0,
      };
    }
  }
  return best;
}

/** Determine which reminder milestone stage applies to a deadline (30d, 7d, 1d, overdue). */
export function resolveDeadlineReminderStage(dueDate, { now = new Date() } = {}) {
  const dueMs = Date.parse(`${String(dueDate || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(dueMs)) return null;
  const nowDayMs = Date.parse(`${copenhagenDateKey(now)}T00:00:00Z`);
  const daysRemaining = Math.round((dueMs - nowDayMs) / (24 * 60 * 60_000));
  if (daysRemaining < 0) return { stage: 'overdue', daysRemaining, label: 'Overskredet frist' };
  if (daysRemaining <= 1) return { stage: '1d', daysRemaining, label: daysRemaining === 0 ? 'Frist i dag' : 'Frist i morgen' };
  if (daysRemaining <= 7) return { stage: '7d', daysRemaining, label: `Frist om ${daysRemaining} dage` };
  if (daysRemaining <= 30) return { stage: '30d', daysRemaining, label: `Frist om ${daysRemaining} dage` };
  return null;
}

export function normalizeElspotRule(raw = {}) {
  const name = cleanStr(raw.name || raw.appliance || '', 80);
  if (!name) throw Object.assign(new Error('Angiv et navn på Elspot-reglen.'), { status: 400 });
  const haEntityId = cleanStr(raw.haEntityId || '', 80);
  if (haEntityId) {
    if (!SAFE_ENTITY_RE.test(haEntityId)) {
      throw Object.assign(new Error('Ugyldigt Home Assistant entity_id (fx switch.opvaskemaskine).'), { status: 400 });
    }
    const domain = haEntityId.split('.')[0].toLowerCase();
    if (!SAFE_HA_DOMAINS.has(domain)) {
      throw Object.assign(new Error(`Home Assistant-domænet '${domain}' er ikke tilladt for automatisering.`), { status: 400 });
    }
  }
  const haService = cleanStr(raw.haService || 'turn_on', 40).toLowerCase();
  if (!SAFE_HA_SERVICES.has(haService)) {
    throw Object.assign(new Error(`Home Assistant-servicen '${haService}' er ikke tilladt.`), { status: 400 });
  }
  return {
    id: cleanStr(raw.id || '', 64) || randomUUID(),
    name,
    appliance: cleanStr(raw.appliance || 'custom', 40).toLowerCase(),
    durationHours: Math.max(1, Math.min(8, Math.round(Number(raw.durationHours) || 2))),
    kwhEstimate: Math.max(0.1, Math.min(200, round2(Number(raw.kwhEstimate) || 1.2))),
    maxPriceDkk: Math.max(0.05, Math.min(20, round2(Number(raw.maxPriceDkk) || 1.0))),
    haEntityId,
    haService,
    notifyPush: raw.notifyPush !== false,
    enabled: raw.enabled !== false,
    autoExecute: raw.autoExecute === true,
    autoExecuteMaxDkk: Math.max(0.05, Math.min(5, round2(Number(raw.autoExecuteMaxDkk) || 0.5))),
    lastTriggeredDate: cleanStr(raw.lastTriggeredDate || '', 20) || null,
  };
}

export class HouseholdAutomationService {
  constructor({
    state,
    save = async () => {},
    mutateV5 = null,
    highChurnStore = null,
    getEnergyWeather = async () => null,
    lanAgentClient = null,
    webPush = null,
    notifyDiscord = null,
    secretary = null,
    securityAudit = null,
    now = () => new Date(),
  }) {
    this.state = state;
    this.save = save;
    this.mutateV5 = mutateV5;
    this.highChurnStore = highChurnStore;
    this.getEnergyWeather = getEnergyWeather;
    this.lanAgentClient = lanAgentClient;
    this.webPush = webPush;
    this.notifyDiscord = notifyDiscord;
    this.secretary = secretary;
    this.securityAudit = securityAudit;
    this.now = now;
    this.#tickRunning = false;
  }

  #tickRunning = false;

  async #mutate(keys, fn) {
    if (typeof this.mutateV5 === 'function') {
      return await this.mutateV5(keys, async () => {
        const res = await fn();
        await this.save();
        return res;
      });
    }
    const res = await fn();
    await this.save();
    return res;
  }

  getRules() {
    if (Array.isArray(this.state.elspotRules) && this.state.elspotRules.length) {
      return this.state.elspotRules;
    }
    return DEFAULT_ELSPOT_RULES.map(r => ({ ...r, lastTriggeredDate: null }));
  }

  getProposals() {
    const list = Array.isArray(this.state.elspotProposals) ? this.state.elspotProposals : [];
    const nowMs = this.now().getTime();
    return list.map(p => (
      p.status === 'pending' && p.expiresAt && Date.parse(p.expiresAt) < nowMs
        ? { ...p, status: 'expired' }
        : p
    ));
  }

  getOpenDeadlines() {
    const now = this.now();
    const list = Array.isArray(this.state.danishDeadlines) ? this.state.danishDeadlines : [];
    return list
      .filter(d => d && d.status !== 'completed')
      .map(d => {
        const stage = resolveDeadlineReminderStage(d.dueDate, { now });
        const dueMs = Date.parse(`${String(d.dueDate || '').slice(0, 10)}T12:00:00Z`);
        const daysRemaining = Number.isFinite(dueMs)
          ? Math.ceil((dueMs - now.getTime()) / (24 * 60 * 60_000))
          : d.daysRemaining;
        return { ...d, daysRemaining, nextStage: stage?.stage || null };
      })
      .sort((a, b) => String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
  }

  /** A1/A2: Locally scan email subject+text and deduplicate extracted deadlines into state.danishDeadlines. */
  async ingestEmailDeadlines({ title = '', text = '', source = 'email' } = {}) {
    const scan = scanDanishDocumentDeadlines({ title, text, source, now: this.now() });
    if (!scan.deadlines.length) return { added: [], scan };

    const added = await this.#mutate(['danishDeadlines'], () => {
      if (!Array.isArray(this.state.danishDeadlines)) this.state.danishDeadlines = [];
      const inserted = [];
      for (const d of scan.deadlines) {
        const dup = this.state.danishDeadlines.some(
          x => x.title === d.title && x.dueDate === d.dueDate && x.status === 'open',
        );
        if (!dup) {
          const rec = { ...d, notifiedStages: [] };
          this.state.danishDeadlines.push(rec);
          inserted.push(rec);
        }
      }
      if (this.state.danishDeadlines.length > 150) {
        this.state.danishDeadlines.splice(0, this.state.danishDeadlines.length - 150);
      }
      return inserted;
    });

    if (added.length) {
      try {
        this.highChurnStore?.syncPulse?.({
          items: added.map(d => ({
            id: `deadline:${d.id}`,
            kind: 'deadline',
            status: 'open',
            priority: d.urgency === 'critical' ? 'high' : 'normal',
            title: d.title,
            dueDate: d.dueDate,
            updatedAt: this.now().toISOString(),
          })),
        });
      } catch {}
    }
    return { added, scan };
  }

  /** A3/A4: Idempotent 30d/7d/1d/overdue reminder dispatcher across iPhone Web Push, Discord & Inbox. */
  async checkDeadlineReminders({ dryRun = false } = {}) {
    const now = this.now();
    const list = Array.isArray(this.state.danishDeadlines) ? this.state.danishDeadlines : [];
    const dueNotifications = [];

    for (const d of list) {
      if (!d || d.status === 'completed') continue;
      const stageInfo = resolveDeadlineReminderStage(d.dueDate, { now });
      if (!stageInfo) continue;
      const notified = Array.isArray(d.notifiedStages) ? d.notifiedStages : [];
      if (notified.includes(stageInfo.stage)) continue;
      dueNotifications.push({ deadlineId: d.id, title: d.title, dueDate: d.dueDate, categoryLabel: d.categoryLabel, ...stageInfo });
    }

    if (dryRun || !dueNotifications.length) {
      return { ok: true, dryRun, triggered: dueNotifications };
    }

    const claimed = await this.#mutate(['danishDeadlines'], () => dueNotifications.filter(n => {
      const target = (this.state.danishDeadlines || []).find(d => d.id === n.deadlineId);
      if (!target || target.status === 'completed' || target.dueDate !== n.dueDate) return false;
      if (!Array.isArray(target.notifiedStages)) target.notifiedStages = [];
      if (target.notifiedStages.includes(n.stage)) return false;
      target.notifiedStages.push(n.stage);
      return true;
    }));

    for (const n of claimed) {
      const pushTitle = `${n.label}: ${n.title}`;
      const pushBody = `Frist ${n.dueDate}${n.categoryLabel ? ` (${n.categoryLabel})` : ''}. Åbn ASTINUS for detaljer.`;
      const url = '/?view=food&tab=receipts';
      await Promise.allSettled([
        this.webPush?.sendToAll?.({ title: pushTitle, body: pushBody, url, tag: `deadline-${n.deadlineId}-${n.stage}` }),
        this.notifyDiscord?.(pushTitle, pushBody, { url }),
        this.secretary?.addInbox?.({ title: pushTitle, kind: 'deadline-reminder', text: pushBody }),
      ]);
    }
    return { ok: true, dryRun: false, triggered: claimed };
  }

  /** B2: Save or update an Elspot appliance rule. */
  async upsertElspotRule(rawRule) {
    const clean = normalizeElspotRule(rawRule);
    return await this.#mutate(['elspotRules'], () => {
      if (!Array.isArray(this.state.elspotRules) || !this.state.elspotRules.length) {
        this.state.elspotRules = DEFAULT_ELSPOT_RULES.map(r => ({ ...r, lastTriggeredDate: null }));
      }
      const idx = this.state.elspotRules.findIndex(r => r.id === clean.id);
      if (idx >= 0) {
        this.state.elspotRules[idx] = { ...this.state.elspotRules[idx], ...clean };
      } else {
        this.state.elspotRules.push(clean);
      }
      if (this.state.elspotRules.length > 20) {
        this.state.elspotRules.splice(0, this.state.elspotRules.length - 20);
      }
      return clean;
    });
  }

  async toggleElspotRule(id, enabled) {
    return await this.#mutate(['elspotRules'], () => {
      if (!Array.isArray(this.state.elspotRules) || !this.state.elspotRules.length) {
        this.state.elspotRules = DEFAULT_ELSPOT_RULES.map(r => ({ ...r, lastTriggeredDate: null }));
      }
      const rule = this.state.elspotRules.find(r => r.id === id);
      if (!rule) throw Object.assign(new Error('Elspot-reglen blev ikke fundet.'), { status: 404 });
      rule.enabled = typeof enabled === 'boolean' ? enabled : !rule.enabled;
      return { ...rule };
    });
  }

  async deleteElspotRule(id) {
    return await this.#mutate(['elspotRules'], () => {
      if (!Array.isArray(this.state.elspotRules) || !this.state.elspotRules.length) {
        this.state.elspotRules = DEFAULT_ELSPOT_RULES.map(r => ({ ...r, lastTriggeredDate: null }));
      }
      const before = this.state.elspotRules.length;
      this.state.elspotRules = this.state.elspotRules.filter(r => r.id !== id);
      if (this.state.elspotRules.length === before) {
        throw Object.assign(new Error('Elspot-reglen blev ikke fundet.'), { status: 404 });
      }
      return { deleted: true, id };
    });
  }

  /** B1/B3/B4: Evaluate enabled Elspot rules against live DK2 prices & create HITL HA proposals. */
  async evaluateElspotRules({ dryRun = false } = {}) {
    const ew = await this.getEnergyWeather?.().catch(() => null);
    const hours = ew?.spotPrices?.available ? (ew.spotPrices.hours || []) : [];
    if (!hours.length) {
      return { ok: true, available: false, windows: [], triggered: [], proposals: this.getProposals() };
    }

    const now = this.now();
    const todayKey = copenhagenDateKey(now);
    const rules = this.getRules();
    const windows = [];
    const matched = [];

    for (const rule of rules) {
      const win = findCheapestElspotWindow(hours, {
        durationHours: rule.durationHours,
        kwhEstimate: rule.kwhEstimate,
      });
      windows.push({ ruleId: rule.id, name: rule.name, enabled: rule.enabled, maxPriceDkk: rule.maxPriceDkk, window: win });
      if (!rule.enabled || !win) continue;
      if (rule.lastTriggeredDate === todayKey) continue;
      if (win.isNow && win.avgDkkPerKwh <= rule.maxPriceDkk) {
        matched.push({ rule, window: win });
      }
    }

    if (dryRun || !matched.length) {
      return { ok: true, available: true, dryRun, windows, triggered: matched.map(m => ({ ruleId: m.rule.id, name: m.rule.name, window: m.window })), proposals: this.getProposals() };
    }

    const claimedRules = new Set();
    const createdProposals = await this.#mutate(['elspotRules', 'elspotProposals'], () => {
      if (!Array.isArray(this.state.elspotRules) || !this.state.elspotRules.length) {
        this.state.elspotRules = DEFAULT_ELSPOT_RULES.map(r => ({ ...r, lastTriggeredDate: null }));
      }
      if (!Array.isArray(this.state.elspotProposals)) this.state.elspotProposals = [];

      const created = [];
      for (const { rule, window: win } of matched) {
        const storedRule = this.state.elspotRules.find(r => r.id === rule.id);
        if (!storedRule?.enabled || storedRule.lastTriggeredDate === todayKey) continue;
        if (JSON.stringify(storedRule) !== JSON.stringify(rule)) continue;
        storedRule.lastTriggeredDate = todayKey;
        claimedRules.add(rule.id);
        if (rule.haEntityId) {
          const domain = rule.haEntityId.split('.')[0].toLowerCase();
          const proposal = {
            id: randomUUID(),
            ruleId: rule.id,
            ruleName: rule.name,
            haEntityId: rule.haEntityId,
            domain,
            service: rule.haService || 'turn_on',
            windowLabel: win.label,
            avgDkkPerKwh: win.avgDkkPerKwh,
            savingsDkk: win.savingsDkk,
            status: 'pending',
            createdAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + 2 * 60 * 60_000).toISOString(),
          };
          this.state.elspotProposals.unshift(proposal);
          created.push(proposal);
        }
      }
      if (this.state.elspotProposals.length > 50) {
        this.state.elspotProposals.splice(50);
      }
      return created;
    });

    const autoExecuted = [];
    for (const proposal of createdProposals) {
      const entry = matched.find(m => m.rule.id === proposal.ruleId);
      if (!entry) continue;
      const { rule, window: win } = entry;
      const maxAuto = Number.isFinite(Number(rule.autoExecuteMaxDkk)) ? Number(rule.autoExecuteMaxDkk) : 0.5;
      if (rule.autoExecute === true && ['turn_on', 'turn_off'].includes(proposal.service)
          && ['switch', 'light', 'fan'].includes(proposal.domain)
          && currentWindow(hours, rule.durationHours, this.now()) && win.avgDkkPerKwh <= maxAuto && typeof this.lanAgentClient?.homeAction === 'function') {
        try {
          const res = await this.approveElspotProposal(proposal.id, rule);
          await this.#mutate(['elspotProposals'], () => {
            const p = (this.state.elspotProposals || []).find(x => x.id === proposal.id);
            if (p) p.autoExecuted = true;
          });
          this.securityAudit?.record?.('elspot_ha_auto_executed', {
            proposalId: proposal.id,
            entityId: proposal.haEntityId,
            avgDkkPerKwh: win.avgDkkPerKwh,
            autoExecuteMaxDkk: maxAuto,
          });
          autoExecuted.push({ proposalId: proposal.id, entityId: proposal.haEntityId, haResult: res.haResult });
        } catch {
          // Proposal status is already recorded as failed; continue notifying owner.
        }
      }
    }

    const autoExecutedIds = new Set(autoExecuted.map(a => a.proposalId));
    for (const { rule, window: win } of matched) {
      if (!claimedRules.has(rule.id) || !rule.notifyPush) continue;
      const prop = createdProposals.find(p => p.ruleId === rule.id);
      const wasAuto = Boolean(prop && autoExecutedIds.has(prop.id));
      const failed = prop && this.state.elspotProposals.find(p => p.id === prop.id)?.status === 'failed';
      const pushTitle = failed ? 'Kontrollér enheden · ' + rule.name : wasAuto
        ? `Automatisk handling accepteret (${win.avgDkkPerKwh} kr/kWh) · ${rule.name}`
        : `Billig strøm nu (${win.avgDkkPerKwh} kr/kWh) · ${rule.name}`;
      const pushBody = failed ? 'Handlingen kunne ikke bekræftes. Kontrollér enheden i Home Assistant.' : wasAuto
        ? `${win.label} (spar ~${win.savingsDkk} kr.). Home Assistant accepterede ${rule.haService} for ${rule.haEntityId} (under grænse ${rule.autoExecuteMaxDkk} kr/kWh).`
        : rule.haEntityId
          ? `${win.label} (spar ~${win.savingsDkk} kr.). Gennemgå ${rule.haService} for ${rule.haEntityId} i ASTINUS.`
          : `${win.label} — ca. ${win.estimatedCostDkk} kr. for ${rule.kwhEstimate} kWh (spar ~${win.savingsDkk} kr.).`;
      const url = '/?view=home-network';
      await Promise.allSettled([
        this.webPush?.sendToAll?.({ title: pushTitle, body: pushBody, url, tag: `elspot-${rule.id}-${todayKey}` }),
        this.notifyDiscord?.(pushTitle, pushBody, { url }),
        this.secretary?.addInbox?.({ title: pushTitle, kind: wasAuto ? 'elspot-auto-executed' : 'elspot-window', text: pushBody }),
      ]);
    }

    return {
      ok: true,
      available: true,
      dryRun: false,
      windows,
      triggered: matched.filter(m => claimedRules.has(m.rule.id)).map(m => ({ ruleId: m.rule.id, name: m.rule.name, window: m.window })),
      createdProposals: createdProposals.map(p => this.state.elspotProposals.find(row => row.id === p.id) || p),
      autoExecuted,
      proposals: this.getProposals(),
    };
  }

  /** B4: Owner-approved Home Assistant execution for a pending Elspot proposal. */
  async approveElspotProposal(id, automaticRule = null) {
    const lookup = () => (this.state.elspotProposals || []).find(p => p.id === id);
    const proposal = await this.#mutate(['elspotProposals'], () => {
      const current = lookup();
      if (!current) throw Object.assign(new Error('Elspot-forslaget blev ikke fundet.'), { status: 404 });
      if (current.status !== 'pending') {
        throw Object.assign(new Error('Forslaget kan ikke godkendes (status: ' + current.status + ').'), { status: 409 });
      }
      if (automaticRule) {
        const rule = this.state.elspotRules?.find(r => r.id === current.ruleId);
        if (!rule?.enabled || !rule.autoExecute || rule.haEntityId !== current.haEntityId ||
            rule.haService !== current.service || rule.autoExecuteMaxDkk !== automaticRule.autoExecuteMaxDkk ||
            rule.maxPriceDkk !== automaticRule.maxPriceDkk || rule.durationHours !== automaticRule.durationHours) {
          throw Object.assign(new Error('Elspot-reglen er ændret.'), { status: 409 });
        }
      }
      if (!(Date.parse(current.expiresAt) > this.now().getTime())) {
        current.status = 'expired';
        return null;
      }
      if (!SAFE_HA_DOMAINS.has(current.domain) || !SAFE_HA_SERVICES.has(current.service)
          || !SAFE_ENTITY_RE.test(current.haEntityId) || current.haEntityId.split('.')[0] !== current.domain) {
        throw Object.assign(new Error('Home Assistant-handlingen er blokeret af sikkerhedspolitikken.'), { status: 403 });
      }
      if (typeof this.lanAgentClient?.homeAction !== 'function') {
        throw Object.assign(new Error('Lokal LAN-agent (Home Assistant) er ikke konfigureret.'), { status: 503 });
      }
      current.status = 'executing';
      current.decisionChannel = automaticRule ? 'automatic' : 'web';
      current.decidedAt = this.now().toISOString();
      return { ...current };
    });
    if (!proposal) throw Object.assign(new Error('Elspot-forslaget er udløbet.'), { status: 409 });
    // The device request runs only after the claim commits. Re-read the draft on every transition.
    const finish = changes => this.#mutate(['elspotProposals'], () => {
      const current = lookup();
      if (current?.status !== 'executing') throw Object.assign(new Error('Forslagets status er ændret.'), { status: 409 });
      Object.assign(current, changes);
      return { ...current };
    });
    let haResult;
    try {
      haResult = await this.lanAgentClient.homeAction({
        domain: proposal.domain, service: proposal.service, entityId: proposal.haEntityId,
      });
      if (!haResult || haResult.ok === false) throw new Error('Home Assistant afviste handlingen.');
    } catch (error) {
      await finish({ status: 'failed', error: cleanStr(error?.message || 'HA fejl', 200) });
      throw error;
    }
    const completed = await finish({ status: 'executed', executedAt: this.now().toISOString() });
    this.securityAudit?.record?.('elspot_ha_proposal_approved', {
      proposalId: id, entityId: proposal.haEntityId, service: proposal.domain + '.' + proposal.service,
    });
    return { ok: true, proposal: completed, haResult };
  }

  async declineElspotProposal(id) {
    return await this.#mutate(['elspotProposals'], () => {
      const proposal = (this.state.elspotProposals || []).find(p => p.id === id);
      if (!proposal) throw Object.assign(new Error('Elspot-forslaget blev ikke fundet.'), { status: 404 });
      if (proposal.status !== 'pending') {
        throw Object.assign(new Error(`Forslaget kan ikke afvises (status: ${proposal.status}).`), { status: 409 });
      }
      if (!(Date.parse(proposal.expiresAt) > this.now().getTime())) throw Object.assign(new Error('Forslaget er udløbet.'), { status: 409 });
      proposal.decisionChannel = 'web';
      proposal.status = 'declined';
      proposal.declinedAt = this.now().toISOString();
      return { ok: true, proposal: { ...proposal } };
    });
  }

  /** Combined status snapshot for Web UI & Kiosk. */
  async status() {
    const ew = await this.getEnergyWeather?.().catch(() => null);
    const hours = ew?.spotPrices?.available ? (ew.spotPrices.hours || []) : [];
    const rules = this.getRules();
    const windows = rules.map(r => ({
      ruleId: r.id,
      name: r.name,
      appliance: r.appliance,
      durationHours: r.durationHours,
      kwhEstimate: r.kwhEstimate,
      maxPriceDkk: r.maxPriceDkk,
      haEntityId: r.haEntityId || '',
      haService: r.haService || 'turn_on',
      enabled: r.enabled,
      window: findCheapestElspotWindow(hours, { durationHours: r.durationHours, kwhEstimate: r.kwhEstimate }),
    }));
    return {
      ok: true,
      spotAvailable: hours.length > 0,
      currentDkkPerKwh: hours.length ? hours[0].priceDkkPerKwh : null,
      cheapest2h: findCheapestElspotWindow(hours, { durationHours: 2, kwhEstimate: 1.2 }),
      cheapest4h: findCheapestElspotWindow(hours, { durationHours: 4, kwhEstimate: 28 }),
      rules: windows,
      proposals: this.getProposals().slice(0, 15),
      deadlines: this.getOpenDeadlines().slice(0, 15),
    };
  }

  async tick() {
    if (this.#tickRunning) return { skipped: true };
    this.#tickRunning = true;
    try {
      const [deadlinesRes, elspotRes] = await Promise.all([
        this.checkDeadlineReminders(),
        this.evaluateElspotRules(),
      ]);
      return { deadlines: deadlinesRes, elspot: elspotRes };
    } finally {
      this.#tickRunning = false;
    }
  }
}
