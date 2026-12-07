import { rejectSecrets } from './privacy.mjs';
import { parseDanishAmount, parsePurchaseDate } from './receipt-vault.mjs';

export function isQuickCaptureRequest(message) {
  const text = String(message || '').trim();
  if (!text) return false;
  return /^(?:!fang\b|!husk\b|braindump\s*:|hurtig\s+fangst\s*:|quick\s*capture\s*:)/i.test(text);
}

function splitClauses(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^(?:!fang|!husk|braindump|hurtig\s+fangst|quick\s*capture)\s*:?\s*/i, '')
    .trim();
  if (!cleaned) return [];
  // Split on newlines, bullet points, semicolons, periods followed by space, or ", og "
  const chunks = cleaned
    .split(/(?:\r?\n+|;\s*|\.\s+|,\s+og\s+|,\s+(?=(?:køb|bestil|husk|tjek|ring|betal|send|gave|abonnement|kvittering)))/i)
    .map(part => part.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(part => part.length >= 3);
  return chunks.slice(0, 12);
}

function inferRelativeDueIso(clause, now) {
  const lower = clause.toLowerCase();
  const explicit = parsePurchaseDate(clause, '');
  if (explicit) return explicit;
  const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (/\bi morgen\b|\btomorrow\b/.test(lower)) {
    base.setUTCDate(base.getUTCDate() + 1);
    return base.toISOString().slice(0, 10);
  }
  if (/\bnæste uge\b|\bnext week\b/.test(lower)) {
    base.setUTCDate(base.getUTCDate() + 7);
    return base.toISOString().slice(0, 10);
  }
  return null;
}

export function parseQuickCapture(rawText, { now = new Date() } = {}) {
  const clauses = splitClauses(rawText);
  return clauses.map(clause => {
    const lower = clause.toLowerCase();
    const amountDkk = parseDanishAmount(clause);
    const dueDate = inferRelativeDueIso(clause, now);

    // 1. Gift idea
    if (/\b(?:fødselsdagsgave|gave|julegave|gift)\b/i.test(lower)) {
      const recipientMatch = clause.match(/(?:gave|gift)\s+(?:til|for)\s+([A-ZÆØÅa-zæøå0-9 ]{2,40}?)(?=\s+(?:under|til|max|budget|\d|$)|,|$)/i);
      return {
        kind: 'gift',
        text: clause.slice(0, 180),
        recipient: recipientMatch ? recipientMatch[1].trim() : null,
        budgetDkk: amountDkk,
        dueDate,
      };
    }

    // 2. Subscription / recurring bill
    if (/\b(?:abonnement|fornyes|subscription|renewal)\b/i.test(lower) && amountDkk) {
      const name = clause
        .replace(/\b(?:abonnement|subscription)\b/gi, '')
        .replace(/(\d[\d.,]*\s*(?:kr\.?|dkk))/gi, '')
        .replace(/(?:fornyes|renewal).*$/i, '')
        .trim()
        .slice(0, 80) || 'Abonnement';
      const billingCycle = /\b(?:årlig|om året|yearly|year)\b/i.test(lower)
        ? 'yearly'
        : /\b(?:kvartal|quarterly)\b/i.test(lower)
          ? 'quarterly'
          : 'monthly';
      return {
        kind: 'subscription',
        name,
        amountDkk,
        billingCycle,
        nextRenewalDate: dueDate || now.toISOString().slice(0, 10),
        text: clause.slice(0, 180),
      };
    }

    // 3. Shopping item
    if (/^(?:køb|indkøb|mangler|skal have)\b/i.test(lower) && !/\bgave\b/i.test(lower)) {
      return {
        kind: 'shopping',
        text: clause.replace(/^(?:køb|indkøb|mangler|skal have)\s+/i, '').trim().slice(0, 160) || clause.slice(0, 160),
      };
    }

    // 4. Default: Personal task / reminder
    return {
      kind: 'task',
      title: clause.replace(/^(?:husk\s+at|husk)\s+/i, '').trim().slice(0, 140) || clause.slice(0, 140),
      dueDate,
      text: clause.slice(0, 180),
    };
  });
}

export class QuickCaptureService {
  constructor({
    organizer,
    personalTasks = null,
    subscriptionTracker = null,
    now = () => new Date(),
  }) {
    this.organizer = organizer;
    this.personalTasks = personalTasks;
    this.subscriptionTracker = subscriptionTracker;
    this.now = now;
  }

  async #ensureCollection(type, defaultTitle) {
    const existing = (this.organizer?.list?.() || []).find(c => c.type === type);
    if (existing) return existing;
    return this.organizer.create({ title: defaultTitle, type });
  }

  async capture(text, { sourceChannel = 'discord' } = {}) {
    const raw = String(text || '').trim();
    if (!raw) throw new Error('Angiv tekst til hurtig fangst.');
    rejectSecrets(raw);

    const parsed = parseQuickCapture(raw, { now: this.now() });
    if (!parsed.length) throw new Error('Kunne ikke finde nogen punkter i teksten.');

    const created = [];
    for (const item of parsed) {
      if (item.kind === 'gift' && this.organizer) {
        const col = await this.#ensureCollection('gifts', 'Gaveidéer');
        const notes = [item.budgetDkk ? `Budget: ${item.budgetDkk} kr.` : '', `Fanget fra ${sourceChannel}`].filter(Boolean).join(' · ');
        const saved = await this.organizer.addItem(col.id, { text: item.text, notes, date: item.dueDate });
        created.push({ kind: 'gift', label: item.text, id: saved.id, collectionId: col.id });
      } else if (item.kind === 'subscription' && this.subscriptionTracker) {
        const saved = await this.subscriptionTracker.add({
          name: item.name,
          amountDkk: item.amountDkk,
          billingCycle: item.billingCycle,
          nextRenewalDate: item.nextRenewalDate,
          notes: `Fanget fra ${sourceChannel}`,
        });
        created.push({ kind: 'subscription', label: `${saved.name} (${saved.amountDkk} kr.)`, id: saved.id });
      } else if (item.kind === 'shopping' && this.organizer) {
        const col = await this.#ensureCollection('shopping', 'Indkøbsliste');
        const saved = await this.organizer.addItem(col.id, { text: item.text, notes: `Fanget fra ${sourceChannel}` });
        created.push({ kind: 'shopping', label: item.text, id: saved.id, collectionId: col.id });
      } else if (this.personalTasks?.create) {
        const taskChannel = ['manual', 'text', 'discord', 'voice', 'legacy'].includes(sourceChannel)
          ? sourceChannel
          : (/voice|siri/i.test(String(sourceChannel || '')) ? 'voice' : 'text');
        const saved = await this.personalTasks.create({
          title: item.title,
          purpose: `Hurtig fangst fra ${sourceChannel}`,
          durationMinutes: 30,
          source: { kind: 'user', channel: taskChannel },
          ...(item.dueDate ? { deadline: `${item.dueDate}T17:00:00Z` } : {}),
        });
        created.push({ kind: 'task', label: item.title, id: saved.id, dueDate: item.dueDate });
      } else if (this.organizer) {
        const col = await this.#ensureCollection('list', 'Opgaver');
        const saved = await this.organizer.addItem(col.id, { text: item.title, date: item.dueDate });
        created.push({ kind: 'task', label: item.title, id: saved.id, collectionId: col.id });
      }
    }

    return {
      count: created.length,
      items: created,
      summary: created.map(c => `• [${c.kind}] ${c.label}`).join('\n'),
    };
  }
}
