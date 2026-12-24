import { ownerChoice } from './personal-claims.mjs';
import { randomUUID } from 'node:crypto';

const VALID_ENERGIES = new Set(['low', 'normal', 'high']);
const VALID_PRIORITIES = new Set(['low', 'normal', 'high']);
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function cleanText(value, max = 280) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function copenhagenClock(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Copenhagen',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(part => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function isoDateLocal(now = new Date()) {
  return copenhagenClock(now).date;
}

function minutesOfDay(now = new Date()) {
  return copenhagenClock(now).minutes;
}

function parseHHMM(value, fallback) {
  const str = String(value || '').trim();
  const match = HHMM.exec(str);
  if (!match) return fallback;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isInQuietHours(quietHours, now = new Date()) {
  const start = parseHHMM(quietHours?.start, 22 * 60);
  const end = parseHHMM(quietHours?.end, 7 * 60 + 30);
  const cur = minutesOfDay(now);
  if (start === end) return false;
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}

export function allowNudgeDM(state, now = new Date()) {
  return ownerChoice(state, 'nudges', now) !== 'inbox' &&
    !(state.pulse?.enabled && isInQuietHours(state.pulse.quietHours, now));
}

export function normalizePulseState(raw) {
  const base = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: base.enabled === true,
    channels: {
      web: base.channels?.web !== false,
      discord: base.channels?.discord !== false,
    },
    quietHours: {
      start: HHMM.test(String(base.quietHours?.start || '')) ? String(base.quietHours.start) : '22:00',
      end: HHMM.test(String(base.quietHours?.end || '')) ? String(base.quietHours.end) : '07:30',
    },
    maxDailyNudges: Math.max(1, Math.min(12, Number(base.maxDailyNudges) || 3)),
    nudgesToday: {
      date: typeof base.nudgesToday?.date === 'string' ? base.nudgesToday.date : '',
      count: Math.max(0, Number(base.nudgesToday?.count) || 0),
    },
    context: {
      focus: cleanText(base.context?.focus || '', 160),
      energy: VALID_ENERGIES.has(base.context?.energy) ? base.context.energy : 'normal',
      note: cleanText(base.context?.note || '', 280),
      updatedAt: base.context?.updatedAt || null,
    },
    items: Array.isArray(base.items) ? base.items.slice(0, 200) : [],
    sourceOverrides: base.sourceOverrides && typeof base.sourceOverrides === 'object' ? { ...base.sourceOverrides } : {},
  };
}

export class PulseEngine {
  constructor({ state, save, transact = null }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
  }

