const PRIVATE_HOST_PATTERN = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|172\.(?:1[6-9]|2\d|3[01])\.)/i;

function validatePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Angiv en gyldig produkt-URL til gavekandidaten.');
  }
  if (parsed.protocol !== 'https:') throw new Error('Gavekandidater kræver en offentlig HTTPS-URL.');
  if (PRIVATE_HOST_PATTERN.test(parsed.hostname)) throw new Error('Lokale eller private adresser må ikke bruges som butikslink.');
  return parsed.toString();
}

export class GiftShopperService {
  constructor({ organizer, priceWatchService = null, secretary = null }) {
    this.organizer = organizer;
    this.priceWatchService = priceWatchService;
    this.secretary = secretary;
  }

  #giftCollections() {
    const all = this.organizer?.list?.() || [];
    return all.filter(c => c.type === 'gifts');
  }

  plan({ days = 60 } = {}) {
    const horizon = Math.max(1, Math.min(365, Math.round(Number(days) || 60)));
    const upcoming = (this.organizer?.upcoming?.(horizon) || []).map(item => ({
      itemId: item.itemId,
      collectionId: item.collectionId,
      collectionTitle: item.collectionTitle,
      title: item.title,
      date: item.date,
      daysUntil: item.daysUntil,
    }));

    const giftIdeas = this.#giftCollections().flatMap(col =>
      (col.items || [])
        .filter(item => !item.done)
        .map(item => ({
          collectionId: col.id,
          collectionTitle: col.title,
          itemId: item.id,
          text: item.text,
          notes: item.notes || '',
          date: item.date || null,
        }))
    );

    const activeWatches = (this.priceWatchService?.list?.() || []).map(watch => ({
      id: watch.id,
      title: watch.title,
      store: watch.store,
      url: watch.url,
      targetPriceDkk: watch.targetPriceDkk,
      lastPriceDkk: watch.lastPriceDkk,
    }));

    return {
      horizonDays: horizon,
      upcomingOccasions: upcoming,
      giftIdeas,
      activeWatches,
      paymentBoundary: 'stops-before-payment',
    };
  }

  async preparePurchase({
    recipient,
    occasion = '',
    title,
    url,
    budgetDkk = null,
    store = '',
    watchPrice = true,
  }) {
    const cleanRecipient = String(recipient || '').trim().slice(0, 80);
    const cleanTitle = String(title || '').trim().slice(0, 140);
    const cleanOccasion = String(occasion || '').trim().slice(0, 80);
    if (!cleanRecipient) throw new Error('Angiv modtager til gaven.');
    if (!cleanTitle) throw new Error('Angiv produktnavn til gaven.');
    const cleanUrl = validatePublicUrl(url);
    const budget = budgetDkk === null || budgetDkk === undefined || budgetDkk === ''
      ? null
      : Number(budgetDkk);
    if (budget !== null && (!Number.isFinite(budget) || budget <= 0)) {
      throw new Error('Budget skal være et positivt beløb i DKK.');
    }

    // 1. Ensure a 'gifts' collection exists and save the gift candidate there
    let giftCollection = this.#giftCollections()[0];
    if (!giftCollection) {
      giftCollection = await this.organizer.create({ title: 'Gaveidéer', type: 'gifts' });
    }
    const label = `${cleanRecipient}: ${cleanTitle}${cleanOccasion ? ` (${cleanOccasion})` : ''}`;
    const noteParts = [
      budget ? `Budget: ${budget} kr.` : '',
      `Link: ${cleanUrl}`,
    ].filter(Boolean);
    const savedItem = await this.organizer.addItem(giftCollection.id, {
      text: label.slice(0, 180),
      notes: noteParts.join(' · ').slice(0, 400),
    });

    // 2. Optionally register a price watch so JARVIS alerts on price drops
    let watch = null;
    if (watchPrice && this.priceWatchService) {
      watch = await this.priceWatchService.add({
        url: cleanUrl,
        title: `${cleanRecipient} – ${cleanTitle}`.slice(0, 140),
        targetPriceDkk: budget,
        store,
      });
    }

    // 3. Prepare an explicit owner-approval purchase handoff (never executes payment)
    let approval = null;
    if (this.secretary?.proposeAction) {
      approval = await this.secretary.proposeAction({
        kind: 'purchase',
        title: `Gave til ${cleanRecipient}: ${cleanTitle}`.slice(0, 140),
        description: [
          cleanOccasion ? `Anledning: ${cleanOccasion}.` : '',
          budget ? `Budget: ${budget} kr.` : '',
          'Klar til gennemgang og manuel betaling af ejeren. JARVIS gennemfører aldrig betaling automatisk.',
        ].filter(Boolean).join(' '),
        url: cleanUrl,
      });
    }

    return {
      savedItem,
      collectionId: giftCollection.id,
      watch,
      approval,
      handoffUrl: cleanUrl,
      paymentBoundary: 'stops-before-payment',
    };
  }
}
