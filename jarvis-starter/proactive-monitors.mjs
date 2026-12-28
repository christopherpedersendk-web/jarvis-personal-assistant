import { currentTargetPrice } from './price-watch-evidence.mjs';
import { householdSnapshot } from './cross-module-intelligence.mjs';
import { randomUUID } from 'node:crypto';
import { checkStorePrice } from './price-monitor.mjs';
import { buildHomeNetworkHealth } from './home-network-health.mjs';

const PRIVATE_HOST_PATTERN = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|172\.(?:1[6-9]|2\d|3[01])\.)/i;

function validatePublicProductUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Ugyldig produkt-URL til prisovervågning.');
  }
  if (parsed.protocol !== 'https:') throw new Error('Prisovervågning kræver en HTTPS-adresse.');
  if (PRIVATE_HOST_PATTERN.test(parsed.hostname)) throw new Error('Prisovervågning tillader ikke lokale eller private adresser.');
  return parsed.toString();
}

export class PriceWatchService {
  constructor({
    state,
    save,
    transact,
    notify = async () => {},
    control = null,
    checker = checkStorePrice,
    now = () => new Date(),
  }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.notify = notify;
    this.control = control;
    this.checker = checker;
    this.now = now;
    this.busy = false;
  }

  list() {
    return (this.state.priceWatches || []).map(item => ({ ...item }));
  }

