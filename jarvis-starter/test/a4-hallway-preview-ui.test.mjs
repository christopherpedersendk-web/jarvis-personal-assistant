import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const kioskJs = await readFile(join(root, 'public', 'agents-kiosk.js'), 'utf8');

function loadPreviewHelpers() {
  const sandbox = { URL, Intl, Date, Math, Number, String, Array, Object, Map, Set, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(kioskJs, sandbox);
  return sandbox.JarvisKioskPreview;
}

test('JarvisKioskPreview: supports all required hallway scenarios using existing snapshot fields only', () => {
  const kp = loadPreviewHelpers();
  const required = ['live', 'bus_train', 'cancellation', 'stale', 'outage', 'no_data', 'long_labels'];
  for (const id of required) {
    const scen = kp.getScenario(id);
    assert.equal(scen.id, id);
    if (id !== 'live') {
      assert.equal(scen.simulated, true);
      assert.match(scen.description, /SIMULERET/);
      assert.deepEqual(Object.keys(scen.tile).sort(), ['level', 'sub', 'title', 'value']);
    }
  }
});

test('JarvisKioskPreview: overlays transit_next without mutating layout widgets and builds full accessible text', () => {
  const kp = loadPreviewHelpers();
  const widgets = [
    { id: 'w-clock', type: 'clock_weather', title: 'Vejr & Tid', config: {} },
    { id: 'w-transit', type: 'transit_next', title: 'Næste afgang', config: {} },
  ];
  const before = JSON.stringify(widgets);

  const { scenario, tiles } = kp.resolvePreviewTiles(widgets, [], 'cancellation');
  assert.equal(scenario.simulated, true);
  assert.equal(JSON.stringify(widgets), before, 'layout widgets must remain unchanged');
  const transitTile = tiles.find(t => t.type === 'transit_next');
  assert.equal(transitTile.title, 'Aflyst 5C 08:14');
  assert.equal(transitTile.level, 'amber');
  assert.equal(transitTile.simulated, true);

  const a11y = kp.buildTileAccessibleText(transitTile);
  assert.match(a11y, /^\[SIMULERET\] Aflyst 5C 08:14/);
  assert.match(a11y, /Status: Advarsel/);

  const longTile = kp.resolvePreviewTiles(widgets, [], 'long_labels').tiles.find(t => t.type === 'transit_next');
  const longA11y = kp.buildTileAccessibleText(longTile);
  assert.match(longA11y, /Københavns Hovedbanegård/);
  assert.match(longA11y, /Nørrebro Station/);
});
