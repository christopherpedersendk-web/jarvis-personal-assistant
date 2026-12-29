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

import {GroceryMcpService,createHandleMcpSessionPool} from '../grocery-mcp-connector.mjs';
import {PassThrough} from 'node:stream';
import {EventEmitter} from 'node:events';
import {pairOfferRequest} from '../owner-tool-access.mjs';

test('10.4 owner per-store observations expire and never expose queries or error text',async()=>{
  let now=Date.now();
  const service=new GroceryMcpService({state:{},now:()=>new Date(now),callTool:async (_,args)=>{
    const [id]=args.stores;
    if(id==='nemlig') throw Object.assign(Error('SECRET'),{code:'UV_CACHE_READ_ONLY'});
    if(id==='bilkatogo') throw Object.assign(Error('SECRET'),{status:403});
    return {[id]:[]};
  }});
  await service.listOffers({query:'SECRET'});
  assert.deepEqual(service.offerStatus().map(r=>r.state),['cache_read_only','access_denied','connected']);
  assert.doesNotMatch(JSON.stringify(service.offerStatus()),/SECRET/);
  now+=300000;
  assert.ok(service.offerStatus().every(row=>row.state==='stale'));
});

test('10.4 owner older replies cannot undo newer failures, malformed offers are not a quiet result',async()=>{
  let resolveFirst;
  const service=new GroceryMcpService({state:{},callTool:()=>new Promise(resolve=>{resolveFirst=resolve;})});
  const first=service.offers();
  service.callTool=async()=>({nemlig:[{}]});
  await assert.rejects(service.offers());
  resolveFirst({nemlig:[]});
  await first;
  assert.equal(service.offerStatus()[0].state,'unavailable');
});

test('10.4 owner cache lock error is classified across chunks without stderr disclosure',async()=>{
  const pool=createHandleMcpSessionPool({env:{HANDLE_MCP_ENABLE_LIVE:'yes'},directory:'/test',command:'/uv',
    spawnProcess:()=>{
      const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
      setImmediate(()=>{
        child.stderr.write('Could not acquire lock\nSECRET Read-only file sy');
        child.stderr.write('stem (os error 30) at path /opt/astinus/.cache/uv/.tmp123');
        child.emit('close',1);
      });
      return child;
    }});
  await assert.rejects(pool.call('list_offers'),e=>e.code==='UV_CACHE_READ_ONLY' && !/SECRET|opt/.test(e.message));
  pool.close();
});

test('10.4 owner prices preserve explicit zero but reject empty or malformed values',()=>{
  const m=new GroceryMcpService({state:{},callTool:async()=>{}});
  for(const price of ['',false,-1,'abc',null,[],undefined]){
    const [row]=m.rememberProducts([{name:'Vare',id:'1',price,unit_price:price}],'nemlig');
    assert.equal(row.priceDkk,null);
    assert.equal(row.unitPriceDkk,null);
    assert.equal(row.freeGift,false);
  }
  assert.equal(m.rememberProducts([{name:'Vare',id:'2',price:0}],'nemlig')[0].priceDkk,0);
  assert.equal(pairOfferRequest('Vis fem tilbud fra Nemlig og REMA 1000 og læg i kurven'),false);
});
