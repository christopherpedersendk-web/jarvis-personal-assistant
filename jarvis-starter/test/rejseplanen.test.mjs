import test from 'node:test';
import assert from 'node:assert/strict';
import { createRejseplanenClient } from '../rejseplanen.mjs';
import { DurableState } from '../durable-state.mjs';
import { ProviderControl } from '../provider-control.mjs';

async function createControl() {
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  return new ProviderControl({ state: store.state, save: () => store.save(), transact: (...a) => store.transact(...a) });
}

test('finds nearby stops and live bus/train departures with real-time delay calculation', async () => {
  const control = await createControl();
  const requests = [];
  const client = createRejseplanenClient({
    env: {
      REJSEPLANEN_API_KEY: 'test-rejseplanen-secret-key',
      REJSEPLANEN_DEFAULT_LAT: '55.7306',
      REJSEPLANEN_DEFAULT_LON: '12.5673',
    },
    control,
    fetcher: async url => {
      const parsed = new URL(url);
      requests.push(parsed.pathname);
      assert.equal(parsed.searchParams.get('accessId'), 'test-rejseplanen-secret-key');
      assert.equal(parsed.searchParams.get('format'), 'json');
      if (parsed.pathname.endsWith('location.nearbystops')) {
        return Response.json({
          stopLocationOrCoordLocation: [
            { StopLocation: { extId: '8600655', name: 'Hellerup St.', dist: 240, lat: 55.7306, lon: 12.5673 } },
          ],
        });
      }
      if (parsed.pathname.endsWith('departureBoard')) {
        return Response.json({
          Departure: [
            {
              name: 'S-tog A',
              direction: 'København H',
              stop: 'Hellerup St.',
              stopExtId: '8600655',
              date: '2026-12-02',
              time: '08:10:00',
              rtDate: '2026-12-02',
              rtTime: '08:13:00',
              track: '2',
              ProductAtStop: { catOutL: 'S-Tog' },
            },
            {
              name: 'Bus 1A',
              direction: 'Avedøre St.',
              stop: 'Hellerup St.',
              stopExtId: '8600655',
              date: '2026-12-02',
              time: '08:07:00',
              cancelled: true,
              ProductAtStop: { catOutL: 'Bus' },
            },
          ],
        });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  assert.equal(client.status().configured, true);
  assert.equal(client.status().hasDefaultLocation, true);

  const result = await client.nextNear();
  assert.equal(result.mode, 'nearby');
  assert.equal(result.stops[0].name, 'Hellerup St.');
  assert.equal(result.stops[0].distanceMeters, 240);
  assert.equal(result.departures.length, 2);
  assert.equal(result.departures[0].line, 'Bus 1A');
  assert.equal(result.departures[0].cancelled, true);
  assert.equal(result.departures[1].line, 'S-tog A');
  assert.equal(result.departures[1].delayMinutes, 3);
  assert.equal(result.departures[1].effectiveTime, '08:13');
  assert.equal(result.departures[1].track, '2');
});

test('redacts API key from errors, validates inputs, and respects ProviderControl global stop', async () => {
  const control = await createControl();
  const unconfigured = createRejseplanenClient({ env: {}, control });
  assert.equal(unconfigured.status().configured, false);
  await assert.rejects(unconfigured.nextNear(), /ikke konfigureret/);

  const client = createRejseplanenClient({
    env: { REJSEPLANEN_API_KEY: 'super-secret-rp-key-9999' },
    control,
    fetcher: async () => Response.json({ errorText: 'Invalid key super-secret-rp-key-9999' }),
  });

  await assert.rejects(
    client.departures('8600655'),
    error => !error.message.includes('super-secret-rp-key-9999')
  );
  await assert.rejects(client.nearbyStops({ lat: 999, lon: 12 }), /breddegrad/);

  await control.stop(true);
  await assert.rejects(client.searchStops('Hellerup'));
});

test('falls back to default Emdrup St. stop search when no coordinates or stopId are configured', async () => {
  const control = await createControl();
  const seen = [];
  const client = createRejseplanenClient({
    env: { REJSEPLANEN_API_KEY: 'test-rejseplanen-key' },
    control,
    fetcher: async url => {
      const parsed = new URL(url);
      seen.push({ path: parsed.pathname, input: parsed.searchParams.get('input'), id: parsed.searchParams.get('id') });
      if (parsed.pathname.endsWith('location.name')) {
        return Response.json({
          stopLocationOrCoordLocation: [
            { StopLocation: { extId: '8600807', name: 'Emdrup St.', lat: 55.7201, lon: 12.5413 } },
          ],
        });
      }
      if (parsed.pathname.endsWith('departureBoard')) {
        return Response.json({
          Departure: [
            {
              name: 'S-tog B',
              direction: 'Farum St.',
              stop: 'Emdrup St.',
              stopExtId: '8600807',
              date: '2026-12-02',
              time: '08:20:00',
              track: '1',
              ProductAtStop: { catOutL: 'S-Tog' },
            },
          ],
        });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  assert.equal(client.status().defaultStopQuery, 'Emdrup St.');
  assert.equal(client.status().hasDefaultLocation, false);
  assert.equal(client.status().hasDefaultStop, false);

  const result = await client.nextNear();
  assert.equal(result.mode, 'default-search');
  assert.equal(result.stops[0].name, 'Emdrup St.');
  assert.equal(result.departures.length, 1);
  assert.equal(result.departures[0].line, 'S-tog B');
  assert.equal(seen[0].input, 'Emdrup St.');
  assert.equal(seen[1].id, '8600807');
});

