import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { schemaVersion, stateHash } from './state-schema.mjs';

const conflict = () => Object.assign(new Error('Backup er ændret eller testen kører allerede.'), { status: 409 });
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

// Do not accept a filesystem path, replacement target or apply flag from the browser.
export function createRecoveryCentre({ backups, state, transact, save, version, env = process.env, now = () => new Date() }) {
  let busy = false;
  const reportedBuild = () => /^[a-f0-9]{40}$/.test(env.ASTINUS_BUILD_SHA || '') ? env.ASTINUS_BUILD_SHA : null;
  const latest = async () => {
    const file = (await backups.listBackups())[0];
    if (!file) return null;
    const { content } = await backups.readBackupRaw(file.filename);
    return { name: file.filename, digest: stateHash(content), createdAt: timestamp(file.createdAt) };
  };
  async function status() {
    const current = await latest();
    const last = state.restoreRehearsal;
    return {
      busy, version,
      reportedCommit: reportedBuild(),
      archive: current && { createdAt: current.createdAt, digest: current.digest },
      last: last && timestamp(last.at) ? { at: timestamp(last.at), files: last.files, schema: last.schema,
        current: !busy && !last.superseded && last.digest === current?.digest && last.version === version &&
          last.reportedCommit === reportedBuild() } : null,
    };
  }
  async function rehearse(input) {
    if (busy) throw conflict();
    if (!input || Object.keys(input).length !== 1 || typeof input.digest !== 'string')
      throw Object.assign(new Error('Vælg den aktuelle backup.'), { status: 400 });
    busy = true;
    try {
      const current = await latest();
      if (!current || current.digest !== input.digest) throw conflict();
      const reportedCommit = reportedBuild();
      // An interrupted recheck must not leave the old success looking current.
      if (state.restoreRehearsal && !state.restoreRehearsal.superseded) {
        await transact(['restoreRehearsal'], async () => {
          state.restoreRehearsal = { ...state.restoreRehearsal, superseded: true };
          await save();
        });
      }
      const dir = await mkdtemp(join(tmpdir(), 'astinus-check-'));
      let receipt;
      try {
        const restored = await backups.restoreBackup(current.name, { targetDir: dir, expectedDigest: current.digest });
        if (!restored.ok || !restored.restored.some(f => f.name === 'state.json')) throw new Error('Mangler tilstand.');
        const schema = schemaVersion(JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')));
        if ((await latest())?.digest !== current.digest || reportedBuild() !== reportedCommit) throw conflict();
        receipt = { at: now().toISOString(), digest: current.digest, files: restored.restored.length, schema, version, reportedCommit };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      await transact(['restoreRehearsal'], async () => {
        state.restoreRehearsal = receipt;
        await save();
      });
      return { ok: true, at: receipt.at, files: receipt.files };
    } finally { busy = false; }
  }
  return { status, rehearse };
}
