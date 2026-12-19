import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanProcessEnvironment, runBoundedProcess } from './subprocess-safety.mjs';
import { withMovia } from './movia.mjs';

const script = fileURLToPath(new URL('./movia.py', import.meta.url));
const provisioned = '/opt/astinus/shared/movia-runtime/current/bin/python';
const binary = process.env.ASTINUS_MOVIA_PYTHON || (existsSync(provisioned) ? provisioned : 'python3');
const args = (mode, ...files) => ['-I', script, mode, '-', ...files];
const env = () => cleanProcessEnvironment();
const maxZip = 512 * 1024 ** 2;

class SetupError extends Error {}
function check(ok, message) {
  if (!ok) throw new SetupError(message);
}

async function worker(mode, input, ...files) {
  const long = ['inspect', 'import'].includes(mode);
  const result = await runBoundedProcess(binary, args(mode, ...files), {
    environment: env(), input: JSON.stringify(input), timeoutMs: long ? 900000 : 35000, maxOutputBytes: 512000,
  });
  check(!result.unavailable, 'Python 3 mangler på serveren.');
  check(result.ok, long ? 'Kontrollér ZIP, stoppested, retning og gyldige køredage.' : 'Kontrollér adgang, abonnement og afgangskobling.');
  const data = mode === 'import' ? {} : JSON.parse(result.output);
  check(!data.missing, 'Serveren mangler azure-identity og azure-servicebus.');
  return data;
}

function credentials(input, old) {
  const result = {};
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const entity = /^[a-z0-9][a-z0-9_.-]{0,259}$/i;
  for (const [k, pattern] of Object.entries({ tenant: uuid, client: uuid, namespace: /^[a-z0-9][a-z0-9-]{4,48}[a-z0-9]\.servicebus\.windows\.net$/i,
    topic: entity, subscription: entity, secret: /^[^\s\x00-\x1f]{1,2048}$/ })) {
    const value = input[k] || old[k];
    check(typeof value === 'string' && pattern.test(value), 'Kontrollér feltet ' + k + '.');
    result[k] = value;
  }
  return result;
}

async function upload(req, path) {
  check(req.headers['content-type'] === 'application/zip' && Number(req.headers['content-length']) <= maxZip,
    'Vælg en ZIP på højst 512 MB.');
  const tmp = path + '.part';
  const file = await open(tmp, 'w', 0o600);
  try {
    let n = 0;
    for await (const chunk of req) {
      n += chunk.length;
      check(n <= maxZip, 'ZIP er for stor.');
      await file.writeFile(chunk);
    }
    check(n > 0 && n === Number(req.headers['content-length']), 'Ufuldstændig ZIP.');
    await file.close();
    await rename(tmp, path);
  } finally {
    await file.close();
    await rm(tmp, { force: true });
  }
}

