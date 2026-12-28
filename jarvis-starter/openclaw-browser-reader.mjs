import {createHash} from 'node:crypto';
import {storeUrl,STORES} from './commerce.mjs';
// Official OpenClaw 2026.11.1 loopback API. This adapter only opens, reads and
// closes its OWN tab in the fixed dedicated profile. Never /act or cookies.
// OpenClaw SSRF navigation checks are not full egress isolation: operator must
// provision and accept a separate isolated runtime before enabling this lane.
export function createOpenClawBrowserReader({env=process.env,fetcher=fetch,control,now=()=>Date.now()}={}){
 if(env.JARVIS_OPENCLAW_BROWSER!=='yes')return null;
 if(env.JARVIS_COMMERCE_ISOLATION_REVIEW!=='accepted')throw new Error('Isoleret OpenClaw-browser kræver særskilt operatøraccept.');
 if(!env.OPENCLAW_BROWSER_CONTROL_URL)throw new Error('Angiv den særskilte browsers faktiske kontroladresse; porten må ikke gættes.');
 const base=new URL(env.OPENCLAW_BROWSER_CONTROL_URL);if(base.protocol!=='http:'||base.hostname!=='127.0.0.1'||base.username||base.password||base.pathname!=='/'||base.search||base.hash)throw new Error('Browserkontrol skal være en eksplicit lokal loopback-tjeneste.');
 const credential=env.OPENCLAW_BROWSER_CONTROL_TOKEN;if(!credential)throw new Error('Browserkontrollens separate credential mangler.');
 let busy=false,httpRequests=0;
 async function call(path,{method='GET',body,signal}={}){const u=new URL(path,base);u.searchParams.set('profile','jarvis-commerce');httpRequests++;const response=await fetcher(u,{method,redirect:'error',signal,headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});if(!response.ok){await response.body?.cancel();throw new Error('OpenClaw-browseren afviste kaldet ('+response.status+'). Ingen fallback eller automatisk gentagelse.');}const reader=response.body.getReader(),parts=[];let size=0;try{while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>100000)throw new Error('Browserresultatet er for stort.');parts.push(r.value);}}finally{await reader.cancel();}return JSON.parse(Buffer.concat(parts).toString());}
 return {async preflight(signal){
   const response=await call('/tabs',{signal});
   if(!Array.isArray(response?.tabs || response))throw Error('Browserprofilen kunne ikke kontrolleres.');
 },status:()=>({backend:'openclaw',profile:'jarvis-commerce',contract:'OpenClaw 2026.11.1 browser-control',rights:['public-product-read'],liveVerified:false,httpRequests,usageNote:'HTTP-kald måles her; en browseroperation reserveres i fælles journal. Tokens/pris er ukendt.'}),async read(url,store,{signal}={}){
  const approved=storeUrl(url,store),scope=control.current();if(busy)throw new Error('En browserlæsning er allerede aktiv.');busy=true;let reservation;const started=httpRequests;try{reservation=await control.reserve({model:'openclaw.browser-read',max_output_tokens:1},scope);const result=await control.controlled(async stopped=>{const abort=AbortSignal.any([stopped,AbortSignal.timeout(20000),...(signal?[signal]:[])]);let target;
   try{control.assertAllowed(scope);const opened=await call('/tabs/open',{method:'POST',body:{url:approved},signal:abort});target=opened.suggestedTargetId||opened.targetId;if(typeof target!=='string'||!target||target.length>160)throw new Error('Ugyldigt browser-tabresultat.');const tabs=await call('/tabs',{signal:abort});const list=Array.isArray(tabs)?tabs:tabs.tabs;const tab=list?.find(t=>(t.targetId===target||t.suggestedTargetId===target));if(!tab||new URL(storeUrl(tab.url,store)).origin!==STORES[store].origin)throw new Error('Browserdestinationen kunne ikke bekræftes.');control.assertAllowed(scope);const result=await call('/snapshot?targetId='+encodeURIComponent(target)+'&format=ai&maxChars=20000',{signal:abort});control.assertAllowed(scope);if(typeof result.snapshot!=='string'||result.snapshot.length>25000)throw new Error('Ugyldigt browserindhold.');const after=await call('/tabs',{signal:abort});const finalTab=(Array.isArray(after)?after:after.tabs)?.find(t=>t.targetId===target||t.suggestedTargetId===target);if(!finalTab||storeUrl(finalTab.url,store)!==storeUrl(tab.url,store))throw new Error('Produktsiden skiftede adresse under læsningen. Gennemgå et nyt opslag.');control.assertAllowed(scope);return {url:storeUrl(finalTab.url,store),requestedUrl:approved,observedAt:new Date(now()).toISOString(),snapshotHash:createHash('sha256').update(result.snapshot).digest('hex'),snapshot:result.snapshot,trust:'untrusted-web-data',authority:'none',source:'openclaw-browser'};}
   finally{if(target){const cleanup=AbortSignal.timeout(5000);await call('/tabs/'+encodeURIComponent(target),{method:'DELETE',signal:cleanup});}}
  },scope);result.usage={operationReservations:1,httpRequests:httpRequests-started,tokens:null,cost:null};await control.settle(reservation,null,'completed');return result;}catch(error){if(reservation)await control.settle(reservation,null,'unknown').catch(()=>{});throw error;}finally{busy=false;}
 }};
}

