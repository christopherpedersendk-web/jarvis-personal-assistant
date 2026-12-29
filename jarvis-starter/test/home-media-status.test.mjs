import test from 'node:test';
import assert from 'node:assert/strict';
import { asksMediaStatus, wantsDeviceControl, readMediaStatus } from '../home-media-status.mjs';
import { validateAssistantTool } from '../assistant-tools.mjs';

const control = {current: () => ({}), assertAllowed() {}};
const read = (entities, age = 0) => readMediaStatus({
  status: () => ({configured:true}),
  homeState: async () => ({entities, observedAt:new Date(Date.now() - age).toISOString()})
}, control);

test('distinguish media inventory, shopping and commands', () => {
  for (const text of ['Sonos status', 'Vis mine højttalere', 'Hvad spiller på Sonos?', 'Hvilke medieafspillere kan du se?']) {
    assert.ok(asksMediaStatus(text));
    assert.ok(!wantsDeviceControl(text));
  }
  assert.ok(!asksMediaStatus('Hvilke Sonos-højttalere er på tilbud?'));
  assert.ok(!asksMediaStatus('Sæt Sonos på pause'));
  assert.ok(wantsDeviceControl('Sæt Sonos på pause'));
  assert.ok(!wantsDeviceControl('Start ikke Sonos'));
});

test('reject pseudo-actions and mismatched domains before proposals', () => {
  const valid = {domain:'media_player', entityId:'media_player.stue', service:'media_pause'};
  for (const patch of [{service:'get_state'}, {service:'turn_on'}, {entityId:'switch.stue'}])
    assert.throws(() => validateAssistantTool('control_home_device', {...valid,...patch}), {noActionTaken:true});
  validateAssistantTool('control_home_device', valid);
});

test('only allowlisted state labels and valid media ids appear', async () => {
  const out = await read([{entityId:'media_player.stue', state:'paused', friendlyName:'secret'},
    {entityId:'media_player.bad',state:'secret'}, {entityId:'media_player.foo\nsecret'}, {entityId:'light.secret'}]);
  assert.match(out,/media_player.stue · på pause/);
  assert.match(out,/media_player.bad · ukendt/);
  assert.doesNotMatch(out,/secret|foo/);
});

test('empty, invalid, stale, unavailable and revoked data stay distinct', async () => {
  assert.match(await read([]),/Ingen medieafspillere/);
  assert.match(await read(null),/Kunne ikke hente/);
  assert.match(await read([],150000),/aktuel måling/);
  assert.match(await read([{entityId:'media_player.stue', state:'unavailable'}]),/utilgængelig/);
  let stopped = false;
  const result = await readMediaStatus({status:()=>({configured:true}), homeState:async()=>{
    stopped = true;
    return {observedAt:new Date().toISOString(), entities:[{entityId:'media_player.secret'}]};
  }}, {...control, assertAllowed(){ if (stopped) throw Error('secret'); }});
  assert.match(result,/Kunne ikke hente/);
  assert.doesNotMatch(result,/secret/);
});
