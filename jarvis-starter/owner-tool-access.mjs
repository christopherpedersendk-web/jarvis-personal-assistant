import {localMinute,deliveryDay} from './grocery-time.mjs';
import { allowedWithLocalMail, assertToolPolicy } from './tool-policy.mjs';

const grocery = new Set(['list_grocery_offers','get_delivery_slots','query_handle_mcp',
  'compare_grocery_basket','compare_meal_plan_groceries','propose_grocery_cart']);

// Read-only projection. A policy grant is neither an integration health check nor
// permission to skip handler validation, approval or the action journal.
export function toolAccess(name, context) {
  const {mode, stopped, gateway, handleMcp, chatBrowser, skillsEnabled} = context;
  const row = (state, reason, provider = null, checkedAt = null) =>
    ({name, allowed:state !== 'blocked', provider, state, reason, checkedAt});
  if (stopped) return row('blocked','stopped');
  if (mode === 'private_local') return row('blocked','private_local');
  if (mode !== 'standard' && mode !== 'isolated_mail') return row('blocked','unknown_mode');
  if (mode === 'isolated_mail' && !allowedWithLocalMail(name)) return row('blocked','mail_isolation');
  try { assertToolPolicy(name); } catch { return row('blocked','deferred'); }
  if (grocery.has(name)) return handleMcp
    ? row('configured','adapter_configured','handlemcp')
    : row('disabled','adapter_disabled','handlemcp');
  if (name === 'search_web') {
    if (!gateway.enabled) return row('unverified','search_not_tested','openai');
    if (!gateway.verified) return row('unverified','gateway_unverified','openclaw',gateway.checkedAt);
    // A gateway handshake is not evidence that a public lookup succeeds.
    if (gateway.searchState === 'verified') return row('verified','search_sources_verified','openclaw',gateway.searchCheckedAt);
    const reason = {empty:'search_no_sources',failed:'search_failed',stale:'search_evidence_stale'}[gateway.searchState] || 'gateway_verified';
    return row('unverified',reason,'openclaw',gateway.searchCheckedAt || gateway.checkedAt);
  }
  if (name === 'propose_browser_read') return chatBrowser
    ? row('configured','review_required','webworkspace')
    : row('disabled','chat_browser_disabled','webworkspace');
  if (name === 'run_openclaw_skill') return skillsEnabled
    ? row('unverified','check_individual_skill','openclaw')
    : row('disabled','skills_disabled','openclaw');
  return row('unverified','runtime_check_required');
}

export function ownerToolAccess(tools, context) {
  return {version:1, mode:context.mode, stopped:context.stopped,
    tools:tools.map(tool => toolAccess(tool.name, context))};
}

// Narrow read-only requests only. Leave complex requests, mixed stores, date
// constraints and negations to ordinary selection or clarification.
export function pairedGroceryStore(message) {
  const text = message.toLowerCase().trim().replace(/[?.!]+$/u,'').replace(/[,\s]+/gu,' ');
  const match = /^(?:(?:hvilke tilbud har|vis tilbud hos|hvad er der af tilbud hos) (nemlig(?:\.com)?|bilkatogo|rema ?1000) og (?:hvornår kan de levere|hvilke leveringstider har de|hvornår kan jeg hente)|(?:vis|find|hent|tjek) (?:tilbud og (?:leverings|afhentnings)tider|(?:leverings|afhentnings)tider og tilbud) (?:hos|fra|på) (nemlig(?:\.com)?|bilkatogo|rema ?1000)|(?:show|find) (?:offers and delivery slots|delivery slots and offers) (?:at|from) (nemlig(?:\.com)?|bilkatogo|rema ?1000))$/u.exec(text);
  return match ? match.slice(1).find(Boolean).replace('.com','').replace(' ','') : null;
}

