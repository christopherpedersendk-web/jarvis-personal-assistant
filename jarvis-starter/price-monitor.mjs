import { parseGenericStoreProduct } from './generic-store-product.mjs';
import { reviewMonitorAnswer } from './monitor-observation.mjs';
import { STORES } from './commerce.mjs';

function formatMinor(minor, currency) {
  return `${(minor / 100).toFixed(2).replace('.', ',')} ${currency}`;
}

/**
 * Deterministically compare a structured store product observation against a
 * previous observation and optional target price threshold.
 * Preserves monitor-observation.mjs exact-source/basis invariants and never
 * invents destination freight, final totals, or stock availability.
 */
export function evaluatePriceObservation(product, previousObservation = null, { targetPriceMinor = null } = {}) {
  if (
    targetPriceMinor !== null &&
    (!Number.isSafeInteger(targetPriceMinor) || targetPriceMinor < 0 || targetPriceMinor > 100_000_000)
  ) {
    throw new Error('Målprisen skal angives som et gyldigt beløb i mindste valutaenhed.');
  }

  const currentObservation = {
    subject: product.title,
    variant: product.sku || product.seller,
    unit: product.currency,
    value: product.unitPriceMinor,
    source: product.url,
  };

  const reviewed = reviewMonitorAnswer(
    JSON.stringify({
      summary: `${product.title} hos ${product.seller}: ${formatMinor(product.unitPriceMinor, product.currency)} (fragt ukendt).`,
      observation: currentObservation,
    }),
    previousObservation
  );

  const previousPriceMinor =
    reviewed.observation.status !== 'unknown' && typeof previousObservation?.value === 'number'
      ? previousObservation.value
      : null;
  const currentPriceMinor = product.unitPriceMinor;
  const deltaMinor = previousPriceMinor !== null ? currentPriceMinor - previousPriceMinor : null;
  const direction =
    deltaMinor === null ? 'unknown' : deltaMinor < 0 ? 'down' : deltaMinor > 0 ? 'up' : 'unchanged';
  const targetReached = targetPriceMinor !== null && currentPriceMinor <= targetPriceMinor;

  let summary = reviewed.summary;
  if (direction === 'down') {
    summary = `Prisfald på ${product.title} (${product.seller}): ${formatMinor(previousPriceMinor, product.currency)} → ${formatMinor(currentPriceMinor, product.currency)} (${formatMinor(deltaMinor, product.currency)}). Fragt ukendt.`;
  } else if (direction === 'up') {
    summary = `Prisstigning på ${product.title} (${product.seller}): ${formatMinor(previousPriceMinor, product.currency)} → ${formatMinor(currentPriceMinor, product.currency)} (+${formatMinor(deltaMinor, product.currency)}). Fragt ukendt.`;
  } else if (direction === 'unchanged') {
    summary = `Uændret pris på ${product.title} (${product.seller}): ${formatMinor(currentPriceMinor, product.currency)}. Fragt ukendt.`;
  }
  if (targetReached) {
    summary += ` Målpris (${formatMinor(targetPriceMinor, product.currency)}) er nået.`;
  }

  return {
    summary,
    observation: {
      ...reviewed.observation,
      observedAt: product.observedAt,
      sourceHash: product.sourceHash,
      store: product.store,
      seller: product.seller,
      shippingMinor: null,
      totalMinor: null,
    },
    price: {
      currency: product.currency,
      previousPriceMinor,
      currentPriceMinor,
      deltaMinor,
      direction,
      targetPriceMinor,
      targetReached,
    },
  };
}

/**
 * Parse a public webshop HTML snapshot and evaluate deterministic price changes.
 * Fails closed to status: 'unknown' if the page cannot be parsed unambiguously.
 */
export function checkStorePrice({
  url,
  storeId,
  html,
  previousObservation = null,
  targetPriceMinor = null,
  stores = STORES,
  now = () => Date.now(),
}) {
  try {
    const product = parseGenericStoreProduct(html, url, storeId, { stores, now });
    return evaluatePriceObservation(product, previousObservation, { targetPriceMinor });
  } catch (error) {
    return {
      summary: `Status er ukendt: Kunne ikke aflæse en entydig pris fra kilden (${error.message}).`,
      observation: {
        status: 'unknown',
        subject: previousObservation?.subject || 'Prisovervågning',
        value: null,
        source: 'Ikke verificeret',
      },
      price: {
        currency: null,
        previousPriceMinor: typeof previousObservation?.value === 'number' ? previousObservation.value : null,
        currentPriceMinor: null,
        deltaMinor: null,
        direction: 'unknown',
        targetPriceMinor,
        targetReached: false,
      },
    };
  }
}
