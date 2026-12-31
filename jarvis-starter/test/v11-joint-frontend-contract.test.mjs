import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {Element} from './helpers/dom-contract.mjs';
import {professionalBriefing} from '../professional-briefing.mjs';

const src=await readFile(new URL('../public/view-agents.js',import.meta.url),'utf8');
const now=Date.parse('2026-12-31T12:00Z'),at=new Date(now).toISOString();
const portfolio={revision:0,items:[]};
const fresh=professionalBriefing({portfolio,cache:{github:{attempt:at,success:at,rows:[]}},enabled:true,live:true,now});
const off=professionalBriefing({portfolio,enabled:false,now});
function mount(api,protocol='https:'){
  const ids=['start-intel-nordic-pill','start-intel-nordic-body','kiosk-owner-review-form','kiosk-review-device-id',
    'kiosk-review-proposal-id','kiosk-review-code','kiosk-review-consent','kiosk-review-status','kiosk-review-authorize-btn','kiosk-review-clear-btn'];
  const nodes=new Map(ids.map(id=>[id,new Element('div',{id})]));
  const document={getElementById:id=>nodes.get(id)||null,querySelectorAll:()=>[],addEventListener(){},dispatchEvent(){}};
  const toasts=[];let token='cookie-session:synthetic';
  const sandbox={URL,Intl,Date,console,Promise,Set,Map,document,
    window:{location:{protocol,href:protocol+'//example.test/?view=agents',hash:''},addEventListener(){}},
    JarvisApi:{api,toast:x=>toasts.push(x),el:()=>new Element('div'),pill:()=>new Element('span'),getToken:()=>token},
    JarvisSettings:{attach:()=>({refresh:async()=>{}})},JarvisHealth:{operations:()=>'',presentation:()=>({}),ollama:()=>({})}};
  sandbox.globalThis=sandbox;vm.runInNewContext(src,sandbox);
  return {view:sandbox.JarvisAgentsView.mount({navigate(){},onStopVoice(){}}),briefing:sandbox.JarvisProfessionalBriefing,
    node:id=>nodes.get(id),toasts,setToken:x=>{token=x;}};
}

test('actual private backend coverage is preserved in Agents; no fabricated all-clear',()=>{
  const sandbox={URL,Intl,Date};sandbox.globalThis=sandbox;vm.runInNewContext(src,sandbox);
  const parsed=sandbox.JarvisProfessionalBriefing.parsePayload(fresh);
  assert.equal(parsed.ok,true);
  assert.equal(parsed.incidents.coverage.canAllClear,false);
  assert.equal(parsed.incidents.coverage.checkedSources,1);
  assert.equal(parsed.incidents.coverage.lastCheckedAt,at);
});

test('Start real disabled contract and late response after leave/reset do not repopulate DOM',async()=>{
  let resolve;
  const h=mount(()=>new Promise(r=>{resolve=r;}));
  let work=h.view.refreshStartBriefingSummary();resolve(off);await work;
  assert.equal(h.node('start-intel-nordic-pill').textContent,'Ikke konfigureret');
  assert.match(h.node('start-intel-nordic-body').textContent,/Aldrig kontrolleret/);
  work=h.view.refreshStartBriefingSummary();h.view.clearStartBriefingSummary();resolve(fresh);await work;
  assert.equal(h.node('start-intel-nordic-body').textContent,'');
  h.setToken('');await h.view.refreshStartBriefingSummary();
  assert.equal(h.node('start-intel-nordic-body').textContent,'');
});

test('phone pilot requires consent and HTTPS; response and pending UI clear on exit',async()=>{
  const calls=[];let resolve;
  const handler=(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return new Promise(r=>{resolve=r;});};
  const h=mount(handler);
  const set=(x)=>{x.node('kiosk-review-device-id').value='hall';x.node('kiosk-review-proposal-id').value='meal-id';x.node('kiosk-review-code').value='abcdef012345';};
  set(h);await h.node('kiosk-owner-review-form').emit('submit');assert.equal(calls.length,0);
  h.node('kiosk-review-consent').checked=true;
  const work=h.node('kiosk-owner-review-form').emit('submit');
  assert.deepEqual(calls,[{url:'/api/owner/kiosk-review/authorize',body:{code:'abcdef012345',deviceId:'hall',proposalId:'meal-id'}}]);
  h.view.clearKioskOwnerReview();resolve({status:'authorized',expiresAt:at});await work;
  assert.equal(h.node('kiosk-review-status').textContent,'');assert.equal(h.node('kiosk-review-code').value,'');
  assert.equal(h.toasts.length,0);
  const http=mount(handler,'http:');set(http);http.node('kiosk-review-consent').checked=true;
  await http.node('kiosk-owner-review-form').emit('submit');assert.equal(calls.length,1);
  assert.match(http.node('kiosk-review-status').textContent,/HTTPS/);
});

test('actual Nordic fresh and failed source times use Copenhagen text, not object or projection time',async()=>{
  const past=new Date(now-3600000).toISOString();
  const cases=[
    [professionalBriefing({portfolio,cache:{'se-fi':{attempt:at,success:at,rows:[]}},enabled:true,live:true,now}),/Seneste svar:.*13[.:]00/],
    [professionalBriefing({portfolio,cache:{'se-fi':{attempt:past,failures:1,rows:[]}},enabled:true,live:true,now}),/sidste forsøg:.*12[.:]00/],
  ];
  for(const [raw,expected] of cases){
    const h=mount(async()=>raw);await h.view.refreshStartBriefingSummary();
    const message=h.node('start-intel-nordic-body').textContent;
    assert.match(message,expected);assert.doesNotMatch(message,/\[object Object\]/);
  }
  const bad=structuredClone(cases[0][0]);bad.nordic.coverage.lastCheckedAt='invalid';bad.nordic.coverage.lastAttemptAt='invalid';
  const h=mount(async()=>bad);await h.view.refreshStartBriefingSummary();
  assert.match(h.node('start-intel-nordic-body').textContent,/Aldrig kontrolleret/);
});

test('phone authorization alone is not a meal approval or receipt; expiry is Copenhagen time',async()=>{
  const h=mount(async()=>({status:'authorized',expiresAt:at}));
  h.node('kiosk-review-device-id').value='hall';
  h.node('kiosk-review-proposal-id').value='meal-id';
  h.node('kiosk-review-code').value='abcdef012345';
  h.node('kiosk-review-consent').checked=true;
  await h.node('kiosk-owner-review-form').emit('submit');
  const message=h.node('kiosk-review-status').textContent;
  assert.match(message,/udløber.*13[.:]00/);
  assert.match(message,/endelig beslutning afventer/i);
  assert.doesNotMatch(message,/approved_not_executed|\[object Object\]/);
  assert.equal(h.node('kiosk-review-code').value,'');
});
