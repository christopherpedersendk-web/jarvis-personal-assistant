import test from 'node:test';
import assert from 'node:assert/strict';
import { PriceWatchService, createDailyBriefingExtras } from '../proactive-monitors.mjs';
import { PulseEngine } from '../pulse-engine.mjs';

const options = {title:'Biograf',url:'https://example.org/tickets',targetPriceDkk:90,checkIntervalMinutes:30};
async function setup() {
  const state = {};
  const clock = {time:Date.parse('2026-10-25T00:50:00Z')};
  const now = () => new Date(clock.time);
  const notices = [];
  const service = new PriceWatchService({state, now, save:async()=>{}, transact:(_,fn)=>fn(),
    notify:async(...args)=>notices.push(args), checker:async()=>({priceDkk:80})});
  const pulse = new PulseEngine({state});
  const brief = createDailyBriefingExtras({priceWatchService:service,now});
  const check = async expected => {
    assert.equal(pulse.snapshot(now()).items.some(x=>x.kind==='price-watch'),expected);
    assert.equal((await brief('daily')).some(x=>x.source?.kind==='price-watch'),expected);
  };
  const {id} = await service.add(options);
  return {clock,service,check,notices,id,state};
}

test('C30 Pulse and daily prices expire across Copenhagen clock rollback and recover without duplicate alerts',async()=>{
  const {service,clock,check,notices,state} = await setup();
  Object.assign(state.priceWatches[0],{lastCheckedAt:new Date(clock.time).toISOString(),lastPriceDkk:80});
  await check(false);
  await service.tick({force:true});
  await check(true);
  clock.time += 30*60000;
  await check(false);
  await service.tick();
  await check(true);
  assert.equal(notices.length,1);
});

test('C30 unavailable and failed attempts preserve last good time without restating an old deal',async()=>{
  const {service,clock,check} = await setup();
  await service.tick();
  const first = service.list()[0].lastObservedAt;
  for (const priceDkk of [null,NaN,-1,'1',undefined]) {
    clock.time += 1000;
    service.checker = async()=>{ if (priceDkk===undefined) throw Error('offline'); return {priceDkk}; };
    await service.tick({force:true});
    await check(false);
    assert.equal(service.list()[0].lastObservedAt,first);
    assert.equal(service.list()[0].lastPriceDkk,80);
  }
});

for (const action of ['remove','retarget','stop']) test('C30 ignores pending read after '+action,async()=>{
  const {service,check,id,notices} = await setup();
  service.checker = async()=>{
    if (action==='remove') await service.remove(id);
    if (action==='retarget') await service.add({...options,targetPriceDkk:70});
    if (action==='stop') service.control={isStopped:()=>true};
    return {priceDkk:80};
  };
  assert.deepEqual(await service.tick(),[]);
  assert.equal(notices.length,0);
  assert.ok(!service.list()[0]?.lastCheckedAt);
  await check(false);
});
