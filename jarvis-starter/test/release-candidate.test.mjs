import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readlink, symlink, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { UpdateManager } from '../update-manager.mjs';
import { diagnose, healthy, reviewState } from '../scripts/update-preflight.mjs';

const repository = 'git@github.com:fixture/astinus.git';
const sha = 'a'.repeat(40);
const metadata = { version: '9.8.0', jarvisSchemaVersion: 1, jarvisReadableSchemaFrom: 0, astinusTestRuntime: 'node22-python3' };
async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'astinus-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'shared/data'), { recursive: true });
  return root;
}

test('discovery, isolated staging contract and durable owner approval for the Python candidate', async t => {
  const root = await workspace(t);
  const docker = [];
  let runtime = metadata.astinusTestRuntime;
  async function command(program, args) {
    if (program === 'docker') { docker.push(args); return { stdout: '' }; }
    assert.equal(program, 'git');
    if (args[0] === 'ls-remote') return { stdout: sha + '\trefs/tags/v9.8.0\n' };
    if (args[0] === 'clone') {
      const app = join(args.at(-1), 'jarvis-starter');
      await mkdir(app, { recursive: true });
      await writeFile(join(app, 'package.json'), JSON.stringify({ ...metadata, astinusTestRuntime: runtime }));
    }
    return { stdout: args[0] === 'rev-parse' ? sha : '' };
  }
  const options = { repository, dataDirectory: join(root, 'shared/data'), stagingDirectory: join(root, 'staging'),
    command, currentVersion: 'v9.7.0', environment: { DOCKER_HOST: 'unix:///var/run/docker.sock' } };
  const manager = await new UpdateManager(options).load();
  await manager.check();
  await manager.stage('v9.8.0', sha);
  const staged = manager.snapshot().staged;
  assert.equal(staged.testedSha, sha);
  assert.ok(docker[0].includes('astinus-release-test:node22-python3'));
  const run = docker.find(args => args.includes('run'));
  for (const item of ['--read-only', '--network', 'none', 'never', '65534:65534', 'astinus-release-test:node22-python3'])
    assert.ok(run.includes(item), item);
  await assert.rejects(manager.approve('v9.8.0', sha, '2000-01-01T00:00:00Z'));
  await manager.approve('v9.8.0', sha, staged.testedAt);
  const state = (await new UpdateManager(options).load()).snapshot();
  assert.equal(reviewState(state), 'approved');
  state.available.sha = 'b'.repeat(40);
  assert.equal(reviewState(state), 'inconsistent');
  runtime = 'untrusted:latest';
  await assert.rejects(manager.stage('v9.8.0', sha), /Ukendt testmiljø/);
  assert.equal(manager.snapshot().approved, null);
  assert.equal(docker.length, 2);
});

test('operator preflight detects missing deploy timer and rehearsal restores the previous link on failed readiness', async t => {
  const root = await workspace(t);
  for (const version of ['9.7.0', '9.8.0']) {
    const dir = join(root, version, 'jarvis-starter');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify({ version }));
  }
  const current = join(root, 'current');
  async function select(version) {
    await symlink(version, join(root, 'next'));
    await rename(join(root, 'next'), current);
  }
  await select('9.7.0');
  const previous = await readlink(current);
  const options = { root, env: { JARVIS_UPDATE_REPO: repository }, service: async unit => unit === 'astinus.service',
    check: version => healthy(version, 8787, async url => Response.json({
      ok: version === previous || url.endsWith('/health'), version,
    })) };
  const before = await diagnose(options);
  assert.ok(before.attention && before.ready && !before.timers.length);
  await select('9.8.0');
  const candidate = await diagnose(options);
  assert.equal(candidate.ready, false);
  if (!candidate.ready) await select(previous);
  assert.ok((await diagnose(options)).ready);
  assert.equal(await readlink(current), previous);
  assert.equal(await healthy('9.8.0', 8787, async () => Response.json({ ok: true, version: previous })), false);
});
