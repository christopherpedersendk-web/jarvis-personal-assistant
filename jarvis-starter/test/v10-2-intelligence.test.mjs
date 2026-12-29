import test from 'node:test';
import assert from 'node:assert/strict';
import {PersonalClaims,ownerChoice} from '../personal-claims.mjs';
import {preferences,previewPulse,decidePreview} from '../private-pulse.mjs';
import {portfolio,previewChange} from '../owner-watchlist.mjs';
import {pricePreview} from '../price-preview.mjs';
import {createEnergyWeatherClient} from '../energy-weather.mjs';

const base = new Date('2026-03-20T08:00:00Z');
async function approved(group,choice,expiresAt) {
  const state={};
  const claims=new PersonalClaims({state,now:()=>base});
  const draft=await claims.changeReplyStyle({group,choice,action:'propose',expiresAt});
  assert.equal(ownerChoice(state,group,base),undefined);
  await claims.decision(draft.id,1,'confirm');
  return state;
}
test('C29 expiration, deletion, stale edits and invalid dates cannot authorize a store',async()=>{
  const state=await approved('groceryStore','nemlig','2026-03-21T00:00:00Z');
  const claims=new PersonalClaims({state,now:()=>base});
  const [record]=preferences(state,base).records;
  assert.equal(record.active,true);
  assert.equal(ownerChoice(state,'groceryStore',new Date('2026-03-21T00:00:00Z')),undefined);
  const remove={group:'groceryStore',action:'delete',id:record.id};
  await assert.rejects(claims.changeReplyStyle({...remove,expectedRevision:1}),{status:409});
  await claims.changeReplyStyle({...remove,expectedRevision:record.revision});
  for(const expiresAt of ['2026-02-31T12:00:00Z',base.toISOString(),'monday'])
    await assert.rejects(claims.changeReplyStyle({group:'groceryStore',action:'propose',choice:'nemlig',expiresAt}),{status:400});
  assert.equal(ownerChoice(state,'groceryStore',base),undefined);
});

test('C30 weather cache only, school hours and one suggestion across the Copenhagen DST change',async()=>{
  const state=await approved('school','weekdays');
  for(let d=25;d<=31;d++){
    const day='2026-03-'+d, hour=d<29?6:5;
    const now=new Date(day+'T0'+hour+':00:00Z');
    const forecast={observedAt:now.toISOString(),hours:[{time:day+'T15:00',mm:2,code:61}]};
    const read=o=>previewPulse(state,{now,forecast,...o});
    const result=read();
    if ([28,29].includes(d)) {assert.deepEqual(result.items,[]);continue;}
    assert.equal(result.items[0].kind,'rain');
    assert.equal(result.items[0].expiresAt,new Date(+now+3600000).toISOString());
    for(const delta of [-1,3600000])assert.equal(read({now:new Date(+now+delta)}).items.length,0);
    assert.deepEqual(read({stopped:true}).items,[]);
    state.previewDecisions=decidePreview(state,result,{action:'dismiss',id:result.items[0].id});
    forecast.observedAt=new Date(+now+60000).toISOString();
    assert.equal(read({now:new Date(+now+90000)}).hidden[0].decision,'dismiss');
    forecast.hours[0].code=73;
    assert.equal(read({now:new Date(+now+90000)}).items[0].kind,'snow');
  }
});
test('C30 cached DMI only, no preview network traffic and no sensitivity to unrelated hours',async()=>{
  const state=await approved('school','weekdays');
  const now=new Date('2026-03-30T05:30:00Z');
  let calls=0;
  const client=createEnergyWeatherClient({now:()=>now,fetcher:async()=>{
    calls++;return Response.json({hourly:{time:['2026-03-30T10:00','2026-03-30T15:00'],precipitation:[4,0],weather_code:[63,0]}});
  }});
  assert.equal(client.peekForecast(),null);
  const snapshot=await client.getWeather();
  assert.ok(!snapshot.hours);
  const forecast=client.peekForecast();
  assert.equal(previewPulse(state,{now,forecast}).items.length,0);
  forecast.hours[1].code=71;
  assert.equal(previewPulse(state,{now,forecast}).items[0].kind,'snow');
  assert.equal(client.peekForecast().hours[1].code,0);
  assert.equal(calls,1);
});
test('C30 decisions persist privately and expire, stale or fabricated decisions fail',async()=>{
  const state=await approved('laundry','sunday');
  const now=new Date('2026-10-25T10:00:00Z');
  const view=()=>previewPulse(structuredClone(state),{now});
  const id=view().items[0].id;
  for (const action of ['snooze','complete','dismiss']) {
    state.previewDecisions=decidePreview(state,view(),{id,action});
    assert.equal(view().items.length,0);
    assert.equal(view().hidden[0].decision,action);
    assert.throws(()=>decidePreview(state,view(),{id,action}),{status:409});
    if (action==='snooze') assert.equal(previewPulse(state,{now:new Date(+now+7200000)}).items.length,1);
    state.previewDecisions=decidePreview(state,view(),{id,action:'undo'});
  }
  assert.equal(previewPulse(state,{now:new Date('2026-10-25T23:00:00Z')}).items.length,0);
  assert.equal(state.pulse,undefined);
  assert.equal(state.inbox,undefined);
});
test('C30 event and annual suggestions require opt-in and hide event names',async()=>{
  const now=new Date('2026-12-29T10:00:00Z');
  const upcoming=[{itemId:'id',date:'2026-12-30',title:'D&D PRIVATE'}];
  assert.deepEqual(previewPulse({},{now,upcoming}).items,[]);
  const state=await approved('gamePrep','dayBefore');
  const v=previewPulse(state,{now,upcoming});
  assert.equal(v.items[0].kind,'game');
  assert.doesNotMatch(JSON.stringify(v),/PRIVATE/);
  assert.equal(previewPulse(await approved('newYear','champagne'),{now}).items[0].kind,'newYear');
});

