import test from 'node:test';
import assert from 'node:assert/strict';
import {publicSources,expandedPublicSources,refreshEvidence} from '../professional-sources.mjs';
import {professionalLive} from '../professional-replay.mjs';
import {professionalBriefing} from '../professional-briefing.mjs';
const now=Date.parse('2026-12-31T12:00Z'),at=new Date(now).toISOString();
const DK='https://hoeringsportalen.dk/Hearing/Details/42',NO='https://www.finanstilsynet.no/en/news-archive/news/2026/test/',IS='https://www.cb.is/news-and-publications/article/test';
const atom=(url,title,dk=false)=>'<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>'+url+'</id><title type="text">'+title+'</title><updated>'+at+'</updated>'+
  (dk?'<author><name>Finanstilsynet</name></author>':'<published>'+at+'</published>')+'<link rel="alternate" href="'+url+'" /></entry></feed>';
const rss=(url,title)=>'<rss><channel><item><title>'+title+'</title><link>'+url+'</link><pubDate>'+at+'</pubDate></item></channel></rss>';
const status=JSON.stringify({incidents:[{id:'abcd1234',name:'Service incident',status:'investigating',created_at:at,updated_at:at,components:[{name:'Workers',status:'major_outage'}]}]});
const inputs={github:status,'se-fi':rss('https://www.fi.se/sv/test/','Remiss om revision'),cloudflare:status,
  'dk-ft':atom(DK,'Høring om revision',true),'no-ft':atom(NO,'Audit supervision'),'is-cb':rss(IS,'Operational resilience guidance')};
const source=id=>expandedPublicSources.find(s=>s.id===id);
const portfolio={revision:0,items:[{id:'service',name:'Cloudflare',aliases:[],active:true,priority:'high',kind:'service',clientIds:[]}]};

test('expanded fixed feeds parse with truthful jurisdiction, linked evidence and no inferred deadlines',()=>{
  const cache=Object.fromEntries(expandedPublicSources.map(s=>[s.id,{...refreshEvidence(null,s,inputs[s.id],at,now),attempt:at}]));
  const view=professionalBriefing({portfolio,cache,enabled:true,live:true,now,sources:expandedPublicSources});
  assert.equal(view.nordic.coverage.checkedSources,4);
  assert.deepEqual(view.nordic.items.map(r=>r.jurisdiction).sort(),['DK','IS','NO','SE']);
  assert.ok(view.nordic.items.every(r=>r.deadline===null&&r.effectiveDate===null));
  assert.equal(view.incidents.coverage.checkedSources,2);
  assert.equal(view.incidents.items.length,1);
  assert.equal(view.incidents.items[0].matches[0].name,'Cloudflare');
  assert.equal(view.incidents.items[0].sources[0].url,'https://www.cloudflarestatus.com/incidents/abcd1234');
  assert.equal(view.nordic.coverage.canAllClear,false);
  assert.equal(professionalBriefing({portfolio,cache,enabled:true,now}).nordic.coverage.totalSources,1);
  cache['no-ft'].rows[0].sources[0].url='https://example.org/';
  assert.ok(!professionalBriefing({portfolio,cache,enabled:true,now,sources:expandedPublicSources}).nordic.items.some(r=>r.jurisdiction==='NO'));
});

test('rejects wrong publishers, external entities, mismatched Atom links and future dates',()=>{
  for(const [id,body] of [['dk-ft',atom('https://evil.test/Hearing/Details/42','Revision',true)],
    ['dk-ft',inputs['dk-ft'].replace('Finanstilsynet','Other')],['dk-ft',inputs['dk-ft'].replace('href="'+DK,'"href="'+DK+'/different')],
    ['no-ft','<!DOCTYPE feed [<!ENTITY x SYSTEM "file:///etc/passwd">]>'+inputs['no-ft']],
    ['no-ft',inputs['no-ft'].replaceAll(at,'2027-01-01T00:00:00Z')],
    ['is-cb',rss('https://www.cb.is.evil.test/news-and-publications/article/test','Audit')]]) {
    assert.throws(()=>refreshEvidence(null,source(id),body,at,now),undefined,id);
  }
  assert.equal(source('is-cb').parse(rss(IS,'Unrelated holiday opening hours')).length,0);
});

test('expanded mode explicit; bounded fair per-section scheduler and no replay pollution',async()=>{
  const control={current:()=>({}),isStopped:()=>false,assertAllowed(){},controlled:fn=>fn(new AbortController().signal)};
  const state={},calls=[];
  const args={enabled:true,state,control,clock:()=>now,transact:async(_,fn)=>fn(),save:()=>{},fetcher:async url=>{
    const s=expandedPublicSources.find(x=>x.url===url);calls.push(s.id);return new Response(inputs[s.id]);
  }};
  await professionalLive(args)();assert.deepEqual(calls,publicSources.map(s=>s.id));
  const tick=professionalLive({...args,sources:expandedPublicSources});
  await tick(); await tick();
  assert.equal(calls.length,6);
  assert.equal(new Set(calls).size,6);
  assert.equal(Object.keys(state.professionalLiveEvidence).length,6);
  assert.equal(state.professionalEvidence,undefined);
});