  async add({ url, title, targetPriceDkk = null, store = '', checkIntervalMinutes = 180 }) {
    const cleanUrl = validatePublicProductUrl(url);
    const cleanTitle = String(title || '').trim().slice(0, 140);
    if (!cleanTitle) throw new Error('Angiv et produktnavn til prisovervågning.');
    const target = targetPriceDkk === null || targetPriceDkk === undefined || targetPriceDkk === ''
      ? null
      : Number(targetPriceDkk);
    if (target !== null && (!Number.isFinite(target) || target <= 0)) {
      throw new Error('Målpris skal være et positivt tal i DKK.');
    }
    const interval = Math.max(30, Math.min(1440, Math.round(Number(checkIntervalMinutes) || 180)));
    const storeName = String(store || new URL(cleanUrl).hostname.replace(/^www\./, '')).trim().slice(0, 60);

    return this.transact(['priceWatches'], async () => {
      this.state.priceWatches ||= [];
      const existing = this.state.priceWatches.find(item => item.url === cleanUrl);
      const timestamp = this.now().toISOString();
      if (existing) {
        existing.title = cleanTitle;
        existing.store = storeName;
        existing.targetPriceDkk = target;
        existing.checkIntervalMinutes = interval;
        existing.updatedAt = timestamp;
        await this.save();
        return { ...existing, updated: true };
      }
      if (this.state.priceWatches.length >= 50) {
        throw new Error('Der kan højst overvåges 50 produkter samtidig.');
      }
      const watch = {
        id: randomUUID(),
        url: cleanUrl,
        title: cleanTitle,
        store: storeName,
        targetPriceDkk: target,
        checkIntervalMinutes: interval,
        lastPriceDkk: null,
        lowestPriceDkk: null,
        lastAlertPriceDkk: null,
        lastCheckedAt: null,
        lastError: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      this.state.priceWatches.unshift(watch);
      await this.save();
      return { ...watch, updated: false };
    });
  }

  async remove(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('Angiv ID på prisovervågningen.');
    return this.transact(['priceWatches'], async () => {
      this.state.priceWatches ||= [];
      const idx = this.state.priceWatches.findIndex(item => item.id === cleanId);
      if (idx === -1) throw new Error('Prisovervågningen blev ikke fundet.');
      const [removed] = this.state.priceWatches.splice(idx, 1);
      await this.save();
      return { removed };
    });
  }

  async tick({ force = false } = {}) {
    if (this.busy) return [];
    if (this.control?.isStopped?.()) return [];
    const watches = this.list();
    if (!watches.length) return [];

    this.busy = true;
    const alerts = [];
    try {
      const currentTime = this.now();
      const scope = this.control?.current?.();
      for (const watch of watches) {
        if (this.control?.isStopped?.()) break;
        if (!force && watch.lastCheckedAt) {
          const elapsedMin = (currentTime.getTime() - Date.parse(watch.lastCheckedAt)) / 60_000;
          if (Number.isFinite(elapsedMin) && elapsedMin < (watch.checkIntervalMinutes || 180)) {
            continue;
          }
        }
        const currentWatch = () => {
          if (this.control?.isStopped?.()) return null;
          try { this.control?.assertAllowed?.(scope); } catch { return null; }
          return (this.state.priceWatches || []).find(item =>
            item.id === watch.id && item.url === watch.url && item.updatedAt === watch.updatedAt &&
            item.targetPriceDkk === watch.targetPriceDkk && item.store === watch.store &&
            item.title === watch.title && item.checkIntervalMinutes === watch.checkIntervalMinutes);
        };
        if (!currentWatch()) continue;
        let recorded = false;
        try {
          const result = await this.checker({
            url: watch.url,
            storeName: watch.store,
            targetPriceDkk: watch.targetPriceDkk,
            previousPriceDkk: watch.lastPriceDkk,
          });
          const observedPrice = Number.isFinite(result.priceDkk) && result.priceDkk > 0 ? result.priceDkk : null;
          const hitTarget = watch.targetPriceDkk !== null && observedPrice !== null && observedPrice <= watch.targetPriceDkk;
          const dropped = Boolean(result.dropped);
          const alreadyAlertedSamePrice = observedPrice !== null && watch.lastAlertPriceDkk !== null && observedPrice >= watch.lastAlertPriceDkk;
          const shouldAlert = observedPrice !== null && (dropped || hitTarget) && !alreadyAlertedSamePrice;

          await this.transact(['priceWatches'], async () => {
            const live = currentWatch();
            if (!live) return;
            live.lastCheckedAt = currentTime.toISOString();
            live.lastError = null;
            live.lastObservationStatus = observedPrice === null ? 'unavailable' : 'ok';
            if (observedPrice !== null) {
              live.lastObservedAt = live.lastCheckedAt;
              live.lastPriceDkk = observedPrice;
              live.lowestPriceDkk = live.lowestPriceDkk === null ? observedPrice : Math.min(live.lowestPriceDkk, observedPrice);
            }
            if (shouldAlert) {
              live.lastAlertPriceDkk = observedPrice;
            }
            await this.save();
            recorded = true;
          });

          if (recorded && shouldAlert && currentWatch()) {
            const reason = hitTarget
              ? `under målpris (${watch.targetPriceDkk} kr.)`
              : `faldt fra ${watch.lastPriceDkk} kr.`;
            const title = `ASTINUS · Prisfald: ${watch.title}`;
            const text = `${watch.title} (${watch.store}) koster nu ${observedPrice} kr. (${reason}).\n${watch.url}`;
            await this.notify(title, text);
            alerts.push({ watchId: watch.id, title: watch.title, priceDkk: observedPrice, reason });
          }
        } catch (error) {
          await this.transact(['priceWatches'], async () => {
            const live = currentWatch();
            if (!live) return;
            live.lastCheckedAt = currentTime.toISOString();
            live.lastObservationStatus = 'failed';
            live.lastError = String(error?.message || 'Kunne ikke læse pris.').slice(0, 180);
            await this.save();
          });
        }
      }
      return alerts;
    } finally {
      this.busy = false;
    }
  }
}

export async function fetchHomeNetworkHealthReport(lanAgentClient, buildReport = buildHomeNetworkHealth) {
  const lanStatus = lanAgentClient?.status?.() || { configured: false };
  if (!lanStatus.configured) {
    return buildReport({ configured: false });
  }
  const [lanHealth, pihole, securityAlerts, homeState] = await Promise.all([
    lanAgentClient.health().catch(() => null),
    lanAgentClient.piholeSummary().catch(() => null),
    lanAgentClient.securityAlerts().catch(() => null),
    lanAgentClient.homeState().catch(() => null),
  ]);
  return buildReport({ configured: true, lanHealth, pihole, securityAlerts, homeState });
}

function allIndicators(report) {
  return [...(report?.network?.indicators || []), ...(report?.home?.indicators || [])];
}

export class HomeHealthMonitor {
  constructor({
    state,
    save,
    transact,
    lanAgentClient,
    notify = async () => {},
    control = null,
    buildReport = buildHomeNetworkHealth,
    now = () => new Date(),
  }) {
    this.state = state;
    this.save = save;
    this.transact = transact;
    this.lanAgentClient = lanAgentClient;
    this.notify = notify;
    this.control = control;
    this.buildReport = buildReport;
    this.now = now;
    this.busy = false;
  }

