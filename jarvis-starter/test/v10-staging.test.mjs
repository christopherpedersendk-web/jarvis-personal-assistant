import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, appendFile, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probe, summarize, run } from '../scripts/v10-staging.mjs';

const sha = 'a'.repeat(40), other = 'b'.repeat(40), interval = 900000;
const sample = (n, result = 'ok') => ({ kind: 'sample', at: n * interval, result, sha });
const week = Array.from({ length: 673 }, (_, n) => sample(n));
const end = week.at(-1).at;
const reviews = Object.keys(summarize([], sha).owner).map(check => ({ kind: 'review', at: end, sha, check, result: 'pass' }));

test('seven full days plus explicit checks permit owner review only', () => {
  assert.equal(summarize(week, sha, end).reviewable, false);
  assert.equal(summarize([...week.slice(1), ...reviews], sha, end).reviewable, false);
  const all = [...week, ...reviews];
  assert.equal(summarize(all, sha, end).reviewable, true);
  assert.equal(summarize([...all, { ...reviews[0], result: 'fail' }], sha, end).reviewable, false);
  assert.equal(summarize(all, sha, end + 2 * interval + 1).status, 'stale');
  assert.equal(summarize(all, sha, end + 2 * interval + 1).reviewable, false);
});

test('outage, gap, changed build, future record and backward clock cannot fake a healthy week', () => {
  const absent = summarize([...week.slice(0, 670), sample(672)], sha, end);
  assert.equal(absent.gaps, 1);
  assert.equal(absent.duration, 0);
  const outage = summarize([...week.slice(0, 671), sample(671, 'unreachable'), sample(672)], sha, end);
  assert.equal(outage.failures, 1);
  assert.equal(outage.duration, 0);
  assert.throws(() => summarize(week, other, end));
  assert.throws(() => summarize(week, sha, end - 1));
  assert.throws(() => summarize([sample(1), sample(0)], sha, end));
  assert.throws(() => summarize([sample(1, 'maybe')], sha, end));
});

test('loopback probes require both exact versions and ready storage without authentication or redirects', async () => {
  const healthy = { ok: true, version: '9.12.0', storage: { ready: true } };
  const endpoints = [];
  const request = async (url, opts) => {
    endpoints.push(url);
    assert.equal(opts.redirect, 'error');
    assert.deepEqual(opts.headers, { accept: 'application/json' });
    return Response.json(healthy);
  };
  assert.equal(await probe('9.12.0', request), 'ok');
  assert.deepEqual(endpoints, ['http://127.0.0.1:18787/health', 'http://127.0.0.1:18787/ready']);
  assert.equal(await probe('9.11.0', request), 'version');
  assert.equal(await probe('9.12.0', async () => Response.json({ ...healthy, storage: {} })), 'storage');
  assert.equal(await probe('9.12.0', async () => new Response('', { status: 503 })), 'health');
  assert.equal(await probe('9.12.0', async url => url.endsWith('ready') ? new Response('', {status: 503}) : Response.json(healthy)), 'ready');
  assert.equal(await probe('9.12.0', async () => { throw Error('private data'); }), 'unreachable');
});

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'astinus-observer-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const lines = [];
  const opts = { home, emit: line => lines.push(line), identify: async () => '9.12.0', measure: async () => 'ok' };
  return { opts, lines, log: join(home, '.astinus-v10-staging', sha + '.jsonl') };
}

test('restart keeps private history, isolates revisions and refuses incomplete or linked evidence', async t => {
  const { opts, lines, log } = await fixture(t);
  assert.equal(await run(['sample', sha], opts), 0);
  assert.equal(await run(['review', sha, 'privacy', 'pass'], opts), 0);
  assert.equal(await run(['report', sha], opts), 2);
  assert.doesNotMatch(lines.at(-1), /privacy:/);
  assert.match(lines.at(-1), /samples=1/);
  assert.equal(await run(['report', other], opts), 2);
  assert.match(lines.at(-1), /samples=0.*privacy:pending/);
  assert.equal((await stat(log)).mode & 0o777, 0o600);
  await assert.rejects(run(['review', sha, 'unknown', 'pass'], opts));
  await assert.rejects(run(['sample', '../other'], opts));
  await appendFile(log, '{');
  await assert.rejects(run(['sample', sha], opts));
  await unlink(log);
  await symlink(log.replace(sha, other), log);
  await assert.rejects(run(['sample', sha], opts));
});

test('watch emits only transitions and records a checkout changing mid-probe without private details', async t => {
  const { opts, lines, log } = await fixture(t);
  let count = 0, calls = 0;
  opts.identify = async () => { if (++calls === 6) throw Error('private data'); return '9.12.0'; };
  opts.delay = async ms => { assert.equal(ms, interval); if (++count === 3) throw Error('stop'); };
  await assert.rejects(run(['watch', sha], opts), /stop/);
  assert.equal(lines.length, 2);
  assert.match(lines.at(-1), /probe=checkout.*samples=3/);
  assert.doesNotMatch(await readFile(log, 'utf8'), /private data/);
});
