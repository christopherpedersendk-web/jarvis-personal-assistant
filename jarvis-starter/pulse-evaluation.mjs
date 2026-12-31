// Private, explicitly started shadow evaluation. No delivery, provider reads,
// personal text, event identifiers, or inferred consent are stored here.
const DAY=86400000, SLOT=1800000;
export const EVALUATION_TOPICS=Object.freeze(['rain','snow','laundry','game','newYear','price']);
const statuses=new Set(['suggestion','no_suggestion','handled','quiet_hours','stopped','outside_selected_topics','unavailable']);
const actions=new Set(['complete','dismiss','snooze','undo']);
const iso=ms=>new Date(ms).toISOString();
const bad=(status=400)=>Object.assign(new Error('Ugyldig evaluering.'),{status});

export function evaluationView(record,now=Date.now()) {
  const valid=record?.version===1 && Number.isFinite(record.started) && record.started<=now &&
    Number.isFinite(record.ends) && Number.isFinite(record.eraseAt) && now<record.eraseAt;
  const r=valid?record:null;
  return {shadow:true,outboundEnabled:false,availableTopics:[...EVALUATION_TOPICS],
    status:!r?'off':r.stoppedAt?'paused':now>=r.ends?'complete':'collecting',
    startedAt:r?iso(r.started):null,endsAt:r?iso(r.ends):null,eraseAt:r?iso(r.eraseAt):null,
    topics:r?[...r.topics]:[], samples:r?r.samples.map(s=>({...s})):[],
    feedback:r?r.feedback.map(s=>({...s})):[]};
}

export function changeEvaluation(record,input,now=Date.now(),stopped=false) {
  const action=input?.action;
  if (input?.confirm!==true || !['start','pause','delete'].includes(action)) throw bad();
  if (action==='delete') return null;
  const current=evaluationView(record,now);
  if (action==='pause') {
    if (current.status!=='collecting') throw bad(409);
    return {...record,stoppedAt:now};
  }
  if (stopped || current.status!=='off') throw bad(409);
  const topics=input.topics;
  if (!Array.isArray(topics)||!topics.length||topics.length>EVALUATION_TOPICS.length||
    new Set(topics).size!==topics.length||topics.some(t=>!EVALUATION_TOPICS.includes(t))) throw bad();
  return {version:1,started:now,ends:now+7*DAY,eraseAt:now+14*DAY,topics:[...topics].sort(),samples:[],feedback:[]};
}

export function sampleDue(record,now=Date.now()) {
  return evaluationView(record,now).status==='collecting' &&
    !record.samples.some(s=>s.bucket===Math.floor(now/SLOT));
}
export function recordSample(record,view,now=Date.now()) {
  if (!sampleDue(record,now)) return record;
  let status=view?.selection?.status;
  if (!statuses.has(status)) status='unavailable';
  const item=view?.items?.[0];
  const topic=record.topics.includes(item?.kind)?item.kind:null;
  const hidden=(view?.hidden||[]).filter(i=>record.topics.includes(i?.kind)).length;
  if (status==='suggestion'&&!topic || status==='handled'&&!hidden) status='outside_selected_topics';
  return {...record,samples:[...record.samples,{bucket:Math.floor(now/SLOT),checkedAt:iso(now),status,
    topic:status==='suggestion'?topic:null,hidden}].slice(-337)};
}
export function recordFeedback(record,item,action,now=Date.now()) {
  if (evaluationView(record,now).status!=='collecting'||!record.topics.includes(item?.kind)||!actions.has(action)) return record;
  const day=iso(now).slice(0,10),topic=item.kind;
  const feedback=record.feedback.map(row=>({...row}));
  const row=feedback.find(f=>f.day===day&&f.topic===topic&&f.action===action);
  if (row) row.count=Math.min(10000,row.count+1);
  else feedback.push({day,topic,action,count:1});
  return {...record,feedback:feedback.slice(-192)};
}
export function expiredEvaluation(record,now=Date.now()) {
  return record!=null && evaluationView(record,now).status==='off';
}
