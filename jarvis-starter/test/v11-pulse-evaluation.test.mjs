import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluationView,changeEvaluation,sampleDue,recordSample,recordFeedback,expiredEvaluation} from '../pulse-evaluation.mjs';
const DAY=86400000, SLOT=1800000;
const t=Date.parse('2026-03-25T05:30:00Z');
const start=(topics=['rain','laundry'])=>changeEvaluation(null,{action:'start',confirm:true,topics},t);
const suggestion={selection:{status:'suggestion',deferredCount:2},items:[{kind:'rain',id:'secret-event',title:'Private children',reason:'private address'}],hidden:[{kind:'laundry'},{kind:'price'}]};

test('explicit topic opt-in; disabled by default; no restart over existing history',()=>{
  assert.equal(evaluationView(null,t).status,'off');
  assert.equal(evaluationView(null,t).outboundEnabled,false);
  for(const input of [{action:'start',topics:['rain']},
    {action:'start',confirm:true,topics:[]},{action:'start',confirm:true,topics:['private']},
    {action:'start',confirm:true,topics:['rain','rain']}]) assert.throws(()=>changeEvaluation(null,input,t),{status:400});
  assert.throws(()=>changeEvaluation(null,{action:'start',confirm:true,topics:['rain']},t,true),{status:409});
  assert.throws(()=>changeEvaluation(start(),{action:'start',confirm:true,topics:['rain']},t),{status:409});
});
test('seven days of bounded real check slots across Copenhagen DST; no raw identifiers, texts or unselected topic',()=>{
  let r=start();
  for(let n=0;n<336;n++){
    const now=t+n*SLOT;
    assert.equal(sampleDue(r,now),true);
    r=recordSample(r,suggestion,now);
    assert.equal(recordSample(r,suggestion,now+1),r);
    r=structuredClone(r);
  }
  assert.equal(r.samples.length,336);
  assert.equal(sampleDue(r,t+7*DAY),false);
  assert.equal(evaluationView(r,t+7*DAY).status,'complete');
  assert.equal(r.samples[0].hidden,1);
  assert.doesNotMatch(JSON.stringify(r),/secret-event|Private children|private address|price/);
  const x=recordSample(start(['laundry']),suggestion,t);
  assert.equal(x.samples[0].status,'outside_selected_topics');
  assert.equal(x.samples[0].topic,null);
  assert.equal(recordSample(start(),null,t).samples[0].status,'unavailable');
});
test('feedback aggregate, pause, deletion and retention; no backfill or delivery side effect',()=>{
  let r=start();
  r=recordFeedback(r,suggestion.items[0],'complete',t);
  r=recordFeedback(r,suggestion.items[0],'undo',t);
  assert.equal(recordFeedback(r,{kind:'price'},'complete',t),r);
  assert.equal(r.feedback.length,2);
  assert.equal(r.samples.length,0);
  assert.doesNotMatch(JSON.stringify(r),/secret-event|Private children/);
  r=changeEvaluation(r,{action:'pause',confirm:true},t+1);
  assert.equal(evaluationView(r,t+2).status,'paused');
  assert.equal(recordSample(r,suggestion,t+SLOT),r);
  assert.equal(recordFeedback(r,suggestion.items[0],'complete',t+SLOT),r);
  assert.equal(changeEvaluation(r,{action:'delete',confirm:true},t+SLOT),null);
  assert.equal(expiredEvaluation(r,t+14*DAY),true);
  assert.equal(evaluationView(r,t+14*DAY).samples.length,0);
});
