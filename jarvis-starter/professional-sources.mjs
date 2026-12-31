import {createHash} from 'node:crypto';

const invalid=()=>{throw new Error('Ugyldig offentlig kilde.');};
export function instant(value) {
  if(typeof value!=='string'||!/(?:Z|[+-]\d\d:?\d\d|GMT|UTC)$/i.test(value)||!Number.isFinite(Date.parse(value))) invalid();
  return new Date(value).toISOString();
}
function title(value) {
  if(typeof value!=='string'||!value.trim()||value.length>500||/[<>\p{Cf}]/u.test(value)) invalid();
  return value.trim().replace(/\s+/gu,' ').slice(0,240);
}
function github(raw) {
  const {incidents}=JSON.parse(raw);
  if(!Array.isArray(incidents)||incidents.length>50) invalid();
  return incidents.map(event=>{
    const state=({investigating:'investigating',identified:'investigating',monitoring:'mitigated',
      resolved:'resolved',postmortem:'resolved'})[event.status];
    if(typeof state!=='string'||typeof event.id!=='string'||!/^[a-z0-9]{4,40}$/i.test(event.id)) invalid();
    const publishedAt=instant(event.created_at),updatedAt=instant(event.updated_at);
    if(updatedAt<publishedAt) invalid();
    // Statuspage severity alone does not establish a breach or a total outage.
    const components=(event.components??[]).map(c=>title(c.name));
    if(components.length>80) invalid();
    return {id:'github-'+event.id,updatedAt,occurredAt:publishedAt,title:title(event.name),state,
      type:event.components?.some(c=>c.status==='major_outage')?'outage':'degradation',
      subjects:['GitHub',...components.map(name=>/^github\b/i.test(name)?name:'GitHub '+name)],
      sources:[{label:'GitHub Status',url:'https://www.githubstatus.com/incidents/'+event.id,publishedAt}]};
  });
}

// Restricted RSS 2.0 subset. Never resolve external entities, follow links,
// process embedded HTML or treat unsupported documents as empty feeds.
function field(item,name) {
  const fields=[...item.matchAll(new RegExp('<'+name+'>([\\s\\S]*?)</'+name+'>','gi'))];
  if(fields.length!==1) invalid();
  return fields[0][1].trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/,'$1').replaceAll('&amp;','&');
}
function swedish(raw) {
  if(/<!DOCTYPE|<!ENTITY/i.test(raw)||!/<rss\b/i.test(raw)||!/<channel>/i.test(raw)||
      !/<\/channel>\s*<\/rss>\s*$/i.test(raw)) invalid();
  const items=[...raw.matchAll(/<item>([\s\S]*?)<\/item>/gi)];
  if(!items.length||items.length>250||items.length!==(raw.match(/<item\b/gi)||[]).length) invalid();
  return items.flatMap(([,item])=>{
    const heading=title(field(item,'title')),link=new URL(field(item,'link'));
    if(!['https://fi.se','https://www.fi.se'].includes(link.origin)||link.username||link.password||
        !link.pathname.startsWith('/sv/')||link.search||link.hash||link.href.length>500) invalid();
    const publishedAt=instant(field(item,'pubDate'));
    if(!/revision|revisor|tillsyn|it-risk|cyber|intern kontroll|hållbarhetsrapport|\b(?:DORA|NIS2|GDPR|ISAE|SOC)\b|dataskydd|personuppgift|AI[- ](?:förordning|styrning|risk)|outsourcing/iu.test(heading)) return [];
    const stage=/remiss/iu.test(heading)?'consultation':/förslag/iu.test(heading)?'proposal':'news';
    return [{id:'se-fi-'+createHash('sha256').update(link.href).digest('hex').slice(0,24),updatedAt:publishedAt,
      jurisdiction:'SE',stage,title:heading,deadline:null,effectiveDate:null,
      relevance:stage==='consultation'?'Gennemgå høringen og kontrollér fristen hos kilden.':'Vurder relevansen for svenske opgaver og kontrolmiljøet.',
      sources:[{label:'Finansinspektionen',url:link.href,publishedAt}]}];
  });
}
export const publicSources=[
  {id:'github',section:'incidents',name:'GitHub Status',url:'https://www.githubstatus.com/api/v2/incidents.json',parse:github},
  {id:'se-fi',section:'nordic',jurisdiction:'SE',name:'Finansinspektionen · Sverige',url:'https://www.fi.se/sv/publicerat/allt-publicerat/rss',parse:swedish},
];

const minute=60000;
export function refreshEvidence(previous,source,body,observedAt,now) {
  const at=instant(observedAt);
  if(Date.parse(at)>now || (previous?.success && at<previous.success) ||
      typeof body!=='string'||Buffer.byteLength(body)>1024*1024) invalid();
  const rows=new Map((previous?.rows||[]).map(r=>[r.id,r]));
  const seen=new Map();
  for(const entry of source.parse(body)) {
    if(entry.updatedAt>at) invalid();
    const fingerprint=createHash('sha256').update(JSON.stringify(entry)).digest('hex');
    if(seen.has(entry.id) && seen.get(entry.id)!==fingerprint) invalid();
    seen.set(entry.id,fingerprint);
    const old=rows.get(entry.id);
    if(old && entry.updatedAt<old.updatedAt) invalid();
    if(at===previous?.success && (old?.fingerprint!==fingerprint || old.verifiedAt!==at)) invalid();
    const changed=old?.fingerprint!==fingerprint;
    const change=!changed?old.change:['resolved','corrected','withdrawn'].includes(entry.state)?entry.state:old?'updated':'new';
    rows.set(entry.id,{...entry,fingerprint,change,changedAt:changed?at:old.changedAt,verifiedAt:at});
  }
  if(at===previous?.success && previous.rows.some(r=>r.verifiedAt===at && !seen.has(r.id))) invalid();
  return {success:at,rows:[...rows.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,100)};
}

// A transport receives a fixed public source ID and a signal, never the portfolio.
// Separate budgets prevent a long incident queue from starving Nordic publications.
export async function collectEvidence(cache,{sources=publicSources,read,control,clock=Date.now,budget=2,timeout=5000}) {
  const scope=control.current();
  const next=structuredClone(cache||{});
  for(const section of ['incidents','nordic']) {
    const due=sources.filter(s=>s.section===section && !(next[s.id]?.next>clock()))
      .sort((a,b)=>(next[a.id]?.attempt||'').localeCompare(next[b.id]?.attempt||'')).slice(0,budget);
    for(const source of due) {
      control.assertAllowed(scope);
      const old=next[source.id]||{}, start=clock(), attempt=new Date(start).toISOString();
      try {
        const sample=await control.controlled(async signal=>{
          const abort=AbortSignal.any([signal,AbortSignal.timeout(timeout)]);
          abort.throwIfAborted();
          return Promise.race([read(source.id,abort),new Promise((_,reject)=>
            abort.addEventListener('abort',()=>reject(Error()),{once:true}))]);
        },scope);
        const snapshot=refreshEvidence(old,source,sample.body,sample.observedAt,clock());
        next[source.id]={...snapshot,attempt,next:start+15*minute,failures:0};
      } catch {
        control.assertAllowed(scope);
        const failures=Math.min(7,(old.failures||0)+1);
        next[source.id]={...old,attempt,failures,next:start+minute*Math.min(360,5*2**(failures-1))};
      }
    }
  }
  control.assertAllowed(scope);
  return next;
}
