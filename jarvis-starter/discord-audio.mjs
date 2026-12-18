import { localProvidersOnly, requireCloudProvider } from './privacy.mjs';
import {renderRealtimeSpeech} from './realtime-speech.mjs';

const LOCAL_STT_HOST = /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[?::1\]?|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/i;

function safeLocalSttUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  let parsed;
  try { parsed = new URL(s); } catch { return ''; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return '';
  if (!LOCAL_STT_HOST.test(parsed.hostname)) return '';
  if (parsed.username || parsed.password) return '';
  return parsed.toString();
}

function cleanSttKey(raw, { requireSk = false } = {}) {
  const s = String(raw || '').trim();
  if (!s || /REPLACE/i.test(s)) return '';
  if (requireSk && !s.startsWith('sk-')) return '';
  return s;
}

export function resolveSttProvider({ apiKey = '', env = {} } = {}) {
  const pref = String(env.ASTINUS_STT_PROVIDER || 'auto').trim().toLowerCase();
  const openaiKey = cleanSttKey(apiKey) || cleanSttKey(env.OPENAI_API_KEY, { requireSk: true });
  const groqKey = cleanSttKey(env.GROQ_API_KEY);
  const geminiKey = cleanSttKey(env.GEMINI_API_KEY);
  const localUrl = safeLocalSttUrl(env.LOCAL_STT_URL);

  const candidates = {
    local: localUrl ? {
      provider: 'local',
      url: localUrl,
      model: String(env.LOCAL_STT_MODEL || 'whisper-1').trim(),
      apiKey: String(env.LOCAL_STT_API_KEY || '').trim(),
    } : null,
    openai: openaiKey ? {
      provider: 'openai',
      url: 'https://api.openai.com/v1/audio/transcriptions',
      model: String(env.OPENAI_DISCORD_TRANSCRIBE_MODEL || 'gpt-transcribe').trim(),
      apiKey: openaiKey,
    } : null,
    groq: groqKey ? {
      provider: 'groq',
      url: 'https://api.groq.com/openai/v1/audio/transcriptions',
      model: String(env.GROQ_STT_MODEL || 'whisper-large-v3-turbo').trim(),
      apiKey: groqKey,
    } : null,
    gemini: geminiKey ? {
      provider: 'gemini',
      model: String(env.GEMINI_STT_MODEL || 'gemini-2.5-flash').trim(),
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(String(env.GEMINI_STT_MODEL || 'gemini-2.5-flash').trim())}:generateContent`,
      apiKey: geminiKey,
    } : null,
  };

  if (localProvidersOnly(env)) return candidates.local;
  if (pref && pref !== 'auto' && Object.hasOwn(candidates, pref)) {
    return candidates[pref];
  }
  return candidates.local || candidates.openai || candidates.groq || candidates.gemini || null;
}

export function isSttConfigured(opts = {}) {
  return Boolean(resolveSttProvider(opts));
}

// Discord decoder: signed 16-bit 48 kHz stereo. Transcription: 16 kHz mono WAV.
export function discordPcmToWav(pcm) {
 if(!Buffer.isBuffer(pcm)||pcm.length<12||pcm.length>3840000||pcm.length%4)throw new Error('Ugyldigt lydformat.');
 const frames=Math.floor(pcm.length/12),output=Buffer.alloc(44+frames*2);
 output.write('RIFF');output.writeUInt32LE(output.length-8,4);output.write('WAVEfmt ',8);output.writeUInt32LE(16,16);output.writeUInt16LE(1,20);output.writeUInt16LE(1,22);
 output.writeUInt32LE(16000,24);output.writeUInt32LE(32000,28);output.writeUInt16LE(2,32);output.writeUInt16LE(16,34);output.write('data',36);output.writeUInt32LE(frames*2,40);
 for(let i=0;i<frames;i++){let sum=0;for(let j=0;j<6;j++)sum+=pcm.readInt16LE(i*12+j*2);output.writeInt16LE(Math.round(sum/6),44+i*2);}return output;
}
// Provider's PCM output is 24 kHz mono s16le; Discord Raw expects 48 kHz stereo.
export function speechPcmToDiscord(pcm) {
 if(!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%2||pcm.length>2880000)throw new Error('Ugyldigt talesvar.');
 const result=Buffer.alloc(pcm.length*4);
 for(let i=0;i<pcm.length/2;i++){const a=pcm.readInt16LE(i*2),b=i+1<pcm.length/2?pcm.readInt16LE(i*2+2):a;
  for(let c=0;c<2;c++){result.writeInt16LE(a,i*8+c*2);result.writeInt16LE(Math.round((a+b)/2),i*8+4+c*2);}}
 return result;
}
async function boundedBody(response,maxBytes){let size=0,chunks=[];for await(const chunk of response.body){size+=chunk.length;if(size>maxBytes)throw new Error('Lydsvaret oversteg grænsen.');chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks);}
export function createDiscordAudio({apiKey,control,fetcher=fetch,speechRenderer=renderRealtimeSpeech,env={}}) {
 const executePost=async(url,body,headers,signal,maxBytes,model)=>{
  const scope=control.current(),id=await control.reserve({model,max_output_tokens:1},scope);
  try {
   const result=await control.controlled(async stopped=>{
    if (url !== safeLocalSttUrl(env.LOCAL_STT_URL)) requireCloudProvider(env);
    const response=await fetcher(url,{method:'POST',redirect:'error',headers,body,signal:AbortSignal.any([stopped,...(signal?[signal]:[]),AbortSignal.timeout(30000)])});
    if(!response.ok){await response.body?.cancel();throw new Error('Lydudbyderen afviste anmodningen.');}
    return boundedBody(response,maxBytes);
   },scope);
   // Request admission only. Audio tokens/currency are deliberately NOT inferred.
   await control.settle(id,null,'completed');return result;
  }catch(error){await control.settle(id,null,'unknown').catch(()=>{});throw error;}
 };
 const transcribeWithProvider=async(buffer,{contentType='audio/ogg',filename='voice-memo.ogg',signal}={})=>{
   const stt=resolveSttProvider({apiKey,env});
   if(!stt)throw new Error('Ingen tale-til-tekst udbyder er konfigureret (OpenAI, Groq, Gemini eller LOCAL_STT_URL).');
   const cleanType=String(contentType||'audio/ogg').split(';')[0].trim().toLowerCase();
   const safeName=String(filename||'voice-memo.ogg').slice(0,120);
   if(stt.provider==='gemini'){
     const payload=JSON.stringify({
       contents:[{role:'user',parts:[
         {text:'Transskribér dette lydklip præcist på dansk. Returnér kun den transskriberede tekst uden indledning.'},
         {inlineData:{mimeType:cleanType,data:buffer.toString('base64')}},
       ]}],
       generationConfig:{temperature:0,maxOutputTokens:600},
     });
     const raw=await executePost(stt.url,payload,{'Content-Type':'application/json','x-goog-api-key':stt.apiKey},signal,24000,`gemini/${stt.model}`);
     const data=JSON.parse(raw.toString());
     const text=(data?.candidates?.[0]?.content?.parts||[]).map(p=>typeof p?.text==='string'?p.text:'').join(' ').trim();
     if(!text||text.length>5000)throw new Error('Transskriptionen er ugyldig.');
     return text;
   }
   const form=new FormData();
   form.set('model',stt.model);
   form.set(stt.provider==='openai'&&stt.model.startsWith('gpt-transcribe')?'languages[]':'language','da');
   form.set('file',new Blob([buffer],{type:cleanType}),safeName);
   const headers=stt.apiKey?{Authorization:`Bearer ${stt.apiKey}`}:{};
   const data=JSON.parse((await executePost(stt.url,form,headers,signal,16000,`${stt.provider}/${stt.model}`)).toString());
   if(typeof data.text!=='string'||data.text.length>5000)throw new Error('Transskriptionen er ugyldig.');
   return data.text.trim();
 };
 const transcribeWav=async(wav,signal)=>{
   if(!Buffer.isBuffer(wav)||wav.length<44||wav.length>1_930_000||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')throw new Error('Ugyldigt WAV-uddrag.');
   return transcribeWithProvider(wav,{contentType:'audio/wav',filename:'speech.wav',signal});
 };
 const transcribeAudioBuffer=async(buffer,{contentType='audio/ogg',filename='voice-memo.ogg',signal}={})=>{
   if(!Buffer.isBuffer(buffer)||buffer.length<12||buffer.length>10*1024*1024)throw new Error('Ugyldig lydfil til transskription.');
   return transcribeWithProvider(buffer,{contentType,filename,signal});
 };
 return {
  sttProvider:()=>resolveSttProvider({apiKey,env})?.provider||null,
  transcribeWav,
  transcribeAudioBuffer,
  transcribe(pcm,signal){return transcribeWav(discordPcmToWav(pcm),signal);},
  async speak(text,signal){if(typeof text!=='string'||!text.trim()||text.length>1600)throw new Error('Talesvaret er for langt.');
   requireCloudProvider(env);
   const model=env.OPENAI_DISCORD_TTS_MODEL||'gpt-realtime-2.1-mini',scope=control.current(),id=await control.reserve({model,max_output_tokens:1},scope);
   try{
    const pcm=await control.controlled(stopped=>{
      requireCloudProvider(env);
      return speechRenderer({text,apiKey,model,signal:AbortSignal.any([stopped,signal])});
    },scope);
    const audio=speechPcmToDiscord(pcm);await control.settle(id,null,'completed');return audio;
   }catch(error){await control.settle(id,null,'unknown').catch(()=>{});throw error;}
  }
 };
}
