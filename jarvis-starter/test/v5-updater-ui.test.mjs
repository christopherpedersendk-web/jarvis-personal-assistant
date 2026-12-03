import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8');
const apiSource = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const presentation = vm.runInNewContext(`${source}\nJarvisHealth.updatePresentation;`);
const sha = 'a'.repeat(40);
const newerSha = 'b'.repeat(40);
const release = {
  version: 'v5.0.0', sha, testedSha: sha, packageVersion: '5.0.0', schemaVersion: 1,
  readableFrom: 0, testedAt: '2026-11-05T12:00:00.000Z',
};
const snapshot = (extra = {}) => ({
  configured: true, currentVersion: 'v4.9.1',
  available: { version: release.version, sha }, staged: release, approved: null,
  publicationUnknown: false, storage: { ready: true, revision: 3, lastError: null },
  checkOperation: null, stageOperation: null, ...extra,
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

test('A1/R04 updater publication uncertainty cannot appear as an approved release or enable mutations', () => {
  const result = presentation(snapshot({ approved: release, publicationUnknown: true, storage: { ready: false } }));
  assert.match(result.text, /ukendt/i);
  assert.doesNotMatch(result.text, /Godkendt: v5/);
  assert.equal(result.canCheck, false);
  assert.equal(result.canStage, false);
  assert.equal(result.canApprove, false);
});

test('A1 updater controls fail closed before a truthful storage snapshot, during work, and on missing configuration', () => {
  for (const value of [
    null, snapshot({ storage: undefined }), snapshot({ storage: { ready: false } }),
    snapshot({ configured: false }), snapshot({ checkOperation: { status: 'running' } }),
    snapshot({ stageOperation: { status: 'running' } }),
  ]) {
    const result = presentation(value);
    assert.equal(result.canCheck, false);
    assert.equal(result.canStage, false);
    assert.equal(result.canApprove, false);
  }
});

test('R04 updater approval is displayed and enabled only for the exact tested, available SHA and package version', () => {
  const ready = presentation(snapshot());
  assert.equal(ready.canApprove, true);
  assert.match(ready.text, new RegExp(sha.slice(0, 7)));
  assert.deepEqual(JSON.parse(JSON.stringify(ready.target)), { version: 'v5.0.0', sha, testedAt: release.testedAt });
  const approved = presentation(snapshot({ approved: { ...release, approvedAt: '2026-11-05T12:05:00Z' } }));
  assert.equal(approved.canApprove, false);
  assert.match(approved.text, /Godkendt: v5\.0\.0/);
  for (const extra of [
    { available: { version: 'v5.0.0', sha: newerSha } },
    { staged: { ...release, testedSha: newerSha } },
    { staged: { ...release, packageVersion: '4.9.1' } },
    { staged: { ...release, schemaVersion: undefined } },
    { stageOperation: { status: 'unknown' } },
  ]) {
    const result = presentation(snapshot({ approved: release, ...extra }));
    assert.equal(result.canApprove, false);
    assert.doesNotMatch(result.text, /Godkendt: v5\.0\.0/);
  }
});

test('A1 a failed final journal checkpoint is not presented as actively running or safe to repeat', () => {
  const result = presentation(snapshot({
    checkOperation: { status: 'running' },
    busy: { check: false, stage: false },
    storage: { ready: true, lastError: { code: 'EIO' } },
  }));
  assert.match(result.text, /journalføring.*ikke afsluttet/i);
  assert.doesNotMatch(result.text, /Versionskontrol kører/);
  assert.equal(result.canCheck, false);
  assert.equal(result.canStage, false);
  assert.equal(result.canApprove, false);
});

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.events = new Map();
    this.disabled = false;
    this.hidden = false;
    this.dataset = {};
    this.classes = new Set();
    this.classList = {
      contains: name => this.classes.has(name),
      add: name => this.classes.add(name),
      remove: name => this.classes.delete(name),
      toggle: (name, value) => { if (value ?? !this.classes.has(name)) this.classes.add(name); else this.classes.delete(name); },
    };
  }
  setAttribute() {}
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; this.textContent = ''; }
  addEventListener(name, callback) { if (!this.events.has(name)) this.events.set(name, []); this.events.get(name).push(callback); }
  async emit(name) { await Promise.all((this.events.get(name) || []).map(callback => callback({ target: this, preventDefault() {} }))); }
}

function harness() {
  const nodes = new Map();
  const document = new Element();
  document.visibilityState = 'visible';
  document.activeElement = null;
  document.getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  document.createElement = tag => new Element(tag);
  document.createTextNode = text => ({ text });

  const h = {
    nodes, document, calls: [], updates: snapshot(), toasts: [], confirmations: [],
    request: async () => { throw new Error('Unexpected mutation'); },
  };
  const ctx = vm.createContext({
    document, URL, Date, Intl, console, setTimeout, clearTimeout,
    confirm: text => { h.confirmations.push(text); return true; },
  });
  vm.runInContext(apiSource, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'synthetic-token',
    toast: msg => h.toasts.push(msg),
    api: async (path, options = {}) => {
      const call = { path, method: options.method || 'GET', ...(options.body ? { body: JSON.parse(options.body) } : {}) };
      h.calls.push(call);
      if (path === '/api/updates/action') return h.request(call);
      if (path === '/api/updates') return h.updates;
      if (path === '/api/openclaw/skills') return { skills: [] };
      return {};
    },
  });
  vm.runInContext(source, ctx);
  h.view = ctx.JarvisAgentsView.mount({ navigate() {}, onStopVoice() {} });
  h.click = id => document.getElementById(id).emit('click');
  h.status = () => document.getElementById('update-status').textContent;
  h.mutations = () => h.calls.filter(call => call.path === '/api/updates/action');
  h.blocked = () => ['update-check', 'update-stage', 'update-approve'].every(id => document.getElementById(id).disabled);
  return h;
}

test('R04 updater click captures exact reviewed SHA, prevents duplicate sends, and confirms with SHA', async () => {
  const h = harness();
  const gate = deferred();
  await h.view.refresh();
  h.request = () => gate.promise;
  const pending = h.click('update-approve');
  await h.click('update-approve');
  await h.click('update-check');
  assert.equal(h.mutations().length, 1);
  assert.equal(h.blocked(), true);
  assert.deepEqual(h.mutations()[0].body, {
    action: 'approve', version: 'v5.0.0', expectedSha: sha, expectedTestedAt: release.testedAt,
  });
  assert.match(h.confirmations[0], new RegExp(sha));
  gate.resolve(snapshot({ approved: { ...release, approvedAt: '2026-11-05T12:05:00.000Z' } }));
  await pending;
  assert.match(h.status(), /Godkendt: v5\.0\.0/);
  assert.equal(h.nodes.get('update-approve').disabled, true);
});

test('R04 staging captures the available revision instead of a different previously tested revision', async () => {
  const h = harness();
  h.updates = snapshot({ available: { version: 'v5.1.0', sha: newerSha } });
  await h.view.refresh();
  h.request = async call => {
    assert.deepEqual(call.body, { action: 'stage', version: 'v5.1.0', expectedSha: newerSha });
    return snapshot({
      available: { version: 'v5.1.0', sha: newerSha },
      staged: null,
      stageOperation: { id: 'fresh-stage', status: 'failed', version: 'v5.1.0', sha: newerSha },
      error: 'Syntetisk isoleret testfejl',
    });
  };
  await h.click('update-stage');
  assert.equal(h.mutations().length, 1);
  assert.match(h.status(), /Syntetisk isoleret testfejl/);
});
