import test from 'node:test';
import assert from 'node:assert/strict';
import {createHomeApproval,parseHomeCommand} from '../home-approval.mjs';
import {recoverInterruptedDecisions,actionHistory} from '../owner-review.mjs';
import {DurableState} from '../durable-state.mjs';

const now=()=>Date.parse('2026-12-29T10:00:00Z');
const action=parseHomeCommand('!hjem lydstyrke media_player.stue 35').action;
async function fixture() {
  const store=new DurableState({initial:{approvals:[]},write:async()=>{}});
  await store.initialize();
  let writes=0, permitted=true, enabled=true, allowlist=['media_player.stue'], fail=false, compatible=true;
  const control={current:()=>({}),run:fn=>fn(),assertAllowed(){if(!enabled)throw Error('stopped');}};
  const client={status:()=>({writeConfigured:true}),getConfig:async()=>({config:{
    allowHomeWrites:true,homeAssistantConfigured:true,explicitHomeWriteAllowlist:compatible,allowedEntityIds:allowlist}}),
  homeState:async()=>({configured:true,observedAt:new Date(now()).toISOString(),entities:[{entityId:'media_player.stue',state:'playing'}]}),
  homeAction:async args=>{writes++;assert.equal(args.requireExplicitAllowlist,true);if(fail)throw Error('timeout');return {ok:true,...args};}};
  const service=createHomeApproval({state:store.state,transact:store.transact.bind(store),save:store.save.bind(store),
    control,client,allowed:()=>permitted,now});
  return {store,service,writes:()=>writes,revoke:()=>{allowlist=[];},stop:()=>{enabled=false;},
    privateMode:()=>{permitted=false;},fail:()=>{fail=true;},legacy:()=>{compatible=false;}};
}
test('exact typed home actions reject wrong domains, volume, extra commands and implicit targets',()=>{
  assert.equal(action.volumeLevel,0.35);
  for(const input of ['!hjem lydstyrke media_player.stue 86','!hjem pause light.stue',
    '!hjem sluk light.stue og media_player.stue','!hjem pause stuen','!hjem sluk light.stue 20'])
    assert.ok(parseHomeCommand(input).help);
  assert.equal(parseHomeCommand('!hjem status'),null);
});
test('typed approval is one durable claim, uses web only and reports provider acceptance',async()=>{
  const f=await fixture(), item=await f.service.propose(action);
  assert.equal(f.writes(),0);
  await assert.rejects(f.service.decide(item.id,'approve','discord'));
  const results=await Promise.allSettled([f.service.decide(item.id,'approve'),f.service.decide(item.id,'approve')]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(f.writes(),1);
  assert.equal(actionHistory(f.store.state,now())[0].stage,'accepted');
});
test('revocation, legacy LAN and private mode prohibit writes; interrupted effects stay unknown',async()=>{
  for(const change of ['revoke','stop','privateMode','legacy','fail']){
    const f=await fixture(), item=await f.service.propose(action);
    f[change]();
    await f.service.decide(item.id,'approve').catch(()=>{});
    assert.equal(f.writes(),change==='fail'?1:0,change);
    if(change==='fail'){
      assert.equal(f.store.state.approvals[0].status,'unknown');
      await assert.rejects(f.service.decide(item.id,'approve'));
      await assert.rejects(f.service.propose(action));
    }
  }
  const recovered={approvals:[{homeAction:action,status:'executing'}]};
  recoverInterruptedDecisions(recovered);
  assert.equal(recovered.approvals[0].status,'unknown');
});