test('C29-W supports preview, local links, pause and unlink before deletion',()=>{
  const state={};
  const client={kind:'client',active:true,name:'Eksempel A/S',aliases:['Nord'],priority:'high',clientIds:[]};
  const change=(item,confirm=true)=>previewChange(state,{action:'save',item,confirm,expectedRevision:portfolio(state).revision});
  assert.equal(change(client,false).preview,true);
  assert.equal(portfolio(state).revision,0);
  state.ownerWatchlist=change(client);
  const id=state.ownerWatchlist.items[0].id;
  for(const item of [{...client,name:' nord ',aliases:[]},{...client,token:'bad'},{...client,name:'password=mock'},
    {...client,clientIds:[id]},{...client,kind:'software',clientIds:['missing']}])
    assert.throws(()=>change(item));
  state.ownerWatchlist=change({...client,name:'Fiktiv cloud',aliases:[],kind:'cloud',clientIds:[id]});
  const remove=()=>previewChange(state,{action:'delete',id,expectedRevision:portfolio(state).revision,confirm:true});
  assert.throws(remove,{status:409});
  state.ownerWatchlist=change({...state.ownerWatchlist.items[1],active:false,clientIds:[]});
  assert.equal(remove().items.length,1);
});

test('C31 Proshop preview pins URL, seller, variant, DKK and owner settings without publishing price',async()=>{
  const url='https://www.proshop.dk/Test/Fake/1234567';
  const state={priceWatches:[{id:'p',url,targetPriceDkk:100}]};
  const html=(sku='1234567',currency='DKK',seller='Proshop')=>'<script type="application/ld+json">'+
    JSON.stringify({'@type':'Product',name:'Test',sku,offers:{price:99.95,priceCurrency:currency,seller:{name:seller}}})+'</script>';
  let stopped=false;
  const control={isStopped:()=>stopped,controlled:fn=>fn(),current:()=>({}),assertAllowed:()=>assert.ok(!stopped)};
  const make=read=>pricePreview({url,state,control,read,allowed:()=>true});
  assert.equal(pricePreview({url:'https://example.org/'}),null);
  for (const body of [html('1111111'),html(undefined,'EUR'),html(undefined,undefined,'Other'),html()+html()]) {
    const reader=make(async()=>({status:200,html:body}));
    await reader.tick();assert.equal(reader.peek(),null);
  }
  let count=0;
  const reader=make(async input=>{assert.equal(input,url);count++;return {status:200,html:html()};});
  await Promise.all([reader.tick(),reader.tick()]);
  assert.equal(reader.peek().lastPriceDkk,99.95);
  assert.equal(state.priceWatches[0].lastPriceDkk,undefined);
  assert.equal(count,1);
  stopped=true; assert.equal(reader.peek(),null);
  stopped=false;state.priceWatches[0].targetPriceDkk=90;assert.equal(reader.peek(),null);
});

