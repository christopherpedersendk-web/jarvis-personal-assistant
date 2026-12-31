import test from 'node:test';
import assert from 'node:assert/strict';
import {publicResponse,professionalLive} from '../professional-replay.mjs';
import {publicSources} from '../professional-sources.mjs';
import {professionalBriefing} from '../professional-briefing.mjs';
const now=Date.parse('2026-12-31T10:00:00Z'),at=new Date(now).toISOString();
const gh=JSON.stringify({incidents:[]});
const rss='<rss><channel><item><title>Remiss om revision</title><link>https://www.fi.se/sv/test/</link><pubDate>'+at+'</pubDate></item></channel></rss>';
const portfolio={revision:0,items:[]};
const control={current:()=>({}),isStopped:()=>false,assertAllowed(){},controlled:fn=>fn(new AbortController().signal)};
const signal=()=>new AbortController().signal;

test('C30-W live transport uses reviewed fixed URLs, no private input/credentials, bounded stream and no redirects',async()=>{
  const seen=[];
  const read=(id,fetcher)=>publicResponse(id,signal(),{clock:()=>now,fetcher});
  const result=await read('github',async(url,opts)=>{
    seen.push(url);
    assert.deepEqual(Object.keys(opts.headers),['Accept']);
    assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
    assert.equal(opts.method,'GET');assert.equal(opts.body,undefined);
    return new Response(gh);
  });
  assert.equal(result.body,gh);assert.equal(result.observedAt,at);
  assert.deepEqual(seen,[publicSources[0].url]);
  await assert.rejects(read('https://example.org/',async()=>assert.fail('unknown URL reached network')));
  await assert.rejects(read('github',async()=>new Response('wrong',{status:302,headers:{Location:'https://example.org/'}})));
  await assert.rejects(read('github',async()=>new Response('',{headers:{'Content-Length':'1048577'}})));
  await assert.rejects(read('github',async()=>new Response('x'.repeat(1048577))));
  const c=new AbortController();c.abort();
  await assert.rejects(publicResponse('github',c.signal,{fetcher:()=>assert.fail('aborted network call')}));
});
test('C30-W live mode disabled by default, privacy and stop gate, replay cache never presented as live',async()=>{
  const state={professionalEvidence:{github:{success:at,rows:[]}}};
  let calls=0,saves=0,allowed=true;
  const args={state,control,clock:()=>now,allowed:()=>allowed,transact:async(_,fn)=>fn(),save:()=>{saves++;},
    fetcher:async url=>{calls++;return new Response(url===publicSources[0].url?gh:rss);}};
  await professionalLive({...args,enabled:false})();assert.equal(calls,0);
  allowed=false;const tick=professionalLive({...args,enabled:true});
  await tick();assert.equal(calls,0);
  allowed=true;await tick();assert.equal(calls,2);assert.equal(saves,1);
  assert.ok(state.professionalLiveEvidence.github);assert.equal(state.professionalEvidence.github.success,at);
  await tick();assert.equal(calls,2);assert.equal(saves,1);
  const view=professionalBriefing({portfolio,cache:state.professionalLiveEvidence,enabled:true,live:true,now});
  assert.equal(view.dataMode,'live');
  assert.equal(view.nordic.coverage.checkedSources,1);
  assert.equal(view.nordic.coverage.totalSources,1);
  assert.equal(view.nordic.coverage.status,'partial');
  assert.equal(view.nordic.coverage.canAllClear,false);
  assert.equal(view.nordic.coverage.lastCheckedAt,at);
  assert.equal(view.nordic.coverage.sources[0].jurisdiction,'SE');
  assert.equal(view.nordic.items.length,1);
  const stopped=professionalLive({...args,enabled:true,control:{...control,isStopped:()=>true}});
  await stopped();assert.equal(calls,2);
});
test('C30-W disabled, stale and failed source metadata are not fresh or all-clear',()=>{
  const off=professionalBriefing({portfolio,now});
  assert.equal(off.dataMode,'unconfigured');
  assert.equal(off.nordic.coverage.status,'unconfigured');
  assert.equal(off.nordic.coverage.lastCheckedAt,null);
  assert.equal(off.nordic.coverage.checkedSources,0);
  assert.equal(off.nordic.coverage.canAllClear,false);
  const success=new Date(now-25*3600000).toISOString();
  const cache={'se-fi':{success,attempt:at,rows:[]}};
  const stale=professionalBriefing({portfolio,cache,enabled:true,now});
  assert.equal(stale.dataMode,'offline_replay');
  assert.equal(stale.nordic.coverage.status,'stale');
  assert.equal(stale.nordic.coverage.lastCheckedAt,success);
  assert.equal(stale.nordic.coverage.lastAttemptAt,at);
  const failed=professionalBriefing({portfolio,cache:{'se-fi':{...cache['se-fi'],failures:1}},enabled:true,live:true,now});
  assert.equal(failed.nordic.coverage.status,'unavailable');
  assert.equal(failed.nordic.coverage.checkedSources,0);
  assert.equal(failed.nordic.coverage.canAllClear,false);
});
test('C30-W live privacy revocation before commit prevents publication',async()=>{
  let allowed=true;
  const state={};
  const tick=professionalLive({enabled:true,allowed:()=>allowed,state,clock:()=>now,control,
    fetcher:async()=>{allowed=false;return new Response(gh);},
    transact:async(_,fn)=>fn(),save:()=>assert.fail('revoked result saved')});
  await assert.rejects(tick());
  assert.equal(state.professionalLiveEvidence,undefined);
});
