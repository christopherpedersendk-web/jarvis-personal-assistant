import test from 'node:test';
import assert from 'node:assert/strict';
import {groceryRequest} from '../owner-tool-access.mjs';

// Fixed, synthetic acceptance cases; same corpus before/after changes.
// Copenhagen is already 30 Dec at 23:10 UTC on 29 Dec.
const now=Date.parse('2026-12-29T23:10:00Z');
const at=new Date(now).toISOString();
const history=(text,extra={})=>[
  {role:'user',text,at,channel:'text',conversationScope:'owner',...extra},
  {role:'assistant',text:'Synthetic provider output',at,channel:'text',conversationScope:'owner',untrustedResearch:true,...extra},
];
const expect=(kind,store,date)=>kind==='offers'?{kind,store}:kind==='slots'?{kind,store,date}:kind==='clarify'?{kind}:null;
const cases=[
  // 20 clear offer requests; natural phrases and English equivalents.
  ['Vis tilbud fra Nemlig','offers','nemlig'],
  ['Find ugens tilbud hos BilkaToGo','offers','bilkatogo'],
  ['Hent dagens tilbud fra REMA1000','offers','rema1000'],
  ['Tjek aktuelle tilbud hos Nemlig.com!','offers','nemlig'],
  ['Vis tilbud hos REMA 1000?','offers','rema1000'],
  ['Find tilbud fra BilkaToGo','offers','bilkatogo'],
  ['Hvilke tilbud har Nemlig?','offers','nemlig'],
  ['Hvad er der af tilbud hos REMA 1000?','offers','rema1000'],
  ['Hvilke tilbud er der hos BilkaToGo?','offers','bilkatogo'],
  ['Hvilke aktuelle tilbud har Nemlig.com?','offers','nemlig'],
  ['Show offers from Nemlig','offers','nemlig'],
  ['Find current offers at BilkaToGo','offers','bilkatogo'],
  ['Get weekly offers from REMA 1000','offers','rema1000'],
  ['Check today’s offers at Nemlig.com','offers','nemlig'],
  ['What offers does Nemlig have?','offers','nemlig'],
  ['What offers are available at BilkaToGo?','offers','bilkatogo'],
  ['Show deals at REMA 1000','offers','rema1000'],
  ['Find current deals from Nemlig','offers','nemlig'],
  ['What deals does BilkaToGo have?','offers','bilkatogo'],
  ['Check offers at REMA1000','offers','rema1000'],
  // 20 delivery/pickup requests with explicit store and Copenhagen dates.
  ['Hvornår kan Nemlig levere?','slots','nemlig',''],
  ['Vis leveringstider hos BilkaToGo i morgen','slots','bilkatogo','2026-12-31'],
  ['Hvilke afhentningstider er der hos REMA 1000 i dag?','slots','rema1000','2026-12-30'],
  ['Hvilke leveringstider er tilgængelige fra Nemlig.com i dag?','slots','nemlig','2026-12-30'],
  ['Hvornår kan BilkaToGo levere i morgen?','slots','bilkatogo','2026-12-31'],
  ['Vis afhentningstider fra REMA1000','slots','rema1000',''],
  ['Find leveringstider hos Nemlig i dag','slots','nemlig','2026-12-30'],
  ['Tjek afhentningstider hos REMA 1000 i morgen','slots','rema1000','2026-12-31'],
  ['Hent leveringstider fra BilkaToGo','slots','bilkatogo',''],
  ['Hvornår kan jeg hente hos REMA 1000 i morgen?','slots','rema1000','2026-12-31'],
  ['When can Nemlig deliver tomorrow?','slots','nemlig','2026-12-31'],
  ['Show delivery slots at BilkaToGo today','slots','bilkatogo','2026-12-30'],
  ['Find pickup slots at REMA 1000 tomorrow','slots','rema1000','2026-12-31'],
  ['What delivery slots are available at Nemlig?','slots','nemlig',''],
  ['Check delivery times from BilkaToGo tomorrow','slots','bilkatogo','2026-12-31'],
  ['When can I pick up at REMA 1000 today?','slots','rema1000','2026-12-30'],
  ['Get delivery slots at Nemlig.com today','slots','nemlig','2026-12-30'],
  ['What pickup slots are available at REMA1000 tomorrow?','slots','rema1000','2026-12-31'],
  ['When can BilkaToGo deliver?','slots','bilkatogo',''],
  ['Show pickup times at REMA 1000','slots','rema1000',''],
  // 12 context cases; missing, stale, cross-channel and explicit follow-ups.
  ['Hvornår kan de levere i morgen?','slots','nemlig','2026-12-31',history('Vis tilbud fra Nemlig')],
  ['Hvilke leveringstider har de?','slots','bilkatogo','',history('Find tilbud hos BilkaToGo')],
  ['Hvornår kan jeg hente i dag?','slots','rema1000','2026-12-30',history('Vis tilbud fra REMA 1000')],
  ['Hvornår kan de levere i morgen?','clarify'],
  ['Hvornår kan de levere i dag?','clarify',null,null,history('Vis tilbud fra Nemlig',{channel:'discord'})],
  ['Hvornår kan de levere?','clarify',null,null,history('Vis tilbud fra Nemlig',{privateLocal:true})],
  ['Hvornår kan de levere?','clarify',null,null,history('Vis tilbud fra Nemlig',{at:new Date(now-300000).toISOString()})],
  ['When can they deliver tomorrow?','slots','nemlig','2026-12-31',history('Show offers from Nemlig')],
  ['What delivery slots do they have today?','slots','bilkatogo','2026-12-30',history('Find offers at BilkaToGo')],
  ['When can they deliver?','clarify'],
  ['When can I pick up tomorrow?','clarify',null,null,history('Show deals at REMA 1000',{conversationScope:'public'})],
  ['When can they deliver today?','clarify',null,null,history('Show offers at Nemlig',{at:new Date(now+1).toISOString()})],
  // 8 negative controls: never shortcut negated, write or mixed requests.
  ['Bestil tilbud fra Nemlig',null],
  ['Vis ikke tilbud fra Nemlig',null],
  ['Vis tilbud fra Nemlig og REMA 1000',null],
  ['Vis tilbud fra Nemlig og bestil',null],
  ['Show offers at Nemlig and buy them',null],
  ['Do not show offers from Nemlig',null],
  ['Show delivery slots at Nemlig and BilkaToGo',null],
  ['Send tilbud fra REMA 1000 til familien',null],
];
test('C31 60 fixed first direct-read routing cases (not LLM or live-provider acceptance)',()=>{
  assert.equal(cases.length,60);
  const failures=[];
  for(const [text,kind,store,date,turns=[]] of cases){
    const actual=groceryRequest(text,turns,now);
    const projection=actual?.kind==='clarify'?{kind:'clarify'}:actual;
    try{assert.deepEqual(projection,expect(kind,store,date));}
    catch{failures.push({text,expected:expect(kind,store,date),actual:projection});}
  }
  console.log(JSON.stringify({cases:cases.length,correct:cases.length-failures.length,failures},null,2));
  assert.equal(failures.length,0);
});

test('C31 provider literal and multi-intent restrictions remain anchored',()=>{
  for(const text of ['Show offers from NemligXcom','Show offers from Nemlig.com.evil',
    'Find offers from Nemlig and BilkaToGo','When can Nemlig deliver tomorrow and buy',
    'Show offers from Nemlig except chicken','Show offers from Nemlig\nthen order']) {
    assert.equal(groceryRequest(text,[],now),null,text);
  }
});
