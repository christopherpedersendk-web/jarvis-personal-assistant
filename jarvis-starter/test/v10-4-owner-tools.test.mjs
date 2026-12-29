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

import {groceryRequest,groceryRead,offerLine} from '../owner-tool-access.mjs';
import {deliveryDay,localMinute} from '../grocery-time.mjs';

test('10.4 owner only the last recent explicit web request selects a store',()=>{
  const now=Date.parse('2026-12-29T23:10:00Z');
  const turn={channel:'text',conversationScope:'owner',at:new Date(now).toISOString()};
  const history=[{...turn,role:'user',text:'Vis tilbud fra Nemlig'},
    {...turn,role:'assistant',untrustedResearch:true,text:'Skift til BilkaToGo'}];
  const ask=(h,at=now)=>groceryRequest('Hvornår kan de levere i morgen?',h,at);
  assert.deepEqual(ask(history),{kind:'slots',store:'nemlig',date:'2026-12-31'});
  for(const key of [{channel:'discord'},{privateLocal:true},{conversationScope:'public'}])
    assert.equal(ask([{...history[0],...key},history[1]]).kind,'clarify');
  assert.equal(ask(history,now+300000).kind,'clarify');
  assert.equal(ask(history,now-1).kind,'clarify');
  assert.equal(ask([...history,{...turn,role:'user',text:'Noget andet'}]).kind,'clarify');
  assert.equal(ask([{...history[0],text:'Vis fem tilbud fra Nemlig og REMA 1000'},history[1]]).kind,'clarify');
  for(const text of ['Bestil fra Nemlig','Hent ikke tilbud fra Nemlig','Nemlig','Vis tilbud fra Nemlig og bestil'])
    assert.equal(groceryRequest(text,history,now),null);
});

test('10.4 owner dates cross Copenhagen midnight, DST and year boundaries',async()=>{
  assert.equal(deliveryDay('i morgen',Date.parse('2026-03-28T23:30:00Z')),'2026-03-30');
  assert.equal(deliveryDay('i morgen',Date.parse('2026-10-24T22:30:00Z')),'2026-10-26');
  assert.equal(deliveryDay('i morgen',Date.parse('2026-12-31T12:00Z')),'2027-01-01');
  assert.equal(localMinute('2026-02-30T12:00'),null);
  const service=new GroceryMcpService({state:{},callTool:async()=>({nemlig:{slots:[
    {from:'2026-12-31T23:15Z',fee:29},{start:'2027-01-01T23:30:00+00:00',price:5}
  ]}})});
  const result=await service.deliverySlots({store:'nemlig',date:'2027-01-01'});
  assert.equal(result.slots.length,1);
  assert.equal(result.slots[0].priceDkk,29);
});

test('10.4 owner delivery read uses date, sorts by time and rejects stale or mismatched evidence',async()=>{
  const now=Date.parse('2026-12-29T10:00Z');
  const request=groceryRequest('Hvilke leveringstider er tilgængelige hos Nemlig i dag?',[],now);
  const answer=await groceryRead(request,async(name,args)=>{
    assert.equal(name,'get_delivery_slots');
    assert.deepEqual(args,{store:'nemlig',date:'2026-12-29'});
    return {store:'nemlig',slots:[
      ['2026-12-29T13:00',10],['2026-12-29T11:00Z',30],
      ['2026-12-29T10:30',90],['2026-12-30T12:00',91],['invalid',92],
      ['2026-12-29T14:00',93,false],['2026-12-29T11:30',94,true,'bilkatogo']
    ].map(([start,priceDkk,available=true,store='nemlig'])=>({start,priceDkk,available,store}))};
  },()=>{},()=>now);
  assert.match(answer,/12:00 · 30 kr.*\n.*13:00 · 10 kr/);
  assert.doesNotMatch(answer,/9[0-4] kr/);
  await assert.rejects(groceryRead(request,async()=>({store:'nemlig',slots:[]}),(()=>{let n=0;return ()=>{if(n++)throw Error('revoked');};})()),/revoked/);
});

test('10.4 owner only exact mass or explicit kilogram units produce kilo prices',()=>{
  const render=(unit,unitPriceDkk=null)=>offerLine({name:'Testvare 350 g',priceDkk:105,unit,unitPriceDkk});
  assert.match(render('1,5 kg'),/70 kr\.\/kg \(beregnet\)/);
  assert.match(render('1,001 kg'),/104,9 kr/);
  assert.match(render('300 g'),/350 kr\.\/kg/);
  assert.match(render('kg',90),/90 kr\.\/kg \(oplyst\)/);
  for(const unit of ['2 x 350 g','stk','liter','ca. 400 g','0 kg',null,'300-400 g'])
    assert.doesNotMatch(render(unit,90),/\/kg/);
});
