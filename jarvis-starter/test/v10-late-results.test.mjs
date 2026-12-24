import test from 'node:test';
import assert from 'node:assert/strict';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRecoveryCentre } from '../recovery-centre.mjs';
import { createJobTransitions } from '../job-state-transition.mjs';
import { ProviderControl } from '../provider-control.mjs';
import { createOllamaClient } from '../ollama-client.mjs';
import { createLocalModelPool } from '../local-model-pool.mjs';

for (const [kind, create] of [
  ['direct', opts => createOllamaClient(opts)],
  ['pool', opts => createLocalModelPool(opts).forTask('briefing')],
]) {
  for (const change of ['stop', 'config']) {
    test('C25 ' + kind + ' discards an async fallback after ' + change, async () => {
      const state = {}, env = {};
      const control = new ProviderControl({ state, transact: createJobTransitions(state), save: async () => {} });
      const client = create({ env, control, fetcher: async () => assert.fail('Unexpected network request') });
      const started = Promise.withResolvers(), delayed = Promise.withResolvers();
      const work = client.summarizeWithFallback({ prompt: 'fixture', fallback: () => {
        started.resolve();
        return delayed.promise;
      } });
      await started.promise;
      if (change === 'stop') { await control.stop(true); await control.stop(false); }
      else env.OLLAMA_MODEL = 'changed';
      delayed.resolve('old private answer');
      await assert.rejects(work, { code: change === 'stop' ? 'ASSISTANT_STOPPED' : 'OLLAMA_CONFIG_CHANGED' });
    });
  }
}

function recovery() {
  const state = {}, env = { ASTINUS_BUILD_SHA: 'a'.repeat(40) };
  const backups = {
    listBackups: async () => [{ filename: 'synthetic', createdAt: '2026-12-24T11:00:00Z' }],
    readBackupRaw: async () => ({ content: Buffer.from('archive') }),
    restoreBackup: async (_, { targetDir }) => {
      await writeFile(join(targetDir, 'state.json'), '{"schemaVersion":1}');
      return { ok: true, restored: [{ name: 'state.json' }] };
    },
  };
  const open = () => createRecoveryCentre({ backups, state, env, transact: createJobTransitions(state),
    save: async () => {}, version: '9.12.0' });
  return { state, env, backups, open };
}

test('C25 restore evidence binds the same archive and version to the reported build', async () => {
  const f = recovery(), svc = f.open();
  const { digest } = (await svc.status()).archive;
  await svc.rehearse({ digest });
  assert.equal((await f.open().status()).last.current, true);
  f.env.ASTINUS_BUILD_SHA = 'b'.repeat(40);
  assert.equal((await f.open().status()).last.current, false);
  delete f.env.ASTINUS_BUILD_SHA;
  assert.equal((await f.open().status()).last.current, false);
});

test('C25 failed repeat rehearsal cleans scratch data and invalidates earlier evidence across restart', async () => {
  const f = recovery(), svc = f.open();
  const { digest } = (await svc.status()).archive;
  await svc.rehearse({ digest });
  await assert.rejects(svc.rehearse({ digest: 'stale' }), { status: 409 });
  assert.equal((await svc.status()).last.current, true);
  let scratch;
  f.backups.restoreBackup = async (_, { targetDir }) => {
    scratch = targetDir;
    await writeFile(join(targetDir, 'state.json'), '{"schemaVersion":999}');
    return { ok: true, restored: [{ name: 'state.json' }] };
  };
  await assert.rejects(svc.rehearse({ digest }), /nyere skema/);
  await assert.rejects(stat(scratch), { code: 'ENOENT' });
  assert.equal((await f.open().status()).last.current, false);
  assert.doesNotMatch(JSON.stringify(f.state), /astinus-check-/);
});
