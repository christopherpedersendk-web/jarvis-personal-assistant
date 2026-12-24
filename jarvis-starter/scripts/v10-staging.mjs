// Run from the isolated candidate's jarvis-starter directory. No application import or credentials.
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const minute = 60_000;
const week = 7 * 24 * 60 * minute;
const gap = 30 * minute;
const checks = ['ci', 'installation', 'channels', 'privacy', 'plans', 'models', 'restore', 'rollback', 'integrations'];
const outcomes = ['ok', 'checkout', 'health', 'ready', 'version', 'storage', 'unreachable'];
const validSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const requireValid = condition => { if (!condition) throw new Error('Invalid candidate or evidence'); };

export async function probe(version, request = fetch) {
  for (const endpoint of ['health', 'ready']) {
    try {
      const response = await request('http://127.0.0.1:18787/' + endpoint, {
        redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' },
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return endpoint;
      }
      const result = await response.json();
      if (result?.ok !== true) return endpoint;
      if (result.version !== version) return 'version';
      if (endpoint === 'ready' && result.storage?.ready !== true) return 'storage';
    } catch { return 'unreachable'; }
  }
  return 'ok';
}

// The append-only log is local operator evidence. It is not a trusted attestation.
export function summarize(events, sha, now = Date.now()) {
  requireValid(validSha(sha));
  const owner = Object.fromEntries(checks.map(key => [key, 'pending']));
  let last = null, since = null, previous = -1, failures = 0, gaps = 0, samples = 0;
  for (const event of events) {
    requireValid(event?.sha === sha && Number.isSafeInteger(event.at) && event.at >= previous && event.at <= now);
    previous = event.at;
    if (event.kind === 'review') {
      requireValid(checks.includes(event.check) && ['pass', 'fail', 'pending'].includes(event.result));
      owner[event.check] = event.result;
      continue;
    }
    requireValid(event.kind === 'sample' && outcomes.includes(event.result));
    if (last && event.at - last.at > gap) { gaps++; since = null; }
    if (event.result !== 'ok') { failures++; since = null; }
    else since ??= event.at;
    samples++;
    last = event;
  }
  const stale = last != null && now - last.at > gap;
  const duration = since == null || stale ? 0 : last.at - since;
  const blocked = checks.filter(key => owner[key] !== 'pass');
  const status = stale ? 'stale' : last?.result || 'missing';
  const reviewable = status === 'ok' && duration >= week && !blocked.length;
  const line = [sha, 'last=' + (last ? new Date(last.at).toISOString() : 'none'), 'probe=' + status, 'samples=' + samples, 'failures=' + failures, 'gaps=' + gaps,
    'hours=' + (Math.floor(duration / (6 * minute)) / 10) + '/168',
    'open=' + (blocked.map(k => k + ':' + owner[k]).join(',') || 'none'),
    reviewable ? 'OWNER_REVIEW' : 'HOLD'].join(' | ');
  return { line, reviewable, status, duration, failures, gaps, samples, owner };
}

async function checkout(sha) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  requireValid(git('rev-parse', '--show-prefix') === 'jarvis-starter/');
  requireValid(git('rev-parse', 'HEAD') === sha && !git('status', '--porcelain', '--untracked-files=normal'));
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  requireValid(/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version));
  return version;
}

export async function run(args, { home = homedir(), identify = checkout, measure = probe,
  now = Date.now, emit = console.log, delay = sleep } = {}) {
  const [action, sha, check, result] = args;
  requireValid(['watch', 'sample', 'report', 'review'].includes(action) && validSha(sha));
  requireValid(action === 'review' ? args.length === 4 && checks.includes(check) &&
    ['pass', 'fail', 'pending'].includes(result) : args.length === 2);
  const dir = join(home, '.astinus-v10-staging');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await lstat(dir);
  requireValid(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077));
  const path = join(dir, sha + '.jsonl');
  const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDWR | constants.O_APPEND | constants.O_CREAT;
  let previousLine;
  do {
    let entry;
    if (action === 'review') entry = { kind: 'review', check, result };
    if (action === 'watch' || action === 'sample') {
      let outcome = 'checkout';
      try {
        const version = await identify(sha);
        const observed = await measure(version);
        if (await identify(sha) === version) outcome = observed;
      } catch { /* a changed or unavailable checkout breaks the observation period */ }
      entry = { kind: 'sample', result: outcome };
    }
    const file = await open(path, flags, 0o600);
    let summary;
    try {
      const info = await file.stat();
      requireValid(info.isFile() && info.nlink === 1 && info.uid === process.getuid() && !(info.mode & 0o077));
      const data = await file.readFile('utf8');
      requireValid(!data || data.endsWith('\n'));
      const events = data ? data.slice(0, -1).split('\n').map(s => JSON.parse(s)) : [];
      const at = now();
      if (entry) events.push({ ...entry, sha, at });
      summary = summarize(events, sha, at);
      if (entry) {
        await file.appendFile(JSON.stringify(events.at(-1)) + '\n');
        await file.sync();
      }
    } finally { await file.close(); }
    const change = summary.status + ':' + summary.reviewable;
    if (change !== previousLine) emit(summary.line);
    previousLine = change;
    if (action !== 'watch') return action === 'report' ? (summary.reviewable ? 0 : 2)
      : action === 'sample' && summary.status !== 'ok' ? 1 : 0;
    await delay(15 * minute);
  } while (true);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  run(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(() => {
    console.error('Check command, private evidence directory, clock and log integrity. See docs/v10/staging-evidence.md.');
    process.exitCode = 1;
  });
}
