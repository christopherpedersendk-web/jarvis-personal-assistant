import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGenericStoreProduct } from '../generic-store-product.mjs';
import { createStoreRegistry } from '../commerce-stores.mjs';

test('parses JSON-LD Product across any registered webshop without inventing freight or totals', () => {
  const html = `
    <html><head>
      <script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Product',
        sku: 'ELG-9001',
        name: 'Sony WH-1000XM5 Hovedtelefoner',
        offers: {
          '@type': 'Offer',
          price: '2.299,00',
          priceCurrency: 'DKK',
          seller: { name: 'Elgiganten' },
        },
      })}</script>
    </head><body></body></html>`;
  const result = parseGenericStoreProduct(
    html,
    'https://www.elgiganten.dk/product/tv-lyd-smart-home/hovedtelefoner/ELG-9001',
    'elgiganten',
    { now: () => Date.parse('2026-12-02T10:00:00Z') }
  );
  assert.equal(result.store, 'elgiganten');
  assert.equal(result.sku, 'ELG-9001');
  assert.equal(result.title, 'Sony WH-1000XM5 Hovedtelefoner');
  assert.equal(result.seller, 'Elgiganten');
  assert.equal(result.unitPriceMinor, 229900);
  assert.equal(result.currency, 'DKK');
  assert.equal(result.shippingMinor, null);
  assert.equal(result.totalMinor, null);
  assert.equal(result.authority, 'none');
  assert.match(result.sourceHash, /^[a-f0-9]{64}$/);
});

test('falls back to OpenGraph product tags for custom registered webshops', () => {
  const stores = createStoreRegistry({
    coolshop: { label: 'Coolshop', origin: 'https://www.coolshop.dk', currencies: ['DKK'], methods: ['manual'] },
  });
  const html = `
    <html><head>
      <meta property="og:title" content="Anker USB-C Kabel 2m" />
      <meta property="product:price:amount" content="129.00" />
      <meta property="product:price:currency" content="DKK" />
    </head></html>`;
  const result = parseGenericStoreProduct(html, 'https://www.coolshop.dk/produkt/anker/123/', 'coolshop', { stores });
  assert.equal(result.title, 'Anker USB-C Kabel 2m');
  assert.equal(result.unitPriceMinor, 12900);
  assert.equal(result.seller, 'Coolshop');
});

test('rejects cross-origin URLs, ambiguous multi-product pages, and unsupported currencies', () => {
  const productA = `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'A', offers: { price: '10.00', priceCurrency: 'DKK' } })}</script>`;
  const productB = `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'B', offers: { price: '20.00', priceCurrency: 'DKK' } })}</script>`;
  assert.throws(() => parseGenericStoreProduct(productA, 'https://evil.example/a', 'elgiganten'));
  assert.throws(() => parseGenericStoreProduct(productA + productB, 'https://www.elgiganten.dk/a', 'elgiganten'), /flertydige/);
  const eurHtml = `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: 'A', offers: { price: '10.00', priceCurrency: 'EUR' } })}</script>`;
  assert.throws(() => parseGenericStoreProduct(eurHtml, 'https://www.elgiganten.dk/a', 'elgiganten'), /Valutaen/);
});