  #read() {
    return normalizePulseState(this.state.pulse);
  }

  async #commit(fn) {
    if (typeof this.transact === 'function') {
      return this.transact(['pulse'], async () => {
        const next = normalizePulseState(this.state.pulse);
        const result = fn(next);
        this.state.pulse = next;
        await this.save();
        return result;
      });
    }
    const next = normalizePulseState(this.state.pulse);
    const result = fn(next);
    this.state.pulse = next;
    await this.save();
    return result;
  }

  #collectUnifiedItems(now = new Date()) {
    const pulse = this.#read();
    const nowMs = now.getTime();
    const unified = [];

    // 1. Custom Pulse open loops
    for (const item of pulse.items) {
      if (item.status !== 'open') continue;
      if (item.snoozedUntil && Date.parse(item.snoozedUntil) > nowMs) continue;
      unified.push({
        id: item.id,
        title: item.title,
        kind: item.kind || 'open-loop',
        notes: item.notes || '',
        priority: item.priority || 'normal',
        source: item.source || 'pulse',
        updatedAt: item.updatedAt || item.createdAt,
        lastNudgedAt: item.lastNudgedAt || null,
      });
    }

    // 2. Open personal tasks (PersonalTasks uses completed/cancelled/archived + deadline/dueAt)
    const tasks = Array.isArray(this.state.personalTasks) ? this.state.personalTasks : [];
    for (const task of tasks) {
      if (!task?.id || ['done', 'completed', 'cancelled', 'archived'].includes(task.status) || task.archivedAt) continue;
      const key = `task:${task.id}`;
      const ov = pulse.sourceOverrides[key];
      if (ov?.dropped || (ov?.snoozedUntil && Date.parse(ov.snoozedUntil) > nowMs)) continue;
      const due = task.dueAt || task.deadline || null;
      unified.push({
        id: key,
        title: cleanText(task.title || task.text || 'Opgave', 160),
        kind: 'task',
        notes: cleanText(task.notes || task.purpose || '', 200),
        priority: due && Date.parse(due) <= nowMs + 48 * 3600 * 1000 ? 'high' : 'normal',
        source: 'personal-tasks',
        updatedAt: task.updatedAt || task.createdAt || null,
        lastNudgedAt: ov?.lastNudgedAt || null,
      });
    }

    // 3. Open follow-up cases (FollowUpCases uses awaiting, nextCheckAt, stopCondition)
    const cases = Array.isArray(this.state.followUpCases) ? this.state.followUpCases : [];
    for (const c of cases) {
      if (!c?.id || c.reminderEnabled || ['closed', 'completed', 'cancelled', 'archived'].includes(c.status) || c.archivedAt) continue;
      const key = `case:${c.id}`;
      const ov = pulse.sourceOverrides[key];
      if (ov?.dropped || (ov?.snoozedUntil && Date.parse(ov.snoozedUntil) > nowMs)) continue;
      const checkAt = c.nextCheckAt || c.followUpAt || null;
      unified.push({
        id: key,
        title: cleanText(c.title || c.awaiting || 'Opfølgning', 160),
        kind: 'follow-up',
        notes: cleanText(c.summary || c.stopCondition || '', 200),
        priority: checkAt && Date.parse(checkAt) <= nowMs + 24 * 3600 * 1000 ? 'high' : 'normal',
        source: 'follow-up-cases',
        updatedAt: c.updatedAt || c.createdAt || null,
        lastNudgedAt: ov?.lastNudgedAt || null,
      });
    }

    // 4. Expiring receipt warranties (ReceiptVaultService stores warrantyExpiresAt + itemTitle)
    const receipts = Array.isArray(this.state.receipts) ? this.state.receipts : [];
    for (const r of receipts) {
      const expiresAt = r?.warrantyExpiresAt || r?.warrantyUntil || null;
      if (!r?.id || !expiresAt) continue;
      const expMs = Date.parse(expiresAt);
      if (!Number.isFinite(expMs) || expMs < nowMs || expMs > nowMs + 30 * 24 * 3600 * 1000) continue;
      const key = `warranty:${r.id}`;
      const ov = pulse.sourceOverrides[key];
      if (ov?.dropped || (ov?.snoozedUntil && Date.parse(ov.snoozedUntil) > nowMs)) continue;
      const label = [r.itemTitle || r.item, r.merchant].filter(Boolean).join(' · ') || 'Kvittering';
      unified.push({
        id: key,
        title: cleanText(`Garanti udløber snart: ${label}`, 160),
        kind: 'warranty',
        notes: `Udløber ${expiresAt}`,
        priority: expMs <= nowMs + 7 * 24 * 3600 * 1000 ? 'high' : 'normal',
        source: 'receipt-vault',
        updatedAt: r.createdAt || null,
        lastNudgedAt: ov?.lastNudgedAt || null,
      });
    }

    // 5. Failed background jobs needing owner attention
    const bgTasks = Array.isArray(this.state.tasks) ? this.state.tasks : [];
    for (const job of bgTasks) {
      if (!job?.id || job.archived || (job.status !== 'failed' && job.lastRunStatus !== 'failed')) continue;
      const key = `job:${job.id}`;
      const ov = pulse.sourceOverrides[key];
      if (ov?.dropped || (ov?.snoozedUntil && Date.parse(ov.snoozedUntil) > nowMs)) continue;
      unified.push({
        id: key,
        title: cleanText(`Fejlet opgave: ${job.title || job.id}`, 160),
        kind: 'monitor',
        notes: cleanText(job.lastError || 'Sidste kørsel fejlede.', 200),
        priority: 'high',
        source: 'task-engine',
        updatedAt: job.updatedAt || job.lastRunAt || null,
        lastNudgedAt: ov?.lastNudgedAt || null,
      });
    }

    // 6. Triggered price watches (observed price at or below target)
    const watches = Array.isArray(this.state.priceWatches) ? this.state.priceWatches : [];
    for (const w of watches) {
      if (!w?.id || w.lastPriceDkk == null || w.targetPriceDkk == null || Number(w.lastPriceDkk) > Number(w.targetPriceDkk)) continue;
      const key = `price:${w.id}`;
      const ov = pulse.sourceOverrides[key];
      if (ov?.dropped || (ov?.snoozedUntil && Date.parse(ov.snoozedUntil) > nowMs)) continue;
      unified.push({
        id: key,
        title: cleanText(`Pris nået: ${w.title || w.store || 'Overvåget vare'} (${w.lastPriceDkk} kr.)`, 160),
        kind: 'price-watch',
        notes: cleanText(`Målpris ${w.targetPriceDkk} kr.${w.store ? ` · ${w.store}` : ''}`, 200),
        priority: 'high',
        source: 'price-watch',
        updatedAt: w.lastCheckedAt || w.createdAt || null,
        lastNudgedAt: ov?.lastNudgedAt || null,
      });
    }

    // Score by urgency + staleness + context fit
    const energy = pulse.context.energy;
    return unified
      .map(item => {
        let score = item.priority === 'high' ? 60 : item.priority === 'normal' ? 35 : 15;
        const ageDays = item.updatedAt ? Math.max(0, (nowMs - Date.parse(item.updatedAt)) / (24 * 3600 * 1000)) : 0;
        if (Number.isFinite(ageDays)) score += Math.min(25, Math.floor(ageDays * 3));
        if (energy === 'low' && item.priority === 'low') score -= 20;
        if (energy === 'high' && item.priority === 'normal') score += 5;
        return { ...item, score };
      })
      .sort((a, b) => b.score - a.score);
  }

  snapshot(now = new Date()) {
    const pulse = this.#read();
    const today = isoDateLocal(now);
    const usedToday = pulse.nudgesToday.date === today ? pulse.nudgesToday.count : 0;
    const allItems = this.#collectUnifiedItems(now);
    return {
      enabled: pulse.enabled,
      channels: { ...pulse.channels },
      quietHours: { ...pulse.quietHours },
      maxDailyNudges: pulse.maxDailyNudges,
      inQuietHours: isInQuietHours(pulse.quietHours, now),
      remainingNudgesToday: Math.max(0, pulse.maxDailyNudges - usedToday),
      context: { ...pulse.context },
      openCount: allItems.length,
      items: allItems.slice(0, 12),
    };
  }

  async configure({ enabled, channels, quietHours, maxDailyNudges } = {}) {
    await this.#commit(pulse => {
      if (typeof enabled === 'boolean') pulse.enabled = enabled;
      if (channels && typeof channels === 'object') {
        if (typeof channels.web === 'boolean') pulse.channels.web = channels.web;
        if (typeof channels.discord === 'boolean') pulse.channels.discord = channels.discord;
      }
      if (quietHours && typeof quietHours === 'object') {
        if (HHMM.test(String(quietHours.start || ''))) pulse.quietHours.start = String(quietHours.start);
        if (HHMM.test(String(quietHours.end || ''))) pulse.quietHours.end = String(quietHours.end);
      }
      if (maxDailyNudges !== undefined) {
        pulse.maxDailyNudges = Math.max(1, Math.min(12, Number(maxDailyNudges) || 3));
      }
    });
    return this.snapshot();
  }

  async updateContext({ focus, energy, note } = {}) {
    return this.#commit(pulse => {
      if (focus !== undefined) pulse.context.focus = cleanText(focus, 160);
      if (energy !== undefined && VALID_ENERGIES.has(energy)) pulse.context.energy = energy;
      if (note !== undefined) pulse.context.note = cleanText(note, 280);
      pulse.context.updatedAt = new Date().toISOString();
      return { ...pulse.context };
    });
  }

  async registerItem({ title, kind = 'open-loop', notes = '', priority = 'normal', source = 'chat' } = {}) {
    const cleanTitle = cleanText(title, 160);
    if (!cleanTitle) throw new Error('Pulse-punkt mangler en titel.');
    const nowIso = new Date().toISOString();
    return this.#commit(pulse => {
      const item = {
        id: randomUUID(),
        title: cleanTitle,
        kind: cleanText(kind, 40) || 'open-loop',
        notes: cleanText(notes, 280),
        priority: VALID_PRIORITIES.has(priority) ? priority : 'normal',
        status: 'open',
        source: cleanText(source, 40) || 'chat',
        snoozedUntil: null,
        lastNudgedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      pulse.items.unshift(item);
      if (pulse.items.length > 200) pulse.items = pulse.items.slice(0, 200);
      return item;
    });
  }

  async snoozeItem(id, hours = 24) {
    const safeHours = Math.max(1, Math.min(24 * 30, Number(hours) || 24));
    const untilIso = new Date(Date.now() + safeHours * 3600 * 1000).toISOString();
    return this.#commit(pulse => {
      const custom = pulse.items.find(i => i.id === id);
      if (custom) {
        custom.snoozedUntil = untilIso;
        custom.updatedAt = new Date().toISOString();
        return custom;
      }
      pulse.sourceOverrides[id] = { ...(pulse.sourceOverrides[id] || {}), snoozedUntil: untilIso };
      return { id, snoozedUntil: untilIso };
    });
  }

  async resolveItem(id, { drop = false } = {}) {
    const status = drop ? 'dropped' : 'done';
    return this.#commit(pulse => {
      const custom = pulse.items.find(i => i.id === id);
      if (custom) {
        custom.status = status;
        custom.updatedAt = new Date().toISOString();
        return custom;
      }
      pulse.sourceOverrides[id] = { ...(pulse.sourceOverrides[id] || {}), dropped: true };
      return { id, status };
    });
  }

  async dueCheckIn(now = new Date(), { cooldownHours = 12, limit = 3 } = {}) {
    const candidates = () => {
      const snap = this.snapshot(now);
      const policy = ownerChoice(this.state, 'nudges', now);
      if (!snap.enabled || snap.inQuietHours || snap.remainingNudgesToday <= 0 ||
          (!snap.channels.web && (!snap.channels.discord || policy === 'inbox'))) return [];
      const selected = new Set(snap.items.filter(item => item.lastNudgedAt &&
        now.getTime() - Date.parse(item.lastNudgedAt) < cooldownHours * 3600000)
        .map(item => item.title.trim().toLocaleLowerCase('da-DK')));
      return snap.items.filter(item => {
        if (policy === 'important' && item.priority !== 'high') return false;
        // A detected promise requires an explicit owner decision before any reminder.
        if (item.source === 'session-wrapup' || (item.lastNudgedAt &&
            !(now.getTime() - Date.parse(item.lastNudgedAt) >= cooldownHours * 3600000))) return false;
        const key = item.title.trim().toLocaleLowerCase('da-DK');
        if (selected.has(key)) return false;
        selected.add(key);
        return true;
      }).sort((a, b) => Number(b.priority === 'high') - Number(a.priority === 'high') || b.score - a.score)
        .slice(0, Math.min(limit, snap.remainingNudgesToday));
    };
    if (!candidates().length) return [];
    const nowIso = now.toISOString();
    const today = isoDateLocal(now);
    return this.#commit(pulse => {
      const due = candidates();
      if (!due.length) return [];
      if (pulse.nudgesToday.date !== today) pulse.nudgesToday = { date: today, count: 0 };
      pulse.nudgesToday.count += due.length;
      for (const item of due) {
        const custom = pulse.items.find(i => i.id === item.id);
        if (custom) custom.lastNudgedAt = nowIso;
        else pulse.sourceOverrides[item.id] = { ...(pulse.sourceOverrides[item.id] || {}), lastNudgedAt: nowIso };
      }
      return due;
    });
  }
}
