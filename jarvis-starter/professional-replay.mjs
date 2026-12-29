import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {collectEvidence,publicSources} from './professional-sources.mjs';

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

export function professionalReplay({enabled,directory,state,control,transact,save}) {
  let busy=false;
  return async function tick(){
    if(!enabled || busy || control.isStopped()) return;
    if(publicSources.every(s=>state.professionalEvidence?.[s.id]?.next>Date.now())) return;
    busy=true;
    try {
      const scope=control.current();
      const result=await collectEvidence(state.professionalEvidence,{control,
        read:(id,signal)=>savedResponse(directory,id,signal)});
      await transact(['professionalEvidence'],async()=>{
        control.assertAllowed(scope);
        state.professionalEvidence=result;
        await save();
      });
    } finally { busy=false; }
  };
}
