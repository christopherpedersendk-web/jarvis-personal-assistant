import { randomUUID } from 'node:crypto';
import { rejectSecrets } from './privacy.mjs';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const BILLING_CYCLES = new Set(['monthly', 'quarterly', 'yearly']);

function daysUntil(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

function monthlyEquivalent(amountDkk, cycle) {
  if (!Number.isFinite(amountDkk)) return 0;
  if (cycle === 'yearly') return Math.round((amountDkk / 12) * 100) / 100;
  if (cycle === 'quarterly') return Math.round((amountDkk / 3) * 100) / 100;
  return Math.round(amountDkk * 100) / 100;
}

export class SubscriptionTrackerService {
  constructor({ state, save = async () => {}, transact, now = () => new Date() }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.now = now;
  }

  list({ category = '' } = {}) {
    const todayIso = this.now().toISOString().slice(0, 10);
    const cat = String(category || '').trim().toLowerCase();
    return (this.state.subscriptions || [])
      .map(item => ({
        ...item,
        monthlyDkk: monthlyEquivalent(item.amountDkk, item.billingCycle),
        daysUntilRenewal: item.nextRenewalDate ? daysUntil(todayIso, item.nextRenewalDate) : null,
      }))
      .filter(item => (!cat || item.category.toLowerCase() === cat))
      .sort((a, b) => (a.daysUntilRenewal ?? 9999) - (b.daysUntilRenewal ?? 9999));
  }

  summary() {
    const items = this.list();
    const totalMonthlyDkk = Math.round(items.reduce((sum, i) => sum + i.monthlyDkk, 0) * 100) / 100;
    const totalYearlyDkk = Math.round(totalMonthlyDkk * 12 * 100) / 100;
    const upcomingRenewals = items.filter(i => i.daysUntilRenewal !== null && i.daysUntilRenewal >= 0 && i.daysUntilRenewal <= 14);
    return {
      count: items.length,
      totalMonthlyDkk,
      totalYearlyDkk,
      upcomingRenewals,
      subscriptions: items,
    };
  }

  upcomingRenewals({ days = 14 } = {}) {
    const horizon = Math.max(1, Math.min(90, Math.round(Number(days) || 14)));
    return this.list().filter(i => i.daysUntilRenewal !== null && i.daysUntilRenewal >= 0 && i.daysUntilRenewal <= horizon);
  }

  async add({
    name,
    amountDkk,
    billingCycle = 'monthly',
    nextRenewalDate,
    category = 'subscription',
    cancelUrl = '',
    notes = '',
  }) {
    const cleanName = String(name || '').trim().slice(0, 100);
    if (!cleanName) throw new Error('Angiv navn på abonnement eller fast udgift.');
    const amount = Math.round(Number(amountDkk) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('Beløb skal være et positivt tal i DKK.');
    const cycle = String(billingCycle || 'monthly').trim().toLowerCase();
    if (!BILLING_CYCLES.has(cycle)) throw new Error('Betalingsperiode skal være monthly, quarterly eller yearly.');
    const renewal = String(nextRenewalDate || '').trim();
    if (!ISO_DATE.test(renewal)) throw new Error('Næste fornyelsesdato skal være YYYY-MM-DD.');

    let cleanUrl = '';
    if (cancelUrl) {
      let parsed;
      try { parsed = new URL(String(cancelUrl).trim()); } catch { throw new Error('Opsigelseslink skal være en gyldig HTTPS-URL.'); }
      if (parsed.protocol !== 'https:') throw new Error('Opsigelseslink skal bruge HTTPS.');
      cleanUrl = parsed.toString();
    }

    const cleanNotes = String(notes || '').trim().slice(0, 300);
    rejectSecrets(`${cleanName} ${cleanNotes} ${cleanUrl}`);

    const record = {
      id: randomUUID(),
      name: cleanName,
      amountDkk: amount,
      billingCycle: cycle,
      nextRenewalDate: renewal,
      category: String(category || 'subscription').trim().slice(0, 40) || 'subscription',
      cancelUrl: cleanUrl,
      notes: cleanNotes,
      createdAt: this.now().toISOString(),
    };

    return this.transact(['subscriptions'], async () => {
      this.state.subscriptions ||= [];
      if (this.state.subscriptions.length >= 200) {
        throw new Error('Abonnementslisten har nået grænsen på 200 poster.');
      }
      this.state.subscriptions.unshift(record);
      await this.save();
      return { ...record, monthlyDkk: monthlyEquivalent(record.amountDkk, record.billingCycle) };
    });
  }

  async remove(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('Angiv abonnements-ID.');
    return this.transact(['subscriptions'], async () => {
      this.state.subscriptions ||= [];
      const idx = this.state.subscriptions.findIndex(item => item.id === cleanId);
      if (idx === -1) throw new Error('Abonnementet blev ikke fundet.');
      const [removed] = this.state.subscriptions.splice(idx, 1);
      await this.save();
      return { removed };
    });
  }
}
