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
function statuspage(raw,{id,name,origin}) {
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
    return {id:id+'-'+event.id,updatedAt,occurredAt:publishedAt,title:title(event.name),state,
      type:event.components?.some(c=>c.status==='major_outage')?'outage':'degradation',
      subjects:[name,...components.map(component=>component.toLowerCase().startsWith(name.toLowerCase()+' ')?component:name+' '+component)],
      sources:[{label:name+' Status',url:origin+'/incidents/'+event.id,publishedAt}]};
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
  {id:'github',section:'incidents',name:'GitHub Status',url:'https://www.githubstatus.com/api/v2/incidents.json',subjects:['github'],linkAllowed:u=>u.origin==='https://www.githubstatus.com' && /^\/incidents\/[a-z0-9]+$/i.test(u.pathname),parse:raw=>statuspage(raw,{id:'github',name:'GitHub',origin:'https://www.githubstatus.com'})},
  {id:'se-fi',section:'nordic',jurisdiction:'SE',name:'Finansinspektionen · Sverige',url:'https://www.fi.se/sv/publicerat/allt-publicerat/rss',linkAllowed:u=>['www.fi.se','fi.se'].includes(u.host) && u.pathname.startsWith('/sv/'),parse:swedish},
];

// Fixed publisher-specific URL boundaries, restricted Atom/RSS subsets.
// Never consume summary HTML, embedded resources or external entities.
const nordicRelevant=/audit|assurance|accounting|financial report|sustainability report|regulat|supervis|cyber|operational resilience|outsourcing|revision|revisor|regnskab|bæredygtighed|it[- ]risik|databeskyttelse|tilsyn|taksonomi|\b(?:DORA|NIS2|GDPR|ISAE|SOC|AI)\b/iu;
const nordicRow=(source,heading,link,updatedAt,publishedAt,stage)=>({
  id:source.id+'-'+createHash('sha256').update(link.href).digest('hex').slice(0,24),updatedAt,
  jurisdiction:source.jurisdiction,stage,title:heading,deadline:null,effectiveDate:null,
  relevance:stage==='consultation'?'Gennemgå høringen og kontrollér den aktuelle frist hos kilden.':'Vurder relevansen for revision, assurance og kontrolmiljø.',
  sources:[{label:source.name,url:link.href,publishedAt}]
});
function checkedLink(raw,source) {
  const link=new URL(raw);
  if(link.protocol!=='https:'||link.username||link.password||link.search||link.hash||link.href.length>500||!source.linkAllowed(link)) invalid();
  return link;
}
function atom(raw,source) {
  if(/<!DOCTYPE|<!ENTITY/i.test(raw)||!/<feed\b[^>]*xmlns="http:\/\/www.w3.org\/2005\/Atom"/i.test(raw)||!/<\/feed>\s*$/i.test(raw)) invalid();
  const entries=[...raw.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)];
  if(!entries.length||entries.length>250||entries.length!==(raw.match(/<entry\b/gi)||[]).length) invalid();
  return entries.flatMap(([,entry])=>{
    const headings=[...entry.matchAll(/<title type="text">([\s\S]*?)<\/title>/gi)];
    if(headings.length!==1) invalid();
    const heading=title(headings[0][1].replaceAll('&amp;','&'));
    const link=checkedLink(field(entry,'id'),source);
    const alternate=[...entry.matchAll(/<link rel="alternate" href="([^"]+)"\s*\/>/gi)];
    if(alternate.length!==1||checkedLink(alternate[0][1],source).href!==link.href) invalid();
    const updatedAt=instant(field(entry,'updated'));
    const publishedAt=source.jurisdiction==='DK'?updatedAt:instant(field(entry,'published'));
    if(updatedAt<publishedAt) invalid();
    if(source.jurisdiction==='DK'&& !/<author><name>Finanstilsynet<\/name>/i.test(entry)) invalid();
    if(!nordicRelevant.test(heading)) return [];
    return [nordicRow(source,heading,link,updatedAt,publishedAt,source.jurisdiction==='DK'||/consultation/i.test(heading)?'consultation':'news')];
  });
}
function iceland(raw,source) {
  if(/<!DOCTYPE|<!ENTITY/i.test(raw)||!/<rss\b/i.test(raw)||!/<channel>/i.test(raw)||!/<\/channel>\s*<\/rss>\s*$/i.test(raw)) invalid();
  const entries=[...raw.matchAll(/<item>([\s\S]*?)<\/item>/gi)];
  if(!entries.length||entries.length>250||entries.length!==(raw.match(/<item\b/gi)||[]).length) invalid();
  return entries.flatMap(([,entry])=>{
    const heading=title(field(entry,'title')),link=checkedLink(field(entry,'link'),source),at=instant(field(entry,'pubDate'));
    return nordicRelevant.test(heading)?[nordicRow(source,heading,link,at,at,'news')]:[];
  });
}
const extra=[
  {id:'cloudflare',section:'incidents',name:'Cloudflare Status',subjects:['cloudflare'],url:'https://www.cloudflarestatus.com/api/v2/incidents.json',
    linkAllowed:u=>u.origin==='https://www.cloudflarestatus.com'&&/^\/incidents\/[a-z0-9]+$/i.test(u.pathname),
    parse:raw=>statuspage(raw,{id:'cloudflare',name:'Cloudflare',origin:'https://www.cloudflarestatus.com'})},
  {id:'dk-ft',section:'nordic',jurisdiction:'DK',name:'Høringsportalen · Finanstilsynet',url:'https://hoeringsportalen.dk/Syndication/HearingsByAuthorityFeed?authorityId=653',
    linkAllowed:u=>u.origin==='https://hoeringsportalen.dk'&&/^\/Hearing\/Details\/\d+$/.test(u.pathname),parse:atom},
  {id:'no-ft',section:'nordic',jurisdiction:'NO',name:'Finanstilsynet · Norge',url:'https://www.finanstilsynet.no/en/rss/news-feed/',
    linkAllowed:u=>u.origin==='https://www.finanstilsynet.no'&&u.pathname.startsWith('/en/news-archive/'),parse:atom},
  {id:'is-cb',section:'nordic',jurisdiction:'IS',name:'Central Bank of Iceland',url:'https://cb.is/api/documents/views/articles/RSS-feed-english/rss',
    linkAllowed:u=>['https://cb.is','https://www.cb.is'].includes(u.origin)&&u.pathname.startsWith('/news-and-publications/article/'),parse:iceland},
];
export const expandedPublicSources=[...publicSources,...extra.map(source=>({...source,parse:raw=>source.parse(raw,source)}))];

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
