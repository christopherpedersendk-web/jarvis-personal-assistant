import test from 'node:test';
import assert from 'node:assert/strict';
import { createKioskOwnerReview, createKioskOwnerReviewRoutes, kioskDeviceIdentity } from '../kiosk-owner-review.mjs';
import { SecretaryCore } from '../secretary-core.mjs';
import { DurableState } from '../durable-state.mjs';
import { decisionFeed } from '../owner-review.mjs';

async function fixture() {
  let now=Date.parse('2026-12-31T12:00Z'),generation=1,stopped=false,enabled=true,allowed=true,owner=true;
  const device={id:'hall',scopes:['read:snapshot','act:approvals']},token='test-token-long-enough-123456';
  let liveDevice=kioskDeviceIdentity(device,token);
  const identity=()=>kioskDeviceIdentity(device,token);
  let basis='plan-v1';
  const reviewPreview=()=>({planId:'meal',basis,dishes:[{date:'2026-12-31',title:'Private dinner'}],shoppingList:[{name:'Potatoes',quantity:1,unit:'kg'}]});
  let disk;
  const store=new DurableState({initial:{},write:async raw=>{disk=JSON.parse(raw);}});
  const secretary=new SecretaryCore({state:store.state,save:()=>store.save(),now:()=>new Date(now),mealPreview:reviewPreview});
  await store.initialize();
  const transact=fn=>store.transact(['approvals'],fn);
  const proposal=await transact(()=>secretary.requestMealReview({planId:'meal',basis}));
  const dangerous=await transact(()=>secretary.proposeAction({kind:'purchase',title:'Purchase',description:'Private purchase'}));
  const deps={enabled:()=>enabled,allowed:()=>allowed,control:{current:()=>({generation}),assertAllowed:s=>{if(stopped || (s && s.generation!==generation))throw Object.assign(Error('stopped'),{code:'ASSISTANT_STOPPED'});}},
    deviceCurrent:d=>liveDevice?.id===d.id && liveDevice.fingerprint===d.fingerprint && liveDevice.scopes.includes('act:approvals'),
    ownerCurrent:id=>owner && id==='owner-epoch',findProposal:id=>store.state.approvals.find(p=>p.id===id),preview:reviewPreview,
    decide:(...args)=>secretary.decideAction(...args),transact,clock:()=>now};
  const svc=createKioskOwnerReview(deps);
  const start=()=>svc.start(identity());
  const authorize=code=>svc.authorize(code,proposal.id,'owner-epoch',device.id);
  return {svc,deps,proposal,dangerous,identity,device,token,start,authorize,disk:()=>disk,secretary,transact,
    change:()=>{basis='plan-v2';},expire:()=>{now+=121000;},stop:()=>{stopped=true;generation++;},resume:()=>{stopped=false;generation++;},
    revoke:()=>{liveDevice=null;},rotate:()=>{liveDevice=kioskDeviceIdentity(device,'replacement');},logout:()=>{owner=false;},
    disable:()=>{enabled=false;},privacy:()=>{allowed=false;}};
}

