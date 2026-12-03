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
  const calls = [];
  const ctx = vm.createContext({ document, URL, Date, Intl, console, setTimeout, clearTimeout });
  vm.runInContext(apiSrc, ctx);
  ctx.JarvisApi = Object.freeze({
    ...ctx.JarvisApi,
    getToken: () => 'synthetic-owner',
    toast() {},
    api: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
      return apiHandler ? apiHandler(path, options) : {};
    },
  });
  vm.runInContext(agentsSrc, ctx);
  const view = ctx.JarvisAgentsView.mount({ navigate() {}, onStopVoice() {} });
  return { view, nodes, calls };
}

test('Agents & Settings view renders all 12 Feature & Agent Overview cards with live status badges', async () => {
  const f = mountAgents({
    apiHandler: async path => {
      if (path === '/api/openclaw/skills') {
        return { skills: [{ skillId: 'weather-dk', description: 'DMI vejr', enabled: true, callsLastHour: 2, maxCallsPerHour: 10 }] };
      }
      if (path === '/api/discord/settings') return { status: 'connected', hasToken: true };
      if (path === '/api/assistant/control') return { stopped: false, calls: 3, limits: { callsPerDay: 50 }, voice: { active: 0, reservedSecondsToday: 0, secondsPerDay: 600 } };
      if (path === '/api/grocery/status') return { provider: 'handlemcp', proposals: [] };
      if (path === '/api/transit/status') return { configured: true };
      if (path === '/api/energy-weather') return { spotPrices: { available: true, current: { priceDkkPerKwh: 1.1 } }, weather: { available: true, current: { temperatureC: 5, condition: 'Klart' } } };
      if (path === '/api/email-triage') return { configured: true, parcels: [], bills: [] };
      if (path === '/api/topics') return { topics: [{ topic: 'AI' }] };
      if (path === '/api/price-watches') return { watches: [{ id: 'w1' }] };
      if (path === '/api/ollama/status') return { configured: true, reachable: true, model: 'llama3' };
      if (path === '/api/home-network-health') return { configured: true, overall: 'green', counts: { green: 4, yellow: 0, red: 0 } };
      if (path === '/api/self-development') return { proposals: [] };
      return {};
    },
  });
  await f.view.refresh();
  const grid = f.nodes.get('agents-overview-grid');
  assert.equal(grid.children.length, 12, 'must render all 12 Feature & Agent Overview cards');
  const fullText = grid.text();
  for (const capability of ['Discord', 'Web Stemme', 'HandleMCP', 'Rejseplanen', 'Energi & Vejr', 'Email Triage', 'Topic Briefings', 'Prisovervågning', 'OpenClaw', 'Ollama', 'Raspberry Pi LAN Agent', 'Dev & PR Status']) {
    assert.ok(fullText.includes(capability), `missing capability card: ${capability}`);
  }
});

test('OpenClaw per-skill toggle posts enabled flip to /api/openclaw/skills/:skillId', async () => {
  const f = mountAgents({
    apiHandler: async path => {
      if (path === '/api/openclaw/skills') {
        return { skills: [{ skillId: 'weather-dk', description: 'DMI', enabled: true, callsLastHour: 0, maxCallsPerHour: 10 }] };
      }
      return {};
    },
  });
  await f.view.refresh();
  const toggleBtn = f.nodes.get('openclaw-skills-list').findAll(n => n.tagName === 'BUTTON')[0];
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
  await toggleBtn.emit('click');
  const post = f.calls.find(c => c.path === '/api/openclaw/skills/weather-dk' && c.method === 'POST');
  assert.deepEqual(post.body, { enabled: false });
});
