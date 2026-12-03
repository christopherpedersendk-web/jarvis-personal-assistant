import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const document = {
  createElement: tag => new Element(tag),
  createTextNode: text => ({ textContent: String(text), isText: true }),
};
const ctx = vm.createContext({ document, URL, Date, Intl, setTimeout, clearTimeout });
vm.runInContext(apiSrc, ctx);
const { appendSafeLinks, safeUrl } = ctx.JarvisApi;

test('appendSafeLinks renders untrusted HTML/XSS payloads as inert text nodes and only links safe HTTP(S) URLs', () => {
  const host = new Element('div');
  appendSafeLinks(
    host,
    '<script>alert(1)</script> Se https://www.nemlig.com/varer og https://user:secret@evil.invalid/steal og javascript:alert(2)',
  );
  const anchors = host.findAll(n => n.tagName === 'A');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].getAttribute('href'), 'https://www.nemlig.com/varer');
  assert.equal(anchors[0].getAttribute('rel'), 'noopener noreferrer');
  assert.equal(host.findAll(n => n.tagName === 'SCRIPT').length, 0);
  assert.equal(safeUrl('https://user:secret@evil.invalid/steal'), null);
  assert.equal(safeUrl('javascript:alert(2)'), null);
});
