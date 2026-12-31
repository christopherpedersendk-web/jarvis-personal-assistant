import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {collectEvidence,publicSources,expandedPublicSources} from './professional-sources.mjs';

// Explicit offline replay only. Files hold public responses and observation
// times. There is deliberately no endpoint for uploading feeds or fetching URLs.
export async function savedResponse(directory,id,signal) {
  if(!publicSources.some(s=>s.id===id)) throw Error();
  const file=await open(join(directory,'professional-'+id+'.json'),
    constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>2*1024*1024) throw Error();
    const buffer=Buffer.alloc(stat.size);
    let offset=0;
    while(offset<buffer.length) {
      signal.throwIfAborted();
      const {bytesRead}=await file.read(buffer,offset,buffer.length-offset,offset);
      if(!bytesRead) throw Error();
      offset+=bytesRead;
    }
    return JSON.parse(buffer.toString('utf8'));
  } finally {await file.close();}
}

// Fixed public URLs only. No user/portfolio input, authentication, cookies,
// redirects or arbitrary URL traversal. Bound bytes after decompression.
export async function publicResponse(id,signal,{fetcher=globalThis.fetch,clock=Date.now}={}) {
  const source=expandedPublicSources.find(s=>s.id===id);
  if(!source) throw Error('Ukendt offentlig kilde.');
  signal.throwIfAborted();
  const response=await fetcher(source.url,{method:'GET',redirect:'error',credentials:'omit',
    cache:'no-store',referrerPolicy:'no-referrer',signal,headers:{Accept:source.section==='incidents'?'application/json':'application/rss+xml, application/xml, text/xml'}});
  if(!response.ok || response.redirected || (response.url && response.url!==source.url) || !response.body) {
    await response.body?.cancel().catch(()=>{});
    throw Error('Offentlig kilde utilgængelig.');
  }
  const limit=1024*1024;
  if(Number(response.headers.get('content-length'))>limit) {
    await response.body.cancel().catch(()=>{});
    throw Error('Offentlig kilde for stor.');
  }
  const reader=response.body.getReader(), chunks=[];
  let size=0;
  try {
    for(;;) {
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>limit) throw Error('Offentlig kilde for stor.');
      chunks.push(Buffer.from(value));
    }
    signal.throwIfAborted();
    return {observedAt:new Date(clock()).toISOString(),body:Buffer.concat(chunks).toString('utf8')};
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}

function collector({enabled,allowed=()=>true,state,control,transact,save,key,read,clock=Date.now,sources=publicSources}) {
  let busy=false;
  return async function tick(){
    if(!enabled || busy || control.isStopped() || !allowed()) return;
    if(sources.every(s=>state[key]?.[s.id]?.next>clock())) return;
    busy=true;
    try {
      const scope=control.current();
      const result=await collectEvidence(state[key],{control,clock,sources,
        read:(id,signal)=>{if(!allowed()) throw Error('Privatlivstilstand ændret.');return read(id,signal);}});
      await transact([key],async()=>{
        control.assertAllowed(scope);
        if(!allowed()) throw Error('Privatlivstilstand ændret.');
        state[key]=result;
        await save();
      });
    } finally { busy=false; }
  };
}
export function professionalReplay({enabled,directory,...args}) {
  return collector({enabled,...args,key:'professionalEvidence',read:(id,signal)=>savedResponse(directory,id,signal)});
}
export function professionalLive({enabled,fetcher,clock=Date.now,...args}) {
  // Synthetic replay records cannot be presented as live evidence.
  return collector({enabled,...args,clock,key:'professionalLiveEvidence',
    read:(id,signal)=>publicResponse(id,signal,{fetcher,clock})});
}
