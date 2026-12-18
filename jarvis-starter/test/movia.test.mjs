import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withMovia } from '../movia.mjs';
import { buildKioskSnapshot } from '../kiosk-controller.mjs';
import { createKioskAndSiriHandler } from '../routes/kiosk-and-siri.mjs';

test('NeTEx import and SIRI replay', () => {
  execFileSync('python3', ['-m', 'unittest', 'discover', '-s', 'test', '-p', 'movia_replay.py'],
    { cwd: join(import.meta.dirname, '..'), stdio: 'pipe' });
});

const now = Date.parse('2026-12-18T07:10Z') / 1000;
const bus = { version: 'v', line: '5C', rows: [
  ['private-id', '2026-12-18', 'p', now + 120], ['second', '2026-12-18', 'p', now + 720],
] };
const live = { version: 'v', connected: true, heartbeat: now, observed: now - 5,
  updates: { 0: [now, 'expected', now + 360] } };

async function setup(t, provider = { status: () => ({ configured: false }) }) {
  t.mock.method(Date, 'now', () => now * 1000);
  const dir = await mkdtemp(join(tmpdir(), 'movia-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = (key, value) => writeFile(join(dir, key + '.json'), JSON.stringify(value));
  await save('bus', bus);
  await save('live', live);
  return { save, client: withMovia(provider, dir, true), planned: withMovia(provider, dir, false) };
}

async function tile(client, device) {
  const snapshot = options => buildKioskSnapshot({ ...options, layout: { preset: 'morning' },
    getTransit: () => client.nextNear({ maxDepartures: 2 }) });
  let result;
  if (device) {
    const handler = createKioskAndSiriHandler({
      json(_, code, body) { assert.equal(code, 200); result = body; },
      checkRateLimit: () => ({ allowed: true, record() {} }), clientIpKey: () => 'test',
      configVault: { authenticateKioskToken: () => ({ id: 'display', scopes: ['read:snapshot'] }) },
      buildLiveKioskSnapshot: snapshot,
    });
    const path = '/api/kiosk/snapshot';
    await handler.handleMainEdgeRoutes({ method: 'GET', url: path, headers: { authorization: 'Bearer fixture' } }, {}, path);
  } else result = await snapshot({});
  assert.equal(result.v, 1);
  assert.ok(JSON.stringify(result).length < 6144);
  assert.doesNotMatch(JSON.stringify(result), /private-id|fixture|updates/);
  return result.layout.pages[0].tiles.find(x => x.type === 'transit_next');
}

test('device and preview agree with no REST key, train and bus both visible', async t => {
  const { save, client, planned } = await setup(t);
  await save('train', { line: 'S', rows: [['train', '', '', now + 480]] });
  const result = await tile(client, true);
  assert.deepEqual(result, await tile(client));
  assert.equal(result.value, '5C 08:16 · S 08:18');
  assert.equal(result.sub, 'Forventet (+4 min.)');
  assert.equal((await tile(planned)).sub, 'Planlagt');
  assert.match((await tile(planned)).value, /08:12/);
  await save('live', { ...live, updates: { 0: [now, 'cancelled', null] } });
  const cancelled = await tile(client, true);
  assert.equal(cancelled.title, 'Aflyst 5C 08:12');
  assert.equal(cancelled.value, '5C 08:22 · S 08:18');
  assert.deepEqual(cancelled, await tile(client));
  await save('live', { ...live, updates: { 0: [now, 'skipped', null] } });
  assert.equal((await tile(client)).value, cancelled.value);
});

test('outage, stale prediction, worker death, generation mismatch and healthy idle', async t => {
  const { save, client } = await setup(t);
  for (const change of [{ connected: false }, { heartbeat: now - 36 }, { version: 'old' },
    { updates: { 0: [now - 181, 'expected', now + 360] } }]) {
    await save('live', { ...live, ...change });
    const result = await tile(client);
    assert.equal(result.value, '5C 08:12');
    assert.match(result.sub, /Planlagt · Live (afbrudt|forældet)/);
    assert.equal((await client.nextNear()).observedAt, '2026-12-18T07:09:55.000Z');
  }
  await save('live', { ...live, updates: {} });
  assert.equal((await client.nextNear()).feed, 'connected');
  assert.equal((await tile(client)).sub, 'Planlagt');
});

test('existing train provider and explicit queries survive opt-in', async t => {
  const provider = { status: () => ({ configured: true }), nextNear: async () => ({
    departures: [{ category: 'S-tog', line: 'B', effectiveTime: '08:20' }],
  }) };
  assert.equal(withMovia(provider, ''), provider);
  const { client } = await setup(t, provider);
  assert.deepEqual(await client.nextNear({ stopId: 'other' }), await provider.nextNear());
  assert.equal((await tile(client)).value, '5C 08:16 · B 08:20');
  provider.nextNear = async () => { throw Error('unavailable'); };
  assert.equal((await tile(client)).value, '5C 08:16');
});
