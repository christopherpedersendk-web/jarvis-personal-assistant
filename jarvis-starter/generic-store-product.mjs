import { createHash } from 'node:crypto';
import { storeUrl, STORES } from './commerce.mjs';
import { ALLOWED_CURRENCIES } from './commerce-stores.mjs';

function decodeEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseMinorPrice(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || raw > 1_000_000) {
      throw new Error('Ugyldig eller usikker pris i produktdata.');
    }
    return Math.round(raw * 100);
  }
  if (typeof raw !== 'string') throw new Error('Pris mangler i produktdata.');
  const cleaned = raw.trim().replace(/\s+/g, '');
  // Handle European "1.299,00" or "57,00" vs. standard "57.00"
  let normalized = cleaned;
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(cleaned)) {
    normalized = cleaned.replaceAll('.', '').replace(',', '.');
  } else if (/^\d+,\d{1,2}$/.test(cleaned)) {
    normalized = cleaned.replace(',', '.');
  }
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(normalized)) {
    throw new Error('Ugyldig eller usikker pris i produktdata.');
  }
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw new Error('Prisen overstiger sikker grænse.');
  }
  return Math.round(value * 100);
}

function flattenJsonLd(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) flattenJsonLd(item, out);
    return out;
  }
  out.push(node);
  if (Array.isArray(node['@graph'])) {
    for (const item of node['@graph']) flattenJsonLd(item, out);
  }
  return out;
}

function isProductNode(node) {
  const type = node?.['@type'];
  if (typeof type === 'string') return type === 'Product';
  if (Array.isArray(type)) return type.includes('Product');
  return false;
}

function extractMeta(html, property) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
    'i'
  );
  const match = html.match(pattern);
  return match ? decodeEntities(match[1] || match[2] || '') : '';
}

/**
 * Extract observed public product data from any registered webshop's HTML.
 * Uses JSON-LD schema.org/Product first, falling back to OpenGraph product tags.
 * Never invents destination freight, final totals, or stock guarantees.
 */
export function parseGenericStoreProduct(html, url, storeId, { stores = STORES, now = () => Date.now() } = {}) {
  const verifiedUrl = storeUrl(url, storeId, stores);
  const store = stores[storeId];
  if (typeof html !== 'string' || !html.trim() || html.length > 5_000_000) {
    throw new Error('Ugyldig eller tom produktside.');
  }

  const products = [];
  const scriptRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      for (const node of flattenJsonLd(parsed)) {
        if (isProductNode(node)) products.push(node);
      }
    } catch {
      // Ignore malformed unrelated JSON-LD blocks.
    }
  }

  let title = '';
  let sku = null;
  let unitPriceMinor = null;
  let currency = null;
  let seller = store.label || storeId;

  if (products.length > 1) {
    throw new Error('Produktsiden indeholder flertydige produktdata; vælg en konkret vare.');
  }

  if (products.length === 1) {
    const product = products[0];
    title = decodeEntities(product.name || '');
    sku = product.sku !== undefined && product.sku !== null ? String(product.sku).trim().slice(0, 80) : null;
    const rawOffers = Array.isArray(product.offers) ? product.offers : product.offers ? [product.offers] : [];
    const offers = rawOffers.filter(o => o && typeof o === 'object');
    if (offers.length > 1) {
      const prices = new Set(offers.map(o => String(o.price ?? o.lowPrice ?? '')));
      if (prices.size > 1) {
        throw new Error('Produktsiden indeholder flere forskellige priser; gennemgå varianten manuelt.');
      }
    }
    const offer = offers[0];
    if (offer) {
      const rawPrice = offer.price ?? offer.lowPrice;
      if (rawPrice !== undefined && rawPrice !== null && rawPrice !== '') {
        unitPriceMinor = parseMinorPrice(rawPrice);
      }
      if (typeof offer.priceCurrency === 'string') {
        const code = offer.priceCurrency.trim().toUpperCase();
        if (ALLOWED_CURRENCIES.includes(code)) currency = code;
      }
      if (typeof offer.seller?.name === 'string' && offer.seller.name.trim()) {
        seller = decodeEntities(offer.seller.name).slice(0, 120);
      }
    }
  }

  // Fallback to OpenGraph / product meta tags when JSON-LD is absent or partial.
  if (!title) {
    title = extractMeta(html, 'og:title');
  }
  if (unitPriceMinor === null) {
    const ogPrice = extractMeta(html, 'product:price:amount') || extractMeta(html, 'og:price:amount');
    if (ogPrice) unitPriceMinor = parseMinorPrice(ogPrice);
  }
  if (!currency) {
    const ogCurrency = (extractMeta(html, 'product:price:currency') || extractMeta(html, 'og:price:currency')).toUpperCase();
    if (ALLOWED_CURRENCIES.includes(ogCurrency)) currency = ogCurrency;
  }

  if (!title || unitPriceMinor === null || !currency) {
    throw new Error('Kunne ikke udtrække entydig titel, pris og valuta fra produktsiden.');
  }
  if (Array.isArray(store.currencies) && store.currencies.length && !store.currencies.includes(currency)) {
    throw new Error(`Valutaen ${currency} matcher ikke butikkens understøttede valutaer (${store.currencies.join(', ')}).`);
  }

  return {
    store: storeId,
    url: verifiedUrl,
    sku,
    title: title.slice(0, 160),
    seller: seller.slice(0, 160),
    unitPriceMinor,
    currency,
    shippingMinor: null,
    totalMinor: null,
    deliveryToPostalCode: null,
    observedAt: new Date(now()).toISOString(),
    sourceHash: createHash('sha256').update(html).digest('hex'),
    authority: 'none',
  };
}
