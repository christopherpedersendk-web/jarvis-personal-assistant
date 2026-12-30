import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenClawConnection } from '../openclaw-connection.mjs';
import { createResearchWorkflow } from '../research-workflow.mjs';

function fixture(env={}) {
  let saved={}, reader=null, blocked=false, healthy=true;
  const calls=[];
  const gate=()=>{ if (blocked) throw Error('stopped'); };
  const controlled=async fn=>{gate();return fn(new AbortController().signal);};
  const connection=createOpenClawConnection({
    env, control:{assertAllowed:gate,controlled,externalSearch:controlled},
    vault:{openClawInternal:()=>saved,setOpenClaw:async next=>{saved=next;}},
    makeBrowser:()=>({preflight:async()=>{calls.push('preflight');}}),
    setBrowser:r=>{reader=r;},
    fetcher:async(url,options)=>{
      assert.equal(url.origin,'http://127.0.0.1:18789');
      assert.equal(options.redirect,'error');
      calls.push(url.pathname);
      if (url.pathname==='/health') return Response.json({status:healthy?'ready':'offline',runtimeVersion:'2026.11.1',contractVersion:1,tools:['web_search']});
      assert.deepEqual(JSON.parse(options.body),{tool:'web_search',args:{query:'public topic',count:5}});
      return Response.json({ok:true,result:{results:[{url:'https://example.org/article'}]}});
    },
  });
  const lookup = createResearchWorkflow({openJarvis:connection,localSearch:async()=>{calls.push('fallback');return {sources:[]};}});
  return {connection,calls,saved:()=>saved,reader:()=>reader,stop:()=>{blocked=true;},offline:()=>{healthy=false;},
    lookup:()=>lookup({query:'public topic',count:2})};
}
const connect={action:'connect',port:18789,token:'synthetic-local-only-connection-12345678'};

test('changing the owner connection affects an existing workflow and an outage never forwards a query to OpenAI',async()=>{
  const f=fixture();
  assert.equal((await f.lookup()).provider,'openai');
  await f.connection.action(connect);
  assert.equal((await f.lookup()).provider,'openclaw');
  f.offline();
  await assert.rejects(f.lookup());
  assert.equal(f.connection.snapshot().verified,false);
  assert.deepEqual(f.calls,['fallback','/health','/health','/tools/invoke','/health']);
  await f.connection.action({action:'disconnect'});
  assert.equal((await f.lookup()).provider,'openai');
  assert.equal(f.saved().token,undefined);
});

test('server overrides, global local-only and stop prevent unauthorized changes',async()=>{
  for (const env of [{OPENJARVIS_ENABLED:'no'},{ASTINUS_PRIVACY_MODE:'local_only'},{}]) {
    const f=fixture(env);
    if(!Object.keys(env).length) f.stop();
    await assert.rejects(f.connection.action(connect));
    assert.deepEqual(f.calls,[]);
  }
});

test('product browser uses preflight only and stays independent of search credentials',async()=>{
  const f=fixture();
  await f.connection.action({action:'browserOn'});
  assert.deepEqual(f.calls,['preflight']);
  assert.ok(f.reader());
  await f.connection.action(connect);
  assert.equal(f.saved().browser,true);
  await f.connection.action({action:'browserOff'});
  assert.equal(f.reader(),null);
  assert.equal(f.saved().token,connect.token);
  const managed=fixture({JARVIS_OPENCLAW_CONTAINER:'no'});
  await assert.rejects(managed.connection.action({action:'browserOn'}));
});

import { researchGateway } from '../openclaw-runtime/gateway.mjs';
test('bundled restricted-v1 gateway accepts smaller display limits via the fixed wire count',async t=>{
  let count;
  const runtime=researchGateway({token:connect.token,upstreamToken:'synthetic-operator-only-secret-654321',upstreamUrl:'http://127.0.0.1:18791',
    runtimeVersion:'2026.11.1',fetcher:async(url,options)=>{
      if(url.pathname==='/readyz')return Response.json({ok:true});
      count=JSON.parse(options.body).args.count;
      return Response.json({ok:true,result:{results:[{url:'https://example.org/a'},{url:'https://example.org/b'}]}});
    }});
  await new Promise(resolve=>runtime.server.listen(0,'127.0.0.1',resolve));
  t.after(()=>runtime.stop());
  const controlled=fn=>fn(new AbortController().signal);
  const c=createOpenClawConnection({env:{},vault:{openClawInternal:()=>({}),setOpenClaw:async()=>{}},
    control:{assertAllowed(){},controlled,externalSearch:controlled}});
  assert.equal(c.snapshot().port,18790);
  await c.action({...connect,port:runtime.server.address().port});
  const result=await c.search('public topic',1);
  assert.equal(count,5);
  assert.equal(result.sources.length,1);
  assert.equal(result.provider,'openclaw');
});

test('gateway and actual public search evidence remain independent; empty test fails and evidence expires',async()=>{
  let now=Date.now(), mode='empty', requests=0;
  const controlled=fn=>fn(new AbortController().signal);
  const c=createOpenClawConnection({
    env:{},now:()=>now,vault:{openClawInternal:()=>({}),setOpenClaw:async()=>{}},
    control:{assertAllowed(){},controlled,externalSearch:controlled},
    fetcher:async(url)=>{
      if(url.pathname==='/health')return Response.json({status:'ready',runtimeVersion:'2026.11.1',contractVersion:1,tools:['web_search']});
      requests++;
      return Response.json({ok:true,result:mode==='failed'?{isError:true,error:'private error'}:
        mode==='empty'?{results:[]}:{results:[{url:'https://example.org/article'}]}});
    }
  });
  await c.action(connect);
  assert.equal(c.snapshot().verified,true);assert.equal(c.snapshot().searchState,'unchecked');
  await assert.rejects(c.action({action:'test'}),/mislykkedes/);
  assert.equal(c.snapshot().searchState,'empty');assert.equal(c.snapshot().verified,true);
  mode='failed';await assert.rejects(c.search('public topic'));
  assert.equal(c.snapshot().searchState,'failed');assert.equal(c.snapshot().verified,true);
  assert.doesNotMatch(JSON.stringify(c.snapshot()),/private error|public topic/);
  mode='ok';await c.search('public topic');
  assert.equal(c.snapshot().searchState,'verified');assert.equal(requests,3);
  now+=16*60_000;assert.equal(c.snapshot().searchState,'stale');
  await c.action({action:'disconnect'});assert.equal(c.snapshot().searchState,'not_configured');
});
