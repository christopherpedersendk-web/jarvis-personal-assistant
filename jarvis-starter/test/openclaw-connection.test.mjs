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
      assert.deepEqual(JSON.parse(options.body),{tool:'web_search',args:{query:'public topic',count:2}});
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
