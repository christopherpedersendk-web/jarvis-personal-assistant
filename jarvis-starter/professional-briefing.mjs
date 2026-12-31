import {publicSources} from './professional-sources.mjs';

const hour=3600000;
const normal=name=>name.normalize('NFKC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('da-DK');
const same=(item,names)=>[item.name,...item.aliases].some(n=>names.has(normal(n)));

// Only use reviewed structured facts. No guessing a region or version from a name.
// The 10.2 portfolio has no such fields. Until explicit review, pass no facts.
export function matchDependencies(event,portfolio,facts=[]) {
  const subjects=new Set(event.subjects.map(normal));
  const live=new Map(portfolio.items.filter(row=>row.active).map(row=>[row.id,row]));
  const matches=new Map();
  for(const item of live.values()) {
    if(item.kind==='topic'||!same(item,subjects)) continue;
    for(const id of item.clientIds.length ? item.clientIds : [item.id]) {
      const row=live.get(id);
      if(!row || (item.clientIds.length && row.kind!=='client')) continue;
      const reviewed=facts.filter(f=>f.approved===true && f.clientId===id && f.dependencyId===item.id);
      const fact=reviewed.length===1 ? reviewed[0] : null;
      let possible=false, excluded=false;
      for(const field of ['region','version']) {
        const scope=event[field+'s'];
        if(!scope?.length) continue;
        if(!fact?.[field]) possible=true;
        else if(!scope.includes(fact[field])) excluded=true;
      }
      if(excluded || matches.get(id)?.match==='matched') continue;
      matches.set(id,{id,name:row.name,match:possible?'possible':'matched',
        reason:possible?'Region eller version er uafklaret. Kundepåvirkning er ikke bekræftet.':
          'Navn eller godkendt alias matcher en overvåget afhængighed. Kundepåvirkning er ikke bekræftet.'});
    }
  }
  return [...matches.values()];
}
const section=()=>({coverage:{fresh:0,delayed:0,unavailable:0,unconfigured:0,issues:[],sources:[]},items:[]});
function issue(coverage,name,state,record) {
  coverage[state]++;
  coverage.issues.push({name,state,lastAttemptAt:record?.attempt??null,lastSuccessAt:record?.success??null});
}
function safeSources(entry,source) {
  return entry.sources?.length && entry.sources.every(s=>{
    try {
      const u=new URL(s.url);
      return u.protocol==='https:' && !u.username && !u.password && !u.search && !u.hash &&
        (source.id==='github' ? u.origin==='https://www.githubstatus.com' && /^\/incidents\/[a-z0-9]+$/i.test(u.pathname)
         : source.id==='se-fi' && ['www.fi.se','fi.se'].includes(u.host) && u.pathname.startsWith('/sv/'));
    } catch {return false;}
  });
}

export function professionalBriefing({portfolio,cache={},enabled=false,live=false,now=Date.now()}) {
  const result={version:1,mode:'private_preview',dataMode:enabled?(live?'live':'offline_replay'):'unconfigured',generatedAt:new Date(now).toISOString(),
    watchlistRevision:portfolio.revision,incidents:section(),nordic:section()};
  const priority=new Set(portfolio.items.filter(r=>r.active && r.priority==='high').map(r=>r.id));
  for(const source of publicSources) {
    const {coverage,items}=result[source.section];
    const record=enabled ? cache[source.id] : null;
    const age=now-Date.parse(record?.success);
    const fresh=source.section==='incidents'?hour:24*hour;
    const state=!enabled?'unconfigured':!record || record.failures || !Number.isFinite(age) || age<0?'unavailable':
      age>=fresh?'delayed':'fresh';
    if(state==='fresh') coverage.fresh++;
    else issue(coverage,source.name,state,record);
    const validTime=value=>Number.isFinite(Date.parse(value)) && Date.parse(value)<=now?new Date(value).toISOString():null;
    coverage.sources.push({id:source.id,name:source.name,jurisdiction:source.jurisdiction??null,state,
      lastAttemptAt:validTime(record?.attempt),lastSuccessAt:validTime(record?.success)});
    if(!record || !Number.isFinite(age) || age<0 || age>=fresh || record.failures) continue;
    for(const row of record.rows) {
      if(!safeSources(row,source) || row.verifiedAt!==record.success) continue;
      const {id,title,sources}=row;
      if(source.section==='nordic') {
        const {jurisdiction,stage,deadline,effectiveDate,relevance}=row;
        items.push({id,title,sources,jurisdiction,stage,deadline,effectiveDate,relevance});
      } else {
        const matches=matchDependencies(row,portfolio);
        if(!matches.length) continue;
        const {state,type,verifiedAt,occurredAt}=row;
        const change=now-Date.parse(row.changedAt)>=24*hour?'unchanged':row.change;
        if(change==='unchanged' && ['withdrawn','resolved'].includes(state)) continue;
        const followUp=['withdrawn','corrected'].includes(state)?'Gennemgå kildens rettelse.':
          'Afklar omfang og tidsrum. Bed om driftslog og afstemning, hvis relevante processer var berørt.';
        items.push({id,title,sources,type,state,change,occurredAt,verifiedAt,matches,followUp});
      }
    }
  }
  // An incident feed for GitHub cannot give an all-clear for other services.
  const untracked=portfolio.items.filter(r=>r.active && r.kind!=='topic' &&
    !same(r,new Set(['github'])) && !portfolio.items.some(d=>d.active && d.clientIds.includes(r.id) && same(d,new Set(['github']))));
  if(untracked.length) issue(result.incidents.coverage,'Øvrige overvågningspunkter','unconfigured');
  issue(result.nordic.coverage,'Øvrige nordiske og internationale kilder','unconfigured');
  for(const {coverage} of [result.incidents,result.nordic]) {
    const newest=key=>coverage.sources.map(row=>row[key]).filter(Boolean).sort().at(-1)??null;
    coverage.checkedSources=coverage.fresh;
    coverage.totalSources=coverage.sources.length; // registered sources, not unconfigured coverage categories
    coverage.lastCheckedAt=newest('lastSuccessAt');
    coverage.lastAttemptAt=newest('lastAttemptAt');
    coverage.status=!enabled?'unconfigured':coverage.fresh>0
      ?(coverage.delayed||coverage.unavailable||coverage.unconfigured?'partial':'fresh')
      :coverage.delayed?'stale':'unavailable';
    // Even fresh feeds are not a guarantee of no relevant incident or broader coverage.
    coverage.canAllClear=false;
  }
  const rank=i=>Number(i.matches.some(m=>priority.has(m.id)));
  result.incidents.items.sort((a,b)=>rank(b)-rank(a));
  return result;
}