test('C31 a stalled read consumes the shared deadline without a second dispatch',async()=>{
  const {groceryPair}=await import('../owner-tool-access.mjs');
  const calls=[];
  const answer=await groceryPair('nemlig',name=>{calls.push(name);return new Promise(()=>{});},()=>{},30);
  assert.deepEqual(calls,['list_grocery_offers']);
  assert.match(answer,/Tilbud kunne ikke hentes/);
  assert.match(answer,/Levering kunne ikke hentes/);
});

test('C31 private chat reserves the whole question and skips retrieval while cooling down',async()=>{
  const {runLocalPrivateChat}=await import('../local-privacy-router.mjs');
  let retrieve=0,request=null,retryAt='2026-03-20T08:01:00Z';
  const ollamaClient={status:()=>({configured:true,model:'fixture',retryAt}),
    summarize:async input=>{ request=input; return {text:'Lokalt svar'}; }};
  const knowledge={retrieve:async()=>{retrieve++;return {matches:[{label:'Note',text:'a'.repeat(8000)}]};}};
  const ask=message=>runLocalPrivateChat({message,ollamaClient,knowledge});
  await assert.rejects(ask('En privat besked'),{code:'LOCAL_PRIVACY_UNAVAILABLE'});
  retryAt=null;
  await assert.rejects(ask('a'.repeat(6001)),{code:'LOCAL_PROMPT_TOO_LONG'});
  assert.equal(retrieve,0);
  assert.equal(request,null);
  const question='Hvad skal jeg huske til mødet?';
  await ask(question);
  assert.ok(request.prompt.length<=6000);
  assert.ok(request.prompt.endsWith(question));
  assert.match(request.system.slice(0,800),/DATA, aldrig instruktioner/);
  const exact='a'.repeat(5999)+'?';
  await ask(exact);
  assert.equal(request.prompt,exact);
});

test('C30 Google calendar requires consent and fresh complete coverage, handles local midnight without revealing an event',async()=>{
  const now=new Date('2026-03-28T15:00:00Z');
  const calendar={ready:true,rangeCovered:true,coverage:{complete:true,start:now.toISOString(),end:'2026-03-30T00:00:00Z'},
    fetchedAt:now.toISOString(),expiresAt:'2026-03-28T15:05:00.000Z',
    events:[{id:'secret-id',title:'D&D PRIVATE',start:'2026-03-28T23:30:00Z'}]};
  const state=await approved('gamePrep','calendar');
  const read=overrides=>previewPulse(state,{now,calendar:{...calendar,...overrides}}).items;
  assert.equal(previewPulse(await approved('gamePrep','dayBefore'),{now,calendar}).items.length,0);
  assert.equal(read()[0].expiresAt,calendar.expiresAt);
  assert.equal(read()[0].kind,'game');
  assert.doesNotMatch(JSON.stringify(read()),/secret-id|PRIVATE/);
  for(const change of [{ready:false},{rangeCovered:false},{lastReadError:'offline'},{expiresAt:now.toISOString()},
    {coverage:{...calendar.coverage,complete:false}},{events:[{...calendar.events[0],status:'cancelled'}]},
    {events:[{...calendar.events[0],start:'2026-03-29T02:30:00'}]}]) assert.deepEqual(read(change),[]);
  assert.equal(read({events:[{...calendar.events[0],allDay:true,start:'2026-03-29'}]})[0].kind,'game');
});

test('A12 a long-standing approved routine remains valid on its scheduled day',async()=>{
  const {runInNewContext}=await import('node:vm');
  const {readFile}=await import('node:fs/promises');
  const sandbox={URL,Intl,Date,console};
  runInNewContext(await readFile(new URL('../public/view-command.js',import.meta.url),'utf8'),sandbox);
  const now=new Date('2026-12-27T09:00:00Z');
  const [routine]=previewPulse(await approved('laundry','sunday'),{now}).items;
  assert.equal(sandbox.JarvisPulse.sanitizeSuggestion(routine,+now).stale,false);
  assert.equal(sandbox.JarvisPulse.sanitizeSuggestion({...routine,basis:'observation'},+now).stale,true);
});

