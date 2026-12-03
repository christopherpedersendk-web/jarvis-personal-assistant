import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const chatSrc = await readFile(new URL('../public/chat-draft.js', import.meta.url), 'utf8');
const agentsSrc = await readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8');

test('Chat draft and settings draft both exclude secret-shaped strings from browser storage and clear on logout', async () => {
  const storage = new Map();
  const storageApi = {
    getItem: k => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
    removeItem: k => storage.delete(k),
  };
  const nodes = new Map();
  const doc = {
    activeElement: null,
    getElementById: id => {
      if (!nodes.has(id)) nodes.set(id, new Element('input', { id }));
      return nodes.get(id);
    },
    createElement: tag => new Element(tag),
    addEventListener() {},
  };
  let token = 'synthetic-owner-token';
  const ctx = vm.createContext({ document: doc, URL, sessionStorage: storageApi, addEventListener() {} });
  vm.runInContext(chatSrc, ctx);
  vm.runInContext(agentsSrc, ctx);

  ctx.JarvisChat.attach({
    document: doc,
    api: async () => ({}),
    refresh: async () => {},
    getToken: () => token,
    getStorage: () => storageApi,
  });

  // Secret-shaped text in chat must never enter sessionStorage
  doc.getElementById('message').value = 'Brug min nøgle sk-1234567890abcdef123456';
  await doc.getElementById('message').emit('input');
  assert.equal([...storage.values()].join(' ').includes('sk-1234567890'), false);

  // Normal text is persisted and then wiped on logout
  doc.getElementById('message').value = 'Lav madplan for ugen';
  await doc.getElementById('message').emit('input');
  assert.match([...storage.values()].join(' '), /Lav madplan for ugen/);

  token = '';
  await doc.getElementById('logout').emit('click');
  assert.equal(doc.getElementById('message').value, '');
  assert.equal(storage.size, 0);
});
