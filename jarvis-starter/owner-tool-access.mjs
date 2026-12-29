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
    return gateway.verified ? row('verified','gateway_verified','openclaw',gateway.checkedAt)
      : row('unverified','gateway_unverified','openclaw',gateway.checkedAt);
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
        return label + ' · ' + price(item.priceDkk);
      });
      sections.push(title + '\n' + (lines.join('\n') || 'Ingen fundet.'));
    } catch {
      sections.push(title + ' kunne ikke hentes.');
    } finally { clearTimeout(timer); }
    assertCurrent();
  }
  return sections.join('\n\n');
}
