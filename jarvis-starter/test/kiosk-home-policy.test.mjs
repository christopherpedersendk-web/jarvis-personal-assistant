import test from 'node:test';
import assert from 'node:assert/strict';
import { createKioskAndSiriHandler } from '../routes/kiosk-and-siri.mjs';
import { UpdateManager } from '../update-manager.mjs';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const layout = { pages: [{id:'music',widgets:[
  {id:'m', type:'sonos_zone',config:{entityId:'media_player.kokken'}},
  {id:'l', type:'ha_action',config:{domain:'light',service:'turn_off',entityId:'light.stue'}}
]}]};
const entity = (id,state='playing') => ({entityId:id,state,mediaTitle:'Test track',mediaArtist:'Test artist',volumeLevel:0.3});
function fixture() {
  let device = {id:'entry',name:'Entré',scopes:['read:snapshot','act:smarthome'],layoutOverride:null};
  let config = {explicitHomeWriteAllowlist:true,allowHomeWrites:true,allowedEntityIds:['media_player.kokken','media_player.stue','light.stue']};
  let home = {configured:true, observedAt:new Date().toISOString(), entities:[entity('media_player.kokken'),entity('media_player.stue')]};
  let stopped=false, beforeRead=()=>{}, resultOverride=null;
  const calls=[];
  const h=createKioskAndSiriHandler({
    json:(res,status,body)=>Object.assign(res,{status,body}), bodyJson:async req=>req.body,
    authenticated:()=>false,clientIpKey:()=> 'test',checkRateLimit:()=>({allowed:true,record(){}}),
    configVault:{authenticateKioskToken:t=>t==='device'?device:null,kioskLayout:()=>layout},
    providerControl:{isStopped:()=>stopped,current:()=>({}),assertAllowed:()=>{if(stopped)throw new Error('stopped');}},
    lanAgentClient:{status:()=>({writeConfigured:true}),getConfig:async()=>({config}),homeState:async()=>{beforeRead();return home;},
      homeAction:async a=>{calls.push(a);return resultOverride || {ok:true,domain:a.domain,entityId:a.entityId,service:a.service};}},
    logError:()=>{},
  });
  return {calls,setDevice:d=>device=d,setConfig:c=>config=c,setHome:v=>home=v,setStopped:v=>stopped=v,
    beforeRead:f=>beforeRead=f,result:r=>resultOverride=r,
    async action(body) {const res={};await h.handleMainEdgeRoutes({method:'POST',url:'/api/kiosk/action',headers:{authorization:'Bearer device'},body},res,'/api/kiosk/action');return res;}
  };
}
const cmd=(entityId='media_player.kokken',service='media_pause',extra={})=>({type:'ha_action',domain:'media_player',entityId,service,...extra});

test('device writes require layout target, explicit LAN permission, fresh consistent status and revocation recheck',async()=>{
  const f=fixture();
  assert.equal((await f.action(cmd('media_player.stue'))).status,403);
  assert.equal((await f.action(cmd())).status,200);
  assert.equal(f.calls[0].requireExplicitAllowlist,true);
  const volume=await f.action(cmd(undefined,'volume_set',{volumeLevel:0.35}));
  assert.equal(volume.status,200);assert.equal(volume.body.status,'accepted');assert.equal(f.calls[1].volumeLevel,0.35);
  for(const v of [null,'0.5',-1,0.86]) assert.equal((await f.action(cmd(undefined,'volume_set',{volumeLevel:v}))).status,400);
  assert.equal((await f.action({type:'ha_action',domain:'light',entityId:'light.stue',service:'turn_on'})).status,403);
  assert.equal((await f.action({type:'ha_action',domain:'light',entityId:'light.stue',service:'turn_off'})).status,200);
  f.setConfig({allowHomeWrites:true,allowedEntityIds:['media_player.kokken']});
  assert.equal((await f.action(cmd())).status,403);
  assert.equal(f.calls.length,3);
  const stale=fixture();stale.setHome({configured:true,entities:[entity('media_player.kokken')]});
  assert.equal((await stale.action(cmd())).status,409);assert.equal(stale.calls.length,0);
  const revoked=fixture();revoked.beforeRead(()=>revoked.setDevice(null));
  assert.equal((await revoked.action(cmd())).status,403);assert.equal(revoked.calls.length,0);
  const unknown=fixture();unknown.result({ok:true});
  assert.equal((await unknown.action(cmd())).body.code,'KIOSK_ACTION_UNKNOWN');
  assert.equal(unknown.calls.length,1);
});

test('deployment diagnostic does not treat approval as installation and only returns matching safe receipt fields',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'astinus-deploy-receipt-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const version='v10.5.1',sha='a'.repeat(40);
  await writeFile(join(dir,'update-state.json'),JSON.stringify({approved:{version,sha}}),{mode:0o600});
  const manager=await new UpdateManager({dataDirectory:dir,stagingDirectory:join(dir,'stage'),currentVersion:'v10.5.0'}).load();
  const file=join(dir,'deployment-result.json');
  assert.equal((await manager.deploymentStatus()).status,'awaiting-receipt');
  await writeFile(file,JSON.stringify({version,sha:'b'.repeat(40),status:'installed'}));
  assert.equal((await manager.deploymentStatus()).receipt,'different-release');
  await writeFile(file,JSON.stringify({version,sha,status:'rolled-back',reasonCode:'BACKUP_FAILED',reason:'secret path'}));
  const result=await manager.deploymentStatus();
  assert.equal(result.status,'rolled-back');assert.equal(result.reasonCode,'BACKUP_FAILED');assert.doesNotMatch(JSON.stringify(result),/secret/);
  await writeFile(file,JSON.stringify({version,sha,status:'installed'}));
  assert.equal((await manager.deploymentStatus()).status,'version-mismatch');
  await rm(file);await symlink(join(dir,'update-state.json'),file);
  assert.equal((await manager.deploymentStatus()).receipt,'invalid');
});
