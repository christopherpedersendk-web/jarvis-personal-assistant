import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const agentsSrc = await readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8');

function mountAgents({ apiHandler } = {}) {
  const nodes = new Map();
  const document = {
    activeElement: null,
    getElementById: id => {
      if (!nodes.has(id)) nodes.set(id, new Element('div', { id }));
      return nodes.get(id);
    },
    createElement: tag => new Element(tag),
    createTextNode: text => ({ textContent: String(text) }),
    querySelectorAll: () => [],
  };
  let stoppedVoice = 0;
  let token = 'synthetic-owner';
  const calls = [];
  const ctx = vm.createContext({ document, URL, Date, Intl, console, setTimeout, clearTimeout });
  vm.runInContext(apiSrc, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => token,
    toast() {},
    api: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
      if (apiHandler) return apiHandler(path, options);
      if (path === '/api/assistant/control') {
        const body = options.body ? JSON.parse(options.body) : {};
        return { stopped: Boolean(body.stopped), calls: 2, limits: { callsPerDay: 50 }, voice: { active: 0, reservedSecondsToday: 12, secondsPerDay: 600 } };
      }
      if (path === '/api/openclaw/skills') return { skills: [] };
      return {};
    },
  });
  vm.runInContext(agentsSrc, ctx);
  const view = ctx.JarvisAgentsView.mount({ navigate() {}, onStopVoice: () => { stoppedVoice++; } });
  return { view, nodes, calls, stoppedVoice: () => stoppedVoice, setToken: v => { token = v; } };
}

test('global kill-switch stops assistant and triggers active voice teardown immediately', async () => {
  const f = mountAgents();
  await f.view.refresh();
  await f.nodes.get('assistant-control-stop').emit('click');
  const post = f.calls.find(c => c.path === '/api/assistant/control' && c.method === 'POST');
  assert.deepEqual(post.body, { stopped: true });
  assert.equal(f.stoppedVoice(), 1);
  assert.equal(f.nodes.get('assistant-control-stop').disabled, true);
  assert.equal(f.nodes.get('assistant-control-resume').disabled, false);
});

test('global kill-switch resume re-enables assistant without calling stopVoice', async () => {
  const f = mountAgents();
  await f.view.refresh();
  await f.nodes.get('assistant-control-resume').emit('click');
  const post = f.calls.find(c => c.path === '/api/assistant/control' && c.method === 'POST');
  assert.deepEqual(post.body, { stopped: false });
  assert.equal(f.stoppedVoice(), 0);
  assert.equal(f.nodes.get('assistant-control-stop').disabled, false);
});

test('signed-out kill-switch clicks make no API requests', async () => {
  const f = mountAgents();
  f.setToken('');
  await f.nodes.get('assistant-control-stop').emit('click');
  await f.nodes.get('assistant-control-resume').emit('click');
  assert.equal(f.calls.length, 0);
});