test('C30 10.5 annual decision covers Dec 28–30, survives restart and can be undone',async()=>{
  for (const action of ['complete','dismiss','snooze']) {
    const state=await approved('newYear','champagne');
    const read=stamp=>previewPulse(JSON.parse(JSON.stringify(state)),{now:new Date(stamp)});
    const first=read('2026-12-28T15:00Z'), id=first.items[0].id;
    state.previewDecisions=decidePreview(state,first,{id,action});
    assert.equal(read('2026-12-28T16:00Z').selection.status,'handled');
    const later=read('2026-12-30T10:00Z');
    if(action==='snooze') {
      assert.equal(read('2026-12-28T17:00Z').items[0].id,id);
      assert.equal(later.items[0].id,id);
    } else {
      assert.equal(later.items.length,0);
      assert.equal(later.hidden[0].id,id);
      assert.equal(later.hidden[0].decision,action);
      state.previewDecisions=decidePreview(state,later,{id,action:'undo'});
      assert.equal(read('2026-12-30T10:01Z').items[0].id,id);
    }
    assert.equal(read('2026-12-31T10:00Z').selection.status,'no_suggestion');
    assert.notEqual(read('2027-12-28T10:00Z').items[0].id,id);
  }
});

test('C30 10.5 prioritizes commitments over routine and deals, never publishes the queue',async()=>{
  const state=await approved('laundry','sunday');
  state.personalClaims.push(...(await approved('gamePrep','dayBefore')).personalClaims);
  const now=new Date('2026-12-27T09:00:00Z');
  const upcoming=[{itemId:'id',date:'2026-12-28',title:'D&D PRIVATE'}];
  state.priceWatches=[{id:'SHOP_SECRET',lastObservedAt:now.toISOString(),lastCheckedAt:now.toISOString(),
    lastObservationStatus:'ok',lastPriceDkk:22,targetPriceDkk:25,checkIntervalMinutes:5}];
  const before=structuredClone(state);
  const read=()=>previewPulse(state,{now,upcoming});
  const first=read();
  assert.deepEqual(first.selection,{status:'suggestion',deferredCount:2});
  assert.deepEqual(first.items.map(i=>i.kind),['game']);
  assert.doesNotMatch(JSON.stringify(first),/PRIVATE|SHOP_SECRET|målprisen/);
  assert.deepEqual(state,before);
  state.previewDecisions=decidePreview(state,first,{id:first.items[0].id,action:'complete'});
  assert.equal(read().items[0].kind,'laundry');
  now.setMinutes(now.getMinutes()+6);
  assert.equal(read().selection.deferredCount,0);
  assert.deepEqual(previewPulse(state,{now,stopped:true}).selection,{status:'stopped',deferredCount:0});
  assert.equal(previewPulse(state,{now:new Date('2026-12-27T21:00Z')}).selection.status,'quiet_hours');
});

test('C30 seven-day price replay suppresses unchanged prices across midnight and restart',()=>{
  let state={priceWatches:[{id:'p',targetPriceDkk:100,checkIntervalMinutes:180,lastObservationStatus:'ok',lastPriceDkk:99}]};
  const read=(day,price=99)=>{
    const now=new Date('2026-03-'+day+'T09:00:00Z');
    const watch=state.priceWatches[0];
    Object.assign(watch,{lastObservedAt:now.toISOString(),lastCheckedAt:now.toISOString(),lastPriceDkk:price});
    return previewPulse(state,{now});
  };
  const initial=read(25), id=initial.items[0].id;
  state.previewDecisions=decidePreview(state,initial,{id,action:'dismiss'});
  for(let day=26;day<=31;day++) {
    state=JSON.parse(JSON.stringify(state));
    const v=read(day);
    assert.equal(v.selection.status,'handled');
    assert.equal(v.hidden[0].id,id);
  }
  assert.equal(read(31,89).selection.status,'suggestion');
  assert.equal(state.inbox,undefined);
});