test('phone grants exact meal review only; locked mode leaks no details; shared durable receipt is not execution',async()=>{
  const f=await fixture(),{code}=f.start();
  assert.equal(f.svc.review(code,f.identity()).status,'locked');
  assert.doesNotMatch(JSON.stringify(f.svc.review(code,f.identity())),/Private|meal/);
  assert.throws(()=>f.svc.authorize(code,f.dangerous.id,'owner-epoch',f.device.id));
  assert.throws(()=>f.svc.authorize(code,f.proposal.id,'owner-epoch','wrong'));
  f.authorize(code);
  assert.match(f.svc.review(code,f.identity()).description,/Private dinner/);
  assert.throws(()=>f.authorize(code));
  const results=await Promise.allSettled([f.svc.decision(code,f.identity(),f.proposal.id,'approve'),f.svc.decision(code,f.identity(),f.proposal.id,'approve')]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  const receipt=results.find(x=>x.status==='fulfilled').value;
  assert.equal(receipt.executed,false);assert.equal(receipt.status,'approved_not_executed');
  const feed=decisionFeed(f.disk());
  assert.equal(feed.receipts.find(r=>r.id===receipt.receiptId).channel,'kiosk');
  assert.equal(f.disk().approvals.find(p=>p.id===f.dangerous.id).status,'pending');
});

test('rejects stale/revoked/rotated/expired/private/stopped/logged-out grants and restart',async()=>{
  for(const action of ['change','expire','revoke','rotate','logout','disable','privacy','stop']){
    const f=await fixture(),{code}=f.start();f.authorize(code);f[action]();
    if(action==='stop')f.resume();
    await assert.rejects(f.svc.decision(code,f.identity(),f.proposal.id,'approve'),undefined,action);
    assert.equal(f.disk().approvals.find(p=>p.id===f.proposal.id).status,'pending');
  }
  const f=await fixture(),{code}=f.start();f.authorize(code);
  const fresh=createKioskOwnerReview(f.deps);
  assert.throws(()=>fresh.review(code,f.identity()));
  assert.throws(()=>f.svc.review(code,{...f.identity(),id:'other'}));
  f.svc.cancel(code,f.identity());
  assert.throws(()=>f.svc.review(code,f.identity()));
});

test('competing web decision invalidates kiosk; only the existing decision is durable',async()=>{
  const f=await fixture(),{code}=f.start();f.authorize(code);
  await f.transact(()=>f.secretary.decideAction(f.proposal.id,'reject','web'));
  await assert.rejects(f.svc.decision(code,f.identity(),f.proposal.id,'approve'));
  assert.equal(decisionFeed(f.disk()).receipts.find(r=>r.id==='approval:'+f.proposal.id).channel,'web');
});

test('route boundary: HTTPS, device-only vs browser-only, CSRF, no-store, no rate-limit bypass',async()=>{
  const f=await fixture();let permitted=true;
  const route=createKioskOwnerReviewRoutes({review:f.svc,vault:{authenticateKioskToken:t=>t===f.token?f.device:null},
    secure:r=>r.secure,session:r=>r.headers.cookie==='session'?{sessionEpoch:'owner-epoch'}:null,
    sameOrigin:r=>r.headers.origin==='https://local',rate:()=>({allowed:permitted,record(){}}),ip:()=> 'local',
    json:(res,status,body,headers)=>Object.assign(res,{status,body,headers}),bodyJson:async r=>r.body});
  const call=async(path,headers,body={},secure=true)=>{
    const res={};await route({method:'POST',url:path,headers,body,secure},res,path);return res;
  };
  const base='/api/kiosk/owner-review/', phone='/api/owner/kiosk-review/authorize',device={authorization:'Bearer '+f.token},owner={cookie:'session',origin:'https://local'};
  assert.equal((await call(base+'start',device,{},false)).status,403);
  assert.equal((await call(base+'start',owner)).status,401);
  assert.equal((await call(phone,device)).status,401);
  assert.equal((await call(phone,{...owner,origin:'https://evil'})).status,401);
  permitted=false;assert.equal((await call(base+'start',device)).status,429);permitted=true;
  const started=await call(base+'start',device);assert.equal(started.status,200);
  assert.equal(started.headers['Cache-Control'],'private, no-store');
  const code=started.body.code;
  assert.equal((await call(phone,owner,{code,proposalId:f.proposal.id,deviceId:f.device.id})).status,200);
  assert.equal((await call(base+'read',device,{code})).body.status,'review');
  assert.equal((await call(base+'decision',device,{code,proposalId:f.proposal.id,decision:'reject'})).body.status,'rejected');
  assert.equal((await call(base+'decision',device,{code,proposalId:f.proposal.id,decision:'approve'})).status,409);
});
