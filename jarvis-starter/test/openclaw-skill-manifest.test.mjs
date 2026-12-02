import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPENCLAW_SKILL_MANIFEST,
  FORBIDDEN_OPENCLAW_TOOLS,
  listOpenClawDelegationSkills,
  validateOpenClawDelegation,
} from '../openclaw-skill-manifest.mjs';

test('validates reviewed OpenClaw skill delegations and enforces closed schemas', () => {
  assert.ok(listOpenClawDelegationSkills().length >= 7);
  const search = validateOpenClawDelegation({
    skillId: 'openclaw-security-briefing',
    tool: 'web_search',
    args: { query: 'CVE Node.js 2026', count: 5 },
  });
  assert.equal(search.dataBoundary, 'public-only');
  assert.equal(search.writePolicy, 'read-only');
  assert.equal(search.args.query, 'CVE Node.js 2026');

  const productRead = validateOpenClawDelegation({
    skillId: 'openclaw-price-compare',
    tool: 'contained_product_read',
    args: { store: 'elgiganten', url: 'https://www.elgiganten.dk/product/123' },
  });
  assert.equal(productRead.tool, 'contained_product_read');
  assert.equal(productRead.args.store, 'elgiganten');
});

test('rejects unknown skills, forbidden tools, unauthorized tool escalations, local URLs, and secrets', () => {
  assert.throws(() => validateOpenClawDelegation({ skillId: 'marketplace-random', tool: 'web_search', args: { query: 'test' } }));
  for (const tool of FORBIDDEN_OPENCLAW_TOOLS) {
    assert.throws(() => validateOpenClawDelegation({ skillId: 'openclaw-product', tool, args: {} }), /forbudt/);
  }
  assert.throws(
    () => validateOpenClawDelegation({
      skillId: 'openclaw-briefing',
      tool: 'contained_product_read',
      args: { store: 'proshop', url: 'https://www.proshop.dk/1' },
    }),
    /ikke tilladelse/
  );
  assert.throws(
    () => validateOpenClawDelegation({
      skillId: 'openclaw-price-compare',
      tool: 'contained_product_read',
      args: { store: 'proshop', url: 'https://127.0.0.1/secret' },
    }),
    /offentlige HTTPS/
  );
  assert.throws(
    () => validateOpenClawDelegation({
      skillId: 'openclaw-product',
      tool: 'web_search',
      args: { query: 'sk-1234567890abcdefghijklmnop' },
    })
  );
  assert.equal(OPENCLAW_SKILL_MANIFEST['openclaw-price-compare'].writePolicy, 'read-only');
});
