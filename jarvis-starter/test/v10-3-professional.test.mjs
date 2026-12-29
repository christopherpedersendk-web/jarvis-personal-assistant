import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPortfolioStorage} from '../portfolio-storage.mjs';
import {EncryptedBackupService} from '../encrypted-backup.mjs';
import {collectEvidence,publicSources,refreshEvidence} from '../professional-sources.mjs';
import {matchDependencies,professionalBriefing} from '../professional-briefing.mjs';

const base=Date.parse('2026-12-28T22:55:00Z'),time=(min=0)=>new Date(base+min*60000).toISOString();
const control={current:()=>({}),assertAllowed(){},controlled:fn=>fn(new AbortController().signal)};
const client=id=>({id,name:'Private '+id,kind:'client',active:true,priority:'high',aliases:[],clientIds:[]});
const portfolio={revision:2,items:[client('a'),client('b'),client('c'),
  {...client('service'),name:'GH',kind:'cloud',aliases:['GitHub'],clientIds:['a','b','c']}]};
const incident=(fields={})=>JSON.stringify({incidents:[{id:'ab1234',name:'Service incident',
  created_at:time(),updated_at:time(),status:'identified',...fields}]});
const rss=(title='Remiss om revision',link='https://www.fi.se/sv/test/')=>
  '<rss><channel><item><title>'+title+'</title><link>'+link+'</link><pubDate>'+time()+'</pubDate></item></channel></rss>';
const project=(cache,min=0)=>professionalBriefing({portfolio,cache,enabled:true,now:Date.parse(time(min))});
function read(id,signal) {
  assert.ok(['github','se-fi'].includes(id)); assert.equal(signal.aborted,false);
  return {observedAt:time(),body:id==='github'?incident():rss()};
}

test('C30-W migration, rotation and isolated encrypted backup restore preserve private data',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'astinus-prof-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const state={ownerWatchlist:portfolio};
  const key='synthetic-key-for-owner-backup';
  createPortfolioStorage({key}).initialize(state);
  assert.doesNotMatch(JSON.stringify(state),/Private a|GitHub/);
  const old=structuredClone(state);
  const next=createPortfolioStorage({key:key+'2',previous:[key]});
  assert.throws(()=>createPortfolioStorage({key:key+'wrong'}).initialize(state));
  assert.deepEqual(state,old);
  next.initialize(state);
  assert.deepEqual(next.read(state),portfolio);
  assert.throws(()=>createPortfolioStorage({key}).read(state));
  await writeFile(join(dir,'state.json'),JSON.stringify(state));
  const backups=new EncryptedBackupService({dataDir:dir,getKeys:()=>['another-fixture-key-for-backups']});
  const {filename}=await backups.createBackup();
  assert.ok((await backups.verifyBackup(filename)).ok);
  const targetDir=join(dir,'restore');
  await backups.restoreBackup(filename,{targetDir});
  const restored=JSON.parse(await readFile(join(targetDir,'state.json'),'utf8'));
  assert.deepEqual(createPortfolioStorage({key:key+'2'}).read(restored),portfolio);
});

test('C30-W matches exact aliases and only approved facts, suppresses known region/version mismatches',()=>{
  const event={subjects:['github'],regions:['EU'],versions:['1.0']};
  const facts=['a','b','c'].map((clientId,i)=>({clientId,dependencyId:'service',approved:i!==2,region:'EU',version:i?'2.0':'1.0'}));
  const matches=()=>matchDependencies(event,portfolio,facts).map(x=>[x.id,x.match]);
  assert.deepEqual(matches(),[['a','matched'],['c','possible']]);
  facts[0].region='US';assert.deepEqual(matches(),[['c','possible']]);
  assert.deepEqual(matchDependencies({subjects:['GitHub Other']},portfolio),[]);
  const paused=structuredClone(portfolio);
  paused.items[0].active=false;
  assert.deepEqual(matchDependencies({subjects:['GitHub']},paused).map(m=>m.id),['b','c']);
});

test('C30-W incident identity survives restart, midnight, edits, older updates, duplicates and resolution',()=>{
  const update=(old,min,fields)=>refreshEvidence(old,publicSources[0],incident(fields),time(min),Date.parse(time(min)));
  const first=update(null,0,{});
  const unchanged=update(JSON.parse(JSON.stringify(first)),10,{});
  assert.equal(unchanged.rows[0].changedAt,time());
  const changed=update(unchanged,15,{name:'Updated',updated_at:time(14)});
  assert.equal(changed.rows[0].change,'updated');
  assert.throws(()=>update(changed,16,{}));
  const resolved=update(changed,20,{status:'resolved',updated_at:time(20)});
  const [item]=project({github:resolved},20).incidents.items;
  assert.equal(item.id,first.rows[0].id);
  assert.equal(item.change,'resolved');
  assert.equal(item.matches.length,3);
  assert.equal(item.sources[0].url,first.rows[0].sources[0].url);
  assert.equal(project({github:resolved},81).incidents.coverage.delayed,1);
  assert.deepEqual(project({github:resolved},81).incidents.items,[]);
});

