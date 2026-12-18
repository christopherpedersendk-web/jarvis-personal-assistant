import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { EncryptedConfigVault } from '../secret-vault.mjs';
import { createMoviaSettings } from '../movia-settings.mjs';

const access = { tenant: randomUUID(), client: randomUUID(), secret: randomUUID(),
  namespace: 'fixture.servicebus.windows.net', topic: 'events', subscription: 'test' };
const mapping = [['a', '2026-12-18', 'p', 'b', 'q', '1']];
const stop = { stop: 'station', quay: 'q', direction: 'out', line: 'L', label: '5C' };

async function setup(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'astinus-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'vault.json');
  const keys = { filePath, primaryKey: randomUUID() };
  const vault = new EncryptedConfigVault(keys);
  await vault.load();
  const settings = createMoviaSettings({ vault, dir, stopped: () => false,
    provider: { status: () => ({ configured: false }) }, ...overrides });
  async function request(name, input = {}, expected = 200) {
    const req = Readable.from(Buffer.isBuffer(input) ? [input] : []);
    req.method = ['status', 'preview'].includes(name) ? 'GET' : 'POST';
    req.headers = { 'content-type': 'application/zip', 'content-length': String(input.length) };
    const response = await settings.handle(req, {}, name, {
      bodyJson: async () => input, json: (_, code, data) => ({ code, data }),
    });
    assert.equal(response.code, expected, JSON.stringify(response.data));
    assert.ok(!JSON.stringify(response).includes(access.secret));
    return response.data;
  }
  async function settle() {
    for (let i = 0; i < 250; i++) {
      const result = await request('status');
      if (!result.pending) return result;
      await wait(20);
    }
    assert.fail('worker timeout');
  }
  return { request, settle, keys, vault, settings, dir };
}

test('encrypted Movia access survives reload, preserves blank fields and can be removed', async t => {
  const { request, keys, vault } = await setup(t);
  await request('save', { ...access, namespace: 'localhost' }, 400);
  await request('save', { ...access, namespace: 'name.servicebus.windows.net.example.org' }, 400);
  assert.equal((await request('save', { ...access, enabled: true })).enabled, false);
  await request('save', { secret: '', topic: 'other' });
  assert.equal((await stat(keys.filePath)).mode & 0o777, 0o600);
  for (const data of [await readFile(keys.filePath, 'utf8'), vault.publicSnapshot(), vault.toEnvOverrides(), await request('status')]) {
    for (const key of ['secret', 'tenant', 'client']) assert.ok(!JSON.stringify(data).includes(access[key]));
  }
  const reloaded = new EncryptedConfigVault(keys);
  await reloaded.load();
  assert.equal(reloaded.moviaInternal().secret, access.secret);
  assert.ok(reloaded.secretValues().includes(access.secret));
  assert.equal((await request('clear')).saved, false);
  assert.equal(vault.moviaInternal().secret, undefined);
});

test('broker proof tied to board and access, worker receives secrets on stdin only', async t => {
  let matched = false, killed = false, payload;
  const { request, vault, settings } = await setup(t, {
    async run(name, input) {
      assert.equal(input.secret, access.secret);
      return name === 'connect' ? { connected: true } : { matched, version: 'v', planned: 1, expected: 2 };
    },
    launch(binary, args, options) {
      assert.ok(!JSON.stringify({ binary, args, options }).includes(access.secret));
      return Object.assign(new EventEmitter(), { kill() { killed = true; },
        stdin: new Writable({ write(chunk, _, done) { payload = JSON.parse(chunk); done(); } }) });
    },
  });
  await vault.setMovia({ board: 'v' });
  await request('save', access);
  await request('connect');
  await request('enable', { verified: true }, 400);
  await request('match', { mapping }, 400);
  matched = true;
  await request('match', { mapping });
  await request('save', { topic: 'updated' });
  await request('enable', {}, 400);
  await request('match', { mapping });
  assert.equal((await request('enable')).running, true);
  assert.equal(payload.secret, access.secret);
  assert.deepEqual(payload.mapping, mapping);
  await request('disable');
  settings.sync();
  assert.ok(killed);
  assert.equal((await request('status')).running, false);
});

test('streamed ZIP to physical stop to active board, bad replacement keeps last import', async t => {
  const { request, settle, dir, settings } = await setup(t);
  const zip = execFileSync('python3', ['-c', `
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from zipfile import ZipFile
from io import BytesIO
import sys
sys.path.insert(0, 'test')
from movia_replay import FRAME, trip
now = datetime.now(ZoneInfo("Europe/Copenhagen")) + timedelta(minutes=20)
frame = FRAME.split('<DayType id=')[0] + '<DayTypeAssignment><Date>' + now.date().isoformat() + '</Date><DayTypeRef ref="d"/></DayTypeAssignment><JourneyPattern' + FRAME.split('<JourneyPattern',1)[1]
out = BytesIO()
with ZipFile(out, 'w') as archive:
    archive.writestr('frame.xml', frame.replace('ref="s"', 'ref="station"'))
    archive.writestr('trip.xml', trip('j', now.strftime('%H:%M:%S')))
sys.stdout.buffer.write(out.getvalue())`], { cwd: join(import.meta.dirname, '..') });
  await request('upload', zip);
  await request('search', { query: 'stat' });
  assert.equal((await settle()).choices[0].quay, 'q');
  await request('import', stop);
  assert.equal((await settle()).imported, true);
  assert.equal((await settings.transit.nextNear()).next.label, 'Planlagt');
  const before = await readFile(join(dir, 'bus.json'));
  await request('upload', Buffer.from('invalid'));
  await request('import', stop);
  assert.ok((await settle()).failure);
  assert.deepEqual(await readFile(join(dir, 'bus.json')), before);
});

test('settings endpoints follow owner and origin checks and stay off kiosk listener', async () => {
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf("if (path.startsWith('/api/')) {"), src.indexOf('return moviaSettings.handle'));
  assert.ok(block.includes('if (!authenticated(req))') && block.includes('if (!sameOriginMutationAllowed(req))'));
  assert.doesNotMatch(await readFile(new URL('../routes/kiosk-and-siri.mjs', import.meta.url), 'utf8'), /api\/movia/);
});
