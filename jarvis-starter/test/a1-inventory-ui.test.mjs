import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const foodJs = await readFile(join(root, 'public', 'view-food.js'), 'utf8');

function loadInventoryHelpers() {
  const sandbox = { URL, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(foodJs, sandbox);
  return sandbox.JarvisInventory;
}

test('JarvisInventory: distinguishes unconfigured vs empty and computes add/edit/remove diffs', () => {
  const inv = loadInventoryHelpers();

  const unconfigured = { configured: false, revision: 1, items: [] };
  assert.equal(inv.computeDiff(unconfigured, []).hasChanges, false);
  const configEmpty = inv.computeDiff(unconfigured, [], { configureEmpty: true });
  assert.equal(configEmpty.hasChanges, true);
  assert.equal(configEmpty.configuresEmpty, true);
  assert.deepEqual(Array.from(configEmpty.payloadItems), []);

  const configuredEmpty = { configured: true, revision: 2, items: [] };
  assert.equal(inv.computeDiff(configuredEmpty, [], { configureEmpty: true }).hasChanges, false);

  const server = {
    configured: true,
    revision: 3,
    items: [
      { name: 'ris', quantity: 500, unit: 'g', expiresAt: '2027-06-01', lastConfirmedAt: '2026-12-22T09:00:00Z' },
      { name: 'mælk', quantity: 1000, unit: 'ml', expiresAt: '2020-01-01', lastConfirmedAt: '2026-12-22T09:00:00Z' },
    ],
  };
  const draft = [
    { name: 'ris', quantity: 0.75, unit: 'kg', expiresAt: '2027-06-01' },
    { name: 'havregryn', quantity: 300, unit: 'g', expiresAt: '' },
  ];
  const diff = inv.computeDiff(server, draft);
  assert.equal(diff.validationErrors.length, 0);
  assert.equal(diff.hasChanges, true);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0].name, 'havregryn');
  assert.equal(diff.updated.length, 1);
  assert.equal(diff.updated[0].before.quantity, 500);
  assert.equal(diff.updated[0].after.quantity, 750);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.removed[0].name, 'mælk');
});

test('JarvisInventory: validates units, dates, duplicates, and expiry comparison', () => {
  const inv = loadInventoryHelpers();

  assert.equal(inv.isExpiredDate('2020-01-01', '2026-12-22'), true);
  assert.equal(inv.isExpiredDate('2026-12-22', '2026-12-22'), false);
  assert.equal(inv.isExpiredDate(null, '2026-12-22'), false);

  const dupDiff = inv.computeDiff({ configured: true, revision: 1, items: [] }, [
    { name: 'ris', quantity: 500, unit: 'g', expiresAt: '' },
    { name: 'rice', quantity: 1, unit: 'kg', expiresAt: '' },
  ]);
  assert.equal(dupDiff.validationErrors.length, 1);
  assert.match(dupDiff.validationErrors[0], /Dublet/);

  const badUnit = inv.validateDraftItem({ name: 'smør', quantity: 1, unit: 'spand', expiresAt: '' }, 0);
  assert.match(badUnit.error, /understøttet enhed/);
});