  async tick() {
    if (this.busy) return [];
    if (this.control?.isStopped?.()) return [];
    if (!this.lanAgentClient?.status?.().configured) return [];

    this.busy = true;
    const notifications = [];
    try {
      let presence;
      const report = await fetchHomeNetworkHealthReport(this.lanAgentClient, input => {
        presence = householdSnapshot(input.homeState, process.env.ASTINUS_PRESENCE_MEMBERS, this.now());
        return this.buildReport(input);
      });

      const previous = { ...(this.state.homeHealthAlerts || {}) };
      const nextMap = { ...previous };
      const newlyRed = [];
      const recovered = [];

      for (const indicator of allIndicators(report)) {
        const key = indicator.id || indicator.label;
        const prevStatus = previous[key]?.status || 'green';
        if (indicator.status === 'red' && prevStatus !== 'red') {
          newlyRed.push(indicator);
        } else if (indicator.status === 'green' && prevStatus === 'red') {
          recovered.push(indicator);
        }
        nextMap[key] = {
          status: indicator.status,
          detail: indicator.detail || indicator.value || '',
          updatedAt: this.now().toISOString(),
        };
      }

      await this.transact(presence ? ['homeHealthAlerts', 'homePresence'] : ['homeHealthAlerts'], async () => {
        if (presence && !this.control?.isStopped?.()) this.state.homePresence = presence;
        this.state.homeHealthAlerts = nextMap;
        await this.save();
      });

      if (newlyRed.length) {
        const lines = newlyRed.map(ind => `• [RØD] ${ind.label}: ${ind.detail || ind.value || 'Kritisk tilstand'}`);
        const title = `ASTINUS · Hjem & Netværk alarm (${newlyRed.length})`;
        const text = lines.join('\n').slice(0, 1800);
        await this.notify(title, text);
        notifications.push({ kind: 'red', count: newlyRed.length, indicators: newlyRed.map(i => i.id) });
      }
      if (recovered.length) {
        const lines = recovered.map(ind => `• [GRØN] ${ind.label}: ${ind.detail || ind.value || 'Normal'}`);
        const title = `ASTINUS · Hjem & Netværk gendannet (${recovered.length})`;
        const text = lines.join('\n').slice(0, 1800);
        await this.notify(title, text);
        notifications.push({ kind: 'recovered', count: recovered.length, indicators: recovered.map(i => i.id) });
      }
      return notifications;
    } finally {
      this.busy = false;
    }
  }
}

export function createDailyBriefingExtras({
  lanAgentClient,
  rejseplanenClient,
  priceWatchService,
  now = () => new Date(),
  energyWeatherClient = null,
  receiptVault = null,
  topicBriefings = null,
  subscriptionTracker = null,
  emailTriage = null,
  emailAssistant = null,
  googleCalendar = null,
  pulseEngine = null,
  buildReport = buildHomeNetworkHealth,
}) {
  return async function buildExtras(kind) {
    if (kind !== 'daily') return [];
    const extras = [];

    if (energyWeatherClient?.status?.().configured) {
      try {
        const snapshot = await energyWeatherClient.getSnapshot();
        if (snapshot.weather?.available) {
          const cur = snapshot.weather.current;
          const n24 = snapshot.weather.next24h;
          const tempStr = cur ? `${cur.temperatureC} °C (${cur.condition})` : '';
          const rangeStr = n24 ? ` · ${n24.minTempC}–${n24.maxTempC} °C` : '';
          extras.push({
            priority: snapshot.weather.next24h?.totalPrecipMm >= 3 || snapshot.weather.next24h?.maxWindMs >= 12 ? 'high' : 'normal',
            title: 'Vejr (DMI HARMONIE)',
            detail: `${tempStr}${rangeStr}. ${snapshot.weather.commuteAdvice}`.trim(),
            source: { kind: 'weather', model: 'DMI' },
          });
        }
        if (snapshot.spotPrices?.available) {
          const sp = snapshot.spotPrices;
          const cheap = sp.cheapestWindow
            ? `Billigste ${sp.cheapestWindow.hours}t: kl. ${sp.cheapestWindow.startHourDK.slice(11, 16)} (${sp.cheapestWindow.avgDkkPerKwh} kr/kWh)`
            : '';
          extras.push({
            priority: sp.level === 'red' ? 'high' : 'normal',
            title: `Elpris ${sp.area} (${sp.current.priceDkkPerKwh} kr/kWh)`,
            detail: [cheap, sp.peak ? `Top: ${sp.peak.priceDkkPerKwh} kr/kWh kl. ${sp.peak.hourDK.slice(11, 16)}` : ''].filter(Boolean).join(' · '),
            source: { kind: 'energy', area: sp.area },
          });
        }
      } catch {
        // Never block daily briefing on external weather/energy API failures.
      }
    }

    if (rejseplanenClient?.status?.().configured) {
      try {
        const transit = await rejseplanenClient.nextNear({ maxDepartures: 3 });
        if (transit.departures?.length) {
          const stopName = transit.stops?.[0]?.name || rejseplanenClient.status().defaultStopQuery || 'Nærmeste stop';
          const summary = transit.departures
            .slice(0, 3)
            .map(dep => {
              const delay = dep.cancelled ? ' (AFLYST)' : dep.delayMinutes > 0 ? ` (+${dep.delayMinutes}m)` : '';
              return `${dep.line} mod ${dep.direction} kl. ${dep.effectiveTime}${delay}`;
            })
            .join(' · ');
          extras.push({
            priority: transit.departures.some(d => d.cancelled || d.delayMinutes >= 5) ? 'high' : 'normal',
            title: `Næste afgange (${stopName})`,
            detail: summary,
            source: { kind: 'transit', stop: stopName },
          });
        }
      } catch {
        // Never block daily briefing on external transit API failures.
      }
    }

    if (lanAgentClient?.status?.().configured) {
      try {
        const report = await fetchHomeNetworkHealthReport(lanAgentClient, buildReport);
        const flagged = allIndicators(report).filter(i => i.status === 'red' || i.status === 'yellow');
        extras.push({
          priority: report.overall === 'red' ? 'high' : 'normal',
          title: `Hjem & Netværk (${String(report.overall || 'green').toUpperCase()})`,
          detail: flagged.length
            ? flagged.slice(0, 3).map(i => `${i.label}: ${i.detail || i.value}`).join(' · ')
            : 'Alle indikatorer (sensorer, Pi-hole, netværk) er grønne.',
          source: { kind: 'home-health', overall: report.overall },
        });
      } catch {
        // Never block daily briefing if Pi LAN agent is unreachable.
      }
    }

    const watches = priceWatchService?.list?.() || [];
    if (watches.length) {
      const nowMs = now().getTime();
      const belowTarget = watches.filter(w => currentTargetPrice(w, nowMs));
      if (belowTarget.length) {
        extras.push({
          priority: 'high',
          title: `Prisovervågning (${belowTarget.length} under målpris)`,
          detail: belowTarget.slice(0, 3).map(w => `${w.title}: ${w.lastPriceDkk} kr.`).join(' · '),
          source: { kind: 'price-watch', count: belowTarget.length },
        });
      }
    }

    const expiring = receiptVault?.expiringSoon?.({ warrantyDays: 30, returnDays: 7 }) || [];
    if (expiring.length) {
      const detail = expiring
        .slice(0, 3)
        .map(item => {
          const retNote = item.returnDaysRemaining !== null && item.returnDaysRemaining >= 0 && item.returnDaysRemaining <= 7
            ? `returret udløber om ${item.returnDaysRemaining}d`
            : `reklamation udløber om ${item.warrantyDaysRemaining}d`;
          return `${item.itemTitle} (${item.merchant}: ${retNote})`;
        })
        .join(' · ');
      extras.push({
        priority: 'high',
        title: `Kvitteringer & garanti (${expiring.length} udløber snart)`,
        detail,
        source: { kind: 'receipt-vault', count: expiring.length },
      });
    }

    const renewals = subscriptionTracker?.upcomingRenewals?.({ days: 14 }) || [];
    if (renewals.length) {
      const subSummary = subscriptionTracker.summary();
      const detail = renewals
        .slice(0, 3)
        .map(r => `${r.name}: ${r.amountDkk} kr. om ${r.daysUntilRenewal}d`)
        .join(' · ');
      extras.push({
        priority: 'high',
        title: `Abonnementer fornyes snart (${subSummary.totalMonthlyDkk} kr/md)`,
        detail,
        source: { kind: 'subscriptions', count: renewals.length },
      });
    }

    if (topicBriefings?.runDue) {
      try {
        const topicResults = await topicBriefings.runDue({ kind });
        for (const item of topicResults.slice(0, 3)) {
          extras.push({
            priority: 'normal',
            title: `Emnerapport: ${item.topic}`,
            detail: item.summary,
            source: { kind: 'topic-briefing', id: item.id },
          });
        }
      } catch {
        // Never block daily briefing on topic search failures.
      }
    }

    if (emailTriage?.status) {
      const triage = emailTriage.status();
      if (triage.parcels?.length) {
        const detail = triage.parcels
          .slice(0, 3)
          .map(p => `${p.carrier}${p.status === 'ready-for-pickup' ? ' (Klar til afhentning)' : ''}: ${p.subject.slice(0, 60)}`)
          .join(' · ');
        extras.push({
          priority: triage.parcels.some(p => p.status === 'ready-for-pickup') ? 'high' : 'normal',
          title: `Pakker (${triage.parcels.length})`,
          detail,
          source: { kind: 'email-parcels', count: triage.parcels.length },
        });
      }
      if (triage.bills?.length) {
        const detail = triage.bills
          .slice(0, 3)
          .map(b => `${b.subject.slice(0, 50)}${b.amountDkk ? ` (${b.amountDkk} kr.)` : ''} · forfald ${b.dueDate}`)
          .join(' · ');
        extras.push({
          priority: 'high',
          title: `Regninger fra indbakke (${triage.bills.length})`,
          detail,
          source: { kind: 'email-bills', count: triage.bills.length },
        });
      }
    }

    if (emailAssistant?.status) {
      const es = emailAssistant.status();
      const pendingBatches = (es.sortBatches || []).filter(b => b.status === 'pending' && !b.expired);
      const pendingDrafts = (es.drafts || []).filter(d => d.status === 'pending' && !d.expired);
      if (pendingBatches.length || pendingDrafts.length) {
        const parts = [];
        if (pendingBatches.length) {
          const totalMoves = pendingBatches.reduce((sum, b) => sum + (b.moves?.length || 0), 0);
          parts.push(`${pendingBatches.length} batch-sortering(er) (${totalMoves} mails)`);
        }
        if (pendingDrafts.length) {
          parts.push(`${pendingDrafts.length} mailudkast afventer godkendelse`);
        }
        extras.push({
          priority: 'high',
          title: 'E-mail-godkendelser afventer',
          detail: parts.join(' · '),
          source: { kind: 'email-assistant', batches: pendingBatches.length, drafts: pendingDrafts.length },
        });
      }
    }

    if (googleCalendar?.listProposals) {
      const pendingCal = (googleCalendar.listProposals() || []).filter(p => p.status === 'pending' && !p.expired);
      if (pendingCal.length) {
        const detail = pendingCal
          .slice(0, 3)
          .map(p => `${p.summary} (${String(p.start || '').slice(0, 16).replace('T', ' ')})`)
          .join(' · ');
        extras.push({
          priority: 'high',
          title: `Kalenderforslag afventer (${pendingCal.length})`,
          detail,
          source: { kind: 'calendar-proposals', count: pendingCal.length },
        });
      }
    }

    if (pulseEngine?.snapshot) {
      const snap = pulseEngine.snapshot();
      const openLoops = (snap.items || []).filter(item => item.status === 'active');
      if (openLoops.length) {
        const detail = openLoops
          .slice(0, 3)
          .map(item => `${item.title}${item.priority === 'high' ? ' (høj)' : ''}`)
          .join(' · ');
        extras.push({
          priority: openLoops.some(item => item.priority === 'high') ? 'high' : 'normal',
          title: `ASTINUS Pulse · Åbne tråde (${openLoops.length})`,
          detail,
          source: { kind: 'pulse', count: openLoops.length },
        });
      }
    }

    return extras;
  };
}
