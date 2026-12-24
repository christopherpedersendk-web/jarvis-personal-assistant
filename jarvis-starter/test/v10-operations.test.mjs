import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { EncryptedBackupService } from '../encrypted-backup.mjs';
import { createRecoveryCentre } from '../recovery-centre.mjs';
import { createLocalModelPool } from '../local-model-pool.mjs';
import { TaskEngine } from '../task-engine.mjs';

const draft = { title: 'Undersøg', prompt: 'Overblik', steps: ['Find kilder', 'Sammenfat'] };
const engine = (state, runTask) => new TaskEngine({ state, save: async () => {}, runTask });

test('C20 saved plan requires two distinct decisions and preserves reviewed evidence across restart', async () => {
  const calls = [], state = {};
  const run = async task => { calls.push(task.prompt); return 'Resultat'; };
  let e = engine(state, run);
  for (const bad of [{ steps: ['one'] }, { intervalMinutes: 60 }, { activation: 'scheduled' }, { skillId: 'other' }])
    await assert.rejects(e.create({ ...draft, ...bad }));
  const { id } = await e.create(draft);
  await e.tick();
  assert.equal(calls.length, 0);
  await assert.rejects(e.action(id, 'resume', { expectedRevision: 1 }));
  await e.decideStep(id, { action: 'start', expectedRevision: 1 });
  await e.tick();
  assert.match(calls[0], /Find kilder/);
  assert.doesNotMatch(calls[0], /Sammenfat/);
  e = engine(structuredClone(state), run);
  const review = () => ({ action: 'accept', expectedRevision: e.list()[0].revision, runId: e.list()[0].plan.pendingRunId });
  const first = review();
  await assert.rejects(e.decideStep(id, { ...first, runId: 'wrong' }));
  await e.decideStep(id, first);
  await assert.rejects(e.decideStep(id, first));
  await e.tick();
  assert.equal(calls.length, 1);
  await e.decideStep(id, { action: 'start', expectedRevision: e.list()[0].revision });
  await e.tick();
  assert.match(calls[1], /Sammenfat/);
  await e.decideStep(id, review());
  assert.equal(e.list()[0].status, 'completed');
  assert.equal(e.list()[0].plan.accepted.length, 2);
});

test('C20 unresolved paid submission cannot be replayed', async () => {
  let calls = 0;
  const e = engine({}, async () => { calls++; throw Object.assign(new Error('lost'), { unknownOutcome: true }); });
  const { id } = await e.create(draft);
  const start = () => e.decideStep(id, { action: 'start', expectedRevision: e.list()[0].revision });
  await start();
  await e.tick();
  await assert.rejects(start());
  await e.tick();
  assert.equal(calls, 1);
});

test('C21 pool bounds overlapping work, releases capacity and exposes only aggregate timings', async () => {
  const env = { OLLAMA_BASE_URL: 'http://127.0.0.1:11434', ASTINUS_OLLAMA_MAX_CONCURRENT: '1' };
  const pool = createLocalModelPool({ env, fetcher: async () => Response.json({ response: 'OK' }) });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const request = pool.chat('demo', async () => gate);
  await assert.rejects(pool.chat('demo', async () => 'sensitive'), { code: 'OLLAMA_BUSY' });
  release('sensitive');
  await request;
  const perf = pool.status().chat.performance;
  assert.equal(perf.active, 0);
  assert.equal(perf.blocked, 1);
  assert.equal(perf.successes, 1);
  assert.ok(perf.medianMs >= 0);
  assert.doesNotMatch(JSON.stringify(perf), /sensitive|demo|127\.0/);
  for (let i = 0; i < 34; i++) await pool.chat('demo', async () => 'OK');
  assert.equal(pool.status().chat.performance.requests, 32);
  const ctx = {};
  vm.runInNewContext(await fs.readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8'), ctx);
  assert.match(ctx.JarvisHealth.operations({}, pool.status()), /Chat · 32\/32/);
});

test('C22 isolated restore binds exact backup, deletes scratch files and preserves active data', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'ops-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const key = randomUUID(), state = {}, file = join(dataDir, 'state.json');
  const backups = new EncryptedBackupService({ dataDir, getKeys: () => [key] });
  await fs.writeFile(file, '{"schemaVersion":1}');
  const { filename } = await backups.createBackup();
  await fs.writeFile(file, 'active');
  await assert.rejects(backups.restoreBackup(filename, { targetDir: join(dataDir,'unused'), expectedDigest: 'wrong' }), { status: 409 });
  let scratch;
  const restore = backups.restoreBackup.bind(backups);
  backups.restoreBackup = (name, opts) => { scratch = opts.targetDir; return restore(name, opts); };
  const service = createRecoveryCentre({ backups, state, transact: (_, fn) => fn(), save: async () => {}, version: 'test' });
  const { archive } = await service.status();
  await assert.rejects(service.rehearse({ digest: 'old' }), { status: 409 });
  await assert.rejects(service.rehearse({ digest: archive.digest, targetDir: dataDir }), { status: 400 });
  await service.rehearse({ digest: archive.digest });
  assert.equal((await service.status()).last.current, true);
  assert.equal(await fs.readFile(file, 'utf8'), 'active');
  await assert.rejects(fs.stat(scratch), { code: 'ENOENT' });
  assert.ok(!JSON.stringify(await service.status()).includes(dataDir));
  await backups.deleteBackup(filename);
  assert.equal((await service.status()).last.current, false);
});

test('C20 restart polls an existing response once and never submits a new job for an interrupted unknown request', async () => {
  for (const responseId of ['saved', null]) {
    const state = {};
    const e = engine(state, async () => assert.fail());
    const task = await e.create(draft);
    await e.decideStep(task.id, { action: 'start', expectedRevision: 1 });
    Object.assign(state.tasks[0], { status: 'running', responseId });
    const calls = [];
    const resumed = engine(structuredClone(state), async current => { calls.push(current.responseId); return 'done'; });
    await resumed.recover();
    await resumed.tick();
    await resumed.tick();
    assert.deepEqual(calls, responseId ? ['saved'] : []);
    assert.equal(resumed.list()[0].status, responseId ? 'paused' : 'interrupted');
    assert.equal(resumed.currentUsage().started, 0);
  }
});
