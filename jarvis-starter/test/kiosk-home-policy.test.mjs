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
  let home = {configured:true, observedAt:new Date().toISOString(), entities:[entity('media_player.kokken'),entity('media_player.stue'),{entityId:'light.stue',state:'on',friendlyName:'Stue'}]};
  let stopped=false, beforeRead=()=>{}, resultOverride=null;
  const calls=[];
  const h=createKioskAndSiriHandler({
    json:(res,status,body)=>Object.assign(res,{status,body}), bodyJson:async req=>req.body,
    authenticated:()=>false,clientIpKey:()=> 'test',checkRateLimit:()=>({allowed:true,record(){}}),
    configVault:{authenticateKioskToken:t=>t==='device'?device:null,kioskLayout:()=>layout},
    providerControl:{isStopped:()=>stopped,current:()=>({}),assertAllowed:()=>{if(stopped)throw new Error('stopped');}},
    lanAgentClient:{status:()=>({writeConfigured:true}),getConfig:async()=>({config}),homeState:async()=>{beforeRead();return home;},
      homeAction:async a=>{calls.push(a);return resultOverride || {ok:true,domain:a.domain,entityId:a.entityId,service:a.service,...(a.brightnessPct !== undefined ? {brightnessPct:a.brightnessPct} : {})};}},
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
  assert.equal((await f.action(cmd(undefined,'volume_set',{volumeLevel:0.35,expectedVolumePct:20}))).status,409);
  assert.equal((await f.action({type:'hue_scene',sceneId:'unconfigured'})).status,403);
  assert.equal((await f.action({type:'hue_light',lightId:'arbitrary',on:true})).status,403);

  const volume=await f.action(cmd(undefined,'volume_set',{volumeLevel:0.35}));
  assert.equal(volume.status,200);assert.equal(volume.body.status,'accepted');assert.equal(f.calls[1].volumeLevel,0.35);
  for(const v of [null,'0.5',-1,0.86]) assert.equal((await f.action(cmd(undefined,'volume_set',{volumeLevel:v}))).status,400);
  assert.equal((await f.action({type:'ha_action',domain:'light',entityId:'light.stue',service:'turn_on'})).status,409);
  assert.equal((await f.action({type:'ha_action',domain:'light',entityId:'light.stue',service:'turn_off'})).status,200);
  f.setConfig({allowHomeWrites:true,allowedEntityIds:['media_player.kokken']});
  assert.equal((await f.action(cmd())).status,403);
  assert.equal(f.calls.length,3);
  const grouped=fixture();
  grouped.setHome({configured:true,observedAt:new Date().toISOString(),entities:[{...entity('media_player.kokken'),groupMembers:['media_player.kokken','media_player.secret']}]});
  assert.equal((await grouped.action(cmd())).status,403);assert.equal(grouped.calls.length,0);
  grouped.setConfig({explicitHomeWriteAllowlist:true,allowHomeWrites:true,allowedEntityIds:['media_player.kokken','media_player.secret']});
  assert.equal((await grouped.action(cmd())).status,200);
  assert.deepEqual(grouped.calls[0].requiredMediaGroup,['media_player.kokken','media_player.secret']);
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

test('state-aware lights, private inventory, volume controls and read-only defaults on kiosk snapshots', async()=>{
  const { buildKioskSnapshot, normalizeKioskLayout, normalizeKioskScopes } = await import('../kiosk-controller.mjs');
  const now=new Date();
  const homeState={configured:true, observedAt:now.toISOString(), entities:[
    entity('media_player.kokken'),{entityId:'light.stue',state:'on',friendlyName:'Stue'},
    {entityId:'light.sovevaerelse',state:'off',friendlyName:'Soveværelse'},
    {entityId:'scene.hygge',state:'2026-12-29T10:00:00Z',friendlyName:'Hygge'},
  ]};
  const getHomeControl=async()=>({writeConfigured:true,explicitHomeWriteAllowlist:true,allowHomeWrites:true,allowedEntityIds:['light.stue','scene.hygge','media_player.kokken']});
  const l={pages:[{id:'p',widgets:[
    {type:'ha_action',id:'light',config:{domain:'light',service:'toggle',entityId:'light.stue'}},
    {type:'ha_action',id:'scene',config:{domain:'scene',service:'turn_on',entityId:'scene.hygge'}},
    {type:'sonos_zone',id:'m',config:{entityId:'media_player.kokken'}},
  ]}]};
  const opts={layout:l,getHomeState:async()=>homeState,getHomeControl,now};
  assert.deepEqual(normalizeKioskScopes(),['read:snapshot']);
  const snap=await buildKioskSnapshot({...opts,device:{scopes:['read:snapshot','act:smarthome']}});const [light,scene,media]=snap.layout.pages[0].tiles;
  assert.equal(snap.home,undefined);assert.equal(snap.media,undefined);
  assert.doesNotMatch(JSON.stringify(snap),/sovevaerelse|Soveværelse/);
  assert.equal(light.value,'Tændt');assert.equal(light.action.service,'turn_off');assert.equal(scene.action.service,'turn_on');
  assert.equal(media.media.controls.volumeUp.volumeLevel,0.35);
  assert.equal(media.media.controls.volumeUp.expectedVolumePct,30);
  const readonly=await buildKioskSnapshot({...opts,device:{id:'missing-scopes'}});
  assert.equal(readonly.layout.pages[0].tiles[0].action,null);
  assert.equal(readonly.layout.pages[0].tiles[2].media.controls,undefined);
  const blocked=await buildKioskSnapshot({...opts,includeMedia:true,
    getHomeState:async()=>({...homeState,entities:[{...entity('media_player.kokken'),groupMembers:['media_player.kokken','media_player.secret']}]})});
  assert.equal(blocked.media.zones[0].canControl,false);
  assert.equal(blocked.media.zones[0].groupControlBlocked,true);
  assert.doesNotMatch(JSON.stringify(blocked),/media_player.secret/);
  const old=await buildKioskSnapshot({...opts,includeMedia:true,getHomeControl:async()=>({writeConfigured:true,allowHomeWrites:true})});
  assert.equal(old.media.controlStatus,'outdated-agent');
  const owner=await buildKioskSnapshot({...opts,includeMedia:true});
  assert.equal(owner.home.targets.find(x=>x.entityId==='light.sovevaerelse').canControl,false);
  const stale=await buildKioskSnapshot({...opts,getHomeState:async()=>({...homeState,observedAt:null})});
  assert.equal(stale.layout.pages[0].tiles[0].action,null);
  assert.equal(stale.layout.pages[0].tiles[2].media.controls,undefined);
  const invalid={pages:[{widgets:[{type:'sonos_zone',config:{entityId:'bad id'}}]}]};
  assert.throws(()=>normalizeKioskLayout(invalid,{strict:true}),/Ugyldig Sonos/);
  assert.equal((await buildKioskSnapshot({...opts,layout:invalid})).layout.pages[0].tiles[0].action,null);
});

test('device track action requires advertised running capability and fresh selected target',async()=>{
  const f=fixture(), ref='a'.repeat(64);
  f.setHome({configured:true,observedAt:new Date().toISOString(),entities:[{...entity('media_player.kokken'),trackRef:ref,supportsNextTrack:true}]});
  const action=cmd(undefined,'media_next_track',{expectedTrackRef:ref});
  assert.equal((await f.action(action)).status,409);
  f.setConfig({explicitHomeWriteAllowlist:true,allowHomeWrites:true,allowedEntityIds:['media_player.kokken'],mediaTrackControl:true,homeControlRevision:3});
  assert.equal((await f.action(cmd(undefined,'media_next_track'))).status,400);
  assert.equal((await f.action(cmd(undefined,'media_previous_track',{expectedTrackRef:ref}))).status,409);
  assert.equal((await f.action(action)).status,200);
  assert.equal(f.calls[0].expectedTrackRef,ref);
  assert.equal(f.calls[0].service,'media_next_track');
  assert.equal(f.calls.length,1);
});

test('brightness route denies stale and unconfigured actions, accepts a current authorized toggle tile',async()=>{
  const f=fixture();
  const target={entityId:'light.stue',state:'on',brightnessPct:50,supportsBrightness:true,lightGroup:false};
  f.setHome({configured:true,observedAt:new Date().toISOString(),entities:[target]});
  f.setConfig({explicitHomeWriteAllowlist:true,allowHomeWrites:true,allowedEntityIds:['light.stue'],homeControlRevision:4,lightBrightnessControl:true});
  const action={type:'ha_action',domain:'light',service:'turn_on',entityId:'light.stue',brightnessPct:60,expectedBrightnessPct:50};
  assert.equal((await f.action(action)).status,403); // default widget is off-only
  f.setDevice({id:'entry',name:'Entré',scopes:['read:snapshot','act:smarthome'],layoutOverride:{pages:[{widgets:[{type:'ha_action',config:{domain:'light',entityId:'light.stue',service:'toggle'}}]}]}});
  assert.equal((await f.action({...action,expectedBrightnessPct:40})).status,409);
  assert.equal((await f.action({...action,brightnessPct:0})).status,400);
  assert.equal((await f.action({...action,expectedBrightnessPct:undefined})).status,400);
  assert.equal((await f.action(action)).status,200);
  assert.equal(f.calls[0].brightnessPct,60);
  assert.equal(f.calls[0].expectedBrightnessPct,50);
  assert.equal(f.calls.length,1);
});
