// Read-only operator diagnostics. This process never activates a release.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPrivateStateText } from '../state-schema.mjs';
import { cleanProcessEnvironment } from '../subprocess-safety.mjs';

export function reviewState({ approved, staged, available, stageOperation }) {
  if (!approved) return 'unapproved';
  if (!staged || !available || stageOperation?.status !== 'completed' ||
      !/^v\d+\.\d+\.\d+$/.test(approved.version) || !/^[a-f0-9]{40}$/.test(approved.sha) ||
      !Number.isFinite(Date.parse(approved.approvedAt)) || !Number.isFinite(Date.parse(approved.testedAt)) ||
      staged.testedAt !== approved.testedAt || staged.testedSha !== approved.sha ||
      approved.testedSha !== approved.sha || approved.packageVersion !== approved.version.slice(1) ||
      ![staged, available, stageOperation].every(v => v.version === approved.version && v.sha === approved.sha))
    return 'inconsistent';
  return 'approved';
}

export async function healthy(version, port, get = fetch) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  for (const endpoint of ['health', 'ready']) {
    try {
      const result = await get('http://127.0.0.1:' + port + '/' + endpoint,
        { signal: AbortSignal.timeout(3000), redirect: 'error' });
      if (!result.ok) return false;
      const body = await result.json();
      if (body.ok !== true || body.version !== version) return false;
    } catch { return false; }
  }
  return true;
}

async function active(unit) {
  try {
    await promisify(execFile)('systemctl', ['is-active', '--quiet', unit],
      { env: cleanProcessEnvironment(), timeout: 5000 });
    return true;
  } catch { return false; }
}

export async function diagnose({ root = '/opt/astinus', env = process.env, service = active, check = healthy } = {}) {
  const dir = env.JARVIS_DATA_DIR || join(root, 'shared/data');
  const app = join(root, 'current/jarvis-starter');
  const { version } = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
  let state = {};
  try { state = JSON.parse(await readPrivateStateText(join(dir, 'update-state.json'))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const review = reviewState(state);
  const timers = [];
  for (const unit of ['astinus-deploy.timer', 'jarvis-deploy.timer']) if (await service(unit)) timers.push(unit);
  const running = await service('astinus.service');
  const ready = await check(version, Number(env.JARVIS_PORT || 8787));
  const pending = review === 'approved' && state.approved.packageVersion !== version;
  const repository = /^git@github\.com:[\w.-]+\/[\w.-]+\.git$/.test(env.JARVIS_UPDATE_REPO || '');
  return { version, running, ready, repository, timers, review, pending,
    stagingConfigured: Boolean(env.JARVIS_UPDATE_STAGING),
    attention: !running || !ready || !repository || timers.length !== 1 || review === 'inconsistent' || pending };
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const report = await diagnose();
    console.log(JSON.stringify(report, null, 2));
    if (report.attention) process.exitCode = 1;
  } catch {
    console.error('Cannot verify current installation or private update state.');
    process.exitCode = 2;
  }
}
