import {randomUUID} from 'node:crypto';

const commands = {
  pause:['media_player','media_pause'], afspil:['media_player','media_play'],
  lydstyrke:['media_player','volume_set'], 'tænd':['light','turn_on'],
  sluk:['light','turn_off'], scene:['scene','turn_on'],
};
const invalid = message => Object.assign(new Error(message), {status:409});
const help = 'Brug !hjem pause media_player.stue, !hjem afspil media_player.stue, !hjem lydstyrke media_player.stue 35, !hjem tænd light.stue, !hjem sluk light.stue eller !hjem scene scene.aften. Brug !hjem status til enheds-ID’er.';

function validAction(action) {
  return action && Object.values(commands).some(([domain,service])=>action.domain===domain && action.service===service) &&
    typeof action.entityId==='string' && /^[a-z_]+\.[a-z0-9_]{1,120}$/u.test(action.entityId) &&
    action.entityId.startsWith(action.domain+'.') &&
    (action.service==='volume_set' ? Number.isFinite(action.volumeLevel) && action.volumeLevel>=0 && action.volumeLevel<=0.85 :
      action.volumeLevel===undefined);
}

export function parseHomeCommand(message) {
  const text=message.trim().replace(/\s+/gu,' ');
  if (!/^!hjem(?: |$)/iu.test(text) || /^!hjem status[?.!]?$/iu.test(text)) return null;
  const match=/^!hjem (pause|afspil|lydstyrke|tænd|sluk|scene) ([a-z_]+\.[a-z0-9_]{1,120})(?: (\d{1,2}))?$/u.exec(text);
  if (!match) return {help};
  const [,command,entityId,volume]=match;
  const [domain,service]=commands[command];
  if ((command==='lydstyrke') !== (volume!==undefined)) return {help};
  const action={domain,service,entityId,...(volume!==undefined?{volumeLevel:Number(volume)/100}:{})};
  return validAction(action)?{action}:{help};
}

// Typed approvals are created only by the explicit owner-web command, not
// the generic proposal API or model. No empty allowlist means "all devices".
export function createHomeApproval({state,transact,save,client,control,allowed,now=Date.now}) {
  const find=id=>state.approvals.find(row=>row.id===id && row.homeAction);
  const check=scope=>{
    control.assertAllowed(scope);
    if (!allowed()) throw invalid('Smart Home er ikke tilladt i denne chattilstand.');
  };
  async function preflight(action,scope) {
    check(scope);
    if (!validAction(action) || !client.status().writeConfigured) throw invalid('Ugyldig handling eller manglende LAN-skriveadgang.');
    const {config}=await client.getConfig();
    check(scope);
    if (config?.explicitHomeWriteAllowlist!==true || config.allowHomeWrites!==true || config.homeAssistantConfigured!==true ||
        !Array.isArray(config.allowedEntityIds) || !config.allowedEntityIds.includes(action.entityId))
      throw invalid('Enheden skal være eksplicit tilladt til skrivning i Hjem.');
    const snapshot=await client.homeState();
    check(scope);
    const age=now()-Date.parse(snapshot?.observedAt);
    if (snapshot?.configured!==true || snapshot.ok===false || !Number.isFinite(age) || age< -30000 || age>120000 ||
        !snapshot.entities?.some(row=>row.entityId===action.entityId && !['unknown','unavailable'].includes(row.state)))
      throw invalid('Enheden kunne ikke bekræftes med en aktuel måling.');
  }
  async function propose(action) {
    const scope=control.current();
    return control.run(async()=>{
      await preflight(action,scope);
      return transact(['approvals'],async()=>{
        check(scope);
        if (state.approvals.some(row=>row.homeAction?.entityId===action.entityId &&
          (row.status==='executing' || row.status==='unknown' || row.status==='pending' && Date.parse(row.expiresAt)>now())))
          throw invalid('Enheden har allerede et åbent eller uafklaret forslag. Gennemgå det først.');
        if (state.approvals.length>=100 && state.approvals.at(-1)?.homeAction &&
            ['pending','executing','unknown'].includes(state.approvals.at(-1).status))
          throw invalid('Handlingshistorikken kræver gennemgang.');
        const item={id:randomUUID(),kind:'other',title:'Smart Home: '+action.entityId,
          description:action.service+(action.volumeLevel===undefined?'':' · '+Math.round(action.volumeLevel*100)+' %')+
            ' · Godkendelse i ejerens webvisning sender én anmodning til Home Assistant.',
          homeAction:structuredClone(action),status:'pending',createdAt:new Date(now()).toISOString(),
          expiresAt:new Date(now()+10*60000).toISOString()};
        state.approvals=[item,...state.approvals].slice(0,100);
        await save();
        return item;
      });
    },scope);
  }
  async function decide(id,decision,channel='web') {
    if(channel!=='web'||!['approve','reject'].includes(decision)) throw invalid('Brug ejerens webvisning til denne beslutning.');
    const scope=control.current();
    return control.run(async()=>{
      // Claim and persist before dispatch. A concurrent click cannot claim again.
      const item=await transact(['approvals'],async()=>{
        const row=find(id);
        if(!row||row.status!=='pending'||!(Date.parse(row.expiresAt)>now()))
          throw invalid('Forslaget er udløbet eller allerede behandlet.');
        if(decision==='approve') check(scope);
        row.status=decision==='approve'?'executing':'rejected';
        row.decisionChannel='web';row.decidedAt=new Date(now()).toISOString();
        await save();return structuredClone(row);
      });
      if(decision==='reject')return item;
      let status='stopped',attempted=false;
      try {
        await preflight(item.homeAction,scope);
        check(scope);
        if (!(Date.parse(item.expiresAt)>now())) throw invalid('Forslaget er udløbet.');
        attempted=true;
        const result=await client.homeAction({...item.homeAction,requireExplicitAllowlist:true});
        check(scope);
        if(result?.ok!==true || result.entityId!==item.homeAction.entityId ||
          result.domain!==item.homeAction.domain || result.service!==item.homeAction.service) throw Error();
        // Provider acceptance, not proof that the physical device responded.
        status='executed';
      } catch {
        if(attempted)status='unknown';
      }
      return transact(['approvals'],async()=>{
        const row=find(id);
        if(!row||row.status!=='executing') throw invalid('Udfald skal kontrolleres manuelt.');
        row.status=status;
        row.finishedAt=new Date(now()).toISOString();
        await save();return structuredClone(row);
      });
    },scope);
  }
  return {propose,decide};
}
