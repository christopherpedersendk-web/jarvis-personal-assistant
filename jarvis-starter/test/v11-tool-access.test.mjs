import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantTools} from '../assistant-tools.mjs';
import {allowedWithLocalMail} from '../tool-policy.mjs';
import {ownerToolAccess, toolAccess, pairedGroceryStore, groceryPair, namedPublicSearch} from '../owner-tool-access.mjs';

const context={mode:'standard',stopped:false,handleMcp:true,chatBrowser:true,skillsEnabled:true,
  gateway:{enabled:true,verified:true,checkedAt:'2026-12-28T15:56:08Z',token:'PRIVATE_MARKER'}};
test('C29 every registered definition has a safe owner projection and isolated mail never widens it',()=>{
  const seen=new Set();
  for (const row of ownerToolAccess(assistantTools,context).tools){
    assert.ok(!seen.has(row.name));seen.add(row.name);
    assert.ok(row.allowed);
    assert.equal(toolAccess(row.name,{...context,mode:'isolated_mail'}).allowed,allowedWithLocalMail(row.name));
    for (const override of [{mode:'private_local'},{mode:'other'},{stopped:true}])
      assert.equal(toolAccess(row.name,{...context,...override}).state,'blocked');
  }
  assert.equal(seen.size,assistantTools.length);
  assert.ok(seen.size>100);
  assert.equal(toolAccess('set_hue_light',context).allowed,false);
  assert.doesNotMatch(JSON.stringify(ownerToolAccess(assistantTools,context)),/PRIVATE_MARKER/);
});
test('C29 skills and configured adapters never imply successful operations',()=>{
  assert.equal(toolAccess('search_web',context).reason,'gateway_verified');
  assert.equal(toolAccess('search_web',context).state,'unverified');
  for(const [searchState,reason] of [['empty','search_no_sources'],['failed','search_failed'],['stale','search_evidence_stale'],['verified','search_sources_verified']]) {
    const result=toolAccess('search_web',{...context,gateway:{...context.gateway,searchState,searchCheckedAt:'2026-12-30T12:00:00Z'}});
    assert.equal(result.reason,reason);assert.equal(result.state,searchState==='verified'?'verified':'unverified');
    assert.equal(result.allowed,true);assert.equal(result.provider,'openclaw');
  }
  assert.equal(toolAccess('search_web',{...context,gateway:{enabled:true,verified:false}}).state,'unverified');
  assert.equal(toolAccess('run_openclaw_skill',context).state,'unverified');
  assert.equal(toolAccess('get_delivery_slots',context).state,'configured');
  assert.equal(toolAccess('get_delivery_slots',{...context,handleMcp:false}).state,'disabled');
  assert.equal(toolAccess('propose_browser_read',{...context,chatBrowser:false}).state,'disabled');
});
test('C31 only narrow store requests take the direct path',()=>{
  for (const [message,store] of [['Hvilke tilbud har Nemlig, og hvornår kan de levere?','nemlig'],
      ['Vis tilbud og afhentningstider hos REMA 1000','rema1000'],['Find offers and delivery slots at BilkaToGo','bilkatogo']])
    assert.equal(pairedGroceryStore(message),store);
  for (const message of ['Vis ikke tilbud og leveringstider hos Nemlig','Find tilbud og leveringstider hos Nemlig og REMA 1000',
      'Vis tilbud og leveringstider hos Nemlig i morgen','Bestil tilbud og leveringstider hos Nemlig'])
    assert.equal(pairedGroceryStore(message),null);
  assert.ok(namedPublicSearch('Brug OpenClaw til at finde danske nyheder'));
  assert.ok(!namedPublicSearch('Brug OpenClaw til at finde https://example.org/'));
  assert.ok(!namedPublicSearch('Brug OpenClaw til at finde nyheder og send dem'));
});
test('C31 preserve partial evidence, hide failed provider details, never list unavailable slots',async()=>{
  const calls=[];
  const answer=await groceryPair('nemlig', async (name,args)=>{
    calls.push(name);assert.equal(args.store,'nemlig');
    if(name==='list_grocery_offers') throw Error('PRIVATE_MARKER');
    return {store:args.store,slots:[{start:'2030-01-05T13:00',available:false,priceDkk:99},
      {start:'2030-01-05T11:00:00Z',available:true,priceDkk:39}]};
  },()=>{});
  assert.deepEqual(calls,['list_grocery_offers','get_delivery_slots']);
  assert.match(answer,/Tilbud kunne ikke hentes/);assert.match(answer,/39 kr/);
  assert.doesNotMatch(answer,/99 kr|PRIVATE_MARKER/);
});
test('C31 stop between steps discards late results and prevents second dispatch',async()=>{
  let stopped=false,count=0;
  await assert.rejects(groceryPair('nemlig',async()=>{count++;stopped=true;return {store:'nemlig',offers:[]};},
    ()=>{if(stopped)throw Error('stopped');}),/stopped/);
  assert.equal(count,1);
});
