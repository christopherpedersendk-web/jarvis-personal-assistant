import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const agentsJs = await readFile(join(root, 'public', 'view-agents.js'), 'utf8');
const html = await readFile(join(root, 'public', 'index.html'), 'utf8');

function loadSettingsIndex() {
  const sandbox = { URL, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(agentsJs, sandbox);
  return sandbox.JarvisSettingsIndex;
}

test('JarvisSettingsIndex: covers all 5 required Danish domains and every targetId exists in index.html', () => {
  const index = loadSettingsIndex();
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));

  for (const cat of ['connections', 'privacy', 'backups', 'kiosk', 'transport']) {
    const entries = index.search('', { category: cat });
    assert.ok(entries.length >= 2, `expected at least 2 entries for category ${cat}, got ${entries.length}`);
  }

  for (const entry of index.ENTRIES) {
    assert.ok(ids.has(entry.targetId), `settings index targetId #${entry.targetId} missing from index.html`);
    if (entry.expandToggleId) {
      assert.ok(ids.has(entry.expandToggleId), `expandToggleId #${entry.expandToggleId} missing from index.html`);
    }
  }
});

test('JarvisSettingsIndex: searches visible Danish labels and descriptions only, no hidden keywords, resolves hashes cleanly', () => {
  const index = loadSettingsIndex();

  for (const entry of index.ENTRIES) {
    assert.equal('keywords' in entry, false, `entry ${entry.id} must not contain hidden keywords`);
  }

  const moviaHits = index.search('movia');
  assert.ok(moviaHits.some(e => e.id === 'transport-movia'));

  const backupHits = index.search('offsite nas');
  assert.ok(backupHits.some(e => e.id === 'backup-offsite'));

  const privacyHits = index.search('privatlivsfirewall');
  assert.ok(privacyHits.some(e => e.id === 'privacy-email-firewall'));

  const kioskHits = index.search('480×320');
  assert.ok(kioskHits.some(e => e.id === 'kiosk-layout'));
  assert.ok(index.search('kiosk').some(e => e.id === 'kiosk-layout'));

  // Hidden/non-displayed keywords and synonyms must NEVER match
  for (const hiddenTerm of ['hibp', 'emdrup', 'strict', 'doctor', 'whisper', 'nødstop', '480x320']) {
    assert.equal(index.search(hiddenTerm).length, 0, `unexpected match for hidden term "${hiddenTerm}"`);
  }

  // Category/tab names that do not appear in an entry's visible label or description must not match it
  const backupWordHits = index.search('backups');
  assert.ok(backupWordHits.every(e => `${e.label} ${e.description}`.toLocaleLowerCase('da-DK').includes('backups')));
  assert.equal(backupWordHits.some(e => e.id === 'backup-recovery'), false);

  // Never matches arbitrary secret values
  assert.equal(index.search('sk-synthetic-secret-value-9999').length, 0);

  // Hash resolution
  assert.equal(index.findByHash('#movia-panel')?.tab, 'settings');
  assert.equal(index.findByHash('#offsite-backup-form')?.tab, 'security');
  assert.equal(index.findByHash('#kiosk-controller-card')?.tab, 'kiosk');
  assert.equal(index.findByHash('#nonexistent'), null);
});

