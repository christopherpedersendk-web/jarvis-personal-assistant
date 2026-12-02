import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStorePrice } from '../price-monitor.mjs';

const URL_ELG = 'https://www.elgiganten.dk/product/tv-lyd/sony-wh-1000xm5/ELG-1';

const htmlWithPrice = price => `
  <html><head>
    <script type="application/ld+json">${JSON.stringify({
      '@type': 'Product',
      sku: 'ELG-1',
      name: 'Sony WH-1000XM5',
      offers: { price, priceCurrency: 'DKK', seller: { name: 'Elgiganten' } },
    })}</script>
  </head></html>`;

test('tracks baseline, unchanged price, price drop, and target price threshold deterministically', () => {
  const first = checkStorePrice({
    url: URL_ELG,
    storeId: 'elgiganten',
    html: htmlWithPrice('2.299,00'),
    targetPriceMinor: 199900,
  });
  assert.equal(first.observation.status, 'unknown');
  assert.equal(first.price.currentPriceMinor, 229900);
  assert.equal(first.price.targetReached, false);

  const same = checkStorePrice({
    url: URL_ELG,
    storeId: 'elgiganten',
    html: htmlWithPrice('2.299,00'),
    previousObservation: first.observation,
    targetPriceMinor: 199900,
  });
  assert.equal(same.observation.status, 'unchanged');
  assert.equal(same.price.direction, 'unchanged');
  assert.equal(same.price.deltaMinor, 0);

  const dropped = checkStorePrice({
    url: URL_ELG,
    storeId: 'elgiganten',
    html: htmlWithPrice('1.899,00'),
    previousObservation: same.observation,
    targetPriceMinor: 199900,
  });
  assert.equal(dropped.observation.status, 'changed');
  assert.equal(dropped.price.direction, 'down');
  assert.equal(dropped.price.deltaMinor, -40000);
  assert.equal(dropped.price.targetReached, true);
  assert.match(dropped.summary, /Prisfald/);
  assert.match(dropped.summary, /Målpris/);
  assert.equal(dropped.observation.shippingMinor, null);
  assert.equal(dropped.observation.totalMinor, null);
});

test('fails closed to unknown when page is unreadable or source URL changes', () => {
  const baseline = checkStorePrice({
    url: URL_ELG,
    storeId: 'elgiganten',
    html: htmlWithPrice('2.299,00'),
  });

  const broken = checkStorePrice({
    url: URL_ELG,
    storeId: 'elgiganten',
    html: '<html><body>Ingen prisdata</body></html>',
    previousObservation: baseline.observation,
    targetPriceMinor: 199900,
  });
  assert.equal(broken.observation.status, 'unknown');
  assert.equal(broken.price.targetReached, false);
  assert.equal(broken.price.currentPriceMinor, null);

  const differentUrl = checkStorePrice({
    url: 'https://www.elgiganten.dk/product/tv-lyd/sony-wh-1000xm5/ELG-2',
    storeId: 'elgiganten',
    html: htmlWithPrice('1.799,00'),
    previousObservation: baseline.observation,
  });
  assert.equal(differentUrl.observation.status, 'unknown');
  assert.equal(differentUrl.price.direction, 'unknown');
});
