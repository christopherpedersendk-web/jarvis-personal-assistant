import test from 'node:test';
import assert from 'node:assert/strict';
import {allStoreOffers,allStoreOfferQuery,formatToolStatus,asksToolStatus} from '../owner-tool-access.mjs';

test('10.4 owner status respects privacy, policy and failed connections',()=>{
  assert.equal(asksToolStatus('!værktøjer'),true);
  assert.equal(asksToolStatus('!værktøjer og bestil'),false);
  assert.match(formatToolStatus({mode:'private_local'}),/blokeret/);
  assert.match(formatToolStatus({stopped:true}),/pause/);
  const inventory={tools:[{name:'list_grocery_offers',allowed:true,state:'configured'}]};
  const status=state=>formatToolStatus(inventory,{search:'SECRET'},{connectionState:state,lastError:'SECRET'},[]);
  assert.doesNotMatch(status('unavailable'),/SECRET|lykkedes/);
  assert.match(status('expired_login'),/adgang afvist/);
  assert.match(status('stale'),/forældet/);
  assert.match(status('not_configured'),/mangler opsætning/);
});

test('10.4 owner store selection stays narrow and failures are local to the requested store',async()=>{
  const q='Brug HandleMCP til at undersøge tilbud på kylling hos alle butikker';
  for(const other of [q+' og bestil',q.replace('kylling','ikke kylling'),q.replace('alle butikker','Nemlig')])
    assert.equal(allStoreOfferQuery(other),null);
  const seen=[];
  const answer=await allStoreOffers(allStoreOfferQuery(q),async (name,{store,query,limit})=>{
    seen.push([name,store,query,limit]);
    if (store==='nemlig') throw Object.assign(Error('SECRET'),{status:403});
    if (store==='bilkatogo') throw Error('HandleMCP svarede ikke inden tidsgrænsen.');
    return {store,offers:[{name:'Kylling',priceDkk:39}]};
  },()=>{});
  assert.deepEqual(seen,['nemlig','bilkatogo','rema1000'].map(s=>['list_grocery_offers',s,'kylling',25]));
  assert.match(answer,/Nemlig.com · adgang afvist/);
  assert.match(answer,/BilkaToGo · tidsgrænsen/);
  assert.match(answer,/REMA 1000 · Kylling · 39 kr/);
  assert.doesNotMatch(answer,/SECRET/);
});

test('10.4 owner revocation stops further reads and suppresses earlier results',async()=>{
  let revoked=false,calls=0;
  await assert.rejects(allStoreOffers('kylling',async (_,args)=>{
    calls++;revoked=true;return {store:args.store,offers:[]};
  },()=>{if(revoked) throw Error('revoked');}),/revoked/);
  assert.equal(calls,1);
});
