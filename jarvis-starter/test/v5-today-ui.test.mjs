import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { Element } from './helpers/dom-contract.mjs';

const apiSrc = await readFile(new URL('../public/api.js', import.meta.url), 'utf8');
const cmdSrc = await readFile(new URL('../public/view-command.js', import.meta.url), 'utf8');

function mountCommand({ apiHandler, aiReady = true } = {}) {
  const nodes = new Map();
  const document = {
    getElementById: id => {
      if (!nodes.has(id)) nodes.set(id, new Element('div', { id }));
      return nodes.get(id);
    },
    createElement: tag => new Element(tag),
    createTextNode: text => ({ textContent: String(text) }),
    querySelectorAll: () => [],
  };
  const calls = [];
  const navigated = [];
  const ctx = vm.createContext({
    document,
    window: { addEventListener() {}, isSecureContext: true },
    Event: class { constructor(type) { this.type = type; } },
    URL, Date, Intl, console, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
  });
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
  vm.runInContext(cmdSrc, ctx);
  const view = ctx.JarvisCommandView.mount({
    navigate: (v, opts) => navigated.push({ v, opts }),
    onRefreshAll: async () => {},
    getAiReady: () => aiReady,
  });
  return { view, nodes, calls, navigated };
}

test('Command Center renders all 4 Live Glance Strip cards (Rejseplanen, DMI/DK2, Home & Network, Parcels/Bills)', async () => {
  const f = mountCommand({
    apiHandler: async path => {
      if (path === '/api/transit/status') return { configured: true };
      if (path.startsWith('/api/transit/departures')) {
        return { stops: [{ name: 'Emdrup St.' }], departures: [{ line: 'B', direction: 'Farum', effectiveTime: '08:12', delayMinutes: 0 }] };
      }
      if (path === '/api/energy-weather') {
        return {
          weather: { available: true, current: { temperatureC: 7, condition: 'Skyet' } },
          spotPrices: { available: true, level: 'green', current: { priceDkkPerKwh: 0.92 }, cheapestWindow: { startHourDK: '2026-12-03T13:00', avgDkkPerKwh: 0.78 } },
        };
      }
      if (path === '/api/home-network-health') {
        return { configured: true, overall: 'green', counts: { green: 5, yellow: 0, red: 0 } };
      }
      if (path === '/api/email-triage') {
        return { configured: true, parcels: [{ carrier: 'PostNord' }], bills: [] };
      }
      return { receipts: [] };
    },
  });
  await f.view.refreshGlance();
  const grid = f.nodes.get('glance-grid');
  assert.equal(grid.children.length, 4);
  assert.match(grid.children[0].text(), /Emdrup St\..*08:12/);
  assert.match(grid.children[1].text(), /0\.92 kr\/kWh/);
  assert.match(grid.children[2].text(), /Grøn: 5/);
  assert.match(grid.children[3].text(), /PostNord/);
});

test('Command Center inline approvals label Aldrig automatisk betaling and never call self-development auto-approve', async () => {
  const f = mountCommand({
    apiHandler: async path => {
      if (path === '/api/secretary') return { approvals: [{ id: 'a1', status: 'pending', title: 'Bestil bord' }] };
      if (path === '/api/grocery/status') return { proposals: [{ id: 'g1', status: 'pending', store: 'nemlig', storeLabel: 'Nemlig.com', revision: 2, additions: [{}] }] };
      if (path === '/api/self-development') return { proposals: [{ id: 'dev-1', status: 'ready', title: 'Refactor CSS' }] };
      return { ok: true };
    },
  });
  await f.view.refreshApprovals();
  const list = f.nodes.get('approvals-list');
  assert.equal(list.children.length, 3);
  assert.match(list.text(), /Aldrig automatisk betaling/);
  assert.match(list.text(), /Manuel gennemgang kræves/);
  const devButtons = list.children[2].findAll(n => n.tagName === 'BUTTON');
  assert.equal(devButtons.length, 0, 'M18.4 dev/PR cards must remain read-only with zero approve buttons');
});

test('Command Center clearState wipes chat log, glance cards, and approvals on logout', async () => {
  const f = mountCommand();
  await f.view.refreshGlance();
  await f.view.refreshApprovals();
  f.view.clearState();
  assert.equal(f.nodes.get('glance-grid').children.length, 0);
  assert.equal(f.nodes.get('approvals-list').children.length, 0);
});

test('Discord recovery, manual cart checks and draft reviews display their own status', async () => {
  const answers = {'/api/discord/settings': {enabled:true,status:'reconnecting'}};
  const f = mountCommand({apiHandler: path => answers[path] || {}});
  const label = () => f.nodes.get('astinus-status-pill').text();
  await f.view.refreshApprovals();
  assert.match(label(), /genopretter/);
  answers['/api/discord/settings'].status = 'paused';
  await f.view.refreshApprovals();
  assert.match(label(), /pause/);
  answers['/api/discord/settings'].status = 'connected';
  await f.view.refreshApprovals();
  assert.match(label(), /Klar/);
  answers['/api/grocery/status'] = {proposals:[{status:'unknown',store:'nemlig',approvedAt:'2026-12-01'}]};
  await f.view.refreshApprovals();
  assert.match(label(), /Kontrollér kurven/);
  assert.match(f.nodes.get('decision-items').text(), /Ukendt udfald/);
  const prUrl = 'https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/42';
  answers['/api/self-development'] = {jobs:[{id:'p',status:'draft_pr',prUrl}]};
  await f.view.refreshApprovals();
  assert.match(label(), /1 afventer dit svar/);
  const link = f.nodes.get('approvals-list').findAll(n => n.tagName === 'A')[0];
  assert.equal(link.getAttribute('href'), prUrl);
});