test('C30-W coverage separates source loss and quiet days, no private keys in cache',async()=>{
  const cache=await collectEvidence({}, {read,control,clock:()=>base});
  assert.doesNotMatch(JSON.stringify(cache),/Private a|clientIds/);
  assert.equal(project(cache).nordic.items[0].stage,'consultation');
  assert.equal(project(cache).nordic.items[0].effectiveDate,null);
  const lost=await collectEvidence(cache,{control,clock:()=>base+900000,read:id=>{
    if(id==='github') throw Error('private-error');
    return {observedAt:time(15),body:rss()};
  }});
  const {incidents,nordic}=project(lost,15);
  assert.equal(incidents.coverage.unavailable,1);
  assert.equal(incidents.coverage.issues[0].lastSuccessAt,time());
  assert.equal(incidents.coverage.issues[0].lastAttemptAt,time(15));
  assert.equal(nordic.items.length,1);
  assert.doesNotMatch(JSON.stringify(lost),/private-error/);
  const disabled=professionalBriefing({portfolio,cache,now:base});
  assert.equal(disabled.incidents.coverage.unconfigured,1);
  assert.deepEqual(disabled.incidents.items,[]);
  const quiet=refreshEvidence(null,publicSources[0],'{"incidents":[]}',time(),base);
  assert.equal(project({github:quiet}).incidents.coverage.fresh,1);
  assert.equal(project({github:quiet}).incidents.items.length,0);
  assert.equal(project({github:quiet,'se-fi':cache['se-fi']}).nordic.items.length,1);
});

test('C30-W fair rotation across eight sources, Nordic budget independent, revoked work discarded',async()=>{
  const sources=[...Array.from({length:8},(_,i)=>({...publicSources[0],id:'vendor'+i})),publicSources[1]];
  const seen=[];
  let cache={};
  for(let i=0;i<4;i++) cache=await collectEvidence(cache,{sources,control,clock:()=>base+i*3600000,read:id=>{
    seen.push(id);return {observedAt:time(),body:id==='se-fi'?rss():incident()};
  }});
  assert.equal(new Set(seen).size,9);
  assert.equal(seen.filter(x=>x==='se-fi').length,4);
  let stop=false;
  await assert.rejects(collectEvidence({},{control:{...control,assertAllowed(){if(stop)throw Error('stopped');}},
    read:id=>{stop=true;return {observedAt:time(),body:incident()};}}),/stopped/);
});

test('C30-W refuses malformed, oversized, forged or hostile feed content',()=>{
  const [gh,fi]=publicSources;
  for(const body of ['<rss/>','<!DOCTYPE x>'+rss(),rss('Revision','https://example.org/sv/'),
    rss('<img src=x> revision'),rss('Revision','https://www.fi.se/sv/test/?private=value')])
    assert.throws(()=>fi.parse(body));
  for(const body of [incident({name:'<script>'}),incident({id:'invalid/link'}),'{}','a'.repeat(1048577)])
    assert.throws(()=>refreshEvidence(null,gh,body,time(),base));
  assert.throws(()=>refreshEvidence(null,gh,incident(),time(1),base));
});

test('C30-W corrections, withdrawal and changed links reproject from the latest portfolio',()=>{
  const gh=publicSources[0], row=JSON.parse(incident()).incidents[0];
  const initial=refreshEvidence(null,gh,JSON.stringify({incidents:[row,row]}),time(),base);
  assert.equal(initial.rows.length,1);
  assert.throws(()=>refreshEvidence(initial,gh,'{"incidents":[]}',time(),base));
  const amended=state=>({...gh,parse:body=>gh.parse(body).map(entry=>({...entry,state}))});
  // Synthetic normalized events only. GitHub does not expose these states.
  const correction=refreshEvidence(initial,amended('corrected'),incident(),time(1),base+60000);
  const withdrawal=refreshEvidence(correction,amended('withdrawn'),incident(),time(2),base+120000);
  assert.equal(project({github:correction},1).incidents.items[0].change,'corrected');
  const current=structuredClone(portfolio);
  current.items.shift();
  current.items.at(-1).clientIds=['a','c'];
  const [item]=professionalBriefing({portfolio:current,cache:{github:withdrawal},enabled:true,now:base+120000}).incidents.items;
  assert.equal(item.change,'withdrawn');
  assert.deepEqual(item.matches.map(m=>m.id),['c']);
});

test('C30-W Nordic relevance includes privacy, NIS2 and assurance without inventing scope',()=>{
  for (const title of ['NIS2 och tillsyn','GDPR och dataskydd','AI-förordningen','ISAE 3402']) {
    const data=refreshEvidence(null,publicSources[1],rss(title),time(),base);
    assert.equal(data.rows.length,1);
    assert.equal(project({'se-fi':data}).nordic.items[0].title,title);
  }
  assert.equal(refreshEvidence(null,publicSources[1],rss('Allmän marknadsnyhet'),time(),base).rows.length,0);
});