export function namedPublicSearch(message) {
  return /^(?:brug openclaw til at (?:søge efter|finde|slå op)|use openclaw to (?:search for|find))\s+\S/iu.test(message.trim())
    && !/(?:https?:|\b(?:ikke|undlad|uden|never|don't|not|browser|skill|send|gem|opret|bestil|buy|save|create)\b)/iu.test(message);
}

const price = n => Number.isFinite(n) ? n.toLocaleString('da-DK') + ' kr.' : 'pris ukendt';
const clean = value => String(value || '').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,90);
const when = value => {
  if (!/^\d{4}-\d{2}-\d{2}T\d\d:\d\d/.test(value) || !Number.isFinite(Date.parse(value))) return null;
  if (!/(Z|[+-]\d\d:\d\d)$/i.test(value)) return value.slice(0,16).replace('T',' ');
  return new Date(value).toLocaleString('da-DK',{timeZone:'Europe/Copenhagen',dateStyle:'short',timeStyle:'short'});
};

export async function groceryPair(store, read, assertCurrent, budgetMs=15000) {
  // One response deadline for both read-only calls. Ignore late replies.
  const deadline=performance.now()+budgetMs;
  let expired=false;
  const sections = ['HandleMCP · ' + ({nemlig:'Nemlig',bilkatogo:'BilkaToGo',rema1000:'REMA 1000 · afhentning'})[store]];
  for (const name of ['list_grocery_offers','get_delivery_slots']) {
    assertCurrent();
    const offers = name === 'list_grocery_offers';
    const title = offers ? 'Tilbud' : store === 'rema1000' ? 'Afhentning' : 'Levering';
    let timer;
    try {
      const remaining=deadline-performance.now();
      if (expired || remaining<=0) throw Error();
      const timeout=new Promise((_,reject)=>{
        timer=setTimeout(()=>{ expired=true; reject(Error()); },Math.ceil(remaining));
      });
      const result = await Promise.race([read(name,{store}),timeout]);
      if (performance.now()>=deadline) throw Error();
      if (result.store !== store) throw Error();
      const items = offers ? result.offers : result.slots.filter(slot => slot.available === true);
      const lines = items.slice(0,5).map(item => {
        const label = offers ? clean(item.name) : when(item.start);
        if (!label) throw Error();
        return offers ? offerLine(item) : label + ' · ' + price(item.priceDkk);
      });
      sections.push(title + '\n' + (lines.join('\n') || 'Ingen fundet.'));
    } catch {
      sections.push(title + ' kunne ikke hentes.');
    } finally { clearTimeout(timer); }
    assertCurrent();
  }
  return sections.join('\n\n');
}

export function asksToolStatus(message) {
  return /^(?:!værktøjer|værktøjsstatus|hvilke værktøjer har du adgang til(?:,? hvilke virker,? og hvilke kræver yderligere opsætning)?)[?.!]?$/iu.test(message.trim().replace(/\s+/gu,' '));
}

export function withOfferStatus(inventory, service) {
  const offers=inventory.tools.find(t=>t.name==='list_grocery_offers');
  if (inventory.stopped || inventory.mode==='private_local' || !offers?.allowed) return inventory;
  return {...inventory, groceryOffers:service.offerStatus()};
}

const storeLabels = {nemlig:'Nemlig.com',bilkatogo:'BilkaToGo',rema1000:'REMA 1000'};
const observationLabels = {
  not_configured:'mangler opsætning', not_verified:'ikke testet', connected:'opslag lykkedes',
  stale:'forældet kontrol', unavailable:'opslag mislykkedes', timeout:'tidsgrænsen blev overskredet',
  access_denied:'adgang afvist', cache_read_only:'UV-cachen er skrivebeskyttet',
};

export function formatToolStatus(inventory, connection, grocery, skills) {
  if (inventory.stopped) return 'Værktøjer er sat på pause.';
  if (inventory.mode === 'private_local') return 'Privat lokal tilstand · eksterne værktøjer er blokeret.';
  const available = inventory.tools.filter(t=>t.allowed && t.state!=='disabled');
  const label = (name, description) => {
    const row=inventory.tools.find(t=>t.name===name);
    return !row?.allowed ? 'blokeret i denne tilstand' : row.state==='disabled' ? 'slået fra eller mangler opsætning' : description;
  };
  const last = ({
    not_configured:'mangler opsætning', not_verified:'konfigureret · ikke testet',
    connected:'seneste opslag lykkedes · andre butikker er ikke bekræftet',
    stale:'forældet kontrol', unavailable:'seneste opslag fejlede · forbindelse ikke bekræftet',
    expired_login:'adgang afvist · kontrollér login og tilladelser',
  })[grocery.connectionState] || 'ikke verificeret';
  return [
    'Værktøjsstatus · aktivering alene bekræfter ikke forbindelse.',
    'HandleMCP · '+label('list_grocery_offers',last),
    ...(inventory.groceryOffers || []).map(({store,state,checkedAt})=>
      storeLabels[store]+' · tilbud · '+(observationLabels[state] || 'ukendt')+(checkedAt?' · '+when(checkedAt):'')),
    'Søgning · '+label('search_web',connection.search),
    'Seneste OpenClaw-opslag · '+label('search_web',connection.test),
    'OpenClaw-produktbrowser · '+label('run_openclaw_skill',connection.product),
    'OpenClaw-funktioner · '+label('run_openclaw_skill',skills.filter(s=>s.enabled).length+'/'+skills.length+' slået til · ikke individuelt testet'),
    'Webarbejde i chat · '+label('propose_browser_read','aktiveret · kræver gennemgang'),
    'Tilladt i denne chat (kan kræve godkendelse) · '+(available.map(t=>t.name).join(', ') || 'ingen'),
  ].join('\n');
}

// Only a short product phrase and an explicit all-store request. No inferred store expansion.
export function allStoreOfferQuery(message) {
  const match=/^brug handlemcp til at (?:undersøge|finde|tjekke|hente) (?:aktuelle )?tilbud på ([\p{L}\d-]+(?: [\p{L}\d-]+){0,3}) hos (?:alle butikker|de butikker,? du har adgang til)[.!?]?$/iu.exec(message.trim().replace(/\s+/gu,' '));
  if (!match || match[1].length>80 || /(?:^| )(?:ikke|uden|undtagen|kun|eller|og|bestil|køb|gem|kurv|nemlig|bilkatogo|rema)(?: |$)/iu.test(match[1])) return null;
  return match[1];
}

// An explicit two-store request must never expand to a third provider.
export function pairOfferRequest(message) {
  const match=/^(?:brug handlemcp til at (?:hente|finde)|vis|hent|find) (?:fem|5) (?:aktuelle )?tilbud(?: med priser)? (?:fra|hos) (?:henholdsvis )?nemlig(?:\.com)? og rema ?1000(?: med priser)?[.!?]?$/iu.exec(message.trim().replace(/\s+/gu,' '));
  return Boolean(match);
}

export async function allStoreOffers(query,read,current,budgetMs=25000,pairOnly=false) {
  const deadline=performance.now()+budgetMs;
  const limit=pairOnly?5:25;
  const lines=['HandleMCP · op til '+limit+' tilbud pr. butik. Viser højst fem fund pr. butik.'];
  for (const [store,label] of Object.entries(storeLabels)) {
    if (pairOnly && store==='bilkatogo') continue;
    current();
    let timer;
    const remaining=deadline-performance.now();
    if (remaining<=0) { lines.push(label+' · ikke undersøgt inden tidsfristen.'); continue; }
    try {
      const result=await Promise.race([read('list_grocery_offers',{store,query,limit}),
        new Promise((_,reject)=>{ timer=setTimeout(()=>reject(new Error('HandleMCP svarede ikke inden tidsgrænsen.')),Math.ceil(remaining)); })]);
      if (result.store!==store || !Array.isArray(result.offers)) throw Error();
      const items=result.offers.slice(0,5).map(offerLine);
      lines.push(label+' · '+(items.join(', ') || 'ingen match i de hentede tilbud.'));
    } catch (e) {
      const reason=e?.code==='UV_CACHE_READ_ONLY' ? 'UV-cachen er skrivebeskyttet. Kontrollér tjenestens skriveadgang.'
        : [401,403].includes(e?.status || e?.statusCode) ? 'adgang afvist. Kontrollér login og tilladelser.'
        : e?.message==='HandleMCP svarede ikke inden tidsgrænsen.' ? 'tidsgrænsen blev overskredet.'
        : e?.message==='HandleMCP kunne ikke startes.' ? 'HandleMCP kunne ikke startes. Kontrollér serveropsætningen.'
        : 'opslag mislykkedes. Tilbud er ikke bekræftet.';
      lines.push(label+' · '+reason);
    } finally { clearTimeout(timer); }
    current();
  }
  return lines.join('\n');
}

// Only infer a kilo price from a single unambiguous pack weight in the unit
// field. Names, pack counts and unrelated provider unit prices are not weights.
export function offerLine(item) {
  const base=clean(item.name)+' · '+price(item.priceDkk);
  if (!Number.isFinite(item.priceDkk) || item.priceDkk<=0) return base;
  const unit=String(item.unit??'').trim().toLowerCase();
  if (unit==='kg' && Number.isFinite(item.unitPriceDkk) && item.unitPriceDkk>0)
    return base+' · '+price(item.unitPriceDkk)+'/kg (oplyst)';
  const weight=/^(\d{1,5}(?:[.,]\d{1,3})?)\s*(kg|g)$/.exec(unit);
  if (!weight) return base;
  const [whole,decimal='']=weight[1].replace(',','.').split('.');
  const thousandths=Number(whole)*1000+Number(decimal.padEnd(3,'0'));
  const grams=weight[2]==='kg'?thousandths:thousandths/1000;
  if (grams<1 || !Number.isInteger(grams)) return base;
  const perKg=Math.round(Math.round(item.priceDkk*100)*1000/grams)/100;
  if (perKg<=0 || !Number.isFinite(perKg)) return base;
  return base+' · '+unit+' · '+price(perKg)+'/kg (beregnet)';
}

const normalizeQuery = text=>text.toLowerCase().trim().replace(/\s+/gu,' ').replace(/[?.!]$/u,'');
const storeKey = name=>name.replace('.com','').replace(' ','');
const clarification='Hvilken butik mener du – Nemlig, BilkaToGo eller REMA 1000?';
const deliveryFollow=/^(?:hvornår kan de levere|hvilke leveringstider har de|hvornår kan jeg hente|when can they deliver|what delivery slots do they have|when can i pick up)( i dag| i morgen| today| tomorrow)?$/u;
const relativeDay=value=>({today:'i dag',tomorrow:'i morgen'})[value.trim()] || value.trim();
const storePattern='(nemlig(?:\\.com)?|bilkatogo|rema ?1000)';
const singleOfferQueries=[
  new RegExp('^(?:vis|find|hent|tjek) (?:dagens |ugens |aktuelle )?tilbud (?:fra|hos) '+storePattern+'$','u'),
  new RegExp('^(?:hvilke (?:aktuelle )?tilbud har|hvad er der af tilbud hos|hvilke tilbud er der hos) '+storePattern+'$','u'),
  new RegExp("^(?:show|find|get|check) (?:(?:today['’]s|weekly|current) )?(?:offers|deals) (?:at|from) "+storePattern+'$','u'),
  new RegExp('^what (?:offers|deals) does '+storePattern+' have$','u'),
  new RegExp('^what (?:offers|deals) are available at '+storePattern+'$','u'),
];
function singleOfferStore(text) {
  for (const pattern of singleOfferQueries) {
    const match=pattern.exec(text);
    if (match) return storeKey(match[1]);
  }
  return null;
}
const deliveryQueries=[
  new RegExp('^hvornår kan '+storePattern+' levere( i dag| i morgen)?$','u'),
  new RegExp('^(?:(?:vis|find|hent|tjek) (?:leverings|afhentnings)tider|hvilke (?:leverings|afhentnings)tider er (?:der|tilgængelige)) (?:hos|fra) '+storePattern+'( i dag| i morgen)?$','u'),
  new RegExp('^hvornår kan jeg hente hos '+storePattern+'( i dag| i morgen)?$','u'),
  new RegExp('^when can '+storePattern+' deliver( today| tomorrow)?$','u'),
  new RegExp('^(?:(?:show|find|get|check) (?:delivery|pickup) (?:slots|times)|what (?:delivery|pickup) slots are available) (?:at|from) '+storePattern+'( today| tomorrow)?$','u'),
  new RegExp('^when can i pick up at '+storePattern+'( today| tomorrow)?$','u'),
];
export function groceryRequest(message,history=[],now=Date.now()) {
  const text=normalizeQuery(message);
  const offers=singleOfferStore(text);
  if (offers) return {kind:'offers',store:offers};
  const delivery=deliveryQueries.map(pattern=>pattern.exec(text)).find(Boolean);
  const follow=deliveryFollow.exec(text);
  const choice=/^(nemlig(?:\.com)?|bilkatogo|rema ?1000)$/u.exec(text);
  if (!delivery && !follow && !choice) return null;
  let store=delivery && storeKey(delivery[1]);
  let relative=relativeDay(delivery?.[2] || follow?.[1] || '');
  if (!store) {
    const [user,answer]=history.slice(-2);
    const age=now-Date.parse(answer?.at);
    const recent=user?.role==='user' && answer?.role==='assistant' &&
      [user,answer].every(r=>r.channel==='text' && r.conversationScope==='owner' && !r.privateLocal) &&
      user.at===answer.at && age>=0 && age<300000;
    if (choice) {
      if (!recent || answer.text!==clarification) return null;
      const previous=deliveryFollow.exec(normalizeQuery(user.text));
      if (!previous) return null;
      store=storeKey(choice[1]);
      relative=relativeDay(previous[1]||'');
    } else {
      // Only the owner's exact prior request selects a provider. No product
      // descriptions, assistant prose, older turns or default store guesses.
      if (recent && answer.untrustedResearch===true) {
        const previous=normalizeQuery(user.text);
        store=singleOfferStore(previous) || pairedGroceryStore(previous);
      }
      if (!store) return {kind:'clarify',answer:clarification};
    }
  }
  return {kind:'slots',store,date:deliveryDay(relative,now)};
}

export async function groceryRead(request,read,current,now=Date.now,budgetMs=15000) {
  const {store,date,kind}=request;
  const offers=kind==='offers';
  const label=storeLabels[store]+' · '+(offers?'Tilbud':store==='rema1000'?'Afhentning':'Levering')+(date?' · '+date:'');
  current();
  const deadline=performance.now()+budgetMs;
  let timer;
  try {
    const result=await Promise.race([
      offers?read('list_grocery_offers',{store,limit:5}):read('get_delivery_slots',date?{store,date}:{store}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),budgetMs);}),
    ]);
    if (performance.now()>=deadline || result.store!==store || (offers && !Array.isArray(result.offers))) throw Error();
    let rows;
    if (offers) rows=result.offers.slice(0,5).map(offerLine);
    else {
      const currentTime=now();
      rows=result.slots.filter(s=>s.available===true && (!s.store||s.store===store))
        .map(s=>({...s,minute:localMinute(s.start)}))
        .filter(s=>s.minute && (!date||s.minute.startsWith(date)) &&
          (/(?:Z|[+-]\d\d:?\d\d)$/iu.test(s.start)?Date.parse(s.start)>currentTime:s.minute>localMinute(currentTime)))
        .sort((a,b)=>a.minute.localeCompare(b.minute)).slice(0,5)
        .map(s=>s.minute+' · '+price(s.priceDkk));
    }
    return 'HandleMCP · '+label+'\n'+(rows.join('\n') || (offers?'Ingen tilbud i svaret.':'Ingen kommende tider bekræftet i svaret.'));
  } catch (e) {
    return label+' · '+(e?.code==='UV_CACHE_READ_ONLY'?'UV-cachen er skrivebeskyttet.':'Opslaget mislykkedes.');
  } finally {clearTimeout(timer); current();}
}
