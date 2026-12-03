import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const document = {
  createElement: tag => new Element(tag),
  createTextNode: text => ({ textContent: String(text) }),
};
const ctx = vm.createContext({ document, URL, Date, Intl, setTimeout, clearTimeout });
vm.runInContext(apiSrc, ctx);
const { el, safeUrl, pill, formatTime } = ctx.JarvisApi;

test('JarvisApi.safeUrl rejects javascript:, data:, relative, and credential-bearing URLs', () => {
  assert.equal(safeUrl('https://www.nemlig.com/varer'), 'https://www.nemlig.com/varer');
  assert.equal(safeUrl('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000/');
  assert.equal(safeUrl('http://example.com/', { httpsOnly: true }), null);
  for (const bad of ['', 'javascript:alert(1)', 'data:text/html,hi', 'https://user:pass@example.com/', '/relative']) {
    assert.equal(safeUrl(bad), null, `expected ${bad} to be rejected`);
  }
});

test('JarvisApi.el builds safe DOM nodes with textContent and never interprets HTML strings', () => {
  const node = el('div', { className: 'card', text: '<img src=x onerror=alert(1)>' });
  assert.equal(node.className, 'card');
  assert.equal(node.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(node.children.length, 0);
});

test('JarvisApi.pill normalizes traffic-light levels and formatTime uses Copenhagen time', () => {
  assert.equal(pill('green', 'OK').className, 'pill pill-green');
  assert.equal(pill('yellow', 'Obs').className, 'pill pill-yellow');
  assert.equal(pill('red', 'Fejl').className, 'pill pill-red');
  assert.equal(pill('unknown-level', 'Ukendt').className, 'pill pill-neutral');
  assert.equal(formatTime('not-a-date'), 'Tidspunkt ukendt');
  assert.match(formatTime('2026-12-03T08:30:00.000Z'), /09\.30|09:30/);
});