export function createMoviaSettings({ vault, dir, provider, stopped, run = worker, launch = spawn }) {
  const source = join(dir, 'source.zip');
  const board = join(dir, 'bus.json');
  const config = () => vault.moviaInternal();
  let listener, busy = false, job = {}, proof;
  const client = () => config().board
    ? withMovia(provider, dir, Boolean(listener), process.env.ASTINUS_MOVIA_DIR || dir)
    : withMovia(provider);
  const transit = { ...provider, status: () => client().status(), nextNear: o => client().nextNear(o) };

  function stop() {
    listener?.kill('SIGKILL');
    listener = null;
  }

  function start() {
    const c = config();
    if (listener || !c.enabled || !c.board || stopped()) return;
    const child = launch(binary, args('listen', dir), {
      env: env(), shell: false, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true,
    });
    listener = child;
    const clear = () => { if (child === listener) listener = null; };
    child.on('error', clear);
    child.once('close', clear);
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ ...c, verified: true }));
  }

  async function disable(next) {
    await vault.setMovia({ ...next, enabled: false });
    proof = null;
    stop();
    await rm(join(dir, 'live.json'), { force: true });
  }

  function background(work) {
    job = { pending: true };
    work().then(result => { job = result; }, err => {
      job = { failure: err instanceof SetupError ? err.message : 'Behandling af køreplanen mislykkedes.' };
    });
  }

  function status() {
    const c = config();
    return { saved: Boolean(c.secret), board: Boolean(c.board), enabled: Boolean(c.enabled), running: Boolean(listener),
      verified: Boolean(proof && proof.expires > Date.now()), ...job };
  }

  async function action(name, input, req) {
    const c = config();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (name === 'save') {
      await disable({ board: c.board, ...credentials(input, c) });
    } else if (name === 'clear') {
      await disable({ board: c.board });
    } else if (name === 'disable') {
      await disable(c);
    } else if (name === 'upload') {
      await upload(req, source);
      job = {};
    } else if (name === 'search') {
      check(typeof input.query === 'string' && input.query.trim().length >= 2, 'Skriv mindst to tegn.');
      background(async () => ({ choices: await run('inspect', { query: input.query.trim() }, source) }));
    } else if (name === 'import') {
      const stop = {};
      for (const key of ['stop', 'quay', 'direction', 'line', 'label', 'name', 'destination']) {
        const value = input[key] || '';
        check(typeof value === 'string' && value.length <= 256 && (value.trim() || ['name','destination'].includes(key)),
          'Kontrollér stoppested, perron, retning og linje.');
        stop[key] = value.trim();
      }
      background(async () => {
        const tmp = board + '.next';
        await run('import', stop, source, tmp);
        const { version } = JSON.parse(await readFile(tmp, 'utf8'));
        await disable({ ...config(), mapping: [] });
        await rename(tmp, board);
        await vault.setMovia({ ...config(), board: version });
        return { imported: true };
      });
    } else if (['connect', 'match', 'choices'].includes(name)) {
      check(!stopped(), 'ASTINUS er stoppet.');
      const access = credentials({}, c);
      if (name === 'choices') {
        check(c.board && !c.enabled, 'Importér køreplanen og slå live fra før valg.');
        const { planned, calls } = await run('choices', access, dir);
        return { planned, calls };
      }
      if (name === 'connect') {
        check((await run(name, access, dir)).connected, 'Ingen forbindelse.');
      } else {
        proof = null;
        check(c.board && !c.enabled, 'Importér køreplanen og slå live fra før test.');
        const mapping = input.mapping;
        check(Array.isArray(mapping) && mapping.length && mapping.every(row => Array.isArray(row) &&
          row.length === 6 && row.every(v => typeof v === 'string' && v.trim())), 'Angiv seks felter pr. kobling.');
        const match = await run(name, { ...access, mapping }, dir);
        check(match.matched && match.version === c.board, 'Ingen frisk, entydig afgang i de første 50 beskeder.');
        proof = { mapping, expires: Date.now() + 300000 };
        return { ...status(), matches: match.matches };
      }
    } else if (name === 'enable') {
      check(!stopped() && proof?.expires > Date.now(), 'Test live-data igen før aktivering.');
      await vault.setMovia({ ...c, enabled: true, mapping: proof.mapping });
      proof = null;
      start();
    } else throw new SetupError('Ukendt handling.');
    return status();
  }

  async function handle(req, res, name, { json, bodyJson, preview }) {
    try {
      if (req.method === 'GET' && name === 'status') return json(res, 200, status());
      if (req.method === 'GET' && name === 'preview') return json(res, 200, await preview());
      if (req.method !== 'POST') return json(res, 405, { error: 'Ugyldig metode.' });
      check(!busy && !job.pending, 'Afvent den aktuelle behandling.');
      busy = true;
      try {
        const input = name === 'upload' ? {} : await bodyJson(req, 64000);
        return json(res, 200, await action(name, input, req));
      } finally { busy = false; }
    } catch (error) {
      return json(res, 400, { error: error instanceof SetupError ? error.message : 'Kunne ikke gennemføre Movia-handlingen.' });
    }
  }

  return { transit, handle, stop, sync: () => stopped() ? stop() : start() };
}
